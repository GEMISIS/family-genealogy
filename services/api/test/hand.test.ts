/**
 * What a member's own hand does, and what an assistant's does (core/hand.ts): one row for each kind of change there is.
 *  - A member an administrator has confirmed changes any page, at once, and another relative sees it.
 *  - One nobody has confirmed changes their own page, at once, and nothing else.
 *  - An assistant's change waits; the member it acts for keeps or declines it themselves.
 *  - An assistant that its member lets make changes does what their hand does.
 * A kind of change without a row fails the first test. Fixture family as elsewhere (Gus has died and has no account).
 */
import { describe, expect, it } from 'vitest';
import { PROFILE_OPS } from '../src/core/deaths';
import { fixtureMedia, fixtureRaw, fixtureService, goodSources, inviteFor, makeApp, signInAdmin, signUpRelative, uploadFile } from './fixtures';
import type { Client, TestApp } from './fixtures';
import type { ProfileOp } from '../src/core/profile-changes';
import type { RawData, SessionUser } from '../src/core/types';
import { routes } from '../src/router';

const register = [{ kind: 'link', url: 'https://example.org/register/12', title: 'Parish register' }];
/** The same as an assistant sends it (core/cited.ts): what it says, and how it was read. */
const cited = [{ ...register[0], says: 'What it says of them', read: 'record' }];

function raw(): RawData {
  const base = fixtureRaw();
  const service = (id: string, person_id: string, person_name: string) => ({ service_id: id, person_id, person_name, conflict: 'Civil War', side: 'Union', unit: 'Signals', rank: 'Corporal', from: '1862', to: '1865', grade: 'confirmed', order: 1, src: [1], battles: [{ battle: 'Battle of Shiloh', battle_name: 'Battle of Shiloh', presence: 'present', outcome: 'unharmed', grade: 'probable' }] });
  return {
    ...base,
    media: [...fixtureMedia(), { id: 'm-two', file: 'p/def456.jpg', w: 10, h: 12, people: ['bea', 'gus', 'ivy'], kind: 'photo', caption: 'The family at York', year: 1996, avatarFor: 'ivy', avatar: 'p/d4e5f6.jpg' }],
    service: fixtureService(),
    journeys: { journeys: [{ id: 'to-york', title: 'Leeds to York', kind: 'relocation', from: 'Leeds, England', to: 'York, England', depart: '1996', grade: 'probable', people: [{ id: 'bea' }, { id: 'gus' }], src: [1] }] },
    structured: { service: [service('s-gus', 'gus', 'Gus Alder'), service('s-bea', 'bea', 'Bea Alder')] },
  } as RawData;
}

interface World { t: TestApp; admin: Client; lee: Client; bea: Client }
/** Lee, confirmed; Bea, whom nobody has confirmed yet. */
async function world(): Promise<World> {
  const t = makeApp({ raw: raw(), extras: true });
  const admin = await signInAdmin(t);
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  await t.db.execute("UPDATE fh.account SET link_state = 'self-confirmed' WHERE person_id = 'bea'");
  t.app.deps.forgetUser((await bea.get('/api/me')).body.user.sub);
  return { t, admin, lee, bea };
}
const ok = <T extends { status: number; body: unknown }>(r: T): T => {
  expect(r.status, JSON.stringify(r.body).slice(0, 400)).toBeLessThan(300);
  return r;
};
const profile = async (c: Client, id: string) => ok(await c.get(`/api/people/${id}/profile`)).body;
const factOf = async (c: Client, id: string, key: string) => (await profile(c, id)).facts.find((f: { key: string }) => f.key === key);
/** All of a page that another relative reads. */
const page = async (c: Client, id: string): Promise<string> => JSON.stringify([(await c.get(`/api/people/${id}`)).body, (await c.get(`/api/people/${id}/life`)).body, (await c.get(`/api/people/${id}/names`)).body, (await c.get(`/api/people/${id}/links`)).body]);
/** The administrator's own change, to have something there. */
const given = async (w: World, id: string, op: unknown): Promise<void> => void ok(await w.admin.post(`/api/people/${id}/profile/changes`, { op, sources: register }));

interface Case {
  /** The change to this page, against what it says now. */
  op(w: World, id: string): Promise<Record<string, unknown>>;
  /** What is there first. */
  before?(w: World, id: string): Promise<void>;
  /** Words that come onto the page with it, or go from it (`gone`). */
  words?: string;
  gone?: string;
  /** Another way of telling that it shows. */
  shows?(w: World, c: Client, id: string): Promise<boolean>;
  /** What somebody nobody has confirmed does with it on their own page. */
  own: 'at once' | 'refused';
}
const line = { type: 'home', place: 'Tarrow, England', fromYear: 1990 };
const lineId = async (w: World, id: string): Promise<string> => (await profile(w.admin, id)).life.find((l: { place: string }) => l.place === 'Tarrow, England').id;
const paragraph = async (w: World, id: string) => (await profile(w.admin, id)).paragraphs.find((p: { text: string }) => p.text === 'They kept a mill.') as { index: number; text: string };
const battleId = async (w: World, id: string): Promise<string> => (await profile(w.admin, id)).facts.find((f: { key: string }) => f.key.startsWith(`battle:s-${id}/`)).value.battleId;
const shownIn = (key: string) => async (_w: World, c: Client, id: string) => !(await factOf(c, id, key));

