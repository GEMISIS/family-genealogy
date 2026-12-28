/**
 * What the API is stood up on in the tests: everything in memory, or, with FH_TEST_STORES=disk (`npm run test:disk`), what a
 * self-hosted site runs on: accounts and short-lived records in SQLite, files in a folder. Every test runs on both, so
 * that the two cannot come to behave differently.
 */
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { SqliteAuthStore } from '../src/disk/auth-store';
import { FolderBlobStore } from '../src/disk/files';
import { SqliteKV } from '../src/disk/kv';
import type { StoreName } from '../src/disk/links';
import { FileLinks } from '../src/disk/links';
import { State } from '../src/disk/state';
import { Hider, newKeys } from '../src/identity/keys';
import type { AuthStore } from '../src/identity/store';
import { MemoryAuthStore } from '../src/memory/auth-store';
import { MemoryBlobStore } from '../src/memory/blobs';
import { MemoryKV } from '../src/memory/kv';
import type { BlobStore, KV, PresignOptions, UploadOptions } from '../src/ports';

export const ON_DISK = process.env.FH_TEST_STORES === 'disk';

/** A store as the tests look into it: which files are there, what was removed, and the addresses it hands out by its (fake) host. */
export type TestBlobs = BlobStore & Pick<MemoryBlobStore, 'host' | 'putObject' | 'softDelete' | 'removals'> & {
  files: { has(key: string): boolean; get(key: string): { size: number; contentType: string } | undefined; keys(): Iterable<string>; size: number };
  versions: { has(key: string): boolean };
};

const TYPES: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', tif: 'image/tiff', pdf: 'application/pdf' };

/** The folder store, with the same windows into it. Its links are its own (made, so that a key it would refuse is refused); the test sees them under a fake host, as with the one in memory. */
class LookedInto extends FolderBlobStore {
  host = 'blobs.invalid';
  readonly removals: { key: string; versions: number }[] = [];
  private readonly fake = new MemoryBlobStore();

  constructor(root: string, name: StoreName) {
    super(root, name, new FileLinks('https://family.test', Buffer.alloc(32, 7).toString('base64url')));
    mkdirSync(root, { recursive: true });
  }
  private all(under = ''): string[] {
    return readdirSync(join(this.root, under), { withFileTypes: true }).filter((e) => !e.name.startsWith('.')).flatMap((e) => (e.isDirectory() ? this.all(join(under, e.name)) : [join(under, e.name)]));
  }
  readonly files = ((store: LookedInto) => ({
    has: (key: string) => store.all().includes(key),
    get: (key: string) => (store.all().includes(key) ? { size: statSync(store.path(key)).size, contentType: TYPES[key.slice(key.lastIndexOf('.') + 1)] ?? 'application/octet-stream' } : undefined),
    keys: () => store.all(),
    get size() { return store.all().length; },
  }))(this);
  readonly versions = { has: (key: string) => this.files.has(key) || readdirSync(this.root).includes('.versions') && this.old(key).length > 0 };
  private old(key: string): string[] {
    try { return readdirSync(this.versionsOf(key)); } catch { return []; }
  }
  private keep(key: string): void {
    if (!this.files.has(key)) return;
    mkdirSync(this.versionsOf(key), { recursive: true });
    renameSync(this.path(key), join(this.versionsOf(key), `${Date.now()}-${this.old(key).length}`));
  }
  putObject(key: string, size: number): void {
    this.keep(key);
    mkdirSync(dirname(this.path(key)), { recursive: true });
    writeFileSync(this.path(key), '');
    truncateSync(this.path(key), size);
  }
  /** A bucket's plain delete: the file stops being served, its versions stay, and a marker is one more. */
  softDelete(key: string): void {
    this.keep(key);
    writeFileSync(join(this.versionsOf(key), `${Date.now()}-marker`), '');
  }
  override async remove(key: string): Promise<number> {
    const versions = await super.remove(key);
    this.removals.push({ key, versions });
    return versions;
  }
  override async presign(key: string, opts: PresignOptions): Promise<string> {
    await super.presign(key, opts);
    this.fake.host = this.host;
    return this.fake.presign(key, opts);
  }
  override async presignUpload(key: string, opts: UploadOptions): Promise<string> {
    await super.presignUpload(key, opts);
    this.fake.host = this.host;
    return this.fake.presignUpload(key, opts);
  }
}

const opened: { state?: State; folder: string }[] = [];
/** After each test (setup.ts). */
export function closeStores(): void {
  for (const { state, folder } of opened.splice(0)) {
    state?.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

export function testFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'fh-test-'));
  opened.push({ folder });
  return folder;
}
function testState(): State {
  const folder = testFolder();
  const state = new State(join(folder, 'state.sqlite'));
  opened.at(-1)!.state = state;
  // (nothing of a test has to outlive a power cut)
  state.db.exec('PRAGMA synchronous = OFF');
  return state;
}

export interface TestStores {
  kv: KV;
  accounts: AuthStore;
  blobs: TestBlobs;
  archive: TestBlobs;
}

export function testStores(now: () => number): TestStores {
  if (!ON_DISK) return { kv: new MemoryKV(now), accounts: new MemoryAuthStore(), blobs: new MemoryBlobStore(), archive: new MemoryBlobStore() };
  const state = testState(), folder = testFolder(), hider = new Hider(newKeys(0).second);
  return { kv: new SqliteKV(state, now, hider), accounts: new SqliteAuthStore(state, hider), blobs: new LookedInto(join(folder, 'data'), 'data'), archive: new LookedInto(join(folder, 'archive'), 'archive') };
}
