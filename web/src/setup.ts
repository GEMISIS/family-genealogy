/* Api mode only: the first-sign-in setup (#setup).

   Driven by `GET /api/setup`, so a reload lands on the step the account is at. The first step settles who the
   account is in the family tree, and until it is settled this is the only page there is (router.ts, "the gate"):
   it calls nothing but `/api/setup*` and, when the answer changes the account, `GET /api/me`.

     confirm   the account is tied to a person (by its invite, or by an administrator: also when one found or
               made the person in answer to a request): "Is this you?" Yes / No, asked once; nothing is settled before
     find      it is tied to nobody: name and birth year → at most three candidates → "This is me", which lets them in
               at once as that person (an administrator is told, and looks afterwards), or "None of these" → they add
               themselves through a relative who is in the tree (setup-join.ts), and are in just the same. Who can name
               nobody writes a note for the administrators. An account an administrator has said no to has the note only (`askOnly`)
     add       an administrator adds themselves: at once in a record with nobody in it (`first`: the start of a new
               tree, nothing to search), and in place of the note when nobody matches
     waiting   that note is with the administrators, who have to add them to the tree first. It stops nobody: the
               later steps follow at once, as for anybody (`goesOn`), and what is added is kept until an administrator has
               linked the account. After the last one, and on coming back, a page says where things stand and offers to
               add more (`waitingStep`). Somebody who was not who they said is asked how they are related (`requestStep`, `sent`)
     skipped   "Skip for now" on find: a page state only (setup-api.ts `setupSkip`), the record stays closed. A member
               sees a holding page; an administrator goes to the admin pages (the router sends them there later too)
     welcome   they came with an invitation the site emailed: settled already, and not asked. Above the first of the later
               steps the page says whose page is theirs, with a quiet "This is not me" (`welcomeHtml`)
     settled   the later steps (details, picture, life), drawn by story.ts through `v.setupSteps`
               into the element `SETUP_STEP_BOX`; this module draws the page around them
     research  between details and picture: "May relatives research your branch of the family?", two equal
               answers, asked once (`researchStep`). A member who finished the setup before the question existed
               gets it alone: no list of steps, and the record opens again after one tap

   When the last step is done or skipped the record is opened at the member's own profile. */
import './ui.ts';
import { A, addRoute, st, u, v } from './core.ts';
import { nav } from './nav.ts';
import { SETUP_STEP_BOX, setupApi, setupSkip } from './setup-api.ts';
import { dateField, dateRead, dateText, dateWire } from './datefield.ts';
import { signOutSelf } from './sign-out-dialog.ts';
import { SEXES, joinSteps, personCard, relationWords } from './setup-join.ts';
import type { SetupAddSelf, SetupAdded, SetupCandidate, SetupIdentityRequest, SetupLaterStep, SetupPersonCard, SetupPersonRequest, SetupRequestDetails, SetupSearch, SetupStatus, SetupStepId, SetupStepStatus, SetupStepsView } from './setup-api.ts';
import type { FormError } from './ui.ts';
import type { StoreError } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** the first-sign-in setup */
    setup(n: number): void;
  }
}

const esc = u.esc, field = u.field, val = u.val;

const STEP_LABEL: Record<SetupStepId, string> = { 'confirm-identity': 'Who you are', details: 'Your details', research: 'Research', picture: 'Your picture', life: 'Your life' };
const STATUS_WORD: Record<SetupStepStatus, string> = { done: 'Done', current: 'Now', skipped: 'Skipped', todo: 'To do' };
const TITLE = 'Set up your account';

/* story.ts provides the later steps; until it is loaded (or if it is left out of a build) the page says so */
function isStepsView(f: unknown): f is SetupStepsView { return typeof f === 'function'; }
function stepsView(): SetupStepsView | null { const f: unknown = Reflect.get(v, 'setupSteps'); return isStepsView(f) ? f : null; }
function laterStep(s: SetupStatus): SetupLaterStep | null { return s.state === 'details' || s.state === 'picture' || s.state === 'life' ? s.state : null; }
/* the research question is all that is left: a member who finished the setup before it existed is asked it alone */
function alone(s: SetupStatus): boolean { return s.settled && s.state === 'research' && s.steps.every((x) => x.id === 'research' || x.status === 'done' || x.status === 'skipped'); }
/* nothing left to do: the last step was passed, or every step is done or skipped */
function over(s: SetupStatus): boolean { return s.settled && (s.state === 'done' || s.steps.every((x) => x.status === 'done' || x.status === 'skipped')); }

/* who they are is with an administrator: the later steps are open to them all the same */
function goesOn(s: SetupStatus): boolean { return !s.settled && s.identity.mode === 'waiting' && !!s.identity.request; }
/* they were not who they said they were, and have not been asked yet how they are related (or said that later) */
function asksHow(s: SetupStatus): boolean { const d = s.identity.request?.details; return goesOn(s) && !tellLater && !!d && !!d.notThem && !d.relation; }
/* "2 homes, 1 event and 1 picture"; '' when there is nothing */
function addedText(a: SetupAdded | undefined): string {
  const one = (n: number, word: string): string[] => (n ? [n + ' ' + word + (n === 1 ? '' : 's')] : []);
  return a ? andList([...one(a.homes, 'home'), ...one(a.events, 'life event'), ...one(a.pictures, 'picture')]) : '';
}

/* What was typed into "Who are you?", kept while the page is open: it fills in the note for the administrators. */
let typed: SetupSearch | null = null;
/* an administrator whom nobody matches adds themselves (there is nobody else to ask) */
let mayAdd = false;
/* they may add themselves through a relative who is in the tree */
let mayJoin = false;
/* somebody who waits for an administrator: the step they opened again to add more to it, and that they will say later how they are related */
let reopened: SetupLaterStep | null = null, tellLater = false;
/* what somebody whose request was declined has added, which is kept */
let kept = '';
/* a step of the setup was drawn in this visit: finishing it is then worth a word */
let walked = false;
/* the step drawn was the research question on its own (see `alone`) */
let lone = false;

/* what a member wrote to the administrators, as the API gives it back: the parts that were filled in */
function sentRows(d: SetupRequestDetails | undefined): [string, string][] {
  if (!d) return [];
  const rows: [string, string][] = [['Your name', d.name], ['Birth surname', d.birthSurname], ['Born', d.born], ['How you are related', d.relation], ['Your parents', d.parents], ['Husband, wife or partner', d.spouse]];
  return rows.filter((x) => !!x[1]);
}

