/* A page in parts, one tab per part (the ARIA tabs pattern), as the account page, My story, Suggest a change and
   My suggestions use it.

   - Each tab has its own address (`#account-signin`; the page's plain address is its first tab), so that a part can
     be linked to and Back steps through the tabs. The router hands the page the tab it names; a page that is
     showing already only changes tab (`tabsLive`), so nothing is drawn again: half-typed text, an open disclosure
     and the scroll stay as they were.
   - Only the chosen tab is in the tab order; the arrow keys (with wrap-around), Home and End move along the tabs
     and show each at once (replacing the address, not adding to the history); Enter or Space on the chosen one
     moves focus into its panel, to the element the tab names (the panel's heading). A click adds a step to the
     history; a click with a modifier key opens the tab's own address the browser's way.
   - A plain address from elsewhere in this visit reopens the tab last shown (a reload starts again at the first),
     and the address is put right to say which.
   - Where the row does not fit (a strip of pills between a phone and a wide screen) it scrolls sideways, keeps the
     chosen tab in sight and fades at the side where there is more (site.css, "pages in parts").

   The markup: `tabsHtml` for the row; each panel carries `panelAttrs` (hidden until its tab is chosen). Several
   tabs may share one panel (Suggest a change: one form, a kind of suggestion per tab): it is then never hidden,
   and is labelled by whichever of its tabs is chosen. */
import { u } from './core.ts';

/** One tab: its address word, its label (plain text), the id of its panel and of what Enter takes the focus to. */
export interface TabDef {
  id: string;
  label: string;
  panel: string;
  focus: string;
}
/** How a change of tab treats the address: a click adds a step to the history, the arrow keys replace it, the
    router has already moved it ('none'). */
export type TabHow = 'push' | 'replace' | 'none';
/** A page's tabs. */
export interface TabsDef {
  /** the prefix of the ids: the row is `<key>-tabs`, a tab `<key>-t-<id>` */
  key: string;
  /** what the row is called, for a screen reader ("Parts of your account") */
  label: string;
  tabs: readonly TabDef[];
  /** the address of a tab (the first: the page's plain address) */
  hash(id: string): string;
  /** after a tab is shown (by a click, a key, the router or the page itself) */
  shown?(id: string, how: TabHow): void;
}
/** The tabs of a page that is showing. */
export interface Tabs {
  /** shows a tab; `into` moves the focus to what it names in its panel */
  show(id: string, how: TabHow, into?: boolean): void;
  /** the tab shown */
  current(): string;
  /** a small number beside a tab's label (null: none); `sr` is what a screen reader hears after it ("suggestions") */
  count(id: string, n: number | null, sr?: string): void;
}

const esc = (s: string): string => u.esc(s);
/* the tab last shown in this visit, by page */
const last: Record<string, string> = {};
/* the tabs wired last, by page; `tabsLive` says whether they are still on the screen */
const live: Record<string, { list: HTMLElement; tabs: Tabs }> = {};

/** The tab a word of an address names, if it is one of the page's. */
export function tabOf(d: TabsDef, s: string | null | undefined): string | null { const t = d.tabs.find((x) => x.id === s); return t ? t.id : null; }
/** The tab last shown in this visit, if it is one of the page's. */
export function tabsLast(d: TabsDef): string | null { return tabOf(d, last[d.key]); }
/** The page's tabs while they are on the screen: the router's change of tab is then only a change of tab. */
export function tabsLive(d: TabsDef): Tabs | null { const l = live[d.key]; return l && l.list.isConnected ? l.tabs : null; }

/** The row of tabs, in its box (the box is what stays in sight beside the panel on a wide screen). */
export function tabsHtml(d: TabsDef): string {
  return '<div class="pg-tabs-box"><div class="pg-tabs" id="' + d.key + '-tabs" role="tablist" aria-label="' + esc(d.label) + '">' +
    d.tabs.map((t) => '<a href="' + esc(d.hash(t.id)) + '" role="tab" id="' + d.key + '-t-' + t.id + '" aria-controls="' + t.panel + '" aria-selected="false" tabindex="-1" data-tab="' + t.id + '"><span class="pg-tab-l">' + esc(t.label) + '</span><span class="pg-tab-n" hidden></span></a>').join('') + '</div></div>';
}
/** The attributes of a panel (for the tab it belongs to: the first, when several share it). */
export function panelAttrs(d: TabsDef, panel: string): string {
  const t = d.tabs.find((x) => x.panel === panel) || d.tabs[0];
  return ' role="tabpanel" id="' + panel + '" aria-labelledby="' + d.key + '-t-' + t.id + '"' + (d.tabs.filter((x) => x.panel === panel).length > 1 ? '' : ' hidden');
}

