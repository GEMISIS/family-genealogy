/**
 * A small, entirely invented family used by every test, plus helpers to stand the whole API up
 * on the in-memory implementations or on those of a self-hosted site (stores.ts) and talk to it like a browser would (cookie jar included).
 *
 *   abe (gen 5; possible father: zed) ── sam ─┬─ ned ─┬─ gus ─┬─ tom ─┬─ kit   (root children:
 *                         └ ike (brother)  eve ┘  ada ┘  ivy ┘  ana ┘  wren    kit and wren)
 *   ned + ada also had ray (died 2018) ── ray + fay ── lee (living cousin) ── lee + uma ── pip ── roo
 *   fay's father: hal.   gus + ivy also had bea (living).   ivy + rex had otto (died 2001).
 *   ana's parents: jan and mia.   val married abe after sam was born (a step-parent).
 *   rex was ivy's earlier husband.   nil is related to nobody.
 */
import sharp from 'sharp';
import { createInvite, findInvite } from '../src/core/invites';
import { insertAccount } from '../src/core/profile';
import { localImageProcessor } from '../src/core/images';
import { importWorkspace } from '../src/db/importer';
import { composeNarrative } from '../src/core/narrative';
import { migrate } from '../src/db/migrate';
import { PgliteDb } from '../src/db/pglite';
import { hashOf } from '../src/db/records';
import { totpNow } from '../src/core/totp';
import type { WallsData } from '../src/core/types';
import type { ActionsData, Media, Meta, Person, RawData, ServiceData, SessionUser, Source, SourceCopies, Story, VisitData } from '../src/core/types';
import { lambdaHandler } from '../src/handler';
import type { ApiGatewayV2Event, ApiGatewayV2Result, HttpReq, HttpRes } from '../src/http';
import type { MemoryAuthOptions } from '../src/memory/auth';
import { MemoryAuthProvider } from '../src/memory/auth';
import { MemoryMailer } from '../src/memory/mail';
import type { WebAnswer } from '../src/memory/web';
import { MemoryWebFetcher } from '../src/memory/web';
import type { KV, MailMessage, Mailer } from '../src/ports';
import type { TestBlobs } from './stores';
import { closeStores, testStores } from './stores';
import type { App } from '../src/router';
import { createApp } from '../src/router';

type Extra = Partial<Person>;
function person(id: string, name: string, sex: 'M' | 'F', gen: number | null, parents: string[], spouses: string[], extra: Extra = {}): Person {
  return { id, name, sex, side: 'p', group: 'alder', status: 'confirmed', years: '', rel: '', gen, parents, spouses: spouses.map((s) => ({ id: s })), src: [], ...extra };
}

