/**
 * People as one person sees them, ready to send: what the pages ask for a few at a time instead of loading
 * everyone (docs/spec.md, "People a few at a time").
 *
 * Everything here reads the record in memory (`snap.index`), which db/tree-store.ts `loadRecord` has already
 * loaded without the people, fields, pictures and links an administrator has hidden: nobody outside it can be
 * named, found or counted by these answers.
 */
import { ancestorsOf, ancestryTiers, earliestBirth } from '../../../../web/src/ancestry.ts';
import type { StartAncestor } from '../../../../web/src/ancestry.ts';
import { anchor, bare, relate, tieOf } from '../../../../web/src/kinship.ts';
import type { Tie } from '../../../../web/src/kinship.ts';
import { grownOnSite } from '../../../../web/src/grown.ts';
import { confirmedAncestors } from '../../../../web/src/tree3d-shape.ts';
import type { Viewer } from './relative';
import { lightOf, viewerOf } from './relative';
import { positionOf, slugsOf } from './slugs';
import type { Snapshot } from './snapshot';
import type { RelativeSide, TreeIndex } from './tree';
import { graphOf } from './tree';
import type { LightPerson } from './types';

/**
 * The shape of the answers about people, written into their ETags beside the record's own tag: raise it when a
 * field of `PersonView`, or of an answer that has an ETag, changes, so that a browser holding the old shape is
 * not told 304. (core/parts.ts `SHAPE` is the same for the lists in parts.)
 */
export const VIEW_SHAPE = 1;

export const PEOPLE_MAX_WORDS = 100;
export const ANCESTORS_DEFAULT_LIMIT = 400;
export const ANCESTORS_MAX_LIMIT = 1000;
export const HOME_UP = 6;
export const HOME_DOWN = 4;
/** `GET /api/home` never carries more people than this, nearest first; `truncated` says when it was cut. */
export const HOME_MAX_PEOPLE = 1000;
export const HOME_MAX_LINE = 5000;
/** No list of people is let past this many bytes of JSON, however much is on record for each: the page or the list ends early. */
export const PEOPLE_MAX_BYTES = 850_000;
/** A record with nobody at `gen` 0 has everyone on the root line instead: no more of them than this are sent. */
const ROOTS_MAX = 50;

/** The light record without its search text and source count, and with what the person looking sees. */
export type PersonView = Omit<LightPerson, 'q' | 'nsrc' | 'rel' | 'gen' | 'side'> & {
  /** The word of their address: exactly what the browser would build from the whole index. */
  slug: string;
  /** Every child by proven links, in the record's order. */
  children: string[];
  /** Those who name them only as a possible parent. */
  leadChildren?: string[];
  /** The stepchildren their page lists: a husband's or wife's children, and those whose own step link names them. */
  stepChildren?: string[];
  /** What they are to the person looking, with a capital; '' for someone not connected, and for that person themselves. */
  rel: string;
  /** On that person's direct line only (possible parents counted): they 0, ancestors above, descendants below. */
  gen?: number;
  side: RelativeSide | null;
  /** Their Ahnentafel number there: direct ancestors through proven links only, and 1 for the person themselves. */
  ahn?: number;
  /** The link holds only if a possible, unproven parent is the parent. */
  proven?: false;
};

/** The people at the centre of the record, as the pages choose them: `gen` 0, else everyone on the root line. */
export function rootsOf(idx: TreeIndex): number[] {
  const at = (test: (p: LightPerson) => boolean) => idx.light.flatMap((p, i) => (test(p) ? [i] : []));
  const roots = at((p) => p.gen === 0);
  return roots.length ? roots : at((p) => p.side === 'r');
}

/** Whose view an answer is when it is not said: the member's own person, else the first root. Null in a record with neither. */
export function defaultView(snap: Snapshot, personId: string | null | undefined): string | null {
  if (personId && snap.index.pos.has(personId)) return personId;
  const root = rootsOf(snap.index)[0];
  return root === undefined ? null : snap.index.people[root].id;
}

/** Child links the index does not keep: by position, those whose own step link (with no marriage behind it) names the person. */
const stepLinks = new WeakMap<TreeIndex, Map<number, number[]>>();
function ownStepChildren(idx: TreeIndex, i: number): readonly number[] {
  let found = stepLinks.get(idx);
  if (!found) {
    stepLinks.set(idx, (found = new Map()));
    for (let c = 0; c < idx.light.length; c++) {
      for (const s of idx.light[c].steps ?? []) {
        const parent = s && !s.via ? idx.pos.get(s.id) : undefined;
        if (parent === undefined) continue;
        const list = found.get(parent);
        if (!list) found.set(parent, [c]);
        else if (!list.includes(c)) list.push(c);
      }
    }
  }
  return found.get(i) ?? [];
}

