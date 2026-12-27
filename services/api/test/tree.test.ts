import { describe, expect, it } from 'vitest';
import {
  ancestors,
  birthEvents,
  birthplaces,
  buildIndex,
  childrenOf,
  descendants,
  directLineMask,
  fold,
  openBranches,
  ordinal,
  relationship,
  researchScope,
  search,
  subtree,
  toLight,
} from '../src/core/tree';
import type { Person } from '../src/core/types';
import { fixturePeople } from './fixtures';

const idx = buildIndex(fixturePeople());
const ids = (list: { id: string }[]) => list.map((p) => p.id).sort();
const label = (a: string, b: string) => relationship(idx, a, b).label;

describe('index', () => {
  it('derives children from parents and makes spouse links symmetric', () => {
    expect(childrenOf(idx, 'gus').sort()).toEqual(['bea', 'tom']);
    expect(childrenOf(idx, 'kit')).toEqual([]);
    const rex = idx.pos.get('rex')!;
    const ivy = idx.pos.get('ivy')!;
    expect(idx.spouses[rex]).toContain(ivy);
    expect(idx.spouses[ivy]).toContain(rex);
  });

  it('builds light records without the heavy fields', () => {
    const gus = toLight(fixturePeople().find((p) => p.id === 'gus')!);
    for (const k of ['bio', 'timeline', 'src', 'summary', 'media', 'aka']) expect(gus).not.toHaveProperty(k);
    expect(gus.nsrc).toBe(2);
    expect(gus.bp).toBe('Leeds, England');
    expect(gus.q).toContain('gus alder');
    expect(gus.q).toContain('leeds');
    expect(gus).toMatchObject({ bc: 'GB', br: 'ENG', bt: 'United Kingdom', bq: 'exact' });
    // living adults and children carry the same light fields as anyone (no restriction by age or by being alive)
    const kit = toLight(fixturePeople().find((p) => p.id === 'kit')!);
    expect(kit).toMatchObject({ living: 1, minor: 1, years: 'b. 2015', bp: 'York, England', bc: 'GB', br: 'ENG' });
    const bea = toLight(fixturePeople().find((p) => p.id === 'bea')!);
    expect(bea).toMatchObject({ living: 1, years: 'b. 1975', bp: 'Leeds, England', bc: 'GB', nsrc: 1 });
    expect(toLight(fixturePeople().find((p) => p.id === 'lee')!).bc).toBeUndefined(); // nothing recorded, nothing shown
  });

  it('folds accents and case', () => {
    expect(fold('  Ana  BŘEZINA ')).toBe('ana brezina');
    expect(fold('Saint-Étienne')).toBe('saint-etienne');
    expect(fold('Straße')).toBe('strasse');
  });
});

