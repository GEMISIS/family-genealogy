import assert from 'node:assert/strict';
import { test } from 'node:test';
import { peopleNamed } from './suggestion-people.ts';

test('the person it is about, and an end of line that was looked at again', () => {
  assert.deepEqual(peopleNamed([{ personId: 'abe', wallId: 'kit' }]), ['abe', 'kit']);
  assert.deepEqual(peopleNamed([{ personId: null }]), []);
});

test('a journey’s travellers and a fact’s person, as proposed and as they stand now', () => {
  assert.deepEqual(peopleNamed([{ personId: 'abe', proposed: { journey: { people: [{ id: 'abe' }, { id: 'hal' }] } }, replaces: { people: [{ id: 'ned' }, {}] } }]), ['abe', 'hal', 'ned']);
  assert.deepEqual(peopleNamed([{ proposed: { fact: { type: 'occupation', person: 'val' } }, replaces: { subject: 'tom' } }]), ['val', 'tom']);
});

test('an idea for a story and a change to a life story', () => {
  assert.deepEqual(peopleNamed([{ proposed: { pitch: { pitch: 'A mill', people: ['bea', 'ivy', 7] } } }]), ['bea', 'ivy']);
  assert.deepEqual(peopleNamed([{ kind: 'profile', profile: { lifeStory: { refs: { people: { sam: { id: 'sam', name: 'Sam Rowan' } } } } } }]), ['sam']);
});

test('whatever else was sent is left alone', () => {
  assert.deepEqual(peopleNamed([{ proposed: { journey: 'soon', fact: ['mia'], born: { d: '1872' } }, replaces: null }]), []);
});

/* pieces of a review, as review-core.ts has them: `after` is what is proposed */
const item = (_key: string, more: object = {}): object => ({ kind: 'profile', personId: 'abel', before: null, after: null, ...more });
const free = (kind: string): object => ({ kind, before: null, after: null });

test('whom a review names: the person each piece is about, and those inside the changes', () => {
  assert.deepEqual(peopleNamed([item('life:new'), free('other')]), ['abel']);
  /* a life story: the links of both sides, of its paragraphs, and whom a new picture shows */
  const story = item('field:narrative', {
    before: { narrative: 'With [Gus](person:gus).' }, after: { narrative: 'With [Kit](person:kit) and [Kit](person:kit).' },
    lifeStory: { blocks: [{ op: 'changed', before: '[Hal](person:hal)', after: '[Ned](person:ned)' }], refs: { people: { val: {} } }, newPictures: [{ id: 'p1', people: ['tom'] }] },
  });
  assert.deepEqual(peopleNamed([story]), ['abel', 'gus', 'kit', 'hal', 'ned', 'val', 'tom']);
});

test('whom a suggestion names: a journey, a fact, an idea for a story, what it replaces, a change to a page', () => {
  assert.deepEqual(peopleNamed([{ ...free('journey'), after: { journey: { people: [{ id: 'bea' }, {}] } } }, { personId: 'ivy', wallId: 'sam', proposed: { fact: { type: 'occupation', person: 'mia' } }, replaces: { subject: 'tom' } }]), ['bea', 'ivy', 'sam', 'mia', 'tom']);
  assert.deepEqual(peopleNamed([{ proposed: { pitch: { people: ['gus', 7] } } }, { kind: 'profile', profile: { personId: 'kit', before: { narrative: '[Hal](person:hal)' } } }]), ['gus', 'kit', 'hal']);
  assert.deepEqual(peopleNamed([{ proposed: { journey: 'soon', born: { d: '1872' } }, replaces: null }, { personId: null }]), []);
});
