/**
 * People a few at a time, as one of them sees the rest: one wording for the pages and the API, the addresses
 * the browser builds, one person's ancestors, Home's numbers, and the routes that send them. Every person
 * here is invented.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ancestorsOf, ancestryTiers, earliestBirth } from '../../../web/src/ancestry.ts';
import { anchor, bare, buildGraph, relate, sidesFrom, tieOf } from '../../../web/src/kinship.ts';
import type { Graph } from '../../../web/src/kinship.ts';
import { buildSlugs } from '../../../web/src/nav-core.ts';
import { viewerOf } from '../src/core/relative';
import type { Snapshot } from '../src/core/snapshot';
import { buildSnapshot } from '../src/core/snapshot';
import { buildIndex, relationship, relativesOf } from '../src/core/tree';
import type { LightPerson, Media, Person, RawData } from '../src/core/types';
import { VIEW_SHAPE, closeFamily, homeView, personView } from '../src/core/viewer';
import { importWorkspace, readWorkspace } from '../src/db/importer';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, claim, fixtureRaw, inviteFor, makeApp, reimport, secondFactor, signInAdmin, signUpRelative } from './fixtures';
import { inventedTree, seeded } from './invented';

const sample = () => readWorkspace(join(import.meta.dirname, '..', '..', '..', 'sample')).people;
const family = () => fixtureRaw().people;
const snapshotOf = (people: Person[], media: Media[] = []): Snapshot => buildSnapshot({ meta: {}, people, sources: [], media, stories: [] } as RawData, [], 'e');

/** What the pages say, worked out as start.ts does: from the index alone. */
const said = (g: Graph, a: number, b: number) => relate(g, a, anchor(g, b), () => (g.withLeads ? anchor(g.withLeads, b) : null));

