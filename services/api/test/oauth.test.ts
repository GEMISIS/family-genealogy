/**
 * The OAuth authorization server, end to end through the router on the in-memory implementations:
 * metadata, registration, the authorization-code + PKCE flow, refresh, revocation, client metadata
 * documents and the "Connected apps" page.
 */
import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { FetchedDocument } from '../src/oauth/cimd';
import { cacheSeconds, checkMetadataDocument, isPublicAddress, parseMetadataClientId, validateMetadataDocument } from '../src/oauth/cimd';
import type { ConnectionAge } from '../src/oauth/authorize';
import { staleConnections } from '../src/oauth/authorize';
import { MAX_CLIENTS } from '../src/oauth/common';
import { isValidRedirectUri, redirectUriMatches } from '../src/oauth/redirects';
import type { Reply, TestApp } from './fixtures';
import { Client, ORIGIN, makeApp, signIn, signInAdmin, signUpRelative } from './fixtures';

const RESOURCE = `${ORIGIN}/mcp`;
const REDIRECT = 'https://client.example/callback';
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const s256 = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
const newVerifier = () => randomBytes(40).toString('base64url');

/** A non-browser client: no cookies, no Origin, no X-FH. */
const machine = { csrf: false, origin: null, cookies: false } as const;

function postForm(c: Client, path: string, params: Record<string, string>, extra: Record<string, string> = {}): Promise<Reply> {
  return c.send('POST', path, new URLSearchParams(params).toString(), { ...machine, headers: { ...FORM, ...extra } });
}

/** A browser submitting a form on the site: cookies and Origin, but no X-FH (forms cannot send it). */
function browserForm(c: Client, path: string, params: Record<string, string>, opts: { origin?: string | null; headers?: Record<string, string> } = {}): Promise<Reply> {
  return c.send('POST', path, new URLSearchParams(params).toString(), { csrf: false, origin: opts.origin === undefined ? ORIGIN : opts.origin, headers: { ...FORM, ...(opts.headers ?? {}) } });
}

async function register(t: TestApp, body: Record<string, unknown> = {}): Promise<Reply> {
  return new Client(t.app).send('POST', '/oauth/register', { redirect_uris: [REDIRECT], client_name: 'Research Helper', token_endpoint_auth_method: 'none', ...body }, machine);
}

function authorizeUrl(clientId: string, challenge: string, extra: Record<string, string | undefined> = {}): string {
  const params: Record<string, string | undefined> = {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st-4be1',
    resource: RESOURCE,
    ...extra,
  };
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, v);
  return `/oauth/authorize?${q.toString()}`;
}

const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** The hidden fields of the consent form, as a browser would submit them. */
function hiddenFields(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) out[unescape(m[1])] = unescape(m[2]);
  // the box that an address the site does not know asks for, ticked
  if (html.includes('id="oa-sure"')) out.sure = 'yes';
  return out;
}

/** Where the browser is sent: a redirect, or (after the consent form, for an app on this device) a page that moves on by itself. */
function location(r: Reply): URL {
  if (r.status === 200) {
    const m = /<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(r.body as string);
    expect(m, 'a page that continues to the app').not.toBeNull();
    const target = unescape(m![1]);
    expect(r.body as string).toContain(`<a class="btn" href="${m![1]}">Continue to the app</a>`);
    expect(r.headers['location']).toBeUndefined();
    expect(r.headers['cache-control']).toBe('no-store');
    return new URL(target);
  }
  expect([302, 303]).toContain(r.status);
  return new URL(r.headers['location']);
}

interface Flow {
  t: TestApp;
  user: Client;
  clientId: string;
  verifier: string;
}

async function setup(): Promise<Flow> {
  const t = makeApp();
  const user = await signInAdmin(t);
  const reg = await register(t);
  expect(reg.status).toBe(201);
  return { t, user, clientId: reg.body.client_id as string, verifier: newVerifier() };
}

/** GET the consent page and press a button. */
async function consent(f: Flow, decision: 'allow' | 'deny' = 'allow', extra: Record<string, string | undefined> = {}): Promise<Reply> {
  const page = await f.user.get(authorizeUrl(f.clientId, s256(f.verifier), extra));
  expect(page.status).toBe(200);
  return browserForm(f.user, '/oauth/authorize', { ...hiddenFields(page.body as string), decision });
}

async function codeFor(f: Flow, extra: Record<string, string | undefined> = {}): Promise<string> {
  const r = await consent(f, 'allow', extra);
  const code = location(r).searchParams.get('code');
  expect(code).toMatch(/^fhc_[A-Za-z0-9_-]{43}$/);
  return code as string;
}

function exchange(f: Flow, code: string, over: Record<string, string> = {}): Promise<Reply> {
  return postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'authorization_code', code, code_verifier: f.verifier, client_id: f.clientId, redirect_uri: REDIRECT, resource: RESOURCE, ...over });
}

async function tokensFor(f: Flow): Promise<{ access_token: string; refresh_token: string }> {
  const r = await exchange(f, await codeFor(f));
  expect(r.status).toBe(200);
  return r.body;
}

const invalidGrant = (r: Reply) => {
  expect(r.status).toBe(400);
  expect(r.body.error).toBe('invalid_grant');
  expect(r.headers['cache-control']).toBe('no-store');
};

async function bearerWorks(t: TestApp, token: string): Promise<boolean> {
  const req = { method: 'POST', path: '/mcp', query: {}, headers: { authorization: `Bearer ${token}` }, cookies: {}, body: null };
  return (await t.app.deps.bearerUser(req)) !== null;
}

// ---------------------------------------------------------------------------------------------

describe('metadata documents', () => {
  it('serves RFC 9728 protected resource metadata at the root and the /mcp path', async () => {
    const t = makeApp();
    const anon = new Client(t.app);
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const r = await anon.get(path);
      expect(r.status, path).toBe(200);
      expect(r.headers['content-type']).toContain('application/json');
      expect(r.body).toEqual({
        resource: RESOURCE,
        authorization_servers: [ORIGIN],
        scopes_supported: ['mcp'],
        bearer_methods_supported: ['header'],
        resource_name: 'Family history (private)',
      });
    }
  });

  it('serves RFC 8414 authorization server metadata that promises only what exists', async () => {
    const t = makeApp();
    const r = await new Client(t.app).get('/.well-known/oauth-authorization-server');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      revocation_endpoint: `${ORIGIN}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    });
  });

  it('says nothing about the family, and answers nothing else under /.well-known', async () => {
    const t = makeApp();
    const anon = new Client(t.app);
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server']) {
      const text = (await anon.get(path)).raw.body as string;
      for (const word of ['Test family', 'Alder', 'Kit', 'Wren']) expect(text.includes(word), word).toBe(false);
    }
    expect((await anon.get('/.well-known/openid-configuration')).status).toBe(404);
    const post = await anon.send('POST', '/.well-known/oauth-authorization-server', {}, machine);
    expect(post.status).toBe(405);
    expect(post.headers['allow']).toBe('GET');
  });
});

describe('dynamic client registration', () => {
  it('registers a public client and stores nothing secret', async () => {
    const t = makeApp();
    const r = await register(t, { redirect_uris: [REDIRECT, 'http://127.0.0.1:33418/callback', 'http://localhost/cb', 'http://[::1]:7/cb'], application_type: 'native', client_uri: 'https://client.example' });
    expect(r.status).toBe(201);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).toMatchObject({
      redirect_uris: [REDIRECT, 'http://127.0.0.1:33418/callback', 'http://localhost/cb', 'http://[::1]:7/cb'],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      client_name: 'Research Helper',
      application_type: 'native',
      scope: 'mcp',
    });
    expect(r.body.client_id).toMatch(/^mcp_[A-Za-z0-9_-]{22}$/);
    expect(r.body).not.toHaveProperty('client_secret');
    const stored = await t.kv.get(`OAUTHCLIENT#${r.body.client_id}`, 'META');
    expect(stored).toMatchObject({ clientId: r.body.client_id, redirectUris: r.body.redirect_uris, gsi1pk: 'OAUTHCLIENT' });
    expect(JSON.stringify(stored)).not.toMatch(/secret/i);
    // unused registrations are short-lived
    expect(stored!.ttl).toBe(Math.floor(t.now() / 1000) + 24 * 3600);
  });

  it('registers a client that asked for a secret as the public client it will be', async () => {
    const t = makeApp();
    const r = await register(t, { token_endpoint_auth_method: 'client_secret_basic', grant_types: ['authorization_code'] });
    expect(r.status).toBe(201);
    expect(r.body.token_endpoint_auth_method).toBe('none');
    expect(r.body).not.toHaveProperty('client_secret');
  });

  it('refuses redirect URIs that are not https or loopback http, or that carry fragments, credentials or wildcards', async () => {
    const t = makeApp();
    const bad: unknown[] = [
      ['http://client.example/callback'],
      ['http://192.168.1.10/callback'],
      ['https://client.example/callback#frag'],
      ['https://client.example/callback#'],
      ['https://*.client.example/callback'],
      ['https://user:pw@client.example/callback'],
      ['myapp://callback'],
      ['javascript:alert(1)'],
      ['data:text/html,x'],
      ['/relative/path'],
      ['https://client.example/a b'],
      ['https://client.example/"><script>'],
      [`https://client.example/${'x'.repeat(500)}`],
      [REDIRECT, 'http://evil.example/cb'],
      [],
      'https://client.example/callback',
      Array.from({ length: 11 }, (_, i) => `https://client.example/cb${i}`),
      [42],
    ];
    for (const redirect_uris of bad) {
      const r = await register(t, { redirect_uris });
      expect(r.status, JSON.stringify(redirect_uris).slice(0, 60)).toBe(400);
      expect(r.body.error).toBe('invalid_redirect_uri');
    }
    expect(await t.kv.queryIndex('OAUTHCLIENT')).toHaveLength(0);
  });

  it('refuses malformed, oversized and unsupported registrations', async () => {
    const t = makeApp();
    const anon = new Client(t.app);
    expect((await anon.send('POST', '/oauth/register', '{not json', machine)).status).toBe(400);
    expect((await anon.send('POST', '/oauth/register', '[1]', machine)).status).toBe(400);
    expect((await postForm(anon, '/oauth/register', { redirect_uris: REDIRECT })).body.error).toBe('invalid_client_metadata');
    const huge = await register(t, { client_name: 'x', padding: 'y'.repeat(9000) });
    expect(huge.status).toBe(413);
    expect((await register(t, { grant_types: ['client_credentials'] })).body.error).toBe('invalid_client_metadata');
    expect((await register(t, { response_types: ['token'] })).body.error).toBe('invalid_client_metadata');
    expect((await register(t, { client_name: 'n'.repeat(101) })).body.error).toBe('invalid_client_metadata');
    expect((await anon.get('/oauth/register')).status).toBe(405);
    expect(await t.kv.queryIndex('OAUTHCLIENT')).toHaveLength(0);
  });

  it('caps the number of clients: never-approved registrations make room, approved ones do not', async () => {
    const t = makeApp();
    const first = (await register(t)).body.client_id as string;
    for (let i = 1; i < MAX_CLIENTS; i++) {
      t.advance(1);
      expect((await register(t)).status).toBe(201);
    }
    expect(await t.kv.queryIndex('OAUTHCLIENT', { limit: 1000 })).toHaveLength(MAX_CLIENTS);
    // a flood pushes nobody out: the app someone is connecting right now is still there, and the next one waits
    t.advance(1000);
    const flooded = await register(t);
    expect([flooded.status, flooded.body.error]).toEqual([429, 'temporarily_unavailable']);
    expect(Number(flooded.headers['retry-after'])).toBeGreaterThan(890);
    expect(Number(flooded.headers['retry-after'])).toBeLessThanOrEqual(900);
    expect(await t.kv.get(`OAUTHCLIENT#${first}`, 'META')).not.toBeNull();
    // after the time it was told, there is room: the oldest registration nobody approved goes, and only that one
    t.advance(Number(flooded.headers['retry-after']) * 1000);
    expect((await register(t)).status).toBe(201);
    expect(await t.kv.queryIndex('OAUTHCLIENT', { limit: 1000 })).toHaveLength(MAX_CLIENTS);
    expect(await t.kv.get(`OAUTHCLIENT#${first}`, 'META')).toBeNull();
    // when every client is one a family member approved, registration waits
    for (const c of await t.kv.queryIndex('OAUTHCLIENT', { limit: 1000 })) await t.kv.update(c.pk, c.sk, { usedAt: new Date(t.now()).toISOString() });
    const full = await register(t);
    expect(full.status).toBe(429);
    expect(full.body.error).toBe('temporarily_unavailable');
    expect(full.headers['retry-after']).toBe('3600');
  });
});

