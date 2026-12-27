/* What one person is to another: the words, and the people the words were worked out through. start.ts words
   every relationship in the app from here, and a person's page draws the same route as a small tree (kin-draw.ts),
   so the two cannot disagree. Pure: everything comes from the people index handed in (kinship.test.ts).

   The API words everything from here too (services/api/src/core/tree.ts: `relationship` for two people, `relativesOf`
   for everyone at once), so there is one set of rules, `say`. Blood relations follow proven parents only; a husband,
   wife or partner is "late" or "former" once the link has ended; a marriage to an ancestor reads "step-…" only where
   the child's `steps` entry says so; a step link recorded with no marriage is a step-parent all the same; the child of
   a step-ancestor by another marriage is a "step-great-aunt". Whoever is not reached that way is looked for again with
   possible, unproven parents counted, and is then "possible …". */
import type { LightPerson } from './types.ts';

/* ---------- the family graph, as positions in the index ---------- */
export interface Graph {
  of: LightPerson[];
  ids: string[];
  pos: Map<string, number>;
  /** proven parents; possible parents; children by proven parents; spouses (made symmetric) */
  par: number[][];
  lead: number[][];
  kids: number[][];
  sp: number[][];
  /** the same people with possible parents counted as parents (null when the record has none) */
  withLeads: Graph | null;
}
export function buildGraph(of: LightPerson[]): Graph {
  const n = of.length, pos = new Map<string, number>(), ids: string[] = [];
  of.forEach((p, i) => { ids.push(p.id); if (!pos.has(p.id)) pos.set(p.id, i); });
  const par: number[][] = [], lead: number[][] = [], kids: number[][] = [], sp: number[][] = [];
  for (let i = 0; i < n; i++) { kids.push([]); sp.push([]); }
  const link = (list: string[] | undefined, self: number): number[] => {
    const out: number[] = [];
    (list || []).forEach((id) => { const j = pos.get(id); if (j !== undefined && j !== self && out.indexOf(j) < 0) out.push(j); });
    return out;
  };
  of.forEach((p, i) => {
    par.push(link(p.parents, i));
    lead.push(link(p.leadParents, i));
    par[i].forEach((j) => { kids[j].push(i); });
    (p.spouses || []).forEach((s) => {
      const j = s ? pos.get(s.id) : undefined;
      if (j === undefined || j === i) return;
      if (sp[i].indexOf(j) < 0) sp[i].push(j);
      if (sp[j].indexOf(i) < 0) sp[j].push(i);
    });
  });
  let withLeads: Graph | null = null;
  if (lead.some((l) => l.length > 0)) {
    const par2 = par.map((x, i) => (lead[i].length ? x.concat(lead[i].filter((j) => x.indexOf(j) < 0)) : x)), kids2: number[][] = of.map(() => []);
    par2.forEach((x, i) => { x.forEach((j) => { kids2[j].push(i); }); });
    withLeads = { of, ids, pos, par: par2, lead: of.map(() => []), kids: kids2, sp, withLeads: null };
  }
  return { of, ids, pos, par, lead, kids, sp, withLeads };
}

/* ---------- walks up ---------- */
/** Everyone above one person: generations up (-1 = not an ancestor; 0 = the person) and whom each was reached from. */
export interface Line {
  d: Int32Array;
  f: Int32Array;
  /** the people in it, nearest first */
  list: number[];
}
export function lineage(g: Graph, start: number): Line {
  const n = g.of.length, d = new Int32Array(n).fill(-1), f = new Int32Array(n).fill(-1), list = [start];
  d[start] = 0;
  for (let k = 0; k < list.length; k++) {
    const i = list[k];
    for (const j of g.par[i]) { if (d[j] >= 0) continue; d[j] = d[i] + 1; f[j] = i; list.push(j); }
  }
  return { d, f, list };
}

