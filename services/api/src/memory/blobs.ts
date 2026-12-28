/** Blob stores for tests (objects in memory) and for the local dev server (files on disk). */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { COPY_PATH_RE } from '../core/copies';
import { MEDIA_KEY_RE } from '../core/media-name';
import type { BlobJson, BlobStore, PresignOptions, UploadOptions } from '../ports';

/** An upload key as the local stores accept it: one file under the quarantine, attached or approved prefix. */
export const UPLOAD_KEY_RE = /^uploads\/(?:quarantine|attached|approved\/[A-Za-z0-9_-]{1,80})\/[A-Za-z0-9_-]{1,80}\.(?:jpg|png|pdf|tif)$/;

/** Objects held in memory. `presign` returns a recognisable fake URL that encodes its inputs. */
export class MemoryBlobStore implements BlobStore {
  private readonly objects = new Map<string, { etag: string; text: string }>();
  /** Host of the fake presigned URLs, so tests can tell the data bucket from the archive bucket. */
  host = 'blobs.invalid';

  constructor(initial?: Record<string, unknown>) {
    for (const [k, v] of Object.entries(initial ?? {})) this.set(k, v);
  }

  set(key: string, value: unknown): void {
    const text = JSON.stringify(value);
    this.objects.set(key, { etag: '"' + createHash('sha256').update(text).digest('hex').slice(0, 32) + '"', text });
  }

  async getJson<T>(key: string, ifNoneMatch?: string): Promise<BlobJson<T>> {
    const o = this.objects.get(key);
    if (!o) throw new Error('NoSuchKey');
    if (ifNoneMatch && ifNoneMatch === o.etag) return { notModified: true, etag: o.etag };
    return { notModified: false, etag: o.etag, data: JSON.parse(o.text) as T };
  }

  async presign(key: string, opts: PresignOptions): Promise<string> {
    const stamp = Math.floor(opts.signingDate.getTime() / 1000);
    const extra = [
      opts.contentType ? `&response-content-type=${encodeURIComponent(opts.contentType)}` : '',
      opts.contentDisposition ? `&response-content-disposition=${encodeURIComponent(opts.contentDisposition)}` : '',
    ].join('');
    return `https://${this.host}/${key}?X-Date=${stamp}&X-Expires=${opts.expiresIn}${extra}`;
  }

  /** Binary objects (attachments, pictures, scans): only their size is kept. Tests "upload" with `putObject`. */
  readonly files = new Map<string, { size: number; contentType: string }>();
  /**
   * How many versions of each key the store holds, as a versioned bucket would: every write adds
   * one, and so does a plain (non-versioned) delete, which only leaves a marker.
   */
  readonly versions = new Map<string, number>();
  /** Every `remove` that was asked for, in order: the key and how many versions went. */
  readonly removals: { key: string; versions: number }[] = [];

  putObject(key: string, size: number, contentType = 'application/octet-stream'): void {
    this.files.set(key, { size, contentType });
    this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
  }

  /** The bytes of objects stored with `putBytes` (pictures: the image function really decodes them). */
  readonly bytes = new Map<string, Uint8Array>();

  async getBytes(key: string): Promise<Uint8Array> {
    const b = this.bytes.get(key);
    if (!b) throw new Error('NoSuchKey');
    return b;
  }

  async putBytes(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    this.bytes.set(key, bytes);
    this.putObject(key, bytes.length, contentType);
  }

  /** A plain delete in a versioned bucket: the object stops being served, its versions stay, a marker is added. */
  softDelete(key: string): void {
    if (this.files.delete(key)) this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
  }

  async presignUpload(key: string, opts: UploadOptions): Promise<string> {
    return `https://${this.host}/${key}?X-Upload=1&X-Expires=${opts.expiresIn}&content-type=${encodeURIComponent(opts.contentType)}&content-length=${opts.contentLength}`;
  }

  async head(key: string): Promise<{ size: number } | null> {
    const f = this.files.get(key);
    return f ? { size: f.size } : null;
  }

