/* Api mode only: sign in (password, a new password when the first was a temporary one, then the second factor or
   setting one up), register with an invite and finish with the emailed code and a password, forgot/reset password,
   account (names, birth surname, who the account is in the tree, MCP connection and personal tokens), my
   suggestions (one that still waits can be withdrawn, or opened in its dialog again to be changed and sent:
   send-dialog.ts). Changes themselves are made on each person's page. */
import './ui.ts';
import { A, st, u, v } from './core.ts';
import { nav } from './nav.ts';
import { draw as drawQr } from './qr.ts';
import { shortAddress } from './profile-life-core.ts';
import { api, store } from './store.ts';
import { draftOf } from './stories-api.ts'; /* a story sent for review is drawn as a story (stories.ts), not as fields */
import { ACT_CAN, ACT_CANNOT, connectHtml, rightSwitch, rightsFollow, wireConnect, wireRight } from './account-connect.ts';
import { changeCard, profileOf } from './change-card.ts';
import './setup-api.ts'; /* what `User` says about the first-sign-in setup (settled, setup, unlinked) */
import { factDraftHtml, isWithdrawn, journeyDraftHtml, proposeApi } from './propose.ts';
import { againOf } from './send-dialog.ts';
import { signOutDialog } from './sign-out-dialog.ts';
import { panelAttrs, tabOf, tabsHtml, tabsLast, tabsLive, tabsWire } from './tabs.ts';
import type { Tabs, TabsDef } from './tabs.ts';
import type { FormError } from './ui.ts';
import type { OkAnswer, Relationship, ReportView, SignInStep, StoreError, Suggestion, SuggestionKind, User } from './types.ts';
import { storyPitchCard } from './story-review.ts';

/** A step of signing in as the API answers it: `SignInStep`, and "password" when the password just given was a
    temporary one (an account an administrator made): a new one is chosen before the second factor. */
export type AuthStep = Omit<SignInStep, 'next'> & { next?: SignInStep['next'] | 'password' };

/** What registering sends. The password is not part of it: it is chosen with the emailed code. */
interface Registration {
  email: string;
  givenName: string;
  familyName: string;
  birthSurname?: string;
  inviteCode: string;
}

/* The /api/auth/* calls whose shapes changed with the database of record (services/api/src/routes/auth.ts).
   None of them makes a session: `auth` tells the store not to try a refresh on 401. */
const AUTH = { auth: true };
const authApi = {
  login: (email: string, password: string): Promise<AuthStep> => api<AuthStep>('POST', '/api/auth/login', { email, password }, AUTH),
  /** where this browser's sign-in stands */
  state: (): Promise<AuthStep> => api<AuthStep>('GET', '/api/auth/mfa', undefined, AUTH),
  newPassword: (password: string): Promise<AuthStep> => api<AuthStep>('POST', '/api/auth/new-password', { password }, AUTH),
  register: (f: Registration): Promise<{ next?: string }> => api<{ next?: string }>('POST', '/api/auth/register', f, AUTH),
  /** the emailed code proves the mailbox; the password becomes the account's password */
  confirm: (email: string, code: string, password: string): Promise<OkAnswer> => api<OkAnswer>('POST', '/api/auth/confirm', { email, code, password }, AUTH),
};

/** The suggestion a list or a queue shows: a member's own or an admin's (`Suggestion`), or a report as others may see it. */
export type SuggestionShown = Suggestion | ReportView;

/** [field name, value, …]: a proposed value as the forms hold it ("born.d", "1872"). */
export type FieldPair = readonly [key: string, value: string, ...rest: unknown[]];

declare module './core.ts' {
  interface State {
    /** the step this browser's sign-in is at (the server's last answer); null when none is under way */
    signin?: AuthStep | null;
  }
  interface Views {
    /* the router hands every page its sequence number; these pages do not need it */
    login(n?: number): void;
    'signin-code'(n?: number): void;
    'signin-setup'(n?: number): void;
    /** the password was a temporary one: choose a new one */
    'signin-password'(n?: number): void;
    register(n?: number): void;
    confirm(n?: number): void;
    forgot(n?: number): void;
    reset(n?: number): void;
    /** the account page at one of its tabs (`#account-<tab>`; none: the first, or the last one shown in this visit).
        True when the page was showing already and only the tab changed: the router then leaves focus and scroll alone. */
    account(n?: number, tab?: string): boolean | void;
    /** my suggestions at one of its tabs (`#mine-<tab>`); true when it was showing already and only the tab changed */
    mine(seq: number, tab?: string): boolean | void;
  }
  interface App {
    /** [["born.d","1872"]] → {born:{d:"1872"}}; values that look like JSON arrays/objects are parsed */
    nest(pairs: readonly FieldPair[]): Record<string, unknown>;
    /** the reverse: {born:{d:"1872"}} → [["born.d","1872"]]; what is not text is written as JSON */
    flat(obj: Record<string, unknown> | null | undefined, pre?: string, out?: [string, string][]): [string, string][];
    /** "Waiting for review", "Approved", "Not accepted" */
    statusWord(s: string): string;
    /** what a suggestion says, as HTML: its report or details, attachments, proposed values and sources */
    suggestionBody(s: SuggestionShown): string;
    /** a link to the person a suggestion is about */
    personLink(s: SuggestionShown): string;
    kindWord(k: string | null | undefined): string;
  }
}

/* these pages still need everyone (people-cache.ts) */
A.wholePage(/^mine(?:-[a-z]+)?$/);
const esc = u.esc, field = u.field, val = u.val;

function isRecord(x: unknown): x is Record<string, unknown> { return typeof x === 'object' && x !== null; }
/* the buttons under `root` that match the selector */
function buttons(root: ParentNode, selector: string): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll(selector)).filter((b): b is HTMLButtonElement => b instanceof HTMLButtonElement);
}

function remember(k: string, value: string | null): void { try { if (value == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, value); } catch (e) { } }
function recall(k: string): string { try { return sessionStorage.getItem(k) || ''; } catch (e) { return ''; } }
function flash(): string { const f = st.flash; st.flash = null; return f ? '<p class="flash" role="status">' + esc(f) + '</p>' : ''; }
/* lede, inner and links are HTML */
function authPage(title: string, lede: string, inner: string, links: string): void {
  u.show('<div class="wrap auth"><div class="auth-card"><h1>' + esc(title) + '</h1>' + (lede ? '<p class="note">' + lede + '</p>' : '') + flash() + inner +
    (links ? '<p class="auth-links">' + links + '</p>' : '') + '</div></div>');
  const f = u.main.querySelector('form'); if (f) u.wireForm(f);
}
function errorFor(e: { message?: string }): FormError[] { return [{ id: '', msg: e.message || 'Something went wrong. Try again.' }]; }

/* A registration that was started in this browser and still waits for its emailed code (the API keeps it a day,
   behind a cookie the page cannot read): the email address, so that the sign-in page can point back to it. */
const REG_KEY = 'fh-reg', REG_MS = 24 * 3600 * 1000;
function regWaiting(): string {
  try {
    const j: unknown = JSON.parse(localStorage.getItem(REG_KEY) || 'null');
    if (isRecord(j) && typeof j.email === 'string' && typeof j.at === 'number' && Date.now() - j.at < REG_MS) return j.email;
    localStorage.removeItem(REG_KEY);
  } catch (e) { }
  return '';
}
function setRegWaiting(email: string | null): void {
  try { if (email) localStorage.setItem(REG_KEY, JSON.stringify({ email, at: Date.now() })); else localStorage.removeItem(REG_KEY); } catch (e) { }
}

/* ---------- sign in ---------- */
v.login = () => {
  authPage('Sign in', 'This family record is private. Sign in with the email address you registered with.',
    '<form id="f-login" class="form" novalidate>' + u.formTop() +
    field({ id: 'login-email', label: 'Email address', type: 'email', autocomplete: 'username', value: recall('fh-email'), required: true, attrs: ' inputmode="email" spellcheck="false"' }) +
    field({ id: 'login-password', label: 'Password', type: 'password', autocomplete: 'current-password', required: true }) +
    '<button class="btn" type="submit" id="login-go">Sign in</button></form>' +
    /* an unconfirmed registration is refused like any wrong password: say what is missing, without saying whose */
    '<p class="note auth-quiet" id="login-unconfirmed">Just registered? A registration has to be finished with the code we emailed before it can sign in' +
    (regWaiting() ? ': <a href="#confirm">enter your code and choose your password</a>.' : ', in the browser you registered in.') + '</p>',
    '<a href="#forgot">Forgot your password?</a><a href="#register">New here? Register with your invite</a>');
  const form = u.el('f-login', HTMLFormElement);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = val('login-email'), pw = u.el('login-password', HTMLInputElement).value, errs: FormError[] = [];
    if (!u.emailOk(email)) errs.push({ id: 'login-email', msg: email ? 'Enter a full email address, like name@example.com.' : 'Enter your email address.' });
    if (!pw) errs.push({ id: 'login-password', msg: 'Enter your password.' });
    if (u.showErrors(form, errs)) return;
    const btn = u.el('login-go'); u.busy(btn, true, 'Signing in…');
    authApi.login(email, pw).then((r) => {
      remember('fh-email', email);
      return nextStep(r); /* the password is only the first step */
    }).then(null, (e: StoreError) => {
      u.busy(btn, false);
      let errs2 = errorFor(e);
      if (e.code === 'invalid_credentials' || e.status === 401 || e.status === 400) {
        errs2 = [{ id: 'login-password', msg: (e.message || 'Email or password is incorrect.') + (regWaiting().toLowerCase() === email.toLowerCase() ? ' A registration for this address is still waiting in this browser: finish it first with the code we emailed (the link is under the form).' : '') }];
      }
      u.showErrors(form, errs2);
    });
  });
  u.title('Sign in');
};

