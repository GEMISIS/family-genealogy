/* The canopy: one person's ancestors as a fan chart on a 2D canvas that can be zoomed and moved.

   The starting person is the disc at the centre; each ring is a generation; every ancestor is a wedge in
   Ahnentafel order (the father's wedge before the mother's, inside the wedge of their child). The angle
   a person gets is shared out by how many known lines stand behind each parent, so a line that runs
   twenty generations deep stays wide enough to follow; a parent not yet found leaves a gap.

   It knows nothing about the family record: tree.ts hands it people with their Ahnentafel numbers and
   is told who was picked. Like the globe it draws only when something changed, stops while it is off
   screen or the page is hidden, and honours prefers-reduced-motion (no easing).

   What keeps it quick with hundreds of wedges: the geometry is worked out once per set of people; a
   frame skips what is off screen, draws a wedge narrower than a pixel as one line, fills all the wedges
   of one colour as one path, and writes at most a fixed number of names while the view is moving. A
   point is matched to a wedge by its radius and angle (two binary searches), never by testing paths.

   A long line is drawn before all of it is here (`setData` with how many generations there will be, so that the rings
   already have their final widths) and completed once (`fill`). The wedges then share the angle out again, so what the
   reader was looking at would move: `fill` waits until no finger or glide is on the chart, keeps the chosen and the
   marked person and the scale, and puts the wedge the reader is on back where it was.

   Names: a fixed size of type, so they appear as the wedges grow. Each wedge takes the longest of
   "full name and years", "full name", "first and last name", "surname", "initials" whose box, measured,
   lies wholly inside the wedge, along the ring or across it; so no name is cut by its wedge and no two
   overlap. */

export interface CanopyPerson {
  id: string;
  /** Ahnentafel number: 1 is the person at the centre, the father of n is 2n, the mother 2n + 1 */
  ahn: number;
  name: string;
  /** "1848 – 1921", '' when unknown */
  years: string;
  /** the family line the colour varies by */
  group?: string;
  /** 'confirmed', 'probable', anything else is paler still */
  status?: string;
  /** an unproven lead: drawn dashed */
  lead?: boolean;
}
export interface CanopyView {
  /** the scale now, at "Fit", and the most it goes to */
  k: number;
  fit: number;
  max: number;
  /** zoomed in past "Fit": one finger moves the chart instead of the page */
  explore: boolean;
  /** still gliding to where it was sent */
  moving: boolean;
}
export interface CanopyStats {
  people: number;
  generations: number;
  /** of the last frame: wedges drawn as shapes, as single lines, names written, and how long the drawing took */
  wedges: number;
  slivers: number;
  labels: number;
  ms: number;
  /** frames drawn since the chart was made */
  frames: number;
}
/** A name as the last frame wrote it: its box (centre, size, turn in radians) and which wording it is. */
export interface CanopyLabel {
  id: string;
  text: string;
  /** 0 full name and years, 1 full name, 2 first and last name, 3 surname, 4 initials */
  level: number;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  /** true when every corner of the box is inside the wedge it names */
  inside: boolean;
}
export interface CanopyOptions {
  /** the focusable box the canvas fills (keyboard, size, visibility) */
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  reduced?: () => boolean;
  /** how long a tap waits before it counts as a pick, so that the page cannot move between the two taps of a double tap (ms) */
  tapDelay?: (pointerType: string) => number;
  /** a person was chosen with a pointer (null: the empty part of the chart) */
  onPick?: (id: string | null, pointerType: string) => void;
  onView?: (v: CanopyView) => void;
}
export interface Canopy {
  /** a new set of people, seen whole. `gens`: more of them are coming (`fill`), up to this many generations */
  setData(people: CanopyPerson[], gens?: number): void;
  /** All of the people, in place of the first of them: nothing chosen, marked or zoomed to is let go. Resolves when they
      are in the chart, which is once nobody is touching it (or when the chart is gone). */
  fill(people: CanopyPerson[]): Promise<void>;
  /** the chosen person: their line down to the centre stays lit and the rest steps back */
  select(id: string | null): void;
  /** the person the keyboard is on: ringed, with their name beside them */
  mark(id: string | null): void;
  /** moves the chart just enough to show this person (clear of `bottom` pixels at the foot of the stage) */
  reveal(id: string, bottom?: number): void;
  fit(jump?: boolean): void;
  zoomBy(f: number): void;
  zoomTo(id: string): void;
  view(): CanopyView;
  /** where a person's wedge is on the canvas (where it is heading, while the view glides): its middle and its size along and across the ring */
  spot(id: string): { x: number; y: number; along: number; across: number } | null;
  stats(): CanopyStats;
  /** the names of the last frame (for tests) */
  labels(): CanopyLabel[];
  destroy(): void;
}

type Rgb = [number, number, number];
type Pt = [number, number];

interface Node {
  p: CanopyPerson;
  ahn: number;
  gen: number;
  kid: Node | null;
  pa: Node | null;
  ma: Node | null;
  /** how many lines stand behind */
  w: number;
  /** angles clockwise from straight up, radii, and the box around the wedge, all in chart units */
  a0: number;
  a1: number;
  ri: number;
  ro: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** 0 the father's half, 1 the mother's, 2 the centre */
  half: number;
  hue: number;
  /** 0 confirmed, 1 probable, 2 less, 3 an unproven lead */
  grade: number;
  /** index of its colours */
  si: number;
  /** the wordings, longest first, their widths once measured (-1 before), and the years' width */
  texts: string[];
  tw: number[];
  yw: number;
  /** this frame: 0 not drawn, 1 a line, 2 a thin shape, 3 a shape with an edge; its size on screen */
  vis: number;
  along: number;
  across: number;
  /** on the line from the chosen person down to the centre */
  lit: boolean;
  /** the wording this frame wrote in the wedge: 0 or 1 the whole name, more for a shorter one, -1 none */
  said: number;
}
interface Style {
  fill: string;
  edge: string;
  text: string;
  lead: boolean;
}
interface Palette {
  surface: Rgb;
  paper: Rgb;
  ink: Rgb;
  muted: Rgb;
  rule: Rgb;
  oak: Rgb;
  autumn: Rgb;
  acorn: Rgb;
  acornWash: Rgb;
  ui: string;
  display: string;
}
/* a name placed in a frame */
interface Placed {
  n: Node;
  level: number;
  /** the middle of the box: how far from the chart's centre (pixels) and at what angle; the turn of the text */
  r: number;
  a: number;
  rot: number;
  w: number;
  h: number;
  two: boolean;
  /** written across the ring (along the radius) rather than along it */
  radial: boolean;
  /** how near the centre and how far out the box may sit */
  lo: number;
  hi: number;
}

const PI = Math.PI, sin = Math.sin, cos = Math.cos, sqrt = Math.sqrt, min = Math.min, max = Math.max, abs = Math.abs, exp = Math.exp;
function clamp(x: number, a: number, b: number): number { return x < a ? a : x > b ? b : x; }

