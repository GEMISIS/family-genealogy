/** What "Places and times" costs for a large family: 50,000 invented people over several centuries, two dated homes each, in many regions. */
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { FAMILY_TOP_MAX, familyAt, familyEventsPage, familyHomes, familyInTime, familyJourneys, familyPlaces } from '../src/core/family';
import type { Journey } from '../src/core/journeys';
import { viewerOf } from '../src/core/relative';
import { buildSnapshot } from '../src/core/snapshot';
import type { RawData } from '../src/core/types';
import { PEOPLE_MAX_BYTES } from '../src/core/viewer';
import type { Home } from '../src/db/tree-store';
import { inventedTree, seeded } from './invented';

const REGIONS: [string, string][] = [...['OH', 'PA', 'VA', 'NY', 'KY', 'VT', 'WI', 'IA', 'MA', 'CT', 'MD', 'NC', 'SC', 'GA', 'TN', 'IL', 'IN', 'MO', 'KS', 'CA'].map((r): [string, string] => ['US', r]), ['GB', 'ENG'], ['GB', 'SCT'], ['GB', 'WLS'], ['DE', 'HE'], ['DE', 'NI'], ['DE', 'BY'], ['DE', 'SN'], ['NL', 'FR'], ['NL', 'ZH'], ['IE', ''], ['SE', ''], ['NO', ''], ['CH', 'BE'], ['FR', ''], ['CA', 'ON']];

describe('at 50,000 invented people', () => {
  const rnd = seeded(3);
  const pick = <T>(l: readonly T[]): T => l[Math.floor(rnd() * l.length)] as T;
  const people = inventedTree(50_000, 25);
  const homes = new Map<string, Home[]>();
  for (const p of people) {
    const [cc, rg] = pick(REGIONS);
    const year = Number((p.years ?? '').slice(0, 4));
    p.born = { ...p.born, cc, rg, then: `Old ${cc}${rg} ${Math.floor(year / 60)}` };
    homes.set(p.id, [20, 40].map((n): Home => { const [c, r] = pick(REGIONS); return { year: year + n + Math.floor(rnd() * 9), endYear: null, place: `Town ${Math.floor(rnd() * 3000)}`, cc: c, rg: r, lat: rnd() < 0.5 ? null : 30 + Math.floor(rnd() * 3000) / 100, lon: -90, basis: rnd() < 0.3 ? 'census' : 'home' }; }));
  }
  const place = { name: 'Harwell, Ohio', cc: 'US', rg: 'OH' };
  const journeys = Array.from({ length: 6000 }, (_, i): Journey => ({ id: `j-${i}`, title: `The household numbered ${i} moves`, kind: 'migration', from: place, to: { ...place, name: 'Millbrook, Ohio' }, depart: { date: '1850', year: 1850 }, arrive: { date: '', year: null }, means: 'wagon', vessel: '', route: '', summary: '', grade: 'confirmed', evidence: '', event: '', stops: [], people: [{ id: people[i * 8].id, role: 'head', age: '', note: '', grade: '' }], src: [], media: [], places_to_visit: [], stories: [], origin: 'import' }));
  const snap = buildSnapshot({ meta: {}, people, sources: [], media: [], stories: [] } as RawData, [], 'e', { homes, journeys });
  const size = (v: unknown) => JSON.stringify(v).length;

  it('each answer stays far under what one request may carry, and all the years come in one', () => {
    const as = 'person-49000';
    const me = viewerOf(snap, as);
    const t0 = performance.now();
    const f = familyInTime(snap, as, 2026);
    const places = familyPlaces(snap, f, me);
    const t1 = performance.now();
    const at = { places: size(places), zipped: gzipSync(JSON.stringify(places)).length, homes: size(familyHomes(f)), journeys: size(familyJourneys(snap, f)) };
    const ms = [t1 - t0, performance.now() - t1].map(Math.round);
    const here = familyAt(snap, f, new Set(['US/OH']), 1950, { offset: 0, limit: 40 }, me);
    const events = familyEventsPage(snap, f, { spans: Array.from({ length: 12 }, (_, i) => [1850 + i * 10, 1859 + i * 10] as const), leads: true, top: FAMILY_TOP_MAX, offset: 0, limit: 200 }, me);
    const page = familyEventsPage(snap, f, { spans: [[1900, 1909]], leads: true, top: 0, offset: 0, limit: 200 }, me);
    if (process.env.FH_SHOW) console.log(f.family.lives.length, at, ms, size(here), size(events), size(page));
    expect(f.family.lives.length).toBeGreaterThan(20_000);
    for (const n of [at.places, at.homes, at.journeys, size(here), size(events), size(page)]) expect(n).toBeLessThan(PEOPLE_MAX_BYTES * 1.1);
    expect(here.here.length).toBe(40);
    expect(here.total).toBeGreaterThan(40);
    expect(page.spans[0].events.length).toBe(200);
  }, 120_000);
});
