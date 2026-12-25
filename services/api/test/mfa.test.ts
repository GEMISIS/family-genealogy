/**
 * Two-factor sign-in, on the in-memory identity provider: every step the provider can ask for
 * (authenticator code, emailed code, a choice between them, enrolment), what a wrong code and too
 * many of them do, the admin's reset, and above all that no session cookie exists before the second
 * factor has succeeded.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, totpAt, totpNow } from '../src/core/totp';
import { MemoryAuthProvider } from '../src/memory/auth';
import type { KVItem } from '../src/ports';
import type { Reply, TestApp } from './fixtures';
import { ADMIN_EMAIL, Client, PASSWORD, makeApp, signIn, signInAdmin } from './fixtures';

const EMAIL = 'rel@family.test';
const SESSION_COOKIE = /^fh_(id|rt)=[^;]/;
const hasSession = (r: Reply) => r.setCookies.some((s) => SESSION_COOKIE.test(s));

function seed(t: TestApp, mfa?: 'totp' | 'email' | 'both', email = EMAIL) {
  return t.auth.seedUser({ email, password: PASSWORD, givenName: 'Rel', familyName: 'Ative', mfa });
}
const password = (c: Client, email = EMAIL) => c.post('/api/auth/login', { email, password: PASSWORD });
/** A six-digit code that is certainly not the right one. */
const wrong = (right: string | undefined) => (right === '000000' ? '111111' : '000000');
/** Not signed in: no session cookie in the jar and the API says so. */
async function expectSignedOut(c: Client): Promise<void> {
  expect(c.cookie('fh_id')).toBeUndefined();
  expect(c.cookie('fh_rt')).toBeUndefined();
  expect((await c.get('/api/me')).status).toBe(401);
  expect((await c.post('/api/auth/refresh')).status).toBe(401);
}

describe('authenticator codes (RFC 6238)', () => {
  it('computes the reference codes and round-trips base32', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq').toString()).toBe('12345678901234567890');
    // RFC 6238 appendix B, SHA-1, truncated to six digits
    expect(totpNow(secret, 59_000)).toBe('287082');
    expect(totpNow(secret, 1111111109_000)).toBe('081804');
    expect(totpNow(secret, 20000000000_000)).toBe('353130');
    expect(totpAt(secret, 1)).toBe('287082');
    expect(() => base32Decode('not base32!')).toThrow();
  });
});

