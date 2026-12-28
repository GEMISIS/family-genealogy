/* npx tsx --test web/src/ancestry.test.ts   (one person's ancestors by Ahnentafel number: web/src/ancestry.ts)

   Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { above, ancestorsOf, ancestryTiers, earliestBirth } from './ancestry.ts';
import type { AncestryPerson } from './ancestry.ts';

/* `kit`'s parents are `hal` and `mia`. `hal` is the son of `abe` and `bea`; `mia` of `ned` alone, and perhaps of
   `val`. `abe` is perhaps the son of `gus`, whose father is `sam`; `ned` is a son of `bea` too. */
const P: Record<string, AncestryPerson> = {
  kit: { sex: 'M', parents: ['hal', 'mia'] },
  hal: { sex: 'M', parents: ['abe', 'bea'], years: '1900 – 1970' },
  mia: { sex: 'F', parents: ['ned'], leadParents: ['val'], born: { d: 'c. 1902' } },
  abe: { sex: 'M', parents: [], leadParents: ['gus'], born: { d: '162? (baptised 1874)' } },
  bea: { sex: 'F', parents: [], years: 'd. 1940' },
  ned: { sex: 'M', parents: ['bea', 'gone'], status: 'lead', born: { d: '1801' } },
  val: { sex: 'F', parents: [] },
  gus: { sex: 'M', parents: ['sam'] },
  sam: { sex: 'M', parents: [] },
};
const of = (id: string): AncestryPerson | undefined => P[id];
const line = (leads: boolean): string => ancestorsOf('kit', leads, of).map((a) => a.id + ':' + a.ahn + (a.lead ? '?' : '')).join(' ');

test('in Ahnentafel order, someone met twice by the smaller number, nobody who is not in the record', () => {
  assert.equal(line(false), 'hal:2 mia:3 abe:4 bea:5 ned:6');
  assert.deepEqual(ancestorsOf('kit', false, of).map((a) => a.gen), [1, 1, 2, 2, 2]);
});
test('with leads, a possible parent stands where a proven one is missing, and so does everyone above them', () => {
  assert.equal(line(true), 'hal:2 mia:3 abe:4 bea:5 ned:6 val:7? gus:8? sam:16?');
});
test('the headline leaves out whoever is graded a lead; the leads are counted apart', () => {
  const t = ancestryTiers('kit', of);
  assert.deepEqual({ ancestors: t.ancestors, generations: t.generations, leads: t.leads }, { ancestors: 4, generations: 2, leads: 4 });
  assert.equal(earliestBirth(t.proven, of), 1874);
  assert.equal(earliestBirth([{ id: 'val' }], of), 0);
});
test('whom somebody comes down from: by proven links, and through a possible parent beside two proven ones too', () => {
  assert.deepEqual([...above('kit', false, of)], ['kit', 'hal', 'mia', 'abe', 'bea', 'ned', 'gone']);
  assert.deepEqual([...above('kit', true, of)], ['kit', 'hal', 'mia', 'abe', 'bea', 'ned', 'val', 'gus', 'gone', 'sam']);
  const two: Record<string, AncestryPerson> = { tom: { parents: ['hal', 'mia'], leadParents: ['gus'] } };
  assert.deepEqual([...above('tom', true, (id) => two[id])], ['tom', 'hal', 'mia', 'gus']);
});
