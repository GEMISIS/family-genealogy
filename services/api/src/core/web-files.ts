/**
 * Pictures and scans an assistant names by their web address (ports.ts `WebFetcher`), up to the point where
 * they are uploads like any other (core/uploads.ts `fetch`): what a file is, by its first bytes, why an address
 * gave nothing, in words that say how to put it right, and how long all of it may take.
 */
import type { ImageProcessor, WebFetchError } from '../ports';
import { ImageError } from '../ports';
import { asHttpUrl } from './validate';

/** Files one call may name, pictures and scans together. */
export const MAX_WEB_FILES = 4;
/**
 * The longest address a file may be named by. An address says something to whoever runs the site it names, so it is
 * not a place for words: this has room for the original of a picture at any archive or library (a long file name in
 * another script, every letter written as six characters, comes to about 450). What is longer is nearly always signed
 * for one visitor and an hour.
 */
export const MAX_ADDRESS = 500;
/** For one file, its redirects included. They are fetched at the same time. */
export const FETCH_MS = 8000;
/**
 * From the first fetch until the last picture has been through the image function. The API function is
 * stopped after 29 seconds and the gateway before it gives up at 30: what is left is for a cold start and
 * for writing the set.
 */
export const FILES_MS = 20_000;

/**
 * What a file is, by how it begins: one of the types an upload may have (core/uploads.ts UPLOAD_TYPES), or
 * null. Neither the address nor what the server called it is asked.
 */
export function fileTypeOf(bytes: Uint8Array): string | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 16));
  const begins = (hex: string): boolean => b.subarray(0, hex.length / 2).toString('hex') === hex;
  if (begins('ffd8ff')) return 'image/jpeg';
  if (begins('89504e470d0a1a0a')) return 'image/png';
  if (begins('49492a00') || begins('4d4d002a')) return 'image/tiff';
  if (begins('255044462d')) return 'application/pdf';
  return null;
}

/** What to say of a file that is none of those. */
export function notAFile(bytes: Uint8Array, scan: boolean): string {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 1024));
  const text = b.toString('latin1').replace(/^\u00ef\u00bb\u00bf/, '').trimStart().toLowerCase();
  const takes = scan ? 'a JPEG, PNG, TIFF or PDF file' : 'a JPEG, PNG or TIFF file';
  if (/<svg[\s>]/.test(text)) return `the address answered with an SVG drawing, which is not taken: give the address of ${takes}.`;
  if (/^(<!doctype html|<html|<head|<body|<!--)/.test(text) || text.includes('<html')) return `the address answered with a web page, not ${scan ? 'a scan' : 'a picture'}: give the address of the ${scan ? '' : 'image '}file itself.`;
  if (/^(gif8|riff....webp)/s.test(text) || /^....ftyp/s.test(text)) return `the address answered with a GIF, WebP, HEIC or AVIF file (or a film), which is not taken: give the address of ${takes}. Many sites offer the same picture as a JPEG.`;
  return `what the address answered with is not ${takes}: give the address of the file itself.`;
}

/** Why an address gave nothing. */
export function fetchRefusal(e: WebFetchError, maxBytes: number): string {
  switch (e.code) {
    case 'bad_url':
      return BAD_ADDRESS;
    case 'not_public':
      return 'the address (or one it redirects to) is not on the public internet: give one anybody could open.';
    case 'timeout':
      return `the address did not send the whole file within ${FETCH_MS / 1000} seconds: try again, or give the address of a smaller copy.`;
    case 'too_large':
      return `the file is larger than ${maxBytes / 1024 / 1024} MB: give the address of a smaller copy.`;
    case 'status':
      return e.status === 401 || e.status === 403 ? `the site refuses to give the file to anybody but its own visitors (HTTP ${e.status}): find another copy, or ask the family member to save it and add it on the site.` : `the address answered with HTTP ${e.status ?? 'an error'}, not with a file: check it, and give the address of the file itself.`;
    case 'redirects':
      return 'the address redirects too many times: give the address of the file itself.';
    default:
      return 'the address could not be reached: check it, or try again later.';
  }
}

export const LONG_ADDRESS = `the address is longer than ${MAX_ADDRESS} characters: give a shorter one of the same file (without what a search or a visit added to it), or ask the family member to save the file and add it on the site.`;
/**
 * The site fetches a copy of every page that is cited (core/web-copies.ts), so the address of a source is held to the
 * same length wherever a member or an assistant gives one. (The research's own come in through the import, and an
 * administrator's through their editor of sources.)
 */
export const longSource = (v: unknown): boolean => typeof v === 'string' && Math.max(v.trim().length, asHttpUrl(v)?.length ?? 0) > MAX_ADDRESS;
export const LONG_SOURCE = `The address of a source can have at most ${MAX_ADDRESS} characters. Leave out what a search or a visit added to it, or say where the source can be found instead.`;
export const BAD_ADDRESS = 'the address has to be a whole https address of the file itself, on the usual port and without a user name or password in it ("https://files.example.org/portrait.jpg").';

/** The image function, waited for until `until` (`Date.now`) at the longest: a picture that takes longer is one too large to read. */
export function inTime(images: ImageProcessor, until: number): ImageProcessor {
  const limited = <T>(work: Promise<T>): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new ImageError('too_large')), Math.max(0, until - Date.now()));
    });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  };
  return { process: (job) => limited(images.process(job)), strip: (job) => limited(images.strip(job)), preview: (job) => images.preview(job) };
}
