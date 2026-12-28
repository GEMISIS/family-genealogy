/**
 * Aurora DSQL through node-postgres.
 *
 *  - Sign-in is IAM: the password of every new connection is a token signed for this cluster and
 *    this role (`dsql:DbConnect`; tokens last 15 minutes and are needed only while connecting), so
 *    there is no secret to store. `user` is a database role mapped to the function's IAM role
 *    (db/schema/003_roles.sql), never `admin`, except in the migration script.
 *  - TLS is required by the service; the certificate is checked against Amazon's roots, which
 *    Node already trusts.
 *  - The pool lives in the module, so a warm Lambda reuses its connection. It is small on purpose:
 *    one function instance serves one request at a time. DSQL closes a connection after an hour;
 *    the pool retires them a little earlier and opens a new one with a fresh token.
 *  - A transaction that loses to another one (SQLSTATE 40001) is run again with backoff (types.ts).
 */
import { DsqlSigner } from '@aws-sdk/dsql-signer';
import pg from 'pg';
import type { Db, Queryable, Row } from './types';
import { withRetry } from './types';
import { wrap } from './postgres';

export interface DsqlOptions {
  /** `<cluster id>.dsql.<region>.on.aws` */
  endpoint: string;
  region: string;
  /** Database role to sign in as. */
  user: string;
  /** Largest number of connections this process opens (default 2). */
  max?: number;
  /** Replaces the IAM token (the migration script signs with the operator's profile). */
  token?: () => Promise<string>;
  onRetry?: (attempt: number) => void;
}

/** Connections are replaced before DSQL's own limit of 60 minutes. */
const MAX_LIFETIME_SECONDS = 50 * 60;

export class DsqlDb implements Db {
  readonly dialect = 'dsql' as const;
  private readonly pool: pg.Pool;
  private readonly direct: Queryable;

  constructor(private readonly options: DsqlOptions) {
    const signer = new DsqlSigner({ hostname: options.endpoint, region: options.region });
    const token = options.token ?? (() => (options.user === 'admin' ? signer.getDbConnectAdminAuthToken() : signer.getDbConnectAuthToken()));
    this.pool = new pg.Pool({
      host: options.endpoint,
      port: 5432,
      database: 'postgres',
      user: options.user,
      // called for every new connection: a token is only good for connecting, and only for minutes
      password: token,
      ssl: { rejectUnauthorized: true, servername: options.endpoint },
      max: options.max ?? 2,
      idleTimeoutMillis: 60_000,
      connectionTimeoutMillis: 10_000,
      maxLifetimeSeconds: MAX_LIFETIME_SECONDS,
    });
    // an idle connection the service closed must not take the process down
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
      let broken = false;
      try {
        await client.query('BEGIN');
        const result = await fn(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (e) {
        try {
          await client.query('ROLLBACK');
        } catch {
          broken = true;
        }
        throw e;
      } finally {
        client.release(broken);
      }
    }, this.options.onRetry);
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}
