/**
 * Waiting for an administrator stops nobody: somebody whom nobody in the tree matched, or whose claim has to wait, does
 * the whole setup about themselves meanwhile, and reads nothing of the family's record. What they add is on a
 * provisional person of their own (core/waiting.ts) until an administrator has said who they are.
 */
import { describe, expect, it } from 'vitest';
import { createGroupInvite, withdrawRegistration } from '../src/core/invites';
import { openBranchOf } from '../src/core/profile';
import { WAITING_LIMITS, holdPlace, placeOfAccount, requestId } from '../src/core/waiting';
import { TOOLS } from '../src/mcp/tools';
import { WAITING, routes } from '../src/router';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, inviteFor, makeApp, photo, signIn, signInAdmin, signUpRelative, uploadFile } from './fixtures';

const ok = <T extends { status: number; body: unknown }>(r: T): T => {
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBeLessThan(300);
  return r;
};
async function join(t: TestApp, email: string, givenName = 'Rowan', familyName = 'Linden'): Promise<{ c: Client; sub: string }> {
  const { code } = await createGroupInvite(t.db, { label: 'Alder cousins', expiresDays: 7, maxUses: 5 }, 'fixture-admin', t.now());
  const c = new Client(t.app);
  ok(await c.post('/api/auth/register', { email, password: PASSWORD, givenName, familyName, inviteCode: code }));
  ok(await c.post('/api/auth/confirm', { email, code: t.auth.lastCode(email), password: PASSWORD }));
  ok(await signIn(t, c, email));
  return { c, sub: (await c.get('/api/me')).body.user.sub as string };
}
/**
 * A claim that waits, as the site kept them while a group link's member had to be approved. (GET /api/setup would open it:
 * claims.test.ts. Here it goes on waiting, as does one of an account that an administrator has said no to.)
 */
async function claimBea(c: Client) {
  const { deps } = (c as unknown as { app: TestApp['app'] }).app;
  const { sub } = (await c.get('/api/me')).body.user;
  const at = new Date(deps.now()).toISOString();
  await deps.db.tx(async (q) => {
    await q.execute("INSERT INTO fh.identity_request (id, account_id, status, details, person_id, created_at, updated_at) VALUES ($1, $2, 'pending', $3, 'bea', $4, $4)", [requestId(deps.now()), sub, { claim: true, name: 'Bea Alder', born: '1975', typed: { name: 'Bea Alder', birthSurname: '', born: '1975', parents: 'Gus Alder' } }, at]);
    await holdPlace(q, sub, at);
  });
  return standing(c);
}
/** Where they stand, without opening the claim. */
async function standing(c: Client) {
  const { deps } = (c as unknown as { app: TestApp['app'] }).app;
  return deps.setup.status({ sub: (await c.get('/api/me')).body.user.sub, isAdmin: false } as never);
}
const steps = (s: { steps: { id: string; status: string }[] }) => s.steps.map((x) => x.status);

