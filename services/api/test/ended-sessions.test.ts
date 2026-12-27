/**
 * Ending the sessions of an account, whoever does it and why: the ID tokens that are out are refused by every warm
 * function at once, also one issued in the same second or by a clock a little ahead, and whoever may still sign in
 * is not kept out by it.
 */
import { describe, expect, it } from 'vitest';
import { ENDED_MARGIN } from '../src/core/session';
import { createApp } from '../src/router';
import type { TestApp } from './fixtures';
import { Client, ORIGIN, inviteFor, makeApp, seedAccount, signIn, signInAdmin, signUpRelative } from './fixtures';

const EMAIL = 'bea@family.test';
/** Another warm function over the same stores, with what it holds in memory of its own. */
const second = (t: TestApp) => createApp({ config: { siteOrigin: ORIGIN, extraOrigins: [], siteTitle: 'Test family', secureCookies: true }, auth: t.auth, verifier: t.auth.verifier(), kv: t.kv, db: t.db, blobs: t.blobs, now: t.now, treeRevalidateMs: 0 });
const sameCookies = (from: Client, to: Client): Client => {
  for (const [name, c] of from.jar) to.jar.set(name, { ...c });
  return to;
};

type End = 'disable' | 'unlink' | 'role' | 'two-factor' | 'remove' | 'sign-out';
async function end(admin: Client, sub: string, how: End) {
  const at = `/api/admin/users/${sub}`;
  const r = how === 'disable' ? await admin.post(`${at}/disable`, { disabled: true, reason: 'asked to' })
    : how === 'unlink' ? await admin.post(`${at}/link`, { unlink: true })
      : how === 'role' ? await admin.post(`${at}/admin`, { isAdmin: false })
        : how === 'two-factor' ? await admin.post(`${at}/mfa-reset`)
          : how === 'remove' ? await admin.post(`${at}/remove`, { reason: 'asked to' })
            : await admin.post(`${at}/sign-out`);
  expect(r.status, how).toBe(200);
}

/** Bea signed in, seen by two functions, and an administrator. */
async function world(admin: boolean) {
  const t = makeApp();
  const boss = await signInAdmin(t);
  const sub = await seedAccount(t, { email: EMAIL, personId: 'bea', admin });
  const here = new Client(t.app);
  await signIn(t, here, EMAIL);
  const elsewhere = sameCookies(here, new Client(second(t)));
  const reads = admin ? '/api/admin/users' : '/api/index';
  expect((await elsewhere.get(reads)).status).toBe(200);
  return { t, boss, sub, here, elsewhere, reads };
}

describe('what an administrator ends is ended everywhere at once', () => {
  for (const how of ['disable', 'unlink', 'role', 'two-factor', 'remove', 'sign-out'] as End[]) {
    it(how, async () => {
      const { t, boss, sub, here, elsewhere, reads } = await world(how === 'role');
      t.advance(1500);
      await end(boss, sub, how);
      for (const c of [here, elsewhere]) expect((await c.get(reads)).status).toBe(401);
      t.advance(40_000);
      for (const c of [here, elsewhere]) expect((await c.get(reads)).status).toBe(401);
    });
  }

  it('an administrator removed in the very second their token was issued has no rights left', async () => {
    const { t, boss, sub, here } = await world(true);
    t.advance(10_000 - (t.now() % 1000) + 100);
    expect((await here.post('/api/auth/refresh')).status).toBe(200);
    t.advance(700);
    await end(boss, sub, 'role');
    t.advance(50 * 60_000);
    expect((await here.get('/api/admin/users')).status).toBe(401);
    expect((await here.post('/api/admin/invites', { kind: 'group', label: 'Mine', expiresDays: 30 })).status).toBe(401);
  });

  it('a second function does not serve an unlinked account from memory once its session is renewed', async () => {
    const { t, boss, sub, elsewhere } = await world(false);
    t.advance(1500);
    await end(boss, sub, 'unlink');
    const renewed = await elsewhere.post('/api/auth/refresh');
    expect(renewed.status).toBe(200);
    expect(renewed.body.user.personId).toBeNull();
    expect((await elsewhere.get('/api/index')).status).toBe(403);
  });
});

