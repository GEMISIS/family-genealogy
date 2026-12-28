/**
 * The site's own identity provider, for wherever there is no Amazon Cognito: a self-hosted site keeps it on disk
 * (disk/auth-store.ts), the tests and the developers' server in memory (memory/auth.ts). It behaves as the Cognito
 * setup does, which the rest of the code was written against (aws/cognito.ts; the contract is ports.ts):
 *
 *  - Nobody signs up. A user is made for somebody the site has decided to admit, waits with an emailed registration code
 *    (which is a temporary password for a day), and gets a password of their own when the code is entered.
 *  - A password never yields a session, only the next step: a code from an authenticator app, an emailed code, the choice
 *    between them, or setting one up. Where codes can be emailed they are what a user without a second factor has.
 *  - ID tokens last an hour and say when their holder signed in; a refresh token lasts a year from then, is not replaced
 *    when it is used (as in the pool, which does not rotate them), and ends with a sign-out.
 *  - A code for a new password never goes to a mailbox that is the second factor as well.
 *
 * What is Cognito's own business there is this file's here:
 *  - Passwords are hashed with scrypt (passwords.ts); sessions, sign-ins and emailed codes are kept as hashes only.
 *  - Every sign-in costs one hash and gives one answer, whether the address has an account or not.
 *  - Wrong passwords are counted twice. By address and place: ten in a quarter of an hour, then that place waits. By
 *    address alone: a hundred in an hour, against many places at once; but a place the account was signed in to from before is not
 *    held to that one, so a stranger who spends it does not shut out the family member at home. No count depends on whether there is an account.
 *  - Mail to somebody who has shown nothing but an address is not waited for: neither its time nor its failure tells.
 */
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { registrationCode } from '../core/registration-code';
import { ADMINS_GROUP, REFRESH_MAX_AGE, SIGNIN_MAX_AGE } from '../core/session';
import { base32Encode, totpAt, totpStep } from '../core/totp';
import { passwordOk } from '../core/validate';
import type { AuthProvider, AuthTokens, AuthUser, CreateUserResult, IdClaims, IdTokenVerifier, MfaFactor, NewUserInput, PendingSignIn } from '../ports';
import { AuthError, TokenExpiredError, TokenInvalidError } from '../ports';
import type { KeyRing } from './keys';
import type { PasswordHasher } from './passwords';
import type { AuthStore, StoredSignIn, StoredUser } from './store';

export type CodeKind = 'confirm' | 'reset' | 'signin';

export interface LocalAuthOptions {
  store: AuthStore;
  hasher: PasswordHasher;
  keys: KeyRing;
  /** Emails a code. May take its time and may fail. */
  send?: (kind: CodeKind, email: string, code: string) => Promise<void> | void;
  /** Sign-in codes can be emailed: they are the second factor of whoever has none. Without it only an authenticator app is offered. */
  emailCodes?: boolean;
  /** There is no mail at all: a registration code is handed back to whoever asked for it (`CreateUserResult.code`), in place of being sent. */
  handOver?: boolean;
  /** Where the request being served came from (a network, never logged). Null or left out: not known, and then wrong passwords are counted by address alone. */
  caller?: () => string | null;
  /** `tokens`: as a pool that answers a first sign-in with one-time tokens in place of an enrolment challenge (tests). */
  firstSignIn?: 'challenge' | 'tokens';
  /** Seconds a sign-in may wait for its second factor. */
  signInTtl?: number;
  /** Seconds an ID token lasts. */
  idTokenTtl?: number;
  now?: () => number;
  /** Names and codes only. */
  log?: (event: string, fields?: Record<string, unknown>) => void;
}

export interface MadeUser {
  /** Whose account it already is (a site that moved here); left out: somebody new. */
  sub?: string;
  email: string;
  password: string;
  /** The password is a temporary one: the first sign-in asks for another. */
  temporary?: boolean;
  givenName?: string;
  familyName?: string;
  birthSurname?: string;
  admin?: boolean;
  personId?: string;
  mfa?: MfaFactor | 'both';
}

