/* A person's page when the window changes between its two layouts (person-parts.ts), and the small source numbers on a
   phone, where the list they lead to is folded away at the foot of the page. */
import './ui.ts';
import { st, u } from './core.ts';
import { UP, moveTo } from './story-cites.ts';
import { partsIn } from './person-parts.ts';
import type { Part, Parts } from './person-parts.ts';

const column = window.matchMedia('(max-width: 900px)');
/** the page is one column (the width at which site.css makes it one) */
export const phone = (): boolean => column.matches;
export function onColumn(f: () => void): void { column.addEventListener('change', () => { if (!window.matchMedia('print').matches) f(); }); }

/* ---------- from one layout to the other ---------- */

export type Placed = Partial<Record<Part, Element[]>>;
/** Which elements of the main column each part is, read once the page is drawn (they stand in the parts' order then). */
export function placed(main: Element, parts: Parts, ph: boolean): Placed {
  const live = Array.from(main.children), out: Placed = {}, t = document.createElement('template');
  let at = 0;
  for (const k of partsIn(ph)) { t.innerHTML = parts[k]; const n = t.content.childElementCount; out[k] = live.slice(at, at + n); at += n; }
  return out;
}
/* the children named, in this order, each moved only when it is not there already */
function inOrder(box: Element, list: Element[]): void {
  const mine = list.filter((x) => x.parentElement === box);
  let next = mine.length ? Array.from(box.children).find((x) => mine.includes(x)) || null : null;
  for (const x of mine) { if (x === next) next = x.nextElementSibling; else box.insertBefore(x, next); }
}
/* the sources and the line of descent, folded or not: their own new heading round the list that stands */
function refold(live: Element, now: Element): Element {
  const next = document.importNode(now, true), list = '.srclist, .lineage', to = next.querySelector(list), from = live.querySelector(list);
  if (to && from) to.replaceWith(from);
  live.replaceWith(next);
  return next;
}
/* the part being read and where it stood: noted as the page comes to rest, for by the time a turned tablet says so the
   page has its new width already */
let reading: { part: Element; top: number } | null = null;
const note = u.debounce(() => {
  reading = null;
  if (window.scrollY > 0) document.querySelectorAll('article.person .p-main > *, article.person .p-rail > *').forEach((part) => { const r = part.getBoundingClientRect(); if (!reading && r.height > 0 && r.top <= 140 && r.bottom > 140) reading = { part, top: r.top }; });
}, 120);
window.addEventListener('scroll', () => { note(); }, { passive: true });
/** Puts the page as it stands into the other layout: nothing is drawn again, what was opened stays open, and the
    reader keeps the place and the focus they had. `now`: the page as it would be drawn in that layout. */
export function rearrange(art: HTMLElement, now: string, at: Placed, ph: boolean): Placed {
  const main = art.querySelector('.p-main'), rail = art.querySelector('.p-rail'), t = document.createElement('template');
  if (!main || !rail) return at;
  t.innerHTML = now;
  const had = document.activeElement, was = reading;
  const swap = (id: string): Element | null => { const live = art.querySelector('#' + id), to = t.content.querySelector('#' + id); return live && to ? refold(live, to) : null; };
  const out: Placed = { ...at }, sources = swap('ps-sources'), tree = swap('ps-line'), family = rail.querySelector('.fam');
  if (sources) out.sources = [sources];
  inOrder(art, ph ? [rail, main] : [main, rail]);
  if (tree && family) inOrder(rail, ph ? [tree, family] : [family, tree]);
  inOrder(main, partsIn(ph).flatMap((k) => out[k] || []));
  if (had instanceof HTMLElement && had !== document.activeElement && had.isConnected) had.focus({ preventScroll: true });
  /* a part that was folded away has nothing left to keep in place */
  if (was && was.part.isConnected) window.scrollBy({ top: was.part.getBoundingClientRect().top - was.top, behavior: 'instant' });
  return out;
}

/** Changes something above what is being read without moving that (on a phone, the family is shorter read than edited). */
export function inPlace(change: () => void): void {
  const at = phone() && window.scrollY > 0 ? Array.from(document.querySelectorAll('article.person .p-main > *, article.person .p-rail > .fam > *, #ps-line')).find((x) => { const r = x.getBoundingClientRect(); return r.height > 0 && r.bottom > 140; }) : undefined;
  const top = at ? at.getBoundingClientRect().top : 0;
  change();
  if (at && at.isConnected) window.scrollBy({ top: at.getBoundingClientRect().top - top, behavior: 'instant' });
}

