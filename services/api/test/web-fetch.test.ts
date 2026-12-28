/**
 * Fetching a file from an address somebody else chose (core/web-fetch.ts, core/public-address.ts): which
 * addresses are refused, that the connection goes to the address that was checked, and what stops an answer
 * that is too long, too slow or sends the request somewhere else. No network: the names are resolved by the
 * test, and every connection that is let through ends at a server of its own on this machine.
 */
import { request as httpRequest, createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { WebFetchParts } from '../src/core/web-fetch';
import { MAX_REDIRECTS, USER_AGENT, createWebFetcher, webFetcher } from '../src/core/web-fetch';
import { isGlobalAddress, isPublicAddress, publicFileUrl } from '../src/core/public-address';
import { fileTypeOf, notAFile } from '../src/core/web-files';
import { MemoryWebFetcher } from '../src/memory/web';
import type { WebFetchOptions, WebFile } from '../src/ports';
import { WebFetchError } from '../src/ports';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const PUBLIC = '93.184.216.34';
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((done) => s.close(done));
  }
});

/** The internet of one test: what each name resolves to (each time it is asked, the next of `names`), and what every server answers. */
async function net(names: Record<string, string[] | string[][]>, handler: Handler = (_req, res) => res.end('ok')) {
  const seen: { host?: string; path?: string; headers: IncomingMessage['headers'] }[] = [];
  const server = createServer((req, res) => {
    seen.push({ host: req.headers.host, path: req.url, headers: req.headers });
    handler(req, res);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;
  const resolved: string[] = [];
  const connected: string[] = [];
  const parts: WebFetchParts = {
    resolve: (host, _options, callback) => {
      const nth = resolved.filter((h) => h === host).length;
      resolved.push(host);
      const all = names[host];
      if (!all) return callback(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }), []);
      const now = (Array.isArray(all[0]) ? (all as string[][])[Math.min(nth, all.length - 1)] : all) as string[];
      callback(null, now.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
    },
    // as https.request, but for where a connection that was allowed really goes
    open: (url, options, onResponse) => {
      const allowed = options.lookup as unknown as (host: string, o: object, cb: (err: Error | null, all: { address: string }[]) => void) => void;
      return httpRequest(
        {
          ...options,
          host: url.hostname,
          port,
          path: url.pathname + url.search,
          lookup: ((host: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) =>
            allowed(host, { ...o, all: true }, (err, all) => {
              if (err) return cb(err);
              connected.push(...all.map((a) => a.address));
              return o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4);
            })) as never,
        },
        onResponse,
      ) as never;
    },
  };
  const get = (url: string, opts: Partial<WebFetchOptions> = {}): Promise<WebFile> => webFetcher(parts).get(url, { maxBytes: 1000, timeoutMs: 2000, ...opts });
  return { get, seen, resolved, connected };
}
const code = (p: Promise<unknown>): Promise<string> => p.then(() => 'fetched', (e: unknown) => (e instanceof WebFetchError ? `${e.code}${e.status ? ` ${e.status}` : ''}` : `not a WebFetchError: ${String(e)}`));

