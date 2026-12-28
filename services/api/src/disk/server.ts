/**
 * The web server of a self-hosted site: everything CloudFront, the gateway and the buckets' own addresses do on AWS, over
 * plain http behind the operator's reverse proxy (or on this machine alone). It answers four kinds of request:
 *
 *   the API's paths      the same router as everywhere (router.ts)
 *   /local-…/<file>      one file by a signed link (links.ts): a picture, an attachment, a saved page, or an upload
 *   /health              `ok`, for whatever watches the process
 *   anything else        the app: its page for its clean addresses, or one of its files (shell.ts)
 *
 * Whose request it is and whether they have had their share is asked before anything else (limits.ts). Headers are those of
 * core/site-shell.ts, on every answer, over whatever a route has said.
 *
 * A file somebody uploaded, or a page fetched from the web, never becomes a page of this site, although it comes from
 * the site's own address here: only pictures and plain text open in the browser at all, everything else is a download
 * whatever its link says, and all of it is sent with a policy under which nothing in it could run.
 */
import type { AsyncLocalStorage } from 'node:async_hooks';
import { createReadStream } from 'node:fs';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { BLOCK_HEADER, BLOCK_WORDS } from '../core/limits';
import { isApiPath, securityHeaders, servedAs } from '../core/site-shell';
import { MAX_UPLOAD_BYTES, UPLOAD_TYPES } from '../core/uploads';
import type { HttpRes } from '../http';
import { GZIP_MIN_BYTES, HttpError, error, fromNodeRequest, parseQuery, sendNodeResponse } from '../http';
import type { App } from '../router';
import type { FolderBlobStore } from './files';
import type { Limiter } from './limits';
import { placeOf } from './limits';
import type { FileLinks, StoreName } from './links';
import { isFilePath } from './links';
import type { Shell, ShellFile } from './shell';

const zipped = promisify(gzip);
const TEXT = 'text/plain; charset=utf-8';

/**
 * What opens in the browser when its link says so. Never HTML, SVG or anything else that could hold a script; nor a PDF, which can, and which
 * Chrome does not show under `sandbox`: on AWS it opens on the storage's own address, here it would on the site's. It is a download.
 */
const OPENS = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', TEXT]);
/** Nothing in a file runs, loads or is part of the site. */
const FILE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; sandbox";

/** What one place may have open, and be served, at once. A browser opens six connections; a household has a few of them. */
const CONNECTIONS_FROM_ONE_PLACE = 100;
const AT_ONCE_FROM_ONE_PLACE = 50;
const CONNECTIONS = 2000;
/** How long the headers of a request may take, a body, and the file of an upload link. */
const HEADERS_MS = 5000;
const BODY_MS = 15_000;
const UPLOAD_MS = 300_000;
/** Files one account may be sending at once. */
const UPLOADS_AT_ONCE = 3;

export interface SiteServerParts {
  app: App;
  https: boolean;
  behindProxy: boolean;
  shell: Shell;
  links: FileLinks;
  stores: Record<StoreName, FolderBlobStore>;
  limiter: Limiter;
  /** Whose upload a key is, while it waits for its file; null for any other. */
  uploader: (key: string) => Promise<string | null>;
  /** Marks an upload link as used; false when it was already. `unuse`: nothing of the file arrived. */
  use: (key: string, seconds: number) => Promise<boolean>;
  unuse: (key: string) => Promise<void>;
  visitor: (remote: string | undefined, headers: IncomingMessage['headers']) => string | null;
  /** Where the request being served came from, for whoever is called while it is (identity/provider.ts `caller`). */
  callers: AsyncLocalStorage<string>;
  log: (event: string, fields?: Record<string, unknown>) => void;
}

const normal = (path: string): string => {
  const p = path.replace(/\/{2,}/g, '/');
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p;
};

