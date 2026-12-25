/* The timeline under the globe of "Places and times" (timeline.ts draws it), worked out without the page: the
   eras, the family's own events grouped by decade, which historical events are the landmarks of an era, and
   what each landmark meant for the family at the time. Nothing here touches the DOM, so all of it is tested
   (timeline.test.ts), as tree3d-shape.ts and globe-turn.ts are.

   - Eras: a fixed table of neutral period names with their years (ERAS), cut to the years the record spans.
     The names suit a record that spans several countries; the one country-specific name (the American Civil
     War years) is an era whose events are all that country's. `/api/times/eras` is not a list of periods but
     of wars and events (one band each), so it cannot give these.
   - The family's events: births, marriages, deaths, moves (a dated home somewhere other than the last place on
     record; a census is not a move) and journeys, from the people the page already placed in time (`TLLife`:
     the page's own rule of who is alive and where) and the named journeys. Unproven people are never in
     `lives`; a husband or wife who is not in them is not named; a journey graded a lead is left out unless
     unproven leads are shown, and is then marked.
   - Landmarks (the "major" rule, MAJOR): see `chooseMarks`. */
import type { LightPerson, ServiceEntry, War } from './types.ts';
/* the little of a journey the timeline reads (journeys-api.ts `JourneyBrief` has it all; it is not imported, so that
   this file and its test stay free of the page's modules) */
export interface JourneyLite {
  id: string;
  title: string;
  to: { name: string; cc: string; rg: string } | null;
  depart: { year: number | null };
  arrive: { year: number | null };
  grade: string;
  people: string[];
}
import { yearIn } from './year.ts';

/* ---------------------------------------------------------------- eras */

/** One period of the timeline. */
export interface Era {
  id: string;
  title: string;
  from: number;
  to: number;
}
/** The periods, earliest first, with no gap between them (the first runs from the start of the record, the last to today). */
export const ERAS: readonly Era[] = [
  { id: 'before-1600', title: 'Before 1600', from: 0, to: 1599 },
  { id: 'colonial', title: 'Colonial years', from: 1600, to: 1774 },
  { id: 'revolutions', title: 'The age of revolutions', from: 1775, to: 1815 },
  { id: 'emigration', title: 'Emigration and expansion', from: 1816, to: 1860 },
  { id: 'civil-war', title: 'The American Civil War years', from: 1861, to: 1865 },
  { id: 'industry', title: 'Railways and industry', from: 1866, to: 1913 },
  { id: 'world-wars', title: 'The World Wars', from: 1914, to: 1945 },
  { id: 'since-1945', title: 'Since 1945', from: 1946, to: 9999 },
];
/** The eras of a record that runs from `lo` to `hi`: each cut to those years, the empty ones left out. */
export function erasFor(lo: number, hi: number, table: readonly Era[] = ERAS): Era[] {
  const out: Era[] = [];
  table.forEach((e) => { const from = Math.max(lo, e.from), to = Math.min(hi, e.to); if (from <= to) out.push({ id: e.id, title: e.title, from, to }); });
  return out;
}
/** The index of the era a year is in (a year before the first is in the first, one after the last in the last); -1 with no eras. */
export function eraAt(eras: readonly Era[], y: number): number {
  if (!eras.length) return -1;
  if (y <= eras[0].to) return 0;
  for (let i = 0; i < eras.length; i++) if (y >= eras[i].from && y <= eras[i].to) return i;
  return eras.length - 1;
}
/** "1861–1865", "1946 to today", "1918". */
export function yearsSaid(from: number, to: number, now: number): string { return to >= now && from < now ? from + ' to today' : from === to ? String(from) : from + '–' + to; }

/* ---------------------------------------------------------------- the family in time */

/** One place a person was from a year on (the page's `Stay`). */
export interface TLStay {
  from: number;
  cc: string;
  rg: string;
  basis: 'born' | 'home' | 'census';
  year?: number;
  town?: string;
}
/** One person placed in time by the page (its `Life`): born, the last year they count as alive, and their stays in year order. */
export interface TLLife {
  p: Pick<LightPerson, 'id' | 'name' | 'spouses'> & Partial<Pick<LightPerson, 'born' | 'died' | 'bp' | 'bc' | 'br' | 'gen' | 'years'>>;
  born: number;
  until: number;
  stays: TLStay[];
}
/** Where they were in a year: the latest stay that had begun. */
export function stayAt(l: TLLife, y: number): TLStay { let s = l.stays[0]; for (const x of l.stays) if (x.from <= y) s = x; return s; }

