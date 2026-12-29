/* npx tsx --test tools/*.test.ts   (the homes and journeys of the read-only site: tools/build.ts,
   "the homes and the journeys: what the database holds after the import")

   The build is run for real on a copy of the invented family in sample/, with homes that carry years, census
   milestones and awkward journeys added to the copy. What is checked here is the contract of
   GET /api/places/homes and of the journeys import (docs/spec.md, "What the pages asked for"), which
   site/data/homes.json and journeys.json must follow. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { toolCommand } from './lib/run.ts';
import { LEDGER_FILE } from './ledger.ts';
import { deriveParagraphs, deriveSummary } from '../services/api/src/core/narrative.ts';
import type { HomeEntry, HomesData, JourneyPlace } from './lib/types.ts';

const REPO = path.join(import.meta.dirname, '..');
type Row = Record<string, unknown>;
interface BuiltJourney {
  id: string;
  from: JourneyPlace | null;
  to: JourneyPlace | null;
  depart: { date: string; year: number | null };
  arrive: { date: string; year: number | null };
  evidence: string;
  event: string;
  stops: { place: JourneyPlace; date: string; year: number | null; note: string }[];
  people: { id: string; role: string; age: string; note: string; grade: string }[];
  src: number[];
}

/* the dates of the year rule (docs/spec.md "Years"), and the year each is read as */
const YEARS: [string, number | null][] = [
  ['162?', null], ['1620?', 1620], ['912?', 912], ['162?163?', null], ['c. 1850', 1850], ['bef. 1765', 1765], ['12 Feb 1915', 1915], ['1850s', 1850], ['', null], ['unknown', null],
  ['162? (baptised 1624)', 1624], ['about 2031', null], ['12345', null],
];

/* place texts as the research writes them, and the name of the place each makes: no space before a comma, the full
   stop of initials at the end kept (services/api/test/db.test.ts reads the same kind of cases through the import) */
const PLACE_NAMES: [string, string][] = [
  ['Pellham Twp. (1900 census), Ostery Co., Pennsylvania', 'Pellham Twp., Ostery Co., Pennsylvania'],
  ['Ward 3 (east side), Carrow, Ohio', 'Ward 3, Carrow, Ohio'],
  ['Carrow , Ohio.', 'Carrow, Ohio'],
  ['Washington, D.C. (assumed)', 'Washington, D.C.'],
  ['Tarrow, Washington State, U.S.A', 'Tarrow, Washington, U.S.A.'],
  ['Spokane, Washington State (1900 census)', 'Spokane, Washington'],
  ['Washington State Cemetery, Harwell', 'Washington State Cemetery, Harwell'],
];

