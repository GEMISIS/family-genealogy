/**
 * A self-hosted site as a whole (disk/site.ts): the real server on a port of this machine, its data in a folder. What is there
 * after a restart, what a link to a file opens and does not, how somebody joins without any mail, and a backup made while it
 * runs that becomes a second site.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { connect } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { totpNow } from '../src/core/totp';
import { exportAll } from '../src/db/export';
import { fingerprint } from '../src/db/load';
import { PgliteDb } from '../src/db/pglite';
import { checkBackup, makeBackup, restoreBackup, settingsForCopy } from '../src/disk/backup';
import { parseConfig } from '../src/disk/config';
import { prepareFolder } from '../src/disk/folder';
import { importSite } from '../src/disk/import';
import { FileLinks } from '../src/disk/links';
import { askSite } from '../src/disk/jobs';
import { newSealKey } from '../src/disk/seal';
import { accountsOf, openSite } from '../src/disk/site';
import { State } from '../src/disk/state';
import { Client, inviteFor, makeApp, photo, seedAccount, signInAdmin, signUpRelative } from './fixtures';
import { BEA, Browser, GUS, PASSWORD, begun, closeSites, here, mcp, start, stop, upload } from './self-host-site';
import { testFolder } from './stores';

afterEach(closeSites);
const WORDS = 'seven quiet lanterns by the river', FAST = { ln: 4, r: 1, p: 1 };

describe('a site on a machine of one\u2019s own', () => {
  it('begins with nothing: makes its folder, shut to others, its keys and its database', async () => {
    const folder = join(testFolder(), 'site');
    const w = await start(folder);
    expect(w.site.nobody).toBe(true);
    expect(w.site.migrated.length).toBeGreaterThan(15);
    for (const p of ['', 'keys.json', 'site.conf', 'state', 'state/state.sqlite', 'database', 'files/data', 'exports']) expect((statSync(join(folder, p)).mode & 0o077).toString(8), p).toBe('0');
    expect(w.site.notes.join()).toContain('could be read by other users');
    // one process at a time
    await expect(openSite(w.config, { web: w.web, log: () => undefined, quiet: true })).rejects.toMatchObject({ name: 'InUse' });
    const b = new Browser(w.url);
    expect((await b.get('/api/me')).status).toBe(401);
    expect((await b.get('/health')).text).toBe('ok');
  });

  it('keeps everything over a restart: who is signed in, who they are, a picture, an assistant\u2019s connection', async () => {
    const w = await begun();
    const { gus } = w;
    const up = await upload(gus, await photo({ width: 400, height: 300 }));
    expect(up.r.status).toBe(200);
    const picture = (await gus.post('/api/me/story/pictures', { uploadId: up.id, caption: 'At the gate', profile: true })).body.picture as { id: string };
    const { token } = (await gus.post('/api/me/tokens', { label: 'a tool' })).body as { token: string };
    // an app that connects by itself: registered, allowed, and with tokens of its own
    const app = (await (await fetch(`${w.url}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'A helper', redirect_uris: ['http://127.0.0.1:9999/cb'], token_endpoint_auth_method: 'none' }) })).json()) as { client_id: string };
    expect(await mcp(w.url, token)).toContain('gus-rowan');
    const before = (await gus.get('/api/me')).body;
    const print = await fingerprint(w.site.db);
    await stop(w);

    const again = await start(w.config.dataFolder, w.web);
    expect(await fingerprint(again.site.db)).toEqual(print);
    expect([again.site.nobody, again.site.migrated]).toEqual([false, []]);
    gus.url = again.url;
    expect((await gus.get('/api/me')).body).toEqual(before);
    expect((await gus.post('/api/auth/refresh')).status).toBe(200);
    expect((await gus.get('/api/people?ids=gus-rowan,bea-linden')).status).toBe(200);
    const file = await gus.get(`/api/story/pictures/${picture.id}/file`);
    expect((await gus.get(here(file.headers.get('location')))).headers.get('content-type')).toBe('image/jpeg');
    expect(await mcp(again.url, token)).toContain('gus-rowan');
    expect((await fetch(`${again.url}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: app.client_id, redirect_uri: 'http://127.0.0.1:9999/cb', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' })}`, { redirect: 'manual' })).status).not.toBe(400);
    // and signing out is as lasting
    await gus.post('/api/auth/logout');
    await stop(again);
    const third = await start(w.config.dataFolder, w.web);
    gus.url = third.url;
    expect((await gus.post('/api/auth/refresh')).status).toBe(401);
  });

  it('without mail somebody joins with their invite alone, and an address that is taken gets an answer of the same shape', async () => {
    const w = await begun();
    const invite = async () => (await w.gus.post('/api/admin/invites', { personId: 'bea-linden', expiresDays: 7 })).body.invite as { code: string };
    const { code } = await invite();
    const bea = new Browser(w.url), mal = new Browser(w.url);
    const taken = await mal.post('/api/auth/register', { email: GUS, givenName: 'Mal', familyName: 'Voss', inviteCode: code });
    const free = await bea.post('/api/auth/register', { email: BEA, givenName: 'Bea', familyName: 'Linden', inviteCode: code });
    for (const r of [taken, free]) expect(r.body).toEqual({ next: 'confirm', code: expect.stringMatching(/^[A-Za-z0-9]{12}$/) });
    expect((await mal.post('/api/auth/confirm', { email: GUS, code: taken.body.code, password: 'Strangers-Horse-1' })).status).toBe(400);
    // the code counts in the browser it was given to only
    expect((await mal.post('/api/auth/confirm', { email: BEA, code: free.body.code, password: 'Strangers-Horse-1' })).status).toBe(400);
    // a page that was loaded again asks for another, which only this browser is given
    const other = await mal.post('/api/auth/resend', { email: BEA }), own = await bea.post('/api/auth/resend', { email: BEA });
    expect((await bea.post('/api/auth/confirm', { email: BEA, code: other.body.code, password: PASSWORD })).status).toBe(400);
    expect((await bea.post('/api/auth/confirm', { email: BEA, code: own.body.code, password: PASSWORD })).body).toEqual({ ok: true });
    await bea.signIn(BEA, PASSWORD);
    expect((await bea.post('/api/setup/identity', { confirm: true })).body.settled).toBe(true);
    expect((await bea.get('/api/me')).body.user).toMatchObject({ personId: 'bea-linden', isAdmin: false });
    expect((await bea.get('/api/admin/users')).status).toBe(403);
    // nothing secret of any of it is in the log
    const said = w.log.join('\n');
    for (const s of [BEA, GUS, free.body.code, own.body.code, code, PASSWORD]) expect(said).not.toContain(s);
  });

  it('serves the app by the deployment\u2019s rules, with its headers, and nothing else of the folder', async () => {
    const w = await start(join(testFolder(), 'site'));
    const b = new Browser(w.url);
    for (const path of ['/', '/people/gus-rowan-1980', '/index.html', '/nothing/here']) {
      const r = await b.get(path);
      expect([r.status, r.headers.get('content-type')], path).toEqual([200, 'text/html; charset=utf-8']);
      expect(r.text).toContain('<title>Rowan family history</title>');
      expect(r.text).toContain('href="/css/site.css"');
    }
    expect((await b.get('/invite')).text).toContain('You\u2019re invited');
    expect([(await b.get('/invite/')).status, (await b.get('/invite/')).headers.get('location')]).toEqual([301, '/invite']);
    expect((await b.get('/js/config.js')).text).toBe('window.FH = {"mode":"api","title":"Rowan family history","geo":false,"noMail":true};\n');
    for (const path of ['/src/main.ts', '/data/people.json', '/build.ts', '/tsconfig.json', '/.env', '/..%2f..%2fetc/passwd.txt', '/css/../src/main.ts', '/site.conf', '/keys.json', '/css', '/dist/nothing.js']) expect((await b.get(path)).text, path).not.toContain('secret');
    for (const path of ['/', '/api/me', '/dist/main.js', '/css', '/nothing.js', '/health', '/robots.txt', '/s/unknown', '/local-media/media/a.jpg']) {
      const h = (await b.get(path)).headers;
      expect([h.get('x-content-type-options'), h.get('x-frame-options'), h.get('x-robots-tag')], path).toEqual(['nosniff', 'DENY', 'noindex, nofollow']);
      expect(h.get('content-security-policy'), path).toContain("frame-ancestors 'none'");
    }
    expect((await b.get('/s/unknown')).headers.get('referrer-policy')).toBe('no-referrer');
    expect((await b.get('/api/me')).headers.get('cache-control')).toBe('no-store');
    const js = await b.get('/dist/main.js', { 'accept-encoding': 'gzip' });
    expect([js.headers.get('content-encoding'), js.text.startsWith('console.log(1);')]).toEqual(['gzip', true]);
    expect((await b.get('/dist/main.js', { 'if-none-match': js.headers.get('etag') as string })).status).toBe(304);
    expect((await fetch(`${w.url}/people`, { method: 'POST' })).status).toBe(405);
    expect((await b.ask('POST', '/api/auth/login', { email: GUS, password: 'x' }, { origin: 'https://elsewhere.example.org' })).status).toBe(403);
    // plain http on this machine: no Secure cookie, nothing that would send the browser to https
    expect((await b.get('/')).headers.get('strict-transport-security')).toBeNull();
  });

  it('behind a proxy with https: the visitor is who the proxy says, cookies are Secure, and nobody gets in beside it', async () => {
    const folder = join(testFolder(), 'site');
    mkdirSync(folder);
    writeFileSync(join(folder, 'site.conf'), 'SITE_ADDRESS=https://family.example.org\nPROXY_ADDRESSES=127.0.0.1\n');
    const w = await start(folder);
    w.site.auth.makeUser({ email: GUS, password: PASSWORD, admin: true });
    const ask = (from: string, password: string) => fetch(`${w.url}/api/auth/login`, { method: 'POST', headers: { 'x-fh': '1', origin: 'https://family.example.org', 'content-type': 'application/json', 'x-forwarded-for': from }, body: JSON.stringify({ email: GUS, password }) });
    const good = await ask('203.0.113.7', PASSWORD);
    expect(good.headers.getSetCookie()[0]).toContain('; Secure');
    expect(good.headers.get('strict-transport-security')).toBe('max-age=63072000; includeSubDomains');
    // a stranger who guesses is stopped where they are; what they write before the proxy's word changes nothing
    const guesses: number[] = [];
    for (let i = 0; i < 12; i++) guesses.push((await ask(`203.0.113.${i}, 198.51.100.9`, 'Wrong-Horse-9')).status);
    expect(guesses).toEqual([...Array<number>(10).fill(401), 429, 429]);
    expect((await ask('203.0.113.7', PASSWORD)).status).toBe(200);
    await stop(w);
    // the same site when the proxy is another machine: a connection from here is not its
    writeFileSync(join(folder, 'site.conf'), 'SITE_ADDRESS=https://family.example.org\nPROXY_ADDRESSES=10.0.0.2\n');
    const far = await start(folder, w.web);
    for (const path of ['/', '/api/me', '/health']) expect((await fetch(far.url + path, { headers: { 'x-forwarded-for': '10.0.0.2' } })).status).toBe(403);
  });

  it('turns an address away that asks too often, with the words and the header of the firewall', async () => {
    const w = await start(join(testFolder(), 'site'));
    let last = new Response();
    for (let i = 0; i < 152; i++) last = await fetch(`${w.url}/s/unknown`);
    expect([last.status, last.headers.get('x-fh-blocked')]).toEqual([429, '1']);
    expect(Number(last.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await fetch(`${w.url}/`)).status).toBe(200);
  });
});

describe('the database in the process', () => {
  it('has every commit on the disk before it is answered', async () => {
    const real = fs.fsyncSync;
    let flushed = 0;
    fs.fsyncSync = (fd) => { flushed++; return real(fd); };
    syncBuiltinESMExports();
    const db = new PgliteDb({ dataDir: join(testFolder(), 'db'), durable: true });
    try {
      expect(await db.query("SELECT current_setting('fsync') AS f, current_setting('full_page_writes') AS p")).toEqual([{ f: 'on', p: 'on' }]);
      await db.execute('CREATE TABLE t (n int)');
      const before = flushed;
      for (let n = 0; n < 20; n++) await db.execute('INSERT INTO t VALUES ($1)', [n]);
      expect(flushed - before).toBeGreaterThanOrEqual(20);
    } finally {
      await db.close();
      fs.fsyncSync = real;
      syncBuiltinESMExports();
    }
  });
});

describe('links to files', () => {
  it('an upload: this file, this type, this size, this method, and only while the link lasts', async () => {
    const w = await begun(), bytes = await photo();
    const kept = () => readdirSync(join(w.config.dataFolder, 'files/data'), { recursive: true }).filter((f) => /\.(jpg|part)$|^\.parts\/./.test(String(f)));
    const tries: Record<string, (url: URL, init: RequestInit) => void> = {
      'another type': (_u, i) => { i.headers = { 'content-type': 'text/html' }; },
      'more bytes': (_u, i) => { i.body = Buffer.concat([bytes, Buffer.from('x')]); },
      'fewer bytes': (_u, i) => { i.body = Buffer.from(bytes.subarray(1)); },
      'another method': (_u, i) => { i.method = 'POST'; },
      'another file': (u) => { u.pathname = u.pathname.replace(/[^/]+$/, 'u0another.jpg'); },
      'another folder': (u) => { u.pathname = u.pathname.replace('uploads/quarantine', 'media'); },
      'another size said': (u, i) => { u.searchParams.set('size', '1'); i.body = 'x'; },
      'another type said': (u, i) => { u.searchParams.set('type', 'text/html'); i.headers = { 'content-type': 'text/html' }; },
      'a longer life': (u) => { u.searchParams.set('until', '9999999999'); },
      'no signature': (u) => { u.searchParams.delete('sig'); },
      'climbing out': (u) => { u.pathname = '/local-upload/uploads/quarantine/%2e%2e/%2e%2e/%2e%2e/keys.json'; },
    };
    for (const [name, change] of Object.entries(tries)) expect((await upload(w.gus, bytes, 'image/jpeg', change)).r.status, name).toBeGreaterThanOrEqual(403);
    expect(kept()).toEqual([]);
    // a PUT link does not read, and a file that arrived is what was sent
    const { r, given } = await upload(w.gus, bytes);
    expect(r.status).toBe(200);
    expect((await fetch(w.url + given.pathname + given.search)).status).toBe(403);
    expect(readFileSync(join(w.config.dataFolder, 'files/data', given.pathname.slice('/local-upload/'.length))).equals(bytes)).toBe(true);
    // half a file: nothing of it stays
    const half = (await w.gus.post('/api/uploads', { name: 'b.jpg', type: 'image/jpeg', size: 5000 })).body.upload.url as string;
    await new Promise<void>((go) => {
      const s = connect(Number(new URL(w.url).port), '127.0.0.1', () => {
        s.write(`PUT ${new URL(half).pathname}${new URL(half).search} HTTP/1.1\r\nhost: x\r\ncontent-type: image/jpeg\r\ncontent-length: 5000\r\n\r\nhalf`);
        setTimeout(() => { s.destroy(); setTimeout(go, 100); }, 100);
      });
    });
    expect(kept()).toHaveLength(1);
  });

  it('a download: read only, until it runs out, and as the link says and not otherwise', async () => {
    const w = await begun();
    let clock = Date.now();
    const keys = JSON.parse(readFileSync(join(w.config.dataFolder, 'keys.json'), 'utf8')) as { links: string };
    const links = new FileLinks('http://localhost:8080', keys.links, () => clock);
    const put = async (store: 'data' | 'archive', key: string, body: string) => {
      const file = join(w.config.dataFolder, 'files', store, key);
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, body);
    };
    const ask = async (link: string, init: RequestInit = {}) => { const u = new URL(link); return fetch(w.url + u.pathname + u.search, init); };
    const at = { expiresIn: 300, signingDate: new Date(clock) };
    await put('data', 'media/a1.jpg', 'picture');
    await put('archive', 'web/page-0123456789abcdef.html', '<script>alert(1)</script>');
    await put('archive', 'sources/scan.pdf', '%PDF-');

    const good = links.download('data', 'media/a1.jpg', at);
    const r = await ask(good);
    expect([r.status, await r.text(), r.headers.get('content-type'), r.headers.get('cache-control')]).toEqual([200, 'picture', 'image/jpeg', 'private, max-age=7200']);
    expect((await ask(good, { method: 'HEAD' })).headers.get('content-length')).toBe('7');
    for (const method of ['PUT', 'POST', 'DELETE', 'PATCH']) expect((await ask(good, { method })).status, method).toBe(403);
    for (const [from, to] of [['a1.jpg', 'a2.jpg'], ['local-media', 'local-archive'], ['image%2Fjpeg', 'text%2Fhtml'], ['cache=private', 'cache=public'], [/until=\d+/, 'until=9999999999'], [/sig=./, 'sig=_'], [/&sig=.*/, '']] as const) expect((await ask(good.replace(from, to))).status, String(from)).toBe(403);
    for (const path of ['/local-media/media/a1.jpg', '/local-media/../keys.json', '/local-media/%2e%2e/%2e%2e/keys.json', '/local-archive/sources/scan.pdf']) expect((await fetch(w.url + path)).status, path).toBeGreaterThanOrEqual(400);
    for (const key of ['../keys.json', 'media/../../keys.json', '/etc/passwd', 'media/.hidden', 'media//a', 'media/a\nb', 'keys.json', '.versions/media/a']) expect(() => links.download('data', key, at), key).toThrow('NoSuchKey');

    // a page of somebody else's site is a download, even by a link that says it is a page
    for (const link of [links.download('archive', 'web/page-0123456789abcdef.html', { ...at, contentType: 'text/html', contentDisposition: 'inline' }), links.download('archive', 'web/page-0123456789abcdef.html', { ...at, contentType: 'image/svg+xml' }), links.download('archive', 'web/page-0123456789abcdef.html', { ...at, contentType: 'application/octet-stream', contentDisposition: 'attachment; filename="page.html"' })]) {
      const page = await ask(link);
      expect([page.status, page.headers.get('content-type')]).toEqual([200, 'application/octet-stream']);
      expect(page.headers.get('content-disposition')).toMatch(/^attachment/);
      expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(page.headers.get('content-security-policy')).toContain('sandbox');
      expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    }
    const pdf = await ask(links.download('archive', 'sources/scan.pdf', { ...at, contentType: 'application/pdf', contentDisposition: 'inline; filename="scan.pdf"' }));
    // (it can hold a script, and here it would open on the site's own address)
    expect([pdf.headers.get('content-type'), pdf.headers.get('content-disposition')]).toEqual(['application/pdf', 'attachment; filename="scan.pdf"']);
    const tiff = await ask(links.download('data', 'media/a1.jpg', { ...at, contentType: 'image/tiff', contentDisposition: 'attachment; filename="a.tif"' }));
    expect([tiff.headers.get('content-type'), tiff.headers.get('content-disposition')]).toEqual(['image/tiff', 'attachment; filename="a.tif"']);
    // (one that ran out a second ago)
    clock -= 301_000;
    expect((await ask(links.download('data', 'media/a1.jpg', { expiresIn: 300, signingDate: new Date(clock) }))).status).toBe(403);
    expect((await ask(links.download('data', 'media/none.jpg', { expiresIn: 900, signingDate: new Date(clock) }))).status).toBe(404);
  });
});

