/* What scripts/db-migrate.ts takes on its command line. Apart from the script so that it can be tested without connecting to anything. */

export const MIGRATE_USAGE = `usage:
  npx tsx scripts/db-migrate.ts                 the deployed cluster (profile from infra/config.json)
  npx tsx scripts/db-migrate.ts --dry-run       list what would be applied, and change nothing
  npx tsx scripts/db-migrate.ts --local <dir>   a local PGlite database in <dir> (no AWS)`;

/**
 * Why the command line is refused, or null when it is one of the three above. The script changes the live database, so
 * a flag it does not know (--help, a misspelling), a value where none belongs (--dry-run=true, --dry-run yes) or a word
 * by itself stops it before it connects: until this was so, each of those ran the migration for real.
 */
export function migrateRefusal(argv: readonly string[]): string | null {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--dry-run') continue;
    if (a === '--local') {
      const dir = argv[i + 1];
      if (dir === undefined || dir === '' || dir.startsWith('--')) return '--local needs a folder';
      i++;
      continue;
    }
    if (a.startsWith('--dry-run=')) return '--dry-run takes no value';
    if (a.startsWith('--local=')) { if (a.length === '--local='.length) return '--local needs a folder'; continue; }
    return `not understood: ${a.length > 40 ? a.slice(0, 40) + '…' : a}`;
  }
  return null;
}
