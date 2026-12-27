// Makes an account directly in the user pool: what "Create user" in the Cognito console does.
//
//   npx tsx scripts/create-account.ts <email> [--person <person id>] [--given <name>] [--family <name>] [--admin]
//
// Cognito emails the person a temporary password (the pool's invitation message). At their first
// sign-in on the site they choose their own password, set up two-factor sign-in, and are asked
// "Is this you?" about the person named with --person. Without --person the account is unlinked:
// the person says who they are at their first sign-in (or an administrator links them), and until
// then they see no family data. --admin also adds them to the `admins` group (it takes no value: `--admin yes` is refused).
//
// Self sign-up stays off: only someone with the deployment's AWS credentials can run this, and
// members cannot create accounts by any route. No email address is stored in the stack or in the
// repository. The same guard as the other scripts applies (scripts/lib/common.ts).
import { UsageError } from './lib/admins.ts';
import { aws, die, need, setup } from './lib/common.ts';
import { readNewAccount } from './lib/new-account.ts';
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
const { email, personId, given, family, admin } = account;

const { config, outputs } = setup();
const pool = need(outputs, 'UserPoolId');
const attributes = [`Name=email,Value=${email}`, 'Name=email_verified,Value=true'];
if (given) attributes.push(`Name=given_name,Value=${given}`);
if (family) attributes.push(`Name=family_name,Value=${family}`);
// who this is in the tree: only an administrator can set it (the app client cannot read or write it)
if (personId) attributes.push(`Name=custom:person_id,Value=${personId}`);

aws(config, ['cognito-idp', 'admin-create-user', '--user-pool-id', pool, '--username', email, '--desired-delivery-mediums', 'EMAIL', '--user-attributes', ...attributes]);
console.log(`created ${email}: a temporary password is on its way by email (valid for one day)`);
if (admin) {
  aws(config, ['cognito-idp', 'admin-add-user-to-group', '--user-pool-id', pool, '--username', email, '--group-name', 'admins']);
  console.log('added to the admins group');
}
console.log(personId ? `they will be asked whether they are ${personId} at their first sign-in` : 'not linked to anyone in the tree: they say who they are at their first sign-in, or an administrator links them');
