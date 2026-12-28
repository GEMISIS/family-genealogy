/* npx tsx --test web/src/family-time.test.ts   (the family through the years: web/src/family-time.ts, family-table.ts)

   The numbers of every year are sent as changes and read back: here they are held against the plain rule, a walk over
   everyone for each year, on an invented family of some hundreds. Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import { familyTable } from './family-table.ts';
import type { Group } from './family-table.ts';
import { LIVED_FIRST, bornYear, eventsAsked, eventsOf, familyOfPlacings, homeRows, homesOf, journeysOf, kinInWars, livedPeople, mapKnows, partyOf, peopleAt, placesOf, placing, thenRuns, yearsOf } from './family-time.ts';
import type { Home, Life, Placeable, Travel } from './family-time.ts';
import { US_STATES } from './place-text.ts';
import { decadesOf, stayAt } from './timeline-data.ts';
import type { ServiceEntry } from './types.ts';

const NOW = 2026;
/* numbers from 0 up to 1, the same on every run */
function seeded(seed: number): () => number { let s = seed; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; }
const rnd = seeded(41), pick = <T>(l: readonly T[]): T => l[Math.floor(rnd() * l.length)];
const PLACES: [string, string][] = [['US', 'OH'], ['US', 'PA'], ['US', ''], ['DE', 'HE'], ['DE', 'BY'], ['IE', ''], ['', '']];
const people: Placeable[] = [], homes: Record<string, Home[]> = {};
for (let i = 0; i < 700; i++) {
  const [cc, rg] = pick(PLACES), id = 'person-' + i, year = 1700 + Math.floor(rnd() * 325), living = year > 1930 && rnd() < 0.7, dated = rnd() < 0.93;
  const p: Placeable = { id, name: pick(['Gus', 'Ivy', 'Kit', 'Mia']) + ' ' + pick(['Alder', 'Linden', 'Voss']), spouses: [], parents: [] };
  if (dated) p.born = { d: String(year) };
  if (cc) { p.bc = cc; if (rg) p.br = rg; p.bp = 'Harwell'; if (rnd() < 0.5) p.bt = 'Old ' + cc + ' ' + Math.floor(year / 40); if (rnd() < 0.2) p.bq = 'guess'; }
  if (living) p.living = 1; else if (rnd() < 0.7) p.died = { d: String(year + Math.floor(rnd() * 90)) };
  if (rnd() < 0.03) p.status = 'lead';
  people.push(p);
  const list: Home[] = [];
  /* a home older than the birth, two of one year, and one after the death are among them */
  for (let n = Math.floor(rnd() * 4); n > 0; n--) { const [c, r] = pick(PLACES); list.push({ year: year - 3 + Math.floor(rnd() * 80), endYear: rnd() < 0.3 ? year + 90 : null, place: 'Millbrook, Somewhere', cc: c, rg: r, lat: rnd() < 0.3 ? 40.123 : null, lon: -82.456, basis: rnd() < 0.4 ? 'census' : 'home' }); }
  if (list.length) homes[id] = list.sort((a, b) => a.year - b.year);
}
const family = familyOfPlacings(people.map((p) => placing(p, homes[p.id], NOW)), NOW);
const sent = placesOf(family, [], { then: thenRuns(people), names: {} });
/* as it arrives: written out and read again */
const table = familyTable(JSON.parse(JSON.stringify(sent)) as typeof sent);

const keyOf = (g: Omit<Group, 'n'>): string => [g.cc, g.rg, g.basis, g.census, g.guess, g.assumed].join('|');
function plainly(rows: Life[], year: number): Record<string, number> {
  const out: Record<string, number> = {};
  rows.forEach((l) => { const s = stayAt(l, year), k = keyOf({ cc: s.cc, rg: s.rg, basis: s.basis, census: s.basis === 'census' ? s.year ?? 0 : 0, guess: s.basis === 'born' && l.p.bq === 'guess', assumed: l.assumed }); out[k] = (out[k] || 0) + 1; });
  return out;
}

