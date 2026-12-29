/* The tree on Home: one person's ancestry grown as a three-dimensional tree on a 2D canvas.

   The starting person is the trunk. It forks into two great limbs, the father's and the mother's, and each
   limb forks again for that parent's parents, and so on: every fork is a couple, every twig tip an
   ancestor, and only confirmed ancestors are on it (views.ts walks the confirmed line). A line that stops
   ends in a bare twig; a parent not found or not confirmed leaves a short bare stub; a tip whose line goes
   on past what is drawn carries a cluster of leaves (the count is in its card). A short flare of roots holds
   it in the lawn. Round it stands the grove (tree3d-grove.ts): the descendants with families of their own as
   small trees in pairs with their partners, the others as acorns, all still while the main tree turns.

   Shape: each person owns a patch of the crown's dome (azimuth by cosine of the angle from the vertical, so
   equal shares are equal areas). A couple splits their child's patch in two, by azimuth and by height in
   turn, so the forks alternate planes and the crown fills a rounded volume; the father's half of the dome
   is one side of the tree, the mother's the other. Generations sit on nested shells, and each limb is a
   cubic curve that leaves along its parent limb and arrives bending a little upward. All jitter comes
   from a generator seeded with the person's id, so the tree is the same at every visit.

   Drawing: every limb is sampled once; a frame projects the samples (perspective, a slow turn about the
   vertical, a slight look down), sorts the pieces of limb, the leaves and the markers far to near, and fills
   each piece as a tapered outline with a lit edge, a shadowed edge and engraved bark lines on the thick
   ones. Farther pieces fade toward the ground colour. Names are written last, never overlapping, not even while
   one comes and another goes: the trunk, then the grove (nearest generations first), then the few people
   nearest the viewer, a nearer generation before a further one where two would cross.

   Like the globe and the canopy it knows nothing about the record (views.ts hands it people), runs its
   loop only while something moves, stops when the page is hidden or the canvas is off screen, and does
   not turn by itself under prefers-reduced-motion. The shape and the screen maths are in tree3d-shape.ts
   (no DOM; tested in tree3d.test.ts). */
