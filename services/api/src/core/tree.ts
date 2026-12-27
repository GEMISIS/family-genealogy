/**
 * Pure functions over the people of a snapshot: index building, search, ancestors, descendants,
 * sub-trees and relationship labels. No I/O and no AWS imports.
 *
 * Everything that would otherwise be recomputed per request (child lists, spouse links, search
 * text, sort orders) is built once per snapshot load in `buildIndex`, so a request is at worst one
 * linear pass over an array of strings. That keeps search and tree calls in the low milliseconds
 * at 50,000 people (see test/tree-scale.test.ts).
 */
import type { LightPerson, Person } from './types';

export { applyOverlays } from './overlays';

export const SEARCH_DEFAULT_LIMIT = 50;
export const SEARCH_MAX_LIMIT = 500;
export const SEARCH_MAX_WORDS = 8;
export const TREE_MAX_UP = 12;
export const TREE_MAX_DOWN = 6;
/** A /api/tree answer never carries more people than this; `truncated` says when it was cut. */
export const TREE_MAX_PEOPLE = 5000;

// ---------------------------------------------------------------------------------------------
// text
// ---------------------------------------------------------------------------------------------

const SPECIAL: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', þ: 'th', ł: 'l', ı: 'i' };

/**
 * Lower-case and accent-free, whitespace collapsed. This is exactly what the light record's `q`
 * holds and what the browser's own `norm()` produces for plain Latin text, so both sides match.
 */
export function fold(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ßæœøđðþłı]/g, (c) => SPECIAL[c] ?? c)
    .replace(/\s+/g, ' ')
    .trim();
}

