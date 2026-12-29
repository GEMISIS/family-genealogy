/* Api mode, admins only: the tab strip every admin page carries (A.adminTabs) with its "waiting" counts, the
   notices, the review queue (what waits, one row per page or per thing sent, each opening the review of review.ts;
   what was approved or rejected, as cards; the full form of a suggestion that is not a change to a page, with its
   optional patch editor and, for a proposed journey, fact or chapter, the form that changes it before it is kept:
   admin-draft.ts; help-wanted proposals), members' own
   contributions (decided whole, or entry by entry), and invites. Accounts and identity are in admin-accounts.ts, hidden things and the change log
   in admin-log.ts, the shapes and typed calls in admin-api.ts.

   Every page here is redrawn from the API after a write: the lists are read again and a line at the top says
   what was done. None of them needs the family record in memory (an administrator whose own account is not
   linked yet gets the admin pages): each asks for the people its own data names before it draws them
   (admin-names.ts). */
import './ui.ts';
import { A, FH, addRoute, st, u, v } from './core.ts';
import { store } from './store.ts';
import { adminApi } from './admin-api.ts';
import { recordApi } from './admin-record-api.ts';
import { familyLines, named, namesOnCards, needLinks, needNames, personName } from './admin-names.ts';
import { nav } from './nav.ts';
import type { AdminAccount, AdminNotice, Contribution, ContributionChoice, ContributionEvent, ContributionPicture, ContributionStatus, EditedDecision, ModerationTarget } from './admin-api.ts';
import { draftEditor, editKindOf } from './admin-draft.ts';
import { changeCard, profileOf } from './change-card.ts';
import { profileApi } from './profile-api.ts';
import { sentWhen } from './profile-core.ts';
import { loadRef, openReview } from './review.ts';
import { setTitle } from './review-core.ts';
import type { ReviewSet } from './review-core.ts';
import type { DraftEditor } from './admin-draft.ts';
import { storyCardBody, storyReviews } from './story-review.ts';
import type { AskOptions, ElementKind, FormError, Picker, PickerOptions } from './ui.ts';
import type { ActionBase, Author, DecisionInput, Invite, InviteInput, PatchOp, PersonLine, Proposal, ProposalDecisionInput, ProposalStatus, StoreError, Suggestion, SuggestionSource, SuggestionStatus } from './types.ts';

declare module './core.ts' {
  interface State {
    /** which suggestions the review queue lists: kept while the admin moves between pages */
    adminStatus?: SuggestionStatus;
    /** which contributions the contributions page lists */
    adminContrib?: ContributionStatus;
    /** whom the Invites page opens with: "Invite" was pressed on their page */
    inviteFor?: PersonLine | null;
  }
  interface Views {
    /** the review queue, with the notices */
    admin(seq: number): void;
    /** members' own entries and pictures, one contribution per member */
    adminContributions(seq: number): void;
    adminInvites(seq: number): void;
  }
  interface App {
    /** The heading and the tab strip of an admin page; `current` is the page's hash without "#" (`admin-people`).
        Put it first inside the page's `.wrap`: the counts of what is waiting fill in by themselves. */
    adminTabs(current: string): string;
  }
}

const esc = u.esc, field = u.field, val = u.val;

/* ================= what the admin pages share ================= */

/* The element under `root` that the markup just written there must have. (A card is filled in before it is on
   the page, so its parts cannot be found by id yet.) */
export function part<T extends HTMLElement>(root: ParentNode, selector: string, kind: ElementKind<T>): T {
  const e = root.querySelector(selector);
  if (!(e instanceof kind)) throw new TypeError('The markup has no ' + kind.name + ' ' + selector);
  return e;
}
/* the buttons under `root` that match the selector */
export function buttons(root: ParentNode, selector: string): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll(selector)).filter((b): b is HTMLButtonElement => b instanceof HTMLButtonElement);
}
/* an id from the API as part of an element id */
export function safeId(s: unknown): string { return String(s).replace(/[^A-Za-z0-9_-]/g, ''); }
/* What to say for a refusal: plain words for the codes a page expects, the API's own sentence otherwise. */
export function say(e: StoreError, words?: Record<string, string>): string { return (words && words[e.code]) || e.message || 'Something went wrong. Try again.'; }
/** Sends what gives somebody an account, and asks first where the record has no death for them and does not mark them
    as living either: many an ancestor has no death on record. */
export function askingIfLiving<T>(send: (living?: true) => Promise<T>): Promise<T> {
  return send().catch((e: StoreError) => {
    if (e.code !== 'not_marked_living') throw e;
    return u.ask({ title: 'Is this someone living?', body: '<p>' + esc(e.message) + '</p>', ok: 'Yes, they are living', cancel: 'Go back' }).then((yes) => {
      if (yes) return send(true);
      throw Object.assign(new Error('Nothing was done. Choose someone who is living.'), { status: e.status, code: 'invalid_person_chosen' });
    });
  });
}
/* a day with the time of day: the change log and the notices have several things on one day */
export function stamp(s: string | null | undefined): string {
  if (!s) return '';
  const d = new Date(s);
  return isNaN(d.getTime()) ? u.date(s) : u.date(s) + ', ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
/* Says what was just done, above a list that has been read again, and moves the focus there (the button that
   was pressed is usually gone). */
export function flashAt(id: string, text: string): void {
  const box = u.$(id);
  if (!box) return;
  box.innerHTML = text ? '<p class="flash" role="status" tabindex="-1">' + esc(text) + '</p>' : '';
  const p = box.firstElementChild;
  if (p instanceof HTMLElement) { p.focus({ preventScroll: true }); p.scrollIntoView({ block: 'nearest' }); }
}
/* u.busy keeps a button's label as text; the buttons here carry a hidden phrase for screen readers ("Revoke the
   invite for …"), so the markup is kept and put back. */
const labels = new WeakMap<HTMLElement, string>();
export function busy(btn: HTMLElement, on: boolean, label?: string): void {
  if (on) labels.set(btn, btn.innerHTML);
  u.busy(btn, on, label);
  const html = labels.get(btn);
  if (!on && html !== undefined) { btn.innerHTML = html; labels.delete(btn); }
}
export function plural(n: number, one: string, many?: string): string { return n + ' ' + (n === 1 ? one : many || one + 's'); }

/* The accounts by id, for showing who did something: the change log, the notices and the hidden list carry
   account ids. Kept for a minute; the Accounts page reads them fresh. */
let accountsP: Promise<Map<string, AdminAccount>> | null = null, accountsAt = 0;
export function accountsBySub(fresh?: boolean): Promise<Map<string, AdminAccount>> {
  if (accountsP && !fresh && Date.now() - accountsAt < 60000) return accountsP;
  const p = adminApi.accounts().then((list) => new Map(list.map((a): [string, AdminAccount] => [a.sub, a])));
  accountsP = p; accountsAt = Date.now();
  p.catch(() => { if (accountsP === p) accountsP = null; });
  return p;
}
/* the name of an account, as text: "you", a name, an email, or what is left of an id */
export function whoIs(map: Map<string, AdminAccount> | null | undefined, sub: string | null | undefined): string {
  if (!sub) return '';
  if (st.user && sub === st.user.sub) return 'you';
  const a = map ? map.get(sub) : undefined;
  if (a) return a.name || a.email;
  return /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(sub) ? 'an account that has since been removed' : sub;
}
/* Find a person: the ordinary picker over the family record, or, for an administrator whose own account is not
   linked yet (the record is closed to them, and not in memory), the same control over the administrators' own
   search. */
export function personPicker(box: HTMLElement, o: PickerOptions): Picker {
  if (st.loaded) return u.picker(box, o);
  const id = o.id, listId = id + '-list';
  let sel: PersonLine | null = o.value || null, hits: PersonLine[] = [], cur = -1, seq = 0;
  box.innerHTML = '<label for="' + id + '">' + esc(o.label) + (o.optional ? ' <span class="opt">(optional)</span>' : '') + '</label>' + (o.hint ? '<p class="hint" id="' + id + '-hint">' + esc(o.hint) + '</p>' : '') +
    '<div class="picker"><div class="picked" id="' + id + '-picked" hidden></div>' +
    '<input id="' + id + '" type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="' + listId + '" aria-describedby="' + (o.hint ? id + '-hint ' : '') + id + '-err" autocomplete="off" spellcheck="false" placeholder="' + esc(o.placeholder || 'Type a name') + '">' +
    '<div class="find-results" id="' + listId + '" role="listbox" aria-label="Matching people" hidden></div></div><p class="field-err" id="' + id + '-err" hidden></p>';
  const input = u.el(id, HTMLInputElement), list = u.el(listId), picked = u.el(id + '-picked');
  const line = (p: PersonLine): string => u.avatar(p) + '<span class="chip-t"><span class="chip-n">' + esc(p.name) + '</span><span class="chip-y">' + esc([u.when(p), p.rel].filter(Boolean).join(' · ')) + '</span></span>';
  function close(): void { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
  function set(p: PersonLine | null, quiet?: boolean): void {
    sel = p; input.value = ''; close();
    picked.hidden = !p; input.hidden = !!p;
    picked.innerHTML = p ? '<span class="chip ' + u.sideClass(p) + '">' + line(p) + '</span><button type="button" class="btn quiet small" id="' + id + '-clear">Choose someone else</button>' : '';
    if (p) u.el(id + '-clear').addEventListener('click', () => { set(null); input.focus(); });
    if (!quiet && o.onChange) o.onChange(p);
  }
  function mark(): void { list.querySelectorAll('[role=option]').forEach((n, i) => { n.classList.toggle('on', i === cur); n.setAttribute('aria-selected', String(i === cur)); }); if (cur >= 0) input.setAttribute('aria-activedescendant', listId + '-' + cur); }
  const run = u.debounce(() => {
    const q = input.value.trim(), n = ++seq;
    if (!q) { close(); return; }
    adminApi.people(q).then((r) => {
      if (n !== seq) return;
      hits = r.map((p): PersonLine => ({ id: p.id, name: p.name, years: p.years, rel: p.rel, living: p.living }));
      cur = hits.length ? 0 : -1;
      list.innerHTML = hits.length ? hits.map((p, i) => '<div role="option" id="' + listId + '-' + i + '" class="opt-row ' + u.sideClass(p) + '" data-i="' + i + '">' + line(p) + '</div>').join('') : '<div class="none">No one by that name in the record.</div>';
      list.hidden = false; input.setAttribute('aria-expanded', 'true'); mark();
    }, (e: StoreError) => { if (n === seq) { list.innerHTML = '<div class="none">' + esc(e.message) + '</div>'; list.hidden = false; } });
  }, 200);
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'Enter') { if (!list.hidden && hits[cur]) { e.preventDefault(); set(hits[cur]); } }
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length) { e.preventDefault(); cur = (cur + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; mark(); }
  });
  input.addEventListener('blur', () => { setTimeout(close, 150); });
  list.addEventListener('mousedown', (e) => { e.preventDefault(); });
  list.addEventListener('click', (e) => { const t = u.hit(e, '[data-i]'); if (t) set(hits[+(t.dataset.i || 0)]); });
  set(sel, true);
  return { get: () => sel, set: (p) => { set(p, true); }, input };
}

/* A small form that asks why, for an act that takes a reason: hiding, disabling, removing for good. The reason
   is required; a destructive act is then asked about once more, saying what cannot be undone. */
export interface ReasonFormOptions {
  /** the prefix of the ids in the form: unique on the page */
  id: string;
  legend: string;
  /** HTML: what happens, and what cannot be undone */
  intro: string;
  submit: string;
  danger?: boolean;
  /** the last question before a destructive act (left out for something that can be put back) */
  confirm?: AskOptions;
  run(reason: string): Promise<unknown>;
  done(): void;
  /** plain words for the refusals this act can meet */
  words?: Record<string, string>;
  /** gets the focus back when the form is cancelled */
  opener?: HTMLElement | null;
}
export function reasonForm(box: HTMLElement, o: ReasonFormOptions): void {
  const why = o.id + '-why';
  box.hidden = false;
  box.innerHTML = '<form class="form adm-reason" novalidate><fieldset class="group"><legend>' + esc(o.legend) + '</legend>' + u.formTop() + '<p class="hint">' + o.intro + '</p>' +
    field({ id: why, label: 'Reason', required: true, hint: 'Kept in the change log with your name and the time. Do not repeat what is being taken away.', attrs: ' maxlength="500"' }) +
    '<div class="actions"><button type="submit" class="btn' + (o.danger ? ' danger' : '') + '">' + esc(o.submit) + '</button><button type="button" class="btn quiet" data-cancel>Cancel</button></div></fieldset></form>';
  const form = part(box, 'form', HTMLFormElement), go = part(form, 'button[type=submit]', HTMLButtonElement);
  part(form, '[data-cancel]', HTMLButtonElement).addEventListener('click', () => { box.innerHTML = ''; box.hidden = true; if (o.opener && o.opener.isConnected) o.opener.focus(); });
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const reason = val(why);
    if (u.showErrors(form, reason ? [] : [{ id: why, msg: 'Give a reason. It is kept with your name.' }])) return;
    const sure: Promise<boolean> = o.confirm ? u.ask({ cancel: 'Go back', danger: o.danger, ...o.confirm }) : Promise.resolve(true);
    sure.then((yes) => {
      if (!yes) return;
      busy(go, true);
      o.run(reason).then(o.done, (e: StoreError) => { busy(go, false); u.showErrors(form, [{ id: '', msg: say(e, o.words) }]); });
    });
  });
  form.scrollIntoView({ block: 'nearest' });
  u.el(why).focus();
}