const CASES: Record<ProfileOp['op'], Case | null> = {
  // on its own route, below
  'person-add': null,
  fields: { own: 'at once', words: '4 May 1951', op: async (w, id) => ({ op: 'fields', fields: { born: { d: '4 May 1951' } }, was: { born: (await profile(w.admin, id)).born.value } }) },
  'name-add': { own: 'at once', words: 'Hal Linden', op: async () => ({ op: 'name-add', name: { kind: 'alias', full: 'Hal Linden' } }) },
  'name-remove': {
    own: 'at once', gone: 'Hal Linden', before: (w, id) => given(w, id, { op: 'name-add', name: { kind: 'alias', full: 'Hal Linden' } }),
    op: async (w, id) => ({ op: 'name-remove', id: (await profile(w.admin, id)).header.names.find((n: { full: string }) => n.full === 'Hal Linden').id, reason: 'Not theirs' }),
  },
  'life-add': { own: 'at once', words: 'Tarrow', op: async () => ({ op: 'life-add', item: line }) },
  'life-edit': { own: 'at once', words: 'Dunmere', before: (w, id) => given(w, id, { op: 'life-add', item: line }), op: async (w, id) => ({ op: 'life-edit', id: await lineId(w, id), item: { ...line, place: 'Dunmere, England' } }) },
  'life-remove': { own: 'at once', gone: 'Tarrow', before: (w, id) => given(w, id, { op: 'life-add', item: line }), op: async (w, id) => ({ op: 'life-remove', id: await lineId(w, id), reason: 'Never there' }) },
  'paragraph-add': { own: 'at once', words: 'They kept a mill.', op: async () => ({ op: 'paragraph-add', text: 'They kept a mill.' }) },
  'paragraph-edit': { own: 'at once', words: 'They kept a forge.', before: (w, id) => given(w, id, { op: 'paragraph-add', text: 'They kept a mill.' }), op: async (w, id) => { const p = await paragraph(w, id); return { op: 'paragraph-edit', index: p.index, text: 'They kept a forge.', was: p.text }; } },
  'paragraph-remove': { own: 'at once', gone: 'They kept a mill.', before: (w, id) => given(w, id, { op: 'paragraph-add', text: 'They kept a mill.' }), op: async (w, id) => { const p = await paragraph(w, id); return { op: 'paragraph-remove', index: p.index, was: p.text, reason: 'Somebody else’s' }; } },
  portrait: { own: 'at once', op: async () => ({ op: 'portrait', mediaId: 'm-two' }), shows: async (_w, c, id) => (await profile(c, id)).header.pictures.some((p: { mediaId: string; chosen: boolean }) => p.mediaId === 'm-two' && p.chosen) },
  'connection-add': { own: 'refused', words: 'Hal Linden', op: async () => ({ op: 'connection-add', relation: 'child', other: { newPerson: { name: 'Hal Linden' } }, allowUnusual: true }) },
  'connection-edit': { own: 'refused', words: 'Dunmere', op: async (w, id) => ({ op: 'connection-edit', relation: 'partner', otherId: 'ivy', start: { d: '1972', p: 'Dunmere, England' }, was: (await factOf(w.admin, id, 'connection:partner:ivy'))?.value ?? {} }) },
  'connection-remove': { own: 'refused', op: async () => ({ op: 'connection-remove', relation: 'parent', otherId: 'ned', reason: 'Another family' }), shows: shownIn('connection:parent:ned') },
  'journey-edit': { own: 'refused', op: async (w, id) => ({ op: 'journey-edit', id: 'to-york', journey: { summary: 'By the night train.' }, was: { summary: (await factOf(w.admin, id, 'journey:to-york')).value.summary } }), shows: async (_w, c) => JSON.stringify((await c.get('/api/journeys/to-york')).body).includes('By the night train.') },
  'journey-leave': { own: 'refused', op: async () => ({ op: 'journey-leave', id: 'to-york', reason: 'Not on it' }), shows: shownIn('journey:to-york') },
  'journey-remove': { own: 'refused', op: async () => ({ op: 'journey-remove', id: 'to-york', reason: 'Never made' }), shows: async (_w, c) => (await c.get('/api/journeys/to-york')).status === 404 },
  'picture-add': { own: 'at once', words: 'At the forge', op: async (w, id) => ({ op: 'picture-add', uploadId: await uploadFile(w.t, id === 'bea' ? w.bea : w.lee), caption: 'At the forge' }) },
  'picture-edit': { own: 'refused', words: 'On the quay', op: async () => ({ op: 'picture-edit', mediaId: 'm-two', picture: { caption: 'On the quay' }, was: { caption: 'The family at York' } }) },
  'picture-untag': { own: 'refused', op: async () => ({ op: 'picture-untag', mediaId: 'm-two', reason: 'Somebody else' }), shows: shownIn('picture:m-two') },
  'picture-remove': { own: 'refused', op: async () => ({ op: 'picture-remove', mediaId: 'm-two', reason: 'Twice here' }), shows: async (_w, c) => (await c.get('/api/media/m-two')).status === 404 },
  'service-edit': { own: 'at once', op: async (_w, id) => ({ op: 'service-edit', id: `s-${id}`, service: { rank: 'Sergeant' }, was: { rank: 'Corporal' } }), shows: async (_w, c, id) => (await factOf(c, id, `service:s-${id}`)).value.rank === 'Sergeant' },
  'service-remove': { own: 'at once', op: async (_w, id) => ({ op: 'service-remove', id: `s-${id}`, reason: 'Another man' }), shows: async (w, c, id) => shownIn(`service:s-${id}`)(w, c, id) },
  'battle-edit': { own: 'refused', op: async (w, id) => ({ op: 'battle-edit', id: `s-${id}`, battleId: await battleId(w, id), battle: { note: 'Held the bridge.' }, was: {} }), shows: async (w, c, id) => (await factOf(c, id, `battle:s-${id}/${await battleId(w, id)}`)).value.note === 'Held the bridge.' },
  'battle-remove': { own: 'refused', op: async (w, id) => ({ op: 'battle-remove', id: `s-${id}`, battleId: await battleId(w, id), reason: 'Not there' }), shows: async (_w, c, id) => !(await profile(c, id)).facts.some((f: { key: string }) => f.key.startsWith('battle:')) },
};
const rows = Object.entries(CASES).filter((x): x is [string, Case] => x[1] !== null);
const shows = async (w: World, x: Case, c: Client, id: string): Promise<boolean> => (x.shows ? x.shows(w, c, id) : (await page(c, id)).includes((x.words ?? x.gone) as string) === !!x.words);
const send = async (w: World, c: Client, x: Case, id: string) => c.post(`/api/people/${id}/profile/changes`, { op: await x.op(w, id), sources: register });

