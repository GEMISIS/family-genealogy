/**
 * Who is open for research is worked out for everybody at once (core/tree.ts `openedBy`). The rule is the one it always
 * was: here is the rule as it was asked of one person at a time, and the two agree on everybody in families of every shape.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ConsentLink, ResearchScope, TreeIndex } from '../src/core/tree';
import { buildIndex, researchScope } from '../src/core/tree';
import type { Person } from '../src/core/types';
import { readWorkspace } from '../src/db/importer';
import { fixturePeople } from './fixtures';
import { inventedTree, seeded } from './invented';

function reached(start: number, next: (i: number) => readonly number[]): Set<number> {
  const seen = new Set([start]);
  for (const i of seen) for (const j of next(i)) seen.add(j);
  return seen;
}

/** The rule as it stood: for the person and each husband or wife, whether a consenting member is among their ancestors or descendants. */
function asked(idx: TreeIndex, consents: readonly ConsentLink[], personId: string): ResearchScope | null {
  const start = idx.pos.get(personId);
  if (start === undefined) return null;
  if (idx.directLine[start]) return { open: true, reason: 'direct-line' };
  const otherwise = (): ResearchScope => (idx.unattached[start] ? { open: true, reason: 'unattached' } : { open: false, reason: 'closed' });
  const linked = new Map<number, string>();
  for (const c of consents) {
    const i = idx.pos.get(c.personId);
    if (i === undefined) continue;
    const seen = linked.get(i);
    if (seen === undefined || c.since < seen) linked.set(i, c.since);
  }
  let best = -1;
  let bestSince = '';
  for (const x of [start, ...(idx.spouses[start] as number[])]) {
    for (const i of [...reached(x, (j) => idx.parents[j]!), ...reached(x, (j) => idx.children[j]!.concat(idx.leadChildren[j]!))]) {
      const since = linked.get(i);
      if (since !== undefined && (best === -1 || since < bestSince || (since === bestSince && i < best))) [best, bestSince] = [i, since];
    }
  }
  return best === -1 ? otherwise() : { open: true, reason: 'consented', via: { personId: idx.people[best]!.id, name: idx.people[best]!.name } };
}

const sampleDir = join(import.meta.dirname, '..', '..', '..', 'sample');
const person = (id: string, more: Partial<Person> = {}): Person => ({ id, name: id, parents: [], spouses: [], src: [], gen: null, ...more }) as Person;
const families: [string, () => Person[]][] = [
  ['the test family', fixturePeople],
  ...(existsSync(join(sampleDir, 'site', 'data', 'people.json')) ? ([['the sample family', () => readWorkspace(sampleDir).people]] as [string, () => Person[]][]) : []),
  ...([[40, 4, 1], [150, 6, 2], [300, 3, 3], [400, 20, 4], [600, 12, 5], [600, 40, 6]] as const).map(([n, g, seed]): [string, () => Person[]] => [`${n} invented people in ${g} generations`, () => inventedTree(n, g, seed)]),
  // what bad data can hold: somebody their own ancestor, by proven and by possible links, and married to a descendant
  ['a family that goes round in a circle', () => [person('ned', { parents: ['tom'], living: 1 }), person('tom', { parents: ['val'], spouses: [{ id: 'ned' }] }), person('val', { parents: ['ned'], leadParents: ['ivy'] }), person('ivy', { leadParents: ['ned'], spouses: [{ id: 'sam' }] }), person('sam', { living: 1 }), person('kit', { gen: 0, living: 1 })]],
];

describe('who is open for research', () => {
  it.each(families)('%s: the answer for everybody is the one each would get by themselves', (_name, make) => {
    const people = make();
    const idx = buildIndex(people);
    const rnd = seeded(people.length);
    const someone = () => people[Math.floor(rnd() * people.length)]!.id;
    const day = () => `2026-0${1 + Math.floor(rnd() * 3)}-01`;
    const lists: ConsentLink[][] = [[], [{ personId: 'nobody', since: '2026-01-01' }]];
    for (let i = 0; i < 12; i++) lists.push(Array.from({ length: 1 + Math.floor(rnd() * (i < 6 ? 2 : 9)) }, () => ({ personId: someone(), since: day() })));
    const reasons = new Set<string>();
    for (const consents of lists) {
      for (const p of people) {
        const got = researchScope(idx, consents, p.id);
        expect(got, `${p.id} ${JSON.stringify(consents)}`).toEqual(asked(idx, consents, p.id));
        reasons.add(got!.reason);
      }
      expect(researchScope(idx, consents, 'nobody')).toBeNull();
    }
    expect(reasons.size).toBeGreaterThan(1);
  });

  it('a consent switched on or off is a new answer at once, whoever was asked about before', () => {
    const idx = buildIndex(inventedTree(300, 6, 9));
    const closed = idx.people.find((p) => researchScope(idx, [], p.id)!.reason === 'closed')!.id;
    const on = [{ personId: closed, since: '2026-01-01' }];
    expect(researchScope(idx, on, closed)).toMatchObject({ open: true, reason: 'consented', via: { personId: closed } });
    expect(researchScope(idx, [], closed)).toEqual({ open: false, reason: 'closed' });
    expect(researchScope(idx, [...on], closed)!.open).toBe(true);
  });
});