/* ---------- sign in, second step ----------
   The password alone never signs anyone in. The server answers it with what comes next and keeps the
   sign-in waiting (for 15 minutes) behind an HttpOnly cookie; these two pages finish it. */
function nextStep(r: AuthStep): Promise<void> | undefined {
  /* only an answer that carries the user is a session: the API sends one after the second factor, never before */
  const user = r && r.user;
  if (user) {
    st.signin = null;
    /* until "Is this you?" is settled there is only the setup: the OAuth pages treat such an account as signed out */
    if (user.settled === false) { A.signedIn(user, true); return; }
    /* an MCP client may be waiting for this sign-in (GET /oauth/authorize sent the browser here) */
    return A.resumeOAuth().then((leaving) => { if (!leaving) A.signedIn(user, true); });
  }
  if (r && r.next === 'signin') { st.signin = null; go('login'); return; }
  st.signin = r;
  go(stepPage(r));
}
type SignInPage = 'login' | 'signin-code' | 'signin-setup' | 'signin-password';
/* the page a step of signing in is finished on */
function stepPage(r: AuthStep | null | undefined): SignInPage { return r && r.next === 'password' ? 'signin-password' : r && r.next === 'setup' ? 'signin-setup' : r && r.next === 'signin' ? 'login' : 'signin-code'; }
function go(name: SignInPage): void { if (nav.route() === name) v[name](); else nav.go(name); }
/* the step this browser's sign-in is at: from the answer just received, or asked again after a reload */
function signinState(): Promise<AuthStep> {
  if (st.signin) return Promise.resolve(st.signin);
  return authApi.state().then((r) => { st.signin = r; return r; });
}
/* the page is not the one this sign-in is waiting on (a reload, the back button, a step done in another tab):
   ask the server where it stands and go there */
function wrongStep(e: StoreError): boolean {
  if (e.code !== 'password_required' && e.code !== 'not_expected' && e.code !== 'setup_required' && e.code !== 'not_in_setup') return false;
  st.signin = null;
  signinState().then((s) => { go(stepPage(s)); }, (err: StoreError) => { if (!signinOver(err)) backToLogin(); });
  return true;
}
function backToLogin(msg?: string): void { st.signin = null; st.flash = msg || 'That sign-in has run out. Please sign in again.'; go('login'); }
/* true when the sign-in itself is over (too slow, too many wrong codes): back to the password */
function signinOver(e: StoreError): boolean {
  if (e.code === 'signin_expired' || e.code === 'no_signin' || e.status === 401 || e.status === 404) { backToLogin(e.code === 'no_signin' ? 'Sign in with your password first.' : e.message); return true; }
  if (e.code === 'too_many_attempts' && /sign in again/i.test(e.message || '')) { backToLogin(e.message); return true; }
  return false;
}
const LOST = 'New phone, or lost the one with your authenticator app? Ask a family administrator to reset your two-factor sign-in; you then set it up again the next time you sign in.';

v['signin-code'] = () => {
  u.loading('One moment…');
  signinState().then((s) => {
    if (stepPage(s) !== 'signin-code') { go(stepPage(s)); return; }
    const byEmail = s.factor === 'email';
    authPage(byEmail ? 'Check your email' : 'Enter your code',
      byEmail ? 'We sent a sign-in code to ' + (s.sentTo ? '<b>' + esc(s.sentTo) + '</b>' : 'your email address') + '. It can take a minute to arrive; check spam if it does not. The code works once.'
        : 'Open your authenticator app and enter the six-digit code it shows for this site.',
      '<form id="f-code" class="form" novalidate>' + u.formTop() +
      field({ id: 'mfa-code', label: byEmail ? 'Code from the email' : 'Code from the app', autocomplete: 'one-time-code', required: true, attrs: ' inputmode="numeric" spellcheck="false" maxlength="12"' }) +
      '<div class="actions"><button class="btn" type="submit" id="mfa-go">Sign in</button>' +
      (s.canEmail ? '<button class="btn quiet" type="button" id="mfa-email">Use an emailed code instead</button>' : '') + '</div></form>' +
      (byEmail ? '' : '<p class="note mfa-lost">' + (s.canEmail ? '' : 'Signed up for emailed codes as a backup? Start again and choose “Use an emailed code instead” before entering a code. ') + esc(LOST) + '</p>'),
      '<a href="#login">Start again</a>');
    const form = u.el('f-code', HTMLFormElement), input = u.el('mfa-code', HTMLInputElement);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = val('mfa-code').replace(/[\s-]/g, '');
      if (u.showErrors(form, /^[0-9]{4,10}$/.test(code) ? [] : [{ id: 'mfa-code', msg: byEmail ? 'Enter the code from the email: digits only.' : 'Enter the six digits your authenticator app shows.' }])) return;
      const btn = u.el('mfa-go'); u.busy(btn, true, 'Checking…');
      store.mfa.code(code).then(nextStep).then(null, (err: StoreError) => {
        if (signinOver(err) || wrongStep(err)) return;
        u.busy(btn, false);
        /* after a code has been tried, the emailed code needs a fresh sign-in */
        const alt2 = u.$('mfa-email'); if (alt2 && err.code === 'invalid_code') { alt2.remove(); st.signin = { next: 'code', factor: 'totp', canEmail: false }; }
        u.showErrors(form, [{ id: err.code === 'invalid_code' ? 'mfa-code' : '', msg: err.message || 'That code did not work.' }]);
        input.select();
      });
    });
    const alt = u.$('mfa-email');
    if (alt) alt.addEventListener('click', () => {
      u.busy(alt, true, 'Sending…');
      store.mfa.emailInstead().then(nextStep).then(null, (err: StoreError) => { if (signinOver(err) || wrongStep(err)) return; u.busy(alt, false); u.showErrors(form, errorFor(err)); });
    });
    input.focus();
    u.title(byEmail ? 'Check your email' : 'Enter your code');
  }, (e: StoreError) => { if (!signinOver(e)) u.problem('Sign in', e); });
};

