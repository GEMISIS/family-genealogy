/**
 * OAuth Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document-00), the
 * registration mechanism the current MCP authorization spec prefers: the client_id is an https
 * URL, and the document at that URL says what the client is called and where it may be redirected.
 *
 * Fetching a URL someone else chose is the risky part, so:
 *  - a document is only ever fetched for a signed-in family member (see authorize.ts), never from
 *    the unauthenticated token, registration or revocation endpoints;
 *  - https on port 443 only, a host name with a dot (no IP literals, no `localhost`, no
 *    `.local`/`.internal` names), no credentials, query or fragment in the URL;
 *  - the name is resolved here and the connection is made only if every address it resolves to
 *    is a public one (no loopback, private, link-local, CGNAT, multicast or reserved ranges);
 *  - redirects are not followed, the answer must be `200` JSON of at most 10 kB within 4 seconds;
 *  - only public clients are accepted (`token_endpoint_auth_method` absent or `none`).
 *
 * Valid documents are cached in the table (5 minutes to 24 hours, following `Cache-Control:
 * max-age`); failures are never cached.
 */
import { lookup as dnsLookup } from 'node:dns';
import type { LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { asText } from '../core/validate';
import type { AppDeps } from '../deps';
import type { KVItem } from '../ports';
import { MAX_CLIENT_ID_CHARS, MAX_REDIRECT_URIS, nowSeconds, sha256Hex } from './common';
import { isValidRedirectUri } from './redirects';

export const CIMD_MAX_BYTES = 10 * 1024;
export const CIMD_TIMEOUT_MS = 4000;
export const CIMD_CACHE_MIN = 300;
export const CIMD_CACHE_MAX = 24 * 3600;
export const CIMD_CACHE_DEFAULT = 3600;
/** A metadata document may list more redirect URIs than a registration (several apps share one document). */
const CIMD_MAX_REDIRECT_URIS = MAX_REDIRECT_URIS * 2;

/** What a fetch of a client metadata URL produced. */
export interface FetchedDocument {
  status: number;
  contentType: string;
  cacheControl?: string;
  body: string;
}

/** Fetches a client metadata document. Rejects (throws) when the fetch is refused or fails. */
export type ClientMetadataFetcher = (url: string) => Promise<FetchedDocument>;

export interface MetadataClient {
  clientId: string;
  name: string;
  redirectUris: string[];
  clientUri?: string;
  /** Host of the client_id URL: the only verified thing about the client. */
  host: string;
}

// ---------------------------------------------------------------------------------------------
// the client_id URL
// ---------------------------------------------------------------------------------------------

const BAD_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home', '.corp', '.invalid', '.test', '.example', '.onion'];

/**
 * A client_id that is a client metadata document URL, or null. The string must already be in
 * normal form (what `new URL(x).href` gives), so the comparison with the document's `client_id`
 * can be a plain string comparison and dot segments cannot hide in it.
 */
export function parseMetadataClientId(clientId: unknown): URL | null {
  if (typeof clientId !== 'string' || clientId.length > MAX_CLIENT_ID_CHARS || !clientId.startsWith('https://')) return null;
  let u: URL;
  try {
    u = new URL(clientId);
  } catch {
    return null;
  }
  if (u.href !== clientId) return null;
  if (u.protocol !== 'https:' || u.username || u.password || u.hash || u.search || clientId.includes('#') || clientId.includes('?')) return null;
  if (u.port !== '') return null;
  if (u.pathname === '' || u.pathname === '/') return null;
  const host = u.hostname;
  if (!host || isIP(host) !== 0 || host.startsWith('[') || !host.includes('.') || host.endsWith('.')) return null;
  if (host === 'localhost' || BAD_HOST_SUFFIXES.some((s) => host.endsWith(s))) return null;
  return u;
}

export function isMetadataClientId(clientId: unknown): clientId is string {
  return typeof clientId === 'string' && clientId.startsWith('https://');
}

// ---------------------------------------------------------------------------------------------
// the document
// ---------------------------------------------------------------------------------------------

function isJsonType(contentType: string): boolean {
  const t = contentType.split(';')[0].trim().toLowerCase();
  return t === 'application/json' || /^application\/[a-z0-9.+-]+\+json$/.test(t);
}

/** Checks a fetched document against the rules. Returns the client, or null when it is not acceptable. */
/**
 * The client a metadata document describes, or (a string) the rule it breaks. The rule is logged, never shown:
 * it is what tells a document this server should accept from one it should not.
 */
export function checkMetadataDocument(clientId: string, doc: FetchedDocument): MetadataClient | string {
  const url = parseMetadataClientId(clientId);
  if (!url) return 'client_id';
  if (doc.status !== 200) return 'status';
  if (!isJsonType(doc.contentType)) return 'content_type';
  if (Buffer.byteLength(doc.body, 'utf8') > CIMD_MAX_BYTES) return 'too_large';
  let parsed: unknown;
  try {
    parsed = JSON.parse(doc.body);
  } catch {
    return 'not_json';
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return 'not_an_object';
  const d = parsed as Record<string, unknown>;
  // simple string comparison, as the draft requires
  if (d.client_id !== clientId) return 'client_id_mismatch';
  // no shared secrets are possible with a self-published document, and this server has public clients only
  if (d.client_secret !== undefined || d.client_secret_expires_at !== undefined) return 'client_secret';
  // This server has public clients only (no client authentication at the token endpoint: PKCE instead), so the
  // client must be able to work that way. A document may name the method it prefers and list every method it
  // can use (ChatGPT prefers private_key_jwt and lists none beside it; it then uses what this server
  // advertises, which is none). With a list, none must be in it; without one, the single method must be none
  // or absent. Whatever it prefers elsewhere, here it is a public client.
  const able = d.token_endpoint_auth_methods_supported;
  if (able !== undefined) {
    if (!Array.isArray(able) || !able.includes('none')) return 'auth_method';
  } else if (d.token_endpoint_auth_method !== undefined && d.token_endpoint_auth_method !== 'none') return 'auth_method';
  if (d.grant_types !== undefined && !(Array.isArray(d.grant_types) && d.grant_types.includes('authorization_code'))) return 'grant_types';
  if (d.response_types !== undefined && !(Array.isArray(d.response_types) && d.response_types.includes('code'))) return 'response_types';
  const name = asText(d.client_name, { min: 1, max: 100 });
  if (name === null) return 'client_name';
  if (!Array.isArray(d.redirect_uris) || d.redirect_uris.length < 1 || d.redirect_uris.length > CIMD_MAX_REDIRECT_URIS) return 'redirect_uris';
  const redirectUris: string[] = [];
  for (const r of d.redirect_uris) {
    if (!isValidRedirectUri(r)) return 'redirect_uri';
    if (!redirectUris.includes(r)) redirectUris.push(r);
  }
  const out: MetadataClient = { clientId, name, redirectUris, host: url.host };
  if (typeof d.client_uri === 'string' && d.client_uri.length <= 300 && /^https:\/\/[^\s<>"]+$/.test(d.client_uri)) out.clientUri = d.client_uri;
  return out;
}

/** The client a metadata document describes; null when the document is not acceptable. */
export function validateMetadataDocument(clientId: string, doc: FetchedDocument): MetadataClient | null {
  const out = checkMetadataDocument(clientId, doc);
  return typeof out === 'string' ? null : out;
}

/** Seconds a valid document may be cached, from its `Cache-Control` header, within our bounds. */
export function cacheSeconds(cacheControl: string | undefined): number {
  if (!cacheControl) return CIMD_CACHE_DEFAULT;
  const cc = cacheControl.toLowerCase();
  if (/\bno-(?:store|cache)\b/.test(cc)) return CIMD_CACHE_MIN;
  const m = /\bmax-age\s*=\s*"?(\d{1,9})/.exec(cc);
  if (!m) return CIMD_CACHE_DEFAULT;
  return Math.min(CIMD_CACHE_MAX, Math.max(CIMD_CACHE_MIN, Number(m[1])));
}

// ---------------------------------------------------------------------------------------------
// cache + lookup
// ---------------------------------------------------------------------------------------------

interface CachedItem extends KVItem {
  clientId: string;
  name: string;
  redirectUris: string[];
  clientUri?: string;
  host: string;
}

const cacheKey = (clientId: string) => `OAUTHCIMD#${sha256Hex(clientId)}`;

/** The cached document for a client_id URL, if a valid one was fetched recently. */
export async function cachedMetadataClient(deps: AppDeps, clientId: string): Promise<MetadataClient | null> {
  if (!parseMetadataClientId(clientId)) return null;
  const item = await deps.kv.get<CachedItem>(cacheKey(clientId), 'META');
  if (!item || item.clientId !== clientId || !Array.isArray(item.redirectUris)) return null;
  const out: MetadataClient = { clientId, name: item.name, redirectUris: item.redirectUris, host: item.host };
  if (item.clientUri) out.clientUri = item.clientUri;
  return out;
}

/**
 * The client behind a client_id URL: from the cache, else fetched and validated now.
 * Null when the URL is not acceptable or the document could not be fetched or is not valid.
 * Call only on behalf of a signed-in user.
 */
export async function resolveMetadataClient(deps: AppDeps, clientId: string): Promise<MetadataClient | null> {
  if (!parseMetadataClientId(clientId)) return null;
  const cached = await cachedMetadataClient(deps, clientId);
  if (cached) return cached;
  const fetcher = deps.fetchClientMetadata ?? fetchClientMetadata;
  let doc: FetchedDocument;
  try {
    doc = await fetcher(clientId);
  } catch (e) {
    // the reason only; never the URL (it names the app a relative is connecting)
    deps.log('oauth_client_metadata', { ok: false, reason: e instanceof Error ? e.message.slice(0, 40) : 'error' });
    return null;
  }
  const checked = checkMetadataDocument(clientId, doc);
  if (typeof checked === 'string') {
    // which rule the document broke (never its address: the log names no URL an outsider chose): enough to tell
    // a real app this server should accept from a broken or hostile document
    deps.log('oauth_client_metadata', { ok: false, reason: 'invalid_document', rule: checked });
    return null;
  }
  const client = checked;
  const item: CachedItem = {
    pk: cacheKey(clientId),
    sk: 'META',
    type: 'oauth-client-metadata',
    clientId,
    name: client.name,
    redirectUris: client.redirectUris,
    host: client.host,
    ttl: nowSeconds(deps) + cacheSeconds(doc.cacheControl),
  };
  if (client.clientUri) item.clientUri = client.clientUri;
  await deps.kv.put(item);
  deps.log('oauth_client_metadata', { ok: true });
  return client;
}

// ---------------------------------------------------------------------------------------------
// the default fetcher
// ---------------------------------------------------------------------------------------------

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/** True for an address on the public internet. IPv4-mapped IPv6 is judged by the IPv4 address inside. */
export function isPublicAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) return !blocked.check(address, 'ipv4');
  if (kind !== 6) return false;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (mapped) return !blocked.check(mapped[1], 'ipv4');
  if (/^::ffff:/i.test(address)) return false;
  return !blocked.check(address, 'ipv6');
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** `dns.lookup` that refuses a name unless every address it resolves to is public. */
function guardedLookup(hostname: string, options: unknown, callback: LookupCallback): void {
  const opts = typeof options === 'object' && options !== null ? (options as { all?: boolean; family?: number }) : {};
  dnsLookup(hostname, { all: true, family: opts.family ?? 0 }, (err, addresses) => {
    if (err) return callback(err, '', 0);
    if (!addresses.length || !addresses.every((a) => isPublicAddress(a.address))) {
      const refused: NodeJS.ErrnoException = new Error('address_not_public');
      refused.code = 'ENOTFOUND';
      return callback(refused, '', 0);
    }
    if (opts.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}

/** The real fetcher: one GET, no redirects, no cookies or credentials, bounded in size and time. */
export const fetchClientMetadata: ClientMetadataFetcher = (clientId) =>
  new Promise<FetchedDocument>((resolve, reject) => {
    const url = parseMetadataClientId(clientId);
    if (!url) {
      reject(new Error('url_not_allowed'));
      return;
    }
    let settled = false;
    const finish = (err: Error | null, doc?: FetchedDocument) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(doc as FetchedDocument);
    };
    const req = request(
      url,
      {
        method: 'GET',
        agent: false,
        lookup: guardedLookup as never,
        headers: { accept: 'application/json', 'user-agent': 'oauth-client-metadata-fetch' },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status !== 200) {
          res.destroy();
          finish(new Error(`status_${status}`));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > CIMD_MAX_BYTES) {
            res.destroy();
            finish(new Error('too_large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', () => finish(new Error('read_failed')));
        res.on('end', () => {
          const header = (name: string): string | undefined => {
            const v = res.headers[name];
            return Array.isArray(v) ? v.join(', ') : v;
          };
          finish(null, { status, contentType: header('content-type') ?? '', cacheControl: header('cache-control'), body: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      finish(new Error('timeout'));
    }, CIMD_TIMEOUT_MS);
    req.on('error', (e: NodeJS.ErrnoException) => finish(new Error(e.message === 'address_not_public' ? 'address_not_public' : 'connect_failed')));
    req.end();
  });
