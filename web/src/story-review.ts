/* What an administrator reads of a story that waits: the draft as it would read (`storyDraftPreview`), what a new
   version changes (`storyDiffView`, from `GET /api/admin/suggestions/{id}/story-diff`), and an idea for a story
   (`storyPitchCard`). The three give HTML and touch nothing. `storyReviews` puts the differences into the cards of
   the queue. Everything a member or an assistant wrote is escaped. The people and pictures they name are asked for by
   id (story-needs.ts): before a comparison is drawn, or, for a card built at once, into places left for them. */
import './ui.ts';
import { A, st, u } from './core.ts';
import { api } from './store.ts';
import { shortAddress, drawnSize, sizeAttrs } from './profile-life-core.ts';
import { addressLine, linkReview } from './review-links.ts';
import { draftOf, proposedOf, storiesApi, waitingPictures } from './stories-api.ts';
import { previewOf } from './stories.ts';
import { pictureOf } from './photos-api.ts';
import { nameSlot, needDrawing, pictureSlot } from './story-needs.ts';
import { parseStory, renderStory } from './story-md.ts';
import type { SourceMark, StoryHooks } from './story-md.ts';
import { asSource, citedSources, draftSources, lineOf, onlyGeneral, withoutTwins } from './story-sources.ts';
import type { CitedSource } from './story-sources.ts';
import type { Media, Source, Suggestion } from './types.ts';

const esc = u.esc;

/** `GET /api/admin/suggestions/{id}/story-diff`. */
export interface StoryReview {
  slug: string;
  /** false: it is a new story */
  replaces: boolean;
  baseVersion: string | null;
  currentVersion: string | null;
  /** the story has changed since this was written */
  stale: boolean;
  /** the research has newer text for it that the site does not show */
  researchWaiting: boolean;
  diff: {
    fields: { name: string; before: string | string[] | null; after: string | string[] | null }[];
    blocks: { op: 'same' | 'added' | 'removed' | 'changed'; before?: string; after?: string }[];
    words: { before: number; after: number };
  };
  /** the new sources that come with it: the marks of each have its `ref` as their key */
  newSources?: { ref?: string; title: string; url?: string; citation?: string }[];
  /** the general sources of the story, as it is and as it would be */
  generalSources?: { before: number[]; after: number[] };
}
/** What a story cites and draws on, before and after, numbered as each would show them. */
function sourcesOf(r: StoryReview, known: Record<number, Source> = {}): Record<'before' | 'after', SourceSide> {
  const g = r.diff.fields.find((f) => f.name === 'generalSources');
  const side = (k: 'before' | 'after'): SourceSide => {
    /* the blocks of each side, together, are the whole of its text */
    const list = citedSources(parseStory(r.diff.blocks.map((b) => b[k]).filter((x) => x !== undefined).join('\n\n'))), told: unknown = r.generalSources ? r.generalSources[k] : g ? g[k] : [];
    const general: SourceMark[] = (Array.isArray(told) ? told : []).map(Number).filter((n) => n > 0);
    const fresh = k === 'after' ? withoutTwins(draftSources(r.newSources), [...list.map((c) => c.mark), ...general], known).map((d) => d.ref) : [];
    return { list, general: onlyGeneral([...general, ...fresh], list) };
  };
  return { before: side('before'), after: side('after') };
}
/** The numbers of the record's sources that a review names, for reading their titles. */
export function reviewSources(r: StoryReview): number[] {
  const s = sourcesOf(r);
  return [s.before, s.after].flatMap((x) => [...x.list.map((c) => c.mark), ...x.general]).filter((m, i, l): m is number => typeof m === 'number' && l.indexOf(m) === i);
}

/** A draft as the story would read: `draft` is what the suggestion proposes (`proposed`, or its `story`), in either
    form. At once and from what is in memory: `v.storyPreview(draft, box)` draws the same into a box, wires its
    pictures, and adds the places, journeys and sources it names when they arrive. */
export function storyDraftPreview(draft: unknown): string { return previewOf(draft); }

const FIELD: Record<string, string> = { title: 'Title', kicker: 'The line above the title', dek: 'The line about it', hero: 'Cover picture', people: 'People in the story', branch: 'Part of the family', side: 'Side of the family' };
const CARD: Record<string, string> = { person: 'Card of a person', place: 'Card of a place to visit', journey: 'Card of a journey' };
/** A picture as a change shows it, small. */
export const picture = (m: Media | undefined, caption: string): string => (m ? '<figure class="sd-pic"><img src="' + esc(u.img(m)) + '" alt="' + esc(m.caption || '') + '" loading="lazy">' + (caption ? '<figcaption>' + caption + '</figcaption>' : '') + '</figure>' : '<p class="note">A picture that is not there any more</p>');
/** The same for a picture by its id: `found` is what came with the change, else it is the record's. */
export const pictureBy = (id: string, caption: string, found: (id: string) => Media | undefined): string => {
  const m = found(id);
  return m ? picture(m, caption) : pictureSlot(id, (got) => picture(got, caption));
};

