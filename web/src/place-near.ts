/* The record's places nearest a position, for the question "Taken near …?" of a picture form (photo-hints.ts). The API
   works them out for `POST /api/places/near` (services/api/src/core/lookup.ts) over the dated homes and the ends and
   stops of journeys that have coordinates; the browser picks among the few it is sent. Pure: no page, so it runs under Node. */
import { placeSaid } from './place-known.ts';
import { looksLikeStreetAddress } from './place-text.ts';

/** How far from a known place a picture may have been taken and still be offered that place. */
export const NEAR_KM = 30;

/** A place as a home or a journey has it, with the years it was so called there, when known. */
export interface PlaceUse { name: string; cc: string; rg: string; lat?: number | null; lon?: number | null; from?: number | null; to?: number | null }
export interface PlacedName { name: string; lat: number; lon: number; used: [number, number][] }

/** Great-circle distance in kilometres. */
export function km(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const r = Math.PI / 180, dLat = (bLat - aLat) * r, dLon = (bLon - aLon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** Every place with coordinates, once by name, where it was first said to be. A street address is never one. */
export function placedNames(uses: Iterable<PlaceUse>): PlacedName[] {
  const seen = new Map<string, PlacedName>();
  for (const x of uses) {
    if (x.lat == null || x.lon == null || !x.name) continue;
    const name = placeSaid(x.name, x.cc, x.rg);
    let had = seen.get(name);
    if (!had) {
      if (!name || name.length > 120 || looksLikeStreetAddress(name)) continue;
      seen.set(name, (had = { name, lat: x.lat, lon: x.lon, used: [] }));
    }
    if (x.from != null) had.used.push([x.from, Math.max(x.from, x.to ?? x.from)]);
  }
  return [...seen.values()];
}
/** The places within `within` km, nearest first. Of several names for one spot (a town whose country changed), the one
    used nearest to `year` comes first; without a year, the one the record came to last. */
export function nearPlaces(list: readonly PlacedName[], lat: number, lon: number, o: { year?: number | null; within?: number; limit: number }): PlacedName[] {
  const apart = (p: PlacedName): number => (o.year == null ? 0 : Math.min(...p.used.map(([a, b]) => Math.max(a - (o.year as number), (o.year as number) - b, 0)), 9999));
  return list.map((p, i) => ({ p, i, d: km(lat, lon, p.lat, p.lon) })).filter((x) => x.d <= (o.within ?? NEAR_KM))
    .map((x) => ({ ...x, y: apart(x.p) })).sort((a, b) => a.d - b.d || a.y - b.y || b.i - a.i).slice(0, o.limit).map((x) => x.p);
}
