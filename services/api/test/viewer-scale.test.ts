/**
 * What the views of a large family cost: how much memory the kept ones hold, and how much the routes that send
 * people a few at a time ever send at once. 50,000 invented people.
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { relativeView, viewerOf } from '../src/core/relative';
import { buildSnapshot } from '../src/core/snapshot';
import { search } from '../src/core/tree';
import type { Person, RawData } from '../src/core/types';
import { ANCESTORS_MAX_LIMIT, HOME_MAX_LINE, HOME_MAX_PEOPLE, PEOPLE_MAX_BYTES, PEOPLE_MAX_WORDS, ancestorsPage, ancestryOf, closeFamily, findPeople, homeView, personViews, tieBetween } from '../src/core/viewer';
import type { AncestorsPage } from '../src/core/viewer';
import { inventedTree } from './invented';

setFlagsFromString('--expose_gc');
const gc = runInNewContext('gc') as () => void;
/** Bytes held now, the typed arrays' own store included. */
function held(): number {
  gc();
  gc();
  const m = process.memoryUsage();
  return m.heapUsed + m.arrayBuffers;
}

describe('at 50,000 invented people', () => {
  const N = 50_000;
  // ids as long as real ones are
  const people = JSON.parse(JSON.stringify(inventedTree(N, 25)).replaceAll('"person-', '"invented-family-person-')) as Person[];
  const snap = buildSnapshot({ meta: {}, people, sources: [], media: [], stories: [] } as RawData, [], 'e');
  const { index } = snap;
  /** People of the last ten generations, with thousands of ancestors each. */
  const from = Array.from({ length: 20 }, (_, k) => `invented-family-person-${N - 1 - k * 999}`);
  const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

  it('a view keeps under 1 MB, with everything it works out later', () => {
    // what the first view makes for the whole record is not the view's own
    viewerOf(snap, 'invented-family-person-0');
    const before = held();
    for (const id of from) {
      const me = viewerOf(snap, id)!;
      me.order();
      me.genAt(0);
      me.ahnAt(0);
      me.generationUp(0, true);
    }
    const each = (held() - before) / from.length;
    expect(each).toBeLessThan(1_000_000);
    expect(viewerOf(snap, from[0])).toBe(viewerOf(snap, from[0]));
    // and it still says it all
    const whole = JSON.parse(relativeView(snap, from[0])!.body);
    expect(whole.count).toBe(Object.keys(whole.people).length);
    expect(whole.count).toBeGreaterThan(5_000);
    expect(whole.people[from[0]]).toEqual({ gen: 0, label: 'Starting person', side: 'r', proven: true });
  }, 120_000);

  it('no answer about people is over 1 MB at the most it can hold', () => {
    const me = viewerOf(snap, from[0])!;
    const oldest = Array.from({ length: PEOPLE_MAX_WORDS }, (_, i) => `invented-family-person-${i}`);
    // a page of the longest list ends where it is full, and the pages still join to all of it
    const all = ancestryOf(index, from[0]).leads;
    const joined: string[] = [];
    let ancestors = 0;
    for (let after: string | null = ''; after !== null; ) {
      const page: AncestorsPage = ancestorsPage(snap, from[0], { leads: true, after, limit: ANCESTORS_MAX_LIMIT }, me)!;
      expect(page.people.map((p) => p.id)).toEqual(page.ancestors.map((a) => a.id));
      joined.push(...page.people.map((p) => p.id));
      ancestors = Math.max(ancestors, bytes(page));
      after = page.next;
    }
    expect(all.length).toBeGreaterThan(10_000);
    expect(joined).toEqual(all.map((a) => a.id));
    // the largest Home there is to find among them: many descendants, or many ancestors
    const homes = [...from.slice(0, 5), ...Array.from({ length: 15 }, (_, k) => `invented-family-person-${k * 2997}`)].map((id) => homeView(snap, viewerOf(snap, id)!));
    for (const h of homes) {
      expect(h.people.length).toBeLessThanOrEqual(HOME_MAX_PEOPLE);
      expect(h.line.length).toBeLessThanOrEqual(HOME_MAX_LINE);
    }
    const found = search(index, { q: '', limit: 500, from: me }).people.map((p) => index.pos.get(p.id) as number);
    const far = index.pos.get('invented-family-person-49000') as number;
    const tied = tieBetween(index, far, index.pos.get(from[0]) as number);
    const sizes = {
      people: bytes(findPeople(snap, oldest, me)),
      ancestors,
      home: Math.max(...homes.map(bytes)),
      // the most a Home may hold beside its people
      homeLine: PEOPLE_MAX_BYTES + bytes(all.slice(0, HOME_MAX_LINE).map((a) => a.ahn)),
      search: bytes(personViews(snap, found, me)),
      page: bytes(personViews(snap, [...closeFamily(index, far), ...(tied?.people ?? [])], me)),
    };
    for (const [name, size] of Object.entries(sizes)) expect(size, name).toBeLessThan(1_000_000);
  }, 120_000);
});
