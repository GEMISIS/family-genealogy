/**
 * What the forms and lists ask of the record a little at a time: who is already there by a name, which places it
 * uses, the journeys in pages, and the chapters' covers and people. Each must say what the pages work out today
 * from the whole record. Every person here is invented.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ancestorsOf } from '../../../web/src/ancestry.ts';
import { sameName } from '../../../web/src/person-match.ts';
import { countryNameOf, parsePlace, usStateName } from '../../../web/src/place-text.ts';
import type { PlaceParts } from '../../../web/src/place-text.ts';
import { namesakesOf } from '../src/core/lookup';
import { buildSnapshot, otherNames } from '../src/core/snapshot';
import type { LightPerson, Media, Person, RawData } from '../src/core/types';
import { VIEW_SHAPE } from '../src/core/viewer';
import { readWorkspace } from '../src/db/importer';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, fixtureRaw, fixtureVisit, inviteFor, makeApp, secondFactor, signInAdmin, signUpRelative } from './fixtures';
import { inventedTree, seeded } from './invented';

const idsOf = (list: { id: string }[]) => list.map((x) => x.id);

/** Journeys as the research file holds them, enough of them for pages: the family's and others'. */
function journeysFile(): { sources: Record<string, unknown>[]; journeys: Record<string, unknown>[] } {
  const go = (id: string, depart: string, people: string[], more: Record<string, unknown> = {}) => ({ id, title: `Journey ${id}`, kind: 'relocation', from: 'Leeds, England', to: 'York, England', ...(depart ? { depart } : {}), means: 'rail', grade: 'probable', people: people.map((p) => ({ id: p })), ...more });
  return {
    sources: [],
    journeys: [
      go('crossing', '1885', ['abe', 'val'], { title: 'The Alders cross the sea', from: { place: 'Liverpool, England', cc: 'GB', rg: 'ENG' }, to: { place: 'Washington', cc: 'US', rg: 'DC' }, stops: [{ place: 'Cork, Ireland' }], vessel: 'SS Marlow' }),
      go('rex-away', '1970', ['rex'], { to: { place: 'Zürich, Switzerland', cc: 'CH' } }),
      go('nil-walks', '1888', ['nil'], { means: 'foot' }),
      go('ned-moves', '1946', ['ned']),
      go('cousins', '1983', ['lee', 'uma'], { vessel: 'unknown' }),
      go('hal-goes', '1950', ['hal']),
      go('ivy-marries', '1949', ['ivy']),
      go('nobody-named', '1990', []),
      go('eve-undated', '', ['eve']),
      go('otto-undated', '', ['otto', 'kit']),
    ],
  };
}

async function world(raw: Partial<RawData> = {}, personId = 'bea'): Promise<{ t: TestApp; admin: Client; c: Client }> {
  const t = makeApp({ raw: { ...fixtureRaw(), journeys: journeysFile(), ...raw } as RawData, extras: raw.visit !== undefined });
  await t.db.execute(
    "INSERT INTO fh.event (id, person_id, kind, year, place_id, place_text, origin, position) VALUES ('ned:h1', 'ned', 'residence', 1950, NULL, 'Millbrook, Ohio', 'self', 60), ('gus:h1', 'gus', 'residence', 1970, NULL, 'Spokane, Washington', 'self', 61), ('gus:h2', 'gus', 'residence', 1980, NULL, 'an old mill', 'self', 62), ('bea:h1', 'bea', 'residence', 1999, NULL, 'Halifax, Nova Scotia', 'self', 63)",
  );
  const admin = await signInAdmin(t);
  return { t, admin, c: await signUpRelative(t, await inviteFor(t, personId), 'rel@family.test') };
}
const index = async (c: Client) => (await c.get('/api/index')).body.people as LightPerson[];

// ---------------------------------------------------------------------------------------------
// namesakes
// ---------------------------------------------------------------------------------------------

/** Names to ask after: everyone's own, with accents, titles and nicknames, a first and last word only, and some nobody has. */
function namesToTry(people: readonly { name: string }[]): string[] {
  const rnd = seeded(31);
  const some = people.length > 200 ? Array.from({ length: 200 }, () => people[Math.floor(rnd() * people.length)] as { name: string }) : [...people];
  return [
    ...some.flatMap((p) => {
      const w = p.name.split(' ');
      return [p.name, p.name.toUpperCase(), `Dr. ${p.name}`, `${w[0]} “Red” ${w.at(-1)}`, `${w[0]} Quentin ${w.at(-1)}`, `${w[0]}  ${w.at(-1)}`];
    }),
    'Ines Elvet', 'Inès Elvet', 'Alder', 'Nobody Atall', '', '  ', 'Jr. Sr.',
  ];
}

