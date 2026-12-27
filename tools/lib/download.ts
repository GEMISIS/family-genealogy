/* Asking a web server for a page, the way the link checker and the archive have always asked.

   These tools were written around `curl -L -m <seconds> -w '%{http_code} %{content_type}'`, and what they
   record (a status per link, a file per source) depends on a few of curl's habits. `request` keeps them:
   - the status reported is the LAST answer received: if a redirect leads to a host that does not answer,
     the 3xx is reported, not a failure; 0 only when no answer ever came;
   - one time limit covers everything (every redirect and the whole body), and what had arrived when it ran
     out stays in the file;
   - redirects are followed by hand, up to 50 (fetch stops at 20 and then reports nothing);
   - the body is written as served (no compression is asked for; a server that compresses anyway is unpacked);
   - a body announced as larger than the limit is not downloaded at all; one that turns out larger is cut at
     the limit.
   The address is one somebody cited, and a server may send us on anywhere: every hop, the first included, must
   be on the public internet (the rule the server itself fetches by), so that nothing on the operator's own
   machine or network ends up saved as a source. Plain http is allowed. `node:http` and not `fetch`, because
   only there can the address a name resolves to be checked as the connection is made.
   Nothing here opens or runs what it downloads. */
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import { pipeline } from 'node:stream';
import type { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { isGlobalAddress, publicLookup } from '../../services/api/src/core/public-address.ts';

export const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

export interface Answer {
  /** HTTP status of the last answer, 0 when there was none. */
  code: number;
  /** Its Content-Type, as sent ("text/html; charset=utf-8"), or ''. */
  ctype: string;
}

export interface RequestOptions {
  /** Time limit for the whole exchange. */
  seconds: number;
  headers?: Record<string, string>;
  /** Follow redirects (default true). */
  follow?: boolean;
  /** Write the body of a 200 answer to this file. Without it the body is not read. */
  into?: string;
  /** Largest body to keep, in bytes. */
  maxBytes?: number;
  /** One origin that need not be public: the stand-in the operator names to try a tool (FH_WAYBACK_STUB). */
  trusted?: string;
}

const MAX_REDIRECTS = 50;

const addressOf = (url: URL): string => url.hostname.replace(/^\[|\]$/g, '');

/** One GET, giving the answer's head. Fails when the address is not public or nothing answers. */
function send(url: URL, headers: Record<string, string>, signal: AbortSignal, trusted?: string): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const own = trusted !== undefined && url.origin === new URL(trusted).origin;
    const host = addressOf(url);
    // (an address written as a number is never looked up, so it is judged here)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || (!own && isIP(host) && !isGlobalAddress(host))) throw new Error('not a public web address');
    const lookup = own ? undefined : (publicLookup(dns.lookup, isGlobalAddress) as unknown as LookupFunction);
    // a connection of its own each time: one kept from before would skip the lookup
    const req = (url.protocol === 'https:' ? https : http).request(url, { headers, signal, agent: false, lookup }, resolve);
    req.on('error', reject);
    req.end();
  });
}

/** Whether every address a web address's host has is a public one: asked before a browser is sent there. */
export async function isPublicWebAddress(address: string): Promise<boolean> {
  try {
    const url = new URL(address), host = addressOf(url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const found = isIP(host) ? [host] : (await dns.promises.lookup(host, { all: true })).map((a) => a.address);
    return found.length > 0 && found.every(isGlobalAddress);
  } catch {
    return false;
  }
}

export async function request(url: string, options: RequestOptions): Promise<Answer> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), options.seconds * 1000);
  const answer: Answer = { code: 0, ctype: '' };
  try {
    let next = new URL(url);
    for (let hop = 0; ; hop++) {
      const res = await send(next, { 'User-Agent': UA, Accept: '*/*', 'Accept-Encoding': 'identity', ...options.headers }, stop.signal, options.trusted);
      res.on('error', () => {});   // whoever reads the body is told as well
      const code = res.statusCode ?? 0;
      answer.code = code;
      answer.ctype = res.headers['content-type'] ?? '';
      const location = res.headers.location;
      if (options.follow !== false && code >= 300 && code < 400 && location) {
        res.destroy();
        if (hop >= MAX_REDIRECTS) break;
        // a header is read byte by byte: an address sent in UTF-8 is put back together
        next = new URL(/[\x80-\xff]/.test(location) ? Buffer.from(location, 'latin1').toString('utf8') : location, next);
        continue;
      }
      if (options.into && code === 200) await save(res, options.into, options.maxBytes);
      res.destroy();
      break;
    }
  } catch {
    // no answer, a refused address, a broken connection or out of time: `answer` holds what was known when it happened
  } finally {
    clearTimeout(timer);
  }
  return answer;
}