describe('what goes by itself', () => {
  it('uploads nobody used, old versions and old exports; an export a day', async () => {
    const w = await begun();
    const { blobs, archive } = w.site.app.deps as unknown as { blobs: import('../src/disk/files').FolderBlobStore; archive: import('../src/disk/files').FolderBlobStore };
    const now = Date.now(), DAY = 86400_000;
    for (const k of ['uploads/quarantine/old.jpg', 'uploads/quarantine/new.jpg', 'uploads/attached/old.pdf', 'uploads/approved/s1/old.pdf', 'media/a1.jpg']) await blobs.putBytes(k, Buffer.from('1'));
    const age = (k: string, days: number) => utimesSync(join(blobs.root, k), new Date(now - days * DAY), new Date(now - days * DAY));
    age('uploads/quarantine/old.jpg', 4); age('uploads/attached/old.pdf', 181); age('uploads/approved/s1/old.pdf', 900); age('media/a1.jpg', 900);
    // written over: the one before is kept, and `remove` takes both
    await blobs.putBytes('media/a1.jpg', Buffer.from('2'));
    await archive.putBytes('sources/a.txt', Buffer.from('1'));
    await archive.putBytes('sources/a.txt', Buffer.from('2'));
    expect(await blobs.sweep(now)).toBe(2);
    const left: string[] = [];
    for await (const k of blobs.keys()) left.push(k);
    expect(left.sort()).toEqual(['media/a1.jpg', 'uploads/approved/s1/old.pdf', 'uploads/quarantine/new.jpg']);
    expect(await blobs.remove('media/a1.jpg')).toBe(2);
    expect(await blobs.head('media/a1.jpg')).toBeNull();
    expect(await archive.sweep(now + 366 * DAY)).toBe(1);
    expect(Buffer.from(await archive.getBytes('sources/a.txt')).toString()).toBe('2');

    const exports = join(w.config.dataFolder, 'exports');
    mkdirSync(join(exports, '2020-01-01'));
    await w.site.exportNow();
    await w.site.exportNow();
    expect(readdirSync(exports)).toEqual([new Date().toISOString().slice(0, 10)]);
    expect(JSON.parse(readFileSync(join(exports, readdirSync(exports)[0], 'manifest.json'), 'utf8')).tables.person).toBe(2);
    expect(w.log.filter((l) => l.startsWith('export_done'))).toHaveLength(1);
  });
});

