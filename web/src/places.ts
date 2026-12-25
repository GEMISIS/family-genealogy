/* The geography under "Places and times" (times.ts), where the Places page went: the names of countries
   and regions, where a marker sits when an outline's centroid would mislead, what a place was called at a
   given time (from the birthplaces on record), and the loading of the globe (globe.ts with d3-geo and
   topojson-client: a chunk of its own, fetched when a page first needs the map) and its geometry
   (web/geo/*.json). */
import './ui.ts';
import { reloadIfUpdated } from './fresh.ts';
import { store } from './store.ts';
import { usStateName } from './place-text.ts';
import type { LightPerson } from './types.ts';
import type { Globe, GlobeFeature, GlobeTopology, LonLat } from './globe.ts';
import type { Topology } from 'topojson-specification';

export type GlobeModule = typeof import('./globe.ts');

declare module './core.ts' {
  interface App {
    /** the globe of "Places and times" while it is shown (for tests and the console) */
    globe?: Globe | null;
  }
}

/* US states: postal code, name */
const US: Array<[code: string, name: string]> = [['AK', 'Alaska'], ['ME', 'Maine'], ['WI', 'Wisconsin'], ['VT', 'Vermont'], ['NH', 'New Hampshire'],
  ['WA', 'Washington'], ['ID', 'Idaho'], ['MT', 'Montana'], ['ND', 'North Dakota'], ['MN', 'Minnesota'], ['IL', 'Illinois'], ['MI', 'Michigan'], ['NY', 'New York'], ['MA', 'Massachusetts'],
  ['OR', 'Oregon'], ['NV', 'Nevada'], ['WY', 'Wyoming'], ['SD', 'South Dakota'], ['IA', 'Iowa'], ['IN', 'Indiana'], ['OH', 'Ohio'], ['PA', 'Pennsylvania'], ['NJ', 'New Jersey'], ['CT', 'Connecticut'], ['RI', 'Rhode Island'],
  ['CA', 'California'], ['UT', 'Utah'], ['CO', 'Colorado'], ['NE', 'Nebraska'], ['MO', 'Missouri'], ['KY', 'Kentucky'], ['WV', 'West Virginia'], ['VA', 'Virginia'], ['MD', 'Maryland'], ['DE', 'Delaware'],
  ['AZ', 'Arizona'], ['NM', 'New Mexico'], ['KS', 'Kansas'], ['AR', 'Arkansas'], ['TN', 'Tennessee'], ['NC', 'North Carolina'], ['SC', 'South Carolina'], ['DC', 'District of Columbia'],
  ['OK', 'Oklahoma'], ['LA', 'Louisiana'], ['MS', 'Mississippi'], ['AL', 'Alabama'], ['GA', 'Georgia'],
  ['HI', 'Hawaii'], ['TX', 'Texas'], ['FL', 'Florida']];
/* a state by its outline's name in the geometry ("Washington"), and its name as the site writes it: the state is
   never a bare "Washington", which could be the city */
const US_NAME: Record<string, string> = {}, US_CODE: Record<string, string> = {};
US.forEach((s) => { US_NAME[s[0]] = usStateName(s[0]) || s[1]; US_CODE[s[1]] = s[0]; });
const REGION_NAME: Record<string, Record<string, string>> = { GB: { ENG: 'England', SCT: 'Scotland', WLS: 'Wales', NIR: 'Northern Ireland' } };
/* ISO 3166 numeric → alpha-2 for the world-atlas geometry (ids are numeric there) */
const NUM: Record<string, string> = { '840': 'US', '826': 'GB', '276': 'DE', '643': 'RU', '756': 'CH', '372': 'IE', '250': 'FR', '528': 'NL', '124': 'CA', '484': 'MX', '036': 'AU', '554': 'NZ', '380': 'IT', '724': 'ES', '620': 'PT', '056': 'BE', '040': 'AT', '616': 'PL', '203': 'CZ', '752': 'SE', '578': 'NO', '208': 'DK', '246': 'FI', '804': 'UA', '348': 'HU', '352': 'IS', '442': 'LU', '703': 'SK', '705': 'SI', '191': 'HR', '642': 'RO', '100': 'BG', '300': 'GR', '792': 'TR', '376': 'IL', '710': 'ZA', '356': 'IN', '156': 'CN', '392': 'JP', '076': 'BR', '032': 'AR', '152': 'CL', '192': 'CU', '388': 'JM', '044': 'BS', '608': 'PH', '112': 'BY', '440': 'LT', '428': 'LV', '233': 'EE', '498': 'MD', '688': 'RS' };

/** Where a marker sits, [longitude, latitude]. Regions outside the United States (US states use the
    centroid of their outline): approximate middles of exactly the region codes the record uses. A
    region that is not listed is counted in its country's marker. Countries: only those whose outline's
    centroid would mislead (Alaska drags the United States north-west, Siberia drags Russia east, and
    so on); the rest use the centroid. */
export const ANCHOR: Record<string, LonLat> = {
  'GB/ENG': [-1.5, 52.6], 'GB/SCT': [-4.2, 56.8], 'GB/WLS': [-3.8, 52.3], 'GB/NIR': [-6.7, 54.6],
  'DE/NI': [9.2, 52.8], 'DE/HE': [9.0, 50.6], 'DE/RP': [7.4, 49.9], 'DE/BW': [9.0, 48.6],
  'NL/ZH': [4.5, 52.0], 'CH/VD': [6.6, 46.6], 'IT/88': [9.0, 40.1], 'RU/SAR': [46.0, 51.5],
  US: [-96.5, 38.5], RU: [38.5, 56.0], CA: [-82.0, 49.0], FR: [2.5, 46.6], NO: [9.5, 61.0], BM: [-64.75, 32.3]
};

