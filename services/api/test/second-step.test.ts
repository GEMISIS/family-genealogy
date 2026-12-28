/**
 * The second step of signing in where the deployment can email codes: nothing to choose and nothing to set up, an authenticator app
 * for whoever wants one, and an administrator's help for whoever cannot get in.
 */
import { describe, expect, it } from 'vitest';
import { totpNow } from '../src/core/totp';
import type { Reply, TestApp } from './fixtures';
import { Client, ORIGIN, PASSWORD, inviteFor, makeApp, seedAccount, signIn, signInAdmin } from './fixtures';

const EMAIL = 'bea@family.test';
const NEW = 'Another-Horse-7';
const session = (r: Reply) => r.setCookies.some((s) => /^fh_(id|rt)=[^;]/.test(s));
const login = (c: Client, password = PASSWORD, email = EMAIL) => c.post('/api/auth/login', { email, password });
const code = (t: TestApp, c: Client, email = EMAIL) => c.post('/api/auth/mfa/code', { code: t.auth.lastCode(email) });
const setUp = async (t: TestApp, c: Client, body: Record<string, unknown> = {}) => {
  const key = await c.post('/api/auth/app/setup');
  return c.post('/api/auth/app/verify', { code: totpNow(key.body.secret, t.now()), ...body });
};
const mfaOf = async (t: TestApp, sub: string) => (await t.app.deps.profiles.get(sub, { fresh: true })).mfa;

describe('codes by email are what everyone starts with', () => {
  it('registering with a link sent by hand: the code of the registration and a password, and the sign-in goes straight on to its own code', async () => {
    const t = makeApp();
    const c = new Client(t.app);
    await c.post('/api/auth/register', { email: EMAIL, givenName: 'Bea', familyName: 'Alder', inviteCode: await inviteFor(t, 'bea') });
    const registration = t.auth.lastCode(EMAIL);
    const r = await c.post('/api/auth/confirm', { email: EMAIL, code: registration, password: PASSWORD });
    expect(r.body).toMatchObject({ ok: true, next: 'code', factor: 'email' });
    expect(session(r)).toBe(false);
    expect((await c.get('/api/me')).status).toBe(401);
    const done = await code(t, c);
    expect(session(done)).toBe(true);
    // a hand-sent link may have reached somebody else: "Is this you?" is asked before anything of the family opens
    expect(done.body.user).toMatchObject({ personId: 'bea', linkStatus: 'confirmed', settled: false });
    // codes by email are what they have for now; how they want to sign in from here on is still to be said
    expect(done.body.user).toMatchObject({ mfa: 'email', choose: true });
    expect((await c.post('/api/auth/second-step', { choice: 'email' })).body).toEqual({ ok: true, mfa: 'email' });
    expect(await mfaOf(t, done.body.user.sub)).toBe('email');
    expect((await c.get('/api/me')).body.user.choose).toBeUndefined();
    // from then on nothing is new
    t.advance(60_000);
    expect((await login(new Client(t.app))).body).toEqual({ next: 'code', factor: 'email', sentTo: 'b***@f***', canEmail: false });
  });

  it('where the site cannot email codes everything is as it was: an authenticator app, from the sign-in page', async () => {
    const t = makeApp({ auth: { emailCodes: false } });
    const c = new Client(t.app);
    await c.post('/api/auth/register', { email: EMAIL, givenName: 'Bea', familyName: 'Alder', inviteCode: await inviteFor(t, 'bea') });
    expect((await c.post('/api/auth/confirm', { email: EMAIL, code: t.auth.lastCode(EMAIL), password: PASSWORD })).body).toEqual({ ok: true });
    expect((await login(c)).body).toEqual({ next: 'setup', factors: ['totp'] });
  });

  it('accounts that have a second step keep it', async () => {
    const t = makeApp();
    for (const mfa of ['totp', 'both'] as const) {
      const email = `${mfa}@family.test`;
      const sub = await seedAccount(t, { email, personId: mfa === 'totp' ? 'uma' : 'pip', mfa });
      expect((await login(new Client(t.app), PASSWORD, email)).body).toEqual({ next: 'code', factor: 'totp', canEmail: mfa === 'both' });
      expect(await t.auth.factorsOf(sub)).toEqual(mfa === 'both' ? ['totp', 'email'] : ['totp']);
    }
  });
});

