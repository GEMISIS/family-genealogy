/* npx tsx --test web/src/kin-draw.test.ts   (the small tree on a person's page: web/src/kin-draw.ts)

   Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { tieHtml } from './kin-draw.ts';
import type { Look } from './kin-draw.ts';
import type { Tie } from './kinship.ts';

const look: Look = {
  face: (id) => ({ name: id === 'kit' ? 'You' : id + ' Rowan', first: id === 'kit' ? 'you' : id, sub: 'b. 1901', side: 'side-p', sex: id === 'hal' ? 'M' : 'F', here: id === 'val' }),
  wed: () => 'married',
};
/* what is read, in order, one piece between bars */
const read = (html: string): string => html.replace(/<small>[^<]*<\/small>/g, '').replace(/<[^>]+>/g, '|').split('|').filter(Boolean).join(' | ');

test('one line: a list from the top down, the marriage said between the two, and whose child follows', () => {
  const t: Tie = { of: 'other', shared: [], arms: [[{ id: 'rex' }, { id: 'mia', by: 'married' }, { id: 'hal', by: 'child' }]] };
  const html = tieHtml(t, look);
  assert.match(html, /^<ol class="lineage"><li class="to-wed">/);
  assert.equal(read(html), 'rex Rowan | married | mia Rowan | mia’s son | hal Rowan');
  assert.equal(html.match(/<li/g)!.length, 3);
});

test('two branches: the couple they share on top, then a named list down each', () => {
  const t: Tie = { of: 'other', shared: ['abe', 'bea'], arms: [[{ id: 'val' }], [{ id: 'hal' }, { id: 'kit', by: 'child' }]] };
  const html = tieHtml(t, look);
  assert.match(html, /<ul class="kin-top two" aria-label="Shared ancestors">/);
  assert.match(html, /<ol aria-label="Down to val">/);
  assert.match(html, /<ol aria-label="Down to you">/);
  assert.equal(read(html), 'abe Rowan | bea Rowan | val Rowan | hal Rowan | You');
  /* every name leads to that person's page, and the page's own person is marked */
  assert.deepEqual(Array.from(html.matchAll(/href="#p-([a-z]+)"/g), (m) => m[1]), ['abe', 'bea', 'val', 'hal', 'kit']);
  assert.match(html, /<a href="#p-val" class="side-p me" aria-current="page">/);
  assert.equal(html.match(/aria-current/g)!.length, 1);
});

test('an unproven link is said where it stands, in a branch’s head too', () => {
  const t: Tie = { of: 'other', shared: ['gus'], arms: [[{ id: 'sam' }], [{ id: 'abe', unproven: true }, { id: 'hal', by: 'child' }, { id: 'kit', by: 'child', unproven: true }]] };
  const html = tieHtml(t, look);
  assert.match(html, /<ul class="kin-top" aria-label="Shared ancestor">/);
  assert.equal(read(html), 'gus Rowan | sam Rowan | not proven | abe Rowan | hal Rowan | not proven | You');
  assert.match(html, /<li class="to-lead">/);
});

test('a step tie: the heads of the two branches are said to be married', () => {
  const t: Tie = { of: 'other', shared: [], wed: true, arms: [[{ id: 'ned' }, { id: 'ivy', by: 'child' }], [{ id: 'mia' }, { id: 'kit', by: 'child' }]] };
  assert.equal(read(tieHtml(t, look)), 'ned and mia are  | married | ned Rowan | ivy Rowan | mia Rowan | You');
});

test('a name is never taken as markup', () => {
  const bad: Look = { ...look, face: () => ({ name: '<b>', first: '"x"', sub: '<i>', side: 'side-p' }) };
  const html = tieHtml({ of: 'other', shared: ['a'], arms: [[{ id: 'b"' }], [{ id: 'c' }]] }, bad);
  assert.ok(!/<b>|<i>|b""/.test(html));
});