/** `fold` plus punctuation removed: apostrophes vanish (o'neil → oneil), the rest become spaces. */
export function squash(folded: string): string {
  return folded
    .replace(/['’‘`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Splits a query into at most SEARCH_MAX_WORDS words, each with the spellings that count as a hit. */
export function queryWords(q: string): string[][] {
  const words = fold(q).split(' ').filter(Boolean).slice(0, SEARCH_MAX_WORDS);
  return words.map((w) => {
    const s = squash(w);
    return s && s !== w ? [w, s] : [w];
  });
}

function matchesAll(haystack: string, words: string[][]): boolean {
  for (const alts of words) {
    let hit = false;
    for (const w of alts) {
      if (haystack.includes(w)) {
        hit = true;
        break;
      }
    }
    if (!hit) return false;
  }
  return true;
}

/** True when every word of the query occurs in the text (accent- and punctuation-insensitive). */
export function textMatches(searchText: string, words: string[][]): boolean {
  return matchesAll(searchText, words);
}

/** Builds the internal search text for an arbitrary string (used for sources). */
export function searchText(s: string): string {
  const f = fold(s);
  const q = squash(f);
  return q === f ? f : f + '\n' + q;
}

// ---------------------------------------------------------------------------------------------
// index
// ---------------------------------------------------------------------------------------------

const HEAVY = new Set(['narrative', 'bio', 'timeline', 'src', 'evidence', 'summary', 'wall', 'changes', 'media', 'buried', 'lived', 'aka', 'given', 'middle', 'middleDerived', 'nickname', 'birthMiddle', 'birthMiddleDerived', 'nameAtBirth']);

export function toLight(p: Person): LightPerson {
  const out: Record<string, unknown> = {};
  const rec = p as unknown as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    if (!HEAVY.has(k)) out[k] = rec[k];
  }
  const parts: string[] = [p.name];
  if (p.aka) for (const a of p.aka) if (typeof a === 'string') parts.push(a);
  // either surname and the middle names, now and at birth, find them. Added only where the name does not say their
  // words already (recorded or set on the site): one read from the name, or derived from a parent's surname inside
  // it, leaves the text as the record has it
  const named = fold(p.name);
  for (const s of [p.birthSurname, p.surname, p.middle, p.birthMiddle]) if (s && !fold(s).split(' ').every((w) => named.includes(w))) parts.push(s);
  if (p.born?.p) parts.push(p.born.p);
  if (p.died?.p) parts.push(p.died.p);
  if (p.lived) parts.push(p.lived);
  out.q = fold(parts.join(' '));
  out.bp = p.born?.p ?? '';
  out.nsrc = Array.isArray(p.src) ? p.src.length : 0;
  if (p.born) {
    if (typeof p.born.cc === 'string' && p.born.cc) out.bc = p.born.cc;
    if (typeof p.born.rg === 'string' && p.born.rg) out.br = p.born.rg;
    if (typeof p.born.then === 'string' && p.born.then) out.bt = p.born.then;
    if (typeof p.born.q === 'string' && p.born.q) out.bq = p.born.q;
  }
  return out as LightPerson;
}

export interface TreeIndex {
  /** Full records, in snapshot order. */
  people: Person[];
  /** Light records, same positions as `people`. */
  light: LightPerson[];
  /** id → position. */
  pos: Map<string, number>;
  /** Proven parents / children, as positions. */
  parents: number[][];
  children: number[][];
  /** Possible, unproven parents (`leadParents`) and the reverse links. */
  leadParents: number[][];
  leadChildren: number[][];
  /** 1 for everyone on the always-open direct lines (see `directLineMask`). */
  directLine: Uint8Array;
  /** 1 for everyone who belongs to nobody's branch (see `unattachedMask`). */
  unattached: Uint8Array;
  /** Spouse links, made symmetric. */
  spouses: number[][];
  /** Internal search text per person (folded, plus a punctuation-free copy when it differs). */
  search: string[];
  /** Birth year, 0 when unknown. */
  bornYear: Int32Array;
  /** Positions in each sort order. */
  orders: { gen: Int32Array; name: Int32Array; born: Int32Array };
}

function yearOf(p: Person): number {
  const d = p.born?.d;
  if (d) {
    const m = /(\d{4})/.exec(d);
    if (m) return Number(m[1]);
  }
  if (p.years) {
    const m = /^\s*(?:c\.?|ca\.?|abt\.?|about|before|after|by|bef\.?|aft\.?)?\s*(\d{3,4})\b/i.exec(p.years);
    if (m) return Number(m[1]);
  }
  return 0;
}

function link(ids: unknown, pos: Map<string, number>, self: number): number[] {
  if (!Array.isArray(ids)) return [];
  const out: number[] = [];
  for (const id of ids) {
    if (typeof id !== 'string') continue;
    const i = pos.get(id);
    if (i === undefined || i === self || out.includes(i)) continue;
    out.push(i);
  }
  return out;
}

/** Builds every lookup structure once. O(n log n) for the sort orders, O(n) for the rest. */
export function buildIndex(people: Person[], moreNames?: Map<string, string[]>): TreeIndex {
  const n = people.length;
  const pos = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const id = people[i].id;
    if (!pos.has(id)) pos.set(id, i);
  }
  const parents: number[][] = new Array(n);
  const leadParents: number[][] = new Array(n);
  const children: number[][] = new Array(n);
  const leadChildren: number[][] = new Array(n);
  const spouses: number[][] = new Array(n);
  const light: LightPerson[] = new Array(n);
  const search: string[] = new Array(n);
  const bornYear = new Int32Array(n);
  const nameKey: string[] = new Array(n);
  for (let i = 0; i < n; i++) {
    children[i] = [];
    leadChildren[i] = [];
    spouses[i] = [];
  }
  for (let i = 0; i < n; i++) {
    const p = people[i];
    parents[i] = link(p.parents, pos, i);
    leadParents[i] = p.leadParents ? link(p.leadParents, pos, i) : [];
    for (const par of parents[i]) children[par].push(i);
    for (const par of leadParents[i]) if (!parents[i].includes(par)) leadChildren[par].push(i);
    if (Array.isArray(p.spouses)) {
      for (const s of p.spouses) {
        const j = s && typeof s.id === 'string' ? pos.get(s.id) : undefined;
        if (j === undefined || j === i) continue;
        if (!spouses[i].includes(j)) spouses[i].push(j);
        if (!spouses[j].includes(i)) spouses[j].push(i);
      }
    }
    const l = toLight(p);
    // names recorded beside the record (married names, spellings in documents) are searched like its own
    const more = moreNames?.get(p.id);
    if (more?.length) l.q = `${l.q} ${fold(more.join(' '))}`;
    light[i] = l;
    const sq = squash(l.q);
    search[i] = sq === l.q ? l.q : l.q + '\n' + sq;
    bornYear[i] = yearOf(p);
    nameKey[i] = fold(p.name);
  }

  // Sort orders. Names compare by folded text (fast, deterministic); the others use numeric keys
  // with the name rank as the tie-breaker.
  const byName = new Int32Array(n);
  for (let i = 0; i < n; i++) byName[i] = i;
  byName.sort((a, b) => (nameKey[a] < nameKey[b] ? -1 : nameKey[a] > nameKey[b] ? 1 : a - b));
  const nameRank = new Int32Array(n);
  for (let k = 0; k < n; k++) nameRank[byName[k]] = k;

  const UNKNOWN_YEAR = 100000;
  const yearKey = (i: number) => bornYear[i] || UNKNOWN_YEAR;
  const byBorn = Int32Array.from(byName);
  byBorn.sort((a, b) => yearKey(a) - yearKey(b) || nameRank[a] - nameRank[b]);

  const genKey = (i: number) => {
    const g = people[i].gen;
    return typeof g === 'number' ? g : 99;
  };
  const byGen = Int32Array.from(byName);
  byGen.sort((a, b) => genKey(a) - genKey(b) || yearKey(a) - yearKey(b) || nameRank[a] - nameRank[b]);

  const idx: TreeIndex = {
    people,
    light,
    pos,
    parents,
    children,
    leadParents,
    leadChildren,
    spouses,
    search,
    bornYear,
    orders: { gen: byGen, name: byName, born: byBorn },
    directLine: new Uint8Array(0),
    unattached: new Uint8Array(0),
  };
  idx.directLine = directLineMask(idx);
  idx.unattached = unattachedMask(idx);
  return idx;
}

export function getPerson(idx: TreeIndex, id: string): Person | null {
  const i = idx.pos.get(id);
  return i === undefined ? null : idx.people[i];
}

export function childrenOf(idx: TreeIndex, id: string): string[] {
  const i = idx.pos.get(id);
  return i === undefined ? [] : idx.children[i].map((c) => idx.people[c].id);
}

// ---------------------------------------------------------------------------------------------
// ancestors / descendants / sub-tree
// ---------------------------------------------------------------------------------------------

/** Breadth-first walk. Returns position → generations from the start (the start itself is 0). */
function walk(start: number, next: (i: number) => number[], maxDepth: number, maxNodes = Infinity): Map<number, number> {
  const depth = new Map<number, number>();
  depth.set(start, 0);
  let frontier = [start];
  for (let d = 1; d <= maxDepth && frontier.length && depth.size < maxNodes; d++) {
    const following: number[] = [];
    for (const i of frontier) {
      for (const j of next(i)) {
        if (depth.has(j)) continue; // also what makes a cycle in bad data harmless
        depth.set(j, d);
        following.push(j);
        if (depth.size >= maxNodes) break;
      }
      if (depth.size >= maxNodes) break;
    }
    frontier = following;
  }
  return depth;
}

function upLinks(idx: TreeIndex, leads: boolean): (i: number) => number[] {
  if (!leads) return (i) => idx.parents[i];
  return (i) => (idx.leadParents[i].length ? idx.parents[i].concat(idx.leadParents[i]) : idx.parents[i]);
}

export interface Kin {
  id: string;
  /** Generations away from the starting person (always ≥ 1). */
  depth: number;
}

export interface KinOptions {
  /** How many generations to follow (default: all). */
  generations?: number;
  /** Also follow possible, unproven parents. */
  leads?: boolean;
}

function kin(idx: TreeIndex, depth: Map<number, number>, start: number): Kin[] {
  const out: Kin[] = [];
  for (const [i, d] of depth) {
    if (i !== start) out.push({ id: idx.people[i].id, depth: d });
  }
  return out;
}

/** Ancestors nearest first. Empty for an unknown id. */
export function ancestors(idx: TreeIndex, id: string, opts: KinOptions = {}): Kin[] {
  const start = idx.pos.get(id);
  if (start === undefined) return [];
  return kin(idx, walk(start, upLinks(idx, !!opts.leads), opts.generations ?? Infinity), start);
}

/** Descendants nearest first. Empty for an unknown id. */
export function descendants(idx: TreeIndex, id: string, opts: KinOptions = {}): Kin[] {
  const start = idx.pos.get(id);
  if (start === undefined) return [];
  return kin(idx, walk(start, (i) => idx.children[i], opts.generations ?? Infinity), start);
}

/**
 * Position → generations up to each direct ancestor of one person, themselves left out. `leads` counts
 * possible parents too, as the record's own `gen` of the root children's ancestors does.
 */
export function ancestorDepths(idx: TreeIndex, start: number, leads: boolean): Map<number, number> {
  const depth = walk(start, upLinks(idx, leads), Infinity);
  depth.delete(start);
  return depth;
}

/**
 * Position → generation on one person's direct line, possible parents counted: they 0, ancestors 1 and up,
 * descendants -1 and down. Nobody else has one, so "above 0" still means a direct ancestor.
 */
export function directGenerations(idx: TreeIndex, start: number): Map<number, number> {
  const out = new Map<number, number>();
  for (const [i, d] of walk(start, (i) => idx.children[i].concat(idx.leadChildren[i]), Infinity)) out.set(i, 0 - d);
  // set second: where bad data makes someone both, they are an ancestor
  for (const [i, d] of walk(start, upLinks(idx, true), Infinity)) out.set(i, d);
  return out;
}

/**
 * Everyone, nearest generation first as one person counts it: their direct line by its distance up or down
 * (`directGenerations`), then everybody else; by year of birth and then name within each, as `orders.gen` is.
 */
export function nearestFirst(idx: TreeIndex, start: number): Int32Array {
  const far = new Int32Array(idx.people.length).fill(idx.people.length);
  for (const [i, gen] of directGenerations(idx, start)) far[i] = Math.abs(gen);
  // the sort is stable, so the order by birth and name stays within each distance
  return Int32Array.from(idx.orders.born).sort((a, b) => far[a] - far[b]);
}

export type Relation = 'ancestors' | 'descendants' | 'both';

/** Marks the person and their ancestors and/or descendants. Null for an unknown id. */
export function subtreeMask(idx: TreeIndex, id: string, relation: Relation): Uint8Array | null {
  const start = idx.pos.get(id);
  if (start === undefined) return null;
  const mask = new Uint8Array(idx.people.length);
  mask[start] = 1;
  if (relation !== 'descendants') for (const i of walk(start, (i) => idx.parents[i], Infinity).keys()) mask[i] = 1;
  if (relation !== 'ancestors') for (const i of walk(start, (i) => idx.children[i], Infinity).keys()) mask[i] = 1;
  return mask;
}

export type TreePerson = LightPerson & {
  /** Signed generations from the root: ancestors positive, descendants negative, the root 0. */
  depth: number;
  /** True when the person is only reachable through a possible, unproven parent link. */
  lead?: true;
};

export interface Subtree {
  root: string;
  people: TreePerson[];
  truncated: boolean;
}

/**
 * `up` generations of ancestors and `down` of descendants around a root, nearest first.
 * Null for an unknown root.
 */
export function subtree(
  idx: TreeIndex,
  root: string,
  up: number,
  down: number,
  opts: { leads?: boolean; maxPeople?: number } = {},
): Subtree | null {
  const start = idx.pos.get(root);
  if (start === undefined) return null;
  const max = Math.max(1, opts.maxPeople ?? TREE_MAX_PEOPLE);
  up = clampInt(up, 0, TREE_MAX_UP);
  down = clampInt(down, 0, TREE_MAX_DOWN);

  const people: TreePerson[] = [{ ...idx.light[start], depth: 0 }];
  let truncated = false;

  const proven = walk(start, (i) => idx.parents[i], up, max + 1);
  const above = opts.leads ? walk(start, upLinks(idx, true), up, max + 1) : proven;
  for (const [i, d] of above) {
    if (i === start) continue;
    if (people.length >= max) {
      truncated = true;
      break;
    }
    const entry: TreePerson = { ...idx.light[i], depth: d };
    if (opts.leads && !proven.has(i)) entry.lead = true;
    people.push(entry);
  }

  if (!truncated && down > 0) {
    const below = walk(start, (i) => idx.children[i], down, max + 1);
    for (const [i, d] of below) {
      if (i === start || above.has(i)) continue;
      if (people.length >= max) {
        truncated = true;
        break;
      }
      people.push({ ...idx.light[i], depth: -d });
    }
  }
  return { root: idx.people[start].id, people, truncated };
}

function clampInt(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}

// ---------------------------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------------------------

/** A search as one person sees it, where the records' own `gen` and `side` are the root children's (core/relative.ts). */
export interface SearchFrom {
  /** Everyone, nearest generation first from them. */
  order(): Int32Array;
  side(position: number): string | null | undefined;
  ancestor(position: number): boolean;
}

export interface SearchParams {
  /** Every word must occur in the name, an also-known-as name or a place. */
  q?: string;
  /** Restrict to the tree of this person… */
  within?: string;
  /** …their ancestors, descendants or both (default both). The person is always included. */
  relation?: Relation;
  group?: string;
  status?: string;
  side?: string;
  /** Modern country of birth, ISO alpha-2 (`bc`). */
  country?: string;
  /** Modern first-level region of birth (`br`). */
  region?: string;
  /** Only people with a photograph. */
  photo?: boolean;
  /** Only direct ancestors: of `from`, else of the roots (`gen > 0`). */
  ancestorsOnly?: boolean;
  order?: 'gen' | 'name' | 'born';
  /** Whose side, ancestors and nearest generations `side`, `ancestorsOnly` and the `gen` order mean. */
  from?: SearchFrom;
  /** A further test of the caller's own, given the person's position in the index. */
  keep?: (position: number) => boolean;
  limit?: number;
  offset?: number;
}

export interface SearchResult {
  total: number;
  people: LightPerson[];
}

/** One linear pass in the requested order; no sorting per request. */
export function search(idx: TreeIndex, params: SearchParams = {}): SearchResult {
  const limit = clampInt(params.limit ?? SEARCH_DEFAULT_LIMIT, 1, SEARCH_MAX_LIMIT);
  const offset = clampInt(params.offset ?? 0, 0, Number.MAX_SAFE_INTEGER);
  const words = params.q ? queryWords(params.q) : [];

  let mask: Uint8Array | null = null;
  if (params.within !== undefined && params.within !== '') {
    mask = subtreeMask(idx, params.within, params.relation ?? 'both');
    if (!mask) return { total: 0, people: [] };
  }

  const { group, status, side, photo, ancestorsOnly, from } = params;
  const by = params.order ?? 'gen';
  const order = by === 'gen' && from ? from.order() : (idx.orders[by] ?? idx.orders.gen);
  const country = params.country ? params.country.toUpperCase() : '';
  const region = params.region ? params.region.toUpperCase() : '';
  const out: LightPerson[] = [];
  let total = 0;
  for (let k = 0; k < order.length; k++) {
    const i = order[k];
    if (mask && !mask[i]) continue;
    const p = idx.light[i];
    if (group && p.group !== group) continue;
    if (status && p.status !== status) continue;
    if (side && (from ? from.side(i) : p.side) !== side) continue;
    if (country && p.bc !== country) continue;
    if (region && p.br !== region) continue;
    if (photo && !p.photo) continue;
    if (ancestorsOnly && !(from ? from.ancestor(i) : typeof p.gen === 'number' && p.gen > 0)) continue;
    if (words.length && !matchesAll(idx.search[i], words)) continue;
    if (params.keep && !params.keep(i)) continue;
    if (total >= offset && out.length < limit) out.push(p);
    total++;
  }
  return { total, people: out };
}

// ---------------------------------------------------------------------------------------------
// relationships
// ---------------------------------------------------------------------------------------------

export function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/** greats(0, 'grandfather') → grandfather; 1 → great-grandfather; 3 → 3rd great-grandfather. */
function greats(n: number, base: string): string {
  if (n <= 0) return base;
  if (n === 1) return `great-${base}`;
  return `${ordinal(n)} great-${base}`;
}

type Sex = 'M' | 'F' | 'U';
function pick(sex: Sex, m: string, f: string, u: string): string {
  return sex === 'M' ? m : sex === 'F' ? f : u;
}
function sexOf(p: Person): Sex {
  return p.sex === 'M' || p.sex === 'F' ? p.sex : 'U';
}

type BloodKind = 'self' | 'parent' | 'ancestor' | 'child' | 'descendant' | 'sibling' | 'pibling' | 'nibling' | 'cousin';

interface Blood {
  /** Generations from the first person up to the nearest common ancestor. */
  da: number;
  /** Generations from the second person up to that ancestor. */
  db: number;
  kind: BloodKind;
  half: boolean;
  /** Positions from the first person, up to the common ancestor, down to the second. */
  path: number[];
}

/** position → [depth, the position it was reached from] for every proven ancestor (and the start). */
function lineage(idx: TreeIndex, start: number): Map<number, [number, number]> {
  const seen = new Map<number, [number, number]>();
  seen.set(start, [0, -1]);
  let frontier = [start];
  for (let d = 1; frontier.length; d++) {
    const following: number[] = [];
    for (const i of frontier) {
      for (const par of idx.parents[i]) {
        if (seen.has(par)) continue;
        seen.set(par, [d, i]);
        following.push(par);
      }
    }
    frontier = following;
  }
  return seen;
}

function trail(line: Map<number, [number, number]>, from: number): number[] {
  // from the common ancestor back down to the start of that lineage
  const out: number[] = [];
  let cur = from;
  while (cur !== -1) {
    out.push(cur);
    cur = line.get(cur)?.[1] ?? -1;
  }
  return out;
}

function blood(idx: TreeIndex, a: number, b: number): Blood | null {
  if (a === b) return { da: 0, db: 0, kind: 'self', half: false, path: [a] };
  const la = lineage(idx, a);
  const lb = lineage(idx, b);
  const [small, large] = la.size <= lb.size ? [la, lb] : [lb, la];
  let best = -1;
  let bestDa = 0;
  let bestDb = 0;
  for (const i of small.keys()) {
    if (!large.has(i)) continue;
    const da = la.get(i)![0];
    const db = lb.get(i)![0];
    if (
      best === -1 ||
      da + db < bestDa + bestDb ||
      (da + db === bestDa + bestDb && Math.min(da, db) < Math.min(bestDa, bestDb)) ||
      (da + db === bestDa + bestDb && Math.min(da, db) === Math.min(bestDa, bestDb) && i < best)
    ) {
      best = i;
      bestDa = da;
      bestDb = db;
    }
  }
  if (best === -1) return null;
  const up = trail(la, best).reverse(); // a … common
  const down = trail(lb, best); // common … b
  const path = up.concat(down.slice(1));
  const da = bestDa;
  const db = bestDb;
  let kind: BloodKind;
  let half = false;
  if (da === 0) kind = db === 1 ? 'parent' : 'ancestor';
  else if (db === 0) kind = da === 1 ? 'child' : 'descendant';
  else if (da === 1 && db === 1) {
    kind = 'sibling';
    const pa = idx.parents[a];
    const pb = idx.parents[b];
    const shared = pa.filter((x) => pb.includes(x)).length;
    half = shared === 1 && pa.length >= 2 && pb.length >= 2;
  } else if (da === 1) kind = 'pibling';
  else if (db === 1) kind = 'nibling';
  else kind = 'cousin';
  return { da, db, kind, half, path };
}

/** What the first person is to the second, given the first person's sex. */
function bloodLabel(r: Blood, sex: Sex): string {
  const { da, db } = r;
  switch (r.kind) {
    case 'self':
      return 'same person';
    case 'parent':
      return pick(sex, 'father', 'mother', 'parent');
    case 'ancestor':
      return greats(db - 2, pick(sex, 'grandfather', 'grandmother', 'grandparent'));
    case 'child':
      return pick(sex, 'son', 'daughter', 'child');
    case 'descendant':
      return greats(da - 2, pick(sex, 'grandson', 'granddaughter', 'grandchild'));
    case 'sibling':
      return (r.half ? 'half-' : '') + pick(sex, 'brother', 'sister', 'sibling');
    case 'pibling':
      return greats(db - 2, pick(sex, 'uncle', 'aunt', 'aunt or uncle'));
    case 'nibling':
      return greats(da - 2, pick(sex, 'nephew', 'niece', 'niece or nephew'));
    case 'cousin': {
      const degree = Math.min(da, db) - 1;
      const removed = Math.abs(da - db);
      const tail = removed === 0 ? '' : removed === 1 ? ' once removed' : removed === 2 ? ' twice removed' : ` ${removed} times removed`;
      return `${ordinal(degree)} cousin${tail}`;
    }
  }
}

interface Described {
  label: string;
  path: number[];
}

function spouseWord(sex: Sex): string {
  return pick(sex, 'husband', 'wife', 'spouse');
}

/**
 * The word put before a partner's role once the link has ended: "former ", or "late " when a death ended it.
 * `of`: the partner being worded; `to`: the other. "late" is never said of someone living, nor of the one who
 * survived: they stay "wife", "husband" or "partner".
 */
export function endedWord(end: { reason: string | null; by?: string } | null | undefined, of: { died?: unknown; living?: unknown }, to: { died?: unknown }): '' | 'former ' | 'late ' {
  if (!end) return '';
  if (end.by !== 'death' && end.reason !== 'death') return 'former ';
  return of.living === 1 || (!of.died && to.died) ? '' : 'late ';
}

/** A step-parent link recorded with no marriage to a parent (one derived from a marriage names it in `via`). */
function stepOnItsOwn(idx: TreeIndex, child: number, parent: number): boolean {
  const steps = idx.people[child].steps;
  return Array.isArray(steps) && steps.some((s) => s && s.id === idx.people[parent].id && !s.via);
}

/**
 * What kind of step relation `spouse` is to `child` (a child of the person `spouse` married), as
 * the build derived it: "step" (married the parent after the child was born), "earlier" (an earlier
 * marriage of the parent), "other" (order unknown). Undefined when the record does not say.
 */
function stepKind(idx: TreeIndex, child: number, spouse: number): string | undefined {
  const steps = idx.people[child].steps;
  if (!Array.isArray(steps)) return undefined;
  const id = idx.people[spouse].id;
  return steps.find((s) => s && s.id === id)?.kind;
}

/** What a husband, wife or partner is to the other: "wife", "former husband", "late partner". */
function marriedWord(idx: TreeIndex, a: number, b: number): string {
  const union = idx.people[a].unions?.find((u) => u.id === idx.people[b].id);
  const ended = endedWord(union?.end, idx.people[a], idx.people[b]);
  return `${ended}${ended && union?.kind === 'partnership' ? 'partner' : spouseWord(sexOf(idx.people[a]))}`;
}

/** A step link recorded on its own, either way round: what `a` is to `b`, and the generations `a` is above `b`. */
function ownStep(idx: TreeIndex, a: number, b: number): { label: string; gen: number } | null {
  const sa = sexOf(idx.people[a]);
  if (stepOnItsOwn(idx, b, a)) return { label: pick(sa, 'stepfather', 'stepmother', 'step-parent'), gen: 1 };
  if (stepOnItsOwn(idx, a, b)) return { label: pick(sa, 'stepson', 'stepdaughter', 'stepchild'), gen: -1 };
  return null;
}

/** What person `a` is to person `b` (positions), or null when no link is on record. */
function describe(idx: TreeIndex, a: number, b: number): Described | null {
  const sa = sexOf(idx.people[a]);
  if (a === b) return { label: 'same person', path: [a] };
  if (idx.spouses[a].includes(b)) return { label: marriedWord(idx, a, b), path: [a, b] };

  const direct = blood(idx, a, b);
  if (direct) return { label: bloodLabel(direct, sa), path: direct.path };
  const step = ownStep(idx, a, b);
  if (step) return { label: step.label, path: [a, b] };

  // a is married to a blood relative of b
  let found: Described | null = null;
  let foundLen = Infinity;
  for (const s of idx.spouses[a]) {
    const r = blood(idx, s, b);
    if (!r || r.path.length >= foundLen) continue;
    const ss = sexOf(idx.people[s]);
    let label: string;
    if (r.kind === 'child') label = pick(sa, 'son-in-law', 'daughter-in-law', 'child-in-law');
    else if (r.kind === 'sibling') label = pick(sa, 'brother-in-law', 'sister-in-law', 'sibling-in-law');
    else if (r.kind === 'parent' || r.kind === 'ancestor') {
      // a married b's ancestor s. Whether that makes a step-relation depends on the order of
      // events, which the build records on s's child in that line (`steps`).
      const kind = stepKind(idx, r.path[1], a);
      if (kind === 'step') label = r.kind === 'parent' ? pick(sa, 'stepfather', 'stepmother', 'step-parent') : `step-${bloodLabel(r, sa)}`;
      else label = `${kind === 'earlier' ? 'earlier ' : ''}${spouseWord(sa)} of ${bloodLabel(r, ss)}`;
    } else label = `${spouseWord(sa)} of ${bloodLabel(r, ss)}`;
    found = { label, path: [a, ...r.path] };
    foundLen = r.path.length;
  }
  // a is a blood relative of someone b is married to
  for (const t of idx.spouses[b]) {
    const r = blood(idx, a, t);
    if (!r || r.path.length >= foundLen) continue;
    const st = sexOf(idx.people[t]);
    let label: string;
    if (r.kind === 'parent') label = pick(sa, 'father-in-law', 'mother-in-law', 'parent-in-law');
    else if (r.kind === 'sibling') label = pick(sa, 'brother-in-law', 'sister-in-law', 'sibling-in-law');
    else if ((r.kind === 'child' || r.kind === 'descendant') && stepKind(idx, r.path[r.path.length - 2], b) === 'step') {
      label = r.kind === 'child' ? pick(sa, 'stepson', 'stepdaughter', 'stepchild') : `step-${bloodLabel(r, sa)}`;
    } else label = `${bloodLabel(r, sa)} of ${spouseWord(st)}`;
    found = { label, path: [...r.path, b] };
    foundLen = r.path.length;
  }
  return found;
}

export interface Relationship {
  /** What `a` is to `b`, e.g. "great-grandmother", "2nd cousin once removed", "wife of great-uncle", "step-great-grandmother". */
  label: string | null;
  /** What `b` is to `a`. */
  inverse?: string | null;
  /** Ids from `a` to `b` through the link (up to the common ancestor and down again). */
  path?: string[];
}

/**
 * How two people are related, following proven (biological) parent links and marriages only.
 * Step relations are never read from parent links: they are derived from a marriage to a blood
 * relative, and called "step-…" only where the build's `steps` says the marriage came after the birth.
 * `{label:null}` when either id is unknown or no link is on record.
 */
export function relationship(idx: TreeIndex, a: string, b: string): Relationship {
  const ia = idx.pos.get(a);
  const ib = idx.pos.get(b);
  if (ia === undefined || ib === undefined) return { label: null };
  const fwd = describe(idx, ia, ib);
  if (!fwd) return { label: null };
  const back = describe(idx, ib, ia);
  return { label: fwd.label, inverse: back ? back.label : null, path: fwd.path.map((i) => idx.people[i].id) };
}

// ---------------------------------------------------------------------------------------------
// everyone, as seen from one starting person
// ---------------------------------------------------------------------------------------------

/** Which part of the starting person's family someone belongs to. */
export type RelativeSide = 'p' | 'm' | 'b' | 'r' | 's';

export interface Relative {
  /** Generations above the starting person: parents 1, grandparents 2, children -1; brothers, sisters, cousins and spouses 0. */
  gen: number;
  /** What this person is to the starting person: "Great-grandmother", "2nd cousin once removed", "Possible 3rd great-grandfather". */
  label: string;
  /**
   * p: the father's side. m: the mother's side. b: both (full brothers and sisters and their
   * families). r: the starting person and their descendants. s: the family of the starting
   * person's husband or wife. Null when the starting person's parents do not say.
   */
  side: RelativeSide | null;
  /** False when the link holds only if a possible, unproven parent is the parent. */
  proven: boolean;
}

/** The same people with possible parents counted as parents: what "only possible" links are found in. */
function withLeads(idx: TreeIndex): TreeIndex {
  const n = idx.people.length;
  const parents: number[][] = new Array(n);
  const children: number[][] = new Array(n);
  for (let i = 0; i < n; i++) {
    parents[i] = idx.leadParents[i].length ? idx.parents[i].concat(idx.leadParents[i].filter((x) => !idx.parents[i].includes(x))) : idx.parents[i];
    children[i] = idx.leadChildren[i].length ? idx.children[i].concat(idx.leadChildren[i]) : idx.children[i];
  }
  return { ...idx, parents, children };
}

const leadViews = new WeakMap<TreeIndex, TreeIndex>();

/** Everyone below any of `tops` (the tops included), following `children`. */
function below(idx: TreeIndex, tops: Iterable<number>): Uint8Array {
  const mask = new Uint8Array(idx.people.length);
  let frontier: number[] = [];
  for (const t of tops) {
    if (!mask[t]) {
      mask[t] = 1;
      frontier.push(t);
    }
  }
  while (frontier.length) {
    const following: number[] = [];
    for (const i of frontier) {
      for (const c of idx.children[i]) {
        if (mask[c]) continue;
        mask[c] = 1;
        following.push(c);
      }
    }
    frontier = following;
  }
  return mask;
}

const capital = (label: string): string => label.charAt(0).toUpperCase() + label.slice(1);

/** `blood(idx, i, target)` without its path: enough for the words, the generation and the step rule. */
interface BloodBrief {
  da: number;
  db: number;
  kind: BloodKind;
  half: boolean;
  /** The nearest common ancestor. */
  common: number;
  /** The person just below the common ancestor on the first person's own line (-1 when the first person is that ancestor). */
  top: number;
}

/** How many equally near common ancestors are carried down a line (a tie beyond that is decided among these). */
const TIES_KEPT = 8;

/**
 * `blood(idx, i, target)` for every `i` at once. The target's ancestors are walked once; each
 * person's nearest common ancestors with the target are then worked out from their parents', so
 * the whole table costs one pass over the tree instead of a walk per person. The choice among
 * several common ancestors is the one `blood` makes: the smallest number of steps in all, then
 * the more direct link, then the earlier record.
 */
function bloodTable(idx: TreeIndex, target: number): (BloodBrief | null)[] {
  const n = idx.people.length;
  const up = lineage(idx, target);
  const depth = (a: number): number => (up.get(a) as [number, number])[0];
  // per person: [common ancestor, steps up to it, the person just below it on this line]
  type Candidate = [number, number, number];
  const sets: (Candidate[] | null)[] = new Array(n).fill(null);
  const state = new Uint8Array(n);
  const order = (x: Candidate, y: Candidate): number => Math.min(x[1], depth(x[0])) - Math.min(y[1], depth(y[0])) || x[0] - y[0];

  for (let first = 0; first < n; first++) {
    if (state[first]) continue;
    const stack = [first];
    while (stack.length) {
      const i = stack[stack.length - 1];
      if (state[i] === 0) {
        // parents first
        state[i] = 1;
        for (const p of idx.parents[i]) if (state[p] === 0) stack.push(p);
        continue;
      }
      stack.pop();
      if (state[i] === 2) continue;
      let found: Candidate[] = [];
      let least = Infinity;
      const offer = (a: number, da: number, top: number) => {
        const steps = da + depth(a);
        if (steps > least) return;
        if (steps < least) {
          least = steps;
          found = [];
        }
        const same = found.find((f) => f[0] === a);
        if (!same) found.push([a, da, top]);
        else if (da < same[1]) {
          same[1] = da;
          same[2] = top;
        }
      };
      if (up.has(i)) offer(i, 0, -1);
      for (const p of idx.parents[i]) {
        // a parent still in progress is a loop in the data: not followed
        if (state[p] !== 2) continue;
        for (const c of sets[p] ?? []) offer(c[0], c[1] + 1, c[1] === 0 ? i : c[2]);
      }
      if (found.length > 1) found.sort(order);
      if (found.length > TIES_KEPT) found.length = TIES_KEPT;
      sets[i] = found.length ? found : null;
      state[i] = 2;
    }
  }

  const out: (BloodBrief | null)[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const best = sets[i]?.[0];
    if (!best) {
      out[i] = null;
      continue;
    }
    const da = best[1];
    const db = depth(best[0]);
    let kind: BloodKind;
    let half = false;
    if (i === target) kind = 'self';
    else if (da === 0) kind = db === 1 ? 'parent' : 'ancestor';
    else if (db === 0) kind = da === 1 ? 'child' : 'descendant';
    else if (da === 1 && db === 1) {
      kind = 'sibling';
      const pa = idx.parents[i];
      const pb = idx.parents[target];
      half = pa.filter((x) => pb.includes(x)).length === 1 && pa.length >= 2 && pb.length >= 2;
    } else if (da === 1) kind = 'pibling';
    else if (db === 1) kind = 'nibling';
    else kind = 'cousin';
    out[i] = { da, db, kind, half, common: best[0], top: best[2] };
  }
  return out;
}

const asBlood = (r: BloodBrief): Blood => ({ da: r.da, db: r.db, kind: r.kind, half: r.half, path: [] });

interface Worded {
  label: string;
  gen: number;
  anchor: number | null;
}

/**
 * `describe(idx, i, start)` for every `i`: the same rules in the same order, read from the tables
 * instead of walked pair by pair. Each entry: the words, the generation above the starting person,
 * and the blood relative the link runs through (-1: through the starting person's own marriage; null:
 * a step link recorded on its own, which runs through nobody and so says no side).
 */
function describeAll(idx: TreeIndex, start: number): (Worded | null)[] {
  const n = idx.people.length;
  const toStart = bloodTable(idx, start);
  const upFromStart = lineage(idx, start);
  const partners = idx.spouses[start].map((t) => ({ t, st: sexOf(idx.people[t]), table: bloodTable(idx, t) }));
  const out: (Worded | null)[] = new Array(n);
  for (let a = 0; a < n; a++) {
    const sa = sexOf(idx.people[a]);
    if (a === start) {
      out[a] = { label: 'same person', gen: 0, anchor: a };
      continue;
    }
    if (idx.spouses[a].includes(start)) {
      out[a] = { label: marriedWord(idx, a, start), gen: 0, anchor: -1 };
      continue;
    }
    const direct = toStart[a];
    if (direct) {
      out[a] = { label: bloodLabel(asBlood(direct), sa), gen: direct.db - direct.da, anchor: a };
      continue;
    }
    const step = ownStep(idx, a, start);
    if (step) {
      out[a] = { ...step, anchor: null };
      continue;
    }
    let found: Worded | null = null;
    let foundSteps = Infinity;
    // a is married to a blood relative of the starting person
    for (const s of idx.spouses[a]) {
      const r = toStart[s];
      if (!r || r.da + r.db >= foundSteps) continue;
      const ss = sexOf(idx.people[s]);
      const words = bloodLabel(asBlood(r), ss);
      let label: string;
      if (r.kind === 'child') label = pick(sa, 'son-in-law', 'daughter-in-law', 'child-in-law');
      else if (r.kind === 'sibling') label = pick(sa, 'brother-in-law', 'sister-in-law', 'sibling-in-law');
      else if (r.kind === 'parent' || r.kind === 'ancestor') {
        // s is an ancestor: the step rule is recorded on s's child in the starting person's line
        const kind = stepKind(idx, (upFromStart.get(s) as [number, number])[1], a);
        if (kind === 'step') label = r.kind === 'parent' ? pick(sa, 'stepfather', 'stepmother', 'step-parent') : `step-${bloodLabel(asBlood(r), sa)}`;
        else label = `${kind === 'earlier' ? 'earlier ' : ''}${spouseWord(sa)} of ${words}`;
      } else label = `${spouseWord(sa)} of ${words}`;
      found = { label, gen: r.db - r.da, anchor: s };
      foundSteps = r.da + r.db;
    }
    // a is a blood relative of someone the starting person is married to
    for (const { t, st, table } of partners) {
      const r = table[a];
      if (!r || r.da + r.db >= foundSteps) continue;
      let label: string;
      if (r.kind === 'parent') label = pick(sa, 'father-in-law', 'mother-in-law', 'parent-in-law');
      else if (r.kind === 'sibling') label = pick(sa, 'brother-in-law', 'sister-in-law', 'sibling-in-law');
      else if ((r.kind === 'child' || r.kind === 'descendant') && r.common === t && stepKind(idx, r.top, start) === 'step') {
        label = r.kind === 'child' ? pick(sa, 'stepson', 'stepdaughter', 'stepchild') : `step-${bloodLabel(asBlood(r), sa)}`;
      } else label = `${bloodLabel(asBlood(r), sa)} of ${spouseWord(st)}`;
      found = { label, gen: r.db - r.da, anchor: -1 };
      foundSteps = r.da + r.db;
    }
    out[a] = found;
  }
  return out;
}

/**
 * What everyone connected to one person is to that person: the bulk form of `relationship`, with
 * the same words. A person is connected when they are a blood relative, the husband or wife of
 * one, or a blood relative of the starting person's own husband or wife; anyone further off is
 * left out. Links through proven parents are looked for first; whoever is reached only through a
 * possible parent is marked `proven: false` and labelled "Possible …". Null for an unknown id.
 */
export function relativesOf(idx: TreeIndex, startId: string): Map<string, Relative> | null {
  const start = idx.pos.get(startId);
  if (start === undefined) return null;
  let leads = leadViews.get(idx);
  if (!leads) leadViews.set(idx, (leads = withLeads(idx)));
  const n = idx.people.length;

  // sides, with possible parents counted, so that possible relatives have one too
  const father = leads.parents[start].find((i) => sexOf(idx.people[i]) === 'M');
  const mother = leads.parents[start].find((i) => sexOf(idx.people[i]) === 'F');
  const own = below(leads, [start]);
  const paternal = father === undefined ? null : below(leads, lineage(leads, father).keys());
  const maternal = mother === undefined ? null : below(leads, lineage(leads, mother).keys());
  const sideOf = (anchor: number | null): RelativeSide | null => {
    if (anchor === null) return null;
    if (anchor < 0) return 's';
    if (own[anchor]) return 'r';
    const p = paternal?.[anchor] === 1;
    const m = maternal?.[anchor] === 1;
    return p && m ? 'b' : p ? 'p' : m ? 'm' : null;
  };

  const proven = describeAll(idx, start);
  // the second pass is only needed where somebody was not reached and possible parents exist at all
  const anyLeads = idx.leadParents.some((l) => l.length > 0);
  const possible = anyLeads && proven.some((d) => d === null) ? describeAll(leads, start) : null;
  const out = new Map<string, Relative>();
  for (let i = 0; i < n; i++) {
    const sure = proven[i];
    const found = sure ?? possible?.[i] ?? null;
    if (!found) continue;
    const label = i === start ? 'Starting person' : sure ? capital(found.label) : `Possible ${found.label}`;
    out.set(idx.people[i].id, { gen: found.gen, label, side: sideOf(found.anchor), proven: sure !== null });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// research scope (docs/spec.md, "Research scope and consent")
// ---------------------------------------------------------------------------------------------

/** Not deceased, as far as the record says. Used only by research scope: "a deceased child of an ancestor", and the unattached. */
function isLiving(p: Person): boolean {
  return p.living === 1 || p.minor === 1;
}

/**
 * The always-open direct lines: every ancestor of the root children (people with `gen === 0`),
 * including ancestors reached only through a possible, unproven parent; the spouses of those
 * ancestors; and the ancestors' deceased children (an ancestor's brothers and sisters).
 * The root children themselves are not in it.
 */
export function directLineMask(idx: TreeIndex, rootIds?: string[]): Uint8Array {
  const n = idx.people.length;
  const mask = new Uint8Array(n);
  const roots: number[] = [];
  if (rootIds) {
    for (const id of rootIds) {
      const i = idx.pos.get(id);
      if (i !== undefined) roots.push(i);
    }
  } else {
    for (let i = 0; i < n; i++) if (idx.people[i].gen === 0) roots.push(i);
  }
  // one walk from all the roots together, so the cost does not grow with the number of roots
  const up = upLinks(idx, true);
  const isRoot = new Uint8Array(n);
  for (const r of roots) isRoot[r] = 1;
  const lineal = new Set<number>();
  const seen = new Uint8Array(n);
  let frontier = roots.slice();
  for (const r of roots) seen[r] = 1;
  while (frontier.length) {
    const following: number[] = [];
    for (const i of frontier) {
      for (const j of up(i)) {
        if (seen[j]) {
          // a root that is also someone's ancestor counts as an ancestor
          if (isRoot[j]) lineal.add(j);
          continue;
        }
        seen[j] = 1;
        lineal.add(j);
        following.push(j);
      }
    }
    frontier = following;
  }
  for (const a of lineal) {
    mask[a] = 1;
    for (const s of idx.spouses[a]) mask[s] = 1;
    for (const c of idx.children[a]) if (!isLiving(idx.people[c])) mask[c] = 1;
  }
  // a root child is never opened by rule 1, even as the "spouse" or "child" of an ancestor
  for (const r of roots) if (!lineal.has(r)) mask[r] = 0;
  return mask;
}

/**
 * People who belong to nobody's branch: not attached to the living family's tree. Everyone tied to one
 * another by family links, through any number of steps, is one group, and a group with no living person or
 * child in it (`isLiving`: `living` or `minor`) is unattached, all of it. So research that finds a wife or a
 * child for someone on their own does not shut their page; a tie to anyone who reaches the living does.
 * A family link is any tie to another person of the record, read in both directions: a parent, a possible
 * (unproven) parent, an adoptive parent, a step relation (`steps`) or a husband, wife or partner (`spouses`).
 * A lead counts: it may yet put the group in someone's branch. An id that is not in the record ties nobody,
 * and neither do associations (witness, guardian and the like), which are not family.
 */
export function unattachedMask(idx: TreeIndex): Uint8Array {
  const n = idx.people.length;
  // union-find: each group is named by one of its people
  const head = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i: number) => {
    while (head[i] !== i) {
      head[i] = head[head[i]];
      i = head[i];
    }
    return i;
  };
  for (let i = 0; i < n; i++) {
    const p = idx.people[i];
    // the index keeps no arrays for these two, as nothing walks them
    const adoptive = link(p.adoptive, idx.pos, i);
    const steps = Array.isArray(p.steps) ? link(p.steps.map((s) => s?.id), idx.pos, i) : [];
    for (const list of [idx.parents[i], idx.leadParents[i], idx.spouses[i], adoptive, steps]) {
      for (const j of list) head[find(i)] = find(j);
    }
  }
  const alive = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (isLiving(idx.people[i])) alive[find(i)] = 1;
  return Uint8Array.from({ length: n }, (_, i) => (alive[find(i)] ? 0 : 1));
}

/** One registered person's consent: "I am `personId`, and my branch may be researched". */
export interface ConsentLink {
  personId: string;
  /** ISO time the consent was switched on. */
  since: string;
}

export interface ResearchScope {
  open: boolean;
  reason: 'direct-line' | 'consented' | 'unattached' | 'closed';
  /** The linked person whose consent opened the branch. Never an account or an email. */
  via?: { personId: string; name: string };
}

export interface OpenBranch {
  personId: string;
  name: string;
  since: string;
}

/** The linked people whose branches are open, earliest consent first, one entry per person. */
export function openBranches(idx: TreeIndex, consents: ConsentLink[]): OpenBranch[] {
  const first = new Map<string, string>();
  for (const c of consents) {
    if (!idx.pos.has(c.personId)) continue;
    const seen = first.get(c.personId);
    if (seen === undefined || c.since < seen) first.set(c.personId, c.since);
  }
  return [...first]
    .map(([personId, since]) => ({ personId, name: idx.people[idx.pos.get(personId)!].name, since }))
    .sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : a.personId < b.personId ? -1 : 1));
}

