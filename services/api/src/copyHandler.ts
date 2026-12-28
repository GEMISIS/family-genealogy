/**
 * Lambda entry for the copy function: fetches the web pages cited by sources that were added on the site
 * and keeps a copy of each in the archive bucket (core/web-copies.ts). An EventBridge schedule invokes it,
 * and so does the API function when a source has just been added; the event says nothing either way.
 *
 * Environment: DSQL_ENDPOINT, DSQL_DB_ROLE (fh_copier: sources and their files), ARCHIVE_BUCKET. Its role may
 * connect to the cluster and put objects under `web/`; it can read, list or delete nothing in the bucket.
 * What it fetches is chosen by members, so the guard on addresses is the fetcher's (core/web-fetch.ts).
 */
import { dsqlFromEnv, jsonLog, requireEnv } from './aws/index';
import { S3BlobStore } from './aws/s3';
import { createWebFetcher } from './core/web-fetch';
import type { CopyRun, SourceCopyService } from './core/web-copies';
import { createSourceCopyService } from './core/web-copies';

let copies: SourceCopyService | undefined;

export async function handler(): Promise<CopyRun> {
  try {
    copies ??= createSourceCopyService({ db: dsqlFromEnv(process.env, 'fh_copier'), archive: new S3BlobStore(requireEnv(process.env, 'ARCHIVE_BUCKET')), web: createWebFetcher(), now: Date.now, log: jsonLog });
    return await copies.run();
  } catch (e) {
    console.log(JSON.stringify({ event: 'source_copies_failed', name: e instanceof Error ? e.name : 'unknown' }));
    throw e;
  }
}
