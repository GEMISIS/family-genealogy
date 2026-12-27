/**
 * `list_highlights`: threads worth pulling, worked out from the record alone. Each is one plain sentence
 * of what the record holds, the people, and the call that opens it up. Nothing is inferred beyond the
 * numbers, and a lead or a probable identification is said to be one.
 */
import { visible } from '../core/facts';
import { journeyYear } from '../core/journeys';
import type { Journey } from '../core/journeys';
import { viewerOf } from '../core/relative';
import type { Viewer } from '../core/relative';
import type { Snapshot } from '../core/snapshot';
import { birthplaces, subtreeMask, surnameCounts } from '../core/tree';
import type { TreeIndex } from '../core/tree';
import { deathYear } from './find';
import { profileUrl, shorten } from './shared';
import type { ToolContext } from './shared';

export const HIGHLIGHT_KINDS = ['emigration', 'soldiers', 'earliest-ancestor', 'office', 'court', 'honour', 'journey', 'long-life', 'big-family', 'chapter', 'best-documented', 'open-trail', 'place-to-visit', 'surnames', 'birthplaces'] as const;
export type HighlightKind = (typeof HIGHLIGHT_KINDS)[number];

export interface Highlight {
  kind: HighlightKind;
  why: string;
  people?: Record<string, unknown>[];
  /** The call that opens this thread. */
  next: { tool: string; arguments: Record<string, unknown> };
}

const PEOPLE_SHOWN = 8;
/** A lifespan longer than this is more likely an error in the record than a highlight. */
const OLDEST = 110;

interface Scope {
  ctx: ToolContext;
  snap: Snapshot;
  /** True for the people the question is about (everyone, or one person and their ancestors). */
  has(id: string): boolean;
  within?: string;
  /** The member asking: "direct ancestor" and "nearest" mean theirs. Null: the root children's. */
  me: Viewer | null;
}

const personAt = (idx: TreeIndex, id: string) => idx.people[idx.pos.get(id) as number]!;
const firmness = (status: string | undefined): string | undefined => (status && status !== 'confirmed' ? status : undefined);
const graded = (grade: string): string => (grade === 'lead' ? ' The record has this only as a lead.' : grade === 'probable' ? ' The record has this as probable, not proven.' : '');

/** How a person is shown in a highlight: name, address, years, and their grade when it is not "confirmed". */
function who(s: Scope, id: string): Record<string, unknown> {
  const p = personAt(s.snap.index, id);
  const out: Record<string, unknown> = { id, name: p.name, url: profileUrl(s.ctx.deps, id) };
  if (p.years) out.years = p.years;
  const grade = firmness(p.status);
  if (grade) out.status = grade;
  return out;
}

const names = (s: Scope, ids: readonly string[], max = 3): string => {
  const list = ids.slice(0, max).map((id) => personAt(s.snap.index, id).name);
  const rest = ids.length - list.length;
  if (rest > 0) return `${list.join(', ')} and ${rest} other${rest === 1 ? '' : 's'}`;
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : (list[0] ?? '');
};

const people = (s: Scope, ids: readonly string[]) => ids.slice(0, PEOPLE_SHOWN).map((id) => who(s, id));
const person = (tool: string, id: string, more: Record<string, unknown> = {}) => ({ tool, arguments: { id, ...more } });
/** A direct ancestor of the member (else of the root children). `proven`: not through a possible parent. */
function isAncestor(s: Scope, i: number, proven = false): boolean {
  if (s.me) return s.me.generationUp(i, proven) !== undefined;
  const g = s.snap.index.people[i]!.gen;
  return typeof g === 'number' && g > 0;
}
/** Direct ancestors come first. */
const nearness = (s: Scope, id: string): number => (isAncestor(s, s.snap.index.pos.get(id) as number) ? 0 : 1);
/** How many generations up, for "nearest first": 99 for anyone not in the direct line. */
function generationsUp(s: Scope, id: string): number {
  if (!s.me) return personAt(s.snap.index, id).gen ?? 99;
  return id === s.me.id ? 0 : (s.me.generationUp(s.snap.index.pos.get(id) as number) ?? 99);
}