describe('one wording', () => {
  /** The pages' words, the pairwise route's and the bulk view's, for `a` as `b` sees them. */
  function compare(people: Person[], pairs: Iterable<[number, number]>) {
    const idx = buildIndex(people);
    const g = buildGraph(idx.light);
    const views = new Map<number, ReturnType<typeof relativesOf>>();
    const sides = new Map<number, string[]>();
    const words = new Set<string>();
    let n = 0;
    for (const [a, b] of pairs) {
      if (a === b) continue;
      n++;
      const [x, y] = [people[a].id, people[b].id];
      if (!views.has(b)) {
        views.set(b, relativesOf(idx, y));
        sides.set(b, sidesFrom(g, b));
      }
      const page = said(g, a, b);
      const bulk = views.get(b)?.get(x);
      const pair = relationship(idx, x, y).label;
      const line = bare(page);
      const at = `${x} to ${y}`;
      expect(bulk?.label ?? '', at).toBe(line && line.charAt(0).toUpperCase() + line.slice(1));
      expect(bulk ? bulk.proven : null, at).toBe(page ? !page.possible : null);
      expect(pair, at).toBe(page && !page.possible ? line : null);
      // the pages' colours: both sides are the own line, and the spouse's family and nobody's are neither
      expect(sides.get(b)?.[a], at).toBe({ p: 'p', m: 'm', b: 'r', r: 'r', s: 'n', none: 'n' }[bulk?.side ?? 'none']);
      if (line) words.add(line.replace(/\d+(st|nd|rd|th)/, 'Nth'));
    }
    return { n, words };
  }
  const every = (n: number) => Array.from({ length: n * n }, (_, k): [number, number] => [k % n, Math.floor(k / n)]);

  it('for every pair of the fixture and of the sample family', () => {
    for (const people of [family(), sample()]) expect(compare(people, every(people.length)).n).toBe(people.length * (people.length - 1));
  });

  it('for every pair of a small invented family, and thousands of a larger one', () => {
    const small = inventedTree(110, 7, 11);
    const one = compare(small, every(small.length));
    const large = inventedTree(3000, 12, 5);
    const rnd = seeded(99);
    // 60 people to see it from, 100 people each: half of them near in time, where the relatives are
    const from = Array.from({ length: 60 }, () => Math.floor(rnd() * large.length));
    const pairs = from.flatMap((b) => Array.from({ length: 100 }, (_, k): [number, number] => [k % 2 ? Math.floor(rnd() * large.length) : Math.min(large.length - 1, Math.max(0, b + Math.floor((rnd() - 0.5) * 700))), b]));
    const two = compare(large, pairs);
    expect(two.n).toBeGreaterThan(5500);
    // the trees really hold what is hard to word
    const words = [...one.words, ...two.words];
    for (const kind of [/^late /, /^former /, /partner$/, /^step(father|mother|-parent)$/, /^step-(brother|sister|sibling)$/, /^step-.*(aunt|uncle)/, /^half-/, /^possible /, /cousin once removed/, /-in-law$/, /^earlier (husband|wife|spouse) of /, /^(husband|wife|spouse) of /]) {
      expect(words.some((w) => kind.test(w)), String(kind)).toBe(true);
    }
  });

  it('says a step link of its own, and the child of a step-parent by another marriage', () => {
    const p = (id: string, sex: 'M' | 'F', parents: string[] = [], more: Partial<Person> = {}): Person => ({ id, name: id, sex, parents, spouses: [], src: [], ...more });
    const people = [p('ned', 'M', [], { spouses: [{ id: 'mia' }] }), p('mia', 'F'), p('ivy', 'F', ['ned']), p('kit', 'M', ['mia'], { steps: [{ id: 'ned', via: 'mia', kind: 'step' }] }), p('tom', 'M', ['kit'], { steps: [{ id: 'bea' }] }), p('bea', 'F')];
    const idx = buildIndex(people);
    expect(relationship(idx, 'ivy', 'kit')).toEqual({ label: 'step-sister', inverse: null, path: ['ivy', 'ned', 'mia', 'kit'] });
    expect(relativesOf(idx, 'tom')?.get('ivy')).toEqual({ gen: 1, label: 'Step-aunt', side: 'p', proven: true });
    expect(relationship(idx, 'bea', 'tom')).toEqual({ label: 'stepmother', inverse: 'stepson', path: ['bea', 'tom'] });
    const g = buildGraph(idx.light);
    for (const [a, b] of [['bea', 'tom'], ['tom', 'bea']] as const) {
      expect(tieOf(g, said(g, g.pos.get(a) as number, g.pos.get(b) as number)!)).toEqual({ of: 'other', shared: [], arms: [[{ id: 'bea' }, { id: 'tom', by: 'step' }]] });
    }
  });
});

