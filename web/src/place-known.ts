/* The places the record already uses, as the place field offers them (placefield.ts): the towns it suggests and
   the countries it puts first. The API works them out here for `GET /api/places/known`
   (services/api/src/core/lookup.ts). Pure: no page, so it runs under Node. */
import { countryNameOf, parsePlace, usStateName } from './place-text.ts';
import type { PlaceParts } from './place-text.ts';

export interface KnownPlace { name: string; p: PlaceParts }

/** A place name as the pages print it (places.ts `placeSaid`, which needs the page and so cannot be imported
    by the API): empty parts dropped, and a bare "Washington" said by its codes. */
export function placeSaid(name: string, cc?: string, rg?: string): string {
  const said = name.split(',').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).map((s, i, all) => (s === 'D.C' && i > 0 && /Washington$/.test(all[i - 1]) ? 'D.C.' : s)).join(', ');
  return said === 'Washington' && cc === 'US' && (rg === 'WA' || rg === 'DC') ? usStateName(rg) : said;
}

/** `births`: everyone's birthplace and its codes, as the index gives them. `others`: homes, then the ends and
    stops of journeys. A name counts once for its country, and every birth counts besides. */
export function knownPlaces(births: readonly { bp?: string; bc?: string; br?: string }[], others: Iterable<{ name: string; cc: string; rg: string }>): { known: KnownPlace[]; count: Record<string, number> } {
  const seen: Record<string, KnownPlace> = Object.create(null) as Record<string, KnownPlace>, count: Record<string, number> = {};
  births.forEach((p) => { if (p.bc) count[p.bc] = (count[p.bc] || 0) + 1; });
  const add = (name: string, cc: string, rg: string): void => {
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
