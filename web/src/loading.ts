/* The half of the loading indicator that touches the page: `wait` and `whileLoading` draw what loading-core.ts
   times and words. Everything of the other half is passed on from here, so the rest of the app imports this file. */
import { LONG_WORDS, deliver, escHtml, indicatorHtml, track } from './loading-core.ts';
import type { Painter, Tracked, WaitOptions } from './loading-core.ts';
export * from './loading-core.ts';

/* the words go in a frame after the empty live region is on the page: a region added with its words already in it
   is not announced by every screen reader */
export function announce(root: ParentNode): void {
  const s = root.querySelector<HTMLElement>('.ld-words[data-words]');
  if (!s) return;
  const words = s.dataset.words || '';
  s.removeAttribute('data-words');
  const put = (): void => { s.textContent = words; };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { setTimeout(put, 30); }); else setTimeout(put, 30);
}

/* the wait each box has now, and what it drew: a newer one on the same box takes it over */
interface Drawn { kept: DocumentFragment | null; ind: HTMLElement | null; oldMin: string }
const owner = new WeakMap<Element, { w: Tracked; d: Drawn }>();

/** Shows the indicator in `box` if the wait lasts. → `stop`: call it when the data is here (or failed); it
    resolves when the box may be drawn. */
export function wait(box: HTMLElement, words: string, o: WaitOptions = {}): () => Promise<void> {
  const shape = o.shape || 'panel';
  const d: Drawn = { kept: null, ind: null, oldMin: '' };
  const before = owner.get(box), carry = !!before && before.w.shown() && !!before.d.ind && before.d.ind.parentNode === box;
  if (before) before.w.drop();
  if (carry && before) {
    /* the indicator is up already: it stays, with this wait's words, and the box's old content stays set aside */
    Object.assign(d, before.d);
    const s = d.ind && d.ind.querySelector<HTMLElement>('.ld-words');
    if (s && d.ind && !d.ind.classList.contains('ld-slow') && s.textContent !== words) s.textContent = words;
  }
  let { kept, ind, oldMin } = d;
  const keep = (): void => { d.kept = kept; d.ind = ind; d.oldMin = oldMin; };
  const painter: Painter = {
    show: () => {
      /* what the box held (the last page of a list, say) is set aside and put back if nothing replaces it */
      if (!o.over) { kept = document.createDocumentFragment(); while (box.firstChild) kept.appendChild(box.firstChild); }
      const t = document.createElement('template');
      t.innerHTML = indicatorHtml(words, shape, o.count, false, escHtml, o.over);
      ind = t.content.firstElementChild as HTMLElement;
      box.appendChild(t.content);
      if (o.height != null) { oldMin = box.style.minHeight; box.style.minHeight = typeof o.height === 'number' ? o.height + 'px' : o.height; }
      box.setAttribute('aria-busy', 'true');
      announce(box);
      keep();
    },
    long: () => {
      const s = ind && ind.querySelector<HTMLElement>('.ld-words');
      if (s) { s.removeAttribute('data-words'); s.textContent = o.long || LONG_WORDS; }
      if (ind) ind.classList.add('ld-slow');
    },
    hide: () => {
      if (ind && ind.parentNode === box) box.removeChild(ind);
      if (kept && !box.firstChild) box.appendChild(kept);
      if (o.height != null) box.style.minHeight = oldMin;
      kept = null; ind = null; keep();
      box.removeAttribute('aria-busy');
    },
  };
  const w = track(painter, o.clock, o.times, carry);
  owner.set(box, { w, d });
  return () => w.stop().then(() => { const now = owner.get(box); if (now && now.w === w) owner.delete(box); });
}

/** The answer of `p`, handed on once the indicator in `box` is gone (see the rules at the top). The one line a
    view adds: `u.whileLoading(box, 'Finding the people…', store.search(…), { shape: 'rows' }).then(draw, fail)`. */
export function whileLoading<T>(box: HTMLElement, words: string, p: Promise<T>, o: WaitOptions = {}): Promise<T> {
  return deliver(p, wait(box, words, o));
}