/**
 * Whether suggestions anchored on a person are accepted. Pure function of the snapshot and the
 * consent list; there is no bypass for anyone.
 *
 * Open when the person is on the direct lines; when a consenting member has linked themselves
 * to L and the person is L, an ancestor of L (proven or possible), a descendant of L, or the spouse
 * of any of those; or when the person is unattached, so that no branch has a say over them. The reason
 * given is the first of these that applies. Null for an unknown id.
 */
export function researchScope(idx: TreeIndex, consents: ConsentLink[], personId: string): ResearchScope | null {
  const start = idx.pos.get(personId);
  if (start === undefined) return null;
  if (idx.directLine[start]) return { open: true, reason: 'direct-line' };
  // where neither the direct lines nor a consent opens them
  const otherwise = (): ResearchScope => (idx.unattached[start] ? { open: true, reason: 'unattached' } : { open: false, reason: 'closed' });
  if (!consents.length) return otherwise();

  const linked = new Map<number, string>();
  for (const c of consents) {
    const i = idx.pos.get(c.personId);
    if (i === undefined) continue;
    const seen = linked.get(i);
    if (seen === undefined || c.since < seen) linked.set(i, c.since);
  }
  if (!linked.size) return otherwise();

  // Everyone whose consent would open this person: for the person and each spouse x, x itself,
  // x's proven ancestors (x is their descendant) and x's descendants, following possible-parent
  // links downwards too (x is their ancestor, proven or possible).
  const down = (i: number) => (idx.leadChildren[i].length ? idx.children[i].concat(idx.leadChildren[i]) : idx.children[i]);
  let best = -1;
  let bestSince = '';
  const consider = (i: number) => {
    const since = linked.get(i);
    if (since === undefined) return;
    if (best === -1 || since < bestSince || (since === bestSince && i < best)) {
      best = i;
      bestSince = since;
    }
  };
  for (const x of [start, ...idx.spouses[start]]) {
    for (const i of walk(x, (j) => idx.parents[j], Infinity).keys()) consider(i);
    for (const i of walk(x, down, Infinity).keys()) consider(i);
  }
  if (best === -1) return otherwise();
  return { open: true, reason: 'consented', via: { personId: idx.people[best].id, name: idx.people[best].name } };
}

