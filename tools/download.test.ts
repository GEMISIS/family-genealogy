/* npx tsx --test tools/*.test.ts   (tools/lib/download.ts: the fetch of the archive and the link checker).
   Two servers on this machine stand for a public site and for something private it sends us to. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { isPublicWebAddress, request } from './lib/download.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-download-'));
const reached: string[] = [];
let site = '', inside = '', port = 0;
const listen = async (server: http.Server): Promise<number> => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
};
const privateServer = http.createServer((q, r) => {
  reached.push(q.url!);
  r.end('LOCAL ONLY PAGE');
});
const publicServer = http.createServer((q, r) => {
  const to = new URL(q.url!, site).searchParams.get('to');
  if (to) {
    r.writeHead(302, { location: to });
    r.end();
  } else if (q.url === '/packed') {
    r.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' });
    r.end(zlib.gzipSync('the register of the mill'));
  } else if (q.url === '/slow') {
    r.writeHead(200, { 'content-type': 'text/plain' });
    r.write('the first half');   // and no more
  } else {
    r.writeHead(200, { 'content-type': 'text/plain', 'content-length': 24 });
    r.end('the register of the mill');
  }
});
test.before(async () => {
  port = await listen(privateServer);
  inside = `http://127.0.0.1:${port}`;
  site = `http://127.0.0.1:${await listen(publicServer)}`;
});
test.after(() => {
  for (const s of [publicServer, privateServer]) {
    s.closeAllConnections();
    s.close();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

const get = async (url: string, more: { maxBytes?: number; seconds?: number } = {}) => {
  const into = path.join(dir, 'body');
  fs.rmSync(into, { force: true });
  const answer = await request(url, { seconds: 10, into, trusted: site, ...more });
  return { code: answer.code, body: fs.existsSync(into) ? fs.readFileSync(into, 'utf8') : null };
};

test('an address on this machine is not asked, however it is written', async () => {
  for (const url of [`${inside}/admin`, `http://localhost:${port}/admin`, `http://0x7f.1:${port}/admin`, `http://[::1]:${port}/admin`, `http://[::ffff:127.0.0.1]:${port}/admin`, `http://user:pw@records.example/`, 'file:///etc/hosts', 'data:text/plain,x']) {
    assert.deepEqual(await get(url), { code: 0, body: null }, url);
  }
  assert.deepEqual(reached, []);
});

test('nor when a public site sends us there: the redirect is the last answer', async () => {
  for (const to of [`${inside}/admin`, `http://localhost:${port}/admin`, 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.1/', 'file:///etc/hosts']) {
    assert.deepEqual(await get(`${site}/hop?to=${encodeURIComponent(to)}`), { code: 302, body: null }, to);
  }
  assert.deepEqual(reached, []);
});

test('what it did before: redirects followed, a packed body unpacked, the size and the time kept to', async () => {
  const text = 'the register of the mill';
  assert.deepEqual(await get(`${site}/hop?to=/page`), { code: 200, body: text });
  assert.deepEqual(await get(`${site}/packed`), { code: 200, body: text });
  assert.deepEqual(await get(`${site}/page`, { maxBytes: 5 }), { code: 200, body: null }, 'announced as larger');
  assert.deepEqual(await get(`${site}/packed`, { maxBytes: 5 }), { code: 200, body: 'the r' }, 'unpacked and then cut');
  assert.deepEqual(await get(`${site}/hop?to=/slow`, { maxBytes: 5, seconds: 1 }), { code: 200, body: 'the f' }, 'not announced: cut at the limit');
  assert.deepEqual(await get(`${site}/slow`, { seconds: 1 }), { code: 200, body: 'the first half' });
});

test('the browser is sent only to a public address', async () => {
  for (const url of [inside, 'http://localhost/', 'http://192.168.1.1/', 'http://[fec0::1]/', 'http://[::127.0.0.1]/', 'file:///etc/hosts']) assert.equal(await isPublicWebAddress(url), false, url);
  assert.equal(await isPublicWebAddress('http://93.184.216.34/'), true);
});
