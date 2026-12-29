/**
 * The structured records beside a person's own: work, wars with sides and battles, milestones,
 * organisations, names, the people a family enslaved, conflicting evidence, other ties, dates
 * with their qualifiers. Import from the research's structured file and the generic seed, the
 * read routes, what an administrator does through the change log, and proposals.
 */
import { describe, expect, it } from 'vitest';
import { visible } from '../src/core/facts';
import { FACTS, readFact } from '../src/db/facts';
import { importWorkspace } from '../src/db/importer';
import { migrate } from '../src/db/migrate';
import { sourceAccess } from '../src/db/notebooks';
import { PgliteDb } from '../src/db/pglite';
import { parseDate } from '../src/db/records';
import { seedConflicts } from '../src/db/seed';
import { endedAs } from '../src/db/structured';
import type { TestApp } from './fixtures';
import { fixtureActions, fixtureCopies, fixtureRaw, fixtureService, fixtureVisit, fixtureWalls, goodSources, inviteFor, makeApp, reimport, signInAdmin, signUpRelative } from './fixtures';

function structuredFile(): Record<string, Record<string, unknown>[]> {
  return {
    organizations: [
      { id: 'leeds-mill', name: 'Leeds Mill Co.', kind: 'employer', place: 'Leeds, England', from_year: 1890, to_year: null },
      { id: 'co-a', name: 'Co. A', kind: 'military unit', place: null },
      { id: 'st-mark', name: 'St Mark', kind: 'church', place: 'Leeds, England' },
    ],
    occupations: [
      { person_id: 'ned', title: 'Weaver', sector: 'textiles', organization: 'Leeds Mill Co.', place: 'Leeds, England', from: 'about 1938', from_year: 1938, to: '1960', to_year: 1960, note: 'Thirty years at the looms.', grade: 'confirmed', src: [2, 1] },
      { person_id: 'ned', title: 'Beekeeper', sector: 'farming', organization: null, place: null, from: null, to: null, note: null, grade: 'probable', src: [] },
      { person_id: 'gone', title: 'Nobody', sector: 'x', grade: 'lead', src: [] },
    ],
    milestones: [
      { person_id: 'sam', kind: 'election', title: 'Ran for sheriff', date: 'Nov 1920', year: 1920, place: 'Leeds, England', organization: null, outcome: 'lost', detail: { office: 'sheriff', party: 'Liberal', opponent: 'A. Smith', votes: 412 }, note: null, grade: 'confirmed', src: [1] },
      { person_id: 'sam', kind: 'office', title: 'Churchwarden', date: '1925', year: 1925, end_year: 1931, place: null, organization: 'St Mark', outcome: null, detail: 'Served two terms', grade: 'probable', src: [1, 2] },
      { person_id: 'abe', kind: 'census', title: '1880 census', date: '1880', year: 1880, place: 'Pennsylvania', grade: 'confirmed', src: [2] },
      { person_id: 'abe', kind: 'property', title: 'Bought forty acres', date: null, year: null, grade: 'lead', src: [99] },
    ],
    service: [
      { service_id: 's1', person_id: 'sam', person_name: 'Sam Alder', conflict: 'Civil War', side: 'Union', unit: 'Co. A', rank: 'Private', from: '1862', to: '1865', ended_as: 'Mustered out with the company, 1865', grade: 'confirmed', order: 1, src: [1], battles: [{ battle: 'Battle of Shiloh', battle_name: 'Battle of Shiloh', battle_id: null, presence: 'probably present (unit was there)', outcome: 'none recorded', note: '', grade: 'probable' }] },
      { service_id: 's2', person_id: 'zed', person_name: 'Zed Alder', conflict: 'Civil War', side: 'Confederate', unit: null, rank: null, from: '1862', to: null, ended_as: 'Not recorded', grade: 'lead', order: 1, src: [2], battles: [] },
      { service_id: 's2', person_id: 'zed', person_name: 'Zed Alder', conflict: 'Civil War', side: 'Union', unit: 'Co. B', rank: 'Corporal', from: '1864', to: '1865', ended_as: 'Survived', grade: 'lead', order: 2, src: [2], battles: [{ battle: 'Battle of Shiloh', battle_name: 'Battle of Shiloh', battle_id: null, presence: 'present', outcome: 'wounded', note: 'Shot in the arm.', grade: 'lead' }] },
      { service_id: 's4', person_id: null, person_name: 'Al Marsh', via_person_id: 'ivy', conflict: 'World War II', side: 'United States', ended_as: 'Killed, 1944', grade: 'probable', order: 1, src: [2], battles: [] },
    ],
    enslaved: [
      { name_as_written: 'Hannah', description: 'a woman, about 30', sex: 'F', age: 30, est_birth_year: 1830, held_by_person_id: 'abe', record: 'Inventory of the estate, 1860', record_date: '12 Mar 1860', record_year: 1860, place: 'Tarrow County, Virginia', valuation: '$600', disposition: 'allotted to the widow', to_person_id: 'val', note: 'Named with two children.', src: [5] },
      { name_as_written: null, description: 'a boy, not named', sex: null, age: null, held_by_person_id: 'abe', record: 'Tax list, 1855', record_date: '1855', record_year: 1855, place: 'Tarrow County, Virginia', valuation: null, disposition: null, to_person_id: null, note: null, src: [5, 2] },
      { name_as_written: 'Hannah', description: null, held_by_person_id: 'sam', record: 'Deed of gift, 1862', record_date: '1862', place: 'Richmond, Virginia', disposition: 'given to his daughter', src: [1] },
    ],
    associations: [
      { person_id: 'sam', other_person_id: 'ike', other_name: 'Ike Alder', kind: 'witness', date: '3 May 1915', year: 1915, note: 'Witnessed the deed.', src: [1] },
      { person_id: 'sam', other_person_id: null, other_name: 'J. Carver', kind: 'apprentice or master', date: null, note: 'Bound to him for seven years.', src: [] },
    ],
    alternate_facts: [{ person_id: 'abe', field: 'birth_place', preferred: 'Pennsylvania', alternate: 'Ohio', note: 'By the 1880 census.', src: [2, 5] }],
    names: [
      { person_id: 'ada', kind: 'married', given: 'Ada', surname: 'Alder', full: 'Ada Alder', from_year: 1945, src: [2] },
      { person_id: 'ada', kind: 'spelling in a record', given: 'Adah', surname: 'Odell', full: 'Adah Odell', from_year: null, src: [] },
      { person_id: 'ned', kind: 'title', given: null, surname: null, full: 'Capt.', from_year: null, src: [1, 2] },
    ],
  };
}