/** Lee's assistant, with the right to make changes or without it. */
async function assistant(w: World, changes: boolean): Promise<SessionUser> {
  const made = ok(await w.lee.post('/api/me/tokens', { label: 'Helper' })).body;
  if (changes) ok(await w.lee.patch(`/api/me/tokens/${made.id}`, { changes: true }));
  return (await w.t.app.deps.tokens.verifyBearer(made.token)) as SessionUser;
}
const sendBy = async (w: World, user: SessionUser, x: Case, id: string) =>
  w.t.app.deps.profileEdits.submitSet(user, id, { summary: 'What the register says', changes: [{ op: await x.op(w, id), sources: cited, note: 'The register is the better source' }] }, { via: 'mcp', ...(user.assistantChanges ? { asMember: true } : {}) });

/** Every route a member writes to: where its rows are, or why it changes nothing of the record. */
const WRITES: Record<string, string> = {
  'POST /api/people/:id/profile/changes': 'the table', 'POST /api/people': 'below',
  'POST /api/media/:id/tags': 'below', 'PATCH /api/media/:id/tags/:personId': 'below', 'DELETE /api/media/:id/tags/:personId': 'below', 'POST /api/media/:id/tags/:personId/replace': 'below',
  'POST /api/stories': 'below', 'PUT /api/stories/:slug': 'below', 'POST /api/suggestions': 'below (a journey, a record; words are for an administrator to read)',
  'POST /api/me/story/events': 'below', 'PATCH /api/me/story/events/:id': 'test/story.test.ts', 'DELETE /api/me/story/events/:id': 'test/story.test.ts',
  'POST /api/me/story/pictures': 'below', 'PATCH /api/me/story/pictures/:id': 'test/authz.test.ts', 'DELETE /api/me/story/pictures/:id': 'test/story.test.ts',
  'POST /api/uploads': 'a file of nobody’s yet', 'POST /api/me/approvals/:id': 'an answer', 'POST /api/me/approvals/decisions': 'an answer',
  'POST /api/suggestions/:id/withdraw': 'takes back what waits', 'DELETE /api/media/:id/tags/pending/:suggestionId': 'takes back what waits',
  'POST /api/actions': 'help wanted: words for an administrator', 'POST /api/actions/:id/take': 'help wanted', 'POST /api/actions/:id/release': 'help wanted', 'POST /api/actions/:id/notes': 'help wanted', 'POST /api/actions/:id/report': 'help wanted: words for an administrator', 'POST /api/walls/:id/recheck': 'help wanted: words for an administrator',
  'POST /api/people/:id/searches': 'below', 'DELETE /api/searches/:id': 'below',
  'POST /api/places/near': 'reads', 'POST /api/shares': 'a link', 'POST /api/shares/:id/stop': 'a link',
};
const OWN_ACCOUNT = /^\/api\/(auth|setup)\/|^\/api\/me(\/(start|tokens|connections|sign-out-everywhere)(\/|$)|$)/;

describe('one row for each kind of change', () => {
  it('there is a row for every kind of change to a page, and every route a member writes to is accounted for', () => {
    expect(PROFILE_OPS.filter((op) => !(op in CASES)), 'a new kind of change: say here what each hand does with it').toEqual([]);
    const paths = routes.filter((r) => r.method !== 'GET' && r.access === 'session' && !OWN_ACCOUNT.test(r.path)).map((r) => `${r.method} ${r.path}`);
    expect(paths.filter((p) => !(p in WRITES)), 'a new route that writes: say here what each hand does with it').toEqual([]);
    expect(Object.keys(WRITES).filter((p) => !paths.includes(p))).toEqual([]);
  });

  it.each(rows)('%s, by the hand of a confirmed member: at once, on somebody else’s page, and in the change log as theirs', async (_op, x) => {
    const w = await world();
    await x.before?.(w, 'gus');
    expect(await shows(w, x, w.bea, 'gus')).toBe(false);
    const r = ok(await send(w, w.lee, x, 'gus'));
    expect([r.status, r.body.applied, r.body.waiting]).toEqual([200, true, undefined]);
    expect(await shows(w, x, w.bea, 'gus')).toBe(true);
    // nothing of it waits for anybody, and it is what a member changed, by hand
    expect((await w.admin.get('/api/admin/suggestions')).body.suggestions).toEqual([]);
    const log = (await w.admin.get('/api/admin/changes?members=1')).body.changes;
    expect(log.length).toBeGreaterThan(0);
    for (const e of log) expect(e.assistant).toBeUndefined();
    expect((await w.admin.get('/api/admin/changes/new')).body.count).toBe(1);
  });

  it.each(rows)('%s, by somebody nobody has confirmed: on no other page, and on their own as the table says', async (_op, x) => {
    const w = await world();
    for (const id of ['gus', 'bea']) await x.before?.(w, id);
    expect((await send(w, w.bea, x, 'gus')).body.error).toBe('link_unconfirmed');
    expect(await shows(w, x, w.lee, 'gus')).toBe(false);
    if (x.own === 'refused') {
      expect((await send(w, w.bea, x, 'bea')).body.error).toBe('link_unconfirmed');
      return;
    }
    const r = ok(await send(w, w.bea, x, 'bea'));
    expect([r.status, r.body.applied]).toEqual([200, true]);
    expect(await shows(w, x, w.lee, 'bea')).toBe(true);
  });

  it.each(rows)('%s, by an assistant: waits, and its member declines it or keeps it', async (_op, x) => {
    const w = await world();
    await x.before?.(w, 'gus');
    const user = await assistant(w, false);
    for (const [decision, outcome] of [['decline', 'declined'], ['keep', 'applied']] as const) {
      const sent = await sendBy(w, user, x, 'gus');
      expect(sent.results.map((r) => r.outcome)).toEqual(['waiting']);
      expect(await shows(w, x, w.bea, 'gus')).toBe(false);
      const [set] = (await w.lee.get('/api/me/assistant-changes')).body.sets;
      expect(set).toMatchObject({ id: sent.set.id, counts: { waiting: 1 } });
      const { items } = ok(await w.lee.get(`/api/review/sets/${set.ref}`)).body;
      expect(items).toHaveLength(1);
      // it is nobody else's to decide but an administrator's
      expect((await w.bea.get(`/api/review/sets/${set.ref}`)).status).toBe(404);
      expect((await w.bea.post('/api/me/approvals/decisions', { decisions: [{ id: items[0].id, decision: 'keep' }] })).body.results[0].outcome).toBe('refused');
      expect((await w.lee.post('/api/me/approvals/decisions', { decisions: [{ id: items[0].id, decision }] })).body.results).toEqual([{ id: items[0].id, outcome }]);
      expect(await shows(w, x, w.bea, 'gus')).toBe(outcome === 'applied');
      expect((await w.lee.get('/api/me/assistant-changes')).body.sets).toEqual([]);
    }
    // kept, it is the member's own change, through that assistant
    expect((await w.admin.get('/api/admin/changes?members=1')).body.changes[0]).toMatchObject({ assistant: 'Helper', member: true });
  });

  it.each(rows)('%s, by an assistant that may make changes: at once, as its member’s own', async (_op, x) => {
    const w = await world();
    await x.before?.(w, 'gus');
    const sent = await sendBy(w, await assistant(w, true), x, 'gus');
    expect(sent.results.map((r) => r.outcome)).toEqual(['applied']);
    expect(await shows(w, x, w.bea, 'gus')).toBe(true);
    for (const e of (await w.admin.get('/api/admin/changes?members=1')).body.changes) expect(e).toMatchObject({ assistant: 'Helper', member: true });
  });
});

