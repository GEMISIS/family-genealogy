import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decadeOf, groupsOf, jumpsOf, listingOf } from './journey-list.ts';

const j = (id: string, left: number | null, arrived: number | null = null, people: string[] = []) => ({ id, depart: { year: left }, arrive: { year: arrived }, people });
const all = [j('a', 1788, null, ['abe']), j('b', 1851, null, ['kit']), j('c', 1859, null, ['hal']), j('d', null, 1923, ['abe']), j('e', null, null, ['ned'])];
const theirs = (x: { people: string[] }): boolean => x.people.includes('abe');
const any = (): boolean => true;

test('a journey is placed at the year it left, else the year it arrived', () => {
  assert.equal(decadeOf(j('x', 1851, 1860)), 1850);
  assert.equal(decadeOf(j('x', null, 1923)), 1920);
  assert.equal(decadeOf(j('x', null)), null);
});

test('everyone’s: counted by decade in the list’s order, the undated last', () => {
  const r = listingOf(all, theirs, any, false);
  assert.deepEqual([r.total, r.all, r.inFamily, r.everyone], [5, 5, 2, true]);
  assert.deepEqual(r.decades, [[1780, 1], [1850, 2], [1920, 1], [null, 1]]);
});

test('the family’s, and a search within them', () => {
  const r = listingOf(all, theirs, any, true);
  assert.deepEqual(r.journeys.map((x) => x.id), ['a', 'd']);
  assert.deepEqual([r.total, r.all, r.inFamily, r.everyone], [2, 5, 2, false]);
  const none = listingOf(all, theirs, () => false, true);
  assert.deepEqual([none.total, none.inFamily, none.everyone, none.decades], [0, 2, false, []]);
});

test('a family with no journey of its own is shown everyone’s; no family to narrow to is everyone', () => {
  const r = listingOf(all, () => false, any, true);
  assert.deepEqual([r.total, r.inFamily, r.everyone], [5, 0, true]);
  const nobody = listingOf(all, null, any, true);
  assert.deepEqual([nobody.total, nobody.inFamily, nobody.everyone], [5, 5, true]);
});

test('rows held so far stand under their decades, with the whole decade’s count', () => {
  const { decades } = listingOf(all, null, any, false);
  const groups = groupsOf(decades, all.slice(0, 2));
  assert.deepEqual(groups.map((g) => [g.id, g.title, g.count, g.rows.length]), [['1780', '1780s', 1, 1], ['1850', '1850s', 2, 1]]);
  assert.deepEqual(groupsOf(decades, all).map((g) => g.title), ['1780s', '1850s', '1920s', 'Date not known']);
});

test('one step down the list for each century, and the undated, each with the row it starts at', () => {
  const { decades } = listingOf(all, null, any, false);
  assert.deepEqual(jumpsOf(decades), [
    { label: '1700s', id: '1780', at: 0 }, { label: '1800s', id: '1850', at: 1 }, { label: '1900s', id: '1920', at: 3 }, { label: 'Date not known', id: 'undated', at: 4 },
  ]);
});
