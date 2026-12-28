/**
 * "Places and times", asked of the API a little at a time: how many of a family were where in every year, who was at
 * one place, every place they lived, their journeys and their own events. Each must say what the page used to work out
 * from the whole index, every dated home and every journey. Every person here is invented.
 */
import { describe, expect, it } from 'vitest';
import { familyTable } from '../../../web/src/family-table.ts';
import { peopleAt, familyOfPlacings, placing } from '../../../web/src/family-time.ts';
import type { FamilyPlaces, Home, Placeable } from '../../../web/src/family-time.ts';
import { familyAt, familyInTime, familyPlaces } from '../src/core/family';
import { familyOf } from '../src/core/lookup';
import { viewerOf } from '../src/core/relative';
import { buildSnapshot } from '../src/core/snapshot';
import type { LightPerson, RawData } from '../src/core/types';
import { VIEW_SHAPE } from '../src/core/viewer';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, fixtureRaw, fixtureService, inviteFor, makeApp, secondFactor, signInAdmin, signUpRelative } from './fixtures';
import { inventedTree } from './invented';

/** Journeys as the research file holds them: the family's, a lead of theirs, and somebody else's. */
const go = (id: string, depart: string, people: string[], more: Record<string, unknown> = {}) => ({ id, title: `Journey ${id}`, kind: 'relocation', from: 'Leeds, England', to: 'York, England', depart, means: 'rail', grade: 'probable', people: people.map((p) => ({ id: p })), ...more });
const journeys = { sources: [], journeys: [go('ned-moves', '1946', ['ned', 'val']), go('gus-perhaps', '1948', ['gus'], { grade: 'lead' }), go('nil-walks', '1970', ['nil']), go('no-date', '', ['bea'])] };

async function world(): Promise<{ t: TestApp; admin: Client; c: Client }> {
  const t = makeApp({ raw: { ...fixtureRaw(), service: fixtureService(), journeys } as RawData, extras: true });
  await t.db.execute(
    "INSERT INTO fh.event (id, person_id, kind, year, place_id, place_text, origin, position) VALUES ('ned:h1', 'ned', 'residence', 1950, NULL, 'Millbrook, Ohio', 'self', 60), ('gus:h1', 'gus', 'residence', 1970, NULL, 'Spokane, Washington State', 'self', 61), ('bea:h1', 'bea', 'residence', 1999, NULL, 'Halifax, Nova Scotia', 'self', 63)",
  );
  const admin = await signInAdmin(t);
  return { t, admin, c: await signUpRelative(t, await inviteFor(t, 'bea'), 'rel@family.test') };
}
const total = (list: { n: number }[]) => list.reduce((n, g) => n + g.n, 0);
const PLACES = '/api/family/places';

