/**
 * What counts as taking something out of the record: every value a page's editor and an assistant can send, each
 * written as nothing in every way there is, and each stored column a change can leave empty, directly or by
 * changing something else. The tables are typed by the changes themselves, so a new field or kind of change has to
 * be given a row here. The invented test family.
 */
import { describe, expect, it } from 'vitest';
import type { ProfileFields, ProfileOp } from '../src/core/profile-changes';
import type { BattleWords, PictureWords, ServiceWords } from '../src/core/profile-life';
import { isRemoval, takesAway, there } from '../src/core/removals';
import { Plan } from '../src/db/sync';
import { ITEM_KEYS, OPS } from '../src/mcp/update';
import type { TestApp } from './fixtures';
import { Client, fixtureRaw, fixtureService, goodSources, inviteFor, lendRights, makeApp, sentToWait, signInAdmin, signUpRelative, asAssistant } from './fixtures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const raw = () => {
  const r: any = { ...fixtureRaw(), service: fixtureService() };
  const gus = r.people.find((p: any) => p.id === 'gus');
  Object.assign(gus, { evidence: 'Named in the register.', wall: 'His school is not found.', changes: 'Read twice.', buried: { p: 'Hillside, York', u: 'https://example.org/grave' }, lived: 'Leeds → Marlow (1961 census)', timeline: [{ d: '1950', t: 'Born in Leeds', s: [5] }, { d: '1962', t: 'Moved to Marlow', s: [2] }] });
  r.people.find((p: any) => p.id === 'ada').name = 'Ada Alder';
  r.journeys = { sources: [], journeys: [{ id: 'crossing', title: 'The crossing', kind: 'emigration', from: 'Liverpool, England', to: 'Philadelphia, Pennsylvania', depart: '1 Mar 1885', arrive: '20 Mar 1885', means: 'ship', vessel: 'SS Marlow', route: 'By Queenstown', summary: 'A rough crossing.', grade: 'probable', people: [{ id: 'gus', role: 'head', age: '35', note: 'Line 12' }, { id: 'abe', age: '40', note: 'Line 13' }], stops: [{ place: 'Queenstown, Ireland', date: '3 Mar 1885', note: 'Two days in port' }, { place: 'Halifax, Canada', date: '15 Mar 1885' }], src: [1] }] };
  r.structured = {
    organizations: [], associations: [], alternate_facts: [], enslaved: [],
    names: [],
    occupations: [{ person_id: 'gus', title: 'Beekeeper', sector: 'Farming', organization: 'Marlow Apiary', place: 'Leeds, England', from: '1970', from_year: 1970, to: '1990', to_year: 1990, note: 'Forty hives', grade: 'confirmed', src: [2] }],
    milestones: [{ person_id: 'gus', kind: 'office', title: 'Parish clerk', date: '1980', year: 1980, end: '1985', end_year: 1985, place: 'York, England', organization: 'Marlow Parish', outcome: 'Re-elected', detail: { office: 'Clerk', votes: 41 }, note: 'Served twice.', grade: 'confirmed', src: [1] }],
    service: [{ service_id: 's1', person_id: 'sam', person_name: 'Sam Alder', conflict: 'Civil War', side: 'Union', unit: 'Co. A', rank: 'Private', from: '1862', to: '1865', grade: 'confirmed', order: 1, src: [1], battles: [{ battle: 'Battle of Shiloh', battle_name: 'Battle of Shiloh', presence: 'present', outcome: 'wounded', note: 'Shot in the arm.', grade: 'probable' }] }],
  };
  return r;
};

