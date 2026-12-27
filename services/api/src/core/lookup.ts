/**
 * What a page asks of the whole record while somebody types or filters (docs/spec.md, "Pictures, namesakes and
 * places"): who is already there by a name, which places the record uses, and the list of journeys a page at a
 * time. Each is the pages' own code run over the record in memory, which is loaded without the people, fields
 * and links an administrator has hidden.
 */
import { foldSearch, journeyHaystack, journeyPlaceName } from '../../../../web/src/journey-find.ts';
import { nameWords, sameName } from '../../../../web/src/person-match.ts';
import type { MatchPerson } from '../../../../web/src/person-match.ts';
import { knownPlaces, recordCountries } from '../../../../web/src/place-known.ts';
import type { KnownPlace } from '../../../../web/src/place-known.ts';
import { listJourneys } from './journeys';
import type { JourneyBrief } from './journeys';
import type { Viewer } from './relative';
import type { Snapshot } from './snapshot';
import type { TreeIndex } from './tree';
import { ancestryOf, firstThatFit, pageWithCast, personViews } from './viewer';
import type { PersonView } from './viewer';

// ---------------------------------------------------------------------------------------------
// who is already in the record by a name
// ---------------------------------------------------------------------------------------------

export const NAMESAKES_DEFAULT_LIMIT = 5;
export const NAMESAKES_MAX_LIMIT = 20;

/** The first and last word of a name: every match of `sameName` shares them with what was typed. */
const ends = (name: string): string | null => {
  const w = nameWords(name);
  return w.length > 1 ? `${w[0]} ${w[w.length - 1]}` : null;
};
/** Positions by the ends of each of their names, made once: reading every name for each keystroke is too slow for a large record. */
const byEnds = new WeakMap<TreeIndex, Map<string, number[]>>();
function sharing(idx: TreeIndex, key: string): number[] {
  let map = byEnds.get(idx);
  if (!map) {
    byEnds.set(idx, (map = new Map()));
    for (let i = 0; i < idx.light.length; i++) {
      const p: MatchPerson = idx.light[i];
      for (const k of new Set([p.name, ...(p.aka ?? [])].map(ends))) {
        if (k === null) continue;
        const list = map.get(k);
        if (list) list.push(i);
        else map.set(k, [i]);
      }
    }
  }
  return map.get(key) ?? [];
}

export interface Namesakes {
  /** Whole names first, then in the index's order: what the pages' own check finds (web/src/person-match.ts `sameName`). */
  people: PersonView[];
  /** Those of them whose whole name is the one typed. */
  whole: string[];
  /** Their parents who are not among them: a line of the list says whose child each is. */
  cast: PersonView[];
}

export function namesakesOf(snap: Snapshot, name: string, limit: number, exclude: ReadonlySet<string>, me: Viewer | null): Namesakes {
  const idx = snap.index;
  const key = ends(name);
  const near = key === null ? [] : sharing(idx, key).map((i) => idx.light[i]).filter((p) => !exclude.has(p.id));
  const hits = sameName(name, near, limit);
  const people = firstThatFit(snap, hits.map((h) => idx.pos.get(h.person.id) as number), me);
  const sent = new Set(people.map((p) => idx.pos.get(p.id) as number));
  const parents = people.flatMap((p) => idx.parents[idx.pos.get(p.id) as number]).filter((i) => !sent.has(i));
  return { people, whole: hits.slice(0, people.length).filter((h) => h.whole).map((h) => h.person.id), cast: personViews(snap, parents, me) };
}

// ---------------------------------------------------------------------------------------------
// the places the record uses
// ---------------------------------------------------------------------------------------------

export const PLACES_DEFAULT_LIMIT = 20;
export const PLACES_MAX_LIMIT = 300;

const places = new WeakMap<Snapshot, { known: KnownPlace[]; countries: [string, number][] }>();
function recordPlaces(snap: Snapshot): { known: KnownPlace[]; countries: [string, number][] } {
  let had = places.get(snap);
  if (had) return had;
  const others: { name: string; cc: string; rg: string }[] = [];
  for (const list of snap.homes.values()) for (const h of list) others.push({ name: h.place ?? '', cc: h.cc ?? '', rg: h.cc ? (h.rg ?? '') : '' });
  for (const j of listJourneys(snap)) {
    for (const p of [j.from, j.to, ...j.via]) if (p) others.push({ name: journeyPlaceName(p), cc: p.cc, rg: p.cc ? p.rg : '' });
  }
  const { known, count } = knownPlaces(snap.index.light, others);
  places.set(snap, (had = { known, countries: recordCountries(count).map((cc): [string, number] => [cc, count[cc]]) }));
  return had;
}