const ISSUER = 'family-history';
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** Wrong passwords for one address from one place, and from everywhere (see above). */
export const WRONG_FROM_ONE_PLACE = { max: 10, ms: 15 * MINUTE } as const;
export const WRONG_FROM_ANYWHERE = { max: 100, ms: HOUR } as const;
/** How long a place stays known after the last sign-in from it. */
const PLACE_KNOWN_MS = 180 * DAY;
/** How long a temporary password or registration code works (infra/lib/auth.ts: `tempPasswordValidity`), and a code for a new password. */
const TEMPORARY_MS = DAY;
const RESET_MS = HOUR;
/** Wrong tries before an emailed code is dead. The routes stop a sign-in at five; this holds whatever calls. */
const RESET_TRIES = 10;
const SIGNIN_TRIES = 10;
const NEW_APP_MS = HOUR;

const b64 = (v: string) => Buffer.from(v, 'utf8').toString('base64url');
const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('base64url');
const digits = (n: number) => String(randomInt(0, 10 ** n)).padStart(n, '0');
function same(a: string | undefined, b: string): boolean {
  const x = Buffer.from(a ?? '', 'utf8'), y = Buffer.from(b, 'utf8');
  return a !== undefined && x.length === y.length && timingSafeEqual(x, y);
}

export class LocalAuthProvider implements AuthProvider {
  protected readonly store: AuthStore;
  protected readonly now: () => number;
  private readonly hasher: PasswordHasher;
  private readonly keys: KeyRing;

  constructor(private readonly opts: LocalAuthOptions) {
    this.store = opts.store;
    this.hasher = opts.hasher;
    this.keys = opts.keys;
    this.now = opts.now ?? Date.now;
  }

  /** Codes by email cannot be made this user's second factor (tests). */
  protected emailRefused(): boolean {
    return false;
  }

  // --- making users outside the site: the operator at the terminal, and tests -------------------------------------------

  /** Makes a user at once. Null: somebody has the address. */
  makeUser(input: MadeUser): AuthUser | null {
    const u = this.newUser({ ...input, email: input.email.toLowerCase(), givenName: input.givenName ?? '', familyName: input.familyName ?? '' }, this.hasher.hashSync(input.password));
    if (input.temporary) u.passwordUntil = this.now() + TEMPORARY_MS;
    else u.status = 'CONFIRMED';
    u.admin = input.admin === true;
    if (input.sub) {
      if (this.store.user(input.sub)) return null;
      u.sub = input.sub;
    }
    if (input.personId) u.personId = input.personId;
    if (input.mfa === 'totp' || input.mfa === 'both') u.totpSecret = base32Encode(randomBytes(20));
    if (input.mfa) u.mfa = input.mfa === 'both' ? ['totp', 'email'] : [input.mfa];
    if (input.mfa && input.mfa !== 'both') u.preferred = input.mfa;
    return this.store.save(u) ? this.view(u) : null;
  }

  /**
   * Gives a user a temporary password: whoever forgot theirs on a site without mail. They are signed out everywhere, and the second
   * step stays unless `secondStep` says that it is to go (a lost phone). Null: nobody has the address.
   */
  lendPassword(email: string, password: string, drop: { secondStep: boolean }): AuthUser | null {
    const hash = this.hasher.hashSync(password);
    return this.store.tx(() => {
      const u = this.store.byEmail(email.toLowerCase());
      if (!u) return null;
      Object.assign(u, { password: hash, passwordUntil: this.now() + TEMPORARY_MS, status: 'FORCE_CHANGE_PASSWORD' as const });
      delete u.reset;
      delete u.registration;
      if (drop.secondStep) this.dropFactors(u);
      this.store.endAll(u.sub);
      this.store.save(u);
      return this.view(u);
    });
  }

  /** Drops what has run out. */
  sweep(): void {
    this.store.sweep(this.now());
  }

  // --- tokens -----------------------------------------------------------------------------------------------------------

  private idToken(u: StoredUser, authTime: number): string {
    const { kid, key } = this.keys.current();
    const iat = Math.floor(this.now() / 1000);
    const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT', kid }));
    const body = b64(
      JSON.stringify({
        iss: ISSUER,
        aud: this.keys.site,
        token_use: 'id',
        jti: randomUUID(), // two tokens of one second are not the same token
        sub: u.sub,
        email: u.email,
        given_name: u.givenName,
        family_name: u.familyName,
        'custom:birth_surname': u.birthSurname,
        'cognito:groups': u.admin ? [ADMINS_GROUP] : [],
        iat,
        auth_time: authTime,
        exp: iat + (this.opts.idTokenTtl ?? 3600),
      }),
    );
    return `${head}.${body}.${createHmac('sha256', Buffer.from(key, 'base64url')).update(`${head}.${body}`).digest('base64url')}`;
  }