describe('redirect URI rules', () => {
  it('matches exactly, except for the port of a loopback redirect', () => {
    const registered = ['https://client.example/callback', 'http://127.0.0.1/callback', 'http://localhost:8080/cb?x=1'];
    expect(redirectUriMatches(registered, 'https://client.example/callback')).toBe(true);
    expect(redirectUriMatches(registered, 'http://127.0.0.1:51234/callback')).toBe(true);
    expect(redirectUriMatches(registered, 'http://localhost:9/cb?x=1')).toBe(true);
    for (const no of [
      'https://client.example/callback/',
      'https://client.example/callback?x=1',
      'https://client.example:8443/callback',
      'https://CLIENT.example/callback',
      'https://client.example.evil.test/callback',
      'http://127.0.0.1:51234/other',
      'http://localhost:9/cb',
      'http://localhost:51234/callback',
      'http://[::1]:51234/callback',
      'https://127.0.0.1/callback',
      'http://127.0.0.1:51234/callback#x',
    ]) {
      expect(redirectUriMatches(registered, no), no).toBe(false);
    }
    expect(isValidRedirectUri('https://client.example/cb')).toBe(true);
    expect(isValidRedirectUri('https://%2A.client.example/cb')).toBe(false);
  });
});

describe('authorization code flow with PKCE', () => {
  it('carries a long state through sign-in and returns it untouched (an app with a state of a few thousand characters)', async () => {
    // Gemini's sign-in could not finish: its state was longer than the 1,024 characters this server allowed, so the
    // refusal went back without it and Google said the "state" parameter was missing.
    const { t, clientId, verifier } = await setup();
    const browser = new Client(t.app);
    const long = 'A1b2-C3d4_E5f6.'.repeat(260); // 3,900 characters
    const r = await browser.get(authorizeUrl(clientId, s256(verifier), { state: long }));
    expect(r.status).toBe(302);
    expect(r.headers['location']).toBe('/login'); // accepted: on to sign-in, not back to the app with an error
    // too long for a cookie: the cookie carries a handle, and the request is kept here
    expect(r.setCookies[0]).toMatch(/^fh_next=k[A-Za-z0-9_-]{20,80}; HttpOnly; Secure; SameSite=Strict; Path=\/api\/auth; Max-Age=600$/);
    const next = await browser.get('/api/auth/next');
    const remembered = next.body.next as string;
    expect(new URLSearchParams(remembered.slice(remembered.indexOf('?') + 1)).get('state')).toBe(long);
    // told once, then forgotten: neither the cookie nor a replayed handle gives it again
    expect((await browser.get('/api/auth/next')).body).toEqual({ next: null });
    const handle = /^fh_next=(k[A-Za-z0-9_-]+);/.exec(r.setCookies[0])![1];
    browser.jar.set('fh_next', { value: handle, path: '/api/auth' });
    expect((await browser.get('/api/auth/next')).body).toEqual({ next: null });
    // a handle nobody was given finds nothing
    browser.jar.set('fh_next', { value: 'k' + 'x'.repeat(43), path: '/api/auth' });
    expect((await browser.get('/api/auth/next')).body).toEqual({ next: null });
    // beyond the limit the request is still refused, and says why in the log
    const tooLong = await browser.get(authorizeUrl(clientId, s256(verifier), { state: 'z'.repeat(4097) }));
    expect(tooLong.status).toBe(400);
    expect(tooLong.headers['location']).toBeUndefined();
    expect(tooLong.body as string).toContain('state is too long');
    expect(t.log.some((l) => l.event === 'oauth_authorize_refused')).toBe(true);
  });

  it('without a session: remembers the validated request and sends the browser to the sign-in page', async () => {
    const { t, clientId, verifier } = await setup();
    const browser = new Client(t.app);
    const url = authorizeUrl(clientId, s256(verifier), { junk: 'dropped' });
    const r = await browser.get(url);
    expect(r.status).toBe(302);
    expect(r.headers['location']).toBe('/login');
    expect(r.setCookies).toHaveLength(1);
    expect(r.setCookies[0]).toMatch(/^fh_next=[A-Za-z0-9_-]+; HttpOnly; Secure; SameSite=Strict; Path=\/api\/auth; Max-Age=600$/);

    // the web app asks where to go once the person is signed in; it is told once
    const next = await browser.get('/api/auth/next');
    expect(next.status).toBe(200);
    const remembered = next.body.next as string;
    expect(remembered.startsWith('/oauth/authorize?')).toBe(true);
    const q = new URLSearchParams(remembered.slice(remembered.indexOf('?') + 1));
    expect(Object.fromEntries(q)).toEqual({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: s256(verifier), code_challenge_method: 'S256', state: 'st-4be1', resource: RESOURCE });
    expect(next.setCookies[0]).toMatch(/^fh_next=; HttpOnly; Secure; SameSite=Strict; Path=\/api\/auth; Max-Age=0$/);
    expect((await browser.get('/api/auth/next')).body).toEqual({ next: null });

    // a cookie someone planted cannot turn this into a redirect elsewhere
    for (const planted of ['https://evil.example/', '//evil.example/x', '/api/admin/users', '/oauth/authorize', '/oauth/authorize?x=1#frag', 'not base64!']) {
      browser.jar.set('fh_next', { value: Buffer.from(planted).toString('base64url'), path: '/api/auth' });
      expect((await browser.get('/api/auth/next')).body, planted).toEqual({ next: null });
    }
  });

  it('inherits two-factor sign-in: a password alone is not a session, so there is no consent page until the second factor', async () => {
    const { t, clientId, verifier } = await setup();
    t.auth.seedUser({ email: 'rel@family.test', password: 'Correct-Horse-9', givenName: 'Rel', familyName: 'Ative', mfa: 'totp' });
    const browser = new Client(t.app);
    const url = authorizeUrl(clientId, s256(verifier));
    expect((await browser.get(url)).headers['location']).toBe('/login');

    // the password is right, and the authorization endpoint still sees nobody
    const password = await browser.post('/api/auth/login', { email: 'rel@family.test', password: 'Correct-Horse-9' });
    expect(password.body).toEqual({ next: 'code', factor: 'totp', canEmail: false });
    const half = await browser.get(url);
    expect(half.status).toBe(302);
    expect(half.headers['location']).toBe('/login');
    // nor does a wrong code change that
    expect((await browser.post('/api/auth/mfa/code', { code: '000000' === t.auth.totpCode('rel@family.test') ? '111111' : '000000' })).status).toBe(400);
    expect((await browser.get(url)).headers['location']).toBe('/login');

    // the second factor makes the session the consent page rides on
    expect((await browser.post('/api/auth/mfa/code', { code: t.auth.totpCode('rel@family.test') })).status).toBe(200);
    const page = await browser.get(url);
    expect(page.status).toBe(200);
    expect(String(page.body)).toContain('name="decision"');
  });

  it('with a session: consent page → Allow → code → tokens → the MCP server accepts the access token', async () => {
    const f = await setup();
    const { t, user, clientId, verifier } = f;
    const page = await user.get(authorizeUrl(clientId, s256(verifier)));
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.headers['x-frame-options']).toBe('DENY');
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    const html = page.body as string;
    // nothing the site's Content-Security-Policy would block
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<style/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).toContain('<link rel="stylesheet" href="/css/site.css">');
    expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/img/favicon.svg">');
    // who, what, where
    expect(html).toContain('<b>Research Helper</b>');
    expect(html).toContain('<b>Ada Admin</b>');
    expect(html).toContain('<b class="oa-host">client.example</b>');
    expect(html).toContain('<button class="btn" type="submit" name="decision" value="allow">Allow</button>');
    expect(html).toContain('<button class="btn quiet" type="submit" name="decision" value="deny" formnovalidate>Deny</button>');
    // no family names but the signed-in person's own, and not the site title
    for (const word of ['Test family', 'Alder', 'Kit', 'Wren', 'Gus']) expect(html.includes(word), word).toBe(false);

    const fields = hiddenFields(html);
    expect(Object.keys(fields)).toEqual(['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'resource', 'csrf', 'sure']);

    const allowed = await browserForm(user, '/oauth/authorize', { ...fields, decision: 'allow' });
    expect(allowed.status).toBe(303);
    expect(allowed.headers['cache-control']).toBe('no-store');
    const back = location(allowed);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('st-4be1');
    expect(back.searchParams.get('iss')).toBe(ORIGIN);
    const code = back.searchParams.get('code') as string;
    expect(code).toMatch(/^fhc_[A-Za-z0-9_-]{43}$/);

    // at rest: only the hash, for a minute, bound to everything it was issued for
    const stored = await t.kv.get(`OAUTHCODE#${sha256(code)}`, 'META');
    expect(stored).toMatchObject({ clientId, redirectUri: REDIRECT, challenge: s256(verifier), resource: RESOURCE, scope: 'mcp' });
    expect(stored!.ttl).toBe(Math.floor(t.now() / 1000) + 60);
    expect(JSON.stringify(stored)).not.toContain(code);

    const tok = await exchange(f, code);
    expect(tok.status).toBe(200);
    expect(tok.headers['cache-control']).toBe('no-store');
    expect(tok.headers['pragma']).toBe('no-cache');
    expect(tok.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'mcp' });
    expect(tok.body.access_token).toMatch(/^fha_/);
    expect(tok.body.refresh_token).toMatch(/^fhr_/);
    expect(await t.kv.get(`OAUTHCODE#${sha256(code)}`, 'META')).toBeNull();
    expect(await t.kv.get(`TOKEN#${sha256(tok.body.access_token)}`, 'META')).toMatchObject({ kind: 'access', clientId, scope: 'mcp' });

    const mcp = await new Client(t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { ...machine, headers: { authorization: `Bearer ${tok.body.access_token}` } });
    expect(mcp.status).toBe(200);
    expect(mcp.body).toEqual({ jsonrpc: '2.0', id: 1, result: {} });

    // the approved client now lasts 90 days
    expect((await t.kv.get(`OAUTHCLIENT#${clientId}`, 'META'))!.ttl).toBe(Math.floor(t.now() / 1000) + 90 * 24 * 3600);
  });

  it('accepts a token request without redirect_uri and resource (OAuth 2.1 clients omit redirect_uri)', async () => {
    const f = await setup();
    const code = await codeFor(f, { resource: undefined, state: undefined });
    const r = await postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'authorization_code', code, code_verifier: f.verifier, client_id: f.clientId });
    expect(r.status).toBe(200);
  });

  it('escapes the client name on the consent page', async () => {
    const t = makeApp();
    const user = await signInAdmin(t);
    const reg = await register(t, { client_name: '<img src=x onerror=alert(1)> "Claude" & co' });
    const page = await user.get(authorizeUrl(reg.body.client_id, s256(newVerifier())));
    const html = page.body as string;
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; &quot;Claude&quot; &amp; co');
    expect(html).not.toContain('<img');
  });

  it('Deny goes back to the client with access_denied and no code', async () => {
    const f = await setup();
    const r = await consent(f, 'deny');
    expect(r.status).toBe(303);
    const back = location(r);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('state')).toBe('st-4be1');
    expect(back.searchParams.get('iss')).toBe(ORIGIN);
    expect(back.searchParams.has('code')).toBe(false);
  });

  it('refuses a wrong verifier, and the code is spent', async () => {
    const f = await setup();
    const code = await codeFor(f);
    invalidGrant(await exchange(f, code, { code_verifier: newVerifier() }));
    invalidGrant(await exchange(f, code));
  });

  it('refuses a missing or malformed verifier', async () => {
    const f = await setup();
    const code = await codeFor(f);
    const r = await postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'authorization_code', code, client_id: f.clientId, redirect_uri: REDIRECT });
    invalidGrant(r);
    invalidGrant(await exchange(f, await codeFor(f), { code_verifier: 'short' }));
    // the challenge itself is not a verifier
    invalidGrant(await exchange(f, await codeFor(f), { code_verifier: s256(f.verifier) }));
  });

  it('refuses a reused code and ends the authorization it produced', async () => {
    const f = await setup();
    const code = await codeFor(f);
    const first = await exchange(f, code);
    expect(first.status).toBe(200);
    expect(await bearerWorks(f.t, first.body.access_token)).toBe(true);
    invalidGrant(await exchange(f, code));
    expect(await bearerWorks(f.t, first.body.access_token)).toBe(false);
    invalidGrant(await postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: f.clientId }));
    expect(f.t.log.some((l) => l.event === 'oauth_code_replay')).toBe(true);
  });

  it('refuses a wrong redirect URI', async () => {
    const f = await setup();
    const code = await codeFor(f);
    invalidGrant(await exchange(f, code, { redirect_uri: 'https://client.example/other' }));
    invalidGrant(await exchange(f, code));
  });

  it('refuses a code presented by another client', async () => {
    const f = await setup();
    const other = (await register(f.t)).body.client_id as string;
    const code = await codeFor(f);
    invalidGrant(await exchange(f, code, { client_id: other }));
    invalidGrant(await exchange(f, code));
    const unknown = await exchange(f, await codeFor(f), { client_id: 'mcp_AAAAAAAAAAAAAAAAAAAAAA' });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error).toBe('invalid_client');
  });

  it('refuses an expired code', async () => {
    const f = await setup();
    const code = await codeFor(f);
    f.t.advance(61_000);
    invalidGrant(await exchange(f, code));
    const fresh = await codeFor(f);
    f.t.advance(59_000);
    expect((await exchange(f, fresh)).status).toBe(200);
  });

  it('refuses a token request for another resource', async () => {
    const f = await setup();
    const r = await exchange(f, await codeFor(f), { resource: 'https://other.example/mcp' });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('invalid_target');
  });

  it('refuses codes that are not codes, without touching the store', async () => {
    const f = await setup();
    for (const code of ['nope', 'fhc_short', `fha_${'A'.repeat(43)}`]) invalidGrant(await exchange(f, code));
    const none = await postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'authorization_code', client_id: f.clientId, code_verifier: f.verifier });
    expect(none.status).toBe(400);
    expect(none.body.error).toBe('invalid_request');
  });
});

