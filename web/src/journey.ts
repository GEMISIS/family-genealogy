/* Journeys: travelling from one place to another.

     #journey-<id>   one journey: from → to with the stops in order on a small globe (the list of stops is the
                     whole "map" when there is no geometry or no place the map knows), when, how, the summary,
                     how it is known, everyone who travelled, the documents, pictures, places to see and stories
     #journeys       every journey: dated ones by decade, then "Date not known"; the starting person's family or
                     everyone; a search by ship, place or name. Online the API narrows and searches the list and
                     sends it a page at a time, with "Show the next …" under it

   Also here, for other modules: `v.journeysOf` (a person's journeys, for the profile and the life view), the
   card of one journey with its small map (a story's journey block, a proposal's preview), and the words every
   page says a journey in (when, from → to, how). The types are in journeys-api.ts and re-exported here, so
   another module needs one import.

   Both modes: the read-only build draws the same pages from data/journeys.json. Nothing here writes.
   Nothing here makes anything up: a date that is not on record reads "date not known", a means that is not
   known is simply not said, and a place without coordinates is marked at the middle of its region or country
   (the anchor Places and times uses) and the page says so. */
import './ui.ts';
import './start.ts';
import { A, FH, addRoute, st, u, v } from './core.ts';
import { journeyYear, journeysApi } from './journeys-api.ts';
import { groupsOf, jumpsOf, listingOf } from './journey-list.ts';
import { yearIn } from './year.ts';
import { searchedAs } from '../../services/api/src/core/washington.ts';
import type { Journey, JourneyBrief, JourneyListing, JourneyQuestion, JourneyDate, JourneyKind, JourneyMeans, JourneyPerson, JourneyPlace, JourneyRecord, JourneyRole } from './journeys-api.ts';
import { ANCHOR, ccOf, geometry, globeModule, placeSaid, stateOf, townOf } from './places.ts';
import { needDrawing } from './story-needs.ts';
import type { Globe, GlobeTarget, LonLat } from './globe.ts';
import type { LightPerson, Media, StoreError } from './types.ts';

export type { Journey, JourneyBrief, JourneyPerson, JourneyStop, JourneyPlace, JourneyDate, JourneyRecord, JourneyKind, JourneyMeans, JourneyRole, JourneyFile } from './journeys-api.ts';
export { journeyYear, journeysApi } from './journeys-api.ts';

/** What the list of journeys is set to; kept between visits. */
export interface JourneysFilter {
  q: string;
  /** everyone's journeys rather than the starting person's family's */
  all: boolean;
}

declare module './core.ts' {
  interface State {
    jf?: JourneysFilter;
  }
  interface Views {
    /** one journey (#journey-<id>) */
    journey(id: string, seq: number): void;
    /** every journey (#journeys) */
    journeys(seq: number): void;
    /** A compact "Journeys" block for one person: a heading and one line for each journey
        ("1923 · Bremerhaven → Castle Point, on the SS Halden"), each a link to its page. "" when the person
        made none on record. Both modes. Before the journeys have been read (the first profile of a visit) it
        is an empty, hidden block that fills itself in when they arrive, and stays hidden when there are none. */
    journeysOf(personId: string): string;
  }
}

const esc = u.esc;
function plural(n: number, one: string, many: string): string { return n + ' ' + (n === 1 ? one : many); }
function cap(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }
function P(id: string): LightPerson | undefined { return st.P ? st.P[id] : undefined; }
function relOf(id: string): string { return typeof A.rel === 'function' && P(id) ? A.rel(id, { short: true }) : ''; }

// ---------------------------------------------------------------------------------------------
// the words a journey is said in
// ---------------------------------------------------------------------------------------------

const KIND_WORD: Record<JourneyKind, string> = { emigration: 'Emigration', migration: 'Migration', relocation: 'A move of home', voyage: 'Voyage', military: 'Military movement', return: 'Return', other: 'Journey' };
const MEANS_WORD: Record<JourneyMeans, string> = { ship: 'by sea', river: 'by river', rail: 'by rail', wagon: 'overland by wagon', road: 'overland', foot: 'on foot', air: 'by air', unknown: '' };
const ROLE_WORD: Record<JourneyRole, string> = { traveller: '', head: 'Head of the party', 'born-on-the-way': 'Born on the way', 'died-on-the-way': 'Died on the way', crew: 'Crew' };
const GRADE_WORD: Record<string, string> = { confirmed: 'Confirmed', probable: 'Probable', lead: 'A lead', rejected: 'Rejected' };

export function journeyKind(j: { kind: JourneyKind }): string { return KIND_WORD[j.kind] || KIND_WORD.other; }
/** How they travelled: "by sea on the SS Halden", "overland", "by rail". "" when the record does not say (never the
    word "unknown"). short: the ship alone when it is named ("on the SS Halden"). */
export function journeyHow(j: { means: JourneyMeans; vessel: string }, short?: boolean): string {
  const means = MEANS_WORD[j.means] || '', named = j.vessel ? 'on the ' + j.vessel.replace(/^the\s+/i, '') : '';
  if (!named) return means;
  return short || !means ? named : means + ' ' + named;
}
/** When, in a word or two: "1923", "1850–1852", or "Date not known". */
export function journeyWhen(j: { depart: JourneyDate; arrive: JourneyDate }): string {
  const a = journeyYear(j), b = j.arrive.year;
  if (a === null) return 'Date not known';
  return b !== null && b > a ? a + '–' + b : String(a);
}
/** The town of a place as written ("Bremerhaven" of "Bremerhaven, Germany"); a place that is only a country stays
    whole, and a town called "Washington" keeps the part that says which one (places.ts, `townOf`). */
export function shortPlace(p: JourneyPlace | null): string { return p ? townOf(p.name, p.cc, p.rg) || p.name : ''; }
/** "Bremerhaven, Germany → Castle Point, New York". An end the record does not give is said, not left out.
    short: the towns alone, unless that would make both ends read the same. */
