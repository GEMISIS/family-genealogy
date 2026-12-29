/* A change to a page, as a card: the one way it is shown wherever someone follows it — the person's inbox ("Changes
   to your page", approvals.ts), the administrators' approved and rejected lists (admin.ts) and My suggestions
   (account.ts). The words are profile-core.ts (`changeRows`, `outcomeOf`, `reasonProblem`), tested without a page.

     who suggested it, on whose page, when
     the part of the page now, and as it would be   ("Date of birth  1984 → 3 May 1984")
     how they know (the sources as links and lines), "Unverified: their own word" where that is all there is
     who has agreed, who is expected to answer

   Deciding is done in one place, the review (review.ts), which draws its pieces from the same parts. */
import './ui.ts';
import { u } from './core.ts';
import { changeRows, outcomeOf, sentWhen } from './profile-core.ts';
import { lifeChangePicture, lifeChangePictureSize } from './profile-life-core.ts';
import type { ProfileChangeItem } from './profile-core.ts';
import { linksChanged, storyRows } from './story-card.ts';
import { addressLine } from './review-links.ts';
import { citedHtml, howHtml, howList, howWords } from './source-check.ts';

const esc = u.esc;

/** The tidy form of a change to a page that the API gives a suggestion of kind `profile` (null for any other). */
export function profileOf(s: { kind?: string }): ProfileChangeItem | null {
  const x: unknown = Reflect.get(s, 'profile');
  return s.kind === 'profile' && !!x && typeof x === 'object' && 'before' in x && 'summary' in x ? (x as ProfileChangeItem) : null;
}

export type CardMode = 'inbox' | 'admin' | 'mine';
export interface CardOptions {
  mode: CardMode;
  /** the reader's own person (their page is "your page") */
  me?: string | null;
  /** in the inbox: a button that opens the review at this change (approvals.ts); a quiet one where a button for all stands above */
  open?: 'main' | 'quiet';
}

const first = (p: { name?: string } | null | undefined): string => String((p && p.name) || '').trim().split(/\s+/)[0] || '';
const cardId = (id: string): string => 'cc-' + id.replace(/[^A-Za-z0-9_-]/g, '_');

/** What changed, before → after, one row per part ('' when the change has no rows to show). */
export function rowsHtml(item: ProfileChangeItem): string {
  /* a life story is shown as it would read, not as a row (story-card.ts) */
  const story = storyRows(item);
  if (story) return story;
  const rows = changeRows(item);
  const row = (r: { label: string; before: string; after: string; url?: string }): string => {
    const url = u.safeUrl(r.url), words = url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(r.after) + '</a>' : esc(r.after);
    const was = r.before ? '<s class="cc-was"><span class="sr">Before: </span>' + esc(r.before) + '</s>' : '';
    const now = r.after ? '<b class="cc-now"><span class="sr">' + (r.before ? 'After: ' : 'Added: ') + '</span>' + words + '</b>' : '<span class="cc-gone">taken away</span>';
    return '<div class="cc-row"><dt>' + esc(r.label) + '</dt><dd>' + (r.before && r.after ? was + '<span class="cc-arrow" aria-hidden="true">→</span>' + now : r.before ? was + ' ' + now : now + ' <span class="cc-new">new</span>') + '</dd></div>';
  };
  const pic = lifeChangePicture(item);
  return (pic ? '<img class="ple-preview" src="' + esc(pic) + '" alt="The picture this is about"' + lifeChangePictureSize(item) + '>' : '') + (rows.length ? '<dl class="cc-rows">' + rows.map(row).join('') + '</dl>' : '');
}

