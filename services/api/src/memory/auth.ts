/**
 * The site's own identity provider (identity/provider.ts) with everything in memory, and what tests ask of one besides:
 * for tests and the developers' server. Its rules are the ones a self-hosted site runs on; only the store differs, and what a
 * password costs. Not for a real site: nothing outlives the process.
 */
import { newKeys, KeyRing } from '../identity/keys';
import { CHEAP, PasswordHasher } from '../identity/passwords';
import type { CodeKind, LocalAuthOptions } from '../identity/provider';
import { LocalAuthProvider } from '../identity/provider';
import type { AuthStore } from '../identity/store';
import { totpAt, totpStep } from '../core/totp';
import type { AuthTokens, AuthUser, MfaFactor } from '../ports';
import { MemoryAuthStore } from './auth-store';

export interface MemoryAuthOptions extends Pick<LocalAuthOptions, 'emailCodes' | 'firstSignIn' | 'signInTtl' | 'idTokenTtl' | 'now' | 'handOver' | 'caller' | 'log'> {
  /** Called with every code that would have been emailed. */
  onCode?: (kind: CodeKind, email: string, code: string) => void;
  /** Another store than the one in memory (the tests run on the one on disk as well). */
  store?: AuthStore;
}

export class MemoryAuthProvider extends LocalAuthProvider {
  /** The latest code "sent" to each address. */
  private readonly codes: Map<string, string>;
  /** Tests only: told of every code that goes out. */
  onSent?: (kind: CodeKind, email: string) => void;

  constructor(opts: MemoryAuthOptions = {}) {
    const codes = new Map<string, string>();
    const told: { by?: MemoryAuthProvider } = {};
    const { onCode, store, ...rest } = opts;
    super({
      ...rest,
      store: store ?? new MemoryAuthStore(),
      hasher: new PasswordHasher(CHEAP),
      keys: new KeyRing(newKeys((opts.now ?? Date.now)()), opts.now),
      send: (kind, email, code) => {
        codes.set(email, code);
        onCode?.(kind, email, code);
        told.by?.onSent?.(kind, email);
      },
    });
    this.codes = codes;
    told.by = this;
  }

  /** The newest confirmation, reset or sign-in code "emailed" to this address. */
  lastCode(email: string): string | undefined {
    return this.codes.get(email.toLowerCase());
  }

  private made(input: Parameters<LocalAuthProvider['makeUser']>[0]): AuthUser {
    const user = this.makeUser(input);
    if (!user) throw new Error('that address is taken');
    return user;
  }

  /** A confirmed user (the seeded local admin). `mfa` sets a second factor up as well; without it the first sign-in does. */
  seedUser(input: { email: string; password: string; givenName: string; familyName: string; admin?: boolean; mfa?: MfaFactor | 'both' }): AuthUser {
    return this.made({ email: input.email, password: input.password, givenName: input.givenName, familyName: input.familyName, admin: input.admin, mfa: input.mfa });
  }

  /**
   * A user as an administrator makes one directly in the pool (the console, the CLI, scripts/create-account.ts): waiting with a
   * temporary password, or, with `permanent`, already confirmed with that password. `personId` is the `custom:person_id` attribute.
   */
  adminCreateUser(input: { email: string; temporaryPassword: string; givenName?: string; familyName?: string; admin?: boolean; personId?: string; permanent?: boolean }): AuthUser {
    const { temporaryPassword: password, permanent, ...rest } = input;
    return this.made({ ...rest, password, temporary: !permanent });
  }

  /** Tests only: the provider will not make codes by email anybody's second factor. */
  refuseEmailFactor = false;
  protected override emailRefused(): boolean {
    return this.refuseEmailFactor;
  }

  /** Tests only: what an administrator changes in the console afterwards. */
  consoleSet(email: string, change: { admin?: boolean; personId?: string | null }): void {
    this.change(this.store.byEmail(email.toLowerCase())?.sub ?? '', (u) => {
      if (change.admin !== undefined) u.admin = change.admin;
      if (change.personId !== undefined) u.personId = change.personId ?? undefined;
    });
  }

  /** Tests only: the authenticator key of a user, to compute the code their app would show. */
  totpSecret(email: string): string | undefined {
    return this.store.byEmail(email.toLowerCase())?.totpSecret;
  }

  /** Tests only: the code this user's authenticator app could be signed in with right now (a code works once, so after one use it is the next one). */
  totpCode(email: string): string {
    const u = this.store.byEmail(email.toLowerCase());
    if (!u?.totpSecret) throw new Error('no authenticator');
    const now = totpStep(this.now());
    return totpAt(u.totpSecret, u.lastTotpStep !== undefined && u.lastTotpStep >= now ? u.lastTotpStep + 1 : now);
  }

  /** Tests only: tokens as a completed sign-in hands them out, without going through one. */
  tokensFor(email: string): AuthTokens {
    const u = this.store.byEmail(email.toLowerCase());
    if (!u) throw new Error('no such user');
    return this.tokens(u);
  }
}
