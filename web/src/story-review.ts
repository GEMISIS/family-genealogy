/* What an administrator reads of a story that waits: the draft as it would read (`storyDraftPreview`), what a new
   version changes (`storyDiffView`, from `GET /api/admin/suggestions/{id}/story-diff`), and an idea for a story
   (`storyPitchCard`). The three give HTML and touch nothing. `storyReviews` puts the differences into the cards of
   the queue. Everything a member or an assistant wrote is escaped. */
import './ui.ts';
import { A, st, u } from './core.ts';
import { api } from './store.ts';
import { draftOf, waitingPictures } from './stories-api.ts';
import { previewOf } from './stories.ts';
import { parseStory, renderStory } from './story-md.ts';
import type { StoryHooks } from './story-md.ts';
import type { Media, Suggestion } from './types.ts';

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
}

/** A draft as the story would read: `draft` is what the suggestion proposes (`proposed`, or its `story`), in either
    form. At once and from what is in memory: `v.storyPreview(draft, box)` draws the same into a box, wires its
    pictures, and adds the places, journeys and sources it names when they arrive. */
export function storyDraftPreview(draft: unknown): string { return previewOf(draft); }

const FIELD: Record<string, string> = { title: 'Title', kicker: 'The line above the title', dek: 'The line about it', hero: 'Cover picture', people: 'People in the story', branch: 'Part of the family', side: 'Side of the family' };
const CARD: Record<string, string> = { person: 'Card of a person', place: 'Card of a place to visit', journey: 'Card of a journey' };
const picture = (m: Media | undefined, caption: string): string => (m ? '<figure class="sd-pic"><img src="' + esc(u.img(m)) + '" alt="' + esc(m.caption || '') + '" loading="lazy">' + (caption ? '<figcaption>' + caption + '</figcaption>' : '') + '</figure>' : '<p class="note">A picture that is not there any more</p>');

/** What a new version changes: the lines beside the text, then the text, before and after. `pictures`: the new
    pictures that wait with it (`proposed.pictures`). */