/* ================= the tab strip ================= */
const TABS: readonly (readonly [string, string])[] = [
  ['admin', 'Review queue'], ['admin-contributions', 'Contributions'], ['admin-identity', 'Identity'], ['admin-invites', 'Invites'], ['admin-users', 'Accounts'],
  ['admin-people', 'People'], ['admin-sources', 'Sources'], ['admin-unsourced', 'Unsourced links'], ['admin-hidden', 'Hidden'], ['admin-changes', 'Change log'],
];
/* how many things wait on a page, by its hash: suggestions and proposals, contributions, identity questions; and what
   members changed since this administrator last looked through the change log */
type Waiting = Record<string, number>;
let waitingP: Promise<Waiting> | null = null, waitingAt = 0;
function waiting(): Promise<Waiting> {
  if (waitingP && Date.now() - waitingAt < 20000) return waitingP;
  const count = (p: Promise<unknown[]>): Promise<number> => p.then((l) => l.length, () => 0);
  waitingAt = Date.now();
  waitingP = Promise.all([count(store.admin.suggestions('pending')), count(store.admin.proposals('pending')), count(adminApi.contributions('pending')), adminApi.identity().then((q) => q.selfConfirmed.length + q.total, () => 0), adminApi.newChanges().then((c) => c.count, () => 0)])
    .then((r): Waiting => ({ admin: r[0] + r[1], 'admin-contributions': r[2], 'admin-identity': r[3], 'admin-changes': r[4] }));
  return waitingP;
}
/* a fade on the right edge says there are more tabs to scroll to, until the end is reached (as in the header) */
function tabEdges(nav: HTMLElement): void { nav.classList.toggle('scrolls', nav.scrollWidth > nav.clientWidth + 1); nav.classList.toggle('at-end', nav.scrollLeft + nav.clientWidth >= nav.scrollWidth - 2); }
/* brings the current tab into view, unless the admin has scrolled the strip since it was last placed */
function tabIntoView(nav: HTMLElement): void {
  const cur = nav.querySelector<HTMLElement>('[aria-current="page"]');
  if (!cur || nav.scrollWidth <= nav.clientWidth || (nav.dataset.at !== undefined && Math.abs(nav.scrollLeft - +nav.dataset.at) > 2)) return;
  nav.scrollLeft = Math.max(0, cur.offsetLeft - nav.offsetLeft - (nav.clientWidth - cur.offsetWidth) / 2);
  nav.dataset.at = String(nav.scrollLeft);
}
function fillTabs(): void {
  const nav = u.$('adm-tabs');
  if (!nav) return;
  if (!nav.dataset.wired) {
    nav.dataset.wired = '1';
    nav.addEventListener('scroll', () => { tabEdges(nav); }, { passive: true });
  }
  tabIntoView(nav); tabEdges(nav);
  waiting().then((w) => {
    if (!nav.isConnected) return;
    nav.querySelectorAll<HTMLElement>('[data-n]').forEach((s) => { const n = w[s.dataset.n || ''] || 0; s.hidden = !n; s.innerHTML = n ? n + '<span class="sr">' + (s.dataset.n === 'admin-changes' ? ' new' : ' waiting') + '</span>' : '';
      /* what members changed since is shown by itself */
      if (s.dataset.n === 'admin-changes' && n && s.parentElement) s.parentElement.setAttribute('href', '#admin-changes?who=members');
    });
    /* the counts make the strip wider */
    tabIntoView(nav); tabEdges(nav);
  });
}
window.addEventListener('resize', () => { const nav = u.$('adm-tabs'); if (nav) tabEdges(nav); });
/* after a write that may change what is waiting: the counts on the strip are read again */
export function refreshTabs(): void { waitingP = null; fillTabs(); }
A.adminTabs = (cur) => {
  /* the caller puts the markup on the page in the same turn; the strip is wired and counted right after */
  setTimeout(fillTabs, 0);
  return '<div class="page-h"><h1>Admin</h1></div><nav class="adm-tabs" id="adm-tabs" aria-label="Admin sections">' +
    TABS.map((t) => '<a href="#' + t[0] + '"' + (t[0] === cur ? ' aria-current="page"' : '') + '>' + t[1] + '<span class="adm-n" data-n="' + t[0] + '" hidden></span></a>').join('') + '</nav>';
};

function who(s: { by?: Author }): string {
  const by: Partial<Author> = s.by || {}, name = by.name || '', email = by.email || '';
  return esc(name || email || 'Unknown sender') + (name && email ? ' <span class="note">(' + esc(email) + ')</span>' : '');
}

/* ================= notices: what happened that an administrator should look at (nothing is emailed) ================= */
const NOTICE_PAGE: Record<string, readonly [string, string]> = {
  'identity-declined': ['admin-users', 'Accounts'], 'identity-self-confirmed': ['admin-identity', 'Identity'], 'identity-request': ['admin-identity', 'Identity'], 'identity-claim': ['admin-identity', 'Identity'], contribution: ['admin-contributions', 'Contributions'], 'profile-applied': ['admin-changes', 'Change log'],
};
/* the sections of the research's file, in words: one, and more */
const HELD_WORD: Record<string, readonly [string, string]> = { milestones: ['office or other milestone', 'offices or other milestones'], occupations: ['line of work', 'lines of work'], enslaved: ['record of someone enslaved', 'records of people enslaved'] };
function noticeText(n: AdminNotice, accounts: Map<string, AdminAccount> | null): string {
  if (n.type === 'import-held') {
    const all = Object.entries(n.held || {}), one = all.reduce((s, x) => s + x[1], 0) === 1;
    return 'The import of the research held back ' + esc(all.map(([k, many]) => many + ' ' + (HELD_WORD[k] || [k, k])[many === 1 ? 0 : 1]).join(' and ')) + ': ' + (one ? 'it' : 'each') + ' may be something that was removed for good here, in other words. Nothing of ' + (one ? 'it' : 'them') + ' is on the site. If ' + (one ? 'it belongs' : 'one belongs') + ' in the record, add it on the person’s page.';
  }
  const a = accounts ? accounts.get(n.accountId) : undefined, name = '<b>' + esc(a ? a.name || a.email : 'An account that has since been removed') + '</b>';
  const person = n.personId ? '<a href="#p-' + esc(n.personId) + '">' + esc(personName(n.personId, a && a.personId === n.personId ? a.personName : null)) + '</a>' : '';
  if (n.type === 'identity-declined') return name + ' answered “No, that is not me” when asked whether they are ' + (person || 'the person their account was made for') + '. The account was unlinked: it sees no family data until you link it to the right person.';
  if (n.type === 'identity-self-confirmed') return name + ' says they are ' + (person || 'someone in the tree') + (n.added ? ', whom they added to the tree themselves' : '') + ', and is in as them. Say on the Identity page whether that is right.';
  if (n.type === 'identity-request') return name + ' could not find themselves in the tree and asked to be added.';
  if (n.type === 'identity-claim') return name + ' says they are ' + (person || 'someone in the tree') + '. Approve it, or say it is not them, on the Identity page.';
  if (n.type === 'contribution') return name + ' added to their own story' + (person ? ' (' + person + ')' : '') + '. It is in the contributions for you to look at.';
  if (n.type === 'profile-applied') return name + ' changed their own page' + (person ? ' (' + person.replace(/>[^<]*</, '>open it<') + ')' : '') + '. It shows already; each change is in the change log, where it can be undone.';
  return 'Something needs a look on the account of ' + name + ' (' + esc(n.type) + ').';
}
function drawNotices(seq: number, said?: string): void {
  /* no indicator of its own: there are usually no notices, and a line that came and went would move the queue under it */
  Promise.all([adminApi.notices(), accountsBySub().then((m) => m, () => null)]).then((r) => needNames(r[0].map((n) => ('personId' in n ? n.personId : null))).then(() => r)).then((r) => {
    const box = u.$('adm-notices');
    if (!A.current(seq) || !box) return;
    const list = r[0], accounts = r[1];
    box.innerHTML = (said ? '<p class="flash" role="status" tabindex="-1">' + esc(said) + '</p>' : '') + (list.length ? '<section class="panel adm-notices" aria-labelledby="adm-notices-h"><h2 class="h3" id="adm-notices-h">Notices (' + list.length + ')</h2>' +
      '<p class="note">Nothing is emailed: this is where you hear of what members did. A notice about a request or a contribution goes by itself once that has been decided; any other stays until you dismiss it. Dismissing a notice changes nothing else.</p><ul>' +
      list.map((n) => {
        const page = NOTICE_PAGE[n.type];
        return '<li><p>' + noticeText(n, accounts) + ' <span class="note">' + esc(stamp(n.at)) + '</span></p><span class="actions">' + (page ? '<a class="btn quiet small" href="#' + page[0] + '">Open ' + page[1] + '</a>' : '') +
          '<button type="button" class="btn quiet small" data-dismiss="' + esc(n.id) + '">Dismiss<span class="sr"> the notice of ' + esc(stamp(n.at)) + '</span></button></span></li>';
      }).join('') + '</ul></section>' : '');
    const flash = box.querySelector('.flash');
    if (flash instanceof HTMLElement) flash.focus({ preventScroll: true });
    buttons(box, '[data-dismiss]').forEach((b) => {
      b.addEventListener('click', () => {
        busy(b, true, 'Dismissing…');
        adminApi.dismissNotice(b.dataset.dismiss || '').then(() => { drawNotices(seq, 'The notice was dismissed.'); }, (e: StoreError) => { busy(b, false); b.insertAdjacentHTML('afterend', '<p class="field-err">' + esc(say(e)) + '</p>'); });
      });
    });
  }, (e: StoreError) => { const box = u.$('adm-notices'); if (A.current(seq) && box) box.innerHTML = '<p class="field-err">The notices could not be loaded: ' + esc(e.message) + '</p>'; });
}

/* ================= review queue ================= */
const QUEUES: readonly (readonly [SuggestionStatus, string])[] = [['pending', 'Waiting'], ['approved', 'Approved'], ['rejected', 'Rejected']];
v.admin = (seq) => {
  const status = st.adminStatus || 'pending';
  u.show('<div class="wrap">' + A.adminTabs('admin') + '<div id="adm-notices"></div><div class="filters"><div class="seg" role="group" aria-label="Which suggestions">' + QUEUES.map((s) => { return '<button type="button" data-st="' + s[0] + '" aria-pressed="' + (s[0] === status) + '">' + s[1] + '</button>'; }).join('') + '</div></div><div id="q-flash"></div><div id="q-props"></div><div id="q-list"></div></div>');
  buttons(u.main, '[data-st]').forEach((b) => { b.addEventListener('click', () => { const q = QUEUES.find((x) => x[0] === b.dataset.st); if (q) st.adminStatus = q[0]; v.admin(seq); }); });
  drawNotices(seq);
  drawQueue(seq);
  u.title('Admin · review queue');
};
/* reads the queue (again) and draws it; `said` is what was just done */
function drawQueue(seq: number, said?: string): void {
  const status = st.adminStatus || 'pending';
  /* proposed help-wanted actions wait in the same queue, above the suggestions ("rejected" there is "declined") */
  const pstatus: ProposalStatus = status === 'rejected' ? 'declined' : status;
  store.admin.proposals(pstatus).then((list) => needLinks(list.flatMap((p) => (p.action.settles || []).map((q) => q.id))).then(() => list)).then((list) => {
    const box = u.$('q-props');
    if (!A.current(seq) || !box) return;
    box.innerHTML = list.length ? '<h2 class="h3">Proposed help-wanted actions (' + list.length + ')</h2>' : '';
    list.forEach((p) => { box.appendChild(proposalCard(p, pstatus, seq)); });
  }, () => { });
  if (status === 'pending') { drawWaiting(seq, said); return; }
  const asked = store.admin.suggestions(status).then((l) => namesOnCards(l).then(() => l));
  u.whileLoading(u.el('q-list'), 'Fetching the suggestions…', asked, { shape: 'cards', count: 3 }).then((list) => {
    if (!A.current(seq)) return;
    list = list.slice().sort((a, b) => { return String(b.decidedAt || b.created || '').localeCompare(String(a.decidedAt || a.created || '')); });
    const box = u.el('q-list');
    if (!list.length) box.innerHTML = '<p class="note">No ' + status + ' suggestions.</p>';
    else {
      box.innerHTML = '<p class="note">' + list.length + ' suggestion' + (list.length === 1 ? '' : 's') + ', newest first.</p>';
      list.forEach((s) => { box.appendChild(card(s, status, seq)); });
      if (typeof v.storyDrafts === 'function') v.storyDrafts(box, list);
    }
    if (said) flashAt('q-flash', said);
  }, (e: StoreError) => { if (A.current(seq)) u.el('q-list').innerHTML = '<p class="field-err">Suggestions could not be loaded: ' + esc(e.message) + '</p>'; });
}
/* What waits: one row for a page (or for what was sent together, or for anything that is on no page yet), newest first.
   Each opens the review over this list. The line above the rows also says what was just done, so the rows stay where
   they are; `said` is set when the list is read again, which is then drawn in one go, without the placeholders */