export function journeyRoute(j: { from: JourneyPlace | null; to: JourneyPlace | null }, short?: boolean): string {
  const a = j.from, b = j.to, same = !!a && !!b && shortPlace(a) === shortPlace(b);
  const name = (p: JourneyPlace | null, none: string): string => (p ? (short && !same ? shortPlace(p) : p.name) : none);
  return name(a, 'place not known') + ' → ' + name(b, 'place not known');
}
/** One journey as one line of plain text: "1923 · Bremerhaven → Castle Point, on the SS Halden". */
export function journeyLine(j: JourneyBrief): string {
  const how = journeyHow(j, true);
  return journeyWhen(j) + ' · ' + journeyRoute(j, true) + (how ? ', ' + how : '');
}
/** Who went, by the first traveller: "Tobias Linden and 3 others". "" when nobody on the journey is in the record. */
export function journeyWho(j: JourneyBrief): string {
  const first = j.people.map(P).filter((p): p is LightPerson => !!p)[0], more = j.people.length - 1;
  return first ? first.name + (more > 0 ? ' and ' + plural(more, 'other', 'others') : '') : '';
}
function gradePill(grade: string): string { return GRADE_WORD[grade] ? '<span class="pill ' + esc(grade) + '">' + GRADE_WORD[grade] + '</span>' : ''; }

/* a place written "unknown" (with or without a remark in brackets) is no place: the API's rule (core/journeys.ts, `validateJourney`) */
const NO_PLACE = /^(?:unknown|not known|\?+)\s*(?:[([].*?[)\]])?[\s.]*$/i;
/** A journey as someone is writing it (the written form a proposal sends), as the brief the cards and lines
    here are drawn from: for a preview before it is sent. Places keep what the form says of them; what the API
    will read as no place, or place at another year, is read so here. */
export function briefOfRecord(r: JourneyRecord): JourneyBrief {
  const place = (x: JourneyRecord['from'] | undefined): JourneyPlace | null => {
    if (!x) return null;
    if (NO_PLACE.test((typeof x === 'string' ? x : x.place || '').trim())) return null;
    if (typeof x === 'string') return placeSaid(x) ? { name: placeSaid(x), cc: '', rg: '' } : null;
    if (!x.place || !placeSaid(x.place)) return null;
    const p: JourneyPlace = { name: placeSaid(x.place, x.cc, x.rg), cc: x.cc || '', rg: x.cc ? x.rg || '' : '' };
    if (typeof x.lat === 'number' && typeof x.lon === 'number') { p.lat = x.lat; p.lon = x.lon; }
    return p;
  };
  const via: JourneyPlace[] = [];
  (r.stops || []).forEach((s) => { const p = place(s.place); if (p) via.push(p); });
  return {
    id: r.id || '', title: r.title, kind: r.kind, from: place(r.from), to: place(r.to), via, depart: { date: r.depart || '', year: r.departYear !== undefined ? r.departYear : yearIn(r.depart || '') }, arrive: { date: r.arrive || '', year: r.arriveYear !== undefined ? r.arriveYear : yearIn(r.arrive || '') },
    means: r.means, vessel: r.vessel || '', grade: r.grade || 'unknown', people: (r.people || []).map((p) => p.id), event: r.event || '',
  };
}

/** The family of the starting person: that person, their direct ancestors (proven ones), everyone descended
    from any of them, and the husbands and wives of all of those. null: no starting person, so everyone.
    (Places and times places these people; the list of journeys can be narrowed to them.) */
export function startFamily(): Set<string> | null {
  const start = typeof A.start === 'function' ? A.start() : null;
  if (!start) return null;
  const blood = new Set<string>([start.id]), queue = [start.id];
  A.ancestors().forEach((a) => { if (!a.lead && !blood.has(a.id)) { blood.add(a.id); queue.push(a.id); } });
  for (let i = 0; i < queue.length; i++) (st.KIDS[queue[i]] || []).forEach((k) => { if (!blood.has(k)) { blood.add(k); queue.push(k); } });
  const all = new Set(blood);
  st.index.forEach((p) => { (p.spouses || []).forEach((s) => { if (!s || !st.P[s.id]) return; if (blood.has(p.id)) all.add(s.id); if (blood.has(s.id)) all.add(p.id); }); });
  return all;
}

// ---------------------------------------------------------------------------------------------
// the route on a small globe
// ---------------------------------------------------------------------------------------------

/** One place of a route, in order: where it starts, a stop on the way, where it ends. */
export interface RouteStop {
  role: 'from' | 'via' | 'to';
  place: JourneyPlace;
  /** the date as written; "" when not known */
  date: string;
  note: string;
}
/** The places of a journey in order. A brief has no dates for its stops; the journey in full has. */
export function routeOf(j: JourneyBrief | Journey): RouteStop[] {
  const out: RouteStop[] = [];
  if (j.from) out.push({ role: 'from', place: j.from, date: j.depart.date, note: '' });
  if ('stops' in j) j.stops.forEach((s) => { out.push({ role: 'via', place: s.place, date: s.date, note: s.note }); });
  else j.via.forEach((p) => { out.push({ role: 'via', place: p, date: '', note: '' }); });
  if (j.to) out.push({ role: 'to', place: j.to, date: j.arrive.date, note: '' });
  return out;
}
/** Where a place of a journey sits on the globe: its own coordinates when the record has them, else the
    middle of its region when the map knows the region, else of its country (the same anchors Places and
    times marks people at). null: no country on record, so nowhere. exact says which. */
export function placeAt(p: JourneyPlace | null, locate: (cc: string, rg?: string) => LonLat | null): { at: LonLat; exact: boolean } | null {
  if (!p) return null;
  if (typeof p.lat === 'number' && typeof p.lon === 'number') return { at: [p.lon, p.lat], exact: true };
  if (!p.cc) return null;
  const at = (p.rg ? locate(p.cc, p.rg) : null) || locate(p.cc, '');
  return at ? { at, exact: false } : null;
}
/* whether a route has anything a globe could show */
function mappable(stops: RouteStop[]): boolean { return FH.geo === true && stops.some((s) => !!s.place.cc || typeof s.place.lat === 'number'); }

