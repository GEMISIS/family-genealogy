/* What the Tree page asks the store for, and how the answers are put together. One person's ancestors come a page at
   a time, nearest first (`GET /api/people/:id/ancestors`): the fan chart is drawn from the first page and filled in
   once with the rest, and the pedigree needs only the generations it shows. Pure (tree-line.test.ts): the asking comes
   in as a function, and tree.ts does the drawing. */
import type { StartAncestor } from './ancestry.ts';
import type { AncestorsAnswer, AncestrySummary, LightPerson } from './types.ts';

/** How many ancestors the fan chart is first drawn with, and the most one later request brings (the server's own limit). */
export const FIRST = 400, REST = 1000;
/** The most generations the pedigree shows above the person at its top, one more than its rows go: a box in the last
    row says whether there is anyone to go down to. */
export const PED_UP = 4;
/** As many ancestors as can stand in the nearest `gens` generations: Ahnentafel order has all of those first. */
export function within(gens: number): number { return Math.pow(2, gens + 1) - 2; }

/** Someone's ancestors as far as they have been read. */
export interface Line {
  /** the version of the record all of it was read from */
  rev: number;
  summary: AncestrySummary;
  /** how many there are in all, read or not */
  total: number;
  list: StartAncestor[];
  /** the `after` of the page to read next; null when all of them are here */
  next: string | null;
}
export type AskLine = (after: string | null, limit: number) => Promise<AncestorsAnswer>;

const AGAIN = 3;
/** Reads on from `from` (or from the start, `first` people) until all are here, or `enough` of them. A record that
    changed in between is read again from the start, at most three times: the list is always of one record. */
export async function readLine(ask: AskLine, o: { from?: Line; first?: number; enough?: (l: Line) => boolean } = {}): Promise<Line> {
  const open = (a: AncestorsAnswer): Line => ({ rev: a.rev, summary: a.summary, total: a.total, list: a.ancestors, next: a.next });
  let line = o.from || open(await ask(null, o.first || REST)), again = 0;
  while (line.next && !(o.enough && o.enough(line))) {
    let a: AncestorsAnswer | null = null;
    /* 400: the last one read is no longer among them */
    try { a = await ask(line.next, REST); } catch (e) { if ((e as { status?: number }).status !== 400) throw e; }
    if (a && a.rev === line.rev) { line = { ...line, list: line.list.concat(a.ancestors), next: a.next }; continue; }
    if (++again > AGAIN) throw Object.assign(new Error('The record kept changing while it was being read. Try again in a moment.'), { status: 503, code: 'changing' });
    line = open(await ask(null, REST));
  }
  return line;
}

/** Those `now` has beyond `was`, when it only goes on from it; null when the two differ before that. */
export function added(was: readonly StartAncestor[], now: readonly StartAncestor[]): StartAncestor[] | null {
  return was.every((a, i) => !!now[i] && now[i].id === a.id && now[i].ahn === a.ahn && !now[i].lead === !a.lead) ? now.slice(was.length) : null;
}
/** The generations nobody is missing from any more: the one a page ends in may go on in the next. */
export function wholeGens(line: Line): number {
  const last = line.list.length ? line.list[line.list.length - 1].gen : 0;
  return line.next ? Math.max(0, last - 1) : last;
}
/** The line of descent between an ancestor and the person the list counts from, both left out, nearest to that person
    first; null when they are not one of these ancestors. */
export function between(list: readonly StartAncestor[], id: string): string[] | null {
  const mine = list.find((a) => a.id === id);
  if (!mine) return null;
  const at = new Map(list.map((a) => [a.ahn, a.id])), out: string[] = [];
  for (let n = Math.floor(mine.ahn / 2); n > 1; n = Math.floor(n / 2)) { const x = at.get(n); if (x) out.unshift(x); }
  return out;
}

/** Everyone the shortcuts at the top of the page may name: the husbands and wives, parents and children of the person
    they start from, and the trees looked at before. */
export function shortcutIds(base: LightPerson | null | undefined, kids: readonly string[] | undefined, recent: readonly string[]): string[] {
  return [...new Set((base ? (base.spouses || []).filter(Boolean).map((s) => s.id).concat(base.parents || [], base.leadParents || [], kids || []) : []).concat(recent))];
}
/** The parents the pedigree looks for: of the person at its top (possible ones too: when nobody is proven the page says
    that a lead is kept) and of everyone below, down to its last row. */
export function parentsShown(top: LightPerson, list: readonly StartAncestor[], leads: boolean, of: (id: string) => LightPerson | undefined): string[] {
  const out = new Set((top.parents || []).concat(top.leadParents || []));
  list.forEach((a) => {
    const p = a.gen < PED_UP ? of(a.id) : undefined;
    if (p) (p.parents || []).concat((leads && p.leadParents) || []).forEach((id) => { out.add(id); });
  });
  return [...out];
}