  verifier(): IdTokenVerifier {
    const parsed = (part: string): Record<string, unknown> => {
      try {
        const v: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
        if (v !== null && typeof v === 'object') return v as Record<string, unknown>;
      } catch {
        // not a token
      }
      throw new TokenInvalidError();
    };
    return {
      verify: async (token: string): Promise<IdClaims> => {
        const [head, body, signature, more] = token.split('.');
        if (!head || !body || !signature || more !== undefined) throw new TokenInvalidError();
        // the one algorithm there is: what the token says about it only has to agree
        const { alg, kid } = parsed(head);
        const key = alg === 'HS256' ? this.keys.find(kid) : undefined;
        if (!key) throw new TokenInvalidError();
        if (!same(createHmac('sha256', Buffer.from(key.key, 'base64url')).update(`${head}.${body}`).digest('base64url'), signature)) throw new TokenInvalidError();
        const p = parsed(body);
        if (p.iss !== ISSUER || p.aud !== this.keys.site || p.token_use !== 'id' || typeof p.sub !== 'string' || typeof p.exp !== 'number' || typeof p.iat !== 'number') throw new TokenInvalidError();
        if (p.exp <= Math.floor(this.now() / 1000)) throw new TokenExpiredError();
        const text = (v: unknown) => (typeof v === 'string' ? v : '');
        return {
          sub: p.sub,
          email: text(p.email),
          givenName: text(p.given_name),
          familyName: text(p.family_name),
          birthSurname: text(p['custom:birth_surname']),
          groups: Array.isArray(p['cognito:groups']) ? p['cognito:groups'].map(String) : [],
          iat: p.iat,
          exp: p.exp,
          ...(typeof p.auth_time === 'number' ? { authTime: p.auth_time } : {}),
        };
      },
    };
  }

  /** A completed sign-in. */
  protected tokens(u: StoredUser): AuthTokens {
    const refreshToken = randomBytes(32).toString('base64url');
    const authTime = Math.floor(this.now() / 1000);
    this.store.addSession(sha256(refreshToken), { sub: u.sub, authTime }, (authTime + REFRESH_MAX_AGE) * 1000);
    this.store.notePlace(u.sub, this.place(u.sub), this.now());
    return { idToken: this.idToken(u, authTime), refreshToken, expiresIn: this.opts.idTokenTtl ?? 3600 };
  }

  // --- users --------------------------------------------------------------------------------------------------------------

  private newUser(input: NewUserInput, password: string): StoredUser {
    return {
      sub: randomUUID(),
      email: input.email.toLowerCase(),
      password,
      givenName: input.givenName,
      familyName: input.familyName,
      birthSurname: input.birthSurname ?? '',
      status: 'FORCE_CHANGE_PASSWORD',
      enabled: true,
      admin: false,
      created: new Date(this.now()).toISOString(),
      mfa: [],
    };
  }

  protected view(u: StoredUser): AuthUser {
    return { sub: u.sub, email: u.email, givenName: u.givenName, familyName: u.familyName, birthSurname: u.birthSurname, status: u.status, enabled: u.enabled, isAdmin: u.admin, created: u.created, personId: u.personId };
  }

  /** Changes a user in one step. Throws `invalid` for one who is not there. */
  protected change(sub: string, how: (u: StoredUser) => void): StoredUser {
    return this.store.tx(() => {
      const u = this.store.user(sub);
      if (!u) throw new AuthError('invalid');
      how(u);
      this.store.save(u);
      return u;
    });
  }

  /** Puts a password in place of the one that was there when the caller looked; false when another was put there meanwhile. */
  private replacePassword(seen: StoredUser, password: string): boolean {
    return this.store.tx(() => {
      const u = this.store.user(seen.sub);
      if (!u || u.password !== seen.password) return false;
      Object.assign(u, { password, status: 'CONFIRMED' as const });
      delete u.passwordUntil;
      delete u.reset;
      delete u.registration;
      this.store.save(u);
      // whatever sign-in began with the password there was does not go on with it
      this.store.endSignIns(u.sub);
      return true;
    });
  }

  // --- counting wrong passwords ------------------------------------------------------------------------------------------

