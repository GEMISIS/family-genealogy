/* "Changes to your page" (api mode): what relatives have suggested for the member's own page, or for the page of
   their child who has no account, waiting for the member's answer — `/changes-to-my-page` (route `approvals`) and
   `/changes-to-my-page/agreed` (route `approvals-agreed`), two tabs (tabs.ts):

     Waiting for you                  each change as a card (change-card.ts); a card's button, or "Review the changes
                                      to your page", opens the review (review.ts), where all of them are answered
     Agreed, with an administrator    changes the member agreed to that alter something already on the page, so
                                      an administrator decides them too (rule 1)

   The count of what waits is the badge beside the member's button and on this page's entry in their menu, and the
   prompt at the top of their own profile; it is read again after each decision (profile-api.ts `waiting`). */
import './ui.ts';
import { A, addRoute, st, u, v } from './core.ts';
import { nav } from './nav.ts';
import { store } from './store.ts';
import { held } from './people-cache.ts';
import { profileApi } from './profile-api.ts';
import { changeCard } from './change-card.ts';
import { loadMine, openReview } from './review.ts';
import { panelAttrs, tabOf, tabsHtml, tabsLast, tabsLive, tabsWire } from './tabs.ts';
import type { Tabs, TabsDef } from './tabs.ts';
import type { Approvals } from './profile-api.ts';
import type { ProfileChangeItem } from './profile-core.ts';
import type { StoreError } from './types.ts';

declare module './core.ts' {
  interface Views {
    /** `/changes-to-my-page` and its tab: true when the page was showing and only the tab changed */
    approvals(n: number, tab?: string): boolean | void;
  }
}

const esc = u.esc;
type Tab = 'waiting' | 'agreed';
const TABS: readonly (readonly [Tab, string, string, string])[] = [
  ['waiting', 'Waiting for you', 'Waiting for you', 'Nothing is waiting for you. When a relative suggests a change to your page, it shows here for you to agree to or turn down.'],
  ['agreed', 'Agreed by you', 'Agreed, with an administrator', 'Nothing here. When you agree to a change to something already on your page, an administrator checks it too; it waits here until they do.'],
];
const DEF: TabsDef = { key: 'ap', label: 'Suggested changes, by where they stand', tabs: TABS.map(([id, label]) => ({ id, label, panel: 'ap-p-' + id, focus: 'ap-h-' + id })), hash: (t) => (t === 'waiting' ? '#approvals' : '#approvals-' + t) };

v.approvals = (n, tab) => {
  const want = tabOf(DEF, tab), showing = tabsLive(DEF);
  if (showing) { showing.show(want || 'waiting', 'none'); return true; }
  /* the member's children, whose pages they may answer for: the page says so in its first words */
  const kids = childrenHeld();
  if (!kids) open(n, want);
  else u.whileLoading(u.main, 'Fetching the suggested changes…', kids).then(() => { if (A.current(n)) open(n, want); }, (e: StoreError) => { if (A.current(n) && e.code !== 'signin') u.problem('Changes to your page', e, () => { A.route(); }); });
  return false;
};
function open(n: number, want: string | null): void {
  u.show('<div class="wrap narrow ap-page pg-wide pg-tabbed"><div class="page-h"><h1>Changes to your page</h1><p>What relatives have suggested for your page' + (hasChildren() ? ', or for your child’s' : '') + '. Nothing changes until you agree. If you turn one down, say why: they are told, in your words.</p></div><div id="ap-flash"></div>' + tabsHtml(DEF) +
    '<div id="ap-list" class="pg-panels">' + TABS.map(([t, , h]) => '<section class="ap-panel"' + panelAttrs(DEF, 'ap-p-' + t) + '><h2 class="h3" id="ap-h-' + t + '" tabindex="-1">' + esc(h) + '</h2><div class="ap-cards" id="ap-c-' + t + '"></div></section>').join('') + '</div></div>');
  const tabs = tabsWire(DEF, want || tabsLast(DEF) || 'waiting', !want);
  draw(n, tabs);
  u.title('Changes to your page');
}
/* who they are comes with the member (st.KIDS): null when each is here already */
const myKids = (): string[] => (st.user && st.user.personId && st.KIDS[st.user.personId]) || [];
const childrenHeld = (): Promise<void> | null => (held.ready(myKids()) ? null : A.need(myKids()));
/* a member who is a parent may answer for a child who has no account; the page says so only when the index shows a living child marked as a minor */
function hasChildren(): boolean { return myKids().some((k) => { const p = st.P[k]; return !!p && !!p.living && !!Reflect.get(p, 'minor'); }); }

