/* Second pass of the source archive: get a copy of what plain downloading could not.

   usage: npx tsx tools/archive-fallback.ts [--limit N] [--no-browser] [--workspace <dir>]   (after tools/archive.ts)

   For every source still listed in archive/browser-todo.json, in this order:
     0. the page itself again, one request at a time per site with a pause (many sites refuse bursts);
     1. the Internet Archive's snapshot, when one exists: the page exactly as it was captured
        (web.archive.org/web/<stamp>id_/<url>), saved as NNNN-<slug>.wayback.<ext> plus readable .txt;
     2. the page as a real browser renders it (headless Chrome): the rendered HTML (.rendered.html), its
        readable text (.txt) and a printed PDF (.pdf). This gets pages that need JavaScript or that turn
        away non-browser clients. Pages behind a sign-in, a paywall or a bot check stay uncopied: their
        text is recognised and the copy is discarded, so a login page is never recorded as the source.
   archive/index.json gains `wayback_file`, `browser_file`, `browser_pdf`, `text`; the link itself is
   always kept. Downloaded files are stored only: nothing here opens or runs them. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { baseName, browserArgs, fetchable, folderSize, readText, sizeOf, slug } from './lib/archive-lib.ts';
import type { ArchiveIndex, ArchiveRecord, TodoItem } from './lib/archive-lib.ts';
import { inOrder, isPublicWebAddress, mediaType, request, sleep, today, UA, urlHost } from './lib/download.ts';
import { head, length, toText } from './lib/html-text.ts';
import { readJson, writeJson } from './lib/json-out.ts';
import { arg, resolve } from './lib/workspace.ts';

process.chdir(resolve().workspace);   // every path below, and every path in index.json, is relative to the workspace

/** The first place on PATH that has a program of this name, or ''. */
function which(name: string): string {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const file = path.join(dir || '.', name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // not here
    }
  }
  return '';
}
const CHROME = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', which('google-chrome'), which('chromium')]
  .find((p) => p && fs.existsSync(p)) ?? null;
const idx = readJson<ArchiveIndex>('archive/index.json');
const todo: TodoItem[] = fetchable(readJson<TodoItem[]>('archive/browser-todo.json'));
const limit = process.argv.includes('--limit') ? parseInt(arg('limit') ?? '', 10) : null;
if (limit !== null && Number.isNaN(limit)) throw new Error('--limit needs a number');
const useBrowser = !process.argv.includes('--no-browser') && CHROME !== null;
// Where the Internet Archive's captures are fetched from. FH_WAYBACK_STUB points it at a stand-in
// (http://127.0.0.1:<port>) so the tool can be tested without asking the real one.
const WAYBACK = process.env.FH_WAYBACK_STUB || 'https://web.archive.org';

const WALL = new RegExp('(just a moment|enable javascript|access denied|are you a robot|captcha|verify you are human|unusual traffic|' +
  'sign in to (continue|view|see)|log ?in to (continue|view|see)|create (a |your )?free account|start (a |your )?free trial|' +
  'subscribe to (view|read|continue)|request blocked|403 forbidden|pardon our interruption|page not found|404 not found)', 'iu');

const fileSlug = (t: string): string => slug(t) || 'source';

/** Real content, not a wall: long enough, and no wall wording near the top of a short page. */
function usable(txt: string): boolean {
  const n = length(txt);
  if (n < 400) return false;
  return !(WALL.test(head(txt, 900)) && n < 3000);
}

// one request at a time per site
const hostQueues = new Map<string, Promise<unknown>>();
function oneAtATime<T>(url: string, job: () => Promise<T>): Promise<T> {
  const host = urlHost(url);
  const turn = (hostQueues.get(host) ?? Promise.resolve()).then(job);
  hostQueues.set(host, turn.catch(() => {}));
  return turn;
}

const TYPES: Record<string, string> = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'text/plain': '.txt' };

interface Wanted {
  title: string;
  url: string;
}

/** Many sites answer one request at a time but refuse ten at once: ask again, one by one, with a pause. */
async function fromPoliteFetch(s: Wanted, rec: ArchiveRecord, base: string): Promise<boolean> {
  const tmp = base + '.part';
  const { code, ctype } = await oneAtATime(s.url, async () => {
    await sleep(2.5);
    fs.rmSync(tmp, { force: true });
    const answer = await request(s.url, {
      seconds: 60, maxBytes: 40000000, into: tmp,
      headers: { Accept: 'text/html,application/pdf,*/*', 'Accept-Language': 'en-US,en;q=0.9' },
    });
    if (answer.code === 403 || answer.code === 429 || answer.code === 503) await sleep(8);
    return { code: answer.code, ctype: mediaType(answer.ctype) };
  });
  const size = sizeOf(tmp);
  if (code !== 200 || size < 400) {
    fs.rmSync(tmp, { force: true });
    return false;
  }
  const ext = TYPES[ctype] ?? '.html';
  if (ext === '.html') {
    const txt = toText(readText(tmp), true);
    if (!usable(txt)) {
      fs.rmSync(tmp);
      return false;
    }
    fs.writeFileSync(base + '.txt', `${s.title}\n${s.url}\nSaved ${today()}\n\n${txt}`);
    rec.text = base + '.txt';
  }
  const dest = base + (ext === '.txt' ? '.page.txt' : ext);
  fs.renameSync(tmp, dest);
  Object.assign(rec, { file: dest, bytes: size, status: 200, type: ctype });
  delete rec.blocked;
  return true;
}

