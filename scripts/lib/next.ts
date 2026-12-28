// What the scripts say about the way on, for both kinds of owner: one who starts with nothing (most do), and one who
// keeps research files in a workspace folder and loads them. The first must never be sent through the second's steps.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Whether there is a workspace of the operator's own: named, or ./family-history. The invented family in ./sample is not one. */
export function hasWorkspace(repo: string, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return !!env.FH_WORKSPACE || existsSync(join(repo, 'family-history', 'research'));
}

/** How the first administrator is made, and what they do first. */
export function firstAdministrator(site: string): string[] {
  return [
    'Make yourself the first administrator:',
    '    npx tsx scripts/create-account.ts you@example.org --admin',
    '  (or in the AWS console: docs/first-run.md, "The first administrator")',
    `Then sign in at ${site}/login. The tree is empty: the site asks you to add yourself first, and it grows from there.`,
  ];
}

/** After a deploy: the migration always, the import only where there is something to import, the first administrator on a new site. */
export function afterDeploy(o: { site: string; workspace: boolean; first: boolean }): string[] {
  const out = ['Next: create or update the database tables (needed after the first deploy, and after any that adds a migration):', '    npx tsx scripts/db-migrate.ts'];
  if (o.workspace) {
    out.push('You keep research files. When they have changed, load them (all of this is optional):', '    npx tsx scripts/import-workspace.ts     # the record', '    npx tsx scripts/publish-data.ts         # the pictures', '    npx tsx scripts/sync-archive.ts         # the saved copies of sources');
  }
  if (o.first) out.push(...firstAdministrator(o.site));
  return out;
}

/** What the three scripts for research files say when there are none: that is how most sites start, not a fault. */
export function nothingToLoad(what: string): string[] {
  return [
    `No research files were found (./family-history, FH_WORKSPACE or --workspace), so there is no ${what} to load.`,
    'That is fine: a site needs none. It starts empty, and the first administrator adds themselves and their family on the site',
    '(docs/first-run.md). This script is for people who already keep their research in files (README.md, "If you already keep research files").',
  ];
}
