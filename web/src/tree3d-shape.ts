/* The shape of the tree on Home (tree3d.ts draws it): pure, deterministic, no DOM, tested in tree3d.test.ts.

   confirmedAncestors walks the confirmed line; chooseRoots picks the places the family comes from; buildTree
   grows the limbs, leaves, people and root places of one person's tree; project, yawToFront, hitTest and
   placeLabels are the camera and screen maths the drawing uses. See tree3d.ts for the layout and why. */

export type V3 = [number, number, number];
export interface TreeAncestor {
  id: string;
  name: string;
  years: string;
  /** Ahnentafel number: the father of n is 2n, the mother 2n + 1 (the starting person is 1) */
  ahn: number;
  /** what they are to the starting person, in words */
  rel?: string;
}
/** A place the family comes from: one root. */
export interface TreePlace {
  /** "US/TN", "DE/NI", "GB/ENG", "IE" */
  key: string;
  /** as a relative would say it: "Tennessee", "Lower Saxony, Germany", "England" */
  name: string;
  /** confirmed ancestors born there */
  count: number;
  /** the earliest of their birth years (0: none on record) */
  from: number;
  /** the region's middle, [longitude, latitude], when known */
  at?: [number, number];
}
/** A child (-1) or grandchild (-2): an acorn on the ground. */
export interface TreeDescendant {
  id: string;
  name: string;
  years: string;
  gen: -1 | -2;
  /** a grandchild: which child (of those given) is their parent */
  via?: string;
  rel?: string;
}
export interface TreeData {
  root: { id: string; name: string; years: string; rel?: string };
  /** every confirmed ancestor (those past maxGen are only counted, as "more") */
  ancestors: TreeAncestor[];
  /** the roots: places the family comes from (none: plain roots) */
  places: TreePlace[];
  /** acorns on the ground: children, and grandchildren beside their parent's acorn */
  descendants?: TreeDescendant[];
  /** the most generations drawn above the trunk */
  maxGen: number;
  /** what the shape is seeded with (default: the root's id) */
  seed?: string;
}
export interface TreeNode {
  id: string;
  name: string;
  years: string;
  rel: string;
  kind: 'self' | 'anc' | 'place' | 'acorn';
  /** generations above the starting person (a root's place -1; an acorn -1 for a child, -2 for a grandchild) */
  gen: number;
  ahn: number;
  /** 0 the father's side, 1 the mother's, 2 the trunk and its roots */
  side: 0 | 1 | 2;
  /** ancestors beyond this tip that are not drawn */
  more: number;
  /** a place: the confirmed ancestors born there, and the earliest year */
  count?: number;
  from?: number;
  /** a grandchild's acorn: the child it lies beside */
  via?: string;
  /** a place in the tree's frame; an acorn's is in the view's own frame (it does not turn with the tree) */
  pos: V3;
}
export interface Limb {
  /** x, y, z, radius for each sample, root to tip */
  pts: number[];
  kind: 'trunk' | 'limb' | 'twig' | 'root';
  side: 0 | 1 | 2;
  seed: number;
}
export interface Leaf { pos: V3; side: 0 | 1; rot: number; size: number; shade: number }
export interface TreeModel {
  nodes: TreeNode[];
  limbs: Limb[];
  leaves: Leaf[];
  /** generations drawn above the trunk */
  gens: number;
  /** of everything drawn: the widest reach from the trunk's axis, and the lowest and highest points */
  bounds: { rxz: number; ymin: number; ymax: number };
}

/* ---------- shape constants (world units: the trunk is 1 tall) ---------- */
const H = 0.62, RH = 1.95, RV = 1.25, TR0 = 0.1, POLAR_MAX = 1.42;
const TAU = Math.PI * 2;
/** the trunk's height up to the first fork, and its radius there, in world units (the drawing needs them too) */
export const TRUNK_HEIGHT = H, TRUNK_RADIUS = TR0;

/* ---------- a small seeded generator ---------- */
export function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** the generation of an Ahnentafel number (1 → 0, 2–3 → 1, 4–7 → 2 …), safe past 32 bits */
export function genOf(ahn: number): number { let g = Math.floor(Math.log2(ahn)); if (Math.pow(2, g) > ahn) g--; else if (Math.pow(2, g + 1) <= ahn) g++; return g; }

