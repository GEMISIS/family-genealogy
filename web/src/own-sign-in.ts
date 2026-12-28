/* Api mode only, for somebody signed in: how they sign in from now on, and with which address.

     /second-step     "How do you want to sign in?": an app or codes by email, two equal answers. It comes by itself after the
                      first emailed code (`user.choose`; the router leads there before anything else), and from the account page later
     /authenticator   the app: its key, then its first code
     /change-address  another email address: password, then the code sent to the new one
     /address-back    for anybody with the link: "This was not me", from the email to the address there was

   An open session is not enough to change any of it. The server says when it wants the password first (`password_needed`), and the
   page then asks for it in its own place, as an ordinary step. */
import './ui.ts';
import { A, addRoute, st, u, v } from './core.ts';
import { MAIL_ONLY, appFormHtml, authPage, enter, recall, remember, wireAppForm } from './account.ts';
import { nav } from './nav.ts';
import { api } from './store.ts';
import type { FormError } from './ui.ts';
import type { StoreError, TotpSetup, User } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** an authenticator app or codes by email: asked once, and to change it */
    secondStep(n?: number): void;
    /** an authenticator app in place of codes by email, or beside them */
    authenticator(n?: number): void;
    /** another email address for this account */
    changeAddress(n?: number): void;
    /** the old address again, with the link that was sent there */
    'address-back'(n?: number): void;
  }
}

const esc = u.esc, field = u.field, val = u.val;
const ownApi = {
  byEmail: (current?: string): Promise<{ mfa: User['mfa'] }> => api('POST', '/api/auth/second-step', { choice: 'email', ...(current === undefined ? {} : { current }) }),
  appSetup: (current?: string): Promise<TotpSetup> => api('POST', '/api/auth/app/setup', current === undefined ? {} : { current }),
  appVerify: (code: string, emailBackup: boolean): Promise<{ mfa: User['mfa'] }> => api('POST', '/api/auth/app/verify', { code, emailBackup }),
  address: (email: string, current: string): Promise<unknown> => api('POST', '/api/auth/address', { email, current }),
  addressConfirm: (code: string): Promise<{ email: string }> => api('POST', '/api/auth/address/confirm', { code }),
  addressBack: (link: string): Promise<unknown> => api('POST', '/api/auth/address-back', { link }, { auth: true }),
};
const sorry = (e: StoreError): FormError[] => [{ id: '', msg: e.message || 'That did not work. Try again.' }];

/* on from these pages: into the site for the first time, or back to where the change was asked for */
function onward(said: string, first: boolean): void {
  const me = st.user; if (!me) return;
  if (!st.loaded) { void enter(me); return; }
  st.flash = said || null;
  nav.go(first ? 'home' : 'account-signin', first ? { replace: true } : {});
}
function settled(mfa: User['mfa']): void { if (st.user) { const { choose: _asked, ...me } = st.user; st.user = { ...me, mfa }; A.drawHeader(); } }

/* the password they have now, asked for on the page itself */
const nowField = (): string => '<input type="text" name="username" autocomplete="username" value="' + esc(st.user?.email || '') + '" readonly hidden>' +
  field({ id: 'own-now', label: 'Your password now', type: 'password', autocomplete: 'current-password', required: true });
function askPassword<T>(button: string, run: (current: string) => Promise<T>, done: (x: T) => void): void {
  authPage('First, your password', 'It has been a while since you signed in, so please enter your password once more. Then we go on.',
    '<form id="f-now" class="form" novalidate>' + u.formTop() + nowField() + '<button class="btn" type="submit" id="now-go">' + esc(button) + '</button></form>', '<a href="#second-step">Go back</a>');
  const form = u.el('f-now', HTMLFormElement), input = u.el('own-now', HTMLInputElement);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (u.showErrors(form, input.value ? [] : [{ id: 'own-now', msg: 'Enter the password you sign in with.' }])) return;
    const btn = u.el('now-go'); u.busy(btn, true, 'One moment…'); form.inert = true;
    run(input.value).then(done, (err: StoreError) => { u.busy(btn, false); form.inert = false; if (err.code !== 'signin') u.showErrors(form, err.code === 'wrong_password' ? [{ id: 'own-now', msg: err.message }] : sorry(err)); });
  });
  input.focus();
}

