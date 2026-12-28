/* Api mode only, for somebody signed out: the page behind an invitation the site emailed (/invite#<code>), and the one behind
   "Choose a new password" in the email of an administrator's "Help them sign in again" (/new-password#<link>).

   Both are one password field: whoever is here came from their own mailbox, so nothing asks for the address again,
   and what follows is the code of an ordinary sign-in (account.ts `nextStep`). The secret is taken out of the address (and the
   history) at once and kept in this tab until it has been used, so that a reload does not lose it. */
import './ui.ts';
import { st, u, v } from './core.ts';
import { WEAK, authPage, latestCode, nextStep, recall, remember } from './account.ts';
import type { AuthStep } from './account.ts';
import { api } from './store.ts';
import type { StoreError } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** an emailed invitation: who invited you and as whom, and a password */
    join(n?: number): void;
    /** a new password, with the link of an administrator's help */
    helped(n?: number): void;
  }
}

const esc = u.esc, AUTH = { auth: true };
interface Invitation { person: string; invitedBy: string | null; sentTo: string; expiresAt: number }
const invitationApi = {
  open: (code: string): Promise<{ invitation: Invitation }> => api('POST', '/api/auth/invitation', { code }, AUTH),
  join: (code: string, password: string): Promise<AuthStep> => api('POST', '/api/auth/join', { code, password }, AUTH),
  newPassword: (link: string, password: string): Promise<AuthStep> => api('POST', '/api/auth/new-password-link', { link, password }, AUTH),
};

/* one new password, and what is done with it; `gone`: the link itself does not work any more */
function passwordForm(o: { busy: string; send(password: string): Promise<AuthStep>; gone: string; over(message: string): void }): void {
  const form = u.el('f-pw', HTMLFormElement), input = u.el('new-pw', HTMLInputElement);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const pw = input.value, wrong = u.pwProblem(pw);
    if (u.showErrors(form, wrong ? [{ id: 'new-pw', msg: wrong }] : [])) return;
    const btn = u.el('pw-go'); u.busy(btn, true, o.busy); form.inert = true;
    o.send(pw).then(nextStep).then(null, (err: StoreError) => {
      u.busy(btn, false); form.inert = false;
      if (err.code === o.gone) { o.over(err.message); return; }
      if (err.code === 'too_many_codes') latestCode(form);
      u.showErrors(form, [err.code === 'weak_password' ? { id: 'new-pw', msg: WEAK } : { id: '', msg: err.message || 'Something went wrong. Try again.' }]);
    });
  });
}
const pwField = (label: string): string => u.field({ id: 'new-pw', label, type: 'password', autocomplete: 'new-password', required: true, hint: esc(u.PW_RULE) });

/* ---------- an emailed invitation ---------- */
function ended(message: string): void {
  remember('fh-invite', null);
  authPage('This invitation has ended', esc(message), '<div class="actions"><a class="btn" href="#login">Sign in</a></div>', '');
  u.title('Invitation');
}
v.join = (n) => {
  const code = recall('fh-invite');
  if (!code) { ended('There is no invitation in this tab. Open the link in the email again. If you have joined already, sign in.'); return; }
  u.title('You’re invited');
  u.show('');
  u.whileLoading(u.main, 'Opening your invitation…', invitationApi.open(code)).then(({ invitation: i }) => {
    const first = i.person.split(' ')[0];
    authPage('Welcome, ' + first,
      '<b>' + esc(i.invitedBy || 'A family administrator') + '</b> has invited you to <b>' + esc(u.siteTitle()) + '</b>. You join as <b>' + esc(i.person) + '</b>.',
      '<form id="f-pw" class="form" novalidate>' + u.formTop() + pwField('Choose a password') +
      '<p class="note">You sign in with this password and your email address, ' + esc(i.sentTo) + '. Next we send a code there: type it in, and you are in.</p>' +
      '<button class="btn" type="submit" id="pw-go">Join the family</button></form>' +
      '<p class="note">Not ' + esc(first) + '? Then please close this page: the invitation is for them alone.</p>',
      '<a href="#login">Joined already? Sign in</a>');
    passwordForm({ busy: 'One moment…', gone: 'invite_invalid', over: ended, send: (pw) => invitationApi.join(code, pw).then((r) => {
      remember('fh-invite', null);
      if (r.next === 'signin') st.flash = 'You have joined. Sign in with your email address and the password you just chose.';
      return r;
    }) });
  }, (e: StoreError) => { if (e.code === 'invite_invalid') ended(e.message); else u.problem('Your invitation could not be opened', e, () => { v.join(n); }); });
};

/* ---------- a new password, with an administrator's help ---------- */
const HELP_KEY = 'fh-help';
function noHelp(message: string): void {
  remember(HELP_KEY, null);
  authPage('This link has ended', esc(message), '<div class="actions"><a class="btn" href="#login">Go to the sign-in page</a></div>', '');
  u.title('Choose a new password');
}
v.helped = () => {
  const given = /^#([0-9a-f-]{36}\.[A-Za-z0-9_-]{20,})$/i.exec(location.hash);
  if (given) { remember(HELP_KEY, given[1]); history.replaceState(history.state, '', location.pathname); }
  const link = recall(HELP_KEY);
  if (!link) { noHelp('Open the link in the email again. If it does not work, ask a family administrator to help you sign in again.'); return; }
  authPage('Choose a new password', 'It takes the place of the old one. Next we email you a code: type it in, and you are signed in.',
    '<form id="f-pw" class="form" novalidate>' + u.formTop() + pwField('New password') + '<button class="btn" type="submit" id="pw-go">Save my password and continue</button></form>',
    '<a href="#login">Remember the old one after all? Sign in with it</a>');
  passwordForm({ busy: 'Saving…', gone: 'link_invalid', over: noHelp, send: (pw) => invitationApi.newPassword(link, pw).then((r) => {
    remember(HELP_KEY, null);
    if (r.next === 'signin') st.flash = 'Your new password is saved. Sign in with it.';
    return r;
  }) });
  u.title('Choose a new password');
};
