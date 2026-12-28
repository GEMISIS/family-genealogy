/* Router, header and start-up. Static mode: load the data files and route. Api mode: check the
   session, show the sign-in page if there is none, otherwise open the record and route: the record's description
   and its list of chapters first, and before each page the people it needs (people-cache.ts).

   The gate (api mode): `GET /api/me` says whether the account's identity is settled (`user.settled`: it is
   tied to a person and its member has answered "Is this you?" with yes). Until it is, the app asks the API
   for nothing but `/api/auth/*`, `/api/me` and `/api/setup*`, shows nothing but the first-sign-in setup
   (setup.ts, the one route registered `open`), and every other hash goes to `#setup`: the record is not
   loaded, the header has no navigation and no "find a person" box. An administrator in that state also gets
   the admin pages (`/api/admin/*` is open to them), still without the record. */
import './ui.ts';
import { A, FH, st, u, v, routes } from './core.ts';
import type { RouteDef } from './core.ts';
import { store } from './store.ts';
import { MISSING, nav } from './nav.ts';
import { SUGGEST_TABS } from './nav-core.ts';
import { drawWhen } from './page-turn.ts';
import { before, forgetEveryone, held, metaLoaded, needsEveryone } from './people-cache.ts';
import { wipe } from './kept-keys.ts';
import { setupSkip } from './setup-api.ts'; /* and what `User` says about the setup (settled, setup, unlinked) */
import type { Meta, StoreError, Story, User } from './types.ts';

declare module './core.ts' {
  interface State {
    /** the record is open: its description (meta) and the list of chapters are here, and people can be asked for */
    loaded?: boolean;
  }

  interface App {
    /** true while n is still the page being shown: a view that waited for data checks it before drawing */
    current(n: number): boolean;
    drawHeader(): void;
    route(): void;
    /** The record changed on the server: its description and chapters are read again, and everyone too when the page
        showing needs them. Whoever else is held is asked for again at the next `A.need`: a page that is not whole
        and draws itself again after this asks first. */
    reloadIndex(): Promise<void>;
    /** A session exists (the API said so, with the user): open the setup or the record. `fresh`: straight
        from the sign-in pages, rather than a page load that found a session. */
    signedIn(user: User, fresh?: boolean): void;
    /** true while identity is not settled: nothing of the record may be asked for or shown */
    gated(): boolean;
    /** Reads the account again (`GET /api/me`) after the setup changed it, and applies the answer: the record
        is loaded once identity is settled (without replacing the page), and dropped if it no longer is. */
    settle(): Promise<void>;
    /** the page a signed-out visit was heading for (a route; '' when none), taken: setup.ts goes there when the setup is over */
    takeNext(): string;
    /** resolves true when the page is leaving for an OAuth request that was waiting for this sign-in */
    resumeOAuth(): Promise<boolean>;
    signOut(): void;
    /** The session has been ended: the sign-in page, as a new page, with `said` (one of the app's own sentences) above the form. */
    signedOut(said: string): void;
    /** Goes on with `go`, once a page with something unsaved has asked about it: set by the page that has (story-edit.ts). */
    leaving?(go: () => void): void;
  }
}

/* The pages a signed-out person may open. signin-password, signin-code and signin-setup are the later steps of signing in (account.ts); join, helped and address-back are the pages behind links the site emailed (invitation.ts, own-sign-in.ts) */
const PUBLIC = ['login', 'register', 'confirm', 'forgot', 'reset', 'signin-code', 'signin-setup', 'signin-password', 'join', 'helped', 'address-back'] as const;
type PublicPage = (typeof PUBLIC)[number];
function isPublic(h: string): h is PublicPage { return PUBLIC.some((p) => p === h); }
let seq = 0;
A.current = (n) => n === seq;
/* The gate. The API refuses an unsettled account everything but its own setup (403 identity_required or
   unlinked); the app does not ask in the first place. */
function gated(): boolean { return st.api && !!st.user && st.user.settled === false; }
A.gated = gated;
/* Straight after the first emailed code there is one question before everything else: how they want to sign in from now on
   (own-sign-in.ts). True when a visit to `h` leads there: always until the record is open, and later (a page that was asked
   for by its address opens as usual) at the next visit to Home. */