export function storyDiffView(r: StoryReview, pictures?: unknown): string {
  const waiting = waitingPictures(pictures), media = (id: string): Media | undefined => st.M[id] || waiting[id];
  const hooks: StoryHooks = {
    person: (id) => (st.P[id] ? '#p-' + id : ''),
    source: (n) => '<sup class="sd-src" title="Source ' + n + '">' + n + '</sup>',
    picture: (ref, caption) => picture(media(ref.replace(/^picture:/, '')), caption),
    card: (kind, id, note) => '<p class="sd-card"><b>' + CARD[kind] + '</b> ' + esc(kind === 'person' ? st.P[id]?.name || id : id.replace(/[-_]+/g, ' ')) + (note ? ': ' + esc(note) : '') + '</p>',
  };
  const text = (md: string | undefined): string => '<div class="sd-text">' + renderStory(parseStory(md || ''), hooks) + '</div>';
  const part = (kind: 'add' | 'del' | 'old' | 'new', label: string, inner: string): string => '<div class="sd-part sd-' + kind + '"><p class="sd-l">' + label + '</p>' + inner + '</div>';
  const value = (name: string, val: string | string[] | null): string => {
    if (!val || !val.length) return '<p class="note">Nothing</p>';
    if (name === 'hero') return picture(media(String(val)), '');
    if (name === 'branch') return '<p>' + esc(st.GROUP[String(val)]?.label || String(val)) + '</p>';
    if (name === 'side') return '<p>' + esc(u.sideNames()[String(val)] || String(val)) + '</p>';
    return '<p>' + esc(Array.isArray(val) ? val.map((id) => st.P[id]?.name || id).join(', ') : val) + '</p>';
  };
  const { fields, blocks, words } = r.diff;
  let html = '<div class="sd">';
  if (r.stale) html += '<p class="sd-warn"><b>The story has changed since this was written.</b> What follows is this version against the story as it is now, so some of it may undo a later change.</p>';
  if (r.researchWaiting) html += '<p class="note">The family’s research also has newer text for this story, which the site does not show.</p>';
  const at = r.replaces ? st.stories.find((x) => x.slug === r.slug) : undefined;
  html += '<p class="note">' + (r.replaces ? 'A change to <a href="#s-' + esc(r.slug) + '">' + esc(at ? at.title : r.slug) + '</a>. The story has ' + words.before + ' words now and would have ' + words.after + '.' : 'A new story of ' + words.after + ' words.') + '</p>';
  fields.forEach((f) => { html += '<section class="sd-field"><h4>' + esc(FIELD[f.name] || f.name) + '</h4>' + (r.replaces || f.before ? part('old', 'Before', value(f.name, f.before)) : '') + part('new', r.replaces ? 'After' : 'New', value(f.name, f.after)) + '</section>'; });
  if (!fields.length && blocks.every((b) => b.op === 'same')) return html + '<p class="note">Nothing would change: the story reads like this already.</p></div>';
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.op === 'same') {
      let n = 1;
      while (i + 1 < blocks.length && blocks[i + 1].op === 'same') { n++; i++; }
      html += '<p class="sd-same">… ' + n + (n === 1 ? ' paragraph' : ' paragraphs') + ' the same …</p>';
    } else if (b.op === 'added') html += part('add', 'Added', text(b.after));
    else if (b.op === 'removed') html += part('del', 'Taken out', text(b.before));
    else html += '<div class="sd-pair">' + part('old', 'Before', text(b.before)) + part('new', 'After', text(b.after)) + '</div>';
  }
  return html + '</div>';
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
    row('Who is in it', who.map((id) => (st.P[id] ? '<a href="#p-' + esc(id) + '">' + esc(st.P[id].name) + '</a>' : esc(id))).join(', ')) +
    row('What it would draw on', draws.length ? '<ul>' + draws.map((d) => '<li>' + esc(d) + '</li>').join('') + '</ul>' : esc(get('drawsOn'))) + row('How it might begin', esc(get('opening'))) +
    row('Beside the story', slug ? '<a href="#s-' + esc(slug) + '">' + esc(related ? related.title : slug) + '</a>' : '') +
    row('Written as', wrote ? '<a href="#s-' + esc(wrote) + '">' + esc(st.stories.find((y) => y.slug === wrote)?.title || wrote) + '</a>' : '') + '</dl></div>';
}

/** The body of a story's card in the administrators' queue: an idea as an idea, a draft with a place for what it
    changes; '' for every other kind of suggestion. */
export function storyCardBody(s: Suggestion): string {
  if ((s.kind as string) === 'story-pitch') return storyPitchCard(s);
  if (s.kind !== 'story' || !draftOf(s)) return '';
  const changes = s.status === 'pending' && !!s.proposed && typeof s.proposed.base === 'string';
  /* a new version is read by what it changes; the whole of it is a press away */
  return changes ? '<div class="sd-wait" data-story-diff="' + esc(s.id) + '"><p class="note" role="status">Looking at what it changes…</p></div><details class="sd-whole"><summary>The whole story as it would read</summary>' + A.suggestionBody(s) + '</details>' : A.suggestionBody(s);
}
/** Fills the places `storyCardBody` left under `root` with what each new version changes. */
export function storyReviews(root: ParentNode, list: readonly Suggestion[]): void {
  root.querySelectorAll<HTMLElement>('[data-story-diff]').forEach((box) => {
    const s = list.find((x) => x.id === box.dataset.storyDiff);
    if (!s) return;
    api<StoryReview>('GET', '/api/admin/suggestions/' + encodeURIComponent(s.id) + '/story-diff').then((r) => { if (box.isConnected) box.innerHTML = storyDiffView(r, s.proposed ? s.proposed.pictures : null); },
      (e: Error) => { if (box.isConnected) box.innerHTML = '<p class="field-err">What it changes could not be read: ' + esc(e.message) + '</p>'; });
  });
}
