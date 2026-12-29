/**
 * The member pages' data: the family from any starting person, living people's lifespans, the
 * family in time (who was where, the shared timeline, service), chapters as typed blocks with
 * drafts an administrator publishes, and picture tags by selection.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { convertLegacyBody, inlineMarkupOk, storyRefs } from '../src/core/blocks';
import { validateStoryDraft } from '../src/core/story-md';
import { livingYears } from '../src/core/snapshot';
import { buildIndex, relationship, relativesOf } from '../src/core/tree';
import { readWorkspace } from '../src/db/importer';
import { historyRow, serviceYears } from '../src/db/notebooks';
import { parseHistorySeed, seedHistory } from '../src/db/seed';
import type { Person } from '../src/core/types';
import type { TestApp } from './fixtures';
import { Client, fixtureActions, fixtureCopies, fixtureRaw, fixtureService, fixtureVisit, fixtureWalls, goodSources, inviteFor, makeApp, reimport, signInAdmin, signUpRelative } from './fixtures';

async function world(opts: Parameters<typeof makeApp>[0] = { extras: true }) {
  const t = makeApp({ memberChanges: 'approve-first', ...opts });
  const admin = await signInAdmin(t);
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  return { t, admin, lee, bea };
}

/** Makes the API look at the database again (a write from outside the API). */
async function touched(t: TestApp): Promise<void> {
  await t.db.execute('UPDATE fh.tree_version SET version = version + 1 WHERE id = 1');
  t.app.deps.tree.invalidate();
}

const HISTORY = [
  { id: 'civil-war', title: 'American Civil War', kind: 'war', from_year: 1861, to_year: 1865, country: 'US', region: null, summary: 'Eleven states left the Union. Four years of war followed.', source_url: 'https://example.org/civil-war', importance: 3 },
  { id: 'great-flu', title: 'Influenza pandemic', kind: 'epidemic', from_year: 1918, to_year: 1920, country: null, region: null, summary: 'A new influenza went round the world. Tens of millions died.', source_url: 'https://example.org/flu', importance: 3 },
  { id: 'welsh-strike', title: 'A strike in Wales', kind: 'other', from_year: 1930, to_year: 1935, country: 'GB', region: 'GB-WLS', summary: 'Pits stood idle. Families moved away.', source_url: 'https://example.org/strike', importance: 1 },
  { id: 'french-law', title: 'A French law', kind: 'law', from_year: 1953, country: 'FR', summary: 'One sentence. Another.', source_url: 'https://example.org/law', importance: 2 },
  { id: 'polish-move', title: 'Somewhere the family was not', kind: 'migration', from_year: 1950, to_year: 1960, country: 'PL', summary: 'x. y.', importance: 2 },
];

