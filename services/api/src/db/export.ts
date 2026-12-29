/**
 * The nightly export: every table, each as newline-delimited JSON (one row per line), written to
 * the private data bucket under `exports/<date>/<table>.ndjson` with a manifest of row counts.
 * A second copy of the record that does not depend on the database's own backups.
 *
 * Tables are read in pages by primary key, so no single query is large. The export reads only: it
 * signs in with a database role that has SELECT and nothing else.
 */
import type { Queryable, Row } from './types';

/** Every table of the schema with the columns that order it (its primary key). `since`: the migration that made it, for one that may not be applied yet when this runs. */
export const EXPORT_TABLES: readonly { table: string; key: readonly string[]; since?: string }[] = [
  { table: 'schema_migration', key: ['version'] },
  { table: 'tree_version', key: ['id'] },
  { table: 'branch', key: ['id'] },
  { table: 'place', key: ['id'] },
  { table: 'person', key: ['id'] },
  { table: 'hidden_field', key: ['person_id', 'field'] },
  { table: 'parent_link', key: ['child_id', 'parent_id'] },
  { table: 'partnership', key: ['id'] },
  { table: 'event', key: ['id'] },
  { table: 'source', key: ['id'] },
  { table: 'source_file', key: ['id'] },
  { table: 'source_fetch', key: ['source_id'] },
  { table: 'citation', key: ['id'] },
  { table: 'media', key: ['id'] },
  { table: 'media_person', key: ['media_id', 'person_id'] },
  { table: 'story', key: ['slug'] },
  { table: 'story_person', key: ['story_slug', 'person_id'] },
  { table: 'story_place', key: ['story_slug', 'target'] },
  { table: 'conflict', key: ['id'] },
  { table: 'conflict_side', key: ['id'] },
  { table: 'battle', key: ['id'] },
  { table: 'service_battle', key: ['service_record_id', 'battle_id'] },
  { table: 'organization', key: ['id'] },
  { table: 'repository', key: ['id'] },
  { table: 'occupation', key: ['id'] },
  { table: 'person_name', key: ['id'] },
  { table: 'enslaved_record', key: ['id'] },
  { table: 'alternate_fact', key: ['id'] },
  { table: 'association', key: ['id'] },
  { table: 'service_record', key: ['id'] },
  { table: 'service_record_source', key: ['service_record_id', 'source_id'] },
  { table: 'historical_event', key: ['id'] },
  { table: 'place_to_visit', key: ['id'] },
  { table: 'place_to_visit_person', key: ['place_to_visit_id', 'person_id'] },
  { table: 'journey', key: ['id'] },
  { table: 'journey_person', key: ['journey_id', 'person_id'] },
  { table: 'journey_stop', key: ['journey_id', 'seq'] },
  { table: 'media_journey', key: ['media_id', 'journey_id'] },
  { table: 'journey_place_to_visit', key: ['journey_id', 'place_to_visit_id'] },
  { table: 'story_journey', key: ['story_slug', 'journey_id'] },
  { table: 'document', key: ['kind', 'id'] },
  { table: 'account', key: ['id'] },
  { table: 'invite', key: ['code_hash'] },
  { table: 'group_invite', key: ['code_hash'] },
  { table: 'invite_use', key: ['account_id'] },
  { table: 'suggestion', key: ['id'] },
  { table: 'change_set', key: ['id'] },
  { table: 'attachment', key: ['id'] },
  { table: 'identity_request', key: ['id'] },
  { table: 'contribution', key: ['id'] },
  { table: 'share_link', key: ['id'] },
  { table: 'record_search', key: ['id'], since: '022' },
  { table: 'change_log', key: ['id'] },
];

const PAGE = 500;

/** One table as NDJSON, read a page at a time in key order. */
export async function exportTable(q: Queryable, table: string, key: readonly string[]): Promise<{ rows: number; ndjson: string }> {
  const lines: string[] = [];
  const order = key.join(', ');
  let last: unknown = null;
  for (let offset = 0; ; offset += PAGE) {
    let page: Row[];
    if (key.length === 1) {
      // keyset paging: the rows after the last key seen
      page = last === null ? await q.query<Row>(`SELECT * FROM fh.${table} ORDER BY ${order} LIMIT ${PAGE}`) : await q.query<Row>(`SELECT * FROM fh.${table} WHERE ${key[0]} > $1 ORDER BY ${order} LIMIT ${PAGE}`, [last]);
    } else {
      // the tables with a two-column key are small: plain offset paging
      page = await q.query<Row>(`SELECT * FROM fh.${table} ORDER BY ${order} LIMIT ${PAGE} OFFSET ${offset}`);
    }
    for (const row of page) lines.push(JSON.stringify(row));
    if (page.length < PAGE) break;
    last = page[page.length - 1][key[0]];
  }
  return { rows: lines.length, ndjson: lines.length ? `${lines.join('\n')}\n` : '' };
}

/** The migrations this database has. */
export const appliedTo = async (q: Queryable): Promise<Set<string>> => new Set((await q.query<{ version: string }>('SELECT version FROM fh.schema_migration')).map((r) => r.version));

export interface ExportResult {
  prefix: string;
  tables: Record<string, number>;
  bytes: number;
}

/**
 * Exports everything. `put(key, body)` stores one object. `date` is the folder (`yyyy-mm-dd`).
 * The manifest is written last, so a folder with a manifest is a complete export.
 */
export async function exportAll(q: Queryable, put: (key: string, body: string, contentType: string) => Promise<void>, opts: { prefix: string; date: string; startedAt: string }): Promise<ExportResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.date)) throw new Error('The export date must be yyyy-mm-dd.');
  const prefix = `${opts.prefix.replace(/\/+$/, '')}/${opts.date}/`;
  const tables: Record<string, number> = {};
  let bytes = 0;
  const applied = await appliedTo(q);
  for (const { table, key, since } of EXPORT_TABLES) {
    // (not in the export then, nor in its manifest)
    if (since && !applied.has(since)) continue;
    const { rows, ndjson } = await exportTable(q, table, key);
    await put(`${prefix}${table}.ndjson`, ndjson, 'application/x-ndjson');
    tables[table] = rows;
    bytes += Buffer.byteLength(ndjson, 'utf8');
  }
  await put(`${prefix}manifest.json`, `${JSON.stringify({ v: 1, startedAt: opts.startedAt, tables, bytes }, null, 2)}\n`, 'application/json');
  return { prefix, tables, bytes };
}
