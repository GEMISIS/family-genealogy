/**
 * Entries of one person's life that seem to say the same thing twice (docs/spec.md, "Every entry of a life,
 * changeable from the page"). Pure: it reads the entries the profile answer describes and stores nothing;
 * a duplicate is resolved by removing one of its entries.
 *
 * Conservative on purpose: when unsure, nothing is flagged. Marriage and marriage-end entries are never flagged.
 *  - homes, events and work: the same kind, the same place (and, for work and events, the same words), in
 *    equal or overlapping years. Nothing undated is flagged, and stays that only meet at a boundary year
 *    are one after the other, not twice.
 *  - two journeys between the same two places in the same year, or one of them undated.
 *  - a plain move (a relocation, a migration or "other", with no ship or train named and no stops) that
 *    other entries already tell: a chain of other dated moves from where it left to where it arrived, or,
 *    when it has no date, a dated home or move at each end, in that order.
 */

export interface DuplicateEntry {
  key: string;
  type: 'home' | 'event' | 'work';
  kind: string;
  title: string;
  organization: string;
  place: string;
  year: number | null;
  endYear: number | null;
}

export interface DuplicateJourney {
  key: string;
  kind: string;
  from: string;
  to: string;
  year: number | null;
  arriveYear: number | null;
  means: string;
  vessel: string;
  stops: number;
}

/** `keys[0]` is the entry the others already tell (the one to remove, when one is redundant). */
export interface Duplicate {
  keys: string[];
  why: string;
}

const PLAIN_MOVES = new Set(['relocation', 'migration', 'other']);
const COUNTRY_TAILS = new Set(['usa', 'us', 'u.s.a.', 'u.s.', 'united states', 'united states of america']);
/** Kinds of event a life has once: the year is enough, whatever the words. */
const ONCE = new Set(['birth', 'baptism', 'death', 'burial']);

const words = (s: string): string => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** A place as its parts, finest first: "Harwell, Oregon State, USA" → ["harwell", "oregon"]. */
export function placeParts(place: string): string[] {
  const parts = place.split(',').map((p) => p.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()).filter(Boolean);
  while (parts.length > 1 && COUNTRY_TAILS.has(parts[parts.length - 1])) parts.pop();
  return parts.map((p) => p.replace(/(.) state$/, '$1'));
}

const equalParts = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The same place: written alike, or one of them is the bare town of the other ("Harwell" beside "Harwell, Oregon"). */
export function samePlace(a: string, b: string): boolean {
  const x = placeParts(a);
  const y = placeParts(b);
  if (!x.length || !y.length) return !x.length && !y.length;
  return equalParts(x, y) || (x.length === 1 && x[0] === y[0]) || (y.length === 1 && y[0] === x[0]);
}

/** `place` is `area` or lies in it: "Fargo, Dakota" is within "Dakota", never within "West Dakota". */
export function withinPlace(place: string, area: string): boolean {
  const p = placeParts(place);
  const a = placeParts(area);
  if (!p.length || !a.length) return false;
  if (a.length <= p.length && equalParts(p.slice(p.length - a.length), a)) return true;
  return p.length === 1 && a.length > 1 && p[0] === a[0];
}

/** Equal first years, or ranges that share more than a boundary. */
function overlap(a: { year: number | null; endYear: number | null }, b: { year: number | null; endYear: number | null }): boolean {
  if (a.year === null || b.year === null) return false;
  if (a.year === b.year) return true;
  return a.year < (b.endYear ?? b.year) && b.year < (a.endYear ?? a.year);
}

function sameEntry(a: DuplicateEntry, b: DuplicateEntry): boolean {
  if (a.type !== b.type || a.kind !== b.kind || !overlap(a, b)) return false;
  if (a.type === 'home') return !!a.place && !!b.place && samePlace(a.place, b.place);
  if (!samePlace(a.place, b.place)) return false;
  if (a.type === 'work') return words(a.title) !== '' && words(a.title) === words(b.title) && (!a.organization || !b.organization || words(a.organization) === words(b.organization));
  if (ONCE.has(a.kind)) return a.year === b.year;
  return words(a.title) !== '' && words(a.title) === words(b.title);
}

const plain = (j: DuplicateJourney) => PLAIN_MOVES.has(j.kind) && !j.vessel && j.stops === 0;
const sameEnds = (a: DuplicateJourney, b: DuplicateJourney) => !!a.from && !!a.to && !!b.from && !!b.to && samePlace(a.from, b.from) && samePlace(a.to, b.to);
function sameJourney(a: DuplicateJourney, b: DuplicateJourney): boolean {
  if (!sameEnds(a, b)) return false;
  if (a.kind !== b.kind && !(PLAIN_MOVES.has(a.kind) && PLAIN_MOVES.has(b.kind))) return false;
  if (a.vessel && b.vessel && words(a.vessel) !== words(b.vessel)) return false;
  if (a.means !== b.means && a.means !== 'unknown' && b.means !== 'unknown') return false;
  if (a.year === null || b.year === null) return true;
  return a.year === b.year && (a.arriveYear === null || b.arriveYear === null || a.arriveYear === b.arriveYear);
}