type Sex = 'M' | 'F' | 'U';
type BloodKind = 'self' | 'parent' | 'ancestor' | 'child' | 'descendant' | 'sibling' | 'pibling' | 'nibling' | 'cousin';
/** How the first person is a blood relative of the second. */
export interface Blood {
  /** generations from the first person up to the nearest common ancestor, and from the second */
  da: number;
  db: number;
  kind: BloodKind;
  half: boolean;
  /** the nearest common ancestor */
  common: number;
  /** the person just below them on the first person's own line (-1: the first person is that ancestor) */
  top: number;
}
function sexOf(p: LightPerson): Sex { return p.sex === 'M' || p.sex === 'F' ? p.sex : 'U'; }
function pick(sex: Sex, m: string, f: string, other: string): string { return sex === 'M' ? m : sex === 'F' ? f : other; }
export function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return n + 'th';
  return n + (n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th');
}
function greats(n: number, base: string): string { return n <= 0 ? base : n === 1 ? 'great-' + base : ordinal(n) + ' great-' + base; }

/** What two people (`a`, then `b`) with that nearest common ancestor are, from the generations up to them. */
export function bloodFrom(g: Pick<Graph, 'par'>, a: number, b: number, da: number, db: number, common: number, top: number): Blood {
  let kind: BloodKind, half = false;
  if (a === b) kind = 'self';
  else if (da === 0) kind = db === 1 ? 'parent' : 'ancestor';
  else if (db === 0) kind = da === 1 ? 'child' : 'descendant';
  else if (da === 1 && db === 1) {
    kind = 'sibling';
    const pa = g.par[a], pb = g.par[b], shared = pa.filter((x) => pb.indexOf(x) >= 0).length;
    half = shared === 1 && pa.length >= 2 && pb.length >= 2;
  } else if (da === 1) kind = 'pibling';
  else if (db === 1) kind = 'nibling';
  else kind = 'cousin';
  return { da, db, kind, half, common, top };
}
/* a is the first person (its own walk, la), b the second (lb) */
function blood(g: Graph, a: number, la: Line, b: number, lb: Line): Blood | null {
  let best = -1, bestDa = 0, bestDb = 0;
  for (const i of la.list) {
    const db = lb.d[i];
    if (db < 0) continue;
    const da = la.d[i];
    if (best === -1 || da + db < bestDa + bestDb ||
      (da + db === bestDa + bestDb && Math.min(da, db) < Math.min(bestDa, bestDb)) ||
      (da + db === bestDa + bestDb && Math.min(da, db) === Math.min(bestDa, bestDb) && i < best)) { best = i; bestDa = da; bestDb = db; }
  }
  return best === -1 ? null : bloodFrom(g, a, b, bestDa, bestDb, best, la.f[best]);
}
/* the people between two blood relatives: from the first, up to the common ancestor, down to the second */
function bloodRoute(r: Blood, la: Line, lb: Line): Route {
  const up: number[] = [], down: number[] = [];
  for (let c = r.common; c !== -1; c = la.f[c]) up.push(c);
  for (let c = r.common; c !== -1; c = lb.f[c]) down.push(c);
  return { path: up.reverse().concat(down.slice(1)), moves: 'u'.repeat(r.da) + 'd'.repeat(r.db) };
}
/* what the first person is to the second, given the first person's sex */
function bloodLabel(r: Blood, sex: Sex): string {
  const da = r.da, db = r.db;
  switch (r.kind) {
    case 'self': return 'same person';
    case 'parent': return pick(sex, 'father', 'mother', 'parent');
    case 'ancestor': return greats(db - 2, pick(sex, 'grandfather', 'grandmother', 'grandparent'));
    case 'child': return pick(sex, 'son', 'daughter', 'child');
    case 'descendant': return greats(da - 2, pick(sex, 'grandson', 'granddaughter', 'grandchild'));
    case 'sibling': return (r.half ? 'half-' : '') + pick(sex, 'brother', 'sister', 'sibling');
    case 'pibling': return greats(db - 2, pick(sex, 'uncle', 'aunt', 'aunt or uncle'));
    case 'nibling': return greats(da - 2, pick(sex, 'nephew', 'niece', 'niece or nephew'));
    case 'cousin': {
      const degree = Math.min(da, db) - 1, removed = Math.abs(da - db);
      return ordinal(degree) + ' cousin' + (removed === 0 ? '' : removed === 1 ? ' once removed' : removed === 2 ? ' twice removed' : ' ' + removed + ' times removed');
    }
  }
}
function spouseWord(sex: Sex): string { return pick(sex, 'husband', 'wife', 'spouse'); }
/** The word put before a partner's role once the link has ended: "former ", or "late " when a death ended it.
    `of`: the partner being worded; `to`: the other. "late" is never said of someone living, nor of the one who
    survived: they stay "wife", "husband" or "partner". */
