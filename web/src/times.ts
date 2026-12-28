/* "Places and times" (#times): where the family's people were living in any one year, what was going on
   around them, and who was in uniform. One page in place of Places and In uniform.

   - One control: the year (a scrubber with Play, a step either way, and the wars as bands to jump to).
   - The family follows the starting person (start.ts): that person, their direct ancestors, everyone who
     descends from one of them, and the husbands and wives of all of those. Unproven people (leads, rejected
     claims, anyone reached only through a possible parent) are not placed, as on the old map.
   - Who is alive in a year, and where, are the rules at the head of family-time.ts (the API's own, core/times.ts, so
     that both modes and the API agree), said honestly in three different words:
       "living here"   a home on record that carries a year;
       "counted here in the 1850 census"   a census return of that year, or the nearest one before it, lists them
                       here; the year of the census is always said, since nothing is known of the years after it;
       "born here"     no dated home or census at or before that year: the birthplace stands in.
     A lifespan that is assumed is marked too ("alive then, as far as the record shows").
   - Nobody is loaded for the page as a whole. It asks once for the numbers of every year, without a name
     (family-api.ts `places`; family-table.ts reads any year out of them), for the journeys' lines and words, for the
     shared timeline and for the service records: scrubbing and playing never ask the server, and people move
     between places while the year moves. The names of one place are asked for when it is opened, 40 at a time,
     and when the year comes to rest with a place open.
   - Journeys are drawn as arcs at their year (globe.ts draws them: grown from the origin in a second, kept
     while the year is within the journey's span or its decade, faded after). Never more than a readable
     number at once: the strongest first (most travellers), the rest counted in the panel, which lists the
     decade's journeys by name.
   - A war that is chosen shows its battles and sites as small marks on the globe (general history: the
     record of wars, data/conflicts.json in the read-only build), each with its name, date and the side the
     family's people were on when the service records say.
   - Under the globe, the timeline by era (timeline.ts); it is the whole page when the map geometry
     (web/geo/*.json) or the globe's code (a chunk of its own) is not there.
   - How the globe follows the family is the rule written at the end of globe.ts (`follower`).
   - Behind the year, always (unless switched off): every place the family is known to have lived, at any time,
     in two kinds of mark (places-lived.ts says what counts): a gold house where living relatives are now, a
     hollow green ring where the family lived before; dashed when the record names only the state or the
     country. A mark opens a small card with the names, which are asked for then. While the year is being scrubbed
     or played the backdrop is dimmed, so the year's own markers stand out. */
import './ui.ts';
import './start.ts';
import { A, FH, addRoute, st, u, v } from './core.ts';
import { nav } from './nav.ts';
import { store } from './store.ts';
import { timesApi } from './times-api.ts';
import type { Battle, Conflict, HistoricalEvent } from './times-api.ts';
import { HERE_PAGE, familyApi } from './family-api.ts';
import type { FamilyJourney, HerePage } from './family-api.ts';
import { LIVED_FIRST } from './family-time.ts';
import type { PersonHere, PersonLived } from './family-time.ts';
import { familyTable } from './family-table.ts';
import type { FamilyTable, Group } from './family-table.ts';
import { journeyHow, journeyRoute, journeyWhen, journeyYear, placeAt } from './journey.ts';
import type { JourneyPlace } from './journey.ts';
import { ANCHOR, ccOf, countryName, geometry, globeModule, regionName, stateOf, townOf } from './places.ts';
import type { PlaceNames } from './places.ts';
import { bySide, isLead, keepLeads, serviceYears, warYears } from './service.ts';
import type { Follower, FollowPlace, FollowView, Globe, GlobeArc, GlobeHome, GlobeMarker, GlobeSite, GlobeTarget, GlobeTint, LonLat } from './globe.ts';
import type { ServiceEntry, ServiceView, War } from './types.ts';
import { sidesCard, timeline } from './timeline.ts';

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

/* the width up to which the page is a phone's: the panel is then a sheet under the scrubber */
const PHONE = 700;
/* journeys on the globe: the most lines drawn at once (fewer on a phone's small globe, and fewer while playing, when a
   decade's lines follow the last decade's within a second or two) */
const ARCS = 10, ARCS_PHONE = 6, ARCS_PLAY = 8, ARCS_PLAY_PHONE = 5;

