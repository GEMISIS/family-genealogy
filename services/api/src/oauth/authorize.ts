/**
 * The authorization endpoint: `GET /oauth/authorize` (validate, then sign-in or consent) and
 * `POST /oauth/authorize` (the consent form). Also the two small things that hang off it: the
 * `fh_next` cookie with `GET /api/auth/next`, and the "Connected apps" page.
 *
 * Rules this file keeps:
 *  - The browser is only ever sent to (a) a redirect URI that matched the client's registration,
 *    or (b) this site's own `/#login`. Anything wrong with the client or the redirect URI ends on
 *    an error page, never in a redirect.
 *  - Anyone may register an app, so a redirect URI that matches a registration proves nothing about who is
 *    behind it. Until this person has approved something, an error ends on this site's own page as well:
 *    otherwise a link to this site with a mistake in it would lead straight to a stranger's page. Only an app on
 *    this device, or one this person has allowed before, is told of the error by a redirect. (Deny is the
 *    person's own answer, on a page that names where they go next: it goes back to the app.)
 *  - PKCE with S256 is mandatory; there is no way to get a code without a challenge.
 *  - This is the only cookie-authenticated part of the OAuth server. The consent form is protected
 *    by a one-time token bound to the signed-in person and to the exact request shown, by the
 *    `Origin` check, and by the session cookie being `SameSite=Lax` (never sent on a cross-site post).
 *  - A client metadata document is fetched only for a signed-in person.
 *  - Codes are 32 random bytes, stored as a SHA-256 hash for 60 seconds, and bound to the client,
 *    the redirect URI, the PKCE challenge, the resource and the person.
 */
import { buildCookie } from '../core/session';
import { ACCESS_TOKEN_TTL } from '../core/tokens';
import type { SessionResult } from '../core/session';
import type { SessionUser } from '../core/types';
import { isId } from '../core/validate';
import type { AppDeps } from '../deps';
import type { HttpReq, HttpRes } from '../http';
import { json, redirect } from '../http';
import type { KVItem } from '../ports';
import type { Route } from '../routes/types';
import { open } from '../routes/types';
import type { OAuthClient } from './clients';
import { parseMetadataClientId } from './cimd';
import { lookupClient, touchClient } from './clients';
import {
  CODE_PREFIX,
  CODE_TTL,
  CONSENT_TTL,
  MAX_SCOPE_CHARS,
  MAX_STATE_CHARS,
  NEXT_COOKIE,
  NEXT_TTL,
  OAuthError,
  PATHS,
  SCOPE,
  blank,
  issuer,
  mcpResource,
  nowSeconds,
  randomSecret,
  readForm,
  safeEqual,
  sha256Hex,
} from './common';
import type { SentTo } from './sent-to';
import { sentTo, sentToOneOf } from './sent-to';
import type { ConnectionView } from './pages';
import { connectionsPage, consentPage, continuePage, errorPage } from './pages';
import { isValidRedirectUri, redirectTarget, redirectUriMatches, withParams } from './redirects';

const CONNECTIONS_PATH = '/oauth/connections';
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const CSRF_RE = /^[A-Za-z0-9_-]{43}$/;
const STATE_RE = /^[\x20-\x7e]*$/;
const SCOPE_RE = /^[\x21\x23-\x5b\x5d-\x7e]+(?: [\x21\x23-\x5b\x5d-\x7e]+)*$/;
/** The cookie value is base64url of the path and query; keep the whole cookie well under 4096 bytes. */
const MAX_NEXT_VALUE = 3800;
const MAX_CONNECTIONS_SHOWN = 50;

/** The stored authorization code (`OAUTHCODE#<sha256>`/`META`). */
export interface CodeItem extends KVItem {
  clientId: string;
  redirectUri: string;
  challenge: string;
  resource: string;
  scope: string;
  sub: string;
  expiresAt: number;
  /** What the app called itself on the consent page, and the site that identifies it: kept with the connection. */
  clientName?: string;
  clientHost?: string;
  /** ISO time the person pressed Allow: ending everything the account allowed ends a code not yet exchanged as well. */
  approvedAt: string;
  /** An administrator ticked "let this app act as an administrator": for this one connection. */
  admin?: true;
}