/** Steps 2 to 5, as the pages do them: a name, an answer, a portrait, a home, an event and another picture. */
async function fillIn(t: TestApp, c: Client) {
  ok(await c.patch('/api/me', { givenName: 'Rowan', familyName: 'Linden', birthSurname: 'Voss' }));
  expect(ok(await c.post('/api/setup/step', { step: 'details', action: 'done' })).body.state).toBe('research');
  expect(ok(await c.post('/api/setup/research', { consent: true })).body).toMatchObject({ settled: false, state: 'picture' });
  const portrait = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), profile: true, takenDate: '2020', place: 'Harwell, England', crop: { x: 0, y: 0, size: 20 } })).body.picture;
  expect(portrait).toMatchObject({ profile: true, review: 'pending' });
  expect(ok(await c.post('/api/setup/step', { step: 'picture', action: 'done' })).body.state).toBe('life');
  const home = ok(await c.post('/api/me/story/events', { kind: 'residence', place: 'Millbrook, England', fromYear: 1990 })).body.event;
  const event = ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill', date: '1995' })).body.event;
  const other = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), caption: 'At the shore' })).body.picture;
  const done = ok(await c.post('/api/setup/step', { step: 'life', action: 'skip' })).body;
  expect(done).toMatchObject({ settled: false, state: 'done', identity: { mode: 'waiting', added: { homes: 1, events: 1, pictures: 2 } } });
  expect(steps(done)).toEqual(['done', 'done', 'done', 'done', 'skipped']);
  return { portrait, home, event, other };
}
const one = async (t: TestApp, sql: string, params: unknown[] = []) => (await t.db.query<Record<string, unknown>>(sql, params))[0];
const count = async (t: TestApp, from: string, params: unknown[] = []) => Number((await one(t, `SELECT count(*) AS n FROM ${from}`, params)).n);
const queue = async (admin: Client) => (await admin.get('/api/admin/identity')).body.requests;
/** (an administrator looks some time after it was sent) */
const later = async (t: TestApp, admin: Client, body: unknown) => {
  t.advance(1000);
  return ok(await decide(admin, (await queue(admin))[0].id, body));
};
const decide = (admin: Client, id: string, body: unknown) => admin.post(`/api/admin/identity/requests/${id}/decision`, body);
/** Nothing is left of a provisional person, and no entry hangs on one. */
async function noPlaceLeft(t: TestApp): Promise<void> {
  for (const from of ["fh.person WHERE hidden_by = 'waiting'", "fh.event WHERE person_id LIKE 'waiting%'", "fh.media_person WHERE person_id LIKE 'waiting%'", "fh.contribution WHERE person_id LIKE 'waiting%'"]) expect(await count(t, from), from).toBe(0);
}
async function world(email = 'rowan@family.test', memberChanges: 'at-once' | 'approve-first' = 'at-once') {
  const t = makeApp({ memberChanges });
  const admin = await signInAdmin(t);
  return { t, admin, ...(await join(t, email)) };
}
const files = async (t: TestApp, sub: string) => (await t.db.query<{ s3_key: string; avatar_s3_key: string }>('SELECT s3_key, avatar_s3_key FROM fh.media WHERE contributed_by = $1', [sub])).flatMap((m) => [m.s3_key, m.avatar_s3_key]);

