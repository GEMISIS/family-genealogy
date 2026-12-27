/* npx tsx --test web/src/kinship.test.ts   (what one person is to another, and the tree of it: web/src/kinship.ts)

   Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { anchor, bare, buildGraph, relate, tieOf, tiePeople } from './kinship.ts';
import type { Tie, TieStep } from './kinship.ts';
import type { LightPerson } from './types.ts';

const person = (id: string, sex: 'M' | 'F', parents: string[] = [], spouses: string[] = [], more: Partial<LightPerson> = {}): LightPerson => (
  { id, name: id, sex, parents, spouses: spouses.map((s) => ({ id: s })), ...more } as LightPerson
);
/* Seen from `kit`. `abe` and `bea` had `hal` and `val`; `gus`, perhaps `abe`'s father, had `sam` too. `hal` and
   `mia` had `kit`; `mia` later married `ned`, who has `ivy`. `hal` and `dot` had `joy`. `kit` married `lou`, whose
   parents are `tom` and `una` and whose brother is `max`. `kit` and `lou` had `pip`, who had `oz`. */
const FAMILY: LightPerson[] = [
  person('gus', 'M'),
  person('sam', 'F', ['gus']),
  person('abe', 'M', [], ['bea'], { leadParents: ['gus'] }),
  person('bea', 'F', [], ['abe']),
  person('hal', 'M', ['abe', 'bea'], ['mia']),
  person('val', 'F', ['abe', 'bea'], ['rex']),
  person('rex', 'M', [], ['val']),
  person('mia', 'F', [], ['hal', 'ned']),
  person('kit', 'M', ['hal', 'mia'], ['lou'], { steps: [{ id: 'ned', kind: 'step' }] as LightPerson['steps'] }),
  person('joy', 'F', ['hal', 'dot']),
  person('dot', 'F'),
  person('ned', 'M', [], ['mia']),
  person('ivy', 'F', ['ned']),
  /* a cousin and the cousin's line: Fay, Zia, Ren */
  person('fay', 'F', ['val'], ['cal']),
  person('cal', 'M', [], ['fay']),
  person('zia', 'F', ['fay']),
  person('ren', 'M', ['zia']),
  person('lou', 'F', ['tom', 'una'], ['kit']),
  person('tom', 'M', [], ['una']),
  person('una', 'F', [], ['tom']),
  person('max', 'M', ['tom', 'una']),
  person('pip', 'M', ['kit', 'lou']),
  person('oz', 'M', ['pip']),
  person('zed', 'M'),
];
const g = buildGraph(FAMILY);
function related(a: string, b = 'kit'): { words: string; tie: Tie } | null {
  const to = g.pos.get(b)!, w = relate(g, g.pos.get(a)!, anchor(g, to), () => (g.withLeads ? anchor(g.withLeads, to) : null));
  return w ? { words: bare(w), tie: tieOf(g, w) } : null;
}
/* "abe > hal = mia": ">" a child of the one before, "=" married to them, "?" an unproven link above */
const line = (steps: TieStep[]): string => steps.map((s) => (s.by === 'married' ? '= ' : s.by === 'child' ? '> ' : '') + (s.unproven ? '?' : '') + s.id).join(' ');
function drawn(a: string, b = 'kit'): { words: string; of: string; shared: string[]; arms: string[]; wed: boolean } {
  const r = related(a, b)!;
  return { words: r.words, of: r.tie.of, shared: r.tie.shared, arms: r.tie.arms.map(line), wed: !!r.tie.wed };
}

test('a direct ancestor is one line from them down', () => {
  assert.deepEqual(drawn('abe'), { words: 'grandfather', of: 'ancestor', shared: [], arms: ['abe > hal > kit'], wed: false });
});

test('a direct descendant is one line down to them', () => {
  assert.deepEqual(drawn('oz'), { words: 'grandson', of: 'descendant', shared: [], arms: ['kit > pip > oz'], wed: false });
});

test('blood relatives: both of the couple on top, the person in one branch and the starting person in the other', () => {
  assert.deepEqual(drawn('val'), { words: 'aunt', of: 'other', shared: ['abe', 'bea'], arms: ['val', 'hal > kit'], wed: false });
  assert.deepEqual(drawn('fay'), { words: '1st cousin', of: 'other', shared: ['abe', 'bea'], arms: ['val > fay', 'hal > kit'], wed: false });
  assert.deepEqual(drawn('hal', 'val').words, 'brother');
  assert.deepEqual(drawn('kit', 'val'), { words: 'nephew', of: 'other', shared: ['abe', 'bea'], arms: ['hal > kit', 'val'], wed: false });
});

