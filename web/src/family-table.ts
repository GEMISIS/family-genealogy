/* Any year read out of `GET /api/family/places` (family-time.ts `FamilyPlaces`): how many of the family were at each
   place, who of them were alive in a stretch of years, what a place was called then, and how many events of the family a
   year has. The slider and Play ask these for every step, so nothing here goes to the server. Pure. */
import { BASIS, yearsOf } from './family-time.ts';
import type { FamilyPlaces, GroupKey } from './family-time.ts';
import { mostFirst } from './timeline-data.ts';
import type { Where, YearCounts } from './timeline-data.ts';

/** Some people at one place in a year, told apart by nothing the page says of them there. */
export interface Group {
  cc: string;
  rg: string;
  basis: (typeof BASIS)[number];
  /** a census: its year */
  census: number;
  /** the birthplace is the record's guess */
  guess: boolean;
  /** no death on record: alive then as far as the record shows */
  assumed: boolean;
  n: number;
}
export interface FamilyTable {
  /** those alive in a year who are placed in time, by group */
  at(year: number): Group[];
  /** those counted in the present year only */
  present: Group[];
  /** how each group's number changes, for sums over all the years: `[year, change, …]` */
  changes: { g: Group; by: readonly number[] }[];
  /** how many were alive in some year of [from, to], the present-only ones included */
  aliveIn(from: number, to: number): number;
  /** the same people, each where they were as those years began (or at their birth, if later): by region, most first */
  whereIn(from: number, to: number): { alive: number; places: Where[] };
  /** what a place was called around a year; '' when no birth near enough says */
  then(cc: string, rg: string, year: number): string;
  /** the family's events of each year that has any, earliest first */
  events: YearCounts[];
}

function groupOf(k: GroupKey, n: number): Group { return { cc: k[0], rg: k[1], basis: BASIS[k[2]] || 'born', census: k[3], guess: !!(k[4] & 1), assumed: !!(k[4] & 2), n }; }
/* the place in `list` (years at every second place, in order) of the last year at or before `y`; -1 when there is none */
function lastAt(list: readonly number[], y: number): number {
  let a = 0, b = list.length / 2;
  while (a < b) { const m = (a + b) >> 1; if (list[2 * m] <= y) a = m + 1; else b = m; }
  return a - 1;
}

export function familyTable(a: FamilyPlaces): FamilyTable {
  const groups = a.groups.map((r) => {
    const by = yearsOf(r[5]);
    let n = 0;
    return { g: groupOf([r[0], r[1], r[2], r[3], r[4]], 0), by, sums: by.map((x, i) => (i % 2 ? (n += x) : x)) };
  });
  const present = a.present.map((r) => groupOf([r[0], r[1], r[2], r[3], r[4]], r[5]));
  const names = new Map(a.then.at.map(([cc, rg, runs]) => [cc + '/' + rg, runs]));
  const born = a.born.map(([cc, rg, years]) => ({ cc, rg, years: yearsOf(years) }));
  const at = (y: number): Group[] => { const out: Group[] = []; for (const { g, sums } of groups) { const i = lastAt(sums, y); if (i >= 0 && sums[2 * i + 1] > 0) out.push({ ...g, n: sums[2 * i + 1] }); } return out; };
  const whereIn = (from: number, to: number): { alive: number; places: Where[] } => {
    const by = new Map<string, Where>();
    let alive = 0;
    const add = (cc: string, rg: string, n: number): void => {
      if (!n) return;
      alive += n;
      if (!cc) return;
      const k = cc + '/' + rg, w = by.get(k);
      if (w) w.n += n; else by.set(k, { cc, rg, n });
    };
    at(from).forEach((g) => { add(g.cc, g.rg, g.n); });
    born.forEach(({ cc, rg, years }) => { let n = 0; for (let i = 0; i < years.length; i += 2) if (years[i] > from && years[i] <= to) n += years[i + 1]; add(cc, rg, n); });
    if (from <= a.now && to >= a.now) present.forEach((g) => { add(g.cc, g.rg, g.n); });
    return { alive, places: mostFirst(by.values()) };
  };
  return {
    at, present, whereIn, changes: groups, aliveIn: (from, to) => whereIn(from, to).alive,
    then(cc, rg, y) { const runs = names.get(cc + '/' + rg), i = runs ? lastAt(runs, y) : -1; return (runs && i >= 0 && a.then.names[runs[2 * i + 1]]) || ''; },
    events: a.events.map(([year, birth, marriage, move, journey, death, leads]) => ({ year, counts: { birth, marriage, move, journey, death }, leads })),
  };
}
