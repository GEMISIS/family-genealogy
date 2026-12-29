/**
 * The other half of the export (export.ts): puts an exported record into an empty database. A backup of a self-hosted site is
 * restored with it, and a site moves from AWS to a machine of one's own.
 *
 * The export may be older than the code: the database is made as it was then (the migrations the export says it had), the
 * rows go in, and the migrations since are applied to them, as they would have been had the site stayed where it was.
 */
import { createHash } from 'node:crypto';
import { EXPORT_TABLES, appliedTo, exportTable } from './export';
import { migrate, readMigrations } from './migrate';
import type { Db, Queryable, Row } from './types';
import { INSERT_CHUNK } from './types';

export class LoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LoadError';
  }
}

interface Column extends Row {
  table_name: string;
  column_name: string;
  data_type: string;
}
interface Reference extends Row {
  child: string;
  parent: string;
  columns: string[] | string;
}

const known = new Set(EXPORT_TABLES.map((t) => t.table));

/** Tables in an order in which every row finds the rows it refers to. */
function ordered(tables: readonly string[], refs: readonly Reference[]): string[] {
  const out: string[] = [];
  const left = new Set(tables);
  while (left.size) {
    const next = [...left].filter((t) => !refs.some((r) => r.child === t && r.parent !== t && left.has(r.parent)));
    if (!next.length) throw new LoadError(`These tables refer to each other in a circle: ${[...left].join(', ')}.`);
    for (const t of next) {
      out.push(t);
      left.delete(t);
    }
  }
  return out;
}

/** Rows of a table that refers to itself, each after the one it refers to. */
function parentsFirst(rows: Row[], key: string, column: string): Row[] {
  const byKey = new Map(rows.map((r) => [r[key], r]));
  const out: Row[] = [];
  const done = new Set<Row>();
  for (const start of rows) {
    const chain: Row[] = [];
    for (let r: Row | undefined = start; r && !done.has(r) && !chain.includes(r); r = byKey.get(r[column])) chain.push(r);
    for (const r of chain.reverse()) {
      done.add(r);
      out.push(r);
    }
  }
  return out;
}

const linesOf = (table: string, ndjson: string): Row[] =>
  ndjson.split('\n').filter(Boolean).map((l, i) => {
    try {
      return JSON.parse(l) as Row;
    } catch {
      throw new LoadError(`${table}.ndjson: line ${i + 1} cannot be read.`);
    }
  });

/** `INSERT` of many rows. A jsonb column is sent as JSON whatever is in it: a list or a bare text would mean something else to the driver. */
async function insert(q: Queryable, table: string, columns: readonly Column[], rows: readonly Row[]): Promise<void> {
  for (let at = 0; at < rows.length; at += INSERT_CHUNK) {
    const params: unknown[] = [];
    const tuples = rows.slice(at, at + INSERT_CHUNK).map((row) => `(${columns.map((c) => {
      const v = row[c.column_name] ?? null;
      params.push(v !== null && c.data_type === 'jsonb' ? JSON.stringify(v) : v);
      return `$${params.length}`;
    }).join(', ')})`);
    await q.execute(`INSERT INTO fh.${table} (${columns.map((c) => c.column_name).join(', ')}) VALUES ${tuples.join(', ')}`, params);
  }
}

export interface LoadResult {
  tables: Record<string, number>;
  /** Migrations that came after the export was made. */
  migrated: string[];
}

/**
 * Loads an export. `read` gives the text of one of its files (`person.ndjson`), or null when it has none of that name.
 * The database has to be a new one, with nothing in it, not even the tables. One transaction: all of it, or nothing.
 */
export async function loadExport(db: Db, read: (name: string) => Promise<string | null>, log: (line: string) => void = () => undefined): Promise<LoadResult> {
  if (db.dialect !== 'postgres') throw new LoadError('An export can be loaded into PostgreSQL only.');
  if ((await db.query("SELECT 1 FROM information_schema.schemata WHERE schema_name = 'fh'")).length) throw new LoadError('This database is not empty. An export is loaded into a new one.');
  const manifest = await read('manifest.json');
  if (manifest === null) throw new LoadError('There is no manifest.json: this is not an export, or one that was not finished.');
  const said = (JSON.parse(manifest) as { v?: unknown; tables?: Record<string, number> }).tables ?? {};
  for (const t of Object.keys(said)) if (!known.has(t)) throw new LoadError(`The export has a table this version does not know (${t}): it is from a newer one. Update first.`);

  const applied = linesOf('schema_migration', (await read('schema_migration.ndjson')) ?? '');
  const here = new Map(readMigrations().map((m) => [m.version, m]));
  for (const m of applied) {
    const mine = here.get(String(m.version));
    if (!mine) throw new LoadError(`The export was made with migration ${String(m.version)}, which this version does not have. Update first.`);
    if (mine.checksum !== m.checksum) log(`note: migration ${mine.version}_${mine.name} has changed since the export was made`);
  }
  if (!applied.length) throw new LoadError('The export does not say which migrations it had (schema_migration.ndjson).');
  await migrate(db, { roles: false, only: new Set(applied.map((m) => String(m.version))) });

  const columns = await db.query<Column>("SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'fh' ORDER BY table_name, ordinal_position");
  const refs = await db.query<Reference>(
    `SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent, (SELECT string_agg(a.attname, ',') FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)) AS columns
       FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE c.contype = 'f' AND n.nspname = 'fh'`,
  );
  const bare = refs.map((r) => ({ ...r, child: r.child.replace(/^fh\./, ''), parent: r.parent.replace(/^fh\./, '') }));
  const tables = ordered([...new Set(columns.map((c) => c.table_name))].filter((t) => known.has(t)), bare);

  const counts: Record<string, number> = {};
  await db.tx(async (q) => {
    // what the migrations themselves put in (the first version of the record) makes way for what the export has
    for (const t of [...tables].reverse()) await q.execute(`DELETE FROM fh.${t}`);
    for (const t of tables) {
      const text = await read(`${t}.ndjson`);
      if (text === null) {
        if (said[t]) throw new LoadError(`${t}.ndjson is missing.`);
        continue;
      }
      let rows = linesOf(t, text);
      if (said[t] !== undefined && rows.length !== said[t]) throw new LoadError(`${t}.ndjson has ${rows.length} rows, and the manifest says ${said[t]}: the export is damaged.`);
      const mine = columns.filter((c) => c.table_name === t);
      for (const k of new Set(rows.flatMap((r) => Object.keys(r)))) if (!mine.some((c) => c.column_name === k)) throw new LoadError(`${t}.ndjson has a column this version does not know (${k}).`);
      const self = bare.find((r) => r.child === t && r.parent === t);
      const key = EXPORT_TABLES.find((e) => e.table === t)?.key[0] ?? 'id';
      if (self) rows = parentsFirst(rows, key, String(self.columns).split(',')[0]);
      await insert(q, t, mine, rows);
      counts[t] = rows.length;
    }
  });
  const later = await migrate(db, { roles: false, log });
  return { tables: counts, migrated: later.applied };
}

/** A line for each table that says what is in it: two databases with the same record say the same. */
export async function fingerprint(q: Queryable): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const applied = await appliedTo(q);
  for (const { table, key, since } of EXPORT_TABLES) {
    // (a table that is not there yet holds as much as an empty one)
    const { rows, ndjson } = since && !applied.has(since) ? { rows: 0, ndjson: '' } : await exportTable(q, table, key);
    out[table] = `${rows} ${createHash('sha256').update(ndjson).digest('hex').slice(0, 16)}`;
  }
  return out;
}
