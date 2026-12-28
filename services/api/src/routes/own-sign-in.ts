/**
 * /api/auth/* for somebody who is signed in: how they sign in from now on (codes by email or an authenticator app), their password
 * and their address. Under /api/auth because each needs the session's own refresh token, whose cookie goes nowhere else.
 *
 * THE RULE for whatever changes how an account is signed in to: an open session is not enough. A browser left open, or a
 * cookie taken from one, must not be able to put another app on the account, which would open "Forgot your password?" to the mailbox
 * and with it the account. So the person gives the password they have, or has signed in just now (`FRESH_SEC`; the time of the
 * sign-in itself, which a renewed token keeps). Every route here goes through `proved`, but for the two that take the
 * password anyway and the answer "codes by email are fine", which changes nothing at the provider.
 *
 * Every call acts on the account of the verified session (`user.sub`), and the provider refuses a refresh token of another
 * (ports.ts): two people's cookies in one request do nothing.
 */
import { createHash } from 'node:crypto';
import { ADDRESS_ASKS_PER_DAY, askAddress, confirmAddress, putBack } from '../core/address-change';
import { allowToday } from '../core/rate';
import { REFRESH_COOKIE, clearSessionCookies } from '../core/session';
import type { SessionUser } from '../core/types';
import { asEmail, passwordOk } from '../core/validate';
import type { AppDeps } from '../deps';
import type { HttpReq, HttpRes } from '../http';
import { error, json, readJsonBody } from '../http';
import { AuthError } from '../ports';
import { BAD_TOTP, WEAK_PASSWORD, digits, inSteps, maySendCode, mayTryCode, recordEnrolment, tooMany } from './auth';
import type { Route } from './types';
import { open, signedIn } from './types';

/** A sign-in this recent stands for the password: the first one of all goes straight on to the choice. */
export const FRESH_SEC = 15 * 60;

const sessionOver = (): HttpRes => error(401, 'expired', 'Please sign in again.');
const wrongPassword = (): HttpRes => error(400, 'wrong_password', 'That is not your password now.');
const passwordNeeded = (): HttpRes => error(403, 'password_needed', 'Give the password you sign in with now.');
const LATER = 'That could not be done just now. Nothing was changed: try again in a little while.';

/** The session's refresh token, as the browser sent it. */
const heldBy = (req: HttpReq): string | null => {
  const held = req.cookies[REFRESH_COOKIE];
  return held && held.length <= 8192 ? held : null;
};

/** Whether whoever asks has shown just now that they may change how this account is signed in to: null when they have, else the refusal. `always`: the password itself, however recent the sign-in. Guesses are counted with the codes of the day. */
async function proved(req: HttpReq, deps: AppDeps, user: SessionUser, held: string, current: unknown, always = false): Promise<HttpRes | null> {
  if (!always) {
    const session = await deps.sessions.fromRequest(req);
    const at = session.ok && session.claims.sub === user.sub ? session.claims.authTime : undefined;
    // (a token that does not say when is no recent one)
    if (at !== undefined && deps.now() / 1000 - at < FRESH_SEC) return null;
  }
  if (current === undefined) return passwordNeeded();
  if (typeof current !== 'string' || !current || current.length > 256) return wrongPassword();
  if (!(await mayTryCode(deps, user.email))) return tooMany();
  try {
    return (await deps.auth.checkPassword(user.sub, held, current)) ? null : wrongPassword();
  } catch (e) {
    return refusal(e);
  }
}

function refusal(e: unknown): HttpRes {
  if (!(e instanceof AuthError)) throw e;
  if (e.code === 'limit') return tooMany();
  if (e.code === 'no_factor') return error(502, 'no_code', LATER);
  return sessionOver();
}

/** That an app's setup was begun by somebody who had shown it, in this browser, a moment ago. */
const begunKey = (sub: string, held: string) => ({ pk: `APPSETUP#${sub}`, sk: createHash('sha256').update(held, 'utf8').digest('hex') });

