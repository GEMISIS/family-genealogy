/* The tree on Home: one person's ancestry grown as a three-dimensional tree on a 2D canvas.

   The starting person is the trunk. It forks into two great limbs, the father's and the mother's, and each
   limb forks again for that parent's parents, and so on: every fork is a couple, every twig tip an
   ancestor, and only confirmed ancestors are on it (views.ts walks the confirmed line). A line that stops
   ends in a bare twig; a parent not found or not confirmed leaves a short bare stub; a tip whose line goes
   on past what is drawn carries a cluster of leaves (the count is in its card). Below the ground, each root
   is a place the family comes from, named at its tip in gold; with none known, plain roots hold it up.

   Shape: each person owns a patch of the crown's dome (azimuth by cosine of the angle from the vertical, so
   equal shares are equal areas). A couple splits their child's patch in two, by azimuth and by height in
   turn, so the forks alternate planes and the crown fills a rounded volume; the father's half of the dome
   is one side of the tree, the mother's the other. Generations sit on nested shells, and each limb is a
   cubic curve that leaves along its parent limb and arrives bending a little upward. All jitter comes
   from a generator seeded with the person's id, so the tree is the same at every visit.

   Drawing: every limb is sampled once; a frame projects the samples (perspective, a slow turn about the
   vertical, a slight look down), sorts the pieces of limb, the leaves and the markers far to near, and fills
   each piece as a tapered outline with a lit edge, a shadowed edge and engraved bark lines on the thick
   ones. Farther pieces fade toward the ground colour. Names are written last, never overlapping: the trunk,
   then the root places, then the few people nearest the viewer.

   Like the globe and the canopy it knows nothing about the record (views.ts hands it people), runs its
   loop only while something moves, stops when the page is hidden or the canvas is off screen, and does
   not turn by itself under prefers-reduced-motion. The shape and the screen maths are in tree3d-shape.ts
   (no DOM; tested in tree3d.test.ts). */
import { TRUNK_HEIGHT as H, TRUNK_RADIUS as TR0, acornSeed, layAcorns, lawnReach, buildTree, chooseRoots, confirmedAncestors, genOf, regionMiddle, hashStr, hitTest, placeBoxes, project, rng, yawToFront } from './tree3d-shape.ts';
import { buildMesh } from './tree3d-mesh.ts';
import { createTreeGl } from './tree3d-gl.ts';
import type { GlAcorn, GlColours, TreeGl } from './tree3d-gl.ts';
import type { Box, V3, Camera, Projected, TreeDescendant, TreeModel, TreeNode, TreePlace } from './tree3d-shape.ts';
/* the page builds the model with this module's own copy, so one import gives it everything */
export { buildTree, chooseRoots, confirmedAncestors, genOf, regionMiddle };
export type { TreeDescendant, TreeModel, TreeNode, TreePlace };

const TAU = Math.PI * 2;

