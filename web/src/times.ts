/* "Places and times" (#times): where the family's people were living in any one year, what was going on
   around them, and who was in uniform. One page in place of Places and In uniform.

   - One control: the year (a scrubber with Play, a step either way, and the wars as bands to jump to).
   - The family follows the starting person (start.ts): that person, their direct ancestors, everyone who
     descends from one of them, and the husbands and wives of all of those. Unproven people (leads, rejected
     claims, anyone reached only through a possible parent) are not placed, as on the old map.
   - Who is alive in a year (the API's rule, services/api/src/core/times.ts, so both modes and the API agree):
     born in or before it and not yet dead; with no death year on record, a person marked living counts to
     the present (110 years at most) and anyone else for 80 years from birth. No birth year: not placed,
     except in the present year, where someone the record marks living is counted (alive now is all it says
     of when), at their birthplace or dated home when the record has one.
   - Where, said honestly, in three different words (the API's rule, core/times.ts `whereabouts`: the latest
     dated place of living at or before the year, else the birthplace):
       "living here"   a home on record that carries a year (`basis: "home"` of the homes table);
       "counted here in the 1850 census"   a census return of that year, or the nearest one before it, lists them
                       here (`basis: "census"`); the year of the census is always said, since nothing is known of
                       the years after it;
       "born here"     no dated home or census at or before that year: the birthplace stands in.
     A lifespan that is assumed is marked too ("alive then, as far as the record shows").
   - Everything is worked out in the browser, in both modes, from the people index the app already holds and the
     table of dated homes and censuses (times-api.ts `residences`: GET /api/places/homes, data/homes.json in the
     read-only build), the shared timeline and the service records, each read once: scrubbing and playing never
     ask the server, and people move between places while the year moves.
   - Journeys are drawn as arcs at their year (globe.ts draws them: grown from the origin in a second, kept
     while the year is within the journey's span or its decade, faded after). Never more than a readable
     number at once: the strongest first (most travellers), the rest counted in the panel, which lists the
     decade's journeys by name. GET /api/journeys/arcs is the nameless series by decade Play starts from; the
     named list replaces it when it arrives (it knows the stops, the spans and whose family a journey is).
   - A war that is chosen shows its battles and sites as small marks on the globe (general history: the
     record of wars, data/conflicts.json in the read-only build), each with its name, date and the side the
     family's people were on when the service records say.
   - Under the globe, the same thing as a list by era; the list is the whole page when the map geometry
     (web/geo/*.json) or the globe's code (a chunk of its own) is not there.
   - How the globe follows the family is the rule written at the end of globe.ts (`follower`).
   - Behind the year, always (unless switched off): every place the family is known to have lived, at any time,
     in two kinds of mark (places-lived.ts says what counts): a gold house where living relatives are now, a
     hollow green ring where the family lived before; dashed when the record names only the state or the
     country. A mark opens a small card with the names; the same places are listed under the globe. While the
     year is being scrubbed or played the backdrop is dimmed, so the year's own markers stand out. */
import './ui.ts';
import './start.ts';
import { A, FH, addRoute, st, u, v } from './core.ts';
import { store } from './store.ts';
import { timesApi } from './times-api.ts';
import { knownYears } from './year.ts';
import type { Battle, Conflict, HistoricalEvent, Home, Residences } from './times-api.ts';
import { buildLived, lastLivedPlace, latestHome } from './places-lived.ts';
import type { LivedFact, LivedPlace } from './places-lived.ts';
import { codesIn } from './place-text.ts';
import { journeyHow, journeyRoute, journeyWhen, journeyWho, journeyYear, journeysApi, placeAt, startFamily } from './journey.ts';
import type { JourneyArcs, JourneyBrief, JourneyPlace } from './journey.ts';
import { ANCHOR, ccOf, countryName, geometry, globeModule, placeNames, regionName, stateOf, thenNames, townOf } from './places.ts';
import type { PlaceNames, ThenNames } from './places.ts';
import { bySide, isLead, keepLeads, serviceExtras, serviceRow, serviceYears, warYears, yearIn } from './service.ts';
import type { Follower, FollowPlace, FollowView, Globe, GlobeArc, GlobeHome, GlobeMarker, GlobeSite, GlobeTarget, GlobeTint, LonLat } from './globe.ts';
import type { LightPerson, ServiceEntry, ServiceView, Source, War } from './types.ts';

/** What the page is set to; kept between visits. */
export interface TimesState {
  /** null until the first visit decides (the present) */
  year: number | null;
  /** the chosen place (a marker's key, "US/OH") */
  place: string | null;
  /** the chosen war */
  war: string | null;
  /** every place the family has lived, behind the year (on unless switched off) */
  homes?: boolean;
}

declare module './core.ts' {
  interface State {
    tmf?: TimesState;
    /** set by the old In uniform address: open the page on the wars */
    tmGo?: 'wars' | null;
  }
  interface Views {
    times(seq: number): void;
  }
}

/* who counts as alive with no death year on record: see the head of this file */
const ASSUMED_LIFESPAN = 80, LIVING_MAX_AGE = 110;
/* the width up to which the page is a phone's: the panel is then a sheet under the scrubber */
const PHONE = 700;
/* journeys on the globe: the most lines drawn at once (fewer on a phone's small globe, and fewer while playing, when a
   decade's lines follow the last decade's within a second or two) */
const ARCS = 10, ARCS_PHONE = 6, ARCS_PLAY = 8, ARCS_PLAY_PHONE = 5;

/* what places a person somewhere: where they were born; a home on record that carries a year; a census that counted them there */
type Basis = 'born' | 'home' | 'census';
/* one place a person was from a year on */
interface Stay {
  /** the year it holds from: the birth year, the year of the home, the year of the census */
  from: number;
  cc: string;
  rg: string;
  basis: Basis;
  /** a home or a census: the year on record (it may be earlier than `from`, for a record older than the birth year) and the town as written */
  year?: number;
  town?: string;
  /** a home: the last year of the stay, when the record says */
  end?: number;
}
/* one person placed in time */
interface Life {
  p: LightPerson;
  born: number;
  /** the last year they count as alive */
  until: number;
  /** no death year on record (and not living): alive for 80 years from birth, as far as the record shows */
  assumed: boolean;
  stays: Stay[];
}
/* how many people the census of one year places somewhere */
type CensusCount = [year: number, people: number];
/* one person at one place, and what places them there */
interface Placed {
  l: Life;
  s: Stay;
}
/* one marker of the globe and one line of a list: the people at one place */
interface Spot {
  key: string;
  cc: string;
  rg: string;
  at: LonLat | null;
  n: number;
  guess: number;
  /** the place by itself ("Hesse"), and in full ("Hesse, Germany") */
  name: string;
  label: string;
  /** what it was called then ('' when the record does not say, or it is the same) */
  then: string;
  vague: string;
  /** how many of them are here by a dated home, how many by a census (and how many by the census of each year,
      earliest first), and how many have an assumed lifespan; the rest are here by birth */
  home: number;
  census: number;
  censuses: CensusCount[];
  assumed: number;
  people: Placed[];
}
/* the family in one year */
interface Moment {
  year: number;
  /** alive, and how many of them could not be put on the map */
  alive: number;
  unplaced: number;
  /** of those alive, the ones counted in the present year only: marked living, with no birth year on record */
  undated: number;
  /** of those on the map: placed by a dated home, and by a census (the rest by birth); with an assumed lifespan */
  home: number;
  census: number;
  assumed: number;
  spots: Spot[];
  cc: Record<string, { n: number; guess: number }>;
  us: Record<string, { n: number; guess: number }>;
}
/* one stretch of the list by era */
interface Era {
  from: number;
  to: number;
  title: string;
  /** the wars told in it */
  wars: War[];
}
interface Scales { c: number; s: number; m: number }
/* a journey (or, from the nameless series, the journeys of one decade between the same two places) to draw */
interface Move {
  /** the years it is under way; from the nameless series, the decade */
  from: number;
  to: number;
  a: JourneyPlace | null;
  b: JourneyPlace | null;
  via: JourneyPlace[];
  /** travellers, and how many journeys it stands for */
  n: number;
  journeys: number;
  lead: boolean;
}
/* what the globe draws of the journeys of a year, and what it leaves out */
interface Drawn {
  arcs: GlobeArc[];
  /** journeys whose line the cap left out; journeys with an end the map cannot place; journeys that start and end at one marker */
  more: number;
  unplaced: number;
  still: number;
}
type Locate = (cc: string, rg?: string) => LonLat | null;

/* a span of years longer than this can be zoomed in to, a century at a time */
const ZOOM_FROM = 250;
const esc = u.esc;
function plural(n: number, one: string, many: string): string { return n + ' ' + (n === 1 ? one : many); }
function message(e: unknown): string { return typeof e === 'object' && e !== null && 'message' in e && typeof e.message === 'string' ? e.message : ''; }
function shade(n: number, max: number): number { return n ? 0.18 + 0.82 * Math.sqrt(Math.min(1, n / max)) : 0; }
function clamp(x: number, a: number, b: number): number { return x < a ? a : x > b ? b : x; }
/* "1861–1865", "1918", "1990 to today" */
function span(from: number, to: number, now: number): string { return to >= now && from < now ? from + ' to today' : from === to ? String(from) : from + '–' + to; }
function countCensus(list: CensusCount[], year: number, n: number): void { const had = list.find((c) => c[0] === year); if (had) had[1] += n; else list.push([year, n]); }
/* The people a census places somewhere, said with its year: "5 counted here in the 1850 census". In a year between two
   censuses some were last counted in an older one: "5 counted here in the 1850 census · 2 in an earlier census". */
function countedSaid(c: CensusCount[], lead: string): string {
  if (!c.length) return '';
  const last = c[c.length - 1], earlier = c.reduce((t, x) => t + x[1], 0) - last[1];
  return last[1] + lead + ' in the ' + last[0] + ' census' + (earlier ? ' · ' + earlier + ' in an earlier census' : '');
}

/* ---------- people in time ---------- */
/* the birth year on record: in the date as written, else at the head of the years ("1880 – 1950", "c. 1850"), as the API reads it */
function bornYear(p: LightPerson): number | null {
  const d = yearIn(p.born && p.born.d);
  if (d !== null) return d;
  const m = /^\s*(?:b\.|born|c\.?|ca\.?|abt\.?|about|before|after|by|bef\.?|aft\.?)?\s*(?:c\.?\s*)?(\d{3,4})\b/i.exec(knownYears(p.years));
  return m ? yearIn(m[1]) : null;
}
function deathYear(p: LightPerson): number | null {
  const d = yearIn(p.died && p.died.d);
  if (d !== null) return d;
  if (!p.years) return null;
  /* "1880 – 1950", "c. 1850 – aft. 1900", "d. 1790" */
  const m = /[–-]\s*(?:c\.?|ca\.?|abt\.?|about|bef\.?|before|aft\.?|after|by)?\s*(\d{3,4})\s*$/i.exec(knownYears(p.years)) || /^\s*d\.\s*(?:c\.?\s*)?(\d{3,4})\b/i.exec(knownYears(p.years));
  return m ? Number(m[1]) : null;
}
function unproven(p: LightPerson): boolean { return !!p.possible || p.status === 'lead' || p.status === 'rejected'; }
function lifeOf(p: LightPerson, homes: Home[] | undefined, now: number): Life | null {
  const born = bornYear(p);
  if (born == null || born > now || unproven(p)) return null;
  const died = deathYear(p);
  const known = died !== null && died >= born, alive = !!(p.living || p.minor);
  const until = known ? died : Math.min(now, born + (alive ? LIVING_MAX_AGE : ASSUMED_LIFESPAN));
  const stays: Stay[] = [{ from: born, cc: p.bc || '', rg: p.bc ? p.br || '' : '', basis: 'born' }];
  (homes || []).forEach((h) => { if (h.year <= until) stays.push(stayOf(h, Math.max(born, h.year))); });
  return { p, born, until, assumed: !known && !alive, stays };
}
/* a dated home or a census as a stay that holds from a year on */
function stayOf(h: Home, from: number): Stay {
  const s: Stay = { from, cc: h.cc, rg: h.cc ? h.rg : '', basis: h.basis, year: h.year };
  if (h.place) s.town = townOf(h.place, h.cc, h.rg);
  if (h.basis === 'home' && h.endYear != null && h.endYear > h.year) s.end = h.endYear;
  return s;
}
/* someone the record marks living but gives no birth year: alive now is all it says of when, so the present year is all of this life */
function livingNow(p: LightPerson, homes: Home[] | undefined, now: number): Life {
  const stays: Stay[] = [{ from: now, cc: p.bc || '', rg: p.bc ? p.br || '' : '', basis: 'born' }];
  (homes || []).forEach((h) => { if (h.year <= now) stays.push(stayOf(h, h.year)); });
  return { p, born: now, until: now, assumed: false, stays };
}
/* where they were in that year: the latest stay that had begun (the homes and censuses are in year order; of two of one
   year the later in the record stands, as the API has it) */
function stayAt(l: Life, year: number): Stay { let s = l.stays[0]; for (const x of l.stays) if (x.from <= year) s = x; return s; }

/* the people of a year (or of an era) gathered into places: one spot for each region that can be put on the
   map (every region, when there is no map), and one more for the rest of each country */
function gather(rows: Array<[Life, Stay]>, year: number, names: PlaceNames, then: ThenNames, locate: Locate | null): { spots: Spot[]; unplaced: number } {
  const by: Record<string, Spot> = {}, coded: Record<string, number> = {}, said: Record<string, Record<string, number>> = {};
  let unplaced = 0;
  rows.forEach(([l, s]) => {
    if (!s.cc) { unplaced++; return; }
    const own = !!s.rg && (!locate || !!locate(s.cc, s.rg)), key = s.cc + '/' + (own ? s.rg : '');
    if (s.rg) coded[s.cc] = (coded[s.cc] || 0) + 1;
    let spot = by[key];
    if (!spot) {
      const country = countryName(s.cc, names), region = own ? regionName(s.cc, s.rg, names) : '';
      spot = by[key] = { key, cc: s.cc, rg: own ? s.rg : '', at: locate ? locate(s.cc, own ? s.rg : '') : null, n: 0, guess: 0, name: region || country, label: region ? (s.cc === 'US' ? region : region + ', ' + country) : country, then: '', vague: '', home: 0, census: 0, censuses: [], assumed: 0, people: [] };
    }
    spot.n++; spot.people.push({ l, s });
    if (s.basis === 'home') spot.home++;
    if (s.basis === 'census') { spot.census++; countCensus(spot.censuses, s.year != null ? s.year : s.from, 1); }
    if (l.assumed) spot.assumed++;
    if (s.basis === 'born' && l.p.bq === 'guess') spot.guess++;
    const t = then.at(s.cc, s.rg, year);
    if (t) { const o = said[key] || (said[key] = {}); o[t] = (o[t] || 0) + 1; }
  });
  const spots = Object.keys(by).map((k) => by[k]);
  spots.forEach((s) => {
    const o = said[s.key] || {}, best = Object.keys(o).sort((a, b) => o[b] - o[a] || (a < b ? -1 : 1))[0] || '', plain = best.replace(/\s*\([^)]*\)/g, '').trim();
    if (best && plain !== s.name && plain !== countryName(s.cc, names)) s.then = best;
    /* "(region not known)" only when that is all this spot holds while the country's other regions have spots of their own */
    if (!s.rg && !coded[s.cc] && spots.some((x) => x.cc === s.cc && x.rg)) s.vague = (s.cc === 'US' ? 'state' : 'region') + ' not known';
    s.people.sort((a, b) => a.l.born - b.l.born || (a.l.p.name < b.l.p.name ? -1 : 1));
    s.censuses.sort((a, b) => a[0] - b[0]);
  });
  spots.sort((a, b) => b.n - a.n || (a.key < b.key ? -1 : 1));
  return { spots, unplaced };
}

