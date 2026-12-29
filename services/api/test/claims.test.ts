/**
 * "Yes, this is me": whoever joined by invitation is let in at once as the person they say they are, and an administrator
 * says afterwards whether that is right: it is, they are someone else (in the record, or added to it), or it is not them.
 * What they had added and nobody approved goes with them each time. (An account an administrator has said no to, and
 * somebody who is not in the tree, wait: waiting-setup.test.ts.)
 */
import { describe, expect, it } from 'vitest';
import { createGroupInvite } from '../src/core/invites';
import { holdPlace, placeOfAccount, requestId } from '../src/core/waiting';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, goodSources, inviteFor, makeApp, signIn, signInAdmin, signUpRelative, uploadFile } from './fixtures';

const ok = <T extends { status: number; body: unknown }>(r: T): T => {
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBeLessThan(300);
  return r;
};
type Mode = 'approve-first' | 'at-once';
async function join(t: TestApp, email = 'rowan@family.test'): Promise<{ c: Client; sub: string }> {
  const { code } = await createGroupInvite(t.db, { label: 'Alder cousins', expiresDays: 7, maxUses: 5 }, 'fixture-admin', t.now());
  const c = new Client(t.app);
  ok(await c.post('/api/auth/register', { email, password: PASSWORD, givenName: 'Rowan', familyName: 'Linden', inviteCode: code }));
  ok(await c.post('/api/auth/confirm', { email, code: t.auth.lastCode(email), password: PASSWORD }));
  ok(await signIn(t, c, email));
  return { c, sub: (await c.get('/api/me')).body.user.sub as string };
}
async function world(mode: Mode = 'approve-first') {
  const t = makeApp({ memberChanges: mode });
  const admin = await signInAdmin(t);
  return { t, admin, ...(await join(t)) };
}
type World = Awaited<ReturnType<typeof world>>;
const find = async (c: Client, name = 'Bea Alder', born = '1975') => (await c.post('/api/setup/identity/search', { name, born })).body.candidates as { ref: string }[];
const claim = async (c: Client) => c.post('/api/setup/identity/claim', { ref: (await find(c))[0].ref });
/** A home, an event and a picture. */
async function add(t: TestApp, c: Client) {
  const home = ok(await c.post('/api/me/story/events', { kind: 'residence', place: 'Millbrook, England', fromYear: 1990 })).body.event;
  const event = ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill', date: '1995' })).body.event;
  const picture = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), profile: true, caption: 'At the shore' })).body.picture;
  return { home, event, picture };
}
/** The claim that waits, with all of that on a provisional person, as the site kept it while an administrator had to approve first. */
async function oldClaim({ t, c, sub }: World, personId = 'bea') {
  const at = new Date(t.now()).toISOString(), id = requestId(t.now());
  await t.db.tx(async (q) => {
    await q.execute("INSERT INTO fh.identity_request (id, account_id, status, details, person_id, created_at, updated_at) VALUES ($1, $2, 'pending', $3, $4, $5, $5)", [id, sub, { claim: true, name: 'Bea Alder', born: '1975', typed: { name: 'Bea Alder', birthSurname: '', born: '1975', parents: '' } }, personId, at]);
    await holdPlace(q, sub, at);
  });
  await t.app.deps.setup.notify({ type: 'identity-claim', accountId: sub, personId, refId: id });
  for (const step of ['details', 'picture', 'life']) ok(await c.post('/api/setup/step', { step, action: 'done' }));
  const added = await add(t, c);
  expect(await count(t, 'fh.event WHERE person_id = $1', [placeOfAccount(sub)])).toBe(2);
  return { id, ...added };
}
const one = async (t: TestApp, sql: string, params: unknown[] = []) => (await t.db.query<Record<string, unknown>>(sql, params))[0];
const count = async (t: TestApp, from: string, params: unknown[] = []) => Number((await one(t, `SELECT count(*) AS n FROM ${from}`, params)).n);
const account = (t: TestApp, sub: string) => one(t, 'SELECT person_id, link_state, status, identity_settled_at IS NOT NULL AS settled, setup_state, research_consent FROM fh.account WHERE id = $1', [sub]);
const identity = async (admin: Client) => (await admin.get('/api/admin/identity')).body;
const noticesOf = async (admin: Client, sub: string) => (await admin.get('/api/admin/notices')).body.notices.filter((n: { accountId: string }) => n.accountId === sub).map((n: { type: string }) => n.type).sort();
const link = (admin: Client, sub: string, body: unknown) => admin.post(`/api/admin/users/${sub}/link`, body);
const contributions = async (admin: Client) => (await admin.get('/api/admin/contributions')).body.contributions;
const cousin = async (t: TestApp) => signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
const seen = async (c: Client, id: string) => JSON.stringify([(await c.get(`/api/people/${id}/life`)).body, (await c.get(`/api/people/${id}`)).body]);
/** Every entry of theirs is on this person, once, and nothing is left on a provisional one unless that is where it is. */
async function allOn(t: TestApp, sub: string, personId: string, review: 'pending' | 'approved' = 'pending', n = { events: 2, pictures: 1 }): Promise<void> {
  expect(await count(t, 'fh.event WHERE contributed_by = $1 AND person_id = $2 AND review = $3', [sub, personId, review])).toBe(n.events);
  expect(await count(t, 'fh.media WHERE contributed_by = $1 AND review = $2', [sub, review])).toBe(n.pictures);
  expect(await count(t, 'fh.event WHERE contributed_by = $1', [sub])).toBe(n.events);
  expect(await count(t, 'fh.media_person WHERE person_id = $2 AND media_id IN (SELECT id FROM fh.media WHERE contributed_by = $1)', [sub, personId])).toBe(n.pictures);
  if (personId !== placeOfAccount(sub)) expect(await count(t, "fh.person WHERE id LIKE 'waiting%'")).toBe(0);
}

