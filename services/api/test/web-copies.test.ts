/**
 * The site's own copies of the web pages its sources cite: what is worth keeping (core/web-page.ts), which
 * sources want a copy whatever way they came in, tries and retries, and what readers and administrators see
 * (core/web-copies.ts). The invented test family; nothing here reaches the network.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { copyDelivery, copyPath } from '../src/core/copies';
import { ADMIN_COPIES_PER_DAY, COPIES_PER_DAY } from '../src/core/audit';
import { MAX_SOURCE_REFS } from '../src/core/profile-changes';
import { BYTES_PER_DAY, MAX_ATTEMPTS, RETRY_AFTER_MS, createSourceCopyService, webCopyKey } from '../src/core/web-copies';
import { COPY_FAILURES, MAX_PAGE_BYTES, pageText, readWebFile } from '../src/core/web-page';
import { FileArchiveStore } from '../src/memory/blobs';
import type { WebFetcher } from '../src/ports';
import { WebFetchError } from '../src/ports';
import type { TestApp } from './fixtures';
import { ADMIN_EMAIL, Client, fixtureRaw, inviteFor, makeApp, reimport, signIn, signInAdmin, signUpRelative, asAssistant } from './fixtures';

const HOUR = 3_600_000;
const LONG = 'The register of the chapel lists the burials of each year, with the age and the parish of each person named in it. '.repeat(4);
const html = (body: string, title = 'Burials 1850') => `<!doctype html><html><head><title>${title}</title><style>p{color:red}</style></head><body><nav><a>Home</a><a>Search</a></nav>${body}<script>track("x")</script></body></html>`;
const PAGE = html(`<h1>Burials</h1><p>${LONG}</p><table><tr><td>Abel Rowan</td><td>1850</td></tr></table>`);
const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'utf8'));
const pdf = () => new Uint8Array(Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(600, 7)]));
const jpeg = () => new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600, 7)]));
const AT = 'https://records.example/burials/1850';
const read = (body: string, asked = AT, got = asked) => readWebFile(bytes(body), asked, got);
const why = (body: string, asked = AT, got = asked) => {
  const r = read(body, asked, got);
  return r.ok ? null : r.reason;
};

/** Answers from a map of addresses; an address it does not have is down. */
class Web implements WebFetcher {
  readonly asked: string[] = [];
  readonly pages = new Map<string, string | Uint8Array | WebFetchError | (() => Promise<void>)>();
  async get(url: string) {
    this.asked.push(url);
    let there = this.pages.get(url);
    if (typeof there === 'function') {
      await there();
      there = PAGE;
    }
    if (there === undefined) throw new WebFetchError('unreachable');
    if (there instanceof WebFetchError) throw there;
    return { url, contentType: 'image/jpeg', bytes: typeof there === 'string' ? bytes(there) : there };
  }
}

interface World {
  t: TestApp;
  admin: Client;
  web: Web;
  /** How often a run was asked for. */
  kicks: () => number;
  copies: ReturnType<typeof createSourceCopyService>;
}
async function world(startCopies?: () => Promise<void>): Promise<World> {
  let kicks = 0;
  const t = makeApp({ raw: fixtureRaw(), extras: true, memberChanges: 'approve-first', startCopies: startCopies ?? (async () => void kicks++) });
  const web = new Web();
  const copies = createSourceCopyService({ db: t.db, archive: t.archive, web, now: t.now, pauseMs: 0, log: (event, fields) => t.log.push({ event, fields }) });
  return { t, admin: await signInAdmin(t), web, kicks: () => kicks, copies };
}
const rows = (w: World, sql: string, args: unknown[] = []) => w.t.db.query<Record<string, any>>(sql, args);
const cite = async (w: World, url: string, title = 'Burials of the chapel') => (await w.admin.post('/api/admin/sources', { title, url })).body.source.n as number;
const state = async (w: World, n: number) => (await rows(w, 'SELECT state, attempts, reason, http_status, next_at FROM fh.source_fetch WHERE source_id = $1', [`s${n}`]))[0];
const files = (w: World, n: number, all = false) => rows(w, `SELECT id, role, s3_key, content_type, bytes, sha256, added_by, hidden_at FROM fh.source_file WHERE source_id = $1 ${all ? '' : 'AND hidden_at IS NULL'} ORDER BY role DESC`, [`s${n}`]);
const listed = async (w: World) => (await w.admin.get('/api/admin/source-copies')).body;

