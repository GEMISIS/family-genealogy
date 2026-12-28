/* Journeys: travelling from one place to another. The shapes are those of the API
   (services/api/src/core/journeys.ts; docs/spec.md, "Journeys: travelling from one place to another"),
   and the read-only build gives the same shapes from data/journeys.json, so a page never asks which
   mode it is in:

     journeysApi.list()          every journey in brief, dated ones in order of time, then the undated
     journeysApi.page(ask)       online: one page of that list, narrowed, with its counts (the read-only build has no pages)
     journeysApi.named(ids)      those of these ids, in brief (online only they are read, not the whole list)
     journeysApi.get(id)         one journey in full (null when it is not in the record)
     journeysApi.ofPerson(id)    the journeys one person made, in the same order
     journeysApi.arcs()          the nameless arcs by decade, for playing through

   A journey without dates is a journey all the same: `depart.year`/`arrive.year` are null, `date` is "".
   Nothing here makes a date, a place or a means up. */
import './ui.ts';
import { FH, st, u } from './core.ts';
import { api, enc, qs } from './store.ts';
import type { Decades, Listing } from './journey-list.ts';
import { storiesApi } from './stories-api.ts';
import { timesApi } from './times-api.ts';
import { placeSaid } from './places.ts';
import type { Media, Source, VisitEntry } from './types.ts';
import { nav } from './nav.ts';

export type JourneyKind = 'emigration' | 'migration' | 'relocation' | 'voyage' | 'military' | 'return' | 'other';
export type JourneyMeans = 'ship' | 'wagon' | 'rail' | 'road' | 'air' | 'foot' | 'river' | 'unknown';
export type JourneyRole = 'traveller' | 'head' | 'born-on-the-way' | 'died-on-the-way' | 'crew';
/** `confirmed`, `probable`, `lead`, `rejected`, `unknown`. */
export type JourneyGrade = 'confirmed' | 'probable' | 'lead' | 'rejected' | 'unknown' | string;

/** A place of a journey: the name as written (a town at most), the modern country and region ("" when
    not known), and coordinates only when the place has them. */
export interface JourneyPlace {
  name: string;
  cc: string;
  rg: string;
  lat?: number;
  lon?: number;
}

/** A date as the record gives it: the words ("12 Apr 1923", "about 1889", "" when not known) and the
    year read from them (null when there is none). */
export interface JourneyDate {
  date: string;
  year: number | null;
}

/** `PersonBrief` of the API: enough to name and link a person. */
export interface JourneyBriefPerson {
  id: string;
  name: string;
  years: string;
  sex?: string;
  living?: true;
  photo?: string;
}

/** One traveller of a journey. */
export interface JourneyPerson {
  person: JourneyBriefPerson;
  role: JourneyRole;
  /** the age as the document gives it; "" when it does not */
  age: string;
  note: string;
  /** only when it differs from the journey's grade; else "" */
  grade: string;
}

/** A port or waypoint between the two ends, in order. */
export interface JourneyStop {
  place: JourneyPlace;
  date: string;
  year: number | null;
  note: string;
}

/** A journey in a list: enough to name it, date it and draw it (`JourneyBrief` of the API). */
export interface JourneyBrief {
  id: string;
  title: string;
  kind: JourneyKind;
  from: JourneyPlace | null;
  to: JourneyPlace | null;
  /** the places in between, in order */
  via: JourneyPlace[];
  depart: JourneyDate;
  arrive: JourneyDate;
  means: JourneyMeans;
  /** the ship's or the train's name; "" when not known */
  vessel: string;
  grade: JourneyGrade;
  /** the travellers' ids, in the record's order */
  people: string[];
  /** the id of the shared-timeline event it was part of; "" for none */
  event: string;
}

/** One page of the list of journeys asked for (`GET /api/journeys`). */
export interface JourneyQuestion {
  /** the family of the reader's starting person only (everyone's when none is theirs) */
  family: boolean;
  /** the reader has possible parents switched on */
  leads: boolean;
  q: string;
  offset: number;
  limit: number;
}
export type JourneyListing = Listing<JourneyBrief>;

