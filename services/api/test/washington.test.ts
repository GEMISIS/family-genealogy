/**
 * The state of Washington is written "Washington" and the capital "Washington, D.C." (core/washington.ts):
 * "Washington State" is understood wherever a place comes in, both spellings are one place, and a search for either finds it.
 */
import { describe, expect, it } from 'vitest';
import { validatePatch } from '../src/core/overlays';
import { validateJourney } from '../src/core/journeys';
import { readFact } from '../src/db/facts';
import { importWorkspace } from '../src/db/importer';
import { placeIdOf } from '../src/db/records';
import type { RawData } from '../src/core/types';
import type { Client } from './fixtures';
import { fixtureRaw, fixtureVisit, makeApp, reimport, signInAdmin } from './fixtures';

const change = (c: Client, personId: string, op: Record<string, unknown>) => c.post(`/api/people/${personId}/profile/changes`, { op, sources: [{ kind: 'self', note: 'I know this.' }] });
/** The fixture with Gus born and settled in the state, as `state` spells it. */
function raw(state: string): RawData {
  const r = fixtureRaw();
  const gus = r.people.find((p) => p.id === 'gus')!;
  Object.assign(gus, { born: { d: gus.born?.d ?? '', p: `Spokane, ${state}`, cc: 'US', rg: 'WA' }, died: { d: '1990', p: state }, lived: `Harwell, ${state} (1950) → York, England` });
  r.visit = fixtureVisit();
  r.visit.entries[0].region = state;
  return r;
}
const names = async (t: ReturnType<typeof makeApp>) => (await t.db.query<{ id: string; name: string }>("SELECT id, name FROM fh.place WHERE name LIKE '%Washington%' ORDER BY name")).map((r) => [r.name, r.id]);

describe('"Washington State" as it comes in', () => {
  it('is written "Washington" by the site\'s forms and an assistant\'s, one place with the other spelling', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    for (const place of ['Tarrow, Washington State', { name: 'Tarrow, washington state', cc: 'US', rg: 'WA' }, 'Tarrow, Washington', { name: 'Washington', cc: 'US', rg: 'DC' }, 'Washington']) {
      const r = await change(admin, 'gus', { op: 'life-add', item: { type: 'home', place, fromYear: 1960 } });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const homes = (await t.db.query<{ place_text: string }>("SELECT place_text FROM fh.event WHERE person_id = 'gus' AND place_text LIKE '%ashington%' ORDER BY place_text")).map((r) => r.place_text);
    expect(homes).toEqual(['Tarrow, Washington', 'Tarrow, Washington', 'Tarrow, Washington', 'Washington', 'Washington, D.C.']);
    for (const [name, id] of await names(t)) expect(id, name).toBe(placeIdOf(name));
    const known = (await admin.get('/api/places/known?cc=US&limit=300')).body.places.map((p: { name: string }) => p.name);
    expect(known).toContain('Tarrow, Washington');
    expect(known.filter((n: string) => /Washington State/.test(n))).toEqual([]);
  });

  it('is read so in a journey, a structured record and an administrator\'s change', () => {
    const ctx = { hasPerson: () => true, hasMedia: () => true, hasVisit: () => true, hasStory: () => true, hasSource: () => true, hasEvent: () => true };
    const { record, hints } = validateJourney({ title: 'A move', from: { place: 'Washington', cc: 'US', rg: 'DC' }, to: { place: 'Spokane, Washington State', cc: 'US', rg: 'WA', lat: 47.6, lon: -117.4 }, stops: ['Washington State'] }, ctx);
    expect([record.from, record.to, record.stops[0].place]).toEqual(['Washington, D.C.', 'Spokane, Washington', 'Washington']);
    expect(hints.get('Spokane, Washington')).toEqual({ cc: 'US', rg: 'WA', lat: 47.6, lon: -117.4 });
    const fact = readFact('occupation', { person: 'gus', title: 'Clerk', place: 'Spokane, Washington State' }, { hasPerson: () => true, hasSource: () => true });
    expect([fact.row.place_text, fact.row.place_id]).toEqual(['Spokane, Washington', placeIdOf('Spokane, Washington')]);
    const patch = validatePatch({ op: 'set', personId: 'gus', fields: { born: { p: 'Spokane, Washington State', cc: 'US', rg: 'WA' }, buried: { p: 'Washington State Cemetery, Tarrow' }, lived: 'Washington State' } }, ctx);
    expect(patch).toMatchObject({ ok: true, ops: [{ fields: { born: { p: 'Spokane, Washington' }, buried: { p: 'Washington State Cemetery, Tarrow' }, lived: 'Washington' } }] });
  });

  it('is read so in research files: the same rows as with the other spelling', async () => {
    const a = makeApp({ raw: raw('Washington State'), extras: true }), b = makeApp({ raw: raw('Washington'), extras: true });
    const rows = async (t: typeof a) => [
      await names(t),
      await t.db.query("SELECT birth_place, birth_place_id, birth_region, death_place, death_place_id, lived FROM fh.person WHERE id = 'gus'"),
      await t.db.query("SELECT region, place_id FROM fh.place_to_visit ORDER BY id"),
    ];
    const got = await rows(a);
    expect(got).toEqual(await rows(b));
    expect(got[1]).toMatchObject([{ birth_place: 'Spokane, Washington', birth_place_id: placeIdOf('Spokane, Washington'), death_place: 'Washington', lived: 'Harwell, Washington (1950) → York, England' }]);
    // people are compared by what is written, not by which spelling the files have: nobody has changed
    expect((await importWorkspace(a.db, raw('Washington'), { nowMs: a.now(), dryRun: true })).people).toMatchObject({ created: 0, updated: 0 });
  });

  it('a stored place that would change its id is not renamed by an import: scripts/say-washington.ts moves it', async () => {
    const t = makeApp();
    await signInAdmin(t);
    await t.db.execute("INSERT INTO fh.place (id, name, normalised_name) VALUES ('pl-old', 'Tarrow, Washington State', 'tarrow washington state')");
    await reimport(t, fixtureRaw());
    expect(await t.db.query("SELECT id, name, normalised_name FROM fh.place WHERE id = 'pl-old'")).toEqual([{ id: 'pl-old', name: 'Tarrow, Washington State', normalised_name: 'tarrow washington state' }]);
  });
});

describe('a search for "washington state"', () => {
  it('finds the state\'s people, places to visit and pictures', async () => {
    const t = makeApp({ raw: raw('Washington'), extras: true });
    const admin = await signInAdmin(t);
    for (const q of ['washington state', 'Washington State', 'spokane washington state', 'washington']) {
      expect((await admin.get(`/api/search?q=${encodeURIComponent(q)}`)).body.people.map((p: { id: string }) => p.id), q).toEqual(['gus']);
    }
    expect((await admin.get(`/api/visit?q=${encodeURIComponent('washington state')}`)).body.entries.map((e: { region: string }) => e.region)).toContain('Washington');
    expect((await admin.get('/api/search?q=washington%20statesman')).body.total).toBe(0);
  });
});
