// The decision behind scripts/make-admin.ts: who is in the user pool's `admins` group. It takes "run
// the AWS CLI" as an argument, so scripts/make-admin.test.ts can drive it with canned answers and no AWS.
//
// Admin rights are membership of that group and nothing else: the API reads it from the verified ID
// token on every request (`account.role` in the database is a copy for display that the API keeps).
// So this changes the group and nothing more: no database, no DynamoDB.
import { parseArgs } from './common.ts';
import type { RunAws } from './common.ts';

/** services/api/src/core/session.ts ADMINS_GROUP, infra/lib/auth.ts ADMINS_GROUP. */
export const ADMINS_GROUP = 'admins';

export const USAGE = 'usage: npx tsx scripts/make-admin.ts <email> [--remove]';

/** The command line cannot be read: the script prints USAGE and exits with 2. */
export class UsageError extends Error {
  constructor(msg = USAGE) {
    super(msg);
    this.name = 'UsageError';
  }
}

/** The script will not do what was asked; the message says why, in plain words. Nothing was changed. */
export class Refusal extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'Refusal';
  }
}

export interface AdminRequest {
  /** Lower case, checked. */
  email: string;
  /** Take the role away instead of giving it. */
  remove: boolean;
}

/** `<email> [--remove]`, in either order. Throws UsageError, or Refusal for something that is not an email address. */
export function readRequest(argv: readonly string[]): AdminRequest {
  const { flags, positional } = parseArgs(argv);
  if (Object.keys(flags).some((k) => k !== 'remove')) throw new UsageError();
  const all = [...positional];
  // `--remove <email>` reads as a flag with a value: it is the address
  if (typeof flags.remove === 'string') all.push(flags.remove);
  if (all.length !== 1) throw new UsageError();
  const email = all[0]!.trim().toLowerCase();
  if (!email) throw new UsageError();
  // Strict on purpose: the address goes into a Cognito filter string.
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) || email.length > 254) throw new Refusal(`"${email}" is not an email address`);
  return { email, remove: flags.remove !== undefined };
}

interface PoolUser {
  Username?: string;
  UserStatus?: string;
  Enabled?: boolean;
}

export interface AdminChange {
  outcome: 'added' | 'removed' | 'unchanged';
  /** What to tell the operator, one line each. */
  lines: string[];
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** The CLI's JSON answer; a command with nothing to say prints nothing. */
const answer = (out: string): Record<string, unknown> => (out.trim() ? record(JSON.parse(out)) : {});
const users = (v: unknown): PoolUser[] => (Array.isArray(v) ? v.map((u) => record(u) as PoolUser) : []);

/** How long a change made here can take to reach an open session, and what is faster. */
const WHEN = "It takes effect at the account's next token refresh: within an hour for a session that is open now, at once after signing out and in again.";
const ON_THE_SITE = 'An administrator who changes the role on the site (Admin → Users) changes this same group, and that takes effect at once.';

/**
 * Add the account with this email to the `admins` group of the user pool, or remove it.
 *
 * `runAws` runs the AWS CLI with exactly the arguments given here (the caller adds the profile and
 * the region) and returns what it printed, throwing when the command fails. In order:
 *   1. find the user by email: exactly one, or nothing is changed;
 *   2. to be added, the account must have finished registering (CONFIRMED) and be enabled: a
 *      registration still waiting for its code can be replaced by a newer one;
 *   3. list the group: is the account in it, and who else is;
 *   4. the last administrator is not removed;
 *   5. change the group, when there is something to change.
 * Throws Refusal with a plain message; whatever `runAws` throws for the change itself passes through.
 */
export function changeAdmin(request: AdminRequest, pool: string, runAws: RunAws): AdminChange {
  const { email, remove } = request;
  const found = users(answer(runAws(['cognito-idp', 'list-users', '--user-pool-id', pool, '--filter', `email = "${email}"`, '--limit', '2'])).Users);
  if (!found.length) {
    throw new Refusal(
      `no account with the email ${email} in the user pool. The account must exist first: invite the person on the site (Admin → Invites), ` +
        `or make the account as an administrator in one step with: npx tsx scripts/create-account.ts ${email} --admin`,
    );
  }
  if (found.length > 1) throw new Refusal(`more than one account matches ${email}; not changing anything`);
  const user = found[0]!;
  const username = user.Username;
  if (!username) throw new Refusal('could not read the user name of that account');
  if (!remove) {
    if (user.UserStatus !== 'CONFIRMED') {
      throw new Refusal(
        `${email} has not finished registering (status ${user.UserStatus ?? 'unknown'}). They sign in once and choose their password first; then run this again.`,
      );
    }
    if (user.Enabled === false) throw new Refusal(`${email} is disabled. Enable the account first.`);
  }

  // Who is in the group now. When the group cannot be listed, the account's own groups still say
  // whether it is in it; what cannot be known then is whether another administrator would remain.
  let members: PoolUser[] | null;
  try {
    members = users(answer(runAws(['cognito-idp', 'list-users-in-group', '--user-pool-id', pool, '--group-name', ADMINS_GROUP])).Users);
  } catch {
    members = null;
  }
  let isAdmin: boolean;
  if (members) isAdmin = members.some((m) => m.Username === username);
  else {
    const groups = answer(runAws(['cognito-idp', 'admin-list-groups-for-user', '--user-pool-id', pool, '--username', username])).Groups;
    isAdmin = Array.isArray(groups) && groups.some((g) => record(g).GroupName === ADMINS_GROUP);
  }

  if (isAdmin === !remove) {
    return { outcome: 'unchanged', lines: [`${email} is ${remove ? `not in the ${ADMINS_GROUP} group` : `already in the ${ADMINS_GROUP} group`}; nothing to change.`] };
  }
  // as the site's own rule (409 last_admin): a disabled account does not count as an administrator who remains
  if (remove && members && !members.some((m) => m.Username !== username && m.Enabled !== false)) {
    throw new Refusal(
      `${email} is the only administrator: removing them would leave nobody who can approve changes, invite relatives or make another administrator. ` +
        'Make someone else an administrator first (npx tsx scripts/make-admin.ts <their email>), then run this again.',
    );
  }

  runAws(['cognito-idp', remove ? 'admin-remove-user-from-group' : 'admin-add-user-to-group', '--user-pool-id', pool, '--username', username, '--group-name', ADMINS_GROUP]);

  const lines = remove
    ? [`${email} was removed from the ${ADMINS_GROUP} group of the user pool: no longer an administrator.`, `${WHEN} Until then an open session keeps the admin pages.`, ON_THE_SITE]
    : [`${email} was added to the ${ADMINS_GROUP} group of the user pool: an administrator.`, WHEN, ON_THE_SITE];
  if (remove && !members) lines.push(`(The members of the ${ADMINS_GROUP} group could not be listed, so it was not checked that another administrator remains.)`);
  return { outcome: remove ? 'removed' : 'added', lines };
}