describe('a person as somebody sees them', () => {
  it('has the address the browser builds, for everyone', () => {
    // two namesakes, one whose slug would be another's id, and one with nothing to make a slug of
    const namesakes = inventedTree(600, 8);
    const taken = buildSlugs(namesakes).get('person-3') as string;
    namesakes.push({ ...namesakes[3], id: taken, name: 'Tess Rowan', parents: [], spouses: [], steps: [], unions: [] }, { id: 'nameless', name: '—', parents: [], spouses: [], src: [] });
    for (const people of [family(), sample(), namesakes]) {
      const snap = snapshotOf(people);
      const browser = buildSlugs(snap.index.light);
      snap.index.people.forEach((p, i) => expect(personView(snap, i, null).slug, p.id).toBe(browser.get(p.id)));
    }
  });

  it('is the light record without its search text, with every child, and what they are to the one looking', () => {
    const snap = snapshotOf(family());
    const me = viewerOf(snap, 'kit');
    const { pos, light } = snap.index;
    const view = (id: string) => personView(snap, pos.get(id) as number, me);
    const { q: _q, nsrc: _n, rel: _r, gen: _g, side: _s, ...rest } = light[pos.get('gus') as number];
    expect(view('gus')).toEqual({ ...rest, slug: 'gus-alder-1950', children: ['tom', 'bea'], stepChildren: ['otto'], rel: 'Grandfather', gen: 2, side: 'p', ahn: 4 });
    // possible parents: the generation counts them, the Ahnentafel number does not
    expect(view('zed')).toMatchObject({ children: [], leadChildren: ['abe'], rel: 'Possible 4th great-grandfather', gen: 6, proven: false });
    expect(view('zed')).not.toHaveProperty('ahn');
    expect(view('kit')).toMatchObject({ rel: '', gen: 0, side: 'r', ahn: 1 });
    expect(view('bea')).toMatchObject({ rel: 'Aunt', side: 'p' });
    expect(view('bea')).not.toHaveProperty('gen');
    expect(view('nil')).toMatchObject({ rel: '', side: null });
    // the record's own rel, gen and side, which are the roots', are never said for somebody else
    expect(personView(snap, pos.get('gus') as number, viewerOf(snap, 'nil'))).toMatchObject({ rel: '', side: null });
    expect(personView(snap, pos.get('gus') as number, viewerOf(snap, 'nil'))).not.toHaveProperty('gen');
  });

  it('has a generation on the direct line only, whoever looks', () => {
    const people = inventedTree(400, 9, 3);
    const snap = snapshotOf(people);
    for (const as of ['person-399', 'person-200', 'person-20']) {
      const me = viewerOf(snap, as);
      const up = new Map(ancestorsAll(people, as));
      const down = (id: string) => ancestorsAll(people, id).some(([x]) => x === as);
      people.forEach((p, i) => {
        const v = personView(snap, i, me);
        const want = p.id === as ? 0 : (up.get(p.id) ?? (down(p.id) ? 'below' : undefined));
        if (want === 'below') expect(v.gen, p.id).toBeLessThan(0);
        else expect(v.gen, p.id).toBe(want);
      });
    }
  });

  it('gives away no id of someone hidden', () => {
    const people = family();
    const of = (id: string) => people.find((p) => p.id === id) as Person;
    of('kit').steps = [{ id: 'rex', via: 'gone', kind: 'step' }, { id: 'gone' }];
    of('kit').relVia = 'gone';
    const snap = snapshotOf(people);
    expect(JSON.stringify(personView(snap, snap.index.pos.get('kit') as number, viewerOf(snap, 'bea')))).not.toContain('gone');
    expect([...closeFamily(snap.index, snap.index.pos.get('kit') as number)]).not.toContain(undefined);
  });
});

/** Every ancestor of one person, possible parents counted, by a walk of the test's own: [id, generations]. */
function ancestorsAll(people: Person[], id: string): [string, number][] {
  const by = new Map(people.map((p) => [p.id, p]));
  const out = new Map<string, number>();
  let front = [id];
  for (let d = 1; front.length; d++) {
    const next: string[] = [];
    for (const x of front) for (const p of [...(by.get(x)?.parents ?? []), ...(by.get(x)?.leadParents ?? [])]) if (!out.has(p) && p !== id) out.set(p, d) && next.push(p);
    front = next;
  }
  return [...out];
}

/** The numbers as web/src/views.ts `homeNumbers` works them out in the browser, over what the browser has: the index and the pictures. */
function browserNumbers(index: LightPerson[], media: Media[], id: string) {
  const P = Object.fromEntries(index.map((p) => [p.id, p]));
  const of = (x: string) => P[x];
  const { proven, ...counts } = ancestryTiers(id, of);
  const g = buildGraph(index);
  const kin: Record<string, 1> = { [id]: 1 };
  let living = 0;
  index.forEach((q, i) => {
    if (q.id === id || !bare(said(g, i, g.pos.get(id) as number))) return;
    kin[q.id] = 1;
    if (q.living) living++;
  });
  return { ...counts, earliest: earliestBirth(proven, of), living, pictures: media.filter((m) => !m.hidden && (m.people ?? []).some((x) => kin[x])).length };
}

const picture = (id: string, people: string[], more: Partial<Media> = {}): Media => ({ id, file: `p/${id.replace(/\W/g, '')}.jpg`, w: 4, h: 3, people, kind: 'photo', caption: id, ...more });

