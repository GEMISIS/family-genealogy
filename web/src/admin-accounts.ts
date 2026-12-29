/* Api mode, admins only: the accounts (who each one is in the tree, role, status, sign-in) and the identity
   questions members raise at their first sign-in (links they made themselves, requests to be added to the tree).

   Who an account is in the tree is an administrator's decision; administrator rights are the user pool's
   `admins` group, which the role action here changes. Every write is followed by reading the lists again. */
import './ui.ts';
import { A, addRoute, st, u, v } from './core.ts';
import { store } from './store.ts';
import { adminApi } from './admin-api.ts';
import { signOutDialog } from './sign-out-dialog.ts';
import type { AdminAccount, IdentityCandidate, IdentityDecided, IdentityDecision, IdentityRequest, LeftBehind, NewPersonInput, SelfConfirmedLink, UnlinkedAccount } from './admin-api.ts';
import { accountsBySub, askingIfLiving, busy, buttons, flashAt, part, personPicker, reasonForm, refreshTabs, safeId, say, stamp, whoIs } from './admin.ts';
import { familyLines, familyLinesReady, needLinks, needNames, personName } from './admin-names.ts';
import { recordApi } from './admin-record-api.ts';
import { relationWords } from './setup-join.ts';
import type { FormError } from './ui.ts';
import type { StoreError } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** the accounts, with the unlinked ones first */
    adminUsers(seq: number): void;
    /** self-confirmed links and requests to be added to the tree */
    adminIdentity(seq: number): void;
  }
}

const esc = u.esc, field = u.field, val = u.val;

const STATUS_WORD: Record<string, string> = {
  CONFIRMED: 'Active', PENDING: 'Registered: the emailed code not entered yet', UNLINKED: 'Not linked: sees no family data', DISABLED: 'Disabled',
  UNCONFIRMED: 'Email not confirmed yet', FORCE_CHANGE_PASSWORD: 'Must choose a new password', RESET_REQUIRED: 'Must reset the password',
};
const MFA_WORD: Record<string, string> = { totp: 'authenticator app', email: 'emailed codes', 'totp+email': 'authenticator app, emailed codes as backup' };
const LINK_REFUSED: Record<string, string> = {
  person_taken: 'That person already has an account. Each person has one account: unlink or remove the other account first.',
  invalid_person: 'Choose someone in the record who is living and not a child.',
  no_link: 'That account is not linked to anyone in the tree (it may have been unlinked a moment ago).',
  link_changed: 'That had been decided meanwhile. This is how it stands now.',
  not_found: 'That account is no longer there.',
};
const ACCOUNT_REFUSED: Record<string, string> = {
  last_admin: 'This is the only administrator. Make someone else an administrator first; then the rights can be taken away here.',
  cannot_change_self: 'You cannot do this to your own account. Ask another administrator.',
  not_found: 'That account is no longer there.',
};
/* what becomes of a member's own homes, events and pictures when their account goes */
const STAYS = 'Homes, events and pictures of theirs that are on a page stay there, and those still waiting stay under Contributions, sent by “A member”, for you to decide.';
/* what goes with an account that is taken off a person it had chosen itself */
const GOES_WITH = 'What they have added and nobody has approved yet goes with them, and off this person’s page.';
const ASKED_AGAIN = 'they are asked “Is this you?” about that person at their next visit and see no family data until they answer yes';

/* ================= accounts ================= */
v.adminUsers = (seq) => {
  u.show('<div class="wrap">' + A.adminTabs('admin-users') + '<div id="acc-flash"></div>' +
    '<section class="panel" id="acc-unl" aria-labelledby="acc-unl-h" hidden><h2 class="h3" id="acc-unl-h">Unlinked accounts</h2>' +
    '<p class="note">These accounts are not anyone in the tree: they were made directly in the sign-in service, or their link was removed. They can sign in, and see no family data until you link each one to its person.</p><div id="acc-unl-list"></div><div id="acc-unl-form" hidden></div></section>' +
    '<section class="panel" aria-labelledby="acc-h"><h2 class="h3" id="acc-h">Accounts</h2>' +
    '<p class="note">One row for each account. An account belongs to one person in the tree: the person its invite was made for, unless it is changed here. “Manage” opens what can be done with an account.</p>' +
    '<p class="note"><b>Administrator rights come from the sign-in service.</b> The <code>admins</code> group of the Cognito user pool is the source of truth: the role shown here is read from that group, changing a role here changes the group, and a change made in the Cognito console counts just the same.</p>' +
    '<div id="acc-list"></div></section></div>');
  drawAccounts(seq);
  u.title('Admin · accounts');
};

function drawAccounts(seq: number, said?: string): void {
  const none: UnlinkedAccount[] = [];
  /* who an unlinked account was made for is named by id alone */
  const asked = Promise.all([accountsBySub(true), adminApi.unlinked().then((l) => l, () => none)]).then((r) => Promise.all([needNames(r[1].map((x) => x.suggestedPersonId)), needLinks(Array.from(r[0].values(), (x) => x.personId))]).then(() => r));
  u.whileLoading(u.el('acc-list'), 'Fetching the accounts…', asked, { shape: 'rows', count: 5 }).then((r) => {
    if (!A.current(seq)) return;
    const accounts = r[0], me = st.user ? st.user.sub : '', box = u.el('acc-list');
    const list = Array.from(accounts.values()).sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
    drawUnlinked(seq, r[1]);
    box.innerHTML = list.length ? '<table class="tbl acc-tbl"><caption class="sr">Accounts</caption><thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">In the tree</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Last sign-in</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>' +
      list.map((x, i) => {
        const name = x.name || x.email, waits = x.linkStatus === 'pending';
        const tree = x.personId ? '<a href="#p-' + esc(x.personId) + '">' + esc(personName(x.personId, x.personName)) + '</a><br>' + linkSaid(x) +
          (x.researchConsent ? '<br><span class="note">Research consent on' + (waits ? ' (opens nothing until the link is confirmed)' : '') + '</span>' : '') : '<span class="status rejected">Not linked</span>';
        /* `mfa` is the second factor on record: written when it is set up here or, for one set up in the sign-in
           service, the first time it is used. None on record: never signed in, or reset and not set up again. */
        const twoFactor = x.mfa ? 'Two-factor: ' + (MFA_WORD[x.mfa] || x.mfa) : x.mfaResetAt ? 'Helped to sign in again on ' + u.date(x.mfaResetAt) + ', not back yet' : 'Two-factor: none on record yet';
        const invited = x.invitedBy ? whoIs(accounts, x.invitedBy) : '';
        return '<tr><td data-th="Name"><div>' + esc(x.name || '—') + (x.sub === me ? ' <span class="note">(you)</span>' : '') + (x.birthSurname ? '<br><span class="note">born ' + esc(x.birthSurname) + '</span>' : '') +
          (invited ? '<br><span class="note">Invited by ' + esc(invited) + '</span>' : '') + '</div></td>' +
          '<td data-th="Email">' + mail(x.email) + '</td><td data-th="In the tree"><div>' + tree + '</div></td>' +
          '<td data-th="Role">' + (x.isAdmin ? 'Administrator' : 'Member') + '</td>' +
          '<td data-th="Status"><div>' + esc(STATUS_WORD[x.status] || x.status || 'Active') + '<br><span class="note">' + esc(twoFactor) + '</span>' + (x.created ? '<br><span class="note">Joined ' + esc(u.date(x.created)) + '</span>' : '') + '</div></td>' +
          '<td data-th="Last sign-in">' + esc(x.lastSeenAt ? stamp(x.lastSeenAt) : 'Never') + '</td>' +
          '<td class="acts"><button type="button" class="btn quiet small" data-manage="' + i + '" aria-expanded="false" aria-controls="acc-m-' + i + '">Manage<span class="sr"> the account of ' + esc(name) + '</span></button></td></tr>' +
          '<tr class="acc-manage" id="acc-m-' + i + '" hidden><td colspan="7"></td></tr>';
      }).join('') + '</tbody></table>' : '<p class="note">There are no accounts yet.</p>';
    buttons(box, '[data-manage]').forEach((b) => {
      b.addEventListener('click', () => {
        const row = u.el('acc-m-' + b.dataset.manage), open = b.getAttribute('aria-expanded') === 'true';
        /* one account at a time: opening one closes the other */
        buttons(box, '[data-manage][aria-expanded="true"]').forEach((o) => { o.setAttribute('aria-expanded', 'false'); const r2 = u.$(o.getAttribute('aria-controls') || ''); if (r2) { r2.hidden = true; part(r2, 'td', HTMLElement).innerHTML = ''; } });
        if (open) return;
        b.setAttribute('aria-expanded', 'true'); row.hidden = false;
        managePanel(list[+(b.dataset.manage || 0)], part(row, 'td', HTMLElement), seq);
      });
    });
    if (said) flashAt('acc-flash', said);
  }, (e: StoreError) => { const box = u.$('acc-list'); if (A.current(seq) && box) box.innerHTML = '<p class="field-err">The accounts could not be loaded: ' + esc(e.message) + '</p>'; });
}

