/* A change to a life story on a review card (change-card.ts): the words as they would show, before and after,
   a few lines of each with "Show all". Never their markdown. */
import { parse, renderDoc } from './md.ts';

/* what is long enough to be cut off, before it can be measured (a card in a tab not yet shown) */
const long = (words: string, blocks: number): boolean => words.length > 280 || blocks > 3;

function side(label: string, md: unknown, none: string): string {
  const doc = typeof md === 'string' ? parse(md) : [];
  const head = '<div class="rt-side"><p class="rt-side-l">' + label + '</p>';
  if (!doc.length) return head + '<p class="rt-none">' + none + '</p></div>';
  const cut = long(String(md), doc.length);
  return head + '<div class="rt-clamp p-story' + (cut ? ' rt-cut' : '') + '">' + renderDoc(doc) + '</div>' +
    '<button type="button" class="rt-all" aria-expanded="false"' + (cut ? '' : ' hidden') + '>Show all<span class="sr"> of the life story ' + label.toLowerCase() + ' the change</span></button></div>';
}

/** The rows of a change to a life story (`before` and `after` are `{narrative}`), or '' for any other change. */
export function storyRows(item: { before: unknown; after: unknown }): string {
  const of = (v: unknown): { md: unknown } | null => (v && typeof v === 'object' && 'narrative' in v ? { md: v.narrative } : null);
  const b = of(item.before), a = of(item.after);
  if (!b && !a) return '';
  requestAnimationFrame(fit);
  return '<div class="rt-cmp">' + side('Before', b && b.md, 'Nothing was written yet.') + side('After', a && a.md, 'The life story is taken away.') + '</div>';
}

/* once a card is on the page: "Show all" only where something is cut off */
function fit(): void {
  document.querySelectorAll<HTMLElement>('.rt-clamp:not([data-fit])').forEach((el) => {
    if (!el.clientHeight) return;
    el.dataset.fit = '1';
    const over = el.scrollHeight > el.clientHeight + 4, more = el.nextElementSibling;
    el.classList.toggle('rt-cut', over);
    if (more instanceof HTMLElement) more.hidden = !over;
  });
}

document.addEventListener('click', (e) => {
  const b = e.target instanceof Element ? e.target.closest<HTMLElement>('.rt-all') : null;
  const text = b && b.previousElementSibling;
  if (!b || !text) return;
  const open = !text.classList.contains('rt-open');
  text.classList.toggle('rt-open', open);
  b.setAttribute('aria-expanded', String(open));
  if (b.firstChild) b.firstChild.nodeValue = open ? 'Show less' : 'Show all';
});
