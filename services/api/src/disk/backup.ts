/**
 * A backup of a self-hosted site, made while it runs, and a site made from one.
 *
 *   database/*.ndjson    the record, as the nightly export writes it (db/export.ts), read in one transaction
 *   state.sqlite         accounts, sessions, assistants' connections: SQLite's own copy of a file in use
 *   keys.json, site.conf the keys and the settings (with the mail server's password)
 *   files/               pictures, attachments, saved copies of sources
 *   backup.json          last: when it was made, how many rows, and the size and hash of every file
 *
 * All of it in one file that a passphrase opens (seal.ts), for with the keys in it a backup is a way into the site: whoever has them can
 * sign in as an administrator. `--unencrypted` makes a folder of plain files instead, for somebody who encrypts it another way.
 *
 * The record is read first, then the accounts, then the files are copied: whatever is added meanwhile is at worst a file or an
 * account that nothing in the record speaks of, never the other way round. (One removed for good meanwhile is missing, as it
 * should be.) The record is text and not a copy of the database's folder, so that it can be read by a newer version of the database, by
 * another server, and by a person.
 */
import { createHash, randomBytes } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync, backup as copySqlite } from 'node:sqlite';
import { exportAll } from '../db/export';
import type { LoadResult } from '../db/load';
import { loadExport } from '../db/load';
import { PgliteDb } from '../db/pglite';
import { PostgresDb } from '../db/postgres';
import type { Db } from '../db/types';
import { FolderBlobStore } from './files';
import type { FolderPaths } from './folder';
import { lockFolder, prepareFolder } from './folder';
import { FILE_KEY_RE, FileLinks } from './links';
import type { Entry, SealKey } from './seal';
import { isSealed, pack, sealInto, unpack, unsealed } from './seal';
import { State } from './state';

/** `2026-12-27T031500Z.fhbackup`; without the ending: a folder, not encrypted. */
const NAME_FORM = /^\d{4}-\d{2}-\d{2}T\d{6}Z(?:\.fhbackup)?$/;
export const SEALED = '.fhbackup';

interface Manifest {
  v: 1;
  made: string;
  tables: Record<string, number>;
  /** By path in the backup. */
  files: Record<string, { bytes: number; sha256: string }>;
}

/** The files a backup can hold. Any other name is refused, whoever wrote it. */
const mayBe = (path: string): boolean =>
  ['backup.json', 'keys.json', 'site.conf', 'state.sqlite'].includes(path) || /^database\/[a-z_]{1,60}\.(?:ndjson|json)$/.test(path) || (/^files\/(?:data|archive)\//.test(path) && FILE_KEY_RE.test(path.replace(/^files\/(?:data|archive)\//, '')));

const textEntry = (path: string, body: string | Uint8Array): Entry => {
  const b = Buffer.from(body as string);
  return { path, bytes: b.length, body: (async function* () { yield b; })() };
};
/** A file as it is at this moment, for whoever closes it. Null: it has gone, or is no plain file. (Opened without following a link that has its name.) */
async function fileEntry(path: string, file: string): Promise<(Entry & { close(): Promise<void> }) | null> {
  let h;
  try {
    h = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (e) {
    if (['ENOENT', 'ELOOP', 'EMLINK'].includes((e as NodeJS.ErrnoException).code ?? '')) return null;
    throw e;
  }
  const s = await h.stat();
  if (!s.isFile()) {
    await h.close();
    return null;
  }
  const body = (async function* () {
    for (let at = 0; at < s.size; ) {
      const { bytesRead, buffer } = await h.read(Buffer.alloc(Math.min(256 * 1024, s.size - at)), 0, undefined, at);
      if (!bytesRead) return;
      at += bytesRead;
      yield buffer.subarray(0, bytesRead);
    }
  })();
  return { path, bytes: s.size, body, close: () => h.close() };
}

async function put(path: string, body: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, body, { mode: 0o600 });
}
async function putStream(path: string, body: AsyncIterable<Uint8Array>): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const h = await open(path, 'wx', 0o600);
  try {
    for await (const piece of body) await h.writeFile(piece);
    await h.sync();
  } finally {
    await h.close();
  }
}