describe('an authenticator app instead, or as well', () => {
  it('right after the first emailed code, also before "Is this you?": from then on the app is asked for, and a forgotten password can be reset by email', async () => {
    const t = makeApp();
    const c = new Client(t.app);
    await c.post('/api/auth/register', { email: EMAIL, givenName: 'Bea', familyName: 'Alder', inviteCode: await inviteFor(t, 'bea') });
    await c.post('/api/auth/confirm', { email: EMAIL, code: t.auth.lastCode(EMAIL), password: PASSWORD });
    // nothing before the mailbox has been proved: the password alone does not lead here
    expect((await c.post('/api/auth/app/setup')).status).toBe(401);
    const { sub } = (await code(t, c)).body.user;
    const key = await c.post('/api/auth/app/setup');
    expect(key.body).toEqual({ secret: expect.stringMatching(/^[A-Z2-7]{32}$/), account: EMAIL, issuer: 'Test family', canEmail: true });
    // nothing has changed until a code made with it was seen
    const right = totpNow(key.body.secret, t.now());
    expect((await c.post('/api/auth/app/verify', { code: right === '000000' ? '111111' : '000000' })).body.error).toBe('invalid_code');
    expect(await t.auth.factorsOf(sub)).toEqual(['email']);
    expect((await c.post('/api/auth/app/verify', { code: right })).body).toEqual({ ok: true, mfa: 'totp' });
    expect(await mfaOf(t, sub)).toBe('totp');
    expect((await c.get('/api/me')).status).toBe(200);
    t.advance(60_000);
    expect((await login(new Client(t.app))).body).toEqual({ next: 'code', factor: 'totp', canEmail: false });
    const before = t.auth.lastCode(EMAIL);
    await new Client(t.app).post('/api/auth/forgot', { email: EMAIL });
    expect(t.auth.lastCode(EMAIL)).not.toBe(before);
  });

  it('beside emailed codes, when asked: either signs in, and the mailbox then resets no password', async () => {
    const t = makeApp();
    const sub = await seedAccount(t, { email: EMAIL, personId: 'bea', mfa: 'email' });
    const c = new Client(t.app);
    await signIn(t, c, EMAIL);
    expect((await setUp(t, c, { emailBackup: true })).body.mfa).toBe('totp+email');
    expect(await t.auth.factorsOf(sub)).toEqual(['totp', 'email']);
    t.advance(60_000);
    const again = new Client(t.app);
    expect((await login(again)).body).toEqual({ next: 'code', factor: 'totp', canEmail: true });
    const before = t.auth.lastCode(EMAIL);
    await new Client(t.app).post('/api/auth/forgot', { email: EMAIL });
    expect(t.auth.lastCode(EMAIL)).toBe(before);
  });

  it('is for whoever holds the session: signed out, or without the header every write needs, there is nothing', async () => {
    const t = makeApp();
    await seedAccount(t, { email: EMAIL, personId: 'bea', mfa: 'email' });
    const c = new Client(t.app);
    await signIn(t, c, EMAIL);
    for (const path of ['/api/auth/app/setup', '/api/auth/app/verify']) {
      expect((await new Client(t.app).post(path, { code: '123456' })).status).toBe(401);
      expect((await c.post(path, { code: '123456' }, { csrf: false })).status).toBe(403);
    }
    // a code without a setup that was begun here is not looked at; from then on codes are counted with every other of the day
    expect((await c.post('/api/auth/app/verify', { code: '123456' })).body.error).toBe('password_needed');
    await c.post('/api/auth/app/setup');
    for (let i = 0; i < 40; i++) await c.post('/api/auth/app/verify', { code: 'x' });
    expect((await c.post('/api/auth/app/verify', { code: '123456' })).status).toBe(429);
  });
});

describe('changing a password that is known', () => {
  it('takes the one they have and a session, tells them by email, and leaves the second step as it is', async () => {
    const t = makeApp();
    const sub = await seedAccount(t, { email: EMAIL, personId: 'bea', mfa: 'email' });
    const c = new Client(t.app);
    expect((await c.post('/api/auth/password', { current: PASSWORD, password: NEW })).status).toBe(401);
    await signIn(t, c, EMAIL);
    expect((await c.get('/api/me')).body.user.mfa).toBe('email');
    expect((await c.post('/api/auth/password', { current: 'Wrong-Horse-99', password: NEW })).body.error).toBe('wrong_password');
    expect((await c.post('/api/auth/password', { current: PASSWORD, password: 'weak' })).body.error).toBe('weak_password');
    expect(t.outbox).toEqual([]);
    expect((await c.post('/api/auth/password', { current: PASSWORD, password: NEW })).body).toEqual({ ok: true });
    expect(t.outbox.map((m) => m.subject)).toEqual(['Your password was changed · Test family']);
    expect((await login(new Client(t.app))).status).toBe(401);
    expect((await login(new Client(t.app), NEW)).body.factor).toBe('email');
    expect(await t.auth.factorsOf(sub)).toEqual(['email']);
    for (let i = 0; i < 40; i++) await c.post('/api/auth/password', { current: 'Wrong-Horse-99', password: PASSWORD });
    expect((await c.post('/api/auth/password', { current: NEW, password: PASSWORD })).status).toBe(429);
  });
});

