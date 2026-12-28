/* The address bar, in one place. Every view asks this module where it is and goes elsewhere through it; nothing
   else reads location.hash, listens for hashchange or calls history.pushState.

   Two modes (nav-core.ts has the table between them):
   - API mode (the deployed site and the dev server): clean paths with the History API. `/people/abel-rowan-1915`
     is the route `p-<id>`; links carry the path in their href (copy link and open in a new tab give the clean
     address), and a plain click moves without loading the page. An old address (`/#photos`, `/#p-<id>`) is put
     right by the router, without a step in the history.
   - Static mode (the read-only build, opened from any folder): the route in the fragment, as it always was.

   The views keep writing `href="#route"`: in API mode those links are rewritten to the path as soon as they are
   drawn (a MutationObserver: it runs before the page is painted, so nothing flashes), and only words the route
   table knows are touched, so the "Skip to content" link (#main) and the footnote jumps (#src-3) stay anchors. */
import { FH } from './core.ts';
import { MISSING, RAW_NAMES, clickTarget, isInviteWord, isRoute, pathToRoute, routeToPath } from './nav-core.ts';
import type { PeopleNames } from './nav-core.ts';

export { MISSING, slugName, slugSearch, slugWords } from './nav-core.ts';

const API = FH.mode === 'api';
let names: PeopleNames = RAW_NAMES;
const listeners: Array<() => void> = [];
/* asked first when Back or Forward changes the address (the photo viewer: Back closes it); true keeps it from the listeners */
const firsts: Array<() => boolean> = [];
/* the next change made by Back or Forward is not told (a viewer closing itself with history.back()) */
let skip = false, skipTimer: ReturnType<typeof setTimeout> | undefined;
/* Back or Forward (or a followed fragment link) moved the address: told unless skipped or taken by a first handler */
function moved(): void {
  if (skip) { skip = false; clearTimeout(skipTimer); told = key(); return; }
  if (firsts.some((f) => f())) { told = key(); return; }
  tell();
}

/* the address last told to the listeners (path, query and a route fragment): an anchor jump does not change it */
function key(): string { const h = location.hash.slice(1); return location.pathname + location.search + (h && (isRoute(h) || isInviteWord(h)) ? '#' + h : ''); }
let told = key();
function tell(): void { told = key(); listeners.slice().forEach((f) => { f(); }); }
function atInvite(): boolean { return /\/invite\/?$/.test(location.pathname); }

/** The route the address names: the same words the router has always matched (`photos`, `p-<id>`, `account-signin`). */
function route(): string {
  const h = location.hash.slice(1);
  if (!API) return h || 'home';
  /* an old address, a link the rewrite missed, or an invite: the fragment wins when it names a route */
  if (h && (isRoute(h) || isInviteWord(h))) return h;
  if (atInvite()) return h || 'home';
  const r = pathToRoute(location.pathname, location.search, names);
  return r === null ? MISSING : r;
}
/** What goes in an href for a route: its path in API mode, `#route` in the static build. */
function href(r: string): string {
  if (!API) return '#' + r;
  const p = routeToPath(r, names);
  return p === null ? '#' + r : p;
}
/* moves to an address in API mode: a step in the history unless `replace`; the same address again is nothing (as a
   fragment set to what it already is) */
function goTo(to: string, replace: boolean): void {
  const url = new URL(to, location.href);
  const now = location.pathname + location.search + location.hash, next = url.pathname + url.search + url.hash;
  if (next === now) return;
  if (replace) history.replaceState(history.state, '', next); else history.pushState(null, '', next);
  tell();
}

