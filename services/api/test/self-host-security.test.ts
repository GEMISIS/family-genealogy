/**
 * What a security review of the self-hosted site found, one test for each, by its number there: a cookie left over from a
 * registration, one visitor who holds every connection, a link used again and again, a flood of sign-ins, pictures that are
 * small to send and large to open, accounts that came from AWS, backups, and settings that are less safe than they look.
 */
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { GENERAL_LIMIT, RATE_WINDOW_SEC } from '../src/core/limits';
import { totpNow } from '../src/core/totp';
import { PgliteDb } from '../src/db/pglite';
import { checkBackup, makeBackup, openInto, restoreBackup } from '../src/disk/backup';
import { ConfigError, parseConfig } from '../src/disk/config';
import { readKeys } from '../src/disk/folder';
import { Limiter } from '../src/disk/limits';
import { siteMail } from '../src/disk/mail';
import { RESERVE_BYTES, watchDisk } from '../src/disk/reserve';
import { rotateKeys } from '../src/disk/rotate';
import { newSealKey, sealInto, unsealed } from '../src/disk/seal';
import { State } from '../src/disk/state';
import { Hider, KeyRing, newKeys } from '../src/identity/keys';
import { CHEAP, PasswordHasher } from '../src/identity/passwords';
import { LocalAuthProvider } from '../src/identity/provider';
import { AuthError } from '../src/ports';
import { Client, makeApp, signInAdmin } from './fixtures';
import { Browser, GUS, PASSWORD, begun, closeSites, start, stop, upload } from './self-host-site';
import { testFolder, testStores } from './stores';

afterEach(closeSites);
const COUSIN = 'cousin@example.org', STRANGERS = 'Strangers-Horse-1';
const site = (extra = '') => start(join(testFolder(), 'site'), undefined, extra);

describe('1. a cookie left over from a registration', () => {
  const world = async () => {
    const w = await begun();
    const { code } = (await w.gus.post('/api/admin/invites', { kind: 'group', label: 'cousins', expiresDays: 7, maxUses: 5 })).body.invite as { code: string };
    const mal = new Browser(w.url);
    const first = (await mal.post('/api/auth/register', { email: COUSIN, givenName: 'Mal', familyName: 'Voss', inviteCode: code })).body as { code: string };
    const row = ((await w.gus.get('/api/admin/users')).body as { email: string; sub: string }[]).find((u) => u.email === COUSIN)!;
    return { ...w, mal, first, row, code };
  };
  /** The holder of the old cookie tries everything there is; the account's owner then signs in with the password the operator gave them. */
  const holds = async (w: Awaited<ReturnType<typeof world>>, given: string) => {
    const again = (await w.mal.post('/api/auth/resend', { email: COUSIN })).body as { code?: string };
    for (const code of [again.code, w.first.code, given]) if (code) expect((await w.mal.post('/api/auth/confirm', { email: COUSIN, code, password: STRANGERS })).status).toBe(400);
    expect((await w.mal.post('/api/auth/login', { email: COUSIN, password: STRANGERS })).status).toBe(401);
    expect((await new Browser(w.url).post('/api/auth/login', { email: COUSIN, password: given })).body).toEqual({ next: 'password' });
  };

  it('does nothing to an account the operator makes at that address once the registration has been removed', async () => {
    const w = await world();
    expect((await w.gus.post(`/api/admin/users/${w.row.sub}/remove`, { reason: 'not our cousin' })).status).toBe(200);
    w.site.auth.makeUser({ email: COUSIN, password: 'Operator-Lent-1', temporary: true, admin: true });
    await holds(w, 'Operator-Lent-1');
  });

  it('nor to one whose password the operator has lent anew, nor to a registration somebody else has begun there since', async () => {
    const w = await world();
    w.site.auth.lendPassword(COUSIN, 'Operator-Lent-2', { secondStep: false });
    await holds(w, 'Operator-Lent-2');
    await w.gus.post(`/api/admin/users/${w.row.sub}/remove`, { reason: 'again' });
    const cousin = new Browser(w.url);
    const theirs = (await cousin.post('/api/auth/register', { email: COUSIN, givenName: 'Kit', familyName: 'Voss', inviteCode: w.code })).body as { code: string };
    const got = (await w.mal.post('/api/auth/resend', { email: COUSIN })).body as { code: string };
    expect((await w.mal.post('/api/auth/confirm', { email: COUSIN, code: got.code, password: STRANGERS })).status).toBe(400);
    expect((await cousin.post('/api/auth/confirm', { email: COUSIN, code: theirs.code, password: PASSWORD })).status).toBe(200);
  });

  it('and the browser that began it can still finish it, after a new code too', async () => {
    const w = await world();
    const { code } = (await w.mal.post('/api/auth/resend', { email: COUSIN })).body as { code: string };
    expect((await w.mal.post('/api/auth/confirm', { email: COUSIN, code: w.first.code, password: PASSWORD })).status).toBe(400);
    expect((await w.mal.post('/api/auth/confirm', { email: COUSIN, code, password: PASSWORD })).status).toBe(200);
  });
});

