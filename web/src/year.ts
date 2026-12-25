/* Reading a year out of a date as written: the one rule every page uses.

   A year whose last digit is unknown ("162?": some year of the 1620s) is not the year 162. It is left out
   rather than guessed at, as the build does for the lifespans (tools/build.ts, `yearRe`), and the next year
   written in the same date is read instead ("162? (baptised 1624)" is 1624). "912?" stays the year 912
   with a doubt: no decade 9120 exists for it to be. */

/** A date as written, without the years whose last digit is unknown (several written with nothing between them,
    "162?163?", go together: the API reads that as no year too). */
export function knownYears(s: unknown): string {
  return typeof s === 'string' ? s.replace(/(^|\D)(?:(?:1\d\d|20[0-2])\?)+/g, '$1') : '';
}

/** The first year written in a date ("Aug 1862", "c. 1435"), from 100 up to `max`; null when there is none. */
export function yearIn(s: unknown, max = 2029): number | null {
  /* a run of three or four digits standing alone, written without a lookbehind (older Safari cannot parse one) */
  const m = /(?:^|\D)(\d{3,4})(?!\d)/.exec(knownYears(s)), y = m ? Number(m[1]) : 0;
  return y >= 100 && y <= max ? y : null;
}