/* half the fan (it opens a little past the horizontal), the centre disc, and the rings: wide near the centre, thinner further out */
const FAN = 104 * PI / 180, R0 = 54;
const BANDS = [76, 44, 30];
/* names: one size of type; a line of it, and the air kept between a name and the edge of its wedge */
const TYPE = 12, LINE = 14, PAD = 2.5, TYPE_YEARS = 10.5;
/* the hues of the family lines on each half, as the first fan chart had them */
const HUES: number[][] = [[150, 96, 172, 128, 190, 112, 160, 80, 205, 140, 120], [18, 40, 352, 28]];
const GRADE_ALPHA = [1, 0.58, 0.3, 0.2];
/* names written in one frame: while the view moves, and once it rests */
const LABELS_MOVING = 260, LABELS_STILL = 2400;
/* wedges drawn as shapes in one frame; any beyond that (the furthest out) are drawn as lines */
const SHAPES = 6000;

/* ---------- colour: the site's tokens, read when the chart is drawn (a canvas cannot use CSS variables) ---------- */
function hex(s: string): Rgb | null {
  s = String(s || '').trim();
  let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) return [parseInt(m[1][0] + m[1][0], 16), parseInt(m[1][1] + m[1][1], 16), parseInt(m[1][2] + m[1][2], 16)];
  m = /^#([0-9a-f]{6})/i.exec(s);
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
  m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(s);
  return m ? [+m[1], +m[2], +m[3]] : null;
}
function mix(a: Rgb, b: Rgb, t: number): Rgb { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
function rgba(c: Rgb, a?: number): string { return 'rgba(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ',' + (a == null ? 1 : clamp(a, 0, 1).toFixed(3)) + ')'; }
/* saturation and lightness of a colour (0 to 1) */
function satLight(c: Rgb): [number, number] {
  const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255, hi = max(r, g, b), lo = min(r, g, b), l = (hi + lo) / 2, d = hi - lo;
  return [d ? d / (1 - abs(2 * l - 1)) : 0, l];
}
function hsl(h: number, s: number, l: number): Rgb {
  const c = (1 - abs(2 * l - 1)) * s, hp = (((h % 360) + 360) % 360) / 60, x = c * (1 - abs((hp % 2) - 1)), m = l - c / 2;
  const t: Rgb = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  return [(t[0] + m) * 255, (t[1] + m) * 255, (t[2] + m) * 255];
}
function luminance(c: Rgb): number {
  const f = (v: number): number => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}
function contrast(a: Rgb, b: Rgb): number { const x = luminance(a), y = luminance(b); return (max(x, y) + 0.05) / (min(x, y) + 0.05); }
function palette(): Palette {
  const cs = getComputedStyle(document.documentElement);
  /* d: the colour when the token is missing, as 0xrrggbb */
  const v = (n: string, d: number): Rgb => hex(cs.getPropertyValue(n)) || [d >> 16, d >> 8 & 255, d & 255];
  return {
    surface: v('--surface', 0xf4f6ef), paper: v('--paper', 0xe6ebdf), ink: v('--ink', 0x1d2820), muted: v('--muted', 0x56645a), rule: v('--rule', 0xbcc7b5),
    oak: v('--oak', 0x2c6a45), autumn: v('--autumn', 0xad4f24), acorn: v('--acorn', 0x94741c), acornWash: v('--acorn-wash', 0xebe2c2),
    ui: (cs.getPropertyValue('--ui') || 'system-ui, sans-serif').trim(), display: (cs.getPropertyValue('--display') || 'Georgia, serif').trim()
  };
}

/* ---------- names ---------- */
/* the wordings of a name, longest first, without repeats: as recorded, first and last name, surname, initials */
function wordings(name: string): string[] {
  const full = name.trim().replace(/\s+/g, ' ');
  const bare = full.replace(/[“"(][^”")]*[”")]\s*/g, '').replace(/,? (Jr|Sr)\.?$/, '').trim().split(' ').filter(Boolean);
  const first = bare[0] || full, last = bare[bare.length - 1] || full;
  const out = [full];
  const add = (s: string): void => { if (s && out.indexOf(s) < 0 && s.length < out[out.length - 1].length) out.push(s); };
  if (bare.length > 1) add(first + ' ' + last);
  add(last);
  add((first.charAt(0) + (bare.length > 1 ? last.charAt(0) : '')).toUpperCase());
  return out;
}
/* which wording a text is: 1 full name, 2 first and last name, 3 surname, 4 initials */
function levelOf(n: Node, i: number): number {
  const t = n.texts[i];
  if (i === 0) return 1;
  if (i === n.texts.length - 1 && t.length <= 2) return 4;
  return t.indexOf(' ') > 0 ? 2 : 3;
}

export function create(o: CanopyOptions): Canopy {
  const stage = o.stage, canvas = o.canvas;
  const c2d = canvas.getContext('2d');
  if (!c2d) throw new Error('no 2D canvas');
  const ctx: CanvasRenderingContext2D = c2d;
  const reduced = o.reduced || (() => false);

  let W = 0, H = 0, dpr = 1;
  /* the people, nearest first; by id; ring by ring in order of angle; and grouped by their colours */
  let nodes: Node[] = [], root: Node | null = null, maxGen = 0;
  const byId = new Map<string, Node>();
  let rings: Node[][] = [], rad: number[] = [R0], byStyle: Node[][] = [], styles: Style[] = [];
  const styleKey = new Map<number, number>();
  /* the box around the whole chart, and the narrowest wedge, in chart units */
  let bx0 = -R0, by0 = -R0, bx1 = R0, by1 = R0, narrow = 40;
  /* the view: screen = t + k × chart; and where it is heading */
  let k = 1, tx = 0, ty = 0, kT = 1, txT = 0, tyT = 0, tau = 140, kFit = 1, kMax = 4, atFit = true;
  /* while the scale glides: the one point of the chart that is at the same place on screen before and after */
  let pivot: { wx: number; wy: number; sx: number; sy: number } | null = null;
  let thinnest = 9;
  let C = palette(), fontName = '', fontLead = '', fontYears = '';
  let sel: Node | null = null, kbd: Node | null = null, hov: Node | null = null;
  let raf = 0, last = 0, dirty = true, onScreen = true, dead = false, skipped = false, settle = 0;
  let drag: { id: number; p0: Pt; at: Pt; moved: boolean; type: string } | null = null;
  let pinch: { d0: number; k0: number; wx: number; wy: number } | null = null;
  const ptrs = new Map<number, Pt>();
  let lastTap: { t: number; p: Pt } | null = null, pickTimer = 0, hoverRaf = 0, hoverAt: Pt | null = null;
  let seen: CanopyView = { k: 0, fit: 0, max: 0, explore: false, moving: false };
  const stat: CanopyStats = { people: 0, generations: 0, wedges: 0, slivers: 0, labels: 0, ms: 0, frames: 0 };
  const placed: Placed[] = [];
  /* the rest of the people, until the chart is let alone */
  let coming: { people: CanopyPerson[]; done: () => void } | null = null, comingTimer = 0;

  /* ---------- the geometry, once per set of people ---------- */
  function setData(people: CanopyPerson[], gens?: number): void {
    lay(people, gens || 0);
    fit(true);
  }
  function lay(people: CanopyPerson[], gens: number): void {
    const at = new Map<number, Node>();
    nodes = []; byId.clear(); root = null; maxGen = 0; sel = kbd = hov = null;
    const sorted = people.slice().sort((a, b) => a.ahn - b.ahn);
    for (const p of sorted) {
      if (!(p.ahn >= 1) || byId.has(p.id)) continue;
      /* two people given the same number (two parents recorded with one sex): the second takes the other parent's place */
      let ahn = Math.floor(p.ahn);
      if (at.has(ahn)) { if (ahn > 1 && !at.has(ahn ^ 1)) ahn ^= 1; else continue; }
      const kid = ahn > 1 ? at.get(Math.floor(ahn / 2)) || null : null;
      if (ahn > 1 && !kid) continue;
      const gen = kid ? kid.gen + 1 : 0;
      const n: Node = {
        p, ahn, gen, kid, pa: null, ma: null, w: 1, a0: 0, a1: 0, ri: 0, ro: 0, x0: 0, y0: 0, x1: 0, y1: 0,
        half: 2, hue: 0, grade: p.lead ? 3 : p.status === 'confirmed' ? 0 : p.status === 'probable' ? 1 : 2, si: 0,
        texts: wordings(p.name), tw: [], yw: -1, vis: 0, along: 0, across: 0, lit: false, said: -1
      };
      n.tw = n.texts.map(() => -1);
      if (kid) { if (ahn % 2) kid.ma = n; else kid.pa = n; n.half = kid.half === 2 ? ahn % 2 : kid.half; }
      at.set(ahn, n); byId.set(p.id, n); nodes.push(n);
      if (!kid) root = n;
      if (gen > maxGen) maxGen = gen;
    }
    maxGen = max(maxGen, gens);
    /* the lines behind each person (leaves count one; a lone parent's missing partner counts a little, as the gap does) */
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i], w = (n.pa ? n.pa.w : 0) + (n.ma ? n.ma.w : 0) + (!n.pa !== !n.ma ? 0.4 : 0);
      n.w = max(1, w);
    }
    /* rings: the first three generations wide enough to carry a name even when a deep tree is seen whole on a
       phone, then narrower, and past the ninth as thin as the count asks */
    const thin = clamp((700 - (R0 + BANDS[0] * 3 + BANDS[1] * 3 + BANDS[2] * 3)) / max(1, maxGen - 9), 9, 22);
    /* a tree that stops early has the room for wider rings further out */
    const second = maxGen <= 6 ? 60 : BANDS[1], third = maxGen <= 9 ? BANDS[1] : BANDS[2];
    rad = [R0];
    for (let g = 1; g <= maxGen + 1; g++) rad[g] = rad[g - 1] + (g <= 3 ? BANDS[0] : g <= 6 ? second : g <= 9 ? third : thin);
    /* angles: a person's wedge is shared between the parents by the lines behind each; a parent not found leaves a gap */
    rings = []; for (let g = 0; g <= maxGen; g++) rings.push([]);
    const hues: Map<string, number>[] = [new Map(), new Map()];
    bx0 = -R0; by0 = -R0; bx1 = R0; by1 = R0; narrow = 40; thinnest = BANDS[0];
    if (root) { root.a0 = -FAN; root.a1 = FAN; root.ri = 0; root.ro = R0; root.x0 = root.y0 = -R0; root.x1 = root.y1 = R0; rings[0].push(root); }
    for (const n of nodes) {
      if (n !== root) {
        n.ri = rad[n.gen]; n.ro = rad[n.gen + 1];
        box(n);
        rings[n.gen].push(n);
        const list = hues[n.half], g = n.p.group || '';
        let h = list.get(g);
        if (h === undefined) { h = list.size; list.set(g, h); }
        n.hue = h;
        bx0 = min(bx0, n.x0); by0 = min(by0, n.y0); bx1 = max(bx1, n.x1); by1 = max(by1, n.y1);
        narrow = min(narrow, (n.a1 - n.a0) * (n.ri + n.ro) / 2); thinnest = min(thinnest, n.ro - n.ri);
      }
      if (!n.pa && !n.ma) continue;
      const wp = n.pa ? n.pa.w : 0.4, wm = n.ma ? n.ma.w : 0.4;
      let share = wp / (wp + wm);
      /* at the centre neither half is squeezed out by the other, and a whole side not yet found stays plain to see */
      if (n === root) share = n.pa && n.ma ? clamp(share, 0.38, 0.62) : clamp(share, 0.25, 0.75);
      const mid = n.a0 + (n.a1 - n.a0) * share;
      if (n.pa) { n.pa.a0 = n.a0; n.pa.a1 = mid; }
      if (n.ma) { n.ma.a0 = mid; n.ma.a1 = n.a1; }
    }
    for (const r of rings) r.sort((a, b) => a.a0 - b.a0);
    /* room for the generations still to come: the whole fan */
    if (gens) { const r = rad[maxGen + 1]; bx0 = -r; bx1 = r; by0 = -r; by1 = max(R0, -r * cos(FAN)); }
    stat.people = nodes.length; stat.generations = maxGen;
    restyle();
    measure();
  }
  /* someone is touching the chart, or it is still gliding (a chart nobody can see does not glide on: it is not waited for) */
  function busy(): boolean { return ptrs.size > 0 || (onScreen && !document.hidden && (moving() || (!!lastTap && performance.now() - lastTap.t < 340))); }
  function fill(people: CanopyPerson[]): Promise<void> {
    return new Promise((done) => {
      if (dead) { done(); return; }
      if (coming) coming.done();
      coming = { people, done };
      settleComing();
    });
  }
  function settleComing(): void {
    clearTimeout(comingTimer);
    if (!coming) return;
    if (busy()) { comingTimer = window.setTimeout(settleComing, 100); return; }
    const { people, done } = coming, chosen = sel && sel.p.id, marked = kbd && kbd.p.id, whole = atFit, at = whole ? null : spotHeld();
    coming = null;
    lay(people, 0);
    select(chosen ? byId.get(chosen) || null : null);
    kbd = marked ? byId.get(marked) || null : null;
    const n = at && byId.get(at.id);
    if (at && n) {
      limits();
      const k1 = clamp(k, kFit, kMax), a = n.a0 + (n.a1 - n.a0) * at.along, r = n === root ? at.out * R0 : n.ri + (n.ro - n.ri) * at.out;
      go(k1, at.x - k1 * r * sin(a), at.y + k1 * r * cos(a), 1, true);
    } else fit();
    if (hoverAt) hov = hit(hoverAt[0], hoverAt[1]);
    done();
  }
  /* What must not move when the wedges are laid out again: the chosen person if they are in view, else the one the
     keyboard is on, else whoever is under the pointer or nearest the middle of the stage. Who, how far along and out in
     their wedge, and where on the stage that is. */
  function spotHeld(): { id: string; along: number; out: number; x: number; y: number } | null {
    for (const n of [sel, kbd]) {
      const p = n && centre(n, k, tx, ty);
      if (n && p && p[0] >= 0 && p[0] <= W && p[1] >= 0 && p[1] <= H) return n === root ? { id: n.p.id, along: 0.5, out: 0, x: p[0], y: p[1] } : { id: n.p.id, along: 0.5, out: 0.5, x: p[0], y: p[1] };
    }
    const x = hoverAt ? hoverAt[0] : W / 2, y = hoverAt ? hoverAt[1] : H / 2, wx = (x - tx) / k, wy = (y - ty) / k, on = hit(x, y);
    if (on && on !== root) return { id: on.p.id, along: (Math.atan2(wx, -wy) - on.a0) / (on.a1 - on.a0), out: (sqrt(wx * wx + wy * wy) - on.ri) / (on.ro - on.ri), x, y };
    let best: Node | null = null, far = Infinity, bp: Pt = [0, 0];
    for (const n of nodes) { const p = centre(n, k, tx, ty), d = gap(p, [x, y]); if (d < far) { far = d; best = n; bp = p; } }
    return best && { id: best.p.id, along: 0.5, out: best === root ? 0 : 0.5, x: bp[0], y: bp[1] };
  }
  /* the box around a wedge: its corners, and where it crosses straight up, down, left or right */
  function box(n: Node): void {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (r: number, a: number): void => { const x = r * sin(a), y = -r * cos(a); if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
    add(n.ri, n.a0); add(n.ri, n.a1); add(n.ro, n.a0); add(n.ro, n.a1);
    for (const a of [-PI, -PI / 2, 0, PI / 2, PI]) if (a > n.a0 && a < n.a1) add(n.ro, a);
    n.x0 = x0; n.y0 = y0; n.x1 = x1; n.y1 = y1;
  }

  /* ---------- colours: by half and family line, paler by grade; the type takes whichever of the page's inks reads best ---------- */
  function restyle(): void {
    C = palette();
    styles = []; byStyle = []; styleKey.clear();
    const base: Rgb[] = [C.oak, C.autumn], white: Rgb = [255, 255, 255];
    for (const n of nodes) {
      const key = n === root ? -1 : n.half * 10000 + (n.hue % HUES[n.half].length) * 10 + n.grade;
      let si = styleKey.get(key);
      if (si === undefined) {
        si = styles.length; styleKey.set(key, si); byStyle.push([]);
        if (n === root) styles.push({ fill: rgba(C.acornWash), edge: rgba(C.acorn), text: rgba(C.ink), lead: false });
        else {
          const sl = satLight(base[n.half]), tone = hsl(HUES[n.half][n.hue % HUES[n.half].length], sl[0], sl[1]), fill = mix(C.surface, tone, GRADE_ALPHA[n.grade]);
          const inks: Rgb[] = [white, C.ink, C.paper];
          let text = inks[0];
          for (const c of inks) if (contrast(c, fill) > contrast(text, fill) + 0.01) text = c;
          styles.push({ fill: rgba(fill), edge: n.grade === 3 ? rgba(tone) : rgba(C.surface), text: rgba(text), lead: n.grade === 3 });
        }
      }
      n.si = si; byStyle[si].push(n);
    }
    fontName = '500 ' + TYPE + 'px ' + C.ui; fontLead = 'italic 500 ' + TYPE + 'px ' + C.ui; fontYears = '400 ' + TYPE_YEARS + 'px ' + C.ui;
    invalidate();
  }
  /* the width of every wording, measured in the face it is written in (again once the web fonts have arrived) */
  function measure(): void {
    let f = '';
    for (const n of nodes) {
      const want = n.grade === 3 ? fontLead : fontName;
      if (f !== want) { ctx.font = want; f = want; }
      for (let i = 0; i < n.texts.length; i++) n.tw[i] = ctx.measureText(n.texts[i]).width;
    }
    ctx.font = fontYears;
    for (const n of nodes) n.yw = n.p.years ? ctx.measureText(n.p.years).width : 0;
    invalidate();
  }

  /* ---------- the view ---------- */
  function limits(): void {
    const m = 10, bw = bx1 - bx0, bh = by1 - by0;
    kFit = max(0.02, min((W - 2 * m) / bw, (H - 2 * m) / bh, 2.2));
    /* far enough in that the narrowest wedge can carry a name across it and the thinnest ring a whole one, and never less than four times "Fit" */
    kMax = max(kFit * 4, min(64, max(3, 20 / max(0.01, narrow), 120 / thinnest)));
  }
  /* where the chart may sit at a scale: centred while it is smaller than the stage, and never further off than a third of the stage showing */
  function hold(kk: number, x: number, y: number): Pt {
    const one = (t: number, b0: number, b1: number, V: number): number => {
      const S = (b1 - b0) * kk;
      if (S <= V) return (V - S) / 2 - b0 * kk;
      const m = V * 0.35;
      return clamp(t, V - m - b1 * kk, m - b0 * kk);
    };
    return [one(x, bx0, bx1, W), one(y, by0, by1, H)];
  }
  function go(kk: number, x: number, y: number, ms: number, jump?: boolean): void {
    kT = clamp(kk, kFit, kMax);
    const t = hold(kT, x, y);
    txT = t[0]; tyT = t[1]; tau = ms; atFit = kT <= kFit * 1.0001;
    if (jump || reduced()) { k = kT; tx = txT; ty = tyT; }
    /* a change of scale glides about the point that does not move, so zooming in and out are equally quick */
    if (abs(kT - k) > k * 1e-6) { const wx = (txT - tx) / (k - kT), wy = (tyT - ty) / (k - kT); pivot = { wx, wy, sx: tx + k * wx, sy: ty + k * wy }; } else pivot = null;
    invalidate();
  }
  function fit(jump?: boolean): void { limits(); go(kFit, 0, 0, 180, jump); }
  /* zoom so that the chart point under p stays under p */
  function zoomAbout(p: Pt, kk: number, ms: number, jump?: boolean): void {
    const k1 = clamp(kk, kFit, kMax), wx = (p[0] - tx) / k, wy = (p[1] - ty) / k;
    go(k1, p[0] - k1 * wx, p[1] - k1 * wy, ms, jump);
  }
  function zoomBy(f: number): void { zoomAbout([W / 2, H / 2], kT * f, 150); }
  function zoomNode(n: Node): void {
    if (n === root) { fit(); return; }
    const want = min(0.55 * W / max(1, n.x1 - n.x0), 0.55 * H / max(1, n.y1 - n.y0));
    let k1 = clamp(want, kFit, kMax);
    if (k1 < kT * 1.15) k1 = min(kMax, kT * 1.8);
    go(k1, W / 2 - k1 * (n.x0 + n.x1) / 2, H / 2 - k1 * (n.y0 + n.y1) / 2, 200);
  }
  /* the middle of a wedge on the canvas, for a view */
  function centre(n: Node, kk: number, x: number, y: number): Pt {
    if (n === root) return [x, y];
    const a = (n.a0 + n.a1) / 2, r = (n.ri + n.ro) / 2 * kk;
    return [x + r * sin(a), y - r * cos(a)];
  }
  function reveal(n: Node, bottom: number): void {
    const p = centre(n, kT, txT, tyT), m = min(36, W / 6, H / 6), y1 = max(m, H - m - bottom);
    const dx = p[0] < m ? m - p[0] : p[0] > W - m ? W - m - p[0] : 0, dy = p[1] < m ? m - p[1] : p[1] > y1 ? y1 - p[1] : 0;
    if (dx || dy) go(kT, txT + dx, tyT + dy, 160);
  }
  function view(): CanopyView { return { k, fit: kFit, max: kMax, explore: kT > kFit * 1.02, moving: moving() }; }
  function tell(): void {
    const v = view();
    if (abs(v.k - seen.k) < 1e-6 && v.fit === seen.fit && v.max === seen.max && v.explore === seen.explore) return;
    seen = v;
    if (o.onView) o.onView(v);
  }

  /* ---------- the frame loop: runs only while something is moving ---------- */
  function wake(): void { if (!raf && !dead) raf = requestAnimationFrame(frame); }
  function invalidate(): void { dirty = true; wake(); }
  function moving(): boolean { return !!drag || !!pinch || k !== kT || tx !== txT || ty !== tyT; }
  function frame(ts: number): void {
    raf = 0;
    if (dead) return;
    if (!canvas.isConnected) { destroy(); return; }
    const dt = last ? min(64, ts - last) : 16;
    last = ts;
    const going = step(dt);
    if (dirty && onScreen && W) { draw(going || !!drag || !!pinch); dirty = false; }
    if (going && onScreen && !document.hidden) wake(); else last = 0;
  }
  function step(dt: number): boolean {
    if (k === kT && tx === txT && ty === tyT) return false;
    const e = reduced() ? 1 : 1 - exp(-dt / tau);
    if (pivot) { k *= Math.pow(kT / k, e); tx = pivot.sx - k * pivot.wx; ty = pivot.sy - k * pivot.wy; }
    else { tx += (txT - tx) * e; ty += (tyT - ty) * e; }
    if (abs(kT - k) < kT * 0.004 && abs(txT - tx) < 0.5 && abs(tyT - ty) < 0.5) { k = kT; tx = txT; ty = tyT; pivot = null; }
    dirty = true;
    return k !== kT || tx !== txT || ty !== tyT;
  }

  /* ---------- drawing ---------- */
  function wedge(n: Node): void {
    const ri = n.ri * k, ro = n.ro * k;
    ctx.moveTo(tx + ri * sin(n.a0), ty - ri * cos(n.a0));
    ctx.arc(tx, ty, ri, n.a0 - PI / 2, n.a1 - PI / 2, false);
    ctx.arc(tx, ty, ro, n.a1 - PI / 2, n.a0 - PI / 2, true);
    ctx.closePath();
  }
  /* what of each wedge this frame draws: nothing (off screen), a line (narrower than a pixel or so), a shape, a shape with its edge */
  function sort(): void {
    const vx0 = -tx / k, vy0 = -ty / k, vx1 = (W - tx) / k, vy1 = (H - ty) / k;
    let shapes = 0, lines = 0;
    for (const n of nodes) {
      n.vis = 0; n.said = -1;
      if (n === root) continue;
      if (n.x1 < vx0 || n.x0 > vx1 || n.y1 < vy0 || n.y0 > vy1) continue;
      n.along = (n.a1 - n.a0) * (n.ri + n.ro) / 2 * k; n.across = (n.ro - n.ri) * k;
      if (n.across < 0.3) continue;
      if (n.along < 1.2 || shapes >= SHAPES) { n.vis = 1; lines++; } else { n.vis = n.along < 5 || n.across < 3 ? 2 : 3; shapes++; }
    }
    stat.wedges = shapes; stat.slivers = lines;
  }
  function paint(only: boolean): void {
    ctx.lineJoin = 'round';
    for (let si = 0; si < styles.length; si++) {
      const s = styles[si], list = byStyle[si];
      if (list[0] === root) continue;
      let any = false;
      ctx.beginPath();
      for (const n of list) { if (n.vis === 3 && (!only || n.lit)) { wedge(n); any = true; } }
      if (any) {
        ctx.fillStyle = s.fill; ctx.fill();
        if (s.lead) { ctx.setLineDash([3, 3]); ctx.lineWidth = 1.2; ctx.strokeStyle = s.edge; ctx.stroke(); ctx.setLineDash([]); }
        else { ctx.lineWidth = 1.2; ctx.strokeStyle = s.edge; ctx.stroke(); }
      }
      any = false;
      ctx.beginPath();
      for (const n of list) { if (n.vis === 2 && (!only || n.lit)) { wedge(n); any = true; } }
      if (any) { ctx.fillStyle = s.lead ? s.edge : s.fill; ctx.globalAlpha = s.lead ? 0.45 : 1; ctx.fill(); ctx.globalAlpha = 1; }
      any = false;
      ctx.beginPath();
      for (const n of list) {
        if (n.vis !== 1 || (only && !n.lit)) continue;
        const a = (n.a0 + n.a1) / 2, sa = sin(a), ca = cos(a);
        ctx.moveTo(tx + n.ri * k * sa, ty - n.ri * k * ca); ctx.lineTo(tx + n.ro * k * sa, ty - n.ro * k * ca); any = true;
      }
      if (any) { ctx.strokeStyle = s.lead ? s.edge : s.fill; ctx.lineWidth = 1; ctx.globalAlpha = s.lead ? 0.5 : 0.9; ctx.stroke(); ctx.globalAlpha = 1; }
    }
  }
  /* The box of a name inside a wedge: `across` pixels along the ring by `out` pixels along the radius, kept PAD
     clear of both arcs and both sides. → how far from the centre its middle may go (seatLo to seatHi), false when it does not fit. */
  let seatLo = 0, seatHi = 0;
  function seat(n: Node, across: number, out: number): boolean {
    const Ri = n.ri * k + PAD, Ro = n.ro * k - PAD, hw = across / 2;
    if (Ro <= hw) return false;
    const hi = sqrt(Ro * Ro - hw * hw) - out / 2;
    let lo = Ri + out / 2;
    const half = (n.a1 - n.a0) / 2;
    /* the inner corners are the ones nearest the sides: each must lie PAD inside the side's line */
    if (half < PI / 2) lo = max(lo, (PAD + hw * cos(half)) / sin(half) + out / 2);
    if (lo > hi) return false;
    seatLo = lo; seatHi = hi;
    return true;
  }
  /* the longest wording that fits, along the ring (it reads level at the top of the fan) or across it */
  function choose(n: Node, into: Placed): boolean {
    if (n.across < LINE + 2 * PAD - 4 && n.along < LINE + 2 * PAD - 4) return false;
    const tryBox = (w: number, h: number, level: number, two: boolean): boolean => {
      let radial = false;
      if (!seat(n, w, h)) { if (!seat(n, h, w)) return false; radial = true; }
      into.n = n; into.level = level; into.w = w; into.h = h; into.two = two; into.radial = radial; into.lo = seatLo; into.hi = seatHi;
      return true;
    };
    if (n.yw > 0 && tryBox(max(n.tw[0], n.yw), LINE * 2 - 2, 0, true)) return true;
    for (let i = 0; i < n.texts.length; i++) if (tryBox(n.tw[i], LINE, i + 1, false)) return true;
    return false;
  }
  /* Where in its wedge a name goes: the middle, unless the middle is out of view. Then it slides towards the part
     of the wedge the stage shows, as far as its box stays inside the wedge (the wedge always wins): zoomed far
     in, a wide wedge still says whose it is. Found by stepping between the two limits: into the stage, back into
     the wedge, a few times. → false when the edge of the stage would still cut the name: it is left out until
     the wedge has come far enough into view (a name the stage could never hold whole is written all the same). */
  function settleIn(q: Placed): boolean {
    const n = q.n, across = q.radial ? q.h : q.w, out = q.radial ? q.w : q.h, hw = across / 2, mid = (n.a0 + n.a1) / 2, tight = (n.a1 - n.a0) / 2 < PI / 2;
    let r = clamp((n.ri + n.ro) / 2 * k, q.lo, q.hi), a = mid, whole = true;
    /* the fan stops a little past the horizontal, so a name along the ring is never upside down: it is turned with its place and no further */
    const turn = (at: number): number => (q.radial ? (mid < 0 ? at + PI / 2 : at - PI / 2) : at);
    for (let i = 0; i < 5 && tight; i++) {
      const rot = turn(a), c = abs(cos(rot)), sn = abs(sin(rot)), ex = c * q.w / 2 + sn * q.h / 2 + 3, ey = sn * q.w / 2 + c * q.h / 2 + 3;
      if (2 * ex >= W || 2 * ey >= H) { whole = true; break; }
      const x = tx + r * sin(a), y = ty - r * cos(a), X = clamp(x, ex, W - ex), Y = clamp(y, ey, H - ey);
      whole = abs(X - x) < 0.5 && abs(Y - y) < 0.5;
      if (whole) break;
      const dx = X - tx, dy = Y - ty;
      r = clamp(sqrt(dx * dx + dy * dy), q.lo, q.hi);
      /* the angle the box needs on each side of its middle at this distance: its inner corners against the wedge's sides */
      const d = max(1, r - out / 2), need = Math.atan2(hw, d) + Math.asin(min(1, PAD / sqrt(hw * hw + d * d)));
      a = n.a0 + need <= n.a1 - need ? clamp(Math.atan2(dx, -dy), n.a0 + need, n.a1 - need) : mid;
    }
    q.r = r; q.a = a; q.rot = turn(a);
    return whole;
  }
  function blank(n: Node): Placed { return { n, level: 0, r: 0, a: 0, rot: 0, w: 0, h: 0, two: false, radial: false, lo: 0, hi: 0 }; }
  function names(only: boolean, budget: number): number {
    let count = 0;
    for (const n of nodes) {
      if (n.vis !== 3 || (only && !n.lit)) continue;
      if (count >= budget) { skipped = true; break; }
      const slot = placed[count] || (placed[count] = blank(n));
      if (choose(n, slot) && settleIn(slot)) { n.said = slot.level; count++; }
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    /* upright names, then the leads' slanted ones, then the years: three changes of face a frame */
    for (let pass = 0; pass < 3; pass++) {
      ctx.font = pass === 0 ? fontName : pass === 1 ? fontLead : fontYears;
      for (let i = 0; i < count; i++) {
        const q = placed[i], n = q.n, lead = n.grade === 3;
        if (pass === 2 ? !q.two : (pass === 1) !== lead) continue;
        const x = tx + q.r * sin(q.a), y = ty - q.r * cos(q.a), c = cos(q.rot) * dpr, s = sin(q.rot) * dpr;
        ctx.setTransform(c, s, -s, c, x * dpr, y * dpr);
        ctx.fillStyle = styles[n.si].text;
        if (pass === 2) { ctx.globalAlpha = 0.85; ctx.fillText(n.p.years, 0, LINE / 2 - 0.5); ctx.globalAlpha = 1; }
        else ctx.fillText(q.level === 0 ? n.texts[0] : n.texts[q.level - 1], 0, q.two ? -LINE / 2 + 1.5 : 0.5);
      }
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return count;
  }
  /* the person at the centre: their name on two lines when the disc holds it, else what does */
  function disc(): void {
    if (!root) return;
    const r = R0 * k - 2;
    ctx.beginPath(); ctx.arc(tx, ty, max(1, r), 0, 2 * PI);
    ctx.fillStyle = rgba(C.acornWash); ctx.fill(); ctx.strokeStyle = rgba(C.acorn); ctx.lineWidth = 1.5; ctx.stroke();
    /* first and last name on two lines, else the first name, else the initials */
    const bare = root.p.name.replace(/[“"(][^”")]*[”")]\s*/g, '').replace(/,? (Jr|Sr)\.?$/, '').trim().split(/\s+/).filter(Boolean);
    const first = bare[0] || '', lastName = bare.length > 1 ? bare[bare.length - 1] : '';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = rgba(C.ink);
    const holds = (w: number, h: number): boolean => sqrt(w * w + h * h) / 2 <= r - 2.5;
    if (lastName) for (const size of [19, 16, 13.5]) {
      ctx.font = '400 ' + size + 'px ' + C.display;
      if (holds(max(ctx.measureText(first).width, ctx.measureText(lastName).width), size * 2.1)) { ctx.fillText(first, tx, ty - size * 0.55); ctx.fillText(lastName, tx, ty + size * 0.6); return; }
    }
    for (const size of [19, 16, 13.5]) {
      ctx.font = '400 ' + size + 'px ' + C.display;
      if (holds(ctx.measureText(first).width, size)) { ctx.fillText(first, tx, ty + 1); return; }
    }
    ctx.font = '500 11px ' + C.ui;
    const ini = (first.charAt(0) + lastName.charAt(0)).toUpperCase();
    if (holds(ctx.measureText(ini).width, 9)) ctx.fillText(ini, tx, ty + 0.5);
  }
  /* a ring round one wedge; a wedge too small to see gets a circle round it as well */
  function ringed(n: Node, colour: string, width: number): void {
    const p = centre(n, k, tx, ty);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    if (n === root) ctx.arc(tx, ty, max(2, R0 * k - 2), 0, 2 * PI); else if (n.vis >= 2) wedge(n);
    if (n !== root && (n.vis < 2 || n.along < 12 || n.across < 12)) { ctx.moveTo(p[0] + 11, p[1]); ctx.arc(p[0], p[1], 11, 0, 2 * PI); }
    ctx.strokeStyle = rgba(C.surface); ctx.lineWidth = width + 2.5; ctx.stroke();
    ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.stroke();
  }
  /* the name of the person the keyboard or the pointer is on, in a small box beside the wedge, wrapped rather than cut */
  function tag(n: Node): void {
    const p = centre(n, k, tx, ty), lines: string[] = [], wmax = max(60, W - 28);
    ctx.font = '600 12.5px ' + C.ui;
    let cur = '';
    for (const word of n.p.name.split(/\s+/)) {
      const next = cur ? cur + ' ' + word : word;
      if (cur && ctx.measureText(next).width > wmax) { lines.push(cur); cur = word; } else cur = next;
    }
    if (cur) lines.push(cur);
    let w = 0;
    for (const l of lines) w = max(w, ctx.measureText(l).width);
    ctx.font = '400 12px ' + C.ui;
    if (n.p.years) w = max(w, ctx.measureText(n.p.years).width);
    w = min(w, wmax);
    const rows = lines.length + (n.p.years ? 1 : 0), bw = w + 16, bh = rows * 16 + 10, off = n === root ? R0 * k : min(n.across / 2, 60) + 12;
    const x = clamp(p[0] - bw / 2, 4, max(4, W - bw - 4));
    let y = p[1] - off - bh;
    if (y < 4) y = min(H - bh - 4, p[1] + off);
    y = clamp(y, 4, max(4, H - bh - 4));
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, bw, bh, 7); else ctx.rect(x, y, bw, bh);
    ctx.fillStyle = rgba(C.ink); ctx.fill();
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = rgba(C.paper);
    ctx.font = '600 12.5px ' + C.ui;
    lines.forEach((l, i) => { ctx.fillText(l, x + 8, y + 13 + i * 16, bw - 16); });
    if (n.p.years) { ctx.font = '400 12px ' + C.ui; ctx.globalAlpha = 0.8; ctx.fillText(n.p.years, x + 8, y + 13 + lines.length * 16); ctx.globalAlpha = 1; }
  }
  function draw(fast: boolean): void {
    const t0 = performance.now();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    skipped = false;
    if (!root) return;
    sort();
    /* a faint arc at the outside of each generation, so that an empty stretch reads as a generation not yet found */
    ctx.strokeStyle = rgba(C.rule, 0.55); ctx.lineWidth = 1;
    for (let g = 1; g <= maxGen; g++) {
      if ((rad[g + 1] - rad[g]) * k < 9) continue;
      ctx.beginPath(); ctx.arc(tx, ty, rad[g + 1] * k, -FAN - PI / 2, FAN - PI / 2); ctx.stroke();
    }
    paint(false);
    let count = names(false, fast ? LABELS_MOVING : LABELS_STILL);
    if (sel) {
      /* the rest steps back; the chosen person's line down to the centre is drawn again on top */
      ctx.fillStyle = rgba(C.surface, 0.72); ctx.fillRect(0, 0, W, H);
      paint(true);
      count = names(true, LABELS_STILL);
    }
    disc();
    if (sel) ringed(sel, rgba(C.ink), 2);
    if (hov && hov !== sel && hov !== kbd) ringed(hov, rgba(C.ink, 0.75), 1.5);
    /* a name beside the wedge only when the wedge itself does not say it in full */
    if (kbd) { ringed(kbd, rgba(C.acorn), 3); if (kbd.said < 0 || kbd.said > 1) tag(kbd); }
    else if (hov && hov !== root && (hov.said < 0 || hov.said > 1)) tag(hov);
    stat.labels = count; stat.ms = performance.now() - t0; stat.frames++;
    tell();
    /* names left out while the view moved are written once it rests */
    if (skipped && fast) { clearTimeout(settle); settle = window.setTimeout(() => { if (!dead && !moving()) invalidate(); }, 60); }
  }

  /* ---------- what is under a point: the ring by its radius, the wedge by its angle ---------- */
  function hit(x: number, y: number): Node | null {
    if (!root) return null;
    const wx = (x - tx) / k, wy = (y - ty) / k, r = sqrt(wx * wx + wy * wy);
    if (r <= R0) return root;
    if (r >= rad[rad.length - 1]) return null;
    let lo = 1, hi = rad.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (rad[m] <= r) lo = m; else hi = m; }
    const ring = rings[lo];
    if (!ring || !ring.length) return null;
    const a = Math.atan2(wx, -wy);
    let i = 0, j = ring.length - 1;
    while (i < j) { const m = (i + j + 1) >> 1; if (ring[m].a0 <= a) i = m; else j = m - 1; }
    const n = ring[i];
    return a >= n.a0 && a < n.a1 ? n : null;
  }
  /* a finger is blunter than a wedge can be thin: the nearest wedge within a few pixels counts */
  function near(p: Pt, type: string): Node | null {
    const n = hit(p[0], p[1]);
    if (n || type === 'mouse') return n;
    for (const d of [[-6, 0], [6, 0], [0, -6], [0, 6], [-5, -5], [5, -5], [-5, 5], [5, 5]]) { const q = hit(p[0] + d[0], p[1] + d[1]); if (q) return q; }
    return null;
  }

  /* ---------- the chosen and the marked person ---------- */
  function select(n: Node | null): void {
    if (sel === n) return;
    sel = n;
    for (const q of nodes) q.lit = false;
    for (let q: Node | null = n; q; q = q.kid) q.lit = true;
    invalidate();
  }

  /* ---------- pointers ---------- */
  function pos(e: { clientX: number; clientY: number }): Pt { const b = canvas.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }
  function two(): [Pt, Pt] | null { const ps = Array.from(ptrs.values()); return ps.length < 2 ? null : [ps[0], ps[1]]; }
  function gap(a: Pt, b: Pt): number { return sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1])); }
  function onDown(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    const p = pos(e);
    ptrs.set(e.pointerId, p);
    /* whatever was gliding stops where it is */
    kT = k; txT = tx; tyT = ty;
    if (ptrs.size === 1) drag = { id: e.pointerId, p0: p, at: p, moved: false, type: e.pointerType };
    else if (ptrs.size === 2) {
      const ab = two();
      if (!ab) return;
      const mx = (ab[0][0] + ab[1][0]) / 2, my = (ab[0][1] + ab[1][1]) / 2;
      pinch = { d0: max(10, gap(ab[0], ab[1])), k0: k, wx: (mx - tx) / k, wy: (my - ty) / k };
      drag = null; clearHover(); canvas.classList.remove('dragging');
    }
  }
  function onMove(e: PointerEvent): void {
    const p = pos(e);
    if (!ptrs.has(e.pointerId)) { if (e.pointerType === 'mouse') { hoverAt = p; if (!hoverRaf) hoverRaf = requestAnimationFrame(doHover); } return; }
    ptrs.set(e.pointerId, p);
    if (pinch) {
      /* two fingers: the point of the chart between them stays between them, and their spread sets the scale */
      const ab = two(); if (!ab) return;
      const k1 = clamp(pinch.k0 * gap(ab[0], ab[1]) / pinch.d0, kFit, kMax), mx = (ab[0][0] + ab[1][0]) / 2, my = (ab[0][1] + ab[1][1]) / 2;
      go(k1, mx - k1 * pinch.wx, my - k1 * pinch.wy, 1, true);
      return;
    }
    if (!drag || drag.id !== e.pointerId) return;
    if (!drag.moved) {
      if (gap(p, drag.p0) < (drag.type === 'mouse' ? 4 : 8)) return;
      drag.moved = true; drag.at = p; clearHover(); canvas.classList.add('dragging');
    }
    go(k, tx + p[0] - drag.at[0], ty + p[1] - drag.at[1], 1, true);
    drag.at = p;
  }
  function onUp(e: PointerEvent): void {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* it was never captured */ }
    if (pinch) {
      /* the finger that stays goes on moving the chart; lifting it is not a tap */
      pinch = null;
      const rest = Array.from(ptrs.entries())[0];
      if (rest) drag = { id: rest[0], p0: rest[1], at: rest[1], moved: true, type: e.pointerType };
      invalidate();
      return;
    }
    const d = drag; drag = null; canvas.classList.remove('dragging');
    if (!d || d.id !== e.pointerId) return;
    if (d.moved) { invalidate(); return; }
    tap(d.p0, e.pointerType, e.timeStamp);
  }
  function onCancel(e: PointerEvent): void {
    /* the browser took the gesture (the page is scrolling) */
    ptrs.delete(e.pointerId);
    drag = null; pinch = null; canvas.classList.remove('dragging');
    invalidate();
  }
  function pick(n: Node | null, type: string): void { if (o.onPick) o.onPick(n ? n.p.id : null, type); }
  function tap(p: Pt, type: string, t: number): void {
    const n = near(p, type);
    clearTimeout(pickTimer);
    if (lastTap && t - lastTap.t < 340 && gap(p, lastTap.p) < 28) {
      /* the second tap of two: zoom to the person (the centre: back to the whole chart; an empty part: closer, there) */
      lastTap = null;
      if (n) { zoomNode(n); select(n); pick(n, type); } else zoomAbout(p, kT * 2, 200);
      return;
    }
    lastTap = { t, p };
    select(n);
    const wait = n && o.tapDelay ? o.tapDelay(type) : 0;
    if (wait > 0) pickTimer = window.setTimeout(() => { if (!dead) pick(n, type); }, wait); else pick(n, type);
  }
  function clearHover(): void { hoverAt = null; if (hov) { hov = null; invalidate(); } canvas.classList.remove('pick'); }
  function doHover(): void {
    hoverRaf = 0;
    if (dead || drag || pinch || !hoverAt) return;
    const n = hit(hoverAt[0], hoverAt[1]);
    if (n !== hov) { hov = n; invalidate(); }
    canvas.classList.toggle('pick', !!n);
  }
  function onLeave(e: PointerEvent): void { if (e.pointerType === 'mouse') clearHover(); }
  /* Two fingers always belong to the chart. While it is at "Fit" the canvas lets the browser scroll the page for
     one finger (touch-action: pan-y); a second finger must not be taken for a scroll as well. */
  function onTouch(e: TouchEvent): void { if (e.touches.length > 1 && e.cancelable) e.preventDefault(); }
  function onWheel(e: WheelEvent): void {
    /* the page scrolls past the chart unless the chart has been clicked into or zoomed (or it is a pinch on a trackpad) */
    const mine = kT > kFit * 1.02 || document.activeElement === stage || stage.contains(document.activeElement);
    if (!(e.ctrlKey || e.metaKey) && !mine) return;
    const f = exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : e.ctrlKey ? 0.012 : 0.0022)), next = clamp(kT * f, kFit, kMax);
    /* at either end the wheel is the page's again, so the chart never holds the scroll */
    if (next === kT) { if (e.ctrlKey || e.metaKey) e.preventDefault(); return; }
    e.preventDefault();
    zoomAbout(pos(e), next, 90);
  }
  function onKey(e: KeyboardEvent): void {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const key = e.key, stepBy = 80;
    let dx = 0, dy = 0;
    if (key === 'ArrowLeft') dx = stepBy; else if (key === 'ArrowRight') dx = -stepBy;
    else if (key === 'ArrowUp') dy = stepBy; else if (key === 'ArrowDown') dy = -stepBy;
    else if (key === '+' || key === '=') { zoomBy(1.4); e.preventDefault(); return; }
    else if (key === '-' || key === '_') { zoomBy(1 / 1.4); e.preventDefault(); return; }
    else if (key === 'Home' || key === '0') { fit(); e.preventDefault(); return; }
    else return;
    /* an arrow that cannot move the chart (it is all in view) is left to scroll the page */
    const t = hold(kT, txT + dx, tyT + dy);
    if (abs(t[0] - txT) < 0.5 && abs(t[1] - tyT) < 0.5) return;
    e.preventDefault();
    go(kT, t[0], t[1], 140);
  }

  /* ---------- size, visibility, theme ---------- */
  function resize(): void {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    /* two device pixels to one are as sharp as a chart needs; a phone's three would more than double the pixels to fill each frame */
    const r = min(window.devicePixelRatio || 1, 2);
    if (w === W && h === H && r === dpr) return;
    /* the same part of the chart stays in the middle; a chart that was at "Fit" stays fitted */
    const was = atFit || !W, cx = W ? (W / 2 - tx) / k : 0, cy = H ? (H / 2 - ty) / k : 0;
    W = w; H = h; dpr = r;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    limits();
    if (was) go(kFit, 0, 0, 1, true); else { const k1 = clamp(k, kFit, kMax); go(k1, W / 2 - k1 * cx, H / 2 - k1 * cy, 1, true); }
    draw(false); dirty = false;
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : null;
  if (ro) ro.observe(stage); else window.addEventListener('resize', resize);
  const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((es) => { onScreen = es[es.length - 1].isIntersecting; if (onScreen) invalidate(); }) : null;
  if (io) io.observe(stage);
  const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  if (mq && typeof mq.addEventListener === 'function') mq.addEventListener('change', restyle);
  function onVisible(): void { if (!document.hidden) invalidate(); }
  document.addEventListener('visibilitychange', onVisible);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (!dead) measure(); });

  canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointercancel', onCancel);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('touchmove', onTouch, { passive: false });
  canvas.addEventListener('wheel', onWheel, { passive: false });
  stage.addEventListener('keydown', onKey);
  resize();

  function destroy(): void {
    if (dead) return;
    dead = true; cancelAnimationFrame(raf); cancelAnimationFrame(hoverRaf); clearTimeout(pickTimer); clearTimeout(settle); clearTimeout(comingTimer);
    if (coming) { coming.done(); coming = null; }
    if (ro) ro.disconnect(); else window.removeEventListener('resize', resize);
    if (io) io.disconnect();
    if (mq && typeof mq.removeEventListener === 'function') mq.removeEventListener('change', restyle);
    document.removeEventListener('visibilitychange', onVisible);
    canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointercancel', onCancel);
    canvas.removeEventListener('pointerleave', onLeave);
    canvas.removeEventListener('touchmove', onTouch); canvas.removeEventListener('wheel', onWheel);
    stage.removeEventListener('keydown', onKey);
  }

  return {
    setData, fill,
    select(id) { select(id ? byId.get(id) || null : null); },
    mark(id) { const n = id ? byId.get(id) || null : null; if (n !== kbd) { kbd = n; invalidate(); } },
    reveal(id, bottom) { const n = byId.get(id); if (n) reveal(n, bottom || 0); },
    fit, zoomBy,
    zoomTo(id) { const n = byId.get(id); if (n) zoomNode(n); },
    view,
    spot(id) { const n = byId.get(id); if (!n) return null; const p = centre(n, kT, txT, tyT); return n === root ? { x: p[0], y: p[1], along: 2 * R0 * kT, across: 2 * R0 * kT } : { x: p[0], y: p[1], along: (n.a1 - n.a0) * (n.ri + n.ro) / 2 * kT, across: (n.ro - n.ri) * kT }; },
    stats() { return { people: stat.people, generations: stat.generations, wedges: stat.wedges, slivers: stat.slivers, labels: stat.labels, ms: stat.ms, frames: stat.frames }; },
    labels() {
      const out: CanopyLabel[] = [];
      for (let i = 0; i < stat.labels && i < placed.length; i++) {
        const q = placed[i], n = q.n, x = tx + q.r * sin(q.a), y = ty - q.r * cos(q.a);
        /* each corner of the box, turned as the text is, must be between the two arcs and the two sides */
        let inside = true;
        for (const c of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          const px = x + c[0] * q.w / 2 * cos(q.rot) - c[1] * q.h / 2 * sin(q.rot) - tx, py = y + c[0] * q.w / 2 * sin(q.rot) + c[1] * q.h / 2 * cos(q.rot) - ty;
          const r = sqrt(px * px + py * py), ang = Math.atan2(px, -py);
          if (r < n.ri * k - 0.01 || r > n.ro * k + 0.01 || ang < n.a0 - 1e-6 || ang > n.a1 + 1e-6) inside = false;
        }
        out.push({ id: n.p.id, text: q.level === 0 ? n.texts[0] + ' / ' + n.p.years : n.texts[q.level - 1], level: q.level === 0 ? 0 : levelOf(n, q.level - 1), x, y, w: q.w, h: q.h, rot: q.rot, inside });
      }
      return out;
    },
    destroy
  };
}
