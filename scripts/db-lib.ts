/** Shared by the database scripts (scripts/db-*.ts, scripts/import-*.ts). */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DsqlDb } from '../services/api/src/db/pg';
import { PgliteDb } from '../services/api/src/db/pglite';
import type { PlaceResolver } from '../services/api/src/db/records';
import type { Db } from '../services/api/src/db/types';
import { need, runAwsCli, setup } from './lib/common.ts';
import type { DeployConfig, StackOutputs } from './lib/common.ts';

export const REPO_ROOT = join(import.meta.dirname, '..');

/**
 * The research tools' place resolver (tools/places), which knows the family's own gazetteer. It is
 * used to give the death, burial and home places a modern country and region. When the tools are
 * not there, or do not load, the import still works: those places simply carry no country.
 */
export async function loadPlaceResolver(): Promise<PlaceResolver | undefined> {
  for (const name of ['places.ts', 'places.js']) {
    const file = join(REPO_ROOT, 'tools', name);
    if (!existsSync(file)) continue;
    try {
      const mod = (await import(pathToFileURL(file).href)) as { resolvePlace?: (place: string, year?: number | null) => { cc?: string; rg?: string } | null; default?: { resolvePlace?: (place: string, year?: number | null) => { cc?: string; rg?: string } | null } };
      const resolvePlace = mod.resolvePlace ?? mod.default?.resolvePlace;
      if (typeof resolvePlace !== 'function') continue;
      return (place, year) => {
        try {
          const r = resolvePlace(place, year ?? undefined);
          return r && typeof r.cc === 'string' && r.cc ? { cc: r.cc, rg: typeof r.rg === 'string' ? r.rg : '' } : null;
        } catch {
          return null;
        }
      };
    } catch {
      // try the next spelling
    }
  }
  return undefined;
}

export interface Flags {
  flags: Record<string, string | true>;
  positional: string[];
}

/** `--name value`, `--name=value` and bare `--name`. */
export function parseFlags(argv: readonly string[]): Flags {
  const flags: Record<string, string | true> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags[a.slice(2)] = argv[++i];
    else flags[a.slice(2)] = true;
  }
  return { flags, positional };
}

// --- connecting ---------------------------------------------------------------------------------


export interface Connection {
  db: Db;
  /** Where it points, for the first line a script prints. */
  where: string;
  /** Present for the deployed database: the checked deployment settings and the stack's outputs. */
  config?: DeployConfig;
  outputs?: StackOutputs;
}

/**
 * The database a script works on.
 *
 *  - `--local <dir>`: PostgreSQL in this process (PGlite) kept in that folder. Nothing leaves the
 *    machine; for trying a migration or an import before the real one.
 *  - otherwise the deployed Aurora DSQL cluster, as the `admin` role: the cluster endpoint comes
 *    from the stack outputs, and the sign-in token is made by the AWS CLI with the profile named
 *    in infra/config.json (after the same account guard every operator script goes through). The
 *    operator's identity needs `dsql:DbConnectAdmin` on the cluster.
 */
export function connect(flags: Record<string, string | true>): Connection {
  if (typeof flags.local === 'string') return { db: new PgliteDb({ dataDir: flags.local }), where: `local database in ${flags.local}` };
  const { config, outputs } = setup();
  const endpoint = need(outputs, 'DbEndpoint');
  return { db: deployedDb(config, endpoint), where: `Aurora DSQL cluster ${endpoint}`, config, outputs };
}

/** The deployed cluster, for a script that has been through `setup` already. */
export function deployedDb(config: DeployConfig, endpoint: string): Db {
  return new DsqlDb({
    endpoint,
    region: config.region,
    user: 'admin',
    max: 1,
    // a fresh token for each connection; it is only needed while connecting
    token: async () => runAwsCli(['dsql', 'generate-db-connect-admin-auth-token', '--hostname', endpoint, '--expires-in', '900', '--profile', config.awsProfile, '--region', config.region]).trim(),
  });
}

/** Runs a script's main function, prints what went wrong in one line, and closes the database. */
export function run(main: () => Promise<number | void>): void {
  main().then(
    (code) => process.exit(code ?? 0),
    (e: unknown) => {
      console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
}
