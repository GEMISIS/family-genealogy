/* npx tsx --test web/src/grown.test.ts   (a record that grew on the site: web/src/grown.ts, and Home's tree of it) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SMALL_TREE, grownOnSite, nextSteps } from './grown.ts';
import { confirmedAncestors, sureOf } from './tree3d-shape.ts';

test('a record that was imported says when it was built; one that began empty does not', () => {
  assert.equal(grownOnSite({ built: '2026-01-01' }), false);
  for (const meta of [{}, { built: '' }, null, undefined]) assert.equal(grownOnSite(meta), true);
});

test('Home’s tree has whoever was entered on somebody’s word, in a record that grew on the site only', () => {
  const people: Record<string, { parents?: string[]; sex?: string; status?: string; possible?: number }> = {
    me: { parents: ['pa', 'ma'], status: 'confirmed' }, pa: { sex: 'M', status: 'probable', parents: ['gran'] }, ma: { sex: 'F', status: 'confirmed', parents: ['lead'] },
    gran: { sex: 'F', status: 'probable' }, lead: { sex: 'M', status: 'lead' },
  };
  const line = (onSite?: boolean) => confirmedAncestors('me', (id) => people[id], onSite).map((a) => [a.id, a.ahn]);
  assert.deepEqual(line(), [['ma', 3]]);
  assert.deepEqual(line(true), [['pa', 2], ['ma', 3], ['gran', 5]]);
  assert.equal(sureOf({ status: 'probable', possible: 1 }, true), false);
  assert.equal(sureOf({ status: 'unknown' }, true), false);
});

test('what to do next: ticked as it is done, and gone once the family has grown', () => {
  const t = { parents: 0, partners: 0, children: 0, birthplace: false, people: 1 };
  const done = (more: Partial<typeof t>) => nextSteps({ ...t, ...more })?.filter((s) => s.done).map((s) => s.id);
  assert.deepEqual(done({}), []);
  assert.deepEqual(done({ parents: 1 }), []);
  assert.deepEqual(done({ parents: 2, children: 1, birthplace: true, people: 5 }), ['parents', 'family', 'yourself']);
  assert.equal(nextSteps({ ...t, people: SMALL_TREE + 1 }), null);
});
