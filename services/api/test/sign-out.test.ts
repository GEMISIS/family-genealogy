/**
 * "Sign out everywhere", by the holder of an account or by an administrator for a member: every browser at once,
 * on every warm function, and (unless they say otherwise) every assistant and personal token. A password reset
 * by itself ends nothing that is open, in Cognito and in the in-memory provider alike.
 */
import { describe, expect, it } from 'vitest';
import { CognitoAuthProvider } from '../src/aws/cognito';
import { createApp } from '../src/router';
import type { Reply, TestApp } from './fixtures';
import { ADMIN_EMAIL, Client, ORIGIN, PASSWORD, inviteFor, makeApp, seedAccount, signIn, signInAdmin, signUpRelative } from './fixtures';

const EMAIL = 'bea@family.test';
const machine = { csrf: false, origin: null, cookies: false } as const;
const mcp = async (t: TestApp, token: string) => (await new Client(t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { ...machine, headers: { authorization: `Bearer ${token}` } })).status;

/** Bea on two devices, with a personal token and a connected app; and a second warm function over the same stores. */
async function world() {
  const t = makeApp();
  const phone = await signUpRelative(t, await inviteFor(t, 'bea'), EMAIL, 'Bea', 'Alder');
  const laptop = new Client(t.app);
  expect((await signIn(t, laptop, EMAIL)).status).toBe(200);
  const sub = (await phone.get('/api/me')).body.user.sub as string;
  const pat = (await phone.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
  const clientId = 'https://desk.example.com/oauth/client.json';
  const grant = await t.app.deps.tokens.issueOAuthTokens({ sub, clientId, scope: 'mcp' });
  const renew = (refresh = grant.refresh_token): Promise<Reply> => new Client(t.app).send('POST', '/oauth/token', new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refresh }).toString(), { ...machine, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const other = createApp({ config: { siteOrigin: ORIGIN, extraOrigins: [], siteTitle: 'Test family', secureCookies: true }, auth: t.auth, verifier: t.auth.verifier(), kv: t.kv, db: t.db, blobs: t.blobs, now: t.now, treeRevalidateMs: 0 });
  /** The laptop's cookies, sent to the other function (which has the account in its cache already). */
  const elsewhere = new Client(other);
  for (const [name, c] of laptop.jar) elsewhere.jar.set(name, { ...c });
  expect((await elsewhere.get('/api/me')).status).toBe(200);
  return { t, phone, laptop, elsewhere, sub, pat, grant, renew };
}
const everywhere = (c: Client, body: unknown = {}) => c.post('/api/me/sign-out-everywhere', body);

describe('sign out everywhere', () => {
  it('ends every browser on every warm function at once, every personal token and every connected app', async () => {
    const { t, phone, laptop, elsewhere, sub, pat, grant, renew } = await world();
    const done = await everywhere(phone);
    expect(done.body).toEqual({ ok: true });
    expect(phone.cookie('fh_id')).toBeUndefined();
    for (const c of [phone, laptop, elsewhere]) {
      expect((await c.get('/api/me')).status).toBe(401);
      expect((await c.post('/api/me/tokens', { label: 'Late' })).status).toBe(401);
      expect((await c.post('/api/auth/refresh')).status).toBe(401);
    }
    expect(await mcp(t, pat)).toBe(401);
    expect(await mcp(t, grant.access_token)).toBe(401);
    expect((await renew()).body.error).toBe('invalid_grant');
    expect(await t.app.deps.tokens.listPersonalTokens(sub)).toEqual([]);
    expect((await t.db.query<{ account_id: string; detail: unknown }>("SELECT account_id, detail FROM fh.change_log WHERE action = 'signed-out-everywhere'"))).toEqual([{ account_id: sub, detail: { assistants: true } }]);
    // signing in again works as usual
    t.advance(60_000);
    expect((await signIn(t, laptop, EMAIL)).status).toBe(200);
    expect((await laptop.get('/api/me')).status).toBe(200);
    expect(await mcp(t, (await laptop.post('/api/me/tokens', { label: 'New' })).body.token)).toBe(200);
  });

  it('with the tick off the assistants keep working and the browsers do not', async () => {
    const { t, phone, laptop, elsewhere, pat, grant, renew } = await world();
    expect((await everywhere(phone, { assistants: 'no' })).status).toBe(400);
    expect((await everywhere(phone, { assistants: false })).status).toBe(200);
    for (const c of [phone, laptop, elsewhere]) expect((await c.get('/api/me')).status).toBe(401);
    expect((await laptop.post('/api/auth/refresh')).status).toBe(401);
    expect(await mcp(t, pat)).toBe(200);
    expect(await mcp(t, grant.access_token)).toBe(200);
    expect((await renew()).status).toBe(200);
  });

  it('an administrator does it for a member, who is told; not for themselves, and a member for nobody', async () => {
    const { t, phone, laptop, elsewhere, sub, pat } = await world();
    const admin = await signInAdmin(t);
    const adminSub = (await admin.get('/api/me')).body.user.sub as string;
    expect((await phone.post(`/api/admin/users/${adminSub}/sign-out`)).status).toBe(403);
    expect((await admin.post(`/api/admin/users/${adminSub}/sign-out`)).body.error).toBe('cannot_change_self');
    expect((await admin.post('/api/admin/users/00000000-0000-4000-8000-000000000000/sign-out')).status).toBe(404);
    expect((await laptop.get('/api/me')).status).toBe(200);

    expect((await admin.post(`/api/admin/users/${sub}/sign-out`, { assistants: false })).body).toEqual({ ok: true });
    for (const c of [phone, laptop, elsewhere]) expect((await c.get('/api/me')).status).toBe(401);
    expect(await mcp(t, pat)).toBe(200);
    expect((await admin.post(`/api/admin/users/${sub}/sign-out`)).status).toBe(200);
    expect(await mcp(t, pat)).toBe(401);
    expect(t.outbox.filter((m) => /signed out everywhere/.test(m.subject)).map((m) => [m.to, /disconnected your assistants/.test(m.text)])).toEqual([[EMAIL, false], [EMAIL, true]]);
    expect((await admin.get('/api/me')).status).toBe(200);
  });

  it('changes nothing when the identity provider cannot be reached, so that it can be tried again', async () => {
    const { t, phone, laptop, pat } = await world();
    const was = t.auth.signOutEverywhere.bind(t.auth);
    t.auth.signOutEverywhere = async () => { throw new Error('unreachable'); };
    expect((await everywhere(phone)).status).toBe(500);
    for (const c of [phone, laptop]) expect((await c.get('/api/me')).status).toBe(200);
    expect(await mcp(t, pat)).toBe(200);
    t.auth.signOutEverywhere = was;
    expect((await everywhere(phone)).status).toBe(200);
  });
});

describe('a password reset ends nothing that is open; both providers agree', () => {
  /** The adapter in front of a stand-in for Cognito that records what it is sent. */
  function cognito() {
    const sent: string[] = [];
    const client = { send: async (c: { constructor: { name: string } }) => { if (c.constructor.name !== 'DescribeUserPoolClientCommand') sent.push(c.constructor.name); return {}; } };
    return { sent, auth: new CognitoAuthProvider('pool', 'client', client as never) };
  }

  it('in memory', async () => {
    const t = makeApp();
    await seedAccount(t, { email: EMAIL, personId: 'bea' });
    const c = new Client(t.app);
    await signIn(t, c, EMAIL);
    const pat = (await c.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
    const o = new Client(t.app);
    await o.post('/api/auth/forgot', { email: EMAIL });
    expect((await o.post('/api/auth/reset', { email: EMAIL, code: t.auth.lastCode(EMAIL), password: `${PASSWORD}x` })).status).toBe(200);
    expect((await c.get('/api/me')).status).toBe(200);
    expect((await c.post('/api/auth/refresh')).status).toBe(200);
    expect(await mcp(t, pat)).toBe(200);
    // the notice says what does end them
    const notice = t.outbox.find((m) => /password was reset/i.test(m.subject))!;
    for (const part of [notice.text, notice.html]) expect(part).toContain('Sign out everywhere');
  });

  it('in Cognito: a reset signs nobody out, "sign out everywhere" and a two-factor reset do', async () => {
    const reset = cognito();
    await reset.auth.reset(EMAIL, '123456', PASSWORD);
    expect(reset.sent).toEqual(['ConfirmForgotPasswordCommand']);
    const out = cognito();
    await out.auth.signOutEverywhere('sub-1');
    expect(out.sent).toEqual(['AdminUserGlobalSignOutCommand']);
    const mfa = cognito();
    await mfa.auth.resetMfa('sub-1');
    expect(mfa.sent).toContain('AdminUserGlobalSignOutCommand');
    // the same three in memory, seen by a refresh token
    const t = makeApp();
    const { sub } = t.auth.seedUser({ email: ADMIN_EMAIL, password: PASSWORD, givenName: 'Ada', familyName: 'Admin', mfa: 'totp' });
    for (const end of [() => t.auth.signOutEverywhere(sub), () => t.auth.resetMfa(sub)]) {
      const { refreshToken } = t.auth.tokensFor(ADMIN_EMAIL);
      await expect(t.auth.refresh(refreshToken!)).resolves.toBeTruthy();
      await end();
      await expect(t.auth.refresh(refreshToken!)).rejects.toMatchObject({ code: 'invalid' });
    }
  });
});

describe('a browser that is signed out keeps no copy of what it was answered', () => {
  it('nor does one whose account was unlinked while it was open', async () => {
    const { t, phone, sub } = await world();
    const admin = await signInAdmin(t);
    expect((await phone.get('/api/index?part=0')).status).toBe(200);
    expect((await admin.post(`/api/admin/users/${sub}/link`, { unlink: true })).status).toBe(200);
    let r = await phone.get('/api/index?part=0');
    if (r.status === 401) { await phone.post('/api/auth/refresh'); r = await phone.get('/api/index?part=0'); }
    expect([r.status, r.body.error, r.headers['clear-site-data']]).toEqual([403, 'unlinked', '"cache"']);
  });

  const told = (r: Reply) => r.headers['clear-site-data'];
  it('is told so when it signs out, here or everywhere, and when it learns that its session is over; never otherwise', async () => {
    const { phone, laptop, t } = await world();
    expect(told(await phone.get('/api/index?part=0'))).toBeUndefined();
    expect(told(await phone.post('/api/auth/refresh'))).toBeUndefined();
    expect(told(await everywhere(phone))).toBe('"cache"');
    const over = await laptop.post('/api/auth/refresh');
    expect([over.status, told(over)]).toEqual([401, '"cache"']);
    // that browser is a stranger's from here on: a visit to the sign-in page does not empty its cache each time
    const visit = await laptop.post('/api/auth/refresh');
    expect([visit.status, told(visit)]).toEqual([401, undefined]);
    t.advance(60_000);
    await signIn(t, laptop, EMAIL);
    const out = await laptop.post('/api/auth/logout');
    // the cache alone: a pending registration or an invite code in this browser's storage is left
    expect([out.body, told(out)]).toEqual([{ ok: true }, '"cache"']);
  });
});