describe('GET /api/family/…', () => {
  it('counts in every year whom the page counted from the whole index and every home, as whoever is looking', async () => {
    const { t, c } = await world();
    const snap = await t.app.deps.tree.get();
    const index = (await c.get('/api/index')).body.people as LightPerson[];
    const homes = (await c.get('/api/places/homes')).body.homes as Record<string, Home[]>;
    for (const as of ['bea', 'kit', 'gus', 'rex']) {
      const { body } = await c.get(`${PLACES}?as=${as}`);
      expect(body).toMatchObject({ rev: snap.rev, as });
      const mine = familyOf(snap, as, false);
      const family = familyOfPlacings((index as Placeable[]).filter((p) => mine.has(p.id)).map((p) => placing(p, homes[p.id]?.map((h) => ({ ...h, cc: h.cc ?? '', rg: h.rg ?? '' })), body.now)), body.now);
      const table = familyTable(body as FamilyPlaces);
      expect(body.lives).toBe(family.lives.length);
      for (const y of [1860, 1890, 1925, 1949, 1950, 1969, 1970, 1998, 1999, body.now]) {
        const there = table.at(y).concat(y === body.now ? table.present : []);
        expect(total(there)).toBe(family.lives.filter((l) => l.born <= y && y <= l.until).length + (y === body.now ? family.present.length : 0));
        for (const g of there.filter((x) => x.cc)) {
          const place = `${g.cc}/${g.rg}`;
          const people = (await c.get(`/api/family/people?place=${place}&year=${y}&as=${as}`)).body;
          expect(people.here).toEqual(peopleAt(family, new Set([place]), y));
          expect(people.total).toBe(total(there.filter((x) => `${x.cc}/${x.rg}` === place)));
          expect(people.cast.map((p: { id: string }) => p.id)).toEqual(people.here.map((x: { id: string }) => x.id));
        }
      }
    }
    // the sum of the years' own counts is the list of events, whoever's they are
    const { events } = (await c.get(PLACES)).body as FamilyPlaces;
    const all = (await c.get('/api/family/events?from=1000&to=2030&leads=1')).body.spans[0];
    expect(all.total).toBe(events.reduce((n, e) => n + e[1] + e[2] + e[3] + e[4] + e[5], 0));
    expect((await c.get('/api/family/events?from=1000&to=2030')).body.spans[0].total).toBe(all.total - events.reduce((n, e) => n + e[6], 0));
  });

  it('has the places lived in with their people, the journeys with who went, and the events by stretch or by page', async () => {
    const { c } = await world();
    const homes = (await c.get('/api/family/homes')).body;
    expect(homes.total).toBe(homes.homes.length);
    for (const [key, , , , now, past] of homes.homes) {
      const who = (await c.get(`/api/family/people?home=${encodeURIComponent(key)}`)).body;
      expect([who.here.filter((x: { now?: true }) => x.now).length, who.total]).toEqual([now, now + past]);
      expect(who.cast).toHaveLength(who.here.length);
    }
    const told = (await c.get('/api/family/journeys')).body;
    expect(told.journeys.map((j: { id: string; who: string; n: number }) => [j.id, j.who, j.n])).toEqual([['ned-moves', 'Ned Alder', 2], ['gus-perhaps', 'Gus Alder', 1], ['no-date', 'Bea Alder', 1]]);
    expect(JSON.stringify(told)).not.toContain('"people"');

    const first = (await c.get('/api/family/events?spans=1940-1949,1950-1959&top=2')).body;
    expect(first.spans.map((s: { from: number; to: number; events: unknown[] }) => [s.from, s.to, s.events.length <= 2])).toEqual([[1940, 1949, true], [1950, 1959, true]]);
    const named = new Set(first.spans.flatMap((s: { events: { who: string[] }[] }) => s.events.flatMap((e) => e.who)));
    expect(new Set(first.cast.map((p: { id: string }) => p.id))).toEqual(named);
    const whole = (await c.get('/api/family/events?from=1900&to=2030')).body.spans[0];
    const pages = [];
    for (let at = 0; at < whole.total; at += 3) pages.push(...(await c.get(`/api/family/events?from=1900&to=2030&offset=${at}&limit=3`)).body.spans[0].events);
    expect(pages).toEqual(whole.events);
    expect((await c.get('/api/family/events?from=1900&to=2030&not=family')).body.spans[0].events.map((e: { kind: string }) => e.kind)).toEqual(['journey']);
  });

  it('refuses what it cannot read, and whoever is not in the record', async () => {
    const { c } = await world();
    for (const q of ['people', 'people?place=US/OH', 'people?place=Ohio&year=1900', 'people?place=US/OH&year=soon', 'people?place=US/OH&year=2999', 'people?home=here', `people?year=1900&place=${Array.from({ length: 101 }, (_, i) => `US/A${i}`).join()}`,
      'events', 'events?from=1900', 'events?from=1950&to=1900', 'events?spans=1900-1909', 'events?spans=1900&top=3', 'events?from=1900&to=1910&not=births', `events?top=3&spans=${Array.from({ length: 13 }, () => '1900-1909').join()}`, 'places?rev=x']) {
      expect((await c.get(`/api/family/${q}`)).status, q).toBe(400);
    }
    for (const q of ['places', 'homes', 'journeys', 'events?from=1900&to=1910']) expect((await c.get(`/api/family/${q}${q.includes('?') ? '&' : '?'}as=nobody`)).status, q).toBe(404);
  });

  it('is closed to the signed-out and to an account whose identity is not settled, and answers 304 until something changes', async () => {
    const { t, c } = await world();
    const routes = ['places', 'homes', 'journeys', 'people?place=US/OH&year=1950', 'events?from=1900&to=1910'].map((r) => `/api/family/${r}`);
    const fresh = new Client(t.app);
    const email = 'new@family.test';
    for (const r of routes) expect((await fresh.get(r)).status, r).toBe(401);
    await fresh.post('/api/auth/register', { email, password: PASSWORD, givenName: 'Lee', familyName: 'Alder', inviteCode: await inviteFor(t, 'lee') });
    await fresh.post('/api/auth/confirm', { email, code: t.auth.lastCode(email), password: PASSWORD });
    await secondFactor(t, fresh, email, await fresh.post('/api/auth/login', { email, password: PASSWORD }));
    for (const r of routes) {
      const shut = await fresh.get(r);
      expect([shut.status, shut.body.error], r).toEqual([403, 'identity_required']);
      const open = await c.get(r);
      expect(open.status, r).toBe(200);
      const tag = open.headers.etag as string;
      expect(tag).toContain(`k${VIEW_SHAPE}-`);
      expect((await c.get(r, { headers: { 'if-none-match': tag } })).status, r).toBe(304);
    }
    // the present year is part of the answer, and so of its tag: a page kept over New Year is read again
    const places = await c.get(PLACES);
    expect(places.body.now).toBe(new Date(t.app.deps.now()).getUTCFullYear());
    expect(places.headers.etag).toContain(`-family-${places.body.now}-places-`);
  });
});

describe('a large family', () => {
  it('is worked out for whoever looks, the same each time', () => {
    const people = inventedTree(4000, 14);
    const snap = buildSnapshot({ meta: {}, people, sources: [], media: [], stories: [] } as RawData, [], 'e');
    const views = ['person-3999', 'person-2000', 'person-3500'].map((as) => ({ as, places: familyPlaces(snap, familyInTime(snap, as, 2026), viewerOf(snap, as)) }));
    for (const { as, places } of views) {
      const f = familyInTime(snap, as, 2026);
      expect(familyPlaces(snap, f, viewerOf(snap, as))).toEqual(places);
      const table = familyTable(places);
      const here = familyAt(snap, f, new Set(['GB/ENG']), 1900, { offset: 0, limit: 40 }, null);
      expect(here.total).toBe(total(table.at(1900)));
      expect(here.here.length).toBe(Math.min(40, here.total));
    }
  });
});
