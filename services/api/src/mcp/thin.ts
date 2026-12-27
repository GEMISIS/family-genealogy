/**
 * `list_under_researched`: who to dig into next. It ranks people by how thin the research on them is, how
 * much they matter to the person asking, and how likely it is that more can be found.
 *
 * Everything is scored from the in-memory snapshot and a few set-wide queries (which people have a story,
 * which family links have a source, who has work, service or milestones, what is disputed, what help is
 * wanted). No query is made per person. The gap codes are those of `get_person` (mcp/person.ts).
 *
 *   score = gaps × depth × relation × nearness × survival
 *
 *   gaps      the sum of the weights of the person's reasons (see `reasonsOf`). Few or no sources weigh
 *             most: "under-researched" means little work has been done, which is not the same as a line
 *             that ends (list_walls is for those). Missing parents count, and count less once their end
 *             of line has been searched hard (`WALL_FACTOR`).
 *   depth     how much has been done already: 1 with no source cited, 0.03 less for each source, never
 *             below 0.4. A person with twenty sources and one gap is a hard question, not a thin page.
 *   relation  1 direct ancestor · 0.6 brother or sister of one, or a descendant · 0.4 other blood relative ·
 *             0.3 everyone else (in-laws)
 *   nearness  direct ancestors: 1 for parents, 0.03 less for each generation further, never below 0.7.
 *             Everyone else 0.85.
 *   survival  by year of birth (estimated from a death or a child's birth when not recorded): 1800 on 1 ·
 *             1700s 0.85 · 1600s 0.5 · 1500s 0.25 · earlier 0.1 · no clue 0.7
 *
 * Ties go to the nearer generation, then the id, so the order never changes by itself.
 */
import { AGENT_KINDS } from '../core/actions';
import type { Snapshot } from '../core/snapshot';
import { viewerOf } from '../core/relative';
import type { ConsentLink, TreeIndex } from '../core/tree';
import { fold, queryWords, researchScope, searchText, squash, textMatches } from '../core/tree';
import { alternateField, hides, linkShown, partnershipShown } from '../db/hidden';
import { servedNarrative } from '../db/narrative';
import { note, resolvePerson } from './args';
import { PERSON_ID, ToolError, object, profileUrl } from './shared';
import type { ToolContext, ToolDefinition } from './shared';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
/** The answer at the default limit stays under this; more rows get proportionally more. */
const BUDGET = 14_500;

export const THIN_CODES = [
  'parents',
  'possible-parent',
  'birth-date',
  'birth-place',
  'death-date',
  'no-sources',
  'few-sources',
  'unsourced-link',
  'grade',
  'records-disagree',
  'help-wanted',
  'no-story',
  'no-records',
  'no-picture',
] as const;
export type ThinCode = (typeof THIN_CODES)[number];

/** Other words for a code, as they may be sent in `missing` (underscores are read as hyphens already). */
const CODE_WORDS: Record<string, ThinCode> = { parent: 'parents', sources: 'no-sources', source: 'no-sources', story: 'no-story', picture: 'no-picture', pictures: 'no-picture', records: 'no-records', birthplace: 'birth-place', status: 'grade', disputed: 'records-disagree' };

const WALL_FACTOR: Record<string, number> = { 'open-good': 1, 'open-offline': 0.5, 'cold-silent': 0.35, 'cold-lost': 0.2, unplaced: 0.7 };

interface Reason {
  code: ThinCode;
  text: string;
  weight: number;
}

/** What the database knows about many people at once. */
interface Sets {
  story: Set<string>;
  /** person → the relatives whose link to them has no source. */
  bare: Map<string, number>;
  records: Set<string>;
  disputed: Map<string, number>;
  help: Map<string, string[]>;
}

