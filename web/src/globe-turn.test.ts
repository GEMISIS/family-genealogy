/* npx tsx --test web/src/globe-turn.test.ts   (how the globe turns: web/src/globe-turn.ts; and the backdrop of
   places lived: web/src/places-lived.ts)

   Every person and place here is invented or general geography. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIRST_VIEW, FLING_MAX, TILT_MAX, apartDeg, clampLat, dampStep, dragTurn, flight, flingOf, fromRotation, keyTurn, lonDelta, lookTarget, normal, rotation, sameTurn, towards, wrapLon } from './globe-turn.ts';
import type { Turn } from './globe-turn.ts';
import { buildLived, lastLivedPlace, latestHome, markOf } from './places-lived.ts';
import type { LivedFact, Locate } from './places-lived.ts';

const near = (a: number, b: number, eps = 1e-9): boolean => Math.abs(a - b) <= eps;
function within(t: Turn): void {
  assert.ok(Number.isFinite(t.lon) && Number.isFinite(t.lat), 'finite ' + JSON.stringify(t));
  assert.ok(t.lon >= -180 && t.lon < 180, 'longitude wrapped ' + t.lon);
  assert.ok(Math.abs(t.lat) <= TILT_MAX + 1e-9, 'tilt within the limit ' + t.lat);
}
/* a small seeded random, so that a failure can be repeated */
function rng(seed: number): () => number { let x = seed >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; }; }

/* ---------------------------------------------------------------- limits */

test('the tilt limit keeps both poles off the middle of the disc', () => {
  assert.ok(TILT_MAX >= 70 && TILT_MAX <= 80);
  assert.equal(clampLat(89), TILT_MAX);
  assert.equal(clampLat(-120), -TILT_MAX);
  assert.equal(clampLat(12.5), 12.5);
  assert.equal(clampLat(NaN), 0);
  within(FIRST_VIEW);
});

test('wrapLon: any longitude into [-180, 180)', () => {
  assert.equal(wrapLon(0), 0);
  assert.equal(wrapLon(180), -180);
  assert.equal(wrapLon(-180), -180);
  assert.equal(wrapLon(190), -170);
  assert.equal(wrapLon(-190), 170);
  assert.equal(wrapLon(720 + 45), 45);
  assert.equal(wrapLon(-1080 - 30), -30);
  assert.equal(wrapLon(Infinity), 0);
});

test('rotation: never any roll, and the middle of the disc is the view', () => {
  const r = rotation({ lon: -82.5, lat: 40 });
  assert.deepEqual(r, [82.5, -40, 0]);
  assert.equal(rotation(normal({ lon: 500, lat: 99 }))[2], 0);
});

/* ---------------------------------------------------------------- old orientations */

test('fromRotation: an old rotation becomes the view it had in the middle', () => {
  assert.deepEqual(fromRotation([40, -40, 0]), { lon: -40, lat: 40 });
  /* the roll is dropped: it turned the picture about its own middle */
  assert.deepEqual(fromRotation([40, -40, 63]), { lon: -40, lat: 40 });
  /* past the limit: held at it */
  assert.deepEqual(fromRotation([0, -88, 0]), { lon: 0, lat: TILT_MAX });
  /* upside down: over the north pole and down the far side; the middle was at 60° N on the other side of the world */
  const over = fromRotation([10, -120, 180]);
  assert.ok(near(over.lat, 60) && near(over.lon, 170), JSON.stringify(over));
  const under = fromRotation([-30, 135, 0]);
  assert.ok(near(under.lat, -45) && near(under.lon, -150), JSON.stringify(under));
  /* any rotation at all lands within the limits */
  const r = rng(7);
  for (let i = 0; i < 2000; i++) within(fromRotation([r() * 2000 - 1000, r() * 2000 - 1000, r() * 720 - 360]));
  within(fromRotation([NaN, NaN, NaN]));
});

/* ---------------------------------------------------------------- dragging */

