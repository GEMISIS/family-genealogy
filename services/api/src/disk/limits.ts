/**
 * Who is asking, and how often they may: what CloudFront, the web firewall and the API's throttle do on AWS, in this process.
 *
 * The visitor's address is the one at the other end of the connection. With a reverse proxy in front that is the proxy's, and
 * the visitor's is in a header; the header is believed only on a connection from an address the configuration names as
 * the proxy's. With a proxy configured nobody else is served at all (`null`): whoever reaches the port directly has gone
 * round the encryption, and could write any address into that header.
 *
 * The limits are those of the firewall (core/limits.ts): two for each address (an IPv6 one by its /56), and one for the API
 * as a whole. They are counted in memory: a restart begins anew.
 */
import type { IncomingHttpHeaders } from 'node:http';
import type { BlockList } from 'node:net';
import { isIP } from 'node:net';
import { network } from '../core/caller';
import { ANONYMOUS_LIMIT, ANONYMOUS_PATHS, GENERAL_LIMIT, RATE_WINDOW_SEC } from '../core/limits';
import type { SiteConfig } from './config';
import { addressList } from './config';

const plain = (address: string): string => address.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
const isIn = (list: BlockList, address: string): boolean => {
  const kind = isIP(address);
  return kind !== 0 && list.check(address, kind === 6 ? 'ipv6' : 'ipv4');
};

/**
 * One place, for whatever is counted by where it comes from: an IPv4 address, or the /56 of an IPv6 one. (On AWS it is a /64, the least a home
 * is given: core/caller.ts. Many are given 256 of those, and could count as 256 visitors.) It is written as an address, the first of
 * the place, so that whoever counts by address further in counts the same.
 */
export function placeOf(address: string): string {
  const net = network(address);
  if (!net.endsWith('::/64')) return net;
  const groups = net.slice(0, -'::/64'.length).split(':');
  while (groups.length < 4) groups.push('0');
  return `${groups.slice(0, 3).join(':')}:${(parseInt(groups[3], 16) & 0xff00).toString(16)}::`;
}

/** The visitor's address behind a connection, or null for one that is not to be served. */
export function visitorOf(proxy: SiteConfig['proxy']): (remote: string | undefined, headers: IncomingHttpHeaders) => string | null {
  const trusted = proxy ? addressList(proxy.from) : null;
  return (remote, headers) => {
    const peer = plain(remote ?? '');
    if (!isIP(peer)) return null;
    if (!proxy || !trusted) return peer;
    if (!isIn(trusted, peer)) return null;
    const sent = headers[proxy.header];
    // each proxy writes the address it saw at the end, after whatever the visitor had written: the last that is no proxy of ours
    const hops = (Array.isArray(sent) ? sent.join(',') : (sent ?? '')).split(',').map((h) => plain(h.trim().replace(/^\[(.*)\](?::\d+)?$/, '$1')));
    for (const hop of hops.reverse()) {
      if (!isIP(hop)) break;
      if (!isIn(trusted, hop)) return hop;
    }
    // nothing there to believe: the proxy itself, so that everybody it does not name shares one allowance
    return peer;
  };
}

const strictPaths = ANONYMOUS_PATHS.map((p) => p.replace(/\*$/, ''));
/** Whether a path, as the router reads it, is one of those that need no sign-in and cost something. */
export const isStrict = (path: string): boolean => strictPaths.some((p) => path.startsWith(p));

/**
 * The ceiling for the API as a whole is there for a crowd, so no few places may reach it: at the limit of core/limits.ts (just under
 * 12 a second) it takes `REQUESTS_PER_SECOND` / 12 of them (three dozen at the least it may be set to: config.ts), and what one may send in a moment is a tenth of what all may.
 */
const AT_ONCE_FACTOR = 6;
const PLACE_AT_ONCE = 300;
const PLACE_PER_SECOND = 50;

/** So many addresses are counted at once; beyond that the oldest counts go. */
const MOST_ADDRESSES = 50_000;

export class Limiter {
  private counts = new Map<string, { any: number; strict: number; tokens: number; filled: number }>();
  private window = -1;
  private tokens: number;
  private filled: number;

  /** `perSecond`: requests to the API from everybody together; six times as many may come at once. */
  constructor(private readonly perSecond: number, private readonly now: () => number = Date.now) {
    this.tokens = perSecond * AT_ONCE_FACTOR;
    this.filled = now();
  }

  private of(address: string): { any: number; strict: number; tokens: number; filled: number } {
    const who = placeOf(address);
    let c = this.counts.get(who);
    if (!c) {
      if (this.counts.size >= MOST_ADDRESSES) this.counts.delete(this.counts.keys().next().value as string);
      this.counts.set(who, (c = { any: 0, strict: 0, tokens: PLACE_AT_ONCE, filled: this.now() }));
    }
    return c;
  }

  /** Seconds until the window of the counts per address closes. */
  left(): number {
    return RATE_WINDOW_SEC - (Math.floor(this.now() / 1000) % RATE_WINDOW_SEC);
  }

  /** Counts a request; false when its address has had its share. */
  allow(address: string, path: string): boolean {
    const window = Math.floor(this.now() / 1000 / RATE_WINDOW_SEC);
    if (window !== this.window) {
      this.window = window;
      this.counts = new Map();
    }
    const c = this.of(address);
    c.any++;
    const strict = isStrict(path);
    if (strict) c.strict++;
    // (whoever has used up the strict share may go on reading: as with the firewall, that rule holds for its own paths)
    return c.any <= GENERAL_LIMIT && (!strict || c.strict <= ANONYMOUS_LIMIT);
  }

  /** One request to the API, out of what its place may have at once and what all of them share. */
  allowNow(address: string): boolean {
    const now = this.now(), c = this.of(address);
    c.tokens = Math.min(PLACE_AT_ONCE, c.tokens + (Math.max(0, now - c.filled) / 1000) * PLACE_PER_SECOND);
    c.filled = now;
    if (c.tokens < 1) return false;
    c.tokens--;
    return this.allowAnybody();
  }

  allowAnybody(): boolean {
    const now = this.now();
    this.tokens = Math.min(this.perSecond * AT_ONCE_FACTOR, this.tokens + (Math.max(0, now - this.filled) / 1000) * this.perSecond);
    this.filled = now;
    if (this.tokens < 1) return false;
    this.tokens--;
    return true;
  }
}