/* ---------- the stretches of the list by era: cut at the centuries and at the wars ---------- */
function dated(w: War): w is War & { from: number } { return typeof w.from === 'number' && w.from > 0; }
/* A war: one conflict, with its years. The record also files service under two things that are not wars: a long
   stretch of militia or peacetime service (`span`) and service whose war is not identified (no years). Those have
   no band and are not in the list of wars; their men are told under "Other service" in the years they served. */
function isWar(w: War): w is War & { from: number } { return dated(w) && !w.span; }
function cutEras(lo: number, hi: number, wars: War[]): Era[] {
  const fights = wars.filter((w): w is War & { from: number } => dated(w) && !w.span).map((w) => ({ w, from: clamp(w.from, lo, hi), to: clamp(w.to || (w.to === null ? hi : w.from), lo, hi) }));
  const cuts = new Set<number>([lo, hi + 1]);
  fights.forEach((x) => { cuts.add(x.from); cuts.add(x.to + 1); });
  /* the centuries, except where one would cut a war in two */
  for (let c = Math.ceil((lo + 1) / 100) * 100; c <= hi; c += 100) if (!fights.some((x) => x.from < c && x.to >= c)) cuts.add(c);
  const at = Array.from(cuts).sort((a, b) => a - b), out: Era[] = [];
  for (let i = 0; i + 1 < at.length; i++) {
    const from = at[i], to = at[i + 1] - 1, during = fights.filter((x) => x.from <= from && x.to >= to).map((x) => x.w);
    out.push({ from, to, title: during.map((w) => w.label).join(' and '), wars: [] });
  }
  /* every war is told once: in the stretch its first year falls in */
  wars.forEach((w) => { if (!dated(w)) return; const y = clamp(w.from, lo, hi), e = out.find((x) => x.from <= y && x.to >= y); if (e) e.wars.push(w); });
  return out;
}

const ICON = {
  play: '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 1.2v9.6L11 6z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2 1.5h3v9H2zM7 1.5h3v9H7z" fill="currentColor"/></svg>',
  prev: '<svg viewBox="0 0 12 12" width="14" height="14" aria-hidden="true"><path d="M8 1.5 3.5 6 8 10.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  next: '<svg viewBox="0 0 12 12" width="14" height="14" aria-hidden="true"><path d="M4 1.5 8.5 6 4 10.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  zin: '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M6 1.5v9M1.5 6h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  zout: '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M1.5 6h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  home: '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="3.4" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M6 .6v2.2M6 9.2v2.2M.6 6h2.2M9.2 6h2.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
};
/* the marks of the legend, drawn as the globe draws them (globe.ts drawHomes, and the year's markers) */
const LEGEND = {
  now: '<circle cx="10" cy="10" r="8.6" fill="var(--surface)" stroke="var(--acorn)" stroke-width="1.6"/><path d="M10 4.6 15.4 9.4H13.6V14.8H6.4V9.4H4.6Z" fill="var(--acorn)" stroke="var(--ink)" stroke-width="1" stroke-linejoin="round"/>',
  past: '<circle cx="10" cy="10" r="5.2" fill="var(--surface)" fill-opacity=".6" stroke="var(--oak)" stroke-width="1.8"/>',
  vague: '<circle cx="10" cy="10" r="5.6" fill="var(--surface)" fill-opacity=".6" stroke="var(--oak)" stroke-width="1.8" stroke-dasharray="2.6 2.1"/>',
  year: '<circle cx="10" cy="10" r="7" fill="var(--autumn)" fill-opacity=".45" stroke="var(--autumn)" stroke-width="2"/>',
};
const KIND: Record<string, string> = { war: 'War', migration: 'Migration', settlement: 'Settlement', epidemic: 'Epidemic', law: 'Law', disaster: 'Disaster', politics: 'Politics', economy: 'Economy', religion: 'Religion' };

