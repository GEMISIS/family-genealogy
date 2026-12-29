/**
 * One person for an assistant: the profile (`get_person`), what is missing from it, and the structured
 * records behind the page (`get_person_records`). Everything is read through the services the site's own
 * routes read (core/person-page.ts, core/life.ts, core/facts.ts), so it is what the signed-in relative
 * sees and nothing more.
 */
import { partnerLines } from '../../../../web/src/profile-core.ts';
import { AGENT_KINDS } from '../core/actions';
import { enslavedSearch } from '../core/facts';
import type { EnslavedOut } from '../core/facts';
import { lifeOf, linkEvidence } from '../core/life';
import type { Life, LifeEntry, LinkEvidence } from '../core/life';
import type { PersonPage } from '../core/person-page';
import { personPage } from '../core/person-page';
import { viewerOf } from '../core/relative';
import { BRANCH_CLOSED_MESSAGE } from '../core/research';
import type { Snapshot } from '../core/snapshot';
import { searchedBefore } from './searches';
import { UNCONFIRMED, asSeenBy, lean, plain, profileUrl, ref, shorten, sourceView } from './shared';
import type { ToolContext } from './shared';
import { ToolError } from './shared';

const RELATIVES_MAX = 60;
/** A `get_person` answer is kept about this size; `full: true` gives everything. */
export const PERSON_BUDGET = 30_000;
const OTHER_NAMES_MAX = 20;
const GAPS_MAX = 40;

export const SCOPE_EXPLANATION: Record<string, string> = {
  'direct-line': 'Open. This person is on the direct ancestral lines of the family (a direct ancestor, the husband or wife of one, or a deceased brother or sister of one), which are always open for research.',
  consented: 'Open. A family member in this branch has switched on research consent, which opens it for every signed-in relative.',
  unattached: 'Open. This person is not attached to the living family\'s tree: neither they nor anyone connected to them by family links is living, so no branch has a say over them. Once a link ties them to the living family, the usual rule applies.',
  closed: BRANCH_CLOSED_MESSAGE,
};

interface Read {
  snap: Snapshot;
  page: PersonPage;
  life: Life;
  links: LinkEvidence;
  enslaved: EnslavedOut[];
}

async function read(ctx: ToolContext, id: string): Promise<Read> {
  const snap = await ctx.deps.tree.get();
  const page = await personPage(ctx.deps, ctx.user, id);
  const life = page ? await lifeOf(ctx.deps.db, snap, id, { sub: ctx.user.sub, isAdmin: ctx.user.isAdmin }) : null;
  if (!page || !life) throw new ToolError('No person with that id. Use search_people to find ids.');
  const links = await linkEvidence(ctx.deps.db, snap, id);
  const enslaved = await enslavedSearch(ctx.deps.db, snap, { person: id, limit: 200, offset: 0 });
  return { snap, page, life, links, enslaved: enslaved.records };
}

const entries = (life: Life): LifeEntry[] => [...life.entries, ...life.undated];
const nameOf = (snap: Snapshot, id: string): string => snap.index.people[snap.index.pos.get(id) ?? -1]?.name ?? id;

/** Takes out what is empty, so an answer says only what the record says. */

// ---------------------------------------------------------------------------------------------
// family
// ---------------------------------------------------------------------------------------------

