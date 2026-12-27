/**
 * `POST /oauth/token` (authorization_code with PKCE, refresh_token) and `POST /oauth/revoke`
 * (RFC 7009). Neither is cookie-authenticated and neither ever reads the session cookie.
 *
 * Clients are public: they identify themselves with `client_id` and prove themselves with the PKCE
 * verifier or the refresh token. A request that tries to authenticate with a secret is refused,
 * because no secret was ever issued.
 *
 * An authorization code is consumed (atomically, `kv.take`) the moment it is presented, before
 * anything else about the request is checked: a wrong verifier, client or redirect URI burns it.
 * Presenting a code a second time ends the authorization it produced. All failures of the grant
 * itself answer `invalid_grant` with one fixed text.
 */
import { randomBytes } from 'node:crypto';
import type { Named } from '../core/accounts';
import { recordAdminRight, recordConnection } from '../core/accounts';
import { GrantEndedError } from '../core/tokens';
import type { AppDeps } from '../deps';
import type { HttpReq, HttpRes } from '../http';
import type { KVItem } from '../ports';
import type { CodeItem } from './authorize';
import { isOurResource, pruneStaleConnections } from './authorize';
import { clientKnownForToken, touchClient } from './clients';
import { sentTo } from './sent-to';
import { CODE_RE, CODE_USED_TTL, MAX_CLIENT_ID_CHARS, OAuthError, SCOPE, blank, fieldNames, noStoreJson, nowSeconds, readForm, safeEqual, sha256Base64Url, sha256Hex } from './common';

/** RFC 7636 section 4.1: 43 to 128 unreserved characters. */
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

interface CodeUsedItem extends KVItem {
  sub: string;
  grantId: string;
  replayed?: boolean;
}

const invalidGrant = (): never => {
  throw new OAuthError(400, 'invalid_grant', 'The authorization code or refresh token is not valid, has expired or was already used.');
};

/** This server has public clients only: an attempt to authenticate with a secret cannot be right. */
function refuseClientSecrets(req: HttpReq, form: Map<string, string>): void {
  if (req.headers['authorization'] !== undefined) {
    throw new OAuthError(401, 'invalid_client', 'Client authentication is not supported: send client_id in the body.', { 'www-authenticate': 'Basic realm="oauth"' });
  }
  if (!blank(form.get('client_secret')) || !blank(form.get('client_assertion'))) {
    throw new OAuthError(401, 'invalid_client', 'Client authentication is not supported: this server has public clients only.');
  }
}

function clientId(form: Map<string, string>): string {
  const id = form.get('client_id');
  if (blank(id)) throw new OAuthError(400, 'invalid_request', 'client_id is required.');
  if (id.length > MAX_CLIENT_ID_CHARS) throw new OAuthError(401, 'invalid_client', 'Unknown client.');
  return id;
}

async function requireKnownClient(deps: AppDeps, id: string): Promise<void> {
  if (!(await clientKnownForToken(deps, id))) throw new OAuthError(401, 'invalid_client', 'Unknown client.');
}

function requireOurResource(deps: AppDeps, resource: string | undefined): void {
  if (!blank(resource) && !isOurResource(deps, resource)) {
    throw new OAuthError(400, 'invalid_target', 'resource must be the address of this MCP server.');
  }
}

