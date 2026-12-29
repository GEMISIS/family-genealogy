/* The places the record already uses, as the place field offers them (placefield.ts): the towns it suggests and
   the countries it puts first. The API works them out here for `GET /api/places/known`
   (services/api/src/core/lookup.ts), and the store for the read-only build. Pure: no page, so it runs under Node. */
import { placeWritten } from '../../services/api/src/core/washington.ts';
import { countryNameOf, parsePlace } from './place-text.ts';
import type { PlaceParts } from './place-text.ts';

export interface KnownPlace { name: string; p: PlaceParts }

/** What `GET /api/places/known` answers: every country the record's places are in, the most used first, and the places asked for. */
export interface KnownPlacesAnswer { rev: number; countries: [string, number][]; places: { name: string; cc: string; rg: string }[] }
/** `q`: words of the town; `cc`, `rg`: only this country and region; `limit`: 300 at most. */
export interface KnownPlacesAsk { q?: string; cc?: string; rg?: string; limit?: number }

/** Search text: accents removed, lower case. */
export const foldSearch = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** A place name as the pages print it: the parts a comma separates, without the empty ones, so a name that
    was put together around a part that is not there ("Polyana , Russia", ", Ohio", "Ohio,") reads as its
    parts alone, with the state of Washington and the capital as the site writes them ("Washington",
    "Washington, D.C."). */
export function placeSaid(name: string, cc?: string, rg?: string): string {
  /* the capital's "D.C." keeps its last stop (the build's place names lose a final full stop) */
  const said = name.split(',').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).map((s, i, all) => (s === 'D.C' && i > 0 && /Washington$/.test(all[i - 1]) ? 'D.C.' : s)).join(', ');
  return placeWritten(said, cc, rg);
}

/** The town of a place as written ("Bremerhaven" of "Bremerhaven, Germany"); a place that is only a country
    stays whole. A town called "Washington" keeps the part that says which one ("Washington, D.C.",
    "Washington, Pennsylvania"): alone it would be the state. */
export function townOf(name: string, cc?: string, rg?: string): string {
  const parts = placeSaid(name, cc, rg).split(', ');
  return /(^|\s)Washington$/.test(parts[0]) && parts.length > 1 ? parts[0] + ', ' + parts[1] : parts[0];
}

/** `births`: everyone's birthplace and its codes, as the index gives them. `others`: homes, then the ends and
    stops of journeys. A name counts once for its country, and every birth counts besides. */
export function knownPlaces(births: readonly { bp?: string; bc?: string; br?: string }[], others: Iterable<{ name: string; cc: string; rg: string }>): { known: KnownPlace[]; count: Record<string, number> } {
  const seen: Record<string, KnownPlace> = Object.create(null) as Record<string, KnownPlace>, count: Record<string, number> = {};
  births.forEach((p) => { if (p.bc) count[p.bc] = (count[p.bc] || 0) + 1; });
  const add = (written: string, cc: string, rg: string): void => {
    const name = placeWritten(written, cc, rg);
    if (!name || seen[name]) return;
    if (cc) count[cc] = (count[cc] || 0) + 1;
    const p = parsePlace(name, cc ? { cc, rg } : null);
    if (!p.older && p.town) seen[name] = { name, p };
  };
  births.forEach((x) => { if (x.bp) add(x.bp, x.bc || '', x.br || ''); });
  for (const x of others) add(x.name, x.cc, x.rg);
  return { known: Object.keys(seen).map((k) => seen[k]), count };
}
/** The countries the record's places are in, the most used first. */
export function recordCountries(count: Record<string, number>): string[] {
  return Object.keys(count).filter((cc) => countryNameOf(cc)).sort((a, b) => count[b] - count[a] || countryNameOf(a).localeCompare(countryNameOf(b)));
}
/** The places whose town holds `q`, in the country and region asked: the town typed first, then by town. */
export function placesLike(known: readonly KnownPlace[], ask: { q: string; cc: string; rg: string; limit: number }): KnownPlacesAnswer['places'] {
  const want = foldSearch(ask.q);
  return known
    .filter((k) => (!ask.cc || k.p.cc === ask.cc) && (!ask.rg || k.p.rg === ask.rg))
    .map((k) => ({ k, town: foldSearch(k.p.town) }))
    .filter((x) => x.town.includes(want))
    .sort((a, b) => Number(b.town === want) - Number(a.town === want) || a.k.p.town.localeCompare(b.k.p.town))
    .slice(0, ask.limit).map(({ k }) => ({ name: k.name, cc: k.p.cc, rg: k.p.rg }));
}