/** How they know: the sources as a list, or (`folded`) their count, which opens. */
export function sourcesHtml(item: ProfileChangeItem, folded?: boolean): string {
  const all = item.sourceLines || [], put = item.lifeStory ? item.lifeStory.sources.added.map((n) => item.lifeStory!.refs.sources[n]?.title) : [];
  /* those a life story cites are listed with it already, with their numbers (story-card.ts) */
  const lines = item.lifeStory ? all.filter((l) => !l.ref && !put.includes(l.title)) : all;
  const drawn = item.lifeStory ? howList(all.filter((l) => !lines.includes(l))) : '';
  if (all.length && !lines.length) return drawn;
  /* a picture from the web says where it was found: that is its source */
  if (!lines.length && lifeChangePicture(item) && !!item.after && typeof item.after === 'object' && 'page' in item.after) return '';
  if (!lines.length) return item.state === 'waiting' && !item.removal && !lifeChangePicture(item) && !/remov|taken/i.test(item.summary) ? '<p class="note">No source was given.</p>' : '';
  const list = '<ul>' + lines.map((l) => {
    const url = u.safeUrl(l.url);
    /* the title is the sender's own label: the address says where it really goes */
    return '<li>' + (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(l.title) + '</a>' + addressLine(url) : '<span>' + esc(l.title) + '</span>') + (l.citation && !/^Source \d+$/.test(l.citation) ? '<small>' + esc(l.citation) + '</small>' : '') + (l.quote ? '<q>' + esc(l.quote) + '</q>' : '') + howHtml(l) + '</li>';
  }).join('') + '</ul>';
  /* folded, but not over something that wants a second look (source-check.ts) */
  return folded ? '<details class="cc-src cc-fold"' + (lines.some((l) => howWords(l).some((m) => m.warn)) ? ' open' : '') + '><summary>How they know: ' + (lines.length === 1 ? '1 source' : lines.length + ' sources') + '</summary>' + list + '</details>' + drawn : '<div class="cc-src"><p class="cc-l">How they know</p>' + list + '</div>' + drawn;
}
/** What else there is to know before deciding: a death report, why, their own word only, and who has agreed or is still to answer. */
export function changeDetails(item: ProfileChangeItem, mode: CardMode): string {
  /* the API records whoever answered in `agreed`, a turn-down too: shown only for a change that went through or still waits */
  const agreed = item.agreed.length && item.state !== 'declined' && item.state !== 'withdrawn' ? '<p class="cc-agreed">' + esc(item.agreed.map((a) => (a.person ? a.person.name : 'Someone') + (a.role === 'parent' ? ' (a parent)' : '') + ' agreed' + (a.at ? ' ' + sentWhen(a.at, Date.now()) : '')).join('; ')) + '.' + (item.state !== 'waiting' || !item.critical ? '' : /^New person:/.test(item.summary) ? ' An administrator decides it too.' : ' It changes something already on the page, so an administrator decides it too.') + '</p>' : '';
  const expected = mode === 'admin' && item.state === 'waiting' && item.needs !== 'admin' && item.expected.length ? '<p class="cc-expect">Also waiting for ' + esc(item.expected.map((p) => p.name).join(' and ')) + ' to answer. Your decision settles it.</p>' : '';
  return (item.deathReport ? '<p class="cc-mark cc-death">A death report: it goes to the administrators only, and ' + esc(first(item.person) || 'the person') + ' is not told.</p>' : '') +
    (item.reason ? '<p class="cc-reason">Why: “' + esc(item.reason) + '”</p>' : '') +
    (item.unverified ? '<p class="cc-mark">Unverified: their own word, with no record behind it.</p>' : '') + citedHtml(item.cited) + agreed + expected;
}
/** The part of the page before and after, how they know, and who has agreed (no header, no buttons). */
export function changeBody(item: ProfileChangeItem, o: CardOptions): string {
  return (rowsHtml(item) || '<p>' + esc(item.summary) + '</p>') + changeDetails(item, o.mode) + sourcesHtml(item);
}

/** The whole card. */
export function changeCard(item: ProfileChangeItem, o: CardOptions): string {
  const waits = item.state === 'waiting', acts = !!o.open && waits;
  const yours = !!o.me && item.personId === o.me;
  const page = yours ? 'your page' : item.person ? '<a href="#p-' + esc(item.person.id) + '">' + esc(item.person.name) + '</a>’s page' : 'the family tree'; /* a new person on no page yet (POST /api/people) */
  /* "You agreed" only when the reader is among those who did (the other side of a family link may have) */
  const iAgreed = o.mode === 'inbox' && item.agreed.some((a) => !!a.person && a.person.id === o.me);
  const from = item.by.mine ? 'You suggested this' : 'Suggested by <b>' + esc((item.by.person && item.by.person.name) || item.by.name || 'a member of the family') + '</b>';
  const state = o.mode === 'mine' ? outcomeOf(item) : waits ? (iAgreed ? 'Agreed, with an administrator' : o.mode === 'inbox' ? 'Waiting for you' : 'Waiting') : outcomeOf(item);
  const links = linksChanged(item);
  return '<article class="card cc st-' + esc(item.state) + '" id="' + cardId(item.id) + '" data-cc="' + esc(item.id) + '" aria-labelledby="' + cardId(item.id) + '-h">' +
    '<header class="card-h"><span class="status ' + (waits ? 'pending' : item.state === 'applied' ? 'approved' : 'rejected') + '">' + esc(o.mode === 'mine' ? (waits ? 'Waiting' : item.state === 'applied' ? 'Applied' : item.state === 'withdrawn' ? 'Taken back' : 'Not accepted') : waits ? (iAgreed ? 'You agreed' : 'Waiting') : item.state === 'applied' ? 'Applied' : 'Not accepted') + '</span>' +
    '<h3 id="' + cardId(item.id) + '-h">' + esc(item.summary) + (links ? ' <span class="lk-sum">' + esc(links) + '.</span>' : '') + '</h3>' +
    '<p class="note">' + from + ' for ' + page + (item.created ? ' · ' + esc(sentWhen(item.created, Date.now())) : '') + '</p></header>' +
    changeBody(item, o) +
    (o.mode === 'mine' || !waits ? '<p class="cc-outcome">' + esc(state) + '</p>' : '') +
    (acts ? '<div class="cc-acts"><button type="button" class="btn' + (o.open === 'quiet' ? ' quiet' : '') + '" data-cc-open aria-haspopup="dialog">Look at it and answer<span class="sr">: ' + esc(item.summary) + '</span></button></div>' : '') + '</article>';
}

/** What the page holds now, from `409 changed_since` (`now`), in words. */
export function nowWords(now: unknown): string {
  if (!now || typeof now !== 'object') return '';
  return changeRows({ before: now, after: now }).map((r) => r.label + ': ' + (r.before || 'nothing')).join('; ');
}
