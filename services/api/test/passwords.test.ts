/** The site's own identity provider, where it is more than the rules both providers share: password hashing, token keys, and who is counted when passwords are guessed. */
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { KEY_DAYS, KeyRing, isKeys, newKeys } from '../src/identity/keys';
import type { Keys } from '../src/identity/keys';
import { CHEAP, COST, PasswordHasher } from '../src/identity/passwords';
import { LocalAuthProvider, WRONG_FROM_ANYWHERE, WRONG_FROM_ONE_PLACE } from '../src/identity/provider';
import { AuthError } from '../src/ports';
import { testStores } from './stores';

const PASSWORD = 'Correct-Horse-9', EMAIL = 'gus@example.org';
const START = Date.parse('2026-06-01T12:00:00Z');

describe('passwords', () => {
  it('are stored with scrypt at 32 MiB, three passes, and a salt of their own', async () => {
    expect(COST).toEqual({ ln: 15, r: 8, p: 3 });
    const h = new PasswordHasher();
    const [a, b] = [await h.hash(PASSWORD), h.hashSync(PASSWORD)];
    for (const s of [a, b]) expect(s).toMatch(/^\$scrypt\$ln=15,r=8,p=3\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(a.split('$')[3]).not.toBe(b.split('$')[3]);
    expect([await h.check(PASSWORD, a), await h.check('correct-horse-9', a), await h.check(PASSWORD, undefined), await h.check(PASSWORD, 'nonsense')]).toEqual([{ ok: true, stale: false }, { ok: false, stale: false }, { ok: false, stale: false }, { ok: false, stale: false }]);
  });

  it('are the same however the keyboard writes an accent', async () => {
    const h = new PasswordHasher(CHEAP);
    expect((await h.check('Caf\u00e9-Lantern-1', await h.hash('Cafe\u0301-Lantern-1'))).ok).toBe(true);
  });

  it('are hashed a few at a time, and a flood is refused rather than queued without end', async () => {
    const h = new PasswordHasher({ ln: 12, r: 8, p: 1 });
    const all = await Promise.allSettled(Array.from({ length: 200 }, () => h.hash(PASSWORD)));
    const refused = all.filter((r) => r.status === 'rejected');
    expect(refused.length).toBeGreaterThan(100);
    expect(refused.every((r) => r.reason instanceof AuthError && r.reason.code === 'limit')).toBe(true);
    // and it goes on afterwards
    expect((await h.check(PASSWORD, await h.hash(PASSWORD))).ok).toBe(true);
  });

  it('stored at an older cost are stored anew when they are next typed in, and only then', async () => {
    const { accounts: store } = testStores(() => START);
    const provider = (cost: typeof CHEAP) => new LocalAuthProvider({ store, hasher: new PasswordHasher(cost), keys: new KeyRing(newKeys(START), () => START), now: () => START });
    provider(CHEAP).makeUser({ email: EMAIL, password: PASSWORD, mfa: 'totp' });
    const stored = () => store.byEmail(EMAIL)!.password;
    const dearer = provider({ ln: 5, r: 1, p: 1 }), old = stored();
    await expect(dearer.login(EMAIL, 'Wrong-Horse-9')).rejects.toMatchObject({ code: 'invalid' });
    expect(stored()).toBe(old);
    expect((await dearer.login(EMAIL, PASSWORD)).step).toBe('totp');
    expect(stored()).toContain('$ln=5,');
    expect((await dearer.login(EMAIL, PASSWORD)).step).toBe('totp');
  });
});

describe('the keys tokens are signed with', () => {
  const world = (keys: Keys = newKeys(START)) => {
    let clock = START, kept = keys;
    const now = () => clock;
    const { accounts: store } = testStores(now);
    const open = () => new LocalAuthProvider({ store, hasher: new PasswordHasher(CHEAP), keys: new KeyRing(kept, now, (k) => { kept = k; }), now, emailCodes: false });
    return { open, now, advance: (ms: number) => (clock += ms), keys: () => kept, store };
  };
  const signIn = async (p: LocalAuthProvider) => {
    const { pending, secret } = await p.beginTotp(await p.login(EMAIL, PASSWORD));
    const { totpNow } = await import('../src/core/totp');
    return (await p.finishTotp(pending, totpNow(secret, START))) as { idToken: string; refreshToken: string };
  };

  it('outlive a restart: a token and a session from before are good after it', async () => {
    const w = world();
    w.open().makeUser({ email: EMAIL, password: PASSWORD, admin: true });
    const { idToken, refreshToken } = await signIn(w.open());
    const after = w.open();
    expect(await after.verifier().verify(idToken)).toMatchObject({ email: EMAIL, groups: ['admins'], authTime: START / 1000, iat: START / 1000, exp: START / 1000 + 3600 });
    w.advance(3601_000);
    await expect(after.verifier().verify(idToken)).rejects.toMatchObject({ name: 'TokenExpiredError' });
    const renewed = await after.refresh(refreshToken);
    expect(renewed.refreshToken).toBeUndefined();
    expect((await after.verifier().verify(renewed.idToken)).authTime).toBe(START / 1000);
    // a year after the sign-in it is over, however often it was used
    w.advance(365 * 86400_000);
    await expect(after.refresh(refreshToken)).rejects.toMatchObject({ code: 'invalid' });
  });

  it('are replaced after a while, and what the one before signed stays good while it lasts', async () => {
    const w = world();
    const p = w.open();
    p.makeUser({ email: EMAIL, password: PASSWORD });
    const { refreshToken } = await signIn(p);
    w.advance(KEY_DAYS * 86400_000 - 1000);
    const last = (await p.refresh(refreshToken)).idToken;
    w.advance(2000);
    const first = (await p.refresh(refreshToken)).idToken;
    const kid = (t: string) => JSON.parse(Buffer.from(t.split('.')[0], 'base64url').toString()).kid as string;
    expect(kid(first)).not.toBe(kid(last));
    expect(w.keys().tokens.map((k) => k.kid)).toEqual([kid(first), kid(last)]);
    for (const v of [p.verifier(), w.open().verifier()]) for (const t of [last, first]) expect((await v.verify(t)).email).toBe(EMAIL);
    // later the old key is believed no more, whatever it signs
    w.advance(3 * 3600_000);
    const [head, body] = last.split('.');
    const forged = `${head}.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), exp: 4e9 })).toString('base64url')}`;
    const signed = `${forged}.${createHmac('sha256', Buffer.from(w.keys().tokens[1].key, 'base64url')).update(forged).digest('base64url')}`;
    await expect(p.verifier().verify(signed)).rejects.toMatchObject({ name: 'TokenInvalidError' });
  });

  it('are the only ones that count: another site\u2019s token, another algorithm and a changed letter are refused', async () => {
    const w = world(), p = w.open();
    p.makeUser({ email: EMAIL, password: PASSWORD });
    const { idToken } = await signIn(p);
    const [head, body, sig] = idToken.split('.');
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString()), header = JSON.parse(Buffer.from(head, 'base64url').toString());
    const sign = (h: unknown, b: unknown) => { const t = `${enc(h)}.${enc(b)}`; return `${t}.${createHmac('sha256', Buffer.from(w.keys().tokens[0].key, 'base64url')).update(t).digest('base64url')}`; };
    expect((await p.verifier().verify(sign(header, claims))).email).toBe(EMAIL);
    for (const bad of [
      `${head}.${enc({ ...claims, 'cognito:groups': ['admins'] })}.${sig}`, `${enc({ ...header, alg: 'none' })}.${body}.`, `${head}.${body}.`, `${head}.${body}`, `${idToken}.x`, 'a.b.c', '',
      sign({ ...header, alg: 'none' }, claims), sign({ ...header, kid: 'other' }, claims), sign(header, { ...claims, aud: 'another-site' }), sign(header, { ...claims, token_use: 'access' }), sign(header, { ...claims, iss: 'x' }),
    ]) await expect(p.verifier().verify(bad), bad.slice(0, 40)).rejects.toMatchObject({ name: 'TokenInvalidError' });
    // the same accounts under other keys: a session goes on (it is no signed thing), an ID token does not
    const elsewhere = new LocalAuthProvider({ store: w.store, hasher: new PasswordHasher(CHEAP), keys: new KeyRing(newKeys(START), w.now), now: w.now });
    await expect(elsewhere.verifier().verify(idToken)).rejects.toMatchObject({ name: 'TokenInvalidError' });
  });

  it('are recognised as whole or damaged', () => {
    const k = newKeys(START);
    expect(isKeys(JSON.parse(JSON.stringify(k)))).toBe(true);
    for (const bad of [null, {}, { ...k, tokens: [] }, { ...k, codes: 'short' }, { ...k, tokens: [{ kid: 'a', key: 'b', made: 1 }] }, { ...k, v: 2 }]) expect(isKeys(bad)).toBe(false);
  });
});

