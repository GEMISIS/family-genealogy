/**
 * Accounts an administrator makes directly in the user pool (the Cognito console, the CLI,
 * scripts/create-account.ts), admin rights through the pool's `admins` group, and the first-sign-in
 * setup with "Is this you?".
 */
import { describe, expect, it } from 'vitest';
import { createGroupInvite } from '../src/core/invites';
import { nameScore, strictName } from '../src/core/setup';
import { totpNow } from '../src/core/totp';
import type { Reply, TestApp } from './fixtures';
import { ADMIN_EMAIL, Client, PASSWORD, fixtureRaw, goodSources, inviteFor, makeApp, secondFactor, signIn, signInAdmin, signUpRelative } from './fixtures';
import type { Person } from '../src/core/types';

const TEMP = 'Temp-Pass-1234';
const hasSession = (r: Reply) => r.setCookies.some((s) => /^fh_(id|rt)=[^;]/.test(s));
const account = async (t: TestApp, email: string) => (await t.db.query<Record<string, unknown>>('SELECT * FROM fh.account WHERE email = $1', [email]))[0];

/** Signs in a user who was made in the pool with a temporary password: new password, then two-factor enrolment. */
async function firstSignIn(t: TestApp, email: string, temp = TEMP): Promise<{ c: Client; last: Reply; steps: Reply[] }> {
  const c = new Client(t.app);
  const steps: Reply[] = [];
  const first = await c.post('/api/auth/login', { email, password: temp });
  steps.push(first);
  let next = first;
  if (first.body.next === 'password') {
    next = await c.post('/api/auth/new-password', { password: PASSWORD });
    steps.push(next);
  }
  const last = next.status === 200 && next.body.next ? await secondFactor(t, c, email, next) : next;
  steps.push(last);
  return { c, last, steps };
}

/** Every family-data route there is, as [method, path, body]. */
const DATA_ROUTES: [string, string, unknown?][] = [
  ['GET', '/api/meta'], ['GET', '/api/index'], ['GET', '/api/people/gus'], ['GET', '/api/people/gus/life'], ['GET', '/api/people/gus/links'], ['GET', '/api/search?q=alder'],
  ['GET', '/api/tree?root=kit'], ['GET', '/api/relationship?a=kit&b=gus'], ['GET', '/api/sources'], ['GET', '/api/sources/1/copy?kind=text'], ['GET', '/api/sources/1/files'],
  ['GET', '/api/media'], ['GET', '/api/media/file/a0b1c2.jpg'], ['GET', '/api/stories'], ['GET', '/api/stories/the-alders'], ['GET', '/api/places'], ['GET', '/api/places/births'],
  ['GET', '/api/service'], ['GET', '/api/visit'], ['GET', '/api/research/scope?personId=gus'], ['GET', '/api/research/open'], ['GET', '/api/actions'], ['GET', '/api/walls'],
  ['GET', '/api/suggestions'], ['POST', '/api/suggestions', { personId: 'gus', kind: 'addition', summary: 'A finding', details: 'x', sources: goodSources }],
  ['POST', '/api/uploads', { name: 'a.jpg', type: 'image/jpeg', size: 10 }], ['GET', '/api/me/tokens'], ['POST', '/api/me/tokens', { label: 'agent' }], ['PATCH', '/api/me', { researchConsent: true }],
  ['GET', '/api/me/story'], ['POST', '/api/me/story/events', { kind: 'other', text: 'x' }],
];

async function refusedEverywhere(t: TestApp, c: Client, code: string): Promise<void> {
  for (const [method, path, body] of DATA_ROUTES) {
    const r = await c.send(method, path, body);
    expect(r.status, `${method} ${path}`).toBe(403);
    expect(r.body.error, `${method} ${path}`).toBe(code);
  }
  // no token for an agent, so nothing through MCP …
  expect(await t.app.deps.tokens.listPersonalTokens((await c.get('/api/me')).body.user.sub)).toEqual([]);
  // … and no app can be connected: the OAuth pages treat the account as not signed in
  const authorize = await c.get('/oauth/authorize?response_type=code&client_id=mcp_x&redirect_uri=http%3A%2F%2Flocalhost%2Fcb&code_challenge=abc&code_challenge_method=S256');
  expect([302, 303, 400]).toContain(authorize.status);
  expect(JSON.stringify(authorize.body ?? '')).not.toContain('Allow');
  expect((await c.get('/oauth/connections')).status).not.toBe(200);
}

