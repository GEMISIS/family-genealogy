/**
 * Which addresses are on the public internet, and a DNS lookup that gives no other: the guard of every
 * request this server makes to an address someone else chose (oauth/cimd.ts: the document an app names
 * itself by; aws/web-fetch.ts: a picture or a scan). Given to `https.request` as its `lookup`, the name is
 * resolved once, every address it resolves to is checked, and the connection goes to one of those very
 * addresses: there is no second resolution that could answer something else (DNS rebinding).
 *
 * Node asks `lookup` for names only. An address written as a number (`https://10.0.0.1/`) never comes here,
 * so whoever uses this refuses those itself.
 */
import type { LookupAddress } from 'node:dns';
import { BlockList, isIP } from 'node:net';

/** Names that are never on the public internet. */
export const PRIVATE_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home', '.corp', '.invalid', '.test', '.example', '.onion'];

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

/** Global unicast: every IPv6 address that is handed out on the internet is in here. */
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');

/**
 * `isPublicAddress`, and for IPv6 only global unicast as well: not the old site-local and IPv4-compatible
 * forms (`fec0::1`, `::127.0.0.1`) nor one with a zone. For a fetch that follows redirects.
 */
export function isGlobalAddress(address: string): boolean {
  if (address.includes('%') || !isPublicAddress(address)) return false;
  return isIP(address) === 4 || /^::ffff:/i.test(address) || global6.check(address, 'ipv6');
}

/** What a refused name fails with (the message of the request's error). */
export const ADDRESS_NOT_PUBLIC = 'address_not_public';

export type Resolver = (hostname: string, options: { all: true; family: number }, callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;
type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** A `lookup` for `https.request` that refuses a name unless every address it resolves to is `allowed`. */
export function publicLookup(resolve: Resolver, allowed: (address: string) => boolean): (hostname: string, options: unknown, callback: LookupCallback) => void {
  return (hostname, options, callback) => {
    const opts = typeof options === 'object' && options !== null ? (options as { all?: boolean; family?: number }) : {};
    resolve(hostname, { all: true, family: opts.family ?? 0 }, (err, addresses) => {
      if (err) return callback(err, '', 0);
      if (!addresses.length || !addresses.every((a) => allowed(a.address))) {
        const refused: NodeJS.ErrnoException = new Error(ADDRESS_NOT_PUBLIC);
        refused.code = 'ENOTFOUND';
        return callback(refused, '', 0);
      }
      if (opts.all) return callback(null, addresses);
      return callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

/**
 * An address a file may be fetched from, or why not: https on its default port, no user name or password, a
 * host name with a dot in it (never an address written as a number, in any of its spellings: `URL` turns
 * `0x7f.1` into `127.0.0.1` before it is looked at), not one of the private names. The fragment is dropped.
 */
export function publicFileUrl(address: string, base?: URL): URL | 'bad_url' | 'not_public' {
  if (address.length > 2000) return 'bad_url';
  let u: URL;
  try {
    u = new URL(address, base);
  } catch {
    return 'bad_url';
  }
  if (u.protocol !== 'https:' || u.port !== '' || u.username || u.password) return 'bad_url';
  const host = u.hostname.toLowerCase();
  if (host.startsWith('[') || isIP(host) !== 0) return isGlobalAddress(host.replace(/^\[|\]$/g, '')) ? 'bad_url' : 'not_public';
  if (host === 'localhost' || host === 'localhost.' || PRIVATE_HOST_SUFFIXES.some((s) => host.endsWith(s) || host.endsWith(`${s}.`))) return 'not_public';
  if (!host.includes('.') || host.endsWith('.')) return 'bad_url';
  u.hash = '';
  return u;
}
