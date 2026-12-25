/**
 * The shared timeline's seed: general history (wars, migrations, epidemics, laws), nothing about
 * the family. It lives in the repository as `db/seed/historical-events.json`, a list (or
 * `{ "events": [...] }`) of
 *
 *   { "id", "title", "kind", "from_year", "to_year", "country", "region", "summary", "source_url", "importance" }
 *
 * and is loaded into `fh.historical_event` by scripts/db-seed.ts (the migration script runs it
 * too). Loading is idempotent: a row whose entry has not changed is not touched, a changed entry
 * updates its row, and a seeded row the file no longer has is removed. Rows of any other origin
 * are left alone. A missing file is not an error: the table simply stays as it is.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCHEMA_DIR } from './migrate';
import type { HistoricalEventRow } from './notebooks';
import { HISTORICAL_EVENT_COLUMNS, HISTORICAL_EVENT_SPEC, historyRow } from './notebooks';
import type { FactType, ReadFact } from './facts';
import { FACTS, FactError, factRowId, planDeleteFact, planFact, readFact } from './facts';
import { hashOf } from './records';
import { Plan } from './sync';
import type { Db, Row } from './types';

export const HISTORY_SEED_FILE = join(SCHEMA_DIR, '..', 'seed', 'historical-events.json');

export interface HistorySeed {
  rows: HistoricalEventRow[];
  /** Entries that could not be used, each with its reason. */
  problems: string[];
}

