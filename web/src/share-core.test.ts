/* npx tsx --test web/src/share-core.test.ts   (the words and small decisions of a share link) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { OFFLINE, PREVIEW_OVER, clockWords, lastsWords, makeRefusal, previewPictures, spanWords, stopRefusal, targetRoute } from './share-core.ts';

const MIN = 60000, HOUR = 60 * MIN;
/* local times, so that the words do not depend on the time zone the tests run in */
const NOW = new Date(2026, 11, 26, 15, 45);
const at = (ms: number): string => new Date(NOW.getTime() + ms).toISOString();
/* the space before AM and PM is a no-break one */
const plain = (s: string): string => s.replace(/\u00a0/g, ' ');

test('how long the preview has left, in words', () => {
  const spanSaid = (ms: number): string => plain(spanWords(ms));
  assert.equal(spanWords(4 * HOUR), '4\u00a0hours', 'the number stays with its word');
  assert.equal(spanSaid(4 * HOUR - 40000), '4 hours', 'a moment to make it does not show');
  assert.equal(spanSaid(4 * HOUR - 9 * MIN), 'about 4 hours');
  assert.equal(spanSaid(90 * MIN), 'about 2 hours');
  assert.equal(spanSaid(70 * MIN), 'about an hour');
  assert.equal(spanSaid(60 * MIN), 'an hour');
  assert.equal(spanSaid(25 * MIN), '25 minutes');
  assert.equal(spanSaid(20000), 'a minute');
});

test('the time it ends, saying so when that is another day', () => {
  assert.equal(plain(clockWords(new Date(2026, 11, 26, 19, 45), NOW, 'en-US')), '7:45 PM');
  assert.equal(plain(clockWords(new Date(2026, 11, 27, 1, 30), NOW, 'en-US')), '1:30 AM tomorrow');
});

test('the line under the link', () => {
  assert.equal(plain(lastsWords(at(4 * HOUR), NOW, 'en-US')), 'Anyone who gets this link sees this preview for 4 hours, until 7:45 PM. Opening the page always needs a family sign-in.');
  assert.equal(lastsWords(at(-MIN), NOW), PREVIEW_OVER);
  assert.equal(lastsWords(at(0), NOW), PREVIEW_OVER);
  assert.equal(lastsWords('not a time', NOW), PREVIEW_OVER);
});

test('the pictures of the preview: what a messaging app fetches, with something to fall back on', () => {
  assert.deepEqual(previewPictures('https://family.example/s/tok3n'), ['/s/tok3n/image', '/img/oaks.jpg']);
  assert.equal(previewPictures('https://family.example/s/tok3n/')[0], '/s/tok3n/image');
  assert.deepEqual(previewPictures('http://['), ['/img/oaks.jpg'], 'an address that cannot be read');
});

test('refusals in plain words, and whether to offer another try', () => {
  assert.equal(makeRefusal({ status: 429 }).retry, false);
  assert.match(makeRefusal({ status: 429 }).words, /Try again tomorrow\./);
  for (const status of [400, 403, 404, 409, 422]) assert.deepEqual(makeRefusal({ status }), { words: 'This page cannot be shared.', retry: false });
  assert.equal(makeRefusal({ status: 503 }).retry, true);
  assert.deepEqual(makeRefusal({ status: 0, code: 'network' }), { words: OFFLINE, retry: true });
  assert.deepEqual(makeRefusal({ status: 429, code: 'blocked', message: 'Wait a few minutes.' }), { words: 'Wait a few minutes.', retry: true });
  assert.deepEqual(makeRefusal(undefined), { words: OFFLINE, retry: true });
  assert.match(stopRefusal({ status: 0 }), /^The preview is still on: the server could not be reached\./);
  assert.match(stopRefusal({ status: 500 }), /^The preview is still on: the server ran into a problem\./);
  assert.equal(stopRefusal({ status: 403, message: 'Only its maker can.' }), 'The preview could not be stopped: Only its maker can.');
});

test('where a shared link leads', () => {
  assert.equal(targetRoute({ kind: 'person', id: 'abel-rowan', path: '/people/abel-rowan-1915' }, 'p-abel-rowan'), 'p-abel-rowan');
  assert.equal(targetRoute({ kind: 'person', id: 'abel-rowan', path: '' }, null), 'p-abel-rowan');
  assert.equal(targetRoute({ kind: 'story', id: 'the-crossing', path: '/stories/the-crossing' }, 's-the-crossing'), 's-the-crossing');
  /* a path that names another kind of page, or none, is not followed */
  assert.equal(targetRoute({ kind: 'story', id: 'the-crossing', path: '/admin' }, 'admin'), 's-the-crossing');
  assert.equal(targetRoute({ kind: 'place', id: 'old-mill', path: '/stories/places' }, 'stories-places'), 'stories-places');
  assert.equal(targetRoute({ kind: 'place', id: 'old-mill', path: '/anything' }, null), 'stories-places');
  assert.equal(targetRoute({ kind: 'person', id: '', path: '/people/x' }, 'p-x'), '');
  assert.equal(targetRoute(undefined, null), '');
});