function groups(key: string): string { return key.replace(/(.{4})/g, '$1 ').trim(); }
v['signin-setup'] = () => {
  u.loading('One moment…');
  signinState().then((s) => {
    if (s.next !== 'setup') { go(stepPage(s)); return; }
    const email = (s.factors || []).indexOf('email') >= 0;
    authPage('Set up two-factor sign-in',
      'Everyone signs in here with a password and a second step, so that a guessed or leaked password is not enough to open the family record. Set yours up now; it takes a couple of minutes and is asked for at each sign-in.',
      '<form id="f-setup" class="form" novalidate>' + u.formTop() +
      '<section class="mfa-step"><h2 class="h3">1. Add this site to an authenticator app</h2>' +
      '<p class="note">Use any authenticator app on your phone (Google Authenticator, Microsoft Authenticator, 1Password, Authy and the like). In the app choose “add account”, then scan this code.</p>' +
      '<div class="mfa-qr" id="mfa-qr"></div>' +
      '<details class="mfa-key"><summary>Can’t scan it? Enter the key by hand</summary><div id="mfa-key-box"></div></details></section>' +
      '<section class="mfa-step"><h2 class="h3">2. Enter the code the app shows</h2>' +
      field({ id: 'setup-code', label: 'Six-digit code', autocomplete: 'one-time-code', required: true, hint: 'It changes every 30 seconds.', attrs: ' inputmode="numeric" spellcheck="false" maxlength="7"' }) +
      (email ? '<div class="mfa-backup"><label class="ck" for="setup-backup"><input type="checkbox" id="setup-backup" aria-describedby="setup-backup-hint"> Also let me sign in with a code sent by email when my phone is not to hand</label><p class="hint" id="setup-backup-hint">With this on, a forgotten password can no longer be reset by email (the same mailbox would open both locks): an administrator helps instead.</p></div>' : '') +
      '<button class="btn" type="submit" id="setup-go">Turn on two-factor sign-in</button></section></form>' +
      (email ? '<section class="mfa-step mfa-alt"><h2 class="h3">No authenticator app?</h2><p class="note">You can have a code emailed to you at each sign-in instead. It is slower, and if you forget your password an administrator has to help, because a reset code cannot go to the same mailbox.</p>' +
        '<button class="btn quiet" type="button" id="setup-email">Email me a code each time instead</button><p class="field-err" id="setup-email-err" hidden></p></section>' : ''),
      '<a href="#login">Start again</a>');
    const form = u.el('f-setup', HTMLFormElement);
    const keyP = store.mfa.setupTotp();
    Promise.all([u.whileLoading(u.el('mfa-qr'), 'Preparing your key…', keyP, { shape: 'panel', height: 220 }), u.whileLoading(u.el('mfa-key-box'), 'Preparing your key…', keyP, { shape: 'note' })]).then(([k]) => {
      const qr = u.$('mfa-qr'), box = u.$('mfa-key-box'); if (!qr || !box) return;
      /* The key stays in this page: the picture is drawn here (qr.ts), nothing is fetched and no link carries it. */
      const label = encodeURIComponent(k.issuer) + ':' + encodeURIComponent(k.account);
      const uri = 'otpauth://totp/' + label + '?secret=' + k.secret + '&issuer=' + encodeURIComponent(k.issuer) + '&algorithm=SHA1&digits=6&period=30';
      qr.innerHTML = '<canvas id="mfa-canvas" role="img" aria-label="QR code holding your authenticator key. If you cannot scan it, use the key below."></canvas>';
      try { drawQr(u.el('mfa-canvas', HTMLCanvasElement), uri, 232); } catch (err) {
        qr.innerHTML = '<p class="note">The picture could not be drawn here. Enter the key by hand instead.</p>';
        const byHand = u.main.querySelector('.mfa-key'); if (byHand instanceof HTMLDetailsElement) byHand.open = true;
      }
      box.innerHTML = '<dl class="mfa-dl"><dt>Account name</dt><dd>' + esc(k.account) + '</dd><dt>Key</dt><dd><code id="mfa-key" class="mfa-code">' + esc(groups(k.secret)) + '</code></dd><dt>Type</dt><dd>Time-based, 6 digits</dd></dl>' +
        '<button class="btn quiet small" type="button" id="mfa-copy">Copy the key</button><span class="note" id="mfa-copied" role="status"></span>' +
        '<p class="note">Treat the key like a password: anyone who has it can make your codes. It is shown only now.</p>';
      u.el('mfa-copy').addEventListener('click', () => {
        const done = (ok: boolean): void => { u.el('mfa-copied').textContent = ok ? ' Copied.' : ' Select the key and copy it.'; };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(k.secret).then(() => { done(true); }, () => { done(false); }); else done(false);
      });
    }, (e: StoreError) => { if (!signinOver(e) && !wrongStep(e)) u.showErrors(form, errorFor(e)); });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = val('setup-code').replace(/[\s-]/g, '');
      if (u.showErrors(form, /^[0-9]{6}$/.test(code) ? [] : [{ id: 'setup-code', msg: 'Enter the six digits your authenticator app shows for this site.' }])) return;
      const btn = u.el('setup-go'), backup = u.$('setup-backup', HTMLInputElement); u.busy(btn, true, 'Checking…');
      store.mfa.setupVerify(code, backup && backup.checked).then((r) => {
        if (r.next === 'signin') st.flash = 'Two-factor sign-in is set up. Sign in once more to finish.';
        return nextStep(r);
      }).then(null, (err: StoreError) => {
        if (signinOver(err) || wrongStep(err)) return;
        u.busy(btn, false);
        u.showErrors(form, [{ id: err.code === 'invalid_code' ? 'setup-code' : '', msg: err.message || 'That code did not work.' }]);
      });
    });
    const alt = u.$('setup-email');
    if (alt) alt.addEventListener('click', () => {
      u.busy(alt, true, 'Saving…');
      store.mfa.setupEmail().then(() => { backToLogin('Emailed codes are on. Sign in again and we will email you your first code.'); },
        (err: StoreError) => { if (signinOver(err) || wrongStep(err)) return; u.busy(alt, false); const m = u.el('setup-email-err'); m.textContent = err.message || 'That did not work. Try again.'; m.hidden = false; });
    });
    u.title('Set up two-factor sign-in');
  }, (e: StoreError) => { if (!signinOver(e)) u.problem('Sign in', e); });
};

/* ---------- sign in with a temporary password: choose a new one ----------
   An account an administrator made directly starts with a password they handed over. It opens nothing but
   this page; the new password is still only the first step, and the second factor follows. */
v['signin-password'] = () => {
  u.loading('One moment…');
  signinState().then((s) => {
    if (s.next !== 'password') { go(stepPage(s)); return; }
    authPage('Choose a new password', 'The password you signed in with was a temporary one. Choose your own now: it replaces the temporary one at once. After that you set up two-factor sign-in.',
      '<form id="f-newpw" class="form" novalidate>' + u.formTop() +
      /* not shown: it tells a password manager which account the new password belongs to */
      '<input type="text" name="username" autocomplete="username" value="' + esc(recall('fh-email')) + '" readonly hidden>' +
      field({ id: 'new-password', label: 'New password', type: 'password', autocomplete: 'new-password', required: true, hint: esc(u.PW_RULE) }) +
      '<button class="btn" type="submit" id="newpw-go">Save my password and continue</button></form>',
      '<a href="#login">Start again</a>');
    const form = u.el('f-newpw', HTMLFormElement), input = u.el('new-password', HTMLInputElement);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const pw = input.value, pp = u.pwProblem(pw);
      if (u.showErrors(form, pp ? [{ id: 'new-password', msg: pp }] : [])) return;
      const btn = u.el('newpw-go'); u.busy(btn, true, 'Saving…');
      authApi.newPassword(pw).then(nextStep).then(null, (err: StoreError) => {
        /* run out, or never started: back to the sign-in page, which says so */
        if (signinOver(err) || wrongStep(err)) return;
        u.busy(btn, false);
        u.showErrors(form, err.code === 'weak_password' ? [{ id: 'new-password', msg: WEAK }] : errorFor(err));
      });
    });
    input.focus();
    u.title('Choose a new password');
  }, (e: StoreError) => { if (!signinOver(e)) u.problem('Sign in', e); });
};

/* ---------- register ----------
   Two pages, one path: (1) the invite and who you are; the API emails a code. (2) That code and the password
   of your choosing (v.confirm), in the same browser. Only then can the account sign in. */
const WEAK = 'That password is not strong enough. It needs at least 10 characters, with an upper-case letter, a lower-case letter and a digit. Choose another and try again.';
/* The API refuses every unusable invite with the one answer `invite_invalid` (it does not say whether the code
   is unknown, expired, used or withdrawn), so the page names the possible reasons and what to do. A code that
   cannot be one at all (codes are 12 letters and digits, without 0, O, 1, I and L) gets its own wording. */
const INVITE_REFUSED = 'That invite cannot be used. It may have expired, have been used already, be full, have been withdrawn, or be mistyped. Check it against the message you were sent; if it still does not work, ask the person who invited you for a new one.';
const INVITE_MALFORMED = 'That is not a complete invite code. A code has 12 letters and digits, and never 0, O, 1, I or L. Copy it again from the message you were sent, or open the link in that message; if it still does not work, ask the person who invited you for a new one.';
/* what was typed or pasted: a bare code, or the whole invite link */
function inviteCode(typed: string): string { const m = /(?:#register-|\/invite\/?#)([A-Za-z0-9-]{8,60})/.exec(typed); return (m ? m[1] : typed).trim(); }
function inviteMalformed(code: string): boolean { return !/^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{12}$/.test(code.toUpperCase().replace(/[^A-Z0-9]/g, '')); }

v.register = () => {
  const invited = recall('fh-invite');
  authPage('Register', 'Relatives join by invitation. An administrator makes each invite, for one person or for a group of relatives, and every invite expires.' +
    (invited ? ' The code from your invite link is filled in below.' : ' Open the link in your invitation, or paste the link or the code below.'),
    '<p class="eyebrow">Step 1 of 2 · your invite and your name</p>' +
    '<form id="f-reg" class="form" novalidate>' + u.formTop() +
    field({ id: 'reg-invite', label: 'Invite link or code', required: true, autocomplete: 'off', value: invited, attrs: ' spellcheck="false" autocapitalize="characters"', hint: 'The one an administrator sent you, for you alone. Capitals and dashes do not matter.' }) +
    field({ id: 'reg-email', label: 'Email address', type: 'email', autocomplete: 'email', required: true, hint: 'We email a code to this address to finish registering. It is also what you sign in with.', attrs: ' inputmode="email" spellcheck="false"' }) +
    '<div class="two">' + field({ id: 'reg-given', label: 'Given name', autocomplete: 'given-name', required: true, attrs: ' maxlength="80"' }) +
    field({ id: 'reg-family', label: 'Family name', autocomplete: 'family-name', required: true, attrs: ' maxlength="80"' }) + '</div>' +
    field({ id: 'reg-birth', label: 'Birth surname, if different', optional: true, autocomplete: 'off', hint: 'The surname you were born with, if you use a different one now.', attrs: ' maxlength="80"' }) +
    '<p class="note">You choose your password on the next page, together with the code from the email.</p>' +
    '<button class="btn" type="submit" id="reg-go">Email me a code</button></form>',
    '<a href="#login">Already registered? Sign in</a>' + (regWaiting() ? '<a href="#confirm">Already have the emailed code? Finish registering</a>' : ''));
  const form = u.el('f-reg', HTMLFormElement);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const f: Registration = { email: val('reg-email'), givenName: val('reg-given'), familyName: val('reg-family'), inviteCode: inviteCode(val('reg-invite')) }, birth = val('reg-birth'), errs: FormError[] = [];
    if (!f.inviteCode) errs.push({ id: 'reg-invite', msg: 'Enter the invite link or code you were sent. Nobody can register without one.' });
    if (!u.emailOk(f.email)) errs.push({ id: 'reg-email', msg: f.email ? 'Enter a full email address, like name@example.com.' : 'Enter your email address.' });
    if (!f.givenName) errs.push({ id: 'reg-given', msg: 'Enter your given name.' });
    if (!f.familyName) errs.push({ id: 'reg-family', msg: 'Enter your family name.' });
    if (u.showErrors(form, errs)) return;
    if (birth && birth.toLowerCase() !== f.familyName.toLowerCase()) f.birthSurname = birth;
    const btn = u.el('reg-go'); u.busy(btn, true, 'Sending your code…');
    authApi.register(f).then(() => {
      remember('fh-email', f.email); remember('fh-invite', null); setRegWaiting(f.email);
      st.flash = 'We emailed a code to ' + f.email + '.';
      nav.go('confirm');
    }, (e: StoreError) => {
      u.busy(btn, false);
      if (e.code === 'invite_invalid') u.showErrors(form, [{ id: 'reg-invite', msg: inviteMalformed(f.inviteCode) ? INVITE_MALFORMED : INVITE_REFUSED }]);
      else if (e.code === 'invalid_input') u.showErrors(form, [{ id: '', msg: 'Check your email address and your names: a name can have up to 80 characters and no < or >.' }]);
      else u.showErrors(form, errorFor(e));
    });
  });
  u.title('Register');
};