const storeOf = (paths: FolderPaths, name: 'data' | 'archive'): FolderBlobStore => new FolderBlobStore(paths[name], name, new FileLinks('', ''));

export interface BackupParts {
  db: Db;
  state: State;
  paths: FolderPaths;
  configFile: string;
}

/** Everything of a site, one file after another, its list last. */
async function* contents({ db, state, paths, configFile }: BackupParts, now: Date): AsyncGenerator<Entry> {
  const files: Manifest['files'] = {};
  /** The entry as it passes, counted and hashed. */
  const noted = (e: Entry): Entry => ({ ...e, body: (async function* () {
    const h = createHash('sha256');
    for await (const piece of e.body) {
      h.update(piece);
      yield piece;
    }
    files[e.path] = { bytes: e.bytes, sha256: h.digest('hex') };
  })() });

  const record: [string, string][] = [];
  // one transaction, so that every table is of the same moment (PostgreSQL: repeatable read; in this process nothing else runs meanwhile)
  const { tables } = await db.tx((q) => {
    record.length = 0;
    return exportAll(q, async (key, body) => void record.push([`database/${key.split('/').pop() as string}`, body]), { prefix: '', date: now.toISOString().slice(0, 10), startedAt: now.toISOString() });
  });
  for (const [path, body] of record) yield noted(textEntry(path, body));

  // (made in the data folder, where the original is, and not where the backup goes: that may be anybody's disk)
  const copy = join(dirname(paths.state), `copy-${randomBytes(6).toString('hex')}.sqlite`);
  try {
    await copySqlite(state.db, copy);
    // one file, and no log beside it: it may be read from a disk that cannot be written
    const db2 = new DatabaseSync(copy);
    db2.exec('PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON; DELETE FROM request; VACUUM');
    db2.close();
    const e = await fileEntry('state.sqlite', copy);
    if (!e) throw new Error('the accounts could not be copied');
    try {
      yield noted(e);
    } finally {
      await e.close();
    }
  } finally {
    for (const end of ['', '-wal', '-shm', '-journal']) await rm(copy + end, { force: true });
  }
  yield noted(textEntry('keys.json', await readFile(paths.keys)));
  yield noted(textEntry('site.conf', await readFile(configFile)));
  for (const name of ['data', 'archive'] as const) {
    const store = storeOf(paths, name);
    for await (const key of store.keys()) {
      // (null: removed since the folder was read, and gone from the backup as well)
      const e = await fileEntry(`files/${name}/${key}`, store.path(key));
      if (!e) continue;
      try {
        yield noted(e);
      } finally {
        await e.close();
      }
    }
  }
  yield textEntry('backup.json', `${JSON.stringify({ v: 1, made: now.toISOString(), tables, files } satisfies Manifest, null, 1)}\n`);
}

/** Makes a backup under `to` and answers with its path. `seal`: what encrypts it; null only for somebody who asked for that. `keep`: how many of the newest stay (none given: all). */
export async function makeBackup(parts: BackupParts, to: string, seal: SealKey | null, keep?: number, now = new Date()): Promise<string> {
  const target = resolve(to), { root } = parts.paths;
  if (target === root || target.startsWith(root + sep)) throw new Error('a backup inside the data folder is lost with it: name a folder on another disk or machine');
  const stamp = `${now.toISOString().slice(0, 19).replaceAll(':', '')}Z`;
  const name = seal ? stamp + SEALED : stamp;
  const done = join(target, name), work = join(target, `.${name}.part`);
  if (existsSync(done)) throw new Error('there is a backup of this very second already');
  await mkdir(target, { recursive: true, mode: 0o700 });
  await rm(work, { recursive: true, force: true });
  try {
    if (seal) await sealInto(work, seal, pack(contents(parts, now)));
    else {
      await mkdir(work, { mode: 0o700 });
      for await (const e of contents(parts, now)) await putStream(join(work, e.path), e.body);
    }
    await rename(work, done);
  } catch (e) {
    await rm(work, { recursive: true, force: true });
    throw e;
  }
  if (keep !== undefined) {
    // (only what this made: by the name, and a folder by the list inside)
    const old = (await readdir(target)).filter((n) => NAME_FORM.test(n) && (n.endsWith(SEALED) || existsSync(join(target, n, 'backup.json')))).sort().reverse().slice(Math.max(1, keep));
    for (const n of old) await rm(join(target, n), { recursive: true, force: true });
  }
  return done;
}