/* a battle site of the seed that has coordinates, and one that has none: places the database holds before any import */
const battles = (JSON.parse(fs.readFileSync(path.join(REPO, 'db/seed/conflicts.json'), 'utf8')) as { conflicts: { battles?: Row[] }[] }).conflicts.flatMap((c) => c.battles ?? []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const placed = battles.find((b) => typeof b.place === 'string' && typeof b.latitude === 'number' && typeof b.longitude === 'number' && typeof b.country === 'string');
const unplaced = battles.find((b) => typeof b.place === 'string' && b.latitude == null && typeof b.country === 'string');

/** Builds a copy of the sample with `change` applied to it; gives the copy's folder and what the build printed. */
function build(change: (dir: string) => void): { dir: string; printed: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-build-'));
  fs.cpSync(path.join(REPO, 'sample'), dir, { recursive: true });
  /* a sample that was built here has a ledger of source numbers: each case starts without one */
  fs.rmSync(path.join(dir, LEDGER_FILE), { force: true });
  change(dir);
  const env = { ...process.env };
  for (const k of ['FH_WORKSPACE', 'FH_CONFIG', 'FH_WALLS']) delete env[k];
  const printed = execFileSync(...toolCommand(path.join(import.meta.dirname, 'build.ts'), ['--workspace', dir]), { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { dir, printed };
}
const read = <T>(dir: string, file: string): T => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as T;
const write = (dir: string, file: string, value: unknown): void => fs.writeFileSync(path.join(dir, file), JSON.stringify(value, null, 1));

test('every person with a summary or a biography carries them as one document that gives them back', () => {
  const { dir } = build(() => {});
  try {
    const people = read<{ id: string; summary?: string; bio?: string[]; narrative?: string }[]>(dir, 'site/data/people.json');
    assert.ok(people.some((p) => p.narrative), 'the sample has written people');
    for (const p of people) {
      assert.equal(p.narrative !== undefined, !!(p.summary || p.bio), p.id);
      assert.equal(deriveSummary(p.narrative), p.summary ?? null, p.id);
      assert.deepEqual(deriveParagraphs(p.narrative), p.bio ?? [], p.id);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the sample has no dated home: homes.json is empty, and the summary says so', () => {
  const { dir, printed } = build(() => {});
  try {
    assert.deepEqual(read<HomesData>(dir, 'site/data/homes.json'), { homes: {} });
    assert.match(printed, /^history \d+ events · homes 0 for 0 people · journeys 4 \(2 sources of their own\)$/m);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('homes, journeys and years, as the import reads them', async (t) => {
  assert.ok(placed && unplaced, 'the seed has a battle site with coordinates and one without');
  const { dir, printed } = build((ws) => {
    /* homes: the middle entry of a baseline person's `loc` is the `lived` text */
    const people = read<{ id: string; loc: string[] }[]>(ws, 'research/_baseline/people.json');
    const lived: Record<string, string> = {
      'hugh-rowan': 'Millbrook, Ohio (1900 census) → Harwell, Ohio (c. 1935); Dunmere, Wisconsin',
      'mabel-sedge': `Tarrow, Vermont (assumed) (1910); Millbrook, Ohio [1920]; ${text(unplaced.place)} (192? or 1931, with her aunt) → Dunmere, Wisconsin (widowed) (1950)`,
      'emil-linden': `${text(placed.place)} (1880 census); — ; (1890); Dunmere, Wisconsin (162?163?)`,
    };
    for (const p of people) if (lived[p.id]) p.loc[1] = lived[p.id];
    write(ws, 'research/_baseline/people.json', people);
    write(ws, 'research/_supplements/structured.json', {
      occupations: [{ person_id: 'abel-rowan', title: 'Mill hand', place: 'Port Kelda, Ohio', lat: 40.1, lon: -82.9, from: '1921' }],
      milestones: [
        { person_id: 'abel-rowan', kind: 'census', title: '1940 census', date: 'enumerated in April', year: 1940, place: { place: 'Harwell, Ohio', cc: 'US', rg: 'OH', lat: 40.0, lon: -83.0 }, grade: 'probable' },
        { person_id: 'abel-rowan', kind: 'census', title: '1930 United States census', date: '1 Apr 1930', year: 1931, place: 'Port Kelda, Ohio', grade: 'confirmed', src: [1] },
        { person_id: 'edith-thorne', kind: 'Census return', title: '1920 census', date: { date: 'Jan 1920' }, place: 'MILLBROOK, ohio (ward 2)', grade: 'lead' },
        { person_id: 'edith-thorne', kind: 'census', title: 'graded rejected', date: '1910', place: 'Millbrook, Ohio', grade: 'rejected' },
        { person_id: 'nobody-here', kind: 'census', title: 'nobody of the tree', date: '1911', place: 'Millbrook, Ohio' },
        { person_id: 'edith-thorne', kind: 'census', title: 'no place', date: '1915' },
        { person_id: 'edith-thorne', kind: 'census', date: '1925', place: 'Millbrook, Ohio' },
        { person_id: 'edith-thorne', kind: 'census', title: 'no year', date: '192?', place: 'Millbrook, Ohio' },
        { person_id: 'edith-thorne', kind: 'residence', title: 'not a census', date: '1908', place: 'Millbrook, Ohio' },
        { person_id: 'edith-thorne', kind: 'census', title: 'a year and no date', year: 1905, place: text(unplaced.place), lat: 42.38, lon: -71.42 },
        { person_id: 'hugh-rowan', kind: 'census', title: '1900 census', date: 'June 1900', place: 'Millbrook, Ohio' },
        { person_id: 'hugh-rowan', kind: 'census', title: '1880 census', from: '1880', place: 'Nowhere-on-Sea' },
      ],
    });
    const file = read<{ journeys: Row[] }>(ws, 'research/_supplements/journeys.json');
    YEARS.forEach(([depart], i) => file.journeys.push({ id: `year-case-${i}`, title: `Year case ${i}`, to: 'Dunmere, Wisconsin', depart }));
    file.journeys.push(
      { id: 'unknown-from', title: 'From a port nobody recorded', from: 'unknown (port not recorded)', to: { place: 'Castle Point, New York' }, evidence: 'Family letter.', depart: '1850' },
      { id: 'unknown-to', title: 'To nobody knows where', from: 'Bremerhaven, Germany', to: 'Unknown', stops: ['?', { place: 'not known [somewhere in the Channel]' }, { date: '1851' }, { place: 'Cherbourg, France', date: { date: 'June 1850', year: 1900 }, note: 'Coal.' }] },
      { id: 'unknown-both', title: 'Neither end is known', from: 'unknown', to: '??', depart: 'about 1860' },
      { id: 'unknown-texts', title: 'Nobody wrote the ship down', from: 'Harwell, Ohio', means: 'unknown', vessel: 'Unknown (the list is torn)', route: 'not known', evidence: 'A letter.', people: [{ id: 'hugh-rowan', age: 'unknown', note: 'Aged about ten?' }, { id: 'mabel-sedge', age: '? [a baby]' }] },
      { id: 'place-names', title: 'Places written every way', from: 'Harwell, Ohio', stops: PLACE_NAMES.map(([place]) => ({ place })) },
      { id: 'known-texts', title: 'A route that says more', from: 'Harwell, Ohio', means: 'Steamship', vessel: 'SS Unknown Sailor', route: 'unknown; overland, the family says', people: [{ id: 'hugh-rowan', age: 'unknown, perhaps 12' }] },
      { id: 'dated-by-hand', title: 'Dates placed by hand', from: 'Harwell, Ohio', to: 'Millbrook, Ohio', depart: { date: 'spring', year: 1849 }, arrive: { date: '1850', year: null } },
      { id: 'dated-badly', title: 'Years that are not years', from: 'Harwell, Ohio', to: 'Millbrook, Ohio', depart: { date: '1849', year: 99 }, arrive: { date: '1850', year: '1851' } },
      { id: 'dated-without-text', title: 'A year and no date', from: 'Harwell, Ohio', depart: { year: 1845 }, arrive: { date: 'unknown', year: 1846 } },
      { id: 'refused-title', title: 1850, from: 'Harwell, Ohio' },
      { id: 'refused-street', title: 'A street address', from: '12 High Street, Millbrook' },
      { id: 'refused-stops', title: 'Stops that are not a list', from: 'Harwell, Ohio', stops: 'Cherbourg' },
      { id: 'linden-crossing-1923', title: 'Listed twice', from: 'Harwell, Ohio' },
      { id: 'sources-and-people', title: 'Sources and travellers of every kind', to: 'Harwell, Ohio', src: ['J1', 'ZZ', 'old:1', 2, 2, 99999], people: ['hugh-rowan', { id: 'nobody' }, { id: 'hugh-rowan' }, { id: 'mabel-sedge', role: 'Head of party', age: 30, grade: 'Probable' }] },
      { id: 'sources-not-a-list', title: 'Sources that are not a list', from: 'Harwell, Ohio', src: 'J1' },
      { id: 'coordinates', title: 'Coordinates given', from: { place: 'Harwell, Ohio', lat: 1, lon: 2 }, to: { place: 'Newplace, Ontario', cc: 'CA', rg: 'ON', lat: 43.1, lon: -80.2 }, stops: [{ place: text(unplaced.place), lat: 42, lon: -71 }, { place: 'newplace, ONTARIO', cc: 'US', lat: 50, lon: 50 }] },
    );
    write(ws, 'research/_supplements/journeys.json', file);
  });
  try {
    const homes = read<HomesData>(dir, 'site/data/homes.json').homes;
    const journeys = new Map(read<{ journeys: BuiltJourney[] }>(dir, 'site/data/journeys.json').journeys.map((j) => [j.id, j]));
    const journey = (id: string): BuiltJourney => journeys.get(id) ?? assert.fail(`journey ${id} is not in journeys.json`);
    const home = (year: number, place: string, basis: HomeEntry['basis'], more: Partial<HomeEntry> = {}): HomeEntry => ({ year, endYear: null, place, cc: 'US', rg: 'OH', lat: null, lon: null, basis, ...more });
    const seedPlace = (b: Row): Partial<HomeEntry> => ({ cc: text(b.country), rg: text(b.region) });

    await t.test('a year whose last digit is unknown is no year, and the next year written is read', () => {
      YEARS.forEach(([depart, year], i) => assert.equal(journey(`year-case-${i}`).depart.year, year, JSON.stringify(depart)));
      assert.equal(journey('year-case-9').depart.date, '', '"unknown" is no date');
    });

    await t.test('a home is a part of the `lived` text whose first note in round brackets holds a year', () => {
      /* the note is left out of the name; an undated part is no home; the census of the same year follows the home */
      assert.deepEqual(homes['hugh-rowan'], [
        home(1880, 'Nowhere-on-Sea', 'census', { cc: '', rg: '' }),
        home(1900, 'Millbrook, Ohio', 'home'),
        home(1900, 'Millbrook, Ohio', 'census'),
        home(1935, 'Harwell, Ohio', 'home'),
      ]);
      /* "(assumed)" is the build's own hedge and goes before the import reads the text; square brackets date nothing;
         "192? or 1931" is 1931; only the first note counts ("(widowed) (1950)" is undated); the place is a battle site
         of the seed without coordinates, which a journey below is the first to give */
      assert.deepEqual(homes['mabel-sedge'], [home(1910, 'Tarrow, Vermont', 'home', { rg: 'VT' }), home(1931, text(unplaced.place), 'home', { ...seedPlace(unplaced), lat: 42, lon: -71 })]);
      /* a battle site of the seed is the same place: its coordinates are the home's */
      assert.deepEqual(homes['emil-linden'], [home(1880, text(placed.place), 'home', { ...seedPlace(placed), lat: Number(placed.latitude), lon: Number(placed.longitude) })]);
    });

    await t.test('a census milestone is a home: of someone in the tree, not rejected, with a place and a year', () => {
      /* by year, whatever the order in the file; the year is read from the date, else it is the entry's `year`;
         a place the import made earlier keeps what it had (the occupation's coordinates, the person's country) */
      assert.deepEqual(homes['abel-rowan'], [home(1930, 'Port Kelda, Ohio', 'census', { lat: 40.1, lon: -82.9 }), home(1940, 'Harwell, Ohio', 'census')]);
      /* wording that begins with "census" is a census; the place is the one row of that name, as first written;
         a place that was there before the import gets the first coordinates given for it (the journey's) */
      assert.deepEqual(homes['edith-thorne'], [home(1905, text(unplaced.place), 'census', { ...seedPlace(unplaced), lat: 42, lon: -71 }), home(1920, 'Millbrook, Ohio', 'census')]);
      assert.deepEqual(Object.keys(homes).sort(), ['abel-rowan', 'edith-thorne', 'emil-linden', 'hugh-rowan', 'mabel-sedge'], 'people without a dated home are left out');
      assert.match(printed, /^history \d+ events · homes 11 for 5 people · journeys /m);
    });

    await t.test('an end written "unknown" is null, its remark goes to the evidence, and a stop nobody could name is left out', () => {
      const from = journey('unknown-from'), to = journey('unknown-to'), both = journey('unknown-both');
      assert.equal(from.from, null);
      assert.deepEqual(from.to, { name: 'Castle Point, New York', cc: 'US', rg: 'NY' });
      assert.equal(from.evidence, 'Family letter. From unknown (port not recorded).');
      assert.equal(to.to, null);
      assert.equal(to.evidence, 'A stop unknown (somewhere in the Channel).');
      /* a stop's year is read from its date as written */
      assert.deepEqual(to.stops, [{ place: { name: 'Cherbourg, France', cc: 'FR', rg: '' }, date: 'June 1850', year: 1850, note: 'Coal.' }]);
      assert.deepEqual([both.from, both.to, both.depart.year], [null, null, 1860], 'a journey with neither end is a journey all the same');
    });

    await t.test('a vessel, a route and an age written "unknown" are empty, their remarks kept; "unknown" stays a word of the means', () => {
      const none = journey('unknown-texts') as BuiltJourney & { means: string; vessel: string; route: string };
      assert.deepEqual([none.means, none.vessel, none.route], ['unknown', '', '']);
      assert.equal(none.evidence, 'A letter. Vessel unknown (the list is torn).');
      assert.deepEqual(none.people.map((p) => [p.age, p.note]), [['', 'Aged about ten?'], ['', 'Age unknown (a baby).']]);
      const some = journey('known-texts') as BuiltJourney & { means: string; vessel: string; route: string };
      assert.deepEqual([some.means, some.vessel, some.route, some.people[0].age], ['ship', 'SS Unknown Sailor', 'unknown; overland, the family says', 'unknown, perhaps 12']);
    });

    await t.test('a place name has no space before a comma and keeps the full stop of initials at its end', () => {
      assert.deepEqual(journey('place-names').stops.map((x) => x.place.name), PLACE_NAMES.map(([, name]) => name));
    });

    await t.test('{date, year} is placed at the year given: null places nothing, and what is not a year is read from the text', () => {
      assert.deepEqual([journey('dated-by-hand').depart, journey('dated-by-hand').arrive], [{ date: 'spring', year: 1849 }, { date: '1850', year: null }]);
      assert.deepEqual([journey('dated-badly').depart, journey('dated-badly').arrive], [{ date: '1849', year: 1849 }, { date: '1850', year: 1850 }]);
      assert.deepEqual([journey('dated-without-text').depart, journey('dated-without-text').arrive], [{ date: '', year: 1845 }, { date: '', year: 1846 }]);
    });

    await t.test('what the import refuses is left out whole; what a journey points at that is not there is left out of it', () => {
      for (const id of ['refused-title', 'refused-street', 'refused-stops']) assert.equal(journeys.has(id), false, id);
      assert.equal(journey('linden-crossing-1923').from?.name, 'Bremerhaven, Germany', 'the first of two journeys with one id is kept');
      const mixed = journey('sources-and-people');
      assert.deepEqual(mixed.src, [100001, 1, 2]);
      assert.deepEqual(mixed.people, [{ id: 'hugh-rowan', role: 'traveller', age: '', note: '', grade: '' }, { id: 'mabel-sedge', role: 'head', age: '30', note: '', grade: 'probable' }]);
      assert.deepEqual(journey('sources-not-a-list').src, []);
    });

    await t.test('a place has the coordinates of the first to give them, and never those of a later journey', () => {
      const j = journey('coordinates');
      assert.deepEqual(j.from, { name: 'Harwell, Ohio', cc: 'US', rg: 'OH' }, 'a place the people already named is left as it is');
      assert.deepEqual(j.to, { name: 'Newplace, Ontario', cc: 'CA', rg: 'ON', lat: 43.1, lon: -80.2 });
      assert.deepEqual(j.stops.map((s) => s.place), [{ name: text(unplaced.place), cc: text(unplaced.country), rg: text(unplaced.region), lat: 42, lon: -71 }, { name: 'Newplace, Ontario', cc: 'CA', rg: 'ON', lat: 43.1, lon: -80.2 }]);
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a picture listed twice keeps its id the first time and is <id>--2 the second, as the import stores it; no other id moves', () => {
  let ids: string[] = [];
  const { dir } = build((ws) => {
    const manifest = read<{ id: string; people: string[]; caption: string }[]>(ws, 'photos/manifest.json');
    ids = manifest.map((m) => m.id);
    /* the same file listed twice, with another caption and another person: two records of one picture */
    manifest.push({ ...manifest[0], caption: 'The same picture, described again.' });
    write(ws, 'photos/manifest.json', manifest);
  });
  try {
    const media = read<{ id: string; caption: string }[]>(dir, 'site/data/media.json');
    assert.deepEqual(media.map((m) => m.id), [...ids, `${ids[0]}--2`]);
    assert.equal(new Set(media.map((m) => m.id)).size, media.length, 'every id once');
    assert.equal(media[media.length - 1].caption, 'The same picture, described again.');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an unknown status or a malformed id stops the build before anything is written, saying which file and what', () => {
  const evil = '"><img src=x onerror=alert(1)>', findings = 'research/rowan-thorne/findings.json';
  type F = { people: { id: string; status?: string; bio?: string }[] };
  const refused = (change: (dir: string) => void): string => {
    let dir = '';
    try { build((d) => { dir = d; fs.rmSync(path.join(d, 'site'), { recursive: true, force: true }); change(d); }); } catch (e) {
      assert.equal(fs.existsSync(path.join(dir, 'site/data')), false, 'nothing written');
      return String((e as { stderr?: unknown }).stderr);
    } finally { if (dir) fs.rmSync(dir, { recursive: true, force: true }); }
    return assert.fail('it was built');
  };
  const said = refused((d) => { const f = read<F>(d, findings); f.people[0].status = evil; f.people[1].id = 'a b'; f.people[1].bio = 'Private words about somebody.'; write(d, findings, f); });
  assert.match(said, /research\/rowan-thorne\/findings\.json: unknown status of person 1: ".*\(it is one of confirmed, probable, lead, rejected, unknown\)/);
  assert.match(said, /research\/rowan-thorne\/findings\.json: malformed id of person 2: "a b"/);
  assert.doesNotMatch(said, /Private words/);
  assert.match(refused((d) => { const m = read<{ id: string }[]>(d, 'photos/manifest.json'); m[0].id = evil; write(d, 'photos/manifest.json', m); }), /photos\/manifest\.json: malformed id of picture 1/);
  assert.match(refused((d) => { const s = read<{ slug: string }>(d, 'stories/01-the-mill-town.json'); s.slug = evil; write(d, 'stories/01-the-mill-town.json', s); }), /stories\/01-the-mill-town\.json: malformed id of the chapter/);
  // a picture's id comes from its file's name: long, and with a dot, it is still an id (the API's own rule)
  const long = 'rowan--' + 'a-long-name-of-a-scanned-page.'.repeat(4) + '1859';
  assert.doesNotMatch(refused((d) => { const m = read<{ id: string }[]>(d, 'photos/manifest.json'); m[0].id = long; write(d, 'photos/manifest.json', m); const s = read<{ slug: string }>(d, 'stories/01-the-mill-town.json'); s.slug = evil; write(d, 'stories/01-the-mill-town.json', s); }), /malformed id of picture/);
});