describe('an account made directly in the user pool', () => {
  it('with a temporary password: a new password, then two-factor enrolment, and no session cookie before both', async () => {
    const t = makeApp();
    t.auth.adminCreateUser({ email: 'new@family.test', temporaryPassword: TEMP, givenName: 'Nell', familyName: 'Alder', personId: 'lee' });
    const { c, steps, last } = await firstSignIn(t, 'new@family.test');
    expect(steps[0].body).toEqual({ next: 'password' });
    // nothing to set up: the first code is on its way
    expect(steps[1].body).toMatchObject({ next: 'code', factor: 'email', first: true });
    expect(hasSession(steps[0]) || hasSession(steps[1])).toBe(false);
    expect(hasSession(last)).toBe(true);
    // the account row was made at this first sign-in, tied to the person the administrator named
    expect(last.body.user).toMatchObject({ email: 'new@family.test', personId: 'lee', linkStatus: 'confirmed', isAdmin: false, settled: false, setup: 'confirm-identity' });
    expect(await account(t, 'new@family.test')).toMatchObject({ person_id: 'lee', status: 'active', link_state: 'confirmed', role: 'member', invited_by: 'user-pool' });
    expect(t.log.find((l) => l.event === 'account_provisioned')?.fields).toMatchObject({ linked: true, personId: 'lee' });
    // the temporary password is spent; the chosen one and the authenticator are what sign in now
    expect((await new Client(t.app).post('/api/auth/login', { email: 'new@family.test', password: TEMP })).status).toBe(401);
    expect((await signIn(t, new Client(t.app), 'new@family.test')).body.user.personId).toBe('lee');
    expect(await t.db.query('SELECT 1 FROM fh.account')).toHaveLength(1);
    expect((await c.get('/api/me')).status).toBe(200);
  });

  it('the new password must meet the policy, the steps cannot be skipped, and nothing but the temporary password opens them', async () => {
    const t = makeApp({ auth: { emailCodes: false } });
    t.auth.adminCreateUser({ email: 'new@family.test', temporaryPassword: TEMP });
    const c = new Client(t.app);
    expect((await c.post('/api/auth/login', { email: 'new@family.test', password: 'Wrong-Temp-9999' })).status).toBe(401);
    expect((await c.post('/api/auth/new-password', { password: PASSWORD })).status).toBe(401); // no sign-in in progress
    expect((await c.post('/api/auth/login', { email: 'new@family.test', password: TEMP })).body).toEqual({ next: 'password' });
    expect((await c.get('/api/auth/mfa')).body).toEqual({ next: 'password' });
    // two-factor cannot be reached around the password step
    for (const path of ['/api/auth/mfa/code', '/api/auth/mfa/setup/totp', '/api/auth/mfa/setup/verify', '/api/auth/mfa/setup/email', '/api/auth/mfa/email']) {
      const r = await c.post(path, { code: '123456' });
      expect(r.status, path).toBe(409);
      expect(hasSession(r)).toBe(false);
    }
    for (const password of ['short', 'alllowercase123', undefined]) expect((await c.post('/api/auth/new-password', { password })).body.error).toBe('weak_password');
    expect((await c.get('/api/me')).status).toBe(401);
    const next = await c.post('/api/auth/new-password', { password: PASSWORD });
    expect(next.body.next).toBe('setup');
    expect((await c.post('/api/auth/new-password', { password: PASSWORD })).status).toBe(409);
    const key = await c.post('/api/auth/mfa/setup/totp');
    const done = await c.post('/api/auth/mfa/setup/verify', { code: totpNow(key.body.secret, t.now()) });
    expect(hasSession(done)).toBe(true);
  });

  it('made with a permanent password (no temporary one): straight to the emailed code', async () => {
    const t = makeApp();
    t.auth.adminCreateUser({ email: 'perm@family.test', temporaryPassword: PASSWORD, permanent: true, personId: 'uma' });
    const c = new Client(t.app);
    const first = await c.post('/api/auth/login', { email: 'perm@family.test', password: PASSWORD });
    expect(first.body).toMatchObject({ next: 'code', factor: 'email', first: true });
    expect((await secondFactor(t, c, 'perm@family.test', first)).body.user).toMatchObject({ personId: 'uma', settled: false });
  });

  it('without custom:person_id the account is unlinked: no family data on any route, MCP and OAuth included', async () => {
    const t = makeApp({ extras: true });
    t.auth.adminCreateUser({ email: 'nobody@family.test', temporaryPassword: TEMP });
    const { c, last } = await firstSignIn(t, 'nobody@family.test');
    expect(last.body.user).toMatchObject({ personId: null, linkStatus: 'none', unlinked: true, settled: false, isAdmin: false });
    expect(await account(t, 'nobody@family.test')).toMatchObject({ person_id: null, status: 'unlinked', link_state: null });
    expect((await c.get('/api/me')).body.user.unlinked).toBe(true);
    await refusedEverywhere(t, c, 'unlinked');
    // nor the admin area
    expect((await c.get('/api/admin/users')).status).toBe(403);
    expect((await c.get('/api/admin/users/unlinked')).status).toBe(403);
  });

  it('an invalid or already-linked custom:person_id leaves the account unlinked, and says why in the log only', async () => {
    const t = makeApp();
    await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test');
    for (const [email, personId, reason] of [
      ['a@family.test', 'nobody-here', 'person not in the record'],
      ['b@family.test', 'gus', 'person cannot hold an account'], // died
      ['c@family.test', 'kit', 'person cannot hold an account'], // a child
      ['d@family.test', 'bea', 'person already has an account'],
      ['e@family.test', '../../etc', 'person not in the record'],
    ] as const) {
      t.auth.adminCreateUser({ email, temporaryPassword: TEMP, personId });
      const { last } = await firstSignIn(t, email);
      expect(last.body.user, email).toMatchObject({ personId: null, unlinked: true });
      expect(t.log.filter((l) => l.event === 'account_provisioned').pop()?.fields, email).toMatchObject({ linked: false, reason });
    }
    // bea's own account is untouched
    expect(await account(t, 'bea@family.test')).toMatchObject({ person_id: 'bea', status: 'active' });
    // two users named as the same free person: the first to sign in gets it
    t.auth.adminCreateUser({ email: 'f@family.test', temporaryPassword: TEMP, personId: 'lee' });
    t.auth.adminCreateUser({ email: 'g@family.test', temporaryPassword: TEMP, personId: 'lee' });
    expect((await firstSignIn(t, 'f@family.test')).last.body.user.personId).toBe('lee');
    expect((await firstSignIn(t, 'g@family.test')).last.body.user).toMatchObject({ personId: null, unlinked: true });
  });

  it('an administrator lists unlinked accounts and links, re-links and unlinks them', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    t.auth.adminCreateUser({ email: 'nobody@family.test', temporaryPassword: TEMP, givenName: 'Nora', familyName: 'Body', personId: 'nobody-here' });
    const { c } = await firstSignIn(t, 'nobody@family.test');
    const sub = (await c.get('/api/me')).body.user.sub as string;
    const unlinked = (await admin.get('/api/admin/users/unlinked')).body;
    expect(unlinked).toEqual([expect.objectContaining({ sub, email: 'nobody@family.test', name: 'Nora Body', isAdmin: false, suggestedPersonId: 'nobody-here' })]);
    expect((await admin.get('/api/admin/users')).body.find((u: { sub: string }) => u.sub === sub)).toMatchObject({ status: 'UNLINKED', unlinked: true, personId: null, linkStatus: 'none' });
    // link
    expect((await admin.post(`/api/admin/users/${sub}/link`, { set: 'mia' })).body.error).toBe('person_taken'); // the admin is mia
    expect((await admin.post(`/api/admin/users/${sub}/link`, { set: 'lee' })).body).toEqual({ ok: true, personId: 'lee', linkStatus: 'confirmed' });
    expect((await admin.get('/api/admin/users/unlinked')).body).toEqual([]);
    // the member is asked "Is this you?" before anything opens
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: 'lee', settled: false });
    expect((await c.get('/api/index')).body.error).toBe('identity_required');
    expect((await c.post('/api/setup/identity', { confirm: true })).body.settled).toBe(true);
    expect((await c.get('/api/index')).status).toBe(200);
    // re-link, then unlink: access goes with it, and so do the account's agent tokens and its consent
    await c.post('/api/me/tokens', { label: 'agent' });
    await c.patch('/api/me', { researchConsent: true });
    expect((await admin.post(`/api/admin/users/${sub}/link`, { set: 'uma' })).body.personId).toBe('uma');
    expect((await c.post('/api/setup/identity', { confirm: true })).body.settled).toBe(true);
    expect((await admin.post(`/api/admin/users/${sub}/link`, { unlink: true })).body).toEqual({ ok: true, personId: null, linkStatus: 'none' });
    // the open session is refused at once; the renewal the app does by itself finds the account unlinked
    expect((await c.get('/api/index')).body.error).toBe('expired');
    expect((await c.post('/api/auth/refresh')).body.user.personId).toBeNull();
    expect((await c.get('/api/index')).body.error).toBe('unlinked');
    expect(await account(t, 'nobody@family.test')).toMatchObject({ person_id: null, status: 'unlinked', research_consent: false });
    expect(await t.app.deps.tokens.listPersonalTokens(sub)).toEqual([]);
    expect((await admin.post(`/api/admin/users/${sub}/link`, { unlink: true })).body.error).toBe('no_link');
    // a member cannot do any of it
    expect((await c.post(`/api/admin/users/${sub}/link`, { set: 'lee' })).status).toBe(403);
    // disabling an unlinked account ends its sessions too
    expect((await admin.post(`/api/admin/users/${sub}/disable`, { disabled: true })).status).toBe(200);
    t.advance(2000);
    expect((await c.get('/api/me')).status).toBe(401);
    expect((await c.post('/api/auth/refresh')).status).toBe(401);
  });
});

