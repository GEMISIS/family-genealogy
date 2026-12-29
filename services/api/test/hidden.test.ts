/**
 * What an administrator hides is shown to nobody else, and what they remove for good is gone: one table of
 * everything that can be hidden or removed, each checked against every route a member can read and every tool an
 * assistant can call. A new GET route or read tool has to be named here (the first test says so), and a new thing
 * that can be hidden has to have a case, so that a read which forgets the check is found.
 *
 * Every hidden value in the family below begins with "Zan", or is a date nothing else has.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MODERATED, PERSON_FIELDS } from '../src/core/admin';
import { createGroupInvite } from '../src/core/invites';
import type { Person, RawData } from '../src/core/types';
import { buildSnapshot } from '../src/core/snapshot';
import { importWorkspace, readWorkspace } from '../src/db/importer';
import { HIGHLIGHT_KINDS } from '../src/mcp/highlights';
import { TOOLS } from '../src/mcp/tools';
import { routes } from '../src/router';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, fixtureActions, fixtureCopies, fixtureMedia, fixturePeople, fixtureRaw, fixtureService, fixtureVisit, fixtureWalls, goodSources, inviteFor, lendRights, makeApp, reimport, signIn, signInAdmin, signUpRelative, uploadFile, asAssistant } from './fixtures';

const self = [{ kind: 'self', note: 'Zannote of how I know' }];
const register = [{ kind: 'link', url: 'https://example.org/register', title: 'Register' }];

/** The fixture family with something of every kind to hide. `later`: the same family after more research (every record has changed). */
function family(later = false): RawData {
  const raw = fixtureRaw();
  const extra: Record<string, Partial<Person>> = {
    gus: {
      years: '1907 – 1989', rel: 'Zanrelation', side: 'zanside', group: 'zangroup',
      born: { d: '7 Jul 1907', p: 'Zanbirth Town, England', cc: 'GB', rg: 'ENG' }, died: { d: '9 Nov 1989', p: 'Zandeath Town' }, buried: { p: 'Zanburial Cemetery', u: 'https://example.org/Zanmemorial' },
      aka: ['Zanalias Alder'], evidence: 'Zanevidence of his birth.', summary: 'Zansummary.', bio: ['Zanbiography.'], wall: 'Zanwall.', changes: 'Zanchanges.',
      lived: 'Zanhome, England (1961 census) → Zantown', timeline: [{ d: '1950', t: 'Moved to Leeds', s: [5] }, { d: '2 Feb 1971', t: 'Zanline one', s: [5] }, { d: '1972', t: 'Zanline two', s: [] }],
      spouses: [{ id: 'ivy', m: 'Zanwedding, 1931' }], leadParents: ['nil'], adoptive: ['hal'], steps: [{ id: 'rex', via: 'ivy', kind: 'step' }], media: ['m-gus', 'm-zan'],
    },
    ivy: { spouses: [{ id: 'gus' }, { id: 'rex' }] },
    otto: { media: ['m-zan'], steps: [{ id: 'gus', via: 'ivy', kind: 'step' }, { id: 'nil', via: 'zed', kind: 'step' }] },
    ike: { relVia: 'zed' },
    nil: { possible: 3 },
    val: { relVia: 'abe' },
    zed: { name: 'Zandra Zanperson', born: { d: 'c. 1830', p: 'Zancradle, Finland', cc: 'FI' }, media: ['m-zan'], evidence: 'Zanabout her.', summary: 'Zanlife of hers.', aka: ['Zanother'], timeline: [{ d: '1851', t: 'Zanevent of hers', s: [2] }], lived: 'Zanplace' },
  };
  raw.people = fixturePeople().map((p) => ({ ...p, ...extra[p.id], ...(later ? { prefix: 'Dr' } : {}) }));
  raw.media = [...fixtureMedia(), { id: 'm-zan', file: 'p/zan111.jpg', w: 10, h: 12, people: ['gus', 'otto', 'zed'], kind: 'photo', caption: 'Zanpicture', avatarFor: 'otto', avatar: 'p/zan222.jpg' }].map((m) => (later ? { ...m, credit: 'The family' } : m));
  raw.sources = raw.sources.map((s) => (later ? { ...s, says: `${s.says} (read again)` } : s));
  raw.service = fixtureService();
  raw.service.entries = raw.service.entries.map((e) => (e.id === 's2' ? { ...e, unit: 'Zanunit' } : e));
  raw.copies = fixtureCopies();
  raw.visit = fixtureVisit();
  raw.visit.entries[0].media = 'm-zan';
  raw.stories[0].hero = 'm-zan';
  raw.stories[0].people = ['gus', 'zed'];
  raw.actions = fixtureActions();
  raw.walls = fixtureWalls();
  raw.walls.walls.push({ ...raw.walls.walls[0], id: 'zed', known: 'Zanknown of her.' });
  raw.journeys = { journeys: [{ id: 'zan-voyage', title: 'Zanvoyage', kind: 'relocation', from: 'Zanport, England', to: 'York, England', depart: '1935', means: 'rail', grade: later ? 'confirmed' : 'probable', summary: 'Zanjourney told.', people: [{ id: 'gus' }, { id: 'otto', note: 'Zantraveller.' }, { id: 'zed' }], src: [2] }] };
  raw.structured = {
    milestones: [{ person_id: 'gus', kind: 'office', title: 'Zanoffice', date: '1940', year: 1940, note: 'Zanoffice held twice.', grade: 'confirmed', src: [1] }, { person_id: 'zed', kind: 'office', title: 'Zanpost of hers', date: '1852', year: 1852, grade: 'confirmed', src: [] }],
    occupations: [{ person_id: 'zed', title: 'Zantrade', from: '1850', from_year: 1850, grade: 'confirmed', src: [1] }, { person_id: 'gus', title: 'Zanwork', from: '1941', from_year: 1941, grade: 'confirmed', src: [1] }],
    associations: [{ person_id: 'zed', other_person_id: 'sam', other_name: 'Sam', kind: 'witness', note: 'Zantie.', src: [2] }],
    alternate_facts: [
      { person_id: 'gus', field: 'birth_date', preferred: '7 Jul 1907', alternate: '8 Aug 1908', src: [2] }, { person_id: 'gus', field: 'death_date', preferred: '9 Nov 1989', alternate: '8 Dec 1988', src: [2] },
      { person_id: 'gus', field: 'burial_place', alternate: 'Zanrival Cemetery', src: [2] }, { person_id: 'zed', field: 'birth_place', alternate: 'Zanrival of hers', src: [2] },
    ],
    names: [{ person_id: 'gus', kind: 'married', full: 'Zanfile Name', src: [2] }, { person_id: 'zed', kind: 'title', full: 'Zantitle', src: [2] }],
  };
  // the numbers the data build writes, which are of everybody
  raw.meta = { ...raw.meta, ancestors: 99, generations: 99, walls: { total: 99, open: 99 }, earliestYear: 1799, earliestLeadYear: 1788, kept: 99, added: 99 };
  return raw;
}

interface World {
  t: TestApp;
  admin: Client;
  bea: Client;
  lee: Client;
  /** An assistant of Lee's. */
  token: string;
}

/** `approve-first`: what Lee asks for waits, for the cases about what is waiting (and for what an assistant sends, which waits by the same rules). */
async function world(memberChanges?: 'approve-first'): Promise<World> {
  const t = makeApp({ raw: family(), extras: true, memberChanges });
  // (its places are on the map: `POST /api/places/near`)
  await t.db.execute("UPDATE fh.place SET latitude = 54.5, longitude = -1.5 WHERE name LIKE 'Zan%'");
  t.app.deps.tree.invalidate();
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, lee, token: (await lee.post('/api/me/tokens', { label: 'Agent' })).body.token as string };
}

const ok = <T extends { status: number; body: unknown }>(r: T): T => {
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBeLessThan(300);
  return r;
};
const change = (c: Client, personId: string, op: unknown, sources: unknown[] = self) => c.post(`/api/people/${personId}/profile/changes`, { op, sources });
/** A change Lee makes, kept by an administrator where it waits. */
async function kept(w: World, personId: string, op: unknown, sources?: unknown[]): Promise<string> {
  w.t.advance(1000);
  const { applied, change: { id } } = ok(await change(w.lee, personId, op, sources)).body;
  if (!applied) ok(await w.admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve' }));
  return id as string;
}
/** An administrator approves all that waits in the first contribution (nothing, where a member's own shows at once). */
async function approveStory(w: World): Promise<void> {
  if (w.t.app.deps.config.memberChanges !== 'approve-first') return;
  const c = (await w.admin.get('/api/admin/contributions')).body.contributions[0] as { id: string; events: { id: string }[]; pictures: { id: string }[] };
  ok(await w.admin.post(`/api/admin/contributions/${c.id}/decision`, { decision: 'approve', events: c.events.map((e) => e.id), pictures: c.pictures.map((p) => p.id) }));
}
/** Lee looked for them in vain: the words tried say what the case hides. */
const searched = async (w: World, personId: string, terms: string): Promise<void> => void ok(await w.lee.post(`/api/people/${personId}/searches`, { where: 'Tarrow register', terms, result: 'nothing' }));
const row = async (w: World, sql: string) => (await w.t.db.query<Record<string, unknown>>(sql))[0];

// ---------------------------------------------------------------------------------------------
// everything a member can read
// ---------------------------------------------------------------------------------------------

/** Every id of the family, asked for at once: someone hidden is then `missing`, as an id nobody has. */
const EVERYONE = fixturePeople().map((p) => p.id).join(',');

/**
 * What to put for each `:name` of a route, and what to ask of those that take a query. Null: about the caller's own
 * account alone. A POST that only reads (what is asked may not stand in an address) is here as well, under
 * "POST <path>", with the bodies to send it: nothing tells one from a POST that writes, so whoever adds one lists it.
 */
const READS: Record<string, ((people: string[]) => string[]) | null> = {
  '/api/me/tokens': null, '/api/me/connections': null, '/api/shares/:token': null,
  '/api/me': () => [''], '/api/me/start': () => [''], '/api/me/family': () => [''], '/api/setup': () => [''], '/api/actions/proposals': () => [''],
  // (what an uploaded or a waiting picture's file says is not text: whether they open is asked in their own cases)
  '/api/story/pictures/:id/file': null, '/api/uploads/:id/file': null, '/api/media/file/:name': null, '/api/sources/:n/files/:fileId': null, '/api/sources/:n/copy': null,
  '/api/me/story': () => [''], '/api/me/approvals': () => [''], '/api/me/assistant-changes': () => [''], '/api/suggestions': () => [''], '/api/shares': () => [''], '/api/review/sets/:id': () => [],
  '/api/meta': () => [''], '/api/home': (p) => ['', ...p.map((x) => `?as=${x}`)], '/api/people': (p) => ['', ...p.map((x) => `&as=${x}`)].map((as) => `?ids=${EVERYONE}${as}`), '/api/index': () => ['', '?part=0', '?part=1'], '/api/surnames': () => [''], '/api/stories': () => [''], '/api/service': () => [''], '/api/visit': (p) => ['', '?ids=v1,v2', '?limit=200', '?q=zan&limit=200', '?order=page', '?order=page&limit=1&offset=1', '?order=page&q=zan', '?order=page&rel=names', '?graves=~near', '?graves=US-PA', '?graves=~else', ...p.flatMap((x) => [`?people=${x}`, `?order=page&person=${x}`, `?first=${x}&limit=200`])], '/api/actions': () => [''], '/api/walls': () => ['?limit=200'],
  '/api/media': () => ['', '?part=0'], '/api/media/tags': () => ['', '?part=0'], '/api/research/open': () => [''], '/api/journeys': (p) => ['', '?limit=50', '?q=zan', '?q=1935', '?ids=zan-voyage', '?match=words&q=zan%201935', ...p.flatMap((x) => [`?person=${x}`, `?first=${x}&limit=50`, `?family=1&as=${x}`, `?family=1&leads=1&as=${x}`])], '/api/journeys/arcs': () => [''], '/api/times/eras': () => [''], '/api/conflicts': () => [''], '/api/enslaved': () => [''],
  '/api/pictures': (p) => ['', '?all=1', '?q=zan', '?all=1&q=zan', '?ids=m-gus,m-zan', ...p.flatMap((x) => [`?person=${x}`, `?person=${x}&order=profile`, `?line=ancestors&leads=1&as=${x}`, `?first=${x}`])],
  '/api/namesakes': () => ['Gus Alder', 'Zandra Zanperson', 'Ivy Alder', 'Zanalias Alder', 'Zanfile Name', 'Zansite Name'].map((n) => `?name=${encodeURIComponent(n)}`), '/api/places/known': () => ['', '?limit=300', '?q=zan&limit=300'], 'POST /api/places/near': () => ['{"lat":54.5,"lon":-1.5,"limit":10}', '{"lat":54.51,"lon":-1.52,"year":1961,"limit":10}'],
  '/api/places': () => ['?scope=all'], '/api/places/births': () => [''], '/api/places/homes': () => [''], '/api/places/alive': () => [''],
  '/api/people/:id': (p) => [...p, ...p.slice(1).map((x) => `${p[0]}?as=${x}`)], '/api/people/:id/ancestors': (p) => p.flatMap((x) => [x, `${x}?leads=1&as=${p[0]}`]), '/api/people/:id/life': (p) => p, '/api/people/:id/names': (p) => p, '/api/people/:id/links': (p) => p, '/api/people/:id/profile': (p) => p, '/api/people/:id/profile/history': (p) => p, '/api/people/:id/searches': (p) => p, '/api/walls/:id': (p) => p,
  '/api/research/scope': (p) => p.map((x) => `?personId=${x}`), '/api/tree': (p) => p.map((x) => `?root=${x}&up=3&down=2&leads=1`), '/api/tree/relative': (p) => p.map((x) => `?from=${x}`), '/api/relationship': (p) => p.slice(1).flatMap((x) => [`?a=${p[0]}&b=${x}`, `?a=${x}&b=${p[0]}&as=${x}`]),
  '/api/search': () => ['?q=zan&limit=200', '?q=7%20Jul', '?limit=200', '?limit=200&as=kit'], '/api/sources': () => ['?limit=200'], '/api/sources/:n': () => ['1', '2', '5', '100001'], '/api/sources/:n/files': () => ['1', '2'],
  '/api/media/:id': () => ['m-gus', 'm-zan'], '/api/stories/:slug': (p) => ['the-alders', `the-alders?as=${p[0]}`], '/api/journeys/:id': () => ['zan-voyage'], '/api/actions/:id': () => ['act-order-cert'],
  // (every place the family has, in years when those who are hidden were there; the globe's marks by their point and by their region)
  '/api/family/places': (p) => ['', ...p.map((x) => `?as=${x}`)], '/api/family/homes': (p) => ['', ...p.map((x) => `?as=${x}`)], '/api/family/journeys': (p) => ['', ...p.map((x) => `?as=${x}`)],
  '/api/family/people': (p) => ['', ...p.map((x) => `&as=${x}`)].flatMap((as) => [...[1910, 1935, 1950, 1965, 1980, 2024].map((y) => `?place=GB/ENG,GB/WLS,GB/,FR/,US/PA,US/,CZ/&year=${y}${as}`), ...['x:-1.50,54.50', 'r:GB/ENG', 'r:GB/', 'r:GB/WLS', 'r:US/PA', 'r:FR/'].map((h) => `?home=${h}${as}`)]),
  '/api/family/events': (p) => ['', ...p.map((x) => `&as=${x}`)].flatMap((as) => [`?from=1000&to=2030&leads=1${as}`, `?spans=1900-1949,1950-2030&top=24&leads=1${as}`]),
  '/api/conflicts/:id': () => ['civil-war', 'world-war-2'], '/api/battles/:id': () => ['civil-war:shiloh'], '/api/enslaved/:id': () => ['none'], '/api/times': () => ['?year=1945', '?year=1965', '?year=1980', '?year=1864'],
};
/** The same for the tools that only read. */
const TOOL_READS: Record<string, ((people: string[]) => Record<string, unknown>[]) | null> = {
  get_guidelines: () => [{}], get_help: () => [{}, { topic: 'update_person' }],
  search_people: () => [{ query: 'zan', limit: 50 }, { place: 'zan' }, { hasStory: true, limit: 50 }, { hasPictures: true, limit: 50 }, { travelled: true, limit: 50 }, { query: 'alder', limit: 50 }, { within: 'kit', limit: 50 }, { war: 'any' }], get_person: (p) => p.map((id) => ({ id, full: true })), get_person_records: (p) => p.map((id) => ({ id, sections: ['work', 'service', 'milestones', 'homes', 'events', 'journeys', 'names', 'disputed', 'ties', 'pictures', 'places', 'links', 'notes'] })),
  get_person_for_update: (p) => p.map((id) => ({ id, full: true })), get_ancestors: (p) => p.map((id) => ({ id })), get_descendants: (p) => p.map((id) => ({ id })), list_highlights: () => [{ limit: 40 }, ...HIGHLIGHT_KINDS.map((kind) => ({ kind, limit: 40 }))], find_relationship: (p) => p.slice(1).map((b) => ({ a: p[0], b })),
  list_branches: () => [{}, { branch: 'alder' }], search_sources: () => [{ query: 'zan' }, { query: 'census' }, { numbers: [1, 2, 5] }], list_open_questions: () => [{}, { branch: 'alder' }], birthplaces: () => [{ scope: 'all' }], get_research_scope: (p) => [{ id: p[0] }], list_open_branches: () => [{}], list_journeys: () => [{}], get_journey: () => [{ id: 'zan-voyage' }],
  list_my_suggestions: () => [{}], list_service: () => [{}], list_places_to_see: () => [{}], list_actions: () => [{}], get_action: () => [{ id: 'act-order-cert' }], list_walls: () => [{ limit: 50 }], get_wall: (p) => p.map((id) => ({ id })), list_weak_points: (p) => p.map((id) => ({ id, limit: 40 })), get_story: () => [{}, { slug: 'the-alders' }], list_story_pitches: () => [{}], list_under_researched: () => [{ limit: 50 }, { of: 'kit', relation: 'all', in_scope_only: false, include_living: true, limit: 50 }],
};

/** Every answer a member's session and their assistant get, by what was asked. */
async function readAll(w: World, people: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [who, c] of [['Lee', w.lee], ['Bea', w.bea]] as const) {
    for (const [path, asked] of Object.entries(READS)) {
      for (const x of asked?.(people) ?? []) {
        if (path.startsWith('POST ')) {
          out.set(`${who} ${path} ${x}`, JSON.stringify(ok(await c.post(path.slice(5), JSON.parse(x))).body));
          continue;
        }
        const [word, query] = x.split(/(?=\?)/);
        const url = path.includes('/:') ? path.replace(/:[a-z]+/i, word) + (query ?? '') : path + x;
        const { body } = await c.get(url);
        // (what was asked for in vain is said back as it was asked)
        if (path === '/api/people') delete body.missing;
        out.set(`${who} ${url}`, JSON.stringify(body));
      }
    }
  }
  const headers = { accept: 'application/json', authorization: `Bearer ${w.token}`, 'mcp-protocol-version': '2025-11-25' };
  for (const [name, asked] of Object.entries(TOOL_READS)) {
    for (const args of asked?.(people) ?? []) {
      const r = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, args) } }, { csrf: false, origin: null, cookies: false, headers });
      out.set(`tool ${name} ${JSON.stringify(args)}`, JSON.stringify(r.body));
    }
  }
  // what a share link tells someone who is not signed in
  const anon = new Client(w.t.app);
  for (const id of people) {
    const made = await w.lee.post('/api/shares', { kind: 'person', id });
    if (made.status === 200) out.set(`share ${id}`, JSON.stringify([made.body, (await anon.get(new URL(made.body.url).pathname)).raw.body]));
  }
  return out;
}

