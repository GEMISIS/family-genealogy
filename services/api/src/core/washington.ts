/**
 * How the site writes the state of Washington: "Washington" ("Spokane, Washington"; the state alone is "Washington").
 * The capital is always "Washington, D.C.". Text that comes in as "Washington State" means the state and is written the
 * site's way.
 *
 * One rule for the pages (web/src/place-text.ts, web/src/place-known.ts), the API (db/records.ts) and the build
 * (tools/build.ts, tools/service.ts). This module imports nothing.
 */

/** A part between the separators of a place text that is exactly "Washington State", with or without a remark after it. */
const STATE_PART = /(^|[,;→(])(\s*)washington\s+state(?=\s*(?:$|[,;→()[\]—–]|[?.](?:\s|$)))/giu;

/**
 * A place as the site writes it: "Spokane, Washington State" is "Spokane, Washington". `cc` and `rg` are the modern
 * country and region given with it, if any: a place that is only "Washington", in the District of Columbia, is
 * "Washington, D.C.". A part that says more ("Washington State Cemetery") is a name and stays. Idempotent.
 */
export function placeWritten(place: string, cc?: string | null, rg?: string | null): string {
  const said = place.replace(STATE_PART, '$1$2Washington');
  return cc === 'US' && rg === 'DC' && said.trim() === 'Washington' ? 'Washington, D.C.' : said;
}

/** Words typed into a search: "washington state" looks for the state, which the record writes "Washington". */
export function searchedAs(typed: string): string {
  return typed.replace(/\b(washington)\s+state\b/gi, '$1');
}
