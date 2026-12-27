/* The small tree on a person's page that shows how they are related to the starting person (kinship.ts, `tieOf`):
   one line, or two branches side by side under what joins them. Real lists, so it reads aloud in order; a
   marriage and an unproven link are said in words as well as drawn. Pure: tested without a page
   (kin-draw.test.ts). */
import { escHtml as esc } from './loading-core.ts';
import type { Tie, TieStep } from './kinship.ts';

/** How one person of the tree is shown. */
export interface Face {
  /** as written in the tree: the whole name, or "You" */
  name: string;
  /** as spoken of: the first name, or "you" */
  first: string;
  /** the small line under the name */
  sub: string;
  /** the side-of-the-family class */
  side: string;
  sex?: string;
  /** the person whose page this is */
  here?: boolean;
}
export interface Look {
  face(id: string): Face;
  /** what joins two who are a couple: "married", or "partners" */
  wed(a: string, b: string): string;
}

const person = (id: string, f: Face): string => '<a href="#p-' + esc(id) + '" class="' + esc(f.side) + (f.here ? ' me" aria-current="page' : '') + '"><span>' + esc(f.name) + '<small>' + esc(f.sub) + '</small></span></a>';
const tag = (words: string, more = ''): string => (words ? '<span class="kin-link' + more + '">' + esc(words) + '</span>' : '');

/* one column, top to bottom; what ties each to the next is said between their names */
function column(steps: TieStep[], look: Look): string {
  return steps.map((s, i) => {
    const next = steps[i + 1];
    let cls = '', words = '';
    if (next && next.by === 'married') { cls = 'to-wed'; words = look.wed(s.id, next.id); }
    else if (next) {
      /* under a couple, a child is said to be whose: the one they married is no parent of it */
      const sex = look.face(next.id).sex, whose = s.by === 'married' ? look.face(s.id).first + '’s ' + (sex === 'M' ? 'son' : sex === 'F' ? 'daughter' : 'child') : '';
      if (next.unproven) cls = 'to-lead';
      words = [whose, next.unproven ? 'not proven' : ''].filter(Boolean).join(', ');
    }
    /* the head of a branch has its link to the shared ancestor above it */
    const head = !i && s.unproven ? tag('not proven', ' in') : '';
    return '<li' + (cls ? ' class="' + cls + '"' : '') + '>' + head + person(s.id, look.face(s.id)) + tag(words) + '</li>';
  }).join('');
}

export function tieHtml(t: Tie, look: Look): string {
  if (t.arms.length === 1) return '<ol class="lineage">' + column(t.arms[0], look) + '</ol>';
  const [theirs, mine] = t.arms;
  const arm = (a: TieStep[]): string => '<ol aria-label="Down to ' + esc(look.face(a[a.length - 1].id).first) + '">' + column(a, look) + '</ol>';
  const top = t.wed
    ? '<p class="kin-wed"><span class="sr">' + esc(look.face(theirs[0].id).first) + ' and ' + esc(look.face(mine[0].id).first) + ' are </span>' + esc(look.wed(theirs[0].id, mine[0].id)) + '</p>'
    : '<ul class="kin-top' + (t.shared.length > 1 ? ' two' : '') + '" aria-label="Shared ancestor' + (t.shared.length > 1 ? 's' : '') + '">' + t.shared.map((id) => '<li>' + person(id, look.face(id)) + '</li>').join('') + '</ul><div class="kin-fork" aria-hidden="true"></div>';
  return '<div class="lineage kin' + (t.wed ? ' wed' : '') + '">' + top + '<div class="kin-two">' + arm(theirs) + arm(mine) + '</div></div>';
}
