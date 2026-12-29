/**
 * Journeys: travelling from one place to another, with who travelled, the stops on the way, and
 * the documents, pictures, places to visit and chapters that go with it.
 *
 * This module is pure. It holds the one written form of a journey (`JourneyRecord`: what the
 * research file gives, what a member or an agent proposes, what an administrator edits, and what
 * the change log keeps before and after), its validation, and what the API derives from the
 * journeys held in memory: the list with its filters, one journey in full, the journeys of a year
 * and the nameless arcs by decade.
 *
 * Places are towns at most, never street addresses. A journey without dates is a journey all the
 * same: it is listed, it is on the person's page among the undated things, and it is left out of
 * anything that is drawn against time.
 */
import type { HistoricalEvent } from '../db/notebooks';
import type { PersonBrief, Snapshot } from './snapshot';
import { briefById } from './snapshot';
import type { Media, Source, VisitEntry } from './types';
import { asText, isId, isPlainObject } from './validate';
import { placeWritten } from './washington';

export const JOURNEY_KINDS = ['emigration', 'migration', 'relocation', 'voyage', 'military', 'return', 'other'] as const;
export const JOURNEY_MEANS = ['ship', 'wagon', 'rail', 'road', 'air', 'foot', 'river', 'unknown'] as const;
export const JOURNEY_ROLES = ['traveller', 'head', 'born-on-the-way', 'died-on-the-way', 'crew'] as const;
export const JOURNEY_GRADES = ['confirmed', 'probable', 'lead', 'rejected', 'unknown'] as const;
export type JourneyKind = (typeof JOURNEY_KINDS)[number];
export type JourneyMeans = (typeof JOURNEY_MEANS)[number];
export type JourneyRole = (typeof JOURNEY_ROLES)[number];

export const JOURNEY_MAX_PEOPLE = 400;
export const JOURNEY_MAX_STOPS = 30;

/** A journey as it is written down. Every list is in the order the record gives. */
export interface JourneyRecord {
  id: string;
  title: string;
  kind: JourneyKind;
  /** The places as written ("Bremerhaven, Germany"); '' when not known. */
  from: string;
  to: string;
  /** The dates as written ("12 Apr 1923", "about 1889"); '' when not known. */
  depart: string;
  arrive: string;
  /**
   * The year each date is placed at, when the input says so itself ({date, year}: null means "do not
   * place it"). Left out, the year is read from the date as written.
   */
  departYear?: number | null;
  arriveYear?: number | null;
  means: JourneyMeans;
  /** The ship's or the train's name. */
  vessel: string;
  route: string;
  summary: string;
  grade: string;
  evidence: string;
  /** The id of a shared-timeline event the journey was part of; '' for none. */
  event: string;
  stops: { place: string; date: string; note: string }[];
  people: { id: string; role: JourneyRole; age: string; note: string; grade: string }[];
  /** Source numbers of the record. */
  src: number[];
  media: string[];
  places_to_visit: string[];
  stories: string[];
}

/** What an input said about a place beyond its name: the modern country and region, and coordinates. */
export interface PlaceHint {
  cc?: string;
  rg?: string;
  lat?: number;
  lon?: number;
}

export class JourneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JourneyError';
  }
}

/** What a journey may point at. */
export interface JourneyContext {
  hasPerson(id: string): boolean;
  hasMedia(id: string): boolean;
  hasVisit(id: string): boolean;
  hasStory(slug: string): boolean;
  hasSource(n: number): boolean;
  hasEvent(id: string): boolean;
}

const KIND_WORDS: Record<string, JourneyKind> = { 'migration-within-a-country': 'migration', 'internal-migration': 'migration', 'military-movement': 'military', immigration: 'emigration', move: 'relocation' };
const MEANS_WORDS: Record<string, JourneyMeans> = { train: 'rail', railway: 'rail', railroad: 'rail', car: 'road', coach: 'road', bus: 'road', boat: 'ship', steamship: 'ship', sea: 'ship', plane: 'air', walking: 'foot', riverboat: 'river', horse: 'road', horseback: 'road', stagecoach: 'road', canal: 'river', steamboat: 'river' };
const ROLE_WORDS: Record<string, JourneyRole> = { 'head-of-party': 'head', passenger: 'traveller', traveler: 'traveller', born: 'born-on-the-way', died: 'died-on-the-way' };
/** A text that says nothing is known ("unknown", "not known", "?"), with the remark in brackets it may carry. */
export const UNKNOWN_TEXT = /^(?:unknown|not known|\?+)\s*(?:[(\[]\s*(\S.*)?[)\]])?[\s.]*$/i;
const word = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase().replace(/[\s_]+/g, '-') : '');

