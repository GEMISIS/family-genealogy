// Makes an account directly in the user pool: what "Create user" in the Cognito console does.
//
//   npx tsx scripts/create-account.ts <email> [--person <person id>] [--given <name>] [--family <name>] [--admin]
//
// Cognito emails the person a temporary password (the pool's invitation message). At their first
// sign-in on the site they choose their own password, set up two-factor sign-in, and are asked
// "Is this you?" about the person named with --person. Without --person the account is unlinked:
// the person says who they are at their first sign-in (or an administrator links them), and until
// then they see no family data. --admin also adds them to the `admins` group.
//
// Self sign-up stays off: only someone with the deployment's AWS credentials can run this, and
// members cannot create accounts by any route. No email address is stored in the stack or in the
// repository. The same guard as the other scripts applies (scripts/lib/common.ts).
import { aws, die, need, parseArgs, setup } from './lib/common.ts';

const { flags, positional } = parseArgs(process.argv.slice(2));
const email = String(positional[0] ?? '').trim().toLowerCase();
const text = (v: string | true | undefined): string => (typeof v === 'string' ? v.trim() : '');
const personId = text(flags.person);
const unknown = Object.keys(flags).filter((k) => !['person', 'given', 'family', 'admin'].includes(k));
if (!email || positional.length !== 1 || unknown.length) {
  console.error('usage: npx tsx scripts/create-account.ts <email> [--person <person id>] [--given <name>] [--family <name>] [--admin]');
  process.exit(2);
}
// Strict on purpose: these go into AWS CLI arguments.
if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) || email.length > 254) die(`"${email}" is not an email address`);
if (personId && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(personId)) die(`"${personId}" is not a person id`);
for (const name of [text(flags.given), text(flags.family)]) if (name.length > 80 || /[<>,=]/.test(name)) die('names are plain text of at most 80 characters');

const { config, outputs } = setup();
const pool = need(outputs, 'UserPoolId');
const attributes = [`Name=email,Value=${email}`, 'Name=email_verified,Value=true'];
if (text(flags.given)) attributes.push(`Name=given_name,Value=${text(flags.given)}`);
if (text(flags.family)) attributes.push(`Name=family_name,Value=${text(flags.family)}`);
// who this is in the tree: only an administrator can set it (the app client cannot read or write it)
if (personId) attributes.push(`Name=custom:person_id,Value=${personId}`);

aws(config, ['cognito-idp', 'admin-create-user', '--user-pool-id', pool, '--username', email, '--desired-delivery-mediums', 'EMAIL', '--user-attributes', ...attributes]);
console.log(`created ${email}: a temporary password is on its way by email (valid for one day)`);
if (flags.admin === true) {
  aws(config, ['cognito-idp', 'admin-add-user-to-group', '--user-pool-id', pool, '--username', email, '--group-name', 'admins']);
  console.log('added to the admins group');
}
console.log(personId ? `they will be asked whether they are ${personId} at their first sign-in` : 'not linked to anyone in the tree: they say who they are at their first sign-in, or an administrator links them');
