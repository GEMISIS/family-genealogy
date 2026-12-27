/**
 * Journeys as rows, and back.
 *
 * One writer for every way a journey comes in (the research file, an administrator's edit, the
 * approval of a proposal, an undo): `planJourney` compares the journey as written with the rows
 * that are there and plans the difference: the journey row, who travelled, the stops, the sources
 * it cites (rows of `fh.citation` with `journey_id`), its pictures, places to visit and chapters.
 * Places named are shared `fh.place` rows, found by normalised name and made when new; a place gets
 * coordinates only when the input gives them and the place has none.
 */
import type { JourneyRecord, PlaceHint } from '../core/journeys';
import { PLACE_SPEC } from './people-writer';
import type { PlaceResolver } from './records';
import { normalisePlace, parseDate, placeIdOf, placeName, sourceIdOf, yearIn } from './records';
import type { Plan, TableSpec } from './sync';
import { selectIn } from './sync';
import type { Queryable, Row } from './types';

export const JOURNEY_COLUMNS = [
  'id', 'title', 'kind', 'from_place_id', 'to_place_id', 'from_text', 'to_text', 'depart_date_text', 'depart_year', 'arrive_date_text', 'arrive_year',
  'means', 'vessel', 'route', 'summary', 'grade', 'evidence', 'historical_event_id', 'depart_qualifier', 'depart_year_to', 'arrive_qualifier', 'arrive_year_to',
] as const;
export const JOURNEY_SPEC: TableSpec = { table: 'fh.journey', key: ['id'], columns: JOURNEY_COLUMNS };
export const JOURNEY_PERSON_SPEC: TableSpec = { table: 'fh.journey_person', key: ['journey_id', 'person_id'], columns: ['journey_id', 'person_id', 'role', 'age_text', 'note', 'grade', 'position'] };
export const JOURNEY_STOP_SPEC: TableSpec = { table: 'fh.journey_stop', key: ['journey_id', 'seq'], columns: ['journey_id', 'seq', 'place_id', 'place_text', 'date_text', 'year', 'note'] };
export const JOURNEY_CITATION_SPEC: TableSpec = { table: 'fh.citation', key: ['id'], columns: ['id', 'source_id', 'journey_id', 'position'] };
export const MEDIA_JOURNEY_SPEC: TableSpec = { table: 'fh.media_journey', key: ['media_id', 'journey_id'], columns: ['media_id', 'journey_id', 'position'] };
export const JOURNEY_VISIT_SPEC: TableSpec = { table: 'fh.journey_place_to_visit', key: ['journey_id', 'place_to_visit_id'], columns: ['journey_id', 'place_to_visit_id', 'position'] };
import { STORY_JOURNEY_SPEC } from './story-writer';
import { storyMoves } from './story-moves';
export { STORY_JOURNEY_SPEC };

const orNull = (s: string): string | null => (s === '' ? null : s);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const numberOfSource = (sourceId: unknown): number => Number(String(sourceId).slice(1));

export interface StoredJourney {
  record: JourneyRecord;
  hidden: boolean;
  origin: string;
  importHash: string | null;
}

/** Journeys as they are written, read back from their rows (hidden ones included). All of them when no ids are given. */
export async function loadJourneyRecords(q: Queryable, ids?: readonly string[]): Promise<Map<string, StoredJourney>> {
  const rows = ids ? await selectIn<Row>(q, `SELECT ${JOURNEY_COLUMNS.join(', ')}, hidden_at, origin, import_hash, position FROM fh.journey`, 'id', ids) : await q.query<Row>(`SELECT ${JOURNEY_COLUMNS.join(', ')}, hidden_at, origin, import_hash, position FROM fh.journey`);
  const out = new Map<string, StoredJourney>();
  if (!rows.length) return out;
  const found = rows.map((r) => String(r.id));
  const children = async (sql: string, column = 'journey_id'): Promise<Row[]> => (ids ? selectIn<Row>(q, sql, column, found) : q.query<Row>(sql));
  const people = await children('SELECT journey_id, person_id, role, age_text, note, grade, position FROM fh.journey_person');
  const stops = await children('SELECT journey_id, seq, place_text, date_text, note FROM fh.journey_stop');
  const cites = ids ? await selectIn<Row>(q, 'SELECT journey_id, source_id, position FROM fh.citation', 'journey_id', found) : await q.query<Row>('SELECT journey_id, source_id, position FROM fh.citation WHERE journey_id IS NOT NULL');
  const media = await children('SELECT journey_id, media_id, position FROM fh.media_journey');
  const visits = await children('SELECT journey_id, place_to_visit_id, position FROM fh.journey_place_to_visit');
  const stories = await children('SELECT journey_id, story_slug, position FROM fh.story_journey');
  const of = (list: Row[], id: string, order = 'position') => list.filter((x) => x.journey_id === id).sort((a, b) => Number(a[order]) - Number(b[order]));
  for (const r of rows.sort((a, b) => Number(a.position) - Number(b.position) || (String(a.id) < String(b.id) ? -1 : 1))) {
    const id = String(r.id);
    out.set(id, {
      hidden: r.hidden_at !== null,
      origin: str(r.origin),
      importHash: (r.import_hash as string | null) ?? null,
      record: {
        id,
        title: str(r.title),
        kind: str(r.kind) as JourneyRecord['kind'],
        from: str(r.from_text),
        to: str(r.to_text),
        depart: str(r.depart_date_text),
        arrive: str(r.arrive_date_text),
        // a stored year that is not the one its text reads as was given by hand: it is kept on a rewrite
        ...(storedYear(r.depart_year) !== yearIn(str(r.depart_date_text)) ? { departYear: storedYear(r.depart_year) } : {}),
        ...(storedYear(r.arrive_year) !== yearIn(str(r.arrive_date_text)) ? { arriveYear: storedYear(r.arrive_year) } : {}),
        means: str(r.means) as JourneyRecord['means'],
        vessel: str(r.vessel),
        route: str(r.route),
        summary: str(r.summary),
        grade: str(r.grade),
        evidence: str(r.evidence),
        event: str(r.historical_event_id),
        stops: of(stops, id, 'seq').map((s) => ({ place: str(s.place_text), date: str(s.date_text), note: str(s.note) })),
        people: of(people, id).map((p) => ({ id: String(p.person_id), role: str(p.role) as JourneyRecord['people'][number]['role'], age: str(p.age_text), note: str(p.note), grade: str(p.grade) })),
        src: of(cites, id).map((c) => numberOfSource(c.source_id)),
        media: of(media, id).map((m) => String(m.media_id)),
        places_to_visit: of(visits, id).map((v) => String(v.place_to_visit_id)),
        stories: of(stories, id).map((s) => String(s.story_slug)),
      },
    });
  }
  return out;
}