/* The form that links an account to a person, or to another one. */
function linkForm(box: HTMLElement, o: { id: string; sub: string; name: string; linked: boolean; selfMade?: boolean; opener: HTMLElement; done(said: string): void }): void {
  box.hidden = false;
  box.innerHTML = '<form class="form" novalidate><fieldset class="group"><legend>Who is ' + esc(o.name) + ' in the tree?</legend>' + u.formTop() + '<div class="field" id="' + o.id + '-box"></div>' +
    '<p class="hint">After you save, ' + esc(o.name) + ' has to agree: ' + ASKED_AGAIN + '. ' + (o.selfMade ? GOES_WITH : 'Their research consent is switched off' + (o.linked ? ', so a branch it had opened closes until they give it again' : '') + '.') + '</p>' +
    '<div class="actions"><button type="submit" class="btn">Save the link</button><button type="button" class="btn quiet" data-cancel>Cancel</button></div></fieldset></form>';
  const pk = personPicker(u.el(o.id + '-box'), { id: o.id, label: 'Person in the tree', hint: 'Someone living, who is not a child and has no account yet.' });
  const form = part(box, 'form', HTMLFormElement), go = part(form, 'button[type=submit]', HTMLButtonElement);
  part(form, '[data-cancel]', HTMLButtonElement).addEventListener('click', () => { box.innerHTML = ''; box.hidden = true; if (o.opener.isConnected) o.opener.focus(); });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const person = pk.get();
    if (u.showErrors(form, person ? [] : [{ id: o.id, msg: 'Search for the person and choose them from the list.' }]) || !person) return;
    busy(go, true, 'Saving…');
    askingIfLiving((living) => adminApi.link(o.sub, person.id, living)).then((r) => { o.done(o.name + ' is now linked to ' + person.name + '. They will be asked “Is this you?” at their next visit.' + leftSaid(r)); },
      (err: StoreError) => { busy(go, false); u.showErrors(form, [{ id: err.code === 'invalid_person' || err.code === 'invalid_person_chosen' || err.code === 'person_taken' ? o.id : '', msg: say(err, LINK_REFUSED) }]); });
  });
  form.scrollIntoView({ block: 'nearest' });
  pk.input.focus();
}

/* what stays on the page of the person they were not, and is an administrator's to look at */
function leftSaid(r: { left?: LeftBehind }): string {
  const l = r.left, gone = l?.gone;
  if (gone) return ' The entry they had added is out of the tree again' + (gone.parent ? gone.parent.stays ? '. ' + gone.parent.name + ', the parent they had named, stays: others hang on that entry by now.' : ', and so is ' + gone.parent.name + ', the parent they had named.' : '.');
  const who = l ? personName(l.personId) : '', n = (k: number, one: string, many: string): string => (k === 1 ? '1 ' + one : k + ' ' + many);
  if (!l || !(l.onPage + l.changes)) return '';
  return ' On the page of ' + who + (l.onPage ? ' ' + n(l.onPage, 'entry of theirs stays', 'entries of theirs stay') + ': remove ' + (l.onPage === 1 ? 'it' : 'them') + ' there if wrong.' : '') +
    (l.changes ? (l.onPage ? ' And ' : ' ') + n(l.changes, 'change they asked for there still waits', 'changes they asked for there still wait') + ' in the review queue.' : '');
}

function drawUnlinked(seq: number, list: UnlinkedAccount[]): void {
  const section = u.el('acc-unl'), form = u.el('acc-unl-form');
  section.hidden = !list.length; form.hidden = true; form.innerHTML = '';
  if (!list.length) { u.el('acc-unl-list').innerHTML = ''; return; }
  const done = (said: string): void => { refreshTabs(); drawAccounts(seq, said); };
  u.el('acc-unl-list').innerHTML = '<table class="tbl"><caption class="sr">Unlinked accounts</caption><thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Created</th><th scope="col">Last sign-in</th><th scope="col">Suggested person</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>' +
    list.map((x, i) => {
      const name = x.name || x.email, sug = x.suggestedPersonId;
      return '<tr><td data-th="Name"><div>' + esc(x.name || '—') + (x.isAdmin ? '<br><span class="note">Administrator</span>' : '') + '</div></td><td data-th="Email">' + mail(x.email) + '</td><td data-th="Created">' + esc(u.date(x.created) || '—') + '</td>' +
        '<td data-th="Last sign-in">' + esc(x.lastSeenAt ? stamp(x.lastSeenAt) : 'Never') + '</td>' +
        '<td data-th="Suggested person"><div>' + (sug ? '<a href="#p-' + esc(sug) + '">' + esc(personName(sug)) + '</a><br><span class="note">named when the account was made</span>' : '<span class="note">None</span>') + '</div></td>' +
        '<td class="acts">' + (sug ? '<button type="button" class="btn small" data-unl-yes="' + i + '">Link to ' + esc(personName(sug)) + '<span class="sr">: the account of ' + esc(name) + '</span></button>' : '') +
        '<button type="button" class="btn quiet small" data-unl-pick="' + i + '">' + (sug ? 'Link to someone else' : 'Link to a person') + '<span class="sr">: the account of ' + esc(name) + '</span></button></td></tr>';
    }).join('') + '</tbody></table>';
  const table = u.el('acc-unl-list');
  buttons(table, '[data-unl-pick]').forEach((b) => {
    b.addEventListener('click', () => { const x = list[+(b.dataset.unlPick || 0)]; linkForm(form, { id: 'acc-unl-who', sub: x.sub, name: x.name || x.email, linked: false, opener: b, done: done }); });
  });
  buttons(table, '[data-unl-yes]').forEach((b) => {
    b.addEventListener('click', () => {
      const x = list[+(b.dataset.unlYes || 0)], name = x.name || x.email, sug = x.suggestedPersonId || '', pname = personName(sug);
      u.ask({ title: 'Link ' + name + ' to ' + pname + '?', body: '<p>' + esc(pname) + ' was named when this account was made. Once linked, ' + esc(name) + ' is asked to agree: ' + ASKED_AGAIN + '.</p>', ok: 'Link the account' }).then((yes) => {
        if (!yes) return;
        busy(b, true, 'Linking…');
        adminApi.link(x.sub, sug).then(() => { done(name + ' is now linked to ' + pname + '. They will be asked “Is this you?” at their next visit.'); },
          (e: StoreError) => { busy(b, false); form.hidden = false; form.innerHTML = '<p class="field-err" role="alert">' + esc(say(e, LINK_REFUSED)) + '</p>'; });
      });
    });
  });
}

