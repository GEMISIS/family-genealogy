/* A change to a life story on a review card (change-card.ts): what it changes, block by block, as the review of a story
   shows it (story-review.ts), each side with its pictures, its cards and the numbers its own reader would see; then the
   sources and the pictures that come and go. One written for the first time, or taken away, is shown whole. A long
   stretch shows its first lines, with "Show all". Never its markdown. */
import './ui.ts';
import { u } from './core.ts';
import { renderLife } from './life-md.ts';
import type { LifeStoryReview } from './profile-core.ts';
import { linkReview } from './review-links.ts';
import { waitingPictures } from './stories-api.ts';
import { parseStory } from './story-md.ts';
import type { SourceMark } from './story-md.ts';
import { originOf, part, picture, sideHooks, sourceChanges } from './story-review.ts';
import { pictureOf } from './photos-api.ts';
import { pictureSlot } from './story-needs.ts';
import { asSource, citedSources, draftSources } from './story-sources.ts';
import type { Media, Source } from './types.ts';

const esc = u.esc;
type Side = 'before' | 'after';

const isLife = (v: unknown): boolean => !!v && typeof v === 'object' && 'narrative' in v;
const textOf = (v: unknown): string => { const x: unknown = v && typeof v === 'object' ? Reflect.get(v, 'narrative') : ''; return typeof x === 'string' ? x : ''; };

/** What a change to a life story does to its links, for the line that sums it up ('' for none, or any other change). */
export const linksChanged = (item: { before: unknown; after: unknown }): string => (isLife(item.before) || isLife(item.after) ? linkReview(textOf(item.before), textOf(item.after)).words : '');

/** The rows of a change to a life story (`before` and `after` are `{narrative}`), or '' for any other change. */
export function storyRows(item: { before: unknown; after: unknown; lifeStory?: LifeStoryReview }): string {
  if (!isLife(item.before) && !isLife(item.after)) return '';
  const was = textOf(item.before), will = textOf(item.after), r = item.lifeStory, refs = r && r.refs;
  const fresh = draftSources(r && r.newSources), come = r ? r.newPictures : [], seen = waitingPictures(come.filter((p) => p.url));
  const sourceOf = (m: SourceMark): Source | null => { if (typeof m === 'number') return (refs && refs.sources[m]) || null; const d = fresh.find((x) => x.ref === m); return d ? asSource(d) : null; };
  const titleOf = (m: SourceMark): string => sourceOf(m)?.title || (typeof m === 'number' ? 'Source ' + m + ' of the family record' : 'A new source');
  const media = (id: string): Media | undefined => pictureOf(id) || (refs && refs.media[id]) || seen[id];
  /* the person asked about the words may not open a new picture before an administrator has: it is said, not shown */
  const unseen = (id: string, caption: string): string => (come.some((p) => p.id === id && !p.url) ? '<p class="sd-unseen"><b>A new picture</b>' + (caption ? '<span>' + caption + '</span>' : '') + '<small>An administrator looks at it before the family can see it.</small></p>' : '');
  const side = { before: { list: citedSources(parseStory(was)), general: [] }, after: { list: citedSources(parseStory(will)), general: [] } };
  const links = linkReview(was, will);

  /* the words of one stretch, on their side */
  const stretch = (md: string, k: Side): string => {
    const doc = parseStory(md), drawn = renderLife(doc, { ...sideHooks(side[k].list, titleOf, media, unseen), link: links[k] });
    /* a link that is marked is never folded away */
    const marked = drawn.includes(' lk-mark"'), cut = !marked && (md.length > 480 || doc.length > 4);
    return '<div class="rt-clamp p-story' + (cut ? ' rt-cut' : marked ? ' rt-open' : '') + '">' + drawn + '</div>' +
      '<button type="button" class="rt-all" aria-expanded="false"' + (cut ? '' : ' hidden') + '>Show all<span class="sr"> of this part of the life story, ' + k + ' the change</span></button>';
  };
  let html = '';
  if (!was || !will || !r) html = part('old', 'Before', was ? stretch(was, 'before') : '<p class="rt-none">Nothing was written yet.</p>') + part('new', 'After', will ? stretch(will, 'after') : '<p class="rt-none">The life story is taken away.</p>');
  else {
    const all = r.blocks;
    for (let i = 0; i < all.length; i++) {
      const b = all[i];
      if (b.op === 'changed') { html += '<div class="sd-pair">' + part('old', 'Before', stretch(b.before || '', 'before')) + part('new', 'After', stretch(b.after || '', 'after')) + '</div>'; continue; }
      /* neighbours of one kind are one stretch */
      const run = [b];
      while (i + 1 < all.length && all[i + 1].op === b.op) run.push(all[++i]);
      const text = (k: Side): string => run.map((x) => x[k] || '').join('\n\n');
      html += b.op === 'same' ? '<p class="sd-same">… ' + run.length + (run.length === 1 ? ' paragraph' : ' paragraphs') + ' the same …</p>'
        : b.op === 'added' ? part('add', 'Added', stretch(text('after'), 'after')) : part('del', 'Taken out', stretch(text('before'), 'before'));
    }
  }
  const small = (ids: readonly string[]): string => '<div class="sd-pics">' + ids.map((id) => {
    const n = come.find((p) => p.id === id), words = (m: Media | undefined): string => (n ? '<span class="badge">New picture</span> ' : '') + esc((m && m.caption) || (n && n.caption) || '') + (n ? originOf(m) : ''), m = media(id);
    return unseen(id, esc((n && n.caption) || '')) || (m ? picture(m, words(m)) : pictureSlot(id, (got) => picture(got, words(got))));
  }).join('') + '</div>';
  const pictures = r && r.pictures.added.length + r.pictures.removed.length ? '<section class="sd-field"><h4>Pictures</h4>' + (r.pictures.added.length ? part('add', 'Added', small(r.pictures.added)) : '') + (r.pictures.removed.length ? part('del', 'Taken out', small(r.pictures.removed)) : '') + '</section>' : '';
  requestAnimationFrame(fit);
  return '<div class="sd rt-cmp">' + html + pictures + sourceChanges(side.before, side.after, sourceOf, titleOf) + '</div>';
}

/* once a card is on the page: "Show all" only where something is cut off */
function fit(): void {
  document.querySelectorAll<HTMLElement>('.rt-clamp:not([data-fit])').forEach((el) => {
    if (!el.clientHeight) return;
    el.dataset.fit = '1';
    measure(el);
    /* a picture has no height until it is here */
    el.querySelectorAll('img').forEach((img) => { if (!img.complete) img.addEventListener('load', () => { measure(el); }, { once: true }); });
  });
}
function measure(el: HTMLElement): void {
  if (el.classList.contains('rt-open')) return;
  const over = el.scrollHeight > el.clientHeight + 4, more = el.nextElementSibling;
  el.classList.toggle('rt-cut', over);
  if (more instanceof HTMLElement) more.hidden = !over;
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