/** Everything the database holds, by table. */
async function storage(w: World): Promise<Map<string, string>> {
  const tables = await w.t.db.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'fh'");
  const out = new Map<string, string>();
  for (const { table_name } of tables) out.set(table_name, JSON.stringify(await w.t.db.query(`SELECT * FROM fh.${table_name}`)));
  return out;
}

/** (a year alone is looked for as a word: a random id or a hash may hold any four digits) */
// (but at the end of an address, `gus-alder-1907`, it is the year of birth)
const holds = (text: string, s: string): boolean => (/^\d{4}$/.test(s) ? new RegExp(`(?<![\\w-])${s}(?![\\w-])|[a-z]-${s}(?![\\w-])`).test(text) : text.includes(s));
const found = (texts: Map<string, string>, secrets: readonly string[]): string[] => [...texts].flatMap(([where, text]) => secrets.filter((s) => holds(text, s)).map((s) => `${where}: ${s}`));

/** Answers that rightly say another thing of what is hidden and of what is gone: what was sent about it, the links the reading itself made, and the forms that say that it is hidden. */
const TOLD_APART = /\/api\/(suggestions|shares)$|\/profile$|^tool (list_my_suggestions|get_person_for_update) |^share /;
/** (these move with every write) */
const MOVES = new Set(['rev', 'etag', 'version']);
/**
 * Every number an answer gives: those that are values, those in a sentence, and how long each list is. A list may come
 * in another order, so a number is known by its name and the names around it, not by its place.
 */
function numbersIn(text: string): string[] {
  const out: string[] = [];
  const walk = (v: unknown, at: string): void => {
    if (typeof v === 'number') out.push(`${at} = ${v}`);
    else if (typeof v === 'string') out.push(...(/(why|note|known|text)$/.test(at) ? (v.match(/\d+/g) ?? []).map((n) => `${at} says ${n}`) : []));
    else if (Array.isArray(v)) {
      out.push(`${at} holds ${v.length}`);
      for (const x of v) walk(x, `${at}[]`);
    } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!MOVES.has(k)) walk(x, `${at}.${k}`);
  };
  const body = JSON.parse(text) as { result?: { content?: { text: string }[]; isError?: boolean } } | null;
  const said = body?.result?.content?.[0]?.text;
  walk(said === undefined || body?.result?.isError ? body : JSON.parse(said), '');
  return out.sort();
}
/** Where the numbers of two readings of everything differ: one line for each answer. */
function countedApart(one: Map<string, string>, other: Map<string, string>): string[] {
  return [...one].filter(([where]) => !TOLD_APART.test(where) && other.has(where)).flatMap(([where, text]) => {
    const [a, b] = [numbersIn(text), numbersIn(other.get(where)!)];
    if (a.join() === b.join()) return [];
    const only = (x: string[], y: string[]) => { const rest = [...y]; return x.filter((n) => { const i = rest.indexOf(n); if (i >= 0) rest.splice(i, 1); return i < 0; }); };
    return [`${where}: ${only(a, b).slice(0, 3).join(', ')} | ${only(b, a).slice(0, 3).join(', ')}`];
  });
}

// ---------------------------------------------------------------------------------------------
// everything that can be hidden or removed
// ---------------------------------------------------------------------------------------------

interface Case {
  kind: string;
  field?: string;
  /** Whose pages are read. */
  people: string[];
  /** The words that must not be seen: each is seen before. */
  secrets: string[];
  /** Makes what is hidden, and copies of it; returns the id (default: the first of `people`). */
  make?: (w: World) => Promise<string | void>;
  /** For what is not words (who is whose parent): each thing still told, in words. Never empty before. */
  told?: (w: World) => Promise<string[]>;
  /** Tables that rightly still hold it, and why. */
  stays?: Record<string, string>;
  /** Hidden only: it is removed as something else. */
  hideOnly?: true;
}

/** The lists of a person as the pages read them (`PersonView`) that tell each link. */
const VIEW_LISTS: Record<string, string[]> = { parents: ['parents', 'children'], leadParents: ['leadParents', 'leadChildren'], adoptive: ['adoptive'], steps: ['steps', 'stepChildren'], spouses: ['spouses'], unions: ['unions'] };
/** What the answers about a few people at a time still tell of a link: `y` in the lists of `x`, and what `y` is when looked at from `x`. */
async function seenFrom(w: World, x: string, y: string, words: string[]): Promise<string[]> {
  const out: string[] = [];
  const [me] = (await w.lee.get(`/api/people?ids=${x}`)).body.people as Record<string, unknown>[];
  for (const list of words.flatMap((f) => VIEW_LISTS[f] ?? [])) if (JSON.stringify(me[list] ?? null).includes(`"${y}"`)) out.push(`view ${x}.${list}`);
  if (!words.length) return out;
  const [them] = (await w.lee.get(`/api/people?ids=${y}&as=${x}`)).body.people as Record<string, unknown>[];
  for (const f of ['rel', 'gen', 'ahn', 'side', 'proven']) if (them[f] !== undefined && them[f] !== null && them[f] !== '') out.push(`${y}.${f} from ${x}: ${String(them[f])}`);
  const between = (await w.lee.get(`/api/relationship?a=${x}&b=${y}`)).body;
  if (between.label || between.possible || between.tie || between.path) out.push(`relationship ${x} ${y}`);
  if ((await w.lee.get(`/api/people/${y}?as=${x}`)).body.tie) out.push(`tie ${x} ${y}`);
  const above = (await w.lee.get(`/api/people/${x}/ancestors?leads=1`)).body;
  if (above.ancestors.some((a: { id: string }) => a.id === y) || above.people.some((p: { id: string }) => p.id === y)) out.push(`ancestors ${x} ${y}`);
  return out;
}

/** Where the link between these two is still told. */
const linkTold = (a: string, b: string, words: string[]) => async (w: World): Promise<string[]> => {
  const out: string[] = [];
  for (const [x, y] of [[a, b], [b, a]]) {
    const page = (await w.lee.get(`/api/people/${x}`)).body.person as Record<string, unknown>;
    for (const f of ['parents', 'leadParents', 'adoptive', 'steps', 'spouses', 'unions']) if (words.includes(f) && JSON.stringify(page[f] ?? null).includes(`"${y}"`)) out.push(`${x}.${f}`);
    if (JSON.stringify((await w.lee.get(`/api/people/${x}/links`)).body).includes(`"${y}"`)) out.push(`${x} links`);
    const profile = (await w.lee.get(`/api/people/${x}/profile`)).body;
    if (JSON.stringify(profile.connections).includes(`"id":"${y}"`)) out.push(`${x} connections`);
    if (JSON.stringify(profile.facts).includes(`"id":"${y}"`)) out.push(`${x} facts`);
    out.push(...(await seenFrom(w, x, y, words)));
  }
  return out;
};
const fieldChange = (field: string, was: unknown, now: unknown) => ({ op: 'fields', fields: { [field]: now }, was: { [field]: was } });
/** One of Lee's changes of the field kept, and another waiting. */
const twice = (field: string, was: unknown, now: unknown, next: unknown, sources?: unknown[]) => async (w: World) => {
  await kept(w, 'gus', fieldChange(field, was, now), sources);
  ok(await change(w.lee, 'gus', fieldChange(field, now, next), sources));
};

const FIELDS: Case[] = [
  {
    kind: 'field', field: 'about', people: ['bea', 'gus'], secrets: ['Zanabout first', 'Zanabout second'],
    make: async (w) => {
      ok(await change(w.bea, 'bea', fieldChange('about', null, 'Zanabout first'), []));
      w.t.advance(1000);
      ok(await change(w.bea, 'bea', fieldChange('about', 'Zanabout first', 'Zanabout second'), []));
    },
  },
  { kind: 'field', field: 'born', people: ['gus', 'tom'], secrets: ['7 Jul 1907', '8 Aug 1908', '9 Sep 1909', '10 Oct 1910', 'Zanbirth Town', '1907', 'Zansought'],
    make: async (w) => {
      await twice('born', { d: '7 Jul 1907' }, { d: '9 Sep 1909' }, { d: '10 Oct 1910' })(w);
      // (by the year he was born in, by the one the record said before, and by the place)
      for (const said of ['1909', '1907', 'Zanbirth Town']) await searched(w, 'gus', `Zansought Alder, ${said}`);
    },
    stays: { place: 'a place is everybody’s' } },
  {
    kind: 'field', field: 'died', people: ['gus', 'tom', 'ivy'], secrets: ['9 Nov 1989', '8 Dec 1988', '7 Oct 1987', '5 May 1985', 'Zandeath Town', '1989'],
    make: async (w) => {
      // a marriage that ended by the death says its date as well
      ok(await change(w.admin, 'gus', { op: 'connection-edit', relation: 'partner', otherId: 'ivy', was: { kind: 'marriage' }, end: { d: '5 May 1985', reason: 'death' } }));
      await twice('died', { d: '9 Nov 1989' }, { d: '7 Oct 1987' }, { d: '6 Sep 1986' })(w);
    }, stays: { place: 'a place is everybody’s' } },
  { kind: 'field', field: 'buried', people: ['gus'], secrets: ['Zanburial Cemetery', 'Zanmemorial', 'Zanrival Cemetery', 'Zannew Cemetery', 'Zansought'],
    make: async (w) => {
      await twice('buried', { p: 'Zanburial Cemetery' }, { p: 'Zannew Cemetery' }, { p: 'Zanthird Cemetery' })(w);
      await searched(w, 'gus', 'Zansought Alder, Zanrival Cemetery');
    },
    stays: { place: 'a place is everybody’s' } },
  {
    kind: 'field', field: 'lived', people: ['gus', 'bea'], secrets: ['Zanhome', 'Zantown', 'Zansite Town', 'Zanmoved'],
    make: async (w) => {
      await kept(w, 'gus', { op: 'life-add', item: { type: 'home', place: 'Zansite Town', fromYear: 1962 } });
      await kept(w, 'gus', { op: 'life-edit', id: 'gus:r1', item: { type: 'home', place: 'Zanmoved', fromYear: 1975 } });
    },
    stays: { place: 'a place is everybody’s' },
  },
  { kind: 'field', field: 'aka', people: ['gus'], secrets: ['Zanalias', 'Zanfile Name', 'Zansite Name', 'Zansought'], make: async (w) => { await kept(w, 'gus', { op: 'name-add', name: { kind: 'alias', full: 'Zansite Name' } }); await searched(w, 'gus', 'Zansought: Name, Zansite'); } },
  ...(['evidence', 'wall', 'changes'] as const).map((f): Case => ({ kind: 'field', field: f, people: ['gus'], secrets: [`Zan${f}`, `Zannew ${f}`], make: twice(f, { evidence: 'Zanevidence of his birth.', wall: 'Zanwall.', changes: 'Zanchanges.' }[f], `Zannew ${f}`, `Zanthird ${f}`, register) })),
  { kind: 'field', field: 'summary', people: ['gus'], secrets: ['Zansummary', 'Zannew summary'], make: twice('summary', 'Zansummary.', 'Zannew summary', 'Zanthird summary', register) },
  { kind: 'field', field: 'bio', people: ['gus'], secrets: ['Zanbiography', 'Zannew paragraph'], make: async (w) => void (await kept(w, 'gus', { op: 'paragraph-add', text: 'Zannew paragraph.' }, register)) },
  {
    kind: 'field', field: 'timeline', people: ['gus', 'bea'], secrets: ['Zanline one', 'Zanline two', 'Zanline edited'],
    make: async (w) => void (await kept(w, 'gus', { op: 'life-edit', id: 'gus:t1', item: { type: 'event', kind: 'other', title: 'Zanline edited', date: '2 Feb 1971' } }, register)),
  },
  { kind: 'field', field: 'years', people: ['gus', 'ivy'], secrets: ['1907 – 1989'], make: async (w) => void (await w.admin.post('/api/admin/suggestions', {})) },
  { kind: 'field', field: 'rel', people: ['gus', 'ivy'], secrets: ['Zanrelation'] },
  { kind: 'field', field: 'side', people: ['gus', 'ivy'], secrets: ['zanside'] },
  { kind: 'field', field: 'group', people: ['gus', 'ivy'], secrets: ['zangroup'], stays: { branch: 'a branch is a row of its own' } },
  {
    kind: 'field', field: 'spouses', people: ['gus', 'ivy'], secrets: ['Zanwedding', 'Zanchurch', 'Zanmarriage argument'],
    make: async (w) => {
      ok(await change(w.admin, 'gus', { op: 'connection-edit', relation: 'partner', otherId: 'ivy', was: { kind: 'marriage' }, start: { p: 'Zanchurch' } }));
      await w.t.db.execute("UPDATE fh.partnership SET evidence = 'Zanmarriage argument' WHERE person_a_id = 'gus' AND person_b_id = 'ivy'");
    },
    told: linkTold('gus', 'ivy', ['spouses', 'unions']),
  },
  {
    kind: 'field', field: 'parents', people: ['gus', 'ned'], secrets: ['Zanparent argument'],
    make: async (w) => {
      ok(await w.admin.post('/api/admin/links', { childId: 'gus', parentId: 'val', kind: 'foster', grade: 'probable', evidence: 'Zanparent argument' }));
      ok(await w.admin.post('/api/admin/citations', { source: 2, childId: 'gus', parentId: 'val', note: 'Zanparent argument' }));
    },
    told: async (w) => [...(await linkTold('gus', 'ned', ['parents'])(w)), ...(await linkTold('gus', 'val', [])(w)), ...((await w.lee.get('/api/sources/2')).body.links as { childId: string }[]).filter((l) => l.childId === 'gus').map(() => 'source 2')],
  },
  {
    kind: 'field', field: 'leadParents', people: ['gus', 'nil'], secrets: [],
    told: async (w) => [...(await linkTold('gus', 'nil', ['leadParents'])(w)), ...((await w.lee.get('/api/people?ids=nil')).body.people[0].possible ? ['nil.possible'] : [])],
  },
  { kind: 'field', field: 'adoptive', people: ['gus', 'hal'], secrets: [], told: linkTold('gus', 'hal', ['adoptive']) },
  { kind: 'field', field: 'steps', people: ['gus', 'rex'], secrets: [], told: async (w) => (((await w.lee.get('/api/people/gus')).body.person.steps ?? []) as unknown[]).map(() => 'gus.steps') },
  { kind: 'field', field: 'src', people: ['gus'], secrets: [], told: async (w) => ((await w.lee.get('/api/people/gus')).body.person.src as number[]).map((n) => `source ${n}`) },
  {
    kind: 'field', field: 'media', people: ['gus'], secrets: [], hideOnly: true,
    told: async (w) => {
      const all = (await w.lee.get('/api/media')).body as { id: string; people: string[] }[];
      const page = (await w.lee.get('/api/people/gus')).body;
      return [...page.media.map((m: { id: string }) => `page ${m.id}`), ...all.filter((m) => m.people.includes('gus')).map((m) => `gallery ${m.id}`), ...(await w.lee.get('/api/media/m-zan')).body.tags.filter((x: { person: { id: string } }) => x.person.id === 'gus').map(() => 'tag')];
    },
  },
  { kind: 'field', field: 'photo', people: ['gus'], secrets: ['a0b1c2.jpg'], hideOnly: true },
];