describe('2. one visitor who holds every connection', () => {
  const hold = (url: string, n: number, head: string) => {
    const socks = Array.from({ length: n }, () => {
      const s = connect(Number(new URL(url).port), '127.0.0.1', () => s.write(head));
      s.on('error', () => undefined);
      s.resume();
      return s;
    });
    return { alive: () => socks.filter((s) => !s.destroyed && !s.readableEnded).length, end: () => socks.forEach((s) => s.destroy()) };
  };
  const wait = (ms: number) => new Promise((go) => setTimeout(go, ms));
  const BODY = (from: string) => `POST /api/health HTTP/1.1\r\nhost: x\r\nx-forwarded-for: ${from}\r\nx-fh: 1\r\ncontent-type: application/json\r\ncontent-length: 10\r\n\r\n{`;

  it('is held to so many requests at once behind a proxy, and somebody else is served', async () => {
    const w = await site('PROXY_ADDRESSES=127.0.0.1\n');
    const h = hold(w.url, 300, BODY('198.51.100.9'));
    await wait(600);
    expect(h.alive()).toBeLessThanOrEqual(50);
    expect((await new Browser(w.url).get('/health', { 'x-forwarded-for': '203.0.113.7' })).status).toBe(200);
    h.end();
  });

  it('and to so many connections without one; a body, and the headers, that do not arrive are not waited for', async () => {
    const w = await site();
    const quiet = hold(w.url, 300, '');
    await wait(300);
    expect(quiet.alive()).toBeLessThanOrEqual(100);
    quiet.end();
    await wait(100);
    const begunHeaders = hold(w.url, 5, 'GET / HTTP/1.1\r\nhost: x\r\n'), begunBodies = hold(w.url, 5, BODY('x'));
    await wait(9000);
    expect(begunHeaders.alive()).toBe(0);
    await wait(8000);
    expect(begunBodies.alive()).toBe(0);
  }, 40_000);
});

describe('3. a link for one upload', () => {
  it('takes one file, once: not a second while it lasts, not after the file has moved on, and no version of it is kept', async () => {
    const w = await begun(), bytes = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#fff' } }).jpeg().toBuffer();
    const { id, r, given } = await upload(w.gus, bytes);
    expect(r.status).toBe(200);
    const again = () => fetch(w.url + given.pathname + given.search, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: new Uint8Array(bytes) }).then((x) => x.status);
    expect(await Promise.all([again(), again(), again()])).toEqual([409, 409, 409]);
    expect((await w.gus.post('/api/me/story/pictures', { uploadId: id, caption: 'x' })).status).toBeLessThan(300);
    expect([403, 409]).toContain(await again());
    // of several at the same moment one is taken
    const { body } = await w.gus.post('/api/uploads', { name: 'b.jpg', type: 'image/jpeg', size: bytes.length });
    const u = new URL(body.upload.url as string);
    const put = () => fetch(w.url + u.pathname + u.search, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: new Uint8Array(bytes) }).then((x) => x.status);
    expect((await Promise.all([put(), put(), put(), put()])).sort()).toEqual([200, 409, 409, 409]);
  });
});

