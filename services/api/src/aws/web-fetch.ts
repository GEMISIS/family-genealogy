/**
 * The real `WebFetcher` (ports.ts): one GET of a file someone else named, from this function to the open web.
 *
 * What keeps it from being turned against anything of ours:
 *  - https on port 443 only, no user name or password, no address written as a number (`publicFileUrl`);
 *  - the name is resolved once, by the connection itself, and refused unless every address it resolves to is
 *    public; the connection goes to an address that was checked (`publicLookup`), and where it went is looked
 *    at once more before anything is sent;
 *  - a redirect is a new address, checked in the same way from the start; at most three are followed;
 *  - every request is a connection of its own with four headers of ours: no cookies, no credentials, no
 *    Referer, and a client name that says nothing about whose site this is;
 *  - what comes back is counted as it comes and dropped at `maxBytes`; one deadline holds for all of it,
 *    the resolving and the redirects included.
 *
 * The content type is passed on and believed by nobody: what a file is, its first bytes say (core/web-files.ts).
 */
import type { IncomingMessage, RequestOptions } from 'node:http';
import { lookup as dnsLookup } from 'node:dns';
import { request } from 'node:https';
import type { Resolver } from '../core/public-address';
import { ADDRESS_NOT_PUBLIC, isGlobalAddress, publicFileUrl, publicLookup } from '../core/public-address';
import type { WebFetchOptions, WebFetcher, WebFile } from '../ports';
import { WebFetchError } from '../ports';

export const MAX_REDIRECTS = 3;
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** Names no person, family or site. */
export const USER_AGENT = 'Mozilla/5.0 (compatible; document-fetch/1.0)';

/** What a test puts in place of the network: the resolver, and what opens a connection. */
export interface WebFetchParts {
  resolve: Resolver;
  open: (url: URL, options: RequestOptions, onResponse: (res: IncomingMessage) => void) => ReturnType<typeof request>;
}

type Hop = { file: WebFile } | { next: URL };

/** One request. `until`: when the whole exchange has to be over (`performance.now`). */
function hop(parts: WebFetchParts, url: URL, opts: WebFetchOptions, until: number): Promise<Hop> {
  return new Promise<Hop>((resolve, reject) => {
    let settled = false;
    const finish = (out: Hop | WebFetchError): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // whatever is still coming is not wanted
      req.destroy();
      if (out instanceof WebFetchError) reject(out);
      else resolve(out);
    };
    const req = parts.open(
      url,
      {
        method: 'GET',
        // no pool: no connection is shared with another request
        agent: false,
        lookup: publicLookup(parts.resolve, isGlobalAddress) as RequestOptions['lookup'],
        headers: { accept: opts.accept ?? '*/*', 'accept-encoding': 'identity', 'user-agent': USER_AGENT },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (REDIRECTS.has(status) && res.headers.location) {
          const next = publicFileUrl(res.headers.location, url);
          return finish(typeof next === 'string' ? new WebFetchError(next) : { next });
        }
        if (status !== 200) return finish(new WebFetchError('status', status));
        if (Number(res.headers['content-length']) > opts.maxBytes) return finish(new WebFetchError('too_large'));
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          if (settled) return;
          size += chunk.length;
          if (size > opts.maxBytes) return finish(new WebFetchError('too_large'));
          chunks.push(chunk);
        });
        res.on('error', () => finish(new WebFetchError('unreachable')));
        // closed before its end: half a file is no file
        res.on('close', () => finish(new WebFetchError('unreachable')));
        res.on('end', () => {
          if (!res.complete) return finish(new WebFetchError('unreachable'));
          const type = (res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
          finish({ file: { url: url.href, contentType: type || null, bytes: Buffer.concat(chunks, size) } });
        });
      },
    );
    const timer = setTimeout(() => finish(new WebFetchError('timeout')), Math.max(0, until - performance.now()));
    req.on('error', (e: Error) => finish(new WebFetchError(e.message === ADDRESS_NOT_PUBLIC ? 'not_public' : 'unreachable')));
    req.end();
  });
}

export function webFetcher(parts: WebFetchParts): WebFetcher {
  return {
    async get(address, opts) {
      const until = performance.now() + opts.timeoutMs;
      const first = publicFileUrl(address);
      if (typeof first === 'string') throw new WebFetchError(first);
      let url = first;
      for (let followed = 0; ; followed++) {
        const out = await hop(parts, url, opts, until);
        if ('file' in out) return out.file;
        if (followed === MAX_REDIRECTS) throw new WebFetchError('redirects');
        url = out.next;
      }
    },
  };
}

/** The connection as it was made, looked at before the request goes out on it: only ever to a public address. */
const openChecked: WebFetchParts['open'] = (url, options, onResponse) => {
  const req = request(url, options, onResponse);
  req.on('socket', (socket) => {
    socket.on('connect', () => {
      if (!isGlobalAddress(socket.remoteAddress ?? '')) req.destroy(new Error(ADDRESS_NOT_PUBLIC));
    });
  });
  return req;
};

export const createWebFetcher = (): WebFetcher => webFetcher({ resolve: dnsLookup as Resolver, open: openChecked });
