/* The Places globe: an orthographic globe on a 2D canvas (d3-geo + topojson-client, no WebGL).
   It knows nothing about the family record: places.ts hands it tints and markers and is told what
   was picked. North is always up: the view is the longitude and latitude of the middle of the disc
   (globe-turn.ts, where the arithmetic is and why), a sideways drag turns the globe about its axis, a
   drag up or down tilts it, never further than TILT_MAX towards either pole, and nothing can roll it. The
   wheel (once the globe has been clicked into) or a pinch zooms; two fingers also turn and tilt; arrow keys /
   + - / Home work from the keyboard. On a touch screen a swipe that starts up or down scrolls the page
   (touch-action: pan-y, as the Home tree does). It only draws when something changed, stops when it is off
   screen, and honours prefers-reduced-motion (no easing, no inertia, no drift: jumps).

   Two ways of moving the view from outside: lookAt/zoomTo for something the member asked for (a short
   glide, or a jump), and settle for following the family as the years go by (a slow, critically damped
   approach that gives way to the hand). What to follow, and when, is the rule of follower() at the end
   of this file.

   Besides tints and markers it draws journeys as arcs (a line from the first point to the last through the
   stops, by great-circle legs: it grows from its origin in about a second, stays while it is in the data, and
   fades when it is taken out; thicker for a party of many), and sites (small square marks for places that are
   not a count of people: the battles of a war), which can be pointed at and picked like a marker.

   And homes (setHomes): a backdrop of every place a family lived, in two kinds of mark that differ in shape,
   not only in colour: a filled gold house where living relatives are now, a hollow green ring where the family
   lived before (gently larger for more people); a mark that stands for a whole region (the record names only
   the state or the country) has a dashed outline. It stays while the data of a year comes and goes, is drawn
   over the year's markers (small enough that a year's disc reads as a ring around the places lived in then),
   can be dimmed while the year moves and hidden altogether.

   This module is the only one that imports the map libraries, and places.ts loads it with import()
   when the view first needs the map: the bundler puts it, d3-geo (with d3-array) and topojson-client
   in a chunk of their own, out of the first load. */
import { geoBounds, geoCentroid, geoContains, geoDistance, geoGraticule10, geoInterpolate, geoOrthographic, geoPath } from 'd3-geo';
import type { GeoPermissibleObjects } from 'd3-geo';
import { feature, merge, mesh } from 'topojson-client';
import type { Feature, Geometry } from 'geojson';
import type { GeometryCollection, GeometryObject, MultiPolygon, Objects, Polygon, Topology } from 'topojson-specification';
import { FIRST_VIEW, FLING_EASE, TILT_MAX, apartDeg, dampStep, dragTurn, flingOf, keyTurn, lookTarget, rotation, sameTurn, towards } from './globe-turn.ts';
import type { Turn } from './globe-turn.ts';

/* places.ts measures how far apart two markers are with the same function the globe uses */
export { geoDistance };

/** [longitude, latitude] in degrees; on the canvas, [x, y] in CSS pixels */
export type LonLat = [number, number];
type Pt = [number, number];
type Vec3 = [number, number, number];
/** rotation as [lambda, phi, gamma] in degrees, as d3's projection.rotate takes it (gamma is always 0 here) */
type Euler = [number, number, number];
type Rgb = [number, number, number];
type Bounds = [[number, number], [number, number]];
/* a label's or a marker's box [x0, y0, x1, y1] and the index of the marker it belongs to (-1: a label) */
type Box = [number, number, number, number, number];

type Props = Record<string, unknown>;
/** A TopoJSON file as it is parsed (world-atlas countries-110m.json, states-10m.json). */
export type GlobeTopology = Topology<Objects<Props>>;
/** One outline of the geometry: a country or a US state. */
export type GlobeFeature = Feature<Geometry, Props | null>;
/* …with what the globe remembers about it: its country code or state code, and its bounding box */
interface Region extends GlobeFeature {
  cc?: string;
  rg?: string;
  bb?: Bounds;
}

/** How strongly a country or state is tinted: a = 0 to 1, g = the share of it that is guessed. */
export interface GlobeTint {
  a: number;
  g?: number;
}
export interface GlobeMarker {
  key: string;
  cc: string;
  rg: string;
  /** null: nowhere to put it (it is not drawn) */
  at: LonLat | null;
  n: number;
  guess?: number;
  name: string;
  /** what the place was called at the time shown, drawn as a second line under the name */
  then?: string;
}
/** A journey as a line: from the first point to the last through the others, in order, by great-circle legs. */
export interface GlobeArc {
  key: string;
  points: LonLat[];
  /** how many travelled: a party of many is a thicker line */
  n: number;
  /** not proven (a lead): a dashed line */
  dashed?: boolean;
  /** drawn whole at once, not grown (one journey on its own page) */
  still?: boolean;
}
/** A small mark for a place that is not a count of people (a battle, a site). */
export interface GlobeSite {
  key: string;
  at: LonLat;
  name: string;
  /** drawn pale: not of the year shown */
  dim?: boolean;
}
/** A place of the backdrop of homes: where living relatives are now (now > 0), or only where the family lived before. */
export interface GlobeHome {
  key: string;
  at: LonLat;
  name: string;
  /** how many living relatives are here now */
  now: number;
  /** how many others lived here at some time */
  past: number;
  /** false: the record names only the region or the country, and the mark stands in its middle */
  exact: boolean;
}
export interface GlobeData {
  /** by country code */
  fills?: Record<string, GlobeTint>;
  /** US states, by postal code */
  states?: Record<string, GlobeTint>;
  markers?: GlobeMarker[];
  /** the count the largest marker stands for */
  scale?: number;
  /** the chosen country's code */
  selected?: string | null;
  /** a path to draw under the markers: its points are joined in order by great-circle lines (the life view) */
  path?: LonLat[];
  /** journeys, drawn under the markers; one that is no longer listed fades out */
  arcs?: GlobeArc[];
  /** small marks drawn over the markers */
  sites?: GlobeSite[];
}
/** What is under the pointer, or was picked. */
export type GlobeTarget =
  | { type: 'marker'; key: string; cc: string; rg: string; name: string }
  | { type: 'site'; key: string; name: string }
  | { type: 'home'; key: string; name: string }
  | { type: 'state'; key: string; cc: 'US'; rg: string; name: string; ft: GlobeFeature }
  | { type: 'country'; key: string; cc: string; name: string; ft: GlobeFeature };

export interface GlobeOptions {
  /** the focusable box the canvas fills (keyboard, size, visibility) */
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  /** the small label */
  tip: HTMLElement;
  world: GlobeTopology;
  states?: GlobeTopology | null;
  /** a country outline → "US" ('' when it has none) */
  ccOf(feature: GlobeFeature): string;
  /** a state outline → "PA" */
  stateOf(feature: GlobeFeature): string;
  /** where a marker sits when the outline's centroid would mislead: {"GB/ENG": [lon, lat], "RU": [lon, lat]} */
  anchors?: Record<string, LonLat>;
  reduced?: () => boolean;
  /** html for the small label */
  label?: (target: GlobeTarget, pinned: boolean) => string;
  onPick?: (target: GlobeTarget | null) => void;
  onUserMove?: () => void;
  onHome?: () => void;
  pickable?: (target: GlobeTarget) => boolean;
  /** on a touch screen, the first tap on a marker already picks it (as well as showing its label) */
  tapPicks?: boolean;
}
export interface GlobeView {
  centre: LonLat;
  zoom: number;
  /** as d3 takes it; the roll is always 0 */
  rotate: Euler;
  /** the latitude of the middle of the disc: never beyond ±tiltMax */
  tilt: number;
  tiltMax: number;
  /** 0 to 1: how far the US states have come in */
  states: number;
  moving: boolean;
  /** the hand has the globe (a finger is down, it is still spinning, or it was let go a moment ago): settle waits */
  held: boolean;
}
export interface Globe {
  setData(d: GlobeData): void;
  /** where the marker of a region (or, with no region, of a country) sits; null when it cannot be placed */
  locate(cc: string, rg?: string): LonLat | null;
  zoomBy(f: number): void;
  unpin(): void;
  /** glide so that ll sits in the middle (ms = how gently); jump = no glide */
  lookAt(ll: LonLat | null, ms?: number, jump?: boolean): void;
  zoomTo(z: number, jump?: boolean): void;
  /** Drift calmly until ll sits in the middle: a critically damped approach with a long time constant (longer
      still for a long way, so it never turns fast), from rest, without overshoot, ending exactly on the target. It never moves while the member is touching or
      turning the globe, nor for a short time after; a turn, a pinch or a zoom by hand cancels it. zoomMax:
      zoom out (never in) to at most this. Nothing happens with reduced motion: use lookAt for a jump. */
  settle(ll: LonLat | null, zoomMax?: number): void;
  highlight(key: string | null | undefined): void;
  view(): GlobeView;
  /** where a marker is on the canvas right now (for tests and for placing things beside it) */
  spot(key: string): { x: number; y: number; r: number } | null;
  project(ll: LonLat): Pt | null;
  /** the arcs on the globe now: how much of each is drawn (0 to 1) and how strongly (0 to 1, fading when it has been taken out) */
  arcs(): { key: string; drawn: number; alpha: number; n: number }[];
  /** the backdrop of homes: replaced whole (it does not change with the year) */
  setHomes(list: GlobeHome[]): void;
  /** shown or not; dim: drawn pale (while the year is moving) */
  homesShown(on: boolean, dim?: boolean): void;
  /** where a home's mark is on the canvas now (for tests), and how strongly the backdrop is drawn */
  homeSpot(key: string): { x: number; y: number; r: number; alpha: number } | null;
  /** turn to a home and open its label, as a click on it would (from the list beside the globe) */
  showHome(key: string): void;
  /** the label that is open is written again (it may have changed: "show all") */
  retip(): void;
  destroy(): void;
}

/* a tint on its way to its target: v = shown now, t = target */
interface Fill {
  v: number;
  t: number;
  g: number;
  ft: Region;
  us?: boolean;
  st?: boolean;
}
/* a marker: v = the count shown now, t = the count it is heading for; sx, sy, sr, fade = where it was last drawn */
interface Mark {
  v: number;
  t: number;
  key: string;
  cc: string;
  rg: string;
  at: LonLat | null;
  n: number;
  guess: number;
  name: string;
  then: string;
  vis: boolean;
  sx: number;
  sy: number;
  sr: number;
  fade: number;
}
/* a journey on its way to being drawn: the route sampled along its great-circle legs (pts) with the distance
   run at each sample (cum, radians), v = how much of it is drawn (0 to 1), a = how strongly, t = 1 while listed */