describe('"Help them sign in again"', () => {
  async function world(mfa: 'email' | 'totp' = 'email') {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const sub = await seedAccount(t, { email: EMAIL, personId: 'bea', mfa });
    const here = new Client(t.app);
    await signIn(t, here, EMAIL);
    const help = async () => {
      const r = await admin.post(`/api/admin/users/${sub}/mfa-reset`);
      const mail = t.outbox.filter((m) => m.to === EMAIL).at(-1)!;
      return { r, mail, link: /\/new-password#(\S+)/.exec(mail.text)![1] };
    };
    return { t, admin, sub, here, help, choose: (c: Client, link: unknown, password = NEW) => c.post('/api/auth/new-password-link', { link, password }) };
  }

  it('a forgotten password: one press, one email, a new password and its code', async () => {
    const { t, here, help, choose, sub } = await world();
    const { r, mail, link } = await help();
    expect(r.body).toEqual({ ok: true, sent: true });
    expect(mail.subject).toBe('Let’s get you signed in again · Test family');
    for (const said of ['Choose a new password', 'We email you a code', 'works once, for 3 days', `${ORIGIN}/new-password#`, 'Did you not ask anybody for help?']) expect(mail.text).toContain(said);
    expect(mail.html).toContain(`href="${ORIGIN}/new-password#${link}"`);
    // signed out everywhere, as before
    expect((await here.get('/api/me')).status).toBe(401);
    expect((await here.post('/api/auth/refresh')).status).toBe(401);

    const c = new Client(t.app);
    expect((await choose(c, link, 'weak')).body.error).toBe('weak_password');
    const chosen = await choose(c, link);
    expect(chosen.body).toMatchObject({ next: 'code', factor: 'email' });
    // the link is the password's part only: without the code there is no session
    expect(session(chosen)).toBe(false);
    expect((await c.get('/api/me')).status).toBe(401);
    expect((await code(t, c)).body.user.personId).toBe('bea');
    // (they are asked anew how they want to sign in)
    expect(await mfaOf(t, sub)).toBe('choosing');
    // once
    expect((await choose(new Client(t.app), link, 'Third-Horse-55')).body.error).toBe('link_invalid');
    expect((await login(new Client(t.app), PASSWORD)).status).toBe(401);
    expect((await login(new Client(t.app), NEW)).status).toBe(200);
  });

  it('a lost phone: the old app is worth nothing, codes come by email, and signing in with the password ends the link', async () => {
    const { t, help, choose, sub } = await world('totp');
    const { link } = await help();
    expect(await t.auth.factorsOf(sub)).toEqual(['email']);
    const c = new Client(t.app);
    expect((await login(c)).body).toMatchObject({ next: 'code', factor: 'email' });
    expect((await code(t, c)).status).toBe(200);
    expect((await choose(new Client(t.app), link)).body.error).toBe('link_invalid');
  });

  it('only the newest link works, for three days, for that account; and no made-up one', async () => {
    const { t, help, choose, sub } = await world();
    const first = (await help()).link, second = (await help()).link;
    const other = await seedAccount(t, { email: 'lee@family.test', personId: 'lee' });
    for (const bad of [first, `${other}.${second.split('.')[1]}`, `${sub}.`, sub, 'x'.repeat(5000), '', null, 7, `${second}.x`]) expect((await choose(new Client(t.app), bad)).body.error, String(bad).slice(0, 20)).toBe('link_invalid');
    t.advance(3 * 86400_000 + 1000);
    expect((await choose(new Client(t.app), second)).body.error).toBe('link_invalid');
    expect((await login(new Client(t.app))).status).toBe(200);
  });

  it('the rule stands: asking for a reset sends nothing to a mailbox that is the second step, before the help and after it', async () => {
    const { t, help } = await world();
    const before = t.auth.lastCode(EMAIL);
    const anon = new Client(t.app);
    expect((await anon.post('/api/auth/forgot', { email: EMAIL })).body).toEqual({ ok: true });
    await help();
    t.advance(6 * 60_000);
    expect((await anon.post('/api/auth/forgot', { email: EMAIL })).body).toEqual({ ok: true });
    expect(t.auth.lastCode(EMAIL)).toBe(before);
  });

  it('is not for a disabled account, and neither the link nor the address is written down', async () => {
    const { t, admin, help, choose, sub } = await world();
    const { link } = await help();
    await admin.post(`/api/admin/users/${sub}/disable`, { disabled: true, reason: 'x' });
    expect((await choose(new Client(t.app), link)).body.error).toBe('link_invalid');
    const kept = JSON.stringify([t.log, await t.db.query('SELECT * FROM fh.change_log')]);
    for (const secret of [link, link.split('.')[1], EMAIL]) expect(kept).not.toContain(secret);
    expect(JSON.stringify(await t.kv.query(`SIGNINHELP#${sub}`))).not.toContain(link.split('.')[1]);
  });
});
