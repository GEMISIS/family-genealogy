/**
 * Service records, places to visit and the shared timeline as rows, and back.
 *
 * The research build writes service and places to visit as two JSON files. Their entries are
 * records of their own here (`fh.service_era`, `fh.service_record` with its sources,
 * `fh.place_to_visit` with its people); what is left of each file (likeness leads and open
 * questions; the list of graves and the region table) stays a small notebook page in
 * `fh.document`. Each mapping is exact both ways, so what the API serves from the tables is what
 * the file said.
 */
import type { ServiceEntry, VisitEntry, War } from '../core/types';
import { placeWritten } from '../core/washington';
import { parseDate, placeName, sourceIdOf, yearIn } from './records';
import type { TableSpec } from './sync';
import type { Row } from './types';

export const SERVICE_RECORD_COLUMNS = [
  'id', 'person_id', 'via_person_id', 'via_name', 'name', 'years_text', 'relation_text', 'war_key', 'conflict_id', 'side_id', 'also_eras', 'era_label', 'detail', 'side', 'side_group',
  'branch', 'unit', 'rank', 'from_text', 'to_text', 'from_year', 'to_year', 'engagements', 'fate', 'files', 'grade', 'ties', 'is_unproven', 'extra', 'position', 'from_qualifier', 'to_qualifier', 'organization_id', 'ended_as', 'ended_text', 'sequence',
] as const;
export const PLACE_TO_VISIT_COLUMNS = ['id', 'title', 'institution', 'town', 'region', 'country', 'region_group', 'place_id', 'kind', 'relevance', 'what', 'catalogue', 'url', 'visit_note', 'media_id', 'near_home', 'position'] as const;
export const HISTORICAL_EVENT_COLUMNS = ['id', 'title', 'kind', 'from_year', 'to_year', 'country', 'region', 'summary', 'source_url', 'importance', 'origin'] as const;

export const SERVICE_RECORD_SPEC: TableSpec = { table: 'fh.service_record', key: ['id'], columns: SERVICE_RECORD_COLUMNS };
export const SERVICE_SOURCE_SPEC: TableSpec = { table: 'fh.service_record_source', key: ['service_record_id', 'source_id'], columns: ['service_record_id', 'source_id', 'position'] };
export const PLACE_TO_VISIT_SPEC: TableSpec = { table: 'fh.place_to_visit', key: ['id'], columns: PLACE_TO_VISIT_COLUMNS };
export const PLACE_TO_VISIT_PERSON_SPEC: TableSpec = { table: 'fh.place_to_visit_person', key: ['place_to_visit_id', 'person_id'], columns: ['place_to_visit_id', 'person_id', 'position'] };
export const HISTORICAL_EVENT_SPEC: TableSpec = { table: 'fh.historical_event', key: ['id'], columns: HISTORICAL_EVENT_COLUMNS };

const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const list = (v: unknown): unknown[] | null => (Array.isArray(v) ? v : null);
const year = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);

// ---------------------------------------------------------------------------------------------
// service
// ---------------------------------------------------------------------------------------------

/**
 * The years a service record covers, read from its dates as written ("Aug 1862", "1917–18 (…)"),
 * else the years of its war. Either may be null when nothing says.
 */
export function serviceYears(e: Pick<ServiceEntry, 'from' | 'to'>, war: Pick<War, 'from' | 'to'> | undefined): { from: number | null; to: number | null } {
  let from = yearIn(e.from);
  let to = yearIn(e.to);
  if (from !== null && to === null) {
    // "1917–18": the end is in the same text
    const m = /(\d{4})\s*[–-]\s*(\d{2,4})(?!\d)/.exec(e.from ?? '');
    if (m) {
      const end = m[2].length === 2 ? Math.floor(Number(m[1]) / 100) * 100 + Number(m[2]) : Number(m[2]);
      if (end >= Number(m[1]) && end - Number(m[1]) < 60) to = end;
    }
  }
  if (from === null && to === null) return { from: year(war?.from), to: year(war?.to) ?? year(war?.from) };
  if (from === null) from = to;
  if (to === null) to = from;
  if (from !== null && to !== null && to < from) to = from;
  return { from, to };
}

/** A name in one spelling: lower case, no punctuation, and the two world wars under one name each. */
export const warWords = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\b(?:first world war|world war i|world war one)\b/, 'world war 1')
    .replace(/\b(?:second world war|world war ii|world war two)\b/, 'world war 2');

/**
 * Whether two lists mean the same war by different names: the same name; or one name inside the
 * other ("Civil War", "American Civil War") with the same years.
 */