/* `said`: what was just done, when the list is read again: it is then drawn in one go, without the placeholders */
function draw(n: number, tabs: Tabs, said?: string): Promise<void> {
  /* the children again (their names head the reviews: the record may have changed since the page was opened), and
     whoever the changes link to */
  const root = u.el('ap-list'), asked = profileApi.approvals().then((d) => A.need(myKids().concat(peopleIn(d.waiting.concat(d.agreed)))).then(() => d));
  let data: Approvals = { waiting: [], agreed: [], count: 0 };
  const read = said === undefined ? TABS.map(([t]) => u.whileLoading(u.el('ap-c-' + t), 'Fetching the suggested changes…', asked, { shape: 'cards', count: 2 })) : [asked];
  const done = Promise.all(read).then(([d]) => {
    if (!A.current(n) || !root.isConnected) return;
    data = d;
    const me = st.user ? st.user.personId : null;
    TABS.forEach(([t, , , empty]) => {
      const list = t === 'waiting' ? d.waiting : d.agreed;
      u.el('ap-c-' + t).innerHTML = list.length ? list.map((x) => changeCard(x, { mode: 'inbox', me, ...(t === 'waiting' ? { open: list.length > 1 ? 'quiet' as const : 'main' as const } : {}) })).join('') : '<p class="note ap-empty">' + esc(empty) + '</p>';
      tabs.count(t, list.length || (t === 'waiting' ? 0 : null), list.length === 1 ? 'change' : 'changes');
    });
    /* the changes waiting, page by page: one button for all of a page's (a single change has its own on its card) */
    const pages: Record<string, string> = {};
    d.waiting.forEach((x) => { const at = reviewPage(x, me); if (at) pages[at.id] = at.name; });
    const html = d.waiting.length > 1 ? Object.keys(pages).map((pid) => '<button type="button" class="btn" data-review="' + esc(pid) + '" aria-haspopup="dialog">Review the changes to ' + esc(pid === me ? 'your page' : pages[pid] + '’s page') + '</button>').join('') : '';
    const head = u.$('ap-review');
    if (head) head.innerHTML = html; else u.el('ap-flash').insertAdjacentHTML('afterend', '<div class="ap-review" id="ap-review">' + html + '</div>');
    u.el('ap-review').querySelectorAll<HTMLElement>('[data-review]').forEach((x) => { x.addEventListener('click', () => { review(x.dataset.review || ''); }); });
    if (said !== undefined) say(said);
  }, (e: StoreError) => {
    if (e.code === 'identity_required' || e.code === 'unlinked') { nav.go('setup'); return; }
    if (A.current(n)) TABS.forEach(([t]) => { u.el('ap-c-' + t).innerHTML = '<p class="field-err">The suggested changes could not be loaded: ' + esc(e.message) + '</p>'; });
  });
  const say = (words: string): void => {
    const fb = u.el('ap-flash');
    fb.innerHTML = words ? '<p class="flash" role="status" tabindex="-1">' + esc(words) + '</p>' : '';
  };
  /* everything on one page that waits for the reader, answered in one dialog; the list is read again before it closes */
  const review = (pid: string, at?: string): void => {
    const me = st.user ? st.user.personId : null;
    const here = (l: readonly ProfileChangeItem[]): ProfileChangeItem[] => l.filter((x) => { const p = reviewPage(x, me); return !!p && p.id === pid; });
    const one = here(data.waiting)[0], name = one ? (reviewPage(one, me) || { name: '' }).name : '';
    openReview({
      title: pid === me ? 'Changes to your page' : 'Changes to ' + name + '’s page', admin: false, ...(at ? { at } : {}),
      load: () => profileApi.approvals().then((d) => A.need(peopleIn(d.waiting)).then(() => loadMine(here(d.waiting)))),
      back: () => [document.querySelector<HTMLElement>('#ap-review button'), document.querySelector<HTMLElement>('[data-cc-open]'), u.$('ap-h-waiting')],
      /* a link that applied changed the tree: who is held is read again */
      done: (r) => (r.kept ? (store.invalidate(), A.reloadIndex()) : Promise.resolve()).then(() => draw(n, tabs, r.words)),
    }).then((opened) => { if (!opened && A.current(n)) draw(n, tabs, 'Those had been decided or taken back meanwhile.'); }, (e: StoreError) => { if (A.current(n)) say(e.message); });
  };
  root.onclick = (e) => {
    const b = u.hit<HTMLElement>(e, '[data-cc-open]'), card = b && b.closest<HTMLElement>('[data-cc]');
    const x = card ? data.waiting.find((y) => y.id === card.dataset.cc) : undefined, at = x && reviewPage(x, st.user ? st.user.personId : null);
    if (x && at) review(at.id, x.id);
  };
  return done;
}
/* whom the cards link to: whose page each change is for, and the people the text of a changed life story names, before
   and after (story-review.ts) */
