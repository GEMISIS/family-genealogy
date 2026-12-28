import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PLACES_PER_STORY, placesConcerning } from './visit-rank.ts';

const at = (id: string, people: string[], relevance = 'context', near_home?: 1) => ({ id, relevance, people: people.map((x) => ({ id: x })), ...(near_home ? { near_home } : {}) });
const ids = (l: { entry: { id: string } }[]): string[] => l.map((x) => x.entry.id);

test('the places that share most of the people come first, then the closest to the family, then near home, then the record’s order', () => {
  const all = [at('far', ['gus']), at('home', ['gus'], 'context', 1), at('unit', ['kit'], 'unit'), at('named', ['gus'], 'names'), at('both', ['gus', 'kit']), at('nobody', []), at('other', ['ned'])];
  assert.deepEqual(ids(placesConcerning(all, new Set(['gus', 'kit']))), ['both', 'named', 'unit', 'home', 'far']);
  assert.deepEqual(placesConcerning(all, new Set(['val'])), []);
});

test('a few stand under a story, and what was already picked out is ranked the same again', () => {
  const all = Array.from({ length: 20 }, (_, i) => at('v' + i, i % 3 ? ['gus'] : ['gus', 'kit'])), who = new Set(['gus', 'kit']), first = placesConcerning(all, who);
  assert.equal(first.length, PLACES_PER_STORY);
  assert.deepEqual(placesConcerning(first.map((x) => x.entry), who), first);
});
