/* npx tsx --test web/src/parts.test.ts   (a long list read in pages: web/src/parts.ts)

   Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readPages } from './parts.ts';

const names = ['abe', 'bea', 'gus', 'hal', 'ivy', 'kit', 'mia', 'ned', 'sam', 'tom', 'val', 'ada', 'ben', 'cy'];

test('pages by offset are read until the total is reached', async () => {
  const asked: number[] = [];
  const page = (offset: number) => { asked.push(offset); return Promise.resolve({ total: names.length, rows: names.slice(offset, offset + 5) }); };
  assert.deepEqual(await readPages(page, 20), { total: 14, rows: names });
  assert.deepEqual(asked, [0, 5, 10]);
  /* no more than so many pages: the total says how many were left out */
  assert.deepEqual(await readPages(page, 2), { total: 14, rows: names.slice(0, 10) });
});