/* ---------- the drawing on a page ---------- */
export interface Tree3dOptions {
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  model: TreeModel;
  reduced?: () => boolean;
  /** someone was tapped or clicked */
  onPick?: (id: string) => void;
  /** the person under the pointer or in focus changed (null: no one): the page shows their card */
  onHover?: (n: TreeNode | null, at: { x: number; y: number } | null) => void;
  /** where the person pointed at or in focus stands now, each frame the tree moves */
  onTrack?: (at: { x: number; y: number }) => void;
  /** how much of the top of the stage the page keeps (its caption, px): the tree starts below it and no name goes into it */
  reserveTop?: () => number;
  /** draw in 2D even where WebGL2 is there (tests) */
  noGl?: boolean;
}
export interface Tree3d {
  /** turn the tree to bring this person forward and mark them (null: let it go) */
  focus(id: string | null): void;
  /** stop or restart the slow turn; → whether it is turning now */
  setTurning(on: boolean): boolean;
  turning(): boolean;
  /** frames drawn, the average time a frame's drawing took (ms), which renderer draws, and how long the 3D mesh took to build (ms) */
  stats(): { frames: number; ms: number; running: boolean; renderer: 'webgl2' | '2d'; meshMs: number; growing: boolean };
  destroy(): void;
}
interface Palette { bg0: string; bg1: string; bg: number[]; bark: number[]; hi: number[]; dark: number[]; soil: number[]; leaf: number[][][]; side: number[][]; gold: number[]; nut: number[]; ink: string; goldInk: string; halo: string; muted: string; glow: string; dark2: boolean }
function hex(h: string): number[] { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function palette(dark: boolean): Palette {
  return dark
    ? { dark2: true, bg0: '#18231c', bg1: '#0b100d', bg: hex('#111813'), bark: hex('#7a6650'), hi: hex('#c9b593'), dark: hex('#2a221a'), soil: hex('#2a2219'), side: [hex('#7cc096'), hex('#e59062')], gold: hex('#d9b657'),
      leaf: [[hex('#4f8a5e'), hex('#7cc096'), hex('#a7cf7a')], [hex('#b8562a'), hex('#e59062'), hex('#e8b45a')]], nut: hex('#9a7346'), ink: '#f1ebdc', goldInk: '#e2c26a', halo: 'rgba(11,16,13,.86)', muted: '#b9c2b4', glow: 'rgba(217,182,87,.10)' }
    : { dark2: false, bg0: '#f1f3ea', bg1: '#d9e1d0', bg: hex('#e3e9dc'), bark: hex('#5a4632'), hi: hex('#a08660'), dark: hex('#2a1f15'), soil: hex('#a8957a'), side: [hex('#2c6a45'), hex('#ad4f24')], gold: hex('#94741c'),
      leaf: [[hex('#2c6a45'), hex('#4f8a4a'), hex('#7a9c3a')], [hex('#ad4f24'), hex('#c8702e'), hex('#c99a2e')]], nut: hex('#8a5f30'), ink: '#1d2820', goldInk: '#6b5210', halo: 'rgba(241,243,234,.9)', muted: '#4d5a50', glow: 'rgba(148,116,28,.10)' };
}
const STEPS = 16;
function mix(a: number[], b: number[], t: number, alpha = 1): string { return 'rgba(' + Math.round(a[0] + (b[0] - a[0]) * t) + ',' + Math.round(a[1] + (b[1] - a[1]) * t) + ',' + Math.round(a[2] + (b[2] - a[2]) * t) + ',' + alpha + ')'; }
/* a colour faded toward the ground in STEPS steps, as strings made once */
function ramp(c: number[], bg: number[], k: number, alpha = 1): string[] { const out: string[] = []; for (let i = 0; i < STEPS; i++) out.push(mix(c, bg, (k * i) / (STEPS - 1), alpha)); return out; }

/** Draws the model on the canvas and wires the pointer. */
export function createTree3d(o: Tree3dOptions): Tree3d {
  const { stage, canvas, model } = o, reduced = o.reduced || (() => false);
  const cx2 = canvas.getContext('2d');
  if (!cx2) throw new Error('no 2d context');
  const ctx: CanvasRenderingContext2D = cx2;
  /* flat arrays: every sample of every limb, and a piece of limb (a few samples) as the unit that is sorted */
  const W: number[] = [], limbAt: number[] = [], pieces: { l: number; i0: number; i1: number; z: number }[] = [];
  model.limbs.forEach((l, li) => {
    const at = W.length / 4, n = l.pts.length / 4;
    limbAt.push(at); W.push(...l.pts);
    /* whole limbs: limbs are short, and one outline has no seams; the trunk in two, as the limbs in front of it cross it */
    const step = l.kind === 'trunk' ? Math.ceil((n - 1) / 2) : n - 1;
    for (let i = 0; i < n - 1; i += step) pieces.push({ l: li, i0: at + i, i1: at + Math.min(n - 1, i + step), z: 0 });
  });
  const P = new Float32Array(W.length); /* projected: x, y, depth, px per unit */
  const nodeP: Projected[] = model.nodes.map(() => ({ x: 0, y: 0, z: 0, s: 0 })), leafP: Projected[] = model.leaves.map(() => ({ x: 0, y: 0, z: 0, s: 0 }));
  type Item = { t: 0 | 1 | 2; i: number; z: number };
  const items: Item[] = [];
  pieces.forEach((_, i) => { items.push({ t: 0, i, z: 0 }); }); model.leaves.forEach((_, i) => { items.push({ t: 1, i, z: 0 }); }); model.nodes.forEach((_, i) => { items.push({ t: 2, i, z: 0 }); });
  const labelA = new Float32Array(model.nodes.length);
  const b = model.bounds, size = Math.max(b.rxz, (b.ymax - b.ymin) / 2), y0 = (b.ymin + b.ymax) / 2;
  const rand = rng(hashStr(model.nodes.length ? model.nodes[0].id : 'tree'));
  const motes = Array.from({ length: 22 }, () => ({ x: (rand() - 0.5) * 2 * b.rxz, y: b.ymin * 0.2 + rand() * (b.ymax - b.ymin * 0.2), z: (rand() - 0.5) * 2 * b.rxz, ph: rand() * TAU, sp: 0.4 + rand() * 0.8 }));
  const cam: Camera = { yaw: rand() * TAU, pitch: 0.2, dist: size * 3.4, f: 1, cx: 0, cy: 0, y0 };
  let pal = palette(isDark()), cw = 0, ch = 0, dpr = 1, zoom = 1, raf = 0, last = 0, dead = false, onScreen = true;
  let turning = !reduced(), hovering = false, cruise = false, idleUntil = 0, spin = 0, yawT: number | null = null, focusId: string | null = null, hoverIdx = -1, frames = 0, msSum = 0, msN = 0;
  /* the 3D renderer (tree3d-gl.ts) while there is WebGL2, else the 2D drawing below; the growth from the ground up */
  let gl3: TreeGl | null = null, mode: 'webgl2' | '2d' = '2d', meshMs = 0, growT = 1, growMs = 1800, nodeGrow: Float32Array | null = null, backEl: HTMLCanvasElement | null = null, backKey = '';
  let C: { bark: string[]; hi: string[]; dark: string[]; root: string[]; rootHi: string[]; side: string[][]; gold: string[]; leaf: string[][][] } = colours();
  function isDark(): boolean { const bg = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim(); return /^#/.test(bg) ? hex(bg.length === 4 ? '#' + bg[1] + bg[1] + bg[2] + bg[2] + bg[3] + bg[3] : bg).reduce((s, v) => s + v, 0) < 380 : false; }
  function colours(): typeof C {
    return { bark: ramp(pal.bark, pal.bg, 0.5), hi: ramp(pal.hi, pal.bg, 0.6, 0.5), dark: ramp(pal.dark, pal.bg, 0.5, 0.5), root: ramp(pal.bark, pal.soil, 0.75, 0.8), rootHi: ramp(pal.hi, pal.soil, 0.8, 0.3),
      side: pal.side.map((s) => ramp(s, pal.bg, 0.55)), gold: ramp(pal.gold, pal.bg, 0.5), leaf: pal.leaf.map((set) => set.map((c) => ramp(c, pal.bg, 0.6, 0.92))) };
  }
  function fog(z: number): number { const t0 = Math.max(0, (z - (cam.dist - size)) / (2 * size)), t = Math.pow(t0, 1.5); return Math.max(0, Math.min(STEPS - 1, Math.round(t * (STEPS - 1)))); }

  let ext: { key: string; x0: number; x1: number; y0: number; y1: number } | null = null;
  function extents(): { x0: number; x1: number; y0: number; y1: number } {
    const key = cam.pitch.toFixed(3);
    if (ext && ext.key === key) return ext;
    const c: Camera = { yaw: 0, pitch: cam.pitch, dist: cam.dist, f: 1, cx: 0, cy: 0, y0: cam.y0 }, pp: Projected = { x: 0, y: 0, z: 0, s: 0 };
    let x0 = 0, x1 = 0, y0 = 0, y1 = 0;
    for (let k = 0; k < 8; k++) {
      c.yaw = (k * TAU) / 8;
      for (let i = 0; i < W.length; i += 8) { project([W[i], W[i + 1], W[i + 2]], c, pp); x0 = Math.min(x0, pp.x); x1 = Math.max(x1, pp.x); y0 = Math.min(y0, pp.y); y1 = Math.max(y1, pp.y); }
      for (let i = 0; i < model.nodes.length; i++) { project(lawnAt(i), c, pp); x0 = Math.min(x0, pp.x); x1 = Math.max(x1, pp.x); y0 = Math.min(y0, pp.y); y1 = Math.max(y1, pp.y); }
      for (const l of model.leaves) { project(l.pos, c, pp); x0 = Math.min(x0, pp.x); x1 = Math.max(x1, pp.x); y0 = Math.min(y0, pp.y); y1 = Math.max(y1, pp.y); }
    }
    ext = { key, x0, x1, y0, y1 };
    return ext;
  }
  function keepTop(): number { const t = o.reserveTop ? o.reserveTop() : 0; return t > 0 ? Math.min(ch * 0.25, t + 6) : Math.min(104, ch * (cw < 520 ? 0.13 : 0.16)); }
  /* the acorns' places for the stage's width: spread further round on a wide stage, kept to the front (in two rows
     past four children) on a narrow one */
  let lawnWide: boolean | null = null, lawn = new Map<string, V3>();
  const selfId = (model.nodes.find((n) => n.kind === 'self') || { id: '' }).id;
  function lawnAt(i: number): V3 { const n = model.nodes[i]; return lawn.get(n.id) || n.pos; }
  function layLawn(): void {
    const wide = cw >= 600;
    if (wide === lawnWide) return;
    lawnWide = wide;
    const acorns = model.nodes.filter((n) => n.kind === 'acorn');
    lawn = layAcorns(acorns.filter((n) => n.gen === -1), acorns.filter((n) => n.gen === -2 && n.via).map((n) => ({ id: n.id, via: n.via! })), wide, acornSeed(selfId), lawnReach(b.rxz));
  }
  function fit(): void {
    const r = stage.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    cw = Math.max(1, Math.round(r.width)); ch = Math.max(1, Math.round(r.height));
    canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
    canvas.style.width = cw + 'px'; canvas.style.height = ch + 'px';
    if (gl3) gl3.resize(cw, ch, dpr);
    if (backEl) { backEl.width = Math.round(cw * dpr); backEl.height = Math.round(ch * dpr); backKey = ''; }
    const wasWide = lawnWide;
    layLawn();
    if (gl3 && wasWide !== lawnWide) pushAcorns();
    const top = keepTop(), bottom = model.nodes.some((n) => n.kind === 'place') ? 40 : 12;
    /* the tree as seen from eight turns, at the scale of one: what must fit (the widest turn may be wider than any one view) */
    const e = extents(), sw = (cw * (cw < 520 ? 1.08 : 0.96)) / (e.x1 - e.x0), sh = (ch - top - bottom) / (e.y1 - e.y0);
    cam.f = Math.max(1, Math.min(sw, sh) * zoom); cam.cx = cw / 2; cam.cy = top + (ch - top - bottom) / 2 - ((e.y0 + e.y1) / 2) * cam.f;
    draw();
  }
  function step(dt: number): boolean {
    let moving = false;
    cruise = false;
    if (growT < 1) { growT = reduced() ? 1 : Math.min(1, growT + dt / growMs); moving = true; if (growT >= 1) stage.dataset.grown = '1'; }
    if (yawT !== null) {
      const d = Math.atan2(Math.sin(yawT - cam.yaw), Math.cos(yawT - cam.yaw));
      if (reduced() || Math.abs(d) < 0.002) { cam.yaw = yawT; yawT = null; } else { cam.yaw += d * (1 - Math.exp(-dt / 260)); moving = true; }
    } else if (Math.abs(spin) > 0.02 && !reduced()) { cam.yaw += spin * dt / 1000; spin *= Math.exp(-dt / 700); moving = true; }
    /* it turns slowly by itself: not while a mouse rests on it, and never again once the person has turned it themselves */
    else if (turning && !hovering && !focusId && performance.now() > idleUntil) { cam.yaw += 0.1 * dt / 1000; moving = true; cruise = true; }
    return moving;
  }
  function frame(t: number): void {
    raf = 0;
    if (dead) return;
    /* the slow turn alone needs no more than about 30 frames a second: the others are skipped (battery) */
    if (cruise && growT >= 1 && last && t - last < 30 && onScreen && !document.hidden) { raf = requestAnimationFrame(frame); return; }
    const dt = last ? Math.min(64, t - last) : 16;
    const moved = step(dt);
    const fading = draw(dt);
    last = t;
    if ((moved || fading) && onScreen && !document.hidden) raf = requestAnimationFrame(frame); else last = 0;
  }
  function wake(): void { if (!raf && !dead && onScreen && !document.hidden) raf = requestAnimationFrame(frame); }

  /* ---- one frame ---- */
  const sx = (i: number): number => P[i * 4], sy = (i: number): number => P[i * 4 + 1];
  function draw(dt = 0): boolean {
    if (cw < 40 || ch < 40) return false; /* not laid out (or hidden): nothing to draw yet */
    const t0 = performance.now();
    /* the acorns lie on the lawn in the view's own frame: projected without the turn */
    still.pitch = cam.pitch; still.dist = cam.dist; still.f = cam.f; still.cx = cam.cx; still.cy = cam.cy; still.y0 = cam.y0;
    model.nodes.forEach((n, i) => { project(n.kind === 'acorn' ? lawnAt(i) : n.pos, n.kind === 'acorn' ? still : cam, nodeP[i]); });
    if (mode === 'webgl2' && gl3) {
      /* in 3D the picture is WebGL's; this canvas keeps only the names, over it; the sky and the soil are a layer under both */
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, cw, ch);
      layers();
      if (backEl && backKey !== layerKey) { const g = backEl.getContext('2d'); if (g && back) { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, backEl.width, backEl.height); g.drawImage(back, 0, 0, backEl.width, backEl.height); } backKey = layerKey; }
      gl3.render({ cam, grow: growU(), highlight: hiIdx() });
      return finish(dt, t0);
    }
    const pp: Projected = { x: 0, y: 0, z: 0, s: 0 };
    for (let i = 0, n = W.length / 4; i < n; i++) { project([W[i * 4], W[i * 4 + 1], W[i * 4 + 2]], cam, pp); P[i * 4] = pp.x; P[i * 4 + 1] = pp.y; P[i * 4 + 2] = pp.z; P[i * 4 + 3] = pp.s; }
    model.leaves.forEach((l, i) => { project(l.pos, cam, leafP[i]); });
    for (const it of items) it.z = it.t === 0 ? (P[pieces[it.i].i0 * 4 + 2] + P[pieces[it.i].i1 * 4 + 2]) / 2 : it.t === 1 ? leafP[it.i].z : nodeP[it.i].z - size * (model.nodes[it.i].kind === 'acorn' ? 0.01 : 0.22); /* a marker sits on its fork: drawn over the limbs that meet there (an acorn lies on the ground: its own depth) */
    items.sort((a, c) => c.z - a.z);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    background();
    /* under the ground first (roots), then the ground's rim, then all that stands above it */
    for (const it of items) if (it.t === 0 && model.limbs[pieces[it.i].l].kind === 'root') piece(it.i);
    ground();
    for (const it of items) {
      if (it.t === 0) { if (model.limbs[pieces[it.i].l].kind !== 'root') piece(it.i); }
      else if (it.t === 1) leaf(it.i);
      else marker(it.i);
    }
    return finish(dt, t0);
  }
  function finish(dt: number, t0: number): boolean {
    const fading = labels(dt);
    const hi = hiIdx();
    if (hi >= 0 && o.onTrack) o.onTrack({ x: nodeP[hi].x, y: nodeP[hi].y - markR(hi) });
    const ms = performance.now() - t0;
    frames++; msSum += ms; msN++;
    return fading;
  }
  const still: Camera = { ...cam, yaw: 0 };
  function hiIdx(): number { return hoverIdx >= 0 ? hoverIdx : focusId ? model.nodes.findIndex((n) => n.id === focusId) : -1; }
  /* the growth as the shaders take it: fast at first, slowing as the leaves unfurl, and a little past 1 so the last leaf is out */
  function growU(): number { return (1 - Math.pow(1 - growT, 2.4)) * 1.06; }
  /* has this person (or place, or acorn) appeared yet? */
  function grown(i: number): boolean { return !nodeGrow || nodeGrow[i] + 0.03 <= growU(); }
  /* ---- the 3D renderer ---- */
  function rgb(c: number[], k = 1): number[] { return [c[0] / 255 * k, c[1] / 255 * k, c[2] / 255 * k]; }
  function blend(a: number[], b2: number[], t: number): number[] { return [a[0] + (b2[0] - a[0]) * t, a[1] + (b2[1] - a[1]) * t, a[2] + (b2[2] - a[2]) * t]; }
  function glColours(): GlColours {
    const d = pal.dark2;
    return {
      bark: rgb(pal.bark, d ? 1.05 : 1.25), barkDark: rgb(blend(pal.bark, pal.dark, 0.7)), soil: rgb(blend(pal.soil, pal.bg, 0.3)),
      grass: rgb(blend(pal.leaf[0][1], pal.bg, d ? 0.35 : 0.3), d ? 0.8 : 1.0), grassDark: rgb(blend(pal.leaf[0][0], pal.bg, 0.2), d ? 0.7 : 0.9),
      side: [rgb(pal.side[0]), rgb(pal.side[1]), rgb(pal.gold)], gold: rgb(pal.gold), leaf: pal.leaf[0].concat(pal.leaf[1]).map((c) => rgb(c)),
      nut: rgb(pal.nut, 1.1), cap: rgb(blend(pal.bark, pal.dark, 0.4)), fog: rgb(pal.bg), dark: d,
      sky: d ? [0.42, 0.48, 0.44] : [0.92, 0.95, 0.9], light: d ? [0.95, 0.9, 0.78] : [1.08, 1.02, 0.9],
    };
  }
  /* the acorns for the 3D renderer: lying tipped on the lawn, each turned its own way (seeded), dropping in turn */
  function pushAcorns(): void {
    if (!gl3) return;
    const list: GlAcorn[] = [];
    let k = 0;
    model.nodes.forEach((n, i) => {
      if (n.kind !== 'acorn') return;
      const h = hashStr(n.id), size = n.gen === -1 ? 0.16 : 0.11, tilt = ((h % 2) ? 1 : -1) * (1.05 + ((h >> 3) % 30) / 100), turn = ((h >> 8) % 628) / 100;
      const at = lawnAt(i), grow = Math.min(0.97, 0.86 + 0.015 * k++);
      if (nodeGrow) nodeGrow[i] = grow;
      list.push({ pos: [at[0], 0.29 * size * Math.abs(Math.sin(tilt)), at[2]], size, tilt, turn, grow, node: i });
    });
    gl3.setAcorns(list);
  }
  function startGl(): void {
    if (o.noGl || typeof WebGL2RenderingContext === 'undefined') return;
    try {
      const phone = cw < 600, mesh = buildMesh(model, { leafCap: phone ? 3000 : 7000, leafDensity: 6 });
      meshMs = mesh.ms; stage.dataset.meshMs = mesh.ms.toFixed(1);
      const g = createTreeGl({
        stage, over: canvas, mesh, lawn: b.rxz * 1.08, bounds: b, shadow: phone ? 1024 : 2048, seed: hashStr(selfId + ':lawn'),
        onLost: () => { mode = '2d'; stage.dataset.renderer = mode; if (!raf) draw(); },
        onRestored: () => { mode = 'webgl2'; stage.dataset.renderer = mode; if (gl3) { gl3.resize(cw, ch, dpr); gl3.setColours(glColours()); } pushAcorns(); if (!raf) draw(); },
      });
      if (!g) return;
      gl3 = g; mode = 'webgl2'; nodeGrow = mesh.nodeGrow;
      gl3.resize(cw, ch, dpr); gl3.setColours(glColours()); pushAcorns();
      backEl = document.createElement('canvas'); backEl.className = 't3-back'; backEl.setAttribute('aria-hidden', 'true'); backEl.style.pointerEvents = 'none';
      backEl.width = Math.round(cw * dpr); backEl.height = Math.round(ch * dpr);
      stage.insertBefore(backEl, stage.querySelector('.t3-gl'));
      /* it grows from the ground when Home opens; again in the same visit, more quickly; never under reduced motion */
      let again = false;
      try { again = sessionStorage.getItem('fh-t3-grown') === '1'; sessionStorage.setItem('fh-t3-grown', '1'); } catch (_) { /* first time, then */ }
      growMs = again ? 900 : 1800; growT = reduced() ? 1 : 0;
      if (growT >= 1) stage.dataset.grown = '1';
    } catch (e) {
      /* a shader the device will not compile, or the like: the 2D drawing stands */
      if (gl3) gl3.destroy();
      gl3 = null; mode = '2d'; nodeGrow = null; growT = 1;
    }
    stage.dataset.renderer = mode;
  }
  /* what does not change as the tree turns (the sky, the glow, the soil and the ground with its grass) is painted
     once into two layers, again only when the size, the zoom, the tilt or the theme changes */
  let layerKey = '', back: HTMLCanvasElement | null = null, front: HTMLCanvasElement | null = null;
  function layer(paint: (g: CanvasRenderingContext2D) => void): HTMLCanvasElement {
    const el = document.createElement('canvas'); el.width = Math.round(cw * dpr); el.height = Math.round(ch * dpr);
    const g = el.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0); paint(g); return el;
  }
  function layers(): void {
    const key = [cw, ch, dpr, cam.f, cam.pitch.toFixed(3), pal.dark2].join();
    if (key === layerKey && back && front) return;
    layerKey = key;
    const c = project([0, 0, 0], cam), rx = Math.max(4, c.s * b.rxz * 1.08), ry = Math.max(3, rx * Math.sin(cam.pitch)), deep = project([0, b.ymin - 0.1, 0], cam).y - c.y;
    back = layer((g) => {
      const sky = g.createRadialGradient(cw / 2, ch * 0.4, 0, cw / 2, ch * 0.5, Math.max(cw, ch) * 0.75);
      sky.addColorStop(0, pal.bg0); sky.addColorStop(1, pal.bg1);
      g.fillStyle = sky; g.fillRect(0, 0, cw, ch);
      const top = project([0, H + 0.5, 0], cam), glow = g.createRadialGradient(top.x, top.y, 0, top.x, top.y, Math.max(1, top.s * size * 1.05));
      glow.addColorStop(0, pal.glow); glow.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = glow; g.fillRect(0, 0, cw, ch);
      /* the soil, cut through like the bank in an engraving: a soft bowl under the ground, darkest near the trunk */
      g.save();
      g.translate(c.x, c.y + deep * 0.3); g.scale(1, Math.max(0.2, (deep * 0.95) / rx));
      const soil = g.createRadialGradient(0, 0, 0, 0, 0, rx * 1.1);
      soil.addColorStop(0, mix(pal.soil, pal.bg, 0.05, pal.dark2 ? 0.75 : 0.5)); soil.addColorStop(0.55, mix(pal.soil, pal.bg, 0.25, pal.dark2 ? 0.5 : 0.32)); soil.addColorStop(1, mix(pal.soil, pal.bg, 0.6, 0));
      g.fillStyle = soil; g.beginPath(); g.arc(0, 0, rx * 1.1, 0, TAU); g.fill();
      g.restore();
      /* pebbles and fine rootlets in the soil */
      const rr = rng(hashStr('soil' + model.nodes.length));
      for (let i = 0; i < 14; i++) {
        const a = rr() * Math.PI, d = Math.sqrt(rr()), x = c.x + Math.cos(a) * rx * 0.95 * d, y = c.y + Math.sin(a) * deep * d + 4;
        g.fillStyle = mix(pal.soil, pal.hi, 0.35 + rr() * 0.3, pal.dark2 ? 0.35 : 0.45); g.beginPath(); g.ellipse(x, y, 1.5 + rr() * 2.5, 1 + rr() * 1.5, rr() * 3, 0, TAU); g.fill();
      }
    });
    front = layer((g) => {
      /* the ground's top, a thin disc; then grass in tufts along its near rim and a few on its far side */
      g.save(); g.translate(c.x, c.y); g.scale(1, ry / rx);
      const disc = g.createRadialGradient(0, 0, 0, 0, 0, rx);
      disc.addColorStop(0, mix(pal.soil, pal.bg, 0.15, pal.dark2 ? 0.7 : 0.5)); disc.addColorStop(0.75, mix(pal.leaf[0][0], pal.bg, 0.55, 0.35)); disc.addColorStop(1, mix(pal.leaf[0][0], pal.bg, 0.8, 0));
      g.fillStyle = disc; g.beginPath(); g.arc(0, 0, rx, 0, TAU); g.fill(); g.restore();
      const rr = rng(hashStr('grass' + model.nodes.length));
      g.lineCap = 'round';
      for (let i = 0; i < 46; i++) {
        const near = i < 34, a = near ? rr() * Math.PI : Math.PI + rr() * Math.PI, d = 0.55 + rr() * 0.45;
        const x = c.x + Math.cos(a) * rx * d, y = c.y + Math.sin(a) * ry * d, blades = 3 + Math.floor(rr() * 4), hgt = (near ? 7 : 4.5) * (0.7 + rr() * 0.8);
        g.strokeStyle = mix(pal.leaf[0][Math.floor(rr() * 3)], pal.bg, near ? 0.25 : 0.55, near ? 0.75 : 0.45); g.lineWidth = near ? 1.1 : 0.8;
        g.beginPath();
        for (let k = 0; k < blades; k++) { const lean = (k - blades / 2) * 1.6 + (rr() - 0.5) * 2, h2 = hgt * (0.6 + rr() * 0.5); g.moveTo(x + k * 1.2, y); g.quadraticCurveTo(x + k * 1.2 + lean * 0.3, y - h2 * 0.6, x + k * 1.2 + lean, y - h2); }
        g.stroke();
      }
    });
  }
  function background(): void {
    layers();
    ctx.drawImage(back!, 0, 0, cw, ch);
    /* motes: a few slow glints in the crown */
    const now = performance.now() / 1000, pm: Projected = { x: 0, y: 0, z: 0, s: 0 };
    for (const m of motes) {
      project([m.x, m.y + Math.sin(now * m.sp * 0.3 + m.ph) * 0.03, m.z], cam, pm);
      const a = (0.22 + 0.22 * Math.sin(now * m.sp + m.ph)) * (pal.dark2 ? 1 : 0.55);
      ctx.fillStyle = mix(pal.gold, pal.bg, 0.15, Math.max(0, a)); ctx.beginPath(); ctx.arc(pm.x, pm.y, Math.max(0.9, pm.s * 0.0065), 0, TAU); ctx.fill();
    }
  }
  function ground(): void { layers(); ctx.drawImage(front!, 0, 0, cw, ch); }
  function piece(k: number): void {
    const pc = pieces[k], limb = model.limbs[pc.l], at = limbAt[pc.l], end = at + limb.pts.length / 4 - 1, isRoot = limb.kind === 'root';
    const f = fog((P[pc.i0 * 4 + 2] + P[pc.i1 * 4 + 2]) / 2);
    const w = (i: number): number => Math.max(0.45, W[i * 4 + 3] * P[i * 4 + 3]);
    let wmax = 0;
    for (let i = pc.i0; i <= pc.i1; i++) wmax = Math.max(wmax, w(i));
    if (wmax < 1.1) {
      ctx.strokeStyle = isRoot ? C.root[f] : C.bark[f]; ctx.lineWidth = Math.max(0.8, wmax * 2); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(sx(pc.i0), sy(pc.i0)); for (let i = pc.i0 + 1; i <= pc.i1; i++) ctx.lineTo(sx(i), sy(i)); ctx.stroke();
      return;
    }
    /* the normal at each sample (from its neighbours along the whole limb, so pieces meet), and the side toward the light */
    const nx: number[] = [], ny: number[] = [];
    for (let i = pc.i0; i <= pc.i1; i++) {
      const a = Math.max(at, i - 1), c = Math.min(end, i + 1), tx = sx(c) - sx(a), ty = sy(c) - sy(a), l = Math.hypot(tx, ty) || 1;
      nx.push(-ty / l); ny.push(tx / l);
    }
    ctx.fillStyle = isRoot ? C.root[f] : C.bark[f];
    ctx.beginPath();
    for (let i = pc.i0, j = 0; i <= pc.i1; i++, j++) { const r = w(i); if (j === 0) ctx.moveTo(sx(i) + nx[j] * r, sy(i) + ny[j] * r); else ctx.lineTo(sx(i) + nx[j] * r, sy(i) + ny[j] * r); }
    for (let i = pc.i1, j = pc.i1 - pc.i0; i >= pc.i0; i--, j--) { const r = w(i); ctx.lineTo(sx(i) - nx[j] * r, sy(i) - ny[j] * r); }
    ctx.closePath(); ctx.fill();
    /* round joints, so the pieces and the forks meet without a seam */
    ctx.beginPath(); ctx.arc(sx(pc.i1), sy(pc.i1), w(pc.i1), 0, TAU);
    if (pc.i0 === at) { if (limb.kind === 'trunk') ctx.ellipse(sx(pc.i0), sy(pc.i0), w(pc.i0), w(pc.i0) * Math.sin(cam.pitch), 0, 0, TAU); else if (!isRoot) ctx.arc(sx(pc.i0), sy(pc.i0), w(pc.i0), 0, TAU); }
    ctx.fill();
    /* light from the upper left: a lit edge and a shadowed one */
    const edge = (sign: number, k2: number, width: number, colour: string): void => {
      ctx.strokeStyle = colour; ctx.lineWidth = Math.max(0.6, width); ctx.lineCap = 'round'; ctx.beginPath();
      for (let i = pc.i0, j = 0; i <= pc.i1; i++, j++) {
        const lit = nx[j] * -0.55 + ny[j] * -0.83 >= 0 ? 1 : -1, r = w(i) * k2 * sign * lit, x = sx(i) + nx[j] * r, y = sy(i) + ny[j] * r;
        if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };
    edge(1, 0.5, Math.min(wmax * 0.4, 1.5 + wmax * 0.16), isRoot ? C.rootHi[f] : C.hi[f]);
    if (!isRoot) edge(-1, 0.72, Math.min(wmax * 0.34, 1.5 + wmax * 0.2), C.dark[f]);
    /* bark: engraved lines along the thick limbs */
    if (wmax > 3.2 && !isRoot) {
      ctx.strokeStyle = C.dark[f]; ctx.lineWidth = Math.max(0.6, wmax * 0.07);
      const lines = wmax > 14 ? 7 : wmax > 8 ? 5 : 3;
      ctx.beginPath();
      for (let q = 0; q < lines; q++) {
        const off = -0.7 + (1.4 * (q + 0.5)) / lines;
        for (let i = pc.i0, j = 0; i <= pc.i1; i++, j++) {
          const r = w(i) * (off + 0.05 * Math.sin((i - at) * 0.9 + limb.seed + q * 2.1)), x = sx(i) + nx[j] * r, y = sy(i) + ny[j] * r;
          if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  function leaf(i: number): void {
    const l = model.leaves[i], p = leafP[i], f = fog(p.z), s = Math.max(1.6, l.size * p.s), c = C.leaf[l.side][Math.min(2, Math.floor(l.shade * 3))][f];
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(l.rot + cam.yaw * 0.3); ctx.fillStyle = c; ctx.beginPath();
    if (s < 4) ctx.ellipse(0, 0, s, s * 0.55, 0, 0, TAU);
    else {
      /* an oak leaf: lobes down both sides */
      ctx.moveTo(-s, 0);
      for (let k = 0; k < 3; k++) { const x0 = -s + (k * 2 * s) / 3, x1 = x0 + (2 * s) / 3; ctx.quadraticCurveTo((x0 + x1) / 2, -s * (0.62 - k * 0.06), x1, -s * 0.12); }
      for (let k = 2; k >= 0; k--) { const x1 = -s + (k * 2 * s) / 3, x0 = x1 + (2 * s) / 3; ctx.quadraticCurveTo((x0 + x1) / 2, s * (0.62 - k * 0.06), x1, s * 0.12); }
    }
    ctx.fill(); ctx.restore();
  }
  function markR(i: number): number { const n = model.nodes[i], s = nodeP[i].s; return n.kind === 'acorn' ? acornSize(i) * 0.75 : n.kind === 'self' ? Math.max(8, s * TR0 * 1.2) : Math.max(2.4, Math.min(7, s * (n.gen <= 2 ? 0.04 : n.gen <= 4 ? 0.03 : 0.022))); }
  /* an acorn, about as tall as this many px: a child's larger than a grandchild's */
  function acornSize(i: number): number { const n = model.nodes[i]; return Math.max(n.gen === -1 ? 15 : 10, Math.min(n.gen === -1 ? 30 : 20, nodeP[i].s * (n.gen === -1 ? 0.13 : 0.085))); }
  /* nut and cap, in the bark's browns, lying a little tipped (seeded by the person, turning with the tree), the cap's rim in gold */
  function acorn(i: number, on: boolean): void {
    const p = nodeP[i], f = fog(p.z), h = acornSize(i), w = h * 0.62, tilt = ((hashStr(model.nodes[i].id) % 100) / 100 - 0.5) * 1.4;
    ctx.save(); ctx.translate(p.x, p.y - h * 0.35); ctx.rotate(tilt);
    /* a soft shadow on the grass */
    ctx.fillStyle = mix(pal.dark, pal.bg, 0.3, 0.25); ctx.beginPath(); ctx.ellipse(0, h * 0.55, w * 0.8, h * 0.16, 0, 0, TAU); ctx.fill();
    /* the nut */
    ctx.fillStyle = mix(pal.nut, pal.bg, f / (STEPS - 1) * 0.45); ctx.beginPath(); ctx.ellipse(0, h * 0.12, w * 0.5, h * 0.46, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = mix(pal.hi, pal.bg, f / (STEPS - 1) * 0.5, 0.55); ctx.beginPath(); ctx.ellipse(-w * 0.17, h * 0.05, w * 0.13, h * 0.24, -0.2, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(0, h * 0.56, Math.max(0.8, w * 0.07), 0, TAU); ctx.fillStyle = mix(pal.dark, pal.bg, 0.2); ctx.fill();
    /* the cap: a dome over the top of the nut, hatched like the bark, with a stalk */
    ctx.fillStyle = mix(pal.bark, pal.dark, 0.35); ctx.beginPath(); ctx.ellipse(0, -h * 0.17, w * 0.58, h * 0.24, 0, Math.PI, TAU); ctx.lineTo(w * 0.58, -h * 0.13); ctx.ellipse(0, -h * 0.13, w * 0.58, h * 0.07, 0, 0, Math.PI); ctx.closePath(); ctx.fill();
    if (h > 9) { ctx.strokeStyle = mix(pal.dark, pal.bg, 0.1, 0.6); ctx.lineWidth = 0.7; ctx.beginPath(); for (let k = -2; k <= 2; k++) { ctx.moveTo(k * w * 0.2 - w * 0.08, -h * 0.34); ctx.lineTo(k * w * 0.2 + w * 0.08, -h * 0.12); } ctx.stroke(); }
    ctx.strokeStyle = C.gold[f]; ctx.lineWidth = Math.max(1, h * 0.07); ctx.beginPath(); ctx.ellipse(0, -h * 0.13, w * 0.58, h * 0.07, 0, 0, Math.PI); ctx.stroke();
    ctx.strokeStyle = mix(pal.bark, pal.dark, 0.5); ctx.lineWidth = Math.max(1, h * 0.08); ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(0, -h * 0.4); ctx.quadraticCurveTo(w * 0.1, -h * 0.55, w * 0.25, -h * 0.58); ctx.stroke();
    ctx.restore();
    if (on) { ctx.beginPath(); ctx.arc(p.x, p.y - h * 0.35, h * 0.75 + 3, 0, TAU); ctx.strokeStyle = mix(pal.gold, pal.gold, 0, 0.95); ctx.lineWidth = 2; ctx.stroke(); }
  }
  function marker(i: number): void {
    const n = model.nodes[i], p = nodeP[i], f = fog(p.z), r = markR(i), on = i === hoverIdx || n.id === focusId;
    if (n.kind === 'acorn') { acorn(i, on); return; }
    if (n.kind === 'self') { if (on) { ctx.beginPath(); ctx.arc(p.x, p.y, r + 3, 0, TAU); ctx.strokeStyle = mix(pal.gold, pal.gold, 0, 0.95); ctx.lineWidth = 2; ctx.stroke(); } return; }
    const fill = n.kind === 'anc' ? C.side[n.side][f] : C.gold[f];
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU);
    ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = n.kind === 'place' ? C.hi[f] : C.gold[f]; ctx.lineWidth = 1.2; ctx.stroke();
    if (on) { ctx.beginPath(); ctx.arc(p.x, p.y, r + 4, 0, TAU); ctx.strokeStyle = mix(pal.gold, pal.gold, 0, 0.95); ctx.lineWidth = 2; ctx.stroke(); }
  }
  /* names: the nearest people (and the trunk, and whoever is pointed at) get one, while there is room */
  const FONT = '"IM Fell English", "Iowan Old Style", Georgia, serif', UI = '"IBM Plex Sans", system-ui, sans-serif';
  function short(name: string): string { if (name.length <= 24) return name; const w = name.split(/\s+/); return w.length > 2 ? w[0] + ' ' + w[w.length - 1] : name.slice(0, 23) + '…'; }
  const nameW = new Float32Array(model.nodes.length).fill(-1), placeCount = model.nodes.filter((n) => n.kind === 'place').length, acornCount = model.nodes.filter((n) => n.kind === 'acorn').length;
  function nameFont(n: TreeNode): string { return (n.kind === 'self' ? '600 18px ' : n.kind === 'place' && cw < 520 ? '14px ' : '15px ') + FONT; }
  function subFont(n: TreeNode): string { return (n.kind === 'place' && cw < 520 ? '500 10.5px ' : '500 11.5px ') + UI; }
  function placeSub(n: TreeNode): string { const c = n.count || 0; return c.toLocaleString('en-US') + (c === 1 ? ' ancestor' : ' ancestors') + (n.from ? ' · from ' + n.from : ''); }
  function subOf(n: TreeNode): string { return n.kind === 'place' ? placeSub(n) : [n.years, n.more ? '+' + n.more.toLocaleString('en-US') + ' more' : ''].filter(Boolean).join(' · '); }
  /* where a name may stand: a person's above their marker, the trunk's on it; a place's under its root's tip, or
     beside it, or above it (the place it stood last is tried first, so names do not hop about) */
  const alt = new Int8Array(model.nodes.length), nameW2 = new Float32Array(model.nodes.length).fill(-1), ALTS = [0, 1, 2, 3, 4, 5, 6];
  function boxes(i: number): Box[] {
    const n = model.nodes[i], p = nodeP[i], big = n.kind === 'self';
    if (nameW[i] < 0) {
      ctx.font = nameFont(n); nameW[i] = ctx.measureText(short(n.name)).width + 2;
      ctx.font = subFont(n); nameW[i] = Math.max(nameW[i], ctx.measureText(subOf(n)).width + 2);
    }
    const w = nameW[i], h = big ? 36 : n.kind === 'place' && cw < 520 ? 27 : 30, r = markR(i) + 3;
    if (n.kind === 'acorn') {
      /* an acorn's name: over it, or beside it, or under it (the place it stood last first) */
      const top = p.y - acornSize(i) * 1.1 - 2, all = [{ x: p.x - w / 2, y: top - h, w, h }, { x: p.x + r + 2, y: p.y - r - 12, w, h }, { x: p.x - r - 2 - w, y: p.y - r - 12, w, h }, { x: p.x - w / 2, y: p.y + 4, w, h }];
      return alt[i] ? [all[alt[i]]].concat(all.filter((_, k) => k !== alt[i])) : all;
    }
    if (n.kind !== 'place') return [{ x: p.x - w / 2, y: big ? p.y - h / 2 : p.y - r - h, w, h }];
    /* and when none of those is clear: the name alone (its count is in its card and in the list) */
    if (nameW2[i] < 0) { ctx.font = nameFont(n); nameW2[i] = ctx.measureText(short(n.name)).width + 2; }
    const w2 = nameW2[i], h2 = 17;
    const all = [{ x: p.x - w / 2, y: p.y + r - 2, w, h }, { x: p.x + r + 2, y: p.y - 9, w, h }, { x: p.x - r - 2 - w, y: p.y - 9, w, h }, { x: p.x - w / 2, y: p.y - r - h, w, h },
      { x: p.x - w2 / 2, y: p.y + r - 2, w: w2, h: h2 }, { x: p.x + r + 2, y: p.y - 9, w: w2, h: h2 }, { x: p.x - r - 2 - w2, y: p.y - 9, w: w2, h: h2 }];
    return alt[i] ? [all[alt[i]]].concat(all.filter((_, k) => k !== alt[i])) : all;
  }
  function box(i: number): Box { return boxes(i)[0]; }
  function labels(dt: number): boolean {
    const all = model.nodes.map((_, i) => i), max = (cw < 520 ? 4 : 9) + placeCount + acornCount;
    const lit = (i: number): boolean => i === hoverIdx || model.nodes[i].id === focusId;
    /* the trunk first, then the places (every root keeps its name while it is clear of the others, nearest first), then the people nearest */
    const want = (i: number): number => { const n = model.nodes[i]; return (lit(i) ? -100 : n.kind === 'self' ? -50 : n.kind === 'acorn' ? (n.gen === -1 ? -45 : -35) : n.kind === 'place' ? -40 : 0) + (nodeP[i].z - cam.dist) / size + (n.kind === 'anc' ? n.gen * 0.08 : 0); };
    /* people: only the near half of the tree is named; whoever is pointed at or in focus has the page's card instead (or, with no card, a name of their own) */
    const cand = all.filter((i) => grown(i) && (lit(i) ? !o.onHover : model.nodes[i].kind !== 'anc' || nodeP[i].z < cam.dist + size * 0.1)).sort((x, y) => want(x) - want(y));
    const keep = new Set<number>();
    for (const [k, a] of placeBoxes(cand.map(boxes), cw, ch, max, keepTop())) {
      const i = cand[k];
      if (a && model.nodes[i].kind !== 'anc' && model.nodes[i].kind !== 'self') { const n2 = model.nodes[i].kind === 'acorn' ? 4 : 7, list = ALTS.slice(0, n2), was = alt[i], order = was ? [was].concat(list.filter((x) => x !== was)) : list; alt[i] = order[a]; }
      keep.add(i);
    }
    let fading = false;
    const k = reduced() ? 1 : 1 - Math.exp(-dt / 200);
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';
    for (const i of all) {
      const goal = keep.has(i) ? 1 : 0;
      labelA[i] += (goal - labelA[i]) * (dt ? k : 1);
      if (Math.abs(goal - labelA[i]) > 0.01) fading = true; else labelA[i] = goal;
      if (labelA[i] < 0.02) continue;
      const n = model.nodes[i], bx = box(i), big = n.kind === 'self';
      ctx.globalAlpha = labelA[i];
      ctx.font = nameFont(n); ctx.lineWidth = 4; ctx.strokeStyle = pal.halo; ctx.fillStyle = n.kind === 'place' ? pal.goldInk : pal.ink;
      const x = bx.x + bx.w / 2, y1 = bx.y + (big ? 17 : n.kind === 'place' && cw < 520 ? 13 : 14);
      ctx.strokeText(short(n.name), x, y1); ctx.fillText(short(n.name), x, y1);
      const sub = n.kind === 'place' && alt[i] >= 4 ? '' : subOf(n);
      if (sub) { const dy = n.kind === 'place' && cw < 520 ? 12.5 : 14; ctx.font = subFont(n); ctx.lineWidth = 3.5; ctx.fillStyle = pal.muted; ctx.strokeText(sub, x, y1 + dy); ctx.fillText(sub, x, y1 + dy); }
    }
    ctx.globalAlpha = 1;
    return fading;
  }

  /* ---- pointer, wheel, keyboard focus ---- */
  const ptrs = new Map<number, { x: number; y: number }>();
  let downAt: { x: number; y: number; t: number } | null = null, dragged = false, pinch0 = 0, zoom0 = 1, engaged = false, lastMove = { x: 0, t: 0, v: 0 };
  function local(e: PointerEvent | WheelEvent): { x: number; y: number } { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  function pick(x: number, y: number): number { return hitTest(model.nodes.map((_, i) => ({ x: nodeP[i].x, y: nodeP[i].y, r: grown(i) ? markR(i) : -99, z: nodeP[i].z })), x, y, 9); }
  function setHover(i: number): void {
    if (i === hoverIdx) return;
    hoverIdx = i; canvas.style.cursor = i >= 0 ? (model.nodes[i].kind === 'place' ? 'default' : 'pointer') : dragged ? 'grabbing' : 'grab';
    if (o.onHover) o.onHover(i >= 0 ? model.nodes[i] : null, i >= 0 ? { x: nodeP[i].x, y: nodeP[i].y - markR(i) } : null);
    wake(); if (!raf) draw();
  }
  function onDown(e: PointerEvent): void {
    const p = local(e); ptrs.set(e.pointerId, p); engaged = true;
    if (ptrs.size === 1) { downAt = { x: p.x, y: p.y, t: performance.now() }; dragged = false; spin = 0; yawT = null; lastMove = { x: p.x, t: performance.now(), v: 0 }; }
    if (ptrs.size === 2) { const [a, c] = [...ptrs.values()]; pinch0 = Math.hypot(a.x - c.x, a.y - c.y); zoom0 = zoom; dragged = true; }
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* fine */ }
  }
  function onMove(e: PointerEvent): void {
    const p = local(e);
    if (!ptrs.has(e.pointerId)) { if (e.pointerType === 'mouse') setHover(pick(p.x, p.y)); return; }
    const prev = ptrs.get(e.pointerId)!; ptrs.set(e.pointerId, p);
    idleUntil = performance.now() + 3500;
    if (ptrs.size >= 2) { const [a, c] = [...ptrs.values()]; zoom = Math.max(0.85, Math.min(1.9, zoom0 * Math.hypot(a.x - c.x, a.y - c.y) / (pinch0 || 1))); fit(); return; }
    if (!downAt) return;
    if (!dragged && Math.hypot(p.x - downAt.x, p.y - downAt.y) > 6) { dragged = true; setHover(-1); canvas.style.cursor = 'grabbing'; }
    if (!dragged) return;
    const k = 3.4 / Math.max(320, cw);
    cam.yaw -= (p.x - prev.x) * k;
    if (e.pointerType === 'mouse') cam.pitch = Math.max(0.02, Math.min(0.55, cam.pitch + (p.y - prev.y) * 0.004));
    const now = performance.now(), dtm = Math.max(1, now - lastMove.t);
    lastMove = { x: p.x, t: now, v: (-(p.x - lastMove.x) * k * 1000) / dtm * 0.5 + lastMove.v * 0.5 };
    if (!raf) draw();
  }
  function onUp(e: PointerEvent): void {
    const p = local(e), was = ptrs.has(e.pointerId);
    ptrs.delete(e.pointerId);
    if (!was || ptrs.size) return;
    if (!dragged && downAt && e.type === 'pointerup') { const i = pick(p.x, p.y); if (i >= 0 && o.onPick && model.nodes[i].kind !== 'place') o.onPick(model.nodes[i].id); }
    else if (dragged && !reduced() && performance.now() - lastMove.t < 80) spin = Math.max(-3, Math.min(3, lastMove.v));
    if (dragged) turning = false; /* they have turned it (a drag, a swipe or a pinch): it is theirs to place now */
    downAt = null; dragged = false; canvas.style.cursor = 'grab';
    idleUntil = performance.now() + 3500;
    wake();
  }
  function onEnter(e: PointerEvent): void { if (e.pointerType === 'mouse') hovering = true; }
  function onLeave(): void { engaged = false; hovering = false; if (!ptrs.size) setHover(-1); wake(); }
  function onWheel(e: WheelEvent): void {
    if (!engaged && !e.ctrlKey) return;
    e.preventDefault();
    zoom = Math.max(0.85, Math.min(1.9, zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))));
    idleUntil = performance.now() + 3500;
    fit();
  }
  function onVisible(): void { if (!document.hidden) wake(); else if (raf) { cancelAnimationFrame(raf); raf = 0; last = 0; } }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { fit(); }) : null;
  const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((es) => { onScreen = es[es.length - 1].isIntersecting; if (onScreen) wake(); else if (raf) { cancelAnimationFrame(raf); raf = 0; last = 0; } }) : null;
  const dm = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const retheme = (): void => { pal = palette(isDark()); C = colours(); if (gl3) gl3.setColours(glColours()); if (!raf) draw(); };
  const mo = typeof MutationObserver === 'function' ? new MutationObserver(retheme) : null;
  if (ro) ro.observe(stage); if (io) io.observe(stage); if (mo) mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (dm && dm.addEventListener) dm.addEventListener('change', retheme);
  document.addEventListener('visibilitychange', onVisible);
  canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointercancel', onUp); canvas.addEventListener('pointerleave', onLeave); canvas.addEventListener('pointerenter', onEnter);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.style.cursor = 'grab';
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { nameW.fill(-1); nameW2.fill(-1); if (!dead && !raf) draw(); }, () => { /* the fallback type stands */ });
  fit(); startGl(); labelA.fill(0); fit(); wake();

  return {
    focus(id) {
      focusId = id;
      const i = id ? model.nodes.findIndex((n) => n.id === id) : -1;
      if (i >= 0) {
        const n = model.nodes[i];
        if (n.kind !== 'self' && n.kind !== 'acorn' && Math.hypot(n.pos[0], n.pos[2]) > 0.05) yawT = yawToFront(n.pos); /* an acorn does not turn: nothing to bring forward */
        spin = 0;
      } else idleUntil = performance.now() + 2500;
      if (o.onHover) {
        /* where the card goes is known once the turn has settled; until then, at the marker as it is now */
        o.onHover(i >= 0 ? model.nodes[i] : null, i >= 0 ? { x: nodeP[i].x, y: nodeP[i].y - markR(i) } : null);
      }
      wake(); if (!raf) draw();
    },
    setTurning(on) { turning = on; idleUntil = 0; wake(); return turning; },
    turning: () => turning,
    stats: () => ({ frames, ms: msN ? msSum / msN : 0, running: !!raf, renderer: mode, meshMs, growing: growT < 1 }),
    destroy() {
      dead = true; if (raf) cancelAnimationFrame(raf); raf = 0;
      if (gl3) gl3.destroy(); gl3 = null; if (backEl) backEl.remove();
      if (ro) ro.disconnect(); if (io) io.disconnect(); if (mo) mo.disconnect();
      if (dm && dm.removeEventListener) dm.removeEventListener('change', retheme);
      document.removeEventListener('visibilitychange', onVisible);
      canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointercancel', onUp); canvas.removeEventListener('pointerleave', onLeave); canvas.removeEventListener('pointerenter', onEnter);
      canvas.removeEventListener('wheel', onWheel);
    },
  };
}
