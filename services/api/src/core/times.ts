/**
 * The family in time: who was alive in a given year and where, what was going on around them, and
 * who was in uniform. All of it is worked out from the record held in memory (core/snapshot.ts).
 *
 * Who counts as alive in year Y: someone born in or before Y (the birth year on record) who had not
 * died by Y. Where no death year is on record, a person marked living counts up to the present and
 * anyone else for `ASSUMED_LIFESPAN` years from birth; such rows are marked `assumed`. People
 * without a birth year, and people who are only leads (possible, or of status lead or rejected),
 * are not placed in time.
 *
 * Where: the latest dated home at or before Y (a residence with a year and a place), else the
 * birthplace. Homes are kept at town level. Nothing is placed at a guessed year: a home the
 * research lists without a date is not used.
 */
import type { HistoricalEvent } from '../db/notebooks';
import { sameWarName, serviceYears } from '../db/notebooks';
import { yearIn } from '../db/records';
import type { Home } from '../db/tree-store';
import type { Snapshot } from './snapshot';
import type { Person, ServiceEntry, War } from './types';

export const ASSUMED_LIFESPAN = 80;
export const LIVING_MAX_AGE = 110;

interface Span {
  born: number;
  /** The last year the person counts as alive. */
  until: number;
  assumed: boolean;
}

interface Timeline {
  /** Per person (same positions as the index): when they lived; null when they cannot be placed in time. */
  spans: (Span | null)[];
  wars: Map<string, War>;
  /** Service records with the years they cover. */
  service: { entry: ServiceEntry; from: number | null; to: number | null }[];
  nowYear: number;
}

const built = new WeakMap<Snapshot, Timeline>();

function deathYear(p: Person): number | null {
  const fromDate = yearIn(p.died?.d);
  if (fromDate !== null) return fromDate;
  if (!p.years) return null;
  // "1880 – 1950", "c. 1850 – aft. 1900", "d. 1790"
  const m = /[–-]\s*(?:c\.?|ca\.?|abt\.?|about|bef\.?|before|aft\.?|after|by)?\s*(\d{3,4})\s*$/i.exec(p.years) ?? /^\s*d\.\s*(?:c\.?\s*)?(\d{3,4})\b/i.exec(p.years);
  return m ? Number(m[1]) : null;
}

function timeline(snap: Snapshot, nowYear: number): Timeline {
  const had = built.get(snap);
  if (had && had.nowYear === nowYear) return had;
  const idx = snap.index;
  const spans: (Span | null)[] = new Array(idx.people.length);
  for (let i = 0; i < idx.people.length; i++) {
    const p = idx.people[i];
    const born = idx.bornYear[i];
    if (!born || born > nowYear || p.possible || p.status === 'lead' || p.status === 'rejected') {
      spans[i] = null;
      continue;
    }
    const died = deathYear(p);
    if (died !== null && died >= born) spans[i] = { born, until: died, assumed: false };
    else if (p.living === 1 || p.minor === 1) spans[i] = { born, until: Math.min(nowYear, born + LIVING_MAX_AGE), assumed: false };
    else spans[i] = { born, until: Math.min(nowYear, born + ASSUMED_LIFESPAN), assumed: true };
  }
  const wars = new Map((snap.service?.wars ?? []).map((w) => [w.id, w]));
  const service = (snap.service?.entries ?? []).map((entry) => ({ entry, ...serviceYears(entry, wars.get(entry.war)) }));
  const out: Timeline = { spans, wars, service, nowYear };
  built.set(snap, out);
  return out;
}

export interface Whereabouts {
  place: string;
  cc: string;
  rg: string;
  lat?: number;
  lon?: number;
  basis: 'home' | 'birthplace';
  /** For a home: the year it is on record for. */
  since?: number;
  /** The birthplace is the build's guess from a vague text. */
  guess?: true;
}

/** Where person `i` was in `year`: their latest dated home by then, else where they were born. */
function whereabouts(snap: Snapshot, i: number, year: number): Whereabouts {
  const homes: Home[] | undefined = snap.homes.get(snap.index.people[i].id);
  if (homes) {
    let best: Home | null = null;
    for (const h of homes) if (h.year <= year) best = h;
    if (best) {
      const out: Whereabouts = { place: best.place, cc: best.cc ?? '', rg: best.cc ? (best.rg ?? '') : '', basis: 'home', since: best.year };
      if (best.lat !== null && best.lon !== null) {
        out.lat = best.lat;
        out.lon = best.lon;
      }
      return out;
    }
  }
  const l = snap.index.light[i];
  const out: Whereabouts = { place: l.bp, cc: l.bc ?? '', rg: l.bc ? (l.br ?? '') : '', basis: 'birthplace' };
  if (l.bc && l.bq === 'guess') out.guess = true;
  return out;
}

