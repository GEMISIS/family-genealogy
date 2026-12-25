/* Asking a web server for a page, the way the link checker and the archive have always asked.

   These tools were written around `curl -L -m <seconds> -w '%{http_code} %{content_type}'`, and what they
   record (a status per link, a file per source) depends on a few of curl's habits. `request` keeps them with
   fetch:
   - the status reported is the LAST answer received: if a redirect leads to a host that does not answer,
     the 3xx is reported, not a failure; 0 only when no answer ever came;
   - one time limit covers everything (every redirect and the whole body), and what had arrived when it ran
     out stays in the file;
   - redirects are followed by hand, up to 50 (fetch stops at 20 and then reports nothing);
   - the body is written as served (no compression is asked for);
   - a body announced as larger than the limit is not downloaded at all; one that turns out larger is cut at
     the limit.
   Nothing here opens or runs what it downloads. */
import fs from 'node:fs';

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
}

const MAX_REDIRECTS = 50;

export async function request(url: string, options: RequestOptions): Promise<Answer> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), options.seconds * 1000);
  const answer: Answer = { code: 0, ctype: '' };
  try {
    let next = url;
    for (let hop = 0; ; hop++) {
      const res = await fetch(next, {
        redirect: 'manual',
        signal: stop.signal,
        headers: { 'User-Agent': UA, Accept: '*/*', 'Accept-Encoding': 'identity', ...options.headers },
      });
      answer.code = res.status;
      answer.ctype = res.headers.get('content-type') ?? '';
      const location = res.headers.get('location');
      if (options.follow !== false && res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel();
        if (hop >= MAX_REDIRECTS) break;
        next = new URL(location, next).href;
        continue;
      }
      if (options.into && res.status === 200 && res.body) await save(res, options.into, options.maxBytes);
      else await res.body?.cancel();
      break;
    }
  } catch {
    // no answer, a broken connection or out of time: `answer` holds what was known when it happened
  } finally {
    clearTimeout(timer);
  }
  return answer;
}

async function save(res: Response, file: string, maxBytes?: number): Promise<void> {
  const announced = Number(res.headers.get('content-length') ?? NaN);
  if (maxBytes !== undefined && announced > maxBytes) {
    await res.body?.cancel();
    return;
  }
  const fd = fs.openSync(file, 'w');
  try {
    let size = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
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