function choiceFirst(h: string): boolean {
  return st.api && !!st.user && st.user.choose === true && h !== 'second-step' && h !== 'authenticator' && h !== 'address-back' && (!st.loaded || !h || h === 'home' || h === 'setup' || isPublic(h));
}
/* the first-sign-in setup has steps left (identity, or the later ones a member may skip) */
/* an administrator tied to nobody who chose "Skip for now" on "Who are you?" (setup.ts): their landing page is the admin pages */
function adminSkipped(): boolean { return gated() && !!st.user && st.user.isAdmin && st.user.unlinked === true && setupSkip.has(st.user.sub); }
function setupPending(): boolean { return st.api && !!st.user && (st.user.settled === false || (!!st.user.setup && st.user.setup !== 'done')); }

/* ---------- header ---------- */
A.drawHeader = () => {
  /* the wordmark: the site's short name, whatever its shape (one name, two, a long title: the style sheet lets it wrap) */
  const mark = u.el('mark'), name = u.shortName();
  mark.innerHTML = '<span class="mark-t">' + u.esc(name) + '</span>';
  if (name !== u.siteTitle()) mark.setAttribute('aria-label', u.siteTitle() + ', home'); else mark.removeAttribute('aria-label');
  const signed = !st.api || !!st.user, asking = !!(st.user && st.user.choose) && !st.loaded, gate = gated() || asking, admin = !!(st.api && st.user && st.user.isAdmin) && !asking;
  document.body.classList.toggle('signed-out', !signed);
  /* before identity is settled: no way into the record from the header (no sections, no search). An
     administrator keeps their own menu, with the admin pages and the way back to the setup in it. */
  document.body.classList.toggle('gated', gate);
  document.body.classList.toggle('gated-admin', gate && admin);
  /* the bar of sections is on the page (a bottom tab bar on a phone): the style sheet pads the page for it */
  document.body.classList.toggle('has-nav', signed && !gate);
  /* the member's own menu: api mode only, and for an unsettled account only an administrator's */
  const me = u.el('me'), meBtn = u.el('me-btn');
  me.hidden = !(st.api && st.user) || (gate && !admin);
  if (st.user) {
    const first = (st.user.givenName || '').trim();
    meBtn.textContent = first || 'You';
    meBtn.dataset.name = first || 'You';
    meBtn.setAttribute('aria-label', first ? 'Your menu (' + first + ')' : 'Your menu');
  }
  u.el('nav-setup').hidden = !setupPending() || (gate && !admin);
  me.querySelectorAll<HTMLElement>('a[data-nav]:not([data-setup])').forEach((a) => {
    a.hidden = gate ? !('admin' in a.dataset && admin) : 'admin' in a.dataset ? !admin : false;
  });
  u.el('foot-lede').textContent = st.loaded ? '' : (st.api ? 'A private family record. Relatives join by invitation.' : '');
  u.el('foot-meta').textContent = (st.loaded && st.meta.credit) || '';
  /* the research pages are not in the navigation: the footer leads to them, with where the research stands */
  u.el('foot-res').hidden = !st.loaded || gate;
  u.el('foot-res-note').textContent = '';
};

/* ---------- router ----------
   The router matches route words (`photos`, `p-<id>`, `account-signin`): nav.ts reads them from the clean path
   (API mode) or from the fragment (the static build), and is how every page moves to another. */
/* the page a module registered for this hash (core.ts addRoute), if any */
function registered(hsh: string): { def: RouteDef; hit: RegExpExecArray | null } | null {
  for (const def of routes) {
    if (!st.api && !def.static) continue; /* the read-only build shows only the pages that say they are part of it */
    if (typeof def.match === 'string') { if (def.match === hsh) return { def, hit: null }; continue; }
    const hit = def.match.exec(hsh);
    if (hit) return { def, hit };
  }
  return null;
}
/* An invite link: #register-<code> opens the registration page with the code filled in (the code is in the
   fragment, which browsers do not send to any server). True when the hash was one: the code is kept for the page.
   The links administrators send now are /invite#<code>: an address of their own, so that messages show the
   "You're invited" preview card (infra/lib/site.ts), with the code still in the fragment. They are read the same
   way; a page name such as #register at that address is not a code. */
