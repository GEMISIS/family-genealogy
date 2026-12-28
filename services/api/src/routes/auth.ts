/**
 * /api/auth/*: registration, confirmation, login and its second factor, refresh, logout, password reset.
 *
 * Signing in takes two steps for everyone. `POST /api/auth/login` checks the password and answers
 * with what comes next (`{next:"code"}` or `{next:"setup"}`); it never sets a session cookie. The
 * sign-in then waits in the table as `SIGNIN#<sha256(handle)>`/`META` for at most 15 minutes, with
 * the identity provider's session string inside it, and the browser holds only the random handle
 * in the HttpOnly `fh_mfa` cookie. The `/api/auth/mfa/*` routes continue it, and `fh_id`/`fh_rt`
 * are set in exactly one place (`signedIn` below), which only ever receives tokens the provider
 * issued in answer to a second factor.
 *
 * Registration (docs/spec.md, "Two-factor sign-in and invites"): nobody registers themselves with
 * the identity provider. `POST /api/auth/register` checks the invite, has the API create the user,
 * and in ONE transaction spends the invite and makes the account row tied to the invite's person:
 * of two registrations racing for one invite exactly one gets through, and the other's user is
 * withdrawn. A group invite works the same way, a place at a time (`uses < max_uses`), and the
 * account it makes is tied to nobody: its member says who they are at first sign-in, and an
 * administrator approves that before the family record opens (core/setup.ts). The emailed registration code and a password of the person's choosing then go to
 * `POST /api/auth/confirm`; only after that can the account sign in, and its first sign-in is
 * a code by email where the deployment can send them, and then the question how they want to sign in from now on
 * (routes/own-sign-in.ts); where it cannot, two-factor enrolment with an authenticator app.
 *
 * An invitation the site emailed is taken up in one step instead (`POST /api/auth/join`, core/invitations.ts): the link
 * and a password, and the code of the first sign-in is on its way to the same address.
 *
 * These are the only routes without a session, so they are written to give nothing away:
 *  - login failures are one generic 401;
 *  - registering an email that already has an account answers exactly like a new registration, and so
 *    does one that somebody else's registration (or a user an administrator made) is still waiting on:
 *    knowing an address is not enough to withdraw what waits for it (who may is the table at `mayReplace`);
 *  - forgot/resend always answer `{ok:true}`;
 *  - a confirmation only counts in the browser that registered (the `fh_reg` cookie), so nobody can
 *    pre-register someone else's email and have the real owner confirm an account they control.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { UsableInvite } from '../core/invites';
import { writeAudit } from '../core/audit';
import { dropRegistration } from '../core/accounts';
import { invitationView, openInvitation } from '../core/invitations';
import type { Begun } from '../core/invites';
import { addressInvited, beginAnew, begunAt, confirmGroupUse, findInvite, finishBegun, spendGroupInvite, spendInvite, withdrawRegistration } from '../core/invites';
import { insertAccount } from '../core/profile';
import { HELP_DAYS, endHelp, helpedAccount, makeHelpLink } from '../core/sign-in-help';
import { begunHere, forgetRegistration, noteRegistration } from '../core/pending-registration';
import { registrationCode } from '../core/registration-code';
import { splitName } from '../db/records';
import { maySendReset, sendResetAgain } from '../core/reset-codes';
import { allowToday, allowWithin, leftWithin } from '../core/rate';
import {
  REFRESH_COOKIE,
  REGISTRATION_COOKIE,
  SIGNIN_COOKIE,
  SIGNIN_MAX_AGE,
  clearRegistrationCookie,
  clearSessionCookies,
  FORGET_COPIES,
  ID_COOKIE,
  clearSignInCookie,
  registrationCookie,
  secondStepOf,
  sessionCookies,
  signInCookie,
} from '../core/session';
import { asEmail, asText, passwordOk } from '../core/validate';
import type { AppDeps } from '../deps';
import type { HttpReq, HttpRes } from '../http';
import { error, json, readJsonBody } from '../http';
import { sqlState } from '../db/types';
import type { AuthTokens, CreateUserResult, KVItem, PendingSignIn } from '../ports';
import { AuthError } from '../ports';
import type { Route } from './types';
import { open } from './types';
import { userView } from './me';

export const WEAK_PASSWORD = 'Use at least 10 characters with upper and lower case letters and a number.';
const BAD_CODE = 'That code did not work. Enter the newest code in the browser you registered with. If you no longer have that browser, register again: with an invite of your own now, with a link for a group a day after the code was sent (or ask whoever invited you for an invite of your own).';
const BAD_INVITE = 'That invite code is not valid or has expired. If you have begun to register already, finish in the browser you began in.';

const BAD_INVITATION = 'This invitation cannot be used any more: it has been used, was withdrawn or replaced by a newer one, or has run out. If you have joined already, sign in. Otherwise ask the person who invited you to send it again.';
const BAD_HELP_LINK = 'This link does not work any more. It can be used once, for three days, and only the newest one works. Ask a family administrator to help you sign in again.';

/** The invite was spent, revoked or ran out between the check and the write. */
class InviteLost extends Error {}
const TOO_MANY = 'Too many attempts. Wait a few minutes and try again.';

/** Registration codes one address is sent in a day, by registering and by asking for a new one together: each replaces the one before. */
const CODES_PER_DAY = 6;
/** Of those, how many for registrations with a group link, which anybody may hold: the rest are left for a person invite. */
const GROUP_CODES_PER_DAY = 4;
/** How often in a week one group link may put one address in waiting (starting over in the same browser is not counted). */
const GROUP_HOLDS_PER_WEEK = 3;
const WEEK_SEC = 7 * 24 * 3600;
/** How long an emailed registration code works (the pool's temporary passwords: infra/lib/auth.ts). */
const REGISTRATION_CODE_MS = 24 * 3600_000;

/**
 * "Forgot password" is answered after this long, or a whole number of times this long. Sending a code takes Cognito a
 * few hundred milliseconds, up to about a second on a cold function: one step covers it, and holds the function for little.
 */
