/**
 * What a page asks of the whole record while somebody types or filters (docs/spec.md, "Pictures, namesakes and
 * places"): who is already there by a name, which places the record uses, and the list of journeys a page at a
 * time. Each is the pages' own code run over the record in memory, which is loaded without the people, fields
 * and links an administrator has hidden.
 */
import { journeyHaystack, journeyPlaceName } from '../../../../web/src/journey-find.ts';
import { nameWords, sameName } from '../../../../web/src/person-match.ts';
import type { MatchPerson } from '../../../../web/src/person-match.ts';
import { foldSearch, knownPlaces, placesLike as placesIn, recordCountries } from '../../../../web/src/place-known.ts';
import type { KnownPlace } from '../../../../web/src/place-known.ts';
import { NEAR_KM, nearPlaces, placedNames } from '../../../../web/src/place-near.ts';
import type { PlaceUse, PlacedName } from '../../../../web/src/place-near.ts';
import { placesConcerning } from '../../../../web/src/visit-rank.ts';
import { ELSEWHERE, EVERY_KIND, NEAR, inPageOrder, isShown } from '../../../../web/src/visit-list.ts';
import type { Section, Shown } from '../../../../web/src/visit-list.ts';
import { listJourneys } from './journeys';
import { searchedAs } from './washington';
import type { JourneyBrief } from './journeys';
import type { Viewer } from './relative';
import { otherNames } from './snapshot';
import type { Snapshot } from './snapshot';
import { ancestryOf, firstThatFit, pageWithCast, personViews } from './viewer';
import type { PersonView } from './viewer';
import type { VisitData, VisitEntry } from './types';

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
/** Positions by the ends of each of their names, other names too, made once: reading every name for each keystroke is too slow for a large record. */
const byEnds = new WeakMap<Snapshot, Map<string, number[]>>();
function sharing(snap: Snapshot, key: string): number[] {
  let map = byEnds.get(snap);
  if (!map) {
    byEnds.set(snap, (map = new Map()));
    for (const [i, p] of snap.index.people.entries()) {
      for (const k of new Set([p.name, ...otherNames(snap, p)].map(ends))) {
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
  /** Whole names first, people's own names before their other ones, then the index's order (web/src/person-match.ts `sameName`). */
  people: PersonView[];
  /** Those of them whose whole name, or a whole other name, is the one typed. */
  whole: string[];
  /** By id, the other name that matched, for those whose own name does not match as well. */
  also: Record<string, string>;
  /** Their parents who are not among them: a line of the list says whose child each is. */
  cast: PersonView[];
}

export function namesakesOf(snap: Snapshot, name: string, limit: number, exclude: ReadonlySet<string>, me: Viewer | null): Namesakes {
  const idx = snap.index;
  const key = ends(name);
  const near = key === null ? [] : sharing(snap, key).map((i) => idx.people[i]).filter((p) => !exclude.has(p.id)).map((p): MatchPerson => ({ id: p.id, name: p.name, aka: otherNames(snap, p) }));
  const hits = sameName(name, near, limit);
  const people = firstThatFit(snap, hits.map((h) => idx.pos.get(h.person.id) as number), me);
  const sent = new Set(people.map((p) => idx.pos.get(p.id) as number));
  const parents = people.flatMap((p) => idx.parents[idx.pos.get(p.id) as number]).filter((i) => !sent.has(i));
  const shown = hits.slice(0, people.length);
  return { people, whole: shown.filter((h) => h.whole).map((h) => h.person.id), also: Object.fromEntries(shown.flatMap((h) => (h.also ? [[h.person.id, h.also]] : []))), cast: personViews(snap, parents, me) };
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
  return { countries, places: placesIn(known, ask) };
}

export const NEAR_DEFAULT_LIMIT = 3;
export const NEAR_MAX_LIMIT = 10;

const placed = new WeakMap<Snapshot, PlacedName[]>();
function placedOf(snap: Snapshot): PlacedName[] {
  let had = placed.get(snap);
  if (had) return had;
  const uses: PlaceUse[] = [];
  for (const list of snap.homes.values()) for (const h of list) uses.push({ name: h.place ?? '', cc: h.cc ?? '', rg: h.cc ? (h.rg ?? '') : '', lat: h.lat, lon: h.lon, from: h.year, to: h.endYear });
  for (const j of listJourneys(snap)) {
    const [left, came] = [j.depart.year ?? j.arrive.year, j.arrive.year ?? j.depart.year];
    for (const [p, year] of [[j.from, left], [j.to, came], ...j.via.map((v) => [v, left] as const)] as const) if (p) uses.push({ name: journeyPlaceName(p), cc: p.cc, rg: p.cc ? p.rg : '', lat: p.lat, lon: p.lon, from: year });
  }
  placed.set(snap, (had = placedNames(uses)));
  return had;
}

/** The homes' and journeys' places nearest a position, for the picture forms (web/src/photo-hints.ts). A kilometre more than the page allows: the position comes rounded, and the page measures again from the exact one. */
export function placesNear(snap: Snapshot, ask: { lat: number; lon: number; year: number | null; limit: number }): { name: string; lat: number; lon: number }[] {
  return nearPlaces(placedOf(snap), ask.lat, ask.lon, { year: ask.year, within: NEAR_KM + 1, limit: ask.limit }).map(({ name, lat, lon }) => ({ name, lat, lon }));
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
  /** Everyone who travelled on those sent; nobody when the asker wants none (a picker shows no names). */
  cast: PersonView[];
}

const haystacks = new WeakMap<Snapshot, Map<string, string>>();

/* the words asked for, each to be found somewhere (a picker: "halden 1923") */
const wordsOf = (q: string): string[] => foldSearch(searchedAs(q)).split(/\s+/).filter(Boolean);
/* a journey's years as its line says them (web/src/journey.ts `journeyWhen`): searched with its words by a picker */
const yearsOf = (j: JourneyBrief): string => {
  const a = j.depart.year ?? j.arrive.year, b = j.arrive.year;
  return a === null ? 'date not known' : b !== null && b > a ? `${a}–${b}` : String(a);
};

export function journeyPage(snap: Snapshot, journeys: readonly JourneyBrief[], ask: { family: boolean; leads: boolean; q: string; offset: number; limit: number; words?: boolean; first?: readonly string[]; bare?: boolean }, as: string | null, me: Viewer | null): JourneyPage {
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
  const q = foldSearch(ask.q.trim()), state = searchedAs(q), words = ask.words ? wordsOf(ask.q) : [];
  const found = journeys.filter((j) => {
    if (!everyone && !theirs(j)) return false;
    if (!q) return true;
    let text = hay.get(j.id);
    if (text === undefined) hay.set(j.id, (text = journeyHaystack(j, nameOf)));
    if (!ask.words) return text.includes(q) || text.includes(state);
    const whole = `${text} | ${yearsOf(j)}`;
    return words.every((w) => whole.includes(w));
  });
  // `first`: those most of these people travelled on come first, the rest as they stood (the sort is stable)
  const first = new Set(ask.first ?? []);
  const shared = (j: JourneyBrief): number => j.people.filter((id) => first.has(id)).length;
  const list = first.size ? [...found].sort((a, b) => shared(b) - shared(a)) : found;
  const decades: [number | null, number][] = [];
  for (const j of list) {
    const year = j.depart.year ?? j.arrive.year;
    const decade = year === null ? null : Math.floor(year / 10) * 10;
    const last = decades[decades.length - 1];
    if (last && last[0] === decade) last[1]++;
    else decades.push([decade, 1]);
  }
  const page = pageWithCast(snap, list.slice(ask.offset, ask.offset + ask.limit), (j) => (ask.bare ? [] : j.people), me);
  return { total: list.length, offset: ask.offset, all: journeys.length, inFamily, everyone, decades, journeys: page.rows, cast: page.cast };
}

// ---------------------------------------------------------------------------------------------
// some of the places to visit: those a story shows
// ---------------------------------------------------------------------------------------------

/** Ids of one request. */
export const VISIT_MAX_IDS = 200;

export interface VisitPage {
  /** How many answer the question: more than are here only when they were cut short by their size. */
  total: number;
  entries: VisitEntry[];
  /** Everyone they concern. */
  cast: PersonView[];
}

/** The places of these ids, in the order asked, or (`people`) the few that concern any of these people the most (web/src/visit-rank.ts). */
export function visitsAsked(snap: Snapshot, named: readonly string[], people: boolean, me: Viewer | null): VisitPage {
  const list = people ? placesConcerning(snap.visit?.entries ?? [], new Set(named)).map((x) => x.entry) : named.flatMap((id) => snap.visitById.get(id) ?? []);
  const page = pageWithCast(snap, list, (e) => e.people.map((p) => p.id), me);
  return { total: list.length, entries: page.rows, cast: page.cast };
}

// ---------------------------------------------------------------------------------------------
// the places to visit, a page at a time: the page's list, and the search of the story editor
// ---------------------------------------------------------------------------------------------

export const VISIT_DEFAULT_LIMIT = 24;
export const VISIT_MAX_LIMIT = 200;
export const GROUNDS_DEFAULT_LIMIT = 40;
/** Burial grounds come with the page's first answer while they name no more than this many people (web/src/stories.ts). */
export const GRAVES_AT_ONCE = 400;

export interface VisitAsk {
  /** words that each have to be in the place's title, keeper, town, region or country */
  q: string;
  /** one region (the ids of `regions`) */
  rg: string;
  /** places and burial grounds that concern this person */
  person: string;
  /** the kinds shown ("Names an ancestor", …); all of them when not asked */
  shown: Shown;
  /** those concerning most of these people come first, the rest in the record's order */
  first: readonly string[];
  offset: number;
  limit: number;
  /** no `cast`: a picker shows no names (`cast=0`) */
  bare?: boolean;
}

type Ground = VisitData['graves'][number];

/* the places and the burial grounds that answer the words, the region and the person asked for */
function visitMatching(snap: Snapshot, ask: VisitAsk): { entries: VisitEntry[]; graves: Ground[] } {
  const words = wordsOf(ask.q);
  const has = (...text: (string | undefined)[]): boolean => {
    if (!words.length) return true;
    const hay = foldSearch(text.filter(Boolean).join(' | '));
    return words.every((w) => hay.includes(w));
  };
  const at = (rg: string, people: readonly { id: string }[]): boolean => (!ask.rg || rg === ask.rg) && (!ask.person || people.some((p) => p.id === ask.person));
  return {
    entries: (snap.visit?.entries ?? []).filter((e) => at(e.rg, e.people) && has(e.title, e.institution, e.town, e.region, e.country)),
    graves: (snap.visit?.graves ?? []).filter((g) => at(g.rg, g.people) && has(g.place)),
  };
}
const flat = (sections: Section<VisitEntry, Ground>[]): VisitEntry[] => sections.flatMap((s) => s.entries);
const peopleIn = (grounds: readonly Ground[]): number => grounds.reduce((n, g) => n + g.people.length, 0);

/** `GET /api/visit` with a page asked for: the places in the record's order (or `first`'s), and whom they concern. */
export function visitSearch(snap: Snapshot, ask: VisitAsk, me: Viewer | null): VisitPage & { offset: number } {
  const found = visitMatching(snap, ask).entries.filter((e) => isShown(e, ask.shown));
  const first = new Set(ask.first);
  const shared = (e: VisitEntry): number => e.people.filter((p) => first.has(p.id)).length;
  const list = first.size ? [...found].sort((a, b) => shared(b) - shared(a)) : found;
  const page = pageWithCast(snap, list.slice(ask.offset, ask.offset + ask.limit), (e) => (ask.bare ? [] : e.people.map((p) => p.id)), me);
  return { total: list.length, offset: ask.offset, entries: page.rows, cast: page.cast };
}

export interface VisitListing extends VisitPage {
  offset: number;
  /** How many places the record has, and how many of each kind (the page's three choices). */
  all: number;
  counts: { names: number; unit: number; context: number };
  regions: VisitData['regions'];
  unplaced: number;
  /** People in all the burial grounds that answer (whichever kinds are shown). */
  buried: number;
  /** The page's sections in order, each with how many places and burial grounds it has (web/src/visit-list.ts). */
  sections: { key: string; places: number; grounds: number; buried: number }[];
  /** By place: the chapters it belongs to (the rule of web/src/stories-api.ts `placesOfStory`). */
  stories: Record<string, { slug: string; title: string }[]>;
  /** Every burial ground that answers, with the first page, while they are small enough to come with it. */
  graves?: Ground[];
}

const placeStories = new WeakMap<Snapshot, Map<string, { slug: string; title: string }[]>>();
/* which chapters each place belongs to: those its cards name, else (a chapter with no place card) the few that concern its people the most */
function storiesOfPlaces(snap: Snapshot): Map<string, { slug: string; title: string }[]> {
  let had = placeStories.get(snap);
  if (had) return had;
  placeStories.set(snap, (had = new Map()));
  const entries = snap.visit?.entries ?? [];
  for (const s of snap.storyList) {
    const told = snap.storyTold.get(s.slug);
    if (!told) continue;
    const mine = told.cards.length ? told.cards.flatMap((id) => snap.visitById.get(id) ?? []) : placesConcerning(entries, new Set(told.about)).map((x) => x.entry);
    for (const e of mine) {
      const list = had.get(e.id);
      if (list) list.push({ slug: s.slug, title: s.title });
      else had.set(e.id, [{ slug: s.slug, title: s.title }]);
    }
  }
  return had;
}

/** `GET /api/visit?order=page`: one page of "Places to visit", in the page's order, with what its headings and choices count. */
export function visitListing(snap: Snapshot, ask: VisitAsk, me: Viewer | null): VisitListing {
  const found = visitMatching(snap, ask), regions = snap.visit?.regions ?? [];
  const sections = inPageOrder<VisitEntry, Ground>({ regions, entries: found.entries, graves: found.graves }, ask.shown);
  const list = flat(sections);
  const page = pageWithCast(snap, list.slice(ask.offset, ask.offset + ask.limit), (e) => e.people.map((p) => p.id), me);
  const count = (rel: string): number => found.entries.filter((e) => e.relevance === rel).length;
  const inStories = storiesOfPlaces(snap);
  const out: VisitListing = {
    total: list.length,
    offset: ask.offset,
    entries: page.rows,
    cast: page.cast,
    all: found.entries.length,
    counts: { names: count('names'), unit: count('unit'), context: count('context') },
    regions,
    unplaced: snap.visit?.unplaced ?? 0,
    buried: peopleIn(found.graves),
    sections: sections.map((s) => ({ key: s.key, places: s.entries.length, grounds: s.grounds.length, buried: peopleIn(s.grounds) })),
    stories: Object.fromEntries(page.rows.flatMap((e) => (inStories.has(e.id) ? [[e.id, inStories.get(e.id)!]] : []))),
  };
  if (!ask.offset && out.buried <= GRAVES_AT_ONCE) {
    // their people are named with them, so that each link carries the name
    const graves = pageWithCast(snap, found.graves, (g) => g.people.map((p) => p.id), me);
    if (graves.rows.length === found.graves.length) {
      out.graves = graves.rows;
      const had = new Set(out.cast.map((p) => p.id));
      out.cast = [...out.cast, ...graves.cast.filter((p) => !had.has(p.id))];
    }
  }
  return out;
}

/** The burial grounds of one section of the page, a page at a time (`GET /api/visit?graves=`): their people by the ids and names the record of places has. */
export function visitGrounds(snap: Snapshot, ask: VisitAsk, section: string): { total: number; offset: number; graves: Ground[] } {
  const found = visitMatching(snap, ask);
  const list = inPageOrder<VisitEntry, Ground>({ regions: snap.visit?.regions ?? [], entries: found.entries, graves: found.graves }, EVERY_KIND).find((s) => s.key === section)?.grounds ?? [];
  return { total: list.length, offset: ask.offset, graves: pageWithCast(snap, list.slice(ask.offset, ask.offset + ask.limit), () => [], null).rows };
}

/** Whether a word can name a section of the page: a region's id, or one of the two that are not a region. */
export const isSection = (s: string): boolean => s === NEAR || s === ELSEWHERE || /^[A-Za-z0-9_.-]{1,60}$/.test(s);