/** True when a place (country, region) lies inside an event's area. */
function within(e: Pick<HistoricalEvent, 'country' | 'region'>, cc: string, rg: string): boolean {
  if (e.country === null) return true;
  if (e.country !== cc) return false;
  return e.region === null || e.region === rg;
}

export interface TimesPerson extends Whereabouts {
  id: string;
  /** No death year is on record: counted as alive for `ASSUMED_LIFESPAN` years from birth. */
  assumed?: true;
}

export interface TimesEvent extends HistoricalEvent {
  /** world: everywhere. country / region: where the family had someone that year. */
  scope: 'world' | 'country' | 'region';
  /** How many of the people listed were inside its area. */
  people: number;
}

export interface TimesService {
  id: string;
  /** The person's id; null for a relative without a profile (then `via` is the profile the record is shown on). */
  person: string | null;
  via?: string;
  name: string;
  war: string;
  label: string;
  side: string;
  branch: string;
  unit: string;
  rank: string;
  from: number | null;
  to: number | null;
  grade: string;
}

export interface TimesView {
  year: number;
  people: TimesPerson[];
  events: TimesEvent[];
  service: TimesService[];
}

/** `GET /api/times?year=`: the family and the world in one year. */
export function timesAt(snap: Snapshot, year: number, nowYear: number): TimesView {
  const t = timeline(snap, nowYear);
  const people: TimesPerson[] = [];
  for (let i = 0; i < t.spans.length; i++) {
    const s = t.spans[i];
    if (!s || year < s.born || year > s.until) continue;
    const row: TimesPerson = { id: snap.index.people[i].id, ...whereabouts(snap, i, year) };
    if (s.assumed) row.assumed = true;
    people.push(row);
  }
  const events: TimesEvent[] = [];
  for (const e of snap.history) {
    if (e.from > year || e.to < year) continue;
    const inside = people.filter((p) => within(e, p.cc, p.rg)).length;
    // an event somewhere the family had nobody that year is not theirs to show
    if (e.country !== null && inside === 0) continue;
    events.push({ ...e, scope: e.country === null ? 'world' : e.region === null ? 'country' : 'region', people: inside });
  }
  events.sort((a, b) => b.importance - a.importance || a.from - b.from || (a.id < b.id ? -1 : 1));
  const service: TimesService[] = [];
  for (const { entry: e, from, to } of t.service) {
    if (from === null || to === null || year < from || year > to) continue;
    const row: TimesService = { id: e.id, person: e.person, name: e.name, war: e.war, label: e.label ?? t.wars.get(e.war)?.label ?? e.war, side: e.side ?? '', branch: e.branch ?? '', unit: e.unit ?? '', rank: e.rank ?? '', from, to, grade: e.grade };
    if (e.person === null && e.via) row.via = e.via;
    service.push(row);
  }
  return { year, people, events, service };
}

export interface Era {
  id: string;
  /** `war` for the family's wars; a long stretch of militia or peacetime service is a war with `span`. */
  kind: HistoricalEvent['kind'];
  title: string;
  from: number | null;
  to: number | null;
  /** service: a war or era of the family's service records. history: the shared timeline. both: one that is in each. */
  source: 'service' | 'history' | 'both';
  /** For `both`: the id of the shared-timeline event it is one band with (the id `GET /api/times` lists it under). */
  history?: string;
  /** Family members involved: who served (service), or who was alive inside its area while it lasted (history). */
  people: number;
  /** For a war of the service records: how many records. */
  records?: number;
  span?: 1;
  country: string | null;
  region: string | null;
  summary: string;
  url: string;
  importance: 1 | 2 | 3;
}

/**
 * Whether a war of the service records and an event of the shared timeline are the same war: the
 * same id; or a timeline war of the same name, or of a name that contains the other's and ran
 * over the same years ("Civil War", "American Civil War").
 */
function sameWar(w: Pick<Era, 'id' | 'title' | 'from' | 'to'>, e: HistoricalEvent): boolean {
  if (w.id === e.id) return true;
  return e.kind === 'war' && sameWarName({ name: w.title, from: w.from, to: w.to }, { name: e.title, from: e.from, to: e.to });
}