function atInvitePath(): boolean { return /\/invite\/?$/.test(location.pathname); }
function inviteLink(hsh: string): boolean {
  const m = /^register-([A-Za-z0-9-]{8,60})$/.exec(hsh) || (atInvitePath() && !/^[a-z][a-z-]*$/.test(hsh) ? /^([A-Za-z0-9-]{8,60})$/.exec(hsh) : null);
  if (!m) return false;
  try { sessionStorage.setItem('fh-invite', m[1]); } catch (e) { }
  return true;
}
/* An invitation the site emailed has a page of its own (invitation.ts). Its code is twice as long as one that may have to be typed
   (services/api/src/core/invites.ts EMAILED_CODE_LENGTH), which is how it is known before anything is asked of the server. */
function emailed(): boolean { try { return /^[A-Z2-9]{24}$/.test(sessionStorage.getItem('fh-invite') || ''); } catch (e) { return false; } }
/* On to the registration page, with the code taken out of the address (and of the history): from /invite#<code>
   back to the site's own address, without loading the page again. */
function toRegister(): void {
  if (nav.api) { nav.go(emailed() ? 'join' : 'register', { replace: true }); return; }
  if (atInvitePath()) { history.replaceState(null, '', location.pathname.replace(/invite\/?$/, '') + '#register'); route(); return; }
  nav.go('register', { replace: true });
}
function route(): void {
  if (left) return;
  /* Home is the site's plain address: a link to #home lands here, and the address bar is tidied without loading
     the page again (the entry in the history is replaced, so Back still goes where it should). In API mode the
     same tidying puts an old address (/#photos) and a person by id (/people/<id>) into their clean form. */
  const hsh = nav.route(), n = ++seq;
  nav.tidy(hsh);
  held.turn();
  /* the Tree page counts from its own person while it shows (start.ts A.lookFrom); every other page from the remembered one */
  if (typeof A.lookFrom === 'function') A.lookFrom(null);
  v.closeLightbox();
  const dlg = u.$<HTMLDialogElement>('dlg'); if (dlg && dlg.open) dlg.close();
  /* the list under "Find a person" belongs to the page it was opened on */
  const found = u.$('q-results'); if (found && !found.hidden) { found.hidden = true; u.el('q').setAttribute('aria-expanded', 'false'); }
  if (st.api && inviteLink(hsh)) { toRegister(); return; }
  if (st.api && !st.user) {
    if (!isPublic(hsh)) { if (hsh && hsh !== 'home' && hsh !== 'login' && hsh !== MISSING) remember(hsh); nav.go('login', { replace: true }); return; }
    v[hsh](n); setNav(''); focusMain(); return;
  }
  if (choiceFirst(hsh)) { nav.go('second-step', { replace: true }); return; }
  if (hsh === 'address-back') { v[hsh](n); setNav(''); focusMain(); return; } /* whoever is signed in here: the link says whose account it is about */
  const isAdmin = !!(st.user && st.user.isAdmin);
  /* The gate: identity is not settled. Only the setup (the page registered `open`) and, for an administrator,
     the admin pages (registered `admin`); every other hash goes to the setup. No view of the record runs, so
     none of its data is asked for. An admin page is never shown to anyone else, whatever else it says. */
  if (gated()) {
    const own = registered(hsh);
    if (own && (own.def.admin ? isAdmin : !!own.def.open)) { own.def.view(n, own.hit); setNav(own.def.nav || ''); focusMain(); return; }
    if (hsh !== 'setup') nav.go(adminSkipped() ? 'admin' : 'setup', { replace: true });
    return;
  }
  if (st.api && (hsh === 'login' || hsh === 'register' || hsh === 'signin-code' || hsh === 'signin-setup' || hsh === 'signin-password' || hsh === 'join' || hsh === 'helped')) { nav.go('home', { replace: true }); return; }
  /* The people first: whoever the address names (a slug can only be read once its person is held), or everyone for a
     page that still needs them. The page being left stays until they are here, or the indicator does; a page opened
     meanwhile is the one that is drawn. An admin page asks for nothing when it is about to be refused. */
  const refused = !isAdmin && (/^admin/.test(hsh) || !!registered(hsh)?.def.admin), coming = st.loaded && !refused ? before(hsh) : null;
  const wait = coming && !u.main.querySelector(':scope > [data-ld]') ? u.whileLoading(u.main, 'Opening the family record…', coming) : coming;
  void drawWhen(wait, () => n === seq, (waited) => {
    if (!waited) { draw(hsh, n); return; }
    /* a slug can be read now, and an address by id put into its clean form */
    const now = nav.route();
    nav.tidy(now);
    draw(now, n);
  }, (e: StoreError) => { if (e.code !== 'signin') u.problem('The family record could not be loaded', e, route); });
}
/* the page of a route, once whoever it needs is held */
function draw(hsh: string, n: number): void {
  /* pages a module registered for itself (core.ts addRoute): the api-only screens */
  const own = registered(hsh), isAdmin = !!(st.user && st.user.isAdmin);
  let mark = 'home', m: RegExpMatchArray | null;
  if (own) {
    if (!own.def.open && !st.loaded) return;
    /* a page in tabs (tabs.ts) answers true when it was showing already and only the tab changed: focus and scroll stay */
    if (!own.def.admin || isAdmin) { const same: unknown = own.def.view(n, own.hit); setNav(own.def.nav || ''); if (same !== true) focusMain(); return; }
  }
  if (!st.loaded) return;
  if ((m = hsh.match(/^p-(.+)$/))) { v.person(m[1], n); mark = 'people'; }
  /* "Edit my profile" (api mode): the profile in edit mode; another person's edit address shows their page */
  else if (st.api && (m = hsh.match(/^edit-(.+)$/))) { v.person(m[1], n, true); mark = 'people'; }
  /* Tree, Places and times, Stories and Photos are pages their own modules register (above), with the old
     addresses (#places, #service, #visit, #gallery) as redirects */
  else if (hsh === 'people') { v.people(); mark = 'people'; }
  else if (hsh === 'help') { v.help(n); mark = 'help'; }
  else if (hsh === 'help-new') { if (st.api) v.helpNew(n); else v.help(n); mark = 'help'; }
  else if ((m = hsh.match(/^help-(.+)$/))) { v.helpAction(m[1], n); mark = 'help'; }
  else if (hsh === 'sources') { v.sources(); mark = 'sources'; }
  /* Open questions is put away for now (its page is long and raw); an old link goes to the page beside it */
  else if (hsh === 'research') { nav.go('walls', { replace: true }); return; }
  else if (hsh === 'walls') { v.walls(n); mark = 'walls'; }
  else if ((m = hsh.match(/^wall-(.+)$/))) { v.wall(m[1], n); mark = 'walls'; }
  else if (st.api && isPublic(hsh)) { v[hsh](n); mark = ''; }
  /* #account and its tabs (#account-signin …): a change of tab on the page already showing is not a new page */
  else if (st.api && (m = hsh.match(/^account(?:-([a-z]+))?$/))) { if (v.account(n, m[1] || '') === true) { setNav('account'); return; } mark = 'account'; }
  /* the old Suggest a change addresses: changes are made on each person's page */
  else if (st.api && (m = hsh.match(/^suggest(?:-(.+))?$/))) { oldSuggest(m[1] || ''); return; }
  /* #mine and its tabs (#mine-approved …): a change of tab on the page already showing is not a new page */
  else if (st.api && (m = hsh.match(/^mine(?:-([a-z]+))?$/))) { if (v.mine(n, m[1] || '') === true) { setNav('mine'); return; } mark = 'mine'; }
  else if (st.api && /^admin/.test(hsh) && !isAdmin) { u.problem('Admin', { message: 'The admin pages are only for administrators.' }); mark = ''; }
  else if (/^src-\d+$/.test(hsh)) { return; }
  else if (hsh === MISSING) { notFound(); mark = ''; }
  else { v.home(n); mark = 'home'; }
  setNav(mark);
  focusMain();
}
A.route = route;
/* `/suggest`, `/suggest/<tab>`, `/suggest/about/<person>` and their `#suggest…` forms (bookmarks, old links): the
   person's page in edit mode where one is named, else the People page with a note shown once (views.ts) */
