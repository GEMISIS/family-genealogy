/* Api mode only: sign in (password, a new password when the first was a temporary one, then the second factor or
   setting one up), register with an invite and finish with the emailed code and a password, forgot/reset password,
   account (names, birth surname, who the account is in the tree, MCP connection and personal tokens), suggest a
   change (a journey and a structured fact among the kinds: propose.ts), my suggestions (one that still waits can
   be withdrawn, or withdrawn and opened in the form again to be changed and sent). */
import './ui.ts';
import { A, st, u, v } from './core.ts';
import { nav } from './nav.ts';
import { draw as drawQr } from './qr.ts';
import { api, store } from './store.ts';
import { draftOf } from './stories-api.ts'; /* a story sent for review is drawn as a story (stories.ts), not as fields */
import { connectHtml, wireConnect } from './account-connect.ts';
import { changeCard, profileOf } from './change-card.ts';
import './setup-api.ts'; /* what `User` says about the first-sign-in setup (settled, setup, unlinked) */
import { ALT_FIELDS, MEANS_OPTIONS, NAME_KINDS, TOWN_ONLY, endsOf, factDraftHtml, factDraftOf, isWithdrawn, journeyDraftHtml, journeyDraftOf, journeyRecord, journeyRefusal, journeyTitle, peopleList, placeHintOf, plainIn, proposeApi, whenOf } from './propose.ts';
import type { FactDraft, ProposalBase } from './propose.ts';
import { dateControl, dateField, dateWire } from './datefield.ts';
import type { DateControl } from './datefield.ts';
import { placeField, placeSend, placeWire } from './placefield.ts';
import { panelAttrs, tabOf, tabsHtml, tabsLast, tabsLive, tabsWire } from './tabs.ts';
import type { Tabs, TabsDef } from './tabs.ts';
import type { PlaceControl, PlaceValue } from './placefield.ts';
import type { FormError } from './ui.ts';
import type { LightPerson, OkAnswer, PersonLine, Relationship, ReportView, SignInStep, StoreError, Suggestion, SuggestionInput, SuggestionKind, SuggestionSource, User } from './types.ts';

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
    /** the suggestion form at the tab of a kind of suggestion (`#suggest-<tab>`), or about that person
        (`#suggest-<person>`); true when it was showing already and only the tab changed */
    suggest(tabOrPerson?: string | null): boolean | void;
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
    store.resend(val('conf-email')).then(() => { u.busy(btn, false); u.clearErrors(form); u.okMsg(form, 'If a registration for ' + val('conf-email') + ' is waiting, a new code is on its way. Only the newest code works.'); },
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
    store.reset(email, code, pw).then(() => { remember('fh-email', email); st.flash = 'Password changed. Sign in with your new password.'; nav.go('login'); },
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
      more('Lost your phone, or forgot your password?', '<p>To change a forgotten password, choose <b>Change my password</b>: we email you a code to set a new one.</p><p>' + esc(LOST) + '</p><p><b>Sign out</b> ends your session on this browser only.</p>')) +
    card('ac-ai', 'Connect an AI assistant', connectHtml()) +
    card('ac-res', 'What your assistant may research', '<div id="me-consent-box"></div>' +
      more('More about this', '<p id="me-consent-more"></p><h3 class="ac-sub" id="ac-open-h">Where research is welcome now</h3><p>Suggestions, from you or an assistant, can be sent about these parts of the family. Everything else stays closed until someone in that branch switches this on.</p><div id="open-branches" aria-labelledby="ac-open-h"></div>')) +
    card('ac-adv', 'Advanced',
      '<p>For people who set up tools by hand. Most people never need this.</p>' +
      /* the tab is its own place now, so the tokens are shown open rather than behind a disclosure */
      '<div class="ac-tokens" id="ac-tokens"><h3 class="ac-sub">Personal access tokens</h3><p>A token is a key that lets one tool reach the family record as you, without the sign-in step. It works for that alone, stops working after a year, and you can have up to ten. Give each a label so you know where it is used, and revoke any you no longer need.</p>' +
        '<form id="f-tok" class="form inline" novalidate>' + u.formTop() + field({ id: 'tok-label', label: 'Label for the new token', hint: 'For example “Claude on my laptop”.', required: true, attrs: ' maxlength="60"' }) + '<button class="btn" type="submit" id="tok-go">Create token</button></form>' +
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
  drawOpen();
  /* "Make a token" (an assistant that cannot do the sign-in step): over to Advanced, at the box for the label */
  wireConnect(mcp, () => { shown.show('advanced', 'push'); u.el('tok-label').focus(); });
  u.el('ac-out').addEventListener('click', () => { A.signOut(); });
  drawMe();
  drawTokens();
  const tf = u.el('f-tok', HTMLFormElement);
  tf.addEventListener('submit', (e) => {
    e.preventDefault();
    const label = val('tok-label');
    if (u.showErrors(tf, label ? [] : [{ id: 'tok-label', msg: 'Give the token a label so you can tell it apart later.' }])) return;
    const btn = u.el('tok-go'); u.busy(btn, true, 'Creating…');
    store.createToken(label).then((t) => {
      u.busy(btn, false); u.el('tok-label', HTMLInputElement).value = '';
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
/* the direct lines are listed unless the answer says otherwise (it never does today) */
function notFalse(x: boolean | undefined): boolean { return x !== false; }
function drawOpen(): void {
  const at = u.$('open-branches'); if (!at) return;
  u.whileLoading(at, 'Finding the open branches…', store.researchOpen(), { shape: 'rows', count: 3 }).then((r) => {
    const list = (r && r.branches) || [];
    const box = u.$('open-branches'); if (!box) return;
    box.innerHTML = '<ul class="plain">' + (notFalse(r.directLine) ? '<li><b>The direct lines</b> of ' + esc(u.rootsAnd()) + ': every ancestor, their spouses, and their brothers and sisters who have died.</li>' : '') +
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
  u.whileLoading(at, 'Fetching your tokens…', store.tokens(), { shape: 'rows', count: 2 }).then((list) => {
    const box = u.$('tok-list'); if (!box) return;
    box.innerHTML = list.length ? '<table class="tbl"><caption class="sr">Your personal access tokens</caption><thead><tr><th scope="col">Label</th><th scope="col">Created</th><th scope="col">Last used</th><th scope="col">Expires</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>' +
      list.map((t) => { return '<tr><td data-th="Label">' + esc(t.label || '(no label)') + '</td><td data-th="Created">' + esc(u.date(t.created)) + '</td><td data-th="Last used">' + esc(t.lastUsed ? u.date(t.lastUsed) : 'Never') + '</td><td data-th="Expires">' + esc(t.expires ? u.date(t.expires) : '—') + '</td><td><button type="button" class="btn quiet small" data-revoke="' + esc(t.id) + '" data-label="' + esc(t.label || '') + '">Revoke “' + esc(t.label || 'token') + '”</button></td></tr>'; }).join('') + '</tbody></table>' : '<p class="note">You have no personal access tokens.</p>';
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

/* ---------- suggest a change ---------- */
/* a journey and a fact are suggestions too, each with a short form of its own in place of the free text */
type FormKind = SuggestionKind | 'journey' | 'fact';
const KINDS: readonly (readonly [FormKind, string])[] = [['correction', 'A correction to something in the record'], ['addition', 'Something to add to a person'], ['new-person', 'A person who is missing'], ['photo', 'A photograph or document'], ['journey', 'A journey someone made'], ['fact', 'A fact about someone: their work, another name, a date that differs'], ['story', 'A family story'], ['other', 'Something else']];
/* the kinds that can be sent with nobody chosen above */
const NO_PERSON: readonly FormKind[] = ['story', 'journey', 'other'];
const FACT_TYPES: readonly (readonly [string, string])[] = [['occupation', 'Work they did'], ['name', 'Another name or spelling'], ['alternate', 'A record that says something different']];
/* The fields a proposed value may name, in plain words, and what kind of value each takes: a date and a place get
   their controls (datefield.ts, placefield.ts), the kind of parent a list; the rest are words as written. */
type PropType = 'date' | 'place' | 'relation' | 'text';
const PROP_FIELDS: readonly (readonly [key: string, label: string, type: PropType])[] = [['name', 'Name', 'text'], ['born.d', 'Date of birth', 'date'], ['born.p', 'Place of birth', 'place'], ['died.d', 'Date of death', 'date'], ['died.p', 'Place of death', 'place'],
  ['buried.p', 'Place of burial', 'place'], ['spouse', 'Husband, wife or partner', 'text'], ['married', 'Marriage', 'text'], ['parents', 'Parents', 'text'], ['relation', 'Which kind of parent', 'relation'], ['children', 'Children', 'text'],
  ['aka', 'Also known as', 'text'], ['lived', 'Where they lived', 'text'], ['occupation', 'Work', 'text'], ['summary', 'Summary', 'text']];
const RELATION_OPTIONS: readonly (readonly [string, string])[] = [['', 'Choose one'], ['parent', 'Parent (by birth)'], ['step-parent', 'Step-parent'], ['adoptive-parent', 'Adoptive parent']];
const PARENT_KEYS = ['parent', 'parents', 'parentId'], RELATIONS = ['parent', 'step-parent', 'adoptive-parent'];
const DRAFT = 'fh-suggest-draft';
/* The kinds as tabs: one form, and a tab for each way a relative thinks of what they have (a mistake, something to
   add, a photograph, a journey, a story). Choosing a tab chooses the kind; where a tab holds several kinds the
   list under its heading chooses among them. The person it is about is chosen above the tabs, for all of them.
   [tab, its label, the heading of the panel, the kinds under it] */
type SgTab = 'correction' | 'addition' | 'photo' | 'journey' | 'story';
const SG_TABS: readonly (readonly [SgTab, string, string, readonly FormKind[]])[] = [
  ['correction', 'Correction', 'A correction to something in the record', ['correction']],
  ['addition', 'Addition', 'Something to add', ['addition', 'fact', 'new-person']],
  ['photo', 'Photo', 'A photograph or document', ['photo']],
  ['journey', 'Journey', 'A journey someone made', ['journey']],
  ['story', 'Story or other', 'A family story, or something else', ['story', 'other']],
];
/* the page's own part of a change of tab (the form that is showing) */
let sgShown: (t: SgTab) => void = () => { };
const SG: TabsDef = {
  key: 'sg', label: 'Kinds of suggestion',
  tabs: SG_TABS.map(([id, label]) => ({ id, label, panel: 'sg-p', focus: 'sg-kind-h' })),
  hash: (t) => (t === 'correction' ? '#suggest' : '#suggest-' + t),
  shown: (t) => { const g = SG_TABS.find((x) => x[0] === t); if (g) sgShown(g[0]); },
};
/** The tab a kind of suggestion is under. */
function sgTabOf(kind: string | undefined): SgTab | null { const g = SG_TABS.find((x) => x[3].some((k) => k === kind)); return g ? g[0] : null; }
/* the person the page showing was opened for (#suggest-<person>), and the tab it opened at */
let sgFor: string | null = null, sgFirst: SgTab = 'correction';
const BRANCH_CLOSED = 'No one in this branch of the family has approved research yet, so suggestions about it cannot be sent. A relative in this branch who has an account here can switch on research consent on their account page.';
/** Dates of history: from the year 1000 to now, as a journey (160 characters) or a fact (80) keeps them. */
const JOURNEY_DATE = { min: 1000, maxLen: 160 }, FACT_DATE = { min: 1000, maxLen: 80 };

/* the form as last typed, kept for the session so that a reload or a look at a profile does not lose it */
interface DraftSource { title?: string; url?: string; citation?: string; quote?: string }
/* the journey and the fact as typed: plain values by the id of their control (a place's codes under "<id>:cc" and
   "<id>:rg"), the stops ([place, date, cc, rg]), and the travellers' ids */
interface Draft { personId?: string; kind?: string; summary?: string; details?: string; proposed?: [string, string][]; sources?: DraftSource[]; typed?: Record<string, string>; stops?: string[][]; travellers?: string[];
  /** the summary of the suggestion this draft was withdrawn from, to be changed and sent again (My suggestions) */
  again?: string }
function readDraft(): Draft {
  let j: unknown;
  try { j = JSON.parse(recall(DRAFT) || '{}'); } catch (e) { return {}; }
  if (!isRecord(j)) return {};
  const text = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);
  const d: Draft = { personId: text(j.personId), kind: text(j.kind), summary: text(j.summary), details: text(j.details), again: text(j.again) };
  if (Array.isArray(j.proposed)) d.proposed = j.proposed.filter((p: unknown): p is unknown[] => Array.isArray(p)).map((p) => [text(p[0]) || '', text(p[1]) || '']);
  if (Array.isArray(j.sources)) d.sources = j.sources.filter(isRecord).map((s) => ({ title: text(s.title), url: text(s.url), citation: text(s.citation), quote: text(s.quote) }));
  const typed = j.typed;
  if (isRecord(typed)) { const t: Record<string, string> = {}; Object.keys(typed).forEach((k) => { const x = typed[k]; if (typeof x === 'string') t[k] = x; }); d.typed = t; }
  if (Array.isArray(j.stops)) d.stops = j.stops.filter((p: unknown): p is unknown[] => Array.isArray(p)).map((p) => [text(p[0]) || '', text(p[1]) || '', text(p[2]) || '', text(p[3]) || '']);
  if (Array.isArray(j.travellers)) d.travellers = j.travellers.filter((x: unknown): x is string => typeof x === 'string');
  return d;
}
/* a row of the form, with the number its ids carry */
type PropRow = [key: string, value: string, i: string];
interface SourceRow { title: string; url: string; citation: string; quote: string; i: string }
interface Collected { personId: string; kind: string; summary: string; details: string; proposed: PropRow[]; sources: SourceRow[] }
/* the controls of the journey and the fact forms, kept in the draft by their ids: plain ones, places and dates */
const TYPED = ['sg-j-how', 'sg-j-vessel', 'sg-j-says', 'sg-f-type', 'sg-f-title', 'sg-f-org', 'sg-f-full', 'sg-f-nkind', 'sg-f-year', 'sg-f-field', 'sg-f-note'];
const TYPED_PLACES = ['sg-j-from', 'sg-j-to', 'sg-f-place'], TYPED_DATES = ['sg-j-depart', 'sg-j-arrive', 'sg-f-from', 'sg-f-to'];
/* what "the other record says" is, for each fact it can be about */
const ALT_TYPE: Record<string, PropType> = { birth_date: 'date', death_date: 'date', birth_place: 'place', death_place: 'place', name: 'text' };
/* the numbers (data-i) of the rows under `box` */
function rowNumbers(box: ParentNode, selector: string): string[] {
  return Array.from(box.querySelectorAll(selector)).map((r) => (r instanceof HTMLElement ? r.dataset.i : undefined) || '');
}

/* a longer text of a form (several lines) */
function plainMulti(id: string, what: string, max: number, errs: FormError[]): string {
  const s = val(id);
  if (s.length > max) errs.push({ id, msg: what + ' can be at most ' + max + ' characters (it has ' + s.length + ').' });
  else if (/[<>]/.test(s)) errs.push({ id, msg: what + ' must be plain text: leave out < and >.' });
  return s;
}

v.suggest = (arg) => {
  /* #suggest-<tab> names a kind of suggestion; any other word is a person */
  const want = tabOf(SG, arg) as SgTab | null, personId = want ? null : arg, showing = tabsLive(SG);
  if (showing && (want || !personId || personId === sgFor)) { showing.show(want || (personId ? sgFirst : 'correction'), 'none'); return true; }
  let draft = readDraft();
  if (personId && draft.personId && draft.personId !== personId) draft = {};
  const who = (personId && st.P[personId]) || (draft.personId && st.P[draft.personId]) || null, t = draft.typed || {};
  const altType = ALT_TYPE[t['sg-f-field'] || 'birth_date'] || 'text';
  /* a place or a date of the draft, into its control */
  const placeAt = (id: string, legend: string, o: { required?: boolean } = {}): string => placeField(id, legend, { required: o.required, value: t[id] || '', cc: t[id + ':cc'], rg: t[id + ':rg'] });
  const dateAt = (id: string, legend: string): string => dateField(id, legend, false, t[id] || '', { sure: true });
  u.show('<div class="wrap narrow pg-wide sg-page"><div class="page-h"><h1>Suggest a change</h1><p>Spotted a mistake, or know something the record is missing? Send it with the source that shows it. An administrator checks every suggestion before it becomes part of the record.</p></div>' +
    (draft.again ? '<p class="flash" role="status">You withdrew “' + esc(draft.again) + '”. This is what you sent: change what you need to and send it again. Until you do, nothing of it is waiting with the administrators' + (draft.kind === 'photo' || draft.kind === 'journey' ? ', and any file you attached has to be added again' : '') + '.</p>' : '') +
    '<form id="f-sg" class="form sg-form pg-tabbed" novalidate><div class="panel sg-lead">' + u.formTop() +
    '<div class="field" id="sg-who"></div><div id="sg-scope" class="scope-msg" aria-live="polite"></div></div>' + tabsHtml(SG) +
    '<div class="panel sg-panel pg-panels"' + panelAttrs(SG, 'sg-p') + '><h2 class="h3 sg-kind-h" id="sg-kind-h" tabindex="-1"></h2>' +
    '<fieldset class="bare" id="sg-rest">' +
    field({ id: 'sg-kind', label: 'What kind of change', options: KINDS, value: draft.kind || (who ? 'correction' : 'story'), required: true }) +
    /* a journey: who, from where to where, when and how, in place of the free text */
    '<fieldset class="group sg-kindform" id="sg-journey" hidden><legend>The journey</legend><p class="hint">Fill in what the source tells you; leave the rest empty. Places are towns or cities, never street addresses.</p>' +
    '<div class="field" id="sg-j-who"></div>' +
    placeAt('sg-j-from', 'Where the journey started') + placeAt('sg-j-to', 'Where it ended') +
    '<div class="sg-stops"><p class="rowset-h" id="sg-j-stops-h">Stops on the way <span class="opt">(optional)</span></p><p class="hint">Ports and towns passed through, in the order they were reached.</p><div id="sg-j-stops" role="group" aria-labelledby="sg-j-stops-h"></div><p class="field-err" id="sg-j-stops-err" hidden></p><button type="button" class="btn quiet small" id="sg-j-stop-add">Add a stop</button></div>' +
    dateAt('sg-j-depart', 'When they left') + dateAt('sg-j-arrive', 'When they arrived') +
    '<div class="two">' + field({ id: 'sg-j-how', label: 'How they travelled', optional: true, options: MEANS_OPTIONS, value: t['sg-j-how'] || '' }) + field({ id: 'sg-j-vessel', label: 'Name of the ship or train', optional: true, value: t['sg-j-vessel'], attrs: ' maxlength="120" autocomplete="off"' }) + '</div>' +
    field({ id: 'sg-j-says', label: 'What the source says', optional: true, textarea: true, rows: 3, value: t['sg-j-says'], hint: 'In a few sentences: who is named, their ages, where they were bound.', attrs: ' maxlength="3000"' }) + '</fieldset>' +
    /* a fact: one of three short forms */
    '<fieldset class="group sg-kindform" id="sg-fact" hidden><legend>The fact</legend>' +
    field({ id: 'sg-f-type', label: 'What it is', options: FACT_TYPES, value: t['sg-f-type'] || 'occupation' }) +
    '<div data-fact="occupation">' + field({ id: 'sg-f-title', label: 'The work', value: t['sg-f-title'], hint: 'As the source words it: “farmer”, “joiner”, “schoolteacher”.', attrs: ' maxlength="200" autocomplete="off"' }) +
    field({ id: 'sg-f-org', label: 'Who for', optional: true, value: t['sg-f-org'], hint: 'An employer, a mill, a school.', attrs: ' maxlength="200" autocomplete="off"' }) +
    placeAt('sg-f-place', 'Where they worked') + dateAt('sg-f-from', 'From') + dateAt('sg-f-to', 'Until') + '</div>' +
    '<div data-fact="name" hidden>' + field({ id: 'sg-f-full', label: 'The name, as it is written', value: t['sg-f-full'], attrs: ' maxlength="200" autocomplete="off"' }) +
    '<div class="two">' + field({ id: 'sg-f-nkind', label: 'What kind of name', options: NAME_KINDS, value: t['sg-f-nkind'] || 'spelling' }) + field({ id: 'sg-f-year', label: 'Used from (year)', optional: true, value: t['sg-f-year'], hint: 'Four digits, for example 1904.', attrs: ' inputmode="numeric" maxlength="4" pattern="[0-9]{4}" autocomplete="off"' }) + '</div></div>' +
    '<div data-fact="alternate" hidden>' + field({ id: 'sg-f-field', label: 'What the two records disagree about', options: ALT_FIELDS, value: t['sg-f-field'] || 'birth_date' }) +
    '<div data-alt="date"' + (altType === 'date' ? '' : ' hidden') + '>' + dateField('sg-f-vdate', 'What this other record says', true, altType === 'date' ? t['sg-f-value'] || '' : '', { sure: true, hint: 'The family record keeps what it says now; this is shown beside it.' }) + '</div>' +
    '<div data-alt="place"' + (altType === 'place' ? '' : ' hidden') + '>' + placeField('sg-f-vplace', 'What this other record says', { required: true, value: altType === 'place' ? t['sg-f-value'] || '' : '', hint: 'The place as this other record gives it. The family record keeps what it says now; this is shown beside it.' }) + '</div>' +
    '<div data-alt="text"' + (altType === 'text' ? '' : ' hidden') + '>' + field({ id: 'sg-f-value', label: 'What this other record says', value: altType === 'text' ? t['sg-f-value'] : '', hint: 'The name exactly as this other record writes it. The family record keeps what it says now; this is shown beside it.', attrs: ' maxlength="1000" autocomplete="off"' }) + '</div></div>' +
    field({ id: 'sg-f-note', label: 'Anything to add', optional: true, textarea: true, rows: 2, value: t['sg-f-note'], hint: 'How sure the source is, or why it might be wrong.', attrs: ' maxlength="2000"' }) + '</fieldset>' +
    '<div id="sg-generic">' +
    field({ id: 'sg-summary', label: 'Summary', required: true, value: draft.summary, hint: 'One line, for example “Born 1872, not 1874”.', attrs: ' maxlength="200"' }) +
    field({ id: 'sg-details', label: 'Details', textarea: true, rows: 5, required: true, value: draft.details, hint: 'What should change and why. Say how you know.' }) +
    '<fieldset class="group"><legend>Proposed values <span class="opt">(optional)</span></legend><p class="hint">If you know exactly what something in the record should say, add it here: choose what it is, then give the value. If you are adding a parent, also add “Which kind of parent”.</p><div id="sg-props"></div><button type="button" class="btn quiet small" id="sg-prop-add">Add a proposed value</button></fieldset></div>' +
    '<fieldset class="group"><legend>Sources <span class="req">(at least one)</span></legend><p class="hint">Each source needs a title and either a web address or a citation (for example “a census entry with year, district and page”).</p><div id="sg-srcs"></div><button type="button" class="btn quiet small" id="sg-src-add">Add another source</button></fieldset>' +
    '<p class="hint" id="sg-up-lead" hidden>If you have scans of the source (a passenger list, a letter), add them below in page order: page 1 first.</p><div id="sg-up"></div>' +
    '<div class="actions"><button class="btn" type="submit" id="sg-go">Send the suggestion for review</button>' + '</div></fieldset></div>' + (who ? '<p><a class="btn quiet" href="#p-' + esc(who.id) + '">Back to ' + esc(who.name) + '</a></p>' : '') + '</form></div>');
  const form = u.el('f-sg', HTMLFormElement), up = A.uploader ? A.uploader(u.el('sg-up'), { id: 'sg-files' }) : null;
  let n = 0;
  /* the places and dates of the journey and the fact */
  const places: Record<string, PlaceControl> = {}, dates: Record<string, DateControl> = {};
  TYPED_PLACES.concat(['sg-f-vplace']).forEach((id) => { places[id] = placeWire(id); });
  TYPED_DATES.concat(['sg-f-vdate']).forEach((id) => { dateWire(id); dates[id] = dateControl(id); });
  const pk = u.picker(u.el('sg-who'), { id: 'sg-person', label: 'Who it is about', optional: true, hint: 'For a missing person, choose the relative they attach to. Leave empty only for a family story or a general note.', value: who, onChange: () => { scope(); save(); } });
  let scopeSeq = 0, closed = false;
  /* family rule: suggestions about a person need that branch open; with nobody chosen only a story, a journey or a
     note can be sent (the line under the person says so, and sending says it again at the person) */
  /* the tab chooses the kind: the list under its heading holds that tab's kinds (and is not shown for one alone);
     the kind last chosen under each tab comes back with it */
  const picked: Partial<Record<SgTab, FormKind>> = {};
  function setGroup(t: SgTab): void {
    const g = SG_TABS.find((x) => x[0] === t) || SG_TABS[0], sel = u.el('sg-kind', HTMLSelectElement);
    const cur = g[3].find((k) => k === sel.value) || picked[t] || g[3][0];
    sel.innerHTML = g[3].map((k) => { const o = KINDS.find((x) => x[0] === k); return '<option value="' + k + '"' + (k === cur ? ' selected' : '') + '>' + esc(o ? o[1] : k) + '</option>'; }).join('');
    sel.value = cur; picked[t] = cur;
    const box = sel.closest<HTMLElement>('.field'); if (box) box.hidden = g[3].length < 2;
    u.el('sg-kind-h').textContent = g[2];
    showKind();
  }
  u.el('sg-kind').addEventListener('change', () => { const t = sgTabOf(u.el('sg-kind', HTMLSelectElement).value); if (t) picked[t] = u.el('sg-kind', HTMLSelectElement).value as FormKind; });
  /* ---- a journey and a fact: their own short forms, shown in place of the summary and the details ---- */
  const travellers = peopleList(u.el('sg-j-who'), { id: 'sg-j-person', label: 'Who travelled', hint: 'Find each traveller by name; you can add several. Everyone has to be in the family record.', value: (draft.travellers || []).map((id) => st.P[id]).filter((x): x is LightPerson => !!x), onChange: () => { save(); } });
  /* each stop: a place and a date, with its controls by the row's number */
  const stopAt: Record<string, { place: PlaceControl; date: DateControl; was: string }> = {};
  function stopRow(place?: string, date?: string, cc?: string, rg?: string): void {
    const i = ++n, row = document.createElement('div'); row.className = 'rowset stop'; row.dataset.i = String(i);
    row.innerHTML = placeField('sg-jsp-' + i, 'A stop on the way', { required: true, value: place || '', cc, rg }) + dateField('sg-jsd-' + i, 'When they were there', false, date || '', { sure: true }) + '<button type="button" class="btn quiet small rm">Remove this stop</button>';
    row.querySelector('.rm')?.addEventListener('click', () => { row.remove(); delete stopAt[i]; save(); u.el('sg-j-stop-add').focus(); });
    u.el('sg-j-stops').appendChild(row);
    dateWire('sg-jsd-' + i);
    stopAt[i] = { place: placeWire('sg-jsp-' + i), date: dateControl('sg-jsd-' + i), was: date || '' };
  }
  function stops(): { place: PlaceValue; date: string; i: string }[] { return rowNumbers(u.el('sg-j-stops'), '.stop').map((i) => ({ place: stopAt[i].place.read(), date: stopAt[i].date.text(), i })); }
  function showKind(): void {
    const kind = u.el('sg-kind', HTMLSelectElement).value, person = pk.get();
    u.el('sg-journey').hidden = kind !== 'journey'; u.el('sg-fact').hidden = kind !== 'fact'; u.el('sg-generic').hidden = kind === 'journey' || kind === 'fact';
    /* the person the form was opened for is the first traveller, until the member says otherwise */
    if (kind === 'journey' && person && !travellers.get().length && !travellers.touched()) travellers.set([person]);
    const ft = u.el('sg-f-type', HTMLSelectElement).value, at = ALT_TYPE[u.el('sg-f-field', HTMLSelectElement).value] || 'text';
    form.querySelectorAll<HTMLElement>('[data-fact]').forEach((x) => { x.hidden = x.dataset.fact !== ft; });
    form.querySelectorAll<HTMLElement>('[data-alt]').forEach((x) => { x.hidden = x.dataset.alt !== at; });
    const lead = u.$('sg-up-lead'); if (lead) lead.hidden = kind !== 'journey';
  }
  /* what "the other record says", from the control the fact it is about uses */
  function altValue(): { text: string; focus: string; check(errs: FormError[]): string } {
    const at = ALT_TYPE[val('sg-f-field')] || 'text';
    if (at === 'date') return { text: dates['sg-f-vdate'].text(), focus: dates['sg-f-vdate'].focusId(), check: (errs) => dates['sg-f-vdate'].check(errs, { ...FACT_DATE, maxLen: 1000, required: true, what: 'what the other record says', original: t['sg-f-value'] }) };
    if (at === 'place') return { text: places['sg-f-vplace'].read().text, focus: places['sg-f-vplace'].focusId(), check: (errs) => places['sg-f-vplace'].check(errs, { required: true, maxLen: 1000, what: 'what the other record says' }).text };
    return { text: val('sg-f-value'), focus: 'sg-f-value', check: (errs) => { const s = plainIn('sg-f-value', 'What the record says', 1000, errs); if (!s) errs.push({ id: 'sg-f-value', msg: 'Write what this other record says.' }); return s; } };
  }
  u.el('sg-kind').addEventListener('change', showKind);
  u.el('sg-f-type').addEventListener('change', showKind);
  u.el('sg-f-field').addEventListener('change', showKind);
  u.el('sg-j-stop-add').addEventListener('click', () => { stopRow(); u.el('sg-jsp-' + n + '-cc').focus(); });
  function scope(): void {
    const person = pk.get(), box = u.el('sg-scope'), rest = u.el('sg-rest', HTMLFieldSetElement), n2 = ++scopeSeq;
    showKind(); closed = false; rest.disabled = false;
    if (!person) { box.innerHTML = '<p class="note">With no person chosen you can send a family story, a journey or a general note. For a correction, an addition, a photograph, a fact or a missing person, choose the person it is about first.</p>'; return; }
    box.innerHTML = '';
    u.whileLoading(box, 'Checking whether this branch is open for research…', store.researchScope(person.id), { shape: 'note' }).then((r) => {
      if (n2 !== scopeSeq) return;
      closed = !!r && r.open === false;
      rest.disabled = closed;
      box.innerHTML = v.researchLine(r);
    }, () => { if (n2 === scopeSeq) box.innerHTML = ''; });
  }
  /* ---- proposed values: what it is (a list), and the value in the control that kind of value takes ---- */
  const propAt: Record<string, { type: PropType; text(): string; focus(): string; check(errs: FormError[]): void }> = {};
  function propFields(k: string): readonly (readonly [string, string, PropType])[] { return PROP_FIELDS.some((f) => f[0] === k) || !k ? PROP_FIELDS : PROP_FIELDS.concat([[k, k, 'text']]); }
  function propValue(i: number, k: string, value: string): void {
    const f = propFields(k).find((x) => x[0] === k), type: PropType = f ? f[2] : 'text', label = 'What it should say', box = u.el('sg-pv-box-' + i), id = 'sg-pv-' + i;
    if (type === 'date') {
      box.innerHTML = dateField(id, label, true, value, { sure: true }); dateWire(id);
      const c = dateControl(id);
      propAt[i] = { type, text: () => c.text(), focus: () => c.focusId(), check: (errs) => { c.check(errs, { ...FACT_DATE, maxLen: 200, required: true, what: 'the date', original: value || undefined }); } };
    } else if (type === 'place') {
      box.innerHTML = placeField(id, label, { required: true, value });
      const c = placeWire(id);
      propAt[i] = { type, text: () => c.read().text, focus: () => c.focusId(), check: (errs) => { c.check(errs, { required: true, maxLen: 200 }); } };
    } else {
      box.innerHTML = type === 'relation' ? field({ id, label, options: RELATION_OPTIONS, value }) : field({ id, label, value, attrs: ' maxlength="1000" autocomplete="off"' });
      propAt[i] = { type, text: () => val(id), focus: () => id, check: (errs) => { const s = val(id); if (/[<>]/.test(s)) errs.push({ id, msg: 'The value must be plain text: leave out < and >.' }); } };
    }
  }
  function propRow(k?: string, vv?: string): void {
    const i = ++n, row = document.createElement('div'); row.className = 'rowset prop'; row.dataset.i = String(i);
    row.innerHTML = field({ id: 'sg-pk-' + i, label: 'What it is', options: ([['', 'Choose what it is']] as (readonly [string, string])[]).concat(propFields(k || '').map((f): readonly [string, string] => [f[0], f[1]])), value: k || '' }) +
      '<div class="sg-pv" id="sg-pv-box-' + i + '"></div><button type="button" class="btn quiet small rm">Remove this value</button>';
    row.querySelector('.rm')?.addEventListener('click', () => { row.remove(); delete propAt[i]; save(); });
    u.el('sg-props').appendChild(row);
    propValue(i, k || '', vv || '');
    u.el('sg-pk-' + i, HTMLSelectElement).addEventListener('change', () => {
      /* a value already given stays when the new field takes the same kind of value */
      const was = propAt[i], next = (PROP_FIELDS.find((f) => f[0] === val('sg-pk-' + i)) || ['', '', 'text'])[2];
      propValue(i, val('sg-pk-' + i), was && was.type === next ? was.text() : '');
    });
  }
  function srcRow(s: DraftSource = {}): void {
    const i = ++n, row = document.createElement('div'); row.className = 'rowset src'; row.dataset.i = String(i);
    row.innerHTML = '<p class="rowset-h">Source</p>' + field({ id: 'sg-st-' + i, label: 'Title', value: s.title, hint: '', attrs: ' maxlength="300"' }) + '<div class="two">' + field({ id: 'sg-su-' + i, label: 'Web address', type: 'url', value: s.url, hint: 'Starting with https://', attrs: ' inputmode="url" autocomplete="url" spellcheck="false" maxlength="1000"' }) + field({ id: 'sg-sc-' + i, label: 'Or a citation', value: s.citation, attrs: ' maxlength="1000"' }) + '</div>' +
      field({ id: 'sg-sq-' + i, label: 'Quote from the source', optional: true, textarea: true, rows: 2, value: s.quote }) + '<button type="button" class="btn quiet small rm">Remove this source</button>';
    row.querySelector('.rm')?.addEventListener('click', () => {
      if (u.el('sg-srcs').children.length > 1) { row.remove(); save(); }
      else { row.querySelectorAll('input,textarea').forEach((x) => { if (x instanceof HTMLInputElement || x instanceof HTMLTextAreaElement) x.value = ''; }); save(); }
    });
    u.el('sg-srcs').appendChild(row);
  }
  (draft.proposed || []).forEach((p) => { propRow(p[0], p[1]); });
  (draft.stops || []).forEach((p) => { stopRow(p[0], p[1], p[2], p[3]); });
  (draft.sources && draft.sources.length ? draft.sources : [{}]).forEach((s) => { srcRow(s); });
  u.el('sg-prop-add').addEventListener('click', () => { propRow(); u.el('sg-pk-' + n).focus(); });
  u.el('sg-src-add').addEventListener('click', () => { srcRow(); u.el('sg-st-' + n).focus(); });
  function collect(): Collected {
    const props: PropRow[] = [], srcs: SourceRow[] = [], person = pk.get();
    rowNumbers(u.el('sg-props'), '.prop').forEach((i) => { props.push([val('sg-pk-' + i), propAt[i] ? propAt[i].text() : '', i]); });
    rowNumbers(u.el('sg-srcs'), '.src').forEach((i) => { srcs.push({ title: val('sg-st-' + i), url: val('sg-su-' + i), citation: val('sg-sc-' + i), quote: val('sg-sq-' + i), i: i }); });
    return { personId: person ? person.id : '', kind: u.el('sg-kind', HTMLSelectElement).value, summary: val('sg-summary'), details: val('sg-details'), proposed: props, sources: srcs };
  }
  function save(): void {
    if (!u.$('sg-props')) return;
    const d = collect(), typed: Record<string, string> = {};
    TYPED.forEach((id) => { const x = val(id); if (x) typed[id] = x; });
    TYPED_PLACES.forEach((id) => { const x = places[id].read(); if (x.text) { typed[id] = x.text; if (x.cc) typed[id + ':cc'] = x.cc; if (x.rg) typed[id + ':rg'] = x.rg; } });
    TYPED_DATES.forEach((id) => { const x = dates[id].text(); if (x) typed[id] = x; });
    const alt = altValue().text; if (alt) typed['sg-f-value'] = alt;
    remember(DRAFT, JSON.stringify({ personId: d.personId, kind: d.kind, summary: d.summary, details: d.details, proposed: d.proposed.map((p) => { return [p[0], p[1]]; }), sources: d.sources, typed, stops: stops().map((x) => [x.place.text, x.date, x.place.cc, x.place.rg]), travellers: travellers.get().map((x) => x.id) }));
  }
  const later = u.debounce(save, 300);
  form.addEventListener('input', later); form.addEventListener('change', later);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = collect(), errs: FormError[] = [];
    let good = 0;
    if (closed) { u.showErrors(form, [{ id: '', msg: BRANCH_CLOSED }]); return; }
    const structured = d.kind === 'journey' || d.kind === 'fact';
    /* a journey or a fact: its own fields are checked here, the sources with everything else below */
    let journey: ReturnType<typeof journeyRecord> | null = null, fact: FactDraft | null = null, auto = '', note = '';
    if (d.kind === 'journey') {
      const fromV = places['sg-j-from'].check(errs, { what: 'where the journey started', maxLen: 240 }), toV = places['sg-j-to'].check(errs, { what: 'where it ended', maxLen: 240 });
      const depart = dates['sg-j-depart'].check(errs, { ...JOURNEY_DATE, what: 'when they left', original: t['sg-j-depart'] }), arrive = dates['sg-j-arrive'].check(errs, { ...JOURNEY_DATE, what: 'when they arrived', original: t['sg-j-arrive'] });
      const from = fromV.text, to = toV.text, vessel = plainIn('sg-j-vessel', 'The name', 120, errs), who2 = travellers.get();
      const on = rowNumbers(u.el('sg-j-stops'), '.stop').map((i) => {
        const s = stopAt[i], place = s.place.check(errs, { required: true, what: 'the stop', maxLen: 240 }), date = s.date.check(errs, { ...JOURNEY_DATE, what: 'the date there', original: s.was });
        return { place, date };
      });
      note = plainMulti('sg-j-says', 'What the source says', 3000, errs);
      if (!who2.length) errs.unshift({ id: 'sg-j-person', msg: 'Say who travelled: find at least one person in the family record.' });
      if (!from && !to) errs.push({ id: places['sg-j-from'].focusId(), msg: 'Say where the journey started or where it ended: the town or city.' });
      if (on.length > 30) errs.push({ id: 'sg-j-stops', msg: 'A journey can have at most 30 stops.' });
      journey = journeyRecord({ title: journeyTitle(who2.map((x) => x.name), from, to, ['travels', 'travel']), kind: 'other', from: placeSend(fromV), to: placeSend(toV), depart, arrive, means: val('sg-j-how'), vessel, summary: note, stops: on.map((x) => ({ place: placeSend(x.place), date: x.date })), people: who2.map((x) => x.id) });
      const when = whenOf({ depart, arrive });
      auto = ('Journey: ' + endsOf({ from, to }) + (when ? ' (' + when.charAt(0).toLowerCase() + when.slice(1) + ')' : '')).slice(0, 300);
    } else if (d.kind === 'fact') {
      const type = val('sg-f-type'), pid = d.personId, pname = pid && st.P[pid] ? st.P[pid].name : 'someone';
      note = plainMulti('sg-f-note', 'The note', 2000, errs);
      if (!pid) errs.push({ id: 'sg-person', msg: 'Choose the person this fact is about.' });
      if (type === 'occupation') {
        const title = plainIn('sg-f-title', 'The work', 200, errs), org = plainIn('sg-f-org', 'The name', 200, errs), place = places['sg-f-place'].check(errs, { what: 'where they worked', maxLen: 160 });
        const from = dates['sg-f-from'].check(errs, { ...FACT_DATE, what: 'when it began', original: t['sg-f-from'] }), to = dates['sg-f-to'].check(errs, { ...FACT_DATE, what: 'when it ended', original: t['sg-f-to'] });
        if (!title) errs.push({ id: 'sg-f-title', msg: 'Say what work it was.' });
        const f: FactDraft = { type: 'occupation', person: pid, title };
        if (org) f.organization = org; /* the place's codes go beside it (db/facts.ts reads them there), so an administrator's "edit before approving" keeps them as sent */
        if (place.text) { f.place = place.text; if (place.cc) { f.cc = place.cc; if (place.rg) f.rg = place.rg; } } if (from) f.from = from; if (to) f.to = to; if (note) f.note = note;
        fact = f; auto = 'Work of ' + pname + ': ' + title;
      } else if (type === 'name') {
        const full = plainIn('sg-f-full', 'The name', 200, errs), year = val('sg-f-year'), now = new Date().getFullYear();
        if (!full) errs.push({ id: 'sg-f-full', msg: 'Write the name as the source has it.' });
        if (year && (!/^\d{4}$/.test(year) || Number(year) < 1000 || Number(year) > now)) errs.push({ id: 'sg-f-year', msg: 'Give the year with four digits, from 1000 to ' + now + ', or leave it empty.' });
        const f: FactDraft = { type: 'name', person: pid, kind: val('sg-f-nkind') || 'spelling', full };
        if (/^\d{4}$/.test(year)) f.from_year = Number(year);
        fact = f; auto = 'Another name for ' + pname + ': ' + full;
      } else {
        const fieldName = val('sg-f-field'), word = ALT_FIELDS.find((x) => x[0] === fieldName), value = altValue().check(errs);
        const f: FactDraft = { type: 'alternate', subject: pid, field: fieldName, value };
        if (note) f.note = note;
        fact = f; auto = (word ? word[1] : 'A fact') + ' (' + pname + '): another record says ' + value;
      }
      auto = auto.slice(0, 300);
    }
    if (!structured && d.summary.length < 3) errs.push({ id: 'sg-summary', msg: 'Write a one-line summary of the change.' });
    if (!d.personId && NO_PERSON.every((k) => k !== d.kind) && d.kind !== 'fact') errs.push({ id: 'sg-person', msg: 'Choose the person this is about (for a missing person: the relative they attach to).' });
    if (!structured) {
      const relRow = d.proposed.find((p) => p[0] === 'relation'), parRow = d.proposed.find((p) => PARENT_KEYS.indexOf(p[0].split('.')[0]) >= 0 && !!p[1]);
      if (relRow && relRow[1] && RELATIONS.indexOf(relRow[1]) < 0) errs.push({ id: 'sg-pv-' + relRow[2], msg: '“Which kind of parent” must be a parent, a step-parent or an adoptive parent.' });
      else if (parRow && !(relRow && relRow[1])) errs.push({ id: 'sg-pk-' + parRow[2], msg: 'You are proposing a parent: add “Which kind of parent” as well.' });
    }
    if (structured) d.proposed = [];
    if (!d.personId && d.proposed.some((p) => { return p[0] || p[1]; })) errs.push({ id: 'sg-person', msg: 'Proposed values need a person: choose who they apply to, or remove them.' });
    if (!structured && !d.details) errs.push({ id: 'sg-details', msg: 'Add the details: what should change and how you know.' });
    d.proposed.forEach((p) => {
      const ctl = propAt[p[2]], label = (PROP_FIELDS.find((f) => f[0] === p[0]) || [p[0], p[0]])[1];
      if (!p[0] && !p[1]) return;
      if (!p[0]) errs.push({ id: 'sg-pk-' + p[2], msg: 'Choose what “' + p[1] + '” is, or remove that row.' });
      else if (!p[1]) errs.push({ id: ctl ? ctl.focus() : 'sg-pv-' + p[2], msg: 'Say what “' + label + '” should be, or remove that row.' });
      else if (ctl) ctl.check(errs);
    });
    d.sources.forEach((s, k) => {
      const any = s.title || s.url || s.citation || s.quote, label = 'Source ' + (k + 1);
      if (!any) return;
      if (!s.title) errs.push({ id: 'sg-st-' + s.i, msg: label + ': give it a title.' });
      if (!s.url && !s.citation) errs.push({ id: 'sg-su-' + s.i, msg: label + ': add a web address or a citation.' });
      if (s.url && !u.safeUrl(s.url)) errs.push({ id: 'sg-su-' + s.i, msg: label + ': the web address should start with https:// or http://.' });
      if (s.title && (s.citation || u.safeUrl(s.url))) good++;
    });
    if (!good && !errs.some((x) => { return /^sg-s[tu]-/.test(x.id); })) errs.push({ id: 'sg-st-' + d.sources[0].i, msg: 'Add at least one source: a title plus a web address or a citation. Suggestions without a source cannot be reviewed.' });
    if (up && up.busy()) errs.push({ id: 'sg-files', msg: 'A file is still being sent. Wait a moment and send the suggestion again.' });
    if (u.showErrors(form, errs)) return;
    /* the list only offers the kinds there are */
    const kind = KINDS.find((k) => k[0] === d.kind);
    if (!kind) { u.showErrors(form, [{ id: '', msg: 'Something went wrong. Try again.' }]); return; }
    const sources = d.sources.filter((s) => s.title).map((s) => { const o: SuggestionSource = { title: s.title }; if (s.url) o.url = s.url; if (s.citation) o.citation = s.citation; if (s.quote) o.quote = s.quote; return o; });
    const btn = u.el('sg-go'); u.busy(btn, true, 'Sending…');
    let sending: Promise<Suggestion>;
    if (journey || fact) {
      /* what was written beside it travels inside the journey or the fact itself (its summary, its note), not a second time as details */
      const base: ProposalBase = { personId: d.personId || null, summary: auto, sources };
      if (up && up.ids().length) base.attachments = up.ids();
      sending = journey ? proposeApi.journey(base, journey) : fact ? proposeApi.fact(base, fact) : Promise.reject(new Error('Nothing to send.'));
    } else {
      const plainKind = kind[0];
      if (plainKind === 'journey' || plainKind === 'fact') { u.busy(btn, false); return; }
      const body: SuggestionInput = { personId: d.personId || null, kind: plainKind, summary: d.summary, details: d.details, sources };
      const prop = A.nest(d.proposed.filter((p) => p[0] && p[1]));
      if (Object.keys(prop).length) body.proposed = prop;
      if (up && up.ids().length) body.attachments = up.ids();
      sending = store.suggest(body);
    }
    sending.then(() => {
      remember(DRAFT, null);
      u.show('<div class="wrap narrow"><div class="page-h"><h1>Thank you</h1><p>Your suggestion is waiting for an administrator to review it. You can follow it on your suggestions page.</p></div><div class="actions"><a class="btn" href="#mine">See my suggestions</a>' + (d.personId && st.P[d.personId] ? '<a class="btn quiet" href="#p-' + esc(d.personId) + '">Back to ' + esc(st.P[d.personId].name) + '</a>' : '') + '<a class="btn quiet" href="#suggest">Suggest something else</a></div></div>');
      u.main.focus();
    }, (e: StoreError) => {
      u.busy(btn, false);
      /* a journey: the API's refusal at the field it names (a traveller whose branch is closed is named in it) */
      if (journey && (e.code === 'invalid_journey' || e.code === 'branch_closed')) {
        const firstStop = rowNumbers(u.el('sg-j-stops'), '.stop')[0];
        const r = journeyRefusal(e, { from: places['sg-j-from'].focusId(), to: places['sg-j-to'].focusId(), depart: dates['sg-j-depart'].focusId(), arrive: dates['sg-j-arrive'].focusId(), vessel: 'sg-j-vessel', stops: firstStop ? stopAt[firstStop].place.focusId() : 'sg-j-stops', people: 'sg-j-person', says: 'sg-j-says' });
        u.showErrors(form, [r.id === 'sg-j-person' && e.code === 'branch_closed' ? { id: r.id, msg: r.msg + ' Take them out of the travellers to send the journey without them.' } : r]);
        return;
      }
      if (fact && e.code === 'invalid_fact') { u.showErrors(form, [factRefusal(e, val('sg-f-type'), { place: places['sg-f-place'].focusId(), from: dates['sg-f-from'].focusId(), to: dates['sg-f-to'].focusId(), value: altValue().focus })]); return; }
      if (e.code === 'branch_closed') { closed = true; u.el('sg-scope').innerHTML = v.researchLine({ open: false, reason: 'closed' }); u.showErrors(form, [{ id: '', msg: BRANCH_CLOSED }]); u.el('sg-rest', HTMLFieldSetElement).disabled = true; return; }
      if (e.code === 'anchor_required') { u.showErrors(form, [{ id: 'sg-person', msg: e.message || 'Choose the person this is about.' }]); return; }
      if (e.code === 'unknown_person') { u.showErrors(form, [{ id: 'sg-person', msg: 'That person is no longer in the record. Choose someone else.' }]); return; }
      u.showErrors(form, errorFor(e));
    });
  });
  /* the tab: the one the address names, else the kind of the draft, else (a plain #suggest) the one last shown in
     this visit, else the first; from a profile with nothing typed yet, a correction */
  let wired = false;
  sgShown = (t) => { if (!form.isConnected) return; setGroup(t); if (wired) save(); };
  sgFor = personId || null;
  sgFirst = want || sgTabOf(draft.kind) || (personId ? null : tabsLast(SG) as SgTab | null) || 'correction';
  tabsWire(SG, sgFirst, !want && !personId); wired = true;
  scope();
  u.title('Suggest a change');
  return false;
};
/* what the API refuses in a proposed fact ("title is needed.", "place: give the town…"), at the control it is about */
function factRefusal(e: StoreError, type: string, at2: { place: string; from: string; to: string; value: string }): FormError {
  const m = e.message || 'The fact could not be sent. Try again.', f = (/^([a-z_]+)\b/.exec(m) || ['', ''])[1];
  const at: Record<string, Record<string, string>> = {
    occupation: { title: 'sg-f-title', organization: 'sg-f-org', place: at2.place, from: at2.from, to: at2.to, note: 'sg-f-note', person: 'sg-person' },
    name: { full: 'sg-f-full', kind: 'sg-f-nkind', from_year: 'sg-f-year', person: 'sg-person' },
    alternate: { value: at2.value, field: 'sg-f-field', note: 'sg-f-note', subject: 'sg-person' },
  };
  const id = (at[type] || {})[f] || '';
  return { id, msg: id && /street address/i.test(m) ? TOWN_ONLY : m };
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
  /* a proposed journey reads as a journey, a proposed fact as a fact: not as their raw fields */
  const structured = journeyDraftHtml(s) || factDraftHtml(s);
  if (structured) { delete fields.journey; delete fields.places; delete fields.fact; }
  const prop = A.flat(fields);
  /* a report on a help-wanted action: the answers to what it asked for, instead of the same words run together */
  let report = s.actionId ? '<p class="note">Report on <a href="#help-' + esc(s.actionId) + '">' + esc(s.actionTitle || s.actionId) + '</a></p>' + ((s.answers || []).length ? '<dl class="facts small answers">' + (s.answers || []).map((x) => { return '<dt>' + esc(x.item) + '</dt><dd>' + esc(x.answer) + '</dd>'; }).join('') + '</dl>' : '') : '';
  /* a re-check of an end of line: what was searched again and what came of it */
  if (s.wallId && s.recheck) report = '<p class="note">Re-check of <a href="#wall-' + esc(s.wallId) + '">where the trail stops for ' + esc(st.P[s.wallId]?.name || s.personName || s.wallId) + '</a></p><dl class="facts small answers">' + (s.recheck.what ? '<dt>Searched again</dt><dd>' + esc(s.recheck.what) + '</dd>' : '') + '<dt>Outcome</dt><dd>' + esc(OUTCOME[s.recheck.outcome] || s.recheck.outcome) + '</dd><dt>What it showed</dt><dd>' + esc(s.recheck.result) + '</dd></dl>';
  const extra = s.actionId || (s.wallId && s.recheck) ? s.reportNotes || '' : s.details || '';
  return report + (extra ? '<p class="sg-details">' + esc(extra) + '</p>' : '') + (A.attachmentList ? A.attachmentList(s.attachments) : '') +
    (draft ? '<div class="sto-draft" data-story-draft="' + esc(s.id) + '"></div>' : '') + structured +
    (prop.length ? '<dl class="facts small">' + prop.map((p) => { return '<dt>' + esc(p[0]) + '</dt><dd>' + esc(p[1]) + '</dd>'; }).join('') + '</dl>' : '') +
    ((s.sources || []).length ? '<p class="fam-label">Sources</p><ol class="sg-srcs">' + s.sources.map((x) => { const url = u.safeUrl(x.url); return '<li>' + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(x.title || url) + '</a>' : esc(x.title || '')) + (x.citation ? '<span class="s">' + esc(x.citation) + '</span>' : '') + (url && x.title ? '<span class="s url">' + esc(url) + '</span>' : '') + (x.quote ? '<q>' + esc(x.quote) + '</q>' : '') + '</li>'; }).join('') + '</ol>' : '');
};
A.personLink = (s) => {
  if (!s.personId) return '<span class="note">Not about one person</span>';
  const p = st.P[s.personId];
  return '<a href="#p-' + esc(s.personId) + '">' + esc((p && p.name) || s.personName || s.personId) + '</a>';
};
/* What the Suggest a change form needs to open with a suggestion as it was sent (the form's own draft); or the
   page of its own that changes it and sends it again (`href`: a story, on the page it was written on, which
   withdraws the earlier version itself); or why it cannot be opened anywhere (`why` is HTML). */
function resendDraft(s: Suggestion): { draft: Draft } | { href: string } | { why: string } {
  const kind: string = s.kind, base: Draft = { personId: s.personId || '', kind, sources: (s.sources || []).map((x) => ({ title: x.title, url: x.url, citation: x.citation, quote: x.quote })), again: s.summary };
  if (s.actionId || s.wallId) return { why: 'This is a report: to change it, withdraw it and send a new one from the page it reports on.' };
  if (kind === 'tag') return { why: 'This is a tag on a picture: after withdrawing it, tag the picture again on its own page.' };
  if (kind === 'story' && draftOf(s)) return { href: '#stories-write-' + encodeURIComponent(s.id) };
  if (kind === 'journey') {
    const j = journeyDraftOf(s), raw = s.proposed ? s.proposed.journey : null;
    if (!j) return { why: 'This journey cannot be opened in the form: withdraw it and send it again.' };
    /* a move the member added to their own story is changed there */
    if (isRecord(raw) && raw.kind === 'relocation' && j.people.length === 1 && !!st.user && j.people[0].id === st.user.personId) return { why: 'This is a move from your own story: change or delete it under <a href="#my-story-moves">Your story and pictures</a>.' };
    base.typed = { 'sg-j-from': j.from, 'sg-j-to': j.to, 'sg-j-depart': j.depart, 'sg-j-arrive': j.arrive, 'sg-j-how': j.means === 'unknown' ? '' : j.means, 'sg-j-vessel': j.vessel, 'sg-j-says': j.summary };
    /* the country and region the API kept beside each place, for the map */
    ([['sg-j-from', j.from], ['sg-j-to', j.to]] as const).forEach(([id, name]) => { const h = placeHintOf(s, name); if (h && base.typed) { base.typed[id + ':cc'] = h.cc; base.typed[id + ':rg'] = h.rg; } });
    base.stops = j.stops.map((x) => { const h = placeHintOf(s, x.place); return [x.place, x.date, h ? h.cc : '', h ? h.rg : '']; });
    base.travellers = j.people.map((x) => x.id);
    return { draft: base };
  }
  if (kind === 'fact') {
    const f = factDraftOf(s), text = (k: string): string => { const x = f ? f[k] : ''; return typeof x === 'string' ? x : typeof x === 'number' ? String(x) : ''; };
    const type = text('type');
    /* a place sent with its codes is {place, cc, rg} */
    const pl = f ? f.place : null, at = isRecord(pl) ? pl : f, place = isRecord(pl) ? (typeof pl.place === 'string' ? pl.place : '') : text('place');
    if (type === 'occupation') {
      base.typed = { 'sg-f-type': type, 'sg-f-title': text('title'), 'sg-f-org': text('organization'), 'sg-f-place': place, 'sg-f-from': text('from'), 'sg-f-to': text('to'), 'sg-f-note': text('note') };
      if (at && typeof at.cc === 'string' && at.cc) { base.typed['sg-f-place:cc'] = at.cc; base.typed['sg-f-place:rg'] = typeof at.rg === 'string' ? at.rg : ''; }
    }
    else if (type === 'name') base.typed = { 'sg-f-type': type, 'sg-f-full': text('full'), 'sg-f-nkind': text('kind'), 'sg-f-year': text('from_year') };
    else if (type === 'alternate') base.typed = { 'sg-f-type': type, 'sg-f-field': text('field'), 'sg-f-value': text('value'), 'sg-f-note': text('note') };
    else return { why: 'This kind of record was not sent from the form on this site: to change it, withdraw it and send it again the way it was sent.' };
    base.personId = s.personId || text('person') || text('subject');
    return { draft: base };
  }
  base.summary = s.summary; base.details = s.details;
  base.proposed = A.flat(s.proposed);
  return { draft: base };
}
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
  u.show('<div class="wrap narrow mine-page pg-wide pg-tabbed"><div class="page-h"><h1>My suggestions</h1><p>Everything you have sent, newest first, with what the administrator decided. One that is still waiting can be withdrawn, or changed and sent again.</p></div><p><a class="btn" href="#suggest">Suggest a change</a></p><div id="mine-flash"></div>' + tabsHtml(MINE) +
    '<div id="mine-list" class="pg-panels">' + MINE_TABS.map(([t, , h]) => '<section class="mine-panel"' + panelAttrs(MINE, 'mine-p-' + t) + '><h2 class="h3" id="mine-h-' + t + '" tabindex="-1">' + esc(h) + '</h2><div class="mine-cards" id="mine-c-' + t + '"></div></section>').join('') + '</div></div>');
  const tabs = tabsWire(MINE, want || tabsLast(MINE) || 'waiting', !want);
  drawMine(u.el('mine-list'), tabs);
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
      const gone = isWithdrawn(s), waits = s.status === 'pending', again = waits ? resendDraft(s) : null, files = (s.attachments || []).length;
      cards[mineTabOf(s)].push('<article class="card sg st-' + esc(s.status) + '"><header class="card-h"><span class="status ' + esc(s.status) + '">' + esc(gone ? 'Withdrawn' : A.statusWord(s.status)) + '</span><h3>' + esc(s.summary) + '</h3><p class="note">' + esc(kindWord(s.kind)) + ' · ' + A.personLink(s) + (s.created ? ' · sent ' + esc(u.date(s.created)) : '') + '</p></header>' +
        (gone ? '<p class="note">You withdrew it' + (s.decidedAt ? ' on ' + esc(u.date(s.decidedAt)) : '') + ', so no administrator decided it and nothing of it joined the record.</p>' : s.note ? '<p class="admin-note"><b>Note from the administrator:</b> ' + esc(s.note) + '</p>' : '') +
        '<details><summary>What you sent</summary>' + A.suggestionBody(s) + '</details>' +
        (waits ? '<div class="actions">' + (again && 'draft' in again ? '<button type="button" class="btn quiet small" data-again="' + i + '">Change and send again<span class="sr">: ' + esc(s.summary) + '</span></button>' :
          again && 'href' in again ? '<a class="btn quiet small" href="' + esc(again.href) + '">Change and send again<span class="sr">: ' + esc(s.summary) + '</span></a>' : '') +
          '<button type="button" class="btn quiet small" data-withdraw="' + i + '">Withdraw<span class="sr">: ' + esc(s.summary) + '</span></button></div>' +
          (again && 'why' in again ? '<p class="hint">' + again.why + '</p>' : again && 'draft' in again && files ? '<p class="hint">“Change and send again” withdraws it and opens the form with what you sent. ' + (files === 1 ? 'The file you attached does' : 'The ' + files + ' files you attached do') + ' not come along: add ' + (files === 1 ? 'it' : 'them') + ' again in the form.</p>' : '') +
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
    buttons(box, '[data-again]').forEach((b) => {
      b.addEventListener('click', () => {
        const s = list[Number(b.dataset.again)], r = resendDraft(s);
        if (!('draft' in r)) return;
        u.ask({ title: 'Change it and send it again?', body: '<p>“' + esc(s.summary) + '” is withdrawn now, and the form opens with what you sent, for you to change and send.</p><p><b>Until you send it again, nothing of it is waiting</b> with the administrators' + ((s.attachments || []).length ? ', and the files you attached have to be added again' : '') + '. The withdrawal itself cannot be undone.</p>', ok: 'Withdraw it and open the form', cancel: 'Leave it as it is', danger: true })
          .then((yes) => { if (yes && alive()) withdraw(b, s, () => { remember(DRAFT, JSON.stringify(r.draft)); nav.go(SG.hash(sgTabOf(r.draft.kind) || 'correction').slice(1)); }); });
      });
    });
  }, (e: StoreError) => { if (alive()) MINE_TABS.forEach(([t]) => { u.el('mine-c-' + t).innerHTML = '<p class="field-err">Your suggestions could not be loaded: ' + esc(e.message) + '</p>'; }); });
}
const KIND_WORD: Record<FormKind, string> = { correction: 'Correction', addition: 'Addition', 'new-person': 'Missing person', photo: 'Photograph or document', journey: 'Journey', fact: 'Fact', story: 'Family story', other: 'Other' };
function kindWord(k: string | null | undefined): string { const f = KINDS.find((x) => x[0] === k); return f ? KIND_WORD[f[0]] : (k || ''); }
A.kindWord = kindWord;