/** The Family panel of the profile, in ids, names and addresses. */
function familyOf(ctx: ToolContext, r: Read, id: string): Record<string, unknown> {
  const { snap, page, links } = r;
  const idx = snap.index;
  const p = page.person;
  const i = idx.pos.get(id) as number;
  const idAt = (k: number): string => idx.people[k]!.id;
  const list = (ids: readonly string[]) => ids.slice(0, RELATIVES_MAX).map((x) => ref(ctx, snap, x));
  const known = (x: string): boolean => idx.pos.has(x);
  const unproven = (l: { grade: string } | undefined): Record<string, unknown> => (l && (l.grade === 'probable' || l.grade === 'lead') ? { grade: l.grade } : {});

  const parents = p.parents.filter(known);
  const children = idx.children[i]!.map(idAt);
  const steps = (p.steps ?? []).filter((s) => known(s.id));

  // brothers and sisters as the page splits them: both parents shared, one parent shared, a step-parent's child
  const siblings: string[] = [];
  const half: string[] = [];
  for (const parent of idx.parents[i]!) {
    for (const c of idx.children[parent]!) {
      const sid = idAt(c);
      if (c === i || siblings.includes(sid) || half.includes(sid)) continue;
      const theirs = idx.parents[c]!;
      const shared = idx.parents[i]!.filter((x) => theirs.includes(x)).length;
      (idx.parents[i]!.length === 2 && theirs.length === 2 && shared === 1 ? half : siblings).push(sid);
    }
  }
  const stepSiblings: string[] = [];
  for (const s of steps) {
    if (s.kind === 'earlier') continue;
    for (const c of idx.children[idx.pos.get(s.id) as number]!) {
      const sid = idAt(c);
      if (sid !== id && !siblings.includes(sid) && !half.includes(sid) && !stepSiblings.includes(sid)) stepSiblings.push(sid);
    }
  }
  const stepChildren: string[] = [];
  const mark = (child: number) => idx.people[child]!.steps?.find((s) => s.id === id);
  for (const s of p.spouses) {
    const j = idx.pos.get(s.id);
    if (j === undefined) continue;
    for (const c of idx.children[j]!) {
      const cid = idAt(c);
      if (!children.includes(cid) && !stepChildren.includes(cid) && mark(c)?.kind !== 'earlier') stepChildren.push(cid);
    }
  }
  for (let c = 0; c < idx.people.length; c++) {
    const own = idx.people[c]!.steps?.some((s) => s.id === id && !s.via);
    if (own && !children.includes(idAt(c)) && !stepChildren.includes(idAt(c))) stepChildren.push(idAt(c));
  }

  // husbands, wives and partners: in the page's order (those of now first), each saying how it ended
  const lightOf = (x: string) => idx.light[idx.pos.get(x) as number];
  const married = new Map(p.spouses.filter((s) => known(s.id)).map((s) => [s.id, s.m]));
  const spouses = partnerLines(id, [...married.keys()], p.unions, lightOf)
    .slice(0, RELATIVES_MAX)
    .map((line) => {
      const u = p.unions?.find((x) => x.id === line.id);
      const link = links.partners.find((x) => x.id === line.id);
      const out: Record<string, unknown> = ref(ctx, snap, line.id);
      if (u?.kind === 'partnership') out.kind = 'partnership';
      const when = married.get(line.id) || [u?.start?.d, link?.startPlace].filter(Boolean).join(', ');
      if (when) out.married = when;
      Object.assign(out, unproven(link));
      if (u?.end) {
        const how = u.end.by === 'death' ? 'death' : (u.end.reason ?? 'ended');
        out.ended = lean({ how, date: u.end.d ?? undefined, year: u.end.year ?? undefined, place: u.end.p, whoDied: how === 'death' && u.end.who ? nameOf(snap, u.end.who) : undefined });
      }
      // "Former wife · divorced 1984", "Late husband · died 2001": the words the page puts under the name
      if (line.label) out.label = line.label;
      return out;
    });

  const family: Record<string, unknown> = {
    parents: parents.slice(0, RELATIVES_MAX).map((x) => ({ ...ref(ctx, snap, x), ...unproven(links.parents.find((l) => l.id === x)) })),
    spouses,
    children: children.slice(0, RELATIVES_MAX).map((x) => ({ ...ref(ctx, snap, x), ...unproven(links.children.find((l) => l.id === x)) })),
    siblings: list(siblings),
  };
  if (half.length) family.halfSiblings = list(half);
  if (stepSiblings.length) family.stepSiblings = list(stepSiblings);
  if (stepChildren.length) family.stepChildren = list(stepChildren);
  const leads = (p.leadParents ?? []).filter(known);
  if (leads.length) family.possibleParents = list(leads);
  const adoptive = (p.adoptive ?? []).filter(known);
  if (adoptive.length) family.adoptiveParents = list(adoptive);
  if (steps.length) {
    family.stepParents = steps.slice(0, RELATIVES_MAX).map((s) => ({ ...ref(ctx, snap, s.id), ...(s.via ? { marriedTo: s.via } : {}), ...(s.kind ? { kind: s.kind } : {}) }));
  }
  if ([children, siblings, half, stepSiblings, stepChildren].some((l) => l.length > RELATIVES_MAX)) family.truncated = true;
  return family;
}

