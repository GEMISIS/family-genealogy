/* The tree on Home as geometry for WebGL (tree3d-gl.ts draws it): pure, deterministic, no DOM, tested in
   tree3d.test.ts.

   From the model tree3d-shape.ts grows (limbs as sampled curves with a radius at each sample, leaves, people,
   the grove), this makes:
   - tubes: every limb swept as a ring of vertices at each sample (parallel-transport frames, so a tube never
     twists), more sides on thick limbs than on twigs, with a sphere at the foot of every limb so a fork looks
     grown rather than two cylinders pushed together;
   - leaves, people's buds and root-tip markers as instances (a position and a frame each);
   - one growth time per vertex or instance, 0 to 1: the vertex shader shows a vertex once the tree's growth has
     passed its time, so the whole tree can grow from the ground up in a second or two and cost nothing after.
   Growth runs outward along the limbs, as a tree grows: a limb starts where the limb it springs from ends, and
   the time is the distance along the limbs from the foot of the trunk. Roots run out at the same time, a little
   behind the trunk; leaves unfurl at the tips last; acorns drop at the end (the drawing times those).

   Colours are indexes into the palette (uniforms in the shader), so a change of theme rebuilds nothing. */
import { buildTree, hashStr, rng } from './tree3d-shape.ts';
import type { Camera, TreeAncestor, TreeModel, V3 } from './tree3d-shape.ts';
import { CROWN } from './tree3d-grove.ts';

/** floats per tube vertex: position 3, normal 3, centre of its ring 3 (the growing tip shrinks to it), growth 1,
    around 1 (bark grooves), along 1, material 1 (0 bark, 1 root) */
export const TUBE_STRIDE = 13;
/** floats per instance (leaf, bud, acorn): position 3, frame 9 (three axes, scaled), colour index 1, growth 1, node 1 */
export const INST_STRIDE = 15;
export interface TreeMesh {
  tube: Float32Array;
  tubeIndex: Uint32Array;
  tubeVerts: number;
  leaves: Float32Array;
  leafCount: number;
  buds: Float32Array;
  budCount: number;
  /** when each node of the model appears (an ancestor's fork, a descendant's tree or acorn), 0 to 1 */
  nodeGrow: Float32Array;
  /** how long it took to build (ms), for the curious */
  ms: number;
}
export interface MeshOptions {
  /** the most leaves (a phone takes fewer) */
  leafCap?: number;
  /** the main tree's growth times are multiplied by this (a grove grows after it) */
  squeeze?: number;
  /** how many leaves to grow for each leaf of the model (they are small in 3D: a cluster needs more) */
  leafDensity?: number;
}

/* ---------- small vector helpers (no allocation in the inner loops: plain numbers) ---------- */
function norm3(x: number, y: number, z: number): V3 { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; }
function cross3(a: V3, b: V3): V3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function perp3(d: V3): V3 { return Math.abs(d[1]) < 0.9 ? norm3(d[2], 0, -d[0]) : norm3(0, -d[2], d[1]); }
const key = (x: number, y: number, z: number): string => Math.round(x * 1e4) + ',' + Math.round(y * 1e4) + ',' + Math.round(z * 1e4);

/** How many sides a tube of this radius gets: round where it is thick, cheap where it is a twig. */
/** floats per small-tree instance: position 3, scale 1, crown squash 1, turn 1, hue 1 (0 a descendant, 1 a partner), growth start 1, node 1 */
export const GROVE_STRIDE = 9;
export function sidesFor(r: number): number { return r > 0.05 ? 16 : r > 0.025 ? 12 : r > 0.01 ? 8 : 5; }

