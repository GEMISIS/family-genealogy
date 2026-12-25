/* The starting person: the one person the whole app counts from. The tree is drawn from them, a
   relationship is worded to them ("your 3rd great-grandfather", "Tess’s great-aunt"), and the numbers on
   Home are theirs.

   Default: the signed-in member's own person; in the read-only build, or for a member without a person, the
   configured root (the first of `st.ROOTS`). A member's choice is remembered per account (localStorage, under
   a key that carries the account's `sub`; one fixed key in the read-only build) with the last five picks.
   Where the API keeps the choice too (`/api/me/start`, start-api.ts), it is told of each change and asked
   once per visit, so the choice made on one device is the starting person on the next; without the route,
   or without the network, the browser's own memory stands.

   Everything is worked out in the browser from the people index the app already holds (`st.index`: parents,
   possible parents, spouses, the build's `steps`), the same in both modes. The wording is that of the API's
   `GET /api/relationship` (services/api/src/core/tree.ts, `describe`): blood relations follow proven parents
   only; a marriage to an ancestor reads "step-…" only where the child's `steps` entry says so; whoever is not
   reached that way is looked for again with possible, unproven parents counted, and is then "possible …"
   (`relativesOf` there, the bulk form behind `GET /api/tree/relative`, does the same). One thing is added,
   as the build words it: the child of a step-ancestor by another marriage ("step-great-aunt").

   One walk up from the starting person is kept (and one from each of their spouses); the label of anyone
   else costs one walk up from that person, and is kept until the starting person or the record changes. */
import './ui.ts';
import { A, st, u } from './core.ts';
import { nav } from './nav.ts';
import { readStart, writeStart } from './start-api.ts';
import type { LightPerson, PersonLine } from './types.ts';

/** One direct ancestor of the starting person. */
export interface StartAncestor {
  id: string;
  /** generations above the starting person (1 = a parent) */
  gen: number;
  /** Ahnentafel number (the father of n is 2n, the mother 2n + 1; the smallest when someone is an ancestor twice) */
  ahn: number;
  /** reached only through a possible, unproven parent (drawn only while leads are switched on) */
  lead?: true;
}
/** The starting person's ancestors, counted (see `A.ancestry`). */
export interface Ancestry {
  /** On the evidence: the ancestors reached by confirmed and probable links only, and how many generations
      above the starting person they go (1 = parents only). These are the headline figures: leads never add to them. */
  ancestors: number;
  generations: number;
  proven: StartAncestor[];
  /** How many more are reached only through an unproven lead (counted whether or not the tree is showing them). */
  leads: number;
  /** What the tree draws now: the proven ancestors, and the leads (marked `lead`) while their switch is on. */
  list: StartAncestor[];
}
/** "3 more are unproven leads" for the line that stands apart from the headline; "" when there are none. */
export function leadsSaid(n: number): string { return n ? n.toLocaleString('en-US') + (n === 1 ? ' more is an unproven lead' : ' more are unproven leads') : ''; }
/** One descendant of the starting person. */
export interface StartDescendant {
  id: string;
  /** generations below the starting person, as a negative number (-1 = a child) */
  gen: number;
}
export interface RelOptions {
  /** the bare relationship with a capital, for a chip or a column: "3rd great-grandfather" rather than "your 3rd great-grandfather" */
  short?: boolean;
}
/** `detail` of the `fh:start` event on `window`. */
export interface StartChange {
  /** the starting person now */
  id: string | null;
}