/* ---------- finish registering: the emailed code and a password ---------- */
v.confirm = () => {
  const waiting = regWaiting(), email = waiting || recall('fh-email');
  authPage('Finish registering', 'Enter the code we emailed' + (waiting ? ' to <b>' + esc(waiting) + '</b>' : '') + ' and choose your password. The email can take a minute to arrive; check spam if it does not.</p>' +
    '<p class="note" id="conf-same"><b>Use the same browser you registered in.</b> For your protection the code only counts in the browser, on the device, where the registration was made. If you have switched browser or device, or cleared your cookies since, <a href="#register">register again</a> here (your invite still works for you) and enter the newest code.',
    '<p class="eyebrow">Step 2 of 2 · your code and your password</p>' +
    '<form id="f-conf" class="form" novalidate>' + u.formTop() +
    field({ id: 'conf-email', label: 'Email address', type: 'email', autocomplete: 'username', value: email, required: true, attrs: ' inputmode="email" spellcheck="false"' }) +
    field({ id: 'conf-code', label: 'Code from the email', autocomplete: 'one-time-code', required: true, attrs: ' inputmode="numeric" spellcheck="false" maxlength="40"' }) +
    field({ id: 'conf-password', label: 'Choose a password', type: 'password', autocomplete: 'new-password', required: true, hint: esc(u.PW_RULE) }) +
    '<div class="actions"><button class="btn" type="submit" id="conf-go">Finish registering</button><button class="btn quiet" type="button" id="conf-resend">Send a new code</button></div></form>',
    '<a href="#register">Register again</a><a href="#login">Back to sign in</a>');
  const form = u.el('f-conf', HTMLFormElement);
  function emailErr(): FormError | null { const typed = val('conf-email'); return u.emailOk(typed) ? null : { id: 'conf-email', msg: typed ? 'Enter a full email address, like name@example.com.' : 'Enter the email address you registered with.' }; }
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const errs: FormError[] = [], ee = emailErr(), code = val('conf-code').replace(/\s+/g, ''), pw = u.el('conf-password', HTMLInputElement).value; if (ee) errs.push(ee);
    if (!code) errs.push({ id: 'conf-code', msg: 'Enter the code from the email.' });
    const pp = u.pwProblem(pw); if (pp) errs.push({ id: 'conf-password', msg: pp });
    if (u.showErrors(form, errs)) return;
    const btn = u.el('conf-go'); u.busy(btn, true, 'Finishing…');
    authApi.confirm(val('conf-email'), code, pw).then(() => {
      remember('fh-email', val('conf-email')); setRegWaiting(null);
      st.flash = 'Your account is ready. Sign in with the password you just chose; then you set up two-factor sign-in.'; nav.go('login');
    }, (e: StoreError) => {
      u.busy(btn, false);
      u.showErrors(form, e.code === 'invalid_code' ? [{ id: 'conf-code', msg: 'That code did not work. Enter the newest code we emailed, in the same browser you registered in. If you registered in another browser or on another device, or more than a day ago, register again. If this email address already has an account, sign in instead.' }] :
        e.code === 'weak_password' ? [{ id: 'conf-password', msg: WEAK }] : errorFor(e));
    });
  });
  u.el('conf-resend').addEventListener('click', () => {
    const ee = emailErr(); if (ee) { u.showErrors(form, [ee]); return; }
    const btn = u.el('conf-resend'); u.busy(btn, true, 'Sending…');
    store.resend(val('conf-email')).then(() => { u.busy(btn, false); u.clearErrors(form); u.okMsg(form, 'If you registered ' + val('conf-email') + ' in this browser, a new code is on its way (up to five a day). Only the newest code works.'); },
      (e: StoreError) => { u.busy(btn, false); u.showErrors(form, errorFor(e)); });
  });
  u.title('Finish registering');
};

/* ---------- forgot / reset password ---------- */
v.forgot = () => {
  authPage('Forgot your password?', 'We will email you a code to set a new one.</p><p class="note">If you sign in with codes sent by email, a reset code cannot be emailed to you as well: ask a family administrator to reset your two-factor sign-in first, then come back here.',
    '<form id="f-forgot" class="form" novalidate>' + u.formTop() +
    field({ id: 'fg-email', label: 'Email address', type: 'email', autocomplete: 'email', value: recall('fh-email'), required: true, attrs: ' inputmode="email" spellcheck="false"' }) +
    '<button class="btn" type="submit" id="fg-go">Email me a reset code</button></form>',
    '<a href="#reset">Already have a code?</a><a href="#login">Back to sign in</a>');
  const form = u.el('f-forgot', HTMLFormElement);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = val('fg-email');
    if (u.showErrors(form, u.emailOk(email) ? [] : [{ id: 'fg-email', msg: email ? 'Enter a full email address, like name@example.com.' : 'Enter your email address.' }])) return;
    const btn = u.el('fg-go'); u.busy(btn, true, 'Sending…');
    store.forgot(email).then(() => {
      remember('fh-email', email); st.flash = 'If an account uses ' + email + ', a reset code is on its way. Enter it below with your new password.'; nav.go('reset');
    }, (e: StoreError) => { u.busy(btn, false); u.showErrors(form, errorFor(e)); });
  });
  u.title('Forgot your password?');
};
v.reset = () => {
  authPage('Set a new password', '',
    '<form id="f-reset" class="form" novalidate>' + u.formTop() +
    field({ id: 'rs-email', label: 'Email address', type: 'email', autocomplete: 'username', value: recall('fh-email'), required: true, attrs: ' inputmode="email" spellcheck="false"' }) +
    field({ id: 'rs-code', label: 'Reset code from the email', autocomplete: 'one-time-code', required: true, attrs: ' inputmode="numeric" spellcheck="false"' }) +
    field({ id: 'rs-password', label: 'New password', type: 'password', autocomplete: 'new-password', required: true, hint: esc(u.PW_RULE) }) +
    '<button class="btn" type="submit" id="rs-go">Set my new password</button></form>',
    '<a href="#forgot">Send a new code</a><a href="#login">Back to sign in</a>');
  const form = u.el('f-reset', HTMLFormElement);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = val('rs-email'), code = val('rs-code').replace(/\s+/g, ''), pw = u.el('rs-password', HTMLInputElement).value, errs: FormError[] = [];
    if (!u.emailOk(email)) errs.push({ id: 'rs-email', msg: email ? 'Enter a full email address, like name@example.com.' : 'Enter your email address.' });
    if (!code) errs.push({ id: 'rs-code', msg: 'Enter the code from the email.' });
    const pp = u.pwProblem(pw); if (pp) errs.push({ id: 'rs-password', msg: pp });
    if (u.showErrors(form, errs)) return;
    const btn = u.el('rs-go'); u.busy(btn, true, 'Saving…');
    store.reset(email, code, pw).then(() => { remember('fh-email', email); st.flash = 'Password changed. Sign in with your new password. Wherever you were signed in already, you still are: “Sign out everywhere” on your account page ends that.'; nav.go('login'); },
      (e: StoreError) => { u.busy(btn, false); u.showErrors(form, errorFor(e)); });
  });
  u.title('Set a new password');
};

/* ---------- account ----------
   One tab per part, each with its own address (#account is the first; #account-signin, -assistant, -research,
   -advanced the others), so that a part can be linked to and Back steps through the tabs. Changing tab shows one
   panel and hides the others: nothing is drawn again, so a half-typed name or an open disclosure stays as it was. */