interface ConsentItem extends KVItem {
  sub: string;
  binding: string;
}

interface RawParams {
  responseType?: string;
  clientId?: string;
  redirectUri?: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  state?: string;
  scope?: string;
  resource?: string;
}


/**
 * The site session behind a request, for accounts that may connect an app: an account whose
 * identity is not settled has no access to family data, so it cannot hand any to an app either.
 */
async function linkedSession(req: HttpReq, deps: AppDeps): Promise<SessionResult> {
  // a form that is sent is checked against the account as it is now, not as it was half a minute ago
  const session = await deps.sessions.fromRequest(req, { fresh: req.method === 'POST' });
  return session.ok && session.user.settled === false ? { ok: false, reason: 'invalid' } : session;
}

function readParams(get: (name: string) => string | undefined): RawParams {
  return {
    responseType: get('response_type'),
    clientId: get('client_id'),
    redirectUri: get('redirect_uri'),
    codeChallenge: get('code_challenge'),
    codeChallengeMethod: get('code_challenge_method'),
    state: get('state'),
    scope: get('scope'),
    resource: get('resource'),
  };
}

/** The fields of a request in a fixed order: the hidden form fields and the remembered URL. */
function fields(p: RawParams): [string, string][] {
  const out: [string, string][] = [];
  const add = (k: string, v: string | undefined) => {
    if (!blank(v)) out.push([k, v]);
  };
  add('response_type', p.responseType);
  add('client_id', p.clientId);
  add('redirect_uri', p.redirectUri);
  add('code_challenge', p.codeChallenge);
  add('code_challenge_method', p.codeChallengeMethod);
  add('state', p.state);
  add('scope', p.scope);
  add('resource', p.resource);
  return out;
}

/** What a consent token is bound to: exactly the request the person was shown. */
function binding(p: RawParams): string {
  return sha256Hex(JSON.stringify(['authorize', p.clientId ?? '', p.redirectUri ?? '', p.codeChallenge ?? '', p.state ?? '', p.scope ?? '', p.resource ?? '']));
}

const CONNECTIONS_BINDING = sha256Hex(JSON.stringify(['connections']));

/** RFC 8707: the `resource` a client names must be this MCP server. Scheme and host compare case-insensitively. */
export function isOurResource(deps: AppDeps, resource: string): boolean {
  if (resource.length > 300 || resource.includes('#')) return false;
  let got: URL;
  try {
    got = new URL(resource);
  } catch {
    return false;
  }
  const want = new URL(mcpResource(deps));
  return got.protocol === want.protocol && got.host === want.host && got.pathname === want.pathname && got.search === '' && got.username === '' && got.password === '';
}

/** Checks everything except the client and the redirect URI. Null when the request is fine. */
function requestProblem(deps: AppDeps, p: RawParams): { error: string; description: string } | null {
  if (blank(p.responseType)) return { error: 'invalid_request', description: 'response_type is required.' };
  if (p.responseType !== 'code') return { error: 'unsupported_response_type', description: 'Only response_type=code is supported.' };
  if (blank(p.codeChallenge)) return { error: 'invalid_request', description: 'PKCE is required: send code_challenge with code_challenge_method=S256.' };
  if (p.codeChallengeMethod !== 'S256') return { error: 'invalid_request', description: 'code_challenge_method must be S256.' };
  if (!CHALLENGE_RE.test(p.codeChallenge)) return { error: 'invalid_request', description: 'code_challenge is not a valid S256 challenge.' };
  if (!stateOk(p.state)) return { error: 'invalid_request', description: 'state is too long or not printable ASCII.' };
  if (!blank(p.scope) && (p.scope.length > MAX_SCOPE_CHARS || !SCOPE_RE.test(p.scope))) return { error: 'invalid_scope', description: 'scope is not valid.' };
  if (!blank(p.resource) && !isOurResource(deps, p.resource)) return { error: 'invalid_target', description: 'resource must be the address of this MCP server.' };
  return null;
}