// ---------------------------------------------------------------------------------------------
// birthplaces (docs/spec.md, "Birthplaces and the map")
// ---------------------------------------------------------------------------------------------

export interface PlacesOptions {
  /** `direct` (default): only direct ancestors (`ancestors`, else `gen > 0`). `all`: everyone. */
  scope?: 'direct' | 'all';
  /** Whose direct ancestors `direct` means, by id: a member's own, where they are not the root children's. */
  ancestors?: ReadonlySet<string>;
  /** Only people born in or after / in or before this year. People without a birth year are left out when either is given. */
  from?: number;
  to?: number;
}

export interface PlaceRegion {
  code: string;
  name: string;
  count: number;
  guess: number;
}

export interface PlaceThen {
  name: string;
  count: number;
  /** Earliest and latest birth year among them (null when none has a year). */
  from: number | null;
  to: number | null;
}

export interface PlaceCountry {
  cc: string;
  name: string;
  /** Everyone born there, guesses included. */
  count: number;
  /** How many of `count` rest on a hedged place ("probably", "perhaps"). */
  guess: number;
  regions: PlaceRegion[];
  then: PlaceThen[];
}

export interface PlacesSummary {
  /** People counted (the sum of the countries' counts). */
  total: number;
  /** People in the same scope and years whose birthplace could not be resolved. */
  unknown: number;
  countries: PlaceCountry[];
}