/** A kept file of a source (opened through GET /api/sources/{n}/files/{fileId}). */
export interface JourneyFile {
  id: string;
  role: string;
  page: number;
  name: string;
  type: string;
  bytes: number | null;
}

/** The wider movement a journey was part of, from the shared timeline. */
export interface JourneyEvent {
  id: string;
  title: string;
  kind: string;
  from: number;
  to: number;
  summary: string;
  url: string;
}

/** One journey in full (`GET /api/journeys/{id}`; the static build gives the same). */
export interface Journey {
  id: string;
  title: string;
  kind: JourneyKind;
  from: JourneyPlace | null;
  to: JourneyPlace | null;
  depart: JourneyDate;
  arrive: JourneyDate;
  means: JourneyMeans;
  vessel: string;
  /** the way taken, in words */
  route: string;
  summary: string;
  grade: JourneyGrade;
  evidence: string;
  /** "import": from the research; "site": made on the site */
  origin: string;
  stops: JourneyStop[];
  people: JourneyPerson[];
  event: JourneyEvent | null;
  /** the documents: each source the journey cites, with the files kept for it */
  sources: (Source & { files: JourneyFile[] })[];
  pictures: Media[];
  visits: VisitEntry[];
  chapters: { slug: string; title: string; kicker: string }[];
  /** the same four as the record lists them: source numbers, picture ids, place-to-visit ids, chapter slugs */
  src: number[];
  media: string[];
  places_to_visit: string[];
  stories: string[];
}

/** The written form of a journey (`JourneyRecord` of the API): what a proposal sends. */
export interface JourneyRecord {
  id?: string;
  title: string;
  kind: JourneyKind;
  from: string | { place: string; cc?: string; rg?: string; lat?: number; lon?: number };
  to: string | { place: string; cc?: string; rg?: string; lat?: number; lon?: number };
  depart: string;
  arrive: string;
  /** the year each date is placed at, when the record says so itself (null: not placed, whatever the words say);
      left out, the year is read from the date as written */
  departYear?: number | null;
  arriveYear?: number | null;
  means: JourneyMeans;
  vessel: string;
  route: string;
  summary: string;
  grade: JourneyGrade;
  evidence: string;
  event?: string;
  /** a stop may carry the modern country and region of its place for the map (the API keeps them beside the name) */
  stops: { place: string; date: string; note: string; cc?: string; rg?: string }[];
  people: { id: string; role: JourneyRole; age: string; note: string; grade?: string }[];
  src: number[];
  media: string[];
  places_to_visit: string[];
  stories: string[];
}

/** One row of the arcs: `[decade, fromCc, fromRg, fromLat, fromLon, toCc, toRg, toLat, toLon, journeys, people]`. */
export type JourneyArcRow = [number, string, string, number | null, number | null, string, string, number | null, number | null, number, number];
/** `GET /api/journeys/arcs`: every dated journey as a nameless arc by decade. */
export interface JourneyArcs {
  v: 1;
  step: 10;
  from: number;
  to: number;
  rows: JourneyArcRow[];
  /** journeys left out because they have no year, or neither end is placed */
  undated: number;
  unplaced: number;
}

/** The year a journey is placed at: when it left, else when it arrived; null when neither is dated. */
export function journeyYear(j: { depart: JourneyDate; arrive: JourneyDate }): number | null {
  return j.depart.year ?? j.arrive.year;
}

// ---------------------------------------------------------------------------------------------
// reading whatever arrives (never throws; what cannot be read is left out)
// ---------------------------------------------------------------------------------------------

