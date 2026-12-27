/* npx tsx --test tools/*.test.ts   (tools/lib/inside.ts: a path from a data file stays in the workspace)

   The photo step is run for real on an invented workspace whose files name pictures outside it in every way
   there is: none of them may be published. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { within } from './lib/inside.ts';
import { toolCommand } from './lib/run.ts';

const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fh-inside-')));
test.after(() => fs.rmSync(top, { recursive: true, force: true }));

const ws = path.join(top, 'ws'), outside = path.join(top, 'outside');
const put = (file: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
};
const run = (tool: string): string => {
  const [command, args] = toolCommand(path.join(import.meta.dirname, tool));
  return execFileSync(command, [...args, '--workspace', ws], { encoding: 'utf8', env: { ...process.env, FH_CONFIG: '', FH_WORKSPACE: '' } });
};

test('within: ../, an absolute path elsewhere and a link that leads out are all refused', () => {
  const root = path.join(top, 'w');
  put(path.join(root, 'a', 'in.txt'), 'x');
  put(path.join(outside, 'secret.txt'), 'x');
  fs.symlinkSync(outside, path.join(root, 'a', 'out'));
  fs.symlinkSync(path.join(outside, 'not-there'), path.join(root, 'dangling'));
  fs.symlinkSync(root, path.join(top, 'w-link'));
  for (const bad of [['../outside/secret.txt'], ['a/../../outside/secret.txt'], [path.join(outside, 'secret.txt')], ['a/out/secret.txt'], ['a/out/new.txt'], ['a/out'], ['dangling'], [''], ['..']]) assert.equal(within(root, ...bad), null, bad.join('/'));
  for (const good of [['a/in.txt'], ['a', 'new', 'file.txt'], ['..hidden'], [path.join(root, 'a/in.txt')]]) assert.equal(within(root, ...good), path.resolve(root, ...good), good.join('/'));
  // the workspace may itself be reached through a link
  assert.equal(within(path.join(top, 'w-link'), 'a/in.txt'), path.join(top, 'w-link', 'a/in.txt'));
});

test('the photo step publishes no picture from outside the workspace, however a file names it', async () => {
  const picture = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#888888' } }).jpeg().toBuffer();
  put(path.join(outside, 'private.jpg'), picture);
  put(path.join(ws, 'photos/original/mill.jpg'), picture);
  fs.symlinkSync(path.join(outside, 'private.jpg'), path.join(ws, 'photos/original/linked.jpg'));
  const entry = (id: string, src: string) => ({ id, src, people: [], kind: 'document', caption: id });
  put(path.join(ws, 'family.config.json'), {
    rootIds: ['rowan'], branches: [{ id: 'rowan-thorne', label: 'Rowan', side: 'p' }],
    basePhotos: [entry('mine', 'photos/original/mill.jpg'), entry('up', '../outside/private.jpg'), entry('absolute', path.join(outside, 'private.jpg')), entry('link', 'photos/original/linked.jpg')],
  });
  put(path.join(ws, 'research/_raw-photos.json'), [{ branch: 'rowan-thorne', file: '../../../outside/private.jpg', caption: 'research' }]);
  put(path.join(ws, 'photos/overrides.json'), { 'by-hand': { src: '../outside/private.jpg', caption: 'override' } });
  const printed = run('photos.ts');
  const manifest = JSON.parse(fs.readFileSync(path.join(ws, 'photos/manifest.json'), 'utf8')) as { id: string }[];
  assert.deepEqual(manifest.map((m) => m.id), ['mine'], printed);
  assert.equal(fs.readdirSync(path.join(ws, 'site/p')).length, 1);
});

test('a group or a packet name from a data file is not a way to write somewhere else', () => {
  put(path.join(ws, 'site/data/people.json'), [{ id: 'abel', group: '../../../escaped' }]);
  put(path.join(ws, 'photos/manifest.json'), [{ id: 'rowan--mill', people: ['abel'], kind: 'document', caption: 'x' }]);
  fs.mkdirSync(path.join(ws, 'stories'), { recursive: true });
  run('medialists.ts');
  assert.deepEqual(fs.readdirSync(path.join(ws, 'stories')), ['_media-rowan-thorne.list']);
  put(path.join(ws, 'research/_baseline/people.json'), [{ id: 'abel', name: 'Abel Rowan', conf: 'confirmed', src: [] }]);
  put(path.join(ws, 'research/_baseline/sources.json'), [null]);
  const config = JSON.parse(fs.readFileSync(path.join(ws, 'family.config.json'), 'utf8')) as Record<string, unknown>;
  put(path.join(ws, 'family.config.json'), { ...config, packets: { '../../escaped': ['abel'] } });
  assert.throws(() => run('packets.ts'), /not a branch id/);
  assert.ok(!fs.existsSync(path.join(top, 'escaped')));
});
