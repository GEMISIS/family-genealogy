/* What "Places and times" reads beyond the people index and the service records: the shared timeline of
   general history, and the table of dated homes. One typed function each, with an answer in both modes:

     history()     api: GET /api/times/eras → {eras:[…]} (services/api/src/core/times.ts, `eras`): the wars of the
                   service records and the events of the shared timeline as one list; the events are the rows whose
                   `source` is "history", and "both" where a war of the family is also on the timeline (then the
                   row has the war's id and years and the event's summary: the page tells it with the war).
                   static: data/history.json, when the build writes it: {events:[…]} (or the bare list) of
                   {id, title, kind, from, to, country, region, summary, url, importance}, the API's
                   `HistoricalEvent` (services/api/src/db/notebooks.ts).
     residences()  api: GET /api/places/homes → {homes:{<person id>:[{year, endYear, place, cc, rg, lat, lon, basis}…]}}:
                   every dated place of living of everyone in the record, at town level, in year order
                   (services/api/src/db/tree-store.ts, `Home`). `basis` says what places them there: "home", a home
                   on record that carries a year; "census", a census that counted them there in that year.
                   static: data/homes.json, the same shape.
     conflicts()   the wars with their sides: api GET /api/conflicts; static data/conflicts.json
                   ({conflicts:[…]}, db/seed/conflicts.json as it is, battles included).
     battles(id)   the battles and sites of one war, with coordinates where the record has them:
                   api GET /api/conflicts/{id}; static: from the same file.
     livedText(ids) the "where they lived" text of a few people (the living with no dated home: where they are
                   now). static: from the full records the read-only build already holds in memory. api: {}: the
                   people index carries no such text and the page will not ask for a profile per person.

   The page works a year out from these and the people index alone, so scrubbing never asks the server.
   (GET /api/times?year= is not used: it reads the same homes, the same timeline and the same service records.)
   A file the build did not write answers empty: the page then shows no events, and everyone where they were
   born. Nothing is asked for twice in a visit. */
import { FH } from './core.ts';
import { api, enc, store } from './store.ts';
import { nav } from './nav.ts';

/** The kinds the API knows; the page words anything else as "other". */
export type HistoryKind = 'war' | 'migration' | 'settlement' | 'epidemic' | 'law' | 'disaster' | 'other';

/** One event of the shared timeline: general history, nothing about the family. */
export interface HistoricalEvent {
  id: string;
  title: string;
  kind: HistoryKind | string;
  from: number;
  /** the last year; equal to `from` for something that happened in one year */
  to: number;
  /** modern country (ISO alpha-2); null for world-wide */
  country: string | null;
  /** region code within the country; null for the whole country (or the world) */
  region: string | null;
  summary: string;
  url: string;
  importance: 1 | 2 | 3;
  /** The war of the family's service records this event is (the API joins the two): it is told with that war, not twice. */
  war?: string;
}

/** One band of GET /api/times/eras: a war of the service records, an event of the shared timeline, or both. */
interface EraRow extends Omit<HistoricalEvent, 'from' | 'to'> {
  from: number | null;
  to: number | null;
  source: 'service' | 'history' | 'both';
  /** for `both`: the id of the shared-timeline event the war is one band with */
  history?: string;
  people: number;
  records?: number;
  span?: 1;
}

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
/** The dated places of living by person id, in year order. */
export type Residences = Record<string, Home[]>;

/** A war as the record of wars has it (general history: its sides, how many battles and sites). */
export interface Conflict {
  id: string;
  name: string;
  from: number | null;
  to: number | null;
  /** the shared-timeline event it is ("" for none) */
  event: string;
  sides: { id: string; name: string }[];
}
/** A battle or a site of a war. */
export interface Battle {
  id: string;
  name: string;
  /** battle, siege, raid, march, prison, garrison, campaign, surrender, other */
  kind: string;
  /** the dates as written ("" when not known), and the years read from them */
  date: string;
  to: string;
  year: number | null;
  toYear: number | null;
  place: string;
  lat: number | null;
  lon: number | null;
  summary: string;
  url: string;
  /** api only: how many of the family the service records place there; null when the record cannot say (the read-only build) */
  family: number | null;
}

