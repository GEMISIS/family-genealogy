/* How the globe turns (globe.ts), as pure arithmetic with no DOM, so that it can be tested on its own
   (web/src/globe-turn.test.ts).

   The view is two numbers: the longitude and the latitude of the point in the middle of the disc. North is
   always up: there is no third angle (no roll), so the globe can never end upside down or on its side.
   Dragging sideways turns it about its polar axis (longitude); dragging up or down tilts it (latitude), and
   the tilt stops at TILT_MAX either way, so neither pole can come to the middle of the disc, let alone past
   it. Everything that moves the view, by hand or by itself (a fling, a glide to a place, the slow drift that
   follows the family), goes through these functions: the longitude the short way round, the latitude in a
   straight line between two values that are both within the limit, so no movement can leave it.

   d3's orthographic projection takes a rotation [lambda, phi, gamma]: the view {lon, lat} is [-lon, -lat, 0]. */

/** The most the view tilts towards either pole: the latitude of the middle of the disc stays within ±TILT_MAX. */
export const TILT_MAX = 75;
/** Where a globe first looks, before anything asks it to look elsewhere (the Atlantic, a little north). */
export const FIRST_VIEW: Turn = { lon: -40, lat: 40 };

/** The view: the longitude and latitude, in degrees, of the point in the middle of the disc. */
export interface Turn {
  lon: number;
  lat: number;
}
/** [longitude, latitude] in degrees */
export type LonLatPair = [number, number];

const RAD = Math.PI / 180, DEG = 180 / Math.PI;
function clamp(x: number, a: number, b: number): number { return x < a ? a : x > b ? b : x; }

/** A longitude brought into [-180, 180). */
export function wrapLon(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const r = ((x + 180) % 360 + 360) % 360 - 180;
  return r === 180 ? -180 : r;
}
/** A latitude kept within the tilt limit. */
export function clampLat(x: number, limit: number = TILT_MAX): number { return Number.isFinite(x) ? clamp(x, -limit, limit) : 0; }
/** A view made valid: the longitude wrapped, the latitude within the limit. */
export function normal(t: Turn): Turn { return { lon: wrapLon(t.lon), lat: clampLat(t.lat) }; }
/** The rotation d3's projection takes for a view: never any roll. */
export function rotation(t: Turn): [number, number, number] { return [-t.lon, -t.lat, 0]; }

/** The view an old rotation looked at, as d3 takes it ([lambda, phi, gamma]; the roll gamma, if any, is
    dropped: it turned the picture about its own middle, which a view with north up cannot do). A phi past
    ±90 (a globe turned over the pole, upside down) is read as the point it had in the middle. */
export function fromRotation(r: ArrayLike<number>): Turn {
  let lat = -(Number(r[1]) || 0), lon = -(Number(r[0]) || 0);
  lat = ((lat + 180) % 360 + 360) % 360 - 180;
  if (lat > 90) { lat = 180 - lat; lon += 180; } else if (lat < -90) { lat = -180 - lat; lon += 180; }
  return normal({ lon, lat });
}

/** How many degrees of longitude from a to b the short way round (-180 to 180). */
export function lonDelta(a: number, b: number): number { return wrapLon(b - a); }

/** The view after a drag of (dx, dy) CSS pixels on a globe whose radius on the screen is `radius` pixels
    (the radius grows with the zoom, so the same drag turns a zoomed-in globe less). Near the middle of the
    disc the point under the pointer stays under it: a sideways drag moves the surface by dx along the
    parallel of the middle, a drag down pulls the north towards the middle. The latitude stops at the limit. */
export function dragTurn(t: Turn, dx: number, dy: number, radius: number): Turn {
  const R = Math.max(1, radius), c = Math.max(0.2, Math.cos(t.lat * RAD));
  return normal({ lon: t.lon - dx / R / c * DEG, lat: t.lat + dy / R * DEG });
}

/** One step of a glide from t towards a view: the fraction f (0 to 1) of the way, the longitude the short
    way round. Both ends are within the limit, so every step is. */