/* ---------- date of birth: a year, and a month and a day if the member likes (datefield.ts) ---------- */
const dobField = dateField, dobRead = dateRead, dobText = dateText, dobWire = dateWire;
/* a member's own year of birth: four digits, from a year someone alive could be born in to this year */
const BORN_MIN = 1900, BORN_MAX = new Date().getFullYear();
function bornProblem(y: string): string {
  if (!/^\d{4}$/.test(y)) return y ? 'Give the year you were born with four digits (for example 1950).' : 'Enter the year you were born.';
  return +y < BORN_MIN || +y > BORN_MAX ? 'The year you were born must be from ' + BORN_MIN + ' to ' + BORN_MAX + '.' : '';
}

/* ---------- the page around every step ---------- */
function stepList(s: SetupStatus): string {
  return '<ol class="setup-steps" aria-label="The steps of setting up">' + s.steps.map((x, i) => {
    return '<li class="' + esc(x.status) + '"' + (x.status === 'current' ? ' aria-current="step"' : '') + '><span class="setup-n" aria-hidden="true">' + (x.status === 'done' ? '✓' : i + 1) + '</span><span class="setup-l">' + esc(STEP_LABEL[x.id] || x.id) + '</span><span class="setup-s">' + esc(STATUS_WORD[x.status] || x.status) + '</span></li>';
  }).join('') + '</ol>';
}
/* who sees what a member adds, and when */
function visibility(s: SetupStatus): string {
  if (!s.settled) return 'What you add is saved, and nobody else sees it yet. Once an administrator has confirmed who you are it joins your page' + (s.selfContributions === 'publish-then-review' ? ' and shows to the family.' : ', and they look at it before the rest of the family does.');
  if (s.selfContributions === 'publish-then-review') return s.state === 'details' ? 'Your name is on your page at once, for the whole family, and so is what you add in the next steps.' : 'What you add shows to the family straight away, your pictures too. It is kept in the change log.';
  if (s.state === 'details') return 'Your name is on your page at once, for the whole family. What you add in the next steps is seen by you and the administrators first.';
  return 'What you add is visible to you and the administrators at once, and to the rest of the family after an administrator approves it.';
}
/* whose page is theirs; everything else can wait */
function welcomeHtml(p: SetupPersonCard): string {
  const id = st.user && st.user.personId;
  return '<section class="panel setup-hello" id="su-hello" aria-label="Who you are here"><p>In the family tree you are <b>' + esc(p.name) + '</b>. ' + (id ? '<a href="#p-' + esc(id) + '">Your own page</a> is there already.' : '') + '</p>' +
    '<div class="actions"><a class="btn quiet" href="#home">Look around first</a><button type="button" class="linkish" id="su-notme">This is not me</button></div>' +
    '<p class="note">Or tell the family a little about yourself now. Each step can be skipped, and you can come back to them from your own menu.</p>' + u.formTop() + '</section>';
}
/* the link goes, an administrator is told, and they are asked who they are: from "Is this you?" or from the welcome */
function askNotMe(name: string): Promise<boolean> {
  return u.ask({ title: 'This is not you?', body: '<p>The link between your account and <b>' + esc(name) + '</b> is removed, and an administrator is told. You cannot put it back yourself: only an administrator can link your account to this person again.</p><p>Next you are asked who you are.</p>', ok: 'No, this is not me', cancel: 'Go back', danger: true });
}
function undone(n: number, s: SetupStatus): void {
  /* the account is tied to nobody now: read it again before going on */
  st.flash = 'The link has been removed and an administrator has been told.';
  A.settle().then(() => { if (A.current(n)) apply(n, s, true); }, () => { if (A.current(n)) apply(n, s, true); });
}
function notMe(n: number, name: string, btn: HTMLElement, box: HTMLElement): void {
  askNotMe(name).then((sure) => {
    if (!sure || !A.current(n)) return;
    u.busy(btn, true, 'One moment…');
    setupApi.confirm(false).then((s) => { if (A.current(n)) undone(n, s); }, (e: StoreError) => { u.busy(btn, false); failed(box, e); });
  });
}
/* one line on where their word about who they are stands */
function whoWaits(s: SetupStatus): string {
  const r = s.identity.request, d = r && r.details;
  return r && r.kind === 'claim' ? 'An administrator checks that you are ' + esc(d && d.name ? d.name : 'the person you chose') + ', usually within a day.' : 'An administrator has to add you to the family tree before the family record opens, usually within a day.';
}
function shell(n: number, s: SetupStatus): HTMLElement {
  const me = st.user, gate = A.gated(), on = goesOn(s), ready = on && s.state === 'done' && !reopened && !asksHow(s), one = alone(s), first = !s.settled && s.identity.addSelf === 'first', hello = s.settled && s.identity.welcome ? s.identity.person : undefined;
  u.show('<div class="wrap narrow setup' + (one ? ' setup-one' : '') + '"><div class="page-h"><h1>' + (one ? 'One question for you' : hello ? 'Welcome, ' + esc(hello.name.split(' ')[0]) : s.settled || (on && !ready) ? 'Tell the family about yourself' : ready ? 'Thank you' : first ? 'Start your family tree' : 'Welcome') + '</h1><p>' +
    (one ? 'Since you set up your account, one question has been added. Answer it once and you will not be asked again.' :
      hello ? 'You are in. This is ' + esc(u.siteTitle()) + ', and you are part of it.' :
      s.settled ? (me && me.linkStatus === 'pending' ? 'You are in: the family record is open to you. An administrator has been told who you are, and puts it right if it is wrong. ' : '') + 'A few short steps about you. Each one can be skipped, and you can come back to any of them later from your account page.' :
      ready ? 'You have done your part, and all of it is saved.' :
      on ? whoWaits(s) + ' Meanwhile, carry on: a few short steps about you. Each one can be skipped.' :
      first ? 'There is nobody in it yet, so it starts with you. Add yourself, and the tree grows from there: your parents and theirs, your partner, your children.' :
      'Before the family record opens, one thing has to be settled: who you are in the family tree. It takes a minute.') + '</p></div>' +
    (hello ? welcomeHtml(hello) : '') +
    (one ? '' : stepList(s)) +
    (on && !ready && s.identity.mayJoin ? '<p class="setup-instead"><b>Do you know a relative who is in the family tree?</b> <button type="button" class="linkish" id="su-instead">Add yourself through them</button>, and the family record opens at once.</p>' : '') +
    ((s.settled || on) && s.state !== 'research' && !ready ? '<p class="setup-vis" id="setup-vis">' + esc(visibility(s)) + '</p>' : '') +
    '<div id="setup-body"></div>' +
    (gate ? '<div class="setup-foot">' + (first ? '<p class="note">Setting this up for somebody else? Add them on <a href="#admin-people">the admin pages</a>, then invite them.</p>' : me && me.isAdmin ? '<p class="note">You are an administrator: <a href="#admin">the admin pages</a> are open to you already, for example to link your own account on the Users page.</p>' : '') +
      '<p class="note">Signed in as <b>' + esc(me ? me.email : '') + '</b>.' + (first ? '' : on ? (s.identity.request?.kind === 'claim' ? ' The family record opens as soon as an administrator has confirmed who you are.' : ' The family record opens as soon as an administrator has added you to the tree. Everything you enter is kept.') : ' The family record opens once this step is settled.') + '</p><button type="button" class="btn quiet small" id="setup-out">Sign out</button> <button type="button" class="btn quiet small" id="setup-out-all">Sign out everywhere</button></div>' :
      one || hello ? '' : '<p class="note setup-later"><a href="#home">Leave the rest for later</a> and open the family record. You can pick this up again from your own menu (under your name, at the top right): “Finish setting up”.</p>') +
    '</div>');
  const out = u.$('setup-out'); if (out) out.addEventListener('click', () => { A.signOut(); });
  const all = u.$('setup-out-all'); if (all) signOutSelf(all);
  const instead = u.$('su-instead'); if (instead) instead.addEventListener('click', () => { join(n, u.el('setup-body'), () => { draw(n, s, true); }, 'Go on as before', true); focusHead(true); });
  if (hello) u.el('su-notme').addEventListener('click', () => { notMe(n, hello.name, u.el('su-notme'), u.el('su-hello')); });
  return u.el('setup-body');
}
/* after an action the new step's heading takes the focus, and the page is read from its top (where it says how far they are; scrolled
   to the heading alone, the bar at the top would cover it); on arrival the router has focused the page */
