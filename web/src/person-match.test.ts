/* npx tsx --test web/src/person-match.test.ts   (names typed for someone new: web/src/person-match.ts) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateIds, childOf, foldName, nameWords, proposalProblem, proposedYears, relationWords, sameName } from './person-match.ts';

const people = [
  { id: 'abel-rowan-1915', name: 'Abel Rowan' },
  { id: 'abel-rowan-1880', name: 'Abel James Rowan' },
  { id: 'edith-thorne', name: 'Édith Thorne' },
  { id: 'edith-rowan', name: 'Edith Rowan', aka: ['Edith Thorne'] },
  { id: 'hugh-rowan', name: 'Hugh “Hughie” Rowan' },
  { id: 'nora-quill', name: 'Nora' },
];

test('names fold: case, accents, spacing and nicknames do not count', () => {
  assert.equal(foldName('  ÉDITH   Thorne '), 'edith thorne');
  assert.equal(foldName('Hugh “Hughie” Rowan'), 'hugh rowan');
  assert.equal(foldName('Jörg Straße'), 'jorg strasse');
  assert.deepEqual(nameWords('Rev. Silas Sedge'), ['silas', 'sedge']);
});

test('the same first name and surname are listed, whole names first', () => {
  const hits = sameName('abel rowan', people);
  assert.deepEqual(hits.map((h) => [h.person.id, h.whole]), [['abel-rowan-1915', true], ['abel-rowan-1880', false]]);
});

test('another name a person was known by counts, and accents do not', () => {
  const hits = sameName('Edith Thorne', people);
  assert.deepEqual(hits.map((h) => h.person.id).sort(), ['edith-rowan', 'edith-thorne']);
  assert.ok(hits.every((h) => h.whole));
});

test('a nickname in the record does not hide a namesake', () => {
  assert.deepEqual(sameName('Hugh Rowan', people).map((h) => h.person.id), ['hugh-rowan']);
});

test('one word, or another surname, matches nobody', () => {
  assert.deepEqual(sameName('Abel', people), []);
  assert.deepEqual(sameName('Nora', people), []);
  assert.deepEqual(sameName('Abel Fenn', people), []);
  assert.deepEqual(sameName('Walter Rowan', people), []);
});

test('the list is cut at the limit', () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ id: 'p' + i, name: 'Abel Rowan' }));
  assert.equal(sameName('Abel Rowan', many, 3).length, 3);
});

test('the words for someone proposed', () => {
  assert.equal(childOf([]), '');
  assert.equal(childOf(['Abel Rowan']), 'child of Abel Rowan');
  assert.equal(childOf(['Abel Rowan', 'Edith Thorne']), 'child of Abel Rowan and Edith Thorne');
  assert.equal(proposedYears({ born: 'about 1920', died: '1988' }), 'about 1920 – 1988');
  assert.equal(proposedYears({ born: '1961', living: true }), 'born 1961, living');
  assert.equal(proposedYears({ died: '1890' }), 'died 1890');
  assert.equal(proposedYears({}), '');
  assert.equal(relationWords('spouse'), 'the husband, wife or partner of');
});

test('a proposal is checked against the API’s bounds', () => {
  assert.equal(proposalProblem({ name: 'Ada Rowan' }), null);
  assert.equal(proposalProblem({ name: 'A' })?.field, 'name');
  assert.equal(proposalProblem({ name: 'Ada <b>' })?.field, 'name');
  assert.equal(proposalProblem({ name: 'Ada Rowan', living: true, died: '1990' })?.field, 'died');
  assert.equal(proposalProblem({ name: 'Ada Rowan', note: 'x'.repeat(301) })?.field, 'note');
  assert.equal(proposalProblem({ name: 'Ada Rowan', birthMiddle: 'May', birthSurname: 'Voss' }), null);
  assert.equal(proposalProblem({ name: 'Ada Rowan', birthMiddle: '<May>' })?.field, 'birthMiddle');
  assert.equal(proposalProblem({ name: 'Ada Rowan', birthSurname: 'V<' })?.field, 'birthSurname');
});

test('the server\'s candidates become ids; none means the caller guesses', () => {
  assert.deepEqual(candidateIds({ candidates: [{ personId: 'a' }, { personId: 'b' }, { personId: 'a' }, { name: 'x' }] }), ['a', 'b']);
  assert.equal(candidateIds({ candidates: [] }), null);
  assert.equal(candidateIds({}), null);
  assert.equal(candidateIds(undefined), null);
});