describe('what somebody who waits can reach', () => {
  it('their setup and the routes named for it, and nothing else: every other route of a member is refused', async () => {
    const { t, c } = await world();
    const asked = async () => {
      const open: string[] = [];
      for (const r of routes) {
        if (r.access !== 'session') continue;
        const path = r.path.replace(':token', 'x').replace(/:\w+/g, 'gus');
        const res = await c.send(r.method, path, r.method === 'GET' ? undefined : {});
        if (res.status !== 403 || !['unlinked', 'identity_required'].includes(res.body?.error)) open.push(`${r.method} ${r.path}`);
      }
      return open;
    };
    const own = (x: string) => x === 'GET /api/me' || / \/api\/(setup|auth\/)/.test(x) || x.endsWith('/api/me/sign-out-everywhere');
    // (asking to sign out everywhere ends the session: it goes on the list by its rule, not by being asked)
    const all = routes.findIndex((r) => r.path === '/api/me/sign-out-everywhere');
    const [signOut] = (routes as unknown[]).splice(all, 1);
    try {
      // before they have said who they are, the routes of the later steps are closed as well
      expect((await asked()).filter((x) => !own(x))).toEqual([]);
      ok(await c.post('/api/setup/identity/request', { name: 'Rowan Linden', relation: 'A cousin of Bea' }));
      expect((await asked()).filter((x) => !own(x)).sort()).toEqual([...WAITING].sort());
    } finally {
      (routes as unknown[]).splice(all, 0, signOut);
    }
    for (const path of ['/api/index', '/api/meta', '/api/home', '/api/people?ids=bea', '/api/people/bea', '/api/people/bea/ancestors', '/api/pictures', '/api/stories', '/api/places', '/api/places/known', '/api/search?q=alder', '/api/media', '/api/media/file/abc123.jpg', '/api/namesakes?name=Bea%20Alder', '/api/shares', '/api/suggestions', '/api/journeys']) {
      expect(await c.get(path), path).toMatchObject({ status: 403, body: { error: 'unlinked' } });
    }
    // no key for an assistant, and none that was made before opens anything
    expect((await c.post('/api/me/tokens', { label: 'Agent' })).status).toBe(403);
    const sub = (await c.get('/api/me')).body.user.sub as string;
    const { token } = await t.app.deps.tokens.createPersonalToken(sub, 'Agent', { admin: false });
    for (const tool of TOOLS) {
      const r = await new Client(t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool.name, arguments: {} } }, { csrf: false, origin: null, cookies: false, headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' } });
      expect(r.status, tool.name).toBe(401);
    }
    // the consent page treats them as signed out
    expect((await c.get('/oauth/connections')).status).not.toBe(200);
  });

  it('pictures of themselves only: nobody else can be named, no document sent, no other picture opened', async () => {
    const { t, c } = await world();
    const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
    const theirs = ok(await lee.post('/api/me/story/pictures', { uploadId: await uploadFile(t, lee) })).body.picture.id as string;
    await claimBea(c);
    expect((await c.get(`/api/story/pictures/${theirs}/file`)).status).toBe(404);
    // somebody in the record and somebody who is not are answered alike
    for (const who of ['gus', 'nobody-at-all']) expect(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), people: [who] })).toMatchObject({ status: 403, body: { error: 'identity_required' } });
    expect((await c.post('/api/uploads', { name: 'scan.pdf', type: 'application/pdf', size: 10 })).body.error).toBe('invalid_upload');
    const mine = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), people: [] })).body.picture.id as string;
    expect((await c.get(`/api/story/pictures/${mine}/file`)).status).toBe(302);
    expect((await lee.get(`/api/story/pictures/${mine}/file`)).status).toBe(403);
  });

  it('no more than their allowance, and one notice for the administrators whatever they add', async () => {
    const { t, admin, c, sub } = await world();
    ok(await c.post('/api/setup/identity/request', { name: 'Rowan Linden', relation: 'A cousin of Bea' }));
    for (let i = 0; i < WAITING_LIMITS.entries; i++) ok(await c.post('/api/me/story/events', { kind: 'work', text: `Year ${i}` }));
    expect(await c.post('/api/me/story/events', { kind: 'work', text: 'One more' })).toMatchObject({ status: 429, body: { error: 'too_many' } });
    for (let i = 0; i < WAITING_LIMITS.pictures; i++) ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c) }));
    expect(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c) })).toMatchObject({ status: 429, body: { error: 'too_many' } });
    for (let i = WAITING_LIMITS.pictures + 1; i < WAITING_LIMITS.uploadsPerDay; i++) await uploadFile(t, c, {}, { send: false });
    expect((await c.post('/api/uploads', { name: 'a.jpg', type: 'image/jpeg', size: 10 })).body.error).toBe('too_many_uploads');
    expect((await admin.get('/api/admin/notices')).body.notices.filter((n: { accountId: string }) => n.accountId === sub)).toHaveLength(1);
    expect((await admin.get('/api/admin/contributions')).body.contributions).toEqual([]);
    // the towns they name are no places of the record
    ok(await c.del(`/api/me/story/events/${(await c.get('/api/me/story')).body.events[0].id}`));
    ok(await c.post('/api/me/story/events', { kind: 'residence', place: 'Tarrow, England' }));
    expect(await count(t, "fh.place WHERE name LIKE 'Tarrow%'")).toBe(0);
  });

  it('what they added is theirs to change and to take away', async () => {
    const { t, c } = await world();
    await claimBea(c);
    const { home, portrait, other } = await fillIn(t, c);
    const again = ok(await c.patch(`/api/me/story/events/${home.id}`, { place: 'Dunmere, England' })).body.event;
    expect(again).toMatchObject({ place: 'Dunmere, England', review: 'pending' });
    expect(ok(await c.patch(`/api/me/story/pictures/${other.id}`, { caption: 'At the pier', people: [], profile: true })).body.picture).toMatchObject({ caption: 'At the pier', profile: true });
    const old = await one(t, 'SELECT s3_key FROM fh.media WHERE id = $1', [portrait.id]);
    ok(await c.del(`/api/me/story/pictures/${portrait.id}`));
    expect(await t.blobs.head(String(old.s3_key))).toBeNull();
    const story = (await c.get('/api/me/story')).body;
    expect(story.pictures).toEqual([expect.objectContaining({ caption: 'At the pier', profile: true })]);
    expect(story.events.map((e: { place: string }) => e.place).sort()).toEqual(['', 'Dunmere, England']);
    expect(await count(t, "fh.change_log WHERE table_name IN ('event', 'media') AND actor = 'account'")).toBe(0);
  });
});

