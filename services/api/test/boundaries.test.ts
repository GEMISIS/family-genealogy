/** What reaches what: a self-hosted site loads nothing of AWS, and the functions on AWS carry nothing of a self-hosted site. Read from the bundles, so that a detour through three files is found as well. */
import { join } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '../../..');
async function reached(entry: string): Promise<string[]> {
  const { metafile } = await build({ absWorkingDir: ROOT, entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'esm', metafile: true, packages: 'external', logLevel: 'silent' });
  return [...Object.keys(metafile.inputs), ...Object.values(metafile.outputs).flatMap((o) => o.imports.map((i) => i.path))];
}

describe('what is loaded', () => {
  for (const entry of ['services/api/src/disk/serve.ts', 'scripts/local-admin.ts', 'scripts/local-backup.ts', 'scripts/local-import.ts']) it(`${entry}: nothing of AWS`, async () => {
    const all = await reached(entry);
    expect(all).toContain('services/api/src/disk/state.ts');
    expect(all.filter((p) => /aws|src\/memory\//i.test(p))).toEqual([]);
  });

  for (const entry of ['handler', 'copyHandler', 'exportHandler', 'imageHandler']) it(`${entry}: nothing of a self-hosted site`, async () => {
    const all = await reached(`services/api/src/${entry}.ts`);
    expect(all.length).toBeGreaterThan(3);
    expect(all.filter((p) => /src\/(?:disk|identity|memory)\/|sqlite|pglite/.test(p))).toEqual([]);
  });
});
