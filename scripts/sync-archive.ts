// Sync the cached source copies to the private archive bucket. The site opens them through
// GET /api/sources/{n}/copy, which presigns a link to one object under sources/; which copies exist
// is in the database (scripts/import-workspace.ts reads it from the workspace build), so run both after a data build.
//
//   npx tsx scripts/sync-archive.ts [--dry-run] [--delete]
//
//   aws s3 sync <workspace>/archive                 s3://<ArchiveBucketName>/
//   aws s3 sync <workspace>/research/<branch>/cache s3://<ArchiveBucketName>/cache/<branch>/   (*.txt only)
//
// The second line is the page text researchers saved by hand for sites that refuse automated download:
// it is the only copy of those sources, so it goes to the bucket too (the record names it as the text copy).
//
// --delete also removes objects that no longer exist locally (the bucket is versioned, so old
// versions stay recoverable for a year).
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { workspaceDir } from '../tools/lib/workspace.ts';
import { aws, die, need, parseArgs, REPO_ROOT, setup } from './lib/common.ts';

const { flags } = parseArgs(process.argv.slice(2));
const { config, outputs } = setup();
const bucket = need(outputs, 'ArchiveBucketName');
// the data workspace: FH_WORKSPACE, else ./family-history when it exists, else ./sample (tools/lib/workspace.ts)
const WORKSPACE = workspaceDir();
console.log(`workspace: ${WORKSPACE}`);
if (WORKSPACE === join(REPO_ROOT, 'sample') && !process.env.FH_WORKSPACE) die('No private workspace (./family-history) was found, and the invented family in ./sample is not published by accident. Set FH_WORKSPACE=sample to do it on purpose.');
const dir = join(WORKSPACE, 'archive');
const research = join(WORKSPACE, 'research');
if (!existsSync(dir)) die(`${dir} does not exist`);

const extra: string[] = [];
if (flags['dry-run']) extra.push('--dryrun');
if (flags.delete) extra.push('--delete');

// cache/, web/ (the pages the site fetched itself) and sources/scan-* (scans an administrator approved on the site: core/admin.ts)
// in the bucket are not part of the local archive folder: keep --delete away from them here
console.error(`syncing ${dir} -> s3://${bucket}/${flags['dry-run'] ? ' (dry run)' : ''}`);
aws(config, ['s3', 'sync', dir, `s3://${bucket}/`, '--exclude', '.DS_Store', '--exclude', '*/.DS_Store', '--exclude', 'cache/*', '--exclude', 'web/*', '--exclude', 'sources/scan-*', '--no-progress', ...extra], { inherit: true });

const branches = existsSync(research)
  ? readdirSync(research).filter((b) => /^[a-z0-9][a-z0-9-]*$/.test(b) && existsSync(join(research, b, 'cache')) && statSync(join(research, b, 'cache')).isDirectory())
  : [];
for (const b of branches) {
  console.error(`syncing research/${b}/cache/*.txt -> s3://${bucket}/cache/${b}/`);
  aws(config, ['s3', 'sync', join(research, b, 'cache'), `s3://${bucket}/cache/${b}/`, '--exclude', '*', '--include', '*.txt', '--content-type', 'text/plain; charset=utf-8', '--no-progress', ...extra], { inherit: true });
}
console.error('done');