function isRecord(x: unknown): x is Record<string, unknown> { return typeof x === 'object' && x !== null; }
function missing(e: unknown): boolean { return isRecord(e) && e.status === 404; }
function text(x: unknown): string { return typeof x === 'string' ? x : ''; }
function num(x: unknown): number | null { return typeof x === 'number' && Number.isFinite(x) ? x : null; }
function year(x: unknown): number | null { const n = num(x); return n == null ? null : Math.round(n); }

/* answers are read field by field: an older build, or a file written by hand, may leave things out */
function eventOf(x: unknown): HistoricalEvent | null {
  if (!isRecord(x)) return null;
  const from = year(x.from), id = text(x.id), title = text(x.title);
  if (from == null || !id || !title) return null;
  const to = year(x.to), imp = year(x.importance);
  const e: HistoricalEvent = { id, title, kind: text(x.kind) || 'other', from, to: to != null && to >= from ? to : from, country: text(x.country) || null, region: text(x.region) || null, summary: text(x.summary), url: text(x.url), importance: imp === 1 || imp === 3 ? imp : 2 };
  if (x.source === 'both') { e.war = id; if (text(x.history)) e.id = text(x.history); }
  return e;
}
function eventsOf(list: unknown): HistoricalEvent[] {
  const out: HistoricalEvent[] = [];
  if (Array.isArray(list)) list.forEach((x) => { const e = eventOf(x); if (e) out.push(e); });
  return out.sort((a, b) => a.from - b.from || a.to - b.to || (a.id < b.id ? -1 : 1));
}
function homesOf(j: unknown): Residences {
  const out: Residences = {}, by = isRecord(j) && isRecord(j.homes) ? j.homes : null;
  if (!by) return out;
  Object.keys(by).forEach((id) => {
    const rows = by[id], list: Home[] = [];
    if (Array.isArray(rows)) rows.forEach((h) => {
      const y = isRecord(h) ? year(h.year) : null;
      if (!isRecord(h) || y == null) return;
      const cc = text(h.cc);
      list.push({ year: y, endYear: year(h.endYear), place: text(h.place), cc, rg: cc ? text(h.rg) : '', lat: num(h.lat), lon: num(h.lon), basis: h.basis === 'census' ? 'census' : 'home' });
    });
    if (list.length) out[id] = list.sort((a, b) => a.year - b.year);
  });
  return out;
}
/* a war and a battle are read from either spelling: the API's (from, to, url, event; date: {text, year}; place: {latitude, …})
   and the seed file's (from_year, to_year, source_url, event_id; from_date, from_year; latitude, …) */
function conflictOf(x: unknown): Conflict | null {
  if (!isRecord(x) || !text(x.id) || !text(x.name)) return null;
  const sides: Conflict['sides'] = [];
  if (Array.isArray(x.sides)) x.sides.forEach((sd) => { if (isRecord(sd) && text(sd.id) && text(sd.name)) sides.push({ id: text(sd.id), name: text(sd.name) }); });
  return { id: text(x.id), name: text(x.name), from: year(x.from) ?? year(x.from_year), to: year(x.to) ?? year(x.to_year), event: text(x.event) || text(x.event_id), sides };
}
function battleOf(x: unknown): Battle | null {
  if (!isRecord(x) || !text(x.id) || !text(x.name)) return null;
  const d = isRecord(x.date) ? x.date : null, t = isRecord(x.to) ? x.to : null, pl = isRecord(x.place) ? x.place : null;
  const from = d ? year(d.year) : year(x.from_year), to = t ? year(t.year) : year(x.to_year);
  return {
    id: text(x.id), name: text(x.name), kind: text(x.kind) || 'battle', date: d ? text(d.text) : text(x.from_date), to: t ? text(t.text) : text(x.to_date), year: from, toYear: to != null && from != null && to >= from ? to : from,
    place: text(x.placeText) || (pl ? text(pl.name) : typeof x.place === 'string' ? x.place : ''), lat: pl ? num(pl.latitude) : num(x.latitude), lon: pl ? num(pl.longitude) : num(x.longitude),
    summary: text(x.summary), url: text(x.url) || text(x.source_url), family: typeof x.family === 'number' ? x.family : null,
  };
}
function battlesOf(list: unknown): Battle[] {
  const out: Battle[] = [];
  if (Array.isArray(list)) list.forEach((x) => { const b = battleOf(x); if (b) out.push(b); });
  return out.sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999) || (a.name < b.name ? -1 : 1));
}
/* a data file of the static build; null when the build did not write it */
function file(name: string): Promise<unknown> {
  return fetch(nav.asset('data/' + name), { credentials: 'same-origin' }).then((r): Promise<unknown> | null => (r.ok ? r.json() : null)).catch(() => null);
}