declare module './core.ts' {
  interface App {
    /** The starting person now (a line of the people index), or null while there is no record. */
    start(): LightPerson | null;
    /** Changes the starting person (null: back to the default), remembers it, fires `fh:start` on `window`
        and draws the current page again. An id that is not in the record counts as null. */
    setStart(id: string | null): void;
    /** Generations from the starting person up to this ancestor (1 = a parent), negative down to a
        descendant, 0 for the starting person, null for anyone outside the direct line. Proven parents only. */
    gen(id: string): number | null;
    /** What this person is to the starting person, in words: "your 3rd great-grandfather" when the starting
        person is the member's own, "<First name>’s 3rd great-grandfather" otherwise; "" when no link is on
        record. `short`: the bare relationship with a capital ("3rd great-grandfather"). */
    rel(id: string, opts?: RelOptions): string;
    /** The starting person's direct ancestors, nearest first (by Ahnentafel number). Unproven leads are
        included, marked `lead`, while the viewer has leads switched on (`st.showLeads`). */
    ancestors(): StartAncestor[];
    /** The one count of the starting person's ancestors that Home and Tree both say, in its two tiers: the
        proven ancestors and their generations (the headline), and how many more are unproven leads. The
        figures are the same whether the leads switch is on or off. */
    ancestry(): Ancestry;
    /** The compact switcher, the same markup on every page that follows the starting person. */
    startSwitcher(): string;
    /** Wires every switcher under `root` (call it after `u.show`). */
    bindStartSwitcher(root: HTMLElement): void;
    /** The Tree page's own person, for as long as that page is showing: while set (and in the record),
        everything here counts from them instead of the remembered starting person, which is left as it
        was. The router puts it back to null before every page; the Tree page sets it again. */
    lookFrom(id: string | null): void;

    /* ---- beyond the contract ---- */
    /** The starting person's descendants, nearest first. */
    descendants(): StartDescendant[];
    /** true when the starting person is the signed-in member's own person (labels then say "your") */
    startIsMe(): boolean;
    /** true when no choice was made (or it was undone): the starting person is the default one */
    startIsDefault(): boolean;
    /** "your", or "<First name>’s": what goes before a relationship to the starting person */
    startWhose(): string;
    /** The line of descent: ids from this ancestor down to the starting person (both included), through an
        unproven parent only while leads are switched on. [] when the person is not an ancestor. */
    lineTo(id: string): string[];
    /** The first name a relationship is worded with ("Tess"), titles and nicknames left out. */
    firstName(p: { name?: string }): string;
    /** What person a is to person b, bare and lower-case ("great-aunt", "wife of great-uncle"), "" when no
        link is on record: `A.rel` for any pair. Not kept between calls: for a handful of people, not a list. */
    relBetween(a: string, b: string): string;
  }
}