function focusHead(moved: boolean): void {
  const h = u.main.querySelector<HTMLElement>('.setup-q');
  if (!moved || !h) return;
  h.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}
/* `at`: the page the words are about; they go when another page is opened, or after a few seconds */
function toast(text: string, at: string): void {
  const old = u.$('setup-toast'); if (old) old.remove();
  const t = document.createElement('p');
  t.id = 'setup-toast'; t.className = 'flash setup-toast'; t.setAttribute('role', 'status'); t.textContent = text;
  document.body.appendChild(t);
  const gone = (): void => { t.remove(); off(); };
  function left(): void { if (nav.route() !== at) gone(); }
  const off = nav.onChange(left);
  setTimeout(gone, 9000);
}

/* ---------- reading the status and acting on it ---------- */
v.setup = (n) => {
  u.title(TITLE);
  u.show('');
  read(n, false, (p) => u.whileLoading(u.main, 'One moment…', p));
};
/* `wait` shows the indicator while the status is read (only on arrival: a later read keeps the page as it is) */
function read(n: number, moved: boolean, wait: (p: Promise<SetupStatus>) => Promise<SetupStatus> = (p) => p): void {
  wait(setupApi.status()).then((s) => { if (A.current(n)) apply(n, s, moved); }, (e: StoreError) => { if (A.current(n) && e.code !== 'signin') u.problem(TITLE, e, () => { v.setup(n); }); });
}
/* `s` is the newest answer of the API. When it disagrees with what the app knows of the account (identity was
   settled just now, or by an administrator meanwhile, or is no longer), the account is read again first: that
   opens the record, or closes it. */
function apply(n: number, s: SetupStatus, moved: boolean): void {
  const me = st.user;
  if (!me) return;
  /* an administrator linked the account (in answer to a request, or on their Accounts page) or took the link
     away while this page was open: what the app holds of the account is stale too */
  const linkMoved = !s.settled && (s.identity.mode === 'confirm' ? me.unlinked === true : s.identity.mode === 'find' && me.unlinked !== true);
  const then = (p: Promise<unknown>): void => { p.then(() => { if (A.current(n)) draw(n, s, moved); }, (e: StoreError) => { if (A.current(n) && e.code !== 'signin') u.problem(TITLE, e, () => { v.setup(n); }); }); };
  if (s.settled !== (me.settled !== false) || (s.settled && !st.loaded) || linkMoved) then(A.settle()); else draw(n, s, moved);
}
function draw(n: number, s: SetupStatus, moved: boolean): void {
  if (st.user && st.user.setup !== s.state) { st.user = Object.assign({}, st.user, { setup: s.state }); A.drawHeader(); }
  if (over(s)) { finish(); return; }
  /* "Skip for now" holds only while the account is tied to nobody */
  if (s.settled || s.identity.mode !== 'find') setupSkip.clear();
  else if (st.user && setupSkip.has(st.user.sub)) {
    /* an administrator opening this page on purpose (from their menu) gets the form; the router lands them on the admin pages */
    if (!st.user.isAdmin) { holdStep(moved); return; }
  }
  walked = true; lone = alone(s);
  const on = goesOn(s);
  if (!on) { reopened = null; tellLater = false; }
  kept = s.identity.mode === 'find' ? addedText(s.identity.added) : '';
  const asks = asksHow(s);
  mayJoin = s.identity.mayJoin === true;
  if (asks) reopened = null;
  const box = shell(n, s), step = reopened || laterStep(s);
  if (asks) requestStep(n, box, undefined, false, s.identity.request?.details);
  else if ((s.settled || on) && !reopened && s.state === 'research') researchStep(n, box, s.root === true);
  else if ((s.settled || on) && step) later(n, reopened ? { ...s, state: step } : s, step, box);
  else if (s.identity.mode === 'confirm' && s.identity.person) confirmStep(n, box, s.identity.person);
  else if (s.identity.mode === 'find' && (s.identity.addSelf === 'first' || (s.identity.addSelf && s.identity.askOnly))) addStep(n, box, s.identity.addSelf === 'first', null);
  else if (s.identity.mode === 'find') { mayAdd = !!s.identity.addSelf; if (s.identity.askOnly) requestStep(n, box, s.identity.lastRequest, true); else findStep(n, box, s.identity.lastRequest); }
  else waitingStep(n, box, s);
  focusHead(moved);
}
/* the setup is over: the record, at the member's own page */
function finish(): void {
  const told = walked, one = lone; walked = false; lone = false; typed = null;
  const open = (): void => {
    const id = st.user && st.user.personId;
    /* the page the member was heading for when they signed in (their session had run out at it, say) comes first;
       else the research question asked on its own goes back to the record's front page, and the whole setup to
       the member's own page */
    const next = A.takeNext(), mine = !one && id && st.P[id] && Number(st.meta.people) !== 1 ? 'p-' + id : 'home', to = next || mine;
    if (told) toast(one ? 'Thank you. You can change your answer at any time on your account page.' : to === 'home' || to !== mine ? 'You are all set up.' : 'You are all set up. This is your own page in the family record.', to);
    nav.go(to, { replace: true });
  };
  /* an MCP client's connection request may have been waiting for this account to be allowed in */
  if (told) A.resumeOAuth().then((leaving) => { if (!leaving) open(); }, open); else open();
}
/* an answer to an action in place: the session ending is the router's to show */
function failed(form: ParentNode, e: StoreError, where?: string): void {
  if (e.code === 'signin') return;
  u.showErrors(form, [{ id: where || '', msg: e.message || 'Something went wrong. Try again.' }]);
}