async function authorizationCode(form: Map<string, string>, deps: AppDeps): Promise<HttpRes> {
  const client = clientId(form);
  const code = form.get('code');
  const verifier = form.get('code_verifier');
  const redirectUri = form.get('redirect_uri');
  const resource = form.get('resource');
  if (blank(code)) throw new OAuthError(400, 'invalid_request', 'code is required.');
  await requireKnownClient(deps, client);
  if (!CODE_RE.test(code)) return invalidGrant();

  const hash = sha256Hex(code);
  const item = await deps.kv.take<CodeItem>(`OAUTHCODE#${hash}`, 'META');
  if (!item) {
    // Used before? Then two parties hold this code: end whatever it produced.
    const used = await deps.kv.get<CodeUsedItem>(`OAUTHCODEUSED#${hash}`, 'META');
    if (used && typeof used.sub === 'string' && typeof used.grantId === 'string') {
      await deps.kv.update(used.pk, used.sk, { replayed: true });
      const removed = await deps.tokens.revokeOAuthGrant(used.sub, used.grantId);
      deps.log('oauth_code_replay', { tokens: removed });
    }
    return invalidGrant();
  }

  const now = nowSeconds(deps);
  // every check runs; the answer does not say which one failed
  let ok = item.expiresAt > now;
  ok = safeEqual(item.clientId, client) && ok;
  // OAuth 2.1 clients omit redirect_uri here; one that sends it must send the one it used
  ok = (blank(redirectUri) || safeEqual(item.redirectUri, redirectUri)) && ok;
  ok = !blank(verifier) && VERIFIER_RE.test(verifier) && safeEqual(sha256Base64Url(verifier), item.challenge) && ok;
  if (!ok) {
    deps.log('oauth_token', { grant: 'authorization_code', ok: false, sent: fieldNames(form.keys()) });
    return invalidGrant();
  }
  requireOurResource(deps, resource);

  // the tick counts for someone who is an administrator still: the role may have gone since they pressed Allow
  const admin = item.admin === true && (await deps.auth.getUser(item.sub))?.isAdmin === true;
  const grantId = randomBytes(12).toString('base64url');
  const marker: CodeUsedItem = { pk: `OAUTHCODEUSED#${hash}`, sk: 'META', type: 'oauth-code-used', sub: item.sub, grantId, ttl: now + CODE_USED_TTL };
  await deps.kv.put(marker);
  const tokens = await deps.tokens
    .issueOAuthTokens({ sub: item.sub, clientId: client, scope: SCOPE, grantId, grantCreated: item.approvedAt, clientName: item.clientName, clientHost: item.clientHost, redirectUri: item.redirectUri, admin })
    .catch((e: unknown) => {
      // everything the account had allowed was ended after Allow was pressed: this code is part of it
      if (e instanceof GrantEndedError) return invalidGrant();
      throw e;
    });
  // a replay that arrived while the tokens were being written
  const after = await deps.kv.get<CodeUsedItem>(marker.pk, marker.sk);
  if (after?.replayed === true) {
    await deps.tokens.revokeOAuthGrant(item.sub, grantId);
    return invalidGrant();
  }
  // member or administrator, known app or not: whoever holds the account hears of it, and the change log says so
  const who: Named = { name: item.clientName ?? item.clientHost, to: sentTo(item.redirectUri) };
  await recordConnection(deps, item.sub, { grant: grantId }, who);
  if (admin) await recordAdminRight(deps, item.sub, { grant: grantId }, true, who);
  await touchClient(deps, client);
  // a new connection is the moment an earlier failed attempt by the same app shows itself as a leftover
  await pruneStaleConnections(deps, item.sub);
  deps.log('oauth_token', { grant: 'authorization_code', ok: true, sent: fieldNames(form.keys()) });
  return noStoreJson(200, tokens);
}

async function refreshToken(form: Map<string, string>, deps: AppDeps): Promise<HttpRes> {
  const client = clientId(form);
  const refresh = form.get('refresh_token');
  if (blank(refresh)) throw new OAuthError(400, 'invalid_request', 'refresh_token is required.');
  requireOurResource(deps, form.get('resource'));
  await requireKnownClient(deps, client);
  // rotation and reuse detection live in the token service: a used refresh token ends the authorization
  const tokens = await deps.tokens.refreshOAuthTokens(refresh, client);
  if (!tokens) {
    deps.log('oauth_token', { grant: 'refresh_token', ok: false });
    return invalidGrant();
  }
  await touchClient(deps, client);
  deps.log('oauth_token', { grant: 'refresh_token', ok: true });
  return noStoreJson(200, tokens);
}

export async function tokenEndpoint(req: HttpReq, deps: AppDeps): Promise<HttpRes> {
  const form = readForm(req);
  refuseClientSecrets(req, form);
  const grantType = form.get('grant_type');
  if (blank(grantType)) throw new OAuthError(400, 'invalid_request', 'grant_type is required.');
  if (grantType === 'authorization_code') return authorizationCode(form, deps);
  if (grantType === 'refresh_token') return refreshToken(form, deps);
  throw new OAuthError(400, 'unsupported_grant_type', 'Only authorization_code and refresh_token are supported.');
}

/**
 * RFC 7009. Holding a token is enough to revoke it; when `client_id` is sent it must be the
 * token's own client. Answers 200 whether or not the token existed, and revoking either token of
 * an authorization ends the whole authorization.
 */
export async function revokeEndpoint(req: HttpReq, deps: AppDeps): Promise<HttpRes> {
  const form = readForm(req);
  refuseClientSecrets(req, form);
  const token = form.get('token');
  if (blank(token)) throw new OAuthError(400, 'invalid_request', 'token is required.');
  const client = form.get('client_id');
  const revoked = await deps.tokens.revokeOAuthToken(token, blank(client) ? undefined : client);
  deps.log('oauth_revoke', { revoked });
  return { status: 200, headers: { 'cache-control': 'no-store', pragma: 'no-cache' } };
}