import { TRUNK_HEIGHT as H, TRUNK_RADIUS as TR0, SEEN, buildTree, confirmedAncestors, fadeLabels, genOf, hashStr, hitTest, placeBoxes, project, rng, sureOf, yawToFront } from './tree3d-shape.ts';
import { buildGrove, buildMesh } from './tree3d-mesh.ts';
import { createTreeGl } from './tree3d-gl.ts';
import type { GlAcorn, GlColours, TreeGl } from './tree3d-gl.ts';
import type { Box, V3, Camera, Projected, TreeModel, TreeNode } from './tree3d-shape.ts';
import type { DescIn, GroveFamily } from './tree3d-grove.ts';
/* the page builds the model with this module's own copy, so one import gives it everything */
export { buildTree, confirmedAncestors, genOf, sureOf };
export type { DescIn, GroveFamily, TreeModel, TreeNode };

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
interface Palette { bg0: string; bg1: string; bg: number[]; bark: number[]; hi: number[]; dark: number[]; soil: number[]; leaf: number[][][]; side: number[][]; gold: number[]; nut: number[]; ink: string; halo: string; muted: string; glow: string; dark2: boolean }
function hex(h: string): number[] { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function palette(dark: boolean): Palette {
  return dark
    ? { dark2: true, bg0: '#18231c', bg1: '#0b100d', bg: hex('#111813'), bark: hex('#7a6650'), hi: hex('#c9b593'), dark: hex('#2a221a'), soil: hex('#2a2219'), side: [hex('#7cc096'), hex('#e59062')], gold: hex('#d9b657'),
      leaf: [[hex('#4f8a5e'), hex('#7cc096'), hex('#a7cf7a')], [hex('#b8562a'), hex('#e59062'), hex('#e8b45a')]], nut: hex('#9a7346'), ink: '#f1ebdc', halo: 'rgba(11,16,13,.86)', muted: '#b9c2b4', glow: 'rgba(217,182,87,.10)' }
    : { dark2: false, bg0: '#f1f3ea', bg1: '#d9e1d0', bg: hex('#e3e9dc'), bark: hex('#5a4632'), hi: hex('#a08660'), dark: hex('#2a1f15'), soil: hex('#a8957a'), side: [hex('#2c6a45'), hex('#ad4f24')], gold: hex('#94741c'),
      leaf: [[hex('#2c6a45'), hex('#4f8a4a'), hex('#7a9c3a')], [hex('#ad4f24'), hex('#c8702e'), hex('#c99a2e')]], nut: hex('#8a5f30'), ink: '#1d2820', halo: 'rgba(241,243,234,.9)', muted: '#4d5a50', glow: 'rgba(148,116,28,.10)' };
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
  const labelA = new Float32Array(model.nodes.length), labelWait = new Float32Array(model.nodes.length);
  let named: ReadonlySet<number> = new Set();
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
      for (let i = 0; i < model.nodes.length; i++) {
        const n = model.nodes[i], still2 = n.kind === 'acorn' || n.kind === 'grove' || n.kind === 'more';
        if (still2 && k) continue; /* the grove does not turn: one view of it is enough */
        for (const up of n.kind === 'grove' ? [0, groveTall(i) + 0.05] : [0]) { project([n.pos[0], n.pos[1] + up, n.pos[2]], c, pp); x0 = Math.min(x0, pp.x); x1 = Math.max(x1, pp.x); y0 = Math.min(y0, pp.y); y1 = Math.max(y1, pp.y); }
      }
      for (const l of model.leaves) { project(l.pos, c, pp); x0 = Math.min(x0, pp.x); x1 = Math.max(x1, pp.x); y0 = Math.min(y0, pp.y); y1 = Math.max(y1, pp.y); }
    }
    ext = { key, x0, x1, y0, y1 };
    return ext;
  }
  function keepTop(): number { const t = o.reserveTop ? o.reserveTop() : 0; return t > 0 ? Math.min(ch * 0.25, t + 6) : Math.min(104, ch * (cw < 520 ? 0.13 : 0.16)); }
  /* the grove stands in the view's own frame: a small tree's height and its crown's width, by its scale */
  const selfId = (model.nodes.find((n) => n.kind === 'self') || { id: '' }).id;
  const groveOf = new Map<string, { scale: number; crown: number; size: number; level: number }>();
  if (model.grove) { model.grove.trees.forEach((t) => { groveOf.set(t.id, { scale: t.scale, crown: t.crown, size: 0, level: t.level }); }); model.grove.acorns.forEach((a) => { groveOf.set(a.id, { scale: 0, crown: 0, size: a.size, level: -a.gen }); }); }
  const groveCount = model.grove ? model.grove.trees.length : 0;
  function groveTall(i: number): number { const g = groveOf.get(model.nodes[i].id); return g ? g.scale * 2.0 : 0; }
  function fit(): void {
    const r = stage.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    cw = Math.max(1, Math.round(r.width)); ch = Math.max(1, Math.round(r.height));
    canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
    canvas.style.width = cw + 'px'; canvas.style.height = ch + 'px';
    if (gl3) gl3.resize(cw, ch, dpr);
    if (backEl) { backEl.width = Math.round(cw * dpr); backEl.height = Math.round(ch * dpr); backKey = ''; }
    const top = keepTop(), bottom = model.nodes.some((n) => n.kind === 'acorn' || n.kind === 'grove') ? 34 : 12;
    /* the tree as seen from eight turns, at the scale of one: what must fit (the widest turn may be wider than any one view) */
    const e = extents(), sw = (cw * (cw < 520 && !groveCount ? 1.08 : 0.96)) / (e.x1 - e.x0), sh = (ch - top - bottom) / (e.y1 - e.y0);
    cam.f = Math.max(1, Math.min(sw, sh) * zoom); cam.cx = cw / 2 - ((e.x0 + e.x1) / 2) * cam.f; cam.cy = top + (ch - top - bottom) / 2 - ((e.y0 + e.y1) / 2) * cam.f;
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
    /* the grove and the acorns lie on the lawn in the view's own frame: projected without the turn (a small tree
       by a point a third of the way up its trunk, which is what a pointer aims at) */
    still.pitch = cam.pitch; still.dist = cam.dist; still.f = cam.f; still.cx = cam.cx; still.cy = cam.cy; still.y0 = cam.y0;
    model.nodes.forEach((n, i) => {
      if (n.kind === 'grove') { project([n.pos[0], groveTall(i) * 0.3, n.pos[2]], still, nodeP[i]); return; }
      project(n.pos, n.kind === 'acorn' || n.kind === 'more' ? still : cam, nodeP[i]);
    });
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
    for (const it of items) it.z = it.t === 0 ? (P[pieces[it.i].i0 * 4 + 2] + P[pieces[it.i].i1 * 4 + 2]) / 2 : it.t === 1 ? leafP[it.i].z : nodeP[it.i].z - size * (model.nodes[it.i].kind === 'acorn' || model.nodes[it.i].kind === 'grove' ? 0.01 : 0.22); /* a marker sits on its fork: drawn over the limbs that meet there (an acorn lies on the ground: its own depth) */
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
  function growU(): number { return (1 - Math.pow(1 - growT, 2.4)) * (groveCount ? 1.2 : 1.06); }
  /* has this person (or tree, or acorn) appeared yet? */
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
    model.nodes.forEach((n, i) => {
      if (n.kind !== 'acorn') return;
      const h = hashStr(n.id), size = (groveOf.get(n.id) || { size: 0.16 }).size || 0.16, tilt = ((h % 2) ? 1 : -1) * (1.05 + ((h >> 3) % 30) / 100), turn = ((h >> 8) % 628) / 100;
      list.push({ pos: [n.pos[0], 0.29 * size * Math.abs(Math.sin(tilt)), n.pos[2]], size, tilt, turn, grow: nodeGrow ? nodeGrow[i] : 0.9, node: i });
    });
    gl3.setAcorns(list);
  }
  function startGl(): void {
    if (o.noGl || typeof WebGL2RenderingContext === 'undefined') return;
    try {
      const phone = cw < 600, mesh = buildMesh(model, { leafCap: phone ? 3000 : 7000, leafDensity: 6, squeeze: groveCount ? 0.66 : 1 }), grove = buildGrove(model);
      meshMs = mesh.ms + (grove ? grove.ms : 0); stage.dataset.meshMs = meshMs.toFixed(1);
      const g = createTreeGl({
        stage, over: canvas, mesh, grove, lawn: model.lawn, bounds: b, shadow: phone ? 1024 : 2048, seed: hashStr(selfId + ':lawn'),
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
      growMs = (again ? 900 : 1800) * (groveCount ? 1.35 : 1); growT = reduced() ? 1 : 0;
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
    const c = project([0, 0, 0], cam), rx = Math.max(4, c.s * model.lawn), ry = Math.max(3, rx * Math.sin(cam.pitch)), deep = project([0, b.ymin - 0.1, 0], cam).y - c.y;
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
  function markR(i: number): number { const n = model.nodes[i], s = nodeP[i].s; return n.kind === 'grove' ? Math.max(9, (groveOf.get(n.id) || { crown: 0.2 }).crown * s * 0.8) : n.kind === 'more' ? 10 : n.kind === 'acorn' ? acornSize(i) * 0.75 : n.kind === 'self' ? Math.max(8, s * TR0 * 1.2) : Math.max(2.4, Math.min(7, s * (n.gen <= 2 ? 0.04 : n.gen <= 4 ? 0.03 : 0.022))); }
  /* an acorn, about as tall as this many px: a child's larger than a grandchild's */
  function acornSize(i: number): number { const n = model.nodes[i], sz = (groveOf.get(n.id) || { size: 0.16 }).size || 0.16; return Math.max(8, Math.min(30, nodeP[i].s * sz * 0.85)); }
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
    if (n.kind === 'more') return;
    if (n.kind === 'grove') {
      /* the fallback's small tree: a trunk and a round crown, the partner's warmer */
      const g = groveOf.get(n.id)!, hpx = groveTall(i) * p.s, base = p.y + hpx * 0.3, cr = g.crown * p.s;
      ctx.strokeStyle = C.bark[f]; ctx.lineWidth = Math.max(1.5, cr * 0.18); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(p.x, base); ctx.lineTo(p.x, base - hpx * 0.55); ctx.stroke();
      ctx.fillStyle = C.leaf[n.partner ? 1 : 0][1][f]; ctx.beginPath(); ctx.ellipse(p.x, base - hpx * 0.68, cr, hpx * 0.32, 0, 0, TAU); ctx.fill();
      if (on) { ctx.strokeStyle = mix(pal.gold, pal.gold, 0, 0.95); ctx.lineWidth = 2; ctx.stroke(); }
      return;
    }
    if (n.kind === 'self') { if (on) { ctx.beginPath(); ctx.arc(p.x, p.y, r + 3, 0, TAU); ctx.strokeStyle = mix(pal.gold, pal.gold, 0, 0.95); ctx.lineWidth = 2; ctx.stroke(); } return; }
    const fill = n.kind === 'anc' ? C.side[n.side][f] : C.gold[f];
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU);
    ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = C.gold[f]; ctx.lineWidth = 1.2; ctx.stroke();
    if (on) { ctx.beginPath(); ctx.arc(p.x, p.y, r + 4, 0, TAU); ctx.strokeStyle = mix(pal.gold, pal.gold, 0, 0.95); ctx.lineWidth = 2; ctx.stroke(); }
  }
  /* names: the nearest people (and the trunk, and whoever is pointed at) get one, while there is room */
  const FONT = '"IM Fell English", "Iowan Old Style", Georgia, serif', UI = '"IBM Plex Sans", system-ui, sans-serif';
  function short(name: string): string { if (name.length <= 24) return name; const w = name.split(/\s+/); return w.length > 2 ? w[0] + ' ' + w[w.length - 1] : name.slice(0, 23) + '…'; }
  const nameW = new Float32Array(model.nodes.length).fill(-1), acornCount = model.nodes.filter((n) => n.kind === 'acorn').length;
  /* the grove's names are smaller than the main tree's, the more so the further down they are */
  const small = (n: TreeNode): boolean => n.kind === 'grove' || n.kind === 'more' || (n.kind === 'acorn' && n.gen < -1);
  function nameFont(n: TreeNode): string { return (n.kind === 'self' ? '600 18px ' : n.kind === 'more' ? 'italic 13px ' : small(n) ? (n.gen < -2 ? '12px ' : '13.5px ') : '15px ') + FONT; }
  function subFont(n: TreeNode): string { return (small(n) ? '500 10px ' : '500 11.5px ') + UI; }
  /* the grove's names stand alone (the years are in the card): fewer words on a busy lawn */
  function subOf(n: TreeNode): string { return n.mark ? n.mark : n.kind === 'more' || n.kind === 'grove' || n.kind === 'acorn' ? '' : [n.years, n.more ? '+' + n.more.toLocaleString('en-US') + ' more' : ''].filter(Boolean).join(' · '); }
  /* where a name may stand: a person's above their marker, the trunk's on it; an acorn's over it or under it; a small
     tree's under its foot or over its crown (never beside, where it would seem to name the neighbour; the place it
     stood last is tried first, so names do not hop about) */
  const alt = new Int8Array(model.nodes.length);
  function boxes(i: number): Box[] {
    const n = model.nodes[i], p = nodeP[i], big = n.kind === 'self';
    if (nameW[i] < 0) {
      ctx.font = nameFont(n); nameW[i] = ctx.measureText(short(n.name)).width + 2;
      ctx.font = subFont(n); nameW[i] = Math.max(nameW[i], ctx.measureText(subOf(n)).width + 10); /* (with its backing) */
    }
    const w = nameW[i], h = big ? 36 : (n.kind === 'more' || n.kind === 'grove' || n.kind === 'acorn') && !n.mark ? 17 : 30, r = markR(i) + 3;
    let all: Box[];
    if (n.kind === 'acorn') {
      const top = p.y - acornSize(i) * 1.1 - 2;
      all = [{ x: p.x - w / 2, y: top - h, w, h }, { x: p.x - w / 2, y: p.y + 4, w, h }];
    } else if (n.kind === 'grove') {
      const t = groveTall(i) * p.s, foot = p.y + t * 0.3;
      all = [{ x: p.x - w / 2, y: foot + 3, w, h }, { x: p.x - w / 2, y: foot - t - h - 2, w, h }];
    } else return [{ x: p.x - w / 2, y: big || n.kind === 'more' ? p.y - h / 2 : p.y - r - h, w, h }];
    return alt[i] ? [all[alt[i]]].concat(all.filter((_, k) => k !== alt[i])) : all;
  }
  function box(i: number): Box { return boxes(i)[0]; }
  /* in a crowded grove, the third level down and beyond is named only when pointed at or in focus */
  const crowded = groveCount > 12;
  function labels(dt: number): boolean {
    const all = model.nodes.map((_, i) => i), max = (cw < 520 ? 4 : 9) + acornCount + groveCount + 1;
    const lit = (i: number): boolean => i === hoverIdx || model.nodes[i].id === focusId;
    /* the trunk first, then the grove by generation (the children's trees and acorns, the marker, the grandchildren's …), then the ancestors nearest */
    const rank = (n: TreeNode): number => n.kind === 'self' ? -50 : n.kind === 'more' ? -41 : n.kind === 'grove' || n.kind === 'acorn' ? -46 + (-n.gen - 1) * 4 + (n.kind === 'acorn' ? 1 : 0) : 0;
    /* one already named keeps its place against one only a little better: names do not swap to and fro as it turns */
    const held = (i: number): boolean => named.has(i);
    const want = (i: number): number => { const n = model.nodes[i]; return (lit(i) ? -100 : rank(n)) + (nodeP[i].z - cam.dist) / size + (n.kind === 'anc' ? n.gen * 0.08 : 0) - (held(i) ? 0.3 : 0); };
    /* where two ancestors' names would cross, the nearer generation is named */
    const gen = (i: number): number => { const n = model.nodes[i]; return lit(i) || n.kind === 'self' ? -100 : n.kind === 'anc' ? n.gen : -50; };
    /* people: only the near half of the tree is named; whoever is pointed at or in focus has the page's card instead (or, with no card, a name of their own) */
    const shown = (i: number): boolean => { const n = model.nodes[i]; return n.kind === 'anc' ? nodeP[i].z < cam.dist + size * (held(i) ? 0.2 : 0.1) : !(crowded && n.gen <= -3 && (n.kind === 'grove' || n.kind === 'acorn')); };
    const cand = all.filter((i) => grown(i) && (lit(i) ? !o.onHover : shown(i))).sort((x, y) => want(x) - want(y));
    const keep = new Set<number>();
    for (const [k, a] of placeBoxes(cand.map(boxes), cw, ch, max, keepTop(), cand.map(gen))) {
      const i = cand[k], kind = model.nodes[i].kind;
      if (a && (kind === 'acorn' || kind === 'grove')) { const list = [0, 1], was = alt[i], order = was ? [was].concat(list.filter((x) => x !== was)) : list; alt[i] = order[a]; }
      keep.add(i);
    }
    named = keep;
    const fading = fadeLabels(labelA, labelWait, keep, box, reduced() ? 0 : dt);
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';
    for (const i of all) {
      if (labelA[i] < SEEN) continue;
      const n = model.nodes[i], bx = box(i), big = n.kind === 'self', sm = small(n);
      ctx.globalAlpha = labelA[i];
      ctx.font = nameFont(n); ctx.lineWidth = sm ? 3.5 : 4; ctx.strokeStyle = pal.halo; ctx.fillStyle = n.kind === 'more' ? pal.muted : pal.ink;
      const x = bx.x + bx.w / 2, y1 = bx.y + (big ? 17 : n.kind === 'more' ? 13 : sm ? 12.5 : 14);
      ctx.strokeText(short(n.name), x, y1); ctx.fillText(short(n.name), x, y1);
      const sub = subOf(n);
      if (sub) {
        const dy = sm ? 11.5 : 14;
        ctx.font = subFont(n);
        /* the years stand on a quiet backing: an outline round each mark lets a branch through the spaces, and beside
           a dash between two years it then reads as a line struck through them */
        const half = ctx.measureText(sub).width / 2 + 5, r = 7, mid = y1 + dy - 4;
        ctx.beginPath(); ctx.arc(x - half + r, mid, r, Math.PI / 2, Math.PI * 1.5); ctx.arc(x + half - r, mid, r, -Math.PI / 2, Math.PI / 2); ctx.closePath();
        ctx.fillStyle = pal.halo; ctx.fill();
        ctx.fillStyle = pal.muted; ctx.fillText(sub, x, y1 + dy);
      }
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
    hoverIdx = i; canvas.style.cursor = i >= 0 ? 'pointer' : dragged ? 'grabbing' : 'grab';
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
    if (!dragged && downAt && e.type === 'pointerup') { const i = pick(p.x, p.y); if (i >= 0 && o.onPick) o.onPick(model.nodes[i].id); }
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
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { nameW.fill(-1); if (!dead && !raf) draw(); }, () => { /* the fallback type stands */ });
  fit(); startGl(); labelA.fill(0); fit(); wake();

  return {
    focus(id) {
      focusId = id;
      const i = id ? model.nodes.findIndex((n) => n.id === id) : -1;
      if (i >= 0) {
        const n = model.nodes[i];
        if (n.kind === 'anc' && Math.hypot(n.pos[0], n.pos[2]) > 0.05) yawT = yawToFront(n.pos); /* the grove and the acorns do not turn: nothing to bring forward */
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
