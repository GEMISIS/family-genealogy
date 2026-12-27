/* npx tsx --test tools/*.test.ts   (the archive of saved sources: what the files of a workspace may make the
   two passes do). The tools are run for real against a stand-in on this machine; invented addresses only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { baseName, browserArgs, webUrl } from './lib/archive-lib.ts';
import { toolCommand } from './lib/run.ts';

const top = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-archive-'));
const asked: string[] = [];
const stub = http.createServer((q, r) => {
  asked.push(q.url!);
  r.writeHead(200, { 'content-type': q.url!.startsWith('/wayback') ? 'application/json' : 'text/html' });
  r.end(q.url!.startsWith('/wayback') ? '{"archived_snapshots":{}}' : `<html><body><p>${'The mill register lists each hand by name. '.repeat(30)}</p>`);
});
let origin = '';
test.before(async () => {
  await new Promise<void>((done) => stub.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
});
test.after(() => {
  stub.close();
  fs.rmSync(top, { recursive: true, force: true });
});

const put = (file: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};
/** Every file under `dir`, relative to it. */
const files = (dir: string): string[] => (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort();
async function run(tool: string, ws: string, args: string[] = []): Promise<string> {
  const [command, argv] = toolCommand(path.join(import.meta.dirname, tool));
  return (await promisify(execFile)(command, [...argv, '--workspace', ws, ...args], { env: { ...process.env, FH_WAYBACK_STUB: origin, FH_CONFIG: '' } })).stdout;
}
function workspace(name: string): string {
  const ws = path.join(top, name, 'ws');
  put(path.join(ws, 'family.config.json'), { rootIds: ['rowan'], branches: [{ id: 'rowan-thorne', label: 'Rowan', side: 'p' }] });
  return ws;
}

test('only a web address reaches a browser, after the end of its switches', () => {
  assert.deepEqual(browserArgs(['--headless=new'], 'https://records.example/a b'), ['--headless=new', '--', 'https://records.example/a%20b']);
  for (const bad of ['--renderer-cmd-prefix=/bin/sh', '-x', 'file:///etc/passwd', 'data:text/html,x', 'httpx://records.example/', ' https://records.example/', 'https://', '']) {
    assert.equal(webUrl(bad), null, bad);
    assert.throws(() => browserArgs([], bad), /not a web address/);
  }
});

test('a source number that is not a whole number names no file', () => {
  assert.equal(baseName(42, 'mill'), 'archive/sources/0042-mill');
  for (const bad of ['../../../outside/x', 1.5, 0, -1, NaN, '7']) assert.throws(() => baseName(bad as number, 'mill'), /not a source number/);
});

test('the first pass leaves out a source whose number or address is not one, and writes nothing outside', async () => {
  const ws = workspace('first');
  put(path.join(ws, 'site/data/sources.json'), [
    { n: '../../../outside/x', title: 'out', url: `${origin}/bad-number` },
    { n: 2, title: 'option', url: '--renderer-cmd-prefix=/bin/sh' },
    { n: 3, title: 'broken', url: 'http://' },
  ]);
  fs.mkdirSync(path.join(top, 'first/outside'));
  const printed = await run('archive.ts', ws);
  assert.deepEqual(asked, [], printed);
  assert.deepEqual(files(path.join(top, 'first')).filter((f) => !f.startsWith('ws/family') && !f.startsWith('ws/site/')), ['ws/archive/browser-todo.json', 'ws/archive/index.json']);
  assert.match(printed, /left out .*outside\/x/);
});

test('the second pass does the same with its list of what is still to get', async () => {
  const ws = workspace('second');
  put(path.join(ws, 'archive/index.json'), {});
  fs.mkdirSync(path.join(ws, 'archive/sources'));
  put(path.join(ws, 'archive/browser-todo.json'), [{ n: 1, title: 'option', url: '--renderer-cmd-prefix=/bin/sh', status: 0 }]);
  const printed = await run('archive-fallback.ts', ws, ['--no-browser']);
  assert.match(printed, /tried 0 /);
  assert.match(printed, /left out .*renderer-cmd-prefix/);
});