describe('reading a fetched file', () => {
  it('keeps a page with its readable text: no menu, script or style; paragraphs apart, rows on lines', () => {
    const r = read(PAGE);
    expect(r).toMatchObject({ ok: true, ext: 'html', title: 'Burials 1850' });
    expect(r.ok && r.text).toBe(`Burials\n\n${LONG.trim()}\n\nAbel Rowan | 1850`);
    expect(pageText('<p>Caf&eacute; &amp; mill<br>1850</p><ul><li>One</li><li>Two</li></ul><pre>a\n  b</pre>').text).toBe('Café & mill\n1850\n\nOne\nTwo\n\na\nb');
    // a menu that is never closed does not take the page with it
    expect(pageText(`<nav><a>Home</a><p>${LONG}</p>`).text).toContain(LONG.trim());
  });

  it('goes by the bytes: PDF, pictures and plain text; anything else is not kept', () => {
    expect(readWebFile(pdf(), AT, AT)).toEqual({ ok: true, ext: 'pdf' });
    expect(readWebFile(jpeg(), AT, AT)).toEqual({ ok: true, ext: 'jpg' });
    expect(read(LONG)).toMatchObject({ ok: true, ext: 'txt' });
    // a picture that is markup is no picture
    expect(read(`<svg xmlns="x"><script>1</script><desc>${LONG}</desc></svg>`)).toMatchObject({ ext: 'txt' });
    expect(readWebFile(new Uint8Array(Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(900)])), AT, AT)).toEqual({ ok: false, reason: 'unsupported' });
    expect(readWebFile(jpeg().subarray(0, 60), AT, AT)).toEqual({ ok: false, reason: 'empty' });
    expect(readWebFile(new Uint8Array(), AT, AT)).toEqual({ ok: false, reason: 'empty' });
    expect(readWebFile(bytes('<html>' + 'a '.repeat(MAX_PAGE_BYTES / 2)), AT, AT)).toEqual({ ok: false, reason: 'too-large' });
  });

  it('reads the charset a page names, and an old one it does not name', () => {
    const latin = (head: string) => new Uint8Array(Buffer.from(`<html><head>${head}</head><body><p>Café ${LONG}</p>`, 'latin1'));
    for (const head of ['<meta charset="iso-8859-1">', '<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">', '<meta charset="no-such">', '']) {
      const r = readWebFile(latin(head), AT, AT);
      expect(r.ok && r.text?.startsWith('Café The register'), head).toBe(true);
    }
  });

  it('refuses walls, consent pages, login forms, a "not found" served as a page and next to nothing', () => {
    expect(why(html('<p>Checking your browser before accessing records.example.</p>', 'Just a moment...'))).toBe('blocked');
    expect(why(html(`<p>Please wait.</p><script>window._cf_chl_opt={}</script>`, ''))).toBe('blocked');
    expect(why(html(`<h1>Access Denied</h1><p>You do not have permission. Reference 18.</p>`, ''))).toBe('blocked');
    expect(why(html('<p>Before you continue: we and our partners use cookies. Accept all. Reject all.</p>'))).toBe('consent');
    expect(why(html(`<p>${LONG}</p>`), AT, 'https://consent.records.example/?continue=1')).toBe('consent');
    expect(why(html('<h1>Members</h1><form><input name="u"><input type="password" name="p"></form>'))).toBe('login');
    expect(why(html(`<p>${LONG}</p>`), AT, 'https://records.example/account/login?next=1')).toBe('login');
    expect(why(html('<p>Sorry, the page could not be found.</p>'))).toBe('not-found');
    expect(why(html(`<p>${LONG}</p>`, '404 Not Found'))).toBe('not-found');
    expect(why(html('<div id="root"></div>'))).toBe('empty');
  });

  it('takes a real page at its word, whatever it mentions', () => {
    expect(why(html(`<p>The church no longer exists and her burial record was not found. ${LONG}</p>`))).toBeNull();
    expect(why(html(`<p>Create account | Log in</p><p>${LONG}</p><p>Please log in to comment.</p>`))).toBeNull();
    expect(why(html(`<p>He was denied access to the captcha museum. Access denied, said the sign. ${LONG.repeat(4)}</p>`))).toBeNull();
    expect(why(html(`<p>${LONG}</p>`), 'https://records.example/login-lists/1850', 'https://records.example/login-lists/1850/')).toBeNull();
  });
});

