/**
 * Lambda entry for the image function: re-encodes one picture a member uploaded (core/images.ts).
 * The API function invokes it directly (never the browser); the event is an `ImageJob` (a picture of
 * a member's own story) or a `StripJob` (`kind: 'strip'`: a picture attached to a suggestion,
 * rewritten without its metadata), or a `PreviewJob` (`kind: 'preview'`: a picture of the site, answered
 * small for a link preview; nothing is written).
 *
 * Environment: DATA_BUCKET. Its role may read and delete under `uploads/quarantine/*`, write under
 * `media/*` and `uploads/attached/*` of that bucket, nothing else: no database, no user pool, no
 * network beyond S3. A picture that cannot be decoded answers `{error: "not_an_image"}` (and the
 * upload is deleted).
 */
import { requireEnv } from './aws/env';
import { S3BlobStore } from './aws/s3';
import { runImageJob, runPreviewJob, runStripJob } from './core/images';
import type { ImageJob, ImageResult, PreviewJob, PreviewResult, StripJob, StripResult } from './ports';
import { ImageError } from './ports';

let store: S3BlobStore | undefined;

type Job = ImageJob | StripJob | PreviewJob;
const isStrip = (event: Job): event is StripJob => (event as StripJob | undefined)?.kind === 'strip';
const isPreview = (event: Job): event is PreviewJob => (event as PreviewJob | undefined)?.kind === 'preview';

export async function handler(event: Job): Promise<ImageResult | StripResult | PreviewResult | { error: string }> {
  store ??= new S3BlobStore(requireEnv(process.env, 'DATA_BUCKET'));
  try {
    if (isStrip(event)) {
      const stripped = await runStripJob(store, event);
      console.log(JSON.stringify({ event: 'attachment_stripped', width: stripped.width, height: stripped.height, bytes: stripped.bytes }));
      return stripped;
    }
    if (isPreview(event)) {
      const small = await runPreviewJob(store, event);
      console.log(JSON.stringify({ event: 'preview_made', width: small.width, height: small.height, bytes: small.bytes }));
      return small;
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
