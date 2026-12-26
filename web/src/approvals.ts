/* "Changes to your page" (api mode): what relatives have suggested for the member's own page, or for the page of
   their child who has no account, waiting for the member's answer — `/changes-to-my-page` (route `approvals`) and
   `/changes-to-my-page/agreed` (route `approvals-agreed`), two tabs (tabs.ts):

     Waiting for you                  each change as a card (change-card.ts): Agree, or Not right with a reason
     Agreed, with an administrator    changes the member agreed to that alter something already on the page, so
                                      an administrator decides them too (rule 1)

   The count of what waits is the badge beside the member's button and on this page's entry in their menu, and the
   prompt at the top of their own profile; it is read again after each decision (profile-api.ts `waiting`). */
import './ui.ts';
import { A, addRoute, st, u, v } from './core.ts';
import { nav } from './nav.ts';
import { store } from './store.ts';
import { profileApi } from './profile-api.ts';
import { changeCard, wireCards } from './change-card.ts';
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
  u.show('<div class="wrap narrow ap-page pg-wide pg-tabbed"><div class="page-h"><h1>Changes to your page</h1><p>What relatives have suggested for your page' + (hasChildren() ? ', or for your child’s' : '') + '. Nothing changes until you agree. If you turn one down, say why: they are told, in your words.</p></div><div id="ap-flash"></div>' + tabsHtml(DEF) +
    '<div id="ap-list" class="pg-panels">' + TABS.map(([t, , h]) => '<section class="ap-panel"' + panelAttrs(DEF, 'ap-p-' + t) + '><h2 class="h3" id="ap-h-' + t + '" tabindex="-1">' + esc(h) + '</h2><div class="ap-cards" id="ap-c-' + t + '"></div></section>').join('') + '</div></div>');
  const tabs = tabsWire(DEF, want || tabsLast(DEF) || 'waiting', !want);
  draw(n, tabs);
  u.title('Changes to your page');
  return false;
};
/* a member who is a parent may answer for a child who has no account; the page says so only when the index shows a living child marked as a minor */
function hasChildren(): boolean { const me = st.user && st.user.personId; return !!me && (st.KIDS[me] || []).some((k) => { const p = st.P[k]; return !!p && !!p.living && !!Reflect.get(p, 'minor'); }); }

function draw(n: number, tabs: Tabs, said?: string): void {
  const root = u.el('ap-list'), asked = profileApi.approvals();
  let data: Approvals = { waiting: [], agreed: [], count: 0 };
  Promise.all(TABS.map(([t]) => u.whileLoading(u.el('ap-c-' + t), 'Fetching the suggested changes…', asked, { shape: 'cards', count: 2 }))).then(([d]) => {
    if (!A.current(n) || !root.isConnected) return;
    data = d;
    const me = st.user ? st.user.personId : null;
    TABS.forEach(([t, , , empty]) => {
      const list = t === 'waiting' ? d.waiting : d.agreed;
      u.el('ap-c-' + t).innerHTML = list.length ? list.map((x) => changeCard(x, { mode: 'inbox', me, actions: t === 'waiting' })).join('') : '<p class="note ap-empty">' + esc(empty) + '</p>';
      tabs.count(t, list.length || (t === 'waiting' ? 0 : null), list.length === 1 ? 'change' : 'changes');
    });
    /* the changes waiting, page by page: each page opens in review, where the facts are */
    const pages: Record<string, string> = {};
    d.waiting.forEach((x) => { const at = reviewPage(x, me); if (at) pages[at.id] = at.name; });
    const head = u.$('ap-review');
    const html = Object.keys(pages).map((pid) => '<button type="button" class="btn" data-review="' + esc(pid) + '">Review on ' + esc(pid === me ? 'your page' : pages[pid] + '’s page') + '</button>').join('');
    if (head) head.innerHTML = html; else u.el('ap-flash').insertAdjacentHTML('afterend', '<div class="ap-review" id="ap-review">' + html + '</div>');
    u.el('ap-review').querySelectorAll<HTMLElement>('[data-review]').forEach((x) => { x.addEventListener('click', () => { try { sessionStorage.setItem('pe-review', x.dataset.review || ''); } catch { /* opens without */ } nav.go('edit-' + (x.dataset.review || '')); }); });
    const fb = u.el('ap-flash');
    fb.innerHTML = said ? '<p class="flash" role="status" tabindex="-1">' + esc(said) + '</p>' : '';
    if (said && fb.firstElementChild instanceof HTMLElement) fb.firstElementChild.focus({ preventScroll: true });
  }, (e: StoreError) => {
    if (e.code === 'identity_required' || e.code === 'unlinked') { nav.go('setup'); return; }
    if (A.current(n)) TABS.forEach(([t]) => { u.el('ap-c-' + t).innerHTML = '<p class="field-err">The suggested changes could not be loaded: ' + esc(e.message) + '</p>'; });
  });
  if (!root.dataset.wired) {
    root.dataset.wired = '1';
    wireCards(root, {
      find: (id) => data.waiting.find((x) => x.id === id) || data.agreed.find((x) => x.id === id),
      decide: (item, body) => profileApi.answer(item.id, body).then((c) => { lastAnswer = c; }),
      done: (item, d) => { profileApi.waiting(true); draw(n, tabs, d === 'gone' ? 'That change had been decided or taken back meanwhile.' : d === 'reject' ? 'Turned down: “' + item.summary + '”. They are told why.' : saidAgree(item)); },
    });
  }
}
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
let lastAnswer: ProfileChangeItem | null = null;
function saidAgree(item: ProfileChangeItem): string {
  const c = lastAnswer && lastAnswer.id === item.id ? lastAnswer : null;
  /* a link that applied changed the tree: the people index is read again */
  if (c && c.state === 'applied' && c.link) { store.invalidate(); A.reloadIndex(); }
  if (c && c.state === 'applied') return 'Agreed: “' + item.summary + '”. It shows on the page now.';
  if (c && !c.critical) return 'Agreed: “' + item.summary + '”. It is not on the page yet: someone else has still to agree.';
  return 'Agreed: “' + item.summary + '”. It changes something already on the page, so an administrator checks it too. It is under “Agreed, with an administrator”.';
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
