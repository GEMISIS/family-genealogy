/* npx tsx --test web/src/photo-geometry.test.ts   (the boxes on a picture: web/src/photo-geometry.ts) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ordinal, placeCard, placeTabs, readingRows, toPicture, toScreen, whereWords } from './photo-geometry.ts';
import type { View } from './photo-geometry.ts';

const near = (a: number, b: number, msg?: string): void => { assert.ok(Math.abs(a - b) < 1e-9, (msg || '') + ' ' + a + ' ≠ ' + b); };

test('a box lands on the same part of the picture at any zoom and pan, and back again', () => {
  const r = { x: 0.25, y: 0.4, w: 0.1, h: 0.2 };
  const fitted: View = { fw: 800, fh: 500, left: 40, top: 20, z: 1, tx: 0, ty: 0 };
  assert.deepEqual(toScreen(r, fitted), { x: 240, y: 220, w: 80, h: 100 });
  /* zoomed 2.5 times about a point, then panned: the box grows with the picture and keeps its place on it */
  const zoomed: View = { ...fitted, z: 2.5, tx: -610, ty: -333 };
  const s = toScreen(r, zoomed);
  near(s.w, 200); near(s.h, 250);
  near(s.x, 40 - 610 + 0.25 * 800 * 2.5); near(s.y, 20 - 333 + 0.4 * 500 * 2.5);
  /* the corners of the box on the screen are the corners of the region in the picture */
  for (const v of [fitted, zoomed, { ...zoomed, z: 6, tx: -2000, ty: 15 }]) {
    const b = toScreen(r, v), a = toPicture(b.x, b.y, v), c = toPicture(b.x + b.w, b.y + b.h, v);
    near(a.x, r.x); near(a.y, r.y); near(c.x, r.x + r.w); near(c.y, r.y + r.h);
  }
});

test('a point off the picture is outside 0–1', () => {
  const v: View = { fw: 400, fh: 300, left: 100, top: 50, z: 1, tx: 0, ty: 0 };
  const p = toPicture(90, 40, v);
  assert.ok(p.x < 0 && p.y < 0);
  const q = toPicture(510, 360, v);
  assert.ok(q.x > 1 && q.y > 1);
});

test('a name tab goes under its box, over it at the bottom of the picture, inside it when the box fills the picture', () => {
  const [a, b, c] = placeTabs([
    { x: 0.4, y: 0.1, w: 0.2, h: 0.2, lw: 90, lh: 24 },
    { x: 0.05, y: 0.8, w: 0.1, h: 0.18, lw: 90, lh: 24 },
    { x: 0, y: 0, w: 1, h: 1, lw: 90, lh: 24 },
  ], 1000, 600);
  assert.equal(a.side, 'below'); assert.equal(a.dx, 0);
  assert.equal(b.side, 'above');
  assert.equal(c.side, 'inside');
});

test('a tab near an edge is moved sideways to stay on the picture', () => {
  const [l, r] = placeTabs([
    { x: 0, y: 0.2, w: 0.05, h: 0.1, lw: 120, lh: 24 },
    { x: 0.96, y: 0.2, w: 0.04, h: 0.1, lw: 120, lh: 24 },
  ], 800, 600);
  /* centred, the left tab would start at 20 - 60 = -40: it starts at 2 instead */
  assert.equal(l.dx, 42);
  /* the right one ends 2 pixels inside the right edge */
  assert.equal(r.dx, Math.round((800 - 120 - 2 - (0.98 * 800 - 60)) * 10) / 10);
  assert.ok(r.dx < 0);
});

test('neighbours whose tabs would collide have them by turns under and over the boxes', () => {
  const out = placeTabs([
    { x: 0.2, y: 0.3, w: 0.1, h: 0.15, lw: 140, lh: 24 },
    { x: 0.27, y: 0.31, w: 0.1, h: 0.15, lw: 140, lh: 24 },
    { x: 0.7, y: 0.3, w: 0.1, h: 0.15, lw: 140, lh: 24 },
  ], 1000, 700);
  assert.deepEqual(out.map((o) => o.side), ['below', 'above', 'below']);
});

test('tabs that are not shown are left alone', () => {
  assert.deepEqual(placeTabs([{ x: 0.1, y: 0.1, w: 0.1, h: 0.1, lw: 0, lh: 0 }], 500, 500), [{ side: 'below', dx: 0 }]);
});

test('the card goes under the box, else over it, else against the bottom, and stays inside the stage', () => {
  assert.deepEqual(placeCard({ x: 100, y: 50, w: 80, h: 100 }, 240, 120, 800, 600), { x: 20, y: 160 });
  assert.deepEqual(placeCard({ x: 300, y: 420, w: 80, h: 100 }, 240, 120, 800, 600), { x: 220, y: 290 });
  /* a box that fills the stage: the card sits at the bottom */
  assert.deepEqual(placeCard({ x: -100, y: -100, w: 1200, h: 900 }, 240, 120, 800, 600), { x: 380, y: 472 });
  /* at the right edge of a narrow stage */
  assert.deepEqual(placeCard({ x: 360, y: 20, w: 30, h: 40 }, 260, 120, 390, 400), { x: 122, y: 70 });
});

test('faces are read in rows from the back, each from the left', () => {
  const t = (id: string, x: number, y: number, order: number | null = null) => ({ id, region: { x, y, w: 0.1, h: 0.12 }, order });
  const rows = readingRows([t('front-r', 0.7, 0.5), t('back-l', 0.1, 0.1), t('front-l', 0.2, 0.52), t('back-r', 0.6, 0.12), { id: 'none', region: null, order: null }], false);
  assert.deepEqual(rows.map((r) => r.map((x) => x.id)), [['back-l', 'back-r'], ['front-l', 'front-r']]);
  /* one face standing apart is not a row: one row from the left */
  const apart = readingRows([t('a', 0.5, 0.1), t('b', 0.1, 0.5), t('c', 0.3, 0.52)], false);
  assert.deepEqual(apart.map((r) => r.map((x) => x.id)), [['b', 'c', 'a']]);
  /* somebody numbered all of them: that order stands */
  const numbered = readingRows([t('a', 0.1, 0.1, 3), t('b', 0.5, 0.1, 1), t('c', 0.3, 0.5, 2)], false);
  assert.deepEqual(numbered.map((r) => r.map((x) => x.id)), [['b', 'c', 'a']]);
  /* names on a stone: from the top */
  const stone = readingRows([t('low', 0.1, 0.6), t('high', 0.4, 0.2)], true);
  assert.deepEqual(stone.map((r) => r.map((x) => x.id)), [['high', 'low']]);
});

test('positions are said in words', () => {
  assert.equal(ordinal(1), 'first'); assert.equal(ordinal(3), 'third'); assert.equal(ordinal(12), 'twelfth');
  assert.equal(ordinal(13), '13th'); assert.equal(ordinal(21), '21st'); assert.equal(ordinal(22), '22nd'); assert.equal(ordinal(111), '111th');
  assert.equal(whereWords(2, 0, 1, false), 'third from the left');
  assert.equal(whereWords(0, 0, 2, false), 'first from the left in the back row');
  assert.equal(whereWords(1, 1, 2, false), 'second from the left in the front row');
  assert.equal(whereWords(0, 1, 3, false), 'first from the left in the middle row');
  assert.equal(whereWords(1, 0, 1, true), 'second from the top');
});
