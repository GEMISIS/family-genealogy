/**
 * Brings a site from AWS to a self-hosted one (docs/self-hosting.md, "Moving"): into a data folder that has a site.conf and
 * nothing else yet.
 *
 *   npx tsx scripts/local-import.ts --config <site.conf> --record <folder> [--data <folder>] [--archive <folder>]
 *
 *   --record    an export of the database: the folder with manifest.json and the .ndjson files (scripts/db-export.ts --to)
 *   --data      a copy of the data bucket (media/, uploads/)
 *   --archive   a copy of the archive bucket (sources/, cache/, web/)
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readConfig } from '../services/api/src/disk/config';
import { lockFolder, prepareFolder } from '../services/api/src/disk/folder';
import { importSite } from '../services/api/src/disk/import';
import { accountsOf } from '../services/api/src/disk/site';
import { State } from '../services/api/src/disk/state';
import { PgliteDb } from '../services/api/src/db/pglite';
import { PostgresDb } from '../services/api/src/db/postgres';
import { run } from './lib/run.ts';

run(async () => {
  const { values } = parseArgs({ options: { config: { type: 'string' }, record: { type: 'string' }, data: { type: 'string' }, archive: { type: 'string' } } });
  if (!values.config || !values.record) throw new Error('usage: npx tsx scripts/local-import.ts --config <site.conf> --record <folder> [--data <folder>] [--archive <folder>]');
  const config = readConfig(resolve(values.config));
  const { paths } = prepareFolder(config.dataFolder, config.file);
  const unlock = lockFolder(paths);
  const state = new State(paths.state);
  const db = config.databaseUrl ? new PostgresDb(config.databaseUrl) : new PgliteDb({ dataDir: paths.database, durable: true });
  try {
    const auth = accountsOf(paths, state, { emailCodes: config.smtp !== undefined });
    const r = await importSite({ db, auth, paths, mail: config.smtp !== undefined }, { record: resolve(values.record), ...(values.data ? { data: resolve(values.data) } : {}), ...(values.archive ? { archive: resolve(values.archive) } : {}) }, Date.now(), (l) => console.log(l));
    console.log(`brought over: ${r.tables.person ?? 0} people, ${r.tables.source ?? 0} sources, ${r.files.data} pictures and attachments, ${r.files.archive} saved copies${r.left ? ` (${r.left} other files of the copies were left)` : ''}`);
    if (r.migrated.length) console.log(`the record was brought up to date: ${r.migrated.join(', ')}`);
    console.log(`\n${r.accounts.length} account${r.accounts.length === 1 ? '' : 's'}, none of which has a password yet (Cognito does not give them out). Begin with an administrator:`);
    for (const a of r.accounts.filter((x) => x.admin && !x.disabled)) console.log(`  npx tsx scripts/local-admin.ts --config ${config.file} ${a.email} --reset-password`);
    console.log(config.smtp ? 'Then help the others on the site: Admin → Accounts → Manage → Help them sign in again. Each gets an email.' : 'Then do the same for each of the others, and tell them their temporary password.');
    return 0;
  } finally {
    await db.close();
    state.close();
    unlock();
  }
});
