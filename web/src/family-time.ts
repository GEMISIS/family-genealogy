/* The family in time and place, for "Places and times" (times.ts, timeline.ts): who counts as alive in a year and
   where they were, how many were at each place in every year, every place anyone lived, the journeys, and the
   family's own events. Pure: no page and no request. The API works these answers out from the record it holds
   (services/api/src/core/family.ts: `GET /api/family/…`) and the read-only build from its files (family-local.ts),
   with the same code, so the two say the same; the page draws the answers (family-table.ts reads any year out of
   the first).

   - Who is alive in a year: born in or before it and not yet dead; with no death year on record, someone marked living
     counts to the present (110 years at most) and anyone else for 80 years from birth. No birth year: not placed,
     except in the present year, where someone the record marks living is counted (alive now is all it says of when).
   - Where: the latest dated home or census at or before the year, else the birthplace.
   - Nobody unproven (a lead, a rejected claim, a possible parent) is placed. */
import { buildLived, latestHome } from './places-lived.ts';
import type { LivedFact } from './places-lived.ts';
import { ANCHOR } from './map-places.ts';
import { US_STATES } from './place-text.ts';
import { placeSaid, townOf } from './place-known.ts';
import { familyEvents, firstRows, stayAt } from './timeline-data.ts';
import type { FamEvent, FamKind, TLLife, TLStay } from './timeline-data.ts';
import type { LightPerson, ServiceEntry } from './types.ts';
import { knownYears, yearIn } from './year.ts';

/* who counts as alive with no death year on record: see the head of this file */
const ASSUMED_LIFESPAN = 80, LIVING_MAX_AGE = 110;

/** A person as the index has them, as far as this file reads. */
export type Placeable = Pick<LightPerson, 'id' | 'name' | 'spouses'> & Partial<Pick<LightPerson, 'parents' | 'born' | 'died' | 'years' | 'bp' | 'bc' | 'br' | 'bt' | 'bq' | 'living' | 'minor' | 'possible' | 'status'>>;

/** One dated place of living of one person. */
export interface Home {
  /** the year it is on record for */
  year: number;
  /** the last year of the stay, when the record says (never for a census: it speaks for its own year) */
  endYear: number | null;
  /** the place as written, a town at most */
  place: string;
  /** modern country and region, as birthplaces use them; "" when the place is not resolved */
  cc: string;
  rg: string;
  lat: number | null;
  lon: number | null;
  /** what says they lived there then: a home on record that carries a year, or a census that counted them there */
  basis: 'home' | 'census';
}

/** One place a person was from a year on. */
export interface Stay extends TLStay {
  /** a home: the last year of the stay, when the record says */
  end?: number;
}
/** One person placed in time. */
export interface Life extends TLLife {
  p: Placeable;
  /** no death year on record (and not living): alive for 80 years from birth, as far as the record shows */
  assumed: boolean;
  stays: Stay[];
}

/** The birth year on record: in the date as written, else at the head of the years ("1880 – 1950", "c. 1850"). */
export function bornYear(p: Placeable): number | null {
  const d = yearIn(p.born && p.born.d);
  if (d !== null) return d;
  const m = /^\s*(?:b\.|born|c\.?|ca\.?|abt\.?|about|before|after|by|bef\.?|aft\.?)?\s*(?:c\.?\s*)?(\d{3,4})\b/i.exec(knownYears(p.years));
  return m ? yearIn(m[1]) : null;
}
export function deathYear(p: Placeable): number | null {
  const d = yearIn(p.died && p.died.d);
  if (d !== null) return d;
  if (!p.years) return null;
  /* "1880 – 1950", "c. 1850 – aft. 1900", "d. 1790" */
  const m = /[–-]\s*(?:c\.?|ca\.?|abt\.?|about|bef\.?|before|aft\.?|after|by)?\s*(\d{3,4})\s*$/i.exec(knownYears(p.years)) || /^\s*d\.\s*(?:c\.?\s*)?(\d{3,4})\b/i.exec(knownYears(p.years));
  return m ? Number(m[1]) : null;
}
export function unproven(p: Placeable): boolean { return !!p.possible || p.status === 'lead' || p.status === 'rejected'; }