// ---------------------------------------------------------------------------------------------
// what is missing
// ---------------------------------------------------------------------------------------------

export interface Gap {
  gap: string;
  say: string;
  /** The call that goes into it. */
  next?: string;
}

const FIELD_WORDS: Record<string, string> = { birth_date: 'the birth date', birth_place: 'the birthplace', death_date: 'the death date', death_place: 'the place of death', burial_place: 'the burial place', name: 'the name', parents: 'the parents', other: 'another point', maiden_name: 'the surname at birth', marriage_date: 'the marriage date', marriage_place: 'the marriage place', age: 'an age' };

/** A plain list of what the record does not yet settle about one person, worked out from the record itself. */
function gapsOf(r: Read, id: string): Gap[] {
  const { snap, page, life, links } = r;
  const p = page.person;
  const idx = snap.index;
  const out: Gap[] = [];
  const add = (gap: string, say: string, next?: string) => out.push({ gap, say, ...(next ? { next } : {}) });
  const living = p.living === 1 || p.minor === 1;

  if (p.unconfirmed) add('unconfirmed', UNCONFIRMED[p.unconfirmed]);
  else if (p.status && p.status !== 'confirmed') add('grade', `Their place in the tree is recorded as "${p.status}", not confirmed.`);
  if (!p.born?.d) add('birth-date', 'No birth date.');
  if (!p.born?.p) add('birth-place', 'No birthplace.');
  if (!living) {
    if (!p.died?.d) add('death-date', 'No death date (and they are not marked as living).');
    if (!p.died?.p) add('death-place', 'No place of death.');
    if (!p.buried?.p && !p.buried?.u) add('burial', 'No burial place.');
  }

  const wall = snap.wallById.get(id);
  const wallCall = wall ? `get_wall {"id":"${id}"}` : undefined;
  const parents = p.parents.filter((x) => idx.pos.has(x));
  if (parents.length === 0) add('parents', 'Neither parent is on record.', wallCall);
  else if (parents.length === 1) add('parents', `Only one parent is on record (${nameOf(snap, parents[0] as string)}).`, wallCall);
  for (const x of (p.leadParents ?? []).filter((y) => idx.pos.has(y))) add('possible-parent', `${nameOf(snap, x)} is only a possible parent (a lead, not proven).`, `get_person {"id":"${x}"}`);
  if (wall) {
    const checked = wall.last_checked ? `last checked ${wall.last_checked}${wall.stale ? ' (more than six months ago)' : ''}` : 'never checked';
    add('end-of-line', `End of this line: verdict "${wall.verdict}", ${checked}, ${page.wall?.searched ?? 0} searches logged, ${(wall.not_yet ?? []).length} not yet searched.`, wallCall);
    if (wall.recheck?.length) add('recheck', `${wall.recheck.length} re-check search${wall.recheck.length === 1 ? '' : 'es'} to run again${wall.stale ? ' (due now)' : ''}.`, wallCall);
  }

  for (const l of links.parents) if (l.grade === 'probable' || l.grade === 'lead') add('weak-link', `The link to the parent ${l.name} is only ${l.grade === 'lead' ? 'a lead' : 'probable'}.`);

  if (!page.sources.length) add('no-sources', 'No source at all is cited for this person.');
  const bare = [
    ...links.parents.filter((l) => l.basis === 'none').map((l) => `parent ${l.name}`),
    ...links.partners.filter((l) => l.basis === 'none').map((l) => `marriage or partnership with ${l.name}`),
    ...links.children.filter((l) => l.basis === 'none').map((l) => `child ${l.name}`),
  ];
  if (bare.length) add('unsourced-link', `No source for ${bare.length === 1 ? 'the family link' : `${bare.length} family links`}: ${bare.slice(0, 8).join('; ')}${bare.length > 8 ? '; …' : ''}.`, `get_person_records {"id":"${id}","sections":["links"]}`);
  const lines = entries(life).filter((e) => (e.type === 'event' || e.type === 'occupation' || e.type === 'service' || e.type === 'milestone' || e.type === 'self') && !e.marriage && !e.sources.length);
  if (lines.length) add('unsourced-facts', `${lines.length} dated line${lines.length === 1 ? '' : 's'} of their life (events, work, service, milestones) cite${lines.length === 1 ? 's' : ''} no source.`, `get_person_records {"id":"${id}"}`);
  const undated = p.spouses.filter((x) => idx.pos.has(x.id) && !p.unions?.find((u) => u.id === x.id)?.start && !x.m).map((x) => nameOf(snap, x.id));
  if (undated.length) add('marriage-date', `No date or place for the marriage or partnership with ${undated.join(', ')}.`);

  for (const a of page.alternates.filter((x) => x.grade !== 'rejected')) {
    const what = FIELD_WORDS[a.field] ?? a.field.replace(/[._-]+/g, ' ');
    add('records-disagree', `Records disagree about ${what}: ${a.preferred ? `the record keeps "${shorten(a.preferred, 80)}", ` : ''}another source says "${shorten(a.value, 80)}"${a.src.length ? ` [${a.src.join(', ')}]` : ''}.`);
  }

  for (const a of page.actions.filter((x) => x.status !== 'done' && x.status !== 'set aside')) {
    add('help-wanted', `Help wanted (${a.value}, ${a.status}${AGENT_KINDS.includes(a.kind) ? ', an assistant can do it' : ''}): ${a.title}.`, `get_action {"id":"${a.id}"}`);
  }

  const snippets = page.sources.filter((s) => s.checked === 'snippet').map((s) => s.n);
  if (snippets.length) add('unread-sources', `${snippets.length} cited source${snippets.length === 1 ? ' was' : 's were'} seen only as a search snippet, not read in full: ${snippets.slice(0, 12).join(', ')}.`);
  const dead = page.sources.filter((s) => s.dead && !s.wb && !s.copy?.length).map((s) => s.n);
  if (dead.length) add('dead-links', `Dead link with no saved copy on source ${dead.slice(0, 12).join(', ')}.`);
  if (!p.narrative) add('no-story', 'No life story has been written on their page.');
  if (!page.media.length) add('no-picture', 'No picture of them is on their page.');
  return out;
}

