/**
 * Cognito implementation of AuthProvider and IdTokenVerifier.
 *
 * The browser never talks to Cognito. Sign-in and refresh use AdminInitiateAuth with IAM
 * (ADMIN_USER_PASSWORD_AUTH / REFRESH_TOKEN_AUTH); password reset and token revocation are Cognito's
 * unauthenticated client APIs.
 *
 * The app client has a secret, so that a member cannot take their own refresh token to Cognito's public
 * API and change their address or their second factor there, behind the site's back. Every call on the
 * client proves the secret: with `SECRET_HASH` / `SecretHash`, over the very username the call sends, or
 * (RevokeToken) with the secret itself. A refresh sends no username, and Cognito then expects the hash
 * over the user's `sub` (never the email address, in a pool that signs in by email). The browser has
 * nothing but its refresh cookie at that point, so the refresh token this adapter hands out is
 * `<sub>.<Cognito's token>`: `refresh` and `revoke` take it apart again. The `sub` in it is no secret, and
 * one that was changed fits no hash.
 * The secret is read from Cognito itself (DescribeUserPoolClient) at the first call that needs it and kept
 * for the life of the function: it is in no template, environment variable or log line.
 *
 * Self sign-up is switched off in the pool (`AllowAdminCreateUserOnly`), so the public SignUp API
 * answers NotAuthorizedException to everyone and the only way a user comes to exist is
 * `createUser` below, which the API calls after it has checked an invite:
 *   1. AdminCreateUser with a temporary password this code generates and DesiredDeliveryMediums
 *      EMAIL: Cognito emails that temporary password with the pool's invitation message. It is the
 *      "registration code". The user is FORCE_CHANGE_PASSWORD and cannot do anything yet.
 *   2. `confirm(email, code, password)`: AdminInitiateAuth with the code as the password must
 *      answer NEW_PASSWORD_REQUIRED, which only the holder of the mailbox can bring about. Then
 *      AdminSetUserPassword(Permanent) makes the chosen password the real one (the user becomes
 *      CONFIRMED) and AdminUpdateUserAttributes marks the email verified. No tokens are issued
 *      and no session exists: the member signs in next, and the pool's required MFA answers with
 *      the enrolment challenge.
 * Cognito has no call that emails a verification code to an administrator-created user before
 * they hold an access token (GetUserAttributeVerificationCode needs one; ConfirmSignUp and
 * ResendConfirmationCode are for self sign-up), which is why the temporary password does that job.
 *
 * Two-factor sign-in is required by the pool (MFA ON), so a correct password is answered with a
 * challenge, never with tokens: SOFTWARE_TOKEN_MFA, EMAIL_OTP, SELECT_MFA_TYPE or MFA_SETUP. They
 * are mapped to the four steps of `PendingSignIn`; the Cognito `Session` string stays on the server.
 * Enrolling an authenticator uses AssociateSoftwareToken / VerifySoftwareToken with that session.
 *
 * The pool signs users in by email, so `Username` may be the email or the `sub` in admin calls.
 * Nothing here logs; errors are mapped to AuthError codes and their messages are dropped.
 *
 * Emailed codes are the second factor of whoever has not chosen another (`emailCodes`: the pool sends through SES), and
 * the preference is always set in so many words (AdminSetUserMFAPreference), before the sign-in that needs it. What
 * Cognito does for a user with an address and no preference depends on the pool's account recovery (its developer guide,
 * "Details of MFA logic at user runtime"): it may send a code by itself, ask for an authenticator, or refuse the
 * sign-in. With a preferred factor there is one answer. It is only ever set for a user who certainly has no factor (just
 * made here, or sent to MFA_SETUP by Cognito): `UserMFASettingList` is not known to name an authenticator that was set up
 * without a preference, so an empty one is no proof, and an existing authenticator is never put aside on the strength of it.
 *
 * An authenticator is added with the access token of a session (`beginApp`), once a code from the mailbox has opened it. A user
 * for whom emailed codes cannot be set does not get on (`no_factor`): what Cognito would offer instead, MFA_SETUP, would let
 * the password alone put an app of anybody's on the account.
 */
import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminDeleteSoftwareTokenCommand,
  AdminDeleteUserCommand,
  AdminDisableUserCommand,
  AdminEnableUserCommand,
  AdminGetUserCommand,
  AdminInitiateAuthCommand,
  AdminListGroupsForUserCommand,
  AdminRemoveUserFromGroupCommand,
  AdminRespondToAuthChallengeCommand,
  AdminSetUserMFAPreferenceCommand,
  AdminSetUserPasswordCommand,
  AdminUpdateUserAttributesCommand,
  AdminUserGlobalSignOutCommand,
  AssociateSoftwareTokenCommand,
  ChangePasswordCommand,
  CognitoIdentityProviderClient,
  DescribeUserPoolClientCommand,
  ConfirmForgotPasswordCommand,
  ForgotPasswordCommand,
  ListUsersCommand,
  ListUsersInGroupCommand,
  RevokeTokenCommand,
  VerifySoftwareTokenCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import type { AttributeType, AuthenticationResultType } from '@aws-sdk/client-cognito-identity-provider';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { JwtExpiredError } from 'aws-jwt-verify/error';
import { ADMINS_GROUP } from '../core/session';
import { createHmac, randomInt } from 'node:crypto';
import type { AuthErrorCode, AuthProvider, AuthTokens, AuthUser, CreateUserResult, IdClaims, IdTokenVerifier, MfaFactor, NewUserInput, PendingSignIn } from '../ports';
import { AuthError, TokenExpiredError, TokenInvalidError } from '../ports';

