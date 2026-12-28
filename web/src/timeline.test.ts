/* npx tsx --test web/src/timeline.test.ts   (the timeline under the globe of Places and times: web/src/timeline-data.ts)

   Every person and place here is invented or general geography. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ERAS, MAJOR, busiest, chooseMarks, decadesOf, diedYear, entriesFor, eraAt, erasFor, familyEvents, familyLine, firstRows, inEra, journeysIn, listWords, marriagePlace, sidesOf, stayAt, yearsSaid,
} from './timeline-data.ts';
import { familyTable } from './family-table.ts';
import { placesOf } from './family-time.ts';
import type { Life } from './family-time.ts';
import { balanceLine, battlesNamed, conflictOfWar, fateOf, matchSide, oppositePairs, pairWords, serviceShort, sidesView, sidesWritten } from './timeline-data.ts';
import type { FamEvent, JourneyLite, Mark, MarkEvent, TLLife, Where, YearCounts } from './timeline-data.ts';
type JourneyBrief = JourneyLite & Record<string, unknown>;
import type { ServiceEntry, War } from './types.ts';

function life(id: string, born: number, until: number, extra: Partial<TLLife['p']> = {}, stays: TLLife['stays'] = []): TLLife {
  return { p: { id, name: id, spouses: [], ...extra }, born, until, stays: [{ from: born, cc: extra.bc || '', rg: extra.br || '', basis: 'born' }, ...stays] };
}
/* the family's numbers, as the page has them */
function whereIn(lives: TLLife[], from: number, to: number): { alive: number; places: Where[] } { return familyTable(placesOf({ now: 2026, lives: lives.map((l): Life => ({ ...l, assumed: false })), present: [], undated: 0 }, [], { then: { names: [], at: [] }, names: {} })).whereIn(from, to); }
const NAMES: Record<string, string> = { 'US/OH': 'Ohio', 'US/PA': 'Pennsylvania', 'US/VA': 'Virginia', 'US/WA': 'Washington State', 'DE/': 'Germany', 'DE/HE': 'Hesse', 'US/': 'United States', 'GB/WLS': 'Wales' };
const nameOf = (cc: string, rg: string): string => NAMES[cc + '/' + rg] || cc;

test('eras: the fixed table runs without gaps, and is cut to the record', () => {
  for (let i = 1; i < ERAS.length; i++) assert.equal(ERAS[i].from, ERAS[i - 1].to + 1, ERAS[i].id + ' follows ' + ERAS[i - 1].id);
  const e = erasFor(1720, 2026);
  assert.deepEqual(e.map((x) => x.id), ['colonial', 'revolutions', 'emigration', 'civil-war', 'industry', 'world-wars', 'since-1945']);
  assert.equal(e[0].from, 1720);
  assert.equal(e[e.length - 1].to, 2026);
  assert.deepEqual(erasFor(1900, 1950).map((x) => [x.from, x.to]), [[1900, 1913], [1914, 1945], [1946, 1950]]);
  assert.ok(ERAS.every((x) => !/Washington/.test(x.title)));
});

test('eras: a year to its era and back', () => {
  const e = erasFor(1220, 2026);
  assert.equal(e[eraAt(e, 1220)].id, 'before-1600');
  assert.equal(e[eraAt(e, 1600)].id, 'colonial');
  assert.equal(e[eraAt(e, 1774)].id, 'colonial');
  assert.equal(e[eraAt(e, 1775)].id, 'revolutions');
  assert.equal(e[eraAt(e, 1863)].id, 'civil-war');
  assert.equal(e[eraAt(e, 1945)].id, 'world-wars');
  assert.equal(e[eraAt(e, 2026)].id, 'since-1945');
  assert.equal(eraAt(e, 900), 0, 'before the record: the first era');
  assert.equal(eraAt(e, 3000), e.length - 1);
  assert.equal(eraAt([], 1900), -1);
  /* every era's first year is in it (choosing an era sets the year to its start) */
  e.forEach((x, i) => { assert.equal(eraAt(e, x.from), i); assert.equal(eraAt(e, x.to), i); });
  assert.equal(yearsSaid(1861, 1865, 2026), '1861–1865');
  assert.equal(yearsSaid(1946, 2026, 2026), '1946 to today');
  assert.equal(yearsSaid(1918, 1918, 2026), '1918');
});