// ---------------------------------------------------------------------------------------------
// get_person
// ---------------------------------------------------------------------------------------------

/** What `get_person_records` holds for this person, counted, so that nothing on the page is missed. */
function counts(r: Read): Record<string, number> {
  const all = entries(r.life);
  const n = (f: (e: LifeEntry) => boolean): number => all.filter(f).length;
  const out: Record<string, number> = {
    work: n((e) => e.type === 'occupation'),
    service: n((e) => e.type === 'service'),
    milestones: n((e) => e.type === 'milestone'),
    homes: n((e) => e.type === 'home'),
    events: n((e) => e.type === 'self' || Boolean(e.marriage)),
    journeys: n((e) => e.type === 'journey'),
    names: r.page.names.length,
    disputed: r.page.alternates.length,
    ties: r.page.associations.length,
    enslaved: r.enslaved.length,
    places: r.page.visit.length,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v > 0));
}

function namesOfPerson(p: PersonPage['person'], names: PersonPage['names']): Record<string, unknown> {
  const others = names.length ? names.map((n) => lean({ name: n.full, kind: n.kind, from: n.fromYear ?? undefined, src: n.src })) : (p.aka ?? []).map((a) => ({ name: a }));
  return lean({
    given: p.given,
    middle: p.middle,
    surname: p.surname,
    surnameAtBirth: p.surnameAtBirth,
    surnameAtBirthDerived: p.birthSurnameDerived ? 'Read from a parent\'s surname inside the name, not recorded.' : undefined,
    middleAtBirth: p.birthMiddle,
    nameAtBirth: p.nameAtBirth,
    readFromName: [p.middleDerived && 'middle', p.birthMiddleDerived && 'middleAtBirth'].filter(Boolean),
    knownAs: p.nickname,
    prefix: p.prefix,
    suffix: p.suffix,
    otherNames: others.slice(0, OTHER_NAMES_MAX),
    otherNamesTotal: others.length > OTHER_NAMES_MAX ? others.length : undefined,
  });
}

