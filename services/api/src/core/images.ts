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
 * Attachments (scans and photographs sent with a suggestion or a report) go through
 * `stripMetadata` instead: the same picture at the same size and in the same format, with every
 * piece of metadata gone, written to `uploads/attached/` when the suggestion is sent.
 *
 * This module imports sharp (a native library), so only the image function, the local dev server
 * and the tests import it; the API function reaches it through the `ImageProcessor` port.
 */
import sharp, { type Metadata } from 'sharp';
import type { BlobStore, Crop, ImageJob, ImageProcessor, ImageResult, PreviewJob, PreviewResult, StripJob, StripResult } from '../ports';
import { ImageError } from '../ports';
import { CARD_HEIGHT, CARD_WIDTH } from './share-tags';

export const IMAGE_MAX = 2400;
export const AVATAR_SIZE = 400;
/** How far a small picture is enlarged on a preview card; past that it looks soft, and the blurred background fills the rest. */
export const PREVIEW_UPSCALE = 1.5;
/** What a preview card may weigh (messaging apps pass over heavy pictures); a busy picture is written at a lower quality to stay under it. */
export const PREVIEW_MAX_BYTES = 300_000;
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

/**
 * One of the site's pictures as the card of a link preview (core/shares.ts): always CARD_WIDTH×CARD_HEIGHT,
 * whatever its shape, so that every preview is drawn alike. The whole picture stands in the middle, as large
 * as fits (enlarged at most PREVIEW_UPSCALE times), on itself filling the card, blurred and darkened. No
 * words, and no metadata (the research's own pictures are stored as they were found).
 */
export async function previewImage(input: Uint8Array): Promise<Buffer> {
  const opts = { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS } as const;
  const meta = await sharp(input, opts).metadata();
  // the size once turned upright: orientations 5 to 8 lie on their side
  const [w, h] = (meta.orientation ?? 1) >= 5 ? [meta.height, meta.width] : [meta.width, meta.height];
  // decoded in full once: the background is made from the fitted picture, which is large enough for a blur
  const front = await sharp(input, opts)
    .rotate()
    .resize({ width: Math.min(CARD_WIDTH, Math.round(w * PREVIEW_UPSCALE)), height: Math.min(CARD_HEIGHT, Math.round(h * PREVIEW_UPSCALE)), fit: 'inside' })
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  const raw = { width: front.info.width, height: front.info.height, channels: front.info.channels };
  // blurred at a quarter of the size and enlarged again: the same look for a fraction of the work
  const back = await sharp(front.data, { raw }).resize(CARD_WIDTH / 4, Math.ceil(CARD_HEIGHT / 4), { fit: 'cover' }).blur(7).modulate({ brightness: 0.6 }).png().toBuffer();
  const card = await sharp(back)
    .resize(CARD_WIDTH, CARD_HEIGHT, { fit: 'fill' })
    .composite([{ input: front.data, raw, gravity: 'centre' }])
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const encode = (quality: number) => sharp(card.data, { raw: { width: CARD_WIDTH, height: CARD_HEIGHT, channels: card.info.channels } }).jpeg({ quality, mozjpeg: true }).toBuffer();
  let out = await encode(82);
  for (const quality of [65, 45, 25]) if (out.length > PREVIEW_MAX_BYTES) out = await encode(quality);
  return out;
}

/** Reads one picture under media/ and answers its card. The key is checked here as well. */
export async function runPreviewJob(store: BlobStore, job: PreviewJob): Promise<PreviewResult> {
  if (!MEDIA_RE.test(job.sourceKey)) throw new Error('BadImageJob');
  const card = await previewImage(await store.getBytes(job.sourceKey));
  return { bytes: card.length, data: card.toString('base64') };
}

// --- attachments: the same picture, without its metadata ----------------------------------------

/**
 * The formats an attached picture is written back in: the one it was announced (and signed) as, so
 * the stored name, extension and content type always describe the bytes. core/uploads.ts
 * ATTACHMENT_IMAGE_TYPES lists the same three types.
 */