type AcTab = 'you' | 'signin' | 'assistant' | 'research' | 'advanced';
/* [tab, its label, the id of the panel's heading] */
const AC_TABS: readonly (readonly [AcTab, string, string])[] = [['you', 'You', 'ac-you'], ['signin', 'Signing in', 'ac-sign'], ['assistant', 'AI assistant', 'ac-ai'], ['research', 'Research', 'ac-res'], ['advanced', 'Advanced', 'ac-adv']];
const AC: TabsDef = { key: 'ac', label: 'Parts of your account', tabs: AC_TABS.map(([id, label, h]) => ({ id, label, panel: 'ac-p-' + id, focus: h })), hash: (t) => (t === 'you' ? '#account' : '#account-' + t) };
v.account = (n, tab) => {
  const want = tabOf(AC, tab), showing = tabsLive(AC);
  if (showing) { showing.show(want || 'you', 'none'); return true; }
  const me: Partial<User> = st.user || {}, mcp = location.origin + '/mcp';
  const card = (id: string, title: string, inner: string): string => {
    const t = AC_TABS.find((x) => x[2] === id) || AC_TABS[0];
    return '<section class="panel ac-card"' + panelAttrs(AC, 'ac-p-' + t[0]) + '><h2 id="' + id + '" class="ac-h" tabindex="-1">' + title + '</h2>' + inner + '</section>';
  };
  const more = (summary: string, inner: string, id = ''): string => '<details class="ac-more"' + (id ? ' id="' + id + '"' : '') + '><summary>' + summary + '</summary><div class="ac-more-body">' + inner + '</div></details>';
  const tabs = tabsHtml(AC);
  u.show('<div class="wrap narrow acct pg-wide pg-tabbed"><div class="page-h"><h1>Your account</h1>' + (me.isAdmin ? '<p>You are an administrator.</p>' : '') + '</div>' + tabs + '<div class="ac-panels pg-panels">' +
    card('ac-you', 'You',
      '<div id="me-person"></div>' +
      '<form id="f-me" class="form" novalidate>' + u.formTop() +
      '<h3 class="ac-sub">Your name on this site</h3>' +
      '<div class="two">' + field({ id: 'me-given', label: 'Given name', autocomplete: 'given-name', value: me.givenName, required: true, attrs: ' maxlength="80"' }) + field({ id: 'me-family', label: 'Family name', autocomplete: 'family-name', value: me.familyName, required: true, attrs: ' maxlength="80"' }) + '</div>' +
      field({ id: 'me-birth', label: 'Birth surname, if different', optional: true, autocomplete: 'off', value: me.birthSurname, hint: 'The surname you were born with, if you use a different one now.', attrs: ' maxlength="80"' }) +
      '<div><button class="btn" type="submit" id="me-go">Save my name</button></div></form>') +
    card('ac-sign', 'Signing in',
      '<p>You sign in as <b>' + esc(me.email || '') + '</b>, with your password and then a code from your authenticator app or your email.</p>' +
      '<div class="ac-actions"><a class="btn quiet" href="#forgot">Change my password</a><button type="button" class="btn quiet" id="ac-out">Sign out</button></div>' +
      '<div class="ac-everywhere"><h3 class="ac-sub">On every device</h3><p>Lost a device, or think someone else is signed in as you? This signs you out in every browser. Changing your password does not do that by itself.</p><div class="ac-actions"><button type="button" class="btn quiet" id="ac-out-all">Sign out everywhere</button></div></div>' +
      more('Lost your phone, or forgot your password?', '<p>To change a forgotten password, choose <b>Change my password</b>: we email you a code to set a new one.</p><p>' + esc(LOST) + '</p><p><b>Sign out</b> ends your session on this browser only.</p>')) +
    card('ac-ai', 'Connect an AI assistant', connectHtml(!!me.isAdmin) + (me.isAdmin ? '<section class="ac-act" aria-labelledby="ac-act-h"><h3 class="cx-h" id="ac-act-h">What your assistants may do</h3><div id="me-act-box"></div></section>' : '')) +
    card('ac-res', 'What your assistant may research', '<div id="me-consent-box"></div>' +
      more('More about this', '<p id="me-consent-more"></p><h3 class="ac-sub" id="ac-open-h">Where research is welcome now</h3><p>Suggestions, from you or an assistant, can be sent about these parts of the family. Everything else stays closed until someone in that branch switches this on.</p><div id="open-branches" aria-labelledby="ac-open-h"></div>')) +
    card('ac-adv', 'Advanced',
      '<p>For people who set up tools by hand. Most people never need this.</p>' +
      /* the tab is its own place now, so the tokens are shown open rather than behind a disclosure */
      '<div class="ac-tokens" id="ac-tokens"><h3 class="ac-sub">Personal access tokens</h3><p>A token is a key that lets one tool reach the family record as you, without the sign-in step. It works for that alone, stops working after a year, and you can have up to ten. Give each a label so you know where it is used, and revoke any you no longer need.</p>' +
        '<form id="f-tok" class="form' + (me.isAdmin ? '' : ' inline') + '" novalidate>' + u.formTop() + field({ id: 'tok-label', label: 'Label for the new token', hint: 'For example “Claude on my laptop”.', required: true, attrs: ' maxlength="60"' }) +
        (me.isAdmin ? '<div class="tok-right">' + rightSwitch('tok-admin', 'the new token', false) + '<p class="hint" id="tok-admin-hint">Leave it off unless what uses the token is to do an administrator’s work for you. It needs “Let my assistants act as an administrator” to be on, under AI assistant.</p></div>' : '') + '<div><button class="btn" type="submit" id="tok-go">Create token</button></div></form>' +
        '<div id="tok-new" hidden></div><div id="tok-list"></div></div>') +
    '</div></div>');
  const shown = tabsWire(AC, want || tabsLast(AC) || 'you', !want);
  const form = u.el('f-me', HTMLFormElement); u.wireForm(form);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = { givenName: val('me-given'), familyName: val('me-family'), birthSurname: val('me-birth') }, errs: FormError[] = [];
    if (!f.givenName) errs.push({ id: 'me-given', msg: 'Enter your given name.' });
    if (!f.familyName) errs.push({ id: 'me-family', msg: 'Enter your family name.' });
    if (u.showErrors(form, errs)) return;
    const btn = u.el('me-go'); u.busy(btn, true, 'Saving…');
    store.updateMe(f).then((user) => { u.busy(btn, false); if (user) st.user = user; A.drawHeader(); u.okMsg(form, 'Saved.'); }, (e: StoreError) => { u.busy(btn, false); u.showErrors(form, errorFor(e)); });
  });
  drawConsent();
  drawActing();
  drawOpen();
  /* "Make a token" (an assistant that cannot do the sign-in step): over to Advanced, at the box for the label */
  wireConnect(mcp, () => { shown.show('advanced', 'push'); u.el('tok-label').focus(); });
  u.el('ac-out').addEventListener('click', () => { A.signOut(); });
  const outAll = u.el('ac-out-all');
  outAll.addEventListener('click', () => {
    signOutDialog({ title: 'Sign out everywhere?', body: '<p>You will have to sign in again on every device, this one included, with your password and your second step.</p>',
      tick: 'Also disconnect my assistants and personal tokens', opener: outAll, run: (assistants) => store.signOutEverywhere(assistants),
      done: (assistants) => { A.signedOut(assistants ? 'You are signed out everywhere, and your assistants and personal tokens are disconnected.' : 'You are signed out everywhere. Your assistants and personal tokens still work.'); } });
  });
  drawMe();
  drawTokens();
  const tf = u.el('f-tok', HTMLFormElement);
  tf.addEventListener('submit', (e) => {
    e.preventDefault();
    const label = val('tok-label');
    if (u.showErrors(tf, label ? [] : [{ id: 'tok-label', msg: 'Give the token a label so you can tell it apart later.' }])) return;
    const btn = u.el('tok-go'), right = u.$('tok-admin'), lend = right instanceof HTMLInputElement && right.checked && !right.disabled; u.busy(btn, true, 'Creating…');
    store.createToken(label, lend).then((t) => {
      u.busy(btn, false); u.el('tok-label', HTMLInputElement).value = ''; if (right instanceof HTMLInputElement) right.checked = false;
      const box = u.el('tok-new');
      box.innerHTML = '<div class="tokbox" role="status"><p><b>Your new token for “' + esc(t.label || label) + '”.</b> Copy it now: this is the only time it is shown.</p><div class="copyrow"><label class="sr" for="tok-value">New token</label><input id="tok-value" type="text" readonly value="' + esc(t.token) + '"><button type="button" class="btn" id="tok-copy">Copy the token</button></div><button type="button" class="btn quiet small" id="tok-done">I have copied it — hide the token</button></div>';
      box.hidden = false;
      const shown = u.el('tok-value', HTMLInputElement);
      u.el('tok-copy').addEventListener('click', () => { u.copy(shown, u.el('tok-copy')); });
      u.el('tok-done').addEventListener('click', () => { box.hidden = true; box.innerHTML = ''; u.el('tok-label').focus(); });
      shown.focus(); shown.select();
      drawTokens();
    }, (e: StoreError) => { u.busy(btn, false); u.showErrors(tf, errorFor(e)); });
  });
  u.title('Your account');
  return false;
};
const CONSENT_TEXT = 'Open my branch of the family for research. Any signed-in relative, and the research agents they connect, may then send in findings about me, my ancestors and my descendants. Everything still waits for an admin to approve it, and you can switch this off at any time.';
function drawConsent(): void {
  const box = u.$('me-consent-box'); if (!box) return;
  const me: Partial<User> = st.user || {}, linked = !!me.personId, pending = linked && me.linkStatus !== 'confirmed';
  /* the switch's label is CONSENT_TEXT, word for word; the longer explanation is under "More about this" */
  box.innerHTML = '<form id="f-consent" class="form" novalidate>' + u.formTop() +
    '<label class="switch" for="me-consent"><input type="checkbox" role="switch" id="me-consent" aria-describedby="me-consent-state' + (linked ? '' : ' me-consent-hint') + '"' + (me.researchConsent ? ' checked' : '') + (linked ? '' : ' disabled') + '><span>' + esc(CONSENT_TEXT) + '</span></label>' +
    (linked ? '' : '<p class="hint" id="me-consent-hint">An administrator has to link your account to you in the tree before you can switch this on.</p>') +
    '<p class="note" id="me-consent-state">' + consentState(me) + '</p></form>';
  const more = u.$('me-consent-more');
  if (more) more.textContent = linked ? 'It is off unless you switch it on. While it is off, the record stops at second cousins of the parents at the root of the tree, and your branch stays closed to suggestions.' + (pending ? ' You can switch it on now: it takes effect once an administrator has confirmed that the person in the tree is you.' : '') : 'Consent opens the branch around the person your account is linked to, so an administrator has to make that link first.';
  const cf = u.el('f-consent', HTMLFormElement), cb = u.el('me-consent', HTMLInputElement);
  cb.addEventListener('change', () => {
    const on = cb.checked; cb.disabled = true; u.clearErrors(cf);
    store.updateMe({ researchConsent: on }).then((user) => {
      st.user = user || Object.assign({}, st.user, { researchConsent: on, researchConsentAt: new Date().toISOString() });
      drawConsent(); drawOpen();
      u.okMsg(u.el('f-consent'), !st.user.researchConsent ? 'Your branch is closed to new research.' : st.user.linkStatus === 'confirmed' ? 'Your branch is now open for research.' : 'Saved. Your branch opens for research as soon as an admin confirms that the person in the tree is you.');
    }, (e: StoreError) => {
      cb.disabled = false; cb.checked = !on;
      u.showErrors(cf, [{ id: '', msg: e.code === 'link_required' ? 'Your account is not linked to anyone in the tree yet. Ask an administrator to link it, then switch this on.' : 'Your choice was not saved: ' + (e.message || 'try again.') }]);
    });
  });
}
/* an administrator's own choice: assistants may use their rights, those they choose one by one. Turning it on is asked twice */
const ACT_WHICH = 'With this on, you choose which of your assistants may act as an administrator: each has its own switch in the list above, and you are asked when you connect a new one. Any other stays an ordinary relative’s assistant.';
function drawActing(): void {
  const box = u.$('me-act-box'); if (!box) return;
  const on = !!(st.user && st.user.assistantAdmin);
  box.innerHTML = '<form id="f-act" class="form" novalidate>' + u.formTop() +
    '<label class="switch" for="me-act"><input type="checkbox" role="switch" id="me-act" aria-describedby="me-act-can me-act-state"' + (on ? ' checked' : '') + '><span>Let my assistants act as an administrator</span></label>' +
    '<div class="ac-act-say" id="me-act-can"><p>' + ACT_WHICH + '</p><p>' + ACT_CAN + '</p><p>' + ACT_CANNOT + '</p><p>It is off unless you turn it on, and you can turn it off at any time.</p></div>' +
    '<p class="note" id="me-act-state" role="status">Currently <b>' + (on ? 'on' : 'off') + '</b>.</p></form>';
  const f = u.el('f-act', HTMLFormElement), cb = u.el('me-act', HTMLInputElement);
  const save = (to: boolean): void => {
    cb.disabled = true; u.clearErrors(f);
    store.updateMe({ assistantAdmin: to }).then((user) => {
      st.user = user || (st.user && Object.assign({}, st.user, { assistantAdmin: to }));
      drawActing(); rightsFollow();
      u.el('me-act').focus({ preventScroll: true });
      /* said in the line that is there already: nothing moves */
      u.el('me-act-state').innerHTML = to ? 'Saved. Currently <b>on</b>: the assistants you choose above may act as an administrator.' : 'Saved. Currently <b>off</b>: none of your assistants can act as an administrator.';
    }, (e: StoreError) => { cb.disabled = false; cb.checked = !to; u.showErrors(f, [{ id: '', msg: 'Your choice was not saved: ' + (e.message || 'try again.') }]); });
  };
  cb.addEventListener('change', () => {
    if (!cb.checked) { save(false); return; }
    /* it shows as on only once it is */
    cb.checked = false;
    u.ask({ title: 'Let your assistants act as an administrator?', body: '<p>' + ACT_WHICH + '</p><p>' + ACT_CAN + '</p><p>' + ACT_CANNOT + '</p><p>You can turn it off at any time.</p>', ok: 'Turn it on', cancel: 'Leave it off' }).then((yes) => {
      if (yes) { cb.checked = true; save(true); } else cb.focus({ preventScroll: true });
    });
  });
}
/* the direct lines are listed unless the answer says otherwise (it never does today) */
function notFalse(x: boolean | undefined): boolean { return x !== false; }
function drawOpen(): void {
  const at = u.$('open-branches'); if (!at) return;
  u.whileLoading(at, 'Finding the open branches…', store.researchOpen().then((r) => A.need(((r && r.branches) || []).map((b) => b.personId)).then(() => r)), { shape: 'rows', count: 3 }).then((r) => {
    const list = (r && r.branches) || [];
    const box = u.$('open-branches'); if (!box) return;
    box.innerHTML = '<ul class="plain">' + (notFalse(r.directLine) ? '<li><b>The direct lines</b> of ' + esc(u.rootsAnd()) + ': every ancestor, their spouses, and their brothers and sisters who have died.</li>' : '') +
      '<li><b>People not attached to the living family’s tree yet</b>: nobody connected to them is living, so no branch has a say over them.</li>' +
      list.map((b) => { return '<li>The branch of <a href="#p-' + esc(b.personId) + '">' + esc(b.name || st.P[b.personId]?.name || b.personId) + '</a>' + (b.since ? ' <span class="note">(open since ' + esc(u.date(b.since)) + ')</span>' : '') + ': them, their ancestors and descendants, and the spouses of those.</li>'; }).join('') + '</ul>' +
      (list.length ? '' : '<p class="note">No relative has opened a branch beyond the direct lines yet.</p>');
  }, (e: StoreError) => { const box = u.$('open-branches'); if (box) box.innerHTML = '<p class="field-err">The open branches could not be loaded: ' + esc(e.message) + '</p>'; });
}
function consentState(me: Partial<User>): string {
  if (!me.researchConsent) return 'Currently <b>off</b>' + (me.researchConsentAt ? ' (since ' + esc(u.date(me.researchConsentAt)) + ')' : '') + '.';
  const since = me.researchConsentAt ? ' since ' + esc(u.date(me.researchConsentAt)) : '';
  if (me.linkStatus !== 'confirmed') return 'Currently <b>on</b>' + since + ', but <b>your branch is not open yet</b>: it opens once an administrator has confirmed that you are the person your account is linked to.';
  return 'Currently <b>on</b>' + since + '. Your branch is open for research.';
}
/* Who this account is in the tree is settled in the first-sign-in setup (an invite or an administrator names the
   person and the member says "yes, this is me", or the member finds themselves and an administrator confirms it).
   Nothing here changes it: an administrator does, on their Users page. */