function stateOk(state: string | undefined): boolean {
  return blank(state) || (state.length <= MAX_STATE_CHARS && STATE_RE.test(state));
}

const BAD_CLIENT = 'The app that sent you here is not known to this site, or its registration has expired.';
const BAD_METADATA = 'This site could not read the description the app publishes about itself, so it cannot be connected right now.';
const BAD_REDIRECT = 'The app asked to be sent to an address that does not match its registration.';
const BAD_REQUEST = 'The app sent a request this site does not accept.';

type ClientCheck =
  | { ok: true; client: OAuthClient | null; redirectUri: string }
  /** Nothing may be redirected anywhere: show this page. */
  | { ok: false; page: HttpRes };

/**
 * Validates the client and the redirect URI. With `fetch` false (no signed-in person) a client
 * metadata URL that is not cached passes as `client: null`: it is checked in full after sign-in,
 * and until then nothing is redirected to its redirect URI.
 */
async function checkClient(deps: AppDeps, p: RawParams, fetch: boolean): Promise<ClientCheck> {
  const found = await lookupClient(deps, p.clientId, { fetch });
  if (found.status === 'unknown') return { ok: false, page: errorPage(400, 'This app cannot be connected', BAD_CLIENT) };
  if (found.status === 'unavailable') return { ok: false, page: errorPage(400, 'This app cannot be connected', BAD_METADATA) };
  if (blank(p.redirectUri) || !isValidRedirectUri(p.redirectUri)) return { ok: false, page: errorPage(400, 'This app cannot be connected', BAD_REDIRECT) };
  if (found.status === 'deferred') return { ok: true, client: null, redirectUri: p.redirectUri };
  if (!redirectUriMatches(found.client.redirectUris, p.redirectUri)) return { ok: false, page: errorPage(400, 'This app cannot be connected', BAD_REDIRECT) };
  return { ok: true, client: found.client, redirectUri: p.redirectUri };
}

/**
 * Sends the browser back to the client: only ever to a redirect URI that matched a registration.
 * After the consent form (`afterForm`) an `http` loopback target is reached through a page instead
 * of a redirect (see `continuePage`); everything else is a plain redirect.
 */
function sendBack(url: string, afterForm: boolean): HttpRes {
  if (afterForm && url.startsWith('http:')) return continuePage(url);
  return redirect(url, { status: afterForm ? 303 : 302, headers: { 'referrer-policy': 'no-referrer' } });
}

/** Reports an OAuth error to the client. */
function errorRedirect(deps: AppDeps, redirectUri: string, error: string, description: string, state: string | undefined, afterForm: boolean): HttpRes {
  return sendBack(withParams(redirectUri, { error, error_description: description, state: stateOk(state) && !blank(state) ? state : undefined, iss: issuer(deps) }), afterForm);
}

/**
 * An error found before the person has approved anything: told to the app only when it is on this device or this
 * person has a connection with it, and otherwise shown here (our own words, never the request's).
 */
async function earlyError(deps: AppDeps, checked: { client: OAuthClient | null; redirectUri: string }, session: SessionResult, p: RawParams, problem: { error: string; description: string }): Promise<HttpRes> {
  // which rule the request broke, in our own words: what makes a refusal diagnosable
  deps.log('oauth_authorize_refused', { error: problem.error, why: problem.description });
  const { client, redirectUri } = checked;
  const known = async (): Promise<boolean> => session.ok && client !== null && (await deps.tokens.listOAuthGrants(session.user.sub)).some((g) => g.clientId === client.clientId);
  // (without a client its redirect URI has not been checked against anything yet)
  if (client !== null && (redirectTarget(redirectUri).loopback || (await known()))) return errorRedirect(deps, redirectUri, problem.error, problem.description, p.state, false);
  return errorPage(400, 'This app cannot be connected', `${BAD_REQUEST} ${problem.description}`);
}