export function fixturePeople(): Person[] {
  return [
    person('kit', 'Kit Alder', 'M', 0, ['tom', 'ana'], [], { living: 1, minor: 1, years: 'b. 2015', born: { d: '2015', p: 'York, England', cc: 'GB', rg: 'ENG', then: 'United Kingdom', q: 'exact' }, bio: ['Kit likes maps.'] }),
    person('wren', 'Wren Alder', 'F', 0, ['tom', 'ana'], [], { living: 1, minor: 1 }),
    person('tom', 'Tom Alder', 'M', 1, ['gus', 'ivy'], ['ana'], { living: 1, steps: [{ id: 'rex', via: 'ivy', kind: 'earlier' }] }),
    person('ana', 'Ana Alder', 'F', 1, ['jan', 'mia'], ['tom'], { living: 1, aka: ['Ana Březina'], side: 'm' }),
    person('gus', 'Gus Alder', 'M', 2, ['ned', 'ada'], ['ivy'], {
      years: '1950 – 2015',
      born: { d: '3 May 1950', p: 'Leeds, England', cc: 'GB', rg: 'ENG', then: 'United Kingdom', q: 'exact' },
      died: { d: '2015', p: 'York, England' },
      src: [1, 2],
      timeline: [{ d: '1950', t: 'Born in Leeds', s: [5] }],
      bio: ['Gus kept <b>bees</b>.'],
      summary: 'A beekeeper.',
      media: ['m-gus'],
      photo: 'p/a0b1c2.jpg',
    }),
    person('ivy', 'Ivy Alder', 'F', 2, [], ['gus', 'rex'], {
      years: '1952 – 2020',
      aka: ['Ivy Marsh'],
      born: { d: '1952', p: 'Saint-Étienne, France', cc: 'FR', then: 'French Fourth Republic', q: 'exact' },
      died: { d: '2020' },
    }),
    person('ned', 'Ned Alder', 'M', 3, ['sam', 'eve'], ['ada'], {
      years: '1920 – 1990',
      born: { d: 'about 1920', p: 'Leeds, England', cc: 'GB', rg: 'ENG', then: 'United Kingdom', q: 'exact' },
      died: { d: '1990' },
    }),
    person('ada', 'Ada Alder', 'F', 3, [], ['ned'], { years: '1922 – 1999', aka: ["Ada O'Dell"], born: { d: '1922', p: 'Wales', cc: 'GB', rg: 'WLS', then: 'United Kingdom', q: 'region' }, died: { d: '1999' } }),
    person('sam', 'Sam Alder', 'M', 4, ['abe'], ['eve'], {
      years: '1890 – 1960',
      steps: [{ id: 'val', via: 'abe', kind: 'step' }],
      born: { d: '1 Jan 1890', p: 'probably Leeds', cc: 'GB', rg: 'ENG', then: 'United Kingdom of Great Britain and Ireland', q: 'guess' },
      died: { d: '1960' },
    }),
    person('eve', 'Eve Alder', 'F', 4, [], ['sam'], { years: '1892 – 1970', aka: ['Eve Quill'], died: { d: '1970' } }),
    person('abe', 'Abe Alder', 'M', 5, [], [], {
      years: '1860 – 1930',
      leadParents: ['zed'],
      born: { d: '1860', p: 'Pennsylvania', cc: 'US', rg: 'PA', then: 'United States', q: 'region' },
      died: { d: '1930' },
    }),
    person('zed', 'Zed Alder', 'M', 6, [], [], { years: 'c. 1830', status: 'lead', born: { d: 'c. 1830' }, died: { d: '1899' } }),
    person('jan', 'Jan Březina', 'M', 2, [], ['mia'], {
      years: '1948 – 2010',
      side: 'm',
      group: 'brezina',
      born: { d: '1948', p: 'Brno', cc: 'CZ', then: 'Czechoslovakia', q: 'exact' },
      died: { d: '2010' },
    }),
    person('mia', 'Mia Březina', 'F', 2, [], ['jan'], { living: 1, aka: ['Mia Novak'], side: 'm', group: 'brezina' }),
    person('ray', 'Ray Alder', 'M', null, ['ned', 'ada'], ['fay'], {
      years: '1955 – 2018',
      born: { d: '1955', p: 'York, England', cc: 'GB', rg: 'ENG', then: 'United Kingdom', q: 'exact' },
      died: { d: '2018' },
    }),
    person('fay', 'Fay Alder', 'F', null, ['hal'], ['ray'], { living: 1, aka: ['Fay Fenn'] }),
    person('hal', 'Hal Fenn', 'M', null, [], [], { years: '1925 – 1995', died: { d: '1995' }, group: 'fenn' }),
    person('lee', 'Lee Alder', 'M', null, ['ray', 'fay'], ['uma'], { living: 1 }),
    person('uma', 'Uma Alder', 'F', null, [], ['lee'], { living: 1 }),
    person('pip', 'Pip Alder', 'F', null, ['lee', 'uma'], [], { living: 1 }),
    person('roo', 'Roo Alder', 'M', null, ['pip'], [], { living: 1, minor: 1 }),
    // a living adult and (kit, above) a child carry full details, like everyone else
    person('bea', 'Bea Alder', 'F', null, ['gus', 'ivy'], [], {
      living: 1,
      years: 'b. 1975',
      born: { d: '12 Mar 1975', p: 'Leeds, England', cc: 'GB', rg: 'ENG', then: 'United Kingdom', q: 'exact' },
      lived: 'Leeds',
      summary: 'Keeps the family papers.',
      bio: ['Bea still keeps <b>bees</b>.'],
      timeline: [{ d: '1975', t: 'Born in Leeds', s: [1] }],
      src: [2],
    }),
    person('rex', 'Rex Marsh', 'M', null, [], ['ivy'], { years: '1949 – 2000', died: { d: '2000' } }),
    person('otto', 'Otto Marsh', 'M', null, ['ivy', 'rex'], [], { years: '1970 – 2001', died: { d: '2001' }, steps: [{ id: 'gus', via: 'ivy', kind: 'step' }] }),
    person('val', 'Val Alder', 'F', null, [], ['abe'], { died: { d: '1940' }, rel: 'Step-2nd great-grandmother', stepGen: 5 }),
    person('ike', 'Ike Alder', 'M', null, ['abe'], [], { years: '1895 – 1950', died: { d: '1950' }, steps: [{ id: 'val', via: 'abe' }] }),
    person('nil', 'Nil Stone', 'M', null, [], [], { years: '1900 – 1980', died: { d: '1980' }, group: 'stone' }),
  ];
}

export function fixtureSources(): Source[] {
  return [
    { n: 1, title: 'Parish register of Leeds', says: 'Baptism of Gus Alder', url: 'https://example.org/register', kind: 'church', checked: 'opened', from: 'test' },
    { n: 2, title: 'Census return', says: 'Household of Ned Alder', quote: 'Ned, head; Ada, wife', url: 'https://example.org/census', kind: 'census', checked: 'snippet', from: 'test' },
    { n: 5, title: 'Café ledger', says: 'An unrelated ledger', url: 'https://example.org/ledger', kind: 'other', checked: 'opened', from: 'test' },
  ];
}

export function fixtureMedia(): Media[] {
  return [
    { id: 'm-gus', file: 'p/abc123.jpg', w: 10, h: 12, people: ['gus'], kind: 'portrait', caption: 'Gus with his hives', avatarFor: 'gus', avatar: 'p/a0b1c2.jpg' },
    { id: 'm-odd', file: '../outside.png', w: 1, h: 1, people: [], kind: 'document', caption: 'not a servable file' },
  ];
}

export function fixtureStories(): Story[] {
  return [{ slug: 'the-alders', order: 1, branch: 'alder', side: 'p', title: 'The Alders', dek: 'Bees and ledgers', hero: 'm-gus', people: ['gus'], body: [{ t: 'p', text: 'Once there were bees.' }] }];
}

export function fixtureMeta(): Meta {
  return { title: 'Test family', rootNames: ['Kit', 'Wren'], built: '2026-01-01', people: 0, sources: 0, branches: [{ id: 'alder', label: 'Alder', side: 'p', open: ['Who was Zed?'], count: 20 }] };
}