/** Growth times of the limbs: for each limb [start, end], 0 to 1, by distance along the limbs from the trunk's foot. */
export function limbTimes(model: TreeModel): Float32Array {
  const n = model.limbs.length, out = new Float32Array(n * 2), reach = new Map<string, number>();
  const len = new Float32Array(n), from = new Float32Array(n);
  let most = 1e-6, mostRoot = 1e-6;
  model.limbs.forEach((l, i) => {
    const p = l.pts;
    let L = 0;
    for (let k = 4; k < p.length; k += 4) L += Math.hypot(p[k] - p[k - 4], p[k + 1] - p[k - 3], p[k + 2] - p[k - 2]);
    const d0 = reach.get(key(p[0], p[1], p[2])) ?? 0, e = p.length - 4, d1 = d0 + L, ke = key(p[e], p[e + 1], p[e + 2]);
    if (!reach.has(ke) || (reach.get(ke) as number) > d1) reach.set(ke, d1);
    len[i] = L; from[i] = d0;
    if (l.kind === 'root') mostRoot = Math.max(mostRoot, d1); else most = Math.max(most, d1);
  });
  model.limbs.forEach((l, i) => {
    if (l.kind === 'root') { out[i * 2] = 0.12 + 0.5 * (from[i] / mostRoot); out[i * 2 + 1] = 0.12 + 0.5 * ((from[i] + len[i]) / mostRoot); }
    else { out[i * 2] = 0.82 * (from[i] / most); out[i * 2 + 1] = 0.82 * ((from[i] + len[i]) / most); }
  });
  return out;
}

/** Builds the geometry of a model. Deterministic; a few milliseconds for a large tree. */
export function buildMesh(model: TreeModel, opt: MeshOptions = {}): TreeMesh {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const times = limbTimes(model);
  /* when there is a grove, the main tree grows in the first two thirds of the time, the families after it */
  const k = opt.squeeze ?? 1;
  if (k !== 1) for (let i = 0; i < times.length; i++) times[i] *= k;
  const { tube, tubeIndex, verts: v } = sweep(model, times, sidesFor, 7, 10, null);

  /* leaves: a few small leaves round each leaf of the model, turned every way but mostly facing out and up */
  const { inst: leaves, count: lc } = leafInstances(model, opt.leafDensity ?? 3, opt.leafCap ?? 6000, k, 1);

  /* when each node appears: a person when the limb that reaches them arrives; a descendant when their family grows */
  const at = new Map<string, number>();
  model.limbs.forEach((l, i) => { const e = l.pts.length - 4; at.set(key(l.pts[e], l.pts[e + 1], l.pts[e + 2]), times[i * 2 + 1]); });
  const nodeGrow = new Float32Array(model.nodes.length);
  const growOf = new Map<string, number>();
  if (model.grove) {
    const g = model.grove;
    g.trees.forEach((t) => { growOf.set(t.id, g.families[t.family].grow + (t.partner ? 0.03 : 0) + 0.1); });
    g.acorns.forEach((a) => { growOf.set(a.id, a.grow); });
    growOf.set('__more__', 0.7);
  }
  model.nodes.forEach((nd, i) => { nodeGrow[i] = nd.kind === 'self' ? 0.05 : nd.kind === 'anc' ? at.get(key(nd.pos[0], nd.pos[1], nd.pos[2])) ?? 0.8 : growOf.get(nd.id) ?? 0.9; });

  /* buds: a small sphere at each ancestor's fork */
  const budList = model.nodes.map((nd, i) => ({ nd, i })).filter((x) => x.nd.kind === 'anc');
  const buds = new Float32Array(budList.length * INST_STRIDE);
  budList.forEach(({ nd, i }, k2) => {
    const r = nd.gen <= 2 ? 0.032 : nd.gen <= 4 ? 0.026 : 0.02, o = k2 * INST_STRIDE;
    buds[o] = nd.pos[0]; buds[o + 1] = nd.pos[1]; buds[o + 2] = nd.pos[2];
    buds[o + 3] = r; buds[o + 7] = r; buds[o + 11] = r;
    buds[o + 12] = nd.side === 1 ? 1 : 0;
    buds[o + 13] = Math.min(0.98, nodeGrow[i] + 0.02);
    buds[o + 14] = i;
  });
  return { tube, tubeIndex, tubeVerts: v, leaves, leafCount: lc, buds, budCount: budList.length, nodeGrow, ms: (typeof performance !== 'undefined' ? performance.now() : 0) - t0 };
}
/* Every limb of a model swept as a tube (and a sphere at the foot of each joint), with `bake` leaves (instances
   in the INST_STRIDE layout) baked in as geometry after them: material 2 + colour index. Each array allocated once. */