const eventId = async (w: World, where: string) => String((await row(w, `SELECT id FROM fh.event WHERE ${where}`)).id);
const THINGS: Case[] = [
  {
    kind: 'person', people: ['zed', 'abe', 'sam'], secrets: ['Zandra', 'Zanperson', 'Zancradle', 'Zanabout', 'Zanlife', 'Zanother', 'Zanevent', 'Zanplace', 'Zanknown', 'Zanpost of hers', 'Zantrade', 'Zantie', 'Zanrival of hers', 'Zantitle', 'Zansaid of her', 'Zansought'],
    make: async (w) => {
      // (of her, and of somebody else by her name)
      await searched(w, 'zed', 'Zansought');
      await searched(w, 'abe', 'Zansought, son of Zanperson, Zandra');
      await kept(w, 'zed', { op: 'life-add', item: { type: 'home', place: 'Zansaid of her' } }, register);
      ok(await w.lee.post('/api/suggestions', { kind: 'correction', personId: 'zed', summary: 'Zansaid of her', details: 'Zansaid of her', sources: goodSources }));
    },
    // (the research's service notes keep the row until the next import; the row itself goes)
    stays: { place: 'a place is everybody’s' },
  },
  { kind: 'event', people: ['gus'], secrets: ['Zanoffice'], make: (w) => eventId(w, "origin = 'milestone' AND person_id = 'gus'") },
  {
    kind: 'event', people: ['gus'], secrets: ['Zanline one', 'Zanline edited'],
    make: async (w) => {
      await kept(w, 'gus', { op: 'life-edit', id: 'gus:t1', item: { type: 'event', kind: 'other', title: 'Zanline edited', date: '2 Feb 1971' } }, register);
      return 'gus:t1';
    },
  },
  { kind: 'event', people: ['gus'], secrets: ['Zanhome'], make: async () => 'gus:r0', stays: { place: 'a place is everybody’s' } },
  {
    kind: 'event', people: ['bea'], secrets: ['Zantold', 'Zantold again'],
    make: async (w) => {
      const { id } = ok(await w.bea.post('/api/me/story/events', { kind: 'other', text: 'Zantold', date: '1999' })).body.event;
      await approveStory(w);
      ok(await change(w.bea, 'bea', { op: 'life-edit', id, item: { type: 'event', kind: 'other', title: 'Zantold again', date: '1999' } }));
      return id as string;
    },
  },
  {
    kind: 'event', people: ['gus'], secrets: ['Zanadded'],
    make: async (w) => {
      await kept(w, 'gus', { op: 'life-add', item: { type: 'event', kind: 'education', title: 'Zanadded', date: '1921' } });
      return eventId(w, "title = 'Zanadded'");
    },
  },
  {
    kind: 'media', people: ['gus', 'otto'], secrets: ['Zanpicture', 'Zancaption', 'Zanlabel', 'zan111.jpg', 'zan222.jpg'],
    make: async (w) => {
      await kept(w, 'gus', { op: 'picture-edit', mediaId: 'm-zan', picture: { caption: 'Zancaption' }, was: { caption: 'Zanpicture' } });
      ok(await w.lee.post('/api/media/m-zan/tags', { personId: 'ivy', label: 'Zanlabel' }));
      return 'm-zan';
    },
  },
  {
    kind: 'journey', people: ['gus', 'otto'], secrets: ['Zanvoyage', 'Zanport', 'Zanjourney', 'Zantraveller', 'Zanvessel'],
    make: async (w) => {
      ok(await change(w.admin, 'gus', { op: 'journey-edit', id: 'zan-voyage', journey: { vessel: 'Zanvessel' }, was: { vessel: '' } }, register));
      return 'zan-voyage';
    },
    stays: { place: 'a place is everybody’s' },
  },
];

const nameOf = (c: Case, i: number) => `${c.kind}${c.field ? ` ${c.field}` : ''} (${i + 1})`;

describe('the table covers everything', () => {
  it('every route and every tool a member can read is asked', () => {
    const paths = routes.filter((r) => r.method === 'GET' && r.access === 'session').map((r) => r.path).sort();
    expect(paths.filter((p) => !(p in READS)), 'a new GET route: say in READS what to ask of it').toEqual([]);
    expect(Object.keys(READS).filter((p) => p.startsWith('POST ') && !routes.some((r) => r.method === 'POST' && r.path === p.slice(5)))).toEqual([]);
    expect(TOOLS.filter((x) => x.readOnly && !x.adminOnly && !(x.name in TOOL_READS)).map((x) => x.name), 'a new read tool: say in TOOL_READS what to ask of it').toEqual([]);
  });

  // the administrators' reads that name people or pictures by id, hidden ones included (core/admin-reads.ts): no
  // member and no assistant of one reaches them
  it('the administrators’ reads by id are theirs alone', async () => {
    const theirs = ['/api/admin/names', '/api/admin/pictures', '/api/admin/sources', '/api/admin/sources/:n', '/api/admin/review/sets/:id'];
    const w = await world();
    ok(await w.admin.post('/api/admin/hide', { kind: 'person', id: 'zed', reason: 'x' }));
    for (const path of theirs) {
      expect(routes.find((r) => r.method === 'GET' && r.path === path)?.access, path).toBe('admin');
      const url = path.replace(':n', '1').replace(':id', 'page:gus') + (path === '/api/admin/names' ? '?people=zed&pictures=m-zan' : '');
      for (const c of [w.bea, w.lee]) expect((await c.get(url)).status, url).toBe(403);
      expect((await new Client(w.t.app).get(url)).status, url).toBe(401);
    }
    // the administrator is told who is hidden by name, and nothing else about them
    expect((await w.admin.get('/api/admin/names?people=zed')).body.people).toEqual([{ id: 'zed', name: 'Zandra Zanperson', hidden: true }]);
  });

  it('everything that can be hidden has a case', () => {
    expect(PERSON_FIELDS.filter((f) => !FIELDS.some((c) => c.field === f))).toEqual([]);
    // the files, uploads and suggestions have their own tests below; an account is disabled, not hidden
    expect(MODERATED.filter((k) => ![...FIELDS, ...THINGS].some((c) => c.kind === k)).sort()).toEqual(['account', 'source-file', 'suggestion', 'upload']);
  });
});

describe('hidden means absent, removed means gone', () => {
  it.each([...FIELDS, ...THINGS].map((c, i) => [nameOf(c, i), c] as const))('%s', async (_name, c) => {
    const w = await world();
    const id = (await c.make?.(w)) || c.people[0];
    const target = { kind: c.kind, id, ...(c.field ? { field: c.field } : {}) };
    const told = async () => [...found(await readAll(w, c.people), c.secrets), ...((await c.told?.(w)) ?? [])];

    const before = await told();
    for (const s of c.secrets) expect(before.some((x) => x.endsWith(`: ${s}`)), `${s} is to be seen before`).toBe(true);
    expect(before.length).toBeGreaterThan(0);

    ok(await w.admin.post('/api/admin/hide', { ...target, reason: 'Private' }));
    expect(await told(), 'hidden').toEqual([]);
    // more research, with the thing still in it, hides nothing less
    await reimport(w.t, family(true));
    expect(await told(), 'hidden, after an import').toEqual([]);
    ok(await w.admin.post('/api/admin/unhide', target));
    expect((await told()).length, 'shown again').toBeGreaterThan(0);
    if (c.hideOnly) return;

    ok(await w.admin.post('/api/admin/hide', { ...target, reason: 'Private' }));
    const hidden = await readAll(w, c.people);
    ok(await w.admin.post('/api/admin/remove', { ...target, reason: 'Asked by the family' }));
    // nothing counts what is hidden: every number is the one of a record it is gone from
    expect(countedApart(hidden, await readAll(w, c.people)), 'counted while hidden').toEqual([]);
    const gone = async () => found(new Map([...(await storage(w))].filter(([table]) => !(table in (c.stays ?? {})))), c.secrets);
    expect(await told(), 'removed').toEqual([]);
    expect(await gone(), 'removed from storage').toEqual([]);
    await reimport(w.t, family());
    expect(await told(), 'removed, after an import').toEqual([]);
    expect(await gone(), 'removed from storage, after an import').toEqual([]);
  });
});

describe('somebody who waits for an administrator to say who they are', () => {
  it('what they add is in no answer, list, count or search of anybody else, and no administrator unhides, edits or finds them', async () => {
    const w = await world();
    const before = await readAll(w, ['bea', 'lee']);
    const { code } = await createGroupInvite(w.t.db, { label: 'Cousins', expiresDays: 7, maxUses: 3 }, 'fixture-admin', w.t.now());
    const c = new Client(w.t.app);
    await c.post('/api/auth/register', { email: 'zan@family.test', password: PASSWORD, givenName: 'Zanstranger', familyName: 'Alder', inviteCode: code });
    ok(await c.post('/api/auth/confirm', { email: 'zan@family.test', code: w.t.auth.lastCode('zan@family.test'), password: PASSWORD }));
    ok(await signIn(w.t, c, 'zan@family.test'));
    ok(await c.post('/api/setup/identity/request', { name: 'Zanstranger Alder', relation: 'A cousin' }));
    ok(await c.post('/api/me/story/events', { kind: 'residence', place: 'Zanwaiting Town, England', fromYear: 1999 }));
    ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Zanwaiting work', date: '1998' }));
    const picture = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(w.t, c), caption: 'Zanwaiting picture', place: 'Zanwaiting Shore, Wales', profile: true })).body.picture.id as string;
    w.t.app.deps.tree.invalidate();
    const after = await readAll(w, ['bea', 'lee']);
    // (a share link is made by asking for one)
    // to the letter what it was: nothing named, and nothing counted either (but the number of a loaded record, which moves by itself)
    const plain = (all: Map<string, string>) => new Map([...all].filter(([k]) => !k.endsWith('/api/shares')).map(([k, v]) => [k, v.replace(/"(rev|version)":\d+/g, '')]));
    expect(plain(after)).toEqual(plain(before));
    for (const who of [w.bea, w.lee]) expect((await who.get(`/api/story/pictures/${picture}/file`)).status).toBe(403);
    // the place it is kept in has an id no route takes, from an administrator either
    const { id } = await row(w, "SELECT id FROM fh.person WHERE hidden_by = 'waiting'");
    const named = encodeURIComponent(String(id));
    for (const who of [w.bea, w.lee, w.admin]) for (const path of [`/api/people/${named}`, `/api/people/${named}/life`, `/api/people/${named}/profile`, `/api/pictures?person=${named}`]) expect(JSON.stringify((await who.get(path)).body), path).not.toContain('Zan');
    expect(JSON.stringify((await w.admin.get('/api/admin/hidden')).body)).not.toMatch(/waiting|Zan/);
    expect((await w.admin.post('/api/admin/unhide', { kind: 'person', id })).status).toBe(404);
    expect((await w.admin.post('/api/admin/remove', { kind: 'person', id, reason: 'x' })).status).toBe(404);
    expect((await w.admin.get(`/api/admin/people/${named}`)).status).toBeGreaterThanOrEqual(400);
    expect((await w.admin.post(`/api/admin/people/${named}/merge`, { into: 'bea', reason: 'x' })).status).toBe(400);
    expect((await w.admin.post('/api/admin/people/bea/merge', { into: id, reason: 'x' })).status).toBe(400);
    expect((await w.admin.post('/api/admin/links', { childId: 'bea', parentId: id })).status).toBeGreaterThanOrEqual(400);
    expect(await row(w, "SELECT hidden_at IS NOT NULL AS hidden FROM fh.person WHERE hidden_by = 'waiting'")).toEqual({ hidden: true });
    // nor in what the administrators review, or in the change log
    for (const status of ['pending', 'approved', 'declined']) expect((await w.admin.get(`/api/admin/contributions?status=${status}`)).body.contributions).toEqual([]);
    expect(JSON.stringify((await w.admin.get('/api/admin/changes')).body)).not.toContain('Zanwaiting');
    expect(JSON.stringify((await w.admin.get('/api/admin/notices')).body)).not.toContain('"contribution"');
  });
});

describe('somebody who adds themselves through a relative', () => {
  it('is offered nobody who is hidden, as the relative, among the names listed or on a card, and told nothing of them', async () => {
    // (every route that shows people to an account that is not linked: a new one belongs in here)
    expect(routes.filter((r) => r.path.startsWith('/api/setup/') && /\/(search|choose|join)$/.test(r.path)).map((r) => r.path)).toEqual(['/api/setup/identity/search', '/api/setup/relative/search', '/api/setup/relative/choose', '/api/setup/relative/join']);
    const w = await world();
    // the hidden one is a grandparent's child, an uncle's sister and wife, a parent on a card, and of the newcomer's own name
    ok(await w.admin.post('/api/admin/people', { person: { name: 'Zandra Zanperson', id: 'zan-aunt', born: { d: '1961' }, living: 1, parents: ['gus', 'ivy'] } }));
    ok(await w.admin.post('/api/admin/people', { person: { name: 'Kit Thorne', id: 'kit-thorne', born: { d: '1990' }, living: 1, parents: ['zan-aunt'] } }));
    ok(await w.admin.post('/api/admin/partnerships', { a: 'zan-aunt', b: 'nil' }));
    const { code } = await createGroupInvite(w.t.db, { label: 'Cousins', expiresDays: 7, maxUses: 3 }, 'fixture-admin', w.t.now());
    const c = new Client(w.t.app);
    await c.post('/api/auth/register', { email: 'ned@family.test', password: PASSWORD, givenName: 'Ned', familyName: 'Sedge', inviteCode: code });
    ok(await c.post('/api/auth/confirm', { email: 'ned@family.test', code: w.t.auth.lastCode('ned@family.test'), password: PASSWORD }));
    ok(await signIn(w.t, c, 'ned@family.test'));
    const look = async (relation: string, name: string) => {
      const found = ok(await c.post('/api/setup/relative/search', { relation, name })).body;
      return [found, found.candidates.length ? ok(await c.post('/api/setup/relative/choose', { ref: found.candidates[0].ref })).body : null];
    };
    const all = async () => JSON.stringify([await look('grandparent', 'Gus Alder'), await look('uncle-aunt', 'Nil Stone'), await look('spouse', 'Kit Thorne'), await look('parent', 'Zandra Zanperson')]);
    expect((await all()).match(/Zandra Zanperson/g)!.length).toBeGreaterThan(4);
    ok(await w.admin.post('/api/admin/hide', { kind: 'person', id: 'zan-aunt', reason: 'Private' }));
    w.t.advance(86400_000);
    ok(await signIn(w.t, c, 'ned@family.test'));
    expect(await all()).not.toMatch(/Zan(?!alias)/);
    // nor as "Is one of these you?", nor in what the last step says
    const [, chosen] = await look('spouse', 'Kit Thorne');
    const joined = await c.post('/api/setup/relative/join', { choice: chosen.choice, name: 'Zandra Zanperson' });
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
  });
});