/* ---------- vectors ---------- */
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const len3 = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 => { const l = len3(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/* a rotated about the unit axis k by t (Rodrigues) */
function rot(a: V3, k: V3, t: number): V3 {
  const c = Math.cos(t), s = Math.sin(t), d = (1 - c) * (k[0] * a[0] + k[1] * a[1] + k[2] * a[2]), x = cross(k, a);
  return [a[0] * c + x[0] * s + k[0] * d, a[1] * c + x[1] * s + k[1] * d, a[2] * c + x[2] * s + k[2] * d];
}
function perp(d: V3): V3 { return norm(cross(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])); }
function bez(p0: V3, p1: V3, p2: V3, p3: V3, t: number): V3 {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1], a * p0[2] + b * p1[2] + c * p2[2] + d * p3[2]];
}

/** A patch of the crown's dome: azimuth a0–a1, and the cosine of the angle from the vertical, c0 (higher) to c1. */
interface Patch { a0: number; a1: number; c0: number; c1: number }

/** Builds the whole tree for one person: limbs, leaves and a node for everyone drawn. Pure and deterministic. */
export function buildTree(data: TreeData): TreeModel {
  const rnd = rng(hashStr(data.seed || data.root.id));
  const jit = (k: number): number => (rnd() - 0.5) * 2 * k;
  const cap = Math.max(1, Math.floor(data.maxGen) || 1);
  const byAhn = new Map<number, TreeAncestor>(), more = new Map<number, number>();
  let deepest = 0;
  for (const a of data.ancestors) {
    if (!(a.ahn >= 2)) continue;
    const g = genOf(a.ahn);
    if (g <= cap) { if (!byAhn.has(a.ahn)) byAhn.set(a.ahn, a); deepest = Math.max(deepest, g); } else { const top = Math.floor(a.ahn / Math.pow(2, g - cap)); more.set(top, (more.get(top) || 0) + 1); }
  }
  const G = Math.min(cap, deepest);
  /* the shells are spaced for at least three generations, so a tree of parents alone is a young tree, not a stretched one */
  const GS = Math.max(G, 3);
  const shell = (g: number): number => 0.2 + 0.8 * Math.pow(g / GS, 0.82);
  const nodes: TreeNode[] = [], limbs: Limb[] = [], leaves: Leaf[] = [];
  const has = (n: number): boolean => byAhn.has(n) && genOf(n) <= G;
  /* how many forks the bare twig at the end of a line has: more near the trunk, so a short record still grows a crown */
  function bare(g: number): number { return Math.max(1, Math.min(4, 5 - g - (G > 3 ? 1 : 0))); }
  /* tips above a person (bare twigs count half): what the thickness of their limb follows */
  const tipMemo = new Map<number, number>();
  function tips(n: number): number {
    const had = tipMemo.get(n); if (had !== undefined) return had;
    const g = genOf(n), f = 2 * n, m = 2 * n + 1;
    let t: number;
    if (g >= G && more.get(n)) t = 1;
    else if (g >= G || (!has(f) && !has(m))) t = 0.5 * Math.pow(2, bare(g) - 1);
    else t = (has(f) ? tips(f) : 0.5) + (has(m) ? tips(m) : 0.5);
    tipMemo.set(n, t); return t;
  }
  const total = tips(1);
  /* a short record grows a slender young tree, a long one a stout old one */
  const TR = TR0 * Math.min(1, Math.max(0.6, Math.sqrt(total / 12)));
  const radius = (n: number): number => Math.max(0.0035, TR * Math.sqrt(tips(n) / total));
  const fork: V3 = [0, H, 0];

  function addLimb(p0: V3, p1: V3, p2: V3, p3: V3, r0: number, r1: number, kind: Limb['kind'], side: 0 | 1 | 2): void {
    const L = len3(sub(p3, p0)), n = Math.max(4, Math.min(16, Math.round(L * (kind === 'trunk' ? 18 : 14)) + 3)), pts: number[] = [];
    /* a little wander, so no limb is a clean arc: two waves across the limb, in a plane of its own */
    const ax = norm(sub(p3, p0)), k1 = rot(perp(ax), ax, rnd() * TAU), k2 = cross(ax, k1);
    const amp = L * (kind === 'trunk' ? 0.035 : kind === 'twig' ? 0.07 : 0.06), a1 = jit(1), a2 = jit(0.6), a3 = jit(0.5);
    for (let i = 0; i <= n; i++) {
      const t = i / n, p = bez(p0, p1, p2, p3, t), w1 = Math.sin(Math.PI * t) * a1 + Math.sin(TAU * t) * a2, w2 = Math.sin(TAU * t) * a3;
      pts.push(p[0] + (k1[0] * w1 + k2[0] * w2) * amp, p[1] + (k1[1] * w1 + k2[1] * w2) * amp, p[2] + (k1[2] * w1 + k2[2] * w2) * amp, r0 + (r1 - r0) * Math.pow(t, 0.9) + (kind === 'trunk' ? r0 * 0.7 * Math.pow(1 - t, 5) : 0));
    }
    limbs.push({ pts, kind, side, seed: rnd() * 100 });
  }
  /* a limb from p toward q, leaving along `dirIn` and arriving bent a little upward; → the direction it arrives in */
  function grow(p: V3, q: V3, dirIn: V3, r0: number, r1: number, kind: Limb['kind'], side: 0 | 1 | 2, lift = 0.32): V3 {
    const d = sub(q, p), L = len3(d), dq = norm(d);
    const c1 = add(p, mul(norm(add(mul(dirIn, 0.55), mul(dq, 0.45))), L * 0.36));
    const end = norm(add(add(dq, [0, lift, 0]), mul(perp(dq), jit(0.22))));
    addLimb(p, c1, sub(q, mul(end, L * 0.3)), q, r0, r1, kind, side);
    return end;
  }
  /* a bare twig (and its own smaller forks): a line the record does not follow */
  function twig(p: V3, dir: V3, L: number, r: number, depth: number, side: 0 | 1 | 2): void {
    const ax = perp(dir), d = norm(add(rot(dir, ax, jit(0.35)), [0, 0.18, 0])), q = add(p, mul(d, L));
    const end = grow(p, q, dir, r, Math.max(0.0012, r * 0.35), 'twig', side, 0.15);
    if (depth <= 1) return;
    const k = norm(rot(perp(end), end, rnd() * TAU));
    for (const s of [-1, 1]) twig(q, rot(end, k, s * (0.55 + jit(0.15))), L * (0.66 + jit(0.08)), r * 0.45, depth - 1, side);
  }
  function patchDir(pt: Patch, jitter: number): { dir: V3; az: number } {
    const az = (pt.a0 + pt.a1) / 2 + jit(jitter * (pt.a1 - pt.a0) * 0.5);
    const c = (pt.c0 + pt.c1) / 2 + jit(jitter * (pt.c0 - pt.c1) * 0.5), s = Math.sqrt(Math.max(0, 1 - c * c));
    return { dir: [s * Math.cos(az), c, s * Math.sin(az)], az };
  }
  function split(pt: Patch, g: number, t: number): [Patch, Patch] {
    if (g % 2 === 0) { const a = pt.a0 + (pt.a1 - pt.a0) * t; return [{ a0: pt.a0, a1: a, c0: pt.c0, c1: pt.c1 }, { a0: a, a1: pt.a1, c0: pt.c0, c1: pt.c1 }]; }
    /* by height: alternate which parent takes the upper part, so neither side is all high or all low */
    const c = pt.c0 - (pt.c0 - pt.c1) * t, hi: Patch = { a0: pt.a0, a1: pt.a1, c0: pt.c0, c1: c }, lo: Patch = { a0: pt.a0, a1: pt.a1, c0: c, c1: pt.c1 };
    return (g >> 1) % 2 ? [lo, hi] : [hi, lo];
  }
  const weight = (n: number): number => (has(n) ? Math.pow(tips(n), 0.7) : 0);
  const sideOf = (n: number): 0 | 1 => (Math.floor(n / Math.pow(2, genOf(n) - 1)) === 2 ? 0 : 1);

  /* person n stands at q (their own fork), reached along dir; their parents split patch pt */
  function branch(n: number, q: V3, dir: V3, pt: Patch, rEnd: number): void {
    const g = genOf(n), f = 2 * n, m = 2 * n + 1, side: 0 | 1 | 2 = n === 1 ? 2 : sideOf(n);
    if (g >= G || (!has(f) && !has(m))) {
      const extra = more.get(n) || 0, base = (shell(g) - shell(g - 1 < 0 ? 0 : g - 1)) * RH;
      if (extra && g >= G) {
        /* the line goes on: a short twig into a cluster of leaves */
        const tip = add(q, mul(norm(add(dir, [0, 0.25, 0])), 0.07));
        grow(q, tip, dir, rEnd, rEnd * 0.4, 'twig', side, 0.2);
        const count = 5 + Math.min(9, Math.round(1.8 * Math.log2(1 + extra))), spread = 0.07 + Math.min(0.06, 0.012 * Math.log2(1 + extra));
        for (let i = 0; i < count; i++) {
          const o: V3 = [jit(spread), jit(spread * 0.8) + 0.03, jit(spread)];
          leaves.push({ pos: add(add(tip, mul(dir, 0.04)), o), side: side === 1 ? 1 : 0, rot: rnd() * TAU, size: 0.045 + rnd() * 0.03, shade: rnd() });
        }
      } else if (n !== 1 || G === 0) {
        twig(q, dir, Math.max(0.1, base * 0.7, (shell(Math.min(GS, g + bare(g))) - shell(g)) * RH * 0.62), rEnd, bare(g), side);
      }
      return;
    }
    const wf = weight(f), wm = weight(m), t = wf && wm ? Math.min(0.7, Math.max(0.3, wf / (wf + wm))) : 0.5;
    const halves = split(pt, g, t);
    [f, m].forEach((k, i) => {
      const hp = halves[i];
      if (!has(k)) {
        /* a parent not found, or not confirmed: a short bare stub toward where they would be */
        const pd = patchDir(hp, 0.3).dir, sd = norm(add(mul(dir, 0.5), pd));
        twig(q, sd, Math.max(0.07, (shell(g + 1) - shell(g)) * RH * 0.55), rEnd * 0.5, 1, side === 2 ? (i === 0 ? 0 : 1) : side);
        return;
      }
      const a = byAhn.get(k)!, ks = sideOf(k), pd = patchDir(hp, 0.35);
      const r = shell(g + 1) * (1 + jit(0.06));
      const pos: V3 = [fork[0] + pd.dir[0] * RH * r, fork[1] + pd.dir[1] * RV * r + 0.22 * Math.pow((g + 1) / GS, 0.7), fork[2] + pd.dir[2] * RH * r];
      const rk = radius(k);
      const arrive = grow(q, pos, dir, Math.min(rEnd, rk * 1.12), rk * 0.86, 'limb', ks);
      nodes.push({ id: a.id, name: a.name, years: a.years || '', rel: a.rel || '', kind: 'anc', gen: g + 1, ahn: k, side: ks, more: genOf(k) >= G ? more.get(k) || 0 : 0, pos });
      branch(k, pos, arrive, hp, rk * 0.86);
    });
  }

  /* the trunk: the starting person, with a slight lean and a flared foot */
  const sway: V3 = [jit(0.06), 0, jit(0.06)];
  addLimb([0, -0.02, 0], [sway[0], H * 0.38, sway[2]], [-sway[0] * 0.7, H * 0.72, -sway[2] * 0.7], fork, TR * 1.3, TR, 'trunk', 2);
  nodes.push({ id: data.root.id, name: data.root.name, years: data.root.years || '', rel: data.root.rel || '', kind: 'self', gen: 0, ahn: 1, side: 2, more: 0, pos: [sway[0] * 0.3, H * 0.5, sway[2] * 0.3] });
  branch(1, fork, [0, 1, 0], { a0: rnd() * 0.4, a1: rnd() * 0.4 + TAU, c0: 1, c1: Math.cos(POLAR_MAX) }, TR);

  /* roots: the places the family comes from, ordered round the trunk west to east; the older the origin, the
     deeper its root, the more ancestors, the thicker. Then plain roots, so it always stands. */
  const base0 = rnd() * TAU, root = (az: number, reach: number, depth: number, r0: number, r1: number): V3 => {
    const c = Math.cos(az), s = Math.sin(az), end: V3 = [c * reach, -depth, s * reach];
    addLimb([c * TR * 0.7, 0.05, s * TR * 0.7], [c * reach * 0.42, -0.02, s * reach * 0.42], [c * reach * 0.78, -depth * 0.45, s * reach * 0.78], end, r0, r1, 'root', 2);
    return end;
  };
  const places = data.places.slice().sort((a, b) => (a.at ? a.at[0] : 999) - (b.at ? b.at[0] : 999) || (a.key < b.key ? -1 : 1));
  const years = places.map((x) => x.from).filter((y) => y > 0), y0 = Math.min(...years), y1 = Math.max(...years), most = Math.max(1, ...places.map((x) => x.count));
  places.forEach((pl, i) => {
    /* depth by age, on a scale of at least two centuries, so a few decades between origins is not a chasm */
    const old = pl.from > 0 ? (y1 - pl.from) / Math.max(200, y1 - y0) : 0, big = Math.sqrt(pl.count / most);
    const az = base0 + (TAU * (i + 0.5)) / places.length + jit(0.12), reach = 0.95 + 0.4 * big + jit(0.05), depth = 0.3 + 0.5 * old + jit(0.03);
    const end = root(az, reach, depth, TR * (0.32 + 0.4 * big), TR * 0.12);
    /* a side rootlet halfway, so a root is not a bare line */
    const mid: V3 = [Math.cos(az) * reach * 0.6, -depth * 0.42, Math.sin(az) * reach * 0.6], side = az + (rnd() < 0.5 ? -0.7 : 0.7);
    grow(mid, add(mid, [Math.cos(side) * 0.2, -0.1, Math.sin(side) * 0.2]), norm(mid), TR * 0.12, TR * 0.02, 'root', 2, -0.4);
    nodes.push({ id: 'place:' + pl.key, name: pl.name, years: '', rel: '', kind: 'place', gen: -1, ahn: 0, side: 2, more: 0, count: pl.count, from: pl.from, pos: end });
  });
  const plain = places.length ? 2 : 6;
  for (let i = 0; i < plain; i++) {
    const az = base0 + (TAU * (i + (places.length ? 0 : 0.25) + rnd() * 0.5)) / plain + (places.length ? Math.PI / places.length : 0), end = root(az, 0.42 + rnd() * 0.2, 0.16 + rnd() * 0.18, TR * (places.length ? 0.3 : 0.6), TR * 0.05);
    if (rnd() < 0.7) grow(end, add(end, [Math.cos(az + 0.6) * 0.18, -0.12, Math.sin(az + 0.6) * 0.18]), norm(end), TR * 0.08, TR * 0.02, 'root', 2, -0.4);
  }
  for (let i = 0; i < 7; i++) { const az = rnd() * TAU; root(az, 0.22 + rnd() * 0.16, 0.06 + rnd() * 0.1, TR * 0.28, TR * 0.03); }

  let rxz = 0, ymin = 0, ymax = H;
  const see = (x: number, y: number, z: number): void => { rxz = Math.max(rxz, Math.hypot(x, z)); ymin = Math.min(ymin, y); ymax = Math.max(ymax, y); };
  for (const l of limbs) for (let i = 0; i < l.pts.length; i += 4) see(l.pts[i], l.pts[i + 1], l.pts[i + 2]);
  for (const f of leaves) see(f.pos[0], f.pos[1] + 0.03, f.pos[2]);
  /* acorns: children and grandchildren lying on the lawn in front of the tree. Their places are in the view's
     own frame (see layAcorns), so the drawing projects them without the turn: they stay put while the tree turns. */
  const kids = (data.descendants || []).filter((d) => d.gen === -1), kidIds = new Set(kids.map((k) => k.id));
  const grand = (data.descendants || []).filter((d) => d.gen === -2 && !!d.via && kidIds.has(d.via));
  const lawn = layAcorns(kids, grand as { id: string; via: string }[], true, acornSeed(data.root.id), lawnReach(rxz));
  for (const d of kids.concat(grand)) nodes.push({ id: d.id, name: d.name, years: d.years || '', rel: d.rel || '', kind: 'acorn', gen: d.gen, ahn: 0, side: 2, more: 0, via: d.gen === -2 ? d.via : undefined, pos: lawn.get(d.id)! });
  /* the lawn lies inside the reach already counted, so the bounds (and lawnReach(bounds.rxz) in the drawing) do not change */

  return { nodes, limbs, leaves, gens: G, bounds: { rxz, ymin, ymax } };
}