describe('somebody who joined with a group link and says "this is me"', () => {
  it('is in at once, as that person: the setup goes on with the record open, and the administrators are told once', async () => {
    const { t, admin, c, sub } = await world();
    expect((await c.get('/api/setup')).body.identity).toEqual({ mode: 'find', mayJoin: true });
    expect(ok(await claim(c)).body).toMatchObject({ settled: true, state: 'details', identity: { mode: 'settled' } });
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: 'bea', linkStatus: 'pending', settled: true });
    for (const path of ['/api/index', '/api/people/bea', '/api/people/gus', '/api/home']) expect((await c.get(path)).status, path).toBe(200);
    for (const [step, next] of [['details', 'research'], ['picture', 'life'], ['life', 'done']]) {
      expect(ok(await c.post('/api/setup/step', { step, action: 'done' })).body.state).toBe(next);
      if (next === 'research') ok(await c.post('/api/setup/research', { consent: true }));
    }
    expect(await noticesOf(admin, sub)).toEqual(['identity-self-confirmed']);
    const { selfConfirmed, requests } = await identity(admin);
    expect(requests).toEqual([]);
    expect(selfConfirmed).toEqual([expect.objectContaining({ sub, email: 'rowan@family.test', personId: 'bea', personName: 'Bea Alder', birthYear: 1975, added: { homes: 0, events: 0, pictures: 0, onPage: 0, waiting: 0 }, details: expect.objectContaining({ name: 'Rowan Linden', born: '1975' }) })]);
    expect((await admin.get('/api/admin/audit')).body.entries.map((e: { action: string }) => e.action)).toContain('identity-self-confirmed');
    // whether they are in is not said of a claim that waits: the list of the invite says they said it themselves
    expect((await admin.get('/api/admin/invites')).body.invites[0].joined[0]).toMatchObject({ personId: 'bea', unconfirmed: true, claimPersonId: null });
    // their yes to research opens nothing before an administrator has said yes to them
    expect(await t.app.deps.profiles.consents()).toEqual([]);
    ok(await link(admin, sub, { confirm: true, personId: 'bea' }));
    expect((await t.app.deps.profiles.consents()).map((x) => x.personId)).toEqual(['bea']);
    expect((await admin.get('/api/admin/invites')).body.invites[0].joined[0]).not.toHaveProperty('unconfirmed', true);
  });

  it('cannot be a person who has an account, nor one who is hidden; and is not told whose the account is', async () => {
    const { t, admin, c } = await world();
    const [bea] = await find(c);
    await signUpRelative(t, await inviteFor(t, 'bea'), 'realbea@family.test', 'Bea', 'Alder');
    const r = await c.post('/api/setup/identity/claim', { ref: bea.ref });
    expect(r).toMatchObject({ status: 409, body: { error: 'person_taken' } });
    expect(JSON.stringify(r.body)).not.toContain('realbea');
    const [lee] = await find(c, 'Lee Alder', '1980');
    ok(await admin.post('/api/admin/hide', { kind: 'person', id: 'lee', reason: 'Asked for it' }));
    expect((await c.post('/api/setup/identity/claim', { ref: lee.ref })).body.error).toBe('invalid_choice');
    expect((await c.get('/api/index')).body.error).toBe('unlinked');
  });

  it('two who say they are the same person at the same moment: one is, the other searches again', async () => {
    const { t, c } = await world();
    const other = await join(t, 'val@family.test');
    const refs = [(await find(c))[0].ref, (await find(other.c))[0].ref];
    const both = await Promise.all([c.post('/api/setup/identity/claim', { ref: refs[0] }), other.c.post('/api/setup/identity/claim', { ref: refs[1] })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await count(t, "fh.account WHERE person_id = 'bea'")).toBe(1);
  });

  it('the same goes for somebody invited as one person who says that is not them', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const c = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder', { confirmIdentity: false });
    ok(await c.post('/api/setup/identity', { confirm: false }));
    expect((await c.get('/api/setup')).body.identity).toEqual({ mode: 'find', mayJoin: true });
    // (a living relative with no birth year on record is not offered to them: the name alone would say who is living)
    expect(await find(c, 'Uma Alder', '1980')).toEqual([]);
    expect(ok(await claim(c)).body).toMatchObject({ settled: true });
    expect((await c.get('/api/index')).status).toBe(200);
    expect((await identity(admin)).selfConfirmed).toHaveLength(1);
  });
});