/* What can be done with one account, in the row that opens under it. */
/* an email address in a table: it may go onto a second line after the "@" or before a full stop, never in the middle of a word */
function mail(s: string): string { return '<span class="acc-mail">' + esc(s).replace('@', '@<wbr>').replace(/\./g, '<wbr>.') + '</span>'; }
/* How an account came to be linked to its person, and what is still owed. Three states: an administrator's link
   that stands (the member said yes, or came with an invitation the site emailed and was told), an administrator's link the member has not yet answered "Is this you?" about, and a
   link the member found themselves, which waits for an administrator. */
function linkSaid(x: AdminAccount): string {
  if (x.linkStatus === 'pending') return '<span class="status pending">Found by the member</span><br><span class="note">Waiting for an administrator to confirm</span>';
  if (!x.settled) return '<span class="status pending">Linked by an administrator</span><br><span class="note">Waiting for the member to answer “Is this you?”</span>';
  return '<span class="note">Linked by an administrator</span>';
}
function managePanel(x: AdminAccount, cell: HTMLElement, seq: number): void {
  const self = !!st.user && x.sub === st.user.sub, name = x.name || x.email, off = x.status === 'DISABLED', pid = safeId(x.sub);
  const pname = x.personId ? personName(x.personId, x.personName) : '', waits = x.linkStatus === 'pending';
  const btn = (act: string, label: string, cls?: string): string => '<button type="button" class="btn ' + (cls === undefined ? 'quiet ' : cls) + 'small" data-do="' + act + '">' + label + '</button>';
  const group = (title: string, text: string, acts: string): string => '<div class="acc-group"><h3 class="fam-label">' + title + '</h3><p class="note">' + text + '</p><div class="actions">' + acts + '</div></div>';
  let h = group('In the tree', x.personId ? (waits ? esc(name) + ' says they are ' + esc(pname) + ', and is in as them. Until you confirm it, ' + (approveFirst() ? 'what they add waits for you' : 'they can change their own page only') + ', and their branch is closed to research.' :
    x.settled ? 'Linked to ' + esc(pname) + ' by an administrator.' : 'Linked to ' + esc(pname) + ' by an administrator. ' + esc(name) + ' has not answered “Is this you?” yet: until they answer yes, they see no family data.') : 'Not linked to anyone: this account sees no family data.',
    (x.personId && waits ? btn('confirm', 'Confirm the link', '') : '') + btn('link', x.personId ? 'Link to someone else' : 'Link to a person') + (x.personId && !self ? btn('unlink', 'Unlink') : ''));
  if (self) h += '<div class="acc-group"><h3 class="fam-label">Your own account</h3><p class="note">Another administrator changes your role, helps you when you cannot sign in, and disables or removes this account: you cannot do those to yourself.</p></div>';
  else {
    h += group('Role', x.isAdmin ? 'An administrator: member of the <code>admins</code> group of the user pool.' : 'A member. Administrators decide suggestions, which changes the record, and manage accounts.', btn('role', x.isAdmin ? 'Remove administrator rights' : 'Make administrator'));
    h += group('Sign-in', off ? 'Disabled: this account cannot sign in.' : '“Help them sign in again” is for a forgotten password or a lost phone. Sign out everywhere when a device is lost. Disabling signs the account out and keeps it out.', (off ? '' : btn('mfa', 'Help them sign in again') + btn('out', 'Sign out everywhere')) + btn(off ? 'enable' : 'disable', off ? 'Enable the account' : 'Disable the account'));
    h += group('Remove', 'Deletes the account and its sign-in for good. The person stays in the tree.', btn('remove', 'Remove the account'));
  }
  cell.innerHTML = '<div class="acc-panel" role="group" aria-label="Manage the account of ' + esc(name) + '">' + h + '</div><p class="field-err" id="acc-e-' + pid + '" role="alert" hidden></p><div class="acc-form" id="acc-f-' + pid + '" hidden></div>';
  const formBox = u.el('acc-f-' + pid), errBox = u.el('acc-e-' + pid);
  const done = (said: string) => (): void => { refreshTabs(); drawAccounts(seq, said); };
  /* an act that needs no more than a yes: ask, do it, read the accounts again */
  function ask(b: HTMLButtonElement, question: { title: string; body: string; ok: string; danger?: boolean }, run: () => Promise<unknown>, said: string, words: Record<string, string>): void {
    errBox.hidden = true; formBox.hidden = true; formBox.innerHTML = '';
    u.ask({ cancel: 'Go back', ...question }).then((yes) => {
      if (!yes) return;
      busy(b, true, 'Saving…');
      run().then(done(said), (e: StoreError) => {
        if (e.code === 'no_link' || e.code === 'not_found') { drawAccounts(seq, say(e, words)); return; }
        busy(b, false); errBox.textContent = say(e, words); errBox.hidden = false;
      });
    });
  }
  buttons(cell, '[data-do]').forEach((b) => {
    b.addEventListener('click', () => {
      const act = b.dataset.do;
      errBox.hidden = true;
      if (act === 'link') linkForm(formBox, { id: 'acc-who-' + pid, sub: x.sub, name: name, linked: !!x.personId, selfMade: waits, opener: b, done: (said) => { done(said)(); } });
      else if (act === 'confirm') ask(b, { title: 'Confirm that ' + name + ' is ' + pname + '?', body: '<p>Only confirm if you know this account belongs to that person. Once the link is confirmed, their research consent can open that branch of the family: everyone signed in, and the assistants they connect, may then send in findings about ' + esc(pname) + ', their ancestors and their descendants.</p>', ok: 'Confirm the link' },
        () => adminApi.confirmLink(x.sub), 'The link between ' + name + ' and ' + pname + ' is confirmed.', LINK_REFUSED);
      else if (act === 'unlink') ask(b, { title: 'Unlink ' + name + ' from ' + pname + '?', body: '<p>The account stays and can still sign in, but it is no longer anyone in the tree: it sees no family data until you link it again, ' + (waits ? '' : 'its research consent is switched off, ') + 'and the connections it gave to assistants stop working.</p><p>' + (waits ? GOES_WITH + ' They are told, and asked who they are: you find that among the requests on the Identity page.' : 'Nothing in the record about ' + esc(pname) + ' changes.') + '</p>', ok: 'Unlink the account', danger: true },
        () => adminApi.unlink(x.sub), name + ' is no longer linked to anyone in the tree.', LINK_REFUSED);
      else if (act === 'role') ask(b, x.isAdmin ? { title: 'Remove administrator rights from ' + name + '?', body: '<p>' + esc(name) + ' is taken out of the <code>admins</code> group of the user pool and no longer sees the admin pages. It takes effect at once.</p>', ok: 'Remove administrator rights', danger: true } :
        { title: 'Make ' + name + ' an administrator?', body: '<p>' + esc(name) + ' is added to the <code>admins</code> group of the user pool. Administrators decide suggestions, which changes the record, see every account, and can invite, hide and remove.</p>', ok: 'Make administrator' },
        () => adminApi.setAdmin(x.sub, !x.isAdmin), x.isAdmin ? name + ' is no longer an administrator.' : name + ' is now an administrator.', ACCOUNT_REFUSED);
      /* one press for whatever keeps them out; the server knows whether codes are emailed here, and what to tell them */
      else if (act === 'mfa') {
        formBox.hidden = true; formBox.innerHTML = '';
        signOutDialog({ title: 'Help ' + name + ' sign in again?', body: '<p>For a forgotten password or a lost phone. <b>Be sure it is really ' + esc(name) + ' who is asking</b>: speak to them first.</p><p>They are signed out everywhere, an authenticator app they had stops working, and an email to <b>' + esc(x.email) + '</b> tells them what to do next.</p>',
          tick: 'Also disconnect their assistants and personal tokens', ok: 'Help them sign in again', busy: 'One moment…', opener: b,
          run: (assistants) => adminApi.resetMfa(x.sub, assistants).then((r) => { if (r.sent === false) throw Object.assign(new Error('Their second step is cleared, but the email to them could not be sent just now. Press the button again in a minute.'), { code: 'mail_failed', status: 502 }); }),
          done: (assistants) => { done('We have emailed ' + name + ' what to do next' + (assistants ? ', and disconnected their assistants and personal tokens' : '') + '. If it does not arrive, ask them to look in their spam folder.')(); } });
      }
      else if (act === 'out') {
        formBox.hidden = true; formBox.innerHTML = '';
        signOutDialog({ title: 'Sign ' + name + ' out everywhere?', body: '<p>' + esc(name) + ' is signed out of this site at once, on every device, and has to sign in again on each. Their password and two-factor sign-in stay as they are, and they are told by email.</p>',
          tick: 'Also disconnect their assistants and personal tokens', opener: b, run: (assistants) => adminApi.signOut(x.sub, assistants),
          done: (assistants) => { done(name + ' is signed out everywhere' + (assistants ? ', and their assistants and personal tokens are disconnected.' : '. Their assistants and personal tokens still work.'))(); } });
      }
      else if (act === 'enable') ask(b, { title: 'Enable ' + name + '’s account?', body: '<p>They will be able to sign in again.</p>', ok: 'Enable the account' }, () => adminApi.setDisabled(x.sub, false), name + '’s account is enabled again.', ACCOUNT_REFUSED);
      else if (act === 'disable') reasonForm(formBox, {
        id: 'acc-dis-' + pid, legend: 'Disable ' + name + '’s account', submit: 'Disable the account', danger: true, opener: b, words: ACCOUNT_REFUSED,
        intro: esc(name) + ' is signed out at once, on every device and in every assistant they connected, and cannot sign in until the account is enabled again. Nothing is deleted: “Enable the account” puts it back.',
        confirm: { title: 'Disable ' + name + '’s account?', body: '<p>They are signed out now and kept out until you enable the account again. The connections they gave to assistants are ended and are not restored by enabling it.</p>', ok: 'Disable the account' },
        run: (reason) => adminApi.setDisabled(x.sub, true, reason), done: done(name + '’s account is disabled.'),
      });
      else if (act === 'remove') reasonForm(formBox, {
        id: 'acc-rm-' + pid, legend: 'Remove ' + name + '’s account for good', submit: 'Remove the account', danger: true, opener: b, words: ACCOUNT_REFUSED,
        intro: '<b>What goes:</b> the sign-in (' + esc(x.email) + ', its password and two-factor set-up), the account itself with its link' + (pname ? ' to ' + esc(pname) : '') + ' and its research consent, every open session and every connection to an assistant' + (pname ? '' : ', and what they have added about themselves while they wait to be linked') + '. ' +
          '<b>What stays:</b> ' + (pname ? esc(pname) + ' in the tree, with everything recorded about them' : 'the tree') + ', and what the account has already sent in. ' + STAYS + ' <b>This cannot be undone:</b> to come back, ' + esc(name) + ' needs a new invite.',
        confirm: { title: 'Remove ' + name + '’s account for good?', body: '<p>The account and its sign-in are deleted. This cannot be undone; a new invite is the only way back.</p>', ok: 'Remove the account' },
        run: (reason) => adminApi.removeAccount(x.sub, reason), done: done(name + '’s account was removed for good. The change log keeps your reason.'),
      });
    });
  });
}