/** Whose a new picture is and where it was found, when it came from the web: what an administrator judges it by. */
export const originOf = (m: Media | undefined): string => {
  const page = m ? u.safeUrl(m.page_url) : '';
  return (m && m.credit ? '<span class="sd-from">Credit: ' + esc(m.credit) + '</span>' : '') + (page ? '<span class="sd-from">Found on <a href="' + esc(page) + '" target="_blank" rel="noopener noreferrer">' + esc(shortAddress(page)) + '</a></span>' : '');
};
/** The new pictures of a story that say where they come from, each with it ('' when none does: a member's own photographs). */
export function picturesFrom(list: unknown): string {
  const from = Object.values(waitingPictures(list)).filter((m) => originOf(m));
  return from.length ? '<div class="sd"><section class="sd-field"><h4>New pictures, and where they come from</h4><div class="sd-pics">' + from.map((m) => '<figure class="sd-pic"><img src="' + esc(u.img(m)) + '" alt="' + esc(m.caption || '') + '"' + sizeAttrs(drawnSize(m.w, m.h, 130)) + '><figcaption>' + esc(m.caption || '') + originOf(m) + '</figcaption></figure>').join('') + '</div></section></div>' : '';
}

/** How one side of a change is drawn, before or after: its pictures small, its cards as a line that names them, and the
    numbers its reader would see (`list`: the sources it cites). `unseen`: what stands for a picture this reader may not
    open yet. */
export function sideHooks(list: readonly CitedSource[], titleOf: (m: SourceMark) => string, media: (id: string) => Media | undefined, unseen?: (id: string, caption: string) => string): StoryHooks {
  return {
    person: (id) => (A.absent(id) ? '' : '#p-' + id),
    sources: (marks) => '&#8288;<sup class="sto-refs">' + marks.map((m) => { const c = list.find((x) => x.mark === m); return '<span title="' + esc(titleOf(m)) + '"><span class="sr">source </span>' + (c ? c.no : '') + '</span>'; }).join(', ') + '</sup>',
    picture: (ref, caption) => { const id = ref.replace(/^picture:/, ''); return (unseen && unseen(id, caption)) || pictureBy(id, caption, media); },
    card: (kind, id, note) => '<p class="sd-card"><b>' + CARD[kind] + '</b> ' + (kind === 'person' ? nameSlot(id) : esc(id.replace(/[-_]+/g, ' '))) + (note ? ': ' + esc(note) : '') + '</p>',
  };
}
/** One part of a change, named. */
export const part = (kind: 'add' | 'del' | 'old' | 'new', label: string, inner: string): string => '<div class="sd-part sd-' + kind + '"><p class="sd-l">' + label + '</p>' + inner + '</div>';
/** One side of the sources a text cites (numbered) and draws on. */
export interface SourceSide { list: CitedSource[]; general: SourceMark[] }
/** The sources that come and go with a change, each with the number it has on its side; '' where none do. */
export function sourceChanges(before: SourceSide, after: SourceSide, sourceOf: (m: SourceMark) => Source | null, titleOf: (m: SourceMark) => string): string {
  const all = (s: SourceSide): SourceMark[] => [...s.list.map((c) => c.mark), ...s.general], was = all(before), will = all(after);
  const item = (m: SourceMark, side: SourceSide): string => {
    const c = side.list.find((x) => x.mark === m), s = sourceOf(m), url = s ? u.safeUrl(s.url) : '';
    /* the whole address stands above: the line under it does not say the site again */
    const where = s ? lineOf(url ? { ...s, url: undefined } : s) : '';
    return '<li><span class="n">' + (c ? c.no : '') + '</span><span>' + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(titleOf(m)) + '</a>' : esc(titleOf(m))) + (typeof m === 'string' ? '<span class="badge">New to the record</span>' : '') + (url ? addressLine(url) : '') + (where ? '<small>' + esc(where) + '</small>' : '') + (c ? '' : '<small>Also drawn on (no number in the text)</small>') + '</span></li>';
  };
  const come = will.filter((m) => !was.includes(m)), gone = was.filter((m) => !will.includes(m)), list = (l: SourceMark[], side: SourceSide): string => '<ul class="sd-srcs">' + l.map((m) => item(m, side)).join('') + '</ul>';
  return come.length || gone.length ? '<section class="sd-field"><h4>Sources</h4>' + (come.length ? part('add', 'Added', list(come, after)) : '') + (gone.length ? part('del', 'Taken out', list(gone, before)) : '') + '</section>' : '';
}

