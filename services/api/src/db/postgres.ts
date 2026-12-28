/**
 * node-postgres: what the service's two PostgreSQL connections share, and the one to an ordinary server, which a
 * self-hosted site may use in place of the database in its own process (docs/self-hosting.md). Nothing of AWS here.
 */
import pg from 'pg';
import type { Db, Queryable, Row } from './types';
import { bind, withRetry } from './types';

// bigint columns (byte counts, the tree version) are far below 2^53: read them as numbers, like PGlite does
pg.types.setTypeParser(20, (v: string) => Number(v));

export function wrap(client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }> }): Queryable {
  return {
    async query<T extends Row = Row>(sql: string, params?: readonly unknown[]): Promise<T[]> {
      return (await client.query(sql, bind(params))).rows as T[];
    },
    async execute(sql: string, params?: readonly unknown[]): Promise<number> {
      return (await client.query(sql, bind(params))).rowCount ?? 0;
    },
  };
}

/** An ordinary PostgreSQL server, 14 or newer. TLS as the address asks for it (`?sslmode=verify-full`). */
export class PostgresDb implements Db {
  readonly dialect = 'postgres' as const;
  private readonly pool: pg.Pool;
  private readonly direct: Queryable;

  constructor(connectionString: string, max = 2) {
    this.pool = new pg.Pool({ connectionString, max, connectionTimeoutMillis: 10_000 });
    this.pool.on('error', () => undefined);
    this.direct = wrap(this.pool);
  }

  query<T extends Row = Row>(sql: string, params?: readonly unknown[]): Promise<T[]> {
    return this.direct.query<T>(sql, params);
  }

  execute(sql: string, params?: readonly unknown[]): Promise<number> {
    return this.direct.execute(sql, params);
  }

  tx<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    return withRetry(async () => {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        const result = await fn(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw e;
      } finally {
        client.release();
      }
    });
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}