describe('before an administrator has looked', () => {
  it('approve-first: what they add or change about that person is seen by nobody else', async () => {
    for (const mode of ['approve-first'] as const) {
      const { t, admin, c, sub } = await world(mode);
      const lee = await cousin(t);
      ok(await claim(c));
      const { home, picture } = await add(t, c);
      expect([home.review, picture.review], mode).toEqual(['pending', 'pending']);
      const before = await seen(lee, 'bea');
      expect(before).not.toMatch(/Millbrook|mill|shore/);
      const register = [{ kind: 'link', title: 'Parish register', url: 'https://example.org/register/12' }];
      const born = (await c.get('/api/people/bea/profile')).body.born.value;
      for (const op of [
        { op: 'fields', fields: { about: 'Keeps bees.' }, was: { about: null } },
        { op: 'fields', fields: { born: { ...born, d: '3 May 1975' } }, was: { born } },
        { op: 'life-add', item: { type: 'home', place: 'Tarrow, England', fromYear: 2001 } },
        { op: 'connection-add', relation: 'child', other: { newPerson: { name: 'Sam Linden' } } },
      ]) {
        const r = await c.post('/api/people/bea/profile/changes', { op, sources: op.op === 'fields' && 'about' in (op.fields ?? {}) ? [{ kind: 'self' }] : register });
        expect([r.status, r.body.applied], `${JSON.stringify(op)} ${JSON.stringify(r.body).slice(0, 200)}`).toEqual([202, false]);
      }
      // other people, and other pages: not at all
      expect((await c.post('/api/people', { name: 'Sam Linden', sources: goodSources })).status).toBeGreaterThanOrEqual(400);
      expect((await c.post('/api/people/gus/profile/changes', { op: { op: 'fields', fields: { about: 'x' }, was: { about: null } }, sources: [{ kind: 'self' }] })).body.error).toBe('link_unconfirmed');
      expect((await c.get('/api/me/approvals')).body).toMatchObject({ count: 0 });
      expect(await seen(lee, 'bea')).toBe(before);
      expect(await count(t, "fh.suggestion WHERE author_id = $1 AND status <> 'pending'", [sub])).toBe(0);
      expect((await contributions(admin))[0]).toMatchObject({ personId: 'bea', by: { sub } });
    }
  });
});