describe('4. a flood of sign-ins', () => {
  const START = Date.parse('2026-06-01T12:00:00Z');
  it('from sixty networks: whoever has the right password at home gets in, and nobody\u2019s right password is counted as wrong', async () => {
    let from = '203.0.113.7';
    const { accounts: store } = testStores(() => START);
    const slow = { ln: 14, r: 8, p: 1 };
    const p = new LocalAuthProvider({ store, hasher: new PasswordHasher(slow), keys: new KeyRing(newKeys(START), () => START), now: () => START, caller: () => from, emailCodes: false });
    p.makeUser({ email: GUS, password: PASSWORD, mfa: 'totp' });
    const say = (place: string, email: string, password: string) => { from = place; return p.login(email, password).then(() => 'in', (e: AuthError) => e.code as string); };
    // the owner has signed in from home before
    from = '203.0.113.7';
    const s = await p.login(GUS, PASSWORD);
    from = '203.0.113.7';
    await p.answerCode(s, totpNow(store.byEmail(GUS)!.totpSecret!, START));
    for (let round = 0; round < 14; round++) {
      const flood = Array.from({ length: 60 }, (_, i) => say(`2001:db8:${i.toString(16)}::/64`, `y${round}-${i}@example.org`, 'p'));
      const [own] = await Promise.all([say('203.0.113.7', GUS, PASSWORD), ...flood]);
      expect(own, `round ${round}`).toBe('in');
    }
    // somewhere they have never been: turned away for the crowd now and then, but never for "wrong passwords"
    for (let round = 0; round < 14; round++) {
      const flood = Array.from({ length: 60 }, (_, i) => say(`2001:db8:${i.toString(16)}::/64`, `z${round}-${i}@example.org`, 'p'));
      await Promise.all([say('192.0.2.44', GUS, PASSWORD), ...flood]);
    }
    expect(await say('192.0.2.44', GUS, PASSWORD)).toBe('in');
  });

  it('one place does not fill the queue: the others wait beside it', async () => {
    const h = new PasswordHasher({ ln: 13, r: 8, p: 1 });
    const greedy = Array.from({ length: 200 }, () => h.check('x', undefined, { place: 'a' }).then(() => 'done', () => 'refused'));
    const others = Array.from({ length: 10 }, (_, i) => h.check('x', undefined, { place: `b${i}` }).then(() => 'done', () => 'refused'));
    expect(new Set(await Promise.all(others))).toEqual(new Set(['done']));
    expect((await Promise.all(greedy)).filter((r) => r === 'done').length).toBeLessThan(20);
  });

  it('an IPv6 home of 256 networks is one place, and it takes dozens of places at their limit to reach the ceiling of all', () => {
    const l = new Limiter(500, () => START);
    let ok = 0;
    for (let i = 0; i < 400; i++) if (l.allow(`2001:db8:0:${(i % 256).toString(16)}::1`, '/api/auth/login')) ok++;
    expect(ok).toBe(150);
    const c = parseConfig('SITE_ADDRESS=http://localhost:8080', '/srv/site.conf');
    expect(c.requestsPerSecond / (GENERAL_LIMIT / RATE_WINDOW_SEC)).toBeGreaterThan(36);
    expect(() => parseConfig('SITE_ADDRESS=http://localhost:8080\nREQUESTS_PER_SECOND=100', '/srv/site.conf')).toThrow(ConfigError);
  });
});

describe('5. pictures that are small to send and large to open', () => {
  it('are opened one at a time, and a crowd of them is told to come back', async () => {
    const w = await begun();
    const big = await sharp({ create: { width: 5000, height: 4000, channels: 3, background: '#a83' } }).png({ compressionLevel: 9 }).toBuffer();
    expect(big.length).toBeLessThan(400_000);
    const ids: string[] = [];
    for (let i = 0; i < 14; i++) ids.push((await upload(w.gus, big, 'image/png')).id);
    let now = 0, most = 0;
    const { images } = w.site.app.deps as unknown as { images: { busy: () => number } };
    const watch = setInterval(() => { now = images.busy(); most = Math.max(most, now); }, 1);
    const all = await Promise.all(ids.map((uploadId) => w.gus.post('/api/me/story/pictures', { uploadId, caption: 'x' })));
    clearInterval(watch);
    expect(most).toBe(1);
    const kinds = new Set(all.map((r) => r.status));
    expect([...kinds].sort()).toEqual([expect.any(Number), 503]);
    expect(all.find((r) => r.status === 503)!.body.message).toMatch(/moment|minute/);
    // whoever was turned away has their file still, and it goes through now
    const left = ids[all.findIndex((r) => r.status === 503)];
    expect((await w.gus.post('/api/me/story/pictures', { uploadId: left, caption: 'x' })).status).toBeLessThan(300);
  }, 60_000);
});