const TOOLS: [string, string, string, boolean][] = [['in', 'Zoom in', 'M6 1.5v9M1.5 6h9', false], ['out', 'Zoom out', 'M1.5 6h9', false], ['home', 'Show the whole route', 'M6 .6v2.2M6 9.2v2.2M.6 6h2.2M9.2 6h2.2', true]];
/* the box a route's globe is drawn in; `said` is its text alternative (the same places are always listed beside it) */
function mapBox(key: string, said: string): string {
  return '<div class="jr-globe" data-jr-map="' + esc(key) + '"><div class="globe-stage" tabindex="0" role="group" aria-label="Globe of the route">' +
    '<canvas role="img" aria-label="' + esc(said) + '"></canvas><div class="globe-tip" hidden></div><div class="globe-wait">' + u.waitHtml('Drawing the globe…') + '</div>' +
    '<div class="globe-tools">' + TOOLS.map((t) => '<button type="button" data-zoom="' + t[0] + '" aria-label="' + t[1] + '" title="' + t[1] + '"><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">' + (t[3] ? '<circle cx="6" cy="6" r="3.4" fill="none" stroke="currentColor" stroke-width="1.3"/>' : '') + '<path d="' + t[2] + '" stroke="currentColor" stroke-width="' + (t[3] ? 1.3 : 1.6) + '" stroke-linecap="round"/></svg></button>').join('') + '</div></div>' +
    '<p class="note jr-globe-cap"></p></div>';
}
function saidOf(stops: RouteStop[]): string {
  return 'A globe with the route: ' + stops.map((s) => (s.role === 'from' ? 'from ' : s.role === 'to' ? 'to ' : 'by way of ') + s.place.name).join(', ') + '. The same places are listed beside it.';
}
/* the middle of some points on the sphere, and how far the farthest is from it (radians) */
function middle(points: LonLat[], distance: (a: LonLat, b: LonLat) => number): { c: LonLat; far: number } {
  const R = Math.PI / 180;
  let x = 0, y = 0, z = 0, far = 0;
  points.forEach((p) => { const l = p[0] * R, f = p[1] * R, c = Math.cos(f); x += c * Math.cos(l); y += c * Math.sin(l); z += Math.sin(f); });
  const len = Math.sqrt(x * x + y * y + z * z), c: LonLat = len > 1e-9 ? [Math.atan2(y, x) / R, Math.asin(z / len) / R] : points[0];
  points.forEach((p) => { far = Math.max(far, distance(c, p)); });
  return { c, far };
}
/* the globes on the page; each goes when its box leaves the page */
let live: { g: Globe; box: HTMLElement }[] = [], gone: MutationObserver | null = null;
function sweep(): void {
  live = live.filter((x) => { if (x.box.isConnected) return true; x.g.destroy(); return false; });
  if (!live.length && gone) { gone.disconnect(); gone = null; }
}
const ROLE_SAY: Record<RouteStop['role'], string> = { from: 'From', via: 'Stop', to: 'To' };
/* what each route box on the page is to draw, by the key in its data-jr-map */
interface Plan { stops: RouteStop[]; party: number; lead: boolean }

/** Draws the route of each journey box under root (`[data-jr-map]`, as journeyCard and the journey page write
    them) on a globe of its own. A box whose route the map cannot show, or all of them when the geometry or the
    globe's code is not there, is taken away: the list of places beside it stands alone. */
export function drawRoutes(root: ParentNode, plans: Record<string, { stops: RouteStop[]; party: number; lead: boolean }>, alive: () => boolean): void {
  const boxes = Array.from(root.querySelectorAll<HTMLElement>('[data-jr-map]')).filter((b) => !b.dataset.jrDone);
  if (!boxes.length) return;
  const drop = (box: HTMLElement): void => { const host = box.closest('.has-map'); box.remove(); if (host) host.classList.remove('has-map'); };
  boxes.forEach((b) => { b.dataset.jrDone = '1'; });
  if (FH.geo !== true) { boxes.forEach(drop); return; }
  Promise.all([geometry('countries-110m.json'), geometry('states-10m.json')]).then((r) => {
    const world = r[0], lib = globeModule();
    boxes.forEach((box) => {
      if (!alive() || !box.isConnected) return;
      const stage = box.querySelector<HTMLElement>('.globe-stage'), canvas = box.querySelector('canvas'), tip = box.querySelector<HTMLElement>('.globe-tip'), plan: Plan | undefined = plans[box.dataset.jrMap || ''];
      if (!world || !world.objects.countries || !lib || !stage || !canvas || !tip || !plan) { drop(box); return; }
      const said = new Map<string, string[]>(), marks: { key: string; at: LonLat; names: string[] }[] = [], points: LonLat[] = [];
      let g: Globe, vague = 0, off = 0, ends = 0;
      const fit = (jump?: boolean): void => {
        const at = marks.map((x) => x.at); if (!at.length) return;
        const m = middle(at, lib.geoDistance), wide = m.far / 0.7;
        g.zoomTo(wide >= Math.PI / 2 ? 1 : Math.max(1, Math.min(5, 1 / Math.sin(Math.max(wide, 0.1)))), jump);
        g.lookAt(m.c, 420, jump);
      };
      try {
        g = lib.create({
          stage, canvas, tip, world, states: r[1], anchors: ANCHOR, reduced: u.reduced, ccOf, stateOf,
          /* not a control: a marker says which places of the route it stands for (they are all in the list) */
          label: (t: GlobeTarget) => (t.type === 'marker' ? (said.get(t.key) || []).join('') : ''),
          pickable: (t) => t.type === 'marker', onHome: () => { fit(); },
        });
      } catch { drop(box); return; }
      plan.stops.forEach((s) => {
        const where = placeAt(s.place, g.locate);
        if (!where) { off++; return; }
        if (!where.exact) vague++;
        const key = where.at[0].toFixed(2) + ',' + where.at[1].toFixed(2), line = '<b>' + esc(s.place.name) + '</b><span>' + esc(ROLE_SAY[s.role] + (s.date ? ' · ' + s.date : '')) + '</span>';
        const had = marks.filter((x) => x.key === key)[0];
        if (had) { had.names.push(shortPlace(s.place)); (said.get(key) || []).push(line); } else { marks.push({ key, at: where.at, names: [shortPlace(s.place)] }); said.set(key, [line]); }
        /* the line: from the origin to the destination, through a stop only where the record has that stop's own
           coordinates (a stop marked at the middle of its region would bend the line through a place nobody passed) */
        if (s.role === 'via' && !where.exact) return;
        if (s.role !== 'via') ends++;
        const last = points[points.length - 1];
        if (!last || last[0] !== where.at[0] || last[1] !== where.at[1]) points.push(where.at);
      });
      /* a journey with an end the map cannot place is marked and listed, not drawn */
      if (ends < 2) points.length = 0;
      if (!marks.length) { g.destroy(); drop(box); return; }
      live.push({ g, box });
      if (!gone) { gone = new MutationObserver(sweep); gone.observe(u.main, { childList: true, subtree: true }); }
      const wait = box.querySelector<HTMLElement>('.globe-wait'); if (wait) wait.hidden = true;
      box.classList.add('ready');
      fit(true);
      g.setData({
        markers: marks.map((x) => ({ key: x.key, cc: '', rg: '', at: x.at, n: 1, name: x.names.filter((n, i) => x.names.indexOf(n) === i).join(' · ') })), scale: 7,
        arcs: points.length > 1 ? [{ key: 'route', points, n: Math.max(1, plan.party), dashed: plan.lead }] : [],
      });
      box.querySelectorAll<HTMLElement>('[data-zoom]').forEach((b) => { b.addEventListener('click', () => { if (b.dataset.zoom === 'in') g.zoomBy(1.5); else if (b.dataset.zoom === 'out') g.zoomBy(1 / 1.5); else fit(); }); });
      /* for tests: asked with a `fh:view` event, the stage writes where the globe looks and what it has drawn on itself */
      stage.addEventListener('fh:view', () => { const w = g.view(); stage.dataset.view = JSON.stringify({ centre: w.centre, zoom: w.zoom, moving: w.moving, arcs: g.arcs(), marks: marks.map((x) => ({ key: x.key, spot: g.spot(x.key) })) }); });
      const capEl = box.querySelector('.jr-globe-cap'), notes: string[] = [];
      if (points.length < 2 && ends === 2) notes.push('Both ends are marked at the same point, so no line is drawn between them.');
      if (ends < 2 && marks.length) notes.push('No line is drawn: the record does not place both ends of this journey.');
      if (vague) notes.push(vague === 1 ? 'The record has no coordinates for this place: the marker stands in the middle of its region or country.' : marks.length === 1 ? 'The record has no coordinates for these places: the marker stands in the middle of the region or country.' : plural(vague, 'place has', 'places have') + ' no coordinates on record and ' + (vague === 1 ? 'is' : 'are') + ' marked at the middle of the region or country.');
      if (off) notes.push(plural(off, 'place has', 'places have') + ' no country on record and ' + (off === 1 ? 'is' : 'are') + ' not on the globe.');
      if (plan.lead && points.length > 1) notes.push('A dashed line: this journey is a lead, not proven.');
      if (capEl) capEl.textContent = notes.join(' ');
    });
  }, () => { boxes.forEach(drop); });
}