describe('first sign-in: setting up the second factor', () => {
  it('authenticator app: key → first code → signed in; no session cookie at any earlier step', async () => {
    const t = makeApp();
    const user = seed(t);
    const c = new Client(t.app);

    const first = await password(c);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ next: 'setup', factors: ['totp', 'email'] });
    expect(first.setCookies).toHaveLength(1);
    expect(first.setCookies[0]).toMatch(/^fh_mfa=[A-Za-z0-9_-]{43}; HttpOnly; Secure; SameSite=Strict; Path=\/api\/auth; Max-Age=900$/);
    await expectSignedOut(c);
    expect((await c.get('/api/auth/mfa')).body).toEqual(first.body);

    // a code cannot be entered before there is anything to check it against
    expect((await c.post('/api/auth/mfa/code', { code: '123456' })).body.error).toBe('setup_required');
    expect((await c.post('/api/auth/mfa/setup/verify', { code: '123456' })).body.error).toBe('not_in_setup');

    const key = await c.post('/api/auth/mfa/setup/totp');
    expect(key.status).toBe(200);
    expect(Object.keys(key.body).sort()).toEqual(['account', 'issuer', 'secret']);
    expect(key.body.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(key.body).toMatchObject({ account: EMAIL, issuer: 'Test family' });
    expect(key.headers['cache-control']).toBe('no-store');
    expect(hasSession(key)).toBe(false);
    // the page was reloaded, or the phone came back from the authenticator app: the same key
    expect((await c.post('/api/auth/mfa/setup/totp')).body.secret).toBe(key.body.secret);
    await expectSignedOut(c);

    const bad = await c.post('/api/auth/mfa/setup/verify', { code: wrong(totpNow(key.body.secret, t.now())) });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('invalid_code');
    expect(hasSession(bad)).toBe(false);
    await expectSignedOut(c);

    const done = await c.post('/api/auth/mfa/setup/verify', { code: totpNow(key.body.secret, t.now()) });
    expect(done.status).toBe(200);
    expect(done.body.user).toMatchObject({ email: EMAIL });
    expect(done.setCookies.map((s) => s.split('=')[0]).sort()).toEqual(['fh_id', 'fh_mfa', 'fh_rt']);
    expect(done.setCookies.find((s) => s.startsWith('fh_mfa='))).toMatch(/^fh_mfa=; .*Max-Age=0$/);
    expect((await c.get('/api/me')).status).toBe(200);
    expect(c.cookie('fh_mfa')).toBeUndefined();

    // the pending sign-in is gone, and what the site recorded is on the profile
    expect((await c.get('/api/auth/mfa')).status).toBe(404);
    expect(await t.app.deps.profiles.get(user.sub, { fresh: true })).toMatchObject({ mfa: 'totp', mfaSetAt: new Date(t.now()).toISOString() });
    expect(t.log.find((l) => l.event === 'mfa_enrolled')?.fields).toEqual({ sub: user.sub, mfa: 'totp' });
    expect(await t.auth.factorsOf(user.sub)).toEqual(['totp']);

    // from now on the password leads to the code prompt
    t.advance(60_000);
    const again = new Client(t.app);
    expect((await password(again)).body).toEqual({ next: 'code', factor: 'totp', canEmail: false });
  });

  it('emailed codes instead: the choice is recorded, and the first code arrives at the next sign-in', async () => {
    const t = makeApp();
    const user = seed(t);
    const c = new Client(t.app);
    await password(c);
    const chosen = await c.post('/api/auth/mfa/setup/email');
    expect(chosen.status).toBe(200);
    expect(chosen.body).toEqual({ next: 'signin' });
    expect(hasSession(chosen)).toBe(false);
    await expectSignedOut(c);
    expect(await t.app.deps.profiles.get(user.sub, { fresh: true })).toMatchObject({ mfa: 'email' });
    expect(t.auth.lastCode(EMAIL)).toBeUndefined(); // nothing was sent yet

    const first = await password(c);
    expect(first.body).toEqual({ next: 'code', factor: 'email', sentTo: 'r***@f***', canEmail: false });
    await expectSignedOut(c);
    const done = await c.post('/api/auth/mfa/code', { code: t.auth.lastCode(EMAIL) });
    expect(done.status).toBe(200);
    expect(hasSession(done)).toBe(true);
    expect(done.body.user.email).toBe(EMAIL);
    expect((await c.get('/api/me')).status).toBe(200);
  });

  it('authenticator app with emailed codes as a backup: later sign-ins may use either', async () => {
    const t = makeApp();
    const user = seed(t);
    const c = new Client(t.app);
    await password(c);
    const key = await c.post('/api/auth/mfa/setup/totp');
    const done = await c.post('/api/auth/mfa/setup/verify', { code: totpNow(key.body.secret, t.now()), emailBackup: true });
    expect(done.status).toBe(200);
    expect(await t.auth.factorsOf(user.sub)).toEqual(['totp', 'email']);
    expect(await t.app.deps.profiles.get(user.sub, { fresh: true })).toMatchObject({ mfa: 'totp+email' });
    t.advance(60_000);
    expect((await password(new Client(t.app))).body).toEqual({ next: 'code', factor: 'totp', canEmail: true });
  });

  it('a site without SES offers the authenticator app only', async () => {
    const t = makeApp({ auth: { emailCodes: false } });
    const user = seed(t);
    const c = new Client(t.app);
    expect((await password(c)).body).toEqual({ next: 'setup', factors: ['totp'] });
    const refused = await c.post('/api/auth/mfa/setup/email');
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('email_code_unavailable');
    const key = await c.post('/api/auth/mfa/setup/totp');
    // asking for the backup changes nothing where it cannot exist
    expect((await c.post('/api/auth/mfa/setup/verify', { code: totpNow(key.body.secret, t.now()), emailBackup: true })).status).toBe(200);
    expect(await t.auth.factorsOf(user.sub)).toEqual(['totp']);
    expect(await t.app.deps.profiles.get(user.sub, { fresh: true })).toMatchObject({ mfa: 'totp' });
  });

  it('a provider that hands out one-time tokens after the password still gets no cookie set: enrol, then sign in again', async () => {
    const t = makeApp({ auth: { firstSignIn: 'tokens' } });
    seed(t);
    const c = new Client(t.app);
    const first = await password(c);
    expect(first.body).toEqual({ next: 'setup', factors: ['totp', 'email'] });
    await expectSignedOut(c);
    const key = await c.post('/api/auth/mfa/setup/totp');
    const enrolled = await c.post('/api/auth/mfa/setup/verify', { code: totpNow(key.body.secret, t.now()) });
    expect(enrolled.status).toBe(200);
    expect(enrolled.body).toEqual({ next: 'signin' });
    expect(hasSession(enrolled)).toBe(false);
    await expectSignedOut(c);

    const second = await password(c);
    expect(second.body).toEqual({ next: 'code', factor: 'totp', canEmail: false });
    const done = await c.post('/api/auth/mfa/code', { code: t.auth.totpCode(EMAIL) });
    expect(hasSession(done)).toBe(true);
  });
});