/** How many of the family were alive in some year of [from, to]. */
export function aliveIn(lives: readonly TLLife[], from: number, to: number): number { let n = 0; for (const l of lives) if (l.born <= to && l.until >= from) n++; return n; }

/** A place and how many of the family were there. `rg` is '' for a country as a whole. */
export interface Where { cc: string; rg: string; n: number }
/** Everyone alive in [from, to], each where they were as those years began (or at their birth, if later): by region, most first. */
export function whereIn(lives: readonly TLLife[], from: number, to: number): { alive: number; places: Where[] } {
  const by = new Map<string, Where>();
  let alive = 0;
  for (const l of lives) {
    if (l.born > to || l.until < from) continue;
    alive++;
    const s = stayAt(l, Math.max(from, l.born));
    if (!s.cc) continue;
    const k = s.cc + '/' + s.rg, w = by.get(k);
    if (w) w.n++; else by.set(k, { cc: s.cc, rg: s.rg, n: 1 });
  }
  return { alive, places: Array.from(by.values()).sort((a, b) => b.n - a.n || (a.cc + a.rg < b.cc + b.rg ? -1 : 1)) };
}
/** The places inside an area (a country, or one region of it; null: the whole world). */
export function inside(places: readonly Where[], cc: string | null, rg: string | null): Where[] {
  return cc ? places.filter((w) => w.cc === cc && (!rg || w.rg === rg)) : places.slice();
}
/** "A", "A and B", "A, B and C". */
export function listWords(words: readonly string[]): string {
  return words.length <= 1 ? words.join('') : words.slice(0, -1).join(', ') + ' and ' + words[words.length - 1];
}
/** A place's name for the family line: a region by its name, a country as a whole by the country's. */
export type NameOf = (cc: string, rg: string) => string;
/* the places named in a line, at most `max`, merged where two have the same name; the rest said as a count */
function named(places: readonly Where[], nameOf: NameOf, max: number): string {
  const seen = new Map<string, number>();
  places.forEach((w) => { const k = nameOf(w.cc, w.rg) || w.cc; seen.set(k, (seen.get(k) || 0) + w.n); });
  const all = Array.from(seen.keys()), top = all.slice(0, max), rest = all.length - top.length;
  return rest > 0 ? top.join(', ') + ' and ' + rest + (rest === 1 ? ' other place' : ' other places') : listWords(top);
}
/** What an event meant for the family where it happened: "14 of the family were living in Pennsylvania and Virginia
    (212 alive in all)"; for something world-wide: "212 of the family were alive, most in Ohio, Germany and Wales". */
export function familyLine(alive: number, places: readonly Where[], area: { cc: string | null; rg: string | null }, nameOf: NameOf): string {
  if (!alive) return 'Nobody in the family’s record was alive in these years.';
  const placed = places.reduce((t, w) => t + w.n, 0);
  if (!area.cc) {
    if (!placed) return alive + ' of the family ' + (alive === 1 ? 'was' : 'were') + ' alive.';
    return alive + ' of the family ' + (alive === 1 ? 'was' : 'were') + ' alive, ' + (places.length === 1 ? 'in ' : 'most in ') + named(places, nameOf, 3) + '.';
  }
  const here = inside(places, area.cc, area.rg), n = here.reduce((t, w) => t + w.n, 0);
  if (!n) return 'None of the family is known to have been living there; ' + alive + ' ' + (alive === 1 ? 'was' : 'were') + ' alive elsewhere.';
  /* a region by itself is named once; a country is named by the regions the family was in, when the record says */
  const words = area.rg ? nameOf(area.cc, area.rg) : named(here, nameOf, 2);
  return n + ' of the family ' + (n === 1 ? 'was' : 'were') + ' living in ' + words + (n < alive ? ' (' + alive + ' alive in all)' : '') + '.';
}

/* ---------------------------------------------------------------- the family's own events */