const KINDS: readonly string[] = ['emigration', 'migration', 'relocation', 'voyage', 'military', 'return', 'other'];
const MEANS: readonly string[] = ['ship', 'wagon', 'rail', 'road', 'air', 'foot', 'river', 'unknown'];
const ROLES: readonly string[] = ['traveller', 'head', 'born-on-the-way', 'died-on-the-way', 'crew'];
function isKind(x: string): x is JourneyKind { return KINDS.indexOf(x) >= 0; }
function isMeans(x: string): x is JourneyMeans { return MEANS.indexOf(x) >= 0; }
function isRole(x: string): x is JourneyRole { return ROLES.indexOf(x) >= 0; }
function isRecord(x: unknown): x is Record<string, unknown> { return typeof x === 'object' && x !== null && !Array.isArray(x); }
function text(x: unknown): string { return typeof x === 'string' ? x : ''; }
const STATIC = FH.mode === 'static';
/* What the research writes for something it does not know is sometimes the word itself ("unknown", "not known", "?"): that
   is a blank, and the pages say a blank in their own words or say nothing. The API and the build already read a date so
   (`date: ""`), and the API a place (an end is null, a stop is left out). The words of a journey (the way taken, how it is
   known, the ship, a traveller's age and note) still arrive as written from both, so the word is read as a blank here. */
function said(x: unknown): string { const t = text(x).trim(); return /^(unknown|not known|not recorded|unrecorded|n\/a|\?+)\.?$/i.test(t) ? '' : t; }
/* The name of a place. From the API it is a name. The read-only build's file can still carry a place written "unknown"
   as a place of that name (tools/build.ts does not yet leave it out as the import does): there it is no place. */
function placeName(x: unknown): string { return STATIC ? said(x) : text(x).trim(); }
function list(x: unknown): unknown[] { return Array.isArray(x) ? x : []; }
function strings(x: unknown): string[] { return list(x).filter((y): y is string => typeof y === 'string' && y !== ''); }
function missing(e: unknown): boolean { return isRecord(e) && e.status === 404; }

