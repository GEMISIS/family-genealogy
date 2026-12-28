/**
 * In-process identity provider for tests and the local dev server. It behaves like the Cognito
 * setup the site uses: email sign-in, no self sign-up (users are created by the API, wait with an
 * emailed registration code, and get their password when the code is entered), 1-hour ID tokens,
 * revocable refresh tokens. ID tokens are HS256 JWTs signed with a key that exists only in this process.
 *
 * Two-factor sign-in is required, as in the pool: a password never yields tokens, only the next
 * step (enter the authenticator code, enter the emailed code, choose between them, or set one up).
 * Authenticator codes are real TOTP (core/totp.ts) and a code is refused once it has been used;
 * emailed codes go to `onCode` like the confirmation codes do. Where they can be sent (`emailCodes`) they are the
 * second factor of whoever has none.
 *
 * Not for production: passwords are salted SHA-256 in memory and nothing is persisted.
 */
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { base32Encode, totpAt, totpStep } from '../core/totp';
import type { AuthProvider, AuthTokens, AuthUser, CreateUserResult, IdClaims, IdTokenVerifier, MfaFactor, NewUserInput, PendingSignIn } from '../ports';
import { AuthError, TokenExpiredError, TokenInvalidError } from '../ports';

interface StoredUser {
  sub: string;
  email: string;
  salt: string;
  passwordHash: string;
  givenName: string;
  familyName: string;
  birthSurname: string;
  /** FORCE_CHANGE_PASSWORD: created, waiting for the registration code (no password yet). */
  status: 'FORCE_CHANGE_PASSWORD' | 'CONFIRMED';
  enabled: boolean;
  groups: Set<string>;
  created: string;
  confirmCode?: string;
  resetCode?: string;
  /** `custom:person_id`, as an administrator may set it in the pool. */
  personId?: string;
  /** The enrolled second factors. With two and no `preferred`, sign-in asks which to use. */
  mfa: Set<MfaFactor>;
  preferred?: MfaFactor;
  totpSecret?: string;
  /** The newest TOTP step a code was accepted for: an authenticator code works once. */
  lastTotpStep?: number;
}

/** A sign-in between the password and the second factor. */
interface SignInSession {
  sub: string;
  step: PendingSignIn['step'];
  expires: number;
  emailCode?: string;
  /** setup: the key handed out by `beginTotp`, not yet verified. */
  newSecret?: string;
}

export interface MemoryAuthOptions {
  /** Called with every code that would have been emailed. */
  onCode?: (kind: 'confirm' | 'reset' | 'signin', email: string, code: string) => void;
  /** false: the pool cannot email sign-in codes (no SES yet), so only the authenticator is offered. Default true. */
  emailCodes?: boolean;
  /**
   * `tokens`: behave like a pool that answers a first sign-in with one-time tokens instead of an
   * enrolment challenge (enrolment then ends with "sign in again"). Default `challenge`.
   */
  firstSignIn?: 'challenge' | 'tokens';
  /** Seconds a sign-in may wait for its second factor (default 900, as the app client allows). */
  signInTtl?: number;
  now?: () => number;
  /** ID token lifetime in seconds (default 3600). */
  idTokenTtl?: number;
}

const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');
const passwordPolicyOk = (p: string) => p.length >= 10 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /[0-9]/.test(p);

export class MemoryAuthProvider implements AuthProvider {
  private readonly users = new Map<string, StoredUser>(); // by email
  private readonly refreshTokens = new Map<string, { sub: string; authTime: number }>(); // token → whose, and when they signed in
  private readonly codes = new Map<string, string>(); // latest code "sent" per email
  private readonly signIns = new Map<string, SignInSession>(); // session → sign-in awaiting its second factor
  private readonly secret = randomBytes(32);
  private readonly now: () => number;
  private readonly ttl: number;

  constructor(private readonly opts: MemoryAuthOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.ttl = opts.idTokenTtl ?? 3600;
  }

  // --- test / local helpers -------------------------------------------------------------------

  /** The newest confirmation, reset or sign-in code "emailed" to this address. */
  lastCode(email: string): string | undefined {
    return this.codes.get(email.toLowerCase());
  }

  /**
   * Creates a confirmed user directly (the seeded local admin). `mfa` enrols a second factor as
   * well; without it the first sign-in goes through enrolment.
   */
  seedUser(input: { email: string; password: string; givenName: string; familyName: string; admin?: boolean; mfa?: MfaFactor | 'both' }): AuthUser {
    const email = input.email.toLowerCase();
    const user = this.newUser({ ...input, email });
    user.status = 'CONFIRMED';
    return this.finishSeed(user, input);
  }