/** The entries of a seed file as rows. */
export function parseHistorySeed(data: unknown): HistorySeed {
  const list = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray((data as { events?: unknown }).events) ? (data as { events: unknown[] }).events : null;
  if (!list) return { rows: [], problems: ['the file must hold a list of events, or { "events": [...] }'] };
  const rows: HistoricalEventRow[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  list.forEach((raw, i) => {
    const row = historyRow(raw);
    if (typeof row === 'string') problems.push(`entry ${i + 1}: ${row}`);
    else if (seen.has(row.id)) problems.push(`entry ${i + 1}: the id ${row.id} is used twice`);
    else {
      seen.add(row.id);
      rows.push(row);
    }
  });
  return { rows, problems };
}

/** Reads the seed file. Null when there is none. */
export function readHistorySeed(path: string = HISTORY_SEED_FILE): HistorySeed | null {
  if (!existsSync(path)) return null;
  return parseHistorySeed(JSON.parse(readFileSync(path, 'utf8')));
}

export interface SeedResult {
  created: number;
  updated: number;
  removed: number;
  unchanged: number;
  /** Ids the file gives that a row of another origin already has (left alone). */
  taken: string[];
}

export async function seedHistory(db: Db, rows: readonly HistoricalEventRow[], opts: { nowMs: number; dryRun?: boolean }): Promise<SeedResult> {
  const have = await db.query<Row>(`SELECT ${HISTORICAL_EVENT_COLUMNS.join(', ')}, import_hash FROM fh.historical_event`);
  const byId = new Map(have.map((r) => [String(r.id), r]));
  const plan = new Plan();
  const result: SeedResult = { created: 0, updated: 0, removed: 0, unchanged: 0, taken: [] };
  const wanted = new Set<string>();
  for (const row of rows) {
    const old = byId.get(row.id);
    if (old && old.origin !== 'seed') {
      result.taken.push(row.id);
      continue;
    }
    wanted.add(row.id);
    const hash = hashOf(row);
    if (!old) {
      plan.insert(HISTORICAL_EVENT_SPEC, row, { import_hash: hash });
      result.created++;
    } else if (old.import_hash !== hash) {
      plan.update(HISTORICAL_EVENT_SPEC, row, { import_hash: hash });
      result.updated++;
    } else result.unchanged++;
  }
  for (const old of have) {
    if (old.origin !== 'seed' || wanted.has(String(old.id))) continue;
    plan.delete(HISTORICAL_EVENT_SPEC, { id: old.id });
    result.removed++;
  }
  if (!opts.dryRun && !plan.isEmpty) await plan.apply(db, { actor: { accountId: null, kind: 'script', label: 'seed' }, nowMs: opts.nowMs });
  return result;
}

// ---------------------------------------------------------------------------------------------
// wars, their sides and principal battles
// ---------------------------------------------------------------------------------------------

export const CONFLICT_SEED_FILE = join(SCHEMA_DIR, '..', 'seed', 'conflicts.json');

export interface ConflictSeedResult {
  conflicts: SeedResult;
  sides: SeedResult;
  battles: SeedResult;
  problems: string[];
}

/** Reads the conflicts seed file as it is. Null when there is none. */
export function readConflictSeed(path: string = CONFLICT_SEED_FILE): unknown {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

/**
 * Loads `{conflicts: [{id, name, kind, from_year, to_year, summary, source_url, event_id, sides:
 * [{id, name}], battles: [{id, name, kind, place, country, region, latitude, longitude, from_date,
 * to_date, from_year, to_year, summary, source_url, checked}]}]}` into fh.conflict,
 * fh.conflict_side and fh.battle (origin 'seed'). A battle's place becomes a shared place row with
 * the coordinates the file gives. Idempotent like the timeline seed; a seeded row the file no
 * longer has is removed unless a service record still points at it.
 */
export async function seedConflicts(db: Db, data: unknown, opts: { nowMs: number; dryRun?: boolean }): Promise<ConflictSeedResult> {
  const fresh = (): SeedResult => ({ created: 0, updated: 0, removed: 0, unchanged: 0, taken: [] });
  const result: ConflictSeedResult = { conflicts: fresh(), sides: fresh(), battles: fresh(), problems: [] };
  const list = data && typeof data === 'object' && Array.isArray((data as { conflicts?: unknown }).conflicts) ? (data as { conflicts: unknown[] }).conflicts : Array.isArray(data) ? data : null;
  if (!list) {
    result.problems.push('the file must hold { "conflicts": [...] }');
    return result;
  }
  const plan = new Plan();
  const ctx = { hasPerson: () => false, hasSource: () => false };
  const places = new Map((await db.query<Row>('SELECT id, latitude FROM fh.place')).map((r) => [String(r.id), r.latitude !== null]));
  const planned = new Set<string>();
  const wanted: Record<string, Set<string>> = { conflict: new Set(), side: new Set(), battle: new Set() };
  const stored: Record<string, Map<string, Row>> = {};
  for (const type of ['conflict', 'side', 'battle'] as const) stored[type] = new Map((await db.query<Row>(`SELECT id, import_hash, origin FROM fh.${FACTS[type].table}`)).map((r) => [String(r.id), r]));
  const put = async (type: 'conflict' | 'side' | 'battle', entry: Record<string, unknown>, position: number, into: SeedResult): Promise<void> => {
    let fact: ReadFact;
    try {
      fact = readFact(type as FactType, entry, ctx, { lenient: true });
    } catch (e) {
      if (!(e instanceof FactError)) throw e;
      result.problems.push(`${type} ${String(entry.id ?? entry.name ?? '?')}: ${e.message}`);
      return;
    }
    const id = factRowId(fact.spec, fact.row);
    const old = stored[type].get(id);
    if (old && old.origin !== 'seed') {
      into.taken.push(id);
      return;
    }
    wanted[type].add(id);
    const hash = hashOf(entry);
    if (old && old.import_hash === hash) {
      into.unchanged++;
      return;
    }
    await planFact(db, plan, fact, { origin: 'seed', importHash: hash, position, log: false, planned, knownPlaces: places, ...(old ? {} : { stored: null }) });
    for (const [pid, p] of fact.places) if (!places.has(pid)) places.set(pid, p.lat !== undefined);
    if (old) into.updated++;
    else into.created++;
  };
  let nth = 0;
  for (const [i, raw] of list.entries()) {
    if (!raw || typeof raw !== 'object') continue;
    const c = raw as Record<string, unknown>;
    const { sides, battles, ...conflict } = c;
    await put('conflict', conflict, i, result.conflicts);
    if (!wanted.conflict.has(String(c.id))) continue;
    for (const [k, s] of (Array.isArray(sides) ? sides : []).entries()) if (s && typeof s === 'object') await put('side', { ...(s as object), conflict: c.id }, k, result.sides);
    for (const b of Array.isArray(battles) ? battles : []) if (b && typeof b === 'object') await put('battle', { ...(b as object), conflict: c.id }, nth++, result.battles);
  }
  // seeded rows the file no longer has go, unless the family's records still stand on them
  const used = {
    conflict: new Set((await db.query<Row>('SELECT DISTINCT conflict_id AS id FROM fh.service_record WHERE conflict_id IS NOT NULL')).map((r) => String(r.id))),
    side: new Set((await db.query<Row>('SELECT DISTINCT side_id AS id FROM fh.service_record WHERE side_id IS NOT NULL')).map((r) => String(r.id))),
    battle: new Set((await db.query<Row>('SELECT DISTINCT battle_id AS id FROM fh.service_battle')).map((r) => String(r.id))),
  };
  for (const type of ['battle', 'side', 'conflict'] as const) {
    for (const [id, old] of stored[type]) {
      if (old.origin !== 'seed' || wanted[type].has(id)) continue;
      if (used[type].has(id)) {
        result.problems.push(`${type} ${id}: no longer in the file, but service records still point at it; left in place`);
        continue;
      }
      if (type === 'conflict' && ((await db.query('SELECT 1 FROM fh.conflict_side WHERE conflict_id = $1 AND origin <> $2 LIMIT 1', [id, 'seed'])).length || (await db.query('SELECT 1 FROM fh.battle WHERE conflict_id = $1 AND origin <> $2 LIMIT 1', [id, 'seed'])).length)) {
        result.problems.push(`conflict ${id}: no longer in the file, but the family's own sides or battles belong to it; left in place`);
        continue;
      }
      planDeleteFact(plan, FACTS[type], { id });
      (type === 'conflict' ? result.conflicts : type === 'side' ? result.sides : result.battles).removed++;
    }
  }
  if (!opts.dryRun && !plan.isEmpty) await plan.apply(db, { actor: { accountId: null, kind: 'script', label: 'seed' }, nowMs: opts.nowMs });
  return result;
}