/** The record's own fields of a person that an answer does not repeat: said elsewhere in it, or only of use in a browser. */
const ELSEWHERE = new Set(['photo', 'media', 'narrative', 'summary', 'bio', 'aka', 'given', 'middle', 'middleDerived', 'surname', 'nickname', 'birthSurname', 'birthSurnameDerived', 'surnameAtBirth', 'birthMiddle', 'birthMiddleDerived', 'nameAtBirth', 'prefix', 'suffix', 'unions', 'parents', 'leadParents', 'spouses', 'steps', 'adoptive', 'isNew', 'overlay']);

export async function personAnswer(ctx: ToolContext, id: string, full: boolean): Promise<Record<string, unknown>> {
  const r = await read(ctx, id);
  const { snap, page, life } = r;
  const p = page.person;

  const person: Record<string, unknown> = { id, name: p.name, url: profileUrl(ctx.deps, id), names: namesOfPerson(p, page.names) };
  for (const [k, v] of Object.entries(p)) if (k !== 'id' && k !== 'name' && !ELSEWHERE.has(k)) person[k] = k === 'wall' ? plain(v) : k === 'unconfirmed' && p.unconfirmed ? UNCONFIRMED[p.unconfirmed] : v;
  // the record's own words and generations count from the root children: for a member with a person, theirs instead
  const me = viewerOf(snap, ctx.user.personId);
  if (me) {
    for (const k of ['rel', 'gen', 'side', 'stepGen', 'possible', 'relVia']) delete person[k];
    Object.assign(person, asSeenBy(me, id, p));
  }
  if (Object.keys(page.fieldSources).length) person.fieldSources = page.fieldSources;

  const out: Record<string, unknown> = { person, family: familyOf(ctx, r, id) };
  const gaps = gapsOf(r, id);
  out.gaps = gaps.slice(0, GAPS_MAX);
  if (gaps.length > GAPS_MAX) out.gapsTotal = gaps.length;
  const searched = searchedBefore(page.searches);
  if (searched) out.searchedBefore = searched;
  if (page.about) out.about = lean({ text: page.about.text, by: page.about.by?.name, inTheirOwnWords: page.about.own || undefined });
  if (p.narrative) out.story = p.narrative;
  if (page.stories.length) out.chapters = page.stories.map((s) => ({ slug: s.slug, title: s.title }));
  const journeys = entries(life).filter((e) => e.type === 'journey' && e.journey);
  if (journeys.length) out.journeys = journeys.slice(0, 20).map((e) => lean({ id: e.journey!.id, title: e.journey!.title, year: e.year ?? undefined, from: e.journey!.from?.name, to: e.journey!.to?.name, grade: e.journey!.grade }));
  if (page.service.length) out.service = page.service.map((e) => lean({ war: e.label ?? snap.service?.wars.find((w) => w.id === e.war)?.label ?? e.war, unit: e.unit, rank: e.rank, from: e.from, to: e.to, grade: e.grade }));
  // `cite`: the mark that cites one again in the life story
  out.sources = page.sources.map((s) => ({ ...sourceView(s), cite: `[^${s.n}]` }));
  if (page.media.length) {
    out.media = page.media.map((m) => lean({ id: m.id, kind: m.kind, caption: m.caption, year: m.year, credit: m.credit, page_url: m.page_url, portrait: m.avatarFor === id || undefined }));
    out.mediaNote = 'The images themselves are on the profile page (url), behind the site login.';
  }
  const scope = page.research;
  const research: Record<string, unknown> = { open: scope.open, reason: scope.reason, explanation: SCOPE_EXPLANATION[scope.reason] };
  if ('via' in scope && scope.via) research.openedBy = ref(ctx, snap, scope.via.personId);
  if (scope.open || id === ctx.user.personId) research.next = `get_person_for_update {"id":"${id}"}, then update_person`;
  out.research = research;
  const more = counts(r);
  if (Object.keys(more).length) out.moreOnRecord = { ...more, next: `get_person_records {"id":"${id}"}` };

  if (!full) fit(out, id);
  return out;
}