const CONFLICTS = {
  conflicts: [
    {
      id: 'american-civil-war',
      name: 'American Civil War',
      kind: 'war',
      from_year: 1861,
      to_year: 1865,
      summary: 'Eleven states left the Union. Four years of war followed.',
      source_url: 'https://example.org/acw',
      event_id: 'civil-war',
      sides: [{ id: 'acw-union', name: 'Union' }, { id: 'acw-confederate', name: 'Confederate' }],
      battles: [
        { id: 'shiloh', name: 'Battle of Shiloh', kind: 'battle', place: 'Shiloh, Tennessee', country: 'US', region: 'TN', latitude: 35.15, longitude: -88.32, from_date: '6 April 1862', to_date: '7 April 1862', from_year: 1862, to_year: 1862, summary: 'Two days by the river.', source_url: 'https://example.org/shiloh', checked: true },
        { id: 'andersonville', name: 'Andersonville prison', kind: 'prison', place: 'Andersonville, Georgia', country: 'US', region: 'GA', latitude: null, longitude: null, from_date: 'February 1864', to_date: null, from_year: 1864, to_year: 1865, summary: 'A prison camp.', source_url: 'https://example.org/andersonville', checked: false },
      ],
    },
    { id: 'thirty-years-war', name: 'Thirty Years\' War', kind: 'war', from_year: 1618, to_year: 1648, summary: 'x. y.', source_url: 'https://example.org/tyw', event_id: null, sides: [{ id: 'tyw-a', name: 'A' }], battles: [] },
  ],
};

const fullRaw = () => ({ ...fixtureRaw(), service: fixtureService(), visit: fixtureVisit(), copies: fixtureCopies(), actions: fixtureActions(), walls: fixtureWalls(), structured: structuredFile() });