/* ---------- a source number and back ----------
   As with a life story's own sources (story-cites.ts): the number opens the list and moves to its entry, one step of
   the history, so that Back returns to the number; the entry itself offers the same way back. */

/* `there`: this page is on the step at the list; `came`: it went back from there, so Forward may lead there again */
let from: HTMLElement | null = null, there = false, came = false;
const step = (k: 'srcAt' | 'srcTo'): number | null => { const s: unknown = history.state, x: unknown = s && typeof s === 'object' ? Reflect.get(s, k) : null; return typeof x === 'number' ? x : null; };
const editing = (): boolean => document.body.classList.contains('pe-mode');
const entry = (n: number): HTMLElement | null => { const e = u.$('src-' + n); if (e) e.tabIndex = -1; return e; };
const dropBack = (): void => { u.main.querySelectorAll('.p-back').forEach((x) => { x.remove(); }); };
function goTo(n: number, now?: boolean): void {
  const e = entry(n);
  if (!e) return;
  dropBack();
  if (from) e.lastElementChild?.insertAdjacentHTML('beforeend', '<p class="sto-src-b p-back"><button type="button" data-src-back>' + UP + 'Back to where it is cited</button></p>');
  moveTo(e, now);
}
function goBack(n: number | null): void {
  dropBack();
  moveTo(from && from.isConnected ? from : n === null ? null : u.main.querySelector<HTMLElement>('article.person a.cite[data-src="' + n + '"]'));
  from = null;
}
/** A number on a phone's page was followed. */
export function followSource(a: HTMLElement, n: number): void {
  if (!u.$('src-' + n)) return;
  from = a;
  if (!editing()) {
    const old: unknown = history.state, hash = st.api ? '#src-' + n : location.hash, base = location.pathname + location.search;
    /* a second number without going back first: Back then returns to this one */
    if (there && step('srcTo') !== null) history.replaceState({ srcTo: n }, '', base + hash);
    else { history.replaceState({ ...(old && typeof old === 'object' ? old : {}), srcAt: n }, ''); history.pushState({ srcTo: n }, '', base + hash); }
    there = true; came = false;
  }
  goTo(n);
}
u.main.addEventListener('click', (e) => {
  if (!u.hit(e, '[data-src-back]')) return;
  if (there && !editing() && step('srcTo') !== null) history.back(); else goBack(null);
});
window.addEventListener('popstate', () => {
  const n = step('srcAt'), to = step('srcTo');
  if (!u.main.querySelector('article.person')) return;
  /* after the browser has put the page back where it was */
  const soon = (f: () => void): void => { requestAnimationFrame(() => { requestAnimationFrame(f); }); };
  if (there && n !== null) { there = false; came = true; soon(() => { goBack(n); }); }
  else if (came && !there && to !== null) { there = true; came = false; from = u.main.querySelector<HTMLElement>('article.person a.cite[data-src="' + to + '"]'); soon(() => { goTo(to); }); }
});
/** The page has just been drawn: an address that names one of its sources is followed. The parts above it are still
    filling in then, so the entry is kept in its place until they have, or until the reader moves. */
export function sourceArrived(): void {
  const m = st.api ? /^#src-(\d+)$/.exec(location.hash) : null, e = m ? entry(Number(m[1])) : null, art = u.main.querySelector('article.person');
  from = null; came = false; there = step('srcTo') !== null;
  if (!m || !e || !art) return;
  goTo(Number(m[1]), true);
  const keep = new ResizeObserver(() => { if (e.isConnected) e.scrollIntoView({ block: 'center', behavior: 'instant' }); else done(); });
  const ends = ['wheel', 'touchstart', 'pointerdown', 'keydown', 'popstate'], timer = setTimeout(() => { done(); }, 5000);
  function done(): void { keep.disconnect(); clearTimeout(timer); ends.forEach((k) => { window.removeEventListener(k, done); }); }
  ends.forEach((k) => { window.addEventListener(k, done, { passive: true }); });
  keep.observe(art);
}