/** The countries, the most used first; and the places whose town holds `q`, in the country and region asked: the town typed first, then by town. */
export function placesLike(snap: Snapshot, ask: { q: string; cc: string; rg: string; limit: number }): { countries: [string, number][]; places: { name: string; cc: string; rg: string }[] } {
  const { known, countries } = recordPlaces(snap);
  const want = foldSearch(ask.q);
  const found = known
    .filter((k) => (!ask.cc || k.p.cc === ask.cc) && (!ask.rg || k.p.rg === ask.rg))
    .map((k) => ({ k, town: foldSearch(k.p.town) }))
    .filter((x) => x.town.includes(want))
    .sort((a, b) => Number(b.town === want) - Number(a.town === want) || a.k.p.town.localeCompare(b.k.p.town));
  return { countries, places: found.slice(0, ask.limit).map(({ k }) => ({ name: k.name, cc: k.p.cc, rg: k.p.rg })) };
}

// ---------------------------------------------------------------------------------------------
// journeys, a page at a time
// ---------------------------------------------------------------------------------------------

export const JOURNEYS_DEFAULT_LIMIT = 100;
export const JOURNEYS_MAX_LIMIT = 200;

/**
 * One person's family as the list of journeys means it (web/src/journey.ts `startFamily`): them, their direct
 * ancestors (proven ones), everyone descended from any of those, and the husbands and wives of them all.
 */
export function familyOf(snap: Snapshot, id: string, leads: boolean): Set<string> {
  const idx = snap.index;
  const found = ancestryOf(idx, id);
  const blood = new Set<number>([idx.pos.get(id) as number]);
  for (const a of leads ? found.leads : found.proven) if (!a.lead) blood.add(idx.pos.get(a.id) as number);
  // a set is walked in the order added to, those added while walking included
  for (const i of blood) for (const c of idx.children[i]) blood.add(c);
  const all = new Set(blood);
  for (const i of blood) for (const s of idx.spouses[i]) all.add(s);
  return new Set([...all].map((i) => idx.people[i].id));
}

export interface JourneyPage {
  /** How many the list holds, the family and the search applied. */
  total: number;
  offset: number;
  /** How many there are with the other filters alone, and how many of those are the family's. */
  all: number;
  inFamily: number;
  /** True when everyone's are listed: the family was not asked for, or none of the journeys is theirs. */
  everyone: boolean;
  /** The list by decade, in its order: [the decade, or null for those without a year; how many]. */
  decades: [number | null, number][];
  journeys: JourneyBrief[];
  /** Everyone who travelled on those sent. */
  cast: PersonView[];
}

const haystacks = new WeakMap<Snapshot, Map<string, string>>();

export function journeyPage(snap: Snapshot, journeys: readonly JourneyBrief[], ask: { family: boolean; leads: boolean; q: string; offset: number; limit: number }, as: string | null, me: Viewer | null): JourneyPage {
  const family = as ? familyOf(snap, as, ask.leads) : null;
  const theirs = (j: JourneyBrief): boolean => !family || j.people.some((id) => family.has(id));
  const inFamily = journeys.filter(theirs).length;
  const everyone = !ask.family || !family || !inFamily;
  let hay = haystacks.get(snap);
  if (!hay) haystacks.set(snap, (hay = new Map()));
  const nameOf = (id: string) => {
    const i = snap.index.pos.get(id);
    return i === undefined ? undefined : snap.index.light[i].name;
  };
  const q = foldSearch(ask.q.trim());
  const list = journeys.filter((j) => {
    if (!everyone && !theirs(j)) return false;
    if (!q) return true;
    let text = hay.get(j.id);
    if (text === undefined) hay.set(j.id, (text = journeyHaystack(j, nameOf)));
    return text.includes(q);
  });
  const decades: [number | null, number][] = [];
  for (const j of list) {
    const year = j.depart.year ?? j.arrive.year;
    const decade = year === null ? null : Math.floor(year / 10) * 10;
    const last = decades[decades.length - 1];
    if (last && last[0] === decade) last[1]++;
    else decades.push([decade, 1]);
  }
  const page = pageWithCast(snap, list.slice(ask.offset, ask.offset + ask.limit), (j) => j.people, me);
  return { total: list.length, offset: ask.offset, all: journeys.length, inFamily, everyone, decades, journeys: page.rows, cast: page.cast };
}