/* ---------- the later steps: details, picture, life (story.ts) ---------- */
function later(n: number, s: SetupStatus, step: SetupLaterStep, box: HTMLElement): void {
  const view = stepsView();
  box.innerHTML = '<div id="' + SETUP_STEP_BOX + '" aria-describedby="setup-vis"></div>';
  if (view) { view(n, s, () => { reopened = null; if (A.current(n)) read(n, true); }); return; }
  /* the module that draws these steps is not part of this build: the step can still be passed */
  u.el(SETUP_STEP_BOX).innerHTML = '<section class="panel"><h2 class="setup-q" tabindex="-1">' + esc(STEP_LABEL[step]) + '</h2><div id="su-form">' + u.formTop() + '</div>' +
    '<p>This step cannot be shown here at the moment. You can skip it now and add to it later from your account page.</p>' +
    '<div class="actions"><button type="button" class="btn" id="su-skip">Skip this step</button></div></section>';
  const btn = u.el('su-skip');
  btn.addEventListener('click', () => {
    u.busy(btn, true, 'One moment…');
    setupApi.step(step, 'skip').then((next) => { reopened = null; if (A.current(n)) apply(n, next, true); }, (e: StoreError) => { u.busy(btn, false); failed(u.el('su-form'), e); });
  });
}

/* ---------- research: "May relatives research your branch of the family?" ---------- */
/* Two equal answers, neither chosen beforehand; either is recorded and the setup moves on. Yes switches research consent
   on exactly as the account page's switch does; Not now leaves it off. Neither is asked again. */
/* `root`: the tree is built around them, so their ancestors are open already, and the question is about the rest */
function researchStep(n: number, box: HTMLElement, root: boolean): void {
  const me = st.user, pending = !!me && (me.linkStatus === 'pending' || A.gated());
  box.innerHTML = '<section class="panel setup-research" role="group" aria-labelledby="su-h" aria-describedby="su-r-what">' +
    '<h2 id="su-h" class="setup-q" tabindex="-1">May relatives research your branch of the family?</h2>' +
    '<div id="su-r-what"><p>' + (root ? 'The tree is built around you, so relatives who have signed in, and the AI assistants they connect, can already look for more about your ancestors. If you say yes, they may do the same about you and your descendants, and send in what they find.' :
      'If you say yes, other relatives who have signed in, and the AI assistants they connect, may look for more about you, your ancestors and your descendants, and send in what they find.') + '</p>' +
    '<p>Nothing they send is added to the family record until an administrator has checked it. You can change your mind at any time on your account page.</p>' +
    (pending ? '<p class="note">An administrator still has to confirm your place in the tree. If you say yes, your branch opens once they have.</p>' : '') + '</div>' +
    '<div id="su-form">' + u.formTop() + '</div>' +
    '<div class="actions setup-choice"><button type="button" class="btn" id="su-r-yes">Yes, that is fine</button><button type="button" class="btn" id="su-r-no">Not now</button></div></section>';
  const form = u.el('su-form'), yes = u.el('su-r-yes', HTMLButtonElement), no = u.el('su-r-no', HTMLButtonElement);
  function answer(btn: HTMLButtonElement, other: HTMLButtonElement, consent: boolean): void {
    u.busy(btn, true, 'Saving…'); other.disabled = true;
    setupApi.research(consent).then((s) => {
      if (!A.current(n)) return;
      /* consent and the setup's step are on the account: read it again, so that the header and the account page agree */
      A.settle().then(() => { if (A.current(n)) apply(n, s, true); }, () => { if (A.current(n)) apply(n, s, true); });
    }, (e: StoreError) => {
      u.busy(btn, false); other.disabled = false;
      if (e.code === 'identity_required' || e.code === 'unlinked') { read(n, true); return; }
      failed(form, e);
    });
  }
  yes.addEventListener('click', () => { answer(yes, no, true); });
  no.addEventListener('click', () => { answer(no, yes, false); });
}

/* ---------- identity: "Is this you?" ---------- */
function born(c: SetupPersonCard): string { return c.birthYear ? 'born ' + c.birthYear : 'year of birth not on record'; }
function andList(names: string[]): string { return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]; }
function confirmStep(n: number, box: HTMLElement, person: SetupPersonCard): void {
  box.innerHTML = '<section class="panel" aria-labelledby="su-h"><h2 id="su-h" class="setup-q" tabindex="-1">Is this you?</h2>' +
    '<p>An administrator has tied your account to this person in the family tree. Check that it is you: the family record opens once you have answered.</p>' +
    '<div id="su-form">' + u.formTop() + '</div>' + personCard(person) +
    '<div class="actions"><button type="button" class="btn" id="su-yes">Yes, this is me</button><button type="button" class="btn quiet" id="su-no">No, this is not me</button></div>' +
    '<p class="hint" id="su-no-hint">If you answer No, the link between your account and this person is removed and an administrator is told. You are then asked who you are.</p></section>';
  const form = u.el('su-form'), yes = u.el('su-yes'), no = u.el('su-no');
  no.setAttribute('aria-describedby', 'su-no-hint');
  function answer(btn: HTMLElement, confirm: boolean): void {
    u.busy(btn, true, 'One moment…');
    setupApi.confirm(confirm).then((s) => {
      if (!A.current(n)) return;
      if (confirm) { apply(n, s, true); return; }
      undone(n, s);
    }, (e: StoreError) => {
      u.busy(btn, false);
      /* the link is gone already (an administrator removed it meanwhile): show where the account stands now */
      if (e.code === 'no_link') { read(n, true); return; }
      failed(form, e);
    });
  }
  yes.addEventListener('click', () => { answer(yes, true); });
  no.addEventListener('click', () => {
    askNotMe(person.name).then((sure) => { if (sure && A.current(n)) answer(no, false); });
  });
}