export type FamKind = 'birth' | 'marriage' | 'death' | 'move' | 'journey';
/** One dated event of the family. `who` are person ids (two for a marriage when both are in the record). */
export interface FamEvent {
  key: string;
  kind: FamKind;
  year: number;
  who: string[];
  /** the place as written ('' when the record does not say) and its codes */
  place: string;
  cc: string;
  rg: string;
  /** a direct ancestor (or the starting person) is in it: such rows are kept first when a decade is cut short */
  direct: boolean;
  /** a journey: its id, words, and whether it is an unproven lead */
  journey?: string;
  text?: string;
  lead?: boolean;
}
/** The place of a marriage as written after its date: "14 Jun 1958, Millbrook, Ohio" → "Millbrook, Ohio". */
export function marriagePlace(m: string): string {
  /* the researcher's notes in brackets and after a semicolon are not the place */
  const t = m.replace(/\s*\([^)]*\)/g, '').replace(/;.*$/, '').trim(), at = /(?:^|\D)(\d{3,4})(?!\d)/.exec(t);
  if (!at) return '';
  const rest = t.slice(at.index + at[0].length).replace(/^\s*(?:[-–/]|and|or|to)\s*\d{2,4}/i, '').replace(/^[\s,;:.]+/, '').replace(/^(?:in|at)\s+/i, '').trim();
  return /\b(?:not found|not known|unknown)\b/i.test(rest) || !/[A-Za-z]/.test(rest) ? '' : rest;
}
/** A death year written on the record ('' dates, a living person, "d. 1790", "1880 – 1950"). */
export function diedYear(p: TLLife['p']): number | null {
  const d = yearIn(p.died && p.died.d);
  if (d !== null) return d;
  const m = p.years ? /[–-]\s*(?:c\.?|ca\.?|abt\.?|about|bef\.?|before|aft\.?|after|by)?\s*(\d{3,4})\s*$/i.exec(p.years) || /^\s*d\.\s*(?:c\.?\s*)?(\d{3,4})\b/i.exec(p.years) : null;
  return m ? Number(m[1]) : null;
}
function sameStay(a: TLStay, b: TLStay): boolean { return a.cc === b.cc && a.rg === b.rg && (a.town || '') === (b.town || ''); }
/** What the family's events need beyond the lives: who counts as family (and proven), and whether a person is
    in the direct line; the journeys (already the family's) and whether unproven leads are shown. */
export interface FamOptions {
  ok(id: string): boolean;
  direct(id: string): boolean;
  journeys: readonly JourneyLite[];
  leads: boolean;
  /** the place of a birth or a death as the page says it (no bare "Washington") */
  placeSaid?(name: string, cc?: string, rg?: string): string;
}
/** Every dated event of the family, earliest first (in one year: births, marriages, moves, journeys, deaths). */
export function familyEvents(lives: readonly TLLife[], o: FamOptions): FamEvent[] {
  const out: FamEvent[] = [], said = o.placeSaid || ((s: string) => s), married = new Set<string>();
  for (const l of lives) {
    const p = l.p, id = p.id, direct = o.direct(id);
    out.push({ key: 'b:' + id, kind: 'birth', year: l.born, who: [id], place: said(p.bp || (p.born && p.born.p) || '', p.bc, p.br), cc: p.bc || '', rg: p.br || '', direct });
    const d = diedYear(p);
    if (d !== null && d >= l.born) out.push({ key: 'd:' + id, kind: 'death', year: d, who: [id], place: said((p.died && p.died.p) || ''), cc: '', rg: '', direct });
    (p.spouses || []).forEach((s) => {
      const y = yearIn(s.m);
      if (!s.m || y === null) return;
      const other = s.id && o.ok(s.id) ? s.id : '', pair = [id, other].sort().join('+') + ':' + y;
      if (married.has(pair)) return;
      married.add(pair);
      out.push({ key: 'm:' + pair, kind: 'marriage', year: y, who: other ? [id, other] : [id], place: said(marriagePlace(s.m)), cc: '', rg: '', direct: direct || (!!other && o.direct(other)) });
    });
    for (let i = 1; i < l.stays.length; i++) {
      const s = l.stays[i];
      if (s.basis !== 'home' || !s.cc) continue;
      /* a move: a dated home somewhere other than the last place on record before it (the birthplace counts) */
      let prev = l.stays[0];
      for (let j = i - 1; j >= 1; j--) if (l.stays[j].cc) { prev = l.stays[j]; break; }
      if (sameStay(prev, s) || (prev.basis === 'born' && prev.cc === s.cc && prev.rg === s.rg && !s.town)) continue;
      const y = s.year != null ? Math.max(s.year, l.born) : s.from;
      out.push({ key: 'h:' + id + ':' + i, kind: 'move', year: y, who: [id], place: s.town || '', cc: s.cc, rg: s.rg, direct });
    }
  }
  o.journeys.forEach((j) => {
    if (j.grade === 'rejected' || (j.grade === 'lead' && !o.leads)) return;
    const y = j.depart.year ?? j.arrive.year;
    if (y == null) return;
    const who = j.people.filter((x) => o.ok(x));
    out.push({ key: 'j:' + j.id, kind: 'journey', year: y, who, place: j.to ? j.to.name : '', cc: j.to ? j.to.cc : '', rg: j.to ? j.to.rg : '', direct: who.some((x) => o.direct(x)), journey: j.id, text: j.title, lead: j.grade === 'lead' });
  });
  const order: Record<FamKind, number> = { birth: 0, marriage: 1, move: 2, journey: 3, death: 4 };
  return out.sort((a, b) => a.year - b.year || order[a.kind] - order[b.kind] || (a.key < b.key ? -1 : 1));
}
/** The events of [from, to] out of a list in year order (two binary searches: the list is built once). */
export function between(events: readonly FamEvent[], from: number, to: number): FamEvent[] {
  const first = (y: number): number => { let a = 0, b = events.length; while (a < b) { const m = (a + b) >> 1; if (events[m].year < y) a = m + 1; else b = m; } return a; };
  return events.slice(first(from), first(to + 1));
}

