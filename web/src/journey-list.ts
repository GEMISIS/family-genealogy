/* The list of journeys without the page (journey.ts draws it). Online the API answers it a page at a time
   (`GET /api/journeys`; services/api/src/core/lookup.ts, `journeyPage`); the read-only build holds every journey and
   works out the same answer here. The headings by decade count the whole list, not only the rows held so far.
   Pure: journey-list.test.ts. */

/** How many journeys there are in each decade of a list, in its order; null: those without a year. */
export type Decades = [decade: number | null, count: number][];

/** What a list of journeys says about itself, with the rows of it in hand. */
export interface Listing<J> {
  /** how many the list holds, the family and the search applied */
  total: number;
  /** how many there are altogether, and how many of those are the family's */
  all: number;
  inFamily: number;
  /** everyone's are listed: the family was not asked for, or none of the journeys is theirs */
  everyone: boolean;
  decades: Decades;
  journeys: J[];
}

interface Dated { depart: { year: number | null }; arrive: { year: number | null } }

export function decadeOf(j: Dated): number | null {
  const year = j.depart.year ?? j.arrive.year;
  return year === null ? null : Math.floor(year / 10) * 10;
}

/** The list the read-only build shows of every journey (`all`, in order). `theirs`: whether a journey is the family's
    (null: there is no family to narrow to); `family`: the reader asked for the family's alone. */
export function listingOf<J extends Dated>(all: readonly J[], theirs: ((j: J) => boolean) | null, matches: (j: J) => boolean, family: boolean): Listing<J> {
  const inFamily = theirs ? all.filter(theirs).length : all.length;
  /* a family with no journey of its own on record is shown everyone's rather than an empty page */
  const everyone = !family || !theirs || !inFamily;
  const journeys = all.filter((j) => (everyone || theirs(j)) && matches(j));
  const decades: Decades = [];
  journeys.forEach((j) => { const d = decadeOf(j), last = decades[decades.length - 1]; if (last && last[0] === d) last[1]++; else decades.push([d, 1]); });
  return { total: journeys.length, all: all.length, inFamily, everyone, decades, journeys };
}

/** What a decade is called in the page: its mark in ids, and its heading. */
const markOf = (d: number | null): string => (d === null ? 'undated' : String(d));

/** The rows held, under their decades; `count` is how many the whole list has in that decade. */
export function groupsOf<J extends Dated>(decades: Decades, rows: readonly J[]): { id: string; title: string; count: number; rows: J[] }[] {
  const groups: { id: string; title: string; count: number; rows: J[] }[] = [];
  rows.forEach((j) => {
    const d = decadeOf(j), id = markOf(d), last = groups[groups.length - 1];
    if (last && last.id === id) last.rows.push(j);
    else groups.push({ id, title: d === null ? 'Date not known' : d + 's', count: decades.find((x) => x[0] === d)?.[1] ?? 0, rows: [j] });
  });
  groups.forEach((g) => { g.count = Math.max(g.count, g.rows.length); });
  return groups;
}

/** The way down a long list: one step for each century that has journeys, and one for the undated. `id`: the first
    decade of it; `at`: which row of the list is its first. */
export function jumpsOf(decades: Decades): { label: string; id: string; at: number }[] {
  const jumps: { label: string; id: string; at: number }[] = [];
  let at = 0;
  decades.forEach(([d, n]) => {
    const label = d === null ? 'Date not known' : Math.floor(d / 100) * 100 + 's';
    if (!jumps.some((x) => x.label === label)) jumps.push({ label, id: markOf(d), at });
    at += n;
  });
  return jumps;
}