/* ---------- the acorns' lawn ---------- */
/** Where the acorns lie, in the view's own frame (x to the right, z toward the back: the viewer is at -z), not the
    tree's: an arc across the grass in front of the trunk and to both sides. Each child has a share of the arc
    (more for one with more grandchildren), its grandchildren just beyond it, side by side. `wide`: a wide stage
    spreads the arc further round; a narrow one keeps it to the front and, past four children, in two rows. `reach`:
    how far the grass goes from the trunk (the lawn keeps inside it).
    Deterministic for the seed. */
/** how far from the trunk the acorns may lie, for a tree whose widest reach is rxz: inside the grass the drawing paints */
export function lawnReach(rxz: number): number { return Math.max(1.15, Math.min(1.9, rxz * 0.9)); }
/** what the acorns' lawn is seeded with, for a person */
export function acornSeed(rootId: string): number { return hashStr(rootId + ':acorns'); }
export function layAcorns(kids: { id: string }[], grand: { id: string; via: string }[], wide: boolean, seed: number, reach = 1.5): Map<string, V3> {
  const rnd = rng(seed), out = new Map<string, V3>(), deg = Math.PI / 180;
  const per = kids.map((k) => grand.filter((g) => g.via === k.id));
  const weight = per.map((g) => 1 + 0.75 * Math.min(g.length, 4)), total = weight.reduce((a, b) => a + b, 0);
  const span = (wide ? 170 : 120) * deg * Math.min(1, 0.6 + 0.2 * kids.length), rows = !wide && kids.length > 4, gap = Math.max(0.24, reach * 0.17);
  let at = -span / 2;
  /* one child alone sits off to the side, clear of the trunk's foot and its name */
  if (kids.length === 1) at = -38 * deg - span / 2;
  kids.forEach((k, i) => {
    const share = (span * weight[i]) / total, th = at + share / 2 + (rnd() - 0.5) * share * 0.12;
    at += share;
    /* out toward the edge of the grass (`reach`), the grandchildren a step beyond */
    const r = Math.max(0.9, (rows ? (i % 2 ? 0.8 : 0.56) : wide ? 0.8 : 0.72) * reach) + (rnd() - 0.5) * 0.05;
    out.set(k.id, [Math.sin(th) * r, 0.015, -Math.cos(th) * r]);
    const g = per[i], step = Math.min(16 * deg, (share * 0.9) / Math.max(1, g.length));
    g.forEach((x, j) => {
      const t2 = th + (j - (g.length - 1) / 2) * step, r2 = r + gap;
      out.set(x.id, [Math.sin(t2) * r2, 0.012, -Math.cos(t2) * r2]);
    });
  });
  return out;
}