/* ---------- identity: "Who are you?" ---------- */
function attemptsLine(left: number): string {
  return left > 0 ? 'You can search ' + (left === 1 ? 'once more' : left + ' more times') + ' today.' : mayAdd ? 'That was the last search for today.' : 'That was the last search for today. If none of these is you, ' + (mayJoin ? 'add yourself through a relative' : 'tell the administrators who you are') + ', or try again tomorrow.';
}
/* a request an administrator turned down, with their note; `next` is what the member can do now */
/* (`fell`: nobody turned it down. The person they had chosen cannot be theirs any more, and they choose again) */
function declinedNote(last: SetupIdentityRequest | undefined, next: string): string {
  const d = last && last.details, keeps = kept ? '<p>What you have added about yourself is kept: ' + esc(kept) + '.</p>' : '';
  if (last && last.status === 'declined' && d && d.fell) return '<div class="admin-note setup-declined" role="status"><p><b>You said you are ' + esc(d.name) + '. ' + (d.fell === 'taken' ? 'That entry in the family tree has been linked to an account since' : 'That entry is not in the family tree any more') + ', so please look for yourself again.</b></p>' + keeps + '<p>If you do not find yourself, ' + (mayJoin ? 'you can add yourself to the tree' : 'tell the administrators who you are') + '.</p></div>';
  return last && last.status === 'declined' ? '<div class="admin-note setup-declined" role="status"><p><b>' + (last.kind === 'claim' ? 'An administrator could not confirm that you are ' + esc(last.details && last.details.name ? last.details.name : 'the person you chose') + ' (you chose them on ' + esc(u.date(last.created)) + ').' : 'An administrator declined the request you sent on ' + esc(u.date(last.created)) + '.') + '</b></p>' +
    (last.note ? '<p>Their note: ' + esc(last.note) + '</p>' : '<p>They left no note.</p>') + keeps + '<p>' + next + '</p></div>' : '';
}
function findStep(n: number, box: HTMLElement, last: SetupIdentityRequest | undefined): void {
  const me = st.user, flash = st.flash; st.flash = null;
  const mine = typed || { name: me ? (me.givenName + ' ' + me.familyName).trim() : '', birthSurname: me ? me.birthSurname : '', born: '', parentName: '' };
  box.innerHTML = '<section class="panel" aria-labelledby="su-h"><h2 id="su-h" class="setup-q" tabindex="-1">Who are you?</h2>' +
    (flash ? '<p class="flash" role="status">' + esc(flash) + '</p>' : '') +
    declinedNote(last, 'You can look for yourself again below, or <button type="button" class="linkish" id="su-again">send a new request</button>.') +
    '<p>Your account is not linked to anyone in the family tree yet. Give your name and when you were born, and we look for you in the record. You are shown at most three people, and only those who match both.</p>' +
    '<form id="f-find" class="form" novalidate>' + u.formTop() +
    field({ id: 'su-name', label: 'Your full name', required: true, autocomplete: 'name', value: mine.name, hint: 'A first name and a surname, as the family knows you.', attrs: ' maxlength="120"' }) +
    field({ id: 'su-birthname', label: 'Birth surname, if different', optional: true, autocomplete: 'off', value: mine.birthSurname, hint: 'The surname you were born with.', attrs: ' maxlength="80"' }) +
    dobField('su-born', 'When you were born', true, mine.born) +
    field({ id: 'su-parent', label: 'The name of one of your parents', optional: true, autocomplete: 'off', value: mine.parentName, hint: 'It helps when two people share a name.', attrs: ' maxlength="120"' }) +
    '<div class="actions"><button class="btn" type="submit" id="su-find">Look for me</button>' + skipButton() + '</div></form>' +
    '<div id="su-results" class="setup-results" aria-live="polite"></div></section>';
  const form = u.el('f-find', HTMLFormElement), results = u.el('su-results'), go = u.el('su-find', HTMLButtonElement);
  dobWire('su-born'); wireSkip(n, keep);
  const again = u.$('su-again'); if (again) again.addEventListener('click', () => { keep(); requestStep(n, box, last); focusHead(true); });
  function keep(): SetupSearch { typed = { name: val('su-name'), birthSurname: val('su-birthname'), born: dobText(dobRead('su-born')), parentName: val('su-parent') }; return typed; }
  /* the way on when nobody matches: a relative who is in the tree, or a note for the administrators; for one of them the form that adds them */
  const TELL = mayAdd || mayJoin ? 'Add me to the tree' : 'Tell the administrators who I am';
  function noneButton(label: string, first = mayAdd): string { return '<button type="button" class="btn' + (first ? '' : ' quiet') + '" id="su-none">' + esc(label) + '</button>'; }
  function wireNone(): void { const b = u.$('su-none'); if (b) b.addEventListener('click', () => { keep(); if (mayAdd) addStep(n, box, false, last); else if (mayJoin) join(n, box, () => { findStep(n, box, last); }, 'Back to the search', false, last); else requestStep(n, box, last); focusHead(true); }); }
  function show(list: SetupCandidate[], left: number): void {
    results.innerHTML = (list.length ?
      '<h3 class="h3" id="su-res-h" tabindex="-1">Is one of these you?</h3><ul class="setup-cands">' + list.map((c, i) => '<li>' + personCard(c, '<button type="button" class="btn" data-claim="' + i + '" aria-label="This is me: ' + esc(c.name) + ', ' + esc(born(c)) + '">This is me</button>') + '</li>').join('') + '</ul>' +
      '<div class="actions">' + noneButton(mayAdd ? 'None of these: add me to the tree' : 'None of these is me') + '</div>' :
      '<h3 class="h3" id="su-res-h" tabindex="-1">Nobody matches</h3><p>Nobody in the record matches that name and year of birth. Check the spelling of your first name and surname and the year, try the surname you were born with, or ' + (mayAdd || mayJoin ? 'add yourself to the tree' : 'tell the administrators who you are: they can find your entry or add you') + '.</p>' +
      '<div class="actions">' + noneButton(TELL, mayAdd || mayJoin) + '</div>') +
      '<p class="note" id="su-left">' + esc(attemptsLine(left)) + '</p>';
    if (left <= 0) go.disabled = true;
    wireNone();
    results.querySelectorAll<HTMLButtonElement>('[data-claim]').forEach((b) => {
      b.addEventListener('click', () => { const c = list[Number(b.dataset.claim)]; if (c) claim(c, b); });
    });
    u.el('su-res-h').focus();
  }
  /* the candidates' handles work once, right or wrong: after a refusal a new search is needed */
  function refused(msg: string): void {
    results.innerHTML = '<div class="form-err" role="alert" tabindex="-1" id="su-refused"><p><b>' + esc(msg) + '</b></p></div><div class="actions">' + noneButton(TELL) + '</div>';
    wireNone();
    u.el('su-refused').focus();
  }
  const claim = (c: SetupCandidate, btn: HTMLButtonElement): void => { sayMe(n, c, btn, refused); };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = keep(), errs: FormError[] = [];
    if (f.name.split(/\s+/).filter((w) => w.length > 1).length < 2) errs.push({ id: 'su-name', msg: f.name ? 'Give your full name: a first name and a surname.' : 'Enter your full name.' });
    const y = val('su-born'), yp = bornProblem(y);
    if (yp) errs.push({ id: 'su-born', msg: yp });
    if (u.showErrors(form, errs)) return;
    const body: SetupSearch = { name: f.name, born: f.born };
    if (f.birthSurname) body.birthSurname = f.birthSurname;
    if (f.parentName) body.parentName = f.parentName;
    u.busy(go, true, 'Looking…'); results.innerHTML = '';
    setupApi.search(body).then((r) => {
      if (!A.current(n)) return;
      u.busy(go, false);
      show(r.candidates || [], Number(r.attemptsLeft) || 0);
    }, (err: StoreError) => {
      if (err.code === 'signin' || !A.current(n)) return;
      u.busy(go, false);
      /* (ask_administrator: an administrator decided about this account while the page was open) */
      if (err.code === 'already_linked' || err.code === 'ask_administrator') { read(n, true); return; }
      if (err.code === 'too_many_attempts') {
        go.disabled = true;
        u.showErrors(form, [{ id: '', msg: 'That is enough searches for today. ' + (mayAdd || mayJoin ? 'Add yourself to the tree (below)' : 'Tell the administrators who you are (below) and they will link your account') + ', or try again tomorrow.' }]);
        results.innerHTML = '<div class="actions">' + noneButton(TELL, mayAdd || mayJoin) + '</div>';
        wireNone();
        return;
      }
      if (err.code === 'invalid_input') { u.showErrors(form, [{ id: /birth|year/i.test(err.message) ? 'su-born' : 'su-name', msg: err.message || 'Give your full name and the year you were born.' }]); return; }
      failed(form, err);
    });
  });
}