describe('an administrator says', () => {
  it('"Yes, that is them": the link is theirs, and what they added stays in the queue', async () => {
    const { t, admin, c, sub } = await world();
    ok(await claim(c));
    await add(t, c);
    expect(await noticesOf(admin, sub)).toEqual(['contribution', 'identity-self-confirmed']);
    expect(ok(await link(admin, sub, { confirm: true, personId: 'bea' })).body).toEqual({ ok: true, personId: 'bea', linkStatus: 'confirmed' });
    expect(await noticesOf(admin, sub)).toEqual(['contribution']);
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: 'bea', linkStatus: 'confirmed', settled: true });
    await allOn(t, sub, 'bea');
    expect(await contributions(admin)).toHaveLength(1);
    expect((await identity(admin)).selfConfirmed).toEqual([]);
    // pressed on a page that is older than that, the others change nothing
    for (const body of [{ unlink: true, personId: 'bea', unconfirmed: true }, { set: 'lee', from: 'bea', unconfirmed: true }, { add: { person: { name: 'Rowan Linden' } }, personId: 'bea' }]) expect((await link(admin, sub, body)).body.error, JSON.stringify(body)).toBe('link_changed');
    expect((await account(t, sub)).person_id).toBe('bea');
    expect(await count(t, "fh.person WHERE display_name = 'Rowan Linden'")).toBe(0);
  });

  it('"They are someone else", in the tree: all that nobody approved moves, what was approved stays and is counted', async () => {
    const { t, admin, c, sub } = await world();
    const lee = await cousin(t);
    ok(await claim(c));
    ok(await c.post('/api/setup/step', { step: 'details', action: 'done' }));
    ok(await c.post('/api/setup/research', { consent: true }));
    const { home, event, picture } = await add(t, c);
    // one is approved, one is turned down, one waits; and a change to the page is asked for
    const [item] = await contributions(admin);
    ok(await admin.post(`/api/admin/contributions/${item.id}/decision`, { decision: 'approve', events: [home.id], pictures: [] }));
    ok(await admin.post(`/api/admin/contributions/${item.id}/decision`, { decision: 'decline', events: [event.id], pictures: [] }));
    ok(await c.post('/api/people/bea/profile/changes', { op: { op: 'fields', fields: { about: 'Keeps bees.' }, was: { about: null } }, sources: [{ kind: 'self' }] }));
    expect((await identity(admin)).selfConfirmed[0].added).toEqual({ homes: 1, events: 1, pictures: 1, onPage: 1, waiting: 1 });

    expect(ok(await link(admin, sub, { set: 'uma', from: 'bea', unconfirmed: true })).body).toEqual({ ok: true, personId: 'uma', linkStatus: 'confirmed', left: { personId: 'bea', onPage: 1, changes: 1 } });
    expect(await seen(lee, 'bea')).toContain('Millbrook');
    // what was turned down goes with them, turned down still
    expect(await one(t, 'SELECT e.person_id, e.review, c.status FROM fh.event e JOIN fh.contribution c ON c.id = e.contribution_id WHERE e.id = $1', [event.id])).toEqual({ person_id: 'uma', review: 'pending', status: 'declined' });
    expect(await one(t, 'SELECT person_id FROM fh.media_person WHERE media_id = $1', [picture.id])).toEqual({ person_id: 'uma' });
    expect(await count(t, "fh.person WHERE id LIKE 'waiting%'")).toBe(0);
    const [moved, ...rest] = await contributions(admin);
    expect(rest).toEqual([]);
    expect(moved).toMatchObject({ personId: 'uma', events: [], pictures: [{ id: picture.id }] });
    expect((await admin.get('/api/admin/contributions?status=declined')).body.contributions).toEqual([expect.objectContaining({ personId: 'uma', events: [expect.objectContaining({ id: event.id })] })]);
    // they are asked once whether that is them; the steps they had done and their answer stay
    expect((await c.get('/api/setup')).body).toMatchObject({ settled: false, identity: { mode: 'confirm', person: { name: 'Uma Alder' } } });
    expect(ok(await c.post('/api/setup/identity', { confirm: true })).body).toMatchObject({ settled: true, state: 'picture' });
    expect((await t.app.deps.profiles.consents()).map((x) => x.personId)).toEqual(['uma']);
    expect(await noticesOf(admin, sub)).toEqual(['contribution']);
  });

  it('"They are someone else", and they say that is not them either: they have it all again, and link themselves to nobody', async () => {
    const { t, admin, c, sub } = await world();
    ok(await claim(c));
    await add(t, c);
    const early = await t.app.deps.kv.get(`IDFIND#${sub}`, 'META');
    expect(early).toBeNull();
    ok(await link(admin, sub, { set: 'uma', from: 'bea', unconfirmed: true }));
    ok(await c.post('/api/setup/identity', { confirm: false }));
    await allOn(t, sub, placeOfAccount(sub));
    expect((await c.get('/api/setup')).body.identity).toMatchObject({ mode: 'find', askOnly: true, added: { homes: 1, events: 1, pictures: 1 }, lastRequest: { status: 'declined', kind: 'claim', details: { name: 'Bea Alder' } } });
    expect((await c.post('/api/setup/identity/search', { name: 'Lee Alder', born: '1980' })).body.error).toBe('ask_administrator');
    // the entries are in no queue, and nothing says that they are
    expect(await noticesOf(admin, sub)).toEqual(['identity-declined']);
  });

  it('"They are someone else", not in the tree: added with one tap, and the record stays open to them', async () => {
    const { t, admin, c, sub } = await world();
    ok(await claim(c));
    await add(t, c);
    const people = await count(t, 'fh.person');
    // somebody of that name is there: not without a yes
    expect(await link(admin, sub, { add: { person: { name: 'Bea Alder' } }, personId: 'bea' })).toMatchObject({ status: 409, body: { error: 'namesake_exists', candidates: [expect.objectContaining({ personId: 'bea' })] } });
    expect(await count(t, 'fh.person')).toBe(people);
    const made = ok(await link(admin, sub, { add: { person: { name: 'Rowan Linden', born: { d: '1976' } }, parents: ['hal'] }, personId: 'bea' })).body;
    expect(made).toEqual({ ok: true, personId: 'rowan-linden', linkStatus: 'confirmed', left: { personId: 'bea', onPage: 0, changes: 0 } });
    expect(await count(t, 'fh.person')).toBe(people + 1);
    await allOn(t, sub, 'rowan-linden');
    await c.post('/api/auth/refresh');
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: 'rowan-linden', linkStatus: 'confirmed', settled: true });
    expect((await c.get('/api/people/rowan-linden')).body.person).toMatchObject({ parents: ['hal'] });
    // Bea is free for whoever she is
    ok(await admin.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 }));
  });

  it('"Not them": the record closes, they are told and asked who they are, and nothing they entered is lost', async () => {
    const { t, admin, c, sub } = await world();
    const lee = await cousin(t);
    ok(await claim(c));
    ok(await c.post('/api/setup/step', { step: 'details', action: 'done' }));
    ok(await c.post('/api/setup/research', { consent: true }));
    await add(t, c);
    const { token } = ok(await c.post('/api/me/tokens', { label: 'a tool' })).body;
    expect(ok(await link(admin, sub, { unlink: true, personId: 'bea', unconfirmed: true })).body).toEqual({ ok: true, personId: null, linkStatus: 'none', left: { personId: 'bea', onPage: 0, changes: 0 } });
    expect(await t.app.deps.tokens.verifyBearer(token)).toBeNull();
    await c.post('/api/auth/refresh');
    for (const path of ['/api/index', '/api/people/bea', '/api/stories']) expect((await c.get(path)).body.error, path).toBe('unlinked');
    await allOn(t, sub, placeOfAccount(sub));
    // where they were in the setup, and what they had answered, is as it was
    const told = (await c.get('/api/setup')).body;
    expect(told).toMatchObject({ settled: false, state: 'picture', identity: { mode: 'waiting', added: { homes: 1, events: 1, pictures: 1 }, request: { kind: 'request', details: { name: 'Rowan Linden', born: '1975', relation: '', notThem: { name: 'Bea Alder' } } } } });
    expect(await account(t, sub)).toMatchObject({ person_id: null, status: 'unlinked', research_consent: true });
    expect(await t.app.deps.profiles.consents()).toEqual([]);
    // nobody sees the entries, on any page or in the queue
    expect(await contributions(admin)).toEqual([]);
    expect(await seen(lee, 'bea')).not.toMatch(/Millbrook|mill|shore/);
    expect(await noticesOf(admin, sub)).toEqual(['identity-request']);
    // they go on adding, say how they are related, and cannot link themselves again
    ok(await c.post('/api/me/story/events', { kind: 'other', text: 'Moved to Dunmere' }));
    expect((await c.post('/api/setup/identity/search', { name: 'Bea Alder', born: '1975' })).body.error).toBe('ask_administrator');
    ok(await c.post('/api/setup/identity/request', { name: 'Rowan Linden', relation: 'A daughter of Hal' }));
    const { requests } = await identity(admin);
    expect(requests).toEqual([expect.objectContaining({ sub, kind: 'request', added: { homes: 1, events: 2, pictures: 1 } })]);
    ok(await admin.post(`/api/admin/identity/requests/${requests[0].id}/decision`, { decision: 'approve', person: { name: 'Rowan Linden' } }));
    await allOn(t, sub, 'rowan-linden', 'pending', { events: 3, pictures: 1 });
    expect((await c.get('/api/index')).status).toBe(200);
  });

  it('two of these at once end in one consistent state', async () => {
    const say = { yes: { confirm: true, personId: 'bea' }, other: { set: 'uma', from: 'bea', unconfirmed: true }, added: { add: { person: { name: 'Rowan Linden' } }, personId: 'bea' }, no: { unlink: true, personId: 'bea', unconfirmed: true } } as const;
    const pairs = [['yes', 'no'], ['no', 'no'], ['other', 'no'], ['added', 'no'], ['no', 'added'], ['added', 'other'], ['added', 'added'], ['yes', 'added']] as const;
    for (const [a, b] of pairs) {
      const { t, admin, c, sub } = await world();
      ok(await claim(c));
      await add(t, c);
      const both = await Promise.all([link(admin, sub, say[a]), link(admin, sub, say[b])]);
      expect(both.filter((r) => r.status === 200).length, `${a} ${b}`).toBe(1);
      const now = await account(t, sub);
      await allOn(t, sub, (now.person_id as string | null) ?? placeOfAccount(sub));
      // nobody is left in the record of an attempt that came second
      expect(await count(t, "fh.person WHERE display_name = 'Rowan Linden'"), `${a} ${b}`).toBe(now.person_id === 'rowan-linden' ? 1 : 0);
      expect(await count(t, "fh.identity_request WHERE account_id = $1 AND status = 'pending'", [sub])).toBe(now.person_id === null ? 1 : 0);
    }
  });

  it('should the last step of it fail, none of it is done', async () => {
    for (const body of [{ set: 'uma', from: 'bea', unconfirmed: true }, { add: { person: { name: 'Rowan Linden' } }, personId: 'bea' }, { unlink: true, personId: 'bea', unconfirmed: true }]) {
      const { t, admin, c, sub } = await world();
      ok(await claim(c));
      await add(t, c);
      const people = await count(t, 'fh.person');
      // a claim cannot be declined just now: one of the last things each of them writes
      await t.db.execute("ALTER TABLE fh.identity_request ADD CONSTRAINT no_more CHECK (status <> 'declined')");
      expect((await link(admin, sub, body)).status, JSON.stringify(body)).toBe(500);
      expect(await account(t, sub)).toMatchObject({ person_id: 'bea', link_state: 'self-confirmed', settled: true });
      await allOn(t, sub, 'bea');
      expect(await count(t, 'fh.person')).toBe(people);
      expect((await c.get('/api/index')).status).toBe(200);
    }
  });
});