describe('the archive keys', () => {
  it('are ones the API takes, whatever the address, and a page is handed over as a download', () => {
    for (const url of [AT, 'https://www.Records.example/a', 'https://xn--caf-dma.example/', 'https://a--..b.example/', 'https://-x_y.example/', `https://${'long.'.repeat(30)}example/`, 'nothing']) {
      const key = webCopyKey(url, 'ab'.repeat(32), 'html');
      expect(copyPath(key), key).toBe(key);
      expect(copyDelivery(key)).toMatchObject({ contentType: 'application/octet-stream', disposition: expect.stringMatching(/^attachment; /) });
    }
    expect(webCopyKey('https://www.records.example/a', 'ab'.repeat(32), 'pdf')).toBe('web/records.example-abababababababab.pdf');
    for (const bad of ['web/a.html', 'web/x-abababababababab.svg', 'web/x-abababababababab.js', 'web/../sources/a-abababababababab.txt', 'web/b/x-abababababababab.txt']) expect(copyPath(bad), bad).toBeNull();
  });

  it('the local server keeps them in its own folder and nowhere else', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fh-web-'));
    try {
      const store = new FileArchiveStore('/local-archive/', dir);
      const key = 'web/records.example-abababababababab.pdf';
      await store.putBytes(key, pdf());
      expect(await store.head(key)).toEqual({ size: pdf().length });
      expect(await store.presign(key, { expiresIn: 300, signingDate: new Date() })).toBe(`/local-archive/${key}`);
      expect(await store.remove(key)).toBe(1);
      for (const bad of ['sources/scan-a.pdf', 'sources/0001-a.html', 'web/other.html']) await expect(store.putBytes(bad, pdf()), bad).rejects.toThrow('AccessDenied');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a copy of a source an administrator adds', () => {
  it('is asked for when the source is added, fetched once and shown wherever copies are', async () => {
    const w = await world();
    w.web.pages.set(AT, PAGE);
    const n = await cite(w, AT);
    expect(w.kicks()).toBe(1);
    expect(w.web.asked).toEqual([]);
    expect(await listed(w)).toMatchObject({ kept: 0, missing: [{ n, url: AT, state: 'wanted', reason: null, attempts: 0 }] });

    expect(await w.copies.run()).toEqual({ kept: 1, failed: 0, skipped: 0 });
    expect(w.web.asked).toEqual([AT]);
    const kept = await files(w, n);
    expect(kept).toEqual([
      expect.objectContaining({ role: 'saved-page', content_type: 'text/html', added_by: 'web', bytes: bytes(PAGE).length, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }),
      expect.objectContaining({ role: 'page-text', content_type: 'text/plain' }),
    ]);
    // the page as it came, under a type that is no page's; its text begins with where it is from
    expect(Buffer.from(await w.t.archive.getBytes(kept[0]!.s3_key)).toString()).toBe(PAGE);
    expect(w.t.archive.files.get(kept[0]!.s3_key)!.contentType).toBe('application/octet-stream');
    expect(Buffer.from(await w.t.archive.getBytes(kept[1]!.s3_key)).toString()).toMatch(/^Burials 1850\nhttps:\/\/records\.example\/burials\/1850\nSaved \d{4}-\d\d-\d\d\n\nBurials\n\n/);

    const member = await signUpRelative(w.t, await inviteFor(w.t), 'rel@example.org');
    const source = (await member.get(`/api/sources/${n}`)).body.source;
    expect(source).toMatchObject({ copy: ['text', 'file'], kept: 1 });
    expect((await member.get(`/api/sources/${n}/files`)).body.files.map((f: { role: string }) => f.role).sort()).toEqual(['page-text', 'saved-page']);
    const link = async (kind: string) => new URL((await member.get(`/api/sources/${n}/copy?kind=${kind}`)).headers.location as string);
    expect(decodeURIComponent((await link('file')).href)).toMatch(/archive\.invalid\/web\/records\.example-[0-9a-f]{16}\.html.*attachment/);
    expect(decodeURIComponent((await link('text')).href)).toMatch(/\.txt.*text\/plain/);
    expect(await listed(w)).toEqual({ kept: 1, missing: [] });
    // nothing more to do, and nothing of the source in the log
    expect(await w.copies.run()).toEqual({ kept: 0, failed: 0, skipped: 0 });
    expect(w.web.asked).toHaveLength(1);
    expect(JSON.stringify(w.t.log)).not.toMatch(/records\.example|Burials/);
  });

  it('asks over https for an address that was cited as http, and leaves the source its address', async () => {
    const w = await world();
    const cited = AT.replace('https://', 'http://');
    w.web.pages.set(AT, PAGE);
    const n = await cite(w, cited);
    expect(await w.copies.run()).toEqual({ kept: 1, failed: 0, skipped: 0 });
    expect(w.web.asked).toEqual([AT]);
    expect((await rows(w, 'SELECT url FROM fh.source WHERE id = $1', [`s${n}`]))[0]!.url).toBe(cited);
    expect(await listed(w)).toEqual({ kept: 1, missing: [] });
  });

  it('keeps a PDF as it is, whatever type its server gives it', async () => {
    const w = await world();
    w.web.pages.set(AT, pdf());
    const n = await cite(w, AT);
    await w.copies.run();
    expect(await files(w, n)).toEqual([expect.objectContaining({ role: 'saved-page', content_type: 'application/pdf', s3_key: expect.stringMatching(/\.pdf$/) })]);
    expect((await w.admin.get(`/api/sources/${n}`)).body.source.copy).toEqual(['file']);
  });

  it('is not asked for without an address, and what goes wrong with asking never reaches the request', async () => {
    const w = await world();
    await w.admin.post('/api/admin/sources', { title: 'A family bible' });
    expect(w.kicks()).toBe(0);
    expect((await listed(w)).missing).toEqual([]);

    const broken = await world(async () => {
      throw Object.assign(new Error('https://secret.example'), { name: 'TooManyRequests' });
    });
    const r = await broken.admin.post('/api/admin/sources', { title: 'Burials', url: AT });
    expect(r.status).toBe(200);
    expect(broken.t.log.filter((l) => l.event === 'source_copies_not_started')).toEqual([{ event: 'source_copies_not_started', fields: { name: 'TooManyRequests' } }]);

    const slow = await world(() => new Promise(() => undefined));
    const before = Date.now();
    expect((await slow.admin.post('/api/admin/sources', { title: 'Burials', url: AT })).status).toBe(200);
    expect(Date.now() - before).toBeLessThan(4000);
  });
});

describe('every way a source with an address comes in', () => {
  const ref = (name: string) => ({ title: `Page of ${name}`, url: `https://records.example/${name}` });
  const wants = async (w: World) => (await listed(w)).missing.map((m: { url: string }) => m.url.split('/').pop());
  const approveAll = async (w: World) => {
    for (const s of await rows(w, "SELECT id FROM fh.suggestion WHERE status = 'pending'")) {
      const r = await w.admin.post(`/api/admin/suggestions/${s.id}/decision`, { decision: 'approve' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
  };

  it('a story: at once from an administrator, from a member only once it is published', async () => {
    const w = await world();
    const member = await signUpRelative(w.t, await inviteFor(w.t), 'rel@example.org');
    const story = (name: string) => ({ title: `The ${name}`, summary: 'How it was sold', markdown: 'They sold it.[^a]', sources: [{ ref: 'a', ...ref(name) }] });
    expect((await w.admin.post('/api/stories', story('mill'))).status).toBe(200);
    expect([await wants(w), w.kicks()]).toEqual([['mill'], 1]);
    await member.post('/api/stories', story('forge'));
    expect([await wants(w), w.kicks()]).toEqual([['mill'], 1]);
    await approveAll(w);
    expect([(await wants(w)).sort(), w.kicks()]).toEqual([['forge', 'mill'], 2]);
  });

  it('a finding, a life story and a record sent by an assistant, when they are kept', async () => {
    const w = await world();
    const member = await signUpRelative(w.t, await inviteFor(w.t), 'rel@example.org');
    const tool = async (c: Client, args: Record<string, unknown>, admin = false) => {
      const token = (await c.post('/api/me/tokens', { label: 'Agent', admin })).body.token as string;
      const headers = { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' };
      const { result } = (await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_person', arguments: asAssistant('update_person', args) } }, { csrf: false, origin: null, cookies: false, headers })).body;
      expect(result.isError, JSON.stringify(result).slice(0, 400)).toBeFalsy();
    };
    const born = { op: 'fields', fields: { born: { d: '4 May 1950' } } };
    await tool(member, { personId: 'gus', summary: 'What the register says', sources: [ref('finding')], changes: [born] });
    expect([await wants(w), w.kicks()]).toEqual([[], 0]);
    await approveAll(w);
    expect(await wants(w)).toEqual(['finding']);

    // an administrator's own assistant: kept at once
    await tool(w.admin, { personId: 'gus', summary: 'His life', sources: [{ ref: 'a', ...ref('life') }], changes: [{ op: 'fields', fields: { narrative: '# A beekeeper.\n\nHe kept bees.[^a]' } }] }, true);
    await tool(member, { personId: 'gus', summary: 'His office', sources: [ref('record')], records: [{ type: 'milestone', kind: 'office', title: 'Parish clerk', date: '1970' }] });
    expect(await wants(w)).toEqual(['life', 'finding']);
    await approveAll(w);
    expect(await wants(w)).toEqual(['record', 'life', 'finding']);
  });

  it('a change by patch an administrator approves (addSource)', async () => {
    const w = await world();
    const member = await signUpRelative(w.t, await inviteFor(w.t), 'rel@example.org');
    const sent = await member.post('/api/suggestions', { kind: 'correction', personId: 'gus', summary: 'A burial', details: 'He is in the register.', sources: [ref('patch')] });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(await wants(w)).toEqual([]);
    const r = await w.admin.post(`/api/admin/suggestions/${sent.body.suggestion.id}/decision`, { decision: 'approve', patch: [{ op: 'addSource', source: ref('patch'), personIds: ['gus'] }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await wants(w)).toEqual(['patch']);
    expect(w.kicks()).toBe(1);
  });

  it('never one of the research, however often it is imported; and an import leaves the site\'s copies alone', async () => {
    const w = await world();
    w.web.pages.set(AT, PAGE);
    const n = await cite(w, AT);
    await w.copies.run();
    const before = [await files(w, n, true), await state(w, n)];
    const raw = fixtureRaw();
    raw.sources[1] = { ...raw.sources[1]!, url: 'https://records.example/moved' };
    (raw.sources as unknown[]).push({ ...raw.sources[0]!, n: 7, title: 'A new book', url: 'https://records.example/new' });
    raw.journeys = { sources: [{ key: 'k', title: 'A passenger list', url: 'https://records.example/ship' }], journeys: [] };
    await reimport(w.t, raw);
    expect((await rows(w, "SELECT 1 FROM fh.source WHERE url LIKE '%/ship'")).length).toBe(1);
    await w.copies.run();
    expect(w.web.asked).toEqual([AT]);
    expect([await files(w, n, true), await state(w, n)]).toEqual(before);
    expect((await listed(w)).missing).toEqual([]);
    expect((await w.admin.post('/api/admin/source-copies/5/retry', {})).body.error).toBe('research_source');
  });
});

describe('when a page cannot be had', () => {
  it('tries again after hours, then days, and gives up with the reason', async () => {
    const w = await world();
    w.web.pages.set(AT, new WebFetchError('status', 503));
    const n = await cite(w, AT);
    for (const [i, wait] of RETRY_AFTER_MS.entries()) {
      expect(await w.copies.run()).toMatchObject({ failed: 1 });
      expect(await state(w, n)).toMatchObject({ state: 'waiting', attempts: i + 1, reason: 'status', http_status: 503 });
      w.t.advance(wait - 1000);
      expect(await w.copies.run()).toEqual({ kept: 0, failed: 0, skipped: 0 });
      w.t.advance(1000);
    }
    await w.copies.run();
    expect(await state(w, n)).toMatchObject({ state: 'given-up', attempts: MAX_ATTEMPTS, next_at: null });
    w.t.advance(1000 * HOUR);
    await w.copies.run();
    expect(w.web.asked).toHaveLength(MAX_ATTEMPTS);
    // (weeks have gone by: the session with them)
    const admin = new Client(w.t.app);
    await signIn(w.t, admin, ADMIN_EMAIL);
    expect((await admin.get('/api/admin/source-copies')).body.missing).toEqual([expect.objectContaining({ n, state: 'given-up', reason: 'status', httpStatus: 503, attempts: MAX_ATTEMPTS, nextAt: null })]);

    // an administrator asks for another try, and the page is there by now
    const kicks = w.kicks();
    expect((await admin.post(`/api/admin/source-copies/${n}/retry`, {})).body).toEqual({ ok: true, state: 'wanted' });
    expect(w.kicks()).toBe(kicks + 1);
    w.web.pages.set(AT, PAGE);
    expect(await w.copies.run()).toMatchObject({ kept: 1 });
    expect((await admin.post(`/api/admin/source-copies/${n}/retry`, {})).body.error).toBe('has_copy');
  });

  it('does not try again what would end the same way, and keeps nothing of a wall', async () => {
    const w = await world();
    const cases: [string, string | Uint8Array | WebFetchError, string, string][] = [
      ['a', new WebFetchError('bad_url'), 'given-up', 'bad-address'],
      ['b', new WebFetchError('not_public'), 'given-up', 'not-public'],
      ['c', new WebFetchError('too_large'), 'given-up', 'too-large'],
      ['d', new Uint8Array(900), 'given-up', 'unsupported'],
      ['e', new WebFetchError('timeout'), 'waiting', 'timeout'],
      ['f', html('<p>Please wait.</p>', 'Just a moment...'), 'waiting', 'blocked'],
    ];
    const numbers = new Map<string, number>();
    for (const [name, answer] of cases) {
      w.web.pages.set(`https://${name}.example/x`, answer);
      numbers.set(name, await cite(w, `https://${name}.example/x`, `Page ${name}`));
    }
    expect(await w.copies.run()).toMatchObject({ kept: 0, failed: cases.length });
    for (const [name, , then, reason] of cases) expect(await state(w, numbers.get(name)!), name).toMatchObject({ state: then, reason });
    expect(w.t.archive.files.size).toBe(0);
    expect(await rows(w, "SELECT 1 FROM fh.source_file WHERE added_by = 'web'")).toEqual([]);
    expect(w.t.log.at(-1)).toMatchObject({ event: 'source_copies', fields: { failed: 6, reasons: { blocked: 1, timeout: 1 } } });
  });

  it('every reason the code gives is one the table takes', async () => {
    const w = await world();
    for (const reason of COPY_FAILURES) await w.t.db.execute("INSERT INTO fh.source_fetch (source_id, url, state, reason) VALUES ($1, $2, 'given-up', $1)", [reason, AT]);
    await expect(w.t.db.execute("INSERT INTO fh.source_fetch (source_id, url, state, reason) VALUES ('x', 'x', 'given-up', 'x')")).rejects.toThrow();
  });

  it('is tried again when the archive does not take the file', async () => {
    const w = await world();
    w.web.pages.set(AT, PAGE);
    const n = await cite(w, AT);
    w.t.archive.putBytes = () => Promise.reject(new Error('SlowDown'));
    await w.copies.run();
    expect(await state(w, n)).toMatchObject({ state: 'waiting', reason: 'storage' });
    expect(await files(w, n, true)).toEqual([]);
  });
});

describe('one source, many runs', () => {
  it('fetches an address once for all the sources that cite it, and never twice at the same time', async () => {
    const w = await world();
    const a = await cite(w, AT);
    const b = await cite(w, `${AT}/#top`, 'The same page');
    let other: unknown;
    w.web.pages.set(`${AT}/#top`, async () => void (other = await w.copies.run()));
    expect(await w.copies.run()).toEqual({ kept: 2, failed: 0, skipped: 0 });
    expect(other).toEqual({ kept: 0, failed: 0, skipped: 0 });
    expect(w.web.asked).toHaveLength(1);
    expect((await files(w, a)).map((f) => f.s3_key)).toEqual((await files(w, b)).map((f) => f.s3_key));

    const both = await cite(w, 'https://records.example/two');
    w.web.pages.set('https://records.example/two', PAGE);
    const runs = await Promise.all([w.copies.run(), w.copies.run()]);
    expect(runs.reduce((n, r) => n + r.kept, 0)).toBe(1);
    expect((await files(w, both, true)).length).toBe(2);
  });

  it('comes back to a source a run left half-way, and not for ever', async () => {
    const w = await world();
    const n = await cite(w, AT);
    w.web.pages.set(AT, PAGE);
    const dies = createSourceCopyService({ db: w.t.db, archive: w.t.archive, web: { get: () => new Promise(() => undefined) }, now: w.t.now });
    for (let i = 1; i <= MAX_ATTEMPTS; i++) {
      void dies.run();
      await expect.poll(async () => (await state(w, n))?.attempts).toBe(i);
      expect(await w.copies.run()).toEqual({ kept: 0, failed: 0, skipped: 0 });
      expect((await w.copies.retry(n))).toBe('trying');
      w.t.advance(16 * 60_000);
    }
    await w.copies.run();
    expect(await state(w, n)).toMatchObject({ state: 'given-up', reason: 'interrupted', attempts: MAX_ATTEMPTS });
    expect(w.web.asked).toEqual([]);
  });

  it('shows the copies it kept even when a later page ends the run', async () => {
    const w = await world();
    const version = async () => Number((await rows(w, 'SELECT version FROM fh.tree_version'))[0]!.version);
    await cite(w, 'https://records.example/never', 'A page that ends the run');
    const good = await cite(w, AT);
    w.web.pages.set(AT, PAGE);
    // never answers: to the run this is the function killed in the middle of the page
    w.web.pages.set('https://records.example/never', () => new Promise<void>(() => {}));
    const before = await version();
    void w.copies.run();
    await expect.poll(() => w.web.asked.length).toBe(2);
    expect((await state(w, good))?.state).toBe('kept');
    expect(await version()).toBeGreaterThan(before);
  });

  it('takes a page a run ended on after all the others', async () => {
    const w = await world();
    const bad = await cite(w, 'https://records.example/bad');
    const other = await cite(w, AT);
    const failed = 'INSERT INTO fh.source_fetch (source_id, url, state, attempts, next_at) VALUES ($1, $2, $3, 1, $4)';
    await rows(w, failed, [`s${bad}`, 'https://records.example/bad', 'trying', new Date(w.t.now() - 2 * HOUR).toISOString()]);
    await rows(w, failed, [`s${other}`, AT, 'waiting', new Date(w.t.now() - HOUR).toISOString()]);
    w.web.pages.set(AT, PAGE);
    await w.copies.run({ addresses: 1 });
    expect(w.web.asked).toEqual([AT]);
  });

  it('stops at its number of addresses and at its time, and leaves the rest for the next', async () => {
    const w = await world();
    for (let i = 0; i < 5; i++) {
      const url = `https://records.example/${i}`;
      w.web.pages.set(url, async () => void w.t.advance(60_000));
      await cite(w, url, `Page ${i}`);
    }
    expect(await w.copies.run({ addresses: 2 })).toMatchObject({ kept: 2 });
    expect(await w.copies.run({ ms: 100_000 })).toMatchObject({ kept: 2 });
    expect(await w.copies.run()).toMatchObject({ kept: 1 });
  });
});

describe('when the source changes', () => {
  it('fetches a new address, and the copy of the old one steps back', async () => {
    const w = await world();
    w.web.pages.set(AT, PAGE);
    const n = await cite(w, AT);
    await w.copies.run();
    const old = await files(w, n);
    // another title is no new address
    await w.admin.patch(`/api/admin/sources/${n}`, { title: 'Burials, 1850' });
    expect(await w.copies.run()).toEqual({ kept: 0, failed: 0, skipped: 0 });
    const moved = 'https://records.example/moved';
    await w.admin.patch(`/api/admin/sources/${n}`, { url: moved });
    expect((await listed(w)).missing).toEqual([expect.objectContaining({ n, state: 'wanted', olderCopy: true, reason: null })]);
    // until the new page is had, the old copy stays
    await w.copies.run();
    expect(await files(w, n)).toEqual(old);
    w.web.pages.set(moved, pdf());
    w.t.advance(RETRY_AFTER_MS[0]);
    await w.copies.run();
    expect((await files(w, n)).map((f) => f.content_type)).toEqual(['application/pdf']);
    expect((await files(w, n, true)).filter((f) => f.hidden_at !== null)).toHaveLength(2);
  });

  it('changed or taken back while its page is being fetched, it gets no copy of the wrong page', async () => {
    const w = await world();
    const n = await cite(w, AT);
    const moved = 'https://records.example/moved';
    w.web.pages.set(moved, PAGE.replace('Abel', 'Clara'));
    w.web.pages.set(AT, async () => void (await w.admin.patch(`/api/admin/sources/${n}`, { url: moved })));
    expect(await w.copies.run()).toEqual({ kept: 0, failed: 0, skipped: 1 });
    expect(await files(w, n, true)).toEqual([]);
    expect(await w.copies.run()).toMatchObject({ kept: 1 });
    expect(w.web.asked).toEqual([AT, moved]);

    const undone = await cite(w, 'https://records.example/undone', 'By mistake');
    const entry = (await rows(w, "SELECT id FROM fh.change_log WHERE row_id = $1 AND action = 'create'", [`s${undone}`]))[0]!;
    w.web.pages.set('https://records.example/undone', async () => void expect((await w.admin.post(`/api/admin/changes/${entry.id}/undo`, {})).status).toBe(200));
    expect(await w.copies.run()).toEqual({ kept: 0, failed: 0, skipped: 1 });
    expect(await state(w, undone)).toBeUndefined();
    // the number goes to the next source, whose page is a new one
    const next = await cite(w, 'https://records.example/next');
    expect(next).toBe(undone);
    expect((await listed(w)).missing).toEqual([expect.objectContaining({ n: next, state: 'wanted' })]);
  });

  it('a copy an administrator hides or removes is not fetched again unless asked for', async () => {
    const w = await world();
    w.web.pages.set(AT, PAGE);
    const n = await cite(w, AT);
    await w.copies.run();
    const [page, text] = await files(w, n);
    const act = async (path: string, id: string) => expect((await w.admin.post(`/api/admin/${path}`, { kind: 'source-file', id, reason: 'Not the page' })).status).toBe(200);
    await act('hide', page!.id);
    expect((await w.admin.get(`/api/sources/${n}`)).body.source).toMatchObject({ copy: ['text'], kept: 1 });
    await act('remove', text!.id);
    expect(w.t.archive.files.has(text!.s3_key)).toBe(false);
    const source = (await w.admin.get(`/api/sources/${n}`)).body.source;
    expect([source.copy, source.kept]).toEqual([undefined, undefined]);
    expect((await listed(w)).missing).toEqual([expect.objectContaining({ n, state: 'removed' })]);
    await w.copies.run();
    expect(w.web.asked).toHaveLength(1);
    // asked for: the same bytes come back under the same names
    expect((await w.admin.post(`/api/admin/source-copies/${n}/retry`, {})).status).toBe(200);
    await w.copies.run();
    expect((await files(w, n)).map((f) => f.id)).toEqual([page!.id, text!.id]);
  });
});

describe('the administrator\'s routes', () => {
  it('are for administrators, and say what cannot be tried', async () => {
    const w = await world();
    const member = await signUpRelative(w.t, await inviteFor(w.t), 'rel@example.org');
    const n = (await w.admin.post('/api/admin/sources', { title: 'A family bible' })).body.source.n;
    expect((await member.get('/api/admin/source-copies')).status).toBe(403);
    expect((await member.post(`/api/admin/source-copies/${n}/retry`, {})).status).toBe(403);
    for (const [of, status, code] of [[n, 409, 'no_address'], [999, 404, 'not_found'], ['x', 404, 'not_found']] as const) {
      const r = await w.admin.post(`/api/admin/source-copies/${of}/retry`, {});
      expect([r.status, r.body.error]).toEqual([status, code]);
    }
  });
});

describe('the copy function\'s database role', () => {
  it('sees sources and their files, and nothing else of the record', async () => {
    const w = await world();
    const may = async (table: string, what: string) => (await rows(w, `SELECT has_table_privilege('fh_copier', 'fh.${table}', '${what}') AS ok`))[0]!.ok;
    for (const [table, what] of [['source', 'SELECT'], ['source', 'UPDATE'], ['source_file', 'INSERT'], ['source_fetch', 'DELETE'], ['tree_version', 'UPDATE']]) expect(await may(table!, what!), table).toBe(true);
    for (const [table, what] of [['person', 'SELECT'], ['account', 'SELECT'], ['change_log', 'SELECT'], ['suggestion', 'SELECT'], ['source', 'INSERT'], ['source', 'DELETE'], ['source_file', 'DELETE']]) expect(await may(table!, what!), `${table} ${what}`).toBe(false);
    // what a run does is within those rights
    w.web.pages.set(AT, PAGE);
    const n = await cite(w, AT);
    const down = await cite(w, 'https://records.example/down');
    await w.t.db.execute('SET ROLE fh_copier');
    try {
      expect(await w.copies.run()).toMatchObject({ kept: 1, failed: 1 });
    } finally {
      await w.t.db.execute('RESET ROLE');
    }
    expect((await files(w, n)).length).toBe(2);
    expect(await state(w, down)).toMatchObject({ state: 'waiting' });
  });
});

describe('how much is fetched and kept for one account', () => {
  const links = (from: number, n: number, host = 'files.example.org') => Array.from({ length: n }, (_x, i) => ({ kind: 'link', title: `Page ${from + i}`, url: `https://${host}/${from + i}.pdf` }));
  const event = (i: number) => ({ op: 'life-add', item: { type: 'event', kind: 'other', title: `Something ${i}`, date: '1990' } });
  const version = async (w: World) => Number((await rows(w, 'SELECT version FROM fh.tree_version'))[0]!.version);
  const wanted = async (w: World) => (await listed(w)).missing.filter((m: { state: string }) => m.state === 'wanted').length as number;

  it('a member has thirty pages a day; the rest are recorded with their link and left to an administrator', async () => {
    const w = await world();
    const lee = await signUpRelative(w.t, await inviteFor(w.t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
    const add = (i: number, sources: unknown[], who = lee, page = 'lee') => who.post(`/api/people/${page}/profile/changes`, { op: event(i), sources });
    expect((await add(0, links(0, MAX_SOURCE_REFS + 1))).body).toMatchObject({ error: 'invalid_source', message: expect.stringContaining('at most 10') });
    for (let i = 0; i < 4; i++) expect((await add(i, links(i * 10, 10))).body.applied, String(i)).toBe(true);
    const { missing } = await listed(w);
    expect(missing).toHaveLength(40);
    expect(await wanted(w)).toBe(COPIES_PER_DAY);
    const over = missing.filter((m: { state: string }) => m.state !== 'wanted');
    expect(over).toHaveLength(10);
    expect(over[0]).toMatchObject({ state: 'given-up', attempts: 0, reason: null, url: expect.stringMatching(/^https:\/\/files\.example\.org\/3\d\.pdf$/) });
    // the log says which they were
    expect((await w.admin.get('/api/admin/changes?table=web-file')).body.changes.filter((c: any) => c.fetch.outcome === 'over-allowance')).toHaveLength(10);
    for (const m of missing) w.web.pages.set(m.url, pdf());
    await w.copies.run();
    expect(w.web.asked).toHaveLength(30);
    // asked for by an administrator it is fetched; and the next day the member has thirty again
    expect((await w.admin.post(`/api/admin/source-copies/${over[0].n}/retry`)).status).toBe(200);
    w.t.advance(24 * HOUR);
    await w.copies.run();
    expect(w.web.asked).toHaveLength(31);
    expect(w.web.asked.at(-1)).toBe(over[0].url);
    const next = new Client(w.t.app);
    await signIn(w.t, next, 'lee@family.test');
    expect((await add(5, links(50, 5), next)).body.applied).toBe(true);
    await w.copies.run();
    expect(w.web.asked).toHaveLength(36);
  });

  it('what an administrator adds or lets in counts too, to a higher number', async () => {
    const w = await world();
    const lee = await signUpRelative(w.t, await inviteFor(w.t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
    for (let i = 0; i < 4; i++) {
      const sent = await lee.post('/api/people/gus/profile/changes', { op: event(i), sources: links(i * 10, 10) });
      expect((await w.admin.post(`/api/admin/suggestions/${sent.body.change.id}/decision`, { decision: 'approve' })).status).toBe(200);
    }
    expect(await wanted(w)).toBe(40);
    const sub = (await w.admin.get('/api/me')).body.user.sub;
    await w.t.db.execute("INSERT INTO fh.change_log (id, at, account_id, actor, table_name, row_id, action, detail, created_at, updated_at) SELECT 'x' || i, $1, $2, 'account', 'web-file', 'a.example', 'web-copy-wanted', '{\"outcome\": \"to-copy\"}', $1, $1 FROM generate_series(1, $3::int) i", [new Date(w.t.now()).toISOString(), sub, ADMIN_COPIES_PER_DAY - 1]);
    const [last, over] = [await cite(w, 'https://records.example/last'), await cite(w, 'https://records.example/over', 'One too many')];
    expect(await state(w, last)).toBeUndefined();
    expect(await state(w, over)).toMatchObject({ state: 'given-up', attempts: 0, reason: null });
  });

  it('past so many bytes a day its pages wait for the next', async () => {
    const w = await world();
    const big = new Uint8Array(Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(14 * 1024 * 1024, 7)]));
    const n: number[] = [];
    for (let i = 0; i < 16; i++) {
      n.push(await cite(w, `https://records.example/${i}.pdf`, `Page ${i}`));
      w.web.pages.set(`https://records.example/${i}.pdf`, big);
    }
    const fits = Math.ceil(BYTES_PER_DAY / big.length);
    expect(await w.copies.run()).toEqual({ kept: fits, failed: 0, skipped: 16 - fits });
    // (newest first)
    expect(await state(w, n[0]!)).toMatchObject({ state: 'waiting', attempts: 0, reason: null });
    // a second run the same day starts from what the first has kept
    n.push(await cite(w, 'https://records.example/16.pdf', 'Page 16'));
    w.web.pages.set('https://records.example/16.pdf', big);
    expect(await w.copies.run()).toEqual({ kept: 0, failed: 0, skipped: 1 });
    w.t.advance(24 * HOUR);
    expect(await w.copies.run()).toEqual({ kept: 17 - fits, failed: 0, skipped: 0 });
  });

  it('a run moves the version of the record with its first copy and at most once a minute, and the next run announces what one left', async () => {
    const w = await world();
    for (let i = 0; i < 30; i++) {
      await cite(w, `https://records.example/${i}.pdf`, `Page ${i}`);
      w.web.pages.set(`https://records.example/${i}.pdf`, async () => void w.t.advance(5000));
    }
    let before = await version(w);
    expect((await w.copies.run()).kept).toBe(30);
    // 150 seconds: with the first, after one minute, after two, and at the end
    expect((await version(w)) - before).toBe(4);
    // killed in the middle of its second page: the first is announced already; killed in the third, the second is told of by the next run
    await cite(w, 'https://records.example/never', 'A page that ends the run');
    w.web.pages.set('https://records.example/never', () => new Promise<void>(() => {}));
    for (const x of ['a', 'b']) {
      await cite(w, `https://records.example/${x}.pdf`, `Page ${x}`);
      w.web.pages.set(`https://records.example/${x}.pdf`, async () => void w.t.advance(1000));
    }
    before = await version(w);
    void w.copies.run();
    await expect.poll(() => w.web.asked.at(-1)).toBe('https://records.example/never');
    expect((await version(w)) - before).toBe(1);
    await w.copies.run();
    expect((await version(w)) - before).toBe(2);
    await w.copies.run();
    expect((await version(w)) - before).toBe(2);
  });

  it('every change of a set that applies at once counts toward the changes to one\'s own page', async () => {
    const w = await world();
    const lee = await signUpRelative(w.t, await inviteFor(w.t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
    const user = (await w.t.app.deps.sessions.fromRequest({ headers: {}, cookies: Object.fromEntries([...lee.jar].map(([k, v]) => [k, v.value])) } as never)) as any;
    const set = (i: number, n: number, dryRun = false) => w.t.app.deps.profileEdits.submitSet(user.user, 'lee', { summary: 'My years', changes: Array.from({ length: n }, (_x, k) => ({ op: event(i * 100 + k), sources: [{ kind: 'self' }] })) }, { via: 'web', dryRun });
    for (let i = 0; i < 2; i++) expect((await set(i, 40)).results.every((r) => r.outcome === 'applied')).toBe(true);
    await set(2, 40, true);
    await expect(set(3, 21)).rejects.toMatchObject({ code: 'too_many_changes' });
    expect((await lee.post('/api/people/lee/profile/changes', { op: event(9), sources: [{ kind: 'self' }] })).body.error).toBe('too_many_changes');
  });
});
