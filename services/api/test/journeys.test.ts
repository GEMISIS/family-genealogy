/**
 * Journeys: travelling from one place to another, with who travelled, the stops, and the
 * documents, pictures, places to visit and chapters that hang off it. Import from the research's
 * journeys file, the read routes, a person's life, the year view and the arcs, what an
 * administrator does through the change log, and proposals from members.
 */
import { describe, expect, it } from 'vitest';
import { streetAddress, validateJourney } from '../src/core/journeys';
import { JOURNEY_SOURCE_BASE } from '../src/db/importer';
import { parseHistorySeed, seedHistory } from '../src/db/seed';
import type { TestApp } from './fixtures';
import { fixtureActions, fixtureCopies, fixtureRaw, fixtureService, fixtureVisit, fixtureWalls, goodSources, inviteFor, makeApp, reimport, signInAdmin, signUpRelative } from './fixtures';

/** A crossing by a whole party on a named ship with a stop, a move within a country over two years, and a journey nobody has dated. */
function journeysFile(): { sources: Record<string, unknown>[]; journeys: Record<string, unknown>[] } {
  return {
    sources: [
      { key: 'K1', title: 'Passenger list of the SS Marlow, 1885', url: 'https://example.org/marlow-1885', kind: 'immigration', says: 'Abe Alder, 25, and party.', checked: 'opened' },
      // the same link as a built source: it is that source, whatever the file calls it
      { key: 'K2', title: 'The census, again', url: 'https://example.org/census' },
    ],
    journeys: [
      {
        id: 'alder-crossing',
        title: 'The Alders cross to Philadelphia',
        kind: 'emigration',
        from: { place: 'Liverpool, England', cc: 'GB', rg: 'ENG', lat: 53.41, lon: -2.98 },
        to: { place: 'Philadelphia, Pennsylvania', cc: 'US', rg: 'PA' },
        stops: [{ place: 'Cork, Ireland', date: '3 Mar 1885', note: 'Took on passengers.' }],
        depart: '1 Mar 1885',
        arrive: '20 Mar 1885',
        means: 'steamship',
        vessel: 'SS Marlow',
        route: 'Liverpool, Cork, Philadelphia',
        summary: 'Abe took his household across.',
        grade: 'confirmed',
        evidence: 'The passenger list names all of them.',
        event: 'great-flu',
        people: [{ id: 'abe', role: 'head of party', age: '25', note: 'Farmer.' }, { id: 'val', role: 'traveller', age: '22' }, { id: 'zed', role: 'crew', grade: 'lead' }, { id: 'gone', role: 'traveller' }],
        src: ['K1', 'K2', 'old:5', 'nope'],
        media: ['m-gus'],
        places_to_visit: ['v2'],
        stories: ['the-alders'],
      },
      { id: 'ned-to-york', title: 'Ned moves to York', kind: 'relocation', from: 'Leeds, England', to: 'York, England', depart: 'Nov 1946', arrive: 'Jan 1947', means: 'rail', grade: 'probable', people: [{ id: 'ned' }], src: [2] },
      { id: 'eve-undated', title: 'Eve comes north', kind: 'migration within a country', from: 'Bristol, England', to: 'Leeds, England', means: 'unknown', grade: 'lead', evidence: 'Only the two ends are known.', people: ['eve'] },
      { title: 'No id' },
      { id: 'street', title: 'To a street', from: '12 Mill Street, Leeds', to: 'York, England', people: ['ned'] },
    ],
  };
}

const fullRaw = () => ({ ...fixtureRaw(), service: fixtureService(), visit: fixtureVisit(), copies: fixtureCopies(), actions: fixtureActions(), walls: fixtureWalls(), journeys: journeysFile() });