/** Service by war as the data build writes it: gus and sam served; `Al` is a son of ivy without a profile; `gone` has left the record. */
export function fixtureService(): ServiceData {
  const e = (id: string, war: string, person: string | null, name: string, grade: string, src: number[], extra: Record<string, unknown> = {}) =>
    ({ id, war, person, name, years: '', rel: '', branch: '', unit: 'Co. A', rank: 'Private', from: '1862', to: '1865', engagements: ['Shiloh'], fate: 'Survived', files: ['Service record (unread)'], grade, ties: 'Named on the roster', src, ...extra });
  return {
    wars: [
      { id: 'civil-war', label: 'Civil War', from: 1861, to: 1865, count: 3, sides: [{ id: 'union', label: 'Union', count: 2 }, { id: 'confederate', label: 'Confederate', count: 1 }] },
      { id: 'world-war-2', label: 'World War II', from: 1941, to: 1945, count: 1 },
      { id: 'cold-war', label: 'Cold War and later', from: 1947, to: null, count: 0, span: 1 },
    ],
    entries: [
      e('s1', 'civil-war', 'sam', 'A stale name', 'confirmed', [1, 5, 99], { side: 'Union', sg: 'union', gen: 4 }),
      e('s2', 'civil-war', 'zed', 'Zed Alder', 'lead', [2], { side: 'Confederate', sg: 'confederate', unproven: 1 }),
      e('s3', 'civil-war', 'gone', 'Gone Alder', 'confirmed', [1], { side: 'Union', sg: 'union' }),
      e('s4', 'world-war-2', null, 'Al Marsh', 'probable', [2], { years: '1918–1945', rel: 'son of Ivy', via: 'ivy', viaName: 'Ivy Alder' }),
    ],
    likeness: [
      { id: 'sam', name: 'Sam Alder', description: 'A tintype in a dealer listing', why: 'No caption or provenance', url: 'https://example.org/tintype' },
      { id: 'gone', name: 'Gone Alder', description: 'x', why: 'y' },
    ],
    people: 4,
    checked: 7,
    open: ['Read the pension file of Sam Alder'],
  };
}

export function fixtureVisit(): VisitData {
  const who = (id: string, name: string) => ({ id, name, years: '', rel: '' });
  return {
    regions: [
      { id: 'US-WA', label: 'Washington', country: 'United States', places: 1, graves: 0, near: 1 },
      { id: 'US-PA', label: 'Pennsylvania', country: 'United States', places: 1, graves: 1 },
    ],
    entries: [
      { id: 'v1', title: 'Grave of Gus Alder', institution: 'Hillside Cemetery', town: 'Harwell', region: 'Washington', country: 'United States', rg: 'US-WA', kind: 'cemetery', relevance: 'names', people: [who('gus', 'Stale'), who('gone', 'Gone Alder')], what: 'A flat marker', catalogue: 'Section 84', url: 'https://example.org/grave', visit_note: 'Open daily', media: 'm-gus', near_home: 1 },
      { id: 'v2', title: 'The regiment’s monument', institution: 'National Park Service', town: 'Gettysburg', region: 'Pennsylvania', country: 'United States', rg: 'US-PA', kind: 'monument', relevance: 'unit', people: [who('sam', 'Sam Alder')], what: 'Where the regiment stood', catalogue: '', url: 'javascript:alert(1)', visit_note: '', media: 'm-missing' },
    ],
    graves: [
      { place: 'Riverside Cemetery, Millbrook, Pennsylvania', rg: 'US-PA', people: [who('abe', 'Abe Alder'), who('gone', 'Gone Alder')] },
      { place: 'Nowhere', rg: 'US-PA', people: [who('gone', 'Gone Alder')] },
    ],
    unplaced: 3,
  };
}

/** Which saved copies exist: source 1 has every kind, 2 only text; the rest of the entries must be ignored. */
export function fixtureCopies(): SourceCopies {
  return {
    '1': { file: 'sources/0001-parish-register.html', text: 'sources/0001-parish-register.txt', pdf: 'sources/0001-parish-register.pdf', wayback: 'sources/0001-parish-register.wayback.html' },
    '2': { text: 'sources/0002-census.txt', file: '../data/people.json' },
    '5': { file: 'sources/../../secrets.html', text: '/etc/passwd', pdf: 'media/abc123.jpg' },
    'x': { file: 'sources/0009-x.html' },
  } as SourceCopies;
}

/**
 * "Help wanted" as the data build writes it. gus and sam are on the direct line (always open for reports);
 * hal's branch is closed until lee consents; `act-anyone` concerns nobody; `gone` has left the record.
 */
export function fixtureActions(): ActionsData {
  const who = (id: string, name: string) => ({ id, name, years: '', rel: '' });
  const a = (id: string, kind: string, value: string, settles: { id: string; name: string }[], extra: Record<string, unknown> = {}) => ({
    id, title: `Title of ${id}`, kind, question: `What ${id} would settle`, settles: settles.map((p) => ({ ...p, years: '', rel: '' })), branches: ['alder'], unlocks: 'The next generation', value, value_why: 'It names the parents',
    resource: null, cost: 'Free', time: '10 minutes', who: 'anyone', steps: ['Open the register', 'Find the entry'], bring_back: ['The names exactly as written', 'The date', 'A scan of the page'],
    where: { institution: 'County record office', url: 'https://example.org/office', address: '1 High Street', phone: '' }, checked: '2026-05-01', checked_note: 'Opening hours confirmed', src: [1, 99], ...extra,
  });
  return {
    v: 1,
    updated: '2026-05-01',
    resources: [{ id: 'office', name: 'County record office', kind: 'archive', cost: 'Free', cost_checked: '2026-05-01', url: 'https://example.org/office', what: 'Parish registers for Leeds', free_ways: ['Walk in'], how_to_start: ['Bring ID'], notes: '' }],
    actions: [
      a('act-order-cert', 'order-by-post', 'decisive', [who('gus', 'Stale'), who('gone', 'Gone Alder')], { resource: 'office', cost: '$25' }),
      a('act-read-register', 'sign-in-and-read', 'high', [who('sam', 'Sam Alder')]),
      a('act-retry-page', 'free-online-retry', 'high', [who('gus', 'Gus Alder')], { branches: ['brezina'] }),
      a('act-ask-hal', 'ask-family', 'medium', [who('hal', 'Hal Fenn')]),
      a('act-anyone', 'phone-or-email', 'low', []),
      { id: 'not an action id', title: 'Ignored', kind: 'dna', value: 'low', settles: [] },
    ],
  } as ActionsData;
}