describe('admin rights are the user pool\'s admins group', () => {
  it('an unlinked admin made in the console has the admin area and nothing else, until linked', async () => {
    const t = makeApp({ extras: true });
    t.auth.adminCreateUser({ email: ADMIN_EMAIL, temporaryPassword: TEMP, admin: true });
    const { c, last } = await firstSignIn(t, ADMIN_EMAIL);
    expect(last.body.user).toMatchObject({ isAdmin: true, unlinked: true, personId: null, settled: false });
    expect(await account(t, ADMIN_EMAIL)).toMatchObject({ role: 'admin', status: 'unlinked' });
    await refusedEverywhere(t, c, 'unlinked');
    // the admin area works: users, the person picker, and linking oneself
    expect((await c.get('/api/admin/users')).status).toBe(200);
    expect((await c.get('/api/admin/people?q=mia')).body.people).toEqual([expect.objectContaining({ id: 'mia', name: 'Mia Březina', living: true })]);
    const sub = last.body.user.sub as string;
    expect((await c.get('/api/admin/users/unlinked')).body.map((u: { sub: string }) => u.sub)).toEqual([sub]);
    expect((await c.post(`/api/admin/users/${sub}/link`, { set: 'mia' })).body).toEqual({ ok: true, personId: 'mia', linkStatus: 'confirmed' });
    expect((await c.get('/api/index')).body.error).toBe('identity_required');
    expect((await c.post('/api/setup/identity', { confirm: true })).body.settled).toBe(true);
    expect((await c.get('/api/index')).status).toBe(200);
    expect((await c.get('/api/me')).body.user).toMatchObject({ isAdmin: true, personId: 'mia', settled: true });
  });

  it('adding and removing someone in the console takes effect at their next token refresh at the latest', async () => {
    const t = makeApp();
    const c = await signUpRelative(t, await inviteFor(t), 'bea@family.test');
    const sub = (await c.get('/api/me')).body.user.sub as string;
    expect((await c.get('/api/admin/users')).status).toBe(403);
    // added to the group in the console: nothing in the app's own table changed
    t.auth.consoleSet('bea@family.test', { admin: true });
    expect((await c.get('/api/admin/users')).status).toBe(403); // the token in hand still says member
    expect((await c.post('/api/auth/refresh')).body.user.isAdmin).toBe(true);
    expect((await c.get('/api/admin/users')).status).toBe(200);
    expect((await account(t, 'bea@family.test')).role).toBe('admin'); // the copy for display follows
    expect((await c.get('/api/admin/users')).body.find((u: { sub: string }) => u.sub === sub).isAdmin).toBe(true);
    // removed again in the console
    t.auth.consoleSet('bea@family.test', { admin: false });
    expect((await c.post('/api/auth/refresh')).body.user.isAdmin).toBe(false);
    expect((await c.get('/api/admin/users')).status).toBe(403);
    expect((await account(t, 'bea@family.test')).role).toBe('member');
    // the table alone gives nothing: the group is what counts
    await t.db.execute("UPDATE fh.account SET role = 'admin' WHERE id = $1", [sub]);
    t.app.deps.forgetUser(sub);
    expect((await c.post('/api/auth/refresh')).body.user.isAdmin).toBe(false);
    expect((await c.get('/api/admin/users')).status).toBe(403);
    // and an hour later the old token is gone anyway
    t.auth.consoleSet('bea@family.test', { admin: true });
    t.advance(3601_000);
    expect((await c.get('/api/admin/users')).body.error).toBe('expired');
  });

  it('"make admin" in the app changes the group itself, and the last admin cannot be removed', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const adminSub = (await admin.get('/api/me')).body.user.sub as string;
    const c = await signUpRelative(t, await inviteFor(t), 'bea@family.test');
    const sub = (await c.get('/api/me')).body.user.sub as string;
    expect((await admin.post(`/api/admin/users/${sub}/admin`, { isAdmin: true })).status).toBe(200);
    expect((await t.auth.getUser(sub))?.isAdmin).toBe(true); // the group, not just the table
    expect((await c.post('/api/auth/refresh')).body.user.isAdmin).toBe(true);
    // two admins: one may unmake the other, and then is the last
    expect((await c.post(`/api/admin/users/${adminSub}/admin`, { isAdmin: false })).status).toBe(200);
    expect((await t.auth.getUser(adminSub))?.isAdmin).toBe(false);
    expect((await c.post(`/api/admin/users/${sub}/admin`, { isAdmin: false })).body.error).toBe('last_admin');
    expect((await t.auth.getUser(sub))?.isAdmin).toBe(true);
    // a member cannot make anyone anything
    t.advance(2000);
    expect((await admin.post('/api/auth/refresh')).body.user.isAdmin).toBe(false);
    expect((await admin.post(`/api/admin/users/${adminSub}/admin`, { isAdmin: true })).status).toBe(403);
  });

  it('nothing here lets a non-admin create an account', async () => {
    const t = makeApp();
    const c = await signUpRelative(t, await inviteFor(t), 'bea@family.test');
    for (const [method, path, body] of [
      ['POST', '/api/admin/invites', { personId: 'lee', expiresDays: 7 }],
      ['POST', '/api/admin/users', { email: 'x@family.test' }],
      ['POST', '/api/auth/register', { email: 'x@family.test', password: PASSWORD, givenName: 'X', familyName: 'Y' }],
    ] as const) {
      const r = await c.send(method, path, body);
      expect([400, 403, 404, 405], path).toContain(r.status);
    }
    expect((await t.auth.listUsers()).map((u) => u.email)).toEqual(['bea@family.test']);
  });
});