async function setsOf(ctx: ToolContext, snap: Snapshot): Promise<Sets> {
  const { db } = ctx.deps;
  const idx = snap.index;

  const texts = await db.query<{ id: string; narrative: unknown; summary: unknown; biography: unknown }>(
    'SELECT id, narrative, summary, biography FROM fh.person WHERE hidden_at IS NULL AND (narrative IS NOT NULL OR summary IS NOT NULL OR biography IS NOT NULL)',
  );
  const story = new Set(texts.filter((r) => servedNarrative(r.narrative, r.summary, r.biography, snap.hidden.get(r.id)) !== undefined).map((r) => r.id));

  // family links with no source, judged as core/life.ts `linkEvidence` judges one link
  const cites = await db.query<{ child_id: string | null; parent_id: string | null; partnership_id: string | null }>(
    'SELECT c.child_id, c.parent_id, c.partnership_id FROM fh.citation c JOIN fh.source s ON s.id = c.source_id WHERE s.hidden_at IS NULL AND (c.child_id IS NOT NULL OR c.partnership_id IS NOT NULL)',
  );
  const citedLinks = new Set(cites.filter((c) => c.child_id !== null).map((c) => `${c.child_id} ${c.parent_id}`));
  const citedPartnerships = new Set(cites.flatMap((c) => (c.partnership_id === null ? [] : [c.partnership_id])));
  const own = (id: string): number[] => {
    const i = idx.pos.get(id);
    return i === undefined ? [] : idx.people[i]!.src.filter((n) => snap.sourceByN.has(n));
  };
  const bare = new Map<string, number>();
  const unsourced = (id: string) => bare.set(id, (bare.get(id) ?? 0) + 1);
  for (const l of await db.query<{ child_id: string; parent_id: string; kind: string; is_possible: boolean }>("SELECT child_id, parent_id, kind, is_possible FROM fh.parent_link WHERE grade <> 'rejected' AND kind <> 'step'")) {
    if (linkShown(snap.hidden, l) && idx.pos.has(l.parent_id) && !citedLinks.has(`${l.child_id} ${l.parent_id}`) && !own(l.child_id).length) unsourced(l.child_id);
  }
  for (const p of await db.query<{ id: string; person_a_id: string; person_b_id: string }>("SELECT id, person_a_id, person_b_id FROM fh.partnership WHERE grade <> 'rejected'")) {
    if (!partnershipShown(snap.hidden, p) || !idx.pos.has(p.person_a_id) || !idx.pos.has(p.person_b_id) || citedPartnerships.has(p.id)) continue;
    const theirs = new Set(own(p.person_b_id));
    if (own(p.person_a_id).some((n) => theirs.has(n))) continue;
    unsourced(p.person_a_id);
    unsourced(p.person_b_id);
  }

  const worked = await db.query<{ person_id: string | null }>(
    "SELECT person_id FROM fh.event WHERE origin = 'milestone' AND hidden_at IS NULL AND review = 'approved' UNION SELECT person_id FROM fh.occupation WHERE hidden_at IS NULL",
  );
  const records = new Set(worked.flatMap((r) => (r.person_id ? [r.person_id] : [])));
  for (const [id, entries] of snap.serviceByPerson) if (entries.some((e) => e.person === id)) records.add(id);

  const disputed = new Map<string, number>();
  for (const r of await db.query<{ subject_id: string; field: string }>("SELECT subject_id, field FROM fh.alternate_fact WHERE subject_table = 'person' AND (grade IS NULL OR grade <> 'rejected')")) {
    if (!hides(snap.hidden, r.subject_id, alternateField(r.field))) disputed.set(r.subject_id, (disputed.get(r.subject_id) ?? 0) + 1);
  }

  const help = new Map<string, string[]>();
  for (const a of (await ctx.deps.actions.list(ctx.user)).actions) {
    const open = a.state.status === 'open' || (a.state.status === 'taken' && a.state.takenBy?.mine);
    if (!open || !AGENT_KINDS.includes(a.kind)) continue;
    for (const p of a.settles) (help.get(p.id) ?? help.set(p.id, []).get(p.id)!).push(a.id);
  }

  return { story, bare, records, disputed, help };
}

const VAGUE = /^(c\.|ca\b|abt\b|about\b|circa\b|bef\b|before\b|aft\b|after\b|by\b|say\b|est|between\b|probably\b)|\?/i;