/**
 * "Where the trail stops" as the data build writes it. abe (gen 5, direct line: always open for reports) and
 * hal (a closed branch) are ends of line; `gone` has left the record; the counts in the file are stale on purpose.
 */
export function fixtureWalls(): WallsData {
  const w = (id: string, verdict: string, extra: Record<string, unknown> = {}) => ({
    id, list: 'sample', name: 'A stale name', years: '', rel: '', status: 'confirmed', group: 'alder', via: [{ id: 'sam', name: 'Stale' }, { id: 'gone', name: 'Gone' }],
    known: `What is known of ${id}.`, where: { place: 'Millbrook, Tarrow Co., Pennsylvania', from: '1860', to: '1930', then: 'Tarrow County', now: 'Millbrook, Pennsylvania, USA', placed: true }, area: 'Pennsylvania',
    records: [{ record: 'Parish register', covers: '1840–1900', held_by: 'County archive', access: 'free online', url: 'https://example.org/register', note: '' }],
    searched: [{ date: '2026-03-01', where: 'Register index', how: 'Alder, 1855–1865', url: 'https://example.org/index', result: 'nothing', found: '', by: 'this pass' }, { date: '2026-03-02', where: 'Census', how: 'Alder', url: '', result: 'found', found: 'Abe, aged 20', by: 'this pass' }],
    not_yet: [{ record: 'Orphans’ court minutes', why: 'May name a guardian', access: 'film or archive only', where: 'County archive' }],
    candidates: [{ name: 'Zeb Alder of Millbrook', why: 'same surname, a generation older', grade: 'lead' }],
    verdict, verdict_why: 'Unread records exist.', recheck: [{ what: 'Search the register index again', url: 'https://example.org/index', news_would_be: 'An Alder baptism of about 1860' }, { what: 'Newspaper archive', url: '', news_would_be: 'An obituary naming parents' }],
    added: [], last_checked: '2026-03-02', ...extra,
  });
  return {
    v: 1,
    built: '2026-12-24',
    lists: [{ list: 'sample', updated: '2026-12-24', walls: 4 }],
    counts: { total: 99, open: 99, stale: 99, verdict: {}, branch: {} },
    walls: [w('abe', 'open-good', { gen: 5, stale: 1 }), w('hal', 'cold-silent', { group: 'fenn', area: 'England', where: { place: 'York, England', placed: true }, recheck: [{ what: 'Search again', url: '', news_would_be: 'x' }] }), w('mia', 'made-up-verdict', { group: 'brezina', area: 'Not placed', where: { place: '', placed: false }, searched: [], recheck: [] }), w('gone', 'unplaced'), w('abe', 'cold-lost')],
  } as WallsData;
}

/** A record as it is served: with its life story as one document (core/narrative.ts). */
export function withStory<T extends { summary?: string; bio?: string[] }>(p: T): T & { narrative?: string } {
  const narrative = composeNarrative(p.summary, p.bio);
  return narrative ? { ...p, narrative } : p;
}

export function fixtureRaw(): RawData {
  return { meta: fixtureMeta(), people: fixturePeople(), sources: fixtureSources(), media: fixtureMedia(), stories: fixtureStories() };
}

// ---------------------------------------------------------------------------------------------
// a whole app on the memory implementations
// ---------------------------------------------------------------------------------------------

export const ORIGIN = 'https://family.test';
export const ADMIN_EMAIL = 'admin@family.test';
export const PASSWORD = 'Correct-Horse-9';
export const EDGE_KEY = 'what-cloudfront-says';

export interface TestApp {
  app: App;
  /** What expires by itself: tokens, pending sign-ins, rate counters. */
  kv: KV;
  /** The database of record: PostgreSQL in this process, migrated and filled by the real import. */
  db: PgliteDb;
  auth: MemoryAuthProvider;
  blobs: TestBlobs;
  /** The archive bucket of saved source copies (its fake presigned URLs are on `archive.invalid`). */
  archive: TestBlobs;
  /** The test clock, milliseconds. Move it with `advance`. */
  now(): number;
  advance(ms: number): void;
  log: { event: string; fields?: Record<string, unknown> }[];
  /** Every email the API itself sent (security notices), oldest first. Empty when `makeApp` was given its own mailer. */
  outbox: MailMessage[];
  /** The open web, for what an assistant names by its address: put an answer in `files`; `asked` is what was fetched. */
  web: { files: Map<string, WebAnswer>; asked: string[] };
}

/**
 * One migrated, empty database per test process, and one per distinct family imported into it,
 * kept as data-directory dumps: every `makeApp` starts its own database from a dump, which takes a
 * tenth of the time a fresh one does.
 */
let emptyDump: Promise<Blob | File> | undefined;
const seededDumps = new Map<string, Promise<Blob | File>>();
const START = Date.parse('2026-06-01T12:00:00Z');

function emptyDatabase(): Promise<Blob | File> {
  emptyDump ??= (async () => {
    const db = new PgliteDb();
    await migrate(db);
    const dump = await db.snapshot();
    await db.close();
    return dump;
  })();
  return emptyDump;
}

