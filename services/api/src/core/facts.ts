/**
 * Reading the structured records: a person's work, service (with the battles) and milestones for
 * the life view; names, conflicting evidence and other ties for a profile; conflicts with their
 * sides and battles; and the people a family enslaved, searchable by name.
 *
 * Everything is read on demand, a few small queries at a time. Nothing about a hidden person, a
 * hidden record or a hidden source leaves: people are named only when the record in memory has
 * them, and hidden rows are left out by the queries themselves.
 *
 * Visibility: every row that carries a `visibility` mark goes through `visible`. Today every mark
 * means "the family" and everyone signed in is the family, so it lets everything through; when
 * limits are wanted they are switched on there, without a change to the tables.
 */
import { fold } from '../core/tree';
import { FACTS, factColumns, factOut } from '../db/facts';
import { alternateField, hides } from '../db/hidden';
import { selectIn } from '../db/sync';
import type { Queryable, Row } from '../db/types';
import type { PersonBrief, Snapshot } from './snapshot';
import { briefById } from './snapshot';
import { searchedAs } from './washington';

export const VISIBILITIES = ['family'] as const;

/** Whether a row marked `visibility` may be shown to this viewer. The one place the mark is read. */
export function visible(visibility: unknown, viewer?: { sub: string; isAdmin: boolean }): boolean {
  // The only mark in use is 'family' (null reads as it): everyone signed in. Nothing is hidden by a
  // mark yet; when limits come, this is where the mark and the viewer are weighed.
  void visibility;
  void viewer;
  return true;
}

const n = (sourceId: unknown): number => Number(String(sourceId).slice(1));
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

async function named(q: Queryable, table: 'organization' | 'place' | 'conflict' | 'conflict_side', ids: unknown[]): Promise<Map<string, Row>> {
  const want = [...new Set(ids.filter((x): x is string => typeof x === 'string'))];
  if (!want.length) return new Map();
  const cols = table === 'place' ? 'id, name, country, region, latitude, longitude' : table === 'conflict_side' ? 'id, name, conflict_id' : table === 'conflict' ? 'id, name, kind, from_year, to_year' : 'id, name, kind';
  return new Map((await selectIn<Row>(q, `SELECT ${cols} FROM fh.${table}`, 'id', want)).map((r) => [String(r.id), r]));
}

async function visibleSources(q: Queryable, ids: unknown[]): Promise<Set<string>> {
  const want = [...new Set(ids.filter((x): x is string => typeof x === 'string'))];
  return want.length ? new Set((await selectIn<Row>(q, 'SELECT id FROM fh.source', 'id', want, 'AND hidden_at IS NULL')).map((r) => String(r.id))) : new Set();
}

export interface PlaceOut {
  id: string;
  name: string;
  country: string | null;
  region: string | null;
  latitude: number | null;
  longitude: number | null;
}
const placeOut = (r: Row | undefined): PlaceOut | null => (r ? { id: String(r.id), name: String(r.name), country: (r.country as string | null) ?? null, region: (r.region as string | null) ?? null, latitude: num(r.latitude), longitude: num(r.longitude) } : null);

export interface DateOut {
  text: string;
  year: number | null;
  qualifier: string | null;
  yearTo?: number;
}
const dateOut = (written: unknown, year: unknown, qualifier?: unknown, yearTo?: unknown): DateOut => ({ text: text(written), year: num(year), qualifier: typeof qualifier === 'string' ? qualifier : null, ...(num(yearTo) !== null ? { yearTo: num(yearTo) as number } : {}) });

export interface OccupationOut {
  id: string;
  title: string;
  sector: string;
  organization: { id: string; name: string; kind: string } | null;
  place: PlaceOut | null;
  placeText: string;
  from: DateOut;
  to: DateOut;
  note: string;
  grade: string;
  sources: number[];
}