// ---------------------------------------------------------------------------------------------
// the card of one journey (a story's journey block; the preview of a proposal)
// ---------------------------------------------------------------------------------------------

export interface JourneyCardOptions {
  /** why it stands here (a story's own words about it) */
  note?: string;
  /** the heading level inside the card */
  h?: 'h3' | 'h4';
  /** no globe (a phone gets one per article; a preview of a journey that is still being written) */
  noMap?: boolean;
  /** no link to the journey's page (it has none yet) */
  noLink?: boolean;
}
const FACES = 8;
/** One journey as a card: a small map of the route, when and how, and the travellers as linked portraits,
    linking to the journey's page. Call `drawRoutes(root, journeyPlans([j…]), alive)` once the card is on the
    page to draw its globe. */
export function journeyCard(j: JourneyBrief, o: JourneyCardOptions = {}): string {
  const stops = routeOf(j), map = !o.noMap && mappable(stops), h = o.h || 'h3', how = journeyHow(j), href = '#journey-' + encodeURIComponent(j.id);
  const people = j.people.map(P).filter((p): p is LightPerson => !!p), faces = people.slice(0, FACES), more = j.people.length - faces.length;
  const title = o.noLink ? esc(j.title) : '<a href="' + esc(href) + '">' + esc(j.title) + '</a>';
  return '<article class="jr-card' + (map ? ' has-map' : '') + '">' + (map ? mapBox(j.id, saidOf(stops)) : '') +
    '<div class="jr-card-b"><p class="eyebrow">' + esc(journeyKind(j) + ' · ' + journeyWhen(j)) + '</p><' + h + '>' + title + '</' + h + '>' +
    '<p class="jr-card-route">' + esc(journeyRoute(j)) + (how ? ' <span>' + esc(how) + '</span>' : '') + '</p>' +
    (j.via.length ? '<p class="jr-card-via">By way of ' + esc(j.via.map((p) => p.name).join('; ')) + '</p>' : '') +
    (o.note ? '<p class="jr-card-note">' + esc(o.note) + '</p>' : '') +
    (faces.length ? '<ul class="jr-faces" aria-label="Who travelled">' + faces.map((p) => '<li><a class="' + u.sideClass(p) + '" href="#p-' + esc(p.id) + '">' + u.avatar(p) + '<span>' + esc(p.name) + '</span></a></li>').join('') +
      (more > 0 ? '<li class="jr-faces-more">' + (o.noLink ? 'and ' + more + ' more' : '<a href="' + esc(href) + '">and ' + more + ' more</a>') + '</li>' : '') + '</ul>' : '') +
    (GRADE_WORD[j.grade] && j.grade !== 'confirmed' ? '<p>' + gradePill(j.grade) + '</p>' : '') +
    (o.noLink ? '' : '<p class="jr-card-link"><a class="btn quiet small" href="' + esc(href) + '">The whole journey<span class="sr">: ' + esc(j.title) + '</span></a></p>') + '</div></article>';
}
/** What `drawRoutes` needs for the cards of these journeys. */
export function journeyPlans(list: readonly JourneyBrief[]): Record<string, { stops: RouteStop[]; party: number; lead: boolean }> {
  const out: Record<string, Plan> = {};
  list.forEach((j) => { out[j.id] = { stops: routeOf(j), party: j.people.length, lead: j.grade === 'lead' }; });
  return out;
}

// ---------------------------------------------------------------------------------------------
// one journey
// ---------------------------------------------------------------------------------------------