describe('a number is of what may be seen', () => {
  const sourceCounts = async (w: World, n: number) => { const { citedCount, names, alternates, associations, enslaved, links, occupations, service } = ok(await w.lee.get(`/api/sources/${n}`)).body; return { citedCount, names, alternates, associations, enslaved, links: links.length, occupations: occupations.length, service: service.length }; };

  it('what rests on a source, while somebody who cites it, a field or a record is hidden, and shown again', async () => {
    const w = await world();
    const enslaved = "INSERT INTO fh.enslaved_record (id, name_as_written, held_by_person_id, source_id, position, search_text, created_at, updated_at) VALUES ($1, 'Zanheld', 'zed', 's2', 1, 'zanheld', now(), now())";
    for (const id of ['e-1', 'e-2']) await w.t.db.execute(enslaved, [id]);
    const all = await sourceCounts(w, 2);
    expect(all).toMatchObject({ names: 2, alternates: 4, associations: 1, enslaved: 2 });
    const during = async (target: Record<string, string>) => {
      ok(await w.admin.post('/api/admin/hide', { ...target, reason: 'x' }));
      const now = await sourceCounts(w, 2);
      ok(await w.admin.post('/api/admin/unhide', target));
      expect(await sourceCounts(w, 2)).toEqual(all);
      return now;
    };
    // hers: a citation, a title, a rival value and a tie
    expect(await during({ kind: 'person', id: 'zed' })).toMatchObject({ citedCount: all.citedCount - 1, names: 1, alternates: 3, associations: 0 });
    // the other party of the tie
    expect((await during({ kind: 'person', id: 'sam' })).associations).toBe(0);
    expect(await during({ kind: 'field', id: 'gus', field: 'aka' })).toMatchObject({ names: 1, alternates: 4 });
    expect(await during({ kind: 'field', id: 'gus', field: 'born' })).toMatchObject({ names: 2, alternates: 3 });
    await w.t.db.execute("UPDATE fh.enslaved_record SET hidden_at = now() WHERE id = 'e-2'");
    expect((await sourceCounts(w, 2)).enslaved).toBe(1);
  });

  it('the numbers of the whole record and of a branch, whatever the data build wrote', async () => {
    const w = await world();
    const numbers = async () => {
      const { people, ancestors, generations, walls, earliestYear, earliestLeadYear, kept, added, branches } = (await w.lee.get('/api/meta')).body;
      return { people, ancestors, generations, walls, earliestYear, earliestLeadYear, kept, added, alder: branches.find((b: { id: string }) => b.id === 'alder').count };
    };
    const index = ok(await w.lee.get('/api/index')).body.people as { group?: string; gen?: number | null; status?: string }[];
    const before = await numbers();
    expect(before).toMatchObject({ people: index.length, ancestors: index.filter((p) => (p.gen ?? 0) > 0).length, alder: index.filter((p) => p.group === 'alder').length, walls: { total: 4 }, added: undefined });
    expect(before.earliestLeadYear).toBe(1830);
    // the first of all, at the end of a line, and somebody whose branch alone is hidden
    ok(await w.admin.post('/api/admin/hide', { kind: 'person', id: 'zed', reason: 'x' }));
    ok(await w.admin.post('/api/admin/hide', { kind: 'field', id: 'ivy', field: 'group', reason: 'x' }));
    const after = await numbers();
    expect(after).toMatchObject({ people: before.people - 1, walls: { total: 3 } });
    expect(after.alder).toBe((ok(await w.lee.get('/api/index')).body.people as { group?: string }[]).filter((p) => p.group === 'alder').length);
    expect(after.alder).toBeLessThan(before.alder);
    expect(after.earliestLeadYear).toBeGreaterThan(before.earliestLeadYear);
    // a hidden date of birth is not the earliest year either
    const [first] = (await w.t.db.query<{ id: string }>('SELECT id FROM fh.person WHERE hidden_at IS NULL AND birth_year = $1', [after.earliestLeadYear]));
    ok(await w.admin.post('/api/admin/hide', { kind: 'field', id: first!.id, field: 'born', reason: 'x' }));
    expect((await numbers()).earliestLeadYear).toBeGreaterThan(after.earliestLeadYear);
  });

  it('a set of changes sent about somebody hidden since is not among those its sender is told of', async () => {
    const w = await world();
    const mine = async () => {
      const r = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_my_suggestions', arguments: {} } }, { csrf: false, origin: null, cookies: false, headers: { accept: 'application/json', authorization: `Bearer ${w.token}`, 'mcp-protocol-version': '2025-11-25' } });
      const { sets, setsTotal, total } = JSON.parse(r.body.result.content[0].text);
      return { sets: sets.length, setsTotal, total };
    };
    const send = async (personId: string) => {
      const r = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_person', arguments: asAssistant('update_person', { personId, summary: 'What the register says', sources: goodSources, changes: [{ op: 'fields', fields: { evidence: 'Read there.' } }] }) } }, { csrf: false, origin: null, cookies: false, headers: { accept: 'application/json', authorization: `Bearer ${w.token}`, 'mcp-protocol-version': '2025-11-25' } });
      expect(r.body.result.isError, r.body.result.content[0].text).toBe(false);
    };
    for (const id of ['gus', 'abe']) await send(id);
    expect(await mine()).toEqual({ sets: 2, setsTotal: 2, total: 0 });
    ok(await w.admin.post('/api/admin/hide', { kind: 'person', id: 'abe', reason: 'x' }));
    expect(await mine()).toEqual({ sets: 1, setsTotal: 1, total: 0 });
    ok(await w.admin.post('/api/admin/hide', { kind: 'field', id: 'gus', field: 'evidence', reason: 'x' }));
    expect(await mine()).toEqual({ sets: 0, setsTotal: 0, total: 0 });
  });

  it('the numbers the data build writes and those counted here are the same rule: the sample family', async () => {
    const dir = join(import.meta.dirname, '..', '..', '..', 'sample');
    if (!existsSync(join(dir, 'site', 'data', 'people.json'))) return;
    const raw = readWorkspace(dir);
    const { added: _added, media: _media, branches: _branches, ...built } = raw.meta;
    const { media: _m, branches: _b, ...counted } = buildSnapshot(raw, [], 'e').meta;
    expect(counted).toEqual(built);
  });
});

describe('earlier words of a removed thing', () => {
  it('an entry of My story changed while it waited leaves none of its words', async () => {
    const w = await world();
    const { id } = ok(await w.bea.post('/api/me/story/events', { kind: 'other', text: 'Zanfirst' })).body.event;
    w.t.advance(1000);
    const again = ok(await w.bea.patch(`/api/me/story/events/${id}`, { text: 'Zansecond' })).body.event.id;
    w.t.advance(1000);
    const last = ok(await w.bea.patch(`/api/me/story/events/${again}`, { text: 'Zanthird' })).body.event.id;
    await approveStory(w);
    expect(found(await storage(w), ['Zanfirst', 'Zansecond', 'Zanthird']).length).toBeGreaterThanOrEqual(3);
    ok(await w.admin.post('/api/admin/remove', { kind: 'event', id: last, reason: 'x' }));
    expect(found(await storage(w), ['Zanfirst', 'Zansecond', 'Zanthird'])).toEqual([]);
  });
});

describe('what is taken off a page by a change to it', () => {
  it('a line of work, a service record and a link that were removed are nowhere, but for the news that they went', async () => {
    const w = await world();
    const work = String((await row(w, "SELECT id FROM fh.occupation WHERE person_id = 'gus'")).id);
    const removed = ok(await change(w.admin, 'gus', { op: 'life-remove', id: work, reason: 'Another man.' }, [])).body.change.id;
    ok(await change(w.admin, 'zed', { op: 'service-remove', id: 's2', reason: 'Another woman.' }, []));
    ok(await change(w.admin, 'gus', { op: 'connection-remove', relation: 'partner', otherId: 'ivy', reason: 'Never married.' }, []));
    const all = await readAll(w, ['gus', 'ivy', 'zed']);
    expect(found(all, ['Zanwork', 'Zanunit'])).toEqual([]);
    // (a link that is turned down is not hidden: the history says what it was)
    expect(found(all, ['Zanwedding']).filter((x) => !x.includes('/profile/history'))).toEqual([]);
    expect(await linkTold('gus', 'ivy', ['spouses', 'unions'])(w)).toEqual([]);
    const history = (await w.bea.get('/api/people/gus/profile/history')).body.changes;
    expect(history.find((x: { id: string }) => x.id === removed)).toMatchObject({ summary: 'Removed a line of the life', before: null, after: null, state: 'applied', decidedBy: { name: 'Mia Březina' } });
  });
});