  async copy(from: string, to: string): Promise<void> {
    const f = this.files.get(from);
    if (!f) throw new Error('NoSuchKey');
    this.putObject(to, f.size, f.contentType);
    const b = this.bytes.get(from);
    if (b) this.bytes.set(to, b);
    else this.bytes.delete(to);
  }

  async importFrom(source: BlobStore, fromKey: string, toKey: string): Promise<void> {
    const f = source instanceof MemoryBlobStore ? source.files.get(fromKey) : undefined;
    if (!f) throw new Error('NoSuchKey');
    this.putObject(toKey, f.size, f.contentType);
  }

  /** Every version and delete marker of the key goes; the answer is how many there were. */
  async remove(key: string): Promise<number> {
    const n = this.versions.get(key) ?? 0;
    this.files.delete(key);
    this.bytes.delete(key);
    this.versions.delete(key);
    this.removals.push({ key, versions: n });
    return n;
  }
}

/**
 * Reads the snapshot straight from `<workspace>/site/data` (key `data/x.json` → `<dataDir>/x.json`).
 * `extra` names snapshot files that live elsewhere (`data/copies.json` is built outside `site/`).
 * "Presigning" `media/<name>` gives a path the local server serves from `<workspace>/site/p`.
 */
export class FileBlobStore implements BlobStore {
  constructor(
    private readonly dataDir: string,
    private readonly mediaPath = '/local-media/',
    private readonly extra: Record<string, string> = {},
    /** Where uploaded attachments are kept (key `uploads/…` → `<uploadDir>/…`), and the path they are served under. */
    private readonly uploadDir = '',
    private readonly uploadPath = '/local-upload/',
  ) {}

  /** The file behind an upload key, or null when the key is not one. */
  uploadFile(key: string): string | null {
    return this.uploadDir && UPLOAD_KEY_RE.test(key) && !key.includes('..') ? join(this.uploadDir, key.slice('uploads/'.length)) : null;
  }

  private file(key: string): string {
    if (this.extra[key]) return this.extra[key];
    const m = /^data\/([a-z0-9-]+\.json)$/.exec(key);
    if (!m) throw new Error('NoSuchKey');
    return join(this.dataDir, m[1]);
  }

  async getJson<T>(key: string, ifNoneMatch?: string): Promise<BlobJson<T>> {
    const path = this.file(key);
    const info = await stat(path);
    const etag = `"${Math.floor(info.mtimeMs).toString(36)}-${info.size.toString(36)}"`;
    if (ifNoneMatch && ifNoneMatch === etag) return { notModified: true, etag };
    return { notModified: false, etag, data: JSON.parse(await readFile(path, 'utf8')) as T };
  }

  async presign(key: string, _opts: PresignOptions): Promise<string> {
    if (this.uploadFile(key)) return this.uploadPath + key;
    const m = MEDIA_KEY_RE.exec(key);
    if (!m) throw new Error('NoSuchKey');
    return this.mediaPath + m[1];
  }

  async presignUpload(key: string, opts: UploadOptions): Promise<string> {
    if (!this.uploadFile(key)) throw new Error('NoSuchKey');
    return `${this.uploadPath}${key}?content-type=${encodeURIComponent(opts.contentType)}&content-length=${opts.contentLength}`;
  }

  async head(key: string): Promise<{ size: number } | null> {
    const file = this.uploadFile(key);
    if (!file) return null;
    try {
      return { size: (await stat(file)).size };
    } catch {
      return null;
    }
  }

  async copy(from: string, to: string): Promise<void> {
    const a = this.uploadFile(from);
    const b = this.uploadFile(to);
    if (!a || !b) throw new Error('NoSuchKey');
    await mkdir(dirname(b), { recursive: true });
    await copyFile(a, b);
  }

  async remove(key: string): Promise<number> {
    const f = this.uploadFile(key) ?? this.localMedia(key);
    if (!f || !existsSync(f)) return 0;
    await rm(f, { force: true });
    return 1;
  }

  // the local server keeps scans where they were uploaded
  async importFrom(): Promise<void> {
    throw new Error('AccessDenied');
  }