export function endedWord(end: { reason: string | null; by?: string } | null | undefined, of: { died?: unknown; living?: unknown }, to: { died?: unknown }): '' | 'former ' | 'late ' {
  if (!end) return '';
  if (end.by !== 'death' && end.reason !== 'death') return 'former ';
  return of.living === 1 || (!of.died && to.died) ? '' : 'late ';
}
/* what a husband, wife or partner is to the other: "wife", "former husband", "late partner" */
function marriedWord(g: Graph, a: number, b: number): string {
  const union = (g.of[a].unions || []).find((x) => x.id === g.ids[b]), ended = endedWord(union && union.end, g.of[a], g.of[b]);
  return ended + (ended && union && union.kind === 'partnership' ? 'partner' : spouseWord(sexOf(g.of[a])));
}
/* a step-parent link recorded with no marriage to a parent (one derived from a marriage names it in `via`) */
function stepOnItsOwn(g: Graph, child: number, parent: number): boolean {
  return (g.of[child].steps || []).some((s) => s && s.id === g.ids[parent] && !s.via);
}
/* what kind of step relation `spouse` is to `child`, as the build recorded it on the child ("step", "earlier", "other") */
function stepKind(g: Graph, child: number, spouse: number): string | undefined {
  const id = g.ids[spouse], hit = (g.of[child].steps || []).find((s) => s && s.id === id);
  return hit ? hit.kind : undefined;
}

/* ---------- what a is to b ---------- */
/** The people a relationship was worked out through, from the first person to the second: positions, and for each
    pair of neighbours how the next is tied to the one before: `u` its parent, `d` its child, `m` married to it;
    `^` its step-parent, `v` its stepchild, by a step link recorded on its own (the whole route, then). */
interface Route {
  path: number[];
  moves: string;
}
/** A relationship in two parts, so "your" can go where it belongs: "wife of " + "great-uncle" reads
    "wife of your great-uncle", "grandfather of " + "wife" reads "grandfather of your wife"; `possible`: the
    link holds only if an unproven parent is the parent. */
export interface Words extends Route {
  pre: string;
  core: string;
  possible?: boolean;
}
/** The walks kept for the second person of `describe`: their own, and their spouses'. */
export interface Anchor {
  at: number;
  line: Line;
  spouses: { at: number; line: Line }[];
}
export function anchor(g: Graph, b: number): Anchor {
  return { at: b, line: lineage(g, b), spouses: g.sp[b].map((t) => ({ at: t, line: lineage(g, t) })) };
}
/* a married one of b's ancestors after the child in b's line was born: that ancestor and their generation
   (null: a is no step-ancestor) */
function stepAncestor(g: Graph, a: number, to: { line: Pick<Line, 'd' | 'f'> }): { at: number; gen: number } | null {
  let found: { at: number; gen: number } | null = null;
  for (const s of g.sp[a]) {
    const k = to.line.d[s];
    if (k < 1) continue;
    /* the child of s in b's line is whom s was reached from */
    if (stepKind(g, to.line.f[s], a) === 'step' && (!found || k < found.gen)) found = { at: s, gen: k };
  }
  return found;
}
/** What `say` looks blood relations up in: walks made for two people (`describe`), or a table of everyone (the API's
    `relativesOf`). */