describe('signing in with a second factor', () => {
  it('authenticator code: wrong is refused, right signs in, and a used code does not work again', async () => {
    const t = makeApp();
    seed(t, 'totp');
    const c = new Client(t.app);
    const first = await password(c);
    expect(first.body).toEqual({ next: 'code', factor: 'totp', canEmail: false });
    expect(hasSession(first)).toBe(false);
    await expectSignedOut(c);

    const right = t.auth.totpCode(EMAIL);
    for (const code of [wrong(right), '12345', 'abcdef', undefined]) {
      const bad = await c.post('/api/auth/mfa/code', { code });
      expect(bad.status, String(code)).toBe(400);
      expect(bad.body.error).toBe('invalid_code');
      expect(bad.setCookies).toEqual([]);
    }
    await expectSignedOut(c);

    const done = await c.post('/api/auth/mfa/code', { code: ` ${right.slice(0, 3)} ${right.slice(3)} ` }); // as people type it
    expect(done.status).toBe(200);
    expect(done.body.user.email).toBe(EMAIL);
    expect(hasSession(done)).toBe(true);
    expect((await c.get('/api/me')).status).toBe(200);
    // the finished sign-in cannot be continued
    expect((await c.post('/api/auth/mfa/code', { code: right })).status).toBe(401);

    // the same code, in the same half minute, from someone who also has the password
    const thief = new Client(t.app);
    await password(thief);
    const replay = await thief.post('/api/auth/mfa/code', { code: right });
    expect(replay.status).toBe(400);
    await expectSignedOut(thief);
  });

  it('emailed code: sent on the password, wrong is refused, right signs in, and it works once', async () => {
    const t = makeApp();
    seed(t, 'email');
    const c = new Client(t.app);
    const first = await password(c);
    expect(first.body).toEqual({ next: 'code', factor: 'email', sentTo: 'r***@f***', canEmail: false });
    const code = t.auth.lastCode(EMAIL)!;
    expect(code).toMatch(/^[0-9]{6}$/);
    expect(JSON.stringify(first.body)).not.toContain(code);
    await expectSignedOut(c);

    const bad = await c.post('/api/auth/mfa/code', { code: wrong(code) });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'invalid_code', message: 'That code did not work. Use the code from the newest email.' });
    await expectSignedOut(c);
    // there is nothing to switch to
    expect((await c.post('/api/auth/mfa/email')).body.error).toBe('email_code_unavailable');

    const done = await c.post('/api/auth/mfa/code', { code });
    expect(done.status).toBe(200);
    expect(hasSession(done)).toBe(true);

    const other = new Client(t.app);
    await password(other); // sends a new code
    expect((await other.post('/api/auth/mfa/code', { code })).status).toBe(t.auth.lastCode(EMAIL) === code ? 200 : 400);
  });

  it('both factors: the authenticator is asked for, and "use an emailed code instead" sends one', async () => {
    const t = makeApp();
    seed(t, 'both');
    const c = new Client(t.app);
    const first = await password(c);
    expect(first.body).toEqual({ next: 'code', factor: 'totp', canEmail: true });
    expect(t.auth.lastCode(EMAIL)).toBeUndefined();

    const switched = await c.post('/api/auth/mfa/email');
    expect(switched.status).toBe(200);
    expect(switched.body).toEqual({ next: 'code', factor: 'email', sentTo: 'r***@f***', canEmail: false });
    expect(hasSession(switched)).toBe(false);
    await expectSignedOut(c);
    expect((await c.get('/api/auth/mfa')).body).toEqual(switched.body);
    // the authenticator code is no longer what this sign-in waits for
    expect((await c.post('/api/auth/mfa/code', { code: t.auth.totpCode(EMAIL) })).status).toBe(t.auth.totpCode(EMAIL) === t.auth.lastCode(EMAIL) ? 200 : 400);
    const done = await c.post('/api/auth/mfa/code', { code: t.auth.lastCode(EMAIL) });
    expect(done.status).toBe(200);
    expect(hasSession(done)).toBe(true);

    // typing an authenticator code works straight away too
    t.advance(60_000);
    const app = new Client(t.app);
    await password(app);
    expect((await app.post('/api/auth/mfa/code', { code: t.auth.totpCode(EMAIL) })).status).toBe(200);

    // once a code has been tried, the emailed code needs a fresh sign-in
    t.advance(60_000);
    const late = new Client(t.app);
    await password(late);
    expect((await late.post('/api/auth/mfa/code', { code: wrong(t.auth.totpCode(EMAIL)) })).status).toBe(400);
    expect((await late.get('/api/auth/mfa')).body).toEqual({ next: 'code', factor: 'totp', canEmail: false });
    expect((await late.post('/api/auth/mfa/email')).status).toBe(409);
  });

  it('needs the handle cookie of the browser that gave the password, and the CSRF header like every write', async () => {
    const t = makeApp();
    seed(t, 'totp');
    const c = new Client(t.app);
    await password(c);
    const code = t.auth.totpCode(EMAIL);
    const stranger = new Client(t.app);
    for (const path of ['/api/auth/mfa/code', '/api/auth/mfa/email', '/api/auth/mfa/setup/totp', '/api/auth/mfa/setup/verify', '/api/auth/mfa/setup/email']) {
      const r = await stranger.post(path, { code });
      expect(r.status, path).toBe(401);
      expect(r.body.error).toBe('signin_expired');
      expect((await c.post(path, { code }, { csrf: false })).status, path).toBe(403);
      expect((await c.post(path, { code }, { origin: 'https://evil.test' })).status, path).toBe(403);
    }
    expect((await stranger.get('/api/auth/mfa')).status).toBe(404);
    stranger.jar.set('fh_mfa', { value: 'A'.repeat(43), path: '/api/auth' });
    expect((await stranger.post('/api/auth/mfa/code', { code })).status).toBe(401);
    expect((await c.post('/api/auth/mfa/code', { code })).status).toBe(200);
  });

  it('keeps the provider session on the server: the table has it, the browser never sees it', async () => {
    const t = makeApp();
    seed(t, 'totp');
    const c = new Client(t.app);
    const first = await password(c);
    const handle = c.cookie('fh_mfa')!;
    const items = await t.kv.query<KVItem & { pending: { session: string } }>(`SIGNIN#${createHash('sha256').update(handle).digest('hex')}`);
    expect(items).toHaveLength(1);
    expect(items[0].pending.session.length).toBeGreaterThan(20);
    expect(items[0].ttl).toBe(Math.floor(t.now() / 1000) + 900);
    const seen = JSON.stringify([first.body, first.setCookies, (await c.get('/api/auth/mfa')).body]);
    expect(seen).not.toContain(items[0].pending.session);
    // the handle itself is not stored, only its hash
    expect(JSON.stringify(items)).not.toContain(handle);
  });

  it('a new password sign-in replaces the one that was waiting', async () => {
    const t = makeApp();
    seed(t, 'totp');
    const c = new Client(t.app);
    await password(c);
    const old = c.cookie('fh_mfa')!;
    await password(c);
    expect(c.cookie('fh_mfa')).not.toBe(old);
    const stale = new Client(t.app);
    stale.jar.set('fh_mfa', { value: old, path: '/api/auth' });
    expect((await stale.post('/api/auth/mfa/code', { code: t.auth.totpCode(EMAIL) })).status).toBe(401);
  });
});

