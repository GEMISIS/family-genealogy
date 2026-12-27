/* The parts of a person's page, and the order they stand in. The page has two layouts: beside the family in a wide
   window, and one column on a phone (900 px and under). What a screen reader and the Tab key meet is the order on the
   screen in both, so each layout has its own order of the document: views.ts draws the one the window has, and moves
   the parts when the window changes from one to the other (person-layout.ts). On a phone the line down to the starting
   person and the sources are folded to one line each. Pure: tested without a page (person-parts.test.ts). */
import { escHtml } from './loading-core.ts';

/** the parts of the page's main column (each its HTML, '' when the person has none of it) */
export type Part = 'about' | 'story' | 'stories' | 'record' | 'wall' | 'help' | 'service' | 'life' | 'records' | 'pictures' | 'visit' | 'sources' | 'note';
export type Parts = Record<Part, string>;

const WIDE: readonly Part[] = ['about', 'story', 'stories', 'record', 'wall', 'help', 'service', 'life', 'records', 'pictures', 'visit', 'sources', 'note'];
/* one column: the life right after the story, then what a relative comes for (pictures, stories), then the record and
   what belongs to it, then what is still to be found, and the sources last of all */
const PHONE: readonly Part[] = ['about', 'story', 'life', 'pictures', 'stories', 'record', 'records', 'service', 'visit', 'wall', 'help', 'note', 'sources'];

export const partsIn = (phone: boolean): readonly Part[] => (phone ? PHONE : WIDE);

/** A part with a heading, folded to one line on a phone (closed), and as it always was in a wide window. `title` is HTML. */
export const folded = (phone: boolean, title: string, body: string): string => (phone ? '<details class="p-fold"><summary><h2 class="h3">' + title + '</h2></summary>' + body + '</details>' : '<h2 class="h3">' + title + '</h2>' + body);

/** What the folded line of descent is called: it leads from the person down to the starting person. */
export const treeTitle = (first: string, start: string | null): string => 'Family tree: from ' + escHtml(first) + ' down to ' + (start === null ? 'you' : escHtml(start));

/** The inside of the page after its heading. `main`: the parts of the main column; `family` and `tree`: the panel beside it. */
export function pageBody(phone: boolean, main: Parts, family: string, tree: string): string {
  const column = '<div class="p-main" id="p-main">' + partsIn(phone).map((k) => main[k]).join('') + '</div>';
  const rail = '<aside class="p-rail">' + (phone ? tree + family : family + tree) + '</aside>';
  return phone ? rail + column : column + rail;
}
