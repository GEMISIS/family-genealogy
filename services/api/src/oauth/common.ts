/**
 * Shared pieces of the OAuth authorization server: identifiers, lifetimes, limits, hashing and the
 * two response shapes (RFC 6749 JSON errors, form parsing).
 *
 * Nothing in the OAuth module logs a token, a code, a verifier, a CSRF token or a request body.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AppDeps } from '../deps';
import type { HttpReq, HttpRes } from '../http';

/** The one scope there is: read the record and send suggestions as the signed-in person. */
export const SCOPE = 'mcp';

/** Authorization codes: single use, one minute. */
export const CODE_TTL = 60;
export const CODE_PREFIX = 'fhc_';
export const CODE_RE = /^fhc_[A-Za-z0-9_-]{43}$/;
/** How long a consent page stays valid. */
export const CONSENT_TTL = 600;
/** How long the "come back here after signing in" cookie lives. */
export const NEXT_TTL = 600;
export const NEXT_COOKIE = 'fh_next';
/** How long the marker of a used authorization code is kept (replay detection). */
export const CODE_USED_TTL = 600;

/** A registered client nobody has approved yet is forgotten after a day; one in use, 90 days after its last use. */
export const CLIENT_TTL_UNUSED = 24 * 3600;
export const CLIENT_TTL_USED = 90 * 24 * 3600;
/** At most this many dynamically registered clients exist at a time. */
export const MAX_CLIENTS = 500;
/** A registration younger than this is never dropped to make room: its person may be on the consent page (which lasts ten minutes) right now. */
export const CLIENT_SAFE_SECONDS = 15 * 60;
/**
 * Registrations one address may make. An app registers once when it is connected, from the person's own device or
 * from its maker's servers (then the address is shared by everyone who uses that app): a family setting itself up in
 * one evening stays under this.
 */
export const REGISTRATIONS_PER_HOUR = 15;
export const REGISTRATIONS_PER_DAY = 40;
/** When the table is full, an address with more than this many registrations nobody has approved makes room first, whatever their age. */
export const KEPT_PER_ADDRESS = 10;
export const MAX_REDIRECT_URIS = 10;
export const MAX_URI_CHARS = 400;
export const MAX_CLIENT_ID_CHARS = 400;
/** The `state` an app sends is its own, returned untouched: some are long (signed blobs of a few thousand
 *  characters), and an app whose state is refused cannot be told so, because the answer would lack it. */
export const MAX_STATE_CHARS = 4096;
export const MAX_SCOPE_CHARS = 200;
/** Largest registration document and largest form body, in bytes. */
export const MAX_REGISTRATION_BYTES = 8 * 1024;
export const MAX_FORM_BYTES = 8 * 1024;

export const PATHS = {
  authorize: '/oauth/authorize',
  token: '/oauth/token',
  register: '/oauth/register',
  revoke: '/oauth/revoke',
  protectedResource: '/.well-known/oauth-protected-resource',
  authorizationServer: '/.well-known/oauth-authorization-server',
  mcp: '/mcp',
  login: '/login',
} as const;

/** RFC 8414 issuer identifier: the site origin, nothing else. */
export function issuer(deps: AppDeps): string {
  return deps.config.siteOrigin;
}

/** RFC 8707 / RFC 9728 resource identifier of the MCP server: its endpoint URL. */
export function mcpResource(deps: AppDeps): string {
  return deps.config.siteOrigin + PATHS.mcp;
}

/** Where the protected resource metadata for `<origin>/mcp` lives (RFC 9728 section 3.1). */
export function protectedResourceMetadataUrl(deps: AppDeps): string {
  return deps.config.siteOrigin + PATHS.protectedResource + PATHS.mcp;
}

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

/** `BASE64URL(SHA256(ascii))`: the PKCE S256 transform (RFC 7636 section 4.2). */
export function sha256Base64Url(s: string): string {
  return createHash('sha256').update(s, 'ascii').digest('base64url');
}

/** Constant-time string comparison. Lengths may differ (that much is not secret here). */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** A random URL-safe secret: 32 bytes behind a prefix. */
export function randomSecret(prefix = ''): string {
  return prefix + randomBytes(32).toString('base64url');
}

export const nowSeconds = (deps: AppDeps): number => Math.floor(deps.now() / 1000);

// ---------------------------------------------------------------------------------------------
// responses
// ---------------------------------------------------------------------------------------------

const NO_STORE: Readonly<Record<string, string>> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  pragma: 'no-cache',
  'x-content-type-options': 'nosniff',
};

/** A JSON answer that must never be cached (tokens, registrations, errors). */
export function noStoreJson(status: number, data: unknown, headers?: Record<string, string>): HttpRes {
  return { status, headers: { ...NO_STORE, ...(headers ?? {}) }, body: JSON.stringify(data) };
}

/** RFC 6749 section 5.2 error body. Descriptions are fixed texts; nothing from the request is echoed. */
export function oauthError(status: number, code: string, description: string, headers?: Record<string, string>): HttpRes {
  return noStoreJson(status, { error: code, error_description: description }, headers);
}

/** Thrown inside an endpoint to answer with an OAuth error. */
export class OAuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    description: string,
    readonly headers?: Record<string, string>,
  ) {
    super(description);
    this.name = 'OAuthError';
  }
}

export function methodNotAllowed(allow: string): HttpRes {
  return oauthError(405, 'method_not_allowed', 'Method not allowed.', { allow });
}

// ---------------------------------------------------------------------------------------------
// requests
// ---------------------------------------------------------------------------------------------

export function contentType(req: HttpReq): string {
  return (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
}

/**
 * Parses an `application/x-www-form-urlencoded` body. A parameter may appear only once (RFC 6749
 * section 3.2). Throws OAuthError for anything else.
 */
export function readForm(req: HttpReq, maxBytes = MAX_FORM_BYTES): Map<string, string> {
  if (contentType(req) !== 'application/x-www-form-urlencoded') {
    throw new OAuthError(400, 'invalid_request', 'The body must be application/x-www-form-urlencoded.');
  }
  const body = req.body ?? '';
  if (Buffer.byteLength(body, 'utf8') > maxBytes) throw new OAuthError(413, 'invalid_request', 'The request is too large.');
  const out = new Map<string, string>();
  for (const [k, v] of new URLSearchParams(body)) {
    if (out.has(k)) throw new OAuthError(400, 'invalid_request', 'A parameter was sent more than once.');
    out.set(k, v);
  }
  return out;
}

/**
 * The names of the fields a client sent, for the log: names only, never a value, and only names that look like
 * protocol field names (so nothing a client typed freely is written down). Says what kind of client is calling
 * when one stops half way through connecting.
 */
export function fieldNames(keys: Iterable<string>): string {
  return [...keys].filter((k) => /^[a-z][a-z0-9_]{0,39}$/.test(k)).sort().slice(0, 24).join(' ');
}

/** One of the values this server knows, or 'other' (or 'none-sent'): a client's own text never reaches the log. */
export function knownValue(v: unknown, known: readonly string[]): string {
  if (v === undefined || v === null) return 'none-sent';
  return typeof v === 'string' && known.includes(v) ? v : 'other';
}

/** True when the value is absent or an empty string (OAuth treats both as "not sent"). */
export function blank(v: string | undefined): v is undefined | '' {
  return v === undefined || v === '';
}