/** A database holding `raw`, imported the way a workspace is (db/importer.ts). */
export function seededDatabase(raw: RawData): PgliteDb {
  const key = hashOf(raw);
  let dump = seededDumps.get(key);
  if (!dump) {
    dump = (async () => {
      const db = new PgliteDb({ from: await emptyDatabase() });
      await importWorkspace(db, raw, { nowMs: START - 86400_000 });
      const out = await db.snapshot();
      await db.close();
      return out;
    })();
    seededDumps.set(key, dump);
  }
  const from = dump;
  const db = new PgliteDb({ from: () => from });
  opened.add(db);
  return db;
}

/**
 * Every database a test opened through `seededDatabase` or `makeApp`. Each is a whole Postgres in
 * memory, so they are closed after the test that opened them (test/setup.ts): left open, a test file
 * holds several gigabytes by its last test.
 */
const opened = new Set<PgliteDb>();
export async function closeDatabases(): Promise<void> {
  const all = [...opened];
  opened.clear();
  await Promise.all(all.map((db) => db.close().catch(() => undefined)));
  closeStores();
}

/** A database as a new deployment has it after its first migration: the schema, and nobody in it. */
function newDatabase(): PgliteDb {
  const db = new PgliteDb({ from: () => emptyDatabase() });
  opened.add(db);
  return db;
}

/** `empty`: nothing was ever imported (`raw` and `extras` say nothing then). `extras`: also publish service by war, places to see and the saved-copy list (a current data build). */
export function makeApp(opts: { raw?: RawData; empty?: boolean; idTokenTtl?: number; extras?: boolean; archive?: boolean; auth?: Pick<MemoryAuthOptions, 'emailCodes' | 'firstSignIn'>; selfContributions?: 'approve-first' | 'publish-then-review'; mailer?: Mailer; noticeTimeoutMs?: number; wait?: (ms: number) => Promise<void>; startCopies?: () => Promise<void>; partSizes?: { index?: number; media?: number; tags?: number }; treeRevalidateMs?: number } = {}): TestApp {
  let clock = START;
  const now = () => clock;
  const given = opts.raw ?? fixtureRaw();
  const raw: RawData = { meta: given.meta, people: given.people, sources: given.sources, media: given.media, stories: given.stories };
  if (opts.extras) {
    raw.service = given.service ?? fixtureService();
    raw.visit = given.visit ?? fixtureVisit();
    raw.copies = given.copies ?? fixtureCopies();
    raw.actions = given.actions ?? fixtureActions();
    raw.walls = given.walls ?? fixtureWalls();
  }
  if (given.journeys !== undefined) raw.journeys = given.journeys;
  if (given.structured !== undefined) raw.structured = given.structured;
  const { kv, accounts, blobs, archive } = testStores(now);
  const db = opts.empty ? newDatabase() : seededDatabase(raw);
  archive.host = 'archive.invalid';
  const auth = new MemoryAuthProvider({ now, store: accounts, idTokenTtl: opts.idTokenTtl, ...(opts.auth ?? {}) });
  // Every account belongs to a person. A test that seeds a user straight into the identity provider
  // gets the account row with it, as the account of the next living adult nobody has taken
  // (`seedAccount` names the person instead). The row is written before the next request is served.
  const pending: Promise<unknown>[] = [];
  const spare = ['uma', 'pip', 'fay', 'ana', 'tom', 'lee', 'bea'];
  const seedUser = auth.seedUser.bind(auth);
  auth.seedUser = (input) => {
    const user = seedUser(input);
    const personId = (input as { personId?: string }).personId ?? spare.shift();
    if (personId) {
      const at = spare.indexOf(personId);
      if (at >= 0) spare.splice(at, 1);
      pending.push(insertAccount(db, { id: user.sub, personId, email: user.email, givenName: input.givenName, familyName: input.familyName, role: input.admin ? 'admin' : 'member', status: 'active', invitedBy: 'fixture', settled: true }, new Date(now()).toISOString()));
    }
    return user;
  };
  const log: TestApp['log'] = [];
  const mailer = new MemoryMailer();
  const files = new Map<string, WebAnswer>();
  const web = new MemoryWebFetcher(files);
  const inner = createApp({
    config: { siteOrigin: ORIGIN, extraOrigins: [], siteTitle: 'Test family', emailCodes: opts.auth?.emailCodes !== false, secureCookies: true, edgeKey: EDGE_KEY, selfContributions: opts.selfContributions },
    // the real image processing (sharp), run in this process against the in-memory bucket
    images: localImageProcessor(blobs),
    auth,
    verifier: auth.verifier(),
    kv,
    db,
    blobs,
    archive: opts.archive === false ? undefined : archive,
    now,
    log: (event, fields) => log.push({ event, fields }),
    mailer: opts.mailer ?? mailer,
    web,
    noticeTimeoutMs: opts.noticeTimeoutMs,
    // nobody waits in a test, unless it is about the waiting
    wait: opts.wait ?? (async () => undefined),
    startCopies: opts.startCopies,
    // tests look at what they just wrote: no trusting a loaded tree for a while
    treeRevalidateMs: opts.treeRevalidateMs ?? 0,
    treePartSizes: opts.partSizes,
  });
  const app: App = {
    deps: inner.deps,
    async handle(req) {
      if (pending.length) await Promise.all(pending.splice(0));
      return inner.handle(req);
    },
  };
  return { app, kv, db, auth, blobs, archive, now, advance: (ms) => (clock += ms), log, outbox: mailer.sent, web: { files, asked: web.asked } };
}

/**
 * The app behind the function's own handler, which refuses what did not come through CloudFront: the way to test that.
 * (`t.app` itself, as the local server, refuses nobody.) `lines` is what the handler wrote to the log.
 */