function errorName(e: unknown): string {
  return e !== null && typeof e === 'object' && 'name' in e && typeof (e as { name: unknown }).name === 'string' ? (e as { name: string }).name : '';
}

const CODES: Record<string, AuthErrorCode> = {
  NotAuthorizedException: 'invalid',
  UserNotFoundException: 'invalid',
  PasswordResetRequiredException: 'invalid',
  UserNotConfirmedException: 'not_confirmed',
  CodeMismatchException: 'code',
  ExpiredCodeException: 'code',
  InvalidPasswordException: 'password',
  PasswordHistoryPolicyViolationException: 'password',
  UserLambdaValidationException: 'gate',
  LimitExceededException: 'limit',
  TooManyRequestsException: 'limit',
  TooManyFailedAttemptsException: 'limit',
  CodeDeliveryFailureException: 'unknown',
};

/** Cognito's `SECRET_HASH`: base64 of HMAC-SHA256, keyed with the client's secret, over the username and the client id. */
export function secretHash(username: string, clientId: string, secret: string): string {
  return createHmac('sha256', secret).update(username + clientId, 'utf8').digest('base64');
}

/**
 * "Unable to verify secret hash for client …" comes as the same NotAuthorizedException a wrong password does.
 * It is this site's mistake and not the caller's, so it must show as an error and not as a wrong password.
 */
const secretRefused = (e: unknown): boolean => errorName(e) === 'NotAuthorizedException' && /secret ?hash|client secret/i.test(e instanceof Error ? e.message : '');

/** `<sub>.<token>`, as this adapter hands a refresh token out, taken apart; null for anything else (a cookie from before the client had a secret). */
function openRefresh(value: string): { sub: string; token: string } | null {
  const m = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(.+)$/i.exec(value);
  return m ? { sub: m[1], token: m[2] } : null;
}

/** The `sub` of an ID token Cognito has just answered with (nothing to verify: it did not pass through anyone else). */
function subOf(idToken: string): string {
  const payload = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as { sub?: unknown };
  if (typeof payload.sub !== 'string') throw new Error('an ID token without a sub');
  return payload.sub;
}

/**
 * Turns an SDK error into an AuthError when it is one of Cognito's "the caller got it wrong"
 * answers. Anything else (permissions, outages, bugs) is rethrown untouched so it surfaces as a
 * 500 and is not mistaken for a wrong password.
 */
function fail(e: unknown, onInvalidParameter: AuthErrorCode = 'unknown'): never {
  if (secretRefused(e)) throw e;
  const name = errorName(e);
  const code = CODES[name];
  if (code) throw new AuthError(code);
  if (name === 'InvalidParameterException') throw new AuthError(onInvalidParameter);
  throw e;
}

function attr(attrs: AttributeType[] | undefined, name: string): string {
  return attrs?.find((a) => a.Name === name)?.Value ?? '';
}

const TOTP = 'SOFTWARE_TOKEN_MFA';
/** Cognito's names for the email factor: `EMAIL_OTP` today, `EMAIL_MFA` in parts of its API reference. */
const isEmailName = (name: string) => name === 'EMAIL_OTP' || name === 'EMAIL_MFA';
const factorOf = (name: string): MfaFactor | null => (name === TOTP ? 'totp' : isEmailName(name) ? 'email' : null);