/* ================= identity: links members made themselves, and requests to be added ================= */
v.adminIdentity = (seq) => {
  u.show('<div class="wrap">' + A.adminTabs('admin-identity') + '<div id="idn-flash"></div>' +
    '<section class="panel idn-claims" aria-labelledby="idn-claim-h"><h2 class="h3" id="idn-claim-h">Is this them?</h2>' +
    '<p class="note">They joined with an invitation, said who they are in the tree, and are in as that person already; or they were not in the tree, and added themselves as a relative of somebody who is. ' + (approveFirst() ? 'What they add there waits for you before the family sees it, and their branch is closed to research until you say yes.' : 'What they add about themselves shows to the family straight away. Until you say yes, they can change no other page, and their branch is closed to research.') + ' If you are not sure, ask them, or ask a relative.</p><div id="idn-self"></div>' +
    '<div id="idn-held" hidden><h3 class="h3 idn-h">Waiting to be let in</h3><p class="note">These have to wait: an administrator had said no to them before, or they have not been back since they chose. The family record is closed to them until you approve.</p><div id="idn-claim"></div></div></section>' +
    '<h2 class="h3 idn-h" id="idn-req-h">Requests to be added to the tree</h2><p class="note adm-lede">From members who could not find themselves. They fill in their own details meanwhile, which go to whoever you link them to. Their account sees no family data until you have decided and, when you link it to somebody already in the tree, until they have answered “Is this you?”.</p><div id="idn-req"></div><p class="note" id="idn-more" hidden></p></div>');
  drawIdentity(seq);
  u.title('Admin · identity');
};
function drawIdentity(seq: number, said?: string, after?: string): void {
  /* the two lists come in one answer: each waits in its own box */
  const both = Promise.all([adminApi.identity(after), accountsBySub().then((m) => m, () => null), familyLinesReady()]).then((r) => {
    const q = r[0];
    return needLinks([...q.selfConfirmed.flatMap((x) => [x.personId, ...(x.candidates || []).map((c) => c.personId)]), ...q.requests.flatMap((x) => [x.claim?.personId, ...(x.candidates || []).map((c) => c.personId)])]).then(() => r);
  });
  u.whileLoading(u.el('idn-self'), 'Fetching who has said who they are…', both, { shape: 'rows', count: 2 }).then((r) => {
    if (!A.current(seq)) return;
    const q = r[0], accounts = r[1], selfBox = u.el('idn-self'), reqBox = u.el('idn-req');
    const done = (text: string): void => { refreshTabs(); drawIdentity(seq, text); };
    drawSelfMade(selfBox, q.selfConfirmed, done);
    const claims = q.requests.filter((x) => x.kind === 'claim' && x.claim), asks = q.requests.filter((x) => !(x.kind === 'claim' && x.claim));
    u.el('idn-held').hidden = !claims.length;
    drawClaims(u.el('idn-claim'), claims, accounts, done);
    reqBox.innerHTML = asks.length ? '' : '<p class="note">No requests are waiting.</p>';
    asks.forEach((x) => { reqBox.appendChild(requestCard(x, accounts ? accounts.get(x.sub) : undefined, done)); });
    /* fifty claims and requests at a time, oldest first: the next ones take their place, and a decision goes back to the first */
    const rest = u.el('idn-more');
    rest.hidden = !q.more && !after;
    rest.innerHTML = 'Claims and requests are shown fifty at a time, the oldest first; ' + q.total + ' are waiting. ' + (after ? '<button type="button" class="btn quiet small" data-idn="">Back to the first ones</button> ' : '') + (q.more ? '<button type="button" class="btn quiet small" data-idn="' + esc(q.more) + '">Show the next ones</button>' : '');
    buttons(rest, '[data-idn]').forEach((b) => { b.addEventListener('click', () => { drawIdentity(seq, undefined, b.dataset.idn || undefined); u.el(b.dataset.idn ? 'idn-req-h' : 'idn-claim-h').scrollIntoView(); }); });
    if (said) flashAt('idn-flash', said);
  }, (e: StoreError) => { const box = u.$('idn-self'); if (A.current(seq) && box) box.innerHTML = '<p class="field-err">The identity questions could not be loaded: ' + esc(e.message) + '</p>'; });
}