function reasonsOf(snap: Snapshot, sets: Sets, i: number, sources: number): Reason[] {
  const idx = snap.index;
  const p = idx.people[i]!;
  const living = p.living === 1 || p.minor === 1;
  const out: Reason[] = [];
  const add = (code: ThinCode, weight: number, text: string) => out.push({ code, weight, text });

  const known = idx.parents[i]!.length;
  if (known < 2) {
    const wall = snap.wallById.get(p.id);
    const base = known === 0 ? 16 : 10;
    let text = known === 0 ? 'No parents on record.' : 'Only one parent on record.';
    if (wall) text += ` End of line "${wall.verdict}", ${(wall.searched ?? []).length} searches logged, ${(wall.not_yet ?? []).length} not yet searched.`;
    add('parents', base * (wall ? (WALL_FACTOR[wall.verdict] ?? 1) : 1), text);
  }
  if (idx.leadParents[i]!.some((j) => !idx.parents[i]!.includes(j))) add('possible-parent', 6, 'A possible parent is only a lead.');

  const born = (p.born?.d ?? '').trim();
  if (!born) add('birth-date', 10, 'No birth date.');
  else {
    const bare = born.replace(/^bp\.\s*/i, '');
    if (VAGUE.test(bare) || /^\d{3,4}$/.test(bare)) add('birth-date', 5, `Birth date is only "${born.slice(0, 24)}".`);
  }
  if (!p.born?.p) add('birth-place', 8, 'No birthplace.');
  if (!living && !p.died?.d) add('death-date', 8, 'No death date.');

  if (!sources) add('no-sources', 30, 'No source cited.');
  else if (sources < 8) add('few-sources', sources === 1 ? 22 : sources === 2 ? 16 : sources < 5 ? 10 : 4, `Only ${sources} source${sources === 1 ? '' : 's'} cited.`);
  const bare = sets.bare.get(p.id);
  if (bare) add('unsourced-link', 10, `${bare} parent or partner link${bare === 1 ? ' has' : 's have'} no source.`);
  if (p.status && p.status !== 'confirmed') add('grade', p.status === 'lead' ? 12 : p.status === 'probable' ? 8 : 6, p.status === 'lead' ? 'Only a lead, not proven.' : `Recorded as "${p.status}", not confirmed.`);
  const disputed = sets.disputed.get(p.id);
  if (disputed) add('records-disagree', 6, `Records disagree on ${disputed} point${disputed === 1 ? '' : 's'}.`);
  const help = sets.help.get(p.id);
  if (help) add('help-wanted', 8, `${help.length} open help-wanted step${help.length === 1 ? '' : 's'} an assistant can do.`);
  if (!sets.story.has(p.id)) add('no-story', 6, 'No life story.');
  if (!sets.records.has(p.id)) add('no-records', 4, 'No work, service or milestones.');
  if (!p.media?.some((m) => snap.mediaById.has(m))) add('no-picture', 2, 'No picture.');
  return out.sort((a, b) => b.weight - a.weight);
}

/** The year of birth, or the best guess at it: 60 years before a death, or 30 before a child's birth per generation. */
function eraOf(idx: TreeIndex, i: number): number {
  if (idx.bornYear[i]) return idx.bornYear[i]!;
  const died = /(?<!\d)(\d{3,4})(?!\d)/.exec(idx.people[i]!.died?.d ?? '');
  if (died) return Number(died[1]) - 60;
  const seen = new Set([i]);
  let frontier = [i];
  for (let d = 1; d <= 6 && frontier.length; d++) {
    const next: number[] = [];
    for (const x of frontier) {
      for (const c of idx.children[x]!) {
        if (seen.has(c)) continue;
        seen.add(c);
        next.push(c);
      }
    }
    const years = next.map((c) => idx.bornYear[c]!).filter(Boolean);
    if (years.length) return Math.min(...years) - 30 * d;
    frontier = next;
  }
  return 0;
}

const survivalOf = (year: number): number => (!year ? 0.7 : year >= 1800 ? 1 : year >= 1700 ? 0.85 : year >= 1600 ? 0.5 : year >= 1500 ? 0.25 : 0.1);