describe('search', () => {
  it('matches every word against names', () => {
    expect(ids(search(idx, { q: 'gus alder' }).people)).toEqual(['gus']);
    expect(search(idx, { q: 'gus fenn' }).total).toBe(0);
  });

  it('finds people by birth surname and by married surname (aka)', () => {
    // Ivy was born Marsh and married an Alder
    expect(ids(search(idx, { q: 'ivy marsh' }).people)).toEqual(['ivy']);
    expect(ids(search(idx, { q: 'ivy alder' }).people)).toEqual(['ivy']);
    // the surname alone finds those born with it and those who took it
    expect(ids(search(idx, { q: 'marsh' }).people)).toEqual(['ivy', 'otto', 'rex']);
    expect(ids(search(idx, { q: 'fenn' }).people)).toEqual(['fay', 'hal']);
  });

  it('is accent-insensitive both ways', () => {
    expect(ids(search(idx, { q: 'brezina' }).people)).toEqual(['ana', 'jan', 'mia']);
    expect(ids(search(idx, { q: 'BŘEZINA ana' }).people)).toEqual(['ana']);
    expect(ids(search(idx, { q: 'saint etienne' }).people)).toEqual(['ivy']);
    expect(ids(search(idx, { q: 'Saint-Étienne' }).people)).toEqual(['ivy']);
  });

  it('ignores apostrophes and matches places', () => {
    expect(ids(search(idx, { q: 'odell' }).people)).toEqual(['ada']);
    expect(ids(search(idx, { q: "o'dell" }).people)).toEqual(['ada']);
    expect(ids(search(idx, { q: 'leeds' }).people)).toEqual(['bea', 'gus', 'ned', 'sam']);
  });

  it('restricts to a sub-tree', () => {
    expect(ids(search(idx, { within: 'gus', relation: 'ancestors' }).people)).toEqual(['abe', 'ada', 'eve', 'gus', 'ned', 'sam']);
    expect(ids(search(idx, { within: 'gus', relation: 'descendants' }).people)).toEqual(['bea', 'gus', 'kit', 'tom', 'wren']);
    expect(search(idx, { within: 'gus', relation: 'both' }).total).toBe(10);
    // the same surname, but only inside Lee's tree
    expect(ids(search(idx, { q: 'alder', within: 'lee', relation: 'descendants' }).people)).toEqual(['lee', 'pip', 'roo']);
    expect(search(idx, { q: 'alder', within: 'hal', relation: 'ancestors' }).total).toBe(0);
    expect(search(idx, { within: 'nobody' })).toEqual({ total: 0, people: [] });
  });

  it('filters by group, status, side, photo, ancestors, country and region', () => {
    expect(ids(search(idx, { group: 'brezina' }).people)).toEqual(['jan', 'mia']);
    expect(ids(search(idx, { status: 'lead' }).people)).toEqual(['zed']);
    expect(ids(search(idx, { side: 'm' }).people)).toEqual(['ana', 'jan', 'mia']);
    expect(ids(search(idx, { photo: true }).people)).toEqual(['gus']);
    expect(search(idx, { ancestorsOnly: true }).people.every((p) => (p.gen ?? 0) > 0)).toBe(true);
    expect(ids(search(idx, { country: 'gb' }).people)).toEqual(['ada', 'bea', 'gus', 'kit', 'ned', 'ray', 'sam']);
    expect(ids(search(idx, { country: 'GB', region: 'WLS' }).people)).toEqual(['ada']);
  });

  it('orders and pages without losing the total', () => {
    const byName = search(idx, { order: 'name', limit: 3 });
    expect(byName.people.map((p) => p.name)).toEqual(['Abe Alder', 'Ada Alder', 'Ana Alder']);
    expect(byName.total).toBe(idx.people.length);
    const next = search(idx, { order: 'name', limit: 3, offset: 3 });
    expect(next.people.map((p) => p.name)).toEqual(['Bea Alder', 'Eve Alder', 'Fay Alder']);
    const byBorn = search(idx, { order: 'born', limit: 3 });
    expect(byBorn.people.map((p) => p.id)).toEqual(['zed', 'abe', 'sam']);
    const byGen = search(idx, { order: 'gen', limit: 4 });
    expect(byGen.people.map((p) => p.gen)).toEqual([0, 0, 1, 1]);
  });

  it('caps the limit', () => {
    expect(search(idx, { limit: 100000 }).people.length).toBe(idx.people.length);
    expect(search(idx, { limit: -5 }).people.length).toBe(1);
  });
});

