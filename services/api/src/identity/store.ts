/**
 * Where the site's own identity provider (provider.ts) keeps its accounts. Every call is synchronous and what `tx` runs
 * is one step: nothing else of this process gets in between, and in the store on disk (disk/auth-store.ts) it is all
 * written or none of it. What is handed out is a copy; only `save` changes what is kept.
 */
import type { MfaFactor, PendingSignIn } from '../ports';

export interface StoredUser {
  sub: string;
  /** Lower case. No two users have the same. */
  email: string;
  /** passwords.ts. While `status` is FORCE_CHANGE_PASSWORD: the temporary password, or the registration code that serves as one. */
  password: string;
  /** Milliseconds: until when a temporary password works. */
  passwordUntil?: number;
  givenName: string;
  familyName: string;
  birthSurname: string;
  /** FORCE_CHANGE_PASSWORD: made, and waiting for its holder to choose a password. */
  status: 'FORCE_CHANGE_PASSWORD' | 'CONFIRMED';
  /** Made by somebody registering, and not finished: only then is there a registration code to renew or to enter. A user the operator made, or lent a password, waits as well, and is none. */
  registration?: true;
  enabled: boolean;
  admin: boolean;
  /** ISO. */
  created: string;
  /** Who an administrator said this is, when the user was made at the terminal. */
  personId?: string;
  /** The second factors that are set up. With two and no `preferred`, a sign-in asks which to use. */
  mfa: MfaFactor[];
  preferred?: MfaFactor;
  totpSecret?: string;
  /** The newest step a code was accepted for: an authenticator's code works once. */
  lastTotpStep?: number;
  /** An authenticator that is being added in an open session, until a code made with it was seen. */
  newApp?: { secret: string; until: number };
  /** The emailed code for a new password, as a keyed hash. */
  reset?: { hash: string; until: number; wrong: number };
}

/** A sign-in between the password and the second factor. */
export interface StoredSignIn {
  sub: string;
  step: PendingSignIn['step'];
  /** Milliseconds. */
  until: number;
  /** The emailed code, as a keyed hash. */
  code?: string;
  wrong?: number;
  /** setup: the authenticator key that was handed out, not yet verified. */
  secret?: string;
}

export interface StoredSession {
  sub: string;
  /** Seconds: when the holder signed in, password and second factor. */
  authTime: number;
}

export interface AuthStore {
  tx<T>(run: () => T): T;
  user(sub: string): StoredUser | undefined;
  byEmail(email: string): StoredUser | undefined;
  users(limit: number): StoredUser[];
  /** Makes or changes a user. False, and nothing is written: somebody else has the address. */
  save(user: StoredUser): boolean;
  /** The user, their sessions and their sign-ins. */
  remove(sub: string): void;

  /** Sessions and sign-ins are found by the hash of what their holder shows; the thing itself is kept nowhere. */
  session(hash: string): StoredSession | undefined;
  addSession(hash: string, session: StoredSession, until: number): void;
  endSession(hash: string): void;
  signIn(hash: string): StoredSignIn | undefined;
  putSignIn(hash: string, signIn: StoredSignIn): void;
  endSignIn(hash: string): void;
  /** Every session and every sign-in under way. */
  endAll(sub: string): void;
  /** The sign-ins under way alone. */
  endSignIns(sub: string): void;

  /** Notes that an account was signed in to from a place (a keyed hash), and whether it has been since `since`. */
  notePlace(sub: string, place: string, at: number): void;
  knowsPlace(sub: string, place: string, since: number): boolean;

  /** Adds `by` (−1 takes one back) to a counter whose window is open, or opens one that ends at `until`. The count after it. */
  count(key: string, by: number, now: number, until: number): number;
  forgetCount(key: string): void;
  /** Drops what has run out. */
  sweep(now: number): void;
}
