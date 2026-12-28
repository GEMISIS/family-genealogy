/**
 * Brings a site from AWS to a machine of one's own: the record from an export (scripts/db-export.ts, or a night's from the
 * bucket), the files from copies of the two buckets, and the accounts as far as they can come.
 *
 * Who somebody is comes with them: their account keeps its id, so everything that is theirs stays theirs. How they sign in does
 * not: Cognito gives out neither passwords nor authenticator keys. So everybody gets an account that no password opens yet, and
 * a way to a new one: an administrator's "Help them sign in again" where the site has mail, a temporary password from the
 * operator where it has none (scripts/local-admin.ts --reset-password). Assistants are connected again.
 */
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { withdrawRegistration } from '../core/invites';
import type { LoadResult } from '../db/load';
import { loadExport } from '../db/load';
import type { Db } from '../db/types';
import type { LocalAuthProvider } from '../identity/provider';
import type { FolderPaths } from './folder';
import { FILE_KEY_RE } from './links';

/** What the site reads of each bucket. (An upload in quarantine was never used; the bucket's own `data/` and `exports/` are not the site's files.) */
const PREFIXES = { data: ['media/', 'uploads/attached/', 'uploads/approved/'], archive: ['sources/', 'cache/', 'web/'] } as const;

export interface ImportResult extends LoadResult {
  files: Record<'data' | 'archive', number>;
  /** Files of the copies that are not the site's. */
  left: number;
  accounts: { email: string; admin: boolean; disabled: boolean }[];
}

async function copyFiles(from: string, to: string, prefixes: readonly string[]): Promise<{ copied: number; left: number }> {
  let copied = 0, left = 0;
  for (const e of await readdir(from, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const key = join(e.parentPath, e.name).slice(from.length + 1).replaceAll('\\', '/');
    if (!FILE_KEY_RE.test(key) || !prefixes.some((p) => key.startsWith(p))) {
      left++;
      continue;
    }
    await mkdir(dirname(join(to, key)), { recursive: true, mode: 0o700 });
    await copyFile(join(from, key), join(to, key));
    copied++;
  }
  return { copied, left };
}

export async function importSite(parts: { db: Db; auth: LocalAuthProvider; paths: FolderPaths; /** Sign-in codes can be emailed here. */ mail: boolean }, from: { record: string; data?: string; archive?: string }, now = Date.now(), log?: (line: string) => void): Promise<ImportResult> {
  const { db, auth, paths, mail } = parts;
  if ((await auth.listUsers({ limit: 1 })).length) throw new Error('This site has accounts already. A site from AWS is brought into a new data folder.');
  const loaded = await loadExport(db, (name) => readFile(join(from.record, name), 'utf8').catch(() => null), log);

  // a registration that waited for its emailed code cannot be finished here: its invite is free again
  for (const { id } of await db.query<{ id: string }>("SELECT id FROM fh.account WHERE status = 'pending'")) await db.tx((q) => withdrawRegistration(q, id, now));
  // The second step is set up anew by everybody. As for anybody new, it is a code by email from the first moment where the site has mail
  // (so that no code for a new password ever goes to that mailbox), and the site asks what they want once that has been entered.
  await db.execute('UPDATE fh.account SET mfa = NULL, mfa_set_at = NULL');
  const rows = await db.query<{ id: string; email: string; given_name: string | null; family_name: string | null; birth_surname: string | null; role: string; status: string }>('SELECT id, email, given_name, family_name, birth_surname, role, status FROM fh.account ORDER BY email');
  const accounts: ImportResult['accounts'] = [];
  for (const r of rows) {
    const admin = r.role === 'admin', disabled = r.status === 'disabled';
    const made = auth.makeUser({ sub: r.id, email: r.email, password: randomBytes(32).toString('base64url'), givenName: r.given_name ?? '', familyName: r.family_name ?? '', birthSurname: r.birth_surname ?? '', admin, ...(mail ? { mfa: 'email' as const } : {}) });
    if (!made) throw new Error('Two accounts in the export have the same address.');
    if (disabled) await auth.setDisabled(r.id, true);
    accounts.push({ email: r.email, admin, disabled });
  }

  const files = { data: 0, archive: 0 };
  let left = 0;
  for (const name of ['data', 'archive'] as const) {
    const folder = from[name];
    if (!folder) continue;
    const done = await copyFiles(folder, paths[name], PREFIXES[name]);
    files[name] = done.copied;
    left += done.left;
  }
  return { ...loaded, files, left, accounts };
}