function ageWords(age: string): string { return !age ? '' : /^\d/.test(age) ? 'Aged ' + age : 'Age: ' + age; }
function traveller(t: JourneyPerson, grade: string): string {
  const p = P(t.person.id), when = u.whenOf(t.person.id, t.person.years), rel = relOf(t.person.id), doing = [ageWords(t.age), ROLE_WORD[t.role] || ''].filter(Boolean).join(' · ');
  const inner = (p ? u.avatar(p) : '') + '<span class="jr-trav-t"><b>' + esc(p ? p.name : t.person.name) + '</b>' +
    (when ? '<span class="jr-trav-y">' + esc(when) + '</span>' : '') + (rel ? '<span class="jr-trav-r">' + esc(cap(rel)) + '</span>' : '') +
    (doing ? '<span class="jr-trav-a">' + esc(doing) + '</span>' : '') + (t.note ? '<span class="jr-trav-n">' + esc(t.note) + '</span>' : '') +
    (t.grade && t.grade !== grade && GRADE_WORD[t.grade] ? '<span class="jr-trav-g">' + gradePill(t.grade) + '<span class="sr"> that this person was on the journey</span></span>' : '') + '</span>';
  return '<li>' + (p ? '<a class="jr-trav ' + u.sideClass(p) + '" href="#p-' + esc(p.id) + '">' + inner + '</a>' : '<div class="jr-trav">' + inner + '</div>') + '</li>';
}
/* the stops are in the order the record gives them, the order of travel, each with its date as written: never sorted, never remarked on */
function stopLine(s: RouteStop): string {
  const when = s.role === 'via' ? s.date : s.date || 'date not known';
  return '<li class="jr-stop ' + s.role + '"><span class="jr-stop-k">' + ROLE_SAY[s.role] + '</span><span class="jr-stop-t"><b>' + esc(s.place.name) + '</b>' +
    (when ? '<span class="jr-stop-d">' + esc(when) + '</span>' : '') + (s.note ? '<span class="jr-stop-n">' + esc(s.note) + '</span>' : '') + '</span></li>';
}
/* an end the record does not give is a line of its own, so the list never reads as if the journey began at its first stop */
function stopsHtml(j: Journey): string {
  const stops = routeOf(j);
  const none = (role: 'from' | 'to', date: string): string => '<li class="jr-stop ' + role + ' none"><span class="jr-stop-k">' + ROLE_SAY[role] + '</span><span class="jr-stop-t"><b>Place not known</b><span class="jr-stop-d">' + esc(date || 'date not known') + '</span></span></li>';
  return '<ol class="jr-stops">' + (j.from ? '' : none('from', j.depart.date)) + stops.map(stopLine).join('') + (j.to ? '' : none('to', j.arrive.date)) + '</ol>';
}
function paragraphs(text: string): string { return text.split(/\n{2,}/).map((t) => t.trim()).filter(Boolean).map((t) => '<p>' + esc(t).replace(/\n/g, '<br>') + '</p>').join(''); }

function journeyHtml(j: Journey, pictures: Media[]): string {
  const stops = routeOf(j), map = mappable(stops), how = journeyHow(j), when = journeyWhen(j), dated = journeyYear(j) !== null || !!j.depart.date || !!j.arrive.date;
  const facts: [string, string][] = [];
  if (how) facts.push(['How', esc(cap(how))]);
  if (j.route) facts.push(['Route', esc(j.route)]);
  if (j.event) {
    const href = u.safeUrl(j.event.url), years = j.event.from ? (j.event.to && j.event.to !== j.event.from ? j.event.from + '–' + j.event.to : String(j.event.from)) : '';
    facts.push(['Part of', '<b>' + esc(j.event.title) + '</b>' + (years ? ' <span class="jr-ev-y">' + esc(years) + '</span>' : '') + (j.event.summary ? '<span class="jr-ev-s">' + esc(j.event.summary) + '</span>' : '') +
      (href ? ' <a href="' + esc(href) + '" target="_blank" rel="noopener">Read more<span class="sr"> about ' + esc(j.event.title) + '</span> <span aria-hidden="true">↗</span></a>' : '')]);
  }
  const start = typeof A.start === 'function' ? A.start() : null, whose = start ? (A.startIsMe() ? 'you' : A.firstName(start)) : '';
  const figs: Media[] = [], cards = j.visits.map((e) => (typeof v.placeCard === 'function' ? v.placeCard(e, figs, { h: 'h3' }) : '')).join('');
  /* the pictures of the page, in the order shown, for the viewer: the journey's own, then those of the places to see */
  const thumbs = j.pictures.map((m, i) => '<button type="button" class="thumb" data-jr-pic="' + i + '" aria-label="Enlarge: ' + esc(m.caption || 'Picture') + '"><img src="' + esc(u.img(m)) + '" alt="' + esc(m.caption || '') + '" loading="lazy">' + (m.caption ? '<span>' + esc(m.caption) + '</span>' : '') + '</button>').join('');
  pictures.length = 0;
  j.pictures.forEach((m) => { pictures.push(m); });
  const base = pictures.length;
  figs.forEach((m) => { pictures.push(m); });
  return '<div class="wrap jr"><div class="jr-top">' + (typeof A.startSwitcher === 'function' ? A.startSwitcher() : '') + '<p class="jr-back"><a href="#journeys"><span aria-hidden="true">←</span> All journeys</a></p></div>' +
    '<header class="page-h jr-h"><p class="eyebrow">' + esc(journeyKind(j) + ' · ' + (dated ? when : 'date not known')) + '</p><h1' + (j.title.length > 48 ? ' class="long"' : '') + '>' + esc(j.title) + '</h1>' +
    '<p class="jr-line">' + esc(journeyRoute(j)) + (how ? ' <span>' + esc(how) + '</span>' : '') + '</p></header>' +
    '<div class="jr-main' + (map ? ' has-map' : '') + '">' + (map ? mapBox(j.id, saidOf(stops)) : '') +
    '<section class="jr-way" aria-labelledby="jr-way-h"><h2 class="h3" id="jr-way-h">The way</h2>' + stopsHtml(j) +
    (facts.length ? '<dl class="facts jr-facts">' + facts.map((r) => '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>').join('') + '</dl>' : '') + '</section></div>' +
    (j.summary ? '<section class="jr-sec jr-sum" aria-label="What happened">' + paragraphs(j.summary) + '</section>' : '') +
    '<section class="jr-sec" aria-labelledby="jr-ev-h"><h2 class="h3" id="jr-ev-h">How it is known</h2><div class="jr-known">' + (gradePill(j.grade) || '<span class="note">Not graded yet.</span>') +
    (j.evidence ? paragraphs(j.evidence) : '<p class="note">The record does not say how this journey is known.</p>') + '</div></section>' +
    '<section class="jr-sec" aria-labelledby="jr-who-h"><h2 class="h3" id="jr-who-h">Who travelled <span class="jr-n">' + j.people.length + '</span></h2>' +
    (j.people.length ? '<ul class="jr-travs">' + j.people.map((t) => traveller(t, j.grade)).join('') + '</ul>' + (whose && j.people.some((t) => relOf(t.person.id)) ? '<p class="note">Each is named with what they are to ' + esc(whose) + '.</p>' : '')
      : '<p class="note">Nobody in the record is named on this journey yet.</p>') + '</section>' +
    '<section class="jr-sec" aria-labelledby="jr-doc-h"><h2 class="h3" id="jr-doc-h">The documents</h2>' +
    (j.sources.length ? '<ol class="srclist">' + j.sources.map((s) => v.srcItem(s)).join('') + '</ol>' : '<p class="note">No document is on record for this journey yet: no passenger list, manifest or letter has been found.</p>') + '</section>' +
    (thumbs ? '<section class="jr-sec" aria-labelledby="jr-pic-h"><h2 class="h3" id="jr-pic-h">Pictures</h2><div class="jr-pics">' + thumbs + '</div></section>' : '') +
    (cards ? '<section class="jr-sec" aria-labelledby="jr-see-h" data-jr-figs="' + base + '"><h2 class="h3" id="jr-see-h">Objects and places to see</h2><div class="sto-places">' + cards + '</div></section>' : '') +
    (j.chapters.length ? '<section class="jr-sec sto-of" aria-labelledby="jr-sto-h"><h2 class="h3" id="jr-sto-h">' + (j.chapters.length === 1 ? 'The story that tells it' : 'The stories that tell it') + '</h2><ul>' +
      j.chapters.map((c) => '<li><a href="#s-' + esc(c.slug) + '">' + esc(c.title) + '</a>' + (c.kicker ? '<span>' + esc(c.kicker) + '</span>' : '') + '</li>').join('') + '</ul></section>' : '') +
    '</div>';
}