export class PassphraseNeeded extends Error {
  constructor() {
    super('This backup is encrypted: it opens with its passphrase only.');
    this.name = 'PassphraseNeeded';
  }
}

/** Everything in a folder, however deep, that is not a plain file or a folder. A link in a backup could name any file of the machine it is restored on. */
async function plainFiles(folder: string, under = ''): Promise<string[]> {
  const out: string[] = [];
  for (const name of await readdir(join(folder, under))) {
    const path = under ? `${under}/${name}` : name, s = await lstat(join(folder, path));
    if (s.isDirectory()) out.push(...(await plainFiles(folder, path)));
    else if (s.isFile()) out.push(path);
    else throw new Error(`The backup is not one this program made: ${path} is no plain file.`);
  }
  return out;
}

/** The files of a backup, sealed or not. */
async function* entriesOf(from: string, passphrase?: string): AsyncGenerator<Entry> {
  if (!(await stat(from)).isDirectory()) {
    if (!(await isSealed(from))) throw new Error(`${from} is not a backup.`);
    if (passphrase === undefined) throw new PassphraseNeeded();
    yield* unpack(unsealed(from, passphrase));
    return;
  }
  if (!existsSync(join(from, 'backup.json'))) throw new Error(`${from} is not a backup, or one that was not finished: it has no backup.json.`);
  for (const path of await plainFiles(from)) {
    const e = await fileEntry(path, join(from, path));
    if (!e) throw new Error(`The backup is damaged: ${path} cannot be read.`);
    try {
      yield e;
    } finally {
      await e.close();
    }
  }
}

/** Reads a backup to its end and holds every file against its list; `each` is given them on the way. Throws with the first thing that is not as it was written. */
async function readThrough(from: string, passphrase: string | undefined, each?: (path: string, body: AsyncIterable<Uint8Array>) => Promise<void>): Promise<Manifest> {
  const found: Manifest['files'] = {};
  let list = '';
  for await (const e of entriesOf(from, passphrase)) {
    if (!mayBe(e.path)) throw new Error(`The backup is not one this program made: it has a file called ${JSON.stringify(e.path)}.`);
    if (found[e.path] || (e.path === 'backup.json' && list)) throw new Error(`The backup is not one this program made: ${e.path} is in it twice.`);
    const h = createHash('sha256');
    let bytes = 0;
    const passing = (async function* () {
      for await (const piece of e.body) {
        h.update(piece);
        bytes += piece.length;
        if (e.path === 'backup.json') list += Buffer.from(piece).toString('utf8');
        yield piece;
      }
    })();
    if (each && e.path !== 'backup.json') await each(e.path, passing);
    for await (const _rest of passing) void _rest;
    if (e.path !== 'backup.json') found[e.path] = { bytes, sha256: h.digest('hex') };
  }
  let m: Manifest;
  try {
    m = JSON.parse(list) as Manifest;
  } catch {
    throw new Error(`${from} is not a backup, or one that was not finished: it has no backup.json that can be read.`);
  }
  if (m.v !== 1) throw new Error('This backup was made by a newer version. Update first.');
  for (const [path, said] of Object.entries(m.files)) {
    if (!found[path]) throw new Error(`The backup is damaged: ${path} is missing.`);
    if (found[path].bytes !== said.bytes || found[path].sha256 !== said.sha256) throw new Error(`The backup is damaged: ${path} is not what was written.`);
  }
  for (const path of Object.keys(found)) if (!m.files[path]) throw new Error(`The backup has a file that is not on its list: ${path}.`);
  return m;
}

/** Whether a backup is whole. */
export const checkBackup = (from: string, passphrase?: string): Promise<Manifest> => readThrough(resolve(from), passphrase);

