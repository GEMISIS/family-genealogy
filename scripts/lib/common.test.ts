// The account guard and the other pure parts of scripts/lib/common.ts. Nothing here runs the AWS CLI:
// the guard takes "run the aws CLI" as an argument, and the tests hand it a recorder with canned answers.
//
//   npx tsx --test scripts/lib/*.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  accountAlias, AMBIENT_VARIABLES, awsEnv, checkTarget, confirmDeploy, GuardError, lastFour, marshallItem, parseArgs, unmarshallItem,
} from './common.ts';
import type { DynamoItem, RunAws } from './common.ts';

const ACCOUNT = '111111111111';
const OTHER = '222222222222';
const good = { awsProfile: 'family', account: ACCOUNT, region: 'us-east-1', domainName: 'family.example.org', adminEmails: [], offline: false };

/** A stand-in for the AWS CLI: records every call, answers from `answer`. */
function recorder(answer: (args: readonly string[]) => string): { run: RunAws; calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    run: (args) => {
      calls.push([...args]);
      return answer(args);
    },
  };
}
const identity = (account: string): string => JSON.stringify({ UserId: 'AIDAEXAMPLE', Account: account, Arn: `arn:aws:iam::${account}:user/someone` });
const refusal = (fn: () => unknown, pattern: RegExp): GuardError => {
  let caught: unknown;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  assert.ok(caught instanceof GuardError, `expected a GuardError, got ${String(caught)}`);
  assert.match(caught.message, pattern);
  return caught;
};

test('the profile must be named in the config', () => {
  for (const awsProfile of [undefined, '', '   ', 7, null]) {
    const aws = recorder(() => identity(ACCOUNT));
    refusal(() => checkTarget({ ...good, awsProfile }, {}, aws.run), /"awsProfile" is missing/);
    assert.equal(aws.calls.length, 0, 'no AWS call without a profile');
  }
  // a profile in the environment is not a substitute (and is refused on its own account, below)
  const aws = recorder(() => identity(ACCOUNT));
  const { awsProfile: _dropped, ...withoutProfile } = good;
  refusal(() => checkTarget(withoutProfile, { AWS_PROFILE: 'family' }, aws.run), /"awsProfile" is missing/);
  assert.equal(aws.calls.length, 0);
});

test('a config that is not an object, or lacks the account, region or domain, is refused', () => {
  const aws = recorder(() => identity(ACCOUNT));
  for (const raw of [null, [], 'family', 3]) refusal(() => checkTarget(raw, {}, aws.run), /"awsProfile" is missing/);
  refusal(() => checkTarget({ ...good, account: '' }, {}, aws.run), /"account" is missing/);
  refusal(() => checkTarget({ ...good, account: '1234' }, {}, aws.run), /12-digit account id/);
  refusal(() => checkTarget({ ...good, region: undefined }, {}, aws.run), /"region" is missing/);
  refusal(() => checkTarget({ ...good, domainName: ' ' }, {}, aws.run), /"domainName" is missing/);
  assert.equal(aws.calls.length, 0);
});

for (const variable of AMBIENT_VARIABLES) {
  test(`${variable} in the environment is refused, by name`, () => {
    for (const value of ['something-private', '']) {
      const aws = recorder(() => identity(ACCOUNT));
      const e = refusal(() => checkTarget(good, { HOME: '/home/someone', [variable]: value }, aws.run), new RegExp(`unset ${variable}$`));
      if (value) assert.ok(!e.message.includes(value), 'the value is never repeated');
      assert.equal(aws.calls.length, 0, 'no AWS call with ambient credentials');
    }
  });
}

test('every ambient variable that is set is named at once', () => {
  const aws = recorder(() => identity(ACCOUNT));
  const e = refusal(() => checkTarget(good, { AWS_PROFILE: 'other', AWS_SESSION_TOKEN: 'tok', AWS_REGION: 'us-east-1' }, aws.run), /unset AWS_SESSION_TOKEN AWS_PROFILE$/);
  assert.ok(!e.message.includes('AWS_REGION'), 'a region in the environment is not a credential');
  assert.equal(aws.calls.length, 0);
});

test('an offline (CI) config is refused before anything is asked of AWS', () => {
  const aws = recorder(() => identity(ACCOUNT));
  refusal(() => checkTarget({ ...good, offline: true }, {}, aws.run), /"offline": true/);
  assert.equal(aws.calls.length, 0);
});

test('the profile of another account is refused', () => {
  const aws = recorder(() => identity(OTHER));
  const e = refusal(() => checkTarget(good, {}, aws.run), /profile "family" is account \*{8}2222, but infra\/config\.json says \*{8}1111$/);
  assert.ok(!e.message.includes(OTHER) && !e.message.includes(ACCOUNT), 'neither account id is spelled out');
  assert.equal(aws.calls.length, 1);
});