/* ---------- the choice ---------- */
v.secondStep = () => {
  const me = st.user; if (!me) return;
  const first = me.choose === true, mail = me.mfa === 'email', mails = first || mail || me.emailCodes === true;
  const card = (h: string, words: string, note: string, id: string, button: string): string => '<section class="ss-card" aria-labelledby="' + id + '-h"><h2 id="' + id + '-h">' + h + '</h2><p>' + words + '</p>' + (note ? '<p class="note">' + note + '</p>' : '') + '<button type="button" class="btn" id="' + id + '">' + button + '</button></section>';
  authPage('How do you want to sign in?', (first ? 'Your email address is confirmed. ' : '') + 'You sign in with your password and then a code. Where should the code come from?',
    '<div class="ss-cards">' +
    card('Use an authenticator app', 'An app on your phone shows a new code every half minute. This is the stronger choice, and it works when an email is slow to arrive. Setting it up takes a couple of minutes.', '', 'ss-app', first || mail ? 'Set up an app' : 'Set up a new app') +
    (mails ? card('Just use codes by email', 'We email you a code each time you sign in' + (first ? ', like the one you just typed in' : '') + '. There is nothing to set up.', esc(MAIL_ONLY) + '.', 'ss-mail', first || !mail ? 'Use codes by email' : 'Keep codes by email') : '') +
    '</div><p class="field-err" id="ss-err" role="alert"></p>' + (first ? '<p class="note">You can change this later on your account page, under Signing in.</p>' : ''),
    first ? '' : '<a href="#account-signin">Back to your account</a>');
  const app = u.el('ss-app', HTMLButtonElement), byMail = u.$('ss-mail', HTMLButtonElement);
  app.addEventListener('click', () => { nav.go('authenticator'); });
  byMail?.addEventListener('click', () => {
    if (mail && !first) { nav.go('account-signin'); return; }
    const done = (r: { mfa: User['mfa'] }): void => { settled(r.mfa); onward('From now on we email you a code when you sign in. The authenticator app is not used any more.', first); };
    u.busy(byMail, true, 'One moment…'); app.disabled = true; u.el('ss-err').textContent = '';
    ownApi.byEmail().then(done, (e: StoreError) => {
      if (e.code === 'signin') return;
      if (e.code === 'password_needed') { askPassword('Use codes by email', ownApi.byEmail, done); return; }
      u.busy(byMail, false); app.disabled = false; u.el('ss-err').textContent = e.message || 'That did not work. Try again.';
    });
  });
  u.title('How you sign in');
};

/* ---------- the app ---------- */
v.authenticator = (n) => {
  const me = st.user; if (!me) return;
  const first = me.choose === true, byMail = me.mfa === 'email' || me.mfa === 'totp+email';
  const draw = (key: TotpSetup): void => {
    authPage(byMail ? 'Use an authenticator app' : 'Set up a new authenticator app',
      byMail ? 'An app on your phone makes your sign-in codes, so nothing has to arrive by email. It takes a couple of minutes.' : 'The app you set up now takes the place of the one you have. Until you have entered its first code, the old one goes on working.',
      appFormHtml({ backup: byMail ? 'Keep codes by email as well, for when my phone is not to hand' : '', button: 'Use this app from now on', under: '' }),
      first ? '<a href="#second-step">Back to the choice</a>' : '<a href="#account-signin">Not now</a>');
    wireAppForm({ key: Promise.resolve(key), over: (e) => e.code === 'signin', verify: (code, backup) => ownApi.appVerify(code, backup).then((r) => {
      settled(r.mfa);
      onward('Your authenticator app is set up. You are asked for its code the next time you sign in.', first);
    }) });
  };
  u.title('Authenticator app');
  u.loading('Preparing your key…');
  ownApi.appSetup().then((key) => { if (n === undefined || A.current(n)) draw(key); }, (e: StoreError) => {
    if (e.code === 'signin' || (n !== undefined && !A.current(n))) return;
    if (e.code === 'password_needed') askPassword('Go on to the app', ownApi.appSetup, draw); else u.problem('The app could not be set up', e, () => { v.authenticator(n); });
  });
};