const REGION_NAMES: Record<string, Record<string, string>> = {
  US: {
    AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
    DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
    KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
    MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
    NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
    PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
    VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
  },
  GB: { ENG: 'England', SCT: 'Scotland', WLS: 'Wales', NIR: 'Northern Ireland' },
  DE: {
    BW: 'Baden-Württemberg', BY: 'Bavaria', BE: 'Berlin', BB: 'Brandenburg', HB: 'Bremen', HH: 'Hamburg', HE: 'Hesse',
    MV: 'Mecklenburg-Vorpommern', NI: 'Lower Saxony', NW: 'North Rhine-Westphalia', RP: 'Rhineland-Palatinate', SL: 'Saarland',
    SN: 'Saxony', ST: 'Saxony-Anhalt', SH: 'Schleswig-Holstein', TH: 'Thuringia',
  },
  RU: { SAR: 'Saratov Oblast', SAM: 'Samara Oblast' },
  CH: { VD: 'Vaud', BE: 'Bern', ZH: 'Zürich' },
  NL: { ZH: 'South Holland', NH: 'North Holland' },
  IT: { '88': 'Sardinia' },
};

let countryNames: Intl.DisplayNames | null | undefined;
function countryName(cc: string): string {
  if (countryNames === undefined) {
    try {
      countryNames = new Intl.DisplayNames(['en'], { type: 'region' });
    } catch {
      countryNames = null;
    }
  }
  try {
    return countryNames?.of(cc) ?? cc;
  } catch {
    return cc;
  }
}