  /**
   * A user as an administrator makes one directly in the pool (the console, the CLI,
   * scripts/create-account.ts): waiting with a temporary password (`AdminCreateUser`), or, with
   * `permanent`, already confirmed with that password (`AdminSetUserPassword`). `personId` is the
   * `custom:person_id` attribute, `admin` membership of the admins group.
   */
  adminCreateUser(input: { email: string; temporaryPassword: string; givenName?: string; familyName?: string; admin?: boolean; personId?: string; permanent?: boolean }): AuthUser {
    const email = input.email.toLowerCase();
    const user = this.newUser({ email, password: input.temporaryPassword, givenName: input.givenName ?? '', familyName: input.familyName ?? '' });
    if (input.permanent) user.status = 'CONFIRMED';
    else user.confirmCode = input.temporaryPassword;
    if (input.personId) user.personId = input.personId;
    return this.finishSeed(user, { admin: input.admin });
  }

  /** Tests only: what an administrator changes in the console afterwards. */
  consoleSet(email: string, change: { admin?: boolean; personId?: string | null }): void {
    const u = this.users.get(email.toLowerCase());
    if (!u) throw new Error('no such user');
    if (change.admin === true) u.groups.add('admins');
    if (change.admin === false) u.groups.delete('admins');
    if (change.personId !== undefined) u.personId = change.personId ?? undefined;
  }

  private finishSeed(user: StoredUser, input: { admin?: boolean; mfa?: MfaFactor | 'both' }): AuthUser {
    const email = user.email;
    if (input.admin) user.groups.add('admins');
    if (input.mfa === 'totp' || input.mfa === 'both') {
      user.mfa.add('totp');
      user.totpSecret = base32Encode(randomBytes(20));
    }
    if (input.mfa === 'email' || input.mfa === 'both') user.mfa.add('email');
    if (input.mfa && input.mfa !== 'both') user.preferred = input.mfa;
    this.users.set(email, user);
    return this.view(user);
  }

  /** Tests only: the authenticator key of a user, to compute the code their app would show. */
  totpSecret(email: string): string | undefined {
    return this.users.get(email.toLowerCase())?.totpSecret;
  }

  /** Tests only: the code this user's authenticator app could be signed in with right now (a code works once, so after one use it is the next one). */
  totpCode(email: string): string {
    const u = this.users.get(email.toLowerCase());
    if (!u?.totpSecret) throw new Error('no authenticator');
    const now = totpStep(this.now());
    return totpAt(u.totpSecret, u.lastTotpStep !== undefined && u.lastTotpStep >= now ? u.lastTotpStep + 1 : now);
  }

  /** Tests only: tokens as a completed sign-in hands them out, without going through one. */
  tokensFor(email: string): AuthTokens {
    const u = this.users.get(email.toLowerCase());
    if (!u) throw new Error('no such user');
    return this.tokens(u);
  }