const peopleIn = (items: readonly ProfileChangeItem[]): string[] => items.flatMap((x) => [x.personId, ...(x.lifeStory ? Object.keys(x.lifeStory.refs.people) : [])]).filter(Boolean);
/* the page a waiting change is reviewed on: its own, when the reader answers for it (their own, or their child's);
   a family link suggested on the other person's page is answered from the reader's end of it */
function reviewPage(x: ProfileChangeItem, me: string | null): { id: string; name: string } | null {
  const mine = (pid: string): boolean => pid === me || (!!me && (st.KIDS[me] || []).indexOf(pid) >= 0);
  let pid = x.personId;
  if (x.link && !mine(pid)) {
    const other = Reflect.get(Object(Reflect.get(Object(x.after || x.before), 'person')), 'id');
    pid = typeof other === 'string' && mine(other) ? other : me || pid;
  }
  const name = pid === x.personId && x.person ? x.person.name : st.P[pid] ? st.P[pid].name : '';
  return pid && (name || pid === me) ? { id: pid, name } : null;
}

/* ---------- the badge: beside the member's button and on the menu entry ---------- */
function badge(n: number): void {
  const b = u.$('me-badge'), m = u.$('me-n'), btn = u.$('me-btn');
  const words = n === 1 ? 'change waiting for you' : 'changes waiting for you';
  if (b) { b.hidden = !n; b.innerHTML = n ? esc(n) + '<span class="sr"> ' + words + '</span>' : ''; }
  if (m) { m.hidden = !n; m.innerHTML = n ? esc(n) + '<span class="sr"> waiting</span>' : ''; }
  if (btn) { if (n) btn.setAttribute('aria-describedby', 'me-badge'); else btn.removeAttribute('aria-describedby'); }
}
if (st.api) {
  profileApi.onCount(badge);
  /* read when the record is open and on the way between pages (at most once a minute) */
  const ask = (): void => { if (st.user && st.user.settled !== false && st.user.personId && st.loaded) profileApi.waiting(); };
  nav.onChange(ask);
  const first = setInterval(() => { if (st.loaded) { clearInterval(first); ask(); } }, 1000);
  addRoute({ match: /^approvals(?:-([a-z]+))?$/, view: (n, m) => v.approvals(n, m ? m[1] || '' : ''), nav: 'approvals' });
}