describe('Home’s numbers', () => {
  it('are those the browser works out', () => {
    const invented = inventedTree(500, 9, 21);
    const rnd = seeded(4);
    const shots = Array.from({ length: 200 }, (_, i) => picture(`m${i}`, [`person-${Math.floor(rnd() * 500)}`, `person-${Math.floor(rnd() * 500)}`], i % 7 ? {} : { hidden: 1 }));
    for (const [people, media, from] of [
      [family(), fixtureRaw().media, family().map((p) => p.id)],
      [sample(), [], sample().map((p) => p.id)],
      [invented, shots, ['person-499', 'person-450', 'person-300', 'person-0']],
    ] as [Person[], Media[], string[]][]) {
      const snap = snapshotOf(people, media);
      for (const id of from) expect(homeView(snap, viewerOf(snap, id)!).numbers, id).toEqual(browserNumbers(snap.index.light, snap.media, id));
    }
  });

  it('checked by hand on the fixture family', () => {
    const media = [picture('a', ['gus']), picture('b', ['nil']), picture('c', ['kit']), picture('d', ['ned'], { hidden: 1 }), picture('e', ['nil', 'bea']), picture('f', [])];
    const snap = snapshotOf(family(), media);
    const home = homeView(snap, viewerOf(snap, 'kit')!);
    // tom ana gus ivy jan mia ned ada sam eve abe; zed only possibly; abe was born in 1860.
    // living: wren tom ana mia bea lee pip roo and fay (great-uncle's wife); uma is a cousin's wife
    expect(home.numbers).toEqual({ ancestors: 11, generations: 5, leads: 1, earliest: 1860, living: 10, pictures: 3 });
    expect(home.person.id).toBe('kit');
    expect(home.people.slice(0, 12).map((p) => p.id).sort()).toEqual(['abe', 'ada', 'ana', 'eve', 'gus', 'ivy', 'jan', 'kit', 'mia', 'ned', 'sam', 'tom']);
    expect(home.line).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 16, 17, 32]);
    // downwards: four generations, each with their partners
    const down = homeView(snap, viewerOf(snap, 'ned')!);
    expect(down.people.map((p) => p.id)).toEqual(expect.arrayContaining(['gus', 'ray', 'ivy', 'fay', 'tom', 'bea', 'lee', 'ana', 'uma', 'kit', 'wren', 'pip', 'roo']));
    expect(down.truncated).toBe(false);
  });
});

async function member(opts: Parameters<typeof makeApp>[0] = {}, personId = 'bea'): Promise<{ t: TestApp; admin: Client; c: Client }> {
  const t = makeApp(opts);
  const admin = await signInAdmin(t);
  return { t, admin, c: await signUpRelative(t, await inviteFor(t, personId), 'rel@family.test') };
}
const idsOf = (list: { id: string }[]) => list.map((p) => p.id);
/** `gen` only on the direct line of `as`, and none of the fields the browser is spared. */
function wellFormed(people: Record<string, unknown>[], as: string) {
  const snap = snapshotOf(family());
  const line = new Set([as, ...ancestorsAll(family(), as).map((x) => x[0]), ...family().filter((p) => ancestorsAll(family(), p.id).some(([x]) => x === as)).map((p) => p.id)]);
  for (const p of people) {
    expect('gen' in p, String(p.id)).toBe(line.has(p.id as string));
    expect(p).not.toHaveProperty('q');
    expect(p).not.toHaveProperty('nsrc');
    expect(p.children, String(p.id)).toEqual(snap.index.children[snap.index.pos.get(p.id as string) as number].map((i) => snap.index.people[i].id));
  }
}