function oldSuggest(word: string): void {
  if (word && SUGGEST_TABS.indexOf(word) < 0 && held.P[word]) { nav.go('edit-' + word, { replace: true }); return; }
  st.peopleNote = 'Changes are now made on each person’s page: open a page and choose Edit.';
  nav.go('people', { replace: true });
}
/* Marks the current page where it is listed: the bar of sections, the member's menu, the footer's research
   links. A page of the member's menu that names another entry as its own (`nav`) is marked by its address. */
function setNav(mark: string): void {
  const here = nav.route();
  const all = Array.from(document.querySelectorAll<HTMLElement>('[data-nav]'));
  all.forEach((a) => { a.removeAttribute('aria-current'); });
  /* an entry that is not offered (the member's menu in the read-only build, the admin pages for a member) is never the current one; the menu being closed does not count */
  const shown = (a: HTMLElement): boolean => !a.hidden && !(a.closest('#me') && u.el('me').hidden) && !(a.closest('#foot-res') && u.el('foot-res').hidden);
  const on = all.find((a) => nav.routeOf(a.getAttribute('href')) === here && !!a.closest('#me-list') && shown(a)) || all.find((a) => a.dataset.nav === mark && shown(a)) || null;
  if (on) on.setAttribute('aria-current', 'page');
  /* the member's button is marked while one of its pages is open */
  const btn = u.el('me-btn'), mine = !!(on && on.closest('#me-list'));
  btn.classList.toggle('on', mine);
  if (mine && on) btn.setAttribute('aria-label', 'Your menu (now showing ' + (on.textContent || '') + ')');
  else btn.setAttribute('aria-label', btn.dataset.name && btn.dataset.name !== 'You' ? 'Your menu (' + btn.dataset.name + ')' : 'Your menu');
  closeMenu();
}
/* ---------- the member's own menu ---------- */
function closeMenu(): void { const b = u.el('me-btn'), m = u.el('me-list'); if (m.hidden) return; m.hidden = true; b.setAttribute('aria-expanded', 'false'); }
function navMenu(): void {
  const b = u.el('me-btn'), m = u.el('me-list');
  function items(): HTMLElement[] { return Array.from(m.querySelectorAll<HTMLElement>('a, button')).filter((a) => !a.hidden); }
  function open(last?: boolean): void { m.hidden = false; b.setAttribute('aria-expanded', 'true'); const it = items(); if (it.length) it[last ? it.length - 1 : 0].focus(); }
  b.addEventListener('click', () => { if (m.hidden) open(); else closeMenu(); });
  b.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(e.key === 'ArrowUp'); } });
  m.addEventListener('keydown', (e) => {
    const it = items(), i = it.findIndex((a) => a === document.activeElement);
    if (e.key === 'Escape') { closeMenu(); b.focus(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); it[(i + (e.key === 'ArrowDown' ? 1 : it.length - 1)) % it.length].focus(); }
    else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); it[e.key === 'Home' ? 0 : it.length - 1].focus(); }
  });
  m.addEventListener('click', (e) => {
    const a = u.hit(e, 'a, button');
    if (!a) return;
    closeMenu();
    /* the entry of the page that is open already opens it afresh: the address does not change, so nothing else would
       happen */
    if (a instanceof HTMLAnchorElement && nav.routeOf(a.getAttribute('href')) === nav.route()) route();
  });
  u.el('me-out').addEventListener('click', () => { A.signOut(); });
  /* beside the site's name on a phone the search box is narrow: its hint is one short word there, so none of it is cut off */
  const q = u.el('q', HTMLInputElement), narrow = window.matchMedia('(max-width: 720px)');
  const hint = (): void => { q.placeholder = narrow.matches ? 'Search' : 'Find a person'; };
  narrow.addEventListener('change', hint); hint();
  document.addEventListener('click', (e) => { if (!u.hit(e, '.me-menu')) closeMenu(); });
  document.addEventListener('focusin', (e) => { if (!u.hit(e, '.me-menu')) closeMenu(); });
}
let first = true;
function focusMain(): void { window.scrollTo(0, 0); if (first) { first = false; return; } u.main.focus({ preventScroll: true }); }
/* the page a signed-out visit was heading for (a route), taken once signing in is done, and the setup or the
   research question with it when they come first (setup.ts takes it when it is over) */