interface Arc {
  key: string;
  sig: string;
  pts: LonLat[];
  cum: number[];
  total: number;
  n: number;
  dashed: boolean;
  v: number;
  a: number;
  t: number;
}
interface Site {
  key: string;
  at: LonLat;
  name: string;
  dim: boolean;
  vis: boolean;
  sx: number;
  sy: number;
}
/* a home of the backdrop, and where it was last drawn */
interface Home extends GlobeHome {
  vis: boolean;
  sx: number;
  sy: number;
  sr: number;
}
/* one finger or the mouse turning the globe: where it went down, where it was at the last move, and the last few moves (for a fling) */
interface Drag {
  id: number;
  p0: Pt;
  last: Pt;
  moved: boolean;
  /* a finger that set off up or down: the page is scrolling, and this touch does not turn the globe */
  page: boolean;
  type: string;
  hist: Array<[number, number, number]>;
}
/* two fingers: how far apart they started and the zoom then; the point between them at the last move */
interface Pinch {
  d0: number;
  k0: number;
  mid: Pt;
}
/* a fling carrying on after the hand let go: pixels a millisecond */
interface Spin {
  vx: number;
  vy: number;
}
interface Palette {
  dark: boolean;
  ink: Rgb;
  muted: Rgb;
  oak: Rgb;
  mark: Rgb;
  sel: Rgb;
  edge: Rgb;
  oceanHi: Rgb;
  oceanLo: Rgb;
  land: Rgb;
  border: Rgb;
  coast: Rgb;
  grat: Rgb;
  shade: Rgb;
  ui: string;
}

/* settle: the time constant of the approach and how long the globe is left alone after the hand lets go (milliseconds),
   and the fastest the globe may turn on the way (degrees a second) */
const CALM = 1200, HAND = 2500, SWIFT = 12;
/* an arc: how long it takes to grow from its origin and to fade once it is taken out (milliseconds), and the widest it is drawn */
const ARC_GROW = 1000, ARC_FADE = 900, ARC_WIDEST = 5.2;
/* a house of the backdrop stands on a pale badge this many times its half-width */
const HALO = 1.45;
/* when the arcs still fading would crowd those listed (more than two beyond them, or beyond six), the fading ones go four
   times as fast: the lines of one decade have all but gone before those of the next are drawn in */
const ARC_ROOM = 2, ARC_FEW = 6;
const NAME_FONT = '500 11.5px ', THEN_FONT = 'italic 400 10.5px ';
const PI = Math.PI, RAD = PI / 180, DEG = 180 / PI, sin = Math.sin, cos = Math.cos, sqrt = Math.sqrt, min = Math.min, max = Math.max, exp = Math.exp;
function clamp(x: number, a: number, b: number): number { return x < a ? a : x > b ? b : x; }

function cart(p: LonLat): Vec3 { const l = p[0] * RAD, f = p[1] * RAD, c = cos(f); return [c * cos(l), c * sin(l), sin(f)]; }

/* ---------- colour: the site's tokens, mixed in JS because a canvas cannot read CSS variables ---------- */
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
function palette(): Palette {
  const cs = getComputedStyle(document.documentElement);
  /* d: the colour when the token is missing, as 0xrrggbb */
  const v = (n: string, d: number): Rgb => hex(cs.getPropertyValue(n)) || [d >> 16, d >> 8 & 255, d & 255];
  const paper = v('--paper', 0xe6ebdf), surface = v('--surface', 0xf4f6ef), ink = v('--ink', 0x1d2820), muted = v('--muted', 0x56645a), rule = v('--rule', 0xbcc7b5),
    oak = v('--oak', 0x2c6a45), autumn = v('--autumn', 0xad4f24), acorn = v('--acorn', 0x94741c), wash = v('--oak-wash', 0xd3e2d2);
  const dark = (paper[0] * 0.299 + paper[1] * 0.587 + paper[2] * 0.114) < 110;
  return {
    dark, ink, muted, oak, mark: autumn, sel: acorn, edge: dark ? mix(autumn, ink, 0.55) : surface,
    oceanHi: dark ? mix(paper, wash, 0.95) : mix(wash, surface, 0.5), oceanLo: dark ? mix(paper, wash, 0.5) : mix(wash, muted, 0.16),
    land: dark ? mix(surface, rule, 0.5) : surface, border: dark ? mix(rule, muted, 0.35) : mix(rule, muted, 0.12), coast: mix(rule, muted, dark ? 0.6 : 0.5),
    grat: dark ? mix(rule, muted, 0.4) : mix(rule, wash, 0.2), shade: dark ? [0, 0, 0] : ink,
    ui: (cs.getPropertyValue('--ui') || 'system-ui, sans-serif').trim()
  };
}

/* ---------- the geometry ---------- */
function collection(topo: GlobeTopology, name: string): GeometryCollection<Props> | null {
  const o = topo.objects ? topo.objects[name] : null;
  return o && o.type === 'GeometryCollection' ? o : null;
}
/* every polygon of a list of geometries, collections opened (what topojson.merge reads from one) */
function polygons(list: Array<GeometryObject<Props>>, out: Array<Polygon<Props> | MultiPolygon<Props>> = []): Array<Polygon<Props> | MultiPolygon<Props>> {
  for (const g of list) {
    if (g.type === 'GeometryCollection') polygons(g.geometries, out);
    else if (g.type === 'Polygon' || g.type === 'MultiPolygon') out.push(g);
  }
  return out;
}
function text(x: unknown): string { return typeof x === 'string' ? x : ''; }