describe('GET /api/people?ids=', () => {
  it('answers ids and addresses, each person once, and says what it did not find', async () => {
    const { c } = await member();
    const r = await c.get('/api/people?ids=gus,gus-alder-1950,kit,nobody,%3Cb%3E,__proto__,kit');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ as: 'bea', found: { gus: 'gus', 'gus-alder-1950': 'gus', kit: 'kit' }, missing: ['nobody', '<b>', '__proto__'] });
    expect(r.body.rev).toBeGreaterThan(0);
    expect(idsOf(r.body.people)).toEqual(['gus', 'kit']);
    expect(r.body.people[0]).toMatchObject({ rel: 'Father', gen: 1, ahn: 2, side: 'p', slug: 'gus-alder-1950' });
    wellFormed(r.body.people, 'bea');
    // through someone else's eyes, named by address too
    const lens = (await c.get('/api/people?ids=gus,bea&as=kit')).body;
    expect(lens).toMatchObject({ as: 'kit', people: [{ id: 'gus', rel: 'Grandfather', gen: 2 }, { id: 'bea', rel: 'Aunt' }] });
    wellFormed(lens.people, 'kit');
    expect((await c.get(`/api/people?ids=bea&as=${lens.people[1].slug}`)).body.as).toBe('bea');
  });

  it('takes a hundred words and no more, and needs one', async () => {
    const { c } = await member();
    const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(',');
    expect((await c.get(`/api/people?ids=${words(100)}`)).body.missing).toHaveLength(100);
    expect((await c.get(`/api/people?ids=${words(101)}`)).status).toBe(400);
    expect((await c.get('/api/people')).status).toBe(400);
    expect((await c.get('/api/people?ids=,')).status).toBe(400);
    // the page of one person is another route
    expect((await c.get('/api/people/gus')).body.person.id).toBe('gus');
  });
});

describe('GET /api/people/:id/ancestors', () => {
  it('is what the browser works out from the whole index, with and without leads, in pages', async () => {
    const { c } = await member();
    const index = (await c.get('/api/index')).body.people as LightPerson[];
    const of = (id: string) => index.find((p) => p.id === id);
    for (const id of ['kit', 'pip', 'otto', 'zed']) {
      for (const leads of [false, true]) {
        const url = `/api/people/${id}/ancestors?${leads ? 'leads=1&' : ''}`;
        const whole = (await c.get(url)).body;
        const want = ancestorsOf(id, leads, of);
        const { proven, ...counts } = ancestryTiers(id, of);
        expect(whole).toMatchObject({ as: 'bea', person: id, total: want.length, next: null, summary: { ...counts, earliest: earliestBirth(proven, of) } });
        expect(whole.ancestors).toEqual(want);
        expect(idsOf(whole.people)).toEqual(idsOf(want));
        wellFormed(whole.people, 'bea');
        const pages: unknown[] = [];
        for (let after: string | null = ''; after !== null; ) {
          const page: { ancestors: unknown[]; people: unknown[]; next: string | null } = (await c.get(`${url}limit=3${after && `&after=${after}`}`)).body;
          expect(page.ancestors.length).toBeLessThanOrEqual(3);
          pages.push(...page.ancestors);
          after = page.next;
        }
        expect(pages).toEqual(want);
      }
    }
    expect((await c.get('/api/people/kit/ancestors?leads=1')).body.ancestors.at(-1)).toEqual({ id: 'zed', gen: 6, ahn: 64, lead: true });
    // by address, and through the eyes of another
    expect((await c.get('/api/people/gus-alder-1950/ancestors?as=gus')).body).toMatchObject({ person: 'gus', people: [{ id: 'ned', rel: 'Father', ahn: 2 }, { id: 'ada', rel: 'Mother', ahn: 3 }, {}, {}, {}] });
    expect((await c.get('/api/people/kit/ancestors?after=nil')).status).toBe(400);
    expect((await c.get('/api/people/nobody/ancestors')).status).toBe(404);
  });

  it('equals it on invented families too, where lines cross', () => {
    const snap = snapshotOf(inventedTree(1500, 14, 8));
    const { light, pos } = snap.index;
    const me = viewerOf(snap, 'person-1499')!;
    const numbered = new Map(light.flatMap((p, i) => (me.ahnAt(i) === undefined ? [] : [[p.id, me.ahnAt(i)] as const])));
    const list = ancestorsOf('person-1499', false, (id) => light[pos.get(id) as number]);
    expect(list.length).toBeGreaterThan(100);
    expect(numbered).toEqual(new Map([...list.map((a) => [a.id, a.ahn] as const), ['person-1499', 1]]));
  });
});