/** One decade of an era (cut to the era's years) and its events. */
export interface Decade {
  from: number;
  to: number;
  events: FamEvent[];
  counts: Record<FamKind, number>;
}
function noCounts(): Record<FamKind, number> { return { birth: 0, marriage: 0, death: 0, move: 0, journey: 0 }; }
/** The decades of an era that have events, earliest first: "the 1860s" of an era from 1861 runs 1861–1869. */
export function decadesOf(events: readonly FamEvent[], from: number, to: number): Decade[] {
  const out: Decade[] = [];
  let cur: Decade | null = null;
  for (const e of between(events, from, to)) {
    const d = Math.floor(e.year / 10) * 10;
    if (!cur || cur.from !== Math.max(d, from)) { cur = { from: Math.max(d, from), to: Math.min(d + 9, to), events: [], counts: noCounts() }; out.push(cur); }
    cur.events.push(e); cur.counts[e.kind]++;
  }
  return out;
}
/** The busiest `n` decades (most events; the earlier of two alike): those are open at first. */
export function busiest(decades: readonly Decade[], n = 3): Set<number> {
  return new Set(decades.slice().sort((a, b) => b.events.length - a.events.length || a.from - b.from).slice(0, n).map((d) => d.from));
}
/** The rows a decade shows before "Show all": the direct line first, then journeys, marriages and moves, then
    deaths and births; back in year order. */
export function firstRows(events: readonly FamEvent[], cap: number): FamEvent[] {
  if (events.length <= cap) return events.slice();
  const weight: Record<FamKind, number> = { journey: 4, marriage: 3, move: 3, death: 2, birth: 1 };
  const keep = new Set(events.map((e, i) => ({ e, i })).sort((a, b) => Number(b.e.direct) - Number(a.e.direct) || weight[b.e.kind] - weight[a.e.kind] || a.i - b.i).slice(0, cap).map((x) => x.i));
  return events.filter((_, i) => keep.has(i));
}

/* ---------------------------------------------------------------- landmarks */

/** An event the timeline may set out as a landmark: one of the shared timeline, or a war of the family's
    service records that the timeline does not have. */
export interface MarkEvent {
  id: string;
  title: string;
  kind: string;
  from: number;
  to: number;
  country: string | null;
  region: string | null;
  importance: 1 | 2 | 3;
  /** the war of the service records it is */
  war?: string;
}
/** A candidate with what the family had to do with it. */
export interface Mark<E extends MarkEvent = MarkEvent> {
  e: E;
  /** alive in its years; of them, inside its area (all of them for something world-wide) */
  alive: number;
  here: number;
  /** service records of the family in its war (leads only when they are shown) */
  served: number;
}
/** How many landmarks an era sets out at most, and at least when it has any events to tell. */
export const MAJOR = { max: 6, min: 3 };
/** The "major" rule. An event touches the family when it was world-wide or happened where one of them was
    living then (as the page has always chosen what to tell). Of those, a landmark is:
      1. a war in which someone of the family served (always set out, whatever the cap);
      2. an event of importance 3 ("everyone there lived through it");
      3. a war of importance 2 or more where the family was living;
      4. an event of importance 2 in one state or region, where the family was living;
    then, in an era with fewer than MAJOR.min such, the most important of the rest up to that number. Ranked by
    service, importance, how many of the family were there, then year; at most MAJOR.max (the wars of rule 1
    are kept beyond it). Every other event that touches the family is "more from these years"; the rest are
    not told. */
