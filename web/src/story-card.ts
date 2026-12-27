/* A change to a life story on a review card (change-card.ts): the text as it would show, before and after, each with
   its pictures, its cards and the numbers its own reader would see, a few lines of each with "Show all"; then the
   sources and the pictures that come and go, as the review of a story lists them (story-review.ts). Never its markdown.

   The titles of the record's sources are not in the answer: they are read once the card is on the page, and it is
   drawn again with them. */
import './ui.ts';
import { st, u } from './core.ts';
import { renderLife } from './life-md.ts';
import { storiesApi, waitingPictures } from './stories-api.ts';
import { parseStory, storyRefs } from './story-md.ts';
import type { SourceMark, StoryDoc } from './story-md.ts';
import { part, picture, sideHooks, sourceChanges } from './story-review.ts';
import { asSource, citedSources, draftSources, isKey } from './story-sources.ts';
import type { Media, Source } from './types.ts';

const esc = u.esc;

/** The part of a change this reads (`ProfileChangeItem`): `newSources` and `pictures` are what came with the draft. */
interface Item { id?: string; before: unknown; after: unknown; sources?: unknown; newSources?: unknown; pictures?: unknown }
/* titles read so far (null: the record has no such source), and the changes on the page that wait for some */
const titles = new Map<number, Source | null>(), waiting = new Map<string, Item>();

/* what is long enough to be cut off, before it can be measured (a card in a tab not yet shown) */
const long = (words: string, doc: StoryDoc): boolean => words.length > 280 || doc.length > 3 || doc.some((b) => b.type === 'picture');

const textOf = (v: unknown): string | null => { const x: unknown = v && typeof v === 'object' ? Reflect.get(v, 'narrative') : undefined; return typeof x === 'string' ? x : null; };
const isLife = (v: unknown): boolean => !!v && typeof v === 'object' && 'narrative' in v;

function draw(item: Item): string {
  const was = textOf(item.before), will = textOf(item.after), docs = { before: parseStory(was || ''), after: parseStory(will || '') };
  /* a source that came with the change has the key its marks have; how the sender knows otherwise is said below the card */
  const listed = Array.isArray(item.newSources) ? item.newSources : (Array.isArray(item.sources) ? item.sources : []).filter((s: unknown) => !!s && typeof s === 'object' && isKey(String(Reflect.get(s, 'ref') || '')));
  const fresh = draftSources(listed), extra = waitingPictures(item.pictures);
  const sourceOf = (m: SourceMark): Source | null => { if (typeof m === 'number') return titles.get(m) || null; const d = fresh.find((x) => x.ref === m); return d ? asSource(d) : null; };
  const titleOf = (m: SourceMark): string => sourceOf(m)?.title || (typeof m === 'number' ? 'Source ' + m + ' of the family record' : 'A new source');
  const media = (id: string): Media | undefined => st.M[id] || extra[id];
  const cited = { before: { list: citedSources(docs.before), general: [] }, after: { list: citedSources(docs.after), general: [] } };
  const side = (k: 'before' | 'after', label: string, md: string | null, none: string): string => {
    const doc = docs[k], head = '<div class="rt-side"><p class="rt-side-l">' + label + '</p>';
    if (!doc.length) return head + '<p class="rt-none">' + none + '</p></div>';
    const cut = long(md || '', doc);
    return head + '<div class="rt-clamp p-story' + (cut ? ' rt-cut' : '') + '">' + renderLife(doc, sideHooks(cited[k].list, titleOf, media)) + '</div>' +
      '<button type="button" class="rt-all" aria-expanded="false"' + (cut ? '' : ' hidden') + '>Show all<span class="sr"> of the life story ' + label.toLowerCase() + ' the change</span></button></div>';
  };
  const shown = { before: storyRefs(docs.before).media, after: storyRefs(docs.after).media };
  const come = shown.after.filter((id) => !shown.before.includes(id)), gone = shown.before.filter((id) => !shown.after.includes(id));
  const many = (ids: string[]): string => '<div class="sd-pics">' + ids.map((id) => picture(media(id), (extra[id] && !st.M[id] ? '<span class="badge">New picture</span> ' : '') + esc(media(id)?.caption || ''))).join('') + '</div>';
  const pictures = come.length || gone.length ? '<section class="sd-field"><h4>Pictures</h4>' + (come.length ? part('add', 'Added', many(come)) : '') + (gone.length ? part('del', 'Taken out', many(gone)) : '') + '</section>' : '';
  return side('before', 'Before', was, 'Nothing was written yet.') + side('after', 'After', will, 'The life story is taken away.') + pictures + sourceChanges(cited.before, cited.after, sourceOf, titleOf);
}

/** The rows of a change to a life story (`before` and `after` are `{narrative}`), or '' for any other change. */
export function storyRows(item: Item): string {
  if (!isLife(item.before) && !isLife(item.after)) return '';
  const wanted = [item.before, item.after].flatMap((v) => storyRefs(parseStory(textOf(v) || '')).sources).filter((n) => !titles.has(n)), id = item.id || '';
  if (wanted.length && id) waiting.set(id, item);
  requestAnimationFrame(() => { fit(); if (wanted.length && id) learn(id, wanted); });
  return '<div class="rt-cmp"' + (id ? ' data-life-change="' + esc(id) + '"' : '') + '>' + draw(item) + '</div>';
}
/* the titles have come: every place that shows the change says them */
function learn(id: string, wanted: number[]): void {
  storiesApi.sources(wanted).then((found) => {
    wanted.forEach((n) => { titles.set(n, found[n] || null); });
    const item = waiting.get(id);
    waiting.delete(id);
    if (!item) return;
    document.querySelectorAll<HTMLElement>('[data-life-change]').forEach((box) => {
      if (box.dataset.lifeChange !== id) return;
      const open = Array.from(box.querySelectorAll('.rt-clamp')).map((x) => x.classList.contains('rt-open'));
      box.innerHTML = draw(item);
      box.querySelectorAll<HTMLElement>('.rt-clamp').forEach((x, i) => { if (open[i]) toggle(x); });
      /* in the review, links open beside it (review.ts) */
      if (box.closest('.rv-dlg')) box.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => { a.target = '_blank'; a.rel = 'noopener'; });
    });
    fit();
  });
}

/* once a card is on the page: "Show all" only where something is cut off */
function fit(): void {
  document.querySelectorAll<HTMLElement>('.rt-clamp:not([data-fit])').forEach((el) => {
    if (!el.clientHeight) return;
    el.dataset.fit = '1';
    /* a picture has no height yet: what it stands in is cut off all the same */
    const over = !!el.querySelector('img') || el.scrollHeight > el.clientHeight + 4, more = el.nextElementSibling;
    if (el.classList.contains('rt-open')) return;
    el.classList.toggle('rt-cut', over);
    if (more instanceof HTMLElement) more.hidden = !over;
  });
}

function toggle(text: HTMLElement): void {
  const open = !text.classList.contains('rt-open'), b = text.nextElementSibling;
  text.classList.toggle('rt-open', open);
  if (!b) return;
  b.setAttribute('aria-expanded', String(open));
  if (b.firstChild) b.firstChild.nodeValue = open ? 'Show less' : 'Show all';
}
document.addEventListener('click', (e) => {
  const b = e.target instanceof Element ? e.target.closest<HTMLElement>('.rt-all') : null, text = b && b.previousElementSibling;
  if (text instanceof HTMLElement) toggle(text);
});
