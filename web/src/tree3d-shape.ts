/* The shape of the tree on Home (tree3d.ts draws it): pure, deterministic, no DOM, tested in tree3d.test.ts.

   buildTree grows the limbs, leaves and people of one person's tree from their ancestors (by Ahnentafel
   number) and descendants; project, yawToFront, hitTest and placeLabels are the camera and screen maths
   the drawing uses. See tree3d.ts for how the shape is laid out and why. */

export type V3 = [number, number, number];
export interface TreeAncestor {
  id: string;
  name: string;
  years: string;
  /** Ahnentafel number: the father of n is 2n, the mother 2n + 1 (the starting person is 1) */
  ahn: number;
  /** reached only through an unproven, possible parent */
  lead?: boolean;
  status?: string;
  /** what they are to the starting person, in words */
  rel?: string;
}
export interface TreeDescendant {
  id: string;
  name: string;
  years: string;
  /** -1 a child, -2 a grandchild */
  gen: number;
  /** a grandchild: which of the children drawn is their parent */
  via?: string;
  rel?: string;
}
export interface TreeData {
  root: { id: string; name: string; years: string; rel?: string };
  /** every ancestor known (those past maxGen are only counted, as "more") */
  ancestors: TreeAncestor[];
  descendants: TreeDescendant[];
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
  kind: 'self' | 'anc' | 'desc';
  /** generations above the starting person (negative below) */
  gen: number;
  ahn: number;
  /** 0 the father's side, 1 the mother's, 2 the trunk and its roots */
  side: 0 | 1 | 2;
  lead: boolean;
  status: string;
  /** ancestors beyond this tip that are not drawn */
  more: number;
  pos: V3;
}
export interface Limb {
  /** x, y, z, radius for each sample, root to tip */
  pts: number[];
  kind: 'trunk' | 'limb' | 'twig' | 'root';
  side: 0 | 1 | 2;
  lead: boolean;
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