function placeOf(x: unknown): JourneyPlace | null {
  const name = isRecord(x) ? placeName(x.name) : '';
  if (!isRecord(x) || !name) return null;
  const cc = text(x.cc), rg = cc ? text(x.rg) : '', p: JourneyPlace = { name: placeSaid(name, cc, rg), cc, rg };
  if (typeof x.lat === 'number' && typeof x.lon === 'number' && Math.abs(x.lat) <= 90 && Math.abs(x.lon) <= 180) { p.lat = x.lat; p.lon = x.lon; }
  return p;
}
function dateOf(x: unknown): JourneyDate {
  if (!isRecord(x)) return { date: '', year: null };
  return { date: text(x.date), year: typeof x.year === 'number' && Number.isInteger(x.year) ? x.year : null };
}
function stopsOf(x: unknown): JourneyStop[] {
  const out: JourneyStop[] = [];
  list(x).forEach((s) => {
    const place = isRecord(s) ? placeOf(s.place) : null;
    if (isRecord(s) && place) out.push({ place, date: text(s.date), year: typeof s.year === 'number' ? s.year : null, note: said(s.note) });
  });
  return out;
}
/* a journey in brief, from the API's brief (`via`, `people` as ids) or from a journey as the build writes it (`stops`, `people` as records) */
function briefOf(x: unknown): JourneyBrief | null {
  if (!isRecord(x) || !text(x.id)) return null;
  const kind = text(x.kind), means = text(x.means), via: JourneyPlace[] = [];
  if (Array.isArray(x.via)) x.via.forEach((p) => { const q = placeOf(p); if (q) via.push(q); });
  else stopsOf(x.stops).forEach((s) => { via.push(s.place); });
  const people: string[] = [];
  list(x.people).forEach((p) => { const id = typeof p === 'string' ? p : isRecord(p) ? text(p.id) : ''; if (id && people.indexOf(id) < 0) people.push(id); });
  return {
    id: text(x.id), title: text(x.title) || 'A journey', kind: isKind(kind) ? kind : 'other', from: placeOf(x.from), to: placeOf(x.to), via,
    depart: dateOf(x.depart), arrive: dateOf(x.arrive), means: isMeans(means) ? means : 'unknown', vessel: said(x.vessel), grade: text(x.grade) || 'unknown', people,
    event: typeof x.event === 'string' ? x.event : '',
  };
}
function sortBriefs(list0: JourneyBrief[]): JourneyBrief[] {
  return list0.map((j, i) => ({ j, i })).sort((a, b) => (journeyYear(a.j) ?? 99999) - (journeyYear(b.j) ?? 99999) || a.i - b.i).map((x) => x.j);
}
function sourceOf(x: unknown): (Source & { files: JourneyFile[] }) | null {
  if (!isRecord(x) || typeof x.n !== 'number' || !text(x.title)) return null;
  const s: Source & { files: JourneyFile[] } = { n: x.n, title: text(x.title), files: [] };
  (['says', 'quote', 'url', 'kind', 'checked', 'from', 'wb'] as const).forEach((k) => { const val = text(x[k]); if (val) s[k] = val; });
  if (typeof x.dead === 'number') s.dead = x.dead;
  if (typeof x.kept === 'number') s.kept = x.kept;
  if (Array.isArray(x.copy)) s.copy = x.copy.filter((k): k is 'file' | 'text' | 'pdf' | 'wayback' => k === 'file' || k === 'text' || k === 'pdf' || k === 'wayback');
  list(x.files).forEach((f) => { if (isRecord(f) && text(f.id)) s.files.push({ id: text(f.id), role: text(f.role), page: typeof f.page === 'number' ? f.page : 0, name: text(f.name), type: text(f.type), bytes: typeof f.bytes === 'number' ? f.bytes : null }); });
  return s;
}
function eventOf(x: unknown): JourneyEvent | null {
  if (!isRecord(x) || !text(x.id) || !text(x.title)) return null;
  const from = typeof x.from === 'number' ? x.from : 0, to = typeof x.to === 'number' ? x.to : from;
  return { id: text(x.id), title: text(x.title), kind: text(x.kind) || 'other', from, to, summary: text(x.summary), url: text(x.url) };
}
/* a page of the list, with what it says about the whole of it */
function listingFrom(j: Record<string, unknown>): JourneyListing {
  const count = (x: unknown): number => (typeof x === 'number' && x > 0 ? x : 0), rows: JourneyBrief[] = [], decades: Decades = [];
  list(j.journeys).forEach((x) => { const b = briefOf(x); if (b) rows.push(b); });
  list(j.decades).forEach((d) => { if (Array.isArray(d)) decades.push([typeof d[0] === 'number' ? d[0] : null, count(d[1])]); });
  return { total: count(j.total), all: count(j.all), inFamily: count(j.inFamily), everyone: j.everyone === true, decades, journeys: rows };
}
/* the travellers of a journey: the API names each (`person`); the build's file gives ids, named from the people index */
function peopleOf(x: unknown): JourneyPerson[] {
  const out: JourneyPerson[] = [];
  list(x).forEach((t) => {
    if (!isRecord(t)) return;
    let person: JourneyBriefPerson | null = null;
    if (isRecord(t.person) && text(t.person.id)) {
      person = { id: text(t.person.id), name: text(t.person.name), years: text(t.person.years) };
      if (text(t.person.sex)) person.sex = text(t.person.sex);
      if (t.person.living === true) person.living = true;
      if (text(t.person.photo)) person.photo = text(t.person.photo);
    } else {
      const p = st.P ? st.P[text(t.id)] : undefined;
      if (p) { person = { id: p.id, name: p.name, years: u.when(p) }; if (p.sex) person.sex = p.sex; if (p.living) person.living = true; }
    }
    const role = text(t.role);
    if (person) out.push({ person, role: isRole(role) ? role : 'traveller', age: said(t.age), note: said(t.note), grade: text(t.grade) });
  });
  return out;
}
function isMedia(x: unknown): x is Media { return isRecord(x) && typeof x.id === 'string' && typeof x.file === 'string'; }
function isVisit(x: unknown): x is VisitEntry { return isRecord(x) && typeof x.id === 'string' && typeof x.title === 'string' && Array.isArray(x.people); }
/* the parts of a journey that both the API's answer and the build's file spell the same way */
function coreOf(x: Record<string, unknown>, b: JourneyBrief): Omit<Journey, 'event' | 'sources' | 'pictures' | 'visits' | 'chapters'> {
  const src: number[] = [];
  list(x.src).forEach((n) => { if (typeof n === 'number' && Number.isInteger(n) && src.indexOf(n) < 0) src.push(n); });
  return {
    id: b.id, title: b.title, kind: b.kind, from: b.from, to: b.to, depart: b.depart, arrive: b.arrive, means: b.means, vessel: b.vessel, grade: b.grade,
    route: said(x.route), summary: text(x.summary), evidence: said(x.evidence), origin: text(x.origin) || 'import',
    stops: stopsOf(x.stops), people: peopleOf(x.people), src, media: strings(x.media), places_to_visit: strings(x.places_to_visit), stories: strings(x.stories),
  };
}
/* GET /api/journeys/{id} */
function detailOf(x: unknown): Journey | null {
  const b = briefOf(x);
  if (!isRecord(x) || !b) return null;
  const sources: Journey['sources'] = [], chapters: Journey['chapters'] = [];
  list(x.sources).forEach((s) => { const r = sourceOf(s); if (r) sources.push(r); });
  list(x.chapters).forEach((c) => { if (isRecord(c) && text(c.slug)) chapters.push({ slug: text(c.slug), title: text(c.title) || text(c.slug), kicker: text(c.kicker) }); });
  return { ...coreOf(x, b), event: eventOf(x.event), sources, pictures: list(x.pictures).filter(isMedia), visits: list(x.visits).filter(isVisit), chapters };
}