describe('the authorization endpoint validates before anything else', () => {
  it('shows an error page, and redirects nowhere, for an unknown client or a redirect URI that does not match', async () => {
    const { t, user, clientId, verifier } = await setup();
    const challenge = s256(verifier);
    const cases = [
      authorizeUrl('mcp_AAAAAAAAAAAAAAAAAAAAAA', challenge),
      authorizeUrl('', challenge),
      authorizeUrl('../../etc/passwd', challenge),
      authorizeUrl(clientId, challenge, { redirect_uri: 'https://evil.example/callback' }),
      authorizeUrl(clientId, challenge, { redirect_uri: 'https://client.example/callback/extra' }),
      authorizeUrl(clientId, challenge, { redirect_uri: 'https://client.example/callback?next=https://evil.example' }),
      authorizeUrl(clientId, challenge, { redirect_uri: undefined }),
      authorizeUrl(clientId, challenge, { redirect_uri: 'javascript:alert(1)' }),
    ];
    for (const who of [user, new Client(t.app)]) {
      for (const url of cases) {
        const r = await who.get(url);
        expect(r.status, url.slice(0, 80)).toBe(400);
        expect(r.headers['location']).toBeUndefined();
        expect(r.headers['content-type']).toBe('text/html; charset=utf-8');
        expect(r.setCookies).toHaveLength(0);
        expect(r.body as string).not.toContain('evil.example');
      }
    }
  });

  /** What can be wrong with a request whose client and redirect URI are right, and the error that says so. */
  const wrong: [Record<string, string | undefined>, string][] = [
    [{ code_challenge: undefined }, 'invalid_request'],
    [{ code_challenge_method: undefined }, 'invalid_request'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge: 'too-short' }, 'invalid_request'],
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ response_type: undefined }, 'invalid_request'],
    [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
    [{ resource: `${ORIGIN}/mcp/` }, 'invalid_target'],
    [{ resource: ORIGIN }, 'invalid_target'],
    [{ scope: 'bad"scope' }, 'invalid_scope'],
  ];
  const reported = (r: Reply, redirect: string, error: string) => {
    expect(r.status, error).toBe(302);
    const back = location(r);
    expect(back.origin + back.pathname).toBe(redirect);
    expect(back.searchParams.get('error')).toBe(error);
    expect(back.searchParams.get('state')).toBe('st-4be1');
    expect(back.searchParams.get('iss')).toBe(ORIGIN);
    expect(back.searchParams.has('code')).toBe(false);
  };
  const LONG = 'x'.repeat(4200);

  it('shows other problems on its own page while nobody has approved the app: a stranger\'s link leads nowhere else', async () => {
    const { t, user, verifier } = await setup();
    const evil = 'https://evil.example/login';
    const clientId = (await register(t, { redirect_uris: [evil] })).body.client_id as string;
    for (const who of [user, new Client(t.app)]) {
      for (const [extra] of [...wrong, [{ state: LONG }] as const]) {
        const r = await who.get(authorizeUrl(clientId, s256(verifier), { redirect_uri: evil, ...extra }));
        expect(r.status, JSON.stringify(extra).slice(0, 80)).toBe(400);
        expect(r.headers['location']).toBeUndefined();
        expect(r.headers['content-type']).toBe('text/html; charset=utf-8');
        expect(r.body as string).toContain('This app cannot be connected');
        expect(r.body as string).not.toContain('evil.example');
      }
    }
    // a request too long to remember while its person signs in: the same
    const long = await new Client(t.app).get(authorizeUrl(clientId, s256(verifier), { redirect_uri: evil, state: '%'.repeat(4096) }));
    expect([long.status, long.headers['location']]).toEqual([400, undefined]);
    // allowed by one person, it is still a stranger to another
    expect((await consent({ t, user, clientId, verifier }, 'allow', { redirect_uri: evil })).status).toBe(303);
    expect((await new Client(t.app).get(authorizeUrl(clientId, s256(verifier), { redirect_uri: evil, response_type: 'token' }))).status).toBe(400);
  });

  it('reports them to an app this person has connected, and to one on this device, with state and iss', async () => {
    const f = await setup();
    const { t, user, clientId, verifier } = f;
    const challenge = s256(verifier);
    await tokensFor(f);
    for (const [extra, error] of wrong) reported(await user.get(authorizeUrl(clientId, challenge, extra)), REDIRECT, error);
    const local = 'http://127.0.0.1:4321/callback';
    const native = (await register(t, { redirect_uris: [local] })).body.client_id as string;
    for (const who of [user, new Client(t.app)]) for (const [extra, error] of wrong) reported(await who.get(authorizeUrl(native, challenge, { redirect_uri: local, ...extra })), local, error);
    // a state that is itself the problem is not echoed
    const long = await user.get(authorizeUrl(clientId, challenge, { state: LONG }));
    expect(location(long).searchParams.get('error')).toBe('invalid_request');
    expect(location(long).searchParams.has('state')).toBe(false);
  });

  it('accepts the resource in any case of scheme and host, an unknown scope, and any port on a loopback redirect', async () => {
    const t = makeApp();
    const user = await signInAdmin(t);
    const reg = await register(t, { redirect_uris: ['http://127.0.0.1/callback'] });
    const f: Flow = { t, user, clientId: reg.body.client_id, verifier: newVerifier() };
    const page = await user.get(authorizeUrl(f.clientId, s256(f.verifier), { redirect_uri: 'http://127.0.0.1:49152/callback', resource: 'HTTPS://FAMILY.TEST/mcp', scope: 'mcp offline_access' }));
    expect(page.status).toBe(200);
    expect(page.body as string).toContain('an app on this device: <b>127.0.0.1:49152</b>');
    const allowed = await browserForm(user, '/oauth/authorize', { ...hiddenFields(page.body as string), decision: 'allow' });
    // not a redirect: the site's CSP (upgrade-insecure-requests) would turn a redirect after a form post into https
    expect(allowed.status).toBe(200);
    expect(allowed.body as string).not.toMatch(/<script|<style|\sstyle\s*=|\son[a-z]+\s*=/i);
    const back = location(allowed);
    expect(back.origin).toBe('http://127.0.0.1:49152');
    expect(back.pathname).toBe('/callback');
    expect(back.searchParams.get('iss')).toBe(ORIGIN);
    const tok = await exchange(f, back.searchParams.get('code') as string, { redirect_uri: 'http://127.0.0.1:49152/callback' });
    expect(tok.status).toBe(200);
    expect(tok.body.scope).toBe('mcp');
    // Deny travels the same way
    const denyPage = await user.get(authorizeUrl(f.clientId, s256(f.verifier), { redirect_uri: 'http://127.0.0.1:49152/callback', state: 'a b&c"<d>' }));
    const denied = await browserForm(user, '/oauth/authorize', { ...hiddenFields(denyPage.body as string), decision: 'deny' });
    expect(denied.status).toBe(200);
    expect(location(denied).searchParams.get('error')).toBe('access_denied');
    expect(location(denied).searchParams.get('state')).toBe('a b&c"<d>');
    expect(denied.body as string).not.toContain('"<d>');
    // a problem reported from the first request (not a form post) is an ordinary redirect
    const direct = await user.get(authorizeUrl(f.clientId, s256(f.verifier), { redirect_uri: 'http://127.0.0.1:49152/callback', code_challenge_method: 'plain' }));
    expect(direct.status).toBe(302);
    expect(direct.headers['location'].startsWith('http://127.0.0.1:49152/callback?error=invalid_request')).toBe(true);
    // the port given at the token endpoint must be the one used
    const again = await user.get(authorizeUrl(f.clientId, s256(f.verifier), { redirect_uri: 'http://127.0.0.1:49152/callback' }));
    const code = location(await browserForm(user, '/oauth/authorize', { ...hiddenFields(again.body as string), decision: 'allow' })).searchParams.get('code') as string;
    invalidGrant(await exchange(f, code, { redirect_uri: 'http://127.0.0.1:50000/callback' }));
  });
});

