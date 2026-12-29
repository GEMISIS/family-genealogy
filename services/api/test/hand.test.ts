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

function raw(): RawData {
  const base = fixtureRaw();
  const service = (id: string, person_id: string, person_name: string) => ({ service_id: id, person_id, person_name, conflict: 'Cold War and later', unit: 'Signals', rank: 'Corporal', from: '1994', to: '1996', grade: 'confirmed', order: 1, src: [1], battles: [{ battle: 'Harwell exercise', battle_name: 'Harwell exercise', presence: 'present', outcome: 'unharmed', grade: 'probable' }] });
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
  w.t.app.deps.profileEdits.submitSet(user, id, { summary: 'What the register says', changes: [{ op: await x.op(w, id), sources: register }] }, { via: 'mcp', ...(user.assistantChanges ? { asMember: true } : {}) });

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
    ['a person on their own', (c) => c.post('/api/people', { name: 'Hal Linden', sources: register }), async (c) => (await c.get('/api/namesakes?name=Hal%20Linden')).body.candidates.length === 1],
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

  it('words for an administrator are still that: nothing in them applies by itself', async () => {
    const w = await world();
    const sent = ok(await w.lee.post('/api/suggestions', { personId: 'gus', kind: 'correction', summary: 'The mill was in Tarrow', details: 'So my mother said.', sources: goodSources })).body.suggestion;
    expect(sent.status).toBe('pending');
    expect((await w.admin.get('/api/admin/suggestions')).body.suggestions.map((s: { id: string }) => s.id)).toEqual([sent.id]);
    // and on another page they are not for somebody nobody has confirmed
    expect((await w.bea.post('/api/suggestions', { personId: 'gus', kind: 'correction', summary: 'The mill was in Tarrow', details: 'So my mother said.', sources: goodSources })).body.error).toBe('link_unconfirmed');
  });
});