/* how many people the census of one year places somewhere */
type CensusCount = [year: number, people: number];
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
  /** the places on record it stands for (`US/OH`): what its people are asked for by */
  codes: string[];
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
interface Scales { c: number; s: number; m: number }
/* a journey to draw */
interface Move {
  /** the years it is under way */
  from: number;
  to: number;
  a: JourneyPlace | null;
  b: JourneyPlace | null;
  via: JourneyPlace[];
  /** travellers */
  n: number;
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
/* one mark of the backdrop: a place the family has lived, with how many living relatives are there now, how many others
   lived there, and the years on record of those */
interface LivedMark { key: string; at: LonLat; exact: boolean; cc: string; rg: string; place: string; now: number; past: number; from: number | null; to: number | null }
/* the people of a place as far as they have been read */
interface Held<T> { rows: T[]; total: number; state: 'wait' | 'ok' | 'failed' }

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

/* ---------- the people of a year, by place ---------- */
/* the people of a year gathered into places: one spot for each region that can be put on the map (every region, when
   there is no map), and one more for the rest of each country */
function gather(rows: Group[], year: number, names: PlaceNames, then: FamilyTable['then'], locate: Locate | null): { spots: Spot[]; unplaced: number } {
  const by: Record<string, Spot> = {}, coded: Record<string, number> = {}, said: Record<string, Record<string, number>> = {};
  let unplaced = 0;
  rows.forEach((g) => {
    if (!g.cc) { unplaced += g.n; return; }
    const own = !!g.rg && (!locate || !!locate(g.cc, g.rg)), key = g.cc + '/' + (own ? g.rg : ''), code = g.cc + '/' + g.rg;
    if (g.rg) coded[g.cc] = 1;
    let spot = by[key];
    if (!spot) {
      const country = countryName(g.cc, names), region = own ? regionName(g.cc, g.rg, names) : '';
      spot = by[key] = { key, cc: g.cc, rg: own ? g.rg : '', at: locate ? locate(g.cc, own ? g.rg : '') : null, n: 0, guess: 0, name: region || country, label: region ? (g.cc === 'US' ? region : region + ', ' + country) : country, then: '', vague: '', home: 0, census: 0, censuses: [], assumed: 0, codes: [] };
    }
    spot.n += g.n;
    if (spot.codes.indexOf(code) < 0) spot.codes.push(code);
    if (g.basis === 'home') spot.home += g.n;
    if (g.basis === 'census') { spot.census += g.n; countCensus(spot.censuses, g.census, g.n); }
    if (g.assumed) spot.assumed += g.n;
    if (g.guess) spot.guess += g.n;
    const t = then(g.cc, g.rg, year);
    if (t) { const o = said[key] || (said[key] = {}); o[t] = (o[t] || 0) + g.n; }
  });
  const spots = Object.keys(by).map((k) => by[k]);
  spots.forEach((s) => {
    const o = said[s.key] || {}, best = Object.keys(o).sort((a, b) => o[b] - o[a] || (a < b ? -1 : 1))[0] || '', plain = best.replace(/\s*\([^)]*\)/g, '').trim();
    if (best && plain !== s.name && plain !== countryName(s.cc, names)) s.then = best;
    /* "(region not known)" only when that is all this spot holds while the country's other regions have spots of their own */
    if (!s.rg && !coded[s.cc] && spots.some((x) => x.cc === s.cc && x.rg)) s.vague = (s.cc === 'US' ? 'state' : 'region') + ' not known';
    s.censuses.sort((a, b) => a[0] - b[0]);
  });
  spots.sort((a, b) => b.n - a.n || (a.key < b.key ? -1 : 1));
  return { spots, unplaced };
}

/* ---------- the wars ---------- */
function dated(w: War): w is War & { from: number } { return typeof w.from === 'number' && w.from > 0; }
/* A war: one conflict, with its years. The record also files service under two things that are not wars: a long
   stretch of militia or peacetime service (`span`) and service whose war is not identified (no years). Those have
   no band and are not in the list of wars; their men are told under "Other service" in the years they served. */