describe('the consent form cannot be submitted for someone', () => {
  async function page(f: Flow): Promise<Record<string, string>> {
    const r = await f.user.get(authorizeUrl(f.clientId, s256(f.verifier)));
    return hiddenFields(r.body as string);
  }
  const refused = (r: Reply, status = 403) => {
    expect(r.status).toBe(status);
    expect(r.headers['location']).toBeUndefined();
    expect(r.headers['content-type']).toBe('text/html; charset=utf-8');
  };

  it('needs the one-time token of the page, once', async () => {
    const f = await setup();
    const fields = await page(f);
    const { csrf, ...withoutToken } = fields;
    refused(await browserForm(f.user, '/oauth/authorize', { ...withoutToken, decision: 'allow' }));
    refused(await browserForm(f.user, '/oauth/authorize', { ...withoutToken, csrf: randomBytes(32).toString('base64url'), decision: 'allow' }));
    // only the hash is stored
    expect(await f.t.kv.get(`OAUTHCSRF#${sha256(csrf)}`, 'META')).toMatchObject({ ttl: Math.floor(f.t.now() / 1000) + 600 });
    expect((await browserForm(f.user, '/oauth/authorize', { ...fields, decision: 'allow' })).status).toBe(303);
    refused(await browserForm(f.user, '/oauth/authorize', { ...fields, decision: 'allow' }));
    expect(await f.t.kv.queryIndex('OAUTHCLIENT')).toHaveLength(1);
  });

  it('is bound to the exact request that was shown', async () => {
    const f = await setup();
    const other = (await register(f.t, { redirect_uris: ['https://other.example/cb'] })).body.client_id as string;
    const changes: Record<string, string>[] = [{ state: 'another' }, { code_challenge: s256(newVerifier()) }, { client_id: other, redirect_uri: 'https://other.example/cb' }, { resource: '' }];
    for (const change of changes) {
      const fields = await page(f);
      refused(await browserForm(f.user, '/oauth/authorize', { ...fields, ...change, decision: 'allow' }));
      // and the token is spent by the attempt
      refused(await browserForm(f.user, '/oauth/authorize', { ...fields, decision: 'allow' }));
    }
    // a redirect URI the client never registered does not even get that far
    const fields = await page(f);
    refused(await browserForm(f.user, '/oauth/authorize', { ...fields, redirect_uri: 'https://evil.example/cb', decision: 'allow' }), 400);
  });

  it('is bound to the person it was shown to', async () => {
    const f = await setup();
    const code = (await f.user.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 })).body.invite.code as string;
    const mallory = await signUpRelative(f.t, code, 'mallory@family.test', 'Mal', 'Lory');
    const fields = await page({ ...f, user: mallory });
    refused(await browserForm(f.user, '/oauth/authorize', { ...fields, decision: 'allow' }));
  });

  it('must come from this site, with a session', async () => {
    const f = await setup();
    refused(await browserForm(f.user, '/oauth/authorize', { ...(await page(f)), decision: 'allow' }, { origin: 'https://evil.example' }));
    refused(await browserForm(f.user, '/oauth/authorize', { ...(await page(f)), decision: 'allow' }, { origin: 'null' }));
    refused(await browserForm(f.user, '/oauth/authorize', { ...(await page(f)), decision: 'allow' }, { headers: { 'sec-fetch-site': 'cross-site' } }));
    const fields = await page(f);
    const anon = new Client(f.t.app);
    refused(await browserForm(anon, '/oauth/authorize', { ...fields, decision: 'allow' }), 401);
    // a bearer token is not a session
    const pat = (await f.user.post('/api/me/tokens', { label: 'x' })).body.token as string;
    refused(await browserForm(anon, '/oauth/authorize', { ...fields, decision: 'allow' }, { headers: { authorization: `Bearer ${pat}` } }), 401);
    // JSON instead of a form, and a decision that is neither
    refused(await f.user.send('POST', '/oauth/authorize', { ...fields, decision: 'allow' }, { csrf: false }), 400);
    refused(await browserForm(f.user, '/oauth/authorize', { ...(await page(f)), decision: 'maybe' }), 400);
    expect(f.t.log.filter((l) => l.event === 'oauth_consent')).toHaveLength(0);
  });

  it('works without an Origin header (older browsers), on the token alone', async () => {
    const f = await setup();
    const r = await browserForm(f.user, '/oauth/authorize', { ...(await page(f)), decision: 'allow' }, { origin: null });
    expect(r.status).toBe(303);
  });
});

