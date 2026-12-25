/**
 * Loads the two generic seed files (general history, nothing about the family) into the database:
 * the shared timeline from db/seed/historical-events.json, and wars with their sides and principal
 * battles from db/seed/conflicts.json. Idempotent: an unchanged entry is not
 * touched, a changed one updates its row, and a seeded row the file no longer has is removed.
 * Without the file there is nothing to do, and that is not an error.
 *
 *   npx tsx scripts/db-seed.ts                 the deployed cluster (profile from infra/config.json)
 *   npx tsx scripts/db-seed.ts --dry-run       say what would change
 *   npx tsx scripts/db-seed.ts --local <dir>   a local PGlite database in <dir> (no AWS)
 *   npx tsx scripts/db-seed.ts --file <path>   another timeline file; --conflicts <path> another wars file
 *
 * scripts/db-migrate.ts runs the same step after the migrations.
 */
import { CONFLICT_SEED_FILE, HISTORY_SEED_FILE, readConflictSeed, readHistorySeed, seedConflicts, seedHistory } from '../services/api/src/db/seed';
import type { Db } from '../services/api/src/db/types';
import { connect, parseFlags, run } from './db-lib';

/** Seeds from `file` and prints what happened. Returns false when entries of the file had to be left out. */
export async function seedFrom(db: Db, file: string, dryRun: boolean): Promise<boolean> {
  const seed = readHistorySeed(file);
  if (!seed) {
    console.log(`  shared timeline: no seed file at ${file}; nothing to load`);
    return true;
  }
  for (const p of seed.problems) console.log(`  left out: ${p}`);
  const r = await seedHistory(db, seed.rows, { nowMs: Date.now(), dryRun });
  for (const id of r.taken) console.log(`  left out: ${id} is already an event that did not come from the seed`);
  console.log(`  shared timeline: ${dryRun ? 'would add' : 'added'} ${r.created}, ${dryRun ? 'would change' : 'changed'} ${r.updated}, ${dryRun ? 'would remove' : 'removed'} ${r.removed}, unchanged ${r.unchanged}`);
  return seed.problems.length === 0 && r.taken.length === 0;
}

/** Seeds wars, their sides and battles from `file` and prints what happened. */
export async function seedConflictsFrom(db: Db, file: string, dryRun: boolean): Promise<boolean> {
  const data = readConflictSeed(file);
  if (data === null) {
    console.log(`  wars and battles: no seed file at ${file}; nothing to load`);
    return true;
  }
  const r = await seedConflicts(db, data, { nowMs: Date.now(), dryRun });
  for (const p of r.problems) console.log(`  left out: ${p}`);
  for (const [what, t] of [['wars', r.conflicts], ['sides', r.sides], ['battles', r.battles]] as const) {
    console.log(`  ${what}: ${dryRun ? 'would add' : 'added'} ${t.created}, ${dryRun ? 'would change' : 'changed'} ${t.updated}, ${dryRun ? 'would remove' : 'removed'} ${t.removed}, unchanged ${t.unchanged}${t.taken.length ? `, ${t.taken.length} id(s) already used by the family's own` : ''}`);
  }
  return r.problems.length === 0;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  run(async () => {
    const { flags } = parseFlags(process.argv.slice(2));
    const unknown = Object.keys(flags).filter((f) => !['dry-run', 'local', 'file', 'conflicts'].includes(f));
    if (unknown.length) throw new Error(`unknown option --${unknown[0]}; the options are --dry-run, --local <dbdir>, --file <path> and --conflicts <path>`);
    const { db, where } = connect(flags);
    console.log(`seeding ${where}`);
    try {
      const ok = await seedFrom(db, typeof flags.file === 'string' ? flags.file : HISTORY_SEED_FILE, flags['dry-run'] === true);
      const ok2 = await seedConflictsFrom(db, typeof flags.conflicts === 'string' ? flags.conflicts : CONFLICT_SEED_FILE, flags['dry-run'] === true);
      return ok && ok2 ? 0 : 1;
    } finally {
      await db.close();
    }
  });
}
