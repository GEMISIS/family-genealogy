/* The parts of a person's page, and the order they stand in. The page has two layouts: beside the family in a wide
   window, and one column on a phone (900 px and under). What a screen reader and the Tab key meet is the order on the
   screen in both, so each layout has its own order of the document: views.ts draws the one the window has, and moves
   the parts when the window changes from one to the other (person-layout.ts). On a phone the tree that ties them to
   the starting person and the sources are folded to one line each. Pure: tested without a page (person-parts.test.ts). */
import { escHtml } from './loading-core.ts';

/** the parts of the page's main column (each its HTML, '' when the person has none of it) */
export type Part = 'about' | 'story' | 'stories' | 'record' | 'wall' | 'help' | 'searches' | 'service' | 'life' | 'records' | 'pictures' | 'visit' | 'sources' | 'note';
export type Parts = Record<Part, string>;

const WIDE: readonly Part[] = ['about', 'story', 'stories', 'record', 'wall', 'help', 'searches', 'service', 'life', 'records', 'pictures', 'visit', 'sources', 'note'];
/* one column: the life right after the story, then what a relative comes for (pictures, stories), then the record and
   what belongs to it, then what is still to be found, and the sources last of all */
const PHONE: readonly Part[] = ['about', 'story', 'life', 'pictures', 'stories', 'record', 'records', 'service', 'visit', 'wall', 'help', 'searches', 'note', 'sources'];

export const partsIn = (phone: boolean): readonly Part[] => (phone ? PHONE : WIDE);

/** A part with a heading, folded to one line on a phone (closed), and as it always was in a wide window. `title` is HTML. */
export const folded = (phone: boolean, title: string, body: string): string => (phone ? '<details class="p-fold"><summary><h2 class="h3">' + title + '</h2></summary>' + body + '</details>' : '<h2 class="h3">' + title + '</h2>' + body);

/* The tree's two names. `first`: the page's person; `start`: the starting person, null when they are the member
   ("you"); `of`: what the person is to them (kinship.ts). */
type TreeOf = 'ancestor' | 'descendant' | 'other';
/** The folded line on a phone: a line of descent says which way it leads, anyone else how they are related. */
export function treeTitle(first: string, start: string | null, of: TreeOf = 'ancestor'): string {
  const them = escHtml(first), me = start === null ? 'you' : escHtml(start);
  return 'Family tree: ' + (of === 'other' ? 'how ' + them + ' is related to ' + me : of === 'ancestor' ? 'from ' + them + ' down to ' + me : 'from ' + me + ' down to ' + them);
}
/** The heading in a wide window. */
export function treeHeading(first: string, start: string | null, of: TreeOf): string {
  if (of !== 'other') return 'Line of descent';
  return start === null ? 'How you are related' : 'How ' + escHtml(first) + ' is related to ' + escHtml(start);
}

/** The inside of the page after its heading. `main`: the parts of the main column; `family` and `tree`: the panel beside it. */
export function pageBody(phone: boolean, main: Parts, family: string, tree: string): string {
  const column = '<div class="p-main" id="p-main">' + partsIn(phone).map((k) => main[k]).join('') + '</div>';
  const rail = '<aside class="p-rail">' + (phone ? tree + family : family + tree) + '</aside>';
  return phone ? rail + column : column + rail;
}