describe('a backup', () => {
  it('made while the site runs becomes a second site with the same record, the same accounts and the same files', async () => {
    const w = await begun(), backups = join(testFolder(), 'backups');
    const up = await upload(w.gus, await photo({ width: 300, height: 200 }));
    const picture = (await w.gus.post('/api/me/story/pictures', { uploadId: up.id, caption: 'At the gate' })).body.picture as { id: string };
    const { token } = (await w.gus.post('/api/me/tokens', { label: 'a tool' })).body as { token: string };
    // (what the script does: it asks the site, which alone can read its database)
    const made = await askSite(w.site.state, 'backup', JSON.stringify({ to: backups, seal: await newSealKey(WORDS, FAST) }), { pollMs: 50 });
    expect(made).toMatch(/\d{6}Z\.fhbackup$/);
    expect((await checkBackup(made, WORDS)).tables).toMatchObject({ person: 2, account: 1 });
    const print = await fingerprint(w.site.db);
    // what happens afterwards is not in it
    await w.gus.post('/api/people', { name: 'Tom Rowan', born: '2004', living: true, link: { relation: 'child', personId: 'gus-rowan', kind: 'birth' } });

    const folder = join(testFolder(), 'second');
    const r = await restoreBackup(made, folder, { passphrase: WORDS });
    expect([r.tables.person, r.files, r.migrated]).toEqual([2, 2, []]);
    const second = await start(folder, w.web);
    expect(await fingerprint(second.site.db)).toEqual(print);
    const gus = new Browser(second.url);
    for (const [k, v] of w.gus.jar) gus.jar.set(k, v);
    expect((await gus.get('/api/me')).body.user).toMatchObject({ email: GUS, personId: 'gus-rowan', isAdmin: true });
    expect((await gus.post('/api/auth/refresh')).status).toBe(200);
    const file = await gus.get(`/api/story/pictures/${picture.id}/file`);
    expect((await gus.get(here(file.headers.get('location')))).status).toBe(200);
    expect(await mcp(second.url, token)).toContain('gus-rowan');
    // the first goes on as it was
    expect((await w.gus.get('/api/index')).status).toBe(200);
  });

  it('is refused where it would be lost or would spoil something, and a damaged one is not restored', async () => {
    const w = await begun();
    const parts = { db: w.site.db, state: w.site.state, paths: w.site.paths, configFile: w.config.file };
    await expect(makeBackup(parts, join(w.config.dataFolder, 'backups'), null)).rejects.toThrow('inside the data folder');
    const to = testFolder();
    const times = [1, 2, 3, 4].map((n) => new Date(Date.UTC(2026, 5, n)));
    for (const t of times) await makeBackup(parts, to, null, 2, t);
    writeFileSync(join(to, 'notes.txt'), 'mine');
    expect(readdirSync(to).sort()).toEqual(['2026-06-03T000000Z', '2026-06-04T000000Z', 'notes.txt']);
    const b = join(to, '2026-06-04T000000Z');
    await expect(restoreBackup(b, w.config.dataFolder)).rejects.toThrow('is not empty');
    await expect(restoreBackup(to, join(testFolder(), 'x'))).rejects.toThrow('is not a backup');
    writeFileSync(join(b, 'database/person.ndjson'), readFileSync(join(b, 'database/person.ndjson'), 'utf8').replace('Gus', 'Gas'));
    await expect(restoreBackup(b, join(testFolder(), 'x'))).rejects.toThrow('person.ndjson is not what was written');
    rmSync(join(b, 'keys.json'));
    await expect(checkBackup(b)).rejects.toThrow(/person\.ndjson|keys\.json/);
    // a request that fails is told why, and leaves nothing half made
    await expect(askSite(w.site.state, 'backup', JSON.stringify({ to: join(w.config.dataFolder, 'x'), seal: null }), { pollMs: 50 })).rejects.toThrow('inside the data folder');
  });

  it('does not lead the second site back to the data of the first', () => {
    const text = 'SITE_ADDRESS=http://localhost:8080\nDATA_FOLDER=/srv/family\n  DATABASE_URL = "postgresql://a:b@localhost/family"\n#DATA_FOLDER=/x\n';
    const c = parseConfig(settingsForCopy(text), '/srv/second/site.conf');
    expect([c.dataFolder, c.databaseUrl]).toEqual(['/srv/second', undefined]);
    expect(parseConfig(settingsForCopy(text, 'postgresql://c:d@localhost/second'), '/srv/second/site.conf').databaseUrl).toBe('postgresql://c:d@localhost/second');
  });
});

