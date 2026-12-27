/**
 * OAuth clients. Two kinds, both public (no secret exists anywhere, so nothing secret is stored):
 *
 *  - registered: made by `POST /oauth/register` (RFC 7591 dynamic client registration; deprecated
 *    by the current MCP spec but still what many clients use). `OAUTHCLIENT#<id>`/`META`, listed
 *    under `gsi1pk = OAUTHCLIENT`. A registration nobody has approved on the consent page lasts a
 *    day; once a family member has allowed it, it lasts 90 days from its last use.
 *  - metadata: the client_id is an https URL of a Client ID Metadata Document (oauth/cimd.ts).
 *
 * Registration is open to the internet by design (that is what dynamic registration is), so it is
 * bounded: small documents only, so many an hour and a day from one address (core/caller.ts says which
 * address can be believed), and at most MAX_CLIENTS records. When the table is full, room is made first by
 * whoever fills it: an address with more than KEPT_PER_ADDRESS registrations nobody approved loses its
 * youngest. Then by the oldest that were never approved, once they are a quarter of an hour old: a flood
 * of registrations must not push out the app a relative is connecting at that moment. A table full of
 * younger ones refuses new ones for a few minutes (429 with Retry-After) instead. A client
 * record grants nothing by itself: tokens only ever come out of a signed-in family member pressing
 * Allow.
 */
import { randomBytes } from 'node:crypto';
import { callerAddress } from '../core/caller';
import { allowWithin, windowLeft } from '../core/rate';
import { asText } from '../core/validate';
import type { AppDeps } from '../deps';
import type { HttpReq, HttpRes } from '../http';
import type { KVItem } from '../ports';
import { cachedMetadataClient, isMetadataClientId, parseMetadataClientId, resolveMetadataClient } from './cimd';
import {
  CLIENT_SAFE_SECONDS,
  CLIENT_TTL_UNUSED,
  CLIENT_TTL_USED,
  MAX_CLIENTS,
  MAX_CLIENT_ID_CHARS,
  MAX_REDIRECT_URIS,
  MAX_REGISTRATION_BYTES,
  KEPT_PER_ADDRESS,
  OAuthError,
  REGISTRATIONS_PER_DAY,
  REGISTRATIONS_PER_HOUR,
  SCOPE,
  contentType,
  fieldNames,
  knownValue,
  noStoreJson,
  nowSeconds,
  sha256Hex,
} from './common';
import { isValidRedirectUri } from './redirects';

export const CLIENT_INDEX = 'OAUTHCLIENT';
export const REGISTERED_ID_RE = /^mcp_[A-Za-z0-9_-]{22}$/;
/** Refresh a used client's expiry at most this often (seconds), to keep writes rare. */
const TOUCH_EVERY = 24 * 3600;

export interface OAuthClient {
  clientId: string;
  kind: 'registered' | 'metadata';
  /** What the client calls itself. Unverified; always escaped before it is shown. */
  name: string | null;
  redirectUris: string[];
  clientUri?: string;
  /** For a metadata client: the host its document was fetched from. */
  host?: string;
}

interface ClientItem extends KVItem {
  clientId: string;
  name?: string;
  redirectUris: string[];
  clientUri?: string;
  applicationType?: string;
  created: string;
  /** Which address registered it, as `addressMark` writes it. */
  by?: string;
  /** ISO time a family member last allowed this client, or it last exchanged a token. */
  usedAt?: string;
}

const clientKey = (id: string) => `OAUTHCLIENT#${id}`;

const invalidMetadata = (description: string): never => {
  throw new OAuthError(400, 'invalid_client_metadata', description);
};

/** An address as it is kept: a hash that is of no use anywhere else. Null when there is none (the local server). */
function addressMark(req: HttpReq, deps: AppDeps): string | null {
  const address = callerAddress(req, deps.config.edgeKey);
  return address === null ? null : sha256Hex(`${deps.config.edgeKey ?? ''}|${address}`).slice(0, 32);
}

/** Counts a registration by an address. 0, or how many seconds to wait when it has made as many as it may. */
async function withinAllowance(deps: AppDeps, by: string): Promise<number> {
  for (const [what, max, seconds] of [['hour', REGISTRATIONS_PER_HOUR, 3600], ['day', REGISTRATIONS_PER_DAY, 86400]] as const) {
    if (!(await allowWithin(deps.kv, `oauth-register-${by}`, what, max, seconds, deps.now()))) return windowLeft(seconds, deps.now());
  }
  return 0;
}