describe('the same on the other routes', () => {
  const fact = { type: 'milestone', person: 'gus', kind: 'education', title: 'Finished at the mill school', date: '1964' };
  const journey = { title: 'To Dunmere', kind: 'relocation', from: 'Leeds', to: 'Dunmere', people: [{ id: 'gus' }] };
  const story = { title: 'The mill race', markdown: 'They ran it every May.', summary: 'A race at the mill', sources: goodSources };
  const OTHERS: [string, (c: Client) => Promise<{ status: number; body: any }>, (c: Client) => Promise<boolean>][] = [
    ['a person on their own', (c) => c.post('/api/people', { name: 'Hal Linden', sources: register }), async (c) => JSON.stringify((await c.get('/api/namesakes?name=Hal%20Linden')).body).includes('hal-linden')],
    ['a person as somebody’s child', (c) => c.post('/api/people', { name: 'Hal Linden', sources: register, link: { relation: 'child', personId: 'gus' }, allowUnusual: true }), async (c) => (await page(c, 'gus')).includes('Hal Linden')],
    ['a journey', (c) => c.post('/api/suggestions', { kind: 'journey', summary: 'A journey', details: '', sources: goodSources, journey }), async (c) => (await page(c, 'gus')).includes('Dunmere')],
    ['a record', (c) => c.post('/api/suggestions', { kind: 'fact', summary: 'A record', details: '', sources: goodSources, fact }), async (c) => (await page(c, 'gus')).includes('Finished at the mill school')],
    ['a story', (c) => c.post('/api/stories', story), async (c) => (await c.get('/api/stories')).body.some((s: { title: string }) => s.title === story.title)],
    ['a name on a picture', (c) => c.post('/api/media/m-two/tags', { personId: 'ned' }), async (c) => (await c.get('/api/media/m-two')).body.tags.some((x: any) => x.person.id === 'ned')],
    ['somebody new on a picture', (c) => c.post('/api/media/m-two/tags', { newPerson: { name: 'Hal Linden' } }), async (c) => (await c.get('/api/media/m-two')).body.tags.some((x: any) => x.person.name === 'Hal Linden')],
    ['a name moved on a picture', (c) => c.patch('/api/media/m-two/tags/gus', { region: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }), async (c) => (await c.get('/api/media/m-two')).body.tags.some((x: any) => x.person.id === 'gus' && x.region)],
    ['a name taken off a picture', (c) => c.del('/api/media/m-two/tags/gus'), async (c) => !(await c.get('/api/media/m-two')).body.tags.some((x: any) => x.person.id === 'gus')],
    ['another name in its place', (c) => c.post('/api/media/m-two/tags/gus/replace', { personId: 'ned' }), async (c) => (await c.get('/api/media/m-two')).body.tags.some((x: any) => x.person.id === 'ned')],
  ];

  it.each(OTHERS)('%s: at once from a confirmed member, and refused from somebody nobody has confirmed', async (_what, put, there) => {
    const w = await world();
    const no = await put(w.bea);
    expect([no.status, no.body.error]).toEqual([403, 'link_unconfirmed']);
    expect(await there(w.lee)).toBe(false);
    ok(await put(w.lee));
    expect(await there(w.bea)).toBe(true);
    expect((await w.admin.get('/api/admin/suggestions')).body.suggestions).toEqual([]);
    expect((await w.admin.get('/api/admin/changes/new')).body.count).toBeGreaterThan(0);
  });

  it('a new version of a story, and My story: at once', async () => {
    const w = await world();
    const { slug } = ok(await w.lee.post('/api/stories', story)).body.story;
    const now = (await w.lee.get(`/api/stories/${slug}`)).body;
    const edit = { title: story.title, markdown: 'They ran it every June.', version: now.version, summary: 'It was June' };
    expect((await w.bea.put(`/api/stories/${slug}`, edit)).body.error).toBe('link_unconfirmed');
    expect(ok(await w.lee.put(`/api/stories/${slug}`, edit)).body.published).toBe(true);
    expect((await w.bea.get(`/api/stories/${slug}`)).body.markdown).toContain('June');
    // on their own page anybody's hand does
    ok(await w.bea.post('/api/me/story/events', { kind: 'other', text: 'Learned to sail' }));
    ok(await w.bea.post('/api/me/story/pictures', { uploadId: await uploadFile(w.t, w.bea), caption: 'On the quay' }));
    expect(await page(w.lee, 'bea')).toMatch(/Learned to sail.*|On the quay/);
    expect((await w.lee.get('/api/pictures?q=quay')).status).toBe(200);
  });

  it('a search that found nothing: at once from a confirmed member, on their own page from anybody, and its own to take out', async () => {
    const w = await world();
    const search = { where: 'Tarrow marriage index', terms: 'Alder, 1940 to 1950', result: 'nothing' };
    const trail = async (c: Client, id: string) => ok(await c.get(`/api/people/${id}/searches`)).body.searches as { id: string; by: string }[];
    expect((await w.bea.post('/api/people/gus/searches', search)).body.error).toBe('link_unconfirmed');
    expect(await trail(w.lee, 'gus')).toEqual([]);
    expect(ok(await w.lee.post('/api/people/gus/searches', search)).body).toMatchObject({ applied: true, before: null });
    ok(await w.bea.post('/api/people/bea/searches', search));
    const [seen] = await trail(w.bea, 'gus');
    expect(seen).toMatchObject({ by: 'Lee Alder' });
    expect((await w.admin.get('/api/admin/suggestions')).body.suggestions).toEqual([]);
    // it is in the change log as theirs; it is nothing to look through, so the number of new changes leaves it out
    const [entry] = (await w.admin.get('/api/admin/changes?members=1&table=record_search')).body.changes;
    expect(entry).toMatchObject({ table: 'record_search', action: 'create', member: true });
    expect((await w.admin.get('/api/admin/changes/new')).body.count).toBe(0);
    expect((await w.bea.del(`/api/searches/${seen!.id}`)).body.error).toBe('forbidden');
    expect(ok(await w.lee.del(`/api/searches/${seen!.id}`)).body).toEqual({ removed: 'all' });
    expect(await trail(w.bea, 'gus')).toEqual([]);
  });

  it('words for an administrator are still that: nothing in them applies by itself', async () => {
    const w = await world();
    const sent = ok(await w.lee.post('/api/suggestions', { personId: 'gus', kind: 'correction', summary: 'The mill was in Tarrow', details: 'So my mother said.', sources: goodSources })).body.suggestion;
    expect(sent.status).toBe('pending');
    expect((await w.admin.get('/api/admin/suggestions')).body.suggestions.map((s: { id: string }) => s.id)).toEqual([sent.id]);
    // and on another page they are not for somebody nobody has confirmed
    expect((await w.bea.post('/api/suggestions', { personId: 'gus', kind: 'correction', summary: 'The mill was in Tarrow', details: 'So my mother said.', sources: goodSources })).body.error).toBe('link_unconfirmed');
  });
});

