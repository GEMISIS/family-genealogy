// What scripts/publish-data.ts would upload, skip and delete: the plan, worked out from a local
// folder and a listing of the bucket. The listing is an argument, so scripts/publish-data.test.ts
// can hand in a canned one and no AWS is involved.
//
// What the deployed site reads from S3 that a workspace build makes:
//   - pictures: <workspace>/site/p/<name>.jpg -> s3://<data bucket>/media/<name>.jpg. The API hands
//     out a signed link to `media/<name>` (services/api/src/routes/tree.ts, GET /api/media/file/:name)
//     and its role may read media/* and uploads/* of that bucket, nothing else
//     (infra/lib/family-history-stack.ts);
//   - saved copies of sources: the archive bucket, uploaded by scripts/sync-archive.ts.
// What it does not read from S3 any more:
//   - the record (people, sources, chapters, notebooks: site/data/*.json) and the list of saved copies
//     (api-data/copies.json): both are in the database, loaded by scripts/import-workspace.ts
//     (services/api/src/db/importer.ts reads them; db/tree-store.ts serves them);
//   - map outlines: web/geo is part of the site shell that the stack deploys (infra/lib/site.ts).
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MEDIA_NAME_RE, MEDIA_NAME_RULE } from '../../services/api/src/core/media-name.ts';
import { linkLines } from './links.ts';

/** Where pictures live in the data bucket. */
export const MEDIA_PREFIX = 'media/';
/** Where the JSON record used to be published. Nothing reads it any more. */
export const OLD_RECORD_PREFIX = 'data/';

/** A file name the API serves (services/api/src/core/media-name.ts). Anything else in site/p would never be shown. */
export const SERVED_NAME = MEDIA_NAME_RE;
/**
 * A name the data build gives a picture: `<7 hex>.jpg`, and `a<7 hex>.jpg` for a portrait crop
 * (tools/photos.ts). A picture a member adds on the site is `<24 hex>.jpg` / `<24 hex>a.jpg` in the
 * same prefix (services/api/src/core/story.ts): it exists nowhere but in the bucket, so --delete goes
 * by this shape and never touches anything else.
 */
export const BUILT_NAME = /^a?[0-9a-f]{7}\.jpg$/;

/** The script will not do what was asked; the message says why, in plain words. Nothing was changed. */
export class PublishRefusal extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'PublishRefusal';
  }
}

/**
 * The workspace to publish from. `named` is what the operator chose (--workspace, else FH_WORKSPACE);
 * `found` is where the tools look otherwise (./family-history when it exists, else the sample).
 * The invented family in `sample` is published only when it was named.
 */
export function chooseWorkspace(named: string | undefined, found: string, sample: string): string {
  if (named) return named;
  if (found === sample) {
    throw new PublishRefusal('No private workspace (./family-history) was found, and the invented family in ./sample is not published by accident. Set FH_WORKSPACE=sample to do it on purpose.');
  }
  return found;
}

export interface LocalPictures {
  /** File names the site can serve, sorted. */
  pictures: string[];
  /** Other files in the folder (another type, capitals in the name …): never uploaded. Hidden files and folders are not listed at all. */
  notServable: string[];
  /** Links, whatever they are called and lead to: never read or uploaded. */
  links: string[];
}

/** The pictures of a built workspace: the plain files of `<workspace>/site/p`. A folder that is not there has none. */
export function readPictures(dir: string): LocalPictures {
  const there = (existsSync(dir) ? readdirSync(dir) : []).filter((n) => !n.startsWith('.')).sort().map((n) => ({ n, at: lstatSync(join(dir, n)) }));
  const names = there.filter((x) => x.at.isFile()).map((x) => x.n);
  return { pictures: names.filter((n) => SERVED_NAME.test(n)), notServable: names.filter((n) => !SERVED_NAME.test(n)), links: there.filter((x) => x.at.isSymbolicLink()).map((x) => x.n) };
}

/** The objects under one prefix of the bucket: key without the prefix → ETag without its quotes. */
export type ListRemote = (prefix: string) => Map<string, string>;

