/** Every answer says whether it may be kept: `no-store` unless a route says otherwise. A browser or anything between may keep an error that says nothing. */
import { expect, it } from 'vitest';
import { json } from '../src/http';
import { routes } from '../src/router';
import { Client, makeApp, signInAdmin } from './fixtures';

const NOT_STORED = /no-store/;
const cacheControl = (headers: Record<string, string>) => headers['cache-control'] ?? '(nothing)';

it('every route, to somebody and to nobody, whatever it answers', async () => {
  const t = makeApp({ extras: true });
  const clients = [new Client(t.app), await signInAdmin(t)];
  const said = new Map<string, string>();
  for (const c of clients) {
    for (const r of routes) {
      if (/logout|sign-out|refresh/.test(r.path)) continue;
      const res = await c.send(r.method, r.path.replace(/:[a-z]+/gi, 'nothing-here'), r.method === 'GET' ? undefined : {});
      said.set(`${r.method} ${r.path} ${res.status}`, cacheControl(res.headers));
    }
    for (const [method, path] of [['GET', '/api/nowhere'], ['PUT', '/api/me'], ['POST', '/robots.txt'], ['GET', '/nowhere'], ['GET', '/oauth/nowhere'], ['GET', '/.well-known/nothing'], ['GET', '/s/nothing'], ['GET', '/s/nothing/image'], ['PUT', '/s/nothing'], ['GET', '/mcp'], ['POST', '/mcp'], ['DELETE', '/mcp'], ['GET', '/oauth/authorize'], ['POST', '/oauth/authorize'], ['GET', '/oauth/connections'], ['POST', '/oauth/token']] as const) {
      const res = await c.send(method, path, method === 'GET' ? undefined : {});
      said.set(`${method} ${path} ${res.status}`, cacheControl(res.headers));
    }
    expect((await c.send('POST', '/api/me/tokens', {}, { csrf: false })).headers['cache-control']).toMatch(NOT_STORED);
  }
  expect([...said].filter(([, v]) => v === '(nothing)')).toEqual([]);
  // errors above all: none may be kept
  expect([...said].filter(([k, v]) => Number(k.slice(-3)) >= 400 && !NOT_STORED.test(v))).toEqual([]);
}, 60_000);

it('an answer made without the header gets it, one with its own keeps it, and so does what broke', async () => {
  const t = makeApp();
  const c = new Client(t.app);
  const health = routes.find((r) => r.path === '/api/health')!;
  const was = health.handler;
  const as = async (handler: () => Promise<unknown>) => {
    (health as { handler: unknown }).handler = handler;
    try {
      const r = await c.get('/api/health');
      return [r.status, r.headers['cache-control'], r.headers['x-other']];
    } finally {
      (health as { handler: unknown }).handler = was;
    }
  };
  expect(await as(async () => ({ status: 404, headers: { 'x-other': '1' } }))).toEqual([404, 'no-store', '1']);
  expect(await as(async () => ({ status: 204 }))).toEqual([204, 'no-store', undefined]);
  expect(await as(async () => json(200, {}, { headers: { 'cache-control': 'private, no-cache' } }))).toEqual([200, 'private, no-cache', undefined]);
  expect(await as(async () => { throw new Error('broken'); })).toEqual([500, 'no-store', undefined]);
});