describe('refresh tokens', () => {
  const refresh = (f: Flow, token: string, over: Record<string, string> = {}) =>
    postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'refresh_token', refresh_token: token, client_id: f.clientId, ...over });

  it('rotates: a new pair every time, the old one stops working', async () => {
    const f = await setup();
    const first = await tokensFor(f);
    const second = await refresh(f, first.refresh_token, { resource: RESOURCE });
    expect(second.status).toBe(200);
    expect(second.headers['cache-control']).toBe('no-store');
    expect(second.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'mcp' });
    expect(second.body.access_token).not.toBe(first.access_token);
    expect(second.body.refresh_token).not.toBe(first.refresh_token);
    expect(await bearerWorks(f.t, first.access_token)).toBe(false);
    expect(await bearerWorks(f.t, second.body.access_token)).toBe(true);
    const third = await refresh(f, second.body.refresh_token);
    expect(third.status).toBe(200);
  });

  it('detects reuse and revokes the whole family', async () => {
    const f = await setup();
    const first = await tokensFor(f);
    const second = (await refresh(f, first.refresh_token)).body;
    invalidGrant(await refresh(f, first.refresh_token));
    expect(await bearerWorks(f.t, second.access_token)).toBe(false);
    invalidGrant(await refresh(f, second.refresh_token));
  });

  it('refuses another client, an access token, nonsense and another resource', async () => {
    const f = await setup();
    const other = (await register(f.t)).body.client_id as string;
    const a = await tokensFor(f);
    invalidGrant(await refresh(f, a.refresh_token, { client_id: other }));
    const b = await tokensFor(f);
    invalidGrant(await refresh(f, b.access_token));
    invalidGrant(await refresh(f, 'nonsense'));
    const wrong = await refresh(f, b.refresh_token, { resource: 'https://other.example/' });
    expect(wrong.body.error).toBe('invalid_target');
    expect((await refresh(f, b.refresh_token)).status).toBe(200);
    const unknown = await refresh(f, b.refresh_token, { client_id: 'mcp_AAAAAAAAAAAAAAAAAAAAAA' });
    expect(unknown.status).toBe(401);
  });

  it('access tokens last an hour, refresh tokens sixty days', async () => {
    const f = await setup();
    const a = await tokensFor(f);
    f.t.advance(3600_000 + 1000);
    expect(await bearerWorks(f.t, a.access_token)).toBe(false);
    const again = await refresh(f, a.refresh_token);
    expect(again.status).toBe(200);
    f.t.advance(60 * 24 * 3600_000 + 1000);
    invalidGrant(await refresh(f, again.body.refresh_token));
  });
});

describe('the token endpoint', () => {
  it('takes form-encoded bodies only, each parameter once, and never a client secret', async () => {
    const f = await setup();
    const anon = new Client(f.t.app);
    const json = await anon.send('POST', '/oauth/token', { grant_type: 'authorization_code', code: 'x', client_id: f.clientId }, machine);
    expect(json.status).toBe(400);
    expect(json.body.error).toBe('invalid_request');
    const twice = await anon.send('POST', '/oauth/token', `grant_type=refresh_token&client_id=${f.clientId}&client_id=${f.clientId}&refresh_token=x`, { ...machine, headers: FORM });
    expect(twice.body.error).toBe('invalid_request');
    expect((await postForm(anon, '/oauth/token', { client_id: f.clientId })).body.error).toBe('invalid_request');
    expect((await postForm(anon, '/oauth/token', { grant_type: 'password', client_id: f.clientId, username: 'a', password: 'b' })).body.error).toBe('unsupported_grant_type');
    expect((await postForm(anon, '/oauth/token', { grant_type: 'client_credentials', client_id: f.clientId })).body.error).toBe('unsupported_grant_type');
    const secret = await postForm(anon, '/oauth/token', { grant_type: 'refresh_token', refresh_token: 'x', client_id: f.clientId, client_secret: 's3cret' });
    expect(secret.status).toBe(401);
    expect(secret.body.error).toBe('invalid_client');
    const basic = await postForm(anon, '/oauth/token', { grant_type: 'refresh_token', refresh_token: 'x', client_id: f.clientId }, { authorization: 'Basic abc' });
    expect(basic.status).toBe(401);
    expect(basic.headers['www-authenticate']).toContain('Basic');
    expect((await postForm(anon, '/oauth/token', { grant_type: 'refresh_token', refresh_token: 'x' })).body.error).toBe('invalid_request');
    expect((await anon.get('/oauth/token')).status).toBe(405);
    const big = await postForm(anon, '/oauth/token', { grant_type: 'refresh_token', client_id: f.clientId, refresh_token: 'x'.repeat(9000) });
    expect(big.status).toBe(413);
  });

  it('does not care about the session cookie', async () => {
    const f = await setup();
    // a signed-in browser gets nothing extra here: still needs a real code
    const r = await f.user.send('POST', '/oauth/token', new URLSearchParams({ grant_type: 'authorization_code', code: `fhc_${'A'.repeat(43)}`, code_verifier: f.verifier, client_id: f.clientId }).toString(), { csrf: false, headers: FORM });
    invalidGrant(r);
  });
});

describe('revocation', () => {
  it('revokes a refresh token and the access token that goes with it', async () => {
    const f = await setup();
    const a = await tokensFor(f);
    const b = await tokensFor(f);
    const r = await postForm(new Client(f.t.app), '/oauth/revoke', { token: a.refresh_token, token_type_hint: 'refresh_token', client_id: f.clientId });
    expect(r.status).toBe(200);
    expect(r.raw.body).toBeUndefined();
    expect(await bearerWorks(f.t, a.access_token)).toBe(false);
    invalidGrant(await postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'refresh_token', refresh_token: a.refresh_token, client_id: f.clientId }));
    // other authorizations are untouched
    expect(await bearerWorks(f.t, b.access_token)).toBe(true);
  });

  it('revokes by access token, answers 200 for unknown tokens, and leaves other clients and personal tokens alone', async () => {
    const f = await setup();
    const other = (await register(f.t)).body.client_id as string;
    const a = await tokensFor(f);
    const anon = new Client(f.t.app);
    // another client naming itself cannot revoke it
    expect((await postForm(anon, '/oauth/revoke', { token: a.access_token, client_id: other })).status).toBe(200);
    expect(await bearerWorks(f.t, a.access_token)).toBe(true);
    expect((await postForm(anon, '/oauth/revoke', { token: 'unknown-token' })).status).toBe(200);
    const pat = (await f.user.post('/api/me/tokens', { label: 'mine' })).body.token as string;
    expect((await postForm(anon, '/oauth/revoke', { token: pat })).status).toBe(200);
    expect(await bearerWorks(f.t, pat)).toBe(true);
    expect((await postForm(anon, '/oauth/revoke', { token: a.access_token })).status).toBe(200);
    expect(await bearerWorks(f.t, a.access_token)).toBe(false);
    const missing = await postForm(anon, '/oauth/revoke', {});
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe('invalid_request');
  });
});

