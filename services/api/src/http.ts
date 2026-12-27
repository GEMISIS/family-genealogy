/**
 * The transport-neutral request/response shapes every route works with, plus the two adapters:
 * API Gateway HTTP API (payload format 2.0) and a plain Node `http` server (local development).
 *
 * Nothing in here logs. Bodies, cookies and Authorization headers must never reach a log line.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';

export interface HttpReq {
  /** Upper-case HTTP method. */
  method: string;
  /** Path without query string, e.g. `/api/people/abc`. Not percent-decoded. */
  path: string;
  /** First value of every query parameter, percent-decoded. */
  query: Record<string, string>;
  /** Header names are lower-case. Repeated headers are joined with ", ". */
  headers: Record<string, string>;
  /** Request cookies by name. */
  cookies: Record<string, string>;
  /** Raw body text (already base64-decoded), or null when there is none. */
  body: string | null;
  /** The address API Gateway saw the request come from (CloudFront's, when it came through the site: core/caller.ts). Absent locally. */
  source?: string;
}

export interface HttpRes {
  status: number;
  headers?: Record<string, string>;
  /** Complete `Set-Cookie` values, one per cookie. */
  cookies?: string[];
  body?: string;
  /** A binary body (a picture), instead of `body`. */
  bytes?: Uint8Array;
}

/** Largest request body the API accepts (bytes of UTF-8 text). */
export const MAX_BODY_BYTES = 64 * 1024;
/** For the one route that carries a whole life story twice (as it was and as it is to be): profile changes. */
export const MAX_LONG_BODY_BYTES = 256 * 1024;

// ---------------------------------------------------------------------------------------------
// response helpers
// ---------------------------------------------------------------------------------------------

const JSON_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

export function json(status: number, data: unknown, extra?: { headers?: Record<string, string>; cookies?: string[] }): HttpRes {
  const res: HttpRes = {
    status,
    headers: { ...JSON_HEADERS, ...(extra?.headers ?? {}) },
    body: JSON.stringify(data),
  };
  if (extra?.cookies && extra.cookies.length) res.cookies = extra.cookies;
  return res;
}

/** The API's error shape: `{error:"code", message:"…"}`. Messages are for people and stay generic. */
export function error(status: number, code: string, message?: string, extra?: { headers?: Record<string, string>; cookies?: string[] }): HttpRes {
  return json(status, { error: code, message: message ?? defaultMessage(code) }, extra);
}

export function redirect(location: string, extra?: { headers?: Record<string, string>; cookies?: string[]; status?: 302 | 303 }): HttpRes {
  const res: HttpRes = {
    status: extra?.status ?? 302,
    headers: { location, 'cache-control': 'no-store', ...(extra?.headers ?? {}) },
  };
  if (extra?.cookies && extra.cookies.length) res.cookies = extra.cookies;
  return res;
}

export function html(status: number, body: string, extra?: { headers?: Record<string, string>; cookies?: string[] }): HttpRes {
  const res: HttpRes = {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...(extra?.headers ?? {}),
    },
    body,
  };
  if (extra?.cookies && extra.cookies.length) res.cookies = extra.cookies;
  return res;
}

function defaultMessage(code: string): string {
  switch (code) {
    case 'unauthorized':
      return 'Please sign in.';
    case 'expired':
      return 'Your session has expired.';
    case 'forbidden':
      return 'You are not allowed to do that.';
    case 'not_found':
      return 'Not found.';
    case 'bad_request':
      return 'The request was not understood.';
    case 'too_large':
      return 'The request is too large.';
    case 'method_not_allowed':
      return 'Method not allowed.';
    case 'not_implemented':
      return 'Not implemented yet.';
    default:
      return 'Something went wrong.';
  }
}

/** An error a route can throw to answer with a specific status. Anything else becomes a 500. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? defaultMessage(code));
    this.name = 'HttpError';
  }
}

/**
 * Parses the body as a JSON object. Throws HttpError 400 for anything else (missing body, an
 * array, a scalar, invalid JSON) and 413 when it is too large.
 */
export function readJsonBody(req: HttpReq, max: number = MAX_BODY_BYTES): Record<string, unknown> {
  if (req.body == null || req.body === '') throw new HttpError(400, 'bad_request', 'A JSON body is required.');
  if (Buffer.byteLength(req.body, 'utf8') > max) throw new HttpError(413, 'too_large');
  let parsed: unknown;
  try {
    parsed = JSON.parse(req.body);
  } catch {
    throw new HttpError(400, 'bad_request', 'The body is not valid JSON.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'bad_request', 'The body must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

// ---------------------------------------------------------------------------------------------
// parsing helpers shared by both adapters
// ---------------------------------------------------------------------------------------------

/** Parses a `Cookie` header (or several `name=value` strings) into a map. First value wins. */
export function parseCookies(input: string | string[] | undefined | null): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!input) return out;
  const parts = Array.isArray(input) ? input.flatMap((c) => c.split(';')) : input.split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name || name in out) continue;
    let value = part.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function parseQuery(raw: string | undefined | null): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!raw) return out;
  const params = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
  for (const [k, v] of params) {
    if (!(k in out)) out[k] = v;
  }
  return out;
}

