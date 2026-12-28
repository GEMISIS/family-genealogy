/**
 * `state/state.sqlite` in the data folder: the accounts, and everything that expires by itself (sessions' marks, counters,
 * assistants' connections and tokens, sign-ins under way). One SQLite file, through Node's own `node:sqlite`.
 *
 * Every statement is synchronous, so within this process nothing comes between the reading and the writing of one call;
 * a transaction makes the same true towards the scripts beside it (scripts/local-*.ts), which may open the file while the site
 * runs. Write-ahead log, and flushed at every commit: what was answered is still so after the power fails.
 */
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS kv (pk TEXT NOT NULL, sk TEXT NOT NULL, ttl INTEGER, gsi1pk TEXT, gsi1sk TEXT, item TEXT NOT NULL, PRIMARY KEY (pk, sk)) WITHOUT ROWID, STRICT`,
  'CREATE INDEX IF NOT EXISTS kv_gsi1 ON kv (gsi1pk, gsi1sk) WHERE gsi1pk IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS kv_ttl ON kv (ttl) WHERE ttl IS NOT NULL',
  'CREATE TABLE IF NOT EXISTS auth_user (sub TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, made TEXT NOT NULL, body TEXT NOT NULL) STRICT',
  'CREATE TABLE IF NOT EXISTS auth_session (hash TEXT PRIMARY KEY, sub TEXT NOT NULL, auth_time INTEGER NOT NULL, until INTEGER NOT NULL) STRICT',
  'CREATE INDEX IF NOT EXISTS auth_session_sub ON auth_session (sub)',
  'CREATE TABLE IF NOT EXISTS auth_signin (hash TEXT PRIMARY KEY, sub TEXT NOT NULL, until INTEGER NOT NULL, body TEXT NOT NULL) STRICT',
  'CREATE INDEX IF NOT EXISTS auth_signin_sub ON auth_signin (sub)',
  'CREATE TABLE IF NOT EXISTS auth_place (sub TEXT NOT NULL, place TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (sub, place)) STRICT',
  'CREATE TABLE IF NOT EXISTS auth_count (name TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL) STRICT',
  // which key the hidden values are hidden with (identity/keys.ts `Hider.name`)
  'CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT',
  // what a script beside the running site asks of it (jobs.ts)
  'CREATE TABLE IF NOT EXISTS request (id TEXT PRIMARY KEY, kind TEXT NOT NULL, arg TEXT NOT NULL, asked INTEGER NOT NULL, state TEXT NOT NULL, answer TEXT) STRICT',
];
/** Raised with every change of the tables above that needs more than `IF NOT EXISTS`. */
const VERSION = 1;

export type Value = string | number | null;

export class State {
  readonly db: DatabaseSync;
  private readonly prepared = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  private depth = 0;

  constructor(readonly file: string) {
    this.db = new DatabaseSync(file, { timeout: 5000 });
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = FULL');
    // what is deleted is written over, so that a copy of the file does not hold it still
    this.db.exec('PRAGMA secure_delete = ON');
    const { user_version: version } = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version > VERSION) throw new Error(`${file} was written by a newer version of the site. Update the site, or restore a backup from before.`);
    this.tx(() => {
      for (const s of SCHEMA) this.db.exec(s);
      if (version !== VERSION) this.db.exec(`PRAGMA user_version = ${VERSION}`);
    });
  }

  private statement(sql: string): ReturnType<DatabaseSync['prepare']> {
    let s = this.prepared.get(sql);
    if (!s) this.prepared.set(sql, (s = this.db.prepare(sql)));
    return s;
  }
  get<T>(sql: string, ...values: Value[]): T | undefined {
    return this.statement(sql).get(...values) as T | undefined;
  }
  all<T>(sql: string, ...values: Value[]): T[] {
    return this.statement(sql).all(...values) as T[];
  }
  /** The number of rows changed. */
  run(sql: string, ...values: Value[]): number {
    return Number(this.statement(sql).run(...values).changes);
  }

  /** All of it or none; one inside another is part of the outer one. */
  tx<T>(run: () => T): T {
    if (this.depth > 0) return run();
    // (IMMEDIATE: the right to write is had before anything is read, so nothing read here is out of date when it is written)
    this.db.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const out = run();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth--;
    }
  }

  close(): void {
    if (!this.db.isOpen) return;
    this.prepared.clear();
    this.db.close();
  }
}
