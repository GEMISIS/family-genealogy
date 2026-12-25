/**
 * Re-encoding a picture a member uploaded, before it is ever served to anyone.
 *
 * The bytes a browser sent are never shown as they came. `processImage` decodes them (anything
 * that does not decode as a picture is refused), turns the picture upright by its orientation tag,
 * drops every piece of metadata (camera, capture time, GPS position: nothing is carried over),
 * scales it down to at most `IMAGE_MAX` pixels a side, and writes a JPEG, plus a square portrait
 * crop of `AVATAR_SIZE` pixels that the member can place.
 *
 * Formats: JPEG, PNG, WebP, TIFF, GIF and AVIF decode. HEIC (the default of iPhone cameras) does
 * NOT: sharp's prebuilt libvips carries libheif with the AV1 codec only, not HEVC (checked on
 * sharp 0.35.6: `sharp.format.heif.input.fileSuffix` is `[".avif"]`). A HEIC upload is refused with
 * a message that says to choose JPEG or PNG.
 *
 * This module imports sharp (a native library), so only the image function, the local dev server
 * and the tests import it; the API function reaches it through the `ImageProcessor` port.
 */
import sharp from 'sharp';
import type { BlobStore, Crop, ImageJob, ImageProcessor, ImageResult } from '../ports';
import { ImageError } from '../ports';

export const IMAGE_MAX = 2400;
export const AVATAR_SIZE = 400;
/** A picture larger than this many pixels is refused before it is decoded in full (a decompression bomb). */
export const MAX_INPUT_PIXELS = 80_000_000;
const DECODABLE = new Set(['jpeg', 'png', 'webp', 'tiff', 'gif', 'heif']);

export interface Processed {
  image: Buffer;
  avatar: Buffer;
  width: number;
  height: number;
  crop: Crop;
}

/** The square a portrait is cut from: the one asked for, kept inside the picture; by default the middle. */
export function squareIn(width: number, height: number, crop?: Crop): Crop {
  const side = Math.min(width, height);
  const whole = (n: unknown) => typeof n === 'number' && Number.isFinite(n);
  if (!crop || !whole(crop.x) || !whole(crop.y) || !whole(crop.size)) return { x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), size: side };
  const size = Math.max(16, Math.min(side, Math.round(crop.size)));
  return { x: Math.max(0, Math.min(width - size, Math.round(crop.x))), y: Math.max(0, Math.min(height - size, Math.round(crop.y))), size };
}

/** Cuts the portrait square out of an already processed picture. */
export async function cutAvatar(image: Uint8Array, crop?: Crop): Promise<{ avatar: Buffer; crop: Crop; width: number; height: number }> {
  const meta = await sharp(image).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (!width || !height) throw new ImageError('not_an_image');
  const square = squareIn(width, height, crop);
  const avatar = await sharp(image).extract({ left: square.x, top: square.y, width: square.size, height: square.size }).resize(AVATAR_SIZE, AVATAR_SIZE).jpeg({ quality: 86, mozjpeg: true }).toBuffer();
  return { avatar, crop: square, width, height };
}

/** Throws ImageError(`not_an_image`) for anything that is not a picture this build can decode. */
export async function processImage(input: Uint8Array, crop?: Crop): Promise<Processed> {
  let image: Buffer;
  let width: number;
  let height: number;
  try {
    const meta = await sharp(input, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    if (!meta.format || !DECODABLE.has(meta.format) || !meta.width || !meta.height) throw new ImageError('not_an_image');
    // `rotate()` with no angle applies the orientation tag; no `withMetadata`/`keepExif`, so the
    // output carries no EXIF, no XMP, no IPTC and no colour profile beyond plain sRGB
    const out = await sharp(input, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize({ width: IMAGE_MAX, height: IMAGE_MAX, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .jpeg({ quality: 86, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    image = out.data;
    width = out.info.width;
    height = out.info.height;
  } catch (e) {
    if (e instanceof ImageError) throw e;
    throw new ImageError(/pixel limit/i.test(e instanceof Error ? e.message : '') ? 'too_large' : 'not_an_image');
  }
  const cut = await cutAvatar(image, crop);
  return { image, avatar: cut.avatar, width, height, crop: cut.crop };
}

const SOURCE_RE = /^uploads\/quarantine\/[A-Za-z0-9_-]{1,80}\.(?:jpg|png|tif|pdf)$/;
const MEDIA_RE = /^media\/[a-z0-9]{1,64}\.jpg$/;

/**
 * One job against a store: read, process, write both outputs, delete the original (every stored
 * version). The keys are checked here as well, so the function cannot be pointed at anything but
 * an upload in quarantine and the media prefix.
 */
export async function runImageJob(store: BlobStore, job: ImageJob): Promise<ImageResult> {
  if (!MEDIA_RE.test(job.imageKey) || !MEDIA_RE.test(job.avatarKey) || job.imageKey === job.avatarKey) throw new Error('BadImageJob');
  if (job.recrop) {
    if (job.sourceKey !== job.imageKey) throw new Error('BadImageJob');
    const cut = await cutAvatar(await store.getBytes(job.imageKey), job.crop);
    await store.putBytes(job.avatarKey, cut.avatar, 'image/jpeg');
    return { width: cut.width, height: cut.height, bytes: cut.avatar.length, crop: cut.crop };
  }
  if (!SOURCE_RE.test(job.sourceKey)) throw new Error('BadImageJob');
  const original = await store.getBytes(job.sourceKey);
  let done: Processed;
  try {
    done = await processImage(original, job.crop);
  } catch (e) {
    // what could not be read as a picture does not stay
    await store.remove(job.sourceKey);
    throw e;
  }
  await store.putBytes(job.imageKey, done.image, 'image/jpeg');
  await store.putBytes(job.avatarKey, done.avatar, 'image/jpeg');
  await store.remove(job.sourceKey);
  return { width: done.width, height: done.height, bytes: done.image.length, crop: done.crop };
}

/** The processor run in this process (tests, the local dev server, and inside the image function itself). */
export function localImageProcessor(store: BlobStore): ImageProcessor {
  return { process: (job) => runImageJob(store, job) };
}
