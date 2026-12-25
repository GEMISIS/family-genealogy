/* tools/lib/media-ids.ts: one id for each picture, as the import would store a picture listed twice */
import test from 'node:test';
import assert from 'node:assert/strict';
import { uniqueMediaIds } from './lib/media-ids.ts';

test('the first picture with an id keeps it; the later ones are <id>--2, <id>--3; other ids never move', () => {
  const unique = uniqueMediaIds();
  assert.deepEqual(['a--x', 'b--y', 'a--x', 'c--z', 'a--x', 'b--y'].map(unique), ['a--x', 'b--y', 'a--x--2', 'c--z', 'a--x--3', 'b--y--2']);
});

test('an id made up for a repeat passes over one the research already uses', () => {
  const unique = uniqueMediaIds();
  assert.deepEqual(['a--x', 'a--x--2', 'a--x'].map(unique), ['a--x', 'a--x--2', 'a--x--3']);
});