function drawWaiting(seq: number, said?: string): Promise<void> {
  const at = u.el('q-list'), asked = profileApi.reviewSets();
  return (said === undefined ? u.whileLoading(at, 'Fetching what is waiting…', asked, { shape: 'rows', count: 4 }) : asked).then((sets) => {
    const box = at;
    /* gone when another of the lists was chosen meanwhile */
    if (!A.current(seq) || !box.isConnected) return;
    box.innerHTML = '<p class="rv-qsaid" id="q-said" role="status" tabindex="-1">' + (said ? '<b>' + esc(said) + '</b> ' : '') + (sets.length ? sets.length + (sets.length === 1 ? ' thing is' : ' things are') + ' waiting' + (sets.length === 1 ? '.' : ', newest first.') : 'Nothing is waiting for review.') + '</p>' +
      (sets.length ? '<ul class="pr-pages rv-queue">' + sets.map(rowHtml).join('') + '</ul>' : '');
    box.onclick = (e) => {
      const b = u.hit<HTMLElement>(e, '[data-set]'), s = b && sets.find((x) => x.ref === b.dataset.set);
      if (b && s) review(seq, s, b);
    };
  }, (e: StoreError) => { if (A.current(seq) && at.isConnected) at.innerHTML = '<p class="field-err">What is waiting could not be loaded: ' + esc(e.message) + '</p>'; });
}
function rowHtml(s: ReviewSet): string {
  const n = s.counts.waiting, title = setTitle(s), person = s.author.person;
  /* several sent one by one have no words of their own; one that is its own title is not said twice */
  const words = s.id ? '“' + s.summary + '”' : n === 1 && s.target.kind !== 'new-person' && s.summary !== title ? s.summary : '';
  const from = person && st.user && person.id === st.user.personId ? 'you' : s.author.name;
  return '<li><div class="pr-pg"><p class="rv-qt"><b>' + (s.target.url ? '<a href="' + esc(s.target.url) + '">' + esc(title) + '</a>' : esc(title)) + '</b> · ' + n + (n === 1 ? ' change' : ' changes') + '</p>' +
    (words ? '<p class="rv-qs">' + esc(words) + '</p>' : '') +
    '<p class="pr-note">' + (s.id || n === 1 ? 'From ' : 'Latest from ') + esc(from) + (s.via === 'mcp' ? ', through an AI assistant' : '') + ' · ' + esc(sentWhen(s.created, Date.now()).replace(/^on /, '')) + '</p></div>' +
    '<button type="button" class="btn" data-set="' + esc(s.ref) + '" aria-haspopup="dialog">Review<span class="sr">: ' + esc(title) + '</span></button></li>';
}
function review(seq: number, s: ReviewSet, btn: HTMLElement): void {
  const said = (words: string): void => { const p = u.$('q-said'); if (p) p.innerHTML = '<b>' + esc(words) + '</b>'; };
  openReview({
    title: s.target.kind === 'person' ? 'Changes to ' + setTitle(s) : setTitle(s), admin: true, load: () => loadRef(s.ref),
    back: () => [btn, u.$('q-said')],
    done: (r) => {
      refreshTabs();
      if (r.kept) { store.invalidate(); A.reloadIndex(); }
      return drawWaiting(seq, r.words);
    },
  }).then((opened) => { if (!opened && A.current(seq)) drawWaiting(seq, 'That had been decided or taken back meanwhile.'); }, (e: StoreError) => { if (A.current(seq)) said(say(e)); });
}
/* an approved file can become a scan of a source: that is done on the Sources page, which takes the upload's id */
function attachLinks(s: Suggestion): string {
  const files = s.attachments || [];
  if (s.status !== 'approved' || !files.length) return '';
  return '<p class="fam-label">Approved files</p><ul class="up-list plain">' + files.map((f) => '<li><span>' + esc(f.name) + '</span><a href="#admin-sources?upload=' + esc(encodeURIComponent(f.id)) + '">Attach to a source<span class="sr">: ' + esc(f.name) + '</span></a></li>').join('') + '</ul>';
}
const EDIT_WORD: Record<'story' | 'journey' | 'fact', string> = { story: 'the story', journey: 'the journey', fact: 'the record' };
/* what is done with a suggestion in its full form, for whoever shows it (the review: review.ts) */
type After = (what: 'kept' | 'dropped' | 'removed' | 'changed', said: string) => void;
A.suggestionFormWord = (s) => { const k = editKindOf(s); return k ? 'Edit ' + EDIT_WORD[k] + ' before keeping' : 'More: change the record with it, or remove it for good'; };
A.suggestionForm = (box, s, after) => {
  box.appendChild(card(s, 'pending', 0, (what) => { refreshTabs(); after(what); }));
  if (typeof v.storyDrafts === 'function') v.storyDrafts(box, [s]);
  storyReviews(box, [s]);
  /* asked for by its name: the form that edits it is open at once */
  const edit = box.querySelector<HTMLInputElement>('#dc-edit-' + safeId(s.id));
  if (edit) edit.click();
};
function card(s: Suggestion, status: SuggestionStatus, seq: number, after: After = (_what, said) => { refreshTabs(); drawQueue(seq, said); }): HTMLElement {
  const prof = profileOf(s), sid = safeId(s.id);
  /* a change to a page: the change card, shared with the person's inbox and My suggestions */
  if (prof) {
    const box = document.createElement('div');
    box.className = 'adm-cc';
    box.innerHTML = changeCard(prof, { mode: 'admin', me: st.user ? st.user.personId : null });
    removeBox(box.firstElementChild instanceof HTMLElement ? box.firstElementChild : box, s, sid, after);
    return box;
  }
  const el = document.createElement('article');
  el.className = 'card sg st-' + (s.status || status);
  const head = '<header class="card-h"><span class="status ' + esc(s.status || status) + '">' + esc(A.statusWord(s.status || status)) + '</span><h2>' + esc(s.summary) + '</h2>' +
    '<p class="note">' + esc(A.kindWord(s.kind)) + ' · ' + (s.personId ? 'about ' : '') + A.personLink(s) + ' · from ' + who(s) + (s.created ? ' · sent ' + esc(u.date(s.created)) : '') + (s.via === 'mcp' ? ' · through an AI assistant' : '') + '</p></header>';
  const body = storyCardBody(s) || A.suggestionBody(s), editable = editKindOf(s);
  if (status !== 'pending') {
    el.innerHTML = head + body + attachLinks(s) + (s.note ? '<p class="admin-note"><b>Decision note:</b> ' + esc(s.note) + '</p>' : '') +
      (s.decidedAt ? '<p class="note">Decided ' + esc(u.date(s.decidedAt)) + (s.decidedBy && st.user && s.decidedBy === st.user.sub ? ' by you' : '') + '</p>' : '') +
      (s.patch ? '<details><summary>Change applied to the record</summary><pre class="json">' + esc(JSON.stringify(s.patch, null, 2)) + '</pre></details>' : '');
    removeBox(el, s, sid, after);
    return el;
  }
  el.innerHTML = head + body + '<form class="form decide" id="dc-' + sid + '" novalidate>' + u.formTop() +
    field({ id: 'dc-note-' + sid, label: 'Note to the sender', optional: true, textarea: true, rows: 2, hint: 'They see this on their suggestions page.' }) +
    (editable ? '<label class="ck" for="dc-edit-' + sid + '"><input type="checkbox" id="dc-edit-' + sid + '" aria-controls="de-' + sid + '"> Edit ' + EDIT_WORD[editable] + ' before keeping</label><div class="patch" id="de-' + sid + '" hidden></div>' : '') +
    '<label class="ck" for="dc-patch-' + sid + '"><input type="checkbox" id="dc-patch-' + sid + '"> Also change something else in the record with it</label>' +
    (s.actionId ? '<label class="ck" for="dc-done-' + sid + '"><input type="checkbox" id="dc-done-' + sid + '"> If it is kept, mark the help-wanted action as done</label>' : '') +
    '<div class="patch" id="pe-' + sid + '" hidden></div>' +
    '<div class="actions"><button type="submit" class="btn" id="dc-ok-' + sid + '" data-d="approve">Keep</button><button type="button" class="btn quiet" id="dc-no-' + sid + '">Don’t keep</button></div></form>';
  const form = part(el, 'form', HTMLFormElement);
  let editor: PatchEditor | null = null;
  const cbx = part(el, '#dc-patch-' + sid, HTMLInputElement), okBtn = part(el, '#dc-ok-' + sid, HTMLButtonElement), noBtn = part(el, '#dc-no-' + sid, HTMLButtonElement);
  /* a proposed journey, fact or chapter can be changed before it is approved: the form is drawn when asked for */
  const editBox = el.querySelector('#dc-edit-' + sid);
  let draft: DraftEditor | null = null;
  const label = (): void => { okBtn.textContent = editBox instanceof HTMLInputElement && editBox.checked ? 'Keep this version' + (cbx.checked ? ' and change the record' : '') : cbx.checked ? 'Keep and change the record' : 'Keep'; };
  if (editBox instanceof HTMLInputElement) editBox.addEventListener('change', () => {
    const box = part(el, '#de-' + sid, HTMLElement); box.hidden = !editBox.checked;
    if (editBox.checked && !draft) draft = draftEditor(box, s, sid, personPicker);
    label();
    if (editBox.checked) box.querySelector<HTMLElement>('input, textarea, select')?.focus();
  });
  cbx.addEventListener('change', () => {
    const box = part(el, '#pe-' + sid, HTMLElement); box.hidden = !cbx.checked;
    if (cbx.checked && !editor) editor = patchEditor(box, s, sid);
    label();
  });
  async function decide(decision: 'approve' | 'reject', btn: HTMLElement): Promise<void> {
    const body: DecisionInput = { decision: decision }, note = val('dc-note-' + sid);
    if (note) body.note = note;
    if (decision === 'approve' && cbx.checked) {
      if (!editor) return; /* the box is ticked only through the change above, which makes the editor */
      /* the ids typed are looked up first, with the button locked */
      busy(btn, true, 'Saving…');
      try { await editor.ready(); } catch (e) { busy(btn, false); u.showErrors(form, [{ id: '', msg: (e as StoreError).message }]); return; }
      busy(btn, false);
      const r = editor.build(true), patch = finished(r.patch);
      if (r.errors.length || !patch) { u.showErrors(form, r.errors); return; }
      body.patch = patch;
    }
    /* the administrator's version of what was proposed, when the form for it is open */
    const mine = decision === 'approve' && draft && editBox instanceof HTMLInputElement && editBox.checked ? draft : null;
    let edited: EditedDecision | null = null;
    if (mine) {
      const r = mine.read();
      if (u.showErrors(form, r.errors)) return;
      edited = { ...body, decision: 'approve', ...r.edit };
    }
    u.clearErrors(form);
    busy(btn, true, 'Saving…');
    const actionId = s.actionId, doneBox = el.querySelector('#dc-done-' + sid);
    const done = decision === 'approve' && doneBox instanceof HTMLInputElement && doneBox.checked;
    /* an approved journey, fact or chapter is written to the record as it stands, with or without a patch */
    const written = decision === 'approve' && (!!body.patch || !!editable || s.kind === 'story');
    (edited ? adminApi.decideEdited(s.id, edited) : store.admin.decide(s.id, body)).then(() => {
      if (done && actionId) store.admin.actionStatus(actionId, { status: 'done', note: 'Reported by ' + (s.by?.name || 'a family member') + '.' }).then(null, () => { });
      if (written) { store.invalidate(); A.reloadIndex(); }
      after(decision === 'approve' ? 'kept' : 'dropped', '');
    }, (e: StoreError) => {
      busy(btn, false);
      /* what the API refuses in the edited version is said at the field it names */
      const own = mine && (e.code === 'invalid_story' || e.code === 'invalid_journey' || e.code === 'invalid_fact' || e.code === 'branch_closed');
      u.showErrors(form, [own && mine ? mine.refusal(e) : { id: '', msg: e.message }]);
    });
  }
  form.addEventListener('submit', (e) => { e.preventDefault(); void decide('approve', okBtn); });
  noBtn.addEventListener('click', () => {
    u.ask({ title: 'Don’t keep this suggestion?', body: '<p>“' + esc(s.summary) + '” will be marked as not accepted' + (val('dc-note-' + sid) ? ', with your note' : '; you can add a note first so the sender knows why') + '.</p>', ok: 'Don’t keep it', cancel: 'Go back', danger: true }).then((yes) => { if (yes) void decide('reject', noBtn); });
  });
  removeBox(el, s, sid, after);
  return el;
}