export const nav = {
  /** true on the deployed site and the dev server (clean paths); false in the static build (#route) */
  api: API,
  route,
  href,
  /** Goes to a route: a step in the history (or in place of this one with `replace`), and the page is drawn. */
  go(r: string, o: { replace?: boolean } = {}): void {
    if (!API) { if (o.replace) location.replace('#' + r); else location.hash = r; return; }
    goTo(href(r), !!o.replace);
  },
  /** Changes the address to a route without drawing anything (a change of tab, the tree naming its person, the
      photo viewer): `push` adds a step to the history, otherwise it replaces this one. */
  set(r: string, o: { push?: boolean; state?: unknown } = {}): void {
    const state = o.state === undefined ? (o.push ? null : history.state) : o.state;
    if (!API) { if (o.push) history.pushState(state, '', '#' + r); else history.replaceState(state, '', '#' + r); return; }
    const to = href(r);
    if (o.push) history.pushState(state, '', to); else history.replaceState(state, '', to);
    told = key();
  },
  /** Calls `fn` when the address names another page (Back, Forward, a link, `go`). */
  onChange(fn: () => void): () => void {
    listeners.push(fn);
    return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
  },
  /** The whole address (path, query, fragment): to tell later whether Back came back to it. */
  here(): string { return location.pathname + location.search + location.hash; },
  /** Asked before the listeners when Back or Forward moved the address; true: the move is handled (not drawn). */
  first(fn: () => boolean): void { firsts.push(fn); },
  /** The next Back or Forward (within `ms`) is not drawn: the caller is going back itself. */
  skipNext(ms = 800): void { skip = true; clearTimeout(skipTimer); skipTimer = setTimeout(() => { skip = false; }, ms); },
  /** The route a link's href names (a path or `#route`), or null when it is an anchor or another site. */
  routeOf(h: string | null): string | null {
    if (h == null) return null;
    if (h[0] === '#') { const w = h.slice(1); return isRoute(w) ? w : null; }
    if (!API) return null;
    try { const u = new URL(h, location.href); if (u.origin !== location.origin) return null; return pathToRoute(u.pathname, u.search, names); } catch { return null; }
  },
  /** Puts the address right for the route being shown: the clean form of an old address, a person by id → by
      name, `#home` → the plain address. Never a step in the history. */
  tidy(r: string): void {
    if (!API) { if (location.hash === '#home') history.replaceState(history.state, '', location.pathname + location.search); return; }
    if (r === MISSING || isInviteWord(r) || atInvite()) return;
    const want = routeToPath(r, names); if (want === null) return;
    const h = location.hash.slice(1), now = location.pathname + location.search;
    if (now !== want || (h && isRoute(h))) { history.replaceState(history.state, '', want); told = key(); }
  },
  /** Where the words of people's addresses are read from: the people held (people-cache.ts), as they come and go. */
  people(held: PeopleNames): void { names = held; },
  /** A person's id → the word in their address (and back), for the views that build addresses themselves. */
  slug(id: string): string { return names.slug(id); },
  personId(word: string): string { return names.id(word); },
  /** A file of the app (`dist/version.json`, `geo/x.json`, `data/x.json`) from whatever address the page is at. */
  asset(path: string): string { return ROOT + path.replace(/^\/+/, ''); },
};

/* the app's root: where dist/main.js was loaded from, one folder up (any depth of address, any folder in the static build) */
const ROOT = ((): string => {
  if (API) return '/';
  const s = typeof document !== 'undefined' ? document.querySelector<HTMLScriptElement>('script[src$="dist/main.js"]') : null;
  if (!s) return '';
  try { return new URL('../', s.src).href; } catch { return ''; }
})();

if (API) {
  window.addEventListener('popstate', () => { if (key() !== told) moved(); else if (skip) { skip = false; clearTimeout(skipTimer); } });
  window.addEventListener('hashchange', () => { if (key() !== told) moved(); });
  /* a plain click on a link of the app moves without loading the page; a click with a modifier, a middle click,
     a link to a new window, a download or rel="external" is the browser's */
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented) return;
    const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
    if (!a) return;
    const to = clickTarget({ href: a.getAttribute('href'), target: a.getAttribute('target'), download: a.hasAttribute('download'), rel: a.getAttribute('rel'), button: e.button, mods: e.metaKey || e.ctrlKey || e.shiftKey || e.altKey }, location.href);
    if (to === null) return;
    e.preventDefault();
    goTo(to[0] === '#' ? href(to.slice(1)) : to, false);
  });
  /* links drawn as href="#route" get the clean path before the page is painted */
  const fix = (a: Element): void => {
    const h = a.getAttribute('href');
    if (!h || h[0] !== '#' || h.length < 2) return;
    const w = h.slice(1);
    if (!isRoute(w)) return;
    const p = routeToPath(w, names);
    if (p !== null) a.setAttribute('href', p);
  };
  const sweep = (root: ParentNode): void => { root.querySelectorAll('a[href^="#"]').forEach(fix); };
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') { if (r.target instanceof Element && r.target.localName === 'a') fix(r.target); continue; }
      r.addedNodes.forEach((n) => { if (n instanceof Element) { if (n.localName === 'a') fix(n); sweep(n); } });
    }
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
  sweep(document);
} else {
  window.addEventListener('hashchange', moved);
}