describe('client ID metadata documents', () => {
  const CLIENT_URL = 'https://app.example.com/oauth/client.json';
  const doc = (over: Record<string, unknown> = {}): FetchedDocument => ({
    status: 200,
    contentType: 'application/json',
    cacheControl: 'max-age=7200',
    body: JSON.stringify({ client_id: CLIENT_URL, client_name: 'Desk Assistant', redirect_uris: [REDIRECT, 'http://127.0.0.1/callback'], token_endpoint_auth_method: 'none', ...over }),
  });

  function withFetcher(t: TestApp, answer: () => FetchedDocument | Promise<FetchedDocument>): { calls: string[] } {
    const calls: string[] = [];
    t.app.deps.fetchClientMetadata = async (url) => {
      calls.push(url);
      return answer();
    };
    return { calls };
  }

  it('accepts only clean https URLs with a path as client ids', () => {
    expect(parseMetadataClientId(CLIENT_URL)).not.toBeNull();
    for (const bad of [
      'http://app.example.com/client.json',
      'https://app.example.com',
      'https://app.example.com/',
      'https://app.example.com/a/../client.json',
      'https://app.example.com/./client.json',
      'https://app.example.com/client.json?x=1',
      'https://app.example.com/client.json#x',
      'https://user:pw@app.example.com/client.json',
      'https://app.example.com:8443/client.json',
      'https://APP.example.com/client.json',
      'https://127.0.0.1/client.json',
      'https://[::1]/client.json',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost/client.json',
      'https://intranet/client.json',
      'https://printer.local/client.json',
      'https://db.internal/client.json',
      `https://app.example.com/${'x'.repeat(400)}`,
    ]) {
      expect(parseMetadataClientId(bad), bad).toBeNull();
    }
  });

  it('only connects to public addresses', () => {
    for (const a of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111']) expect(isPublicAddress(a), a).toBe(true);
    for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fc00::1', 'fd12::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1', '64:ff9b::a00:1', 'not-an-ip']) {
      expect(isPublicAddress(a), a).toBe(false);
    }
    expect(isPublicAddress('::ffff:8.8.8.8')).toBe(true);
  });

  it('accepts an app that prefers another sign-in method when it can also work as a public client', () => {
    // ChatGPT's own document, as published at this address on 2026-12-25: it prefers private_key_jwt and lists
    // none beside it, and uses whichever this server advertises (none). Rejecting it locked ChatGPT out.
    const CHATGPT = 'https://chatgpt.com/oauth/client.json';
    const published: FetchedDocument = {
      status: 200,
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'public, max-age=300',
      body: '{"client_id":"https://chatgpt.com/oauth/client.json","client_uri":"https://chatgpt.com/","client_ip_ranges_uri":"https://openai.com/chatgpt-connectors-oauth.json","redirect_uris":["https://chatgpt.com/connector_platform_oauth_redirect"],"client_name":"ChatGPT","logo_uri":"https://persistent.oaistatic.com/sonic/misc/openai-logo.png","token_endpoint_auth_method":"private_key_jwt","token_endpoint_auth_methods_supported":["none","private_key_jwt"],"grant_types":["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:jwt-bearer"],"response_types":["code"],"token_endpoint_auth_signing_alg":"RS256","jwks_uri":"https://chatgpt.com/oauth/jwks.json"}',
    };
    expect(checkMetadataDocument(CHATGPT, published)).toMatchObject({ clientId: CHATGPT, name: 'ChatGPT', host: 'chatgpt.com', redirectUris: ['https://chatgpt.com/connector_platform_oauth_redirect'] });
    // the list decides when there is one: none must be in it
    expect(checkMetadataDocument(CLIENT_URL, doc({ token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'] }))).toMatchObject({ clientId: CLIENT_URL });
    expect(checkMetadataDocument(CLIENT_URL, doc({ token_endpoint_auth_method: 'none', token_endpoint_auth_methods_supported: ['private_key_jwt'] }))).toBe('auth_method');
    expect(checkMetadataDocument(CLIENT_URL, doc({ token_endpoint_auth_methods_supported: 'none' }))).toBe('auth_method');
    // without a list, only a client that says none (or nothing) is public
    expect(checkMetadataDocument(CLIENT_URL, doc({ token_endpoint_auth_method: 'private_key_jwt' }))).toBe('auth_method');
    // and the rule that failed is named, for the log
    expect(checkMetadataDocument(CLIENT_URL, doc({ redirect_uris: [] }))).toBe('redirect_uris');
    expect(checkMetadataDocument(CLIENT_URL, { ...doc(), contentType: 'text/html' })).toBe('content_type');
  });

  it('validates documents and bounds their cache time', () => {
    expect(validateMetadataDocument(CLIENT_URL, doc())).toMatchObject({ clientId: CLIENT_URL, name: 'Desk Assistant', host: 'app.example.com' });
    expect(validateMetadataDocument(CLIENT_URL, { ...doc(), contentType: 'application/vnd.oauth.client+json; charset=utf-8' })).not.toBeNull();
    const bad: FetchedDocument[] = [
      doc({ client_id: 'https://app.example.com/oauth/other.json' }),
      doc({ client_id: `${CLIENT_URL}/` }),
      doc({ client_name: undefined }),
      doc({ redirect_uris: [] }),
      doc({ redirect_uris: ['http://evil.example/cb'] }),
      doc({ redirect_uris: undefined }),
      doc({ token_endpoint_auth_method: 'client_secret_basic' }),
      doc({ token_endpoint_auth_method: 'private_key_jwt' }),
      doc({ client_secret: 'x' }),
      doc({ grant_types: ['implicit'] }),
      { ...doc(), status: 404 },
      { ...doc(), status: 302 },
      { ...doc(), contentType: 'text/html' },
      { ...doc(), body: '<html>' },
      { ...doc(), body: '[]' },
      { ...doc(), body: JSON.stringify({ client_id: CLIENT_URL, client_name: 'x', redirect_uris: [REDIRECT], pad: 'p'.repeat(11_000) }) },
    ];
    for (const d of bad) expect(validateMetadataDocument(CLIENT_URL, d), d.body.slice(0, 70)).toBeNull();
    expect(cacheSeconds(undefined)).toBe(3600);
    expect(cacheSeconds('public, max-age=7200')).toBe(7200);
    expect(cacheSeconds('max-age=5')).toBe(300);
    expect(cacheSeconds('max-age=999999999')).toBe(86400);
    expect(cacheSeconds('no-store')).toBe(300);
  });

  it('fetches the document only for a signed-in person, caches it, and completes the flow', async () => {
    const t = makeApp();
    const user = await signInAdmin(t);
    const { calls } = withFetcher(t, () => doc());
    const f: Flow = { t, user, clientId: CLIENT_URL, verifier: newVerifier() };

    // not signed in: nothing is fetched, the request is remembered, the browser goes to sign in
    const anon = new Client(t.app);
    const first = await anon.get(authorizeUrl(CLIENT_URL, s256(f.verifier)));
    expect(first.status).toBe(302);
    expect(first.headers['location']).toBe('/login');
    expect(calls).toHaveLength(0);
    // …and an unverified redirect URI is never redirected to, even with an error to report
    const broken = await anon.get(authorizeUrl(CLIENT_URL, s256(f.verifier), { code_challenge_method: 'plain', redirect_uri: 'https://evil.example/cb' }));
    expect(broken.status).toBe(400);
    expect(broken.headers['location']).toBeUndefined();
    expect(calls).toHaveLength(0);

    const page = await user.get(authorizeUrl(CLIENT_URL, s256(f.verifier)));
    expect(page.status).toBe(200);
    expect(calls).toEqual([CLIENT_URL]);
    expect(page.body as string).toContain('<b>Desk Assistant</b>');
    expect(page.body as string).toContain('identified by the address <b>app.example.com</b>');
    const cached = await t.kv.get(`OAUTHCIMD#${sha256(CLIENT_URL)}`, 'META');
    expect(cached).toMatchObject({ clientId: CLIENT_URL, name: 'Desk Assistant', ttl: Math.floor(t.now() / 1000) + 7200 });

    const allowed = await browserForm(user, '/oauth/authorize', { ...hiddenFields(page.body as string), decision: 'allow' });
    const code = location(allowed).searchParams.get('code') as string;
    expect(calls).toHaveLength(1); // served from the cache
    const tok = await exchange(f, code);
    expect(tok.status).toBe(200);
    expect(calls).toHaveLength(1); // the token endpoint never fetches
    const refreshed = await postForm(new Client(t.app), '/oauth/token', { grant_type: 'refresh_token', refresh_token: tok.body.refresh_token, client_id: CLIENT_URL });
    expect(refreshed.status).toBe(200);
    expect(calls).toHaveLength(1);

    // an error goes back to the app for the person who connected it, and to nobody else
    const later = authorizeUrl(CLIENT_URL, s256(f.verifier), { code_challenge_method: 'plain' });
    expect(location(await user.get(later)).searchParams.get('error')).toBe('invalid_request');
    expect((await anon.get(later)).status).toBe(400);
    // after the cache time the document is read again
    t.advance(7201_000);
    const again = await signInAgain(t);
    expect((await again.get(authorizeUrl(CLIENT_URL, s256(f.verifier)))).status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  async function signInAgain(t: TestApp): Promise<Client> {
    const c = new Client(t.app);
    const r = await signIn(t, c, 'admin@family.test');
    expect(r.status).toBe(200);
    expect(r.body.user).toBeDefined();
    return c;
  }

  it('refuses a document that is not acceptable or cannot be fetched, and never caches the failure', async () => {
    const t = makeApp();
    const user = await signInAdmin(t);
    const challenge = s256(newVerifier());
    let answer: () => FetchedDocument = () => doc({ client_id: 'https://app.example.com/other.json' });
    const { calls } = withFetcher(t, () => answer());
    for (const next of [
      () => doc({ client_id: 'https://app.example.com/other.json' }),
      () => doc({ client_secret: 'x' }),
      () => ({ ...doc(), status: 500 }),
      () => {
        throw new Error('connect_failed');
      },
    ]) {
      answer = next;
      const r = await user.get(authorizeUrl(CLIENT_URL, challenge));
      expect(r.status).toBe(400);
      expect(r.headers['location']).toBeUndefined();
    }
    expect(calls).toHaveLength(4);
    expect(await t.kv.get(`OAUTHCIMD#${sha256(CLIENT_URL)}`, 'META')).toBeNull();
    // a redirect URI the document does not list
    answer = () => doc();
    const r = await user.get(authorizeUrl(CLIENT_URL, challenge, { redirect_uri: 'https://evil.example/cb' }));
    expect(r.status).toBe(400);
    expect(r.headers['location']).toBeUndefined();
    // URLs that may not be fetched at all are not fetched
    const before = calls.length;
    for (const id of ['https://127.0.0.1/client.json', 'https://localhost/client.json', 'https://app.example.com/client.json?x=1', 'http://app.example.com/client.json']) {
      expect((await user.get(authorizeUrl(id, challenge))).status, id).toBe(400);
    }
    expect(calls).toHaveLength(before);
    // the log names no URL
    expect(JSON.stringify(t.log)).not.toContain('app.example.com');
  });
});

describe('connected apps', () => {
  it('lists the apps a person allowed and removes one, for that person only', async () => {
    const f = await setup();
    const a = await tokensFor(f);
    const invite = (await f.user.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 })).body.invite.code as string;
    const other = await signUpRelative(f.t, invite, 'other@family.test', 'Olive', 'Other');
    const theirs = await tokensFor({ ...f, user: other });

    const page = await f.user.get('/oauth/connections');
    expect(page.status).toBe(200);
    expect(page.headers['x-frame-options']).toBe('DENY');
    expect(page.headers['cache-control']).toBe('no-store');
    const html = page.body as string;
    expect(html).not.toMatch(/<script|<style|\sstyle\s*=|\son[a-z]+\s*=/i);
    expect(html).toContain('<b>Research Helper</b>');
    expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/img/favicon.svg">');
    const forms = [...html.matchAll(/name="grant" value="([^"]+)"/g)].map((m) => m[1]);
    expect(forms).toHaveLength(1);
    const csrf = hiddenFields(html).csrf;

    // someone else cannot remove it, even with their own valid page
    const otherPage = hiddenFields((await other.get('/oauth/connections')).body as string);
    const stolen = await browserForm(other, '/oauth/connections', { csrf: otherPage.csrf, grant: forms[0] });
    expect(stolen.status).toBe(303);
    expect(await bearerWorks(f.t, a.access_token)).toBe(true);
    // nor without the token, from elsewhere, or signed out
    expect((await browserForm(f.user, '/oauth/connections', { grant: forms[0] })).status).toBe(403);
    expect((await browserForm(f.user, '/oauth/connections', { csrf: otherPage.csrf, grant: forms[0] })).status).toBe(403);
    expect((await browserForm(f.user, '/oauth/connections', { csrf, grant: forms[0] }, { origin: 'https://evil.example' })).status).toBe(403);
    expect(await bearerWorks(f.t, a.access_token)).toBe(true);

    const fresh = hiddenFields((await f.user.get('/oauth/connections')).body as string).csrf;
    const removed = await browserForm(f.user, '/oauth/connections', { csrf: fresh, grant: forms[0] });
    expect(removed.status).toBe(303);
    expect(removed.headers['location']).toBe('/oauth/connections?removed=1');
    expect(await bearerWorks(f.t, a.access_token)).toBe(false);
    invalidGrant(await postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'refresh_token', refresh_token: a.refresh_token, client_id: f.clientId }));
    expect(await bearerWorks(f.t, theirs.access_token)).toBe(true);
    const after = await f.user.get('/oauth/connections?removed=1');
    expect(after.body as string).toContain('Access removed');
    expect(after.body as string).toContain('No apps are connected');
  });

  it('serves the same list as JSON at /api/me/connections and disconnects one with DELETE, for that account only', async () => {
    const f = await setup();
    const connectedAt = new Date(f.t.now()).toISOString();
    const a = await tokensFor(f);
    const invite = (await f.user.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 })).body.invite.code as string;
    const other = await signUpRelative(f.t, invite, 'other@family.test', 'Olive', 'Other');
    const theirs = await tokensFor({ ...f, user: other });

    // a refresh later: the connection keeps the day it was made
    f.t.advance(20 * 60_000);
    const refreshed = await postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'refresh_token', refresh_token: a.refresh_token, client_id: f.clientId });
    expect(refreshed.status).toBe(200);
    expect(await bearerWorks(f.t, refreshed.body.access_token)).toBe(true);

    const listed = await f.user.get('/api/me/connections');
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual([{ id: expect.any(String), name: 'Research Helper', host: null, connectedAt, lastUsedAt: expect.any(String), admin: false, changes: false, to: { host: 'client.example', kind: 'other', assistant: null, recorded: true } }]);
    // nothing secret: no token, no client id or secret
    const text = JSON.stringify(listed.body);
    for (const secret of [a.access_token, a.refresh_token, refreshed.body.access_token, refreshed.body.refresh_token, f.clientId]) expect(text).not.toContain(secret);
    // the page lists the very same connection
    const page = (await f.user.get('/oauth/connections')).body as string;
    expect([...page.matchAll(/name="grant" value="([^"]+)"/g)].map((m) => m[1])).toEqual([listed.body[0].id]);
    const id = listed.body[0].id as string;
    const mine = (await other.get('/api/me/connections')).body as { id: string }[];
    expect(mine).toHaveLength(1);
    expect(mine[0].id).not.toBe(id);

    // someone else's id is 404 and changes nothing; a write from elsewhere is refused; signed out is 401
    expect((await other.del(`/api/me/connections/${id}`)).status).toBe(404);
    expect((await f.user.send('DELETE', `/api/me/connections/${id}`, undefined, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await f.user.send('DELETE', `/api/me/connections/${id}`, undefined, { csrf: false })).status).toBe(403);
    expect((await new Client(f.t.app).get('/api/me/connections')).status).toBe(401);
    expect((await f.user.del('/api/me/connections/nope')).status).toBe(404);
    expect(await bearerWorks(f.t, refreshed.body.access_token)).toBe(true);

    expect((await f.user.del(`/api/me/connections/${id}`)).body).toEqual({ ok: true });
    expect(await bearerWorks(f.t, refreshed.body.access_token)).toBe(false);
    invalidGrant(await postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'refresh_token', refresh_token: refreshed.body.refresh_token, client_id: f.clientId }));
    expect((await f.user.get('/api/me/connections')).body).toEqual([]);
    expect((await f.user.del(`/api/me/connections/${id}`)).status).toBe(404);
    expect(await bearerWorks(f.t, theirs.access_token)).toBe(true);
  });

  it('asks a signed-out person to sign in and remembers to come back', async () => {
    const t = makeApp();
    const anon = new Client(t.app);
    const r = await anon.get('/oauth/connections');
    expect(r.status).toBe(302);
    expect(r.headers['location']).toBe('/login');
    expect((await anon.get('/api/auth/next')).body).toEqual({ next: '/oauth/connections' });
    expect((await browserForm(anon, '/oauth/connections', { csrf: 'x', grant: 'y' })).status).toBe(401);
  });
});