/* Remove for good: the whole suggestion with its files, or one attached file. The stored file goes in every
   version; what stays is an audit entry with who, when and the reason given here, and none of the content. */
function removeBox(el: HTMLElement, s: Suggestion, sid: string, after: After): void {
  const files = s.attachments || [], box = document.createElement('details'); box.className = 'rm-box';
  box.innerHTML = '<summary>Remove for good</summary><form class="form" id="rm-' + sid + '" novalidate>' + u.formTop() +
    '<p class="hint">For something that should never have been sent: it is deleted, not hidden, and cannot be brought back. A record is kept of who removed it, when and why, and nothing of what it said.' +
    (s.status === 'approved' && s.patch ? ' The change this suggestion made to the record stays; undo that separately, in the change log, if it should go too.' : '') + '</p>' +
    (files.length ? '<div class="field"><label for="rm-what-' + sid + '">What to remove</label><select id="rm-what-' + sid + '"><option value="">The whole suggestion' + (files.length ? ' and its ' + (files.length === 1 ? 'file' : files.length + ' files') : '') + '</option>' +
      files.map((f) => { return '<option value="' + esc(f.id) + '">Only the file “' + esc(f.name) + '”</option>'; }).join('') + '</select></div>' : '') +
    field({ id: 'rm-why-' + sid, label: 'Reason', required: true, hint: 'Kept in the audit record. Do not repeat what is being removed.', attrs: ' maxlength="500"' }) +
    '<div class="actions"><button type="submit" class="btn danger">Remove for good</button></div></form>';
  el.appendChild(box);
  const form = part(box, 'form', HTMLFormElement);
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const why = val('rm-why-' + sid), sel = u.$('rm-what-' + sid, HTMLSelectElement), fileId = sel ? sel.value : '', btn = part(form, 'button[type=submit]', HTMLButtonElement);
    if (!why) { u.showErrors(form, [{ id: 'rm-why-' + sid, msg: 'Say why this is being removed.' }]); return; }
    u.clearErrors(form);
    const file = files.find((f) => f.id === fileId);
    u.ask({ title: file ? 'Remove this file for good?' : 'Remove this suggestion for good?', body: '<p>' + (file ? 'The file “' + esc(file.name) + '”' : '“' + esc(s.summary) + '”' + (files.length ? ' and what is attached to it' : '')) +
      ' will be deleted. This cannot be undone.</p>', ok: 'Remove for good', cancel: 'Go back', danger: true }).then((yes) => {
      if (!yes) return;
      busy(btn, true);
      const removing: Promise<unknown> = file ? store.admin.removeUpload(file.id, why) : store.admin.removeSuggestion(s.id, why);
      removing.then(() => {
        after(file ? 'changed' : 'removed', file ? 'The file “' + file.name + '” was removed for good.' : 'The suggestion was removed for good. The audit record keeps your reason.');
      }, (e: StoreError) => { busy(btn, false); u.showErrors(form, [{ id: '', msg: e.message }]); });
    });
  });
}

/* a member's proposal for the help-wanted list: approve (optionally setting its value) or decline */
function proposalCard(p: Proposal, status: ProposalStatus, seq: number): HTMLElement {
  const el = document.createElement('article'), pid = safeId(p.id), a: ActionBase = p.action;
  const cls: Record<ProposalStatus, string> = { pending: 'pending', approved: 'approved', declined: 'rejected' }, word: Record<ProposalStatus, string> = { pending: 'Waiting for review', approved: 'On the list', declined: 'Declined' };
  el.className = 'card sg st-' + cls[status];
  const head = '<header class="card-h"><span class="status ' + cls[status] + '">' + word[status] + '</span><h2>' + (status === 'approved' ? '<a href="#help-' + esc(a.id) + '">' + esc(a.title) + '</a>' : esc(a.title)) + '</h2><p class="note">' + esc(A.actionKind(a.kind)) + ((a.settles || []).length ? ' · about ' + a.settles.map((q) => { return '<a href="#p-' + esc(q.id) + '">' + esc(q.name) + '</a>'; }).join(', ') : '') + ' · from ' + who(p) + (p.created ? ' · sent ' + esc(u.date(p.created)) : '') + '</p></header>';
  const body = (a.question ? '<p class="sg-details">' + esc(a.question) + '</p>' : '') + A.actionMeta(a) + A.actionHow(a) + (p.why ? '<p class="admin-note"><b>How they know:</b> ' + esc(p.why) + '</p>' : '');
  if (status !== 'pending') { el.innerHTML = head + body + (p.note ? '<p class="admin-note"><b>Decision note:</b> ' + esc(p.note) + '</p>' : '') + (p.decidedAt ? '<p class="note">Decided ' + esc(u.date(p.decidedAt)) + '</p>' : ''); return el; }
  el.innerHTML = head + body + '<form class="form decide" id="pp-' + pid + '" novalidate>' + u.formTop() +
    '<div class="two">' + field({ id: 'pp-value-' + pid, label: 'How much it would settle', options: Object.keys(A.actionValue).map((k): [string, string] => { return [k, A.actionValue[k]]; }), value: a.value || 'medium', hint: 'Decides where it sits on the list.' }) + field({ id: 'pp-note-' + pid, label: 'Note to the sender', optional: true, hint: 'They see this where they proposed it.' }) + '</div>' +
    '<div class="actions"><button type="submit" class="btn">Approve and list it</button><button type="button" class="btn quiet" id="pp-no-' + pid + '">Decline</button></div></form>';
  const form = part(el, 'form', HTMLFormElement), noBtn = part(el, '#pp-no-' + pid, HTMLButtonElement);
  function decide(decision: 'approve' | 'decline', btn: HTMLElement): void {
    const b: ProposalDecisionInput = { decision: decision }, note = val('pp-note-' + pid);
    if (note) b.note = note;
    if (decision === 'approve') b.action = { value: u.el('pp-value-' + pid, HTMLSelectElement).value };
    u.clearErrors(form); busy(btn, true, decision === 'approve' ? 'Approving…' : 'Declining…');
    store.admin.decideProposal(p.id, b).then(() => {
      refreshTabs();
      drawQueue(seq, (decision === 'approve' ? 'Approved: “' + a.title + '” is on the help-wanted list.' : 'Declined “' + a.title + '”.') + (note ? ' Your note was sent.' : ''));
    }, (e: StoreError) => { busy(btn, false); u.showErrors(form, [{ id: '', msg: e.message }]); });
  }
  form.addEventListener('submit', (e) => { e.preventDefault(); decide('approve', part(form, 'button[type=submit]', HTMLButtonElement)); });
  noBtn.addEventListener('click', () => { decide('decline', noBtn); });
  return el;
}