export interface Seen {
  /** the second person, and their own walk up */
  at: number;
  line: Pick<Line, 'd' | 'f'>;
  /** what someone is to them by blood */
  blood(a: number): Blood | null;
  /** the people they are or were married to, and what someone is to each by blood */
  spouses: { at: number; blood(a: number): Blood | null }[];
}
/** What `a` is to the second person, before the route is traced. */
export interface Said {
  pre: string;
  core: string;
  /** generations above the second person: parents 1, grandparents 2, children -1; cousins, brothers, wives 0 */
  gen: number;
  /** how: the same person, married to them, by blood, by a step link recorded on its own, married to their blood
      relative (`via`), a blood relative of their husband or wife (`via`), or the child of `via`, who married `root` */
  by: 'self' | 'married' | 'blood' | 'step' | 'spouse' | 'own' | 'beyond';
  via: number;
  /** the relative of theirs the link runs through, whose side of the family it is on: -1 through their own marriage,
      null for a step link that runs through nobody */
  root: number | null;
  r: Blood | null;
}
/** The rules, all of them: what person `a` is to the person of `to`. Null when no link is on record. */
export function say(g: Graph, a: number, to: Seen): Said | null {
  const b = to.at, sa = sexOf(g.of[a]);
  if (a === b) return { pre: '', core: 'same person', gen: 0, by: 'self', via: a, root: a, r: null };
  if (g.sp[a].indexOf(b) >= 0) return { pre: '', core: marriedWord(g, a, b), gen: 0, by: 'married', via: a, root: -1, r: null };
  const direct = to.blood(a);
  if (direct) return { pre: '', core: bloodLabel(direct, sa), gen: direct.db - direct.da, by: 'blood', via: a, root: a, r: direct };
  const law = byMarriage(g, a, to), above = stepOnItsOwn(g, b, a);
  if (!above && !stepOnItsOwn(g, a, b)) return law;
  /* a step link of its own is said before a longer way round, whose side of the family it still takes; where a
     marriage on record says the same, the route is the marriage */
  const core = above ? pick(sa, 'stepfather', 'stepmother', 'step-parent') : pick(sa, 'stepson', 'stepdaughter', 'stepchild');
  return law && law.pre + law.core === core ? law : { pre: '', core, gen: above ? 1 : -1, by: 'step', via: a, root: law ? law.root : null, r: null };
}
function byMarriage(g: Graph, a: number, to: Seen): Said | null {
  const b = to.at, sa = sexOf(g.of[a]);
  let found: Said | null = null, steps = Infinity;
  /* a is married to a blood relative of b */
  for (const s of g.sp[a]) {
    const r = to.blood(s);
    if (!r || r.da + r.db >= steps) continue;
    const ss = sexOf(g.of[s]), as = (core: string, pre = ''): Said => ({ pre, core, gen: r.db - r.da, by: 'spouse', via: s, root: s, r });
    if (r.kind === 'child') found = as(pick(sa, 'son-in-law', 'daughter-in-law', 'child-in-law'));
    else if (r.kind === 'sibling') found = as(pick(sa, 'brother-in-law', 'sister-in-law', 'sibling-in-law'));
    else if (r.kind === 'parent' || r.kind === 'ancestor') {
      /* whether marrying b's ancestor makes a step-relation depends on the order of events, which the build records on that ancestor's child in the line */
      const kind = stepKind(g, to.line.f[s], a);
      if (kind === 'step') found = as(r.kind === 'parent' ? pick(sa, 'stepfather', 'stepmother', 'step-parent') : 'step-' + bloodLabel(r, sa));
      else found = as(bloodLabel(r, ss), (kind === 'earlier' ? 'earlier ' : '') + spouseWord(sa) + ' of ');
    } else found = as(bloodLabel(r, ss), spouseWord(sa) + ' of ');
    steps = r.da + r.db;
  }
  /* a is a blood relative of someone b is married to */
  for (const t of to.spouses) {
    const r = t.blood(a);
    if (!r || r.da + r.db >= steps) continue;
    const as = (core: string, pre = ''): Said => ({ pre, core, gen: r.db - r.da, by: 'own', via: t.at, root: -1, r });
    if (r.kind === 'parent') found = as(pick(sa, 'father-in-law', 'mother-in-law', 'parent-in-law'));
    else if (r.kind === 'sibling') found = as(pick(sa, 'brother-in-law', 'sister-in-law', 'sibling-in-law'));
    else if ((r.kind === 'child' || r.kind === 'descendant') && stepKind(g, r.top, b) === 'step') found = as(r.kind === 'child' ? pick(sa, 'stepson', 'stepdaughter', 'stepchild') : 'step-' + bloodLabel(r, sa));
    else found = as(spouseWord(sexOf(g.of[t.at])), bloodLabel(r, sa) + ' of ');
    steps = r.da + r.db;
  }
  if (found) return found;
  /* the child of a step-ancestor who shares no parent with the line: a step-brother, a step-great-aunt */
  for (const q of g.par[a]) {
    const step = stepAncestor(g, q, to), k = step ? step.gen : 0;
    if (step) return { pre: '', core: 'step-' + (k === 1 ? pick(sa, 'brother', 'sister', 'sibling') : greats(k - 2, pick(sa, 'uncle', 'aunt', 'aunt or uncle'))), gen: k - 1, by: 'beyond', via: q, root: step.at, r: null };
  }
  return null;
}
/* What person a is to the person of the anchor, with the people it goes through. Null when no link is on record. */
function describe(g: Graph, a: number, to: Anchor): Words | null {
  const b = to.at, walks = new Map<number, Line>();
  const walk = (i: number): Line => { let l = walks.get(i); if (!l) walks.set(i, (l = lineage(g, i))); return l; };
  const w = say(g, a, { at: b, line: to.line, blood: (i) => blood(g, i, walk(i), b, to.line), spouses: to.spouses.map((t) => ({ at: t.at, blood: (i) => blood(g, i, walk(i), t.at, t.line) })) });
  if (!w) return null;
  const route = (): Route => {
    if (w.by === 'self') return { path: [a], moves: '' };
    if (w.by === 'married') return { path: [a, b], moves: 'm' };
    if (w.by === 'step') return { path: [a, b], moves: w.gen > 0 ? 'v' : '^' };
    if (w.by === 'beyond') {
      const path = [a, w.via];
      for (let c = w.root as number; c !== -1; c = to.line.f[c]) path.push(c);
      return { path, moves: 'um' + 'd'.repeat(w.gen + 1) };
    }
    const r = w.r as Blood;
    if (w.by === 'spouse') { const on = bloodRoute(r, walk(w.via), to.line); return { path: [a].concat(on.path), moves: 'm' + on.moves }; }
    if (w.by === 'blood') return bloodRoute(r, walk(a), to.line);
    const on = bloodRoute(r, walk(a), (to.spouses.find((t) => t.at === w.via) as Anchor['spouses'][number]).line);
    return { path: on.path.concat(b), moves: on.moves + 'm' };
  };
  return { pre: w.pre, core: w.core, ...route() };
}
export function bare(w: Words | null): string { return !w || w.core === 'same person' ? '' : (w.possible ? 'possible ' : '') + w.pre + w.core; }
/* proven links first; then, where the record has possible parents at all, with those counted as parents */
export function relate(g: Graph, a: number, to: Anchor, toLead: () => Anchor | null): Words | null {
  const sure = describe(g, a, to);
  if (sure) return sure;
  const second = toLead(), found = second && g.withLeads ? describe(g.withLeads, a, second) : null;
  return found ? { ...found, possible: true } : null;
}