const FORGOT_STEP_MS = 1500;
/** An answer whose time says nothing: after one step, or a whole number of them. */
export async function inSteps(deps: AppDeps, run: () => Promise<HttpRes>): Promise<HttpRes> {
  const started = deps.now();
  try {
    return await run();
  } finally {
    const took = deps.now() - started;
    await deps.wait(Math.max(1, Math.ceil(took / FORGOT_STEP_MS)) * FORGOT_STEP_MS - took);
  }
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/**
 * The registration that waits at `email`, if this browser is the one that made it (the `fh_reg` cookie) and it is still that very
 * one: not another's that has been begun there since, and not an account that somebody made there in another way.
 */
async function ownRegistration(req: HttpReq, deps: AppDeps, email: string): Promise<Waiting | null> {
  const begun = await begunHere(deps.kv, email, req.cookies[REGISTRATION_COOKIE]);
  if (!begun) return null;
  const waiting = await waitingFor(deps, email);
  if (!waiting) return null;
  // (a record from before it named the account is good for its day where the code has to come out of the mailbox anyway)
  return (begun === 'unbound' ? !deps.config.mailless : begun.sub === waiting.id) ? waiting : null;
}

const addressKey = (email: string) => `register-${sha256(email).slice(0, 32)}`;

/** Whether an address may be sent one more registration code today, and counts it. Asked before anything is changed for the sake of a new code. */
export async function maySendCode(deps: AppDeps, email: string, byGroup: boolean): Promise<boolean> {
  const ok = (!byGroup || (await allowToday(deps.kv, addressKey(email), 'group-code', GROUP_CODES_PER_DAY, deps.now()))) && (await allowToday(deps.kv, addressKey(email), 'code', CODES_PER_DAY, deps.now()));
  if (!ok) deps.log('register_code_limit');
  return ok;
}

/**
 * Where registration codes share one day's mail with the codes everybody signs in with (`config.codesPerInvite`): so many for one invite,
 * whatever addresses are typed with it. A person's is for one; a group link's for each of its places twice, and a few.
 */
async function inviteMaySend(deps: AppDeps, invite: string): Promise<boolean> {
  if (!deps.config.codesPerInvite) return true;
  const [group] = await deps.db.query<{ max_uses: number }>('SELECT max_uses FROM fh.group_invite WHERE id = $1', [invite]);
  const ok = await allowToday(deps.kv, `invite-${invite}`, 'code', CODES_PER_DAY + 2 * (group?.max_uses ?? 0), deps.now());
  if (!ok) deps.log('register_invite_code_limit');
  return ok;
}

/** Whether a group link may put this address in waiting once more this week, and counts it. */
async function mayHold(deps: AppDeps, email: string, inviteId: string): Promise<boolean> {
  const ok = await allowWithin(deps.kv, addressKey(email), `hold-${inviteId}`, GROUP_HOLDS_PER_WEEK, WEEK_SEC, deps.now());
  if (!ok) deps.log('register_hold_limit');
  return ok;
}

/** A registration that waits for its code: the account it made, with a group link's mark if that is how. */
interface Waiting {
  id: string;
  byGroup: boolean;
  lapsed: boolean;
}
const WAITING = `SELECT a.id, a.updated_at, u.account_id AS joined FROM fh.account a LEFT JOIN fh.invite_use u ON u.account_id = a.id
  WHERE a.email = $1 AND (a.status = 'pending' OR (a.status = 'unlinked' AND a.last_seen_at IS NULL AND u.account_id IS NOT NULL AND u.confirmed_at IS NULL))`;
async function waitingFor(deps: AppDeps, email: string): Promise<Waiting | null> {
  const a = (await deps.db.query<{ id: string; updated_at: Date | string; joined: string | null }>(WAITING, [email]))[0];
  return a ? { id: a.id, byGroup: a.joined !== null, lapsed: new Date(a.updated_at).getTime() < deps.now() - REGISTRATION_CODE_MS } : null;
}

/**
 * Whether a registration in waiting makes way for the caller's, which has a valid invite. Whoever holds any invite can
 * type any address, and a group link may have gone anywhere, so:
 *
 *   the caller                                           what waits was made      outcome
 *   the same browser (its `fh_reg` cookie)               anyhow                   replaced
 *   any browser                                          over a day ago (lapsed)  replaced
 *   another browser, a person invite                     with a group link        replaced
 *   another browser, a person invite                     with a person invite     stays
 *   another browser, a group link (that one or another)  anyhow                   stays
 *
 * "Replaced": it is withdrawn, its invite or place is free again, and a new code goes out. "Stays": nothing changes,
 * nothing is sent, and the answer is the usual one. Two rules come first. A person invite that is spent on what waits
 * is in its one holder's hands: the same address with it again gets a new code in whatever browser it is. And nothing
 * is replaced without a code left to send (`maySendCode`), nor by a group link beyond its share (`mayHold`).
 */
function mayReplace(own: boolean, invite: UsableInvite, waiting: Waiting): boolean {
  return own || waiting.lapsed || (invite.kind === 'person' && waiting.byGroup);
}

/** Emails a registration in waiting its next code, as often as a day allows; beyond that the newest one sent still works. */
async function resendCode(deps: AppDeps, email: string, which: Waiting): Promise<string | void> {
  if (!(await maySendCode(deps, email, which.byGroup))) return;
  const [invite] = deps.config.codesPerInvite ? await deps.db.query<{ id: string }>('SELECT invite_id AS id FROM fh.invite_use WHERE account_id = $1 UNION ALL SELECT id FROM fh.invite WHERE used_by = $1', [which.id]) : [];
  if (invite && !(await inviteMaySend(deps, invite.id))) return;
  const code = await deps.auth.resend(email, which.id);
  // the registration is as fresh as its code: see `lapsed` above
  await deps.db.execute("UPDATE fh.account SET updated_at = $2 WHERE id = $1 AND (status = 'pending' OR (status = 'unlinked' AND last_seen_at IS NULL))", [which.id, new Date(deps.now()).toISOString()]);
  return code;
}

/**
 * On a site without any mail (a self-hosted one with no mail server, `config.mailless`) there is no mailbox to prove, and the invite is
 * what admits somebody: the code goes back to the browser that registers, in the answer, and the page enters it. It is only ever
 * the code of the registration this very request made, or of the one this browser made (`ownRegistration`): never of whatever is
 * at an address. Where there is nothing to finish the answer holds a code all the same, one that will not work.
 * (Whoever holds a valid invite can still find out whether an address has an account, by trying to finish: with a code from a
 * mailbox they could not. That is accepted for a site without mail, and docs/self-hosting.md says so. A free address uses the invite, or a place of it, up.)
 */
const codeInAnswer = (deps: AppDeps, code: string | void): { code?: string } => (deps.config.mailless ? { code: code ?? registrationCode() } : {});

export function tooMany(): HttpRes {
  return error(429, 'too_many_attempts', TOO_MANY);
}

// ---------------------------------------------------------------------------------------------
// a sign-in between the password and the second factor
// ---------------------------------------------------------------------------------------------

/** Wrong codes one sign-in may collect before it has to be started again (with the password). */
const MAX_WRONG_CODES = 5;
/** Sign-in codes one address is emailed in an hour and in a day. Only a right password sends one, so nobody else can use them up; but whoever has the password must not fill the mailbox (nor have the family's mail reported as spam). */
export const SIGN_IN_MAILS_PER_HOUR = 10;
const SIGN_IN_MAILS_PER_DAY = 30;
const HOUR_SEC = 3600, DAY_SEC = 24 * 3600;
const mailKey = (email: string) => `signin-${sha256(email).slice(0, 32)}`;
const mailsLeft = async (deps: AppDeps, email: string): Promise<boolean> => (await leftWithin(deps.kv, mailKey(email), 'mail', HOUR_SEC, deps.now())) && (await leftWithin(deps.kv, mailKey(email), 'mail', DAY_SEC, deps.now()));
async function countMail(deps: AppDeps, email: string, what: 'mail' | 'chosen-mail' = 'mail'): Promise<boolean> {
  return (await allowWithin(deps.kv, mailKey(email), what, SIGN_IN_MAILS_PER_HOUR, HOUR_SEC, deps.now())) && (await allowWithin(deps.kv, mailKey(email), what, SIGN_IN_MAILS_PER_DAY, DAY_SEC, deps.now()));
}
/** (The sign-in that waits in this browser, if any, is left as it is: its code is the latest one.) */
function tooManyMails(deps: AppDeps): HttpRes {
  deps.log('signin_mail_limit');
  return error(429, 'too_many_codes', 'We have sent several codes already: use the latest one, or try again in an hour.');
}
/** The password was right, and no code can be sent: nobody goes on without a second step. */
const noCode = (cookies?: string[]): HttpRes => error(502, 'no_code', 'We could not send you a sign-in code just now. Try again in a little while; if it goes on, ask a family administrator.', cookies ? { cookies } : {});

/** Codes one account may try in a day, right or wrong, however many sign-ins they are spread over. */
const MAX_CODES_PER_DAY = 30;

export const BAD_TOTP = 'That code did not work. Codes change every 30 seconds and each one works once: wait for the next code and try again.';
const BAD_EMAIL_CODE = 'That code did not work. Use the code from the newest email.';

interface SignInItem extends KVItem {
  email: string;
  pending: PendingSignIn;
  /** Wrong codes so far. */
  wrong: number;
  /** setup: the authenticator key being enrolled, so that reloading the page shows the same one. */
  secret?: string;
  /** For an account begun with an emailed invitation: how it stood before the password was checked (core/invites.ts `begunAt`). Only a sign-in begun with the password that holds finishes it. */
  began?: string;
}

const signInKey = (handle: string) => `SIGNIN#${sha256(handle)}`;

async function loadSignIn(req: HttpReq, deps: AppDeps): Promise<{ handle: string; item: SignInItem } | null> {
  const handle = req.cookies[SIGNIN_COOKIE];
  if (!handle || handle.length > 200) return null;
  const item = await deps.kv.get<SignInItem>(signInKey(handle), 'META');
  return item && item.pending && typeof item.pending.session === 'string' ? { handle, item } : null;
}

async function saveSignIn(deps: AppDeps, handle: string, item: Omit<SignInItem, 'pk' | 'sk' | 'ttl'>): Promise<void> {
  await deps.kv.put({ ...item, pk: signInKey(handle), sk: 'META', type: 'pending-signin', ttl: Math.floor(deps.now() / 1000) + SIGNIN_MAX_AGE });
}

/** The password was right: the sign-in waits for its second factor, and the answer says for what. That is no session. */
async function waitForStep(req: HttpReq, deps: AppDeps, email: string, pending: PendingSignIn, began: string | undefined, extra: Record<string, unknown> = {}): Promise<HttpRes> {
  const earlier = req.cookies[SIGNIN_COOKIE];
  if (earlier && earlier.length <= 200) await dropSignIn(deps, earlier);
  const handle = randomBytes(32).toString('base64url');
  await saveSignIn(deps, handle, { email, pending, wrong: 0, began });
  return json(200, { ...extra, ...stepView(pending) }, { cookies: [signInCookie(handle, deps.config.secureCookies)] });
}

/** The password, and what comes after it. The account of an emailed invitation is looked at first: see `begunAt`. */
async function checkPassword(deps: AppDeps, email: string, password: string): Promise<{ pending: PendingSignIn; began?: string }> {
  const begun = await begunAt(deps.db, email);
  let pending = await deps.auth.login(email, password);
  // nothing to choose between: a member whose only other factor is email gets the email
  if (pending.step === 'choose' && !pending.factors.includes('totp')) pending = await deps.auth.chooseFactor(pending, 'email');
  if (pending.step === 'email') await countMail(deps, email);
  return { pending, ...(begun ? { began: begun.at } : {}) };
}

/**
 * Somebody else's password landed on an account in the moment it became its owner's. What the owner's was nobody knows any
 * more, so there is none now: one nobody has, and the way to a new one goes to the mailbox that was just proved.
 */
async function clearPassword(deps: AppDeps, sub: string, email: string): Promise<void> {
  for (let left = 3; ; left--) {
    try {
      await deps.auth.setPassword(sub, `${randomBytes(24).toString('base64url')}aA1`);
      break;
    } catch (e) {
      if (left <= 1) throw e;
    }
  }
  deps.log('join_password_cleared', { sub });
  await deps.notices.send(email, { kind: 'password-again', link: await makeHelpLink(deps, sub), days: HELP_DAYS });
}

/** A password that has just been chosen, given for its owner: they do not type it again. Null when the sign-in could not begin (it can on the sign-in page). */
async function carryOn(req: HttpReq, deps: AppDeps, email: string, password: string, extra: Record<string, unknown> = {}): Promise<HttpRes | null> {
  try {
    if (!(await mailsLeft(deps, email))) return null;
    const { pending, began } = await checkPassword(deps, email, password);
    return await waitForStep(req, deps, email, pending, began, extra);
  } catch (e) {
    if (!(e instanceof AuthError)) throw e;
    deps.log('signin_not_begun', { code: e.code });
    return null;
  }
}

/** What the page needs to know about the next step. Nothing of the provider's session leaves the server. */
function stepView(p: PendingSignIn): Record<string, unknown> {
  // the password was a temporary one (an administrator made the account): choose a new one first
  if (p.step === 'password') return { next: 'password' };
  if (p.step === 'setup') return { next: 'setup', factors: p.factors };
  if (p.step === 'email') return { next: 'code', factor: 'email', sentTo: p.sentTo ?? null, canEmail: false };
  // choose: ask for the authenticator code, with an emailed code one click away
  return { next: 'code', factor: 'totp', canEmail: p.step === 'choose' && p.factors.includes('email') };
}

function startAgain(deps: AppDeps): HttpRes {
  return error(401, 'signin_expired', 'That sign-in has run out. Please sign in again.', { cookies: [clearSignInCookie(deps.config.secureCookies)] });
}

async function dropSignIn(deps: AppDeps, handle: string): Promise<void> {
  await deps.kv.delete(signInKey(handle), 'META');
}

/**
 * The only place the session cookies are set after a sign-in. `tokens` came from the identity
 * provider in answer to a second factor (a code, or the first code of a newly enrolled authenticator).
 */
async function signedIn(deps: AppDeps, handle: string, item: SignInItem, tokens: AuthTokens, enrolled?: 'totp', used?: 'totp' | 'email'): Promise<HttpRes> {
  await dropSignIn(deps, handle);
  // an account begun with an emailed invitation is finished here, unless another password was chosen for it since this
  // sign-in gave the one it had (one statement decides: core/invites.ts)
  const begun = await begunAt(deps.db, item.email);
  if (begun && !(await finishBegun(deps.db, begun, item.began))) {
    if (tokens.refreshToken) await deps.auth.revoke(tokens.refreshToken);
    return anotherPassword(deps);
  }
  const session = await deps.sessions.begin(tokens);
  tokens = session.tokens;
  if (!session.ok) {
    if (tokens.refreshToken) await deps.auth.revoke(tokens.refreshToken);
    return error(401, 'invalid_credentials', 'Email or password is incorrect.', { cookies: [clearSignInCookie(deps.config.secureCookies)] });
  }
  // a registration made with a group invite is finished once its account has signed in (also when the emailed code
  // was used on the sign-in page instead of the registration page): its email is verified, like a person invite's
  await groupJoinFinished(deps, session.user.sub);
  if (enrolled) await recordEnrolment(deps, session.user.sub, enrolled);
  // a factor that was set up outside the site (in the user pool) is put on record the first time it is used. An emailed
  // code has only proved the mailbox: how they want to sign in from now on is asked next (routes/own-sign-in.ts), and until
  // they have said, codes by email are the second step they have, at the provider too
  else if (used && !(await deps.profiles.get(session.user.sub, { fresh: true })).mfa) await deps.profiles.patch(session.user.sub, { mfa: used === 'email' ? 'choosing' : used });
  if (begun) await tellInviter(deps, begun, item.email);
  // they are in: a link for choosing a new password is not needed any more
  await endHelp(deps, session.user.sub);
  await deps.profiles.seen(session.user.sub);
  const snap = await deps.tree.get();
  const secure = deps.config.secureCookies;
  return json(200, { user: userView({ ...session.user, ...secondStepOf(await deps.profiles.get(session.user.sub)) }, snap, deps.config.emailCodes === true) }, { cookies: [...sessionCookies(tokens, secure), clearSignInCookie(secure)] });
}

const anotherPassword = (deps: AppDeps): HttpRes => error(401, 'signin_expired', 'Another password was chosen with your invitation in the meantime. Open the link in the email again and choose your own.', { cookies: [clearSignInCookie(deps.config.secureCookies)] });

/** The invitation was taken up: whoever sent it hears of it, for a mistyped address lets a stranger in at once. Never in the way of the sign-in. */
async function tellInviter(deps: AppDeps, begun: Begun, email: string): Promise<void> {
  try {
    if (!(await deps.auth.getUser(begun.createdBy))?.isAdmin) return deps.log('inviter_not_told', { invite: begun.invite });
    const { index } = await deps.tree.get(), at = index.pos.get(begun.personId);
    await deps.notices.toAccount(begun.createdBy, { kind: 'invitation-taken-up', person: at === undefined ? '' : index.people[at].name, email });
  } catch (e) {
    deps.log('inviter_not_told', { invite: begun.invite, name: e instanceof Error ? e.name : 'unknown' });
  }
}

/** Marks a group invite's registration finished. Never in the way of a sign-in: a failure here is logged and passed over. */
async function groupJoinFinished(deps: AppDeps, sub: string): Promise<void> {
  try {
    if (await confirmGroupUse(deps.db, [sub], deps.now())) await deps.auth.markEmailVerified(sub);
  } catch (e) {
    deps.log('group_join_unrecorded', { sub, code: sqlState(e) || 'error' });
  }
}

/** Every enrolment, the first one and each after an administrator's reset, ends here; the holder is told by email. */
export async function recordEnrolment(deps: AppDeps, sub: string, mfa: 'totp' | 'email' | 'totp+email'): Promise<void> {
  await deps.profiles.patch(sub, { mfa, mfaSetAt: new Date(deps.now()).toISOString() });
  deps.log('mfa_enrolled', { sub, mfa });
  await deps.notices.toAccount(sub, mfa === 'email' ? { kind: 'email-codes-on' } : { kind: 'authenticator-set-up', emailBackup: mfa === 'totp+email' });
}

/** The sub behind a pending sign-in, for the enrolment record when no tokens were issued. */
async function subOf(deps: AppDeps, p: PendingSignIn): Promise<string | null> {
  return (await deps.auth.getUser(p.username))?.sub ?? null;
}

/** A wrong code: counted on the sign-in, which ends at the limit. */
async function wrongCode(deps: AppDeps, handle: string, item: SignInItem, message: string): Promise<HttpRes> {
  const wrong = (typeof item.wrong === 'number' ? item.wrong : 0) + 1;
  if (wrong >= MAX_WRONG_CODES) {
    await dropSignIn(deps, handle);
    deps.log('signin_code_limit', { scope: 'signin' });
    return error(429, 'too_many_attempts', 'Too many wrong codes. Please sign in again.', { cookies: [clearSignInCookie(deps.config.secureCookies)] });
  }
  await saveSignIn(deps, handle, { email: item.email, pending: item.pending, wrong, secret: item.secret, began: item.began });
  return error(400, 'invalid_code', message);
}

/** The per-account allowance of code attempts; false when today's is spent. */
export async function mayTryCode(deps: AppDeps, email: string): Promise<boolean> {
  const ok = await allowToday(deps.kv, `signin-${sha256(email).slice(0, 32)}`, 'code', MAX_CODES_PER_DAY, deps.now());
  if (!ok) deps.log('signin_code_limit', { scope: 'day' });
  return ok;
}

/** Maps what a provider step threw. `code` is handled by the caller. */
function stepFailed(deps: AppDeps, e: unknown): HttpRes {
  if (e instanceof AuthError) {
    if (e.code === 'limit') return tooMany();
    if (e.code === 'no_factor') return noCode([clearSignInCookie(deps.config.secureCookies)]);
    return startAgain(deps);
  }
  throw e;
}

export const digits = (v: unknown, min: number, max: number): string | null => {
  const code = typeof v === 'string' ? v.replace(/[\s-]/g, '') : '';
  return new RegExp(`^[0-9]{${min},${max}}$`).test(code) ? code : null;
};

export const authRoutes: Route[] = [
  open('POST', '/api/auth/register', async ({ req, deps }) => {
    const body = readJsonBody(req);
    const email = asEmail(body.email);
    const givenName = asText(body.givenName, { min: 1, max: 80, noAngles: true });
    const familyName = asText(body.familyName, { min: 1, max: 80, noAngles: true });
    const birthSurname = body.birthSurname === undefined || body.birthSurname === null ? '' : asText(body.birthSurname, { max: 80, noAngles: true });
    if (!email || givenName === null || familyName === null || birthSurname === null) {
      return error(400, 'invalid_input', 'Check your email address and names and try again.');
    }
    // The password is chosen here or with the code; when it comes now it is only checked, never kept:
    // it is sent again with the registration code (POST /api/auth/confirm), which is when it is set.
    if (body.password !== undefined && body.password !== null && body.password !== '' && !passwordOk(body.password)) return error(400, 'weak_password', WEAK_PASSWORD);

    // The invite comes first, before the identity provider is touched: without a valid one nothing
    // can be learned about which emails have accounts, and nothing is created.
    const nowMs = deps.now();
    const invited = await addressInvited(deps.db, email, nowMs);
    const invite = await findInvite(deps.db, typeof body.inviteCode === 'string' ? body.inviteCode : '', nowMs);
    // (one that the site emailed is for the address it went to: POST /api/auth/join)
    if (!invite || invite.email !== null) return error(400, 'invite_invalid', BAD_INVITE);
    const answer = async (account: string | null, code?: string | void) => {
      // Same answer either way. Only a registration that is really waiting (`account`) gets a pending record
      // that the confirmation step will accept.
      const nonce = account === null ? randomBytes(32).toString('base64url') : await noteRegistration(deps.kv, email, account, deps.now());
      return json(200, { next: 'confirm', ...codeInAnswer(deps, code) }, { cookies: [registrationCookie(nonce, deps.config.secureCookies)] });
    };
    // An address that has an emailed invitation waiting joins with that and nothing else: with any other invite, which can name
    // any address, somebody could use up the codes it gets in a day. The answer is the usual one.
    if (invited) {
      deps.log('register_address_invited');
      return answer(null);
    }
    const failed = (e: unknown): HttpRes | null => {
      if (!(e instanceof AuthError)) return null;
      if (e.code === 'limit') return tooMany();
      deps.log('register_failed', { code: e.code });
      return error(400, 'registration_failed', 'We could not complete the registration. Please try again later.');
    };

    // Spent already (a person invite), or a group link whose places are all taken. The one case that may
    // go on: the same person starting over before they have entered their code (a lost email; with a person
    // invite also in another browser). They get a fresh code; nothing else changes.
    const startingOver = async (sub: string | null): Promise<HttpRes> => {
      const account = sub ? await deps.profiles.get(sub, { fresh: true }) : null;
      const waiting = await waitingFor(deps, email);
      if (!account || account.exists !== true || account.email !== email || waiting?.id !== sub) return error(400, 'invite_invalid', BAD_INVITE);
      let code: string | void = undefined;
      try {
        code = await resendCode(deps, email, waiting);
      } catch (e) {
        const res = failed(e);
        if (res) return res;
        throw e;
      }
      return answer(waiting.id, code);
    };
    if (invite.kind === 'person' && invite.usedBy !== null) {
      const account = await deps.profiles.get(invite.usedBy, { fresh: true });
      return account.status === 'pending' ? startingOver(invite.usedBy) : error(400, 'invite_invalid', BAD_INVITE);
    }
    if (invite.kind === 'group' && invite.full) {
      // only a registration of this very address with this link that has not been finished yet, and by the rules above
      const waiting = await waitingFor(deps, email);
      const here = waiting !== null && (await deps.db.query('SELECT 1 FROM fh.invite_use WHERE account_id = $1 AND invite_id = $2', [waiting.id, invite.id])).length > 0;
      const own = here && (await ownRegistration(req, deps, email)) !== null;
      return startingOver(here && mayReplace(own, invite, waiting) && (own || (await mayHold(deps, email, invite.id))) ? waiting.id : null);
    }
    // one account per person: an invite for someone who already has one admits nobody
    if (invite.personId !== null && (await deps.db.query('SELECT 1 FROM fh.account WHERE person_id = $1', [invite.personId])).length) return error(400, 'invite_invalid', BAD_INVITE);

    const byGroup = invite.kind === 'group';
    let created: CreateUserResult;
    try {
      created = await deps.auth.createUser({ email, givenName, familyName, birthSurname }, async () => (!byGroup || (await mayHold(deps, email, invite.id))) && (await maySendCode(deps, email, byGroup)) && (await inviteMaySend(deps, invite.id)));
    } catch (e) {
      const res = failed(e);
      if (res) return res;
      throw e;
    }
    if (created.outcome === 'pending') {
      // Somebody with this address has not entered their code yet: `mayReplace` says whether that makes way.
      // What stays, stays exactly as it is: someone else's registration, an account past its code, or a user an
      // administrator made in the pool who has not signed in yet (it has no row).
      const stale = created.sub;
      const own = (await ownRegistration(req, deps, email)) !== null;
      const waiting = await waitingFor(deps, email);
      if (!waiting || waiting.id !== stale || !mayReplace(own, invite, waiting)) {
        deps.log('register_address_waiting');
        return answer(null);
      }
      if (byGroup && !own && !(await mayHold(deps, email, invite.id))) return answer(null);
      // before anything is withdrawn: without a code left to send, what waits is worth more than nothing
      if (!(await maySendCode(deps, email, byGroup))) return answer(own ? waiting.id : null);
      if (!(await deps.db.tx((q) => withdrawRegistration(q, stale, nowMs)))) return answer(null);
      await forgetRegistration(deps.kv, email);
      deps.profiles.forget(stale);
      try {
        await deps.auth.deleteUser(stale);
        created = await deps.auth.createUser({ email, givenName, familyName, birthSurname });
      } catch (e) {
        const res = failed(e);
        if (res) return res;
        throw e;
      }
    }
    // An email that already has an account, or has had its share of codes: left exactly as it was, and this invite is not spent.
    if (created.outcome !== 'created') return answer(null);

    // The invite is spent (a group invite: one of its places taken) and the account is made, tied to the
    // invite's person or, for a group invite, to nobody yet, together or not at all.
    const sub = created.sub;
    try {
      await deps.db.tx(async (q) => {
        const spent = invite.kind === 'group' ? await spendGroupInvite(q, invite.codeHash, sub, nowMs) : await spendInvite(q, invite.codeHash, sub, nowMs);
        if (!spent) throw new InviteLost();
        await insertAccount(q, { id: sub, personId: invite.personId, email, givenName, familyName, birthSurname, invitedBy: invite.createdBy, status: 'pending' }, new Date(nowMs).toISOString());
      });
    } catch (e) {
      // this registration lost (another one took the invite, or the person has an account by now):
      // the user that was just created is withdrawn again
      await deps.auth.deleteUser(sub).catch(() => undefined);
      if (e instanceof InviteLost || sqlState(e) === '23505' || sqlState(e) === '23503') return error(400, 'invite_invalid', BAD_INVITE);
      throw e;
    }
    deps.log('registered', { sub, ...(invite.personId !== null ? { personId: invite.personId } : { group: true }), invite: invite.id });
    return answer(sub, created.code);
  }),

  // The emailed registration code proves the mailbox; the password sent with it becomes the password.
  open('POST', '/api/auth/confirm', async ({ req, deps }) => {
    const body = readJsonBody(req);
    const email = asEmail(body.email);
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!email || !/^\S{4,99}$/.test(code)) return error(400, 'invalid_code', BAD_CODE);
    if (!passwordOk(body.password)) return error(400, 'weak_password', WEAK_PASSWORD);

    const own = await ownRegistration(req, deps, email);
    if (!own) return error(400, 'invalid_code', BAD_CODE);
    try {
      await deps.auth.confirm(email, code, body.password);
    } catch (e) {
      if (e instanceof AuthError) {
        if (e.code === 'limit') return tooMany();
        if (e.code === 'password') return error(400, 'weak_password', WEAK_PASSWORD);
        return error(400, 'invalid_code', BAD_CODE);
      }
      throw e;
    }
    const activated = await deps.db.query<{ id: string }>("UPDATE fh.account SET status = 'active', updated_at = $2 WHERE id = $1 AND status = 'pending' RETURNING id", [own.id, new Date(deps.now()).toISOString()]);
    for (const a of activated) deps.forgetUser(a.id);
    // a group invite's account is unlinked from the start: its registration is finished now
    const joined = await deps.db.query<{ id: string }>("SELECT id FROM fh.account WHERE id = $1 AND status = 'unlinked'", [own.id]);
    if (joined.length) await confirmGroupUse(deps.db, joined.map((a) => a.id), deps.now());
    await forgetRegistration(deps.kv, email);
    const done = clearRegistrationCookie(deps.config.secureCookies);
    // where the second step is a code by email the sign-in goes straight on to it; an authenticator is set up from the sign-in page
    const next = deps.config.emailCodes ? await carryOn(req, deps, email, body.password, { ok: true }) : null;
    return next ? { ...next, cookies: [...(next.cookies ?? []), done] } : json(200, { ok: true }, { cookies: [done] });
  }),

  // An invitation the site emailed, opened: whom it is for and who sent it, as the email said. The code comes in the body:
  // in the address it is after the `#`, which no server is sent.
  open('POST', '/api/auth/invitation', async ({ req, deps }) => {
    const invitation = await invitationView(deps, readJsonBody(req).code);
    return invitation ? json(200, { invitation }) : error(400, 'invite_invalid', BAD_INVITATION);
  }),

  // Taking it up: {code, password}. The address is the invitation's, and nothing in the request can say another. The account is
  // the invited person's, confirmed and settled, and the sign-in it begins ends with a code sent to that address: until
  // that has been entered the account is `pending` and opens nothing, and the same link may be used again to begin anew
  // (another browser, a password mistyped, or somebody else who had got hold of the link).
  open('POST', '/api/auth/join', async ({ req, deps }) => {
    const body = readJsonBody(req);
    const refuse = () => error(400, 'invite_invalid', BAD_INVITATION);
    const opened = await openInvitation(deps, body.code);
    if (!opened) return refuse();
    const { invite, person } = opened, { email } = invite, { password } = body;
    if (!passwordOk(password)) return error(400, 'weak_password', WEAK_PASSWORD);
    const taken = (why: string): HttpRes => {
      deps.log('join_refused', { invite: invite.id, why });
      return refuse();
    };
    const nowMs = deps.now(), at = new Date(nowMs).toISOString();
    try {
      // (counted by invitation, and by the codes the address is sent for signing in: nobody without this link takes either)
      if (!(await mailsLeft(deps, email))) return tooManyMails(deps);
      if (!(await allowToday(deps.kv, `join-${invite.id}`, 'code', CODES_PER_DAY, nowMs))) return tooMany();
      if (invite.usedBy !== null) {
        // the row is moved on before the password is touched, and again after: a sign-in begun with the password there was
        // finishes nothing from here on, and one that has finished keeps its password
        if (!(await beginAnew(deps.db, invite.usedBy, nowMs))) return taken('account');
        await deps.auth.setPassword(invite.usedBy, password);
        if (!(await beginAnew(deps.db, invite.usedBy, deps.now()))) {
          await clearPassword(deps, invite.usedBy, email);
          return taken('race');
        }
      } else {
        // An address or a person with an account in use: theirs stays as it is, and whoever holds the link is told no more than of any
        // link that does not work. What was begun with another invite for this address and never finished makes way.
        const waiting = await waitingFor(deps, email);
        const others = await deps.db.query<{ id: string }>('SELECT id FROM fh.account WHERE (email = $1 OR person_id = $2) AND id <> $3', [email, person.id, waiting?.id ?? '']);
        if (others.length) return taken('account');
        if (waiting && !(await dropRegistration(deps, waiting.id))) return taken('account');
        const names = splitName(person.name);
        const created = await deps.auth.createInvited({ email, givenName: names.given ?? person.name, familyName: names.surname ?? '' }, password);
        // (a user somebody made in the user pool, who has not signed in here yet: theirs)
        if (created.outcome !== 'created') return taken('user');
        const { sub } = created;
        try {
          await deps.db.tx(async (q) => {
            if (!(await spendInvite(q, invite.codeHash, sub, nowMs))) throw new InviteLost();
            await insertAccount(q, { id: sub, personId: person.id, email, givenName: names.given ?? person.name, familyName: names.surname ?? '', invitedBy: invite.createdBy, status: 'pending', settled: 'details' }, at);
            await writeAudit(q, nowMs, { sub }, { action: 'identity-confirmed', kind: 'account', target: sub, reason: '', detail: { how: 'emailed-invitation', person: person.id } });
          });
        } catch (e) {
          await deps.auth.deleteUser(sub).catch(() => undefined);
          if (e instanceof InviteLost || sqlState(e) === '23505' || sqlState(e) === '23503') return taken('race');
          throw e;
        }
        deps.log('registered', { sub, personId: person.id, invite: invite.id, emailed: true });
      }
    } catch (e) {
      if (!(e instanceof AuthError)) throw e;
      if (e.code === 'password') return error(400, 'weak_password', WEAK_PASSWORD);
      if (e.code === 'limit') return tooMany();
      return e.code === 'no_factor' ? noCode() : taken(e.code);
    }
    return (await carryOn(req, deps, email, password)) ?? json(200, { next: 'signin' });
  }),

  // "Choose a new password", from the email of an administrator's "Help them sign in again" (core/sign-in-help.ts):
  // {link, password}. The link works once; what follows is a sign-in like any other, with its code.
  open('POST', '/api/auth/new-password-link', async ({ req, deps }) => {
    const { link, password } = readJsonBody(req);
    const refuse = () => error(400, 'link_invalid', BAD_HELP_LINK);
    const sub = await helpedAccount(deps, link);
    const user = sub === null ? null : await deps.auth.getUser(sub);
    if (sub === null || !user || !user.enabled) return refuse();
    if (!passwordOk(password)) return error(400, 'weak_password', WEAK_PASSWORD);
    // of two at once one goes on
    if (!(await endHelp(deps, sub))) return refuse();
    try {
      await deps.auth.setPassword(sub, password);
    } catch (e) {
      if (!(e instanceof AuthError)) throw e;
      return e.code === 'password' ? error(400, 'weak_password', WEAK_PASSWORD) : e.code === 'limit' ? tooMany() : refuse();
    }
    deps.log('password_by_help', { sub });
    await deps.notices.send(user.email, { kind: 'password-reset' });
    return (await carryOn(req, deps, user.email, password)) ?? json(200, { next: 'signin' });
  }),

  // A new code replaces the one before, so only the browser that registered may ask for one (the same browser the
  // code counts in), and only so often. The answer is the same whether anything was sent or not.
  open('POST', '/api/auth/resend', async ({ req, deps }) => {
    const email = asEmail(readJsonBody(req).email);
    let code: string | void = undefined;
    const own = email ? await ownRegistration(req, deps, email) : null;
    if (email && own) {
      try {
        code = await resendCode(deps, email, own);
      } catch (e) {
        if (!(e instanceof AuthError)) throw e;
      }
    }
    return json(200, { ok: true, ...codeInAnswer(deps, code) });
  }),

  open('POST', '/api/auth/login', async ({ req, deps }) => {
    const body = readJsonBody(req);
    const email = asEmail(body.email);
    const password = typeof body.password === 'string' && body.password.length >= 1 && body.password.length <= 256 ? body.password : null;
    const refuse = () => error(401, 'invalid_credentials', 'Email or password is incorrect.');
    if (!email || password === null) return refuse();
    // (asked before the password is looked at, since a right one would send another; only right ones are counted)
    if (!(await mailsLeft(deps, email))) return tooManyMails(deps);
    let found: { pending: PendingSignIn; began?: string };
    try {
      found = await checkPassword(deps, email, password);
    } catch (e) {
      if (e instanceof AuthError) {
        if (e.code === 'limit') return tooMany();
        if (e.code === 'no_factor') return noCode();
        return refuse();
      }
      throw e;
    }
    return waitForStep(req, deps, email, found.pending, found.began);
  }),

  // Where the sign-in of this browser stands (the page was reloaded, or the phone came back from
  // the authenticator app). Tells nothing without the handle cookie.
  open('GET', '/api/auth/mfa', async ({ req, deps }) => {
    const found = await loadSignIn(req, deps);
    if (!found) return error(404, 'no_signin', 'There is no sign-in in progress.');
    return json(200, stepView(found.item.pending));
  }),

  // A sign-in with a temporary password (an account an administrator made directly in the user
  // pool, or an invited person using their emailed code here): the person chooses their own
  // password. That is still only the first factor: the answer is the two-factor step, and no
  // session cookie is set here or anywhere before it.
  open('POST', '/api/auth/new-password', async ({ req, deps }) => {
    const found = await loadSignIn(req, deps);
    if (!found) return startAgain(deps);
    const { handle, item } = found;
    if (item.pending.step !== 'password') return error(409, 'not_expected', 'This sign-in is not waiting for a new password.');
    const password = readJsonBody(req).password;
    if (!passwordOk(password)) return error(400, 'weak_password', WEAK_PASSWORD);
    try {
      let next = await deps.auth.newPassword(item.pending, password);
      if (next.step === 'choose' && !next.factors.includes('totp')) next = await deps.auth.chooseFactor(next, 'email');
      if (next.step === 'email') await countMail(deps, item.email);
      await saveSignIn(deps, handle, { email: item.email, pending: next, wrong: 0 });
      return json(200, stepView(next));
    } catch (e) {
      if (e instanceof AuthError && e.code === 'password') return error(400, 'weak_password', WEAK_PASSWORD);
      if (e instanceof AuthError && e.code !== 'limit') await dropSignIn(deps, handle);
      return stepFailed(deps, e);
    }
  }),

  // The second factor: the code from the authenticator app or from the email.
  open('POST', '/api/auth/mfa/code', async ({ req, deps }) => {
    const found = await loadSignIn(req, deps);
    if (!found) return startAgain(deps);
    const { handle } = found;
    let { item } = found;
    if (item.pending.step === 'password') return error(409, 'password_required', 'Choose a new password first.');
    if (item.pending.step === 'setup') return error(409, 'setup_required', 'Set up two-factor sign-in first.');
    const byEmail = item.pending.step === 'email';
    const bad = byEmail ? BAD_EMAIL_CODE : BAD_TOTP;
    const code = byEmail ? digits(readJsonBody(req).code, 4, 10) : digits(readJsonBody(req).code, 6, 6);
    // another password was chosen since, with the invitation that made this account: only a sign-in with that one finishes it
    // (`signedIn` decides; here it is said before a code is used up)
    const begun = await begunAt(deps.db, item.email);
    if (begun && begun.at !== item.began) {
      await dropSignIn(deps, handle);
      return anotherPassword(deps);
    }
    if (!(await mayTryCode(deps, item.email))) return tooMany();
    if (code === null) return wrongCode(deps, handle, item, bad);
    try {
      if (item.pending.step === 'choose') {
        // a code was typed, so the authenticator it is; the provider's session moves on, keep it
        const pending = await deps.auth.chooseFactor(item.pending, 'totp');
        item = { ...item, pending };
        await saveSignIn(deps, handle, { email: item.email, pending, wrong: item.wrong, began: item.began });
      }
      const next = await deps.auth.answerCode(item.pending, code);
      if ('idToken' in next) return await signedIn(deps, handle, item, next, undefined, byEmail ? 'email' : 'totp');
      await saveSignIn(deps, handle, { email: item.email, pending: next, wrong: item.wrong, began: item.began });
      return json(200, stepView(next));
    } catch (e) {
      if (e instanceof AuthError && e.code === 'code') return wrongCode(deps, handle, item, bad);
      if (e instanceof AuthError && e.code !== 'limit') await dropSignIn(deps, handle);
      return stepFailed(deps, e);
    }
  }),

  // "Use an emailed code instead": only for a member who has both factors, and only before a code was tried.
  open('POST', '/api/auth/mfa/email', async ({ req, deps }) => {
    const found = await loadSignIn(req, deps);
    if (!found) return startAgain(deps);
    const { handle, item } = found;
    if (item.pending.step === 'password') return error(409, 'password_required', 'Choose a new password first.');
    if (item.pending.step !== 'choose' || !item.pending.factors.includes('email')) {
      return error(409, 'email_code_unavailable', 'An emailed code is not available for this sign-in. Sign in again to choose it.');
    }
    if (!(await mayTryCode(deps, item.email))) return tooMany();
    // (counted apart: the app they have goes on signing them in)
    if (!(await countMail(deps, item.email, 'chosen-mail'))) return tooManyMails(deps);
    try {
      const pending = await deps.auth.chooseFactor(item.pending, 'email');
      await saveSignIn(deps, handle, { email: item.email, pending, wrong: item.wrong, began: item.began });
      return json(200, stepView(pending));
    } catch (e) {
      if (e instanceof AuthError && e.code !== 'limit') await dropSignIn(deps, handle);
      return stepFailed(deps, e);
    }
  }),

  // Enrolment, authenticator app: hands out the secret key (once per sign-in; a reload gets the same one).
  // The key goes to the page in this response body only: never into a URL, a cookie or a log line.
  open('POST', '/api/auth/mfa/setup/totp', async ({ req, deps }) => {
    const found = await loadSignIn(req, deps);
    if (!found) return startAgain(deps);
    const { handle, item } = found;
    if (item.pending.step !== 'setup' || !item.pending.factors.includes('totp')) return error(409, 'not_in_setup', 'Two-factor sign-in is already set up.');
    const answer = (secret: string) => json(200, { secret, account: item.email, issuer: deps.config.siteTitle });
    if (typeof item.secret === 'string') return answer(item.secret);
    try {
      const { secret, pending } = await deps.auth.beginTotp(item.pending);
      await saveSignIn(deps, handle, { email: item.email, pending, wrong: item.wrong, secret });
      return answer(secret);
    } catch (e) {
      if (e instanceof AuthError && e.code !== 'limit') await dropSignIn(deps, handle);
      return stepFailed(deps, e);
    }
  }),

  // Enrolment, authenticator app: the first code proves the app has the key. This is a second factor
  // succeeding, so when the provider answers with tokens the member is signed in.
  open('POST', '/api/auth/mfa/setup/verify', async ({ req, deps }) => {
    const found = await loadSignIn(req, deps);
    if (!found) return startAgain(deps);
    const { handle, item } = found;
    if (item.pending.step !== 'setup' || typeof item.secret !== 'string') return error(409, 'not_in_setup', 'Start setting up the authenticator app first.');
    const body = readJsonBody(req);
    const code = digits(body.code, 6, 6);
    if (!(await mayTryCode(deps, item.email))) return tooMany();
    if (code === null) return wrongCode(deps, handle, item, BAD_TOTP);
    try {
      const next = await deps.auth.finishTotp(item.pending, code);
      if (next !== 'again' && 'idToken' in next) return await signedIn(deps, handle, item, next, 'totp');
      // enrolled, but the provider wants the member to sign in (or answer one more step) with it
      const sub = await subOf(deps, item.pending);
      if (sub) await recordEnrolment(deps, sub, 'totp');
      if (next === 'again') {
        await dropSignIn(deps, handle);
        return json(200, { next: 'signin' }, { cookies: [clearSignInCookie(deps.config.secureCookies)] });
      }
      await saveSignIn(deps, handle, { email: item.email, pending: next, wrong: 0 });
      return json(200, stepView(next));
    } catch (e) {
      if (e instanceof AuthError && e.code === 'code') return wrongCode(deps, handle, item, BAD_TOTP);
      if (e instanceof AuthError && e.code !== 'limit') await dropSignIn(deps, handle);
      return stepFailed(deps, e);
    }
  }),

  open('POST', '/api/auth/refresh', async ({ req, deps }) => {
    const secure = deps.config.secureCookies;
    // a browser that had a session learns here that it is over; one that never had any has nothing to forget
    const had = Boolean(req.cookies[REFRESH_COOKIE] || req.cookies[ID_COOKIE]);
    const refuse = () => error(401, 'unauthorized', 'Please sign in.', { cookies: clearSessionCookies(secure), ...(had ? { headers: FORGET_COPIES } : {}) });
    const refreshToken = req.cookies[REFRESH_COOKIE];
    if (!refreshToken || refreshToken.length > 8192) return refuse();
    let session;
    try {
      session = await deps.sessions.begin(await deps.auth.refresh(refreshToken), refreshToken);
    } catch (e) {
      if (e instanceof AuthError) return e.code === 'limit' ? tooMany() : refuse();
      throw e;
    }
    if (!session.ok) return refuse();
    await deps.profiles.seen(session.user.sub);
    const snap = await deps.tree.get();
    return json(200, { user: userView(session.user, snap, deps.config.emailCodes === true) }, { cookies: sessionCookies(session.tokens, secure) });
  }),

  // Deliberately callable without a valid session: it only ever ends the caller's own session,
  // and it must work when the ID token has already expired.
  open('POST', '/api/auth/logout', async ({ req, deps }) => {
    const refreshToken = req.cookies[REFRESH_COOKIE];
    if (refreshToken && refreshToken.length <= 8192) {
      try {
        await deps.auth.revoke(refreshToken);
      } catch (e) {
        // the cookies are cleared regardless; the token stays good until it is revoked or runs out
        deps.log('logout_revoke_failed', { name: e instanceof Error ? e.name : 'unknown' });
      }
    }
    return json(200, { ok: true }, { cookies: clearSessionCookies(deps.config.secureCookies), headers: FORGET_COPIES });
  }),

  // One answer, and after one time: sending a code takes longer than finding that there is nobody to send one to, or
  // that the last code is too recent (it still works, and is in the mailbox already).
  open('POST', '/api/auth/forgot', async ({ req, deps }) => {
    const email = asEmail(readJsonBody(req).email);
    return inSteps(deps, async () => {
      try {
        if (email && (await maySendReset(req, deps, email))) await deps.auth.forgot(email);
      } catch (e) {
        if (!(e instanceof AuthError)) throw e;
        // nothing was sent: they need not wait to try again
        if (email) await sendResetAgain(deps, email);
        deps.log('forgot_failed', { code: e.code });
      }
      return json(200, { ok: true });
    });
  }),

  open('POST', '/api/auth/reset', async ({ req, deps }) => {
    const body = readJsonBody(req);
    const email = asEmail(body.email);
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!passwordOk(body.password)) return error(400, 'weak_password', WEAK_PASSWORD);
    const refuse = () => error(400, 'invalid_code', 'That code did not work. Ask for a new one and try again, or wait an hour if you have tried many times.');
    if (!email || !/^[0-9A-Za-z]{4,12}$/.test(code)) return refuse();
    try {
      await deps.auth.reset(email, code, body.password);
    } catch (e) {
      if (e instanceof AuthError) {
        // (the limit on attempts too, which only an address with an account runs into)
        if (e.code === 'password') return error(400, 'weak_password', WEAK_PASSWORD);
        return refuse();
      }
      throw e;
    }
    // only after a reset that went through (its code proved the mailbox)
    await deps.notices.send(email, { kind: 'password-reset' });
    return json(200, { ok: true });
  }),
];