/** What a new version changes: the lines beside the text, then the text, before and after. `pictures`: the new
    pictures that wait with it (`proposed.pictures`); `known`: the sources of the record it names, by number. */
export function storyDiffView(r: StoryReview, pictures?: unknown, known: Record<number, Source> = {}): string {
  const srcs = sourcesOf(r, known), fresh = draftSources(r.newSources);
  const sourceOf = (m: SourceMark): Source | null => { if (typeof m === 'number') return known[m] || null; const d = fresh.find((x) => x.ref === m); return d ? asSource(d) : null; };
  const titleOf = (m: SourceMark): string => sourceOf(m)?.title || (typeof m === 'number' ? 'Source ' + m + ' of the family record' : 'A new source');
  const waiting = waitingPictures(pictures), media = (id: string): Media | undefined => pictureOf(id) || waiting[id];
  /* the blocks of each side, together, are the whole of its text */
  const whole = (side: 'before' | 'after'): string => r.diff.blocks.map((b) => b[side]).filter((x) => x !== undefined).join('\n\n');
  const links = linkReview(whole('before'), whole('after'));
  const text = (md: string | undefined, side: 'before' | 'after'): string => '<div class="sd-text">' + renderStory(parseStory(md || ''), { ...sideHooks(srcs[side].list, titleOf, media), link: links[side] }) + '</div>';
  const value = (name: string, val: string | string[] | null): string => {
    if (!val || !val.length) return '<p class="note">Nothing</p>';
    if (name === 'hero') return pictureBy(String(val), '', media);
    if (name === 'branch') return '<p>' + esc(st.GROUP[String(val)]?.label || String(val)) + '</p>';
    if (name === 'side') return '<p>' + esc(u.sideNames()[String(val)] || String(val)) + '</p>';
    return '<p>' + (Array.isArray(val) ? val.map((id) => nameSlot(id)).join(', ') : esc(val)) + '</p>';
  };
  const sources = sourceChanges(srcs.before, srcs.after, sourceOf, titleOf);
  const { blocks, words } = r.diff, fields = r.diff.fields.filter((f) => f.name !== 'generalSources');
  let html = '<div class="sd">';
  if (r.stale) html += '<p class="sd-warn"><b>The story has changed since this was written.</b> What follows is this version against the story as it is now, so some of it may undo a later change.</p>';
  if (r.researchWaiting) html += '<p class="note">The family’s research also has newer text for this story, which the site does not show.</p>';
  const at = r.replaces ? st.stories.find((x) => x.slug === r.slug) : undefined;
  html += '<p class="note">' + (r.replaces ? 'A change to <a href="#s-' + esc(r.slug) + '">' + esc(at ? at.title : r.slug) + '</a>. The story has ' + words.before + ' words now and would have ' + words.after + '.' : 'A new story of ' + words.after + ' words.') + '</p>';
  if (links.words) html += '<p class="lk-sum">' + esc(links.words) + '.</p>';
  fields.forEach((f) => { html += '<section class="sd-field"><h4>' + esc(FIELD[f.name] || f.name) + '</h4>' + (r.replaces || f.before ? part('old', 'Before', value(f.name, f.before)) : '') + part('new', r.replaces ? 'After' : 'New', value(f.name, f.after)) + '</section>'; });
  if (!fields.length && !sources && blocks.every((b) => b.op === 'same')) return html + '<p class="note">Nothing would change: the story reads like this already.</p></div>';
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.op === 'same') {
      let n = 1;
      while (i + 1 < blocks.length && blocks[i + 1].op === 'same') { n++; i++; }
      html += '<p class="sd-same">… ' + n + (n === 1 ? ' paragraph' : ' paragraphs') + ' the same …</p>';
    } else if (b.op === 'added') html += part('add', 'Added', text(b.after, 'after'));
    else if (b.op === 'removed') html += part('del', 'Taken out', text(b.before, 'before'));
    else html += '<div class="sd-pair">' + part('old', 'Before', text(b.before, 'before')) + part('new', 'After', text(b.after, 'after')) + '</div>';
  }
  return html + sources + '</div>';
}

