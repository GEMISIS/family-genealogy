/**
 * App registrations are open to the internet. How many one address may make, which address that is (behind CloudFront
 * and at the API's own address), and who makes room when the table is full. Requests as API Gateway hands them over.
 */
import { describe, expect, it } from 'vitest';
import { callerAddress } from '../src/core/caller';
import { fromApiGatewayV2 } from '../src/http';
import { KEPT_PER_ADDRESS, MAX_CLIENTS, REGISTRATIONS_PER_DAY, REGISTRATIONS_PER_HOUR } from '../src/oauth/common';
import type { TestApp } from './fixtures';
import { EDGE_KEY, makeApp } from './fixtures';

const EDGE = '203.0.113.200';
const event = (sourceIp: string, headers: Record<string, string>) => ({
  rawPath: '/oauth/register',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify({ redirect_uris: ['https://client.example/callback'], client_name: 'Helper' }),
  requestContext: { http: { method: 'POST', sourceIp } },
});
/** Through the site: CloudFront puts the viewer at the end of what they sent, the gateway puts CloudFront after it. */
const viaSite = (viewer: string, sent = '') => event(EDGE, { 'x-fh-edge': EDGE_KEY, 'x-forwarded-for': `${sent ? `${sent}, ` : ''}${viewer}, ${EDGE}` });
/** At the API's own address, with whatever headers the caller likes. */
const direct = (caller: string, headers: Record<string, string> = {}) => event(caller, { 'x-forwarded-for': `${headers['x-forwarded-for'] ? `${headers['x-forwarded-for']}, ` : ''}${caller}`, ...Object.fromEntries(Object.entries(headers).filter(([k]) => k !== 'x-forwarded-for')) });
const send = async (t: TestApp, e: ReturnType<typeof event>) => {
  const r = await t.app.handle(fromApiGatewayV2(e));
  return { status: r.status, headers: r.headers ?? {}, id: (JSON.parse(r.body ?? '{}') as { client_id?: string }).client_id };
};
const clients = (t: TestApp) => t.kv.queryIndex<{ pk: string; sk: string; clientId: string }>('OAUTHCLIENT', { limit: 1000 });

describe('the address behind a request', () => {
  const of = (e: ReturnType<typeof event>) => callerAddress(fromApiGatewayV2(e), EDGE_KEY);
  it('through the site: the one CloudFront saw, whatever the viewer wrote before it', () => {
    expect(of(viaSite('198.51.100.7'))).toBe('198.51.100.7');
    expect(of(viaSite('198.51.100.7', '192.0.2.1, 192.0.2.2'))).toBe('198.51.100.7');
    expect(of(viaSite('2001:db8:1:2:3:4:5:6'))).toBe('2001:db8:1:2::/64');
    expect(of(viaSite('2001:DB8:1:2::9'))).toBe('2001:db8:1:2::/64');
    expect(of(viaSite('::ffff:198.51.100.7'))).toBe('198.51.100.7');
  });
  it('at the API\'s own address: the one the gateway saw, and no header changes it', () => {
    expect(of(direct('198.51.100.9'))).toBe('198.51.100.9');
    for (const headers of [{ 'x-forwarded-for': '192.0.2.1' }, { 'x-fh-edge': 'guess', 'x-forwarded-for': '192.0.2.1' }, { 'x-fh-edge': '' }, { 'cloudfront-viewer-address': '192.0.2.1:443' }, { 'x-real-ip': '192.0.2.1' }] as Record<string, string>[]) expect(of(direct('198.51.100.9', headers))).toBe('198.51.100.9');
    // a deployment that was given no key believes nobody
    expect(callerAddress(fromApiGatewayV2(viaSite('198.51.100.7')), undefined)).toBe(EDGE);
  });
});

describe('registrations from one address', () => {
  it('so many an hour and so many a day, and then a refusal that says when to come back; other addresses go on', async () => {
    const t = makeApp();
    let made = 0;
    for (let i = 0; i < REGISTRATIONS_PER_HOUR + 5; i++) if ((await send(t, viaSite('198.51.100.7', `192.0.2.${i}`))).status === 201) made++;
    expect(made).toBe(REGISTRATIONS_PER_HOUR);
    const no = await send(t, viaSite('198.51.100.7'));
    expect(no.status).toBe(429);
    expect(Number(no.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(no.headers['retry-after'])).toBeLessThanOrEqual(3600);
    expect((await send(t, viaSite('198.51.100.8'))).status).toBe(201);
    // at the other door it is counted by what the gateway saw
    let there = 0;
    for (let i = 0; i < REGISTRATIONS_PER_HOUR + 5; i++) if ((await send(t, direct('198.51.100.9', { 'x-forwarded-for': `192.0.2.${i}` }))).status === 201) there++;
    expect(there).toBe(REGISTRATIONS_PER_HOUR);
    for (let h = 0; h < 8; h++) {
      t.advance(3600_000);
      for (let i = 0; i < REGISTRATIONS_PER_HOUR; i++) if ((await send(t, viaSite('198.51.100.7'))).status === 201) made++;
    }
    expect(made).toBe(REGISTRATIONS_PER_DAY);
    // no address is written down
    expect(JSON.stringify([await clients(t), t.log])).not.toContain('198.51.100');
  });

  it('a table filled by a few addresses has room for everybody else', async () => {
    const t = makeApp();
    // the app a relative is connecting right now, and an old one of somebody's
    const mine = (await send(t, viaSite('198.51.100.1'))).id;
    for (let a = 0; (await clients(t)).length < MAX_CLIENTS; a++) for (let i = 0; i < REGISTRATIONS_PER_HOUR && (await clients(t)).length < MAX_CLIENTS; i++) { t.advance(1); await send(t, direct(`192.0.2.${a}`)); }
    t.advance(1000);
    const before = (await clients(t)).map((c) => c.clientId);
    const next = await send(t, viaSite('198.51.100.2'));
    expect(next.status).toBe(201);
    const after = new Set((await clients(t)).map((c) => c.clientId));
    expect(after.size).toBe(MAX_CLIENTS);
    expect(after.has(mine as string)).toBe(true);
    // what went is the youngest of an address that holds more than its share
    const gone = before.filter((id) => !after.has(id));
    expect(gone).toHaveLength(1);
    expect(before.indexOf(gone[0])).toBeGreaterThan(KEPT_PER_ADDRESS);
  });
});