export function lifeOf(p: Placeable, homes: readonly Home[] | undefined, now: number): Life | null {
  const born = bornYear(p);
  if (born == null || born > now || unproven(p)) return null;
  const died = deathYear(p);
  const known = died !== null && died >= born, alive = !!(p.living || p.minor);
  const until = known ? died : Math.min(now, born + (alive ? LIVING_MAX_AGE : ASSUMED_LIFESPAN));
  const stays: Stay[] = [{ from: born, cc: p.bc || '', rg: p.bc ? p.br || '' : '', basis: 'born' }];
  (homes || []).forEach((h) => { if (h.year <= until) stays.push(stayOf(h, Math.max(born, h.year))); });
  return { p, born, until, assumed: !known && !alive, stays };
}
/* a dated home or a census as a stay that holds from a year on */
function stayOf(h: Home, from: number): Stay {
  const s: Stay = { from, cc: h.cc, rg: h.cc ? h.rg : '', basis: h.basis, year: h.year };
  if (h.place) s.town = townOf(h.place, h.cc, h.rg);
  if (h.basis === 'home' && h.endYear != null && h.endYear > h.year) s.end = h.endYear;
  return s;
}
/** Someone the record marks living but gives no birth year: alive now is all it says of when, so the present year is all of this life. */
export function livingNow(p: Placeable, homes: readonly Home[] | undefined, now: number): Life {
  const stays: Stay[] = [{ from: now, cc: p.bc || '', rg: p.bc ? p.br || '' : '', basis: 'born' }];
  (homes || []).forEach((h) => { if (h.year <= now) stays.push(stayOf(h, h.year)); });
  return { p, born: now, until: now, assumed: false, stays };
}

/** A family placed in time. */
export interface Family {
  now: number;
  lives: Life[];
  /** the living with no birth year on record: alive in the present year, and in no other that can be named */
  present: Life[];
  /** everyone with no birth year on record, those included */
  undated: number;
}
/** One person in it: placed in time, or in the present only, or (`undated`) not at all; null for someone unproven. */
export type Placing = { life: Life; present?: true } | 'undated' | null;
export function placing(p: Placeable, homes: readonly Home[] | undefined, now: number): Placing {
  const life = lifeOf(p, homes, now);
  if (life) return { life };
  if (unproven(p) || bornYear(p) != null) return null;
  return p.living || p.minor ? { life: livingNow(p, homes, now), present: true } : 'undated';
}
export function familyOfPlacings(list: Iterable<Placing>, now: number): Family {
  const f: Family = { now, lives: [], present: [], undated: 0 };
  for (const x of list) {
    if (!x) continue;
    if (x === 'undated') f.undated++;
    else if (x.present) { f.undated++; f.present.push(x.life); } else f.lives.push(x.life);
  }
  return f;
}

/* ---------------------------------------------------------------- how many were where, in every year */

/** What places some people somewhere: 0 their birthplace, 1 a dated home, 2 a census (with its year). */
export const BASIS = ['born', 'home', 'census'] as const;
/** People told apart only by where they are and by what the page says of them there: `[cc, rg, basis, the census's year
    or 0, flags]`. Flags: 1 the birthplace is a guess, 2 no death on record, the lifespan assumed. */
export type GroupKey = [cc: string, rg: string, basis: number, census: number, flags: number];
/** `GET /api/family/places`: the family's numbers in every year, without a name. */
export interface FamilyPlaces {
  /** the present year */
  now: number;
  /** how many are placed in time, and the earliest birth among them (null: none) */
  lives: number;
  first: number | null;
  /** people with no birth year on record */
  undated: number;
  /** each group of people, and how its number changes: `[year, change, years later, change, …]` (`yearsOf` reads it) */
  groups: [...GroupKey, changes: number[]][];
  /** where those born in a year were in it: `[cc, rg, [year, how many, years later, how many, …]]` */
  born: [cc: string, rg: string, years: number[]][];
  /** in the present year only: the living with no birth year on record */
  present: [...GroupKey, n: number][];
  /** what the birthplaces of each year were called then: `[cc, rg, [from this year, the name's place in names, or -1, …]]` */
  then: { names: string[]; at: [cc: string, rg: string, runs: number[]][] };
  /** the family's own events of each year that has any: `[year, births, marriages, moves, journeys, deaths]`, and how
      many of the journeys are unproven leads */
  events: [year: number, births: number, marriages: number, moves: number, journeys: number, deaths: number, leads: number][];
  /** display names, by `CC` and `CC/RG` */
  names: Record<string, string>;
}

