// scripts/create-account.ts: reading the command line and making the user (scripts/lib/new-account.ts). Nothing here runs
// the script or the AWS CLI: "run the AWS CLI" is handed in, with canned answers.
//
//   npx tsx --test scripts/*.test.ts scripts/lib/*.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeAccount, readNewAccount } from './lib/new-account.ts';
import { Refusal, UsageError } from './lib/admins.ts';

const EMAIL = 'gus@family.example';
const read = (line: string) => readNewAccount(line.split(' ').filter(Boolean));

test('an address, and what is said of the account', () => {
  assert.deepEqual(read(`${EMAIL} --person gus-rowan --given Gus --family Rowan --admin`), { email: EMAIL, personId: 'gus-rowan', given: 'Gus', family: 'Rowan', admin: true });
  assert.deepEqual(read(` ${EMAIL.toUpperCase()}`), { email: EMAIL, personId: '', given: '', family: '', admin: false });
  assert.equal(read(`--admin --person gus-rowan ${EMAIL}`).admin, true);
});

test('--admin takes no value: an account is never made without the right that was asked for', () => {
  for (const line of [`${EMAIL} --admin yes`, `${EMAIL} --admin=yes`, `${EMAIL} --admin true`, `${EMAIL} --admin=`, `${EMAIL} --admin no`, `--admin ${EMAIL}`]) assert.throws(() => read(line), UsageError, line);
});

test('nor without the person or the name that was asked for', () => {
  for (const line of [`${EMAIL} --person`, `${EMAIL} --person --admin`, `${EMAIL} --given`, `${EMAIL} --family=`, `${EMAIL} --persn gus-rowan`, `${EMAIL} other@family.example`, '']) assert.throws(() => read(line), UsageError, line);
  for (const line of ['gus', `${EMAIL} --person Gus`, `${EMAIL} --given a,b`]) assert.throws(() => read(line), Refusal, line);
});

const POOL = 'us-east-1_EXAMPLE';
const SITE = 'https://family.example.org';
/** `status`: the address is in the pool already, in that state. */
function pool(status?: string) {
  const calls: string[][] = [];
  const run = (args: readonly string[]): string => {
    calls.push([...args]);
    if (args[1] === 'admin-create-user' && status && !args.includes('RESEND')) throw new Error('An error occurred (UsernameExistsException) when calling the AdminCreateUser operation: User account already exists');
    return args[1] === 'admin-get-user' ? JSON.stringify({ UserStatus: status }) : '{}';
  };
  return { calls, run, did: () => calls.map((c) => c[1]) };
}

test('the first administrator of a new site: the user, the group, and what to do next', () => {
  const p = pool();
  const said = makeAccount(read(`${EMAIL} --admin`), POOL, SITE, p.run).join('\n');
  assert.deepEqual(p.did(), ['admin-create-user', 'admin-add-user-to-group']);
  assert.ok(p.calls[0]!.includes('Name=email_verified,Value=true'));
  assert.ok(p.calls.every((c) => c[c.indexOf('--user-pool-id') + 1] === POOL));
  assert.match(said, /https:\/\/family\.example\.org\/login/);
  assert.match(said, /add yourself/);
  assert.doesNotMatch(said, /undefined/);
});

test('run again: a new temporary password for one who never signed in, and only the group for one who has', () => {
  const waiting = pool('FORCE_CHANGE_PASSWORD');
  const again = makeAccount(read(`${EMAIL} --admin`), POOL, SITE, waiting.run).join('\n');
  assert.deepEqual(waiting.did(), ['admin-create-user', 'admin-get-user', 'admin-create-user', 'admin-add-user-to-group']);
  assert.ok(waiting.calls[2]!.includes('RESEND'));
  assert.match(again, /temporary password/);
  const there = pool('CONFIRMED');
  const said = makeAccount(read(`${EMAIL} --admin`), POOL, SITE, there.run).join('\n');
  assert.deepEqual(there.did(), ['admin-create-user', 'admin-get-user', 'admin-add-user-to-group']);
  assert.doesNotMatch(said, /emailed/);
});

test('any other refusal of the pool is not taken for an account that is there', () => {
  assert.throws(() => makeAccount(read(EMAIL), POOL, SITE, () => { throw new Error('AccessDeniedException'); }), /AccessDenied/);
});