describe('"Is this you?"', () => {
  it('(a) an account tied to a person is shown the name, birth year and parents only; yes settles it', async () => {
    const t = makeApp({ extras: true });
    const c = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder', { confirmIdentity: false });
    await refusedEverywhere(t, c, 'identity_required');
    const status = (await c.get('/api/setup')).body;
    expect(status).toMatchObject({ state: 'confirm-identity', settled: false, selfContributions: 'approve-first' });
    expect(status.identity).toEqual({ mode: 'confirm', person: { name: 'Bea Alder', birthYear: 1975, parents: ['Gus Alder', 'Ivy Alder'] } });
    expect(status.steps).toEqual([{ id: 'confirm-identity', status: 'current' }, { id: 'details', status: 'todo' }, { id: 'research', status: 'todo' }, { id: 'picture', status: 'todo' }, { id: 'life', status: 'todo' }]);
    expect((await c.post('/api/setup/identity', {})).status).toBe(400);
    const yes = (await c.post('/api/setup/identity', { confirm: true })).body;
    expect(yes).toMatchObject({ state: 'details', settled: true, identity: { mode: 'settled' } });
    expect((await c.get('/api/index')).status).toBe(200);
    // the rest is resumable and skippable; a skipped step is recorded as skipped, not done
    // after the details, the research question (test: "the research question in the setup", below)
    expect((await c.post('/api/setup/step', { step: 'details', action: 'done' })).body.state).toBe('research');
    expect((await c.post('/api/setup/research', { consent: false })).body.state).toBe('picture');
    expect((await c.post('/api/setup/step', { step: 'picture', action: 'skip' })).body).toMatchObject({ state: 'life', steps: expect.arrayContaining([{ id: 'picture', status: 'skipped' }, { id: 'details', status: 'done' }]) });
    expect((await c.get('/api/me')).body.user.setup).toBe('life');
    expect((await c.post('/api/setup/step', { step: 'life', action: 'done' })).body.state).toBe('done');
    expect((await c.post('/api/setup/step', { step: 'picture', action: 'done' })).body.steps).toContainEqual({ id: 'picture', status: 'done' });
    expect((await c.post('/api/setup/step', { step: 'nope', action: 'done' })).status).toBe(400);
  });

  it('(a) no: the link is removed, administrators are told, and the member goes on as unlinked', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const c = await signUpRelative(t, await inviteFor(t, 'bea'), 'notbea@family.test', 'Not', 'Bea', { confirmIdentity: false });
    const sub = (await c.get('/api/me')).body.user.sub as string;
    const no = (await c.post('/api/setup/identity', { confirm: false })).body;
    expect(no).toMatchObject({ settled: false, state: 'confirm-identity', identity: { mode: 'find' } });
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: null, unlinked: true });
    expect((await c.get('/api/index')).body.error).toBe('unlinked');
    const notices = (await admin.get('/api/admin/notices')).body.notices;
    expect(notices).toEqual([expect.objectContaining({ type: 'identity-declined', accountId: sub, personId: 'bea' })]);
    expect((await admin.get('/api/admin/users/unlinked')).body.map((u: { sub: string }) => u.sub)).toEqual([sub]);
    expect((await admin.post(`/api/admin/notices/${notices[0].id}/dismiss`)).status).toBe(200);
    expect((await admin.get('/api/admin/notices')).body.notices).toEqual([]);
    expect((await c.get('/api/admin/notices')).status).toBe(403);
    // bea is free again for whoever she really is
    expect((await admin.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 })).status).toBe(200);
  });

  it('(b) an unlinked account finds itself by name AND birth year: at most three, never a list to browse', async () => {
    const t = makeApp();
    t.auth.adminCreateUser({ email: 'bea@family.test', temporaryPassword: TEMP });
    const { c } = await firstSignIn(t, 'bea@family.test');
    expect((await c.get('/api/setup')).body.identity).toEqual({ mode: 'find' });
    const search = (body: Record<string, unknown>) => c.post('/api/setup/identity/search', body);
    // a name alone, a year alone, a first name alone, a surname alone: refused before anything is looked up
    for (const body of [{ name: 'Bea Alder' }, { born: '1975' }, { name: 'Bea', born: '1975' }, { name: 'Alder', born: '1975' }, { name: '', born: '' }, {}]) {
      const r = await search(body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(JSON.stringify(r.body)).not.toMatch(/Bea Alder|Gus/);
    }
    // the right name with the wrong year, and the right year with another name: nothing
    expect((await search({ name: 'Bea Alder', born: '1976' })).body.candidates).toEqual([]);
    expect((await search({ name: 'Zoe Quince', born: '12 Mar 1975' })).body.candidates).toEqual([]);
    // someone who has died or is a child is never offered, whatever is typed
    expect((await search({ name: 'Gus Alder', born: '1950' })).body.candidates).toEqual([]);
    expect((await search({ name: 'Kit Alder', born: '2015' })).body.candidates).toEqual([]);
    const found = (await search({ name: 'bea  ALDER', born: '12 March 1975', parentName: 'Gus' })).body;
    expect(found.candidates).toEqual([{ ref: expect.any(String), name: 'Bea Alder', birthYear: 1975, parents: ['Gus Alder', 'Ivy Alder'] }]);
    // name, birth year, parents' names and an opaque handle: no id, nothing else of the record
    expect(Object.keys(found.candidates[0]).sort()).toEqual(['birthYear', 'name', 'parents', 'ref']);
    expect(found.candidates[0].ref).not.toContain('bea');
    expect(found.attemptsLeft).toBe(1);
    // attempts are limited per account per day, and each one was logged (as counts, not as what was typed)
    expect((await search({ name: 'Bea Alder', born: '1975' })).body.attemptsLeft).toBe(0);
    expect((await search({ name: 'Bea Alder', born: '1975' })).status).toBe(429);
    const logged = t.log.filter((l) => l.event === 'identity_search');
    expect(logged).toHaveLength(6);
    expect(JSON.stringify(logged)).not.toMatch(/Bea|1975|Gus/);
    // a typo in the name still finds her (the next day), a different surname with the birth surname given too
    t.advance(86400_000);
    await c.post('/api/auth/refresh');
    expect((await search({ name: 'Bea Aldar', born: '1975' })).body.candidates.map((x: { name: string }) => x.name)).toEqual(['Bea Alder']);
    expect(nameScore({ name: 'Ana Novak', birthSurname: 'Brezina' }, { name: 'Ana Alder', aka: ['Ana Březina'] })).toBeGreaterThan(0);
    expect(nameScore({ name: 'Ana', birthSurname: 'Alder' }, { name: 'Ana Alder' })).toBe(0);
    expect(nameScore({ name: 'Tom Marsh' }, { name: 'Tom Alder' })).toBe(0);
  });

  it('(b) "yes, this is me" links the account as self-confirmed: the site opens, the branch does not until an admin confirms', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const other = await signUpRelative(t, await inviteFor(t, 'bea'), 'other@family.test');
    t.auth.adminCreateUser({ email: 'lee@family.test', temporaryPassword: TEMP });
    const { c } = await firstSignIn(t, 'lee@family.test');
    const sub = (await c.get('/api/me')).body.user.sub as string;
    // lee has no birth year on record: give him one, as research would
    await admin.patch('/api/admin/people/lee', { fields: { born: { d: '1980' } } });
    const found = (await c.post('/api/setup/identity/search', { name: 'Lee Alder', born: '1980' })).body.candidates;
    expect(found).toHaveLength(1);
    expect((await c.post('/api/setup/identity/claim', { ref: 'made-up' })).body.error).toBe('invalid_choice');
    // a handle works once: the wrong guess spent it
    expect((await c.post('/api/setup/identity/claim', { ref: found[0].ref })).body.error).toBe('invalid_choice');
    const again = (await c.post('/api/setup/identity/search', { name: 'Lee Alder', born: '1980' })).body.candidates;
    const claimed = (await c.post('/api/setup/identity/claim', { ref: again[0].ref })).body;
    expect(claimed).toMatchObject({ settled: true, state: 'details' });
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: 'lee', linkStatus: 'pending', settled: true });
    expect((await c.get('/api/index')).status).toBe(200);
    expect(await account(t, 'lee@family.test')).toMatchObject({ person_id: 'lee', status: 'active', link_state: 'self-confirmed' });
    // recorded and told to the administrators
    expect((await admin.get('/api/admin/audit')).body.entries.find((e: { action: string }) => e.action === 'identity-self-confirmed')).toMatchObject({ by: sub, target: sub, detail: { person: 'lee' } });
    expect((await admin.get('/api/admin/notices')).body.notices.map((n: { type: string }) => n.type)).toContain('identity-self-confirmed');
    expect((await admin.get('/api/admin/identity')).body.selfConfirmed).toEqual([expect.objectContaining({ sub, personId: 'lee', personName: 'Lee Alder' })]);
    // consent may be switched on, but a link nobody has confirmed opens no branch for others' research
    expect((await c.patch('/api/me', { researchConsent: true })).body.user.researchConsent).toBe(true);
    const hal = { personId: 'hal', kind: 'addition', summary: 'A finding', details: 'x', sources: goodSources };
    expect((await other.post('/api/suggestions', hal)).body.error).toBe('branch_closed');
    expect((await other.get('/api/research/open')).body.branches).toEqual([]);
    expect((await other.post(`/api/admin/users/${sub}/link/confirm`)).status).toBe(403);
    expect((await admin.post(`/api/admin/users/${sub}/link/confirm`)).body).toEqual({ ok: true, personId: 'lee', linkStatus: 'confirmed' });
    expect((await other.post('/api/suggestions', hal)).status).toBe(200);
    expect((await admin.get('/api/admin/identity')).body.selfConfirmed).toEqual([]);
    // or the administrator undoes it
    expect((await admin.post(`/api/admin/users/${sub}/link`, { unlink: true })).body.linkStatus).toBe('none');
    await c.post('/api/auth/refresh');
    expect((await c.get('/api/index')).body.error).toBe('unlinked');
    expect((await other.post('/api/suggestions', hal)).body.error).toBe('branch_closed');
  });

  it('(b) a person who already has an account cannot be claimed, and the answer does not say whose it is', async () => {
    const t = makeApp();
    await signUpRelative(t, await inviteFor(t, 'bea'), 'realbea@family.test');
    t.auth.adminCreateUser({ email: 'second@family.test', temporaryPassword: TEMP });
    const { c } = await firstSignIn(t, 'second@family.test');
    const found = (await c.post('/api/setup/identity/search', { name: 'Bea Alder', born: '1975' })).body.candidates;
    expect(found).toHaveLength(1);
    const r = await c.post('/api/setup/identity/claim', { ref: found[0].ref });
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ error: 'person_taken', message: 'That person is already linked to an account. Ask an administrator.' });
    expect(JSON.stringify(r.body)).not.toContain('realbea');
    expect((await c.get('/api/me')).body.user.unlinked).toBe(true);
    expect((await c.get('/api/index')).body.error).toBe('unlinked');
  });

  it('(b) an account an administrator unlinked, or whose request one declined, cannot link itself again', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const invited = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    t.auth.adminCreateUser({ email: 'val@family.test', temporaryPassword: TEMP });
    const { c: found } = await firstSignIn(t, 'val@family.test');
    t.auth.adminCreateUser({ email: 'hal@family.test', temporaryPassword: TEMP });
    const { c: declined } = await firstSignIn(t, 'hal@family.test');
    const sub = async (c: Client) => (await c.get('/api/me')).body.user.sub as string;
    const find = (c: Client, name = 'Uma Alder', born = '1980') => c.post('/api/setup/identity/search', { name, born });
    // one that nobody has decided about finds itself and is linked at once, as before
    const [first] = (await find(found, 'Lee Alder')).body.candidates;
    expect((await found.post('/api/setup/identity/claim', { ref: first.ref })).body.settled).toBe(true);
    // (a choice offered to an account before an administrator decided about it is worth no more than a new one)
    const [early] = (await find(declined)).body.candidates;

    for (const c of [invited, found]) expect((await admin.post(`/api/admin/users/${await sub(c)}/link`, { unlink: true })).status).toBe(200);
    for (const c of [invited, found]) expect((await c.post('/api/auth/refresh')).status).toBe(200);
    await declined.post('/api/setup/identity/request', { name: 'Hal Thorne', relation: 'A cousin.' });
    const [request] = (await admin.get('/api/admin/identity')).body.requests;
    expect((await admin.post(`/api/admin/identity/requests/${request.id}/decision`, { decision: 'decline' })).status).toBe(200);

    for (const c of [invited, found, declined]) {
      expect((await c.get('/api/setup')).body.identity).toMatchObject({ mode: 'find', approvalFirst: true, askOnly: true });
      // the search says nothing of who is in the record, by name alone or by name and year
      for (const [name, born] of [['Uma Alder', '1980'], ['Bea Alder', '1975'], ['Nobody Atall', '1980']]) {
        const r = await find(c, name, born);
        expect([r.status, r.body.error, r.body.candidates]).toEqual([403, 'ask_administrator', undefined]);
      }
    }
    expect((await declined.post('/api/setup/identity/claim', { ref: early.ref })).body).toMatchObject({ settled: false, identity: { mode: 'waiting', request: { kind: 'claim' } } });
    expect((await declined.get('/api/people/tom')).body.error).toBe('unlinked');
    // the others tell an administrator who they are, who links them again
    expect((await invited.post('/api/setup/identity/request', { name: 'Bea Alder', born: '1975', relation: 'Gus Alder was my father.' })).body.identity.mode).toBe('waiting');
    const mine = (await admin.get('/api/admin/identity')).body.requests.find((r: { email: string }) => r.email === 'bea@family.test');
    expect((await admin.post(`/api/admin/identity/requests/${mine.id}/decision`, { decision: 'approve', existingPersonId: 'bea' })).status).toBe(200);
    expect((await invited.post('/api/setup/identity', { confirm: true })).body.settled).toBe(true);
    expect((await invited.get('/api/people/tom')).status).toBe(200);
  });

  it('(c) nobody matches: a request for the administrators, who make the person and link the account, or decline with a note', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    t.auth.adminCreateUser({ email: 'zoe@family.test', temporaryPassword: TEMP });
    const { c } = await firstSignIn(t, 'zoe@family.test');
    const sub = (await c.get('/api/me')).body.user.sub as string;
    expect((await c.post('/api/setup/identity/request', { name: 'Zoe Quince' })).status).toBe(400); // how are you related?
    const asked = (await c.post('/api/setup/identity/request', { name: 'Zoe Quince', birthSurname: 'Alder', born: '4 July 1990', parents: 'Lee and Uma Alder', relation: 'I am the daughter of Lee Alder.' })).body;
    expect(asked.identity).toMatchObject({ mode: 'waiting', request: { status: 'pending' } });
    // what she sent comes back to her (in any browser of hers), as she typed it
    expect((await c.get('/api/setup')).body.identity.request.details).toMatchObject({ name: 'Zoe Quince', birthSurname: 'Alder', parents: 'Lee and Uma Alder' });
    expect((await c.post('/api/setup/identity/request', { name: 'Zoe Quince', relation: 'again' })).body.error).toBe('already_requested');
    // still nothing of the family
    expect((await c.get('/api/index')).body.error).toBe('unlinked');
    const queue = (await admin.get('/api/admin/identity')).body.requests;
    expect(queue).toEqual([expect.objectContaining({ sub, email: 'zoe@family.test', details: expect.objectContaining({ name: 'Zoe Quince', parents: 'Lee and Uma Alder' }) })]);
    expect((await c.get('/api/admin/identity')).status).toBe(403);
    expect((await c.post(`/api/admin/identity/requests/${queue[0].id}/decision`, { decision: 'approve', person: { name: 'Zoe Quince' } })).status).toBe(403);
    // declined with a note: the member reads it and may ask again
    expect((await admin.post(`/api/admin/identity/requests/${queue[0].id}/decision`, { decision: 'decline', note: 'Please ring me first.' })).body).toMatchObject({ status: 'declined' });
    expect((await c.get('/api/setup')).body.identity).toMatchObject({ mode: 'find', lastRequest: { status: 'declined', note: 'Please ring me first.' } });
    await c.post('/api/setup/identity/request', { name: 'Zoe Quince', born: '4 July 1990', relation: 'Daughter of Lee Alder and Uma Alder.' });
    const second = (await admin.get('/api/admin/identity')).body.requests[0];
    // approved: the person row is made, with the parent links the administrator chose, and the account is hers
    const approved = (await admin.post(`/api/admin/identity/requests/${second.id}/decision`, { decision: 'approve', person: { name: 'Zoe Quince', sex: 'F', born: { d: '4 Jul 1990' }, aka: ['Zoe Alder'] }, parents: ['lee', 'uma'] })).body;
    expect(approved).toMatchObject({ status: 'approved', sub, personId: 'zoe-quince' });
    expect((await admin.post(`/api/admin/identity/requests/${second.id}/decision`, { decision: 'decline' })).body.error).toBe('already_decided');
    // The administrator made that person for her, and every first link is confirmed by the member:
    // she is asked "Is this you?" once, and sees nothing of the family until she has said yes.
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: 'zoe-quince', linkStatus: 'confirmed', settled: false });
    expect((await c.get('/api/index')).body.error).toBe('identity_required');
    expect((await c.get('/api/setup')).body).toMatchObject({ state: 'confirm-identity', settled: false, identity: { mode: 'confirm', person: { name: 'Zoe Quince', birthYear: 1990, parents: expect.arrayContaining(['Lee Alder', 'Uma Alder']) } } });
    expect((await admin.get('/api/admin/users')).body.find((u: { sub: string }) => u.sub === sub)).toMatchObject({ personId: 'zoe-quince', settled: false, setup: 'confirm-identity' });
    expect((await c.post('/api/setup/identity', { confirm: true })).body).toMatchObject({ settled: true, identity: { mode: 'settled' } });
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: 'zoe-quince', settled: true });
    expect((await admin.get('/api/admin/users')).body.find((u: { sub: string }) => u.sub === sub)).toMatchObject({ settled: true });
    // the notices about her requests went when they were decided
    expect((await admin.get('/api/admin/notices')).body.notices.filter((n: { accountId: string; type: string }) => n.accountId === sub && n.type === 'identity-request')).toEqual([]);
    const zoe = (await c.get('/api/people/zoe-quince')).body.person;
    expect(zoe).toMatchObject({ name: 'Zoe Quince', parents: ['lee', 'uma'], living: 1 });
    expect((await c.get('/api/setup')).body).toMatchObject({ state: 'details', identity: { mode: 'settled' } });
    expect((await admin.get('/api/admin/changes?table=person&row=zoe-quince')).body.changes[0]).toMatchObject({ action: 'create', canUndo: true });
  });
});