describe('a clock that runs ahead, and signing in again', () => {
  it('refuses a token that a clock two seconds ahead issued just before', async () => {
    const t = makeApp();
    const own = await signUpRelative(t, await inviteFor(t, 'bea'), EMAIL);
    const thief = new Client(t.app);
    t.advance(62_000);
    await signIn(t, thief, EMAIL);
    t.advance(-2000);
    expect((await own.post('/api/me/sign-out-everywhere')).status).toBe(200);
    expect((await thief.get('/api/me')).status).toBe(401);
    t.advance(10_000);
    expect((await thief.get('/api/me')).status).toBe(401);
  });

  it('lets the person sign in again in the same second, on every function, and that session is ended by the next time', async () => {
    const t = makeApp();
    const c = await signUpRelative(t, await inviteFor(t, 'bea'), EMAIL);
    const old = sameCookies(c, new Client(t.app));
    expect((await c.post('/api/me/sign-out-everywhere')).status).toBe(200);
    expect((await signIn(t, c, EMAIL)).status).toBe(200);
    const elsewhere = sameCookies(c, new Client(second(t)));
    for (const x of [c, elsewhere]) expect((await x.get('/api/index')).status).toBe(200);
    expect((await old.get('/api/me')).status).toBe(401);
    // again within the same second: what was let in after the first time is out as well
    expect((await c.post('/api/me/sign-out-everywhere')).status).toBe(200);
    for (const x of [c, elsewhere]) expect((await x.get('/api/index')).status).toBe(401);
  });

  it('a role that changed is picked up with one renewal, not a loop', async () => {
    const { t, boss, sub, here } = await world(true);
    await end(boss, sub, 'role');
    expect((await here.get('/api/me')).status).toBe(401);
    expect((await here.post('/api/auth/refresh')).body.user.isAdmin).toBe(false);
    expect((await here.get('/api/me')).status).toBe(200);
    expect((await here.get('/api/admin/users')).status).toBe(403);
    expect(ENDED_MARGIN).toBeGreaterThanOrEqual(2);
    expect(t.log.some((l) => l.event === 'error')).toBe(false);
  });

  it('a token got just before, and handed over just after, is not let in by the renewal', async () => {
    const t = makeApp();
    const own = await signUpRelative(t, await inviteFor(t, 'bea'), EMAIL);
    const thief = sameCookies(own, new Client(t.app));
    // the thief's renewal has its token from the provider when everything is signed out, and is answered afterwards
    const refresh = t.auth.refresh.bind(t.auth);
    t.auth.refresh = async (token) => {
      t.auth.refresh = refresh;
      const tokens = await refresh(token);
      expect((await own.post('/api/me/sign-out-everywhere')).status).toBe(200);
      return tokens;
    };
    expect((await thief.post('/api/auth/refresh')).status).toBe(401);
    expect((await thief.get('/api/me')).status).toBe(401);
  });
});