describe('an account an administrator has said no to', () => {
  it('does not link itself again: not by a choice it was offered before, nor after saying no to whom it was put on', async () => {
    const { t, admin, c, sub } = await world();
    ok(await claim(c));
    ok(await link(admin, sub, { unlink: true, personId: 'bea', unconfirmed: true }));
    await c.post('/api/auth/refresh');
    // a handle from before, as if it had been kept
    await t.kv.put({ pk: `IDFIND#${sub}`, sk: 'META', type: 'identity-candidates', refs: { early: 'bea' }, ttl: Math.floor(t.now() / 1000) + 900 });
    expect((await c.post('/api/setup/identity/claim', { ref: 'early' })).body.error).toBe('already_requested');
    // put on somebody by an administrator, who is not them either
    ok(await link(admin, sub, { set: 'uma' }));
    ok(await c.post('/api/setup/identity', { confirm: false }));
    await t.kv.put({ pk: `IDFIND#${sub}`, sk: 'META', type: 'identity-candidates', refs: { early: 'bea' }, ttl: Math.floor(t.now() / 1000) + 900 });
    const held = ok(await c.post('/api/setup/identity/claim', { ref: 'early' })).body;
    expect(held).toMatchObject({ settled: false, identity: { mode: 'waiting', request: { kind: 'claim' } } });
    // … and asking where they stand does not open it, however often
    for (let i = 0; i < 2; i++) expect((await c.get('/api/setup')).body).toMatchObject({ settled: false, identity: { mode: 'waiting', request: { kind: 'claim' } } });
    expect((await c.get('/api/index')).body.error).toBe('unlinked');
    // an administrator may approve it as it stands
    ok(await admin.post(`/api/admin/identity/requests/${(await identity(admin)).requests[0].id}/decision`, { decision: 'approve' }));
    expect((await c.get('/api/index')).status).toBe(200);
  });

  it('taken off a person whom an administrator had confirmed, it is the same, whoever it is put on in between', async () => {
    for (const how of ['unlinked', 'moved'] as const) {
      const t = makeApp();
      const admin = await signInAdmin(t);
      const c = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
      const sub = (await c.get('/api/me')).body.user.sub as string;
      if (how === 'unlinked') ok(await link(admin, sub, { unlink: true }));
      ok(await link(admin, sub, { set: 'uma' }));
      await c.post('/api/auth/refresh');
      ok(await c.post('/api/setup/identity', { confirm: false }));
      expect((await c.get('/api/setup')).body.identity, how).toMatchObject({ mode: 'find', askOnly: true, approvalFirst: true });
    }
  });
});