/** True for text that reads like a street address rather than a town. */
export function streetAddress(place: string): boolean {
  return /^\s*\d+[a-z]?[\s,]+\S/i.test(place) || /\b\d+\s+(\S+\s+){0,3}(street|st\.?|road|rd\.?|avenue|ave\.?|lane|ln\.?|drive|dr\.?|court|ct\.?|boulevard|blvd\.?|terrace|close|crescent|strasse|straße|rue|via)\b/i.test(place) || /\b(apt\.?|apartment|unit|flat|suite|p\.?\s?o\.?\s?box)\s*#?\s*\d+/i.test(place);
}

export interface ValidatedJourney {
  record: JourneyRecord;
  /** Hints for the places named, by the place text as written. */
  hints: Map<string, PlaceHint>;
  /** Lenient reading only: what the input pointed at that is not in the record (left out). */
  dropped: string[];
}

/**
 * Checks a journey and returns it in its written form. Strict (a proposal, an administrator's
 * edit): anything it points at that is not in the record is refused with a JourneyError. Lenient
 * (the research file): such references are left out and listed in `dropped`.
 */
export function validateJourney(input: unknown, ctx: JourneyContext, opts: { lenient?: boolean; maxPeople?: number } = {}): ValidatedJourney {
  const bad = (message: string): never => {
    throw new JourneyError(message);
  };
  if (!isPlainObject(input)) return bad('The journey must be a JSON object.');
  const dropped: string[] = [];
  const miss = (what: string): void => {
    if (opts.lenient) dropped.push(what);
    else bad(`${what} is not in the record.`);
  };
  const hints = new Map<string, PlaceHint>();
  const plain = (v: unknown, max: number, what: string, multiline = false): string => {
    if (v === undefined || v === null || v === '') return '';
    const t = asText(typeof v === 'number' ? String(v) : v, { max, multiline, noAngles: true });
    return t === null ? bad(`${what} must be plain text of at most ${max} characters.`) : t;
  };
  // a place written "unknown" (with or without a remark in brackets) is no place: nothing is made
  // for it, and a remark is kept with the evidence. The vessel, the route and a traveller's age written
  // so say nothing either: they are left empty, the remark of the first two kept with the evidence, a
  // traveller's with that traveller's note.
  const remarks: string[] = [];
  const unknownText = (text: string, what: string, into: string[] = remarks): boolean => {
    const unknown = UNKNOWN_TEXT.exec(text);
    if (unknown?.[1]) into.push(`${what[0].toUpperCase()}${what.slice(1)} unknown (${unknown[1].trim()}).`);
    return unknown !== null;
  };
  const free = (v: unknown, max: number, what: string, multiline = false): string => {
    const text = plain(v, max, what, multiline);
    return text && unknownText(text, what) ? '' : text;
  };
  const place = (v: unknown, what: string): string => {
    const raw = isPlainObject(v) ? (v.place ?? v.name) : v;
    const at = isPlainObject(v) ? v : {};
    const text = placeWritten(plain(raw, 240, what), typeof at.cc === 'string' ? at.cc : null, typeof at.rg === 'string' ? at.rg : null);
    if (!text) return '';
    if (unknownText(text, what)) return '';
    if (streetAddress(text)) return bad(`${what}: give the town or village, not a street address. Street addresses are not kept.`);
    if (isPlainObject(v)) {
      const hint: PlaceHint = {};
      if (typeof v.cc === 'string' && /^[A-Z]{2}$/.test(v.cc)) hint.cc = v.cc;
      if (hint.cc && typeof v.rg === 'string' && /^[A-Za-z0-9-]{1,12}$/.test(v.rg)) hint.rg = v.rg;
      if (typeof v.lat === 'number' && typeof v.lon === 'number' && Math.abs(v.lat) <= 90 && Math.abs(v.lon) <= 180) {
        hint.lat = v.lat;
        hint.lon = v.lon;
      }
      if (Object.keys(hint).length) hints.set(text, { ...(hints.get(text) ?? {}), ...hint });
    }
    return text;
  };
  // a date as written; the research file may give it as {date, year}; "unknown" is no date
  const date = (v: unknown, what: string): string => {
    const text = plain(isPlainObject(v) ? (v.date ?? v.text ?? v.date_text) : v, 160, what);
    return /^(unknown|not known|\?)$/i.test(text) ? '' : text;
  };
  // {date, year}: the year the input places the date at itself (null: it is not placed); undefined when it does not say
  const yearOf = (v: unknown, what: string): number | null | undefined => {
    if (!isPlainObject(v) || v.year === undefined) return undefined;
    if (v.year === null) return null;
    if (typeof v.year !== 'number' || !Number.isInteger(v.year) || v.year < 100 || v.year > 2029) return opts.lenient ? undefined : bad(`${what}: year must be a whole year.`);
    return v.year;
  };
  const list = (v: unknown, max: number, what: string): unknown[] => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.length > max) return bad(`${what} must be a list of at most ${max}.`);
    return v;
  };

  const title = asText(input.title, { min: 3, max: 200, noAngles: true });
  if (title === null) return bad('title: a plain title of 3 to 200 characters is needed.');
  let id = '';
  if (input.id !== undefined && input.id !== null && input.id !== '') {
    if (typeof input.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,79}$/.test(input.id) || input.id === 'arcs') return bad('id is 2 to 80 lower-case letters, digits and hyphens.');
    id = input.id;
  }
  const kindWord = word(input.kind);
  const kind = (JOURNEY_KINDS as readonly string[]).includes(kindWord) ? (kindWord as JourneyKind) : (KIND_WORDS[kindWord] ?? (kindWord === '' || opts.lenient ? 'other' : bad(`kind must be one of ${JOURNEY_KINDS.join(', ')}.`)));
  const meansWord = word(input.means);
  const means = (JOURNEY_MEANS as readonly string[]).includes(meansWord) ? (meansWord as JourneyMeans) : (MEANS_WORDS[meansWord] ?? (meansWord === '' || opts.lenient ? 'unknown' : bad(`means must be one of ${JOURNEY_MEANS.join(', ')}.`)));
  const gradeWord = word(input.grade);
  const grade = (JOURNEY_GRADES as readonly string[]).includes(gradeWord) ? gradeWord : gradeWord === '' || opts.lenient ? 'unknown' : bad(`grade must be one of ${JOURNEY_GRADES.join(', ')}.`);

  const record: JourneyRecord = {
    id,
    title,
    kind,
    from: place(input.from, 'from'),
    to: place(input.to, 'to'),
    depart: date(input.depart, 'depart'),
    arrive: date(input.arrive, 'arrive'),
    means,
    vessel: free(input.vessel, 120, 'vessel'),
    route: free(input.route, 600, 'route', true),
    summary: plain(input.summary, 3000, 'summary', true),
    grade,
    evidence: plain(input.evidence, 3000, 'evidence', true),
    event: '',
    stops: [],
    people: [],
    src: [],
    media: [],
    places_to_visit: [],
    stories: [],
  };
  const departYear = yearOf(input.depart, 'depart');
  const arriveYear = yearOf(input.arrive, 'arrive');
  if (departYear !== undefined) record.departYear = departYear;
  if (arriveYear !== undefined) record.arriveYear = arriveYear;
  if (!record.from && !record.to && !opts.lenient) return bad('A journey needs at least where it started or where it ended (from, to).');
  if (input.event !== undefined && input.event !== null && input.event !== '') {
    if (typeof input.event === 'string' && ctx.hasEvent(input.event)) record.event = input.event;
    else miss(`event ${String(input.event).slice(0, 80)}`);
  }
  for (const raw of list(input.stops, JOURNEY_MAX_STOPS, 'stops')) {
    const where = place(raw, 'A stop');
    if (!where) {
      // the research file may list a stop nobody could name: it is left out, the rest is kept
      if (opts.lenient) continue;
      return bad('Every stop needs a place.');
    }
    record.stops.push({ place: where, date: isPlainObject(raw) ? date(raw.date, 'A stop\'s date') : '', note: isPlainObject(raw) ? plain(raw.note, 300, 'A stop\'s note') : '' });
  }
  for (const raw of list(input.people, opts.maxPeople ?? JOURNEY_MAX_PEOPLE, 'people')) {
    const pid = isPlainObject(raw) ? raw.id : raw;
    if (!isId(pid)) return bad('people: every traveller needs the id of a person in the record.');
    if (record.people.some((p) => p.id === pid)) continue;
    if (!ctx.hasPerson(pid)) {
      miss(`person ${pid}`);
      continue;
    }
    const r = isPlainObject(raw) ? raw : {};
    const roleWord = word(r.role);
    const role = (JOURNEY_ROLES as readonly string[]).includes(roleWord) ? (roleWord as JourneyRole) : (ROLE_WORDS[roleWord] ?? (roleWord === '' || opts.lenient ? 'traveller' : bad(`role must be one of ${JOURNEY_ROLES.join(', ')}.`)));
    const personGrade = word(r.grade);
    const ageRemark: string[] = [];
    let age = plain(r.age, 120, 'A traveller\'s age');
    if (age && unknownText(age, 'age', ageRemark)) age = '';
    let note = plain(r.note, 300, 'A traveller\'s note');
    for (const remark of ageRemark) if (!note.includes(remark)) note = `${note}${note ? ' ' : ''}${remark}`.slice(0, 300);
    record.people.push({ id: pid, role, age, note, grade: (JOURNEY_GRADES as readonly string[]).includes(personGrade) ? personGrade : '' });
  }
  for (const n of list(input.src, 60, 'src')) {
    if (typeof n !== 'number' || !Number.isInteger(n)) return bad('src is a list of source numbers of the record.');
    if (record.src.includes(n)) continue;
    if (ctx.hasSource(n)) record.src.push(n);
    else miss(`source ${n}`);
  }
  const ids = (v: unknown, what: string, has: (id: string) => boolean, into: string[]) => {
    for (const x of list(v, 60, what)) {
      // picture ids are made from file names and can be long
      if (typeof x !== 'string' || !/^[A-Za-z0-9_.-]{1,200}$/.test(x)) {
        if (opts.lenient) dropped.push(`${what} entry`);
        else bad(`${what} is a list of ids.`);
        continue;
      }
      if (into.includes(x)) continue;
      if (has(x)) into.push(x);
      else miss(`${what} ${x}`);
    }
  };
  ids(input.media, 'media', ctx.hasMedia, record.media);
  ids(input.places_to_visit, 'places_to_visit', ctx.hasVisit, record.places_to_visit);
  ids(input.stories, 'stories', ctx.hasStory, record.stories);
  // what was said about a place nobody could name stays with the evidence
  for (const remark of remarks) if (!record.evidence.includes(remark)) record.evidence = `${record.evidence}${record.evidence ? ' ' : ''}${remark}`.slice(0, 3000);
  return { record, hints, dropped };
}