test('the family in time: alive, where, and the line about an event', () => {
  const L = [
    life('a', 1830, 1890, { bc: 'US', br: 'PA' }),
    life('b', 1835, 1870, { bc: 'DE', br: 'HE' }, [{ from: 1852, cc: 'US', rg: 'OH', basis: 'home', year: 1852 }]),
    life('c', 1840, 1910, { bc: 'US', br: 'VA' }),
    life('d', 1870, 1950, { bc: 'US', br: 'PA' }),
  ];
  assert.equal(stayAt(L[1], 1851).cc, 'DE');
  assert.equal(stayAt(L[1], 1852).rg, 'OH');
  const w = whereIn(L, 1861, 1865);
  assert.equal(w.alive, 3);
  assert.deepEqual(w.places.map((x) => x.rg), ['OH', 'PA', 'VA']);
  assert.equal(familyLine(w.alive, w.places, { cc: 'US', rg: null }, nameOf), '3 of the family were living in Ohio, Pennsylvania and 1 other place.');
  assert.equal(familyLine(w.alive, w.places, { cc: 'US', rg: 'VA' }, nameOf), '1 of the family was living in Virginia (3 alive in all).');
  assert.equal(familyLine(w.alive, w.places, { cc: 'DE', rg: null }, nameOf), 'None of the family is known to have been living there; 3 were alive elsewhere.');
  assert.match(familyLine(w.alive, w.places, { cc: null, rg: null }, nameOf), /^3 of the family were alive, most in Ohio, Pennsylvania and Virginia\.$/);
  assert.equal(familyLine(0, [], { cc: null, rg: null }, nameOf), 'Nobody in the family’s record was alive in these years.');
  /* two places in one state are one name; the state is never a bare "Washington" */
  const two = whereIn([life('e', 1900, 1960, { bc: 'US', br: 'PA' }), life('f', 1900, 1960, { bc: 'US', br: 'WA' })], 1910, 1910);
  assert.equal(familyLine(two.alive, two.places, { cc: 'US', rg: null }, nameOf), '2 of the family were living in Pennsylvania and Washington State.');
  assert.equal(listWords(['A']), 'A');
  assert.equal(listWords(['A', 'B']), 'A and B');
  assert.equal(listWords(['A', 'B', 'C']), 'A, B and C');
});