function sweep(model: TreeModel, times: Float32Array, sidesOf: (r: number) => number, JR: number, JS: number, bake: { inst: Float32Array; count: number } | null): { tube: Float32Array; tubeIndex: Uint32Array; verts: number } {
  let verts = 0, idx = 0;
  const lf = bake ? leafMesh() : null, lfN = lf ? lf.v.length / 2 : 0;
  model.limbs.forEach((l) => {
    const n = l.pts.length / 4, s = sidesOf(l.pts[3]);
    verts += n * (s + 1); idx += (n - 1) * s * 6;
    if (joint(l)) { verts += (JR + 1) * (JS + 1); idx += JR * JS * 6; }
  });
  if (bake && lf) { verts += bake.count * lfN; idx += bake.count * lf.i.length; }
  const tube = new Float32Array(verts * TUBE_STRIDE), tubeIndex = new Uint32Array(idx);
  let v = 0, ix = 0;
  const put = (px: number, py: number, pz: number, nx: number, ny: number, nz: number, cx: number, cy: number, cz: number, g: number, u: number, w: number, m: number): void => {
    const o = v * TUBE_STRIDE;
    tube[o] = px; tube[o + 1] = py; tube[o + 2] = pz; tube[o + 3] = nx; tube[o + 4] = ny; tube[o + 5] = nz;
    tube[o + 6] = cx; tube[o + 7] = cy; tube[o + 8] = cz; tube[o + 9] = g; tube[o + 10] = u; tube[o + 11] = w; tube[o + 12] = m;
    v++;
  };
  const grid = (base: number, rows: number, cols: number): void => {
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const a = base + r * (cols + 1) + c, b2 = a + cols + 1;
      tubeIndex[ix++] = a; tubeIndex[ix++] = b2; tubeIndex[ix++] = a + 1;
      tubeIndex[ix++] = a + 1; tubeIndex[ix++] = b2; tubeIndex[ix++] = b2 + 1;
    }
  };
  model.limbs.forEach((l, li) => {
    const p = l.pts, n = p.length / 4, s = sidesOf(p[3]), m = l.kind === 'root' ? 1 : 0, ga = times[li * 2], gb = times[li * 2 + 1];
    /* bark grooves: about one every 3.5 cm of girth, at least three */
    const grooves = Math.max(3, Math.min(14, Math.round((Math.PI * 2 * p[3]) / 0.035)));
    /* a joint first: a sphere as wide as the limb's foot, where it springs from its parent */
    if (joint(l)) {
      const base = v, r = p[3] * 1.04;
      for (let a = 0; a <= JR; a++) {
        const th = (a / JR) * Math.PI, st = Math.sin(th), ct = Math.cos(th);
        for (let c = 0; c <= JS; c++) {
          const ph = (c / JS) * Math.PI * 2, nx = st * Math.cos(ph), ny = ct, nz = st * Math.sin(ph);
          put(p[0] + nx * r, p[1] + ny * r, p[2] + nz * r, nx, ny, nz, p[0], p[1], p[2], ga, (c / JS) * grooves, a * 0.1, m);
        }
      }
      grid(base, JR, JS);
    }
    /* the tube: a ring at each sample, framed by parallel transport */
    const base = v;
    let along = 0, nrm: V3 = [0, 0, 0];
    for (let k = 0; k < n; k++) {
      const o = k * 4, a = Math.max(0, k - 1) * 4, c = Math.min(n - 1, k + 1) * 4;
      const t = norm3(p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]);
      if (k === 0) nrm = perp3(t);
      else { const d = nrm[0] * t[0] + nrm[1] * t[1] + nrm[2] * t[2]; nrm = norm3(nrm[0] - t[0] * d, nrm[1] - t[1] * d, nrm[2] - t[2] * d); }
      const bin = cross3(t, nrm), r = p[o + 3];
      if (k > 0) along += Math.hypot(p[o] - p[o - 4], p[o + 1] - p[o - 3], p[o + 2] - p[o - 2]);
      /* the slope of the taper tips the normals a little toward the tip */
      const dr = k > 0 && k < n - 1 ? (p[c + 3] - p[a + 3]) / Math.max(1e-6, Math.hypot(p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2])) : 0;
      const g = ga + (gb - ga) * (k / (n - 1));
      for (let j = 0; j <= s; j++) {
        const ph = (j / s) * Math.PI * 2, cs = Math.cos(ph), sn = Math.sin(ph);
        const dx = nrm[0] * cs + bin[0] * sn, dy = nrm[1] * cs + bin[1] * sn, dz = nrm[2] * cs + bin[2] * sn;
        const nn = norm3(dx - t[0] * dr, dy - t[1] * dr, dz - t[2] * dr);
        put(p[o] + dx * r, p[o + 1] + dy * r, p[o + 2] + dz * r, nn[0], nn[1], nn[2], p[o], p[o + 1], p[o + 2], g, (j / s) * grooves, along / Math.max(0.02, p[3] * 6), m);
      }
    }
    grid(base, n - 1, s);
  });
  if (bake && lf) {
    for (let k = 0; k < bake.count; k++) {
      const o = k * INST_STRIDE, q = bake.inst, base = v, size = Math.hypot(q[o + 3], q[o + 4], q[o + 5]);
      for (let j = 0; j < lfN; j++) {
        const x = lf.v[j * 2], y = lf.v[j * 2 + 1], cup = (0.18 * y * y - 0.08 * x * x) * size;
        put(q[o] + q[o + 3] * x + q[o + 6] * y + q[o + 9] * cup, q[o + 1] + q[o + 4] * x + q[o + 7] * y + q[o + 10] * cup, q[o + 2] + q[o + 5] * x + q[o + 8] * y + q[o + 11] * cup,
          q[o + 9], q[o + 10], q[o + 11], q[o], q[o + 1], q[o + 2], q[o + 13], x, y, 2 + q[o + 12]);
      }
      for (let j = 0; j < lf.i.length; j++) tubeIndex[ix++] = base + lf.i[j];
    }
  }
  return { tube, tubeIndex, verts: v };
}
/* leaves as instances (INST_STRIDE): a few small leaves round each leaf of the model, turned every way but mostly
   facing out and up; their growth times multiplied by `k`, their size by `big` */