/* ---------- the side of the family ---------- */
/** 'p' the father's side, 'm' the mother's, 'r' the person's own line (and whoever is on both), 'n' neither. */
export type Shade = 'p' | 'm' | 'r' | 'n';
/* the fewest generations between one person and everyone who shares an ancestor with them (-1: nobody shared):
   one walk down from all their ancestors at once (`line`), the nearest first */
function bloodDistance(g: Graph, line: Line): Int32Array {
  const d = new Int32Array(g.of.length).fill(-1), levels: number[][] = [];
  for (const i of line.list) (levels[line.d[i]] ||= []).push(i);
  for (let k = 0; k < levels.length; k++) {
    for (const i of levels[k]) {
      if (d[i] >= 0) continue;
      d[i] = k;
      for (const c of g.kids[i]) if (d[c] < 0) (levels[k + 1] ||= []).push(c);
    }
  }
  return d;
}
/** Everyone's side as seen from one person, in one go (a list colours hundreds of chips). The definition is the
    API's (`relativesOf` in services/api/src/core/tree.ts, whose 'b' is 'r' here, and whose 's' and null are 'n'): the father's side is the father, his ancestors and
    everyone descended from any of them, possible parents counted; the mother's likewise. Someone who married in
    takes the side of the relative whom `describe` words them through, chosen in the same order. */
