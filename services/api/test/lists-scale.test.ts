/**
 * What the lists cost for a large family: no answer about pictures, namesakes, places or journeys is over 1 MB
 * at the most it can hold, and pages cut short by their size still join to the whole list. 50,000 invented people.
 */
import { describe, expect, it } from 'vitest';
import { JOURNEYS_MAX_LIMIT, NAMESAKES_MAX_LIMIT, PLACES_MAX_LIMIT, journeyPage, namesakesOf, placesLike } from '../src/core/lookup';
import { listJourneys } from '../src/core/journeys';
import type { Journey } from '../src/core/journeys';
import { PICTURES_MAX_LIMIT, listPictures, picturesPage } from '../src/core/pictures';
import type { PictureAsk } from '../src/core/pictures';
import { viewerOf } from '../src/core/relative';
import { buildSnapshot } from '../src/core/snapshot';
import type { Media, Person, RawData } from '../src/core/types';
import type { Home, MediaTag } from '../src/db/tree-store';
import { inventedTree, seeded } from './invented';

describe('the lists at 50,000 invented people', () => {
  const N = 50_000;
  // ids as long as real ones are
  const people = JSON.parse(JSON.stringify(inventedTree(N, 25)).replaceAll('"person-', '"invented-family-person-')) as Person[];
  const rnd = seeded(8);
  const someone = () => `invented-family-person-${Math.floor(rnd() * N)}`;
  const some = (n: number) => [...new Set(Array.from({ length: n }, someone))];
  // 5,000 pictures: mostly a few people, and a run of great gatherings with 200 named and marked in each
  const media: Media[] = Array.from({ length: 5000 }, (_, i) => ({ id: `an-invented-picture-with-a-long-file-name-${i}`, file: `p/${i}.jpg`, w: 1600, h: 1200, kind: i % 5 ? 'portrait' : 'group', caption: `At the invented reunion by the river, number ${i} of the summer album`, year: 1900 + (i % 120), credit: 'The invented family', people: some(i >= 1000 && i < 1200 ? 200 : 1 + (i % 6)) }));
  const tags = new Map<string, MediaTag[]>(media.map((m) => [m.id, (m.people as string[]).map((personId, position): MediaTag => ({ personId, region: { x: 0.123456, y: 0.234567, w: 0.111111, h: 0.111111 }, label: null, order: position, listed: true, position }))]));
  const place = (i: number) => ({ name: `Invented Town ${i}, Somewhere County, England`, cc: 'GB', rg: 'ENG' });
  // 3,000 journeys, the first of them with as many travellers as one may have
  const journeys: Journey[] = Array.from({ length: 3000 }, (_, i) => ({
    id: `invented-journey-${i}`, title: `An invented household moves, number ${i}`, kind: 'relocation', from: place(i), to: place(i + 1), depart: { date: `about ${1700 + (i % 300)}`, year: 1700 + (i % 300) }, arrive: { date: '', year: null }, means: 'ship', vessel: 'The Invented Star', route: '', summary: '', grade: 'probable', evidence: '', event: '',
    stops: [], people: some(i < 100 ? 400 : 1 + (i % 8)).map((id) => ({ id, role: 'traveller' as const, age: '', note: '', grade: '' })), src: [], media: [], places_to_visit: [], stories: [], origin: 'import',
  }));
  const homes = new Map<string, Home[]>(Array.from({ length: 20_000 }, (_, i) => [`invented-family-person-${i}`, [{ year: 1950, endYear: null, place: `Invented Village ${i % 9000}, Nowhere, England`, cc: 'GB', rg: 'ENG', lat: null, lon: null, basis: 'home' } as Home]]));
  const snap = buildSnapshot({ meta: {}, people, sources: [], media, stories: [] } as RawData, [], 'e', { tags, journeys, homes });
  const me = viewerOf(snap, `invented-family-person-${N - 1}`)!;
  const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
  const ask: PictureAsk = { person: null, ancestors: null, kind: '', q: '', ids: null, all: false, first: [], profile: false, keep: '' };

  it('pictures: a page at the most it can hold, and the pages of the gatherings join to the list', () => {
    const list = listPictures(snap, ask);
    expect(list).toHaveLength(5000);
    let largest = 0;
    const joined: string[] = [];
    let short = 0;
    for (let offset = 0; offset < list.length; ) {
      const page = picturesPage(snap, list, { offset, limit: PICTURES_MAX_LIMIT, around: '' }, me);
      expect(page.pictures.length).toBeGreaterThan(0);
      if (page.pictures.length < PICTURES_MAX_LIMIT && offset + page.pictures.length < list.length) short++;
      largest = Math.max(largest, bytes({ rev: 1, as: me.id, ...page }));
      joined.push(...page.pictures.map((m) => m.id));
      offset += page.pictures.length;
    }
    expect(largest).toBeLessThan(1_000_000);
    expect(short).toBeGreaterThan(0);
    expect(joined).toEqual(list.map((m) => m.id));
    // a picture far into a cut-short page is still in the page asked for by it
    for (const i of [1150, 1199, 4999]) {
      const page = picturesPage(snap, list, { offset: null, limit: PICTURES_MAX_LIMIT, around: list[i]!.id }, me);
      expect(page.pictures.map((m) => m.id)).toContain(list[i]!.id);
      expect(page.pictures[0]!.id).toBe(list[page.offset]!.id);
    }
  }, 120_000);

  it('namesakes, places and journeys at the most they can hold', () => {
    const names = [snap.index.light[0]!.name, snap.index.light[N - 1]!.name];
    const places = placesLike(snap, { q: '', cc: '', rg: '', limit: PLACES_MAX_LIMIT });
    expect(places.places).toHaveLength(PLACES_MAX_LIMIT);
    const all = listJourneys(snap);
    const sizes = {
      namesakes: Math.max(...names.map((n) => bytes(namesakesOf(snap, n, NAMESAKES_MAX_LIMIT, new Set(), me)))),
      places: bytes(places),
      journeys: 0,
    };
    const joined: string[] = [];
    for (let offset = 0; offset < all.length; ) {
      const page = journeyPage(snap, all, { family: false, leads: false, q: '', offset, limit: JOURNEYS_MAX_LIMIT }, me.id, me);
      expect(page.journeys.length).toBeGreaterThan(0);
      sizes.journeys = Math.max(sizes.journeys, bytes(page));
      joined.push(...page.journeys.map((j) => j.id));
      offset += page.journeys.length;
    }
    expect(joined).toEqual(all.map((j) => j.id));
    expect(namesakesOf(snap, names[0]!, NAMESAKES_MAX_LIMIT, new Set(), me).people).toHaveLength(NAMESAKES_MAX_LIMIT);
    for (const [name, size] of Object.entries(sizes)) expect(size, name).toBeLessThan(1_000_000);
  }, 120_000);
});