/* Most living people have no birth year on record: a family of namesakes to find them by name, and to keep
   administrators from adding someone a second time. */
function quillApp() {
  const raw = fixtureRaw();
  const q = (id: string, name: string, extra: Partial<Person> = {}): Person => ({ id, name, sex: 'M', side: 'p', group: 'alder', status: 'confirmed', years: '', rel: '', gen: null, parents: [], spouses: [], src: [], ...extra });
  raw.people.push(
    q('gil-a', 'Gil Quill', { living: 1 }),
    q('gil-b', 'Gil Oren Quill', { living: 1 }),
    q('gil-c', 'Gil Quill', { living: 1, born: { d: '1980' } }),
    q('gil-d', 'Gil Quill', { living: 1, born: { d: '1990' } }),
    q('gil-e', 'Gil Quill', { died: { d: '2001' }, parents: ['nil'] }),
    q('gil-f', 'Gil Quill', { living: 1, minor: 1, parents: ['nil'] }),
    q('gil-g', 'Gidwin Quill', { living: 1, aka: ['Gil Quill'], parents: ['hal'] }),
    q('gil-h', 'Bo Gil Quill', { living: 1 }),
    q('gil-i', 'Gil Quill', { living: 1, parents: ['nil'] }),
    q('gil-j', 'Gil Quill', { living: 1 }),
  );
  return makeApp({ raw });
}
type Card = { name: string; birthYear: number | null; parents: string[] };
type Likely = { personId: string; name: string; born: number | null; living: boolean; minor: boolean; hasAccount: boolean; match: string; parents: string[] };