describe('guessing passwords', () => {
  const world = () => {
    let clock = START, from: string | null = '203.0.113.7';
    const now = () => clock, codes = new Map<string, string>();
    const { accounts: store } = testStores(now);
    const p = new LocalAuthProvider({ store, hasher: new PasswordHasher(CHEAP), keys: new KeyRing(newKeys(START), now), now, caller: () => from, send: (_k, email, code) => void codes.set(email, code) });
    p.makeUser({ email: EMAIL, password: PASSWORD, mfa: 'email' });
    const at = (place: string | null) => { from = place; return p; };
    const say = async (place: string, password: string, email = EMAIL) => at(place).login(email, password).then((r) => r.step as string, (e: AuthError) => e.code as string);
    const enter = async (place: string) => { const s = await at(place).login(EMAIL, PASSWORD); await at(place).answerCode(s, codes.get(EMAIL)!); };
    return { p, say, enter, store, advance: (ms: number) => (clock += ms) };
  };
  const STRANGER = '198.51.100.', HOME = '203.0.113.7';

  it('from one place stops after ten, for a quarter of an hour, with the right one too; elsewhere nothing has happened', async () => {
    const w = world();
    for (let i = 0; i < WRONG_FROM_ONE_PLACE.max; i++) expect(await w.say(`${STRANGER}1`, 'Wrong-Horse-9')).toBe('invalid');
    expect(await w.say(`${STRANGER}1`, 'Wrong-Horse-9')).toBe('limit');
    expect(await w.say(`${STRANGER}1`, PASSWORD)).toBe('limit');
    expect(await w.say(HOME, PASSWORD)).toBe('email');
    w.advance(WRONG_FROM_ONE_PLACE.ms);
    expect(await w.say(`${STRANGER}1`, PASSWORD)).toBe('email');
  });

  it('a right one clears the count of its place', async () => {
    const w = world();
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < WRONG_FROM_ONE_PLACE.max - 1; i++) expect(await w.say(HOME, 'Wrong-Horse-9')).toBe('invalid');
      expect(await w.say(HOME, PASSWORD)).toBe('email');
    }
  });

  it('from everywhere at once stops after a hundred, but not for its owner at home', async () => {
    const w = world();
    await w.enter(HOME);
    for (let i = 0; i < WRONG_FROM_ANYWHERE.max; i++) expect(await w.say(STRANGER + (i % 20), 'Wrong-Horse-9')).toBe('invalid');
    expect(await w.say(`${STRANGER}99`, PASSWORD)).toBe('limit');
    expect(await w.say(HOME, PASSWORD)).toBe('email');
    w.advance(WRONG_FROM_ANYWHERE.ms);
    expect(await w.say(`${STRANGER}99`, PASSWORD)).toBe('email');
  });

  it('answers the same, and as often, for an address nobody has', async () => {
    const w = world();
    const tries = async (email: string) => { const out: string[] = []; for (let i = 0; i < 12; i++) out.push(await w.say(`${STRANGER}5`, 'Wrong-Horse-9', email)); return out; };
    expect(await tries('nobody@example.org')).toEqual(await tries(EMAIL));
  });

  it('a hundred at the same moment are a hundred', async () => {
    const w = world();
    const all = await Promise.all(Array.from({ length: 30 }, () => w.say(`${STRANGER}3`, 'Wrong-Horse-9')));
    expect(all.filter((r) => r === 'invalid').length).toBeLessThanOrEqual(WRONG_FROM_ONE_PLACE.max);
  });

  it('costs one hash for an address with an account and for one without', async () => {
    const { accounts: store } = testStores(() => START);
    let hashes = 0;
    class Counting extends PasswordHasher { override check(...a: Parameters<PasswordHasher['check']>) { hashes++; return super.check(...a); } }
    const p = new LocalAuthProvider({ store, hasher: new Counting(CHEAP), keys: new KeyRing(newKeys(START), () => START), now: () => START });
    p.makeUser({ email: EMAIL, password: PASSWORD, mfa: 'totp' });
    p.makeUser({ email: 'kit@example.org', password: PASSWORD, temporary: true });
    p.makeUser({ email: 'hal@example.org', password: PASSWORD });
    await p.setDisabled((await p.listUsers()).find((u) => u.email === 'hal@example.org')!.sub, true);
    for (const email of [EMAIL, 'kit@example.org', 'hal@example.org', 'nobody@example.org']) {
      const before = hashes;
      await expect(p.login(email, 'Wrong-Horse-9')).rejects.toMatchObject({ code: 'invalid' });
      expect(hashes - before, email).toBe(1);
    }
  });
});

