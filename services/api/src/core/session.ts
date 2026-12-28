/**
 * Browser sessions: the two cookies, the CSRF rule, and turning a request into a user.
 *
 *   fh_id  Cognito ID token   HttpOnly; Secure; SameSite=Lax;    Path=/;         Max-Age=3600
 *   fh_rt  refresh token      HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=31536000
 *
 * Both are set only when a sign-in has passed its second factor. Between the password and that
 * moment the browser holds one more cookie, which is nothing but a random handle to the pending
 * sign-in kept in the table (routes/auth.ts):
 *
 *   fh_mfa pending sign-in    HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=900
 *
 * `Secure` is dropped only by the local dev server (plain http://localhost).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { HttpReq } from '../http';
import type { AuthTokens, IdClaims, IdTokenVerifier, KV, KVItem } from '../ports';
import { AuthError, TokenExpiredError, TokenInvalidError } from '../ports';
import type { Profile, ProfileService } from './profile';
import { identitySettled, linkStatusOf, setupShown } from './profile';
import type { SessionUser } from './types';

export const ID_COOKIE = 'fh_id';
export const REFRESH_COOKIE = 'fh_rt';
/** Binds an email confirmation to the browser that registered (see routes/auth.ts). */
export const REGISTRATION_COOKIE = 'fh_reg';
/** The handle of a sign-in that is waiting for its second factor. Never a session. */
export const SIGNIN_COOKIE = 'fh_mfa';
export const ADMINS_GROUP = 'admins';

export const ID_MAX_AGE = 3600;
/** A year: a relative who comes back every few months is still signed in. The pool's refresh token lasts as long (infra/lib/auth.ts). */
export const REFRESH_MAX_AGE = 365 * 24 * 3600;
export const REGISTRATION_MAX_AGE = 24 * 3600;
/** As long as Cognito keeps a sign-in open between its steps (the app client's 15 minutes). */
export const SIGNIN_MAX_AGE = 15 * 60;

// ---------------------------------------------------------------------------------------------
// cookies
// ---------------------------------------------------------------------------------------------

export interface CookieOptions {
  path: string;
  maxAge: number;
  sameSite: 'Lax' | 'Strict';
  secure: boolean;
}

/** Builds one `Set-Cookie` value. Always HttpOnly. Refuses values that could break out of the header. */
export function buildCookie(name: string, value: string, opts: CookieOptions): string {
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error('bad cookie name');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020;,"\\\u007f]/.test(value)) throw new Error('bad cookie value');
  let c = `${name}=${value}; HttpOnly`;
  if (opts.secure) c += '; Secure';
  c += `; SameSite=${opts.sameSite}; Path=${opts.path}; Max-Age=${Math.max(0, Math.trunc(opts.maxAge))}`;
  return c;
}

export function idCookie(idToken: string, secure: boolean): string {
  return buildCookie(ID_COOKIE, idToken, { path: '/', maxAge: ID_MAX_AGE, sameSite: 'Lax', secure });
}

export function refreshCookie(refreshToken: string, secure: boolean): string {
  return buildCookie(REFRESH_COOKIE, refreshToken, { path: '/api/auth', maxAge: REFRESH_MAX_AGE, sameSite: 'Strict', secure });
}

export function registrationCookie(nonce: string, secure: boolean): string {
  return buildCookie(REGISTRATION_COOKIE, nonce, { path: '/api/auth', maxAge: REGISTRATION_MAX_AGE, sameSite: 'Strict', secure });
}

export function clearRegistrationCookie(secure: boolean): string {
  return buildCookie(REGISTRATION_COOKIE, '', { path: '/api/auth', maxAge: 0, sameSite: 'Strict', secure });
}

export function signInCookie(handle: string, secure: boolean): string {
  return buildCookie(SIGNIN_COOKIE, handle, { path: '/api/auth', maxAge: SIGNIN_MAX_AGE, sameSite: 'Strict', secure });
}