let leave: (() => void) | null = null; /* stops the timers, listeners and the globe of the visit before */
v.times = function (seq) {
  if (leave) leave();
  const NOW = new Date().getFullYear(), $ = u.$;
  const f: TimesState = st.tmf = { year: null, place: null, war: null, ...st.tmf };
  /* kept until it has been acted on: the page may be drawn again before its data arrives */
  const toWars = st.tmGo === 'wars';
  const start = A.start(), whose = start ? (A.startIsMe() ? 'your' : A.firstName(start) + '’s') : 'the';

  u.show('<div class="wrap tm"><div class="tm-top">' + A.startSwitcher() +
    '<div class="page-h"><h1>Places and times</h1><p>Where ' + esc(whose) + ' family was, year by year, and what was happening around them. Each person is shown where a dated home or a census return places them by that year; with neither, where they were born.</p></div></div>' +
    '<section class="tm-card' + (FH.geo ? '' : ' no-globe') + '" id="tm-card" aria-label="The family, year by year"' + (FH.geo ? '' : ' hidden') + '>' +
    '<div class="tm-globe"><div class="globe-stage tm-stage" id="tm-stage" tabindex="0" role="group" aria-label="Globe" aria-describedby="tm-keys">' +
    '<canvas id="tm-canvas" role="img" aria-label="A globe showing where the family was, year by year. The same places are listed beside it."></canvas><div class="globe-tip" id="tm-tip" hidden></div><p class="globe-wait note" id="tm-wait">Drawing the globe…</p>' +
    '<div class="globe-tools"><button type="button" id="tm-zin" aria-label="Zoom in" title="Zoom in">' + ICON.zin + '</button><button type="button" id="tm-zout" aria-label="Zoom out" title="Zoom out">' + ICON.zout + '</button>' +
    '<button type="button" id="tm-home" aria-label="Centre the globe on the family" title="Centre on the family">' + ICON.home + '</button></div></div>' +
    '<div class="tm-legend" id="tm-legend" hidden><label class="ck tm-homes-ck" for="tm-homes"><input type="checkbox" id="tm-homes"' + (f.homes === false ? '' : ' checked') + '> Show every place the family has lived</label>' +
    '<ul class="tm-keys" id="tm-keyl" aria-label="What the marks mean">' +
    '<li><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">' + LEGEND.now + '</svg><span class="tm-kl">Where living relatives are now</span><span class="tm-ks" aria-hidden="true">Living relatives now</span></li>' +
    '<li><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">' + LEGEND.past + '</svg><span class="tm-kl">Where the family lived before</span><span class="tm-ks" aria-hidden="true">Lived before</span></li>' +
    '<li><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">' + LEGEND.vague + '</svg><span class="tm-kl">Dashed: only the state or country is known</span><span class="tm-ks" aria-hidden="true">Dashed: state or country only</span></li>' +
    '<li class="tm-key-year"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">' + LEGEND.year + '</svg><span><span class="tm-kl">Who was where in </span><span class="tm-ks" aria-hidden="true">In </span><span id="tm-key-y">the year shown</span></span></li></ul>' +
    '</div></div>' +
    '<p class="sr" id="tm-keys">Arrow keys turn and tilt the globe, plus and minus zoom, Home centres it on the family. Everything the globe shows is also listed.</p>' +
    '<div class="tm-time" id="tm-time"><div class="tm-now">' +
    '<button type="button" class="tm-step" id="tm-prev" aria-label="One year earlier">' + ICON.prev + '</button><p class="tm-year" id="tm-year" aria-hidden="true">&nbsp;</p><button type="button" class="tm-step" id="tm-next" aria-label="One year later">' + ICON.next + '</button>' +
    '<button type="button" class="btn tm-play" id="tm-play">' + ICON.play + '<span>Play</span></button></div>' +
    '<div class="tm-axis" id="tm-axis"><svg class="tm-hist" id="tm-hist" preserveAspectRatio="none" aria-hidden="true"></svg><label class="sr" for="tm-range">Year</label>' +
    '<input type="range" class="tm-range" id="tm-range" min="1800" max="' + NOW + '" step="1" value="' + NOW + '"><div class="time-ticks tm-ticks" id="tm-ticks" aria-hidden="true"></div>' +
    '<div class="tm-bands" id="tm-bands" role="group" aria-label="Wars: choose one to go to its first year" hidden></div>' +
    '<p class="tm-bandcap" id="tm-bandcap" hidden></p></div>' +
    '<div class="tm-warsel" id="tm-warsel-l" hidden><label for="tm-warsel">Wars</label><select id="tm-warsel"><option value="">Go to a war…</option></select>' +
    '<button type="button" class="btn quiet small tm-zoom" id="tm-zoom" aria-pressed="false" hidden></button></div></div>' +
    '<aside class="tm-panel" id="tm-panel" aria-label="That year">' +
    '<button type="button" class="tm-grip" id="tm-grip" aria-expanded="false" aria-controls="tm-panel-b"><i aria-hidden="true"></i><span id="tm-grip-t">Who was where</span><b aria-hidden="true"></b></button>' +
    '<div class="tm-panel-b" id="tm-panel-b" tabindex="-1"><p class="loading" role="status">Finding everyone…</p></div></aside></section>' +
    '<p class="sr" role="status" id="tm-status"></p>' +
    '<div id="tm-list"><p class="loading" role="status">Finding everyone…</p></div></div>');
  const root = u.main.firstElementChild;
  if (!(root instanceof HTMLElement)) throw new TypeError('the Places and times page is not on the page');
  A.bindStartSwitcher(root);
  const card = u.el('tm-card'), slider = u.el('tm-range', HTMLInputElement), panel = u.el('tm-panel'), body = u.el('tm-panel-b'), time = u.el('tm-time'), grip = u.el('tm-grip'), list = u.el('tm-list'), axis = u.el('tm-axis');

  /* the living people of the family with no birth year on record: alive in the present year, and in no other the page can name */
  let nowOnly: Life[] = [];
  let lives: Life[] = [], names: PlaceNames = {}, then: ThenNames = { at: () => '' }, H: HistoricalEvent[] = [], S: ServiceView | null = null, SRC: Record<number, Source> = {}, homes: Residences = {};
  /* whether anyone in the family has a dated home or a census on record, and whether that table could not be read */
  let hasDated = false, homesFailed = false;
  let lo = 1800, G: Globe | null = null, cur: Moment | null = null, sc: Scales | null = null, eras: Era[] = [], follow: Follower | null = null, hasGlobe = !!FH.geo;
  const hi = NOW;
  /* The years the axis shows: all of them, or (zoomed in) the century the scrubber is in, so that a war of a few
     years is wide enough to see and to choose on an axis that would otherwise run a thousand years. How the wars
     are drawn on it: `lanes` with their names beside them; `marks` as bars a finger can hit, in lanes, with the
     name of the chosen one under them; `cents` when even those would not fit: one button for each century, which
     says how many wars it has and zooms in to it. */
  let zoomed = false, vlo = 1800, vhi = hi, bandMode: 'lanes' | 'marks' | 'cents' | 'none' = 'none', shownWars: War[] = [];
  let ready = false, dead = false, playing = false, yf = 0, praf = 0, plast = 0, ptimer = 0, drawTimer = 0, sayTimer = 0, restTimer = 0, undated = 0, svcError = '', open = false, lanes = false;
  const moments = new Map<number, Moment>();
  /* the journeys: what is drawn (moves), the named list for the panel once it has arrived (named), how many have no
     year, and what the globe is drawing now; the wars of the record of wars, and the battles of the one chosen */
  let moves: Move[] = [], named: JourneyBrief[] = [], namedState: 'wait' | 'ok' | 'failed' = 'wait', noDate = 0, drawn: Drawn = { arcs: [], more: 0, unplaced: 0, still: 0 };
  let CF: Conflict[] = [], fights: Battle[] = [], fightsOf = '';
  const arcCache = new Map<string, Drawn>(), NO_ARCS: Drawn = { arcs: [], more: 0, unplaced: 0, still: 0 };
  let famSet: Set<string> | null | undefined;
  function fam(): Set<string> | null { if (famSet === undefined) famSet = startFamily(); return famSet; }
  /* every place the family has lived (places-lived.ts): the marks, by key; the "where they lived" text of the living
     with no dated home (null until asked); how many living relatives there are and how many could be placed; the mark
     whose card shows all its names; whether the year is being scrubbed (the backdrop is dimmed meanwhile) */
  let lived: LivedPlace[] = [], livedBy = new Map<string, LivedPlace>(), livedText: Record<string, string> | null = null, livedAsked = false;
  let livingAll = 0, livingPlaced = 0, livedUnplaced = 0, tipAll = '', scrubbing = false, scrubTimer = 0;

  function alive(): boolean { return !dead && A.current(seq) && !!$('tm-list'); }
  function phone(): boolean { return window.innerWidth <= PHONE; }
  function year(): number { return f.year == null ? hi : f.year; }
  function locate(): Locate | null { return G ? G.locate : null; }
  function rel(id: string): string { return A.rel(id, { short: true }); }

  /* ---------- the family in a year ---------- */
  function at(y: number): Moment {
    const had = moments.get(y);
    if (had) return had;
    const rows: Array<[Life, Stay]> = [];
    lives.forEach((l) => { if (l.born <= y && y <= l.until) rows.push([l, stayAt(l, y)]); });
    if (y >= hi) nowOnly.forEach((l) => { rows.push([l, stayAt(l, y)]); });
    const m = moment(y, rows);
    if (moments.size > 400) moments.clear();
    moments.set(y, m);
    return m;
  }
  function moment(y: number, rows: Array<[Life, Stay]>): Moment {
    const g = gather(rows, y, names, then, locate()), m: Moment = { year: y, alive: rows.length, unplaced: g.unplaced, undated: y >= hi ? nowOnly.length : 0, home: 0, census: 0, assumed: 0, spots: g.spots, cc: {}, us: {} };
    rows.forEach(([l, s]) => {
      if (l.assumed) m.assumed++;
      if (!s.cc) return;
      if (s.basis === 'home') m.home++; else if (s.basis === 'census') m.census++;
      const guess = s.basis === 'born' && l.p.bq === 'guess' ? 1 : 0, c = m.cc[s.cc] || (m.cc[s.cc] = { n: 0, guess: 0 });
      c.n++; c.guess += guess;
      if (s.cc === 'US' && s.rg) { const x = m.us[s.rg] || (m.us[s.rg] = { n: 0, guess: 0 }); x.n++; x.guess += guess; }
    });
    return m;
  }
  /* how many people were alive in each year, and the most a country, a US state and a marker ever hold, so
     tints and dots keep one scale while the year moves */
  function tally(): { alive: Int32Array; scales: Scales } {
    const n = hi - lo + 2, total = new Int32Array(n), by: Record<string, Int32Array> = {}, loc = locate();
    const add = (k: string, a: number, b: number): void => { const d = by[k] || (by[k] = new Int32Array(n)); d[a - lo]++; d[b - lo + 1]--; };
    lives.forEach((l) => {
      const a = Math.max(lo, l.born), b = Math.min(hi, l.until);
      if (b < a) return;
      total[a - lo]++; total[b - lo + 1]--;
      l.stays.forEach((s, i) => {
        const from = Math.max(a, s.from), next = l.stays[i + 1], to = Math.min(b, next ? next.from - 1 : b);
        if (!s.cc || to < from) return;
        add('c' + s.cc, from, to);
        if (s.cc === 'US' && s.rg) add('s' + s.rg, from, to);
        add('m' + s.cc + '/' + (s.rg && (!loc || loc(s.cc, s.rg)) ? s.rg : ''), from, to);
      });
    });
    const scales: Scales = { c: 1, s: 1, m: 1 };
    for (let i = 1; i < n; i++) total[i] += total[i - 1];
    Object.keys(by).forEach((k) => { const d = by[k], kind = k[0]; let run = 0, best = 0; for (let i = 0; i < n; i++) { run += d[i]; if (run > best) best = run; } if (kind === 'c' || kind === 's' || kind === 'm') scales[kind] = Math.max(scales[kind], best); });
    return { alive: total, scales };
  }

  /* ---------- the year: set, step, play ---------- */
  function setYear(y: number, now?: boolean): void { f.year = clamp(Math.round(y), lo, hi); if (f.war && !inWar(f.war, f.year)) f.war = null; update(now); }
  function setPlay(on: boolean): void { playing = on; homesShow(); const b = $('tm-play'); if (b) { b.innerHTML = (on ? ICON.pause : ICON.play) + '<span>' + (on ? 'Pause' : 'Play') + '</span>'; b.classList.toggle('on', on); } }
  /* a year takes about a seventh of a second: the whole span in 20 to 75 seconds */
  function pace(): number { return (hi - lo) / clamp((hi - lo) / 7, 20, 75); }
  function play(): void {
    if (playing || !alive() || !ready) return;
    if (year() >= hi) f.year = lo;
    yf = year(); plast = 0; setPlay(true); update();
    /* with reduced motion, a decade at a time and nothing eases */
    if (u.reduced()) ptimer = window.setInterval(() => { if (!alive()) { stop(); return; } setYear(Math.min(hi, year() + 10)); if (year() >= hi) pause(); }, 1400);
    else praf = requestAnimationFrame(tick);
  }
  function tick(ts: number): void {
    praf = 0;
    if (!playing) return;
    if (!alive()) { stop(); return; }
    const dt = plast ? Math.min(100, ts - plast) : 0; plast = ts;
    yf += dt / 1000 * pace();
    const y = Math.min(hi, Math.floor(yf));
    if (y !== f.year) setYear(y);
    if (yf >= hi) { pause(); return; }
    praf = requestAnimationFrame(tick);
  }
  function stop(): void { cancelAnimationFrame(praf); clearInterval(ptimer); praf = ptimer = 0; plast = 0; }
  function pause(): void { if (!playing) return; stop(); setPlay(false); update(true); }
  function onHidden(): void { if (document.hidden) pause(); }
  document.addEventListener('visibilitychange', onHidden);
  function onHash(): void { if (location.hash !== '#times' && leave) leave(); }
  window.addEventListener('hashchange', onHash);
  function onSize(): void { fitSheet(); bands(); }
  window.addEventListener('resize', onSize);
  let fitRaf = 0;
  function onScroll(): void { if (!fitRaf) fitRaf = requestAnimationFrame(() => { fitRaf = 0; if (alive()) fitSheet(); }); }
  window.addEventListener('scroll', onScroll, { passive: true });
  leave = () => {
    dead = true; stop(); clearTimeout(drawTimer); clearTimeout(sayTimer); clearTimeout(restTimer); clearTimeout(scrubTimer);
    document.removeEventListener('visibilitychange', onHidden); window.removeEventListener('hashchange', onHash);
    window.removeEventListener('resize', onSize); window.removeEventListener('scroll', onScroll); cancelAnimationFrame(fitRaf);
    if (G) { G.destroy(); G = null; A.globe = null; }
    leave = null;
  };

  slider.addEventListener('input', () => { pause(); scrub(); setYear(+slider.value, true); });
  /* a year with the arrows (the slider's own doing), a decade with Page Up and Page Down, the ends with Home and End */
  slider.addEventListener('keydown', (e) => {
    const k = e.key, to = k === 'PageUp' ? year() + 10 : k === 'PageDown' ? year() - 10 : k === 'Home' ? lo : k === 'End' ? hi : null;
    if (to == null || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault(); pause(); setYear(to, true);
  });
  u.el('tm-zoom').addEventListener('click', () => { zoomed = !zoomed; if (cur) head(cur); });
  /* a century of wars: the axis zooms in to it, at the first year a war of it was going on */
  axis.addEventListener('click', (e) => {
    const b = u.hit(e, '[data-century]');
    if (!b) return;
    const c = +(b.dataset.century || 0), first = wars().filter(isWar).reduce((a, w) => (Math.floor(Math.max(w.from, lo) / 100) * 100 === c ? Math.min(a, Math.max(w.from, lo)) : a), c + 99);
    pause(); zoomed = true; f.war = null; setYear(clamp(first, c, c + 99), true);
    const z = $('tm-zoom'); if (z) z.focus({ preventScroll: true });
  });
  /* the name of a bar under the pointer or the focus is said under the bands while it is there */
  const overBand = (e: Event): War | undefined => { const b = u.hit(e, '.tm-bands.marks [data-war]'); return b && b.dataset.war ? warOf(b.dataset.war) : undefined; };
  axis.addEventListener('pointerover', (e) => { const w = overBand(e); if (w) bandCaption(w); });
  axis.addEventListener('pointerout', (e) => { if (overBand(e)) bandCaption(); });
  axis.addEventListener('focusin', (e) => { const w = overBand(e); if (w) bandCaption(w); });
  axis.addEventListener('focusout', (e) => { if (overBand(e)) bandCaption(); });
  u.el('tm-prev').addEventListener('click', () => { pause(); setYear(year() - 1, true); });
  u.el('tm-next').addEventListener('click', () => { pause(); setYear(year() + 1, true); });
  u.el('tm-play').addEventListener('click', () => { if (playing) pause(); else play(); });
  u.el('tm-zin').addEventListener('click', () => { if (G) G.zoomBy(1.5); });
  u.el('tm-zout').addEventListener('click', () => { if (G) G.zoomBy(1 / 1.5); });
  u.el('tm-home').addEventListener('click', () => { centre(true); });
  u.el('tm-homes', HTMLInputElement).addEventListener('change', (e) => { const c = e.target; if (c instanceof HTMLInputElement) { f.homes = c.checked; homesShow(); } });
  /* a card on the globe that lists only some of its names: all of them */
  u.el('tm-tip').addEventListener('click', (e) => { const b = u.hit(e, '[data-allhere]'); if (b && G) { e.stopPropagation(); tipAll = b.dataset.allhere || ''; G.retip(); } });

  /* ---------- drawing a year ---------- */
  function update(now?: boolean): void {
    if (!ready) return;
    const y = year(), m = cur = at(y);
    if (f.place && !m.spots.some((s) => s.key === f.place) && !playing) f.place = null;
    loadFights();
    head(m);
    globe(m);
    /* while playing, the words keep up a few times a second; a year that was chosen is drawn at once */
    if (playing && !now) { if (!drawTimer) drawTimer = window.setTimeout(() => { drawTimer = 0; if (alive() && cur) words(cur); }, 220); }
    else { clearTimeout(drawTimer); drawTimer = 0; words(m); clearTimeout(sayTimer); sayTimer = window.setTimeout(say, 700); }
  }
  function summary(m: Moment): string {
    if (!m.alive) return 'nobody in the record yet';
    const cs = Object.keys(m.cc).length;
    return plural(m.alive, 'person', 'people') + (cs ? ' in ' + plural(cs, 'country', 'countries') : '');
  }
  function head(m: Moment): void {
    const y = m.year;
    syncView(y);
    const frac = (y - vlo) / Math.max(1, vhi - vlo);
    u.el('tm-year').textContent = String(y);
    const ky = $('tm-key-y'); if (ky) ky.textContent = String(y);
    slider.value = String(y);
    slider.setAttribute('aria-valuetext', y + ': ' + summary(m));
    axis.style.setProperty('--p', frac.toFixed(4));
    u.el('tm-prev').toggleAttribute('disabled', y <= lo); u.el('tm-next').toggleAttribute('disabled', y >= hi);
    const bars = u.el('tm-hist').children;
    for (let i = 0; i < bars.length; i++) { const d = vlo + i * 10; bars[i].setAttribute('class', d <= y && y < d + 10 ? 'on' : ''); }
    within(axis, '[data-war]').forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.war === f.war)); b.classList.toggle('now', inWar(b.dataset.war || '', y)); });
    bandCaption();
    within(list, '.tm-era').forEach((s) => { s.classList.toggle('now', +(s.dataset.from || 0) <= y && y <= +(s.dataset.to || 0)); });
  }
  function scale(): Scales { if (!sc) sc = tally().scales; return sc; }
  function marks(m: Moment): GlobeMarker[] { return m.spots.map((s) => ({ key: s.key, cc: s.cc, rg: s.rg, at: s.at, n: s.n, guess: s.guess, name: s.name, then: s.then.replace(/\s*\([^)]*\)/g, '') })); }
  function globe(m: Moment): void {
    const g = G;
    if (!g) return;
    const s = scale(), fills: Record<string, GlobeTint> = {}, states: Record<string, GlobeTint> = {};
    Object.keys(m.cc).forEach((cc) => { fills[cc] = { a: shade(m.cc[cc].n, s.c), g: m.cc[cc].guess / m.cc[cc].n }; });
    Object.keys(m.us).forEach((rg) => { states[rg] = { a: shade(m.us[rg].n, s.s), g: m.us[rg].guess / m.us[rg].n }; });
    drawn = arcsAt(m.year);
    g.setData({ fills, states, markers: marks(m), scale: s.m, selected: null, arcs: drawn.arcs, sites: sitesAt(m.year) });
    g.highlight(f.place);
    track(m);
  }

  /* ---------- following the family (the rule is written at the end of globe.ts) ---------- */
  function shown(m: Moment): FollowPlace[] {
    const out: FollowPlace[] = [];
    m.spots.forEach((s) => { if (s.at) out.push({ key: s.key, at: s.at, n: s.n }); });
    /* the two ends of each journey drawn are places that matter while it is shown (rule 7) */
    drawn.arcs.forEach((a) => { [a.points[0], a.points[a.points.length - 1]].forEach((p) => { out.push({ key: 'arc:' + p[0].toFixed(1) + ',' + p[1].toFixed(1), at: p, n: a.n, arc: true }); }); });
    return out;
  }

  /* ---------- journeys: which are drawn in a year, as what lines ---------- */
  function decade(y: number): number { return Math.floor(y / 10) * 10; }
  /* shown in year y: a journey of that decade; and, when the year is not being played through, one under way in it */
  function under(y: number, from: number, to: number): boolean { return decade(from) === decade(y) || (!playing && from <= y && y <= to); }
  function movesOf(list: JourneyBrief[]): Move[] {
    const out: Move[] = [];
    list.forEach((j) => { const a = journeyYear(j); if (a !== null) out.push({ from: a, to: Math.max(a, j.arrive.year != null ? j.arrive.year : a), a: j.from, b: j.to, via: j.via, n: Math.max(1, j.people.length), journeys: 1, lead: j.grade === 'lead' }); });
    return out;
  }
  /* the nameless series: one move for each row (the journeys of a decade between the same two places) */
  function movesOfRows(a: JourneyArcs): Move[] {
    const end = (cc: string, rg: string, lat: number | null, lon: number | null): JourneyPlace => { const p: JourneyPlace = { name: '', cc, rg }; if (lat != null && lon != null) { p.lat = lat; p.lon = lon; } return p; };
    return a.rows.map((r) => ({ from: r[0], to: r[0], a: end(r[1], r[2], r[3], r[4]), b: end(r[5], r[6], r[7], r[8]), via: [], n: Math.max(1, r[10]), journeys: r[9], lead: false }));
  }
  /* The lines of a year: each journey from its origin through its stops to its destination (a place without
     coordinates at the middle of its region or country, as the markers are); journeys along the same line are one
     line, thicker; the strongest first, and no more than a readable number. */
  function arcsAt(y: number): Drawn {
    const loc = locate();
    if (!loc || !moves.length) return NO_ARCS;
    const key = y + (playing ? 'p' : 'r') + (phone() ? 's' : 'l'), had = arcCache.get(key);
    if (had) return had;
    const lines = new Map<string, { key: string; points: LonLat[]; n: number; journeys: number; lead: boolean }>();
    let unplaced = 0, still = 0;
    moves.forEach((mv) => {
      if (!under(y, mv.from, mv.to)) return;
      const a = placeAt(mv.a, loc), b = placeAt(mv.b, loc);
      if (!a || !b) { unplaced += mv.journeys; return; }
      const pts: LonLat[] = [a.at], add = (p: LonLat): void => { const last = pts[pts.length - 1]; if (Math.abs(last[0] - p[0]) > 0.05 || Math.abs(last[1] - p[1]) > 0.05) pts.push(p); };
      /* through a stop only where the record has that stop's own coordinates: one that could only be put at the middle
         of its region or country would bend the line through places nobody is known to have passed */
      mv.via.forEach((p) => { const w = placeAt(p, loc); if (w && w.exact) add(w.at); });
      add(b.at);
      if (pts.length < 2) { still += mv.journeys; return; }
      const k = pts.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join('>'), line = lines.get(k);
      if (line) { line.n += mv.n; line.journeys += mv.journeys; line.lead = line.lead && mv.lead; } else lines.set(k, { key: k, points: pts, n: mv.n, journeys: mv.journeys, lead: mv.lead });
    });
    const all = Array.from(lines.values()).sort((p, q) => q.n - p.n || (p.key < q.key ? -1 : 1)), most = playing ? (phone() ? ARCS_PLAY_PHONE : ARCS_PLAY) : phone() ? ARCS_PHONE : ARCS;
    const out: Drawn = { arcs: all.slice(0, most).map((l) => ({ key: l.key, points: l.points, n: l.n, dashed: l.lead })), more: all.slice(most).reduce((t, l) => t + l.journeys, 0), unplaced, still };
    if (arcCache.size > 600) arcCache.clear();
    arcCache.set(key, out);
    return out;
  }
  /* The journeys the panel lists under "this decade": exactly those whose span, from leaving to arriving, touches
     the decade the scrubber is in. (The globe's lines have a rule of their own, `under`: a line is kept while its
     journey is under way. The list said the same, so a journey with a long span was listed in the year it was under
     way and not in the rest of its last decade, and it carried only the year it began.) */
  function touches(y: number, from: number, to: number): boolean { const d = decade(y); return from <= d + 9 && to >= d; }
  function onTheMove(y: number): JourneyBrief[] {
    return named.filter((j) => { const a = journeyYear(j); return a !== null && touches(y, a, Math.max(a, j.arrive.year != null ? j.arrive.year : a)); });
  }
  function moveItem(j: JourneyBrief): string {
    const who = journeyWho(j), how = journeyHow(j);
    return '<li><a class="tm-move" href="#journey-' + esc(encodeURIComponent(j.id)) + '"><span class="tm-move-y">' + esc(journeyWhen(j)) + '</span><span class="tm-move-t"><b>' + esc(who || j.title) + '</b>' +
      '<span>' + esc(journeyRoute(j, true)) + (how ? ' · ' + esc(how) : '') + '</span></span></a></li>';
  }
  function movesHtml(y: number): string {
    const quiet = noDate ? '<p class="note tm-nodate"><a href="#journeys">' + plural(noDate, 'journey', 'journeys') + ' with no date</a></p>' : '';
    const head = '<section aria-labelledby="tm-mv-h"><h3 class="h3" id="tm-mv-h">On the move this decade <span class="tm-h3-n">the ' + decade(y) + 's</span></h3>';
    if (namedState !== 'ok') {
      /* only the nameless series so far (or the names could not be read): how many, no more */
      const n = moves.reduce((t, mv) => t + (touches(y, mv.from, mv.to) ? mv.journeys : 0), 0);
      return n ? head + '<p class="note">' + plural(n, 'journey', 'journeys') + ' on record. ' + (namedState === 'failed' ? 'Who travelled could not be read just now.' : 'Finding who travelled…') + ' <a href="#journeys">All journeys</a></p></section>' : '';
    }
    const list = onTheMove(y), show = phone() ? 4 : 5;
    if (!list.length) return quiet ? '<section aria-label="Journeys">' + quiet + '</section>' : '';
    const notes = [drawn.more ? '+' + drawn.more + ' more ' + (drawn.more === 1 ? 'is' : 'are') + ' not drawn on the globe, so that it stays readable' : '',
      drawn.still ? plural(drawn.still, 'stays', 'stay') + ' within one region, so there is no line to draw' : '',
      drawn.unplaced ? plural(drawn.unplaced, 'has', 'have') + ' an end the map cannot place' : ''].filter(Boolean);
    return head + '<ul class="tm-moves">' + list.slice(0, show).map(moveItem).join('') + '</ul>' +
      (list.length > show ? '<details class="tm-more"><summary>' + plural(list.length - show, 'more journey', 'more journeys') + '</summary><ul class="tm-moves">' + list.slice(show).map(moveItem).join('') + '</ul></details>' : '') +
      (hasGlobe && notes.length ? '<p class="note">' + cap1(notes.join('; ')) + '.</p>' : '') +
      '<p class="note tm-nodate"><a href="#journeys">All journeys</a>' + (noDate ? ' · <a href="#journeys">' + plural(noDate, 'journey', 'journeys') + ' with no date</a>' : '') + '</p></section>';
  }

  /* ---------- the battles and sites of the war that is chosen ---------- */
  /* the war of the record of wars that a war of the service records is: by the shared-timeline event both are
     joined to, else the one going on in the war's first year whose name shares a word with it */
  function conflictFor(w: War): Conflict | null {
    const ev = H.find((e) => e.war === w.id), byEvent = ev ? CF.find((c) => c.event === ev.id) : undefined;
    if (byEvent) return byEvent;
    if (!dated(w)) return null;
    const bits = (t: string): string[] => t.toLowerCase().replace(/\biii\b/g, '3').replace(/\bii\b/g, '2').replace(/\bi\b/g, '1').split(/[^a-z0-9]+/).filter((x) => x && ['the', 'of', 'and', 'war', 'wars'].indexOf(x) < 0);
    const mine = bits(w.label);
    let best: Conflict | null = null, score = 0;
    CF.forEach((c) => {
      if (c.from == null || c.from > w.from || w.from > (c.to != null ? c.to : c.from)) return;
      const n = bits(c.name).filter((x) => mine.indexOf(x) >= 0).length;
      if (n > score) { score = n; best = c; }
    });
    return best;
  }
  function loadFights(): void {
    const w = f.war && hasGlobe ? warOf(f.war) : undefined, c = w ? conflictFor(w) : null, id = c ? c.id : '';
    if (id === fightsOf) return;
    fightsOf = id; fights = [];
    if (!id) return;
    timesApi.battles(id).then((b) => { if (!alive() || fightsOf !== id) return; fights = b; if (cur) { globe(cur); words(cur); } }, () => { /* the war is told without its battles */ });
  }
  function sitesAt(y: number): GlobeSite[] {
    const out: GlobeSite[] = [];
    fights.forEach((b) => { if (b.lat != null && b.lon != null) out.push({ key: b.id, at: [b.lon, b.lat], name: b.name, dim: !(b.year != null && b.year <= y && y <= (b.toYear != null ? b.toYear : b.year)) }); });
    return out;
  }
  function battleWhen(b: Battle): string { return b.date ? b.date + (b.to && b.to !== b.date ? ' to ' + b.to : '') : 'date not known'; }
  /* which side the family's people were on in a war, as far as the service records say */
  function sidesOf(w: War): string {
    const seen = entriesOf(w).filter((e) => st.showLeads || !isLead(e)), by: Record<string, number> = {};
    if (!seen.length) return '';
    seen.forEach((e) => { const k = e.side || ''; by[k] = (by[k] || 0) + 1; });
    return Object.keys(by).sort((a, b) => by[b] - by[a]).map((k) => (k || 'side not on record') + ' (' + by[k] + ')').join(' · ') + (seen.every(isLead) ? ' · ' + (seen.length === 1 ? 'an unproven lead' : 'unproven leads only') : '');
  }
  function go(t: FollowView | null, jump?: boolean): void {
    if (!t || !G) return;
    if (jump || u.reduced()) { if (G.view().zoom > t.zoomMax) G.zoomTo(t.zoomMax, true); G.lookAt(t.centre, 0, true); } else G.settle(t.centre, t.zoomMax);
  }
  function track(m: Moment): void {
    if (!G || !follow) return;
    /* with reduced motion nothing drifts: while the year is being dragged the view waits for it to rest, and then
       jumps once (as it does at each step of Play, which is a jump of ten years already) */
    const first = !follow.target(), t = follow.update(shown(m), m.year, performance.now(), G.view().zoom, u.reduced() && !playing);
    go(t, first);
    clearTimeout(restTimer);
    if (!playing) restTimer = window.setTimeout(() => { if (alive() && G && follow) go(follow.rest(performance.now(), G.view().zoom)); }, globeModule()?.FOLLOW.rest || 900);
  }
  /* the member asked for the family: go there now (a short glide; a jump with reduced motion) */
  function centre(zoomOut?: boolean): void {
    if (!G || !follow || !cur) return;
    const t = follow.reset(shown(cur));
    G.unpin();
    if (zoomOut) G.zoomTo(1); else if (t && G.view().zoom > t.zoomMax) G.zoomTo(t.zoomMax);
    if (t) G.lookAt(t.centre, 600);
  }

  /* ---------- the words: the panel beside the globe (a sheet under the scrubber on a phone) ---------- */
  function within(box: ParentNode, sel: string): HTMLElement[] { return Array.from(box.querySelectorAll(sel)).filter((x): x is HTMLElement => x instanceof HTMLElement); }
  function cap1(t: string): string { return t.charAt(0).toUpperCase() + t.slice(1); }
  /* what places one person where they are shown: "home on record from 1923, Dunmere", "counted in the 1850 census, Millbrook" ('' for the birthplace) */
  function placedBy(x: Stay): string {
    const town = x.town ? ', ' + x.town : '';
    return x.basis === 'home' ? 'home on record ' + (x.end != null ? x.year + '–' + x.end : 'from ' + x.year) + town : x.basis === 'census' ? 'counted in the ' + x.year + ' census' + town : '';
  }
  function person(x: Placed): string { return u.chip(x.l.p, [u.when(x.l.p), rel(x.l.p.id), placedBy(x.s), x.l.assumed ? 'no death on record' : ''].filter(Boolean).join(' · ')); }
  /* "3 living here · 5 counted here in the 1850 census · 12 born here": living here only for a dated home, counted here
     for a census (with its year), born here for everyone placed by their birthplace */
  function basisWords(s: Spot): string {
    const born = s.n - s.home - s.census;
    return [s.home ? s.home + ' living here' : '', countedSaid(s.censuses, ' counted here'), born ? born + ' born here' : ''].filter(Boolean).join(' · ');
  }
  function thenWord(s: Spot): string { return s.then ? '<span class="tm-then">then ' + esc(s.then) + '</span>' : ''; }
  /* one place as a line that opens to its people (drawn when it is opened: see fill) */
  function spotLine(s: Spot, max: number, where: string, isOpen: boolean): string {
    return '<li><details class="tm-spot" data-spot="' + esc(s.key) + '" data-in="' + esc(where) + '"' + (isOpen ? ' open' : '') + '><summary><i class="tm-dot' + (s.guess >= s.n ? ' g' : '') + '" style="--s:' + (0.35 + 0.65 * Math.sqrt(s.n / max)).toFixed(2) + '" aria-hidden="true"></i>' +
      '<span class="tm-spot-n"><b>' + esc(s.label) + '</b>' + (s.vague ? ' <small>' + esc(s.vague) + '</small>' : '') + thenWord(s) + '<small class="tm-basis">' + esc(basisWords(s)) + '</small></span><span class="tm-spot-c">' + s.n + '<span class="sr"> ' + (s.n === 1 ? 'person' : 'people') + '</span></span></summary>' +
      '<div class="tm-spot-b">' + (isOpen ? people(s, where) : '') + '</div></details></li>';
  }
  /* the people of a place, in three lists: living here (a dated home), counted here (a census), born here */
  function people(s: Spot, where: string): string {
    const of = (b: Basis): Placed[] => s.people.filter((x) => x.s.basis === b), born = of('born'), home = of('home'), census = of('census'), y = cur ? cur.year : year(), now = where === 'now' && y >= NOW;
    const when = where !== 'now' ? (born.length === 1 ? 'was' : 'were') + ' alive in these years' : now ? (born.length === 1 ? 'is' : 'are') + ' alive' : (born.length === 1 ? 'was' : 'were') + ' alive in ' + y;
    return (home.length ? '<p class="tm-who">' + plural(home.length, 'person', 'people') + ' living here, by a dated home on record</p><div class="tm-people">' + home.map(person).join('') + '</div>' : '') +
      (census.length ? '<p class="tm-who">' + plural(census.length, 'person', 'people') + ' counted here in ' + (s.censuses.length === 1 ? 'the ' + s.censuses[0][0] + ' census' : 'a census: ' + countedSaid(s.censuses, '')) + '</p><div class="tm-people">' + census.map(person).join('') + '</div>' : '') +
      (born.length ? '<p class="tm-who">' + plural(born.length, 'person', 'people') + ' born here who ' + when + '</p><div class="tm-people">' + born.map(person).join('') + '</div>' : '') +
      (s.assumed ? '<p class="note">' + (s.assumed === s.n ? 'No death is on record for ' + (s.n === 1 ? 'this person' : 'these people') : 'For ' + s.assumed + ' of them no death is on record') + ': alive then, as far as the record shows.</p>' : '') + (s.guess ? '<p class="note">' + (s.guess === s.n ? 'The record only guesses at this place.' : 'For ' + s.guess + ' of them the record only guesses at this place.') + '</p>' : '') +
      '<p class="note"><a href="#people" data-born="1" data-cc="' + esc(s.cc) + '" data-rg="' + esc(s.rg) + '" data-label="' + esc(s.label) + '">Everyone born in ' + esc(s.label) + '</a></p>';
  }
  function eventItem(e: HistoricalEvent): string {
    const where = e.country ? (e.region ? regionName(e.country, e.region, names) + (e.country === 'US' ? '' : ', ' + countryName(e.country, names)) : countryName(e.country, names)) : '';
    const href = u.safeUrl(e.url);
    return '<li class="tm-event imp-' + e.importance + '"><p class="tm-event-h"><b>' + esc(e.title) + '</b> <span>' + esc(span(e.from, e.to, NOW)) + '</span></p>' +
      '<p class="tm-event-w">' + esc([KIND[e.kind] || '', where].filter(Boolean).join(' · ')) + '</p>' + (e.summary ? '<p>' + esc(e.summary) + '</p>' : '') +
      (href ? '<p class="tm-event-l"><a href="' + esc(href) + '" target="_blank" rel="noopener">Read more<span class="sr"> about ' + esc(e.title) + '</span> <span aria-hidden="true">↗</span></a></p>' : '') + '</li>';
  }
  /* the events that touch the family: world-wide ones, and those of a country or region where it had someone */
  function touching(from: number, to: number, places: Array<{ cc: string; rg: string }>): HistoricalEvent[] {
    return H.filter((e) => !e.war && e.from <= to && e.to >= from && (!e.country || places.some((p) => p.cc === e.country && (!e.region || p.rg === e.region))))
      .sort((a, b) => b.importance - a.importance || a.from - b.from || (a.id < b.id ? -1 : 1));
  }
  function eventList(evs: HistoricalEvent[], show: number): string {
    return '<ul class="tm-events">' + evs.slice(0, show).map(eventItem).join('') + '</ul>' +
      (evs.length > show ? '<details class="tm-more"><summary>' + plural(evs.length - show, 'more event', 'more events') + '</summary><ul class="tm-events">' + evs.slice(show).map(eventItem).join('') + '</ul></details>' : '');
  }

  /* ---------- wars and the service records ---------- */
  function wars(): War[] { return S ? S.wars : []; }
  function warOf(id: string): War | undefined { return wars().find((w) => w.id === id); }
  function entriesOf(w: War): ServiceEntry[] { return S ? S.entries.filter((e) => e.war === w.id || (e.also || []).indexOf(w.id) >= 0) : []; }
  function inWar(id: string, y: number): boolean { const w = warOf(id); return !!w && dated(w) && w.from <= y && y <= (w.to || (w.to === null ? hi : w.from)); }
  function serving(e: ServiceEntry, w: War, y: number): boolean { const s = serviceYears(e, w); return s.from != null && s.to != null && s.from <= y && y <= s.to; }
  /* one war and its people; only: just these entries (those serving in the year), the rest behind a button */
  function warBlock(w: War, o: { id?: string; only?: ServiceEntry[]; level: number; named?: boolean }): string {
    const all = entriesOf(w), pool = o.only || all, seen = pool.filter((e) => st.showLeads || !isLead(e)), held = pool.length - seen.length, rest = all.length - pool.length;
    const about = H.find((e) => e.war === w.id), tag = 'h' + o.level, years = warYears(w);
    const groups = bySide(w, seen);
    return '<div class="tm-war"' + (o.id ? ' id="' + esc(o.id) + '"' : '') + ' data-warblock="' + esc(w.id) + '"><' + tag + ' class="tm-war-h' + (o.named ? ' sr' : '') + '" tabindex="-1">' + esc(w.label) + (years ? ' <span>' + esc(years) + '</span>' : ' <span>Not dated</span>') + '</' + tag + '>' +
      (about && about.summary ? '<p class="tm-war-about">' + esc(about.summary) + '</p>' : '') +
      '<p class="note">' + (o.only && !pool.length ? 'Nobody on record was in uniform in ' + year() : (w.sides && seen.length ? groups.map((g) => g[1].length + ' ' + g[0].replace(/^Served on/, 'on')).join(' · ') : plural(seen.length, 'record', 'records')) + (o.only ? ' in ' + year() : '')) +
      (held > 0 ? ' · ' + plural(held, 'unproven lead', 'unproven leads') + ' not shown <button type="button" class="linkish" data-leads="1">Show unproven leads</button>' : '') +
      (rest > 0 ? ' · <button type="button" class="linkish" data-war="' + esc(w.id) + '">' + (pool.length ? rest + ' more in other years' : rest + ' served in other years') + (isWar(w) ? ' of this war' : '') + '</button>' : '') + '</p>' +
      groups.map((g) => (g[0] ? '<p class="tm-side">' + esc(g[0]) + ' <span>' + g[1].length + '</span></p>' : '') + '<div class="svc-list">' + g[1].map((e) => serviceRow(e, SRC, rel)).join('') + '</div>').join('') + battlesHtml(w) + '</div>';
  }
  /* the battles and sites of the war that is chosen: marked on the globe, and listed here (each goes to its year and place) */
  function battlesHtml(w: War): string {
    const c = f.war === w.id && hasGlobe ? conflictFor(w) : null;
    if (!c || c.id !== fightsOf || !fights.length) return '';
    const placed = fights.filter((b) => b.lat != null && b.lon != null).length;
    return '<details class="tm-more tm-fights"><summary>' + plural(fights.length, 'battle or site', 'battles and sites') + ' of this war' + (placed ? ', marked on the globe' : '') + '</summary>' +
      '<p class="note">General history, not the family’s own record. A square on the globe is a battle or a site; the dark ones are of ' + year() + '.</p><ul class="tm-battles">' +
      fights.map((b) => '<li>' + (b.lat != null && b.lon != null ? '<button type="button" class="linkish" data-site="' + esc(b.id) + '">' + esc(b.name) + '</button>' : '<b>' + esc(b.name) + '</b>') +
        '<span>' + esc([battleWhen(b), b.place].filter(Boolean).join(' · ')) + (b.family ? ' · ' + plural(b.family, 'of the family was there', 'of the family were there') + ', by the service records' : '') + '</span></li>').join('') + '</ul></details>';
  }
  function pickWar(id: string, focus?: boolean): void {
    const w = warOf(id);
    if (!w) return;
    pause();
    f.war = id; f.place = null;
    if (!hasGlobe) { const t = $('tm-war-' + id); if (t) { t.scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' }); const h = t.querySelector<HTMLElement>('.tm-war-h'); if (h) h.focus({ preventScroll: true }); } return; }
    if (dated(w)) f.year = clamp(w.from, lo, hi);
    update(true);
    centre();
    sheet(true);
    body.scrollTop = 0;
    if (focus) { const h = body.querySelector<HTMLElement>('[data-warblock="' + id + '"] .tm-war-h'); if (h) h.focus({ preventScroll: true }); }
  }

  function words(m: Moment): void {
    const y = m.year, max = m.spots.reduce((a, s) => Math.max(a, s.n), 1), top = phone() ? 4 : 6;
    const act = document.activeElement, keep = act instanceof HTMLElement && body.contains(act) ? act.closest<HTMLElement>('[data-spot]') : null, scroll = body.scrollTop;
    const shownSpots = m.spots.slice(0, f.place && m.spots.findIndex((s) => s.key === f.place) >= top ? m.spots.length : top), more = m.spots.length - shownSpots.length;
    /* the events of the shared timeline in force that year that are world-wide or lie where this family was (a war that
       has a band of its own is told there), and who was in uniform by the years of the service records */
    const evs = touching(y, y, m.spots);
    const inUniform = (e: ServiceEntry, w: War): boolean => serving(e, w, y);
    const active = wars().filter((w) => isWar(w) && (w.id === f.war || inWar(w.id, y)));
    /* service that is not a war (militia in peacetime, a war not identified): the men serving in this year, or all of it once it is chosen */
    const other = wars().filter((w) => !isWar(w) && (w.id === f.war || entriesOf(w).some((e) => serving(e, w, y) && (st.showLeads || !isLead(e)))));
    const onMap = m.alive - m.unplaced, bornN = onMap - m.home - m.census, pres = y >= NOW;
    const counted: CensusCount[] = [];
    m.spots.forEach((s) => { s.censuses.forEach((c) => { countCensus(counted, c[0], c[1]); }); });
    counted.sort((a, b) => a[0] - b[0]);
    const lastCensus = counted[counted.length - 1];
    /* how the people on the map are placed, in the same three words the places use */
    const placing = [m.home ? '<b>' + m.home + '</b> at a dated home' : '',
      m.census && lastCensus ? '<b>' + m.census + '</b> where ' + (counted.length === 1 ? 'the ' + lastCensus[0] + ' census counted them' : 'a census counted them (' + lastCensus[1] + ' in ' + lastCensus[0] + ', the rest earlier)') : '',
      bornN ? '<b>' + bornN + '</b> where they were born' : ''].filter(Boolean);
    /* a war going on that year is said at the top: its people are further down, or first once it is chosen */
    const flags = f.war ? '' : active.map((w) => { const n = entriesOf(w).filter((e) => inUniform(e, w) && (st.showLeads || !isLead(e))).length; return '<button type="button" class="tm-flag" data-war="' + esc(w.id) + '"><b>' + esc(w.label) + '</b> ' + (n ? n + ' in uniform' : 'see who served') + '</button>'; }).join('');
    let html = '<h2 class="tm-h">In ' + y + '</h2>' + (flags ? '<p class="tm-flags">' + flags + '</p>' : '');
    if (!m.alive) html += '<p class="tm-lede">' + (lives.length ? (y < lives.reduce((a, l) => Math.min(a, l.born), hi) ? 'Nobody in this family’s record had been born yet.' : 'Nobody in this family’s record is known to have been alive.') : 'Nobody in this family’s record has a birth year yet, so nobody can be placed in time.') + '</p>';
    else {
      html += '<p class="tm-lede">' + plural(m.alive, 'person', 'people') + ' in ' + esc(whose) + ' family ' + (pres ? (m.alive === 1 ? 'is' : 'are') : (m.alive === 1 ? 'was' : 'were')) + ' alive in ' + y +
        (m.unplaced ? '; ' + (onMap ? onMap + ' of them' : 'none of them') + ' can be placed on the map' : '') + '.</p>' +
        (m.undated ? '<p class="note">' + (m.undated === m.alive ? (m.alive === 1 ? 'That person is' : 'They are') : m.undated + ' of them are') + ' marked living with no birth year on record, so ' + (m.undated === 1 ? 'is' : 'are') + ' counted in ' + y + ' only: earlier years show fewer people than were alive.</p>' : '') +
        (pres && start ? '<p class="note">The family here is ' + esc(A.startIsMe() ? 'you, your' : A.firstName(start) + ', ' + A.firstName(start) + '’s') + ' ancestors, everyone descended from them, and their husbands and wives. Home’s “living relatives” also counts relatives by marriage beyond those.</p>' : '') +
        '<section aria-labelledby="tm-where-h"><h3 class="h3" id="tm-where-h">Where they were</h3>' +
        (onMap ? '<p class="tm-say">Shown: ' + placing.join(' · ') + '.</p>' : '') +
        (m.spots.length ? '<ul class="tm-spots">' + shownSpots.map((s) => spotLine(s, max, 'now', s.key === f.place)).join('') + '</ul>' + (more > 0 ? '<p class="note"><button type="button" class="linkish" data-allspots="1">and ' + plural(more, 'more place', 'more places') + '</button></p>' : '') : '') +
        (m.unplaced ? '<p class="note">' + plural(m.unplaced, 'more person has', 'more people have') + ' no place the map knows.</p>' : '') +
        '<p class="note tm-key">' + (hasDated ? '<b>Living here</b>: a home on record with a date. <b>Counted here</b>: the census of that year, or the nearest one before ' + y + ', lists them here. <b>Born here</b>: no dated home or census by ' + y + ', so the birthplace stands in.'
          : homesFailed ? 'The dated homes and censuses could not be read just now, so everyone is shown where they were born.'
          : 'No home or census in this family’s record has a date yet, so everyone is shown where they were born.') + '</p>' +
        (m.assumed ? '<p class="note">' + (m.assumed === m.alive ? 'No death is on record for ' + (m.alive === 1 ? 'this person' : 'any of them') : 'For ' + m.assumed + ' of them no death is on record') + ': alive then, as far as the record shows.</p>' : '') + '</section>';
    }
    const happening = evs.length ? '<section aria-labelledby="tm-ev-h"><h3 class="h3" id="tm-ev-h">What was happening</h3>' + eventList(evs, 3) + '</section>' : '';
    const uniform = (active.length ? '<section aria-labelledby="tm-svc-h"><h3 class="h3" id="tm-svc-h">In uniform</h3>' +
      active.sort((a, b) => (a.id === f.war ? 0 : 1) - (b.id === f.war ? 0 : 1)).map((w) => warBlock(w, w.id === f.war ? { level: 4 } : { level: 4, only: entriesOf(w).filter((e) => inUniform(e, w)) })).join('') + '</section>' : '') +
      (other.length ? '<section aria-labelledby="tm-oth-h"><h3 class="h3" id="tm-oth-h">Other service</h3>' +
        other.map((w) => warBlock(w, w.id === f.war ? { level: 4 } : { level: 4, only: entriesOf(w).filter((e) => serving(e, w, y)) })).join('') + '</section>' : '');
    const moving = movesHtml(y);
    /* a war that was chosen comes first; otherwise the places, what was happening, and who was in uniform */
    body.innerHTML = f.war ? '<h2 class="tm-h">In ' + y + '</h2>' + uniform + html.replace(/^<h2[^>]*>[^<]*<\/h2>/, '') + moving + happening : html + moving + happening + uniform;
    body.scrollTop = scroll;
    if (keep) { const again = body.querySelector<HTMLElement>('[data-spot="' + (keep.dataset.spot || '') + '"] summary'); if (again) again.focus({ preventScroll: true }); }
    const going = namedState === 'ok' ? onTheMove(y).length : 0;
    u.el('tm-grip-t').textContent = [String(y), summary(m)].concat(going ? [plural(going, 'journey', 'journeys')] : [], active.map((w) => w.label)).join(' · ');
    fitSheet();
  }
  /* the text alternative of the canvas, and one polite line for screen readers (never while playing) */
  function say(): void {
    if (!alive() || !cur || playing || !hasGlobe) return;
    const t = cur.spots.slice(0, 4).map((s) => s.label + ' ' + s.n).join(', '), active = wars().filter((w) => isWar(w) && inWar(w.id, cur ? cur.year : 0)).map((w) => w.label);
    const line = cur.year + ': ' + summary(cur) + (t ? '. ' + t : '') + (active.length ? '. ' + active.join(', ') : '') + '.';
    u.el('tm-status').textContent = line;
    const cv = $('tm-canvas'); if (cv) cv.setAttribute('aria-label', 'A globe showing where the family was: each person where a dated home or a census places them, else where they were born. ' + line + (drawn.arcs.length ? ' ' + plural(drawn.arcs.length, 'journey is', 'journeys are') + ' drawn as ' + (drawn.arcs.length === 1 ? 'a line' : 'lines') + '.' : '') + (lived.length && f.homes !== false ? ' Behind the year, every place the family has lived: ' + plural(lived.length, 'place', 'places') + ', a house at ' + plural(lived.filter((x) => x.now.length).length, 'place', 'places') + ' where living relatives are now.' : '') + ' The same places and journeys are listed beside it and under it.');
  }

  /* ---------- picking a place ---------- */
  function spotOf(key: string, where: string): Spot | undefined {
    if (where === 'now') return cur ? cur.spots.find((s) => s.key === key) : undefined;
    const e = eras[+where];
    return e ? eraSpots(e).spots.find((s) => s.key === key) : undefined;
  }
  /* a place is opened: its people are drawn then, and on the globe its marker is ringed */
  root.addEventListener('toggle', (e) => {
    const d = e.target;
    if (d instanceof HTMLDetailsElement && d.dataset.lived) {
      const box = d.querySelector<HTMLElement>('.tm-spot-b'), p = livedBy.get(d.dataset.lived);
      if (d.open && box && !box.firstChild && p) box.innerHTML = livedPeople(p, false);
      return;
    }
    if (!(d instanceof HTMLDetailsElement) || !d.dataset.spot) return;
    const box = d.querySelector<HTMLElement>('.tm-spot-b'), where = d.dataset.in || 'now';
    if (d.open && box && !box.firstChild) { const s = spotOf(d.dataset.spot, where); if (s) box.innerHTML = people(s, where); }
    if (where !== 'now') return;
    if (d.open) { f.place = d.dataset.spot; within(body, 'details[data-spot][open]').forEach((x) => { if (x !== d && x instanceof HTMLDetailsElement) x.open = false; }); } else if (f.place === d.dataset.spot) f.place = null;
    if (G) G.highlight(f.place);
  }, true);
  root.addEventListener('click', (e) => {
    const born = u.hit(e, '[data-born]');
    if (born) { st.pf = { country: born.dataset.cc, region: born.dataset.rg, placeLabel: born.dataset.label, a: false }; return; }
    if (u.hit(e, '[data-leads]')) { showLeads(true); return; }
    const showHome = u.hit(e, '[data-showhome]');
    if (showHome && G) {
      if (f.homes === false) { f.homes = true; const ck = $('tm-homes', HTMLInputElement); if (ck) ck.checked = true; }
      tipAll = ''; G.showHome(showHome.dataset.showhome || ''); homesShow();
      card.scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' });
      return;
    }
    const allHere = u.hit(e, '[data-livedall]');
    if (allHere) { const p = livedBy.get(allHere.dataset.livedall || ''), box = allHere.closest('.tm-spot-b'); if (p && box) box.innerHTML = livedPeople(p, true); return; }
    if (u.hit(e, '[data-allspots]') && cur) { const ul = body.querySelector('.tm-spots'), max = cur.spots.reduce((a, s) => Math.max(a, s.n), 1), b = u.hit(e, '[data-allspots]'); if (ul) ul.innerHTML = cur.spots.map((s) => spotLine(s, max, 'now', s.key === f.place)).join(''); const p = b && b.parentElement; if (p) p.remove(); return; }
    const site = u.hit(e, '[data-site]'), fight = site ? fights.filter((b) => b.id === site.dataset.site)[0] : undefined;
    if (fight && fight.lat != null && fight.lon != null && G) {
      /* a battle in the list: go to its year (inside its war) and turn the globe to it */
      pause();
      if (fight.year != null && f.war && inWar(f.war, fight.year) && fight.year !== year()) { f.year = clamp(fight.year, lo, hi); update(true); }
      G.unpin(); G.lookAt([fight.lon, fight.lat], 500);
      if (phone()) card.scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' });
      return;
    }
    const war = u.hit(e, '[data-war]');
    if (war && war.dataset.war) { pickWar(war.dataset.war, true); return; }
    const to = u.hit(e, '[data-goyear]');
    if (to) { pause(); f.war = null; setYear(+(to.dataset.goyear || lo), true); centre(); card.scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' }); u.el('tm-range').focus({ preventScroll: true }); }
  });
  /* the list is a way to go to a war, not a setting: it goes back to its first line, and the war is named in the panel */
  u.el('tm-warsel', HTMLSelectElement).addEventListener('change', (e) => { const s = e.target; if (s instanceof HTMLSelectElement && s.value) { const id = s.value; s.value = ''; pickWar(id); } });
  function tipHtml(t: GlobeTarget, pinned: boolean): string {
    const m = cur;
    if (!m) return '';
    const y = m.year;
    if (t.type === 'home') return homeTip(t.key, pinned);
    if (t.type === 'marker') {
      const s = m.spots.find((x) => x.key === t.key); if (!s) return '';
      const born = s.n - s.home - s.census;
      return '<b>' + esc(s.label) + '</b>' + (s.vague ? '<span>' + esc(s.vague) + '</span>' : '') + (s.then ? '<span>then ' + esc(s.then) + '</span>' : '') +
        (s.home ? '<span>' + s.home + ' living here, by a dated home</span>' : '') + (s.census ? '<span>' + esc(countedSaid(s.censuses, ' counted here')) + '</span>' : '') + (born ? '<span>' + born + ' born here, alive in ' + y + '</span>' : '') +
        (pinned ? '<span class="hint">Their names are ' + (phone() ? 'below' : 'beside the globe') + '</span>' : '<span class="hint">Click for their names</span>');
    }
    if (t.type === 'site') {
      const b = fights.filter((x) => x.id === t.key)[0], w = f.war ? warOf(f.war) : undefined, sides = w ? sidesOf(w) : '', href = b ? u.safeUrl(b.url) : '';
      if (!b) return '';
      return '<b>' + esc(b.name) + '</b><span>' + esc([battleWhen(b), b.place].filter(Boolean).join(' · ')) + '</span>' +
        (w ? '<span>' + (sides ? 'The family’s side in this war, by the service records: ' + esc(sides) : 'Nobody of the family is on record in this war') + '</span>' : '') +
        (b.family ? '<span>' + plural(b.family, 'of them was here', 'of them were here') + ', by the service records</span>' : '') +
        (pinned && href ? '<a href="' + esc(href) + '" target="_blank" rel="noopener">Read more <span aria-hidden="true">↗</span></a>' : '');
    }
    const c = t.type === 'state' ? m.us[t.rg] : t.cc ? m.cc[t.cc] : undefined, name = t.type === 'state' ? regionName('US', t.rg, names) : t.cc ? countryName(t.cc, names) : t.name;
    return '<b>' + esc(name) + '</b><span>' + (c ? plural(c.n, 'person', 'people') + ' shown here in ' + y : 'Nobody on record here in ' + y) + '</span>';
  }
  function picked(t: GlobeTarget | null): void {
    if (!t || t.type !== 'marker' || !cur) return;
    f.place = t.key;
    words(cur);
    if (G) G.highlight(f.place);
    sheet(true);
    const d = body.querySelector<HTMLElement>('[data-spot="' + t.key + '"]');
    if (d && !phone()) d.scrollIntoView({ block: 'nearest' });
  }

  /* ---------- every place the family has lived: the backdrop of the globe, and its list under it ---------- */
  /* living now, as the record has it: marked living (or a minor), proven, and no death on record */
  function livingNowP(p: LightPerson): boolean { return !!(p.living || p.minor) && !unproven(p) && deathYear(p) == null; }
  function factOf(p: LightPerson, h: Home): LivedFact { return { person: p.id, cc: h.cc, rg: h.rg, at: h.lat != null && h.lon != null ? [h.lon, h.lat] : null, place: h.place, year: h.year, kind: h.basis }; }
  /* the facts of living somewhere (what counts is said at the head of places-lived.ts), and where each living relative is now */
  function livedFacts(): { facts: LivedFact[]; now: Map<string, LivedFact>; living: string[] } {
    const mine = fam(), facts: LivedFact[] = [], now = new Map<string, LivedFact>(), living: string[] = [];
    const ours = (p: LightPerson | undefined): p is LightPerson => !!p && !(mine && !mine.has(p.id)) && !unproven(p);
    st.index.forEach((p) => {
      if (!ours(p)) return;
      if (p.bc && p.bq !== 'guess') facts.push({ person: p.id, cc: p.bc, rg: p.br || '', at: null, place: p.bp || '', year: bornYear(p), kind: 'born' });
      const hs = homes[p.id] || [];
      hs.forEach((h) => { facts.push(factOf(p, h)); });
      if (!livingNowP(p)) return;
      living.push(p.id);
      const h = latestHome(hs);
      if (h) { now.set(p.id, factOf(p, h)); return; }
      const said = livedText ? lastLivedPlace(livedText[p.id]) : '', c = said ? codesIn(said) : null;
      if (said && c && c.cc) now.set(p.id, { person: p.id, cc: c.cc, rg: c.rg, at: null, place: said, year: null, kind: 'lived' });
    });
    /* a move from one home to another: its destination, and over land its origin (a ship's ends are ports) */
    named.forEach((j) => {
      if (j.grade === 'lead' || j.grade === 'rejected') return;
      const settle = j.kind === 'migration' || j.kind === 'relocation', ship = j.means === 'ship';
      if (!settle && !((j.kind === 'emigration' || j.kind === 'return') && !ship)) return;
      const ends: Array<[JourneyPlace | null, number | null]> = [[j.to, j.arrive.year != null ? j.arrive.year : j.depart.year]];
      if (settle && !ship) ends.push([j.from, j.depart.year != null ? j.depart.year : j.arrive.year]);
      j.people.forEach((id) => {
        const p = st.P[id];
        if (!ours(p)) return;
        ends.forEach(([pl, y]) => { if (pl && (pl.cc || typeof pl.lat === 'number')) facts.push({ person: id, cc: pl.cc, rg: pl.rg, at: typeof pl.lat === 'number' && typeof pl.lon === 'number' ? [pl.lon, pl.lat] : null, place: pl.name, year: y, kind: 'journey' }); });
      });
    });
    return { facts, now, living };
  }
  /* built when the people and their homes are read, and again when the globe (which says which regions it can place),
     the named journeys or the text of where the living live arrive */
  function buildLivedLayer(): void {
    if (!ready || !alive()) return;
    const r0 = livedFacts();
    if (!livedAsked) {
      livedAsked = true;
      const ask = r0.living.filter((id) => !r0.now.has(id));
      if (ask.length) timesApi.livedText(ask).then((t) => { livedText = t; if (Object.keys(t).length) buildLivedLayer(); }, () => { livedText = {}; });
    }
    /* with no globe, any country is somewhere for the list's sake (nothing is drawn) */
    const loc = G ? G.locate : null, r = buildLived(r0.facts, r0.now, loc ? (cc, rg) => loc(cc, rg) : () => [0, 0]);
    lived = r.places; livedBy = new Map(lived.map((p) => [p.key, p]));
    livingAll = r0.living.length; livingPlaced = r0.now.size; livedUnplaced = r.unplaced;
    if (G) G.setHomes(lived.map((p): GlobeHome => ({ key: p.key, at: p.at, name: livedName(p), now: p.now.length, past: p.past.length, exact: p.exact })));
    homesShow();
    legend();
    const box = $('tm-lived');
    if (box) box.innerHTML = livedHtml();
  }
  function homesShow(): void { if (G) G.homesShown(f.homes !== false, playing || scrubbing); }
  /* the year is being dragged: the backdrop is dimmed until it has rested for a moment */
  function scrub(): void {
    if (!scrubbing) { scrubbing = true; homesShow(); }
    clearTimeout(scrubTimer);
    scrubTimer = window.setTimeout(() => { scrubbing = false; if (alive()) homesShow(); }, 1100);
  }
  /* "Harwell, Ohio"; "Somewhere in Ohio", "Somewhere in Hesse, Germany", "Somewhere in Norway" (the state is never a bare "Washington") */
  function livedWhere(p: LivedPlace): string { const country = countryName(p.cc, names), region = p.rg ? regionName(p.cc, p.rg, names) : ''; return region ? (p.cc === 'US' ? region : region + ', ' + country) : country; }
  function livedName(p: LivedPlace): string {
    if (!p.exact) return 'Somewhere in ' + livedWhere(p);
    const town = p.place ? townOf(p.place, p.cc, p.rg) : '', where = p.cc ? livedWhere(p) : '';
    return town && where && town !== where && where.indexOf(town) !== 0 ? town + ', ' + where : town || where || 'A place on record';
  }
  /* the years of those who lived here before: " from 1850 to 1990", " in 1850", '' */
  function pastYears(p: LivedPlace): string {
    let a: number | null = null, b: number | null = null;
    p.past.forEach((x) => { if (x.from != null) a = a == null ? x.from : Math.min(a, x.from); if (x.to != null) b = b == null ? x.to : Math.max(b, x.to); });
    return a == null || b == null ? '' : a === b ? ' in ' + a : ' from ' + a + ' to ' + b;
  }
  function livedWords(p: LivedPlace): string {
    return [p.now.length ? plural(p.now.length, 'living relative', 'living relatives') + ' here now' : '', p.past.length ? plural(p.past.length, p.now.length ? 'other' : 'person', p.now.length ? 'others' : 'people') + ' lived here' + pastYears(p) : ''].filter(Boolean).join(' · ');
  }
  function nameLink(id: string): string { const q = st.P[id]; return q ? '<a href="#p-' + esc(id) + '">' + esc(q.name) + '</a>' : ''; }
  /* the card of a mark on the globe: the counts while pointed at, the names (as links) once it is opened */
  function homeTip(key: string, pinned: boolean): string {
    const p = livedBy.get(key);
    if (!p) return '';
    const show = tipAll === key ? Infinity : 6;
    const names = (ids: string[]): string => '<span class="tm-tipnames">' + ids.slice(0, show).map(nameLink).filter(Boolean).join(', ') + '</span>';
    const more = p.now.length > show || p.past.length > show;
    let h = '<b>' + esc(livedName(p)) + '</b>' + (p.exact ? '' : '<span>The record names no town here, so the mark stands in the middle of the ' + (p.rg ? (p.cc === 'US' ? 'state' : 'region') : 'country') + '</span>');
    if (p.now.length) h += '<span class="tm-tiph now">' + plural(p.now.length, 'living relative', 'living relatives') + ' here now</span>' + (pinned ? names(p.now) : '');
    if (p.past.length) h += '<span class="tm-tiph">' + plural(p.past.length, p.now.length ? 'other' : 'person', p.now.length ? 'others' : 'people') + ' lived here' + esc(pastYears(p)) + '</span>' + (pinned ? names(p.past.map((x) => x.id)) : '');
    if (pinned && more) h += '<button type="button" class="tm-tipall" data-allhere="' + esc(key) + '">Show all ' + (p.now.length + p.past.length) + ' names</button>';
    const sp = cur && !p.exact ? cur.spots.find((x) => 'r:' + x.key === key) : undefined;
    if (sp && cur) h += '<span>In ' + cur.year + ', by a dated home, a census or the birthplace: ' + plural(sp.n, 'person', 'people') + ' here</span>';
    if (!pinned) h += '<span class="hint">' + (phone() ? 'Tap' : 'Click') + ' for their names</span>';
    return h;
  }
  /* the legend under the globe: shown once there is a backdrop to explain (how many living relatives could not be placed is said in the list) */
  function legend(): void {
    const box = $('tm-legend');
    if (box) box.hidden = !G || !lived.length;
  }
  /* the same places as a list under the globe (and on their own when there is no globe) */
  function livedLine(p: LivedPlace): string {
    const n = p.now.length || p.past.length;
    return '<li><details class="tm-spot tm-lived-spot" data-lived="' + esc(p.key) + '"><summary><i class="tm-lmark ' + (p.now.length ? 'now' : 'past') + (p.exact ? '' : ' vague') + '" aria-hidden="true"></i>' +
      '<span class="tm-spot-n"><b>' + esc(livedName(p)) + '</b><small class="tm-basis">' + esc(livedWords(p)) + '</small></span><span class="tm-spot-c">' + n + '<span class="sr"> ' + (p.now.length ? (n === 1 ? 'living relative' : 'living relatives') : (n === 1 ? 'person' : 'people')) + '</span></span></summary><div class="tm-spot-b"></div></details></li>';
  }
  function livedPeople(p: LivedPlace, all: boolean): string {
    const cap = all ? Infinity : 40, chip = (id: string, sub: string): string => { const q = st.P[id]; return q ? u.chip(q, [sub, rel(id)].filter(Boolean).join(' · ')) : ''; };
    const yrs = (x: { from: number | null; to: number | null }): string => (x.from == null ? '' : x.to != null && x.to !== x.from ? x.from + '–' + x.to : String(x.from));
    return (G ? '<p><button type="button" class="btn quiet small" data-showhome="' + esc(p.key) + '">Show on the globe</button></p>' : '') +
      (p.now.length ? '<p class="tm-who">' + plural(p.now.length, 'living relative', 'living relatives') + ' here now</p><div class="tm-people">' + p.now.slice(0, cap).map((id) => chip(id, 'lives here now')).join('') + '</div>' : '') +
      (p.past.length ? '<p class="tm-who">' + plural(p.past.length, p.now.length ? 'other' : 'person', p.now.length ? 'others' : 'people') + ' lived here' + esc(pastYears(p)) + '</p><div class="tm-people">' + p.past.slice(0, cap).map((x) => chip(x.id, yrs(x) ? 'on record here ' + yrs(x) : '')).join('') + '</div>' : '') +
      (!all && (p.now.length > cap || p.past.length > cap) ? '<p><button type="button" class="linkish" data-livedall="' + esc(p.key) + '">Show all ' + (p.now.length + p.past.length) + '</button></p>' : '') +
      (p.exact ? '' : '<p class="note">The record names no town here, only the ' + (p.rg ? (p.cc === 'US' ? 'state' : 'region') : 'country') + '.</p>');
  }
  function livedHtml(): string {
    if (!lived.length) return '';
    const byName = (a: LivedPlace, b: LivedPlace): number => (livedName(a) < livedName(b) ? -1 : 1);
    const nowP = lived.filter((p) => p.now.length).sort((a, b) => b.now.length - a.now.length || byName(a, b)), pastP = lived.filter((p) => !p.now.length).sort((a, b) => b.past.length - a.past.length || byName(a, b));
    const off = livingAll - livingPlaced;
    return '<section class="tm-lived" aria-labelledby="tm-lived-h"><div class="section-h"><h2 id="tm-lived-h">Every place the family has lived</h2></div>' +
      '<p class="note">From the dated homes and censuses, the birthplaces (not those the record only guesses), and moves from one home to another. Where the record names only a state or a country, the place is that state or country.' + (hasGlobe ? ' The same places are marked on the globe: a gold house where living relatives are now, a ring where the family lived before.' : '') + '</p>' +
      '<h3 class="h3">Where living relatives are now <span class="tm-h3-n">' + plural(livingPlaced, 'person', 'people') + '</span></h3>' +
      (nowP.length ? '<ul class="tm-spots">' + nowP.map(livedLine).join('') + '</ul>' : '<p class="note">No living relative has a home on record yet.</p>') +
      (off ? '<p class="note">' + plural(off, 'living relative has', 'living relatives have') + ' no home on record and ' + (off === 1 ? 'is' : 'are') + ' not placed (a birthplace is not where somebody lives now).</p>' : '') +
      (pastP.length ? '<details class="tm-more tm-lived-past"><summary>Where the family lived before: ' + plural(pastP.length, 'place', 'places') + '</summary><ul class="tm-spots">' + pastP.map(livedLine).join('') + '</ul></details>' : '') +
      (livedUnplaced ? '<p class="note">' + plural(livedUnplaced, 'more record of a home names', 'more records of a home name') + ' no country, so ' + (livedUnplaced === 1 ? 'it is' : 'they are') + ' not on the map.</p>' : '') + '</section>';
  }

  /* ---------- the sheet (phones): the panel is a bar under the scrubber that is pulled up to fill the rest of
     the screen. It sits below the scrubber in the page, so it can never cover it; what it may fill is the
     room between the scrubber and the bottom of the screen (less the tab bar), which is made by moving the
     page up when there is too little. ---------- */
  function bottomBar(): number {
    const h = window.innerHeight, els = document.elementsFromPoint(window.innerWidth / 2, h - 2);
    for (const el of els) { if (panel.contains(el)) continue; const cs = getComputedStyle(el); if (cs.position === 'fixed' || cs.position === 'sticky') { const r = el.getBoundingClientRect(); if (r.bottom >= h - 1 && r.height < h / 3) return Math.round(h - r.top); } }
    return 0;
  }
  function fitSheet(): void {
    if (!hasGlobe || !phone()) { panel.style.removeProperty('--tm-room'); return; }
    const room = window.innerHeight - bottomBar() - time.getBoundingClientRect().bottom - 10;
    panel.style.setProperty('--tm-room', Math.max(0, Math.floor(room)) + 'px');
  }
  function sheet(on: boolean): void {
    if (open === on && grip.getAttribute('aria-expanded') === String(on)) { if (on) makeRoom(); return; }
    open = on;
    panel.classList.toggle('open', on); grip.setAttribute('aria-expanded', String(on));
    if (on) makeRoom();
    fitSheet();
  }
  /* pulled up with too little room under the scrubber: the page moves up until the sheet has about half the screen,
     but never so far that the scrubber leaves the top */
  function makeRoom(): void {
    if (!phone()) return;
    const h = window.innerHeight, r = time.getBoundingClientRect(), room = h - bottomBar() - r.bottom - 10, head = document.querySelector('.top');
    const topEdge = head && getComputedStyle(head).position === 'sticky' ? head.getBoundingClientRect().bottom : 0;
    const by = Math.min(h * 0.5 - room, r.top - topEdge - 6);
    if (by > 4) window.scrollBy({ top: by, behavior: u.reduced() ? 'auto' : 'smooth' });
  }
  /* a tap opens or closes it; so does pulling the bar up or down */
  let pull: { y: number; id: number } | null = null, pulled = false;
  grip.addEventListener('pointerdown', (e) => { pull = { y: e.clientY, id: e.pointerId }; pulled = false; });
  grip.addEventListener('pointermove', (e) => { if (!pull || pull.id !== e.pointerId || pulled) return; const dy = e.clientY - pull.y; if (Math.abs(dy) > 22) { pulled = true; sheet(dy < 0); } });
  grip.addEventListener('pointerup', () => { pull = null; });
  grip.addEventListener('pointercancel', () => { pull = null; });
  grip.addEventListener('click', () => { if (pulled) { pulled = false; return; } sheet(!open); if (open) body.focus({ preventScroll: true }); });

  /* ---------- the time axis: people alive per decade behind the scrubber, the centuries under it, the wars as bands ---------- */
  /* the years the axis shows for a year of the scrubber, and the axis drawn again when they change */
  function viewOf(y: number): [number, number] { if (!zoomed) return [lo, hi]; const c = Math.floor(y / 100) * 100; return [Math.max(lo, c), Math.min(hi, c + 99)]; }
  function syncView(y: number): void {
    const to = viewOf(y);
    if (to[0] === vlo && to[1] === vhi) return;
    vlo = to[0]; vhi = to[1];
    slider.min = String(vlo); slider.max = String(vhi);
    if (ready) axisParts(true);
  }
  function axisParts(quiet?: boolean): void {
    const t = tally(), svg = u.el('tm-hist'), per: number[] = [];
    sc = t.scales;
    for (let d = vlo; d <= vhi; d += 10) { let best = 0; for (let y = d; y < d + 10 && y <= vhi; y++) best = Math.max(best, t.alive[y - lo]); per.push(best); }
    const mx = per.reduce((a, x) => Math.max(a, x), 1);
    svg.setAttribute('viewBox', '0 0 ' + Math.max(1, vhi - vlo) + ' 100');
    svg.innerHTML = per.map((x, j) => { const h = x ? Math.max(6, 100 * Math.sqrt(x / mx)) : 0; return '<rect x="' + (j * 10 + 1) + '" y="' + (100 - h).toFixed(1) + '" width="' + Math.max(1, Math.min(8, vhi - vlo - j * 10 - 1)) + '" height="' + h.toFixed(1) + '"/>'; }).join('');
    /* centuries, or every 50 or 25 years when the span is short */
    const stepBy = vhi - vlo > 420 ? 100 : vhi - vlo > 160 ? 50 : 25;
    let ticks = '';
    for (let y = Math.ceil(vlo / stepBy) * stepBy; y <= vhi; y += stepBy) ticks += '<span style="--f:' + ((y - vlo) / Math.max(1, vhi - vlo)).toFixed(4) + '">' + y + '</span>';
    u.el('tm-ticks').innerHTML = ticks;
    const ws = wars().filter(isWar), sel = u.el('tm-warsel', HTMLSelectElement);
    /* the list of wars: every war at every width and zoom; under its century when the years run long enough to zoom */
    const opt = (w: War): string => '<option value="' + esc(w.id) + '">' + esc(w.label + (warYears(w) ? ', ' + warYears(w) : '') + ' (' + entriesOf(w).length + ')') + '</option>';
    const groups = new Map<number, War[]>();
    if (hi - lo > ZOOM_FROM) ws.forEach((w) => { const c = Math.floor(Math.max(w.from, lo) / 100) * 100, g = groups.get(c); if (g) g.push(w); else groups.set(c, [w]); });
    sel.innerHTML = '<option value="">Go to a war…</option>' + (groups.size ? Array.from(groups.keys()).sort((a, b) => a - b).map((c) => { const g = groups.get(c) || []; return '<optgroup label="' + c + 's · ' + plural(g.length, 'war', 'wars') + '">' + g.map(opt).join('') + '</optgroup>'; }).join('') : ws.map(opt).join(''));
    bands(quiet);
  }
  /* The wars as bands under the axis. Where there is room, each has its name beside it, stacked in lanes so that no
     name runs into another band (`lanes`). Otherwise (more than four such lanes, three on a phone) each war is a bar with a
     hit area wide enough for a finger, in lanes so that no two overlap, and the line under them names the one that
     is chosen, under the pointer or going on (`marks`). On the whole of a span long enough to zoom, where the names
     do not fit, the wars are too close to tell apart: each century that has any is one button that says how many
     and zooms in to it (`cents`). The list of wars is there in both of the last two, and always on a phone. */
  function bands(quiet?: boolean): void {
    const box = u.el('tm-bands'), all = wars().filter(isWar), pick = u.el('tm-warsel-l'), zoom = u.el('tm-zoom');
    if (!ready || !hasGlobe) return;
    if (!all.length) { box.hidden = true; pick.hidden = true; zoom.hidden = true; bandMode = 'none'; bandCaption(); return; }
    const endOf = (x: War & { from: number }): number => x.to || (x.to === null ? hi : x.from);
    const ws = all.filter((x) => x.from <= vhi && endOf(x) >= vlo), full = axis.clientWidth, touch = phone();
    const th = parseFloat(getComputedStyle(axis).getPropertyValue('--th')) || 24, w = full - th, px = (y: number): number => th / 2 + w * (y - vlo) / Math.max(1, vhi - vlo);
    const meter = document.createElement('canvas').getContext('2d');
    if (meter) meter.font = '500 12.5px ' + (getComputedStyle(axis).getPropertyValue('--ui') || 'sans-serif');
    const laid = ws.map((x) => {
      const a = px(clamp(x.from, vlo, vhi)), b = Math.max(a + 5, px(clamp(endOf(x) + 1, vlo, vhi))), tw = (meter ? meter.measureText(x.label).width : x.label.length * 7) + 10;
      const left = b + tw > full - 2 && a - tw >= 0;
      return { w: x, a, b, left, x0: left ? a - tw : a, x1: left ? b : b + tw, lane: 0 };
    }).sort((p, q) => p.x0 - q.x0);
    const stack = (gap: number): number => { const ends: number[] = []; laid.forEach((b) => { let i = 0; while (i < ends.length && ends[i] > b.x0 - gap) i++; b.lane = i; ends[i] = b.x1; }); return ends.length; };
    let rows = stack(8);
    lanes = rows <= (touch ? 2 : 4) && laid.every((b) => b.x1 <= full + 1 && b.x0 >= -1);
    let LH = lanes ? (touch ? 32 : 26) : touch ? 28 : 22;
    if (!lanes) {
      /* the hit area of a bar: the bar itself, widened about its middle to what a finger (or a pointer) can hit */
      const least = touch ? 32 : 24;
      laid.forEach((b) => { const mid = (b.a + b.b) / 2, half = Math.max(least, b.b - b.a) / 2, x0 = clamp(mid - half, 0, Math.max(0, full - 2 * half)); b.x0 = x0; b.x1 = x0 + 2 * half; });
      laid.sort((p, q) => p.x0 - q.x0);
      rows = stack(2);
      /* three lanes on a phone are a little lower, so that the globe and the first line of the sheet stay on the screen */
      if (touch && rows >= 3) LH = 24;
    }
    const canZoom = hi - lo > ZOOM_FROM;
    bandMode = lanes ? 'lanes' : zoomed || !canZoom ? 'marks' : 'cents';
    shownWars = laid.map((b) => b.w);
    /* on a phone the globe, the scrubber and the first line of the sheet share one screen: the centuries are in the
       list of wars there (it is grouped by them), and so is a war with no date */
    box.hidden = bandMode === 'cents' && touch;
    box.classList.toggle('lanes', lanes); box.classList.toggle('marks', bandMode === 'marks'); box.classList.toggle('cents', bandMode === 'cents');
    box.style.height = (bandMode === 'cents' ? LH : rows * LH) + 'px';
    /* the wars of each century (a war is counted in the century it began in), as one button under that century */
    const cents = new Map<number, number>();
    if (bandMode === 'cents') ws.forEach((x) => { const c = Math.floor(Math.max(x.from, vlo) / 100) * 100; cents.set(c, (cents.get(c) || 0) + 1); });
    box.innerHTML = bandMode === 'cents' ? Array.from(cents.keys()).sort((p, q) => p - q).map((c) => {
      const n = cents.get(c) || 0, a = px(Math.max(c, vlo)), b = px(Math.min(c + 100, vhi)), wide = b - a - 2;
      return '<button type="button" class="tm-cent" data-century="' + c + '" aria-label="' + plural(n, 'war', 'wars') + ' in the ' + c + 's: zoom in to see ' + (n === 1 ? 'it' : 'them') + '" title="' + plural(n, 'war', 'wars') + ' in the ' + c + 's" style="left:' + (a + 1).toFixed(1) + 'px;width:' + wide.toFixed(1) + 'px;height:' + LH + 'px">' +
        (wide >= 64 ? plural(n, 'war', 'wars') : String(n)) + '</button>';
    }).join('') : laid.map((b) => {
      const said = esc(b.w.label + ', ' + warYears(b.w)), cls = 'tm-band' + (b.w.span ? ' span' : '') + (b.left && lanes ? ' left' : '');
      if (bandMode === 'lanes') return '<button type="button" class="' + cls + '" data-war="' + esc(b.w.id) + '" aria-pressed="false" title="' + said + '" style="left:' + b.x0.toFixed(1) + 'px;top:' + b.lane * LH + 'px;height:' + (LH - 2) + 'px">' +
        '<i style="width:' + (b.b - b.a).toFixed(1) + 'px"></i><span>' + esc(b.w.label) + '</span><span class="sr">, ' + esc(warYears(b.w)) + '</span></button>';
      if (bandMode === 'marks') return '<button type="button" class="' + cls + '" data-war="' + esc(b.w.id) + '" aria-pressed="false" aria-label="' + said + '" title="' + said + '" style="left:' + b.x0.toFixed(1) + 'px;top:' + b.lane * LH + 'px;width:' + (b.x1 - b.x0).toFixed(1) + 'px;height:' + LH + 'px">' +
        '<i style="left:' + (b.a - b.x0).toFixed(1) + 'px;width:' + (b.b - b.a).toFixed(1) + 'px"></i></button>';
      return '';
    }).join('') +
      '';
    pick.hidden = false;
    /* zooming in is offered when the whole span is long enough for a war to be lost in it */
    zoom.hidden = !zoomed && !canZoom;
    if (cur && !quiet) head(cur); else bandCaption();
  }
  /* the line under the bands: which war (the one under the pointer or the focus, else the chosen one, else those going
     on in the year), or what the strip stands for; and what the zoom button would do now */
  function bandCaption(over?: War): void {
    const cap = $('tm-bandcap'), zoom = $('tm-zoom');
    if (!cap || !zoom) return;
    const say = (w: War): string => '<b>' + esc(w.label) + '</b> ' + esc(warYears(w));
    let html = '';
    if (bandMode === 'marks') {
      const chosen = over || (f.war ? shownWars.find((w) => w.id === f.war) : undefined), now = shownWars.filter((w) => inWar(w.id, year()));
      html = chosen ? say(chosen) : now.length ? now.map(say).join(' · ') : shownWars.length ? plural(shownWars.length, 'war', 'wars') + ' in these years: choose a bar to name it.' : 'No war on record in these years.';
    } else if (bandMode === 'cents' && !phone()) html = plural(shownWars.length, 'war', 'wars') + ' on record, counted by century here. Choose a century to see its wars, or pick one from the list.';
    cap.innerHTML = html; cap.hidden = !html;
    const c = Math.floor(year() / 100) * 100;
    zoom.textContent = zoomed ? 'Show all years' : phone() ? 'Zoom: ' + c + 's' : 'Zoom in to the ' + c + 's';
    zoom.setAttribute('aria-label', zoomed ? 'Show all years on the time axis' : 'Zoom the time axis in to the ' + c + 's');
    zoom.setAttribute('aria-pressed', String(zoomed));
  }

  /* ---------- the list by era ---------- */
  const eraCache = new Map<Era, { spots: Spot[]; unplaced: number; alive: number }>();
  /* everyone alive at some time in the era, each where they were when it began (or when they were born into it) */
  function eraSpots(e: Era): { spots: Spot[]; unplaced: number; alive: number } {
    const had = eraCache.get(e);
    if (had) return had;
    const rows: Array<[Life, Stay]> = [];
    lives.concat(nowOnly).forEach((l) => { if (l.born <= e.to && l.until >= e.from) rows.push([l, stayAt(l, Math.max(e.from, l.born))]); });
    const g = gather(rows, Math.round((e.from + e.to) / 2), names, then, locate()), out = { spots: g.spots, unplaced: g.unplaced, alive: rows.length };
    eraCache.set(e, out);
    return out;
  }
  function eraTitle(e: Era): string { return e.title || (e.from % 100 === 0 && e.to === e.from + 99 ? 'The ' + e.from + 's' : span(e.from, e.to, NOW)); }
  function eraList(): void {
    /* the journeys that set out in each era (by name, once the named list has arrived) */
    const setOut = (e: Era): JourneyBrief[] => named.filter((j) => { const y = journeyYear(j); return y !== null && y >= e.from && y <= e.to; });
    const ws = wars(), loose = ws.filter((w) => !dated(w)), shownEras = eras.map((e, i) => ({ e, i, g: eraSpots(e), mv: setOut(e) })).filter((x) => x.g.alive || x.e.wars.length || x.mv.length);
    const none = !shownEras.length && !loose.length;
    let leads = 0;
    if (S) S.entries.forEach((e) => { if (isLead(e)) leads++; });
    list.innerHTML = '<div id="tm-lived">' + livedHtml() + '</div><div class="section-h tm-list-h"><h2>' + (hasGlobe ? 'The same, era by era' : 'Era by era') + '</h2>' + (hasGlobe ? '' : '<span class="note">The globe is not available here, so this list is the whole page.</span>') + '</div>' +
      (none ? '<p class="note">' + (lives.length ? 'Nothing to list yet.' : 'Nobody in this family’s record has a birth year yet, so there is nothing to put in time.') + '</p>' : '') +
      (!hasGlobe && ws.some(isWar) ? '<div class="tm-jump" role="group" aria-label="Go to a war">' + ws.filter(isWar).map((w) => '<button type="button" class="btn quiet small" data-war="' + esc(w.id) + '">' + esc(w.label) + ' <b>' + entriesOf(w).length + '</b></button>').join('') + '</div>' : '') +
      shownEras.map(({ e, i, g, mv }) => {
        const max = g.spots.reduce((a, s) => Math.max(a, s.n), 1), evs = touching(e.from, e.to, g.spots), title = eraTitle(e), years = span(e.from, e.to, NOW);
        return '<section class="tm-era" id="tm-era-' + e.from + '" data-from="' + e.from + '" data-to="' + e.to + '" aria-labelledby="tm-era-h-' + e.from + '"><header class="tm-era-h"><h3 id="tm-era-h-' + e.from + '">' + esc(title) + '</h3>' + (title !== years ? '<p class="tm-era-y">' + esc(years) + '</p>' : '') +
          (hasGlobe ? '<button type="button" class="btn quiet small" data-goyear="' + e.from + '">Show ' + e.from + ' on the globe</button>' : '') + '</header><div class="tm-era-b">' +
          (g.alive ? '<div class="tm-era-c"><h4 class="h3">Where they were</h4><p class="note">' + plural(g.alive, 'person', 'people') + ' alive in these years, each where a dated home or a census placed them as the years began (or at their birth), else where they were born.</p><ul class="tm-spots">' + g.spots.map((s) => spotLine(s, max, String(i), false)).join('') + '</ul>' +
            (g.unplaced ? '<p class="note">' + plural(g.unplaced, 'more person has', 'more people have') + ' no place the map knows.</p>' : '') + '</div>' : '') +
          (mv.length ? '<div class="tm-era-c"><h4 class="h3">On the move <span class="tm-h3-n">' + plural(mv.length, 'journey', 'journeys') + '</span></h4><ul class="tm-moves">' + mv.slice(0, 5).map(moveItem).join('') + '</ul>' +
            (mv.length > 5 ? '<details class="tm-more"><summary>' + plural(mv.length - 5, 'more journey', 'more journeys') + '</summary><ul class="tm-moves">' + mv.slice(5).map(moveItem).join('') + '</ul></details>' : '') + '</div>' : '') +
          (evs.length ? '<div class="tm-era-c"><h4 class="h3">What was happening</h4>' + eventList(evs, 3) + '</div>' : '') +
          (e.wars.some(isWar) ? '<div class="tm-era-c tm-era-w"><h4 class="h3">In uniform</h4>' + e.wars.filter(isWar).map((w) => warBlock(w, { id: 'tm-war-' + w.id, level: 5, named: e.wars.length === 1 && title === w.label })).join('') + '</div>' : '') +
          (e.wars.some((w) => !isWar(w)) ? '<div class="tm-era-c tm-era-w"><h4 class="h3">Other service</h4>' + e.wars.filter((w) => !isWar(w)).map((w) => warBlock(w, { id: 'tm-war-' + w.id, level: 5 })).join('') + '</div>' : '') + '</div></section>';
      }).join('') +
      (loose.length ? '<section class="tm-era" aria-labelledby="tm-era-h-loose"><header class="tm-era-h"><h3 id="tm-era-h-loose">Service with no dates yet</h3></header><div class="tm-era-b"><div class="tm-era-c tm-era-w">' + loose.map((w) => warBlock(w, { id: 'tm-war-' + w.id, level: 4 })).join('') + '</div></div></section>' : '') +
      (S ? '<section class="tm-svc-all" aria-label="About the service records"><p class="note">' + plural(S.entries.length, 'service record', 'service records') + ' for ' + plural(S.people, 'person', 'people') + ' in all. Each carries a grade: how sure it is that the man in the military record is the man in this family.' +
        (S.checked ? ' A further ' + plural(S.checked, 'man', 'men') + ' of military age ' + (S.checked === 1 ? 'was' : 'were') + ' looked for and no service was found.' : '') + '</p>' +
        (leads ? '<p><label class="ck" for="tm-leads"><input type="checkbox" id="tm-leads"' + (st.showLeads ? ' checked' : '') + '> Show unproven leads (' + leads + ')</label></p>' : '') + serviceExtras(S) + '</section>' : svcError ? '<p class="field-err">The service records could not be opened: ' + esc(svcError) + '</p>' : '') +
      (undated ? '<p class="note tm-foot">' + plural(undated, 'person in this family has', 'people in this family have') + ' no birth year on record and cannot be placed in time' +
        (nowOnly.length ? '; the ' + nowOnly.length + ' of them marked living are counted in ' + NOW + ' only' : '') + '.</p>' : '') +
      (namedState === 'ok' && named.length ? '<p class="note tm-foot tm-nodate"><a href="#journeys">All ' + named.length + ' journeys</a>' + (noDate ? ' · <a href="#journeys">' + plural(noDate, 'journey', 'journeys') + ' with no date</a>, which are not on the time axis' : '') + '</p>' : '');
    const box = $('tm-leads', HTMLInputElement);
    if (box) box.addEventListener('change', () => { showLeads(box.checked); const again = $('tm-leads'); if (again) again.focus({ preventScroll: true }); });
  }
  /* unproven leads shown or not (the viewer's choice, kept): the wars are drawn again where they stand */
  function showLeads(on: boolean): void { keepLeads(on); eraList(); if (cur) { head(cur); words(cur); } }

  /* ---------- start: the people first, the globe when its geometry and its code arrive ---------- */
  function noGlobe(): void {
    if (!alive()) return;
    hasGlobe = false; card.hidden = true; pause();
    if (ready) { moments.clear(); eraCache.clear(); eraList(); update(true); arrive(); }
  }
  /* the old In uniform address lands on the wars */
  let arrived = false;
  function arrive(): void {
    if (arrived || !toWars || !ready) return;
    const first = wars().filter(isWar)[0] || wars()[0];
    if (!first) { arrived = true; st.tmGo = null; return; }
    if (hasGlobe && !G) return; /* wait for the globe (or for word that there is none) */
    arrived = true; st.tmGo = null;
    pickWar(first.id);
  }
  Promise.all([
    store.service().then(null, (e: unknown) => { svcError = message(e) || 'Something went wrong.'; return null; }),
    timesApi.history().then(null, (): HistoricalEvent[] => []),
    timesApi.residences().then(null, (): Residences => { homesFailed = true; return {}; }),
    placeNames(),
    timesApi.conflicts().then(null, (): Conflict[] => []),
  ]).then((r) => {
    if (!alive()) return;
    S = r[0]; H = r[1].map((e) => ({ ...e })); homes = r[2]; names = r[3]; CF = r[4];
    /* The read-only build's timeline does not say which of its events a war of the service records is: the
       record of wars does (each war there names its event), so that war is told once, with its band. */
    wars().forEach((w) => {
      if (H.some((e) => e.war === w.id)) return;
      const c = conflictFor(w), ev = c && c.event ? H.find((e) => e.id === c.event && !e.war) : undefined;
      if (ev) ev.war = w.id;
    });
    SRC = {}; (S ? S.sources || [] : []).forEach((s) => { SRC[s.n] = s; });
    const mine = fam();
    lives = []; nowOnly = []; undated = 0;
    st.index.forEach((p) => {
      if (mine && !mine.has(p.id)) return;
      const l = lifeOf(p, homes[p.id], NOW);
      if (l) lives.push(l);
      else if (!unproven(p) && bornYear(p) == null) {
        undated++;
        if (p.living || p.minor) nowOnly.push(livingNow(p, homes[p.id], NOW));
      }
    });
    hasDated = lives.concat(nowOnly).some((l) => l.stays.length > 1);
    then = thenNames(st.index, bornYear);
    /* the years run from the earliest birth placed, or the earliest war, to now */
    let first = lives.reduce((a, l) => Math.min(a, l.born), NOW - 100);
    wars().forEach((w) => { if (dated(w) && entriesOf(w).length) first = Math.min(first, w.from); });
    lo = Math.min(Math.floor(Math.max(1000, first) / 10) * 10, hi - 50);
    vlo = lo; vhi = hi; slider.min = String(lo); slider.max = String(hi);
    f.year = f.year == null ? hi : clamp(f.year, lo, hi);
    if (f.war && !warOf(f.war)) f.war = null;
    eras = cutEras(lo, hi, wars());
    ready = true;
    axisParts();
    buildLivedLayer();
    eraList();
    update(true);
    arrive();
  }, (e: unknown) => { if (alive()) list.innerHTML = '<p class="field-err">This page could not be put together: ' + esc(message(e) || 'something went wrong') + '</p>'; });

  /* The journeys do not hold the page up. The nameless series by decade first (small: Play can start from it), then
     the named list, which takes over: it knows the stops, the years a journey lasted and who travelled, so it can be
     kept to the starting person's family, which the nameless series cannot. */
  function redrawMoves(): void { arcCache.clear(); if (ready && cur) { if (namedState === 'ok') buildLivedLayer(); globe(cur); words(cur); if (namedState === 'ok') eraList(); head(cur); } }
  journeysApi.arcs().then((a) => { if (!alive() || namedState === 'ok') return; moves = movesOfRows(a); noDate = a.undated; redrawMoves(); }, () => { /* the named list may still come */ });
  journeysApi.list().then((all) => {
    if (!alive()) return;
    const mine = fam();
    named = mine ? all.filter((j) => j.people.some((id) => mine.has(id))) : all;
    noDate = named.filter((j) => journeyYear(j) === null).length;
    moves = movesOf(named); namedState = 'ok';
    redrawMoves();
  }, () => { if (!alive()) return; namedState = 'failed'; if (cur) words(cur); });

  if (FH.geo) Promise.all([geometry('countries-110m.json'), geometry('states-10m.json')]).then((r) => {
    if (!alive()) return;
    const world = r[0], lib = globeModule();
    if (!world || !world.objects.countries || !lib) { noGlobe(); return; }
    let g: Globe;
    try {
      g = lib.create({
        stage: u.el('tm-stage'), canvas: u.el('tm-canvas', HTMLCanvasElement), tip: u.el('tm-tip'), world, states: r[1], anchors: ANCHOR, reduced: u.reduced,
        ccOf, stateOf, label: tipHtml, onPick: picked, onHome: () => { centre(true); }, tapPicks: true,
        pickable: (t) => t.type === 'marker' || t.type === 'site',
      });
    } catch { G = null; noGlobe(); return; }
    G = g; follow = lib.follower();
    A.globe = g;
    /* for tests: asked with a `fh:view` event, the stage writes where the globe is looking, and where its markers are, on itself (data-view) */
    u.el('tm-stage').addEventListener('fh:view', (e) => {
      const w = g.view(), t = e.currentTarget, spots: Record<string, { x: number; y: number; r: number } | null> = {};
      if (cur) cur.spots.forEach((s) => { spots[s.key] = g.spot(s.key); });
      if (t instanceof HTMLElement) t.dataset.view = JSON.stringify({ year: cur ? cur.year : null, centre: w.centre, zoom: w.zoom, moving: w.moving, held: w.held, spots, arcs: g.arcs(), target: follow ? follow.target() : null, basis: cur ? { home: cur.home, census: cur.census, born: cur.alive - cur.unplaced - cur.home - cur.census } : null,
        tilt: w.tilt, tiltMax: w.tiltMax, rotate: w.rotate, lived: { shown: f.homes !== false, places: lived.length, now: lived.filter((p) => p.now.length).length, livingAll, livingPlaced, spots: lived.map((p) => ({ key: p.key, now: p.now.length, past: p.past.length, exact: p.exact, spot: g.homeSpot(p.key) })) } });
    });
    u.el('tm-wait').hidden = true; card.classList.add('ready');
    /* which regions have a marker of their own is the globe's to say: count again */
    moments.clear(); arcCache.clear(); eraCache.clear(); sc = null;
    if (ready) { bands(); buildLivedLayer(); eraList(); update(true); arrive(); }
  }, noGlobe);
  if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(() => { if (alive()) bands(); else ro.disconnect(); }); ro.observe(axis); }
  u.title('Places and times');
};

addRoute({ match: 'times', view: (n) => { v.times(n); }, nav: 'times', static: true });
/* the old addresses: Places (which had no deeper links than itself), and In uniform, which lands on the wars */
addRoute({ match: 'places', view: () => { location.replace('#times'); }, nav: 'times', static: true });
addRoute({ match: 'service', view: () => { st.tmGo = 'wars'; location.replace('#times'); }, nav: 'times', static: true });
