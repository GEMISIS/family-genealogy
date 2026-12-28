// Optional: only for a family that keeps its research in files. A site that starts empty never runs this.
//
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
// A saved copy that an administrator removed for good on the site is not uploaded again, though the workspace still has
// it: the database is asked which those are (scripts/lib/removed.ts). When it cannot be asked nothing is uploaded; a dry
// run says so and goes on.
//
// A link in the workspace is not followed, for it could name any file of this computer: links are counted, skipped, and
// what the bucket has under their names stays.
//
// --delete also removes objects that no longer exist locally (the bucket is versioned, so old
// versions stay recoverable for a year).
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { workspaceDir } from '../tools/lib/workspace.ts';
import { deployedDb } from './db-lib.ts';
import { aws, die, need, parseArgs, REPO_ROOT, setup } from './lib/common.ts';
import { folderIn, linkLines, linksUnder, withoutLinks } from './lib/links.ts';
import { hasWorkspace, nothingToLoad } from './lib/next.ts';
import { skippedLine } from './lib/pictures.ts';
import { askRemoved, excluding, removedHere, RemovedUnknown } from './lib/removed.ts';

const { flags } = parseArgs(process.argv.slice(2));
if (flags.workspace === undefined && !hasWorkspace(REPO_ROOT)) {
  for (const line of nothingToLoad('saved copy')) console.log(line);
  process.exit(0);
}
const { config, outputs } = setup();
const bucket = need(outputs, 'ArchiveBucketName');
// the data workspace: FH_WORKSPACE, else ./family-history when it exists, else ./sample (tools/lib/workspace.ts)
const WORKSPACE = workspaceDir();
console.log(`workspace: ${WORKSPACE}`);
if (WORKSPACE === join(REPO_ROOT, 'sample') && !process.env.FH_WORKSPACE) die('No private workspace (./family-history) was found, and the invented family in ./sample is not published by accident. Set FH_WORKSPACE=sample to do it on purpose.');
if (!existsSync(join(WORKSPACE, 'archive'))) die(`${join(WORKSPACE, 'archive')} does not exist`);
const dir = folderIn(WORKSPACE, 'archive') ?? die(`${join(WORKSPACE, 'archive')} is a link, which could lead out of the workspace. Put the folder itself there.`);
const research = join(WORKSPACE, 'research');

let gone: ReadonlySet<string>;
try {
  gone = removedHere(WORKSPACE, await askRemoved(() => deployedDb(config, need(outputs, 'DbEndpoint')), flags['dry-run'] !== undefined, console.warn), 'copies').copies;
} catch (e) {
  if (e instanceof RemovedUnknown) die(e.message);
  throw e;
}
// (those saved by hand are in the research folders, under cache/ in the bucket)
const fileOf = (key: string): string => { const m = /^cache\/([^/]+)\/(.+)$/.exec(key); return m ? join(research, m[1]!, 'cache', m[2]!) : join(dir, key); };
for (const line of skippedLine([...gone].filter((k) => existsSync(fileOf(k))).length, 'saved copy', 'saved copies')) console.error(line);

const extra: string[] = [];
if (flags['dry-run']) extra.push('--dryrun');
if (flags.delete) extra.push('--delete');

// cache/, web/ (the pages the site fetched itself) and sources/scan-* (scans an administrator approved on the site: core/admin.ts)
// in the bucket are not part of the local archive folder: keep --delete away from them here
console.error(`syncing ${dir} -> s3://${bucket}/${flags['dry-run'] ? ' (dry run)' : ''}`);
const links = linksUnder(dir);
for (const line of linkLines(links)) console.error(line);
aws(config, ['s3', 'sync', dir, `s3://${bucket}/`, '--exclude', '.DS_Store', '--exclude', '*/.DS_Store', '--exclude', 'cache/*', '--exclude', 'web/*', '--exclude', 'sources/scan-*', ...excluding(gone), ...withoutLinks(links), '--no-progress', ...extra], { inherit: true });

const caches = existsSync(research) ? readdirSync(research).filter((b) => /^[a-z0-9][a-z0-9-]*$/.test(b) && existsSync(join(research, b, 'cache'))) : [];
const branches = caches.filter((b) => folderIn(WORKSPACE, 'research', b, 'cache') !== null);
for (const b of caches) if (!branches.includes(b)) console.error(`research/${b}/cache is not a folder of the workspace itself, or is reached through a link: left out`);
for (const b of branches) {
  console.error(`syncing research/${b}/cache/*.txt -> s3://${bucket}/cache/${b}/`);
  const cache = folderIn(WORKSPACE, 'research', b, 'cache') as string;
  const linked = linksUnder(cache);
  for (const line of linkLines(linked)) console.error(line);
  aws(config, ['s3', 'sync', cache, `s3://${bucket}/cache/${b}/`, '--exclude', '*', '--include', '*.txt', ...excluding(gone, `cache/${b}/`), ...withoutLinks(linked), '--content-type', 'text/plain; charset=utf-8', '--no-progress', ...extra], { inherit: true });
}
console.error('done');