/** Shortens the longest parts, in order, until the answer is about the budget, and says that it did. */
function fit(out: Record<string, unknown>, id: string): void {
  const size = () => JSON.stringify(out).length;
  if (size() <= PERSON_BUDGET) return;
  const cut: string[] = [];
  const sources = out.sources as Record<string, unknown>[];
  for (const s of sources) {
    delete s.says;
    delete s.quote;
    delete s.archivedCopy;
  }
  cut.push('the sources\' wording');
  const person = out.person as Record<string, unknown>;
  if (size() > PERSON_BUDGET && typeof person.changes === 'string' && person.changes.length > 500) {
    person.changes = shorten(person.changes, 500);
    cut.push('the research note (`changes`)');
  }
  if (size() > PERSON_BUDGET && Array.isArray(out.media)) {
    out.media = (out.media as Record<string, unknown>[]).map((m) => lean({ id: m.id, kind: m.kind, caption: typeof m.caption === 'string' ? shorten(m.caption, 80) : undefined, year: m.year, portrait: m.portrait }));
    cut.push('picture details');
  }
  if (size() > PERSON_BUDGET && typeof out.story === 'string') {
    const story = out.story;
    const room = Math.max(4000, story.length - (size() - PERSON_BUDGET));
    if (room < story.length) {
      const at = story.lastIndexOf('\n\n', room);
      out.story = story.slice(0, at > room / 2 ? at : room).trimEnd() + '\n\n…';
      out.storyShortened = { shown: (out.story as string).length, of: story.length };
      cut.push('the end of the story');
    }
  }
  out.note = `Shortened to fit: ${cut.join(', ')}. get_person {"id":"${id}","full":true} returns everything.`;
}

// ---------------------------------------------------------------------------------------------
// get_person_records
// ---------------------------------------------------------------------------------------------

export const SECTIONS = ['work', 'service', 'milestones', 'homes', 'events', 'journeys', 'names', 'disputed', 'ties', 'enslaved', 'pictures', 'places', 'links', 'notes'] as const;
export type Section = (typeof SECTIONS)[number];
const SECTION_DEFAULT = 40;
const SECTION_ASKED = 200;

const TIE_WORDS: Record<string, string> = { guardian: 'guardian', godparent: 'godparent', witness: 'witness', bondsman: 'bondsman', executor: 'executor', administrator: 'estate administrator', apprentice: 'apprentice', master: 'master', neighbour: 'neighbour' };
/** Ties that read the same from both sides. */
const MUTUAL: Record<string, string> = { comrade: 'Served alongside', other: 'Connected with' };

const dateText = (d: { text: string; year: number | null } | undefined): string | undefined => d?.text || (d?.year === null || d?.year === undefined ? undefined : String(d.year));