export function sameWarName(a: { name: string; from: number | null; to: number | null }, b: { name: string; from: number | null; to: number | null }): boolean {
  const x = warWords(a.name);
  const y = warWords(b.name);
  if (!x || !y) return false;
  if (x === y) return true;
  return a.from !== null && a.from === b.from && a.to === b.to && (x.includes(y) || y.includes(x));
}

const SUBSCRIPTION_HOSTS = /(^|\.)(ancestry\.[a-z.]+|newspapers\.com|fold3\.com|genealogybank\.com|myheritage\.[a-z.]+|findmypast\.[a-z.]+|newspaperarchive\.com)$/;
const SIGN_IN_HOSTS = /(^|\.)(familysearch\.org)$/;

/**
 * What the research already says about how a source can be reached and what was read of it.
 * `access`: by where its link points (a subscription site, a site that needs an account, anything
 * else online is free), `archive-only` for a citation with no link. `read_as`: a search-result
 * snippet is an index entry; a source taken from an earlier tree is quoted second-hand; one that
 * was opened is a printed abstract for books and compiled works, an index entry for an archive's
 * index, else a transcript. Nothing is ever assumed to have been seen as an image.
 */
export function sourceAccess(s: { url?: string; checked?: string; kind?: string }): { access: string | null; read_as: string | null } {
  let access: string | null = null;
  if (s.url) {
    let host = '';
    try {
      host = new URL(s.url).hostname.toLowerCase();
    } catch {
      host = '';
    }
    access = SUBSCRIPTION_HOSTS.test(host) ? 'subscription' : SIGN_IN_HOSTS.test(host) ? 'sign-in' : host ? 'free-online' : null;
  } else if (s.checked === 'offline-citation') access = 'archive-only';
  let read: string | null = null;
  if (s.checked === 'snippet') read = 'index-entry';
  else if (s.checked === 'earlier') read = 'quoted-second-hand';
  else if (s.checked === 'offline-citation') read = 'printed-abstract';
  else if (s.checked === 'opened') read = s.kind === 'archive-index' ? 'index-entry' : s.kind === 'book' || s.kind === 'compiled-tree' || s.kind === 'county-history' ? 'printed-abstract' : 'transcript';
  return { access, read_as: read };
}

const SERVICE_KNOWN = new Set(['id', 'war', 'label', 'also', 'detail', 'side', 'sg', 'person', 'name', 'years', 'rel', 'gen', 'unproven', 'via', 'viaName', 'branch', 'unit', 'rank', 'from', 'to', 'engagements', 'fate', 'files', 'grade', 'ties', 'src']);

export interface ServiceRecordRow extends Row {
  id: string;
  person_id: string | null;
  via_person_id: string | null;
  /** The war as the research's own list names it. */
  war_key: string;
  conflict_id: string | null;
  side_id: string | null;
  from_year: number | null;
  to_year: number | null;
  position: number;
}

/** One entry of the research's service file as a row, and the numbers of the sources it cites. */
export function serviceRows(e: ServiceEntry, position: number, war: War | undefined): { record: ServiceRecordRow; sources: number[] } {
  const years = serviceYears(e, war);
  const hasProfile = typeof e.person === 'string';
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(e)) if (!SERVICE_KNOWN.has(k)) extra[k] = v;
  // a relative without a profile keeps the generation the research gave them
  if (!hasProfile && typeof e.gen === 'number') extra.gen = e.gen;
  const sources: number[] = [];
  for (const n of Array.isArray(e.src) ? e.src : []) if (typeof n === 'number' && Number.isInteger(n) && !sources.includes(n)) sources.push(n);
  return {
    record: {
      id: e.id,
      person_id: hasProfile ? e.person : null,
      via_person_id: text(e.via),
      via_name: text(e.viaName),
      name: typeof e.name === 'string' ? e.name : '',
      years_text: hasProfile ? null : text(e.years),
      relation_text: hasProfile ? null : text(e.rel),
      war_key: e.war,
      conflict_id: null,
      side_id: null,
      from_qualifier: parseDate(e.from).qualifier,
      to_qualifier: parseDate(e.to).qualifier,
      organization_id: null,
      ended_as: null,
      ended_text: null,
      sequence: null,
      also_eras: list(e.also),
      era_label: text(e.label),
      detail: text(e.detail),
      side: text(e.side),
      side_group: text(e.sg),
      branch: text(e.branch),
      unit: text(e.unit),
      rank: text(e.rank),
      from_text: text(e.from),
      to_text: text(e.to),
      from_year: years.from,
      to_year: years.to,
      engagements: list(e.engagements),
      fate: text(e.fate),
      files: list(e.files),
      grade: typeof e.grade === 'string' ? e.grade : 'lead',
      ties: text(e.ties),
      is_unproven: Boolean(e.unproven),
      extra: Object.keys(extra).length ? extra : null,
      position,
    },
    sources,
  };
}