function groupOf(l: Life, s: Stay): GroupKey {
  const b = BASIS.indexOf(s.basis);
  return [s.cc, s.rg, b, b === 2 ? s.year ?? s.from : 0, (b === 0 && l.p.bq === 'guess' ? 1 : 0) | (l.assumed ? 2 : 0)];
}
/** The years of `[year, n, years later, n, …]` written out: `[year, n, year, n, …]`. */
export function yearsOf(list: readonly number[]): number[] { let y = 0; return list.map((x, i) => (i % 2 ? x : (y += x))); }
/* numbers by year, put together one at a time, as `[year, n, years later, n, …]` */
class ByYear<K extends unknown[]> {
  private all = new Map<string, { key: K; at: Map<number, number> }>();
  add(key: K, year: number, n: number): void {
    const k = key.join('|');
    let x = this.all.get(k);
    if (!x) this.all.set(k, (x = { key, at: new Map() }));
    x.at.set(year, (x.at.get(year) || 0) + n);
  }
  rows(): [...K, number[]][] {
    return Array.from(this.all.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([, x]): [...K, number[]] => { let last = 0; return [...x.key, Array.from(x.at).filter((c) => c[1]).sort((a, b) => a[0] - b[0]).flatMap(([y, n]) => { const later = y - last; last = y; return [later, n]; })]; })
      .filter((r) => (r[r.length - 1] as number[]).length);
  }
}
export function placesOf(f: Family, events: readonly FamEvent[], more: Pick<FamilyPlaces, 'then' | 'names'>): FamilyPlaces {
  const groups = new ByYear<GroupKey>(), born = new ByYear<[string, string]>(), present = new Map<string, FamilyPlaces['present'][number]>();
  let first: number | null = null;
  f.lives.forEach((l) => {
    first = first === null ? l.born : Math.min(first, l.born);
    const s0 = stayAt(l, l.born);
    born.add([s0.cc, s0.rg], l.born, 1);
    l.stays.forEach((s, i) => {
      const next = l.stays[i + 1], to = next ? Math.min(l.until, next.from - 1) : l.until;
      if (to < s.from) return;
      const g = groupOf(l, s);
      groups.add(g, s.from, 1);
      /* (what changes after the present is no news) */
      if (to < f.now) groups.add(g, to + 1, -1);
    });
  });
  f.present.forEach((l) => { const g = groupOf(l, stayAt(l, f.now)), k = g.join('|'), had = present.get(k); if (had) had[5]++; else present.set(k, [...g, 1]); });
  const by = new Map<number, FamilyPlaces['events'][number]>(), column: Record<FamKind, 1 | 2 | 3 | 4 | 5> = { birth: 1, marriage: 2, move: 3, journey: 4, death: 5 };
  events.forEach((e) => {
    let y = by.get(e.year);
    if (!y) by.set(e.year, (y = [e.year, 0, 0, 0, 0, 0, 0]));
    y[column[e.kind]]++;
    if (e.lead) y[6]++;
  });
  return { now: f.now, lives: f.lives.length, first, undated: f.undated, groups: groups.rows(), born: born.rows(), present: Array.from(present.values()), ...more, events: Array.from(by.values()).sort((a, b) => a[0] - b[0]) };
}

/* ---------- what a place was called then ----------
   The record says what each birthplace was called when the person was born there (`bt`: "German Empire",
   "Province of Pennsylvania"). Read the other way, that is a small history of each place's name: for a
   place and a year, the name on the birth nearest that year, as long as one is within WITHIN years (a
   name is not carried further than twenty years from the birth that vouches for it). */