/** An idea for a story (`kind: "story-pitch"`): what it would tell, why it is a good read, who is in it. '' when it carries none. */
export function storyPitchCard(s: { proposed?: Record<string, unknown> }): string {
  const x: unknown = s.proposed ? s.proposed.pitch : null;
  if (!x || typeof x !== 'object') return '';
  const get = (k: string): string => { const val: unknown = Reflect.get(x, k); return typeof val === 'string' ? val.trim() : ''; };
  const ids: unknown = Reflect.get(x, 'people'), who = (Array.isArray(ids) ? ids : []).filter((id): id is string => typeof id === 'string');
  const row = (label: string, html: string): string => (html ? '<dt>' + label + '</dt><dd>' + html + '</dd>' : ''), slug = get('relatedStory'), related = st.stories.find((y) => y.slug === slug);
  const wrote = get('writtenAs');
  const on: unknown = Reflect.get(x, 'drawsOn'), draws = Array.isArray(on) ? on.filter((d): d is string => typeof d === 'string') : [];
  return '<div class="sp-card"><p class="sp-idea">' + esc(get('pitch')) + '</p><dl class="sp-facts">' +
    row('Why it is a good read', esc(get('why'))) +
    row('Who is in it', who.map((id) => nameSlot(id, true)).join(', ')) +
    row('What it would draw on', draws.length ? '<ul>' + draws.map((d) => '<li>' + esc(d) + '</li>').join('') + '</ul>' : esc(get('drawsOn'))) + row('How it might begin', esc(get('opening'))) +
    row('Beside the story', slug ? '<a href="#s-' + esc(slug) + '">' + esc(related ? related.title : slug) + '</a>' : '') +
    row('Written as', wrote ? '<a href="#s-' + esc(wrote) + '">' + esc(st.stories.find((y) => y.slug === wrote)?.title || wrote) + '</a>' : '') + '</dl></div>';
}

/** The body of a story's card in the administrators' queue: an idea as an idea, a draft with a place for what it
    changes; '' for every other kind of suggestion. */
export function storyCardBody(s: Suggestion): string {
  if ((s.kind as string) === 'story-pitch') return storyPitchCard(s);
  if (s.kind !== 'story' || !draftOf(s)) return '';
  const changes = s.status === 'pending' && !!s.proposed && typeof s.proposed.base === 'string', from = s.status === 'pending' && s.proposed ? picturesFrom(s.proposed.pictures) : '';
  /* a new version is read by what it changes; the whole of it is a press away */
  /* a new story has no difference to read: what its links are is said here */
  const fresh = s.status === 'pending' && !changes ? linkReview('', String((draftOf(s) as { markdown?: unknown }).markdown || '')).words : '';
  return (fresh ? '<p class="lk-sum">' + esc(fresh) + '.</p>' : '') + from + (changes ? '<div class="sd-wait" data-story-diff="' + esc(s.id) + '"><p class="note" role="status">Looking at what it changes…</p></div><details class="sd-whole"><summary>The whole story as it would read</summary>' + A.suggestionBody(s) + '</details>' : A.suggestionBody(s));
}
/* everyone and every picture a comparison names, before it is drawn */
function needsOf(r: StoryReview, pictures: unknown): Promise<void> {
  const texts = r.diff.blocks.flatMap((b) => [b.before, b.after]), sides = r.diff.fields.flatMap((f) => [f.before, f.after].map((val) => (f.name === 'people' && Array.isArray(val) ? { people: val } : f.name === 'hero' && typeof val === 'string' ? { hero: val } : null)));
  return needDrawing([...texts, ...sides], { waiting: waitingPictures(pictures) });
}
/** Fills the places `storyCardBody` left under `root` with what each new version changes. */
export function storyReviews(root: ParentNode, list: readonly Suggestion[]): void {
  root.querySelectorAll<HTMLElement>('[data-story-diff]').forEach((box) => {
    const s = list.find((x) => x.id === box.dataset.storyDiff);
    if (!s) return;
    api<StoryReview>('GET', '/api/admin/suggestions/' + encodeURIComponent(s.id) + '/story-diff').then((got) => {
      const r: StoryReview = { ...got, newSources: got.newSources ?? draftSources(proposedOf(s).newSources) };
      return Promise.all([storiesApi.sources(reviewSources(r)), needsOf(r, s.proposed ? s.proposed.pictures : null)]).then(([known]) => { if (box.isConnected) box.innerHTML = storyDiffView(r, s.proposed ? s.proposed.pictures : null, known); });
    }).then(null,
      (e: Error) => { if (box.isConnected) box.innerHTML = '<p class="field-err">What it changes could not be read: ' + esc(e.message) + '</p>'; });
  });
}