export function createSiteServer(parts: SiteServerParts): Server {
  const { app, shell, links, stores, limiter, log } = parts;
  /** Requests being served, by place; uploads on their way, by account. */
  const serving = new Map<string, number>(), sending = new Map<string, number>();
  const enter = (m: Map<string, number>, k: string, most: number): boolean => {
    const n = m.get(k) ?? 0;
    if (n >= most) return false;
    m.set(k, n + 1);
    return true;
  };
  const leave = (m: Map<string, number>, k: string): void => {
    const n = (m.get(k) ?? 1) - 1;
    if (n > 0) m.set(k, n);
    else m.delete(k);
  };
  /** Ends a request whose body has not arrived when its time is over, whatever has been answered. */
  const clocks = new WeakMap<IncomingMessage, NodeJS.Timeout>();
  const within = (req: IncomingMessage, ms: number): void => {
    clearTimeout(clocks.get(req));
    clocks.set(req, setTimeout(() => {
      if (!req.complete) req.socket.destroy();
    }, ms).unref());
  };
  const own = securityHeaders({ https: parts.https }), share = securityHeaders({ https: parts.https, share: true });
  const takesGzip = (req: IncomingMessage): boolean => /\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''));

  const say = (res: ServerResponse, status: number, body: string, extra: Record<string, string> = {}): void => {
    res.writeHead(status, { ...own, 'content-type': TEXT, 'cache-control': 'no-store', ...extra });
    res.end(body);
  };

  /** An answer of the API, with the site's headers over its own as CloudFront puts them, and zipped when it is long. */
  async function sendApi(req: IncomingMessage, res: ServerResponse, out: HttpRes, headers: Record<string, string>): Promise<void> {
    let answer: HttpRes = { ...out, headers: { ...out.headers, ...headers } };
    if (answer.body && answer.body.length >= GZIP_MIN_BYTES && takesGzip(req)) {
      const bytes = await zipped(Buffer.from(answer.body, 'utf8'));
      answer = { ...answer, body: undefined, bytes, headers: { ...answer.headers, 'content-encoding': 'gzip', vary: 'Accept-Encoding' } };
    }
    sendNodeResponse(res, answer);
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string, visitor: string): Promise<void> {
    const headers = path.startsWith('/s/') ? share : own;
    if (!limiter.allowNow(visitor)) return sendApi(req, res, error(429, 'too_many_requests', 'The site is busy. Try again in a moment.', { headers: { 'retry-after': '1' } }), headers);
    let out: HttpRes;
    try {
      const asked = await fromNodeRequest(req);
      out = await parts.callers.run(visitor, () => app.handle({ ...asked, source: visitor }));
    } catch (e) {
      if (!(e instanceof HttpError)) log('error', { method: req.method, name: e instanceof Error ? e.name : 'unknown' });
      out = e instanceof HttpError ? error(e.status, e.code, e.message) : error(500, 'internal');
      // what is left of a body that was too long is not waited for
      res.setHeader('connection', 'close');
    }
    return sendApi(req, res, out, headers);
  }

  async function files(req: IncomingMessage, res: ServerResponse, path: string, query: Record<string, string>): Promise<void> {
    const link = links.read(req.method ?? 'GET', path, query);
    if (!link) return say(res, 403, 'This link does not work, or not any more.', { connection: 'close' });
    const store = stores[link.store];
    if (link.what === 'upload') {
      // what was agreed to when the link was made: this type, this many bytes, into quarantine
      const { contentType, contentLength, key } = link;
      const refuse = (why: string): void => say(res, 403, why, { connection: 'close' });
      if (!key.startsWith('uploads/quarantine/') || !UPLOAD_TYPES[contentType] || !Number.isInteger(contentLength) || contentLength < 1 || contentLength > MAX_UPLOAD_BYTES) return refuse('Refused');
      if ((req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== contentType) return refuse('Another type was announced');
      if (Number(req.headers['content-length']) !== contentLength) return refuse('Another size was announced');
      const who = await parts.uploader(key);
      if (who === null) return refuse('Refused');
      if (!enter(sending, who, UPLOADS_AT_ONCE)) return say(res, 429, 'Several files are on their way already: send this one after them.', { connection: 'close', 'retry-after': '5' });
      try {
        // one file for a link, once: a second would take the place of the first, or lie beside it, as often as somebody likes
        if ((await store.head(key)) || !(await parts.use(key, Math.ceil(Number(query.until) - Date.now() / 1000)))) return say(res, 409, 'This link has been used.', { connection: 'close' });
        within(req, UPLOAD_MS);
        // (Node reads no more than the length says, and a body that ends early is an error here: nothing is kept of it)
        await store.write(key, req, contentLength).catch(async (e: unknown) => {
          await parts.unuse(key);
          throw e;
        });
        return say(res, 200, '');
      } catch (e) {
        if (e instanceof HttpError) return say(res, e.status, e.message, { connection: 'close' });
        throw e;
      } finally {
        leave(sending, who);
      }
    }
    const there = await store.head(link.key);
    if (!there) return say(res, 404, 'Not found');
    const opens = OPENS.has(link.contentType);
    const attached = link.disposition !== null && /^attachment(?:;|$)/i.test(link.disposition);
    const type = opens || UPLOAD_TYPES[link.contentType] ? link.contentType : 'application/octet-stream';
    // (Node refuses a header with a line break in it; what else a name may hold was settled where the link was made)
    const disposition = opens || attached ? link.disposition : (link.disposition ?? 'inline').replace(/^[^;]*/, 'attachment');
    res.writeHead(200, {
      ...own,
      'content-type': type,
      'content-length': there.size,
      ...(disposition ? { 'content-disposition': disposition } : {}),
      'cache-control': link.cacheControl,
      'content-security-policy': FILE_POLICY,
      'cross-origin-resource-policy': 'same-origin',
      'referrer-policy': 'no-referrer',
    });
    if (req.method === 'HEAD') return void res.end();
    await pipeline(createReadStream(store.path(link.key)), res);
  }

  function sendShell(req: IncomingMessage, res: ServerResponse, f: ShellFile): void {
    const headers = { ...own, 'content-type': f.type, etag: f.etag, 'cache-control': 'public, max-age=300', vary: 'Accept-Encoding' };
    if (req.headers['if-none-match'] === f.etag) {
      res.writeHead(304, headers);
      return void res.end();
    }
    const zip = f.gzip !== undefined && takesGzip(req);
    const bytes = zip && f.gzip ? f.gzip : f.bytes;
    res.writeHead(200, { ...headers, 'content-length': bytes.length, ...(zip ? { 'content-encoding': 'gzip' } : {}) });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  }

  async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = req.url ?? '/', q = url.indexOf('?');
    const raw = q < 0 ? url : url.slice(0, q);
    if (!raw.startsWith('/')) return say(res, 400, 'Bad request');
    // the path as the router reads it, so that what is counted and what is answered are the same
    const path = normal(raw);
    const from = parts.visitor(req.socket.remoteAddress, req.headers);
    if (from === null) return say(res, 403, 'Forbidden', { connection: 'close' });
    // from here on a visitor is their place: every count is by that, further in too
    const visitor = placeOf(from);
    if (!enter(serving, visitor, AT_ONCE_FROM_ONE_PLACE)) return say(res, 429, 'Too many requests at once from your connection.', { connection: 'close', 'retry-after': '1' });
    // (until the answer is out and the whole of the request is in, or the connection is gone)
    let open = 2;
    const over = (): void => { if (--open === 0) leave(serving, visitor); };
    res.once('close', over);
    if (req.complete) over();
    else {
      let done = false;
      const arrived = (): void => { if (!done) { done = true; clearTimeout(clocks.get(req)); over(); } };
      req.once('end', arrived);
      req.once('close', arrived);
    }
    if (!limiter.allow(visitor, path)) return say(res, 429, BLOCK_WORDS, { 'retry-after': String(limiter.left()), [BLOCK_HEADER.toLowerCase()]: '1' });
    if (isApiPath(path)) return api(req, res, path, visitor);
    if (isFilePath(path)) return files(req, res, path, parseQuery(q < 0 ? '' : url.slice(q + 1)));
    if (req.method !== 'GET' && req.method !== 'HEAD') return say(res, 405, 'Method not allowed', { allow: 'GET, HEAD', connection: 'close' });
    if (path === '/health') return say(res, 200, 'ok');
    const as = servedAs(raw);
    if ('redirect' in as) return say(res, 301, '', { location: as.redirect });
    const f = 'page' in as ? shell[as.page] : await shell.file(path);
    return f ? sendShell(req, res, f) : say(res, 404, 'Not found');
  }

  // (`requestTimeout` is the longest there is, that of an upload; every other request has a clock of its own, `within`)
  const server = createServer({ requestTimeout: UPLOAD_MS, headersTimeout: HEADERS_MS, connectionsCheckingInterval: 1000, keepAliveTimeout: parts.behindProxy ? 65_000 : 10_000, maxHeaderSize: 32 * 1024 }, (req, res) => {
    within(req, BODY_MS);
    serve(req, res).catch((e: unknown) => {
      // a visitor who went away half-way is no fault of the site's
      if (!req.destroyed && !res.destroyed) log('error', { method: req.method, name: e instanceof Error ? e.name : 'unknown' });
      if (!res.headersSent) say(res, 500, 'Something went wrong. Please try again.', { connection: 'close' });
      else res.destroy();
    });
  });
  server.maxConnections = CONNECTIONS;
  // Without a proxy each connection is a visitor's own, and a connection that asks for nothing is counted as well. (With one they are all the
  // proxy's, and who holds them open is its business: docs/self-hosting.md.)
  const held = new Map<string, number>();
  if (!parts.behindProxy) server.on('connection', (socket) => {
    const place = placeOf(parts.visitor(socket.remoteAddress, {}) ?? '');
    if (!enter(held, place, CONNECTIONS_FROM_ONE_PLACE)) return void socket.destroy();
    socket.once('close', () => leave(held, place));
    // one that says nothing at all is not waited for either
    const silent = setTimeout(() => { if (socket.bytesRead === 0) socket.destroy(); }, HEADERS_MS).unref();
    socket.once('close', () => clearTimeout(silent));
  });
  return server;
}