describe('a folder that is not as it should be', () => {
  it('a database that cannot be opened is said to be one, and what to do', async () => {
    const w = await start(join(testFolder(), 'site'));
    await stop(w);
    writeFileSync(join(w.config.dataFolder, 'database', 'PG_VERSION'), '12\n');
    await expect(start(w.config.dataFolder, w.web)).rejects.toThrow(/made by PostgreSQL 12\) cannot be opened.*restore your last backup/);
  });

  it('damaged keys are said to be damaged, and never replaced', async () => {
    const w = await start(join(testFolder(), 'site'));
    await stop(w);
    const file = join(w.config.dataFolder, 'keys.json');
    const kept = readFileSync(file, 'utf8');
    writeFileSync(file, '{"v":1}');
    await expect(start(w.config.dataFolder, w.web)).rejects.toThrow('is damaged');
    expect(readFileSync(file, 'utf8')).toBe('{"v":1}');
    // nor made anew when they are gone: the accounts are hidden with them
    rmSync(file);
    await expect(start(w.config.dataFolder, w.web)).rejects.toThrow(/is missing.*--rotate --new-second-steps/);
    // (and the lock was let go of each time)
    writeFileSync(file, kept);
    await start(w.config.dataFolder, w.web);
  });

  it('an app that was not built stops the start before anything is touched', async () => {
    const folder = join(testFolder(), 'site'), web = testFolder();
    await expect(start(folder, web)).rejects.toThrow('npm run build:web');
    expect(readdirSync(folder)).toEqual(['site.conf']);
  });
});