export function clearSignInCookie(secure: boolean): string {
  return buildCookie(SIGNIN_COOKIE, '', { path: '/api/auth', maxAge: 0, sameSite: 'Strict', secure });
}

/** The cookies to set once a sign-in is complete (password and second factor), or after a refresh. */
export function sessionCookies(tokens: AuthTokens, secure: boolean): string[] {
  const out = [idCookie(tokens.idToken, secure)];
  if (tokens.refreshToken) out.push(refreshCookie(tokens.refreshToken, secure));
  return out;
}

/**
 * Sent with whatever ends a session in a browser: it throws away its copies of the site's answers (the people list is
 * kept there to be asked about by its ETag, and the addresses of pictures for an hour), which anyone at the same
 * computer could read afterwards. Not "storage" or "cookies": a registration that waits for its code and an invite code
 * being entered are kept there, the app itself takes away what it wrote (web/src/kept-keys.ts), and the session's
 * cookies are cleared by name. It reaches this address only: pictures come from the storage bucket's own.
 */
export const FORGET_COPIES = { 'clear-site-data': '"cache"' } as const;

/** The cookies that end a session in the browser. */
export function clearSessionCookies(secure: boolean): string[] {
  return [
    buildCookie(ID_COOKIE, '', { path: '/', maxAge: 0, sameSite: 'Lax', secure }),
    buildCookie(REFRESH_COOKIE, '', { path: '/api/auth', maxAge: 0, sameSite: 'Strict', secure }),
  ];
}

// ---------------------------------------------------------------------------------------------
// CSRF
// ---------------------------------------------------------------------------------------------

const SAFE_METHODS = new Set(['GET', 'HEAD']);

/**
 * The rule for cookie-authenticated routes: every request that is not a GET/HEAD must carry
 * `X-FH: 1` (a header a cross-site form cannot send) and, when the browser sent `Origin`, it must
 * be the site's own origin. A browser-reported cross-site fetch is refused as well.
 */
export function csrfOk(req: HttpReq, allowedOrigins: readonly string[]): boolean {
  if (SAFE_METHODS.has(req.method)) return true;
  if (req.headers['x-fh'] !== '1') return false;
  const origin = req.headers['origin'];
  if (origin !== undefined && !allowedOrigins.includes(origin)) return false;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  return true;
}

// ---------------------------------------------------------------------------------------------
// signed out everywhere
// ---------------------------------------------------------------------------------------------

/** An ID token lives an hour; a mark that refuses older ones is kept a little longer. */
const SIGNED_OUT_TTL = 2 * 3600;
/**
 * How far ahead of now the mark is written, in seconds. `iat` counts whole seconds and is read off the identity
 * provider's clock: a token issued in this very second, or just before by a clock two seconds ahead, is refused too.
 */
export const ENDED_MARGIN = 3;
/** For this long after a mark the account row is read again at every request: longer than a warm function trusts the one it holds (core/profile.ts). */
const ROW_STALE_SEC = 40;
const signedOutKey = (sub: string) => `SIGNEDOUT#${sub}`;
const letInKey = (idToken: string) => `LETIN#${createHash('sha256').update(idToken, 'utf8').digest('hex')}`;

/** `before`: tokens issued earlier (seconds) are refused. `mark` tells two marks of the same second apart. */
interface EndedMark {
  before: number;
  mark: string;
}

/**
 * Refuses every ID token of an account issued up to now: when its holder signs out everywhere, and when an
 * administrator changes what it may do (role, person, two-factor sign-in, disabled, removed). The mark is in the
 * key-value store and read with a consistent read on every request, not in the account row, which each warm
 * function trusts for half a minute: it has to hold everywhere at once. Whoever may still sign in is not kept out
 * by the margin: see `begin` below.
 */