/** The stepchildren a person's page lists: web/src/views.ts, `stepKids`. */
function stepChildrenOf(idx: TreeIndex, i: number): number[] {
  const id = idx.people[i].id;
  const seen = new Set(idx.children[i]);
  const out: number[] = [];
  const add = (c: number, listed = true) => {
    if (c === i || seen.has(c)) return;
    seen.add(c);
    if (listed) out.push(c);
  };
  for (const s of idx.light[i].spouses) {
    const at = idx.pos.get(s.id);
    // a wife's child from after this marriage is no stepchild
    for (const c of at === undefined ? [] : idx.children[at]) add(c, idx.light[c].steps?.find((x) => x.id === id)?.kind !== 'earlier');
  }
  for (const c of ownStepChildren(idx, i)) add(c);
  return out;
}

/** One person as `me` sees them. */
export function personView(snap: Snapshot, i: number, me: Viewer | null): PersonView {
  const idx = snap.index;
  const ids = (list: readonly number[]) => list.map((c) => idx.people[c].id);
  const { q: _q, nsrc: _nsrc, rel: _rel, gen: _gen, side: _side, steps, relVia, ...light } = idx.light[i];
  const r = me?.relativeAt(i);
  const out: PersonView = { ...light, slug: slugsOf(idx).slug(light.id), children: ids(idx.children[i]), rel: r && light.id !== me?.id ? r.label : '', side: r?.side ?? null };
  // the loader keeps a step link whose marriage was to somebody hidden: neither page nor id of theirs is given away
  const known = steps?.filter((s) => idx.pos.has(s.id) && (!s.via || idx.pos.has(s.via)));
  if (known?.length) out.steps = known;
  if (typeof relVia === 'string' && idx.pos.has(relVia)) out.relVia = relVia;
  if (idx.leadChildren[i].length) out.leadChildren = ids(idx.leadChildren[i]);
  const step = stepChildrenOf(idx, i);
  if (step.length) out.stepChildren = ids(step);
  const gen = me?.genAt(i);
  if (gen !== undefined) out.gen = gen;
  const ahn = me?.ahnAt(i);
  if (ahn !== undefined) out.ahn = ahn;
  if (r && !r.proven) out.proven = false;
  return out;
}

/** Several people, each once, in the order given. */
export function personViews(snap: Snapshot, positions: Iterable<number>, me: Viewer | null): PersonView[] {
  return [...new Set(positions)].map((i) => personView(snap, i, me));
}

/** The same, as many of the first as fit in `PEOPLE_MAX_BYTES` (one at least). */
export function firstThatFit(snap: Snapshot, positions: readonly number[], me: Viewer | null): PersonView[] {
  const out: PersonView[] = [];
  let bytes = 0;
  for (const i of positions) {
    const p = personView(snap, i, me);
    bytes += Buffer.byteLength(JSON.stringify(p));
    if (out.length && bytes > PEOPLE_MAX_BYTES) break;
    out.push(p);
  }
  return out;
}

/**
 * A page of rows with the people each names (`cast`, each once): as many of the first rows as fit, with those
 * people, in `PEOPLE_MAX_BYTES` (one row at least). An id that names nobody in the record is passed over.
 */
export function pageWithCast<T>(snap: Snapshot, rows: Iterable<T>, namedBy: (row: T) => Iterable<string>, me: Viewer | null): { rows: T[]; cast: PersonView[] } {
  const out: T[] = [];
  const cast = new Map<number, PersonView>();
  let bytes = 0;
  for (const row of rows) {
    const more = new Map<number, PersonView>();
    let size = Buffer.byteLength(JSON.stringify(row));
    for (const id of namedBy(row)) {
      const i = snap.index.pos.get(id);
      if (i === undefined || cast.has(i) || more.has(i)) continue;
      const p = personView(snap, i, me);
      more.set(i, p);
      size += Buffer.byteLength(JSON.stringify(p));
    }
    if (out.length && bytes + size > PEOPLE_MAX_BYTES) break;
    bytes += size;
    out.push(row);
    for (const [i, p] of more) cast.set(i, p);
  }
  return { rows: out, cast: [...cast.values()] };
}

// ---------------------------------------------------------------------------------------------
// people by id or by address
// ---------------------------------------------------------------------------------------------

