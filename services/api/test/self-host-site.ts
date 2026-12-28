/** Stands a whole self-hosted site up on a port of this machine, and talks to it as browsers do (self-host.test.ts, self-host-security.test.ts). */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect } from 'vitest';
import { totpNow } from '../src/core/totp';
import type { SiteConfig } from '../src/disk/config';
import { parseConfig } from '../src/disk/config';
import type { Site } from '../src/disk/site';
import { openSite } from '../src/disk/site';
import { MemoryWebFetcher } from '../src/memory/web';
import { testFolder } from './stores';

export const PASSWORD = 'Correct-Horse-9', GUS = 'gus@example.org', BEA = 'bea@example.org';

export const open: Site[] = [];
/** After each test. */
export async function closeSites(): Promise<void> {
  for (const s of open.splice(0)) await s.close();
}

/** The app's folder, as small as it can be. */
export function webFolder(): string {
  const web = testFolder();
  for (const d of ['dist', 'css', 'src', 'data', 'js']) mkdirSync(join(web, d));
  writeFileSync(join(web, 'index.html'), '<!doctype html><html><head><title>x</title><link rel="stylesheet" href="css/site.css"></head><body><script type="module" src="dist/main.js"></script></body></html>');
  writeFileSync(join(web, 'dist', 'main.js'), `console.log(1);${' '.repeat(3000)}`);
  writeFileSync(join(web, 'css', 'site.css'), 'body{}');
  for (const hidden of ['src/main.ts', 'data/people.json', 'build.ts', 'tsconfig.json', '.env', 'js/config.js']) writeFileSync(join(web, hidden), 'secret');
  return web;
}

export interface World {
  site: Site;
  config: SiteConfig;
  web: string;
  log: string[];
  url: string;
}
export async function start(folder: string, web = webFolder(), extra = ''): Promise<World> {
  const file = join(folder, 'site.conf');
  mkdirSync(folder, { recursive: true });
  try { statSync(file); } catch { writeFileSync(file, `SITE_ADDRESS=http://localhost:8080\nSITE_TITLE="Rowan family history"\n${extra}`); }
  const config = parseConfig(readFileSync(file, 'utf8'), file);
  const log: string[] = [];
  const site = await openSite(config, { web, log: (e, f) => log.push(`${e} ${JSON.stringify(f ?? {})}`), quiet: true, fetcher: new MemoryWebFetcher(new Map()) });
  open.push(site);
  await new Promise<void>((go) => site.server.listen(0, '127.0.0.1', () => go()));
  return { site, config, web, log, url: `http://127.0.0.1:${(site.server.address() as AddressInfo).port}` };
}
export async function stop(w: World): Promise<void> {
  await w.site.close();
  open.splice(open.indexOf(w.site), 1);
}

/** A browser of one's own: keeps its cookies, over real requests. */
export class Browser {
  readonly jar = new Map<string, string>();
  constructor(public url: string) {}
  async ask(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any; headers: Headers; text: string }> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const r = await fetch(this.url + path, { method, redirect: 'manual', headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(method === 'GET' ? {} : { 'x-fh': '1', origin: 'http://localhost:8080', 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    for (const c of r.headers.getSetCookie()) {
      const [pair, ...rest] = c.split('; '), at = pair.indexOf('=');
      if (rest.includes('Max-Age=0')) this.jar.delete(pair.slice(0, at));
      else this.jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    const text = await r.text();
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { parsed = undefined; }
    return { status: r.status, body: parsed, headers: r.headers, text };
  }
  get(path: string, headers?: Record<string, string>) { return this.ask('GET', path, undefined, headers); }
  post(path: string, body: unknown = {}) { return this.ask('POST', path, body); }
  async signIn(email: string, password: string): Promise<string> {
    expect((await this.post('/api/auth/login', { email, password })).body).toEqual({ next: 'setup', factors: ['totp'] });
    const { secret } = (await this.post('/api/auth/mfa/setup/totp')).body as { secret: string };
    const done = await this.post('/api/auth/mfa/setup/verify', { code: totpNow(secret, Date.now()) });
    expect([done.status, done.body.user?.email]).toEqual([200, email]);
    return secret;
  }
}

/** A site with its first administrator in, who has added themselves and a relative. */
export async function begun(folder = join(testFolder(), 'site')): Promise<World & { gus: Browser }> {
  const w = await start(folder);
  w.site.auth.makeUser({ email: GUS, password: PASSWORD, temporary: false, admin: true });
  const gus = new Browser(w.url);
  await gus.signIn(GUS, PASSWORD);
  expect((await gus.post('/api/setup/identity/add', { name: 'Gus Rowan', born: '1980' })).status).toBe(200);
  expect((await gus.post('/api/people', { name: 'Bea Linden', born: '1952', living: true, link: { relation: 'parent', personId: 'gus-rowan', kind: 'birth' } })).status).toBe(200);
  return { ...w, gus };
}
/** Sends a file the way the page does: asks for a place, and puts it there. */
export async function upload(b: Browser, bytes: Uint8Array, type = 'image/jpeg', change: (url: URL, init: RequestInit) => void = () => undefined) {
  const { body } = await b.post('/api/uploads', { name: 'a.jpg', type, size: bytes.length });
  const given = new URL(body.upload.url as string);
  const url = new URL(given.pathname + given.search, b.url), init: RequestInit = { method: 'PUT', headers: { 'content-type': type }, body: Buffer.from(bytes) };
  change(url, init);
  return { id: body.upload.id as string, r: await fetch(url, init), given };
}
export const here = (location: string | null): string => { const u = new URL(location ?? ''); return u.pathname + u.search; };
export const mcp = async (url: string, token: string) => (await fetch(`${url}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_people', arguments: { query: 'Rowan' } } }) })).text();