test('dragTurn: sideways turns about the axis, up and down tilts, the point under the pointer stays under it near the middle', () => {
  const R = 200, t0: Turn = { lon: 10, lat: 0 };
  /* dragging right by a tenth of the radius moves the surface right: the middle is now further west by that arc */
  const right = dragTurn(t0, 20, 0, R);
  assert.ok(near(right.lon, 10 - 0.1 * 180 / Math.PI, 1e-9) && right.lat === 0, JSON.stringify(right));
  /* dragging down pulls the north towards the middle */
  const down = dragTurn(t0, 0, 20, R);
  assert.ok(near(down.lat, 0.1 * 180 / Math.PI) && down.lon === 10, JSON.stringify(down));
  /* the same drag on a globe zoomed in (twice the radius on the screen) turns it half as far */
  const zoomed = dragTurn(t0, 20, 20, 2 * R);
  assert.ok(near(t0.lon - zoomed.lon, (t0.lon - right.lon) / 2) && near(zoomed.lat, down.lat / 2));
  /* at 60° N a sideways drag turns twice the longitude, so the point in the middle keeps up with the pointer */
  const north = dragTurn({ lon: 0, lat: 60 }, 20, 0, R);
  assert.ok(near(north.lon, -2 * 0.1 * 180 / Math.PI, 1e-9), JSON.stringify(north));
});

test('dragTurn: the tilt stops at the limit and comes straight back', () => {
  let t: Turn = { lon: 0, lat: 0 };
  for (let i = 0; i < 100; i++) t = dragTurn(t, 0, 40, 200);
  assert.equal(t.lat, TILT_MAX);
  /* no hysteresis: the first drag the other way tilts away from the pole at once */
  const back = dragTurn(t, 0, -20, 200);
  assert.ok(back.lat < TILT_MAX && near(back.lat, TILT_MAX - 0.1 * 180 / Math.PI));
  for (let i = 0; i < 100; i++) t = dragTurn(t, 0, -40, 200);
  assert.equal(t.lat, -TILT_MAX);
});

test('dragTurn: dragging in every direction and in circles for a long time keeps north up and the tilt within the limit', () => {
  const r = rng(42);
  let t: Turn = { ...FIRST_VIEW };
  for (let i = 0; i < 20000; i++) {
    const a = i * 0.07, s = 5 + r() * 60;
    t = dragTurn(t, Math.cos(a) * s + (r() - 0.5) * 30, Math.sin(a) * s + (r() - 0.5) * 30, 40 + r() * 1200);
    within(t);
    assert.equal(rotation(t)[2], 0);
  }
});

/* ---------------------------------------------------------------- flights */

test('lonDelta and flight: the short way round', () => {
  assert.equal(lonDelta(170, -170), 20);
  assert.equal(lonDelta(-170, 170), -20);
  assert.equal(lonDelta(0, 180), -180);
  const f = flight({ lon: 170, lat: 10 }, { lon: -170, lat: 30 });
  const mid = f(0.5);
  assert.ok(near(mid.lon, -180) && near(mid.lat, 20), JSON.stringify(mid));
  assert.ok(sameTurn(f(0), { lon: 170, lat: 10 }) && sameTurn(f(1), { lon: -170, lat: 30 }));
});

test('flight and towards never pass the tilt limit, from anywhere to anywhere', () => {
  const r = rng(3);
  for (let i = 0; i < 500; i++) {
    const a = normal({ lon: r() * 720 - 360, lat: r() * 200 - 100 }), b = normal({ lon: r() * 720 - 360, lat: r() * 200 - 100 });
    const f = flight(a, b);
    let prev = a, total = 0;
    for (let s = 0; s <= 1.0001; s += 0.02) { const x = f(s); within(x); total += Math.abs(lonDelta(prev.lon, x.lon)); prev = x; }
    /* the longitude goes no further than half the world */
    assert.ok(total <= 180 + 1e-6, 'went the long way: ' + total);
    let t = a;
    for (let k = 0; k < 200; k++) { t = towards(t, b, 0.08); within(t); }
    assert.ok(apartDeg(t, b) < 0.01, 'towards arrives');
  }
});

