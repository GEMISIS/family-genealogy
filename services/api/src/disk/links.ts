/**
 * The links to files of a self-hosted site: what a presigned S3 address is on AWS. One link opens one file, in one way
 * (GET, or the PUT of one upload), until a moment, and says itself how the file is to be delivered or what may be sent. All of
 * that is in its signature, an HMAC with a key that is nowhere but in the data folder: change a letter and the link is dead.
 *
 * As on AWS the link is the permission: whoever is given it can use it while it lasts, signed in or not. The API hands
 * them out after its own checks, for minutes (pictures: two hours).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PresignOptions, UploadOptions } from '../ports';

/** Which of the two folders: the data (pictures, uploads) or the archive of saved copies. */
export type StoreName = 'data' | 'archive';

/** Paths the web app leaves alone (web/src/nav-core.ts RESERVED_PREFIXES). */
const DOWNLOAD: Record<StoreName, string> = { data: '/local-media/', archive: '/local-archive/' };
const UPLOAD = '/local-upload/';

export const isFilePath = (path: string): boolean => [DOWNLOAD.data, DOWNLOAD.archive, UPLOAD].some((p) => path.startsWith(p));

export type FileLink =
  | { what: 'download'; store: StoreName; key: string; contentType: string; disposition: string | null; cacheControl: string }
  | { what: 'upload'; store: 'data'; key: string; contentType: string; contentLength: number };

/**
 * One file of a store: words of letters, digits, `.`, `_` and `-` between slashes, none beginning with a dot. So nothing
 * climbs out of the folder, names a hidden file or needs escaping in an address.
 */
export const FILE_KEY_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,200}(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,200}){1,4}$/;

export class FileLinks {
  private readonly key: Buffer;

  constructor(private readonly origin: string, key: string, private readonly now: () => number = Date.now) {
    this.key = Buffer.from(key, 'base64url');
  }

  private sign(parts: readonly string[]): string {
    return createHmac('sha256', this.key).update(JSON.stringify(parts), 'utf8').digest('base64url');
  }

  download(store: StoreName, key: string, opts: PresignOptions): string {
    if (!FILE_KEY_RE.test(key)) throw new Error('NoSuchKey');
    // (as aws/s3.ts: a picture unless something else is said, and the browser may keep it for as long as the link lasts)
    const until = String(Math.floor(opts.signingDate.getTime() / 1000) + opts.expiresIn);
    const said = [until, opts.contentType ?? 'image/jpeg', opts.contentDisposition ?? '', opts.cacheControl ?? 'private, max-age=7200'];
    const q = new URLSearchParams({ until: said[0], type: said[1], ...(said[2] ? { name: said[2] } : {}), cache: said[3], sig: this.sign(['GET', store, key, ...said]) });
    return `${this.origin}${DOWNLOAD[store]}${key}?${q.toString()}`;
  }

  upload(key: string, opts: UploadOptions): string {
    if (!FILE_KEY_RE.test(key)) throw new Error('NoSuchKey');
    const said = [String(Math.floor(this.now() / 1000) + opts.expiresIn), opts.contentType, String(opts.contentLength)];
    const q = new URLSearchParams({ until: said[0], type: said[1], size: said[2], sig: this.sign(['PUT', 'data', key, ...said]) });
    return `${this.origin}${UPLOAD}${key}?${q.toString()}`;
  }

  /** What a request may have, or null: another method, a link that was changed, or one that has run out. HEAD is asked with a GET's link. */
  read(method: string, path: string, query: Record<string, string>): FileLink | null {
    const good = (parts: string[]): boolean => {
      const a = Buffer.from(this.sign(parts), 'utf8'), b = Buffer.from(query.sig ?? '', 'utf8');
      return a.length === b.length && timingSafeEqual(a, b) && Number(query.until) > this.now() / 1000;
    };
    const { until = '', type = '', name = '', cache = '', size = '' } = query;
    if (method === 'PUT' && path.startsWith(UPLOAD)) {
      const key = path.slice(UPLOAD.length);
      return FILE_KEY_RE.test(key) && good(['PUT', 'data', key, until, type, size]) ? { what: 'upload', store: 'data', key, contentType: type, contentLength: Number(size) } : null;
    }
    if (method !== 'GET' && method !== 'HEAD') return null;
    const store = (['data', 'archive'] as const).find((s) => path.startsWith(DOWNLOAD[s]));
    if (!store) return null;
    const key = path.slice(DOWNLOAD[store].length);
    return FILE_KEY_RE.test(key) && good(['GET', store, key, until, type, name, cache]) ? { what: 'download', store, key, contentType: type, disposition: name || null, cacheControl: cache } : null;
  }
}