export async function endIdTokens(kv: KV, sub: string, nowMs: number): Promise<void> {
  const now = Math.floor(nowMs / 1000);
  await kv.put({ pk: signedOutKey(sub), sk: 'META', type: 'signed-out', before: now + ENDED_MARGIN, mark: randomBytes(9).toString('base64url'), ttl: now + SIGNED_OUT_TTL });
}

async function endedMark(kv: KV, sub: string): Promise<EndedMark | null> {
  const m = await kv.get<KVItem & Partial<EndedMark>>(signedOutKey(sub), 'META');
  return typeof m?.before === 'number' ? { before: m.before, mark: m.mark ?? '' } : null;
}

// ---------------------------------------------------------------------------------------------
// every session but one
// ---------------------------------------------------------------------------------------------

/**
 * The identity provider ends all sessions of an account or none. After a change of address the browser it was made in
 * goes on and every other ends: from then on a refresh token is good only if it is that browser's or came with a sign-in
 * since. Both are kept by their hash for as long as a refresh token can live; a second change starts the list anew (`gen`).
 */
const keptKey = (sub: string) => `SESSIONSKEPT#${sub}`;
const tokenKey = (refreshToken: string) => `RT#${createHash('sha256').update(refreshToken, 'utf8').digest('hex')}`;
const generation = async (kv: KV, sub: string): Promise<string | undefined> => (await kv.get<KVItem & { gen?: string }>(keptKey(sub), 'META'))?.gen;
const keep = (kv: KV, sub: string, refreshToken: string, gen: string, nowMs: number) => kv.put({ pk: keptKey(sub), sk: tokenKey(refreshToken), type: 'session-kept', gen, ttl: Math.floor(nowMs / 1000) + REFRESH_MAX_AGE });

export async function keepOnly(kv: KV, sub: string, refreshToken: string, nowMs: number): Promise<void> {
  const gen = randomBytes(9).toString('base64url');
  await keep(kv, sub, refreshToken, gen, nowMs);
  await kv.put({ pk: keptKey(sub), sk: 'META', type: 'sessions-kept', gen, ttl: Math.floor(nowMs / 1000) + REFRESH_MAX_AGE });
}

// ---------------------------------------------------------------------------------------------
// session → user
// ---------------------------------------------------------------------------------------------

export type SessionResult =
  | { ok: true; user: SessionUser; claims: IdClaims }
  /** none: no cookie. expired: refresh and retry. invalid: sign in again. */
  | { ok: false; reason: 'none' | 'expired' | 'invalid' };

/** The second step an account signs in with, for its holder: codes by email from the first one on, with the choice still to be made (`choose`). */
export function secondStepOf(profile: Profile): Pick<SessionUser, 'mfa' | 'choose'> {
  return profile.mfa === 'choosing' ? { mfa: 'email', choose: true } : profile.mfa ? { mfa: profile.mfa } : {};
}

/** Combines verified token claims with the stored profile. The profile wins for editable fields. */
export function userFromClaims(claims: IdClaims, profile: Profile): SessionUser {
  return {
    sub: claims.sub,
    email: claims.email,
    givenName: profile.givenName ?? claims.givenName,
    familyName: profile.familyName ?? claims.familyName,
    birthSurname: profile.birthSurname ?? claims.birthSurname,
    personId: typeof profile.personId === 'string' && profile.personId ? profile.personId : null,
    linkStatus: linkStatusOf(profile),
    ...(profile.status === 'unlinked' ? { unlinked: true } : {}),
    ...secondStepOf(profile),
    ...(profile.exists === true ? { settled: identitySettled(profile), setup: setupShown(profile) } : {}),
    // the admins group of the identity provider is the one source of truth, read from the verified token
    isAdmin: claims.groups.includes(ADMINS_GROUP),
    // only ever true for a connection that was given the right (core/tokens.ts): a browser session is not one
    assistantAdmin: false,
    researchConsent: profile.researchConsent === true,
    researchConsentAt: profile.researchConsentAt ?? null,
  };
}

