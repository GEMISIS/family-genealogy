/* The sources of a story on its page (stories.ts), and of a life story on a person's (life-story.ts): the small raised
   numbers in the text, the list of them, and the way from one to the other and back.

   A number is a link to its entry, and an entry links back to every place that cites it. Following one moves the page
   there, marks what it leads to for a moment, and takes the focus along. Going to an entry is one step of the
   browser's history, so its Back button returns to the place in the text too; going back by the link on the page takes
   that same step back, so none are left behind. In a draft shown for review (several may stand on one page, or in a
   dialog), and on a person's page while it is being edited, nothing is written to the address. Both modes; nothing here
   asks the API for anything. */
import './ui.ts';
import { st, u, v } from './core.ts';
import { asSource, letterOf, numbered, onlyGeneral, whereOf } from './story-sources.ts';
import type { CitedSource, DraftSource } from './story-sources.ts';
import type { SourceMark } from './story-md.ts';
import { shortAddress } from './profile-life-core.ts';
import type { Source } from './types.ts';

const esc = u.esc;

/** What an article's marks and list are drawn from. */
export interface Cites {
  list: CitedSource[];
  /** the sources of the story as a whole */
  general: SourceMark[];
  /** the records by number, and those that come with a draft */
  known: Record<number, Source>;
  fresh: readonly DraftSource[];
  /** a draft shown for review */
  preview: boolean;
  /** the route of the page it is on ("s-the-mill-town", "p-kit-alder") */
  route: string;
  /** which mark of the story is drawn next */
  next: number;
}
export function citesFrom(marks: readonly SourceMark[], o: { general?: readonly SourceMark[]; known: Record<number, Source>; fresh?: readonly DraftSource[]; preview: boolean; route: string }): Cites {
  const list = numbered(marks);
  return { list, general: onlyGeneral(o.general || [], list), known: o.known, fresh: o.fresh || [], preview: o.preview, route: o.route, next: 0 };
}

function sourceOf(c: Pick<Cites, 'known' | 'fresh'>, mark: SourceMark): Source | null {
  if (typeof mark === 'number') return c.known[mark] || null;
  const d = c.fresh.find((x) => x.ref === mark);
  return d ? asSource(d) : null;
}
/* one that could not be read: in a draft its title may still be on its way */
function titleOf(c: Cites, mark: SourceMark): string {
  const s = sourceOf(c, mark);
  return s ? s.title : typeof mark === 'number' && c.preview ? 'Source ' + mark + ' of the family record' : 'A source that is no longer in the family record';
}
const entryId = (no: number): string => 'sto-source-' + no, markId = (at: number): string => 'sto-cite-' + at;
/* the read-only build's address is the page's own word: a link opened in a new tab opens the page */
const hrefOf = (c: Cites, id: string): string => '#' + (st.api || c.route === 's-' ? id : c.route);

/** The numbers of marks that stand together: "1, 2", raised, kept on the line of the word before them. */
export function marksHtml(c: Cites, marks: readonly SourceMark[]): string {
  if (!marks.length) return '';
  return '&#8288;<sup class="sto-refs">' + marks.map((m) => {
    const at = c.next++, x = c.list.find((y) => y.mark === m), no = x ? x.no : 0;
    return '<a class="sto-ref" role="doc-noteref" href="' + esc(hrefOf(c, entryId(no))) + '"' + (c.preview ? '' : ' id="' + markId(at) + '"') + ' data-cite="' + at + '" data-no="' + no + '" title="' + esc(titleOf(c, m)) + '" aria-label="Source ' + no + ': ' + esc(titleOf(c, m)) + '">' + no + '</a>';
  }).join('<span class="sto-ref-c">, </span>') + '</sup>';
}