const WITHIN = 20;
export function thenRuns(people: Iterable<Placeable>): FamilyPlaces['then'] {
  const by = new Map<string, { cc: string; rg: string; at: Map<number, string> }>(), names: string[] = [], place = new Map<string, number>();
  for (const p of people) {
    const y = p.bc && p.bt ? bornYear(p) : null;
    if (y == null || !p.bc || !p.bt) continue;
    const k = p.bc + '/' + (p.br || '');
    let had = by.get(k);
    if (!had) by.set(k, (had = { cc: p.bc, rg: p.br || '', at: new Map() }));
    /* of two births of one year the first in the record says it */
    if (!had.at.has(y)) had.at.set(y, p.bt);
  }
  const at = Array.from(by.values()).map(({ cc, rg, at: years }): [string, string, number[]] => {
    const list = Array.from(years).sort((a, b) => a[0] - b[0]);
    const runs: number[] = [];
    let said = -1;
    for (let y = list[0][0] - WITHIN; y <= list[list.length - 1][0] + WITHIN + 1; y++) {
      let best = '', gap = WITHIN + 1;
      for (const e of list) { const d = Math.abs(e[0] - y); if (d < gap) { gap = d; best = e[1]; } else if (e[0] > y) break; }
      let n = -1;
      if (best) { const had = place.get(best); if (had === undefined) { n = names.length; names.push(best); place.set(best, n); } else n = had; }
      if (n !== said) runs.push(y, n);
      said = n;
    }
    return [cc, rg, runs];
  });
  return { names, at };
}

/* ---------------------------------------------------------------- the people at one place */

/** One person at one place in a year, and what places them there. */
export interface PersonHere {
  id: string;
  basis: 'born' | 'home' | 'census';
  /** a home or a census: the year on record, and the town as written; a home: the last year of the stay, when the record says */
  year?: number;
  town?: string;
  end?: number;
  assumed?: true;
}
/** Everyone at some places (`US/OH`; `DE/` for those known only to be in the country) in a year: by a dated home first,
    then counted by a census, then by birth, and the oldest first in each. */
export function peopleAt(f: Family, places: ReadonlySet<string>, year: number): PersonHere[] {
  const out: { l: Life; s: Stay }[] = [], order = { home: 0, census: 1, born: 2 };
  const look = (l: Life): void => { const s = stayAt(l, year) as Stay; if (s.cc && places.has(s.cc + '/' + s.rg)) out.push({ l, s }); };
  f.lives.forEach((l) => { if (l.born <= year && year <= l.until) look(l); });
  if (year >= f.now) f.present.forEach(look);
  return out.sort((a, b) => order[a.s.basis] - order[b.s.basis] || a.l.born - b.l.born || (a.l.p.name < b.l.p.name ? -1 : a.l.p.name > b.l.p.name ? 1 : 0)).map(({ l, s }) => {
    const x: PersonHere = { id: l.p.id, basis: s.basis };
    if (s.basis !== 'born') { x.year = s.year; if (s.town) x.town = s.town; if (s.end != null) x.end = s.end; }
    if (l.assumed) x.assumed = true;
    return x;
  });
}

/* ---------------------------------------------------------------- every place the family has lived */

/** A journey as far as this file reads it (`JourneyBrief` of either side). */
interface Way { name: string; cc: string; rg: string; lat?: number; lon?: number }
export interface Travel {
  id: string;
  title: string;
  kind: string;
  from: Way | null;
  to: Way | null;
  depart: { year: number | null };
  arrive: { year: number | null };
  means: string;
  grade: string;
  people: string[];
}
/** Whether the map has a point of its own for a region: a state of the United States, or one of the anchors the globe
    is given (map-places.ts). Anywhere else a region is counted with its country. */
export function mapKnows(cc: string, rg: string): boolean { return !!ANCHOR[cc + '/' + rg] || (cc === 'US' && US_STATES.some((s) => s[0] === rg)); }

/** Someone who lived at a place: here now, or on record here from one year to another (null: no year). */
export interface PersonLived { id: string; now?: true; from?: number; to?: number }
/** One place the family has lived (places-lived.ts says what counts), with everyone who did. */
export interface FamilyHome { key: string; cc: string; rg: string; place: string; people: PersonLived[]; now: number }
/** `GET /api/family/homes`: `[key, cc, rg, the town as written, living relatives here now, everyone else who lived here,
    the first and the last year on record of those]`. The key is `x:<longitude>,<latitude>`, or `r:CC/RG` where the record names no town. */