/** The year a journey is placed at: when it left, else when it arrived; null when neither is dated. */
export const journeyYear = (j: Pick<Journey, 'depart' | 'arrive'>): number | null => j.depart.year ?? j.arrive.year;

// ---------------------------------------------------------------------------------------------
// what the API serves
// ---------------------------------------------------------------------------------------------

/** A place of a journey: the name as written, the modern country and region, coordinates when the place has them. */
export interface JourneyPlace {
  name: string;
  cc: string;
  rg: string;
  lat?: number;
  lon?: number;
}

/** A journey as it is held in memory (hidden ones are never loaded). */
export interface Journey {
  id: string;
  title: string;
  kind: JourneyKind;
  from: JourneyPlace | null;
  to: JourneyPlace | null;
  depart: { date: string; year: number | null };
  arrive: { date: string; year: number | null };
  means: JourneyMeans;
  vessel: string;
  route: string;
  summary: string;
  grade: string;
  evidence: string;
  event: string;
  stops: { place: JourneyPlace; date: string; year: number | null; note: string }[];
  people: { id: string; role: JourneyRole; age: string; note: string; grade: string }[];
  src: number[];
  media: string[];
  places_to_visit: string[];
  stories: string[];
  /** import: from the research. site: made on the site. */
  origin: string;
}

