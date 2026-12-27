/** Asking for a password reset, and using its code: neither tells whether an address has an account, by its answer or by its time. */
import { expect, it } from 'vitest';
import { AuthError } from '../src/ports';
import { Client, ORIGIN, PASSWORD, makeApp, seedAccount } from './fixtures';

const EMAIL = 'bea@family.test';

it('answers after the same time whatever it had to do, in whole steps when it took longer than one', async () => {
  let waited = 0;
  const t = makeApp({ wait: async (ms) => { waited += ms; } });
  let work = 0;
  t.auth.forgot = async () => { t.advance(work); };
  const c = new Client(t.app);
  const took = async (ms: number) => {
    work = ms;
    waited = 0;
    // (past the few minutes in which nothing new is sent)
    t.advance(6 * 60_000);
    const from = t.now();
    expect((await c.post('/api/auth/forgot', { email: EMAIL })).body).toEqual({ ok: true });
    return t.now() - from + waited;
  };
  expect([await took(62), await took(123), await took(900), await took(1499)]).toEqual([1500, 1500, 1500, 1500]);
  expect(await took(1700)).toBe(3000);
});

it('sends no second code within five minutes, and only so many in a day, answering as if it had, after the same time', async () => {
  let waited = 0;
  const t = makeApp({ wait: async (ms) => { waited += ms; } });
  await seedAccount(t, { email: EMAIL, personId: 'bea' });
  const c = new Client(t.app);
  let sent = 0;
  const real = t.auth.forgot.bind(t.auth);
  t.auth.forgot = async (e) => { sent += 1; t.advance(400); return real(e); };
  const ask = async (email = EMAIL, source?: string) => {
    waited = 0;
    const from = t.now();
    const r = source === undefined ? await c.post('/api/auth/forgot', { email }) : await t.app.handle({ method: 'POST', path: '/api/auth/forgot', query: {}, headers: { 'x-fh': '1', origin: ORIGIN }, cookies: {}, body: JSON.stringify({ email }), source });
    expect([r.status, typeof r.body === 'string' ? JSON.parse(r.body) : r.body, t.now() - from + waited]).toEqual([200, { ok: true }, 1500]);
  };
  t.advance(24 * 3600_000 - (t.now() % (24 * 3600_000))); // the start of a day
  await ask();
  const code = t.auth.lastCode(EMAIL);
  for (let i = 0; i < 5; i++) await ask();
  expect(sent).toBe(1);
  // the code its owner is typing in is still the one that works
  expect(t.auth.lastCode(EMAIL)).toBe(code);
  // another address has an allowance of its own, whether or not it has an account
  await ask('nobody@family.test');
  expect(sent).toBe(2);
  // one place gets four a day for an address; the owner, elsewhere, still gets theirs
  for (let i = 0; i < 8; i++) { t.advance(6 * 60_000); await ask(EMAIL, '203.0.113.9'); }
  expect(sent).toBe(2 + 4);
  t.advance(6 * 60_000);
  await ask(EMAIL, '198.51.100.7');
  expect(sent).toBe(7);
  // and ten in all
  for (let i = 0; i < 12; i++) { t.advance(6 * 60_000); await ask(); }
  expect(sent).toBe(1 + 10);
  t.advance(24 * 3600_000);
  await ask();
  expect(sent).toBe(12);
  expect(JSON.stringify(t.log)).not.toContain(EMAIL);
});

it('fails alike, and says nothing of an account when the code could not be sent', async () => {
  const t = makeApp();
  const c = new Client(t.app);
  t.auth.forgot = async () => { throw new AuthError('unknown'); };
  expect((await c.post('/api/auth/forgot', { email: EMAIL })).body).toEqual({ ok: true });
  expect(t.log.find((l) => l.event === 'forgot_failed')?.fields).toEqual({ code: 'unknown' });
});

it('the provider\'s limit on attempts looks like any code that did not work', async () => {
  const t = makeApp();
  await seedAccount(t, { email: EMAIL, personId: 'bea' });
  const c = new Client(t.app);
  const wrong = await c.post('/api/auth/reset', { email: 'nobody@family.test', code: '123456', password: PASSWORD });
  t.auth.reset = async () => { throw new AuthError('limit'); };
  const limited = await c.post('/api/auth/reset', { email: EMAIL, code: '123456', password: PASSWORD });
  expect([limited.status, limited.body]).toEqual([wrong.status, wrong.body]);
});

it('signing out clears the cookies and says in the log that the token could not be revoked', async () => {
  const t = makeApp();
  await seedAccount(t, { email: EMAIL, personId: 'bea' });
  const c = new Client(t.app);
  c.jar.set('fh_rt', { value: t.auth.tokensFor(EMAIL).refreshToken as string, path: '/api/auth' });
  t.auth.revoke = async () => { throw Object.assign(new Error(EMAIL), { name: 'TimeoutError' }); };
  expect((await c.post('/api/auth/logout')).body).toEqual({ ok: true });
  expect(c.cookie('fh_rt')).toBeUndefined();
  expect(t.log.find((l) => l.event === 'logout_revoke_failed')?.fields).toEqual({ name: 'TimeoutError' });
});
