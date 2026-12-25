/**
 * The database as the service sees it: parameterised SQL and transactions, nothing else. Two
 * implementations sit behind it: `pg.ts` (node-postgres against Aurora DSQL, signed in with IAM)
 * and `pglite.ts` (PostgreSQL in this process, for tests and the local dev server).
 *
 * Rules every caller follows, because Aurora DSQL enforces them:
 *  - values travel as parameters ($1, $2 …), never inside the SQL text;
 *  - a transaction changes at most 3,000 rows and 10 MiB (`TX_MAX_ROWS` leaves a wide margin), and
 *    never mixes schema changes with data changes;
 *  - concurrency is optimistic: a conflicting transaction fails at commit with SQLSTATE 40001, so
 *    the function given to `tx` may run more than once and must not have effects outside the
 *    database until it has returned.
 */

export type SqlValue = string | number | boolean | null | Date | SqlValue[] | { [key: string]: unknown };

export type Row = Record<string, unknown>;

export interface Queryable {
  /** Runs one statement. `params` are bound to $1, $2 …; objects and arrays are sent as JSON. */
  query<T extends Row = Row>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  /** Like `query`, for statements whose result is the number of rows they changed. */
  execute(sql: string, params?: readonly unknown[]): Promise<number>;
}

export interface Db extends Queryable {
  /**
   * Runs `fn` in one transaction and commits. On a serialization failure (40001: another
   * transaction changed the same rows, or the schema moved) the whole function is run again, after
   * a short randomised wait, up to `TX_ATTEMPTS` times.
   */
  tx<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  /** `dsql` refuses a plain CREATE INDEX, TRUNCATE and temporary tables; `postgres` is everything local. */
  readonly dialect: 'dsql' | 'postgres';
}

/** Rows one transaction may change here: a third of DSQL's limit of 3,000, so indexes and cascades have room. */
export const TX_MAX_ROWS = 1000;
/** Rows per multi-row INSERT (keeps a statement well under the parameter limit of the wire protocol). */
export const INSERT_CHUNK = 200;
export const TX_ATTEMPTS = 6;

/** SQLSTATE of an error from either driver, or '' when it is not a database error. */
export function sqlState(e: unknown): string {
  const code = e !== null && typeof e === 'object' ? (e as { code?: unknown }).code : undefined;
  return typeof code === 'string' ? code : '';
}

/** A transaction that lost to another one: safe to run again from the start. */
export function isRetryable(e: unknown): boolean {
  const state = sqlState(e);
  // 40001 serialization_failure (DSQL: OC000 data conflict, OC001 schema changed), 40P01 deadlock (PostgreSQL)
  return state === '40001' || state === '40P01';
}

/** A unique or primary-key violation: the row is already there. */
export function isDuplicate(e: unknown): boolean {
  return sqlState(e) === '23505';
}

/** Full jitter: a random wait of up to 25 ms, 50 ms, 100 ms … capped at 1 s. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  return Math.floor(random() * Math.min(1000, 25 * 2 ** attempt));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The retry loop both drivers share. `run` performs one whole attempt (BEGIN … COMMIT). */
export async function withRetry<T>(run: () => Promise<T>, onRetry?: (attempt: number) => void): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (e) {
      if (!isRetryable(e) || attempt + 1 >= TX_ATTEMPTS) throw e;
      onRetry?.(attempt + 1);
      await sleep(backoffMs(attempt));
    }
  }
}

/** Values as the drivers want them: JSON for objects and arrays (every such column is jsonb), ISO text for dates. */
export function bind(params: readonly unknown[] | undefined): unknown[] {
  if (!params) return [];
  return params.map((v) => {
    if (v === undefined) return null;
    if (v instanceof Date) return v.toISOString();
    if (v !== null && typeof v === 'object') return JSON.stringify(v);
    return v;
  });
}

/**
 * `INSERT INTO table (cols) VALUES ($1, …), ($n, …)` for many rows, in chunks. Returns how many
 * rows went in. Every row object must have every column (use null).
 */
export async function insertRows(q: Queryable, table: string, columns: readonly string[], rows: readonly Row[]): Promise<number> {
  let done = 0;
  for (let at = 0; at < rows.length; at += INSERT_CHUNK) {
    const chunk = rows.slice(at, at + INSERT_CHUNK);
    const params: unknown[] = [];
    const tuples = chunk.map((row) => {
      const marks = columns.map((c) => {
        params.push(row[c] === undefined ? null : row[c]);
        return `$${params.length}`;
      });
      return `(${marks.join(', ')})`;
    });
    done += await q.execute(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ${tuples.join(', ')}`, params);
  }
  return done;
}

/** `UPDATE table SET col = $n … WHERE key = $1` for one row. Returns whether a row was changed. */
export async function updateRow(q: Queryable, table: string, keyColumn: string, key: unknown, values: Row): Promise<boolean> {
  const cols = Object.keys(values);
  if (!cols.length) return false;
  const params: unknown[] = [key];
  const sets = cols.map((c) => {
    params.push(values[c] === undefined ? null : values[c]);
    return `${c} = $${params.length}`;
  });
  return (await q.execute(`UPDATE ${table} SET ${sets.join(', ')} WHERE ${keyColumn} = $1`, params)) > 0;
}