/* (the site's setting, which is what becomes of members' changes: the reader here is an administrator, whose own never wait) */
const approveFirst = (): boolean => !!(st.meta && st.meta.approveFirst);

/* how much somebody has filled in, and nothing of what */
function countAdded(a: { homes: number; events: number; pictures: number } | undefined): string {
  const one = (n: number, word: string): string[] => (n ? [n + ' ' + word + (n === 1 ? '' : 's')] : []);
  return a ? [...one(a.homes, 'home'), ...one(a.events, 'life event'), ...one(a.pictures, 'picture')].join(', ') : '';
}
/* where what a member added to the page they are on stands: on it, waiting, or neither */
function stands(a: SelfConfirmedLink['added']): string {
  const all = a.homes + a.events + a.pictures, rest = all - a.onPage - a.waiting;
  if (a.onPage === all) return all === 1 ? 'It is on the page.' : 'All of it is on the page.';
  return [a.onPage ? a.onPage + ' on the page' : '', a.waiting ? a.waiting + ' waiting under <a href="#admin-contributions">Contributions</a>' : '', rest ? rest + ' declined or hidden' : ''].filter(Boolean).join(', ') + '.';
}
/* said after “Yes, that is them” */
function theirsNow(a: SelfConfirmedLink['added']): string {
  if (approveFirst()) return ' What they have added is under Contributions, for you to look at.';
  const all = a.homes + a.events + a.pictures;
  return (!a.onPage ? '' : (a.onPage === all ? ' What they have added is on the page already, and' : ' What is on the page of it was there already, and') + ' the change log lists it under “What members changed”.') +
    (a.waiting ? ' What still waits is under Contributions.' : '');
}
function addedLine(x: IdentityRequest): string {
  const said = countAdded(x.added);
  return said ? '<p class="note idn-added">Has added ' + said + ' meanwhile. ' + (approveFirst() ? 'You review them once the account is linked.' : 'It shows on the page once the account is linked; anything declined or hidden stays so.') + '</p>' : '';
}

/* who an account is here: the name on it, and its address */
const whose = (x: { name: string; email: string }): string => (x.name ? x.name + ' (' + x.email + ')' : x.email);
const bornOf = (x: { birthYear: number | null; parents: string[] }): string => (x.birthYear ? 'born ' + x.birthYear : 'year of birth not on record') + (x.parents.length ? ' · parents ' + x.parents.join(' and ') : '');

/* who somebody who added themselves says they are: to whom, through whom, and what is left to do */
function joinedAs(x: SelfConfirmedLink, pname: string): { said: string; more: string } | null {
  const j = x.join;
  if (!j) return null;
  const link = (p: { personId: string | null; name: string }): string => (p.personId ? '<a href="#p-' + esc(p.personId) + '">' + esc(p.name) + '</a>' : '<b>' + esc(p.name) + '</b>'), mark = '\u0001';
  const as = esc(relationWords(j.relation, mark, j.sex)).replace(mark, link(j.relative));
  const through = j.parent && j.placed ? ' through ' + link(j.parent) + (j.parent.made ? ' <span class="note">(added with them)</span>' : '') : '';
  const twins = x.namesakes || [];
  return {
    said: 'added themselves as ' + as + through + (j.placed ? '' : ': <b>not placed</b>'),
    more: (j.placed ? '' : '<p class="idn-place">The tree does not say who the parents of ' + (j.siblingOf ? esc(j.siblingOf) : esc(j.relative.name)) + ' are, so <a href="#p-' + esc(x.personId) + '">' + esc(pname) + '</a> is tied to nobody yet.' + (j.parent ? ' Their mother or father, they say, is <b>' + esc(j.parent.name) + '</b>, a brother or sister of ' + esc(j.siblingOf || j.relative.name) + '.' : '') + ' Add the connection on their page.</p>') +
      (twins.length ? '<p class="idn-place">There is another of that name in the tree: ' + twins.map((c) => '<a href="#p-' + esc(c.personId) + '">' + esc(c.name) + '</a> <span class="note">(' + esc(candidateYears(c)) + ')</span>').join(', ') + '. If that is them, use “They are someone else”.</p>' : ''),
  };
}

/* Whoever linked themselves, one tap each: yes, that is them; they are someone else (chosen or added under the line); not them. */
function drawSelfMade(box: HTMLElement, links: SelfConfirmedLink[], done: (said: string) => void): void {
  box.innerHTML = links.length ? '<ul class="idn-claim-list idn-self-list">' + links.map((x, i) => {
    const who = whose(x), pname = personName(x.personId, x.personName), some = countAdded(x.added), joined = joinedAs(x, pname);
    const act = (what: string, cls: string, label: string, more: string): string => '<button type="button" class="btn' + cls + ' small" data-self="' + what + '" data-i="' + i + '"' + (what === 'other' ? ' aria-expanded="false" aria-controls="idn-other-' + i + '"' : '') + '>' + label + '<span class="sr">: ' + esc(more) + '</span></button>';
    return '<li><p><b>' + esc(who) + '</b> ' + (joined ? joined.said + ' <span class="note">· in the tree as <a href="#p-' + esc(x.personId) + '">' + esc(pname) + '</a>, ' + (x.birthYear ? 'born ' + x.birthYear : 'year of birth not given') : 'says they are <a href="#p-' + esc(x.personId) + '">' + esc(pname) + '</a> <span class="note">(' + esc(bornOf(x)) + ')') + (x.since ? ' · since ' + esc(u.date(x.since)) : '') + '</span></p>' + (joined ? joined.more : '') +
      '<p class="note idn-added">' + (some ? 'Has added ' + some + '. ' + stands(x.added) : 'Has added nothing yet.') + '</p>' +
      '<span class="actions">' + act('yes', '', 'Yes, that is them', who + ' is ' + pname) + act('other', ' quiet', 'They are someone else', who + ' is not ' + pname) + act('no', ' quiet', 'Not them', who + ' is not ' + pname) + '</span>' +
      '<p class="field-err" id="idn-self-err-' + i + '" role="alert" hidden></p><div class="idn-other" id="idn-other-' + i + '" hidden></div></li>';
  }).join('') + '</ul>' : '<p class="note">Nobody is waiting for an answer.</p>';
  buttons(box, '[data-self]').forEach((b) => {
    b.addEventListener('click', () => {
      const i = +(b.dataset.i || 0), x = links[i], what = b.dataset.self, name = x.name || x.email, pname = personName(x.personId, x.personName), other = u.el('idn-other-' + i);
      if (what === 'other') {
        const open = other.hidden;
        other.hidden = !open; b.setAttribute('aria-expanded', String(open)); other.innerHTML = '';
        if (open) other.appendChild(requestCard({ id: 'self-' + x.sub, sub: x.sub, email: x.email, created: x.since, details: x.details, candidates: x.candidates }, undefined, done, {
          account: name, pname, added: !!x.join,
          decide: (body) => ('existingPersonId' in body ? askingIfLiving((living) => adminApi.someoneElse(x, body, living)) : 'person' in body ? adminApi.someoneElse(x, body.parents ? { person: body.person, parents: body.parents, ...(body.allowDuplicate ? { allowDuplicate: true as const } : {}) } : { person: body.person, ...(body.allowDuplicate ? { allowDuplicate: true as const } : {}) }) : Promise.reject(new Error('Choose who they are.')))
            .then((r) => ({ id: x.sub, status: 'approved' as const, sub: x.sub, ...(r.personId ? { personId: r.personId } : {}), settled: 'person' in body, ...(r.left ? { left: r.left } : {}) })),
        }));
        return;
      }
      const go = (): void => {
        busy(b, true, 'Saving…');
        (what === 'yes' ? adminApi.yesThem(x) : adminApi.notThem(x)).then((r) => {
          if (x.join) { store.invalidate(); A.reloadIndex(); }
          done(what === 'yes' ? (x.join ? pname + ' is confirmed, and is in the tree like everybody else.' : name + ' is ' + pname + '.') + theirsNow(x.added) : (x.join ? 'Noted. ' + name + ' is told, and is' : 'Noted: ' + name + ' is not ' + pname + '. They are told, and are') + ' among the requests to be added now, with everything they have filled in.' + leftSaid(r));
        }, (e: StoreError) => {
          busy(b, false);
          if (decidedMeanwhile(e)) { done(say(e, LINK_REFUSED)); return; }
          const err = u.el('idn-self-err-' + i); err.textContent = say(e, LINK_REFUSED); err.hidden = false;
        });
      };
      if (what === 'yes') { go(); return; }
      if (x.join) {
        u.ask({ title: 'Take ' + pname + ' off the tree again?', body: '<p>The family record closes to them, and the entry they added is removed' + (x.join.parent && x.join.parent.made ? ', with <b>' + esc(x.join.parent.name) + '</b>, the parent they named, unless others hang on that entry' : '') + '. They are told, kindly, that they could not be placed there, and asked how they are related. They keep everything they have filled in about their life.</p><p>If only the connection is wrong, go back and correct it on their page instead. If they are somebody who is in the tree already, use “They are someone else”.</p>', ok: 'Not them', cancel: 'Go back' }).then((sure) => { if (sure) go(); });
        return;
      }
      u.ask({ title: name + ' is not ' + pname + '?', body: '<p>The family record closes to them. They are told, kindly, that they were not matched with this entry, and asked how they are related. They keep everything they have filled in that nobody has approved yet, and the name and date of birth they gave go from ' + esc(pname) + '’s page again.</p><p>If you know who they are, use “They are someone else” instead: then it goes to the right person at once.</p>', ok: 'Not them', cancel: 'Go back' }).then((sure) => { if (sure) go(); });
    });
  });
}
const decidedMeanwhile = (e: StoreError): boolean => e.code === 'already_decided' || e.code === 'not_found' || e.code === 'link_changed' || e.code === 'no_link';