function leafInstances(model: TreeModel, density: number, cap: number, squeeze: number, big: number): { inst: Float32Array; count: number } {
  const rnd = rng(hashStr('leaves:' + (model.nodes[0] ? model.nodes[0].id : '')));
  const want = Math.min(cap, model.leaves.length * density), leaves = new Float32Array(want * INST_STRIDE);
  let lc = 0;
  for (let i = 0; i < model.leaves.length && lc < want; i++) {
    const lf = model.leaves[i];
    for (let k = 0; k < density && lc < want; k++) {
      const px = lf.pos[0] + (rnd() - 0.5) * 0.16, py = lf.pos[1] + (rnd() - 0.5) * 0.11, pz = lf.pos[2] + (rnd() - 0.5) * 0.16;
      const out = norm3(px * 0.6 + (rnd() - 0.5) * 1.4, 0.8 + rnd() * 0.6, pz * 0.6 + (rnd() - 0.5) * 1.4);
      const ax = perp3(out), ang = rnd() * Math.PI * 2, c = Math.cos(ang), s2 = Math.sin(ang), by = cross3(out, ax);
      const rx: V3 = [ax[0] * c + by[0] * s2, ax[1] * c + by[1] * s2, ax[2] * c + by[2] * s2], ry = cross3(out, rx);
      const sz = lf.size * (0.55 + rnd() * 0.4) * big;
      const o = lc * INST_STRIDE;
      leaves[o] = px; leaves[o + 1] = py; leaves[o + 2] = pz;
      leaves[o + 3] = rx[0] * sz; leaves[o + 4] = rx[1] * sz; leaves[o + 5] = rx[2] * sz;
      leaves[o + 6] = ry[0] * sz * 0.62; leaves[o + 7] = ry[1] * sz * 0.62; leaves[o + 8] = ry[2] * sz * 0.62;
      leaves[o + 9] = out[0]; leaves[o + 10] = out[1]; leaves[o + 11] = out[2];
      leaves[o + 12] = lf.side * 3 + Math.min(2, Math.floor((lf.shade + rnd() * 0.3) * 3) % 3);
      leaves[o + 13] = (0.8 + rnd() * 0.14) * squeeze;
      leaves[o + 14] = -1;
      lc++;
    }
  }
  return { inst: leaves, count: lc };
}
/* which limbs get a sphere at their foot: those that spring from another limb (not the trunk, not a root) and are
   thick enough for the join to show */
function joint(l: TreeModel['limbs'][number]): boolean { return (l.kind === 'limb' || l.kind === 'twig') && l.pts[3] > 0.006; }