export function sidesFrom(g: Graph, at: number): Shade[] {
  const wide = g.withLeads || g, n = g.of.length;
  const below = (tops: number[]): Uint8Array => {
    const seen = new Uint8Array(n), list = tops.slice();
    for (const i of list) seen[i] = 1;
    for (let k = 0; k < list.length; k++) for (const c of wide.kids[list[k]]) if (!seen[c]) { seen[c] = 1; list.push(c); }
    return seen;
  };
  const through = (sex: 'M' | 'F'): Uint8Array => {
    const parent = wide.par[at].find((i) => g.of[i].sex === sex);
    return below(parent === undefined ? [] : lineage(wide, parent).list);
  };
  const own = below([at]), paternal = through('M'), maternal = through('F');
  const of = (i: number): Shade => (own[i] || (paternal[i] && maternal[i]) ? 'r' : paternal[i] ? 'p' : maternal[i] ? 'm' : 'n');
  const out: (Shade | null)[] = new Array<Shade | null>(n).fill(null);
  /* proven links first, then possible parents for whoever those did not reach, as the words do */
  const pass = (f: Graph): void => {
    const line = lineage(f, at), mine = bloodDistance(f, line), theirs = f.sp[at].map((t) => bloodDistance(f, lineage(f, t)));
    for (let a = 0; a < n; a++) {
      if (out[a]) continue;
      if (a === at) { out[a] = 'r'; continue; }
      if (f.sp[a].indexOf(at) >= 0) { out[a] = 'n'; continue; }
      if (mine[a] >= 0) { out[a] = of(a); continue; }
      let by = -1;
      for (const s of f.sp[a]) if (mine[s] >= 0 && (by < 0 || mine[s] < mine[by])) by = s;
      /* nearer through the starting person's own marriage: the husband's or wife's relative, on neither side */
      if (theirs.some((d) => d[a] >= 0 && (by < 0 || d[a] < mine[by]))) out[a] = 'n';
      else if (by >= 0) out[a] = of(by);
      else {
        for (const q of f.par[a]) {
          const step = stepAncestor(f, q, { line });
          if (step) { out[a] = of(step.at); break; }
        }
      }
    }
  };
  pass(g);
  if (g.withLeads) pass(g.withLeads);
  return out.map((s) => s || 'n');
}

