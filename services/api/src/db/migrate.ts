/**
 * The migration runner: applies `db/schema/NNN_name.sql` in order, once each, and records them in
 * `fh.schema_migration`. Running it again changes nothing.
 *
 * The files are plain SQL in the subset PostgreSQL and Aurora DSQL share. The two differences are
 * handled here, so there is one schema and not two:
 *  - DSQL takes one DDL statement per transaction and never DDL with DML, so every statement is
 *    sent on its own (the files are written so that a statement can be repeated);
 *  - DSQL builds every secondary index in the background (`CREATE INDEX ASYNC`); for PostgreSQL
 *    the word ASYNC is dropped, and on DSQL the runner waits for each build to finish.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './types';
import { sqlState } from './types';

export interface Migration {
  version: string;
  name: string;
  checksum: string;
  statements: string[];
}

export const SCHEMA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'db', 'schema');

/**
 * Splits a file into statements at each ';' that ends a line. Comment lines are dropped, except
 * the marker `-- @role <name>` in front of a CREATE ROLE, which is kept as the statement's first line.
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let current: string[] = [];
  for (const raw of sql.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const trimmed = line.trim();
    if (trimmed.startsWith('--') && !trimmed.startsWith('-- @role ')) continue;
    if (!trimmed && !current.length) continue;
    current.push(line);
    if (trimmed.endsWith(';')) {
      out.push(current.join('\n').trim().replace(/;$/, ''));
      current = [];
    }
  }
  if (current.some((l) => l.trim() && !l.trim().startsWith('--'))) throw new Error('A migration ends in a statement without a semicolon.');
  return out;
}

export function readMigrations(dir: string = SCHEMA_DIR): Migration[] {
  const files = readdirSync(dir)
    .filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f))
    .sort();
  const seen = new Set<string>();
  return files.map((file) => {
    const text = readFileSync(join(dir, file), 'utf8');
    const version = file.slice(0, 3);
    if (seen.has(version)) throw new Error(`Two migrations are numbered ${version}.`);
    seen.add(version);
    return { version, name: file.slice(4, -4), checksum: createHash('sha256').update(text).digest('hex'), statements: splitStatements(text) };
  });
}

/** One statement as this database takes it. */
export function forDialect(statement: string, dialect: Db['dialect']): string {
  const sql = statement.replace(/^-- @role [a-z_]+\n/, '');
  return dialect === 'dsql' ? sql : sql.replace(/\bCREATE\s+(UNIQUE\s+)?INDEX\s+ASYNC\b/gi, (_m, unique: string | undefined) => `CREATE ${unique ?? ''}INDEX`);
}

const isGrant = (statement: string) => /^(GRANT|REVOKE)\s/i.test(statement.replace(/^-- @role [a-z_]+\n/, '').trim());

export interface MigrateResult {
  applied: string[];
  skipped: string[];
  /** Index builds DSQL was asked to wait for. */
  indexJobs: number;
}

export interface MigrateOptions {
  dir?: string;
  log?: (line: string) => void;
  /** Read and compare only: lists what would be applied. */
  dryRun?: boolean;
  /**
   * False: the statements that make the functions' database roles and give them their rights are left out. A self-hosted site
   * signs in as the owner of its database and has no use for them (and that owner may not be allowed to make roles).
   */
  roles?: boolean;
  /** Only these versions: what a record brought from elsewhere was written with (db/load.ts). */
  only?: ReadonlySet<string>;
}

async function appliedVersions(db: Db): Promise<Map<string, string>> {
  try {
    const rows = await db.query<{ version: string; checksum: string }>('SELECT version, checksum FROM fh.schema_migration');
    return new Map(rows.map((r) => [r.version, r.checksum]));
  } catch (e) {
    // the very first run: no schema, or no table yet
    if (sqlState(e) === '42P01' || sqlState(e) === '3F000') return new Map();
    throw e;
  }
}

async function roleExists(db: Db, role: string): Promise<boolean> {
  return (await db.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).length > 0;
}

export async function migrate(db: Db, opts: MigrateOptions = {}): Promise<MigrateResult> {
  const log = opts.log ?? (() => undefined);
  const migrations = readMigrations(opts.dir).filter((m) => !opts.only || opts.only.has(m.version));
  const forRoles = (statement: string) => opts.roles === false && (isGrant(statement) || statement.startsWith('-- @role '));
  const done = await appliedVersions(db);
  const result: MigrateResult = { applied: [], skipped: [], indexJobs: 0 };

  for (const m of migrations) {
    const label = `${m.version}_${m.name}`;
    const was = done.get(m.version);
    if (was !== undefined) {
      if (was !== m.checksum) log(`warning: ${label} has changed since it was applied; it is not applied again. Add a new migration instead.`);
      result.skipped.push(label);
      continue;
    }
    if (opts.dryRun) {
      log(`would apply ${label} (${m.statements.length} statements)`);
      result.applied.push(label);
      continue;
    }
    log(`applying ${label} (${m.statements.length} statements)`);
    for (const statement of m.statements) {
      if (forRoles(statement)) continue;
      const role = /^-- @role ([a-z_]+)\n/.exec(statement)?.[1];
      if (role && (await roleExists(db, role))) continue;
      const rows = await db.query<{ job_id?: string }>(forDialect(statement, db.dialect));
      // DSQL answers CREATE INDEX ASYNC with the id of the build job
      const job = db.dialect === 'dsql' && /\bINDEX\s+ASYNC\b/i.test(statement) ? rows[0]?.job_id : undefined;
      if (typeof job === 'string') {
        if (!/^[a-z0-9]{8,64}$/.test(job)) throw new Error('Unexpected index job id.');
        await db.query(`CALL sys.wait_for_job('${job}')`);
        result.indexJobs++;
      }
    }
    await db.execute('INSERT INTO fh.schema_migration (version, name, checksum) VALUES ($1, $2, $3)', [m.version, m.name, m.checksum]);
    result.applied.push(label);
  }

  // Privileges are granted on the tables that exist when GRANT runs, so they are granted again
  // whenever a migration has added some.
  if (result.applied.length && !opts.dryRun && opts.roles !== false) {
    for (const m of migrations) for (const statement of m.statements) if (isGrant(statement)) await db.query(forDialect(statement, db.dialect));
  }
  return result;
}

/** DSQL only: lets an IAM role sign in as a database role (`dsql:DbConnect`). Idempotent. */
export async function mapIamRole(db: Db, databaseRole: string, iamRoleArn: string): Promise<'mapped' | 'already'> {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(databaseRole)) throw new Error('Not a database role name.');
  if (!/^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/.test(iamRoleArn)) throw new Error('Not an IAM role ARN.');
  const have = await db.query('SELECT 1 FROM sys.iam_pg_role_mappings WHERE pg_role_name = $1 AND arn = $2', [databaseRole, iamRoleArn]);
  if (have.length) return 'already';
  // AWS IAM GRANT takes no parameters; both values were checked against strict patterns above
  await db.query(`AWS IAM GRANT ${databaseRole} TO '${iamRoleArn}'`);
  return 'mapped';
}
