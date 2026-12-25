/* Every place the family is known to have lived, for the backdrop of the Places and times globe (times.ts draws
   it with globe.ts setHomes). Pure: no DOM, so it is tested on its own (web/src/places-lived.test.ts).

   What counts as having lived somewhere (times.ts gathers these facts from what the page already reads):
     - a dated home or a census return that counted them there (GET /api/places/homes, data/homes.json);
     - the birthplace, unless the record only guesses at it;
     - the destination of a move from one home to another (a journey of kind migration or relocation, and an
       emigration or a return that did not go by ship), and its origin for a migration or relocation over land:
       a ship's two ends are usually ports, and a port passed through is not a home; stops never count, nor
       voyages, military journeys, leads and rejected journeys.
   Where living relatives are now: for each living person, the most recent home on record (the last dated
   home or census; else, where the page can read it, the last place of their "where they lived" text). A living
   person with neither is not placed: the birthplace is not where somebody lives now.

   Only places that can honestly be put on the map: a place with its own coordinates at them (rounded to a
   hundredth of a degree: a town, never a street), anything else known only to a region or a country once at
   the middle of that region or country, as "somewhere in …". Facts that land on the same point are one mark. */

/** [longitude, latitude] in degrees */
export type At = [number, number];
export type LivedKind = 'born' | 'home' | 'census' | 'journey' | 'lived';

/** One person known to have lived at one place. */
export interface LivedFact {
  person: string;
  /** modern country (ISO alpha-2) and region code; '' when not known */
  cc: string;
  rg: string;
  /** the place's own coordinates, when the record has them */
  at: At | null;
  /** the place as written (a town at most) */
  place: string;
  /** the year on record: of the birth, the home, the census, the journey; null when none */
  year: number | null;
  kind: LivedKind;
}

/** One mark of the backdrop. */
export interface LivedPlace {
  key: string;
  at: At;
  /** false: the record names only the region (or the country); the mark stands at its middle */
  exact: boolean;
  cc: string;
  /** '' when it stands for a whole country */
  rg: string;
  /** a place with coordinates: the town as written (the first fact's); '' for a region-level mark */
  place: string;
  /** the living relatives here now (ids), in the order given */
  now: string[];
  /** everyone else who lived here, earliest first, with the years on record (null when none) */
  past: Array<{ id: string; from: number | null; to: number | null }>;
  /** the earliest and the latest year on record of anyone here (null when no fact here has a year) */
  from: number | null;
  to: number | null;
}

/** Where the map can put a region ('' for the country itself): null when it cannot. */
export type Locate = (cc: string, rg: string) => At | null;

function round2(x: number): number { return Math.round(x * 100) / 100; }
/** the mark a fact belongs to: its own point, its region's middle, its country's middle; null: nowhere */
export function markOf(f: Pick<LivedFact, 'cc' | 'rg' | 'at'>, locate: Locate): { key: string; at: At; exact: boolean; cc: string; rg: string } | null {
  if (f.at && Number.isFinite(f.at[0]) && Number.isFinite(f.at[1]) && Math.abs(f.at[1]) <= 90) {
    const at: At = [round2(f.at[0]), round2(f.at[1])];
    return { key: 'x:' + at[0].toFixed(2) + ',' + at[1].toFixed(2), at, exact: true, cc: f.cc, rg: f.rg };
  }
  if (!f.cc) return null;
  const r = f.rg ? locate(f.cc, f.rg) : null;
  if (r) return { key: 'r:' + f.cc + '/' + f.rg, at: r, exact: false, cc: f.cc, rg: f.rg };
  const c = locate(f.cc, '');
  return c ? { key: 'r:' + f.cc + '/', at: c, exact: false, cc: f.cc, rg: '' } : null;
}

/** The marks of the backdrop: every place in `facts`, with `now` (a living person's id → their current home)
    deciding who is here now. A living person counts once, where they are now, not again among the past
    residents of that place; their other places count as past. Marks are in a stable order (by key). */
export function buildLived(facts: LivedFact[], now: Map<string, LivedFact>, locate: Locate): { places: LivedPlace[]; unplaced: number } {
  const by = new Map<string, LivedPlace>(), past = new Map<string, Map<string, { from: number | null; to: number | null }>>();
  let unplaced = 0;
  const mark = (f: LivedFact): LivedPlace | null => {
    const m = markOf(f, locate);
    if (!m) return null;
    let p = by.get(m.key);
    if (!p) { p = { key: m.key, at: m.at, exact: m.exact, cc: m.cc, rg: m.rg, place: m.exact ? f.place : '', now: [], past: [], from: null, to: null }; by.set(m.key, p); }
    if (f.year != null) { p.from = p.from == null ? f.year : Math.min(p.from, f.year); p.to = p.to == null ? f.year : Math.max(p.to, f.year); }
    return p;
  };
  const nowAt = new Map<string, string>();
  now.forEach((f, id) => { const p = mark({ ...f, person: id }); if (p) { if (p.now.indexOf(id) < 0) p.now.push(id); nowAt.set(id, p.key); } });
  facts.forEach((f) => {
    const p = mark(f);
    if (!p) { unplaced++; return; }
    if (nowAt.get(f.person) === p.key) return;
    let m = past.get(p.key);
    if (!m) { m = new Map(); past.set(p.key, m); }
    const had = m.get(f.person);
    if (!had) m.set(f.person, { from: f.year, to: f.year });
    else if (f.year != null) { had.from = had.from == null ? f.year : Math.min(had.from, f.year); had.to = had.to == null ? f.year : Math.max(had.to, f.year); }
  });
  past.forEach((m, key) => {
    const p = by.get(key);
    if (!p) return;
    p.past = Array.from(m.entries()).map(([id, y]) => ({ id, from: y.from, to: y.to })).sort((a, b) => (a.from ?? 99999) - (b.from ?? 99999) || (a.id < b.id ? -1 : 1));
  });
  const places = Array.from(by.values()).filter((p) => p.now.length || p.past.length).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { places, unplaced };
}

/** The most recent of a person's dated homes (homes and censuses, in year order as the API gives them; of two
    of one year the later in the list): null when there is none. */
export function latestHome<H extends { year: number }>(homes: readonly H[] | undefined): H | null {
  let best: H | null = null;
  for (const h of homes || []) if (!best || h.year >= best.year) best = h;
  return best;
}

/** The last place of a "where they lived" text as the research writes it: places in order joined by "→",
    a year in brackets after a place, a remark after ";". "Millbrook, Ohio (1990) → Harwell, Ohio (2015)" →
    "Harwell, Ohio". Of "A / B" (two places at once) the last. '' when there is none. */
export function lastLivedPlace(text: string | undefined | null): string {
  const steps = String(text || '').split(/→|->/).map((s) => s.trim()).filter(Boolean);
  if (!steps.length) return '';
  const last = steps[steps.length - 1].split(';')[0].split(' / ').map((s) => s.trim()).filter(Boolean);
  const one = last.length ? last[last.length - 1] : '';
  return one.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').replace(/\s+,/g, ',').replace(/[\s,]+$/, '').trim();
}
