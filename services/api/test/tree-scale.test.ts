import { describe, expect, it } from 'vitest';
import { birthplaces, buildIndex, relationship, relativesOf, researchScope, search, subtree } from '../src/core/tree';
import { buildSnapshot } from '../src/core/snapshot';
import type { Person, RawData } from '../src/core/types';
import { TOOL_BY_NAME } from '../src/mcp/tools';
import { inventedTree } from './invented';
import { best, bound } from './quick';

/**
 * A synthetic 50,000-person record: 25 generations of 2,000 people, each (after the first
 * generation) the child of a couple in the generation above. Names repeat across the tree the way
 * real surnames do, so searches return thousands of hits as well as a handful.
 */
function synthetic(total = 50_000, perGen = 2_000): Person[] {
  const given = ['Alba', 'Bruno', 'Cleo', 'Dario', 'Edda', 'Felix', 'Greta', 'Hugo', 'Ines', 'Jonas', 'Karla', 'Lino', 'Mara', 'Nils', 'Odile', 'Pavel'];
  const family = ['Ashdown', 'Birchall', 'Corwen', 'Dunmere', 'Elvet', 'Farrow', 'Glaisdale', 'Hartwell', 'Ingleby', 'Jesmond', 'Kirkby', 'Lowther'];
  const towns = ['Northford', 'Eastmere', 'Westbury', 'Southwick', 'Midvale', 'Älvsta', 'Saint-Rémy'];
  const people: Person[] = [];
  for (let i = 0; i < total; i++) {
    const g = Math.floor(i / perGen); // 0 = oldest
    const k = i % perGen;
    const parents: string[] = [];
    if (g > 0) {
      const couple = (k * 7 + g) % (perGen / 2);
      parents.push(`p${(g - 1) * perGen + couple * 2}`, `p${(g - 1) * perGen + couple * 2 + 1}`);
    }
    const spouse = k % 2 === 0 ? i + 1 : i - 1;
    const year = 1300 + g * 28 + (k % 20);
    const surname = family[(k + g * 5) % family.length];
    people.push({
      id: `p${i}`,
      name: `${given[(i * 13) % given.length]} ${surname}`,
      sex: k % 2 === 0 ? 'M' : 'F',
      side: 'p',
      group: `branch-${k % 16}`,
      status: i % 9 === 0 ? 'probable' : 'confirmed',
      years: `${year} – ${year + 60}`,
      gen: 24 - g,
      parents,
      spouses: [{ id: `p${spouse}` }],
      src: [i % 800],
      aka: k % 2 === 1 ? [`${given[(i * 13) % given.length]} ${family[(k + 3) % family.length]}`] : undefined,
      born: { d: `${year}`, p: `${towns[i % towns.length]}, Somewhere`, cc: i % 3 === 0 ? 'SE' : 'GB', rg: i % 3 === 0 ? 'AB' : 'ENG', then: 'Old Realm', q: 'exact' },
      died: { d: `${year + 60}`, p: towns[(i + 3) % towns.length] },
      bio: ['A paragraph that the light index must not carry.'],
    });
  }
  return people;
}