async function world() {
  const t = makeApp({ raw: fullRaw(), extras: true, memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, lee };
}
const count = async (db: TestApp['db'], what: string) => Number((await db.query<{ n: number }>(`SELECT count(*) AS n FROM fh.${what}`))[0].n);

describe('dates as written', () => {
  it('keeps the year, a qualifier and the second year of a range or a double date', () => {
    const cases: [string, number | null, number | null, string | null][] = [
      ['3 May 1850', 1850, null, 'exact'],
      ['c. 1435', 1435, null, 'about'],
      ['about 1850', 1850, null, 'about'],
      ['say 1700', 1700, null, 'about'],
      ['bef. 12 Mar 1790', 1790, null, 'before'],
      ['by 1850', 1850, null, 'before'],
      ['aft. 1812', 1812, null, 'after'],
      ['bp. 14 Feb 1699', 1699, null, 'baptism-for-birth'],
      ['bur. 2 Jan 1701', 1701, null, 'before'],
      ['calc. 1823', 1823, null, 'calculated'],
      ['14 Feb 1736/7', 1736, 1737, 'exact'],
      ['bp. 2 Mar 1699/00', 1699, 1700, 'baptism-for-birth'],
      ['c. 1849–50', 1849, 1850, 'between'],
      ['c. 1620-1625', 1620, 1625, 'between'],
      ['bet. 1849 and 1855', 1849, 1855, 'between'],
      ['betw. 12 Mar 1849 and 3 Apr 1851', 1849, 1851, 'between'],
      ['c. 1840s', 1840, null, 'about'],
      ['unknown', null, null, null],
      ['', null, null, null],
    ];
    for (const [written, year, yearTo, qualifier] of cases) expect(parseDate(written), written).toEqual({ year, yearTo, qualifier });
    expect(parseDate(null)).toEqual({ year: null, yearTo: null, qualifier: null });
  });

  it('stores them beside a person, a marriage and a timeline line without losing the text', async () => {
    const raw = fixtureRaw();
    const abe = raw.people.find((p) => p.id === 'abe')!;
    abe.born = { ...abe.born, d: 'bp. 14 Feb 1859/60' };
    abe.died = { d: 'bef. 1931' };
    abe.buried = { p: 'Riverside Cemetery, Millbrook, Pennsylvania', u: 'https://example.org/grave/1', plot: 'Section C, row 4' };
    abe.prefix = 'Capt.';
    abe.suffix = 'Jr.';
    abe.timeline = [{ d: 'c. 1880–85', t: 'Farming in the valley', s: [2] }];
    const t = makeApp({ raw });
    const row = (await t.db.query<Record<string, unknown>>("SELECT birth_date, birth_year, birth_qualifier, birth_year_to, death_date, death_year, death_qualifier, burial_place, burial_plot, memorial_url, name_prefix, name_suffix, also_known_as FROM fh.person WHERE id = 'abe'"))[0];
    expect(row).toEqual({ birth_date: 'bp. 14 Feb 1859/60', birth_year: 1859, birth_qualifier: 'baptism-for-birth', birth_year_to: 1860, death_date: 'bef. 1931', death_year: 1931, death_qualifier: 'before', burial_place: 'Riverside Cemetery, Millbrook, Pennsylvania', burial_plot: 'Section C, row 4', memorial_url: 'https://example.org/grave/1', name_prefix: 'Capt.', name_suffix: 'Jr.', also_known_as: null });
    expect((await t.db.query("SELECT date_text, year, date_qualifier, year_to FROM fh.event WHERE person_id = 'abe' AND origin = 'timeline'"))[0]).toEqual({ date_text: 'c. 1880–85', year: 1880, date_qualifier: 'between', year_to: 1885 });
    const admin = await signInAdmin(t);
    const person = (await admin.get('/api/people/abe')).body.person;
    expect(person).toMatchObject({ prefix: 'Capt.', suffix: 'Jr.', born: { d: 'bp. 14 Feb 1859/60' }, buried: { p: 'Riverside Cemetery, Millbrook, Pennsylvania', u: 'https://example.org/grave/1', plot: 'Section C, row 4' } });
    const life = (await admin.get('/api/people/abe/life')).body.entries as { type: string; kind: string; year: number; qualifier?: string; yearTo?: number }[];
    expect(life.map((e) => [e.type, e.kind, e.year, e.qualifier, e.yearTo])).toEqual([['fact', 'birth', 1859, 'baptism-for-birth', 1860], ['event', 'other', 1880, 'between', 1885], ['fact', 'death', 1931, 'before', undefined], ['fact', 'burial', 1931, undefined, undefined]]);
  });

  it('reads what the research says about how a source can be reached and what was read of it', () => {
    expect(sourceAccess({ url: 'https://www.ancestry.com/x', checked: 'opened', kind: 'census' })).toEqual({ access: 'subscription', read_as: 'transcript' });
    expect(sourceAccess({ url: 'https://www.familysearch.org/ark:/1', checked: 'snippet' })).toEqual({ access: 'sign-in', read_as: 'index-entry' });
    expect(sourceAccess({ url: 'https://archive.org/details/x', checked: 'opened', kind: 'book' })).toEqual({ access: 'free-online', read_as: 'printed-abstract' });
    expect(sourceAccess({ checked: 'offline-citation' })).toEqual({ access: 'archive-only', read_as: 'printed-abstract' });
    expect(sourceAccess({ checked: 'earlier' })).toEqual({ access: null, read_as: 'quoted-second-hand' });
    expect(sourceAccess({ url: 'not a link', checked: 'unreachable' })).toEqual({ access: null, read_as: null });
  });
});

describe('the structured file', () => {
  it('becomes rows, section by section, tied to people, places, organisations and sources', async () => {
    const { t, lee } = await world();
    const n = (what: string) => count(t.db, what);
    expect({ org: await n('organization'), occ: await n('occupation'), ms: await n("event WHERE origin = 'milestone'"), enslaved: await n('enslaved_record'), assoc: await n('association'), alt: await n('alternate_fact'), names: await n("person_name WHERE origin = 'import'"), akas: await n("person_name WHERE origin = 'record'") }).toEqual({ org: 3, occ: 2, ms: 4, enslaved: 3, assoc: 2, alt: 1, names: 3, akas: 6 });
    // work: the organisation by its name, the place as the shared row, dates with their qualifier, sources as citations
    const occ = (await t.db.query<Record<string, unknown>>("SELECT o.title, o.sector, o.organization_id, p.name AS place, o.from_text, o.from_year, o.from_qualifier, o.to_year, o.grade, o.origin, o.visibility FROM fh.occupation o LEFT JOIN fh.place p ON p.id = o.place_id WHERE o.title = 'Weaver'"))[0];
    expect(occ).toEqual({ title: 'Weaver', sector: 'textiles', organization_id: 'leeds-mill', place: 'Leeds, England', from_text: 'about 1938', from_year: 1938, from_qualifier: 'about', to_year: 1960, grade: 'confirmed', origin: 'import', visibility: 'family' });
    expect((await t.db.query<{ source_id: string }>("SELECT c.source_id FROM fh.citation c JOIN fh.occupation o ON o.id = c.occupation_id WHERE o.title = 'Weaver' ORDER BY c.position")).map((c) => c.source_id)).toEqual(['s2', 's1']);
    // milestones ride on the event table: kind, title, outcome, detail, a span
    const ms = await t.db.query<Record<string, unknown>>("SELECT person_id, kind, title, year, end_year, outcome, detail, organization_id, grade FROM fh.event WHERE origin = 'milestone' ORDER BY person_id, year NULLS LAST");
    expect(ms).toEqual([
      { person_id: 'abe', kind: 'census', title: '1880 census', year: 1880, end_year: null, outcome: null, detail: null, organization_id: null, grade: 'confirmed' },
      { person_id: 'abe', kind: 'property', title: 'Bought forty acres', year: null, end_year: null, outcome: null, detail: null, organization_id: null, grade: 'lead' },
      { person_id: 'sam', kind: 'election', title: 'Ran for sheriff', year: 1920, end_year: null, outcome: 'lost', detail: { office: 'sheriff', party: 'Liberal', opponent: 'A. Smith', votes: 412 }, organization_id: null, grade: 'confirmed' },
      { person_id: 'sam', kind: 'office', title: 'Churchwarden', year: 1925, end_year: 1931, outcome: null, detail: { text: 'Served two terms' }, organization_id: 'st-mark', grade: 'probable' },
    ]);
    // "everyone who held an office" is one query on (kind, year)
    expect((await t.db.query("SELECT person_id FROM fh.event WHERE kind = 'office' AND year BETWEEN 1900 AND 1950")).map((r) => Object.values(r)[0])).toEqual(['sam']);
    // the person's own timeline is untouched by it, and is still theirs to rewrite
    expect((await lee.get('/api/people/gus')).body.person.timeline).toHaveLength(1);
    // what could not be tied to anyone is left out and said
    expect(await n("occupation WHERE title = 'Nobody'")).toBe(0);

    // importing again changes nothing; a changed entry is updated; one the file drops goes; names made on the site stay
    const logged = await n('change_log');
    await reimport(t, fullRaw());
    expect(await n('change_log')).toBe(logged);
    await t.db.execute("INSERT INTO fh.person_name (id, person_id, kind, full_text, origin) VALUES ('site-1', 'ada', 'nickname', 'Addie', 'site')");
    const next = fullRaw();
    next.structured.occupations = [{ ...next.structured.occupations[0], to: '1962', to_year: 1962 }];
    next.structured.names = next.structured.names.slice(0, 1);
    await reimport(t, next);
    expect((await t.db.query('SELECT title, to_year FROM fh.occupation')).map((r) => Object.values(r))).toEqual([['Weaver', 1962]]);
    expect((await t.db.query("SELECT full_text, origin FROM fh.person_name WHERE person_id = 'ada' AND origin <> 'record' ORDER BY full_text")).map((r) => Object.values(r))).toEqual([['Ada Alder', 'import'], ['Addie', 'site']]);
    expect(await n('organization')).toBe(3);
  });

  it('ties service to conflicts, sides, units and battles, and keeps a man who changed sides as two records in order', async () => {
    const { t, lee } = await world();
    // no seed here: the research's own wars, sides and battles are made, marked as the family's
    expect((await t.db.query('SELECT id, name, kind, origin FROM fh.conflict ORDER BY id')).map((r) => Object.values(r))).toEqual([['civil-war', 'Civil War', 'war', 'import'], ['world-war-2', 'World War II', 'war', 'import']]);
    expect((await t.db.query('SELECT id, name FROM fh.conflict_side ORDER BY id')).map((r) => Object.values(r))).toEqual([['civil-war:confederate', 'Confederate'], ['civil-war:union', 'Union'], ['world-war-2:united-states', 'United States']]);
    expect((await t.db.query('SELECT id, conflict_id, name, is_verified, origin FROM fh.battle')).map((r) => Object.values(r))).toEqual([['civil-war:battle-of-shiloh', 'civil-war', 'Battle of Shiloh', false, 'import']]);
    const records = await t.db.query<Record<string, unknown>>('SELECT id, person_id, via_person_id, name, war_key, conflict_id, side_id, organization_id, rank, ended_as, ended_text, sequence, grade, origin FROM fh.service_record ORDER BY id');
    expect(records).toEqual([
      { id: 's1', person_id: 'sam', via_person_id: null, name: 'A stale name', war_key: 'civil-war', conflict_id: 'civil-war', side_id: 'civil-war:union', organization_id: 'co-a', rank: 'Private', ended_as: 'mustered-out', ended_text: 'Mustered out with the company, 1865', sequence: 1, grade: 'confirmed', origin: null },
      { id: 's2', person_id: 'zed', via_person_id: null, name: 'Zed Alder', war_key: 'civil-war', conflict_id: 'civil-war', side_id: 'civil-war:confederate', organization_id: 'co-a', rank: 'Private', ended_as: 'changed-sides', ended_text: 'Not recorded', sequence: 1, grade: 'lead', origin: null },
      { id: 's2~2', person_id: 'zed', via_person_id: null, name: 'Zed Alder', war_key: null, conflict_id: 'civil-war', side_id: 'civil-war:union', organization_id: null, rank: 'Corporal', ended_as: 'unknown', ended_text: 'Survived', sequence: 2, grade: 'lead', origin: 'import' },
      // a relative named in the record who is not in the tree: kept under their name, with a null person
      { id: 's4', person_id: null, via_person_id: 'ivy', name: 'Al Marsh', war_key: 'world-war-2', conflict_id: 'world-war-2', side_id: 'world-war-2:united-states', organization_id: 'co-a', rank: 'Private', ended_as: 'died', ended_text: 'Killed, 1944', sequence: 1, grade: 'probable', origin: null },
    ]);
    expect((await t.db.query('SELECT service_record_id, presence, outcome, note, grade FROM fh.service_battle ORDER BY service_record_id')).map((r) => Object.values(r))).toEqual([['s1', 'probably-present', 'none-recorded', null, 'probable'], ['s2~2', 'present', 'wounded', 'Shot in the arm.', 'lead']]);
    // the research's own list is served as it was: three entries, the wars it names
    const service = (await lee.get('/api/service')).body;
    expect(service.entries.map((e: { id: string }) => e.id)).toEqual(['s1', 's2', 's4']);
    expect(service.wars.map((w: { id: string }) => w.id)).toEqual(['civil-war', 'world-war-2']);
    expect(endedAs('Discharged 25 May 1865')).toBe('discharged');
    expect(endedAs('Died of measles at camp')).toBe('died');
    expect(endedAs('Deserted near the river')).toBe('deserted');
    expect(endedAs('Retired after 30 years')).toBe('unknown');
  });

  it('uses the generic wars, sides and battles of the seed where the research names one', async () => {
    const db = new PgliteDb();
    await migrate(db);
    const seeded = await seedConflicts(db, CONFLICTS, { nowMs: Date.now() });
    expect([seeded.conflicts.created, seeded.sides.created, seeded.battles.created, seeded.problems]).toEqual([2, 3, 2, []]);
    expect(await seedConflicts(db, CONFLICTS, { nowMs: Date.now() })).toMatchObject({ conflicts: { created: 0, unchanged: 2 }, battles: { created: 0, unchanged: 2 } });
    // a battle's place is a shared place row with the coordinates the seed gives; none are made up
    expect((await db.query('SELECT name, country, region, latitude, longitude FROM fh.place ORDER BY name')).map((r) => Object.values(r))).toEqual([['Andersonville, Georgia', 'US', 'GA', null, null], ['Shiloh, Tennessee', 'US', 'TN', 35.15, -88.32]]);
    expect((await db.query("SELECT kind, from_date_text, from_year, to_date_text, to_year, is_verified, origin FROM fh.battle WHERE id = 'shiloh'"))[0]).toEqual({ kind: 'battle', from_date_text: '6 April 1862', from_year: 1862, to_date_text: '7 April 1862', to_year: 1862, is_verified: true, origin: 'seed' });
    await importWorkspace(db, fullRaw(), { nowMs: Date.now() });
    // "Civil War" of the research is the seed's American Civil War (same years); its sides and its battle are the seed's
    expect((await db.query('SELECT id, conflict_id, side_id FROM fh.service_record ORDER BY id')).map((r) => Object.values(r))).toEqual([['s1', 'american-civil-war', 'acw-union'], ['s2', 'american-civil-war', 'acw-confederate'], ['s2~2', 'american-civil-war', 'acw-union'], ['s4', 'world-war-2', 'world-war-2:united-states']]);
    expect((await db.query('SELECT DISTINCT battle_id FROM fh.service_battle')).map((r) => Object.values(r)[0])).toEqual(['shiloh']);
    expect((await db.query("SELECT id, origin FROM fh.conflict WHERE origin <> 'seed'")).map((r) => Object.values(r))).toEqual([['world-war-2', 'import']]);
    // a seeded war the file drops goes, unless the family's records stand on it
    const fewer = await seedConflicts(db, { conflicts: [] }, { nowMs: Date.now() });
    expect([fewer.conflicts.removed, fewer.battles.removed, fewer.problems.length > 0]).toEqual([1, 1, true]);
    expect((await db.query("SELECT id FROM fh.conflict WHERE origin = 'seed'")).map((r) => Object.values(r)[0])).toEqual(['american-civil-war']);
    await db.close();
  });
});

describe('reading the structured records', () => {
  it('gives a life as one ordered list of typed items: facts, work, service with battles, milestones', async () => {
    const { lee } = await world();
    const sam = (await lee.get('/api/people/sam/life')).body;
    expect(sam.entries.map((e: { type: string; kind: string; year: number }) => [e.type, e.kind, e.year])).toEqual([['service', 'service', 1862], ['fact', 'birth', 1890], ['milestone', 'election', 1920], ['milestone', 'office', 1925], ['fact', 'death', 1960]]);
    expect(sam.entries[0]).toMatchObject({
      endYear: 1865,
      text: 'Civil War, Union',
      sources: [1, 5],
      service: { id: 's1', conflict: { id: 'civil-war', name: 'Civil War', kind: 'war', from: 1861, to: 1865 }, side: { id: 'civil-war:union', name: 'Union' }, organization: { id: 'co-a', name: 'Co. A', kind: 'military-unit' }, unit: 'Co. A', rank: 'Private', from: { text: '1862', year: 1862, qualifier: 'exact' }, endedAs: 'mustered-out', ended: 'Mustered out with the company, 1865', sequence: 1, grade: 'confirmed', battles: [{ id: 'civil-war:battle-of-shiloh', name: 'Battle of Shiloh', verified: false, presence: 'probably-present', outcome: 'none-recorded' }] },
    });
    expect(sam.entries[2]).toMatchObject({ date: 'Nov 1920', text: 'Ran for sheriff', placeText: 'Leeds, England', place: { name: 'Leeds, England', country: 'GB' }, sources: [1], qualifier: 'exact', milestone: { title: 'Ran for sheriff', outcome: 'lost', detail: { office: 'sheriff', party: 'Liberal', opponent: 'A. Smith', votes: 412 }, organization: null, grade: 'confirmed' } });
    expect(sam.entries[3]).toMatchObject({ endYear: 1931, sources: [1, 2], milestone: { title: 'Churchwarden', organization: { id: 'st-mark', name: 'St Mark', kind: 'church' }, detail: { text: 'Served two terms' }, end: { year: 1931 } } });
    // a man who changed sides: two service items, in their order, each with its own side
    const zed = (await lee.get('/api/people/zed/life')).body.entries.filter((e: { type: string }) => e.type === 'service');
    expect(zed.map((e: { year: number; service: { side: { name: string }; sequence: number; endedAs: string; grade: string; battles: { outcome: string }[] } }) => [e.year, e.service.side.name, e.service.sequence, e.service.endedAs, e.service.grade, e.service.battles.map((b) => b.outcome)])).toEqual([[1862, 'Confederate', 1, 'changed-sides', 'lead', []], [1864, 'Union', 2, 'unknown', 'lead', ['wounded']]]);
    // work in order of time; what has no date is among the undated things, never at a guessed year
    const ned = (await lee.get('/api/people/ned/life')).body;
    expect(ned.entries.find((e: { type: string }) => e.type === 'occupation')).toMatchObject({ kind: 'occupation', year: 1938, endYear: 1960, date: 'about 1938', qualifier: 'about', text: 'Weaver', placeText: 'Leeds, England', sources: [2, 1], occupation: { title: 'Weaver', sector: 'textiles', organization: { id: 'leeds-mill', name: 'Leeds Mill Co.', kind: 'employer' }, from: { text: 'about 1938', year: 1938, qualifier: 'about' }, to: { text: '1960', year: 1960, qualifier: 'exact' }, note: 'Thirty years at the looms.', grade: 'confirmed' } });
    expect(ned.undated).toMatchObject([{ type: 'occupation', text: 'Beekeeper', year: null }]);
    expect((await lee.get('/api/people/abe/life')).body.undated).toMatchObject([{ type: 'milestone', kind: 'property', text: 'Bought forty acres', sources: [] }]);
    expect(visible(null)).toBe(true);
  });

  it('gives names, rival values and other ties with a person', async () => {
    const { lee } = await world();
    const names = (await lee.get('/api/people/ada/names')).body;
    expect(names.person).toEqual({ id: 'ada', name: 'Ada Alder', prefix: '', suffix: '' });
    expect(names.names.map((x: { kind: string; full: string; origin: string; src: number[]; fromYear: number | null }) => [x.kind, x.full, x.origin, x.src, x.fromYear])).toEqual([['alias', "Ada O'Dell", 'record', [], null], ['married', 'Ada Alder', 'import', [2], 1945], ['spelling', 'Adah Odell', 'import', [], null]]);
    // every name is searched; the record's own "also known as" is unchanged
    expect((await lee.get('/api/search?q=adah')).body.people.map((p: { id: string }) => p.id)).toEqual(['ada']);
    const ada = (await lee.get('/api/people/ada')).body;
    expect(ada.person.aka).toEqual(["Ada O'Dell"]);
    expect(ada.names).toHaveLength(3);
    expect((await lee.get('/api/people/ned/names')).body.names.map((x: { kind: string; full: string; src: number[] }) => [x.kind, x.full, x.src])).toEqual([['title', 'Capt.', [1, 2]]]);
    expect((await lee.get('/api/people/nobody/names')).status).toBe(404);
    const abe = (await lee.get('/api/people/abe')).body;
    expect(abe.person.born.p).toBe('Pennsylvania');
    expect(abe.alternates).toEqual([{ id: abe.alternates[0].id, field: 'birth_place', value: 'Ohio', preferred: 'Pennsylvania', note: 'By the 1880 census.', grade: 'unknown', src: [2, 5] }]);
    const sam = (await lee.get('/api/people/sam')).body.associations;
    expect(sam.map((a: Record<string, unknown>) => [a.kind, a.direction, (a.other as { id: string } | null)?.id ?? null, a.otherName, (a.date as { year: number | null }).year, a.src])).toEqual([['witness', 'of', 'ike', 'Ike Alder', 1915, [1]], ['apprentice', 'of', null, 'J. Carver', null, []]]);
    expect((await lee.get('/api/people/ike')).body.associations).toMatchObject([{ kind: 'witness', direction: 'to', other: { id: 'sam', name: 'Sam Alder' }, otherName: '' }]);
  });

  it('lists conflicts with their sides and battles and who served on which side', async () => {
    const { t, lee } = await world();
    await seedConflicts(t.db, CONFLICTS, { nowMs: t.now() });
    const list = (await lee.get('/api/conflicts')).body.conflicts as { id: string; origin: string; people: number; records: number; battles: number; sides: { name: string; served: number }[] }[];
    expect(list.map((c) => [c.id, c.origin, c.people, c.records, c.battles])).toEqual([['thirty-years-war', 'seed', 0, 0, 0], ['american-civil-war', 'seed', 0, 0, 2], ['civil-war', 'import', 2, 3, 1], ['world-war-2', 'import', 1, 1, 0]]);
    expect(list[2].sides).toEqual([{ id: 'civil-war:union', name: 'Union', served: 2 }, { id: 'civil-war:confederate', name: 'Confederate', served: 1 }]);
    const war = (await lee.get('/api/conflicts/civil-war')).body;
    expect(war).toMatchObject({ id: 'civil-war', name: 'Civil War', kind: 'war', from: 1861, to: 1865, people: 2 });
    expect(war.battles).toMatchObject([{ id: 'civil-war:battle-of-shiloh', name: 'Battle of Shiloh', kind: 'battle', verified: false, origin: 'import', family: 2 }]);
    expect(war.served.map((r: { id: string; person: { id: string }; side: { name: string }; sequence: number; rank: string; endedAs: string }) => [r.id, r.person.id, r.side.name, r.sequence, r.rank, r.endedAs])).toEqual([['s1', 'sam', 'Union', 1, 'Private', 'mustered-out'], ['s2', 'zed', 'Confederate', 1, 'Private', 'changed-sides'], ['s2~2', 'zed', 'Union', 2, 'Corporal', 'unknown']]);
    const seed = (await lee.get('/api/conflicts/american-civil-war')).body;
    expect(seed).toMatchObject({ origin: 'seed', summary: 'Eleven states left the Union. Four years of war followed.', url: 'https://example.org/acw', event: 'civil-war', served: [] });
    expect(seed.battles.map((b: { id: string; kind: string; verified: boolean; place: { latitude: number | null } }) => [b.id, b.kind, b.verified, b.place.latitude])).toEqual([['shiloh', 'battle', true, 35.15], ['andersonville', 'prison', false, null]]);
    // a relative without a profile is listed under their name, on the profile they are shown on
    expect((await lee.get('/api/conflicts/world-war-2')).body.served).toMatchObject([{ person: null, via: { id: 'ivy' }, name: 'Al Marsh', endedAs: 'died', ended: 'Killed, 1944' }]);
    const battle = (await lee.get(`/api/battles/${encodeURIComponent('civil-war:battle-of-shiloh')}`)).body;
    expect(battle).toMatchObject({ name: 'Battle of Shiloh', conflict: { id: 'civil-war', name: 'Civil War' }, verified: false });
    expect(battle.people.map((p: { person: { id: string }; side: { name: string }; presence: string; outcome: string; note: string }) => [p.person.id, p.side.name, p.presence, p.outcome, p.note])).toEqual([['sam', 'Union', 'probably-present', 'none-recorded', ''], ['zed', 'Union', 'present', 'wounded', 'Shot in the arm.']]);
    expect((await lee.get('/api/battles/shiloh')).body).toMatchObject({ id: 'shiloh', place: { name: 'Shiloh, Tennessee', latitude: 35.15, longitude: -88.32 }, date: { text: '6 April 1862', year: 1862 }, people: [] });
    expect((await lee.get('/api/conflicts/nothing')).status).toBe(404);
    expect((await lee.get('/api/battles/nothing')).status).toBe(404);
  });

  it('keeps the people a family enslaved as records of their own, searchable by name, place and holder', async () => {
    const { t, admin, lee } = await world();
    const all = (await lee.get('/api/enslaved')).body;
    expect(all.total).toBe(3);
    expect(all.records.map((r: { name: string; date: { year: number | null } }) => [r.name, r.date.year])).toEqual([['', 1855], ['Hannah', 1860], ['Hannah', 1862]]);
    const found = (await lee.get('/api/enslaved?q=hannah')).body;
    expect(found.total).toBe(2);
    expect(found.records[0]).toEqual({
      id: found.records[0].id,
      name: 'Hannah',
      description: 'a woman, about 30',
      sex: 'F',
      age: '30',
      estBirthYear: 1830,
      heldBy: { id: 'abe', name: 'Abe Alder', years: '1860 – 1930', sex: 'M' },
      record: 'Inventory of the estate, 1860',
      date: { text: '12 Mar 1860', year: 1860, qualifier: 'exact' },
      place: { id: found.records[0].place.id, name: 'Tarrow County, Virginia', country: null, region: null, latitude: null, longitude: null },
      placeText: 'Tarrow County, Virginia',
      valuation: '$600',
      // the record's own words are kept; the category only where they plainly fit one
      disposition: 'allotted',
      dispositionText: 'allotted to the widow',
      receivedBy: { id: 'val', name: 'Val Alder', years: '', sex: 'F' },
      receivedByName: '',
      note: 'Named with two children.',
      linkedPerson: null,
      src: [5],
    });
    const ids = async (query: string) => ((await lee.get(`/api/enslaved?${query}`)).body.records as { name: string; description: string }[]).map((r) => r.name || r.description);
    expect(await ids('q=boy')).toEqual(['a boy, not named']);
    expect(await ids('place=richmond')).toEqual(['Hannah']);
    expect(await ids('holder=sam')).toEqual(['Hannah']);
    expect(await ids('q=hannah&place=tarrow&holder=abe')).toEqual(['Hannah']);
    expect(await ids('q=nobody')).toEqual([]);
    expect((await lee.get('/api/enslaved?holder=nobody')).status).toBe(404);
    // one record in full, with other records that write the same name
    const one = (await lee.get(`/api/enslaved/${found.records[0].id}`)).body;
    expect(one).toMatchObject({ name: 'Hannah', heldBy: { id: 'abe' }, alsoIn: [{ name: 'Hannah', heldBy: { id: 'sam' }, record: 'Deed of gift, 1862', disposition: 'given', dispositionText: 'given to his daughter' }] });
    expect((await lee.get('/api/enslaved/nothing')).status).toBe(404);
    // a holder an administrator has hidden is not named; the record itself stays
    await admin.post('/api/admin/hide', { kind: 'person', id: 'abe', reason: 'Asked' });
    expect((await lee.get(`/api/enslaved/${found.records[0].id}`)).body).toMatchObject({ name: 'Hannah', heldBy: null });
    expect(await count(t.db, 'enslaved_record')).toBe(3);
  });
});

describe('structured records on the site', () => {
  it('lets an administrator list, create, edit and delete them through the change log, with undo', async () => {
    const { t, admin, lee } = await world();
    expect((await lee.get('/api/admin/facts/occupation')).status).toBe(403);
    expect((await admin.get('/api/admin/facts/nonsense')).status).toBe(404);
    const listed = (await admin.get('/api/admin/facts/occupation?person=ned')).body;
    expect(listed.total).toBe(2);
    expect(listed.facts.find((f: { title: string }) => f.title === 'Weaver')).toMatchObject({ person: 'ned', sector: 'textiles', organization: 'leeds-mill', place: 'Leeds, England', from: 'about 1938', from_year: 1938, from_qualifier: 'about', to: '1960', grade: 'confirmed', src: [2, 1] });

    const made = await admin.post('/api/admin/facts/occupation', { fact: { person: 'gus', title: 'Beekeeper', sector: 'farming', organization: 'York Honey Co-operative', place: 'York, England', from: '1978', to: 'bef. 2015', src: [1] }, reason: 'From his own papers' });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const id = made.body.fact.id as string;
    expect(made.body.fact).toMatchObject({ person: 'gus', title: 'Beekeeper', organization: 'org-york-honey-co-operative', from_year: 1978, to_qualifier: 'before', grade: 'unknown', src: [1] });
    expect((await t.db.query("SELECT name, kind, origin FROM fh.organization WHERE id = 'org-york-honey-co-operative'"))[0]).toEqual({ name: 'York Honey Co-operative', kind: 'employer', origin: 'site' });
    expect((await lee.get('/api/people/gus/life')).body.entries.find((e: { type: string }) => e.type === 'occupation')).toMatchObject({ year: 1978, endYear: 2015, text: 'Beekeeper', sources: [1], occupation: { organization: { name: 'York Honey Co-operative' } } });
    for (const bad of [{ person: 'nobody', title: 'x' }, { person: 'gus' }, { person: 'gus', title: 'x', src: [99] }, { person: 'gus', title: '<b>x</b>' }, { person: 'gus', title: 'x', place: '12 Mill Street, York' }, { person: 'gus', title: 'x', grade: 'certain' }]) {
      const r = await admin.post('/api/admin/facts/occupation', { fact: bad });
      expect([r.status, r.body.error], JSON.stringify(bad)).toEqual([400, 'invalid_fact']);
    }
    // an edit replaces the fields it gives
    const edited = await admin.patch(`/api/admin/facts/occupation/${id}`, { fact: { title: 'Master beekeeper', to: '', src: [1, 2] }, reason: 'His certificate' });
    expect(edited.body.fact).toMatchObject({ title: 'Master beekeeper', sector: 'farming', from: '1978', src: [1, 2] });
    expect(edited.body.fact.to).toBeUndefined();
    const changes = (await admin.get(`/api/admin/changes?table=occupation&row=${id}`)).body.changes as { id: string; action: string; reason: string; canUndo: boolean; before: { title: string } | null }[];
    expect(changes.map((c) => [c.action, c.reason, c.canUndo])).toEqual([['update', 'His certificate', true], ['create', 'From his own papers', true]]);
    expect((await admin.post(`/api/admin/changes/${changes[0].id}/undo`, {})).status).toBe(200);
    expect((await admin.get(`/api/admin/facts/occupation/${id}`)).body.fact).toMatchObject({ title: 'Beekeeper', to: 'bef. 2015', src: [1] });
    // delete, and take the deletion back
    expect((await admin.post(`/api/admin/facts/occupation/${id}/delete`, { reason: 'Entered twice' })).body).toEqual({ deleted: { type: 'occupation', id } });
    expect((await admin.get(`/api/admin/facts/occupation/${id}`)).status).toBe(404);
    const gone = ((await admin.get(`/api/admin/changes?table=occupation&row=${id}`)).body.changes as { id: string; action: string }[])[0];
    expect(gone.action).toBe('delete');
    expect((await admin.post(`/api/admin/changes/${gone.id}/undo`, {})).status).toBe(200);
    expect((await admin.get(`/api/admin/facts/occupation/${id}`)).body.fact).toMatchObject({ title: 'Beekeeper', src: [1] });

    // wars, sides, battles, a second service record for a man who changed sides, and what happened at a battle
    expect((await admin.post('/api/admin/facts/conflict', { fact: { id: 'boer-war', name: 'Boer War', kind: 'war', from_year: 1899, to_year: 1902 } })).status).toBe(200);
    expect((await admin.post('/api/admin/facts/side', { fact: { id: 'boer-british', conflict: 'boer-war', name: 'British' } })).status).toBe(200);
    expect((await admin.post('/api/admin/facts/side', { fact: { conflict: 'no-such-war', name: 'x' } })).status).toBe(409);
    const battle = await admin.post('/api/admin/facts/battle', { fact: { id: 'spion-kop', conflict: 'boer-war', name: 'Spion Kop', kind: 'battle', place: { place: 'Spion Kop, Natal', cc: 'ZA' }, date: '23 Jan 1900' } });
    expect(battle.body.fact).toMatchObject({ id: 'spion-kop', date_year: 1900, verified: false });
    const svc = await admin.post('/api/admin/facts/service', { fact: { person: 'sam', conflict: 'boer-war', side: 'boer-british', organization: 'Co. A', rank: 'Sergeant', from: '1899', to: '1900', ended_as: 'discharged', ended: 'Invalided home', sequence: 1 } });
    expect(svc.status, JSON.stringify(svc.body)).toBe(200);
    expect((await admin.post('/api/admin/facts/service-battle', { fact: { service: svc.body.fact.id, battle: 'spion-kop', presence: 'present', outcome: 'wounded', note: 'Invalided home after it.' } })).status).toBe(200);
    expect((await admin.patch(`/api/admin/facts/service-battle/${svc.body.fact.id}~spion-kop`, { fact: { outcome: 'captured' } })).body.fact).toMatchObject({ presence: 'present', outcome: 'captured' });
    const life = (await lee.get('/api/people/sam/life')).body.entries.find((e: { service?: { conflict: { id: string } } }) => e.service?.conflict.id === 'boer-war');
    expect(life).toMatchObject({ type: 'service', year: 1899, endYear: 1900, service: { side: { name: 'British' }, organization: { id: 'co-a' }, rank: 'Sergeant', endedAs: 'discharged', ended: 'Invalided home', battles: [{ id: 'spion-kop', outcome: 'captured', place: { name: 'Spion Kop, Natal', country: 'ZA' } }] } });
    // it is not one of the research's own entries, so the research's list is as it was
    expect((await lee.get('/api/service')).body.entries).toHaveLength(3);
    // the other kinds: a name, a rival value, a tie, a record of someone enslaved
    expect((await admin.post('/api/admin/facts/name', { fact: { person: 'gus', kind: 'nickname', full: 'Gussie', source: 1 } })).status).toBe(200);
    expect((await lee.get('/api/search?q=gussie')).body.people.map((p: { id: string }) => p.id)).toEqual(['gus']);
    expect((await admin.post('/api/admin/facts/alternate', { fact: { subject: 'gus', field: 'birth_date', value: '4 May 1950', preferred: '3 May 1950', source: 2 } })).status).toBe(200);
    expect((await lee.get('/api/people/gus')).body.alternates).toMatchObject([{ field: 'birth_date', value: '4 May 1950', preferred: '3 May 1950', src: [2] }]);
    expect((await admin.post('/api/admin/facts/association', { fact: { person: 'gus', other: 'ray', kind: 'godparent', date: '1955' } })).status).toBe(200);
    expect((await admin.post('/api/admin/facts/association', { fact: { person: 'gus', kind: 'witness' } })).body.error).toBe('invalid_fact');
    const enslaved = await admin.post('/api/admin/facts/enslaved', { fact: { name: 'Tom', held_by: 'abe', record: 'Will, 1859', date: '1859', disposition: 'bequeathed', disposition_text: 'to my son', received_by_name: 'J. Alder', source: 5 } });
    expect(enslaved.status).toBe(200);
    expect((await lee.get('/api/enslaved?q=tom')).body.records).toMatchObject([{ name: 'Tom', disposition: 'bequeathed', dispositionText: 'to my son', receivedByName: 'J. Alder' }]);
    // an import leaves what was made on the site alone
    await reimport(t, fullRaw());
    expect((await admin.get(`/api/admin/facts/occupation/${id}`)).status).toBe(200);
    expect((await lee.get('/api/enslaved?q=tom')).body.total).toBe(1);
    expect(await count(t.db, "service_record WHERE origin = 'site'")).toBe(1);
  });

  it('takes a record from a member as a suggestion with sources, and writes it when an administrator approves', async () => {
    const { admin, lee } = await world();
    const fact = { type: 'occupation', person: 'gus', title: 'Beekeeper', organization: 'York Honey Co-operative', from: '1978', src: [1] };
    const sent = await lee.post('/api/suggestions', { kind: 'fact', summary: 'Gus kept bees for a living from 1978', sources: goodSources, fact });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.suggestion).toMatchObject({ kind: 'fact', status: 'pending', proposed: { fact } });
    expect((await lee.get('/api/people/gus/life')).body.entries.some((e: { type: string }) => e.type === 'occupation')).toBe(false);
    const refused: [Record<string, unknown>, number, string][] = [
      [{ kind: 'fact', summary: 'No sources', sources: [], fact }, 400, 'invalid_suggestion'],
      [{ kind: 'fact', summary: 'Not a kind', sources: goodSources, fact: { ...fact, type: 'conflict' } }, 400, 'invalid_fact'],
      [{ kind: 'fact', summary: 'Nobody', sources: goodSources, fact: { ...fact, person: 'nobody' } }, 400, 'invalid_fact'],
      [{ kind: 'fact', summary: 'No title', sources: goodSources, fact: { type: 'occupation', person: 'gus' } }, 400, 'invalid_fact'],
      [{ kind: 'fact', summary: 'Closed branch', sources: goodSources, fact: { ...fact, person: 'hal' } }, 403, 'branch_closed'],
      [{ kind: 'fact', summary: 'Closed branch, the other party', sources: goodSources, fact: { type: 'association', person: 'gus', other: 'hal', kind: 'witness' } }, 403, 'branch_closed'],
      [{ kind: 'other', summary: 'Wrong kind', sources: goodSources, fact }, 400, 'invalid_suggestion'],
    ];
    for (const [body, status, code] of refused) {
      const r = await lee.post('/api/suggestions', body);
      expect([r.status, r.body.error], String(body.summary)).toEqual([status, code]);
    }
    const ok = await admin.post(`/api/admin/suggestions/${sent.body.suggestion.id}/decision`, { decision: 'approve' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.suggestion.proposed.fact).toMatchObject({ type: 'occupation', person: 'gus', title: 'Beekeeper', organization: 'org-york-honey-co-operative' });
    expect((await lee.get('/api/people/gus/life')).body.entries.find((e: { type: string }) => e.type === 'occupation')).toMatchObject({ year: 1978, text: 'Beekeeper', occupation: { organization: { name: 'York Honey Co-operative' } } });
    const logged = (await admin.get('/api/admin/changes?table=occupation')).body.changes as { action: string; suggestionId: string }[];
    expect(logged[0]).toMatchObject({ action: 'create', suggestionId: sent.body.suggestion.id });
    // the administrator may write an edited version; a milestone with what is particular to it
    const ms = await lee.post('/api/suggestions', { kind: 'fact', summary: 'Gus stood for the parish council', sources: goodSources, fact: { type: 'milestone', person: 'gus', kind: 'election', title: 'Stood for the parish council', date: 'May 1990', outcome: 'won', detail: { office: 'parish councillor', votes: 211 } } });
    const done = await admin.post(`/api/admin/suggestions/${ms.body.suggestion.id}/decision`, { decision: 'approve', fact: { type: 'milestone', person: 'gus', kind: 'election', title: 'Elected to the parish council', date: 'May 1990', outcome: 'won', detail: { office: 'parish councillor', votes: 211 } } });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await lee.get('/api/people/gus/life')).body.entries.find((e: { type: string }) => e.type === 'milestone')).toMatchObject({ kind: 'election', year: 1990, text: 'Elected to the parish council', milestone: { outcome: 'won', detail: { office: 'parish councillor', votes: 211 } } });
    const no = await lee.post('/api/suggestions', { kind: 'fact', summary: 'Not this', sources: goodSources, fact: { type: 'name', person: 'gus', kind: 'nickname', full: 'Buzz' } });
    await admin.post(`/api/admin/suggestions/${no.body.suggestion.id}/decision`, { decision: 'reject' });
    expect((await lee.get('/api/people/gus/names')).body.names).toEqual([]);
  });

  it('reads the written form the same way for everyone who writes one', () => {
    const ctx = { hasPerson: (id: string) => id !== 'gone', hasSource: (n: number) => n < 10 };
    const read = readFact('milestone', { person_id: 'sam', kind: 'Office', title: 'Clerk', date: { date: 'by 1850', year: 1850 }, end_year: 1855, detail: 'One term', src: [1, 1, 2] }, ctx, { lenient: true });
    expect(read.row).toMatchObject({ person_id: 'sam', kind: 'office', title: 'Clerk', date_text: 'by 1850', year: 1850, date_qualifier: 'before', end_date_text: null, end_year: 1855, detail: { text: 'One term' } });
    expect(read.src).toEqual([1, 2]);
    expect(read.row.id).toBe(readFact('milestone', { person_id: 'sam', kind: 'office', title: 'Clerk', date: 'by 1850', end_year: 1855, detail: 'One term', src: [1, 2] }, ctx, { lenient: true }).row.id);
    expect(() => readFact('occupation', { person: 'gone', title: 'x' }, ctx, { lenient: true })).toThrow(/person gone is not in the record/);
    expect(readFact('name', { person: 'sam', kind: 'spelling in a record', full: 'Sam <Alder>', src: [3, 4, 99] }, ctx, { lenient: true })).toMatchObject({ row: { kind: 'spelling', full_text: 'Sam ‹Alder›', source_id: 's3', other_source_ids: ['s4'] }, dropped: ['source 99'] });
    expect(() => readFact('name', { person: 'sam', full: 'Sam <Alder>' }, ctx)).toThrow(/plain text/);
    expect(Object.keys(FACTS)).toHaveLength(13);
  });
});