describe('6. an account without a second step yet', () => {
  it('has the mailbox as its second step where codes are emailed, and so gets no code for a new password', async () => {
    const START = Date.parse('2026-06-01T12:00:00Z'), sent: string[] = [];
    const { accounts: store } = testStores(() => START);
    const provider = (emailCodes: boolean) => new LocalAuthProvider({ store, hasher: new PasswordHasher(CHEAP), keys: new KeyRing(newKeys(START), () => START), now: () => START, emailCodes, send: (kind, email) => void sent.push(`${kind} ${email}`) });
    provider(true).makeUser({ email: GUS, password: PASSWORD });
    await provider(true).forgot(GUS);
    expect(sent).toEqual([]);
    // (without emailed sign-in codes the second step is an app, still to be set up: the mailbox may open the first lock)
    await provider(false).forgot(GUS);
    expect(sent).toEqual([`reset ${GUS}`]);
  });
});

describe('8. a step of a sign-in from before', () => {
  const world = () => {
    const START = Date.parse('2026-06-01T12:00:00Z');
    let clock = START;
    const { accounts: store } = testStores(() => clock);
    const p = new LocalAuthProvider({ store, hasher: new PasswordHasher(CHEAP), keys: new KeyRing(newKeys(START), () => clock), now: () => clock, emailCodes: false });
    const sub = p.makeUser({ email: GUS, password: PASSWORD })!.sub;
    return { p, sub, store, now: () => clock, advance: (ms: number) => (clock += ms) };
  };
  it('puts no other authenticator in place of one that has been set up since', async () => {
    const w = world();
    const early = await w.p.login(GUS, PASSWORD), begunEarly = await w.p.beginTotp(await w.p.login(GUS, PASSWORD));
    const own = await w.p.beginTotp(await w.p.login(GUS, PASSWORD));
    await w.p.finishTotp(own.pending, totpNow(own.secret, w.now()));
    await expect(w.p.beginTotp(early)).rejects.toMatchObject({ code: 'expired' });
    await expect(w.p.finishTotp(begunEarly.pending, totpNow(begunEarly.secret, w.now()))).rejects.toMatchObject({ code: 'expired' });
    expect(w.store.byEmail(GUS)!.totpSecret).toBe(own.secret);
  });
  it('is over once the password has been changed', async () => {
    const w = world();
    const s = await w.p.beginTotp(await w.p.login(GUS, PASSWORD));
    const { refreshToken } = (await w.p.finishTotp(s.pending, totpNow(s.secret, w.now()))) as { refreshToken: string };
    const waits = await w.p.login(GUS, PASSWORD);
    await w.p.changePassword(w.sub, refreshToken, PASSWORD, 'Another-Horse-1');
    w.advance(60_000);
    await expect(w.p.answerCode(waits, totpNow(s.secret, w.now()))).rejects.toMatchObject({ code: 'expired' });
    // the session it was changed in goes on
    expect((await w.p.refresh(refreshToken)).idToken).toBeTruthy();
  });
});

describe('9 and 10. settings that are less safe than they look', () => {
  const refused = (lines: string): string => {
    try { parseConfig(lines, '/srv/site.conf'); return ''; } catch (e) { return (e as ConfigError).faults.join('\n'); }
  };
  const HTTPS = 'SITE_ADDRESS=https://family.example.org\n';
  it('a proxy that could be anybody', () => {
    for (const wide of ['0.0.0.0/0', '::/0', '127.0.0.1, 0.0.0.0/0', '203.0.113.0/24', '8.0.0.0/8', '2001:db8::/32', '10.0.0.0/7', '0.0.0.0']) expect(refused(`${HTTPS}PROXY_ADDRESSES=${wide}`), wide).toContain('PROXY_ADDRESSES');
    for (const fine of ['127.0.0.1', '10.0.0.0/8', '192.168.1.0/24', '172.16.0.0/12', 'fd00::/8', '203.0.113.7', '2001:db8::1', '100.64.0.0/10']) expect(refused(`${HTTPS}PROXY_ADDRESSES=${fine}`), fine).toBe('');
    // the ranges of a company that stands in front, when that is said in so many words; never everybody
    const c = parseConfig(`${HTTPS}PROXY_ADDRESSES=203.0.113.0/24\nALLOW_PUBLIC_PROXY_RANGES=yes`, '/srv/site.conf');
    expect(c.warnings.join()).toContain('203.0.113.0/24');
    expect(refused(`${HTTPS}PROXY_ADDRESSES=0.0.0.0/0\nALLOW_PUBLIC_PROXY_RANGES=yes`)).toContain('PROXY_ADDRESSES');
  });
  it('a database that is somewhere else than its address begins', () => {
    const at = (url: string) => refused(`SITE_ADDRESS=http://localhost:8080\nDATABASE_URL="${url}"`);
    for (const bad of ['postgresql://u:p@localhost/f?host=db.example.org', 'postgresql://u:p@localhost/f?hostaddr=203.0.113.7', 'postgresql://u:p@db.example.org/f?sslmode=verify-full&sslmode=disable', 'postgresql://u:p@db.example.org/f?sslmode=verify-full&ssl=0', 'postgresql://u:p@db.example.org/f?sslmode=verify-full&uselibpqcompat=true', 'postgresql:///f', 'postgresql://u:p@db.example.org/f']) expect(at(bad), bad).toContain('DATABASE_URL');
    for (const fine of ['postgresql://u:p@localhost/f', 'postgresql://u:p@localhost:5432/f?application_name=family', 'postgresql://u:p@db.example.org/f?sslmode=verify-full']) expect(at(fine), fine).toBe('');
  });
});