test('family events: births, marriages once, deaths, moves and journeys; leads and outsiders kept out', () => {
  const L = [
    life('tobias', 1850, 1920, { bc: 'DE', br: 'HE', bp: 'Kassel, Hesse, Germany', died: { d: '3 May 1920', p: 'Millbrook, Ohio' }, spouses: [{ id: 'clara', m: '14 Jun 1875, Millbrook, Ohio' }, { id: 'stranger', m: '1899, Elsewhere' }], gen: 2 },
      [{ from: 1872, cc: 'US', rg: 'OH', basis: 'home', year: 1872, town: 'Millbrook' }, { from: 1880, cc: 'US', rg: 'OH', basis: 'census', year: 1880, town: 'Millbrook' }, { from: 1885, cc: 'US', rg: 'OH', basis: 'home', year: 1885, town: 'Millbrook' }, { from: 1890, cc: 'US', rg: 'PA', basis: 'home', year: 1890, town: 'Harwell' }]),
    life('clara', 1855, 1930, { bc: 'US', br: 'OH', spouses: [{ id: 'tobias', m: '14 Jun 1875, Millbrook, Ohio' }] }),
  ];
  const journeys: JourneyBrief[] = [
    { id: 'j1', title: 'Crossing to America', kind: 'emigration', from: null, to: { name: 'Castle Point, New York', cc: 'US', rg: 'NY' }, via: [], depart: { year: 1871 }, arrive: { year: 1872 }, means: 'ship', vessel: '', grade: 'confirmed', people: ['tobias', 'stranger'], event: '' },
    { id: 'j2', title: 'A guessed trip', kind: 'other', from: null, to: null, via: [], depart: { year: 1900 }, arrive: { year: null }, means: 'unknown', vessel: '', grade: 'lead', people: ['tobias'], event: '' },
  ];
  const ok = (id: string): boolean => id === 'tobias' || id === 'clara';
  const ev = familyEvents(L, { ok, direct: (id) => id === 'tobias', journeys, leads: false });
  const kinds = ev.map((e) => e.kind + ':' + e.year);
  assert.deepEqual(kinds, ['birth:1850', 'birth:1855', 'journey:1871', 'move:1872', 'marriage:1875', 'move:1890', 'marriage:1899', 'death:1920']);
  const wed = ev.find((e) => e.kind === 'marriage' && e.year === 1875) as FamEvent;
  assert.deepEqual(wed.who.slice().sort(), ['clara', 'tobias'], 'one marriage for the two of them');
  assert.equal(wed.place, 'Millbrook, Ohio');
  assert.deepEqual((ev.find((e) => e.year === 1899) as FamEvent).who, ['tobias'], 'a spouse outside the family is not named');
  assert.deepEqual((ev.find((e) => e.kind === 'journey') as FamEvent).who, ['tobias']);
  assert.ok(!ev.some((e) => e.key === 'h:tobias:2'), 'a census is not a move');
  assert.ok(!ev.some((e) => e.key === 'h:tobias:3'), 'a home where they already were is not a move');
  assert.equal(ev.filter((e) => e.kind === 'journey').length, 1, 'a lead journey is left out');
  const withLeads = familyEvents(L, { ok, direct: () => false, journeys, leads: true });
  assert.equal(withLeads.filter((e) => e.kind === 'journey' && e.lead).length, 1, 'and shown, marked, with leads on');
  assert.equal(marriagePlace('Abt. 1850, Harwell, Pa. (license)'), 'Harwell, Pa.');
  assert.equal(marriagePlace('1946'), '');
  assert.equal(marriagePlace('1872 and 1880'), '');
  assert.equal(marriagePlace('1875 (1900 census: married 25 years); place not found'), '');
  assert.equal(marriagePlace('Abt. 1903 (eldest child born 1904), Millbrook'), 'Millbrook');
  assert.equal(marriagePlace('12 May 1850-1851 in Millbrook'), 'Millbrook');
  assert.equal(diedYear({ id: 'x', name: 'x', spouses: [], years: '1880 – 1950' }), 1950);
  assert.equal(diedYear({ id: 'x', name: 'x', spouses: [], years: 'b. 1961' }), null);
});

test('decades: grouped, cut to the era, counted; the busiest open; a long decade cut short sensibly', () => {
  const mk = (year: number, kind: FamEvent['kind'], direct = false, n = 0): FamEvent => ({ key: kind + year + ':' + n, kind, year, who: [], place: '', cc: '', rg: '', direct });
  const yc = (year: number, c: Partial<YearCounts['counts']>): YearCounts => ({ year, leads: 0, counts: { birth: 0, marriage: 0, move: 0, journey: 0, death: 0, ...c } });
  const d = decadesOf([yc(1858, { birth: 1 }), yc(1861, { birth: 1 }), yc(1862, { death: 1, marriage: 1 }), yc(1865, { move: 1 }), yc(1866, { birth: 1 })], 1861, 1865);
  assert.deepEqual(d, [{ from: 1861, to: 1865, n: 4, counts: { birth: 1, marriage: 1, death: 1, move: 1, journey: 0 } }]);
  const wide = decadesOf([yc(1801, { birth: 1 }), yc(1812, { birth: 1 }), yc(1813, { birth: 1 }), yc(1825, { birth: 3 }), yc(1833, {}), yc(1840, { birth: 1 })], 1800, 1849);
  assert.deepEqual(wide.map((x) => x.from), [1800, 1810, 1820, 1840], 'only decades with events');
  assert.deepEqual(Array.from(busiest(wide, 2)).sort(), [1810, 1820]);
  assert.deepEqual(Array.from(busiest(wide, 3)).sort(), [1800, 1810, 1820], 'the earlier of two alike');
  const many: FamEvent[] = [];
  for (let i = 0; i < 30; i++) many.push(mk(1880 + (i % 10), 'birth', false, i));
  many.push(mk(1889, 'journey', false, 99), mk(1881, 'death', true, 98));
  many.sort((a, b) => a.year - b.year);
  const first = firstRows(many, 5);
  assert.equal(first.length, 5);
  assert.ok(first.some((e) => e.kind === 'journey') && first.some((e) => e.direct), 'the direct line and journeys first');
  assert.deepEqual(first.map((e) => e.year), first.map((e) => e.year).slice().sort((a, b) => a - b), 'and back in year order');
  assert.equal(firstRows(many, 40).length, many.length);
});