function normalizePath(path: string): string {
  if (!path.startsWith('/')) path = '/' + path;
  // collapse duplicate slashes and drop a trailing slash (except for the root)
  path = path.replace(/\/{2,}/g, '/');
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  return path;
}

// ---------------------------------------------------------------------------------------------
// API Gateway HTTP API, payload format 2.0
// ---------------------------------------------------------------------------------------------

/** The parts of the v2 event this service reads. */
export interface ApiGatewayV2Event {
  version?: string;
  rawPath: string;
  rawQueryString?: string;
  cookies?: string[];
  headers?: Record<string, string | undefined>;
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext: { http: { method: string; path?: string; sourceIp?: string } };
}

export interface ApiGatewayV2Result {
  statusCode: number;
  headers?: Record<string, string>;
  cookies?: string[];
  body?: string;
  isBase64Encoded?: boolean;
}

export function fromApiGatewayV2(event: ApiGatewayV2Event): HttpReq {
  const headers: Record<string, string> = Object.create(null);
  for (const [k, v] of Object.entries(event.headers ?? {})) {
    if (typeof v === 'string') headers[k.toLowerCase()] = v;
  }
  let body: string | null = null;
  if (typeof event.body === 'string' && event.body.length) {
    body = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  }
  // HTTP APIs put cookies in `event.cookies`; fall back to the header for other callers.
  const cookies = parseCookies(event.cookies && event.cookies.length ? event.cookies : headers['cookie']);
  return {
    method: String(event.requestContext?.http?.method ?? 'GET').toUpperCase(),
    path: normalizePath(event.rawPath || '/'),
    query: parseQuery(event.rawQueryString),
    headers,
    cookies,
    body,
    source: event.requestContext?.http?.sourceIp ?? 'unknown',
  };
}

export function toApiGatewayV2(res: HttpRes): ApiGatewayV2Result {
  const out: ApiGatewayV2Result = { statusCode: res.status, headers: { ...(res.headers ?? {}) } };
  if (res.cookies && res.cookies.length) out.cookies = res.cookies;
  if (res.bytes) {
    // API Gateway decodes it again; base64 is a third larger, and a Lambda answers at most 6 MB
    out.body = Buffer.from(res.bytes).toString('base64');
    out.isBase64Encoded = true;
  } else if (res.body !== undefined) out.body = res.body;
  return out;
}

/** Bodies above this size are gzipped when the client accepts it (the index is the big one). */
export const GZIP_MIN_BYTES = 4096;

/**
 * Gzips a large response body for a client that sent `Accept-Encoding: gzip`. Lambda responses
 * are capped at 6 MB, and the light index of a large tree would not fit uncompressed.
 */
export function gzipResult(event: ApiGatewayV2Event, result: ApiGatewayV2Result): ApiGatewayV2Result {
  if (!result.body || result.isBase64Encoded || result.body.length < GZIP_MIN_BYTES) return result;
  const accepts = Object.entries(event.headers ?? {}).find(([k]) => k.toLowerCase() === 'accept-encoding')?.[1] ?? '';
  if (!/\bgzip\b/i.test(accepts)) return result;
  return {
    ...result,
    headers: { ...(result.headers ?? {}), 'content-encoding': 'gzip', vary: 'Accept-Encoding' },
    body: gzipSync(Buffer.from(result.body, 'utf8')).toString('base64'),
    isBase64Encoded: true,
  };
}

// ---------------------------------------------------------------------------------------------
// Node http (local development server)
// ---------------------------------------------------------------------------------------------

/** Reads a Node request into an HttpReq. Rejects with HttpError 413 when the body is too large. */
export function fromNodeRequest(req: IncomingMessage): Promise<HttpReq> {
  return new Promise((resolve, reject) => {
    const url = req.url ?? '/';
    const q = url.indexOf('?');
    const rawPath = q >= 0 ? url.slice(0, q) : url;
    const rawQuery = q >= 0 ? url.slice(q + 1) : '';
    const headers: Record<string, string> = Object.create(null);
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers[k.toLowerCase()] = v;
      else if (Array.isArray(v)) headers[k.toLowerCase()] = v.join(', ');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk: Buffer) => {
      if (failed) return;
      size += chunk.length;
      if (size > MAX_LONG_BODY_BYTES) {
        failed = true;
        reject(new HttpError(413, 'too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', () => {
      if (!failed) reject(new HttpError(400, 'bad_request'));
    });
    req.on('end', () => {
      if (failed) return;
      resolve({
        method: String(req.method ?? 'GET').toUpperCase(),
        path: normalizePath(rawPath),
        query: parseQuery(rawQuery),
        headers,
        cookies: parseCookies(headers['cookie']),
        body: chunks.length ? Buffer.concat(chunks).toString('utf8') : null,
      });
    });
  });
}

export function sendNodeResponse(out: ServerResponse, res: HttpRes): void {
  for (const [k, v] of Object.entries(res.headers ?? {})) out.setHeader(k, v);
  if (res.cookies && res.cookies.length) out.setHeader('set-cookie', res.cookies);
  out.statusCode = res.status;
  out.end(res.bytes ?? res.body ?? '');
}