describe('a claim that waits from before', () => {
  it('is opened when its member next asks: linked to whom they named, with all they had added, and told as what it is', async () => {
    const w = await world('at-once');
    const { t, admin, c, sub } = w;
    const lee = await cousin(t);
    const { id } = await oldClaim(w);
    ok(await c.post('/api/setup/research', { consent: true }));
    expect(await noticesOf(admin, sub)).toEqual(['identity-claim']);
    const now = ok(await c.get('/api/setup')).body;
    expect(now).toMatchObject({ settled: true, state: 'done', identity: { mode: 'settled' } });
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: 'bea', linkStatus: 'pending', settled: true, setup: 'done' });
    expect((await c.get('/api/index')).status).toBe(200);
    await allOn(t, sub, 'bea', 'approved');
    expect((await c.get('/api/me/story')).body.pictures[0]).toMatchObject({ profile: true, people: ['bea'] });
    for (const words of ['Millbrook', 'Began at the mill', 'At the shore']) expect(await seen(lee, 'bea')).toContain(words);
    // answered by its member, not by an administrator
    expect(await one(t, 'SELECT status, decided_by, person_id FROM fh.identity_request WHERE id = $1', [id])).toEqual({ status: 'approved', decided_by: sub, person_id: 'bea' });
    expect(await identity(admin)).toMatchObject({ requests: [], total: 0, selfConfirmed: [{ sub, personId: 'bea', added: { homes: 1, events: 1, pictures: 1, onPage: 3, waiting: 0 } }] });
    expect(await noticesOf(admin, sub)).toEqual(['identity-self-confirmed']);
    expect(await contributions(admin)).toEqual([]);
    expect(await count(t, "fh.change_log WHERE action = 'identity-self-confirmed' AND row_id = $1", [sub])).toBe(1);
    // and an administrator's "Not them" gives all of it back, as of any other
    ok(await link(admin, sub, { unlink: true, personId: 'bea', unconfirmed: true }));
    await allOn(t, sub, placeOfAccount(sub));
  });

  it('asked for several times at once, or as an administrator decides it, it is carried out once', async () => {
    for (const decision of [null, 'approve', 'decline'] as const) {
      const w = await world();
      const { t, admin, c, sub } = w;
      const { id } = await oldClaim(w);
      const all = await Promise.all([c.get('/api/setup'), ...(decision ? [admin.post(`/api/admin/identity/requests/${id}/decision`, { decision })] : [c.get('/api/setup')]), c.get('/api/setup')]);
      for (const r of all) expect([200, 409], JSON.stringify(r.body)).toContain(r.status);
      const now = await account(t, sub);
      if (decision !== 'decline') expect(now.person_id).toBe('bea');
      await allOn(t, sub, (now.person_id as string | null) ?? placeOfAccount(sub));
      expect(await count(t, 'fh.identity_request WHERE account_id = $1 AND status = $2', [sub, 'pending'])).toBe(now.person_id === null ? 1 : 0);
      expect(await count(t, "fh.change_log WHERE action IN ('identity-self-confirmed', 'identity-request-approved', 'identity-request-declined') AND row_id = $1", [sub])).toBe(1);
    }
  });

  it('an administrator who approves it before its member is back links them, confirmed', async () => {
    const w = await world();
    const { id } = await oldClaim(w);
    expect(ok(await w.admin.post(`/api/admin/identity/requests/${id}/decision`, { decision: 'approve' })).body).toMatchObject({ personId: 'bea', settled: true });
    expect((await w.c.get('/api/setup')).body).toMatchObject({ settled: true, state: 'research' });
    expect(await account(w.t, w.sub)).toMatchObject({ link_state: 'confirmed' });
    await allOn(w.t, w.sub, 'bea');
  });

  it('for somebody who has an account by now, or is hidden: they are told, search again, and have lost nothing', async () => {
    for (const fell of ['taken', 'gone'] as const) {
      const w = await world();
      const { t, admin, c, sub } = w;
      await oldClaim(w);
      if (fell === 'taken') await signUpRelative(t, await inviteFor(t, 'bea'), 'realbea@family.test', 'Bea', 'Alder');
      else ok(await admin.post('/api/admin/hide', { kind: 'person', id: 'bea', reason: 'Asked for it' }));
      const now = ok(await c.get('/api/setup')).body;
      expect(now).toMatchObject({ settled: false, identity: { mode: 'find', added: { homes: 1, events: 1, pictures: 1 }, lastRequest: { kind: 'claim', status: 'declined', details: { name: 'Bea Alder', fell } } } });
      // nobody has said no to them: they may look again, and be somebody else
      expect(now.identity.askOnly).toBeUndefined();
      expect(JSON.stringify(now)).not.toContain('realbea');
      expect((await identity(admin)).requests).toEqual([]);
      expect(await noticesOf(admin, sub)).toEqual([]);
      await admin.patch('/api/admin/people/lee', { fields: { born: { d: '1980' } } });
      ok(await c.post('/api/setup/identity/claim', { ref: (await find(c, 'Lee Alder', '1980'))[0].ref }));
      await allOn(t, sub, 'lee');
      expect((await c.get('/api/setup')).body.state).toBe('research');
    }
  });

  it('should opening it fail, the member still has their page, and it goes on waiting', async () => {
    const w = await world();
    await oldClaim(w);
    await w.t.db.execute("ALTER TABLE fh.change_log ADD CONSTRAINT no_more CHECK (action <> 'identity-self-confirmed')");
    expect(ok(await w.c.get('/api/setup')).body).toMatchObject({ settled: false, identity: { mode: 'waiting', added: { homes: 1 } } });
    await allOn(w.t, w.sub, placeOfAccount(w.sub));
    await w.t.db.execute('ALTER TABLE fh.change_log DROP CONSTRAINT no_more');
    expect(ok(await w.c.get('/api/setup')).body).toMatchObject({ settled: true });
  });
});

it('nothing in the log says whom they said they were, or what they typed', async () => {
  const w = await world();
  await oldClaim(w);
  ok(await w.c.get('/api/setup'));
  ok(await link(w.admin, w.sub, { unlink: true, personId: 'bea', unconfirmed: true }));
  const other = await join(w.t, 'val@family.test');
  ok(await claim(other.c));
  ok(await link(w.admin, other.sub, { add: { person: { name: 'Rowan Linden' } }, personId: 'bea' }));
  const lines = w.t.log.filter((l) => /^(identity|link)_/.test(l.event));
  expect(lines.map((l) => l.event)).toEqual(expect.arrayContaining(['identity_self_confirmed', 'link_removed', 'link_set']));
  expect(JSON.stringify(lines)).not.toMatch(/bea|alder|rowan|linden|1975|millbrook/i);
});