  function addLimb(p0: V3, p1: V3, p2: V3, p3: V3, r0: number, r1: number, kind: Limb['kind'], side: 0 | 1 | 2, lead: boolean): void {
    const L = len3(sub(p3, p0)), n = Math.max(4, Math.min(16, Math.round(L * (kind === 'trunk' ? 18 : 14)) + 3)), pts: number[] = [];
    /* a little wander, so no limb is a clean arc: two waves across the limb, in a plane of its own */
    const ax = norm(sub(p3, p0)), k1 = rot(perp(ax), ax, rnd() * TAU), k2 = cross(ax, k1);
    const amp = L * (kind === 'trunk' ? 0.035 : kind === 'twig' ? 0.07 : 0.06), a1 = jit(1), a2 = jit(0.6), a3 = jit(0.5);
    for (let i = 0; i <= n; i++) {
      const t = i / n, p = bez(p0, p1, p2, p3, t), w1 = Math.sin(Math.PI * t) * a1 + Math.sin(TAU * t) * a2, w2 = Math.sin(TAU * t) * a3;
      pts.push(p[0] + (k1[0] * w1 + k2[0] * w2) * amp, p[1] + (k1[1] * w1 + k2[1] * w2) * amp, p[2] + (k1[2] * w1 + k2[2] * w2) * amp, r0 + (r1 - r0) * Math.pow(t, 0.9) + (kind === 'trunk' ? r0 * 0.7 * Math.pow(1 - t, 5) : 0));
    }
    limbs.push({ pts, kind, side, lead, seed: rnd() * 100 });
  }
  /* a limb from p toward q, leaving along `dirIn` and arriving bent a little upward; → the direction it arrives in */
  function grow(p: V3, q: V3, dirIn: V3, r0: number, r1: number, kind: Limb['kind'], side: 0 | 1 | 2, lead: boolean, lift = 0.32): V3 {
    const d = sub(q, p), L = len3(d), dq = norm(d);
    const c1 = add(p, mul(norm(add(mul(dirIn, 0.55), mul(dq, 0.45))), L * 0.36));
    const end = norm(add(add(dq, [0, lift, 0]), mul(perp(dq), jit(0.22))));
    addLimb(p, c1, sub(q, mul(end, L * 0.3)), q, r0, r1, kind, side, lead);
    return end;
  }
  /* a bare twig (and its own smaller forks): a line the record does not follow */
  function twig(p: V3, dir: V3, L: number, r: number, depth: number, side: 0 | 1 | 2, lead: boolean): void {
    const ax = perp(dir), d = norm(add(rot(dir, ax, jit(0.35)), [0, 0.18, 0])), q = add(p, mul(d, L));
    const end = grow(p, q, dir, r, Math.max(0.0012, r * 0.35), 'twig', side, lead, 0.15);
    if (depth <= 1) return;
    const k = norm(rot(perp(end), end, rnd() * TAU));
    for (const s of [-1, 1]) twig(q, rot(end, k, s * (0.55 + jit(0.15))), L * (0.66 + jit(0.08)), r * 0.45, depth - 1, side, lead);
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
  function branch(n: number, q: V3, dir: V3, pt: Patch, rEnd: number, lead: boolean): void {
    const g = genOf(n), f = 2 * n, m = 2 * n + 1, side: 0 | 1 | 2 = n === 1 ? 2 : sideOf(n);
    if (g >= G || (!has(f) && !has(m))) {
      const extra = more.get(n) || 0, base = (shell(g) - shell(g - 1 < 0 ? 0 : g - 1)) * RH;
      if (extra && g >= G) {
        /* the line goes on: a short twig into a cluster of leaves */
        const tip = add(q, mul(norm(add(dir, [0, 0.25, 0])), 0.07));
        grow(q, tip, dir, rEnd, rEnd * 0.4, 'twig', side, lead, 0.2);
        const count = 5 + Math.min(9, Math.round(1.8 * Math.log2(1 + extra))), spread = 0.07 + Math.min(0.06, 0.012 * Math.log2(1 + extra));
        for (let i = 0; i < count; i++) {
          const o: V3 = [jit(spread), jit(spread * 0.8) + 0.03, jit(spread)];
          leaves.push({ pos: add(add(tip, mul(dir, 0.04)), o), side: side === 1 ? 1 : 0, rot: rnd() * TAU, size: 0.045 + rnd() * 0.03, shade: rnd() });
        }
      } else if (n !== 1 || G === 0) {
        twig(q, dir, Math.max(0.1, base * 0.7, (shell(Math.min(GS, g + bare(g))) - shell(g)) * RH * 0.62), rEnd, bare(g), side, lead);
      }
      return;
    }
    const wf = weight(f), wm = weight(m), t = wf && wm ? Math.min(0.7, Math.max(0.3, wf / (wf + wm))) : 0.5;
    const halves = split(pt, g, t);
    [f, m].forEach((k, i) => {
      const hp = halves[i];
      if (!has(k)) {
        /* a parent not yet found: a short bare stub toward where they would be */
        const pd = patchDir(hp, 0.3).dir, sd = norm(add(mul(dir, 0.5), pd));
        twig(q, sd, Math.max(0.07, (shell(g + 1) - shell(g)) * RH * 0.55), rEnd * 0.5, 1, side === 2 ? (i === 0 ? 0 : 1) : side, lead);
        return;
      }
      const a = byAhn.get(k)!, ks = sideOf(k), pd = patchDir(hp, 0.35);
      const r = shell(g + 1) * (1 + jit(0.06));
      const pos: V3 = [fork[0] + pd.dir[0] * RH * r, fork[1] + pd.dir[1] * RV * r + 0.22 * Math.pow((g + 1) / GS, 0.7), fork[2] + pd.dir[2] * RH * r];
      const isLead = lead || !!a.lead, rk = radius(k);
      const arrive = grow(q, pos, dir, Math.min(rEnd, rk * 1.12), rk * 0.86, 'limb', ks, isLead);
      nodes.push({ id: a.id, name: a.name, years: a.years || '', rel: a.rel || '', kind: 'anc', gen: g + 1, ahn: k, side: ks, lead: isLead, status: a.status || '', more: genOf(k) >= G ? more.get(k) || 0 : 0, pos });
      branch(k, pos, arrive, hp, rk * 0.86, isLead);
    });
  }

  /* the trunk: the starting person, with a slight lean and a flared foot */
  const sway: V3 = [jit(0.06), 0, jit(0.06)];
  addLimb([0, -0.02, 0], [sway[0], H * 0.38, sway[2]], [-sway[0] * 0.7, H * 0.72, -sway[2] * 0.7], fork, TR * 1.3, TR, 'trunk', 2, false);
  nodes.push({ id: data.root.id, name: data.root.name, years: data.root.years || '', rel: data.root.rel || '', kind: 'self', gen: 0, ahn: 1, side: 2, lead: false, status: '', more: 0, pos: [sway[0] * 0.3, H * 0.5, sway[2] * 0.3] });
  branch(1, fork, [0, 1, 0], { a0: rnd() * 0.4, a1: rnd() * 0.4 + TAU, c0: 1, c1: Math.cos(POLAR_MAX) }, TR, false);

  /* roots: children and grandchildren, then plain roots so it always stands */
  const kids = data.descendants.filter((d) => d.gen === -1).slice(0, 10), kidIds = new Set(kids.map((k) => k.id));
  const grand = data.descendants.filter((d) => d.gen === -2 && d.via && kidIds.has(d.via)).slice(0, 18);
  const base0 = rnd() * TAU, root = (az: number, reach: number, depth: number, r0: number, r1: number): V3 => {
    const c = Math.cos(az), s = Math.sin(az), end: V3 = [c * reach, -depth, s * reach];
    addLimb([c * TR * 0.7, 0.05, s * TR * 0.7], [c * reach * 0.42, -0.02, s * reach * 0.42], [c * reach * 0.78, -depth * 0.45, s * reach * 0.78], end, r0, r1, 'root', 2, false);
    return end;
  };
  kids.forEach((k, i) => {
    const az = base0 + (TAU * (i + 0.5)) / kids.length + jit(0.25), reach = 0.62 + jit(0.08), end = root(az, reach, 0.4 + jit(0.06), TR * 0.6, TR * 0.2);
    nodes.push({ id: k.id, name: k.name, years: k.years || '', rel: k.rel || '', kind: 'desc', gen: -1, ahn: 0, side: 2, lead: false, status: '', more: 0, pos: end });
    const mine = grand.filter((x) => x.via === k.id);
    mine.forEach((gk, j) => {
      const a2 = az + (mine.length === 1 ? jit(0.2) : -0.45 + (0.9 * j) / (mine.length - 1)), r2 = reach + 0.3 + jit(0.05);
      const q: V3 = [Math.cos(a2) * r2, -0.66 + jit(0.06), Math.sin(a2) * r2];
      grow(end, q, norm(sub(end, [0, 0, 0])), TR * 0.18, TR * 0.07, 'root', 2, false, -0.3);
      nodes.push({ id: gk.id, name: gk.name, years: gk.years || '', rel: gk.rel || '', kind: 'desc', gen: -2, ahn: 0, side: 2, lead: false, status: '', more: 0, pos: q });
    });
  });
  const plain = kids.length ? 3 : 6;
  for (let i = 0; i < plain; i++) {
    const az = base0 + (TAU * (i + 0.25 + rnd() * 0.5)) / plain, end = root(az, 0.42 + rnd() * 0.25, 0.18 + rnd() * 0.25, TR * (kids.length ? 0.4 : 0.6), TR * 0.06);
    if (rnd() < 0.7) grow(end, add(end, [Math.cos(az + 0.6) * 0.18, -0.12, Math.sin(az + 0.6) * 0.18]), norm(end), TR * 0.08, TR * 0.02, 'root', 2, false, -0.4);
  }
  for (let i = 0; i < 7; i++) { const az = rnd() * TAU; root(az, 0.22 + rnd() * 0.16, 0.06 + rnd() * 0.1, TR * 0.28, TR * 0.03); }

  let rxz = 0, ymin = 0, ymax = H;
  const see = (x: number, y: number, z: number): void => { rxz = Math.max(rxz, Math.hypot(x, z)); ymin = Math.min(ymin, y); ymax = Math.max(ymax, y); };
  for (const l of limbs) for (let i = 0; i < l.pts.length; i += 4) see(l.pts[i], l.pts[i + 1], l.pts[i + 2]);
  for (const f of leaves) see(f.pos[0], f.pos[1] + 0.03, f.pos[2]);
  return { nodes, limbs, leaves, gens: G, bounds: { rxz, ymin, ymax } };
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
export function placeLabels(boxes: { x: number; y: number; w: number; h: number }[], width: number, height: number, max: number): number[] {
  const kept: number[] = [];
  for (let i = 0; i < boxes.length && kept.length < max; i++) {
    const b = boxes[i];
    if (b.x < 2 || b.y < 2 || b.x + b.w > width - 2 || b.y + b.h > height - 2) continue;
    if (kept.some((k) => { const o = boxes[k]; return b.x < o.x + o.w + 4 && o.x < b.x + b.w + 4 && b.y < o.y + o.h + 2 && o.y < b.y + b.h + 2; })) continue;
    kept.push(i);
  }
  return kept;
}