describe('an administrator says it is them', () => {
  it.each(['at-once', 'approve-first'] as const)('all of it is on the person they said they are, as a member\'s own entries are (%s), and the steps they did stay done', async (mode) => {
    const { t, admin, c, sub } = await world('rowan@family.test', mode);
    const held = await claimBea(c);
    expect(held).toMatchObject({ settled: false, state: 'details', identity: { mode: 'waiting', request: { kind: 'claim' } } });
    expect(steps(held)).toEqual(['done', 'current', 'todo', 'todo', 'todo']);
    const { portrait, home, event, other } = await fillIn(t, c);
    expect(await one(t, 'SELECT person_id FROM fh.event WHERE id = $1', [home.id])).toEqual({ person_id: placeOfAccount(sub) });
    const [request] = await queue(admin);
    expect(request).toMatchObject({ kind: 'claim', added: { homes: 1, events: 1, pictures: 2 } });
    expect(JSON.stringify(request)).not.toMatch(/Millbrook|mill|shore/);
    // consent given while they wait opens nothing yet
    expect(await t.app.deps.profiles.consents()).toEqual([]);

    const version = async () => Number((await one(t, 'SELECT version FROM fh.tree_version')).version);
    const before = await version();
    expect(ok(await decide(admin, request.id, { decision: 'approve' })).body).toMatchObject({ status: 'approved', personId: 'bea', settled: true });
    if (mode === 'at-once') expect(await version()).toBeGreaterThan(before);
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: 'bea', settled: true, setup: 'done', researchConsent: true, birthSurname: 'Voss' });
    expect((await t.app.deps.profiles.consents()).map((x) => x.personId)).toEqual(['bea']);
    const story = (await c.get('/api/me/story')).body;
    expect(story.personId).toBe('bea');
    expect(story.events.map((e: { id: string }) => e.id).sort()).toEqual([home.id, event.id].sort());
    expect(story.pictures.map((p: { id: string; profile: boolean; people: string[] }) => [p.id, p.profile, p.people]).sort()).toEqual([[portrait.id, true, ['bea']], [other.id, false, ['bea']]].sort());
    await noPlaceLeft(t);

    const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
    const life = async () => JSON.stringify((await lee.get('/api/people/bea/life')).body);
    const notices = async () => (await admin.get('/api/admin/notices')).body.notices.filter((n: { accountId: string }) => n.accountId === sub);
    // (nobody else is named in a picture of somebody who waits)
    expect(await count(t, "fh.media_person mp JOIN fh.media m ON m.id = mp.media_id WHERE m.contributed_by = $1 AND mp.person_id <> 'bea'", [sub])).toBe(0);
    expect(await count(t, "fh.place WHERE name LIKE 'Millbrook%'")).toBe(1);
    const lines = () => t.db.query<{ action: string; marked: boolean }>("SELECT action, (detail ->> 'member') = 'true' AS marked FROM fh.change_log WHERE table_name IN ('event', 'media') AND account_id = $1", [sub]);
    if (mode === 'at-once') {
      // the family sees all of it at once, and nothing is left for an administrator to approve
      for (const words of ['Millbrook', 'Began at the mill', 'At the shore']) expect(await life()).toContain(words);
      expect((await lee.get('/api/people/bea')).body.person.photo).toBeTruthy();
      expect((await lee.get(`/api/story/pictures/${portrait.id}/file`)).status).toBe(302);
      expect((await admin.get('/api/admin/contributions')).body.contributions).toEqual([]);
      expect(await notices()).toEqual([]);
      // the rows a member's own entry by hand has: decided by them, and marked as theirs in the log
      const made = await t.db.query<{ id: string; status: string; person_id: string; decided_by: string; decided: boolean }>('SELECT id, status, person_id, decided_by, decided_at IS NOT NULL AS decided FROM fh.contribution WHERE account_id = $1', [sub]);
      expect(made).toEqual([{ id: made[0].id, status: 'approved', person_id: 'bea', decided_by: sub, decided: true }]);
      for (const table of ['event', 'media']) expect(await count(t, `fh.${table} WHERE contributed_by = $1 AND review = 'approved' AND contribution_id = $2`, [sub, made[0].id]), table).toBe(2);
      expect(await lines()).toEqual(Array(4).fill({ action: 'create', marked: true }));
      const changed = (await admin.get('/api/admin/changes?members=1&table=event')).body.changes as { id: string; rowId: string; canUndo: boolean }[];
      expect(changed.map((x) => [x.rowId, x.canUndo]).sort()).toEqual([[home.id, true], [event.id, true]].sort());
      ok(await admin.post(`/api/admin/changes/${changed.find((x) => x.rowId === home.id)!.id}/undo`, { reason: 'Not so' }));
      expect(await life()).not.toContain('Millbrook');
      return;
    }
    // nobody else sees them before an administrator has looked: they are in the ordinary queue, and announced once
    expect(await life()).not.toContain('Millbrook');
    expect(await lines()).toEqual(Array(4).fill({ action: 'create', marked: null }));
    const [item] = (await admin.get('/api/admin/contributions')).body.contributions;
    expect(item).toMatchObject({ personId: 'bea', by: { sub } });
    expect([item.events.length, item.pictures.length]).toEqual([2, 2]);
    expect(await notices()).toEqual([expect.objectContaining({ type: 'contribution', refId: item.id, personId: 'bea' })]);
    ok(await admin.post(`/api/admin/contributions/${item.id}/decision`, { decision: 'approve', events: item.events.map((e: { id: string }) => e.id), pictures: item.pictures.map((p: { id: string }) => p.id) }));
    expect(await life()).toContain('Millbrook');
    expect((await lee.get(`/api/story/pictures/${portrait.id}/file`)).status).toBe(302);
  });

  it('the person has got an account meanwhile: it is refused, and nothing is lost', async () => {
    const { t, admin, c } = await world();
    await claimBea(c);
    await fillIn(t, c);
    await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    const [request] = await queue(admin);
    expect(await decide(admin, request.id, { decision: 'approve' })).toMatchObject({ status: 409, body: { error: 'person_taken' } });
    expect(await standing(c)).toMatchObject({ settled: false, state: 'done', identity: { mode: 'waiting', added: { homes: 1, events: 1, pictures: 2 } } });
    expect(await count(t, "fh.event WHERE person_id = 'bea' AND origin = 'self'")).toBe(0);
  });

  it('twice at once, or yes and no at once, ends in one state', async () => {
    for (const [a, b] of [['approve', 'approve'], ['approve', 'decline'], ['decline', 'approve']]) {
      const { t, admin, c, sub } = await world();
      await claimBea(c);
      await fillIn(t, c);
      const [request] = await queue(admin);
      const both = await Promise.all([decide(admin, request.id, { decision: a }), decide(admin, request.id, { decision: b })]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      const yes = both.find((r) => r.status === 200)!.body.status === 'approved';
      expect((await one(t, 'SELECT person_id FROM fh.account WHERE id = $1', [sub])).person_id).toBe(yes ? 'bea' : null);
      expect(await count(t, 'fh.event WHERE contributed_by = $1 AND person_id = $2', [sub, yes ? 'bea' : placeOfAccount(sub)])).toBe(2);
      expect(await count(t, 'fh.event WHERE contributed_by = $1', [sub])).toBe(2);
      expect(await count(t, 'fh.media_person WHERE person_id = $1', [yes ? 'bea' : placeOfAccount(sub)])).toBe(2);
      if (yes) await noPlaceLeft(t);
    }
  });

  it('should the last step of it fail, none of it is done', async () => {
    const { t, admin, c, sub } = await world();
    await claimBea(c);
    await fillIn(t, c);
    const [request] = await queue(admin);
    // the audit entry, the last thing the transaction writes, is refused by the database
    await t.db.execute("ALTER TABLE fh.change_log ADD CONSTRAINT no_more CHECK (action <> 'identity-request-approved')");
    expect((await decide(admin, request.id, { decision: 'approve' })).status).toBe(500);
    expect(await one(t, 'SELECT person_id FROM fh.account WHERE id = $1', [sub])).toEqual({ person_id: null });
    expect(await count(t, 'fh.event WHERE person_id = $1', [placeOfAccount(sub)])).toBe(2);
    const people = await count(t, 'fh.person');
    expect((await decide(admin, request.id, { decision: 'approve', person: { name: 'Rowan Linden' } })).status).toBe(500);
    // … and nobody was added to the record for nothing
    expect(await count(t, 'fh.person')).toBe(people);
    await t.db.execute('ALTER TABLE fh.change_log DROP CONSTRAINT no_more');
    ok(await decide(admin, request.id, { decision: 'approve' }));
    await noPlaceLeft(t);
  });

  it('linked on the Accounts page instead, it is the same: the entries follow, and the claim is answered', async () => {
    const { t, admin, c, sub } = await world();
    await claimBea(c);
    await fillIn(t, c);
    ok(await admin.post(`/api/admin/users/${sub}/link`, { set: 'lee' }));
    await noPlaceLeft(t);
    expect(await count(t, "fh.event WHERE person_id = 'lee' AND origin = 'self'")).toBe(2);
    expect(await queue(admin)).toEqual([]);
    expect((await admin.get('/api/admin/notices')).body.notices).toEqual([]);
    expect(await count(t, "fh.event WHERE person_id = 'lee' AND origin = 'self' AND review = 'approved'")).toBe(2);
    // no branch is open before they have said that it is them
    expect(await t.app.deps.profiles.consents()).toEqual([]);
    expect(openBranchOf(await t.app.deps.profiles.get(sub, { fresh: true }))).toBeNull();
    expect(ok(await c.post('/api/setup/identity', { confirm: true })).body).toMatchObject({ settled: true, state: 'done' });
    expect((await t.app.deps.profiles.consents()).map((x) => x.personId)).toEqual(['lee']);
  });
});