/**
 * The entry a row stands for. For someone with a profile, `name`, `years`, `rel` and `gen` are
 * placeholders: whoever serves the list fills them from the person as the record has them now.
 */
export function serviceEntryOf(r: Row, sources: number[]): ServiceEntry {
  const e: Record<string, unknown> = { id: r.id, war: r.war_key };
  const set = (key: string, v: unknown) => {
    if (v !== null && v !== undefined) e[key] = v;
  };
  set('label', r.era_label);
  set('also', r.also_eras);
  set('detail', r.detail);
  set('side', r.side);
  set('sg', r.side_group);
  e.person = r.person_id ?? null;
  e.name = r.name;
  if (r.person_id === null) {
    set('years', r.years_text);
    set('rel', r.relation_text);
  } else {
    e.years = '';
    e.rel = '';
  }
  if (r.is_unproven) e.unproven = 1;
  set('via', r.via_person_id);
  set('viaName', r.via_name);
  set('branch', r.branch);
  set('unit', r.unit);
  set('rank', r.rank);
  set('from', r.from_text);
  set('to', r.to_text);
  set('engagements', r.engagements);
  set('fate', r.fate);
  set('files', r.files);
  e.grade = r.grade;
  set('ties', r.ties);
  e.src = sources;
  if (r.extra && typeof r.extra === 'object') Object.assign(e, r.extra);
  return e as unknown as ServiceEntry;
}

export const serviceSourceRows = (recordId: string, numbers: readonly number[]) => numbers.map((n, i) => ({ service_record_id: recordId, source_id: sourceIdOf(n), position: i }));

// ---------------------------------------------------------------------------------------------
// places to visit
// ---------------------------------------------------------------------------------------------

/** The place names a place to visit may share with the rest of the record, most specific first. */
export function visitPlaceNames(e: Pick<VisitEntry, 'town' | 'region' | 'country'>): string[] {
  const parts = [e.town, e.region, e.country].map((s) => (typeof s === 'string' ? placeName(s) : '')).filter((s) => s !== '');
  if (!e.town || !parts.length) return [];
  const out = [parts.join(', ')];
  if (parts.length > 2) out.push(parts.slice(0, 2).join(', '));
  return out;
}

/** `US-PA` → country US, region PA; `BM` → country BM; anything else says nothing. */
export function regionGroupParts(rg: unknown): { country: string | null; region: string | null } {
  const m = typeof rg === 'string' ? /^([A-Z]{2})(?:-([A-Za-z0-9]{1,8}))?$/.exec(rg) : null;
  return m ? { country: m[1], region: m[2] ?? null } : { country: null, region: null };
}

export function visitRows(e: VisitEntry, position: number, placeId: string | null): { place: Row; people: string[] } {
  const people: string[] = [];
  for (const p of Array.isArray(e.people) ? e.people : []) if (p && typeof p.id === 'string' && !people.includes(p.id)) people.push(p.id);
  const place = (v: unknown): string | null => { const t = text(v); return t === null ? null : placeWritten(t); };
  return {
    place: {
      id: e.id,
      title: e.title,
      institution: text(e.institution),
      town: place(e.town),
      region: place(e.region),
      country: text(e.country),
      region_group: text(e.rg),
      place_id: placeId,
      kind: text(e.kind),
      relevance: text(e.relevance),
      what: text(e.what),
      catalogue: text(e.catalogue),
      url: text(e.url),
      visit_note: text(e.visit_note),
      media_id: text(e.media),
      near_home: Boolean(e.near_home),
      position,
    },
    people,
  };
}

/** The entry a row stands for; the people are named by whoever serves the list. */
export function visitEntryOf(r: Row, people: string[]): VisitEntry {
  const e: Record<string, unknown> = { id: r.id, title: r.title };
  const set = (key: string, v: unknown) => {
    if (v !== null && v !== undefined) e[key] = v;
  };
  set('institution', r.institution);
  set('town', r.town);
  set('region', r.region);
  set('country', r.country);
  set('rg', r.region_group);
  set('kind', r.kind);
  set('relevance', r.relevance);
  e.people = people.map((id) => ({ id, name: '', years: '', rel: '' }));
  set('what', r.what);
  set('catalogue', r.catalogue);
  set('url', r.url);
  set('visit_note', r.visit_note);
  set('media', r.media_id);
  if (r.near_home) e.near_home = 1;
  return e as unknown as VisitEntry;
}