export function behindTheDoor(t: TestApp, edgeKey: string | undefined = EDGE_KEY): { call: (event: ApiGatewayV2Event) => Promise<ApiGatewayV2Result>; lines: string[]; built: () => number } {
  const lines: string[] = [];
  let built = 0;
  const call = lambdaHandler(() => { built++; return t.app; }, { edgeKey, now: t.now, log: (line) => lines.push(line) });
  return { call, lines, built: () => built };
}

/**
 * Replaces the record with another build of it, as a new import would (people, sources, pictures,
 * chapters and notebooks that changed are updated in place).
 */
export async function reimport(t: TestApp, raw: RawData): Promise<void> {
  await importWorkspace(t.db, raw, { nowMs: t.now() });
  t.app.deps.tree.invalidate();
}

export interface Reply {
  status: number;
  headers: Record<string, string>;
  setCookies: string[];
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  raw: HttpRes;
}

/** A browser-like client: sends `X-FH: 1` and `Origin` on writes and keeps cookies by path. */
export class Client {
  readonly jar = new Map<string, { value: string; path: string }>();

  constructor(private readonly app: App) {}

  cookie(name: string): string | undefined {
    return this.jar.get(name)?.value;
  }

  async send(
    method: string,
    url: string,
    body?: unknown,
    opts: { headers?: Record<string, string>; csrf?: boolean; origin?: string | null; cookies?: boolean } = {},
  ): Promise<Reply> {
    const q = url.indexOf('?');
    const path = q >= 0 ? url.slice(0, q) : url;
    const query: Record<string, string> = {};
    if (q >= 0) for (const [k, v] of new URLSearchParams(url.slice(q + 1))) query[k] = v;
    const headers: Record<string, string> = {};
    if (method !== 'GET') {
      if (opts.csrf !== false) headers['x-fh'] = '1';
      if (opts.origin !== null) headers['origin'] = opts.origin ?? ORIGIN;
    }
    if (body !== undefined) headers['content-type'] = 'application/json';
    Object.assign(headers, opts.headers ?? {});
    const cookies: Record<string, string> = {};
    if (opts.cookies !== false) {
      for (const [name, c] of this.jar) {
        if (path === c.path || path.startsWith(c.path.endsWith('/') ? c.path : c.path + '/') || c.path === '/') cookies[name] = c.value;
      }
    }
    const req: HttpReq = { method, path, query, headers, cookies, body: body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body) };
    const res = await this.app.handle(req);
    for (const set of res.cookies ?? []) {
      const [pair, ...attrs] = set.split(';').map((s) => s.trim());
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      const pathAttr = attrs.find((a) => a.toLowerCase().startsWith('path='))?.slice(5) ?? '/';
      const maxAge = attrs.find((a) => a.toLowerCase().startsWith('max-age='))?.slice(8);
      if (maxAge === '0' || value === '') this.jar.delete(name);
      else this.jar.set(name, { value, path: pathAttr });
    }
    let parsed: unknown = undefined;
    if (res.body) {
      try {
        parsed = JSON.parse(res.body);
      } catch {
        parsed = res.body;
      }
    }
    return { status: res.status, headers: res.headers ?? {}, setCookies: res.cookies ?? [], body: parsed, raw: res };
  }

  get(url: string, opts?: Parameters<Client['send']>[3]): Promise<Reply> {
    return this.send('GET', url, undefined, opts);
  }
  post(url: string, body?: unknown, opts?: Parameters<Client['send']>[3]): Promise<Reply> {
    return this.send('POST', url, body ?? {}, opts);
  }
  put(url: string, body?: unknown, opts?: Parameters<Client['send']>[3]): Promise<Reply> {
    return this.send('PUT', url, body ?? {}, opts);
  }
  patch(url: string, body?: unknown, opts?: Parameters<Client['send']>[3]): Promise<Reply> {
    return this.send('PATCH', url, body ?? {}, opts);
  }
  del(url: string, opts?: Parameters<Client['send']>[3]): Promise<Reply> {
    return this.send('DELETE', url, undefined, opts);
  }
}

/**
 * Finishes a sign-in that has passed the password (`first` is the answer of `POST /api/auth/login`):
 * sets up an authenticator app when the account has no second factor yet, otherwise answers with
 * the code its authenticator shows or with the emailed one.
 */
export async function secondFactor(t: TestApp, c: Client, email: string, first: Reply): Promise<Reply> {
  if (first.body.next === 'setup') {
    const key = await c.post('/api/auth/mfa/setup/totp');
    if (key.status !== 200) return key;
    return c.post('/api/auth/mfa/setup/verify', { code: totpNow(key.body.secret, t.now()) });
  }
  return c.post('/api/auth/mfa/code', { code: first.body.factor === 'email' ? t.auth.lastCode(email) : t.auth.totpCode(email) });
}

/** Password, then the second factor. The reply is the last step's: `{user}` and the session cookies when all went well. */
export async function signIn(t: TestApp, c: Client, email: string, password = PASSWORD): Promise<Reply> {
  const first = await c.post('/api/auth/login', { email, password });
  return first.status === 200 ? secondFactor(t, c, email, first) : first;
}

/** Who the fixtures' admin is in the tree: a living adult no test invites. */
export const ADMIN_PERSON = 'mia';

/**
 * An account made directly (no registration): a confirmed user with an authenticator app, and its
 * account row, tied to a person. Every account belongs to a person.
 */