  /** A verifier for the ID tokens this provider issues. */
  verifier(): IdTokenVerifier {
    return {
      verify: async (token: string): Promise<IdClaims> => {
        const parts = token.split('.');
        if (parts.length !== 3) throw new TokenInvalidError();
        const expected = createHmac('sha256', this.secret).update(`${parts[0]}.${parts[1]}`).digest();
        let given: Buffer;
        try {
          given = Buffer.from(parts[2], 'base64url');
        } catch {
          throw new TokenInvalidError();
        }
        if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new TokenInvalidError();
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
        } catch {
          throw new TokenInvalidError();
        }
        if (payload.token_use !== 'id' || payload.iss !== 'memory' || typeof payload.sub !== 'string') throw new TokenInvalidError();
        if (typeof payload.exp !== 'number' || typeof payload.iat !== 'number') throw new TokenInvalidError();
        if (payload.exp <= Math.floor(this.now() / 1000)) throw new TokenExpiredError();
        return {
          sub: payload.sub,
          email: String(payload.email ?? ''),
          givenName: String(payload.given_name ?? ''),
          familyName: String(payload.family_name ?? ''),
          birthSurname: String(payload['custom:birth_surname'] ?? ''),
          groups: Array.isArray(payload['cognito:groups']) ? (payload['cognito:groups'] as unknown[]).map(String) : [],
          iat: payload.iat,
          exp: payload.exp,
          ...(typeof payload.auth_time === 'number' ? { authTime: payload.auth_time } : {}),
        };
      },
    };
  }

  // --- internals ------------------------------------------------------------------------------

  private hash(salt: string, password: string): string {
    return createHash('sha256').update(salt).update(password).digest('hex');
  }

  private newUser(input: { email: string; password: string; givenName: string; familyName: string; birthSurname?: string }): StoredUser {
    const salt = randomBytes(16).toString('hex');
    return {
      sub: randomUUID(),
      email: input.email,
      salt,
      passwordHash: this.hash(salt, input.password),
      givenName: input.givenName,
      familyName: input.familyName,
      birthSurname: input.birthSurname ?? '',
      status: 'FORCE_CHANGE_PASSWORD',
      enabled: true,
      groups: new Set(),
      created: new Date(this.now()).toISOString(),
      mfa: new Set(),
    };
  }

  private view(u: StoredUser): AuthUser {
    return {
      sub: u.sub,
      email: u.email,
      givenName: u.givenName,
      familyName: u.familyName,
      birthSurname: u.birthSurname,
      status: u.status,
      enabled: u.enabled,
      isAdmin: u.groups.has('admins'),
      created: u.created,
      personId: u.personId,
    };
  }

  private bySub(sub: string): StoredUser | undefined {
    for (const u of this.users.values()) if (u.sub === sub) return u;
    return undefined;
  }

  private send(kind: 'confirm' | 'reset' | 'signin', email: string): string {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    this.codes.set(email, code);
    this.opts.onCode?.(kind, email, code);
    return code;
  }

  private idToken(u: StoredUser, authTime: number): string {
    const iat = Math.floor(this.now() / 1000);
    const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = b64(
      JSON.stringify({
        iss: 'memory',
        token_use: 'id',
        jti: randomUUID(), // as in Cognito, two tokens of one second are not the same token
        sub: u.sub,
        email: u.email,
        given_name: u.givenName,
        family_name: u.familyName,
        'custom:birth_surname': u.birthSurname,
        'cognito:groups': [...u.groups],
        iat,
        auth_time: authTime,
        exp: iat + this.ttl,
      }),
    );
    const sig = createHmac('sha256', this.secret).update(`${header}.${payload}`).digest('base64url');
    return `${header}.${payload}.${sig}`;
  }

  private codeMatches(expected: string | undefined, given: string): boolean {
    if (!expected) return false;
    const a = Buffer.from(expected);
    const b = Buffer.from(String(given));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private tokens(u: StoredUser): AuthTokens {
    const refreshToken = randomBytes(32).toString('base64url');
    const authTime = Math.floor(this.now() / 1000);
    this.refreshTokens.set(refreshToken, { sub: u.sub, authTime });
    return { idToken: this.idToken(u, authTime), refreshToken, expiresIn: this.ttl };
  }

  // --- the second factor ------------------------------------------------------------------------

  private emailCodes(): boolean {
    return this.opts.emailCodes !== false;
  }

  /** Opens the next step of a sign-in. Every step has its own single-use session, as in Cognito. */
  private step(u: StoredUser, step: PendingSignIn['step'], extra: Partial<SignInSession> = {}): string {
    const session = randomBytes(24).toString('base64url');
    this.signIns.set(session, { sub: u.sub, step, expires: this.now() + (this.opts.signInTtl ?? 900) * 1000, ...extra });
    return session;
  }

  /** The sign-in behind a pending step, with its user; `expired` when it is gone, too old or at another step. */
  private open(pending: PendingSignIn, steps: PendingSignIn['step'][]): { s: SignInSession; u: StoredUser } {
    const s = this.signIns.get(pending.session);
    const u = s ? this.bySub(s.sub) : undefined;
    if (!s || !u || s.expires <= this.now() || !u.enabled) {
      this.signIns.delete(pending.session);
      throw new AuthError('expired');
    }
    if (!steps.includes(s.step)) throw new AuthError('expired'); // not what this sign-in is waiting for
    return { s, u };
  }

  /** What a correct password leads to for this user. */
  private challenge(u: StoredUser): PendingSignIn {
    const base = { username: u.sub };
    this.emailByDefault(u);
    if (u.mfa.size === 0) return { ...base, step: 'setup', session: this.step(u, 'setup'), factors: ['totp'], via: this.opts.firstSignIn === 'tokens' ? 'token' : 'session' };
    const only = u.preferred ?? (u.mfa.size === 1 ? [...u.mfa][0] : undefined);
    if (only === 'totp') return { ...base, step: 'totp', session: this.step(u, 'totp'), factors: ['totp'] };
    if (only === 'email') return this.emailStep(u);
    return { ...base, step: 'choose', session: this.step(u, 'choose'), factors: ['totp', 'email'] };
  }

  private emailStep(u: StoredUser): PendingSignIn {
    const emailCode = this.send('signin', u.email);
    const [name, domain] = u.email.split('@');
    return { username: u.sub, step: 'email', session: this.step(u, 'email', { emailCode }), factors: ['email'], sentTo: `${name[0]}***@${domain[0]}***` };
  }

  /** True for the code of this step or a neighbouring one (clock drift) that was not used before. */
  private totpOk(u: StoredUser, secret: string, code: string): boolean {
    const now = totpStep(this.now());
    for (const step of [now, now - 1, now + 1]) {
      if (!this.codeMatches(totpAt(secret, step), code)) continue;
      if (u.lastTotpStep !== undefined && step <= u.lastTotpStep && secret === u.totpSecret) return false; // already used
      u.lastTotpStep = step;
      return true;
    }
    return false;
  }

  async signOutEverywhere(sub: string): Promise<void> {
    this.endSessions(sub);
  }

  /** Tests only: the provider will not make codes by email anybody's second factor. */
  refuseEmailFactor = false;

  /** Emailed codes, where they can be sent, for a user without a second factor. */
  private emailByDefault(u: StoredUser): void {
    if (!u.mfa.size && this.emailCodes()) this.emailOnly(u);
  }
  private emailOnly(u: StoredUser): void {
    if (this.refuseEmailFactor) throw new AuthError('no_factor');
    u.mfa = new Set<MfaFactor>(['email']);
    u.preferred = 'email';
  }

  private endSessions(sub: string): void {
    for (const [t, s] of this.refreshTokens) if (s.sub === sub) this.refreshTokens.delete(t);
    for (const [id, s] of this.signIns) if (s.sub === sub) this.signIns.delete(id);
  }

  // --- AuthProvider ---------------------------------------------------------------------------

  async createUser(input: NewUserInput, maySend?: () => Promise<boolean>): Promise<CreateUserResult> {
    const email = input.email.toLowerCase();
    const existing = this.users.get(email);
    if (existing) return existing.status === 'CONFIRMED' ? { outcome: 'exists' } : { outcome: 'pending', sub: existing.sub };
    if (maySend && !(await maySend())) return { outcome: 'held' };
    // no password yet: the one in the record is random and never told to anyone
    const user = this.newUser({ ...input, email, password: randomBytes(24).toString('base64url') });
    user.confirmCode = this.send('confirm', email);
    this.users.set(email, user);
    return { outcome: 'created', sub: user.sub };
  }

  async createInvited(input: NewUserInput, password: string): Promise<CreateUserResult> {
    const email = input.email.toLowerCase();
    if (this.users.has(email)) return { outcome: 'exists' };
    if (!passwordPolicyOk(password)) throw new AuthError('password');
    const user = this.newUser({ ...input, email, password });
    user.status = 'CONFIRMED';
    this.emailByDefault(user);
    this.users.set(email, user);
    return { outcome: 'created', sub: user.sub };
  }

  async setPassword(sub: string, password: string): Promise<void> {
    const u = this.bySub(sub);
    if (!u) throw new AuthError('invalid');
    if (!passwordPolicyOk(password)) throw new AuthError('password');
    u.salt = randomBytes(16).toString('hex');
    u.passwordHash = this.hash(u.salt, password);
    u.status = 'CONFIRMED';
    delete u.confirmCode;
  }

  async confirm(email: string, code: string, password: string): Promise<void> {
    const u = this.users.get(email.toLowerCase());
    if (!u || u.status !== 'FORCE_CHANGE_PASSWORD' || !this.codeMatches(u.confirmCode, code)) throw new AuthError('code');
    if (!passwordPolicyOk(password)) throw new AuthError('password');
    u.salt = randomBytes(16).toString('hex');
    u.passwordHash = this.hash(u.salt, password);
    u.status = 'CONFIRMED';
    delete u.confirmCode;
    if (!this.refuseEmailFactor) this.emailByDefault(u);
  }

  async resend(email: string): Promise<void> {
    const u = this.users.get(email.toLowerCase());
    if (u && u.status === 'FORCE_CHANGE_PASSWORD') u.confirmCode = this.send('confirm', u.email);
  }

  async deleteUser(sub: string): Promise<void> {
    const u = this.bySub(sub);
    if (!u) return;
    this.endSessions(sub);
    this.users.delete(u.email);
  }

  async login(email: string, password: string): Promise<PendingSignIn> {
    const u = this.users.get(email.toLowerCase());
    if (!u || !u.enabled) throw new AuthError('invalid');
    if (u.status === 'FORCE_CHANGE_PASSWORD') {
      // a temporary password (emailed, or handed over by the administrator who made the user)
      // leads to choosing a new one, never further
      if (!this.codeMatches(u.confirmCode, password)) throw new AuthError('invalid');
      return { username: u.sub, step: 'password', session: this.step(u, 'password'), factors: [] };
    }
    if (this.hash(u.salt, password) !== u.passwordHash) throw new AuthError('invalid');
    return this.challenge(u);
  }

  async newPassword(pending: PendingSignIn, password: string): Promise<PendingSignIn> {
    const { u } = this.open(pending, ['password']);
    if (!passwordPolicyOk(password)) throw new AuthError('password');
    this.signIns.delete(pending.session);
    u.salt = randomBytes(16).toString('hex');
    u.passwordHash = this.hash(u.salt, password);
    u.status = 'CONFIRMED';
    delete u.confirmCode;
    return this.challenge(u);
  }

  async markEmailVerified(_sub: string): Promise<void> {
    // nothing here depends on the flag
  }

  async answerCode(pending: PendingSignIn, code: string): Promise<AuthTokens | PendingSignIn> {
    const { s, u } = this.open(pending, ['totp', 'email']);
    const ok = s.step === 'totp' ? u.totpSecret !== undefined && this.totpOk(u, u.totpSecret, code) : this.codeMatches(s.emailCode, code);
    if (!ok) throw new AuthError('code'); // the same step may be tried again
    this.signIns.delete(pending.session);
    return this.tokens(u);
  }

  async chooseFactor(pending: PendingSignIn, factor: MfaFactor): Promise<PendingSignIn> {
    const { u } = this.open(pending, ['choose']);
    if (!u.mfa.has(factor)) throw new AuthError('expired');
    this.signIns.delete(pending.session);
    return factor === 'email' ? this.emailStep(u) : { username: u.sub, step: 'totp', session: this.step(u, 'totp'), factors: ['totp'] };
  }

  async beginTotp(pending: PendingSignIn): Promise<{ secret: string; pending: PendingSignIn }> {
    const { u } = this.open(pending, ['setup']);
    this.signIns.delete(pending.session);
    const secret = base32Encode(randomBytes(20));
    return { secret, pending: { ...pending, session: this.step(u, 'setup', { newSecret: secret }) } };
  }

  async finishTotp(pending: PendingSignIn, code: string): Promise<AuthTokens | PendingSignIn | 'again'> {
    const { s, u } = this.open(pending, ['setup']);
    if (!s.newSecret) throw new AuthError('expired');
    if (!this.totpOk(u, s.newSecret, code)) throw new AuthError('code');
    this.signIns.delete(pending.session);
    u.totpSecret = s.newSecret;
    u.mfa = new Set<MfaFactor>(['totp']);
    u.preferred = 'totp';
    return pending.via === 'token' ? 'again' : this.tokens(u);
  }

  /** The keys handed out by `beginApp`, by user, until a code made with one is seen. */
  private readonly newApps = new Map<string, string>();

  private ofSession(sub: string, refreshToken: string): StoredUser {
    const u = this.bySub(this.refreshTokens.get(refreshToken)?.sub ?? '');
    if (!u || !u.enabled || u.sub !== sub) throw new AuthError('invalid');
    return u;
  }

  async beginApp(sub: string, refreshToken: string): Promise<{ secret: string }> {
    const secret = base32Encode(randomBytes(20));
    this.newApps.set(this.ofSession(sub, refreshToken).sub, secret);
    return { secret };
  }

  async finishApp(sub: string, refreshToken: string, code: string, opts: { emailBackup: boolean }): Promise<void> {
    const u = this.ofSession(sub, refreshToken);
    const secret = this.newApps.get(u.sub);
    if (!secret || !this.totpOk(u, secret, code)) throw new AuthError('code');
    this.newApps.delete(u.sub);
    u.totpSecret = secret;
    u.mfa = new Set<MfaFactor>(opts.emailBackup && this.emailCodes() ? ['totp', 'email'] : ['totp']);
    u.preferred = u.mfa.size === 1 ? 'totp' : undefined;
  }

  async checkPassword(sub: string, refreshToken: string, password: string): Promise<boolean> {
    const u = this.ofSession(sub, refreshToken);
    return this.hash(u.salt, password) === u.passwordHash;
  }

  async useEmailCodes(sub: string): Promise<void> {
    const u = this.bySub(sub);
    if (!u) throw new AuthError('invalid');
    this.emailOnly(u);
    delete u.totpSecret;
    delete u.lastTotpStep;
  }

  async hasUser(email: string): Promise<boolean> {
    return this.users.has(email.toLowerCase());
  }

  async setEmail(sub: string, email: string): Promise<void> {
    const u = this.bySub(sub);
    if (!u) throw new AuthError('invalid');
    if (this.users.has(email)) throw new AuthError('taken');
    this.users.delete(u.email);
    u.email = email;
    this.users.set(email, u);
  }

  async changePassword(sub: string, refreshToken: string, current: string, password: string): Promise<void> {
    const u = this.ofSession(sub, refreshToken);
    if (this.hash(u.salt, current) !== u.passwordHash) throw new AuthError('invalid');
    await this.setPassword(u.sub, password);
  }

  async factorsOf(sub: string): Promise<MfaFactor[]> {
    const u = this.bySub(sub);
    return u ? (['totp', 'email'] as MfaFactor[]).filter((f) => u.mfa.has(f)) : [];
  }

  async resetMfa(sub: string): Promise<void> {
    const u = this.bySub(sub);
    if (!u) throw new AuthError('invalid');
    if (this.emailCodes() && this.refuseEmailFactor) throw new AuthError('no_factor');
    u.mfa = new Set();
    delete u.preferred;
    delete u.totpSecret;
    delete u.lastTotpStep;
    this.emailByDefault(u);
    this.endSessions(sub);
  }

  async refresh(refreshToken: string): Promise<AuthTokens> {
    const held = this.refreshTokens.get(refreshToken);
    const u = held ? this.bySub(held.sub) : undefined;
    if (!held || !u || !u.enabled || u.status !== 'CONFIRMED') throw new AuthError('invalid');
    return { idToken: this.idToken(u, held.authTime), expiresIn: this.ttl };
  }

  async revoke(refreshToken: string): Promise<void> {
    this.refreshTokens.delete(refreshToken);
  }

  async forgot(email: string): Promise<void> {
    const u = this.users.get(email.toLowerCase());
    // never to a mailbox that is also this member's second factor
    if (u && u.status === 'CONFIRMED' && u.enabled && !u.mfa.has('email')) u.resetCode = this.send('reset', u.email);
  }

  async reset(email: string, code: string, password: string): Promise<void> {
    const u = this.users.get(email.toLowerCase());
    if (!u || !this.codeMatches(u.resetCode, code)) throw new AuthError('code');
    if (!passwordPolicyOk(password)) throw new AuthError('password');
    u.salt = randomBytes(16).toString('hex');
    u.passwordHash = this.hash(u.salt, password);
    delete u.resetCode;
    // as in Cognito, sessions that are open stay open
  }

  async getUser(sub: string): Promise<AuthUser | null> {
    const u = this.bySub(sub);
    return u ? this.view(u) : null;
  }

  async updateUser(sub: string, attrs: { givenName?: string; familyName?: string; birthSurname?: string }): Promise<void> {
    const u = this.bySub(sub);
    if (!u) throw new AuthError('invalid');
    if (attrs.givenName !== undefined) u.givenName = attrs.givenName;
    if (attrs.familyName !== undefined) u.familyName = attrs.familyName;
    if (attrs.birthSurname !== undefined) u.birthSurname = attrs.birthSurname;
  }

  async listUsers(opts?: { limit?: number }): Promise<AuthUser[]> {
    return [...this.users.values()].slice(0, opts?.limit ?? 500).map((u) => this.view(u));
  }

  async setAdmin(sub: string, isAdmin: boolean): Promise<void> {
    const u = this.bySub(sub);
    if (!u) throw new AuthError('invalid');
    if (isAdmin) u.groups.add('admins');
    else u.groups.delete('admins');
  }

  async setDisabled(sub: string, disabled: boolean): Promise<void> {
    const u = this.bySub(sub);
    if (!u) throw new AuthError('invalid');
    u.enabled = !disabled;
    if (disabled) this.endSessions(sub);
  }
}