export interface SessionService {
  /**
   * Looks at the `fh_id` cookie only. Bearer tokens are never accepted here. `fresh`: the account row is read
   * again instead of trusted for half a minute, so that a session ended elsewhere (a password reset, say)
   * cannot leave anything behind, such as a new personal token.
   */
  fromRequest(req: HttpReq, opts?: { fresh?: boolean }): Promise<SessionResult>;
  /**
   * Verifies an ID token and builds the user. Pass `justIssued` for a token that came straight
   * from a login or refresh: it already carries the current groups, so the "refresh after a role
   * change" rule does not apply to it (a disabled account is still refused).
   */
  fromIdToken(idToken: string, opts?: { justIssued?: boolean; fresh?: boolean }): Promise<SessionResult>;
  /**
   * The session of tokens the identity provider has just answered with (a sign-in or a refresh), and the tokens to
   * put in the cookies. `refreshToken` is the one a refresh was made with, where the answer brought none.
   */
  begin(tokens: AuthTokens, refreshToken?: string): Promise<SessionResult & { tokens: AuthTokens }>;
  /**
   * Whether the session of a request that is being served has been ended since it was looked up. For what outlives
   * the session (a personal token, an authorization code): asked once that is stored.
   */
  endedSince(req: HttpReq): Promise<boolean>;
}

export interface SessionDeps {
  verifier: IdTokenVerifier;
  profiles: ProfileService;
  /**
   * Makes the account row of an identity that has none, at a completed sign-in (a user an
   * administrator created directly in the user pool), and makes a waiting account active.
   * Returns false when there was nothing it could do.
   */
  provision?: (claims: IdClaims) => Promise<boolean>;
  /** Where the marks of `endIdTokens` are. Without it (tests) there are none. */
  kv?: KV;
  /** Milliseconds since the epoch. Default `Date.now`. */
  now?: () => number;
  /** Asks the identity provider for a new ID token. */
  renew?: (refreshToken: string) => Promise<AuthTokens>;
  /** The account is no longer an administrator's: takes the administrator right from its assistants. */
  adminRoleGone?: (sub: string) => Promise<void>;
}