  /** Pictures the local server processed live beside the uploads (`media/<name>.jpg` → `<uploadDir>/media/<name>.jpg`). */
  localMedia(key: string): string | null {
    const m = MEDIA_KEY_RE.exec(key);
    return this.uploadDir && m ? join(this.uploadDir, 'media', m[1]) : null;
  }

  async getBytes(key: string): Promise<Uint8Array> {
    const file = this.uploadFile(key) ?? this.localMedia(key);
    if (!file) throw new Error('NoSuchKey');
    // a picture nobody added here is one of the research's, built beside the data (site/p)
    return readFile(key.startsWith('media/') && !existsSync(file) ? join(this.dataDir, '..', 'p', key.slice('media/'.length)) : file);
  }

  async putBytes(key: string, bytes: Uint8Array): Promise<void> {
    const file = this.localMedia(key) ?? this.uploadFile(key);
    if (!file) throw new Error('AccessDenied');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
}

/**
 * The archive of saved source copies for the local dev server: "presigning" `sources/<file>` gives a
 * path the local server serves from `<workspace>/archive/sources` (with the delivery headers of
 * core/copies.ts). Nothing is read through this store; what the site fetches itself (`web/<file>`) is written beside the scans.
 */
export class FileArchiveStore implements BlobStore {
  constructor(
    private readonly archivePath = '/local-archive/',
    /**
     * Where scans attached to a source through the site are kept (key `sources/scan-…` → `<scanDir>/sources/scan-…`).
     * A folder of the local server's own: the workspace's archive is only ever read.
     */
    private readonly scanDir = '',
  ) {}

  /** The file behind the key of a scan or of a page the site fetched, or null when the key is not one (or no folder was given). */
  scanFile(key: string): string | null {
    return this.scanDir && (/^sources\/scan-[A-Za-z0-9._-]{1,170}$/.test(key) || (key.startsWith('web/') && COPY_PATH_RE.test(key))) && !key.includes('..') ? join(this.scanDir, key) : null;
  }

  async getJson<T>(_key: string): Promise<BlobJson<T>> {
    throw new Error('NoSuchKey');
  }

  async presign(key: string, _opts: PresignOptions): Promise<string> {
    if (!COPY_PATH_RE.test(key) || key.includes('..')) throw new Error('NoSuchKey');
    return this.archivePath + key;
  }

  // the archive is read-only to the site: nothing is uploaded to it or copied within it
  async presignUpload(): Promise<string> {
    throw new Error('AccessDenied');
  }

  async head(key = ''): Promise<{ size: number } | null> {
    const file = this.scanFile(key);
    try {
      return file ? { size: (await stat(file)).size } : null;
    } catch {
      return null;
    }
  }

  async copy(): Promise<void> {
    throw new Error('AccessDenied');
  }

  /** Only a scan the site attached can go; the workspace's archive is never changed. */
  async remove(key = ''): Promise<number> {
    const file = this.scanFile(key);
    if (!file) throw new Error('AccessDenied');
    if (!existsSync(file)) return 0;
    await rm(file, { force: true });
    return 1;
  }

  /** An approved upload becomes a scan of a source: copied from the uploads folder into the scans folder. */
  async importFrom(source: BlobStore, fromKey: string, toKey: string): Promise<void> {
    const from = source instanceof FileBlobStore ? source.uploadFile(fromKey) : null;
    const to = this.scanFile(toKey);
    if (!from || !to) throw new Error('AccessDenied');
    if (!existsSync(from)) throw new Error('NoSuchKey');
    await mkdir(dirname(to), { recursive: true });
    await copyFile(from, to);
  }

  async getBytes(): Promise<Uint8Array> {
    throw new Error('AccessDenied');
  }

  /** Only a page the site fetched itself is written here. */
  async putBytes(key: string, bytes: Uint8Array): Promise<void> {
    const file = key.startsWith('web/') ? this.scanFile(key) : null;
    if (!file) throw new Error('AccessDenied');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
}