export type HomeRow = [key: string, cc: string, rg: string, place: string, now: number, past: number, from: number | null, to: number | null];
export interface FamilyHomes {
  /** how many places there are: more than are sent only in a very large record (the least lived in are left out) */
  total: number;
  /** the family's living, and how many of them a home on record places now */
  living: number;
  placed: number;
  homes: HomeRow[];
}
/** `lived`: where a living person with no dated home is now, when something else on record says (the read-only build's profiles). */
export function homesOf(people: Iterable<Placeable>, mine: { has(id: string): boolean } | null, homes: (id: string) => readonly Home[] | undefined, journeys: readonly Travel[], lived?: (id: string) => LivedFact | null): { places: FamilyHome[]; living: number; placed: number } {
  const facts: LivedFact[] = [], now = new Map<string, LivedFact>(), ours = new Set<string>();
  let living = 0;
  const fact = (id: string, h: Home): LivedFact => ({ person: id, cc: h.cc, rg: h.rg, at: h.lat != null && h.lon != null ? [h.lon, h.lat] : null, place: h.place, year: h.year, kind: h.basis });
  for (const p of people) {
    if ((mine && !mine.has(p.id)) || unproven(p)) continue;
    ours.add(p.id);
    if (p.bc && p.bq !== 'guess') facts.push({ person: p.id, cc: p.bc, rg: p.br || '', at: null, place: p.bp || '', year: bornYear(p), kind: 'born' });
    const hs = homes(p.id) || [];
    hs.forEach((h) => { facts.push(fact(p.id, h)); });
    /* living now, as the record has it: marked living (or a minor), and no death on record */
    if (!(p.living || p.minor) || deathYear(p) != null) continue;
    living++;
    const h = latestHome(hs), f = h ? fact(p.id, h) : lived ? lived(p.id) : null;
    if (f) now.set(p.id, f);
  }
  /* a move from one home to another: its destination, and over land its origin (a ship's ends are ports) */
  journeys.forEach((j) => {
    if (j.grade === 'lead' || j.grade === 'rejected') return;
    const settle = j.kind === 'migration' || j.kind === 'relocation', ship = j.means === 'ship';
    if (!settle && !((j.kind === 'emigration' || j.kind === 'return') && !ship)) return;
    const ends: [Way | null, number | null][] = [[j.to, j.arrive.year ?? j.depart.year]];
    if (settle && !ship) ends.push([j.from, j.depart.year ?? j.arrive.year]);
    j.people.forEach((id) => {
      if (ours.has(id)) ends.forEach(([pl, y]) => { if (pl && (pl.cc || typeof pl.lat === 'number')) facts.push({ person: id, cc: pl.cc, rg: pl.rg, at: typeof pl.lat === 'number' && typeof pl.lon === 'number' ? [pl.lon, pl.lat] : null, place: placeSaid(pl.name, pl.cc, pl.rg), year: y, kind: 'journey' }); });
    });
  });
  /* (any country is somewhere: the page leaves out those its map does not have) */
  const r = buildLived(facts, now, (cc, rg) => (!rg || mapKnows(cc, rg) ? [0, 0] : null));
  return {
    living, placed: now.size,
    places: r.places.map((p) => ({ key: p.key, cc: p.cc, rg: p.rg, place: p.place, now: p.now.length, people: p.now.map((id): PersonLived => ({ id, now: true })).concat(p.past.map((x) => { const y: PersonLived = { id: x.id }; if (x.from != null) y.from = x.from; if (x.to != null) y.to = x.to; return y; })) })),
  };
}
/** The places as sent: `most` at most, those with someone living there now first and then the most lived in, when there are more. */
export function homeRows(h: ReturnType<typeof homesOf>, most: number): FamilyHomes {
  let list = h.places;
  if (list.length > most) { const keep = new Set(list.slice().sort((a, b) => Number(!!b.now) - Number(!!a.now) || b.people.length - a.people.length || (a.key < b.key ? -1 : 1)).slice(0, most)); list = list.filter((p) => keep.has(p)); }
  return {
    total: h.places.length, living: h.living, placed: h.placed,
    homes: list.map((p): HomeRow => {
      let from: number | null = null, to: number | null = null;
      p.people.forEach((x) => { if (x.now) return; if (x.from != null) from = from === null ? x.from : Math.min(from, x.from); if (x.to != null) to = to === null ? x.to : Math.max(to, x.to); });
      return [p.key, p.cc, p.rg, p.place, p.now, p.people.length - p.now, from, to];
    }),
  };
}

/** Names on a mark's card before all of them are asked for, of those there now and of those before them. */
export const LIVED_FIRST = 6;
/** Everyone who has lived at one of the places, by its key: the first of those there now, the first of those who lived there
    before (the two lists its card opens with), then the rest of each. */