/** Position → generations from the nearest of the starting people (who are 0), following `next`. */
function spread(starts: readonly number[], next: (i: number) => readonly number[]): Map<number, number> {
  const depth = new Map<number, number>(starts.map((i) => [i, 0]));
  let frontier = [...starts];
  for (let d = 1; frontier.length; d++) {
    const following: number[] = [];
    for (const i of frontier) {
      for (const j of next(i)) {
        if (depth.has(j)) continue;
        depth.set(j, d);
        following.push(j);
      }
    }
    frontier = following;
  }
  return depth;
}

/** How the people stand to the anchor, or, with none, to the people at the root of the record. */
function standing(idx: TreeIndex, anchor: number | null) {
  const starts = anchor === null ? idx.people.flatMap((p, i) => (p.gen === 0 ? [i] : [])) : [anchor];
  const up = spread(starts, (i) => idx.parents[i]!);
  const down = spread(starts, (i) => idx.children[i]!);
  const blood = spread([...up.keys()], (i) => idx.children[i]!);
  const siblings = new Set<number>();
  for (const i of up.keys()) for (const par of idx.parents[i]!) for (const c of idx.children[par]!) if (!up.has(c)) siblings.add(c);
  const factor = (i: number): { relation: number; nearness: number; generation: number } => {
    const d = up.get(i);
    if (d !== undefined) return { relation: 1, nearness: Math.max(0.7, 1 - 0.03 * Math.max(0, d - 1)), generation: d };
    const relation = siblings.has(i) || down.has(i) ? 0.6 : blood.has(i) ? 0.4 : 0.3;
    return { relation, nearness: 0.85, generation: 99 };
  };
  return { up, down, blood, factor };
}

// ---------------------------------------------------------------------------------------------
// arguments
// ---------------------------------------------------------------------------------------------

const KEYS = ['of', 'relation', 'direct_only', 'branch', 'surname', 'born_after', 'born_before', 'place', 'missing', 'in_scope_only', 'include_living', 'limit', 'offset'] as const;
const SYNONYMS: Record<string, (typeof KEYS)[number]> = {
  within: 'of', person: 'of', personId: 'of', person_id: 'of', id: 'of', name: 'of', anchor: 'of',
  bornFrom: 'born_after', bornAfter: 'born_after', bornTo: 'born_before', bornBefore: 'born_before',
  directOnly: 'direct_only', inScopeOnly: 'in_scope_only', includeLiving: 'include_living', reasons: 'missing',
};
const INTEGERS = new Set(['born_after', 'born_before']);
const BOOLEANS = new Set(['direct_only', 'in_scope_only', 'include_living']);

function read(ctx: ToolContext, sent: Record<string, unknown>): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sent)) {
    if (v === undefined || v === null || v === '') continue;
    let key = k;
    if (!(KEYS as readonly string[]).includes(k)) {
      const as = Object.prototype.hasOwnProperty.call(SYNONYMS, k) ? SYNONYMS[k]! : undefined;
      if (!as) throw new ToolError(`Unknown argument "${k.slice(0, 40)}". This tool takes: ${KEYS.join(', ')}. Send it again without "${k.slice(0, 40)}".`);
      if (sent[as] !== undefined) continue;
      note(ctx, `Read "${k}" as "${as}".`);
      key = as;
    }
    let value = v;
    if (typeof value === 'string' && INTEGERS.has(key) && /^\s*\d{1,4}\s*$/.test(value)) value = Number(value);
    if (typeof value === 'string' && BOOLEANS.has(key) && /^\s*(true|false)\s*$/i.test(value)) value = value.trim().toLowerCase() === 'true';
    if (typeof value === 'string' && key === 'missing') value = value.split(',').map((x) => x.trim()).filter(Boolean);
    const kind = INTEGERS.has(key) || key === 'limit' || key === 'offset' ? 'number' : BOOLEANS.has(key) ? 'boolean' : key === 'missing' ? 'list' : 'string';
    if (kind === 'list' ? !Array.isArray(value) : typeof value !== kind || (kind === 'number' && !Number.isInteger(value))) {
      throw new ToolError(`"${key}" must be ${kind === 'number' ? 'a whole number' : kind === 'boolean' ? 'true or false' : kind === 'list' ? 'a list' : 'a string'}.`);
    }
    args[key] = value;
  }
  return args;
}