describe('an administrator says it is not them', () => {
  it('they keep all of it, are asked how they are related, and are added as a new person with it', async () => {
    const { t, admin, c, sub } = await world();
    await claimBea(c);
    const { home, portrait } = await fillIn(t, c);
    const [first] = await queue(admin);
    ok(await decide(admin, first.id, { decision: 'decline' }));
    const told = (await c.get('/api/setup')).body;
    expect(told).toMatchObject({ settled: false, state: 'done', identity: { mode: 'waiting', added: { homes: 1, events: 1, pictures: 2 }, request: { kind: 'request', details: { relation: '', notThem: { name: 'Bea Alder' } } } } });
    // the steps go on, and what was missing is added to the request that waits
    ok(await c.post('/api/me/story/events', { kind: 'other', text: 'Moved to Dunmere' }));
    expect(ok(await c.post('/api/setup/identity/request', { name: 'Rowan Linden', born: '1976', parents: 'Hal Fenn', relation: 'A daughter of Hal' })).body.identity.request).toMatchObject({ status: 'pending', details: { relation: 'A daughter of Hal', notThem: { name: 'Bea Alder' } } });
    const [next, ...others] = await queue(admin);
    expect(others).toEqual([]);
    expect(next).toMatchObject({ kind: 'request', sub, added: { homes: 1, events: 2, pictures: 2 }, details: { name: 'Rowan Linden', parents: 'Hal Fenn' } });
    expect(await decide(admin, next.id, { decision: 'approve', person: { name: 'Bea Alder' } })).toMatchObject({ status: 409, body: { error: 'namesake_exists' } });
    const made = ok(await decide(admin, next.id, { decision: 'approve', person: { name: 'Rowan Linden', born: { d: '1976' } }, parents: ['hal'] })).body;
    expect(made).toMatchObject({ status: 'approved', settled: true, personId: 'rowan-linden' });
    await noPlaceLeft(t);
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: 'rowan-linden', settled: true, linkStatus: 'confirmed', setup: 'done' });
    expect((await c.get('/api/people/rowan-linden')).body.person).toMatchObject({ name: 'Rowan Linden', parents: ['hal'] });
    const story = (await c.get('/api/me/story')).body;
    expect(story.events.map((e: { id: string }) => e.id)).toContain(home.id);
    expect(story.pictures.find((p: { id: string }) => p.id === portrait.id)).toMatchObject({ profile: true, people: ['rowan-linden'] });
    expect((await admin.get('/api/admin/contributions')).body.contributions).toEqual([]);
    expect(await count(t, "fh.event WHERE person_id = 'rowan-linden' AND review = 'approved'")).toBe(3);
  });

  it('or are linked to somebody else, with it; and have it back when they say that is not them either', async () => {
    const { t, admin, c, sub } = await world();
    await claimBea(c);
    await fillIn(t, c);
    ok(await decide(admin, (await queue(admin))[0].id, { decision: 'decline' }));
    ok(await decide(admin, (await queue(admin))[0].id, { decision: 'approve', existingPersonId: 'lee' }));
    await noPlaceLeft(t);
    expect(await count(t, "fh.event WHERE person_id = 'lee' AND origin = 'self' AND review = 'approved'")).toBe(2);
    expect((await c.get('/api/setup')).body.identity).toMatchObject({ mode: 'confirm', person: { name: 'Lee Alder' } });
    // linked and not yet settled: the routes of the later steps are closed until they have answered
    expect((await c.get('/api/me/story')).status).toBe(403);
    ok(await c.post('/api/setup/identity', { confirm: false }));
    expect(await count(t, "fh.event WHERE person_id = 'lee' AND origin = 'self'")).toBe(0);
    expect((await admin.get('/api/admin/contributions')).body.contributions).toEqual([]);
    const now = ok(await c.post('/api/setup/identity/request', { name: 'Rowan Linden', relation: 'By marriage' })).body;
    expect(now.identity.added).toEqual({ homes: 1, events: 1, pictures: 2 });
    expect((await c.get('/api/me/story')).body.pictures).toHaveLength(2);
    expect(await count(t, 'fh.event WHERE person_id = $1', [placeOfAccount(sub)])).toBe(2);
  });

  it('declined for good, their entries stay theirs alone; removing the account takes every row and every file', async () => {
    const { t, admin, c, sub } = await world();
    await claimBea(c);
    await fillIn(t, c);
    await uploadFile(t, c); // sent, and never used
    await later(t, admin, { decision: 'decline' });
    await later(t, admin, { decision: 'decline', note: 'We do not know you.' });
    expect(await queue(admin)).toEqual([]);
    expect((await c.get('/api/setup')).body.identity).toMatchObject({ mode: 'find', added: { homes: 1, events: 1, pictures: 2 }, lastRequest: { status: 'declined', note: 'We do not know you.' } });
    expect((await c.get('/api/me/story')).body.error).toBe('unlinked');
    const stored = [...(await files(t, sub)), ...(await t.db.query<{ s3_key: string }>('SELECT s3_key FROM fh.attachment WHERE uploaded_by = $1', [sub])).map((r) => r.s3_key)];
    expect(stored).toHaveLength(5);
    for (const key of stored) expect(await t.blobs.head(key), key).not.toBeNull();
    ok(await admin.post('/api/admin/remove', { kind: 'account', id: sub, reason: 'Not of the family' }));
    for (const key of stored) expect(await t.blobs.head(key), key).toBeNull();
    await noPlaceLeft(t);
    for (const from of ['fh.account WHERE id = $1', 'fh.event WHERE contributed_by = $1', 'fh.media WHERE contributed_by = $1', 'fh.attachment WHERE uploaded_by = $1', 'fh.identity_request WHERE account_id = $1', 'fh.contribution WHERE account_id = $1']) expect(await count(t, from, [sub]), from).toBe(0);
  });
});

