/* npx tsx --test web/src/dev-reads.test.ts   (the note of people read without being asked for: only in a development build) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildWeb } from '../build.ts';
import { watched } from './dev-reads.ts';

async function bundle(dev: boolean): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'fh-bundle-'));
  try {
    await buildWeb({ outdir: dir, log: false, ...(dev ? { dev } : {}) });
    return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('the bundle that is deployed has none of it', async () => {
  assert.doesNotMatch(await bundle(false), /fhMissed|without asking for it/);
  assert.match(await bundle(true), /fhMissed/);
});

test('every read of one is told, and a walk over all of them once', () => {
  const read: string[] = [];
  let walks = 0;
  const P = watched<Record<string, { name: string } | undefined>>({ kit: { name: 'Kit' } }, (k) => { read.push(k); }, () => { walks++; });
  assert.equal(P.kit?.name, 'Kit');
  assert.equal(P.gus, undefined);
  assert.equal(P[String(undefined)], undefined);
  assert.equal('abe' in P, false);
  assert.deepEqual(read, ['kit', 'gus', 'abe']);
  assert.deepEqual(Object.keys(P), ['kit']);
  assert.equal(walks, 1);
});