async function fromWayback(s: Wanted, rec: ArchiveRecord, base: string): Promise<boolean> {
  const wb = rec.wayback || '';
  const m = /^https?:\/\/web\.archive\.org\/web\/(\d+)\/(.+)$/.exec(wb);
  if (!m) return false;
  const rawUrl = `${WAYBACK}/web/${m[1]}id_/${m[2]}`;   // "id_": the page as captured, without the Archive's banner and rewritten links
  const tmp = base + '.wb.part';
  fs.rmSync(tmp, { force: true });
  const answer = await request(rawUrl, { seconds: 90, maxBytes: 40000000, into: tmp, trusted: process.env.FH_WAYBACK_STUB || undefined });
  const code = answer.code, ctype = mediaType(answer.ctype);
  const size = sizeOf(tmp);
  if (code !== 200 || size < 400) {
    fs.rmSync(tmp, { force: true });
    return false;
  }
  const ext = TYPES[ctype] ?? '.html';
  const dest = `${base}.wayback${ext}`;
  if (ext === '.html') {
    const txt = toText(readText(tmp), true);
    if (!usable(txt)) {
      fs.rmSync(tmp);
      return false;
    }
    fs.writeFileSync(base + '.txt', `${s.title}\n${s.url}\nInternet Archive capture ${m[1]!.slice(0, 8)}: ${wb}\nSaved ${today()}\n\n${txt}`);
    rec.text = base + '.txt';
  }
  fs.renameSync(tmp, dest);
  rec.wayback_file = dest;
  rec.wayback_bytes = size;
  return true;
}

/** Run a program and give what it printed. Throws when it cannot be started or is not done in time (it is then killed). */
function run(program: string, args: string[], seconds: number): Promise<Buffer> {
  return new Promise((done, fail) => {
    const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const out: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      fail(new Error(`${path.basename(program)} took longer than ${seconds} seconds`));
    }, seconds * 1000);
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.on('error', (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.on('close', () => {
      clearTimeout(timer);
      done(Buffer.concat(out));
    });
  });
}

async function fromBrowser(s: Wanted, rec: ArchiveRecord, base: string): Promise<boolean> {
  if (!useBrowser || CHROME === null) return false;
  // not to a page on this machine or its network. (The browser follows redirects by itself: only the first address is checked.)
  if (!(await isPublicWebAddress(s.url))) return false;
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-arch-'));
  const common = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-sync', '--mute-audio', '--hide-scrollbars', `--user-data-dir=${prof}`,
    `--user-agent=${UA}`, '--window-size=1280,1800', '--virtual-time-budget=12000', '--timeout=45000'];
  try {
    const dom = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await run(CHROME, browserArgs([...common, '--dump-dom'], s.url), 75));
    const txt = toText(dom, true);
    if (!usable(txt)) return false;
    fs.writeFileSync(base + '.rendered.html', dom);
    fs.writeFileSync(base + '.txt', `${s.title}\n${s.url}\nSaved ${today()} (as rendered in a browser)\n\n${txt}`);
    rec.browser_file = base + '.rendered.html';
    rec.text = base + '.txt';
    rec.browser_bytes = length(dom);
    try {
      const pdf = base + '.pdf';
      await run(CHROME, browserArgs([...common, '--no-pdf-header-footer', `--print-to-pdf=${pdf}`], s.url), 75);
      if (sizeOf(pdf) > 3000) rec.browser_pdf = pdf;
      else fs.rmSync(pdf, { force: true });
    } catch {
      // the rendered page and its text are kept without a PDF
    }
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(prof, { recursive: true, force: true });
  }
}

type How = 'had' | 'direct' | 'wayback' | 'browser' | 'none';

async function work(t: TodoItem): Promise<[string, ArchiveRecord, How]> {
  const u = t.url, rec: ArchiveRecord = { ...idx[u] };
  if (rec.file && fs.existsSync(rec.file) && !rec.blocked) return [u, rec, 'had'];
  if (rec.wayback_file && fs.existsSync(rec.wayback_file)) return [u, rec, 'had'];
  if (rec.browser_file && fs.existsSync(rec.browser_file)) return [u, rec, 'had'];
  const base = baseName(t.n, fileSlug(t.title));
  const s: Wanted = { title: t.title, url: u };
  const how: How = (await fromPoliteFetch(s, rec, base)) ? 'direct' : (await fromWayback(s, rec, base)) ? 'wayback' : (await fromBrowser(s, rec, base)) ? 'browser' : 'none';
  rec.fallback_tried = today();
  return [u, rec, how];
}

async function main(): Promise<void> {
  const items = limit ? todo.slice(0, limit) : todo;
  const tally: Partial<Record<How, number>> = {};
  let i = 0;
  for await (const [u, rec, how] of inOrder(items, 4, work)) {
    idx[u] = rec;
    tally[how] = (tally[how] ?? 0) + 1;
    if (i % 25 === 24) writeJson('archive/index.json', idx, { indent: 1, sortKeys: true });
    i += 1;
  }
  writeJson('archive/index.json', idx, { indent: 1, sortKeys: true });

  const left = todo.filter((t) => {
    const rec = idx[t.url] ?? {};
    return !(rec.wayback_file || rec.browser_file || (rec.file && !rec.blocked));
  });
  writeJson('archive/link-only.json', left, { indent: 1 });
  const byHost = new Map<string, number>();
  for (const t of left) {
    const h = urlHost(t.url).replaceAll('www.', '');
    byHost.set(h, (byHost.get(h) ?? 0) + 1);
  }
  console.log(`tried ${items.length} · fetched directly on a slower retry: ${tally.direct ?? 0} · from the Internet Archive: ${tally.wayback ?? 0} · rendered in a browser: ${tally.browser ?? 0} · already had: ${tally.had ?? 0} · still link-only: ${left.length} · archive size ${(folderSize() / 1e6).toFixed(1)} MB`);
  console.log('link-only by site:', [...byHost].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([h, n]) => `${h} ${n}`).join(', '));
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
