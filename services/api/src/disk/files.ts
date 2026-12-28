/**
 * The BlobStore port in a folder: a key is the path of a file in it (`media/ab12.jpg`), the same keys as in the buckets, so
 * that a site can move from one to the other by copying files.
 *
 * What the buckets' versions are for is kept: a file that is written over is not gone, the one before stays beside it (in
 * `.versions/`, by its key) for as long as S3 keeps it, and `remove` takes the file and every version. A file appears
 * whole or not at all: it is written beside its place, flushed, and then given its name.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { copyFile, link, mkdir, open, readFile, readdir, rename, rm, stat, statfs, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { OLD_VERSION_DAYS, UPLOAD_ATTACHED_DAYS, UPLOAD_QUARANTINE_DAYS } from '../core/limits';
import { HttpError } from '../http';
import type { BlobJson, BlobStore, PresignOptions, UploadOptions } from '../ports';
import type { FileLinks, StoreName } from './links';
import { FILE_KEY_RE } from './links';

const VERSIONS = '.versions';
const PARTS = '.parts';
const DAY = 86400_000;

/** Flushes a folder's list of names, where the system lets one (Windows does not). */
async function flushFolder(path: string): Promise<void> {
  let h: FileHandle | undefined;
  try {
    h = await open(path, 'r');
    await h.sync();
  } catch {
    // the file itself is flushed; at worst its name is written a moment later
  } finally {
    await h?.close();
  }
}

/** Too little of the disk is left for files. What is left is for the record, sign-ins and the machine. */
export class NoRoomError extends HttpError {
  constructor() {
    super(507, 'no_room', 'The site has no room for more files at the moment. Tell whoever looks after it; everything else goes on.');
    this.name = 'NoRoom';
  }
}

/** Bytes of the disk under a folder that a program without special rights may still have. */
export async function freeBytes(folder: string): Promise<number> {
  const s = await statfs(folder);
  return s.bavail * s.bsize;
}

export class FolderBlobStore implements BlobStore {
  /** `keepFree`: bytes of the disk that no file is written into. */
  constructor(readonly root: string, private readonly name: StoreName, private readonly links: FileLinks, private readonly keepFree = 0) {}

  /** Throws when this many bytes more would leave less free than is to be kept. */
  private async room(bytes = 0): Promise<void> {
    if (this.keepFree && (await freeBytes(this.root)) - bytes < this.keepFree) throw new NoRoomError();
  }

  /** The file of a key. Throws for anything that is not one. */
  path(key: string): string {
    if (!FILE_KEY_RE.test(key)) throw new Error('NoSuchKey');
    return join(this.root, key);
  }

  /** Where the versions of one key are: a folder of its own. */
  protected versionsOf(key: string): string {
    return join(this.root, VERSIONS, key);
  }

  async getBytes(key: string): Promise<Uint8Array> {
    return readFile(this.path(key));
  }

  async getJson<T>(key: string, ifNoneMatch?: string): Promise<BlobJson<T>> {
    const bytes = await readFile(this.path(key));
    const etag = `"${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}"`;
    return ifNoneMatch === etag ? { notModified: true, etag } : { notModified: false, etag, data: JSON.parse(bytes.toString('utf8')) as T };
  }

  async presign(key: string, opts: PresignOptions): Promise<string> {
    return this.links.download(this.name, key, opts);
  }

  async presignUpload(key: string, opts: UploadOptions): Promise<string> {
    await this.room(opts.contentLength);
    return this.links.upload(key, opts);
  }

  async head(key: string): Promise<{ size: number } | null> {
    try {
      const s = await stat(this.path(key));
      return s.isFile() ? { size: s.size } : null;
    } catch {
      return null;
    }
  }

  /** Writes a file from pieces, whole or not at all. More than `max` bytes: nothing is kept, and it throws. */
  async write(key: string, pieces: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, max = Infinity): Promise<number> {
    const target = this.path(key);
    await this.room(Number.isFinite(max) ? max : 0);
    await mkdir(join(this.root, PARTS), { recursive: true });
    const part = join(this.root, PARTS, randomBytes(12).toString('hex'));
    let size = 0;
    try {
      const h = await open(part, 'wx', 0o600);
      try {
        for await (const piece of pieces) {
          size += piece.length;
          if (size > max) throw new Error('TooLong');
          await h.writeFile(piece);
        }
        await h.sync();
      } finally {
        await h.close();
      }
      await this.place(part, key, target);
    } catch (e) {
      await rm(part, { force: true });
      throw e;
    }
    return size;
  }

