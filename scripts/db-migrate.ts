/**
 * Applies the schema migrations in db/schema/ to the database, and (on Aurora DSQL) lets the
 * Lambda functions that use it sign in as their database roles. Idempotent: run it after every deploy; a
 * migration that has been applied is skipped, and a mapping that exists is left alone.
 *
 *   npx tsx scripts/db-migrate.ts                 the deployed cluster (profile from infra/config.json)
 *   npx tsx scripts/db-migrate.ts --dry-run       list what would be applied
 *   npx tsx scripts/db-migrate.ts --local <dir>   a local PGlite database in <dir> (no AWS)
 *
 * On the cluster it connects as `admin` (the operator needs dsql:DbConnectAdmin), runs each
 * statement in a transaction of its own (DSQL allows one DDL statement per transaction), waits for
 * each index build, and then maps the database roles to the IAM roles named in the stack outputs:
 *   fh_api    → ApiRoleArn     (the site's API function: rows, never the schema)
 *   fh_export → ExportRoleArn  (the nightly export: read only)
 *   fh_copier → CopierRoleArn  (the function that fetches cited pages: sources and their files only)
 * The ARNs are read from the stack, not kept in the repository.
 *
 * After the migrations it loads the shared timeline from db/seed/historical-events.json when that
 * file exists (scripts/db-seed.ts does only that).
 */
import { mapIamRole, migrate } from '../services/api/src/db/migrate';
import { CONFLICT_SEED_FILE, HISTORY_SEED_FILE } from '../services/api/src/db/seed';
import { connect, parseFlags, run } from './db-lib';
import { seedConflictsFrom, seedFrom } from './db-seed';
import { need } from './lib/common.ts';
import { firstAdministrator } from './lib/next';
import { MIGRATE_USAGE, migrateRefusal } from './lib/migrate-args.ts';

run(async () => {
  const no = migrateRefusal(process.argv.slice(2));
  if (no) {
    console.error(`${no}\nNothing was done.\n${MIGRATE_USAGE}`);
    process.exitCode = 2;
    return;
  }
  const { flags } = parseFlags(process.argv.slice(2));
  const { db, where, outputs, config } = connect(flags);
  console.log(`migrating ${where}`);
  try {
    const result = await migrate(db, { dryRun: flags['dry-run'] === true, log: (line) => console.log(`  ${line}`) });
    console.log(result.applied.length ? `${flags['dry-run'] ? 'would apply' : 'applied'}: ${result.applied.join(', ')}` : 'nothing to apply: the schema is up to date');
    if (result.indexJobs) console.log(`  waited for ${result.indexJobs} index build(s)`);
    // the shared timeline (general history) is seeded from the repository, when its file is there
    if (flags['dry-run'] !== true) {
      await seedFrom(db, HISTORY_SEED_FILE, false);
      await seedConflictsFrom(db, CONFLICT_SEED_FILE, false);
    }
    if (outputs && flags['dry-run'] !== true) {
      for (const [role, output] of [['fh_api', 'ApiRoleArn'], ['fh_export', 'ExportRoleArn'], ['fh_copier', 'CopierRoleArn']] as const) {
        // a stack deployed before the function that fetches cited pages: the migrations may go in first
        if (role === 'fh_copier' && !outputs[output]) {
          console.log(`  database role ${role}: not mapped, the stack has no ${output} yet. Deploy, then run this again.`);
          continue;
        }
        const outcome = await mapIamRole(db, role, need(outputs, output));
        console.log(`  database role ${role}: ${outcome === 'mapped' ? 'mapped to' : 'already mapped to'} the IAM role in stack output ${output}`);
      }
      console.log('  (a new grant can take up to an hour to reach a connection that is already open)');
    }
    // a new site: nobody has signed in, and nobody is in the record
    if (config && flags['dry-run'] !== true && !(await db.query('SELECT 1 FROM fh.account LIMIT 1')).length) {
      console.log('\nThe database is ready, and nobody has an account yet.');
      for (const line of firstAdministrator(`https://${config.domainName}`)) console.log(line);
    }
  } finally {
    await db.close();
  }
});
