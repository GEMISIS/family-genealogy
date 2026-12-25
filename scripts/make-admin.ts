// Make an account an administrator (or take the role away again).
//
//   npx tsx scripts/make-admin.ts <email>            # add to the user pool's "admins" group
//   npx tsx scripts/make-admin.ts <email> --remove   # remove from it
//
// Admin rights are membership of the Cognito user pool's `admins` group and nothing else: the API
// reads the group from the verified ID token on every request. This script changes that group and
// nothing more. It reads and writes no database and no DynamoDB item (`account.role` in the
// database is a copy for display, which the API keeps up to date by itself).
//
// What it does (the decisions are in scripts/lib/admins.ts, tested in scripts/make-admin.test.ts):
//   1. the same guard as the other scripts (scripts/lib/common.ts: the profile named in
//      infra/config.json, no ambient credentials, the profile's account must match the config);
//   2. finds the user by email in the stack's user pool; to be added, the account must exist, be
//      enabled and have finished registering (CONFIRMED);
//   3. lists the `admins` group, and refuses to remove its last (enabled) member;
//   4. adds the account to the group, or removes it, and says what it did.
//
// When it takes effect: at the account's next token refresh, so within an hour for an open session
// and at once after signing out and in again. An administrator who changes the role on the site
// (Admin → Users) changes the same group, and that takes effect at once.
//
// The first administrator: docs/deploy.md, step 7 (scripts/create-account.ts --admin makes the
// account and adds it to the group in one step; this script is for an account that exists already).
import { changeAdmin, readRequest, Refusal, USAGE, UsageError } from './lib/admins.ts';
import type { AdminRequest } from './lib/admins.ts';
import { die, need, runAwsCli, setup } from './lib/common.ts';
import type { RunAws } from './lib/common.ts';

let request: AdminRequest;
try {
  request = readRequest(process.argv.slice(2));
} catch (e) {
  if (e instanceof UsageError) {
    console.error(USAGE);
    process.exit(2);
  }
  die(e instanceof Error ? e.message : String(e));
}

const { config, outputs } = setup(); // profile guard + account check before anything else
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
  for (const line of changeAdmin(request, pool, run).lines) console.log(line);
} catch (e) {
  if (e instanceof Refusal) die(e.message);
  die(e instanceof Error ? e.message : String(e));
}