function remember(h: string): void { try { sessionStorage.setItem('fh-next', h); } catch (e) { } }
function takeNext(): string { let h = ''; try { h = sessionStorage.getItem('fh-next') || ''; sessionStorage.removeItem('fh-next'); } catch (e) { } return isPublic(h) || h === MISSING || h === 'setup' ? '' : h; }
A.takeNext = takeNext;
/* an address that names no page of the site; a person's address that names nobody is the profile's own "Not in the record" */
function notFound(): void {
  u.problem('Page not found', { message: 'There is no page at this address. It may have been moved, or the link may be cut short.' }, null);
  u.title('Page not found');
}

/* ---------- loading the record ---------- */
function byOrder(a: Story, b: Story): number { return (a.order || 0) - (b.order || 0); }
function described([meta, stories]: [Meta, Story[]]): void { metaLoaded(meta); st.stories = (stories || []).slice().sort(byOrder); }
/* Never while the gate is closed: these are the first family-data requests the app makes. The record's description
   and the chapters open it; the people come as pages ask for them. The read-only build holds everyone from the start. */
function fetchRecord(): Promise<void> {
  if (gated()) return Promise.reject(Object.assign(new Error('Confirm who you are in the family tree first.'), { status: 403, code: 'identity_required' }));
  const all = st.api ? null : A.everyone();
  /* the page this visit opens at needs everyone: asked for at the same time rather than after (a failure is the page's to show) */
  const at = nav.route();
  if (st.api && !setupPending() && needsEveryone(isPublic(at) ? 'home' : at)) A.everyone().catch(() => { });
  return Promise.all([Promise.all([store.meta(), store.stories()]), all]).then(([r]) => {
    described(r);
    st.loaded = true; A.drawHeader();
  });
}
function loadRecord(): Promise<void> {
  u.loading();
  return fetchRecord();
}
A.reloadIndex = () => {
  if (gated()) return Promise.resolve();
  store.invalidate(); held.stale();
  return Promise.all([Promise.all([store.meta(), store.stories()]), needsEveryone(nav.route()) ? A.everyone() : null]).then(([r]) => { described(r); A.drawHeader(); }, () => { });
};
/* An image the API no longer serves means the record was republished while this page was open (file
   names change with their content). Fetch the record again, at most once a minute; views drawn after
   that use the new addresses. */