/* "This is me", asked once more and said: they are in as that person. `refused`: what to say where it was not to be */
function sayMe(n: number, c: SetupCandidate, btn: HTMLButtonElement, refused: (msg: string) => void): void {
  u.ask({ title: 'You are ' + c.name + '?', body: '<p>You are saying that you are <b>' + esc(c.name) + '</b>, ' + esc(born(c)) + '. The family record opens for you at once. An administrator is told, and puts it right if it is wrong.</p><p>Your page takes the name and the date of birth you gave, where it says something else or nothing.</p>', ok: 'Yes, this is me', cancel: 'Go back' }).then((sure) => {
    if (!sure || !A.current(n)) return;
    u.busy(btn, true, 'One moment…');
    setupApi.claim(c.ref).then((s) => { if (A.current(n)) apply(n, s, true); }, (e: StoreError) => {
      if (e.code === 'signin' || !A.current(n)) return;
      if (e.code === 'already_linked') { read(n, true); return; }
      refused(e.code === 'person_taken' ? 'That person is already linked to an account. If it is you, ask an administrator to put it right; if it is not, search again or tell the administrators who you are.' :
        e.code === 'invalid_choice' ? 'That choice has run out: the people a search shows can be chosen for 15 minutes, and once. Search again.' : (e.message || 'That did not work. Search again.'));
    });
  });
}

/* ---------- identity: an administrator who is not in the tree adds themselves ---------- */
/* `first`: there is nobody in the record yet, and this is the first page of a new site. The person is made, tied to the
   account and settled in one step; the next step of the setup follows. */
function addStep(n: number, box: HTMLElement, first: boolean, last: SetupIdentityRequest | null | undefined): void {
  const me = st.user, t = typed || { name: me ? (me.givenName + ' ' + me.familyName).trim() : '', birthSurname: me ? me.birthSurname : '', born: '', parentName: '' };
  box.innerHTML = '<section class="panel" aria-labelledby="su-h"><h2 id="su-h" class="setup-q" tabindex="-1">' + (first ? 'Add yourself' : 'Add yourself to the tree') + '</h2>' +
    '<p>' + (first ? 'You are the first person in the tree. Everything here can be corrected later on your own page.' : 'For an administrator who is not in the tree yet. You can tie yourself to your parents and the rest of the family on your own page afterwards.') + '</p>' +
    '<form id="f-add" class="form" novalidate>' + u.formTop() +
    field({ id: 'su-a-name', label: 'Your full name', required: true, autocomplete: 'name', value: t.name, hint: 'A first name and a surname, as the family knows you.', attrs: ' maxlength="120"' }) +
    field({ id: 'su-a-birthname', label: 'Birth surname, if different', optional: true, autocomplete: 'off', value: t.birthSurname, hint: 'The surname you were born with.', attrs: ' maxlength="80"' }) +
    dobField('su-a-born', 'When you were born', false, t.born) +
    field({ id: 'su-a-sex', label: 'Sex', optional: true, options: SEXES, value: '', hint: 'So that the tree can say “daughter” or “son”.' }) +
    '<div class="actions"><button class="btn" type="submit" id="su-add">' + (first ? 'Start the tree' : 'Add me to the tree') + '</button>' + (last === null ? '' : '<button class="btn quiet" type="button" id="su-back">Back to the search</button>') + '</div></form></section>';
  const form = u.el('f-add', HTMLFormElement), go = u.el('su-add', HTMLButtonElement);
  dobWire('su-a-born');
  const back = u.$('su-back');
  if (back) back.addEventListener('click', () => { typed = { name: val('su-a-name'), birthSurname: val('su-a-birthname'), born: dobText(dobRead('su-a-born')), parentName: t.parentName }; findStep(n, box, last || undefined); focusHead(true); });
  const send = (body: SetupAddSelf): void => {
    /* nothing can be changed or pressed twice while it saves */
    u.busy(go, true, first ? 'Starting the tree…' : 'Adding you…'); form.inert = true;
    const again = (): void => { u.busy(go, false); form.inert = false; };
    setupApi.addSelf(body).then((s) => { if (A.current(n)) { typed = null; apply(n, s, true); } }, (e: StoreError) => {
      if (e.code === 'signin' || !A.current(n)) return;
      again();
      if (e.code === 'already_linked') { read(n, true); return; }
      if (e.code === 'namesake_exists') {
        u.ask({ title: 'Is that somebody else?', body: '<p>There is a <b>' + esc(body.name) + '</b> in the record already. If that is you, go back and link your account to them on the <b>Accounts</b> page of the admin pages instead.</p>', ok: 'That is somebody else: add me', cancel: 'Go back' })
          .then((yes) => { if (yes && A.current(n)) send({ ...body, allowDuplicate: true }); });
        return;
      }
      failed(form, e, e.code === 'invalid_input' ? (/birth|year/i.test(e.message) ? 'su-a-born' : 'su-a-name') : '');
    });
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = val('su-a-name'), errs: FormError[] = [], dob = dobRead('su-a-born'), body: SetupAddSelf = { name };
    if (name.split(/\s+/).filter((w) => w.length > 1).length < 2) errs.push({ id: 'su-a-name', msg: name ? 'Give your full name: a first name and a surname.' : 'Enter your full name.' });
    else if (/[<>]/.test(name + val('su-a-birthname'))) errs.push({ id: 'su-a-name', msg: 'A name cannot contain < or >.' });
    if ((dob.year || dob.month) && bornProblem(dob.year)) errs.push({ id: 'su-a-born', msg: dob.year ? bornProblem(dob.year) : 'Add the year you were born, or leave the month empty.' });
    if (u.showErrors(form, errs)) return;
    if (val('su-a-birthname')) body.birthSurname = val('su-a-birthname');
    if (dob.year) body.born = dobText(dob);
    if (val('su-a-sex')) body.sex = val('su-a-sex');
    send(body);
  });
}