test('the profile of the configured account passes, asked once with the profile spelled out', () => {
  const aws = recorder(() => identity(ACCOUNT));
  const target = checkTarget({ ...good, adminEmails: ['someone@example.org', '', 4] }, { PATH: '/usr/bin', AWS_REGION: 'eu-west-1' }, aws.run);
  assert.deepEqual(aws.calls, [['sts', 'get-caller-identity', '--profile', 'family', '--region', 'us-east-1', '--output', 'json']]);
  assert.equal(target.identity.Account, ACCOUNT);
  assert.deepEqual(target.config, { awsProfile: 'family', account: ACCOUNT, region: 'us-east-1', domainName: 'family.example.org', adminEmails: ['someone@example.org'] });
});

test('no identity, no run: a failing or unreadable STS answer is refused', () => {
  refusal(() => checkTarget(good, {}, () => { throw new Error('The SSO session has expired'); }), /could not get the caller identity for profile "family" \(logged in\?\):\nThe SSO session has expired/);
  refusal(() => checkTarget(good, {}, () => 'not json'), /could not read the caller identity/);
  refusal(() => checkTarget(good, {}, () => '{}'), /could not read the caller identity/);
  refusal(() => checkTarget(good, {}, () => JSON.stringify({ Account: 111111111111 })), /could not read the caller identity/);
});

test('an account id is shown by its last four digits only', () => {
  assert.equal(lastFour('123456789012'), '********9012');
  assert.equal(lastFour(ACCOUNT), '********1111');
  assert.equal(lastFour('012'), '012');
  assert.equal(lastFour(''), '');
});

test('the account alias, or "no alias" when there is none or the call is refused', () => {
  const config = checkTarget(good, {}, () => identity(ACCOUNT)).config;
  const named = recorder(() => JSON.stringify({ AccountAliases: ['family-site'] }));
  assert.equal(accountAlias(config, named.run), 'family-site');
  assert.deepEqual(named.calls, [['iam', 'list-account-aliases', '--profile', 'family', '--region', 'us-east-1', '--output', 'json']]);
  assert.equal(accountAlias(config, () => JSON.stringify({ AccountAliases: [] })), 'no alias');
  assert.equal(accountAlias(config, () => '{}'), 'no alias');
  assert.equal(accountAlias(config, () => ''), 'no alias');
  assert.equal(accountAlias(config, () => { throw new Error('AccessDenied'); }), 'no alias');
});

test('only the typed word deploy confirms', async () => {
  const prompts: string[] = [];
  const typed = (answer: string) => (prompt: string): Promise<string> => {
    prompts.push(prompt);
    return Promise.resolve(answer);
  };
  assert.equal(await confirmDeploy(typed('deploy')), true);
  assert.equal(await confirmDeploy(typed('deploy\n')), true);
  assert.equal(await confirmDeploy(typed('  deploy ')), true);
  for (const other of ['', '\n', 'y', 'yes', 'Deploy', 'DEPLOY', 'deploy now', '"deploy"', 'deplo', 'deployy']) {
    assert.equal(await confirmDeploy(typed(other)), false, JSON.stringify(other));
  }
  assert.equal(prompts[0], 'Type "deploy" to continue: ');
});

test('child processes get the configured profile and none of the ambient credentials', () => {
  const env = awsEnv(good, { PATH: '/usr/bin', AWS_ACCESS_KEY_ID: 'a', AWS_SECRET_ACCESS_KEY: 'b', AWS_SESSION_TOKEN: 'c', AWS_PROFILE: 'other', AWS_DEFAULT_PROFILE: 'other', AWS_DEFAULT_REGION: 'eu-west-1' });
  assert.deepEqual(env, { PATH: '/usr/bin', AWS_PROFILE: 'family', AWS_REGION: 'us-east-1', AWS_PAGER: '' });
});

test('parseArgs: --key value, --key=value, --flag, positional', () => {
  assert.deepEqual(parseArgs(['create', '--person', 'jonas-rowan', '--label=a b', '--dry-run', '--delete', 'x']), {
    flags: { person: 'jonas-rowan', label: 'a b', 'dry-run': true, delete: 'x' },
    positional: ['create'],
  });
  assert.deepEqual(parseArgs([]), { flags: {}, positional: [] });
});

test('DynamoDB JSON there and back', () => {
  const item = { pk: 'INVITE#ABCD', uses: 0, ok: true, none: null, list: ['a', 1], map: { personId: 'abel-rowan' }, skipped: undefined };
  const wire: DynamoItem = marshallItem(item);
  assert.deepEqual(wire, {
    pk: { S: 'INVITE#ABCD' }, uses: { N: '0' }, ok: { BOOL: true }, none: { NULL: true },
    list: { L: [{ S: 'a' }, { N: '1' }] }, map: { M: { personId: { S: 'abel-rowan' } } },
  });
  const { skipped: _skipped, ...kept } = item;
  assert.deepEqual(unmarshallItem(wire), kept);
  assert.deepEqual(unmarshallItem({ tags: { SS: ['a', 'b'] }, years: { NS: ['1900', '1910'] } }), { tags: ['a', 'b'], years: [1900, 1910] });
});