/* One tap each: "<email> says they are <name>": approve, or not them. */
function drawClaims(box: HTMLElement, claims: IdentityRequest[], accounts: Map<string, AdminAccount> | null, done: (said: string) => void): void {
  box.innerHTML = claims.length ? '<ul class="idn-claim-list">' + claims.map((x, i) => {
    const c = x.claim!, acct = accounts ? accounts.get(x.sub) : undefined, who = whose({ name: acct?.name || '', email: x.email }), pname = personName(c.personId, c.name), about = bornOf(c);
    return '<li><p><b>' + esc(who) + '</b> says they are <a href="#p-' + esc(c.personId) + '">' + esc(pname) + '</a> <span class="note">(' + esc(about) + ')' + (x.created ? ' · ' + esc(u.date(x.created)) : '') + '</span></p>' +
      addedLine(x) +
      (c.hasAccount ? '<p class="note">' + esc(pname) + ' already has an account, so this cannot be approved. Say it is not them, or unlink the other account first.</p>' : '') +
      '<span class="actions">' + (c.hasAccount ? '' : '<button type="button" class="btn small" data-claim="ok" data-i="' + i + '">Approve<span class="sr">: ' + esc(who) + ' is ' + esc(pname) + '</span></button>') +
      '<button type="button" class="btn quiet small" data-claim="no" data-i="' + i + '">Not them<span class="sr">: ' + esc(who) + ' is not ' + esc(pname) + '</span></button></span>' +
      '<p class="field-err" id="idn-claim-err-' + i + '" role="alert" hidden></p></li>';
  }).join('') + '</ul>' : '<p class="note">Nobody is waiting.</p>';
  buttons(box, '[data-claim]').forEach((b) => {
    b.addEventListener('click', () => {
      const i = +(b.dataset.i || 0), x = claims[i], c = x && x.claim;
      if (!x || !c) return;
      const yes = b.dataset.claim === 'ok', pname = personName(c.personId, c.name);
      const go = (): void => {
        busy(b, true, 'Saving…');
        adminApi.decideRequest(x.id, yes ? { decision: 'approve' } : { decision: 'decline' }).then(() => {
          done(yes ? x.email + ' is now ' + pname + ' in the tree, and the family record is open to them.' : 'Noted: ' + x.email + ' is not ' + pname + '. They are among the requests to be added now, with everything they have filled in.');
        }, (e: StoreError) => {
          busy(b, false);
          if (e.code === 'already_decided' || e.code === 'not_found') { done(say(e, REQUEST_REFUSED)); return; }
          const err = u.el('idn-claim-err-' + i); err.textContent = say(e, REQUEST_REFUSED); err.hidden = false;
        });
      };
      if (yes) { go(); return; }
      u.ask({ title: x.email + ' is not ' + pname + '?', body: '<p>They move to the requests to be added to the tree, below, and keep everything they have filled in. They are told they were not matched with this entry, and asked how they are related. You can then add them as a new person, or link them to somebody else.</p>', ok: 'Not them', cancel: 'Go back' }).then((sure) => { if (sure) go(); });
    });
  });
}

const SEX: readonly (readonly [string, string])[] = [['U', 'Not recorded'], ['F', 'Female'], ['M', 'Male']];
const REQUEST_REFUSED: Record<string, string> = {
  person_taken: 'That person already has an account. Each person has one account: this request is about someone else, or the other account must be unlinked first.',
  invalid_person: 'An account belongs to someone who can use it: choose someone in the record who is living and not a child.',
  already_decided: 'Another administrator has decided this request already.',
  not_found: 'That request is no longer there.',
  link_changed: 'That had been decided meanwhile. This is how it stands now.',
  namesake_exists: 'Someone of that name is in the record already.',
};
type Way = 'existing' | 'new' | 'decline';
/* `ready`: what they wrote is enough to add them, and one button does (`quick`), so the form is for changing it first; `likely`: entries are
   shown above, and the ways read on from them */
function waysFor(ready: boolean, likely: boolean): readonly (readonly [Way, string])[] {
  return [['new', ready ? 'Change details first' : likely ? 'None of these: add as a new person' : 'Add them to the tree'], ['existing', likely ? 'Someone else in the tree' : 'They are in the tree already'], ['decline', 'Decline']];
}

/* Why a likely entry cannot be linked to an account, or '' when it can. */
function cannotLink(c: IdentityCandidate): string {
  return c.hasAccount ? 'Already has an account' : !c.living ? 'Not living' : c.minor ? 'A child' : '';
}
function candidateYears(c: IdentityCandidate): string {
  const b = c.born ? 'born ' + c.born : 'year of birth not on record';
  return c.died ? b + ', died ' + c.died : b;
}

/* One request from a member who is not in the tree: what they wrote, and the three ways to settle it.
   `instead`: the same for somebody who linked themselves to `pname` and is not them, under their line: whom they are to be. There is no
   declining in that ("Not them" is on the line), and it is another call. */
