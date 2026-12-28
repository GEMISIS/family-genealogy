/* The timeline under the globe of "Places and times" (times.ts mounts it in place of the long list by era it had).

   - The Timeline only. (The list "Every place the family has lived" was a second tab here; it was taken off the
     page. The globe still marks those places, and a mark's card says who lived there.)
   - The Timeline: a bar of eras (timeline-data.ts ERAS) as a tab list. Only the chosen era is drawn. The era
     follows the globe's year (`year`, called by times.ts whenever the year changes: it never moves the focus,
     and says the new era once, politely, when the year comes to rest in it) and drives it (choosing an era moves
     the year to the era's first year; so do the buttons for the era before and after, and "Go to year").
   - Inside an era, in year order: the landmarks (timeline-data.ts `chooseMarks` says which), each an article
     with its years, what it was, where, a button to show it on the globe and what it meant for the family then;
     between them the family's own events, decade by decade, each decade a disclosure with its count (the busiest
     three open at first), each event one line that sets the globe's year when chosen. The rest of the events
     that touched the family are under "More from these years".
   - The page has the counts of every year already (family-table.ts), so an era and its decades are drawn at once. The
     lines of the decades that are open are asked for together (family-api.ts `first`), when the year has come to rest
     in the era; the rest of a decade 200 at a time, when somebody asks for all of it.
   - Filters (family events, history, wars, journeys) and which decades are open are kept for the visit.
   - The bar of eras stays in sight under the header while an era is read; a small button goes back to the globe
     once it is out of sight.

   Links to people are written `#p-<id>` (nav.ts turns them into clean paths in API mode). */
import { A, st, u } from './core.ts';
import { nav } from './nav.ts';
import { timesApi } from './times-api.ts';
import type { Battle, Conflict } from './times-api.ts';
import { countryName, regionName, townOf } from './places.ts';
import type { PlaceNames } from './places.ts';
import { EVENTS_PAGE, familyApi } from './family-api.ts';
import type { EventKinds, FamilyJourney } from './family-api.ts';
import type { FamilyTable } from './family-table.ts';
import { journeyRoute } from './journey.ts';
import { iconFor, lifeIcon } from './life-icons.ts';
import { serviceExtras, serviceRow } from './service.ts';
import type { HistoricalEvent } from './times-api.ts';
import type { ServiceEntry, ServiceView, Source, StoreError, War } from './types.ts';
import {
  balanceLine, battlesNamed, busiest, conflictOfWar, fateOf, oppositePairs, pairWords, serviceShort, sidesView, chooseMarks, decadesOf, entriesFor, eraAt, erasFor, familyLine, inEra, isWarOf, journeysIn, leadEntry, yearsSaid,
} from './timeline-data.ts';
import type { Decade, Era, FamEvent, Mark, MarkEvent, SideCol, SideLine, SidesView, YearCounts } from './timeline-data.ts';

/** What the page does for the timeline. */
export interface TimelineHost {
  /** the year the globe is at */
  year(): number;
  /** moves the year (a row, an era, "Go to year"): the globe follows, the page does not scroll */
  setYear(y: number): void;
  /** a landmark on the globe: its year (or its war, chosen as the scrubber's bands choose one), turned to its place, and the globe brought into view */
  show(o: { year: number; cc: string | null; rg: string | null; war: string | null; at?: [number, number] }): void;
  /** unproven leads shown or not (the viewer's choice; the page draws everything again) */
  leads(on: boolean): void;
}
/** What the page knows, handed over whenever it changes. */
export interface TimelineData {
  lo: number;
  hi: number;
  now: number;
  /** the family's numbers in every year */
  family: FamilyTable;
  /** people of the family with no birth year */
  undated: number;
  history: HistoricalEvent[];
  service: ServiceView | null;
  svcError: string;
  /** the journeys of the family (null when they could not be read), and how many have no date */
  journeys: FamilyJourney[] | null;
  noDate: number;
  names: PlaceNames;
  hasGlobe: boolean;
  leads: boolean;
  /** the only people who can have stood against a close relative in a war (null: everyone is held) */
  kin: ReadonlySet<string> | null;
}
/** The timeline of one visit. */
export interface Timeline {
  draw(d: TimelineData): void;
  year(y: number): void;
}

type Filter = 'fam' | 'hist' | 'war' | 'jour';
const FILTERS: [Filter, string][] = [['fam', 'Family events'], ['hist', 'History'], ['war', 'Wars'], ['jour', 'Journeys']];
/* kept for the visit: the filters, the part shown, and the decades opened or closed by hand */
const KEY = 'fh.tl';
interface Kept { off: Filter[]; view: 'time' | 'places'; dec: Record<string, boolean> }
function kept(): Kept {
  try { const j: unknown = JSON.parse(sessionStorage.getItem(KEY) || 'null'); if (j && typeof j === 'object') { const k = j as Partial<Kept>; return { off: Array.isArray(k.off) ? k.off.filter((x): x is Filter => FILTERS.some((f) => f[0] === x)) : [], view: k.view === 'places' ? 'places' : 'time', dec: k.dec && typeof k.dec === 'object' ? k.dec : {} }; } } catch { /* private mode */ }
  return { off: [], view: 'time', dec: {} };
}
const K: Kept = kept();
function keep(): void { try { sessionStorage.setItem(KEY, JSON.stringify(K)); } catch { /* private mode */ } }

/* how many lines a decade shows before "Show all" */
const ROWS = 12;
const KIND_WORD: Record<string, string> = { war: 'War', migration: 'Migration', settlement: 'Settlement', epidemic: 'Epidemic', law: 'Law', disaster: 'Disaster', politics: 'Politics', economy: 'Economy', religion: 'Religion', other: 'Event' };
const ROW_WORD: Record<FamEvent['kind'], string> = { birth: 'born', marriage: 'married', death: 'died', move: 'living in', journey: 'journey' };
const COUNT_WORD: Record<FamEvent['kind'], [string, string]> = { birth: ['birth', 'births'], marriage: ['marriage', 'marriages'], death: ['death', 'deaths'], move: ['new home', 'new homes'], journey: ['journey', 'journeys'] };
const ICON = {
  prev: '<svg viewBox="0 0 12 12" width="13" height="13" aria-hidden="true"><path d="M8 1.5 3.5 6 8 10.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  next: '<svg viewBox="0 0 12 12" width="13" height="13" aria-hidden="true"><path d="M4 1.5 8.5 6 4 10.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  up: '<svg viewBox="0 0 12 12" width="13" height="13" aria-hidden="true"><path d="M1.5 8 6 3.5 10.5 8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  globe: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M1.8 8h12.4M8 1.8c-2.2 2.4-2.2 10 0 12.4M8 1.8c2.2 2.4 2.2 10 0 12.4" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>',
  war: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4l12 12M14.4 17.6l3.2-3.2M16 16l3.5 3.5"/><path d="M20 4 8 16M9.6 17.6l-3.2-3.2M8 16l-3.5 3.5"/></svg>',
  hist: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 20.5V4.5h10l4 4v12z"/><path d="M15 4.5v4h4M8.5 12h7M8.5 15.5h7"/></svg>',
};