describe('finding yourself when your birth year is not on record', () => {
  it('matches a name strictly: the surname and the first or a known name, never a middle name alone', () => {
    expect(strictName({ name: 'Gil Quill' }, { name: 'Gil Oren Quill' })).toBe(true);
    expect(strictName({ name: 'gil  QUILL' }, { name: 'Gíl Quill Jr' })).toBe(true);
    expect(strictName({ name: 'Oren Quill' }, { name: 'Gil Oren Quill' })).toBe(false);
    expect(strictName({ name: 'Gil Quill' }, { name: 'Gidwin Quill', aka: ['Gil'] })).toBe(true);
    expect(strictName({ name: 'Gil Quil' }, { name: 'Gil Quill' })).toBe(false);
    expect(strictName({ name: 'Gil Novak', birthSurname: 'Quill' }, { name: 'Gil Quill' })).toBe(true);
    expect(strictName({ name: 'Quill' }, { name: 'Gil Quill' })).toBe(false);
  });

  it('offers living adults with no birth year on a name match, after name-and-year matches, three at most', async () => {
    const t = quillApp();
    await signUpRelative(t, await inviteFor(t, 'gil-i'), 'taken@family.test');
    t.auth.adminCreateUser({ email: 'gil@family.test', temporaryPassword: TEMP });
    const { c } = await firstSignIn(t, 'gil@family.test');
    const search = async (body: Record<string, unknown>): Promise<Card[]> => (await c.post('/api/setup/identity/search', body)).body.candidates;
    // the one born in that year first, then name-only matches (in record order); the cap holds
    const both = await search({ name: 'Gil Quill', born: '1980' });
    expect(both).toEqual([{ ref: expect.any(String), name: 'Gil Quill', birthYear: 1980, parents: [] }, expect.objectContaining({ name: 'Gil Quill', birthYear: null, parents: [] }), expect.objectContaining({ name: 'Gil Oren Quill', birthYear: null })]);
    expect(Object.keys(both[1]).sort()).toEqual(['birthYear', 'name', 'parents', 'ref']);
    // a parent who matches ranks a name-only match first among them
    expect((await search({ name: 'Gil Quill', born: '1980', parentName: 'Hal Fenn' })).map((x) => x.name)).toEqual(['Gil Quill', 'Gidwin Quill', 'Gil Quill']);
    // a year that contradicts the one on record still excludes: only those with no year are left
    const other = await search({ name: 'Gil Quill', born: '4 May 1985' });
    expect(other).toHaveLength(3);
    expect(other.every((x) => x.birthYear === null)).toBe(true);
    // the one with an account, the one who died, the child (all children of Nil Stone) and the middle-name match are never offered,
    // even when the parent's name would put them first
    const nil = await search({ name: 'Gil Quill', born: '1985', parentName: 'Nil' });
    expect(nil.some((x) => x.parents.includes('Nil Stone'))).toBe(false);
    expect(nil.some((x) => x.name === 'Bo Gil Quill')).toBe(false);
    expect(nil).toHaveLength(3);
    // a middle name alone finds nobody without a year
    expect(await search({ name: 'Oren Quill', born: '1985' })).toEqual([]);
  });
});