type Decided = IdentityDecided & { left?: LeftBehind };
/* `added`: `pname` is an entry they made themselves, which goes when they are somebody else: there is nobody to add */
interface Instead { account: string; pname: string; added: boolean; decide(body: IdentityDecision): Promise<Decided> }
function requestCard(x: IdentityRequest, account: AdminAccount | undefined, done: (said: string) => void, instead?: Instead): HTMLElement {
  const el = document.createElement(instead ? 'div' : 'article'), rid = safeId(x.id), d = x.details || {}, acct = instead ? instead.account : account ? account.name || account.email : x.email, asked = d.name || acct;
  if (!instead) el.className = 'card sg st-pending';
  const decide = (body: IdentityDecision): Promise<Decided> => (instead ? instead.decide(body) : adminApi.decideRequest(x.id, body));
  const cands = x.candidates || [], added = !!instead && instead.added, ready = !!d.name && !added, ways = waysFor(ready, cands.length > 0).filter((w) => !instead || (w[0] !== 'decline' && !(added && w[0] === 'new')));
  const wrote: [string, string | undefined][] = [['Full name', d.name], ['Birth surname', d.birthSurname], ['Born', d.born], ['Parents', d.parents], ['Husband, wife or partner', d.spouse], ['How they are related', d.relation]];
  el.innerHTML = (instead ? '<p>Who is ' + esc(acct) + (added ? ' in the tree' : ', if not ' + esc(instead.pname)) + '? <span class="note">' + (added ? 'What they have added goes to whoever you choose, and the entry they made for themselves is taken off the tree.' : 'What they have added and nobody has approved yet goes to whoever you choose.') + '</span></p>' : '<header class="card-h"><span class="status pending">Waiting for you</span><h2>' + esc(asked) + ' asks to be added</h2><p class="note">From the account of ' + esc(acct) + ' <span class="note">(' + esc(x.email) + ')</span>' + (x.created ? ' · sent ' + esc(u.date(x.created)) : '') + '</p></header>') +
    (d.notThem && d.notThem.added ? '<p class="note">They had added themselves as ' + esc(relationWords(d.notThem.added.relation, d.notThem.added.relative)) + ', and an administrator said that this is not right.' + (d.relation ? '' : ' They have been asked how they are related.') + '</p>' : d.notThem ? '<p class="note">They said they were the ' + esc(d.notThem.name) + ' in the tree, and an administrator said they are not.' + (d.relation ? '' : ' They have been asked how they are related.') + '</p>' : '') + addedLine(x) +
    (instead ? '' : '<p class="fam-label">What they wrote</p><dl class="facts small">' + wrote.filter((w) => w[1]).map((w) => '<dt>' + w[0] + '</dt><dd>' + esc(w[1]) + '</dd>').join('') + '</dl>') +
    (cands.length ? '<p class="fam-label">Already in the record?</p><p class="hint">People whose names match what they wrote, closest first. Link the account to one of them rather than adding them a second time.</p><ul class="idn-cands">' +
      cands.map((c, i) => {
        const why = cannotLink(c);
        return '<li><div><a href="#p-' + esc(c.personId) + '">' + esc(c.name) + '</a> <span class="note">· ' + esc(candidateYears(c)) + (c.parents.length ? ' · parents ' + esc(c.parents.join(' and ')) : '') + '</span></div>' +
          (why ? '<span class="note">' + esc(why) + '</span>' : '<button type="button" class="btn small" data-cand="' + i + '">Link to this person<span class="sr">: ' + esc(c.name) + '</span></button>') + '</li>';
      }).join('') + '</ul><p class="field-err" id="idn-c-err-' + rid + '" role="alert" hidden></p>' : '') +
    (ready ? '<div class="idn-new"><p class="fam-label">As a new person</p><p><b>' + esc(d.name) + '</b>' + (d.born ? ', born ' + esc(d.born) : '') + ', recorded as living.' + (d.parents ? ' <span class="note">Not tied to their parents yet: “Change details first” does that too.</span>' : '') + '</p>' +
      '<div class="actions"><button type="button" class="btn' + (cands.length ? ' quiet' : '') + '" data-quick>' + (cands.length ? 'None of these: add' : 'Add') + ' as a new person<span class="sr">: ' + esc(d.name) + '</span></button></div><p class="field-err" id="idn-q-err-' + rid + '" role="alert" hidden></p></div>' : '') +
    '<div class="decide"><div class="seg idn-ways" role="group" aria-label="What to do with the request of ' + esc(asked) + '">' + ways.map((w) => '<button type="button" data-way="' + w[0] + '" aria-pressed="false">' + w[1] + '</button>').join('') + '</div>' +
    '<div class="idn-way" id="idn-w-' + rid + '"><p class="hint">' + (ready ? 'Or choose one of these. ' : (cands.length ? 'None of the people above? ' : '') + (added ? 'Press the button above. ' : 'Choose one of the ' + (instead ? 'two' : 'three') + '. ')) + 'Look for them in the tree' + (added ? '' : ' first') + ': under another spelling, or a birth surname.</p></div></div>';
  const box = part(el, '.idn-way', HTMLElement);
  buttons(el, '[data-cand]').forEach((b) => {
    b.addEventListener('click', () => {
      const c = cands[+(b.dataset.cand || 0)];
      if (!c) return;
      busy(b, true, 'Linking…');
      decide({ decision: 'approve', existingPersonId: c.personId }).then((r) => { done('The account of ' + acct + ' is now linked to ' + c.name + '. They will be asked “Is this you?” at their next visit.' + leftSaid(r)); }, (e: StoreError) => {
        busy(b, false);
        if (decidedMeanwhile(e)) { done(say(e, REQUEST_REFUSED)); return; }
        const err = u.el('idn-c-err-' + rid); err.textContent = say(e, REQUEST_REFUSED); err.hidden = false;
      });
    });
  });
  const refused = (form: HTMLFormElement, go: HTMLElement, pickerId: string) => (e: StoreError): void => {
    busy(go, false);
    u.showErrors(form, [{ id: (e.code === 'person_taken' || e.code === 'invalid_person' || e.code === 'invalid_person_chosen') && pickerId ? pickerId : '', msg: say(e, REQUEST_REFUSED) }]);
  };
  /* Adds them to the tree and links the account. Where likely entries are shown above, or somebody of that very name is in the
     record (the page may be older than it), it asks before there is a second one. */
  function addNew(person: NewPersonInput, parents: string[], go: HTMLElement, fail: (e: StoreError) => void): void {
    const send = (anyway: boolean): void => {
      const body: IdentityDecision = parents.length ? { decision: 'approve', person: person, parents: parents } : { decision: 'approve', person: person };
      if (anyway && body.decision === 'approve' && 'person' in body) body.allowDuplicate = true;
      busy(go, true, 'Adding…');
      decide(body).then((r) => {
        /* someone new is in the record: what is in memory is read again */
        store.invalidate(); A.reloadIndex();
        done(person.name + ' was added to the tree and the account of ' + acct + ' is linked to them.' + (r.settled ? ' The family record is open to them.' : ' They will be asked “Is this you?” at their next visit.') + leftSaid(r));
      }, (e: StoreError) => {
        busy(go, false);
        if (e.code === 'namesake_exists' && !anyway) { confirmSecond(e.message.replace(/ Link the account.*$/, '')); return; }
        fail(e);
      });
    };
    const confirmSecond = (title: string): void => {
      u.ask({ title: title.replace(/\.$/, '') + '. Add a second person anyway?', body: '<p>If they are that person, go back and use ' + (cands.length ? '“Link to this person”' : '“They are in the tree already”') + ' instead, so that nobody is in the record twice.</p>', ok: 'Add a second person', cancel: 'Go back' }).then((yes) => { if (yes) send(true); });
    };
    /* there are likely entries above: say which one is closest before adding someone new */
    if (cands.length) confirmSecond('There is already a ' + cands[0].name + ' in the record.');
    else send(false);
  }
  /* one tap: the person as they wrote themselves down, and nothing guessed */
  buttons(el, '[data-quick]').forEach((b) => {
    b.addEventListener('click', () => {
      const err = part(el, '#idn-q-err-' + rid, HTMLElement), person: NewPersonInput = { name: d.name || '', sex: 'U', status: 'confirmed' };
      err.hidden = true;
      if (d.born) person.born = { d: d.born };
      addNew(person, [], b, (e) => {
        if (decidedMeanwhile(e)) { done(say(e, REQUEST_REFUSED)); return; }
        err.textContent = say(e, REQUEST_REFUSED); err.hidden = false;
      });
    });
  });
  function draw(way: Way): void {
    buttons(el, '[data-way]').forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.way === way)); });
    if (way === 'existing') {
      const id = 'idn-x-' + rid;
      box.innerHTML = '<form class="form" novalidate>' + u.formTop() + '<div class="field" id="' + id + '-box"></div>' +
        '<p class="hint">The account is linked to this person at once. ' + esc(acct) + ' still has to agree: ' + ASKED_AGAIN + '.</p>' +
        '<div class="actions"><button type="submit" class="btn">Link the account to this person</button></div></form>';
      const pk = personPicker(u.el(id + '-box'), { id: id, label: 'Who are they in the tree?', hint: 'Someone living, who is not a child and has no account yet.' });
      const form = part(box, 'form', HTMLFormElement), go = part(form, 'button[type=submit]', HTMLButtonElement);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const person = pk.get();
        if (u.showErrors(form, person ? [] : [{ id: id, msg: 'Search for the person and choose them from the list.' }]) || !person) return;
        busy(go, true, 'Linking…');
        decide({ decision: 'approve', existingPersonId: person.id }).then((r) => { done('The account of ' + acct + ' is now linked to ' + person.name + '. They will be asked “Is this you?” at their next visit.' + leftSaid(r)); }, refused(form, go, id));
      });
      pk.input.focus();
    } else if (way === 'new') {
      const id = (k: string): string => 'idn-n-' + rid + '-' + k, names = u.sideNames();
      const sides: [string, string][] = [['p', 'Father’s side' + (names.p ? ' (' + names.p + ')' : '')], ['m', 'Mother’s side' + (names.m ? ' (' + names.m + ')' : '')], ['r', 'Root']];
      const lines: [string, string][] = [['', 'Not set']];
      familyLines().forEach((b) => { lines.push([b.id, b.label]); });
      box.innerHTML = '<form class="form" novalidate>' + u.formTop() +
        '<div class="two">' + field({ id: id('name'), label: 'Name', value: d.name, required: true, hint: 'As it should read in the tree.', attrs: ' maxlength="200"' }) + field({ id: id('sex'), label: 'Sex', options: SEX, value: 'U' }) + '</div>' +
        '<div class="two">' + field({ id: id('born'), label: 'Born', optional: true, value: d.born, hint: 'The date as written: “3 May 1961”, “about 1961”.', attrs: ' maxlength="120"' }) + field({ id: id('place'), label: 'Birthplace', optional: true, hint: 'Town, region, country.', attrs: ' maxlength="200"' }) + '</div>' +
        '<div class="two">' + field({ id: id('side'), label: 'Side of the family', options: sides, value: 'p' }) + field({ id: id('group'), label: 'Family line', options: lines, value: '' }) + '</div>' +
        (d.parents ? '<p class="hint">Their parents, as they wrote them: “' + esc(d.parents) + '”.</p>' : '') +
        '<div class="two"><div class="field" id="' + id('p1') + '-box"></div><div class="field" id="' + id('p2') + '-box"></div></div>' +
        '<p class="hint">They are recorded as living, and the account is linked to the new person at once, with whatever they have added. Everything else about them can be added on the People page afterwards.</p>' +
        '<div class="actions"><button type="submit" class="btn">Add to the tree and link the account</button></div></form>';
      const form = part(box, 'form', HTMLFormElement), go = part(form, 'button[type=submit]', HTMLButtonElement);
      const side = u.el(id('side'), HTMLSelectElement), line = u.el(id('group'), HTMLSelectElement);
      let chosen = false;
      side.addEventListener('change', () => { chosen = true; }); line.addEventListener('change', () => { chosen = true; });
      /* the lookup of the parent chosen last: a save waits for it */
      let parentSide: Promise<void> = Promise.resolve();
      const p1 = personPicker(u.el(id('p1') + '-box'), {
        id: id('p1'), label: 'A parent', optional: true, hint: 'If they are in the tree.',
        /* the child of someone in a line belongs to that line, unless the admin has said otherwise. The side and the
           line are those the record holds (a person fetched for a page does not carry them). */
        onChange: (p) => {
          parentSide = !p ? Promise.resolve() : recordApi.person(p.id).then(({ person }) => {
            if (chosen || p1.get()?.id !== p.id) return;
            if (person.side) side.value = person.side;
            if (person.group && lines.some((l) => l[0] === person.group)) line.value = person.group;
          }, () => { /* the two lists keep what they show */ });
        },
      });
      const p2 = personPicker(u.el(id('p2') + '-box'), { id: id('p2'), label: 'The other parent', optional: true, hint: 'If they are in the tree.' });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        busy(go, true, 'Adding…');
        await parentSide;
        busy(go, false);
        const name = val(id('name')), a = p1.get(), b = p2.get(), errs: FormError[] = [];
        if (!name) errs.push({ id: id('name'), msg: 'Give the name the tree should show.' });
        if (a && b && a.id === b.id) errs.push({ id: id('p2'), msg: 'The two parents are the same person. Choose someone else, or leave this one empty.' });
        if (u.showErrors(form, errs)) return;
        const sex = SEX.find((s) => s[0] === u.el(id('sex'), HTMLSelectElement).value);
        const person: NewPersonInput = { name: name, sex: sex && sex[0] === 'F' ? 'F' : sex && sex[0] === 'M' ? 'M' : 'U', side: side.value, status: 'confirmed' };
        if (line.value) person.group = line.value;
        const born: { d?: string; p?: string } = {};
        if (val(id('born'))) born.d = val(id('born'));
        if (val(id('place'))) born.p = val(id('place'));
        if (born.d || born.p) person.born = born;
        const parents = [a, b].filter((p) => !!p).map((p) => (p ? p.id : ''));
        addNew(person, parents, go, refused(form, go, ''));
      });
      u.el(id('name')).focus();
    } else {
      const id = 'idn-d-' + rid;
      box.innerHTML = '<form class="form" novalidate>' + u.formTop() + field({ id: id, label: 'Note to ' + asked, optional: true, textarea: true, rows: 2, hint: 'They see it where they are asked who they are, and can send a new request.', attrs: ' maxlength="1000"' }) +
        '<p class="hint">The account stays unlinked and sees no family data. What they have added is kept for them alone, until the account is removed.</p><div class="actions"><button type="submit" class="btn danger">Decline the request</button></div></form>';
      const form = part(box, 'form', HTMLFormElement), go = part(form, 'button[type=submit]', HTMLButtonElement);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const note = val(id);
        u.ask({ title: 'Decline the request of ' + asked + '?', body: '<p>They are told the request was declined' + (note ? ', with your note' : '; you can add a note first so they know why') + '. Their account stays unlinked and sees no family data.</p>', ok: 'Decline the request', cancel: 'Go back', danger: true }).then((yes) => {
          if (!yes) return;
          busy(go, true, 'Declining…');
          adminApi.decideRequest(x.id, note ? { decision: 'decline', note: note } : { decision: 'decline' }).then(() => { done('Declined the request of ' + asked + '.' + (note ? ' Your note goes with it.' : '')); }, refused(form, go, ''));
        });
      });
      u.el(id).focus();
    }
  }
  buttons(el, '[data-way]').forEach((b) => { b.addEventListener('click', () => { const w = ways.find((y) => y[0] === b.dataset.way); if (w) draw(w[0]); }); });
  return el;
}

/* `open`: an administrator whose own account is not linked yet links it here. */
if (st.api) {
  addRoute({ match: 'admin-users', view: (n) => { v.adminUsers(n); }, nav: 'admin', admin: true, open: true });
  addRoute({ match: 'admin-identity', view: (n) => { v.adminIdentity(n); }, nav: 'admin', admin: true, open: true });
}