describe('GET /api/home', () => {
  it('is the member’s own, with the numbers of the pages', async () => {
    const { c } = await member();
    const r = (await c.get('/api/home')).body;
    const index = (await c.get('/api/index')).body.people as LightPerson[];
    const media = (await c.get('/api/media')).body as Media[];
    expect(r.person).toMatchObject({ id: 'bea', gen: 0, rel: '' });
    expect(r.numbers).toEqual(browserNumbers(index, media, 'bea'));
    expect(r.people[0]).toEqual(r.person);
    wellFormed(r.people, 'bea');
    expect(r.line[0]).toBe(2);
    expect((await c.get('/api/home?as=kit')).body.numbers).toEqual(browserNumbers(index, media, 'kit'));
  });
});

describe('what the routes there were say besides', () => {
  it('the meta: who is asking, the roots, and whether there are possible parents', async () => {
    const { t, c } = await member();
    const meta = (await c.get('/api/meta')).body;
    expect(meta).toMatchObject({ title: 'Test family', as: 'bea', anyLeads: true, you: { id: 'bea', gen: 0, slug: expect.any(String) } });
    expect(meta.roots.map((p: { id: string; rel: string }) => [p.id, p.rel])).toEqual([['kit', 'Nephew'], ['wren', 'Niece']]);
    const raw = fixtureRaw();
    await reimport(t, { ...raw, people: raw.people.map(({ leadParents: _, ...p }) => p) });
    expect((await c.get('/api/meta')).body.anyLeads).toBe(false);
  });

  it('a search: the same people, as the member or another sees them', async () => {
    const { c } = await member();
    const own = (await c.get('/api/search?q=alder&limit=500')).body;
    expect(own).toMatchObject({ as: 'bea', rev: expect.any(Number) });
    expect(own.people[0]).toMatchObject({ id: 'bea' });
    expect(own.total).toBe(own.people.length);
    wellFormed(own.people, 'bea');
    const up = (await c.get('/api/search?ancestorsOnly=1&as=lee')).body;
    expect(idsOf(up.people).sort()).toEqual(['abe', 'ada', 'eve', 'fay', 'hal', 'ned', 'ray', 'sam', 'zed']);
    expect(up.people.every((p: { gen: number }) => p.gen > 0)).toBe(true);
    expect(idsOf((await c.get('/api/search?side=m&as=lee')).body.people).sort()).toEqual(['fay', 'hal']);
  });

  it('a person’s page: by address, with its close family and how they are tied to whoever looks', async () => {
    const { c } = await member();
    const page = (await c.get('/api/people/ray')).body;
    expect((await c.get('/api/people/ray-alder-1955')).body).toEqual(page);
    expect(idsOf(page.cast)).toEqual(expect.arrayContaining(['ray', 'ned', 'ada', 'gus', 'fay', 'lee', 'bea']));
    expect(page.cast[0]).toMatchObject({ id: 'ray', rel: 'Uncle', side: 'p' });
    wellFormed(page.cast, 'bea');
    expect(page.tie).toEqual({ of: 'other', shared: ['ned', 'ada'], arms: [[{ id: 'ray' }], [{ id: 'gus' }, { id: 'bea', by: 'child' }]] });
    // the same tie the browser draws, for everyone it can be asked about, with everyone in it sent along
    const g = buildGraph((await c.get('/api/index')).body.people);
    for (const id of ['kit', 'zed', 'rex', 'otto', 'val', 'hal', 'nil', 'bea']) {
      for (const as of ['bea', 'kit']) {
        const p = (await c.get(`/api/people/${id}?as=${as}`)).body;
        const w = said(g, g.pos.get(id) as number, g.pos.get(as) as number);
        expect(p.tie, `${id} as ${as}`).toEqual(w && tieOf(g, w));
        if (w) expect(idsOf(p.cast)).toEqual(expect.arrayContaining([...p.tie.shared, ...p.tie.arms.flat().map((s: { id: string }) => s.id)]));
      }
    }
    // steps and a parent's other marriages: rex was ivy's earlier husband, otto's father
    expect(idsOf((await c.get('/api/people/tom')).body.cast)).toEqual(expect.arrayContaining(['rex', 'ivy', 'bea', 'otto', 'ana', 'kit', 'wren']));
    expect(idsOf((await c.get('/api/people/abe')).body.cast)).toEqual(expect.arrayContaining(['zed', 'val', 'sam', 'ike']));
  });

  it('a relationship: the tie, its people, and the words of one that is only possible', async () => {
    const { c } = await member();
    const r = (await c.get('/api/relationship?a=fay&b=kit')).body;
    expect(r).toMatchObject({ label: 'wife of great-uncle', path: ['fay', 'ray', 'ned', 'gus', 'tom', 'kit'], as: 'bea', tie: { of: 'other', shared: ['ned', 'ada'] } });
    expect(idsOf(r.people).sort()).toEqual(['ada', 'fay', 'gus', 'kit', 'ned', 'ray', 'tom']);
    expect(r).not.toHaveProperty('possible');
    wellFormed(r.people, 'bea');
    const lead = (await c.get('/api/relationship?a=zed&b=kit')).body;
    expect(lead).toMatchObject({ label: null, possible: 'possible 4th great-grandfather', tie: { of: 'ancestor' } });
    expect(lead).not.toHaveProperty('path');
    expect((await c.get('/api/relationship?a=nil&b=kit')).body).toMatchObject({ label: null, tie: null, people: [{ id: 'nil' }, { id: 'kit' }] });
  });
});