describe('codes', () => {
  it('a code for a new password dies after ten wrong tries and after an hour, and nothing readable of it is stored', async () => {
    let clock = START;
    const now = () => clock, codes = new Map<string, string>();
    const { accounts: store } = testStores(now);
    const p = new LocalAuthProvider({ store, hasher: new PasswordHasher(CHEAP), keys: new KeyRing(newKeys(START), now), now, send: (_k, email, code) => void codes.set(email, code) });
    p.makeUser({ email: EMAIL, password: PASSWORD, mfa: 'totp' });
    const wrong = () => (codes.get(EMAIL) === '00000000' ? '11111111' : '00000000');
    await p.forgot(EMAIL);
    expect(codes.get(EMAIL)).toMatch(/^\d{8}$/);
    expect(JSON.stringify(store.byEmail(EMAIL))).not.toContain(codes.get(EMAIL));
    for (let i = 0; i < 10; i++) await expect(p.reset(EMAIL, wrong(), 'Another-Horse-1')).rejects.toMatchObject({ code: 'code' });
    await expect(p.reset(EMAIL, codes.get(EMAIL)!, 'Another-Horse-1')).rejects.toMatchObject({ code: 'code' });
    await p.forgot(EMAIL);
    clock += 3600_000;
    await expect(p.reset(EMAIL, codes.get(EMAIL)!, 'Another-Horse-1')).rejects.toMatchObject({ code: 'code' });
    await p.forgot(EMAIL);
    await p.reset(EMAIL, codes.get(EMAIL)!, 'Another-Horse-1');
    await expect(p.reset(EMAIL, codes.get(EMAIL)!, 'Another-Horse-2')).rejects.toMatchObject({ code: 'code' });
    expect((await p.login(EMAIL, 'Another-Horse-1')).step).toBe('totp');
  });

  it('mail that cannot be sent: a sign-in says so, and somebody who only typed an address is not told', async () => {
    const { accounts: store } = testStores(() => START);
    const log: string[] = [];
    const p = new LocalAuthProvider({ store, hasher: new PasswordHasher(CHEAP), keys: new KeyRing(newKeys(START), () => START), now: () => START, send: async () => { throw new Error('the server hung up'); }, log: (e, f) => log.push(`${e} ${JSON.stringify(f)}`) });
    p.makeUser({ email: EMAIL, password: PASSWORD, mfa: 'email' });
    p.makeUser({ email: 'kit@example.org', password: PASSWORD, mfa: 'totp' });
    await expect(p.login(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'no_factor' });
    await p.forgot('kit@example.org');
    expect((await p.createUser({ email: 'hal@example.org', givenName: 'Hal', familyName: 'Voss' })).outcome).toBe('created');
    await new Promise((go) => setTimeout(go, 5));
    expect(log).toEqual(['code_not_sent {"kind":"signin","name":"Error"}', 'code_not_sent {"kind":"reset","name":"Error"}', 'code_not_sent {"kind":"confirm","name":"Error"}']);
  });

  it('a temporary password works for a day', async () => {
    let clock = START;
    const { accounts: store } = testStores(() => clock);
    const p = new LocalAuthProvider({ store, hasher: new PasswordHasher(CHEAP), keys: new KeyRing(newKeys(START), () => clock), now: () => clock, emailCodes: false });
    p.makeUser({ email: EMAIL, password: PASSWORD, temporary: true, admin: true });
    clock += 86399_000;
    expect((await p.login(EMAIL, PASSWORD)).step).toBe('password');
    clock += 1000;
    await expect(p.login(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'invalid' });
    // and one lent to somebody ends their sessions; the app they have stays, unless it is to go
    p.makeUser({ email: 'bea@example.org', password: PASSWORD, mfa: 'totp' });
    p.lendPassword('bea@example.org', 'Lent-Lantern-11', { secondStep: false });
    const next = await p.newPassword(await p.login('bea@example.org', 'Lent-Lantern-11'), 'Chosen-Lantern-11');
    expect(next.step).toBe('totp');
    p.lendPassword('bea@example.org', 'Lent-Lantern-12', { secondStep: true });
    expect((await p.newPassword(await p.login('bea@example.org', 'Lent-Lantern-12'), 'Chosen-Lantern-12')).step).toBe('setup');
    expect(p.lendPassword('nobody@example.org', 'Lent-Lantern-13', { secondStep: false })).toBeNull();
  });
});
