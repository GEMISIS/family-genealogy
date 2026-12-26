/**
 * The short dates line (`years`) of a person whose date of birth, date of death or living flag was
 * changed on the site: composed from the record's current values with the wording rules of the static
 * build (tools/build.ts `lifespan()`). Someone untouched keeps exactly the words the research gave
 * (`fh.person.years_text`), which is never rewritten. Docs: docs/spec.md, "Lifespans".
 */
import type { SiteMarks } from '../db/site-fields';

/** The fields whose change on the site makes `years` follow the record. */
const DATE_MARKS = ['born.d', 'died.d', 'living'] as const;

/* years 100–2029, as tools/build.ts reads them */
const YEAR = /\b(20[0-2]\d|1\d\d\d|[1-9]\d\d)\b(?![?_xX]|-[?_\s)]|\s*(st|nd|rd|th)\b)/;
const yearOf = (s: unknown): string => YEAR.exec(String(s ?? ''))?.[1] ?? '';

/** The qualifier a date was recorded with: "bef. 1765", "aft. 1805", "c. 1435", "bp. 1566". */
function qualifier(s: unknown): string {
  const t = String(s ?? '').trim();
  return /^(bef|before|by)\b/i.test(t) ? 'bef. ' : /^(aft|after)\b/i.test(t) ? 'aft. ' : /^(c\.|ca|abt|about|say)/i.test(t) ? 'c. ' : /^bp\./i.test(t) ? 'bp. ' : '';
}

export interface LifespanIn {
  born?: string;
  died?: string;
  living: boolean;
  /** The words used when neither date gives a year. */
  fallback?: string;
}

/**
 * The line for these dates. A birth written "Expected …" is shown as written. The living get
 * "b. 1961" (served as "1961 – now", core/snapshot.ts `livingYears`).
 */
export function lifespanOf({ born, died, living, fallback }: LifespanIn): string {
  const expected = (born ?? '').trim();
  if (/^expected\b/i.test(expected)) return expected;
  const b = yearOf(born);
  if (living) return b ? `b. ${b}` : '';
  const d = yearOf(died);
  if (b && d) return `${qualifier(born)}${b} – ${qualifier(died)}${d}`;
  if (b) return `b. ${qualifier(born)}${b}`;
  if (d) return `d. ${qualifier(died)}${d}`;
  const words = (fallback ?? '').split('·')[0].trim();
  return yearOf(words) ? words : '';
}

/**
 * Whether `years` follows the record for someone with these marks: a date or the living flag was
 * changed on the site, and no `years` was written by hand there since.
 */
export function followsDates(marks: SiteMarks): boolean {
  const changed = DATE_MARKS.flatMap((k) => (marks[k] ? [marks[k].at ?? ''] : []));
  if (!changed.length) return false;
  const own = marks.years;
  return !own || changed.some((at) => at > (own.at ?? ''));
}

/** The `years` to serve for a person: `stored` unless the dates were changed on the site (`followsDates`). */
export function siteYears(p: { born?: { d?: string }; died?: { d?: string }; living?: number; years?: string }, marks: SiteMarks): string | undefined {
  if (!followsDates(marks)) return p.years;
  // a date of death entered on the site ends the living form, whether or not the flag was taken off too
  const living = p.living === 1 && !(marks['died.d'] && p.died?.d);
  // the stored words were written from the earlier dates: they stand only if those gave no year
  const stale = (['born.d', 'died.d'] as const).some((k) => marks[k] && (!('was' in marks[k]) || yearOf(marks[k].was)));
  return lifespanOf({ born: p.born?.d, died: p.died?.d, living, fallback: stale ? '' : p.years });
}