/* What a journey's page reads of the record beyond the journey itself: its travellers, whom its places to see concern
   and the pictures of those places, and who is in the pictures, for the viewer. */
function ready(j: Journey): Promise<void> {
  return needDrawing([{ people: j.people.map((t) => t.person.id) }, ...j.pictures.map((m) => ({ hero: m.id }))], { places: j.visits.map((entry) => ({ entry })), pictures: Object.fromEntries(j.pictures.map((m) => [m.id, m])) });
}

v.journey = (id, seq) => {
  sweep();
  u.whileLoading(u.main, 'Opening the journey…', journeysApi.get(id).then((j) => (j ? ready(j).then(() => j) : j)), { shape: 'lines', count: 6 }).then((j) => {
    if (!A.current(seq)) return;
    if (!j) { u.problem('Journey not found', { message: 'There is no journey at this address. It may have been renamed or taken out of the record.' }, null); return; }
    const pictures: Media[] = [];
    u.show(journeyHtml(j, pictures));
    const root = u.main.querySelector<HTMLElement>('.jr');
    if (!root) return;
    if (typeof A.bindStartSwitcher === 'function') A.bindStartSwitcher(root);
    root.addEventListener('click', (e) => {
      const pic = u.hit(e, '[data-jr-pic]');
      if (pic) { v.lightbox(pictures, Number(pic.dataset.jrPic)); return; }
      /* a picture on a place-to-see card: its number counts from where those cards' pictures begin */
      const fig = u.hit(e, '[data-fig]'), sec = fig ? fig.closest<HTMLElement>('[data-jr-figs]') : null;
      if (fig && sec) v.lightbox(pictures, Number(sec.dataset.jrFigs) + Number(fig.dataset.fig));
    });
    const plans: Record<string, Plan> = {};
    plans[j.id] = { stops: routeOf(j), party: j.people.length, lead: j.grade === 'lead' };
    drawRoutes(root, plans, () => A.current(seq));
    u.title(j.title);
  }, (e: StoreError) => { if (A.current(seq)) u.problem('This journey could not be opened', e, () => { A.route(); }); });
};

// ---------------------------------------------------------------------------------------------
// every journey
// ---------------------------------------------------------------------------------------------