test('every year read out of the changes is the family as it was that year', () => {
  for (let y = 1690; y <= NOW; y++) assert.deepEqual(Object.fromEntries(table.at(y).map((g) => [keyOf(g), g.n])), plainly(family.lives.filter((l) => l.born <= y && y <= l.until), y), String(y));
  assert.deepEqual(Object.fromEntries(table.present.map((g) => [keyOf(g), g.n])), plainly(family.present, NOW));
  assert.ok(family.present.length > 3 && family.undated > family.present.length);
  assert.equal(sent.first, Math.min(...family.lives.map((l) => l.born)));
  assert.deepEqual(yearsOf([1700, 1, 5, -1, 20, 2]), [1700, 1, 1705, -1, 1725, 2]);
});

test('a stretch of years: everyone alive in it, each where they were as it began or at their birth', () => {
  const all = family.lives.concat(family.present);
  for (let n = 0; n < 300; n++) {
    const from = 1690 + Math.floor(rnd() * 337), to = Math.min(2030, from + Math.floor(rnd() * 90)), by: Record<string, number> = {};
    const there = all.filter((l) => l.born <= to && l.until >= from);
    there.forEach((l) => { const s = stayAt(l, Math.max(from, l.born)); if (s.cc) by[s.cc + '/' + s.rg] = (by[s.cc + '/' + s.rg] || 0) + 1; });
    const got = table.whereIn(from, to);
    assert.equal(got.alive, there.length, from + '-' + to);
    assert.deepEqual(Object.fromEntries(got.places.map((w) => [w.cc + '/' + w.rg, w.n])), by, from + '-' + to);
    assert.deepEqual(got.places.map((w) => w.n), got.places.map((w) => w.n).sort((a, b) => b - a));
  }
});

test('what a place was called then: the birth nearest the year says, within twenty years', () => {
  const plain = (cc: string, rg: string, year: number): string => {
    const list = people.filter((p) => p.bc === cc && (p.br || '') === rg && p.bt && bornYear(p) !== null).map((p): [number, string] => [bornYear(p) as number, p.bt as string]).sort((a, b) => a[0] - b[0]);
    let best = '', gap = 21;
    list.forEach((e) => { const d = Math.abs(e[0] - year); if (d < gap) { gap = d; best = e[1]; } });
    return best;
  };
  for (const [cc, rg] of PLACES) for (let y = 1660; y <= 2050; y++) assert.equal(table.then(cc, rg, y), cc ? plain(cc, rg, y) : '', cc + rg + y);
});

test('the people at a place: as many as the numbers say, by what places them there, the oldest first', () => {
  for (const y of [1750, 1822, 1901, NOW]) for (const codes of [['US/OH'], ['DE/HE', 'DE/BY'], ['IE/']]) {
    const here = peopleAt(family, new Set(codes), y), count = table.at(y).concat(y === NOW ? table.present : []).filter((g) => codes.includes(g.cc + '/' + g.rg));
    (['home', 'census', 'born'] as const).forEach((b) => { assert.equal(here.filter((x) => x.basis === b).length, count.filter((g) => g.basis === b).reduce((t, g) => t + g.n, 0)); });
    assert.deepEqual(here.map((x) => x.basis), here.map((x) => x.basis).sort((a, b) => ['home', 'census', 'born'].indexOf(a) - ['home', 'census', 'born'].indexOf(b)));
    assert.equal(here.filter((x) => x.assumed).length, count.filter((g) => g.assumed).reduce((t, g) => t + g.n, 0));
  }
});

