// The command line of scripts/create-account.ts, kept apart so that scripts/create-account.test.ts can read it with no AWS.
import { Refusal, UsageError } from './admins.ts';
import { parseArgs } from './common.ts';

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