/* ---------- the family graph, as positions in the index (rebuilt when the index is replaced) ---------- */
interface Graph {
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
let G: Graph | null = null;
function graph(): Graph {
  if (G && G.of === st.index) return G;
  const of = st.index, n = of.length, pos = new Map<string, number>(), ids: string[] = [];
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
  G = { of, ids, pos, par, lead, kids, sp, withLeads };
  memo = null;
  return G;
}

/* ---------- walks up ---------- */
/** Everyone above one person: generations up (-1 = not an ancestor; 0 = the person) and whom each was reached from. */
interface Line {
  d: Int32Array;
  f: Int32Array;
  /** the people in it, nearest first */
  list: number[];
}
function lineage(g: Graph, start: number): Line {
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
interface Blood {
  /** generations from the first person up to the nearest common ancestor, and from the second */
  da: number;
  db: number;
  kind: BloodKind;
  half: boolean;
  /** positions from the first person, up to the common ancestor, down to the second */
  path: number[];
}
function sexOf(p: LightPerson): Sex { return p.sex === 'M' || p.sex === 'F' ? p.sex : 'U'; }
function pick(sex: Sex, m: string, f: string, other: string): string { return sex === 'M' ? m : sex === 'F' ? f : other; }
function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return n + 'th';
  return n + (n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th');
}
function greats(n: number, base: string): string { return n <= 0 ? base : n === 1 ? 'great-' + base : ordinal(n) + ' great-' + base; }

/* a is the first person (its own walk, la), b the second (lb) */
function blood(g: Graph, a: number, la: Line, b: number, lb: Line): Blood | null {
  if (a === b) return { da: 0, db: 0, kind: 'self', half: false, path: [a] };
  let best = -1, bestDa = 0, bestDb = 0;
  for (const i of la.list) {
    const db = lb.d[i];
    if (db < 0) continue;
    const da = la.d[i];
    if (best === -1 || da + db < bestDa + bestDb ||
      (da + db === bestDa + bestDb && Math.min(da, db) < Math.min(bestDa, bestDb)) ||
      (da + db === bestDa + bestDb && Math.min(da, db) === Math.min(bestDa, bestDb) && i < best)) { best = i; bestDa = da; bestDb = db; }
  }
  if (best === -1) return null;
  const up: number[] = [], down: number[] = [];
  for (let c = best; c !== -1; c = la.f[c]) up.push(c);
  for (let c = best; c !== -1; c = lb.f[c]) down.push(c);
  const path = up.reverse().concat(down.slice(1)), da = bestDa, db = bestDb;
  let kind: BloodKind, half = false;
  if (da === 0) kind = db === 1 ? 'parent' : 'ancestor';
  else if (db === 0) kind = da === 1 ? 'child' : 'descendant';
  else if (da === 1 && db === 1) {
    kind = 'sibling';
    const pa = g.par[a], pb = g.par[b], shared = pa.filter((x) => pb.indexOf(x) >= 0).length;
    half = shared === 1 && pa.length >= 2 && pb.length >= 2;
  } else if (da === 1) kind = 'pibling';
  else if (db === 1) kind = 'nibling';
  else kind = 'cousin';
  return { da, db, kind, half, path };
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
/* what kind of step relation `spouse` is to `child`, as the build recorded it on the child ("step", "earlier", "other") */
function stepKind(g: Graph, child: number, spouse: number): string | undefined {
  const id = g.ids[spouse], hit = (g.of[child].steps || []).find((s) => s && s.id === id);
  return hit ? hit.kind : undefined;
}

/** A relationship in two parts, so "your" can go where it belongs: "wife of " + "great-uncle" reads
    "wife of your great-uncle", "grandfather of " + "wife" reads "grandfather of your wife"; `possible`: the
    link holds only if an unproven parent is the parent. */
interface Words {
  pre: string;
  core: string;
  possible?: boolean;
}
/** The walks kept for the second person of `describe`: their own, and their spouses'. */
interface Anchor {
  at: number;
  line: Line;
  spouses: { at: number; line: Line }[];
}
function anchor(g: Graph, b: number): Anchor {
  return { at: b, line: lineage(g, b), spouses: g.sp[b].map((t) => ({ at: t, line: lineage(g, t) })) };
}
/* a married one of b's ancestors after the child in b's line was born: the generation of that ancestor (0: a is no step-ancestor) */
function stepAncestor(g: Graph, a: number, to: Anchor): number {
  let gen = 0;
  for (const s of g.sp[a]) {
    const k = to.line.d[s];
    if (k < 1) continue;
    /* the child of s in b's line is whom s was reached from */
    if (stepKind(g, to.line.f[s], a) === 'step' && (!gen || k < gen)) gen = k;
  }
  return gen;
}
/* What person a is to the person of the anchor. Null when no link is on record. */
function describe(g: Graph, a: number, to: Anchor): Words | null {
  const b = to.at, sa = sexOf(g.of[a]);
  if (a === b) return { pre: '', core: 'same person' };
  if (g.sp[a].indexOf(b) >= 0) return { pre: '', core: spouseWord(sa) };
  const la = lineage(g, a), direct = blood(g, a, la, b, to.line);
  if (direct) return { pre: '', core: bloodLabel(direct, sa) };
  let found: Words | null = null, foundLen = Infinity;
  /* a is married to a blood relative of b */
  for (const s of g.sp[a]) {
    const r = blood(g, s, lineage(g, s), b, to.line);
    if (!r || r.path.length >= foundLen) continue;
    const ss = sexOf(g.of[s]);
    if (r.kind === 'child') found = { pre: '', core: pick(sa, 'son-in-law', 'daughter-in-law', 'child-in-law') };
    else if (r.kind === 'sibling') found = { pre: '', core: pick(sa, 'brother-in-law', 'sister-in-law', 'sibling-in-law') };
    else if (r.kind === 'parent' || r.kind === 'ancestor') {
      /* whether marrying b's ancestor makes a step-relation depends on the order of events, which the build records on that ancestor's child in the line */
      const kind = stepKind(g, r.path[1], a);
      if (kind === 'step') found = { pre: '', core: r.kind === 'parent' ? pick(sa, 'stepfather', 'stepmother', 'step-parent') : 'step-' + bloodLabel(r, sa) };
      else found = { pre: (kind === 'earlier' ? 'earlier ' : '') + spouseWord(sa) + ' of ', core: bloodLabel(r, ss) };
    } else found = { pre: spouseWord(sa) + ' of ', core: bloodLabel(r, ss) };
    foundLen = r.path.length;
  }
  /* a is a blood relative of someone b is married to */
  for (const t of to.spouses) {
    const r = blood(g, a, la, t.at, t.line);
    if (!r || r.path.length >= foundLen) continue;
    const tx = sexOf(g.of[t.at]);
    if (r.kind === 'parent') found = { pre: '', core: pick(sa, 'father-in-law', 'mother-in-law', 'parent-in-law') };
    else if (r.kind === 'sibling') found = { pre: '', core: pick(sa, 'brother-in-law', 'sister-in-law', 'sibling-in-law') };
    else if ((r.kind === 'child' || r.kind === 'descendant') && stepKind(g, r.path[r.path.length - 2], b) === 'step') found = { pre: '', core: r.kind === 'child' ? pick(sa, 'stepson', 'stepdaughter', 'stepchild') : 'step-' + bloodLabel(r, sa) };
    else found = { pre: bloodLabel(r, sa) + ' of ', core: spouseWord(tx) };
    foundLen = r.path.length;
  }
  if (found) return found;
  /* the child of a step-ancestor who shares no parent with the line: a step-brother, a step-great-aunt */
  for (const q of g.par[a]) {
    const k = stepAncestor(g, q, to);
    if (k) return { pre: '', core: 'step-' + (k === 1 ? pick(sa, 'brother', 'sister', 'sibling') : greats(k - 2, pick(sa, 'uncle', 'aunt', 'aunt or uncle'))) };
  }
  return null;
}
function cap(s: string): string { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
function bare(w: Words | null): string { return !w || w.core === 'same person' ? '' : (w.possible ? 'possible ' : '') + w.pre + w.core; }
/* proven links first; then, where the record has possible parents at all, with those counted as parents */
function relate(g: Graph, a: number, to: Anchor, toLead: () => Anchor | null): Words | null {
  const sure = describe(g, a, to);
  if (sure) return sure;
  const second = toLead(), found = second && G && G.withLeads ? describe(G.withLeads, a, second) : null;
  return found ? { pre: found.pre, core: found.core, possible: true } : null;
}

/* ---------- what is remembered ---------- */
interface Saved {
  id: string | null;
  recent: string[];
}
const RECENT = 5;
let savedKey = '', saved: Saved = { id: null, recent: [] };
function key(): string { return 'fh-start' + (st.api && st.user ? ':' + st.user.sub : ''); }
function isSaved(x: unknown): x is { id?: unknown; recent?: unknown } { return typeof x === 'object' && x !== null; }
function remembered(): Saved {
  const k = key();
  if (k === savedKey) return saved;
  savedKey = k; saved = { id: null, recent: [] }; memo = null;
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(k) || 'null');
    if (isSaved(raw)) {
      if (typeof raw.id === 'string') saved.id = raw.id;
      if (Array.isArray(raw.recent)) saved.recent = raw.recent.filter((x): x is string => typeof x === 'string').slice(0, RECENT);
    }
  } catch (e) { /* nothing remembered, or a browser that keeps nothing */ }
  return saved;
}
function remember(): void { try { localStorage.setItem(savedKey, JSON.stringify(saved)); } catch (e) { /* the choice lasts for this visit */ } }
/* Api mode, once per account and visit, and never before identity is settled (the record is loaded by then):
   what the server remembers replaces what this browser does, and the page is drawn again if that changes
   the starting person. A choice made here while the answer was on its way wins. */
let askedFor = '', changedSince = false;
function askServer(): void {
  const k = key();
  if (!st.api || !st.user || !st.loaded || askedFor === k || (typeof A.gated === 'function' && A.gated())) return;
  askedFor = k; changedSince = false;
  const was = startId();
  readStart().then((r) => {
    if (!r || changedSince || key() !== k) return;
    const s = remembered(), mine = myId();
    /* a member with no person of their own has no "own" for the server to fall back to: the browser's choice stands */
    if (mine || r.chosen) s.id = r.chosen && r.start && r.start.id !== mine ? r.start.id : null;
    const seen: Record<string, 1> = {};
    s.recent = r.recent.map((x) => x.id).concat(s.recent).filter((id) => (seen[id] ? false : (seen[id] = 1))).slice(0, RECENT);
    remember();
    if (startId() === was) return;
    memo = null;
    announce();
  }, () => { /* not reachable: the browser's own memory stands */ });
}
function announce(): void {
  const detail: StartChange = { id: startId() };
  window.dispatchEvent(new CustomEvent<StartChange>('fh:start', { detail }));
  if (typeof A.route === 'function') A.route();
}

function myId(): string | null { const id = st.api && st.user ? st.user.personId : null; return id && st.P[id] ? id : null; }
function rootId(): string | null { const id = st.ROOTS[0]; return id && st.P[id] ? id : null; }
function defaultId(): string | null { return myId() || rootId(); }
/* the Tree page's own person (A.lookFrom): a lens over the remembered choice, never written to it */
let lens: string | null = null;
A.lookFrom = (id) => { lens = id; };
/* Every page counts from the signed-in person (the configured root where nobody is signed in). There is no
   "starting from" choice any more: the Tree page shows someone else's tree through its own lens (above), and
   the earlier remembered choice is left stored but no longer read here. */
function startId(): string | null { if (lens && st.P[lens]) return lens; return defaultId(); }
function current(): string | null { askServer(); return startId(); }

/* ---------- what is worked out for one starting person (dropped when they, the account or the record change) ---------- */
interface Memo {
  of: LightPerson[];
  id: string;
  own: boolean;
  whose: string;
  to: Anchor;
  /** the same with possible parents counted (made when first needed; null when the record has none) */
  toLead: Anchor | null | undefined;
  rel: Map<string, Words | null>;
  down: Map<string, number> | null;
  anc: { leads: boolean; list: StartAncestor[] } | null;
  tiers: Ancestry | null;
}
let memo: Memo | null = null;
function now(): Memo | null {
  const g = graph(), id = current();
  if (!id) return null;
  const own = id === myId();
  if (memo && memo.of === g.of && memo.id === id && memo.own === own) return memo;
  const at = g.pos.get(id);
  if (at === undefined) return null;
  memo = { of: g.of, id, own, whose: own ? 'your' : firstName(g.of[at]) + '’s', to: anchor(g, at), toLead: undefined, rel: new Map(), down: null, anc: null, tiers: null };
  return memo;
}
/* "Dr. Hugh “Red” Rowan" → "Hugh" */
function firstName(p: { name?: string }): string {
  const parts = String(p.name || '').replace(/[“"(][^”")]*[”")]/g, ' ').replace(/^\s*((Dr|Rev|Capt|Gov|Mrs|Mr|Col|Sgt|Lt|Maj|Gen)\.|Judge|Sir|Dame)\s+/i, '').trim().split(/\s+/);
  return parts[0] || String(p.name || '');
}
A.firstName = firstName;
function leadAnchor(m: Memo): Anchor | null {
  const g = graph();
  if (m.toLead === undefined) m.toLead = g.withLeads ? anchor(g.withLeads, m.to.at) : null;
  return m.toLead;
}
function words(m: Memo, id: string): Words | null {
  const had = m.rel.get(id);
  if (had !== undefined) return had;
  const g = graph(), a = g.pos.get(id);
  const w = a === undefined ? null : relate(g, a, m.to, () => leadAnchor(m));
  m.rel.set(id, w);
  return w;
}

A.start = () => { const id = current(); return id ? st.P[id] || null : null; };
A.startIsMe = () => { const id = startId(); return !!id && id === myId(); };
A.startIsDefault = () => startId() === defaultId();
A.startWhose = () => { const m = now(); return m ? m.whose : ''; };
A.gen = (id) => {
  const m = now(), g = graph(), a = g.pos.get(id);
  if (!m || a === undefined) return null;
  if (m.to.line.d[a] >= 0) return m.to.line.d[a];
  if (!m.down) {
    const down = new Map<string, number>(), list = [m.to.at], depth = new Map<number, number>([[m.to.at, 0]]);
    for (let k = 0; k < list.length; k++) for (const c of g.kids[list[k]]) { if (depth.has(c)) continue; const d = (depth.get(list[k]) || 0) + 1; depth.set(c, d); down.set(g.ids[c], -d); list.push(c); }
    m.down = down;
  }
  const d = m.down.get(id);
  return d === undefined ? null : d;
};
A.lineTo = (id) => {
  const m = now(), g = graph(), a = g.pos.get(id);
  if (!m || a === undefined) return [];
  const second = st.showLeads && m.to.line.d[a] < 0 ? leadAnchor(m) : null, l = second ? second.line : m.to.line;
  if (l.d[a] < 1) return [];
  const out: string[] = [];
  for (let c = a; c !== -1; c = l.f[c]) out.push(g.ids[c]);
  return out;
};
A.descendants = () => {
  const m = now();
  if (!m) return [];
  A.gen(m.id);
  const out: StartDescendant[] = [];
  (m.down || new Map<string, number>()).forEach((gen, id) => { out.push({ id, gen }); });
  return out;
};
A.rel = (id, opts) => {
  const m = now();
  if (!m) return '';
  const w = words(m, id), short = !!(opts && opts.short);
  if (!w) return '';
  if (w.core === 'same person') return m.own ? (short ? 'You' : 'you') : '';
  if (short) return cap(bare(w));
  return (w.possible ? 'possibly ' : '') + w.pre + m.whose + ' ' + w.core;
};
A.relBetween = (a, b) => {
  const g = graph(), ia = g.pos.get(a), ib = g.pos.get(b);
  if (ia === undefined || ib === undefined) return '';
  const to = anchor(g, ib);
  return bare(relate(g, ia, to, () => (g.withLeads ? anchor(g.withLeads, ib) : null)));
};
/* Everyone above one person, by Ahnentafel number. The same walk as the pedigree's (`u.par`): the parents to draw,
   two at most; with `leads`, a possible parent stands where a proven one is missing, and whoever is reached only
   through one is marked `lead`. */
function ancestorsOf(start: string, leads: boolean): StartAncestor[] {
  const ahn = new Map<string, number>(), lead = new Set<string>();
  let fr: string[] = [start];
  ahn.set(start, 1);
  while (fr.length) {
    const nx: string[] = [];
    for (const id of fr) {
      const p = st.P[id], at = ahn.get(id) || 1, viaLead = lead.has(id);
      (leads && p.leadParents ? p.parents.concat(p.leadParents).slice(0, 2) : p.parents || []).filter((pid) => st.P[pid]).forEach((pid, i) => {
        const q = st.P[pid];
        if (!q || pid === start) return;
        const n = at * 2 + (q.sex === 'F' ? 1 : q.sex === 'M' ? 0 : i), had = ahn.get(pid);
        if (had !== undefined && had <= n) return;
        ahn.set(pid, n);
        if (viaLead || p.parents.indexOf(pid) < 0) lead.add(pid); else lead.delete(pid);
        nx.push(pid);
      });
    }
    fr = nx;
  }
  const list: StartAncestor[] = [];
  ahn.forEach((n, id) => { if (id === start) return; const e: StartAncestor = { id, gen: Math.floor(Math.log2(n)), ahn: n }; if (lead.has(id)) e.lead = true; list.push(e); });
  list.sort((x, y) => x.ahn - y.ahn);
  return list;
}
A.ancestors = () => {
  const m = now();
  if (!m) return [];
  const leads = !!st.showLeads;
  if (m.anc && m.anc.leads === leads) return m.anc.list;
  const list = ancestorsOf(m.id, leads);
  m.anc = { leads, list };
  return list;
};
A.ancestry = () => {
  const m = now(), list = A.ancestors();
  if (!m) return { ancestors: 0, generations: 0, proven: [], leads: 0, list };
  if (!m.tiers) {
    /* proven: reached by confirmed and probable links alone, and not themselves graded a lead or rejected */
    const unproven = (id: string): boolean => { const p = st.P[id]; return !!p.possible || p.status === 'lead' || p.status === 'rejected'; };
    const proven = ancestorsOf(m.id, false).filter((a) => !unproven(a.id)), sure = new Set(proven.map((a) => a.id));
    m.tiers = { ancestors: proven.length, generations: proven.reduce((g, a) => Math.max(g, a.gen), 0), proven, leads: ancestorsOf(m.id, true).filter((a) => !sure.has(a.id)).length, list };
  }
  return { ...m.tiers, list };
};
A.setStart = (id) => {
  const s = remembered(), to = id && st.P[id] ? id : null;
  s.id = to && to !== defaultId() ? to : null;
  if (to) s.recent = [to].concat(s.recent.filter((x) => x !== to)).slice(0, RECENT);
  remember();
  memo = null; changedSince = true;
  /* the server's "null" is the member's own person: for a member without one the default is sent by its id */
  if (st.api && st.user) writeStart(s.id || (myId() ? null : rootId())).then(null, () => { /* kept in this browser all the same */ });
  const d = u.$<HTMLDialogElement>('start-dlg'), fromPanel = !!(d && d.open);
  opener = null; /* the page is drawn again: the button that opened the panel will be gone */
  closePanel();
  announce();
  /* chosen in the panel: back to the switcher of the page as it is now, where the reader was */
  const again = fromPanel ? u.main.querySelector<HTMLElement>('[data-start-open]') : null;
  if (again) again.focus({ preventScroll: true });
};

/* ---------- the switcher ---------- */
/* No page draws a "Starting from" bar any more (the owner asked for it to go, page by page, until none was
   left). The function stays so that the pages that used to place it need not change: it draws nothing. */
A.startSwitcher = () => '';
A.bindStartSwitcher = (root) => {
  root.querySelectorAll<HTMLElement>('[data-start-open]').forEach((b) => {
    if (b.dataset.startBound) return;
    b.dataset.startBound = '1';
    b.addEventListener('click', () => { openPanel(b); });
  });
};

interface Choice {
  id: string;
  label: string;
  sub: string;
}
function line(p: PersonLine): string { return u.when(p); }
function choices(): { main: Choice[]; recent: Choice[] } {
  const me = myId(), root = rootId(), main: Choice[] = [], seen: Record<string, 1> = {};
  const add = (id: string, label: string, sub: string): void => { main.push({ id, label, sub }); seen[id] = 1; };
  if (me) {
    add(me, 'Me', [st.P[me].name, line(st.P[me])].filter(Boolean).join(' · '));
    const kids = (st.KIDS[me] || []).filter((k) => st.P[k]).sort((x, y) => u.byBirth(st.P[x], st.P[y]));
    const grand: string[] = [];
    kids.forEach((k) => { (st.KIDS[k] || []).forEach((c) => { if (st.P[c] && grand.indexOf(c) < 0 && kids.indexOf(c) < 0) grand.push(c); }); });
    grand.sort((x, y) => u.byBirth(st.P[x], st.P[y]));
    const word = (id: string, m: string, f: string, o: string): string => { const q = st.P[id]; return 'Your ' + (q.sex === 'M' ? m : q.sex === 'F' ? f : o); };
    kids.forEach((k) => { add(k, st.P[k].name, [word(k, 'son', 'daughter', 'child'), line(st.P[k])].filter(Boolean).join(' · ')); });
    grand.forEach((k) => { add(k, st.P[k].name, [word(k, 'grandson', 'granddaughter', 'grandchild'), line(st.P[k])].filter(Boolean).join(' · ')); });
  }
  if (root) main.push({ id: root, label: 'The whole family', sub: 'Starting with ' + st.P[root].name });
  const recent = remembered().recent.filter((id) => st.P[id] && !seen[id] && id !== root).map((id) => ({ id, label: st.P[id].name, sub: line(st.P[id]) }));
  return { main, recent };
}
let opener: HTMLElement | null = null;
function panel(): HTMLDialogElement {
  const had = u.$<HTMLDialogElement>('start-dlg');
  if (had) return had;
  const d = document.createElement('dialog');
  d.id = 'start-dlg'; d.className = 'start-dlg'; d.setAttribute('aria-labelledby', 'start-dlg-t');
  document.body.appendChild(d);
  d.addEventListener('click', (e) => {
    if (e.target === d) { closePanel(); return; } /* the backdrop */
    if (u.hit(e, '[data-start-close]')) { closePanel(); return; }
    const b = u.hit(e, '[data-start-id]');
    if (b) A.setStart(b.dataset.startId || null);
  });
  d.addEventListener('close', () => { d.classList.remove('searching'); if (opener && document.contains(opener)) opener.focus(); opener = null; });
  nav.onChange(closePanel);
  window.addEventListener('resize', () => { if (d.open) place(d); });
  return d;
}
function closePanel(): void {
  const d = u.$<HTMLDialogElement>('start-dlg');
  if (!d || !d.open) return;
  if (typeof d.close === 'function') d.close(); else d.removeAttribute('open');
}
/* wide screens: a small panel under the button; phones: a sheet from the bottom (the style sheet's doing) */
function place(d: HTMLDialogElement): void {
  if (!opener || window.matchMedia('(max-width: 720px)').matches) { d.style.left = d.style.top = ''; return; }
  const r = opener.getBoundingClientRect(), w = d.offsetWidth, h = d.offsetHeight, vw = document.documentElement.clientWidth, vh = window.innerHeight;
  d.style.left = Math.max(12, Math.min(r.left, vw - w - 12)) + 'px';
  d.style.top = Math.max(12, Math.min(r.bottom + 6, vh - h - 12)) + 'px';
}
function openPanel(from: HTMLElement): void {
  const d = panel(), c = choices(), cur = startId();
  let marked = false;
  const opt = (x: Choice): string => {
    const on = !marked && x.id === cur, p = st.P[x.id];
    if (on) marked = true;
    return '<li><button type="button" class="start-opt ' + u.sideClass(p) + '" data-start-id="' + u.esc(x.id) + '"' + (on ? ' aria-current="true"' : '') + '>' + u.avatar(p) +
      '<span class="start-opt-t"><b>' + u.esc(x.label) + '</b><span>' + u.esc(x.sub) + '</span></span>' + (on ? '<span class="start-now">Chosen</span>' : '') + '</button></li>';
  };
  const main = c.main.map(opt).join(''), recent = c.recent.map(opt).join('');
  d.innerHTML = '<div class="start-panel"><div class="start-head"><h2 id="start-dlg-t" tabindex="-1">Start from</h2><button type="button" class="btn quiet small" data-start-close>Close</button></div>' +
    '<p class="hint">The tree, the relationships and the numbers all count from this person.</p>' +
    '<ul class="start-list">' + main + '</ul>' +
    (recent ? '<h3 class="start-h">Chosen before</h3><ul class="start-list start-recent">' + recent + '</ul>' : '') +
    '<div class="field start-find" id="start-find-box"></div></div>';
  const pk = u.picker(u.el('start-find-box'), { id: 'start-find', label: 'Someone else', placeholder: 'Type a name', onChange: (p) => { if (p) A.setStart(p.id); } });
  /* on a phone the keyboard covers the lower half: while a name is being typed, the sheet shows only the search */
  pk.input.addEventListener('input', () => { d.classList.toggle('searching', !!pk.input.value.trim()); });
  opener = from;
  if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
  place(d);
  const first = d.querySelector<HTMLElement>('[aria-current]') || d.querySelector<HTMLElement>('.start-opt');
  (first || u.el('start-dlg-t')).focus();
}