const PRIVATE4 = ['0.0.0.0', '10.0.0.5', '100.64.0.1', '100.127.255.254', '127.0.0.1', '127.9.9.9', '169.254.169.254', '169.254.170.2', '172.16.0.1', '172.31.255.255', '192.0.0.8', '192.0.2.1', '192.88.99.1', '192.168.1.1', '198.18.0.1', '198.51.100.7', '203.0.113.9', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255'];
const PRIVATE6 = ['::', '::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '64:ff9b::7f00:1', '64:ff9b:1::1', '100::1', '2001::1', '2001:db8::1', '2002:7f00:1::', 'fc00::1', 'fd00:ec2::254', 'fe80::1', 'ff02::1'];
/** Refused here though the other fetch (oauth/cimd.ts) has no rule for them: no internet address looks like this. */
const ODD6 = ['::7f00:1', '::127.0.0.1', '::10.0.0.1', 'fec0::1', 'fe80::1%en0', '2606:4700:4700::1111%en0', '4000::1'];

describe('which addresses are public', () => {
  it('no private, loopback, link-local, shared, multicast or reserved one, in either family', () => {
    for (const a of [...PRIVATE4, ...PRIVATE6]) {
      expect(isPublicAddress(a), a).toBe(false);
      expect(isGlobalAddress(a), a).toBe(false);
    }
    for (const a of [...ODD6, '', 'localhost', '1.2.3', '08.8.8.8']) expect(isGlobalAddress(a), a).toBe(false);
    for (const a of ['93.184.216.34', '8.8.8.8', '100.63.255.255', '100.128.0.1', '172.15.0.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) expect(isGlobalAddress(a), a).toBe(true);
  });

  it('an address of a file is https on its own port, a name, and nobody\'s password', () => {
    const why = (u: string): string => { const x = publicFileUrl(u); return typeof x === 'string' ? x : x.href; };
    expect(why('https://files.example.org/a.jpg?x=1#part')).toBe('https://files.example.org/a.jpg?x=1');
    expect(why('https://files.example.org:443/a.jpg')).toBe('https://files.example.org/a.jpg');
    for (const u of ['http://files.example.org/a.jpg', 'ftp://files.example.org/a', 'file:///etc/passwd', 'data:image/png;base64,AAAA', 'javascript:alert(1)', 'https://files.example.org:8443/a.jpg', 'https://files.example.org:80/a.jpg', 'https://sam@files.example.org/a.jpg', 'https://sam:secret@files.example.org/a.jpg', 'https://:secret@files.example.org/', 'files.example.org/a.jpg', 'https://', '', 'https://intranet/a.jpg', 'https://files.example.org./a.jpg', 'https://8.8.8.8/a.jpg', `https://files.example.org/${'a'.repeat(2000)}`]) expect(why(u), u.slice(0, 60)).toBe('bad_url');
    // written as a number in any way: the name is never asked of a resolver, so it is refused here
    for (const u of ['https://127.0.0.1/', 'https://127.1/', 'https://2130706433/', 'https://0x7f000001/', 'https://0177.0.0.1/', 'https://127.0.0.1./', 'https://169.254.169.254/latest/meta-data/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://[::ffff:a9fe:a9fe]/', 'https://[fd00:ec2::254]/', 'https://[::7f00:1]/']) expect(why(u), u).toBe('not_public');
    for (const u of ['https://localhost/', 'https://LOCALHOST/', 'https://localhost./', 'https://db.internal/', 'https://printer.local/', 'https://api.localhost/', 'https://metadata.google.internal/', 'https://metadata.google.internal./']) expect(why(u), u).toBe('not_public');
  });
});

describe('fetching a file', () => {
  it('gives the bytes, the type the server said and where they came from, and says nothing of who asks', async () => {
    const n = await net({ 'files.example.org': [PUBLIC] }, (_req, res) => { res.setHeader('content-type', 'Image/JPEG; charset=x'); res.setHeader('set-cookie', 'a=1'); res.end(Buffer.from([0xff, 0xd8, 0xff])); });
    const file = await n.get('https://files.example.org/a.jpg?size=big#top', { accept: 'image/jpeg' });
    expect(file).toEqual({ url: 'https://files.example.org/a.jpg?size=big', contentType: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff]) });
    expect(n.seen).toHaveLength(1);
    expect(n.seen[0].path).toBe('/a.jpg?size=big');
    // these headers and no others
    expect(Object.keys(n.seen[0].headers).sort()).toEqual(['accept', 'accept-encoding', 'connection', 'host', 'user-agent']);
    expect(n.seen[0].headers).toMatchObject({ accept: 'image/jpeg', 'accept-encoding': 'identity', 'user-agent': USER_AGENT });
    expect(USER_AGENT).not.toMatch(/family|history|http|@/i);
  });

  it('refuses a name that resolves to anything that is not public, and one that resolves to both', async () => {
    for (const address of [...PRIVATE4, ...PRIVATE6, ...ODD6]) {
      const n = await net({ 'files.example.org': [address], 'mixed.example.org': [PUBLIC, address], 'first.example.org': [address, PUBLIC] });
      for (const host of ['files', 'mixed', 'first']) expect(await code(n.get(`https://${host}.example.org/a.jpg`)), `${host} ${address}`).toBe('not_public');
      expect(n.seen, address).toEqual([]);
      expect(n.connected, address).toEqual([]);
    }
  });

  it('resolves a name once and connects to what was checked: a second answer is never asked for', async () => {
    const n = await net({ 'rebind.example.org': [[PUBLIC], ['127.0.0.1']] });
    expect(await code(n.get('https://rebind.example.org/a.jpg'))).toBe('fetched');
    expect(n.resolved).toEqual(['rebind.example.org']);
    expect(n.connected).toEqual([PUBLIC]);
    // asked for once more it is looked at once more, and what it answers by then is refused
    expect(await code(n.get('https://rebind.example.org/a.jpg'))).toBe('not_public');
  });

  it('checks the address again each time a name is used', async () => {
    const n = await net({ 'rebind.example.org': [[PUBLIC], ['169.254.169.254']] }, (_req, res) => { res.writeHead(302, { location: '/again.jpg' }); res.end(); });
    expect(await code(n.get('https://rebind.example.org/a.jpg'))).toBe('not_public');
    expect(n.seen).toHaveLength(1);
  });

  it('refuses http, another port, a password and an address written as a number before anything is resolved', async () => {
    const n = await net({ 'files.example.org': [PUBLIC] });
    for (const [url, why] of [['http://files.example.org/a', 'bad_url'], ['https://files.example.org:8443/a', 'bad_url'], ['https://sam:secret@files.example.org/a', 'bad_url'], ['https://127.0.0.1/a', 'not_public'], ['https://[::1]/a', 'not_public'], ['https://localhost/a', 'not_public'], ['not an address', 'bad_url']]) expect(await code(n.get(url)), url).toBe(why);
    expect(n.resolved).toEqual([]);
  });

  it('follows a few redirects, each looked at like the first address', async () => {
    const to = (location: string): Handler => (req, res) => { if (req.url === '/a.jpg') { res.writeHead(302, { location, 'set-cookie': 'session=1' }); res.end(); } else res.end('moved here'); };
    const names = { 'files.example.org': [PUBLIC], 'cdn.example.org': ['151.101.1.1'], 'inside.example.org': ['10.0.0.7'] };
    const moved = await net(names, to('https://cdn.example.org/b.jpg'));
    const file = await moved.get('https://files.example.org/a.jpg');
    expect([file.url, Buffer.from(file.bytes).toString()]).toEqual(['https://cdn.example.org/b.jpg', 'moved here']);
    expect(moved.connected).toEqual([PUBLIC, '151.101.1.1']);
    // nothing is carried from one to the next
    expect(moved.seen[1].headers).not.toHaveProperty('cookie');
    expect(moved.seen[1].headers).not.toHaveProperty('referer');
    expect((await (await net(names, to('/c.jpg'))).get('https://files.example.org/a.jpg')).url).toBe('https://files.example.org/c.jpg');
    for (const [location, why] of [
      ['https://inside.example.org/b.jpg', 'not_public'], ['https://169.254.169.254/latest/meta-data/', 'not_public'], ['https://[::1]/', 'not_public'], ['//127.0.0.1/', 'not_public'], ['https://localhost/', 'not_public'],
      ['http://cdn.example.org/b.jpg', 'bad_url'], ['https://cdn.example.org:8443/b.jpg', 'bad_url'], ['https://sam:secret@cdn.example.org/b.jpg', 'bad_url'], ['file:///etc/passwd', 'bad_url'],
    ]) {
      const n = await net(names, to(location));
      expect(await code(n.get('https://files.example.org/a.jpg')), location).toBe(why);
      expect(n.seen, location).toHaveLength(1);
    }
  });

  it('gives up after three redirects', async () => {
    const chain = (length: number): Handler => (req, res) => { const i = Number(req.url?.slice(1)); if (i < length) { res.writeHead(301, { location: `/${i + 1}` }); res.end(); } else res.end('at last'); };
    const three = await net({ 'files.example.org': [PUBLIC] }, chain(MAX_REDIRECTS));
    expect((await three.get('https://files.example.org/0')).url).toBe('https://files.example.org/3');
    const loop = await net({ 'files.example.org': [PUBLIC] }, chain(99));
    expect(await code(loop.get('https://files.example.org/0'))).toBe('redirects');
    expect(loop.seen).toHaveLength(MAX_REDIRECTS + 1);
  });

  it('stops at the largest size, whether the server says how long the file is or not', async () => {
    const names = { 'files.example.org': [PUBLIC] };
    let sent = 0;
    const says = await net(names, (_req, res) => { res.writeHead(200, { 'content-length': '5000' }); res.write('x'); });
    expect(await code(says.get('https://files.example.org/a'))).toBe('too_large');
    const endless = await net(names, (_req, res) => { const more = (): void => { if (res.destroyed) return; sent += 400; res.write('x'.repeat(400), () => setImmediate(more)); }; more(); });
    expect(await code(endless.get('https://files.example.org/a'))).toBe('too_large');
    expect(sent).toBeLessThan(5_000_000);
    const exact = await net(names, (_req, res) => res.end('x'.repeat(1000)));
    expect((await exact.get('https://files.example.org/a')).bytes).toHaveLength(1000);
    // a header that lies about it changes nothing
    const lies = await net(names, (_req, res) => { res.writeHead(200, { 'transfer-encoding': 'chunked' }); res.end('x'.repeat(1001)); });
    expect(await code(lies.get('https://files.example.org/a'))).toBe('too_large');
  });

  it('has one deadline for all of it: the name, the redirects, the headers and a file that trickles in', async () => {
    const names = { 'files.example.org': [PUBLIC] };
    const silent = await net(names, () => undefined);
    const trickle = await net(names, (_req, res) => { const t = setInterval(() => res.write('x'), 20); res.on('close', () => clearInterval(t)); });
    const slowHops = await net(names, (req, res) => { setTimeout(() => { res.writeHead(302, { location: `${req.url}x` }); res.end(); }, 70); });
    for (const n of [silent, trickle, slowHops]) {
      const from = performance.now();
      expect(await code(n.get('https://files.example.org/a', { timeoutMs: 150 }))).toBe('timeout');
      expect(performance.now() - from).toBeLessThan(1000);
    }
    const unresolved = webFetcher({ resolve: () => undefined, open: ((url: URL, options: object, cb: never) => httpRequest({ ...options, host: url.hostname }, cb)) as never });
    expect(await code(unresolved.get('https://files.example.org/a', { maxBytes: 10, timeoutMs: 50 }))).toBe('timeout');
  });

  it('takes a whole 200 and nothing else', async () => {
    const names = { 'files.example.org': [PUBLIC] };
    for (const status of [204, 206, 304, 400, 403, 404, 500]) expect(await code((await net(names, (_req, res) => { res.writeHead(status); res.end(); })).get('https://files.example.org/a'))).toBe(`status ${status}`);
    expect(await code((await net(names, (_req, res) => { res.writeHead(302); res.end(); })).get('https://files.example.org/a'))).toBe('status 302');
    // broken off half way
    expect(await code((await net(names, (_req, res) => { res.writeHead(200, { 'content-length': '100' }); res.write('half'); setTimeout(() => res.destroy(), 20); })).get('https://files.example.org/a'))).toBe('unreachable');
    expect(await code((await net(names, (req) => req.socket.destroy())).get('https://files.example.org/a'))).toBe('unreachable');
    expect(await code((await net({})).get('https://nowhere.example.org/a'))).toBe('unreachable');
  });

  it('the one that is deployed holds to the same rules (nothing here needs the network)', async () => {
    const real = createWebFetcher();
    for (const [url, why] of [['https://127.0.0.1/', 'not_public'], ['https://localhost/', 'not_public'], ['http://files.example.org/', 'bad_url']]) expect(await code(real.get(url, { maxBytes: 10, timeoutMs: 500 })), url).toBe(why);
  });
});

describe('the fetcher of tests and of the local server', () => {
  it('answers from its map, and refuses the same addresses', async () => {
    const web = new MemoryWebFetcher(new Map<string, Uint8Array | 'timeout'>([['https://files.example.org/a.jpg', new Uint8Array(20)], ['https://slow.example.org/', 'timeout']]));
    expect((await web.get('https://files.example.org/a.jpg', { maxBytes: 20, timeoutMs: 1 })).bytes).toHaveLength(20);
    expect(await code(web.get('https://files.example.org/a.jpg', { maxBytes: 19, timeoutMs: 1 }))).toBe('too_large');
    expect(await code(web.get('https://slow.example.org/', { maxBytes: 19, timeoutMs: 1 }))).toBe('timeout');
    expect(await code(web.get('https://files.example.org/b.jpg', { maxBytes: 19, timeoutMs: 1 }))).toBe('status 404');
    expect(await code(web.get('https://10.0.0.1/b.jpg', { maxBytes: 19, timeoutMs: 1 }))).toBe('not_public');
  });
});

describe('what a file is', () => {
  it('is read from its first bytes', () => {
    const type = (hex: string) => fileTypeOf(Buffer.from(hex, 'hex'));
    expect([type('ffd8ffe000104a46'), type('89504e470d0a1a0a00'), type('49492a0008000000'), type('4d4d002a00000008'), type('255044462d312e37')]).toEqual(['image/jpeg', 'image/png', 'image/tiff', 'image/tiff', 'application/pdf']);
    for (const hex of ['', 'ff', 'ffd8', Buffer.from('GIF89a').toString('hex'), '524946460000000057454250', '0000001866747970', '504b0304', '49492b00']) expect(type(hex), hex).toBeNull();
    // a PDF is not looked for further in: what begins as a page is a page
    expect(fileTypeOf(Buffer.from('<html>%PDF-1.7'))).toBeNull();
  });

  it('and what it is instead is said', () => {
    const say = (text: string, scan = false) => notAFile(Buffer.from(text, 'latin1'), scan);
    for (const page of ['<!DOCTYPE html><html>', '\n  <html lang="en">', '\u00ef\u00bb\u00bf<!doctype html>', '<!-- x --><html>']) expect(say(page)).toBe('the address answered with a web page, not a picture: give the address of the image file itself.');
    expect(say('<html>', true)).toBe('the address answered with a web page, not a scan: give the address of the file itself.');
    expect(say('<?xml version="1.0"?><svg xmlns="x"><script/></svg>')).toContain('SVG drawing, which is not taken');
    expect(say('RIFF1234WEBPVP8')).toContain('Many sites offer the same picture as a JPEG');
    expect(say('GIF89a')).toContain('GIF');
    expect(say('PK\u0003\u0004')).toContain('is not a JPEG, PNG or TIFF file');
  });
});