describe('ancestors, descendants, subtree', () => {
  it('walks up with depth', () => {
    const a = ancestors(idx, 'kit');
    expect(a.find((k) => k.id === 'tom')?.depth).toBe(1);
    expect(a.find((k) => k.id === 'sam')?.depth).toBe(4);
    expect(a.some((k) => k.id === 'zed')).toBe(false);
    expect(ancestors(idx, 'kit', { leads: true }).find((k) => k.id === 'zed')?.depth).toBe(6);
    expect(ids(ancestors(idx, 'kit', { generations: 1 }))).toEqual(['ana', 'tom']);
  });

  it('walks down with depth', () => {
    const d = descendants(idx, 'ned');
    expect(ids(d)).toEqual(['bea', 'gus', 'kit', 'lee', 'pip', 'ray', 'roo', 'tom', 'wren']);
    expect(d.find((k) => k.id === 'roo')?.depth).toBe(4);
    expect(ids(descendants(idx, 'ned', { generations: 1 }))).toEqual(['gus', 'ray']);
    expect(descendants(idx, 'nobody')).toEqual([]);
  });

  it('returns a sub-tree with signed depth', () => {
    const t = subtree(idx, 'gus', 2, 1)!;
    expect(t.root).toBe('gus');
    const depth = Object.fromEntries(t.people.map((p) => [p.id, p.depth]));
    expect(depth).toEqual({ gus: 0, ned: 1, ada: 1, sam: 2, eve: 2, tom: -1, bea: -1 });
    expect(t.truncated).toBe(false);
    expect(t.people[0]).toHaveProperty('q');
    expect(t.people[0]).not.toHaveProperty('bio');
  });

  it('includes lead-only parents only when asked, and marks them', () => {
    expect(subtree(idx, 'sam', 5, 0)!.people.map((p) => p.id)).toEqual(['sam', 'abe']);
    const withLeads = subtree(idx, 'sam', 5, 0, { leads: true })!.people;
    expect(withLeads.map((p) => p.id)).toEqual(['sam', 'abe', 'zed']);
    expect(withLeads.find((p) => p.id === 'zed')).toMatchObject({ depth: 2, lead: true });
    expect(withLeads.find((p) => p.id === 'abe')?.lead).toBeUndefined();
  });

  it('clamps generations, reports truncation and rejects unknown roots', () => {
    expect(subtree(idx, 'kit', 99, 99)!.people.length).toBe(12);
    const cut = subtree(idx, 'ned', 0, 6, { maxPeople: 3 })!;
    expect(cut.people.length).toBe(3);
    expect(cut.truncated).toBe(true);
    expect(subtree(idx, 'nobody', 2, 2)).toBeNull();
  });

  it('survives a loop in bad data', () => {
    const loop = buildIndex([
      { id: 'a', name: 'A', parents: ['b'], spouses: [], src: [] },
      { id: 'b', name: 'B', parents: ['a'], spouses: [], src: [] },
    ]);
    expect(ancestors(loop, 'a').map((k) => k.id)).toEqual(['b']);
    expect(descendants(loop, 'a').map((k) => k.id)).toEqual(['b']);
    expect(relationship(loop, 'a', 'b').label).not.toBeNull();
  });
});

describe('relationship labels', () => {
  it('names direct ancestors and descendants', () => {
    expect(label('tom', 'kit')).toBe('father');
    expect(label('ana', 'kit')).toBe('mother');
    expect(label('gus', 'kit')).toBe('grandfather');
    expect(label('ada', 'kit')).toBe('great-grandmother');
    expect(label('sam', 'kit')).toBe('2nd great-grandfather');
    expect(label('abe', 'kit')).toBe('3rd great-grandfather');
    expect(label('kit', 'tom')).toBe('son');
    expect(label('wren', 'gus')).toBe('granddaughter');
    expect(label('wren', 'ada')).toBe('great-granddaughter');
    expect(label('kit', 'abe')).toBe('3rd great-grandson');
  });

  it('names siblings, including half-siblings', () => {
    expect(label('kit', 'wren')).toBe('brother');
    expect(label('wren', 'kit')).toBe('sister');
    expect(label('otto', 'tom')).toBe('half-brother');
  });

  it('names uncles, aunts, nephews and nieces at every distance', () => {
    expect(label('bea', 'kit')).toBe('aunt');
    expect(label('ray', 'tom')).toBe('uncle');
    expect(label('ray', 'kit')).toBe('great-uncle');
    expect(label('ike', 'gus')).toBe('great-uncle');
    expect(label('ike', 'tom')).toBe('2nd great-uncle');
    expect(label('ike', 'kit')).toBe('3rd great-uncle');
    expect(label('kit', 'bea')).toBe('nephew');
    expect(label('wren', 'ray')).toBe('great-niece');
    expect(label('tom', 'ike')).toBe('2nd great-nephew');
  });

  it('names cousins with degree and removal', () => {
    expect(label('lee', 'tom')).toBe('1st cousin');
    expect(label('lee', 'kit')).toBe('1st cousin once removed');
    expect(label('kit', 'lee')).toBe('1st cousin once removed');
    expect(label('pip', 'kit')).toBe('2nd cousin');
    expect(label('roo', 'kit')).toBe('2nd cousin once removed');
    expect(label('roo', 'tom')).toBe('1st cousin twice removed');
  });

  it('names spouses and relatives by marriage', () => {
    expect(label('tom', 'ana')).toBe('husband');
    expect(label('ana', 'tom')).toBe('wife');
    expect(label('jan', 'tom')).toBe('father-in-law');
    expect(label('tom', 'jan')).toBe('son-in-law');
    expect(label('fay', 'gus')).toBe('sister-in-law');
    expect(label('fay', 'tom')).toBe('wife of uncle');
  });

  it('derives step relations from marriages and the build\'s `steps`, never from parent links', () => {
    // gus married otto's mother after otto was born
    expect(label('gus', 'otto')).toBe('stepfather');
    expect(label('otto', 'gus')).toBe('stepson');
    // val married abe after sam was born: a step-ancestor of everyone below sam
    expect(label('val', 'sam')).toBe('stepmother');
    expect(label('sam', 'val')).toBe('stepson');
    expect(label('val', 'gus')).toBe('step-great-grandmother');
    expect(label('val', 'kit')).toBe('step-3rd great-grandmother');
    expect(label('kit', 'val')).toBe('step-3rd great-grandson');
    expect(relationship(idx, 'val', 'gus').path).toEqual(['val', 'abe', 'sam', 'ned', 'gus']);
    // rex was an earlier husband of tom's mother: not a step-parent
    expect(label('rex', 'tom')).toBe('earlier husband of mother');
    expect(label('rex', 'kit')).toBe('earlier husband of grandmother');
    expect(label('tom', 'rex')).toBe('son of wife');
    // where the record does not say which came first, nothing is claimed
    expect(label('val', 'ike')).toBe('wife of father');
    expect(label('ike', 'val')).toBe('son of husband');
    // and a step-parent is never an ancestor
    expect(ancestors(idx, 'sam').map((k) => k.id)).toEqual(['abe']);
  });

  it('gives the inverse and the path through the common ancestor', () => {
    const r = relationship(idx, 'lee', 'kit');
    expect(r.inverse).toBe('1st cousin once removed');
    expect(r.path).toEqual(['lee', 'ray', 'ned', 'gus', 'tom', 'kit']);
    expect(relationship(idx, 'gus', 'kit')).toMatchObject({ label: 'grandfather', inverse: 'grandson', path: ['gus', 'tom', 'kit'] });
    expect(relationship(idx, 'fay', 'tom').path).toEqual(['fay', 'ray', 'ned', 'gus', 'tom']);
  });

  it('says nothing when there is no link or an id is unknown', () => {
    expect(relationship(idx, 'nil', 'kit')).toEqual({ label: null });
    expect(relationship(idx, 'kit', 'nobody')).toEqual({ label: null });
    expect(label('kit', 'kit')).toBe('same person');
  });

  it('writes ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th']);
  });
});

