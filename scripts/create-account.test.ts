// scripts/create-account.ts: reading the command line (scripts/lib/new-account.ts). Nothing here runs the script or
// the AWS CLI.
//
//   npx tsx --test scripts/*.test.ts scripts/lib/*.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readNewAccount } from './lib/new-account.ts';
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