describe('limits on code attempts', () => {
  it('five wrong codes end the sign-in: even the right code then needs the password again', async () => {
    const t = makeApp();
    seed(t, 'totp');
    const c = new Client(t.app);
    await password(c);
    const right = t.auth.totpCode(EMAIL);
    for (let i = 1; i <= 4; i++) expect((await c.post('/api/auth/mfa/code', { code: wrong(right) })).status, `try ${i}`).toBe(400);
    const fifth = await c.post('/api/auth/mfa/code', { code: wrong(right) });
    expect(fifth.status).toBe(429);
    expect(fifth.body.error).toBe('too_many_attempts');
    expect(fifth.setCookies).toEqual(['fh_mfa=; HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=0']);
    const after = await c.post('/api/auth/mfa/code', { code: right });
    expect(after.status).toBe(401);
    await expectSignedOut(c);
    expect(t.log.some((l) => l.event === 'signin_code_limit')).toBe(true);
    // starting again works
    expect((await signIn(t, c, EMAIL)).status).toBe(200);
  });

  it('wrong codes while enrolling count the same way', async () => {
    const t = makeApp();
    seed(t);
    const c = new Client(t.app);
    await password(c);
    const key = await c.post('/api/auth/mfa/setup/totp');
    const bad = wrong(totpNow(key.body.secret, t.now()));
    for (let i = 1; i <= 4; i++) expect((await c.post('/api/auth/mfa/setup/verify', { code: bad })).status).toBe(400);
    expect((await c.post('/api/auth/mfa/setup/verify', { code: bad })).status).toBe(429);
    expect((await c.post('/api/auth/mfa/setup/verify', { code: totpNow(key.body.secret, t.now()) })).status).toBe(401);
    await expectSignedOut(c);
  });

  it('an account gets thirty code attempts a day, however many sign-ins they are spread over', async () => {
    const t = makeApp();
    seed(t, 'totp');
    seed(t, 'totp', 'other@family.test');
    let tried = 0;
    while (tried < 30) {
      const c = new Client(t.app);
      await password(c);
      for (let i = 0; i < 3 && tried < 30; i++, tried++) expect((await c.post('/api/auth/mfa/code', { code: wrong(t.auth.totpCode(EMAIL)) })).status).toBe(400);
    }
    const c = new Client(t.app);
    await password(c);
    const locked = await c.post('/api/auth/mfa/code', { code: t.auth.totpCode(EMAIL) });
    expect(locked.status).toBe(429);
    expect(locked.body.error).toBe('too_many_attempts');
    await expectSignedOut(c);
    // someone else is not affected, and tomorrow is another day
    expect((await signIn(t, new Client(t.app), 'other@family.test')).status).toBe(200);
    t.advance(24 * 3600_000);
    expect((await signIn(t, new Client(t.app), EMAIL)).status).toBe(200);
  });

  it('a sign-in that waits longer than fifteen minutes has to start again', async () => {
    const t = makeApp();
    seed(t, 'totp');
    const c = new Client(t.app);
    await password(c);
    t.advance(15 * 60_000 + 1000);
    const late = await c.post('/api/auth/mfa/code', { code: t.auth.totpCode(EMAIL) });
    expect(late.status).toBe(401);
    expect(late.body.error).toBe('signin_expired');
    expect((await c.get('/api/auth/mfa')).status).toBe(404);
  });
});