export function create(o: GlobeOptions): Globe {
  const stage = o.stage, canvas = o.canvas, tip = o.tip, anchors = o.anchors || {};
  const c2d = canvas.getContext('2d');
  if (!c2d) throw new Error('no 2D canvas');
  const ctx: CanvasRenderingContext2D = c2d;
  const reduced = o.reduced || (() => false);
  const wobj = collection(o.world, 'countries');
  if (!wobj) throw new Error('no countries in the map geometry');
  const countries: Region[] = feature(o.world, wobj).features;
  const landObj = o.world.objects.land;
  const land: GeoPermissibleObjects = landObj ? feature(o.world, landObj) : merge(o.world, polygons(wobj.geometries));
  const borders = mesh(o.world, wobj, (a, b) => a !== b);
  const graticule = geoGraticule10(), byCc = new Map<string, Region>(), byState = new Map<string, Region>();
  let states: Region[] | null = null, stateMesh: GeoPermissibleObjects | null = null;
  countries.forEach((ft) => { const cc = o.ccOf(ft); if (cc) { ft.cc = cc; byCc.set(cc, ft); } });
  const sobj = o.states ? collection(o.states, 'states') : null;
  if (o.states && sobj) {
    const list: Region[] = feature(o.states, sobj).features;
    states = list;
    stateMesh = mesh(o.states, sobj, (a, b) => a !== b);
    list.forEach((ft) => { const rg = o.stateOf(ft); if (rg) { ft.rg = rg; byState.set(rg, ft); } });
  }
  const US_AT: LonLat = anchors.US || [-98.5, 39.5];

  let W = 0, H = 0, dpr = 1, R0 = 100, k = 1, kT = 1;
  const K_MAX = 7;
  /* the view (the middle of the disc), the view a glide is heading for, and how gently */
  let view: Turn = { ...FIRST_VIEW }, viewT: Turn | null = null, tau = 400;
  const proj = geoOrthographic().clipAngle(90).precision(0.35), path = geoPath<void, GeoPermissibleObjects>(proj, ctx);
  let C = palette(), scale = 1, scaleT = 1, selected: string | null = null, hover: GlobeTarget | null = null, pinned: GlobeTarget | null = null, lit: string | null = null, statesA = 0;
  const F = new Map<string, Fill>(), M = new Map<string, Mark>(), AR = new Map<string, Arc>();
  let SITES: Site[] = [];
  let line: GeoPermissibleObjects | null = null;
  let raf = 0, last = 0, dirty = true, onScreen = true, dead = false, drag: Drag | null = null, pinch: Pinch | null = null, spin: Spin | null = null, nPtr = 0, hoverRaf = 0, hoverAt: Pt | null = null;
  /* the backdrop of homes: the list, whether it is shown and dimmed, and how strongly it is drawn now (eased towards homesT) */
  let HOMES: Home[] = [], homesOn = true, homesDim = false, homesA = 1, homesT = 1;
  const ptrs = new Map<number, Pt>();
  /* settle: the rotation and the zoom it is heading for, how fast each is changing (per millisecond), and
     until when the hand has the globe */
  let sT: Turn | null = null, sV = { lon: 0, lat: 0 }, sK: number | null = null, sKv = 0, sTau = CALM, hand = 0, handTimer = 0;

  /* ---------- where things are ---------- */
  const at = new Map<string, LonLat | null>();
  function locate(cc: string, rg?: string): LonLat | null {
    const key = cc + '/' + (rg || '');
    const known = at.get(key);
    if (known !== undefined) return known;
    let a: LonLat | null;
    if (rg) { const ft = cc === 'US' ? byState.get(rg) : undefined; a = anchors[key] || (ft ? geoCentroid(ft) : null); }
    else { const ft = byCc.get(cc); a = anchors[cc] || (ft ? geoCentroid(ft) : null); }
    at.set(key, a);
    return a;
  }
  function unproject(p: Pt): LonLat | null { return proj.invert ? proj.invert(p) : null; }
  function centre(): LonLat { return unproject([W / 2, H / 2]) || [0, 0]; }
  function setProj(): void { proj.scale(R0 * k).translate([W / 2, H / 2]).rotate(rotation(view)); }

  /* ---------- data ---------- */
  function setData(d: GlobeData): void {
    const snap = reduced(), fills = d.fills || {}, sts = d.states || {};
    for (const f of F.values()) f.t = 0;
    Object.keys(fills).forEach((cc) => {
      const ft = byCc.get(cc); if (!ft) return;
      let f = F.get('c' + cc); if (!f) { f = { v: 0, t: 0, g: 0, ft, us: cc === 'US' }; F.set('c' + cc, f); }
      f.t = fills[cc].a; f.g = fills[cc].g || 0;
    });
    Object.keys(sts).forEach((rg) => {
      const ft = byState.get(rg); if (!ft) return;
      let f = F.get('s' + rg); if (!f) { f = { v: 0, t: 0, g: 0, ft, st: true }; F.set('s' + rg, f); }
      f.t = sts[rg].a; f.g = sts[rg].g || 0;
    });
    for (const m of M.values()) m.t = 0;
    (d.markers || []).forEach((m) => {
      let x = M.get(m.key); if (!x) { x = { v: 0, t: 0, key: m.key, cc: m.cc, rg: m.rg, at: m.at, n: m.n, guess: 0, name: m.name, then: '', vis: false, sx: 0, sy: 0, sr: 0, fade: 0 }; M.set(m.key, x); }
      x.key = m.key; x.cc = m.cc; x.rg = m.rg; x.at = m.at; x.t = m.n; x.n = m.n; x.guess = m.guess || 0; x.name = m.name; x.then = m.then || '';
    });
    scaleT = max(1, d.scale || 1);
    selected = d.selected || null;
    line = d.path && d.path.length > 1 ? { type: 'LineString', coordinates: d.path } : null;
    for (const a of AR.values()) a.t = 0;
    (d.arcs || []).forEach((x) => {
      if (x.points.length < 2) return;
      const sig = x.points.map((p) => p[0].toFixed(2) + ',' + p[1].toFixed(2)).join(';');
      const had = AR.get(x.key), a = had && had.sig === sig ? had : sampled(x.key, sig, x.points);
      if (!a) return;
      if (a !== had) { if (x.still) { a.v = 1; a.a = 1; } AR.set(x.key, a); }
      a.t = 1; a.n = x.n; a.dashed = !!x.dashed;
    });
    SITES = (d.sites || []).map((x) => ({ key: x.key, at: x.at, name: x.name, dim: !!x.dim, vis: false, sx: 0, sy: 0 }));
    if (pinned && pinned.type === 'site') { const key = pinned.key; if (!SITES.some((x) => x.key === key)) unpin(); }
    if (snap) { for (const f of F.values()) f.v = f.t; for (const m of M.values()) m.v = m.t; for (const a of AR.values()) { a.v = 1; a.a = a.t; } scale = scaleT; prune(); }
    if (pinned && pinned.type === 'marker') { const pm = M.get(pinned.key); if (!(pm && pm.t)) unpin(); }
    invalidate();
  }
  function prune(): void {
    for (const [k2, f] of F) if (!f.t && f.v < 0.004) F.delete(k2);
    for (const [k2, m] of M) if (!m.t && m.v < 0.02) M.delete(k2);
    for (const [k2, a] of AR) if (!a.t && a.a <= 0.001) AR.delete(k2);
  }
  /* the route of an arc, sampled every two degrees or so along each leg, with the distance run at each sample */
  function sampled(key: string, sig: string, points: LonLat[]): Arc | null {
    const pts: LonLat[] = [points[0]], cum: number[] = [0];
    let total = 0;
    for (let i = 0; i + 1 < points.length; i++) {
      const p0 = points[i], p1 = points[i + 1], d = geoDistance(p0, p1);
      if (d < 1e-6) continue;
      const steps = max(1, Math.ceil(d / (2 * RAD))), at = geoInterpolate(p0, p1);
      for (let j = 1; j <= steps; j++) { pts.push(j === steps ? p1 : at(j / steps)); cum.push(total + d * j / steps); }
      total += d;
    }
    return total > 0 ? { key, sig, pts, cum, total, n: 1, dashed: false, v: 0, a: 0, t: 1 } : null;
  }

  /* ---------- the frame loop: runs only while something is moving ---------- */
  function wake(): void { if (!raf && !dead) raf = requestAnimationFrame(frame); }
  function invalidate(): void { dirty = true; wake(); }
  function frame(ts: number): void {
    raf = 0;
    if (dead) return;
    const dt = last ? min(64, ts - last) : 16;
    last = ts;
    const moving = step(dt);
    if (dirty && onScreen && W) { draw(); dirty = false; }
    if (moving && onScreen && !document.hidden) wake(); else last = 0;
  }
  function ease(dt: number, ms: number): number { return reduced() ? 1 : 1 - exp(-dt / ms); }
  function step(dt: number): boolean {
    let moving = false;
    if (spin) {
      /* a fling: the view goes on as the pointer was going and eases out; at the tilt limit the tilt stops */
      const next = dragTurn(view, spin.vx * dt, spin.vy * dt, R0 * k);
      if (Math.abs(next.lat) >= TILT_MAX - 1e-9) spin.vy = 0;
      view = next;
      const decay = exp(-dt / FLING_EASE); spin.vx *= decay; spin.vy *= decay;
      if (spin.vx * spin.vx + spin.vy * spin.vy < 0.0004) spin = null; else moving = true;
      dirty = true;
    }
    if (viewT) {
      view = towards(view, viewT, ease(dt, tau));
      if (sameTurn(view, viewT, 0.01)) { view = viewT; viewT = null; } else moving = true;
      dirty = true;
    }
    if (sT || sK != null) {
      const now = performance.now();
      if (handBusy(now)) {
        /* the hand has it: stand still, start again from rest, and look again when the hand may have let go */
        sV = { lon: 0, lat: 0 }; sKv = 0;
        if (!handTimer) handTimer = window.setTimeout(() => { handTimer = 0; wake(); }, Math.max(120, hand - now + 20));
      } else {
        /* critically damped, solved exactly for the frame: x(t) = (x0 + (v0 + w x0) t) e^(-w t), on the longitude and the latitude (globe-turn.ts) and on the zoom */
        const w = 1 / sTau, e = exp(-w * dt);
        if (sT) {
          const r = dampStep(view, sT, sV, sTau, dt);
          sV = r.v;
          /* settled: less than a quarter of a pixel left to go and all but still. Stop exactly on the target. */
          const px = 0.125 / max(60, R0 * k) * DEG;
          if (r.left < px && Math.abs(sV.lon) + Math.abs(sV.lat) < px / 400) { view = sT; sT = null; sV = { lon: 0, lat: 0 }; } else { view = r.turn; moving = true; }
          dirty = true;
        }
        if (sK != null) {
          const x0 = k - sK, c = sKv + w * x0, x1 = (x0 + c * dt) * e;
          sKv = (sKv - c * w * dt) * e;
          if (Math.abs(x1) < 0.002 && Math.abs(sKv) < 0.000005) { k = kT = sK; sK = null; sKv = 0; } else { k = kT = sK + x1; moving = true; }
          dirty = true;
        }
      }
    }
    if (k !== kT) {
      k += (kT - k) * ease(dt, 150);
      if (Math.abs(kT - k) < 0.003) k = kT; else moving = true;
      dirty = true;
    }
    if (homesA !== homesT) { homesA += (homesT - homesA) * ease(dt, 220); if (Math.abs(homesT - homesA) < 0.01) homesA = homesT; else moving = true; dirty = true; }
    if (scale !== scaleT) { scale += (scaleT - scale) * ease(dt, 260); if (Math.abs(scaleT - scale) < 0.01 * scaleT) scale = scaleT; else moving = true; dirty = true; }
    const e = ease(dt, 190);
    let gone = false;
    for (const x of F.values()) { if (x.v !== x.t) { x.v += (x.t - x.v) * e; if (Math.abs(x.t - x.v) < 0.004) { x.v = x.t; if (!x.t) gone = true; } else moving = true; dirty = true; } }
    for (const x of M.values()) { if (x.v !== x.t) { x.v += (x.t - x.v) * e; if (Math.abs(x.t - x.v) < 0.02) { x.v = x.t; if (!x.t) gone = true; } else moving = true; dirty = true; } }
    let listed = 0;
    for (const a of AR.values()) if (a.t) listed++;
    const crowded = AR.size > max(ARC_FEW, listed) + ARC_ROOM;
    for (const a of AR.values()) {
      if (a.t) {
        if (a.v < 1) { a.v = reduced() ? 1 : min(1, a.v + dt / ARC_GROW); dirty = true; if (a.v < 1) moving = true; }
        if (a.a < 1) { a.a = reduced() ? 1 : min(1, a.a + dt / 240); dirty = true; if (a.a < 1) moving = true; }
      } else { a.a = reduced() ? 0 : a.a - dt / (crowded ? ARC_FADE / 4 : ARC_FADE); dirty = true; if (a.a <= 0.001) { a.a = 0; gone = true; } else moving = true; }
    }
    if (gone) prune();
    return moving;
  }

  /* ---------- drawing ---------- */
  /* the tint scale (0.18 to 1), lifted so the palest country is still darker than the sea; guesses lighter */
  function tint(f: Fill): number { return min(1, f.v / 0.18) * (0.2 + 0.5 * f.v) * (1 - 0.4 * f.g); }
  function markerR(v: number): number { return max(2.6, sqrt(v / scale) * clamp(R0 * 0.078, 10, 24)) * Math.pow(k, 0.42); }
  function draw(): void {
    /* the globe keeps its round outline: zoomed in, it is a lens on a larger sphere (Rv = the disc that shows) */
    const R = R0 * k, Rv = min(R, R0), cx = W / 2, cy = H / 2;
    setProj();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    const c0 = centre();
    /* a thin band of atmosphere outside the limb, and the globe's own soft shadow on the card */
    let g = ctx.createRadialGradient(cx, cy, Rv * 0.99, cx, cy, Rv * 1.055);
    g.addColorStop(0, rgba(C.oak, C.dark ? 0.3 : 0.2)); g.addColorStop(1, rgba(C.oak, 0));
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, Rv * 1.055, 0, 2 * PI); ctx.fill();
    ctx.save();
    ctx.shadowColor = rgba(C.shade, C.dark ? 0.5 : 0.2); ctx.shadowBlur = R0 * 0.1; ctx.shadowOffsetY = R0 * 0.04;
    ctx.fillStyle = rgba(C.oceanLo); ctx.beginPath(); ctx.arc(cx, cy, Rv - 0.5, 0, 2 * PI); ctx.fill();
    ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, Rv, 0, 2 * PI); ctx.clip();
    g = ctx.createRadialGradient(cx - Rv * 0.32, cy - Rv * 0.38, Rv * 0.05, cx, cy, Rv);
    g.addColorStop(0, rgba(C.oceanHi)); g.addColorStop(1, rgba(C.oceanLo));
    ctx.beginPath(); ctx.arc(cx, cy, Rv, 0, 2 * PI); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); path(graticule); ctx.strokeStyle = rgba(C.grat, 0.55); ctx.lineWidth = 0.5; ctx.stroke();
    ctx.beginPath(); path(land); ctx.fillStyle = rgba(C.land); ctx.fill();

    /* US states come in once the view is over North America (sooner when zoomed in) */
    const dUS = geoDistance(c0, US_AT) * DEG;
    statesA = states ? clamp((48 + 16 * clamp(k - 1, 0, 1.5) - dUS) / 12, 0, 1) : 0;

    /* tints: countries, with the United States giving way to its states */
    for (const f of F.values()) {
      if (f.st || f.v < 0.004) continue;
      const a = tint(f) * (f.us ? 1 - statesA : 1);
      if (a < 0.004) continue;
      ctx.beginPath(); path(f.ft); ctx.fillStyle = rgba(C.oak, a); ctx.fill();
    }
    const us = byCc.get('US');
    if (statesA > 0.01 && us) {
      /* clipped to the country outline, so the coast stays the one the rest of the globe uses */
      ctx.save(); ctx.beginPath(); path(us); ctx.clip();
      for (const f of F.values()) { if (!f.st || f.v < 0.004) continue; ctx.beginPath(); path(f.ft); ctx.fillStyle = rgba(C.oak, tint(f) * statesA); ctx.fill(); }
      ctx.beginPath(); if (stateMesh) path(stateMesh); ctx.strokeStyle = rgba(C.border, 0.9 * statesA); ctx.lineWidth = 0.5; ctx.stroke();
      ctx.restore();
    }
    ctx.beginPath(); path(borders); ctx.strokeStyle = rgba(C.border); ctx.lineWidth = 0.6; ctx.stroke();
    ctx.beginPath(); path(land); ctx.strokeStyle = rgba(C.coast, 0.9); ctx.lineWidth = 0.7; ctx.stroke();

    const chosen = selected ? byCc.get(selected) : undefined;
    if (chosen) { ctx.beginPath(); path(chosen); ctx.strokeStyle = rgba(C.sel); ctx.lineWidth = 1.8; ctx.stroke(); }
    const hv = hover || pinned;
    if (hv && (hv.type === 'state' || hv.type === 'country')) { ctx.beginPath(); path(hv.ft); ctx.strokeStyle = rgba(C.ink, 0.75); ctx.lineWidth = 1; ctx.stroke(); }

    /* a path (the life view): great-circle lines from point to point, on a pale casing so it reads over land and sea */
    if (line) {
      ctx.beginPath(); path(line); ctx.strokeStyle = rgba(C.land, 0.8); ctx.lineWidth = 4.5; ctx.stroke();
      ctx.beginPath(); path(line); ctx.strokeStyle = rgba(C.mark, 0.9); ctx.lineWidth = 1.8; ctx.stroke();
    }

    /* journeys: each grows from its origin (easing in and out over its second), an arrowhead at its tip saying which way */
    LINES = [];
    for (const a of AR.values()) {
      if (a.a <= 0.001 || a.v <= 0) continue;
      const e = a.v >= 1 ? 1 : a.v * a.v * (3 - 2 * a.v), upto = e * a.total, coords: LonLat[] = [a.pts[0]];
      for (let i = 1; i < a.pts.length; i++) {
        if (a.cum[i] <= upto) { coords.push(a.pts[i]); continue; }
        const f = (upto - a.cum[i - 1]) / (a.cum[i] - a.cum[i - 1]);
        if (f > 0.001) coords.push(geoInterpolate(a.pts[i - 1], a.pts[i])(f));
        break;
      }
      if (coords.length < 2) continue;
      /* (all of a line that is still growing, so that a name does not move away as it comes) */
      if (a.t) trace(a.pts, c0);
      const w = arcW(a.n), shape: GeoPermissibleObjects = { type: 'LineString', coordinates: coords };
      ctx.beginPath(); path(shape); ctx.strokeStyle = rgba(C.land, 0.85 * a.a); ctx.lineWidth = w + 2.8; ctx.stroke();
      if (a.dashed) ctx.setLineDash([w * 2.2 + 2, w * 1.6 + 2]);
      ctx.beginPath(); path(shape); ctx.strokeStyle = rgba(C.mark, 0.92 * a.a); ctx.lineWidth = w; ctx.stroke();
      ctx.setLineDash([]);
      /* which way: an arrowhead half way along what is drawn (the ends are usually under a marker) */
      const seen = (ll: LonLat): boolean => geoDistance(c0, ll) < PI / 2 - 0.03, head = along(a, upto * 0.5), tail = along(a, upto * 0.5 - min(upto * 0.25, 0.012));
      if (seen(a.pts[0])) { const p = proj(a.pts[0]); if (p) { ctx.beginPath(); ctx.arc(p[0], p[1], w * 0.5 + 1.6, 0, 2 * PI); ctx.fillStyle = rgba(C.land, a.a); ctx.fill(); ctx.strokeStyle = rgba(C.mark, 0.92 * a.a); ctx.lineWidth = 1.4; ctx.stroke(); } }
      if (seen(head) && seen(tail)) {
        const p1 = proj(head), p0 = proj(tail);
        if (p1 && p0 && (p1[0] - p0[0]) * (p1[0] - p0[0]) + (p1[1] - p0[1]) * (p1[1] - p0[1]) > 0.0001) {
          const ang = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]), l = w * 1.5 + 5;
          ctx.save(); ctx.translate(p1[0], p1[1]); ctx.rotate(ang);
          ctx.beginPath(); ctx.moveTo(l * 0.6, 0); ctx.lineTo(-l * 0.6, l * 0.62); ctx.lineTo(-l * 0.28, 0); ctx.lineTo(-l * 0.6, -l * 0.62); ctx.closePath();
          ctx.fillStyle = rgba(C.mark, a.a); ctx.fill(); ctx.strokeStyle = rgba(C.land, 0.9 * a.a); ctx.lineWidth = 1; ctx.stroke();
          ctx.restore();
        }
      }
    }

    /* markers, biggest first so small ones stay on top */
    const list: Mark[] = [];
    for (const m of M.values()) {
      m.vis = false;
      if (m.v < 0.02 || !m.at) continue;
      const d = geoDistance(c0, m.at);
      if (d > 1.5) continue;
      const p = proj(m.at); if (!p) continue;
      m.sx = p[0]; m.sy = p[1]; m.sr = markerR(m.v); m.fade = clamp((1.55 - d) / 0.3, 0, 1) * min(1, m.v);
      if ((m.sx - cx) * (m.sx - cx) + (m.sy - cy) * (m.sy - cy) > (Rv + m.sr * 0.5) * (Rv + m.sr * 0.5)) continue;
      m.vis = true; list.push(m);
    }
    list.sort((x, y) => y.v - x.v);
    /* with the backdrop of homes shown, a marker of the year is paler inside and gets a firm outline over the
       backdrop, so a place lived in that year reads as ringed, and the mark of the place shows through */
    const veil = HOMES.length ? homesA : 0;
    for (const m of list) {
      const sure = m.n ? 1 - m.guess / m.n : 1, on = lit === m.key || (hv && hv.type === 'marker' && hv.key === m.key);
      ctx.beginPath(); ctx.arc(m.sx, m.sy, m.sr, 0, 2 * PI);
      ctx.fillStyle = rgba(C.mark, (sure >= 1 ? 0.82 - 0.42 * veil : 0.22) * m.fade); ctx.fill();
      if (sure < 1 && sure > 0) { ctx.beginPath(); ctx.arc(m.sx, m.sy, m.sr * sqrt(sure), 0, 2 * PI); ctx.fillStyle = rgba(C.mark, 0.82 * m.fade); ctx.fill(); ctx.strokeStyle = rgba(C.edge, 0.7 * m.fade); ctx.lineWidth = 0.8; ctx.stroke(); ctx.beginPath(); ctx.arc(m.sx, m.sy, m.sr, 0, 2 * PI); }
      ctx.strokeStyle = sure >= 1 ? rgba(C.edge, 0.9 * m.fade) : rgba(C.mark, 0.8 * m.fade); ctx.lineWidth = 1; ctx.stroke();
      if (on) { ctx.beginPath(); ctx.arc(m.sx, m.sy, m.sr + 3, 0, 2 * PI); ctx.strokeStyle = rgba(C.ink, 0.9); ctx.lineWidth = 1.5; ctx.stroke(); }
    }

    /* the backdrop: its rings, then the year's outlines, then its houses (small, over everything but their own figures) */
    placeHomes(c0, cx, cy, Rv);
    drawHomes(hv, false);
    if (veil > 0.01) for (const m of list) {
      /* a marker of the year on the same point as a mark of the backdrop rings it, however few people it stands for */
      let r = m.sr;
      for (const h of HOMES) if (h.vis && Math.abs(h.sx - m.sx) < 1.5 && Math.abs(h.sy - m.sy) < 1.5) r = max(r, outerR(h) + 2);
      ctx.beginPath(); ctx.arc(m.sx, m.sy, r, 0, 2 * PI);
      ctx.strokeStyle = rgba(C.mark, 0.95 * veil * m.fade); ctx.lineWidth = 2.2; ctx.stroke();
      ctx.beginPath(); ctx.arc(m.sx, m.sy, r + 1.6, 0, 2 * PI);
      ctx.strokeStyle = rgba(C.land, 0.7 * veil * m.fade); ctx.lineWidth = 1; ctx.stroke();
    }
    drawHomes(hv, true);
    drawCounts();

    /* sites: small squares stood on a corner, over the markers */
    for (const x of SITES) {
      x.vis = false;
      if (geoDistance(c0, x.at) > PI / 2 - 0.04) continue;
      const p = proj(x.at); if (!p) continue;
      x.sx = p[0]; x.sy = p[1]; x.vis = true;
      const r = (x.dim ? 3.2 : 4.6) * Math.pow(k, 0.25), on = hv && hv.type === 'site' && hv.key === x.key;
      ctx.beginPath(); ctx.moveTo(x.sx, x.sy - r); ctx.lineTo(x.sx + r, x.sy); ctx.lineTo(x.sx, x.sy + r); ctx.lineTo(x.sx - r, x.sy); ctx.closePath();
      ctx.fillStyle = rgba(C.ink, x.dim ? 0.38 : 0.88); ctx.fill(); ctx.strokeStyle = rgba(C.land, x.dim ? 0.6 : 0.95); ctx.lineWidth = 1; ctx.stroke();
      if (on) { ctx.beginPath(); ctx.arc(x.sx, x.sy, r + 4, 0, 2 * PI); ctx.strokeStyle = rgba(C.ink, 0.9); ctx.lineWidth = 1.5; ctx.stroke(); }
    }

    /* depth: the limb darkens a little, and a hairline closes the sphere */
    g = ctx.createRadialGradient(cx, cy, Rv * 0.6, cx, cy, Rv);
    g.addColorStop(0, rgba(C.shade, 0)); g.addColorStop(1, rgba(C.shade, C.dark ? 0.35 : 0.13));
    ctx.beginPath(); ctx.arc(cx, cy, Rv, 0, 2 * PI); ctx.fillStyle = g; ctx.fill();
    ctx.restore();
    ctx.beginPath(); ctx.arc(cx, cy, Rv, 0, 2 * PI); ctx.strokeStyle = rgba(C.coast, 0.55); ctx.lineWidth = 1; ctx.stroke();

    labels(list, Rv - 4);
    if (pinned && pinned.type === 'marker') { const pm = M.get(pinned.key); if (pm && pm.vis) placeTip(pm.sx, pm.sy - pm.sr); }
    if (pinned && pinned.type === 'site') { const key = pinned.key, ps = SITES.filter((x) => x.key === key)[0]; if (ps && ps.vis) placeTip(ps.sx, ps.sy - 7); }
    if (pinned && pinned.type === 'home') { const ph = homeOf(pinned.key); if (ph && ph.vis) placeTip(ph.sx, ph.sy - ph.sr); }
  }
  /* ---------- the backdrop of homes ---------- */
  function homeOf(key: string): Home | undefined { return HOMES.find((h) => h.key === key); }
  /* a ring for where the family lived before: gently larger for more people (3 px for one, 5 for ten, 8 for three hundred) */
  function pastR(n: number): number { return (2.4 + 0.7 * Math.log2(1 + min(n, 400))) * Math.pow(k, 0.22); }
  /* a house for where living relatives are now: its half-width; HALO: the badge it stands on */
  function nowR(n: number): number { return (4.9 + 0.6 * Math.log2(1 + min(n, 200))) * Math.pow(k, 0.2); }
  function outerR(h: Home): number { return h.now ? h.sr * HALO : h.sr; }
  function house(x: number, y: number, r: number): void {
    /* a pentagon: a roof on a square, standing on the point */
    const w = r * 0.86, top = y - r * 1.05, eave = y - r * 0.2, base = y + r * 0.78;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x + w * 1.12, eave); ctx.lineTo(x + w * 0.82, eave); ctx.lineTo(x + w * 0.82, base); ctx.lineTo(x - w * 0.82, base); ctx.lineTo(x - w * 0.82, eave); ctx.lineTo(x - w * 1.12, eave); ctx.closePath();
  }
  /* what the names keep clear of, as it was drawn in this frame: the figures and the houses of the backdrop (its rings are
     small and read through a name), and the lines of the journeys, a point every few pixels */
  let BADGES: Box[] = [], LINES: Pt[] = [];
  /* how many living relatives: a small figure to the upper right of each house (drawn last, over the year's outlines) */
  function drawCounts(): void {
    const a = homesA;
    BADGES = [];
    if (a < 0.01) return;
    ctx.font = '700 9.5px ' + C.ui; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
    /* the largest first; a figure that would sit on another, or on another house, waits for the globe to be zoomed in */
    const taken: Array<[number, number, number, number]> = [];
    for (const h of HOMES) if (h.vis && h.now) { const r = h.sr * 1.3; taken.push([h.sx - r, h.sy - r, h.sx + r, h.sy + r]); BADGES.push([h.sx - r, h.sy - r, h.sx + r, h.sy + r, -1]); }
    const list = HOMES.filter((h) => h.vis && h.now > 1).sort((x, y) => y.now - x.now);
    for (const h of list) {
      const halo = h.sr * HALO, t = String(h.now), fx = h.sx + halo * 0.8, fy = h.sy - halo * 0.74;
      const tw = ctx.measureText(t).width, bw = max(12, tw + 6), box: [number, number, number, number] = [fx - bw / 2, fy - 6, fx + bw / 2, fy + 6];
      const own = h.sr * 1.3;
      if (taken.some((b) => !(b[0] === h.sx - own && b[1] === h.sy - own) && box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      taken.push(box); BADGES.push([box[0] - 1, box[1] - 1, box[2] + 1, box[3] + 1, -1]);
      ctx.beginPath(); ctx.arc(fx - bw / 2 + 6, fy, 6, PI / 2, PI * 1.5); ctx.arc(fx + bw / 2 - 6, fy, 6, PI * 1.5, PI / 2); ctx.closePath();
      ctx.fillStyle = rgba(C.dark ? C.land : C.ink, 0.92 * a); ctx.fill();
      ctx.strokeStyle = rgba(C.dark ? C.ink : C.land, 0.8 * a); ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = rgba(C.dark ? C.ink : C.land, a); ctx.fillText(t, fx, fy + 0.5);
    }
    ctx.textAlign = 'start';
  }
  /* where each mark of the backdrop is on the canvas now, and which are in sight: the rings largest first, the houses fewest first */
  let SEEN: Home[] = [];
  function placeHomes(c0: LonLat, cx: number, cy: number, Rv: number): void {
    for (const h of HOMES) h.vis = false;
    SEEN = [];
    if (homesA < 0.01 || !HOMES.length) return;
    for (const h of HOMES) {
      if (geoDistance(c0, h.at) > PI / 2 - 0.03) continue;
      const p = proj(h.at); if (!p) continue;
      h.sx = p[0]; h.sy = p[1]; h.sr = h.now ? nowR(h.now) : pastR(h.past);
      if ((h.sx - cx) * (h.sx - cx) + (h.sy - cy) * (h.sy - cy) > Rv * Rv) continue;
      h.vis = true; SEEN.push(h);
    }
    SEEN.sort((x, y) => (x.now ? 1 : 0) - (y.now ? 1 : 0) || (x.now ? x.now - y.now : y.past - x.past));
  }
  function drawHomes(hv: GlobeTarget | null, houses: boolean): void {
    const a = homesA;
    if (a < 0.01) return;
    const lift = clamp(R0 / 160, 0.8, 1.2);
    for (const h of SEEN) {
      if (!!h.now !== houses) continue;
      const on = hv && hv.type === 'home' && hv.key === h.key;
      ctx.setLineDash(h.exact ? [] : [2.4 * lift, 2 * lift]);
      if (!h.now) {
        /* where the family lived before: a hollow ring, the land showing through it */
        ctx.beginPath(); ctx.arc(h.sx, h.sy, h.sr, 0, 2 * PI);
        ctx.fillStyle = rgba(C.land, 0.55 * a); ctx.fill();
        ctx.strokeStyle = rgba(C.land, 0.9 * a); ctx.lineWidth = 3.6; ctx.setLineDash([]); ctx.stroke();
        ctx.setLineDash(h.exact ? [] : [2.4 * lift, 2 * lift]);
        ctx.strokeStyle = rgba(C.oak, 0.95 * a); ctx.lineWidth = 1.7; ctx.stroke();
      } else {
        /* where living relatives are now: a pale badge with a gold ring (dashed for a whole region), and on it a
           filled gold house with a dark edge, so it reads over a year's marker, a tint or the sea */
        const halo = h.sr * HALO;
        ctx.save(); ctx.shadowColor = rgba(C.shade, C.dark ? 0.5 : 0.22); ctx.shadowBlur = 3; ctx.shadowOffsetY = 1;
        ctx.beginPath(); ctx.arc(h.sx, h.sy, halo, 0, 2 * PI);
        ctx.fillStyle = rgba(C.land, 0.96 * a); ctx.fill(); ctx.restore();
        ctx.beginPath(); ctx.arc(h.sx, h.sy, halo, 0, 2 * PI);
        ctx.strokeStyle = rgba(C.sel, a); ctx.lineWidth = 1.8; ctx.stroke();
        ctx.setLineDash([]);
        house(h.sx, h.sy + h.sr * 0.08, h.sr);
        ctx.fillStyle = rgba(C.sel, a); ctx.fill();
        ctx.strokeStyle = rgba(C.dark ? C.land : C.ink, 0.85 * a); ctx.lineWidth = 1.1; ctx.lineJoin = 'round'; ctx.stroke();
      }
      ctx.setLineDash([]);
      if (on) { ctx.beginPath(); ctx.arc(h.sx, h.sy, (h.now ? h.sr * HALO : h.sr) + 3.5, 0, 2 * PI); ctx.strokeStyle = rgba(C.ink, 0.9); ctx.lineWidth = 1.5; ctx.stroke(); }
    }
  }
  /* a line's points on the canvas, close enough together that none slips between two of them */
  function trace(points: LonLat[], c0: LonLat): void {
    let had: Pt | null = null;
    for (const ll of points) {
      const p = geoDistance(c0, ll) < PI / 2 ? proj(ll) : null;
      if (p && had) { const n = min(200, Math.ceil(apartPx(had, p) / 5)); for (let i = 1; i <= n; i++) LINES.push([had[0] + (p[0] - had[0]) * i / n, had[1] + (p[1] - had[1]) * i / n]); }
      had = p;
    }
  }
  /* the point a distance (radians) along an arc's route */
  function along(a: Arc, d: number): LonLat {
    if (d <= 0) return a.pts[0];
    for (let i = 1; i < a.pts.length; i++) if (a.cum[i] >= d) return geoInterpolate(a.pts[i - 1], a.pts[i])((d - a.cum[i - 1]) / (a.cum[i] - a.cum[i - 1] || 1));
    return a.pts[a.pts.length - 1];
  }
  /* a party of one is a fine line; each doubling adds to it, up to a width that still reads as a line */
  function arcW(n: number): number { return min(ARC_WIDEST, 1.5 + 1.05 * Math.log2(max(1, n))) * Math.pow(k, 0.22); }
  /* names beside the largest markers, placed greedily so that none overlaps another label, a marker, or a figure of the
     backdrop, and none is crossed by a journey's line: where a line leaves no room for the name with what the place was
     called then, the name stands alone; where it leaves none for that either, the name goes where the line does least */
  function labels(list: Mark[], rv: number): void {
    const n = min(list.length, 4 + Math.floor((k - 1) * 3)), boxes: Box[] = [], cx = W / 2, cy = H / 2;
    const inside = (x: number, y: number): boolean => (x - cx) * (x - cx) + (y - cy) * (y - cy) < rv * rv;
    ctx.font = NAME_FONT + C.ui; ctx.textBaseline = 'middle';
    /* other markers keep a little air around them, so a name never reads as belonging to its neighbour */
    boxes.push(...BADGES);
    for (let i = 0; i < list.length; i++) boxes.push([list[i].sx - list[i].sr - 3, list[i].sy - list[i].sr - 3, list[i].sx + list[i].sr + 3, list[i].sy + list[i].sr + 3, i]);
    for (let i = 0; i < n; i++) {
      const m = list[i];
      if (m.fade < 0.6 || !m.name) continue;
      let then = m.then ? 'then ' + m.then : '', ok: Box | null = null, least = Infinity;
      const own = ctx.measureText(m.name).width;
      /* outside the house that stands on the same point as well, when there is one */
      let r = m.sr;
      if (homesA > 0.01) for (const x of HOMES) if (x.vis && x.now && Math.abs(x.sx - m.sx) < 1.5 && Math.abs(x.sy - m.sy) < 1.5) r = max(r, outerR(x));
      for (const old of then ? [then, ''] : ['']) {
        if (ok && !least) break;
        let w = own;
        if (old) { ctx.font = THEN_FONT + C.ui; w = max(w, ctx.measureText(old).width); ctx.font = NAME_FONT + C.ui; }
        const h = old ? 27 : 14, g = r + 5, d = g * 0.72;
        const tries: Pt[] = [[m.sx + g, m.sy - h / 2], [m.sx - g - w, m.sy - h / 2], [m.sx + d, m.sy - d - h], [m.sx + d, m.sy + d], [m.sx - d - w, m.sy - d - h], [m.sx - d - w, m.sy + d], [m.sx - w / 2, m.sy - g - h], [m.sx - w / 2, m.sy + g]];
        for (let j = 0; j < tries.length && least; j++) {
          const b: Box = [tries[j][0] - 2, tries[j][1] - 1, tries[j][0] + w + 2, tries[j][1] + h + 1, -1];
          if (!inside(b[0], b[1]) || !inside(b[2], b[1]) || !inside(b[0], b[3]) || !inside(b[2], b[3])) continue;
          if (boxes.some((o2) => o2[4] !== i && b[0] < o2[2] && b[2] > o2[0] && b[1] < o2[3] && b[3] > o2[1])) continue;
          const crossed = LINES.reduce((t, p) => t + (p[0] > b[0] && p[0] < b[2] && p[1] > b[1] && p[1] < b[3] ? 1 : 0), 0);
          if (crossed < least) { least = crossed; ok = b; then = old; }
        }
      }
      if (!ok) continue;
      boxes.push(ok);
      ctx.strokeStyle = rgba(C.land, 0.9 * m.fade); ctx.lineWidth = 3.5; ctx.strokeText(m.name, ok[0] + 2, ok[1] + 8);
      ctx.fillStyle = rgba(C.ink, m.fade); ctx.fillText(m.name, ok[0] + 2, ok[1] + 8);
      if (then) {
        ctx.font = THEN_FONT + C.ui;
        ctx.strokeText(then, ok[0] + 2, ok[1] + 21); ctx.fillStyle = rgba(mix(C.ink, C.muted, 0.6), m.fade); ctx.fillText(then, ok[0] + 2, ok[1] + 21);
        ctx.font = NAME_FONT + C.ui;
      }
    }
  }

  /* ---------- what is under a point ---------- */
  function inBounds(bb: Bounds, ll: LonLat): boolean {
    if (ll[1] < bb[0][1] - 0.01 || ll[1] > bb[1][1] + 0.01) return false;
    return bb[0][0] <= bb[1][0] ? ll[0] >= bb[0][0] - 0.01 && ll[0] <= bb[1][0] + 0.01 : ll[0] >= bb[0][0] - 0.01 || ll[0] <= bb[1][0] + 0.01;
  }
  function find(list: Region[], ll: LonLat): Region | null {
    for (const ft of list) { const bb = ft.bb || (ft.bb = geoBounds(ft)); if (inBounds(bb, ll) && geoContains(ft, ll)) return ft; }
    return null;
  }
  function hit(x: number, y: number): GlobeTarget | null {
    const px = x, py = y;
    let best: Mark | null = null, bd = Infinity;
    for (const m of M.values()) { if (!m.vis || !m.t) continue; const d = Math.sqrt((x - m.sx) * (x - m.sx) + (y - m.sy) * (y - m.sy)); if (d <= m.sr + 4 && (!best || m.sr < best.sr)) { best = m; bd = d; } }
    /* a site is small: a finger's width around it counts, unless a marker's middle is nearer */
    let site: Site | null = null, sd = 13;
    for (const x of SITES) { if (!x.vis) continue; const d = Math.sqrt((px - x.sx) * (px - x.sx) + (py - x.sy) * (py - x.sy)); if (d < sd) { sd = d; site = x; } }
    if (site && (!best || sd <= bd)) return { type: 'site', key: site.key, name: site.name };
    /* a home: within its mark and a little more (a finger's width on a touch screen); the smallest that holds the point.
       At full strength it is over a year's marker and wins; dimmed (the year is moving) the year's marker wins */
    if (homesA > 0.05) {
      let home: Home | null = null, hd = Infinity;
      for (const h of HOMES) {
        if (!h.vis) continue;
        const d = Math.sqrt((px - h.sx) * (px - h.sx) + (py - h.sy) * (py - h.sy)), reach = (h.now ? h.sr * HALO : h.sr) + (o.tapPicks ? 6 : 3);
        if (d <= reach && d < hd) { hd = d; home = h; }
      }
      if (home && (!best || homesA > 0.6)) return { type: 'home', key: home.key, name: home.name };
    }
    if (best) return { type: 'marker', key: best.key, cc: best.cc, rg: best.rg, name: best.name };
    const dx = x - W / 2, dy = y - H / 2;
    if (dx * dx + dy * dy > R0 * R0 * min(1, k * k)) return null;
    setProj();
    const ll = unproject([x, y]);
    if (!ll || isNaN(ll[0]) || isNaN(ll[1])) return null;
    if (statesA > 0.5 && states) { const s = find(states, ll); if (s && s.rg) return { type: 'state', key: 'US/' + s.rg, cc: 'US', rg: s.rg, name: text((s.properties || {}).name) || s.rg, ft: s }; }
    const c = find(countries, ll);
    return c ? { type: 'country', key: c.cc || 'n' + c.id, cc: c.cc || '', name: text((c.properties || {}).name), ft: c } : null;
  }
  function same(a: GlobeTarget | null, b: GlobeTarget | null): boolean { return !!a && !!b && a.type === b.type && a.key === b.key; }

  /* ---------- the small label ---------- */
  function placeTip(x: number, y: number): void {
    if (tip.hidden) return;
    /* above the point, and it may rise a little over the top of the stage before it has to go below */
    const tw = tip.offsetWidth, th = tip.offsetHeight, below = y - th - 12 < -70;
    tip.style.left = clamp(x - tw / 2, 4, max(4, W - tw - 4)) + 'px';
    tip.style.top = (below ? min(H - th - 4, y + 14) : y - th - 10) + 'px';
  }
  function showTip(t: GlobeTarget, x: number, y: number, pin: boolean): void {
    const html = o.label ? o.label(t, !!pin) : '';
    if (!html) { tip.hidden = true; return; }
    tip.innerHTML = html; tip.hidden = false; tip.classList.toggle('pinned', !!pin);
    const m = t.type === 'marker' ? M.get(t.key) : undefined, sx = t.type === 'site' ? SITES.filter((q) => q.key === t.key)[0] : undefined;
    const hm = t.type === 'home' ? homeOf(t.key) : undefined;
    if (m && m.vis) placeTip(m.sx, m.sy - m.sr); else if (sx && sx.vis) placeTip(sx.sx, sx.sy - 7); else if (hm && hm.vis) placeTip(hm.sx, hm.sy - hm.sr); else placeTip(x, y);
  }
  function unpin(): void { if (pinned) { pinned = null; invalidate(); } tip.hidden = true; tip.classList.remove('pinned'); }
  function pin(t: GlobeTarget, x: number, y: number): void { pinned = t; hover = null; showTip(t, x, y, true); invalidate(); }

  /* ---------- turning (the arithmetic is in globe-turn.ts) ---------- */
  function pos(e: PointerEvent): Pt { const b = canvas.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }
  /* the hand has the globe from now until a short time after it lets go; moved: it turned or zoomed it, so what settle was heading for no longer stands */
  function touched(moved?: boolean): void { hand = performance.now() + HAND; sV = { lon: 0, lat: 0 }; sKv = 0; if (moved) { sT = null; sK = null; } }
  function handBusy(now: number): boolean { return !!(drag || pinch || spin || nPtr) || now < hand; }
  function userMoved(): void { viewT = null; touched(true); if (o.onUserMove) o.onUserMove(); }
  /* the two pointers of a pinch (the distance between them does not depend on their order) */
  function two(): [Pt, Pt] | null { const ps = Array.from(ptrs.values()); return ps.length < 2 ? null : [ps[0], ps[1]]; }
  function apartPx(a: Pt, b: Pt): number { return Math.sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1])); }
  function midOf(a: Pt, b: Pt): Pt { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
  function onDown(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    if (!ptrs.has(e.pointerId)) nPtr++;
    const p = pos(e);
    ptrs.set(e.pointerId, p);
    spin = null; touched();
    if (nPtr === 1) drag = { id: e.pointerId, p0: p, last: p, moved: false, page: false, type: e.pointerType, hist: [] };
    else if (nPtr === 2) {
      const ab = two();
      if (!ab) return;
      pinch = { d0: max(10, apartPx(ab[0], ab[1])), k0: k, mid: midOf(ab[0], ab[1]) }; drag = null; unpin(); canvas.classList.remove('dragging'); userMoved();
    }
  }
  function onMove(e: PointerEvent): void {
    const p = pos(e);
    if (!ptrs.has(e.pointerId)) { if (e.pointerType === 'mouse') { hoverAt = p; if (!hoverRaf) hoverRaf = requestAnimationFrame(doHover); } return; }
    ptrs.set(e.pointerId, p);
    if (pinch) {
      /* two fingers: apart or together zooms, moving together turns and tilts */
      const ab = two(); if (!ab) return;
      const mid = midOf(ab[0], ab[1]);
      k = kT = clamp(pinch.k0 * apartPx(ab[0], ab[1]) / pinch.d0, 1, K_MAX);
      view = dragTurn(view, mid[0] - pinch.mid[0], mid[1] - pinch.mid[1], R0 * k);
      pinch.mid = mid;
      invalidate(); return;
    }
    if (!drag || drag.id !== e.pointerId || drag.page) return;
    if (!drag.moved) {
      const dx = p[0] - drag.p0[0], dy = p[1] - drag.p0[1];
      if (dx * dx + dy * dy < (drag.type === 'mouse' ? 16 : 64)) return;
      /* on a touch screen a swipe that sets off more up or down than sideways is the page's to scroll (as on the
         Home tree): the globe leaves it alone; one that sets off sideways turns it, and then tilts it too */
      if (drag.type !== 'mouse' && Math.abs(dy) > Math.abs(dx)) { drag.page = true; return; }
      drag.moved = true; userMoved(); unpin(); hover = null; canvas.classList.add('dragging'); drag.last = drag.p0;
    }
    view = dragTurn(view, p[0] - drag.last[0], p[1] - drag.last[1], R0 * k);
    drag.last = p;
    drag.hist.push([e.timeStamp, p[0], p[1]]); if (drag.hist.length > 8) drag.hist.shift();
    invalidate();
  }
  function onUp(e: PointerEvent): void {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId); nPtr = max(0, nPtr - 1); touched();
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* it was never captured */ }
    if (pinch) { if (nPtr < 2) pinch = null; return; }
    const d = drag; drag = null; canvas.classList.remove('dragging');
    if (!d || d.id !== e.pointerId) return;
    if (d.page) return;
    if (!d.moved) { click(d.p0, e.pointerType); return; }
    if (reduced()) return;
    /* a fling: keep going at the pointer's last speed and let it die away */
    const v = flingOf(d.hist, e.timeStamp);
    if (!v) return;
    spin = v;
    wake();
  }
  function onCancel(e: PointerEvent): void {
    if (ptrs.has(e.pointerId)) { ptrs.delete(e.pointerId); nPtr = max(0, nPtr - 1); }
    drag = null; pinch = null; canvas.classList.remove('dragging'); touched();
  }
  function click(p: Pt, type: string): void {
    const t = hit(p[0], p[1]);
    if (!t) { unpin(); if (o.onPick) o.onPick(null); return; }
    /* a site or a home: its label stays up (it may hold links) until it is picked again or something else is */
    if (t.type === 'site' || t.type === 'home') { if (same(pinned, t)) unpin(); else pin(t, p[0], p[1]); if (o.onPick) o.onPick(t); return; }
    /* on a touch screen there is no hover: the first tap shows the label (with its link), the second follows it */
    if (type !== 'mouse' && !same(pinned, t)) { pin(t, p[0], p[1]); if ((t.type === 'country' || (t.type === 'marker' && o.tapPicks)) && o.onPick) o.onPick(t); return; }
    if (type !== 'mouse' && t.type === 'country') return;
    unpin();
    if (o.onPick) o.onPick(t);
  }
  function doHover(): void {
    hoverRaf = 0;
    if (dead || drag || pinch || pinned || !hoverAt) return;
    const t = hit(hoverAt[0], hoverAt[1]);
    if (!same(t, hover)) { hover = t; invalidate(); }
    canvas.classList.toggle('pick', !!(t && o.pickable && o.pickable(t)));
    if (t) showTip(t, hoverAt[0], hoverAt[1], false); else tip.hidden = true;
  }
  function onLeave(e: PointerEvent): void { if (e.pointerType !== 'mouse') return; hoverAt = null; if (hover) { hover = null; invalidate(); } if (!pinned) tip.hidden = true; canvas.classList.remove('pick'); }
  function zoomBy(f: number): void { touched(true); kT = clamp(kT * f, 1, K_MAX); wake(); }
  function onWheel(e: WheelEvent): void {
    /* the page scrolls past the globe unless the globe has been clicked into (or it is a pinch on a trackpad) */
    if (!(e.ctrlKey || e.metaKey) && document.activeElement !== stage) return;
    const f = exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : e.ctrlKey ? 0.012 : 0.0022)), next = clamp(kT * f, 1, K_MAX);
    if (next === kT && !e.ctrlKey) return;
    e.preventDefault(); touched(true);
    kT = next; if (reduced()) k = kT; wake(); dirty = true;
  }
  function onKey(e: KeyboardEvent): void {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const key = e.key, next = keyTurn(viewT || view, key, kT);
    if (next) {
      e.preventDefault(); spin = null; userMoved(); unpin();
      if (reduced()) { view = next; viewT = null; invalidate(); } else { viewT = next; tau = 140; wake(); }
      return;
    }
    if (key === '+' || key === '=') { zoomBy(1.35); e.preventDefault(); return; }
    else if (key === '-' || key === '_') { zoomBy(1 / 1.35); e.preventDefault(); return; }
    else if (key === 'Home') { if (o.onHome) o.onHome(); e.preventDefault(); return; }
    else if (key === 'Escape' && (pinned || !tip.hidden)) { unpin(); return; }
  }
  function onDbl(e: MouseEvent): void { e.preventDefault(); if (o.onHome) o.onHome(); }

  /* ---------- size, visibility, theme ---------- */
  function resize(): void {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    const r = min(window.devicePixelRatio || 1, 2.5);
    if (w === W && h === H && r === dpr) return;
    /* (a stage only a few pixels across, while a page is being laid out, still has a globe of some size: nothing below divides by it or draws a circle of less than nothing) */
    W = w; H = h; dpr = r; R0 = max(4, min(W, H) / 2 - max(10, min(W, H) * 0.05));
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    draw(); dirty = false;
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : null;
  if (ro) ro.observe(stage); else window.addEventListener('resize', resize);
  const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((es) => { onScreen = es[es.length - 1].isIntersecting; if (onScreen) invalidate(); }) : null;
  if (io) io.observe(stage);
  const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function recolour(): void { C = palette(); invalidate(); }
  if (mq && typeof mq.addEventListener === 'function') mq.addEventListener('change', recolour);
  function onVisible(): void { if (!document.hidden) invalidate(); }
  document.addEventListener('visibilitychange', onVisible);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (!dead) invalidate(); });

  canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointercancel', onCancel);
  canvas.addEventListener('pointerleave', onLeave); canvas.addEventListener('dblclick', onDbl);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  stage.addEventListener('keydown', onKey);
  /* for tests, on every page that has a globe: asked with a `fh:turn` event, the stage writes how the globe is turned on itself (data-turn) */
  function onTurnAsked(): void { stage.dataset.turn = JSON.stringify({ lon: view.lon, lat: view.lat, rotate: rotation(view), tiltMax: TILT_MAX, zoom: k, moving: !!(viewT || spin || k !== kT) }); }
  stage.addEventListener('fh:turn', onTurnAsked);
  resize();

  /* seen whole, the globe leans towards the place rather than looking straight down on it, so north stays
     comfortably up; zoomed in, the place sits in the middle (globe-turn.ts lookTarget) */
  function target(ll: LonLat): Turn { return lookTarget(ll, kT); }
  return {
    setData, locate, zoomBy, unpin,
    /* glide so that ll sits in the middle (ms = how gently); jump = no glide */
    lookAt(ll, ms, jump) { if (!ll) return; spin = null; sT = null; sV = { lon: 0, lat: 0 }; if (jump || reduced()) { view = target(ll); viewT = null; invalidate(); } else { viewT = target(ll); tau = ms || 400; wake(); } },
    zoomTo(z, jump) { sK = null; sKv = 0; kT = clamp(z, 1, K_MAX); if (jump || reduced()) k = kT; invalidate(); },
    settle(ll, zoomMax) {
      if (!ll || reduced()) return;
      viewT = null;
      if (zoomMax != null && clamp(zoomMax, 1, K_MAX) < kT) { sK = clamp(zoomMax, 1, K_MAX); kT = k; }
      sT = target(ll);
      /* a long way to go takes longer, not faster: from rest the approach peaks at (angle / time constant / e), kept under SWIFT */
      sTau = max(CALM, apartDeg(view, sT) / (SWIFT * Math.E) * 1000);
      wake();
    },
    highlight(key) { if (lit !== key) { lit = key || null; invalidate(); } },
    view() { setProj(); return { centre: centre(), zoom: k, rotate: rotation(view), tilt: view.lat, tiltMax: TILT_MAX, states: statesA, moving: !!(viewT || spin || k !== kT || ((sT || sK != null) && !handBusy(performance.now()))), held: handBusy(performance.now()) }; },
    /* where a marker is on the canvas right now (for tests and for placing things beside it) */
    spot(key) { const m = M.get(key); return m && m.vis ? { x: m.sx, y: m.sy, r: m.sr } : null; },
    project(ll) { setProj(); return geoDistance(centre(), ll) < PI / 2 ? proj(ll) : null; },
    arcs() { return Array.from(AR.values()).map((a) => ({ key: a.key, drawn: a.v, alpha: a.a, n: a.n })); },
    setHomes(list) {
      HOMES = list.map((h) => ({ ...h, vis: false, sx: 0, sy: 0, sr: 0 }));
      if (pinned && pinned.type === 'home' && !homeOf(pinned.key)) unpin();
      invalidate();
    },
    homesShown(on, dim) {
      homesOn = on; homesDim = !!dim;
      homesT = homesOn ? (homesDim ? 0.32 : 1) : 0;
      if (!homesOn && pinned && pinned.type === 'home') unpin();
      if (reduced()) homesA = homesT;
      if (homesA !== homesT) wake(); else invalidate();
    },
    homeSpot(key) { const h = homeOf(key); return h && h.vis ? { x: h.sx, y: h.sy, r: h.sr, alpha: homesA } : null; },
    showHome(key) {
      const h = homeOf(key);
      if (!h) return;
      if (!homesOn) this.homesShown(true, homesDim);
      this.lookAt(h.at, 450);
      pin({ type: 'home', key: h.key, name: h.name }, W / 2, H / 2);
    },
    retip() { if (pinned) { const p = pinned; showTip(p, W / 2, H / 2, true); } },
    destroy() {
      dead = true; cancelAnimationFrame(raf); cancelAnimationFrame(hoverRaf); clearTimeout(handTimer);
      if (ro) ro.disconnect(); else window.removeEventListener('resize', resize);
      if (io) io.disconnect();
      if (mq && typeof mq.removeEventListener === 'function') mq.removeEventListener('change', recolour);
      document.removeEventListener('visibilitychange', onVisible);
      canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointercancel', onCancel);
      canvas.removeEventListener('pointerleave', onLeave); canvas.removeEventListener('dblclick', onDbl);
      canvas.removeEventListener('wheel', onWheel); stage.removeEventListener('keydown', onKey); stage.removeEventListener('fh:turn', onTurnAsked);
    }
  };
}