/* ---------- patch editor: set / addPerson / addSource / note, prefilled from the suggestion ---------- */
type Options = readonly (readonly [string, string])[];
type PatchKind = PatchOp['op'];
const OPS: readonly (readonly [PatchKind, string])[] = [['set', 'Set fields on a person'], ['addPerson', 'Add a new person'], ['addSource', 'Add a source and cite it'], ['note', 'Add a research note to a person']];
const SEX: Options = [['U', 'Unknown'], ['M', 'Male'], ['F', 'Female']], SIDE: Options = [['p', 'Father’s side'], ['m', 'Mother’s side'], ['r', 'Root']];
const STATUS: Options = [['confirmed', 'Confirmed'], ['probable', 'Probable'], ['lead', 'Lead only'], ['unknown', 'Name not yet found'], ['rejected', 'Rejected']];
function slug(s: unknown): string { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[“"(][^”")]*[”")]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48); }

/* a source as an "add a source" change carries it */
type PatchSource = { title: string; kind: string; says?: string; citation?: string; url?: string; quote?: string };
/** A change to the record while its form is being filled in: what the preview shows. A form without errors
    gives one that has everything its kind of change needs (see finished). */
interface PatchDraft {
  op: PatchKind;
  personId?: string;
  fields?: Record<string, unknown>;
  text?: string;
  source?: PatchSource;
  personIds?: string[];
  person?: Record<string, unknown>;
}
interface PatchEditor {
  /** what has to be here before `build(true)` can check the ids typed */
  ready(): Promise<void>;
  /** the change as the form stands; `check`: with the ids typed looked up (after `ready`) */
  build(check?: boolean): { patch: PatchDraft; errors: FormError[] };
}
/* a field row of the editor: name, value and the number its ids carry */
type KvRow = [key: string, value: string, i: string];
interface KvRows { read(): KvRow[] }
/* the draft as the change the API takes, or null while something it needs is missing */
function finished(d: PatchDraft): PatchOp | null {
  if (d.op === 'set') return d.personId !== undefined && d.fields ? { op: 'set', personId: d.personId, fields: d.fields } : null;
  if (d.op === 'note') return d.personId !== undefined && d.text !== undefined ? { op: 'note', personId: d.personId, text: d.text } : null;
  if (d.op === 'addSource') return d.source && d.personIds ? { op: 'addSource', source: d.source, personIds: d.personIds } : null;
  const person = d.person;
  if (!person) return null;
  const pid = person.id, name = person.name;
  return typeof pid === 'string' && typeof name === 'string' ? { op: 'addPerson', person: { ...person, id: pid, name: name } } : null;
}
/* the numbers (data-i) of the rows under `box` */
function rowNumbers(box: ParentNode, selector: string): string[] {
  return Array.from(box.querySelectorAll(selector)).map((r) => (r instanceof HTMLElement ? r.dataset.i : undefined) || '');
}
/* whether the record has someone of this id who is not hidden (asked for first: `needNames`). An address is not an id. */
function inRecord(id: string): boolean {
  if (!st.loaded) { const x = named(id); return !!x && !x.hidden; }
  return !A.absent(id) && nav.personId(id) === id;
}
function patchEditor(box: HTMLElement, s: Suggestion, sid: string): PatchEditor {
  const about = s.personId ? named(s.personId) : null, p = about && !about.hidden ? about.line : null, prop: Record<string, unknown> = Object.assign({}, s.proposed || {});
  const src0: Partial<SuggestionSource> = (s.sources || [])[0] || {};
  let n = 0;
  /* proposed.relation says what kind of parent is meant; it is not a field of the record */
  const relation = prop.relation; delete prop.relation;
  let op: PatchKind = s.kind === 'new-person' ? 'addPerson' : (Object.keys(prop).length && s.personId) ? 'set' : s.personId ? 'note' : 'addSource';
  const id = (k: string): string => { return 'pe-' + sid + '-' + k; };
  box.innerHTML = '<fieldset class="group"><legend>Change to the record</legend>' +
    field({ id: id('op'), label: 'Kind of change', value: op, options: OPS }) +
    '<div id="' + id('body') + '"></div><details><summary>Preview the patch</summary><pre class="json" id="' + id('json') + '"></pre></details></fieldset>';
  let pick: Picker | null = null, rows: KvRows | null = null;
  function kvRows(container: HTMLElement, pairs: readonly (readonly [string, string])[]): KvRows {
    container.innerHTML = '<div class="kv"></div><button type="button" class="btn quiet small">Add a field</button>';
    const list = part(container, '.kv', HTMLElement);
    function add(k?: string, vv?: string): void {
      const i = ++n, r = document.createElement('div'); r.className = 'rowset prop'; r.dataset.i = String(i);
      r.innerHTML = '<div class="field"><label for="' + id('k' + i) + '">Field</label><input id="' + id('k' + i) + '" type="text" value="' + esc(k || '') + '" spellcheck="false" aria-describedby="' + id('k' + i) + '-err"><p class="field-err" id="' + id('k' + i) + '-err" hidden></p></div>' +
        '<div class="field"><label for="' + id('v' + i) + '">Value</label><input id="' + id('v' + i) + '" type="text" value="' + esc(vv || '') + '" aria-describedby="' + id('v' + i) + '-err"><p class="field-err" id="' + id('v' + i) + '-err" hidden></p></div><button type="button" class="btn quiet small rm">Remove this field</button>';
      r.querySelector('.rm')?.addEventListener('click', () => { r.remove(); preview(); });
      list.appendChild(r);
    }
    part(container, 'button.small:not(.rm)', HTMLButtonElement).addEventListener('click', () => { add(); list.lastElementChild?.querySelector('input')?.focus(); });
    pairs.forEach((x) => { add(x[0], x[1]); });
    return {
      read: () => rowNumbers(list, '.prop').map((i): KvRow => [val(id('k' + i)), u.el(id('v' + i), HTMLInputElement).value.trim(), i]),
    };
  }
  function draw(): void {
    const kind = OPS.find((x) => x[0] === u.el(id('op'), HTMLSelectElement).value);
    if (kind) op = kind[0];
    const b = u.el(id('body'));
    let h = '', more: [string, string][] = [];
    if (op === 'set') h = '<div class="field" id="' + id('who') + '"></div><p class="fam-label">Fields to set</p><p class="hint">Fields the record has: <code>name</code>, <code>years</code>, <code>born.d</code>, <code>born.p</code>, <code>died.d</code>, <code>died.p</code>, <code>buried.p</code>, <code>lived</code>, <code>summary</code>, <code>aka</code>, <code>parents</code>, <code>spouses</code> and so on. Dotted names set one part of a field (<code>born.d</code> keeps the birthplace). A value that starts with [ or { is read as JSON, for example <code>["an-id","another-id"]</code> for <code>parents</code>; the word <code>null</code> removes a field.</p>' +
      (relation ? '<p class="note">The sender says this is a <b>' + esc(relation) + '</b>. Only a parent by birth goes in <code>parents</code>; an adoptive parent goes in <code>adoptive</code>; a step-parent is recorded as a marriage (<code>spouses</code>) on the parent.</p>' : '') + '<div id="' + id('kv') + '"></div>';
    else if (op === 'note') h = '<div class="field" id="' + id('who') + '"></div>' + field({ id: id('text'), label: 'Note text', textarea: true, rows: 3, value: s.summary + (s.details ? ' — ' + s.details : ''), hint: 'Appended to the person’s research note.' });
    else if (op === 'addSource') h = field({ id: id('title'), label: 'Source title', value: src0.title }) + field({ id: id('url'), label: 'Web address', type: 'url', value: src0.url, hint: 'A web address or a citation is needed.' }) +
      field({ id: id('cite'), label: 'Citation', textarea: true, rows: 2, value: src0.citation, hint: 'Where to find it when there is no web address: archive, volume, page.' }) +
      field({ id: id('says'), label: 'What it says', optional: true, textarea: true, rows: 2, value: s.summary }) + field({ id: id('quote'), label: 'Quote', optional: true, textarea: true, rows: 2, value: src0.quote }) +
      field({ id: id('kind'), label: 'Kind of source', value: 'other', options: Object.keys(v.KIND_LABEL).map((k): [string, string] => { return [k, v.KIND_LABEL[k]]; }) }) +
      field({ id: id('pids'), label: 'Cite it for these people', value: s.personId || '', hint: 'Person ids, separated by commas.' });
    else {
      const name = prop.name ? String(prop.name) : '', rest = A.flat(prop).filter((x) => { return x[0] !== 'name'; });
      h = '<div class="two">' + field({ id: id('name'), label: 'Name', value: name }) + field({ id: id('pid'), label: 'Id', value: slug(name), hint: 'Lower case letters, digits and dashes; must be new.' }) + '</div>' +
        '<div class="three">' + field({ id: id('sex'), label: 'Sex', options: SEX, value: 'U' }) + field({ id: id('side'), label: 'Side', options: SIDE, value: stored?.side || 'p' }) + field({ id: id('status'), label: 'Evidence', options: STATUS, value: 'probable' }) + '</div>' +
        '<div class="two">' + field({ id: id('group'), label: 'Family line', options: familyLines().map((x): [string, string] => { return [x.id, x.label]; }), value: stored?.group || '' }) + field({ id: id('years'), label: 'Years', optional: true, value: prop.years ? String(prop.years) : '' }) + '</div>' +
        field({ id: id('parents'), label: 'Parents', optional: true, value: '', hint: 'Person ids, separated by commas.' }) +
        '<p class="fam-label">More fields</p><div id="' + id('kv') + '"></div>';
      more = rest;
    }
    b.innerHTML = h;
    pick = null;
    if (op === 'addPerson') { touched.clear(); ['side', 'group'].forEach((k) => { u.el(id(k)).addEventListener('change', () => { touched.add(k); }); }); }
    if (op === 'set' || op === 'note') pick = personPicker(u.el(id('who')), { id: id('person'), label: 'Person', value: p || null, onChange: preview });
    if (op === 'set') rows = kvRows(u.el(id('kv')), A.flat(prop));
    else if (op === 'addPerson') rows = kvRows(u.el(id('kv')), more);
    else rows = null;
    preview();
  }
  function ids(s2: unknown): string[] { return String(s2 || '').split(/[\s,]+/).filter(Boolean); }
  /* the record keeps a few fields as numbers or flags; the form only has text. "null" removes a field. */
  function typed(o: Record<string, unknown>): Record<string, unknown> {
    Object.keys(o).forEach((k) => {
      const x = o[k];
      if (x === 'null') o[k] = null;
      else if ((k === 'gen' || k === 'possible' || k === 'living' || k === 'minor' || k === 'isNew') && typeof x === 'string' && /^\d+$/.test(x)) o[k] = +x;
      else if (k === 'aka' && typeof x === 'string') o[k] = x.split(/\s*;\s*/).filter(Boolean);
    });
    return o;
  }
  /* The side and the line of whom it is about, as the record holds them: a person fetched for a page does not carry
     them. They go into the two lists when they arrive, unless the administrator has chosen meanwhile. */
  let stored: { side?: string; group?: string } | null = null;
  const touched = new Set<string>();
  const settled: Promise<void> = s.kind === 'new-person' && s.personId ? recordApi.person(s.personId).then((r) => {
    stored = r.person;
    ([['side', stored.side], ['group', stored.group]] as const).forEach(([k, value]) => { const at = u.$(id(k), HTMLSelectElement); if (at && value && !touched.has(k)) at.value = value; });
    preview();
  }, () => { /* the lists keep what they show */ }) : Promise.resolve();
  function ready(): Promise<void> {
    const d = build(false).patch, typed = d.op === 'addSource' ? d.personIds || [] : d.op === 'addPerson' && d.person ? [d.person.id, ...(Array.isArray(d.person.parents) ? d.person.parents : [])] : [];
    return Promise.all([settled, needNames(typed.map(String).filter((x) => /^[^\s,]{1,200}$/.test(x)))]).then(() => undefined);
  }
  function build(check = false): { patch: PatchDraft; errors: FormError[] } {
    const errors: FormError[] = [], patch: PatchDraft = { op: op };
    const chosen = (k: string): string => u.el(id(k), HTMLSelectElement).value;
    if (op === 'set' || op === 'note') {
      const who = pick && pick.get();
      if (!who) errors.push({ id: id('person'), msg: 'Choose the person this change applies to.' }); else patch.personId = who.id;
    }
    if (op === 'set') {
      const pairs = (rows ? rows.read() : []).filter((x) => { return x[0] || x[1]; });
      pairs.forEach((x) => { if (!x[0]) errors.push({ id: id('k' + x[2]), msg: 'Name the field for the value “' + x[1] + '”.' }); });
      if (!pairs.length) errors.push({ id: '', msg: 'Add at least one field to set.' });
      patch.fields = typed(A.nest(pairs.filter((x) => { return x[0]; })));
    } else if (op === 'note') {
      patch.text = val(id('text'));
      if (!patch.text) errors.push({ id: id('text'), msg: 'Write the note text.' });
    } else if (op === 'addSource') {
      const src: PatchSource = { title: val(id('title')), kind: chosen('kind') };
      if (val(id('says'))) src.says = val(id('says'));
      if (val(id('cite'))) src.citation = val(id('cite'));
      if (val(id('url'))) src.url = val(id('url'));
      if (!src.url && !src.citation) errors.push({ id: id('url'), msg: 'Give the source a web address or a citation.' });
      if (val(id('quote'))) src.quote = val(id('quote'));
      if (!src.title) errors.push({ id: id('title'), msg: 'Give the source a title.' });
      if (src.url && !u.safeUrl(src.url)) errors.push({ id: id('url'), msg: 'The web address should start with https:// or http://.' });
      const personIds = ids(val(id('pids')));
      patch.source = src; patch.personIds = personIds;
      personIds.forEach((x) => { if (check && !inRecord(x)) errors.push({ id: id('pids'), msg: 'No one in the record has the id “' + x + '”.' }); });
    } else {
      const person: Record<string, unknown> = { id: val(id('pid')), name: val(id('name')), sex: chosen('sex'), side: chosen('side'), status: chosen('status'), parents: ids(val(id('parents'))), spouses: [], src: [] };
      if (chosen('group')) person.group = chosen('group');
      if (val(id('years'))) person.years = val(id('years'));
      const extra = (rows ? rows.read() : []).filter((x) => { return x[0] && x[1]; });
      Object.assign(person, typed(A.nest(extra)));
      /* "More fields" may have replaced any of these, so they are read back as whatever they are now */
      const pid = person.id, parents = person.parents;
      if (typeof person.name !== 'string' || !person.name) errors.push({ id: id('name'), msg: 'Give the new person a name.' });
      if (typeof pid !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(pid)) errors.push({ id: id('pid'), msg: 'The id must be lower case letters, digits and dashes.' });
      else if (check && inRecord(pid)) errors.push({ id: id('pid'), msg: 'Someone in the record already has the id “' + pid + '”.' });
      if (check && Array.isArray(parents)) parents.forEach((x: unknown) => { if (!inRecord(String(x))) errors.push({ id: id('parents'), msg: 'No one in the record has the id “' + String(x) + '”.' }); });
      patch.person = person;
    }
    return { patch: patch, errors: errors };
  }
  function preview(): void { const el = u.$(id('json')); if (el) el.textContent = JSON.stringify(build().patch, null, 2); }
  u.el(id('op')).addEventListener('change', draw);
  box.addEventListener('input', u.debounce(preview, 200));
  draw();
  return { ready, build };
}

/* ================= members' own contributions: decided whole or entry by entry; an entry can also be hidden or removed ================= */
const CONTRIBS: readonly (readonly [ContributionStatus, string])[] = [['pending', 'Waiting'], ['approved', 'Approved'], ['declined', 'Declined']];
const CONTRIB_WORD: Record<ContributionStatus, string> = { pending: 'Waiting for review', approved: 'Approved', declined: 'Declined' };
const CONTRIB_CLS: Record<ContributionStatus, string> = { pending: 'pending', approved: 'approved', declined: 'rejected' };
const EVENT_WORD: Record<string, string> = { residence: 'Home', birth: 'Birth', baptism: 'Baptism', work: 'Work', military: 'Military service', migration: 'Move', marriage: 'Marriage', other: 'Event' };
const CONTRIB_REFUSED: Record<string, string> = {
  already_decided: 'Another administrator has decided this contribution already. Open the page again to see it.',
  invalid_input: 'An entry you were shown is no longer part of this contribution: its member may have changed or deleted it. Nothing was decided. Open the page again to see what is waiting.',
  not_found: 'That contribution is no longer there.',
};
v.adminContributions = (seq) => {
  const status = st.adminContrib || 'pending';
  u.show('<div class="wrap">' + A.adminTabs('admin-contributions') +
    '<p class="note adm-lede">What members add about themselves (where they have lived, events of their own life, their pictures) arrives here as one contribution for each member. Decide <b>everything in it at once</b>, or approve or decline <b>one entry or picture at a time</b>: what you have not decided goes on waiting. Apart from that, any entry can be hidden from members (and shown again) or removed for good, before or after it is decided.</p>' +
    '<div class="filters"><div class="seg" role="group" aria-label="Which contributions">' + CONTRIBS.map((s) => '<button type="button" data-ct="' + s[0] + '" aria-pressed="' + (s[0] === status) + '">' + s[1] + '</button>').join('') + '</div></div>' +
    '<div id="ct-flash"></div><div id="ct-list"></div></div>');
  buttons(u.main, '[data-ct]').forEach((b) => { b.addEventListener('click', () => { const q = CONTRIBS.find((x) => x[0] === b.dataset.ct); if (q) st.adminContrib = q[0]; v.adminContributions(seq); }); });
  drawContributions(seq);
  u.title('Admin · contributions');
};
function drawContributions(seq: number, said?: string): void {
  const status = st.adminContrib || 'pending';
  /* a picture can show others than the member, whose name the contribution carries */
  const asked = adminApi.contributions(status).then((l) => needNames(l.flatMap((c) => [c.personId, ...c.pictures.flatMap((p) => p.people)])).then(() => l));
  u.whileLoading(u.el('ct-list'), 'Fetching the contributions…', asked, { shape: 'cards', count: 3 }).then((r) => {
    if (!A.current(seq)) return;
    const box = u.el('ct-list'), list = r.slice();
    /* waiting: oldest first, as the API lists them; decided: the latest decision first */
    if (status !== 'pending') list.sort((a, b) => String(b.decidedAt || b.created || '').localeCompare(String(a.decidedAt || a.created || '')));
    if (!list.length) box.innerHTML = '<p class="note">' + (status === 'pending' ? 'No contributions are waiting.' : 'No ' + status + ' contributions.') + '</p>';
    else {
      box.innerHTML = '<p class="note">' + plural(list.length, 'contribution') + (status === 'pending' ? ', oldest first.' : ', latest decision first.') + '</p>';
      list.forEach((c) => { box.appendChild(contribCard(c, seq)); });
    }
    if (said) flashAt('ct-flash', said);
  }, (e: StoreError) => { if (A.current(seq)) u.el('ct-list').innerHTML = '<p class="field-err">Contributions could not be loaded: ' + esc(e.message) + '</p>'; });
}
function eventWhen(e: ContributionEvent): string {
  const from = e.date || (e.year ? String(e.year) : '');
  return e.endYear && e.endYear !== e.year ? (from ? from + ' – ' : 'until ') + e.endYear : from;
}
function contribCard(c: Contribution, seq: number): HTMLElement {
  const el = document.createElement('article'), cid = safeId(c.id), name = c.by.name || c.by.email || 'A member', gone = c.by.gone === true, waiting = c.status === 'pending';
  /* who goes on seeing what is declined, and what they can do with it: nobody, where the account is gone */
  const seenBy = gone ? 'Only administrators' : 'Only ' + name + ' and administrators';
  el.className = 'card sg st-' + CONTRIB_CLS[c.status];
  /* one entry or picture, with what can be done to it alone: decided on its own while the contribution waits;
     hidden, shown again or removed at any time */
  const item = (kind: 'event' | 'media', id: string, off: boolean, what: string, label: string): string => {
    const data = ' data-kind="' + kind + '" data-id="' + esc(id) + '" data-label="' + esc(label) + '"', tail = '<span class="sr">: ' + esc(label) + '</span>';
    return '<li class="ct-item' + (kind === 'media' ? ' pic' : '') + '">' + what + '<div class="ct-acts">' + (off ? '<span class="status rejected">Hidden</span>' : '') +
      (waiting ? '<button type="button" class="btn small" data-act="approve"' + data + '>Approve' + tail + '</button><button type="button" class="btn quiet small" data-act="decline"' + data + '>Decline' + tail + '</button>' : '') +
      '<button type="button" class="btn quiet small" data-act="' + (off ? 'unhide' : 'hide') + '"' + data + '>' + (off ? 'Unhide' : 'Hide') + tail + '</button>' +
      '<button type="button" class="btn quiet small" data-act="remove"' + data + '>Remove for good' + tail + '</button></div><div class="ct-form" id="ct-f-' + safeId(id) + '" hidden></div></li>';
  };
  const events = c.events.map((e: ContributionEvent) => {
    const word = EVENT_WORD[e.kind] || e.kind, bits = [eventWhen(e), e.place].filter(Boolean);
    return item('event', e.id, e.hidden === true, '<div class="ct-what"><p><b>' + esc(word) + '</b>' + (bits.length ? ' · ' + esc(bits.join(' · ')) : '') + '</p>' + (e.text ? '<p class="sg-details">' + esc(e.text) + '</p>' : '') + '</div>', [word].concat(bits).join(', '));
  }).join('');
  const pictures = c.pictures.map((p: ContributionPicture) => {
    const bits = [p.takenDate || (p.takenYear ? String(p.takenYear) : ''), p.place].filter(Boolean), shown = p.people.map((id) => personName(id, id === c.personId ? c.personName : null));
    const label = p.caption || ['Picture'].concat(bits).join(', ');
    return item('media', p.id, p.hidden === true, '<a class="ct-pic" href="' + esc(p.url) + '" target="_blank" rel="noopener"><img src="' + esc(p.url) + '" alt="' + esc(p.caption || 'Picture sent by ' + name) + '" loading="lazy"><span class="sr"> (opens the picture in a new tab)</span></a>' +
      '<div class="ct-what"><p>' + (p.caption ? esc(p.caption) : '<span class="note">No caption</span>') + '</p><p class="note">' + esc(bits.concat(shown.length ? ['Shows ' + shown.join(', ')] : [], p.profile ? ['Chosen as their profile picture'] : []).join(' · ')) + '</p></div>', label);
  }).join('');
  const total = c.events.length + c.pictures.length, counts = plural(c.events.length, 'entry', 'entries') + ', ' + plural(c.pictures.length, 'picture');
  const head = '<header class="card-h"><span class="status ' + CONTRIB_CLS[c.status] + '">' + CONTRIB_WORD[c.status] + '</span><h2>' + esc(name) + ': their own story</h2>' +
    '<p class="note">About <a href="#p-' + esc(c.personId) + '">' + esc(personName(c.personId, c.personName)) + '</a> · from ' + who(c) + (gone ? ' <span class="note">(their account has been removed)</span>' : '') + (c.created ? ' · sent ' + esc(u.date(c.created)) : '') + ' · ' + counts + '</p></header>';
  const body = (events ? '<h3 class="fam-label">Life entries</h3><ul class="ct-items">' + events + '</ul>' : '') + (pictures ? '<h3 class="fam-label">Pictures</h3><ul class="ct-items">' + pictures + '</ul>' : '') +
    (!events && !pictures ? '<p class="note">Nothing is left in this contribution: its entries were taken back or removed.</p>' : '');
  /* approved: part of the record, for everyone. declined: back with its author and the administrators only. */
  const decided = (decision: 'approve' | 'decline', r: { events: number; pictures: number; remaining: number }, what: string, note: string): string => {
    const n = plural(r.events, 'entry', 'entries') + ' and ' + plural(r.pictures, 'picture');
    return (decision === 'approve' ? 'Approved: ' + (what || n + ' from ' + name) + (r.events + r.pictures === 1 ? ' is' : ' are') + ' now part of the record.' : 'Declined: ' + (what || 'the contribution from ' + name) + '. ' + seenBy + ' see ' + (r.events + r.pictures === 1 ? 'it' : 'them') + '.') +
      (r.remaining ? ' ' + plural(r.remaining, 'entry', 'entries') + ' of this contribution ' + (r.remaining === 1 ? 'is' : 'are') + ' still waiting.' : '') + (note ? ' Your note was kept with the decision.' : '');
  };
  /* everything on this card, or the one entry or picture named: what is decided is what is shown here, never
     what its member has added since */
  const decide = (decision: 'approve' | 'decline', btn: HTMLElement, errAt: (msg: string) => void, one?: { kind: 'event' | 'media'; id: string; label: string }): void => {
    const note = waiting ? val('ct-note-' + cid) : '', choice: ContributionChoice = one ? (one.kind === 'event' ? { events: [one.id] } : { pictures: [one.id] }) : { events: c.events.map((e) => e.id), pictures: c.pictures.map((p) => p.id) };
    if (note) choice.note = note;
    busy(btn, true, decision === 'approve' ? 'Approving…' : 'Declining…');
    adminApi.decideContribution(c.id, decision, choice).then((r) => {
      store.invalidate(); A.reloadIndex(); refreshTabs();
      drawContributions(seq, decided(decision, r, one ? '“' + one.label + '”' : '', note));
    }, (e: StoreError) => { busy(btn, false); errAt(say(e, CONTRIB_REFUSED)); });
  };
  if (!waiting) {
    el.innerHTML = head + body + (c.note ? '<p class="admin-note"><b>Decision note:</b> ' + esc(c.note) + '</p>' : '') + (c.decidedAt ? '<p class="note">Decided ' + esc(u.date(c.decidedAt)) + '</p>' : '');
  } else {
    el.innerHTML = head + body + '<form class="form decide" id="ct-d-' + cid + '" novalidate>' + u.formTop() +
      field({ id: 'ct-note-' + cid, label: gone ? 'Note' : 'Note to ' + name, optional: true, textarea: true, rows: 2, hint: (gone ? 'Kept with the decision: nobody is told.' : 'They see it with their own story.') + ' It goes with the next decision you make here, on everything or on one entry.', attrs: ' maxlength="1000"' }) +
      '<p class="hint">Approving makes an entry or a picture part of the record, for everyone who is signed in. ' + (gone ? 'Declining leaves it visible to administrators only, listed under “Declined”; nothing is deleted unless you remove it for good.' : 'Declining leaves it visible to ' + esc(name) + ' and to administrators only, and ' + esc(name) + ' can change it and send it again; nothing is deleted.') + '</p>' +
      '<div class="actions"><button type="submit" class="btn">' + (total === 1 ? 'Approve it' : 'Approve everything (' + total + ')') + '</button><button type="button" class="btn quiet" id="ct-no-' + cid + '">' + (total === 1 ? 'Decline it' : 'Decline everything') + '</button></div></form>';
    const form = part(el, 'form.decide', HTMLFormElement), noBtn = part(el, '#ct-no-' + cid, HTMLButtonElement);
    const atForm = (msg: string): void => { u.showErrors(form, [{ id: '', msg }]); };
    form.addEventListener('submit', (e) => { e.preventDefault(); u.clearErrors(form); decide('approve', part(form, 'button[type=submit]', HTMLButtonElement), atForm); });
    noBtn.addEventListener('click', () => {
      u.ask({ title: 'Decline this contribution?', body: '<p>The ' + esc(counts) + ' from ' + esc(name) + ' stay out of the record: ' + esc(seenBy.replace(/^O/, 'o')) + ' see them. Nothing is deleted' + (val('ct-note-' + cid) ? ', and your note goes with the decision' : gone ? '' : '; you can add a note first so they know why') + '.</p>', ok: 'Decline the contribution', cancel: 'Go back', danger: true })
        .then((yes) => { if (yes) { u.clearErrors(form); decide('decline', noBtn, atForm); } });
    });
  }
  buttons(el, '[data-act]').forEach((b) => {
    b.addEventListener('click', () => {
      const d = b.dataset, id = d.id || '', label = d.label || '', target: ModerationTarget = { kind: d.kind === 'media' ? 'media' : 'event', id: id }, thing = target.kind === 'media' ? 'picture' : 'entry';
      /* an entry that was part of the record changes what everyone sees: the record in memory is read again */
      const done = (said: string) => (): void => { store.invalidate(); A.reloadIndex(); drawContributions(seq, said); };
      const formBox = part(el, '#ct-f-' + safeId(id), HTMLElement);
      const refused = (msg: string): void => { formBox.hidden = false; formBox.innerHTML = '<p class="field-err" role="alert">' + esc(msg) + '</p>'; };
      const oneKind: 'event' | 'media' = d.kind === 'media' ? 'media' : 'event', one = { kind: oneKind, id, label };
      if (d.act === 'approve') decide('approve', b, refused, one);
      else if (d.act === 'decline') {
        u.ask({ title: 'Decline this ' + thing + '?', body: '<p>“' + esc(label) + '” stays out of the record: ' + esc(seenBy.replace(/^O/, 'o')) + ' see it' + (gone ? '' : ', and ' + esc(name) + ' can change it and send it again') + '. The rest of the contribution goes on waiting' + (val('ct-note-' + cid) ? ', and your note goes with this decision' : '') + '.</p>', ok: 'Decline the ' + thing, cancel: 'Go back', danger: true })
          .then((yes) => { if (yes) decide('decline', b, refused, one); });
      } else if (d.act === 'unhide') {
        u.ask({ title: 'Show this ' + thing + ' again?', body: '<p>“' + esc(label) + '” goes back to being seen by everyone who could see it before it was hidden.</p>', ok: 'Unhide the ' + thing }).then((yes) => {
          if (!yes) return;
          busy(b, true, 'Unhiding…');
          adminApi.unhide(target).then(done('Shown again: “' + label + '”.'), (e: StoreError) => { busy(b, false); refused(say(e)); });
        });
      } else if (d.act === 'hide') {
        reasonForm(formBox, {
          id: 'ct-h-' + safeId(id), legend: 'Hide this ' + thing, submit: 'Hide the ' + thing, opener: b,
          intro: 'Hidden at once from every member, ' + esc(name) + ' included; administrators still see it here. Nothing is deleted: “Unhide” shows it again.',
          run: (reason) => adminApi.hide(target, reason), done: done('Hidden: “' + label + '”.'),
        });
      } else {
        reasonForm(formBox, {
          id: 'ct-r-' + safeId(id), legend: 'Remove this ' + thing + ' for good', submit: 'Remove for good', danger: true, opener: b,
          intro: 'For something that should never have been added: it is deleted, not hidden' + (target.kind === 'media' ? ', with every stored copy of the picture' : '') + '. <b>It cannot be brought back.</b> The change log keeps who removed it, when and why, and nothing of what it said.',
          confirm: { title: 'Remove this ' + thing + ' for good?', body: '<p>“' + esc(label) + '” will be deleted. This cannot be undone.</p>', ok: 'Remove for good' },
          run: (reason) => adminApi.remove(target, reason), done: done('The ' + thing + ' was removed for good. The change log keeps your reason, and nothing of what it said.'),
        });
      }
    });
  });
  return el;
}

/* ================= invites: made by an admin, for one named person (used once) or for a group (a number of places), and only for a while ================= */
/* every invite expires: after a week unless the admin chooses otherwise, and never later than 30 days */
const INVITE_DAYS = 7, INVITE_MAX_DAYS = 30, GROUP_PLACES = 10, GROUP_MAX_PLACES = 50;
const INVITE_WORD: Record<string, string> = { unused: 'Not used yet', used: 'Used', expired: 'Expired', revoked: 'Revoked', open: 'Open', full: 'Full' };
const INVITE_REFUSED: Record<string, string> = {
  has_account: 'That person already has an account. Each person has one account, so there is nothing to invite them to; if they cannot sign in, look at their account on the Accounts page.',
  invalid_person: 'Choose the person this invite is for: someone living, who is not a child.',
  invite_used: 'That invite has been used or revoked already.',
  address_has_account: 'That address has an account already: see the Accounts page. If they cannot get in, “Help them sign in again” is there.',
  not_found: 'That invite is no longer there.',
};
function inviteDate(v: number | string | null | undefined): string { return u.date(typeof v === 'number' && v < 1e12 ? new Date(v * 1000).toISOString() : v) || '—'; }
/* The link to send: its own address, so that messages show the "You're invited" preview. The code is after the #,
   which browsers never send to a server, so it is in no server's logs. */
function inviteLinkOf(code: string): string { return location.origin + '/invite#' + code; }
/* the link and the code of an invite: when it is made, and when its link could not be put on the clipboard */
function showInvite(inv: Invite, forWhom: string): void {
  const code = inv.code || '', link = inviteLinkOf(code), group = inv.kind === 'group';
  const name = group ? inv.label || forWhom : inv.personName || forWhom;
  u.el('inv-new').innerHTML = '<div class="tokbox" role="status" tabindex="-1" id="inv-new-box"><p>' +
    (group ? '<b>Group invite “' + esc(name) + '”.</b> Copy the link now, or later with “Copy link” beside it in the list below, for as long as it works. Up to ' + esc(inv.maxUses || 0) + ' people can join with it until ' + esc(inviteDate(inv.expiresAt)) + '. Give it only to people you would let in: whoever has it and names a living relative without an account is in as them, until you have looked on the Identity page.' :
      '<b>Invite for ' + esc(name) + '.</b> Send it to ' + esc(name) + ', and to nobody else. It works once and expires on ' + esc(inviteDate(inv.expiresAt)) + '. Until then “Copy link” beside it in the list below gives the link again.') + '</p>' +
    '<div class="copyrow"><label for="inv-new-link">Link</label><input id="inv-new-link" type="text" readonly value="' + esc(link) + '"><button type="button" class="btn" id="inv-new-copy-link">Copy the link</button></div>' +
    '<div class="copyrow"><label for="inv-new-code">Code</label><input id="inv-new-code" type="text" readonly value="' + esc(code) + '"><button type="button" class="btn quiet" id="inv-new-copy">Copy the code</button></div>' +
    '<p class="note">The link opens the registration page with the code filled in, and shows a “You’re invited” preview in messages. The code alone is for typing in there.' + '</p></div>';
  u.el('inv-new-copy').addEventListener('click', () => { u.copy(u.el('inv-new-code', HTMLInputElement), u.el('inv-new-copy')); });
  u.el('inv-new-copy-link').addEventListener('click', () => { u.copy(u.el('inv-new-link', HTMLInputElement), u.el('inv-new-copy-link')); });
  u.el('inv-new-box').focus({ preventScroll: true });
}
/* `email`: the site sends the invitation itself; `person`: a link for one person, and `group`: one for several, to be passed on by hand */
type InviteKind = 'email' | 'person' | 'group';
const INVITE_WORDS_MAX = 300;
v.adminInvites = (seq) => {
  u.show('<div class="wrap">' + A.adminTabs('admin-invites') + '<div id="inv-all" class="waits"></div></div>');
  u.title('Admin · invites');
  /* what the page offers depends on whether the site can email an invitation, which the list says: both are drawn once it is here */
  const asked = invitesRead();
  u.whileLoading(u.el('inv-all'), 'Fetching the invites…', asked, { shape: 'panel', height: 360 }).then((r) => { if (A.current(seq)) invitesPage(seq, r); },
    (e: StoreError) => { const box = u.$('inv-all'); if (A.current(seq) && box) box.innerHTML = '<p class="field-err">Invites could not be loaded: ' + esc(e.message) + '</p>'; });
};
function invitesPage(seq: number, r: InvitesRead): void {
  const canEmail = r.canEmail, pre = st.inviteFor || null; st.inviteFor = null;
  const KINDS: [InviteKind, string][] = [...(canEmail ? [['email', 'Email']] as [InviteKind, string][] : []), ['person', canEmail ? 'Copy a link' : 'One person'], ['group', canEmail ? 'Group link' : 'A group']];
  u.el('inv-all').classList.remove('waits');
  u.el('inv-all').innerHTML =
    '<section class="panel" aria-labelledby="inv-h"><h2 id="inv-h" class="h3">Invite relatives</h2>' +
    '<p class="note">Only administrators can invite, and every invite <b>expires</b> after the number of days you choose.</p>' +
    (canEmail ? '' : '<p class="note" id="inv-nomail">The site cannot email an invitation itself yet: ' + (FH.noMail ? 'it has no mail server (<code>SMTP_HOST</code> in its settings, docs/self-hosting.md)' : 'its mail does not go out from your own domain to everyone (<code>emailViaSes</code> in the settings, docs/first-run.md)') + '. Until then, make a link here and send it yourself.</p>') +
    '<div class="seg inv-kinds" role="group" aria-label="How to invite">' + KINDS.map(([k, word]) => '<button type="button" data-kind="' + k + '" aria-pressed="false">' + word + '</button>').join('') + '</div>' +
    '<p class="note" id="inv-kind-note"></p>' +
    '<form id="f-inv" class="form" novalidate>' + u.formTop() +
    '<div data-for="email person"><div class="field" id="inv-who-box"></div></div>' +
    (canEmail ? '<div data-for="email">' + field({ id: 'inv-email', label: 'Their email address', type: 'email', autocomplete: 'off', required: true, hint: 'The invitation works for this address and no other.', attrs: ' inputmode="email" spellcheck="false" maxlength="254"' }) + '</div>' +
      '<div data-for="email">' + field({ id: 'inv-email2', label: 'The same address again', type: 'email', autocomplete: 'off', required: true, hint: 'Typed twice, because a slip would let a stranger in.', attrs: ' inputmode="email" spellcheck="false" maxlength="254"' }) + '</div>' +
      '<div data-for="email">' + field({ id: 'inv-words', label: 'A few words from you', optional: true, textarea: true, rows: 2, hint: 'They stand in the email, in quotation marks. At most ' + INVITE_WORDS_MAX + ' characters.', attrs: ' maxlength="' + INVITE_WORDS_MAX + '"' }) + '</div>' : '') +
    '<div data-for="group">' + field({ id: 'inv-glabel', label: 'Name of the group', required: true, hint: 'For you, and for the list below. For example “Alder cousins”.', attrs: ' maxlength="80"' }) +
    field({ id: 'inv-places', label: 'How many people may join with it', type: 'number', value: String(GROUP_PLACES), required: true, hint: 'From 1 to ' + GROUP_MAX_PLACES + '. Once that many have joined, the link stops working.', attrs: ' min="1" max="' + GROUP_MAX_PLACES + '" step="1" inputmode="numeric"' }) + '</div>' +
    '<div class="two">' + field({ id: 'inv-days', label: 'Expires after (days)', type: 'number', value: String(INVITE_DAYS), required: true, hint: 'The invite stops working after this many days: a whole number from 1 to ' + INVITE_MAX_DAYS + '.', attrs: ' min="1" max="' + INVITE_MAX_DAYS + '" step="1" inputmode="numeric"' }) +
    '<div data-for="person">' + field({ id: 'inv-label', label: 'Note for yourself', optional: true, hint: 'For example how you sent it.', attrs: ' maxlength="80"' }) + '</div></div>' +
    '<button class="btn" type="submit" id="inv-go">Create the invite</button></form><div id="inv-new"></div></section>' +
    '<section class="panel"><h2 class="h3">Invites</h2><div id="inv-flash"></div><div id="inv-list"></div></section>';
  const form = u.el('f-inv', HTMLFormElement);
  u.wireForm(form);
  const who2 = personPicker(u.el('inv-who-box'), { id: 'inv-who', label: 'Who is the invite for?', hint: 'Find the relative in the tree: someone living, who is not a child.', value: pre, onChange: (p) => { forPerson(p); } });
  /* whose address it is stands beside it, where a slip is noticed */
  function forPerson(p: { name: string } | null): void {
    const l = form.querySelector('label[for="inv-email2"]'); if (l) l.textContent = 'The same address again' + (p ? ', for ' + p.name : '');
  }
  forPerson(who2.get());
  let kind: InviteKind = canEmail ? 'email' : 'person';
  const KIND_NOTE: Record<InviteKind, string> = {
    email: 'The site sends the invitation, from the family’s own address. Whoever has that mailbox joins as the person you choose, <b>at once</b>: there is nothing for you to approve afterwards, so check the address. To send it yourself, choose <b>Copy a link</b> instead.',
    person: 'An invite for <b>one person in the tree</b> works <b>once</b>. Whoever registers with it becomes that person’s account, so send it only to them.',
    group: 'One link for <b>several relatives</b>, for example to share in a family chat. Each person who joins takes one place, says who they are in the tree, and <b>is let in as that person at once</b>; you look afterwards, on the Identity page. A link can be passed on, so give it only to people you would let in, with no more places and days than it needs.',
  };
  function setKind(k: InviteKind): void {
    kind = k;
    buttons(document, '.inv-kinds [data-kind]').forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.kind === k)); });
    u.el('inv-kind-note').innerHTML = KIND_NOTE[k];
    form.querySelectorAll<HTMLElement>('[data-for]').forEach((x) => { x.hidden = (x.dataset.for || '').split(' ').indexOf(k) < 0; });
    u.el('inv-go').textContent = k === 'email' ? 'Send the invitation' : 'Create the invite';
    u.showErrors(form, []);
  }
  buttons(document, '.inv-kinds [data-kind]').forEach((b) => { b.addEventListener('click', () => { const k = KINDS.find((x) => x[0] === b.dataset.kind); if (k) setKind(k[0]); }); });
  setKind(kind);
  const whole = (id: string): number => { const t = val(id); return /^[0-9]+$/.test(t) ? parseInt(t, 10) : NaN; };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    /* an expiry is required: whole days, nothing else ("7.5" and "" are refused, not rounded or defaulted) */
    const days = whole('inv-days'), errs: FormError[] = [];
    if (!(days >= 1 && days <= INVITE_MAX_DAYS)) errs.push({ id: 'inv-days', msg: 'Choose how many days the invite works for, from 1 to ' + INVITE_MAX_DAYS + '.' });
    let send: () => Promise<Invite>, forWhom = '';
    if (kind === 'group') {
      const places = whole('inv-places'), label = val('inv-glabel');
      if (!label) errs.push({ id: 'inv-glabel', msg: 'Give the group a name, so you can tell the links apart.' });
      if (!(places >= 1 && places <= GROUP_MAX_PLACES)) errs.push({ id: 'inv-places', msg: 'Choose how many people may join, from 1 to ' + GROUP_MAX_PLACES + '.' });
      if (u.showErrors(form, errs)) return;
      send = () => store.admin.createInvite({ kind: 'group', label: label, expiresDays: days, maxUses: places }); forWhom = label;
    } else {
      const person = who2.get(), email = kind === 'email' ? val('inv-email') : '', words = kind === 'email' ? val('inv-words') : '', label = val('inv-label');
      if (!person) errs.push({ id: 'inv-who', msg: 'Search for the relative and choose them from the list.' });
      if (kind === 'email' && !u.emailOk(email)) errs.push({ id: 'inv-email', msg: email ? 'Enter a full email address, like name@example.com.' : 'Enter their email address.' });
      else if (kind === 'email' && val('inv-email2').toLowerCase() !== email.toLowerCase()) errs.push({ id: 'inv-email2', msg: val('inv-email2') ? 'The two addresses are not the same. Check both.' : 'Type the address once more.' });
      if (u.showErrors(form, errs) || !person) return;
      const sure = (living?: true): { livingConfirmed?: true } => (living ? { livingConfirmed: living } : {});
      send = () => askingIfLiving((living) => (email ? store.admin.emailInvite({ personId: person.id, email, expiresDays: days, ...(words ? { message: words } : {}), ...sure(living) }) :
        store.admin.createInvite({ personId: person.id, expiresDays: days, ...(label ? { label } : {}), ...sure(living) })));
      forWhom = person.name;
    }
    const btn = u.el('inv-go'), byMail = kind === 'email', done = (): void => { busy(btn, false); form.inert = false; };
    busy(btn, true, byMail ? 'Sending…' : 'Creating…'); form.inert = true;
    send().then((inv) => {
      done();
      ['inv-label', 'inv-glabel', 'inv-email', 'inv-email2', 'inv-words'].forEach((id) => { const x = u.$(id); if (x instanceof HTMLInputElement || x instanceof HTMLTextAreaElement) x.value = ''; });
      who2.set(null);
      if (byMail) sentTo(inv, forWhom); else showInvite(inv, forWhom);
      drawInvites(seq);
    }, (err: StoreError) => { done(); u.showErrors(form, [{ id: err.code === 'invalid_person' || err.code === 'invalid_person_chosen' || err.code === 'has_account' ? 'inv-who' : byMail && (err.code === 'invalid_email' || err.code === 'address_has_account' || err.code === 'too_many_to_address') ? 'inv-email' : '', msg: say(err, INVITE_REFUSED) }]); });
  });
  drawInvites(seq, undefined, r);
}
/* an invitation is on its way: to whom, and what happens now. There is no link to show */
function sentTo(inv: Invite, name: string): void {
  u.el('inv-new').innerHTML = '<div class="tokbox" role="status" tabindex="-1" id="inv-new-box"><p><b>Sent to ' + esc(inv.email || '') + '.</b> ' + esc(name) + ' can join with it until ' + esc(inviteDate(inv.expiresAt)) + ', and is in as soon as they have. We email you when that happens.</p>' +
    '<p class="note">If they do not find it, ask them to look in their spam folder. You can send it again from the list below.</p></div>';
  u.el('inv-new-box').focus({ preventScroll: true });
}
/* who joined with a group link, and where each of them stands */
function joinedList(i: Invite): string {
  const list = i.joined || [];
  if (!list.length) return '<br><span class="note">Nobody has joined yet.</span>';
  return '<ul class="inv-joined">' + list.map((j) => {
    const who = j.email ? esc(j.email) : '<span class="note">an account since removed</span>';
    const where = j.personId && j.unconfirmed ? 'says they are <a href="#p-' + esc(j.personId) + '">' + esc(personName(j.personId, j.personName)) + '</a> · <a href="#admin-identity">is that right?</a>' :
      j.personId ? 'is <a href="#p-' + esc(j.personId) + '">' + esc(personName(j.personId, j.personName)) + '</a>' :
      j.claimPersonId ? 'says they are ' + esc(personName(j.claimPersonId, j.claimPersonName)) + ' · <a href="#admin-identity">waiting for you to approve</a>' :
      !j.email ? '' : j.confirmed ? 'has not said who they are yet' : 'has not entered the code from their email yet';
    return '<li>' + who + (where ? ' <span class="note">' + where + '</span>' : '') + '</li>';
  }).join('') + '</ul>';
}
interface InvitesRead { list: Invite[]; canEmail: boolean; accounts: Map<string, AdminAccount> | null }
function invitesRead(): Promise<InvitesRead> {
  /* whoever joined with a group link is named by the answer, or else is asked for */
  return Promise.all([store.admin.invites(), accountsBySub().then((m) => m, () => null)]).then(([{ invites: list, canEmail }, accounts]) => {
    const joined = list.flatMap((i) => i.joined || []);
    return Promise.all([needLinks(list.map((i) => (i.personName ? i.personId : null))), needNames(joined.flatMap((j) => [j.personId, j.claimPersonId]))]).then(() => ({ list, canEmail, accounts }));
  });
}
/* "Copied" on a button for a moment (its hidden words for screen readers are kept) */
function copied(b: HTMLButtonElement): void {
  if (b.dataset.was !== undefined) return;
  /* as wide as it was, so that nothing beside or below it moves */
  b.dataset.was = b.innerHTML; b.style.minWidth = b.offsetWidth + 'px'; b.textContent = 'Copied';
  setTimeout(() => { if (b.dataset.was !== undefined) { b.innerHTML = b.dataset.was; b.style.minWidth = ''; delete b.dataset.was; } }, 2000);
}
/* `have`: what was read a moment ago, for the page's first drawing */
function drawInvites(seq: number, said?: string, have?: InvitesRead): void {
  (have ? Promise.resolve(have) : u.whileLoading(u.el('inv-list'), 'Fetching the invites…', invitesRead(), { shape: 'rows', count: 4 })).then(({ list, accounts }) => {
    if (!A.current(seq)) return;
    const box = u.el('inv-list');
    /* for each invite: whether it has been used (by whom, when) or how many have joined, and the day it stops or stopped working */
    box.innerHTML = list.length ? '<table class="tbl"><caption class="sr">Invites</caption><thead><tr><th scope="col">For</th><th scope="col">Status</th><th scope="col">Expires</th><th scope="col">Created</th><th scope="col">Note</th><th scope="col"><span class="sr">Actions</span></th></tr></thead><tbody>' +
      list.map((i) => {
        const group = i.kind === 'group', pid = i.personId || '';
        const name = group ? i.label : i.personName || pid, state = i.status === 'used' && i.waiting ? 'Opened' : INVITE_WORD[i.status] || i.status, by = whoIs(accounts, i.createdBy);
        const detail = group ? esc(i.uses || 0) + ' of ' + esc(i.maxUses || 0) + ' places used' + (i.status === 'revoked' && i.revokedAt ? ' · revoked on ' + esc(u.date(i.revokedAt)) : '') :
          i.status === 'used' && i.waiting ? (i.email ? 'the' : 'by ' + esc(i.usedBy || 'someone') + ', the') + ' emailed code is not entered yet' : i.status === 'used' ? (i.email ? '' : 'by ' + esc(i.usedBy || 'someone') + ' ') + (i.usedAt ? 'on ' + esc(u.date(i.usedAt)) : '') : i.status === 'revoked' && i.revokedAt ? 'on ' + esc(u.date(i.revokedAt)) : '';
        const tone = i.waiting ? 'pending' : i.status === 'used' || i.status === 'full' ? 'approved' : i.status === 'unused' || i.status === 'open' ? 'pending' : 'rejected';
        const forCell = group ? '<div><b>Group:</b> ' + esc(name) + joinedList(i) + '</div>' :
          '<div>' + (i.personName ? '<a href="#p-' + esc(pid) + '">' + esc(name) + '</a>' : esc(name) + ' <span class="note">(no longer in the record)</span>') + (i.email ? '<br><span class="note">emailed to ' + esc(i.email) + (i.sentAt ? ' on ' + esc(u.date(i.sentAt)) : '') + '</span>' : '') + '</div>';
        /* one that was emailed can be taken back, or sent again, until somebody has signed in with it */
        const live = i.status === 'unused' || i.status === 'open' || (!!i.email && i.waiting === true), again = !!i.email && (live || i.status === 'expired');
        /* one that still works and was made before the site kept links: why there is no "Copy link" beside it */
        const unkept = (i.status === 'unused' || i.status === 'open') && !i.code && !i.email && !i.viaAssistant ? '<br><span class="note">Made before the site kept links, so this one cannot be copied here. It still works for whoever has it.</span>' : '';
        return '<tr><td data-th="For">' + forCell + '</td>' +
          '<td data-th="Status"><div><span class="status ' + tone + '">' + esc(state) + '</span>' + (detail ? '<br><span class="note">' + detail + '</span>' : '') + unkept + '</div></td>' +
          '<td data-th="Expires">' + esc(inviteDate(i.expiresAt)) + '</td><td data-th="Created"><div>' + esc(u.date(i.created) || '—') + (by ? '<br><span class="note">by ' + esc(by) + (i.viaAssistant ? ', through an assistant' : '') + '</span>' : i.viaAssistant ? '<br><span class="note">through an assistant</span>' : '') + '</div></td><td data-th="Note">' + esc(group ? '—' : i.label || '—') + '</td>' +
          '<td class="acts">' + (again ? '<button type="button" class="btn quiet small" data-again="' + esc(i.id) + '" data-name="' + esc(name) + '" data-email="' + esc(i.email || '') + '">Send again<span class="sr"> the invitation for ' + esc(name) + '</span></button>' : '') + (live && i.code ? '<button type="button" class="btn small" data-copylink="' + esc(i.id) + '" data-name="' + esc(name) + '">Copy link<span class="sr"> of the invite ' + (group ? '“' + esc(name) + '”' : 'for ' + esc(name)) + '</span></button>' : live && i.viaAssistant ? '<button type="button" class="btn small" data-getlink="' + esc(i.id) + '" data-name="' + esc(name) + '">Get the link<span class="sr"> of the invite for ' + esc(name) + '</span></button>' : '') + (live ? '<button type="button" class="btn quiet small" data-revoke="' + esc(i.id) + '" data-name="' + esc(name) + '" data-kind="' + (group ? 'group' : 'person') + '">Revoke<span class="sr"> the invite ' + (group ? '“' + esc(name) + '”' : 'for ' + esc(name)) + '</span></button>' : '') + '</td></tr>';
      }).join('') + '</tbody></table>' : '<p class="note">No invites yet.</p>';
    if (said) flashAt('inv-flash', said);
    /* the link of an invite that still works, once more: on the clipboard, or shown to be copied by hand where the browser will not write there */
    buttons(box, '[data-copylink]').forEach((b) => {
      b.addEventListener('click', () => {
        const inv = list.find((i) => i.id === b.dataset.copylink);
        if (!inv || !inv.code) return;
        const byHand = (): void => { showInvite(inv, b.dataset.name || ''); u.el('inv-new-box').scrollIntoView({ block: 'nearest' }); };
        if (!navigator.clipboard || !window.isSecureContext) { byHand(); return; }
        navigator.clipboard.writeText(inviteLinkOf(inv.code)).then(() => { copied(b); }, byHand);
      });
    });
    /* an assistant's invite from before codes were kept: nobody was given its link, so one is made here, and a second one replaces the first */
    buttons(box, '[data-getlink]').forEach((b) => {
      b.addEventListener('click', () => {
        busy(b, true, 'Making the link…');
        store.admin.inviteLink(b.dataset.getlink || '').then((inv) => { busy(b, false); showInvite(inv, b.dataset.name || ''); drawInvites(seq); }, (e: StoreError) => { drawInvites(seq, say(e, INVITE_REFUSED)); });
      });
    });
    buttons(box, '[data-again]').forEach((b) => {
      b.addEventListener('click', () => {
        const name = b.dataset.name || '', to = b.dataset.email || '';
        u.ask({ title: 'Send the invitation for ' + name + ' again?', body: '<p>A new email goes to <b>' + esc(to) + '</b>, with a new link that works for as many days as the first did. The link in the earlier email stops working.</p>', ok: 'Send it again', cancel: 'Go back' }).then((yes) => {
          if (!yes) return; busy(b, true, 'Sending…');
          store.admin.sendInviteAgain(b.dataset.again || '', '').then(() => { u.el('inv-new').innerHTML = ''; drawInvites(seq, 'Sent again to ' + to + '.'); }, (e: StoreError) => { drawInvites(seq, say(e, INVITE_REFUSED)); });
        });
      });
    });
    buttons(box, '[data-revoke]').forEach((b) => {
      b.addEventListener('click', () => {
        const name = b.dataset.name || '', group = b.dataset.kind === 'group';
        u.ask(group ? { title: 'Revoke the group invite “' + name + '”?', body: '<p>The link stops working for anyone who has not joined yet, and it cannot be switched on again. People who have joined already keep their accounts.</p>', ok: 'Revoke the invite', cancel: 'Keep it', danger: true } :
          { title: 'Revoke the invite for ' + name + '?', body: '<p>The code and the link you sent stop working, and the invite cannot be switched on again. If ' + esc(name) + ' still needs to join, create a new invite.</p>', ok: 'Revoke the invite', cancel: 'Keep it', danger: true }).then((yes) => {
          if (!yes) return; busy(b, true, 'Revoking…');
          store.admin.revokeInvite(b.dataset.revoke || '').then(() => { u.el('inv-new').innerHTML = ''; drawInvites(seq, group ? 'The group invite “' + name + '” was revoked.' : 'The invite for ' + name + ' was revoked.'); }, (e: StoreError) => { drawInvites(seq, say(e, INVITE_REFUSED)); });
        });
      });
    });
  }, (e: StoreError) => { const box = u.$('inv-list'); if (A.current(seq) && box) box.innerHTML = '<p class="field-err">Invites could not be loaded: ' + esc(e.message) + '</p>'; });
}

/* ================= the pages of this module ================= */
/* `open`: an administrator has the admin pages before their own identity is settled (the API says the same). */
if (st.api) {
  addRoute({ match: 'admin', view: (n) => { v.admin(n); }, nav: 'admin', admin: true, open: true });
  addRoute({ match: 'admin-contributions', view: (n) => { v.adminContributions(n); }, nav: 'admin', admin: true, open: true });
  addRoute({ match: 'admin-invites', view: (n) => { v.adminInvites(n); }, nav: 'admin', admin: true, open: true });
}
