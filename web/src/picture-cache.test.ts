import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PICTURES_KEPT, pictureCache } from './picture-cache.ts';

test('a picture is known once the server has sent it, and absent only once it was asked for and not sent', () => {
  const c = pictureCache<{ id: string }>(() => ({ who: 'ned', rev: 3, mark: 0 }));
  assert.deepEqual([c.get('a'), c.absent('a'), c.wanted(['a', 'a', '', 'b'])], [undefined, false, ['a', 'b']]);
  c.put([{ id: 'a' }], { rev: 3, mark: 0 }, ['a', 'b']);
  assert.deepEqual([c.get('a'), c.absent('a'), c.get('b'), c.absent('b'), c.wanted(['a', 'b', 'c'])], [{ id: 'a' }, false, undefined, true, ['c']]);
});

test('after the record changed, what is held still shows and is asked for again', () => {
  const now = { who: 'ned', rev: 3, mark: 0 }, c = pictureCache<{ id: string }>(() => now);
  c.put([{ id: 'a' }], { rev: 3, mark: 0 });
  now.rev = 4;
  assert.deepEqual([c.get('a'), c.wanted(['a'])], [{ id: 'a' }, ['a']]);
  c.put([], { rev: 4, mark: 0 }, ['a']);
  assert.deepEqual([c.get('a'), c.absent('a'), c.wanted(['a'])], [undefined, true, []]);
  now.mark = 1;
  assert.deepEqual(c.wanted(['a']), ['a']);
});

test('another session starts with nothing, and a very long visit keeps the latest', () => {
  const now = { who: 'ned', rev: 1, mark: 0 }, c = pictureCache<{ id: string }>(() => now);
  c.put(Array.from({ length: PICTURES_KEPT + 5 }, (_, i) => ({ id: 'm' + i })), { rev: 1, mark: 0 });
  assert.deepEqual([c.get('m4'), c.get('m5')], [undefined, { id: 'm5' }]);
  now.who = 'val';
  assert.deepEqual([c.get('m5'), c.wanted(['m5'])], [undefined, ['m5']]);
});
