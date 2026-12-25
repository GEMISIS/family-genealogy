/* The grove on Home: the home person's descendants, laid out on the lawn round the main tree. Pure, deterministic,
   no DOM, tested in tree3d.test.ts; tree3d-shape.ts calls it, tree3d-mesh.ts gives the small trees their geometry.

   Who becomes a tree: a descendant with a family of their own (a partner on record, or children of their own) is
   a small tree, with their partner's tree beside it (a pair growing close enough that their crowns touch); their
   children lie round the pair as acorns, or are a still smaller pair of their own, and so on for at most four
   levels below the home person. A child with no family of their own is an acorn of the tree they come from. The
   page decides who counts (the confirmed rule) and hands in the descendants already chosen.

   Caps, so the scene stays readable: at most `firstCap` families of the first level, the larger first (more
   descendants), then the elder; at most `treeCap` small trees in all (a family that would pass it stays acorns);
   the families not drawn are counted, for a marker that opens the full tree.

   Layout, in the view's own frame (x to the right, z away from the viewer, the main trunk at the origin; the grove
   stands still while the main tree turns): the first-level families on a wide arc in front of the tree and to its
   sides, leaving the front of the trunk clear; each later level further out from its parents, within their share
   of the arc (at the front, that is nearer the viewer); the children of the main tree as acorns on a ring nearer
   the trunk. A few rounds of pushing apart keep every tree, crown and acorn clear of the others. */
import { hashStr, rng } from './tree3d-shape.ts';
import type { V3 } from './tree3d-shape.ts';

export interface GrovePerson { id: string; name: string; years: string; rel?: string }
/** A descendant as the page hands them in: their partner (if any is shown) and their children (already chosen). */
export interface DescIn extends GrovePerson {
  /** birth year (0: unknown), for "the elder first" */
  born?: number;
  partner?: GrovePerson;
  kids: DescIn[];
}
export interface GroveTree extends GrovePerson {
  /** 1 a child of the home person, 2 a grandchild … */
  level: number;
  /** the partner of the descendant, rather than the descendant */
  partner: boolean;
  /** where it stands (view frame, on the ground) */
  pos: V3;
  /** its size against the main tree, and how wide its crown is (world units) */
  scale: number;
  crown: number;
  /** which of the template trees it is grown from, and its turn about its own trunk */
  variant: number;
  turn: number;
  family: number;
}
export interface GroveAcorn extends GrovePerson {
  /** -1 a child of the home person, -2 a grandchild … */
  gen: number;
  pos: V3;
  size: number;
  /** the family it lies by (-1: the main tree) */
  family: number;
  /** when it drops, 0 to 1 */
  grow: number;
}
export interface GroveFamily {
  level: number;
  person: GrovePerson;
  partner?: GrovePerson;
  /** children drawn as trees (by family index) and as acorns (by id) */
  families: number[];
  acorns: string[];
  /** the family it belongs to (-1: the home person's own) */
  parent: number;
  /** when it grows, 0 to 1 */
  grow: number;
}
export interface Grove {
  trees: GroveTree[];
  acorns: GroveAcorn[];
  families: GroveFamily[];
  /** first-level families not drawn, and where their marker stands */
  more: number;
  moreAt: V3;
  /** how far from the trunk the grove reaches (the lawn must hold it) */
  reach: number;
}
export interface GroveOptions {
  wide: boolean;
  seed: number;
  /** how far the main tree's crown reaches (world units) */
  crown: number;
  levels?: number;
  firstCap?: number;
  treeCap?: number;
}
/** the size of a small tree at each level below the home person, against the main tree */
export const LEVEL_SCALE = [1, 0.26, 0.19, 0.14, 0.105];
/** how wide a small tree's crown is for its scale (the templates are the main tree's shape, narrowed) */
export const CROWN = 1.15;
/** the size of an acorn by how far below the home person it is (a child, a grandchild …) */
export const ACORN = [0.16, 0.125, 0.1, 0.08, 0.065];