function norm(s: string): string { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }
function haystack(j: JourneyBrief): string {
  return norm([j.title, j.vessel, j.from ? j.from.name : '', j.to ? j.to.name : ''].concat(j.via.map((p) => p.name), j.people.map((id) => { const p = P(id); return p ? p.name : ''; })).join(' | '));
}
function row(j: JourneyBrief): string {
  const how = journeyHow(j), who = journeyWho(j), a = j.depart.date, b = j.arrive.date;
  /* the dates as written, when the record has more than the year the group already says */
  const dates = a && b && a !== b ? a + ' to ' + b : a || b, year = journeyYear(j);
  return '<li><a class="jr-row" href="#journey-' + esc(encodeURIComponent(j.id)) + '"><span class="jr-row-w">' + esc(year === null ? (dates || 'No date') : journeyWhen(j)) + '</span>' +
    '<span class="jr-row-t"><b>' + esc(j.title) + '</b><span class="jr-row-r">' + esc(journeyRoute(j)) + (how ? ' <i>' + esc(how) + '</i>' : '') + '</span>' +
    (who || (dates && year !== null && dates !== String(year)) ? '<span class="jr-row-p">' + esc([who, year !== null && dates !== String(year) ? dates : ''].filter(Boolean).join(' · ')) + '</span>' : '') + '</span>' +
    (GRADE_WORD[j.grade] && j.grade !== 'confirmed' ? gradePill(j.grade) : '') + '</a></li>';
}
/* Rows asked for at a time, and when a century far down the list is jumped to; a search's length (the API's). */
const PAGE = 100, PAGE_MOST = 200, QUERY_MOST = 200;
v.journeys = (seq) => {
  const f: JourneysFilter = st.jf = { q: '', all: false, ...st.jf };
  const start = typeof A.start === 'function' ? A.start() : null, whose = start ? (A.startIsMe() ? 'Your' : A.firstName(start) + '’s') : '';
  u.show('<div class="wrap jr jr-all"><div class="tm-top">' + (typeof A.startSwitcher === 'function' ? A.startSwitcher() : '') +
    '<div class="page-h"><p class="jr-back"><a href="#times"><span aria-hidden="true">←</span> Places and times</a></p><h1>Journeys</h1><p>Moves, crossings and migrations on record: who went, from where to where, how, and how it is known.</p></div></div>' +
    '<div class="pf jr-pf"><div class="pf-main"><div class="pf-f pf-q"><label for="jr-q">Search</label><input id="jr-q" type="search" placeholder="A ship, a place or a name"' + (st.api ? ' maxlength="' + QUERY_MOST + '"' : '') + ' value="' + esc(f.q) + '"></div>' +
    (start ? '<div class="pf-f"><span class="jr-pf-l" id="jr-whose-l">Whose journeys</span><div class="seg jr-seg" role="group" aria-labelledby="jr-whose-l"><button type="button" data-all="0" aria-pressed="' + !f.all + '">' + esc(whose) + ' family</button><button type="button" data-all="1" aria-pressed="' + f.all + '">Everyone</button></div></div>' : '') + '</div></div>' +
    '<p class="note jr-count" id="jr-count" role="status"></p><div id="jr-list"></div></div>');
  const root = u.main.querySelector<HTMLElement>('.jr-all');
  if (!root) return;
  if (typeof A.bindStartSwitcher === 'function') A.bindStartSwitcher(root);
  const box = u.el('jr-list'), count = u.el('jr-count'), search = u.el('jr-q', HTMLInputElement);
  const alive = (): boolean => A.current(seq) && box.isConnected;
  /* what the list says of itself, and its rows as far as they are held; `asked` goes up when the question changes, and
     an answer to an earlier one is dropped */
  let head: JourneyListing | null = null, rows: JourneyBrief[] = [], asked = 0, reading = false;
  const question = (offset: number, limit: number): JourneyQuestion => ({ family: !!start && !f.all, leads: !!st.showLeads, q: f.q.trim(), offset, limit });
  /* the read-only build holds every journey and everyone, and answers itself */
  let built: JourneyBrief[] | null = null, fam: Set<string> | null = null;
  const found = new Map<JourneyBrief, string>();
  function here(all: JourneyBrief[]): JourneyListing {
    const q = norm(f.q.trim()), state = searchedAs(q), mine = fam;
    const matches = (j: JourneyBrief): boolean => { if (!q) return true; let text = found.get(j); if (text === undefined) found.set(j, (text = haystack(j))); return text.indexOf(q) >= 0 || text.indexOf(state) >= 0; };
    return listingOf(all, mine ? (j) => j.people.some((id) => mine.has(id)) : null, matches, !f.all);
  }
  function got(r: JourneyListing): void { head = r; rows = r.journeys; draw(); }
  function failed(e: StoreError): void {
    box.innerHTML = '<p class="field-err" role="alert">The journeys could not be read: ' + esc(e.message || 'something went wrong') + ' <button type="button" class="btn quiet small" id="jr-retry">Try again</button></p>';
    u.el('jr-retry').addEventListener('click', () => { A.route(); });
  }
  function read(): void {
    const n = ++asked;
    reading = false;
    if (built) { got(here(built)); return; }
    const coming = st.api ? journeysApi.page(question(0, PAGE)) : journeysApi.list().then((all) => { built = all; fam = startFamily(); return here(all); });
    u.whileLoading(box, 'Finding the journeys…', coming, { shape: 'rows', count: 8 }).then((r) => { if (n === asked && alive()) got(r); }, (e: StoreError) => { if (n === asked && alive()) failed(e); });
  }
  /* reads on until the row at `at` is held; false when the question has changed meanwhile */
  function reach(at: number, size: number): Promise<boolean> {
    const n = asked;
    const step = (): Promise<boolean> => {
      if (!head || n !== asked || !alive()) return Promise.resolve(false);
      if (rows.length > at || rows.length >= head.total) return Promise.resolve(true);
      return journeysApi.page(question(rows.length, size)).then((next) => {
        if (n !== asked || !alive()) return false;
        /* the record may have changed between two pages: nothing is listed twice */
        const had = new Set(rows.map((j) => j.id)), more = next.journeys.filter((j) => !had.has(j.id));
        head = next; rows = rows.concat(more);
        return more.length ? step() : true;
      });
    };
    return step();
  }
  /* the rows from `at` on, then `then`; a failure is said under the list, which keeps what it has */
  function readOn(at: number, size: number, coming: (p: Promise<boolean>) => Promise<boolean>, then: () => void): void {
    if (reading) return;
    reading = true;
    const n = asked;
    coming(reach(at, size)).then((ok) => { if (!ok) return; reading = false; draw(); then(); }, (e: StoreError) => {
      if (n !== asked || !alive()) return;
      reading = false; draw();
      const more = u.$('jr-more');
      if (more) more.insertAdjacentHTML('beforeend', ' <span class="field-err" role="alert">The journeys could not be read: ' + esc(e.message || 'something went wrong') + '</span>');
    });
  }
  function draw(): void {
    const r = head;
    if (!r) return;
    const everyone = r.everyone, q = f.q.trim();
    root?.querySelectorAll<HTMLElement>('[data-all]').forEach((b) => { b.setAttribute('aria-pressed', String((b.dataset.all === '1') === everyone)); });
    if (!r.all) { count.textContent = ''; box.innerHTML = '<p class="note">No journey is on record yet.</p>'; return; }
    /* a family with no journey of its own on record is shown everyone's rather than an empty page */
    const said = (r.total === r.all ? plural(r.all, 'journey', 'journeys') : r.total + ' of ' + plural(r.all, 'journey', 'journeys')) +
      (start && !f.all && !r.inFamily ? '. None is of ' + whose.toLowerCase() + ' family, so everyone’s are shown' : '') + '.';
    if (count.textContent !== said) count.textContent = said;
    if (!r.total) {
      box.innerHTML = '<p class="note">No journey matches' + (q ? ' “' + esc(q) + '”' : '') + (everyone ? '.' : ' in ' + esc(whose.toLowerCase()) + ' family.') +
        ' <button type="button" class="btn quiet small" data-clear="1">' + (q ? 'Clear the search' : 'Show everyone’s') + '</button></p>';
      return;
    }
    /* a long list gets a way down it: one button for each century that has journeys, and one for the undated */
    const jumps = jumpsOf(r.decades);
    box.innerHTML = (r.total > 30 && jumps.length > 2 ? '<nav class="jr-jump" aria-label="Go to a century">' + jumps.map((x) => '<button type="button" class="btn quiet small" data-jump="' + x.id + '">' + esc(x.label) + '</button>').join('') + '</nav>' : '') +
      groupsOf(r.decades, rows).map((g) => '<section class="jr-dec" aria-labelledby="jr-dec-' + g.id + '"><h2 id="jr-dec-' + g.id + '" tabindex="-1">' + esc(g.title) + ' <span class="jr-n">' + g.count + '</span></h2>' +
      (g.id === 'undated' ? '<p class="note">On record without a year, so they are not on the globe of Places and times.</p>' : '') + '<ul class="jr-rows">' + g.rows.map(row).join('') + '</ul></section>').join('') +
      (rows.length < r.total ? '<p id="jr-more" style="margin-top:14px"><button type="button" class="btn quiet" id="jr-more-btn">Show the next ' + Math.min(PAGE, r.total - rows.length) + '</button></p>' : '');
  }
  search.addEventListener('input', u.debounce(() => { f.q = search.value; read(); }, st.api ? 250 : 140));
  root.addEventListener('click', (e) => {
    const b = u.hit(e, '[data-all]');
    if (b) { f.all = b.dataset.all === '1'; read(); return; }
    if (u.hit(e, '#jr-more-btn')) {
      const from = rows.length;
      /* the first of the new rows takes the focus; the page stays where it is */
      readOn(from, PAGE, (p) => u.whileLoading(u.el('jr-more'), 'Finding the journeys…', p), () => { box.querySelectorAll<HTMLElement>('.jr-row')[from]?.focus({ preventScroll: true }); });
      return;
    }
    const jump = u.hit(e, '[data-jump]');
    if (jump) {
      const id = jump.dataset.jump || '', go = (): void => {
        const to = u.$('jr-dec-' + id);
        if (to) { to.scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' }); to.focus({ preventScroll: true }); }
      };
      if (u.$('jr-dec-' + id)) { go(); return; }
      const at = head ? jumpsOf(head.decades).find((x) => x.id === id)?.at : undefined;
      if (at === undefined || reading) return;
      u.busy(jump, true, 'Finding…');
      readOn(at, PAGE_MOST, (p) => p, go);
      return;
    }
    if (u.hit(e, '[data-clear]')) { if (f.q.trim()) { f.q = ''; search.value = ''; } else f.all = true; read(); search.focus(); }
  });
  read();
  u.title('Journeys');
};

// ---------------------------------------------------------------------------------------------
// one person's journeys (for the profile and the life view)
// ---------------------------------------------------------------------------------------------

function ofHtml(personId: string, list: JourneyBrief[]): string {
  const mine = list.filter((j) => j.people.indexOf(personId) >= 0);
  if (!mine.length) return '';
  return '<h2 class="h3">' + (mine.length === 1 ? 'A journey' : 'Journeys') + '</h2><ul class="jr-lines">' + mine.map((j) => {
    const how = journeyHow(j, true), others = j.people.length - 1;
    return '<li><a href="#journey-' + esc(encodeURIComponent(j.id)) + '"><span class="jr-lines-w">' + esc(journeyWhen(j)) + '</span><span class="jr-lines-t"><b>' + esc(journeyRoute(j, true)) + (how ? '<span class="jr-lines-h">, ' + esc(how) + '</span>' : '') + '</b>' +
      '<span class="jr-lines-s">' + esc(j.title + (others > 0 ? ' · with ' + plural(others, 'other', 'others') : '')) + '</span></span></a></li>';
  }).join('') + '</ul>';
}
/* blocks written before the journeys had been read: filled in when they arrive, wherever on the page they are by then */
const waiting = new Set<string>();
let watch: MutationObserver | null = null, watchTimer = 0;
function fillBlocks(): void {
  u.main.querySelectorAll<HTMLElement>('section[data-journeys-of]:not([data-jr-filled])').forEach((s) => {
    const id = s.dataset.journeysOf || '', list = journeysApi.ofPersonNow(id);
    if (!list) return;
    const html = ofHtml(id, list);
    s.dataset.jrFilled = '1';
    if (html) { s.innerHTML = html; s.hidden = false; }
  });
}
v.journeysOf = (personId) => {
  const list = journeysApi.ofPersonNow(personId);
  if (list) { const html = ofHtml(personId, list); return html ? '<section class="jr-of" data-journeys-of="' + esc(personId) + '" data-jr-filled="1">' + html + '</section>' : ''; }
  if (!waiting.has(personId)) {
    waiting.add(personId);
    journeysApi.ofPerson(personId).then(() => {
      waiting.delete(personId);
      fillBlocks();
      /* a block that is put on the page a moment after the answer (its page was still being put together) is filled then */
      if (watch) watch.disconnect();
      const w = watch = new MutationObserver(fillBlocks);
      w.observe(u.main, { childList: true, subtree: true });
      clearTimeout(watchTimer);
      watchTimer = window.setTimeout(() => { w.disconnect(); if (watch === w) watch = null; }, 15000);
    }, () => { waiting.delete(personId); });
  }
  return '<section class="jr-of" data-journeys-of="' + esc(personId) + '" hidden></section>';
};

addRoute({ match: 'journeys', view: (n) => { v.journeys(n); }, nav: 'times', static: true });
addRoute({ match: /^journey-(.+)$/, view: (n, m) => { let id = m ? m[1] : ''; try { id = decodeURIComponent(id); } catch { /* the address is taken as it is */ } v.journey(id, n); }, nav: 'times', static: true });