  /** Gives a finished file its name. What had it before becomes a version first. */
  private async place(part: string, key: string, target: string): Promise<void> {
    await mkdir(dirname(target), { recursive: true });
    // (what somebody has just sent has no version before it, and is never written over: server.ts)
    if (!key.startsWith('uploads/quarantine/') && (await this.head(key))) {
      const old = this.versionsOf(key);
      await mkdir(old, { recursive: true });
      const to = join(old, `${Date.now()}-${randomBytes(4).toString('hex')}`);
      // (a second name for the same bytes, so that the key has a file at every moment; a disk without such names gets a copy)
      await link(target, to).catch(() => copyFile(target, to));
    }
    await rename(part, target);
    await flushFolder(dirname(target));
  }

  async putBytes(key: string, bytes: Uint8Array, _contentType?: string): Promise<void> {
    await this.write(key, [bytes]);
  }

  async copy(from: string, to: string): Promise<void> {
    await this.write(to, [await this.getBytes(from)]);
  }

  async importFrom(source: BlobStore, fromKey: string, toKey: string): Promise<void> {
    await this.write(toKey, [await source.getBytes(fromKey)]);
  }

  async remove(key: string): Promise<number> {
    const target = this.path(key), old = this.versionsOf(key);
    let gone = 0;
    for (const f of await readdir(old).catch(() => [] as string[])) {
      await unlink(join(old, f));
      gone++;
    }
    await rm(old, { recursive: true, force: true });
    try {
      await unlink(target);
      gone++;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    if (gone) await flushFolder(dirname(target));
    return gone;
  }

  /** Every file of the store by its key, without versions and half-written ones. */
  async *keys(under = ''): AsyncGenerator<string> {
    const list = await readdir(join(this.root, under), { withFileTypes: true }).catch(() => []);
    for (const e of list) {
      if (e.name.startsWith('.')) continue;
      const key = under ? `${under}/${e.name}` : e.name;
      if (e.isDirectory()) yield* this.keys(key);
      else if (e.isFile()) yield key;
    }
  }

  /**
   * What the buckets' lifecycle rules do (infra/lib/storage.ts): uploads nobody used go after three days, files of suggestions
   * that were never approved after half a year, old versions when their time is over. Returns how many files went.
   */
  async sweep(now: number): Promise<number> {
    let gone = 0;
    const older = async (path: string, days: number): Promise<boolean> => {
      const s = await stat(path).catch(() => null);
      return s !== null && now - s.mtimeMs > days * DAY;
    };
    for (const [folder, days] of [['uploads/quarantine', UPLOAD_QUARANTINE_DAYS], ['uploads/attached', UPLOAD_ATTACHED_DAYS]] as const) {
      if (this.name !== 'data') break;
      for await (const key of this.keys(folder)) if (await older(join(this.root, key), days)) gone += await this.remove(key);
    }
    for (const f of await readdir(join(this.root, PARTS)).catch(() => [] as string[])) {
      if (!(await older(join(this.root, PARTS, f), 1))) continue;
      await rm(join(this.root, PARTS, f), { force: true });
      gone++;
    }
    const versions = await readdir(join(this.root, VERSIONS), { recursive: true, withFileTypes: true }).catch(() => []);
    for (const v of versions) {
      if (!v.isFile()) continue;
      // (a version is as old as its name says: its file's own time is that of the bytes)
      const days = join(v.parentPath, v.name).startsWith(join(this.root, VERSIONS, 'uploads')) ? 1 : OLD_VERSION_DAYS[this.name];
      if (now - Number(v.name.split('-')[0]) <= days * DAY) continue;
      await rm(join(v.parentPath, v.name), { force: true });
      gone++;
    }
    return gone;
  }
}
