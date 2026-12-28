/* How "Places to visit" is arranged: near home first, as one list, then region by region, then whatever no region
   names. The page lays out the whole record with it (stories.ts), and `GET /api/visit?order=page` puts its pages in the
   same order (services/api/src/core/lookup.ts), so that what is read next goes on below what is there. Pure: no page,
   so it runs under Node. */

export interface Shown { names: boolean; unit: boolean; context: boolean }
export const EVERY_KIND: Shown = { names: true, unit: true, context: true };

/** The section of what is near home, and of what no region names. */
export const NEAR = '~near', ELSEWHERE = '~else';

interface Placed { rg: string; relevance: string; near_home?: number }
interface Ground { rg: string; near_home?: number }
interface Region { id: string; near?: number }

export interface Section<E, G> { key: string; entries: E[]; grounds: G[] }

const ORDER: Record<string, number> = { names: 0, unit: 1, context: 2 };
/* a kind the page has no choice for is always shown */
export const isShown = (e: { relevance: string }, shown: Shown): boolean => (e.relevance === 'names' || e.relevance === 'unit' || e.relevance === 'context' ? shown[e.relevance] : true);

/** The sections of the page in order, each with its places in order and its burial grounds (which are shown only
    with "Names an ancestor"). A section with neither is left out, but for the one near home when the record has a
    region near home: it says that nothing there matches. */
export function inPageOrder<E extends Placed, G extends Ground>(visit: { regions?: readonly Region[]; entries: readonly E[]; graves?: readonly G[] }, shown: Shown): Section<E, G>[] {
  const regions = visit.regions || [], graves = visit.graves || [];
  const nearIds = new Set(regions.filter((r) => r.near).map((r) => r.id));
  const isNear = (x: Ground): boolean => !!x.near_home || nearIds.has(x.rg);
  const list = visit.entries.filter((e) => isShown(e, shown)), of = (g: G[]): G[] => (shown.names ? g : []), out: Section<E, G>[] = [];
  /* near home: what names an ancestor first, context last (the sort is stable) */
  const near = list.filter(isNear).sort((a, b) => (ORDER[a.relevance] ?? 3) - (ORDER[b.relevance] ?? 3)), nearGraves = graves.filter(isNear);
  if (nearIds.size || near.length || nearGraves.length) out.push({ key: NEAR, entries: near, grounds: of(nearGraves) });
  const add = (key: string, entries: E[], grounds: G[]): void => { if (entries.length || grounds.length) out.push({ key, entries, grounds }); };
  for (const r of regions) if (!r.near) add(r.id, list.filter((e) => e.rg === r.id && !isNear(e)), of(graves.filter((g) => g.rg === r.id && !isNear(g))));
  /* nothing is lost to a region the list of regions does not name */
  const ids = new Set(regions.map((r) => r.id));
  add(ELSEWHERE, list.filter((e) => !ids.has(e.rg) && !isNear(e)), of(graves.filter((g) => !ids.has(g.rg) && !isNear(g))));
  return out;
}
