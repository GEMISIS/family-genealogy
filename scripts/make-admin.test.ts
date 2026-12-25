// scripts/make-admin.ts: reading the command line and deciding what to do to the `admins` group
// (scripts/lib/admins.ts). Nothing here runs the AWS CLI: the decision takes "run the aws CLI" as an
// argument, and the tests hand it a small user pool that answers the five commands the script uses.
//
//   npx tsx --test scripts/*.test.ts scripts/lib/*.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADMINS_GROUP, changeAdmin, readRequest, Refusal, UsageError } from './lib/admins.ts';
import type { RunAws } from './lib/common.ts';

const POOL = 'pool-under-test';

interface FakeUser {
  /** What the pool calls the account: an opaque id, never the email. */
  Username: string;
  email: string;
  UserStatus?: string;
  Enabled?: boolean;
  admin?: boolean;
}

/** A stand-in for the AWS CLI in front of a user pool: records every call, answers as Cognito would. */
function pool(users: FakeUser[], opts: { groupCannotBeListed?: boolean } = {}): { run: RunAws; calls: string[][]; admins: () => string[]; writes: () => string[][] } {
  const calls: string[][] = [];
  const value = (args: readonly string[], name: string): string => args[args.indexOf(name) + 1] ?? '';
  const shown = (u: FakeUser): object => ({ Username: u.Username, UserStatus: u.UserStatus ?? 'CONFIRMED', Enabled: u.Enabled ?? true, Attributes: [{ Name: 'email', Value: u.email }] });
  const run: RunAws = (args) => {
    calls.push([...args]);
    assert.equal(args[0], 'cognito-idp', 'the script talks to the user pool and to nothing else');
    assert.equal(value(args, '--user-pool-id'), POOL);
    const member = (): FakeUser => {
      const u = users.find((x) => x.Username === value(args, '--username'));
      if (!u) throw new Error('UserNotFoundException');
      assert.equal(value(args, '--group-name'), ADMINS_GROUP);
      return u;
    };
    switch (args[1]) {
      case 'list-users': {
        const wanted = /^email = "([^"]*)"$/.exec(value(args, '--filter'))?.[1];
        assert.ok(wanted, 'the user is looked up by email');
        return JSON.stringify({ Users: users.filter((u) => u.email === wanted).map(shown) });
      }
      case 'list-users-in-group':
        if (opts.groupCannotBeListed) throw new Error('AccessDeniedException');
        assert.equal(value(args, '--group-name'), ADMINS_GROUP);
        return JSON.stringify({ Users: users.filter((u) => u.admin).map(shown) });
      case 'admin-list-groups-for-user': {
        const u = users.find((x) => x.Username === value(args, '--username'));
        return JSON.stringify({ Groups: u?.admin ? [{ GroupName: ADMINS_GROUP }] : [] });
      }
      case 'admin-add-user-to-group':
        member().admin = true;
        return '';
      case 'admin-remove-user-from-group':
        member().admin = false;
        return '';
      default:
        throw new Error(`unexpected command: ${args.join(' ')}`);
    }
  };
  return { run, calls, admins: () => users.filter((u) => u.admin).map((u) => u.email), writes: () => calls.filter((c) => /^admin-(add|remove)-/.test(c[1] ?? '')) };
}

const refusal = (fn: () => unknown, pattern: RegExp): Refusal => {
  let caught: unknown;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  assert.ok(caught instanceof Refusal, `expected a Refusal, got ${String(caught)}`);
  assert.match(caught.message, pattern);
  return caught;
};

const owner = (): FakeUser => ({ Username: 'user-1', email: 'owner@example.org', admin: true });
const cousin = (): FakeUser => ({ Username: 'user-2', email: 'cousin@example.org' });

test('the command line: one email address, --remove before or after it', () => {
  assert.deepEqual(readRequest(['cousin@example.org']), { email: 'cousin@example.org', remove: false });
  assert.deepEqual(readRequest(['  Cousin@Example.ORG ']), { email: 'cousin@example.org', remove: false }, 'compared in lower case, as the pool stores it');
  assert.deepEqual(readRequest(['cousin@example.org', '--remove']), { email: 'cousin@example.org', remove: true });
  assert.deepEqual(readRequest(['--remove', 'cousin@example.org']), { email: 'cousin@example.org', remove: true });
});

