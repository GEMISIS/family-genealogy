/**
 * Writing the lines of a life that a person adds about themselves, or that are added about them on
 * the site: homes and dated events kept as `fh.event` rows of origin `self` (by the person, from
 * their own account) or `site` (by someone else on the site). The research's own timeline and homes
 * (origins `timeline`, `lived`) are written with the person record (db/people-writer.ts), and
 * milestones with the structured records (db/facts.ts); neither comes through here.
 *
 * One function, `planLifeEvent`, plans adding, changing or removing one such row: the shared place
 * row when the town is new, the row itself, its citations when it goes, and a change-log entry with
 * the row before and after. "My story" and "Edit profile" both write through it.
 */
import { normalisePlace } from './records';
import { PLACE_SPEC } from './people-writer';
import type { Plan, TableSpec } from './sync';
import type { Queryable, Row } from './types';

export const LIFE_EVENT_COLUMNS = ['id', 'person_id', 'kind', 'date_text', 'year', 'end_year', 'place_id', 'place_text', 'text', 'origin', 'position', 'contributed_by', 'contribution_id', 'review', 'grade'] as const;
export const LIFE_EVENT_SPEC: TableSpec = { table: 'fh.event', key: ['id'], columns: LIFE_EVENT_COLUMNS };
/** The origins a life line written here may have. */
export const LIFE_ORIGINS = ['self', 'site'] as const;

/** A town as a place control or a member sends it: the text as written, its shared row, and its name. */
export interface LifePlace {
  id: string | null;
  name: string;
  /** The modern country and region, when the place control knew them. */
  cc?: string | null;
  rg?: string | null;
}

export type LifeChange =
  | { op: 'insert'; row: Row; place?: LifePlace | null }
  | { op: 'update'; id: string; fields: Row; place?: LifePlace | null }
  | { op: 'delete'; id: string };

export interface PlanLifeOptions {
  suggestionId?: string | null;
  reason?: string | null;
  /** Place ids the same plan inserts already. */
  planned?: Set<string>;
}

/** One life line as stored (null: there is none, or it is not one written here). */
export async function loadLifeEvent(q: Queryable, id: string): Promise<Row | null> {
  return (await q.query<Row>(`SELECT ${LIFE_EVENT_COLUMNS.join(', ')} FROM fh.event WHERE id = $1 AND origin IN ('self', 'site')`, [id]))[0] ?? null;
}

/** The shared row of a town, when it is new. */
export async function planPlace(q: Queryable, plan: Plan, place: LifePlace | null | undefined, planned: Set<string>): Promise<void> {
  if (!place?.id || planned.has(place.id)) return;
  planned.add(place.id);
  if ((await q.query('SELECT 1 FROM fh.place WHERE id = $1', [place.id])).length) return;
  // a new town: no coordinates, and a country only where the place control said (nothing is guessed)
  plan.insert(PLACE_SPEC, { id: place.id, name: place.name, normalised_name: normalisePlace(place.name), kind: null, country: place.cc ?? null, region: place.cc ? (place.rg ?? null) : null, latitude: null, longitude: null, names_then: null, parent_place_id: null });
}

/**
 * Plans one change to a life line, with its change-log entry (table `event`). Returns the row before
 * and after (null where there is none). Throws when the row to change is not a life line written here.
 */
export async function planLifeEvent(q: Queryable, plan: Plan, change: LifeChange, opts: PlanLifeOptions = {}): Promise<{ before: Row | null; after: Row | null }> {
  const planned = opts.planned ?? new Set<string>();
  const log = (id: string, action: string, before: Row | null, after: Row | null) => plan.log({ table: 'event', rowId: id, action, before, after, suggestionId: opts.suggestionId ?? null, reason: opts.reason ?? null, detail: { type: 'life' } });
  if (change.op === 'insert') {
    const row: Row = Object.fromEntries(LIFE_EVENT_COLUMNS.map((c) => [c, change.row[c] ?? null]));
    if (!(LIFE_ORIGINS as readonly unknown[]).includes(row.origin)) throw new Error('A life line is of origin self or site.');
    row.review ??= 'approved';
    row.position ??= 0;
    await planPlace(q, plan, change.place, planned);
    plan.insert(LIFE_EVENT_SPEC, row);
    log(String(row.id), 'create', null, row);
    return { before: null, after: row };
  }
  const before = await loadLifeEvent(q, change.id);
  if (!before) throw new Error('No such life line.');
  if (change.op === 'delete') {
    plan.statement('DELETE FROM fh.citation WHERE event_id = $1', [change.id], 2);
    plan.statement("DELETE FROM fh.event WHERE id = $1 AND origin IN ('self', 'site')", [change.id], 1);
    log(change.id, 'delete', before, null);
    return { before, after: null };
  }
  await planPlace(q, plan, change.place, planned);
  const after: Row = { ...before };
  for (const c of LIFE_EVENT_COLUMNS) if (c !== 'id' && c in change.fields) after[c] = change.fields[c];
  plan.update(LIFE_EVENT_SPEC, after);
  log(change.id, 'update', before, after);
  return { before, after };
}
