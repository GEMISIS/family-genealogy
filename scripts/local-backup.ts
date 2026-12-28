/**
 * Backups of a self-hosted site (docs/self-hosting.md). No AWS.
 *
 *   npx tsx scripts/local-backup.ts --config <site.conf> --to <folder> [--keep 14]
 *       a new backup, one encrypted file, while the site runs or while it does not; the newest 14 stay
 *   npx tsx scripts/local-backup.ts --check <backup>
 *       reads a backup to its end and says whether it is whole
 *   npx tsx scripts/local-backup.ts --restore <backup> --to <new folder> [--database <postgresql://…>]
 *       makes a site from a backup, in a folder that is empty or not there yet
 *   npx tsx scripts/local-backup.ts --open <backup or nightly export> --to <new folder>
 *       takes one apart into plain files, to read them
 *
 * The passphrase is asked for, or read from the first line of a file: BACKUP_PASSPHRASE_FILE in site.conf, or --passphrase-file <file>. It
 * is never part of the command, where other users of the machine could see it. --unencrypted makes a folder of plain files.
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkBackup, makeBackup, openInto, restoreBackup } from '../services/api/src/disk/backup';
import { readConfig } from '../services/api/src/disk/config';
import { InUseError, lockFolder, prepareFolder } from '../services/api/src/disk/folder';
import { askSite } from '../services/api/src/disk/jobs';
import { readPassphrase } from '../services/api/src/disk/passphrase';
import { isSealed, newSealKey } from '../services/api/src/disk/seal';
import { State } from '../services/api/src/disk/state';
import { PgliteDb } from '../services/api/src/db/pglite';
import { PostgresDb } from '../services/api/src/db/postgres';
import { askPassphrase } from './lib/passphrase.ts';
import { run } from './lib/run.ts';

const USAGE = 'usage: --config <site.conf> --to <folder> [--keep <n>] [--unencrypted]  |  --check <backup>  |  --restore <backup> --to <new folder> [--database <postgresql://…>]  |  --open <file> --to <new folder>     (and --passphrase-file <file>)';

run(async () => {
  const { values } = parseArgs({ options: { config: { type: 'string' }, to: { type: 'string' }, keep: { type: 'string' }, check: { type: 'string' }, restore: { type: 'string' }, open: { type: 'string' }, database: { type: 'string' }, 'passphrase-file': { type: 'string' }, unencrypted: { type: 'boolean' } } });
  const fromFile = values['passphrase-file'];
  /** The passphrase of a backup there is; nothing for one that is not encrypted. */
  const opening = async (path: string): Promise<string | undefined> => (!(await isSealed(path)) ? undefined : fromFile ? readPassphrase(resolve(fromFile)) : askPassphrase(false));

  if (values.check) {
    const path = resolve(values.check), m = await checkBackup(path, await opening(path));
    console.log(`whole: the backup of ${m.made}, ${Object.keys(m.files).length} files, ${m.tables.person ?? 0} people`);
    return 0;
  }
  if (values.restore && values.to) {
    const path = resolve(values.restore);
    const r = await restoreBackup(path, values.to, { passphrase: await opening(path), databaseUrl: values.database, log: (l) => console.log(l) });
    console.log(`restored: ${r.tables.person ?? 0} people, ${r.tables.account ?? 0} accounts, ${r.files} files, in ${resolve(values.to)}`);
    if (r.migrated.length) console.log(`the record was brought up to date: ${r.migrated.join(', ')}`);
    console.log(`Look through ${resolve(values.to)}/site.conf (address, port), then: npm run serve -- --config ${resolve(values.to)}/site.conf`);
    return 0;
  }
  if (values.open && values.to) {
    const path = resolve(values.open);
    console.log(`${await openInto(path, values.to, await opening(path))} files in ${resolve(values.to)}, not encrypted: delete them when you have read them.`);
    return 0;
  }
  if (!values.config || !values.to) throw new Error(USAGE);
  const keep = values.keep === undefined ? undefined : Number(values.keep);
  if (keep !== undefined && (!Number.isInteger(keep) || keep < 1)) throw new Error('--keep is a number of backups, 1 or more');
  const config = readConfig(resolve(values.config));
  if (values.unencrypted) console.error('\n!!! This backup is NOT encrypted. Whoever can read it has the whole family record, can sign in as an administrator with the keys in it, and has the password of the mail server.\n');
  const file = fromFile ? resolve(fromFile) : config.passphraseFile;
  const seal = values.unencrypted ? null : await newSealKey(file ? readPassphrase(file) : await askPassphrase(true));
  const { paths } = prepareFolder(config.dataFolder, config.file);
  const state = new State(paths.state);
  try {
    let unlock: (() => void) | undefined;
    try {
      unlock = lockFolder(paths);
    } catch (e) {
      if (!(e instanceof InUseError)) throw e;
    }
    if (!unlock) {
      // The site is running, and it alone can read its database: it makes the backup itself. It is told the key of this one file, not the passphrase.
      console.log(`backup made: ${await askSite(state, 'backup', JSON.stringify({ to: resolve(values.to), keep, seal }))}`);
      return 0;
    }
    const db = config.databaseUrl ? new PostgresDb(config.databaseUrl) : new PgliteDb({ dataDir: paths.database, durable: true });
    try {
      console.log(`backup made: ${await makeBackup({ db, state, paths, configFile: config.file }, values.to, seal, keep)}`);
    } finally {
      await db.close();
      unlock();
    }
    return 0;
  } finally {
    state.close();
  }
});
