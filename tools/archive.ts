/* Keep a local copy of every cited source, so the record survives link rot.

   usage: npx tsx tools/archive.ts [--retry] [--workspace <dir>]      (after tools/build.ts)
   Reads:  site/data/sources.json
   Writes: archive/sources/NNNN-<slug>.<ext>  (the page / PDF / image as served)
           archive/sources/NNNN-<slug>.txt    (readable text of HTML pages)
           archive/index.json                 {url: {n, file, text, status, type, bytes, fetched, wayback}}
   Also asks the Internet Archive whether it already holds a snapshot of each URL (read-only lookup) and
   records the snapshot address. Pages that refuse automated requests are listed at the end; those need
   a browser pass (see archive/browser-todo.json and tools/archive-fallback.ts).
   Downloaded files are stored only: nothing here opens or runs them. */
import fs from 'node:fs';
import { baseName, folderSize, OUT, readText, sizeOf, slug } from './lib/archive-lib.ts';
import type { ArchiveIndex, ArchiveRecord, CitedSource, TodoItem } from './lib/archive-lib.ts';
import { getText, inOrder, mediaType, queryValue, request, splitExt, today, urlPath } from './lib/download.ts';
import { head, length, toText } from './lib/html-text.ts';
import { readJson, writeJson } from './lib/json-out.ts';
import { resolve } from './lib/workspace.ts';

type Source = CitedSource & { url: string };

process.chdir(resolve().workspace);   // every path below, and every path in index.json, is relative to the workspace
fs.mkdirSync(OUT, { recursive: true });
const idxPath = 'archive/index.json';
const idx = readJson<ArchiveIndex>(idxPath, {});
const sources = readJson<CitedSource[]>('site/data/sources.json').filter((s): s is Source => (s.url ?? '').startsWith('http'));
const retry = process.argv.includes('--retry');
// The Internet Archive's "do you have this page" service. FH_WAYBACK_STUB points the lookup at a stand-in
// (http://127.0.0.1:<port>) so the tool can be tested without asking the real one.
const WAYBACK = (process.env.FH_WAYBACK_STUB || 'https://archive.org') + '/wayback/available';

const EXT: Record<string, string> = {
  'text/html': '.html', 'application/pdf': '.pdf', 'text/plain': '.txt', 'image/jpeg': '.jpg', 'image/png': '.png',
  'image/gif': '.gif', 'application/json': '.json', 'application/xhtml+xml': '.html', 'image/webp': '.webp', 'text/xml': '.xml',
};
const WALL = /(just a moment|enable javascript|access denied|are you a robot|captcha)/iu;

async function fetchSource(s: Source): Promise<[string, ArchiveRecord]> {
  const u = s.url, old = idx[u] ?? {};
  if (old.file && fs.existsSync(old.file)) return [u, old];
  if (Object.keys(old).length && !retry && old.status !== null && old.status !== undefined && old.status !== 0) return [u, old];
  const base = baseName(s.n, slug(s.title));
  const tmp = base + '.part';
  const rec: ArchiveRecord = { n: s.n, fetched: today() };
  fs.rmSync(tmp, { force: true });
  // 60 seconds for the whole download, 40 MB at most
  const answer = await request(u, { seconds: 60, maxBytes: 40000000, into: tmp, headers: { Accept: 'text/html,application/pdf,*/*' } });
  const code = answer.code, ctype = mediaType(answer.ctype);
  rec.status = code;
  rec.type = ctype;
  const size = sizeOf(tmp);
  if (code === 200 && size > 400) {
    const fromUrl = splitExt(urlPath(u))[1].toLowerCase();
    const ext = EXT[ctype] || (/^\.(pdf|txt|jpg|jpeg|png|gif|htm|html)$/.test(fromUrl) ? fromUrl : '.html');
    fs.renameSync(tmp, base + ext);
    rec.file = base + ext;
    rec.bytes = size;
    if (ext === '.html' || ext === '.htm') {
      const txt = toText(readText(base + ext));
      if (WALL.test(head(txt, 600)) && length(txt) < 1500) rec.blocked = true;
      if (length(txt) > 200) {
        fs.writeFileSync(base + '.txt', `${s.title}\n${u}\nSaved ${rec.fetched}\n\n${txt}`);
        rec.text = base + '.txt';
      }
    }
  } else {
    fs.rmSync(tmp, { force: true });
  }
  return [u, rec];
}

/** The snapshot address ('' when the Internet Archive has none), or null when it could not be asked. */
async function wayback(u: string): Promise<[string, string | null]> {
  const old = idx[u] ?? {};
  if ('wayback' in old && !retry) return [u, old.wayback ?? null];
  try {
    const answer: unknown = JSON.parse(await getText(`${WAYBACK}?url=${queryValue(u)}`, 25));
    if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return [u, null];
    const snap = ((answer as { archived_snapshots?: { closest?: { available?: boolean; url?: string } } }).archived_snapshots ?? {}).closest ?? {};
    return [u, snap.available ? (snap.url ?? '').replaceAll('http://web.archive.org', 'https://web.archive.org') : ''];
  } catch {
    return [u, null];
  }
}

async function main(): Promise<void> {
  for await (const [u, rec] of inOrder(sources, 10, fetchSource)) idx[u] = { ...idx[u], ...rec };
  for await (const [u, wb] of inOrder(sources.map((s) => s.url), 4, wayback)) {
    if (wb !== null) (idx[u] ??= {}).wayback = wb;
  }
  writeJson(idxPath, idx, { indent: 1, sortKeys: true });

  const at = (s: Source): ArchiveRecord => idx[s.url]!;
  const ok = sources.filter((s) => at(s).file && !at(s).blocked);
  const todo: TodoItem[] = sources.filter((s) => (!at(s).file || at(s).blocked) && !at(s).browser_file)
    .map((s) => ({ n: s.n, title: s.title, url: s.url, status: at(s).status ?? null }));
  writeJson('archive/browser-todo.json', todo, { indent: 1 });
  const wb = sources.filter((s) => at(s).wayback).length;
  const neither = todo.filter((t) => !idx[t.url]!.wayback);
  console.log(`sources with a URL: ${sources.length} · saved locally: ${ok.length} (${(folderSize() / 1e6).toFixed(1)} MB) · Internet Archive snapshot exists: ${wb} · need a browser pass: ${todo.length} · no copy anywhere yet: ${neither.length}`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