describe('namesakes', () => {
  it('finds exactly what the pages’ own check finds over everyone', () => {
    const sample = readWorkspace(join(import.meta.dirname, '..', '..', '..', 'sample')).people;
    const invented = inventedTree(2000, 10, 17);
    // two names that differ by accents, a title and a middle name
    invented.push({ id: 'zoe-1', name: 'Zoë Linden', parents: [], spouses: [], src: [] }, { id: 'zoe-2', name: 'Rev. Zoe May Linden', parents: [], spouses: [], src: [] }, { id: 'zoe-3', name: 'Zoe Linden', parents: [], spouses: [], src: [] });
    let found = 0;
    for (const people of [fixtureRaw().people, sample, invented] as Person[][]) {
      const snap = buildSnapshot({ meta: {}, people, sources: [], media: [], stories: [] } as RawData, [], 'e');
      // everyone by all of their names, one after another: what the short way through `namesakesOf` must agree with
      const all = snap.index.people.map((p) => ({ id: p.id, name: p.name, aka: otherNames(snap, p) }));
      const excluded = new Set(idsOf(people.filter((_, i) => i % 7 === 0)));
      for (const name of [...namesToTry(people), ...people.flatMap((p) => p.aka ?? []), 'Zoe Linden']) {
        for (const [limit, exclude] of [[4, new Set<string>()], [8, excluded], [20, new Set<string>()]] as const) {
          const want = sameName(name, all.filter((p) => !exclude.has(p.id)), limit);
          const got = namesakesOf(snap, name, limit, exclude, null);
          expect(idsOf(got.people), name).toEqual(want.map((h) => h.person.id));
          expect(got.whole, name).toEqual(want.filter((h) => h.whole).map((h) => h.person.id));
          expect(got.also, name).toEqual(Object.fromEntries(want.flatMap((h) => (h.also ? [[h.person.id, h.also]] : []))));
          found += want.length;
        }
      }
    }
    expect(found).toBeGreaterThan(5000);
  });

  it('answers over the route, with the parents each line names', async () => {
    const { c } = await world();
    const r = (await c.get('/api/namesakes?name=bea%20ALDER')).body;
    expect(r).toMatchObject({ as: 'bea', rev: expect.any(Number), whole: ['bea'], people: [{ id: 'bea', name: 'Bea Alder' }] });
    expect(idsOf(r.cast)).toEqual(['gus', 'ivy']);
    expect((await c.get('/api/namesakes?name=Bea%20Alder&exclude=bea,kit')).body).toMatchObject({ people: [], whole: [], cast: [] });
    expect((await c.get('/api/namesakes?name=Bea')).body.people).toEqual([]);
    const all = await index(c);
    expect(idsOf((await c.get('/api/namesakes?name=Gus%20Alder&limit=8')).body.people)).toEqual(sameName('Gus Alder', all, 8).map((h) => h.person.id));
    for (const bad of ['', `name=${'x'.repeat(201)}`, `name=a%20b&exclude=${Array.from({ length: 101 }, (_, i) => `x${i}`)}`]) expect((await c.get(`/api/namesakes?${bad}`)).status, bad).toBe(400);
    const many = makeApp({ raw: { ...fixtureRaw(), people: [...fixtureRaw().people, ...Array.from({ length: 30 }, (_, i): Person => ({ id: `twin-${i}`, name: 'Tess Rowan', parents: [], spouses: [], src: [] }))] } });
    const one = await signInAdmin(many);
    expect((await one.get('/api/namesakes?name=Tess%20Rowan')).body.people).toHaveLength(5);
    expect((await one.get('/api/namesakes?name=Tess%20Rowan&limit=999')).body.people).toHaveLength(20);
  });

  it('finds someone by a married name and by a spelling, says which, and puts those of the very name first', async () => {
    const people = fixtureRaw().people as Person[];
    const known = (id: string, aka: string[]) => Object.assign(people.find((p) => p.id === id) as Person, { aka });
    known('abe', ['Bea “Bee” Alder', 'Abel']);
    known('ivy', ['Ivy Linden', 'Ivy Rowan Sedge']);
    const { admin, c } = await world({ people } as Partial<RawData>);
    const added = await admin.post('/api/people/val/profile/changes', { op: { op: 'name-add', name: { kind: 'married', full: 'Val Thorne' } }, sources: [{ kind: 'self' }] });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const ask = async (name: string, more = '') => (await c.get(`/api/namesakes?name=${encodeURIComponent(name)}${more}`)).body;
    // (abe comes before bea in the record)
    expect(await ask('Bea Alder')).toMatchObject({ people: [{ id: 'bea' }, { id: 'abe' }], whole: ['bea', 'abe'], also: { abe: 'Bea “Bee” Alder' } });
    expect(await ask('ivy LINDEN')).toMatchObject({ people: [{ id: 'ivy' }], whole: ['ivy'], also: { ivy: 'Ivy Linden' } });
    expect(await ask('Ivy Sedge')).toMatchObject({ people: [{ id: 'ivy' }], whole: [], also: { ivy: 'Ivy Rowan Sedge' } });
    // a name recorded beside the record's own
    expect(await ask('Val Thorne')).toMatchObject({ people: [{ id: 'val' }], whole: ['val'], also: { val: 'Val Thorne' } });
    expect(await ask('Val Thorne', '&exclude=val')).toMatchObject({ people: [], whole: [], also: {} });

    // the check behind `409 namesake_exists` counts the same names, and says which it was
    for (const [name, id, own] of [['Val Thorne', 'val', people.find((p) => p.id === 'val')!.name], ['IVY LINDEN', 'ivy', people.find((p) => p.id === 'ivy')!.name]] as const) {
      const refused = await admin.post('/api/people', { name });
      expect([refused.status, refused.body.error]).toEqual([409, 'namesake_exists']);
      expect(refused.body.candidates[0]).toMatchObject({ personId: id, name: own, also: name === 'Val Thorne' ? 'Val Thorne' : 'Ivy Linden' });
      expect(refused.body.message).toContain(`There is already a ${own}, also known as `);
    }
    const both = await admin.post('/api/people', { name: 'Bea Alder' });
    // (abe is only likely: the whole-name check does not see past the nickname inside that other name)
    expect(both.body.candidates.map((x: { personId: string; also?: string }) => [x.personId, x.also])).toEqual([['bea', undefined], ['abe', undefined]]);
    expect(both.body.message).toContain('There is already a Bea Alder in the record.');
    expect((await admin.post('/api/people', { name: 'Val Thorne', allowDuplicate: true })).status).toBe(200);
  });

  it('finds someone by the name they were born with, though only the parts of their name say it', async () => {
    const { admin, c } = await world();
    const ask = async (name: string) => (await c.get(`/api/namesakes?name=${encodeURIComponent(name)}`)).body;
    expect((await ask('Ivy Sedge')).people).toEqual([]);
    const own = (await c.get('/api/people/ivy')).body.person.name as string;
    const born = await admin.post('/api/people/ivy/profile/changes', { op: { op: 'fields', fields: { birthSurname: 'Sedge' }, was: { birthSurname: null } }, sources: [{ kind: 'self' }] });
    expect(born.status, JSON.stringify(born.body)).toBe(200);
    expect(await ask('ivy SEDGE')).toMatchObject({ people: [{ id: 'ivy', name: own }], whole: ['ivy'], also: { ivy: 'Ivy Sedge' } });
    // their own name is said as it always was
    expect((await ask(own)).also).toEqual({});
    // the check behind a new person, and the words of its refusal
    const refused = await admin.post('/api/people', { name: 'Ivy Sedge' });
    expect([refused.status, refused.body.error]).toEqual([409, 'namesake_exists']);
    expect(refused.body.candidates[0]).toMatchObject({ personId: 'ivy', name: own, also: 'Ivy Sedge' });
    expect(refused.body.message).toContain(`There is already a ${own}, also known as Ivy Sedge, in the record.`);
  });

  it('never names someone hidden', async () => {
    const { admin, c } = await world();
    expect((await admin.post('/api/admin/hide', { kind: 'person', id: 'gus', reason: 'Asked by the family' })).status).toBe(200);
    for (const who of [c, admin]) {
      expect((await who.get('/api/namesakes?name=Gus%20Alder')).body).toMatchObject({ people: [], whole: [] });
      expect(idsOf((await who.get('/api/namesakes?name=Bea%20Alder')).body.cast)).toEqual(['ivy']);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// places
// ---------------------------------------------------------------------------------------------

/** What web/src/placefield.ts `loadPlaces` and `recordCountries` work out in the browser today, from the index, the homes and the journeys. */
function browserPlaces(people: LightPerson[], homes: Record<string, { year: number; place: string; cc: string; rg: string }[]>, journeys: { from: JourneyPlace | null; to: JourneyPlace | null; via: JourneyPlace[] }[]) {
  const seen: Record<string, { name: string; p: PlaceParts }> = {}, count: Record<string, number> = {};
  people.forEach((p) => { if (p.bc) count[p.bc] = (count[p.bc] || 0) + 1; });
  const add = (name: string, cc: string, rg: string): void => {
    if (!name || seen[name]) return;
    if (cc) count[cc] = (count[cc] || 0) + 1;
    const p = parsePlace(name, cc ? { cc, rg } : null);
    if (!p.older && p.town) seen[name] = { name, p };
  };
  people.forEach((x) => { if (x.bp) add(x.bp, x.bc || '', x.br || ''); });
  Object.keys(homes).forEach((id) => { homes[id].forEach((h) => { add(h.place, h.cc, h.rg); }); });
  // journeys-api.ts reads a place's name so
  const said = (p: JourneyPlace): string => {
    const name = p.name.trim().split(',').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).join(', ');
    return name === 'Washington' && p.cc === 'US' && p.rg === 'DC' ? usStateName(p.rg) : name;
  };
  const ends = (x: JourneyPlace | null): void => { if (x) add(said(x), x.cc, x.cc ? x.rg : ''); };
  journeys.forEach((j) => { ends(j.from); ends(j.to); j.via.forEach(ends); });
  const countries = Object.keys(count).filter((cc) => countryNameOf(cc)).sort((a, b) => count[b] - count[a] || countryNameOf(a).localeCompare(countryNameOf(b)));
  return { known: Object.values(seen), countries: countries.map((cc) => [cc, count[cc]]) };
}
type JourneyPlace = { name: string; cc: string; rg: string };

describe('GET /api/places/known', () => {
  it('has the countries and the places the place field works out in the browser', async () => {
    const { c } = await world();
    const homes = (await c.get('/api/places/homes')).body.homes;
    expect(Object.keys(homes).length).toBeGreaterThanOrEqual(3);
    const want = browserPlaces(await index(c), homes, (await c.get('/api/journeys')).body.journeys);
    const r = (await c.get('/api/places/known?limit=300')).body;
    expect(r.countries).toEqual(want.countries);
    expect(r.places.map((p: { name: string }) => p.name).sort()).toEqual(want.known.map((k) => k.name).sort());
    for (const p of r.places as JourneyPlace[]) {
      const known = want.known.find((k) => k.name === p.name)!;
      expect([p.cc, p.rg], p.name).toEqual([known.p.cc, known.p.rg]);
      // what the field reads back from the answer is what it read from the record
      expect(parsePlace(p.name, p.cc ? { cc: p.cc, rg: p.rg } : null), p.name).toEqual(known.p);
    }
    // the towns of one country and region, in the order the field lists them
    const towns = (list: { p: PlaceParts }[]) => list.map((x) => x.p.town).sort((a, b) => a.localeCompare(b));
    const england = (await c.get('/api/places/known?cc=GB&rg=ENG')).body.places as JourneyPlace[];
    expect(england.map((p) => parsePlace(p.name, p).town)).toEqual(towns(want.known.filter((k) => k.p.cc === 'GB' && k.p.rg === 'ENG')));
  });

  it('is narrowed by what is typed, the town typed first, and by country and region', async () => {
    const { c } = await world();
    const get = async (query: string) => (await c.get(`/api/places/known?${query}`)).body;
    const names = async (query: string) => ((await get(query)).places as JourneyPlace[]).map((p) => p.name);
    expect(await names('q=yor')).toEqual(['York, England']);
    expect(await names('q=YORK&cc=GB')).toEqual(['York, England']);
    expect(await names('q=zurich')).toEqual(['Zürich, Switzerland']);
    expect(await names('cc=US&rg=WA')).toEqual(['Spokane, Washington']);
    expect(await names('q=an%20old')).toEqual([]);
    expect(await names('cc=GB&rg=SCT')).toEqual([]);
    expect(await names('limit=2')).toHaveLength(2);
    expect((await get('q=yor&cc=CA')).countries).toEqual((await get('')).countries);
    expect((await get('')).places.length).toBeLessThanOrEqual(20);
    for (const bad of [`q=${'x'.repeat(101)}`, 'cc=gb', 'cc=GBR', 'rg=%3Cb%3E']) expect((await c.get(`/api/places/known?${bad}`)).status, bad).toBe(400);
  });

  it('leaves out what only someone hidden had', async () => {
    const { admin, c } = await world({}, 'kit');
    await admin.post('/api/admin/hide', { kind: 'person', id: 'bea', reason: 'Asked by the family' });
    await admin.post('/api/admin/hide', { kind: 'person', id: 'ned', reason: 'Asked by the family' });
    for (const who of [c, admin]) expect(JSON.stringify((await who.get('/api/places/known?limit=300')).body)).not.toMatch(/Halifax|Millbrook/);
  });
});

describe('POST /api/places/near', () => {
  const placedWorld = async () => {
    const w = await world();
    const put = (name: string, lat: number, lon: number) => w.t.db.execute("INSERT INTO fh.place (id, name, normalised_name, latitude, longitude) VALUES ($1, $2, $1, $3, $4)", [`pl-${name.toLowerCase()}`, name, lat, lon]);
    await put('Millbrook', 40, -80);
    await put('Tarrow', 40.1, -80);
    await put('Dunmere', 41, -80);
    await w.t.db.execute("UPDATE fh.event SET place_id = 'pl-millbrook' WHERE id = 'ned:h1'");
    await w.t.db.execute("UPDATE fh.event SET place_id = 'pl-tarrow' WHERE id = 'gus:h1'");
    await w.t.db.execute("UPDATE fh.event SET place_id = 'pl-dunmere' WHERE id = 'bea:h1'");
    await w.t.db.execute('UPDATE fh.tree_version SET version = version + 1 WHERE id = 1');
    w.t.app.deps.tree.invalidate();
    return w;
  };
  it('answers with the few places of homes and journeys nearest a position, nearest first, and none too far away', async () => {
    const { c } = await placedWorld();
    const near = async (q: Record<string, unknown>) => (await c.post('/api/places/near', q)).body.places as { name: string; lat: number; lon: number }[];
    expect(await near({ lat: 40.01, lon: -80 })).toEqual([{ name: 'Millbrook', lat: 40, lon: -80 }, { name: 'Tarrow', lat: 40.1, lon: -80 }]);
    expect((await near({ lat: 40.09, lon: -80, year: 1950 })).map((p) => p.name)).toEqual(['Tarrow', 'Millbrook']);
    expect(await near({ lat: 40.01, lon: -80, limit: 1 })).toHaveLength(1);
    expect(await near({ lat: -40, lon: 80 })).toEqual([]);
  });
  it('refuses what is no position or no year', async () => {
    const { c } = await world();
    const at = { lat: 0, lon: 0 };
    for (const bad of [{}, { lat: 40 }, { lat: 91, lon: 0 }, { lat: 0, lon: 181 }, { lat: '1', lon: 0 }, { ...at, year: 19 }, { ...at, year: 1850.5 }, { ...at, limit: 0 }, { ...at, limit: 11 }, { ...at, note: 'x'.repeat(1100) }]) expect([400, 413], JSON.stringify(bad)).toContain((await c.post('/api/places/near', bad)).status);
  });
  it('takes the position in the body alone, from the site alone, and nothing keeps a note of it', async () => {
    const { t, c } = await placedWorld();
    expect((await c.get('/api/places/near?lat=40.01&lon=-80')).status).toBe(405);
    expect((await c.post('/api/places/near', { lat: 40.01, lon: -80 }, { csrf: false })).status).toBe(403);
    t.log.length = 0;
    expect((await c.post('/api/places/near', { lat: 40.0123, lon: -80 })).status).toBe(200);
    await c.post('/api/places/near', { lat: 40.0123, lon: 'x' });
    expect(t.log.filter((l) => l.event === 'request').map((l) => l.fields)).toEqual([expect.objectContaining({ method: 'POST', route: '/api/places/near' }), expect.objectContaining({ status: 400 })]);
    expect(JSON.stringify(t.log)).not.toContain('40.01');
  });
});

// ---------------------------------------------------------------------------------------------
// journeys
// ---------------------------------------------------------------------------------------------

type Brief = { id: string; title: string; vessel: string; depart: { year: number | null }; arrive: { year: number | null }; from: JourneyPlace | null; to: JourneyPlace | null; via: JourneyPlace[]; people: string[] };

/** web/src/journey.ts `startFamily`, over the index the browser holds. */
function startFamily(people: LightPerson[], start: string, leads = false): Set<string> {
  const P = Object.fromEntries(people.map((p) => [p.id, p]));
  const KIDS: Record<string, string[]> = Object.fromEntries(people.map((p) => [p.id, []]));
  people.forEach((p) => p.parents.forEach((id) => KIDS[id]?.push(p.id)));
  const blood = new Set<string>([start]), queue = [start];
  ancestorsOf(start, leads, (id) => P[id]).forEach((a) => { if (!a.lead && !blood.has(a.id)) { blood.add(a.id); queue.push(a.id); } });
  for (let i = 0; i < queue.length; i++) (KIDS[queue[i]!] || []).forEach((k) => { if (!blood.has(k)) { blood.add(k); queue.push(k); } });
  const all = new Set(blood);
  people.forEach((p) => { (p.spouses || []).forEach((s) => { if (!s || !P[s.id]) return; if (blood.has(p.id)) all.add(s.id); if (blood.has(s.id)) all.add(p.id); }); });
  return all;
}
/** web/src/journey.ts `norm` and `haystack`, over a brief as journeys-api.ts reads it. */
const norm = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function haystack(j: Brief, P: Record<string, LightPerson>): string {
  const said = (p: JourneyPlace) => (p.name === 'Washington' && p.cc === 'US' && p.rg === 'DC' ? usStateName(p.rg) : p.name);
  return norm([j.title, j.vessel === 'unknown' ? '' : j.vessel, j.from ? said(j.from) : '', j.to ? said(j.to) : ''].concat(j.via.map(said), j.people.map((id) => P[id]?.name ?? '')).join(' | '));
}

describe('GET /api/journeys, a page at a time', () => {
  it('answers as before when none of the new parameters is given', async () => {
    const { c } = await world();
    const r = (await c.get('/api/journeys?kind=relocation')).body;
    expect(Object.keys(r)).toEqual(['total', 'journeys']);
    expect(r.total).toBe(10);
  });

  it('is the page’s list: the family’s or everyone’s, searched, in order, with the counts it says', async () => {
    const { c, admin } = await world();
    const all = (await c.get('/api/journeys')).body.journeys as Brief[];
    const people = await index(c);
    const P = Object.fromEntries(people.map((p) => [p.id, p]));
    for (const as of ['bea', 'kit', 'hal', 'nil', 'rex', 'lee']) {
      const fam = startFamily(people, as);
      const theirs = (j: Brief) => j.people.some((id) => fam.has(id));
      const inFamily = all.filter(theirs).length;
      for (const q of ['', 'alder', 'ALDER', 'washington state', 'washington, d.c.', 'marlow', 'cork', 'zurich', 'journey ned', 'unknown', 'nil stone', 'zzz']) {
        for (const family of [false, true]) {
          const everyone = !family || !inFamily;
          const want = all.filter((j) => (everyone || theirs(j)) && (!q || haystack(j, P).includes(norm(q.trim())) || (q === 'washington state' && haystack(j, P).includes('washington'))));
          const got: string[] = [];
          const query = `as=${as}&q=${encodeURIComponent(q)}${family ? '&family=1' : ''}`;
          for (let offset = 0; ; offset += 3) {
            const r = (await c.get(`/api/journeys?${query}&limit=3&offset=${offset}`)).body;
            expect(r, query).toMatchObject({ as, total: want.length, offset, all: all.length, inFamily, everyone });
            const decades = want.reduce<[number | null, number][]>((out, j) => {
              const y = j.depart.year ?? j.arrive.year, d = y === null ? null : Math.floor(y / 10) * 10;
              if (out.length && out.at(-1)![0] === d) out.at(-1)![1]++;
              else out.push([d, 1]);
              return out;
            }, []);
            expect(r.decades, query).toEqual(decades);
            expect(r.journeys).toEqual(want.slice(offset, offset + 3));
            expect(idsOf(r.cast).sort()).toEqual([...new Set(r.journeys.flatMap((j: Brief) => j.people))].sort());
            got.push(...idsOf(r.journeys));
            if (offset + 3 >= r.total) break;
          }
          expect(got, query).toEqual(idsOf(want));
        }
      }
    }
    // by hand: rex is in bea's family as a husband of ivy's, as the page counts him; hal and nil are not
    const own = (await c.get('/api/journeys?family=1')).body;
    expect(idsOf(own.journeys)).toEqual(['crossing', 'ned-moves', 'ivy-marries', 'rex-away', 'cousins', 'eve-undated', 'otto-undated']);
    expect(own).toMatchObject({ all: 10, inFamily: 7, everyone: false, decades: [[1880, 1], [1940, 2], [1970, 1], [1980, 1], [null, 2]] });
    // the other filters narrow what is counted
    expect((await c.get('/api/journeys?family=1&yearFrom=1940&yearTo=1949')).body).toMatchObject({ all: 2, inFamily: 2, total: 2 });
    expect((await c.get('/api/journeys?person=nil&family=1')).body).toMatchObject({ all: 1, inFamily: 0, everyone: true, total: 1 });
    // someone hidden is in nobody's cast and no search finds them
    await admin.post('/api/admin/hide', { kind: 'person', id: 'ned', reason: 'Asked by the family' });
    const after = (await admin.get('/api/journeys?limit=200')).body;
    expect(idsOf(after.cast)).not.toContain('ned');
    expect((await admin.get('/api/journeys?q=ned%20alder')).body.total).toBe(0);
  });

  it('refuses what it cannot read', async () => {
    const { c } = await world();
    expect((await c.get(`/api/journeys?q=${'x'.repeat(201)}`)).status).toBe(400);
    expect((await c.get('/api/journeys?as=nobody')).status).toBe(404);
    expect((await c.get('/api/journeys?limit=9999')).body.journeys).toHaveLength(10);
  });
});

// ---------------------------------------------------------------------------------------------
// stories
// ---------------------------------------------------------------------------------------------

describe('stories', () => {
  it('list each with its cover picture’s record, and one with the people its text links', async () => {
    const { c, admin } = await world();
    const media = (await c.get('/api/media')).body as Media[];
    const [row] = (await c.get('/api/stories')).body;
    expect(row.hero).toBe('m-gus');
    expect(row.heroMedia).toEqual(media.find((m) => m.id === 'm-gus'));
    const current = (await c.get('/api/stories/the-alders')).body;
    const put = await admin.put('/api/stories/the-alders', { version: current.version, markdown: 'Bees and [his father](person:ned), and [a stranger](person:nil).\n' });
    expect(put.status).toBe(200);
    const one = (await c.get('/api/stories/the-alders')).body;
    expect(one).toMatchObject({ as: 'bea', rev: expect.any(Number), people: ['gus'], mentioned: ['ned', 'nil'] });
    expect(idsOf(one.cast)).toEqual(['gus', 'ned', 'nil']);
    expect(one.cast[1]).toMatchObject({ rel: 'Grandfather', slug: 'ned-alder-1920' });
    expect((await c.get('/api/stories/the-alders?as=kit')).body.cast[1]).toMatchObject({ rel: 'Great-grandfather' });
    await admin.post('/api/admin/hide', { kind: 'person', id: 'ned', reason: 'Asked by the family' });
    expect(idsOf((await c.get('/api/stories/the-alders')).body.cast)).toEqual(['gus', 'nil']);
    expect((await c.get('/api/stories/nothing')).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------
// what one story shows: a few places to visit and journeys
// ---------------------------------------------------------------------------------------------

describe('places to visit and journeys by id', () => {
  const placeOf = (id: string, people: string[], relevance: string) => ({ id, title: `Place ${id}`, institution: '', town: 'Harwell', region: 'Ohio', country: 'United States', rg: 'US-OH', kind: 'marker', relevance, people: people.map((p) => ({ id: p, name: p })), what: '', catalogue: '', url: '', visit_note: '' });
  const visit = { built: '2026-01-01', updated: '2026-01-01', entries: [placeOf('p1', ['gus'], 'context'), placeOf('p2', ['gus', 'nil'], 'context'), placeOf('p3', ['nil'], 'names'), ...Array.from({ length: 9 }, (_, i) => placeOf(`q${i}`, ['ned'], 'unit'))], graves: [], regions: [] };
  it('answers with the places asked for, or the few that concern some people the most, and whom they concern', async () => {
    const { admin, c } = await world({ visit } as unknown as Partial<RawData>);
    const all = (await c.get('/api/visit')).body.entries as { id: string }[];
    const some = (await c.get('/api/visit?ids=p3,nothing,p1')).body;
    expect(some.entries).toEqual([all[2], all[0]]);
    expect([some.total, idsOf(some.cast).sort()]).toEqual([2, ['gus', 'nil']]);
    expect(idsOf((await c.get('/api/visit?people=gus,nil')).body.entries)).toEqual(['p2', 'p3', 'p1']);
    expect((await c.get('/api/visit?people=ned')).body).toMatchObject({ total: 6 });
    expect((await c.get('/api/visit?people=kit')).body).toMatchObject({ total: 0, entries: [], cast: [] });
    await admin.post('/api/admin/hide', { kind: 'person', id: 'nil', reason: 'Asked by the family' });
    expect(idsOf((await c.get('/api/visit?people=nil')).body.entries)).toEqual([]);
    expect(idsOf((await c.get('/api/visit?ids=p2')).body.cast)).toEqual(['gus']);
  });
  it('answers with the journeys asked for, and who travelled', async () => {
    const { c } = await world();
    const all = (await c.get('/api/journeys')).body.journeys as { id: string }[];
    const some = (await c.get('/api/journeys?ids=nil-walks,crossing,nothing')).body;
    expect(some.journeys).toEqual(all.filter((j) => ['nil-walks', 'crossing'].includes(j.id)));
    expect(idsOf(some.cast).sort()).toEqual(['abe', 'nil', 'val']);
  });
  it('refuses too many ids, none, and what is no id', async () => {
    const { c } = await world({ visit } as unknown as Partial<RawData>);
    const many = Array.from({ length: 201 }, (_, i) => `x${i}`).join(',');
    for (const url of ['/api/visit?ids=', '/api/visit?people=', `/api/visit?ids=${many}`, `/api/visit?people=${many}`, '/api/visit?ids=a%20b', '/api/journeys?ids=', `/api/journeys?ids=${many}`, '/api/journeys?ids=%3Cb%3E']) expect((await c.get(url)).status, url.slice(0, 40)).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------
// the places to visit and the journeys, a page at a time
// ---------------------------------------------------------------------------------------------

describe('places to visit a page at a time', () => {
  const placeOf = (id: string, rg: string, relevance: string, people: string[], more: Record<string, unknown> = {}) => ({ id, title: `Place ${id}`, institution: 'Hillside Society', town: 'Harwell', region: rg === 'DE' ? 'Bavaria' : 'Ohio', country: rg === 'DE' ? 'Germany' : 'United States', rg, kind: 'marker', relevance, people: people.map((p) => ({ id: p, name: p })), what: '', catalogue: '', url: '', visit_note: '', ...more });
  const regions = [{ id: 'US-OH', label: 'Ohio', country: 'United States', places: 0, graves: 0, near: 1 }, { id: 'US-PA', label: 'Pennsylvania', country: 'United States', places: 0, graves: 0 }, { id: 'DE', label: 'Germany', country: 'Germany', places: 0, graves: 0 }];
  const entries = [
    placeOf('a', 'DE', 'context', ['gus'], { title: 'The mill at Dunmère' }),
    placeOf('b', 'US-OH', 'context', ['ned']),
    placeOf('c', 'US-PA', 'unit', ['gus', 'abe']),
    placeOf('d', 'US-OH', 'names', ['abe']),
    placeOf('e', 'US-PA', 'context', ['val'], { near_home: 1 }),
    placeOf('f', 'XX', 'names', []),
    ...Array.from({ length: 8 }, (_, i) => placeOf(`g${i}`, 'US-PA', 'names', ['ned'])),
  ];
  const grounds = (n: number, each: number, rg: string) => Array.from({ length: n }, (_, i) => ({ place: `Ground ${rg} ${i}`, rg, people: Array.from({ length: each }, () => ({ id: 'ned', name: 'Ned Alder' })) }));
  const visitOf = (graves: unknown[]) => ({ visit: { built: '2026-01-01', updated: '2026-01-01', regions, entries, graves, unplaced: 2 } }) as unknown as Partial<RawData>;
  const PAGE_ORDER = ['d', 'b', 'e', 'c', 'g0', 'g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'a', 'f'];

  it('answers without the new words as it did', async () => {
    const { c } = await world(visitOf(grounds(2, 1, 'US-PA')));
    const whole = (await c.get('/api/visit')).body;
    expect(Object.keys(whole).sort()).toEqual(['entries', 'graves', 'regions', 'unplaced']);
    expect((await c.get('/api/visit?rev=1')).body).toEqual(whole);
  });

  it('pages in the order of the page, with what its headings and choices count, and whom each page concerns', async () => {
    const { c } = await world(visitOf(grounds(2, 3, 'US-PA')));
    const pages = [];
    for (let offset = 0; offset < 14; offset += 5) pages.push((await c.get(`/api/visit?order=page&limit=5&offset=${offset}`)).body);
    expect(pages.flatMap((p) => idsOf(p.entries))).toEqual(PAGE_ORDER);
    expect(pages[0]).toMatchObject({ total: 14, all: 14, counts: { names: 10, unit: 1, context: 3 }, unplaced: 2, buried: 6, rev: expect.any(Number), as: 'bea' });
    expect(pages[0].sections).toEqual([{ key: '~near', places: 3, grounds: 0, buried: 0 }, { key: 'US-PA', places: 9, grounds: 2, buried: 6 }, { key: 'DE', places: 1, grounds: 0, buried: 0 }, { key: '~else', places: 1, grounds: 0, buried: 0 }]);
    expect(idsOf(pages[0].cast).sort()).toEqual(['abe', 'gus', 'ned', 'val']);
    // few enough burial grounds come with the first page, and only with it
    expect(pages.map((p) => p.graves?.length)).toEqual([2, undefined, undefined]);
    const rel = (await c.get('/api/visit?order=page&rel=unit,context&limit=50')).body;
    expect(idsOf(rel.entries)).toEqual(['b', 'e', 'c', 'a']);
    expect(rel.counts).toEqual(pages[0].counts);
    expect([rel.total, rel.all, rel.sections.map((s: { key: string; grounds: number }) => [s.key, s.grounds])]).toEqual([4, 14, [['~near', 0], ['US-PA', 0], ['DE', 0]]]);
  });

  it('pages the burial grounds of a section, which do not come with the first answer when they name many', async () => {
    const { c } = await world(visitOf([...grounds(50, 9, 'US-PA'), ...grounds(1, 1, 'US-OH')]));
    const first = (await c.get('/api/visit?order=page')).body;
    expect([first.graves, first.buried]).toEqual([undefined, 451]);
    const one = (await c.get('/api/visit?graves=US-PA')).body;
    expect([one.total, one.graves.length, one.graves[0].place]).toEqual([50, 40, 'Ground US-PA 0']);
    expect((await c.get('/api/visit?graves=US-PA&offset=40')).body.graves.map((g: { place: string }) => g.place)).toEqual(Array.from({ length: 10 }, (_, i) => `Ground US-PA ${40 + i}`));
    expect((await c.get('/api/visit?graves=~near')).body.total).toBe(1);
    expect((await c.get('/api/visit?graves=DE')).body).toMatchObject({ total: 0, graves: [] });
  });

  it('searches by words, region and person, with these people’s places first', async () => {
    const { c } = await world(visitOf(grounds(1, 1, 'US-PA')));
    const found = async (query: string) => idsOf((await c.get(`/api/visit?${query}`)).body.entries);
    // every word, anywhere in the title, keeper, town, region or country; accents aside
    expect(await found('q=dunmere%20germany')).toEqual(['a']);
    expect(await found('q=hillside%20ohio&rg=US-OH')).toEqual(['b', 'd']);
    expect(await found('q=nothing')).toEqual([]);
    expect(await found('person=abe')).toEqual(['c', 'd']);
    expect((await c.get('/api/visit?first=abe,gus&limit=4')).body).toMatchObject({ total: 14, offset: 0 });
    expect(await found('first=abe,gus&limit=4')).toEqual(['c', 'a', 'd', 'b']);
    // a picker names nobody, and asks for nobody
    expect((await c.get('/api/visit?first=abe&cast=0')).body.cast).toEqual([]);
    expect((await c.get('/api/journeys?match=words&cast=0')).body).toMatchObject({ total: 10, cast: [] });
    expect(await found('limit=3&offset=12')).toEqual(['g6', 'g7']);
    const tag = (await c.get('/api/visit?limit=4')).headers.etag;
    expect(tag).toContain(`k${VIEW_SHAPE}-`);
    expect((await c.send('GET', '/api/visit?limit=4', undefined, { headers: { 'if-none-match': tag as string } })).status).toBe(304);
  });

  it('says which stories each place belongs to, by the story page’s rule', async () => {
    const { admin, c } = await world(visitOf([]));
    const current = (await c.get('/api/stories/the-alders')).body;
    const stories = async () => (await c.get('/api/visit?order=page&limit=50')).body.stories as Record<string, { slug: string }[]>;
    // no place card: the six that concern its people the most
    expect((await admin.put('/api/stories/the-alders', { version: current.version, markdown: 'With [Gus](person:gus) and [Abe](person:abe).\n', people: ['gus'] })).status).toBe(200);
    expect(Object.keys(await stories()).sort()).toEqual(['a', 'c', 'd']);
    const next = (await c.get('/api/stories/the-alders')).body;
    expect((await admin.put('/api/stories/the-alders', { version: next.version, markdown: 'With [Gus](person:gus).\n\n::place g3\n' })).status).toBe(200);
    expect(await stories()).toEqual({ g3: [{ slug: 'the-alders', title: next.title }] });
  });

  it('refuses what it cannot read', async () => {
    const { c } = await world(visitOf([]));
    for (const url of ['/api/visit?order=name', '/api/visit?rel=all', '/api/visit?limit=5&q=' + 'x'.repeat(201), '/api/visit?rg=%3Cb%3E', '/api/visit?first=a%20b', '/api/visit?graves=%3Cb%3E']) expect((await c.get(url)).status, url.slice(0, 40)).toBe(400);
    expect((await c.get('/api/visit?person=nobody')).status).toBe(404);
  });
});

describe('journeys as the story editor searches them', () => {
  it('finds every word in the words or the years, with these people’s journeys first', async () => {
    const { c } = await world();
    const found = async (query: string) => idsOf((await c.get(`/api/journeys?${query}`)).body.journeys);
    expect(await found('match=words&q=marlow%201885')).toEqual(['crossing']);
    expect(await found('match=words&q=york%20leeds%201946')).toEqual(['ned-moves']);
    // without match=words the whole text is looked for, as the list of journeys does
    expect(await found('q=marlow%201885')).toEqual([]);
    expect((await found('first=otto,kit,ivy&limit=2')).sort()).toEqual(['ivy-marries', 'otto-undated']);
    expect(await found('first=otto,kit,ivy&limit=2')).toEqual(['otto-undated', 'ivy-marries']);
    expect((await c.get('/api/journeys?match=all')).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------
// every new answer
// ---------------------------------------------------------------------------------------------

const NEW = ['/api/namesakes?name=Gus%20Alder', '/api/places/known?q=y', '/api/journeys?family=1', '/api/journeys?ids=nil-walks', '/api/visit?people=gus', '/api/visit?order=page', '/api/visit?limit=5&q=a', '/api/visit?graves=~near', '/api/journeys?match=words&q=a'];

describe('every new answer', () => {
  it('is closed to the signed-out and to an account whose identity is not settled', async () => {
    const t = makeApp();
    await signInAdmin(t);
    const code = await inviteFor(t, 'bea');
    const c = new Client(t.app);
    const email = 'cousin@family.test';
    await c.post('/api/auth/register', { email, password: PASSWORD, givenName: 'Cora', familyName: 'Alder', birthSurname: 'Fenn', inviteCode: code });
    await c.post('/api/auth/confirm', { email, code: t.auth.lastCode(email), password: PASSWORD });
    for (const url of NEW) expect((await c.get(url)).status, url).toBe(401);
    const near = () => c.post('/api/places/near', { lat: 40, lon: -80 });
    expect((await near()).status).toBe(401);
    await secondFactor(t, c, email, await c.post('/api/auth/login', { email, password: PASSWORD }));
    for (const url of [...NEW, '/api/stories', '/api/stories/the-alders']) {
      const r = await c.get(url);
      expect([r.status, r.body.error], url).toEqual([403, 'identity_required']);
    }
    expect((await near()).status).toBe(403);
  });

  it('answers 304 until the record, the question or the view changes', async () => {
    const { admin, c } = await world({ visit: fixtureVisit() });
    for (const url of NEW) {
      const first = await c.get(url);
      const etag = first.headers.etag;
      expect(etag, url).toMatch(new RegExp(`^"k${VIEW_SHAPE}-v`));
      expect(first.headers['cache-control']).toBe('private, no-cache');
      const again = await c.get(url, { headers: { 'if-none-match': etag } });
      expect([again.status, again.raw.body], url).toEqual([304, undefined]);
    }
    const tags = await Promise.all(NEW.map(async (u) => (await c.get(u)).headers.etag));
    await admin.post('/api/admin/hide', { kind: 'person', id: 'nil', reason: 'Asked by the family' });
    for (const [i, url] of NEW.entries()) expect((await c.get(url, { headers: { 'if-none-match': tags[i] as string } })).status, url).toBe(200);
    expect((await c.get(`${NEW[0]}&rev=x`)).status).toBe(400);
  });
});

describe('the people who cite a source', () => {
  it('come with the word of their address, and never someone hidden', async () => {
    const { admin, c } = await world();
    const cited = async () => ((await c.get('/api/sources?limit=200')).body.sources as { citedBy: { id: string; name: string; slug: string }[] }[]).flatMap((s) => s.citedBy);
    const before = await cited();
    expect(idsOf(before)).toContain('gus');
    const held = (await c.get(`/api/people?ids=${[...new Set(idsOf(before))].join(',')}`)).body.people as { id: string; slug: string }[];
    for (const p of before) expect(p.slug).toBe(held.find((x) => x.id === p.id)?.slug);
    const slug = before.find((p) => p.id === 'gus')?.slug;
    expect((await admin.post('/api/admin/hide', { kind: 'person', id: 'gus', reason: 'Asked by the family' })).status).toBe(200);
    expect((await cited()).some((p) => p.id === 'gus' || p.slug === slug)).toBe(false);
  });
});
