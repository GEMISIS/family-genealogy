/* Where the links of a text under review go. A link shows only its words, so one whose address was changed reads the
   same before and after, and whoever approves it cannot tell. In a review (never on the published page) each link to
   another site is followed by where it goes, and one that is new, or whose words now lead somewhere else, is marked in
   words and counted for the line that sums the change up.

   Pure (tested without a page). story-card.ts, story-review.ts and stories.ts draw with it. */
import { WORDS_ONLY } from './life-md.ts';
import { shortAddress } from './profile-life-core.ts';
import { parseStory, renderStory } from './story-md.ts';

const ENT: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ENT[c]);

export interface Link { href: string; words: string }
/** The links to other sites of a text, as they are drawn. */
export function linksOf(md: string): Link[] {
  const out: Link[] = [];
  renderStory(parseStory(md), { ...WORDS_ONLY, link: (href, words) => { out.push({ href, words }); return ''; } });
  return out;
}

const said = (l: Link): string => l.words.replace(/\s+/g, ' ').trim();
const key = (l: Link): string => said(l) + '\n' + l.href;
const hostOf = (href: string): string => { try { return new URL(href).host.replace(/^www\./, ''); } catch { return href; } };

/** Where a link goes, as a line under the title of a source. */
export const addressLine = (url: string): string => '<small class="lk-addr">' + esc(shortAddress(url)) + '</small>';

/** Behind a link: only where it goes. */
export const goesTo = (href: string): string => ' <span class="lk">(to ' + esc(hostOf(href)) + ')</span>';
/** Behind a link that is new. */
export const newLink = (href: string): string => ' <span class="lk lk-mark"><b>New link:</b> to ' + esc(shortAddress(href)) + '</span>';
/* behind words that led elsewhere before; two that shorten alike are written whole */
function moved(href: string, was: readonly string[]): string {
  const alike = was.some((w) => shortAddress(w) === shortAddress(href)), show = (h: string): string => esc(alike ? h : shortAddress(h));
  return ' <span class="lk lk-mark"><b>Goes somewhere else now:</b> ' + show(href) + ' <span class="lk-was">(was ' + was.map(show).join(' and ') + ')</span></span>';
}

export const linkWords = (changed: number, fresh: number): string => [
  changed ? (changed === 1 ? '1 link now goes somewhere else' : changed + ' links now go somewhere else') : '',
  fresh ? (fresh === 1 ? '1 new link' : fresh + ' new links') : '',
].filter(Boolean).join(', ');

export interface LinkReview {
  /** what stands behind a link of the text as it was */
  before(href: string, words: string): string;
  /** what stands behind a link of the text as it would be: marked where it is new or goes somewhere else */
  after(href: string, words: string): string;
  changed: number;
  fresh: number;
  /** "1 link now goes somewhere else, 2 new links", or '' */
  words: string;
}
/** The links of a change, the whole text as it was (`''` for none) against the whole as it would be: a paragraph
    that only moved brings nothing new. */
export function linkReview(was: string, will: string): LinkReview {
  const old = linksOf(was), now = linksOf(will), had = new Set(old.map(key)), has = new Set(now.map(key)), known = new Set(old.map((l) => l.href));
  /* the links of the old text that are not in the new one as they were */
  const gone = old.filter((l) => !has.has(key(l)));
  const look = (l: Link): { was: string[]; fresh: boolean } => {
    if (had.has(key(l))) return { was: [], fresh: false };
    const from = gone.filter((g) => said(g) === said(l) && g.href !== l.href).map((g) => g.href).filter((h, i, all) => all.indexOf(h) === i);
    return { was: from, fresh: !from.length && !known.has(l.href) };
  };
  const all = now.map(look), changed = all.filter((x) => x.was.length).length, fresh = all.filter((x) => x.fresh).length;
  return {
    before: (href) => goesTo(href),
    after: (href, words) => { const x = look({ href, words }); return x.was.length ? moved(href, x.was) : x.fresh ? newLink(href) : goesTo(href); },
    changed, fresh, words: linkWords(changed, fresh),
  };
}