/* ---------- small fixed meshes ---------- */
/** A unit sphere (position = normal), for buds. → [interleaved position 3, normal 3], indexes */
export function sphereMesh(rings: number, sides: number): { v: Float32Array; i: Uint16Array } {
  const v = new Float32Array((rings + 1) * (sides + 1) * 6), i = new Uint16Array(rings * sides * 6);
  let o = 0, k = 0;
  for (let a = 0; a <= rings; a++) for (let c = 0; c <= sides; c++) {
    const th = (a / rings) * Math.PI, ph = (c / sides) * Math.PI * 2, x = Math.sin(th) * Math.cos(ph), y = Math.cos(th), z = Math.sin(th) * Math.sin(ph);
    v[o++] = x; v[o++] = y; v[o++] = z; v[o++] = x; v[o++] = y; v[o++] = z;
  }
  for (let a = 0; a < rings; a++) for (let c = 0; c < sides; c++) {
    const p = a * (sides + 1) + c, q = p + sides + 1;
    i[k++] = p; i[k++] = q; i[k++] = p + 1; i[k++] = p + 1; i[k++] = q; i[k++] = q + 1;
  }
  return { v, i };
}
/** An oak leaf in its own plane (x along the leaf, y across it, z = 0), lobed down both sides, as a triangle fan
    from the midrib. → [x, y] pairs, indexes */
export function leafMesh(): { v: Float32Array; i: Uint16Array } {
  const pts: number[] = [-1, 0], lobes = 4;
  /* round one side from the stalk to the tip, then back down the other */
  for (let side = 1; side >= -1; side -= 2) {
    for (let k = 0; k <= lobes * 2; k++) {
      const t = side > 0 ? k / (lobes * 2) : 1 - k / (lobes * 2), x = -1 + 2 * t, w = Math.sin(Math.PI * Math.min(1, t * 1.05)) * (k % 2 ? 1 : 0.62);
      pts.push(x, side * w);
    }
  }
  const v = new Float32Array(pts), n = pts.length / 2, i: number[] = [];
  for (let k = 1; k < n - 1; k++) i.push(0, k, k + 1);
  return { v, i: new Uint16Array(i) };
}
/** An acorn about 1 tall, its foot at y = 0: the nut (material 0) and the scaly cap over its top (material 1), with a
    stalk. → [position 3, normal 3, material 1], indexes */
export function acornMesh(): { v: Float32Array; i: Uint16Array } {
  const v: number[] = [], i: number[] = [];
  const shell = (rings: number, sides: number, f: (a: number, c: number) => [number, number, number, number, number, number], m: number): void => {
    const base = v.length / 7;
    for (let a = 0; a <= rings; a++) for (let c = 0; c <= sides; c++) { const q = f(a / rings, c / sides); v.push(q[0], q[1], q[2], q[3], q[4], q[5], m); }
    for (let a = 0; a < rings; a++) for (let c = 0; c < sides; c++) { const p = base + a * (sides + 1) + c, q = p + sides + 1; i.push(p, q, p + 1, p + 1, q, q + 1); }
  };
  /* the nut: a long ellipsoid, a little pointed at the foot */
  shell(10, 14, (a, c) => {
    const th = (1 - a) * Math.PI, ph = c * Math.PI * 2, st = Math.sin(th), ct = Math.cos(th), pt = 1 + 0.18 * Math.max(0, -ct);
    const x = st * Math.cos(ph) * 0.31, y = 0.42 + ct * 0.42 * pt, z = st * Math.sin(ph) * 0.31;
    const n = norm3(x / 0.31, (ct * pt) / 0.42, z / 0.31);
    return [x, y, z, n[0], n[1], n[2]];
  }, 0);
  /* the cap: a shallow dome over the top third, a little wider than the nut */
  shell(5, 14, (a, c) => {
    const th = a * Math.PI * 0.55, ph = c * Math.PI * 2, st = Math.sin(th), ct = Math.cos(th);
    const x = st * Math.cos(ph) * 0.36, y = 0.66 + ct * 0.2, z = st * Math.sin(ph) * 0.36, n = norm3(x / 0.36, ct / 0.2, z / 0.36);
    return [x, y, z, n[0], n[1], n[2]];
  }, 1);
  /* the stalk */
  shell(1, 6, (a, c) => {
    const ph = c * Math.PI * 2, r = 0.04, y = 0.84 + a * 0.12;
    return [Math.cos(ph) * r + a * 0.03, y, Math.sin(ph) * r, Math.cos(ph), 0, Math.sin(ph)];
  }, 1);
  return { v: new Float32Array(v), i: new Uint16Array(i) };
}
/** The lawn: a disc with a little relief, fading at its rim, and a few hundred blades of grass round it.
    → disc [position 3, normal 3], indexes; blades [position 3, shade 1] as triangles */
