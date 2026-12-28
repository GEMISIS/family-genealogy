/* npx tsx --test scripts/lib/migrate-args.test.ts */
import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateRefusal } from './migrate-args.ts';

test('the three ways to call it are taken', () => {
  for (const argv of [[], ['--dry-run'], ['--local', 'some/folder'], ['--local=some/folder'], ['--local', 'some/folder', '--dry-run']]) assert.equal(migrateRefusal(argv), null, argv.join(' '));
});

test('anything else is refused before the database is touched', () => {
  for (const argv of [['--help'], ['-h'], ['help'], ['--dry-run=true'], ['--dry-run', 'yes'], ['--dryrun'], ['--local'], ['--local', '--dry-run'], ['--local='], ['--force'], ['--profile', 'default'], ['some/folder']]) assert.notEqual(migrateRefusal(argv), null, argv.join(' '));
});