/* ---------- the route as a small tree ---------- */
export interface TieStep {
  id: string;
  /** how this person hangs from the one above in the same column (none for the head of a column); `step`: their
      stepchild, by a link recorded on its own (then the two are the whole tree) */
  by?: 'child' | 'married' | 'step';
  /** the link to the one above (the shared ancestor, for the head of a branch) rests on an unproven parent */
  unproven?: true;
}
export interface Tie {
  /** what the person is in it: a direct ancestor or descendant of the starting person, or tied another way */
  of: 'ancestor' | 'descendant' | 'other';
  /** the shared ancestors the two branches come down from (one, or both of the couple); [] otherwise */
  shared: string[];
  /** top to bottom: one line, or two columns (down to the person, then down to the starting person) */
  arms: TieStep[][];
  /** the heads of the two columns are married to each other (a step-brother, a step-aunt) */
  wed?: true;
}
export const tiePeople = (t: Tie): number => t.shared.length + t.arms.reduce((n, a) => n + a.length, 0);
/** The tree of a relationship, from the very people its words were worked out through (`g`: the graph of proven
    links that `relate` was given). */
export function tieOf(g: Graph, w: Words): Tie {
  const { path, moves } = w, found = w.possible && g.withLeads ? g.withLeads : g;
  const proven = (child: number, parent: number): boolean => g.par[child].indexOf(parent) >= 0;
  /* one column of the tree, from the positions in order; `by[i]`: how path[i + 1] is tied to path[i], going down */
  const column = (at: number[], by: string, above?: number): TieStep[] => at.map((j, i) => {
    const step: TieStep = { id: g.ids[j] };
    if (i) step.by = by[i - 1] === 'm' ? 'married' : 'child';
    const parent = i ? (step.by === 'child' ? at[i - 1] : undefined) : above;
    if (parent !== undefined && !proven(j, parent)) step.unproven = true;
    return step;
  });
  /* a step link of its own: the two of them, the step-parent on top */
  if (moves === 'v' || moves === '^') {
    const [elder, younger] = moves === 'v' ? path : [path[1], path[0]];
    return { of: 'other', shared: [], arms: [[{ id: g.ids[elder] }, { id: g.ids[younger], by: 'step' }]] };
  }
  /* a step-brother, a step-great-aunt: up to a parent, across their marriage, and down the starting person's line */
  if (moves.startsWith('umd')) return { of: 'other', shared: [], wed: true, arms: [column([path[1], path[0]], 'd'), column(path.slice(2), moves.slice(2))] };
  const first = moves.startsWith('m') ? 1 : 0, last = moves.length - (moves.length > first && moves.endsWith('m') ? 1 : 0);
  const up = moves.slice(first, last).split('u').length - 1, down = last - first - up;
  /* only downwards from the person: they are the eldest */
  if (!up) return { of: down && moves.indexOf('m') < 0 ? 'ancestor' : 'other', shared: [], arms: [column(path, moves)] };
  /* only upwards: drawn from the far end, where the eldest is */
  if (!down) return { of: moves.indexOf('m') < 0 ? 'descendant' : 'other', shared: [], arms: [column(path.slice().reverse(), moves.split('').reverse().join(''))] };
  /* two branches under the nearest common ancestor */
  const top = first + up, apex = path[top], x = path[top - 1], y = path[top + 1];
  /* the other of the couple, when both branches come down from both, and as surely as from the one found */
  const other = found.par[x].find((j) => j !== apex && found.par[y].indexOf(j) >= 0 && proven(x, j) === proven(x, apex) && proven(y, j) === proven(y, apex));
  const shared = other === undefined ? [apex] : g.of[other].sex === 'M' ? [other, apex] : [apex, other];
  const theirs = path.slice(0, top).reverse(), mine = path.slice(top + 1);
  /* theirs is walked upwards in the path: the marriage at its far end comes last once it is turned round */
  return { of: 'other', shared: shared.map((j) => g.ids[j]), arms: [column(theirs, moves.slice(0, top - 1).split('').reverse().join(''), apex), column(mine, moves.slice(top + 1), apex)] };
}