test('a cousin with branches of unequal length', () => {
  assert.deepEqual(drawn('ren'), { words: '1st cousin twice removed', of: 'other', shared: ['abe', 'bea'], arms: ['val > fay > zia > ren', 'hal > kit'], wed: false });
});

test('half: only the one parent the two branches share', () => {
  assert.deepEqual(drawn('joy'), { words: 'half-sister', of: 'other', shared: ['hal'], arms: ['joy', 'kit'], wed: false });
});

test('by marriage on the person’s side: married at the foot of their branch, or at the head of the line', () => {
  assert.deepEqual(drawn('rex'), { words: 'husband of aunt', of: 'other', shared: ['abe', 'bea'], arms: ['val = rex', 'hal > kit'], wed: false });
  assert.deepEqual(drawn('cal').arms, ['val > fay = cal', 'hal > kit']);
  assert.deepEqual(drawn('lou', 'hal'), { words: 'daughter-in-law', of: 'other', shared: [], arms: ['hal > kit = lou'], wed: false });
});

test('by marriage on the starting person’s side', () => {
  assert.deepEqual(drawn('tom'), { words: 'father-in-law', of: 'other', shared: [], arms: ['tom > lou = kit'], wed: false });
  assert.deepEqual(drawn('max'), { words: 'brother-in-law', of: 'other', shared: ['tom', 'una'], arms: ['max', 'lou = kit'], wed: false });
});

test('step relations are drawn through the marriage that makes them', () => {
  assert.deepEqual(drawn('ned'), { words: 'stepfather', of: 'other', shared: [], arms: ['ned = mia > kit'], wed: false });
  assert.deepEqual(drawn('ivy'), { words: 'step-sister', of: 'other', shared: [], arms: ['ned > ivy', 'mia > kit'], wed: true });
  assert.deepEqual(drawn('kit', 'ned'), { words: 'stepson', of: 'other', shared: [], arms: ['ned = mia > kit'], wed: false });
});

test('a link through a possible parent is marked at the unproven step', () => {
  assert.deepEqual(drawn('gus'), { words: 'possible great-grandfather', of: 'ancestor', shared: [], arms: ['gus > ?abe > hal > kit'], wed: false });
  assert.deepEqual(drawn('sam'), { words: 'possible great-aunt', of: 'other', shared: ['gus'], arms: ['sam', '?abe > hal > kit'], wed: false });
  assert.deepEqual(drawn('kit', 'gus'), { words: 'possible great-grandson', of: 'descendant', shared: [], arms: ['gus > ?abe > hal > kit'], wed: false });
});

test('someone with no link on record has no tree', () => {
  assert.equal(related('zed'), null);
});

test('a husband, wife, parent or child is two people: nothing to draw', () => {
  for (const id of ['lou', 'hal', 'mia', 'pip', 'kit']) assert.ok(tiePeople(related(id)!.tie) < 3, id);
  assert.equal(tiePeople(related('val')!.tie), 5);
});

test('every tree joins the two it is about, by links that are on record', () => {
  const parent = (c: string, p: string): boolean => { const q = FAMILY.find((x) => x.id === c)!; return q.parents.includes(p) || !!q.leadParents?.includes(p); };
  const married = (x: string, y: string): boolean => g.sp[g.pos.get(x)!].includes(g.pos.get(y)!);
  for (const a of g.ids) for (const b of g.ids) {
    const r = related(a, b);
    if (!r || a === b) continue;
    const t = r.tie, all = t.shared.concat(...t.arms.map((x) => x.map((s) => s.id))), at = a + ' to ' + b;
    assert.equal(new Set(all).size, all.length, at + ': someone twice');
    assert.ok(all.includes(a) && all.includes(b), at + ': both are in it');
    t.arms.forEach((arm) => arm.forEach((s, i) => {
      const above = i ? [arm[i - 1].id] : t.shared;
      for (const u of above) assert.ok(s.by === 'married' ? married(u, s.id) : parent(s.id, u), at + ': ' + u + ' and ' + s.id);
    }));
    if (t.wed) assert.ok(married(t.arms[0][0].id, t.arms[1][0].id), at);
    if (t.arms.length === 2) assert.deepEqual([t.arms[0].at(-1)!.id, t.arms[1].at(-1)!.id].map((id) => id === a || id === b || married(id, a) || married(id, b)), [true, true], at);
  }
});
