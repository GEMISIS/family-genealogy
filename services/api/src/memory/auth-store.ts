/** The accounts in memory: for tests and the developers' server (`identity/store.ts` says what each call does). */
import type { AuthStore, StoredSession, StoredSignIn, StoredUser } from '../identity/store';

export class MemoryAuthStore implements AuthStore {
  private readonly people = new Map<string, StoredUser>();
  private readonly sessions = new Map<string, StoredSession & { until: number }>();
  private readonly signIns = new Map<string, StoredSignIn>();
  private readonly places = new Map<string, number>();
  private readonly counts = new Map<string, { n: number; until: number }>();

  tx<T>(run: () => T): T {
    return run();
  }
  user(sub: string): StoredUser | undefined {
    return structuredClone(this.people.get(sub));
  }
  byEmail(email: string): StoredUser | undefined {
    for (const u of this.people.values()) if (u.email === email) return structuredClone(u);
    return undefined;
  }
  users(limit: number): StoredUser[] {
    return [...this.people.values()].slice(0, limit).map((u) => structuredClone(u));
  }
  save(user: StoredUser): boolean {
    const other = this.byEmail(user.email);
    if (other && other.sub !== user.sub) return false;
    this.people.set(user.sub, structuredClone(user));
    return true;
  }
  remove(sub: string): void {
    this.endAll(sub);
    this.people.delete(sub);
    for (const k of this.places.keys()) if (k.startsWith(`${sub} `)) this.places.delete(k);
  }
  session(hash: string): StoredSession | undefined {
    const s = this.sessions.get(hash);
    return s && { sub: s.sub, authTime: s.authTime };
  }
  addSession(hash: string, session: StoredSession, until: number): void {
    this.sessions.set(hash, { ...session, until });
  }
  endSession(hash: string): void {
    this.sessions.delete(hash);
  }
  signIn(hash: string): StoredSignIn | undefined {
    return structuredClone(this.signIns.get(hash));
  }
  putSignIn(hash: string, signIn: StoredSignIn): void {
    this.signIns.set(hash, structuredClone(signIn));
  }
  endSignIn(hash: string): void {
    this.signIns.delete(hash);
  }
  endAll(sub: string): void {
    for (const [h, s] of this.sessions) if (s.sub === sub) this.sessions.delete(h);
    for (const [h, s] of this.signIns) if (s.sub === sub) this.signIns.delete(h);
  }
  endSignIns(sub: string): void {
    for (const [h, s] of this.signIns) if (s.sub === sub) this.signIns.delete(h);
  }
  notePlace(sub: string, place: string, at: number): void {
    this.places.set(`${sub} ${place}`, at);
  }
  knowsPlace(sub: string, place: string, since: number): boolean {
    return (this.places.get(`${sub} ${place}`) ?? -Infinity) >= since;
  }
  count(key: string, by: number, now: number, until: number): number {
    const held = this.counts.get(key);
    const open = held && held.until > now ? held : { n: 0, until };
    const n = Math.max(0, open.n + by);
    this.counts.set(key, { n, until: open.until });
    return n;
  }
  forgetCount(key: string): void {
    this.counts.delete(key);
  }
  sweep(now: number): void {
    for (const [h, s] of this.sessions) if (s.until <= now) this.sessions.delete(h);
    for (const [h, s] of this.signIns) if (s.until <= now) this.signIns.delete(h);
    for (const [k, c] of this.counts) if (c.until <= now) this.counts.delete(k);
  }
}
