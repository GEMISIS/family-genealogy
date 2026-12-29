import { describe, expect, it } from 'vitest';
import { createProfileService, insertAccount } from '../src/core/profile';
import { confirmJoin, joinOf, undoJoin } from '../src/core/joined';
import { undoOwnDetails } from '../src/core/own-details';
import { reopenOwn } from '../src/core/undo';
import {
  buildCookie,
  clearSessionCookies,
  createSessionService,
  csrfOk,
  idCookie,
  refreshCookie,
  sessionCookies,
  userFromClaims,
} from '../src/core/session';
import type { HttpReq } from '../src/http';
import { gunzipSync } from 'node:zlib';
import { fromApiGatewayV2, gzipResult, parseCookies, toApiGatewayV2 } from '../src/http';
import { MemoryAuthProvider } from '../src/memory/auth';
import { testStores } from './stores';
import type { IdClaims } from '../src/ports';
import { fixtureRaw, seededDatabase } from './fixtures';

const ORIGIN = 'https://family.test';
const req = (method: string, headers: Record<string, string> = {}, cookies: Record<string, string> = {}): HttpReq => ({ method, path: '/api/x', query: {}, headers, cookies, body: null });

describe('cookies', () => {
  it('builds the ID cookie exactly as specified', () => {
    expect(idCookie('aaa.bbb.ccc', true)).toBe('fh_id=aaa.bbb.ccc; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=3600');
  });

  it('builds the refresh cookie exactly as specified, scoped to /api/auth', () => {
    expect(refreshCookie('r3fr3sh', true)).toBe('fh_rt=r3fr3sh; HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=31536000');
  });

  it('drops Secure only when told to (local http)', () => {
    expect(idCookie('t', false)).toBe('fh_id=t; HttpOnly; SameSite=Lax; Path=/; Max-Age=3600');
    expect(idCookie('t', false)).not.toContain('Secure');
  });

  it('sets both cookies after login and only the ID cookie after a plain refresh', () => {
    expect(sessionCookies({ idToken: 'i', refreshToken: 'r', expiresIn: 3600 }, true)).toHaveLength(2);
    expect(sessionCookies({ idToken: 'i', expiresIn: 3600 }, true)).toEqual([idCookie('i', true)]);
  });

  it('clears both cookies on their own paths', () => {
    expect(clearSessionCookies(true)).toEqual([
      'fh_id=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0',
      'fh_rt=; HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=0',
    ]);
  });

  it('refuses values that could inject attributes or headers', () => {
    for (const v of ['a; Domain=evil.test', 'a\r\nSet-Cookie: x=y', 'a b', 'a,b', 'a"b']) {
      expect(() => buildCookie('fh_id', v, { path: '/', maxAge: 1, sameSite: 'Lax', secure: true })).toThrow();
    }
    expect(() => buildCookie('bad name', 'v', { path: '/', maxAge: 1, sameSite: 'Lax', secure: true })).toThrow();
  });

  it('parses a Cookie header and the API Gateway cookies array', () => {
    expect(parseCookies('fh_id=abc; other=1; fh_id=second; broken')).toEqual({ fh_id: 'abc', other: '1' });
    expect(parseCookies(['fh_id=abc', 'fh_rt=def%3D'])).toEqual({ fh_id: 'abc', fh_rt: 'def=' });
    expect(parseCookies(undefined)).toEqual({});
  });
});

describe('CSRF rule', () => {
  const origins = [ORIGIN];

  it('lets GET and HEAD through without the header', () => {
    expect(csrfOk(req('GET'), origins)).toBe(true);
    expect(csrfOk(req('HEAD'), origins)).toBe(true);
  });

  it('requires X-FH: 1 on every other method', () => {
    for (const method of ['POST', 'PATCH', 'DELETE', 'PUT', 'OPTIONS']) {
      expect(csrfOk(req(method), origins), method).toBe(false);
      expect(csrfOk(req(method, { 'x-fh': '1' }), origins), method).toBe(true);
    }
    expect(csrfOk(req('POST', { 'x-fh': 'true' }), origins)).toBe(false);
    expect(csrfOk(req('POST', { 'x-fh': '' }), origins)).toBe(false);
  });

  it('requires Origin, when present, to be the site origin', () => {
    expect(csrfOk(req('POST', { 'x-fh': '1', origin: ORIGIN }), origins)).toBe(true);
    for (const origin of ['https://evil.test', 'http://family.test', 'https://family.test.evil.test', 'https://family.test:8443', 'null', '']) {
      expect(csrfOk(req('POST', { 'x-fh': '1', origin }), origins), origin).toBe(false);
    }
  });

  it('refuses a fetch the browser reports as cross-site', () => {
    expect(csrfOk(req('POST', { 'x-fh': '1', 'sec-fetch-site': 'cross-site' }), origins)).toBe(false);
    expect(csrfOk(req('POST', { 'x-fh': '1', 'sec-fetch-site': 'same-origin' }), origins)).toBe(true);
  });

  it('accepts the extra local origin only when it is configured', () => {
    const local = ['http://localhost:8787', 'http://127.0.0.1:8787'];
    expect(csrfOk(req('POST', { 'x-fh': '1', origin: 'http://127.0.0.1:8787' }), local)).toBe(true);
    expect(csrfOk(req('POST', { 'x-fh': '1', origin: 'http://127.0.0.1:8787' }), origins)).toBe(false);
  });
});