describe('research scope', () => {
  const open = (id: string, consents: { personId: string; since: string }[] = []) => researchScope(idx, consents, id);
  const lee = [{ personId: 'lee', since: '2026-02-01T00:00:00.000Z' }];

  it('always opens the direct lines: ancestors (also through a lead), their spouses, their deceased children', () => {
    for (const id of ['tom', 'ana', 'gus', 'ivy', 'ned', 'ada', 'sam', 'eve', 'abe', 'jan', 'mia']) {
      expect(open(id), id).toEqual({ open: true, reason: 'direct-line' });
    }
    expect(open('zed')).toEqual({ open: true, reason: 'direct-line' }); // reached only through a lead
    expect(open('rex')).toEqual({ open: true, reason: 'direct-line' }); // spouse of an ancestor
    expect(open('val')).toEqual({ open: true, reason: 'direct-line' });
    expect(open('ray')).toEqual({ open: true, reason: 'direct-line' }); // deceased child of an ancestor
    expect(open('ike')).toEqual({ open: true, reason: 'direct-line' });
    expect(open('otto')).toEqual({ open: true, reason: 'direct-line' });
  });

  it('keeps everything else closed until someone in the branch consents', () => {
    for (const id of ['bea', 'lee', 'fay', 'uma', 'pip', 'roo', 'hal', 'kit', 'wren']) {
      expect(open(id), id).toEqual({ open: false, reason: 'closed' });
    }
    expect(open('nobody')).toBeNull();
  });

  it('opens the linked person, their ancestors, their descendants and the spouses of those', () => {
    const via = { personId: 'lee', name: 'Lee Alder' };
    for (const id of ['lee', 'fay', 'hal', 'pip', 'roo', 'uma']) {
      expect(open(id, lee), id).toEqual({ open: true, reason: 'consented', via });
    }
    // not in Lee's line: his cousin's sister, the root children
    for (const id of ['bea', 'kit', 'wren']) expect(open(id, lee), id).toEqual({ open: false, reason: 'closed' });
    // and someone not attached to the living family is in nobody's line
    expect(open('nil', lee)).toEqual({ open: true, reason: 'unattached' });
    // direct-line people stay "direct-line"
    expect(open('ned', lee)).toEqual({ open: true, reason: 'direct-line' });
  });

  it('follows possible parents upwards for a consented branch too', () => {
    const tree = buildIndex([
      { id: 'c', name: 'C', parents: [], leadParents: ['maybe'], spouses: [], src: [], living: 1 },
      { id: 'maybe', name: 'Maybe', parents: [], spouses: [], src: [] },
    ]);
    expect(researchScope(tree, [], 'maybe')).toEqual({ open: false, reason: 'closed' });
    expect(researchScope(tree, [{ personId: 'c', since: '2026-01-01' }], 'maybe')?.open).toBe(true);
  });

  const one = (id: string, extra: Partial<Person> = {}): Person => ({ id, name: id, parents: [], spouses: [], src: [], ...extra });

  it('opens a whole group that nobody living is connected to', () => {
    const group = (child: Partial<Person> = {}) => buildIndex([
      one('rowan', { spouses: [{ id: 'linden' }] }), one('linden'), one('voss', { parents: ['rowan', 'linden'], ...child }),
      // on their own, and ids that are not in the record, or their own, tie nobody
      one('sedge'), one('thorne', { parents: ['gone'], leadParents: ['thorne'], spouses: [{ id: 'gone' }], adoptive: ['gone'] }),
    ]);
    for (const id of ['rowan', 'linden', 'voss', 'sedge', 'thorne']) expect(researchScope(group(), [], id), id).toEqual({ open: true, reason: 'unattached' });
    // one living person or child closes everyone connected to them, and nobody else
    for (const living of [{ living: 1 }, { minor: 1 }] as Partial<Person>[]) {
      for (const id of ['rowan', 'linden', 'voss']) expect(researchScope(group(living), [], id), id).toEqual({ open: false, reason: 'closed' });
      expect(researchScope(group(living), [], 'sedge')?.reason).toBe('unattached');
    }
    // consent still opens a living person, and is the reason given wherever it applies
    for (const tree of [group(), group({ living: 1 })]) expect(researchScope(tree, [{ personId: 'voss', since: '2026-01-01' }], 'voss')).toMatchObject({ open: true, reason: 'consented' });
  });

  it('counts every kind of family link, through any number of steps, towards the living', () => {
    // a chain from the one living person, each link written on one of the two only
    const tree = buildIndex([
      one('alder', { living: 1 }),
      one('rowan', { leadParents: ['alder'] }),
      one('linden', { spouses: [{ id: 'rowan' }] }),
      one('voss', { parents: ['linden'] }),
      one('sedge', { adoptive: ['voss'] }),
      one('thorne', { steps: [{ id: 'sedge' }] }),
    ]);
    for (const id of ['rowan', 'linden', 'voss', 'sedge', 'thorne']) expect(researchScope(tree, [], id), id).toEqual({ open: false, reason: 'closed' });
    // and one marriage to somebody dead in the main tree attaches a person to it
    const main = buildIndex([...fixturePeople(), one('rowan', { spouses: [{ id: 'hal' }] })]);
    expect(researchScope(main, [], 'rowan')).toEqual({ open: false, reason: 'closed' });
  });

  it('ignores consents linked to people who are not in the record, and lists open branches', () => {
    const consents = [...lee, { personId: 'gone', since: '2026-01-01T00:00:00.000Z' }, { personId: 'lee', since: '2026-03-01T00:00:00.000Z' }];
    expect(openBranches(idx, consents)).toEqual([{ personId: 'lee', name: 'Lee Alder', since: '2026-02-01T00:00:00.000Z' }]);
    expect(open('hal', [{ personId: 'gone', since: 'x' }])).toEqual({ open: false, reason: 'closed' });
  });

  it('can be computed for explicit roots', () => {
    const mask = directLineMask(idx, ['lee']);
    expect(mask[idx.pos.get('hal')!]).toBe(1);
    expect(mask[idx.pos.get('lee')!]).toBe(0);
  });
});