/** Counts birthplaces by modern country and region, and by what the place was called at the time. */
export function birthplaces(idx: TreeIndex, opts: PlacesOptions = {}): PlacesSummary {
  const direct = (opts.scope ?? 'direct') !== 'all';
  const from = typeof opts.from === 'number' && Number.isFinite(opts.from) ? opts.from : null;
  const to = typeof opts.to === 'number' && Number.isFinite(opts.to) ? opts.to : null;

  interface Acc {
    count: number;
    guess: number;
    regions: Map<string, { count: number; guess: number }>;
    then: Map<string, { count: number; from: number | null; to: number | null }>;
  }
  const byCountry = new Map<string, Acc>();
  let total = 0;
  let unknown = 0;

  for (let i = 0; i < idx.people.length; i++) {
    const p = idx.people[i];
    // unproven people (leads, and anyone reached only through a lead) are not put on the map
    if (p.possible || p.status === 'lead' || p.status === 'rejected') continue;
    if (direct && !(opts.ancestors ? opts.ancestors.has(p.id) : typeof p.gen === 'number' && p.gen > 0)) continue;
    const m = p.born?.d ? /(\d{4})/.exec(p.born.d) : null;
    const year = m ? Number(m[1]) : 0;
    if (from !== null || to !== null) {
      if (!year) continue;
      if (from !== null && year < from) continue;
      if (to !== null && year > to) continue;
    }
    const l = idx.light[i];
    if (!l.bc) {
      unknown++; // everyone counts alike, the living included
      continue;
    }
    total++;
    const isGuess = l.bq === 'guess' ? 1 : 0;
    let acc = byCountry.get(l.bc);
    if (!acc) byCountry.set(l.bc, (acc = { count: 0, guess: 0, regions: new Map(), then: new Map() }));
    acc.count++;
    acc.guess += isGuess;
    if (l.br) {
      const r = acc.regions.get(l.br);
      if (r) {
        r.count++;
        r.guess += isGuess;
      } else acc.regions.set(l.br, { count: 1, guess: isGuess });
    }
    if (l.bt) {
      const t = acc.then.get(l.bt);
      if (t) {
        t.count++;
        if (year) {
          t.from = t.from === null ? year : Math.min(t.from, year);
          t.to = t.to === null ? year : Math.max(t.to, year);
        }
      } else acc.then.set(l.bt, { count: 1, from: year || null, to: year || null });
    }
  }

  const countries: PlaceCountry[] = [...byCountry].map(([cc, acc]) => ({
    cc,
    name: countryName(cc),
    count: acc.count,
    guess: acc.guess,
    regions: [...acc.regions]
      .map(([code, r]) => ({ code, name: REGION_NAMES[cc]?.[code] ?? code, count: r.count, guess: r.guess }))
      .sort((a, b) => b.count - a.count || (a.code < b.code ? -1 : 1)),
    then: [...acc.then]
      .map(([name, t]) => ({ name, count: t.count, from: t.from, to: t.to }))
      .sort((a, b) => (a.from ?? 9999) - (b.from ?? 9999) || b.count - a.count || (a.name < b.name ? -1 : 1)),
  }));
  countries.sort((a, b) => b.count - a.count || (a.cc < b.cc ? -1 : 1));
  return { total, unknown, countries };
}