/** Median wall-clock milliseconds of a few runs (the first run warms the JIT). */
function timed<T>(fn: () => T, runs = 5): { ms: number; result: T } {
  let result = fn();
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    result = fn();
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  return { ms: times[Math.floor(times.length / 2)], result };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
describe('at 50,000 people', () => {
  const people = synthetic();
  const t0 = performance.now();
  const idx = buildIndex(people);
  const buildMs = performance.now() - t0;
  const youngest = `p${people.length - 1}`;
  const oldest = 'p0';

  it('builds the index once in reasonable time', () => {
    expect(idx.people.length).toBe(50_000);
    expect(idx.children[0].length).toBeGreaterThan(0);
    expect(buildMs).toBeLessThan(bound(2000));
  });

  it('answers a broad search (thousands of hits) quickly', () => {
    const { ms, result } = timed(() => search(idx, { q: 'ashdown', limit: 50 }));
    expect(result.total).toBeGreaterThan(3000);
    expect(result.people.length).toBe(50);
    expect(ms).toBeLessThan(bound(50));
  });

  it('answers a narrow, accent-insensitive, multi-word search quickly', () => {
    const { ms, result } = timed(() => search(idx, { q: 'greta elvet saint remy', order: 'born', limit: 20 }));
    expect(result.total).toBeGreaterThan(0);
    expect(result.people.every((p) => p.q.includes('greta') && p.q.includes('elvet'))).toBe(true);
    expect(ms).toBeLessThan(bound(50));
  });

  it('answers a search with no hits, and one with every filter, quickly', () => {
    expect(timed(() => search(idx, { q: 'zzzz qqqq' })).ms).toBeLessThan(bound(50));
    const { ms, result } = timed(() => search(idx, { q: 'birchall', group: 'branch-3', status: 'confirmed', country: 'GB', order: 'name', limit: 500, offset: 10 }));
    expect(result.people.length).toBeLessThanOrEqual(500);
    expect(ms).toBeLessThan(bound(50));
  });

  it('restricts a search to the tree of one person quickly', () => {
    const up = timed(() => search(idx, { q: 'farrow', within: youngest, relation: 'ancestors' }));
    expect(up.result.total).toBeGreaterThan(0);
    expect(up.ms).toBeLessThan(bound(50));
    const down = timed(() => search(idx, { q: 'farrow', within: oldest, relation: 'descendants' }));
    expect(down.result.total).toBeGreaterThan(0);
    expect(down.ms).toBeLessThan(bound(50));
  });

  it('returns sub-trees quickly, up and down', () => {
    const up = timed(() => subtree(idx, youngest, 12, 0));
    expect(up.result!.people.length).toBeGreaterThan(1000);
    expect(up.result!.people.every((p) => p.depth >= 0 && p.depth <= 12)).toBe(true);
    expect(up.ms).toBeLessThan(bound(50));
    const down = timed(() => subtree(idx, oldest, 0, 6));
    expect(down.result!.people.length).toBeGreaterThan(50);
    expect(down.result!.people.every((p) => p.depth <= 0 && p.depth >= -6)).toBe(true);
    expect(down.ms).toBeLessThan(bound(50));
  });

  it('finds relationships, research scope and birthplace counts quickly', () => {
    const rel = timed(() => relationship(idx, youngest, `p${people.length - 3}`));
    expect(rel.result.label).not.toBeNull();
    expect(rel.ms).toBeLessThan(bound(150));
    const scope = timed(() => researchScope(idx, [{ personId: `p${people.length - 500}`, since: '2026-01-01' }], 'p4000'));
    expect(scope.result).not.toBeNull();
    expect(scope.ms).toBeLessThan(bound(150));
    const places = timed(() => birthplaces(idx, { scope: 'all', from: 1500, to: 1800 }));
    expect(places.result.total).toBeGreaterThan(1000);
    expect(places.ms).toBeLessThan(bound(150));
  });

  it('works out everyone relative to one starting person in one pass', () => {
    const all = timed(() => relativesOf(idx, youngest), 3);
    const found = all.result as Map<string, { gen: number; label: string; proven: boolean }>;
    // the youngest generation descends from nearly everyone above it
    expect(found.size).toBeGreaterThan(20_000);
    expect(found.get(youngest)).toMatchObject({ gen: 0, label: 'Starting person' });
    expect(all.ms).toBeLessThan(bound(1500));
    // the same words as the pairwise walk, for a spread of people
    for (let i = 0; i < people.length; i += 4999) {
      const pair = relationship(idx, `p${i}`, youngest).label;
      expect(found.get(`p${i}`)?.label.toLowerCase() ?? null, `p${i}`).toBe(pair);
    }
  });
});

/** Closely connected: 25 generations in which nearly everybody descends from nearly everybody at the top, one branch opened. */
describe('an assistant\'s questions about 50,000 closely related people', () => {
  const N = 50_000;
  const me = `person-${N - 5}`;
  const snap = buildSnapshot({ meta: {}, people: inventedTree(N, 25), sources: [], media: [], stories: [] } as unknown as RawData, [], 'e');
  const branches = [{ personId: me, name: '', since: '2026-01-01' }];
  const read: string[] = [];
  const deps = {
    config: { siteOrigin: 'https://family.test' },
    tree: { get: async () => snap },
    db: { query: async (sql: string) => (read.push(sql), []) },
    actions: { list: async () => ({ actions: [] }) },
    searches: { counts: async () => new Map() },
    log() {},
    research: { open: async () => ({ branches }), scope: async (id: string) => researchScope(snap.index, branches, id) },
  };
  const ask = (tool: string, args: Record<string, unknown>) => TOOL_BY_NAME.get(tool)!.run(args, { deps, user: { sub: 's', personId: me } } as never) as Promise<any>;

  // (each took 16 to 37 seconds when the scope of every candidate was walked by itself, and the function is stopped after 29)
  it.each([['the default', {}], ['everyone', { relation: 'all', in_scope_only: false, include_living: true }], ['everyone in scope', { relation: 'all' }]])('who needs more research, %s', async (_name, args) => {
    expect((await ask('list_under_researched', args)).total).toBeGreaterThan(100);
    const limit = bound(1500);
    expect(await best(limit, () => ask('list_under_researched', args))).toBeLessThan(limit);
  });

  it('whether fifty people are open, by names nobody has', async () => {
    const personIds = Array.from({ length: 50 }, (_x, i) => `Nobody Known${i}`);
    expect((await ask('get_research_scope', { personIds })).results).toHaveLength(50);
    const limit = bound(1500);
    expect(await best(limit, () => ask('get_research_scope', { personIds }))).toBeLessThan(limit);
  });

  it('reads who has a life story once for a version of the record, however often it is asked', async () => {
    await ask('list_under_researched', {});
    read.length = 0;
    await ask('list_under_researched', {});
    await ask('search_people', { hasStory: true });
    expect(read.filter((sql) => /narrative|biography/.test(sql))).toEqual([]);
  });
});
