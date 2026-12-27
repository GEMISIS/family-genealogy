/* npx tsx --test web/src/store-lookup.test.ts   (`store.namesakes` and `store.knownPlaces`: what is asked of the
   server, and what the read-only build answers from its files)

   Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { NamesakesAnswer } from './person-match.ts';
import type { KnownPlacesAnswer, KnownPlacesAsk } from './place-known.ts';

/* (the store itself is loaded by name below: its types would bring in those of every page) */
interface Store {
  namesakes(name: string, o?: { limit?: number; exclude?: readonly string[]; as?: string | null }): Promise<NamesakesAnswer>;
  knownPlaces(o?: KnownPlacesAsk): Promise<KnownPlacesAnswer>;
}

const FILES: Record<string, unknown> = {
  'people.json': [
    { id: 'gus', name: 'Gus Alder', gen: 0, side: 'r', parents: ['abe', 'ivy'], spouses: [], born: { d: '1950', p: 'Millbrook, Ohio', cc: 'US', rg: 'OH' } },
    { id: 'abe', name: 'Abe Alder', gen: 1, parents: [], spouses: [], aka: ['Gus “Abe” Alder'], born: { d: '1920', p: 'York, England', cc: 'GB', rg: 'ENG' } },
    { id: 'ivy', name: 'Ivy Alder', gen: 1, parents: [], spouses: [], aka: ['Ivy Linden'], born: { d: '1922', p: 'Millbrook, Ohio', cc: 'US', rg: 'OH' } },
    { id: 'val', name: 'Gus Quentin Alder', parents: ['ned'], spouses: [] }, { id: 'ned', name: 'Ned Alder', parents: [], spouses: [] },
  ],
  'sources.json': [], 'media.json': [], 'stories.json': [], 'meta.json': {},
  'homes.json': { homes: { gus: [{ year: 1970, place: 'Tarrow, Oregon', cc: 'US', rg: 'OR', lat: null, lon: null, basis: 'home' }] } },
  'journeys.json': { journeys: [] },
};
/* the smallest page the modules can be loaded in; `asked` keeps the addresses fetched */
const asked: string[] = [];
let answer: unknown = {};
async function loadStore(mode: 'api' | 'static'): Promise<Store> {
  const el = new Proxy(function () { /* any element */ }, { get: (_t, k): unknown => (k === 'innerHTML' || k === 'textContent' ? '' : k === Symbol.toPrimitive ? () => '' : el), set: () => true, apply: () => el, construct: () => el as object }) as unknown;
  const at = { pathname: '/', search: '', hash: '', origin: 'http://localhost', href: 'http://localhost/' };
  const g = globalThis as Record<string, unknown>;
  Object.assign(g, {
    window: Object.assign(Object.create(null) as object, { FH: { mode }, addEventListener: () => undefined, matchMedia: () => ({ matches: false, addEventListener: () => undefined }), location: at }),
    document: { baseURI: 'http://localhost/', getElementById: () => el, querySelector: () => el, querySelectorAll: () => [], addEventListener: () => undefined, createElement: () => el, body: el, documentElement: el, head: el },
    location: at, history: { state: null, replaceState: () => undefined }, addEventListener: () => undefined, MutationObserver: class { observe(): void { /* nothing is drawn */ } },
    fetch: async (url: string) => { asked.push(url); const f = FILES[url.replace(/^.*data\//, '')]; return new Response(JSON.stringify(mode === 'static' ? f : answer), { status: mode === 'static' && f === undefined ? 404 : 200 }); },
  });
  /* the store reads the mode as it loads: it is loaded once for each */
  const core = './core.ts';
  ((await import(core)) as { FH: { mode: string } }).FH.mode = mode;
  return ((await import('./store.ts?' + mode)) as { store: Store }).store;
}

test('online the server is asked, in the page’s own words', async () => {
  const store = await loadStore('api');
  answer = { rev: 3, as: 'gus', people: [], whole: [], also: {}, cast: [] };
  await store.namesakes('Gus  Alder', { limit: 4, exclude: ['abe', 'ivy'], as: 'kit' });
  await store.namesakes('Zoë O’Dell');
  assert.deepEqual(asked.splice(0), ['/api/namesakes?name=Gus%20%20Alder&limit=4&exclude=abe%2Civy&as=kit', '/api/namesakes?name=Zo%C3%AB%20O%E2%80%99Dell']);
  /* one word, a title and one word, or more than any form takes: nobody, and nobody is asked */
  for (const name of ['', 'Gus', 'Dr. Gus', 'x '.repeat(101)]) assert.deepEqual((await store.namesakes(name)).people, []);
  assert.deepEqual(asked, []);
  answer = { rev: 3, countries: [['US', 4]], places: [] };
  assert.deepEqual((await store.knownPlaces({ cc: 'US', rg: 'OH', q: 'mill', limit: 300 })).countries, [['US', 4]]);
  await store.knownPlaces();
  assert.deepEqual(asked.splice(0), ['/api/places/known?q=mill&cc=US&rg=OH&limit=300', '/api/places/known']);
});

test('the read-only build gives the same answers from its files', async () => {
  const store = await loadStore('static');
  const r = await store.namesakes('gus ALDER');
  /* his own name whole, then another name whole, then the same first and last word */
  assert.deepEqual(r.people.map((p) => p.id), ['gus', 'abe', 'val']);
  assert.deepEqual([r.whole, r.also, r.cast.map((p) => p.id)], [['gus', 'abe'], { abe: 'Gus “Abe” Alder' }, ['ivy', 'ned']]);
  assert.deepEqual((await store.namesakes('Gus Alder', { exclude: ['gus'], limit: 1 })).people.map((p) => p.id), ['abe']);
  assert.deepEqual((await store.namesakes('Ivy Linden')).also, { ivy: 'Ivy Linden' });
  assert.deepEqual((await store.namesakes('Nobody Atall')).people, []);
  const p = await store.knownPlaces({ cc: 'US' });
  assert.deepEqual(p.countries.map((c) => c[0]), ['US', 'GB']);
  assert.deepEqual(p.places.map((x) => x.name), ['Millbrook, Ohio', 'Tarrow, Oregon']);
  assert.deepEqual((await store.knownPlaces({ cc: 'US', q: 'tar' })).places.map((x) => x.name), ['Tarrow, Oregon']);
  assert.deepEqual((await store.knownPlaces({ rg: 'ENG', cc: 'GB', limit: 1 })).places.map((x) => x.name), ['York, England']);
});
