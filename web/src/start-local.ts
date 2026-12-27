/* What everyone is to one person, worked out here from the whole people index: the words, the sides, the generations
   and the small tree of how two people are tied. start.ts answers from this while everyone is loaded (always in the
   read-only build), and from what the server said of each person otherwise.

   One walk up from the person is kept (and one from each of their spouses); the words for anyone else cost one walk
   up from that person, and are kept too. Sides are worked out for everyone at once, the first time one is asked for.

   Pure: no DOM, no state (start-local.test.ts). The words and the people they were worked out through are kinship.ts's. */
import { anchor, bare, relate, sidesFrom, tieOf } from './kinship.ts';
import type { Anchor, Graph, Shade, Tie, Words } from './kinship.ts';

/** One descendant of the starting person. */
export interface StartDescendant {
  id: string;
  /** generations below the starting person, as a negative number (-1 = a child) */
  gen: number;
}

/** The whole family as one person sees it. */
export interface LocalView {
  id: string;
  /** What someone is to them; null when no link is on record. */
  words(id: string): Words | null;
  /** On their direct line, by proven parents: up positive, down negative, they 0; null for anyone else. */
  gen(id: string): number | null;
  /** Null for someone who is not in the index. */
  side(id: string): Shade | null;
  tie(id: string): Tie | null;
  /** Ids from an ancestor down to them, through an unproven parent only with `leads`. [] for anyone else. */
  lineTo(id: string, leads: boolean): string[];
  descendants(): StartDescendant[];
}

export function localView(g: Graph, at: number): LocalView {
  const to = anchor(g, at), said = new Map<string, Words | null>();
  /* the same with possible parents counted: made when first needed; null when the record has none */
  let toLead: Anchor | null | undefined, sides: Shade[] | null = null, down: Map<string, number> | null = null;
  const lead = (): Anchor | null => (toLead === undefined ? (toLead = g.withLeads ? anchor(g.withLeads, at) : null) : toLead);
  const below = (): Map<string, number> => {
    if (down) return down;
    const found = new Map<string, number>(), list = [at], depth = new Map<number, number>([[at, 0]]);
    for (let k = 0; k < list.length; k++) for (const c of g.kids[list[k]]) { if (depth.has(c)) continue; const d = (depth.get(list[k]) || 0) + 1; depth.set(c, d); found.set(g.ids[c], -d); list.push(c); }
    return (down = found);
  };
  const words = (id: string): Words | null => {
    const had = said.get(id);
    if (had !== undefined) return had;
    const a = g.pos.get(id), w = a === undefined ? null : relate(g, a, to, lead);
    said.set(id, w);
    return w;
  };
  return {
    id: g.ids[at],
    words,
    gen(id) {
      const a = g.pos.get(id);
      if (a === undefined) return null;
      return to.line.d[a] >= 0 ? to.line.d[a] : below().get(id) ?? null;
    },
    side(id) { const a = g.pos.get(id); return a === undefined ? null : (sides ||= sidesFrom(g, at))[a]; },
    tie(id) { const w = words(id); return w ? tieOf(g, w) : null; },
    lineTo(id, leads) {
      const a = g.pos.get(id);
      if (a === undefined) return [];
      const second = leads && to.line.d[a] < 0 ? lead() : null, l = second ? second.line : to.line;
      if (l.d[a] < 1) return [];
      const out: string[] = [];
      for (let c = a; c !== -1; c = l.f[c]) out.push(g.ids[c]);
      return out;
    },
    descendants() { const out: StartDescendant[] = []; below().forEach((gen, id) => { out.push({ id, gen }); }); return out; },
  };
}

/** What person `a` is to person `b`, bare; "" when no link is on record. Not kept between calls. */
export function relBetween(g: Graph, a: string, b: string): string {
  const ia = g.pos.get(a), ib = g.pos.get(b);
  if (ia === undefined || ib === undefined) return '';
  return bare(relate(g, ia, anchor(g, ib), () => (g.withLeads ? anchor(g.withLeads, ib) : null)));
}

/* ---------- the words, with whose they are ---------- */
export function cap(s: string): string { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
/** "your" (or "Tess’s") put where it belongs: "wife of your great-uncle", "possibly your 2nd cousin". `short`: the bare
    relationship with a capital. `own`: the person looked from is the reader, who is "you". */
export function wordsSaid(w: Words | null, whose: string, own: boolean, short: boolean): string {
  if (!w) return '';
  if (w.core === 'same person') return own ? (short ? 'You' : 'you') : '';
  if (short) return cap(bare(w));
  return (w.possible ? 'possibly ' : '') + w.pre + whose + ' ' + w.core;
}
/** The server's short form, with a capital ("Possible wife of great-uncle"; '' for nobody), without it. */
export function bareLabel(label: string): string { return label.charAt(0).toLowerCase() + label.slice(1); }
/** The same words as `wordsSaid`, from the server's short form. The last " of " is the one the reader's own relative
    follows ("Aunt or uncle of husband"): no relationship has one inside it. */
export function labelSaid(label: string, whose: string, short: boolean): string {
  if (!label || short) return label;
  const possible = label.startsWith('Possible '), w = possible ? label.slice(9) : bareLabel(label), at = w.lastIndexOf(' of ');
  return (possible ? 'possibly ' : '') + (at < 0 ? '' : w.slice(0, at + 4)) + whose + ' ' + (at < 0 ? w : w.slice(at + 4));
}
/** The side as the server gives it, as the pages colour it: both sides are the person's own line, and a husband's or
    wife's family, like someone not connected, is on neither. */
export function shadeOf(side: string | null | undefined): Shade { return side === 'p' || side === 'm' ? side : side === 'r' || side === 'b' ? 'r' : 'n'; }
