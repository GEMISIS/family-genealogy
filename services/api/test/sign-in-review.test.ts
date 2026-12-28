/**
 * What a security review of emailed codes and invitations found, one test for each: an open browser and the way to a new
 * password, two people's cookies in one request, a flood of codes, two people at one link, and a provider that refuses.
 */
import { describe, expect, it } from 'vitest';
import { totpNow } from '../src/core/totp';
import { SIGN_IN_MAILS_PER_HOUR } from '../src/routes/auth';
import type { TestApp } from './fixtures';
import { Client, ORIGIN, PASSWORD, inviteFor, makeApp, seedAccount, signIn, signInAdmin } from './fixtures';

const DAY = 86400_000, EMAIL = 'bea@example.org', OTHER = 'Strangers-Horse-1';
const mailed = (t: TestApp) => {
  const codes: string[] = [];
  const a = t.auth as unknown as { send(k: string, e: string): string };
  const send = a.send.bind(a);
  a.send = (k, e) => { codes.push(`${k}:${e}`); return send(k, e); };
  return codes;
};
const login = (t: TestApp, password: string, email = EMAIL) => new Client(t.app).post('/api/auth/login', { email, password });
async function world(opts: Parameters<typeof makeApp>[0] = {}) {
  const t = makeApp(opts);
  const admin = await signInAdmin(t);
  const codes = mailed(t);
  const invite = async (personId = 'bea', email = EMAIL) => {
    const r = await admin.post('/api/admin/invites/email', { personId, email, expiresDays: 7 });
    return { r, code: /\/invite#([A-Z2-9]+)/.exec(t.outbox.filter((m) => m.to === email).at(-1)?.text ?? '')?.[1] ?? '' };
  };
  const join = (c: Client, code: string, password = PASSWORD) => c.post('/api/auth/join', { code, password });
  const enter = (c: Client, email = EMAIL) => c.post('/api/auth/mfa/code', { code: t.auth.lastCode(email) });
  const subject = (to: string) => t.outbox.filter((m) => m.to === to).map((m) => m.subject);
  return { t, admin, codes, invite, join, enter, subject };
}

describe('1. a browser left open does not change how its owner signs in', () => {
  for (const mfa of ['email', 'totp'] as const) it(`an old session (${mfa}): the password is asked for, also after a renewal, and the mailbox stays shut`, async () => {
    const { t, codes } = await world();
    const sub = await seedAccount(t, { email: EMAIL, personId: 'bea', mfa });
    const c = new Client(t.app);
    await signIn(t, c, EMAIL);
    const app = t.auth.totpSecret(EMAIL);
    t.advance(30 * DAY);
    // a renewed token is new, and the sign-in behind it is not
    expect((await c.post('/api/auth/refresh')).status).toBe(200);
    expect((await c.post('/api/auth/app/setup')).body.error).toBe('password_needed');
    expect((await c.post('/api/auth/app/setup', { current: 'Not-The-One-77' })).body.error).toBe('wrong_password');
    // nor does the second half go on without the first
    expect((await c.post('/api/auth/app/verify', { code: '123456' })).body.error).toBe('password_needed');
    expect(await t.auth.factorsOf(sub)).toEqual([mfa]);
    expect(t.auth.totpSecret(EMAIL)).toBe(app);
    if (mfa === 'email') {
      codes.length = 0;
      await new Client(t.app).post('/api/auth/forgot', { email: EMAIL });
      expect(codes).toEqual([]);
    }
    // with it, the page goes on: once for the whole of it
    const key = await c.post('/api/auth/app/setup', { current: PASSWORD });
    expect(key.status).toBe(200);
    expect((await c.post('/api/auth/app/verify', { code: totpNow(key.body.secret, t.now()) })).body.mfa).toBe('totp');
    // (and no code was emailed for checking it)
    expect(codes.filter((x) => x.startsWith('signin'))).toEqual([]);
    expect((await login(t, PASSWORD)).status).toBe(200);
  });

  it('straight after signing in it is not asked for; a quarter of an hour later it is; and the first half is good for this browser only', async () => {
    const { t } = await world();
    await seedAccount(t, { email: EMAIL, personId: 'bea', mfa: 'email' });
    const c = new Client(t.app), d = new Client(t.app);
    await signIn(t, c, EMAIL);
    const key = await c.post('/api/auth/app/setup');
    expect(key.status).toBe(200);
    t.advance(16 * 60_000);
    expect((await c.post('/api/auth/app/setup')).body.error).toBe('password_needed');
    await signIn(t, d, EMAIL);
    t.advance(16 * 60_000);
    expect((await d.post('/api/auth/app/verify', { code: totpNow(key.body.secret, t.now()) })).body.error).toBe('password_needed');
    // guesses are counted with every other of the day
    for (let i = 0; i < 40; i++) await c.post('/api/auth/app/setup', { current: 'Not-The-One-77' });
    expect((await c.post('/api/auth/app/setup', { current: PASSWORD })).status).toBe(429);
  });
});

it('2. two people\'s cookies in one request: refused on all three routes, and nothing of either account changes', async () => {
  const { t, subject } = await world();
  const victim = await seedAccount(t, { email: 'lee@example.org', personId: 'lee', mfa: 'totp' });
  await seedAccount(t, { email: 'fay@example.org', personId: 'fay', mfa: 'email' });
  const v = new Client(t.app), m = new Client(t.app);
  await signIn(t, v, 'lee@example.org');
  await signIn(t, m, 'fay@example.org');
  m.jar.set('fh_rt', { ...v.jar.get('fh_rt')! });
  const app = t.auth.totpSecret('lee@example.org');
  for (const [path, body] of [['app/setup', {}], ['app/setup', { current: PASSWORD }], ['app/verify', { code: '123456' }], ['password', { current: PASSWORD, password: OTHER }]] as const) expect((await m.post('/api/auth/' + path, body)).status, path).toBeGreaterThanOrEqual(400);
  expect(t.auth.totpSecret('lee@example.org')).toBe(app);
  expect(await t.auth.factorsOf(victim)).toEqual(['totp']);
  expect((await login(t, PASSWORD, 'lee@example.org')).status).toBe(200);
  expect([...subject('lee@example.org'), ...subject('fay@example.org')]).toEqual([]);
});

describe('3. sign-in codes are not sent without end', () => {
  it('whoever knows the password gets so many an hour and a day; a stranger who does not uses none of them up', async () => {
    const { t, codes } = await world();
    await seedAccount(t, { email: EMAIL, personId: 'bea', mfa: 'email' });
    for (let i = 0; i < 60; i++) expect((await login(t, OTHER)).status).toBe(401);
    const c = new Client(t.app);
    for (let i = 0; i < 200; i++) await c.post('/api/auth/login', { email: EMAIL, password: PASSWORD });
    expect(codes).toHaveLength(SIGN_IN_MAILS_PER_HOUR);
    const no = await c.post('/api/auth/login', { email: EMAIL, password: PASSWORD });
    expect([no.status, no.body.error]).toEqual([429, 'too_many_codes']);
    expect(no.body.message).toContain('use the latest one, or try again in an hour');
    // the latest one still works, where it was asked for
    expect((await c.post('/api/auth/mfa/code', { code: t.auth.lastCode(EMAIL) })).status).toBe(200);
    for (let h = 0; h < 12; h++) { t.advance(3600_000); for (let i = 0; i < 15; i++) await login(t, PASSWORD); }
    expect(codes.length).toBeLessThanOrEqual(60);
    t.advance(DAY);
    expect((await login(t, PASSWORD)).status).toBe(200);
  });

  it('nor for "use an emailed code instead", which leaves the app to sign in with', async () => {
    const { t, codes } = await world();
    await seedAccount(t, { email: EMAIL, personId: 'bea', mfa: 'both' });
    const c = new Client(t.app);
    for (let i = 0; i < 25; i++) { await c.post('/api/auth/login', { email: EMAIL, password: PASSWORD }); await c.post('/api/auth/mfa/email'); }
    expect(codes).toHaveLength(SIGN_IN_MAILS_PER_HOUR);
    expect((await signIn(t, new Client(t.app), EMAIL)).status).toBe(200);
  });

  it('nor for an account begun with an invitation', async () => {
    const { t, codes, invite, join } = await world();
    const { code } = await invite();
    await join(new Client(t.app), code);
    for (let i = 0; i < 100; i++) await login(t, PASSWORD);
    expect(codes).toHaveLength(SIGN_IN_MAILS_PER_HOUR);
  });
});

describe('4. two people at one link in the same moment', () => {
  for (const when of ['before', 'after'] as const) it(`the owner types their code just ${when} the other's password is set: the account is never theirs with it`, async () => {
    const { t, invite, join, enter } = await world();
    const { code } = await invite();
    const bea = new Client(t.app), mal = new Client(t.app);
    await join(bea, code);
    const set = t.auth.setPassword.bind(t.auth);
    let owner = 0;
    t.auth.setPassword = async (sub, pw) => {
      t.auth.setPassword = set;
      if (when === 'before') owner = (await enter(bea)).status;
      await set(sub, pw);
      if (when === 'after') owner = (await enter(bea)).status;
    };
    await join(mal, code, OTHER);
    expect(owner).toBe(401);
    expect(await t.db.query("SELECT status FROM fh.account WHERE email = $1", [EMAIL])).toEqual([{ status: 'pending' }]);
    // she opens it again, and it is hers with a password of her own
    await join(bea, code);
    expect((await enter(bea)).body.user.personId).toBe('bea');
    expect((await login(t, OTHER)).status).toBe(401);
    expect((await login(t, PASSWORD)).status).toBe(200);
  });

  it('and should it become active all the same, that password goes and the owner is told what to do', async () => {
    const { t, invite, join, subject } = await world();
    const { code } = await invite();
    await join(new Client(t.app), code);
    const set = t.auth.setPassword.bind(t.auth);
    t.auth.setPassword = async (sub, pw) => {
      t.auth.setPassword = set;
      await set(sub, pw);
      await t.db.execute("UPDATE fh.account SET status = 'active' WHERE id = $1", [sub]);
    };
    expect((await join(new Client(t.app), code, OTHER)).body.error).toBe('invite_invalid');
    expect((await login(t, OTHER)).status).toBe(401);
    expect(subject(EMAIL).at(-1)).toBe('Please choose your password again · Test family');
    const link = /\/new-password#(\S+)/.exec(t.outbox.at(-1)!.text)![1];
    expect((await new Client(t.app).post('/api/auth/new-password-link', { link, password: 'Fresh-Horse-11' })).body.next).toBe('code');
  });
});

describe('5. nobody else uses up an invited person\'s codes', () => {
  it('neither with the ordinary registration, which does not take their address, nor with another invitation', async () => {
    const { t, codes, invite, join, enter } = await world();
    const m = new Client(t.app), byHand = await inviteFor(t, 'lee');
    for (let i = 0; i < 7; i++) await m.post('/api/auth/register', { email: EMAIL, givenName: 'Mal', familyName: 'Voss', inviteCode: byHand });
    const { code } = await invite();
    codes.length = 0;
    // while an invitation waits there the address is not to be had with another invite; the answer is the usual one
    expect((await m.post('/api/auth/register', { email: EMAIL, givenName: 'Mal', familyName: 'Voss', inviteCode: byHand })).body).toEqual({ next: 'confirm' });
    expect(codes).toEqual([]);
    const bea = new Client(t.app);
    expect((await join(bea, code)).body.next).toBe('code');
    expect((await enter(bea)).body.user.personId).toBe('bea');
  });
});

it('6. a link whose address or person has an account by now says so little when it is opened as when it is used', async () => {
  const { t, invite, join } = await world();
  const open = (code: string) => new Client(t.app).post('/api/auth/invitation', { code });
  const dead = await open('ABCDEFGHJKMNPQRSTUVWXYZ2');
  const byAddress = (await invite('bea', 'late@example.org')).code, byPerson = (await invite('fay', 'fay@example.org')).code, byPool = (await invite('uma', 'uma@example.org')).code;
  await seedAccount(t, { email: 'late@example.org', personId: 'lee' });
  await seedAccount(t, { email: 'elsewhere@example.org', personId: 'fay' });
  t.auth.adminCreateUser({ email: 'uma@example.org', temporaryPassword: 'Temp-Pass-123' });
  for (const code of [byAddress, byPerson, byPool]) for (const r of [await open(code), await join(new Client(t.app), code)]) expect([r.status, r.body]).toEqual([dead.status, dead.body]);
});

describe('8. a database without the two columns of migration 020', () => {
  const without = async () => {
    const w = await world();
    const bea = new Client(w.t.app);
    await bea.post('/api/auth/register', { email: EMAIL, givenName: 'Bea', familyName: 'Alder', inviteCode: await inviteFor(w.t, 'bea') });
    await w.t.db.execute('ALTER TABLE fh.invite DROP COLUMN email');
    await w.t.db.execute('ALTER TABLE fh.invite DROP COLUMN sent_at');
    return { ...w, bea };
  };
  it('does everything it did before, and offers no emailed invitation', async () => {
    const { t, admin, bea, enter, invite } = await without();
    await bea.post('/api/auth/confirm', { email: EMAIL, code: t.auth.lastCode(EMAIL), password: PASSWORD });
    await enter(bea);
    await bea.post('/api/setup/identity', { confirm: true });
    expect((await bea.get('/api/setup')).body).toMatchObject({ settled: true, state: 'details' });
    expect((await admin.get('/api/admin/invites')).body).toMatchObject({ canEmail: false, invites: [{ status: 'used' }] });
    expect((await invite('lee', 'lee@example.org')).r.body.error).toBe('mail_off');
    const made = (await admin.post('/api/admin/invites', { personId: 'lee', expiresDays: 7 })).body.invite;
    expect(made.code).toMatch(/^[A-Z2-9]{12}$/);
    const lee = new Client(t.app);
    expect((await lee.post('/api/auth/register', { email: 'lee@example.org', givenName: 'Lee', familyName: 'Alder', inviteCode: made.code })).body).toEqual({ next: 'confirm' });
    expect((await admin.del(`/api/admin/invites/${(await admin.post('/api/admin/invites', { personId: 'fay', expiresDays: 7 })).body.invite.id}`)).status).toBe(200);
    const { sub } = (await bea.get('/api/me')).body.user;
    expect((await admin.post(`/api/admin/users/${sub}/remove`, { reason: 'Asked to go.' })).status).toBe(200);
    expect(await t.auth.getUser(sub)).toBeNull();
  });

  it('removing an account: when the database or the identity provider fails, both keep what they had, and it can be done again', async () => {
    const { t, admin } = await world();
    const sub = await seedAccount(t, { email: EMAIL, personId: 'bea' });
    await admin.get('/api/me');
    const there = async () => [(await t.auth.getUser(sub)) !== null, (await t.db.query('SELECT 1 FROM fh.account WHERE id = $1', [sub])).length === 1];
    const del = t.auth.deleteUser.bind(t.auth);
    t.auth.deleteUser = async () => { throw new Error('down'); };
    expect((await admin.post(`/api/admin/users/${sub}/remove`, { reason: 'x' })).status).toBe(500);
    expect(await there()).toEqual([true, true]);
    t.auth.deleteUser = del;
    await t.db.execute('ALTER TABLE fh.change_log RENAME TO change_log_away');
    expect((await admin.post(`/api/admin/users/${sub}/remove`, { reason: 'x' })).status).toBe(500);
    expect(await there()).toEqual([true, true]);
    await t.db.execute('ALTER TABLE fh.change_log_away RENAME TO change_log');
    expect((await admin.post(`/api/admin/users/${sub}/remove`, { reason: 'x' })).status).toBe(200);
    expect(await there()).toEqual([false, false]);
  });
});

describe('9. "Help them sign in again" and their assistants', () => {
  for (const assistants of [undefined, true, false]) it(`${assistants === false ? 'left alone when the tick is taken off' : 'disconnected'}, and the email says which (${assistants})`, async () => {
    const { t, admin } = await world();
    const sub = await seedAccount(t, { email: EMAIL, personId: 'bea', mfa: 'email' });
    const c = new Client(t.app);
    await signIn(t, c, EMAIL);
    const token = (await c.post('/api/me/tokens', { label: 'a tool' })).body.token as string;
    expect((await admin.post(`/api/admin/users/${sub}/mfa-reset`, assistants === undefined ? {} : { assistants })).body).toEqual({ ok: true, sent: true });
    expect((await t.app.deps.tokens.verifyBearer(token)) === null).toBe(assistants !== false);
    expect(t.outbox.at(-1)!.text).toContain(assistants === false ? 'Assistants you have connected, and personal access tokens, still work' : 'Assistants you had connected, and personal access tokens, were disconnected');
    expect((await admin.post(`/api/admin/users/${sub}/mfa-reset`, { assistants: 'yes' })).status).toBe(400);
  });
});

it('10. the administrator who sent an invitation hears that it was taken up: once, by whom, as whom, and what to do if that is wrong', async () => {
  const { t, invite, join, enter } = await world();
  const { code } = await invite();
  const c = new Client(t.app);
  await join(c, code);
  const told = () => t.outbox.filter((m) => m.to === 'admin@family.test');
  expect(told()).toEqual([]);
  await enter(c);
  expect(told().map((m) => m.subject)).toEqual(['Bea Alder has joined · Test family']);
  for (const said of ['Bea Alder', EMAIL, 'Not who you meant?', 'Disable the account', `${ORIGIN}/admin/users`]) expect(told()[0].text).toContain(said);
  t.advance(60_000);
  await signIn(t, new Client(t.app), EMAIL);
  expect(told()).toHaveLength(1);
  expect(JSON.stringify(t.log)).not.toContain(EMAIL);
});

describe('a provider that will not make emailed codes somebody\'s second step', () => {
  it('a first sign-in stops there: the password alone never sets up an app', async () => {
    const { t, invite, join } = await world();
    t.auth.adminCreateUser({ email: 'new@example.org', temporaryPassword: 'Temp-Pass-123', permanent: true });
    t.auth.refuseEmailFactor = true;
    const c = new Client(t.app);
    const r = await c.post('/api/auth/login', { email: 'new@example.org', password: 'Temp-Pass-123' });
    expect([r.status, r.body.error, r.body.next]).toEqual([502, 'no_code', undefined]);
    for (const path of ['mfa/setup/totp', 'mfa/setup/verify', 'mfa/code']) expect((await c.post('/api/auth/' + path, { code: '123456' })).status, path).toBe(401);
    // with a temporary password too
    t.auth.adminCreateUser({ email: 'temp@example.org', temporaryPassword: 'Temp-Pass-123' });
    const d = new Client(t.app);
    await d.post('/api/auth/login', { email: 'temp@example.org', password: 'Temp-Pass-123' });
    expect((await d.post('/api/auth/new-password', { password: PASSWORD })).body.error).toBe('no_code');
    expect((await d.post('/api/auth/mfa/setup/totp')).status).toBe(401);
    // an invitation leaves nobody behind, and works once the provider does
    const { code } = await invite();
    expect((await join(new Client(t.app), code)).body.error).toBe('no_code');
    expect((await t.auth.listUsers()).some((u) => u.email === EMAIL)).toBe(false);
    t.auth.refuseEmailFactor = false;
    expect((await join(new Client(t.app), code)).body.next).toBe('code');
  });

  it('"Help them sign in again" changes nothing and says so', async () => {
    const { t, admin, subject } = await world();
    const sub = await seedAccount(t, { email: EMAIL, personId: 'bea', mfa: 'totp' });
    const c = new Client(t.app);
    await signIn(t, c, EMAIL);
    t.auth.refuseEmailFactor = true;
    const r = await admin.post(`/api/admin/users/${sub}/mfa-reset`);
    expect([r.status, r.body.error]).toEqual([502, 'no_code']);
    expect(r.body.message).toContain('Nothing was changed');
    expect(await t.auth.factorsOf(sub)).toEqual(['totp']);
    expect((await c.get('/api/me')).status).toBe(200);
    expect(subject(EMAIL)).toEqual([]);
  });
});
