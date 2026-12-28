/**
 * The API's own address is outside the web firewall. The function answers only what CloudFront sent on, and refuses
 * the rest before it has looked at anything. Requests as API Gateway hands them over.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ApiGatewayV2Event } from '../src/http';
import { EDGE_KEY, behindTheDoor, makeApp } from './fixtures';

const request = (path: string, headers: Record<string, string> = {}, more: Partial<ApiGatewayV2Event> & { method?: string } = {}): ApiGatewayV2Event => {
  const { method = 'GET', ...rest } = more;
  return { rawPath: path, headers, requestContext: { http: { method, sourceIp: '198.51.100.9' } }, ...rest };
};
const REFUSED = { statusCode: 403, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }, body: 'Forbidden' };
const PATHS = ['/', '/api/health', '/api/me', '/api/auth/login', '/api/auth/refresh', '/mcp', '/oauth/register', '/oauth/token', '/.well-known/oauth-authorization-server', '/s/abc', '/robots.txt', '/nothing'];

describe('a request that did not come through the site', () => {
  it('gets one fixed refusal on every path, and nothing is built, read or asked for it', async () => {
    const t = makeApp();
    const door = behindTheDoor(t);
    const touched = [vi.spyOn(t.app, 'handle'), vi.spyOn(t.db, 'query'), vi.spyOn(t.db, 'execute'), vi.spyOn(t.kv, 'get'), vi.spyOn(t.kv, 'put')];
    for (const path of PATHS) for (const method of ['GET', 'POST', 'OPTIONS']) expect(await door.call(request(path, {}, { method }))).toEqual(REFUSED);
    // whatever it brings, and however the wrong value is written
    const session = { cookies: ['fh_id=abc'], body: '{"email":"bea@family.test"}' };
    for (const wrong of ['', ' ', 'guess', EDGE_KEY.slice(0, -1), `${EDGE_KEY}x`, EDGE_KEY.toUpperCase(), `${EDGE_KEY}, ${EDGE_KEY}`, 'x'.repeat(9000)]) expect(await door.call(request('/api/auth/login', { 'x-fh-edge': wrong, 'x-forwarded-for': '203.0.113.1' }, { method: 'POST', ...session })), wrong.slice(0, 30)).toEqual(REFUSED);
    expect(await door.call(request('/api/health', { 'x-edge': EDGE_KEY }))).toEqual(REFUSED);
    expect(await door.call({ rawPath: '/api/health', requestContext: { http: { method: 'GET' } } })).toEqual(REFUSED);
    // not even its body and cookies are looked at
    const shy = request('/api/me');
    for (const part of ['cookies', 'body', 'rawPath', 'rawQueryString'] as const) Object.defineProperty(shy, part, { get: () => { throw new Error(`${part} was read`); } });
    expect(await door.call(shy)).toEqual(REFUSED);
    for (const spy of touched) expect(spy).not.toHaveBeenCalled();
    expect(door.built()).toBe(0);
  });

  it('is written down once a minute at most, by a name and nothing else', async () => {
    const t = makeApp();
    const door = behindTheDoor(t);
    for (let i = 0; i < 50; i++) await door.call(request('/api/me', { 'x-fh-edge': 'a-guess', authorization: 'Bearer abc' }));
    expect(door.lines).toEqual(['{"event":"refused_at_own_address"}']);
    t.advance(59_999);
    await door.call(request('/api/me'));
    expect(door.lines).toHaveLength(1);
    t.advance(1);
    await door.call(request('/api/me'));
    expect(door.lines).toEqual(Array(2).fill('{"event":"refused_at_own_address"}'));
  });
});

describe('a request that came through the site', () => {
  it('is answered as ever, and the key is in no answer and no log line', async () => {
    const t = makeApp();
    const door = behindTheDoor(t);
    for (const name of ['x-fh-edge', 'X-FH-Edge']) expect(await door.call(request('/api/health', { [name]: EDGE_KEY }))).toMatchObject({ statusCode: 200, body: '{"ok":true}' });
    const said = [await door.call(request('/api/me', { 'x-fh-edge': EDGE_KEY })), await door.call(request('/nothing', { 'x-fh-edge': EDGE_KEY }))];
    expect(said.map((r) => r.statusCode)).toEqual([401, 404]);
    expect(door.built()).toBe(1);
    expect(JSON.stringify([said, door.lines, t.log])).not.toContain(EDGE_KEY);
    expect(door.lines).toEqual([]);
  });

  it('a function that was given no key refuses nobody', async () => {
    expect((await behindTheDoor(makeApp(), '').call(request('/api/health'))).statusCode).toBe(200);
  });
});

describe('the deployed handler', () => {
  it('takes the key from EDGE_KEY and refuses before it asks for anything else of its environment', async () => {
    vi.stubEnv('EDGE_KEY', EDGE_KEY);
    vi.resetModules();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const { handler } = await import('../src/handler');
      expect(await handler(request('/api/health'))).toEqual(REFUSED);
      // nothing else is configured here: one that may come in gets as far as finding that out
      expect((await handler(request('/api/health', { 'x-fh-edge': EDGE_KEY }))).statusCode).toBe(500);
      expect(log.mock.calls.flat()).toEqual(['{"event":"refused_at_own_address"}', '{"event":"fatal","name":"Error"}']);
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