  /** This request's place, as it is kept with an account. */
  private place(sub: string): string {
    return this.keys.codeHash(this.opts.caller?.() ?? '', `place ${sub}`);
  }

  /**
   * Counts a try before it is made, so that a hundred at once are a hundred. Throws `limit` when there are none left; the
   * caller gives it back when the password was right.
   */
  private countTry(email: string): { right: () => void; notMade: () => void; atHome: boolean } {
    const now = this.now();
    const known = this.store.byEmail(email);
    const from = this.opts.caller?.() ?? null;
    const here = `try ${this.keys.codeHash(from ?? '', `try ${email}`)}`;
    const all = `tries ${this.keys.codeHash('', `try ${email}`)}`;
    const atHome = from !== null && known !== undefined && this.store.knowsPlace(known.sub, this.place(known.sub), now - PLACE_KNOWN_MS);
    const n = from === null ? 0 : this.store.count(here, 1, now, now + WRONG_FROM_ONE_PLACE.ms);
    const m = this.store.count(all, 1, now, now + WRONG_FROM_ANYWHERE.ms);
    if (n > WRONG_FROM_ONE_PLACE.max || (m > WRONG_FROM_ANYWHERE.max && !atHome)) {
      this.opts.log?.('password_tries_limit', { scope: n > WRONG_FROM_ONE_PLACE.max ? 'place' : 'all' });
      throw new AuthError('limit');
    }
    const back = (): void => void this.store.count(all, -1, now, now + WRONG_FROM_ANYWHERE.ms);
    return {
      atHome,
      right: () => {
        this.store.forgetCount(here);
        back();
      },
      // nobody looked at the password: it was not wrong
      notMade: () => {
        if (from !== null) this.store.count(here, -1, now, now + WRONG_FROM_ONE_PLACE.ms);
        back();
      },
    };
  }

  /** Whether this is the user's password now. A right one that is stored at an older cost is stored anew. `shown`: whoever asks has shown a session, or a registration of theirs. */
  private async passwordIs(email: string, seen: StoredUser | undefined, password: string, shown = false): Promise<boolean> {
    const count = this.countTry(email);
    const { ok, stale } = await this.hasher.check(password, seen?.password, { place: this.opts.caller?.() ?? undefined, ahead: shown || count.atHome }).catch((e: unknown) => {
      count.notMade();
      throw e;
    });
    const u = seen && this.store.user(seen.sub);
    if (!ok || !u || u.password !== seen.password || !u.enabled || (u.passwordUntil ?? Infinity) <= this.now()) return false;
    count.right();
    if (stale) {
      const again = await this.hasher.hash(password);
      this.store.tx(() => {
        const now = this.store.user(u.sub);
        if (now?.password === u.password) this.store.save({ ...now, password: again });
      });
    }
    return true;
  }

  // --- the second factor --------------------------------------------------------------------------------------------------

  private get emails(): boolean {
    return this.opts.emailCodes !== false;
  }

  private emailOnly(u: StoredUser): void {
    if (this.emailRefused()) throw new AuthError('no_factor');
    u.mfa = ['email'];
    u.preferred = 'email';
  }

  /** Emailed codes, where they can be sent, for a user without a second factor. */
  private emailByDefault(u: StoredUser): void {
    if (!u.mfa.length && this.emails) this.emailOnly(u);
  }

  private dropFactors(u: StoredUser): void {
    u.mfa = [];
    delete u.preferred;
    delete u.totpSecret;
    delete u.lastTotpStep;
    delete u.newApp;
    this.emailByDefault(u);
  }

  private async post(kind: CodeKind, email: string, code: string): Promise<void> {
    await this.opts.send?.(kind, email, code);
  }

  /** Mail nobody waits for: its failure is a name in the log. */
  private postLater(kind: CodeKind, email: string, code: string): void {
    this.post(kind, email, code).catch((e: unknown) => this.opts.log?.('code_not_sent', { kind, name: e instanceof Error ? e.name : 'unknown' }));
  }

  /** Opens the next step of a sign-in. Every step has a handle of its own, good for one answer. */
  private step(sub: string, step: PendingSignIn['step'], extra: Partial<StoredSignIn> = {}): string {
    const session = randomBytes(24).toString('base64url');
    this.store.putSignIn(sha256(session), { sub, step, until: this.now() + (this.opts.signInTtl ?? SIGNIN_MAX_AGE) * 1000, ...extra });
    return session;
  }