test('a command line that cannot be read is a usage error', () => {
  for (const argv of [[], ['--remove'], ['a@example.org', 'b@example.org'], ['a@example.org', '--remove', 'b@example.org'], ['a@example.org', '--force'], ['a@example.org', '--table', 'x'], ['   ']]) {
    assert.throws(() => readRequest(argv), UsageError, argv.join(' '));
  }
});

test('a bad email argument is refused before anything is asked of AWS', () => {
  // quotes, spaces and the rest would otherwise end up inside the filter the pool is asked with
  for (const bad of ['cousin', 'cousin@', '@example.org', 'cousin@example', 'a b@example.org', 'cousin@example.org" or email ^= "', 'cousin@exam ple.org', `${'a'.repeat(250)}@example.org`]) {
    refusal(() => readRequest([bad]), /is not an email address$/);
    refusal(() => readRequest([bad, '--remove']), /is not an email address$/);
  }
});

test('user not found: refused, and the group is not touched', () => {
  for (const remove of [false, true]) {
    const p = pool([owner()]);
    refusal(() => changeAdmin({ email: 'nobody@example.org', remove }, POOL, p.run), /^no account with the email nobody@example\.org in the user pool\./);
    assert.deepEqual(p.calls.map((c) => c[1]), ['list-users'], 'nothing is asked after the lookup');
    assert.deepEqual(p.admins(), ['owner@example.org']);
  }
});

test('more than one account with the email: nothing is changed', () => {
  const p = pool([owner(), cousin(), { Username: 'user-3', email: 'cousin@example.org' }]);
  refusal(() => changeAdmin({ email: 'cousin@example.org', remove: false }, POOL, p.run), /more than one account matches/);
  assert.deepEqual(p.writes(), []);
});

test('already in the group: nothing to change, and nothing is written', () => {
  const p = pool([owner(), { ...cousin(), admin: true }]);
  const result = changeAdmin({ email: 'cousin@example.org', remove: false }, POOL, p.run);
  assert.equal(result.outcome, 'unchanged');
  assert.deepEqual(result.lines, ['cousin@example.org is already in the admins group; nothing to change.']);
  assert.deepEqual(p.writes(), []);
});

test('not in the group and asked to remove: nothing to change either', () => {
  const p = pool([owner(), cousin()]);
  const result = changeAdmin({ email: 'cousin@example.org', remove: true }, POOL, p.run);
  assert.equal(result.outcome, 'unchanged');
  assert.match(result.lines[0]!, /is not in the admins group; nothing to change\.$/);
  assert.deepEqual(p.writes(), []);
});

test('added: one change to the group, by user name, and the operator is told when it takes effect', () => {
  const p = pool([owner(), cousin()]);
  const result = changeAdmin({ email: 'cousin@example.org', remove: false }, POOL, p.run);
  assert.equal(result.outcome, 'added');
  assert.deepEqual(p.writes(), [['cognito-idp', 'admin-add-user-to-group', '--user-pool-id', POOL, '--username', 'user-2', '--group-name', 'admins']]);
  assert.deepEqual(p.admins(), ['owner@example.org', 'cousin@example.org']);
  const said = result.lines.join('\n');
  assert.match(said, /^cousin@example\.org was added to the admins group/);
  assert.match(said, /next token refresh: within an hour/);
  assert.match(said, /on the site \(Admin → Users\)[^\n]*takes effect at once/);
  // the lookup, the group, the change: no table, no database
  assert.deepEqual(p.calls.map((c) => c[1]), ['list-users', 'list-users-in-group', 'admin-add-user-to-group']);
  assert.equal(p.calls[0]![p.calls[0]!.indexOf('--filter') + 1], 'email = "cousin@example.org"');
});