/* ---------- identity: nobody matched, and they know a relative who is in the tree (setup-join.ts) ---------- */
/* `waits`: they have sent the note for the administrators already, and go back to where it is; there is nothing to skip */
function join(n: number, box: HTMLElement, back: () => void, backLabel: string, waits: boolean, last?: SetupIdentityRequest): void {
  const me = st.user, t = typed || { name: me ? (me.givenName + ' ' + me.familyName).trim() : '', birthSurname: me ? me.birthSurname : '', born: '' };
  joinSteps({
    box, backLabel, bornProblem,
    me: { name: t.name, birthSurname: t.birthSurname || '', born: t.born },
    current: () => A.current(n),
    tell: () => { if (waits) back(); else requestStep(n, box, last); focusHead(true); },
    back: () => { back(); focusHead(true); },
    skip: waits ? '' : skipButton(), wireSkip: () => { if (!waits) wireSkip(n, () => { /* what was typed of themselves is kept by the search */ }); },
    apply: (s) => { typed = null; apply(n, s, true); }, read: () => { read(n, true); }, focus: () => { focusHead(true); },
    claim: (c, btn, refused) => { sayMe(n, c, btn, refused); },
  });
}

/* ---------- identity: nobody matched, a note for the administrators ---------- */
/* `only`: this account has no search to go back to (an administrator decided about it: `askOnly`) */
/* `sent`: they had said they were somebody in the tree, and are not. Their request waits already, with what is known of them; what it
   lacks is how they are related. All they have added stays, and this can wait too */
function requestStep(n: number, box: HTMLElement, last: SetupIdentityRequest | undefined, only = false, sent?: SetupRequestDetails): void {
  const t = sent ? { name: sent.name, birthSurname: sent.birthSurname, born: sent.born, parentName: sent.parents } : typed || { name: '', birthSurname: '', born: '', parentName: '' };
  const other = sent && sent.notThem;
  box.innerHTML = '<section class="panel" aria-labelledby="su-h"><h2 id="su-h" class="setup-q" tabindex="-1">' + (sent ? 'How are you related to the family?' : 'Tell the administrators who you are') + '</h2>' +
    (sent ? (other && other.added ? '<p>An administrator had a look, and could not place you in the family tree as ' + esc(relationWords(other.added.relation, other.added.relative)) + '. So the entry you had made for yourself has been taken off the tree again.' + (other.note ? ' They wrote: “' + esc(other.note) + '”' : '') + '</p>' : other ? '<p>An administrator had a look: the <b>' + esc(other.name) + '</b> in the family tree is somebody else, so your account was not matched with that entry.' + (other.note ? ' They wrote: “' + esc(other.note) + '”' : '') + '</p>' : '') +
      '<p>Nothing is lost. What you have added is kept, and you can go on adding to it. Say how you are related, so that an administrator can add you to the tree in the right place. Only the administrators see it.</p>' :
    (only ? declinedNote(last, 'You can send them a new request below.') + '<p>Your account is not linked to anyone in the family tree. Only an administrator can link it.</p>' : '') +
    '<p>An administrator has to add you to the family tree, or find you in it, before the family record opens. Say enough for them to place you; only the administrators see it. You can go on setting up your account meanwhile, and everything you enter is kept.</p>') +
    '<form id="f-req" class="form" novalidate>' + u.formTop() +
    field({ id: 'su-r-name', label: 'Your full name', required: true, autocomplete: 'name', value: t.name, attrs: ' maxlength="120"' }) +
    field({ id: 'su-r-relation', label: 'How you are related to the family', required: true, textarea: true, rows: 3, hint: 'For example whose child or grandchild you are, or who you are married to.', attrs: ' maxlength="1000"' }) +
    field({ id: 'su-r-birthname', label: 'Birth surname, if different', optional: true, autocomplete: 'off', value: t.birthSurname, attrs: ' maxlength="80"' }) +
    dobField('su-r-born', 'When you were born', false, t.born) +
    field({ id: 'su-r-parents', label: 'Your parents’ names', optional: true, autocomplete: 'off', value: t.parentName, attrs: ' maxlength="300"' }) +
    field({ id: 'su-r-spouse', label: 'Your husband’s, wife’s or partner’s name', optional: true, autocomplete: 'off', value: sent ? sent.spouse : '', attrs: ' maxlength="200"' }) +
    '<div class="actions"><button class="btn" type="submit" id="su-send">Send to the administrators</button>' + (sent ? '<button class="btn quiet" type="button" id="su-later">I will say this later</button>' : only ? '' : '<button class="btn quiet" type="button" id="su-back">Back to the search</button>') + (sent ? '' : skipButton()) + '</div></form></section>';
  const form = u.el('f-req', HTMLFormElement);
  /* what is typed here is kept too, for "Back to the search" and for coming back after "Skip for now" */
  const keep = (): void => { typed = { name: val('su-r-name'), birthSurname: val('su-r-birthname'), born: dobText(dobRead('su-r-born')), parentName: val('su-r-parents') }; };
  dobWire('su-r-born');
  if (sent) { if (sent.relation) u.el('su-r-relation', HTMLTextAreaElement).value = sent.relation; u.el('su-later').addEventListener('click', () => { tellLater = true; read(n, true); }); }
  else wireSkip(n, keep);
  if (!only && !sent) u.el('su-back').addEventListener('click', () => { keep(); findStep(n, box, last); focusHead(true); });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const body: SetupPersonRequest = { name: val('su-r-name'), relation: val('su-r-relation') }, errs: FormError[] = [];
    if (body.name.length < 3) errs.push({ id: 'su-r-name', msg: 'Enter your full name.' });
    else if (/[<>]/.test(body.name + val('su-r-birthname'))) errs.push({ id: 'su-r-name', msg: 'A name cannot contain < or >.' });
    if (body.relation.length < 3) errs.push({ id: 'su-r-relation', msg: 'Say how you are related to the family: whose child you are, or who you are married to.' });
    const dob = dobRead('su-r-born');
    if ((dob.year || dob.month) && bornProblem(dob.year)) errs.push({ id: 'su-r-born', msg: dob.year ? bornProblem(dob.year) : 'Add the year you were born, or leave the month empty.' });
    if (u.showErrors(form, errs)) return;
    const more: [keyof SetupPersonRequest, string][] = [['birthSurname', val('su-r-birthname')], ['born', dob.year ? dobText(dob) : ''], ['parents', val('su-r-parents')], ['spouse', val('su-r-spouse')]];
    more.forEach(([k, x]) => { if (x) body[k] = x; });
    const btn = u.el('su-send'); u.busy(btn, true, 'Sending…');
    setupApi.request(body).then((s) => {
      if (A.current(n)) apply(n, s, true);
    }, (err: StoreError) => {
      if (err.code === 'signin' || !A.current(n)) return;
      u.busy(btn, false);
      /* a request is waiting already, or the account was linked meanwhile: show where it stands */
      if (err.code === 'already_requested' || err.code === 'already_linked') { read(n, true); return; }
      failed(form, err);
    });
  });
}