/** A journey in a list: enough to name it, date it and draw it. */
export interface JourneyBrief {
  id: string;
  title: string;
  kind: JourneyKind;
  from: JourneyPlace | null;
  to: JourneyPlace | null;
  /** The places in between, in order. */
  via: JourneyPlace[];
  depart: { date: string; year: number | null };
  arrive: { date: string; year: number | null };
  means: JourneyMeans;
  vessel: string;
  grade: string;
  /** The travellers' ids, in the record's order. */
  people: string[];
  event: string;
}

export const journeyBrief = (j: Journey): JourneyBrief => ({ id: j.id, title: j.title, kind: j.kind, from: j.from, to: j.to, via: j.stops.map((s) => s.place), depart: j.depart, arrive: j.arrive, means: j.means, vessel: j.vessel, grade: j.grade, people: j.people.map((p) => p.id), event: j.event });

export interface JourneyFilter {
  person?: string;
  kind?: string;
  yearFrom?: number;
  yearTo?: number;
  fromCountry?: string;
  fromRegion?: string;
  toCountry?: string;
  toRegion?: string;
}

/** `GET /api/journeys`: dated journeys in order of time, then the undated ones in the record's order. */
export function listJourneys(snap: Snapshot, f: JourneyFilter = {}): JourneyBrief[] {
  const out: Journey[] = [];
  const source = f.person !== undefined ? (snap.journeysOf.get(f.person) ?? []) : snap.journeys;
  for (const j of source) {
    if (f.kind && j.kind !== f.kind) continue;
    if (f.yearFrom !== undefined || f.yearTo !== undefined) {
      // a journey nobody has dated is not in any range of years
      const start = journeyYear(j);
      if (start === null) continue;
      const end = j.arrive.year ?? start;
      if (f.yearTo !== undefined && start > f.yearTo) continue;
      if (f.yearFrom !== undefined && end < f.yearFrom) continue;
    }
    if (f.fromCountry && j.from?.cc !== f.fromCountry) continue;
    if (f.fromRegion && j.from?.rg !== f.fromRegion) continue;
    if (f.toCountry && j.to?.cc !== f.toCountry) continue;
    if (f.toRegion && j.to?.rg !== f.toRegion) continue;
    out.push(j);
  }
  const at = new Map(snap.journeys.map((j, i) => [j.id, i]));
  out.sort((a, b) => (journeyYear(a) ?? 99999) - (journeyYear(b) ?? 99999) || (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0));
  return out.map(journeyBrief);
}