test('the major rule: wars served in always; importance; where the family lived; a few at least; the rest are more', () => {
  const ev = (id: string, o: Partial<MarkEvent> = {}): MarkEvent => ({ id, title: id, kind: 'politics', from: 1860, to: 1860, country: 'US', region: null, importance: 1, ...o });
  const m = (e: MarkEvent, here: number, served = 0, alive = 50): Mark => ({ e, alive, here, served });
  const cands: Mark[] = [
    m(ev('civil-war', { kind: 'war', from: 1861, to: 1865, importance: 3, war: 'cw' }), 40, 12),
    m(ev('far-war', { kind: 'war', country: 'JP', importance: 3 }), 0),
    m(ev('world-flu', { kind: 'epidemic', country: null, importance: 3 }), 50),
    m(ev('state-law', { kind: 'law', region: 'PA', importance: 2 }), 5),
    m(ev('state-law-empty', { kind: 'law', region: 'TX', importance: 2 }), 0),
    m(ev('minor-1', { importance: 1 }), 30),
    m(ev('minor-2', { importance: 1, from: 1862 }), 30),
    m(ev('country-2', { importance: 2 }), 30),
  ];
  const r = chooseMarks(cands);
  assert.deepEqual(r.major.map((x) => x.e.id).sort(), ['civil-war', 'state-law', 'world-flu'].sort());
  assert.ok(!r.major.concat(r.more).some((x) => x.e.id === 'far-war' || x.e.id === 'state-law-empty'), 'events nowhere near the family are not told');
  assert.deepEqual(r.more.map((x) => x.e.id), ['country-2', 'minor-1', 'minor-2'], 'the rest, in year order (the more important first within a year)');
  /* the cap: the wars served in are kept beyond it */
  const lots: Mark[] = [];
  for (let i = 0; i < 10; i++) lots.push(m(ev('big-' + i, { importance: 3, from: 1900 + i }), 10));
  lots.push(m(ev('war-a', { kind: 'war', war: 'a', importance: 1 }), 0, 2));
  const capped = chooseMarks(lots);
  assert.equal(capped.major.length, MAJOR.max);
  assert.ok(capped.major.some((x) => x.e.id === 'war-a'));
  assert.equal(capped.more.length, 11 - MAJOR.max);
  /* a quiet era still sets out a few, by importance */
  const quiet = chooseMarks([m(ev('q1', { importance: 1 }), 3), m(ev('q2', { importance: 2 }), 3), m(ev('q3', { importance: 1, country: null }), 3), m(ev('q4', { importance: 1 }), 0)]);
  assert.equal(quiet.major.length, MAJOR.min);
  assert.ok(quiet.major.some((x) => x.e.id === 'q2'));
  assert.equal(quiet.more.length, 0);
  /* an event belongs to the era it began in; one that began before the record, to the first era */
  assert.ok(inEra({ from: 1861, to: 1865 }, { from: 1861, to: 1865 }, 1220));
  assert.ok(!inEra({ from: 1914, to: 1918 }, { from: 1866, to: 1913 }, 1220));
  assert.ok(inEra({ from: 1337, to: 1453 }, { from: 1400, to: 1599 }, 1400));
});

