/* Which places to visit concern some people the most, for a story that names none itself (stories-api.ts has the whole
   rule). The API answers `GET /api/visit?people=` with it (services/api/src/core/lookup.ts) and the browser ranks the
   same way what it holds, so both pick the same places. Pure: no page, so it runs under Node. */

/** How many places stand under a story that names none itself. */
export const PLACES_PER_STORY = 6;
const REL_ORDER: Record<string, number> = { names: 0, unit: 1, context: 2 };

interface Told { relevance: string; near_home?: number; people?: readonly { id: string }[] }

/** The places that concern any of `who`: those that share most of them first, then by how closely each touches the
    family (names an ancestor, their community, context), then near home first, then in the record's order. */
export function placesConcerning<E extends Told>(entries: readonly E[], who: ReadonlySet<string>, limit = PLACES_PER_STORY): { entry: E; overlap: number }[] {
  return entries
    .map((entry, i) => ({ entry, i, overlap: (entry.people || []).filter((q) => who.has(q.id)).length }))
    .filter((x) => x.overlap > 0)
    .sort((a, b) => b.overlap - a.overlap || (REL_ORDER[a.entry.relevance] ?? 3) - (REL_ORDER[b.entry.relevance] ?? 3) || (b.entry.near_home || 0) - (a.entry.near_home || 0) || a.i - b.i)
    .slice(0, limit)
    .map((x) => ({ entry: x.entry, overlap: x.overlap }));
}