/** The shortest run of dated moves, in order of time, that leads from where `j` left to where it arrived. */
function chainFor(j: DuplicateJourney, all: DuplicateJourney[]): DuplicateJourney[] | null {
  const lo = j.year ?? -Infinity;
  const hi = j.year === null ? Infinity : (j.arriveYear ?? j.year);
  const moves = all.filter((m) => m.key !== j.key && m.year !== null && m.year >= lo && (m.arriveYear ?? m.year) <= hi && !!m.from && !!m.to && !sameEnds(m, j));
  const queue: DuplicateJourney[][] = moves.filter((m) => withinPlace(m.from, j.from)).map((m) => [m]);
  const seen = new Set(queue.map((c) => c[0].key));
  for (let i = 0; i < queue.length; i++) {
    const chain = queue[i];
    const last = chain[chain.length - 1];
    if (chain.length > 1 && withinPlace(last.to, j.to)) return chain;
    for (const next of moves) {
      if (seen.has(next.key) || (next.year as number) < (last.year as number) || !(samePlace(last.to, next.from) || withinPlace(last.to, next.from) || withinPlace(next.from, last.to))) continue;
      seen.add(next.key);
      queue.push([...chain, next]);
    }
  }
  return null;
}

/** For an undated move: a dated home or move at where it left, and one at where it arrived, no earlier. */
function toldAtBothEnds(j: DuplicateJourney, entries: DuplicateEntry[], journeys: DuplicateJourney[]): string[] | null {
  if (withinPlace(j.from, j.to) || withinPlace(j.to, j.from)) return null;
  const others = journeys.filter((m) => m.key !== j.key && m.year !== null);
  const homes = entries.filter((e) => e.type === 'home' && e.year !== null && e.place);
  // moves first: they say more than a home does
  const left = [...others.filter((m) => m.from && withinPlace(m.from, j.from)).map((m) => ({ key: m.key, year: m.year as number })), ...homes.filter((h) => withinPlace(h.place, j.from)).map((h) => ({ key: h.key, year: h.year as number }))];
  const arrived = [...others.filter((m) => m.to && withinPlace(m.to, j.to)).map((m) => ({ key: m.key, year: m.arriveYear ?? (m.year as number) })), ...homes.filter((h) => withinPlace(h.place, j.to)).map((h) => ({ key: h.key, year: h.year as number }))];
  for (const a of arrived) {
    const d = left.find((x) => x.key !== a.key && x.year <= a.year);
    if (d) return [d.key, a.key];
  }
  return null;
}

/** The likely duplicates among one person's entries. */
export function findDuplicates(entries: DuplicateEntry[], journeys: DuplicateJourney[]): Duplicate[] {
  const out: Duplicate[] = [];
  const grouped = new Set<string>();
  const group = <T extends { key: string }>(list: T[], same: (a: T, b: T) => boolean, why: (first: T) => string, first?: (all: T[]) => T[]) => {
    for (const a of list) {
      if (grouped.has(a.key)) continue;
      const alike = list.filter((b) => b.key !== a.key && !grouped.has(b.key) && same(a, b));
      if (!alike.length) continue;
      const all = first ? first([a, ...alike]) : [a, ...alike];
      for (const x of all) grouped.add(x.key);
      out.push({ keys: all.map((x) => x.key), why: why(all[0]) });
    }
  };
  // a marriage and its end are told by the partner link: never offered as a duplicate to remove
  group(entries.filter((e) => e.kind !== 'marriage' && e.kind !== 'marriage-end'), sameEntry, (e) => (e.type === 'home' ? `The same home, ${e.place}, is listed more than once for the same years.` : e.type === 'work' ? `The same work, ${e.title}, is listed more than once for the same years.` : `The same event, ${e.title || e.kind}, is listed more than once for ${e.year}.`));
  // an undated copy goes first: it is the one that adds nothing
  group(journeys, sameJourney, (j) => `The same move, ${j.from} → ${j.to}, is listed more than once.`, (all) => [...all].sort((a, b) => Number(a.year !== null) - Number(b.year !== null)));
  for (const j of journeys) {
    if (grouped.has(j.key) || !plain(j) || !j.from || !j.to) continue;
    const chain = chainFor(j, journeys);
    const told = chain ? chain.map((c) => c.key) : j.year === null ? toldAtBothEnds(j, entries, journeys) : null;
    if (!told) continue;
    out.push({ keys: [j.key, ...told], why: chain ? `The move ${j.from} → ${j.to} is already told by the ${chain.length} moves within it.` : `The move ${j.from} → ${j.to} has no date and is already told by the dated homes and moves at both ends.` });
  }
  return out;
}
