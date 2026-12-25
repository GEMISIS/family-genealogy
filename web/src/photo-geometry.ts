/* The arithmetic of the boxes on a picture, kept apart from the page so it can be tested on its own
   (photo-geometry.test.ts): where a box is on the screen at a given zoom and pan, which point of the
   picture a finger is on, where each person's name tab goes so the tabs neither leave the picture nor
   cover each other, where the small card beside a chosen box goes, and the order people are read out in.

   Nothing here looks at the pixels of a picture. A box is only ever where a person drew it. */

/** Where in a picture: fractions of its width and height (0–1), from its top left corner. */
export interface Frac {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How the picture lies on the stage: its fitted size, where the fitted picture's corner is, and the zoom and pan on top. */
export interface View {
  /** the fitted picture's size at zoom 1, in pixels */
  fw: number;
  fh: number;
  /** the fitted picture's top left corner on the stage */
  left: number;
  top: number;
  /** zoom (1 = fitted) and pan, in stage pixels */
  z: number;
  tx: number;
  ty: number;
}

/** A box of the picture as a rectangle of the stage, in pixels. */
export function toScreen(r: Frac, v: View): Frac {
  return { x: v.left + v.tx + r.x * v.fw * v.z, y: v.top + v.ty + r.y * v.fh * v.z, w: r.w * v.fw * v.z, h: r.h * v.fh * v.z };
}

/** A point of the stage as fractions of the picture (outside it: below 0 or above 1). */
export function toPicture(px: number, py: number, v: View): { x: number; y: number } {
  return { x: (px - v.left - v.tx) / (v.z * v.fw), y: (py - v.top - v.ty) / (v.z * v.fh) };
}

/** Where a name tab goes: under its box, over it, or (when neither has room) inside it along the bottom edge;
    `dx` moves the tab sideways from the centre of the box, in screen pixels, to keep it on the picture. */
export interface TabPlace {
  side: 'below' | 'above' | 'inside';
  dx: number;
}

/** One box and the size its tab has on the screen (the tab keeps its size at any zoom). */
export interface TabBox extends Frac {
  /** the tab's width and height in screen pixels; 0 when the tab is not shown */
  lw: number;
  lh: number;
}

interface Rect { x: number; y: number; w: number; h: number }
function overlaps(a: Rect, b: Rect): boolean { return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h; }

/**
 * Places the name tabs of the boxes on a picture shown `pw` × `ph` pixels large (the zoom included). Boxes
 * are taken in the order given (left to right reads best): each tab goes under its box if it fits inside
 * the picture there and covers no tab placed before it, else over the box, else under it anyway if it fits
 * the picture, else inside the box. `gap` is the space between box and tab, in pixels.
 */
export function placeTabs(boxes: TabBox[], pw: number, ph: number, gap = 3): TabPlace[] {
  const done: Rect[] = [];
  return boxes.map((b) => {
    if (!b.lw || !b.lh) return { side: 'below', dx: 0 };
    const bx = b.x * pw, by = b.y * ph, bw = b.w * pw, bh = b.h * ph;
    const centred = bx + bw / 2 - b.lw / 2, room = Math.max(0, pw - b.lw - 2);
    const left = b.lw >= pw - 4 ? (pw - b.lw) / 2 : Math.min(Math.max(centred, 2), room);
    const dx = Math.round((left - centred) * 10) / 10;
    const below: Rect = { x: left, y: by + bh + gap, w: b.lw, h: b.lh }, above: Rect = { x: left, y: by - gap - b.lh, w: b.lw, h: b.lh };
    const fitsBelow = below.y + below.h <= ph, fitsAbove = above.y >= 0;
    const free = (r: Rect): boolean => !done.some((d) => overlaps(d, r));
    let side: TabPlace['side'], rect: Rect;
    if (fitsBelow && free(below)) { side = 'below'; rect = below; }
    else if (fitsAbove && free(above)) { side = 'above'; rect = above; }
    else if (fitsBelow) { side = 'below'; rect = below; }
    else if (fitsAbove) { side = 'above'; rect = above; }
    else { side = 'inside'; rect = { x: left, y: by + bh - gap - b.lh, w: b.lw, h: b.lh }; }
    done.push(rect);
    return { side, dx };
  });
}

/**
 * Where the small card for a chosen box goes on a stage `sw` × `sh` pixels large: under the box (`box`, in
 * stage pixels) when it fits there, else over it, else against the bottom of the stage; sideways it starts
 * at the box's left edge and is kept `pad` pixels inside the stage.
 */
export function placeCard(box: Frac, cw: number, ch: number, sw: number, sh: number, pad = 8, gap = 10): { x: number; y: number } {
  const x = Math.round(Math.min(Math.max(box.x + box.w / 2 - cw / 2, pad), Math.max(pad, sw - cw - pad)));
  /* the part of the box that can be seen: a box larger than the stage is measured from what shows */
  const top = Math.max(box.y, 0), bottom = Math.min(box.y + box.h, sh);
  if (bottom + gap + ch <= sh - pad) return { x, y: Math.round(bottom + gap) };
  if (top - gap - ch >= pad) return { x, y: Math.round(top - gap - ch) };
  return { x, y: Math.round(Math.max(pad, sh - ch - pad)) };
}

/** Something marked on a picture, as far as its order goes. */
export interface Placed {
  region: Frac | null;
  /** place in the row from left to right where somebody has said (1 = leftmost) */
  order: number | null;
}

/**
 * The marks of a picture in reading order. Names on a stone or a page: one list from the top. Faces: when
 * somebody has numbered every one of them from the left, that numbering; otherwise rows from the back (top)
 * to the front, each from the left, a new row starting where faces sit clearly lower than the row above
 * (and one face standing apart is not a row: then all are one row from the left).
 */
export function readingRows<T extends Placed>(marks: T[], paper: boolean): T[][] {
  const placed = marks.filter((t) => t.region);
  if (!placed.length) return [];
  const cx = (t: T): number => (t.region ? t.region.x + t.region.w / 2 : 0), cy = (t: T): number => (t.region ? t.region.y + t.region.h / 2 : 0);
  if (paper) return [placed.slice().sort((a, b) => cy(a) - cy(b) || cx(a) - cx(b))];
  if (placed.every((t) => t.order != null)) return [placed.slice().sort((a, b) => (a.order || 0) - (b.order || 0) || cx(a) - cx(b))];
  const heights = placed.map((t) => (t.region ? t.region.h : 0)).sort((a, b) => a - b), step = heights[Math.floor(heights.length / 2)] * 0.9;
  let rows: T[][] = [];
  placed.slice().sort((a, b) => cy(a) - cy(b)).forEach((t) => {
    const row = rows[rows.length - 1];
    if (row && cy(t) - row.reduce((s, x) => s + cy(x), 0) / row.length <= step) row.push(t); else rows.push([t]);
  });
  if (rows.some((r) => r.length < 2)) rows = [placed.slice()];
  rows.forEach((r) => { r.sort((a, b) => cx(a) - cx(b) || cy(a) - cy(b)); });
  return rows;
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
/** 1 → "first", 3 → "third", 21 → "21st" */
export function ordinal(n: number): string {
  if (n >= 1 && n <= ORDINALS.length) return ORDINALS[n - 1];
  const t = n % 100, s = t >= 11 && t <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th';
  return n + s;
}

/** The words for where the `i`-th mark (0 first) of row `row` of `rows` is: "third from the left in the back row". */
export function whereWords(i: number, row: number, rows: number, paper: boolean): string {
  if (paper) return ordinal(i + 1) + ' from the top';
  const which = rows < 2 ? '' : row === 0 ? ' in the back row' : row === rows - 1 ? ' in the front row' : rows === 3 ? ' in the middle row' : ' in row ' + (row + 1);
  return ordinal(i + 1) + ' from the left' + which;
}
