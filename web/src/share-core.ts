/* The words and small decisions of a share link (share.ts draws them). Pure, so that the unit tests can read it:
   nothing here touches `window` or `document`. */

export type ShareKind = 'person' | 'story' | 'place';

/** Exactly what someone outside the family will see, as the server says it. */
export interface SharePreview {
  title: string;
  description: string;
  /** the page has a picture of its own; without one the outsider sees the site's generic card */
  image: boolean;
}
export interface ShareMade {
  id: string;
  url: string;
  previewUntil: string;
  preview: SharePreview;
}
export interface ShareTarget {
  kind: ShareKind;
  id: string;
  path: string;
}

export const SHARE_TITLE: Record<ShareKind, string> = { person: 'Share this page', story: 'Share this story', place: 'Share this place' };

/* ---------- how long the preview lasts ---------- */
/** "4 hours", "about 3 hours", "about an hour", "25 minutes". Making one takes a moment, so a few minutes short of
    a whole number of hours is still that number. */
export function spanWords(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min >= 90) { const h = Math.round(min / 60); return (Math.abs(min - h * 60) > 5 ? 'about ' : '') + h + ' hours'; }
  if (min >= 55) return (Math.abs(min - 60) > 5 ? 'about ' : '') + 'an hour';
  return min === 1 ? 'a minute' : min + ' minutes';
}
/** "7:45 PM", or "1:30 AM tomorrow" when it is another day. `locale` is the reader's own unless a test says. */
export function clockWords(end: Date, now: Date, locale?: string): string {
  /* some browsers put a narrow no-break space before AM and PM: an ordinary no-break space reads the same */
  const time = end.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' }).replace(/[\u202f ]/g, '\u00a0');
  return end.toDateString() === now.toDateString() ? time : time + ' tomorrow';
}
export const SIGN_IN_ALWAYS = 'Opening the page always needs a family sign-in.';
export const PREVIEW_OVER = 'The preview is over. The link still opens the page for family who sign in.';
/** The line under the link. An end that has passed (or cannot be read) says the preview is over. */
export function lastsWords(previewUntil: string, now: Date, locale?: string): string {
  const end = new Date(previewUntil), left = end.getTime() - now.getTime();
  if (!(left > 0)) return PREVIEW_OVER;
  return 'Anyone who gets this link sees this preview for ' + spanWords(left) + ', until ' + clockWords(end, now, locale) + '. ' + SIGN_IN_ALWAYS;
}

/* ---------- the picture ---------- */
/** The site's own preview card (scripts/share-card.ts; infra/lib/site.ts `SHARE_CARD_PATH`), made at deploy time. */
export const SITE_CARD = '/dist/share-card.png';
/** The pictures to show in the popup's preview, first choice first; the next one is taken when one cannot be had.
    A page with a picture of its own: what an outsider's messaging app fetches (`<link>/image`). Without one: the
    site's card. Last, the photograph that card is made from, which every copy of the site has. Addresses are paths:
    the picture comes from the site the page is on, whatever address the link was written with. */
export function previewPictures(url: string, image: boolean): string[] {
  let own = '';
  try { own = new URL(url, 'https://site.invalid').pathname.replace(/\/+$/, '') + '/image'; } catch { /* no address: the site's card */ }
  return (image && own ? [own] : []).concat(SITE_CARD, '/img/oaks.jpg');
}

/* ---------- when it goes wrong ---------- */
export interface Refusal { status?: number; code?: string; message?: string }
export const OFFLINE = 'Could not reach the server. Check your connection and try again.';
/** The refusal of `POST /api/shares` in plain words, and whether trying again could help. */
export function makeRefusal(e: Refusal | null | undefined): { words: string; retry: boolean } {
  const status = e ? e.status || 0 : 0;
  if (status === 429) return { words: 'You have made as many share links as one day allows. Try again tomorrow.', retry: false };
  if (status === 403 || status === 404 || status === 400 || status === 409 || status === 422) return { words: 'This page cannot be shared.', retry: false };
  if (status >= 500) return { words: 'The server ran into a problem. Try again in a moment.', retry: true };
  return { words: OFFLINE, retry: true };
}
/** The same for stopping a preview. */
export function stopRefusal(e: Refusal | null | undefined): string {
  const status = e ? e.status || 0 : 0;
  if (status >= 400 && status < 500) return 'The preview could not be stopped: ' + ((e && e.message) || 'the server refused.');
  return 'The preview is still on: ' + (status >= 500 ? 'the server ran into a problem. Try again in a moment.' : 'the server could not be reached. Check your connection and try again.');
}

/* ---------- where a shared link leads ---------- */
/** The route to go to for `GET /api/shares/<token>`. `fromPath` is the route the answer's path names (null when it
    names none): taken when it is a page of the right kind, else the kind and id say it. A place has no page of its
    own: it is a card on "Places to visit". '' when the answer names nothing. */
export function targetRoute(t: ShareTarget | null | undefined, fromPath: string | null): string {
  if (!t || !t.id) return '';
  if (t.kind === 'place') return 'stories-places';
  const start = t.kind === 'person' ? 'p-' : t.kind === 'story' ? 's-' : '';
  if (!start) return '';
  return fromPath && fromPath.startsWith(start) ? fromPath : start + t.id;
}