describe('an admin resets a member’s two-factor sign-in', () => {
  it('signs the member out, puts them back into enrolment, and records who did it and when', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const user = seed(t, 'totp');
    const member = new Client(t.app);
    expect((await signIn(t, member, EMAIL)).status).toBe(200);
    // the factor was set up in the user pool, not through the site: it is on record from its first use
    expect((await admin.get('/api/admin/users')).body.find((u: { sub: string }) => u.sub === user.sub)).toMatchObject({ mfa: 'totp', mfaSetAt: null });

    t.advance(60_000);
    const adminSub = (await t.auth.listUsers()).find((u) => u.email === ADMIN_EMAIL)!.sub;
    const reset = await admin.post(`/api/admin/users/${user.sub}/mfa-reset`);
    expect(reset.status).toBe(200);
    expect(reset.body).toEqual({ ok: true });
    expect(t.log.find((l) => l.event === 'mfa_reset')?.fields).toEqual({ target: user.sub, by: adminSub });
    expect(await t.app.deps.profiles.get(user.sub, { fresh: true })).toMatchObject({ mfaResetAt: new Date(t.now()).toISOString(), mfaResetBy: adminSub, validAfter: Math.floor(t.now() / 1000) });
    expect(await t.auth.factorsOf(user.sub)).toEqual([]);

    // the member's open session ends: the ID token is too old and the refresh token is revoked
    expect((await member.get('/api/me')).status).toBe(401);
    expect((await member.post('/api/auth/refresh')).status).toBe(401);

    // the next sign-in is enrolment again, with a new key; the old authenticator is worth nothing
    t.advance(60_000);
    const first = await password(member);
    expect(first.body).toEqual({ next: 'setup', factors: ['totp', 'email'] });
    const key = await member.post('/api/auth/mfa/setup/totp');
    const done = await member.post('/api/auth/mfa/setup/verify', { code: totpNow(key.body.secret, t.now()) });
    expect(done.status).toBe(200);
    expect((await member.get('/api/me')).status).toBe(200);
    const row = (await admin.get('/api/admin/users')).body.find((u: { sub: string }) => u.sub === user.sub);
    expect(row).toMatchObject({ mfa: 'totp', mfaSetAt: new Date(t.now()).toISOString() });
    expect(row.mfaResetAt).toBeTruthy();
  });

  it('is for admins only, never on oneself, and only for accounts that exist', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const user = seed(t, 'totp');
    const member = new Client(t.app);
    await signIn(t, member, EMAIL);
    const adminSub = (await t.auth.listUsers()).find((u) => u.email === ADMIN_EMAIL)!.sub;
    expect((await member.post(`/api/admin/users/${adminSub}/mfa-reset`)).status).toBe(403);
    expect((await new Client(t.app).post(`/api/admin/users/${user.sub}/mfa-reset`)).status).toBe(401);
    const self = await admin.post(`/api/admin/users/${adminSub}/mfa-reset`);
    expect(self.status).toBe(400);
    expect(self.body.error).toBe('cannot_change_self');
    expect((await admin.post('/api/admin/users/00000000-0000-4000-8000-000000000000/mfa-reset')).status).toBe(404);
    expect((await admin.post(`/api/admin/users/${user.sub}/mfa-reset`, {}, { csrf: false })).status).toBe(403);
    expect(await t.auth.factorsOf(user.sub)).toEqual(['totp']);
  });
});

