// Makes an account directly in the user pool: what "Create user" in the Cognito console does. This is how the first
// administrator of a new site is made (docs/first-run.md):
//
//   npx tsx scripts/create-account.ts you@example.org --admin
//
//   npx tsx scripts/create-account.ts <email> [--person <person id>] [--given <name>] [--family <name>] [--admin]
//
// Cognito emails the person a temporary password (the pool's invitation message). At their first
// sign-in on the site they choose their own password, set up two-factor sign-in, and are asked
// "Is this you?" about the person named with --person. Without --person the account is unlinked:
// the person says who they are at their first sign-in (or an administrator links them), and until
// then they see no family data; an administrator adds themselves when the tree has nobody in it. --admin also adds them to the `admins` group (it takes no value: `--admin yes` is refused).
//
// It can be run again: an account that has not signed in yet is sent a new temporary password, and one that has is only
// added to the group. It reads and writes no database, so it works on a site with nobody in it.
//
// Self sign-up stays off: only someone with the deployment's AWS credentials can run this, and
// members cannot create accounts by any route. No email address is stored in the stack or in the
// repository. The same guard as the other scripts applies (scripts/lib/common.ts).
import { UsageError } from './lib/admins.ts';
import { die, need, runAwsCli, setup } from './lib/common.ts';
import type { RunAws } from './lib/common.ts';
import { makeAccount, readNewAccount } from './lib/new-account.ts';
import type { NewAccount } from './lib/new-account.ts';

let account: NewAccount;
try {
  account = readNewAccount(process.argv.slice(2));
} catch (e) {
  if (e instanceof UsageError) {
    console.error(e.message);
    process.exit(2);
  }
  die(e instanceof Error ? e.message : String(e));
}

const { config, outputs } = setup();
const pool = need(outputs, 'UserPoolId');
// the AWS CLI with the configured profile and region spelled out, and nothing ambient
const run: RunAws = (args) => {
  try {
    return runAwsCli([...args, '--profile', config.awsProfile, '--region', config.region, '--output', 'json']);
  } catch (e) {
    throw new Error(`aws ${args.slice(0, 2).join(' ')} failed:\n${e instanceof Error ? e.message : String(e)}`);
  }
};
try {
  for (const line of makeAccount(account, pool, `https://${config.domainName}`, run)) console.log(line);
} catch (e) {
  die(e instanceof Error ? e.message : String(e));
}