const NEW = ['/api/people?ids=gus,kit', '/api/people/kit/ancestors', '/api/home'];
const MORE = ['/api/search?q=alder', '/api/people/gus', '/api/relationship?a=gus&b=kit'];
const and = (url: string, more: string) => `${url}${url.includes('?') ? '&' : '?'}${more}`;

describe('every answer about people', () => {
  it('is closed to the signed-out and to an account whose identity is not settled', async () => {
    const t = makeApp();
    await signInAdmin(t);
    const code = await inviteFor(t, 'bea');
    const c = new Client(t.app);
    const email = 'cousin@family.test';
    await c.post('/api/auth/register', { email, password: PASSWORD, givenName: 'Cora', familyName: 'Alder', birthSurname: 'Fenn', inviteCode: code });
    await c.post('/api/auth/confirm', { email, code: t.auth.lastCode(email), password: PASSWORD });
    for (const url of NEW) expect((await c.get(url)).status, url).toBe(401);
    await secondFactor(t, c, email, await c.post('/api/auth/login', { email, password: PASSWORD }));
    for (const url of [...NEW, ...MORE, '/api/meta']) {
      const r = await c.get(url);
      expect(r.status, url).toBe(403);
      expect(r.body.error, url).toBe('identity_required');
    }
  });

  it('answers 304 until the record, the question or the view changes', async () => {
    const { t, c } = await member();
    for (const url of NEW) {
      const first = await c.get(url);
      const etag = first.headers.etag;
      expect(etag, url).toMatch(new RegExp(`^"k${VIEW_SHAPE}-v`));
      expect(first.headers['cache-control']).toBe('private, no-cache');
      const again = await c.get(url, { headers: { 'if-none-match': etag } });
      expect(again.status, url).toBe(304);
      expect(again.raw.body).toBeUndefined();
      expect((await c.get(and(url, 'as=kit'), { headers: { 'if-none-match': etag } })).status, url).toBe(200);
    }
    const tags = await Promise.all([...NEW, '/api/people?ids=gus', '/api/people/kit/ancestors?leads=1', '/api/people/kit/ancestors?limit=2', '/api/people/tom/ancestors'].map(async (u) => (await c.get(u)).headers.etag));
    expect(new Set(tags).size).toBe(tags.length);
    const raw = fixtureRaw();
    await reimport(t, { ...raw, people: raw.people.map((p) => (p.id === 'nil' ? { ...p, name: 'Nil Stonewall' } : p)) });
    for (const [n, url] of NEW.entries()) expect((await c.get(url, { headers: { 'if-none-match': tags[n] } })).status, url).toBe(200);
  });

  it('reads the record again when asked for a newer one than is held', async () => {
    for (const url of [...NEW, ...MORE, '/api/meta']) {
      const { t, c } = await member({ treeRevalidateMs: 3_600_000 });
      t.app.deps.tree.invalidate();
      const rev = (await c.get(url)).body.rev as number;
      expect(rev, url).toBeGreaterThan(0);
      const raw = fixtureRaw();
      // written by another instance: this one is not told
      await importWorkspace(t.db, { ...raw, people: raw.people.map((p) => (p.id === 'nil' ? { ...p, name: 'Nil Stonewall' } : p)) }, { nowMs: t.now() });
      expect((await c.get(and(url, `rev=${rev}`))).body.rev, url).toBe(rev);
      expect((await c.get(and(url, `rev=${rev + 1}`))).body.rev, url).toBeGreaterThan(rev);
      expect((await c.get(and(url, 'rev=x'))).status, url).toBe(400);
    }
  });

  it('knows nobody an administrator has hidden: not by id, by address, as the one looking, nor in anyone’s family', async () => {
    const { t, c } = await member();
    const page = await c.get('/api/people/gus');
    await t.db.execute("UPDATE fh.person SET hidden_at = '2026-06-01T00:00:00Z' WHERE id = 'gus'");
    await t.db.execute("INSERT INTO fh.hidden_field (person_id, field, hidden_at, hidden_by) VALUES ('ray', 'born', '2026-06-01T00:00:00Z', 'fixture-admin')");
    await t.db.execute('UPDATE fh.tree_version SET version = version + 1 WHERE id = 1');
    t.app.deps.tree.invalidate();
    const refused = await c.get('/api/people/gus');
    expect(refused.status).toBe(404);
    expect(page.status).toBe(200);
    for (const url of [...NEW, ...MORE.slice(0, 1), '/api/people/kit', '/api/relationship?a=ned&b=kit']) {
      const as = await c.get(and(url, 'as=gus'));
      expect([as.status, as.body], url).toEqual([refused.status, refused.body]);
    }
    expect((await c.get('/api/people?ids=gus,gus-alder-1950,ray')).body).toMatchObject({ found: { ray: 'ray' }, missing: ['gus', 'gus-alder-1950'] });
    expect((await c.get('/api/people?ids=ray')).body.people[0]).not.toHaveProperty('born');
    for (const url of ['/api/people?ids=ned,tom,ivy,ray,otto', '/api/people/kit/ancestors?leads=1', '/api/home', '/api/search?limit=500', '/api/relationship?a=tom&b=ned']) {
      const { missing: _missing, ...answer } = (await c.get(url)).body;
      expect(JSON.stringify(answer), url).not.toMatch(/"gus"/);
    }
    for (const id of ['tom', 'ivy', 'ned', 'otto', 'bea']) {
      const { cast, tie } = (await c.get(`/api/people/${id}`)).body;
      expect(JSON.stringify([cast, tie]), id).not.toMatch(/"gus"/);
    }
  });

  it('starts from the first root for a member with no person in the record', async () => {
    const { t, c } = await member();
    await claim(c, 'uma');
    await t.db.execute("UPDATE fh.person SET hidden_at = '2026-06-01T00:00:00Z' WHERE id = 'uma'");
    await t.db.execute('UPDATE fh.tree_version SET version = version + 1 WHERE id = 1');
    t.app.deps.tree.invalidate();
    expect((await c.get('/api/home')).body).toMatchObject({ as: 'kit', person: { id: 'kit', gen: 0 } });
    expect((await c.get('/api/meta')).body).toMatchObject({ as: 'kit', you: null, roots: [{ id: 'kit' }, { id: 'wren', rel: 'Sister' }] });
    // a search still filters and sorts for them by the record's own words, which are the root children's
    expect((await c.get('/api/search?limit=1')).body).toMatchObject({ as: 'kit', people: [{ id: 'kit' }] });
  });
});