/** Opens a sealed nightly export, or takes a backup apart, into a new folder of plain files. */
export async function openInto(from: string, to: string, passphrase?: string): Promise<number> {
  const root = resolve(to), source = resolve(from);
  if (existsSync(root) && (await readdir(root)).length) throw new Error(`${root} is not empty.`);
  let n = 0;
  // (read to its end once before anything of it is written)
  for await (const e of entriesOf(source, passphrase)) if (!mayBe(e.path)) throw new Error('This file was not made by this program.');
  for await (const e of entriesOf(source, passphrase)) {
    await putStream(join(root, e.path), e.body);
    n++;
  }
  return n;
}

/** The nightly export as one sealed file. */
export async function sealExport(db: Db, file: string, seal: SealKey, now: Date): Promise<{ tables: number; bytes: number }> {
  let tables = 0, bytes = 0;
  const record: Entry[] = [];
  const done = await exportAll(db, async (key, body) => void record.push(textEntry(`database/${key.split('/').pop() as string}`, body)), { prefix: '', date: now.toISOString().slice(0, 10), startedAt: now.toISOString() });
  tables = Object.keys(done.tables).length;
  bytes = done.bytes;
  const part = `${file}.part`;
  await unlink(part).catch(() => undefined);
  await sealInto(part, seal, pack((async function* () { yield* record; })()));
  await rename(part, file);
  return { tables, bytes };
}

/** The settings as the restored site is to begin with: those that lead back to the old one are switched off. */
export function settingsForCopy(text: string, databaseUrl?: string): string {
  const off = text.replace(/^[ \t]*(?:export[ \t]+)?(?:DATA_FOLDER|DATABASE_URL)[ \t]*=.*$/gm, (l) => `# (as it was where the backup was made) ${l.trim()}`);
  return databaseUrl === undefined ? off : `${off.trimEnd()}\nDATABASE_URL="${databaseUrl}"\n`;
}

export interface RestoreResult extends LoadResult {
  made: string;
  files: number;
}

/**
 * Makes a site from a backup in a folder that is empty or not there. The backup is read to its end and checked first: with a wrong passphrase, or when
 * anything in it is not as it was written, nothing is made. The folder has no settings until everything else is in it.
 * `databaseUrl`: the record goes into that (empty) PostgreSQL database.
 */
export async function restoreBackup(from: string, to: string, opts: { passphrase?: string; databaseUrl?: string; log?: (line: string) => void } = {}): Promise<RestoreResult> {
  const log = opts.log ?? (() => undefined);
  const source = resolve(from), root = resolve(to);
  if (existsSync(root) && (await readdir(root)).length) throw new Error(`${root} is not empty. A backup is restored into a new folder.`);
  const manifest = await checkBackup(source, opts.passphrase);
  log(`the backup of ${manifest.made} is whole: ${Object.keys(manifest.files).length} files`);
  const { paths } = prepareFolder(root);
  const unlock = lockFolder(paths);
  try {
    const record = new Map<string, string>();
    let settings = '', files = 0;
    const text = async (body: AsyncIterable<Uint8Array>): Promise<string> => {
      const parts: Uint8Array[] = [];
      for await (const piece of body) parts.push(piece);
      return Buffer.concat(parts).toString('utf8');
    };
    await readThrough(source, opts.passphrase, async (path, body) => {
      if (path.startsWith('database/')) record.set(path.slice('database/'.length), await text(body));
      else if (path === 'site.conf') settings = await text(body);
      else {
        const target = path === 'state.sqlite' ? paths.state : path === 'keys.json' ? paths.keys : join(root, path);
        await putStream(target, body);
        await chmod(target, 0o600);
        if (path.startsWith('files/')) files++;
      }
    });
    const db = opts.databaseUrl ? new PostgresDb(opts.databaseUrl) : new PgliteDb({ dataDir: paths.database, durable: true });
    let loaded: LoadResult;
    try {
      loaded = await loadExport(db, async (name) => record.get(name) ?? null, log);
    } finally {
      await db.close();
    }
    await put(paths.config, settingsForCopy(settings, opts.databaseUrl));
    return { ...loaded, made: manifest.made, files };
  } finally {
    unlock();
  }
}