/* the row's soft edge on the side where there is more to scroll to */
function edges(list: HTMLElement): void {
  const more = list.scrollWidth > list.clientWidth + 1;
  list.classList.toggle('fade-l', more && list.scrollLeft > 2);
  list.classList.toggle('fade-r', more && list.scrollLeft + list.clientWidth < list.scrollWidth - 2);
}
window.addEventListener('resize', () => { document.querySelectorAll<HTMLElement>('.pg-tabs').forEach(edges); });

/** Wires the row drawn by `tabsHtml` and shows `first`; `plain` says the address named no tab (it is then put
    right when `first` is not the first tab). */
export function tabsWire(d: TabsDef, first: string, plain: boolean): Tabs {
  const list = u.el(d.key + '-tabs'), tabs = Array.from(list.querySelectorAll<HTMLAnchorElement>('[role=tab]'));
  const at = (t: string): HTMLAnchorElement => tabs.find((a) => a.dataset.tab === t) || tabs[0];
  let now = '';
  /* the chosen tab in sight, with a little of its neighbour showing so that the row reads as one that goes on */
  const inView = (a: HTMLElement): void => {
    if (list.scrollWidth <= list.clientWidth + 1) return;
    const l = a.offsetLeft, r = l + a.offsetWidth, pad = 36; /* the row is the tabs' offset parent (site.css) */
    if (l - pad < list.scrollLeft) list.scrollLeft = Math.max(0, l - pad);
    else if (r + pad > list.scrollLeft + list.clientWidth) list.scrollLeft = r + pad - list.clientWidth;
  };
  const api: Tabs = {
    show: (t0, how, into) => {
      if (!list.isConnected) return;
      const t = tabOf(d, t0) || d.tabs[0].id, def = d.tabs.find((x) => x.id === t) || d.tabs[0];
      tabs.forEach((a) => { const on = a.dataset.tab === t; a.setAttribute('aria-selected', on ? 'true' : 'false'); a.tabIndex = on ? 0 : -1; });
      d.tabs.forEach((x) => {
        const p = u.$(x.panel); if (!p) return;
        if (x.panel === def.panel) { p.hidden = false; p.setAttribute('aria-labelledby', d.key + '-t-' + t); } else p.hidden = true;
      });
      now = t; last[d.key] = t;
      if (how !== 'none' && location.hash !== d.hash(t)) { if (how === 'push') history.pushState(null, '', d.hash(t)); else history.replaceState(history.state, '', d.hash(t)); }
      inView(at(t)); edges(list);
      if (d.shown) d.shown(t, how);
      if (into) { const h = u.$(def.focus); if (h) h.focus(); }
    },
    current: () => now,
    count: (t, n, sr) => {
      const b = at(t).querySelector<HTMLElement>('.pg-tab-n'); if (!b) return;
      b.hidden = n === null;
      b.innerHTML = n === null ? '' : '<span class="sr">, </span>' + n + (sr ? '<span class="sr"> ' + esc(sr) + '</span>' : '');
      edges(list);
    },
  };
  list.addEventListener('click', (e) => {
    const a = u.hit(e, '[role=tab]');
    if (!(a instanceof HTMLAnchorElement) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return; /* a new window or tab: the link's own address */
    e.preventDefault();
    const t = tabOf(d, a.dataset.tab); if (t) api.show(t, 'push');
  });
  list.addEventListener('keydown', (e) => {
    const i = tabs.findIndex((a) => a === document.activeElement); if (i < 0) return;
    let j = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i + tabs.length - 1) % tabs.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = tabs.length - 1;
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const t = tabOf(d, tabs[i].dataset.tab); if (t) api.show(t, 'none', true); return; }
    if (j < 0) return;
    e.preventDefault();
    const t = tabOf(d, tabs[j].dataset.tab); if (!t) return;
    api.show(t, 'replace'); tabs[j].focus();
  });
  list.addEventListener('scroll', () => { edges(list); }, { passive: true });
  live[d.key] = { list, tabs: api };
  /* a plain address from elsewhere in this visit reopens the tab last shown, and the address says which */
  api.show(first, plain && first !== d.tabs[0].id ? 'replace' : 'none');
  return api;
}