export function chooseMarks<E extends MarkEvent>(cands: readonly Mark<E>[], max = MAJOR.max, min = MAJOR.min): { major: Mark<E>[]; more: Mark<E>[] } {
  const touches = (m: Mark<E>): boolean => m.served > 0 || !m.e.country || m.here > 0;
  const rule = (m: Mark<E>): number => {
    if (m.served > 0) return 1;
    if (m.e.importance === 3) return 2;
    if (m.e.kind === 'war' && m.e.importance >= 2 && m.e.country && m.here > 0) return 3;
    if (m.e.importance === 2 && m.e.region && m.here > 0) return 4;
    return 0;
  };
  const rank = (a: Mark<E>, b: Mark<E>): number => Number(b.served > 0) - Number(a.served > 0) || b.e.importance - a.e.importance || b.here - a.here || a.e.from - b.e.from || (a.e.id < b.e.id ? -1 : 1);
  const told = cands.filter(touches).slice().sort(rank);
  const wars = told.filter((m) => m.served > 0), ruled = told.filter((m) => !m.served && rule(m) > 0), rest = told.filter((m) => !m.served && !rule(m));
  const room = Math.max(0, max - wars.length);
  let major = wars.concat(ruled.slice(0, room));
  if (major.length < min) major = major.concat(rest.slice(0, min - major.length));
  const chosen = new Set(major);
  const byYear = (a: Mark<E>, b: Mark<E>): number => a.e.from - b.e.from || a.e.to - b.e.to || rank(a, b);
  return { major: major.sort(byYear), more: told.filter((m) => !chosen.has(m)).sort(byYear) };
}
/** Whether an event is in an era's years (it began in them, or it began before and runs into them only for the first era it reaches). */
export function inEra(e: { from: number; to: number }, era: { from: number; to: number }, lo: number): boolean {
  return (e.from >= era.from && e.from <= era.to) || (e.from < lo && era.from === lo && e.to >= lo);
}

/* ---------------------------------------------------------------- the service records */

/** A lead: an unproven identification, or a man who is only a lead to the family (service.ts `isLead`). */
export function leadEntry(e: Pick<ServiceEntry, 'grade' | 'unproven'>): boolean { return e.grade === 'lead' || !!e.unproven; }
/** A war of the service records (not a long stretch of militia service, nor a war not identified). */
export function isWarOf(w: War): w is War & { from: number } { return typeof w.from === 'number' && w.from > 0 && !w.span; }
/** The records of a war (its own, and those that also cover it), leads only when shown. */
export function entriesFor(all: readonly ServiceEntry[], warId: string, leads: boolean): ServiceEntry[] {
  return all.filter((e) => (e.war === warId || (e.also || []).indexOf(warId) >= 0) && (leads || !leadEntry(e)));
}
/** A war's records under the sides the family stood on ('' for one side, or the side not recorded): the
    service.ts `bySide` rule, with the side named from the record where the war has no sides of its own. */
export function sidesOf(w: War, list: readonly ServiceEntry[]): [string, ServiceEntry[]][] {
  if (w.sides) {
    const out: [string, ServiceEntry[]][] = w.sides.map((s): [string, ServiceEntry[]] => [s.label, list.filter((e) => e.sg === s.id)]);
    out.push(['Side not recorded', list.filter((e) => !e.sg)]);
    return out.filter((g) => g[1].length);
  }
  return [['', list.slice()]];
}

/* ---------------------------------------------------------------- journeys */

/** The journeys that began or ended in [from, to]. */
export function journeysIn<J extends JourneyLite>(list: readonly J[], from: number, to: number, leads: boolean): J[] {
  return list.filter((j) => {
    if (j.grade === 'rejected' || (j.grade === 'lead' && !leads)) return false;
    const a = j.depart.year ?? j.arrive.year, b = j.arrive.year ?? a;
    return a != null && ((a >= from && a <= to) || (b != null && b >= from && b <= to));
  });
}

/* ---------------------------------------------------------------- who fought for whom */

/** A side of a war as the record of wars names it (times-api.ts `Conflict['sides']`). */
export interface SideDef { id: string; name: string }
/** One line in a side's column: a service record, and where it stands among the person's records in this war. */
export interface SideLine {
  e: ServiceEntry;
  /** the column it is in, and the person it is (their id, or the name for a relative with no profile) */
  col: string;
  who: string;
  lead: boolean;
  /** the side as the record writes it, when the column is named otherwise */
  said?: string;
  /** a person on more than one side: this line is their first or later side, and the key of the other line */
  turn?: 'first' | 'later';
  other?: string;
  /** unique within the war: the record's id and the column */
  key: string;
}
/** One side's column (or the column of records with no side). `marker` is the side's place in the record of
    wars' list (the same side has the same mark everywhere); -1 for no side. */