  /** The sign-in behind a pending step, with its user; `expired` when it is gone, too old or at another step. */
  private open(pending: PendingSignIn, steps: PendingSignIn['step'][]): { hash: string; s: StoredSignIn; u: StoredUser } {
    const hash = sha256(pending.session);
    const s = this.store.signIn(hash);
    const u = s && this.store.user(s.sub);
    if (!s || !u || s.until <= this.now() || !u.enabled) {
      this.store.endSignIn(hash);
      throw new AuthError('expired');
    }
    if (!steps.includes(s.step)) throw new AuthError('expired');
    return { hash, s, u };
  }

  /** What a correct password leads to. */
  private async challenge(sub: string): Promise<PendingSignIn> {
    const u = this.change(sub, (x) => this.emailByDefault(x));
    const base = { username: u.sub };
    if (!u.mfa.length) return { ...base, step: 'setup', session: this.step(sub, 'setup'), factors: ['totp'], via: this.opts.firstSignIn === 'tokens' ? 'token' : 'session' };
    const only = u.preferred ?? (u.mfa.length === 1 ? u.mfa[0] : undefined);
    if (only === 'totp') return { ...base, step: 'totp', session: this.step(sub, 'totp'), factors: ['totp'] };
    if (only === 'email') return this.emailStep(u);
    return { ...base, step: 'choose', session: this.step(sub, 'choose'), factors: ['totp', 'email'] };
  }

  /** Sends a code, and waits for it to be on its way: whoever gets here has shown the password, and is told when it could not be sent. */
  private async emailStep(u: StoredUser): Promise<PendingSignIn> {
    const code = digits(6);
    const session = this.step(u.sub, 'email', { code: this.keys.codeHash(code, `signin ${u.sub}`) });
    try {
      await this.post('signin', u.email, code);
    } catch (e) {
      this.store.endSignIn(sha256(session));
      this.opts.log?.('code_not_sent', { kind: 'signin', name: e instanceof Error ? e.name : 'unknown' });
      throw new AuthError('no_factor');
    }
    const [name, domain] = u.email.split('@');
    return { username: u.sub, step: 'email', session, factors: ['email'], sentTo: `${name[0]}***@${domain[0]}***` };
  }

  /** Whether this is the code of this moment or of a neighbouring one (clocks differ), and not one that was used. Marks it used on `u`, which the caller saves. */
  private totpOk(u: StoredUser, secret: string, code: string): boolean {
    const now = totpStep(this.now());
    for (const step of [now, now - 1, now + 1]) {
      if (!same(totpAt(secret, step), String(code))) continue;
      if (u.lastTotpStep !== undefined && step <= u.lastTotpStep && secret === u.totpSecret) return false;
      u.lastTotpStep = step;
      return true;
    }
    return false;
  }

  /** One wrong answer more for a sign-in, which ends when there are too many. */
  private wrong(hash: string, s: StoredSignIn): void {
    const wrong = (s.wrong ?? 0) + 1;
    if (wrong >= SIGNIN_TRIES) this.store.endSignIn(hash);
    else this.store.putSignIn(hash, { ...s, wrong });
  }

  // --- AuthProvider ---------------------------------------------------------------------------------------------------------

  async createUser(input: NewUserInput, maySend?: () => Promise<boolean>): Promise<CreateUserResult> {
    const email = input.email.toLowerCase();
    const code = registrationCode();
    // (made first, and in every case: an address that is taken takes as long as one that is free)
    const password = await this.hasher.hash(code);
    const there = (): CreateUserResult | null => {
      const u = this.store.byEmail(email);
      return !u ? null : u.status === 'CONFIRMED' ? { outcome: 'exists' } : { outcome: 'pending', sub: u.sub };
    };
    const before = there();
    if (before) return before;
    if (maySend && !(await maySend())) return { outcome: 'held' };
    const u: StoredUser = { ...this.newUser(input, password), passwordUntil: this.now() + TEMPORARY_MS, registration: true };
    if (!this.store.save(u)) return there() ?? { outcome: 'exists' };
    if (this.opts.handOver) return { outcome: 'created', sub: u.sub, code };
    this.postLater('confirm', email, code);
    return { outcome: 'created', sub: u.sub };
  }