describe('the family from any starting person', () => {
  it('gives everyone connected a generation, the words, a side and whether the link is proven', async () => {
    const { lee } = await world();
    const r = await lee.get('/api/tree/relative?from=kit');
    expect(r.status).toBe(200);
    expect(r.body.from).toEqual({ id: 'kit', name: 'Kit Alder', years: '2015 – now', sex: 'M', living: true });
    const p = r.body.people;
    expect(p.kit).toEqual({ gen: 0, label: 'Starting person', side: 'r', proven: true });
    expect(p.wren).toEqual({ gen: 0, label: 'Sister', side: 'b', proven: true });
    expect(p.tom).toEqual({ gen: 1, label: 'Father', side: 'p', proven: true });
    expect(p.ana).toEqual({ gen: 1, label: 'Mother', side: 'm', proven: true });
    expect(p.jan).toEqual({ gen: 2, label: 'Grandfather', side: 'm', proven: true });
    expect(p.bea).toEqual({ gen: 1, label: 'Aunt', side: 'p', proven: true });
    expect(p.ray).toEqual({ gen: 2, label: 'Great-uncle', side: 'p', proven: true });
    expect(p.lee).toEqual({ gen: 1, label: '1st cousin once removed', side: 'p', proven: true });
    expect(p.roo).toMatchObject({ gen: -1, label: '2nd cousin once removed' });
    // married in: the side of the relative they married; a step-relation only where the record says so
    expect(p.fay).toEqual({ gen: 2, label: 'Wife of great-uncle', side: 'p', proven: true });
    expect(p.rex).toEqual({ gen: 2, label: 'Earlier husband of grandmother', side: 'p', proven: true });
    expect(p.val).toEqual({ gen: 5, label: 'Step-3rd great-grandmother', side: 'p', proven: true });
    // reached only through a possible parent
    expect(p.zed).toEqual({ gen: 6, label: 'Possible 4th great-grandfather', side: 'p', proven: false });
    // not connected: left out (a relative's in-laws, a stranger)
    expect(p.hal).toBeUndefined();
    expect(p.nil).toBeUndefined();
    expect(r.body.count).toBe(Object.keys(p).length);
  });

  it('starts from the member by default, from anyone on request, and is cached per starting person', async () => {
    const { t, lee, bea } = await world();
    const own = await lee.get('/api/tree/relative');
    expect(own.body.from.id).toBe('lee');
    expect(own.body.people.pip).toEqual({ gen: -1, label: 'Daughter', side: 'r', proven: true });
    expect(own.body.people.roo).toEqual({ gen: -2, label: 'Grandson', side: 'r', proven: true });
    expect(own.body.people.uma).toEqual({ gen: 0, label: 'Wife', side: 's', proven: true });
    expect(own.body.people.hal).toEqual({ gen: 2, label: 'Grandfather', side: 'm', proven: true });
    expect(own.body.people.gus).toEqual({ gen: 1, label: 'Uncle', side: 'p', proven: true });
    expect(own.body.people.kit).toMatchObject({ gen: -1, label: '1st cousin once removed', side: 'p' });

    const fromBea = (await bea.get('/api/tree/relative')).body.people;
    expect(fromBea.tom).toEqual({ gen: 0, label: 'Brother', side: 'b', proven: true });
    expect(fromBea.otto).toEqual({ gen: 0, label: 'Half-brother', side: 'm', proven: true });
    expect(fromBea.kit).toEqual({ gen: -1, label: 'Nephew', side: 'b', proven: true });
    expect(fromBea.ana).toEqual({ gen: 0, label: 'Sister-in-law', side: 'b', proven: true });

    // the same words as the pairwise route
    const pair = (await lee.get('/api/relationship?a=fay&b=kit')).body;
    expect(pair.label).toBe('wife of great-uncle');

    // an ETag per starting person: unchanged until the record changes
    const etag = own.headers.etag;
    expect(etag).toContain('rel-lee');
    expect((await lee.get('/api/tree/relative', { headers: { 'if-none-match': etag } })).status).toBe(304);
    await touched(t);
    expect((await lee.get('/api/tree/relative', { headers: { 'if-none-match': etag } })).status).toBe(200);
    expect((await lee.get('/api/tree/relative?from=nobody')).status).toBe(404);
    expect((await lee.get('/api/tree/relative?from=..%2Fx')).status).toBe(404);
  });

  it('says, for every pair of the fixture and of the sample family, what the pairwise route says', () => {
    const sample = readWorkspace(join(import.meta.dirname, '..', '..', '..', 'sample')).people;
    for (const people of [fixtureRaw().people, sample, ended()]) {
      const idx = buildIndex(people);
      let compared = 0;
      for (const start of people) {
        const found = relativesOf(idx, start.id) as Map<string, { label: string; proven: boolean }>;
        expect(found.get(start.id)).toMatchObject({ gen: 0, label: 'Starting person', proven: true });
        for (const other of people) {
          if (other.id === start.id) continue;
          const pair = relationship(idx, other.id, start.id).label;
          const bulk = found.get(other.id);
          // whoever the pairwise route links through proven parents has the same words here
          if (pair !== null) expect([other.id, start.id, bulk?.label.toLowerCase(), bulk?.proven], `${other.id} to ${start.id}`).toEqual([other.id, start.id, pair, true]);
          else if (bulk) expect(bulk.proven, `${other.id} to ${start.id}`).toBe(false);
          compared++;
        }
      }
      expect(compared).toBe(people.length * (people.length - 1));
      expect(relativesOf(idx, 'nobody')).toBeNull();
    }
    // someone with no relatives on record is connected to themselves only
    expect([...(relativesOf(buildIndex(fixtureRaw().people), 'nil') ?? new Map()).keys()]).toEqual(['nil']);
  });

  it('keeps the chosen starting person and the recent choices on the account', async () => {
    const { lee, bea } = await world();
    const first = await lee.get('/api/me/start');
    expect(first.body).toEqual({ start: { id: 'lee', name: 'Lee Alder', years: '', sex: 'M', living: true }, chosen: false, own: { id: 'lee', name: 'Lee Alder', years: '', sex: 'M', living: true }, recent: [] });

    const chosen = await lee.put('/api/me/start', { personId: 'gus' });
    expect(chosen.status).toBe(200);
    expect(chosen.body.start).toMatchObject({ id: 'gus', name: 'Gus Alder', years: '1950 – 2015' });
    expect(chosen.body.start.photo).toMatch(/^\/api\/media\/file\//);
    expect(chosen.body.chosen).toBe(true);
    expect(chosen.body.recent.map((p: { id: string }) => p.id)).toEqual(['gus']);
    await lee.put('/api/me/start', { personId: 'ned' });
    const again = await lee.put('/api/me/start', { personId: 'gus' });
    expect(again.body.recent.map((p: { id: string }) => p.id)).toEqual(['gus', 'ned']);
    // one's own person is always offered and never fills the list; null goes back to it
    const back = await lee.put('/api/me/start', { personId: null });
    expect(back.body).toMatchObject({ start: { id: 'lee' }, chosen: false });
    expect(back.body.recent.map((p: { id: string }) => p.id)).toEqual(['gus', 'ned']);
    expect((await lee.put('/api/me/start', { personId: 'lee' })).body).toMatchObject({ start: { id: 'lee' }, chosen: false });
    expect((await lee.get('/api/me/start')).body.recent).toHaveLength(2);
    // the list is short, and each account has its own
    for (const id of ['kit', 'wren', 'tom', 'ana', 'ivy', 'ada', 'sam', 'eve', 'abe']) await lee.put('/api/me/start', { personId: id });
    const full = (await lee.get('/api/me/start')).body;
    expect(full.recent).toHaveLength(8);
    expect(full.recent[0].id).toBe('abe');
    expect((await bea.get('/api/me/start')).body.recent).toEqual([]);
    expect((await lee.put('/api/me/start', { personId: 'nobody' })).status).toBe(404);
    expect((await lee.put('/api/me/start', {})).status).toBe(404);
  });

  it('lists the member\'s own children and grandchildren', async () => {
    const { lee, bea } = await world();
    const family = (await lee.get('/api/me/family')).body;
    expect(family.person).toMatchObject({ id: 'lee', living: true });
    expect(family.children).toEqual([{ id: 'pip', name: 'Pip Alder', years: '', sex: 'F', living: true, children: [{ id: 'roo', name: 'Roo Alder', years: '', sex: 'M', living: true }] }]);
    expect((await bea.get('/api/me/family')).body).toMatchObject({ person: { id: 'bea', years: '1975 – now' }, children: [] });
  });
});

/** The fixture family with a divorce, a death, an ended partnership and step links recorded with no marriage. */
function ended(): Person[] {
  const people = fixtureRaw().people;
  const of = (id: string) => people.find((p) => p.id === id)!;
  const union = (a: string, b: string, kind: 'marriage' | 'partnership', reason: 'divorce' | 'death', by: 'link' | 'death') => {
    for (const [x, y] of [[a, b], [b, a]] as const) (of(x).unions ??= []).push({ id: y, kind, start: null, end: { reason, d: null, year: null, by } });
  };
  union('ivy', 'rex', 'marriage', 'divorce', 'link');
  union('gus', 'ivy', 'marriage', 'death', 'death');
  union('lee', 'uma', 'partnership', 'divorce', 'link');
  of('nil').steps = [{ id: 'hal' }];
  of('kit').steps = [{ id: 'nil' }];
  return people;
}

describe('the words of an ended marriage and of a step link', () => {
  it('are the same from a starting person as between two', () => {
    const idx = buildIndex(ended());
    const word = (from: string, id: string) => relativesOf(idx, from)!.get(id);
    expect(word('ivy', 'rex')).toMatchObject({ label: 'Former husband', gen: 0, side: 's' });
    expect(word('ivy', 'gus')).toMatchObject({ label: 'Late husband' });
    expect(word('lee', 'uma')).toMatchObject({ label: 'Former partner' });
    // a step link on its own connects, and says no side
    expect(word('nil', 'hal')).toEqual({ gen: 1, label: 'Stepfather', side: null, proven: true });
    expect(word('hal', 'nil')).toEqual({ gen: -1, label: 'Stepson', side: null, proven: true });
    expect(relationship(idx, 'hal', 'nil').label).toBe('stepfather');
  });
});

describe('living people\'s lifespans', () => {
  it('reads "<birth year> – now" wherever a living person with a birth year is returned', async () => {
    const raw = fixtureRaw();
    raw.people.push({ id: 'due', name: 'Baby Alder', sex: 'U', side: 'p', group: 'alder', status: 'confirmed', years: 'expected Jan 2027', rel: '', gen: null, parents: ['pip'], spouses: [], src: [], living: 1, minor: 1, born: { d: 'expected Jan 2027' } });
    const { lee } = await world({ raw, extras: true });
    const index = (await lee.get('/api/index')).body.people as { id: string; years?: string; living?: number }[];
    const years = (id: string) => index.find((p) => p.id === id)?.years;
    expect(years('bea')).toBe('1975 – now');
    expect(years('kit')).toBe('2015 – now');
    expect(index.find((p) => p.id === 'bea')?.living).toBe(1);
    // no birth year on record: nothing is made up; the dead keep their years; a child not yet born has no lifespan
    expect(years('lee')).toBe('');
    expect(years('gus')).toBe('1950 – 2015');
    expect(years('due')).toBe('expected Jan 2027');
    expect((await lee.get('/api/people/bea')).body.person).toMatchObject({ years: '1975 – now', living: 1 });
    expect((await lee.get('/api/search?q=bea')).body.people[0]).toMatchObject({ id: 'bea', years: '1975 – now' });
    expect((await lee.get('/api/tree?root=kit&up=1')).body.people.find((p: { id: string }) => p.id === 'kit').years).toBe('2015 – now');
  });

  it('is worked out from the record alone', () => {
    const base = { id: 'x', name: 'X', parents: [], spouses: [], src: [] };
    expect(livingYears({ ...base, living: 1, born: { d: '3 May 1961' } })).toBe('1961 – now');
    expect(livingYears({ ...base, living: 1, years: 'b. 1961' })).toBe('1961 – now');
    expect(livingYears({ ...base, minor: 1, born: { d: '2030' } }, 2026)).toBeNull();
    expect(livingYears({ ...base, living: 1 })).toBeNull();
    expect(livingYears({ ...base, born: { d: '1961' } })).toBeNull();
    expect(livingYears({ ...base, living: 1, born: { d: '1961' }, died: { d: '2020' } })).toBeNull();
  });
});

describe('the family in time', () => {
  async function timed() {
    const w = await world();
    const seed = parseHistorySeed(HISTORY);
    expect(seed.problems).toEqual([]);
    expect(await seedHistory(w.t.db, seed.rows, { nowMs: w.t.now() })).toMatchObject({ created: 5, updated: 0, removed: 0 });
    w.t.app.deps.tree.invalidate();
    return w;
  }

  it('says who was alive in a year and where: a dated home, else the birthplace', async () => {
    const { t, lee } = await timed();
    const r = await lee.get('/api/times?year=1955');
    expect(r.status).toBe(200);
    expect(r.body.year).toBe(1955);
    const people = r.body.people as { id: string; place: string; cc: string; rg: string; basis: string; assumed?: boolean; guess?: boolean; since?: number; lat?: number }[];
    expect(people.map((p) => p.id).sort()).toEqual(['ada', 'eve', 'gus', 'hal', 'ivy', 'jan', 'ned', 'nil', 'ray', 'rex', 'sam']);
    const of = (id: string) => people.find((p) => p.id === id);
    expect(of('gus')).toEqual({ id: 'gus', place: 'Leeds, England', cc: 'GB', rg: 'ENG', basis: 'birthplace' });
    expect(of('ada')).toEqual({ id: 'ada', place: 'Wales', cc: 'GB', rg: 'WLS', basis: 'birthplace' });
    expect(of('sam')).toMatchObject({ basis: 'birthplace', guess: true });
    // no birthplace on record: listed, placed nowhere
    expect(of('eve')).toEqual({ id: 'eve', place: '', cc: '', rg: '', basis: 'birthplace' });
    // leads and people without a birth year are not placed in time; nobody appears before birth or after death
    expect(of('zed')).toBeUndefined();
    expect(((await lee.get('/api/times?year=1949')).body.people as { id: string }[]).map((p) => p.id)).not.toContain('gus');
    expect(((await lee.get('/api/times?year=2016')).body.people as { id: string }[]).map((p) => p.id)).not.toContain('gus');
    // the living count to the present; a child born later is not there yet
    const now = ((await lee.get('/api/times?year=2026')).body.people as { id: string }[]).map((p) => p.id);
    expect(now).toEqual(expect.arrayContaining(['bea', 'kit']));
    expect(((await lee.get('/api/times?year=2014')).body.people as { id: string }[]).map((p) => p.id)).not.toContain('kit');

    // a dated home takes over from the birthplace from its year on, with coordinates when the place has them
    await t.db.execute("INSERT INTO fh.place (id, name, normalised_name, country, region, latitude, longitude) VALUES ('pl-york', 'York, England', 'york england x', 'GB', 'ENG', 53.96, -1.08)");
    await t.db.execute("INSERT INTO fh.event (id, person_id, kind, year, place_id, place_text, origin, position) VALUES ('gus:home1', 'gus', 'residence', 1970, 'pl-york', 'York', 'self', 50)");
    await t.db.execute("INSERT INTO fh.event (id, person_id, kind, year, place_id, place_text, origin, position, review) VALUES ('gus:home2', 'gus', 'residence', 1960, 'pl-york', 'York', 'self', 51, 'pending')");
    await touched(t);
    const at = async (year: number) => ((await lee.get(`/api/times?year=${year}`)).body.people as { id: string }[]).find((p) => p.id === 'gus');
    expect(await at(1965)).toMatchObject({ basis: 'birthplace', place: 'Leeds, England' });
    expect(await at(1980)).toEqual({ id: 'gus', place: 'York, England', cc: 'GB', rg: 'ENG', lat: 53.96, lon: -1.08, basis: 'home', since: 1970 });

    for (const bad of ['', 'x', '19', '99999', '0999', '2027']) expect((await lee.get(`/api/times?year=${bad}`)).status, bad).toBe(400);
  });

  it('adds the shared timeline for the places the family was in, and the service records active then', async () => {
    const { lee } = await timed();
    const y1955 = (await lee.get('/api/times?year=1955')).body;
    // France had Ivy in 1953…1955? the law is 1953 only; Poland had nobody
    expect(y1955.events).toEqual([]);
    const y1953 = (await lee.get('/api/times?year=1953')).body;
    expect(y1953.events).toEqual([{ id: 'french-law', title: 'A French law', kind: 'law', from: 1953, to: 1953, country: 'FR', region: null, summary: 'One sentence. Another.', url: 'https://example.org/law', importance: 2, scope: 'country', people: 1 }]);
    const y1932 = (await lee.get('/api/times?year=1932')).body;
    expect(y1932.events.map((e: { id: string; scope: string; people: number }) => [e.id, e.scope, e.people])).toEqual([['welsh-strike', 'region', 1]]);
    const y1919 = (await lee.get('/api/times?year=1919')).body;
    expect(y1919.events).toHaveLength(1);
    expect(y1919.events[0]).toMatchObject({ id: 'great-flu', scope: 'world', people: y1919.people.length });

    const y1863 = (await lee.get('/api/times?year=1863')).body;
    expect(y1863.service).toEqual([
      { id: 's1', person: 'sam', name: 'Sam Alder', war: 'civil-war', label: 'Civil War', side: 'Union', branch: '', unit: 'Co. A', rank: 'Private', from: 1862, to: 1865, grade: 'confirmed' },
      { id: 's2', person: 'zed', name: 'Zed Alder', war: 'civil-war', label: 'Civil War', side: 'Confederate', branch: '', unit: 'Co. A', rank: 'Private', from: 1862, to: 1865, grade: 'lead' },
      { id: 's4', person: null, via: 'ivy', name: 'Al Marsh', war: 'world-war-2', label: 'World War II', side: '', branch: '', unit: 'Co. A', rank: 'Private', from: 1862, to: 1865, grade: 'probable' },
    ]);
    // Abe was in Pennsylvania during the war
    expect(y1863.events.map((e: { id: string }) => e.id)).toEqual(['civil-war']);
    expect((await lee.get('/api/times?year=1870')).body.service).toEqual([]);
  });

  it('gives the wars and events as bands with the family members involved', async () => {
    const { t, lee } = await timed();
    const eras = (await lee.get('/api/times/eras')).body.eras as { id: string; source: string; people: number; from: number | null }[];
    expect(eras.map((e) => e.id)).toEqual(['civil-war', 'great-flu', 'welsh-strike', 'world-war-2', 'polish-move', 'french-law']);
    const of = (id: string) => eras.find((e) => e.id === id);
    // a war in both lists is one band: the family's count, the timeline's description
    expect(of('civil-war')).toEqual({ id: 'civil-war', kind: 'war', title: 'Civil War', from: 1861, to: 1865, source: 'both', history: 'civil-war', people: 2, records: 2, country: 'US', region: null, summary: 'Eleven states left the Union. Four years of war followed.', url: 'https://example.org/civil-war', importance: 3 });
    expect(of('world-war-2')).toMatchObject({ source: 'service', kind: 'war', people: 1, records: 1, from: 1941, to: 1945 });
    // an era nobody of the family served in is not a band
    expect(of('cold-war')).toBeUndefined();
    expect(of('welsh-strike')).toMatchObject({ source: 'history', people: 1, country: 'GB', region: 'WLS' });
    expect(of('polish-move')).toMatchObject({ source: 'history', people: 0 });
    // world-wide: everyone alive at some point while it lasted (Abe, Sam, Eve, Ned, Ike, Nil)
    expect(of('great-flu')).toMatchObject({ source: 'history', people: 6 });

    // the same war under another id and a fuller name is still one band; one that only shares its years is not
    const more = parseHistorySeed([
      { id: 'second-world-war', title: 'Second World War', kind: 'war', from_year: 1939, to_year: 1945, summary: 'a. b.' },
      { id: 'american-civil-war', title: 'American Civil War', kind: 'war', from_year: 1861, to_year: 1865, country: 'US', summary: 'c. d.' },
      { id: 'other-thing', title: 'Something else', kind: 'disaster', from_year: 1941, to_year: 1945, summary: 'e. f.' },
    ]);
    await seedHistory(t.db, more.rows, { nowMs: t.now() });
    t.app.deps.tree.invalidate();
    const merged = (await lee.get('/api/times/eras')).body.eras as { id: string; source: string; history?: string; from: number }[];
    expect(merged.map((e) => [e.id, e.source, e.history ?? null])).toEqual([['civil-war', 'both', 'american-civil-war'], ['other-thing', 'history', null], ['world-war-2', 'both', 'second-world-war']]);
    expect(merged.find((e) => e.id === 'world-war-2')).toMatchObject({ from: 1941, summary: 'a. b.' });
  });

  it('gives everyone alive by decade and place as nameless counts', async () => {
    const { lee } = await timed();
    const s = (await lee.get('/api/places/alive')).body;
    expect(s).toMatchObject({ v: 1, step: 10, from: 1860, to: 2020 });
    const rows = s.rows as [number, string, string, number, number][];
    expect(JSON.stringify(s)).not.toMatch(/Alder|gus|Leeds/);
    const at = (decade: number) => rows.filter((r) => r[0] === decade);
    // 1960: Gus, Ned and Ray in England (direct line: Gus, Ned), Sam there by a guess, Ada in Wales, Ivy in France, Jan in Czechoslovakia; Eve (direct line), Hal, Rex and Nil nowhere known
    expect(at(1960)).toEqual([
      ['1960', '', '', 0, 3],
      ['1960', '', '', 2, 1],
      ['1960', 'CZ', '', 2, 1],
      ['1960', 'FR', '', 2, 1],
      ['1960', 'GB', 'ENG', 0, 1],
      ['1960', 'GB', 'ENG', 2, 2],
      ['1960', 'GB', 'ENG', 3, 1],
      ['1960', 'GB', 'WLS', 2, 1],
    ].map(([d, ...rest]) => [Number(d), ...rest]));
    // counts add up to the people listed for that year
    const listed = (await lee.get('/api/times?year=1960')).body.people.length;
    expect(at(1960).reduce((n, r) => n + r[4], 0)).toBe(listed);
    // flag 8 marks a lifespan that had to be assumed; everyone here has a death year or is living
    expect(rows.every((r) => (r[3] & 8) === 0)).toBe(true);
  });

  it('reads service years from the dates as written, else from the war', () => {
    expect(serviceYears({ from: 'Aug 1862', to: '1865' }, undefined)).toEqual({ from: 1862, to: 1865 });
    expect(serviceYears({ from: '1917–18 (drafted)', to: '' }, { from: 1917, to: 1918 })).toEqual({ from: 1917, to: 1918 });
    expect(serviceYears({ from: '1918', to: '' }, { from: 1917, to: 1918 })).toEqual({ from: 1918, to: 1918 });
    expect(serviceYears({ from: '', to: '' }, { from: 1941, to: 1945 })).toEqual({ from: 1941, to: 1945 });
    expect(serviceYears({ from: '?', to: '?' }, { from: null, to: null })).toEqual({ from: null, to: null });
  });

  it('keeps service records and places to visit as rows of their own, and the shared timeline apart from the family', async () => {
    const { t, lee } = await timed();
    const n = async (table: string) => Number((await t.db.query<{ n: number }>(`SELECT count(*) AS n FROM fh.${table}`))[0].n);
    // the research's wars are conflicts now (two here; nobody served in the third), each side a row
    expect([await n('conflict'), await n('conflict_side'), await n('service_record'), await n('service_record_source'), await n('place_to_visit'), await n('place_to_visit_person')]).toEqual([2, 2, 3, 4, 2, 2]);
    const record = (await t.db.query<Record<string, unknown>>("SELECT person_id, war_key, conflict_id, side_id, side, side_group, unit, rank, from_text, from_year, to_year, engagements, files, grade FROM fh.service_record WHERE id = 's1'"))[0];
    expect(record).toEqual({ person_id: 'sam', war_key: 'civil-war', conflict_id: 'civil-war', side_id: 'civil-war:union', side: 'Union', side_group: 'union', unit: 'Co. A', rank: 'Private', from_text: '1862', from_year: 1862, to_year: 1865, engagements: ['Shiloh'], files: ['Service record (unread)'], grade: 'confirmed' });
    // the notebook pages keep only what is not a record
    const pages = await t.db.query<{ kind: string; body: Record<string, unknown> }>("SELECT kind, body FROM fh.document WHERE kind IN ('service', 'visit') ORDER BY kind");
    expect(Object.keys(pages[0].body).sort()).toEqual(['checked', 'likeness', 'open', 'people', 'wars']);
    expect(Object.keys(pages[1].body).sort()).toEqual(['graves', 'regions', 'unplaced']);
    // served as before
    expect((await lee.get('/api/service')).body.entries.map((e: { id: string }) => e.id)).toEqual(['s1', 's2', 's4']);
    expect((await lee.get('/api/visit')).body.entries.map((e: { id: string }) => e.id)).toEqual(['v1', 'v2']);
    // a place to visit shares the town's place row; nothing has coordinates it was not given
    const place = (await t.db.query<{ name: string; country: string; region: string; latitude: number | null }>("SELECT p.name, p.country, p.region, p.latitude FROM fh.place_to_visit v JOIN fh.place p ON p.id = v.place_id WHERE v.id = 'v2'"))[0];
    expect(place).toEqual({ name: 'Gettysburg, Pennsylvania, United States', country: 'US', region: 'PA', latitude: null });

    // the seed: unchanged entries are left alone, a changed one is updated, one that is gone is removed
    const next = parseHistorySeed({ events: [...HISTORY.slice(0, 3), { ...HISTORY[3], title: 'A French law, renamed' }] });
    expect(await seedHistory(t.db, next.rows, { nowMs: t.now() })).toEqual({ created: 0, updated: 1, removed: 1, unchanged: 3, taken: [] });
    expect(await seedHistory(t.db, next.rows, { nowMs: t.now() })).toEqual({ created: 0, updated: 0, removed: 0, unchanged: 4, taken: [] });
    // a bad entry is reported and left out, never loaded half-read
    const bad = parseHistorySeed([{ id: 'Bad Id', title: 'x', from_year: 1900 }, { id: 'no-year', title: 'x' }, { id: 'ok', title: 'Fine', from_year: 1900, kind: 'nonsense', importance: 9, region: 'US-PA' }, { id: 'ok', title: 'Twice', from_year: 1901 }]);
    expect(bad.problems).toHaveLength(3);
    expect(bad.rows).toEqual([{ id: 'ok', title: 'Fine', kind: 'other', from_year: 1900, to_year: null, country: 'US', region: 'PA', summary: null, source_url: null, importance: 3, origin: 'seed' }]);
    expect(historyRow({ id: 'x-y', title: 'T', from_year: 1900, to_year: 1890 })).toMatch(/to_year/);
    expect(parseHistorySeed('nope').problems).toHaveLength(1);
  });

  it('removes a service record or a place to visit the research no longer lists, and keeps the rest untouched', async () => {
    const { t, lee } = await timed();
    const raw = { ...fixtureRaw(), service: fixtureService(), visit: fixtureVisit(), copies: fixtureCopies(), actions: fixtureActions(), walls: fixtureWalls() };
    const before = Number((await t.db.query<{ n: number }>('SELECT count(*) AS n FROM fh.change_log'))[0].n);
    await reimport(t, raw);
    expect(Number((await t.db.query<{ n: number }>('SELECT count(*) AS n FROM fh.change_log'))[0].n)).toBe(before);
    const service = raw.service;
    const visit = raw.visit;
    await reimport(t, { ...raw, service: { ...service, entries: service.entries.filter((e) => e.id !== 's2').map((e) => (e.id === 's1' ? { ...e, rank: 'Corporal', src: [2] } : e)) }, visit: { ...visit, entries: visit.entries.filter((e) => e.id !== 'v1') } });
    const entries = (await lee.get('/api/service')).body.entries as { id: string; rank: string; src: number[] }[];
    expect(entries.map((e) => [e.id, e.rank, e.src])).toEqual([['s1', 'Corporal', [2]], ['s4', 'Private', [2]]]);
    expect((await lee.get('/api/visit')).body.entries.map((e: { id: string }) => e.id)).toEqual(['v2']);
    expect(Number((await t.db.query<{ n: number }>('SELECT count(*) AS n FROM fh.place_to_visit_person'))[0].n)).toBe(1);
  });
});

describe('chapters as typed blocks', () => {
  const draft = {
    title: 'The bees of Leeds',
    kicker: 'Alder',
    dek: 'Three generations and their hives.',
    branch: 'alder',
    side: 'p',
    hero: 'm-gus',
    people: ['gus', 'ned'],
    body: [
      { type: 'heading', text: 'Hives' },
      { type: 'text', text: 'When <b>[[gus|Gus]]</b> took over the hives from [[ned|his father]], <i>nothing</i> changed.', src: [1] },
      { type: 'quote', text: 'Ned, head; Ada, wife', source: 'Census return, household of Ned Alder', n: 2 },
      { type: 'figure', media: 'm-gus', caption: 'Gus with his hives, and [[ray|Ray]] behind.' },
      { type: 'person', id: 'ada', note: 'Kept the accounts.' },
      { type: 'place', visit: 'v1', note: 'The grave is easy to find.' },
      { type: 'timeline', title: 'In short', items: [{ date: '1950', text: 'Gus is born.', src: [1] }, { date: 'c. 1970', text: 'The hives move to York.' }] },
      { type: 'map', title: 'Where', places: [{ name: 'Leeds, England', cc: 'GB', rg: 'ENG', year: 1950 }, { name: 'Harwell', note: 'The cemetery.' }] },
    ],
  };

  const DRAFT_MARKDOWN = [
    '## Hives',
    'When **[Gus](person:gus)** took over the hives from [his father](person:ned), *nothing* changed.[^1]',
    '> Ned, head; Ada, wife\n> — Census return, household of Ned Alder [^2]',
    '![Gus with his hives, and [Ray](person:ray) behind.](picture:m-gus)',
    '::person ada | Kept the accounts.',
    '::place v1 | The grave is easy to find.',
    '## In short',
    '- **1950** Gus is born.[^1]\n- **c. 1970** The hives move to York.',
    '## Where',
    '- Leeds, England (1950)\n- Harwell: The cemetery.',
  ].join('\n\n');

  it('converts the research build\'s blocks without losing anything', () => {
    const legacy = [
      { t: 'h', text: 'A heading' },
      { t: 'p', html: 'With <i>[[gus|Gus]]</i> and [[ned|Ned]].' },
      { t: 'q', text: 'Words', cite: 'A letter' },
      { t: 'fig', media: 'm-gus', caption: 'A <i>caption</i>' },
      { t: 'people', ids: ['ada', 'ray'] },
      { t: 'odd', text: 'kept as a paragraph' },
    ];
    const blocks = convertLegacyBody(legacy);
    expect(blocks).toEqual([
      { type: 'heading', text: 'A heading' },
      { type: 'text', text: 'With <i>[[gus|Gus]]</i> and [[ned|Ned]].' },
      { type: 'quote', text: 'Words', source: 'A letter' },
      { type: 'figure', media: 'm-gus', caption: 'A <i>caption</i>' },
      { type: 'person', id: 'ada' },
      { type: 'person', id: 'ray' },
      { type: 'text', text: 'kept as a paragraph' },
    ]);
    // converting twice changes nothing
    expect(convertLegacyBody(blocks)).toEqual(blocks);
    expect(storyRefs(blocks)).toMatchObject({ people: ['gus', 'ned', 'ada', 'ray'], media: ['m-gus'], inlineLinks: 2, counts: { heading: 1, text: 2, quote: 1, figure: 1, person: 2 } });
    expect(inlineMarkupOk('a <b>b</b> <em>c</em> [[x|y]]')).toBe(true);
    expect(inlineMarkupOk('<script>x</script>')).toBe(false);
    expect(inlineMarkupOk('<b onclick="x">y</b>')).toBe(false);
  });

  // (a card of someone the record does not have is left out as one of someone hidden or removed is: test/hidden.test.ts)
  it('serves an imported chapter as one markdown document with what it points at, and keeps the link tables in step', async () => {
    const raw = fixtureRaw();
    raw.stories = [{ ...raw.stories[0], body: [{ t: 'p', html: 'Once [[gus|Gus]] and [[ned|Ned]] kept bees.' }, { t: 'fig', media: 'm-gus', caption: 'Hives' }, { t: 'people', ids: ['ada', 'gone'] }] }];
    const { t, lee } = await world({ raw, extras: true });
    const s = (await lee.get('/api/stories/the-alders')).body;
    expect(s).toMatchObject({ slug: 'the-alders', format: 3, title: 'The Alders', people: ['gus'], mentioned: ['ned', 'ada'], version: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(s.body).toBeUndefined();
    expect(s.markdown).toBe('Once [Gus](person:gus) and [Ned](person:ned) kept bees.\n\n![Hives](picture:m-gus)\n\n::person ada');
    expect(Object.keys(s.refs.people).sort()).toEqual(['ada', 'gus', 'ned']);
    expect(s.refs.people.gus).toMatchObject({ name: 'Gus Alder', years: '1950 – 2015' });
    expect(s.refs.media['m-gus'].file).toMatch(/^\/api\/media\/file\//);
    const links = await t.db.query('SELECT person_id, position, in_list FROM fh.story_person ORDER BY position');
    expect(links).toEqual([{ person_id: 'gus', position: 0, in_list: true }, { person_id: 'ned', position: 1, in_list: false }, { person_id: 'ada', position: 2, in_list: false }]);
    // a profile lists the chapters the person appears in, however they appear
    expect((await lee.get('/api/people/ned')).body.stories).toEqual([{ slug: 'the-alders', title: 'The Alders', kicker: '' }]);
    expect((await lee.get('/api/people/ray')).body.stories).toEqual([]);
    expect((await lee.get('/api/stories')).body[0]).toMatchObject({ slug: 'the-alders', people: ['gus'] });
  });

  it('takes a draft as a suggestion of kind "story" and publishes it when an administrator approves', async () => {
    const { t, admin, lee } = await world();
    const sent = await lee.post('/api/suggestions', { kind: 'story', summary: 'A chapter about the bees', details: 'Mostly from the census.', sources: goodSources, story: draft });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const id = sent.body.suggestion.id as string;
    expect(sent.body.suggestion).toMatchObject({ kind: 'story', status: 'pending', personId: null });
    // sent as typed blocks, the form before the document, it is kept as the document
    expect(sent.body.suggestion.proposed.story.body).toBeUndefined();
    expect(sent.body.suggestion.proposed.story.markdown).toBe(DRAFT_MARKDOWN);
    // nothing is published by sending it
    expect((await lee.get('/api/stories')).body).toHaveLength(1);
    expect((await lee.get('/api/stories/the-bees-of-leeds')).status).toBe(404);
    expect((await lee.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve' })).status).toBe(403);

    const decided = await admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve', note: 'Lovely.' });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    expect(decided.body.suggestion.proposed.story.slug).toBe('the-bees-of-leeds');
    const list = (await lee.get('/api/stories')).body as { slug: string; order: number; people: string[] }[];
    expect(list.map((s) => [s.slug, s.order])).toEqual([['the-alders', 1], ['the-bees-of-leeds', 2]]);
    const s = (await lee.get('/api/stories/the-bees-of-leeds')).body;
    expect(s).toMatchObject({ format: 3, title: 'The bees of Leeds', kicker: 'Alder', dek: 'Three generations and their hives.', branch: 'alder', side: 'p', hero: 'm-gus', people: ['gus', 'ned'], mentioned: ['ray', 'ada'] });
    expect(s.markdown).toBe(DRAFT_MARKDOWN);
    expect(Object.keys(s.refs.visits)).toEqual(['v1']);
    expect(s.refs.visits.v1).toMatchObject({ title: 'Grave of Gus Alder', town: 'Harwell' });
    // the link tables follow the document
    expect((await t.db.query("SELECT person_id, in_list FROM fh.story_person WHERE story_slug = 'the-bees-of-leeds' ORDER BY position")).map((r) => Object.values(r))).toEqual([['gus', true], ['ned', true], ['ray', false], ['ada', false]]);
    const places = await t.db.query<{ place_to_visit_id: string | null; name: string | null }>("SELECT sp.place_to_visit_id, p.name FROM fh.story_place sp LEFT JOIN fh.place p ON p.id = sp.place_id WHERE sp.story_slug = 'the-bees-of-leeds' ORDER BY sp.position");
    // a map's places are words of the document, not places of the record
    expect(places).toEqual([{ place_to_visit_id: 'v1', name: null }]);
    const row = (await t.db.query<{ contributed_by: string; suggestion_id: string }>("SELECT contributed_by, suggestion_id FROM fh.story WHERE slug = 'the-bees-of-leeds'"))[0];
    expect(row.suggestion_id).toBe(id);
    expect(row.contributed_by).toBe(sent.body.suggestion.by.sub);
    const logged = await t.db.query<{ action: string; suggestion_id: string }>("SELECT action, suggestion_id FROM fh.change_log WHERE table_name = 'story' AND row_id = 'the-bees-of-leeds'");
    expect(logged).toEqual([{ action: 'create', suggestion_id: id }]);
    expect((await lee.get('/api/people/ada')).body.stories.map((x: { slug: string }) => x.slug)).toEqual(['the-bees-of-leeds']);

    // a second draft with the same title does not land on the first; a draft that names a chapter replaces its text
    const twin = await lee.post('/api/suggestions', { kind: 'story', summary: 'Again', sources: goodSources, story: { title: draft.title, body: [{ type: 'text', text: 'Another telling.' }] } });
    expect(twin.status, JSON.stringify(twin.body)).toBe(200);
    expect((await admin.post(`/api/admin/suggestions/${twin.body.suggestion.id}/decision`, { decision: 'approve' })).body.suggestion.proposed.story.slug).toBe('the-bees-of-leeds-2');
    const base = (await lee.get('/api/stories/the-alders')).body.version;
    const edit = await lee.post('/api/suggestions', { kind: 'story', summary: 'A better opening', sources: goodSources, base, story: { slug: 'the-alders', title: 'The Alders', body: [{ type: 'text', text: 'Once there were bees, and [[ada|Ada]] counted them.' }] } });
    // the administrator may publish an edited version instead
    const edited = await admin.post(`/api/admin/suggestions/${edit.body.suggestion.id}/decision`, { decision: 'approve', story: { slug: 'the-alders', title: 'The Alders', body: [{ type: 'text', text: 'Once there were bees, and [[ada|Ada]] counted them all.' }] } });
    expect(edited.status).toBe(200);
    const alders = (await lee.get('/api/stories/the-alders')).body;
    expect(alders).toMatchObject({ order: 1, branch: 'alder', dek: 'Bees and ledgers', hero: 'm-gus', people: ['gus'], mentioned: ['ada'] });
    expect(alders.markdown).toBe('Once there were bees, and [Ada](person:ada) counted them all.');
    // a rejected draft publishes nothing
    const no = await lee.post('/api/suggestions', { kind: 'story', summary: 'Not this one', sources: goodSources, story: { title: 'Never', body: [{ type: 'text', text: 'x' }] } });
    await admin.post(`/api/admin/suggestions/${no.body.suggestion.id}/decision`, { decision: 'reject' });
    expect((await lee.get('/api/stories/never')).status).toBe(404);
    expect((await lee.get('/api/stories')).body).toHaveLength(3);
  });

  it('a draft for a story that is there says which version it was written against, and one from before that rule is not published unseen', async () => {
    const { t, admin, lee } = await world();
    const story = { slug: 'the-alders', title: 'The Alders', markdown: 'My telling of it.' };
    const send = (extra: Record<string, unknown> = {}) => lee.post('/api/suggestions', { kind: 'story', summary: 'A better one', sources: goodSources, story, ...extra });
    const text = async () => (await lee.get('/api/stories/the-alders')).body.markdown as string;
    const was = await text();
    expect((await send()).body).toMatchObject({ error: 'changed_since', message: expect.stringContaining('Read it again') });
    expect((await send({ base: 'an-older-one' })).body.error).toBe('changed_since');
    // as a new story it gets an address of its own; so does one whose address nobody has yet but somebody has by then
    const decide = (id: string, more: Record<string, unknown> = {}) => admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve', ...more });
    const fresh = (await lee.post('/api/suggestions', { kind: 'story', summary: 'Of the mill', sources: goodSources, story: { ...story, slug: 'the-mill' } })).body.suggestion.id;
    expect((await admin.post('/api/stories', { title: 'The mill', markdown: 'What the administrator wrote.' })).body.story.slug).toBe('the-mill');
    expect((await decide(fresh)).body.suggestion.proposed.story.slug).not.toBe('the-mill');
    expect((await lee.get('/api/stories/the-mill')).body.markdown).toBe('What the administrator wrote.');
    // one that waits from before: read against the story as it is, and published over it only by who has looked
    const old = (await send({ newStory: true })).body.suggestion.id as string;
    await t.db.execute("UPDATE fh.suggestion SET proposed = $2 WHERE id = $1", [old, { story }]);
    expect((await admin.get(`/api/admin/suggestions/${old}/story-diff`)).body).toMatchObject({ slug: 'the-alders', replaces: true, baseVersion: null, stale: true });
    expect(await decide(old)).toMatchObject({ status: 409, body: { error: 'changed_since' } });
    expect(await text()).toBe(was);
    expect((await decide(old, { acceptCurrent: true })).status).toBe(200);
    expect(await text()).toBe('My telling of it.');
  });

  it('refuses a draft that is not well formed, and anything without a source', async () => {
    const { lee } = await world();
    const send = (story: unknown, extra: Record<string, unknown> = {}) => lee.post('/api/suggestions', { kind: 'story', summary: 'A chapter', sources: goodSources, story, ...extra });
    const text = { type: 'text', text: 'Fine.' };
    const refused: [string, unknown][] = [
      ['no body', { title: 'T t t' }],
      ['unknown block', { title: 'T t t', body: [text, { type: 'video', url: 'x' }] }],
      ['script', { title: 'T t t', body: [{ type: 'text', text: '<script>alert(1)</script>' }] }],
      ['attribute', { title: 'T t t', body: [{ type: 'text', text: '<b onclick="x">y</b>' }] }],
      ['unknown person card', { title: 'T t t', body: [text, { type: 'person', id: 'nobody' }] }],
      ['unknown person link', { title: 'T t t', body: [{ type: 'text', text: '[[nobody|Somebody]]' }] }],
      ['unknown picture', { title: 'T t t', body: [text, { type: 'figure', media: 'm-none' }] }],
      ['unknown place', { title: 'T t t', body: [text, { type: 'place', visit: 'v9' }] }],
      ['unknown source', { title: 'T t t', body: [{ type: 'text', text: 'x', src: [99] }] }],
      ['quote without source', { title: 'T t t', body: [text, { type: 'quote', text: 'Words' }] }],
      ['empty timeline', { title: 'T t t', body: [text, { type: 'timeline', items: [] }] }],
      ['long map', { title: 'T t t', body: [text, { type: 'map', places: Array.from({ length: 13 }, () => ({ name: 'Leeds' })) }] }],
      ['only pictures', { title: 'T t t', body: [{ type: 'figure', media: 'm-gus' }] }],
      ['bad slug', { title: 'T t t', slug: 'Not A Slug', body: [text] }],
      ['bad hero', { title: 'T t t', hero: 'm-none', body: [text] }],
    ];
    for (const [what, story] of refused) {
      const r = await send(story);
      expect([r.status, r.body.error], what).toEqual([400, 'invalid_story']);
    }
    expect((await lee.post('/api/suggestions', { kind: 'story', summary: 'A chapter', sources: [], story: { title: 'T t t', body: [text] } })).status).toBe(400);
    expect((await lee.post('/api/suggestions', { kind: 'other', summary: 'A chapter', sources: goodSources, story: { title: 'T t t', body: [text] } })).body.error).toBe('invalid_suggestion');
    // nothing was stored
    expect((await lee.get('/api/suggestions')).body.suggestions).toEqual([]);
    // the pure check says where the trouble is
    const ctx = { hasPerson: () => true, hasMedia: () => true, hasVisit: () => true, hasSource: () => true };
    expect(() => validateStoryDraft({ title: 'T t t', body: [text, { type: 'heading', text: '' }] }, ctx)).toThrow(/block 2/);
    expect(validateStoryDraft({ title: '  A title ', body: [{ type: 'text', text: ' x ' }] }, ctx)).toEqual({ title: 'A title', markdown: 'x' });
  });
});

describe('picture tags by selection', () => {
  const region = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };

  it('shows a picture with the people tagged in it', async () => {
    const { lee } = await world();
    const r = await lee.get('/api/media/m-gus');
    expect(r.status).toBe(200);
    expect(r.body.media).toMatchObject({ id: 'm-gus', caption: 'Gus with his hives', people: ['gus'] });
    expect(r.body.tags).toEqual([{ person: { id: 'gus', name: 'Gus Alder', years: '1950 – 2015', sex: 'M', photo: r.body.tags[0].person.photo }, region: null, label: null, order: null }]);
    expect(r.body.pending).toEqual([]);
    expect((await lee.get('/api/media/m-none')).status).toBe(404);
    expect((await lee.get('/api/media/m-odd')).status).toBe(404);
  });

  it('applies an administrator\'s tag at once: add, move, remove', async () => {
    const { t, admin, lee } = await world();
    const added = await admin.post('/api/media/m-gus/tags', { personId: 'ned', region, label: 'N. Alder', order: 1 });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.applied).toBe(true);
    expect(added.body.tags.map((x: { person: { id: string }; order: number | null }) => [x.person.id, x.order])).toEqual([['ned', 1], ['gus', null]]);
    expect(added.body.tags[0]).toMatchObject({ person: { id: 'ned', name: 'Ned Alder', years: '1920 – 1990' }, region, label: 'N. Alder', order: 1 });
    expect(added.body.media.people).toEqual(['gus', 'ned']);
    // the picture is now one of Ned's, with where he is in it
    const ned = (await lee.get('/api/people/ned')).body;
    expect(ned.media.map((m: { id: string }) => m.id)).toEqual(['m-gus']);
    expect(ned.media[0].tag).toEqual({ region, label: 'N. Alder' });
    expect((await lee.get('/api/people/gus')).body.media[0].tag).toBeUndefined();

    const moved = await admin.patch('/api/media/m-gus/tags/gus', { region: { x: 0.5, y: 0.2, w: 0.25, h: 0.5 }, order: 2 });
    expect(moved.status).toBe(200);
    expect(moved.body.tags[1]).toMatchObject({ person: { id: 'gus' }, region: { x: 0.5, y: 0.2, w: 0.25, h: 0.5 }, order: 2, label: null });
    expect((await admin.patch('/api/media/m-gus/tags/ned', { label: null, region: null })).body.tags[0]).toMatchObject({ region: null, label: null, order: 1 });
    expect((await admin.patch('/api/media/m-gus/tags/ned', { label: null })).body.error).toBe('nothing_to_change');
    expect((await admin.patch('/api/media/m-gus/tags/ada', { order: 3 })).status).toBe(404);

    const removed = await admin.del('/api/media/m-gus/tags/ned');
    expect(removed.status).toBe(200);
    expect(removed.body.tags.map((x: { person: { id: string } }) => x.person.id)).toEqual(['gus']);
    expect((await lee.get('/api/people/ned')).body.media).toEqual([]);
    // removing the tag of the person whose portrait is cut from the picture keeps the portrait
    const last = await admin.del('/api/media/m-gus/tags/gus');
    expect(last.body.tags).toEqual([]);
    expect(last.body.media).toMatchObject({ people: [], avatarFor: 'gus' });
    expect((await lee.get('/api/people/gus')).body.person.photo).toMatch(/^\/api\/media\/file\//);
    expect((await admin.del('/api/media/m-gus/tags/gus')).status).toBe(404);
    // every change is in the change log, with who made it
    const log = await t.db.query<{ action: string; row_id: string }>("SELECT action, row_id FROM fh.change_log WHERE table_name = 'media_person' ORDER BY id");
    expect(log.map((l) => [l.action, l.row_id])).toEqual([['create', 'm-gus~ned'], ['update', 'm-gus~gus'], ['update', 'm-gus~ned'], ['delete', 'm-gus~ned'], ['delete', 'm-gus~gus']]);
  });

  it('keeps a member\'s tag as a suggestion until an administrator approves it', async () => {
    const { admin, lee, bea } = await world();
    const asked = await bea.post('/api/media/m-gus/tags', { personId: 'ned', region, label: 'N. Alder', order: 1 });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    expect(asked.body.applied).toBe(false);
    expect(asked.body.tags.map((x: { person: { id: string } }) => x.person.id)).toEqual(['gus']);
    expect(asked.body.pending).toEqual([{ id: asked.body.suggestionId, op: 'add', person: { id: 'ned', name: 'Ned Alder', years: '1920 – 1990', sex: 'M' }, replaces: null, newPerson: null, region, label: 'N. Alder', order: 1, mine: true, created: asked.body.pending[0].created }]);
    // her own to see, not another member's; an administrator sees it in the picture and in the queue
    expect((await lee.get('/api/media/m-gus')).body.pending).toEqual([]);
    expect((await admin.get('/api/media/m-gus')).body.pending).toMatchObject([{ op: 'add', mine: false, person: { id: 'ned' } }]);
    expect((await bea.post('/api/media/m-gus/tags', { personId: 'ned', region })).body.error).toBe('already_pending');
    const queue = (await admin.get('/api/admin/suggestions')).body.suggestions;
    expect(queue).toMatchObject([{ id: asked.body.suggestionId, kind: 'tag', personId: 'ned', summary: 'Tag Ned Alder in a picture', sources: [], proposed: { tag: { op: 'add', mediaId: 'm-gus', personId: 'ned', region, label: 'N. Alder', order: 1 } } }]);
    expect((await bea.get('/api/suggestions')).body.suggestions).toMatchObject([{ kind: 'tag', status: 'pending' }]);

    const ok = await admin.post(`/api/admin/suggestions/${asked.body.suggestionId}/decision`, { decision: 'approve' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const after = (await lee.get('/api/media/m-gus')).body;
    expect(after.tags.map((x: { person: { id: string }; label: string | null }) => [x.person.id, x.label])).toEqual([['ned', 'N. Alder'], ['gus', null]]);
    expect(after.pending).toEqual([]);

    // a move and a removal by a member wait too; a rejected one changes nothing
    const move = await bea.patch('/api/media/m-gus/tags/ned', { order: 2 });
    expect(move.status).toBe(202);
    expect(move.body.pending).toMatchObject([{ op: 'move', order: 2 }]);
    await admin.post(`/api/admin/suggestions/${move.body.suggestionId}/decision`, { decision: 'reject', note: 'The order was right before.' });
    expect((await lee.get('/api/media/m-gus')).body.tags[0]).toMatchObject({ person: { id: 'ned' }, order: 1 });
    const remove = await lee.del('/api/media/m-gus/tags/ned');
    expect(remove.status).toBe(202);
    // the tag is taken away by an administrator in the meantime: the approval says so and changes nothing
    await admin.del('/api/media/m-gus/tags/ned');
    const late = await admin.post(`/api/admin/suggestions/${remove.body.suggestionId}/decision`, { decision: 'approve' });
    expect([late.status, late.body.error]).toEqual([409, 'conflict']);
    expect((await admin.get('/api/admin/suggestions')).body.suggestions.map((s: { id: string }) => s.id)).toEqual([remove.body.suggestionId]);
    // a tag cannot be sent as an ordinary suggestion
    expect((await bea.post('/api/suggestions', { kind: 'tag', personId: 'ned', summary: 'Tag someone', sources: goodSources })).status).toBe(400);
  });

  it('refuses a region that is not inside the picture, and people or pictures that are not in the record', async () => {
    const { admin, bea } = await world();
    const bad: unknown[] = [
      { personId: 'ned', region: { x: 0.8, y: 0, w: 0.3, h: 0.5 } },
      { personId: 'ned', region: { x: -0.1, y: 0, w: 0.3, h: 0.5 } },
      { personId: 'ned', region: { x: 0, y: 0, w: 0, h: 0.5 } },
      { personId: 'ned', region: { x: 0, y: 0, w: 0.5 } },
      { personId: 'ned', region: 'left' },
      { personId: 'ned', label: '<b>x</b>' },
      { personId: 'ned', order: 0 },
      { personId: 'ned', order: 1.5 },
      { region },
    ];
    for (const body of bad) {
      const r = await bea.post('/api/media/m-gus/tags', body);
      expect([r.status, r.body.error], JSON.stringify(body)).toEqual([400, 'invalid_tag']);
    }
    expect((await bea.patch('/api/media/m-gus/tags/gus', {})).body.error).toBe('invalid_tag');
    expect((await bea.post('/api/media/m-gus/tags', { personId: 'nobody' })).status).toBe(404);
    expect((await bea.post('/api/media/m-none/tags', { personId: 'ned' })).status).toBe(404);
    expect((await admin.post('/api/media/m-none/tags', { personId: 'ned' })).status).toBe(404);
    expect((await bea.del('/api/media/m-gus/tags/ned')).status).toBe(404);
    expect((await bea.get('/api/suggestions')).body.suggestions).toEqual([]);
  });

  it('leaves a tag made on the site alone when the research is imported again', async () => {
    const { t, admin, lee } = await world();
    await admin.post('/api/media/m-gus/tags', { personId: 'ned', region, order: 1 });
    await admin.patch('/api/media/m-gus/tags/gus', { region: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 } });
    const raw = fixtureRaw();
    raw.media = raw.media.map((m) => (m.id === 'm-gus' ? { ...m, caption: 'Gus with his hives, 1980' } : m));
    await reimport(t, raw);
    const after = (await lee.get('/api/media/m-gus')).body;
    expect(after.media.caption).toBe('Gus with his hives, 1980');
    expect(after.tags).toMatchObject([{ person: { id: 'ned' }, region, order: 1 }, { person: { id: 'gus' }, region: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 } }]);
  });
});

describe('who may ask', () => {
  it('needs a session for every route here', async () => {
    const t = makeApp({ extras: true });
    const anon = new Client(t.app);
    for (const path of ['/api/tree/relative?from=kit', '/api/me/start', '/api/me/family', '/api/times?year=1900', '/api/times/eras', '/api/places/alive', '/api/media/m-gus']) {
      expect((await anon.get(path)).status, path).toBe(401);
    }
    expect((await anon.put('/api/me/start', { personId: 'kit' })).status).toBeGreaterThanOrEqual(401);
    expect((await anon.post('/api/media/m-gus/tags', { personId: 'ned' })).status).toBeGreaterThanOrEqual(401);
  });
});