export interface SideCol {
  key: string;
  name: string;
  marker: number;
  /** a side of the record of wars (true), or the sides as the records write them that match none (one column for
      all of those: they are not said to be opposing sides) */
  matched: boolean;
  lines: SideLine[];
  /** people (each counted once) whose records are proven, and those whose are only leads (counted when shown) */
  people: number;
  leads: number;
}
/** The sides of one war for the family. */
export interface SidesView {
  cols: SideCol[];
  unknown: SideCol | null;
  /** people who served, each counted once (proven only unless leads are shown); on more than one side; leads held back */
  total: number;
  both: number;
  /** people on more than one side where one of those sides rests on an unproven record (only when leads are shown) */
  bothLeads: number;
  held: number;
}
const STOP = new Set(['the', 'and', 'of', 'forces', 'force', 'allies', 'allied', 'ally', 'including', 'with', 'army', 'state', 'states', 'then', 'their', 'native']);
function words(s: string): string[] { return s.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !STOP.has(w)); }
/** Splits a side as the record writes it into the sides served, in order: "Confederate, then Union" → two. */
export function sidesWritten(s: string | undefined): string[] {
  return String(s || '').split(/\s*(?:,\s*|;\s*|\s)then\s+/i).map((x) => x.trim()).filter(Boolean);
}
/** The side of the record of wars a written side is: by the record's side group (`sg` "union" is "acw-union"),
    else by the words they share ("Patriot (claimed)" is "Patriot (Continental Army and state forces)"); null when none. */
export function matchSide(written: string, sg: string | undefined, sides: readonly SideDef[]): SideDef | null {
  if (sg && sg !== 'both') { const by = sides.find((s) => s.id === sg || s.id.endsWith('-' + sg)); if (by) return by; }
  const mine = words(written);
  let best: SideDef | null = null, score = 0;
  /* words alike by their first five letters: "colony" and "colonies", "colonists" */
  const stem = (w: string): string => w.slice(0, 5), ours = mine.map(stem);
  sides.forEach((s) => { const n = words(s.name).map(stem).filter((w) => ours.indexOf(w) >= 0).length; if (n > score) { score = n; best = s; } });
  return best;
}
/* the column of a written side with no side of the record of wars: its words without what is in brackets */
function plainSide(s: string): string { return s.replace(/\s*\([^)]*\)/g, '').trim() || s.trim(); }
/** The family's records of one war set out by side. `entries` are the war's records in the record's order
    (earliest first), leads included; with `leads` off they are held back and counted. A record that names two
    sides ("Confederate, then Union"), or a person with records on two sides, stands in both columns, marked
    first and later, and is counted once. */
