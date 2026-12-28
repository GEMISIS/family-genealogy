/**
 * The data folder of a self-hosted site, which is all there is of it besides the program:
 *
 *   site.conf         the settings (config.ts)
 *   keys.json         the keys it signs with (identity/keys.ts), made at the first start
 *   database/         the family record (PostgreSQL in this process), unless DATABASE_URL names a server
 *   state/            accounts, sessions, assistants' connections (state.ts), and the lock
 *   files/data/       pictures and attachments            files/archive/    saved copies of sources
 *   exports/<day>/    the record as text, written every night, 35 days of them
 *
 * Whoever can read this folder can read everything: it is for the user the site runs as, and nobody else (0700, and what is
 * made in it 0600). One process has it open at a time.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Keys } from '../identity/keys';
import { Hider, isKeys, newKeys } from '../identity/keys';
import type { State } from './state';

export const folderPaths = (root: string) => ({
  root,
  config: join(root, 'site.conf'),
  keys: join(root, 'keys.json'),
  database: join(root, 'database'),
  state: join(root, 'state', 'state.sqlite'),
  lock: join(root, 'state', 'lock.sqlite'),
  data: join(root, 'files', 'data'),
  archive: join(root, 'files', 'archive'),
  exports: join(root, 'exports'),
});
export type FolderPaths = ReturnType<typeof folderPaths>;

const othersMay = (path: string): boolean => process.platform !== 'win32' && (statSync(path).mode & 0o077) !== 0;

/** Makes what is missing, and shuts out everybody else. Answers with what had to be put right. */
export function prepareFolder(root: string, configFile?: string): { paths: FolderPaths; notes: string[] } {
  process.umask(0o077);
  const paths = folderPaths(root), notes: string[] = [];
  for (const d of [root, paths.database, join(root, 'state'), paths.data, paths.archive, paths.exports]) mkdirSync(d, { recursive: true, mode: 0o700 });
  // (PGlite makes its files readable to all: the folders around them are what shuts others out)
  if (process.platform !== 'win32') chmodSync(paths.database, 0o700);
  for (const p of [root, paths.keys, configFile ?? paths.config]) {
    if (!existsSync(p) || !othersMay(p)) continue;
    // (throws when it is not this user's: then the site is running as the wrong one)
    chmodSync(p, p === root ? 0o700 : 0o600);
    notes.push(`${p} could be read by other users of this machine. It cannot any more.`);
  }
  return { paths, notes };
}

export class InUseError extends Error {
  constructor(root: string) {
    super(`${root} is in use: another process has this site open.`);
    this.name = 'InUse';
  }
}

/**
 * The right to be the one process with this folder open: two at once would ruin the database. Held as a lock on a file by
 * the operating system, so that it ends with the process however that ends, and nothing is left to clean up.
 */
export function lockFolder(paths: FolderPaths): () => void {
  const db = new DatabaseSync(paths.lock, { timeout: 0 });
  try {
    db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE');
  } catch {
    db.close();
    throw new InUseError(paths.root);
  }
  return () => db.close();
}

/** Writes a file whole or not at all, and on the disk before it returns. */
export function writeWhole(path: string, text: string): void {
  const part = `${path}.${randomBytes(6).toString('hex')}.part`;
  writeFileSync(part, text, { mode: 0o600, flag: 'wx' });
  const fd = openSync(part, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(part, path);
}

const nextKeys = (paths: FolderPaths): string => `${paths.keys}.next`;

/**
 * Puts other keys in place of the site's, together with the accounts that are hidden with them: `rewrite` writes those, in one transaction with
 * the name of the key. The new file is there before that, beside the old one, and takes its place after it; a machine that stops in between is put right by
 * `readKeys`, which finds out from the accounts which of the two they go with.
 */
export function replaceKeys(paths: FolderPaths, state: State, keys: Keys, rewrite: () => void): void {
  writeWhole(nextKeys(paths), `${JSON.stringify(keys, null, 2)}\n`);
  state.tx(() => {
    rewrite();
    state.run("INSERT OR REPLACE INTO meta (name, value) VALUES ('second', ?)", new Hider(keys.second).name);
  });
  renameSync(nextKeys(paths), paths.keys);
}

/** The site's keys; made when there are none and nothing has been hidden with any. A file that is there and cannot be used is never written over. */
export function readKeys(paths: FolderPaths, state: State, now: number): Keys {
  const hiddenWith = state.get<{ value: string }>("SELECT value FROM meta WHERE name = 'second'")?.value;
  if (existsSync(nextKeys(paths))) {
    const next = JSON.parse(readFileSync(nextKeys(paths), 'utf8')) as unknown;
    if (isKeys(next) && new Hider(next.second).name === hiddenWith) renameSync(nextKeys(paths), paths.keys);
    else rmSync(nextKeys(paths));
  }
  const keys = ownKeys(paths, now, hiddenWith !== undefined);
  const { name } = new Hider(keys.second);
  if (hiddenWith === undefined) state.run("INSERT INTO meta (name, value) VALUES ('second', ?)", name);
  else if (hiddenWith !== name) throw new Error(`${paths.keys} is not the one the accounts in this folder go with. ${LOST_KEYS}`);
  return keys;
}

const LOST_KEYS = 'Put back the one from a backup. If there is none: `npx tsx scripts/local-keys.ts --config <site.conf> --rotate --new-second-steps` makes new ones, and everybody sets up their second step again.';

function ownKeys(paths: FolderPaths, now: number, needed: boolean): Keys {
  if (!existsSync(paths.keys)) {
    if (needed) throw new Error(`${paths.keys} is missing. ${LOST_KEYS}`);
    const keys = newKeys(now);
    writeWhole(paths.keys, `${JSON.stringify(keys, null, 2)}\n`);
    return keys;
  }
  let keys: unknown;
  try {
    keys = JSON.parse(readFileSync(paths.keys, 'utf8'));
  } catch {
    keys = null;
  }
  if (!isKeys(keys)) throw new Error(`${paths.keys} is damaged. ${LOST_KEYS}`);
  return keys;
}
