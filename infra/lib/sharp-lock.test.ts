// The one package installed into a Lambda asset with npm (infra/lib/service-function.ts): what goes into the
// asset is what the repository's lockfile pins.
//
//   npx tsx --test infra/lib/sharp-lock.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT } from './config';
import { SHARP_INSTALL } from './service-function';

interface Locked {
  version: string;
  resolved?: string;
  integrity?: string;
  optionalDependencies?: Record<string, string>;
}
const json = (file: string) => JSON.parse(readFileSync(join(REPO_ROOT, file), 'utf8'));
const locked: Record<string, Locked> = json('package-lock.json').packages;

test('the asset is installed from the lockfile, never with a fresh npm install', () => {
  assert.match(SHARP_INSTALL, /^npm ci /);
  for (const flag of ['--os=linux', '--cpu=arm64', '--libc=glibc']) assert.ok(SHARP_INSTALL.includes(flag), flag);
  assert.doesNotMatch(readFileSync(join(REPO_ROOT, 'infra/lib/service-function.ts'), 'utf8'), /&& npm (install|i|add) /);
});

test('the lockfile pins a sharp the range of services/api allows, with its Linux arm64 binaries and their hashes', () => {
  const range: string = json('services/api/package.json').dependencies.sharp;
  const want = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
  assert.ok(want, `a caret range, not ${range}: teach this test the new form`);
  const sharp = locked['node_modules/sharp']!;
  const has = sharp.version.split('.').map(Number);
  const [major, minor, patch] = want.slice(1).map(Number) as [number, number, number];
  // below 1.0 a caret holds the minor version too
  const allowed = has[0] === major && (major === 0 ? has[1] === minor && has[2]! >= patch : has[1]! > minor || (has[1] === minor && has[2]! >= patch));
  assert.ok(allowed, `package-lock.json pins sharp ${sharp.version}, services/api asks for ${range}: npm install, and commit both`);
  // one sharp in the whole repository: the asset gets the one at the root of the lockfile
  assert.deepEqual(Object.keys(locked).filter((k) => k.endsWith('node_modules/sharp')), ['node_modules/sharp']);
  for (const name of ['@img/sharp-linux-arm64', '@img/sharp-libvips-linux-arm64']) {
    const entry = locked[`node_modules/${name}`];
    assert.ok(entry?.resolved && /^sha512-/.test(entry.integrity ?? ''), `${name} is in the lockfile with a hash`);
  }
  assert.equal(locked['node_modules/@img/sharp-linux-arm64']!.version, sharp.optionalDependencies!['@img/sharp-linux-arm64']);
});