export function groundMesh(radius: number, seed: number): { v: Float32Array; i: Uint32Array; blades: Float32Array } {
  const rings = 22, sides = 72, v = new Float32Array((rings + 1) * (sides + 1) * 6), i = new Uint32Array(rings * sides * 6), rnd = rng(seed);
  const h = (x: number, z: number): number => 0.012 * (Math.sin(x * 5.1 + 1.3) * Math.cos(z * 4.3) + 0.6 * Math.sin(x * 11.7 - z * 9.2));
  let o = 0, k = 0;
  for (let a = 0; a <= rings; a++) for (let c = 0; c <= sides; c++) {
    const r = (a / rings) * radius, ph = (c / sides) * Math.PI * 2, x = Math.cos(ph) * r, z = Math.sin(ph) * r, fall = 1 - (a / rings) ** 2;
    const y = h(x, z) * fall - 0.004, e = 0.01, n = norm3(-(h(x + e, z) - h(x - e, z)) * fall / (2 * e), 1, -(h(x, z + e) - h(x, z - e)) * fall / (2 * e));
    v[o++] = x; v[o++] = y; v[o++] = z; v[o++] = n[0]; v[o++] = n[1]; v[o++] = n[2];
  }
  for (let a = 0; a < rings; a++) for (let c = 0; c < sides; c++) { const p = a * (sides + 1) + c, q = p + sides + 1; i[k++] = p; i[k++] = q; i[k++] = p + 1; i[k++] = p + 1; i[k++] = q; i[k++] = q + 1; }
  /* grass: tufts of blades, most toward the rim, a few nearer the trunk */
  const tufts = 150, blades: number[] = [];
  for (let t = 0; t < tufts; t++) {
    const ph = rnd() * Math.PI * 2, r = radius * (0.35 + 0.6 * Math.sqrt(rnd())), cx = Math.cos(ph) * r, cz = Math.sin(ph) * r, n = 3 + Math.floor(rnd() * 4), shade = rnd();
    for (let b = 0; b < n; b++) {
      const bx = cx + (rnd() - 0.5) * 0.05, bz = cz + (rnd() - 0.5) * 0.05, ht = 0.035 + rnd() * 0.05, lean = (rnd() - 0.5) * 0.04, side = rnd() * Math.PI, w = 0.006;
      const ox = Math.cos(side) * w, oz = Math.sin(side) * w, by = h(bx, bz) * (1 - (r / radius) ** 2);
      blades.push(bx - ox, by, bz - oz, shade, bx + ox, by, bz + oz, shade, bx + lean, by + ht, bz + lean * 0.5, shade + 1);
    }
  }
  return { v, i, blades: new Float32Array(blades) };
}

/* ---------- matrices (column-major, as WebGL takes them) ---------- */
/** The camera of tree3d-shape.ts `project` as one matrix: turn, tilt, distance, then a perspective whose focal
    length and centre are in pixels. `yaw` 0 gives the view's own frame (the lawn and the acorns). */
export function cameraMatrix(cam: Camera, yaw: number, cw: number, ch: number, near: number, far: number, out: Float32Array): Float32Array {
  const c = Math.cos(yaw), s = Math.sin(yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  /* view: (x, y, z) → (x1, y2, zz) */
  const v = [c, -sp * s, -cp * s, 0, 0, cp, -sp, 0, s, sp * c, cp * c, 0, 0, -cp * cam.y0, sp * cam.y0 + cam.dist, 1];
  const A = (far + near) / (far - near), B = (-2 * far * near) / (far - near);
  const p = [(2 * cam.f) / cw, 0, 0, 0, 0, (2 * cam.f) / ch, 0, 0, (2 * cam.cx) / cw - 1, 1 - (2 * cam.cy) / ch, A, 1, 0, 0, B, 0];
  for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += p[k * 4 + row] * v[col * 4 + k];
    out[col * 4 + row] = sum;
  }
  return out;
}