test('dampStep: the drift towards the family arrives without overshoot and within the limit', () => {
  const r = rng(11);
  for (let i = 0; i < 200; i++) {
    const a = normal({ lon: r() * 360 - 180, lat: r() * 150 - 75 }), b = normal({ lon: r() * 360 - 180, lat: r() * 150 - 75 });
    let t = a, v = { lon: 0, lat: 0 }, left = Infinity;
    const sign = Math.sign(b.lat - a.lat);
    for (let k = 0; k < 2000; k++) {
      const s = dampStep(t, b, v, 1200, 16);
      t = s.turn; v = s.v; left = s.left;
      within(t);
      /* never past the target's latitude */
      if (sign > 0) assert.ok(t.lat <= b.lat + 1e-9); else if (sign < 0) assert.ok(t.lat >= b.lat - 1e-9);
    }
    assert.ok(left < 1e-3 && apartDeg(t, b) < 1e-3, 'arrived ' + left);
  }
});

test('lookTarget: leans towards a place far north when the whole globe shows, never past the limit', () => {
  const whole = lookTarget([10, 60], 1), close = lookTarget([10, 60], 3);
  assert.ok(whole.lat < 60 && whole.lat > 45, JSON.stringify(whole));
  assert.deepEqual(close, { lon: 10, lat: 60 });
  within(lookTarget([0, 89.9], 7));
  within(lookTarget([0, -89.9], 7));
  within(lookTarget([540, 0], 1));
});

test('keyTurn: arrows turn and tilt within the same limits; smaller steps when zoomed in', () => {
  const t: Turn = { lon: 0, lat: 0 };
  assert.ok(keyTurn(t, 'ArrowLeft', 1)!.lon < 0 && keyTurn(t, 'ArrowRight', 1)!.lon > 0);
  assert.ok(keyTurn(t, 'ArrowUp', 1)!.lat > 0 && keyTurn(t, 'ArrowDown', 1)!.lat < 0);
  assert.ok(Math.abs(keyTurn(t, 'ArrowRight', 4)!.lon) < Math.abs(keyTurn(t, 'ArrowRight', 1)!.lon));
  assert.equal(keyTurn(t, 'Enter', 1), null);
  let x = t;
  for (let i = 0; i < 50; i++) x = keyTurn(x, 'ArrowUp', 1)!;
  assert.equal(x.lat, TILT_MAX);
  for (let i = 0; i < 100; i++) { x = keyTurn(x, i % 3 ? 'ArrowLeft' : 'ArrowDown', 1)!; within(x); }
});

test('flingOf: a fling carries on at the last speed; a pointer that stopped does not', () => {
  const hist: Array<[number, number, number]> = [[0, 0, 0], [16, 10, 2], [32, 20, 4], [48, 30, 6]];
  const v = flingOf(hist, 50)!;
  assert.ok(near(v.vx, 30 / 48) && near(v.vy, 6 / 48), JSON.stringify(v));
  assert.equal(flingOf(hist, 200), null);
  assert.equal(flingOf([[0, 0, 0], [40, 1, 0]], 41), null);
  assert.equal(flingOf([[0, 0, 0]], 1), null);
  const fast = flingOf([[0, 0, 0], [10, 900, 0]], 12)!;
  assert.equal(fast.vx, FLING_MAX);
});

/* ---------------------------------------------------------------- the backdrop of places lived */

const CENTRES: Record<string, [number, number]> = { 'US/OH': [-82.8, 40.3], 'US/VT': [-72.7, 44.0], US: [-96.5, 38.5], DE: [10.4, 51.1], 'GB/ENG': [-1.5, 52.6], GB: [-2, 54] };
const locate: Locate = (cc, rg) => CENTRES[rg ? cc + '/' + rg : cc] || null;
const fact = (person: string, cc: string, rg: string, year: number | null, kind: LivedFact['kind'] = 'home', at: [number, number] | null = null, place = ''): LivedFact => ({ person, cc, rg, at, place, year, kind });

test('markOf: own coordinates (to a hundredth of a degree), else the region, else the country, else nowhere', () => {
  assert.deepEqual(markOf({ cc: 'US', rg: 'OH', at: [-82.98765, 39.96123] }, locate), { key: 'x:-82.99,39.96', at: [-82.99, 39.96], exact: true, cc: 'US', rg: 'OH' });
  assert.deepEqual(markOf({ cc: 'US', rg: 'OH', at: null }, locate), { key: 'r:US/OH', at: CENTRES['US/OH'], exact: false, cc: 'US', rg: 'OH' });
  /* a region the map cannot place is counted in its country, as "somewhere in" the country */
  assert.deepEqual(markOf({ cc: 'DE', rg: 'BY', at: null }, locate), { key: 'r:DE/', at: CENTRES.DE, exact: false, cc: 'DE', rg: '' });
  assert.equal(markOf({ cc: '', rg: '', at: null }, locate), null);
  assert.equal(markOf({ cc: 'ZZ', rg: '', at: null }, locate), null);
});