describe('a site that comes from AWS', () => {
  it('has the whole record, its files, and everybody as who they were, to choose a password anew', async () => {
    // (the record as the export has it, from the fixtures' site)
    const t = makeApp({ extras: true });
    const admin = await signInAdmin(t);
    const bea = await signUpRelative(t, await inviteFor(t), BEA);
    const lee = await seedAccount(t, { email: 'lee@example.org', personId: 'lee' });
    await admin.post(`/api/admin/users/${lee}/disable`, { disabled: true });
    const waiting = await inviteFor(t, 'uma');
    await new Client(t.app).post('/api/auth/register', { email: 'uma@example.org', givenName: 'Uma', familyName: 'Voss', inviteCode: waiting });
    const record = testFolder(), bucket = testFolder(), archive = testFolder();
    await exportAll(t.db, async (key, body) => writeFileSync(join(record, key.split('/').pop() as string), body), { prefix: '', date: '2026-06-01', startedAt: 'x' });
    for (const [root, key] of [[bucket, 'media/a1b2.jpg'], [bucket, 'exports/2026-06-01/person.ndjson'], [bucket, 'uploads/quarantine/u1.jpg'], [bucket, 'uploads/approved/s1/u2.pdf'], [archive, 'sources/a page.html'], [archive, 'sources/page.html'], [archive, 'cache/rowan/page.txt']]) {
      mkdirSync(join(root, key, '..'), { recursive: true });
      writeFileSync(join(root, key), key);
    }
    const subs = await t.db.query('SELECT id, email, person_id FROM fh.account WHERE email <> $1 ORDER BY email', ['uma@example.org']);
    const print = await fingerprint(t.db);

    const folder = join(testFolder(), 'site');
    mkdirSync(folder);
    writeFileSync(join(folder, 'site.conf'), 'SITE_ADDRESS=http://localhost:8080\n');
    const { paths } = prepareFolder(folder), state = new State(paths.state), db = new PgliteDb({ dataDir: paths.database });
    const r = await importSite({ db, auth: accountsOf(paths, state, { emailCodes: false }), paths, mail: false }, { record, data: bucket, archive });
    expect([r.files, r.left]).toEqual([{ data: 2, archive: 2 }, 3]);
    expect(r.accounts).toEqual([{ email: 'admin@family.test', admin: true, disabled: false }, { email: BEA, admin: false, disabled: false }, { email: 'lee@example.org', admin: false, disabled: true }]);
    const now = await fingerprint(db);
    expect(Object.keys(print).filter((k) => print[k] !== now[k]).sort()).toEqual(['account', 'invite']);
    expect(await db.query('SELECT id, email, person_id FROM fh.account ORDER BY email')).toEqual(subs);
    await expect(importSite({ db, auth: accountsOf(paths, state), paths, mail: true }, { record })).rejects.toThrow('has accounts already');
    await db.close();
    state.close();

    const w = await start(folder);
    // no password opens anything, not the one from before either
    const b = new Browser(w.url);
    expect((await b.post('/api/auth/login', { email: BEA, password: PASSWORD })).status).toBe(401);
    expect(w.site.auth.lendPassword(BEA, 'Lent-Lantern-11', { secondStep: false })?.email).toBe(BEA);
    expect((await b.post('/api/auth/login', { email: BEA, password: 'Lent-Lantern-11' })).body).toEqual({ next: 'password' });
    expect((await b.post('/api/auth/new-password', { password: 'Chosen-Lantern-11' })).body.next).toBe('setup');
    const { secret } = (await b.post('/api/auth/mfa/setup/totp')).body as { secret: string };
    const me = (await b.post('/api/auth/mfa/setup/verify', { code: totpNow(secret, Date.now()) })).body.user;
    expect(me).toMatchObject({ sub: (await bea.get('/api/me')).body.user.sub, personId: 'bea', settled: true, mfa: 'totp' });
    // the invite that waited is free again
    expect(await w.site.db.query("SELECT used_by FROM fh.invite WHERE person_id = 'uma'")).toEqual([{ used_by: null }]);
  });
});