test('service: records by war and side, leads only when shown; journeys of the years', () => {
  const e = (id: string, o: Partial<ServiceEntry> = {}): ServiceEntry => ({ id, war: 'cw', name: id, grade: 'confirmed', src: [], ...o });
  const all = [e('a', { sg: 'union' }), e('b', { sg: 'confederate' }), e('c', { grade: 'lead', sg: 'union' }), e('d', { war: 'ww1', also: ['cw'] }), e('x', { war: 'ww1' })];
  assert.deepEqual(entriesFor(all, 'cw', false).map((x) => x.id), ['a', 'b', 'd']);
  assert.deepEqual(entriesFor(all, 'cw', true).map((x) => x.id), ['a', 'b', 'c', 'd']);
  const w: War = { id: 'cw', label: 'Civil War', from: 1861, to: 1865, count: 4, sides: [{ id: 'union', label: 'Served on the Union side', count: 2 }, { id: 'confederate', label: 'Served on the Confederate side', count: 1 }] };
  assert.deepEqual(sidesOf(w, entriesFor(all, 'cw', false)).map((g) => [g[0], g[1].length]), [['Served on the Union side', 1], ['Served on the Confederate side', 1], ['Side not recorded', 1]]);
  assert.deepEqual(sidesOf({ ...w, sides: undefined }, all.slice(0, 2)).map((g) => g[0]), ['']);
  const j = (id: string, a: number | null, b: number | null, grade = 'confirmed'): JourneyBrief => ({ id, title: id, kind: 'other', from: null, to: null, via: [], depart: { year: a }, arrive: { year: b }, means: 'unknown', vessel: '', grade, people: [], event: '' });
  const js = [j('left-in', 1860, 1861), j('arrived-in', 1855, 1862), j('outside', 1850, 1851), j('lead', 1862, null, 'lead'), j('nodate', null, null)];
  assert.deepEqual(journeysIn(js, 1861, 1865, false).map((x) => x.id), ['left-in', 'arrived-in']);
  assert.deepEqual(journeysIn(js, 1861, 1865, true).map((x) => x.id), ['left-in', 'arrived-in', 'lead']);
});

const CW = [{ id: 'acw-union', name: 'Union (United States)' }, { id: 'acw-confederate', name: 'Confederate States' }];
const rec = (id: string, o: Partial<ServiceEntry> = {}): ServiceEntry => ({ id, war: 'cw', name: id, grade: 'confirmed', src: [], ...o });