describe('nobody in the tree matched them', () => {
  it('they go on in the same way, and are added with all of it, or linked to somebody with it', async () => {
    for (const how of ['new', 'existing'] as const) {
      const { t, admin, c } = await world();
      expect(ok(await c.post('/api/setup/identity/request', { name: 'Rowan Linden', relation: 'A cousin of Bea' })).body).toMatchObject({ state: 'details', identity: { mode: 'waiting' } });
      await fillIn(t, c);
      const people = await count(t, 'fh.person WHERE hidden_at IS NULL');
      const [request] = await queue(admin);
      const { personId, settled } = ok(await decide(admin, request.id, how === 'new' ? { decision: 'approve', person: { name: 'Rowan Linden' } } : { decision: 'approve', existingPersonId: 'lee' })).body;
      expect([personId, settled]).toEqual(how === 'new' ? ['rowan-linden', true] : ['lee', undefined]);
      await noPlaceLeft(t);
      expect(await count(t, 'fh.person WHERE hidden_at IS NULL')).toBe(people + (how === 'new' ? 1 : 0));
      expect(await count(t, "fh.event WHERE person_id = $1 AND origin = 'self'", [personId])).toBe(2);
      expect(await count(t, "fh.media_person mp JOIN fh.media m ON m.id = mp.media_id WHERE mp.person_id = $1 AND m.origin = 'self' AND m.review = 'approved'", [personId])).toBe(2);
    }
  });
});