describe('the kinds without a page', () => {
  it('a file of a source, removed for good, does not come back when the research changes its source', async () => {
    const w = await world();
    const files = async () => (await w.lee.get('/api/sources/1/files')).body.files.map((f: { id: string }) => f.id) as string[];
    const [first, second] = await files();
    ok(await w.admin.post('/api/admin/hide', { kind: 'source-file', id: second, reason: 'x' }));
    ok(await w.admin.post('/api/admin/remove', { kind: 'source-file', id: first, reason: 'x' }));
    await reimport(w.t, family(true));
    expect((await w.lee.get('/api/sources?q=register')).body.sources[0].says).toContain('read again');
    expect(await files()).not.toContain(first);
    expect(await files()).not.toContain(second);
    expect(Number((await row(w, `SELECT count(*) AS n FROM fh.source_file WHERE id = '${first}'`)).n)).toBe(0);
  });

  it('an upload and a suggestion', async () => {
    const w = await world();
    const upload = await uploadFile(w.t, w.lee, { name: 'zanscan.jpg' });
    const { id } = ok(await w.lee.post('/api/suggestions', { kind: 'addition', personId: 'gus', summary: 'Zansuggested', details: 'x', sources: goodSources, attachments: [upload] })).body.suggestion;
    expect(found(await readAll(w, ['gus']), ['zanscan']).length).toBeGreaterThan(0);
    ok(await w.admin.post('/api/admin/hide', { kind: 'upload', id: upload, reason: 'x' }));
    expect(found(await readAll(w, ['gus']), ['zanscan'])).toEqual([]);
    expect((await w.lee.get(`/api/uploads/${upload}/file`)).status).toBe(404);
    ok(await w.admin.post('/api/admin/hide', { kind: 'suggestion', id, reason: 'x' }));
    expect(found(await readAll(w, ['gus']), ['Zansuggested'])).toEqual([]);
    ok(await w.admin.post(`/api/admin/suggestions/${id}/remove`, { reason: 'x' }));
    expect(found(await storage(w), ['Zansuggested', 'zanscan'])).toEqual([]);
  });

  it('a suggestion that waits and is hidden is decided by nobody, and is to an assistant as one that never was', async () => {
    const w = await world('approve-first');
    const helper = (await w.admin.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
    await lendRights(w.admin);
    const tool = async (token: string, name: string, args: Record<string, unknown> = {}): Promise<string> => JSON.stringify((await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, args) } }, { csrf: false, origin: null, cookies: false, headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' } })).body.result);
    // one of every kind a member sends, by who may decide it: an administrator, or bea, whose page two of them are about
    const user = (await w.t.app.deps.bearerUser({ method: 'POST', path: '/mcp', query: {}, headers: { authorization: `Bearer ${w.token}` }, cookies: {}, body: null }))!;
    const { set, results } = await w.t.app.deps.profileEdits.submitSet(user, 'bea', { summary: 'Her homes', sources: self, changes: [{ op: { op: 'life-add', item: { type: 'home', place: 'Qhidhome' } } }, { op: { op: 'life-add', item: { type: 'home', place: 'Harwell' } } }] }, { via: 'web' });
    const change1 = ok(await change(w.lee, 'gus', { op: 'fields', fields: { evidence: 'Qhidevidence' }, was: { evidence: 'Zanevidence of his birth.' } }, register)).body.change.id as string;
    const tag = ok(await w.lee.post('/api/media/m-gus/tags', { op: 'add', personId: 'ivy', label: 'Qhidlabel' })).body.suggestionId as string;
    const fact = ok(await w.lee.post('/api/suggestions', { kind: 'fact', summary: 'Qhidfact', details: '', sources: goodSources, fact: { type: 'occupation', person: 'gus', title: 'Weaver' } })).body.suggestion.id as string;
    const plain = ok(await w.lee.post('/api/suggestions', { kind: 'addition', personId: 'gus', summary: 'Qhidplain', details: 'x', sources: goodSources })).body.suggestion.id as string;
    const all = [change1, tag, fact, plain, results[0]!.id];
    const lists = async () => [(await tool(helper, 'list_review_queue')), (await tool(helper, 'get_review_set', { ref: set.id })), (await tool(helper, 'get_review_set', { ref: 'page:gus' })), (await tool(w.token, 'list_my_suggestions')), JSON.stringify((await w.lee.get('/api/suggestions')).body), JSON.stringify((await w.bea.get('/api/me/approvals')).body), JSON.stringify((await w.bea.get(`/api/review/sets/${set.id}`)).body), JSON.stringify((await w.lee.get('/api/media/m-gus')).body), JSON.stringify((await w.admin.get('/api/media/m-gus')).body)];
    // (the queue counts those of one page together)
    const told = (text: string) => /Qhid|"ref\\":\\"page:gus/.test(text) || all.some((id) => text.includes(id));
    for (const [i, text] of (await lists()).entries()) expect(told(text), `list ${i} tells of one before`).toBe(true);
    const reading = (await w.admin.get(`/api/review/sets/${set.id}`)).body.reading as string;

    for (const id of all) ok(await w.admin.post('/api/admin/hide', { kind: 'suggestion', id, reason: 'Private' }));
    for (const [i, text] of (await lists()).entries()) expect(told(text), `list ${i}`).toBe(false);
    // through an assistant, to the letter what an id nobody has gets
    const nobody = '0mpzzzzzzzzzzzzzzzzzzzz';
    for (const decision of ['keep', 'decline']) {
      const vain = await tool(helper, 'decide_review', { decisions: [{ id: nobody, decision, note: 'Not so' }] });
      for (const id of all) expect(await tool(helper, 'decide_review', { decisions: [{ id, decision, note: 'Not so' }] })).toBe(vain.replaceAll(nobody, id));
    }
    // nor with the rest of its set, by the mark of a reading from before
    expect(await tool(helper, 'decide_review', { rest: { setId: set.id, reading, decision: 'keep' } })).toContain('set_changed');
    // the store says the same to whoever asks it directly
    const lent = (await w.t.app.deps.bearerUser({ method: 'POST', path: '/mcp', query: {}, headers: { authorization: `Bearer ${helper}` }, cookies: {}, body: null }))!;
    for (const id of [change1, nobody]) await expect(w.t.app.deps.suggestions.decide(lent, id, { decision: 'approve' }, { via: 'mcp' })).rejects.toMatchObject({ status: 404, code: 'not_found', message: 'That suggestion does not exist.' });
    // on the site the administrator is told why
    for (const id of all) {
      expect((await w.admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve' })).body).toMatchObject({ error: 'hidden', message: expect.stringContaining('Show it again') });
      expect((await w.admin.post('/api/admin/review/decisions', { decisions: [{ id, decision: 'decline', note: 'Not so' }] })).body.results).toMatchObject([{ outcome: 'refused', code: 'hidden' }]);
      // its sender does not take it back, nor does who it is about answer it
      expect((await w.lee.post(`/api/suggestions/${id}/withdraw`)).status).toBe(404);
      expect((await w.bea.post(`/api/me/approvals/${id}`, { decision: 'approve' })).status).toBe(404);
      expect((await w.bea.post('/api/me/approvals/decisions', { decisions: [{ id, decision: 'keep' }] })).body.results).toMatchObject([{ code: 'not_found' }]);
    }
    expect((await w.lee.send('DELETE', `/api/media/m-gus/tags/pending/${tag}`)).status).toBe(404);
    expect(await w.t.db.query("SELECT 1 FROM fh.suggestion WHERE status <> 'pending'")).toEqual([]);
    // what is hidden does not stand in the way of its sender: they are not told of one they cannot take back
    expect((await change(w.lee, 'gus', { op: 'fields', fields: { evidence: 'Named in the register' }, was: { evidence: 'Zanevidence of his birth.' } }, register)).status).toBe(202);

    // hidden between the look and the write: the same
    const { db } = w.t;
    const [late] = [results[1]!.id];
    const tx = db.tx.bind(db);
    db.tx = (async (fn: any) => { db.tx = tx; await db.execute('UPDATE fh.suggestion SET hidden_at = now() WHERE id = $1', [late]); return tx(fn); }) as typeof db.tx;
    expect((await w.admin.post(`/api/admin/suggestions/${late}/decision`, { decision: 'approve' })).body.error).toBe('hidden');

    // shown again, it is a relative's like any other: an assistant is told that it is there, and an administrator decides it
    ok(await w.admin.post('/api/admin/unhide', { kind: 'suggestion', id: change1 }));
    expect(await tool(helper, 'decide_review', { decisions: [{ id: change1, decision: 'keep' }] })).toContain('sent by somebody else');
    ok(await w.admin.post(`/api/admin/suggestions/${change1}/decision`, { decision: 'approve' }));
  });

  it('the scans sent with a suggestion go with what it was about: their rows, every stored file, and nobody else’s', async () => {
    const w = await world('approve-first');
    const send = async (c: Client, name: string, body: Record<string, unknown>) => {
      const upload = await uploadFile(w.t, c, { name });
      return { upload, id: ok(await c.post('/api/suggestions', { kind: 'correction', summary: 'Zansaid', details: 'Zansaid', sources: goodSources, attachments: [upload], ...body })).body.suggestion.id as string };
    };
    const waiting = await send(w.lee, 'zanwaiting.jpg', { personId: 'zed' });
    const kept = await send(w.lee, 'zankept.pdf', { personId: 'zed' });
    const work = await send(w.bea, 'zanwork.jpg', { personId: undefined, kind: 'fact', fact: { type: 'milestone', person: 'gus', kind: 'office', title: 'Zanmayor', date: '1951' } });
    const other = await send(w.bea, 'other.jpg', { personId: 'gus' });
    for (const x of [kept, work]) ok(await w.admin.post(`/api/admin/suggestions/${x.id}/decision`, { decision: 'approve' }));
    const files = (upload: string) => [...w.t.blobs.files.keys()].filter((k) => k.includes(upload));
    expect([waiting, kept, work, other].map((x) => files(x.upload).length)).toEqual([1, 2, 2, 1]);
    expect((await w.bea.get(`/api/uploads/${kept.upload}/file`)).status).toBe(302);

    // the store refuses at first: the file is closed to everyone but the administrators, and goes with the next removal
    const { remove } = w.t.blobs;
    w.t.blobs.remove = async (key: string) => { if (key.includes(kept.upload)) throw new Error('Refused'); return remove.call(w.t.blobs, key); };
    const first = ok(await w.admin.post('/api/admin/remove', { kind: 'person', id: 'zed', reason: 'Asked by the family' })).body.removed;
    expect(first.detail).toMatchObject({ attachments: 1, attachmentsLeft: 1 });
    expect(files(waiting.upload)).toEqual([]);
    for (const c of [w.bea, w.lee]) for (const x of [waiting, kept]) expect((await c.get(`/api/uploads/${x.upload}/file`)).status).toBe(404);
    w.t.blobs.remove = remove;
    const line = await eventId(w, "title = 'Zanmayor'");
    expect(ok(await w.admin.post('/api/admin/remove', { kind: 'event', id: line, reason: 'x' })).body.removed).toMatchObject({ versions: 4, detail: { attachments: 2 } });
    for (const x of [kept, work]) expect(files(x.upload)).toEqual([]);
    // (the copy of an approved record's scan that was filed under its source is a file of that source, removed as one)
    expect(found(await storage(w), ['zanwaiting', 'zankept', 'zanwork'])).toEqual(['source_file: zanwork']);
    // each is in the audit, and the sender is told that a file went; what was sent about something else is as it was
    expect(await row(w, "SELECT count(*) AS n FROM fh.change_log WHERE action = 'attachment-removed'")).toEqual({ n: 3 });
    expect(await row(w, `SELECT attachments_removed AS n FROM fh.suggestion WHERE id = '${kept.id}'`)).toEqual({ n: 1 });
    expect(files(other.upload)).toHaveLength(1);
    expect((await w.bea.get(`/api/uploads/${other.upload}/file`)).status).toBe(302);
  });

  it('the file of a hidden picture does not open, from the gallery or from where its sender sees it', async () => {
    const w = await world();
    const { mediaId } = ok(await change(w.lee, 'lee', { op: 'picture-add', uploadId: await uploadFile(w.t, w.lee), caption: 'Zancaption' })).body.change.op;
    const file = `/api/story/pictures/${mediaId}/file`;
    expect((await w.lee.get(file)).status).toBe(302);
    ok(await w.admin.post('/api/admin/hide', { kind: 'media', id: mediaId, reason: 'x' }));
    expect((await w.lee.get(file)).status).toBe(404);
    ok(await w.admin.post('/api/admin/hide', { kind: 'media', id: 'm-zan', reason: 'x' }));
    for (const name of ['zan111.jpg', 'zan222.jpg']) expect((await w.lee.get(`/api/media/file/${name}`)).status).toBe(404);
  });
});

describe('the import keeps hidden what was hidden', () => {
  it('a hidden line of the timeline or of the homes stays hidden when the lines around it move, or it is dated the same in other words', async () => {
    const w = await world();
    for (const id of ['gus:t1', 'gus:r0']) ok(await w.admin.post('/api/admin/hide', { kind: 'event', id, reason: 'x' }));
    const raw = family(true);
    const gus = raw.people.find((p) => p.id === 'gus') as Person;
    gus.timeline = [{ d: '1949', t: 'Left school', s: [] }, ...(gus.timeline ?? [])];
    gus.lived = `Harwell → ${gus.lived}`;
    await reimport(w.t, raw);
    const page = async () => (await w.lee.get('/api/people/gus')).body.person as Person;
    expect((await page()).timeline?.map((x) => x.t)).toEqual(['Left school', 'Moved to Leeds', 'Zanline two']);
    expect((await page()).lived).toBe('Harwell → Zantown');
    expect(found(await readAll(w, ['gus']), ['Zanline one', 'Zanhome'])).toEqual([]);
    // the hidden line in other words, further down
    const again = family();
    const later = again.people.find((p) => p.id === 'gus') as Person;
    later.timeline = [{ d: '1949', t: 'Left school', s: [] }, { d: '1950', t: 'Moved to Leeds', s: [5] }, { d: '1951', t: 'Joined the band', s: [] }, { d: '2 Feb 1971', t: 'Zanline one, corrected', s: [5] }];
    await reimport(w.t, again);
    expect((await page()).timeline?.map((x) => x.t)).toEqual(['Left school', 'Moved to Leeds', 'Joined the band']);
    ok(await w.admin.post('/api/admin/unhide', { kind: 'event', id: 'gus:t3' }));
    expect((await page()).timeline?.map((x) => x.t)).toContain('Zanline one, corrected');
  });

  it('a hidden record of the structured file stays hidden when the research rewords it', async () => {
    const w = await world();
    ok(await w.admin.post('/api/admin/hide', { kind: 'event', id: await eventId(w, "title = 'Zanoffice'"), reason: 'x' }));
    const raw = family();
    (raw.structured as { milestones: Record<string, unknown>[] }).milestones[0].note = 'Zanoffice held three times.';
    await reimport(w.t, raw);
    expect((await row(w, "SELECT text FROM fh.event WHERE title = 'Zanoffice'")).text).toBe('Zanoffice held three times.');
    expect(found(await readAll(w, ['gus']), ['Zanoffice'])).toEqual([]);
  });
});

describe('the import knows again what was removed, in other words', () => {
  type File = { milestones: Record<string, unknown>[]; occupations: Record<string, unknown>[] };
  const reworded = (change: (file: File) => void): RawData => {
    const raw = family();
    change(raw.structured as File);
    return raw;
  };
  const stored = async (w: World) => [...(await w.t.db.query<{ title: string }>("SELECT title FROM fh.event WHERE origin = 'milestone' AND person_id = 'gus' ORDER BY title")), ...(await w.t.db.query<{ title: string }>("SELECT title FROM fh.occupation WHERE person_id = 'gus' ORDER BY title"))].map((r) => r.title);
  const notices = async (w: World) => (await w.admin.get('/api/admin/notices')).body.notices.filter((n: { type: string }) => n.type === 'import-held').map((n: { held: unknown }) => n.held);
  const run = (w: World, raw: RawData) => {
    w.t.advance(1000);
    return importWorkspace(w.t.db, raw, { nowMs: w.t.now() });
  };

  it('an office removed for good and a line of work deleted do not come in under another id: they are held, counted and told', async () => {
    const w = await world();
    ok(await w.admin.post('/api/admin/remove', { kind: 'event', id: await eventId(w, "title = 'Zanoffice'"), reason: 'x' }));
    const work = String((await row(w, "SELECT id FROM fh.occupation WHERE title = 'Zanwork'")).id);
    ok(await w.admin.post(`/api/admin/facts/occupation/${work}/delete`, { reason: 'x' }));
    // as they were: neither comes back, and there is nothing to tell
    const same = await run(w, family());
    expect([same.structured.held, await stored(w), await notices(w)]).toEqual([{}, [], []]);
    // the note reworded; the title spelt otherwise and in another year; another title in the same year
    const other = reworded((f) => {
      f.milestones[0].note = 'Zanoffice held three times.';
      f.occupations[1] = { ...f.occupations[1], title: 'ZANWORK!', from: '1944', from_year: 1944 };
      f.milestones.push({ ...f.milestones[0], title: 'Zanoffice of the parish', note: undefined }, { ...f.milestones[0], title: 'Zanchurchwarden', date: '1951', year: 1951, note: undefined });
    });
    const report = await run(w, other);
    expect(report.structured.held).toEqual({ occupations: [{ id: expect.any(String), entry: 2 }], milestones: [{ id: expect.any(String), entry: 1 }, { id: expect.any(String), entry: 3 }] });
    expect(report.skipped.filter((x) => x.includes('Held for an administrator'))).toHaveLength(3);
    expect(report.skipped.join(' ')).not.toMatch(/zan/i);
    // what is like neither comes in as ever
    expect(await stored(w)).toEqual(['Zanchurchwarden']);
    expect(await notices(w)).toEqual([{ milestones: 2, occupations: 1 }]);
    // once told, it is not told again until something else is held
    const [{ id }] = (await w.admin.get('/api/admin/notices')).body.notices.filter((n: { type: string }) => n.type === 'import-held');
    ok(await w.admin.post(`/api/admin/notices/${id}/dismiss`, {}));
    const again = await run(w, other);
    expect([Object.keys(again.structured.held).length, again.applied, await notices(w)]).toEqual([2, null, []]);
    // someone else's office of the same name and year is another
    await run(w, reworded((f) => void f.milestones.push({ ...f.milestones[0], person_id: 'ivy', note: undefined })));
    expect(await row(w, "SELECT count(*) AS n FROM fh.event WHERE origin = 'milestone' AND person_id = 'ivy'")).toEqual({ n: 1 });
  });

  it('nothing of the removed words is kept to know it by, and no list gives out what is', async () => {
    const w = await world();
    ok(await w.admin.post('/api/admin/remove', { kind: 'event', id: await eventId(w, "title = 'Zanoffice'"), reason: 'x' }));
    const [entry] = await w.t.db.query<{ detail: { like: string } }>("SELECT detail FROM fh.change_log WHERE action = 'removed'");
    expect(entry.detail.like).toMatch(/^[0-9a-f]{12}(\.[0-9a-f]{24}){2}$/);
    expect(found(await storage(w), ['Zanoffice'])).toEqual([]);
    for (const path of ['/api/admin/audit', '/api/admin/changes', '/api/admin/changes?table=event']) expect(JSON.stringify((await w.admin.get(path)).body)).not.toContain(entry.detail.like.slice(0, 12));
  });

  it('a deletion that is taken back is forgotten, and the record is the research’s again', async () => {
    const w = await world();
    const work = String((await row(w, "SELECT id FROM fh.occupation WHERE title = 'Zanwork'")).id);
    ok(await w.admin.post(`/api/admin/facts/occupation/${work}/delete`, { reason: 'x' }));
    const [entry] = (await w.admin.get('/api/admin/changes?table=occupation')).body.changes;
    ok(await w.admin.post(`/api/admin/changes/${entry.id}/undo`, { reason: 'x' }));
    const report = await run(w, reworded((f) => { f.occupations[1] = { ...f.occupations[1], title: 'Zanwork' , note: 'Read again.' }; }));
    expect(report.structured.held).toEqual({});
    expect(await stored(w)).toContain('Zanwork');
  });
});

describe('the changes kept with a page', () => {
  it('a change of several fields keeps the others; an administrator still sees what is hidden, and nobody what was removed', async () => {
    const w = await world();
    const id = await kept(w, 'gus', { op: 'fields', fields: { born: { d: '9 Sep 1909' }, evidence: 'Read in the register.' }, was: { born: { d: '7 Jul 1907' }, evidence: 'Zanevidence of his birth.' } }, register);
    const of = async (c: Client) => (await c.get('/api/people/gus/profile/history')).body.changes.find((x: { id: string }) => x.id === id);
    ok(await w.admin.post('/api/admin/hide', { kind: 'field', id: 'gus', field: 'born', reason: 'x' }));
    expect(await of(w.bea)).toMatchObject({ summary: 'Evidence: Read in the register.', keys: ['field:evidence'], before: { evidence: 'Zanevidence of his birth.' }, after: { evidence: 'Read in the register.' } });
    expect((await of(w.bea)).after.born).toBeUndefined();
    expect((await of(w.admin)).after.born).toEqual({ d: '9 Sep 1909' });
    ok(await w.admin.post('/api/admin/remove', { kind: 'field', id: 'gus', field: 'born', reason: 'x' }));
    for (const c of [w.bea, w.admin]) expect((await of(c)).after).toEqual({ evidence: 'Read in the register.' });
  });

  it('what is waiting about a removed thing is closed, and what is written there afterwards is shown', async () => {
    const w = await world('approve-first');
    const { id } = ok(await change(w.lee, 'gus', fieldChange('born', { d: '7 Jul 1907' }, { d: '9 Sep 1909' }))).body.change;
    ok(await w.admin.post('/api/admin/remove', { kind: 'field', id: 'gus', field: 'born', reason: 'x' }));
    expect(await row(w, `SELECT status, summary, proposed, decided_role FROM fh.suggestion WHERE id = '${id}'`)).toEqual({ status: 'rejected', summary: 'Removed for good by an administrator', proposed: null, decided_role: 'admin' });
    expect((await w.admin.get('/api/admin/suggestions')).body.suggestions).toEqual([]);
    w.t.advance(1000);
    const next = await kept(w, 'gus', fieldChange('born', { d: null }, { d: 'about 1910' }));
    expect((await w.bea.get('/api/people/gus')).body.person).toMatchObject({ born: { d: 'about 1910' }, years: expect.stringContaining('1910') });
    expect((await w.bea.get('/api/people/gus/profile/history')).body.changes.map((x: { id: string }) => x.id)).toEqual([next]);
    await reimport(w.t, family(true));
    expect((await w.bea.get('/api/people/gus')).body.person.born.d).toBe('about 1910');
  });

  it('someone asked to agree is not shown the hidden value beside it, nor its sender on taking it back', async () => {
    const w = await world('approve-first');
    const { id } = ok(await change(w.lee, 'bea', fieldChange('born', { d: '12 Mar 1975' }, { d: '13 Mar 1975' }))).body.change;
    expect((await w.bea.get('/api/me/approvals')).body.count).toBe(1);
    ok(await w.admin.post('/api/admin/hide', { kind: 'field', id: 'bea', field: 'born', reason: 'x' }));
    expect((await w.bea.get('/api/me/approvals')).body).toMatchObject({ count: 0, waiting: [] });
    expect((await w.bea.post(`/api/me/approvals/${id}`, { decision: 'approve' })).status).toBe(404);
    expect(found(await readAll(w, ['bea']), ['Mar 1975'])).toEqual([]);
    const back = await w.lee.post(`/api/suggestions/${id}/withdraw`);
    expect(back.status, JSON.stringify(back.body)).toBeLessThan(500);
    expect(JSON.stringify(back.body)).not.toContain('12 Mar 1975');
  });

  it('rows a removal left behind before it cleaned them are not read out either', async () => {
    const w = await world();
    await kept(w, 'gus', { op: 'life-add', item: { type: 'home', place: 'Zansite Town' } });
    const id = await eventId(w, "place_text = 'Zansite Town'");
    // as it was: the row and its audit entry, and nothing else
    w.t.advance(1000);
    await w.t.db.execute('DELETE FROM fh.citation WHERE event_id = $1', [id]);
    await w.t.db.execute('DELETE FROM fh.event WHERE id = $1', [id]);
    await w.t.db.execute("INSERT INTO fh.change_log (id, at, actor, table_name, row_id, action, reason) VALUES ('zzz', $1, 'account', 'event', $2, 'removed', 'x')", [new Date(w.t.now()).toISOString(), id]);
    expect(found(await readAll(w, ['gus']), ['Zansite'])).toEqual([]);
  });

  it('the pages of the history are full past changes that may not be read', async () => {
    const w = await world();
    const ids: string[] = [];
    for (let i = 0; i < 120; i++) {
      const [field, value] = i % 2 ? ['about', `Zanabout ${i}`] : ['evidence', `Read ${i}`];
      const id = `h${String(i).padStart(12, '0')}`;
      if (field === 'evidence') ids.unshift(id);
      await w.t.db.execute("INSERT INTO fh.suggestion (id, status, kind, person_id, summary, proposed, sources, author_id, decided_at, created_at) VALUES ($1, 'approved', 'profile', 'gus', $2, $3, '[]', 'someone', $4, $4)", [id, value, { change: { op: { op: 'fields', fields: { [field]: value }, was: {} }, sources: [] }, applied: { shown: { before: {}, after: { [field]: value } }, made: [], fields: [field] } }, new Date(w.t.now()).toISOString()]);
    }
    ok(await w.admin.post('/api/admin/hide', { kind: 'field', id: 'gus', field: 'about', reason: 'x' }));
    const read: string[][] = [];
    for (let next: string | null = null, n = 0; n < 5 && (n === 0 || next); n++) {
      const body: { changes: { id: string }[]; next: string | null } = (await w.bea.get(`/api/people/gus/profile/history${next ? `?cursor=${next}` : ''}`)).body;
      read.push(body.changes.map((x) => x.id));
      next = body.next;
    }
    expect(read.map((x) => x.length)).toEqual([50, 10]);
    expect(read.flat()).toEqual(ids);
  });
});

describe('someone hidden or removed is not named by what goes through them', () => {
  /** Every answer that holds this id as a value, but those that are about what was asked for by it. */
  const naming = async (w: World, id: string, people: string[]) => found(await readAll(w, people), [`"${id}"`, `\\"${id}\\"`]);

  it.each([['zed', ['otto', 'ike', 'nil']], ['abe', ['sam', 'ike', 'val']], ['ivy', ['tom', 'otto', 'gus', 'bea']]] as const)('%s, by whose marriage someone is a step-parent, or through whom someone is related', async (id, people) => {
    const w = await world();
    const named = async () => (await naming(w, id, [...people])).filter((x) => /index|people|person/.test(x));
    const before = await named();
    expect(before.some((x) => x.startsWith('Lee /api/index?part='))).toBe(true);
    expect(before.some((x) => x.startsWith('Lee /api/index:'))).toBe(true);
    ok(await w.admin.post('/api/admin/hide', { kind: 'person', id, reason: 'x' }));
    expect(await naming(w, id, [...people])).toEqual([]);
    await reimport(w.t, family(true));
    expect(await naming(w, id, [...people])).toEqual([]);
    ok(await w.admin.post('/api/admin/remove', { kind: 'person', id, reason: 'x' }));
    expect(await naming(w, id, [...people])).toEqual([]);
    expect(Number((await row(w, `SELECT count(*) AS n FROM fh.parent_link WHERE via_parent_id = '${id}'`)).n) + Number((await row(w, `SELECT count(*) AS n FROM fh.person WHERE relation_via_id = '${id}'`)).n)).toBe(0);
    await reimport(w.t, family());
    expect(await naming(w, id, [...people])).toEqual([]);
  });

  it('a hidden or removed marriage, or parent, is not told by the step-parent it makes', async () => {
    const w = await world();
    const steps = async (of: string) => ((await w.lee.get(`/api/people/${of}`)).body.person.steps ?? []) as { id: string; via?: string }[];
    expect((await steps('sam')).map((s) => [s.id, s.via])).toEqual([['val', 'abe']]);
    expect((await steps('otto')).map((s) => s.id)).toEqual(['gus', 'nil']);
    for (const [target, of] of [[{ id: 'val', field: 'spouses' }, 'sam'], [{ id: 'gus', field: 'spouses' }, 'otto'], [{ id: 'ike', field: 'parents' }, 'ike']] as const) {
      ok(await w.admin.post('/api/admin/hide', { kind: 'field', ...target, reason: 'x' }));
      expect((await steps(of)).filter((s) => s.via === 'abe' || s.via === 'ivy')).toEqual([]);
      ok(await w.admin.post('/api/admin/remove', { kind: 'field', ...target, reason: 'x' }));
      expect((await steps(of)).filter((s) => s.id === 'val' || s.id === 'gus')).toEqual([]);
    }
    const via = async () => (await w.lee.get('/api/people/val')).body.person.relVia;
    expect(await via()).toBeUndefined();
    await reimport(w.t, family(true));
    expect(await via()).toBeUndefined();
    for (const of of ['sam', 'otto', 'ike']) expect((await steps(of)).filter((s) => s.via === 'abe' || s.via === 'ivy')).toEqual([]);
  });
});

describe('what follows from a hidden field', () => {
  it('a hidden traveller is not named to someone who changes the journey', async () => {
    const w = await world('approve-first');
    ok(await w.admin.post('/api/admin/hide', { kind: 'person', id: 'otto', reason: 'x' }));
    const sent = await change(w.lee, 'gus', { op: 'journey-remove', id: 'zan-voyage', reason: 'Another man.' });
    expect(sent.status).toBe(202);
    expect(JSON.stringify([sent.body, (await w.lee.get('/api/people/gus/profile')).body, (await w.lee.get('/api/suggestions')).body])).not.toContain('"otto"');
  });

  it('naming someone hidden is answered as naming someone who does not exist, whatever it is in, and says nothing of where they are', async () => {
    const w = await world('approve-first');
    const mine = async (people: string[]) => ok(await w.lee.post('/api/me/story/pictures', { uploadId: await uploadFile(w.t, w.lee), caption: 'A walk', people })).body.picture.id as string;
    const picture = await mine(['otto']);
    // otto is on the journey, in the pictures, and ivy's child; nil is on none of it; nobody-1900 does not exist
    for (const id of ['otto', 'nil']) ok(await w.admin.post('/api/admin/hide', { kind: 'person', id, reason: 'x' }));
    ok(await w.admin.post('/api/admin/hide', { kind: 'media', id: 'm-zan', reason: 'x' }));
    ok(await w.lee.patch('/api/me', { researchConsent: true }));
    const headers = { accept: 'application/json', authorization: `Bearer ${w.token}`, 'mcp-protocol-version': '2025-11-25' };
    const tool = (name: string, args: Record<string, unknown>) => new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, args) } }, { csrf: false, origin: null, cookies: false, headers });
    const story = (more: Record<string, unknown>) => ({ kind: 'story', summary: 'A story', details: '', sources: goodSources, story: { title: 'The walk', markdown: 'They walked.', ...more } });
    const journey = (people: unknown[], more: Record<string, unknown> = {}) => ({ op: 'journey-edit', id: 'zan-voyage', journey: { people, ...more }, was: {} });
    const naming: Record<string, (id: string) => Promise<{ status: number; body: unknown }>> = {
      'a traveller': (id) => change(w.lee, 'gus', journey([{ id: 'gus' }, { id }]), register),
      'a traveller with a note': (id) => change(w.lee, 'gus', journey([{ id: 'gus' }, { id, note: 'Seen aboard' }]), register),
      'a traveller, and something else that is wrong': (id) => change(w.lee, 'gus', journey([{ id: 'gus' }, { id }], { from: '12 High Street' }), register),
      'a traveller, by an administrator': (id) => change(w.admin, 'gus', journey([{ id: 'gus' }, { id }]), register),
      'a traveller, through an assistant': (id) => tool('update_person', { personId: 'gus', summary: 'What it says', sources: goodSources, changes: [{ op: 'journey-edit', id: 'zan-voyage', journey: { people: [{ id: 'gus' }, { id }] } }] }),
      'a new journey': (id) => w.lee.post('/api/suggestions', { kind: 'journey', summary: 'A journey', details: '', sources: goodSources, journey: { title: 'To York', kind: 'relocation', from: 'Leeds', to: 'York', people: [{ id: 'gus' }, { id }] } }),
      'a link of a story': (id) => w.lee.post('/api/suggestions', story({ markdown: `With [someone](person:${id}).` })),
      'a card of a story': (id) => w.lee.post('/api/suggestions', story({ markdown: `They walked.\n\n::person ${id}` })),
      'the people of a story': (id) => w.lee.post('/api/suggestions', story({ people: ['gus', id] })),
      'a new version of a story': (id) => w.lee.post('/api/suggestions', { ...story({ slug: 'the-alders', title: 'The Alders', markdown: `Bees, and [someone](person:${id}).` }), base: 'x' }),
      'a life story': (id) => change(w.lee, 'gus', { op: 'fields', fields: { narrative: `With [someone](person:${id}).` }, was: { narrative: null } }, register),
      'an idea for a story': (id) => tool('pitch_story', { pitch: 'They set out and one of them did not walk back.', why: 'Nobody has said who it was, and it is a good read.', people: ['gus', id] }),
      'the people of one\'s picture': (id) => w.lee.patch(`/api/me/story/pictures/${picture}`, { people: ['lee', id] }),
      'a tag': (id) => w.lee.post('/api/media/m-gus/tags', { op: 'add', personId: id }),
      'a tag taken off': (id) => w.lee.send('DELETE', `/api/media/m-gus/tags/${id}`, { reason: 'Not them' }),
      'a picture added': async (id) => change(w.lee, 'gus', { op: 'picture-add', uploadId: await uploadFile(w.t, w.lee), people: [id] }),
      'a child linked': (id) => change(w.lee, 'ivy', { op: 'connection-add', relation: 'child', other: { personId: id } }, register),
      'a child\'s other parent': (id) => change(w.lee, 'ivy', { op: 'connection-add', relation: 'child', other: { newPerson: { name: 'Quin Rowan' } }, coParentId: id }, register),
      'a link changed': (id) => change(w.lee, 'ivy', { op: 'connection-edit', relation: 'child', otherId: id, kind: 'adoptive', was: {} }, register),
      'a link removed': (id) => change(w.lee, 'ivy', { op: 'connection-remove', relation: 'child', otherId: id, reason: 'Not hers' }, register),
      'a picture shown in a story': (id) => w.lee.post('/api/suggestions', story({ markdown: `They walked.\n\n![there](picture:${id === 'otto' ? 'm-zan' : id})` })).then((r) => ({ ...r, status: r.status, body: JSON.parse(JSON.stringify(r.body).replaceAll('m-zan', id)) })),
      'a record of a tie': (id) => w.lee.post('/api/suggestions', { kind: 'fact', summary: 'A tie', details: '', sources: goodSources, fact: { type: 'association', person: 'gus', other: id, kind: 'witness' } }),
    };
    const wrong: string[] = [];
    const leeSub = (await w.lee.get('/api/me')).body.user.sub as string;
    for (const [what, name] of Object.entries(naming)) {
      // (a refusal of what is sent counts as one of the day's changes: each kind has a day of its own here)
      for (const kind of ['profile-own', 'profile-others']) await w.t.kv.delete(`RATE#${leeSub}`, `${kind}#${new Date(w.t.now()).toISOString().slice(0, 10)}`);
      const [none, there, elsewhere] = await Promise.all(['nobody-1900', 'otto', 'nil'].map(async (id) => { const r = await name(id); return JSON.stringify([r.status, r.body]).replaceAll(id, 'ID'); }));
      if (none === undefined || /^\[20[12]/.test(none) || (none.startsWith('[200') && !none.includes('"isError":true'))) wrong.push(`${what}: accepted: ${none}`);
      if (there !== none || elsewhere !== none) wrong.push(`${what}: ${none} / ${there} / ${elsewhere}`);
    }
    expect(wrong).toEqual([]);
    // and a list sent back without them takes none of them off, nor changes what is said of them
    const at = async () => [(await row(w, "SELECT note FROM fh.journey_person WHERE journey_id = 'zan-voyage' AND person_id = 'otto'"))?.note, Number((await row(w, "SELECT count(*) AS n FROM fh.media_person WHERE person_id = 'otto' AND media_id LIKE 'self-%'")).n)];
    expect(await at()).toEqual(['Zantraveller.', 1]);
    await kept(w, 'gus', journey([{ id: 'gus', note: 'Of the party' }, { id: 'zed' }]), register);
    ok(await w.lee.patch(`/api/me/story/pictures/${picture}`, { people: ['lee', 'gus'], caption: 'A long walk' }));
    expect(await at()).toEqual(['Zantraveller.', 1]);
  });

  it('a member\'s own entries go with their timeline and their homes, from My story too, and come back with them', async () => {
    const w = await world('approve-first');
    for (const [kind, extra] of [['other', { text: 'Zantold' }], ['residence', { place: 'Zanflat', fromYear: 1999 }]] as const) ok(await w.bea.post('/api/me/story/events', { kind, ...extra }));
    await approveStory(w);
    const told = async () => found(await readAll(w, ['bea']), ['Zantold', 'Zanflat']);
    expect((await told()).some((x) => x.startsWith('Bea /api/me/story'))).toBe(true);
    for (const field of ['timeline', 'lived']) ok(await w.admin.post('/api/admin/hide', { kind: 'field', id: 'bea', field, reason: 'x' }));
    expect(await told()).toEqual([]);
    for (const field of ['timeline', 'lived']) ok(await w.admin.post('/api/admin/unhide', { kind: 'field', id: 'bea', field }));
    expect((await told()).length).toBeGreaterThan(0);
  });

  it('a parent who answers for a child is not named as one where the parents are hidden', async () => {
    const w = await world('approve-first');
    const tom = await signUpRelative(w.t, await inviteFor(w.t, 'tom'), 'tom@family.test', 'Tom', 'Alder');
    const sent = ok(await change(w.lee, 'kit', fieldChange('evidence', null, 'Read.'), register)).body.change;
    expect(sent.waitingOn.map((p: { id: string }) => p.id)).toEqual(['tom']);
    ok(await w.admin.post('/api/admin/hide', { kind: 'field', id: 'kit', field: 'parents', reason: 'x' }));
    const seen = async () => JSON.stringify([(await w.lee.get('/api/people/kit/profile')).body, (await w.lee.get('/api/suggestions')).body, (await w.bea.get('/api/people/kit/profile/history')).body]);
    expect(await seen()).not.toContain('Tom Alder');
    ok(await tom.post(`/api/me/approvals/${sent.id}`, { decision: 'approve' }));
    expect(await seen()).toContain('Read.');
    expect(await seen()).not.toContain('Tom Alder');
  });
});

