import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suggestionPeople } from './suggestion-people.ts';

test('the person it is about, and an end of line that was looked at again', () => {
  assert.deepEqual(suggestionPeople({ personId: 'abe', wallId: 'kit' }), ['abe', 'kit']);
  assert.deepEqual(suggestionPeople({ personId: null }), []);
});

test('a journey’s travellers and a fact’s person, as proposed and as they stand now', () => {
  assert.deepEqual(suggestionPeople({ personId: 'abe', proposed: { journey: { people: [{ id: 'abe' }, { id: 'hal' }] } }, replaces: { people: [{ id: 'ned' }, {}] } }), ['abe', 'hal', 'ned']);
  assert.deepEqual(suggestionPeople({ proposed: { fact: { type: 'occupation', person: 'val' } }, replaces: { subject: 'tom' } }), ['val', 'tom']);
});

test('an idea for a story and a change to a life story', () => {
  assert.deepEqual(suggestionPeople({ proposed: { pitch: { pitch: 'A mill', people: ['bea', 'ivy', 7] } } }), ['bea', 'ivy']);
  assert.deepEqual(suggestionPeople({ kind: 'profile', profile: { lifeStory: { refs: { people: { sam: { id: 'sam', name: 'Sam Rowan' } } } } } }), ['sam']);
});

test('whatever else was sent is left alone', () => {
  assert.deepEqual(suggestionPeople({ proposed: { journey: 'soon', fact: ['mia'], born: { d: '1872' } }, replaces: null }), []);
});