describe('birthplaces', () => {
  it('counts direct ancestors by modern country and region, with guesses and old names', () => {
    const p = birthplaces(idx);
    expect(p.total).toBe(7); // gus, ivy, ned, ada, sam, abe, jan
    expect(p.unknown).toBe(4); // eve, and the living tom, ana and mia: everyone without a resolved place counts alike (zed is unproven, so not counted at all)
    const gb = p.countries[0];
    expect(gb).toMatchObject({ cc: 'GB', name: 'United Kingdom', count: 4, guess: 1 });
    expect(gb.regions).toEqual([
      { code: 'ENG', name: 'England', count: 3, guess: 1 },
      { code: 'WLS', name: 'Wales', count: 1, guess: 0 },
    ]);
    expect(gb.then).toEqual([
      { name: 'United Kingdom of Great Britain and Ireland', count: 1, from: 1890, to: 1890 },
      { name: 'United Kingdom', count: 3, from: 1920, to: 1950 },
    ]);
    expect(p.countries.find((c) => c.cc === 'US')?.regions).toEqual([{ code: 'PA', name: 'Pennsylvania', count: 1, guess: 0 }]);
  });

  it('widens to everyone and narrows by birth year', () => {
    expect(birthplaces(idx, { scope: 'all' }).countries[0].count).toBe(7); // + ray, and the living bea and kit (a child): placed like anyone else
    const early = birthplaces(idx, { to: 1900 });
    expect(early.countries.map((c) => c.cc).sort()).toEqual(['GB', 'US']);
    expect(early.total).toBe(2);
    expect(early.unknown).toBe(0); // zed, c. 1830, is unproven: leads stay off the map
    expect(birthplaces(idx, { from: 1945, to: 1955 }).total).toBe(3);
  });
});