// ---------------------------------------------------------------------------------------------
// the shared timeline
// ---------------------------------------------------------------------------------------------

/** The seven kinds the timeline was planned with, and three the seed file's writer added (politics, religion, economy). An unknown kind is read as `other`. */
export const HISTORY_KINDS = ['war', 'migration', 'settlement', 'epidemic', 'law', 'disaster', 'politics', 'religion', 'economy', 'other'] as const;

export interface HistoricalEvent {
  id: string;
  title: string;
  kind: (typeof HISTORY_KINDS)[number];
  from: number;
  /** The last year; equal to `from` for something that happened in one year. */
  to: number;
  /** Modern country (ISO alpha-2); null for world-wide. */
  country: string | null;
  /** Region code within the country; null for the whole country (or the world). */
  region: string | null;
  summary: string;
  url: string;
  importance: 1 | 2 | 3;
}

export interface HistoricalEventRow extends Row {
  id: string;
  title: string;
  kind: string;
  from_year: number;
  to_year: number | null;
  country: string | null;
  region: string | null;
  summary: string | null;
  source_url: string | null;
  importance: number;
  origin: string;
}

/**
 * One entry of the seed file as a row, or the reason it cannot be one. The file uses the column
 * names (`from_year`, `source_url`); `from`, `to` and `url` are accepted as well. A region may be
 * written with its country in front (`US-PA`).
 */
export function historyRow(raw: unknown): HistoricalEventRow | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'not an object';
  const e = raw as Record<string, unknown>;
  if (typeof e.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,79}$/.test(e.id)) return 'id must be lower-case letters, digits and hyphens';
  if (typeof e.title !== 'string' || !e.title.trim() || e.title.length > 200) return `${e.id}: a title of at most 200 characters is needed`;
  const from = year(e.from_year ?? e.from);
  if (from === null || from < 1 || from > 2100) return `${e.id}: from_year must be a year`;
  const toRaw = e.to_year ?? e.to;
  const to = toRaw === undefined || toRaw === null ? null : year(toRaw);
  if (toRaw !== undefined && toRaw !== null && (to === null || to < from || to > 2100)) return `${e.id}: to_year must be a year, not before from_year`;
  let country: string | null = null;
  let region: string | null = null;
  if (e.country !== undefined && e.country !== null && e.country !== '') {
    if (typeof e.country !== 'string' || !/^[A-Z]{2}$/.test(e.country)) return `${e.id}: country is a two-letter code in capitals`;
    country = e.country;
  }
  if (e.region !== undefined && e.region !== null && e.region !== '') {
    if (typeof e.region !== 'string' || !/^[A-Za-z0-9-]{1,12}$/.test(e.region)) return `${e.id}: region is a short region code`;
    const m = /^([A-Z]{2})-(.+)$/.exec(e.region);
    if (m && (country === null || country === m[1])) {
      country = m[1];
      region = m[2];
    } else region = e.region;
    if (country === null) return `${e.id}: a region needs its country`;
  }
  const kind = typeof e.kind === 'string' && (HISTORY_KINDS as readonly string[]).includes(e.kind) ? e.kind : 'other';
  const importance = typeof e.importance === 'number' && Number.isInteger(e.importance) ? Math.min(3, Math.max(1, e.importance)) : 2;
  const url = e.source_url ?? e.url;
  if (url !== undefined && url !== null && url !== '' && (typeof url !== 'string' || !/^https?:\/\/\S{3,1990}$/.test(url))) return `${e.id}: source_url must be an http(s) address`;
  return {
    id: e.id,
    title: e.title.trim(),
    kind,
    from_year: from,
    to_year: to,
    country,
    region,
    summary: typeof e.summary === 'string' && e.summary.trim() ? e.summary.trim().slice(0, 1200) : null,
    source_url: typeof url === 'string' && url ? url : null,
    importance,
    origin: 'seed',
  };
}

export function historyOf(r: HistoricalEventRow): HistoricalEvent {
  return {
    id: r.id,
    title: r.title,
    kind: r.kind as HistoricalEvent['kind'],
    from: Number(r.from_year),
    to: r.to_year === null ? Number(r.from_year) : Number(r.to_year),
    country: r.country,
    region: r.region,
    summary: r.summary ?? '',
    url: r.source_url ?? '',
    importance: (Number(r.importance) || 2) as 1 | 2 | 3,
  };
}