describe('a request sent before there were provisional persons', () => {
  /** As the site left them: the request, and nothing beside it. */
  const asBefore = async (t: TestApp, sub: string, kind: 'claim' | 'request') =>
    t.db.execute("INSERT INTO fh.identity_request (id, account_id, status, details, person_id, created_at, updated_at) VALUES ('old1', $1, 'pending', $2, $3, now(), now())", [sub, kind === 'claim' ? { claim: true, name: 'Bea Alder', born: '1975' } : { name: 'Rowan Linden', birthSurname: '', born: '', parents: '', spouse: '', relation: 'A cousin' }, kind === 'claim' ? 'bea' : null]);

  it('its member goes on from where they are at their next visit, and all of it is merged', async () => {
    const { t, admin, c, sub } = await world();
    await asBefore(t, sub, 'claim');
    expect(await standing(c)).toMatchObject({ state: 'details', settled: false, identity: { mode: 'waiting', added: { homes: 0, events: 0, pictures: 0 } } });
    expect((await c.get('/api/me/story')).body).toMatchObject({ events: [], pictures: [] });
    await fillIn(t, c);
    expect(ok(await decide(admin, 'old1', { decision: 'approve' })).body).toMatchObject({ personId: 'bea', settled: true });
    expect((await c.get('/api/me/story')).body.events).toHaveLength(2);
    await noPlaceLeft(t);
  });

  it('decided before its member comes back, it is as it always was', async () => {
    const a = await world();
    await asBefore(a.t, a.sub, 'claim');
    expect(ok(await decide(a.admin, 'old1', { decision: 'approve' })).body).toMatchObject({ personId: 'bea', settled: true });
    expect((await a.c.get('/api/setup')).body).toMatchObject({ settled: true, state: 'details' });
    const b = await world();
    await asBefore(b.t, b.sub, 'request');
    expect(ok(await decide(b.admin, 'old1', { decision: 'approve', person: { name: 'Rowan Linden' } })).body).toMatchObject({ personId: 'rowan-linden', settled: false });
    expect((await b.c.get('/api/setup')).body.identity.mode).toBe('confirm');
    // "not them", of a claim that kept nothing of what they typed: the name is the account's
    const x = await world();
    await asBefore(x.t, x.sub, 'claim');
    ok(await decide(x.admin, 'old1', { decision: 'decline' }));
    expect((await queue(x.admin))[0]).toMatchObject({ kind: 'request', details: { name: 'Rowan Linden', notThem: { name: 'Bea Alder' } } });
  });
});