/** `aws s3api list-objects-v2 --prefix <prefix>` (all pages, as the CLI returns them) as a ListRemote answer. */
export function remoteListing(answer: unknown, prefix: string): Map<string, string> {
  const contents = answer && typeof answer === 'object' && 'Contents' in answer ? answer.Contents : undefined;
  const out = new Map<string, string>();
  for (const o of Array.isArray(contents) ? (contents as { Key?: unknown; ETag?: unknown }[]) : []) {
    if (typeof o?.Key !== 'string' || !o.Key.startsWith(prefix) || o.Key.length === prefix.length) continue;
    out.set(o.Key.slice(prefix.length), typeof o.ETag === 'string' ? o.ETag.replace(/"/g, '') : '');
  }
  return out;
}

export const md5File = (file: string): string => createHash('md5').update(readFileSync(file)).digest('hex');

export interface PublishPlan {
  /** Pictures the bucket does not have. */
  added: string[];
  /** Pictures whose content differs from the bucket's (MD5 against the object's ETag). */
  changed: string[];
  unchanged: string[];
  /** Local files the site cannot serve: skipped. */
  notServable: string[];
  /** Links in the folder: skipped, and what the bucket has under their names is left alone. */
  links: string[];
  /** Local pictures that were removed for good on the site (scripts/lib/removed.ts): skipped. */
  removed: string[];
  /** Pictures an earlier build put in the bucket that this build no longer has: removed only with --delete. */
  stale: string[];
  /** Everything else under media/ (pictures members added on the site, above all): never touched. */
  siteOwn: string[];
  /** The JSON record of earlier deploys, `data/<name>.json`: removed only with --prune-old-record. */
  oldRecord: string[];
  /** Anything else under data/: never touched. */
  oldOther: string[];
}

/**
 * Compare the pictures in `dir` with the bucket as `list` shows it. Reads only: the folder, the
 * content of the pictures the bucket already has (to tell changed from unchanged), two listings.
 * `gone`: names of pictures removed for good on the site. They are as if the workspace did not have them,
 * so one that an earlier run put back is among the stale.
 */
export function planPublish(dir: string, list: ListRemote, gone: ReadonlySet<string> = new Set(), md5: (file: string) => string = md5File): PublishPlan {
  const all = readPictures(dir);
  const { notServable, links } = all;
  const pictures = all.pictures.filter((n) => !gone.has(n));
  const remote = list(MEDIA_PREFIX);
  const added: string[] = [], changed: string[] = [], unchanged: string[] = [];
  for (const n of pictures) {
    const etag = remote.get(n);
    if (etag === undefined) added.push(n);
    else if (etag !== md5(join(dir, n))) changed.push(n);
    else unchanged.push(n);
  }
  const local = new Set(pictures);
  const onlyRemote = [...remote.keys()].filter((k) => !local.has(k) && !links.includes(k)).sort();
  const old = [...list(OLD_RECORD_PREFIX).keys()].sort();
  const recordFile = (k: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(k);
  return {
    added,
    changed,
    unchanged,
    notServable,
    links,
    removed: all.pictures.filter((n) => gone.has(n)),
    stale: onlyRemote.filter((k) => BUILT_NAME.test(k)),
    siteOwn: onlyRemote.filter((k) => !BUILT_NAME.test(k)),
    oldRecord: old.filter(recordFile),
    oldOther: old.filter((k) => !recordFile(k)),
  };
}

export interface PublishChoices {
  /** --dry-run: say what would happen, change nothing. */
  dryRun: boolean;
  /** --delete: also remove the pictures of an earlier build that this one no longer has. */
  deleteStale: boolean;
  /** --prune-old-record: also remove the JSON record of earlier deploys. */
  pruneOldRecord: boolean;
}

export interface PublishActions {
  /** File names in the local folder to upload to media/. */
  upload: string[];
  /** Whole object keys to delete. */
  remove: string[];
}

/** What a run with these choices changes in the bucket. A dry run changes nothing; nothing is deleted without its flag. */
export function actionsOf(plan: PublishPlan, choices: PublishChoices): PublishActions {
  if (choices.dryRun) return { upload: [], remove: [] };
  return {
    upload: [...plan.added, ...plan.changed],
    remove: [
      ...(choices.deleteStale ? plan.stale.map((n) => MEDIA_PREFIX + n) : []),
      ...(choices.pruneOldRecord ? plan.oldRecord.map((n) => OLD_RECORD_PREFIX + n) : []),
    ],
  };
}

/** How many files were left out because they were removed for good, for the operator: a count and a kind, never which. */
export const skippedLine = (n: number, one: string, many: string): string[] => (n ? [`${count(n, one, many)} removed for good on the site: skipped`] : []);

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The plan for the operator's screen: `+` new, `~` changed, `-` deleted by this run (or by the run this dry run stands for), `?` left where it is. */
export function describePlan(plan: PublishPlan, choices: PublishChoices): string[] {
  const lines = [`pictures: ${plan.added.length} new, ${plan.changed.length} changed, ${plan.unchanged.length} unchanged`];
  for (const n of plan.added) lines.push(`  + ${MEDIA_PREFIX}${n}`);
  for (const n of plan.changed) lines.push(`  ~ ${MEDIA_PREFIX}${n}`);
  for (const line of skippedLine(plan.removed.length, 'picture', 'pictures')) lines.push(`  ${line}`);
  if (plan.stale.length) {
    lines.push(`  ${count(plan.stale.length, 'picture', 'pictures')} of an earlier build ${plan.stale.length === 1 ? 'is' : 'are'} only in the bucket${choices.deleteStale ? (choices.dryRun ? ' (would be deleted)' : ' (deleting)') : ' (kept; removed only with --delete)'}`);
    for (const n of plan.stale) lines.push(`  ${choices.deleteStale ? '-' : '?'} ${MEDIA_PREFIX}${n}`);
  }
  if (plan.siteOwn.length) lines.push(`  ${count(plan.siteOwn.length, 'other object', 'other objects')} under ${MEDIA_PREFIX} did not come from a build (pictures members added on the site): never touched`);
  if (plan.notServable.length) {
    lines.push(`  ${count(plan.notServable.length, 'file', 'files')} in the folder ${plan.notServable.length === 1 ? 'is' : 'are'} not a picture the site serves (${MEDIA_NAME_RULE}): skipped`);
    for (const n of plan.notServable) lines.push(`  ! ${n}`);
  }
  for (const line of linkLines(plan.links)) lines.push(`  ${line}`);
  if (plan.oldRecord.length) {
    const what = `old record: ${count(plan.oldRecord.length, 'file', 'files')} under ${OLD_RECORD_PREFIX} from earlier deploys; nothing reads ${plan.oldRecord.length === 1 ? 'it' : 'them'} any more`;
    if (choices.pruneOldRecord) {
      lines.push(`${what}${choices.dryRun ? ' (would be deleted)' : ' (deleting)'}`);
      for (const n of plan.oldRecord) lines.push(`  - ${OLD_RECORD_PREFIX}${n}`);
    } else {
      lines.push(`${what} (kept; list them with --prune-old-record --dry-run, delete them with --prune-old-record)`);
    }
  } else if (choices.pruneOldRecord) {
    lines.push(`old record: nothing under ${OLD_RECORD_PREFIX} to delete`);
  }
  if (plan.oldOther.length && (choices.pruneOldRecord || plan.oldRecord.length)) {
    lines.push(`  ${count(plan.oldOther.length, 'other object', 'other objects')} under ${OLD_RECORD_PREFIX} ${plan.oldOther.length === 1 ? 'is' : 'are'} not a record file (<name>.json): never touched`);
  }
  return lines;
}

/** A path as a shell argument. */
const shellWord = (s: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/**
 * What the operator does after the pictures: load the record itself into the database. The
 * arguments are the ones scripts/import-workspace.ts takes; its default workspace is
 * `defaultWorkspace` (./family-history), so any other is named.
 */
export function nextStep(workspace: string, defaultWorkspace: string): string[] {
  const where = workspace === defaultWorkspace ? '' : ` --workspace ${shellWord(workspace)}`;
  return [
    'Next: the record itself (people, sources, chapters, and which picture shows whom) goes into the database, not into S3:',
    `  npx tsx scripts/import-workspace.ts${where} --dry-run     # what would change`,
    `  npx tsx scripts/import-workspace.ts${where}               # write it`,
  ];
}