export function sidesView(entries: readonly ServiceEntry[], sides: readonly SideDef[], leads: boolean): SidesView {
  const cols = new Map<string, SideCol>(), unknown: SideCol = { key: '', name: 'Side not recorded', marker: -1, matched: false, lines: [], people: 0, leads: 0 };
  let held = 0;
  const said = new Map<string, number>();
  const colFor = (written: string, sg: string | undefined): SideCol => {
    const m = matchSide(written, sg, sides), key = m ? m.id : 'w:', plain = plainSide(written);
    if (!m) said.set(plain, (said.get(plain) || 0) + 1);
    let c = cols.get(key);
    if (!c) { c = { key, name: m ? m.name : plain, marker: m ? sides.indexOf(m) : sides.length, matched: !!m, lines: [], people: 0, leads: 0 }; cols.set(key, c); }
    return c;
  };
  const byWho = new Map<string, SideLine[]>();
  entries.forEach((e) => {
    const lead = leadEntry(e);
    if (lead && !leads) { held++; return; }
    const who = e.person || 'n:' + e.name + '|' + (e.via || ''), written = sidesWritten(e.side);
    const targets = written.length ? written.map((w) => colFor(w, written.length === 1 ? e.sg : undefined)) : [unknown];
    targets.forEach((c) => {
      if (c.lines.some((l) => l.e.id === e.id)) return;
      const line: SideLine = { e, col: c.key, who, lead, key: e.id + '@' + c.key };
      if (!c.matched) line.said = plainSide(written[targets.indexOf(c)] || '');
      c.lines.push(line);
      const l = byWho.get(who); if (l) l.push(line); else byWho.set(who, [line]);
    });
  });
  /* a person on more than one side: their lines in record order, first and later, each pointing at the next */
  let both = 0, bothLeads = 0;
  byWho.forEach((lines) => {
    const sideKeys = new Set(lines.filter((l) => l.col !== '' && l.col !== 'w:').map((l) => l.col));
    if (sideKeys.size < 2) return;
    /* counted as having served on both sides only on proven records; an unproven one is counted apart */
    const proven = new Set(lines.filter((l) => !l.lead && l.col !== '' && l.col !== 'w:').map((l) => l.col));
    if (proven.size >= 2) both++; else bothLeads++;
    lines.forEach((l, i) => { l.turn = i === 0 ? 'first' : 'later'; l.other = (lines[i + 1] || lines[i - 1]).key; });
  });
  const count = (c: SideCol): void => {
    const proven = new Set<string>(), unproven = new Set<string>();
    c.lines.forEach((l) => { (l.lead ? unproven : proven).add(l.who); });
    unproven.forEach((w) => { if (proven.has(w)) unproven.delete(w); });
    c.people = proven.size; c.leads = unproven.size;
  };
  /* the column of sides that match none is named by the side most of its records write; a line says its own when it differs */
  const other = cols.get('w:');
  if (other) {
    other.name = Array.from(said.entries()).sort((a, b) => b[1] - a[1])[0][0];
    other.lines.forEach((l) => { if (l.said === other.name) delete l.said; });
  }
  const list = Array.from(cols.values()).sort((a, b) => a.marker - b.marker);
  list.forEach(count); count(unknown);
  const all = new Set<string>();
  byWho.forEach((lines, who) => { if (lines.some((l) => !l.lead)) all.add(who); });
  return { cols: list, unknown: unknown.lines.length ? unknown : null, total: all.size, both, bothLeads, held };
}
/** The one line above the columns, in plain words. */
export function balanceLine(v: SidesView): string {
  const c = v.cols.filter((x) => x.people), n = (x: SideCol): string => x.people + ' for ' + x.name, none = v.unknown ? v.unknown.people : 0;
  if (!v.total) return v.held ? 'Only unproven leads are on record for this war.' : 'Nobody of the family is on record as serving in it.';
  const matched = c.filter((x) => x.matched).length;
  let s: string;
  if (!c.length) s = v.total + ' of the family served; the records do not say on which side.';
  else if (c.length === 1) s = (none ? 'All ' + c[0].people + ' whose side is recorded served for ' : (v.total === 1 ? 'The one who served was for ' : 'All ' + v.total + ' served for ')) + c[0].name + '.';
  /* two sides of the record of wars: opposing sides; a side the record of wars does not have is not said to oppose one */
  else if (matched >= 2 && matched === c.length) s = 'The family fought on ' + (c.length === 2 ? 'both sides' : c.length + ' sides') + ': ' + listWords(c.map(n)) + '.';
  else s = listWords(c.map((x, i) => (i ? n(x) : x.people + ' served for ' + x.name))) + '.';
  if (c.length && none) s += ' ' + none + ' more with no side on record.';
  if (v.both) s += ' ' + v.both + (v.both === 1 ? ' served on both sides, counted once.' : ' served on both sides, each counted once.');
  if (v.bothLeads) s += ' ' + v.bothLeads + (v.bothLeads === 1 ? ' more is on both sides by an unproven record.' : ' more are on both sides by unproven records.');
  return s;
}
/** Close relatives on opposite sides: two proven people in different side columns (neither of them on both
    sides) who are siblings (they share a proven parent) or parent and child. At most `max` pairs, nearest first. */