// ---------------------------------------------------------------------------------------------
// the calls
// ---------------------------------------------------------------------------------------------

/* what the read-only build wrote: the journeys as the API holds them, and the sources that are theirs alone */
interface Built {
  briefs: JourneyBrief[];
  raw: Map<string, Record<string, unknown>>;
  sources: Map<number, Source & { files: JourneyFile[] }>;
}
let built: Promise<Built> | null = null;
function file(): Promise<Built> {
  if (built) return built;
  const p = fetch(nav.asset('data/journeys.json'), { credentials: 'same-origin' }).then((r): Promise<unknown> | null => (r.ok ? r.json() : null)).then((j): Built => {
    const out: Built = { briefs: [], raw: new Map(), sources: new Map() }, entries = isRecord(j) ? list(j.journeys) : list(j);
    entries.forEach((x) => { const b = briefOf(x); if (b && isRecord(x) && !out.raw.has(b.id)) { out.briefs.push(b); out.raw.set(b.id, x); } });
    out.briefs = sortBriefs(out.briefs);
    if (isRecord(j)) list(j.sources).forEach((s) => { const r = sourceOf(s); if (r) out.sources.set(r.n, r); });
    return out;
  });
  built = p;
  p.catch(() => { built = null; });
  return p;
}

let briefs: Promise<JourneyBrief[]> | null = null, known: JourneyBrief[] | null = null, arcsP: Promise<JourneyArcs> | null = null;
const details = new Map<string, Promise<Journey | null>>();
/* some journeys asked for by id: what the server takes at once, and what the gateway takes of an address */
const asked = new Map<string, Promise<JourneyBrief[]>>(), NAMED_AT_ONCE = 200, NAMED_LENGTH = 4000;

/** The same arcs GET /api/journeys/arcs gives, worked out from the list (services/api/src/core/journeys.ts, `journeyArcs`). */
export function arcsOf(journeys: readonly JourneyBrief[]): JourneyArcs {
  const rows = new Map<string, JourneyArcRow>(), placed = (p: JourneyPlace | null): p is JourneyPlace => p !== null && (p.cc !== '' || p.lat !== undefined);
  let undated = 0, unplaced = 0, from = 0, to = 0;
  journeys.forEach((j) => {
    const year = journeyYear(j);
    if (year === null) { undated++; return; }
    const a = j.from, b = j.to;
    if (!placed(a) || !placed(b)) { unplaced++; return; }
    const decade = Math.floor(year / 10) * 10;
    const row: JourneyArcRow = [decade, a.cc, a.rg, a.lat ?? null, a.lon ?? null, b.cc, b.rg, b.lat ?? null, b.lon ?? null, 1, j.people.length];
    const key = row.slice(0, 9).join('|'), same = rows.get(key);
    if (same) { same[9]++; same[10] += j.people.length; } else rows.set(key, row);
    if (!from || decade < from) from = decade;
    if (decade > to) to = decade;
  });
  return { v: 1, step: 10, from, to, rows: Array.from(rows.values()).sort((x, y) => x[0] - y[0] || (x.slice(1, 9).join('|') < y.slice(1, 9).join('|') ? -1 : 1)), undated, unplaced };
}
function arcRow(x: unknown): JourneyArcRow | null {
  if (!Array.isArray(x) || x.length < 11 || typeof x[0] !== 'number') return null;
  const s = (i: number): string => text(x[i]), n = (i: number): number | null => (typeof x[i] === 'number' ? x[i] : null);
  return [x[0], s(1), s(2), n(3), n(4), s(5), s(6), n(7), n(8), n(9) ?? 1, n(10) ?? 0];
}