/** `["SOFTWARE_TOKEN_MFA","EMAIL_OTP"]` as Cognito sends it in challenge parameters. */
function nameList(json: string | undefined): string[] {
  try {
    const v: unknown = JSON.parse(json ?? '[]');
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * While a sign-in is being continued, Cognito answers a wrong code with CodeMismatchException (the
 * same session may try again) and everything else that is the caller's doing with
 * NotAuthorizedException or a relative of it: the session is used up or too old. Start again.
 */
function failStep(e: unknown): never {
  if (secretRefused(e)) throw e;
  const name = errorName(e);
  if (name === 'CodeMismatchException' || name === 'EnableSoftwareTokenMFAException') throw new AuthError('code');
  // "Your software token has already been used once": a code works one time, wait for the next
  if (name === 'ExpiredCodeException') throw new AuthError('code');
  if (CODES[name] === 'limit') throw new AuthError('limit');
  if (name === 'NotAuthorizedException' || name === 'InvalidParameterException' || name === 'UserNotFoundException' || name === 'SoftwareTokenMFANotFoundException' || name === 'ResourceNotFoundException') {
    throw new AuthError('expired');
  }
  throw e;
}

/**
 * A registration code: twelve letters and digits that are easy to tell apart, always with an upper
 * case letter, a lower case letter and a digit, so it meets the pool's password policy (it travels
 * as a temporary password). About 68 bits.
 */
export function registrationCode(): string {
  const upper = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const lower = 'abcdefghjkmnpqrstuvwxyz';
  const digit = '23456789';
  const all = upper + lower + digit;
  for (;;) {
    let out = '';
    for (let i = 0; i < 12; i++) out += all[randomInt(all.length)];
    if (/[A-Z]/.test(out) && /[a-z]/.test(out) && /[0-9]/.test(out)) return out;
  }
}

export interface CognitoAuthOptions {
  /** The pool can email sign-in codes (it sends through SES). Without it only the authenticator app is offered. */
  emailCodes?: boolean;
  /** Names and codes only. */
  log?: (event: string, fields?: Record<string, unknown>) => void;
  /** Milliseconds since the epoch. Default `Date.now`. */
  now?: () => number;
}

/** A refused hash has the client's secret read again at most this often: anybody can send a cookie whose hash is refused. */
const SECRET_REREAD_MS = 60_000;

export class CognitoAuthProvider implements AuthProvider {
  private readonly client: CognitoIdentityProviderClient;

  constructor(
    private readonly userPoolId: string,
    private readonly clientId: string,
    client?: CognitoIdentityProviderClient,
    private readonly options: CognitoAuthOptions = {},
  ) {
    this.client = client ?? new CognitoIdentityProviderClient({});
  }

  private tokensOf(r: AuthenticationResultType | undefined): AuthTokens | null {
    if (!r?.IdToken || !r.RefreshToken) return null;
    return { idToken: r.IdToken, refreshToken: `${subOf(r.IdToken)}.${r.RefreshToken}`, expiresIn: r.ExpiresIn ?? 3600 };
  }

  private secret: Promise<string | null> | undefined;
  private secretReadAt = 0;

  /** The app client's secret; null for a client that has none. Asked for once, and again only after a failure or a refusal (`withSecret`). */
  private clientSecret(): Promise<string | null> {
    if (!this.secret) {
      this.secretReadAt = this.now();
      this.secret = this.client.send(new DescribeUserPoolClientCommand({ UserPoolId: this.userPoolId, ClientId: this.clientId })).then(
        (out) => out.UserPoolClient?.ClientSecret ?? null,
        (e: unknown) => {
          this.secret = undefined;
          // an error of its own: read as an answer to the caller's sign-in it would say "wrong password"
          throw new Error(`the app client could not be read (${errorName(e) || 'unknown'})`);
        },
      );
    }
    return this.secret;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /**
   * Makes a call that proves the secret (`call` builds the proof itself, from `clientSecret`). When Cognito refuses the
   * proof the secret may have been changed since this function read it: it is read again, and only if it is another
   * one is the call made once more. A refusal is also what a cookie naming somebody else gets, hence the minute between.
   */
  private async withSecret<T>(call: () => Promise<T>, isRefusal: (e: unknown) => boolean = secretRefused): Promise<T> {
    const held = this.clientSecret();
    const used = await held;
    try {
      return await call();
    } catch (e) {
      if (!isRefusal(e)) throw e;
      if (this.secret === held && this.now() - this.secretReadAt >= SECRET_REREAD_MS) this.secret = undefined;
      // (when it cannot be read the one held stays: it may be good, and the refusal the caller's doing)
      const fresh = await this.clientSecret().catch(() => {
        this.secret = held;
        return used;
      });
      if (fresh === used) throw e;
      return call();
    }
  }

  /** The proof of the secret for a call that names `username` (exactly as that call sends it); undefined without a secret. */
  private async hash(username: string): Promise<string | undefined> {
    const secret = await this.clientSecret();
    return secret === null ? undefined : secretHash(username, this.clientId, secret);
  }

  /** Parameters of an authentication call or a challenge response, with the proof for the `USERNAME` in them (or for `username`, when none is sent). */
  private async proved(parameters: Record<string, string>, username = parameters.USERNAME): Promise<Record<string, string>> {
    const hash = await this.hash(username);
    return hash === undefined ? parameters : { ...parameters, SECRET_HASH: hash };
  }

  /** Maps a Cognito challenge to a sign-in step. Anything this site does not support is refused. */
  private pendingOf(out: { ChallengeName?: string; Session?: string; ChallengeParameters?: Record<string, string> }, fallbackUsername: string): PendingSignIn {
    const name = out.ChallengeName ?? '';
    const params = out.ChallengeParameters ?? {};
    const session = out.Session;
    if (!session) throw new AuthError('invalid');
    // the username Cognito wants back; an alias (the email) is accepted where it sends none
    const username = params.USER_ID_FOR_SRP || fallbackUsername;
    if (name === TOTP) return { step: 'totp', username, session, factors: ['totp'], raw: { challenge: name } };
    if (isEmailName(name)) return { step: 'email', username, session, factors: ['email'], sentTo: params.CODE_DELIVERY_DESTINATION || undefined, raw: { challenge: name } };
    if (name === 'SELECT_MFA_TYPE') {
      const names = nameList(params.MFAS_CAN_SELECT ?? params.MFAS_CAN_CHOOSE);
      const emailName = names.find(isEmailName);
      const factors = names.map(factorOf).filter((f): f is MfaFactor => f !== null);
      if (factors.length === 0) throw new AuthError('invalid');
      // answered with exactly the name Cognito listed
      return { step: 'choose', username, session, factors, raw: { challenge: name, ...(emailName ? { email: emailName } : {}) } };
    }
    if (name === 'MFA_SETUP') {
      const offered = nameList(params.MFAS_CAN_SETUP).map(factorOf);
      if (offered.length > 0 && !offered.includes('totp')) throw new AuthError('invalid');
      return { step: 'setup', username, session, factors: ['totp'], via: 'session', raw: { challenge: name } };
    }
    // the password was a temporary one: the user was created by an administrator (console, CLI or
    // the registration route) and has to choose their own before anything else
    if (name === 'NEW_PASSWORD_REQUIRED') return { step: 'password', username, session, factors: [], raw: { challenge: name } };
    // SMS, passkeys, custom challenges: not part of this site
    throw new AuthError('invalid');
  }

  private toUser(u: { Username?: string; Attributes?: AttributeType[]; UserStatus?: string; Enabled?: boolean; UserCreateDate?: Date }, isAdmin: boolean): AuthUser {
    return {
      sub: attr(u.Attributes, 'sub') || (u.Username ?? ''),
      email: attr(u.Attributes, 'email').toLowerCase(),
      givenName: attr(u.Attributes, 'given_name'),
      familyName: attr(u.Attributes, 'family_name'),
      birthSurname: attr(u.Attributes, 'custom:birth_surname'),
      status: u.UserStatus ?? 'UNKNOWN',
      enabled: u.Enabled !== false,
      isAdmin,
      created: u.UserCreateDate ? u.UserCreateDate.toISOString() : '',
      personId: attr(u.Attributes, 'custom:person_id') || undefined,
    };
  }

  /** AdminGetUser by email or sub; null when there is no such user. */
  private async find(username: string) {
    try {
      return await this.client.send(new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: username }));
    } catch (e) {
      if (errorName(e) === 'UserNotFoundException') return null;
      throw e;
    }
  }

  async createUser(input: NewUserInput, maySend?: () => Promise<boolean>): Promise<CreateUserResult> {
    const existing = await this.find(input.email);
    if (existing) {
      if (existing.UserStatus !== 'FORCE_CHANGE_PASSWORD') return { outcome: 'exists' };
      return { outcome: 'pending', sub: attr(existing.UserAttributes, 'sub') || (existing.Username ?? '') };
    }
    if (maySend && !(await maySend())) return { outcome: 'held' };
    const attributes: AttributeType[] = [
      { Name: 'email', Value: input.email },
      { Name: 'given_name', Value: input.givenName },
      { Name: 'family_name', Value: input.familyName },
    ];
    if (input.birthSurname) attributes.push({ Name: 'custom:birth_surname', Value: input.birthSurname });
    try {
      const out = await this.client.send(
        new AdminCreateUserCommand({
          UserPoolId: this.userPoolId,
          Username: input.email,
          UserAttributes: attributes,
          // emailed by Cognito with the pool's invitation message: this is the registration code
          TemporaryPassword: registrationCode(),
          DesiredDeliveryMediums: ['EMAIL'],
        }),
      );
      const sub = attr(out.User?.Attributes, 'sub') || (out.User?.Username ?? '');
      if (!sub) throw new AuthError('unknown');
      return { outcome: 'created', sub };
    } catch (e) {
      if (errorName(e) === 'UsernameExistsException') return { outcome: 'exists' };
      fail(e);
    }
  }

  async createInvited(input: NewUserInput, password: string): Promise<CreateUserResult> {
    if (await this.find(input.email)) return { outcome: 'exists' };
    let sub = '';
    try {
      const out = await this.client.send(
        new AdminCreateUserCommand({
          UserPoolId: this.userPoolId,
          Username: input.email,
          // the link that led here arrived in this mailbox, and the first sign-in proves it once more
          UserAttributes: [
            { Name: 'email', Value: input.email },
            { Name: 'email_verified', Value: 'true' },
            { Name: 'given_name', Value: input.givenName },
            { Name: 'family_name', Value: input.familyName },
          ],
          TemporaryPassword: registrationCode(),
          MessageAction: 'SUPPRESS',
        }),
      );
      sub = attr(out.User?.Attributes, 'sub') || (out.User?.Username ?? '');
    } catch (e) {
      if (errorName(e) === 'UsernameExistsException') return { outcome: 'exists' };
      fail(e);
    }
    if (!sub) throw new AuthError('unknown');
    try {
      await this.setPassword(sub, password);
      await this.emailOnly(sub);
    } catch (e) {
      // half a user would keep the address from ever joining
      await this.deleteUser(sub).catch(() => undefined);
      throw e;
    }
    return { outcome: 'created', sub };
  }

  async setPassword(sub: string, password: string): Promise<void> {
    try {
      await this.client.send(new AdminSetUserPasswordCommand({ UserPoolId: this.userPoolId, Username: sub, Password: password, Permanent: true }));
    } catch (e) {
      fail(e, 'password');
    }
  }

  async confirm(email: string, code: string, password: string): Promise<void> {
    // 1. The code is the temporary password Cognito emailed. Only a user who is still waiting
    //    answers it with NEW_PASSWORD_REQUIRED; anything else is not a registration to finish.
    let out;
    try {
      out = await this.withSecret(async () => this.client.send(
        new AdminInitiateAuthCommand({ UserPoolId: this.userPoolId, ClientId: this.clientId, AuthFlow: 'ADMIN_USER_PASSWORD_AUTH', AuthParameters: await this.proved({ USERNAME: email, PASSWORD: code }) }),
      ));
    } catch (e) {
      fail(e, 'code');
    }
    if (out.AuthenticationResult?.RefreshToken) await this.revokeToken(out.AuthenticationResult.RefreshToken);
    if (out.ChallengeName !== 'NEW_PASSWORD_REQUIRED') throw new AuthError('code');
    // 2. The password the person chose becomes the permanent one; the user becomes CONFIRMED.
    //    The sign-in begun in step 1 is simply left to run out: it never yields tokens.
    try {
      await this.client.send(new AdminSetUserPasswordCommand({ UserPoolId: this.userPoolId, Username: email, Password: password, Permanent: true }));
    } catch (e) {
      fail(e, 'password');
    }
    // 3. Entering the emailed code proved the mailbox.
    await this.client.send(new AdminUpdateUserAttributesCommand({ UserPoolId: this.userPoolId, Username: email, UserAttributes: [{ Name: 'email_verified', Value: 'true' }] }));
    // (should it not work now, the first sign-in tries again, and stops if it does not work then)
    if (this.options.emailCodes) await this.emailOnly(email).catch(() => undefined);
  }

  /** Emailed codes as the one second factor, or `no_factor`. */
  private async emailOnly(username: string): Promise<void> {
    try {
      await this.setFactors(username, false, true);
    } catch (e) {
      this.options.log?.('email_codes_not_set', { name: errorName(e) || 'unknown' });
      if (errorName(e) === 'UserNotFoundException') throw new AuthError('invalid');
      throw new AuthError('no_factor');
    }
  }

  async resend(email: string): Promise<void> {
    const existing = await this.find(email);
    if (!existing || existing.UserStatus !== 'FORCE_CHANGE_PASSWORD') return;
    try {
      // RESEND sends the invitation again with a new temporary password and a new day to use it
      await this.client.send(new AdminCreateUserCommand({ UserPoolId: this.userPoolId, Username: email, MessageAction: 'RESEND', TemporaryPassword: registrationCode(), DesiredDeliveryMediums: ['EMAIL'] }));
    } catch (e) {
      fail(e);
    }
  }

  async deleteUser(sub: string): Promise<void> {
    try {
      await this.client.send(new AdminDeleteUserCommand({ UserPoolId: this.userPoolId, Username: sub }));
    } catch (e) {
      if (errorName(e) !== 'UserNotFoundException') throw e;
    }
  }

  async login(email: string, password: string): Promise<PendingSignIn> {
    let pending = await this.withFactor(await this.begin(email, password), email, password);
    // a choice Cognito offers because the account has an address, and not because its holder turned emailed codes on
    if (pending.step === 'choose' && pending.factors.includes('email') && !((await this.find(email))?.UserMFASettingList ?? []).some(isEmailName)) pending = { ...pending, factors: pending.factors.filter((f) => f !== 'email') };
    return pending;
  }

  /** Nothing is set up: a code by email from here on, the first one now. Never `setup` where they can be sent. */
  private async withFactor(pending: PendingSignIn, username: string, password: string): Promise<PendingSignIn> {
    if (pending.step !== 'setup' || !this.options.emailCodes) return pending;
    await this.emailOnly(pending.username);
    const next = await this.begin(username, password);
    if (next.step === 'setup') throw new AuthError('no_factor');
    return next;
  }

  /** The password, and what Cognito asks for next. */
  private async begin(email: string, password: string): Promise<PendingSignIn> {
    let out;
    try {
      out = await this.withSecret(async () => this.client.send(
        new AdminInitiateAuthCommand({
          UserPoolId: this.userPoolId,
          ClientId: this.clientId,
          AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
          AuthParameters: await this.proved({ USERNAME: email, PASSWORD: password }),
        }),
      ));
    } catch (e) {
      fail(e, 'invalid');
    }
    const r = out.AuthenticationResult;
    if (!r) return this.pendingOf(out, email);

    // Tokens straight after the password. A pool that requires MFA does this for one case only: a
    // member with no second factor yet gets one-time tokens to enrol with. They are never a
    // session here: the refresh token is revoked at once and the access token is kept (server
    // side, for the few minutes enrolment takes) only to register the authenticator.
    if (r.RefreshToken) await this.revokeToken(r.RefreshToken);
    const user = await this.find(email);
    if (!user || !r.AccessToken || (user.UserMFASettingList ?? []).length > 0) throw new AuthError('invalid');
    return { step: 'setup', username: user.Username ?? email, session: r.AccessToken, factors: ['totp'], via: 'token' };
  }

  private async respond(pending: PendingSignIn, challenge: string, responses: Record<string, string>, session = pending.session): Promise<AuthTokens | PendingSignIn> {
    let out;
    try {
      out = await this.withSecret(async () => this.client.send(
        new AdminRespondToAuthChallengeCommand({
          UserPoolId: this.userPoolId,
          ClientId: this.clientId,
          ChallengeName: challenge as never,
          ChallengeResponses: await this.proved({ USERNAME: pending.username, ...responses }),
          Session: session,
        }),
      ));
    } catch (e) {
      failStep(e);
    }
    return this.tokensOf(out.AuthenticationResult) ?? this.pendingOf(out, pending.username);
  }

  async newPassword(pending: PendingSignIn, password: string): Promise<PendingSignIn> {
    if (pending.step !== 'password') throw new AuthError('expired');
    // (only Cognito's own answer says that nothing is set up: an authenticator the site has no record of is one)
    const next = await this.replacePassword(pending, password);
    try {
      return await this.withFactor(next, next.username, password);
    } catch (e) {
      // the new password holds: they sign in with it
      throw e instanceof AuthError && e.code === 'invalid' ? new AuthError('expired') : e;
    }
  }

  private async replacePassword(pending: PendingSignIn, password: string): Promise<PendingSignIn> {
    let out;
    try {
      out = await this.withSecret(async () => this.client.send(
        new AdminRespondToAuthChallengeCommand({ UserPoolId: this.userPoolId, ClientId: this.clientId, ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: pending.session, ChallengeResponses: await this.proved({ USERNAME: pending.username, NEW_PASSWORD: password }) }),
      ));
    } catch (e) {
      const name = errorName(e);
      // the same session can be answered again with a better password
      if (name === 'InvalidPasswordException' || name === 'PasswordHistoryPolicyViolationException') throw new AuthError('password');
      failStep(e);
    }
    const r = out.AuthenticationResult;
    if (!r) return this.pendingOf(out, pending.username);
    // Tokens here would mean the pool let someone in on a password alone. They are never a session:
    // the refresh token is revoked and the access token only serves to enrol a second factor.
    if (r.RefreshToken) await this.revokeToken(r.RefreshToken);
    if (!r.AccessToken) throw new AuthError('expired');
    return { step: 'setup', username: pending.username, session: r.AccessToken, factors: ['totp'], via: 'token' };
  }

  async markEmailVerified(sub: string): Promise<void> {
    try {
      await this.client.send(new AdminUpdateUserAttributesCommand({ UserPoolId: this.userPoolId, Username: sub, UserAttributes: [{ Name: 'email_verified', Value: 'true' }] }));
    } catch (e) {
      if (errorName(e) !== 'UserNotFoundException') throw e;
    }
  }

  async answerCode(pending: PendingSignIn, code: string): Promise<AuthTokens | PendingSignIn> {
    if (pending.step === 'totp') return this.respond(pending, TOTP, { SOFTWARE_TOKEN_MFA_CODE: code });
    if (pending.step === 'email') {
      const challenge = pending.raw?.challenge ?? 'EMAIL_OTP';
      return this.respond(pending, challenge, { [`${challenge}_CODE`]: code });
    }
    throw new AuthError('expired');
  }

  async chooseFactor(pending: PendingSignIn, factor: MfaFactor): Promise<PendingSignIn> {
    if (pending.step !== 'choose' || !pending.factors.includes(factor)) throw new AuthError('expired');
    const next = await this.respond(pending, 'SELECT_MFA_TYPE', { ANSWER: factor === 'totp' ? TOTP : (pending.raw?.email ?? 'EMAIL_OTP') });
    if ('idToken' in next) throw new AuthError('expired'); // tokens without a code: not a sign-in this site accepts
    return next;
  }

  async beginTotp(pending: PendingSignIn): Promise<{ secret: string; pending: PendingSignIn }> {
    if (pending.step !== 'setup') throw new AuthError('expired');
    let out;
    try {
      out = await this.client.send(new AssociateSoftwareTokenCommand(pending.via === 'token' ? { AccessToken: pending.session } : { Session: pending.session }));
    } catch (e) {
      failStep(e);
    }
    if (!out.SecretCode) throw new AuthError('expired');
    // with a session, every call hands back the session for the next one
    return { secret: out.SecretCode, pending: pending.via === 'token' ? pending : { ...pending, session: out.Session ?? pending.session } };
  }

  /** Which factors a member has, and which one Cognito asks for. With two and none preferred it asks them to choose. */
  private async setFactors(username: string, totp: boolean, email: boolean): Promise<void> {
    const both = totp && email;
    await this.client.send(
      new AdminSetUserMFAPreferenceCommand({
        UserPoolId: this.userPoolId,
        Username: username,
        SoftwareTokenMfaSettings: { Enabled: totp, PreferredMfa: totp && !both },
        ...(this.options.emailCodes ? { EmailMfaSettings: { Enabled: email, PreferredMfa: email && !both } } : {}),
      }),
    );
  }

  async finishTotp(pending: PendingSignIn, code: string): Promise<AuthTokens | PendingSignIn | 'again'> {
    if (pending.step !== 'setup') throw new AuthError('expired');
    const byToken = pending.via === 'token';
    let verified;
    try {
      verified = await this.client.send(
        new VerifySoftwareTokenCommand({ ...(byToken ? { AccessToken: pending.session } : { Session: pending.session }), UserCode: code, FriendlyDeviceName: 'Authenticator app' }),
      );
    } catch (e) {
      failStep(e);
    }
    if (verified.Status !== 'SUCCESS') throw new AuthError('code');
    if (byToken) {
      await this.setFactors(pending.username, true, false);
      return 'again';
    }
    // the session VerifySoftwareToken returns is what satisfies the MFA_SETUP challenge
    return this.respond(pending, 'MFA_SETUP', {}, verified.Session ?? pending.session);
  }

  /**
   * A fresh access token of the session, which is what Cognito takes for its own holder's second factor. The account is the
   * one the caller names (the session it has verified), and the token's has to be the same: a refresh cookie sent along with somebody
   * else's session does nothing.
   */
  private async accessOf(sub: string, refreshToken: string): Promise<string> {
    const r = await this.renew(refreshToken);
    if (!r.AccessToken || !r.IdToken || subOf(r.IdToken) !== sub) throw new AuthError('invalid');
    return r.AccessToken;
  }

  async beginApp(sub: string, refreshToken: string): Promise<{ secret: string }> {
    const token = await this.accessOf(sub, refreshToken);
    try {
      const out = await this.client.send(new AssociateSoftwareTokenCommand({ AccessToken: token }));
      if (out.SecretCode) return { secret: out.SecretCode };
    } catch (e) {
      failStep(e);
    }
    throw new AuthError('unknown');
  }

  async finishApp(sub: string, refreshToken: string, code: string, opts: { emailBackup: boolean }): Promise<void> {
    const token = await this.accessOf(sub, refreshToken);
    let verified;
    try {
      verified = await this.client.send(new VerifySoftwareTokenCommand({ AccessToken: token, UserCode: code, FriendlyDeviceName: 'Authenticator app' }));
    } catch (e) {
      failStep(e);
    }
    if (verified.Status !== 'SUCCESS') throw new AuthError('code');
    await this.setFactors(sub, true, opts.emailBackup && this.options.emailCodes === true);
  }

  /**
   * Cognito has no call that only looks at a password: signing in with it would send a code by email. Changing it to itself
   * checks the old one and leaves it as it is (the pool keeps no password history, which would refuse that).
   */
  async checkPassword(sub: string, refreshToken: string, password: string): Promise<boolean> {
    const token = await this.accessOf(sub, refreshToken);
    try {
      await this.client.send(new ChangePasswordCommand({ AccessToken: token, PreviousPassword: password, ProposedPassword: password }));
      return true;
    } catch (e) {
      if (CODES[errorName(e)] === 'limit') throw new AuthError('limit');
      if (['NotAuthorizedException', 'InvalidPasswordException', 'InvalidParameterException'].includes(errorName(e))) return false;
      throw e;
    }
  }

  async useEmailCodes(sub: string): Promise<void> {
    await this.emailOnly(sub);
    await this.forgetApp(sub);
  }

  async hasUser(email: string): Promise<boolean> {
    return (await this.find(email)) !== null;
  }

  async setEmail(sub: string, email: string): Promise<void> {
    try {
      // (marked verified in the same call: the pool then takes it at once, where it would keep the old one until a code of its own was entered)
      await this.client.send(new AdminUpdateUserAttributesCommand({ UserPoolId: this.userPoolId, Username: sub, UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }] }));
    } catch (e) {
      if (errorName(e) === 'AliasExistsException' || errorName(e) === 'UsernameExistsException') throw new AuthError('taken');
      throw e;
    }
  }

  async changePassword(sub: string, refreshToken: string, current: string, password: string): Promise<void> {
    const token = await this.accessOf(sub, refreshToken);
    try {
      await this.client.send(new ChangePasswordCommand({ AccessToken: token, PreviousPassword: current, ProposedPassword: password }));
    } catch (e) {
      fail(e, 'password');
    }
  }

  async factorsOf(sub: string): Promise<MfaFactor[]> {
    const u = await this.find(sub);
    const names = u?.UserMFASettingList ?? [];
    return (['totp', 'email'] as MfaFactor[]).filter((f) => names.some((n) => factorOf(n) === f));
  }

  async resetMfa(sub: string): Promise<void> {
    try {
      if (this.options.emailCodes) await this.emailOnly(sub);
      else await this.setFactors(sub, false, false);
      await this.forgetApp(sub);
      await this.client.send(new AdminUserGlobalSignOutCommand({ UserPoolId: this.userPoolId, Username: sub }));
    } catch (e) {
      if (errorName(e) === 'UserNotFoundException') throw new AuthError('invalid');
      throw e;
    }
  }

  /** Forgets the authenticator key itself, so an old phone stops being a factor for good. Nothing registered is fine. */
  private async forgetApp(sub: string): Promise<void> {
    try {
      await this.client.send(new AdminDeleteSoftwareTokenCommand({ UserPoolId: this.userPoolId, Username: sub }));
    } catch (e) {
      if (!['SoftwareTokenMFANotFoundException', 'ResourceNotFoundException', 'InvalidParameterException'].includes(errorName(e))) throw e;
    }
  }

  async refresh(refreshToken: string): Promise<AuthTokens> {
    const r = await this.renew(refreshToken);
    if (!r.IdToken) throw new AuthError('invalid');
    const tokens: AuthTokens = { idToken: r.IdToken, expiresIn: r.ExpiresIn ?? 3600 };
    if (r.RefreshToken) tokens.refreshToken = `${subOf(r.IdToken)}.${r.RefreshToken}`; // only when the pool rotates refresh tokens
    return tokens;
  }

  private async renew(refreshToken: string): Promise<AuthenticationResultType> {
    const held = openRefresh(refreshToken);
    if (!held) throw new AuthError('invalid');
    let out;
    try {
      out = await this.withSecret(async () => this.client.send(
        new AdminInitiateAuthCommand({
          UserPoolId: this.userPoolId,
          ClientId: this.clientId,
          AuthFlow: 'REFRESH_TOKEN_AUTH',
          AuthParameters: await this.proved({ REFRESH_TOKEN: held.token }, held.sub),
        }),
      ));
    } catch (e) {
      // here a hash that does not fit is the caller's doing: the cookie names somebody else
      if (secretRefused(e)) throw new AuthError('invalid');
      fail(e, 'invalid');
    }
    const r = out.AuthenticationResult;
    // the name in the cookie is only what the hash is made over: whose token it is, the answer says
    if (!r || (r.IdToken && subOf(r.IdToken) !== held.sub)) throw new AuthError('invalid');
    return r;
  }

  async revoke(refreshToken: string): Promise<void> {
    const held = openRefresh(refreshToken);
    if (held) await this.revokeToken(held.token);
  }

  /** Revokes a refresh token as Cognito knows it. Whoever asked goes on either way (an unknown or already revoked token is fine), but the log says when it did not work. */
  private async revokeToken(token: string): Promise<void> {
    try {
      // (this call sends the secret itself, and Cognito's words for a wrong one are not those for a wrong hash)
      await this.withSecret(async () => {
        const secret = await this.clientSecret();
        return this.client.send(new RevokeTokenCommand({ ClientId: this.clientId, ...(secret === null ? {} : { ClientSecret: secret }), Token: token }));
      }, (e) => errorName(e) === 'NotAuthorizedException' || errorName(e) === 'UnauthorizedException');
    } catch (e) {
      this.options.log?.('revoke_failed', { name: errorName(e) || 'unknown' });
    }
  }

  /**
   * The same calls whether the address has an account or not, so that neither the time nor a failure tells: the secret
   * first, and Cognito is asked for a code for an unknown address too (it pretends to have sent one: the client's
   * `PreventUserExistenceErrors`).
   */
  async forgot(email: string): Promise<void> {
    await this.clientSecret();
    // Not for a member whose mailbox is also their second factor (Cognito refuses these too).
    const user = await this.find(email);
    if ((user?.UserMFASettingList ?? []).some(isEmailName)) return;
    try {
      await this.withSecret(async () => this.client.send(new ForgotPasswordCommand({ ClientId: this.clientId, SecretHash: await this.hash(email), Username: email })));
    } catch (e) {
      throw new AuthError(CODES[errorName(e)] ?? 'unknown');
    }
  }

  async reset(email: string, code: string, password: string): Promise<void> {
    try {
      await this.withSecret(async () => this.client.send(new ConfirmForgotPasswordCommand({ ClientId: this.clientId, SecretHash: await this.hash(email), Username: email, ConfirmationCode: code, Password: password })));
    } catch (e) {
      fail(e, 'code');
    }
  }

  async signOutEverywhere(sub: string): Promise<void> {
    try {
      await this.client.send(new AdminUserGlobalSignOutCommand({ UserPoolId: this.userPoolId, Username: sub }));
    } catch (e) {
      if (errorName(e) !== 'UserNotFoundException') throw e;
    }
  }

  async getUser(sub: string): Promise<AuthUser | null> {
    const u = await this.find(sub);
    if (!u) return null;
    const groups = await this.client.send(new AdminListGroupsForUserCommand({ UserPoolId: this.userPoolId, Username: sub, Limit: 60 }));
    const isAdmin = (groups.Groups ?? []).some((g) => g.GroupName === ADMINS_GROUP);
    return this.toUser({ Username: u.Username, Attributes: u.UserAttributes, UserStatus: u.UserStatus, Enabled: u.Enabled, UserCreateDate: u.UserCreateDate }, isAdmin);
  }

  async updateUser(sub: string, attrs: { givenName?: string; familyName?: string; birthSurname?: string }): Promise<void> {
    const list: AttributeType[] = [];
    if (attrs.givenName !== undefined) list.push({ Name: 'given_name', Value: attrs.givenName });
    if (attrs.familyName !== undefined) list.push({ Name: 'family_name', Value: attrs.familyName });
    if (attrs.birthSurname !== undefined) list.push({ Name: 'custom:birth_surname', Value: attrs.birthSurname });
    if (!list.length) return;
    try {
      await this.client.send(new AdminUpdateUserAttributesCommand({ UserPoolId: this.userPoolId, Username: sub, UserAttributes: list }));
    } catch (e) {
      if (errorName(e) === 'UserNotFoundException') throw new AuthError('invalid');
      throw e;
    }
  }

  async listUsers(opts?: { limit?: number }): Promise<AuthUser[]> {
    const limit = Math.min(2000, Math.max(1, opts?.limit ?? 500));
    const admins = new Set<string>();
    let next: string | undefined;
    do {
      const page = await this.client.send(new ListUsersInGroupCommand({ UserPoolId: this.userPoolId, GroupName: ADMINS_GROUP, Limit: 60, NextToken: next }));
      for (const u of page.Users ?? []) admins.add(attr(u.Attributes, 'sub') || (u.Username ?? ''));
      next = page.NextToken;
    } while (next);

    const out: AuthUser[] = [];
    let token: string | undefined;
    do {
      const page = await this.client.send(new ListUsersCommand({ UserPoolId: this.userPoolId, Limit: 60, PaginationToken: token }));
      for (const u of page.Users ?? []) {
        const sub = attr(u.Attributes, 'sub') || (u.Username ?? '');
        out.push(this.toUser(u, admins.has(sub)));
        if (out.length >= limit) return out;
      }
      token = page.PaginationToken;
    } while (token);
    return out;
  }

  async setAdmin(sub: string, isAdmin: boolean): Promise<void> {
    const input = { UserPoolId: this.userPoolId, Username: sub, GroupName: ADMINS_GROUP };
    try {
      await this.client.send(isAdmin ? new AdminAddUserToGroupCommand(input) : new AdminRemoveUserFromGroupCommand(input));
    } catch (e) {
      if (errorName(e) === 'UserNotFoundException') throw new AuthError('invalid');
      throw e;
    }
  }

  async setDisabled(sub: string, disabled: boolean): Promise<void> {
    const input = { UserPoolId: this.userPoolId, Username: sub };
    try {
      if (disabled) {
        await this.client.send(new AdminDisableUserCommand(input));
        await this.client.send(new AdminUserGlobalSignOutCommand(input)); // refresh tokens stop working
      } else {
        await this.client.send(new AdminEnableUserCommand(input));
      }
    } catch (e) {
      if (errorName(e) === 'UserNotFoundException') throw new AuthError('invalid');
      throw e;
    }
  }
}

