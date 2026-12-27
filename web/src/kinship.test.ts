/* npx tsx --test web/src/kinship.test.ts   (what one person is to another, and the tree of it: web/src/kinship.ts)

   Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { anchor, bare, buildGraph, relate, sidesFrom, tieOf, tiePeople } from './kinship.ts';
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

test('a marriage that has ended, and a step link of its own', () => {
  const ended = (id: string, reason: string, by: string, kind = 'marriage'): Partial<LightPerson> => ({ unions: [{ id, kind, start: null, end: { reason, d: null, year: null, by } }] } as Partial<LightPerson>);
  const h = buildGraph([
    person('abe', 'M', [], ['bea'], { ...ended('bea', 'death', 'death'), died: { d: '1950' } }), person('bea', 'F', [], ['abe'], ended('abe', 'death', 'death')),
    person('tom', 'M', [], ['una'], ended('una', 'divorce', 'link')), person('una', 'F', [], ['tom'], ended('tom', 'divorce', 'link')),
    person('sam', 'M', [], ['val'], ended('val', 'separation', 'link', 'partnership')), person('val', 'F', [], ['sam'], ended('sam', 'separation', 'link', 'partnership')),
    person('pip', 'F', [], [], { steps: [{ id: 'tom' }] as LightPerson['steps'] }),
  ]);
  const w = (a: string, b: string): string => bare(relate(h, h.pos.get(a)!, anchor(h, h.pos.get(b)!), () => null));
  assert.equal(w('abe', 'bea'), 'late husband');
  assert.equal(w('bea', 'abe'), 'wife', 'the one who survived is a wife still');
  assert.equal(w('una', 'tom'), 'former wife');
  assert.equal(w('val', 'sam'), 'former partner');
  assert.equal(w('tom', 'pip'), 'stepfather');
  assert.equal(w('pip', 'tom'), 'stepdaughter');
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

/* Sides, seen from `kit`: `hal` and `bea` had `kit` and `sam` (who had `ivy`); `kit` had `pip`. Above `hal`, `abe`
   and `val`, and `abe`'s brother `gus`, who married `dot` (`gus` has a son `jon` by her); above `bea`, `ned` and
   `mia`. `hal`'s brother `tom` had `max`; `bea`'s sister `una` had `joy`. `kit` married `lou`, daughter of `rex` and
   `zia`. `oz` is perhaps `abe`'s father, and had `fay` too. `zed` is linked to no one. */
const SIDED = buildGraph([
  person('oz', 'M'),
  person('fay', 'F', ['oz']),
  person('old', 'M'),
  person('abe', 'M', ['old'], ['val'], { leadParents: ['oz'] }),
  person('val', 'F', [], ['abe']),
  person('gus', 'M', ['old'], ['dot']),
  person('dot', 'F', [], ['gus']),
  person('jon', 'M', ['gus', 'dot']),
  person('ned', 'M', [], ['mia']),
  person('mia', 'F', [], ['ned']),
  person('hal', 'M', ['abe', 'val'], ['bea']),
  person('tom', 'M', ['abe', 'val']),
  person('max', 'M', ['tom']),
  person('bea', 'F', ['ned', 'mia'], ['hal']),
  person('una', 'F', ['ned', 'mia']),
  person('joy', 'F', ['una']),
  person('kit', 'M', ['hal', 'bea'], ['lou']),
  person('sam', 'F', ['hal', 'bea']),
  person('ivy', 'F', ['sam']),
  person('pip', 'M', ['kit', 'lou']),
  person('lou', 'F', ['rex', 'zia'], ['kit']),
  person('rex', 'M', [], ['zia']),
  person('zia', 'F', [], ['rex']),
  person('zed', 'M'),
]);
function sides(from: string, ids: string): string {
  const all = sidesFrom(SIDED, SIDED.pos.get(from)!);
  return ids.split(' ').map((id) => id + ':' + all[SIDED.pos.get(id)!]).join(' ');
}

test('sides: ancestors, uncles and cousins stand on the parent they come through', () => {
  assert.equal(sides('kit', 'hal abe val old tom max'), 'hal:p abe:p val:p old:p tom:p max:p');
  assert.equal(sides('kit', 'bea ned mia una joy'), 'bea:m ned:m mia:m una:m joy:m');
});
test('sides: brothers and sisters, their children, and the person and their own children are the own line', () => {
  assert.equal(sides('kit', 'kit sam ivy pip'), 'kit:r sam:r ivy:r pip:r');
});
test('sides: whoever married in takes the side of the relative; the spouse\u2019s family and strangers have none', () => {
  assert.equal(sides('kit', 'gus dot jon'), 'gus:p dot:p jon:p');
  assert.equal(sides('kit', 'lou rex zia zed'), 'lou:n rex:n zia:n zed:n');
});
test('sides: a relative through a possible parent has one too', () => {
  assert.equal(sides('kit', 'oz fay'), 'oz:p fay:p');
});
test('sides: seen from another person (the Tree page\u2019s lens), they are that person\u2019s', () => {
  assert.equal(sides('max', 'tom abe hal kit bea'), 'tom:p abe:p hal:p kit:p bea:p');
  assert.equal(sides('joy', 'una ned bea kit hal'), 'una:m ned:m bea:m kit:m hal:m');
  assert.equal(sides('pip', 'kit hal lou rex sam'), 'kit:p hal:p lou:m rex:m sam:p');
});