describe('approving a request to be added when the person is already in the record', () => {
  async function requested(t: ReturnType<typeof makeApp>, email: string) {
    t.auth.adminCreateUser({ email, temporaryPassword: TEMP });
    const { c } = await firstSignIn(t, email);
    await c.post('/api/setup/identity/request', { name: 'Gil Quill', born: '1985', parents: 'Hal Fenn', relation: 'Grandson of Hal Fenn.' });
    return { c, sub: (await c.get('/api/me')).body.user.sub as string };
  }
  const people = async (t: ReturnType<typeof makeApp>) => Number((await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM fh.person'))[0].n);

  it('shows the administrators the likely entries, and linking one makes no new person', async () => {
    const t = quillApp();
    const admin = await signInAdmin(t);
    await signUpRelative(t, await inviteFor(t, 'gil-i'), 'taken@family.test');
    const { c, sub } = await requested(t, 'gil@family.test');
    const req = (await admin.get('/api/admin/identity')).body.requests.find((r: { sub: string }) => r.sub === sub);
    const cands: Likely[] = req.candidates;
    // living or not, children too, with or without an account; the one whose parent matches first; never a middle name alone
    expect(cands[0]).toMatchObject({ personId: 'gil-g', name: 'Gidwin Quill', match: 'name', parents: ['Hal Fenn'], hasAccount: false, living: true });
    expect(cands.map((x) => x.personId).sort()).toEqual(['gil-a', 'gil-b', 'gil-c', 'gil-d', 'gil-e', 'gil-f', 'gil-g', 'gil-i', 'gil-j']);
    expect(cands.find((x) => x.personId === 'gil-i')).toMatchObject({ hasAccount: true });
    expect(cands.find((x) => x.personId === 'gil-e')).toMatchObject({ living: false, died: 2001 });
    expect(cands.find((x) => x.personId === 'gil-f')).toMatchObject({ minor: true });
    expect(cands.find((x) => x.personId === 'gil-c')).toMatchObject({ born: 1980, match: 'name-other-year' });
    expect(cands.slice(-2).map((x) => x.match)).toEqual(['name-other-year', 'name-other-year']);
    // linking goes the existing way: the account is tied to that entry and nobody is added
    const before = await people(t);
    expect((await admin.post(`/api/admin/identity/requests/${req.id}/decision`, { decision: 'approve', existingPersonId: 'gil-g' })).body).toMatchObject({ status: 'approved', sub, personId: 'gil-g' });
    expect(await people(t)).toBe(before);
    expect(await account(t, 'gil@family.test')).toMatchObject({ person_id: 'gil-g' });
    expect((await c.get('/api/setup')).body.identity).toMatchObject({ mode: 'confirm', person: { name: 'Gidwin Quill' } });
  });

  it('will not make a second person of the same name unless the page says so', async () => {
    const t = quillApp();
    const admin = await signInAdmin(t);
    const { sub } = await requested(t, 'gil@family.test');
    const req = (await admin.get('/api/admin/identity')).body.requests.find((r: { sub: string }) => r.sub === sub);
    const before = await people(t);
    const refused = await admin.post(`/api/admin/identity/requests/${req.id}/decision`, { decision: 'approve', person: { name: 'gil  quill' } });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: 'namesake_exists', message: expect.stringContaining('There is already a Gil Quill in the record') });
    expect(refused.body.candidates.length).toBeGreaterThan(0);
    expect(refused.body.candidates.length).toBeLessThanOrEqual(10);
    expect(refused.body.candidates[0]).toMatchObject({ name: 'Gil Quill' });
    expect(await people(t)).toBe(before);
    expect((await t.db.query<{ status: string }>('SELECT status FROM fh.identity_request WHERE id = $1', [req.id]))[0].status).toBe('pending');
    // only an explicit true will do
    expect((await admin.post(`/api/admin/identity/requests/${req.id}/decision`, { decision: 'approve', person: { name: 'Gil Quill' }, allowDuplicate: 'yes' })).body.error).toBe('namesake_exists');
    const made = (await admin.post(`/api/admin/identity/requests/${req.id}/decision`, { decision: 'approve', person: { name: 'Gil Quill' }, allowDuplicate: true })).body;
    expect(made).toMatchObject({ status: 'approved', sub, personId: expect.stringMatching(/^gil-quill/) });
    expect(await people(t)).toBe(before + 1);
    expect(await account(t, 'gil@family.test')).toMatchObject({ person_id: made.personId });
  });
});