function text(x: unknown): string { return typeof x === 'string' ? x : ''; }
let dn: Intl.DisplayNames | null = null;
try { dn = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { /* the codes stand in for the names */ }

/** Display names by `CC` and `CC/RG`, as the data build wrote them (store.births().names); {} when it wrote none. */
export type PlaceNames = Record<string, string>;
export function countryName(cc: string, names?: PlaceNames): string { const n = names ? names[cc] : ''; return n && n !== cc ? n : (dn && /^[A-Z]{2}$/.test(cc) ? dn.of(cc) || cc : cc); }
export function regionName(cc: string, rg: string, names?: PlaceNames): string {
  const n = names ? names[cc + '/' + rg] : '';
  if (n && n !== rg) return n;
  return (cc === 'US' ? US_NAME[rg] : (REGION_NAME[cc] || {})[rg]) || rg;
}
/* ---------- a place name as written ---------- */
/** A place name as the pages print it: the parts a comma separates, without the empty ones, so a name that
    was put together around a part that is not there ("Polyana , Russia", ", Ohio", "Ohio,") reads as its
    parts alone. The whole name bare "Washington" is said by its codes ("Washington State", "Washington,
    D.C."), as a region is; with no codes it stays as the record wrote it. */
export function placeSaid(name: string, cc?: string, rg?: string): string {
  /* the capital's "D.C." keeps its last stop (the build's place names lose a final full stop) */
  const said = name.split(',').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).map((s, i, all) => (s === 'D.C' && i > 0 && /Washington$/.test(all[i - 1]) ? 'D.C.' : s)).join(', ');
  return said === 'Washington' && cc === 'US' && (rg === 'WA' || rg === 'DC') ? US_NAME[rg] : said;
}
/** The town of a place as written ("Bremerhaven" of "Bremerhaven, Germany"); a place that is only a country
    stays whole. "Washington" is never left standing bare: it keeps the part that says which one
    ("Washington, D.C.", "Washington, Pennsylvania"). */
export function townOf(name: string, cc?: string, rg?: string): string {
  const parts = placeSaid(name, cc, rg).split(', ');
  return /(^|\s)Washington$/.test(parts[0]) && parts.length > 1 ? parts[0] + ', ' + parts[1] : parts[0];
}
/** a country outline of the geometry → "US" ('' when it has none) */
export function ccOf(ft: GlobeFeature): string { const pr = ft.properties || {}; return text(pr.iso_a2) || text(pr.ISO_A2) || NUM[String(ft.id).padStart(3, '0')] || ''; }
/** a state outline of the geometry → "PA" */
export function stateOf(ft: GlobeFeature): string { return US_CODE[text((ft.properties || {}).name)] || ''; }
/** the display names the data build wrote; {} when the build predates them */
export function placeNames(): Promise<PlaceNames> { return store.births().then((b) => (b && b.names) || {}, () => ({})); }

/* ---------- what a place was called then ----------
   The record says what each birthplace was called when the person was born there (`bt`: "German Empire",
   "Province of Pennsylvania"). Read the other way, that is a small history of each place's name: for a
   place and a year, the name on the birth nearest that year, as long as one is within WITHIN years (a
   name is not carried further than twenty years from the birth that vouches for it). */
const WITHIN = 20;
export interface ThenNames {
  /** what the place (modern country and region) was called around that year; '' when no birth near enough says */
  at(cc: string, rg: string, year: number): string;
}
export function thenNames(people: LightPerson[], yearOf: (p: LightPerson) => number | null): ThenNames {
  const by: Record<string, Array<[year: number, name: string]>> = {};
  people.forEach((p) => {
    const y = yearOf(p);
    if (!p.bc || !p.bt || y == null) return;
    (by[p.bc + '/' + (p.br || '')] = by[p.bc + '/' + (p.br || '')] || []).push([y, p.bt]);
  });
  Object.keys(by).forEach((k) => { by[k].sort((a, b) => a[0] - b[0]); });
  return {
    at(cc, rg, year) {
      const list = by[cc + '/' + rg];
      if (!list) return '';
      let best = '', gap = WITHIN + 1;
      for (const e of list) { const d = Math.abs(e[0] - year); if (d < gap) { gap = d; best = e[1]; } else if (e[0] > year) break; }
      return best;
    },
  };
}

/* ---------- the globe and its geometry ---------- */
/* The globe and the two map libraries it is built on: fetched once, when a visit first needs the map
   (and asked for again on the next visit when that failed). */
let globeLib: GlobeModule | null = null, loading: Promise<GlobeModule> | null = null;
export function loadGlobe(): Promise<GlobeModule> {
  if (loading) return loading;
  const p = import('./globe.ts').then((m) => (globeLib = m));
  loading = p;
  p.catch(() => { loading = null; reloadIfUpdated(); });
  return p;
}
/** the globe's module once it has loaded */
export function globeModule(): GlobeModule | null { return globeLib; }
/* A parsed geometry file is taken for TopoJSON when it has objects. (Properties: the store's type allows a
   null where the map functions' types do not; the functions themselves read a null as none, and so does
   the globe.) */
function isTopology(x: Topology | null): x is GlobeTopology { return !!x && !!x.objects; }
/** geometry: null when the bundled files are absent or the globe cannot load (then the lists stand alone) */
export function geometry(name: string): Promise<GlobeTopology | null> {
  return store.geo(name).then((topo) => (isTopology(topo) ? loadGlobe().then(() => topo, () => null) : null));
}