const distance = (j: Journey): number => {
  const a = j.from;
  const b = j.to;
  if (!a || !b || a.lat === undefined || a.lon === undefined || b.lat === undefined || b.lon === undefined) return 0;
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y);
};

function journeys(s: Scope, abroad: boolean): Highlight[] {
  const isAbroad = (j: Journey) => j.kind === 'emigration' || (j.kind === 'migration' && Boolean(j.from?.cc && j.to?.cc && j.from.cc !== j.to.cc));
  const rank = (j: Journey) => (j.grade === 'confirmed' ? 0 : j.grade === 'probable' ? 1 : 2);
  return s.snap.journeys
    .filter((j) => j.grade !== 'rejected' && isAbroad(j) === abroad)
    .map((j) => ({ j, ids: j.people.map((p) => p.id).filter((id) => s.snap.index.pos.has(id)) }))
    .filter(({ ids }) => ids.some((id) => s.has(id)))
    .sort((a, b) => rank(a.j) - rank(b.j) || (abroad ? (journeyYear(a.j) ?? 99999) - (journeyYear(b.j) ?? 99999) : distance(b.j) - distance(a.j)))
    .map(({ j, ids }) => {
      const year = journeyYear(j);
      const route = [j.from?.name, j.to?.name].every(Boolean) ? ` from ${j.from!.name} to ${j.to!.name}` : j.to?.name ? ` to ${j.to.name}` : j.from?.name ? ` from ${j.from.name}` : '';
      const how = j.vessel ? `, aboard the ${j.vessel.replace(/^the /i, '')}` : '';
      return { kind: abroad ? 'emigration' : 'journey', why: `${names(s, ids)} travelled${route}${year ? ` in ${year}` : ' (no date on record)'}${how}.${graded(j.grade)}`, people: people(s, ids), next: { tool: 'get_journey', arguments: { id: j.id } } } satisfies Highlight;
    });
}

function soldiers(s: Scope): Highlight[] {
  const service = s.snap.service;
  if (!service) return [];
  const order: Record<string, number> = { confirmed: 0, probable: 1, lead: 2 };
  return service.wars
    .flatMap((w) => {
      const entries = service.entries.filter((e) => (e.war === w.id || (e.also ?? []).includes(w.id)) && (e.person ? s.has(e.person) : e.via !== undefined && s.has(e.via)));
      if (!entries.length) return [];
      entries.sort((a, b) => (order[a.grade] ?? 3) - (order[b.grade] ?? 3));
      const count = (g: string) => entries.filter((e) => e.grade === g).length;
      const split = [count('confirmed') && `${count('confirmed')} confirmed`, count('probable') && `${count('probable')} probable`, count('lead') && `${count('lead')} only a lead`].filter(Boolean).join(', ');
      const ids = [...new Set(entries.flatMap((e) => (e.person ? [e.person] : [])))];
      const sure = [...new Set(entries.filter((e) => e.grade === 'confirmed' && e.person).map((e) => e.person as string))];
      const hit: Highlight = {
        kind: 'soldiers',
        why: `${w.label}: ${entries.length} service record${entries.length === 1 ? '' : 's'} in the family (${split})${sure.length ? `, among them ${names(s, sure)}` : ''}.`,
        people: people(s, ids),
        next: { tool: 'list_service', arguments: { war: w.id } },
      };
      return [{ hit, confirmed: count('confirmed'), all: entries.length }];
    })
    .sort((a, b) => b.confirmed - a.confirmed || b.all - a.all)
    .map((x) => x.hit);
}