/* ---------- the confirmed line ---------- */
/** What the walk needs of a person: proven parents, sex, and how sure the record is of them. */
export interface LinePerson { parents?: string[]; sex?: string; status?: string; possible?: number }
/** The confirmed ancestors of one person, by Ahnentafel number (father 2n, mother 2n + 1; the smaller number when
    someone is an ancestor twice). Only proven parent links are followed, and only to a parent graded
    "confirmed" and not reached through a possible parent: the line stops at the first one who is not. */
export function confirmedAncestors(start: string, get: (id: string) => LinePerson | undefined): { id: string; ahn: number }[] {
  const ahn = new Map<string, number>([[start, 1]]);
  let front = [start];
  while (front.length) {
    const next: string[] = [];
    for (const id of front) {
      const p = get(id), at = ahn.get(id) || 1;
      (p && p.parents ? p.parents : []).forEach((pid, i) => {
        const q = get(pid);
        if (!q || pid === start || q.status !== 'confirmed' || q.possible) return;
        const n = at * 2 + (q.sex === 'F' ? 1 : q.sex === 'M' ? 0 : i), had = ahn.get(pid);
        if (had !== undefined && had <= n) return;
        ahn.set(pid, n); next.push(pid);
      });
    }
    front = next;
  }
  const out: { id: string; ahn: number }[] = [];
  ahn.forEach((n, id) => { if (id !== start) out.push({ id, ahn: n }); });
  return out.sort((a, b) => a.ahn - b.ahn);
}