export function createSessionService(deps: SessionDeps): SessionService {
  const { kv } = deps;
  const markOf = async (sub: string): Promise<EndedMark | null> => (kv ? endedMark(kv, sub) : null);
  /** Whether a token is one the mark refuses: issued before it, and not let in since (`begin`). */
  const refused = async (claims: IdClaims, idToken: string, mark: EndedMark | null): Promise<boolean> =>
    mark !== null && claims.iat < mark.before && (await kv?.get<KVItem & { mark?: string }>(signedOutKey(claims.sub), letInKey(idToken)))?.mark !== mark.mark;

  const fromIdToken = async (idToken: string, opts?: { justIssued?: boolean; fresh?: boolean }): Promise<SessionResult> => {
    let claims: IdClaims;
    try {
      claims = await deps.verifier.verify(idToken);
    } catch (e) {
      return { ok: false, reason: e instanceof TokenExpiredError ? 'expired' : 'invalid' };
    }
    let [profile, mark] = await Promise.all([deps.profiles.get(claims.sub, { fresh: opts?.fresh }), markOf(claims.sub)]);
    // Ended since this token was issued. After "sign out everywhere" its refresh token is dead too and the browser
    // ends at the sign-in page; after a change of role or person one renewal brings a token that says how things are.
    if (!opts?.justIssued && (await refused(claims, idToken, mark))) return { ok: false, reason: 'expired' };
    // something about the account changed a moment ago: the row this function holds may be from before
    if (mark && !opts?.fresh && (deps.now ?? Date.now)() / 1000 < mark.before + ROW_STALE_SEC) profile = await deps.profiles.get(claims.sub, { fresh: true });
    // An identity without an account row has no access. The row is made at registration; for a user
    // made directly in the user pool it is made here, once, when a sign-in has just completed.
    // (An invited person who came in through the sign-in page with their emailed code, instead of the
    // registration page, is past their code as well: `provision` makes their waiting account active.)
    if ((profile.exists !== true || profile.status === 'pending') && opts?.justIssued && deps.provision && (await deps.provision(claims))) profile = await deps.profiles.get(claims.sub, { fresh: true });
    if (profile.exists !== true || profile.disabled === true || profile.status === 'pending') return { ok: false, reason: 'invalid' };
    // the admins group of the identity provider decides; the account row is kept in step with it (and the
    // rights its assistants were given go with the role, before the row says so: they are not back should the role be)
    const role = claims.groups.includes(ADMINS_GROUP) ? 'admin' : 'member';
    if (opts?.justIssued && profile.role !== role) {
      if (role === 'member') await deps.adminRoleGone?.(claims.sub);
      profile = await deps.profiles.patch(claims.sub, { role });
    }
    // a row stamped before the marks above were used for this
    if (!opts?.justIssued && typeof profile.validAfter === 'number' && claims.iat < profile.validAfter) return { ok: false, reason: 'expired' };
    return { ok: true, user: userFromClaims(claims, profile), claims };
  };
  return {
    fromIdToken,
    /**
     * A token whose `iat` is inside the margin of a mark may have been issued just before it or just after: its time
     * does not say. Asking the provider once more does: a refresh token that was ended is refused, and one that is
     * still good, asked after the mark was read, brings a token that is newer than the mark and says what the account
     * may do now. That one token is let in by name, for this mark only, so nobody waits and no browser goes round in circles.
     */
    async begin(tokens, refreshToken) {
      try {
        const { sub, iat } = await deps.verifier.verify(tokens.idToken);
        const gen = kv ? await generation(kv, sub) : undefined;
        if (kv && gen !== undefined) {
          // a renewal of a session from before all others were ended; a sign-in is a new one
          if (refreshToken !== undefined && (await kv.get<KVItem & { gen?: string }>(keptKey(sub), tokenKey(refreshToken)))?.gen !== gen) return { ok: false, reason: 'invalid', tokens };
          if (tokens.refreshToken) await keep(kv, sub, tokens.refreshToken, gen, (deps.now ?? Date.now)());
        }
        const mark = await markOf(sub);
        if (kv && mark && iat < mark.before) {
          const held = tokens.refreshToken ?? refreshToken;
          if (!held || !deps.renew) return { ok: false, reason: 'expired', tokens };
          tokens = { ...tokens, ...(await deps.renew(held)) };
          const renewed = await deps.verifier.verify(tokens.idToken);
          if (renewed.iat < mark.before) await kv.put({ pk: signedOutKey(sub), sk: letInKey(tokens.idToken), type: 'let-in', mark: mark.mark, ttl: renewed.exp });
        }
      } catch (e) {
        if (e instanceof AuthError && e.code === 'limit') throw e;
        if (e instanceof AuthError || e instanceof TokenExpiredError || e instanceof TokenInvalidError) return { ok: false, reason: 'invalid', tokens };
        throw e;
      }
      return { ...(await fromIdToken(tokens.idToken, { justIssued: true })), tokens };
    },
    async endedSince(req) {
      const idToken = req.cookies[ID_COOKIE] ?? '';
      const claims = await deps.verifier.verify(idToken).catch(() => null);
      // (a token that ran out while the request was served was good when it began)
      return claims !== null && refused(claims, idToken, await markOf(claims.sub));
    },
    async fromRequest(req, opts) {
      const token = req.cookies[ID_COOKIE];
      if (!token) return { ok: false, reason: 'none' };
      if (token.length > 8192) return { ok: false, reason: 'invalid' };
      return fromIdToken(token, opts);
    },
  };
}
