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
import type { HttpReq } from '../http';
import type { AuthTokens, IdClaims, IdTokenVerifier, KV, KVItem } from '../ports';
import { TokenExpiredError } from '../ports';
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
const signedOutKey = (sub: string) => `SIGNEDOUT#${sub}`;

/**
 * Refuses every ID token of an account issued up to now. The mark is in the key-value store and read with
 * a consistent read on every request, not in the account row, which each warm function trusts for half a
 * minute: "sign out everywhere" has to hold everywhere at once.
 */
export async function endIdTokens(kv: KV, sub: string, nowMs: number): Promise<void> {
  const now = Math.floor(nowMs / 1000);
  // `iat` counts whole seconds: one issued in this very second is refused as well
  await kv.put({ pk: signedOutKey(sub), sk: 'META', type: 'signed-out', before: now + 1, ttl: now + SIGNED_OUT_TTL });
}

/** ID tokens of this account issued before this time (seconds) are refused; 0 when there is no such mark. */
export async function idTokensEndedBefore(kv: KV, sub: string): Promise<number> {
  const mark = await kv.get<KVItem & { before?: number }>(signedOutKey(sub), 'META');
  return typeof mark?.before === 'number' ? mark.before : 0;
}

// ---------------------------------------------------------------------------------------------
// session → user
// ---------------------------------------------------------------------------------------------

export type SessionResult =
  | { ok: true; user: SessionUser; claims: IdClaims }
  /** none: no cookie. expired: refresh and retry. invalid: sign in again. */
  | { ok: false; reason: 'none' | 'expired' | 'invalid' };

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
  /** `idTokensEndedBefore` over the app's store. */
  endedBefore?: (sub: string) => Promise<number>;
  /** The account is no longer an administrator's: takes the administrator right from its assistants. */
  adminRoleGone?: (sub: string) => Promise<void>;
}

export function createSessionService(deps: SessionDeps): SessionService {
  const fromIdToken = async (idToken: string, opts?: { justIssued?: boolean; fresh?: boolean }): Promise<SessionResult> => {
    let claims: IdClaims;
    try {
      claims = await deps.verifier.verify(idToken);
    } catch (e) {
      return { ok: false, reason: e instanceof TokenExpiredError ? 'expired' : 'invalid' };
    }
    let [profile, ended] = await Promise.all([deps.profiles.get(claims.sub, { fresh: opts?.fresh }), opts?.justIssued ? 0 : (deps.endedBefore?.(claims.sub) ?? 0)]);
    // signed out everywhere since this token was issued (its refresh token is dead too: the browser ends at the sign-in page)
    if (claims.iat < ended) return { ok: false, reason: 'expired' };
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
    // A role change stamps `validAfter`; older tokens must be refreshed to pick up the new groups.
    if (!opts?.justIssued && typeof profile.validAfter === 'number' && claims.iat < profile.validAfter) return { ok: false, reason: 'expired' };
    return { ok: true, user: userFromClaims(claims, profile), claims };
  };
  return {
    fromIdToken,
    async fromRequest(req, opts) {
      const token = req.cookies[ID_COOKIE];
      if (!token) return { ok: false, reason: 'none' };
      if (token.length > 8192) return { ok: false, reason: 'invalid' };
      return fromIdToken(token, opts);
    },
  };
}