describe('what a story and a life story show and name', () => {
  const TEXT = ['# Bricks', '![Zanshown at the kiln](picture:m-zan)', 'It began with [Gus](person:gus) and [Zandra](person:zed), who made bricks.', '::person zed | Zancard', '::journey zan-voyage', 'The end.'].join('\n\n');
  const READ = ['# Bricks', 'It began with [Gus](person:gus) and Zandra, who made bricks.', 'The end.'].join('\n\n');
  const HIDE = [{ kind: 'media', id: 'm-zan' }, { kind: 'person', id: 'zed' }, { kind: 'journey', id: 'zan-voyage' }];
  const IDS = ['m-zan', 'person:zed', '::person zed', 'zan-voyage', 'Zanshown', 'Zancard'];
  const stored = async (w: World) => ({ story: await row(w, "SELECT body_md, hero FROM fh.story WHERE slug = 'the-alders'"), life: (await row(w, "SELECT narrative FROM fh.person WHERE id = 'gus'")).narrative });
  const listed = async (w: World) => (await w.t.db.query<{ person_id: string }>("SELECT person_id FROM fh.story_person WHERE story_slug = 'the-alders' AND in_list ORDER BY position")).map((r) => r.person_id);
  const story = async (c: Client) => (await c.get('/api/stories/the-alders')).body;
  const life = async (c: Client) => (await c.get('/api/people/gus/profile')).body.texts.narrative.value as string;
  const tool = async (w: World, name: string, args: Record<string, unknown>) => {
    const r = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, args) } }, { csrf: false, origin: null, cookies: false, headers: { accept: 'application/json', authorization: `Bearer ${w.token}`, 'mcp-protocol-version': '2025-11-25' } });
    expect(r.body.result.isError, JSON.stringify(r.body).slice(0, 400)).toBeFalsy();
    return r.body.result.structuredContent ?? JSON.parse(r.body.result.content[0].text);
  };
  /** Both texts written, and with `waiting` a new version of each sent by Lee. */
  async function told(waiting = false): Promise<World> {
    const w = await world('approve-first');
    ok(await w.admin.put('/api/stories/the-alders', { ...(await story(w.admin)), markdown: TEXT }));
    await kept(w, 'gus', fieldChange('narrative', await life(w.lee), TEXT), register);
    if (!waiting) return w;
    ok(await w.lee.put('/api/stories/the-alders', { version: (await story(w.lee)).version, markdown: `${TEXT}\n\nMore.`, summary: 'More of it', sources: goodSources }));
    ok(await change(w.lee, 'gus', fieldChange('narrative', TEXT, `${TEXT}\n\nMore.`), register));
    return w;
  }

  it('nothing hidden in them is named by any answer, and all of it is back when it is shown again', async () => {
    const w = await told(true);
    const all = async () => found(await readAll(w, ['gus']), IDS);
    const before = await all();
    for (const s of IDS) for (const where of ['/api/stories/the-alders', '/api/people/gus/profile:', '/api/suggestions', '/history', 'tool get_story', 'tool get_person_for_update']) expect(before.some((x) => x.includes(where) && x.endsWith(`: ${s}`)), `${s} in ${where}`).toBe(true);
    const was = await stored(w);
    for (const x of HIDE) ok(await w.admin.post('/api/admin/hide', { ...x, reason: 'x' }));
    expect(await all()).toEqual([]);
    expect(await story(w.lee)).toMatchObject({ markdown: READ, people: ['gus'] });
    expect((await story(w.lee)).hero).toBeUndefined();
    expect(await life(w.lee)).toBe(READ);
    expect((await tool(w, 'get_story', { slug: 'the-alders' })).problem).toBeUndefined();
    for (const x of HIDE) ok(await w.admin.post('/api/admin/unhide', x));
    expect(await stored(w)).toEqual(was);
    expect((await all()).length).toBe(before.length);
    for (const x of HIDE) ok(await w.admin.post('/api/admin/remove', { ...x, reason: 'x' }));
    expect(await all()).toEqual([]);
  });

  it('a save written from what was handed out keeps the cover, and whatever else was not shown', async () => {
    const w = await told();
    const was = await stored(w);
    for (const x of HIDE) ok(await w.admin.post('/api/admin/hide', { ...x, reason: 'x' }));
    // as the site's editor sends it: a story without a cover has an empty one
    const doc = await story(w.admin);
    expect(await listed(w)).toEqual(['gus', 'zed']);
    ok(await w.admin.put('/api/stories/the-alders', { version: doc.version, title: doc.title, markdown: doc.markdown.replace('The end.', 'The very end.'), hero: '', kicker: '', dek: '', people: ['ivy', 'gus'] }));
    expect((await stored(w)).story).toEqual({ body_md: TEXT.replace('The end.', 'The very end.'), hero: 'm-zan' });
    expect(await listed(w)).toEqual(['ivy', 'gus', 'zed']);
    // a member's, kept by an administrator; and an assistant's
    const next = await story(w.lee);
    const { suggestion } = ok(await w.lee.put('/api/stories/the-alders', { version: next.version, markdown: next.markdown.replace('very end', 'whole end'), hero: null, summary: 'Another end' })).body;
    ok(await w.admin.post(`/api/admin/suggestions/${suggestion.id}/decision`, { decision: 'approve' }));
    expect((await stored(w)).story).toEqual({ body_md: TEXT.replace('The end.', 'The whole end.'), hero: 'm-zan' });
    const read = await tool(w, 'get_story', { slug: 'the-alders' });
    const made = await tool(w, 'update_story', { slug: 'the-alders', version: read.version, summary: 'The end again', edits: [{ old_text: 'The whole end.', new_text: 'The end.[^1]' }], sources: goodSources });
    ok(await w.admin.post(`/api/admin/suggestions/${made.id}/decision`, { decision: 'approve' }));
    expect((await stored(w)).story).toEqual({ body_md: TEXT.replace('The end.', 'The end.[^1]'), hero: 'm-zan' });
    // the life story, by an administrator and by a member
    w.t.advance(1000);
    ok(await change(w.admin, 'gus', fieldChange('narrative', READ, READ.replace('The end.', 'The very end.')), register));
    expect((await stored(w)).life).toBe(TEXT.replace('The end.', 'The very end.'));
    await kept(w, 'gus', fieldChange('narrative', READ.replace('The end.', 'The very end.'), READ), register);
    expect((await stored(w)).life).toBe(TEXT);
    for (const x of HIDE) ok(await w.admin.post('/api/admin/unhide', x));
    expect(await stored(w)).toEqual({ ...was, story: { ...(was.story as object), body_md: TEXT.replace('The end.', 'The end.[^1]') } });
    expect((await story(w.lee)).hero).toBe('m-zan');
  });

  it('another cover is a change of it; a version from before something was hidden is of another story', async () => {
    const w = await told();
    const before = await story(w.admin);
    ok(await w.admin.post('/api/admin/hide', { ...HIDE[0], reason: 'x' }));
    expect((await w.admin.put('/api/stories/the-alders', { version: before.version, markdown: before.markdown })).body.error).toBe('changed_since');
    // naming the hidden one is naming a picture nobody has
    const { version, markdown } = await story(w.lee);
    const sent = async (hero: string) => (await w.lee.put('/api/stories/the-alders', { version, markdown, hero, summary: 'Another cover' })).body;
    expect(await sent('m-zan')).toEqual(await sent('m-none'));
    ok(await w.admin.put('/api/stories/the-alders', { version, markdown, hero: 'm-gus' }));
    expect((await stored(w)).story).toEqual({ body_md: TEXT, hero: 'm-gus' });
  });

  it('a draft that shows a picture hidden since is published without it', async () => {
    const w = await told();
    const { suggestion } = ok(await w.lee.post('/api/stories', { title: 'Another tale', markdown: 'Words.\n\n![Zan](picture:m-zan)', hero: 'm-zan', summary: 'A new one', sources: goodSources })).body;
    ok(await w.admin.post('/api/admin/hide', { ...HIDE[0], reason: 'x' }));
    ok(await w.admin.post(`/api/admin/suggestions/${suggestion.id}/decision`, { decision: 'approve' }));
    expect(await row(w, "SELECT body_md, hero FROM fh.story WHERE title = 'Another tale'")).toEqual({ body_md: 'Words.', hero: null });
  });

  it('a hidden portrait is not named by the change that chose another', async () => {
    const w = await world();
    ok(await w.admin.post('/api/admin/hide', { kind: 'media', id: 'm-zan', reason: 'x' }));
    ok(await w.admin.post('/api/admin/unhide', { kind: 'media', id: 'm-zan' }));
    ok(await change(w.admin, 'gus', { op: 'portrait', mediaId: 'm-zan' }, []));
    w.t.advance(1000);
    ok(await change(w.admin, 'gus', { op: 'portrait', mediaId: 'm-gus' }, []));
    expect(found(await readAll(w, ['gus']), ['m-zan']).some((x) => x.includes('/history'))).toBe(true);
    ok(await w.admin.post('/api/admin/hide', { kind: 'media', id: 'm-zan', reason: 'x' }));
    expect(found(await readAll(w, ['gus']), ['m-zan'])).toEqual([]);
  });

  it('someone hidden is not among the people of a story idea', async () => {
    const w = await world();
    ok(await w.lee.post('/api/suggestions', { kind: 'story-pitch', pitch: { pitch: 'Two of them miss the last boat home.', why: 'They have to walk through the night.', people: ['gus', 'zed'] } }));
    expect(JSON.stringify(await tool(w, 'list_story_pitches', {}))).toContain('zed');
    ok(await w.admin.post('/api/admin/hide', { kind: 'person', id: 'zed', reason: 'x' }));
    expect(JSON.stringify(await tool(w, 'list_story_pitches', {}))).not.toContain('zed');
  });
});