  async createInvited(input: NewUserInput, password: string): Promise<CreateUserResult> {
    if (this.store.byEmail(input.email.toLowerCase())) return { outcome: 'exists' };
    if (!passwordOk(password)) throw new AuthError('password');
    const u = { ...this.newUser(input, await this.hasher.hash(password)), status: 'CONFIRMED' as const };
    this.emailByDefault(u);
    return this.store.save(u) ? { outcome: 'created', sub: u.sub } : { outcome: 'exists' };
  }

  async setPassword(sub: string, password: string): Promise<void> {
    if (!this.store.user(sub)) throw new AuthError('invalid');
    if (!passwordOk(password)) throw new AuthError('password');
    const hash = await this.hasher.hash(password);
    this.change(sub, (u) => {
      Object.assign(u, { password: hash, status: 'CONFIRMED' as const });
      delete u.passwordUntil;
      delete u.reset;
      delete u.registration;
      this.store.endSignIns(u.sub);
    });
  }

  async confirm(email: string, code: string, password: string): Promise<void> {
    const u = this.store.byEmail(email.toLowerCase());
    const waits = u?.registration && u.status === 'FORCE_CHANGE_PASSWORD' ? u : undefined;
    if (!(await this.passwordIs(email.toLowerCase(), waits, code, true)) || !waits) throw new AuthError('code');
    if (!passwordOk(password)) throw new AuthError('password');
    const seen = this.store.user(waits.sub);
    if (!seen || !this.replacePassword(seen, await this.hasher.hash(password))) throw new AuthError('code');
    if (!this.emailRefused()) this.change(waits.sub, (x) => this.emailByDefault(x));
  }

  async resend(email: string, sub?: string): Promise<string | void> {
    const u = this.store.byEmail(email.toLowerCase());
    if (!u?.registration || (sub !== undefined && u.sub !== sub)) return;
    const code = registrationCode();
    const password = await this.hasher.hash(code);
    let renewed = false;
    this.change(u.sub, (x) => {
      // (as it was when the hash was begun: nobody has finished it, and no operator has lent it a password)
      renewed = x.registration === true && x.password === u.password;
      if (renewed) Object.assign(x, { password, passwordUntil: this.now() + TEMPORARY_MS });
    });
    if (!renewed) return;
    if (this.opts.handOver) return code;
    this.postLater('confirm', u.email, code);
  }

  async deleteUser(sub: string): Promise<void> {
    this.store.tx(() => this.store.remove(sub));
  }

  async login(email: string, password: string): Promise<PendingSignIn> {
    const u = this.store.byEmail(email.toLowerCase());
    if (!(await this.passwordIs(email.toLowerCase(), u, password)) || !u) throw new AuthError('invalid');
    // a temporary password (emailed, or handed over by whoever made the user) leads to choosing a new one, never further
    if (this.store.user(u.sub)?.status === 'FORCE_CHANGE_PASSWORD') return { username: u.sub, step: 'password', session: this.step(u.sub, 'password'), factors: [] };
    return this.challenge(u.sub);
  }

  async newPassword(pending: PendingSignIn, password: string): Promise<PendingSignIn> {
    const { u: seen } = this.open(pending, ['password']);
    if (!passwordOk(password)) throw new AuthError('password');
    const hash = await this.hasher.hash(password);
    // (once more: of two answers at once one goes on)
    const { hash: handle, u } = this.open(pending, ['password']);
    this.store.endSignIn(handle);
    if (u.password !== seen.password || !this.replacePassword(seen, hash)) throw new AuthError('expired');
    return this.challenge(u.sub);
  }

  async markEmailVerified(_sub: string): Promise<void> {
    // nothing here depends on the flag
  }

  async answerCode(pending: PendingSignIn, code: string): Promise<AuthTokens | PendingSignIn> {
    const { hash, s, u } = this.open(pending, ['totp', 'email']);
    const tokens = this.store.tx(() => {
      const ok = s.step === 'totp' ? u.totpSecret !== undefined && this.totpOk(u, u.totpSecret, code) : same(s.code, this.keys.codeHash(String(code), `signin ${u.sub}`));
      if (!ok) {
        this.wrong(hash, s);
        return null;
      }
      this.store.endSignIn(hash);
      this.store.save(u);
      return this.tokens(u);
    });
    if (!tokens) throw new AuthError('code'); // the same step may be tried again
    return tokens;
  }

