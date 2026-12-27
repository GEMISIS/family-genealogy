/* A person's life story (`narrative`), the part without a page: the block it is on the person's page, and what a change
   to it is sent with. It is one document in the format of a story (story-md.ts), at most `NARRATIVE_MAX` characters,
   whose first line may be the large summary line; it is drawn in the page's own looks for a heading and a quote, so a
   life story with nothing but words looks as it always has.

   Pure (tested without a page). life-story.ts draws it on the page, profile-story.ts edits it. */
import { NARRATIVE_MAX } from './md.ts';
import { marksOf, parseStory, renderStory, serialiseStory } from './story-md.ts';
import type { SourceMark, StoryDoc, StoryHooks } from './story-md.ts';
import { citedSources, sourceTrouble } from './story-sources.ts';
import type { DraftSource } from './story-sources.ts';
import type { ProfileChange, SourceRef } from './profile-core.ts';

export { NARRATIVE_MAX };
/** What is known of a new picture, as it is sent (stories-api.ts `NewPicture`, which needs a page). */
type NewPicture = NonNullable<ProfileChange['pictures']>[number];

/* ---------- on the page ---------- */

/** The narrative an answer carries: its markdown, null where the person has none, undefined where the answer says
    nothing of one (an older server or build: the page is drawn from the summary and the paragraphs). */
export function narrativeOf(person: object): string | null | undefined {
  const v: unknown = Reflect.get(person, 'narrative');
  return typeof v === 'string' ? v : v === null ? null : undefined;
}

const LOOKS: Pick<StoryHooks, 'heading' | 'quote'> = {
  heading: (html) => '<h2 class="p-story-h">' + html + '</h2>',
  quote: (paras, by) => { const said = paras.map((x) => '<blockquote>' + x + '</blockquote>').join(''); return by ? '<figure class="p-quote">' + said + '<figcaption>' + by + '</figcaption></figure>' : said; },
};
/** What a text points at when nothing can be looked up: the words stand, the rest is left out. */
export const WORDS_ONLY: StoryHooks = { person: () => '', sources: () => '', picture: () => '', card: () => '' };
/** A life story as HTML, in a person's page's looks. */
export const renderLife = (doc: StoryDoc, h: StoryHooks = WORDS_ONLY): string => renderStory(doc, { ...h, ...LOOKS });

const NONE = '<p class="note" data-fact="bio-none">No narrative has been written for this person yet.</p>';
const hash = (s: string): string => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) >>> 0; return h.toString(36); };

/** The part of a page between its header and the record: the narrative as one block where the answer has one, else
    `today` (the summary and the paragraphs, as they were). `sources`: what stands right after the block, given it as
    drawn. */
export function narrativeBlock(person: object, today: string, h?: StoryHooks, sources?: (body: string) => string): string {
  const md = narrativeOf(person);
  if (md === undefined) return today;
  const doc = parseStory(md || ''), body = renderLife(doc, h);
  /* `data-v`: after a save the block is drawn anew as one when anything in it changed (views.ts `patch`) */
  return (doc.length ? '<div class="p-story" data-fact="narrative" data-v="' + hash(md || '') + '">' + body + '</div>' + (sources ? sources(body) : '') : '') +
    /* a page with no words under its large line says so, as it did */
    (doc.some((b) => b.type !== 'big') ? '' : NONE);
}

/* ---------- a change to it ---------- */

/** The sources `now` cites that `was` did not: a change that brings one says with it how its writer knows. */
export function newlyCited(was: string | null, now: string): SourceMark[] {
  const had = marksOf(parseStory(was || ''));
  return marksOf(parseStory(now)).filter((m, i, all) => all.indexOf(m) === i && !had.includes(m));
}
/** The new pictures a text places, by their upload. */
export const newPictures = (md: string): string[] => parseStory(md).flatMap((b) => (b.type === 'picture' && b.ref.startsWith('upload:') ? [b.ref.slice(7)] : [])).filter((id, i, all) => all.indexOf(id) === i);
/** Two texts that say the same. */
export const sameStory = (a: string | null, b: string | null): boolean => (a || '') === (b || '') || serialiseStory(parseStory(a || '')) === serialiseStory(parseStory(b || ''));

export interface LifeStoryChange {
  was: string | null;
  /** null takes it away */
  now: string | null;
  /** the new sources of the draft, and the new pictures: only what the text uses is sent */
  fresh: readonly DraftSource[];
  pictures: readonly NewPicture[];
  /** "How do you know?", where it was asked */
  told: readonly SourceRef[];
  /** why, for one taken away */
  note?: string;
}
/** The request for it (`POST /api/people/{id}/profile/changes`), in the one place that knows its shape: new sources go
    along with the key of their marks (`ref`), and new pictures with what is known of them. A source of the record that
    the text cites for the first time is not said again: the server reads it there, and counts it as the answer. */
export function lifeStoryChange(x: LifeStoryChange): ProfileChange {
  const cited = newlyCited(null, x.now || ''), uploads = newPictures(x.now || '');
  const pictures = x.pictures.filter((p) => uploads.includes(p.uploadId));
  return {
    op: { op: 'fields', fields: { narrative: x.now }, was: { narrative: x.was } },
    sources: [...x.fresh.filter((d) => cited.includes(d.ref)), ...x.told],
    ...(pictures.length ? { pictures } : {}), ...(x.note ? { note: x.note } : {}),
  };
}

/** A refusal in the words of the popup: `list` is about the list of sources, `source` about "How do you know?". */
export function lifeStoryTrouble(e: { code?: string; message?: string }, sent: ProfileChange): { at: 'text' | 'list' | 'source'; msg: string } {
  const message = e.message || 'That could not be saved. Try again.', all = sent.sources || [], md = sent.op.op === 'fields' ? sent.op.fields.narrative || '' : '';
  const one = /^sources\[(\d+)\]/.exec(message), at = one ? all[Number(one[1])] : undefined;
  const src = e.code === 'source_required' || (e.code === 'invalid_source' && (!at || !('ref' in at))) ? null : sourceTrouble(e.code, message, all.map((s) => ({ title: 'title' in s ? s.title : '' })), citedSources(parseStory(md)));
  if (src) return src;
  const msg = message.replace(/^line \d+: /, '');
  return { at: e.code === 'source_required' || e.code === 'invalid_source' ? 'source' : 'text', msg: msg.charAt(0).toUpperCase() + msg.slice(1) };
}
