// What scripts/create-account.ts reads and does, kept apart so that scripts/create-account.test.ts can drive it with no AWS:
// "run the AWS CLI" is an argument.
import { ADMINS_GROUP, Refusal, UsageError } from './admins.ts';
import { parseArgs } from './common.ts';
import type { RunAws } from './common.ts';

export const USAGE = 'usage: npx tsx scripts/create-account.ts <email> [--person <person id>] [--given <name>] [--family <name>] [--admin]';

export interface NewAccount {
  /** Lower case, checked. */
  email: string;
  /** Empty when it was not given, as are the names. */
  personId: string;
  given: string;
  family: string;
  admin: boolean;
}

/**
 * Throws UsageError for a line that does not say plainly what to make, `--admin` with a value and `--person` without
 * one included: an account made without what was asked for looks like one that has it. Refusal for a value that is no good.
 */
export function readNewAccount(argv: readonly string[]): NewAccount {
  const { flags, positional } = parseArgs(argv);
  const text = (name: string): string => {
    const v = flags[name];
    if (v === undefined) return '';
    if (typeof v !== 'string' || !v.trim()) throw new UsageError(USAGE);
    return v.trim();
  };
  const email = String(positional[0] ?? '').trim().toLowerCase();
  if (!email || positional.length !== 1 || Object.keys(flags).some((k) => !['person', 'given', 'family', 'admin'].includes(k))) throw new UsageError(USAGE);
  if (flags.admin !== undefined && flags.admin !== true) throw new UsageError(USAGE);
  const account = { email, personId: text('person'), given: text('given'), family: text('family'), admin: flags.admin === true };
  // Strict on purpose: these go into AWS CLI arguments.
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) || email.length > 254) throw new Refusal(`"${email}" is not an email address`);
  if (account.personId && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(account.personId)) throw new Refusal(`"${account.personId}" is not a person id`);
  for (const name of [account.given, account.family]) if (name.length > 80 || /[<>,=]/.test(name)) throw new Refusal('names are plain text of at most 80 characters');
  return account;
}

/**
 * Makes the user in the pool, as "Create user" in the Cognito console does, and says what was done and what comes next.
 * The database is not touched: the site makes the account's row at the first sign-in, so this works on a site with
 * nobody in it, and can be run again. An address that is in the pool already is not an error: one that never signed in is
 * sent a new temporary password (each works for a day), and `--admin` is done for either.
 */
export function makeAccount(account: NewAccount, pool: string, site: string, run: RunAws): string[] {
  const { email, personId, given, family, admin } = account;
  const attributes = [`Name=email,Value=${email}`, 'Name=email_verified,Value=true'];
  if (given) attributes.push(`Name=given_name,Value=${given}`);
  if (family) attributes.push(`Name=family_name,Value=${family}`);
  // who this is in the tree: only an administrator can set it (the app client cannot read or write it)
  if (personId) attributes.push(`Name=custom:person_id,Value=${personId}`);
  const create = ['cognito-idp', 'admin-create-user', '--user-pool-id', pool, '--username', email, '--desired-delivery-mediums', 'EMAIL'];

  const lines: string[] = [];
  let signsIn = false;
  try {
    run([...create, '--user-attributes', ...attributes]);
    lines.push(`made       an account for ${email}`);
  } catch (e) {
    if (!/UsernameExistsException/.test(e instanceof Error ? e.message : String(e))) throw e;
    const status = (JSON.parse(run(['cognito-idp', 'admin-get-user', '--user-pool-id', pool, '--username', email])) as { UserStatus?: string }).UserStatus;
    signsIn = status !== 'FORCE_CHANGE_PASSWORD';
    if (personId || given || family) run(['cognito-idp', 'admin-update-user-attributes', '--user-pool-id', pool, '--username', email, '--user-attributes', ...attributes]);
    if (!signsIn) run([...create, '--message-action', 'RESEND']);
    lines.push(signsIn ? `found      ${email} has an account already: nothing was sent` : `found      ${email} was made before and has not signed in yet`);
  }
  if (!signsIn) lines.push('emailed    a temporary password, which works for one day (look in the spam folder too; run this again for a new one)');
  if (admin) {
    run(['cognito-idp', 'admin-add-user-to-group', '--user-pool-id', pool, '--username', email, '--group-name', ADMINS_GROUP]);
    lines.push(`added      to the ${ADMINS_GROUP} group: an administrator`);
  }

  lines.push('', 'What comes next:');
  const steps = signsIn
    ? [`Sign in at ${site}/login (sign out first if you are signed in: the rights come with a new sign-in).`]
    : [
        `Sign in at ${site}/login with ${email} and the temporary password. The site asks for a password of your own.`,
        'The second step: type in the code the site emails you or, while its mail does not go out from your own domain, scan the picture with an authenticator app and type the six digits it shows.',
        personId
          ? `Say whether you are ${personId}: the site shows that person and asks.`
          : admin
            ? 'Say who you are in the tree. While there is nobody in it, the site asks you to add yourself, and the tree starts with you.'
            : 'Say who they are in the tree: they look for themselves at their first sign-in, or an administrator links them.',
      ];
  steps.forEach((x, i) => lines.push(`  ${i + 1}. ${x}`));
  if (admin && !signsIn) lines.push('', 'If signing in answers "Something went wrong", the database has no tables yet: npx tsx scripts/db-migrate.ts');
  return lines;
}
