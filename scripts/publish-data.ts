// Optional: only for a family that keeps its research in files. A site that starts empty never runs this.
//
// Publish the pictures of a built workspace to the private data bucket.
//
//   npx tsx scripts/publish-data.ts [--workspace <dir>] [--dry-run] [--delete] [--prune-old-record]
//
//   <workspace>/site/p/<name>.jpg  ->  s3://<DataBucketName>/media/<name>.jpg
//
// Pictures are all this script publishes (it keeps its name because the guides and other scripts
// point at it). The record itself (people, sources, chapters, notebooks, and the list of saved
// copies in api-data/copies.json) is no longer uploaded anywhere: it lives in the database and is
// loaded with scripts/import-workspace.ts, which this script names as the next step when it ends.
// The saved copies of sources go to the archive bucket with scripts/sync-archive.ts; the map
// outlines (web/geo) are part of the site shell that `npm run deploy` uploads.
//
// The workspace is --workspace, else FH_WORKSPACE, else ./family-history. The invented family in
// ./sample is published only when it is named. Nothing is built here: build the workspace first
// (npx tsx tools/build.ts, or npm run rebuild).
//
// --dry-run           print what would change; upload nothing, delete nothing
// --delete            also remove pictures an earlier build put under media/ that this build no
//                     longer has. Pictures members added on the site are in the same prefix and are
//                     never touched (they have another kind of name: scripts/lib/pictures.ts). Run
//                     the import first, so that the database no longer points at what is removed.
// --prune-old-record  also remove the JSON record of earlier deploys, data/<name>.json, which nothing
//                     reads any more. Never done without this flag; with --dry-run it lists them.
//
// A picture that an administrator removed for good on the site is not uploaded again, though the workspace still
// has it: the database is asked which those are (scripts/lib/removed.ts). When it cannot be asked nothing is uploaded;
// a dry run says so and goes on.
//
// Only pictures whose MD5 differs from the object's ETag are uploaded. The bucket is versioned: a
// deleted object can be restored for 90 days, and is gone for good after that.
//
// The plan (what is new, changed, stale, the site's own) is worked out in scripts/lib/pictures.ts
// and tested in scripts/publish-data.test.ts without AWS.
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { workspaceDir } from '../tools/lib/workspace.ts';
import { deployedDb } from './db-lib.ts';
import { aws, die, need, parseArgs, REPO_ROOT, setup } from './lib/common.ts';
import { folderIn, isPlain } from './lib/links.ts';
import { actionsOf, chooseWorkspace, describePlan, MEDIA_PREFIX, nextStep, planPublish, PublishRefusal, readPictures, remoteListing } from './lib/pictures.ts';
import type { ListRemote, PublishChoices } from './lib/pictures.ts';
import { hasWorkspace, nothingToLoad } from './lib/next.ts';
import { askRemoved, removedHere, RemovedUnknown } from './lib/removed.ts';

const USAGE = 'usage: npx tsx scripts/publish-data.ts [--workspace <dir>] [--dry-run] [--delete] [--prune-old-record]';

const { flags, positional } = parseArgs(process.argv.slice(2));
if (flags.help !== undefined) {
  console.log(USAGE);
  process.exit(0);
}
if (flags.build !== undefined) die('this script no longer builds or uploads the record. Build the workspace first (npx tsx tools/build.ts), publish the pictures with this script, then load the record with npx tsx scripts/import-workspace.ts.');
const SWITCHES = ['dry-run', 'delete', 'prune-old-record'];
// a switch followed by a stray word would swallow it as its value: refuse rather than guess
const misused = Object.entries(flags).some(([k, v]) => (k === 'workspace' ? v === true : !SWITCHES.includes(k) || v !== true));
if (positional.length || misused) {
  console.error(USAGE);
  process.exit(2);
}
const choices: PublishChoices = { dryRun: flags['dry-run'] === true, deleteStale: flags.delete === true, pruneOldRecord: flags['prune-old-record'] === true };

// --- which workspace, and what it holds: before anything is asked of AWS --------------------------
const DEFAULT_WORKSPACE = join(REPO_ROOT, 'family-history');
const named = typeof flags.workspace === 'string' ? flags.workspace : process.env.FH_WORKSPACE;
if (!named && !hasWorkspace(REPO_ROOT)) {
  for (const line of nothingToLoad('picture')) console.log(line);
  process.exit(0);
}
let WORKSPACE: string;
try {
  WORKSPACE = chooseWorkspace(named ? resolve(named) : undefined, workspaceDir([]), join(REPO_ROOT, 'sample'));
} catch (e) {
  if (e instanceof PublishRefusal) die(e.message);
  throw e;
}
console.log(`workspace: ${WORKSPACE}`);
const MEDIA_DIR = join(WORKSPACE, 'site', 'p');
if (existsSync(MEDIA_DIR) && folderIn(WORKSPACE, 'site', 'p') === null) die(`${MEDIA_DIR} is reached through a link, which could lead out of the workspace. Build the workspace again, so that it is a folder of its own (npx tsx tools/build.ts --workspace ${WORKSPACE}).`);
const here = readPictures(MEDIA_DIR);
if (!here.pictures.length) {
  if (choices.deleteStale) die(`no pictures in ${MEDIA_DIR}: with --delete that would remove every built picture from the bucket. Build the workspace first (npx tsx tools/build.ts --workspace ${WORKSPACE}).`);
  console.warn(`warning: no pictures in ${MEDIA_DIR} (a workspace that has photographs gets them from the build: npx tsx tools/build.ts)`);
}

const { config, outputs } = setup(); // profile guard + account check before anything is read from the bucket
const bucket = need(outputs, 'DataBucketName');

const list: ListRemote = (prefix) => remoteListing(aws(config, ['s3api', 'list-objects-v2', '--bucket', bucket, '--prefix', prefix]), prefix);
let gone: ReadonlySet<string>;
try {
  gone = removedHere(WORKSPACE, await askRemoved(() => deployedDb(config, need(outputs, 'DbEndpoint')), choices.dryRun, console.warn), 'pictures').pictures;
} catch (e) {
  if (e instanceof RemovedUnknown) die(e.message);
  throw e;
}
const plan = planPublish(MEDIA_DIR, list, gone);
for (const line of describePlan(plan, choices)) console.log(line);

const { upload, remove } = actionsOf(plan, choices);
if (upload.length) {
  // one `aws s3 cp --recursive` of a folder that holds exactly the pictures to send
  const stage = mkdtempSync(join(tmpdir(), 'fh-publish-'));
  try {
    // (looked at again as it is read: the plan was made a while ago)
    for (const n of upload) if (isPlain(join(MEDIA_DIR, n), 'file')) copyFileSync(join(MEDIA_DIR, n), join(stage, n));
    aws(config, ['s3', 'cp', stage, `s3://${bucket}/${MEDIA_PREFIX}`, '--recursive', '--only-show-errors', '--content-type', 'image/jpeg'], { inherit: true });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
for (const key of remove) aws(config, ['s3', 'rm', `s3://${bucket}/${key}`, '--only-show-errors'], { inherit: true });

if (choices.dryRun) console.log('dry run: nothing uploaded, nothing deleted');
else console.log(`pictures: ${upload.length} uploaded to s3://${bucket}/${MEDIA_PREFIX}${remove.length ? `, ${remove.length} object${remove.length === 1 ? '' : 's'} deleted` : ''}`);
for (const line of nextStep(WORKSPACE, DEFAULT_WORKSPACE)) console.log(line);
