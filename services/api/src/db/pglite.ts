/**
 * PostgreSQL in this process (PGlite): what `npm test` and the local dev server run on, behind the
 * same `Db` interface as Aurora DSQL. One connection, so transactions run one after another; a
 * second `tx` waits for the first.
 */
import { PGlite } from '@electric-sql/pglite';
import type { Db, Queryable, Row } from './types';
import { bind, withRetry } from './types';

interface Runner {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows?: number }>;
}

function queryable(run: () => Runner | Promise<Runner>): Queryable {
  return {
    async query<T extends Row = Row>(sql: string, params?: readonly unknown[]): Promise<T[]> {
      return (await (await run()).query<T>(sql, bind(params))).rows;
    },
    async execute(sql: string, params?: readonly unknown[]): Promise<number> {
      return (await (await run()).query(sql, bind(params))).affectedRows ?? 0;
    },
  };
}

export interface PgliteOptions {
  /** A data directory dumped by `snapshot()` (a migrated, perhaps seeded database), or how to get one: starts in a tenth of the time. */
  from?: Blob | File | (() => Promise<Blob | File>);
  /** A folder to keep the database in between runs. Default: memory only. */
  dataDir?: string;
  /** Runs once, before the first query (migrations, seeding). */
  prepare?: (db: Db) => Promise<void>;
}

export class PgliteDb implements Db {
  readonly dialect = 'postgres' as const;
  private pg: PGlite | null = null;
  private starting: Promise<PGlite> | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly direct: Queryable;

  constructor(private readonly options: PgliteOptions = {}) {
    this.direct = queryable(() => this.ready());
  }

  /** Starts the database on first use, so creating a `PgliteDb` costs nothing and needs no await. */
  private ready(): Promise<PGlite> {
    if (this.pg) return Promise.resolve(this.pg);
    this.starting ??= (async () => {
      const from = typeof this.options.from === 'function' ? await this.options.from() : this.options.from;
      const pg = new PGlite({ dataDir: this.options.dataDir, loadDataDir: from });
      await pg.waitReady;
      this.pg = pg;
      if (this.options.prepare) await this.options.prepare(this.unprepared());
      return pg;
    })();
    return this.starting;
  }

  /** This database as `prepare` sees it: usable before `ready` has resolved. */
  private unprepared(): Db {
    const pg = this.pg as PGlite;
    const direct = queryable(() => pg);
    return {
      dialect: 'postgres',
      query: direct.query,
      execute: direct.execute,
      tx: (fn) => pg.transaction((t) => fn(queryable(() => t))) as Promise<never>,
      close: async () => undefined,
    };
  }

  query<T extends Row = Row>(sql: string, params?: readonly unknown[]): Promise<T[]> {
    return this.direct.query<T>(sql, params);
  }

  execute(sql: string, params?: readonly unknown[]): Promise<number> {
    return this.direct.execute(sql, params);
  }

  tx<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    // one at a time: PGlite has a single session, and a transaction must not see another's statements
    const run = async (): Promise<T> => {
      const pg = await this.ready();
      return withRetry(() => pg.transaction((t) => fn(queryable(() => t))) as Promise<T>);
    };
    const next = this.tail.then(run, run);
    this.tail = next.catch(() => undefined);
    return next;
  }

  /** The whole database as one file, to start copies from (`new PgliteDb({ from })`). */
  async snapshot(): Promise<Blob | File> {
    return (await this.ready()).dumpDataDir('none');
  }

  async close(): Promise<void> {
    const pg = this.pg ?? (this.starting ? await this.starting.catch(() => null) : null);
    this.pg = null;
    this.starting = null;
    if (pg && !pg.closed) await pg.close();
  }
}