export const UP = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
/* what an entry says of its source; the title leads to it, as everywhere on the site */
function entry(c: Cites, mark: SourceMark): string {
  const s = sourceOf(c, mark), title = titleOf(c, mark), url = s ? u.safeUrl(s.url) : '', where = s ? whereOf(s) : '', kept = typeof mark === 'number';
  return '<p class="sto-src-t">' + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(title) + ' <span class="sto-src-x" aria-hidden="true">↗</span><span class="sr"> (opens in a new tab)</span></a>' : esc(title)) + (kept ? '' : '<span class="badge">New source</span>') + '</p>' +
    (where ? '<p class="sto-src-w">' + esc(where) + '</p>' : '') + (url ? '<p class="sto-src-u">' + esc(c.preview ? shortAddress(url, Infinity) : url) + '</p>' : '') +
    (s && s.quote ? '<q>' + esc(s.quote) + '</q>' : '') + (s && s.says ? '<p class="sto-src-w">' + esc(s.says) + '</p>' : '') +
    (s && kept ? '<div class="sto-src-c">' + v.srcCopies(s) + '</div>' : '');
}
/* the files kept with a source, as everywhere on the site */
const files = (c: Cites, mark: SourceMark): string => { const s = sourceOf(c, mark); return s && typeof mark === 'number' && !c.preview && st.api && typeof v.filesBox === 'function' ? v.filesBox([s.n], 'of ' + s.title) : ''; };
const foot = (inner: string): string => (inner ? '<div class="sto-src-f">' + inner + '</div>' : '');
/* the way back to where it is cited: one link, or a, b, c. A place that is not drawn (the caption of a picture that is gone) has none */
function backs(c: Cites, x: CitedSource, body: string): string {
  const at = x.at.filter((k) => body.includes(' data-cite="' + k + '"')), link = (k: number, inner: string, label: string): string => '<a role="doc-backlink" href="' + esc(hrefOf(c, markId(k))) + '" data-back="' + k + '"' + (label ? ' aria-label="' + label + '"' : '') + '>' + inner + '</a>';
  if (!at.length) return '';
  if (at.length === 1) return '<p class="sto-src-b">' + link(at[0], UP + 'Back to the text', '') + '</p>';
  return '<p class="sto-src-b"><span>' + UP + 'Back to the text</span>' + at.map((k, i) => link(k, letterOf(i), 'Back to the text, place ' + letterOf(i))).join('') + '</p>';
}

/* the numbered list */
const listHtml = (c: Cites, body: string): string => (c.list.length ? '<ol>' + c.list.map((x) => '<li class="sto-src" tabindex="-1" data-source="' + x.no + '"' + (c.preview ? '' : ' id="' + entryId(x.no) + '"') + '><span class="n" aria-hidden="true">' + x.no + '</span><div>' + entry(c, x.mark) + foot(backs(c, x, body) + files(c, x.mark)) + '</div></li>').join('') + '</ol>' : '');
/** The sources of a life story, right after it: closed until one of its numbers, or its own line, is chosen. '' without
    any. `body`: the text as drawn. */
export const foldedSources = (c: Cites, body: string): string => (c.list.length ? '<details class="sto-srcs ls-srcs" data-fact="narrative-sources"><summary>Sources of this life story (' + c.list.length + ')</summary>' + listHtml(c, body) + '</details>' : '');
/** The end of a story: the sources it cites, in the order of their numbers, then those of the story as a whole. '' for
    a story with none. `body`: the text as drawn. */
export function sourcesHtml(c: Cites, body: string): string {
  if (!c.list.length && !c.general.length) return '';
  return '<section data-part="sources" class="sto-srcs"><h2>Sources</h2>' + listHtml(c, body) +
    (c.general.length ? (c.list.length ? '<h3>Also drawn on</h3>' : '') + '<ul>' + c.general.map((m) => '<li class="sto-src"><div>' + entry(c, m) + foot(files(c, m)) + '</div></li>').join('') + '</ul>' : '') + '</section>';
}

/* ---------- there and back ---------- */

