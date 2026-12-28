/**
 * The network address behind a request, for allowances counted per address. The API is reached in two ways, and what
 * can be believed is different in each:
 *
 *  - Through the site: CloudFront adds a header to what it sends on (`x-fh-edge`, infra/lib/site.ts) whose value only
 *    the stack and this function know (it writes over whatever a viewer sent under that name). CloudFront also puts
 *    the viewer's address at the end of `X-Forwarded-For`, after anything the viewer wrote there, and API Gateway puts
 *    CloudFront's own address after that. So the viewer is the last entry that is not the gateway's peer.
 *  - At the API's own `execute-api` address, or with no such header or a wrong one: only the address the gateway itself
 *    saw (`requestContext.http.sourceIp`). Every header there is the caller's own invention.
 *
 * The second way is closed where the function has the key: handler.ts answers such a request before anything here is
 * asked. It is still told apart here for a function that was given no key.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { HttpReq } from '../http';

export const EDGE_HEADER = 'x-fh-edge';

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/**
 * Whether a request carries what CloudFront adds to everything it sends on. Compared as two digests in constant time, so
 * neither the length nor the beginning of a guess can be told from how long the answer took.
 */
export const fromTheSite = (shown: string | undefined, edgeKey: string): boolean => !!shown && timingSafeEqual(digest(shown), digest(edgeKey));

/** One line in the counters: an IPv4 address, or the /64 of an IPv6 one (the least a single home is given). */
export function network(address: string): string {
  const kind = isIP(address);
  if (kind === 4) return address;
  if (kind !== 6) return 'unknown';
  // (`URL` writes an address in its one short form, hexadecimal and lower case)
  const short = new URL(`http://[${address.replace(/%.*$/, '')}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(short);
  if (mapped) return [mapped[1], mapped[2]].map((h) => parseInt(h, 16)).flatMap((n) => [n >> 8, n & 255]).join('.');
  const [head, tail] = short.split('::').map((part) => (part ? part.split(':') : []));
  const groups = tail === undefined ? head : [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail];
  return `${groups.slice(0, 4).join(':')}::/64`;
}

/** Null when the request did not come over a network at all (tests, the local server). */
export function callerAddress(req: HttpReq, edgeKey: string | undefined): string | null {
  if (req.source === undefined) return null;
  if (edgeKey && fromTheSite(req.headers[EDGE_HEADER], edgeKey)) {
    const hops = (req.headers['x-forwarded-for'] ?? '').split(',').map((h) => h.trim()).filter(Boolean);
    if (hops[hops.length - 1] === req.source) hops.pop();
    const viewer = hops.pop();
    if (viewer) return network(viewer);
  }
  return network(req.source);
}