test('sides: grouped by the record of wars, changed sides counted once, no side kept, leads on and off', () => {
  const list = [
    rec('s1', { person: 'amos', side: 'Union', sg: 'union' }),
    rec('s2', { person: 'bert', side: 'Union', sg: 'union' }),
    rec('s3', { person: 'cal', side: 'Confederate', sg: 'confederate' }),
    rec('s4', { person: 'dan', side: 'Union', sg: 'union' }),
    rec('s5', { person: 'dan', side: 'Confederate', sg: 'confederate' }),
    rec('s6', { person: 'eli', side: 'Confederate, then Union', sg: 'both' }),
    rec('s7', { person: 'fay' }),
    rec('s8', { person: 'gus', side: 'Union', sg: 'union', grade: 'lead' }),
  ];
  const v = sidesView(list, CW, false);
  assert.deepEqual(v.cols.map((c) => [c.name, c.people, c.marker]), [['Union (United States)', 4, 0], ['Confederate States', 3, 1]]);
  assert.equal(v.unknown && v.unknown.people, 1);
  assert.equal(v.total, 6, 'dan and eli once each');
  assert.equal(v.both, 2);
  assert.equal(v.held, 1);
  const dan = v.cols.flatMap((c) => c.lines).filter((l) => l.who === 'dan');
  assert.deepEqual(dan.map((l) => l.turn), ['first', 'later']);
  assert.equal(dan[0].other, dan[1].key);
  assert.equal(dan[1].other, dan[0].key);
  const eli = v.cols.flatMap((c) => c.lines).filter((l) => l.who === 'eli');
  assert.equal(eli.length, 2);
  assert.deepEqual(eli.map((l) => l.turn).sort(), ['first', 'later']);
  assert.equal(balanceLine(v), 'The family fought on both sides: 4 for Union (United States) and 3 for Confederate States. 1 more with no side on record. 2 served on both sides, each counted once.');
  const on = sidesView(list, CW, true);
  assert.equal(on.cols[0].leads, 1);
  assert.equal(on.held, 0);
  assert.equal(on.cols[0].lines.find((l) => l.e.id === 's8')?.lead, true);
  /* a man on both sides by an unproven record: not counted as having served on both, told apart, only with leads on */
  const half = [rec('h1', { person: 'hal', side: 'Union', sg: 'union' }), rec('h2', { person: 'hal', side: 'Confederate', sg: 'confederate', grade: 'lead' })];
  assert.deepEqual([sidesView(half, CW, true).both, sidesView(half, CW, true).bothLeads], [0, 1]);
  assert.match(balanceLine(sidesView(half, CW, true)), /1 more is on both sides by an unproven record\.$/);
  assert.deepEqual([sidesView(half, CW, false).both, sidesView(half, CW, false).bothLeads], [0, 0]);
  assert.doesNotMatch(balanceLine(sidesView(half, CW, false)), /both/);
});

test('sides: one side is a single list; sides the record of wars does not know are not called opposing', () => {
  const ww = sidesView([rec('a', { side: 'United States', person: 'a' }), rec('b', { side: 'United States', person: 'b' })], [{ id: 'ww2-allies', name: 'Allies' }, { id: 'ww2-axis', name: 'Axis powers' }], false);
  assert.equal(ww.cols.length, 1);
  assert.equal(balanceLine(ww), 'All 2 served for United States.');
  const militia = sidesView([rec('a', { side: 'English colonial government', person: 'a' }), rec('b', { side: 'English colonial government', person: 'b' }), rec('c', { side: 'Connecticut / New Haven Colony', person: 'c' })], [], false);
  assert.equal(militia.cols.length, 1, 'one column for the sides as written');
  assert.equal(militia.cols[0].name, 'English colonial government');
  assert.equal(militia.cols[0].lines[2].said, 'Connecticut / New Haven Colony');
  assert.equal(militia.both, 0);
  assert.doesNotMatch(balanceLine(militia), /both sides/);
  /* written sides that share words with the record of wars' sides */
  const kpw = [{ id: 'kpw-colonists', name: 'New England colonies and Native allies' }, { id: 'kpw-native', name: 'Wampanoag, Nipmuc, Narragansett and allies' }];
  assert.equal(matchSide('Plymouth Colony (English colonists)', undefined, kpw)?.id, 'kpw-colonists');
  assert.equal(matchSide('Patriot (claimed)', undefined, [{ id: 'arw-patriot', name: 'Patriot (Continental Army and state forces)' }, { id: 'arw-loyalist', name: 'Loyalist' }])?.id, 'arw-patriot');
  assert.equal(matchSide('Union', 'union', CW)?.id, 'acw-union');
  assert.deepEqual(sidesWritten('Confederate, then Union'), ['Confederate', 'Union']);
  assert.deepEqual(sidesWritten(''), []);
  assert.equal(balanceLine(sidesView([rec('x', { grade: 'lead', side: 'Union', sg: 'union' })], CW, false)), 'Only unproven leads are on record for this war.');
});