function isWar(w: War): w is War & { from: number } { return dated(w) && !w.span; }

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
  /* the present year: the browser's until the family's numbers say which year they were counted to */
  let NOW = new Date().getFullYear();
  const $ = u.$;
  const f: TimesState = st.tmf = { year: null, place: null, war: null, ...st.tmf };
  /* kept until it has been acted on: the page may be drawn again before its data arrives */
  const toWars = st.tmGo === 'wars';
  const start = A.start(), whose = start ? (A.startIsMe() ? 'your' : A.firstName(start) + '’s') : 'the';

  u.show('<div class="wrap tm"><div class="tm-top">' + A.startSwitcher() +
    '<div class="page-h"><h1>Places and times</h1><p>Where ' + esc(whose) + ' family was, year by year, and what was happening around them. Each person is shown where a dated home or a census return places them by that year; with neither, where they were born.</p></div></div>' +
    '<section class="tm-card' + (FH.geo ? '' : ' no-globe') + '" id="tm-card" aria-label="The family, year by year"' + (FH.geo ? '' : ' hidden') + '>' +
    '<div class="tm-globe"><div class="globe-stage tm-stage" id="tm-stage" tabindex="0" role="group" aria-label="Globe" aria-describedby="tm-keys">' +
    '<canvas id="tm-canvas" role="img" aria-label="A globe showing where the family was, year by year. The same places are listed beside it."></canvas><div class="globe-tip" id="tm-tip" hidden></div><div class="globe-wait" id="tm-wait">' + u.waitHtml('Drawing the globe…') + '</div>' +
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
    '<div class="tm-panel-b" id="tm-panel-b" tabindex="-1"></div></aside></section>' +
    '<p class="sr" role="status" id="tm-status"></p>' +
    '<div id="tm-list"></div></div>');
  const root = u.main.firstElementChild;
  if (!(root instanceof HTMLElement)) throw new TypeError('the Places and times page is not on the page');
  A.bindStartSwitcher(root);
  const card = u.el('tm-card'), slider = u.el('tm-range', HTMLInputElement), panel = u.el('tm-panel'), body = u.el('tm-panel-b'), time = u.el('tm-time'), grip = u.el('tm-grip'), list = u.el('tm-list'), axis = u.el('tm-axis');

  /* the family's numbers in every year (null until they are here), and the only people who can have stood against a close
     relative in a war (null: everyone is held) */
  let T: FamilyTable | null = null, placedN = 0, firstBirth: number | null = null, kin: ReadonlySet<string> | null = null;
  let names: PlaceNames = {}, H: HistoricalEvent[] = [], S: ServiceView | null = null;
  /* whether anyone in the family has a dated home or a census on record */
  let hasDated = false;
  let lo = 1800, G: Globe | null = null, cur: Moment | null = null, sc: Scales | null = null, follow: Follower | null = null, hasGlobe = !!FH.geo;
  let hi = NOW;
  /* The years the axis shows: all of them, or (zoomed in) the century the scrubber is in, so that a war of a few
     years is wide enough to see and to choose on an axis that would otherwise run a thousand years. How the wars
     are drawn on it: `lanes` with their names beside them; `marks` as bars a finger can hit, in lanes, with the
     name of the chosen one under them; `cents` when even those would not fit: one button for each century, which
     says how many wars it has and zooms in to it. */
  let zoomed = false, vlo = 1800, vhi = hi, bandMode: 'lanes' | 'marks' | 'cents' | 'none' = 'none', shownWars: War[] = [];
  let ready = false, dead = false, playing = false, yf = 0, praf = 0, plast = 0, ptimer = 0, drawTimer = 0, sayTimer = 0, restTimer = 0, undated = 0, svcError = '', open = false, lanes = false;
  const moments = new Map<number, Moment>();
  /* the journeys: what is drawn (moves), the list for the panel (named; null when it could not be read), how many have no
     year, and what the globe is drawing now; the wars of the record of wars, and the battles of the one chosen */
  let moves: Move[] = [], named: FamilyJourney[] | null = [], noDate = 0, drawn: Drawn = { arcs: [], more: 0, unplaced: 0, still: 0 };
  let CF: Conflict[] = [], fights: Battle[] = [], fightsOf = '';
  const arcCache = new Map<string, Drawn>(), NO_ARCS: Drawn = { arcs: [], more: 0, unplaced: 0, still: 0 };
  /* every place the family has lived (places-lived.ts): the marks, by key; how many living relatives there are and how many
     could be placed; the names read of each mark; the mark whose card shows more than its first names; whether the year is
     being scrubbed (the backdrop is dimmed meanwhile) */
  let lived: LivedMark[] = [], livedBy = new Map<string, LivedMark>(), livingAll = 0, livingPlaced = 0, tipAll = '', scrubbing = false, scrubTimer = 0;
  const livedHeld = new Map<string, Held<PersonLived>>();
  /* the people of the places opened, by the year and the place; the last list shown of the place that is open, which
     stands (dimmed) while the year moves on; and the wait before that place is asked about again */
  const hereHeld = new Map<string, Held<PersonHere>>();
  let lastHere: { place: string; rows: PersonHere[] } | null = null, hereTimer = 0;

  function alive(): boolean { return !dead && A.current(seq) && !!$('tm-list'); }
  function phone(): boolean { return window.innerWidth <= PHONE; }
  function year(): number { return f.year == null ? hi : f.year; }
  function locate(): Locate | null { return G ? G.locate : null; }
  function rel(id: string): string { return A.rel(id, { short: true }); }

  /* ---------- the family in a year ---------- */
  function at(y: number): Moment {
    const had = moments.get(y);
    if (had) return had;
    const rows = T ? (y >= hi ? T.at(y).concat(T.present) : T.at(y)) : [];
    const m = moment(y, rows);
    if (moments.size > 400) moments.clear();
    moments.set(y, m);
    return m;
  }
  function moment(y: number, rows: Group[]): Moment {
    const g = gather(rows, y, names, (cc, rg, at) => (T ? T.then(cc, rg, at) : ''), locate());
    const m: Moment = { year: y, alive: rows.reduce((t, r) => t + r.n, 0), unplaced: g.unplaced, undated: y >= hi && T ? T.present.reduce((t, r) => t + r.n, 0) : 0, home: 0, census: 0, assumed: 0, spots: g.spots, cc: {}, us: {} };
    rows.forEach((r) => {
      if (r.assumed) m.assumed += r.n;
      if (!r.cc) return;
      if (r.basis === 'home') m.home += r.n; else if (r.basis === 'census') m.census += r.n;
      const guess = r.guess ? r.n : 0, c = m.cc[r.cc] || (m.cc[r.cc] = { n: 0, guess: 0 });
      c.n += r.n; c.guess += guess;
      if (r.cc === 'US' && r.rg) { const x = m.us[r.rg] || (m.us[r.rg] = { n: 0, guess: 0 }); x.n += r.n; x.guess += guess; }
    });
    return m;
  }
  /* how many people were alive in each year, and the most a country, a US state and a marker ever hold, so
     tints and dots keep one scale while the year moves */
  function tally(): { alive: Int32Array; scales: Scales } {
    const n = hi - lo + 2, total = new Int32Array(n), by: Record<string, Int32Array> = {}, loc = locate();
    const add = (k: string, i: number, step: number): void => { const d = by[k] || (by[k] = new Int32Array(n)); d[i] += step; };
    if (T) T.changes.forEach(({ g, by: list }) => {
      const mark = 'm' + g.cc + '/' + (g.rg && (!loc || loc(g.cc, g.rg)) ? g.rg : '');
      for (let j = 0; j < list.length; j += 2) {
        const i = clamp(list[j] - lo, 0, n - 1), step = list[j + 1];
        total[i] += step;
        if (!g.cc) continue;
        add('c' + g.cc, i, step); add(mark, i, step);
        if (g.cc === 'US' && g.rg) add('s' + g.rg, i, step);
      }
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
  function onHash(): void { if (nav.route() !== 'times' && leave) leave(); }
  const offHash = nav.onChange(onHash);
  function onSize(): void { fitSheet(); bands(); }
  window.addEventListener('resize', onSize);
  let fitRaf = 0;
  function onScroll(): void { if (!fitRaf) fitRaf = requestAnimationFrame(() => { fitRaf = 0; if (alive()) fitSheet(); }); }
  window.addEventListener('scroll', onScroll, { passive: true });
  leave = () => {
    dead = true; stop(); clearTimeout(drawTimer); clearTimeout(sayTimer); clearTimeout(restTimer); clearTimeout(scrubTimer); clearTimeout(hereTimer);
    document.removeEventListener('visibilitychange', onHidden); offHash();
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
  /* a card on the globe that lists only some of its names: the rest of them, a page at a time */
  u.el('tm-tip').addEventListener('click', (e) => {
    const b = u.hit(e, '[data-allhere]'), key = b ? b.dataset.allhere || '' : '', h = livedHeld.get(key);
    if (!b || !G) return;
    e.stopPropagation();
    if (h && (tipAll === key || h.state === 'failed')) askLived(key);
    tipAll = key; G.retip();
  });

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
    tl.year(y);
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
  function movesOf(list: FamilyJourney[]): Move[] {
    const out: Move[] = [];
    list.forEach((j) => { const a = journeyYear(j); if (a !== null) out.push({ from: a, to: Math.max(a, j.arrive.year != null ? j.arrive.year : a), a: j.from, b: j.to, via: j.via, n: Math.max(1, j.n), lead: j.grade === 'lead' }); });
    return out;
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
      if (!a || !b) { unplaced++; return; }
      const pts: LonLat[] = [a.at], add = (p: LonLat): void => { const last = pts[pts.length - 1]; if (Math.abs(last[0] - p[0]) > 0.05 || Math.abs(last[1] - p[1]) > 0.05) pts.push(p); };
      /* through a stop only where the record has that stop's own coordinates: one that could only be put at the middle
         of its region or country would bend the line through places nobody is known to have passed */
      mv.via.forEach((p) => { const w = placeAt(p, loc); if (w && w.exact) add(w.at); });
      add(b.at);
      if (pts.length < 2) { still++; return; }
      const k = pts.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join('>'), line = lines.get(k);
      if (line) { line.n += mv.n; line.journeys++; line.lead = line.lead && mv.lead; } else lines.set(k, { key: k, points: pts, n: mv.n, journeys: 1, lead: mv.lead });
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
  function onTheMove(y: number): FamilyJourney[] {
    return (named || []).filter((j) => { const a = journeyYear(j); return a !== null && touches(y, a, Math.max(a, j.arrive.year != null ? j.arrive.year : a)); });
  }
  function moveItem(j: FamilyJourney): string {
    const who = j.who && j.n > 1 ? j.who + ' and ' + plural(j.n - 1, 'other', 'others') : j.who, how = journeyHow(j);
    return '<li><a class="tm-move" href="#journey-' + esc(encodeURIComponent(j.id)) + '"><span class="tm-move-y">' + esc(journeyWhen(j)) + '</span><span class="tm-move-t"><b>' + esc(who || j.title) + '</b>' +
      '<span>' + esc(journeyRoute(j, true)) + (how ? ' · ' + esc(how) : '') + '</span></span></a></li>';
  }
  function movesHtml(y: number): string {
    const quiet = noDate ? '<p class="note tm-nodate"><a href="#journeys">' + plural(noDate, 'journey', 'journeys') + ' with no date</a></p>' : '';
    const head = '<section aria-labelledby="tm-mv-h"><h3 class="h3" id="tm-mv-h">On the move this decade <span class="tm-h3-n">the ' + decade(y) + 's</span></h3>';
    if (!named) return '<section aria-label="Journeys"><p class="note">The journeys could not be read just now. <a href="#journeys">All journeys</a></p></section>';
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
  function placedBy(x: PersonHere): string {
    const town = x.town ? ', ' + x.town : '';
    return x.basis === 'home' ? 'home on record ' + (x.end != null ? x.year + '–' + x.end : 'from ' + x.year) + town : x.basis === 'census' ? 'counted in the ' + x.year + ' census' + town : '';
  }
  function person(x: PersonHere): string { const p = st.P[x.id]; return p ? u.chip(p, [u.when(p), rel(x.id), placedBy(x), x.assumed ? 'no death on record' : ''].filter(Boolean).join(' · ')) : ''; }
  /* "3 living here · 5 counted here in the 1850 census · 12 born here": living here only for a dated home, counted here
     for a census (with its year), born here for everyone placed by their birthplace */
  function basisWords(s: Spot): string {
    const born = s.n - s.home - s.census;
    return [s.home ? s.home + ' living here' : '', countedSaid(s.censuses, ' counted here'), born ? born + ' born here' : ''].filter(Boolean).join(' · ');
  }
  function thenWord(s: Spot): string { return s.then ? '<span class="tm-then">then ' + esc(s.then) + '</span>' : ''; }
  /* one place as a line that opens to its people (`fill` asks for them and draws them) */
  function spotLine(s: Spot, max: number, isOpen: boolean): string {
    return '<li><details class="tm-spot" data-spot="' + esc(s.key) + '"' + (isOpen ? ' open' : '') + '><summary><i class="tm-dot' + (s.guess >= s.n ? ' g' : '') + '" style="--s:' + (0.35 + 0.65 * Math.sqrt(s.n / max)).toFixed(2) + '" aria-hidden="true"></i>' +
      '<span class="tm-spot-n"><b>' + esc(s.label) + '</b>' + (s.vague ? ' <small>' + esc(s.vague) + '</small>' : '') + thenWord(s) + '<small class="tm-basis">' + esc(basisWords(s)) + '</small></span><span class="tm-spot-c">' + s.n + '<span class="sr"> ' + (s.n === 1 ? 'person' : 'people') + '</span></span></summary>' +
      '<div class="tm-spot-b"></div></details></li>';
  }
  /* the people of a place, in three lists: living here (a dated home), counted here (a census), born here. `rows`: as many
     as have been read, in that order; `old`: they are still those of the year before, and dimmed */
  function people(s: Spot, rows: PersonHere[], old: boolean): string {
    const born = s.n - s.home - s.census, y = cur ? cur.year : year(), now = y >= NOW, left = old ? 0 : s.n - rows.length;
    const when = now ? (born === 1 ? 'is' : 'are') + ' alive' : (born === 1 ? 'was' : 'were') + ' alive in ' + y;
    const group = (b: PersonHere['basis'], n: number, words: string): string => (n ? '<p class="tm-who">' + plural(n, 'person', 'people') + words + '</p><div class="tm-people' + (old ? ' old' : '') + '">' + rows.filter((x) => x.basis === b).map(person).join('') + '</div>' : '');
    return group('home', s.home, ' living here, by a dated home on record') +
      group('census', s.census, ' counted here in ' + (s.censuses.length === 1 ? 'the ' + s.censuses[0][0] + ' census' : 'a census: ' + countedSaid(s.censuses, ''))) +
      group('born', born, ' born here who ' + when) +
      (left > 0 ? '<p><button type="button" class="linkish" data-morehere="' + esc(s.key) + '">' + (left > HERE_PAGE ? 'Show the next ' + HERE_PAGE + ' of ' + s.n + ' people' : 'Show the other ' + plural(left, 'person', 'people')) + '</button></p>' : '') +
      (s.assumed ? '<p class="note">' + (s.assumed === s.n ? 'No death is on record for ' + (s.n === 1 ? 'this person' : 'these people') : 'For ' + s.assumed + ' of them no death is on record') + ': alive then, as far as the record shows.</p>' : '') + (s.guess ? '<p class="note">' + (s.guess === s.n ? 'The record only guesses at this place.' : 'For ' + s.guess + ' of them the record only guesses at this place.') + '</p>' : '') +
      '<p class="note"><a href="#people" data-born="1" data-cc="' + esc(s.cc) + '" data-rg="' + esc(s.rg) + '" data-label="' + esc(s.label) + '">Everyone born in ' + esc(s.label) + '</a></p>';
  }
  function hereKey(s: Spot): string { return (cur ? cur.year : year()) + ' ' + s.codes.slice().sort().join(); }
  /* the box of the place that is open: its people when they have been read; until then, once the year has rested (`soon`:
     it has just been opened), they are asked for, with the list of the year before standing dimmed where there is one */
  function fill(soon: boolean): void {
    clearTimeout(hereTimer);
    const box = body.querySelector<HTMLElement>('details[data-spot][open] .tm-spot-b'), d = box && box.parentElement, s = d && cur ? cur.spots.find((x) => x.key === d.dataset.spot) : undefined;
    if (!box || !s) return;
    const key = hereKey(s), had = hereHeld.get(key);
    if (had && had.state === 'ok') { box.innerHTML = people(s, had.rows, false); lastHere = { place: s.key, rows: had.rows }; return; }
    if (lastHere && lastHere.place === s.key) box.innerHTML = people(s, lastHere.rows, true);
    if (playing) { if (!box.firstChild) box.innerHTML = '<p class="note">Their names are listed when the year stops.</p>'; return; }
    hereTimer = window.setTimeout(() => { if (alive() && box.isConnected) read(box, s, key, []); }, soon ? 0 : 250);
  }
  /* the next page of a place's people, into its box */
  function read(box: HTMLElement, s: Spot, key: string, rows: PersonHere[]): void {
    if (hereHeld.get(key)?.state === 'wait') return;
    if (hereHeld.size > 200) hereHeld.clear();
    hereHeld.set(key, { rows, total: s.n, state: 'wait' });
    const mine = (): boolean => alive() && !!cur && box.isConnected && !!box.closest('details[open]') && hereKey(s) === key;
    const coming: Promise<HerePage<PersonHere>> = u.whileLoading(box, 'Finding who was there…', familyApi.at(s.codes, cur ? cur.year : year(), rows.length), box.firstChild ? { shape: 'panel', over: true } : { shape: 'note' });
    coming.then((r) => {
      hereHeld.set(key, { rows: rows.concat(r.here), total: r.total, state: 'ok' });
      if (mine()) { fill(false); if (rows.length) { const a = box.querySelectorAll<HTMLElement>('.tm-people a')[rows.length]; if (a) a.focus({ preventScroll: true }); } } else if (alive()) fill(false);
    }, (e: unknown) => {
      if (rows.length) hereHeld.set(key, { rows, total: s.n, state: 'ok' }); else hereHeld.delete(key);
      if (!mine()) return;
      if (rows.length) fill(false); else box.innerHTML = '';
      box.insertAdjacentHTML('beforeend', '<p class="field-err" role="alert">Who was there could not be read: ' + esc(message(e) || 'something went wrong') + ' <button type="button" class="btn quiet small" data-hereagain="1">Try again</button></p>');
    });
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
      (seen.length ? sidesCard(w, seen) : '') + battlesHtml(w) + '</div>';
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
    if (!m.alive) html += '<p class="tm-lede">' + (placedN ? (y < (firstBirth ?? hi) ? 'Nobody in this family’s record had been born yet.' : 'Nobody in this family’s record is known to have been alive.') : 'Nobody in this family’s record has a birth year yet, so nobody can be placed in time.') + '</p>';
    else {
      html += '<p class="tm-lede">' + plural(m.alive, 'person', 'people') + ' in ' + esc(whose) + ' family ' + (pres ? (m.alive === 1 ? 'is' : 'are') : (m.alive === 1 ? 'was' : 'were')) + ' alive in ' + y +
        (m.unplaced ? '; ' + (onMap ? onMap + ' of them' : 'none of them') + ' can be placed on the map' : '') + '.</p>' +
        (m.undated ? '<p class="note">' + (m.undated === m.alive ? (m.alive === 1 ? 'That person is' : 'They are') : m.undated + ' of them are') + ' marked living with no birth year on record, so ' + (m.undated === 1 ? 'is' : 'are') + ' counted in ' + y + ' only: earlier years show fewer people than were alive.</p>' : '') +
        (pres && start ? '<p class="note">The family here is ' + esc(A.startIsMe() ? 'you, your' : A.firstName(start) + ', ' + A.firstName(start) + '’s') + ' ancestors, everyone descended from them, and their husbands and wives. Home’s “living relatives” also counts relatives by marriage beyond those.</p>' : '') +
        '<section aria-labelledby="tm-where-h"><h3 class="h3" id="tm-where-h">Where they were</h3>' +
        (onMap ? '<p class="tm-say">Shown: ' + placing.join(' · ') + '.</p>' : '') +
        (m.spots.length ? '<ul class="tm-spots">' + shownSpots.map((s) => spotLine(s, max, s.key === f.place)).join('') + '</ul>' + (more > 0 ? '<p class="note"><button type="button" class="linkish" data-allspots="1">and ' + plural(more, 'more place', 'more places') + '</button></p>' : '') : '') +
        (m.unplaced ? '<p class="note">' + plural(m.unplaced, 'more person has', 'more people have') + ' no place the map knows.</p>' : '') +
        '<p class="note tm-key">' + (hasDated ? '<b>Living here</b>: a home on record with a date. <b>Counted here</b>: the census of that year, or the nearest one before ' + y + ', lists them here. <b>Born here</b>: no dated home or census by ' + y + ', so the birthplace stands in.'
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
    fill(false);
    body.scrollTop = scroll;
    if (keep) { const again = body.querySelector<HTMLElement>('[data-spot="' + (keep.dataset.spot || '') + '"] summary'); if (again) again.focus({ preventScroll: true }); }
    const going = onTheMove(y).length;
    u.el('tm-grip-t').textContent = [String(y), summary(m)].concat(going ? [plural(going, 'journey', 'journeys')] : [], active.map((w) => w.label)).join(' · ');
    fitSheet();
  }
  /* the text alternative of the canvas, and one polite line for screen readers (never while playing) */
  function say(): void {
    if (!alive() || !cur || playing || !hasGlobe) return;
    const t = cur.spots.slice(0, 4).map((s) => s.label + ' ' + s.n).join(', '), active = wars().filter((w) => isWar(w) && inWar(w.id, cur ? cur.year : 0)).map((w) => w.label);
    const line = cur.year + ': ' + summary(cur) + (t ? '. ' + t : '') + (active.length ? '. ' + active.join(', ') : '') + '.';
    u.el('tm-status').textContent = line;
    const cv = $('tm-canvas'); if (cv) cv.setAttribute('aria-label', 'A globe showing where the family was: each person where a dated home or a census places them, else where they were born. ' + line + (drawn.arcs.length ? ' ' + plural(drawn.arcs.length, 'journey is', 'journeys are') + ' drawn as ' + (drawn.arcs.length === 1 ? 'a line' : 'lines') + '.' : '') + (lived.length && f.homes !== false ? ' Behind the year, every place the family has lived: ' + plural(lived.length, 'place', 'places') + ', a house at ' + plural(lived.filter((x) => x.now).length, 'place', 'places') + ' where living relatives are now.' : '') + ' The same places and journeys are listed beside it and under it.');
  }

  /* ---------- picking a place ---------- */
  /* a place is opened: its people are drawn then, and on the globe its marker is ringed */
  root.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!(d instanceof HTMLDetailsElement) || !d.dataset.spot) return;
    /* (a place that was open when the panel was drawn again says so too: `words` has seen to that one) */
    const fresh = d.open && f.place !== d.dataset.spot;
    if (d.open) { f.place = d.dataset.spot; within(body, 'details[data-spot][open]').forEach((x) => { if (x !== d && x instanceof HTMLDetailsElement) x.open = false; }); } else if (f.place === d.dataset.spot) f.place = null;
    if (fresh) { lastHere = null; fill(true); }
    if (G) G.highlight(f.place);
  }, true);
  root.addEventListener('click', (e) => {
    const born = u.hit(e, '[data-born]');
    if (born) { st.pf = { country: born.dataset.cc, region: born.dataset.rg, placeLabel: born.dataset.label, a: false }; return; }
    if (u.hit(e, '[data-leads]')) { showLeads(true); return; }
    if (u.hit(e, '[data-hereagain]')) { fill(true); return; }
    const moreHere = u.hit(e, '[data-morehere]'), full = moreHere && cur ? cur.spots.find((s) => s.key === moreHere.dataset.morehere) : undefined;
    if (moreHere && full) { const box = moreHere.closest<HTMLElement>('.tm-spot-b'), h = hereHeld.get(hereKey(full)); if (box && h) read(box, full, hereKey(full), h.rows); return; }
    if (u.hit(e, '[data-allspots]') && cur) { const ul = body.querySelector('.tm-spots'), max = cur.spots.reduce((a, s) => Math.max(a, s.n), 1), b = u.hit(e, '[data-allspots]'); if (ul) ul.innerHTML = cur.spots.map((s) => spotLine(s, max, s.key === f.place)).join(''); fill(true); const p = b && b.parentElement; if (p) p.remove(); return; }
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
    fill(true);
    if (G) G.highlight(f.place);
    sheet(true);
    const d = body.querySelector<HTMLElement>('[data-spot="' + t.key + '"]');
    if (d && !phone()) d.scrollIntoView({ block: 'nearest' });
  }

  /* ---------- every place the family has lived: the backdrop of the globe, and its list under it ---------- */
  /* built when the marks are read, and again when the globe (which says where a region or a country is) arrives */
  let homeRows: Awaited<ReturnType<typeof familyApi.homes>> | null = null;
  function buildLivedLayer(): void {
    const g = G, r = homeRows;
    if (!ready || !alive() || !g || !r) return;
    lived = r.homes.flatMap(([key, cc, rg, place, now, past, from, to]): LivedMark[] => {
      const exact = key[0] === 'x', [lon, lat] = exact ? key.slice(2).split(',').map(Number) : [0, 0], at: LonLat | null = exact ? [lon, lat] : g.locate(cc, rg);
      return at ? [{ key, at, exact, cc, rg, place, now, past, from, to }] : [];
    });
    livedBy = new Map(lived.map((p) => [p.key, p])); livingAll = r.living; livingPlaced = r.placed;
    g.setHomes(lived.map((p): GlobeHome => ({ key: p.key, at: p.at, name: livedName(p), now: p.now, past: p.past, exact: p.exact })));
    homesShow();
    legend();
  }
  function homesShow(): void { if (G) G.homesShown(f.homes !== false, playing || scrubbing); }
  /* the year is being dragged: the backdrop is dimmed until it has rested for a moment */
  function scrub(): void {
    if (!scrubbing) { scrubbing = true; homesShow(); }
    clearTimeout(scrubTimer);
    scrubTimer = window.setTimeout(() => { scrubbing = false; if (alive()) homesShow(); }, 1100);
  }
  /* "Harwell, Ohio"; "Somewhere in Ohio", "Somewhere in Hesse, Germany", "Somewhere in Norway" (the state is never a bare "Washington") */
  function livedWhere(p: LivedMark): string { const country = countryName(p.cc, names), region = p.rg ? regionName(p.cc, p.rg, names) : ''; return region ? (p.cc === 'US' ? region : region + ', ' + country) : country; }
  function livedName(p: LivedMark): string {
    if (!p.exact) return 'Somewhere in ' + livedWhere(p);
    const town = p.place ? townOf(p.place, p.cc, p.rg) : '', where = p.cc ? livedWhere(p) : '';
    return town && where && town !== where && where.indexOf(town) !== 0 ? town + ', ' + where : town || where || 'A place on record';
  }
  /* the years of those who lived here before: " from 1850 to 1990", " in 1850", '' */
  function pastYears(p: LivedMark): string { return p.from == null || p.to == null ? '' : p.from === p.to ? ' in ' + p.from : ' from ' + p.from + ' to ' + p.to; }
  function nameLink(id: string): string { const q = st.P[id]; return q ? '<a href="#p-' + esc(id) + '">' + esc(q.name) + '</a>' : ''; }
  /* the next page of the names of a mark, for its card */
  function askLived(key: string): void {
    const h = livedHeld.get(key), rows = h ? h.rows : [];
    if (h && (h.state === 'wait' || (h.state === 'ok' && rows.length >= h.total))) return;
    livedHeld.set(key, { rows, total: h ? h.total : 0, state: 'wait' });
    const drawAgain = (): void => { if (alive() && G) G.retip(); };
    familyApi.lived(key, rows.length).then((r) => { livedHeld.set(key, { rows: rows.concat(r.here), total: r.total, state: 'ok' }); drawAgain(); }, () => { livedHeld.set(key, { rows, total: h ? h.total : 0, state: 'failed' }); drawAgain(); });
  }
  /* the card of a mark on the globe: the counts while pointed at, the names (as links) once it is opened */
  function homeTip(key: string, pinned: boolean): string {
    const p = livedBy.get(key);
    if (!p) return '';
    if (pinned && !livedHeld.has(key)) askLived(key);
    const all = p.now + p.past, h = livedHeld.get(key), rows = h ? h.rows : [], show = tipAll === key ? Infinity : LIVED_FIRST;
    const names = (of: PersonLived[]): string => (of.length ? '<span class="tm-tipnames">' + of.slice(0, show).map((x) => nameLink(x.id)).filter(Boolean).join(', ') + '</span>' : '');
    let html = '<b>' + esc(livedName(p)) + '</b>' + (p.exact ? '' : '<span>The record names no town here, so the mark stands in the middle of the ' + (p.rg ? (p.cc === 'US' ? 'state' : 'region') : 'country') + '</span>');
    if (p.now) html += '<span class="tm-tiph now">' + plural(p.now, 'living relative', 'living relatives') + ' here now</span>' + (pinned ? names(rows.filter((x) => x.now)) : '');
    if (p.past) html += '<span class="tm-tiph">' + plural(p.past, p.now ? 'other' : 'person', p.now ? 'others' : 'people') + ' lived here' + esc(pastYears(p)) + '</span>' + (pinned ? names(rows.filter((x) => !x.now)) : '');
    if (pinned && h && h.state === 'wait') html += u.waitHtml('Finding their names…', 'note');
    else if (pinned && h && h.state === 'failed') html += '<span>Their names could not be read just now.</span><button type="button" class="tm-tipall" data-allhere="' + esc(key) + '">Try again</button>';
    else if (pinned && (show === Infinity ? rows.length < all : p.now > show || p.past > show)) html += '<button type="button" class="tm-tipall" data-allhere="' + esc(key) + '">' + (show === Infinity || rows.length < all ? 'Show more names' : 'Show all ' + all + ' names') + '</button>';
    const sp = cur && !p.exact ? cur.spots.find((x) => 'r:' + x.key === key) : undefined;
    if (sp && cur) html += '<span>In ' + cur.year + ', by a dated home, a census or the birthplace: ' + plural(sp.n, 'person', 'people') + ' here</span>';
    if (!pinned) html += '<span class="hint">' + (phone() ? 'Tap' : 'Click') + ' for their names</span>';
    return html;
  }
  /* the legend under the globe: shown once there is a backdrop to explain */
  function legend(): void {
    const box = $('tm-legend');
    if (box) box.hidden = !G || !lived.length;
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

  /* ---------- the timeline ---------- */
  /* The timeline under the globe (timeline.ts): the eras as tabs, the landmarks of history and the family's own
     years in each. It follows the year and moves it. */
  const tl = timeline(list, {
    year,
    setYear: (y) => { pause(); setYear(y, true); },
    show: (o) => {
      pause();
      if (o.at && G) { f.war = o.war && warOf(o.war) && inWar(o.war, o.year) ? o.war : null; f.place = null; setYear(o.year, true); G.unpin(); G.lookAt(o.at, 500); }
      else if (o.war && hasGlobe && warOf(o.war)) pickWar(o.war);
      else {
        f.war = null; f.place = null; setYear(o.year, true);
        const at = o.cc && G ? G.locate(o.cc, o.rg || '') : null;
        if (G && at) { G.unpin(); G.lookAt(at, 500); } else centre();
      }
      card.scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' });
    },
    leads: (on) => { showLeads(on); },
  });
  function eraList(): void {
    if (T) tl.draw({ lo, hi, now: NOW, family: T, undated, history: H, service: S, svcError, journeys: named, noDate, names, hasGlobe, leads: !!st.showLeads, kin });
  }
  /* unproven leads shown or not (the viewer's choice, kept): the wars are drawn again where they stand */
  function showLeads(on: boolean): void { keepLeads(on); eraList(); if (cur) { head(cur); words(cur); } }

  /* ---------- start: the people first, the globe when its geometry and its code arrive ---------- */
  function noGlobe(): void {
    if (!alive()) return;
    hasGlobe = false; card.hidden = true; pause();
    if (ready) { moments.clear(); eraList(); update(true); arrive(); }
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
  /* the list and the side panel wait (the rest of the page is drawn already); both are cleared before they are drawn, or on failure */
  const waits = [u.wait(list, 'Finding everyone…', { shape: 'rows', count: 8 }), u.wait(body, 'Finding everyone…', { shape: 'rows', count: 4 })];
  const unwait = (): Promise<void> => Promise.all(waits.map((w) => w())).then(() => undefined);
  Promise.all([
    store.service().then(null, (e: unknown) => { svcError = message(e) || 'Something went wrong.'; return null; }),
    timesApi.history().then(null, (): HistoricalEvent[] => []),
    familyApi.places(),
    timesApi.conflicts().then(null, (): Conflict[] => []),
    familyApi.journeys().then(null, () => null),
  ]).then((r) => unwait().then(() => r), (e: unknown) => unwait().then(() => { throw e; })).then((r) => {
    if (!alive()) return;
    const table = r[2], told = r[4];
    S = r[0]; H = r[1].map((e) => ({ ...e })); CF = r[3];
    T = familyTable(table); names = table.names; placedN = table.lives; firstBirth = table.first; undated = table.undated; kin = table.kin && new Set(table.kin);
    NOW = hi = table.now;
    named = told; moves = movesOf(told || []); noDate = (told || []).filter((j) => journeyYear(j) === null).length;
    /* The read-only build's timeline does not say which of its events a war of the service records is: the
       record of wars does (each war there names its event), so that war is told once, with its band. */
    wars().forEach((w) => {
      if (H.some((e) => e.war === w.id)) return;
      const c = conflictFor(w), ev = c && c.event ? H.find((e) => e.id === c.event && !e.war) : undefined;
      if (ev) ev.war = w.id;
    });
    hasDated = table.groups.concat(table.present.map((x) => [x[0], x[1], x[2], x[3], x[4], []])).some((x) => x[2] > 0);
    /* the years run from the earliest birth placed, or the earliest war, to now */
    let first = Math.min(firstBirth ?? NOW, NOW - 100);
    wars().forEach((w) => { if (dated(w) && entriesOf(w).length) first = Math.min(first, w.from); });
    lo = Math.min(Math.floor(Math.max(1000, first) / 10) * 10, hi - 50);
    vlo = lo; vhi = hi; slider.min = String(lo); slider.max = String(hi);
    f.year = f.year == null ? hi : clamp(f.year, lo, hi);
    if (f.war && !warOf(f.war)) f.war = null;
    ready = true;
    axisParts();
    buildLivedLayer();
    eraList();
    update(true);
    arrive();
  }, (e: unknown) => { if (alive()) { list.innerHTML = '<p class="field-err">This page could not be put together: ' + esc(message(e) || 'something went wrong') + '</p>'; body.innerHTML = '<p class="note">Nothing to show for this year.</p>'; } });

  /* the backdrop does not hold the page up: it is only there where there is a globe, and the page is whole without it */
  if (FH.geo) familyApi.homes().then((r) => { homeRows = r; buildLivedLayer(); }, () => { /* the globe is drawn without it */ });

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
        tilt: w.tilt, tiltMax: w.tiltMax, rotate: w.rotate, lived: { shown: f.homes !== false, places: lived.length, now: lived.filter((p) => p.now).length, livingAll, livingPlaced, spots: lived.map((p) => ({ key: p.key, now: p.now, past: p.past, exact: p.exact, spot: g.homeSpot(p.key) })) } });
    });
    u.el('tm-wait').hidden = true; card.classList.add('ready');
    /* which regions have a marker of their own is the globe's to say: count again */
    moments.clear(); arcCache.clear(); sc = null;
    if (ready) { bands(); buildLivedLayer(); update(true); arrive(); }
  }, noGlobe);
  if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(() => { if (alive()) bands(); else ro.disconnect(); }); ro.observe(axis); }
  u.title('Places and times');
};

addRoute({ match: 'times', view: (n) => { v.times(n); }, nav: 'times', static: true });
/* the old addresses: Places (which had no deeper links than itself), and In uniform, which lands on the wars */
addRoute({ match: 'places', view: () => { nav.go('times', { replace: true }); }, nav: 'times', static: true });
addRoute({ match: 'service', view: () => { st.tmGo = 'wars'; nav.go('times', { replace: true }); }, nav: 'times', static: true });