describe('session → user', () => {
  const claims: IdClaims = { sub: 's1', email: 'rel@family.test', givenName: 'Rel', familyName: 'Ative', birthSurname: 'Born', groups: [], iat: 100, exp: 200 };

  it('maps claims and profile to the user, admin only through the admins group', () => {
    expect(userFromClaims(claims, {})).toEqual({
      sub: 's1', email: 'rel@family.test', givenName: 'Rel', familyName: 'Ative', birthSurname: 'Born', personId: null, linkStatus: 'none', isAdmin: false, assistantAdmin: false, researchConsent: false, researchConsentAt: null,
    });
    expect(userFromClaims({ ...claims, groups: ['admins'] }, {}).isAdmin).toBe(true);
    expect(userFromClaims({ ...claims, groups: ['Admins', 'admin', 'editors'] }, {}).isAdmin).toBe(false);
    const u = userFromClaims(claims, { givenName: 'Renamed', personId: 'lee', researchConsent: true, researchConsentAt: '2026-01-01T00:00:00.000Z' });
    expect(u).toMatchObject({ givenName: 'Renamed', familyName: 'Ative', personId: 'lee', researchConsent: true, researchConsentAt: '2026-01-01T00:00:00.000Z' });
    // an account's link is an administrator's (the invite), so a linked account reads as confirmed
    expect(u.linkStatus).toBe('confirmed');
    expect(userFromClaims(claims, { personId: 'lee', linkStatus: 'confirmed' }).linkStatus).toBe('confirmed');
    expect(userFromClaims(claims, { personId: 'lee', linkStatus: 'pending' }).linkStatus).toBe('pending');
    expect(userFromClaims(claims, { personId: null, linkStatus: 'confirmed' }).linkStatus).toBe('none');
  });

  async function setup(ttl = 3600) {
    let clock = Date.parse('2026-06-01T00:00:00Z');
    const now = () => clock;
    const db = seededDatabase(fixtureRaw());
    const auth = new MemoryAuthProvider({ now, store: testStores(now).accounts, idTokenTtl: ttl });
    const user = auth.seedUser({ email: 'rel@family.test', password: 'Correct-Horse-9', givenName: 'Rel', familyName: 'Ative' });
    // an identity is nothing without its account row: every account belongs to a person in the tree
    await insertAccount(db, { id: user.sub, personId: 'lee', email: user.email, status: 'active', settled: true }, new Date(now()).toISOString());
    const profiles = createProfileService({ db, now, ends: { undoOwnDetails, reopenOwn, joinOf, confirmJoin, undoJoin } });
    const sessions = createSessionService({ verifier: auth.verifier(), profiles });
    const tokens = auth.tokensFor('rel@family.test');
    return { sessions, profiles, tokens, user, auth, advance: (ms: number) => (clock += ms) };
  }

  it('accepts a valid ID token cookie', async () => {
    const { sessions, tokens, user } = await setup();
    const s = await sessions.fromRequest(req('GET', {}, { fh_id: tokens.idToken }));
    expect(s.ok && s.user.sub).toBe(user.sub);
  });

  it('reports no cookie, a tampered token and an expired token differently', async () => {
    const { sessions, tokens, advance } = await setup();
    expect(await sessions.fromRequest(req('GET'))).toEqual({ ok: false, reason: 'none' });
    const [h, p, sig] = tokens.idToken.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), 'cognito:groups': ['admins'] })).toString('base64url');
    expect(await sessions.fromRequest(req('GET', {}, { fh_id: `${h}.${forged}.${sig}` }))).toEqual({ ok: false, reason: 'invalid' });
    expect(await sessions.fromRequest(req('GET', {}, { fh_id: 'not-a-token' }))).toEqual({ ok: false, reason: 'invalid' });
    expect(await sessions.fromRequest(req('GET', {}, { fh_id: 'x'.repeat(9000) }))).toEqual({ ok: false, reason: 'invalid' });
    advance(3601_000);
    expect(await sessions.fromRequest(req('GET', {}, { fh_id: tokens.idToken }))).toEqual({ ok: false, reason: 'expired' });
  });

  it('never reads a bearer token or the refresh cookie as a session', async () => {
    const { sessions, tokens } = await setup();
    expect(await sessions.fromRequest(req('GET', { authorization: `Bearer ${tokens.idToken}` }))).toEqual({ ok: false, reason: 'none' });
    expect(await sessions.fromRequest(req('GET', {}, { fh_rt: tokens.refreshToken! }))).toEqual({ ok: false, reason: 'none' });
  });

  it('ends sessions of a disabled account and makes older tokens refresh after a role change', async () => {
    const { sessions, profiles, tokens, user, advance } = await setup();
    await profiles.patch(user.sub, { validAfter: Math.floor(Date.parse('2026-06-01T00:00:10Z') / 1000) });
    expect(await sessions.fromRequest(req('GET', {}, { fh_id: tokens.idToken }))).toEqual({ ok: false, reason: 'expired' });
    advance(60_000);
    const fresh = await (await setup()).tokens; // unrelated provider: its tokens must not verify here
    expect((await sessions.fromRequest(req('GET', {}, { fh_id: fresh.idToken }))).ok).toBe(false);
    await profiles.patch(user.sub, { validAfter: 0, disabled: true });
    expect(await sessions.fromRequest(req('GET', {}, { fh_id: tokens.idToken }))).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('API Gateway adapter', () => {
  it('turns a v2 event into a request: lower-case headers, cookies array, decoded query, base64 body', () => {
    const r = fromApiGatewayV2({
      rawPath: '/api/search/',
      rawQueryString: 'q=ana%20b%C5%99ezina&limit=5&limit=9',
      cookies: ['fh_id=abc', 'theme=dark'],
      headers: { 'X-FH': '1', Origin: ORIGIN, 'content-type': 'application/json' },
      body: Buffer.from('{"a":1}').toString('base64'),
      isBase64Encoded: true,
      requestContext: { http: { method: 'post' } },
    });
    expect(r).toMatchObject({ method: 'POST', path: '/api/search', body: '{"a":1}' });
    expect(r.query).toEqual({ q: 'ana březina', limit: '5' });
    expect(r.headers['x-fh']).toBe('1');
    expect(r.headers.origin).toBe(ORIGIN);
    expect(r.cookies).toEqual({ fh_id: 'abc', theme: 'dark' });
  });

  it('returns cookies through the cookies array, not a header', () => {
    const out = toApiGatewayV2({ status: 200, headers: { 'content-type': 'application/json' }, cookies: ['fh_id=a; HttpOnly', 'fh_rt=b; HttpOnly'], body: '{}' });
    expect(out).toEqual({ statusCode: 200, headers: { 'content-type': 'application/json' }, cookies: ['fh_id=a; HttpOnly', 'fh_rt=b; HttpOnly'], body: '{}' });
    expect(toApiGatewayV2({ status: 304 })).toEqual({ statusCode: 304, headers: {} });
  });

  it('gzips large bodies only for clients that accept it, keeping cookies and status', () => {
    const event = (accept?: string) => ({ rawPath: '/api/index', headers: accept ? { 'Accept-Encoding': accept } : {}, requestContext: { http: { method: 'GET' } } });
    const body = JSON.stringify({ people: new Array(500).fill({ name: 'Ålder, Saint-Étienne' }) });
    const big = toApiGatewayV2({ status: 200, headers: { etag: '"x"' }, cookies: ['a=b'], body });
    const zipped = gzipResult(event('br, gzip'), big);
    expect(zipped.isBase64Encoded).toBe(true);
    expect(zipped.headers).toMatchObject({ etag: '"x"', 'content-encoding': 'gzip', vary: 'Accept-Encoding' });
    expect(zipped.cookies).toEqual(['a=b']);
    expect(gunzipSync(Buffer.from(zipped.body!, 'base64')).toString('utf8')).toBe(body);
    expect(zipped.body!.length).toBeLessThan(body.length / 5);
    expect(gzipResult(event(), big)).toBe(big);
    expect(gzipResult(event('identity'), big)).toBe(big);
    const small = toApiGatewayV2({ status: 200, body: '{"ok":true}' });
    expect(gzipResult(event('gzip'), small)).toBe(small);
  });
});