describe('connections that name themselves, remember their use and tidy their leftovers', () => {
  const APP_URL = 'https://desk.example.com/oauth/client.json';
  const appDoc = (): FetchedDocument => ({
    status: 200,
    contentType: 'application/json',
    cacheControl: 'max-age=300',
    body: JSON.stringify({ client_id: APP_URL, client_name: 'Desk Assistant', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' }),
  });
  const HOUR = 3600_000;
  type Listed = { id: string; name: string | null; host: string | null; connectedAt: string; lastUsedAt: string | null };
  /** The list as the account page gets it; signs in again first when the test clock has outrun the session. */
  const list = async (f: Flow): Promise<Listed[]> => {
    let r = await f.user.get('/api/me/connections');
    if (r.status === 401) {
      f.user = new Client(f.t.app);
      expect((await signIn(f.t, f.user, 'admin@family.test')).status).toBe(200);
      r = await f.user.get('/api/me/connections');
    }
    expect(r.status).toBe(200);
    return r.body as Listed[];
  };

  it('still names an app known by its address after the copy of its document has lapsed, without asking again', async () => {
    const t = makeApp();
    const user = await signInAdmin(t);
    let calls = 0;
    t.app.deps.fetchClientMetadata = async () => {
      calls += 1;
      return appDoc();
    };
    const f: Flow = { t, user, clientId: APP_URL, verifier: newVerifier() };
    await tokensFor(f);
    expect(calls).toBe(1);
    // days later the cached document is long gone, and the app's site does not answer
    t.advance(3 * 24 * HOUR);
    t.app.deps.fetchClientMetadata = async () => {
      calls += 1;
      throw new Error('timeout');
    };
    expect(await list(f)).toEqual([{ id: expect.any(String), name: 'Desk Assistant', host: 'desk.example.com', connectedAt: expect.any(String), lastUsedAt: null, admin: false, changes: false, to: { host: 'client.example', kind: 'other', assistant: null, recorded: true } }]);
    expect(calls).toBe(1);
    expect((await f.user.get('/oauth/connections')).body as string).toContain('<b>Desk Assistant</b>');
  });

  it('names a connection made before names were kept by reading the document once, and shows the site when that fails', async () => {
    const t = makeApp();
    const user = await signInAdmin(t);
    const sub = ((await user.get('/api/me')).body as { user: { sub: string } }).user.sub;
    // as the token service issued it before this was kept: no name, no site
    await t.app.deps.tokens.issueOAuthTokens({ sub, clientId: APP_URL, scope: 'mcp' });
    const f: Flow = { t, user, clientId: APP_URL, verifier: newVerifier() };
    let calls = 0;
    t.app.deps.fetchClientMetadata = async () => {
      calls += 1;
      throw new Error('timeout');
    };
    expect(await list(f)).toMatchObject([{ name: null, host: 'desk.example.com' }]);
    t.app.deps.fetchClientMetadata = async () => {
      calls += 1;
      return appDoc();
    };
    expect(await list(f)).toMatchObject([{ name: 'Desk Assistant', host: 'desk.example.com' }]);
    const asked = calls;
    // written onto the connection: no further fetch once the cached document has lapsed
    t.advance(2 * HOUR);
    expect(await list(f)).toMatchObject([{ name: 'Desk Assistant', host: 'desk.example.com' }]);
    expect(calls).toBe(asked);
  });

  it('keeps "last used" when the app renews its access, long after the access token that was used is gone', async () => {
    const f = await setup();
    const a = await tokensFor(f);
    expect((await list(f))[0].lastUsedAt).toBeNull();
    f.t.advance(10 * 60_000);
    const usedAt = new Date(f.t.now()).toISOString();
    expect(await bearerWorks(f.t, a.access_token)).toBe(true);
    expect((await list(f))[0].lastUsedAt).toBe(usedAt);
    // the access token runs out; only the refresh token is left
    f.t.advance(5 * HOUR);
    expect((await list(f))[0].lastUsedAt).toBe(usedAt);
    const again = await postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'refresh_token', refresh_token: a.refresh_token, client_id: f.clientId });
    expect(again.status).toBe(200);
    expect((await list(f))[0].lastUsedAt).toBe(usedAt);
    f.t.advance(2 * HOUR);
    const twice = await postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'refresh_token', refresh_token: again.body.refresh_token, client_id: f.clientId });
    expect(twice.status).toBe(200);
    expect((await list(f))[0].lastUsedAt).toBe(usedAt);
  });

  it('says which connections are leftovers: never used, never renewed, over an hour old, and followed by the same app', () => {
    const at = (min: number) => new Date(Date.UTC(2031, 0, 1, 0, min)).toISOString();
    const now = Date.UTC(2031, 0, 1, 10, 0);
    const c = (id: string, app: string, min: number, over: Partial<ConnectionAge> = {}): ConnectionAge => ({ id, app, connectedAt: at(min), refreshedAt: at(min), lastUsedAt: null, ...over });
    expect(staleConnections([c('a', 'x', 0), c('b', 'x', 5), c('c', 'x', 9)], now)).toEqual(['a', 'b']);
    // used, or renewed, or the only one of its app, or another app's: kept
    expect(staleConnections([c('a', 'x', 0, { lastUsedAt: at(1) }), c('b', 'x', 5)], now)).toEqual([]);
    expect(staleConnections([c('a', 'x', 0, { refreshedAt: at(90) }), c('b', 'x', 5)], now)).toEqual([]);
    expect(staleConnections([c('a', 'x', 0), c('b', 'y', 5)], now)).toEqual([]);
    expect(staleConnections([c('a', 'x', 0)], now)).toEqual([]);
    // tokens of one connection written a moment apart are not a renewal
    expect(staleConnections([c('a', 'x', 0, { refreshedAt: new Date(Date.parse(at(0)) + 800).toISOString() }), c('b', 'x', 5)], now)).toEqual(['a']);
    // within the hour its first access token lasts, a second device may still be on its way
    expect(staleConnections([c('a', 'x', 0), c('b', 'x', 5)], Date.UTC(2031, 0, 1, 0, 50))).toEqual([]);
  });

  it('removes the leftovers of failed attempts by an app that registers itself anew each time, and nothing else', async () => {
    const f = await setup();
    // two attempts that never came back, each under its own registration, as some assistants do
    const dead: { clientId: string; refresh_token: string }[] = [];
    for (let i = 0; i < 2; i++) {
      const clientId = (await register(f.t)).body.client_id as string;
      dead.push({ clientId, refresh_token: (await tokensFor({ ...f, clientId, verifier: newVerifier() })).refresh_token });
      f.t.advance(60_000);
    }
    // another app, also unused: not the same app, so never a leftover
    const otherReg = await register(f.t, { client_name: 'Another Helper', redirect_uris: ['https://another.example/cb'] });
    expect(otherReg.status).toBe(201);
    const otherPage = await f.user.get(authorizeUrl(otherReg.body.client_id as string, s256(f.verifier), { redirect_uri: 'https://another.example/cb' }));
    expect(otherPage.status).toBe(200);
    const otherCode = location(await browserForm(f.user, '/oauth/authorize', { ...hiddenFields(otherPage.body as string), decision: 'allow' })).searchParams.get('code') as string;
    expect((await postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'authorization_code', code: otherCode, code_verifier: f.verifier, client_id: otherReg.body.client_id as string })).status).toBe(200);

    expect(await list(f)).toHaveLength(3);
    f.t.advance(2 * HOUR);
    // the first attempt was followed by a second from the same app, so it goes; the second, the newest, stays
    expect((await list(f)).filter((c) => c.name === 'Research Helper')).toHaveLength(1);
    expect(await list(f)).toHaveLength(2);

    // the attempt that works
    const reg = await register(f.t);
    const live = await tokensFor({ ...f, clientId: reg.body.client_id as string, verifier: newVerifier() });
    expect(await bearerWorks(f.t, live.access_token)).toBe(true);
    const after = await list(f);
    expect(after.map((c) => c.name).sort()).toEqual(['Another Helper', 'Research Helper']);
    expect(after.find((c) => c.name === 'Research Helper')?.lastUsedAt).not.toBeNull();
    // the leftovers are ended, not hidden: their refresh tokens no longer work
    for (const d of dead) {
      const r = await postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'refresh_token', refresh_token: d.refresh_token, client_id: d.clientId });
      invalidGrant(r);
    }
    expect(f.t.log.filter((l) => l.event === 'oauth_connection_stale').map((l) => l.fields?.removed)).toEqual([1, 1]);
    expect(JSON.stringify(f.t.log)).not.toContain('Research Helper');
  });
});