function drawMe(): void {
  const box = u.$('me-person'); if (!box) return;
  const me: Partial<User> = st.user || {}, p = me.personId && st.P[me.personId];
  if (!p) {
    box.innerHTML = '<h3 class="ac-sub">In the family tree</h3><p class="link-state pending" id="me-link-state" role="status"><b>Your account is not linked to anyone in the tree yet.</b> An administrator can link it for you. Until then, the site cannot show how you are related.</p>';
    return;
  }
  const confirmed = me.linkStatus === 'confirmed';
  box.innerHTML = '<div class="me-linked"><h3 class="ac-sub">In the family tree</h3><div class="me-row">' + u.chip(p) + '<span class="status ' + (confirmed ? 'approved' : 'pending') + '">' + (confirmed ? 'Confirmed' : 'Waiting for an administrator') + '</span></div>' +
    (confirmed ? '' : '<p class="link-state pending" id="me-link-state" role="status">An administrator still has to confirm that this is you. You can use the whole site meanwhile.</p>') +
    '<div id="me-rel" class="me-rel" aria-live="polite"></div>' +
    '<div class="ac-actions"><a class="btn quiet" href="#p-' + esc(p.id) + '">Your profile</a><a class="btn quiet" href="#my-story">Your story and pictures</a></div>' +
    '<details class="ac-more"><summary>' + (confirmed ? 'Not you?' : 'More about this') + '</summary><div class="ac-more-body">' +
    (confirmed ? '<p' + ' id="me-link-state" role="status">An administrator confirmed that this is you. If it is not, ask an administrator to put it right; it cannot be changed here.</p>' :
      '<p>You said this is you when you first signed in. Until an administrator confirms it, research consent (below) cannot open your branch. If this is not you, ask an administrator to put it right.</p>') +
    '<p>“Your story and pictures” is what you have added about your own life, and where to add more.</p></div></details></div>';
  const roots = st.ROOTS.filter((r) => { return st.P[r]; });
  if (roots.indexOf(p.id) >= 0) { u.el('me-rel').innerHTML = '<p>You are at the centre of the tree.</p>'; return; }
  u.whileLoading(u.el('me-rel'), 'Working out how you are related…', Promise.all(roots.map((r) => { return store.relationship(p.id, r).catch((): Relationship => { return { label: null, inverse: null, path: [] }; }); })), { shape: 'note' }).then((rs) => {
    const el = u.$('me-rel'); if (!el) return;
    el.innerHTML = '<ul class="plain">' + rs.map((r, i) => {
      const root = st.P[roots[i]], first = esc(String(root.name).split(' ')[0]);
      const path = (r.path || []).map((id) => { return st.P[id]; }).filter(Boolean);
      return '<li>' + (r.label ? 'To ' + first + ': <b>' + esc(r.label) + '</b>' + (path.length > 2 ? '<span class="note"> — through ' + path.slice(1, -1).map((q) => { return '<a href="#p-' + esc(q.id) + '">' + esc(q.name) + '</a>'; }).join(' → ') + '</span>' : '') : 'No relationship to ' + first + ' is recorded yet.') + '</li>';
    }).join('') + '</ul>';
  });
}
function drawTokens(): void {
  const at = u.$('tok-list'); if (!at) return;
  const mayLend = !!(st.user && st.user.isAdmin);
  u.whileLoading(at, 'Fetching your tokens…', store.tokens(), { shape: 'rows', count: 2 }).then((list) => {
    const box = u.$('tok-list'); if (!box) return;
    box.innerHTML = list.length ? '<table class="tbl"><caption class="sr">Your personal access tokens</caption><thead><tr><th scope="col">Label</th><th scope="col">Created</th><th scope="col">Last used</th><th scope="col">Expires</th>' + (mayLend ? '<th scope="col">Rights</th>' : '') + '<th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>' +
      list.map((t, i) => { return '<tr><td data-th="Label">' + esc(t.label || '(no label)') + '</td><td data-th="Created">' + esc(u.date(t.created)) + '</td><td data-th="Last used">' + esc(t.lastUsed ? u.date(t.lastUsed) : 'Never') + '</td><td data-th="Expires">' + esc(t.expires ? u.date(t.expires) : '—') + '</td>' + (mayLend ? '<td data-th="Rights">' + rightSwitch('tok-right-' + i, t.label || 'this token', t.admin === true) + '</td>' : '') + '<td><button type="button" class="btn quiet small" data-revoke="' + esc(t.id) + '" data-label="' + esc(t.label || '') + '">Revoke “' + esc(t.label || 'token') + '”</button></td></tr>'; }).join('') + '</tbody></table><p class="note" id="tok-said" role="status"></p>' : '<p class="note">You have no personal access tokens.</p>';
    list.forEach((t, i) => {
      const right = u.$('tok-right-' + i);
      if (right instanceof HTMLInputElement) wireRight(right, '“' + (t.label || 'This token') + '”', (on) => store.setTokenAdmin(t.id, on), (said) => { const p = u.$('tok-said'); if (p) p.textContent = said; });
    });
    buttons(box, '[data-revoke]').forEach((b) => {
      b.addEventListener('click', () => {
        u.ask({ title: 'Revoke this token?', body: '<p>Anything using “' + esc(b.dataset.label || 'this token') + '” will stop working straight away. This cannot be undone.</p>', ok: 'Revoke the token', cancel: 'Keep it', danger: true }).then((yes) => {
          if (!yes) return;
          u.busy(b, true, 'Revoking…');
          store.deleteToken(b.dataset.revoke || '').then(drawTokens, (e: StoreError) => { u.busy(b, false); b.insertAdjacentHTML('afterend', '<p class="field-err">' + esc(e.message) + '</p>'); });
        });
      });
    });
  }, (e: StoreError) => { const box = u.$('tok-list'); if (box) box.innerHTML = '<p class="field-err">Your tokens could not be loaded: ' + esc(e.message) + '</p>'; });
}