  async chooseFactor(pending: PendingSignIn, factor: MfaFactor): Promise<PendingSignIn> {
    const { hash, u } = this.open(pending, ['choose']);
    if (!u.mfa.includes(factor)) throw new AuthError('expired');
    this.store.endSignIn(hash);
    return factor === 'email' ? this.emailStep(u) : { username: u.sub, step: 'totp', session: this.step(u.sub, 'totp'), factors: ['totp'] };
  }

  async beginTotp(pending: PendingSignIn): Promise<{ secret: string; pending: PendingSignIn }> {
    const { hash, u } = this.open(pending, ['setup']);
    this.store.endSignIn(hash);
    // set up since, by whoever was quicker: this sign-in began when there was nothing to ask for, and is not to replace it
    if (u.mfa.length) throw new AuthError('expired');
    const secret = base32Encode(randomBytes(20));
    return { secret, pending: { ...pending, session: this.step(u.sub, 'setup', { secret }) } };
  }

  async finishTotp(pending: PendingSignIn, code: string): Promise<AuthTokens | PendingSignIn | 'again'> {
    const { hash, s, u } = this.open(pending, ['setup']);
    const { secret } = s;
    if (!secret || u.mfa.length) throw new AuthError('expired');
    const done = this.store.tx(() => {
      if (!this.totpOk(u, secret, code)) {
        this.wrong(hash, s);
        return null;
      }
      this.store.endSignIn(hash);
      Object.assign(u, { totpSecret: secret, mfa: ['totp'] as MfaFactor[], preferred: 'totp' as const });
      this.store.save(u);
      this.store.endSignIns(u.sub);
      return pending.via === 'token' ? 'again' : this.tokens(u);
    });
    if (!done) throw new AuthError('code');
    return done;
  }

  /** The user of an open session, who has to be the one the caller names. */
  private ofSession(sub: string, refreshToken: string): StoredUser {
    const u = this.sessionOf(refreshToken)?.u;
    if (!u || u.sub !== sub) throw new AuthError('invalid');
    return u;
  }

  private sessionOf(refreshToken: string): { u: StoredUser; authTime: number } | null {
    const s = this.store.session(sha256(refreshToken));
    if (!s || (s.authTime + REFRESH_MAX_AGE) * 1000 <= this.now()) return null;
    const u = this.store.user(s.sub);
    return u?.enabled ? { u, authTime: s.authTime } : null;
  }

  async beginApp(sub: string, refreshToken: string): Promise<{ secret: string }> {
    const secret = base32Encode(randomBytes(20));
    this.change(this.ofSession(sub, refreshToken).sub, (u) => { u.newApp = { secret, until: this.now() + NEW_APP_MS }; });
    return { secret };
  }

  async finishApp(sub: string, refreshToken: string, code: string, opts: { emailBackup: boolean }): Promise<void> {
    const { sub: whose } = this.ofSession(sub, refreshToken);
    let ok = false;
    this.change(whose, (u) => {
      const app = u.newApp;
      ok = app !== undefined && app.until > this.now() && this.totpOk(u, app.secret, code);
      if (!ok || !app) return;
      delete u.newApp;
      u.totpSecret = app.secret;
      u.mfa = opts.emailBackup && this.emails ? ['totp', 'email'] : ['totp'];
      if (u.mfa.length === 1) u.preferred = 'totp';
      else delete u.preferred;
      this.store.endSignIns(u.sub);
    });
    if (!ok) throw new AuthError('code');
  }

  async checkPassword(sub: string, refreshToken: string, password: string): Promise<boolean> {
    const u = this.ofSession(sub, refreshToken);
    return this.passwordIs(u.email, u, password, true);
  }

  async useEmailCodes(sub: string): Promise<void> {
    this.change(sub, (u) => {
      this.emailOnly(u);
      delete u.totpSecret;
      delete u.lastTotpStep;
      delete u.newApp;
      this.store.endSignIns(u.sub);
    });
  }

  async hasUser(email: string): Promise<boolean> {
    return this.store.byEmail(email.toLowerCase()) !== undefined;
  }