test('every place lived in: counts, years, and the names a page at a time; a region with no point of its own goes with its country', () => {
  const P = (id: string, o: Partial<Placeable> = {}): Placeable => ({ id, name: id, spouses: [], ...o });
  const at = (year: number, place: string, cc: string, rg: string, lat: number | null = null): Home => ({ year, endYear: null, place, cc, rg, lat, lon: lat === null ? null : -80, basis: 'home' });
  const who = [P('gus', { born: { d: '1950' }, living: 1, bc: 'DE', br: 'BY' }), P('ivy', { born: { d: '1890' }, died: { d: '1960' }, bc: 'DE', br: 'HE' }), P('kit', { born: { d: '1880' }, died: { d: '1950' }, bc: 'DE', br: 'SN' }), P('mia', { born: { d: '1900' }, bc: 'US', br: 'OH', bq: 'guess' }), P('val', { status: 'lead', bc: 'IE' }), P('tom', { living: 1 })];
  const on: Record<string, Home[]> = { gus: [at(1980, 'Harwell, Ohio', 'US', 'OH', 40.004), at(2001, 'Harwell, Ohio', 'US', 'OH', 40.001)], ivy: [at(1920, 'Harwell, Ohio', 'US', 'OH', 40)] };
  const move: Travel = { id: 'j', title: 'A move', kind: 'migration', from: { name: 'Tarrow, Vermont', cc: 'US', rg: 'VT' }, to: { name: 'Harwell, Ohio', cc: 'US', rg: 'OH', lat: 40, lon: -80 }, depart: { year: 1930 }, arrive: { year: null }, means: 'wagon', grade: 'confirmed', people: ['mia', 'val'] };
  const h = homesOf(who, null, (id) => on[id], [move, { ...move, id: 'k', grade: 'lead', people: ['kit'] }]), rows = homeRows(h, 10);
  assert.deepEqual([rows.living, rows.placed, rows.total], [2, 1, 4]);
  assert.deepEqual(rows.homes, [
    ['r:DE/', 'DE', '', '', 0, 2, 1880, 1950], ['r:DE/HE', 'DE', 'HE', '', 0, 1, 1890, 1890], ['r:US/VT', 'US', 'VT', '', 0, 1, 1930, 1930], ['x:-80.00,40.00', 'US', 'OH', 'Harwell, Ohio', 1, 2, 1920, 1930],
  ]);
  assert.deepEqual(livedPeople(h, 'x:-80.00,40.00'), [{ id: 'gus', now: true }, { id: 'ivy', from: 1920, to: 1920 }, { id: 'mia', from: 1930, to: 1930 }]);
  assert.deepEqual(livedPeople(h, 'r:FR/'), []);
  assert.deepEqual(homeRows(h, 2).homes.map((r) => r[0]), ['r:DE/', 'x:-80.00,40.00'], 'when there are too many: where somebody lives now, then the most lived in');
  /* the first of both lists come first, however long the other is */
  const many = homesOf(Array.from({ length: 60 }, (_, i) => P('p' + i, i % 2 ? { living: 1 } : {})), null, () => [at(1980, 'Harwell, Ohio', 'US', 'OH', 40)], []), names = livedPeople(many, 'x:-80.00,40.00');
  assert.deepEqual(names.slice(0, 2 * LIVED_FIRST + 1).map((x) => !!x.now), [...Array<boolean>(LIVED_FIRST).fill(true), ...Array<boolean>(LIVED_FIRST).fill(false), true]);
  assert.equal(new Set(names.map((x) => x.id)).size, 60);
});

test('the regions said to have a point of their own are those the globe can place', () => {
  const topo = JSON.parse(readFileSync(new URL('../geo/states-10m.json', import.meta.url), 'utf8')) as Topology, drawn = new Set(feature(topo, topo.objects.states as GeometryCollection<{ name: string }>).features.map((f) => f.properties.name));
  US_STATES.forEach(([code, name]) => { assert.ok(mapKnows('US', code) && drawn.has(name), name); });
  assert.ok(mapKnows('DE', 'HE') && !mapKnows('DE', 'SN') && !mapKnows('US', 'ZZ') && !mapKnows('IE', ''));
});