describe('7 and 13. backups', () => {
  const WORDS = 'seven quiet lanterns by the river', FAST = { ln: 4, r: 1, p: 1 };
  const pieces = async (it: AsyncIterable<Uint8Array>) => { const out: Uint8Array[] = []; for await (const b of it) out.push(b); return Buffer.concat(out); };
  const chunks = (b: Buffer, n: number) => (async function* () { for (let i = 0; i < b.length; i += n) yield b.subarray(i, i + n); })();

  it('a sealed file opens with its passphrase, to the byte, and with nothing else', async () => {
    const dir = testFolder();
    for (const size of [0, 1, 256 * 1024 - 1, 256 * 1024, 256 * 1024 + 1, 1_300_000]) {
      const text = randomBytes(size), file = join(dir, `s${size}`);
      await sealInto(file, await newSealKey(WORDS, FAST), chunks(text, 77_777));
      expect((await pieces(unsealed(file, WORDS))).equals(text), String(size)).toBe(true);
      await expect(pieces(unsealed(file, `${WORDS}.`))).rejects.toMatchObject({ code: 'passphrase' });
    }
    await expect(newSealKey('short')).rejects.toThrow('at least 12');
    writeFileSync(join(dir, 'plain'), 'nothing of the kind');
    await expect(pieces(unsealed(join(dir, 'plain'), WORDS))).rejects.toMatchObject({ code: 'not_sealed' });
  });

  it('one that was changed, cut, lengthened or put together from two gives nothing of the changed part', async () => {
    const dir = testFolder(), piece = 256 * 1024, front = 5, tag = 16;
    const text = Buffer.alloc(3 * piece + 10, 7), file = join(dir, 'a');
    await sealInto(file, await newSealKey(WORDS, FAST), chunks(text, piece));
    const whole = readFileSync(file), head = 12 + whole.readUInt32BE(8), one = front + piece + tag;
    const at = (n: number) => head + n * one;
    const flipped = (i: number) => { const b = Buffer.from(whole); b[i] ^= 1; return b; };
    const cases: Record<string, Buffer> = {
      'a byte of the text': flipped(at(1) + 100), 'a tag': flipped(at(1) - 1), 'the mark of the last': flipped(at(3)), 'a length': flipped(at(2) + 3), 'the head': flipped(20),
      'cut in a piece': whole.subarray(0, at(2) + 50), 'cut between pieces': whole.subarray(0, at(3)), 'something behind it': Buffer.concat([whole, Buffer.from('x')]),
      'a piece left out': Buffer.concat([whole.subarray(0, at(1)), whole.subarray(at(2))]), 'two changed over': Buffer.concat([whole.subarray(0, at(0)), whole.subarray(at(1), at(2)), whole.subarray(at(0), at(1)), whole.subarray(at(2))]),
      'a piece twice': Buffer.concat([whole.subarray(0, at(1)), whole.subarray(at(0), at(1)), whole.subarray(at(1))]),
    };
    for (const [name, bytes] of Object.entries(cases)) {
      writeFileSync(join(dir, 'b'), bytes);
      await expect(pieces(unsealed(join(dir, 'b'), WORDS)), name).rejects.toMatchObject({ name: expect.stringMatching(/SealError|SyntaxError/) });
    }
    // a head that would have this machine work without end
    const h = JSON.parse(whole.subarray(12, head).toString()) as Record<string, unknown>, heavy = Buffer.from(JSON.stringify({ ...h, ln: 30 })), size = Buffer.alloc(4);
    size.writeUInt32BE(heavy.length);
    writeFileSync(join(dir, 'c'), Buffer.concat([whole.subarray(0, 8), size, heavy, whole.subarray(head)]));
    await expect(pieces(unsealed(join(dir, 'c'), WORDS))).rejects.toMatchObject({ code: 'damaged' });
  });

  it('is encrypted: nothing of the family, the accounts or the keys can be read in it, and a wrong passphrase or a changed file makes no site', async () => {
    const w = await begun(), to = testFolder(), parts = { db: w.site.db, state: w.site.state, paths: w.site.paths, configFile: w.config.file };
    const file = await makeBackup(parts, to, await newSealKey(WORDS, FAST));
    const bytes = readFileSync(file), keys = JSON.parse(readFileSync(w.site.paths.keys, 'utf8')) as { tokens: { key: string }[]; second: string };
    expect(statSync(file).mode & 0o077).toBe(0);
    for (const secret of ['Gus Rowan', 'person.ndjson', GUS, 'SITE_ADDRESS', '$scrypt$', keys.second, keys.tokens[0].key]) expect(bytes.includes(secret), secret).toBe(false);
    // and nothing is left of it where it was put together
    expect(readdirSync(join(w.config.dataFolder, 'state')).filter((f) => /copy/.test(f))).toEqual([]);
    expect(readdirSync(to)).toHaveLength(1);
    const target = join(testFolder(), 'x');
    await expect(restoreBackup(file, target)).rejects.toMatchObject({ name: 'PassphraseNeeded' });
    await expect(restoreBackup(file, target, { passphrase: 'another one altogether' })).rejects.toMatchObject({ code: 'passphrase' });
    const changed = Buffer.from(bytes);
    changed[bytes.length - 40] ^= 1;
    writeFileSync(join(to, 'changed'), changed);
    await expect(restoreBackup(join(to, 'changed'), target, { passphrase: WORDS })).rejects.toMatchObject({ code: 'damaged' });
    expect(existsSync(target)).toBe(false);
    expect((await restoreBackup(file, target, { passphrase: WORDS })).tables.person).toBe(2);
  });

  it('a link in a folder that says it is a backup is not followed, and neither is a name that leads out of it', async () => {
    const w = await begun(), to = testFolder(), parts = { db: w.site.db, state: w.site.state, paths: w.site.paths, configFile: w.config.file };
    const secret = join(testFolder(), 'secret'), good = await makeBackup(parts, to, null);
    writeFileSync(secret, 'what is mine');
    const evil = (name: string, change: (dir: string, list: { files: Record<string, unknown> }) => void) => {
      const dir = join(to, name), list = JSON.parse(readFileSync(join(good, 'backup.json'), 'utf8')) as { files: Record<string, unknown> };
      cpSync(good, dir, { recursive: true });
      change(dir, list);
      writeFileSync(join(dir, 'backup.json'), JSON.stringify(list));
      return dir;
    };
    const entry = { bytes: 12, sha256: createHash('sha256').update('what is mine').digest('hex') };
    const made = [
      evil('a-file', (dir, l) => { mkdirSync(join(dir, 'files/data/media'), { recursive: true }); symlinkSync(secret, join(dir, 'files/data/media/a.jpg')); l.files['files/data/media/a.jpg'] = entry; }),
      evil('a-folder', (dir, l) => { mkdirSync(join(dir, 'files/data'), { recursive: true }); symlinkSync(join(secret, '..'), join(dir, 'files/data/media')); l.files['files/data/media/secret'] = entry; }),
      evil('the-keys', (dir) => { rmSync(join(dir, 'keys.json')); symlinkSync(secret, join(dir, 'keys.json')); }),
      evil('not-listed', (dir) => writeFileSync(join(dir, 'files.txt'), 'x')),
      evil('a-way-out', (_d, l) => { l.files['../secret'] = entry; }),
    ];
    for (const dir of made) {
      const target = join(testFolder(), 'x');
      await expect(restoreBackup(dir, target), dir).rejects.toThrow(/The backup/);
      expect(existsSync(target)).toBe(false);
    }
    expect((await checkBackup(good)).tables.person).toBe(2);
  });

  it('the nightly export is encrypted where there is a passphrase, and opens into plain files', async () => {
    const folder = join(testFolder(), 'site'), words = join(testFolder(), 'words');
    writeFileSync(words, `${WORDS}\n`);
    chmodSync(words, 0o644);
    await expect(start(folder, undefined, `BACKUP_PASSPHRASE_FILE=${words}\n`)).rejects.toThrow('can be read by other users');
    chmodSync(words, 0o600);
    const w = await start(folder);
    await w.site.exportNow();
    const [name] = readdirSync(join(folder, 'exports'));
    expect(name).toMatch(/^\d{4}-\d\d-\d\d\.fhbackup$/);
    const out = join(testFolder(), 'out');
    expect(await openInto(join(folder, 'exports', name), out, WORDS)).toBeGreaterThan(40);
    expect(JSON.parse(readFileSync(join(out, 'database/manifest.json'), 'utf8')).tables.person).toBe(0);
  });
});