function wantedCodes(list: unknown[] | undefined): ThinCode[] {
  return (list ?? []).map((v) => {
    const word = String(v).trim().toLowerCase().replace(/[\s_]+/g, '-');
    const code = (THIN_CODES as readonly string[]).includes(word) ? (word as ThinCode) : CODE_WORDS[word];
    if (!code) throw new ToolError(`"missing" takes: ${THIN_CODES.join(', ')}. "${String(v).slice(0, 40)}" is not one of them.`);
    return code;
  });
}

function branchOf(ctx: ToolContext, snap: Snapshot, v: string): string {
  const branches = Array.isArray(snap.meta.branches) ? snap.meta.branches : [];
  const want = squash(fold(v));
  const found = branches.find((b) => b.id === v) ?? branches.find((b) => squash(fold(b.id)) === want || squash(fold(b.label)) === want);
  if (found && found.id !== v) note(ctx, `Read "branch": "${v.slice(0, 60)}" as the id "${found.id}".`);
  if (found) return found.id;
  if (snap.index.people.some((p) => p.group === v)) return v;
  throw new ToolError(`No branch "${v.slice(0, 60)}". The branches are: ${branches.map((b) => b.id).join(', ')}.`);
}

// ---------------------------------------------------------------------------------------------
// the tool
// ---------------------------------------------------------------------------------------------