function earliestAncestors(s: Scope): Highlight[] {
  const idx = s.snap.index;
  const best = new Map<string, number>();
  for (let i = 0; i < idx.people.length; i++) {
    const p = idx.people[i]!;
    const year = idx.bornYear[i]!;
    if (!year || !isAncestor(s, i, true) || p.possible || p.status === 'lead' || p.status === 'rejected' || !s.has(p.id)) continue;
    const line = p.group ?? '';
    const had = best.get(line);
    if (had === undefined || year < idx.bornYear[had]!) best.set(line, i);
  }
  const labels = new Map((Array.isArray(s.snap.meta.branches) ? s.snap.meta.branches : []).map((b) => [b.id, b.label]));
  return [...best]
    .sort((a, b) => idx.bornYear[a[1]]! - idx.bornYear[b[1]]!)
    .map(([line, i]) => {
      const p = idx.people[i]!;
      const where = p.born?.p ? ` in ${p.born.p}` : '';
      const label = labels.get(line);
      return { kind: 'earliest-ancestor', why: `The earliest direct ancestor on record${label ? ` in the ${label} branch` : ''} is ${p.name}, born ${p.born?.d ?? idx.bornYear[i]}${where}.${p.status === 'probable' ? ' Their place in the tree is probable, not proven.' : ''}`, people: [who(s, p.id)], next: person('get_person', p.id) } satisfies Highlight;
    });
}

async function milestones(s: Scope, kind: 'office' | 'court' | 'honour'): Promise<Highlight[]> {
  const stored = { office: ['office', 'election'], court: ['legal'], honour: ['honour'] }[kind];
  const rows = await s.ctx.deps.db.query<{ person_id: string; title: string | null; year: number | null; grade: string | null; visibility: unknown }>(
    `SELECT person_id, title, year, grade, visibility FROM fh.event WHERE origin = 'milestone' AND hidden_at IS NULL AND review = 'approved' AND kind IN (${stored.map((_, i) => `$${i + 1}`).join(', ')}) ORDER BY year NULLS LAST, position`,
    stored,
  );
  const by = new Map<string, { title: string; year: number | null; grade: string }[]>();
  for (const r of rows) {
    if (!r.title || r.grade === 'rejected' || !s.snap.index.pos.has(r.person_id) || !s.has(r.person_id) || !visible(r.visibility, s.ctx.user)) continue;
    (by.get(r.person_id) ?? by.set(r.person_id, []).get(r.person_id)!).push({ title: r.title, year: r.year === null ? null : Number(r.year), grade: r.grade ?? '' });
  }
  const what = { office: 'office or election', court: 'court or legal matter', honour: 'honour' }[kind];
  const plural = { office: 'offices or elections', court: 'court or legal matters', honour: 'honours' }[kind];
  return [...by]
    .sort((a, b) => nearness(s, a[0]) - nearness(s, b[0]) || b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1))
    .map(([id, list]) => {
      const first = list[0]!;
      return { kind, why: `${personAt(s.snap.index, id).name} has ${list.length === 1 ? `an entry` : `${list.length} entries`} for ${list.length === 1 ? what : plural} on record${list.length === 1 ? ': ' : ', among them '}"${shorten(first.title, 120)}"${first.year ? ` (${first.year})` : ''}.${graded(first.grade)}`, people: [who(s, id)], next: person('get_person_records', id, { sections: ['milestones'] }) } satisfies Highlight;
    });
}

function longLives(s: Scope): Highlight[] {
  const idx = s.snap.index;
  const found: { id: string; age: number; born: number; died: number }[] = [];
  for (let i = 0; i < idx.people.length; i++) {
    const p = idx.people[i]!;
    const born = idx.bornYear[i]!;
    const died = born ? deathYear(p) : 0;
    const age = died - born;
    if (!born || !died || age < 85 || age > OLDEST || p.status === 'lead' || p.status === 'rejected' || p.possible || !s.has(p.id)) continue;
    found.push({ id: p.id, age, born, died });
  }
  return found
    .sort((a, b) => b.age - a.age || nearness(s, a.id) - nearness(s, b.id))
    .map((f) => ({ kind: 'long-life', why: `${personAt(idx, f.id).name} lived to about ${f.age} (${f.born} to ${f.died}, by the years on record).${f.age >= 100 ? ' An age of 100 or more is worth checking against its sources before repeating it.' : ''}`, people: [who(s, f.id)], next: person('get_person', f.id) }));
}

