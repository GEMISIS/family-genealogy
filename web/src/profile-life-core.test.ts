import test from 'node:test';
import assert from 'node:assert/strict';
import { andList, changedFields, chosen, dateKept, dateShown, duplicateWords, lifeChangePicture, lifeChangeRows, lifeChangeWords, lifeChipKey, lifeWhat, moved, openDuplicates, sameValue } from './profile-life-core.ts';
import { changeRows, changeWords, waitingFor } from './profile-core.ts';

test('the key of the entry a waiting change is about', () => {
  assert.equal(lifeChipKey({ op: 'journey-leave', id: 'j1' }), 'journey:j1');
  assert.equal(lifeChipKey({ op: 'picture-add', mediaId: 'm1' }), 'picture:m1');
  assert.equal(lifeChipKey({ op: 'picture-add' }), '');
  assert.equal(lifeChipKey({ op: 'service-edit', id: 's1' }), 'service:s1');
  assert.equal(lifeChipKey({ op: 'battle-remove', id: 's1', battleId: 'b2' }), 'battle:s1/b2');
  assert.equal(lifeChipKey({ op: 'life-edit', id: 'x' }), '');
});

test('a date left as it was shown is sent as it was written', () => {
  assert.equal(dateShown('12 Apr 1923'), '12 April 1923');
  assert.equal(dateKept('12 April 1923', '12 Apr 1923'), '12 Apr 1923');
  assert.equal(dateKept('13 April 1923', '12 Apr 1923'), '13 April 1923');
  assert.equal(dateKept('', ''), '');
});

test('only what was changed is sent, with what it was', () => {
  const was = { from: 'Leeds', to: 'York', vessel: '', stops: [{ place: 'Selby', date: '1996', note: '' }] };
  assert.equal(changedFields(was, { from: 'Leeds', to: 'York', vessel: '', stops: [{ place: 'Selby', date: '1996', note: '' }] }), null);
  assert.deepEqual(changedFields(was, { from: 'Leeds', to: 'Hull', vessel: null }), { changes: { to: 'Hull' }, was: { to: 'York' } });
  assert.deepEqual(changedFields({ unit: null }, { unit: 'Signals' }), { changes: { unit: 'Signals' }, was: { unit: null } });
  assert.ok(sameValue({ place: 'A', date: '', note: '' }, { place: 'A' }));
  assert.ok(!sameValue([{ place: 'A' }, { place: 'B' }], [{ place: 'B' }, { place: 'A' }]), 'order counts');
});

test('a list left at "not recorded" keeps what was there', () => {
  assert.equal(chosen('unknown', null, 'unknown'), null);
  assert.equal(chosen('unknown', 'unknown', 'unknown'), 'unknown');
  assert.equal(chosen('wounded', null, 'none-recorded'), 'wounded');
  assert.equal(chosen('', null, ''), null);
});

test('stops move up and down and stay inside the list', () => {
  assert.deepEqual(moved([1, 2, 3], 1, -1), [2, 1, 3]);
  assert.deepEqual(moved([1, 2, 3], 1, 1), [1, 3, 2]);
  assert.deepEqual(moved([1, 2, 3], 0, -1), [1, 2, 3]);
  assert.deepEqual(moved([1, 2, 3], 2, 1), [1, 2, 3]);
});

test('what will happen, in one line', () => {
  assert.equal(lifeWhat({ admin: true, onChange: 'admin', first: 'Bea' }), 'Shows straight away. It is kept in the change log.');
  assert.equal(lifeWhat({ admin: false, onChange: 'at-once', first: 'Bea' }), 'Shows straight away.');
  assert.equal(lifeWhat({ admin: false, onChange: 'admin', first: 'Bea', removal: true }), 'An administrator checks this before anything is taken away.');
  assert.equal(lifeWhat({ admin: false, onChange: 'subject', alsoAdmin: true, first: 'Bea' }), 'Bea is asked to agree, and then an administrator checks it.');
  assert.equal(lifeWhat({ admin: false, onChange: 'subject', first: 'Bea', shared: true }), 'Everyone else on it who has an account is asked to agree.');
  assert.equal(andList(['Bea', 'Lee', 'Gus']), 'Bea, Lee and Gus');
});

test('a waiting change of an entry is said in words, not as a picture of the profile', () => {
  assert.equal(lifeChangeWords({ op: 'journey-leave', label: 'Leeds → York' }), 'taking this person off the journey Leeds → York');
  assert.equal(changeWords({ op: 'picture-untag', label: 'At York' } as never), 'this person is not in a picture: At York');
  assert.equal(lifeChangeWords({ op: 'life-edit' }), '');
  const item = (key: string, before: unknown, after: unknown) => ({ key, before, after });
  assert.deepEqual(changeRows(item('picture:m', { mediaId: 'm', url: '/api/media/file/a.jpg', caption: 'Old' }, { mediaId: 'm', url: '/api/media/file/a.jpg', caption: 'New' })), [{ label: 'Caption', before: 'Old', after: 'New' }]);
  assert.deepEqual(lifeChangeRows(item('journey:j', { from: 'Leeds', to: 'York' }, null)), [{ label: 'Journey', before: 'Leeds → York', after: '' }]);
  assert.deepEqual(lifeChangeRows(item('journey:j', { from: 'Leeds', to: 'York', travellers: [{ name: 'Bea' }, { name: 'Lee' }] }, { from: 'Leeds', to: 'York', travellers: [{ name: 'Lee' }] })), [{ label: 'On the journey Leeds → York', before: 'Bea and Lee', after: 'Lee' }]);
  assert.deepEqual(lifeChangeRows(item('battle:s/b', { outcome: 'unharmed' }, { outcome: 'wounded' })), [{ label: 'What happened to them', before: 'Unharmed', after: 'Wounded' }]);
  assert.equal(lifeChangeRows(item('field:born', { born: {} }, { born: {} })), null);
});

test('the picture of a waiting picture change is shown, from the API only', () => {
  assert.equal(lifeChangePicture({ key: 'picture:m', before: null, after: { url: '/api/story/pictures/m/file' } } as never), '/api/story/pictures/m/file');
  assert.equal(lifeChangePicture({ key: 'picture:m', before: { url: '/api/media/file/a.jpg' }, after: null } as never), '/api/media/file/a.jpg');
  assert.equal(lifeChangePicture({ key: 'picture:m', before: null, after: { url: 'https://example.org/x.jpg' } } as never), '');
  assert.equal(lifeChangePicture({ key: 'journey:j', before: null, after: { url: '/api/media/file/a.jpg' } } as never), '');
});

test('a shared journey waits for the others, it is not "agreed" when sent', () => {
  assert.equal(waitingFor({ needs: 'subject', agreed: true, waitingOn: [{ id: 'o', name: 'Owen Rowan' }], op: { op: 'journey-edit' } as never }), 'Waiting for Owen to agree');
});

test('likely repeats: those kept for the visit are not counted', () => {
  const all = [{ keys: ['journey:a', 'journey:b'], why: 'x' }, { keys: ['life:c', 'life:d'], why: 'y' }];
  assert.equal(openDuplicates(all, new Set(), 'p').length, 2);
  assert.deepEqual(openDuplicates(all, new Set(['p journey:a|journey:b']), 'p'), [all[1]]);
  assert.equal(openDuplicates(all, new Set(['q journey:a|journey:b']), 'p').length, 2);
  assert.equal(duplicateWords(1), '1 entry looks like a repeat');
  assert.equal(duplicateWords(2), '2 entries look like repeats');
});
