import assert from 'node:assert/strict';
import { test } from 'node:test';
import { logRefs } from './log-refs.ts';
import type { LogEntry } from './log-refs.ts';

const change = (table: string, rowId: string, after: unknown = null, before: unknown = null): LogEntry => ({ table, rowId, before, after });
const people = (...c: LogEntry[]): string[] => logRefs(c).people;

test('a row that is a person, or part of one, or a link between two', () => {
  assert.deepEqual(people(change('person', 'gus'), change('person-names', 'kit'), change('field', 'hal/born'), change('parent_link', 'abe|ned'), change('partnership', 'ivy~sam')), ['gus', 'kit', 'hal', 'abe', 'ned', 'ivy', 'sam']);
  assert.deepEqual(people(change('partnership', 'p-9', { person_a_id: 'val', person_b_id: 'tom' })), ['val', 'tom']);
});

test('a citation names whom it is cited for; another row names whose it is', () => {
  assert.deepEqual(people(change('citation', '12', { child_id: 'bea', parent_id: 'mia' }), change('citation', '13', null, { partnershipId: 'gus~ivy' }), change('event', 'e1', { person_id: 'abe' }), change('account', 'acc', { person_id: 'hal' }), change('source', 's2', { title: 'x' })), ['bea', 'mia', 'gus', 'ivy', 'abe']);
});

test('an invitation the site emailed names whom it is for', () => {
  assert.deepEqual(people({ ...change('invite', '0123456789abcdef'), invited: { personId: 'bea' } }), ['bea']);
});

test('who is in a picture, and pictures themselves', () => {
  assert.deepEqual(logRefs([change('media_person', 'm1~gus'), change('media', 'm2'), change('media_person', 't9', { media_id: 'm3', person_id: 'kit' })]), { people: ['gus', 'kit'], pictures: ['m1', 'm2', 'm3'] });
});