export const ownSignInRoutes: Route[] = [
  // "How do you want to sign in from now on?": {choice: "email", current?}. Asked once, after the first emailed code (`user.choose`),
  // and to be changed at any time. Until it is answered codes by email are what the account has: answering so only writes it down.
  // For somebody with an authenticator app it is a change, in place of the app. (The other answer is the next two routes.)
  signedIn('POST', '/api/auth/second-step', async ({ req, user, deps }) => {
    const { choice, current } = readJsonBody(req);
    if (choice !== 'email') return error(400, 'invalid_input', 'choice is "email". An authenticator app is set up with /api/auth/app/setup.');
    if (deps.config.emailCodes !== true) return error(409, 'email_code_unavailable', 'This site cannot email sign-in codes yet. Use an authenticator app.');
    const { mfa } = await deps.profiles.get(user.sub, { fresh: true });
    if (mfa === 'choosing') {
      await deps.profiles.patch(user.sub, { mfa: 'email', mfaSetAt: new Date(deps.now()).toISOString() });
      deps.log('mfa_enrolled', { sub: user.sub, mfa: 'email' });
    } else if (mfa !== 'email') {
      const held = heldBy(req);
      if (!held) return sessionOver();
      const no = await proved(req, deps, user, held, current);
      if (no) return no;
      try {
        await deps.auth.useEmailCodes(user.sub);
      } catch (e) {
        return refusal(e);
      }
      await recordEnrolment(deps, user.sub, 'email');
    }
    return json(200, { ok: true, mfa: 'email' });
  }),

  // An authenticator app, in place of codes by email (or of the app there is): {current?} → its key, in this body only. Nothing has
  // changed until its first code was seen.
  signedIn('POST', '/api/auth/app/setup', async ({ req, user, deps }) => {
    const held = heldBy(req);
    if (!held) return sessionOver();
    const no = await proved(req, deps, user, held, readJsonBody(req).current);
    if (no) return no;
    try {
      const { secret } = await deps.auth.beginApp(user.sub, held);
      await deps.kv.put({ ...begunKey(user.sub, held), type: 'app-setup', ttl: Math.floor(deps.now() / 1000) + FRESH_SEC });
      return json(200, { secret, account: user.email, issuer: deps.config.siteTitle, canEmail: deps.config.emailCodes === true });
    } catch (e) {
      return refusal(e);
    }
  }),

  // {code, emailBackup?}: the first code of the app. From then on it is the second step, in place of emailed codes unless
  // `emailBackup` keeps them beside it; the holder is told by email, as of every change of the second step.
  signedIn('POST', '/api/auth/app/verify', async ({ req, user, deps }) => {
    const held = heldBy(req);
    if (!held) return sessionOver();
    const begun = begunKey(user.sub, held);
    if (!(await deps.kv.get(begun.pk, begun.sk))) return passwordNeeded();
    const body = readJsonBody(req);
    const code = digits(body.code, 6, 6);
    const emailBackup = body.emailBackup === true && deps.config.emailCodes === true;
    if (!(await mayTryCode(deps, user.email))) return tooMany();
    if (code === null) return error(400, 'invalid_code', BAD_TOTP);
    try {
      await deps.auth.finishApp(user.sub, held, code, { emailBackup });
    } catch (e) {
      return e instanceof AuthError && e.code === 'code' ? error(400, 'invalid_code', BAD_TOTP) : refusal(e);
    }
    await deps.kv.delete(begun.pk, begun.sk);
    await recordEnrolment(deps, user.sub, emailBackup ? 'totp+email' : 'totp');
    return json(200, { ok: true, mfa: emailBackup ? 'totp+email' : 'totp' });
  }),

  // A new password by whoever knows the old one: {current, password}. ("Forgot your password?" sends nothing to
  // a mailbox that is the second step as well, so it is no way to change one that is known.)
  signedIn('POST', '/api/auth/password', async ({ req, user, deps }) => {
    const held = heldBy(req);
    if (!held) return sessionOver();
    const { current, password } = readJsonBody(req);
    if (typeof current !== 'string' || !current || current.length > 256) return wrongPassword();
    if (!passwordOk(password)) return error(400, 'weak_password', WEAK_PASSWORD);
    const no = await proved(req, deps, user, held, current, true);
    if (no) return no;
    try {
      await deps.auth.changePassword(user.sub, held, current, password);
    } catch (e) {
      return e instanceof AuthError && e.code === 'password' ? error(400, 'weak_password', WEAK_PASSWORD) : refusal(e);
    }
    await deps.notices.send(user.email, { kind: 'password-changed' });
    return json(200, { ok: true });
  }),

  // Another address: {email, current} → {ok:true}, and a code goes to it (core/address-change.ts). The answer is the same, and takes as
  // long, for an address somebody has: nothing goes there and no code will do.
  signedIn('POST', '/api/auth/address', async ({ req, user, deps }) => {
    const held = heldBy(req);
    if (!held) return sessionOver();
    if (deps.config.emailCodes !== true) return error(409, 'mail_off', 'This site cannot email new addresses yet. Ask a family administrator.');
    const body = readJsonBody(req);
    const email = asEmail(body.email);
    if (!email) return error(400, 'invalid_email', 'Enter a full email address, like name@example.org.');
    if (email === user.email) return error(400, 'same_address', 'That is your address already.');
    const no = await proved(req, deps, user, held, body.current, true);
    if (no) return no;
    if (!(await allowToday(deps.kv, user.sub, 'address', ADDRESS_ASKS_PER_DAY, deps.now()))) return error(429, 'too_many_attempts', 'That is enough changes of address for today. Try again tomorrow.');
    return inSteps(deps, async () => {
      await askAddress(deps, user.sub, user.email, email, () => maySendCode(deps, email, false));
      return json(200, { ok: true });
    });
  }),

  // The code that was sent there: {code} → {ok:true, email}. Every other session ends; this one goes on.
  signedIn('POST', '/api/auth/address/confirm', async ({ req, user, deps }) => {
    const held = heldBy(req);
    if (!held) return sessionOver();
    const code = digits(readJsonBody(req).code, 6, 6);
    const email = code === null ? null : await confirmAddress(deps, user.sub, held, code);
    return email ? json(200, { ok: true, email }) : error(400, 'invalid_code', 'That code did not work. Use the newest one, within half an hour; after five wrong ones ask for another.');
  }),

  // "This was not me", from the email to the address there was: {link}. Pressed on a page, not by opening the link (mail programs open links).
  open('POST', '/api/auth/address-back', async ({ req, deps }) => {
    try {
      if (!(await putBack(deps, readJsonBody(req).link))) return error(400, 'link_invalid', 'This link does not work any more: it has been used, or its week is over. If your address was changed and you did not do it, tell a family administrator at once.');
    } catch (e) {
      if (e instanceof AuthError) return error(502, 'no_code', LATER);
      throw e;
    }
    return json(200, { ok: true }, { cookies: clearSessionCookies(deps.config.secureCookies) });
  }),
];