/* ---------- following the family: when the view moves, and where to ----------

   The page tells the follower what is shown each time the year changes; the follower answers with a view
   to drift to (Globe.settle) only when the rule below says the view should move. It draws nothing and
   keeps no clock of its own, so it can be run on a list of years to see what it would do.

   THE RULE
   1. What matters. The places are ranked by how many people they hold; the largest that together hold
      85% of the people are "the places that matter". A place that mattered goes on mattering until it
      holds less than 5%, so a place hovering around the line does not flip in and out.
   2. Where to look. The middle of the smallest circle around the places that matter, not their weighted
      centre. A family on two continents therefore gets one view between them, which stays put while people
      are born and die on either side, instead of a view that swings toward whichever side is larger this
      decade. If the globe has been zoomed in too far for that circle to fit, it zooms out just enough
      (never in, and never past the whole globe). If the circle is wider than the globe can show at all
      (about 55° from the middle: America and Australia), the place farthest from where most of the people
      are is left out, and the next, until it fits; people already in view count double in that, so the
      view stays with the side it shows until the other side holds twice as many.
   3. Hold. The view is kept as long as that middle is within a fifth of what the globe shows (12° on the
      whole globe) of where the view already looks, and no place that matters has dropped out of sight that
      the new middle would bring back.
   4. Move, slowly, and only when it is clear. The view moves when rule 3 has failed for 6 years of
      scrubbing in a row and for at least 0.7 seconds, or when the year has come to rest for 0.9 seconds.
      Within ten seconds of a move, a move back toward where the view came from needs four times as long
      (24 years and 2.8 s), so it cannot go to and fro between two continents. The move itself is
      Globe.settle: critically damped, a time constant of 1.2 s (longer for a long way: never faster than
      12° a second), from rest, no overshoot, stopping exactly on the target.
   5. The hand wins. While the globe is touched, dragged or still spinning, and for 2.5 s after, nothing
      moves it; turning or zooming it by hand also drops the move in progress, and the view stays where the
      member left it until rule 4 next decides to move.
   6. Reduced motion. Nothing drifts. The view jumps, once, when the year the member was dragging comes to
      rest, at a step of Play when rule 4 says move (Play then goes a decade at a step), and on the member's
      own actions (the centre button, choosing a war or an era).
   7. Journeys. While an arc is shown, its two ends are places that matter: they are added to the circle of
      rule 2 after the 85% is chosen (they do not compete for it), each counted once with the weight of its
      travellers, so an end that is already in sight changes nothing and one that is not is brought in by
      rules 3 and 4 like any other place: slowly, after six years, never to and fro. So that the view does not
      go out for an arc and straight back when it fades, an end goes on mattering for 25 years of the
      scrubber after its arc was last shown: the arcs of one migration, decade after decade, are then one
      steady frame. When the circle would be wider than the globe can show, rule 2 leaves out the place
      farthest from where the people are, and an arc's far end, which weighs little, goes first: a journey
      never takes the view away from the family. */