const esc = u.esc;
function plural(n: number, one: string, many: string): string { return n.toLocaleString('en-US') + ' ' + (n === 1 ? one : many); }
/* the first two sentences of a summary */
function sentences(s: string, n = 2): string { const parts = s.replace(/([.!?])\s+(?=[A-Z“"(])/g, '$1\u0001').split('\u0001'); return parts.slice(0, n).join(' '); }
/* what a line of an event takes; and how long the year rests before an era's lines are asked for (one that is passed
   through on the way to another is not), or how long at most after it was entered, when the year keeps moving (Play) */
const ROW_PX = 28.3, REST = 220, REST_MOST = 900;

/** Mounts the timeline in `box` (its content is replaced) for one visit of the page. */
export function timeline(box: HTMLElement, host: TimelineHost): Timeline {
  let D: TimelineData | null = null, eras: Era[] = [], shown = -1, year = 0, said = -1, sayTimer = 0, askTimer = 0, chosen = false, asking: { by: number; go: () => void } | null = null;
  /* the lines read, by the stretch of years and what was asked for: the first few of it, or as many as have been read of all */
  const rowsHeld = new Map<string, { events: FamEvent[]; all: boolean }>();
  const markCache = new Map<number, { major: Mark<LandEvent>[]; more: Mark<LandEvent>[] }>();
  let rowsByYear = new Map<number, HTMLElement[]>();
  const nowMarks: HTMLElement[] = [];

  interface LandEvent extends MarkEvent { summary: string; url: string; synthetic?: boolean }

  box.innerHTML = '<section class="tl" id="tl" aria-label="Under the globe">' +
    /* the timeline alone: the list of every place the family has lived is no longer shown under the globe (the
       globe still marks those places, and each mark's card says who lived there) */
    '<div class="tl-p" id="tl-p-time">' +
    '<div class="tl-bar" id="tl-bar"><div class="tl-eras" id="tl-eras" role="tablist" aria-label="Eras"></div></div>' +
    '<div class="tl-tools"><div class="tl-steps"><button type="button" class="btn quiet small" id="tl-prev">' + ICON.prev + '<span>Earlier era</span></button><button type="button" class="btn quiet small" id="tl-next"><span>Later era</span>' + ICON.next + '</button></div>' +
    '<form class="tl-go" id="tl-go" novalidate><label for="tl-go-y">Go to year</label><input id="tl-go-y" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" placeholder="1850"><button type="submit" class="btn quiet small">Go</button><span class="tl-go-err" id="tl-go-err" role="alert"></span></form>' +
    '<div class="tl-filters" role="group" aria-label="Show on the timeline">' + FILTERS.map((f) => '<button type="button" class="tl-chip k-' + f[0] + '" data-filter="' + f[0] + '" aria-pressed="true"><i aria-hidden="true"></i>' + f[1] + '</button>').join('') + '</div></div>' +
    '<div class="tl-era" id="tl-panel" role="tabpanel" tabindex="-1"></div>' +
    '<div class="tl-foot" id="tl-foot"></div></div>' +
    '<p class="sr" role="status" id="tl-status"></p>' +
    '<button type="button" class="tl-back" id="tl-back" hidden>' + ICON.up + '<span>Back to the globe</span></button></section>';
  const el = (id: string): HTMLElement => u.el(id);
  const panel = el('tl-panel'), bar = el('tl-eras'), foot = el('tl-foot'), back = el('tl-back');

  /* ---------- tabs: the ARIA pattern (only the chosen tab in the tab order; arrows, Home and End move and choose) ---------- */
  function tabKeys(list: HTMLElement, choose: (t: HTMLElement) => void): void {
    list.addEventListener('keydown', (e) => {
      const tabs = Array.from(list.querySelectorAll<HTMLElement>('[role=tab]')), i = tabs.findIndex((t) => t === document.activeElement);
      if (i < 0) return;
      let j = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % tabs.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i + tabs.length - 1) % tabs.length;
      else if (e.key === 'Home') j = 0;
      else if (e.key === 'End') j = tabs.length - 1;
      if (j < 0) return;
      e.preventDefault(); tabs[j].focus(); choose(tabs[j]);
    });
    list.addEventListener('click', (e) => { const t = u.hit(e, '[role=tab]'); if (t) choose(t); });
  }
  tabKeys(bar, (t) => { const i = +(t.dataset.era || 0); chooseEra(i); });

  /* ---------- the era: chosen here, or followed from the year ---------- */
  function chooseEra(i: number): void {
    const e = eras[i];
    if (!e) return;
    chosen = true;
    if (eraAt(eras, host.year()) !== i) host.setYear(e.from); /* the page calls `year`, which shows it */
    else if (shown !== i) showEra(i);
    said = i; chosen = false;
  }
  el('tl-prev').addEventListener('click', () => { chooseEra(Math.max(0, shown - 1)); });
  el('tl-next').addEventListener('click', () => { chooseEra(Math.min(eras.length - 1, shown + 1)); });
  el('tl-go').addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = u.el('tl-go-y', HTMLInputElement), err = el('tl-go-err'), y = Number(inp.value.trim());
    if (!D) return;
    if (!/^\d{3,4}$/.test(inp.value.trim()) || y < D.lo || y > D.hi) { err.textContent = 'Choose a year from ' + D.lo + ' to ' + D.hi + '.'; inp.setAttribute('aria-invalid', 'true'); return; }
    err.textContent = ''; inp.removeAttribute('aria-invalid');
    said = eraAt(eras, y);
    host.setYear(y);
    reveal(y);
  });
  /* the decade of a year opened, and its first line of that year (or the decade) brought into view */
  function reveal(y: number): void {
    const d = panel.querySelector<HTMLElement>('.tl-dec[data-from="' + Math.max(Math.floor(y / 10) * 10, eras[shown] ? eras[shown].from : 0) + '"]');
    if (!d) { panel.scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' }); return; }
    openDec(d, true).then(() => { if (!d.isConnected) return; const row = (rowsByYear.get(y) || [])[0] || d; row.scrollIntoView({ block: 'center', behavior: u.reduced() ? 'auto' : 'smooth' }); });
  }
  /* the filters */
  box.querySelectorAll<HTMLElement>('[data-filter]').forEach((b) => { b.setAttribute('aria-pressed', String(K.off.indexOf(b.dataset.filter as Filter) < 0)); });
  box.addEventListener('click', (e) => {
    const f = u.hit(e, '[data-filter]');
    if (f) {
      const k = f.dataset.filter as Filter, on = K.off.indexOf(k) >= 0;
      K.off = on ? K.off.filter((x) => x !== k) : K.off.concat(k); keep();
      f.setAttribute('aria-pressed', String(on));
      if (shown >= 0) showEra(shown, true);
      return;
    }
    const dec = u.hit(e, '[data-dec]');
    if (dec) { const s = dec.closest<HTMLElement>('.tl-dec'); if (s) { const open = dec.getAttribute('aria-expanded') !== 'true'; openDec(s, open); K.dec[eraKey() + ':' + s.dataset.from] = open; keep(); } return; }
    const all = u.hit(e, '[data-allrows]');
    if (all) { const s = all.closest<HTMLElement>('.tl-dec'); if (s) readOn(s); return; }
    if (u.hit(e, '[data-tlagain]')) { askOpen(0); return; }
    const more = u.hit(e, '[data-morenames]');
    if (more) { const rest = more.nextElementSibling; if (rest instanceof HTMLElement) { rest.hidden = false; more.remove(); const a = rest.querySelector<HTMLElement>('a'); if (a) a.focus(); } return; }
    const show = u.hit(e, '[data-show]');
    if (show) { host.show({ year: +(show.dataset.year || 0), cc: show.dataset.cc || null, rg: show.dataset.rg || null, war: show.dataset.show || null }); return; }
    const yb = u.hit(e, '[data-tlyear]');
    if (yb) { host.setYear(+(yb.dataset.tlyear || 0)); return; }
    /* a line chosen anywhere but its links: its year */
    const row = u.hit(e, '.tl-row');
    if (row && !u.hit(e, 'a')) { host.setYear(+(row.dataset.y || 0)); return; }
    if (u.hit(e, '#tl-back')) { const card = u.$('tm-card'); if (card) { card.scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' }); const r = u.$('tm-range'); if (r) r.focus({ preventScroll: true }); } }
  });
  box.addEventListener('change', (e) => { const c = e.target; if (c instanceof HTMLInputElement && c.id === 'tl-leads') host.leads(c.checked); });

  /* ---------- drawing ---------- */
  function eraKey(): string { return eras[shown] ? eras[shown].id : ''; }
  function nameOf(cc: string, rg: string): string { const n = D ? D.names : undefined; return rg ? regionName(cc, rg, n) : countryName(cc, n); }
  function areaName(cc: string | null, rg: string | null): string { if (!cc) return 'Many countries'; return rg ? nameOf(cc, rg) + (cc === 'US' ? '' : ', ' + nameOf(cc, '')) : nameOf(cc, ''); }
  function person(id: string): string { const p = st.P[id]; return p ? '<a href="#p-' + esc(id) + '">' + esc(p.name) + '</a>' : ''; }
  function off(f: Filter): boolean { return K.off.indexOf(f) >= 0; }
  /* the family's events of each year: all of them, or those the filters let through */
  function counted(d: TimelineData, filtered: boolean): YearCounts[] {
    const fam = !filtered || !off('fam'), jour = !filtered || !off('jour');
    return d.family.events.map(({ year: y, counts: c, leads }) => ({ year: y, leads, counts: { birth: fam ? c.birth : 0, marriage: fam ? c.marriage : 0, move: fam ? c.move : 0, death: fam ? c.death : 0, journey: jour ? c.journey - (d.leads ? 0 : leads) : 0 } }));
  }
  function asked(): EventKinds { return { not: off('fam') ? 'family' : off('jour') ? 'journeys' : '', leads: !!D && D.leads }; }

  function draw(d: TimelineData): void {
    D = d;
    CTX = { d, host };
    if (!CF && !cfAsked) { cfAsked = true; timesApi.conflicts().then((c) => { CF = c; if (box.isConnected && shown >= 0) showEra(shown, true); }, () => { CF = []; }); }
    markCache.clear();
    /* an era at the start with nobody alive, no event of the family and no war served in (the years before the first
       birth, when a war of the service records reaches further back) is left out; the next one then starts the record */
    eras = erasFor(d.lo, d.hi);
    const wars = d.service ? d.service.wars.filter(isWarOf) : [], all = counted(d, false);
    while (eras.length > 1 && !d.family.aliveIn(eras[0].from, eras[0].to) && !decadesOf(all, eras[0].from, eras[0].to).length && !wars.some((w) => w.from <= eras[0].to && (w.to ?? w.from) >= eras[0].from && entriesFor(d.service ? d.service.entries : [], w.id, d.leads).length)) eras.shift();
    const counts = eras.map((e) => d.family.aliveIn(e.from, e.to)), max = Math.max(1, ...counts);
    bar.innerHTML = eras.map((e, i) => '<button type="button" role="tab" id="tl-t-' + e.id + '" aria-controls="tl-panel" aria-selected="false" tabindex="-1" data-era="' + i + '">' +
      '<span class="tl-tab-t">' + esc(e.title) + '</span><span class="tl-tab-y">' + esc(yearsSaid(e.from, e.to, d.now)) + '</span>' +
      '<span class="tl-tab-n">' + plural(counts[i], 'alive', 'alive') + '</span><i class="tl-tab-bar" style="--w:' + (counts[i] / max).toFixed(3) + '" aria-hidden="true"></i></button>').join('');
    footHtml();
    const i = eraAt(eras, host.year());
    shown = -1; year = host.year();
    showEra(i < 0 ? 0 : i);
    if (said < 0) said = shown;
    sticky();
  }

  /* the landmarks and the rest of an era's events, with what each meant for the family */
  function marksOf(i: number): { major: Mark<LandEvent>[]; more: Mark<LandEvent>[] } {
    const had = markCache.get(i);
    if (had || !D) return had || { major: [], more: [] };
    const e = eras[i], d = D, S = d.service;
    const cands: LandEvent[] = d.history.filter((h) => inEra(h, e, d.lo)).map((h) => ({ id: h.id, title: h.title, kind: h.kind, from: h.from, to: h.to, country: h.country, region: h.region, importance: h.importance, war: h.war, summary: h.summary, url: h.url }));
    /* a war of the service records the shared timeline does not have is a landmark of its own */
    (S ? S.wars : []).forEach((w) => {
      if (!isWarOf(w) || cands.some((c) => c.war === w.id) || d.history.some((h) => h.war === w.id) || !inEra({ from: w.from, to: w.to ?? w.from }, e, d.lo)) return;
      cands.push({ id: 'war:' + w.id, title: w.label, kind: 'war', from: w.from, to: w.to ?? d.hi, country: null, region: null, importance: 2, war: w.id, summary: '', url: '', synthetic: true });
    });
    const marks: Mark<LandEvent>[] = cands.map((c) => {
      const wh = d.family.whereIn(c.from, c.to), here = c.country ? wh.places.filter((w) => w.cc === c.country && (!c.region || w.rg === c.region)).reduce((t, w) => t + w.n, 0) : wh.alive;
      return { e: c, alive: wh.alive, here, served: c.war && S ? entriesFor(S.entries, c.war, d.leads).length : 0 };
    });
    const out = chooseMarks(marks);
    markCache.set(i, out);
    return out;
  }

  function showEra(i: number, keepScroll?: boolean): void {
    if (!D || !eras[i]) { panel.innerHTML = ''; return; }
    const changed = shown !== i;
    shown = i;
    const e = eras[i], d = D, now = d.now;
    bar.querySelectorAll<HTMLElement>('[role=tab]').forEach((t, j) => { t.setAttribute('aria-selected', String(j === i)); t.tabIndex = j === i ? 0 : -1; });
    panel.setAttribute('aria-labelledby', 'tl-t-' + e.id);
    const tab = bar.querySelector<HTMLElement>('[data-era="' + i + '"]');
    if (tab && changed) { const l = tab.offsetLeft, r = l + tab.offsetWidth; if (l < bar.scrollLeft + 24 || r > bar.scrollLeft + bar.clientWidth - 24) bar.scrollTo({ left: Math.max(0, l - 32), behavior: u.reduced() ? 'auto' : 'smooth' }); }
    u.el('tl-prev', HTMLButtonElement).disabled = i <= 0; u.el('tl-next', HTMLButtonElement).disabled = i >= eras.length - 1;

    const wh = d.family.whereIn(e.from, e.to), marks = marksOf(i);
    const decs = decadesOf(counted(d, true), e.from, e.to), open = busiest(decs, 3);
    const major = marks.major.filter((m) => (isWar(m.e) ? !off('war') : !off('hist')));
    const more = marks.more.filter((m) => (isWar(m.e) ? !off('war') : !off('hist')));
    const every = decadesOf(counted(d, false), e.from, e.to), famN = every.reduce((t, x) => t + x.n, 0), jN = every.reduce((t, x) => t + x.counts.journey, 0);

    /* the landmarks and the decades in year order: a landmark before the family's lines of the decade it began in */
    const items: string[] = [];
    let mi = 0;
    const dFrom = Math.floor(e.from / 10) * 10;
    for (let dd = dFrom; dd <= e.to; dd += 10) {
      while (mi < major.length && Math.max(major[mi].e.from, e.from) < dd + 10) { items.push(markHtml(major[mi])); mi++; }
      const dec = decs.find((x) => Math.floor(x.from / 10) * 10 === dd);
      if (dec) items.push(decHtml(dec, K.dec[e.id + ':' + dec.from] ?? open.has(dec.from)));
    }
    while (mi < major.length) { items.push(markHtml(major[mi])); mi++; }

    const scroll = window.scrollY;
    panel.innerHTML = '<header class="tl-era-h"><h2 id="tl-era-h" tabindex="-1">' + esc(e.title) + ' <span class="tl-era-y">' + esc(yearsSaid(e.from, e.to, now)) + '</span></h2>' +
      '<p class="tl-era-s">' + esc(familyLine(wh.alive, wh.places, { cc: null, rg: null }, nameOf).replace(/ alive,/, ' alive in these years,').replace(/ alive\.$/, ' alive in these years.')) + '</p>' +
      '<p class="tl-era-k">' + [plural(marks.major.length, 'landmark', 'landmarks'), plural(famN - jN, 'family event', 'family events'), plural(jN, 'journey', 'journeys')].map((x) => '<span>' + x + '</span>').join('') + '</p></header>' +
      (items.length ? '<ol class="tl-track">' + items.join('') + '</ol>' : '<p class="note tl-none">' + (K.off.length ? 'Nothing to show with these filters.' : 'Nothing on record in these years.') + '</p>') +
      (more.length ? '<details class="tl-more"><summary>More from these years (' + more.length + ')</summary><ul class="tl-more-l">' + more.map(moreHtml).join('') + '</ul></details>' : '') +
      '<nav class="tl-pn" aria-label="Eras before and after">' + (eras[i - 1] ? '<button type="button" class="tl-pn-b prev" data-tlera="' + (i - 1) + '">' + ICON.prev + '<span><small>Earlier</small>' + esc(eras[i - 1].title) + '</span></button>' : '<span></span>') +
      (eras[i + 1] ? '<button type="button" class="tl-pn-b next" data-tlera="' + (i + 1) + '"><span><small>Later</small>' + esc(eras[i + 1].title) + '</span>' + ICON.next + '</button>' : '') + '</nav>';
    askOpen(changed && rowsHeld.size && !chosen ? REST : 0);
    indexRows();
    mark(year);
    /* drawn again in place (a filter, the data arriving): the page stays where it was */
    if (keepScroll || !changed) window.scrollTo({ top: scroll, behavior: 'auto' });
  }
  panel.addEventListener('click', (e) => { const b = u.hit(e, '[data-tlera]'); if (b) { chooseEra(+(b.dataset.tlera || 0)); const h = u.$('tl-era-h'); if (h) { h.focus({ preventScroll: true }); el('tl-bar').scrollIntoView({ block: 'start', behavior: u.reduced() ? 'auto' : 'smooth' }); } } });
  function isWar(e: LandEvent): boolean { return e.kind === 'war' || !!e.war; }

  function markHtml(m: Mark<LandEvent>): string {
    const e = m.e, d = D as TimelineData, war = isWar(e), id = 'tl-m-' + e.id.replace(/[^a-z0-9-]/gi, '-');
    const wh = d.family.whereIn(e.from, e.to), href = u.safeUrl(e.url);
    /* a landmark of the lesser kind (no service of the family, not of the first importance) is drawn smaller */
    const small = !m.served && e.importance < 3;
    const lines: string[] = ['<p>' + esc(familyLine(wh.alive, wh.places, { cc: e.country, rg: e.region }, nameOf)) + '</p>'];
    if (e.war && d.service) lines.push(servedHtml(e.war, d.service));
    const js = d.journeys && !off('jour') ? journeysIn(d.journeys, e.from, e.to, d.leads) : [];
    if (js.length) lines.push('<p><b>On the move:</b> ' + plural(js.length, 'journey', 'journeys') + ' began or ended in these years: ' + names(js.map((j) => '<a href="#journey-' + esc(encodeURIComponent(j.id)) + '">' + esc(j.title || journeyRoute(j, true)) + '</a>' + (j.grade === 'lead' ? ' (unproven lead)' : '')), small ? 1 : 3, 'journeys') + '</p>');
    const showAttrs = d.hasGlobe ? (e.war ? ' data-show="' + esc(e.war) + '" data-year="' + e.from + '"' : ' data-show="" data-year="' + e.from + '" data-cc="' + esc(e.country || '') + '" data-rg="' + esc(e.region || '') + '"') : '';
    return '<li class="tl-i tl-li-mark ' + (war ? 'k-war' : 'k-hist') + '"><article class="tl-mark imp-' + e.importance + (small ? ' small' : '') + '" aria-labelledby="' + id + '-h">' +
      '<span class="tl-dot" aria-hidden="true">' + (war ? ICON.war : ICON.hist) + '</span>' +
      '<p class="tl-mark-y">' + esc(yearsSaid(e.from, e.to, d.now)) + '</p>' +
      '<h3 class="tl-mark-h" id="' + id + '-h">' + esc(e.title) + '</h3>' +
      '<p class="tl-mark-w">' + esc([KIND_WORD[e.kind] || 'Event', e.synthetic ? '' : areaName(e.country, e.region)].filter(Boolean).join(' · ')) + '</p>' +
      (e.summary ? '<p class="tl-mark-s">' + esc(sentences(e.summary, small ? 1 : 2)) + '</p>' : '') +
      '<div class="tl-fam"><p class="tl-fam-h">The family then</p>' + lines.join('') + '</div>' +
      '<p class="tl-mark-a">' + (d.hasGlobe ? '<button type="button" class="btn quiet small"' + showAttrs + '>' + ICON.globe + 'Show on the globe<span class="sr">: ' + esc(e.title) + '</span></button>' : '') +
      (href ? '<a href="' + esc(href) + '" target="_blank" rel="noopener">Read more<span class="sr"> about ' + esc(e.title) + '</span> <span aria-hidden="true">↗</span></a>' : '') + '</p></article></li>';
  }
  /* "A, B, C and 4 more" with the rest behind a button */
  function names(list: string[], show: number, what: string): string {
    const a = list.filter(Boolean);
    if (a.length <= show + 1) return a.join(', ');
    return a.slice(0, show).join(', ') + ' <button type="button" class="linkish" data-morenames="1">and ' + (a.length - show) + ' more<span class="sr"> ' + what + '</span></button><span hidden>, ' + a.slice(show).join(', ') + '</span>';
  }
  /* who of the family served in a war, by side: the short form, with the button to the window (war-sides below) */
  function servedHtml(warId: string, S: ServiceView): string {
    const w: War | undefined = S.wars.find((x) => x.id === warId);
    return w ? sidesCard(w, entriesFor(S.entries, warId, true)) : '';
  }
  function moreHtml(m: Mark<LandEvent>): string {
    const e = m.e, d = D as TimelineData, href = u.safeUrl(e.url);
    return '<li class="' + (isWar(e) ? 'k-war' : 'k-hist') + '"><details><summary><span class="tl-more-y">' + esc(yearsSaid(e.from, e.to, d.now)) + '</span><span class="tl-more-t">' + esc(e.title) + '</span><span class="tl-more-w">' + esc(areaName(e.country, e.region)) + '</span></summary>' +
      (e.summary ? '<p>' + esc(e.summary) + '</p>' : '') + '<p class="note">' + esc(familyLine(m.alive, d.family.whereIn(e.from, e.to).places, { cc: e.country, rg: e.region }, nameOf)) + '</p>' +
      '<p class="tl-mark-a">' + (d.hasGlobe ? '<button type="button" class="btn quiet small" data-show="' + esc(e.war || '') + '" data-year="' + e.from + '" data-cc="' + esc(e.country || '') + '" data-rg="' + esc(e.region || '') + '">' + ICON.globe + 'Show on the globe<span class="sr">: ' + esc(e.title) + '</span></button>' : '') +
      (href ? '<a href="' + esc(href) + '" target="_blank" rel="noopener">Read more<span class="sr"> about ' + esc(e.title) + '</span> <span aria-hidden="true">↗</span></a>' : '') + '</p></details></li>';
  }

  /* a decade: its heading is the button that opens it; its lines are drawn when it is opened */
  const decData = new Map<string, Decade>();
  function decHtml(dec: Decade, isOpen: boolean): string {
    const key = eraKey() + ':' + dec.from, id = 'tl-d-' + dec.from, label = Math.floor(dec.from / 10) * 10 + 's';
    decData.set(key, dec);
    const c = dec.counts, kinds = (['birth', 'marriage', 'move', 'journey', 'death'] as const).filter((k) => c[k]);
    return '<li class="tl-i tl-li-dec"><section class="tl-dec" data-from="' + dec.from + '" data-to="' + dec.to + '" aria-labelledby="' + id + '-h">' +
      '<h3 class="tl-dec-h" id="' + id + '-h"><button type="button" data-dec="1" aria-expanded="' + isOpen + '" aria-controls="' + id + '-b"><span class="tl-dec-n">The ' + label + '</span>' +
      '<span class="tl-dec-c">' + plural(dec.n, 'event', 'events') + '</span><span class="tl-dec-k" aria-hidden="true">' + kinds.map((k) => '<span class="k-' + k + '">' + lifeIcon(iconFor(k === 'move' ? 'residence' : k), 15) + c[k] + '</span>').join('') + '</span>' +
      '<span class="sr">: ' + kinds.map((k) => plural(c[k], COUNT_WORD[k][0], COUNT_WORD[k][1])).join(', ') + '</span><i class="tl-dec-chev" aria-hidden="true"></i></button></h3>' +
      '<div class="tl-dec-b" id="' + id + '-b"' + (isOpen ? '' : ' hidden') + '></div></section></li>';
  }
  function openDec(s: HTMLElement, on: boolean): Promise<void> {
    const b = s.querySelector<HTMLElement>('[data-dec]'), body = s.querySelector<HTMLElement>('.tl-dec-b');
    if (!b || !body) return Promise.resolve();
    b.setAttribute('aria-expanded', String(on)); body.hidden = !on;
    return on && !body.querySelector('.tl-row') ? askOpen(0) : Promise.resolve();
  }
  function rowKey(from: number, to: number): string { const k = asked(); return [from, to, k.not, k.leads].join(); }
  function decOf(s: HTMLElement): Decade | undefined { return decData.get(eraKey() + ':' + s.dataset.from); }
  /* the lines of the decades that are open and have none: drawn at once when they have been read, else asked for together
     (after a moment: the year may be on its way through) with the loading indicator in each, as high as its lines will be */
  function askOpen(after: number): Promise<void> {
    const waiting: { s: HTMLElement; body: HTMLElement; dec: Decade }[] = [];
    clearTimeout(askTimer); asking = null;
    panel.querySelectorAll<HTMLElement>('.tl-dec').forEach((s) => {
      const body = s.querySelector<HTMLElement>('.tl-dec-b'), dec = decOf(s);
      if (!body || body.hidden || !dec || body.querySelector('.tl-row')) return;
      if (rowsHeld.has(rowKey(dec.from, dec.to))) fillDec(s); else waiting.push({ s, body, dec });
    });
    if (!waiting.length) return Promise.resolve();
    const kinds = asked(), spans = waiting.map(({ dec }): [number, number] => [dec.from, dec.to]);
    waiting.forEach(({ body, dec }) => { body.innerHTML = ''; body.style.minHeight = Math.round(Math.min(ROWS, dec.n) * ROW_PX) + 'px'; });
    const coming = new Promise<void>((resolve) => { const go = (): void => { asking = null; resolve(); }; asking = { by: Date.now() + REST_MOST, go }; askTimer = window.setTimeout(go, after); }).then(() => familyApi.first(spans, ROWS, kinds)).then((got) => { got.forEach((g) => { const k = [g.from, g.to, kinds.not, kinds.leads].join(); if (!rowsHeld.has(k)) rowsHeld.set(k, { events: g.events, all: false }); }); });
    return Promise.all(waiting.map(({ s, body }) => u.whileLoading(body, 'Finding what happened…', coming, { shape: 'panel' }).then(() => { body.style.minHeight = ''; if (body.isConnected && !body.querySelector('.tl-row')) fillDec(s); },
      (e: StoreError) => { body.style.minHeight = ''; if (body.isConnected) body.innerHTML = '<p class="field-err" role="alert">The events could not be read: ' + esc(e.message || 'something went wrong') + ' <button type="button" class="btn quiet small" data-tlagain="1">Try again</button></p>'; }))).then(() => undefined);
  }
  function fillDec(s: HTMLElement): void {
    const dec = decOf(s), body = s.querySelector<HTMLElement>('.tl-dec-b'), had = dec && rowsHeld.get(rowKey(dec.from, dec.to));
    if (!dec || !body || !had) return;
    const rows = had.events, left = dec.n - rows.length, whole = Math.floor(dec.from / 10) * 10 + 's';
    body.innerHTML = '<ul class="tl-rows">' + rows.map(rowHtml).join('') + '</ul>' +
      (left > 0 ? '<p class="tl-rows-more"><button type="button" class="linkish" data-allrows="1">' + (had.all ? 'Show the next ' + Math.min(left, EVENTS_PAGE) : 'Show all ' + dec.n + ' events of the ' + whole + (dec.n > EVENTS_PAGE ? ', ' + EVENTS_PAGE + ' at a time' : '')) + '</button> <span class="note">(' + rows.length + (had.all ? ' of ' + dec.n + ' shown' : ' shown: the direct line, journeys, marriages and homes first') + ')</span></p>' : '');
    indexRows(); mark(year);
  }
  /* all of a decade: from the first event on, a page at a time; the focus goes to the first line that was not there */
  function readOn(s: HTMLElement): void {
    const dec = decOf(s), more = s.querySelector<HTMLElement>('.tl-rows-more'), key = dec ? rowKey(dec.from, dec.to) : '', had = rowsHeld.get(key);
    if (!dec || !more || !had) return;
    const from = had.all ? had.events.length : 0, at = had.all ? from : ROWS;
    u.whileLoading(more, 'Finding the rest…', familyApi.events(dec.from, dec.to, from, asked()), { shape: 'note' }).then((r) => {
      rowsHeld.set(key, { events: (had.all ? had.events : []).concat(r.events), all: true });
      if (!s.isConnected) return;
      fillDec(s);
      const b = s.querySelectorAll<HTMLElement>('.tl-row')[at]?.querySelector<HTMLElement>('button');
      if (b) b.focus();
    }, (e: StoreError) => { if (s.isConnected) more.insertAdjacentHTML('beforeend', ' <span class="field-err" role="alert">The rest could not be read: ' + esc(e.message || 'something went wrong') + '</span>'); });
  }
  function placeWords(x: FamEvent): string {
    if (x.kind === 'move') { const town = x.place ? townOf(x.place, x.cc, x.rg) : '', region = x.rg ? nameOf(x.cc, x.rg) : x.cc ? nameOf(x.cc, '') : ''; return town && region && town.indexOf(region) < 0 ? town + ', ' + region : town || region; }
    if (x.kind === 'journey') return '';
    return x.place;
  }
  function rowHtml(x: FamEvent): string {
    const who = x.who.map(person).filter(Boolean), where = placeWords(x);
    let text = '';
    if (x.kind === 'journey') {
      const j = (D && D.journeys || []).find((q) => q.id === x.journey);
      text = '<a href="#journey-' + esc(encodeURIComponent(x.journey || '')) + '">' + esc(x.text || 'A journey') + '</a>' + (j ? ' <span class="tl-rp">' + esc(journeyRoute(j, true)) + '</span>' : '') + (x.lead ? ' <span class="tl-lead">unproven lead</span>' : '');
    } else text = (who.length ? who.join(' and ') : 'Someone of the family') + ' <span class="tl-rk">' + ROW_WORD[x.kind] + '</span>' + (where ? ' <span class="tl-rp">' + (x.kind === 'move' ? '' : '· ') + esc(where) + '</span>' : '');
    return '<li class="tl-row k-' + x.kind + '" data-y="' + x.year + '"><button type="button" class="tl-ry" data-tlyear="' + x.year + '"><span class="sr">Show </span>' + x.year + '<span class="sr"> on the globe</span></button>' +
      '<span class="tl-ri">' + lifeIcon(iconFor(x.kind === 'move' ? 'residence' : x.kind), 16) + '</span><span class="tl-rt">' + text + '</span></li>';
  }
  function indexRows(): void {
    rowsByYear = new Map();
    panel.querySelectorAll<HTMLElement>('.tl-row').forEach((r) => { const y = +(r.dataset.y || 0), l = rowsByYear.get(y); if (l) l.push(r); else rowsByYear.set(y, [r]); });
  }
  /* the lines of the chosen year, and the decade it is in */
  function mark(y: number): void {
    nowMarks.splice(0).forEach((r) => { r.classList.remove('now'); r.removeAttribute('aria-current'); });
    (rowsByYear.get(y) || []).forEach((r) => { r.classList.add('now'); r.setAttribute('aria-current', 'date'); nowMarks.push(r); });
    const d = panel.querySelector<HTMLElement>('.tl-dec.now'); if (d) d.classList.remove('now');
    panel.querySelectorAll<HTMLElement>('.tl-dec').forEach((s) => { if (+(s.dataset.from || 0) <= y && y <= +(s.dataset.to || 0)) { s.classList.add('now'); nowMarks.push(s); } });
  }

  /* the service records as a whole, the people and journeys that cannot be put in time, and the choice of unproven leads */
  function footHtml(): void {
    const d = D as TimelineData, S = d.service;
    const leads = S ? S.entries.filter(leadEntry).length : 0, present = d.family.present.reduce((t, g) => t + g.n, 0);
    const was = !!foot.querySelector('.tl-svc[open]');
    foot.innerHTML = (S ? '<details class="tl-svc"' + (was ? ' open' : '') + '><summary>About the service records</summary><p class="note">' + plural(S.entries.length, 'service record', 'service records') + ' for ' + plural(S.people, 'person', 'people') + ' in all. Each carries a grade: how sure it is that the man in the military record is the man in this family.' +
      (S.checked ? ' A further ' + plural(S.checked, 'man', 'men') + ' of military age ' + (S.checked === 1 ? 'was' : 'were') + ' looked for and no service was found.' : '') + ' The wars are set out in their eras, with who served.</p>' +
      (leads ? '<p><label class="ck" for="tl-leads"><input type="checkbox" id="tl-leads"' + (d.leads ? ' checked' : '') + '> Show unproven leads (' + leads + ')</label></p>' : '') +
      '<div id="tl-svc-more"></div></details>'
      : d.svcError ? '<p class="field-err">The service records could not be opened: ' + esc(d.svcError) + '</p>' : '') +
      (d.undated ? '<p class="note">' + plural(d.undated, 'person in this family has', 'people in this family have') + ' no birth year on record and cannot be placed in time' + (present ? '; the ' + present + ' of them marked living are counted in ' + d.now + ' only' : '') + '.</p>' : '') +
      (d.journeys && d.journeys.length ? '<p class="note"><a href="#journeys">All ' + d.journeys.length + ' journeys</a>' + (d.noDate ? ' · <a href="#journeys">' + plural(d.noDate, 'journey', 'journeys') + ' with no date</a>, which are not on the timeline' : '') + '</p>' : '');
    if (was) footMore();
  }
  /* the part of it that names people: written when it is opened, once they are here */
  function footMore(): void {
    const box = u.$('tl-svc-more'), S = D && D.service;
    if (!box || !S || !D || box.firstChild) return;
    const leads = D.leads, now = D.now, other = S.wars.filter((w) => !isWarOf(w)).map((w) => ({ w, l: entriesFor(S.entries, w.id, leads) })).filter((x) => x.l.length);
    u.whileLoading(box, 'Finding who they were…', A.need(other.flatMap((x) => x.l.map((e) => e.person)).concat((S.likeness || []).map((l) => l.id))), { shape: 'note' }).then(() => {
      if (!box.isConnected) return;
      const html = other.map(({ w, l }) => '<li><b>' + esc(w.label) + '</b>' + (w.from ? ' <span class="note">' + esc(yearsSaid(w.from, w.to ?? w.from, now)) + '</span>' : ' <span class="note">not dated</span>') + ': ' + names(l.map((e) => (e.person && st.P[e.person] ? person(e.person) : esc(e.name))), 6, 'who served') + '</li>').join('');
      box.innerHTML = (html ? '<h3 class="h3">Other service</h3><p class="note">Militia and peacetime service, and service whose war is not identified.</p><ul class="tl-other">' + html + '</ul>' : '') + serviceExtras(S);
    }, (e: StoreError) => { if (box.isConnected) box.innerHTML = '<p class="field-err">The rest could not be read: ' + esc(e.message || 'something went wrong') + '</p>'; });
  }
  foot.addEventListener('toggle', (e) => { const d = e.target; if (d instanceof HTMLDetailsElement && d.open && d.classList.contains('tl-svc')) footMore(); }, true);

  /* ---------- the year from the page ---------- */
  function setYearFromPage(y: number): void {
    if (!D) return;
    year = y;
    const i = eraAt(eras, y);
    if (i >= 0 && i !== shown) showEra(i);
    else if (asking) { clearTimeout(askTimer); askTimer = window.setTimeout(asking.go, Math.max(0, Math.min(REST, asking.by - Date.now()))); }
    mark(y);
    /* the era said once, when the year has come to rest in a new one (never for an era chosen here) */
    clearTimeout(sayTimer);
    sayTimer = window.setTimeout(() => {
      const j = eraAt(eras, year);
      if (j < 0 || j === said || !box.isConnected) return;
      said = j;
      el('tl-status').textContent = 'Era: ' + eras[j].title + ', ' + yearsSaid(eras[j].from, eras[j].to, D ? D.now : year).replace('–', ' to ') + '.';
    }, 900);
  }

  /* ---------- in sight: the bar of eras under the header; "Back to the globe" once the globe has gone ---------- */
  function sticky(): void {
    const head = document.querySelector('.top'), top = head && getComputedStyle(head).position === 'sticky' ? Math.round(head.getBoundingClientRect().height) : 0;
    box.style.setProperty('--tl-top', top + 'px');
  }
  window.addEventListener('resize', () => { if (box.isConnected) sticky(); });
  if (typeof IntersectionObserver === 'function') {
    let globeGone = false, tlHere = false;
    const set = (): void => { back.hidden = !(globeGone && tlHere && !!u.$('tm-card') && !(u.$('tm-card') as HTMLElement).hidden); };
    const io = new IntersectionObserver((list) => {
      if (!box.isConnected) { io.disconnect(); return; }
      list.forEach((x) => { if (x.target.id === 'tm-card') globeGone = !x.isIntersecting; else tlHere = x.isIntersecting; });
      set();
    });
    const card = u.$('tm-card'); if (card) io.observe(card);
    io.observe(el('tl-p-time'));
  }

  return { draw, year: setYearFromPage };
}

/* ================= who fought for whom (one component for the timeline's war cards and the globe's war view) =================

   - On a card: one line of balance, each side as a chip with its mark and count, close relatives on opposite sides
     when the records prove it, and the button "See who fought for whom".
   - The button opens a window (a <dialog> opened with showModal, as the photo viewer is): the sides as columns on
     a laptop and as tabs on a phone, each person a row; a row opens that person inside the window (their service
     in this war in full, with its sources, and "Open full profile"). Escape, the Close button and the phone's Back
     close it: opening it adds one step to the history at the same address (no address of its own), and Back takes
     that step away; focus goes back to the button that opened it.
   - A side's mark is its place in the record of wars' list of sides (timeline-data.ts `sidesView`): the same side
     has the same mark everywhere on the page. The globe does not colour sides, so there is nothing there to match. */

/* the page the window belongs to (set by the timeline when it draws), and the record of wars, read once */
let CTX: { d: TimelineData; host: TimelineHost } | null = null;
let CF: Conflict[] | null = null, cfAsked = false;
const MARK_WORDS = ['circle', 'square', 'triangle', 'diamond'];
function markHtml(i: number): string { return '<i class="ws-m ' + (i < 0 ? 'none' : 'm' + (i % 4)) + '" aria-hidden="true"></i>'; }
function sidesFor(w: War): { sides: { id: string; name: string }[]; conflict: Conflict | null } {
  const c = CF && CTX ? conflictOfWar(w, CTX.d.history, CF) : null;
  /* before the record of wars is read, or for a war it does not have: the sides the service records themselves name */
  const own = (w.sides || []).filter((x) => x.id !== 'both').map((x) => ({ id: x.id, name: x.label }));
  return { sides: c && c.sides.length ? c.sides : own, conflict: c };
}
function leadsOn(): boolean { return !!(CTX ? CTX.d.leads : st.showLeads); }
function viewOf(w: War, entries: readonly ServiceEntry[]): SidesView { return sidesView(entries, sidesFor(w).sides, leadsOn()); }
function countWords(c: SideCol): string { return String(c.people) + (c.leads ? ', and ' + c.leads + ' unproven' : ''); }
function personLink(id: string): string { const p = st.P[id]; return p ? '<a href="#p-' + u.esc(id) + '">' + u.esc(p.name) + '</a>' : ''; }
function pairsHtml(v: SidesView): string {
  /* (whoever is not among `kin` has no close relative in the war: their parents need not be here) */
  const kin = CTX && CTX.d.kin;
  return oppositePairs(v, (id) => ((!kin || kin.has(id)) && st.P[id] ? st.P[id].parents || [] : [])).map((p) => '<p class="ws-pair">' + u.esc(pairWords(p, (id) => st.P[id] && st.P[id].sex)) + ' ' + personLink(p.a) + ' and ' + personLink(p.b) + ' served on opposite sides.</p>').join('');
}
function chipsHtml(v: SidesView): string {
  return v.cols.concat(v.unknown ? [v.unknown] : []).filter((c) => c.people || c.leads).map((c) => '<span class="ws-chip' + (c.marker < 0 ? ' none' : '') + '">' + markHtml(c.marker) + '<span>' + u.esc(c.name) + '</span><b>' + u.esc(countWords(c)) + '</b></span>').join('');
}
/** The short form of a war's sides for a card: the balance, the sides as chips, close relatives on opposite sides,
    and the button that opens the window. `entries`: the war's records (leads included: the leads switch decides). */
export function sidesCard(w: War, entries: readonly ServiceEntry[]): string {
  const v = viewOf(w, entries);
  if (!v.total && !v.held) return '<p>Nobody of the family is on record as serving in it.</p>';
  return '<div class="ws-sum"><p class="ws-bal">' + u.esc(balanceLine(v)) + '</p>' + (v.total ? '<p class="ws-chips">' + chipsHtml(v) + '</p>' : '') + pairsHtml(v) +
    '<p class="ws-act">' + (v.total ? '<button type="button" class="btn small ws-open" data-sides="' + u.esc(w.id) + '">See who fought for whom<span class="sr">: ' + u.esc(w.label) + '</span></button>' : '') +
    (v.held ? '<span class="note">' + plural(v.held, 'unproven lead', 'unproven leads') + ' not shown. <button type="button" class="linkish" data-leads="1">Show unproven leads</button></span>' : '') + '</p></div>';
}

/* ---------- the window ---------- */
interface Open { w: War; v: SidesView; lines: SideLine[]; ids: Map<string, number>; battles: { b: Battle; n: number }[]; back: Element | null; pushed: boolean; go: string | null; all: Set<string>; pick: string; person: SideLine | null; row: number }
let W: Open | null = null;
let DLG: HTMLDialogElement | null = null;
function dlg(): HTMLDialogElement {
  if (DLG) return DLG;
  const d = document.createElement('dialog');
  d.className = 'ws-dlg'; d.id = 'ws-dlg'; d.setAttribute('aria-labelledby', 'ws-h');
  d.innerHTML = '<header class="ws-head"><h2 id="ws-h" tabindex="-1"></h2><button type="button" class="btn quiet small ws-x" data-wsclose="1">Close</button></header><div class="ws-scroll" id="ws-scroll"></div>';
  document.body.appendChild(d);
  d.addEventListener('cancel', (e) => { e.preventDefault(); closeSides(); });
  d.addEventListener('close', () => { if (W) closeSides(); });
  d.addEventListener('click', onClick);
  d.addEventListener('keydown', onKey);
  /* a click on the backdrop (outside the window's box) closes it */
  d.addEventListener('pointerdown', (e) => { if (e.target === d) { const r = d.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeSides(); } });
  DLG = d;
  return d;
}
/* Back while the window is open: the step it added is gone, so it closes (and goes on to a profile if one was chosen) */
window.addEventListener('popstate', () => {
  if (!W) { if (goAfter) { const r = goAfter; goAfter = null; nav.go(r); } return; }
  W.pushed = false; closeSides();
});
let goAfter: string | null = null;
document.addEventListener('click', (e) => {
  const b = u.hit(e, '[data-sides]');
  if (!b || !CTX || !CTX.d.service) return;
  e.preventDefault();
  openSides(b.dataset.sides || '', b);
});

function openSides(warId: string, opener: Element): void {
  const S = CTX && CTX.d.service, w = S ? S.wars.find((x) => x.id === warId) : undefined;
  if (!S || !w) return;
  const v = viewOf(w, entriesFor(S.entries, warId, true)), lines = v.cols.concat(v.unknown ? [v.unknown] : []).flatMap((c) => c.lines), ids = new Map<string, number>();
  lines.forEach((l, i) => { ids.set(l.key, i); });
  W = { w, v, lines, ids, battles: [], back: opener, pushed: false, go: null, all: new Set(), pick: (v.cols[0] || v.unknown || { key: '' }).key, person: null, row: -1 };
  const d = dlg();
  u.el('ws-h').innerHTML = u.esc(w.label) + (w.from ? ' <span>' + u.esc(yearsSaid(w.from, w.to ?? w.from, CTX ? CTX.d.now : 9999)) + '</span>' : '');
  u.el('ws-scroll').innerHTML = '';
  if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
  document.documentElement.classList.add('ws-lock');
  nav.set(nav.route(), { push: true, state: { fhSides: 1 } }); W.pushed = true;
  u.el('ws-h').focus();
  /* everyone in it, and the relative whose profile a record without a person of its own is on: read before it is drawn */
  const box = u.el('ws-scroll'), who = W;
  u.whileLoading(box, 'Finding who served…', A.need(lines.map((l) => l.e.person || l.e.via)), { shape: 'rows', count: 4 }).then(() => { if (W === who) drawSides(); }, (e: StoreError) => { if (W === who) box.innerHTML = '<p class="field-err" role="alert">Who served could not be read: ' + u.esc(e.message || 'something went wrong') + '</p>'; });
  /* the battles the records name, with their places (the record of wars), when they have been read */
  const c = sidesFor(w).conflict, mine = W;
  if (c) timesApi.battles(c.id).then((bs) => { if (W !== mine) return; W.battles = battlesNamed(lines.filter((l) => !l.lead || leadsOn()), bs); if (!W.person) { const box = u.$('ws-fought'); if (box) box.outerHTML = foughtHtml(); } }, () => { /* told without them */ });
}
function closeSides(): void {
  if (!W) return;
  const o = W; W = null;
  const d = dlg();
  if (d.open) { if (typeof d.close === 'function') d.close(); else d.removeAttribute('open'); }
  document.documentElement.classList.remove('ws-lock');
  u.el('ws-scroll').innerHTML = '';
  /* the step the window added is taken away; a chosen profile is gone to once it has */
  if (o.pushed) { goAfter = o.go; history.back(); } else if (o.go) nav.go(o.go);
  if (!o.go) {
    const back = o.back instanceof HTMLElement && o.back.isConnected ? o.back : document.querySelector<HTMLElement>('[data-sides="' + o.w.id + '"]');
    if (back) back.focus({ preventScroll: true });
  }
}
function rowHtml(l: SideLine, i: number): string {
  const e = l.e, p = e.person ? st.P[e.person] : undefined, via = !p && e.via ? st.P[e.via] : undefined, fate = fateOf(e);
  const other = l.other != null && W ? W.ids.get(l.other) : undefined, otherLine = other != null && W ? W.lines[other] : undefined;
  const sub = [p ? u.when(p) : e.years || '', p && e.person ? A.rel(e.person, { short: true }) : via ? 'on the profile of ' + via.name : ''].filter(Boolean).join(' · ');
  return '<li id="ws-l-' + i + '" class="' + (l.lead ? 'lead' : '') + '"><button type="button" class="ws-row" data-wsrow="' + i + '">' +
    (p ? u.avatar(p) : '<span class="avatar" aria-hidden="true">' + u.esc(u.initials({ name: e.name })) + '</span>') +
    '<span class="ws-rt"><b>' + u.esc(e.name) + '</b>' + (sub ? '<span>' + u.esc(sub) + '</span>' : '') + '<span class="ws-svc">' + u.esc(serviceShort(e) || 'Unit and rank not yet found') + (l.said ? ' · side: ' + u.esc(l.said) : '') + '</span>' +
    '<span class="ws-tags">' + (fate ? '<span class="ws-fate f-' + fate.split(' ')[0].toLowerCase() + '">' + fate + '</span>' : '') + (l.turn ? '<span class="ws-turn">' + (l.turn === 'first' ? 'First side' : 'Later side') + ' · changed sides</span>' : '') + (l.lead ? '<span class="ws-lead">Not proven</span>' : '') + '</span></span></button>' +
    (otherLine && other != null ? '<button type="button" class="linkish ws-jump" aria-controls="ws-l-' + other + '" data-wsjump="' + other + '">' + (l.turn === 'first' ? 'Later' : 'Earlier') + ' on the side of ' + u.esc(colName(otherLine.col)) + '</button>' : '') + '</li>';
}
function colName(key: string): string { const c = W ? W.v.cols.concat(W.v.unknown ? [W.v.unknown] : []).find((x) => x.key === key) : undefined; return c ? c.name : ''; }
const CAP = 6;
function drawSides(): void {
  if (!W) return;
  const v = W.v, cols = v.cols.concat(v.unknown ? [v.unknown] : []).filter((c) => c.lines.length), box = u.el('ws-scroll');
  const colHtml = (c: SideCol, j: number): string => {
    const all = W && W.all.has(c.key), shown = all ? c.lines : c.lines.slice(0, CAP);
    return '<section class="ws-col' + (c.marker < 0 ? ' none' : '') + (W && W.pick === c.key ? ' on' : '') + '" id="ws-c-' + j + '" aria-labelledby="ws-ch-' + j + '">' +
      '<h3 class="ws-ch" id="ws-ch-' + j + '">' + markHtml(c.marker) + '<span class="ws-cname">' + u.esc(c.name) + '</span><span class="ws-cn">' + u.esc(countWords(c)) + '<span class="sr"> ' + (c.people === 1 ? 'person' : 'people') + (c.marker >= 0 ? ', marked with a ' + MARK_WORDS[c.marker % 4] : '') + '</span></span></h3>' +
      '<ul class="ws-list" aria-labelledby="ws-ch-' + j + '">' + shown.map((l) => rowHtml(l, W ? W.ids.get(l.key) || 0 : 0)).join('') + '</ul>' +
      (shown.length < c.lines.length ? '<p class="ws-all"><button type="button" class="linkish" data-wsall="' + u.esc(c.key) + '">Show all ' + c.lines.length + '<span class="sr"> for ' + u.esc(c.name) + '</span></button></p>' : '') + '</section>';
  };
  box.innerHTML = '<p class="ws-bal">' + u.esc(balanceLine(v)) + '</p>' + pairsHtml(v) +
    (cols.length > 1 ? '<div class="ws-tabs" role="tablist" aria-label="Sides">' + cols.map((c, j) => '<button type="button" role="tab" id="ws-t-' + j + '" aria-controls="ws-c-' + j + '" aria-selected="' + (W && W.pick === c.key) + '" tabindex="' + (W && W.pick === c.key ? 0 : -1) + '" data-wspick="' + u.esc(c.key) + '">' + markHtml(c.marker) + '<span>' + u.esc(c.name) + '</span><b>' + c.people + '</b></button>').join('') + '</div>' : '') +
    '<div class="ws-cols n' + cols.length + '">' + cols.map(colHtml).join('') + '</div>' + foughtHtml() +
    (v.held ? '<p class="note">' + plural(v.held, 'unproven lead', 'unproven leads') + ' not shown (the page’s switch for unproven leads is off).</p>' : '');
}
function foughtHtml(): string {
  if (!W || !W.battles.length) return '<p class="ws-fought" id="ws-fought" hidden></p>';
  const hasGlobe = !!(CTX && CTX.d.hasGlobe), item = (x: { b: Battle; n: number }): string => (hasGlobe && x.b.lat != null && x.b.lon != null ? '<button type="button" class="linkish" data-wsbattle="' + u.esc(x.b.id) + '">' + u.esc(x.b.name) + '<span class="sr">: show on the globe</span></button>' : u.esc(x.b.name)) + ' <span class="ws-bn">' + x.n + '</span>';
  const first = W.battles.slice(0, 4), rest = W.battles.slice(4);
  return '<p class="ws-fought" id="ws-fought"><b>Where they fought:</b> ' + first.map(item).join(' · ') + (rest.length ? ' <button type="button" class="linkish" data-morenames="1">and ' + rest.length + ' more</button><span hidden> · ' + rest.map(item).join(' · ') + '</span>' : '') +
    ' <span class="note">(the number is how many of the family the records place there' + (hasGlobe ? '; a name shows the battle on the globe' : '') + ')</span></p>';
}
function personHtml(l: SideLine): string {
  const e = l.e, p = e.person ? st.P[e.person] : undefined, via = !p && e.via ? st.P[e.via] : undefined, S = CTX && CTX.d.service;
  const src: Record<number, Source> = {}; (S ? S.sources || [] : []).forEach((x) => { src[x.n] = x; });
  const rel = (id: string): string => A.rel(id, { short: true });
  const mine = W ? W.lines.filter((x) => x.who === l.who && x.key !== l.key && x.e.id !== e.id).map((x) => x.e) : [];
  const fate = fateOf(e), target = p ? e.person : via ? e.via : null;
  return '<div class="ws-person"><p><button type="button" class="btn quiet small" data-wsback="1">‹ Back to the sides</button></p>' +
    '<div class="ws-p-head">' + (p ? u.avatar(p, 'big') : '<span class="avatar big" aria-hidden="true">' + u.esc(u.initials({ name: e.name })) + '</span>') + '<div>' +
    '<h3 id="ws-p-h" tabindex="-1">' + u.esc(e.name) + '</h3><p class="note">' + u.esc([p ? u.when(p) : e.years || '', p && e.person ? A.rel(e.person) : via ? 'a relative shown on the profile of ' + via.name : e.rel || ''].filter(Boolean).join(' · ')) + '</p>' +
    '<p class="ws-p-side">' + markHtml((W && W.v.cols.find((c) => c.key === l.col) || { marker: -1 }).marker) + u.esc(colName(l.col)) + (l.turn ? ' · ' + (l.turn === 'first' ? 'first side; changed sides later' : 'later side, after changing sides') : '') + (fate ? ' · ' + fate : '') + (l.lead ? ' · <span class="ws-lead">Not proven</span>' : '') + '</p></div></div>' +
    serviceRow(e, src, rel).replace('<details class="svc-more">', '<details class="svc-more" open>') +
    (mine.length ? '<p class="ws-also">Their other service record' + (mine.length === 1 ? '' : 's') + ' in this war:</p>' + mine.map((x) => serviceRow(x, src, rel)).join('') : '') +
    '<p class="ws-p-act">' + (target ? '<a class="btn small" href="#p-' + u.esc(target) + '" data-wsprofile="' + u.esc(target) + '">Open full profile<span class="sr"> of ' + u.esc(p ? p.name : (via ? via.name : '')) + '</span></a>' : '') + '<button type="button" class="btn quiet small" data-wsback="1">Back to the sides</button></p></div>';
}
function onClick(e: MouseEvent): void {
  if (!W) return;
  if (u.hit(e, '[data-wsclose]')) { closeSides(); return; }
  const row = u.hit(e, '[data-wsrow]');
  if (row) { const i = +(row.dataset.wsrow || 0), l = W.lines[i]; if (!l) return; W.person = l; W.row = i; u.el('ws-scroll').innerHTML = personHtml(l); u.el('ws-scroll').scrollTop = 0; u.el('ws-p-h').focus(); return; }
  if (u.hit(e, '[data-wsback]')) { W.person = null; drawSides(); const r = u.$('ws-l-' + W.row); if (!r) { const c = W.lines[W.row]; if (c) { W.all.add(c.col); W.pick = c.col; drawSides(); } } const b = document.querySelector<HTMLElement>('#ws-l-' + W.row + ' .ws-row'); if (b) { b.focus(); b.scrollIntoView({ block: 'nearest' }); } return; }
  const all = u.hit(e, '[data-wsall]');
  if (all) { const k = all.dataset.wsall || ''; const c = W.v.cols.concat(W.v.unknown ? [W.v.unknown] : []).find((x) => x.key === k); W.all.add(k); drawSides(); if (c) { const b = document.querySelector<HTMLElement>('#ws-l-' + (W.ids.get(c.lines[CAP] ? c.lines[CAP].key : '') ?? -1) + ' .ws-row'); if (b) b.focus(); } return; }
  const pick = u.hit(e, '[data-wspick]');
  if (pick) { W.pick = pick.dataset.wspick || ''; drawSides(); const t = document.querySelector<HTMLElement>('[data-wspick="' + W.pick + '"]'); if (t) t.focus(); return; }
  const jump = u.hit(e, '[data-wsjump]');
  if (jump) {
    e.preventDefault();
    const i = +(jump.dataset.wsjump || 0), l = W.lines[i];
    if (l && !u.$('ws-l-' + i)) { W.all.add(l.col); }
    if (l) { W.pick = l.col; drawSides(); }
    const b = document.querySelector<HTMLElement>('#ws-l-' + i + ' .ws-row'); if (b) { b.scrollIntoView({ block: 'center' }); b.focus(); }
    return;
  }
  const more = u.hit(e, '[data-morenames]');
  if (more) { const rest = more.nextElementSibling; if (rest instanceof HTMLElement) { rest.hidden = false; more.remove(); } return; }
  const bat = u.hit(e, '[data-wsbattle]');
  if (bat && CTX) { const x = W.battles.find((y) => y.b.id === bat.dataset.wsbattle), host = CTX.host, w = W.w; if (x && x.b.lat != null && x.b.lon != null) { const at: [number, number] = [x.b.lon, x.b.lat]; closeSides(); host.show({ year: x.b.year ?? (w.from || 0), cc: null, rg: null, war: w.id, at }); } return; }
  const prof = u.hit(e, '[data-wsprofile]');
  if (prof && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) { e.preventDefault(); W.go = 'p-' + (prof.dataset.wsprofile || ''); closeSides(); }
}
function onKey(e: KeyboardEvent): void {
  if (!W) return;
  const t = e.target instanceof HTMLElement ? e.target : null;
  if (t && t.getAttribute('role') === 'tab' && /^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) {
    const tabs = Array.from(document.querySelectorAll<HTMLElement>('.ws-tabs [role=tab]')), i = tabs.indexOf(t);
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    e.preventDefault(); W.pick = tabs[j].dataset.wspick || ''; drawSides();
    const n = document.querySelector<HTMLElement>('[data-wspick="' + W.pick + '"]'); if (n) n.focus();
  }
}