let lastRefetch = 0;
document.addEventListener('error', (e) => {
  const t = e.target;
  if (!st.api || !st.loaded || !(t instanceof HTMLImageElement) || (t.getAttribute('src') || '').indexOf('/api/media/file/') !== 0) return;
  if (Date.now() - lastRefetch < 60000) return;
  lastRefetch = Date.now();
  store.invalidate(); A.reloadIndex();
}, true);
function failLoad(e: StoreError | null | undefined): void {
  if (e && e.code === 'signin') return;
  u.problem('The family record could not be loaded', e, () => { start(); });
}

/* ---------- session (api mode) ---------- */
function dropRecord(): void {
  st.loaded = false; st.stories = []; st.pf = null;
  /* what the store keeps says who the member is in the tree: asked for again if the record is opened again */
  store.invalidate(); forgetEveryone();
}
function forget(): void {
  st.user = null; dropRecord(); wipe();
  u.title('Sign in'); A.drawHeader();
}
/* The end of a session, or of what this account may see: on to another page of the site as a NEW page. Nothing that
   was drawn or held comes along (the photo viewer with its names, the list under "Find a person", a script's memory),
   and nothing of it is left on this one, which the browser may keep for its Back button. */
let left = false;
function leaveFor(page: 'login' | 'setup', said?: string): void {
  if (left) return;
  left = true; seq++; /* whatever a page still waits for is no longer drawn */
  dropRecord(); st.user = null; wipe();
  try { sessionStorage.removeItem('fh-email'); if (said) sessionStorage.setItem('fh-said', said); } catch (e) { /* the page says less */ }
  document.title = FH.title || ''; document.body.replaceChildren();
  window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });
  location.replace(nav.href(page));
}
function takeSaid(): string | null { try { const said = sessionStorage.getItem('fh-said'); sessionStorage.removeItem('fh-said'); return said; } catch (e) { return null; } }
store.onAuthRequired(() => {
  const was = !!st.user, h = nav.route();
  if (was) {
    if (h && !isPublic(h) && h !== 'home' && h !== MISSING) remember(h);
    leaveFor('login', 'Your session ended. Sign in again to carry on where you were.');
    return;
  }
  forget();
  st.flash = takeSaid();
  /* a person opening their invite link has no session yet: the link leads to the registration page, not to sign-in */
  if (inviteLink(h)) { toRegister(); return; }
  /* a page for somebody signed out that was opened by its address (a link in an email, or a reload half way) is that page */
  if (isPublic(h)) { route(); return; }
  if (h && h !== 'home' && h !== MISSING) remember(h);
  nav.go('login', { replace: true });
});
function toSetup(): void { if (nav.route() === 'setup') route(); else nav.go('setup', { replace: true }); }
A.signedIn = (user, fresh) => {
  st.user = user;
  /* the question that comes first, and a reload of its pages: neither needs the record */
  const at = nav.route();
  if (user.choose && (at === 'second-step' || at === 'authenticator')) { A.drawHeader(); route(); return; }
  if (user.choose && (fresh || gated() || !at || at === 'home' || at === 'setup' || (isPublic(at) && at !== 'address-back'))) { A.drawHeader(); nav.go('second-step', { replace: true }); return; }
  if (at === 'address-back') { A.drawHeader(); route(); return; }
  /* identity not settled: the setup and nothing else. The record is not asked for. */
  if (gated()) {
    /* the page that was asked for (fh-next) is kept: the setup goes there when it is over */
    dropRecord(); A.drawHeader();
    /* an administrator who is not settled still has the admin pages: a page load that asked for one stays there */
    const asked = registered(nav.route());
    if (user.isAdmin && asked && asked.def.admin) route(); else if (adminSkipped()) nav.go('admin', { replace: true }); else toSetup();
    return;
  }
  A.drawHeader();
  loadRecord().then(() => {
    const h = nav.route();
    /* the later steps of the setup (details, picture, life) and the research question wait: straight after
       signing in they come first, and the page that was asked for (fh-next) is kept for when they are over;
       a page load goes to them unless it asked for a page of its own (the setup can be left and picked up again) */
    if (setupPending() && (fresh || !h || h === 'home' || h === 'setup' || isPublic(h))) { toSetup(); return; }
    const next = takeNext();
    if (next && nav.route() !== next) nav.go(next, { replace: true });
    else if (isPublic(h)) nav.go('home', { replace: true });
    else route();
  }, failLoad);
};
A.settle = () =>
  store.me().then((user) => {
    const was = st.user && st.user.personId;
    st.user = user;
    if (gated()) { dropRecord(); A.drawHeader(); return; }
    A.drawHeader();
    /* the record's description says who the member is in the tree */
    if (st.loaded) return was === user.personId ? undefined : A.reloadIndex();
    return fetchRecord();
  });
