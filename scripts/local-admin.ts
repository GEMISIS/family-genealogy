/**
 * Accounts of a self-hosted site, from the machine it runs on (docs/self-hosting.md). The site may be running or not.
 *
 *   npx tsx scripts/local-admin.ts --config <site.conf> you@example.org
 *       makes an administrator: with this the first one comes to be
 *   npx tsx scripts/local-admin.ts --config <site.conf> kin@example.org --reset-password [--new-second-step]
 *       a temporary password for somebody who forgot theirs, on a site without mail; --new-second-step also forgets the
 *       authenticator app they had (a lost phone)
 *
 * The password is shown once, here, and works for a day. It is written to no log and no file, so this refuses to run
 * where its output goes into one (`--password-file <new file>` when that is what you want: readable by you alone).
 */
import { randomInt } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { asEmail } from '../services/api/src/core/validate';
import { registrationCode } from '../services/api/src/core/registration-code';
import { forgetRegistration } from '../services/api/src/core/pending-registration';
import { endIdTokens } from '../services/api/src/core/session';
import { readConfig } from '../services/api/src/disk/config';
import { prepareFolder } from '../services/api/src/disk/folder';
import { SqliteKV } from '../services/api/src/disk/kv';
import { accountsOf } from '../services/api/src/disk/site';
import { State } from '../services/api/src/disk/state';
import { run } from './lib/run.ts';

run(async () => {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { config: { type: 'string' }, 'reset-password': { type: 'boolean' }, 'new-second-step': { type: 'boolean' }, 'password-file': { type: 'string' } } });
  const email = asEmail(positionals[0]);
  if (!values.config || !email || positionals.length !== 1) throw new Error('usage: npx tsx scripts/local-admin.ts --config <data folder>/site.conf <email address> [--reset-password [--new-second-step]] [--password-file <file>]');
  if (values['new-second-step'] && !values['reset-password']) throw new Error('--new-second-step goes with --reset-password');
  if (!process.stdout.isTTY && !values['password-file']) throw new Error('the password would go into a file or a log, not onto a screen. Run this in a terminal, or say --password-file <new file>.');
  const config = readConfig(resolve(values.config));
  const { paths } = prepareFolder(config.dataFolder, config.file);
  const state = new State(paths.state);
  try {
    // two of the site's codes with something between: long, and still possible to type
    const password = `${registrationCode()}${'-_.'[randomInt(3)]}${registrationCode()}`;
    const accounts = accountsOf(paths, state, { emailCodes: config.smtp !== undefined });
    const user = values['reset-password'] ? accounts.lendPassword(email, password, { secondStep: values['new-second-step'] === true }) : accounts.makeUser({ email, password, temporary: true, admin: true });
    if (!user) throw new Error(values['reset-password'] ? 'nobody has that address' : 'somebody has that address already (--reset-password gives them a new password; who is an administrator is changed on the site)');
    // a registration somebody began at this address has nothing to do with this account
    await forgetRegistration(new SqliteKV(state), email);
    // (and the hour their open pages would have had left)
    if (values['reset-password']) await endIdTokens(new SqliteKV(state), user.sub, Date.now());
    if (values['password-file']) writeFileSync(resolve(values['password-file']), `${password}\n`, { mode: 0o600, flag: 'wx' });
    console.log(
      [
        values['reset-password'] ? `A temporary password for ${email}. They have been signed out everywhere.` : `${email} is an administrator of ${config.title}.`,
        '',
        `  temporary password   ${values['password-file'] ? `in ${resolve(values['password-file'])}` : password}`,
        '',
        'It is shown this once and works for a day. Next:',
        `  1. open ${config.origin}/login and sign in with it`,
        '  2. choose a password of your own',
        config.smtp ? '  3. type in the code that is emailed, and say how to sign in from now on' : '  3. scan the square code with an authenticator app on a phone, and type in what it shows',
      ].join('\n'),
    );
    return 0;
  } finally {
    state.close();
  }
});
