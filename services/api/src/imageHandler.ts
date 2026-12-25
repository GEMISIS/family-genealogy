/**
 * Lambda entry for the image function: re-encodes one picture a member uploaded (core/images.ts).
 * The API function invokes it directly (never the browser); the event is an `ImageJob` (a picture of
 * a member's own story) or a `StripJob` (`kind: 'strip'`: a picture attached to a suggestion,
 * rewritten without its metadata).
 *
 * Environment: DATA_BUCKET. Its role may read and delete under `uploads/quarantine/*`, write under
 * `media/*` and `uploads/attached/*` of that bucket, nothing else: no database, no user pool, no
 * network beyond S3. A picture that cannot be decoded answers `{error: "not_an_image"}` (and the
 * upload is deleted).
 */
import { requireEnv } from './aws/env';
import { S3BlobStore } from './aws/s3';
import { runImageJob, runStripJob } from './core/images';
import type { ImageJob, ImageResult, StripJob, StripResult } from './ports';
import { ImageError } from './ports';

let store: S3BlobStore | undefined;

const isStrip = (event: ImageJob | StripJob): event is StripJob => (event as StripJob | undefined)?.kind === 'strip';

export async function handler(event: ImageJob | StripJob): Promise<ImageResult | StripResult | { error: string }> {
  store ??= new S3BlobStore(requireEnv(process.env, 'DATA_BUCKET'));
  try {
    if (isStrip(event)) {
      const stripped = await runStripJob(store, event);
      console.log(JSON.stringify({ event: 'attachment_stripped', width: stripped.width, height: stripped.height, bytes: stripped.bytes }));
      return stripped;
    }
    const result = await runImageJob(store, event);
    console.log(JSON.stringify({ event: 'image_processed', width: result.width, height: result.height, bytes: result.bytes, recrop: event?.recrop === true }));
    return result;
  } catch (e) {
    if (e instanceof ImageError) {
      console.log(JSON.stringify({ event: 'image_refused', code: e.code, strip: isStrip(event) }));
      return { error: e.code };
    }
    console.log(JSON.stringify({ event: 'image_failed', name: e instanceof Error ? e.name : 'unknown', strip: isStrip(event) }));
    throw e;
  }
}