/* one person's journeys, asked for and arrived */
const theirs = new Map<string, Promise<JourneyBrief[]>>(), theirsNow = new Map<string, JourneyBrief[]>();

export const journeysApi = {
  /** Every journey in brief: dated ones in order of time (placed at the year it left, else the year it arrived), then the undated. [] when the record has none. */
  list(): Promise<JourneyBrief[]> {
    if (briefs) return briefs;
    const p = STATIC ? file().then((b) => b.briefs)
      : api<{ journeys?: unknown }>('GET', '/api/journeys').then((j) => { const out: JourneyBrief[] = []; list(j.journeys).forEach((x) => { const b = briefOf(x); if (b) out.push(b); }); return out; }, (e: unknown) => { if (missing(e)) return []; throw e; });
    briefs = p;
    p.then((l) => { known = l; }, () => { briefs = null; });
    return p;
  },
  /** One page of the list (online only). The answer brings the travellers on it (`cast`), and the store keeps them. */
  page(ask: JourneyQuestion): Promise<JourneyListing> {
    return api<Record<string, unknown>>('GET', '/api/journeys' + qs({ family: ask.family, leads: ask.leads, q: ask.q, offset: ask.offset, limit: ask.limit })).then(listingFrom);
  },
  /** A search of the journeys (online only): every word somewhere in one's words or years, those of `first` first. */
  find(q: string, first: readonly string[], limit: number): Promise<{ total: number; journeys: JourneyBrief[] }> {
    const who = first.filter((id) => /^[A-Za-z0-9_-]{1,80}$/.test(id)).slice(0, 100).join(',');
    return api<Record<string, unknown>>('GET', '/api/journeys' + qs({ q, first: who, match: 'words', cast: '0', limit })).then((j) => { const r = listingFrom(j); return { total: r.total, journeys: r.journeys }; });
  },
  /** The journeys of these ids that are in the record, in brief. `came`: the same as an answer already gave them, by id. */
  named(named: readonly string[], came?: Record<string, unknown>): Promise<JourneyBrief[]> {
    /* (anything else is the id of nothing) */
    const ids = named.filter((id) => /^[A-Za-z0-9_-]{1,80}$/.test(id));
    if (!ids.length) return Promise.resolve([]);
    const from = (l: readonly JourneyBrief[]): JourneyBrief[] => l.filter((j) => ids.includes(j.id));
    if (came) return Promise.resolve(ids.flatMap((id) => briefOf(came[id]) || []));
    if (STATIC || known || ids.length > NAMED_AT_ONCE || ids.join(',').length > NAMED_LENGTH) return journeysApi.list().then(from);
    const key = ids.join(','), had = asked.get(key);
    if (had) return had;
    const p = api<Record<string, unknown>>('GET', '/api/journeys?ids=' + ids.join(',') + '&limit=' + ids.length).then((j) => from(listingFrom(j).journeys));
    asked.set(key, p);
    p.catch(() => { asked.delete(key); });
    return p;
  },
  /** The journeys one person made, in the order of the list. */
  ofPerson(personId: string): Promise<JourneyBrief[]> {
    const had = theirs.get(personId);
    if (had) return had;
    /* online only theirs are read, not everyone's */
    const p = STATIC || known ? journeysApi.list().then((l) => l.filter((j) => j.people.indexOf(personId) >= 0))
      : api<{ journeys?: unknown }>('GET', '/api/journeys' + qs({ person: personId })).then((j) => list(j.journeys).flatMap((x) => briefOf(x) || []), (e: unknown) => { if (missing(e)) return []; throw e; });
    theirs.set(personId, p);
    p.then((l) => { if (theirs.get(personId) === p) theirsNow.set(personId, l); }, () => { if (theirs.get(personId) === p) theirs.delete(personId); });
    return p;
  },
  /** The same when they have already arrived this visit; null before. */
  ofPersonNow(personId: string): JourneyBrief[] | null { return theirsNow.get(personId) || (known ? known.filter((j) => j.people.indexOf(personId) >= 0) : null); },
  /** One journey in full; null when it is not in the record. */
  get(id: string): Promise<Journey | null> {
    const had = details.get(id);
    if (had) return had;
    const p = STATIC ? file().then((b) => {
      const x = b.raw.get(id), brief = x ? briefOf(x) : null;
      if (!x || !brief) return null;
      const core = coreOf(x, brief), own = core.src.filter((n) => b.sources.has(n)), rest = core.src.filter((n) => !b.sources.has(n));
      return Promise.all([storiesApi.sources(rest), storiesApi.visit(), typeof x.event === 'string' && x.event ? timesApi.history().then((h) => h, () => []) : Promise.resolve([])]).then((r): Journey => {
        const sources: Journey['sources'] = [];
        core.src.forEach((n) => { const mine = own.indexOf(n) >= 0 ? b.sources.get(n) : undefined, s = mine || (r[0][n] ? { ...r[0][n], files: [] } : null); if (s) sources.push(s); });
        const visits: VisitEntry[] = [], pictures: Media[] = [], chapters: Journey['chapters'] = [];
        core.places_to_visit.forEach((vid) => { const e = r[1] ? r[1].entries.filter((q) => q.id === vid)[0] : undefined; if (e) visits.push(e); });
        core.media.forEach((mid) => { const m = st.M[mid]; if (m) pictures.push(m); });
        core.stories.forEach((slug) => { const s = st.stories.filter((q) => q.slug === slug)[0]; if (s) chapters.push({ slug: s.slug, title: s.title, kicker: s.kicker || '' }); });
        const ev = r[2].filter((e) => e.id === x.event)[0];
        return { ...core, event: ev ? { id: ev.id, title: ev.title, kind: ev.kind, from: ev.from, to: ev.to, summary: ev.summary, url: ev.url } : null, sources, pictures, visits, chapters };
      });
    }) : api<unknown>('GET', '/api/journeys/' + enc(id)).then(detailOf, (e: unknown) => { if (missing(e)) return null; throw e; });
    details.set(id, p);
    p.catch(() => { details.delete(id); });
    return p;
  },
  /** Every dated journey as a nameless arc by decade (`GET /api/journeys/arcs`; the read-only build works the same out from its file). */
  arcs(): Promise<JourneyArcs> {
    if (arcsP) return arcsP;
    const empty: JourneyArcs = { v: 1, step: 10, from: 0, to: 0, rows: [], undated: 0, unplaced: 0 };
    const p = STATIC ? journeysApi.list().then(arcsOf)
      : api<Record<string, unknown>>('GET', '/api/journeys/arcs').then((j): JourneyArcs => {
        const rows: JourneyArcRow[] = [];
        list(j.rows).forEach((x) => { const r = arcRow(x); if (r) rows.push(r); });
        return { v: 1, step: 10, from: typeof j.from === 'number' ? j.from : 0, to: typeof j.to === 'number' ? j.to : 0, rows, undated: typeof j.undated === 'number' ? j.undated : 0, unplaced: typeof j.unplaced === 'number' ? j.unplaced : 0 };
      }, (e: unknown) => { if (missing(e)) return empty; throw e; });
    arcsP = p;
    p.catch(() => { arcsP = null; });
    return p;
  },
  /** After the record changed (a journey was approved): ask again next time. */
  forget(): void { theirs.clear(); theirsNow.clear(); briefs = null; known = null; arcsP = null; built = null; details.clear(); asked.clear(); },
};