/* An MCP client's OAuth request may be waiting for this sign-in: GET /oauth/authorize sends a browser
   without a session to /#login and remembers where to return. Resolves true when the page is leaving
   for it. Tried at most once every 15 s, so the two pages can never bounce off each other. */
A.resumeOAuth = () => {
  let last = 0; try { last = +(sessionStorage.getItem('fh-oauth-at') || 0) || 0; } catch (e) { }
  if (Date.now() - last < 15000) return Promise.resolve(false);
  return store.authNext().then((next) => {
    if (!next) return false;
    try { sessionStorage.setItem('fh-oauth-at', String(Date.now())); } catch (e) { }
    u.loading('Signed in. Returning to the connection request…');
    location.assign(next);
    return true;
  });
};
A.signOut = () => { if (A.leaving) A.leaving(endSession); else endSession(); };
function endSession(): void {
  store.logout().then(() => { A.signedOut('You are signed out.'); }, (e: StoreError) => {
    /* the server was not reached, so the session is as it was: a new page would open signed in */
    if (e.status !== 0 && e.status !== 429 && e.status < 500) { A.signedOut('You are signed out.'); return; }
    u.ask({ title: 'You are still signed in', body: '<p>The site could not be reached, so you were not signed out. Check your connection and try again.</p>', ok: 'Try again', cancel: 'Stay signed in' }).then((yes) => { if (yes) endSession(); });
  });
}
/* the session is over: the sign-in page, saying why */
A.signedOut = (said) => { leaveFor('login', said); };
/* The account may no longer see the record (an administrator unlinked it a moment ago): what this page holds goes, and
   the setup says how things stand. An account that is at its setup already is told by the page itself. */
store.onUnsettled(() => {
  if (!st.user || gated()) return false;
  leaveFor('setup');
  return true;
});

function start(): void {
  if (!st.api) { loadRecord().then(route, failLoad); return; }
  u.loading('Checking your session…');
  store.me().then((user) => {
    /* sent to #login but the session was still good (or was refreshed): no form to fill in, so resume here */
    /* (not before identity is settled: the OAuth pages treat such an account as signed out) */
    if (nav.route() === 'login' && user.settled !== false) return A.resumeOAuth().then((leaving) => { if (!leaving) A.signedIn(user); });
    A.signedIn(user);
  }, (e: StoreError | null | undefined) => {
    if (e && e.code === 'signin') return; /* the auth handler has shown the sign-in page */
    u.problem('The site could not be reached', e, () => { start(); });
  });
}

/* ---------- go ---------- */
document.title = FH.title || document.title;
A.drawHeader();
navMenu();
v.findBox();
nav.onChange(route);
start();