export interface JourneyDetail extends Omit<Journey, 'people' | 'event'> {
  people: { person: PersonBrief; role: JourneyRole; age: string; note: string; grade: string }[];
  /** The wider movement it was part of, when the shared timeline has it. */
  event: HistoricalEvent | null;
  /** The documents: each source the journey cites, with the files kept for it (fetched through `/api/sources/{n}/files/{fileId}`). */
  sources: (Source & { files: { id: string; role: string; page: number; name: string; type: string; bytes: number | null }[] })[];
  pictures: Media[];
  visits: VisitEntry[];
  chapters: { slug: string; title: string; kicker: string }[];
}

/** `GET /api/journeys/{id}`: one journey with everything that hangs off it. Null when it is not in the record. */
export function journeyDetail(snap: Snapshot, id: string): JourneyDetail | null {
  const j = snap.journeyById.get(id);
  if (!j) return null;
  const { people, event, ...rest } = j;
  return {
    ...rest,
    people: people.flatMap((p) => {
      const person = briefById(snap, p.id);
      return person ? [{ person, role: p.role, age: p.age, note: p.note, grade: p.grade }] : [];
    }),
    event: snap.history.find((e) => e.id === event) ?? null,
    sources: j.src.flatMap((n) => {
      const s = snap.sourceByN.get(n);
      return s ? [{ ...s, files: (snap.files.get(n) ?? []).map((f) => ({ id: f.id, role: f.role, page: f.page, name: f.name ?? '', type: f.contentType ?? '', bytes: f.bytes })) }] : [];
    }),
    pictures: j.media.flatMap((m) => snap.mediaById.get(m) ?? []),
    visits: j.places_to_visit.flatMap((v) => snap.visitById.get(v) ?? []),
    chapters: j.stories.flatMap((slug) => {
      const s = snap.storyBySlug.get(slug);
      return s ? [{ slug: s.slug, title: s.title, kicker: s.kicker ?? '' }] : [];
    }),
  };
}

/** A journey of one year, for drawing: `under-way` while it lasts, `completed` in the year it ends (a journey of one year is completed). */
export interface TimesJourney extends JourneyBrief {
  state: 'under-way' | 'completed';
}

export function journeysIn(snap: Snapshot, year: number): TimesJourney[] {
  const out: TimesJourney[] = [];
  for (const j of snap.journeys) {
    const start = journeyYear(j);
    if (start === null) continue;
    const end = Math.max(start, j.arrive.year ?? start);
    if (year < start || year > end) continue;
    out.push({ ...journeyBrief(j), state: year === end ? 'completed' : 'under-way' });
  }
  return out.sort((a, b) => (journeyYear(a) ?? 0) - (journeyYear(b) ?? 0) || (a.id < b.id ? -1 : 1));
}

/**
 * Every dated journey as a nameless arc, decade by decade, for playing through without a request
 * per frame. A journey is in the decade it left in (arrived in, when only that is dated).
 */
