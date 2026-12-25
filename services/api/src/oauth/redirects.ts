/**
 * Redirect URIs: what may be registered and how a requested one is matched.
 *
 * Accepted: `https://…`, and `http://` only for the loopback hosts `localhost`, `127.0.0.1` and
 * `[::1]` (native apps listening on the user's own machine). Refused: every other scheme,
 * fragments, credentials in the URL and wildcard hosts.
 *
 * Matching is exact string comparison (RFC 3986 section 6.2.1). The one exception is the one OAuth
 * 2.1 requires (section 4.1.1, RFC 8252 section 7.3): for an `http` loopback redirect the port may
 * differ, because native apps take whatever port the operating system hands them.
 */
import { MAX_URI_CHARS } from './common';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
// control characters, whitespace and characters that have no business in a redirect URI
// eslint-disable-next-line no-control-regex
const UNSAFE_RE = /[\u0000-\u0020\u007f-\u009f<>"\\^`{|}]/;

function parse(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URI_CHARS) return null;
  if (UNSAFE_RE.test(raw) || raw.includes('#')) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.username || u.password || u.hash) return null;
  const host = u.hostname;
  if (!host || host.includes('*')) return null;
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && LOOPBACK_HOSTS.has(host)) return u;
  return null;
}

/** True when the value may be registered (and requested) as a redirect URI. */
export function isValidRedirectUri(raw: unknown): raw is string {
  return parse(raw) !== null;
}

function loopback(raw: string): URL | null {
  const u = parse(raw);
  return u && u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname) ? u : null;
}

/** Whether `requested` is one of the client's registered redirect URIs. */
export function redirectUriMatches(registered: readonly string[], requested: string): boolean {
  if (!isValidRedirectUri(requested)) return false;
  if (registered.includes(requested)) return true;
  const want = loopback(requested);
  if (!want) return false;
  return registered.some((r) => {
    const have = loopback(r);
    return have !== null && have.hostname === want.hostname && have.pathname === want.pathname && have.search === want.search;
  });
}

/** How the consent page names where the browser will be sent. */
export function redirectTarget(raw: string): { host: string; loopback: boolean } {
  const u = parse(raw);
  if (!u) return { host: '', loopback: false };
  return { host: u.host, loopback: LOOPBACK_HOSTS.has(u.hostname) };
}

/** The redirect URI with response parameters added to its query (existing query kept). */
export function withParams(redirectUri: string, params: Record<string, string | undefined>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) u.searchParams.set(k, v);
  }
  return u.toString();
}