export interface PlanJourneyOptions {
  /** What the input said about the places it names, by the place text as written. */
  hints?: Map<string, PlaceHint>;
  /** Works out the modern country and region of a new place from its name. */
  resolve?: PlaceResolver;
  /** Place rows the same plan already inserts (a place is only ever added once). */
  plannedPlaces?: Set<string>;
  /** The change-log action; 'create' or 'update' unless one is given ('import', 'undo', 'merge'). */
  action?: string;
  importHash?: string;
  /** Set on a new row: 'import' or 'site'. */
  origin?: string;
  contributedBy?: string | null;
  suggestionId?: string | null;
  position?: number;
  reason?: string | null;
  undoes?: string | null;
  detail?: Record<string, unknown> | null;
  /** The journey as stored now, when the caller has read it already. */
  before?: StoredJourney | null;
}

const storedYear = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Plans writing one journey. Returns whether it is new, and the journey as it was. */
export async function planJourney(q: Queryable, plan: Plan, given: JourneyRecord, opts: PlanJourneyOptions = {}): Promise<{ created: boolean; before: JourneyRecord | null }> {
  // a chapter named by an address it had before is tied where it is now
  const moves = given.stories.length ? await storyMoves(q) : null;
  const record: JourneyRecord = moves?.size ? { ...given, stories: [...new Set(given.stories.map((s) => moves.get(s)?.slug ?? s))] } : given;
  const id = record.id;
  const stored = opts.before !== undefined ? opts.before : ((await loadJourneyRecords(q, [id])).get(id) ?? null);
  // the year the input gave itself wins (null: the date is not placed); else it is read from the date as written
  const departYear = record.departYear !== undefined ? record.departYear : yearIn(record.depart);
  const arriveYear = record.arriveYear !== undefined ? record.arriveYear : yearIn(record.arrive);

  // --- places: found by name, made when new, given coordinates only when the input has them ---
  const wanted = new Map<string, { name: string; text: string; year: number | null }>();
  const placeId = (text: string, year: number | null): string | null => {
    if (!text) return null;
    const name = placeName(text);
    const pid = placeIdOf(name);
    if (pid && !wanted.has(pid)) wanted.set(pid, { name, text, year });
    return pid;
  };
  const fromId = placeId(record.from, departYear ?? arriveYear);
  const toId = placeId(record.to, arriveYear ?? departYear);
  const stopRows: Row[] = record.stops.map((s, i) => ({ journey_id: id, seq: i + 1, place_id: placeId(s.place, yearIn(s.date) ?? departYear ?? arriveYear), place_text: s.place, date_text: orNull(s.date), year: yearIn(s.date), note: orNull(s.note) }));
  if (wanted.size) {
    const have = new Map((await selectIn<Row>(q, 'SELECT id, latitude, longitude FROM fh.place', 'id', [...wanted.keys()])).map((r) => [String(r.id), r]));
    for (const [pid, w] of wanted) {
      const hint = opts.hints?.get(w.text);
      const old = have.get(pid);
      if (old) {
        if (hint?.lat !== undefined && hint.lon !== undefined && old.latitude === null && old.longitude === null) plan.statement('UPDATE fh.place SET latitude = $2, longitude = $3 WHERE id = $1 AND latitude IS NULL AND longitude IS NULL', [pid, hint.lat, hint.lon], 1, { keeps: true });
        continue;
      }
      if (opts.plannedPlaces?.has(pid)) continue;
      opts.plannedPlaces?.add(pid);
      const where = hint?.cc ? { cc: hint.cc, rg: hint.rg } : (opts.resolve?.(w.text, w.year) ?? null);
      plan.insert(PLACE_SPEC, { id: pid, name: w.name, normalised_name: normalisePlace(w.name), kind: null, country: where?.cc ?? null, region: where?.cc ? (where.rg ?? null) : null, latitude: hint?.lat ?? null, longitude: hint?.lon ?? null, names_then: null, parent_place_id: null });
    }
  }

  // --- the journey itself ---
  const row: Row = {
    id,
    title: record.title,
    kind: record.kind,
    from_place_id: fromId,
    to_place_id: toId,
    from_text: orNull(record.from),
    to_text: orNull(record.to),
    depart_date_text: orNull(record.depart),
    depart_year: departYear,
    arrive_date_text: orNull(record.arrive),
    arrive_year: arriveYear,
    means: record.means,
    vessel: orNull(record.vessel),
    route: orNull(record.route),
    summary: orNull(record.summary),
    grade: record.grade || 'unknown',
    evidence: orNull(record.evidence),
    historical_event_id: orNull(record.event),
    depart_qualifier: parseDate(record.depart).qualifier,
    depart_year_to: departYear === null ? null : parseDate(record.depart).yearTo,
    arrive_qualifier: parseDate(record.arrive).qualifier,
    arrive_year_to: arriveYear === null ? null : parseDate(record.arrive).yearTo,
  };
  const extra: Row = {};
  if (opts.importHash !== undefined) extra.import_hash = opts.importHash;
  if (stored) plan.update(JOURNEY_SPEC, row, extra);
  else {
    const position = opts.position ?? Number((await q.query<{ n: number | null }>('SELECT max(position) AS n FROM fh.journey'))[0]?.n ?? -1) + 1;
    plan.insert(JOURNEY_SPEC, row, { import_hash: opts.importHash ?? null, position, origin: opts.origin ?? 'site', contributed_by: opts.contributedBy ?? null, suggestion_id: opts.suggestionId ?? null });
  }

  // --- what hangs off it ---
  const existing = async (sql: string): Promise<Row[]> => (stored ? q.query<Row>(sql, [id]) : []);
  plan.diff(JOURNEY_PERSON_SPEC, await existing('SELECT journey_id, person_id, role, age_text, note, grade, position FROM fh.journey_person WHERE journey_id = $1'), record.people.map((p, i) => ({ journey_id: id, person_id: p.id, role: p.role, age_text: orNull(p.age), note: orNull(p.note), grade: orNull(p.grade), position: i })));
  plan.diff(JOURNEY_STOP_SPEC, await existing('SELECT journey_id, seq, place_id, place_text, date_text, year, note FROM fh.journey_stop WHERE journey_id = $1'), stopRows);
  plan.diff(JOURNEY_CITATION_SPEC, await existing('SELECT id, source_id, journey_id, position FROM fh.citation WHERE journey_id = $1'), record.src.map((n, i) => ({ id: `j:${id}:${n}`, source_id: sourceIdOf(n), journey_id: id, position: i })));
  plan.diff(MEDIA_JOURNEY_SPEC, await existing('SELECT media_id, journey_id, position FROM fh.media_journey WHERE journey_id = $1'), record.media.map((m, i) => ({ media_id: m, journey_id: id, position: i })));
  plan.diff(JOURNEY_VISIT_SPEC, await existing('SELECT journey_id, place_to_visit_id, position FROM fh.journey_place_to_visit WHERE journey_id = $1'), record.places_to_visit.map((v, i) => ({ journey_id: id, place_to_visit_id: v, position: i })));
  plan.diff(STORY_JOURNEY_SPEC, await existing('SELECT story_slug, journey_id, position FROM fh.story_journey WHERE journey_id = $1'), record.stories.map((s, i) => ({ story_slug: s, journey_id: id, position: i })));

  plan.log({ table: 'journey', rowId: id, action: opts.action ?? (stored ? 'update' : 'create'), before: stored?.record ?? null, after: record, suggestionId: opts.suggestionId ?? null, reason: opts.reason ?? null, undoes: opts.undoes ?? null, detail: opts.detail ?? null });
  return { created: !stored, before: stored?.record ?? null };
}

/** Plans the removal of a journey with everything that hangs off it (the places, sources, pictures and chapters themselves stay). */
export function planDeleteJourney(plan: Plan, id: string): void {
  for (const sql of [
    'DELETE FROM fh.citation WHERE journey_id = $1',
    'DELETE FROM fh.story_journey WHERE journey_id = $1',
    'DELETE FROM fh.journey_place_to_visit WHERE journey_id = $1',
    'DELETE FROM fh.media_journey WHERE journey_id = $1',
    'DELETE FROM fh.journey_stop WHERE journey_id = $1',
    'DELETE FROM fh.journey_person WHERE journey_id = $1',
    'DELETE FROM fh.journey WHERE id = $1',
  ]) plan.statement(sql, [id], 2);
}