describe('what is hidden is not told by a refusal', () => {
  it('neither a birth year nor a marriage', async () => {
    const w = await world();
    const parent = () => change(w.lee, 'gus', { op: 'connection-add', relation: 'child', other: { personId: 'sam' } });
    expect((await parent()).body).toMatchObject({ error: expect.any(String) });
    ok(await w.admin.post('/api/admin/hide', { kind: 'field', id: 'gus', field: 'born', reason: 'x' }));
    expect(JSON.stringify((await parent()).body)).not.toContain('1907');
    const marry = () => change(w.admin, 'tom', { op: 'connection-add', relation: 'partner', other: { personId: 'uma' } });
    expect(JSON.stringify((await marry()).body)).toContain('Ana Alder');
    ok(await w.admin.post('/api/admin/hide', { kind: 'field', id: 'tom', field: 'spouses', reason: 'x' }));
    expect(JSON.stringify((await marry()).body)).not.toContain('Ana Alder');
  });
});

describe('a family link that is hidden is not told of to someone who proposes it', () => {
  const add = (relation: string, personId: string, more: Record<string, unknown> = {}) => ({ op: 'connection-add', relation, other: { personId }, allowUnusual: true, ...more });
  const partner = "DELETE FROM fh.partnership WHERE person_a_id = 'gus' AND person_b_id = 'ivy'";
  const CASES: [string, Record<string, unknown>, Record<string, unknown>, string, RegExp][] = [
    ['a partner', { kind: 'field', id: 'gus', field: 'spouses' }, add('partner', 'ivy'), partner, /Gus Alder and Ivy Alder are recorded as partners, and that link is hidden\./],
    ['a partner, hidden on the other page', { kind: 'field', id: 'ivy', field: 'spouses' }, add('partner', 'ivy'), partner, /are recorded as partners, and that link is hidden\./],
    ['a parent', { kind: 'field', id: 'gus', field: 'parents' }, add('parent', 'ned'), "DELETE FROM fh.parent_link WHERE child_id = 'gus' AND parent_id = 'ned'", /Ned Alder is recorded as a parent of Gus Alder, and that link is hidden\./],
    ['a third parent, where the two are hidden', { kind: 'field', id: 'gus', field: 'parents' }, add('parent', 'val'), "DELETE FROM fh.parent_link WHERE child_id = 'gus'", /Gus Alder has 2 birth parents on record, not all of whom are shown\./],
    ['a third parent, where one of the two is someone hidden', { kind: 'person', id: 'ada' }, add('parent', 'val'), "DELETE FROM fh.parent_link WHERE child_id = 'gus' AND parent_id = 'ada'", /Gus Alder has 2 birth parents on record, not all of whom are shown\./],
    ['a parent who is a partner', { kind: 'field', id: 'gus', field: 'spouses' }, add('child', 'ivy', { kind: 'adoptive' }), partner, /are recorded as partners, and that link is hidden\./],
  ];
  /** An answer without what is of its own: ids and times. */
  const plain = (r: { status: number; body: unknown }) => [r.status, JSON.stringify(r.body).replace(/"(id|setId|created|when|review|url|reading|set_id)":"[^"]*"/g, '"$1":""').replace(/\b(0m|set-)[0-9a-z]{15,}\b|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '')];

  it.each(CASES)('%s: the answer is the one of a record without it, and an administrator is told', async (_name, target, op, gone, words) => {
    const send = async (without: boolean, mode?: 'approve-first') => {
      const w = await world(mode);
      ok(await w.admin.post('/api/admin/hide', { ...target, reason: 'x' }));
      if (without) await w.t.db.execute(gone);
      w.t.app.deps.tree.invalidate();
      const headers = { accept: 'application/json', authorization: `Bearer ${w.token}`, 'mcp-protocol-version': '2025-11-25' };
      const tool = async (dry: boolean) => plain(await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_person', arguments: asAssistant('update_person', { personId: 'gus', summary: 'What the register says', sources: goodSources, changes: [op], ...(dry ? { dry_run: true } : {}) }) } }, { csrf: false, origin: null, cookies: false, headers }));
      const asked = [await tool(true), await tool(false)];
      const site = await change(w.bea, 'gus', op, register);
      return { w, site, all: [...asked, plain(site), plain(await w.lee.get('/api/suggestions'))] };
    };
    // by hand, at once: the answer is the same too, whether it applies or waits, and what is hidden stays hidden
    const [byHand, bare] = [await send(false), await send(true)];
    expect(byHand.all).toEqual(bare.all);
    expect(JSON.stringify(byHand.all)).not.toMatch(/hidden|on record/);
    if (byHand.site.body.applied) {
      const said = (await byHand.w.admin.get('/api/admin/changes?limit=20')).body.changes.map((c: { reason: string | null }) => c.reason ?? '').join(' ');
      expect(said).toMatch(words);
    }
    const [hidden, none] = [await send(false, 'approve-first'), await send(true, 'approve-first')];
    expect(hidden.all).toEqual(none.all);
    const { w, site } = hidden;
    expect([site.status, site.body.applied, site.body.change.state, site.body.change.needs]).toEqual([202, false, 'waiting', 'admin']);
    // the administrators see that it is there and hidden, and approving it says so and does nothing
    const [entry] = (await w.admin.get('/api/admin/suggestions')).body.suggestions.filter((x: { id: string }) => x.id === site.body.change.id);
    expect(entry.profile.hiddenLink.join(' ')).toMatch(words);
    expect((await none.w.admin.get('/api/admin/suggestions')).body.suggestions[0].profile.hiddenLink).toBeUndefined();
    const before = await row(w, 'SELECT (SELECT count(*) FROM fh.partnership) AS s, (SELECT count(*) FROM fh.parent_link) AS l');
    const decided = await w.admin.post(`/api/admin/suggestions/${site.body.change.id}/decision`, { decision: 'approve' });
    expect(decided.status, JSON.stringify(decided.body)).toBe(409);
    expect(await row(w, 'SELECT (SELECT count(*) FROM fh.partnership) AS s, (SELECT count(*) FROM fh.parent_link) AS l')).toEqual(before);
    ok(await w.admin.post(`/api/admin/suggestions/${site.body.change.id}/decision`, { decision: 'reject', note: 'Known already.' }));
  });
});

describe('people a few at a time', () => {
  type View = { id: string; rel: string; gen?: number; ahn?: number; side: string | null };
  const from = async (c: Client, as: string, ids: string): Promise<Map<string, View>> => new Map(((await c.get(`/api/people?ids=${ids}&as=${as}`)).body.people as View[]).map((p) => [p.id, p]));

  it('someone hidden is asked for, looked from and counted as someone who was never there', async () => {
    const w = await world();
    const slug = (await w.lee.get('/api/people?ids=wren')).body.people[0].slug as string;
    const numbers = async (as: string) => (await w.lee.get(`/api/home?as=${as}`)).body.numbers;
    const before = await numbers('kit');
    expect((await w.lee.get('/api/meta')).body.roots.map((p: View) => p.id)).toContain('wren');
    ok(await w.admin.post('/api/admin/hide', { kind: 'person', id: 'wren', reason: 'x' }));
    ok(await w.admin.post('/api/admin/hide', { kind: 'media', id: 'm-gus', reason: 'x' }));
    // by id and by address, exactly as a word that names nobody
    expect((await w.lee.get(`/api/people?ids=wren,${slug},nobody`)).body).toMatchObject({ people: [], found: {}, missing: [...new Set(['wren', slug, 'nobody'])] });
    for (const path of ['/api/people/X', '/api/people/X/ancestors', '/api/home?as=X', '/api/people?ids=gus&as=X', '/api/people/gus?as=X', '/api/search?as=X', '/api/relationship?a=gus&b=X', '/api/relationship?a=gus&b=kit&as=X']) {
      const [hidden, none] = [await w.lee.get(path.replace('X', slug === 'wren' ? 'wren' : slug)), await w.lee.get(path.replace('X', 'nobody'))];
      expect([hidden.status, hidden.body], path).toEqual([404, none.body]);
      expect((await w.lee.get(path.replace('X', 'wren'))).body, path).toEqual(none.body);
    }
    expect((await w.lee.get('/api/meta')).body.roots.map((p: View) => p.id)).not.toContain('wren');
    expect(await numbers('kit')).toEqual({ ...before, living: before.living - 1, pictures: before.pictures - 1 });
  });

  it('what everyone is to somebody, and the numbers, follow the links that may be seen', async () => {
    const w = await world();
    const above = 'ned,ada,sam,eve,abe';
    const before = await from(w.lee, 'kit', above);
    expect(before.get('ned')).toMatchObject({ rel: 'Great-grandfather', gen: 3, ahn: 8, side: 'p' });
    const stored = async () => ((await w.lee.get('/api/index')).body.people as (View & { possible?: number })[]).filter((p) => above.split(',').includes(p.id));
    expect((await stored()).some((p) => p.gen)).toBe(true);
    ok(await w.admin.post('/api/admin/hide', { kind: 'field', id: 'gus', field: 'parents', reason: 'x' }));
    for (const p of (await from(w.lee, 'kit', above)).values()) expect([p.id, p.rel, p.gen, p.ahn, p.side]).toEqual([p.id, '', undefined, undefined, null]);
    // the words, generation and side the research wrote from the root children go with the link they rest on
    for (const p of await stored()) expect([p.id, p.rel ?? '', p.gen ?? null, p.side ?? null]).toEqual([p.id, '', null, null]);
    const home = (await w.lee.get('/api/home?as=gus')).body;
    expect(home.numbers).toMatchObject({ ancestors: 0, generations: 0, earliest: 0 });
    expect(home.line).toEqual([]);
    expect((await w.lee.get('/api/people/kit/ancestors')).body.people.map((p: View) => p.id).sort()).toEqual(['ana', 'gus', 'ivy', 'jan', 'mia', 'tom']);
    // the rest of the family is as it was
    expect((await from(w.lee, 'kit', 'gus')).get('gus')).toMatchObject({ rel: 'Grandfather', gen: 2, ahn: 4 });
    ok(await w.admin.post('/api/admin/unhide', { kind: 'field', id: 'gus', field: 'parents' }));
    expect(await from(w.lee, 'kit', above)).toEqual(before);
    // removed, they are gone too, and more research does not say them again
    ok(await w.admin.post('/api/admin/remove', { kind: 'field', id: 'gus', field: 'parents', reason: 'x' }));
    for (let n = 0; n < 2; n++) {
      for (const p of await stored()) expect([p.id, p.rel ?? '', p.gen ?? null, p.side ?? null]).toEqual([p.id, '', null, null]);
      await reimport(w.t, family(true));
    }
  });

  it('an address has no hidden year of birth in it, and the earlier one leads nowhere', async () => {
    const w = await world();
    expect((await w.lee.get('/api/people?ids=gus')).body.people[0].slug).toBe('gus-alder-1907');
    ok(await w.admin.post('/api/admin/hide', { kind: 'field', id: 'gus', field: 'born', reason: 'x' }));
    expect((await w.lee.get('/api/people?ids=gus,gus-alder-1907')).body).toMatchObject({ people: [{ id: 'gus', slug: 'gus-alder' }], missing: ['gus-alder-1907'] });
  });
});

describe('pictures, namesakes, places and journeys a page at a time', () => {
  const get = async (w: World, path: string) => (await w.lee.get(path)).body;
  const hide = async (w: World, target: Record<string, unknown>) => ok(await w.admin.post('/api/admin/hide', { ...target, reason: 'x' }));
  /** An answer without what changes with every version of the record. */
  const plain = ({ rev: _rev, ...rest }: Record<string, unknown>) => rest;

  it('a hidden picture is not listed, counted, found by its words, or known by its id', async () => {
    const w = await world();
    ok(await w.admin.post('/api/media/m-zan/tags', { personId: 'gus', label: 'Zanlabel', region: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }));
    const all = await get(w, '/api/pictures');
    expect(all.pictures.find((m: { id: string }) => m.id === 'm-zan').tags).toMatchObject([{ personId: 'gus', label: 'Zanlabel' }]);
    expect((await get(w, '/api/pictures?q=zanpicture')).total).toBe(1);
    expect((await get(w, '/api/stories'))[0].heroMedia.id).toBe('m-zan');
    await hide(w, { kind: 'media', id: 'm-zan' });
    expect(await get(w, '/api/pictures')).toMatchObject({ total: all.total - 1, inRecord: all.inRecord - 1 });
    for (const who of ['gus', 'otto', 'zed']) expect((await get(w, `/api/pictures?person=${who}`)).pictures.map((m: { id: string }) => m.id)).toEqual(who === 'gus' ? ['m-gus'] : []);
    // a search for what it said, or for the people in it, is a search for nonsense
    for (const more of ['', '&all=1', '&person=otto']) for (const q of ['zanpicture', 'zanlabel', 'm-zan', 'otto', 'zandra']) expect(plain(await get(w, `/api/pictures?q=${q}${more}`)), `${q}${more}`).toEqual(plain(await get(w, `/api/pictures?q=nonsense${more}`)));
    for (const path of ['?around=X', '?around=X&person=gus', '?around=X&all=1', '?around=X&offset=0', '?ids=X']) {
      const [hidden, none] = [await w.lee.get(`/api/pictures${path.replace('X', 'm-zan')}`), await w.lee.get(`/api/pictures${path.replace('X', 'm-none')}`)];
      expect([hidden.status, hidden.body], path).toEqual([none.status, none.body]);
    }
    // the story it headed has no cover, and does not say it had one
    const [story] = await get(w, '/api/stories');
    expect([story.heroMedia, story.hero]).toEqual([undefined, undefined]);
  });

  it('someone whose pictures are hidden is in none, is found in none and is nobody’s region', async () => {
    const w = await world();
    ok(await w.admin.post('/api/media/m-zan/tags', { personId: 'gus', label: 'Zanlabel', region: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }));
    await hide(w, { kind: 'field', id: 'gus', field: 'media' });
    expect(await get(w, '/api/pictures?person=gus')).toMatchObject({ total: 0, pictures: [], cast: [] });
    expect((await get(w, '/api/pictures?line=ancestors&as=tom')).total).toBe(0);
    expect((await get(w, '/api/pictures?q=zanpicture%20gus')).total).toBe(0);
    const [zan] = (await get(w, '/api/pictures?ids=m-zan')).pictures;
    expect([zan.people, zan.tags]).toEqual([['otto', 'zed'], []]);
    expect((await get(w, '/api/pictures?ids=m-zan')).cast.map((p: { id: string }) => p.id).sort()).toEqual(['otto', 'zed']);
    // asking for them first says nothing of where they are
    expect(plain(await get(w, '/api/pictures?first=gus'))).toEqual(plain(await get(w, '/api/pictures?first=nobody')));
    const photo = await world();
    await hide(photo, { kind: 'field', id: 'otto', field: 'photo' });
    for (const m of (await get(photo, '/api/pictures?person=otto&order=profile')).pictures) expect([m.avatar, m.avatarFor]).toEqual([undefined, undefined]);
  });

  it('someone hidden is nobody’s namesake, traveller, or name in a search, and is asked for as nobody', async () => {
    const w = await world();
    const name = encodeURIComponent('Zandra Zanperson');
    expect((await get(w, `/api/namesakes?name=${name}`)).whole).toEqual(['zed']);
    expect((await get(w, '/api/journeys?q=zandra')).total).toBe(1);
    expect((await get(w, '/api/stories/the-alders')).cast.map((p: { id: string }) => p.id)).toContain('zed');
    const before = await get(w, '/api/journeys?limit=50&family=1&as=nil');
    await hide(w, { kind: 'person', id: 'zed' });
    expect(plain(await get(w, `/api/namesakes?name=${name}`))).toEqual(plain(await get(w, '/api/namesakes?name=Nobody%20Nonsense')));
    for (const list of ['journeys', 'pictures']) for (const q of ['zandra', 'zanperson', 'zed']) expect(plain(await get(w, `/api/${list}?q=${q}`)), q).toEqual(plain(await get(w, `/api/${list}?q=nonsense`)));
    expect(plain(await get(w, '/api/pictures?first=zed'))).toEqual(plain(await get(w, '/api/pictures?first=nobody')));
    expect((await get(w, '/api/stories/the-alders')).cast.map((p: { id: string }) => p.id)).not.toContain('zed');
    expect((await get(w, '/api/journeys?limit=50')).cast.map((p: { id: string }) => p.id).sort()).toEqual(['gus', 'otto']);
    expect(await get(w, '/api/journeys?limit=50&family=1&as=nil')).toMatchObject({ all: before.all });
    for (const path of ['/api/pictures?person=X', '/api/pictures?as=X', '/api/namesakes?name=Gus%20Alder&as=X', '/api/journeys?limit=5&as=X', '/api/journeys?person=X', '/api/stories/the-alders?as=X']) {
      const [hidden, none] = [await w.lee.get(path.replace('X', 'zed')), await w.lee.get(path.replace('X', 'nobody'))];
      expect([hidden.status, hidden.body], path).toEqual([404, none.body]);
    }
  });

  it('a name that is hidden matches nobody, and a namesake carries nothing hidden', async () => {
    const w = await world();
    const others = ['Zanalias Alder', 'Zanfile Name'];
    const asked = (n: string) => get(w, `/api/namesakes?name=${encodeURIComponent(n)}`);
    for (const n of others) expect(await asked(n)).toMatchObject({ whole: ['gus'], also: { gus: n } });
    for (const n of others) expect((await w.admin.post('/api/people', { name: n })).body).toMatchObject({ error: 'namesake_exists', candidates: [{ personId: 'gus', also: n }] });
    await hide(w, { kind: 'field', id: 'gus', field: 'aka' });
    // hidden, they are the names of nobody: not matched, not said, and no reason to refuse someone new
    for (const n of others) expect(plain(await asked(n))).toEqual(plain(await asked('Nobody Nonsense')));
    for (const n of others) expect((await w.admin.post('/api/people', { name: n })).status, n).toBe(200);
    expect((await get(w, '/api/namesakes?name=Gus%20Alder')).cast.map((p: { id: string }) => p.id).sort()).toEqual(['ada', 'ned']);
    for (const field of ['parents', 'born', 'spouses']) await hide(w, { kind: 'field', id: 'gus', field });
    const { people, cast } = await get(w, '/api/namesakes?name=Gus%20Alder');
    expect(people[0]).toMatchObject({ id: 'gus', slug: 'gus-alder', parents: [], spouses: [] });
    expect([people[0].born, cast]).toEqual([undefined, []]);
  });

  it('a name at birth that is hidden, or was read from a parent who is, matches nobody', async () => {
    const w = await world();
    const asked = (n: string) => get(w, `/api/namesakes?name=${encodeURIComponent(n)}`);
    const add = (n: string) => w.admin.post('/api/people', { name: n });
    ok(await change(w.admin, 'gus', { op: 'fields', fields: { birthSurname: 'Zanborn' }, was: { birthSurname: null } }));
    expect(await asked('Gus Zanborn')).toMatchObject({ whole: ['gus'], also: { gus: 'Gus Zanborn' } });
    expect((await add('Gus Zanborn')).body).toMatchObject({ error: 'namesake_exists', candidates: [{ personId: 'gus', also: 'Gus Zanborn' }] });
    // it is one of the other names somebody goes by, and is hidden with them
    await hide(w, { kind: 'field', id: 'gus', field: 'aka' });
    expect(plain(await asked('Gus Zanborn'))).toEqual(plain(await asked('Nobody Nonsense')));
    expect((await add('Gus Zanborn')).status).toBe(200);
    // one read from a parent's surname goes with the link to that parent
    const made = ok(await w.admin.post('/api/people', { name: 'Mia Alder Zanwed', sex: 'F' })).body.person.id as string;
    ok(await change(w.admin, made, { op: 'connection-add', relation: 'parent', other: { personId: 'gus' }, kind: 'birth' }));
    expect(await asked('Mia Alder')).toMatchObject({ whole: [made], also: { [made]: 'Mia Alder' } });
    await hide(w, { kind: 'field', id: made, field: 'parents' });
    expect(plain(await asked('Mia Alder'))).toEqual(plain(await asked('Nobody Nonsense')));
  });

  it('a place known only from something hidden is not suggested, nor its country counted', async () => {
    const w = await world();
    const known = async () => await get(w, '/api/places/known?q=zan&limit=300') as { countries: [string, number][]; places: { name: string }[] };
    const names = async () => (await known()).places.map((p) => p.name);
    const before = await known();
    expect(before.places.map((p) => p.name).sort()).toEqual(['Zanbirth Town, England', 'Zancradle, Finland', 'Zanhome, England', 'Zanport, England']);
    expect(before.countries.map(([cc]) => cc)).toContain('FI');
    await hide(w, { kind: 'person', id: 'zed' });
    expect(await names()).not.toContain('Zancradle, Finland');
    expect((await known()).countries.map(([cc]) => cc)).not.toContain('FI');
    await hide(w, { kind: 'field', id: 'gus', field: 'born' });
    expect(await names()).not.toContain('Zanbirth Town, England');
    await hide(w, { kind: 'event', id: 'gus:r0' });
    expect(await names()).toEqual(['Zanport, England']);
    await hide(w, { kind: 'journey', id: 'zan-voyage' });
    expect(await names()).toEqual([]);
    const count = (list: [string, number][], cc: string) => list.find(([x]) => x === cc)?.[1] ?? 0;
    // gus's birth, and the name of its place
    expect(count(before.countries, 'GB') - count((await known()).countries, 'GB')).toBeGreaterThanOrEqual(2);
  });

  it('a place on the map known only from something hidden is not among the nearest', async () => {
    const w = await world();
    const near = async () => (ok(await w.lee.post('/api/places/near', { lat: 54.51, lon: -1.49, limit: 10 })).body as { places: { name: string }[] }).places.map((p) => p.name).sort();
    expect(await near()).toEqual(['Zanhome, England', 'Zanport, England']);
    // a birthplace is not where a picture was taken: only homes and journeys are looked at
    await hide(w, { kind: 'journey', id: 'zan-voyage' });
    expect(await near()).toEqual(['Zanhome, England']);
    for (const target of [{ kind: 'event', id: 'gus:r0' }, { kind: 'field', id: 'gus', field: 'lived' }, { kind: 'person', id: 'gus' }]) {
      const one = await world();
      await hide(one, { kind: 'journey', id: 'zan-voyage' });
      await hide(one, target);
      for (const c of [one.lee, one.admin]) expect((await c.post('/api/places/near', { lat: 54.5, lon: -1.5, limit: 10 })).body.places, target.kind).toEqual([]);
    }
  });

  it('a hidden place to see, person, picture or journey is in no page, search or count of places to visit', async () => {
    const w = await world();
    const before = await get(w, '/api/visit?order=page');
    expect(before).toMatchObject({ total: 2, all: 2, counts: { names: 1, unit: 1, context: 0 }, buried: 1 });
    expect(before.entries[0].media).toBe('m-zan');
    expect((await get(w, '/api/visit?q=regiment')).total).toBe(1);
    // (a place to see is hidden by the research's row; hiding the picture is what has the record read again)
    await w.t.db.execute("UPDATE fh.place_to_visit SET hidden_at = now() WHERE id = 'v2'");
    await hide(w, { kind: 'media', id: 'm-zan' });
    const after = await get(w, '/api/visit?order=page');
    expect(after).toMatchObject({ total: 1, all: 1, counts: { names: 1, unit: 0, context: 0 } });
    // Pennsylvania has only its burial ground now
    expect(after.sections.find((s: { key: string }) => s.key === 'US-PA')).toMatchObject({ places: 0, grounds: 1 });
    for (const q of ['regiment', 'gettysburg']) for (const more of ['', '&order=page']) expect(plain(await get(w, `/api/visit?q=${q}${more}`)), q).toEqual(plain(await get(w, `/api/visit?q=nonsense${more}`)));
    expect((await get(w, '/api/visit?ids=v2')).entries).toEqual([]);
    expect((await get(w, '/api/visit?order=page')).entries[0].media).toBeUndefined();
    await hide(w, { kind: 'person', id: 'abe' });
    expect(await get(w, '/api/visit?order=page')).toMatchObject({ buried: 0 });
    expect((await get(w, '/api/visit?graves=US-PA')).total).toBe(0);
    expect(plain(await get(w, '/api/visit?first=abe&limit=5'))).toEqual(plain(await get(w, '/api/visit?first=nobody&limit=5')));
    const [hidden, none] = [await w.lee.get('/api/visit?person=abe'), await w.lee.get('/api/visit?person=nobody')];
    expect([hidden.status, hidden.body]).toEqual([404, none.body]);
    // the journeys a story editor finds
    await hide(w, { kind: 'person', id: 'zed' });
    for (const q of ['zandra', 'zanperson']) expect(plain(await get(w, `/api/journeys?match=words&q=${q}`)), q).toEqual(plain(await get(w, '/api/journeys?match=words&q=nonsense')));
    expect(plain(await get(w, '/api/journeys?first=zed'))).toEqual(plain(await get(w, '/api/journeys?first=nobody')));
    await hide(w, { kind: 'journey', id: 'zan-voyage' });
    expect(plain(await get(w, '/api/journeys?match=words&q=zanvoyage'))).toEqual(plain(await get(w, '/api/journeys?match=words&q=nonsense')));
  });

  it('a hidden journey is in no list, count or decade; the family of a list follows the links that may be seen', async () => {
    const w = await world();
    ok(await w.admin.post('/api/admin/journeys', { journey: { title: 'Trip', kind: 'relocation', from: 'York', to: 'Leeds', depart: '1948', people: [{ id: 'ned' }] } }));
    const of = (as: string) => get(w, `/api/journeys?family=1&as=${as}`);
    expect(await of('gus')).toMatchObject({ total: 2, all: 2, inFamily: 2, everyone: false, decades: [[1930, 1], [1940, 1]] });
    await hide(w, { kind: 'field', id: 'gus', field: 'parents' });
    expect(await of('gus')).toMatchObject({ total: 1, all: 2, inFamily: 1, decades: [[1930, 1]] });
    await hide(w, { kind: 'journey', id: 'zan-voyage' });
    expect(await of('ned')).toMatchObject({ total: 1, all: 1, inFamily: 1, decades: [[1940, 1]] });
    expect(await get(w, '/api/journeys?limit=5')).toMatchObject({ total: 1, all: 1, decades: [[1940, 1]] });
    for (const q of ['zanvoyage', 'zanport', 'otto']) expect(plain(await get(w, `/api/journeys?q=${q}`)), q).toEqual(plain(await get(w, '/api/journeys?q=nonsense')));
  });
});