/* ---------- identity: "Skip for now" ---------- */
function skipButton(): string { return '<button class="btn quiet" type="button" id="su-skip-who">Skip for now</button>'; }
/* `keep` saves what was typed, for when the member comes back to the form */
function wireSkip(n: number, keep: () => void): void {
  u.el('su-skip-who').addEventListener('click', () => {
    const me = st.user;
    if (!me || !A.current(n)) return;
    keep(); setupSkip.set(me.sub);
    if (me.isAdmin) nav.go('admin'); else holdStep(true);
  });
}
/* A member who skipped: signed in, nothing of the record shown, and nothing asked of the API. */
function holdStep(moved: boolean): void {
  const me = st.user;
  u.show('<div class="wrap narrow setup"><section class="panel setup-hold" aria-labelledby="su-h"><h1 id="su-h" class="setup-q" tabindex="-1">You are signed in</h1>' +
    '<p>The family record opens once your account is linked to your place in the family tree.</p>' +
    '<p>An administrator can do that for you: ask the person who invited you. Or look for yourself in the tree whenever you are ready.</p>' +
    '<p class="note">Signed in as <b>' + esc(me ? me.email : '') + '</b>.</p>' +
    '<div class="actions"><button type="button" class="btn" id="su-hold-find">Find myself now</button><button type="button" class="btn quiet" id="su-hold-out">Sign out</button></div></section></div>');
  u.el('su-hold-find').addEventListener('click', () => { setupSkip.clear(); A.route(); });
  u.el('su-hold-out').addEventListener('click', () => { A.signOut(); });
  focusHead(moved);
}

/* ---------- identity: waiting for an administrator ---------- */
function waitingStep(n: number, box: HTMLElement, s: SetupStatus): void {
  const request = s.identity.request, d = request && request.details, sent = d ? sentRows(d) : [], added = addedText(s.identity.added);
  const saved = '<p>' + (added ? 'Everything you added is saved: <b>' + esc(added) + '</b>. ' : '') + 'You can add more while you wait, and change what is there.</p>' +
    '<div class="actions setup-more"><button type="button" class="btn" data-open="life">Add to my life</button><button type="button" class="btn quiet" data-open="picture">My picture</button><button type="button" class="btn quiet" data-open="details">My details</button></div>';
  box.innerHTML = '<section class="panel" aria-labelledby="su-h">' + (request && request.kind === 'claim' ?
    /* somebody an administrator has said no to before, who picked themselves again: the same page on every return until it is decided */
    '<h2 id="su-h" class="setup-q" tabindex="-1">An administrator will confirm it is you</h2>' +
    '<p>You said you are <b>' + esc(d && d.name ? d.name : 'someone in the family tree') + '</b>' + (d && d.born ? ', born ' + esc(d.born) : '') + '. That is usually confirmed within a day. Nothing is emailed: come back and sign in, and the family record is open to you.</p>' + saved :
    request ?
    '<h2 id="su-h" class="setup-q" tabindex="-1">An administrator has to add you to the tree first</h2>' +
    '<p>' + (d && d.notThem ? (d.notThem.added ? 'You could not be placed as ' + esc(relationWords(d.notThem.added.relation, d.notThem.added.relative)) + ', so an administrator finds your place. ' : 'You were not matched with the <b>' + esc(d.notThem.name) + '</b> in the tree, so you will be added as yourself. ') : 'You told us who you are on <b>' + esc(u.date(request.created)) + '</b>, and nobody in the tree matched. ') + 'An administrator adds you, or finds you in it, usually within a day; the family record opens to you then. Nothing is emailed: come back and sign in to see. Everything you enter is kept.</p>' + saved +
    (s.identity.mayJoin ? '<p class="setup-instead"><b>Do you know a relative who is in the family tree?</b> <button type="button" class="linkish" id="su-instead-here">Add yourself through them</button>, and the family record opens at once.</p>' : '') +
    (d && d.notThem ? '<p><button type="button" class="linkish" id="su-tell">' + (d.relation ? 'Change what you wrote about how you are related' : 'Say how you are related to the family') + '</button></p>' : '') +
    (sent.length ? '<details class="setup-sent"><summary>What you sent</summary><dl class="facts small answers">' + sent.map((x) => '<dt>' + esc(x[0]) + '</dt><dd>' + esc(x[1]) + '</dd>').join('') + '</dl></details>' : '') :
    '<h2 id="su-h" class="setup-q" tabindex="-1">An administrator needs to finish this</h2>' +
    '<p>The link between your account and the family tree has to be put right by an administrator. Ask the person who invited you. There is nothing more you can do here for now.</p>') +
    '<div id="su-form">' + u.formTop() + '</div>' +
    '<div class="actions"><button type="button" class="btn quiet" id="su-check">Check again</button></div></section>';
  box.querySelectorAll<HTMLButtonElement>('[data-open]').forEach((b) => {
    b.addEventListener('click', () => { const x = b.dataset.open; if (x === 'life' || x === 'picture' || x === 'details') { reopened = x; draw(n, s, true); } });
  });
  const instead = u.$('su-instead-here');
  if (instead) instead.addEventListener('click', () => { join(n, box, () => { waitingStep(n, box, s); }, 'Back', true); focusHead(true); });
  const tell = u.$('su-tell');
  if (tell) tell.addEventListener('click', () => { requestStep(n, box, undefined, false, d); focusHead(true); });
  const btn = u.el('su-check');
  btn.addEventListener('click', () => {
    u.busy(btn, true, 'Checking…');
    setupApi.status().then((now) => {
      if (!A.current(n)) return;
      if (!now.settled && now.identity.mode === 'waiting' && now.identity.request?.id === request?.id) { u.busy(btn, false); u.okMsg(u.el('su-form'), 'No answer yet. An administrator still has to look at it.'); return; }
      apply(n, now, true);
    }, (e: StoreError) => { u.busy(btn, false); failed(u.el('su-form'), e); });
  });
}

if (st.api) addRoute({ match: 'setup', view: v.setup, nav: 'setup', open: true });