export interface JourneyArcs {
  v: 1;
  step: 10;
  from: number;
  to: number;
  /**
   * `[decade, fromCc, fromRg, fromLat, fromLon, toCc, toRg, toLat, toLon, journeys, people]`:
   * the modern country and region of each end (`""` when not known), its coordinates when the
   * place has them (else null: draw from the region's or the country's centre), how many journeys
   * share the row and how many travellers they carried.
   */
  rows: [number, string, string, number | null, number | null, string, string, number | null, number | null, number, number][];
  /** Journeys left out because they have no year, or neither end is placed. */
  undated: number;
  unplaced: number;
}

const arcs = new WeakMap<Snapshot, JourneyArcs>();

export function journeyArcs(snap: Snapshot): JourneyArcs {
  const had = arcs.get(snap);
  if (had) return had;
  const rows = new Map<string, JourneyArcs['rows'][number]>();
  let undated = 0;
  let unplaced = 0;
  let from = 0;
  let to = 0;
  for (const j of snap.journeys) {
    const year = journeyYear(j);
    if (year === null) {
      undated++;
      continue;
    }
    const a = j.from;
    const b = j.to;
    const placed = (p: JourneyPlace | null) => p !== null && (p.cc !== '' || p.lat !== undefined);
    if (!placed(a) || !placed(b)) {
      unplaced++;
      continue;
    }
    const decade = Math.floor(year / 10) * 10;
    const end = (p: JourneyPlace): [string, string, number | null, number | null] => [p.cc, p.rg, p.lat ?? null, p.lon ?? null];
    const row: JourneyArcs['rows'][number] = [decade, ...end(a as JourneyPlace), ...end(b as JourneyPlace), 1, j.people.length];
    const key = row.slice(0, 9).join('|');
    const same = rows.get(key);
    if (same) {
      same[9]++;
      same[10] += j.people.length;
    } else rows.set(key, row);
    if (!from || decade < from) from = decade;
    if (decade > to) to = decade;
  }
  const out: JourneyArcs = { v: 1, step: 10, from, to, rows: [...rows.values()].sort((x, y) => x[0] - y[0] || (x.slice(1, 9).join('|') < y.slice(1, 9).join('|') ? -1 : 1)), undated, unplaced };
  arcs.set(snap, out);
  return out;
}

/** What a journey may point at, given the record in memory. */
export function journeyContext(snap: Snapshot): JourneyContext {
  const events = new Set(snap.history.map((e) => e.id));
  return {
    hasPerson: (id) => snap.index.pos.has(id),
    hasMedia: (id) => snap.mediaById.has(id),
    hasVisit: (id) => snap.visitById.has(id),
    hasStory: (slug) => snap.storyBySlug.has(slug),
    hasSource: (n) => snap.sourceByN.has(n),
    hasEvent: (id) => events.has(id),
  };
}

/** The journey format, in words, for the description of a tool or a form. */
export const JOURNEY_FORMAT_HELP = [
  'journey is an object:',
  '- "title": one line, for example "The Linden family crosses to New York".',
  `- "kind": ${JOURNEY_KINDS.join(' | ')} (emigration: to another country; migration: within a country, to settle; relocation: a move of home; voyage: a sea passage; military: a movement under orders; return: going back).`,
  '- "from", "to": the places as towns or villages ("Bremerhaven, Germany"), never street addresses. At least one is needed. Either may be an object {"place", "cc", "rg"} giving the modern country (ISO two letters) and region code.',
  '- "depart", "arrive": the dates as the documents give them ("12 Apr 1923", "about 1889"). Leave out what is not known: nothing is guessed.',
  `- "means": ${JOURNEY_MEANS.join(' | ')}; "vessel": the name of the ship or train; "route": the way taken, in words.`,
  '- "stops": the ports and waypoints in order: [{"place", "date", "note"}].',
  `- "people": who travelled: [{"id": "<person id>", "role": ${JOURNEY_ROLES.join(' | ')}, "age": "as the document gives it", "note"}]. One journey can carry a whole family.`,
  '- "summary": what happened, in a few sentences; "evidence": how it is known and how sure it is; "grade": confirmed | probable | lead.',
  '- "src": source numbers of the record the journey rests on (a passenger list, a manifest, a land-entry record); "media": picture ids; "places_to_visit": ids of places to visit; "stories": chapter slugs; "event": the id of a shared-timeline event it was part of.',
  '- "id": only to propose changes to a journey that exists.',
].join('\n');