/** The people some words name, each once, in the order first asked for. */
export function findPeople(snap: Snapshot, words: readonly string[], me: Viewer | null): { people: PersonView[]; found: Record<string, string>; missing: string[] } {
  const found: [string, number][] = [];
  const missing: string[] = [];
  for (const w of new Set(words)) {
    const i = positionOf(snap.index, w);
    if (i === undefined) missing.push(w);
    else found.push([w, i]);
  }
  return { people: personViews(snap, found.map((f) => f[1]), me), found: Object.fromEntries(found.map(([w, i]) => [w, snap.index.people[i].id])), missing };
}

// ---------------------------------------------------------------------------------------------
// ancestors
// ---------------------------------------------------------------------------------------------

export interface AncestrySummary {
  /** The headline, as Home and the Tree say it: proven ancestors, and their generations. */
  ancestors: number;
  generations: number;
  /** How many more are reached only through an unproven lead. */
  leads: number;
  /** The earliest year of birth among the proven ancestors; 0 when none is known. */
  earliest: number;
}

interface Ancestry {
  summary: AncestrySummary;
  /** Every ancestor by proven links, whatever their grade; and with possible parents standing in where a proven one is missing. */
  proven: StartAncestor[];
  leads: StartAncestor[];
}

/** The last few people whose ancestors were asked for: a long list is read a page at a time. */
const ANCESTRIES_KEPT = 4;
const ancestries = new WeakMap<TreeIndex, Map<string, Ancestry>>();

/** One person's ancestors and the counts of them: the pages' own code (web/src/ancestry.ts), run over the index. */
export function ancestryOf(idx: TreeIndex, id: string): Ancestry {
  let kept = ancestries.get(idx);
  if (!kept) ancestries.set(idx, (kept = new Map()));
  let a = kept.get(id);
  if (!a) {
    const of = (x: string) => lightOf(idx, x);
    const { proven, ...counts } = ancestryTiers(id, of);
    a = { summary: { ...counts, earliest: earliestBirth(proven, of) }, proven: ancestorsOf(id, false, of), leads: ancestorsOf(id, true, of) };
  }
  kept.delete(id);
  kept.set(id, a);
  if (kept.size > ANCESTRIES_KEPT) kept.delete(kept.keys().next().value as string);
  return a;
}

export interface AncestorsPage {
  person: string;
  summary: AncestrySummary;
  /** How many there are in all, with or without leads as asked. */
  total: number;
  /** In Ahnentafel order, counted from `person`: exactly what the browser's `A.ancestors()` holds. */
  ancestors: StartAncestor[];
  /** The same people, one for one, as whoever is looking sees them. */
  people: PersonView[];
  /** What to send as `after` for the next page; null on the last. */
  next: string | null;
}

/** One page of a person's ancestors, those after `after`. Null when `after` is not one of them. A page may be shorter than `limit` (`PEOPLE_MAX_BYTES`). */
export function ancestorsPage(snap: Snapshot, id: string, ask: { leads: boolean; after: string; limit: number }, me: Viewer | null): AncestorsPage | null {
  const found = ancestryOf(snap.index, id);
  const list = ask.leads ? found.leads : found.proven;
  const from = ask.after ? list.findIndex((a) => a.id === ask.after) + 1 : 0;
  if (ask.after && !from) return null;
  const people = firstThatFit(snap, list.slice(from, from + ask.limit).map((a) => snap.index.pos.get(a.id) as number), me);
  const ancestors = list.slice(from, from + people.length);
  return { person: id, summary: found.summary, total: list.length, ancestors, people, next: from + ancestors.length < list.length ? (ancestors.at(-1)?.id ?? null) : null };
}

// ---------------------------------------------------------------------------------------------
// how two people are tied
// ---------------------------------------------------------------------------------------------

export interface Tied {
  /** The words: what the first is to the second, "possible …" when only an unproven parent links them. '' for the same person. */
  words: string;
  tie: Tie;
  /** Everyone in it, as positions. */
  people: number[];
}

/** How `a` is tied to `b`, as the pages draw it (web/src/kinship.ts `tieOf`). Null when no link is on record. */
export function tieBetween(idx: TreeIndex, a: number, b: number): Tied | null {
  const g = graphOf(idx);
  const w = relate(g, a, anchor(g, b), () => (g.withLeads ? anchor(g.withLeads, b) : null));
  if (!w) return null;
  const tie = tieOf(g, w);
  const ids = [...tie.shared, ...tie.arms.flatMap((arm) => arm.map((s) => s.id))];
  return { words: bare(w), tie, people: ids.map((id) => idx.pos.get(id) as number) };
}

// ---------------------------------------------------------------------------------------------
// a person's page
// ---------------------------------------------------------------------------------------------