function bigFamilies(s: Scope): Highlight[] {
  const idx = s.snap.index;
  const families = new Map<string, { parents: number[]; children: number[] }>();
  for (let c = 0; c < idx.people.length; c++) {
    const parents = [...idx.parents[c]!].sort((a, b) => a - b);
    if (!parents.length || idx.people[c]!.status === 'rejected') continue;
    const key = parents.join(',');
    (families.get(key) ?? families.set(key, { parents, children: [] }).get(key)!).children.push(c);
  }
  return [...families.values()]
    .filter((f) => f.children.length >= 6 && f.parents.some((i) => s.has(idx.people[i]!.id)))
    .sort((a, b) => b.children.length - a.children.length || a.parents[0]! - b.parents[0]!)
    .map((f) => {
      const ids = f.parents.map((i) => idx.people[i]!.id);
      return { kind: 'big-family', why: `${names(s, ids)} had ${f.children.length} children${ids.length === 1 ? ' (only one parent is on record)' : ' together'} on record.`, people: people(s, ids), next: person('get_descendants', ids[0]!, { generations: 1 }) } satisfies Highlight;
    });
}

function chapters(s: Scope): Highlight[] {
  return s.snap.storyList.flatMap((story) => {
    const ids = (story.people ?? []).filter((id) => s.snap.index.pos.has(id));
    if (s.within && !ids.some((id) => s.has(id))) return [];
    return [{ kind: 'chapter', why: `A written chapter, "${story.title}"${story.dek ? `: ${shorten(story.dek, 140)}` : ''}${ids.length ? ` (about ${names(s, ids)})` : ''}.`, people: people(s, ids), next: { tool: 'get_story', arguments: { slug: story.slug } } } satisfies Highlight];
  });
}

function bestDocumented(s: Scope): Highlight[] {
  const idx = s.snap.index;
  return idx.light
    .filter((l) => l.nsrc >= 5 && s.has(l.id))
    .sort((a, b) => b.nsrc - a.nsrc)
    .slice(0, 30)
    .map((l) => ({ kind: 'best-documented', why: `${l.name} is one of the best documented: ${l.nsrc} sources on the record.`, people: [who(s, l.id)], next: person('get_person', l.id) }));
}

function openTrails(s: Scope): Highlight[] {
  return (s.snap.walls?.walls ?? [])
    .filter((w) => w.verdict === 'open-good' && s.has(w.id))
    .sort((a, b) => generationsUp(s, a.id) - generationsUp(s, b.id))
    .map((w) => ({ kind: 'open-trail', why: `${w.name}'s parents are not known, but records that could name them exist, have not been searched and can be reached.`, people: [who(s, w.id)], next: person('get_wall', w.id) }));
}

function placesToVisit(s: Scope): Highlight[] {
  return (s.snap.visit?.entries ?? [])
    .filter((v) => v.relevance === 'names' && v.people.some((p) => s.has(p.id)))
    .sort((a, b) => Number(Boolean(b.near_home)) - Number(Boolean(a.near_home)))
    .map((v) => {
      const ids = v.people.map((p) => p.id);
      return { kind: 'place-to-visit', why: `A place to visit names ${names(s, ids)}: ${[v.title, v.institution, v.town].filter(Boolean).join(', ')}.${v.near_home ? ' It is within a day of home.' : ''}`, people: people(s, ids), next: { tool: 'list_places_to_see', arguments: { person: ids[0] } } } satisfies Highlight;
    });
}