export function livedPeople(h: ReturnType<typeof homesOf>, key: string): PersonLived[] {
  const all = h.places.find((p) => p.key === key)?.people || [], now = all.filter((x) => x.now), past = all.filter((x) => !x.now);
  return [...now.slice(0, LIVED_FIRST), ...past.slice(0, LIVED_FIRST), ...now.slice(LIVED_FIRST), ...past.slice(LIVED_FIRST)];
}

/* ---------------------------------------------------------------- the journeys and the events */

/** The journeys someone of the family made, in the order given. */
export function journeysOf<J extends { people: string[] }>(all: readonly J[], mine: { has(id: string): boolean } | null): J[] { return mine ? all.filter((j) => j.people.some((id) => mine.has(id))) : all.slice(); }
/** Who went on a journey, as the page says it: the name of the first of them who is in the record ('' for none), and how many there were. */
export interface Party { who: string; n: number }
export function partyOf(j: { people: readonly string[] }, nameOf: (id: string) => string | undefined): Party { let who = ''; for (const id of j.people) if ((who = nameOf(id) || '')) break; return { who, n: j.people.length }; }

/** Every dated event of the family, earliest first, the journeys that are unproven leads too (marked `lead`). `direct`: the starting person and their ancestors. */
export function eventsOf(f: Family, of: (id: string) => Placeable | undefined, mine: { has(id: string): boolean } | null, direct: (id: string) => boolean, journeys: readonly Travel[]): FamEvent[] {
  return familyEvents(f.lives, {
    ok: (id) => { const p = of(id); return !!p && !unproven(p) && (!mine || mine.has(id)); }, direct, leads: true,
    journeys: journeys.map((j) => (j.to ? { ...j, to: { ...j.to, name: placeSaid(j.to.name, j.to.cc, j.to.rg) } } : j)), placeSaid,
  });
}
/** What is asked of the events: the years, which kinds, and how many. */
export interface EventsAsk {
  spans: readonly (readonly [from: number, to: number])[];
  /** journeys left out, or everything but journeys; and the journeys that are unproven leads counted in */
  not?: 'journeys' | 'family' | '';
  leads: boolean;
  /** this many of each span, those worth telling first (timeline-data.ts `firstRows`); 0: a page of the first span, in order */
  top: number;
  offset: number;
  limit: number;
}
export interface EventsSpan { from: number; to: number; total: number; events: FamEvent[] }
export function eventsAsked(events: readonly FamEvent[], ask: EventsAsk): EventsSpan[] {
  const kept = events.filter((e) => (ask.leads || !e.lead) && !(ask.not && (e.kind === 'journey') === (ask.not === 'journeys')));
  return (ask.top ? ask.spans : ask.spans.slice(0, 1)).map(([from, to]) => {
    const list = kept.filter((e) => e.year >= from && e.year <= to);
    /* (a journey is told by its own name: who went is on its page) */
    return { from, to, total: list.length, events: (ask.top ? firstRows(list, ask.top) : list.slice(ask.offset, ask.offset + ask.limit)).map((e) => (e.kind === 'journey' ? { ...e, who: [] } : e)) };
  });
}

/** Those who served in a war as a parent, a child, a brother or a sister of theirs did (by proven links), where the
    records of that war do not all name one side: the only ones who can have stood against each other
    (timeline-data.ts `oppositePairs`). */
export function kinInWars(entries: readonly ServiceEntry[], parents: (id: string) => readonly string[]): string[] {
  const wars = new Map<string, ServiceEntry[]>(), out = new Set<string>();
  entries.forEach((e) => { if (e.person) [e.war, ...(e.also || [])].forEach((w) => { const l = wars.get(w); if (l) l.push(e); else wars.set(w, [e]); }); });
  wars.forEach((list) => {
    if (new Set(list.map((e) => (e.sg || '') + '|' + (e.side || ''))).size < 2) return;
    const who = new Set(list.map((e) => e.person as string)), kids = new Map<string, string[]>();
    who.forEach((id) => { parents(id).forEach((x) => { if (who.has(x)) { out.add(x); out.add(id); } const l = kids.get(x); if (l) l.push(id); else kids.set(x, [id]); }); });
    kids.forEach((l) => { if (l.length > 1) l.forEach((id) => { out.add(id); }); });
  });
  return Array.from(out);
}