/** `GET /api/times/eras`: the wars and the events as bands for a time axis, earliest first. */
export function eras(snap: Snapshot, nowYear: number): Era[] {
  const t = timeline(snap, nowYear);
  const idx = snap.index;
  // each person's places over their life: where they were born and every dated home
  const places: [string, string][][] = t.spans.map((s, i) => {
    if (!s) return [];
    const l = idx.light[i];
    const list: [string, string][] = l.bc ? [[l.bc, l.br ?? '']] : [];
    for (const h of snap.homes.get(idx.people[i].id) ?? []) if (h.cc) list.push([h.cc, h.rg ?? '']);
    return list;
  });
  const touched = (e: HistoricalEvent): number => {
    let n = 0;
    for (let i = 0; i < t.spans.length; i++) {
      const s = t.spans[i];
      if (!s || s.born > e.to || s.until < e.from) continue;
      if (e.country === null || places[i].some(([cc, rg]) => within(e, cc, rg))) n++;
    }
    return n;
  };
  const out = new Map<string, Era>();
  for (const w of snap.service?.wars ?? []) {
    const records = t.service.filter((r) => r.entry.war === w.id || r.entry.also?.includes(w.id));
    const era: Era = { id: w.id, kind: 'war', title: w.label, from: w.from, to: w.to, source: 'service', people: new Set(records.map((r) => r.entry.person ?? `name:${r.entry.name}`)).size, records: records.length, country: null, region: null, summary: '', url: '', importance: 2 };
    if (w.span) era.span = 1;
    out.set(w.id, era);
  }
  const serviceEras = [...out.values()];
  for (const e of snap.history) {
    const war = serviceEras.find((w) => w.source === 'service' && sameWar(w, e));
    if (war) {
      // the same war in both lists is one band: the family's years and count, the shared timeline's description
      out.set(war.id, { ...war, source: 'both', history: e.id, from: war.from ?? e.from, to: war.to ?? e.to, country: e.country, region: e.region, summary: e.summary, url: e.url, importance: e.importance });
      war.source = 'both';
      continue;
    }
    out.set(e.id, { id: e.id, kind: e.kind, title: e.title, from: e.from, to: e.to, source: 'history', people: touched(e), country: e.country, region: e.region, summary: e.summary, url: e.url, importance: e.importance });
  }
  return [...out.values()].sort((a, b) => (a.from ?? 99999) - (b.from ?? 99999) || (a.to ?? 99999) - (b.to ?? 99999) || (a.id < b.id ? -1 : 1));
}

/**
 * Everyone alive, decade by decade, as nameless counts: what the globe plays through without
 * asking the server per frame. Each decade is sampled at its first year (1850 for the 1850s).
 */
export interface AliveSeries {
  v: 1;
  /** Years between samples. */
  step: 10;
  /** The first and the last decade with anyone in it (0 when the record places nobody in time). */
  from: number;
  to: number;
  /**
   * `[decade, cc, rg, flags, n]`: the sample year, modern country and region (`""` when unknown;
   * an empty `cc` is someone whose whereabouts are not resolved), flags (1 = the place is a guess,
   * 2 = a direct ancestor, 4 = a dated home rather than the birthplace, 8 = no death year on
   * record, lifespan assumed) and how many people share the row.
   */
  rows: [number, string, string, number, number][];
}

const series = new WeakMap<Snapshot, AliveSeries>();

export function aliveByDecade(snap: Snapshot, nowYear: number): AliveSeries {
  const had = series.get(snap);
  if (had) return had;
  const t = timeline(snap, nowYear);
  const rows = new Map<string, AliveSeries['rows'][number]>();
  let from = 0;
  let to = 0;
  for (let i = 0; i < t.spans.length; i++) {
    const s = t.spans[i];
    if (!s) continue;
    const direct = typeof snap.index.people[i].gen === 'number' && (snap.index.people[i].gen as number) > 0 ? 2 : 0;
    for (let decade = Math.ceil(s.born / 10) * 10; decade <= s.until; decade += 10) {
      const w = whereabouts(snap, i, decade);
      const flags = (w.guess ? 1 : 0) | direct | (w.basis === 'home' ? 4 : 0) | (s.assumed ? 8 : 0);
      const key = `${decade}|${w.cc}|${w.rg}|${flags}`;
      const row = rows.get(key);
      if (row) row[4]++;
      else rows.set(key, [decade, w.cc, w.rg, flags, 1]);
      if (!from || decade < from) from = decade;
      if (decade > to) to = decade;
    }
  }
  const out: AliveSeries = { v: 1, step: 10, from, to, rows: [...rows.values()].sort((a, b) => a[0] - b[0] || (a[1] + a[2] < b[1] + b[2] ? -1 : a[1] + a[2] > b[1] + b[2] ? 1 : a[3] - b[3])) };
  series.set(snap, out);
  return out;
}
