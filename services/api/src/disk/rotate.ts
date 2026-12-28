/**
 * New keys for a site whose old ones may be in somebody's hands: a backup, the data folder or the machine was stolen (docs/self-hosting.md). With
 * the old ones anybody can make a session for any account, so nothing that was made with them or stood beside them goes on: every
 * session, every assistant's connection and token, every link and code. Passwords stay (they were stolen as hashes), and authenticators too
 * unless `secondSteps` says that they go: whoever had the keys had those as well.
 */
import type { Db } from '../db/types';
import { Hider, newKeys } from '../identity/keys';
import type { StoredUser } from '../identity/store';
import { SqliteAuthStore } from './auth-store';
import type { FolderPaths } from './folder';
import { readKeys, replaceKeys } from './folder';
import type { State } from './state';

export async function rotateKeys(parts: { paths: FolderPaths; state: State; db: Db }, opts: { secondSteps: boolean; mail: boolean }, now = Date.now()): Promise<{ accounts: number }> {
  const { paths, state, db } = parts;
  let users: StoredUser[];
  if (opts.secondSteps) {
    // (read as they are stored: the key of what is dropped may be the one that was lost)
    users = state.all<{ body: string }>('SELECT body FROM auth_user').map((r) => {
      const { totpSecret: _t, newApp: _n, lastTotpStep: _l, preferred: _p, ...u } = JSON.parse(r.body) as StoredUser;
      return { ...u, mfa: opts.mail ? ['email'] : [], ...(opts.mail ? { preferred: 'email' as const } : {}) };
    });
  } else {
    const old = new SqliteAuthStore(state, new Hider(readKeys(paths, state, now).second));
    users = old.users(1_000_000);
  }
  const keys = newKeys(now), store = new SqliteAuthStore(state, new Hider(keys.second));
  replaceKeys(paths, state, keys, () => {
    for (const table of ['auth_session', 'auth_signin', 'auth_place', 'auth_count', 'kv', 'request']) state.run(`DELETE FROM ${table}`);
    for (const u of users) {
      delete u.reset;
      store.save(u);
    }
  });
  // what the site says of their second step: that they are to choose one
  if (opts.secondSteps) await db.execute('UPDATE fh.account SET mfa = NULL, mfa_set_at = NULL');
  return { accounts: users.length };
}