export async function seedAccount(t: TestApp, input: { email: string; personId: string; admin?: boolean; givenName?: string; familyName?: string; mfa?: 'totp' | 'email' | 'both' | null }): Promise<string> {
  const seed = { email: input.email, password: PASSWORD, givenName: input.givenName ?? 'Rel', familyName: input.familyName ?? 'Ative', admin: input.admin, mfa: input.mfa === null ? undefined : (input.mfa ?? 'totp'), personId: input.personId };
  return t.auth.seedUser(seed).sub;
}

/** Seeds a confirmed admin (with an authenticator app) and returns a signed-in client for them. */
export async function signInAdmin(t: TestApp, personId = ADMIN_PERSON): Promise<Client> {
  await seedAccount(t, { email: ADMIN_EMAIL, personId, admin: true, givenName: 'Ada', familyName: 'Admin' });
  const c = new Client(t.app);
  const r = await signIn(t, c, ADMIN_EMAIL);
  if (r.status !== 200 || !r.body.user) throw new Error('admin login failed');
  return c;
}

/** The person the fixtures invite relatives as, unless a test says otherwise: a living adult. */
export const INVITEE = 'bea';
/** Living adults of the fixture family, in the order further relatives of one test are invited as. */
const INVITEES = ['bea', 'fay', 'lee', 'uma', 'pip', 'ana', 'tom'];

/** An invite for one person, made the way an admin's would be (straight into the table). Returns the code. */
export async function inviteFor(t: TestApp, personId = INVITEE, createdBy = 'fixture-admin', expiresDays = 30): Promise<string> {
  return (await createInvite(t.db, { personId, expiresDays }, createdBy, t.now())).code;
}

/**
 * Registers, confirms and signs in an ordinary relative through the real routes (setting up an
 * authenticator app on the way). An invite works once and a person has one account: when
 * `inviteCode` has already been spent by an earlier relative of the same test, this one gets an
 * invite of their own, for the next living adult who has no account yet.
 */
export async function signUpRelative(t: TestApp, inviteCode: string, email: string, givenName = 'Rel', familyName = 'Ative', opts: { confirmIdentity?: boolean } = {}): Promise<Client> {
  const c = new Client(t.app);
  const found = await findInvite(t.db, inviteCode, t.now());
  if (!found || found.usedBy !== null) {
    const taken = new Set((await t.db.query<{ person_id: string }>('SELECT person_id FROM fh.account')).map((r) => r.person_id));
    const next = INVITEES.find((id) => !taken.has(id));
    if (!next) throw new Error('the fixture family has no living adult left to invite');
    inviteCode = await inviteFor(t, next);
  }
  const reg = await c.post('/api/auth/register', { email, password: PASSWORD, givenName, familyName, inviteCode });
  if (reg.status !== 200) throw new Error(`register failed: ${reg.status}`);
  const conf = await c.post('/api/auth/confirm', { email, code: t.auth.lastCode(email), password: PASSWORD });
  if (conf.status !== 200) throw new Error(`confirm failed: ${conf.status}`);
  const login = await signIn(t, c, email);
  if (login.status !== 200 || !login.body.user) throw new Error(`login failed: ${login.status}`);
  // the first step of the setup: "Is this you?" — yes. (The later steps can wait; the site is open.)
  if (opts.confirmIdentity !== false) {
    const yes = await c.post('/api/setup/identity', { confirm: true });
    if (yes.status !== 200 || !yes.body.settled) throw new Error(`identity not settled: ${yes.status}`);
  }
  return c;
}

/**
 * Makes an account the account of another person, as an administrator does on the Users page
 * (members cannot choose who they are). The link is an administrator's, so it counts at once.
 */
export async function claim(who: Client, personId: string): Promise<void> {
  const sub = (await who.get('/api/me')).body.user.sub as string;
  const { deps } = (who as unknown as { app: TestApp['app'] }).app;
  const before = await deps.profiles.get(sub, { fresh: true });
  if (before.personId === personId) return;
  await deps.profiles.relink(sub, personId, 'fixture-admin');
  // the member is asked "Is this you?" about the new person, and says yes
  await deps.setup.confirmIdentity({ sub } as never, { confirm: true });
  deps.research.invalidate();
  deps.forgetUser(sub);
}

/**
 * Lets each personal token an administrator has made so far act as one (a token made later needs `admin: true`,
 * or this again); `on` false takes it away from them all.
 */
export async function lendRights(admin: Client, on = true): Promise<void> {
  for (const { id } of (await admin.get('/api/me/tokens')).body as { id: string }[]) {
    const r = await admin.patch(`/api/me/tokens/${id}`, { admin: on });
    if (r.status !== 200) throw new Error(`the token's right was not set: ${r.status}`);
  }
}

/** Who a request with this token is, as a tool or a route that takes one is told. */
export const bearerOf = async (t: TestApp, token: string): Promise<SessionUser> => (await t.app.deps.bearerUser({ method: 'POST', path: '/mcp', query: {}, headers: { authorization: `Bearer ${token}` }, cookies: {}, body: null }))!;
/** One change to a page as the holder of this token sends it to wait, with nothing filled in or refused by the tool's own reading. Its id. */
export async function sentToWait(t: TestApp, token: string, personId: string, op: Record<string, unknown>): Promise<string> {
  const { change } = await t.app.deps.profileEdits.submit(await bearerOf(t, token), personId, { op, sources: [{ kind: 'link', url: 'https://example.org/a', title: 'A register', says: 'It says so.', read: 'image' }] }, { via: 'mcp' });
  const [{ status }] = await t.db.query<{ status: string }>('SELECT status FROM fh.suggestion WHERE id = $1', [change.id]);
  if (status !== 'pending') throw new Error(`the change did not wait: ${status}`);
  return change.id;
}

