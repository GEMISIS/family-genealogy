/**
 * Rewrites, without their metadata, the attached pictures already stored before the site did it by
 * itself (services/api/src/core/uploads.ts: since then a picture is rewritten when the suggestion
 * is sent, and only its clean copy is ever approved).
 *
 *   npx tsx scripts/strip-attachment-metadata.ts --dry-run   lists what would be rewritten; changes nothing
 *   npx tsx scripts/strip-attachment-metadata.ts             rewrites it
 *
 * What it looks at: every JPEG, PNG and TIFF under uploads/approved/ (what relatives can download)
 * and uploads/attached/ in the data bucket, and the scans copied from approved uploads into the
 * archive bucket (sources/scan-*; the workspace's own archive is never touched). A picture that still
 * carries EXIF (camera, time, GPS position), XMP, IPTC, a colour profile, text, an orientation tag
 * or (a TIFF) any of the descriptive tags core/images.ts `tiffMetadataTags` lists
 * is rewritten exactly as the site does it (core/images.ts `stripMetadata`: upright, same pixel
 * dimensions, same format), put back under the same key with the same content type, and every older
 * version of that key is deleted, so the original cannot be fetched back from the bucket's history.
 * A picture without any of it is left alone: a second run finds nothing to do.
 *
 * A file that cannot be rewritten is listed and left as it is: remove it on the site (an admin's
 * "remove for good" on the upload) if it must not be shared. The size the database lists for a
 * rewritten file is the old one until it is next changed; nothing reads that size to serve it.
 *
 * uploads/quarantine/ is not rewritten: nothing there is served to other members, and it expires by
 * itself within days (infra/lib/storage.ts). Files of a suggestion sent before this change that is
 * still undecided are there too: the site rewrites a picture among them when it is approved, but
 * the lifecycle rule takes them 3 days after they were uploaded, so the script lists them.
 *
 * Goes through the guard of scripts/lib/common.ts (the profile of infra/config.json, nothing ambient,
 * the account checked) and the AWS CLI. Run --dry-run first.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storedMetadata, stripMetadata } from '../services/api/src/core/images';
import { aws, need, parseArgs, setup } from './lib/common.ts';
import type { DeployConfig } from './lib/common.ts';

const TYPES: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', tif: 'image/tiff' };
const UPLOAD_RE = /^uploads\/(?:attached|approved\/[A-Za-z0-9_-]{1,80})\/[A-Za-z0-9_-]{1,80}\.(jpg|png|tif)$/;
const SCAN_RE = /^sources\/scan-[A-Za-z0-9._-]{1,170}\.(jpg|png|tif)$/;
const QUARANTINE_RE = /^uploads\/quarantine\/[A-Za-z0-9_-]{1,80}\.(jpg|png|tif|pdf)$/;

interface Listed {
  Key: string;
  LastModified?: string;
}

function list(config: DeployConfig, bucket: string, prefix: string): Listed[] {
  const out = aws<{ Contents?: Listed[] }>(config, ['s3api', 'list-objects-v2', '--bucket', bucket, '--prefix', prefix]);
  return out.Contents ?? [];
}

/** Deletes every version and delete marker of exactly `key` except `keep`. Returns how many went. */
function dropOlderVersions(config: DeployConfig, bucket: string, key: string, keep: string): number {
  const res = aws<{ Versions?: { Key: string; VersionId: string }[]; DeleteMarkers?: { Key: string; VersionId: string }[] }>(config, ['s3api', 'list-object-versions', '--bucket', bucket, '--prefix', key]);
  const old = [...(res.Versions ?? []), ...(res.DeleteMarkers ?? [])].filter((v) => v.Key === key && v.VersionId !== keep);
  for (const v of old) aws(config, ['s3api', 'delete-object', '--bucket', bucket, '--key', key, '--version-id', v.VersionId]);
  return old.length;
}

async function main(): Promise<number> {
  const { flags } = parseArgs(process.argv.slice(2));
  const unknown = Object.keys(flags).filter((f) => f !== 'dry-run');
  if (unknown.length) {
    console.error(`unknown option --${unknown[0]}; the only option is --dry-run`);
    return 2;
  }
  const dry = flags['dry-run'] === true;
  const { config, outputs } = setup();
  const data = need(outputs, 'DataBucketName');
  const archive = need(outputs, 'ArchiveBucketName');

  const targets: { bucket: string; key: string; type: string }[] = [];
  for (const o of list(config, data, 'uploads/')) {
    const m = UPLOAD_RE.exec(o.Key);
    if (m) targets.push({ bucket: data, key: o.Key, type: TYPES[m[1]] });
  }
  for (const o of list(config, archive, 'sources/scan-')) {
    const m = SCAN_RE.exec(o.Key);
    if (m) targets.push({ bucket: archive, key: o.Key, type: TYPES[m[1]] });
  }
  console.error(`${targets.length} stored picture(s) to look at${dry ? ' (dry run: nothing is changed)' : ''}`);

  const tmp = mkdtempSync(join(tmpdir(), 'fh-strip-'));
  let rewritten = 0;
  let clean = 0;
  const failed: string[] = [];
  try {
    for (const [i, t] of targets.entries()) {
      const file = join(tmp, `in-${i}`);
      aws(config, ['s3api', 'get-object', '--bucket', t.bucket, '--key', t.key, file]);
      const bytes = readFileSync(file);
      const found = await storedMetadata(bytes);
      rmSync(file, { force: true });
      if (!found.length) {
        clean++;
        continue;
      }
      if (dry) {
        console.log(`would rewrite  s3://${t.bucket}/${t.key}  (${found.join(', ')})`);
        rewritten++;
        continue;
      }
      let out: Buffer;
      try {
        out = (await stripMetadata(bytes, t.type)).data;
      } catch (e) {
        failed.push(`s3://${t.bucket}/${t.key} (${e instanceof Error ? e.message : String(e)})`);
        continue;
      }
      const outFile = join(tmp, `out-${i}`);
      writeFileSync(outFile, out);
      const put = aws<{ VersionId?: string }>(config, ['s3api', 'put-object', '--bucket', t.bucket, '--key', t.key, '--body', outFile, '--content-type', t.type]);
      rmSync(outFile, { force: true });
      if (!put.VersionId) {
        failed.push(`s3://${t.bucket}/${t.key} (written, but S3 named no version: the older versions were left; is versioning on?)`);
        continue;
      }
      const dropped = dropOlderVersions(config, t.bucket, t.key, put.VersionId);
      console.log(`rewrote  s3://${t.bucket}/${t.key}  (removed: ${found.join(', ')}; ${dropped} older version(s) deleted)`);
      rewritten++;
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  const waiting = list(config, data, 'uploads/quarantine/').filter((o) => QUARANTINE_RE.test(o.Key));
  console.error(`${dry ? 'would rewrite' : 'rewrote'} ${rewritten}; already clean ${clean}; could not rewrite ${failed.length}`);
  for (const f of failed) console.error(`  not rewritten, left as it was: ${f}`);
  if (waiting.length) {
    console.error(
      `${waiting.length} file(s) in uploads/quarantine/: unused uploads, or files of suggestions sent before this change that are still undecided. They expire 3 days after their upload; decide such suggestions first.`,
    );
  }
  return failed.length ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