function displayName(user: SessionUser): string {
  return `${user.givenName} ${user.familyName}`.trim() || user.email;
}

// ---------------------------------------------------------------------------------------------
// fh_next: where to go after signing in
// ---------------------------------------------------------------------------------------------

/** The longest request kept on this side while its person signs in (a cookie cannot hold it). */
const MAX_KEPT_NEXT = 12000;
const KEPT_RE = /^k[A-Za-z0-9_-]{20,80}$/;
const AUTHORIZE_RE = /^\/oauth\/authorize\?[A-Za-z0-9\-._~%&=+*!'()]+$/;
interface NextItem extends KVItem { next: string }

/**
 * The cookie that remembers where the person was headed. A request that fits is carried in the cookie
 * itself; a longer one (an app with a long `state`) is kept here for ten minutes and the cookie carries
 * only a random handle to it.
 */
async function nextCookie(deps: AppDeps, pathAndQuery: string): Promise<string | null> {
  let value = Buffer.from(pathAndQuery, 'utf8').toString('base64url');
  if (value.length > MAX_NEXT_VALUE) {
    if (pathAndQuery.length > MAX_KEPT_NEXT || !AUTHORIZE_RE.test(pathAndQuery)) return null;
    const handle = 'k' + randomSecret();
    if (!KEPT_RE.test(handle)) return null;
    const item: NextItem = { pk: `OAUTHNEXT#${sha256Hex(handle)}`, sk: 'META', type: 'oauth-next', next: pathAndQuery, ttl: nowSeconds(deps) + NEXT_TTL };
    await deps.kv.put(item);
    value = handle;
  }
  return buildCookie(NEXT_COOKIE, value, { path: '/api/auth', maxAge: NEXT_TTL, sameSite: 'Strict', secure: deps.config.secureCookies });
}

/** A request kept on this side: read once, then forgotten. */
async function keptNext(deps: AppDeps, value: string): Promise<string | null> {
  if (!KEPT_RE.test(value)) return null;
  const pk = `OAUTHNEXT#${sha256Hex(value)}`;
  const item = await deps.kv.get<NextItem>(pk, 'META');
  if (!item) return null;
  await deps.kv.delete(pk, 'META');
  const next = typeof item.next === 'string' ? item.next : '';
  if (typeof item.ttl === 'number' && item.ttl < nowSeconds(deps)) return null;
  return next.length <= MAX_KEPT_NEXT && AUTHORIZE_RE.test(next) ? next : null;
}

function clearNextCookie(deps: AppDeps): string {
  return buildCookie(NEXT_COOKIE, '', { path: '/api/auth', maxAge: 0, sameSite: 'Strict', secure: deps.config.secureCookies });
}

/** The remembered place, if the cookie holds one of the only two this site ever stores. */
export function decodeNext(value: string | undefined): string | null {
  if (!value || value.length > MAX_NEXT_VALUE || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const next = Buffer.from(value, 'base64url').toString('utf8');
  if (next === CONNECTIONS_PATH) return next;
  // a same-site path and query, nothing that could be read as another origin
  if (/^\/oauth\/authorize\?[A-Za-z0-9\-._~%&=+*!'()]{1,3000}$/.test(next)) return next;
  return null;
}

/**
 * `GET /api/auth/next`: the web app calls this once a person is signed in. It returns where the
 * person was headed before they had to sign in (`{next: "/oauth/authorize?…"}` or `{next: null}`)
 * and forgets it. The cookie is HttpOnly, so this is the only way the app can read it.
 */
export const oauthSiteRoutes: Route[] = [
  open('GET', '/api/auth/next', async ({ req, deps }) => {
    const raw = req.cookies[NEXT_COOKIE];
    if (raw === undefined) return json(200, { next: null });
    return json(200, { next: decodeNext(raw) ?? (await keptNext(deps, raw)) }, { cookies: [clearNextCookie(deps)] });
  }),
];

async function toLogin(deps: AppDeps, pathAndQuery: string): Promise<HttpRes | null> {
  const cookie = await nextCookie(deps, pathAndQuery);
  if (!cookie) return null;
  return redirect(PATHS.login, { cookies: [cookie] });
}

// ---------------------------------------------------------------------------------------------
// the consent form's own CSRF protection
// ---------------------------------------------------------------------------------------------

/** A browser form post must come from this site. A missing `Origin` is left to the one-time token. */
function postFromThisSite(req: HttpReq, deps: AppDeps): boolean {
  const origin = req.headers['origin'];
  if (origin !== undefined && origin !== deps.config.siteOrigin && !deps.config.extraOrigins.includes(origin)) return false;
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') return false;
  return true;
}

async function newFormToken(deps: AppDeps, sub: string, bound: string): Promise<string> {
  const token = randomSecret();
  const item: ConsentItem = { pk: `OAUTHCSRF#${sha256Hex(token)}`, sk: 'META', type: 'oauth-form', sub, binding: bound, ttl: nowSeconds(deps) + CONSENT_TTL };
  await deps.kv.put(item);
  return token;
}

/** Consumes a form token. True only if it exists, has not been used, and belongs to this person and this request. */
async function takeFormToken(deps: AppDeps, token: string | undefined, sub: string, bound: string): Promise<boolean> {
  if (blank(token) || !CSRF_RE.test(token)) return false;
  const item = await deps.kv.take<ConsentItem>(`OAUTHCSRF#${sha256Hex(token)}`, 'META');
  if (!item || typeof item.sub !== 'string' || typeof item.binding !== 'string') return false;
  return safeEqual(item.sub, sub) && safeEqual(item.binding, bound);
}

// ---------------------------------------------------------------------------------------------
// GET /oauth/authorize
// ---------------------------------------------------------------------------------------------

/** The consent page for a request that has been checked, with a form token of its own. */
async function consentFor(deps: AppDeps, user: SessionUser, client: OAuthClient, redirectUri: string, p: RawParams, tickMissing = false): Promise<HttpRes> {
  const token = await newFormToken(deps, user.sub, binding(p));
  return consentPage({
    clientName: client.name,
    clientHost: client.kind === 'metadata' ? client.host : undefined,
    redirectHost: redirectTarget(redirectUri).host,
    to: sentTo(redirectUri),
    tickMissing,
    userName: displayName(user),
    fields: [...fields(p), ['csrf', token]],
    formAction: PATHS.authorize,
    offerAdmin: user.isAdmin,
  });
}

export async function authorizeGet(req: HttpReq, deps: AppDeps): Promise<HttpRes> {
  const p = readParams((name) => req.query[name]);
  const session = await linkedSession(req, deps);

  const checked = await checkClient(deps, p, session.ok);
  if (!checked.ok) return checked.page;
  const problem = requestProblem(deps, p);
  if (problem) return earlyError(deps, checked, session, p, problem);

  if (!session.ok) {
    const res = await toLogin(deps, `${PATHS.authorize}?${new URLSearchParams(fields(p)).toString()}`);
    return res ?? earlyError(deps, checked, session, p, { error: 'invalid_request', description: 'The request is too long.' });
  }
  if (!checked.client) return errorPage(400, 'This app cannot be connected', BAD_METADATA); // not reachable: a signed-in lookup fetches

  const res = await consentFor(deps, session.user, checked.client, checked.redirectUri, p);
  // the remembered place has served its purpose
  res.cookies = [clearNextCookie(deps)];
  return res;
}

// ---------------------------------------------------------------------------------------------
// POST /oauth/authorize
// ---------------------------------------------------------------------------------------------

const signedOutPage = (): HttpRes => errorPage(401, 'You are no longer signed in', 'Sign in on the family history site, then go back to the app and connect again.');

export async function authorizePost(req: HttpReq, deps: AppDeps): Promise<HttpRes> {
  if (!postFromThisSite(req, deps)) return errorPage(403, 'This request was not accepted', 'It did not come from this site.');
  let form: Map<string, string>;
  try {
    form = readForm(req);
  } catch (e) {
    if (e instanceof OAuthError) return errorPage(400, 'This request was not accepted', BAD_REQUEST);
    throw e;
  }
  const session = await linkedSession(req, deps);
  if (!session.ok) return signedOutPage();

  const p = readParams((name) => form.get(name));
  const checked = await checkClient(deps, p, true);
  if (!checked.ok) return checked.page;
  if (!checked.client || requestProblem(deps, p)) return errorPage(400, 'This request was not accepted', BAD_REQUEST);

  // One use, this person, this exact request. Checked before the decision is read, so neither
  // "allow" nor "deny" can be submitted on someone's behalf.
  if (!(await takeFormToken(deps, form.get('csrf'), session.user.sub, binding(p)))) {
    return errorPage(403, 'This page has expired', 'Go back to the app and connect again. Each consent page works once and for ten minutes.');
  }

  const decision = form.get('decision');
  const kind = checked.client.kind;
  if (decision === 'deny') {
    deps.log('oauth_consent', { decision: 'deny', client: kind });
    return errorRedirect(deps, checked.redirectUri, 'access_denied', 'The request was denied.', p.state, true);
  }
  if (decision !== 'allow') return errorPage(400, 'This request was not accepted', BAD_REQUEST);
  // An address the site does not know takes a tick of its own, whoever the app says it is: the page can be reached by a
  // link anyone may send. A client with a metadata document is asked too: that proves which host describes it, and a
  // stranger has a host as easily as a name.
  const to = sentTo(checked.redirectUri);
  const unknown = to.kind !== 'known' && to.kind !== 'device';
  if (unknown && form.get('sure') !== 'yes') {
    deps.log('oauth_consent', { decision: 'no-tick', client: kind });
    return consentFor(deps, session.user, checked.client, checked.redirectUri, p, true);
  }

  const code = randomSecret(CODE_PREFIX);
  const now = nowSeconds(deps);
  const item: CodeItem = {
    pk: `OAUTHCODE#${sha256Hex(code)}`,
    sk: 'META',
    type: 'oauth-code',
    clientId: checked.client.clientId,
    redirectUri: checked.redirectUri,
    challenge: p.codeChallenge as string,
    resource: mcpResource(deps),
    scope: SCOPE,
    sub: session.user.sub,
    approvedAt: new Date(deps.now()).toISOString(),
    expiresAt: now + CODE_TTL,
    ttl: now + CODE_TTL,
  };
  // only the tick gives it, and only to someone who was offered the tick
  if (form.get('admin') === 'yes' && session.user.isAdmin && !unknown) item.admin = true;
  if (checked.client.name) item.clientName = checked.client.name;
  if (checked.client.kind === 'metadata' && checked.client.host) item.clientHost = checked.client.host;
  await deps.kv.put(item);
  // signed out everywhere (or taken away by an administrator) between the look at the session and now: nothing it allowed stands
  if (await deps.sessions.endedSince(req)) {
    await deps.kv.delete(item.pk, item.sk);
    deps.log('oauth_consent', { decision: 'ended', client: kind });
    return signedOutPage();
  }
  await touchClient(deps, checked.client.clientId);
  deps.log('oauth_consent', { decision: 'allow', client: kind });
  return sendBack(withParams(checked.redirectUri, { code, state: blank(p.state) ? undefined : p.state, iss: issuer(deps) }), true);
}

// ---------------------------------------------------------------------------------------------
// /oauth/connections: the apps a person has allowed, and removing one
// ---------------------------------------------------------------------------------------------

/**
 * The apps an account has allowed, newest first: what Connected apps shows and `GET /api/me/connections`
 * serves. `name` is what the app calls itself (unverified; null without one); `host` the site that
 * identifies it (a metadata document's host), null for an app that registered itself. Never a token or
 * a client secret.
 */
export interface Connection {
  id: string;
  name: string | null;
  host: string | null;
  connectedAt: string;
  refreshedAt: string;
  lastUsedAt: string | null;
  /** It was given the administrator right (which counts only while the account is an administrator's). */
  admin: boolean;
  /** It may make changes without review, as its holder does by hand. */
  changes: boolean;
  /** Where it sends people: what tells a stranger's "Claude" from Claude. */
  to: SentTo;
}

/** A connection is "never used" when its first access token (an hour) ran out with no use and no renewal. */
const UNUSED_AFTER_MS = ACCESS_TOKEN_TTL * 1000;
/** Tokens of one authorization are written a moment apart: a later token within this is not a renewal. */
const SAME_MOMENT_MS = 60_000;

/** What decides whether a connection is a leftover: see `staleConnections`. */
export interface ConnectionAge {
  id: string;
  /** The app it belongs to: the same value for two connections of one app. */
  app: string;
  connectedAt: string;
  refreshedAt: string;
  lastUsedAt: string | null;
}

/**
 * The ids of connections that are leftovers of a failed or repeated "Connect": never used, never
 * renewed, older than an access token lasts, and followed by a newer connection from the same app.
 * A connection that was ever used or renewed is never a leftover, however old; nor is the newest
 * one of an app.
 */
export function staleConnections(list: readonly ConnectionAge[], nowMs: number): string[] {
  const out: string[] = [];
  for (const c of list) {
    if (c.lastUsedAt) continue;
    const connected = Date.parse(c.connectedAt);
    if (!(nowMs - connected > UNUSED_AFTER_MS)) continue;
    if (Date.parse(c.refreshedAt) - connected > SAME_MOMENT_MS) continue;
    if (list.some((o) => o.id !== c.id && o.app === c.app && Date.parse(o.connectedAt) > connected)) out.push(c.id);
  }
  return out;
}

interface Described extends Connection {
  app: string;
}

/**
 * The account's connections with the app each belongs to. An app is named by what was kept with the
 * connection when it was allowed, else by its client record. `fetch` (only ever for the signed-in owner
 * of the connections) lets a missing name be read again from the app's own metadata document, and
 * writes what is found onto the connection so it is not asked for twice.
 */
async function describeConnections(deps: AppDeps, sub: string, opts: { fetch: boolean }): Promise<Described[]> {
  const grants = await deps.tokens.listOAuthGrants(sub);
  const clients = new Map<string, Promise<OAuthClient | null>>();
  const clientOf = (clientId: string, fetch: boolean): Promise<OAuthClient | null> => {
    const key = `${fetch ? 'f' : 'c'}:${clientId}`;
    let p = clients.get(key);
    if (!p) {
      p = lookupClient(deps, clientId, { fetch }).then((r) => (r.status === 'ok' ? r.client : null), () => null);
      clients.set(key, p);
    }
    return p;
  };
  return Promise.all(
    grants.map(async (g): Promise<Described> => {
      const url = parseMetadataClientId(g.clientId);
      // a metadata client is its address: the host is known without asking anyone
      const host = url ? url.host : null;
      let name = g.clientName;
      let app = g.clientId;
      const to = g.redirectUri ? sentTo(g.redirectUri) : sentToOneOf((await clientOf(g.clientId, false))?.redirectUris ?? []);
      if (url) {
        if (!name) {
          const client = (await clientOf(g.clientId, false)) ?? (opts.fetch ? await clientOf(g.clientId, true) : null);
          name = client?.name || null;
          if (name) await deps.tokens.labelOAuthGrant(sub, g.id, { clientName: name, clientHost: url.host }).catch(() => 0);
        }
      } else {
        // an app that registers itself gets a new client id every time it connects: what it calls itself
        // and where it sends people back say that two registrations are the same app
        const client = await clientOf(g.clientId, false);
        name = name || client?.name || null;
        if (client && name) app = JSON.stringify([name, [...new Set(client.redirectUris)].sort()]);
      }
      return { id: g.id, name, host, connectedAt: g.connected, refreshedAt: g.refreshed, lastUsedAt: g.lastUsed, admin: g.admin, changes: g.changes, to, app };
    }),
  );
}

/**
 * Ends the account's leftover connections (`staleConnections`) and returns the ids removed. Never
 * throws: tidying must not fail the request it rides on.
 */
export async function pruneStaleConnections(deps: AppDeps, sub: string, known?: readonly Described[]): Promise<string[]> {
  try {
    const all = known ?? (await describeConnections(deps, sub, { fetch: false }));
    const stale = staleConnections(all, deps.now());
    if (stale.length === 0) return [];
    let tokens = 0;
    for (const id of stale) tokens += await deps.tokens.revokeOAuthGrant(sub, id);
    deps.log('oauth_connection_stale', { removed: stale.length, tokens });
    return stale;
  } catch {
    return [];
  }
}

export async function listConnections(deps: AppDeps, sub: string): Promise<Connection[]> {
  const all = await describeConnections(deps, sub, { fetch: true });
  const gone = new Set(await pruneStaleConnections(deps, sub, all));
  return all
    .filter((c) => !gone.has(c.id))
    .slice(0, MAX_CONNECTIONS_SHOWN)
    .map(({ app: _app, ...c }) => c);
}

/** Ends one of the account's own authorizations (its tokens go at once). False when the account has none of that id. */
export async function removeConnection(deps: AppDeps, sub: string, grantId: string): Promise<boolean> {
  // only ever the account's own authorizations: the grant is looked up under its account
  const removed = await deps.tokens.revokeOAuthGrant(sub, grantId);
  deps.log('oauth_connection_removed', { tokens: removed });
  return removed > 0;
}

export async function connectionsGet(req: HttpReq, deps: AppDeps): Promise<HttpRes> {
  const session = await linkedSession(req, deps);
  if (!session.ok) return (await toLogin(deps, CONNECTIONS_PATH)) ?? redirect(PATHS.login);
  const connections: ConnectionView[] = (await listConnections(deps, session.user.sub)).map((c) => ({
    id: c.id,
    client: c.name ?? 'An app without a name',
    detail: c.host ? `identified by ${c.host}` : 'registered itself with this site',
    named: c.name !== null,
    to: c.to,
    refreshed: c.refreshedAt,
    lastUsed: c.lastUsedAt,
    admin: c.admin && session.user.isAdmin,
    changes: c.changes,
  }));
  const csrf = await newFormToken(deps, session.user.sub, CONNECTIONS_BINDING);
  const res = connectionsPage({ userName: displayName(session.user), csrf, connections, removed: req.query.removed === '1' });
  res.cookies = [clearNextCookie(deps)];
  return res;
}

export async function connectionsPost(req: HttpReq, deps: AppDeps): Promise<HttpRes> {
  if (!postFromThisSite(req, deps)) return errorPage(403, 'This request was not accepted', 'It did not come from this site.');
  let form: Map<string, string>;
  try {
    form = readForm(req);
  } catch (e) {
    if (e instanceof OAuthError) return errorPage(400, 'This request was not accepted', BAD_REQUEST);
    throw e;
  }
  const session = await linkedSession(req, deps);
  if (!session.ok) return errorPage(401, 'You are no longer signed in', 'Sign in on the family history site and open Connected apps again.');
  if (!(await takeFormToken(deps, form.get('csrf'), session.user.sub, CONNECTIONS_BINDING))) {
    return errorPage(403, 'This page has expired', 'Open Connected apps again and repeat the step.');
  }
  const grant = form.get('grant');
  if (!isId(grant)) return errorPage(400, 'This request was not accepted', BAD_REQUEST);
  await removeConnection(deps, session.user.sub, grant);
  return redirect(`${CONNECTIONS_PATH}?removed=1`, { status: 303 });
}