describe('password reset and the second factor', () => {
  it('sends no reset code to a mailbox that is also the second factor, until an admin has reset it', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const byApp = seed(t, 'totp', 'app@family.test');
    const byMail = seed(t, 'email', 'mail@family.test');
    const both = seed(t, 'both', 'both@family.test');
    const anon = new Client(t.app);
    for (const email of ['app@family.test', 'mail@family.test', 'both@family.test']) expect((await anon.post('/api/auth/forgot', { email })).body).toEqual({ ok: true });
    expect(t.auth.lastCode('app@family.test')).toMatch(/^[0-9]{6}$/);
    expect(t.auth.lastCode('mail@family.test')).toBeUndefined();
    expect(t.auth.lastCode('both@family.test')).toBeUndefined();
    expect(byApp.sub).not.toBe(both.sub);

    expect((await admin.post(`/api/admin/users/${byMail.sub}/mfa-reset`)).status).toBe(200);
    await anon.post('/api/auth/forgot', { email: 'mail@family.test' });
    const code = t.auth.lastCode('mail@family.test')!;
    expect((await anon.post('/api/auth/reset', { email: 'mail@family.test', code, password: 'Brand-New-Pass-2' })).body).toEqual({ ok: true });
    // and the new password leads to enrolment, not to a session
    const c = new Client(t.app);
    expect((await c.post('/api/auth/login', { email: 'mail@family.test', password: 'Brand-New-Pass-2' })).body.next).toBe('setup');
    await expectSignedOut(c);
  });
});

