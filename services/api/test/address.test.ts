/**
 * How somebody signs in from now on, asked once after the mailbox is proved, and changing the address one signs in with
 * (routes/own-sign-in.ts, core/address-change.ts).
 */
import { describe, expect, it } from 'vitest';
import { totpNow } from '../src/core/totp';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, inviteFor, makeApp, seedAccount, signIn, signInAdmin } from './fixtures';

const OLD = 'bea@example.org', NEW = 'bea.alder@example.net', DAY = 86400_000;
const login = (c: Client, email: string, password = PASSWORD) => c.post('/api/auth/login', { email, password });
const enter = (t: TestApp, c: Client, email: string) => c.post('/api/auth/mfa/code', { code: t.auth.lastCode(email) });

describe('how do you want to sign in from now on', () => {
  /** Each way to a first sign-in: the address and the password it ends with. */
  const WAYS: Record<string, (t: TestApp, c: Client) => Promise<string>> = {
    'an emailed invitation': async (t, c) => {
      const admin = await signInAdmin(t);
      await admin.post('/api/admin/invites/email', { personId: 'bea', email: OLD, expiresDays: 7 });
      await c.post('/api/auth/join', { code: /\/invite#(\S+)/.exec(t.outbox.at(-1)!.text)![1], password: PASSWORD });
      return OLD;
    },
    'a link sent by hand': async (t, c) => {
      await c.post('/api/auth/register', { email: OLD, givenName: 'Bea', familyName: 'Alder', inviteCode: await inviteFor(t, 'bea') });
      await c.post('/api/auth/confirm', { email: OLD, code: t.auth.lastCode(OLD), password: PASSWORD });
      return OLD;
    },
    'a temporary password, as the first administrator gets one': async (t, c) => {
      t.auth.adminCreateUser({ email: OLD, temporaryPassword: 'Temp-Pass-123', admin: true });
      await login(c, OLD, 'Temp-Pass-123');
      await c.post('/api/auth/new-password', { password: PASSWORD });
      return OLD;
    },
  };
  for (const [way, begin] of Object.entries(WAYS)) it(`${way}: nothing before the code, then the choice; left there, it is found again after password and code`, async () => {
    const t = makeApp();
    const c = new Client(t.app);
    const email = await begin(t, c);
    expect((await c.get('/api/me')).status).toBe(401);
    expect((await c.post('/api/auth/second-step', { choice: 'email' })).status).toBe(401);
    const { user } = (await enter(t, c, email)).body;
    expect(user).toMatchObject({ mfa: 'email', choose: true });
    // the browser is closed here. The password alone still opens nothing: codes by email are what the provider asks for, all along
    expect(await t.auth.factorsOf(user.sub)).toEqual(['email']);
    for (let i = 0; i < 2; i++) {
      t.advance(DAY);
      const d = new Client(t.app);
      const first = await login(d, email);
      expect(first.body).toMatchObject({ next: 'code', factor: 'email' });
      expect((await d.get('/api/me')).status).toBe(401);
      expect((await enter(t, d, email)).body.user.choose).toBe(true);
    }
    // a page left open there: the answer needs nothing more, since it changes nothing
    t.advance(60_000);
    const e = new Client(t.app);
    await login(e, email);
    await enter(t, e, email);
    t.advance(20 * 60_000);
    expect((await e.post('/api/auth/second-step', { choice: 'email' })).body).toEqual({ ok: true, mfa: 'email' });
    expect((await e.get('/api/me')).body.user).toMatchObject({ mfa: 'email' });
    expect((await e.get('/api/me')).body.user.choose).toBeUndefined();
    // nothing to be warned of was done
    expect(t.outbox.filter((m) => m.to === email && /second|codes|app/i.test(m.subject))).toEqual([]);
  });

  it('the app: straight from the choice without a password, and then it is not asked again; back to codes later with the password, and the holder is told', async () => {
    const t = makeApp();
    const c = new Client(t.app);
    await WAYS['a link sent by hand'](t, c);
    const { sub } = (await enter(t, c, OLD)).body.user;
    const key = await c.post('/api/auth/app/setup');
    expect((await c.post('/api/auth/app/verify', { code: totpNow(key.body.secret, t.now()) })).body.mfa).toBe('totp');
    expect((await c.get('/api/me')).body.user.choose).toBeUndefined();
    t.advance(DAY);
    const d = new Client(t.app);
    expect((await login(d, OLD)).body).toMatchObject({ factor: 'totp' });
    await d.post('/api/auth/mfa/code', { code: t.auth.totpCode(OLD) });
    t.advance(20 * 60_000);
    expect((await d.post('/api/auth/second-step', { choice: 'email' })).body.error).toBe('password_needed');
    expect((await d.post('/api/auth/second-step', { choice: 'email', current: 'Not-The-One-77' })).body.error).toBe('wrong_password');
    expect(await t.auth.factorsOf(sub)).toEqual(['totp']);
    expect((await d.post('/api/auth/second-step', { choice: 'email', current: PASSWORD })).status).toBe(200);
    expect(await t.auth.factorsOf(sub)).toEqual(['email']);
    expect(t.auth.totpSecret(OLD)).toBeUndefined();
    expect(t.outbox.at(-1)!.subject).toBe('Emailed sign-in codes were turned on · Test family');
  });

  it('is not asked where the site cannot email codes, nor of anybody who has a second step', async () => {
    const off = makeApp({ auth: { emailCodes: false } });
    const c = new Client(off.app);
    await seedAccount(off, { email: OLD, personId: 'bea', mfa: null });
    expect((await login(c, OLD)).body).toEqual({ next: 'setup', factors: ['totp'] });
    expect((await signIn(off, new Client(off.app), OLD)).body.user).toMatchObject({ mfa: 'totp' });
    const s = new Client(off.app);
    off.advance(60_000);
    expect((await signIn(off, s, OLD)).body.user.choose).toBeUndefined();
    expect((await s.post('/api/auth/second-step', { choice: 'email' })).status).toBe(409);
    const t = makeApp();
    await seedAccount(t, { email: OLD, personId: 'bea', mfa: 'totp' });
    expect((await signIn(t, new Client(t.app), OLD)).body.user.choose).toBeUndefined();
  });
});

describe('another email address', () => {
  async function world(mfa: 'email' | 'totp' = 'email') {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const sub = await seedAccount(t, { email: OLD, personId: 'bea', mfa });
    const c = new Client(t.app), elsewhere = new Client(t.app);
    await signIn(t, elsewhere, OLD);
    t.advance(60_000);
    await signIn(t, c, OLD);
    const to = (email: string) => t.outbox.filter((m) => m.to === email);
    const code = () => /^Your code: (\d{6})$/m.exec(to(NEW).at(-1)?.text ?? '')?.[1] ?? '';
    const ask = (email = NEW, current: unknown = PASSWORD, who = c) => who.post('/api/auth/address', { email, current });
    const confirm = (x = code(), who = c) => who.post('/api/auth/address/confirm', { code: x });
    const back = (n = -1) => /\/address-back#(\S+)/.exec(to(OLD).filter((m) => m.subject.startsWith('Your email address was changed')).at(n)!.text)![1];
    const wrong = () => (code() === '000000' ? '111111' : '000000');
    return { t, admin, sub, c, elsewhere, to, code, ask, confirm, back, wrong };
  }

  it('password, code to the new address, and only then: codes go there, every other session ends, this one and the assistants go on', async () => {
    const { t, admin, sub, c, elsewhere, to, code, ask, confirm } = await world();
    const token = (await c.post('/api/me/tokens', { label: 'a tool' })).body.token as string;
    expect((await c.post('/api/auth/address', { email: NEW })).body.error).toBe('password_needed');
    expect((await ask(NEW, 'Not-The-One-77')).body.error).toBe('wrong_password');
    expect(to(NEW)).toEqual([]);
    expect((await ask()).body).toEqual({ ok: true });
    // the old address hears at once, the new one gets the code, and nothing is different
    expect(to(OLD).at(-1)!.subject).toBe('A new address was asked for · Test family');
    expect(to(OLD).at(-1)!.text).toContain('b•••@e•••.net');
    expect(code()).toMatch(/^\d{6}$/);
    expect((await t.auth.getUser(sub))!.email).toBe(OLD);
    expect((await login(new Client(t.app), NEW)).status).toBe(401);

    expect((await confirm()).body).toEqual({ ok: true, email: NEW });
    // this browser goes on, after a renewal it makes by itself
    expect((await c.get('/api/me')).status).toBe(401);
    expect((await c.post('/api/auth/refresh')).body.user).toMatchObject({ email: NEW, mfa: 'email' });
    expect((await c.get('/api/people/gus')).status).toBe(200);
    // no other does, by its token or by renewing it, now or later
    expect((await elsewhere.get('/api/me')).status).toBe(401);
    expect((await elsewhere.post('/api/auth/refresh')).status).toBe(401);
    expect(await t.app.deps.tokens.verifyBearer(token)).not.toBeNull();
    expect((await login(new Client(t.app), OLD)).status).toBe(401);
    const d = new Client(t.app);
    expect((await login(d, NEW)).body).toMatchObject({ factor: 'email' });
    expect((await enter(t, d, NEW)).body.user.email).toBe(NEW);
    // whoever signs in from then on stays signed in too
    t.advance(2 * 3600_000);
    for (const [who, status] of [[c, 200], [d, 200], [elsewhere, 401]] as const) expect((await who.post('/api/auth/refresh')).status).toBe(status);
    expect((await admin.post('/api/auth/refresh')).status).toBe(200);
    expect(to(OLD).at(-1)!.subject).toBe('Your email address was changed · Test family');
    expect(to(NEW).at(-1)!.subject).toBe('This is now your sign-in address · Test family');
    expect((await t.db.query('SELECT email FROM fh.account WHERE id = $1', [sub]))).toEqual([{ email: NEW }]);
    // the log and the change log say that, and not what
    const kept = JSON.stringify([t.log, await t.db.query('SELECT * FROM fh.change_log')]);
    expect(kept).toContain('address-changed');
    for (const secret of [OLD, NEW, 'example.net']) expect(kept).not.toContain(secret);
  });

  it('leaves an authenticator app as it is', async () => {
    const { t, sub, ask, confirm } = await world('totp');
    await ask();
    await confirm();
    expect(await t.auth.factorsOf(sub)).toEqual(['totp']);
    expect((await login(new Client(t.app), NEW)).body).toMatchObject({ factor: 'totp' });
  });

  it('the code: five tries, half an hour, the newest one, and in the account it was asked from', async () => {
    const { t, sub, code, ask, confirm, wrong } = await world();
    await ask();
    const other = new Client(t.app);
    await seedAccount(t, { email: 'fay@example.org', personId: 'fay', mfa: 'email' });
    await signIn(t, other, 'fay@example.org');
    expect((await confirm(code(), other)).status).toBe(400);
    const first = code();
    await ask();
    if (first !== code()) expect((await confirm(first)).status).toBe(400);
    for (let i = 0; i < 5; i++) await confirm(wrong());
    expect((await confirm()).status).toBe(400);
    await ask();
    t.advance(31 * 60_000);
    expect((await confirm()).status).toBe(400);
    expect((await t.auth.getUser(sub))!.email).toBe(OLD);
  });

  it('an address somebody has, or is invited at: the same answer, no email there, and no code will do', async () => {
    const { t, admin, sub, to, ask, confirm } = await world();
    await seedAccount(t, { email: 'uma@example.org', personId: 'uma' });
    t.auth.adminCreateUser({ email: 'pool@example.org', temporaryPassword: 'Temp-Pass-123' });
    await admin.post('/api/admin/invites/email', { personId: 'lee', email: 'lee@example.org', expiresDays: 7 });
    const usual = await ask('nobody@example.org');
    for (const email of ['uma@example.org', 'pool@example.org', 'lee@example.org']) {
      const before = to(email).length;
      const r = await ask(email);
      expect([r.status, r.body]).toEqual([usual.status, usual.body]);
      expect(to(email)).toHaveLength(before);
      expect((await confirm('000000')).status).toBe(400);
    }
    expect((await t.auth.getUser(sub))!.email).toBe(OLD);
    // five in a day
    expect((await ask('one@example.org')).status).toBe(200);
    expect((await ask('two@example.org')).status).toBe(429);
  });

  it('takes as long for either, and one that is taken after the code went out is not taken over', async () => {
    let waited = 0;
    const t = makeApp({ wait: async (ms) => { waited += ms; } });
    await seedAccount(t, { email: OLD, personId: 'bea', mfa: 'email' });
    await seedAccount(t, { email: 'uma@example.org', personId: 'uma' });
    const c = new Client(t.app);
    await signIn(t, c, OLD);
    const send = t.app.deps.notices.addressCode;
    t.app.deps.notices.addressCode = async (...a) => { t.advance(400); return send(...a); };
    const took = async (email: string) => { waited = 0; const from = t.now(); await c.post('/api/auth/address', { email, current: PASSWORD }); return t.now() - from + waited; };
    expect(await took('uma@example.org')).toBe(await took(NEW));
    const code = /^Your code: (\d{6})$/m.exec(t.outbox.filter((m) => m.to === NEW).at(-1)!.text)![1];
    const theirs = await seedAccount(t, { email: NEW, personId: 'lee' });
    expect((await c.post('/api/auth/address/confirm', { code })).status).toBe(400);
    expect((await t.auth.getUser(theirs))!.email).toBe(NEW);
  });

  it('the email to the new address, perhaps a stranger\'s, says nothing of whose account it is and nothing anybody typed', async () => {
    const { to, ask } = await world();
    await ask();
    const [mail] = to(NEW);
    for (const x of [mail.subject, mail.html, mail.text]) expect(x).not.toMatch(/\bbea\b|alder|example/i);
    expect(mail.html).not.toContain('href="http');
  });

  describe('"This was not me", from the old address', () => {
    it('puts it back: everybody signed out, codes to the old address, no app of another\'s, assistants gone; the password stays', async () => {
      const { t, admin, sub, c, to, ask, confirm, back } = await world('totp');
      await ask();
      await confirm();
      await c.post('/api/auth/refresh');
      const token = (await c.post('/api/me/tokens', { label: 'theirs' })).body.token as string;
      const link = back();
      expect((await new Client(t.app).post('/api/auth/address-back', { link })).body).toEqual({ ok: true });
      expect(await t.auth.getUser(sub)).toMatchObject({ email: OLD });
      expect(await t.auth.factorsOf(sub)).toEqual(['email']);
      expect((await c.get('/api/me')).status).toBe(401);
      expect((await c.post('/api/auth/refresh')).status).toBe(401);
      expect(await t.app.deps.tokens.verifyBearer(token)).toBeNull();
      expect((await login(new Client(t.app), NEW)).status).toBe(401);
      const d = new Client(t.app);
      expect((await login(d, OLD)).body).toMatchObject({ factor: 'email' });
      expect((await enter(t, d, OLD)).body.user.email).toBe(OLD);
      expect(to(OLD).at(-1)!.subject).toBe('Your address is back · Test family');
      expect(to(NEW).at(-1)!.subject).toBe('This address is not in use any more · Test family');
      // once; and it is not the way to a new password for whoever has the old mailbox now
      expect((await new Client(t.app).post('/api/auth/address-back', { link })).body.error).toBe('link_invalid');
      expect(to(OLD).every((m) => !m.text.includes('/new-password#'))).toBe(true);
      const kept = JSON.stringify([t.log, await t.db.query('SELECT * FROM fh.change_log'), await t.kv.query(`ADDRESSBACK#${sub}`)]);
      expect(kept).not.toContain(link.split('.')[1]);
      expect((await admin.post('/api/auth/refresh')).status).toBe(200);
    });

    it('works for a week; after a second change the first link still leads to the first address, and the second cannot end it', async () => {
      const { t, sub, c, ask, confirm, back } = await world();
      await ask();
      await confirm();
      const first = back();
      await c.post('/api/auth/refresh');
      t.advance(1000);
      await ask('third@example.org');
      const code = /^Your code: (\d{6})$/m.exec(t.outbox.filter((m) => m.to === 'third@example.org').at(-1)!.text)![1];
      expect((await c.post('/api/auth/address/confirm', { code })).status).toBe(200);
      const second = /\/address-back#(\S+)/.exec(t.outbox.filter((m) => m.to === NEW).at(-1)!.text)![1];
      const press = (link: unknown) => new Client(t.app).post('/api/auth/address-back', { link });
      expect((await press(second)).status).toBe(200);
      expect((await t.auth.getUser(sub))!.email).toBe(NEW);
      expect((await press(first)).status).toBe(200);
      expect((await t.auth.getUser(sub))!.email).toBe(OLD);
      for (const bad of [first, second, `${sub}.x`, '', null, 7, 'x'.repeat(9000)]) expect((await press(bad)).body.error).toBe('link_invalid');
      const w = await world();
      await w.ask();
      await w.confirm();
      w.t.advance(7 * DAY + 1000);
      expect((await new Client(w.t.app).post('/api/auth/address-back', { link: w.back() })).body.error).toBe('link_invalid');
    });

    it('changes nothing when the provider will not have codes by email, and the link is good for another try', async () => {
      const { t, sub, ask, confirm, back } = await world('totp');
      await ask();
      await confirm();
      t.auth.refuseEmailFactor = true;
      expect((await new Client(t.app).post('/api/auth/address-back', { link: back() })).status).toBe(502);
      expect((await t.auth.getUser(sub))!.email).toBe(NEW);
      t.auth.refuseEmailFactor = false;
      expect((await new Client(t.app).post('/api/auth/address-back', { link: back() })).status).toBe(200);
    });
  });

  it('a site that cannot email strangers has no change of address', async () => {
    const t = makeApp({ auth: { emailCodes: false } });
    await seedAccount(t, { email: OLD, personId: 'bea' });
    const c = new Client(t.app);
    await signIn(t, c, OLD);
    expect((await c.post('/api/auth/address', { email: NEW, current: PASSWORD })).body.error).toBe('mail_off');
  });
});