const STATIC = FH.mode === 'static';

let events: Promise<HistoricalEvent[]> | null = null, homes: Promise<Residences> | null = null, wars: Promise<Conflict[]> | null = null, warFile: Promise<unknown> | null = null;
const fights = new Map<string, Promise<Battle[]>>();
/* the read-only build's wars file, read once for the list and for each war's battles */
function conflictsFile(): Promise<unknown[]> {
  if (!warFile) warFile = file('conflicts.json');
  return warFile.then((j) => { const l: unknown = isRecord(j) ? j.conflicts : j; return Array.isArray(l) ? l : []; });
}

export const timesApi = {
  /** The shared timeline, earliest first; [] when the build wrote no file. */
  history(): Promise<HistoricalEvent[]> {
    if (events) return events;
    const p = STATIC
      ? file('history.json').then((j) => eventsOf(isRecord(j) ? j.events : j))
      : api<{ eras?: EraRow[] }>('GET', '/api/times/eras').then((j) => eventsOf((j.eras || []).filter((e) => e.source !== 'service')));
    events = p;
    p.catch(() => { events = null; });
    return p;
  },
  /** The dated places of living by person; {} when the record has none (or the build wrote no file). */
  residences(): Promise<Residences> {
    if (homes) return homes;
    const p = STATIC ? file('homes.json').then(homesOf) : api<unknown>('GET', '/api/places/homes').then(homesOf);
    homes = p;
    p.catch(() => { homes = null; });
    return p;
  },
  /** The wars the record of wars knows, earliest first; [] when there is none to read. */
  conflicts(): Promise<Conflict[]> {
    if (wars) return wars;
    const read = (l: unknown[]): Conflict[] => { const out: Conflict[] = []; l.forEach((x) => { const c = conflictOf(x); if (c) out.push(c); }); return out.sort((a, b) => (a.from ?? 9999) - (b.from ?? 9999)); };
    const p = STATIC ? conflictsFile().then(read)
      : api<{ conflicts?: unknown }>('GET', '/api/conflicts').then((j) => read(Array.isArray(j.conflicts) ? j.conflicts : []));
    wars = p;
    p.catch(() => { wars = null; });
    return p;
  },
  /** The "where they lived" text by person id, for those of `ids` that have one; {} in api mode (see the head of this file). */
  livedText(ids: string[]): Promise<Record<string, string>> {
    if (!STATIC || !ids.length) return Promise.resolve({});
    const out: Record<string, string> = {};
    return Promise.all(ids.map((id) => store.person(id).then((d) => { const t = d.person.lived; if (typeof t === 'string' && t.trim()) out[id] = t; }, () => undefined))).then(() => out);
  },
  /** The battles and sites of one war, earliest first; [] when the record has none, or does not have that war (404). */
  battles(conflictId: string): Promise<Battle[]> {
    const had = fights.get(conflictId);
    if (had) return had;
    const p = STATIC ? conflictsFile().then((l) => { const c = l.filter((x) => isRecord(x) && x.id === conflictId)[0]; return battlesOf(isRecord(c) ? c.battles : null); })
      : api<{ battles?: unknown }>('GET', '/api/conflicts/' + enc(conflictId)).then((j) => battlesOf(j.battles), (e: unknown) => { if (missing(e)) return []; throw e; });
    fights.set(conflictId, p);
    p.catch(() => { fights.delete(conflictId); });
    return p;
  },
};