describe('what is written down', () => {
  it('never logs codes, tokens, verifiers, form tokens, state or client names', async () => {
    const f = await setup();
    const page = await f.user.get(authorizeUrl(f.clientId, s256(f.verifier)));
    const fields = hiddenFields(page.body as string);
    const code = location(await browserForm(f.user, '/oauth/authorize', { ...fields, decision: 'allow' })).searchParams.get('code') as string;
    const tok = (await exchange(f, code)).body;
    const next = (await postForm(new Client(f.t.app), '/oauth/token', { grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: f.clientId })).body;
    await exchange(f, code);
    await postForm(new Client(f.t.app), '/oauth/revoke', { token: next.refresh_token });
    const lines = JSON.stringify(f.t.log);
    for (const secret of [code, tok.access_token, tok.refresh_token, next.access_token, next.refresh_token, f.verifier, s256(f.verifier), fields.csrf, 'st-4be1', 'Research Helper', REDIRECT]) {
      expect(lines.includes(secret), secret.slice(0, 10)).toBe(false);
    }
    expect(f.t.log.some((l) => l.event === 'oauth_consent' && l.fields?.decision === 'allow')).toBe(true);
    expect(f.t.log.some((l) => l.event === 'request' && l.fields?.route === 'oauth')).toBe(true);
    // and nothing in the table holds a usable secret
    const table = JSON.stringify([...(await f.t.kv.queryIndex('OAUTHCLIENT')), ...(await f.t.kv.queryIndex(`USERTOK#${(await f.user.get('/api/me')).body.user.sub}`))]);
    for (const secret of [code, tok.access_token, tok.refresh_token, next.access_token, next.refresh_token]) expect(table.includes(secret)).toBe(false);
  });
});