/* ---------- the grove: small trees ---------- */
export interface GroveMesh {
  /** the template trees, one after another in one buffer (TUBE_STRIDE; bark, roots, and leaves as material 2 + colour) */
  tube: Float32Array;
  tubeIndex: Uint32Array;
  verts: number;
  /** each template's indexes (first, count) */
  parts: { first: number; count: number }[];
  /** the instances (GROVE_STRIDE), grouped by template, and where each template's group starts */
  inst: Float32Array;
  groups: { first: number; count: number }[];
  ms: number;
}
/** how a small tree's growth time (0 to 1 within the tree) stretches over the whole tree's growth */
export const GROVE_GROW = 0.22;
let templates: { chunks: { tube: Float32Array; tubeIndex: Uint32Array; verts: number }[]; squash: number[] } | null = null;
function growTemplates(variants: number): { chunks: { tube: Float32Array; tubeIndex: Uint32Array; verts: number }[]; squash: number[] } {
  const squash: number[] = [], chunks: { tube: Float32Array; tubeIndex: Uint32Array; verts: number }[] = [];
  for (let k = 0; k < variants; k++) {
    const ancestors: TreeAncestor[] = [];
    for (let n = 2; n < 32; n++) ancestors.push({ id: 'g' + n, name: '', years: '', ahn: n });
    const tm = buildTree({ root: { id: 'grove-template-' + k, name: '', years: '' }, ancestors, maxGen: 3 });
    const times = limbTimes(tm), bake = leafInstances(tm, 3, 600, 1, 2.6);
    chunks.push(sweep(tm, times, (r) => (r > 0.05 ? 7 : r > 0.02 ? 5 : 4), 4, 6, bake));
    squash.push(CROWN / Math.max(0.5, tm.bounds.rxz));
  }
  return { chunks, squash };
}
/** The small trees of a model's grove: a few template trees grown with the main tree's own rules (a full pedigree
    of three generations, fewer sides, leaves baked in), and an instance for each tree that stands in the grove.
    → null when there is no grove. */
export function buildGrove(model: TreeModel, variants = 4): GroveMesh | null {
  const g = model.grove;
  if (!g || !g.trees.length) return null;
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const parts: { first: number; count: number }[] = [];
  /* the templates are the same for everyone: grown once per visit */
  if (!templates || templates.chunks.length !== variants) templates = growTemplates(variants);
  const { chunks, squash } = templates;
  let verts = 0, idx = 0;
  chunks.forEach((c) => { verts += c.verts; idx += c.tubeIndex.length; });
  const tube = new Float32Array(verts * TUBE_STRIDE), tubeIndex = new Uint32Array(idx);
  let vb = 0, ib = 0;
  chunks.forEach((c) => {
    tube.set(c.tube.subarray(0, c.verts * TUBE_STRIDE), vb * TUBE_STRIDE);
    for (let i = 0; i < c.tubeIndex.length; i++) tubeIndex[ib + i] = c.tubeIndex[i] + vb;
    parts.push({ first: ib, count: c.tubeIndex.length });
    vb += c.verts; ib += c.tubeIndex.length;
  });
  const index = new Map<string, number>();
  model.nodes.forEach((n, i) => { if (n.kind === 'grove') index.set(n.id, i); });
  const sorted = g.trees.map((t) => ({ t, v: t.variant % variants })).sort((a, b) => a.v - b.v);
  const inst = new Float32Array(sorted.length * GROVE_STRIDE), groups = Array.from({ length: variants }, () => ({ first: 0, count: 0 }));
  sorted.forEach(({ t, v }, k) => {
    const o = k * GROVE_STRIDE;
    inst[o] = t.pos[0]; inst[o + 1] = t.pos[1]; inst[o + 2] = t.pos[2];
    inst[o + 3] = t.scale; inst[o + 4] = squash[v]; inst[o + 5] = t.turn; inst[o + 6] = t.partner ? 1 : 0;
    inst[o + 7] = g.families[t.family].grow + (t.partner ? 0.03 : 0); inst[o + 8] = index.get(t.id) ?? -1;
    if (!groups[v].count) groups[v].first = k;
    groups[v].count++;
  });
  return { tube, tubeIndex, verts, parts, inst, groups, ms: (typeof performance !== 'undefined' ? performance.now() : 0) - t0 };
}