describe('7. the keys of the site', () => {
  const secretsOf = (w: Awaited<ReturnType<typeof begun>>) => readFileSync(w.site.paths.state).toString('latin1') + (existsSync(`${w.site.paths.state}-wal`) ? readFileSync(`${w.site.paths.state}-wal`).toString('latin1') : '');

  it('authenticator keys are not readable in the file of the accounts, neither set up nor being set up', async () => {
    const w = await begun();
    const secret = w.site.auth['store'].byEmail(GUS)!.totpSecret!;
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const bea = new Browser(w.url);
    w.site.auth.makeUser({ email: 'bea@example.org', password: PASSWORD });
    await bea.post('/api/auth/login', { email: 'bea@example.org', password: PASSWORD });
    const { secret: waits } = (await bea.post('/api/auth/mfa/setup/totp')).body as { secret: string };
    expect((await bea.post('/api/auth/mfa/setup/totp')).body.secret).toBe(waits);
    const file = secretsOf(w);
    expect(file).toContain(GUS);
    for (const s of [secret, waits]) expect(file.includes(s)).toBe(false);
  });

  it('are changed with one command: every session and connection ends, the authenticator goes on, or everybody sets it up anew', async () => {
    const w = await begun(), old = readFileSync(w.site.paths.keys, 'utf8');
    const { token } = (await w.gus.post('/api/me/tokens', { label: 'a tool' })).body as { token: string };
    const secret = w.site.auth['store'].byEmail(GUS)!.totpSecret!;
    const rotate = async (secondSteps: boolean) => {
      const { paths } = w.site, state = new State(paths.state), db = new PgliteDb({ dataDir: paths.database, durable: true });
      try { return await rotateKeys({ paths, state, db }, { secondSteps, mail: false }); } finally { await db.close(); state.close(); }
    };
    await stop(w);
    expect(await rotate(false)).toEqual({ accounts: 1 });
    const keys = JSON.parse(readFileSync(w.site.paths.keys, 'utf8')) as Record<string, unknown>, was = JSON.parse(old) as Record<string, unknown>;
    for (const k of ['site', 'tokens', 'codes', 'links', 'second']) expect(keys[k]).not.toEqual(was[k]);
    const again = await start(w.config.dataFolder, w.web);
    w.gus.url = again.url;
    expect((await w.gus.get('/api/me')).status).toBe(401);
    expect((await w.gus.post('/api/auth/refresh')).status).toBe(401);
    expect((await fetch(`${again.url}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })).status).toBe(401);
    // the thief's way: a token for an administrator, signed with the key from the backup
    const thief = new LocalAuthProvider({ store: again.site.auth['store'], hasher: new PasswordHasher(CHEAP), keys: new KeyRing(JSON.parse(old)) });
    const forged = (thief as unknown as { idToken(u: unknown, at: number): string }).idToken(again.site.auth['store'].byEmail(GUS), Math.floor(Date.now() / 1000));
    expect((await fetch(`${again.url}/api/admin/users`, { headers: { cookie: `fh_id=${forged}` } })).status).toBe(401);
    // the app on their phone still does
    const gus = new Browser(again.url);
    expect((await gus.post('/api/auth/login', { email: GUS, password: PASSWORD })).body).toMatchObject({ next: 'code', factor: 'totp' });
    expect(again.site.auth['store'].byEmail(GUS)!.totpSecret).toBe(secret);
    await stop(again);
    // without the keys nothing can be made of what was hidden: the command says how to go on, and does
    rmSync(w.site.paths.keys);
    await expect(rotate(false)).rejects.toThrow('--new-second-steps');
    await rotate(true);
    const third = await start(w.config.dataFolder, w.web);
    expect((await new Browser(third.url).post('/api/auth/login', { email: GUS, password: PASSWORD })).body.next).toBe('setup');
  }, 40_000);

  it('a machine that stops in the middle of that is put right at the next start, whichever way it had got', async () => {
    const w = await begun(), { paths } = w.site, old = readFileSync(paths.keys, 'utf8');
    await stop(w);
    const next = newKeys(Date.now()), state = new State(paths.state);
    // before the accounts were written: the old keys go on
    writeFileSync(`${paths.keys}.next`, JSON.stringify(next));
    expect(readKeys(paths, state, 0)).toEqual(JSON.parse(old));
    expect(existsSync(`${paths.keys}.next`)).toBe(false);
    // after it: the new ones take over
    state.run("UPDATE meta SET value = ? WHERE name = 'second'", new Hider(next.second).name);
    writeFileSync(`${paths.keys}.next`, JSON.stringify(next));
    expect(readKeys(paths, state, 0)).toEqual(next);
    state.close();
  });
});

describe('3. as the disk fills up', () => {
  it('files are refused while there is still room for everything else', async () => {
    const w = await begun();
    const full = await start(join(testFolder(), 'other'), w.web, 'KEEP_FREE_MB=1000000\n');
    full.site.auth.makeUser({ email: GUS, password: PASSWORD, admin: true });
    const gus = new Browser(full.url);
    await gus.signIn(GUS, PASSWORD);
    expect((await gus.post('/api/setup/identity/add', { name: 'Gus Rowan', born: '1980' })).status).toBe(200);
    const r = await gus.post('/api/uploads', { name: 'a.jpg', type: 'image/jpeg', size: 1000 });
    expect([r.status, r.body.error]).toEqual([507, 'no_room']);
    expect((await gus.post('/api/me/sign-out-everywhere')).status).toBe(200);
  });

  it('a file of the site\u2019s own is let go of when next to nothing is left, and made again when there is plenty', async () => {
    const file = join(testFolder(), 'reserve'), log: string[] = [], MB = 1024 * 1024;
    const look = (free: number) => watchDisk(file, (e) => log.push(e), async () => free * MB);
    expect(await look(5000)).toBe('made');
    expect(statSync(file).size).toBe(RESERVE_BYTES);
    expect(await look(300)).toBe('kept');
    expect(await look(20)).toBe('let go');
    expect(existsSync(file)).toBe(false);
    expect([await look(20), await look(110), log]).toEqual(['gone', 'gone', ['disk_nearly_full', 'disk_nearly_full']]);
  });
});

describe('11. the day\u2019s mail', () => {
  it('keeps a part for sign-in codes that nothing else can use up', async () => {
    const START = Date.parse('2026-06-01T12:00:00Z'), { kv } = testStores(() => START);
    // (no server answers there: what is counted is counted before, and what is refused for the count says so)
    const mail = siteMail({ host: '127.0.0.1', port: 9, tls: 'none', from: 'family@example.org', perDay: 10, timeoutMs: 200 }, { title: 'Rowan', origin: 'http://localhost:8080' }, kv, () => START);
    const sent = async (send: () => Promise<void>) => { let n = 0; for (let i = 0; i < 12; i++) await send().catch((e: Error) => { if (e.name !== 'MailLimit') n++; }); return n; };
    expect(await sent(() => mail.send({ to: 'bea@example.org', subject: 'x', text: 'x', html: 'x' }))).toBe(6);
    expect(await sent(() => mail.sendCode('confirm', 'bea@example.org', '1'))).toBe(0);
    expect(await sent(() => mail.sendCode('reset', 'bea@example.org', '1'))).toBe(2);
    expect(await sent(() => mail.sendCode('signin', 'bea@example.org', '1'))).toBe(2);
  });

  it('one invite sends so many registration codes, whatever addresses are typed with it', async () => {
    const t = makeApp();
    t.app.deps.config.codesPerInvite = true;
    const admin = await signInAdmin(t);
    const { code } = (await admin.post('/api/admin/invites', { kind: 'group', label: 'cousins', expiresDays: 7, maxUses: 2 })).body.invite as { code: string };
    let sent = 0;
    t.auth.onSent = (kind) => { if (kind === 'confirm') sent++; };
    const c = new Client(t.app);
    await c.post('/api/auth/register', { email: 'a@example.org', givenName: 'Kit', familyName: 'Voss', inviteCode: code });
    for (let i = 0; i < 4; i++) { t.advance(1000); await c.post('/api/auth/resend', { email: 'a@example.org' }); }
    const d = new Client(t.app);
    await d.post('/api/auth/register', { email: 'b@example.org', givenName: 'Hal', familyName: 'Voss', inviteCode: code });
    for (let i = 0; i < 12; i++) await d.post('/api/auth/resend', { email: 'b@example.org' });
    expect(sent).toBeLessThanOrEqual(6 + 2 * 2);
    expect(sent).toBeGreaterThan(4);
  });
});