export interface OppositePair { a: string; b: string; kind: 'siblings' | 'parent' }
export function oppositePairs(v: SidesView, parents: (id: string) => readonly string[], max = 2): OppositePair[] {
  const side = new Map<string, Set<string>>();
  v.cols.forEach((c) => { if (!c.matched) return; c.lines.forEach((l) => { if (l.lead || !l.e.person) return; const s = side.get(l.e.person); if (s) s.add(c.key); else side.set(l.e.person, new Set([c.key])); }); });
  const one = Array.from(side.entries()).filter(([, s]) => s.size === 1).map(([id, s]) => [id, Array.from(s)[0]] as [string, string]);
  const out: OppositePair[] = [];
  for (let i = 0; i < one.length && out.length < max; i++) for (let j = i + 1; j < one.length && out.length < max; j++) {
    const [a, sa] = one[i], [b, sb] = one[j];
    if (sa === sb) continue;
    const pa = parents(a), pb = parents(b);
    if (pa.indexOf(b) >= 0) out.push({ a: b, b: a, kind: 'parent' });
    else if (pb.indexOf(a) >= 0) out.push({ a, b, kind: 'parent' });
    else if (pa.some((x) => pb.indexOf(x) >= 0)) out.push({ a, b, kind: 'siblings' });
  }
  return out;
}
/** "Brothers", "Sisters", "Brother and sister"; "Father and son", "Mother and daughter", "Parent and child". */
export function pairWords(p: OppositePair, sex: (id: string) => string | undefined): string {
  const a = sex(p.a), b = sex(p.b);
  if (p.kind === 'siblings') return a === 'M' && b === 'M' ? 'Brothers' : a === 'F' && b === 'F' ? 'Sisters' : a && b && a !== 'U' && b !== 'U' ? (a === 'M' ? 'Brother and sister' : 'Sister and brother') : 'Siblings';
  return (a === 'M' ? 'Father' : a === 'F' ? 'Mother' : 'Parent') + ' and ' + (b === 'M' ? 'son' : b === 'F' ? 'daughter' : 'child');
}
/** What became of a man in his service, in words, when the record's own words say it plainly ('' otherwise). */
export function fateOf(e: Pick<ServiceEntry, 'fate' | 'to'>): '' | 'Died in service' | 'Captured' | 'Wounded' | 'Came home' {
  const t = (e.fate || '') + ' ' + (e.to || '');
  if (/\b(killed in action|killed at|killed in|died of (his )?wounds|died in (service|prison|camp|hospital|captivity)|died while serving|mortally wounded)\b/i.test(t)) return 'Died in service';
  if (/\b(captured|taken prisoner|prisoner of war|POW)\b/i.test(t)) return 'Captured';
  if (/\bwounded\b/i.test(t)) return 'Wounded';
  if (/\b(survived|mustered out|honou?rabl[ey] discharged|discharged|came home|returned home|returned to)\b/i.test(t)) return 'Came home';
  return '';
}
/** A record's service in a few words: the rank and unit as their first words go, and the years. */
export function serviceShort(e: Pick<ServiceEntry, 'rank' | 'unit' | 'from' | 'to'>): string {
  const cut = (s: string | undefined, n: number): string => { const t = String(s || '').replace(/\s*\([^)]*\)?/g, '').split(/[;]/)[0].trim(); return t.length > n ? t.slice(0, n - 1).replace(/[\s,]+\S*$/, '') + '…' : t; };
  const a = yearIn(e.from), b = yearIn(e.to), years = a && b && b !== a ? a + '–' + b : String(a || b || '');
  return [cut(e.rank, 28), cut(e.unit, 46), years].filter(Boolean).join(' · ');
}
/** The battles the records name, with how many of the family each record places there: a battle counts when its
    name, without "Battle of" and what is in brackets, is written in a record's engagements (the service records
    do not link battles; this reads their words). Most first. */
export function battlesNamed<B extends { id: string; name: string }>(lines: readonly SideLine[], battles: readonly B[]): { b: B; n: number }[] {
  const key = (n: string): string => n.replace(/\s*\([^)]*\)/g, '').replace(/^(the\s+)?(first|second|third)?\s*(battle|siege|capture|surrender|massacre|raid|sack|fall)\s+(of|at)\s+(the\s+)?/i, '').trim().toLowerCase();
  const out: { b: B; n: number }[] = [];
  battles.forEach((b) => {
    const k = key(b.name);
    if (k.length < 4) return;
    const re = new RegExp('(^|[^a-z])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z])', 'i'), who = new Set<string>();
    lines.forEach((l) => { if ((l.e.engagements || []).some((x) => re.test(x))) who.add(l.who); });
    if (who.size) out.push({ b, n: who.size });
  });
  return out.sort((a, b) => b.n - a.n || (a.b.name < b.b.name ? -1 : 1));
}
/** The war of the record of wars a war of the service records is: by the shared-timeline event both are tied to,
    else by the words of their names in the same years (times.ts `conflictFor`). */
export function conflictOfWar<C extends { id: string; name: string; from: number | null; to: number | null; event: string }>(w: War, events: readonly { id: string; war?: string }[], conflicts: readonly C[]): C | null {
  const ev = events.find((e) => e.war === w.id), by = ev ? conflicts.find((c) => c.event === ev.id) : undefined;
  if (by) return by;
  if (w.from == null) return null;
  const from = w.from, mine = words(w.label.replace(/\bii\b/gi, 'two').replace(/\bi\b/gi, 'one'));
  let best: C | null = null, score = 0;
  conflicts.forEach((c) => {
    if (c.from == null || c.from > from || from > (c.to ?? c.from)) return;
    const n = words(c.name.replace(/\bii\b/gi, 'two').replace(/\bi\b/gi, 'one')).filter((x) => mine.indexOf(x) >= 0).length;
    if (n > score) { score = n; best = c; }
  });
  return best;
}