/** Makes room when the table of registered clients is full. 0, or how many seconds to wait when there is none to be made. */
async function makeRoom(deps: AppDeps): Promise<number> {
  const all = await deps.kv.queryIndex<ClientItem>(CLIENT_INDEX, { limit: 1000 });
  if (all.length < MAX_CLIENTS) return 0;
  // oldest first (the index is ordered by creation time); only ones no family member ever approved
  let unused = all.filter((c) => !c.usedAt);
  let excess = all.length - MAX_CLIENTS + 1;
  if (unused.length < excess) return 3600;
  // first whoever fills the table: the address with the most of them, its youngest first
  const crowd = new Map<string, ClientItem[]>();
  for (const c of unused) if (c.by) crowd.set(c.by, [...(crowd.get(c.by) ?? []), c]);
  const out: ClientItem[] = [];
  for (; excess > 0; excess--) {
    const most = [...crowd.values()].reduce<ClientItem[]>((a, b) => (b.length > a.length ? b : a), []);
    if (most.length <= KEPT_PER_ADDRESS) break;
    out.push(most.pop() as ClientItem);
  }
  await Promise.all(out.map((c) => deps.kv.delete(c.pk, c.sk)));
  if (excess === 0) return 0;
  unused = unused.filter((c) => !out.includes(c));
  // the youngest that would have to go says when there is room again
  const safeFor = Math.ceil((Date.parse(unused[excess - 1].created) - deps.now()) / 1000) + CLIENT_SAFE_SECONDS;
  if (safeFor > 0) return safeFor;
  await Promise.all(unused.slice(0, excess).map((c) => deps.kv.delete(c.pk, c.sk)));
  return 0;
}