describe('the research question in the setup', () => {
  // Lee's branch reaches Hal Fenn (his mother's father), who is not on a direct line: only Lee's consent opens it
  const hal = { personId: 'hal', kind: 'addition', summary: 'A finding', details: 'x', sources: goodSources };
  const ids = (r: Reply) => (r.body.steps as { id: string; status: string }[]).map((x) => `${x.id}:${x.status}`);
  const auditCount = async (t: TestApp) => Number((await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM fh.change_log'))[0].n);

  it('a new member is asked after their details; yes switches consent on exactly as the account switch does, and opens the branch', async () => {
    const t = makeApp();
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test');
    const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test');
    const sub = (await lee.get('/api/me')).body.user.sub as string;
    expect(ids(await lee.get('/api/setup'))).toEqual(['confirm-identity:done', 'details:current', 'research:todo', 'picture:todo', 'life:todo']);
    const asked = await lee.post('/api/setup/step', { step: 'details', action: 'done' });
    expect(asked.body.state).toBe('research');
    expect(ids(asked)).toEqual(['confirm-identity:done', 'details:done', 'research:current', 'picture:todo', 'life:todo']);
    expect((await lee.get('/api/me')).body.user.setup).toBe('research');
    expect((await bea.post('/api/suggestions', hal)).body.error).toBe('branch_closed');
    // an answer is true or false, nothing else
    for (const body of [{}, { consent: 'yes' }, { consent: 1 }]) expect((await lee.post('/api/setup/research', body)).status).toBe(400);

    const logAt = t.log.length, audits = await auditCount(t);
    const yes = await lee.post('/api/setup/research', { consent: true });
    expect(yes.body.state).toBe('picture');
    expect(ids(yes)).toEqual(['confirm-identity:done', 'details:done', 'research:done', 'picture:current', 'life:todo']);
    expect((await lee.get('/api/me')).body.user).toMatchObject({ researchConsent: true, researchConsentAt: new Date(t.now()).toISOString(), setup: 'picture' });
    expect(await account(t, 'lee@family.test')).toMatchObject({ research_consent: true });
    // the branch is open to another member's suggestion (which still waits for an administrator)
    expect((await bea.post('/api/suggestions', hal)).status).toBe(200);
    expect((await bea.get('/api/research/open')).body.branches).toEqual([expect.objectContaining({ personId: 'lee' })]);
    const fromSetup = t.log.slice(logAt).filter((l) => l.event === 'research_consent');
    expect(fromSetup).toEqual([{ event: 'research_consent', fields: { on: true, link: 'confirmed', open: true } }]);
    expect(await auditCount(t)).toBe(audits);

    // the account page's switch: off, then on again, writes the very same record
    t.advance(60_000);
    expect((await lee.patch('/api/me', { researchConsent: false })).body.user).toMatchObject({ researchConsent: false, setup: 'picture' });
    const logOn = t.log.length;
    expect((await lee.patch('/api/me', { researchConsent: true })).body.user).toMatchObject({ researchConsent: true, researchConsentAt: new Date(t.now()).toISOString() });
    expect(t.log.slice(logOn).filter((l) => l.event === 'research_consent')).toEqual(fromSetup);
    expect(await auditCount(t)).toBe(audits);
    // switched off on the account page, the question does not come back
    await lee.patch('/api/me', { researchConsent: false });
    expect((await lee.get('/api/setup')).body.state).toBe('picture');
    expect((await t.app.deps.profiles.get(sub, { fresh: true })).researchConsent).toBe(false);
  });

  it('"Not now" leaves consent off, the branch closed, and is not asked again', async () => {
    const t = makeApp();
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test');
    const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test');
    await lee.post('/api/setup/step', { step: 'details', action: 'skip' });
    expect((await lee.get('/api/setup')).body.state).toBe('research');
    const logAt = t.log.length;
    const no = await lee.post('/api/setup/research', { consent: false });
    expect(no.body.state).toBe('picture');
    expect(ids(no)).toEqual(['confirm-identity:done', 'details:skipped', 'research:done', 'picture:current', 'life:todo']);
    expect(await account(t, 'lee@family.test')).toMatchObject({ research_consent: false });
    expect((await lee.get('/api/me')).body.user).toMatchObject({ researchConsent: false, researchConsentAt: new Date(t.now()).toISOString(), setup: 'picture' });
    expect(t.log.slice(logAt).map((l) => l.event)).not.toContain('research_consent');
    expect((await bea.post('/api/suggestions', hal)).body.error).toBe('branch_closed');
    // through to the end and back again: never asked again
    await lee.post('/api/setup/step', { step: 'picture', action: 'skip' });
    expect((await lee.post('/api/setup/step', { step: 'life', action: 'skip' })).body.state).toBe('done');
    t.advance(86400_000);
    await lee.post('/api/auth/refresh');
    expect((await lee.get('/api/me')).body.user.setup).toBe('done');
    expect((await lee.get('/api/setup')).body).toMatchObject({ state: 'done', steps: expect.arrayContaining([{ id: 'research', status: 'done' }]) });
    // answering again changes nothing: "Not now" never switches consent off, and the time of the first answer stays
    const at = (await account(t, 'lee@family.test')).research_consent_at;
    expect((await lee.post('/api/setup/research', { consent: false })).body.state).toBe('done');
    expect((await account(t, 'lee@family.test')).research_consent_at).toEqual(at);
    // the account page can still say yes later
    expect((await lee.patch('/api/me', { researchConsent: true })).body.user.researchConsent).toBe(true);
    expect((await lee.post('/api/setup/research', { consent: false })).status).toBe(200);
    expect(await account(t, 'lee@family.test')).toMatchObject({ research_consent: true });
  });

  it('an account that already has consent on is not asked', async () => {
    const t = makeApp();
    const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test');
    await lee.patch('/api/me', { researchConsent: true });
    const next = await lee.post('/api/setup/step', { step: 'details', action: 'done' });
    expect(next.body.state).toBe('picture');
    expect(ids(next)).toContain('research:done');
    expect((await lee.get('/api/me')).body.user.setup).toBe('picture');
  });

  it('a member who settled the setup before the question existed is asked it once, alone, and is never blocked by it', async () => {
    const t = makeApp();
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test');
    const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test');
    // as the live accounts are: setup finished (or skipped) long ago, consent never touched
    const sub = (await lee.get('/api/me')).body.user.sub as string;
    await t.db.execute("UPDATE fh.account SET setup_state = 'done', setup_skipped = $2 WHERE id = $1", [sub, ['picture']]);
    t.app.deps.forgetUser(sub);
    expect((await lee.get('/api/me')).body.user).toMatchObject({ settled: true, setup: 'research' });
    const s = (await lee.get('/api/setup')).body;
    expect(s.state).toBe('research');
    // everything else is done or skipped: the app shows the question on its own
    expect(s.steps.filter((x: { id: string; status: string }) => x.id !== 'research').every((x: { status: string }) => x.status === 'done' || x.status === 'skipped')).toBe(true);
    // nothing is closed meanwhile: the record, suggestions, the account page all answer
    expect((await lee.get('/api/index')).status).toBe(200);
    expect((await lee.post('/api/suggestions', { ...hal, personId: 'gus' })).status).toBe(200);
    expect((await lee.patch('/api/me', { givenName: 'Lee' })).status).toBe(200);
    expect((await lee.get('/api/me')).body.user.setup).toBe('research');
    // one answer and it is over
    const no = await lee.post('/api/setup/research', { consent: false });
    expect(no.body.state).toBe('done');
    expect((await lee.get('/api/me')).body.user.setup).toBe('done');
    expect((await bea.post('/api/suggestions', hal)).body.error).toBe('branch_closed');
    // and the other answer, for a second such member, opens their branch
    const uma = await signUpRelative(t, await inviteFor(t, 'uma'), 'uma@family.test');
    const umaSub = (await uma.get('/api/me')).body.user.sub as string;
    await t.db.execute("UPDATE fh.account SET setup_state = 'done' WHERE id = $1", [umaSub]);
    t.app.deps.forgetUser(umaSub);
    expect((await uma.get('/api/me')).body.user.setup).toBe('research');
    expect((await uma.post('/api/setup/research', { consent: true })).body.state).toBe('done');
    expect((await uma.get('/api/me')).body.user).toMatchObject({ setup: 'done', researchConsent: true });
  });

  it('an account waiting for an administrator (a group link\'s claim) is not asked before it is linked', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const { code } = await createGroupInvite(t.db, { label: 'Alder cousins', expiresDays: 7, maxUses: 3 }, 'fixture-admin', t.now());
    const c = new Client(t.app);
    expect((await c.post('/api/auth/register', { email: 'cous@family.test', password: PASSWORD, givenName: 'Cous', familyName: 'In', inviteCode: code })).status).toBe(200);
    expect((await c.post('/api/auth/confirm', { email: 'cous@family.test', code: t.auth.lastCode('cous@family.test'), password: PASSWORD })).status).toBe(200);
    expect((await signIn(t, c, 'cous@family.test')).status).toBe(200);
    const found = (await c.post('/api/setup/identity/search', { name: 'Lee Alder', born: '1980' })).body.candidates;
    if (!found.length) await admin.patch('/api/admin/people/lee', { fields: { born: { d: '1980' } } });
    const again = found.length ? found : (await c.post('/api/setup/identity/search', { name: 'Lee Alder', born: '1980' })).body.candidates;
    const held = (await c.post('/api/setup/identity/claim', { ref: again[0].ref })).body;
    expect(held).toMatchObject({ settled: false, state: 'confirm-identity', identity: { mode: 'waiting' } });
    expect(ids({ body: held } as Reply)).toContain('research:todo');
    expect((await c.get('/api/me')).body.user.setup).toBe('confirm-identity');
    // the question cannot be answered before then either
    expect((await c.post('/api/setup/research', { consent: true })).body.error).toBe('identity_required');
    expect((await c.post('/api/setup/research', { consent: false })).body.error).toBe('identity_required');
    expect(await account(t, 'cous@family.test')).toMatchObject({ research_consent: false, research_consent_at: null });
    // approved: linked and settled; asked after the details like any new member
    const req = (await admin.get('/api/admin/identity')).body.requests[0];
    expect((await admin.post(`/api/admin/identity/requests/${req.id}/decision`, { decision: 'approve' })).status).toBe(200);
    expect((await c.get('/api/setup')).body.state).toBe('details');
    expect((await c.post('/api/setup/step', { step: 'details', action: 'done' })).body.state).toBe('research');
  });
});