describe('the edges', () => {
  it('an entry sent as the account is linked is refused, and leaves no provisional person and no file behind', async () => {
    const { t, admin, c, sub } = await world();
    await claimBea(c);
    const uploadId = await uploadFile(t, c, { bytes: await photo({ width: 60 }) });
    // the router let them in, and an administrator was quicker than the write
    const user = { ...(await t.app.deps.profiles.get(sub)), sub, waiting: true as const, personId: null, linkStatus: 'none' as const, isAdmin: false } as never;
    ok(await decide(admin, (await queue(admin))[0].id, { decision: 'approve' }));
    await expect(t.app.deps.story.addEvent(user, { kind: 'work', text: 'Late' })).rejects.toMatchObject({ status: 409, code: 'decided_meanwhile' });
    await expect(t.app.deps.story.addPicture(user, { uploadId })).rejects.toMatchObject({ status: 409, code: 'decided_meanwhile' });
    expect(await t.db.tx((q) => holdPlace(q, sub, new Date(t.now()).toISOString()))).toBeNull();
    await noPlaceLeft(t);
    expect(await files(t, sub)).toEqual([]);
  });

  it('an account that has added something is not taken for a registration nobody finished', async () => {
    const { t, c, sub } = await world();
    await claimBea(c);
    await t.db.execute('UPDATE fh.account SET last_seen_at = NULL WHERE id = $1', [sub]);
    await t.db.execute('UPDATE fh.invite_use SET confirmed_at = NULL');
    expect(await t.db.tx((q) => withdrawRegistration(q, sub, t.now()))).toBe(false);
    expect(await count(t, 'fh.account WHERE id = $1', [sub])).toBe(1);
  });

  it('an invited person\'s first sign-in is as it was: no request, no provisional person', async () => {
    const t = makeApp();
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder', { confirmIdentity: false });
    expect((await bea.get('/api/setup')).body).toMatchObject({ state: 'confirm-identity', identity: { mode: 'confirm' } });
    expect((await bea.get('/api/me/story')).body.error).toBe('identity_required');
    expect((await bea.post('/api/setup/step', { step: 'details', action: 'done' })).body.error).toBe('identity_required');
    await noPlaceLeft(t);
  });
});