/* ---------- where the family comes from ---------- */
/* approximate middles, [longitude, latitude]: US states, then countries (geography only: places.ts ANCHOR
   adds the regions the record uses outside the United States, and wins where both have one) */
const MIDDLE: Record<string, [number, number]> = {
  'US/AL': [-86.8, 32.8], 'US/AK': [-152, 64], 'US/AZ': [-111.7, 34.3], 'US/AR': [-92.4, 34.9], 'US/CA': [-119.5, 37.2], 'US/CO': [-105.5, 39], 'US/CT': [-72.7, 41.6],
  'US/DE': [-75.5, 39], 'US/DC': [-77, 38.9], 'US/FL': [-81.7, 28.6], 'US/GA': [-83.4, 32.7], 'US/HI': [-157, 20.8], 'US/ID': [-114.6, 44.4], 'US/IL': [-89.2, 40],
  'US/IN': [-86.3, 39.9], 'US/IA': [-93.5, 42.1], 'US/KS': [-98.4, 38.5], 'US/KY': [-85.3, 37.5], 'US/LA': [-92, 31], 'US/ME': [-69.2, 45.4], 'US/MD': [-76.8, 39],
  'US/MA': [-71.8, 42.3], 'US/MI': [-84.7, 44.3], 'US/MN': [-94.3, 46.3], 'US/MS': [-89.7, 32.7], 'US/MO': [-92.5, 38.4], 'US/MT': [-109.6, 47], 'US/NE': [-99.8, 41.5],
  'US/NV': [-116.9, 39.3], 'US/NH': [-71.6, 43.7], 'US/NJ': [-74.7, 40.1], 'US/NM': [-106.1, 34.4], 'US/NY': [-75.5, 42.9], 'US/NC': [-79.4, 35.5], 'US/ND': [-100.5, 47.4],
  'US/OH': [-82.8, 40.3], 'US/OK': [-97.5, 35.6], 'US/OR': [-120.5, 44], 'US/PA': [-77.6, 40.9], 'US/RI': [-71.5, 41.7], 'US/SC': [-80.9, 33.9], 'US/SD': [-100.2, 44.4],
  'US/TN': [-86.3, 35.8], 'US/TX': [-99.3, 31.5], 'US/UT': [-111.7, 39.3], 'US/VT': [-72.7, 44], 'US/VA': [-78.8, 37.5], 'US/WA': [-120.5, 47.4], 'US/WV': [-80.6, 38.6],
  'US/WI': [-89.9, 44.6], 'US/WY': [-107.5, 43],
  US: [-96.5, 38.5], CA: [-82, 49], MX: [-102, 23.6], GB: [-2, 54], IE: [-8, 53.2], FR: [2.5, 46.6], DE: [10.4, 51.1], NL: [5.3, 52.2], BE: [4.6, 50.6], LU: [6.1, 49.8],
  CH: [8.2, 46.8], AT: [14.5, 47.6], IT: [12.5, 42.8], ES: [-3.7, 40.2], PT: [-8, 39.6], DK: [9.5, 56], NO: [9.5, 61], SE: [15, 62], FI: [26, 64], IS: [-18.6, 65],
  PL: [19.4, 52], CZ: [15.4, 49.8], SK: [19.7, 48.7], HU: [19.4, 47.2], SI: [14.8, 46.1], HR: [16, 45.2], RS: [20.8, 44], RO: [25, 45.9], BG: [25.2, 42.7], GR: [22, 39.3],
  UA: [31, 49], MD: [28.5, 47.2], BY: [28, 53.5], LT: [24, 55.3], LV: [24.9, 56.9], EE: [25.5, 58.7], RU: [38.5, 56], TR: [35, 39], IL: [35, 31.4], ZA: [25, -29],
  IN: [79, 22], CN: [104, 35], JP: [138, 37], PH: [122, 12], AU: [134, -25], NZ: [172, -41], BR: [-52, -10], AR: [-64, -34], CL: [-71, -35], CU: [-79.5, 21.8],
  JM: [-77.3, 18.1], BS: [-77.4, 24.5], BM: [-64.75, 32.3]
};
/** A region's middle by its key ("US/TN", "DE/NI", "IE"): the anchors given first, then this table, then the country's. */
export function regionMiddle(key: string, anchors: Record<string, [number, number]> = {}): [number, number] | undefined {
  return anchors[key] || MIDDLE[key] || anchors[key.split('/')[0]] || MIDDLE[key.split('/')[0]];
}
/** The angle between two places on the globe (radians; π is the far side). */
export function arc(a: [number, number], b: [number, number]): number {
  const r = Math.PI / 180, la1 = a[1] * r, la2 = b[1] * r, dl = (b[0] - a[0]) * r;
  const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dl / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** The places that tell where a family is from, at most `max`: first the one with the most ancestors, then each
    time the one that best mixes many ancestors with being far from those already chosen (half and half: the
    share of the largest count, square-rooted, and the distance to the nearest chosen place, full at about 3,000 km).
    A place without a known middle counts as far. Ties go to the earlier origin, then the key: deterministic. */
export function chooseRoots(places: TreePlace[], max: number): TreePlace[] {
  const left = places.filter((p) => p.count > 0).slice(), chosen: TreePlace[] = [];
  if (!left.length || max < 1) return chosen;
  const most = Math.max(...left.map((p) => p.count)), FAR = 0.47;
  const tie = (a: TreePlace, b: TreePlace): number => (a.from || 9999) - (b.from || 9999) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  while (left.length && chosen.length < max) {
    let best = 0, bestScore = -1;
    left.forEach((p, i) => {
      let near = FAR;
      if (p.at) for (const c of chosen) if (c.at) near = Math.min(near, arc(p.at, c.at));
      const score = 0.5 * Math.sqrt(p.count / most) + (chosen.length ? 0.5 * (near / FAR) : 0);
      if (score > bestScore + 1e-12 || (Math.abs(score - bestScore) <= 1e-12 && tie(p, left[best]) < 0)) { best = i; bestScore = score; }
    });
    chosen.push(left.splice(best, 1)[0]);
  }
  return chosen;
}

/* ---------- projection ---------- */
export interface Camera {
  /** turn about the vertical, and how far the camera looks down (radians) */
  yaw: number;
  pitch: number;
  /** camera distance from the scene's centre, focal length (px), centre on screen, and the height the scene turns about */
  dist: number;
  f: number;
  cx: number;
  cy: number;
  y0: number;
}
/** A point on screen: x, y (px), depth (larger is farther) and px per world unit there. */
export interface Projected { x: number; y: number; z: number; s: number }
export function project(p: V3, cam: Camera, out?: Projected): Projected {
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const x = p[0], y = p[1] - cam.y0, z = p[2];
  const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
  const y2 = y * cp + z1 * sp, z2 = -y * sp + z1 * cp;
  const zz = Math.max(0.05, cam.dist + z2), s = cam.f / zz, o = out || { x: 0, y: 0, z: 0, s: 0 };
  o.x = cam.cx + x1 * s; o.y = cam.cy - y2 * s; o.z = zz; o.s = s;
  return o;
}
/** The turn that brings a point at this azimuth (atan2(z, x)) to the front. */
export function yawToFront(p: V3): number { return Math.atan2(p[2], p[0]) + Math.PI / 2; }

/** Which marker a point is on: the nearest within its radius plus slop; between two that close, the one in front. -1 for none. */
export function hitTest(marks: { x: number; y: number; r: number; z: number }[], px: number, py: number, slop: number): number {
  let best = -1, bd = Infinity;
  marks.forEach((m, i) => {
    const d = Math.hypot(m.x - px, m.y - py), reach = m.r + slop;
    if (d > reach) return;
    const score = d / reach + m.z * 1e-3;
    if (score < bd) { bd = score; best = i; }
  });
  return best;
}
/** Boxes to keep, in the order offered (most wanted first): each must lie inside the area and clear of those kept. → their indexes. */
export function placeLabels(boxes: Box[], width: number, height: number, max: number): number[] {
  return placeBoxes(boxes.map((b) => [b]), width, height, max).map((k) => k[0]);
}
export interface Box { x: number; y: number; w: number; h: number }
/** The same, where each label may stand in one of several places (most wanted first), and none above `top`: → [label, which place] for each kept. */
export function placeBoxes(options: Box[][], width: number, height: number, max: number, top = 2): [number, number][] {
  const kept: Box[] = [], out: [number, number][] = [];
  for (let i = 0; i < options.length && out.length < max; i++) {
    const at = options[i].findIndex((b) => b.x >= 2 && b.y >= top && b.x + b.w <= width - 2 && b.y + b.h <= height - 2 &&
      !kept.some((o) => b.x < o.x + o.w + 4 && o.x < b.x + b.w + 4 && b.y < o.y + o.h + 2 && o.y < b.y + b.h + 2));
    if (at < 0) continue;
    kept.push(options[i][at]); out.push([i, at]);
  }
  return out;
}