test('an account that has not finished registering, or is disabled, is not made an administrator', () => {
  for (const UserStatus of ['FORCE_CHANGE_PASSWORD', 'UNCONFIRMED', 'RESET_REQUIRED']) {
    const p = pool([owner(), { ...cousin(), UserStatus }]);
    refusal(() => changeAdmin({ email: 'cousin@example.org', remove: false }, POOL, p.run), new RegExp(`has not finished registering \\(status ${UserStatus}\\)`));
    assert.deepEqual(p.calls.map((c) => c[1]), ['list-users']);
  }
  const p = pool([owner(), { ...cousin(), Enabled: false }]);
  refusal(() => changeAdmin({ email: 'cousin@example.org', remove: false }, POOL, p.run), /is disabled\. Enable the account first\.$/);
  assert.deepEqual(p.writes(), []);
});

test('removed: when another administrator remains', () => {
  const p = pool([owner(), { ...cousin(), admin: true }]);
  const result = changeAdmin({ email: 'cousin@example.org', remove: true }, POOL, p.run);
  assert.equal(result.outcome, 'removed');
  assert.deepEqual(p.writes(), [['cognito-idp', 'admin-remove-user-from-group', '--user-pool-id', POOL, '--username', 'user-2', '--group-name', 'admins']]);
  assert.deepEqual(p.admins(), ['owner@example.org']);
  const said = result.lines.join('\n');
  assert.match(said, /^cousin@example\.org was removed from the admins group/);
  assert.match(said, /next token refresh/);
  assert.match(said, /Until then an open session keeps the admin pages/);
  assert.ok(!said.includes('could not be listed'));
});

test('removing works whatever state the account is in', () => {
  const p = pool([owner(), { ...cousin(), admin: true, UserStatus: 'FORCE_CHANGE_PASSWORD', Enabled: false }]);
  assert.equal(changeAdmin({ email: 'cousin@example.org', remove: true }, POOL, p.run).outcome, 'removed');
  assert.deepEqual(p.admins(), ['owner@example.org']);
});

test('the last administrator is not removed', () => {
  const alone = pool([owner(), cousin()]);
  refusal(() => changeAdmin({ email: 'owner@example.org', remove: true }, POOL, alone.run), /^owner@example\.org is the only administrator: .*Make someone else an administrator first/);
  assert.deepEqual(alone.writes(), []);
  assert.deepEqual(alone.admins(), ['owner@example.org']);

  // a disabled account in the group cannot act: it does not count as an administrator who remains
  const withDisabled = pool([owner(), { ...cousin(), admin: true, Enabled: false }]);
  refusal(() => changeAdmin({ email: 'owner@example.org', remove: true }, POOL, withDisabled.run), /is the only administrator/);
  assert.deepEqual(withDisabled.writes(), []);
});

test('when the group cannot be listed, the change still goes by the account\'s own groups, and says what was not checked', () => {
  const add = pool([owner(), cousin()], { groupCannotBeListed: true });
  const added = changeAdmin({ email: 'cousin@example.org', remove: false }, POOL, add.run);
  assert.equal(added.outcome, 'added');
  assert.deepEqual(add.calls.map((c) => c[1]), ['list-users', 'list-users-in-group', 'admin-list-groups-for-user', 'admin-add-user-to-group']);
  assert.ok(!added.lines.join('\n').includes('could not be listed'), 'adding needs no such check');

  const same = pool([owner()], { groupCannotBeListed: true });
  assert.equal(changeAdmin({ email: 'owner@example.org', remove: false }, POOL, same.run).outcome, 'unchanged');
  assert.deepEqual(same.writes(), []);

  const remove = pool([owner(), { ...cousin(), admin: true }], { groupCannotBeListed: true });
  const removed = changeAdmin({ email: 'cousin@example.org', remove: true }, POOL, remove.run);
  assert.equal(removed.outcome, 'removed');
  assert.match(removed.lines.at(-1)!, /could not be listed, so it was not checked that another administrator remains/);
});

test('a failure of the change itself is not swallowed', () => {
  const p = pool([owner(), cousin()]);
  const failing: RunAws = (args) => {
    if (args[1] === 'admin-add-user-to-group') throw new Error('aws cognito-idp admin-add-user-to-group failed:\nAccessDeniedException');
    return p.run(args);
  };
  assert.throws(() => changeAdmin({ email: 'cousin@example.org', remove: false }, POOL, failing), /AccessDeniedException/);
});