describe('birthEvents', () => {
  const b = birthEvents(idx);
  const sum = (keep: (r: (typeof b.rows)[number]) => boolean) => b.rows.filter(keep).reduce((t, r) => t + r[5], 0);

  it('lists every birth as a nameless row: year, modern place, old name, guess and direct line', () => {
    expect(b.v).toBe(1);
    expect(sum(() => true)).toBe(idx.people.filter((p) => !p.possible && p.status !== 'lead' && p.status !== 'rejected').length); // everyone evidenced, placed or not, living or not
    expect(b.rows).toContainEqual([1890, 'GB', 'ENG', b.then.indexOf('United Kingdom of Great Britain and Ireland'), 3, 1]); // sam: a guess, direct
    expect(b.rows).toContainEqual([1860, 'US', 'PA', b.then.indexOf('United States'), 2, 1]);
    expect(b.rows).toContainEqual([1948, 'CZ', '', b.then.indexOf('Czechoslovakia'), 2, 1]); // country only
    expect(b.rows).not.toContainEqual([1830, '', '', -1, 2, 1]); // zed is unproven: left off the map
    expect(b.rows).toContainEqual([2015, 'GB', 'ENG', b.then.indexOf('United Kingdom'), 0, 1]); // kit, a child: counted like anyone else
    expect(b.names).toMatchObject({ GB: 'United Kingdom', 'GB/ENG': 'England', 'GB/WLS': 'Wales', US: 'United States', 'US/PA': 'Pennsylvania' });
    const text = JSON.stringify(b);
    for (const p of idx.people) expect(text).not.toContain(p.name);
    expect(text).not.toMatch(/"(gus|kit|sam)"/);
  });

  it('adds up to what birthplaces() counts', () => {
    const direct = birthplaces(idx);
    expect(sum((r) => !!r[1] && (r[4] & 2) > 0)).toBe(direct.total);
    expect(sum((r) => !r[1] && (r[4] & 2) > 0)).toBe(direct.unknown);
    expect(sum((r) => r[1] === 'GB' && (r[4] & 2) > 0 && (r[4] & 1) > 0)).toBe(direct.countries[0].guess);
    const all = birthplaces(idx, { scope: 'all' });
    expect(sum((r) => !!r[1])).toBe(all.total);
    const window = birthplaces(idx, { scope: 'all', from: 1945, to: 1960 });
    expect(sum((r) => !!r[1] && r[0] >= 1945 && r[0] <= 1960)).toBe(window.total);
    expect(sum((r) => !r[1] && r[0] >= 1945 && r[0] <= 1960)).toBe(window.unknown);
    // rows are sorted by year, and identical events are merged
    expect(b.rows.map((r) => r[0])).toEqual([...b.rows.map((r) => r[0])].sort((x, y) => x - y));
    expect(new Set(b.rows.map((r) => r.slice(0, 5).join('|'))).size).toBe(b.rows.length);
  });
});