export const goodSources = [{ title: 'Parish register', url: 'https://example.org/register/12' }];
/** The same as an assistant has to give it: with what it says of the fact, and how it was read (core/cited.ts). */
export const agentSources = [{ ...goodSources[0]!, says: 'It says so.', read: 'image' as const }];
/**
 * A tool's arguments written short, for the tests that are about something else: a new source without what it says and
 * how it was read is given both, and each change and record of update_person that names no source of its own gets those
 * of the call, and a note saying why. (What is refused without them: test/mcp-sourced.test.ts, which sends its calls as they stand.)
 */
export function asAssistant(name: string, args: Record<string, unknown>): Record<string, unknown> {
  type Rec = Record<string, unknown>;
  const full = (list: unknown): unknown => (Array.isArray(list) ? list.map((s: Rec) => (s?.title && (s.url || s.citation) ? { says: 'It says so.', read: 'image', ...s } : s)) : list);
  if (!Array.isArray(args.sources)) return args;
  const sources = full(args.sources) as Rec[];
  if (name !== 'update_person') return { ...args, sources };
  const own = sources.map((s) => (s.ref && s.title ? { ref: s.ref } : s));
  const each = (list: unknown): unknown => (Array.isArray(list) ? list.map((p: Rec) => ({ ...(p.op ? { note: 'The register is nearer to it.' } : {}), ...p, ...(p.sources !== undefined ? { sources: full(p.sources) } : p.op === 'picture-add' ? {} : { sources: own }) })) : list);
  const shared = sources.filter((s) => s.ref);
  const { sources: _all, ...rest } = args;
  return { ...rest, ...(shared.length ? { sources: shared } : {}), ...(args.changes ? { changes: each(args.changes) } : {}), ...(args.records ? { records: each(args.records) } : {}) };
}

/** Where a test photograph says it was taken (a made-up spot): degrees, minutes, seconds as EXIF rationals. */
export const TEST_GPS = { GPSLatitudeRef: 'N', GPSLatitude: '53/1 57/1 30/1', GPSLongitudeRef: 'W', GPSLongitude: '1/1 4/1 52/1' };

/**
 * A real picture as a phone would send it: `width`×`height` stored pixels, an EXIF block with camera,
 * capture time and a GPS position, and (with `orientation`) the tag that says how to turn it.
 * A JPEG, PNG or TIFF by `type`.
 */
export async function photo(opts: { type?: string; width?: number; height?: number; orientation?: number } = {}): Promise<Buffer> {
  const { type = 'image/jpeg', width = 48, height = 32, orientation } = opts;
  // the top-left quarter is black and the rest white, so a turn can be seen in the pixels
  const pixels = Buffer.alloc(width * height * 3, 255);
  for (let y = 0; y < height / 2; y++) for (let x = 0; x < width / 2; x++) pixels.fill(0, (y * width + x) * 3, (y * width + x) * 3 + 3);
  let img = sharp(pixels, { raw: { width, height, channels: 3 } });
  img = type === 'image/png' ? img.png() : type === 'image/tiff' ? img.tiff() : img.jpeg({ quality: 90 });
  img = img.withExif({ IFD0: { Make: 'TestPhone', Model: 'Model 7', Software: 'Camera 1.0' }, IFD2: { DateTimeOriginal: '2026:05:01 10:20:30' }, IFD3: TEST_GPS });
  if (orientation) img = img.withMetadata({ orientation });
  return img.toBuffer();
}

/** The EXIF tag ids of IFD0 in an EXIF block (sharp's `metadata().exif`), and whether it points to a GPS IFD (tag 0x8825). */
export function exifTags(exif: Buffer | undefined): { tags: number[]; gps: boolean } {
  if (!exif) return { tags: [], gps: false };
  const start = exif.indexOf('Exif\0\0') === 0 ? 6 : 0;
  const tiff = exif.subarray(start);
  const le = tiff.toString('latin1', 0, 2) === 'II';
  const u16 = (o: number) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const ifd = u32(4);
  const tags: number[] = [];
  for (let i = 0, n = u16(ifd); i < n; i++) tags.push(u16(ifd + 2 + i * 12));
  return { tags, gps: tags.includes(0x8825) };
}

/**
 * Asks for an upload and "sends" the file to the store, as a browser's PUT to the presigned URL would.
 * A picture (JPEG, PNG, TIFF) is sent as real bytes (`bytes`, else a small photograph with a GPS
 * position, see `photo`), announced at its real size; anything else only by its size. `sentSize`
 * stores a file of that size that is not the announced one; `send: false` stores nothing.
 * Returns the upload id.
 */
export async function uploadFile(t: TestApp, c: Client, file: { name?: string; type?: string; size?: number; bytes?: Uint8Array } = {}, opts: { send?: boolean; sentSize?: number } = {}): Promise<string> {
  const type = file.type ?? 'image/jpeg';
  const real = opts.send !== false && opts.sentSize === undefined && ['image/jpeg', 'image/png', 'image/tiff'].includes(type);
  const bytes = real ? (file.bytes ?? (await photo({ type }))) : undefined;
  const body = { name: file.name ?? 'certificate.jpg', type, size: bytes ? bytes.length : (file.size ?? 2048) };
  const r = await c.post('/api/uploads', body);
  if (r.status !== 200) throw new Error(`upload refused: ${r.status} ${JSON.stringify(r.body)}`);
  const key = new URL(r.body.upload.url).pathname.slice(1);
  if (bytes) await t.blobs.putBytes(key, bytes, type);
  else if (opts.send !== false) t.blobs.putObject(key, opts.sentSize ?? body.size, body.type);
  return r.body.upload.id as string;
}