export interface FollowPlace {
  key: string;
  at: LonLat;
  /** how many people */
  n: number;
  /** an end of a journey that is shown (rule 7), not a place people are at; n is then its travellers */
  arc?: boolean;
}
export interface FollowView {
  centre: LonLat;
  /** the closest the globe may be zoomed for the places that matter to stay in sight */
  zoomMax: number;
}
export interface Follower {
  /** what is shown now, at this year of the scrubber, at this time (ms) and zoom: a view to settle on, or null to stay.
      wait: only take note (reduced motion while the year is being dragged); rest() then decides */
  update(places: FollowPlace[], year: number, now: number, zoom?: number, wait?: boolean): FollowView | null;
  /** the year has come to rest: decide now */
  rest(now: number, zoom?: number): FollowView | null;
  /** start again from what is shown (the member asked to be taken to the family): the view to go to */
  reset(places?: FollowPlace[]): FollowView | null;
  /** where the view is meant to be looking */
  target(): FollowView | null;
}
/** The numbers of the rule. */
export const FOLLOW = { core: 0.85, leave: 0.05, fit: 0.82, hold: 0.22, years: 6, ms: 700, back: 4, backWithin: 10000, rest: 900, arcYears: 25 } as const;

interface Framing {
  c: Vec3;
  /** the places that matter */
  pts: Vec3[];
  zoomMax: number;
}
function dot(a: Vec3, b: Vec3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function unit(v: Vec3): Vec3 | null { const l = sqrt(dot(v, v)); return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : null; }
function apart(a: Vec3, b: Vec3): number { return Math.acos(clamp(dot(a, b), -1, 1)); }
function lonLat(v: Vec3): LonLat { return [Math.atan2(v[1], v[0]) * DEG, Math.asin(clamp(v[2], -1, 1)) * DEG]; }
/* the middle of the smallest circle on the sphere around the points: the midpoint of the two farthest apart
   when that holds them all, otherwise walked in towards the farthest point in ever smaller steps */
function capCentre(pts: Vec3[]): Vec3 {
  if (pts.length === 1) return pts[0];
  let a = pts[0], b = pts[1], far = -1;
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) { const d = apart(pts[i], pts[j]); if (d > far) { far = d; a = pts[i]; b = pts[j]; } }
  let c = unit([a[0] + b[0], a[1] + b[1], a[2] + b[2]]) || a;
  if (pts.every((p) => apart(c, p) <= far / 2 + 1e-6)) return c;
  for (let i = 1; i <= 120; i++) {
    let f = pts[0], fd = -1;
    for (const p of pts) { const d = apart(c, p); if (d > fd) { fd = d; f = p; } }
    c = unit([c[0] + (f[0] - c[0]) / (i + 1), c[1] + (f[1] - c[1]) / (i + 1), c[2] + (f[2] - c[2]) / (i + 1)]) || c;
  }
  return c;
}