const STRIP_FORMATS: Readonly<Record<string, 'jpeg' | 'png' | 'tiff'>> = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/tiff': 'tiff' };
const STRIP_EXT: Readonly<Record<string, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/tiff': 'tif' };

export interface Stripped {
  data: Buffer;
  width: number;
  height: number;
  /** Pages of a multi-page TIFF (1 for everything else). */
  pages: number;
}

/**
 * A picture attached to a suggestion (often a photograph of a document, where legibility is the
 * point), rewritten with no metadata at all: no EXIF (camera, capture time, GPS position), no XMP,
 * no IPTC, no comments or text chunks, and no colour profile (the pixels are converted to sRGB).
 * The orientation tag is applied to the pixels first, so the picture stays upright. Nothing else
 * changes: the same pixel dimensions (no resizing), and the format it was announced as —
 * JPEG at quality 95 without chroma subsampling, PNG and TIFF (LZW) losslessly. A multi-page TIFF
 * keeps every page. What was sent in another decodable format (a PNG named .jpg) is converted into
 * the announced one; a JPEG loses its transparency against white.
 *
 * Throws ImageError(`not_an_image`) for anything that cannot be decoded or rewritten (and for a
 * multi-page TIFF that also carries an orientation tag, which cannot be turned page by page here),
 * ImageError(`too_large`) past MAX_INPUT_PIXELS.
 */
export async function stripMetadata(input: Uint8Array, contentType: string): Promise<Stripped> {
  const format = STRIP_FORMATS[contentType];
  if (!format) throw new ImageError('not_an_image');
  try {
    const opts = { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS } as const;
    const meta = await sharp(input, opts).metadata();
    if (!meta.format || !DECODABLE.has(meta.format) || !meta.width || !meta.height) throw new ImageError('not_an_image');
    const pages = meta.pages && meta.pages > 1 ? meta.pages : 1;
    if (pages > 1 && (format !== 'tiff' || meta.format !== 'tiff' || (meta.orientation ?? 1) !== 1)) throw new ImageError('not_an_image');
    // no `withMetadata`/`keepExif`/`keepIccProfile`: sharp writes none of it. `rotate()` with no angle
    // applies the orientation tag (and drops it).
    let img = pages > 1 ? sharp(input, { ...opts, pages: -1 }) : sharp(input, opts).rotate();
    if (format === 'jpeg') img = img.flatten({ background: '#ffffff' }).jpeg({ quality: 95, chromaSubsampling: '4:4:4' });
    else if (format === 'png') img = img.png();
    else img = img.tiff({ compression: 'lzw' });
    const { data, info } = await img.toBuffer({ resolveWithObject: true });
    const height = pages > 1 ? Math.round(info.height / pages) : info.height;
    return { data, width: info.width, height, pages };
  } catch (e) {
    if (e instanceof ImageError) throw e;
    throw new ImageError(/pixel limit/i.test(e instanceof Error ? e.message : '') ? 'too_large' : 'not_an_image');
  }
}

/**
 * What of the metadata `stripMetadata` removes a stored picture still carries (empty: nothing):
 * scripts/strip-attachment-metadata.ts rewrites a stored attachment only when this is not empty,
 * so running it twice changes nothing the second time.
 */
export function metadataFound(meta: Metadata): string[] {
  const found: string[] = [];
  if (meta.exif?.length) found.push('EXIF');
  if (meta.xmp?.length) found.push('XMP');
  if (meta.iptc?.length) found.push('IPTC');
  if (meta.icc?.length) found.push('colour profile');
  if (meta.comments?.length) found.push('text');
  if (meta.orientation !== undefined && meta.orientation !== 1) found.push('orientation');
  return found;
}

