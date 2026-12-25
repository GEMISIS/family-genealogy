/* Check every source URL in site/data/sources.json and record the HTTP status.

   usage: npx tsx tools/linkcheck.ts [--all] [--workspace <dir>]     (results cached in research/_linkcheck.json)
   A 401/403/429 usually means the site refuses automated requests, not that the page is gone, so only
   404/410 and DNS/connection failures are treated as dead by tools/build.ts. */
import path from 'node:path';
import { inOrder, request } from './lib/download.ts';
import { byCodePoint, readJson, writeJson } from './lib/json-out.ts';
import { resolve } from './lib/workspace.ts';

const ws = resolve();
const cachePath = path.join(ws.workspace, 'research/_linkcheck.json');
/** { url: HTTP status of the last answer, or 0 when the server never answered } */
const cache = readJson<Record<string, number | null>>(cachePath, {});
const sources = readJson<{ url?: string }[]>(path.join(ws.site, 'data/sources.json'));
const urls = [...new Set(sources.map((s) => s.url ?? '').filter((u) => u.startsWith('http')))].sort(byCodePoint);
const all = process.argv.includes('--all');
const todo = urls.filter((u) => !(u in cache) || all);

// 25 seconds for the whole exchange, redirects followed; the status of the last answer received, 0 if none
const check = async (u: string): Promise<[string, number]> => [u, (await request(u, { seconds: 25 })).code];

async function main(): Promise<void> {
  for await (const [u, code] of inOrder(todo, 12, check)) cache[u] = code;
  writeJson(cachePath, cache, { indent: 0, sortKeys: true });
  const tally = new Map<number | null | undefined, number>();
  for (const u of urls) tally.set(cache[u], (tally.get(cache[u]) ?? 0) + 1);
  const shown = [...tally].map(([code, n]): [string, number] => [code === undefined || code === null ? 'None' : String(code), n])
    .sort(([a], [b]) => byCodePoint(a, b)).map(([code, n]) => `${code}: ${n}`);
  console.log('checked', todo.length, 'new of', urls.length, '·', `{${shown.join(', ')}}`);
  for (const u of urls) {
    const code = cache[u];
    if (code === 404 || code === 410 || code === 0) console.log(' ', code, u);
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