test('the events: counted by year with the unproven journeys apart, and asked for by decade or a page at a time', () => {
  const P = (id: string, o: Partial<Placeable>): Placeable => ({ id, name: id, spouses: [], ...o }), who = [P('gus', { born: { d: '1861' }, died: { d: '1899' }, spouses: [{ id: 'ivy', m: '1885' }] }), P('ivy', { born: { d: '1862' }, died: { d: '1868' } }), P('val', { status: 'lead' })];
  const trip = (id: string, year: number, grade: string, people: string[]): Travel => ({ id, title: id, kind: 'voyage', from: null, to: null, depart: { year }, arrive: { year: null }, means: 'ship', grade, people });
  const all = [trip('a', 1866, 'confirmed', ['gus', 'ned']), trip('b', 1866, 'lead', ['ivy']), trip('c', 1866, 'confirmed', ['ned'])], mine = new Set(['gus', 'ivy', 'val']), ours = journeysOf(all, mine);
  assert.deepEqual(ours.map((j) => j.id), ['a', 'b']);
  assert.deepEqual(partyOf(ours[0], (id) => (id === 'ned' ? 'Ned Voss' : undefined)), { who: 'Ned Voss', n: 2 });
  const f = familyOfPlacings(who.map((p) => placing(p, undefined, NOW)), NOW), of = (id: string): Placeable | undefined => who.find((p) => p.id === id), events = eventsOf(f, of, mine, (id) => id === 'gus', ours);
  const t = familyTable(placesOf(f, events, { then: { names: [], at: [] }, names: {} }));
  assert.deepEqual(t.events.find((e) => e.year === 1866), { year: 1866, leads: 1, counts: { birth: 0, marriage: 0, move: 0, journey: 2, death: 0 } });
  assert.deepEqual(decadesOf(t.events, 1861, 1899).map((d) => [d.from, d.n]), [[1861, 5], [1880, 1], [1890, 1]]);
  const ask = { spans: [[1861, 1869], [1880, 1889]] as const, leads: false, top: 2, offset: 0, limit: 200 }, [sixties, eighties] = eventsAsked(events, ask);
  assert.deepEqual([sixties.total, sixties.events.map((e) => e.key), eighties.events.map((e) => e.who)], [4, ['b:gus', 'j:a'], [['gus', 'ivy']]]);
  assert.deepEqual(sixties.events[1].who, [], 'a journey is told by its own name');
  assert.deepEqual(eventsAsked(events, { ...ask, leads: true, top: 0, offset: 3, limit: 1 }).map((s) => [s.total, s.events.map((e) => e.key)]), [[5, ['j:b']]]);
  assert.equal(eventsAsked(events, { ...ask, not: 'journeys' })[0].total, 3);
  assert.equal(eventsAsked(events, { ...ask, not: 'family' })[0].total, 1);
});

test('who may have stood against a close relative: only where the records of a war name more than one side', () => {
  const e = (person: string, war: string, side: string): ServiceEntry => ({ id: person + war, person, name: person, war, side, grade: 'confirmed', src: [] }), parents: Record<string, string[]> = { gus: ['abe'], ned: ['abe'], kit: ['ned'], hal: ['tom'], sam: ['val'] };
  const of = (id: string): string[] => parents[id] || [];
  assert.deepEqual(kinInWars([e('gus', 'w', 'Union'), e('ned', 'w', 'Confederate'), e('hal', 'w', 'Union')], of).sort(), ['gus', 'ned']);
  assert.deepEqual(kinInWars([e('gus', 'w', 'Union'), e('ned', 'w', 'Union')], of), [], 'all on one side');
  assert.deepEqual(kinInWars([e('kit', 'w', 'Union'), { ...e('ned', 'v', 'Confederate'), also: ['w'] }], of).sort(), ['kit', 'ned'], 'a father and a child, one of them by a record of another war');
});