export interface ServiceOut {
  id: string;
  conflict: { id: string; name: string; kind: string; from: number | null; to: number | null } | null;
  side: { id: string; name: string } | null;
  organization: { id: string; name: string; kind: string } | null;
  unit: string;
  rank: string;
  from: DateOut;
  to: DateOut;
  /** How it ended, where the record plainly says, and in the record's own words. */
  endedAs: string | null;
  ended: string;
  /** His place among his own records (1 first); two records in one war on different sides are a man who changed sides. */
  sequence: number | null;
  fate: string;
  grade: string;
  sources: number[];
  battles: { id: string; name: string; kind: string; date: DateOut; place: PlaceOut | null; placeText: string; verified: boolean; presence: string; outcome: string; note: string; grade: string }[];
}

export interface MilestoneOut {
  id: string;
  kind: string;
  title: string;
  date: DateOut;
  end: DateOut;
  place: PlaceOut | null;
  placeText: string;
  text: string;
  organization: { id: string; name: string; kind: string } | null;
  outcome: string;
  detail: unknown;
  grade: string;
  sources: number[];
}

/** A date as written, as a number to sort by within its year: 0 when it gives no month. */
function withinYear(written: unknown): number {
  if (typeof written !== 'string') return 0;
  const m = /(?:(\d{1,2})\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?/i.exec(written);
  if (!m) return 0;
  return ('janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[2].toLowerCase()) / 3 + 1) * 100 + (m[1] ? Number(m[1]) : 0);
}
const byDate = (a: { year: unknown; text: unknown; position?: unknown }, b: { year: unknown; text: unknown; position?: unknown }): number => (num(a.year) ?? 99999) - (num(b.year) ?? 99999) || withinYear(a.text) - withinYear(b.text) || Number(a.position ?? 0) - Number(b.position ?? 0);

const orgOut = (r: Row | undefined) => (r ? { id: String(r.id), name: String(r.name), kind: String(r.kind) } : null);

/** One person's work, in order of time (undated last, in the record's order). */
export async function occupationsOf(q: Queryable, personId: string, viewer?: { sub: string; isAdmin: boolean }): Promise<OccupationOut[]> {
  const rows = (await q.query<Row>(`SELECT ${factColumns(FACTS.occupation).join(', ')}, visibility, position FROM fh.occupation WHERE person_id = $1 AND hidden_at IS NULL ORDER BY position`, [personId])).filter((r) => visible(r.visibility, viewer));
  if (!rows.length) return [];
  const cites = await q.query<Row>('SELECT c.occupation_id, c.source_id FROM fh.citation c JOIN fh.occupation o ON o.id = c.occupation_id JOIN fh.source s ON s.id = c.source_id WHERE o.person_id = $1 AND s.hidden_at IS NULL ORDER BY c.position', [personId]);
  const orgs = await named(q, 'organization', rows.map((r) => r.organization_id));
  const places = await named(q, 'place', rows.map((r) => r.place_id));
  return rows
    .map((r) => ({
      id: String(r.id),
      title: text(r.title),
      sector: text(r.sector),
      organization: orgOut(orgs.get(String(r.organization_id))),
      place: placeOut(places.get(String(r.place_id))),
      placeText: text(r.place_text),
      from: dateOut(r.from_text, r.from_year, r.from_qualifier, r.from_year_to),
      to: dateOut(r.to_text, r.to_year, r.to_qualifier, r.to_year_to),
      note: text(r.note),
      grade: text(r.grade),
      sources: cites.filter((c) => c.occupation_id === r.id).map((c) => n(c.source_id)),
    }))
    .sort((a, b) => (a.from.year ?? a.to.year ?? 99999) - (b.from.year ?? b.to.year ?? 99999));
}

/** Service records by a condition on `r` (the service record), with their battles. */
async function serviceWhere(q: Queryable, where: string, params: unknown[]): Promise<(ServiceOut & { person: string | null; via: string | null; name: string })[]> {
  const rows = await q.query<Row>(`SELECT r.id, r.person_id, r.via_person_id, r.name, r.conflict_id, r.side_id, r.organization_id, r.unit, r.rank, r.from_text, r.from_year, r.from_qualifier, r.to_text, r.to_year, r.to_qualifier, r.ended_as, r.ended_text, r.sequence, r.fate, r.grade, r.position FROM fh.service_record r WHERE r.hidden_at IS NULL AND ${where} ORDER BY r.sequence NULLS LAST, r.from_year NULLS LAST, r.position, r.id`, params);
  if (!rows.length) return [];
  const ids = rows.map((r) => String(r.id));
  const cites = await selectIn<Row>(q, 'SELECT x.service_record_id, x.source_id, x.position FROM fh.service_record_source x', 'x.service_record_id', ids, 'ORDER BY x.position');
  const shown = await visibleSources(q, cites.map((c) => c.source_id));
  const links = await selectIn<Row>(q, 'SELECT sb.service_record_id, sb.presence, sb.outcome, sb.note, sb.grade, sb.position, b.id, b.name, b.kind, b.place_id, b.place_text, b.from_date_text, b.from_year, b.from_qualifier, b.is_verified FROM fh.service_battle sb JOIN fh.battle b ON b.id = sb.battle_id', 'sb.service_record_id', ids);
  const conflicts = await named(q, 'conflict', rows.map((r) => r.conflict_id));
  const sides = await named(q, 'conflict_side', rows.map((r) => r.side_id));
  const orgs = await named(q, 'organization', rows.map((r) => r.organization_id));
  const places = await named(q, 'place', links.map((l) => l.place_id));
  return rows.map((r) => {
    const c = conflicts.get(String(r.conflict_id));
    const s = sides.get(String(r.side_id));
    return {
      id: String(r.id),
      person: (r.person_id as string | null) ?? null,
      via: (r.via_person_id as string | null) ?? null,
      name: text(r.name),
      conflict: c ? { id: String(c.id), name: String(c.name), kind: String(c.kind), from: num(c.from_year), to: num(c.to_year) } : null,
      side: s ? { id: String(s.id), name: String(s.name) } : null,
      organization: orgOut(orgs.get(String(r.organization_id))),
      unit: text(r.unit),
      rank: text(r.rank),
      from: dateOut(r.from_text, r.from_year, r.from_qualifier),
      to: dateOut(r.to_text, r.to_year, r.to_qualifier),
      endedAs: (r.ended_as as string | null) ?? null,
      ended: text(r.ended_text),
      sequence: num(r.sequence),
      fate: text(r.fate),
      grade: text(r.grade),
      sources: cites.filter((x) => x.service_record_id === r.id && shown.has(String(x.source_id))).sort((a, b) => Number(a.position) - Number(b.position)).map((x) => n(x.source_id)),
      battles: links
        .filter((l) => l.service_record_id === r.id)
        .sort((a, b) => byDate({ year: a.from_year, text: a.from_date_text, position: a.position }, { year: b.from_year, text: b.from_date_text, position: b.position }))
        .map((l) => ({ id: String(l.id), name: String(l.name), kind: String(l.kind), date: dateOut(l.from_date_text, l.from_year, l.from_qualifier), place: placeOut(places.get(String(l.place_id))), placeText: text(l.place_text), verified: l.is_verified === true, presence: String(l.presence), outcome: String(l.outcome), note: text(l.note), grade: text(l.grade) })),
    };
  });
}

export const serviceOf = (q: Queryable, personId: string) => serviceWhere(q, 'r.person_id = $1', [personId]);

/** The names of one person, once each: the record's own "also known as" is left out where the same name stands beside it with a source or a kind of its own. */
export const onceEach = <T extends Row>(rows: readonly T[]): T[] => {
  const words = (r: Row) => String(r.full_text).trim().toLowerCase();
  const own = new Set(rows.filter((r) => r.origin !== 'record').map(words));
  return rows.filter((r) => r.origin !== 'record' || !own.has(words(r)));
};

/** The other names a person goes by, each with its kind and source: the record's own "also known as" and those recorded beside it. */
export async function namesOf(q: Queryable, snap: Snapshot, personId: string): Promise<{ id: string; kind: string; given: string; surname: string; full: string; fromYear: number | null; src: number[]; origin: string }[]> {
  if (!snap.index.pos.has(personId) || hides(snap.hidden, personId, 'aka')) return [];
  const rows = await q.query<Row>('SELECT id, kind, given, surname, full_text, from_year, source_id, other_source_ids, origin, position FROM fh.person_name WHERE person_id = $1 ORDER BY position, id', [personId]);
  const shown = await visibleSources(q, rows.flatMap((r) => [r.source_id, ...(Array.isArray(r.other_source_ids) ? r.other_source_ids : [])]));
  const order = (r: Row) => (r.kind === 'birth' ? 0 : r.origin === 'record' ? 1 : 2);
  return onceEach(rows)
    .sort((a, b) => order(a) - order(b))
    .map((r) => ({ id: String(r.id), kind: String(r.kind), given: text(r.given), surname: text(r.surname), full: String(r.full_text), fromYear: num(r.from_year), src: [r.source_id, ...(Array.isArray(r.other_source_ids) ? r.other_source_ids : [])].filter((s) => shown.has(String(s))).map(n), origin: String(r.origin) }));
}

/** The rival values on record for a person's facts: the preferred value stays on the record, these stand beside it. Both say what the field says, and are hidden with it. */
export async function alternatesOf(q: Queryable, snap: Snapshot, id: string): Promise<{ id: string; field: string; value: string; preferred: string; note: string; grade: string; src: number[] }[]> {
  const rows = (await q.query<Row>("SELECT id, field, value_text, preferred_text, source_id, other_source_ids, note, grade FROM fh.alternate_fact WHERE subject_table = 'person' AND subject_id = $1 ORDER BY field, position, id", [id])).filter((r) => !hides(snap.hidden, id, alternateField(r.field)));
  const shown = await visibleSources(q, rows.flatMap((r) => [r.source_id, ...(Array.isArray(r.other_source_ids) ? r.other_source_ids : [])]));
  return rows.map((r) => ({ id: String(r.id), field: String(r.field), value: String(r.value_text), preferred: text(r.preferred_text), note: text(r.note), grade: text(r.grade), src: [r.source_id, ...(Array.isArray(r.other_source_ids) ? r.other_source_ids : [])].filter((s) => shown.has(String(s))).map(n) }));
}

/** Other ties: what someone was to this person, and what this person was to others. */
export async function associationsOf(q: Queryable, snap: Snapshot, personId: string): Promise<{ id: string; kind: string; direction: 'of' | 'to'; other: PersonBrief | null; otherName: string; date: DateOut; note: string; src: number[] }[]> {
  const rows = await q.query<Row>('SELECT id, person_a_id, person_b_id, other_name_text, kind, date_text, year, date_qualifier, source_id, other_source_ids, note FROM fh.association WHERE person_a_id = $1 OR person_b_id = $1 ORDER BY year NULLS LAST, position, id', [personId]);
  const shown = await visibleSources(q, rows.flatMap((r) => [r.source_id, ...(Array.isArray(r.other_source_ids) ? r.other_source_ids : [])]));
  return rows.flatMap((r) => {
    const mine = r.person_a_id === personId;
    const otherId = mine ? r.person_b_id : r.person_a_id;
    const other = typeof otherId === 'string' ? briefById(snap, otherId) : null;
    // the other party is hidden: the tie is not shown from this side
    if (typeof otherId === 'string' && !other) return [];
    // `of`: the other was this person's guardian, witness… `to`: this person was the other's
    return [{ id: String(r.id), kind: String(r.kind), direction: mine ? ('of' as const) : ('to' as const), other, otherName: mine ? text(r.other_name_text) : '', date: dateOut(r.date_text, r.year, r.date_qualifier), note: text(r.note), src: [r.source_id, ...(Array.isArray(r.other_source_ids) ? r.other_source_ids : [])].filter((s) => shown.has(String(s))).map(n) }];
  });
}

/**
 * How many names, rival values, ties and records of the enslaved rest on a source: of each, what the pages show of
 * them and nothing more, by the rules of the lists above (`namesOf`, `alternatesOf`, `associationsOf`, `enslavedSearch`).
 */
export async function restingOn(q: Queryable, snap: Snapshot, sourceId: string): Promise<{ names: number; alternates: number; associations: number; enslaved: number }> {
  const rows = (columns: string, table: string) => q.query<Row>(`SELECT ${columns} FROM fh.${table} WHERE source_id = $1`, [sourceId]);
  const there = (id: unknown): boolean => typeof id === 'string' && snap.index.pos.has(id);
  const [names, alternates, ties, enslaved] = await Promise.all([rows('person_id', 'person_name'), rows('subject_table, subject_id, field', 'alternate_fact'), rows('person_a_id, person_b_id', 'association'), rows('hidden_at', 'enslaved_record')]);
  return {
    names: names.filter((r) => there(r.person_id) && !hides(snap.hidden, r.person_id, 'aka')).length,
    alternates: alternates.filter((r) => r.subject_table === 'person' && there(r.subject_id) && !hides(snap.hidden, r.subject_id, alternateField(r.field))).length,
    associations: ties.filter((r) => there(r.person_a_id) && (r.person_b_id === null || there(r.person_b_id))).length,
    enslaved: enslaved.filter((r) => r.hidden_at === null).length,
  };
}

/** Organisations by id, for the milestones of a life. */
export const organizationsById = (q: Queryable, ids: unknown[]) => named(q, 'organization', ids);

// ---------------------------------------------------------------------------------------------
// conflicts, sides and battles
// ---------------------------------------------------------------------------------------------

export interface ConflictBrief {
  id: string;
  name: string;
  kind: string;
  from: number | null;
  to: number | null;
  summary: string;
  url: string;
  /** The same war on the shared timeline, when it is there. */
  event: string;
  /** seed: the generic list. import, site: the family's own. */
  origin: string;
  sides: { id: string; name: string; served: number }[];
  /** Family members with a service record in it, and how many records and battles there are. */
  people: number;
  records: number;
  battles: number;
}

const knownPerson = (snap: Snapshot, id: unknown): id is string => typeof id === 'string' && snap.index.pos.has(id);

/** `GET /api/conflicts`: every conflict, earliest first, with its sides and how many of the family served. */
export async function conflictList(q: Queryable, snap: Snapshot): Promise<ConflictBrief[]> {
  const conflicts = await q.query<Row>('SELECT id, name, kind, from_year, to_year, summary, source_url, historical_event_id, origin, position FROM fh.conflict ORDER BY from_year NULLS LAST, position, id');
  const sides = await q.query<Row>('SELECT id, conflict_id, name, position FROM fh.conflict_side ORDER BY position, id');
  const records = (await q.query<Row>('SELECT id, conflict_id, side_id, person_id, via_person_id, name FROM fh.service_record WHERE hidden_at IS NULL AND conflict_id IS NOT NULL')).filter((r) => (r.person_id === null ? knownPerson(snap, r.via_person_id) : knownPerson(snap, r.person_id)));
  const battles = await q.query<Row>('SELECT conflict_id, count(*) AS n FROM fh.battle GROUP BY conflict_id');
  const battleCount = new Map(battles.map((b) => [String(b.conflict_id), Number(b.n)]));
  return conflicts.map((c) => {
    const mine = records.filter((r) => r.conflict_id === c.id);
    return {
      id: String(c.id),
      name: String(c.name),
      kind: String(c.kind),
      from: num(c.from_year),
      to: num(c.to_year),
      summary: text(c.summary),
      url: text(c.source_url),
      event: text(c.historical_event_id),
      origin: String(c.origin),
      sides: sides.filter((s) => s.conflict_id === c.id).map((s) => ({ id: String(s.id), name: String(s.name), served: new Set(mine.filter((r) => r.side_id === s.id).map((r) => r.person_id ?? `name:${String(r.name)}`)).size })),
      people: new Set(mine.map((r) => r.person_id ?? `name:${String(r.name)}`)).size,
      records: mine.length,
      battles: battleCount.get(String(c.id)) ?? 0,
    };
  });
}

/** `GET /api/conflicts/{id}`: its sides, its battles, and who served on which side. Null when there is none. */
export async function conflictDetail(q: Queryable, snap: Snapshot, id: string) {
  const brief = (await conflictList(q, snap)).find((c) => c.id === id);
  if (!brief) return null;
  const battles = await q.query<Row>('SELECT b.id, b.name, b.kind, b.place_id, b.place_text, b.from_date_text, b.from_year, b.from_qualifier, b.to_date_text, b.to_year, b.summary, b.source_url, b.is_verified, b.origin FROM fh.battle b WHERE b.conflict_id = $1 ORDER BY b.from_year NULLS LAST, b.position, b.id', [id]);
  battles.sort((a, b) => byDate({ year: a.from_year, text: a.from_date_text }, { year: b.from_year, text: b.from_date_text }));
  const places = await named(q, 'place', battles.map((b) => b.place_id));
  const served = (await serviceWhere(q, 'r.conflict_id = $1', [id])).filter((r) => (r.person === null ? knownPerson(snap, r.via) : knownPerson(snap, r.person)));
  const present = new Map<string, Set<string>>();
  for (const r of served) for (const b of r.battles) if (b.presence !== 'absent') (present.get(b.id) ?? present.set(b.id, new Set()).get(b.id))?.add(r.person ?? `name:${r.name}`);
  return {
    ...brief,
    battles: battles.map((b) => ({ id: String(b.id), name: String(b.name), kind: String(b.kind), date: dateOut(b.from_date_text, b.from_year, b.from_qualifier), to: dateOut(b.to_date_text, b.to_year), place: placeOut(places.get(String(b.place_id))), placeText: text(b.place_text), summary: text(b.summary), url: text(b.source_url), verified: b.is_verified === true, origin: String(b.origin), family: present.get(String(b.id))?.size ?? 0 })),
    // who served, side by side, each man's records in their order
    served: served.map((r) => ({ ...r, person: r.person ? briefById(snap, r.person) : null, via: r.via ? briefById(snap, r.via) : null })),
  };
}

/** `GET /api/battles/{id}`: the battle, its conflict, and the family members who were (or may have been) there. */
export async function battleDetail(q: Queryable, snap: Snapshot, id: string) {
  const b = (await q.query<Row>('SELECT id, conflict_id, name, kind, place_id, place_text, from_date_text, from_year, from_qualifier, to_date_text, to_year, summary, source_url, is_verified, origin FROM fh.battle WHERE id = $1', [id]))[0];
  if (!b) return null;
  const place = (await named(q, 'place', [b.place_id])).get(String(b.place_id));
  const conflict = (await named(q, 'conflict', [b.conflict_id])).get(String(b.conflict_id));
  const there = (await serviceWhere(q, 'r.id IN (SELECT service_record_id FROM fh.service_battle WHERE battle_id = $1)', [id])).filter((r) => (r.person === null ? knownPerson(snap, r.via) : knownPerson(snap, r.person)));
  return {
    id: String(b.id),
    name: String(b.name),
    kind: String(b.kind),
    date: dateOut(b.from_date_text, b.from_year, b.from_qualifier),
    to: dateOut(b.to_date_text, b.to_year),
    place: placeOut(place),
    placeText: text(b.place_text),
    summary: text(b.summary),
    url: text(b.source_url),
    verified: b.is_verified === true,
    origin: String(b.origin),
    conflict: conflict ? { id: String(conflict.id), name: String(conflict.name), kind: String(conflict.kind), from: num(conflict.from_year), to: num(conflict.to_year) } : null,
    people: there.map((r) => {
      const at = r.battles.find((x) => x.id === id);
      return { person: r.person ? briefById(snap, r.person) : null, via: r.via ? briefById(snap, r.via) : null, name: r.name, service: r.id, side: r.side, unit: r.unit, rank: r.rank, presence: at?.presence ?? 'unknown', outcome: at?.outcome ?? 'none-recorded', note: at?.note ?? '', grade: at?.grade ?? '' };
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// the people a family enslaved
// ---------------------------------------------------------------------------------------------

export interface EnslavedOut {
  id: string;
  /** The name as the record writes it; '' when it names nobody and only describes. */
  name: string;
  description: string;
  sex: string;
  age: string;
  estBirthYear: number | null;
  heldBy: PersonBrief | null;
  /** Which document, in words, and its date. */
  record: string;
  date: DateOut;
  place: PlaceOut | null;
  placeText: string;
  valuation: string;
  /** What the record says happened, where it plainly fits a category, and in its own words. */
  disposition: string | null;
  dispositionText: string;
  receivedBy: PersonBrief | null;
  receivedByName: string;
  note: string;
  /** The same individual as a person in the tree, when they are one. */
  linkedPerson: PersonBrief | null;
  src: number[];
}

const ENSLAVED_COLUMNS = `${factColumns(FACTS.enslaved).join(', ')}, position`;

async function enslavedOut(q: Queryable, snap: Snapshot, rows: Row[]): Promise<EnslavedOut[]> {
  const places = await named(q, 'place', rows.map((r) => r.place_id));
  const sources = (r: Row): unknown[] => [r.source_id, ...(Array.isArray(r.other_source_ids) ? r.other_source_ids : [])];
  const shown = await visibleSources(q, rows.flatMap(sources));
  const brief = (id: unknown) => (typeof id === 'string' ? briefById(snap, id) : null);
  return rows.map((r) => ({
    id: String(r.id),
    name: text(r.name_as_written),
    description: text(r.description),
    sex: text(r.sex),
    age: text(r.age_text),
    estBirthYear: num(r.est_birth_year),
    heldBy: brief(r.held_by_person_id),
    record: text(r.record_text),
    date: dateOut(r.record_date_text, r.record_year, r.record_qualifier),
    place: placeOut(places.get(String(r.place_id))),
    placeText: text(r.place_text),
    valuation: text(r.valuation_text),
    disposition: (r.disposition as string | null) ?? null,
    dispositionText: text(r.disposition_text),
    receivedBy: brief(r.received_by_person_id),
    receivedByName: text(r.received_by_name),
    note: text(r.note),
    linkedPerson: brief(r.linked_person_id),
    src: sources(r).filter((s) => shown.has(String(s))).map(n),
  }));
}

export interface EnslavedQuery {
  q?: string;
  place?: string;
  holder?: string;
  /** Anyone the record ties to that person: who held them, who received them, or the individual themselves. */
  person?: string;
  limit?: number;
  offset?: number;
}

/**
 * `GET /api/enslaved`: the records, searched by the name as written (and the description), by
 * place and by who held them. Every word of `q` must be found; accents and case are ignored.
 */
export async function enslavedSearch(q: Queryable, snap: Snapshot, query: EnslavedQuery): Promise<{ total: number; records: EnslavedOut[] }> {
  const rows = await q.query<Row>(`SELECT ${ENSLAVED_COLUMNS} FROM fh.enslaved_record WHERE hidden_at IS NULL ORDER BY record_year NULLS LAST, position, id`);
  const words = fold(query.q ?? '').split(/[^a-z0-9]+/).filter(Boolean);
  const placeWords = fold(searchedAs(query.place ?? '')).split(/[^a-z0-9]+/).filter(Boolean);
  const found = rows.filter((r) => {
    if (query.holder && r.held_by_person_id !== query.holder) return false;
    if (query.person && r.held_by_person_id !== query.person && r.received_by_person_id !== query.person && r.linked_person_id !== query.person) return false;
    const hay = text(r.search_text);
    if (!words.every((w) => hay.includes(w))) return false;
    const where = fold(text(r.place_text));
    return placeWords.every((w) => where.includes(w));
  });
  const offset = Math.max(0, query.offset ?? 0);
  const limit = Math.min(200, Math.max(1, query.limit ?? 50));
  return { total: found.length, records: await enslavedOut(q, snap, found.slice(offset, offset + limit)) };
}

export async function enslavedDetail(q: Queryable, snap: Snapshot, id: string): Promise<(EnslavedOut & { alsoIn: EnslavedOut[] }) | null> {
  const row = (await q.query<Row>(`SELECT ${ENSLAVED_COLUMNS} FROM fh.enslaved_record WHERE id = $1 AND hidden_at IS NULL`, [id]))[0];
  if (!row) return null;
  // other records that write the same name: they may be the same individual, and are shown so that a reader can judge
  const others = row.name_as_written ? await q.query<Row>(`SELECT ${ENSLAVED_COLUMNS} FROM fh.enslaved_record WHERE hidden_at IS NULL AND id <> $1 AND name_as_written IS NOT NULL ORDER BY record_year NULLS LAST, position`, [id]) : [];
  const [one, ...alsoIn] = await enslavedOut(q, snap, [row, ...others.filter((o) => fold(text(o.name_as_written)) === fold(text(row.name_as_written)))]);
  return { ...one, alsoIn };
}

/** A record in its written form, for the administrators' lists. */
export const writtenForm = factOut;