export async function recordsAnswer(ctx: ToolContext, id: string, asked: readonly Section[] | undefined): Promise<Record<string, unknown>> {
  const r = await read(ctx, id);
  const { snap, page, life, links, enslaved } = r;
  const all = entries(life);
  const cited = new Set<number>();
  const cite = (src: readonly number[] | undefined): number[] | undefined => {
    for (const n of src ?? []) cited.add(n);
    return src?.length ? [...src] : undefined;
  };
  const who = (b: { id: string } | null | undefined) => (b ? ref(ctx, snap, b.id) : undefined);
  const placeName = (e: LifeEntry): string | undefined => e.placeText || e.place?.name;
  const wants = (s: Section): boolean => !asked || asked.includes(s);
  const max = asked ? SECTION_ASKED : SECTION_DEFAULT;
  const out: Record<string, unknown> = { person: ref(ctx, snap, id) };
  const cut: Record<string, number> = {};
  const put = <T>(s: Section, items: T[], shape: (x: T) => Record<string, unknown>) => {
    if (!wants(s)) return;
    if (!items.length) {
      if (asked) out[s] = [];
      return;
    }
    if (items.length > max) cut[s] = items.length;
    out[s] = items.slice(0, max).map((x) => lean(shape(x)));
  };

  put('work', all.filter((e) => e.type === 'occupation' && e.occupation), (e) => {
    const o = e.occupation!;
    return { title: o.title, sector: o.sector, organization: o.organization?.name, place: o.placeText || o.place?.name, from: dateText(o.from), to: dateText(o.to), note: o.note, grade: o.grade, src: cite(o.sources) };
  });
  put('service', all.filter((e) => e.type === 'service' && e.service), (e) => {
    const s = e.service!;
    return {
      conflict: s.conflict?.name, side: s.side?.name, organization: s.organization?.name === s.unit ? undefined : s.organization?.name, unit: s.unit, rank: s.rank, from: dateText(s.from), to: dateText(s.to), endedAs: s.endedAs, ended: s.ended, fate: s.fate, grade: s.grade, src: cite(s.sources),
      battles: s.battles.map((b) => lean({ name: b.name, date: dateText(b.date), presence: b.presence, outcome: b.outcome === 'none-recorded' ? undefined : b.outcome, note: b.note, grade: b.grade })),
    };
  });
  put('milestones', all.filter((e) => e.type === 'milestone' && e.milestone), (e) => {
    const m = e.milestone!;
    return { kind: e.kind, title: m.title, date: e.date || (e.year === null ? undefined : String(e.year)), end: dateText(m.end), place: placeName(e), organization: m.organization?.name, outcome: m.outcome, detail: m.detail, text: (m as { text?: string }).text, grade: m.grade, src: cite(e.sources) };
  });
  put('homes', all.filter((e) => e.type === 'home'), (e) => ({ date: e.date || (e.year === null ? undefined : String(e.year)), endYear: e.endYear, place: placeName(e), text: e.text, src: cite(e.sources) }));
  put('events', all.filter((e) => e.type === 'self' || Boolean(e.marriage) || (asked && (e.type === 'event' || e.type === 'fact'))), (e) => ({
    kind: e.kind, date: e.date || (e.year === null ? undefined : String(e.year)), text: e.text, place: placeName(e), src: cite(e.sources),
    addedByThemselves: e.type === 'self' || undefined, waitingForApproval: e.pending,
  }));
  put('journeys', all.filter((e) => e.type === 'journey' && e.journey), (e) => {
    const j = e.journey!;
    return { id: j.id, title: j.title, kind: j.kind, date: e.date, from: j.from?.name, to: j.to?.name, via: j.via.map((v) => v.name), means: j.means, vessel: j.vessel, role: j.role, age: j.age, grade: j.grade, companions: j.companionIds.slice(0, 20).map((x) => ref(ctx, snap, x)), src: cite(e.sources) };
  });
  put('names', page.names, (n) => ({ name: n.full, kind: n.kind, given: n.given, surname: n.surname, from: n.fromYear ?? undefined, src: cite(n.src) }));
  put('disputed', page.alternates, (a) => ({ field: a.field, recordKeeps: a.preferred, anotherSourceSays: a.value, why: a.note, grade: a.grade, src: cite(a.src) }));
  put('ties', page.associations, (a) => {
    const other = a.other?.name || a.otherName || 'someone';
    const word = TIE_WORDS[a.kind] ?? a.kind;
    const say = MUTUAL[a.kind] ? `${MUTUAL[a.kind]} ${other}.` : a.direction === 'of' ? `${other} was this person's ${word}.` : `This person was the ${word} of ${other}.`;
    return { say, kind: a.kind, other: who(a.other) ?? (a.otherName ? { name: a.otherName, noProfile: true } : undefined), date: dateText(a.date), note: a.note, src: cite(a.src) };
  });
  put('enslaved', enslaved, (e) => ({
    role: e.heldBy?.id === id ? 'held by this person' : e.receivedBy?.id === id ? 'received by this person' : e.linkedPerson?.id === id ? 'this person, while enslaved' : 'record',
    name: e.name, description: e.description, sex: e.sex, age: e.age, record: e.record, date: dateText(e.date), place: e.placeText || e.place?.name, happened: e.dispositionText || e.disposition, valuation: e.valuation, heldBy: who(e.heldBy), receivedBy: who(e.receivedBy) ?? e.receivedByName, note: e.note, src: cite(e.src),
  }));
  // the pictures of the record, and the person's own that no administrator has looked at yet (shown to them alone)
  const waiting = all.filter((e) => e.type === 'picture' && e.pending);
  put('pictures', [...page.media.map((m) => ({ id: m.id, kind: m.kind, caption: m.caption, year: m.year, credit: m.credit, page_url: m.page_url, place: m.place, portrait: m.avatarFor === id || undefined })), ...waiting.map((e) => ({ id: String((e.media as { id?: unknown } | undefined)?.id ?? ''), kind: undefined, caption: e.text, year: e.year ?? undefined, credit: undefined, page_url: undefined, place: e.placeText, portrait: undefined, waitingForApproval: true }))], (m) => ({ ...m }));
  put('places', page.visit, (v) => ({ title: v.title, institution: v.institution, town: v.town, region: v.region, country: v.country, kind: v.kind, relevance: v.relevance, what: v.what, catalogue: v.catalogue, url: v.url, visiting: v.visit_note, nearHome: v.near_home ? true : undefined }));
  if (wants('links')) {
    const link = (l: { id: string; name: string; grade: string; evidence: string; sources: number[]; basis: string }) =>
      lean({ ...ref(ctx, snap, l.id), grade: l.grade, argument: plain(l.evidence), src: cite(l.sources), basis: l.basis });
    out.links = lean({ parents: links.parents.map(link), partners: links.partners.map(link), children: links.children.map(link) });
    out.linksBasis = 'link: the source is cited for this family link itself; both: both people cite it; child: only the child\'s entry cites it; none: no source.';
  }
  if (wants('notes')) {
    const notes = lean({ researchNote: page.person.changes, evidence: page.person.evidence, wallNote: page.person.wall ? plain(page.person.wall) : undefined });
    if (Object.keys(notes).length) out.notes = notes;
  }

  const sources = [...cited].sort((a, b) => a - b).map((n) => snap.sourceByN.get(n)).filter((s) => s !== undefined);
  if (sources.length) out.sources = sources.map((s) => lean({ n: s.n, title: s.title, kind: s.kind, checked: s.checked, url: s.url, says: sources.length <= 40 && s.says ? shorten(s.says, 200) : undefined }));
  if (Object.keys(cut).length) out.truncated = { totals: cut, note: `Some lists are cut at ${max}. Ask again with "sections": [that one] for up to ${SECTION_ASKED}.` };
  return out;
}