interface World {
  t: TestApp;
  admin: Client;
  bea: Client;
  helper: string;
  battleId: string;
  ids: { work: string; office: string };
}
async function world(): Promise<World> {
  const t = makeApp({ raw: raw(), extras: true });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const helper = (await admin.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
  await lendRights(admin);
  const sql = (s: string) => t.db.execute(s);
  await sql("INSERT INTO fh.organization (id, name, kind, created_at, updated_at) VALUES ('org-1', 'First Regiment', 'military-unit', now(), now())");
  await sql("UPDATE fh.service_record SET organization_id = 'org-1', ended_as = 'mustered-out', ended_text = 'At Marlow', fate = 'Survived', grade = 'probable' WHERE id = 's1'");
  await sql("UPDATE fh.battle SET place_text = 'Tennessee', from_date_text = '6 Apr 1862', from_year = 1862, kind = 'siege'");
  await sql("UPDATE fh.partnership SET start_date = '3 June 1972', start_year = 1972, start_place = 'York', end_date = '1999', end_year = 1999, end_reason = 'divorce', end_place = 'Leeds' WHERE id = 'gus~ivy'");
  await sql("UPDATE fh.media SET taken_date = '1981', year = '1981', taken_year = 1981, place_text = 'Marlow' WHERE id = 'm-gus'");
  await sql("UPDATE fh.person SET about = 'My own words', birth_surname = 'Linden', grade = 'probable' WHERE id = 'gus'");
  await sql("INSERT INTO fh.event (id, person_id, kind, date_text, year, end_year, place_text, text, origin, position, review, created_at, updated_at) VALUES ('site-ev', 'gus', 'work', '1970', 1970, 1990, 'Marlow', 'Kept bees for the abbey', 'site', 9000, 'approved', now(), now()), ('site-home', 'gus', 'residence', '3 May 1971', 1971, 1979, 'Harwell', 'A stone house', 'site', 9001, 'approved', now(), now())");
  t.app.deps.tree.invalidate();
  const w = { t, admin, bea, helper, battleId: String((await t.db.query<any>('SELECT id FROM fh.battle'))[0].id), ids: { work: String((await t.db.query<any>('SELECT id FROM fh.occupation'))[0].id), office: String((await t.db.query<any>("SELECT id FROM fh.event WHERE title = 'Parish clerk'"))[0].id) } };
  const named = await update(w, 'gus', { op: 'fields', fields: { given: 'Gus', middle: 'James', surname: 'Alder', suffix: 'Jr', nickname: 'Buzz', birthMiddle: 'John' } });
  expect(named, 'the name in parts').toBe('applied');
  return w;
}

/** What becomes of one change sent by the administrator's assistant: `dry` only asks. */
async function update(w: Pick<World, 't' | 'helper'>, personId: string, change: Record<string, unknown>, dry = false): Promise<string> {
  const headers = { accept: 'application/json', authorization: `Bearer ${w.helper}`, 'mcp-protocol-version': '2025-11-25' };
  const r = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_person', arguments: asAssistant('update_person', { personId, summary: 'What the register says', sources: goodSources, changes: [change], ...(dry ? { dry_run: true } : {}) }) } }, { csrf: false, origin: null, cookies: false, headers });
  const { isError, content, structuredContent } = r.body.result;
  if (isError) return `refused: ${content[0].text}`;
  const said = structuredContent.changes.map((c: any) => c.outcome as string);
  return said.every((o: string) => o === 'applied at once') ? 'applied' : said.every((o: string) => o.includes('takes something out of the record')) ? 'waits' : said.join('; ');
}

const WORDS = [null, '', '   ', 'unknown', 'Unknown', ' UNKNOWN. ', 'not known', 'Not recorded', 'none-recorded', 'None recorded', 'No date', '?', '—', 'unknown (perhaps in the north)'];

describe('the one notion of nothing', () => {
  it.each([...WORDS, undefined, {}, [], { d: '', p: 'unknown' }, [{ d: null }], 'date unknown', 'place not known', 'undated', 'n/a'].map((v) => [JSON.stringify(v), v]))('%s says nothing', (_name, v) => {
    expect(there(v)).toBe(false);
  });
  it.each(['Unknown Farm, Tarrow County', 'about 1850', 'Nonesuch', 'No Man’s Land', 'Place of the Linden', 'Not Alder', 0, 41, [null, 'x'], { d: null, p: 'Leeds' }].map((v) => [JSON.stringify(v), v]))('%s says something', (_name, v) => {
    expect(there(v)).toBe(true);
  });
});

/** One value a change can carry: how it is sent, every form of nothing it is tried in, what else lowers it, and a real edit. */
interface Value {
  send: (v: unknown) => Record<string, unknown>;
  person?: string;
  nothing?: readonly unknown[];
  real: unknown;
  /** Never empty: every form of nothing is refused, or (its words) waits. */
  kept?: true;
}
const field = (k: string, real: unknown, more: Partial<Value> = {}): Value => ({ send: (v) => ({ op: 'fields', fields: { [k]: v } }), real, ...more });
const part = (k: string, p: string, real: unknown, more: Partial<Value> = {}): Value => ({ send: (v) => ({ op: 'fields', fields: { [k]: { [p]: v } } }), real, ...more });
const NO_URL = [null, ''];

const FIELDS: Record<Exclude<keyof ProfileFields, 'summary' | 'living'>, Value[]> = {
  // (a name alone is read anew for its parts: what it does not say, a nickname given beside it, would go)
  name: [field('name', null, { kept: true }), { send: (v) => ({ op: 'fields', fields: { name: v, nickname: 'Buzz' } }), real: 'August James Alder Jr', kept: true }],
  given: [field('given', 'August')], middle: [field('middle', 'Jacob')], surname: [field('surname', 'Aldern')], suffix: [field('suffix', 'Sr')], nickname: [field('nickname', 'Bee')],
  birthSurname: [field('birthSurname', 'Lindon')], birthMiddle: [field('birthMiddle', 'Jon')],
  sex: [field('sex', 'F', { nothing: ['U'] })],
  about: [{ send: (v) => ({ op: 'fields', fields: { about: v }, note: 'Asked for by the family' }), nothing: [null, ''], real: null, kept: true }],
  born: [part('born', 'd', '4 May 1950'), part('born', 'p', 'York, England')],
  died: [part('died', 'd', '3 June 2015'), part('died', 'p', 'Leeds, England')],
  buried: [part('buried', 'p', 'Riverside, York'), part('buried', 'u', 'https://example.org/grave/2', { nothing: NO_URL })],
  narrative: [field('narrative', '# A beekeeper of Leeds.\n\nGus kept bees and sold the honey.[^1]')],
  evidence: [field('evidence', 'Named in two registers.')], wall: [field('wall', 'His school was burnt.')], changes: [field('changes', 'Read three times.')],
  status: [field('status', 'confirmed', { nothing: ['lead', 'unknown', 'rejected'] })],
  group: [field('group', 'fenn', { nothing: NO_URL })],
};
const life = (id: string, k: string, real: unknown, more: Partial<Value> = {}): Value => ({ send: (v) => ({ op: 'life-edit', id, item: { [k]: v } }), real, ...more });
const NO_YEAR = [null];
const LIFE: (w: World) => Record<string, Value> = (w) => ({
  'home.place': life('site-home', 'place', 'Tarrow', { kept: true }), 'home.fromYear': life('site-home', 'fromYear', 1972, { nothing: NO_YEAR }), 'home.toYear': life('site-home', 'toYear', 1980, { nothing: NO_YEAR }), 'home.date': life('site-home', 'date', '4 May 1971'), 'home.text': life('site-home', 'text', 'A brick house'),
  'event.kind': life(w.ids.office, 'kind', 'legal', { nothing: [] }), 'event.title': life(w.ids.office, 'title', 'Parish warden', { kept: true }), 'event.date': life(w.ids.office, 'date', '1981'), 'event.end': life(w.ids.office, 'end', '1986'), 'event.place': life(w.ids.office, 'place', 'Harwell'), 'event.text': life(w.ids.office, 'text', 'Served three times.'), 'event.organization': life(w.ids.office, 'organization', 'Harwell Parish'), 'event.outcome': life(w.ids.office, 'outcome', 'Retired'), 'event.detail': life(w.ids.office, 'detail', { office: 'Clerk', votes: 42 }, { nothing: [null, {}, { office: 'Clerk' }] }),
  'work.title': life(w.ids.work, 'title', 'Bee farmer', { kept: true }), 'work.date': life(w.ids.work, 'date', '1971'), 'work.end': life(w.ids.work, 'end', '1991'), 'work.place': life(w.ids.work, 'place', 'Harwell'), 'work.text': life(w.ids.work, 'text', 'Fifty hives'), 'work.organization': life(w.ids.work, 'organization', 'Harwell Apiary'), 'work.sector': life(w.ids.work, 'sector', 'Trade'),
  // a line of the research's own timeline, and one from My story
  'timeline.title': life('gus:t1', 'title', 'Moved to Marlow with Ivy', { kept: true }), 'timeline.date': life('gus:t1', 'date', '1963'),
  'story.date': life('site-ev', 'date', '1971'), 'story.place': life('site-ev', 'place', 'Harwell'),
});
const link = (side: string, k: string, real: unknown, nothing?: readonly unknown[]): Value => ({ send: (v) => ({ op: 'connection-edit', relation: 'partner', otherId: 'ivy', [side]: { [k]: v } }), real, ...(nothing ? { nothing } : {}) });
const LINK: Record<string, Value> = { 'start.d': link('start', 'd', '4 June 1972'), 'start.p': link('start', 'p', 'Leeds'), 'end.d': link('end', 'd', '2000'), 'end.p': link('end', 'p', 'York'), 'end.reason': link('end', 'reason', 'separation', NO_URL), kind: { send: (v) => ({ op: 'connection-edit', relation: 'partner', otherId: 'ivy', kind: v }), real: 'partnership', nothing: [] }, 'the whole of one side': { send: (v) => ({ op: 'connection-edit', relation: 'partner', otherId: 'ivy', end: v }), real: { d: '2000', reason: 'separation', p: 'York' }, nothing: [null, { d: null, reason: null, p: null }] } };
const journey = (k: string, real: unknown, more: Partial<Value> = {}): Value => ({ send: (v) => ({ op: 'journey-edit', id: 'crossing', journey: { [k]: v } }), real, ...more });
const PEOPLE = [{ id: 'gus', role: 'head', age: '35', note: 'Line 12' }, { id: 'abe', age: '40', note: 'Line 13' }];
const STOPS = [{ place: 'Queenstown, Ireland', date: '3 Mar 1885', note: 'Two days in port' }, { place: 'Halifax, Canada', date: '15 Mar 1885' }];
const JOURNEY: Record<string, Value> = {
  title: journey('title', 'The Alders cross', { kept: true }), kind: journey('kind', 'migration', { nothing: [] }), from: journey('from', 'Bristol, England'), to: journey('to', 'Boston, Massachusetts'), depart: journey('depart', '2 Mar 1885'), arrive: journey('arrive', '21 Mar 1885'), means: journey('means', 'rail', { nothing: ['unknown'] }), vessel: journey('vessel', 'SS Tarrow'), route: journey('route', 'By Cork'), summary: journey('summary', 'A calm crossing.'),
  grade: journey('grade', 'confirmed', { nothing: ['lead', 'unknown', 'rejected'] }),
  'a stop': journey('stops', [...STOPS, { place: 'New York' }], { nothing: [[], null, [STOPS[0]], [STOPS[1]], [STOPS[1], { place: 'New York' }], [{ ...STOPS[0], date: 'unknown' }, STOPS[1]], [{ ...STOPS[0], note: '' }, STOPS[1]], [{ ...STOPS[0], place: 'unknown' }, STOPS[1]]] }),
  'a traveller': journey('people', [...PEOPLE, { id: 'ned' }], { nothing: [[PEOPLE[0]], [PEOPLE[0], { id: 'ned' }], [PEOPLE[0], { ...PEOPLE[1], note: '' }], [PEOPLE[0], { ...PEOPLE[1], age: 'unknown' }]] }),
  'a stop, corrected': journey('stops', [{ ...STOPS[0], place: 'Cork, Ireland' }, STOPS[1]], { nothing: [] }),
  'stops in another order': journey('stops', [STOPS[1], STOPS[0]], { nothing: [] }),
};
const picture = (k: keyof PictureWords, real: string): Value => ({ send: (v) => ({ op: 'picture-edit', mediaId: 'm-gus', picture: { [k]: v } }), real });
const PICTURE: Record<keyof PictureWords, Value> = { caption: picture('caption', 'Gus and his hives'), date: picture('date', '1982'), place: picture('place', 'Harwell') };
const service = (k: keyof ServiceWords, real: unknown, more: Partial<Value> = {}): Value => ({ person: 'sam', send: (v) => ({ op: 'service-edit', id: 's1', service: { [k]: v } }), real, ...more });
const SERVICE: Record<keyof ServiceWords, Value> = {
  // another war leaves no side, and another unit no regiment: the real edits of those send them too
  conflict: { ...service('conflict', null, { kept: true }), nothing: [null, '', 'world-war-2'], real: null }, side: service('side', 'civil-war:confederate', { nothing: NO_URL }), unit: { ...service('unit', 'Co. B'), send: (v) => ({ op: 'service-edit', id: 's1', service: { unit: v, organization: 'First Regiment' } }) }, organization: service('organization', 'Second Regiment'),
  rank: service('rank', 'Corporal'), from: service('from', '1861'), to: service('to', '1864'), endedAs: service('endedAs', 'discharged', { nothing: [null, 'unknown'] }), ended: service('ended', 'At Tarrow'), fate: service('fate', 'Came home'), grade: service('grade', 'confirmed', { nothing: ['lead'] }),
};
const battle = (w: World, k: keyof BattleWords, real: unknown, more: Partial<Value> = {}): Value => ({ person: 'sam', send: (v) => ({ op: 'battle-edit', id: 's1', battleId: w.battleId, battle: { [k]: v } }), real, ...more });
const BATTLE = (w: World): Record<keyof BattleWords, Value> => ({
  presence: battle(w, 'presence', 'probably-present', { nothing: [null, 'unknown'] }), outcome: battle(w, 'outcome', 'captured', { nothing: [null, 'none-recorded'] }), note: battle(w, 'note', 'Shot in the leg.'), grade: battle(w, 'grade', 'confirmed', { nothing: ['lead', 'unknown', 'rejected'] }),
  name: battle(w, 'name', 'Shiloh', { kept: true }), kind: battle(w, 'kind', 'battle', { nothing: [] }), date: battle(w, 'date', '7 Apr 1862'), place: battle(w, 'place', 'Kentucky'),
});

/** Every kind of change: the values it can carry, or why it has none that may be emptied. */
const KINDS: Record<ProfileOp['op'], ((w: World) => Record<string, Value>) | 'removal' | 'adds' | 'picture' | 'text'> = {
  fields: () => Object.fromEntries(Object.entries(FIELDS).flatMap(([k, vs]) => vs.map((v, i) => [vs.length > 1 ? `${k} (${i})` : k, v]))),
  'life-edit': LIFE, 'connection-edit': () => LINK, 'journey-edit': () => JOURNEY, 'picture-edit': () => PICTURE, 'service-edit': () => SERVICE, 'battle-edit': BATTLE,
  'name-remove': 'removal', 'life-remove': 'removal', 'paragraph-remove': 'removal', 'connection-remove': 'removal', 'journey-leave': 'removal', 'journey-remove': 'removal', 'picture-untag': 'removal', 'picture-remove': 'removal', 'service-remove': 'removal', 'battle-remove': 'removal',
  'name-add': 'adds', 'life-add': 'adds', 'connection-add': 'adds', 'person-add': 'adds', portrait: 'adds', 'picture-add': 'picture', 'paragraph-add': 'text', 'paragraph-edit': 'text',
};

describe('every value an administrator\'s assistant can send', () => {
  it('has a row: each kind of change, each field it takes', () => {
    const named = (keys: readonly string[]) => new Set(keys.map((k) => k.split(/[ .(]/)[0]));
    for (const op of Object.keys(OPS)) expect(KINDS, op).toHaveProperty([op]);
    const w = { battleId: 'b', ids: { work: 'w', office: 'o' } } as World;
    for (const [type, keys] of Object.entries(ITEM_KEYS)) for (const k of keys) if (k !== 'type') expect(Object.keys(LIFE(w)), `${type}.${k}`).toContain(`${type}.${k}`);
    for (const k of ['kind', 'start', 'end']) expect(named(Object.keys(LINK))).toContain(k);
    for (const [op, kind] of Object.entries(KINDS)) if (kind === 'removal') expect(isRemoval({ op, id: 'x', reason: 'x' } as any), op).toBe(true);
  });

  // (one family for each kind of change: nothing is written while it is only asked)
  it.each(Object.entries(KINDS).flatMap(([op, values]) => (typeof values === 'function' ? [[op, values] as const] : [])))('%s: nothing in the place of a value waits for a person, a real edit applies at once', async (_op, values) => {
    const w = await world();
    const wrong: string[] = [];
    for (const [k, v] of Object.entries(values(w))) {
      const person = v.person ?? 'gus';
      const said: string[] = [];
      for (const none of v.nothing ?? WORDS) {
        const out = await update(w, person, v.send(none), true);
        // (a value the editor does not take is refused, which is as good)
        if (!/^(waits|refused)/.test(out)) wrong.push(`${k} as ${JSON.stringify(none)}: ${out}`);
        said.push(out);
      }
      if (!v.kept && said.length && !said.includes('waits')) wrong.push(`${k}: nothing was tried. ${said[0]}`);
      const real = v.real === null ? 'applied' : await update(w, person, v.send(v.real), true);
      if (real !== 'applied') wrong.push(`${k} as ${JSON.stringify(v.real)}: ${real}`);
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it('what another assistant of theirs sent to wait is not kept through it either', async () => {
    const w = await world();
    const plain = (await w.admin.post('/api/me/tokens', { label: 'Without the right' })).body.token as string;
    const call = async (name: string, args: Record<string, unknown>) => (await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, args) } }, { csrf: false, origin: null, cookies: false, headers: { accept: 'application/json', authorization: `Bearer ${w.helper}`, 'mcp-protocol-version': '2025-11-25' } })).body.result;
    for (const [person, op] of [
      ['gus', { op: 'fields', fields: { born: { d: 'unknown' } }, was: { born: { d: '3 May 1950' } } }],
      ['gus', { op: 'life-edit', id: 'site-ev', item: { type: 'event', kind: 'work', title: 'Kept bees for the abbey', date: '1970', place: 'Marlow', toYear: null } }],
      ['sam', { op: 'service-edit', id: 's1', service: { unit: 'Co. B' }, was: {} }],
    ] as const) {
      const id = await sentToWait(w.t, plain, person, op);
      expect((await call('decide_review', { decisions: [{ id, decision: 'keep' }] })).structuredContent.results, JSON.stringify(op)).toMatchObject([{ outcome: 'needs a person' }]);
      expect((await w.t.db.query<any>('SELECT status FROM fh.suggestion WHERE id = $1', [id]))[0].status).toBe('pending');
    }
  });
});

/** What each change leaves empty (or lowers, or drops) without naming it: found only by comparing what would be written. `also`: a like change that keeps it. */
const BESIDES: Record<string, { person?: string; before?: string; change: (w: World) => Record<string, unknown>; also: (w: World) => Record<string, unknown> }> = {
  'another unit drops the regiment': { person: 'sam', change: () => ({ op: 'service-edit', id: 's1', service: { unit: 'Co. B' } }), also: () => ({ op: 'service-edit', id: 's1', service: { unit: 'First Regiment' } }) },
  'another war drops the side': { person: 'sam', change: () => ({ op: 'service-edit', id: 's1', service: { conflict: 'world-war-2' } }), also: () => ({ op: 'service-edit', id: 's1', service: { rank: 'Corporal' } }) },
  'a year of service that cannot be read any more': { person: 'sam', change: () => ({ op: 'service-edit', id: 's1', service: { from: 'in the spring' } }), also: () => ({ op: 'service-edit', id: 's1', service: { from: 'spring 1862' } }) },
  'a battle dated by a season': { person: 'sam', change: (w) => ({ op: 'battle-edit', id: 's1', battleId: w.battleId, battle: { date: 'in the spring' } }), also: (w) => ({ op: 'battle-edit', id: 's1', battleId: w.battleId, battle: { date: 'April 1862' } }) },
  'a birth without a year': { change: () => ({ op: 'fields', fields: { born: { d: 'before the war' } } }), also: () => ({ op: 'fields', fields: { born: { d: 'before 1951' } } }) },
  'a death without a year': { change: () => ({ op: 'fields', fields: { died: { d: 'after the war' } } }), also: () => ({ op: 'fields', fields: { died: { d: 'after 2014' } } }) },
  'a new name without the nickname given beside it': { change: () => ({ op: 'fields', fields: { name: 'August James Alder Jr' } }), also: () => ({ op: 'fields', fields: { given: 'August' } }) },
  'a first name typed anew without the middle names': { change: () => ({ op: 'fields', fields: { name: 'August Alder Jr', nickname: 'Buzz' } }), also: () => ({ op: 'fields', fields: { name: 'August James Alder Jr', nickname: 'Buzz' } }) },
  'an event dated without a year': { change: (w) => ({ op: 'life-edit', id: w.ids.office, item: { date: 'after the war' } }), also: (w) => ({ op: 'life-edit', id: w.ids.office, item: { date: 'after 1979' } }) },
  'work that ended nobody knows when': { change: (w) => ({ op: 'life-edit', id: w.ids.work, item: { end: 'when he was old' } }), also: (w) => ({ op: 'life-edit', id: w.ids.work, item: { end: 'about 1990' } }) },
  'a home whose first year goes when only the last is sent': { before: "UPDATE fh.event SET date_text = NULL WHERE id = 'site-home'", change: () => ({ op: 'life-edit', id: 'site-home', item: { fromYear: null, toYear: 1980 } }), also: () => ({ op: 'life-edit', id: 'site-home', item: { toYear: 1980 } }) },
  'a line of the timeline in other words loses the year given it here': { before: "UPDATE fh.event SET end_year = 1964 WHERE id = 'gus:t1'", change: () => ({ op: 'life-edit', id: 'gus:t1', item: { title: 'Went to Marlow' } }), also: () => ({ op: 'life-edit', id: 'gus:t0', item: { title: 'Born at Leeds' } }) },
  'an end year with no words, on a milestone changed otherwise': { before: "UPDATE fh.event SET end_date_text = NULL WHERE title = 'Parish clerk'", change: (w) => ({ op: 'life-edit', id: w.ids.office, item: { place: 'Harwell' } }), also: (w) => ({ op: 'life-edit', id: w.ids.office, item: { place: 'Harwell', end: '1985' } }) },
  'a marriage kept only in words': { before: "UPDATE fh.partnership SET start_place = NULL, text_a = '3 June 1972, York', text_b = '3 June 1972, York' WHERE id = 'gus~ivy'", change: () => ({ op: 'connection-edit', relation: 'partner', otherId: 'ivy', start: { p: null } }), also: () => ({ op: 'connection-edit', relation: 'partner', otherId: 'ivy', start: { d: '4 June 1972' } }) },
  'a marriage dated without a year': { change: () => ({ op: 'connection-edit', relation: 'partner', otherId: 'ivy', start: { d: 'after the war' } }), also: () => ({ op: 'connection-edit', relation: 'partner', otherId: 'ivy', start: { d: 'June 1972' } }) },
  'a journey dated without a year': { change: () => ({ op: 'journey-edit', id: 'crossing', journey: { depart: 'in the spring' } }), also: () => ({ op: 'journey-edit', id: 'crossing', journey: { depart: 'spring 1885' } }) },
  'a traveller\'s role': { change: () => ({ op: 'journey-edit', id: 'crossing', journey: { people: [{ id: 'gus' }] } }), also: () => ({ op: 'journey-edit', id: 'crossing', journey: { people: [{ id: 'gus' }, { id: 'abe', age: '41' }] } }) },
  'a picture dated without a year': { change: () => ({ op: 'picture-edit', mediaId: 'm-gus', picture: { date: 'one summer' } }), also: () => ({ op: 'picture-edit', mediaId: 'm-gus', picture: { date: 'summer 1981' } }) },
  'a home of the research\'s that loses its year': { change: () => ({ op: 'life-edit', id: 'gus:r1', item: { fromYear: null } }), also: () => ({ op: 'life-edit', id: 'gus:r1', item: { place: 'Marlow, Tarrow County' } }) },
  'a home of the research\'s beside another': { change: () => ({ op: 'life-edit', id: 'gus:r1', item: { place: 'Marlow', fromYear: null, toYear: 1970 } }), also: () => ({ op: 'life-edit', id: 'gus:r0', item: { place: 'Leeds, England' } }) },
};

describe('what a change takes away besides what it names', () => {
  it.each(Object.entries(BESIDES))('%s', async (_name, b) => {
    const w = await world();
    if (b.before) await w.t.db.execute(b.before);
    w.t.app.deps.tree.invalidate();
    const person = b.person ?? 'gus';
    expect(await update(w, person, b.also(w), true), 'the change that keeps it').toBe('applied');
    // (sent, not only asked: the record is as it was)
    const rows = async () => JSON.stringify([await w.t.db.query('SELECT * FROM fh.person ORDER BY id'), await w.t.db.query('SELECT * FROM fh.event ORDER BY id'), await w.t.db.query('SELECT * FROM fh.service_record ORDER BY id'), await w.t.db.query('SELECT * FROM fh.battle'), await w.t.db.query('SELECT * FROM fh.partnership ORDER BY id'), await w.t.db.query('SELECT * FROM fh.media ORDER BY id'), await w.t.db.query('SELECT * FROM fh.journey_person ORDER BY person_id')]);
    const before = await rows();
    expect(await update(w, person, b.change(w))).toBe('waits');
    expect(await rows()).toBe(before);
  });
});

/** Columns whose loss is not one, each with why. Every other column of these tables is tried. */
const BOOKKEEPING = 'id origin import_hash site_fields review contributed_by contribution_id suggestion_id tagged_by about_by created_at updated_at updated_by hidden_by position step_position person_position position_a position_b seq years_text lived';
const TABLES: Record<string, { key: string[]; read?: string }> = {
  // `read`: columns read from others that are still there (the place of a marriage from its words, a part of a name from the name)
  person: { key: ['id'], read: 'birth_place_id death_place_id burial_place_id birth_qualifier birth_year_to death_qualifier death_year_to summary biography given_names middle_names surname name_suffix nickname birth_middle_names' },
  event: { key: ['id'], read: 'place_id date_qualifier year_to' }, occupation: { key: ['id'], read: 'place_id from_qualifier from_year_to to_qualifier to_year_to' },
  service_record: { key: ['id'], read: 'from_qualifier to_qualifier' }, service_battle: { key: ['service_record_id', 'battle_id'] }, battle: { key: ['id'], read: 'place_id from_qualifier' },
  partnership: { key: ['id'], read: 'start_place start_qualifier start_year_to end_qualifier' }, parent_link: { key: ['child_id', 'parent_id'] }, person_name: { key: ['id'] },
  journey: { key: ['id'], read: 'from_place_id to_place_id depart_qualifier depart_year_to arrive_qualifier arrive_year_to' }, journey_person: { key: ['journey_id', 'person_id'] }, journey_stop: { key: ['journey_id', 'seq'], read: 'place_id' },
  media: { key: ['id'], read: 'place_id' }, media_person: { key: ['media_id', 'person_id'] },
};

describe('every column of every kind of record', () => {
  it('that a plan would leave empty is a removal, and so is every row it would delete', async () => {
    const { t } = await world();
    const wrong: string[] = [];
    let tried = 0;
    // no foreign key matters here: the rows are only looked at
    for (const c of await t.db.query<any>("SELECT conrelid::regclass::text AS t, conname AS n FROM pg_constraint WHERE contype IN ('f', 'c') AND connamespace = 'fh'::regnamespace")) await t.db.execute(`ALTER TABLE ${c.t} DROP CONSTRAINT ${c.n}`);
    await t.db.execute("INSERT INTO fh.person_name (id, person_id, kind, full_text, position, origin, created_at, updated_at) VALUES ('nm', 'gus', 'alias', 'Gussie', 0, 'site', now(), now())");
    for (const [name, { key, read = '' }] of Object.entries(TABLES)) {
      const table = `fh.${name}`;
      const columns = await t.db.query<any>("SELECT column_name AS c, data_type AS type FROM information_schema.columns WHERE table_schema = 'fh' AND table_name = $1", [name]);
      const said = columns.filter((x) => !key.includes(x.c) && x.type !== 'boolean' && x.c !== 'hidden_at');
      const [row] = await t.db.query<any>(`SELECT ${key.join(', ')} FROM ${table} LIMIT 1`);
      const at = Object.fromEntries(key.map((k) => [k, row[k]]));
      const where = key.map((k, i) => `${k} = $${i + 1}`).join(' AND ');
      for (const x of said) await t.db.execute(`UPDATE ${table} SET ${x.c} = ${x.c === 'grade' ? "'confirmed'" : x.type === 'jsonb' ? `'["x"]'` : /^(integer|double)/.test(x.type) ? '7' : x.type.startsWith('timestamp') ? 'now()' : "'something'"} WHERE ${where}`, Object.values(at));
      const taken = async (set: Record<string, unknown> | null) => {
        const plan = new Plan();
        if (set) plan.set(table, at, set);
        else plan.delete({ table, key, columns: key }, at);
        return takesAway(t.db, plan);
      };
      for (const x of said) {
        tried++;
        const known = [...BOOKKEEPING.split(' '), ...read.split(' ')].includes(x.c);
        if ((await taken({ [x.c]: null })).length > 0 === known) wrong.push(`${name}.${x.c} ${known ? 'counts' : 'is not seen'}`);
        if ((await taken({ [x.c]: x.type === 'jsonb' ? ['y'] : /^(integer|double)/.test(x.type) ? 8 : x.c === 'grade' ? 'confirmed' : 'something else' })).length && !x.type.startsWith('timestamp')) wrong.push(`${name}.${x.c} replaced counts`);
      }
      if (!(await taken(null)).length) wrong.push(`${name}: a deleted row is not seen`);
      if (columns.some((x) => x.c === 'hidden_at') && !(await taken({ hidden_at: '2026-01-01T00:00:00Z' })).length) wrong.push(`${name}: hiding is not seen`);
    }
    expect(wrong).toEqual([]);
    expect(tried).toBeGreaterThan(150);
  });

  it('a source that an entry no longer cites, or its note, is a removal; one of a field goes with the value', async () => {
    const { t } = await world();
    await t.db.execute("INSERT INTO fh.citation (id, source_id, event_id, note, position, created_at, updated_at) VALUES ('c1', 's1', 'site-ev', 'Page 4', 0, now(), now())");
    await t.db.execute("INSERT INTO fh.citation (id, source_id, person_id, field, position, created_at, updated_at) VALUES ('c2', 's1', 'gus', 'born', 0, now(), now())");
    const spec = { table: 'fh.citation', key: ['id'], columns: ['id', 'source_id', 'event_id', 'note', 'position'] };
    const taken = (plan: (p: Plan) => void) => { const p = new Plan(); plan(p); return takesAway(t.db, p); };
    const row = { id: 'c1', source_id: 's1', event_id: 'site-ev', note: 'Page 4', position: 0 };
    expect(await taken((p) => p.delete(spec, { id: 'c1' }))).toEqual(['fh.citation']);
    expect(await taken((p) => p.update(spec, { ...row, note: null }))).toEqual(['fh.citation.note']);
    expect(await taken((p) => p.update(spec, { ...row, source_id: 's2' }))).toEqual(['fh.citation']);
    expect(await taken((p) => p.delete(spec, { id: 'c2' }))).toEqual([]);
    // the same source, cited from the line it has become
    expect(await taken((p) => { p.delete(spec, { id: 'c1' }); p.insert(spec, { ...row, id: 'c9', event_id: 'gus:t0' }); })).toEqual([]);
  });

  it('a statement that does not say what it does counts, and one that says it takes nothing does not', async () => {
    const { t } = await world();
    const plan = new Plan();
    plan.statement('UPDATE fh.place SET country = $1', ['GB'], 1, { keeps: true });
    expect(await takesAway(t.db, plan)).toEqual([]);
    plan.statement('DELETE FROM fh.citation WHERE event_id = $1', ['x'], 1);
    expect(await takesAway(t.db, plan)).toEqual(['statement']);
  });
});

describe('the sources of a value', () => {
  const cited = async (t: TestApp, f: string) => (await t.db.query<any>('SELECT source_id FROM fh.citation WHERE person_id = $1 AND field = $2 ORDER BY position', ['gus', f])).length;
  it('stay where something they are cited for stays, and go with a value that is replaced', async () => {
    const w = await world();
    const born = (fields: Record<string, unknown>, n: number) => w.admin.post('/api/people/gus/profile/changes', { op: { op: 'fields', fields, was: { born: { d: '3 May 1950', p: 'Leeds, England' }, nickname: 'Buzz' } }, sources: [{ kind: 'existing', n }] });
    expect((await born({ born: { d: '4 May 1950', p: 'York, England' } }, 1)).body.applied).toBe(true);
    expect(await cited(w.t, 'born')).toBe(1);
    const next = await w.admin.post('/api/people/gus/profile/changes', { op: { op: 'fields', fields: { born: { d: '5 May 1950' } }, was: { born: { d: '4 May 1950' } } }, sources: [{ kind: 'existing', n: 2 }] });
    expect(next.body.applied, JSON.stringify(next.body).slice(0, 200)).toBe(true);
    // the first may be where the place is from
    expect(await cited(w.t, 'born')).toBe(2);
    const names = await cited(w.t, 'name');
    expect(names).toBeGreaterThan(0);
    expect((await w.admin.post('/api/people/gus/profile/changes', { op: { op: 'fields', fields: { suffix: 'Sr' }, was: { suffix: 'Jr' } }, sources: [{ kind: 'existing', n: 2 }] })).body.applied).toBe(true);
    expect(await cited(w.t, 'name')).toBe(1);
  });
});