/** TIFF tags that are metadata, not picture: camera, software, times, people, text, EXIF/GPS/XMP/IPTC/ICC blocks. */
const TIFF_METADATA_TAGS: Readonly<Record<number, string>> = {
  0x010d: 'DocumentName', 0x010e: 'ImageDescription', 0x010f: 'Make', 0x0110: 'Model', 0x011d: 'PageName', 0x0131: 'Software',
  0x0132: 'DateTime', 0x013b: 'Artist', 0x013c: 'HostComputer', 0x02bc: 'XMP', 0x8298: 'Copyright', 0x83bb: 'IPTC',
  0x8649: 'Photoshop', 0x8769: 'EXIF', 0x8773: 'colour profile', 0x8825: 'GPS', 0x9c9b: 'XPTitle', 0x9c9c: 'XPComment',
  0x9c9d: 'XPAuthor', 0x9c9e: 'XPKeywords', 0x9c9f: 'XPSubject', 0xc4a5: 'PrintIM',
};

/**
 * The metadata tags in a TIFF file, read from its directories (libvips does not report a TIFF's EXIF
 * or GPS directory, so `metadata()` alone would miss them). Empty for a file that is not a TIFF.
 */
export function tiffMetadataTags(bytes: Uint8Array): string[] {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length < 8) return [];
  const order = b.toString('latin1', 0, 2);
  if (order !== 'II' && order !== 'MM') return [];
  const le = order === 'II';
  const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  if (u16(2) !== 42) return u16(2) === 43 ? ['BigTIFF'] : [];
  const found = new Set<string>();
  try {
    const seen = new Set<number>();
    for (let ifd = u32(4); ifd && !seen.has(ifd) && seen.size < 10_000; ) {
      seen.add(ifd);
      const n = u16(ifd);
      for (let i = 0; i < n; i++) {
        const entry = ifd + 2 + i * 12;
        const tag = u16(entry);
        if (TIFF_METADATA_TAGS[tag]) found.add(TIFF_METADATA_TAGS[tag]);
        // orientation (SHORT, inline): anything but "upright as stored"
        if (tag === 0x0112 && u16(entry + 8) !== 1) found.add('orientation');
      }
      ifd = u32(ifd + 2 + n * 12);
    }
  } catch {
    found.add('unreadable');
  }
  return [...found];
}

/** What of the metadata `stripMetadata` removes a stored file carries: `metadataFound`, plus a TIFF's own tags. */
export async function storedMetadata(bytes: Uint8Array): Promise<string[]> {
  let found: string[];
  try {
    found = metadataFound(await sharp(bytes).metadata());
  } catch {
    return ['unreadable'];
  }
  return [...new Set([...found, ...tiffMetadataTags(bytes)])];
}

const STRIP_SOURCE_RE = /^uploads\/quarantine\/([A-Za-z0-9_-]{1,80})\.(jpg|png|tif)$/;

/**
 * One attachment: read the original from quarantine, write the clean copy to `uploads/attached/`
 * under the same id and extension, delete the original (every stored version). When the picture
 * cannot be rewritten the original is deleted all the same and ImageError is thrown: nothing of it
 * is kept anywhere another member could reach. The keys are checked here as well, so the image
 * function cannot be pointed at anything else.
 */
export async function runStripJob(store: BlobStore, job: StripJob): Promise<StripResult> {
  const m = STRIP_SOURCE_RE.exec(String(job?.sourceKey));
  const ext = STRIP_EXT[job?.contentType];
  if (!m || !ext || m[2] !== ext || job.targetKey !== `uploads/attached/${m[1]}.${ext}`) throw new Error('BadImageJob');
  const original = await store.getBytes(job.sourceKey);
  let done: Stripped;
  try {
    done = await stripMetadata(original, job.contentType);
  } catch (e) {
    await store.remove(job.sourceKey);
    throw e;
  }
  await store.putBytes(job.targetKey, done.data, job.contentType);
  await store.remove(job.sourceKey);
  return { width: done.width, height: done.height, bytes: done.data.length };
}

/** The processor run in this process (tests, the local dev server, and inside the image function itself). */
export function localImageProcessor(store: BlobStore): ImageProcessor {
  return { process: (job) => runImageJob(store, job), strip: (job) => runStripJob(store, job), preview: async (job) => Buffer.from((await runPreviewJob(store, job)).data, 'base64') };
}