/**
 * Every birth as a nameless event, identical events merged: the one dataset the Places globe scrubs
 * through, so moving its time slider never asks the server. The same shape as `births` in
 * `data/places.json` (tools/places.js).
 */
export interface BirthEvents {
  v: 1;
  /** What places were called then; rows point into it. */
  then: string[];
  /**
   * `[year, cc, rg, then, flags, n]`: birth year (0 = none on record), modern country and region
   * (`""` when unknown; an empty `cc` is an unresolved birthplace), index into `then` (-1 = none),
   * flags (1 = the place is a guess, 2 = a direct ancestor) and how many people share the row.
   */
  rows: [number, string, string, number, number, number][];
  /** Display names: `CC` → country, `CC/RG` → region. */
  names: Record<string, string>;
}

/** The birth events of everyone in the record (overlays included, since they are part of the index). */
export function birthEvents(idx: TreeIndex): BirthEvents {
  const then: string[] = [];
  const thenIdx = new Map<string, number>();
  const rows = new Map<string, BirthEvents['rows'][number]>();
  const names: Record<string, string> = {};
  for (let i = 0; i < idx.people.length; i++) {
    const p = idx.people[i];
    if (p.possible || p.status === 'lead' || p.status === 'rejected') continue;
    const l = idx.light[i];
    // the same year GET /api/places filters by
    const m = p.born?.d ? /(\d{4})/.exec(p.born.d) : null;
    const cc = l.bc ?? '';
    const rg = cc ? (l.br ?? '') : '';
    let ti = -1;
    if (cc && l.bt) {
      const had = thenIdx.get(l.bt);
      if (had === undefined) {
        ti = then.length;
        thenIdx.set(l.bt, ti);
        then.push(l.bt);
      } else ti = had;
    }
    const flags = (cc && l.bq === 'guess' ? 1 : 0) | (typeof p.gen === 'number' && p.gen > 0 ? 2 : 0);
    const year = m ? Number(m[1]) : 0;
    const key = `${year}|${cc}|${rg}|${ti}|${flags}`;
    const row = rows.get(key);
    if (row) row[5]++;
    else rows.set(key, [year, cc, rg, ti, flags, 1]);
    if (cc) {
      names[cc] ??= countryName(cc);
      if (rg) names[`${cc}/${rg}`] ??= REGION_NAMES[cc]?.[rg] ?? rg;
    }
  }
  const place = (r: BirthEvents['rows'][number]): string => r[1] + r[2];
  return {
    v: 1,
    then,
    rows: [...rows.values()].sort((a, b) => a[0] - b[0] || (place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : a[3] - b[3] || a[4] - b[4])),
    names,
  };
}

// ---------------------------------------------------------------------------------------------
// surnames
// ---------------------------------------------------------------------------------------------

/**
 * How many people carry each surname, now or at birth (once each), most first. Spellings that differ
 * only in case or accents are counted together, under the one written most often.
 */
export function surnameCounts(idx: TreeIndex): { surname: string; count: number }[] {
  const found = new Map<string, { count: number; written: Map<string, number> }>();
  for (const l of idx.light) {
    const mine = new Map<string, string>();
    for (const s of [l.surname, l.birthSurname]) if (s) mine.set(fold(s), s);
    for (const [key, written] of mine) {
      let e = found.get(key);
      if (!e) found.set(key, (e = { count: 0, written: new Map() }));
      e.count++;
      e.written.set(written, (e.written.get(written) ?? 0) + 1);
    }
  }
  return [...found]
    .sort((a, b) => b[1].count - a[1].count || (a[0] < b[0] ? -1 : 1))
    .map(([, e]) => ({ surname: [...e.written].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0], count: e.count }));
}