/**
 * Everyone a person's page names in its Family part: the person themselves first, then parents (birth, possible,
 * adoptive), step-parents and the parent each married, children (possible ones too), the other parents of those
 * children, husbands, wives and partners, brothers and sisters (half and step), and stepchildren.
 */
export function closeFamily(idx: TreeIndex, i: number): Set<number> {
  const p = idx.light[i];
  const out = new Set<number>([i]);
  const add = (list: Iterable<number>) => {
    for (const x of list) out.add(x);
  };
  const byId = (ids: readonly (string | undefined)[]) => ids.flatMap((id) => (id !== undefined && idx.pos.has(id) ? [idx.pos.get(id) as number] : []));
  add(idx.parents[i]);
  add(idx.leadParents[i]);
  add(byId(p.adoptive ?? []));
  for (const s of p.steps ?? []) {
    const [step, via] = [byId([s.id]), byId([s.via])];
    if (!step.length || (s.via && !via.length)) continue;
    add([...step, ...via]);
    if (s.kind !== 'earlier') add(idx.children[step[0]]);
  }
  for (const x of idx.parents[i]) add(idx.children[x]);
  add(idx.spouses[i]);
  add(idx.children[i]);
  add(idx.leadChildren[i]);
  for (const c of idx.children[i]) add(idx.parents[c]);
  add(stepChildrenOf(idx, i));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------------------------

/** The numbers on Home (web/src/views.ts `homeNumbers`), counted from its person. */
export interface HomeNumbers extends AncestrySummary {
  /** Relatives, by blood or by marriage, who are living. */
  living: number;
  /** Pictures in the gallery that name the person or a relative. */
  pictures: number;
}

export interface HomeView {
  person: PersonView;
  numbers: HomeNumbers;
  /** The person, their ancestors by proven links six generations up, then their descendants four down with each one's partners. */
  people: PersonView[];
  /** True when there were more of them than an answer holds (`HOME_MAX_PEOPLE`, `PEOPLE_MAX_BYTES`). */
  truncated: boolean;
  /** The Ahnentafel numbers of every confirmed ancestor, nearest first (web/src/tree3d-shape.ts `confirmedAncestors`): what lies beyond those drawn. */
  line: number[];
}

export function homeView(snap: Snapshot, me: Viewer): HomeView {
  const idx = snap.index;
  const start = idx.pos.get(me.id) as number;

  let living = 0;
  for (let i = 0; i < idx.light.length; i++) if (i !== start && idx.light[i].living && me.relativeAt(i)) living++;
  // the person counts as one of their own family here
  const pictures = snap.media.filter((m) => !m.hidden && (m.people ?? []).some((id) => me.relative(id))).length;

  const people = new Set<number>([start]);
  let front = [start];
  for (let d = 0; d < HOME_UP; d++) {
    front = front.flatMap((i) => idx.parents[i]).filter((i) => !people.has(i) && people.add(i));
  }
  front = [start];
  const partners = (i: number) => [...idx.spouses[i], ...idx.children[i].flatMap((c) => idx.parents[c])];
  // the first generation down has the person's own husband or wife for its other parent
  for (const x of partners(start)) people.add(x);
  const down = new Set<number>([start]);
  for (let d = 0; d < HOME_DOWN && people.size <= HOME_MAX_PEOPLE; d++) {
    front = front.flatMap((i) => idx.children[i]).filter((i) => !down.has(i) && down.add(i));
    for (const i of front) people.add(i);
    for (const i of front) for (const x of partners(i)) people.add(x);
  }
  const shown = firstThatFit(snap, [...people].slice(0, HOME_MAX_PEOPLE), me);

  return {
    person: personView(snap, start, me),
    numbers: { ...ancestryOf(idx, me.id).summary, living, pictures },
    people: shown,
    truncated: people.size > shown.length,
    line: confirmedAncestors(me.id, (id) => lightOf(idx, id), grownOnSite(snap.meta)).slice(0, HOME_MAX_LINE).map((a) => a.ahn),
  };
}

/** `GET /api/meta`'s part about people: the member's own person, the roots, and whether the record has any possible parent at all. */
export function whoIsWho(snap: Snapshot, personId: string | null | undefined): { you: PersonView | null; roots: PersonView[]; anyLeads: boolean } {
  const idx = snap.index;
  const as = defaultView(snap, personId);
  const me = viewerOf(snap, as);
  const own = personId ? idx.pos.get(personId) : undefined;
  return {
    you: own === undefined ? null : personView(snap, own, me),
    roots: personViews(snap, rootsOf(idx).slice(0, ROOTS_MAX), me),
    anyLeads: idx.leadParents.some((l) => l.length > 0),
  };
}