const hasFamily = (d: DescIn): boolean => !!d.partner || d.kids.length > 0;
/** everyone below a descendant (for "the larger family first") */
export function familySize(d: DescIn): number { return d.kids.reduce((s, k) => s + 1 + familySize(k), 0) + (d.partner ? 1 : 0); }
const order = (a: DescIn, b: DescIn): number => familySize(b) - familySize(a) || (a.born || 9999) - (b.born || 9999) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Lays out the grove for the home person's children. */
export function planGrove(kids: DescIn[], o: GroveOptions): Grove {
  const levels = Math.max(1, Math.min(4, o.levels ?? (o.wide ? 4 : 3))), firstCap = o.firstCap ?? (o.wide ? 8 : 4), treeCap = o.treeCap ?? (o.wide ? 34 : 12);
  const rnd = rng(o.seed), trees: GroveTree[] = [], acorns: GroveAcorn[] = [], families: GroveFamily[] = [];
  const deg = Math.PI / 180;
  /* who is a family at the first level, the larger first; the rest of the first level beyond the cap is counted */
  const fam1 = kids.filter(hasFamily).sort(order), lone = kids.filter((k) => !hasFamily(k));
  const drawn = fam1.slice(0, firstCap);
  let more = fam1.length - drawn.length;
  let budget = treeCap;
  /* the first pass decides who is a tree (breadth first, so a cap cuts the deepest levels first) */
  type Slot = { d: DescIn; level: number; parent: number; index: number };
  const queue: Slot[] = [];
  drawn.forEach((d) => { const need = d.partner ? 2 : 1; if (budget < need) { more++; return; } { budget -= need; queue.push({ d, level: 1, parent: -1, index: families.length }); families.push({ level: 1, person: d, partner: d.partner, families: [], acorns: [], parent: -1, grow: 0 }); } });
  for (let q = 0; q < queue.length; q++) {
    const s = queue[q], f = families[s.index];
    for (const k of s.d.kids.slice().sort(order)) {
      const need = k.partner ? 2 : 1;
      if (hasFamily(k) && s.level < levels && budget >= need) {
        budget -= need;
        const idx = families.length;
        families.push({ level: s.level + 1, person: k, partner: k.partner, families: [], acorns: [], parent: s.index, grow: 0 });
        f.families.push(idx); queue.push({ d: k, level: s.level + 1, parent: s.index, index: idx });
      } else f.acorns.push(k.id);
    }
  }
  const byId = new Map<string, DescIn>();
  const walk = (d: DescIn): void => { byId.set(d.id, d); d.kids.forEach(walk); };
  kids.forEach(walk);
  /* the weight of a family: how much of the arc it takes (its trees, and a little for its acorns) */
  const weight = (i: number): number => { const f = families[i]; return (f.partner ? 2 : 1) + 0.25 * f.acorns.length + f.families.reduce((s, j) => s + 0.8 * weight(j), 0); };
  /* the first level: biggest nearest the front, alternately left and right, each side from the front outward */
  const top = families.map((_, i) => i).filter((i) => families[i].level === 1);
  const gap = (o.wide ? 13 : 16) * deg, edge = (o.wide ? 125 : 92) * deg, R1 = Math.max(1.35, o.crown * 0.62 + 0.9);
  const sides: [number[], number[]] = [[], []], load = [0, 0];
  top.forEach((i) => { const s = load[0] <= load[1] ? 0 : 1; sides[s].push(i); load[s] += weight(i); });
  const span = (edge - gap) * Math.min(1, 0.6 + 0.2 * Math.max(sides[0].length, sides[1].length));
  const place = (i: number, th: number, share: number, r: number): void => {
    const f = families[i], sc = LEVEL_SCALE[f.level], crown = sc * CROWN, pairGap = crown * 1.55;
    const t = th + (rnd() - 0.5) * share * 0.15, rr = r + (rnd() - 0.5) * 0.08;
    const cx = Math.sin(t) * rr, cz = -Math.cos(t) * rr, tx = Math.cos(t), tz = Math.sin(t);
    const half = f.partner ? pairGap / 2 : 0;
    const tree = (p: GrovePerson, partner: boolean, off: number): void => {
      trees.push({ ...p, level: f.level, partner, pos: [cx + tx * off, 0, cz + tz * off], scale: sc * (partner ? 0.94 : 1), crown, variant: hashStr(p.id) % 4, turn: rnd() * Math.PI * 2, family: i });
    };
    tree(f.person, false, -half);
    if (f.partner) tree(f.partner, true, half);
    /* their children who are not trees: acorns in front of the pair (toward the viewer, or outward at the sides) */
    const n = f.acorns.length, ar = rr + crown * 1.1 + 0.08, aw = Math.max(pairGap + crown, n * 0.13);
    f.acorns.forEach((id, k) => {
      const d = byId.get(id)!, off = n === 1 ? 0 : -aw / 2 + (aw * k) / (n - 1), at = t + off / ar;
      acorns.push({ id: d.id, name: d.name, years: d.years, rel: d.rel, gen: -(f.level + 1), pos: [Math.sin(at) * ar, 0.012, -Math.cos(at) * ar], size: ACORN[Math.min(4, f.level)], family: i, grow: 0 });
    });
    /* the next level, further out, within this family's share */
    const kidsF = f.families, tot = kidsF.reduce((s, j) => s + weight(j), 0);
    let a0 = th - share / 2;
    kidsF.forEach((j) => { const sh = (share * weight(j)) / Math.max(tot, 1e-6); place(j, a0 + sh / 2, sh, ar + LEVEL_SCALE[f.level + 1] * CROWN * 1.6 + 0.12); a0 += sh; });
  };
  ([0, 1] as const).forEach((s) => {
    const list = sides[s], tot = list.reduce((a, i) => a + weight(i), 0), sign = s === 0 ? -1 : 1;
    let a = gap;
    /* alternately a little nearer and further, so neighbours stand apart in depth as well as round the arc */
    list.forEach((i, k) => { const sh = (span * weight(i)) / Math.max(tot, 1e-6); place(i, sign * (a + sh / 2), sh, R1 + (k % 2 ? 0.32 : 0)); a += sh; });
  });
  /* the home person's own children with no family of their own: acorns on a ring nearer the trunk, at the front */
  const n0 = lone.length, r0 = Math.max(0.72, R1 - 0.5);
  lone.forEach((d, k) => {
    const th = n0 === 1 ? -0.42 : (-0.72 + (1.44 * k) / (n0 - 1)) * (o.wide ? 1 : 0.85), r = r0 + (k % 2) * 0.12;
    acorns.push({ id: d.id, name: d.name, years: d.years, rel: d.rel, gen: -1, pos: [Math.sin(th) * r, 0.015, -Math.cos(th) * r], size: ACORN[0], family: -1, grow: Math.min(0.95, 0.64 + 0.02 * k) });
  });
  /* push apart: trees by their crowns, acorns by a little; nothing nearer the trunk than its foot allows; the two
     trees of a pair move together, as do a family's acorns with it only loosely */
  const items: { p: V3; r: number; fixed: boolean }[] = trees.map((t) => ({ p: t.pos, r: t.crown * 0.92, fixed: false })).concat(acorns.map((a) => ({ p: a.pos, r: a.size * 0.55 + 0.03, fixed: false })));
  for (let it = 0; it < 24; it++) {
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      const A = items[i], B = items[j], pair = i < trees.length && j < trees.length && trees[i].family === trees[j].family;
      const need = (A.r + B.r) * (pair ? 0.82 : 1.0), dx = B.p[0] - A.p[0], dz = B.p[2] - A.p[2], d = Math.hypot(dx, dz) || 1e-6;
      if (d >= need) continue;
      const push = (need - d) / 2, ux = dx / d, uz = dz / d;
      A.p[0] -= ux * push; A.p[2] -= uz * push; B.p[0] += ux * push; B.p[2] += uz * push;
    }
    for (const m of items) { const d = Math.hypot(m.p[0], m.p[2]), min = 0.62 + m.r; if (d < min) { const k = min / (d || 1e-6); m.p[0] *= k; m.p[2] *= k; } }
  }
  /* growth: the first level after the main tree, each later level after its parents, their acorns last */
  families.forEach((f) => { f.grow = Math.min(0.9, 0.62 + 0.09 * (f.level - 1) + 0.012 * rnd()); });
  acorns.forEach((a, k) => { if (a.family >= 0) a.grow = Math.min(1.08, families[a.family].grow + 0.17 + 0.008 * (k % 6)); });
  const moreTh = (s: number): number => (s === 0 ? -1 : 1) * Math.min(edge + 10 * deg, gap + span + 12 * deg);
  const moreAt: V3 = [Math.sin(moreTh(1)) * R1, 0.02, -Math.cos(moreTh(1)) * R1];
  let reach = 0;
  for (const m of items) reach = Math.max(reach, Math.hypot(m.p[0], m.p[2]) + m.r);
  if (more) reach = Math.max(reach, Math.hypot(moreAt[0], moreAt[2]) + 0.2);
  return { trees, acorns, families, more, moreAt, reach };
}
