/**
 * New keys for a self-hosted site (docs/self-hosting.md, "If a backup or the machine is stolen"). The site has to be stopped.
 *
 *   npx tsx scripts/local-keys.ts --config <site.conf> --rotate [--new-second-steps]
 *
 * It ends every session, every assistant's connection and token, and every link and code that is out. Everybody signs in again with their
 * password and their second step; with --new-second-steps they set that up anew, for whoever has the old keys has the authenticators' too.
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readConfig } from '../services/api/src/disk/config';
import { InUseError, lockFolder, prepareFolder } from '../services/api/src/disk/folder';
import { rotateKeys } from '../services/api/src/disk/rotate';
import { State } from '../services/api/src/disk/state';
import { PgliteDb } from '../services/api/src/db/pglite';
import { PostgresDb } from '../services/api/src/db/postgres';
import { run } from './lib/run.ts';

run(async () => {
  const { values } = parseArgs({ options: { config: { type: 'string' }, rotate: { type: 'boolean' }, 'new-second-steps': { type: 'boolean' } } });
  if (!values.config || !values.rotate) throw new Error('usage: npx tsx scripts/local-keys.ts --config <data folder>/site.conf --rotate [--new-second-steps]');
  const config = readConfig(resolve(values.config));
  const { paths } = prepareFolder(config.dataFolder, config.file);
  let unlock: () => void;
  try {
    unlock = lockFolder(paths);
  } catch (e) {
    throw e instanceof InUseError ? new Error('The site is running. Stop it first: it holds the old keys.') : e;
  }
  const state = new State(paths.state);
  const db = config.databaseUrl ? new PostgresDb(config.databaseUrl) : new PgliteDb({ dataDir: paths.database, durable: true });
  try {
    const { accounts } = await rotateKeys({ paths, state, db }, { secondSteps: values['new-second-steps'] === true, mail: config.smtp !== undefined });
    console.log(`New keys. Every session, every assistant's connection and token and every link that was out has ended; ${accounts} account${accounts === 1 ? '' : 's'} sign${accounts === 1 ? 's' : ''} in again.`);
    if (values['new-second-steps']) console.log(config.smtp ? 'Their second step is a code by email until they choose an app again.' : 'Each sets up an authenticator app at the next sign-in: until then a password is all it takes, so tell them to do it now.');
    else console.log('The authenticator apps still work. If somebody else may have the old keys or a backup, run this again with --new-second-steps.');
    if (config.smtp) console.log('The password of the mail server is in site.conf, and in every backup: change that too.');
    return 0;
  } finally {
    await db.close();
    state.close();
    unlock();
  }
});