describe('what a session made while it was being ended is worth nothing', () => {
  const machine = { csrf: false, origin: null, cookies: false } as const;
  const mcp = async (t: TestApp, token: string) => (await new Client(t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { ...machine, headers: { authorization: `Bearer ${token}` } })).status;
  /** Bea, and somebody with a copy of her cookies. `during(type, …)` runs once, just before an item of that type is stored. */
  async function pair() {
    const t = makeApp();
    const own = await signUpRelative(t, await inviteFor(t, 'bea'), EMAIL);
    const thief = sameCookies(own, new Client(t.app));
    const put = t.kv.put.bind(t.kv);
    const during = (type: string, run: () => Promise<unknown>): void => {
      t.kv.put = async (item, opts) => {
        if (item.type !== type) return put(item, opts);
        t.kv.put = put;
        await run();
        return put(item, opts);
      };
    };
    return { t, own, thief, during };
  }

  it('a personal token stamped just after everything was signed out', async () => {
    const { t, own, thief } = await pair();
    // the session was looked up, then everything is signed out, then the token is made
    const make = t.app.deps.tokens.createPersonalToken;
    t.app.deps.tokens.createPersonalToken = async (...a) => {
      t.app.deps.tokens.createPersonalToken = make;
      expect((await own.post('/api/me/sign-out-everywhere')).status).toBe(200);
      t.advance(5);
      return make(...a);
    };
    const r = await thief.post('/api/me/tokens', { label: 'Mine' });
    expect([r.status, r.body.token]).toEqual([401, undefined]);
    expect([...(await t.kv.queryIndex(`USERTOK#${(await t.auth.listUsers())[0].sub}`))]).toEqual([]);
    expect(t.outbox.some((m) => /token/i.test(m.subject))).toBe(false);
  });

  it('a personal token stamped just before and stored just after', async () => {
    const { t, own, thief, during } = await pair();
    during('token', async () => { expect((await own.post('/api/me/sign-out-everywhere')).status).toBe(200); t.advance(5); });
    expect((await thief.post('/api/me/tokens', { label: 'Mine' })).status).toBe(401);
    expect(await t.app.deps.tokens.listPersonalTokens((await t.auth.listUsers())[0].sub)).toEqual([]);
  });

  it('with the assistants kept, a token from a session that ended is still refused, and one from a new session is made', async () => {
    const { t, own, thief, during } = await pair();
    during('token', async () => { expect((await own.post('/api/me/sign-out-everywhere', { assistants: false })).status).toBe(200); });
    expect((await thief.post('/api/me/tokens', { label: 'Mine' })).status).toBe(401);
    // signed in again within the same second
    await signIn(t, own, EMAIL);
    const mine = await own.post('/api/me/tokens', { label: 'Mine' });
    expect(mine.status).toBe(200);
    expect(await mcp(t, mine.body.token)).toBe(200);
  });

  it('an app allowed by such a session gets no code', async () => {
    const { t, own, thief, during } = await pair();
    const reg = await new Client(t.app).send('POST', '/oauth/register', { redirect_uris: ['http://localhost:4000/cb'], client_name: 'Desk' }, machine);
    const q = { response_type: 'code', client_id: reg.body.client_id as string, redirect_uri: 'http://localhost:4000/cb', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' };
    const page = await thief.get(`/oauth/authorize?${new URLSearchParams(q)}`);
    const csrf = /name="csrf" value="([^"]+)"/.exec(page.raw.body ?? '')![1];
    during('oauth-code', async () => { expect((await own.post('/api/me/sign-out-everywhere', { assistants: false })).status).toBe(200); });
    const r = await thief.send('POST', '/oauth/authorize', new URLSearchParams({ ...q, csrf, decision: 'allow' }).toString(), { headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect(r.status).toBe(401);
    expect(r.raw.body).not.toContain('fhc_');
  });
});

it('an account that has not answered "Is this you?" can sign out everywhere, and do nothing else', async () => {
  const t = makeApp();
  const c = await signUpRelative(t, await inviteFor(t, 'bea'), EMAIL, 'Bea', 'Alder', { confirmIdentity: false });
  const old = sameCookies(c, new Client(t.app));
  expect((await c.post('/api/me/sign-out-everywhere', {}, { csrf: false })).status).toBe(403);
  expect((await c.post('/api/me/tokens', { label: 'x' })).body.error).toBe('identity_required');
  expect((await c.post('/api/me/sign-out-everywhere')).body).toEqual({ ok: true });
  expect((await old.get('/api/me')).status).toBe(401);
  expect((await old.post('/api/auth/refresh')).status).toBe(401);
});