test('close relatives on opposite sides: siblings and parent and child, proven, not those on both sides', () => {
  const v = sidesView([
    rec('1', { person: 'ann1', side: 'Union', sg: 'union' }), rec('2', { person: 'bro2', side: 'Confederate', sg: 'confederate' }),
    rec('3', { person: 'dad', side: 'Union', sg: 'union' }), rec('4', { person: 'kid', side: 'Confederate', sg: 'confederate' }),
    rec('5', { person: 'turn', side: 'Union', sg: 'union' }), rec('6', { person: 'turn', side: 'Confederate', sg: 'confederate' }),
    rec('7', { person: 'lead', side: 'Confederate', sg: 'confederate', grade: 'lead' }),
  ], CW, true);
  const P: Record<string, string[]> = { ann1: ['pa'], bro2: ['pa'], kid: ['dad'], turn: ['pa'], lead: ['pa'], dad: [] };
  const pairs = oppositePairs(v, (id) => P[id] || [], 5);
  assert.deepEqual(pairs.map((p) => p.a + '/' + p.b + ':' + p.kind), ['ann1/bro2:siblings', 'dad/kid:parent']);
  const sex: Record<string, string> = { ann1: 'M', bro2: 'M', dad: 'M', kid: 'M' };
  assert.equal(pairWords(pairs[0], (id) => sex[id]), 'Brothers');
  assert.equal(pairWords(pairs[1], (id) => sex[id]), 'Father and son');
  assert.equal(pairWords({ a: 'x', b: 'y', kind: 'siblings' }, () => undefined), 'Siblings');
});

test('a record in a few words, its fate, the battles it names, and its war in the record of wars', () => {
  assert.equal(fateOf({ fate: 'Wounded in the right arm at Gettysburg; died of wounds in August' }), 'Died in service');
  assert.equal(fateOf({ fate: 'Captured at the Wilderness and held at a prison camp; exchanged' }), 'Captured');
  assert.equal(fateOf({ fate: 'Survived; later a railroad engineer' }), 'Came home');
  assert.equal(fateOf({ fate: 'Contracted a disease in camp that later killed him' }), '');
  assert.equal(serviceShort({ rank: 'Private; left as Wagoner', unit: 'Company K, 124th Infantry (nine months)', from: '6 Aug 1862', to: 'May 1863 (nine-month term)' }), 'Private · Company K, 124th Infantry · 1862–1863');
  const v = sidesView([rec('1', { person: 'a', side: 'Union', sg: 'union', engagements: ['Gettysburg, the Peach Orchard, 2 Jul 1863', 'Antietam'] }), rec('2', { person: 'b', side: 'Union', sg: 'union', engagements: ['At Gettysburg in July'] })], CW, false);
  const fought = battlesNamed(v.cols[0].lines, [{ id: 'g', name: 'Battle of Gettysburg' }, { id: 'a', name: 'Battle of Antietam' }, { id: 'w', name: 'Battle of the Wilderness' }]);
  assert.deepEqual(fought.map((f) => f.b.id + ':' + f.n), ['g:2', 'a:1']);
  const conflicts = [{ id: 'american-civil-war', name: 'American Civil War', from: 1861, to: 1865, event: 'american-civil-war' }, { id: 'world-war-i', name: 'World War I', from: 1914, to: 1918, event: 'world-war-i' }, { id: 'world-war-ii', name: 'World War II', from: 1939, to: 1945, event: 'world-war-ii' }];
  assert.equal(conflictOfWar({ id: 'civil-war', label: 'Civil War', from: 1861, to: 1865, count: 1 }, [], conflicts)?.id, 'american-civil-war');
  assert.equal(conflictOfWar({ id: 'world-war-1', label: 'World War I', from: 1917, to: 1918, count: 1 }, [], conflicts)?.id, 'world-war-i');
  assert.equal(conflictOfWar({ id: 'world-war-2', label: 'World War II', from: 1941, to: 1945, count: 1 }, [], conflicts)?.id, 'world-war-ii');
  assert.equal(conflictOfWar({ id: 'x', label: 'Anything', from: 1941, to: 1945, count: 1 }, [{ id: 'world-war-ii', war: 'x' }], conflicts)?.id, 'world-war-ii');
});