async function run(sent: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, unknown>> {
  const args = read(ctx, sent);
  const snap = await ctx.deps.tree.get();
  const idx = snap.index;
  const int = (k: string, def: number, min: number, max: number) => Math.min(max, Math.max(min, (args[k] as number | undefined) ?? def));
  const limit = int('limit', DEFAULT_LIMIT, 1, MAX_LIMIT);
  const offset = int('offset', 0, 0, 100_000);
  const inScopeOnly = (args.in_scope_only as boolean | undefined) ?? true;
  const includeLiving = (args.include_living as boolean | undefined) ?? false;
  const wanted = wantedCodes(args.missing as unknown[] | undefined);

  const relationSent = args.relation as string | undefined;
  const relation = relationSent?.trim().toLowerCase() ?? 'ancestors';
  if (!['ancestors', 'descendants', 'all'].includes(relation)) throw new ToolError('"relation" must be one of: ancestors, descendants, all.');

  let anchorId: string | undefined;
  if (args.of !== undefined) anchorId = resolvePerson(ctx, snap, args.of, 'of');
  else if (ctx.user.personId && idx.pos.has(ctx.user.personId)) anchorId = ctx.user.personId;
  else note(ctx, `No person is linked to this account and "of" was not given, so this ranks the whole record${relationSent && relation !== 'all' ? ' ("relation" needs a person and was ignored)' : ''}.`);
  const anchor = anchorId === undefined ? null : idx.pos.get(anchorId)!;
  const directOnly = (args.direct_only as boolean | undefined) ?? (args.of !== undefined && relation !== 'all');
  const rank = standing(idx, anchor);

  // who the question is about
  let population: (i: number) => boolean = (i) => !directOnly || rank.up.has(i) || rank.down.has(i);
  if (anchor !== null && relation !== 'all') {
    const core = relation === 'ancestors' ? (directOnly ? rank.up : rank.blood) : rank.down;
    const spouses = new Set(directOnly ? [] : [...core.keys()].flatMap((i) => idx.spouses[i]!));
    population = (i) => i !== anchor && (core.has(i) || spouses.has(i)) && (relation !== 'ancestors' || !rank.down.has(i));
  }

  const tests: ((i: number) => boolean)[] = [population, (i) => idx.people[i]!.status !== 'rejected'];
  if (!includeLiving) tests.push((i) => idx.people[i]!.living !== 1 && idx.people[i]!.minor !== 1);
  if (args.branch !== undefined) {
    const id = branchOf(ctx, snap, args.branch as string);
    tests.push((i) => idx.people[i]!.group === id);
  }
  if (args.surname !== undefined) {
    const want = squash(fold(args.surname as string));
    tests.push((i) => {
      const l = idx.light[i]!;
      return [l.surname, l.birthSurname, l.surnameAtBirth].some((s) => s !== undefined && squash(fold(s)) === want);
    });
  }
  const after = args.born_after as number | undefined;
  const before = args.born_before as number | undefined;
  if (after !== undefined || before !== undefined) tests.push((i) => idx.bornYear[i]! > 0 && idx.bornYear[i]! >= (after ?? 0) && idx.bornYear[i]! <= (before ?? 9999));
  if (args.place !== undefined) {
    const words = queryWords(args.place as string);
    tests.push((i) => {
      const p = idx.people[i]!;
      return textMatches(searchText([p.born?.p, p.died?.p, p.buried?.p, p.lived, ...(snap.homes.get(p.id) ?? []).map((h) => h.place)].filter(Boolean).join(' ')), words);
    });
  }

  const consents: ConsentLink[] = (await ctx.deps.research.open()).branches;
  const sets = await setsOf(ctx, snap);

  // sources per person: the person's own and those on the lines of their timeline
  const sourceCount = new Int32Array(idx.people.length);
  for (const [n, list] of snap.citedBy) if (snap.sourceByN.has(n)) for (const i of list) sourceCount[i]!++;

  const found: { i: number; score: number; reasons: Reason[]; parts: Record<string, number>; generation: number; inScope: boolean }[] = [];
  const round = (x: number) => Math.round(x * 100) / 100;
  for (let i = 0; i < idx.people.length; i++) {
    if (!tests.every((t) => t(i))) continue;
    const reasons = reasonsOf(snap, sets, i, sourceCount[i]!);
    if (!reasons.length || !wanted.every((c) => reasons.some((r) => r.code === c))) continue;
    const inScope = researchScope(idx, consents, idx.people[i]!.id)!.open;
    if (inScopeOnly && !inScope) continue;
    const gaps = reasons.reduce((sum, r) => sum + r.weight, 0);
    const f = rank.factor(i);
    const survival = survivalOf(eraOf(idx, i));
    const depth = Math.max(0.4, 1 - 0.03 * sourceCount[i]!);
    found.push({ i, score: Math.round(gaps * depth * f.relation * f.nearness * survival * 10) / 10, reasons, parts: { gaps: round(gaps), depth: round(depth), relation: f.relation, nearness: round(f.nearness), survival }, generation: f.generation, inScope });
  }
  found.sort((a, b) => b.score - a.score || a.generation - b.generation || (idx.people[a.i]!.id < idx.people[b.i]!.id ? -1 : 1));

  const summary: Partial<Record<ThinCode, number>> = {};
  for (const f of found) for (const r of f.reasons) summary[r.code] = (summary[r.code] ?? 0) + 1;

  const shown = found.slice(offset, offset + limit);
  // to the anchor, in the words the other lists use (lower case here), or nothing; with no anchor, the record's own (to the root children)
  const from = viewerOf(snap, anchorId);
  const relations = shown.map((f) => {
    const id = idx.people[f.i]!.id;
    if (!from) return idx.people[f.i]!.rel ?? '';
    const words = from.relative(id)?.label ?? '';
    if (id !== anchorId) return words.charAt(0).toLowerCase() + words.slice(1);
    return id === ctx.user.personId ? 'This family member' : 'same person';
  });

  /** `full`: how many reasons of a row are spelled out; the rest are named by code only. */
  const rows = (full: number) =>
    shown.map((f, k) => {
      const p = idx.people[f.i]!;
      const wall = snap.wallById.has(p.id) && idx.parents[f.i]!.length < 2;
      const action = sets.help.get(p.id)?.[0];
      const has = (c: ThinCode) => f.reasons.some((r) => r.code === c);
      const next = [`get_person ${p.id}`];
      if (wall) next.push(`get_wall ${p.id}`);
      if (action) next.push(`get_action ${action}`);
      if (has('unsourced-link') || has('records-disagree')) next.push(`get_person_records ${p.id}`);
      const also = f.reasons.slice(full).map((r) => r.code);
      return {
        id: p.id,
        name: p.name,
        ...(p.years ? { years: p.years } : {}),
        url: profileUrl(ctx.deps, p.id),
        ...(relations[k] ? { relation: relations[k] } : {}),
        status: p.status ?? 'unknown',
        score: f.score,
        scoreParts: f.parts,
        reasons: f.reasons.slice(0, full).map(({ code, text }) => ({ code, text })),
        ...(also.length ? { alsoMissing: also } : {}),
        known: `sources ${sourceCount[f.i]}, story ${sets.story.has(p.id) ? 'yes' : 'no'}, parents ${Math.min(2, idx.parents[f.i]!.length)}/2${sets.records.has(p.id) ? ', has records' : ''}`,
        inScope: f.inScope,
        next: next.slice(0, 3),
      };
    });

  const out: Record<string, unknown> = {
    total: found.length,
    returned: shown.length,
    offset,
    truncated: offset + shown.length < found.length,
    ...(anchorId === undefined ? {} : { anchor: { id: anchorId, name: idx.people[anchor!]!.name, relation, directOnly } }),
    how: 'score = gaps (summed weights of the reasons; few or no sources weigh most) × depth (less for each source already cited) × relation (direct ancestors first) × nearness × survival (how likely records from that era survive). A high score is a thin page worth a look, not a promise. For lines that simply end, use list_walls.',
    summary,
    people: rows(4),
  };
  const budget = BUDGET * Math.max(1, limit / DEFAULT_LIMIT);
  for (let full = 3; full >= 1 && JSON.stringify(out).length > budget; full--) out.people = rows(full);
  if (!found.length) out.note = 'Nobody matches. Try fewer filters, direct_only false, relation "all", include_living true or in_scope_only false.';
  return out;
}

export const UNDER_RESEARCHED_TOOL: ToolDefinition = {
  name: 'list_under_researched',
  title: 'Find who needs more research',
  readOnly: true,
  description:
    'Who to research next. "Under-researched" means the record on a person is thin for how much they matter: missing parents, dates or places, few or no sources, family links with no source, no life story or records, unproven or disputed facts, open help-wanted steps. People are ranked so that direct ancestors with findable records come first; an end of line already searched hard ranks lower. ' +
    'By default it looks at the relatives of the family member you act for, skips the living, and lists only people you may send suggestions about. ' +
    'Each row says why the person is listed (`reasons`, `alsoMissing`), what they are to the person ranked from (`relation`, left out when not connected), what the record does have (`known`) and what to call next (`next`). A status of "lead" or "probable" is not proven: say so. ' +
    'After choosing someone, call get_person (its `gaps` list everything missing) and get_person_records before searching anywhere else.',
  inputSchema: object({
    of: PERSON_ID('Rank within this person\'s family (a full name is read too). Default: the person linked to this account, else the whole record.'),
    relation: { type: 'string', enum: ['ancestors', 'descendants', 'all'], description: 'Which side of that person\'s tree. Default ancestors.' },
    direct_only: { type: 'boolean', description: 'true: only direct ancestors or descendants, no brothers, sisters, cousins or spouses. Default true when `of` is given.' },
    branch: { type: 'string', maxLength: 80, description: 'Only this branch (id or name, see list_branches).' },
    surname: { type: 'string', maxLength: 80, description: 'Only this surname, now or at birth.' },
    born_after: { type: 'integer', minimum: 0, maximum: 2100, description: 'Only people born in or after this year.' },
    born_before: { type: 'integer', minimum: 0, maximum: 2100, description: 'Only people born in or before this year.' },
    place: { type: 'string', maxLength: 80, description: 'Only people whose birth, death, burial or home places hold these words.' },
    missing: { type: 'array', maxItems: THIN_CODES.length, items: { type: 'string', enum: [...THIN_CODES] }, description: 'Only people with ALL of these reasons, for example ["parents","death-date"]. "birth-date" also covers a date that is only a year or an estimate.' },
    in_scope_only: { type: 'boolean', description: 'Default true: only people open for research. false lists everyone; do not research a row with inScope false.' },
    include_living: { type: 'boolean', description: 'Default false: living people are left out.' },
    limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `How many to return. Default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}.` },
    offset: { type: 'integer', minimum: 0, description: 'Skip this many. Default 0.' },
  }),
  run,
};