/** `POST /oauth/register` (RFC 7591). Public clients only. */
export async function registerClient(req: HttpReq, deps: AppDeps): Promise<HttpRes> {
  if (contentType(req) !== 'application/json') invalidMetadata('The registration must be a JSON document.');
  const text = req.body ?? '';
  if (Buffer.byteLength(text, 'utf8') > MAX_REGISTRATION_BYTES) throw new OAuthError(413, 'invalid_client_metadata', 'The registration document is too large.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) invalidMetadata('The registration must be a JSON object.');
  const body = parsed as Record<string, unknown>;

  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || uris.length < 1) {
    throw new OAuthError(400, 'invalid_redirect_uri', 'redirect_uris must list at least one redirect URI.');
  }
  if (uris.length > MAX_REDIRECT_URIS) throw new OAuthError(400, 'invalid_redirect_uri', `At most ${MAX_REDIRECT_URIS} redirect URIs.`);
  const redirectUris: string[] = [];
  for (const u of uris) {
    if (!isValidRedirectUri(u)) {
      throw new OAuthError(
        400,
        'invalid_redirect_uri',
        'Each redirect URI must be an https URL, or an http URL on localhost, 127.0.0.1 or [::1], without a fragment, credentials or wildcard.',
      );
    }
    if (!redirectUris.includes(u)) redirectUris.push(u);
  }

  // Only the authorization code flow with PKCE exists here. A client that asks for something this
  // server cannot do is told so; a client that merely asks for less (or another auth method) is
  // registered as what it will actually be: a public client.
  if (body.grant_types !== undefined && !(Array.isArray(body.grant_types) && body.grant_types.includes('authorization_code'))) {
    invalidMetadata('grant_types must include authorization_code.');
  }
  if (body.response_types !== undefined && !(Array.isArray(body.response_types) && body.response_types.includes('code'))) {
    invalidMetadata('response_types must include code.');
  }

  let name: string | undefined;
  if (body.client_name !== undefined && body.client_name !== null) {
    const n = asText(body.client_name, { min: 1, max: 100 });
    if (n === null) invalidMetadata('client_name must be 1 to 100 characters.');
    name = n as string;
  }
  let clientUri: string | undefined;
  if (typeof body.client_uri === 'string' && body.client_uri.length <= 300 && /^https:\/\/[^\s<>"]+$/.test(body.client_uri)) clientUri = body.client_uri;
  const applicationType = body.application_type === 'native' || body.application_type === 'web' ? body.application_type : undefined;

  const by = addressMark(req, deps);
  const early = by === null ? 0 : await withinAllowance(deps, by);
  if (early > 0) {
    deps.log('oauth_register', { ok: false, reason: 'address' });
    throw new OAuthError(429, 'temporarily_unavailable', 'Too many registrations from your address. Try again later.', { 'retry-after': String(early) });
  }
  const wait = await makeRoom(deps);
  if (wait > 0) {
    deps.log('oauth_register', { ok: false, reason: 'full' });
    throw new OAuthError(429, 'temporarily_unavailable', 'Too many clients are registered. Try again later.', { 'retry-after': String(wait) });
  }

  const clientId = 'mcp_' + randomBytes(16).toString('base64url');
  const issuedAt = nowSeconds(deps);
  const created = new Date(deps.now()).toISOString();
  const item: ClientItem = {
    pk: clientKey(clientId),
    sk: 'META',
    type: 'oauth-client',
    clientId,
    redirectUris,
    created,
    ttl: issuedAt + CLIENT_TTL_UNUSED,
    gsi1pk: CLIENT_INDEX,
    gsi1sk: `${created}#${clientId}`,
  };
  if (by !== null) item.by = by;
  if (name) item.name = name;
  if (clientUri) item.clientUri = clientUri;
  if (applicationType) item.applicationType = applicationType;
  await deps.kv.put(item);
  deps.log('oauth_register', {
    ok: true,
    sent: fieldNames(Object.keys(body)),
    auth: knownValue(body.token_endpoint_auth_method, ['none', 'client_secret_basic', 'client_secret_post', 'private_key_jwt']),
    app: applicationType ?? 'none-sent',
    grants: Array.isArray(body.grant_types) ? body.grant_types.map((g) => knownValue(g, ['authorization_code', 'refresh_token', 'client_credentials'])).slice(0, 6).join(' ') : 'none-sent',
    uris: redirectUris.length,
  });

  const out: Record<string, unknown> = {
    client_id: clientId,
    client_id_issued_at: issuedAt,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    scope: SCOPE,
  };
  if (name) out.client_name = name;
  if (clientUri) out.client_uri = clientUri;
  if (applicationType) out.application_type = applicationType;
  return noStoreJson(201, out);
}

export type ClientLookup =
  | { status: 'ok'; client: OAuthClient }
  /** No such client (or not a well-formed client id). */
  | { status: 'unknown' }
  /** A well-formed client metadata URL that is not cached and was not fetched (no signed-in user yet). */
  | { status: 'deferred' }
  /** A client metadata URL whose document could not be fetched or is not valid. */
  | { status: 'unavailable' };

/**
 * Finds a client by id. A client metadata document is fetched only when `fetch` is set, which
 * callers do only for a signed-in user.
 */
export async function lookupClient(deps: AppDeps, clientId: unknown, opts: { fetch: boolean }): Promise<ClientLookup> {
  if (typeof clientId !== 'string' || clientId.length === 0 || clientId.length > MAX_CLIENT_ID_CHARS) return { status: 'unknown' };
  if (isMetadataClientId(clientId)) {
    if (!parseMetadataClientId(clientId)) return { status: 'unknown' };
    const found = opts.fetch ? await resolveMetadataClient(deps, clientId) : await cachedMetadataClient(deps, clientId);
    if (!found) return opts.fetch ? { status: 'unavailable' } : { status: 'deferred' };
    const client: OAuthClient = { clientId, kind: 'metadata', name: found.name, redirectUris: found.redirectUris, host: found.host };
    if (found.clientUri) client.clientUri = found.clientUri;
    return { status: 'ok', client };
  }
  if (!REGISTERED_ID_RE.test(clientId)) return { status: 'unknown' };
  const item = await deps.kv.get<ClientItem>(clientKey(clientId), 'META');
  if (!item || item.clientId !== clientId || !Array.isArray(item.redirectUris)) return { status: 'unknown' };
  const client: OAuthClient = { clientId, kind: 'registered', name: item.name ?? null, redirectUris: item.redirectUris };
  if (item.clientUri) client.clientUri = item.clientUri;
  return { status: 'ok', client };
}

/**
 * Whether a client id may use the token endpoint: a registered client must still exist; a
 * metadata client is identified by its URL alone (the code or refresh token is bound to it, and
 * nothing is fetched from the unauthenticated token endpoint).
 */
export async function clientKnownForToken(deps: AppDeps, clientId: string): Promise<boolean> {
  if (isMetadataClientId(clientId)) return parseMetadataClientId(clientId) !== null;
  if (!REGISTERED_ID_RE.test(clientId)) return false;
  return (await deps.kv.get(clientKey(clientId), 'META')) !== null;
}

/** Records that a registered client is in use, which keeps it for another 90 days. */
export async function touchClient(deps: AppDeps, clientId: string): Promise<void> {
  if (!REGISTERED_ID_RE.test(clientId)) return;
  const item = await deps.kv.get<ClientItem>(clientKey(clientId), 'META');
  if (!item) return;
  const now = nowSeconds(deps);
  const last = item.usedAt ? Math.floor(Date.parse(item.usedAt) / 1000) : 0;
  if (now - last < TOUCH_EVERY) return;
  await deps.kv.update(item.pk, item.sk, { usedAt: new Date(deps.now()).toISOString(), ttl: now + CLIENT_TTL_USED });
}