export function follower(): Follower {
  let T: Framing | null = null, want: Framing | null = null, from: Vec3 | null = null;
  let core = new Set<string>(), since = 0, years = 0, lastYear: number | null = null, moved = -Infinity;
  /* the ends of the arcs shown now or lately (rule 7), with the year of the scrubber each was last shown at */
  const ends = new Map<string, { v: Vec3; n: number; year: number | null }>();
  /* how far from the middle a place may sit and still be comfortably in sight, at this zoom */
  function cap(zoom: number): number { return Math.asin(min(1, FOLLOW.fit / max(1, zoom))); }

  function desired(places: FollowPlace[], year: number | null): Framing | null {
    const list = places.filter((p) => p.n > 0 && !p.arc).sort((x, y) => y.n - x.n || (x.key < y.key ? -1 : 1));
    places.forEach((p) => { if (p.arc && p.n > 0) ends.set(p.key, { v: cart(p.at), n: p.n, year }); });
    for (const [k, e] of ends) if (year != null && e.year != null && Math.abs(year - e.year) > FOLLOW.arcYears) ends.delete(k);
    let total = 0;
    for (const p of list) total += p.n;
    if (!total) return null;
    const next = new Set<string>();
    let held = 0;
    for (const p of list) { if (held >= FOLLOW.core * total) break; next.add(p.key); held += p.n; }
    for (const p of list) if (core.has(p.key) && p.n >= FOLLOW.leave * total) next.add(p.key);
    core = next;
    /* each with its weight: its people, counted double while the view already shows the place */
    const whole = cap(1), at = T ? T.c : null;
    let pts = list.filter((p) => next.has(p.key)).map((p) => { const v = cart(p.at); return { v, w: p.n * (at && apart(at, v) <= whole ? 2 : 1) }; });
    for (const e of ends.values()) pts.push({ v: e.v, w: e.n });
    for (;;) {
      const vs = pts.map((p) => p.v), c = capCentre(vs);
      let r = 0;
      for (const v of vs) r = max(r, apart(c, v));
      if (r <= whole || pts.length < 2) return { c, pts: vs, zoomMax: r > 0.01 ? max(1, FOLLOW.fit / sin(min(r, PI / 2))) : Infinity };
      /* too wide to show: leave out the place farthest from where most of the people are */
      const sum: Vec3 = [0, 0, 0];
      for (const p of pts) { sum[0] += p.v[0] * p.w; sum[1] += p.v[1] * p.w; sum[2] += p.v[2] * p.w; }
      const g = unit(sum) || pts[0].v;
      let far = pts[0], fd = -1;
      for (const p of pts) { const d = apart(g, p.v); if (d > fd) { fd = d; far = p; } }
      pts = pts.filter((p) => p !== far);
    }
  }
  function holds(t: Framing, d: Framing, zoom: number): boolean {
    const z = min(zoom, t.zoomMax), reach = cap(z);
    if (d.zoomMax < z - 0.01) return false;
    if (apart(t.c, d.c) > FOLLOW.hold * reach) return false;
    for (const p of d.pts) if (apart(t.c, p) > reach + 1e-6 && apart(d.c, p) <= reach) return false;
    return true;
  }
  /* heading back the way the view came: the new middle lies within 60° of the direction of the old one */
  function back(t: Framing, d: Framing): boolean {
    if (!from) return false;
    const k1 = dot(from, t.c), k2 = dot(d.c, t.c);
    const a = unit([from[0] - k1 * t.c[0], from[1] - k1 * t.c[1], from[2] - k1 * t.c[2]]), b = unit([d.c[0] - k2 * t.c[0], d.c[1] - k2 * t.c[1], d.c[2] - k2 * t.c[2]]);
    return !!a && !!b && dot(a, b) > 0.5;
  }
  function view(f: Framing): FollowView { return { centre: lonLat(f.c), zoomMax: f.zoomMax }; }
  function commit(d: Framing, now: number): FollowView { from = T ? T.c : null; T = d; since = 0; years = 0; moved = now; return view(d); }

  return {
    update(places, year, now, zoom, wait) {
      const d = desired(places, year), was = lastYear;
      lastYear = year; want = d;
      if (!d) { since = 0; years = 0; return null; }
      if (!T) return commit(d, -Infinity);
      if (wait) { since = 0; years = 0; return null; }
      if (holds(T, d, zoom || 1)) { since = 0; years = 0; return null; }
      if (!since) { since = now; years = 0; }
      if (was != null) years += Math.abs(year - was);
      const k = now - moved < FOLLOW.backWithin && back(T, d) ? FOLLOW.back : 1;
      return years >= FOLLOW.years * k && now - since >= FOLLOW.ms * k ? commit(d, now) : null;
    },
    rest(now, zoom) { return T && want && !holds(T, want, zoom || 1) ? commit(want, now) : null; },
    reset(places) {
      const d = places ? desired(places, lastYear) : want;
      if (!d) return null;
      T = null; from = null; want = d;
      return commit(d, -Infinity);
    },
    target() { return T ? view(T) : null; },
  };
}