function surnames(s: Scope): Highlight[] {
  const idx = s.snap.index;
  const counted = surnameCounts(s.within ? ({ ...idx, light: idx.light.filter((l) => s.has(l.id)) } as TreeIndex) : idx);
  if (!counted.length) return [];
  const top = counted.slice(0, 12);
  return [{ kind: 'surnames', why: `${counted.length} surnames are on record. The most common: ${top.map((x) => `${x.surname} (${x.count})`).join(', ')}.`, next: { tool: 'search_people', arguments: { surname: top[0]!.surname, ...(s.within ? { within: s.within, relation: 'ancestors' } : {}) } } }];
}

function places(s: Scope): Highlight[] {
  const idx = s.snap.index;
  const mine = s.within ? ({ ...idx, people: idx.people.filter((p) => s.has(p.id)), light: idx.light.filter((l) => s.has(l.id)) } as TreeIndex) : idx;
  const summary = birthplaces(mine, { scope: 'direct', ancestors: s.me?.provenAncestors() });
  if (!summary.countries.length) return [];
  const top = summary.countries.slice(0, 8);
  return [{ kind: 'birthplaces', why: `Direct ancestors with a known birthplace were born in ${summary.countries.length} modern ${summary.countries.length === 1 ? 'country' : 'countries'}: ${top.map((c) => `${c.name} (${c.count})`).join(', ')}; ${summary.unknown} have no known birthplace.`, next: { tool: 'birthplaces', arguments: {} } }];
}

async function ofKind(s: Scope, kind: HighlightKind): Promise<Highlight[]> {
  switch (kind) {
    case 'emigration':
      return journeys(s, true);
    case 'journey':
      return journeys(s, false);
    case 'soldiers':
      return soldiers(s);
    case 'earliest-ancestor':
      return earliestAncestors(s);
    case 'office':
    case 'court':
    case 'honour':
      return milestones(s, kind);
    case 'long-life':
      return longLives(s);
    case 'big-family':
      return bigFamilies(s);
    case 'chapter':
      return chapters(s);
    case 'best-documented':
      return bestDocumented(s);
    case 'open-trail':
      return openTrails(s);
    case 'place-to-visit':
      return placesToVisit(s);
    case 'surnames':
      return surnames(s);
    case 'birthplaces':
      return places(s);
  }
}

export async function listHighlights(ctx: ToolContext, snap: Snapshot, opts: { kind?: HighlightKind; within?: string; limit: number; offset: number }): Promise<Record<string, unknown>> {
  const mask = opts.within ? subtreeMask(snap.index, opts.within, 'ancestors') : null;
  const scope: Scope = { ctx, snap, within: opts.within, me: viewerOf(snap, ctx.user.personId), has: (id) => !mask || mask[snap.index.pos.get(id) ?? -1] === 1 };
  const out: Record<string, unknown> = {};
  if (opts.within) out.about = `${personAt(snap.index, opts.within).name} and their ancestors`;

  if (opts.kind) {
    const all = await ofKind(scope, opts.kind);
    const shown = all.slice(opts.offset, opts.offset + opts.limit);
    return { ...out, kind: opts.kind, total: all.length, returned: shown.length, offset: opts.offset, truncated: opts.offset + shown.length < all.length, highlights: shown };
  }

  // a mix: the best of each kind in turn, so that no one kind crowds out the rest
  const kinds: { kind: HighlightKind; list: Highlight[] }[] = [];
  for (const kind of HIGHLIGHT_KINDS) kinds.push({ kind, list: await ofKind(scope, kind) });
  const mixed: Highlight[] = [];
  for (let round = 0; mixed.length < opts.limit && kinds.some((k) => k.list.length > round); round++) {
    for (const k of kinds) {
      const next = k.list[round];
      if (next && mixed.length < opts.limit) mixed.push(next);
    }
  }
  return {
    ...out,
    highlights: mixed,
    kinds: Object.fromEntries(kinds.filter((k) => k.list.length).map((k) => [k.kind, k.list.length])),
    note: 'A mix, the strongest of each kind first. Ask again with `kind` for more of one.',
  };
}