  async setEmail(sub: string, email: string): Promise<void> {
    this.store.tx(() => {
      const u = this.store.user(sub);
      if (!u) throw new AuthError('invalid');
      // (a code for a new password that went to the address there was is good no more)
      delete u.reset;
      if (!this.store.save({ ...u, email: email.toLowerCase() })) throw new AuthError('taken');
    });
  }

  async changePassword(sub: string, refreshToken: string, current: string, password: string): Promise<void> {
    const u = this.ofSession(sub, refreshToken);
    if (!(await this.passwordIs(u.email, u, current, true))) throw new AuthError('invalid');
    await this.setPassword(u.sub, password);
  }

  async factorsOf(sub: string): Promise<MfaFactor[]> {
    const u = this.store.user(sub);
    return (['totp', 'email'] as MfaFactor[]).filter((f) => u?.mfa.includes(f));
  }

  async resetMfa(sub: string): Promise<void> {
    this.store.tx(() => {
      const u = this.store.user(sub);
      if (!u) throw new AuthError('invalid');
      this.dropFactors(u);
      this.store.save(u);
      this.store.endAll(sub);
    });
  }

  async refresh(refreshToken: string): Promise<AuthTokens> {
    const held = this.sessionOf(refreshToken);
    if (!held || held.u.status !== 'CONFIRMED') throw new AuthError('invalid');
    return { idToken: this.idToken(held.u, held.authTime), expiresIn: this.opts.idTokenTtl ?? 3600 };
  }

  async revoke(refreshToken: string): Promise<void> {
    this.store.endSession(sha256(refreshToken));
  }

  async forgot(email: string): Promise<void> {
    // the same work for an address nobody has; only the mail itself differs, and nobody waits for that
    const code = digits(8);
    const u = this.store.byEmail(email.toLowerCase());
    const hash = this.keys.codeHash(code, `reset ${u?.sub ?? ''}`);
    // never to a mailbox that is also this member's second factor
    // (nor to one that is about to be: where codes are emailed, that is what the next sign-in of somebody without a second step asks for)
    if (u?.status !== 'CONFIRMED' || !u.enabled || u.mfa.includes('email') || (!u.mfa.length && this.emails)) return;
    this.change(u.sub, (x) => { x.reset = { hash, until: this.now() + RESET_MS, wrong: 0 }; });
    this.postLater('reset', u.email, code);
  }

  async reset(email: string, code: string, password: string): Promise<void> {
    const u = this.store.byEmail(email.toLowerCase());
    const given = this.keys.codeHash(String(code), `reset ${u?.sub ?? ''}`);
    const live = u?.reset && u.reset.until > this.now() && u.reset.wrong < RESET_TRIES;
    if (!same(u?.reset?.hash, given) || !live || !u) {
      if (u?.reset) this.change(u.sub, (x) => { if (x.reset) x.reset.wrong++; });
      throw new AuthError('code');
    }
    if (!passwordOk(password)) throw new AuthError('password');
    // (used up before the hash is made: of two at once one goes on)
    this.change(u.sub, (x) => { delete x.reset; });
    if (!this.replacePassword(u, await this.hasher.hash(password))) throw new AuthError('code');
    // sessions that are open stay open
  }

  async signOutEverywhere(sub: string): Promise<void> {
    this.store.endAll(sub);
  }

  async getUser(sub: string): Promise<AuthUser | null> {
    const u = this.store.user(sub);
    return u ? this.view(u) : null;
  }

  async updateUser(sub: string, attrs: { givenName?: string; familyName?: string; birthSurname?: string }): Promise<void> {
    this.change(sub, (u) => {
      if (attrs.givenName !== undefined) u.givenName = attrs.givenName;
      if (attrs.familyName !== undefined) u.familyName = attrs.familyName;
      if (attrs.birthSurname !== undefined) u.birthSurname = attrs.birthSurname;
    });
  }

  async listUsers(opts?: { limit?: number }): Promise<AuthUser[]> {
    return this.store.users(Math.min(2000, Math.max(1, opts?.limit ?? 500))).map((u) => this.view(u));
  }

  async setAdmin(sub: string, isAdmin: boolean): Promise<void> {
    this.change(sub, (u) => { u.admin = isAdmin; });
  }

  async setDisabled(sub: string, disabled: boolean): Promise<void> {
    this.store.tx(() => {
      this.change(sub, (u) => { u.enabled = !disabled; });
      if (disabled) this.store.endAll(sub);
    });
  }
}