/* [["born.d","1872"]] → {born:{d:"1872"}}; values that look like JSON arrays/objects are parsed */
A.nest = (pairs) => {
  const out: Record<string, unknown> = {};
  pairs.forEach((p) => {
    const keys = String(p[0]).split('.').filter(Boolean);
    let o = out, value: unknown = p[1];
    if (/^[\[{]/.test(p[1])) { try { value = JSON.parse(p[1]); } catch (e) { } }
    keys.forEach((k, i) => {
      if (i === keys.length - 1) { o[k] = value; return; }
      const inner = o[k];
      if (isRecord(inner)) o = inner; else { const fresh: Record<string, unknown> = {}; o[k] = fresh; o = fresh; }
    });
  });
  return out;
};
A.flat = (obj, pre, out) => {
  const list = out || [], o = obj || {};
  Object.keys(o).forEach((k) => { const vv = o[k], key = pre ? pre + '.' + k : k; if (isRecord(vv) && !Array.isArray(vv)) A.flat(vv, key, list); else list.push([key, typeof vv === 'string' ? vv : JSON.stringify(vv)]); });
  return list;
};

/* ---------- my suggestions ---------- */
/* how a re-check came out, in words */
const OUTCOME: Record<string, string> = { found: 'Found something', nothing: 'Nothing new', partial: 'Part of an answer', blocked: 'Blocked', 'sign-in': 'Needs a sign-in', 'not online': 'Not online' };
const STATUS: Record<string, string> = { pending: 'Waiting for review', approved: 'Approved', rejected: 'Not accepted' };
A.statusWord = (s) => { return STATUS[s] || s; };
A.suggestionBody = (s) => {
  const draft = draftOf(s), fields = Object.assign({}, s.proposed);
  if (draft) delete fields.story;
  /* what the server keeps beside a story draft, and a story idea, are drawn as themselves, never as raw fields */
  for (const k of ['base', 'newStory', 'pictures', 'pitchId', 'pitch']) delete (fields as Record<string, unknown>)[k];
  const idea = (s.kind as string) === 'story-pitch' ? storyPitchCard(s as Suggestion) : '';
  /* a proposed journey reads as a journey, a proposed fact as a fact: not as their raw fields */
  const drawn = journeyDraftHtml(s) || factDraftHtml(s);
  /* one that names a record already there writes over it: that one is shown first, as it is now */
  const now = s.replaces ? { kind: s.kind, proposed: { journey: s.replaces, fact: s.replaces } } : null;
  const structured = drawn && now ? '<p class="fam-label">It changes this, as it is in the record now</p>' + (journeyDraftHtml(now) || factDraftHtml(now)) + '<p class="fam-label">As it would be</p>' + drawn : drawn;
  if (structured) { delete fields.journey; delete fields.places; delete fields.fact; delete fields.replaced; }
  const prop = A.flat(fields);
  /* a report on a help-wanted action: the answers to what it asked for, instead of the same words run together */
  let report = s.actionId ? '<p class="note">Report on <a href="#help-' + esc(s.actionId) + '">' + esc(s.actionTitle || s.actionId) + '</a></p>' + ((s.answers || []).length ? '<dl class="facts small answers">' + (s.answers || []).map((x) => { return '<dt>' + esc(x.item) + '</dt><dd>' + esc(x.answer) + '</dd>'; }).join('') + '</dl>' : '') : '';
  /* a re-check of an end of line: what was searched again and what came of it */
  if (s.wallId && s.recheck) report = '<p class="note">Re-check of <a href="#wall-' + esc(s.wallId) + '">where the trail stops for ' + esc(st.P[s.wallId]?.name || s.personName || s.wallId) + '</a></p><dl class="facts small answers">' + (s.recheck.what ? '<dt>Searched again</dt><dd>' + esc(s.recheck.what) + '</dd>' : '') + '<dt>Outcome</dt><dd>' + esc(OUTCOME[s.recheck.outcome] || s.recheck.outcome) + '</dd><dt>What it showed</dt><dd>' + esc(s.recheck.result) + '</dd></dl>';
  const extra = s.actionId || (s.wallId && s.recheck) ? s.reportNotes || '' : s.details || '';
  return report + (extra ? '<p class="sg-details">' + esc(extra) + '</p>' : '') + (A.attachmentList ? A.attachmentList(s.attachments) : '') +
    idea + (draft ? '<div class="sto-draft" data-story-draft="' + esc(s.id) + '"></div>' : '') + structured +
    (prop.length ? '<dl class="facts small">' + prop.map((p) => { return '<dt>' + esc(p[0]) + '</dt><dd>' + esc(p[1]) + '</dd>'; }).join('') + '</dl>' : '') +
    /* a story shows its sources under its text, with their numbers */
    (!draft && (s.sources || []).length ? '<p class="fam-label">Sources</p><ol class="sg-srcs">' + s.sources.map((x) => { const url = u.safeUrl(x.url); return '<li>' + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(x.title || shortAddress(url, Infinity)) + '</a>' : esc(x.title || '')) + (x.citation ? '<span class="s">' + esc(x.citation) + '</span>' : '') + (url && x.title ? '<span class="s url">' + esc(shortAddress(url, Infinity)) + '</span>' : '') + (x.quote ? '<q>' + esc(x.quote) + '</q>' : '') + '</li>'; }).join('') + '</ol>' : '');
};
A.personLink = (s) => {
  if (!s.personId) return '<span class="note">Not about one person</span>';
  const p = st.P[s.personId];
  return '<a href="#p-' + esc(s.personId) + '">' + esc((p && p.name) || s.personName || s.personId) + '</a>';
};
/* One tab for each thing that can become of a suggestion, each with how many there are, so that what is still
   waiting is seen at a glance (#mine is the first; #mine-approved, -declined, -withdrawn the others). The list is
   read once; a withdrawal reads it again and the counts follow. [tab, its label, the heading of its panel, what
   the panel says when it is empty] */
type MineTab = 'waiting' | 'approved' | 'declined' | 'withdrawn';
const MINE_TABS: readonly (readonly [MineTab, string, string, string])[] = [
  ['waiting', 'Waiting', 'Waiting for review', 'Nothing you have sent is waiting for review.'],
  ['approved', 'Approved', 'Approved', 'None of your suggestions has been approved yet.'],
  ['declined', 'Not accepted', 'Not accepted', 'None of your suggestions has been turned down.'],
  ['withdrawn', 'Withdrawn', 'Withdrawn', 'You have not withdrawn any suggestions.'],
];
const MINE: TabsDef = { key: 'mine', label: 'Your suggestions, by what became of them', tabs: MINE_TABS.map(([id, label]) => ({ id, label, panel: 'mine-p-' + id, focus: 'mine-h-' + id })), hash: (t) => (t === 'waiting' ? '#mine' : '#mine-' + t) };
function mineTabOf(s: Suggestion): MineTab { return isWithdrawn(s) ? 'withdrawn' : s.status === 'pending' ? 'waiting' : s.status === 'approved' ? 'approved' : 'declined'; }
v.mine = (seq, tab) => {
  const want = tabOf(MINE, tab), showing = tabsLive(MINE);
  if (showing) { showing.show(want || 'waiting', 'none'); return true; }
  u.show('<div class="wrap narrow mine-page pg-wide pg-tabbed"><div class="page-h"><h1>My suggestions</h1><p>Everything you have sent, newest first, with what the administrator decided. One that is still waiting can be withdrawn, or changed and sent again. To send something new, open a <a href="#people">person’s page</a>.</p></div><div id="mine-flash"></div>' + tabsHtml(MINE) +
    '<div id="mine-list" class="pg-panels">' + MINE_TABS.map(([t, , h]) => '<section class="mine-panel"' + panelAttrs(MINE, 'mine-p-' + t) + '><h2 class="h3" id="mine-h-' + t + '" tabindex="-1">' + esc(h) + '</h2><div class="mine-cards" id="mine-c-' + t + '"></div></section>').join('') + '</div></div>');
  const tabs = tabsWire(MINE, want || tabsLast(MINE) || 'waiting', !want);
  const said = st.mineSaid || undefined; st.mineSaid = null;
  drawMine(u.el('mine-list'), tabs, said);
  u.title('My suggestions');
  return false;
};
/* reads the list (again) and draws it into the page's panels (`root`, while it is on the screen); `said` is what was just done */
function drawMine(root: HTMLElement, tabs: Tabs, said?: string): void {
  const alive = (): boolean => root.isConnected;
  const asked = store.mySuggestions();
  Promise.all(MINE_TABS.map(([t]) => u.whileLoading(u.el('mine-c-' + t), 'Fetching your suggestions…', asked, { shape: 'cards', count: 3 }))).then(([list]) => {
    if (!alive()) return;
    list = list.slice().sort((a, b) => { return String(b.created || '').localeCompare(String(a.created || '')); });
    const box = root, cards: Record<MineTab, string[]> = { waiting: [], approved: [], declined: [], withdrawn: [] };
    list.forEach((s, i) => {
      /* a change to a page (Edit profile): the change card, with who it waits for or what became of it */
      const prof = profileOf(s);
      if (prof) {
        const tab: MineTab = prof.state === 'waiting' ? 'waiting' : prof.state === 'applied' ? 'approved' : prof.state === 'withdrawn' ? 'withdrawn' : 'declined';
        cards[tab].push(changeCard(prof, { mode: 'mine', me: st.user ? st.user.personId : null }).replace(/<\/article>$/, (prof.state === 'waiting' ? '<div class="actions"><button type="button" class="btn quiet small" data-withdraw="' + i + '">Take it back<span class="sr">: ' + esc(prof.summary) + '</span></button></div>' : '') + '</article>'));
        return;
      }
      const gone = isWithdrawn(s), waits = s.status === 'pending', again = waits ? againOf(s) : null;
      cards[mineTabOf(s)].push('<article class="card sg st-' + esc(s.status) + '"><header class="card-h"><span class="status ' + esc(s.status) + '">' + esc(gone ? 'Withdrawn' : A.statusWord(s.status)) + '</span><h3>' + esc(s.summary) + '</h3><p class="note">' + esc(kindWord(s.kind)) + ' · ' + A.personLink(s) + (s.created ? ' · sent ' + esc(u.date(s.created)) : '') + '</p></header>' +
        (gone ? '<p class="note">You withdrew it' + (s.decidedAt ? ' on ' + esc(u.date(s.decidedAt)) : '') + ', so no administrator decided it and nothing of it joined the record.</p>' : s.note ? '<p class="admin-note"><b>Note from the administrator:</b> ' + esc(s.note) + '</p>' : '') +
        '<details><summary>What you sent</summary>' + A.suggestionBody(s) + '</details>' +
        (waits ? '<div class="actions">' + (again && 'open' in again ? '<button type="button" class="btn quiet small" data-again="' + i + '">Change and send again<span class="sr">: ' + esc(s.summary) + '</span></button>' :
          again && 'href' in again ? '<a class="btn quiet small" href="' + esc(again.href) + '">Change and send again<span class="sr">: ' + esc(s.summary) + '</span></a>' : '') +
          '<button type="button" class="btn quiet small" data-withdraw="' + i + '">Withdraw<span class="sr">: ' + esc(s.summary) + '</span></button></div>' +
          (again && 'why' in again ? '<p class="hint">' + again.why + '</p>' : '') +
          '<p class="field-err" role="alert" hidden></p>' : '') + '</article>');
    });
    MINE_TABS.forEach(([t, , , empty]) => {
      const c = cards[t];
      u.el('mine-c-' + t).innerHTML = c.length ? c.join('') : '<p class="note">' + esc(list.length || t !== 'waiting' ? empty : 'You have not sent any suggestions yet.') + '</p>';
      tabs.count(t, c.length, c.length === 1 ? 'suggestion' : 'suggestions');
    });
    if (typeof v.storyDrafts === 'function') v.storyDrafts(box, list);
    const fb = u.el('mine-flash');
    fb.innerHTML = said ? '<p class="flash" role="status" tabindex="-1">' + esc(said) + '</p>' : '';
    if (said && fb.firstElementChild instanceof HTMLElement) fb.firstElementChild.focus({ preventScroll: true });
    /* the sender takes one of their own back while it waits; `then` runs once it is withdrawn */
    const withdraw = (b: HTMLButtonElement, s: Suggestion, then: () => void): void => {
      const err = b.closest('article')?.querySelector<HTMLElement>('.field-err');
      u.busy(b, true, 'Withdrawing…');
      proposeApi.withdraw(s.id).then(then, (e: StoreError) => {
        if (!alive()) return;
        if (e.code === 'already_decided' || e.code === 'not_found') { drawMine(root, tabs, e.code === 'already_decided' ? 'An administrator had already decided “' + s.summary + '”, so it could not be withdrawn. What they decided is shown below.' : '“' + s.summary + '” is no longer there to withdraw.'); return; }
        u.busy(b, false);
        if (err) { err.textContent = e.message || 'It could not be withdrawn. Try again.'; err.hidden = false; }
      });
    };
    buttons(box, '[data-withdraw]').forEach((b) => {
      b.addEventListener('click', () => {
        const s = list[Number(b.dataset.withdraw)];
        u.ask({ title: 'Withdraw this suggestion?', body: '<p>“' + esc(s.summary) + '” is taken back: no administrator will decide it and nothing of it joins the record. It stays in this list, marked as withdrawn.</p><p><b>This cannot be undone.</b> You can always send it again as a new suggestion.</p>', ok: 'Withdraw it', cancel: 'Keep it waiting', danger: true })
          .then((yes) => { if (yes && alive()) withdraw(b, s, () => { if (alive()) drawMine(root, tabs, 'Withdrawn: “' + s.summary + '”.'); }); });
      });
    });
    /* changed in its dialog and sent; only then is the earlier one withdrawn, so closing the dialog loses nothing */
    buttons(box, '[data-again]').forEach((b) => {
      b.addEventListener('click', () => {
        const s = list[Number(b.dataset.again)], r = againOf(s);
        if (!('open' in r)) return;
        r.open(b, (words) => {
          proposeApi.withdraw(s.id).then(() => words + ' The earlier version is withdrawn.', (e: StoreError) => words + (e.code === 'already_decided' ? ' An administrator had already decided the earlier version, so it stands as it was.' : ' The earlier version could not be withdrawn (' + (e.message || 'try again') + '): the administrators have both.'))
            .then((said) => { if (alive()) drawMine(root, tabs, said); });
        });
      });
    });
  }, (e: StoreError) => { if (alive()) MINE_TABS.forEach(([t]) => { u.el('mine-c-' + t).innerHTML = '<p class="field-err">Your suggestions could not be loaded: ' + esc(e.message) + '</p>'; }); });
}
/* a journey and a fact are suggestions too */
const KIND_WORD: Record<SuggestionKind | 'journey' | 'fact' | 'story-pitch', string> = { 'story-pitch': 'Story idea', correction: 'Correction', addition: 'Addition', 'new-person': 'Missing person', photo: 'Photograph or document', journey: 'Journey', fact: 'Fact', story: 'Family story', other: 'Other' };
function kindWord(k: string | null | undefined): string { const w: Record<string, string> = KIND_WORD; return k ? w[k] || k : ''; }
A.kindWord = kindWord;