/* what holds a text and its list: a story, or a person's page */
const artOf = (e: Element): HTMLElement | null => e.closest<HTMLElement>('.sto-art, article.person');
const page = (): HTMLElement | null => u.main.querySelector<HTMLElement>('.sto-art:not(.sto-preview), article.person');
/* a page being edited keeps the history to its editor (profile-edit.ts) */
const editing = (): boolean => document.body.classList.contains('pe-mode');
const entryOf = (art: HTMLElement | null, no: number): HTMLElement | null => (art ? art.querySelector<HTMLElement>('.sto-src[data-source="' + no + '"]') : null);
const placeOf = (art: HTMLElement | null, at: number): HTMLElement | null => (art ? art.querySelector<HTMLElement>('[data-cite="' + at + '"]') : null);

let unlit: (() => void) | null = null;
/** Moves the page to an element (opening what it is folded in), marks it for a moment and takes the focus there. */
export function moveTo(el: HTMLElement | null, now?: boolean): void {
  if (!el) return;
  const fold = el.closest('details');
  if (fold) fold.open = true;
  el.scrollIntoView({ block: 'center', behavior: now || u.reduced() ? 'instant' : 'smooth' });
  el.focus({ preventScroll: true });
  if (unlit) unlit();
  el.classList.add('sto-lit');
  const t = setTimeout(() => { if (unlit) unlit(); }, 2400);
  unlit = () => { clearTimeout(t); el.classList.remove('sto-lit'); unlit = null; };
}

/* the history: the step the text was left from says which mark (`stoAt`), the step at the list which entry (`stoTo`).
   `there`: this page is on that second step now. Other things put steps of their own on a page (the photo viewer), and
   coming back from one of those moves nothing. */
let there = false, came = false, wanted: number | null = null;
/* the mark a second number was followed from (the step before the list's still names the first) */
let last: number | null = null;
const state = (k: 'stoAt' | 'stoTo'): number | null => { const s: unknown = history.state, x: unknown = s && typeof s === 'object' ? Reflect.get(s, k) : null; return typeof x === 'number' ? x : null; };
const base = (): string => location.pathname + location.search;

document.addEventListener('click', (e) => {
  const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[data-cite], a[data-back]') : null, art = a ? artOf(a) : null;
  if (!a || !art || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  const live = art === page() && !editing();
  if (a.dataset.back !== undefined) {
    const at = Number(a.dataset.back);
    if (live && there && state('stoTo') !== null) { wanted = at; history.back(); } else moveTo(placeOf(art, at));
    return;
  }
  const at = Number(a.dataset.cite), no = Number(a.dataset.no);
  if (live) {
    /* a second number without going back first: Back then returns to this one */
    const old: unknown = history.state, from = { ...(old && typeof old === 'object' ? old : {}), stoAt: at }, hash = st.api ? '#' + entryId(no) : location.hash;
    if (there && state('stoTo') !== null) { last = at; history.replaceState({ stoTo: no }, '', base() + hash); }
    else { last = null; history.replaceState(from, ''); history.pushState({ stoTo: no }, '', base() + hash); }
    there = true; came = false;
  }
  moveTo(entryOf(art, no));
});
window.addEventListener('popstate', () => {
  const art = page(), at = state('stoAt'), no = state('stoTo');
  if (there && at !== null) {
    const to = wanted ?? last ?? at;
    there = false; came = true; wanted = last = null;
    /* after the browser has put the page back where it was */
    requestAnimationFrame(() => { requestAnimationFrame(() => { moveTo(placeOf(art, to)); }); });
  } else if (came && !there && no !== null) {
    there = true; came = false;
    requestAnimationFrame(() => { requestAnimationFrame(() => { moveTo(entryOf(art, no)); }); });
  }
});
/** The text has just been drawn as a page: an address that names one of its sources is followed. */
export function arrived(): void {
  const m = st.api ? /^#sto-source-(\d+)$/.exec(location.hash) : null;
  came = false; wanted = last = null;
  there = state('stoTo') !== null;
  if (m) moveTo(entryOf(page(), Number(m[1])), true);
}
