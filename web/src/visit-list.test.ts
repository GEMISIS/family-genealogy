import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ELSEWHERE, EVERY_KIND, NEAR, inPageOrder } from './visit-list.ts';

const place = (id: string, rg: string, relevance = 'context', near_home?: number) => ({ id, rg, relevance, ...(near_home ? { near_home } : {}) });
const ground = (place: string, rg: string) => ({ place, rg });
const regions = [{ id: 'US-OH', near: 1 }, { id: 'US-PA' }, { id: 'DE' }, { id: 'US-WI' }];
const entries = [place('a', 'DE'), place('b', 'US-OH'), place('c', 'US-PA', 'unit'), place('d', 'US-OH', 'names'), place('e', 'US-PA', 'context', 1), place('f', 'XX', 'names'), place('g', 'US-PA', 'names')];
const graves = [ground('g1', 'US-OH'), ground('g2', 'US-WI'), ground('g3', 'ZZ')];
const read = (s: { key: string; entries: { id: string }[]; grounds: { place: string }[] }[]) => s.map((x) => [x.key, x.entries.map((e) => e.id).join(''), x.grounds.map((g) => g.place).join()]);

test('near home first, what names an ancestor before context, then region by region, then what no region names', () => {
  assert.deepEqual(read(inPageOrder({ regions, entries, graves }, EVERY_KIND)), [
    [NEAR, 'dbe', 'g1'], ['US-PA', 'cg', ''], ['DE', 'a', ''], ['US-WI', '', 'g2'], [ELSEWHERE, 'f', 'g3'],
  ]);
});

test('a kind not shown is left out, and the burial grounds with the kind that names ancestors', () => {
  assert.deepEqual(read(inPageOrder({ regions, entries, graves }, { names: false, unit: true, context: false })), [[NEAR, '', ''], ['US-PA', 'c', '']]);
  assert.deepEqual(read(inPageOrder({ regions: [{ id: 'DE' }], entries: [place('a', 'DE')], graves: [] }, { names: false, unit: false, context: false })), []);
});

test('putting what is already in the page’s order in order again changes nothing', () => {
  const once = inPageOrder({ regions, entries, graves }, EVERY_KIND);
  assert.deepEqual(read(inPageOrder({ regions, entries: once.flatMap((s) => s.entries), graves }, EVERY_KIND)), read(once));
});
