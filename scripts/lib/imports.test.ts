/* npx tsx --test scripts/lib/imports.test.ts */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/*
 * Each of these is the first thing some script loads (db-migrate, db-seed, db-export, import-workspace), and each has
 * been broken once by a loop of imports that the API's own start never walks in that order: the module then meets a
 * constant of another before it is made ("Cannot access … before initialization"). Loading each alone, in a process of
 * its own, finds such a loop whoever made it.
 */
const root = fileURLToPath(new URL('../..', import.meta.url));
const FIRST = ['services/api/src/db/facts.ts', 'services/api/src/db/seed.ts', 'services/api/src/db/migrate.ts', 'services/api/src/db/importer.ts', 'services/api/src/db/tree-store.ts', 'services/api/src/core/facts.ts', 'services/api/src/core/profile.ts', 'services/api/src/core/profile-changes.ts', 'services/api/src/core/setup.ts'];

for (const file of FIRST) {
  test(`${file} loads alone`, () => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', '-e', `import(${JSON.stringify('./' + file)}).then(() => process.exit(0), (e) => { console.error(String(e && e.message).slice(0, 200)); process.exit(1); })`], { cwd: root, encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr.slice(0, 300));
  });
}
