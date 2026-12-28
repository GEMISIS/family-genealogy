/** The settings of a self-hosted site, and who is asking it for something: what may start, what may not, and whose word on an address is believed. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ANONYMOUS_LIMIT, ANONYMOUS_PATHS, GENERAL_LIMIT, RATE_WINDOW_SEC } from '../src/core/limits';
import { ConfigError, parseConfig } from '../src/disk/config';
import { Limiter, isStrict, placeOf, visitorOf } from '../src/disk/limits';

const parse = (lines: Record<string, string>) => parseConfig(Object.entries(lines).map(([k, v]) => `${k}=${v}`).join('\n'), '/srv/family/site.conf');
const faults = (lines: Record<string, string>): string => {
  try {
    parse(lines);
    return '';
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return e.faults.join('\n');
  }
};
const HTTPS = { SITE_ADDRESS: 'https://family.example.org', PROXY_ADDRESSES: '127.0.0.1, ::1' };

describe('site.conf', () => {
  it('the example in the repository starts a site on this machine only', () => {
    const text = readFileSync(join(import.meta.dirname, '../../../self-host.example.conf'), 'utf8');
    const c = parseConfig(text, '/srv/family/site.conf');
    expect(c).toMatchObject({ dataFolder: '/srv/family', origin: 'http://localhost:8080', https: false, host: '127.0.0.1', port: 8080, uploadsPerDay: 30, copyPages: true, warnings: [] });
    expect([c.smtp, c.proxy, c.databaseUrl]).toEqual([undefined, undefined, undefined]);
    // every setting it shows as a comment is one there is, and may be switched on
    const named = [...text.matchAll(/^#([A-Z_]+)=/gm)].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(15);
    for (const n of named) expect(faults({ SITE_ADDRESS: 'http://localhost:8080', [n]: '' }), n).toBe('');
  });

  it('says everything that is wrong at once, in words, and nothing of a password', () => {
    const said = faults({ SITE_ADRESS: 'x', LISTEN_PORT: '99999', LISTEN_HOST: 'everywhere', SMTP_HOST: 'smtp.example.org', SMTP_USER: 'family', SMTP_PASSWORD: '', COPY_CITED_PAGES: 'maybe', SELF_CONTRIBUTIONS: 'never', UPLOADS_PER_DAY: 'many' });
    for (const word of ['SITE_ADRESS is not a setting', 'SITE_ADDRESS is missing', 'LISTEN_PORT', 'LISTEN_HOST', 'MAIL_FROM', 'SMTP_USER and SMTP_PASSWORD go together', 'COPY_CITED_PAGES', 'SELF_CONTRIBUTIONS', 'UPLOADS_PER_DAY']) expect(said).toContain(word);
    expect(faults({ ...HTTPS, SMTP_HOST: 'smtp.example.org', MAIL_FROM: 'x', SMTP_USER: 'u', SMTP_PASSWORD: 'Post-Office-1' })).not.toContain('Post-Office');
    for (const bad of ['family.example.org', 'https://family.example.org/site', 'ftp://family.example.org', 'https://a:b@family.example.org', 'https://family.example.org/?x', 'nonsense']) expect(faults({ ...HTTPS, SITE_ADDRESS: bad }), bad).toContain('SITE_ADDRESS has to be');
    expect(parse({ ...HTTPS, SITE_ADDRESS: 'https://Family.example.org/' }).origin).toBe('https://family.example.org');
    expect(parse({ ...HTTPS, DATA_FOLDER: '../elsewhere' }).dataFolder).toBe('/srv/elsewhere');
  });

  it('refuses what would not be safe', () => {
    // open to other machines over plain http, with nothing in front
    for (const host of ['0.0.0.0', '::', '192.168.1.20']) expect(faults({ SITE_ADDRESS: 'http://localhost:8080', LISTEN_HOST: host })).toContain('plain http, with nothing in front');
    expect(faults({ SITE_ADDRESS: 'http://home.example.org' })).toContain('SITE_ADDRESS is plain http');
    // https that nothing provides
    expect(faults({ SITE_ADDRESS: 'https://family.example.org' })).toContain('a reverse proxy has to stand in front');
    // the mail server's password, and the record, in the clear
    expect(faults({ ...HTTPS, SMTP_HOST: 'smtp.example.org', SMTP_TLS: 'none', MAIL_FROM: 'a@example.org' })).toContain('SMTP_TLS=none is only for');
    expect(faults({ ...HTTPS, DATABASE_URL: 'postgresql://a:b@db.example.org/family' })).toContain('sslmode=verify-full');
    expect(faults({ ...HTTPS, DATABASE_URL: 'postgresql://a:b@db.example.org/family?sslmode=require' })).toContain('sslmode=verify-full');
    // a header nobody vouches for, a proxy list that is none, a permission that contradicts the rest
    expect(faults({ SITE_ADDRESS: 'http://localhost:8080', PROXY_HEADER: 'X-Real-IP' })).toContain('PROXY_HEADER says nothing');
    for (const bad of ['proxy.example.org', '10.0.0.0/33', '127.0.0.1/8/8', '10.0.0.1 10.0.0.2']) expect(faults({ ...HTTPS, PROXY_ADDRESSES: bad }), bad).toContain('PROXY_ADDRESSES has to be');
    expect(faults({ ...HTTPS, ALLOW_PLAIN_HTTP: 'yes' })).toContain('does not go with');
  });

  it('starts in a home network that is said to be trusted, and warns each time', () => {
    const c = parse({ SITE_ADDRESS: 'http://192.168.1.20:8080', LISTEN_HOST: '0.0.0.0', ALLOW_PLAIN_HTTP: 'yes' });
    expect(c.warnings.join()).toContain('PLAIN HTTP');
    expect(parse(HTTPS)).toMatchObject({ https: true, warnings: [], proxy: { from: ['127.0.0.1', '::1'], header: 'x-forwarded-for' } });
    expect(parse({ ...HTTPS, LISTEN_HOST: '0.0.0.0', PROXY_ADDRESSES: '10.0.0.0/8' }).warnings).toEqual([]);
    expect(parse({ ...HTTPS, SMTP_HOST: 'localhost', SMTP_TLS: 'none', MAIL_FROM: 'a@example.org', SMTP_PORT: '25' }).smtp).toMatchObject({ port: 25, tls: 'none' });
    expect(parse({ ...HTTPS, SMTP_HOST: 'smtp.example.org', SMTP_TLS: 'implicit', MAIL_FROM: 'a@example.org', SMTP_USER: 'u', SMTP_PASSWORD: '"a#b c"' }).smtp).toMatchObject({ port: 465, password: 'a#b c' });
  });
});

describe('whose address it is', () => {
  const chain = (value: string | string[] | undefined) => ({ 'x-forwarded-for': value }) as never;
  it('without a proxy the one at the other end of the connection, whatever a header says', () => {
    const of = visitorOf(undefined);
    expect(of('203.0.113.7', chain('198.51.100.1'))).toBe('203.0.113.7');
    expect(of('::ffff:203.0.113.7', chain(undefined))).toBe('203.0.113.7');
    expect(of(undefined, {})).toBeNull();
  });

  it('with one, the last in its header that is no proxy, and nobody but the proxy is served', () => {
    const of = visitorOf({ from: ['127.0.0.1', '10.0.0.0/8', '::1'], header: 'x-forwarded-for' });
    expect(of('127.0.0.1', chain('203.0.113.7'))).toBe('203.0.113.7');
    // what the visitor wrote comes first, and is not believed
    expect(of('127.0.0.1', chain('198.51.100.1, 203.0.113.7'))).toBe('203.0.113.7');
    expect(of('127.0.0.1', chain('198.51.100.1, 203.0.113.7, 10.1.2.3'))).toBe('203.0.113.7');
    expect(of('::ffff:127.0.0.1', chain('2001:db8::5'))).toBe('2001:db8::5');
    expect(of('::1', chain('[2001:db8::5]:4711'))).toBe('2001:db8::5');
    // nothing to believe: the proxy itself, and never what stands before something unreadable
    for (const v of [undefined, '', 'unknown', '198.51.100.1, unknown', '198.51.100.1, <script>']) expect(of('127.0.0.1', chain(v)), String(v)).toBe('127.0.0.1');
    // directly at the port: refused, header or not
    for (const peer of ['203.0.113.7', '192.168.1.5', '2001:db8::1', undefined]) expect(of(peer, chain('127.0.0.1'))).toBeNull();
  });

  it('is read from the header that was named, and from no other', () => {
    const of = visitorOf({ from: ['127.0.0.1'], header: 'x-real-ip' });
    expect(of('127.0.0.1', { 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' })).toBe('203.0.113.7');
  });
});

describe('how often', () => {
  const world = (perSecond = 1000) => {
    let clock = Date.parse('2026-06-01T12:00:00Z');
    return { limiter: new Limiter(perSecond, () => clock), advance: (ms: number) => (clock += ms) };
  };

  it('one address: the firewall\u2019s two limits, then a wait; another address goes on', () => {
    const { limiter: l, advance } = world();
    for (let i = 0; i < ANONYMOUS_LIMIT; i++) expect(l.allow('203.0.113.7', '/api/auth/login')).toBe(true);
    expect(l.allow('203.0.113.7', '/oauth/token')).toBe(false);
    expect(l.allow('203.0.113.7', '/api/people/gus')).toBe(true);
    expect(l.allow('203.0.113.8', '/api/auth/login')).toBe(true);
    for (let i = 0; i < GENERAL_LIMIT; i++) l.allow('203.0.113.7', '/css/site.css');
    expect(l.allow('203.0.113.7', '/')).toBe(false);
    expect(l.left()).toBeLessThanOrEqual(RATE_WINDOW_SEC);
    advance(l.left() * 1000);
    expect(l.allow('203.0.113.7', '/api/auth/login')).toBe(true);
  });

  it('an IPv6 home is one address, whichever of its millions it uses (a /56)', () => {
    const { limiter: l } = world();
    for (let i = 0; i < ANONYMOUS_LIMIT; i++) l.allow(`2001:db8:1:2::${i.toString(16)}`, '/s/abc');
    expect(l.allow('2001:db8:1:2:ffff::1', '/s/abc')).toBe(false);
    expect(l.allow('2001:db8:1:3::1', '/s/abc')).toBe(false);
    expect(l.allow('2001:db8:1:102::1', '/s/abc')).toBe(true);
    expect([placeOf('2001:db8:1:2ff::9'), placeOf('2001:db8::1'), placeOf('fe80::1'), placeOf('203.0.113.7'), placeOf('::ffff:203.0.113.7')]).toEqual(['2001:db8:1:200::', '2001:db8:0:0::', 'fe80:0:0:0::', '203.0.113.7', '203.0.113.7']);
  });

  it('everybody together: so many a second, six times as many at once; one place a tenth of that', () => {
    const { limiter: l, advance } = world(10);
    let ok = 0;
    for (let i = 0; i < 100; i++) if (l.allowAnybody()) ok++;
    expect(ok).toBe(60);
    advance(500);
    ok = 0;
    for (let i = 0; i < 100; i++) if (l.allowAnybody()) ok++;
    expect(ok).toBe(5);
    const wide = world(500).limiter;
    ok = 0;
    for (let i = 0; i < 1000; i++) if (wide.allowNow('203.0.113.7')) ok++;
    expect(ok).toBe(300);
    expect(wide.allowNow('203.0.113.8')).toBe(true);
  });

  it('the strict paths are the firewall\u2019s', () => {
    for (const p of ANONYMOUS_PATHS) expect(isStrict(p.replace('*', 'x')), p).toBe(true);
    for (const p of ['/api/people', '/', '/mcp', '/shared/x', '/local-media/media/a.jpg']) expect(isStrict(p), p).toBe(false);
  });
});