export function towards(t: Turn, to: Turn, f: number): Turn {
  const k = clamp(f, 0, 1), b = normal(to);
  return normal({ lon: t.lon + lonDelta(t.lon, b.lon) * k, lat: t.lat + (b.lat - t.lat) * k });
}
/** The whole of a flight from a to b as a function of s (0 to 1). */
export function flight(a: Turn, b: Turn): (s: number) => Turn {
  const from = normal(a), to = normal(b), dl = lonDelta(from.lon, to.lon);
  return (s) => { const k = clamp(s, 0, 1); return normal({ lon: from.lon + dl * k, lat: from.lat + (to.lat - from.lat) * k }); };
}
/** How far apart two views are, in degrees of arc between their middles. */
export function apartDeg(a: Turn, b: Turn): number {
  const f1 = a.lat * RAD, f2 = b.lat * RAD, dl = lonDelta(a.lon, b.lon) * RAD;
  const h = Math.sin((f2 - f1) / 2) ** 2 + Math.cos(f1) * Math.cos(f2) * Math.sin(dl / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(h))) * DEG;
}
/** Whether two views are the same to within eps degrees. */
export function sameTurn(a: Turn, b: Turn, eps = 1e-6): boolean { return Math.abs(lonDelta(a.lon, b.lon)) <= eps && Math.abs(a.lat - b.lat) <= eps; }

/** The view that shows a place: seen whole (zoom 1), the globe leans towards it rather than looking straight
    down on it (a place far north sits above the middle, with north comfortably up); zoomed in, the place is
    in the middle. Never past the tilt limit. */
export function lookTarget(ll: LonLatPair, zoom: number): Turn {
  const lean = 1 - 0.18 * clamp(2 - zoom, 0, 1);
  return normal({ lon: ll[0], lat: ll[1] * lean });
}

/** What an arrow key does: Left and Right turn (the surface moves the way of the arrow's opposite, as when
    the view itself moves left or right), Up and Down tilt towards the north or the south; a step is smaller
    when zoomed in. null for any other key. */
export function keyTurn(t: Turn, key: string, zoom: number): Turn | null {
  const s = 1 / Math.pow(Math.max(1, zoom), 0.75), turnBy = 12 * s, tiltBy = 10 * s;
  if (key === 'ArrowLeft') return normal({ lon: t.lon - turnBy, lat: t.lat });
  if (key === 'ArrowRight') return normal({ lon: t.lon + turnBy, lat: t.lat });
  if (key === 'ArrowUp') return normal({ lon: t.lon, lat: t.lat + tiltBy });
  if (key === 'ArrowDown') return normal({ lon: t.lon, lat: t.lat - tiltBy });
  return null;
}

/** The fastest a fling starts (pixels a millisecond), and how quickly it dies away (the time constant, ms): with these
    the longest fling runs on about FLING_MAX × FLING_EASE = 240 px, a little momentum rather than a spin. */
export const FLING_MAX = 1.2, FLING_EASE = 200;
/** The speed of a fling (pixels a millisecond) from the last few pointer positions [time, x, y]: measured over
    the last 60 ms or so; null when the pointer had stopped before it was let go (up more than 90 ms after the
    last move) or moved too slowly to carry on. */
export function flingOf(hist: ReadonlyArray<readonly [number, number, number]>, upAt: number): { vx: number; vy: number } | null {
  if (hist.length < 2) return null;
  const h1 = hist[hist.length - 1];
  let h0 = hist[0];
  for (let i = hist.length - 2; i >= 0; i--) { h0 = hist[i]; if (h1[0] - h0[0] > 60) break; }
  const dt = h1[0] - h0[0];
  if (dt < 8 || upAt - h1[0] > 90) return null;
  const vx = (h1[1] - h0[1]) / dt, vy = (h1[2] - h0[2]) / dt;
  if (vx * vx + vy * vy < 0.02) return null;
  return { vx: clamp(vx, -FLING_MAX, FLING_MAX), vy: clamp(vy, -FLING_MAX, FLING_MAX) };
}

/** One frame of critically damped approach of the view to a target, solved exactly for the frame (x(t) =
    (x0 + (v0 + w x0) t) e^(-w t) on the longitude, the short way round, and on the latitude): from rest it
    never overshoots, so it never passes the target's latitude, which is within the limit. v is the speed in
    degrees a millisecond of each, carried from frame to frame. */
export function dampStep(t: Turn, to: Turn, v: { lon: number; lat: number }, tau: number, dt: number): { turn: Turn; v: { lon: number; lat: number }; left: number } {
  const w = 1 / Math.max(1, tau), e = Math.exp(-w * dt), b = normal(to);
  const one = (x0: number, v0: number): [number, number] => { const c = v0 + w * x0; return [(x0 + c * dt) * e, (v0 - c * w * dt) * e]; };
  const [xl, vl] = one(-lonDelta(t.lon, b.lon), v.lon), [xf, vf] = one(t.lat - b.lat, v.lat);
  return { turn: normal({ lon: b.lon + xl, lat: b.lat + xf }), v: { lon: vl, lat: vf }, left: Math.max(Math.abs(xl), Math.abs(xf)) };
}