/**
 * Verifies Cognito ID tokens with aws-jwt-verify: signature (pool JWKS, fetched once and cached),
 * issuer, audience (the app client), `token_use=id` and expiry.
 */
export class CognitoIdTokenVerifier implements IdTokenVerifier {
  private readonly verifier;

  constructor(userPoolId: string, clientId: string) {
    this.verifier = CognitoJwtVerifier.create({ userPoolId, tokenUse: 'id', clientId });
  }

  async verify(idToken: string): Promise<IdClaims> {
    let p;
    try {
      p = await this.verifier.verify(idToken);
    } catch (e) {
      if (e instanceof JwtExpiredError) throw new TokenExpiredError();
      throw new TokenInvalidError();
    }
    const text = (v: unknown) => (typeof v === 'string' ? v : '');
    const groups = p['cognito:groups'];
    if (typeof p.sub !== 'string' || typeof p.iat !== 'number' || typeof p.exp !== 'number') throw new TokenInvalidError();
    return {
      sub: p.sub,
      email: text(p.email).toLowerCase(),
      givenName: text(p.given_name),
      familyName: text(p.family_name),
      birthSurname: text(p['custom:birth_surname']),
      groups: Array.isArray(groups) ? groups.map(String) : [],
      iat: p.iat,
      exp: p.exp,
      ...(typeof p.auth_time === 'number' ? { authTime: p.auth_time } : {}),
    };
  }
}