/* ---------- another address ---------- */
const NEW_KEY = 'fh-new-address';
v.changeAddress = () => {
  const me = st.user; if (!me) return;
  u.title('Change your email address');
  const to = recall(NEW_KEY);
  if (to) { addressCode(to); return; }
  authPage('Change your email address', 'You sign in as <b>' + esc(me.email) + '</b>. We send a code to the new address, and nothing changes until you have entered it.',
    '<form id="f-addr" class="form" novalidate>' + u.formTop() +
    field({ id: 'addr-new', label: 'New email address', type: 'email', autocomplete: 'email', required: true, attrs: ' inputmode="email" spellcheck="false" maxlength="254"' }) + nowField() +
    '<p class="note">We tell your old address as well. Once it is changed you are signed out on your other devices; your assistants stay connected.</p>' +
    '<button class="btn" type="submit" id="addr-go">Email me a code</button></form>', '<a href="#account-signin">Not now</a>');
  const form = u.el('f-addr', HTMLFormElement), now = u.el('own-now', HTMLInputElement);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = val('addr-new'), errs: FormError[] = [];
    if (!u.emailOk(email)) errs.push({ id: 'addr-new', msg: email ? 'Enter a full email address, like name@example.com.' : 'Enter the new address.' });
    if (!now.value) errs.push({ id: 'own-now', msg: 'Enter the password you sign in with.' });
    if (u.showErrors(form, errs)) return;
    const btn = u.el('addr-go'); u.busy(btn, true, 'Sending…'); form.inert = true;
    ownApi.address(email, now.value).then(() => { remember(NEW_KEY, email); addressCode(email); },
      (err: StoreError) => { u.busy(btn, false); form.inert = false; if (err.code !== 'signin') u.showErrors(form, err.code === 'wrong_password' ? [{ id: 'own-now', msg: err.message }] : err.code === 'invalid_email' || err.code === 'same_address' ? [{ id: 'addr-new', msg: err.message }] : sorry(err)); });
  });
};
function addressCode(to: string): void {
  authPage('Check your new mailbox', 'We sent a code to <b>' + esc(to) + '</b>. It can take a minute to arrive; check spam if it does not. It works for half an hour.',
    '<form id="f-addr-code" class="form" novalidate>' + u.formTop() +
    field({ id: 'addr-code', label: 'Code from the email', autocomplete: 'one-time-code', required: true, attrs: ' inputmode="numeric" spellcheck="false" maxlength="12"' }) +
    '<button class="btn" type="submit" id="addr-code-go">Change my address</button></form>' +
    '<p class="note"><b>No email?</b> Check the address above for a slip. None is sent to an address that has an account here already.</p>',
    '<button type="button" class="linkish" id="addr-again">Start again</button><a href="#account-signin" id="addr-leave">Leave it as it is</a>');
  const form = u.el('f-addr-code', HTMLFormElement), input = u.el('addr-code', HTMLInputElement);
  u.el('addr-again').addEventListener('click', () => { remember(NEW_KEY, null); v.changeAddress(); });
  u.el('addr-leave').addEventListener('click', () => { remember(NEW_KEY, null); });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = val('addr-code').replace(/[\s-]/g, '');
    if (u.showErrors(form, /^[0-9]{6}$/.test(code) ? [] : [{ id: 'addr-code', msg: 'Enter the six digits from the email.' }])) return;
    const btn = u.el('addr-code-go'); u.busy(btn, true, 'Checking…'); form.inert = true;
    ownApi.addressConfirm(code).then((r) => {
      remember(NEW_KEY, null);
      if (st.user) st.user = { ...st.user, email: r.email };
      st.flash = 'Your address is changed: from now on you sign in as ' + r.email + '. You are signed out on your other devices.';
      nav.go('account-signin');
    }, (err: StoreError) => { u.busy(btn, false); form.inert = false; if (err.code === 'signin') return; u.showErrors(form, [{ id: err.code === 'invalid_code' ? 'addr-code' : '', msg: err.message || 'That code did not work.' }]); input.select(); });
  });
  input.focus();
}

/* ---------- the old address again ---------- */
const BACK_KEY = 'fh-back';
v['address-back'] = () => {
  const given = /^#([0-9a-f-]{36}\.[A-Za-z0-9_-]{20,})$/i.exec(location.hash);
  if (given) { remember(BACK_KEY, given[1]); history.replaceState(history.state, '', location.pathname); }
  const link = recall(BACK_KEY), over = (message: string): void => { remember(BACK_KEY, null); authPage('This link has ended', esc(message), '<div class="actions"><a class="btn" href="#login">Go to the sign-in page</a></div>', ''); };
  u.title('Put my address back');
  if (!link) { over('Open the link in the email again. If it does not work and you did not change your address yourself, tell a family administrator at once.'); return; }
  authPage('Put your address back?', 'If you did not change the email address of your account yourself, this puts the old one back.',
    '<ul class="back-does"><li>Everybody is signed out, on every device.</li><li>Assistants are disconnected.</li><li>When you sign in, we email a code to this address again. An authenticator app that was set up stops working.</li></ul>' +
    '<p class="note">Your password stays as it is. Change it once you are in; if it does not work any more, ask a family administrator to help you sign in again.</p>' +
    '<p class="field-err" id="back-err" role="alert"></p><button class="btn" type="button" id="back-go">Put my address back</button>', '');
  const btn = u.el('back-go', HTMLButtonElement);
  btn.addEventListener('click', () => {
    u.busy(btn, true, 'One moment…'); u.el('back-err').textContent = '';
    ownApi.addressBack(link).then(() => { remember(BACK_KEY, null); A.signedOut('Your address is back, and everybody was signed out. Sign in and change your password; if it does not work any more, ask a family administrator to help you sign in again.'); },
      (e: StoreError) => { if (e.code === 'link_invalid') { over(e.message); return; } u.busy(btn, false); u.el('back-err').textContent = e.message || 'That did not work. Try again.'; });
  });
};

if (st.api) {
  addRoute({ match: 'second-step', view: (n) => { v.secondStep(n); }, nav: 'account', open: true });
  addRoute({ match: 'authenticator', view: (n) => { v.authenticator(n); }, nav: 'account', open: true });
  addRoute({ match: 'change-address', view: (n) => { v.changeAddress(n); }, nav: 'account', open: true });
}