describe('what a newcomer enters about themselves', () => {
  it.each(['confirmed', 'self-confirmed'] as const)('a portrait, a home and an event are on their page at once, for everybody (%s)', async (state) => {
    const w = await world();
    await w.t.db.execute('UPDATE fh.account SET link_state = $1 WHERE person_id = $2', [state, 'bea']);
    w.t.app.deps.forgetUser((await w.bea.get('/api/me')).body.user.sub);
    const picture = ok(await w.bea.post('/api/me/story/pictures', { uploadId: await uploadFile(w.t, w.bea), profile: true, caption: 'At the shore' })).body.picture;
    ok(await w.bea.post('/api/me/story/events', { kind: 'residence', place: 'Millbrook, England', fromYear: 1998 }));
    ok(await w.bea.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill', date: '1995' }));
    const seen = await page(w.lee, 'bea');
    for (const words of ['Millbrook', 'Began at the mill', 'At the shore']) expect(seen).toContain(words);
    expect((await w.lee.get('/api/people/bea')).body.person.photo).toBeTruthy();
    expect((await w.lee.get(`/api/story/pictures/${picture.id}/file`)).status).toBe(302);
    expect((await w.admin.get('/api/admin/contributions')).body.contributions).toEqual([]);
  });
});

describe('the two that still wait', () => {
  /** Mia is Lee's cousin and has an account; Bea is confirmed here. */
  async function holders() {
    const w = await world();
    await w.t.db.execute("UPDATE fh.account SET link_state = 'confirmed' WHERE person_id = 'bea'");
    w.t.app.deps.forgetUser((await w.bea.get('/api/me')).body.user.sub);
    return w;
  }
  const waitingFor = async (c: Client) => (await c.get('/api/me/approvals')).body.waiting;

  it('a picture added to the page of somebody with an account: they look at it, and it shows once they agree', async () => {
    const w = await holders();
    const upload = async () => ({ op: { op: 'picture-add', uploadId: await uploadFile(w.t, w.lee), caption: 'At the forge', asPortrait: true } });
    const sent = await w.lee.post('/api/people/bea/profile/changes', await upload());
    expect([sent.status, sent.body.change.needs, sent.body.change.waitingOn.map((p: { id: string }) => p.id)]).toEqual([202, 'subject', ['bea']]);
    const other = await signUpRelative(w.t, await inviteFor(w.t, 'uma'), 'uma@family.test', 'Uma', 'Alder');
    expect(await page(other, 'bea')).not.toContain('At the forge');
    const [item] = await waitingFor(w.bea);
    expect(item).toMatchObject({ critical: false, after: { caption: 'At the forge', asPortrait: true } });
    // the picture opens for whoever is asked, and for nobody else
    expect((await w.bea.get(item.after.url)).status).toBe(302);
    expect((await other.get(item.after.url)).status).toBe(403);
    // its sender cannot answer for them
    expect((await w.lee.post(`/api/me/approvals/${item.id}`, { decision: 'approve' })).status).toBe(404);
    expect(ok(await w.bea.post(`/api/me/approvals/${item.id}`, { decision: 'approve' })).body.change.state).toBe('applied');
    expect(await page(other, 'bea')).toContain('At the forge');
    // or an administrator answers
    const again = ok(await w.lee.post('/api/people/bea/profile/changes', { op: { ...(await upload()).op, caption: 'By the race' } })).body.change;
    ok(await w.admin.post(`/api/admin/suggestions/${again.id}/decision`, { decision: 'approve' }));
    expect(await page(other, 'bea')).toContain('By the race');
  });

  it('another portrait of theirs, and a name on a picture: the same; what is on nobody’s page but theirs waits alone', async () => {
    const w = await holders();
    const portrait = await w.lee.post('/api/people/bea/profile/changes', { op: { op: 'portrait', mediaId: 'm-two' } });
    expect([portrait.status, portrait.body.change.needs]).toEqual([202, 'subject']);
    const tag = await w.lee.post('/api/media/m-gus/tags', { personId: 'bea' });
    expect([tag.status, tag.body.applied, tag.body.pending.length]).toEqual([202, false, 1]);
    const items = await waitingFor(w.bea);
    expect(items.map((i: { key: string }) => i.key).sort()).toEqual(['picture:m-gus', 'portrait']);
    const named = items.find((i: { key: string }) => i.key === 'picture:m-gus');
    expect((await w.bea.post(`/api/me/approvals/${named.id}`, { decision: 'reject' })).body.error).toBe('reason_required');
    ok(await w.bea.post(`/api/me/approvals/${named.id}`, { decision: 'approve' }));
    expect((await w.lee.get('/api/media/m-gus')).body.tags.map((x: any) => x.person.id)).toContain('bea');
    expect((await waitingFor(w.bea)).length).toBe(1);
    // a new picture on the page of somebody without an account shows at once; whoever in it has one is asked about their name
    const both = ok(await w.lee.post('/api/people/gus/profile/changes', { op: { op: 'picture-add', uploadId: await uploadFile(w.t, w.lee), caption: 'Both of them', people: ['bea'] } })).body;
    expect(both.applied).toBe(true);
    expect(await page(w.bea, 'gus')).toContain('Both of them');
    expect(await page(w.lee, 'bea')).not.toContain('Both of them');
    expect((await waitingFor(w.bea)).length).toBe(2);
    // one's own page is one's own
    expect(ok(await w.lee.post('/api/people/lee/profile/changes', { op: { op: 'picture-add', uploadId: await uploadFile(w.t, w.lee), caption: 'Only me' } })).body.applied).toBe(true);
  });

  it('removing a person: on no route of a member’s, and an assistant with every right has no such change', async () => {
    const w = await holders();
    for (const c of [w.lee, w.bea]) expect((await c.post('/api/admin/remove', { kind: 'person', id: 'gus', reason: 'x' })).status).toBe(403);
    await expect(sendBy(w, await assistant(w, true), { own: 'refused', op: async () => ({ op: 'person-remove', id: 'gus' }) }, 'gus')).rejects.toThrow();
    expect(PROFILE_OPS).not.toContain('person-remove');
  });

  it('an assistant with the right waits for the same people, and what its member keeps goes on to them', async () => {
    const w = await holders();
    // (research by an assistant stays where it is allowed)
    ok(await w.bea.patch('/api/me', { researchConsent: true }));
    const x: Case = { own: 'refused', op: async () => ({ op: 'portrait', mediaId: 'm-two' }) };
    const direct = await sendBy(w, await assistant(w, true), x, 'bea');
    expect(direct.results).toMatchObject([{ outcome: 'waiting', needs: 'subject' }]);
    ok(await w.lee.post(`/api/suggestions/${direct.results[0].id}/withdraw`));
    const held = await sendBy(w, await assistant(w, false), x, 'bea');
    const id = held.results[0].id;
    expect((await w.lee.post('/api/me/approvals/decisions', { decisions: [{ id, decision: 'keep' }] })).body.results).toEqual([{ id, outcome: 'waiting' }]);
    ok(await w.bea.post(`/api/me/approvals/${id}`, { decision: 'approve' }));
    expect((await profile(w.lee, 'bea')).header.pictures.find((p: { mediaId: string }) => p.mediaId === 'm-two').chosen).toBe(true);
  });
});

describe('a death', () => {
  it('of somebody without an account is recorded like any change; of somebody with one, by an administrator', async () => {
    const w = await world();
    const died = (id: string) => w.lee.post(`/api/people/${id}/profile/changes`, { op: { op: 'fields', fields: { died: { d: '3 May 2024' }, living: false }, was: { died: {}, living: true } }, sources: register });
    expect((await profile(w.lee, 'tom')).died).toMatchObject({ editable: true, onChange: 'at-once' });
    expect(ok(await died('tom')).body.applied).toBe(true);
    expect((await w.bea.get('/api/people/tom')).body.person).toMatchObject({ died: { d: '3 May 2024' } });
    expect((await w.bea.get('/api/people/tom')).body.person.living).toBeFalsy();
    expect((await profile(w.lee, 'bea')).died).toMatchObject({ editable: false });
    const no = await died('bea');
    expect([no.status, no.body.error]).toEqual([403, 'ask_administrator']);
    expect(no.body.message).toContain('Bea Alder has an account here');
    // a line that says so is the same; one about somebody else’s funeral is a line like any other
    const event = (title: string) => w.lee.post('/api/people/bea/profile/changes', { op: { op: 'life-add', item: { type: 'event', kind: 'other', title, date: '2024' } }, sources: register });
    expect((await event('Funeral at Millbrook')).body.error).toBe('ask_administrator');
    expect(ok(await event('Funeral of her uncle')).body.applied).toBe(true);
    // nor of oneself
    expect((await w.lee.post('/api/people/lee/profile/changes', { op: { op: 'fields', fields: { living: false }, was: { living: true } }, sources: register })).body.error).toBe('ask_administrator');
  });

  it('of somebody with an account is told by nothing else either: not by a record, nor by what an assistant sent on the same source', async () => {
    const w = await world();
    await w.t.db.execute("UPDATE fh.account SET link_state = 'confirmed' WHERE person_id = 'bea'");
    w.t.app.deps.forgetUser((await w.bea.get('/api/me')).body.user.sub);
    ok(await w.bea.patch('/api/me', { researchConsent: true }));
    const notice = [{ kind: 'link', url: 'https://example.org/notices/7', title: 'Notice', says: 'What it says of her', read: 'record' }];
    const fact = { type: 'milestone', kind: 'other', title: 'Funeral at Millbrook', people: ['bea'], person: 'bea', date: '2024' };
    const sent = await w.lee.post('/api/suggestions', { kind: 'fact', summary: 'Her funeral', personId: 'bea', sources: goodSources, fact });
    expect([sent.status, sent.body.error]).toEqual([403, 'ask_administrator']);
    expect(await page(w.lee, 'bea')).not.toContain('Funeral at Millbrook');
    // without the right: the home comes from the notice of her death, so the member cannot put it on her page either
    const user = await assistant(w, false);
    const set = await w.t.app.deps.profileEdits.submitSet(user, 'bea', { summary: 'What the notice says', changes: [{ op: { op: 'fields', fields: { died: { d: '3 May 2024' } } }, sources: notice }, { op: { op: 'life-add', item: line }, sources: notice }] }, { via: 'mcp' });
    expect(set.results.map((r) => [r.outcome, r.needs])).toEqual([['waiting', 'admin'], ['waiting', 'admin']]);
    const kept = (await w.lee.post('/api/me/approvals/decisions', { decisions: set.results.map((r) => ({ id: r.id, decision: 'keep' })) })).body.results;
    expect(kept.map((r: { outcome: string }) => r.outcome)).toEqual(['refused', 'refused']);
    expect(await page(w.bea, 'bea')).not.toMatch(/Tarrow|3 May 2024|notices\/7/);
    // with it, nothing of the two is taken
    await expect(w.t.app.deps.profileEdits.submitSet(await assistant(w, true), 'bea', { summary: 'What the notice says', changes: [{ op: { op: 'fields', fields: { died: { d: '3 May 2024' } } }, sources: notice }, { op: { op: 'life-add', item: { ...line, place: 'Dunmere, England' } }, sources: notice }] }, { via: 'mcp', asMember: true })).rejects.toThrow();
    expect(await page(w.bea, 'bea')).not.toMatch(/Dunmere|3 May 2024/);
  });
});

describe('the switch', () => {
  it('is off for every connection, set by the member alone, lasts while the connection does, and is asked of the server at every use', async () => {
    const w = await world();
    const made = ok(await w.lee.post('/api/me/tokens', { label: 'Helper' })).body;
    const { verifyBearer } = w.t.app.deps.tokens;
    expect(await verifyBearer(made.token)).toMatchObject({ assistantChanges: false, isAdmin: false });
    expect((await w.lee.get('/api/me/tokens')).body[0]).toMatchObject({ changes: false, admin: false });
    // nobody else, nor the assistant itself (no route under /api takes a token), nor both rights in one go
    expect((await w.bea.patch(`/api/me/tokens/${made.id}`, { changes: true })).status).toBe(404);
    expect((await w.admin.patch(`/api/me/tokens/${made.id}`, { changes: true })).status).toBe(404);
    const itself = await w.t.app.handle({ method: 'PATCH', path: `/api/me/tokens/${made.id}`, query: {}, headers: { authorization: `Bearer ${made.token}`, 'x-fh': '1', 'content-type': 'application/json' }, cookies: {}, body: JSON.stringify({ changes: true }) } as never);
    expect(itself.status).toBe(401);
    expect((await w.lee.patch(`/api/me/tokens/${made.id}`, { changes: true, admin: true })).status).toBe(400);
    expect((await w.lee.patch(`/api/me/tokens/${made.id}`, { changes: 'yes' })).status).toBe(400);
    expect(await verifyBearer(made.token)).toMatchObject({ assistantChanges: false });
    // on: the token made before has it from its next use; it is in the audit trail, and the member is told
    ok(await w.lee.patch(`/api/me/tokens/${made.id}`, { changes: true }));
    expect(await verifyBearer(made.token)).toMatchObject({ assistantChanges: true, assistantAdmin: false, isAdmin: false });
    const entry = (await w.admin.get('/api/admin/changes?table=account')).body.changes.find((c: { action: string }) => c.action === 'assistant-changes-changed');
    expect(entry).toMatchObject({ right: { on: true, one: true, name: 'Helper' } });
    expect(w.t.outbox.some((m) => m.subject.startsWith('An assistant may now make changes in your name'))).toBe(true);
    // off again, at once
    ok(await w.lee.patch(`/api/me/tokens/${made.id}`, { changes: false }));
    expect(await verifyBearer(made.token)).toMatchObject({ assistantChanges: false });
  });

  it('nothing an assistant says of itself counts: without the right it cannot ask to be taken as its member’s hand, nor answer for them', async () => {
    const w = await world();
    const user = await assistant(w, false), edits = w.t.app.deps.profileEdits;
    await expect(edits.submitSet(user, 'gus', { summary: 'What it says', changes: [{ op: { op: 'life-add', item: line }, sources: cited }] }, { via: 'mcp', asMember: true })).rejects.toMatchObject({ code: 'forbidden' });
    const sent = await sendBy(w, user, CASES['life-add'] as Case, 'gus');
    await expect(w.t.app.deps.suggestions.decide(user, sent.results[0].id, { decision: 'approve' }, { via: 'mcp', as: 'hand' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(w.t.app.deps.suggestions.decide(user, sent.results[0].id, { decision: 'approve' }, { via: 'mcp' })).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('the right does not take the place of a source: without one nothing is applied, with one it is, as made through that assistant', async () => {
    const w = await world();
    const user = await assistant(w, true), { profileEdits, suggestions } = w.t.app.deps;
    const set = (sources: unknown[], shared: unknown[] = []) => profileEdits.submitSet(user, 'gus', { summary: 'What it says', sources: shared, changes: [{ op: { op: 'life-add', item: line }, sources }] }, { via: 'mcp', asMember: true });
    const record = (sources: unknown[]) => suggestions.create(user, { personId: 'gus', kind: 'fact', summary: 'His work', sources, fact: { type: 'occupation', person: 'gus', title: 'Beekeeper' } }, { via: 'mcp' });
    const before = [await page(w.bea, 'gus'), (await w.t.db.query('SELECT id FROM fh.suggestion')).length];
    const said = async (p: Promise<unknown>): Promise<string> => p.then(() => 'taken', (e) => JSON.stringify([e.code, e.extra?.errors?.map((x: { code: string }) => x.code)]));
    expect(await said(set([]))).toContain('source_required');
    // (nor does one given for the set stand for the piece's own)
    expect(await said(set([], cited))).toContain('source_required');
    expect(await said(record([]))).toContain('source_required');
    expect(await said(profileEdits.addPerson(user, { name: 'Hal Linden', sources: [] }, { via: 'mcp', asMember: true }))).toContain('source_required');
    expect([await page(w.bea, 'gus'), (await w.t.db.query('SELECT id FROM fh.suggestion')).length]).toEqual(before);
    expect((await w.admin.get('/api/admin/changes/new')).body.count).toBe(0);
    // sourced, each applies at once, and says which assistant it came through
    expect((await set(cited)).results.map((r) => r.outcome)).toEqual(['applied']);
    expect((await record(cited)).status).toBe('approved');
    expect(await page(w.bea, 'gus')).toContain('Tarrow');
    expect(await w.t.db.query("SELECT via, status, decided_role FROM fh.suggestion WHERE person_id = 'gus'")).toEqual(Array(2).fill({ via: 'mcp', status: 'approved', decided_role: 'member' }));
    const log = (await w.admin.get('/api/admin/changes?members=1')).body.changes;
    expect(log.length).toBeGreaterThan(1);
    for (const e of log) expect(e).toMatchObject({ assistant: 'Helper', member: true });
  });

  it('an unconfirmed member’s assistant changes their own page and no other, with the right or without', async () => {
    const w = await world();
    const made = ok(await w.bea.post('/api/me/tokens', { label: 'Helper' })).body;
    ok(await w.bea.patch(`/api/me/tokens/${made.id}`, { changes: true }));
    const user = (await w.t.app.deps.tokens.verifyBearer(made.token)) as SessionUser;
    expect((await sendBy(w, user, CASES['life-add'] as Case, 'bea')).results[0].outcome).toBe('applied');
    await expect(sendBy(w, user, CASES['life-add'] as Case, 'gus')).rejects.toMatchObject({ code: 'link_unconfirmed' });
  });
});

describe('"Not them"', () => {
  it('what an unconfirmed member changed of the page is as it was, and what they added is theirs again', async () => {
    const w = await world();
    const sub = (await w.bea.get('/api/me')).body.user.sub as string;
    // (they said that they are Bea a while ago; what is from before that is none of it)
    w.t.advance(60_000);
    const before = await profile(w.admin, 'bea');
    const as = async (x: Case) => ok(await send(w, w.bea, x, 'bea'));
    await as(CASES.fields as Case);
    await as(CASES['name-add'] as Case);
    await as(CASES['service-edit'] as Case);
    await as(CASES.portrait as Case);
    await as(CASES['life-add'] as Case);
    await as(CASES['picture-add'] as Case);
    ok(await w.bea.post('/api/people/bea/profile/changes', { op: { op: 'fields', fields: { about: 'Keeps bees.' }, was: { about: null } } }));
    ok(await w.bea.post('/api/me/story/events', { kind: 'other', text: 'Learned to sail' }));
    // an administrator has put one thing right since: it stays
    ok(await w.admin.post('/api/people/bea/profile/changes', { op: { op: 'service-edit', id: 's-bea', service: { rank: 'Major' }, was: { rank: 'Sergeant' } } }));
    ok(await w.admin.post(`/api/admin/users/${sub}/link`, { unlink: true, personId: 'bea', unconfirmed: true }));
    const after = await profile(w.admin, 'bea');
    for (const k of ['about', 'born', 'texts'] as const) expect(after[k].value ?? after[k].narrative?.value ?? null, k).toEqual(before[k].value ?? before[k].narrative?.value ?? null);
    expect(after.born.sources).toEqual(before.born.sources);
    expect(after.header.names.map((n: { full: string }) => n.full)).toEqual(before.header.names.map((n: { full: string }) => n.full));
    expect(after.header.pictures.filter((p: { chosen: boolean }) => p.chosen)).toEqual(before.header.pictures.filter((p: { chosen: boolean }) => p.chosen));
    expect(after.facts.find((f: { key: string }) => f.key === 'service:s-bea').value.rank).toBe('Major');
    expect(await page(w.lee, 'bea')).not.toMatch(/Tarrow|At the forge|Learned to sail|Keeps bees|Hal Linden|1951/);
    // the entries are the account's own again
    const mine = `waiting ${sub}`;
    expect(Number((await w.t.db.query<{ n: number }>('SELECT count(*) AS n FROM fh.event WHERE person_id = $1', [mine]))[0].n)).toBe(2);
    expect(Number((await w.t.db.query<{ n: number }>('SELECT count(*) AS n FROM fh.media_person WHERE person_id = $1', [mine]))[0].n)).toBe(1);
  });
});

describe('what administrators see of it', () => {
  it('what members changed since they last looked: counted by change, newest first, for each administrator alone, and taken back', async () => {
    const w = await world();
    const news = async () => (await w.admin.get('/api/admin/changes/new')).body;
    expect(await news()).toEqual({ count: 0, seen: null });
    ok(await send(w, w.lee, CASES.fields as Case, 'gus'));
    w.t.advance(1000);
    ok(await send(w, w.lee, CASES['life-add'] as Case, 'gus'));
    await given(w, 'gus', { op: 'name-add', name: { kind: 'alias', full: 'Ned Voss' } });
    expect((await news()).count).toBe(2);
    const { changes } = (await w.admin.get('/api/admin/changes?members=1')).body;
    expect(changes[0]).toMatchObject({ table: 'event', member: true, canUndo: true });
    ok(await w.admin.post('/api/admin/changes/seen', { upTo: changes[0].id }));
    expect(await news()).toEqual({ count: 0, seen: changes[0].id });
    // (an older place in the log does not bring them back)
    ok(await w.admin.post('/api/admin/changes/seen', { upTo: changes[changes.length - 1].id }));
    expect((await news()).seen).toBe(changes[0].id);
    ok(await w.admin.post(`/api/admin/changes/${changes[0].id}/undo`, { reason: 'Another family' }));
    expect(await page(w.lee, 'gus')).not.toContain('Tarrow');
    for (const path of ['/api/admin/changes/new', '/api/admin/changes?members=1']) expect((await w.lee.get(path)).status).toBe(403);
  });

  it.each(['life-edit', 'life-remove', 'portrait', 'picture-add', 'picture-edit', 'picture-untag', 'picture-remove', 'journey-remove', 'service-remove', 'journey-edit'] as const)('%s can be taken back from the change log', async (op) => {
    const w = await world(), x = CASES[op] as Case;
    await x.before?.(w, 'gus');
    ok(await send(w, w.lee, x, 'gus'));
    expect(await shows(w, x, w.bea, 'gus')).toBe(true);
    const entry = (await w.admin.get('/api/admin/changes?members=1')).body.changes.find((c: { canUndo: boolean; table: string }) => c.canUndo && c.table !== 'source');
    ok(await w.admin.post(`/api/admin/changes/${entry.id}/undo`, { reason: 'Not so' }));
    expect(await shows(w, x, w.bea, 'gus')).toBe(false);
  });
});
