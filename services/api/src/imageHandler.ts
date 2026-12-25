/**
 * Lambda entry for the image function: re-encodes one picture a member uploaded (core/images.ts).
 * The API function invokes it directly (never the browser); the event is an `ImageJob`.
 *
 * Environment: DATA_BUCKET. Its role may read and delete under `uploads/quarantine/*` and write
 * under `media/*` of that bucket, nothing else: no database, no user pool, no network beyond S3.
 * A picture that cannot be decoded answers `{error: "not_an_image"}` (and the upload is deleted).
 */
import { requireEnv } from './aws/env';
import { S3BlobStore } from './aws/s3';
import { runImageJob } from './core/images';
import type { ImageJob, ImageResult } from './ports';
import { ImageError } from './ports';

let store: S3BlobStore | undefined;

export async function handler(event: ImageJob): Promise<ImageResult | { error: string }> {
  store ??= new S3BlobStore(requireEnv(process.env, 'DATA_BUCKET'));
  try {
    const result = await runImageJob(store, event);
    console.log(JSON.stringify({ event: 'image_processed', width: result.width, height: result.height, bytes: result.bytes, recrop: event?.recrop === true }));
    return result;
  } catch (e) {
    if (e instanceof ImageError) {
      console.log(JSON.stringify({ event: 'image_refused', code: e.code }));
      return { error: e.code };
    }
    console.log(JSON.stringify({ event: 'image_failed', name: e instanceof Error ? e.name : 'unknown' }));
    throw e;
  }
}