test('buildLived: places merged, living relatives where they are now, everyone else as past residents with their years', () => {
  const facts: LivedFact[] = [
    fact('ada', 'US', 'OH', 1950, 'born'), fact('ada', 'US', 'VT', 1990),
    fact('ben', 'US', 'OH', 1890, 'born'), fact('ben', 'US', 'OH', 1910, 'census'), fact('ben', 'US', 'OH', 1920, 'census'),
    fact('cy', 'DE', 'BY', 1850, 'born'), fact('cy', 'DE', 'HE', 1870, 'home'),
    fact('dot', 'US', 'OH', null, 'born', [-82.99, 39.96], 'Millbrook, Ohio'), fact('eve', 'US', 'OH', 1975, 'journey', [-82.991, 39.962], 'Millbrook, Ohio'),
    fact('fay', '', '', 1900, 'born'),
  ];
  const now = new Map<string, LivedFact>([['ada', fact('ada', 'US', 'VT', 1990)]]);
  const r = buildLived(facts, now, locate);
  assert.equal(r.unplaced, 1);
  const by = new Map(r.places.map((p) => [p.key, p]));
  assert.deepEqual([...by.keys()].sort(), ['r:DE/', 'r:US/OH', 'r:US/VT', 'x:-82.99,39.96']);
  const vt = by.get('r:US/VT')!;
  assert.deepEqual(vt.now, ['ada']);
  /* ada is here now: not counted again among those who lived here before */
  assert.equal(vt.past.length, 0);
  const oh = by.get('r:US/OH')!;
  assert.deepEqual(oh.now, []);
  assert.deepEqual(oh.past, [{ id: 'ben', from: 1890, to: 1920 }, { id: 'ada', from: 1950, to: 1950 }]);
  assert.ok(!oh.exact);
  /* two homes in one country, neither region on the map: one "somewhere in" the country, the person once */
  assert.deepEqual(by.get('r:DE/')!.past, [{ id: 'cy', from: 1850, to: 1870 }]);
  /* two facts at (nearly) the same town: one mark, exact, named by the place as written */
  const town = by.get('x:-82.99,39.96')!;
  assert.ok(town.exact);
  assert.equal(town.place, 'Millbrook, Ohio');
  assert.deepEqual(town.past.map((x) => x.id).sort(), ['dot', 'eve']);
  assert.equal(town.from, 1975);
});

test('buildLived: a living person with no current home is simply not placed as living', () => {
  const r = buildLived([fact('gus', 'US', 'OH', 1980, 'born')], new Map(), locate);
  assert.equal(r.places.length, 1);
  assert.deepEqual(r.places[0].now, []);
  assert.deepEqual(r.places[0].past.map((x) => x.id), ['gus']);
});

test('latestHome and lastLivedPlace: where a living relative is now', () => {
  assert.equal(latestHome(undefined), null);
  assert.deepEqual(latestHome([{ year: 1990, p: 'a' }, { year: 2015, p: 'b' }, { year: 2015, p: 'c' }, { year: 2001, p: 'd' }]), { year: 2015, p: 'c' });
  assert.equal(lastLivedPlace('Millbrook, Ohio (1990) → Harwell, Ohio (2015)'), 'Harwell, Ohio');
  assert.equal(lastLivedPlace('Millbrook, Ohio -> Tarrow, Vermont; retired there'), 'Tarrow, Vermont');
  assert.equal(lastLivedPlace('Harwell, Ohio / Tarrow, Vermont'), 'Tarrow, Vermont');
  assert.equal(lastLivedPlace('Tarrow, Vermont (from 2020)'), 'Tarrow, Vermont');
  assert.equal(lastLivedPlace(''), '');
  assert.equal(lastLivedPlace(undefined), '');
});
