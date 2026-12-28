/** The accounts of a self-hosted site, in `state.sqlite` (`identity/store.ts` says what each call does). */
import type { AuthStore, StoredSession, StoredSignIn, StoredUser } from '../identity/store';
import type { Hider } from '../identity/keys';
import type { State } from './state';

export class SqliteAuthStore implements AuthStore {
  /** `hider`: authenticator keys are stored hidden (identity/keys.ts), those that are being set up as well. */
  constructor(private readonly state: State, private readonly hider: Hider) {}

  private written(user: StoredUser): string {
    const { totpSecret, newApp } = user, hide = (s: string) => this.hider.hide(s, user.sub);
    return JSON.stringify({ ...user, ...(totpSecret ? { totpSecret: hide(totpSecret) } : {}), ...(newApp ? { newApp: { ...newApp, secret: hide(newApp.secret) } } : {}) });
  }
  private read(r: { body: string } | undefined): StoredUser | undefined {
    if (!r) return undefined;
    const user = JSON.parse(r.body) as StoredUser, show = (s: string) => this.hider.show(s, user.sub);
    if (user.totpSecret) user.totpSecret = show(user.totpSecret);
    if (user.newApp) user.newApp.secret = show(user.newApp.secret);
    return user;
  }

  tx<T>(run: () => T): T {
    return this.state.tx(run);
  }
  user(sub: string): StoredUser | undefined {
    return this.read(this.state.get('SELECT body FROM auth_user WHERE sub = ?', sub));
  }
  byEmail(email: string): StoredUser | undefined {
    return this.read(this.state.get('SELECT body FROM auth_user WHERE email = ?', email));
  }
  users(limit: number): StoredUser[] {
    return this.state.all<{ body: string }>('SELECT body FROM auth_user ORDER BY made, sub LIMIT ?', limit).map((r) => this.read(r) as StoredUser);
  }
  save(user: StoredUser): boolean {
    return this.tx(() => {
      const other = this.state.get<{ sub: string }>('SELECT sub FROM auth_user WHERE email = ?', user.email);
      if (other && other.sub !== user.sub) return false;
      this.state.run('INSERT INTO auth_user (sub, email, made, body) VALUES (?, ?, ?, ?) ON CONFLICT (sub) DO UPDATE SET email = excluded.email, body = excluded.body', user.sub, user.email, user.created, this.written(user));
      return true;
    });
  }
  remove(sub: string): void {
    this.tx(() => {
      this.endAll(sub);
      this.state.run('DELETE FROM auth_place WHERE sub = ?', sub);
      this.state.run('DELETE FROM auth_user WHERE sub = ?', sub);
    });
  }
  session(hash: string): StoredSession | undefined {
    const r = this.state.get<{ sub: string; auth_time: number }>('SELECT sub, auth_time FROM auth_session WHERE hash = ?', hash);
    return r && { sub: r.sub, authTime: r.auth_time };
  }
  addSession(hash: string, session: StoredSession, until: number): void {
    this.state.run('INSERT INTO auth_session (hash, sub, auth_time, until) VALUES (?, ?, ?, ?)', hash, session.sub, session.authTime, until);
  }
  endSession(hash: string): void {
    this.state.run('DELETE FROM auth_session WHERE hash = ?', hash);
  }
  signIn(hash: string): StoredSignIn | undefined {
    const r = this.state.get<{ body: string }>('SELECT body FROM auth_signin WHERE hash = ?', hash);
    const s = r && (JSON.parse(r.body) as StoredSignIn);
    if (s?.secret) s.secret = this.hider.show(s.secret, s.sub);
    return s;
  }
  putSignIn(hash: string, signIn: StoredSignIn): void {
    this.state.run('INSERT OR REPLACE INTO auth_signin (hash, sub, until, body) VALUES (?, ?, ?, ?)', hash, signIn.sub, signIn.until, JSON.stringify(signIn.secret ? { ...signIn, secret: this.hider.hide(signIn.secret, signIn.sub) } : signIn));
  }
  endSignIn(hash: string): void {
    this.state.run('DELETE FROM auth_signin WHERE hash = ?', hash);
  }
  endAll(sub: string): void {
    this.tx(() => {
      this.state.run('DELETE FROM auth_session WHERE sub = ?', sub);
      this.state.run('DELETE FROM auth_signin WHERE sub = ?', sub);
    });
  }
  endSignIns(sub: string): void {
    this.state.run('DELETE FROM auth_signin WHERE sub = ?', sub);
  }
  notePlace(sub: string, place: string, at: number): void {
    this.state.run('INSERT OR REPLACE INTO auth_place (sub, place, at) VALUES (?, ?, ?)', sub, place, at);
  }
  knowsPlace(sub: string, place: string, since: number): boolean {
    return this.state.get('SELECT 1 FROM auth_place WHERE sub = ? AND place = ? AND at >= ?', sub, place, since) !== undefined;
  }
  count(key: string, by: number, now: number, until: number): number {
    return this.tx(() => {
      const held = this.state.get<{ n: number; until: number }>('SELECT n, until FROM auth_count WHERE name = ? AND until > ?', key, now) ?? { n: 0, until };
      const n = Math.max(0, held.n + by);
      this.state.run('INSERT OR REPLACE INTO auth_count (name, n, until) VALUES (?, ?, ?)', key, n, held.until);
      return n;
    });
  }
  forgetCount(key: string): void {
    this.state.run('DELETE FROM auth_count WHERE name = ?', key);
  }
  sweep(now: number): void {
    this.tx(() => {
      for (const table of ['auth_session', 'auth_signin', 'auth_count']) this.state.run(`DELETE FROM ${table} WHERE until <= ?`, now);
      this.state.run('DELETE FROM auth_place WHERE at < ?', now - 366 * 86400_000);
    });
  }
}
