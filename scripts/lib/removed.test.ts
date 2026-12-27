// scripts/lib/removed.ts: which files of a workspace are not uploaded again because an administrator removed them for
// good on the site. The database is one in this process, or a function that fails; no AWS.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Db } from '../../services/api/src/db/types';
import { actionsOf, describePlan, planPublish, skippedLine } from './pictures.ts';
import { askRemoved, excluding, removedHere, RemovedUnknown } from './removed.ts';

const made: string[] = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fh-removed-'));
  made.push(dir);
  const put = (path: string, content: unknown) => { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), typeof content === 'string' ? content : JSON.stringify(content)); };
  put('site/data/media.json', [
    { id: 'm-mill', file: 'p/1111111.jpg', avatar: 'p/a1111111.jpg' }, { id: 'm-kiln', file: 'p/2222222.jpg' }, { id: 'm-kiln', file: 'p/3333333.jpg' },
    // two records of one file
    { id: 'm-yard', file: 'p/4444444.jpg' }, { id: 'm-yard-too', file: 'p/4444444.jpg', avatar: 'p/a4444444.jpg' },
  ]);
  for (const n of ['1111111', 'a1111111', '2222222', '3333333', '4444444', 'a4444444']) put(`site/p/${n}.jpg`, n);
  put('api-data/copies.json', { 1: { file: 'sources/0001-mill.html', text: 'sources/0001-mill.txt' }, 2: { text: 'cache/linden/deed [2]*.txt', pdf: 'sources/0002.pdf' }, 3: { pdf: 'sources/0002.pdf' } });
  return dir;
}
const rows = (list: [string, string][]): Db => ({ dialect: 'postgres', close: async () => undefined, query: async () => list.map(([table_name, row_id]) => ({ table_name, row_id })), execute: async () => 0, tx: async () => { throw new Error('unused'); } }) as unknown as Db;
const failing = (e: unknown): Db => ({ ...rows([]), query: async () => { throw e; } }) as Db;
const quiet = (): void => undefined;

test('the pictures and copies removed on the site are known by their files, a file something else uses is not one of them', async () => {
  const dir = workspace();
  const asked = await askRemoved(() => rows([['media', 'm-mill'], ['media', 'm-kiln--2'], ['media', 'm-yard-too'], ['media', 'self-of-a-member'], ['source-file', 's1:text'], ['source-file', 's2:text'], ['source-file', 's2:pdf'], ['person', '3']]), false, quiet);
  assert.deepEqual([...removedHere(dir, asked, 'pictures').pictures].sort(), ['1111111.jpg', '3333333.jpg', 'a1111111.jpg', 'a4444444.jpg']);
  const { copies } = removedHere(dir, asked, 'copies');
  assert.deepEqual([...copies].sort(), ['cache/linden/deed [2]*.txt', 'sources/0001-mill.txt']);
  // each sync is told of those that are its own, as names and not as patterns
  assert.deepEqual(excluding(copies), ['--exclude', 'cache/linden/deed [[]2][*].txt', '--exclude', 'sources/0001-mill.txt']);
  assert.deepEqual(excluding(copies, 'cache/linden/'), ['--exclude', 'deed [[]2][*].txt']);
  assert.deepEqual(excluding(copies, 'cache/voss/'), []);
});

test('a removed picture is not uploaded, and one that an earlier run put back goes with --delete; counts are said, never names', async () => {
  const dir = workspace();
  const { pictures } = removedHere(dir, await askRemoved(() => rows([['media', 'm-mill']]), false, quiet), 'pictures');
  const plan = planPublish(join(dir, 'site', 'p'), (prefix) => new Map(prefix === 'media/' ? [['a1111111.jpg', 'x']] : []), pictures);
  assert.deepEqual([plan.added, plan.changed, plan.removed, plan.stale], [['2222222.jpg', '3333333.jpg', '4444444.jpg', 'a4444444.jpg'], [], ['1111111.jpg', 'a1111111.jpg'], ['a1111111.jpg']]);
  const choices = { dryRun: false, deleteStale: true, pruneOldRecord: false };
  assert.deepEqual(actionsOf(plan, choices), { upload: plan.added, remove: ['media/a1111111.jpg'] });
  const said = describePlan({ ...plan, stale: [] }, choices);
  assert.ok(said.includes('  2 pictures removed for good on the site: skipped'));
  assert.ok(!said.join('\n').includes('1111111'));
  assert.deepEqual([skippedLine(0, 'saved copy', 'saved copies'), skippedLine(1, 'saved copy', 'saved copies')], [[], ['1 saved copy removed for good on the site: skipped']]);
});

test('a database that cannot be reached: a dry run says so and goes on, a real one uploads nothing', async () => {
  const said: string[] = [];
  const down = new Error('connect ETIMEDOUT');
  for (const open of [() => failing(down), () => { throw down; }]) {
    assert.equal(await askRemoved(open, true, (l) => said.push(l)), null);
    await assert.rejects(askRemoved(open, false, quiet), (e: unknown) => e instanceof RemovedUnknown && /nothing is uploaded.*ETIMEDOUT/.test(e.message));
  }
  assert.equal(said.length, 2);
  assert.match(said[0]!, /could not be reached \(connect ETIMEDOUT\).*may name files that a real run would leave out/);
  assert.deepEqual(removedHere(workspace(), null, 'pictures').pictures, new Set());
});

test('before the first migration nothing can have been removed; a workspace that does not say which file is which stops the upload', async () => {
  const asked = await askRemoved(() => failing(Object.assign(new Error('relation "fh.change_log" does not exist'), { code: '42P01' })), false, quiet);
  const empty = mkdtempSync(join(tmpdir(), 'fh-removed-'));
  made.push(empty);
  assert.deepEqual([removedHere(empty, asked, 'pictures').pictures.size, removedHere(empty, asked, 'copies').copies.size], [0, 0]);
  assert.throws(() => removedHere(empty, { media: new Set(['m-mill']), files: new Set() }, 'pictures'), RemovedUnknown);
});