describe('what is written down', () => {
  it('never logs a code, an authenticator key, a handle or a session', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const user = seed(t);
    const c = new Client(t.app);
    await password(c);
    const handle = c.cookie('fh_mfa')!;
    const key = await c.post('/api/auth/mfa/setup/totp');
    const code = totpNow(key.body.secret, t.now());
    await c.post('/api/auth/mfa/setup/verify', { code: wrong(code) });
    await c.post('/api/auth/mfa/setup/verify', { code, emailBackup: true });
    t.advance(60_000);
    const again = new Client(t.app);
    await password(again);
    await again.post('/api/auth/mfa/email');
    const mailed = t.auth.lastCode(EMAIL)!;
    await again.post('/api/auth/mfa/code', { code: mailed });
    await admin.post(`/api/admin/users/${user.sub}/mfa-reset`);
    const lines = JSON.stringify(t.log);
    expect(t.log.some((l) => l.event === 'mfa_enrolled')).toBe(true);
    for (const secret of [key.body.secret as string, code, mailed, handle, again.cookie('fh_id')!, 'rel@family']) expect(lines.includes(secret), secret.slice(0, 6)).toBe(false);
  });
});

describe('the in-memory provider on its own', () => {
  it('never returns tokens for a password, whatever the account has set up', async () => {
    const auth = new MemoryAuthProvider();
    for (const mfa of [undefined, 'totp', 'email', 'both'] as const) {
      auth.seedUser({ email: `${mfa ?? 'none'}@family.test`, password: PASSWORD, givenName: 'A', familyName: 'B', mfa });
      const step = await auth.login(`${mfa ?? 'none'}@family.test`, PASSWORD);
      expect(Object.keys(step)).not.toContain('idToken');
      expect(step.step).toBe(mfa === undefined ? 'setup' : mfa === 'both' ? 'choose' : mfa);
    }
  });

  it('uses each session once and refuses a step that does not belong to it', async () => {
    const auth = new MemoryAuthProvider();
    auth.seedUser({ email: ADMIN_EMAIL, password: PASSWORD, givenName: 'A', familyName: 'B', mfa: 'both' });
    const choose = await auth.login(ADMIN_EMAIL, PASSWORD);
    await expect(auth.answerCode(choose, auth.totpCode(ADMIN_EMAIL))).rejects.toMatchObject({ code: 'expired' });
    const again = await auth.login(ADMIN_EMAIL, PASSWORD);
    const totp = await auth.chooseFactor(again, 'totp');
    await expect(auth.chooseFactor(again, 'email')).rejects.toMatchObject({ code: 'expired' });
    await expect(auth.beginTotp(totp)).rejects.toMatchObject({ code: 'expired' });
    const tokens = await auth.answerCode(totp, auth.totpCode(ADMIN_EMAIL));
    expect('idToken' in tokens).toBe(true);
    await expect(auth.answerCode(totp, auth.totpCode(ADMIN_EMAIL))).rejects.toMatchObject({ code: 'expired' });
  });
});