const UNPACK: Record<string, () => zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress> = { gzip: zlib.createGunzip, 'x-gzip': zlib.createGunzip, deflate: zlib.createInflate, br: zlib.createBrotliDecompress };

async function save(res: http.IncomingMessage, file: string, maxBytes?: number): Promise<void> {
  const announced = Number(res.headers['content-length'] ?? NaN);
  if (maxBytes !== undefined && announced > maxBytes) return;
  const unpack = UNPACK[(res.headers['content-encoding'] ?? '').toLowerCase()];
  const body: Readable = unpack ? pipeline(res, unpack(), () => {}) : res;
  const fd = fs.openSync(file, 'w');
  try {
    let size = 0;
    for await (const chunk of body as AsyncIterable<Buffer>) {
      if (maxBytes !== undefined && size + chunk.length > maxBytes) {
        fs.writeSync(fd, chunk.subarray(0, maxBytes - size));
        break;   // leaving the loop cancels the rest of the body
      }
      fs.writeSync(fd, chunk);
      size += chunk.length;
    }
  } finally {
    fs.closeSync(fd);
  }
}

/** The body of one answer as text, whatever its status; redirects are not followed. Throws when there is no answer in time. */
export async function getText(url: string, seconds: number): Promise<string> {
  const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(seconds * 1000), headers: { Accept: '*/*' } });
  return res.text();
}

/** A value for a query string, encoded as a form field: letters, digits and - . _ ~ as they are, a space as "+", the rest as %xx. */
export const queryValue = (s: string): string =>
  encodeURIComponent(s).replace(/[!'()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16)).replace(/%20/g, '+').replace(/%[0-9A-F]{2}/g, (x) => x.toLowerCase());

/** "text/html; charset=utf-8" -> "text/html". */
export const mediaType = (ctype: string): string => ctype.split(';')[0]!.trim().toLowerCase();

/** `fn` over every item, at most `width` at a time, giving the results in the order of the items as each
    becomes ready (so the caller can record result 1 while item 30 is still being fetched). */
export async function* inOrder<T, R>(items: readonly T[], width: number, fn: (item: T) => Promise<R>): AsyncGenerator<R> {
  const results: Promise<R>[] = [];
  const settle: { resolve: (r: R) => void; reject: (e: unknown) => void }[] = [];
  for (let i = 0; i < items.length; i++) {
    results.push(new Promise<R>((resolve, reject) => settle.push({ resolve, reject })));
    results[i]!.catch(() => {});   // reported when its turn comes, below
  }
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < items.length; i = next++) {
      try {
        settle[i]!.resolve(await fn(items[i]!));
      } catch (e) {
        settle[i]!.reject(e);
      }
    }
  };
  for (let w = 0; w < Math.min(width, items.length); w++) void worker();
  for (const result of results) yield await result;
}

export const sleep = (seconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/** Today as YYYY-MM-DD, local time. */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The path of a URL as these tools have always cut it out: no query, no fragment, no ";params" on the last segment. */
export function urlPath(url: string): string {
  let rest = url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:/, '');
  if (rest.startsWith('//')) {
    const end = rest.slice(2).search(/[/?#]/);
    rest = end < 0 ? '' : rest.slice(2 + end);
  }
  const hash = rest.indexOf('#');
  if (hash >= 0) rest = rest.slice(0, hash);
  const query = rest.indexOf('?');
  if (query >= 0) rest = rest.slice(0, query);
  const params = rest.indexOf(';', Math.max(rest.lastIndexOf('/'), 0));
  return params >= 0 ? rest.slice(0, params) : rest;
}

/** The host part of a URL as written (with any port): "https://www.example.org:8080/a" -> "www.example.org:8080". */
export function urlHost(url: string): string {
  const rest = url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:/, '');
  if (!rest.startsWith('//')) return '';
  const end = rest.slice(2).search(/[/?#]/);
  return end < 0 ? rest.slice(2) : rest.slice(2, 2 + end);
}

/** ("a/b.tar.gz") -> ["a/b.tar", ".gz"]; a name that only starts with dots has no extension. */
export function splitExt(p: string): [string, string] {
  const sep = p.lastIndexOf('/'), dot = p.lastIndexOf('.');
  if (dot > sep) {
    for (let i = sep + 1; i < dot; i++) if (p[i] !== '.') return [p.slice(0, dot), p.slice(dot)];
  }
  return [p, ''];
}