async function world() {
  const t = makeApp({ raw: fullRaw(), extras: true, memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, lee };
}

const count = async (t: TestApp, what: string) => Number((await t.db.query<{ n: number }>(`SELECT count(*) AS n FROM fh.${what}`))[0].n);

describe('journeys from the research', () => {
  it('imports each journey with its travellers, stops, sources and links, and resolves places and source keys', async () => {
    const { t, lee } = await world();
    expect([await count(t, 'journey'), await count(t, 'journey_person'), await count(t, 'journey_stop'), await count(t, 'media_journey'), await count(t, 'journey_place_to_visit'), await count(t, 'story_journey')]).toEqual([3, 5, 1, 1, 1, 1]);
    // sources: a key of the file is the built source with the same link, else a new source numbered apart
    const added = await t.db.query<{ number: number; title: string; origin: string }>('SELECT number, title, origin FROM fh.source WHERE number > $1', [JOURNEY_SOURCE_BASE]);
    expect(added).toEqual([{ number: JOURNEY_SOURCE_BASE + 1, title: 'Passenger list of the SS Marlow, 1885', origin: 'journeys:K1' }]);
    const cited = await t.db.query<{ source_id: string }>("SELECT source_id FROM fh.citation WHERE journey_id = 'alder-crossing' ORDER BY position");
    expect(cited.map((c) => c.source_id)).toEqual([`s${JOURNEY_SOURCE_BASE + 1}`, 's2', 's5']);
    // places are the shared rows: Leeds is the Leeds people were born in; coordinates only where the file gave them
    const places = await t.db.query<{ name: string; country: string | null; region: string | null; latitude: number | null; uses: number }>(
      `SELECT p.name, p.country, p.region, p.latitude, (SELECT count(*) FROM fh.person x WHERE x.birth_place_id = p.id)::int AS uses
         FROM fh.place p WHERE p.id IN (SELECT from_place_id FROM fh.journey UNION SELECT to_place_id FROM fh.journey UNION SELECT place_id FROM fh.journey_stop) ORDER BY p.name`,
    );
    expect(places).toEqual([
      { name: 'Bristol, England', country: null, region: null, latitude: null, uses: 0 },
      { name: 'Cork, Ireland', country: null, region: null, latitude: null, uses: 0 },
      { name: 'Leeds, England', country: 'GB', region: 'ENG', latitude: null, uses: 3 },
      { name: 'Liverpool, England', country: 'GB', region: 'ENG', latitude: 53.41, uses: 0 },
      { name: 'Philadelphia, Pennsylvania', country: 'US', region: 'PA', latitude: null, uses: 0 },
      { name: 'York, England', country: 'GB', region: 'ENG', latitude: null, uses: 2 },
    ]);
    const row = (await t.db.query<Record<string, unknown>>("SELECT kind, means, vessel, depart_date_text, depart_year, arrive_year, grade, historical_event_id, origin FROM fh.journey WHERE id = 'alder-crossing'"))[0];
    expect(row).toEqual({ kind: 'emigration', means: 'ship', vessel: 'SS Marlow', depart_date_text: '1 Mar 1885', depart_year: 1885, arrive_year: 1885, grade: 'confirmed', historical_event_id: 'great-flu', origin: 'import' });
    expect((await t.db.query("SELECT person_id, role, age_text, grade FROM fh.journey_person WHERE journey_id = 'alder-crossing' ORDER BY position")).map((r) => Object.values(r))).toEqual([['abe', 'head', '25', null], ['val', 'traveller', '22', null], ['zed', 'crew', null, 'lead']]);
    expect((await lee.get('/api/journeys')).body.total).toBe(3);

    // importing again changes nothing; a changed entry is updated in place; one the file drops is left alone
    const logged = await count(t, 'change_log');
    await reimport(t, fullRaw());
    expect(await count(t, 'change_log')).toBe(logged);
    const next = fullRaw();
    next.journeys.journeys = [{ ...next.journeys.journeys[1], means: 'road', people: [{ id: 'ned' }, { id: 'ada', role: 'traveller' }] }];
    await reimport(t, next);
    expect(await count(t, 'journey')).toBe(3);
    expect((await lee.get('/api/journeys/ned-to-york')).body).toMatchObject({ means: 'road', people: [{ person: { id: 'ned' } }, { person: { id: 'ada' } }] });
    const entries = await t.db.query<{ action: string }>("SELECT action FROM fh.change_log WHERE table_name = 'journey' AND row_id = 'ned-to-york' ORDER BY id");
    expect(entries.map((e) => e.action)).toEqual(['import', 'import']);
  });

  it('reads the written form strictly for people and leniently for the research', () => {
    const ctx = { hasPerson: (id: string) => id !== 'gone', hasMedia: () => true, hasVisit: () => true, hasStory: () => true, hasSource: (n: number) => n < 10, hasEvent: () => true };
    const ok = validateJourney({ title: 'A crossing', kind: 'Military movement', from: 'Leeds, England', means: 'Train', people: ['ned', { id: 'ada', role: 'Head of party', age: 30 }] }, ctx);
    expect(ok.record).toMatchObject({ id: '', kind: 'military', means: 'rail', from: 'Leeds, England', to: '', people: [{ id: 'ned', role: 'traveller', age: '' }, { id: 'ada', role: 'head', age: '30' }] });
    expect(() => validateJourney({ title: 'A crossing', from: 'Leeds', people: ['gone'] }, ctx)).toThrow(/person gone is not in the record/);
    expect(validateJourney({ title: 'A crossing', from: 'Leeds', people: ['gone'], src: [3, 99] }, ctx, { lenient: true })).toMatchObject({ record: { people: [], src: [3] }, dropped: ['person gone', 'source 99'] });
    for (const bad of [{ title: 'x', from: 'Leeds' }, { title: 'Nowhere' }, { title: 'A crossing', from: '12 Mill Street, Leeds' }, { title: 'A crossing', from: 'Leeds', kind: 'teleport' }, { title: 'A crossing', from: '<b>Leeds</b>' }, { title: 'A crossing', from: 'Leeds', id: 'Not An Id' }, { title: 'A crossing', from: 'Leeds', stops: [{}] }]) {
      expect(() => validateJourney(bad, ctx), JSON.stringify(bad)).toThrow();
    }
    expect(streetAddress('Leeds, England')).toBe(false);
  });
});

describe('reading journeys', () => {
  it('lists them in order of time with filters, the undated last', async () => {
    const { lee } = await world();
    const all = (await lee.get('/api/journeys')).body;
    expect(all.journeys.map((j: { id: string }) => j.id)).toEqual(['alder-crossing', 'ned-to-york', 'eve-undated']);
    expect(all.journeys[0]).toEqual({
      id: 'alder-crossing',
      title: 'The Alders cross to Philadelphia',
      kind: 'emigration',
      from: { name: 'Liverpool, England', cc: 'GB', rg: 'ENG', lat: 53.41, lon: -2.98 },
      to: { name: 'Philadelphia, Pennsylvania', cc: 'US', rg: 'PA' },
      via: [{ name: 'Cork, Ireland', cc: '', rg: '' }],
      depart: { date: '1 Mar 1885', year: 1885 },
      arrive: { date: '20 Mar 1885', year: 1885 },
      means: 'ship',
      vessel: 'SS Marlow',
      grade: 'confirmed',
      people: ['abe', 'val', 'zed'],
      event: 'great-flu',
    });
    expect(all.journeys[2]).toMatchObject({ kind: 'migration', depart: { date: '', year: null }, arrive: { date: '', year: null }, people: ['eve'] });
    const ids = async (query: string) => ((await lee.get(`/api/journeys?${query}`)).body.journeys as { id: string }[]).map((j) => j.id);
    expect(await ids('person=ned')).toEqual(['ned-to-york']);
    expect(await ids('person=gus')).toEqual([]);
    expect(await ids('kind=emigration')).toEqual(['alder-crossing']);
    // a range of years takes whatever was under way in it; a journey nobody has dated is in no range
    expect(await ids('yearFrom=1947')).toEqual(['ned-to-york']);
    expect(await ids('yearTo=1900')).toEqual(['alder-crossing']);
    expect(await ids('yearFrom=1886&yearTo=1945')).toEqual([]);
    expect(await ids('fromCountry=GB')).toEqual(['alder-crossing', 'ned-to-york']);
    expect(await ids('toCountry=US&toRegion=PA')).toEqual(['alder-crossing']);
    expect(await ids('fromCountry=GB&toCountry=GB&fromRegion=ENG')).toEqual(['ned-to-york']);
    for (const bad of ['kind=teleport', 'yearFrom=x', 'fromCountry=%3Cb%3E']) expect((await lee.get(`/api/journeys?${bad}`)).status, bad).toBe(400);
    expect((await lee.get('/api/journeys?person=nobody')).status).toBe(404);
  });

  it('gives one journey with its travellers, stops, documents and their files, pictures, places to visit and chapters', async () => {
    const { t, lee } = await world();
    await seedHistory(t.db, parseHistorySeed([{ id: 'great-flu', title: 'A wider movement', kind: 'migration', from_year: 1880, to_year: 1890, summary: 'Many went. Few returned.' }]).rows, { nowMs: t.now() });
    t.app.deps.tree.invalidate();
    const j = (await lee.get('/api/journeys/alder-crossing')).body;
    expect(j).toMatchObject({ id: 'alder-crossing', route: 'Liverpool, Cork, Philadelphia', summary: 'Abe took his household across.', evidence: 'The passenger list names all of them.', origin: 'import' });
    expect(j.people).toEqual([
      { person: { id: 'abe', name: 'Abe Alder', years: '1860 – 1930', sex: 'M' }, role: 'head', age: '25', note: 'Farmer.', grade: '' },
      { person: { id: 'val', name: 'Val Alder', years: '', sex: 'F' }, role: 'traveller', age: '22', note: '', grade: '' },
      { person: { id: 'zed', name: 'Zed Alder', years: 'c. 1830', sex: 'M' }, role: 'crew', age: '', note: '', grade: 'lead' },
    ]);
    expect(j.stops).toEqual([{ place: { name: 'Cork, Ireland', cc: '', rg: '' }, date: '3 Mar 1885', year: 1885, note: 'Took on passengers.' }]);
    expect(j.event).toMatchObject({ id: 'great-flu', title: 'A wider movement', from: 1880, to: 1890 });
    expect(j.sources.map((s: { n: number; title: string; files: unknown[] }) => [s.n, s.title, s.files.length])).toEqual([[JOURNEY_SOURCE_BASE + 1, 'Passenger list of the SS Marlow, 1885', 0], [2, 'Census return', 2], [5, 'Café ledger', 3]]);
    // the same files `GET /api/sources/{n}/files` lists: ids, roles and sizes, never a storage key
    expect(j.sources[1].files).toEqual((await lee.get('/api/sources/2/files')).body.files);
    expect(JSON.stringify(j.sources)).not.toContain('sources/0002');
    expect(j.pictures.map((m: { id: string; url: string }) => [m.id, m.url.startsWith('/api/media/file/')])).toEqual([['m-gus', true]]);
    expect(j.visits.map((v: { id: string; title: string }) => v.id)).toEqual(['v2']);
    expect(j.chapters).toEqual([{ slug: 'the-alders', title: 'The Alders', kicker: '' }]);
    expect((await lee.get('/api/journeys/nothing')).status).toBe(404);
    // a traveller who is hidden is not shown; a hidden journey is not there at all
    await t.db.execute("UPDATE fh.person SET hidden_at = now() WHERE id = 'val'");
    await t.db.execute('UPDATE fh.tree_version SET version = version + 1 WHERE id = 1');
    t.app.deps.tree.invalidate();
    expect((await lee.get('/api/journeys/alder-crossing')).body.people.map((p: { person: { id: string } }) => p.person.id)).toEqual(['abe', 'zed']);
  });

  it('puts a journey in a person\'s life as one item, from where to where, in date order', async () => {
    const { lee } = await world();
    const life = (await lee.get('/api/people/abe/life')).body;
    const kinds = life.entries.map((e: { kind: string; year: number }) => [e.kind, e.year]);
    expect(kinds).toEqual([['birth', 1860], ['journey', 1885], ['death', 1930]]);
    expect(life.entries[1]).toEqual({
      type: 'journey',
      kind: 'journey',
      year: 1885,
      date: '1 Mar 1885',
      text: 'The Alders cross to Philadelphia',
      placeText: 'Liverpool, England → Philadelphia, Pennsylvania',
      place: null,
      sources: [JOURNEY_SOURCE_BASE + 1, 2, 5],
      origin: 'research',
      journey: {
        id: 'alder-crossing',
        title: 'The Alders cross to Philadelphia',
        kind: 'emigration',
        means: 'ship',
        vessel: 'SS Marlow',
        from: { name: 'Liverpool, England', cc: 'GB', rg: 'ENG', lat: 53.41, lon: -2.98 },
        to: { name: 'Philadelphia, Pennsylvania', cc: 'US', rg: 'PA' },
        via: [{ name: 'Cork, Ireland', cc: '', rg: '' }],
        arrive: { date: '20 Mar 1885', year: 1885 },
        role: 'head',
        age: '25',
        companions: 2,
        companionIds: expect.any(Array),
        grade: 'confirmed',
      },
    });
    expect(life.entries[1].journey.companionIds).toHaveLength(2);
    // every source the entries cite is named once, journeys' own included
    expect(Object.keys(life.sources).map(Number).sort((a, b) => a - b)).toEqual(expect.arrayContaining([2, 5, JOURNEY_SOURCE_BASE + 1]));
    expect(life.sources['2']).toMatchObject({ n: 2, title: 'Census return' });
    // two years on the way: the item says when it ended; the traveller's own grade wins over the journey's
    const ned = (await lee.get('/api/people/ned/life')).body.entries.find((e: { kind: string }) => e.kind === 'journey');
    expect(ned).toMatchObject({ year: 1946, endYear: 1947, journey: { id: 'ned-to-york', companions: 0, grade: 'probable' } });
    expect((await lee.get('/api/people/zed/life')).body.entries.find((e: { kind: string }) => e.kind === 'journey').journey).toMatchObject({ role: 'crew', grade: 'lead' });
    // a journey without dates is among the undated things, never at a guessed year
    const eve = (await lee.get('/api/people/eve/life')).body;
    expect(eve.entries.some((e: { kind: string }) => e.kind === 'journey')).toBe(false);
    expect(eve.undated).toMatchObject([{ kind: 'journey', year: null, date: '', placeText: 'Bristol, England → Leeds, England', journey: { id: 'eve-undated' } }]);
  });

  it('gives the journeys of a year, and every dated journey as a nameless arc by decade', async () => {
    const { lee } = await world();
    const y1885 = (await lee.get('/api/times?year=1885')).body;
    expect(y1885.journeys).toMatchObject([{ id: 'alder-crossing', state: 'completed', from: { cc: 'GB' }, to: { cc: 'US' }, via: [{ name: 'Cork, Ireland' }], people: ['abe', 'val', 'zed'] }]);
    expect((await lee.get('/api/times?year=1946')).body.journeys).toMatchObject([{ id: 'ned-to-york', state: 'under-way' }]);
    expect((await lee.get('/api/times?year=1947')).body.journeys).toMatchObject([{ id: 'ned-to-york', state: 'completed' }]);
    expect((await lee.get('/api/times?year=1948')).body.journeys).toEqual([]);
    const arcs = (await lee.get('/api/journeys/arcs')).body;
    expect(arcs).toEqual({
      v: 1,
      step: 10,
      from: 1880,
      to: 1940,
      rows: [
        [1880, 'GB', 'ENG', 53.41, -2.98, 'US', 'PA', null, null, 1, 3],
        [1940, 'GB', 'ENG', null, null, 'GB', 'ENG', null, null, 1, 1],
      ],
      undated: 1,
      unplaced: 0,
    });
    expect(JSON.stringify(arcs)).not.toMatch(/Alder|abe|Marlow/);
  });
});

describe('journeys on the site', () => {
  it('lets an administrator create, edit and merge them through the change log, with undo', async () => {
    const { t, admin, lee } = await world();
    expect((await lee.post('/api/admin/journeys', { journey: { title: 'Nope', from: 'Leeds' } })).status).toBe(403);
    const made = await admin.post('/api/admin/journeys', { journey: { title: 'Ray goes to sea', kind: 'voyage', from: 'York, England', to: { place: 'Bergen, Norway', cc: 'NO' }, depart: '1975', means: 'ship', people: [{ id: 'ray', role: 'crew' }], src: [1] }, reason: 'From his discharge book' });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body.journey).toMatchObject({ id: 'ray-goes-to-sea', kind: 'voyage', grade: 'unknown' });
    expect((await lee.get('/api/journeys?person=ray')).body.journeys).toMatchObject([{ id: 'ray-goes-to-sea', to: { name: 'Bergen, Norway', cc: 'NO' } }]);
    expect((await admin.post('/api/admin/journeys', { journey: { id: 'ray-goes-to-sea', title: 'Again', from: 'York' } })).status).toBe(409);
    for (const bad of [{ title: 'Ray again', from: 'York', people: ['nobody'] }, { title: 'Ray again', from: 'York', src: [99] }, { title: 'Ray again' }]) {
      const r = await admin.post('/api/admin/journeys', { journey: bad });
      expect([r.status, r.body.error], JSON.stringify(bad)).toEqual([400, 'invalid_journey']);
    }

    // an edit replaces the fields it gives and leaves the rest
    const edited = await admin.patch('/api/admin/journeys/ray-goes-to-sea', { journey: { arrive: '1976', vessel: 'MV Sable', stops: [{ place: 'Hull, England' }] }, reason: 'The ship is named in the book' });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect((await lee.get('/api/journeys/ray-goes-to-sea')).body).toMatchObject({ vessel: 'MV Sable', depart: { year: 1975 }, arrive: { year: 1976 }, stops: [{ place: { name: 'Hull, England' } }], people: [{ person: { id: 'ray' }, role: 'crew' }], sources: [{ n: 1 }] });
    expect((await admin.patch('/api/admin/journeys/nothing', { journey: { vessel: 'x' } })).status).toBe(404);
    const changes = (await admin.get('/api/admin/changes?table=journey&row=ray-goes-to-sea')).body.changes as { id: string; action: string; reason: string; before: unknown; after: { vessel: string }; canUndo: boolean }[];
    expect(changes.map((c) => [c.action, c.reason, c.canUndo])).toEqual([['update', 'The ship is named in the book', true], ['create', 'From his discharge book', true]]);
    expect(changes[0].before).toMatchObject({ vessel: '', arrive: '' });
    // undo the edit: the journey is as it was made
    expect((await admin.post(`/api/admin/changes/${changes[0].id}/undo`, {})).status).toBe(200);
    expect((await lee.get('/api/journeys/ray-goes-to-sea')).body).toMatchObject({ vessel: '', arrive: { date: '', year: null }, stops: [] });

    // merge: the kept journey takes what it lacked, lists are joined, the other goes
    await admin.post('/api/admin/journeys', { journey: { id: 'ray-voyage-twin', title: 'Ray sails north', from: 'York, England', arrive: '1976', vessel: 'MV Sable', means: 'ship', grade: 'probable', people: [{ id: 'ray' }, { id: 'fay', age: '19' }], src: [2], stories: ['the-alders'] } });
    const merged = await admin.post('/api/admin/journeys/ray-voyage-twin/merge', { into: 'ray-goes-to-sea', reason: 'The same voyage' });
    expect(merged.body).toEqual({ merged: { into: 'ray-goes-to-sea', removed: 'ray-voyage-twin' } });
    const kept = (await lee.get('/api/journeys/ray-goes-to-sea')).body;
    expect(kept).toMatchObject({ title: 'Ray goes to sea', vessel: 'MV Sable', arrive: { year: 1976 }, grade: 'probable', chapters: [{ slug: 'the-alders' }] });
    expect(kept.people.map((p: { person: { id: string }; role: string }) => [p.person.id, p.role])).toEqual([['ray', 'crew'], ['fay', 'traveller']]);
    expect(kept.sources.map((s: { n: number }) => s.n)).toEqual([1, 2]);
    expect((await lee.get('/api/journeys/ray-voyage-twin')).status).toBe(404);
    expect(await count(t, "citation WHERE journey_id = 'ray-voyage-twin'")).toBe(0);
    expect((await admin.post('/api/admin/journeys/ray-goes-to-sea/merge', { into: 'ray-goes-to-sea' })).status).toBe(400);
    expect((await admin.post('/api/admin/journeys/nothing/merge', { into: 'ray-goes-to-sea' })).status).toBe(404);
    // undo of the creation of a journey takes it away again
    const solo = await admin.post('/api/admin/journeys', { journey: { title: 'A mistake', from: 'York, England', people: ['ray'] } });
    const created = ((await admin.get(`/api/admin/changes?table=journey&row=${solo.body.journey.id}`)).body.changes as { id: string }[])[0];
    expect((await admin.post(`/api/admin/changes/${created.id}/undo`, {})).status).toBe(200);
    expect((await lee.get(`/api/journeys/${solo.body.journey.id}`)).status).toBe(404);
    // an import leaves a journey made on the site alone, even under an id the file uses
    const raw = fullRaw();
    raw.journeys.journeys.push({ id: 'ray-goes-to-sea', title: 'From the file', from: 'Hull, England', to: 'York, England', people: ['ray'] });
    await reimport(t, raw);
    expect((await lee.get('/api/journeys/ray-goes-to-sea')).body.title).toBe('Ray goes to sea');
  });

  it('hides a journey at once and removes one for good, keeping who, when and why but not the content', async () => {
    const { t, admin, lee } = await world();
    expect((await admin.post('/api/admin/hide', { kind: 'journey', id: 'alder-crossing' })).body.error).toBe('reason_required');
    expect((await admin.post('/api/admin/hide', { kind: 'journey', id: 'alder-crossing', reason: 'Asked by the family' })).status).toBe(200);
    expect((await lee.get('/api/journeys/alder-crossing')).status).toBe(404);
    expect(((await lee.get('/api/journeys')).body.journeys as { id: string }[]).map((j) => j.id)).toEqual(['ned-to-york', 'eve-undated']);
    expect((await lee.get('/api/people/abe/life')).body.entries.some((e: { kind: string }) => e.kind === 'journey')).toBe(false);
    expect((await lee.get('/api/times?year=1885')).body.journeys).toEqual([]);
    expect((await lee.get('/api/journeys/arcs')).body.rows).toHaveLength(1);
    // administrators still see it, marked
    expect((await admin.get('/api/admin/hidden')).body.journeys).toMatchObject([{ id: 'alder-crossing', title: 'The Alders cross to Philadelphia' }]);
    expect(((await admin.get('/api/admin/journeys')).body.journeys as { id: string; hidden: boolean }[]).filter((j) => j.hidden).map((j) => j.id)).toEqual(['alder-crossing']);
    expect((await admin.get('/api/admin/journeys/alder-crossing')).body.journey).toMatchObject({ hidden: true, origin: 'import', from: 'Liverpool, England', people: [{ id: 'abe', role: 'head' }, { id: 'val' }, { id: 'zed' }] });
    expect((await admin.post('/api/admin/unhide', { kind: 'journey', id: 'alder-crossing' })).status).toBe(200);
    expect((await lee.get('/api/journeys/alder-crossing')).status).toBe(200);

    expect((await admin.post('/api/admin/remove', { kind: 'journey', id: 'alder-crossing' })).body.error).toBe('reason_required');
    const removed = await admin.post('/api/admin/remove', { kind: 'journey', id: 'alder-crossing', reason: 'Not this family' });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect((await lee.get('/api/journeys/alder-crossing')).status).toBe(404);
    for (const table of ['journey', 'journey_person', 'journey_stop', 'media_journey', 'journey_place_to_visit', 'story_journey', 'citation']) {
      expect(await count(t, `${table} WHERE ${table === 'journey' ? 'id' : 'journey_id'} = 'alder-crossing'`), table).toBe(0);
    }
    // what it pointed at stays: the picture, the place to visit, the chapter, the sources, the people
    expect((await lee.get('/api/media/m-gus')).status).toBe(200);
    expect((await lee.get('/api/people/abe')).status).toBe(200);
    expect(await count(t, `source WHERE number = ${JOURNEY_SOURCE_BASE + 1}`)).toBe(1);
    // the change log keeps that it happened, not what it said
    const kept = await t.db.query<{ before: unknown; after: unknown }>("SELECT before, after FROM fh.change_log WHERE table_name = 'journey' AND row_id = 'alder-crossing'");
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every((e) => e.before === null && e.after === null)).toBe(true);
    const audit = (await admin.get('/api/admin/audit')).body.entries as { action: string; kind: string; target: string; reason: string }[];
    expect(audit.find((e) => e.action === 'removed' && e.kind === 'journey')).toMatchObject({ target: 'alder-crossing', reason: 'Not this family' });
    expect((await admin.post('/api/admin/remove', { kind: 'journey', id: 'alder-crossing', reason: 'Again' })).status).toBe(404);

    // removing a person or a picture takes their place in a journey with them, and the journey stays
    await admin.post('/api/admin/journeys', { journey: { id: 'nil-walk', title: 'Nil walks to York', from: 'Leeds, England', to: 'York, England', means: 'foot', people: ['nil', 'ned'], media: ['m-gus'] } });
    expect((await admin.post('/api/admin/remove', { kind: 'person', id: 'nil', reason: 'Not related' })).status).toBe(200);
    expect((await admin.post('/api/admin/remove', { kind: 'media', id: 'm-gus', reason: 'Not ours to show' })).status).toBe(200);
    expect((await lee.get('/api/journeys/nil-walk')).body).toMatchObject({ people: [{ person: { id: 'ned' } }], pictures: [] });
  });

  it('takes a journey from a member as a suggestion with sources, and writes it when an administrator approves', async () => {
    const { t, admin, lee } = await world();
    const journey = { title: 'Gus and Ivy move to York', kind: 'relocation', from: 'Leeds, England', to: 'York, England', depart: '1978', means: 'road', summary: 'They moved when the hives did.', people: [{ id: 'gus', role: 'head of party' }, { id: 'ivy' }], src: [2], stories: ['the-alders'] };
    const sent = await lee.post('/api/suggestions', { kind: 'journey', summary: 'Gus and Ivy moved to York in 1978', details: 'The census pair brackets it.', sources: goodSources, journey });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.suggestion).toMatchObject({ kind: 'journey', status: 'pending', personId: null, proposed: { journey: { id: '', title: 'Gus and Ivy move to York', means: 'road', people: [{ id: 'gus', role: 'head' }, { id: 'ivy', role: 'traveller' }] } } });
    expect((await lee.get('/api/journeys?person=gus')).body.total).toBe(0);

    // sources are required; what it points at must be in the record; places are towns; every traveller must be open for research
    const refused: [Record<string, unknown>, number, string][] = [
      [{ kind: 'journey', summary: 'No sources', sources: [], journey }, 400, 'invalid_suggestion'],
      [{ kind: 'journey', summary: 'Unknown person', sources: goodSources, journey: { ...journey, people: ['nobody'] } }, 400, 'invalid_journey'],
      [{ kind: 'journey', summary: 'Nobody travelled', sources: goodSources, journey: { ...journey, people: [] } }, 400, 'invalid_journey'],
      [{ kind: 'journey', summary: 'A street address', sources: goodSources, journey: { ...journey, to: '4 Mill Lane, York' } }, 400, 'invalid_journey'],
      [{ kind: 'journey', summary: 'Nowhere to nowhere', sources: goodSources, journey: { ...journey, from: '', to: '' } }, 400, 'invalid_journey'],
      [{ kind: 'journey', summary: 'A closed branch', sources: goodSources, journey: { ...journey, people: ['gus', 'hal'] } }, 403, 'branch_closed'],
      [{ kind: 'other', summary: 'Wrong kind', sources: goodSources, journey }, 400, 'invalid_suggestion'],
    ];
    for (const [body, status, code] of refused) {
      const r = await lee.post('/api/suggestions', body);
      expect([r.status, r.body.error], String(body.summary)).toEqual([status, code]);
    }
    expect((await lee.get('/api/suggestions')).body.suggestions).toHaveLength(1);

    const ok = await admin.post(`/api/admin/suggestions/${sent.body.suggestion.id}/decision`, { decision: 'approve' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.suggestion.proposed.journey.id).toBe('gus-and-ivy-move-to-york');
    const got = (await lee.get('/api/journeys/gus-and-ivy-move-to-york')).body;
    expect(got).toMatchObject({ kind: 'relocation', depart: { year: 1978 }, origin: 'site', chapters: [{ slug: 'the-alders' }] });
    // the source the member sent with it is a source of the record now, cited by the journey beside the one it named by number
    expect(got.sources.map((s: { n: number; title: string }) => [s.n > JOURNEY_SOURCE_BASE, s.title])).toEqual([[false, 'Census return'], [true, 'Parish register']]);
    const made = got.sources[1].n as number;
    expect((await t.db.query<{ source_id: string }>("SELECT source_id FROM fh.citation WHERE journey_id = 'gus-and-ivy-move-to-york' ORDER BY position")).map((r) => r.source_id)).toEqual(['s2', `s${made}`]);
    expect((await lee.get(`/api/sources/${made}`)).body).toMatchObject({ source: { n: made, title: 'Parish register', url: 'https://example.org/register/12', from: 'suggestion' }, journeys: ['gus-and-ivy-move-to-york'] });
    expect(got.people.map((p: { person: { id: string }; role: string }) => [p.person.id, p.role])).toEqual([['gus', 'head'], ['ivy', 'traveller']]);
    const row = (await t.db.query<{ contributed_by: string; suggestion_id: string }>("SELECT contributed_by, suggestion_id FROM fh.journey WHERE id = 'gus-and-ivy-move-to-york'"))[0];
    expect(row).toEqual({ contributed_by: sent.body.suggestion.by.sub, suggestion_id: sent.body.suggestion.id });
    expect((await t.db.query<{ action: string; suggestion_id: string }>("SELECT action, suggestion_id FROM fh.change_log WHERE table_name = 'journey' AND row_id = 'gus-and-ivy-move-to-york'"))).toEqual([{ action: 'create', suggestion_id: sent.body.suggestion.id }]);
    expect((await lee.get('/api/people/gus/life')).body.entries.find((e: { kind: string }) => e.kind === 'journey')).toMatchObject({ year: 1978, journey: { companions: 1 } });

    // the same title again is a second journey; the administrator may write an edited version; a proposal with an id changes that journey
    const twin = await lee.post('/api/suggestions', { kind: 'journey', summary: 'The same move again', sources: goodSources, journey });
    const second = await admin.post(`/api/admin/suggestions/${twin.body.suggestion.id}/decision`, { decision: 'approve', journey: { ...journey, depart: '1979' } });
    expect(second.body.suggestion.proposed.journey).toMatchObject({ id: 'gus-and-ivy-move-to-york-2', depart: '1979' });
    const change = await lee.post('/api/suggestions', { kind: 'journey', summary: 'They went by rail', sources: goodSources, journey: { ...journey, id: 'gus-and-ivy-move-to-york', means: 'rail' } });
    await admin.post(`/api/admin/suggestions/${change.body.suggestion.id}/decision`, { decision: 'approve' });
    expect((await lee.get('/api/journeys/gus-and-ivy-move-to-york')).body.means).toBe('rail');
    const no = await lee.post('/api/suggestions', { kind: 'journey', summary: 'Not this one', sources: goodSources, journey: { ...journey, title: 'Never happened' } });
    await admin.post(`/api/admin/suggestions/${no.body.suggestion.id}/decision`, { decision: 'reject' });
    expect((await lee.get('/api/journeys')).body.total).toBe(5);
    expect((await admin.post(`/api/admin/suggestions/${no.body.suggestion.id}/decision`, { decision: 'approve', journey })).status).toBe(409);
  });
});
