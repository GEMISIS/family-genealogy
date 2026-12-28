import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PICTURES_AT_ONCE, PICTURES_KEPT, pictureCache, pictureNeeds } from './picture-cache.ts';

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

test('a picture that came with a story is enough to draw, and is asked for again when its marks are wanted', () => {
  interface Pic { id: string; tags?: unknown }
  const now = { who: 'ned', rev: 3, mark: 0 }, c = pictureCache<Pic>(() => now);
  c.hear([{ id: 'a' }]);
  assert.deepEqual([c.get('a'), c.wanted(['a']), c.wanted(['a'], true)], [{ id: 'a' }, [], ['a']]);
  c.put([{ id: 'a', tags: [] }], { rev: 3, mark: 0 }, ['a']);
  assert.deepEqual(c.wanted(['a'], true), []);
  /* heard of again with less: what is known stands, of an older record too */
  c.hear([{ id: 'a' }]);
  now.rev = 4;
  c.hear([{ id: 'a' }]);
  assert.deepEqual([c.get('a'), c.wanted(['a'])], [{ id: 'a', tags: [] }, ['a']]);
  assert.deepEqual(c.wanted(['no picture', 'x'.repeat(201)]), [], 'what is no id is not asked for');
});

test('pictures needed at the same time are asked for together, and one on its way once', async () => {
  const c = pictureCache<{ id: string; tags?: unknown }>(() => ({ who: 'ned', rev: 1, mark: 0 })), asked: string[][] = [];
  const need = pictureNeeds(c.wanted, async (ids) => { asked.push(ids); await null; c.put(ids.slice(0, 150).map((id) => ({ id, tags: [] })), { rev: 1, mark: 0 }, ids.slice(0, 150)); }, () => 0);
  await Promise.all([need(['a', 'b']), need(['b', 'c'])]);
  assert.deepEqual(asked, [['a', 'b', 'c']]);
  await need(['a', 'c']);
  assert.equal(asked.length, 1);
  /* more than one request holds, and an answer cut short is followed */
  await need(Array.from({ length: PICTURES_AT_ONCE + 10 }, (_, i) => 'm' + i));
  assert.deepEqual(asked.slice(1).map((l) => l.length).sort((x, y) => x - y), [10, 50, PICTURES_AT_ONCE]);
  assert.deepEqual(c.wanted(['m0', 'm199', 'm209']), []);
});

test('a request that fails is told to whoever asked, and can be made again', async () => {
  const c = pictureCache<{ id: string }>(() => ({ who: 'ned', rev: 1, mark: 0 }));
  let fails = true;
  const need = pictureNeeds(c.wanted, async (ids) => { if (fails) throw new Error('away'); c.put([], { rev: 1, mark: 0 }, ids); }, () => 0);
  await assert.rejects(need(['a']), /away/);
  fails = false;
  await need(['a']);
  assert.ok(c.absent('a'));
});
