/* Birthplace normalisation for the data build (see docs/spec.md, "Birthplaces and the map").
   resolvePlace(placeString, year) -> {cc, rg, then, q} | null
     cc   modern country (ISO 3166-1 alpha-2)
     rg   modern first-level region (US postal code, ENG/SCT/WLS/NIR, German Land, oblast, canton…) or ''
     then the political name of the place in `year` (borders moved)
     q    'exact' | 'region' | 'guess'
   summarise(people, {scope, from, to}) -> {total, unknown, countries:[…]} (the places.json shape)
   estimateYear(rec) -> birth year of a people.json record (death year − 60 as a fallback), or null
   births(people) -> {v, then, rows, names}: every birth as a nameless event, for the globe's time slider
   createGazetteer() -> {configure, resolvePlace}: a gazetteer of its own (the exported configure and resolvePlace
     are those of one shared gazetteer, which is what the build configures from the family config)
   No dependencies, no network: the gazetteer lives in this file.
   Every era table is a list of [until, name] where `until` is a decimal year (e.g. 1796.42 = 1 June
   1796); a birth year y is placed at mid-year (y + 0.5), so a state admitted in December still
   counts that year's births under the territory. */
import type { ConfigTown } from './lib/workspace.ts';

/** One stretch of a place's political history: the name it had until the decimal year `until`. */
type Seg = [until: number, name: string];
/** A place-specific exception inside a state: the name it had from `from` until `until`. */
type Span = [from: number, until: number, name: string];
/** Where a region, town or parish is: modern country, modern region ('' when none), historical jurisdiction ('' when none). */
type Spot = [cc: string, rg: string, sub: string];

const INF = Infinity;
const pick = (segs: Seg[], t: number): string => { for (const [until, name] of segs) if (t < until) return name; return segs[segs.length - 1][1]; };
const norm = (s: unknown): string => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss')
  .replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
const key = (s: unknown): string => norm(s).replace(/\./g, '').replace(/\s+/g, ' ').trim();

/* ======================================================================================
   United States: names, codes, abbreviations, and the political history of each state
   ====================================================================================== */
const COLONIAL_END = 1776.505;               /* 4 July 1776 */
const DNE: [number, number] = [1686.97, 1689.3];              /* Dominion of New England, Dec 1686 – Apr 1689 */
const OLD_NW: Seg[] = [[1763.1, 'New France (Ohio/Illinois Country)'], [1774.5, 'British Indian Reserve'],
  [1783.7, 'Province of Quebec (British)'], [1787.54, 'United States (unorganized; state land claims)']];
const LA_PURCHASE: Seg[] = [[1762.9, 'French Louisiana'], [1803.97, 'Spanish Louisiana'], [1812.42, 'Louisiana Territory'], [1821.61, 'Missouri Territory']];
const MEX_CESSION: Seg[] = [[1821.7, 'New Spain'], [1848.1, 'Mexico'], [1850.7, 'unorganized US territory (Mexican Cession)']];

/* code -> [name, abbreviations, political history] */
const US: Record<string, [name: string, abbr: string[], segs: Seg[]]> = {
  AL: ['Alabama', ['ala'], [[1763.1, 'French Louisiana'], [1783.7, 'British West Florida'], [1798.27, 'Georgia (western lands; south held by Spain)'], [1817.17, 'Mississippi Territory'], [1819.95, 'Alabama Territory'], [INF, 'Alabama']]],
  AK: ['Alaska', [], [[1867.8, 'Russian America'], [1912.6, 'District of Alaska'], [1959.01, 'Territory of Alaska'], [INF, 'Alaska']]],
  AZ: ['Arizona', ['ariz'], [[1821.7, 'New Spain'], [1848.1, 'Mexico'], [1863.15, 'New Mexico Territory'], [1912.12, 'Arizona Territory'], [INF, 'Arizona']]],
  AR: ['Arkansas', ['ark'], [...LA_PURCHASE.slice(0, 3), [1819.5, 'Missouri Territory'], [1836.46, 'Arkansas Territory'], [INF, 'Arkansas']]],
  CA: ['California', ['calif', 'cal'], [[1821.7, 'New Spain (Alta California)'], [1848.1, 'Mexico (Alta California)'], [1850.69, 'California (US military government)'], [INF, 'California']]],
  CO: ['Colorado', ['colo'], [[1861.16, 'US territories (Kansas, Nebraska, Utah, New Mexico)'], [1876.59, 'Colorado Territory'], [INF, 'Colorado']]],
  CT: ['Connecticut', ['conn', 'ct'], [[DNE[0], 'Connecticut Colony'], [DNE[1], 'Dominion of New England'], [COLONIAL_END, 'Connecticut Colony'], [INF, 'Connecticut']]],
  DE: ['Delaware', ['del'], [[1655.7, 'New Sweden'], [1664.7, 'New Netherland'], [1682.8, "Duke of York's proprietary"], [COLONIAL_END, 'Delaware Colony (Lower Counties on Delaware)'], [INF, 'Delaware']]],
  DC: ['District of Columbia', ['dc', 'washington dc', 'washington, dc'], [[COLONIAL_END, 'Province of Maryland'], [1790.54, 'Maryland'], [INF, 'District of Columbia']]],
  FL: ['Florida', ['fla'], [[1763.1, 'Spanish Florida'], [1783.7, 'British East/West Florida'], [1821.5, 'Spanish Florida'], [1845.17, 'Florida Territory'], [INF, 'Florida']]],
  GA: ['Georgia', ['ga'], [[1712, 'Province of Carolina (claimed)'], [1732.4, 'Province of South Carolina (claimed)'], [COLONIAL_END, 'Province of Georgia'], [INF, 'Georgia']]],
  HI: ['Hawaii', [], [[1893.05, 'Kingdom of Hawaii'], [1894.5, 'Provisional Government of Hawaii'], [1898.6, 'Republic of Hawaii'], [1959.64, 'Territory of Hawaii'], [INF, 'Hawaii']]],
  ID: ['Idaho', [], [[1846.45, 'Oregon Country'], [1853.17, 'Oregon Territory'], [1863.17, 'Washington Territory'], [1890.51, 'Idaho Territory'], [INF, 'Idaho']]],
  IL: ['Illinois', ['ill'], [...OLD_NW, [1800.5, 'Northwest Territory'], [1809.17, 'Indiana Territory'], [1818.92, 'Illinois Territory'], [INF, 'Illinois']]],
  IN: ['Indiana', ['ind'], [...OLD_NW, [1800.5, 'Northwest Territory'], [1816.94, 'Indiana Territory'], [INF, 'Indiana']]],
  IA: ['Iowa', [], [...LA_PURCHASE, [1834.5, 'unorganized US territory'], [1836.5, 'Michigan Territory'], [1838.5, 'Wisconsin Territory'], [1846.99, 'Iowa Territory'], [INF, 'Iowa']]],
  KS: ['Kansas', ['kan', 'kans'], [...LA_PURCHASE, [1854.41, 'unorganized US territory (Indian Territory)'], [1861.08, 'Kansas Territory'], [INF, 'Kansas']]],
  KY: ['Kentucky', ['ky'], [[COLONIAL_END, 'Colony of Virginia'], [1792.42, 'Virginia (District of Kentucky)'], [INF, 'Kentucky']]],
  LA: ['Louisiana', ['la'], [[1762.9, 'French Louisiana'], [1803.97, 'Spanish Louisiana'], [1812.33, 'Territory of Orleans'], [INF, 'Louisiana']]],
  ME: ['Maine', ['me'], [[1652, 'Province of Maine'], [DNE[0], 'Massachusetts Bay Colony (Maine)'], [DNE[1], 'Dominion of New England'], [1692, 'Massachusetts Bay Colony (Maine)'], [COLONIAL_END, 'Province of Massachusetts Bay (District of Maine)'], [1820.21, 'Massachusetts (District of Maine)'], [INF, 'Maine']]],
  MD: ['Maryland', ['md'], [[1632.5, 'Colony of Virginia'], [COLONIAL_END, 'Province of Maryland'], [INF, 'Maryland']]],
  MA: ['Massachusetts', ['mass'], [[DNE[0], 'Massachusetts Bay Colony'], [DNE[1], 'Dominion of New England'], [1692, 'Massachusetts Bay Colony'], [COLONIAL_END, 'Province of Massachusetts Bay'], [INF, 'Massachusetts']]],
  MI: ['Michigan', ['mich'], [...OLD_NW, [1803.17, 'Northwest Territory'], [1805.5, 'Indiana Territory'], [1837.07, 'Michigan Territory'], [INF, 'Michigan']]],
  MN: ['Minnesota', ['minn'], [[1849.25, 'unorganized US territory'], [1858.36, 'Minnesota Territory'], [INF, 'Minnesota']]],
  MS: ['Mississippi', ['miss'], [[1763.1, 'French Louisiana'], [1779.7, 'British West Florida'], [1798.27, 'Spanish West Florida'], [1817.94, 'Mississippi Territory'], [INF, 'Mississippi']]],
  MO: ['Missouri', ['mo'], [...LA_PURCHASE, [INF, 'Missouri']]],
  MT: ['Montana', ['mont'], [[1863.17, 'US territories (Nebraska, Dakota, Washington)'], [1864.4, 'Idaho Territory'], [1889.86, 'Montana Territory'], [INF, 'Montana']]],
  NE: ['Nebraska', ['neb', 'nebr'], [...LA_PURCHASE, [1854.41, 'unorganized US territory'], [1867.17, 'Nebraska Territory'], [INF, 'Nebraska']]],
  NV: ['Nevada', ['nev'], [...MEX_CESSION, [1861.17, 'Utah Territory'], [1864.83, 'Nevada Territory'], [INF, 'Nevada']]],
  NH: ['New Hampshire', ['nh'], [[1641, 'Province of New Hampshire'], [1679.9, 'Massachusetts Bay Colony (New Hampshire towns)'], [DNE[0], 'Province of New Hampshire'], [DNE[1], 'Dominion of New England'], [COLONIAL_END, 'Province of New Hampshire'], [INF, 'New Hampshire']]],
  NJ: ['New Jersey', ['nj'], [[1664.7, 'New Netherland'], [1673.6, 'Province of New Jersey'], [1674.85, 'New Netherland'], [1688.3, 'East and West Jersey'], [1689.3, 'Dominion of New England'], [1702.3, 'East and West Jersey'], [COLONIAL_END, 'Province of New Jersey'], [INF, 'New Jersey']]],
  NM: ['New Mexico', ['nm', 'n mex'], [[1821.7, 'New Spain (Santa Fe de Nuevo México)'], [1846.6, 'Mexico'], [1850.7, 'US military government (New Mexico)'], [1912.01, 'New Mexico Territory'], [INF, 'New Mexico']]],
  NY: ['New York', ['ny'], [[1664.68, 'New Netherland'], [1673.6, 'Province of New York'], [1674.85, 'New Netherland'], [1688.6, 'Province of New York'], [1689.4, 'Dominion of New England'], [COLONIAL_END, 'Province of New York'], [INF, 'New York']]],
  NC: ['North Carolina', ['nc', 'n carolina'], [[1663.25, 'Colony of Virginia (claimed)'], [1712, 'Province of Carolina'], [COLONIAL_END, 'Province of North Carolina'], [INF, 'North Carolina']]],
  ND: ['North Dakota', ['nd', 'n dak'], [...LA_PURCHASE, [1861.17, 'unorganized US territory'], [1889.84, 'Dakota Territory'], [INF, 'North Dakota']]],
  OH: ['Ohio', [], [...OLD_NW, [1803.17, 'Northwest Territory'], [INF, 'Ohio']]],
  OK: ['Oklahoma', ['okla'], [...LA_PURCHASE.slice(0, 3), [1819.5, 'Missouri Territory'], [1828.4, 'Arkansas Territory'], [1890.34, 'Indian Territory'], [1907.88, 'Oklahoma Territory / Indian Territory'], [INF, 'Oklahoma']]],
  OR: ['Oregon', ['ore', 'oreg'], [[1848.62, 'Oregon Country'], [1859.12, 'Oregon Territory'], [INF, 'Oregon']]],
  PA: ['Pennsylvania', ['pa', 'penn', 'penna'], [[1664.68, 'New Netherland'], [1681.2, "Duke of York's proprietary (Province of New York)"], [COLONIAL_END, 'Province of Pennsylvania'], [INF, 'Pennsylvania']]],
  RI: ['Rhode Island', ['ri'], [[DNE[0], 'Colony of Rhode Island and Providence Plantations'], [DNE[1], 'Dominion of New England'], [COLONIAL_END, 'Colony of Rhode Island and Providence Plantations'], [INF, 'Rhode Island']]],
  SC: ['South Carolina', ['sc', 's carolina'], [[1712, 'Province of Carolina'], [COLONIAL_END, 'Province of South Carolina'], [INF, 'South Carolina']]],
  SD: ['South Dakota', ['sd', 's dak'], [...LA_PURCHASE, [1861.17, 'unorganized US territory'], [1889.84, 'Dakota Territory'], [INF, 'South Dakota']]],
  TN: ['Tennessee', ['tenn'], [[COLONIAL_END, 'Province of North Carolina (western lands)'], [1790.4, 'North Carolina'], [1796.42, 'Southwest Territory'], [INF, 'Tennessee']]],
  TX: ['Texas', ['tex'], [[1821.7, 'New Spain (Spanish Texas)'], [1836.17, 'Mexico (Coahuila y Tejas)'], [1845.99, 'Republic of Texas'], [INF, 'Texas']]],
  UT: ['Utah', [], [...MEX_CESSION, [1896.01, 'Utah Territory'], [INF, 'Utah']]],
  VT: ['Vermont', ['vt'], [[1764.5, 'Province of New Hampshire (New Hampshire Grants)'], [COLONIAL_END, 'Province of New York (New Hampshire Grants)'], [1777.04, 'New Hampshire Grants (claimed by New York)'], [1791.18, 'Vermont Republic'], [INF, 'Vermont']]],
  VA: ['Virginia', ['va', 'virg'], [[COLONIAL_END, 'Colony of Virginia'], [INF, 'Virginia']]],
  WA: ['Washington', ['wash'], [[1846.45, 'Oregon Country'], [1853.17, 'Oregon Territory'], [1889.86, 'Washington Territory'], [INF, 'Washington']]],
  WV: ['West Virginia', ['wva', 'w va', 'w virginia'], [[COLONIAL_END, 'Colony of Virginia'], [1863.47, 'Virginia'], [INF, 'West Virginia']]],
  WI: ['Wisconsin', ['wis', 'wisc'], [...OLD_NW, [1800.5, 'Northwest Territory'], [1809.17, 'Indiana Territory'], [1818.75, 'Illinois Territory'], [1836.5, 'Michigan Territory'], [1848.41, 'Wisconsin Territory'], [INF, 'Wisconsin']]],
  WY: ['Wyoming', ['wyo'], [[1868.56, 'US territories (Dakota, Utah, Idaho, Nebraska)'], [1890.52, 'Wyoming Territory'], [INF, 'Wyoming']]],
};
/* the Plymouth Colony towns (its three counties from 1685) */
const PLYMOUTH_SEGS: Seg[] = [[DNE[0], 'Plymouth Colony'], [DNE[1], 'Dominion of New England'], [1692, 'Plymouth Colony'], [COLONIAL_END, 'Province of Massachusetts Bay'], [INF, 'Massachusetts']];
const PLYMOUTH_TOWNS = new Set(['plymouth', 'duxbury', 'duxborough', 'scituate', 'marshfield', 'bridgewater', 'east bridgewater', 'west bridgewater',
  'middleborough', 'middleboro', 'rochester', 'wareham', 'kingston', 'plympton', 'pembroke', 'hanover', 'halifax', 'abington', 'carver',
  'barnstable', 'yarmouth', 'eastham', 'sandwich', 'falmouth', 'harwich', 'chatham', 'truro', 'orleans', 'wellfleet', 'brewster', 'dennis',
  'provincetown', 'mashpee', 'taunton', 'rehoboth', 'dartmouth', 'swansea', 'swansey', 'attleboro', 'attleborough', 'freetown', 'dighton',
  'berkley', 'norton', 'raynham', 'easton', 'new bedford', 'cape cod']);
/* towns safe to place in Massachusetts even when no state is written */
const PLYMOUTH_BARE = new Set(['duxbury', 'scituate', 'marshfield', 'barnstable', 'eastham', 'harwich', 'yarmouth', 'truro', 'wellfleet', 'plymouth', 'cape cod']);
/* place-specific exceptions inside a state: [from, until, name] */
const US_SPECIAL: Record<string, Span[]> = {
  newhaven: [[1638, 1665, 'New Haven Colony']],
  greenwich: [[1640, 1650, 'New Netherland'], [1650, 1665, 'New Haven Colony']],
  saybrook: [[1635, 1644.9, 'Saybrook Colony']],
  stonington: [[1658, 1662.3, 'Massachusetts Bay Colony (Southertown)']],
  li_ct: [[1640, 1665, 'Connecticut Colony (Long Island towns)']],
  li_nh: [[1640, 1665, 'New Haven Colony (Long Island towns)']],
  islands: [[1641, 1664.68, 'Mayhew proprietary (Martha\'s Vineyard and Nantucket)'], [1664.68, 1692, 'Province of New York (Dukes County)']],
  wyoming: [[1774, COLONIAL_END, 'Connecticut Colony (Westmoreland, Wyoming Valley; claimed by Pennsylvania)'],
    [COLONIAL_END, 1783, 'Connecticut (Westmoreland County, Wyoming Valley; claimed by Pennsylvania)']],
  franklin: [[1784.6, 1788.9, 'State of Franklin (unrecognised; claimed by North Carolina)']],
};
const SPECIAL_TOWNS: Record<string, Record<string, string>> = { /* state -> {town: special} */
  CT: { 'new haven': 'newhaven', milford: 'newhaven', guilford: 'newhaven', branford: 'newhaven', stamford: 'newhaven', 'east haven': 'newhaven',
    greenwich: 'greenwich', saybrook: 'saybrook', 'old saybrook': 'saybrook', stonington: 'stonington' },
  NY: { southampton: 'li_ct', 'east hampton': 'li_ct', easthampton: 'li_ct', southold: 'li_nh' },
  MA: { nantucket: 'islands', edgartown: 'islands', tisbury: 'islands', chilmark: 'islands', "martha's vineyard": 'islands' },
  PA: { 'wyoming valley': 'wyoming', 'wilkes-barre': 'wyoming', 'wilkes barre': 'wyoming', kingston: 'wyoming',
    'forty fort': 'wyoming', pittston: 'wyoming', scranton: 'wyoming', plymouth: 'wyoming' },
};
const SPECIAL_COUNTIES: Record<string, Record<string, string>> = {
  MA: { plymouth: 'plymouth', barnstable: 'plymouth', bristol: 'plymouth', dukes: 'islands', nantucket: 'islands' },
  CT: { 'new haven': 'newhaven' },
  PA: { luzerne: 'wyoming', bradford: 'wyoming', wyoming: 'wyoming', lackawanna: 'wyoming', susquehanna: 'wyoming' },
  TN: { washington: 'franklin', sullivan: 'franklin', greene: 'franklin', hawkins: 'franklin', sevier: 'franklin', carter: 'franklin',
    johnson: 'franklin', unicoi: 'franklin', hamblen: 'franklin', cocke: 'franklin', jefferson: 'franklin' },
};
/* bare US towns (no state written): the few every reader knows; configure() adds a family's own to its gazetteer's copy */
const US_BARE_TOWNS: Record<string, string> = { hartford: 'CT', boston: 'MA', nashville: 'TN', philadelphia: 'PA', 'long island': 'NY', baltimore: 'MD', richmond: 'VA' };
/* The tables one gazetteer can add to: createGazetteer() starts each from the lists in this file (TOWN, US_BARE_TOWNS, SPECIAL_TOWNS) */
interface Tables {
  towns: Map<string, Spot>;
  bareTowns: Record<string, string>;
  specialTowns: Record<string, Record<string, string>>;
}
/** A family's additions to the gazetteer (family config, "places"). */
export interface GazetteerAdditions {
  towns?: ConfigTown[];
  bareTowns?: Record<string, string>;
  specialTowns?: Record<string, Record<string, string>>;
}
/* A family's additions to the gazetteer (family config, "places"): {bareTowns: {town: state}, specialTowns: {state: {town: key of US_SPECIAL}}} */
function configureTables(g: Tables, extra?: GazetteerAdditions | null): void {
  /* towns: [{ names: [...], cc, rg, sub }]: a family's own villages, placed in a country, a region and (optionally) one of the historical
     jurisdictions above ("volga", "hanover", "palatinate", …) */
  for (const t of (extra && extra.towns) || []) for (const n of t.names || []) g.towns.set(key(n), [t.cc, t.rg || '', t.sub || '']);
  for (const [town, st] of Object.entries((extra && extra.bareTowns) || {})) g.bareTowns[key(town)] = st;
  for (const [st, towns] of Object.entries((extra && extra.specialTowns) || {})) for (const [town, special] of Object.entries(towns)) { if (US_SPECIAL[special]) (g.specialTowns[st] = g.specialTowns[st] || {})[key(town)] = special; }
}

interface StateRef { code: string; sub?: string }
const STATE_ALIAS = new Map<string, StateRef>();
for (const [code, [name, abbr]] of Object.entries(US)) {
  STATE_ALIAS.set(key(name), { code });
  for (const a of abbr) STATE_ALIAS.set(key(a), { code });
}
for (const [k, v] of Object.entries<StateRef>({
  'plymouth colony': { code: 'MA', sub: 'plymouth' }, 'plimoth colony': { code: 'MA', sub: 'plymouth' }, 'massachusetts bay': { code: 'MA' },
  'massachusetts bay colony': { code: 'MA' }, 'province of massachusetts bay': { code: 'MA' }, 'new haven colony': { code: 'CT', sub: 'newhaven' },
  'connecticut colony': { code: 'CT' }, 'colony of virginia': { code: 'VA' }, 'virginia colony': { code: 'VA' }, 'southwest territory': { code: 'TN' },
  'territory south of the river ohio': { code: 'TN' }, 'indiana territory': { code: 'IN' }, 'district of maine': { code: 'ME' },
  'commonwealth of massachusetts': { code: 'MA' }, 'commonwealth of pennsylvania': { code: 'PA' }, 'commonwealth of virginia': { code: 'VA' },
  'commonwealth of kentucky': { code: 'KY' }, 'washington dc': { code: 'DC' }, 'washington, dc': { code: 'DC' },
})) STATE_ALIAS.set(key(k), v);
function stateOf(comp: string): StateRef | null {
  const c = comp.trim();
  if (/^[A-Z]{2}$/.test(c) && US[c]) return { code: c };
  const k = key(c);
  const alias = STATE_ALIAS.get(k);
  if (alias) return alias;
  const stripped = k.replace(/^(the )?(province|colony|state|commonwealth|territory) of /, '').replace(/ (colony|territory|province|state)$/, '');
  const bare = stripped !== k ? STATE_ALIAS.get(stripped) : undefined;
  if (bare) return bare;
  return null;
}

/* ======================================================================================
   Europe and elsewhere
   ====================================================================================== */
/* Germany after 1871 (east = the Länder that became the GDR) */
const GM = (east?: boolean): Seg[] => [[1918.86, 'German Empire'], [1933.08, 'German Reich (Weimar Republic)'], [1945.35, 'Nazi Germany'],
  [east ? 1949.77 : 1949.39, 'Allied-occupied Germany'],
  [1990.75, east ? 'East Germany (German Democratic Republic)' : 'West Germany (Federal Republic of Germany)'], [INF, 'Germany']];
const DE_GENERIC = (east: boolean): Seg[] => [[1806.6, 'Holy Roman Empire'], [1815.45, 'German states (Napoleonic era)'], [1866.6, 'German Confederation'], [1871.05, 'German states (before unification)'], ...GM(east)];
const DE_SUB: Record<string, Seg[]> = {
  hanover: [[1692.8, 'Duchy of Brunswick-Lüneburg (Holy Roman Empire)'], [1803.45, 'Electorate of Hanover'], [1813.8, 'Hanover under French occupation (Napoleonic era)'],
    [1814.78, 'Electorate of Hanover'], [1866.72, 'Kingdom of Hanover'], [1871.05, 'Prussian Province of Hanover'], ...GM()],
  bremen: [[1648.8, 'Prince-Archbishopric of Bremen (Holy Roman Empire)'], [1712.6, 'Duchy of Bremen (Swedish, Holy Roman Empire)'],
    [1715.5, 'Duchy of Bremen (Danish occupation)'], [1803.45, 'Electorate of Hanover'], [1810.95, 'Hanover under French occupation (Napoleonic era)'],
    [1813.8, 'First French Empire'], [1814.78, 'Electorate of Hanover'], [1866.72, 'Kingdom of Hanover'], [1871.05, 'Prussian Province of Hanover'], ...GM()],
  bremencity: [[1806.6, 'Free Imperial City of Bremen'], [1810.95, 'Free City of Bremen'], [1813.8, 'First French Empire'], [1871.05, 'Free Hanseatic City of Bremen'], ...GM()],
  oldenburg: [[1774, 'County of Oldenburg (Danish crown)'], [1810.95, 'Duchy of Oldenburg'], [1813.8, 'First French Empire'], [1871.05, 'Grand Duchy of Oldenburg'], ...GM()],
  hesse: [[1567.3, 'Landgraviate of Hesse'], [1806.6, 'Holy Roman Empire (Hesse region)'], [1871.05, 'Hesse (Grand Duchy of Hesse, Electorate of Hesse or Nassau)'], ...GM()],
  ysenburg: [[1806.6, 'County of Ysenburg-Büdingen (Holy Roman Empire)'], [1816.5, 'Principality of Isenburg'], [1871.05, 'Grand Duchy of Hesse'], ...GM()],
  darmstadt: [[1567.3, 'Landgraviate of Hesse'], [1806.6, 'Landgraviate of Hesse-Darmstadt'], [1871.05, 'Grand Duchy of Hesse'], ...GM()],
  kassel: [[1567.3, 'Landgraviate of Hesse'], [1803.3, 'Landgraviate of Hesse-Kassel'], [1807.6, 'Electorate of Hesse'], [1813.8, 'Kingdom of Westphalia'],
    [1866.5, 'Electorate of Hesse'], [1871.05, 'Prussian Province of Hesse-Nassau'], ...GM()],
  nassau: [[1806.6, 'Nassau principalities (Holy Roman Empire)'], [1866.72, 'Duchy of Nassau'], [1871.05, 'Prussian Province of Hesse-Nassau'], ...GM()],
  palatinate: [[1797.8, 'Electoral Palatinate (Holy Roman Empire)'], [1814.3, 'France (département of Mont-Tonnerre)'], [1816.3, 'Austro-Bavarian administration'],
    [1871.05, 'Kingdom of Bavaria (Rhenish Palatinate)'], ...GM()],
  palatinate_rb: [[1803.3, 'Electoral Palatinate (Holy Roman Empire)'], [1806.6, 'Electorate of Baden'], [1871.05, 'Grand Duchy of Baden'], ...GM()],
  wurttemberg: [[1495.5, 'County of Württemberg'], [1803.3, 'Duchy of Württemberg (Holy Roman Empire)'], [1806.0, 'Electorate of Württemberg'], [1871.05, 'Kingdom of Württemberg'], ...GM()],
  baden: [[1803.3, 'Margraviate of Baden (Holy Roman Empire)'], [1806.6, 'Electorate of Baden'], [1871.05, 'Grand Duchy of Baden'], ...GM()],
  bavaria: [[1623.2, 'Duchy of Bavaria (Holy Roman Empire)'], [1806.0, 'Electorate of Bavaria'], [1871.05, 'Kingdom of Bavaria'], ...GM()],
  prussia: [[1701.05, 'Brandenburg-Prussia'], [1871.05, 'Kingdom of Prussia'], ...GM()],
  prussia_e: [[1701.05, 'Brandenburg-Prussia'], [1871.05, 'Kingdom of Prussia'], ...GM(true)],
  saxony: [[1806.95, 'Electorate of Saxony (Holy Roman Empire)'], [1871.05, 'Kingdom of Saxony'], ...GM(true)],
  mecklenburg: [[1806.6, 'Duchy of Mecklenburg (Holy Roman Empire)'], [1871.05, 'Grand Duchy of Mecklenburg'], ...GM(true)],
  holstein: [[1864.8, 'Duchies of Schleswig and Holstein (Danish crown)'], [1867.05, 'Prussian and Austrian administration'], [1871.05, 'Prussian Province of Schleswig-Holstein'], ...GM()],
};
const DE_EAST = new Set(['BE', 'BB', 'MV', 'SN', 'ST', 'TH']);
const PL_SILESIA: Seg[] = [[1742.5, 'Habsburg Silesia (Kingdom of Bohemia)'], [1871.05, 'Kingdom of Prussia (Silesia)'], [1918.86, 'German Empire'], [1945.35, 'Germany'], [INF, 'Poland']];
const PL_GENERIC: Seg[] = [[1795.9, 'Polish–Lithuanian Commonwealth'], [1918.86, 'Partitioned Poland'], [1939.7, 'Second Polish Republic'], [1945.35, 'German/Soviet occupation'], [1989.5, "Polish People's Republic"], [INF, 'Poland']];
const PL_PRUSSIA: Seg[] = [[1772.6, 'Polish–Lithuanian Commonwealth'], [1871.05, 'Kingdom of Prussia'], [1918.86, 'German Empire'], [1945.35, 'Germany (Free City of Danzig 1920–1939)'], [INF, 'Poland']];

const RU_BASE = (empire: string, sov?: string): Seg[] => [[1721.8, 'Tsardom of Russia'], [1917.2, empire], [1917.85, 'Russian Republic'], [1922.99, 'Russian SFSR'], [1991.98, sov || 'Soviet Union'], [INF, 'Russia']];
const RU_VOLGA: Seg[] = [[1721.8, 'Tsardom of Russia'], [1764, 'Russian Empire'], [1917.2, 'Russian Empire (Volga German colony)'], [1917.85, 'Russian Republic (Volga German colony)'],
  [1922.99, 'Russian SFSR (Volga German autonomous region)'], [1924.1, 'Soviet Union (Volga German autonomous region)'], [1941.65, 'Soviet Union (Volga German ASSR)'], [1991.98, 'Soviet Union'], [INF, 'Russia']];

const CH_GENERIC: Seg[] = [[1798.28, 'Old Swiss Confederacy'], [1803.15, 'Helvetic Republic'], [INF, 'Swiss Confederation']];
const CH_SUB: Record<string, Seg[]> = {
  VD: [[1536.2, 'Savoy (Pays de Vaud)'], [1798.07, 'Old Swiss Confederacy (Bernese subject territory of Vaud)'], [1798.28, 'Lemanic Republic'], [1803.15, 'Helvetic Republic'], [INF, 'Swiss Confederation']],
  GE: [[1798.3, 'Republic of Geneva'], [1813.99, 'France (département of Léman)'], [1815.4, 'Republic of Geneva (restored)'], [INF, 'Swiss Confederation']],
  NE: [[1707.6, 'Principality of Neuchâtel'], [1806.2, 'Principality of Neuchâtel (Prussian crown)'], [1814.4, 'Principality of Neuchâtel (French client)'], [1848.15, 'Principality and Canton of Neuchâtel'], [INF, 'Swiss Confederation']],
};
const GB_SEGS: Record<string, Seg[]> = {
  ENG: [[1649.1, 'Kingdom of England'], [1660.4, 'Commonwealth of England'], [1707.33, 'Kingdom of England'], [1801, 'Kingdom of Great Britain'], [INF, 'United Kingdom']],
  WLS: [[1536, 'Wales (Principality and Marches, under the English crown)'], [1649.1, 'Kingdom of England'], [1660.4, 'Commonwealth of England'], [1707.33, 'Kingdom of England'], [1801, 'Kingdom of Great Britain'], [INF, 'United Kingdom']],
  SCT: [[1652.2, 'Kingdom of Scotland'], [1660.4, 'Commonwealth of England, Scotland and Ireland'], [1707.33, 'Kingdom of Scotland'], [1801, 'Kingdom of Great Britain'], [INF, 'United Kingdom']],
  NIR: [[1542.5, 'Lordship of Ireland'], [1801, 'Kingdom of Ireland'], [INF, 'United Kingdom']],
  '': [[1707.33, 'Kingdom of England or Scotland'], [1801, 'Kingdom of Great Britain'], [INF, 'United Kingdom']],
};
const IE_SEGS: Seg[] = [[1542.5, 'Lordship of Ireland'], [1801, 'Kingdom of Ireland'], [1922.93, 'United Kingdom'], [1937.99, 'Irish Free State'], [1949.3, 'Ireland (Éire)'], [INF, 'Republic of Ireland']];
const FR_SEGS: Seg[] = [[1792.72, 'Kingdom of France'], [1804.38, 'French First Republic'], [1814.3, 'First French Empire'], [1848.15, 'Kingdom of France'], [1852.92, 'French Second Republic'],
  [1870.68, 'Second French Empire'], [1940.53, 'French Third Republic'], [1944.65, 'Vichy France'], [1958.75, 'French Fourth Republic'], [INF, 'France']];
const FR_ALSACE: Seg[] = [[1648.8, 'Holy Roman Empire (Alsace)'], ...FR_SEGS.filter(s => s[0] < 1871.4), [1871.4, 'French Third Republic'], [1918.86, 'German Empire (Alsace-Lorraine)'], ...FR_SEGS.filter(s => s[0] > 1918.86)];
const FR_LORRAINE: Seg[] = [[1766.15, 'Duchy of Lorraine'], ...FR_SEGS];
const NL_SEGS: Seg[] = [[1581.55, 'Habsburg Netherlands'], [1795.05, 'Dutch Republic'], [1806.45, 'Batavian Republic'], [1810.55, 'Kingdom of Holland'], [1813.9, 'First French Empire'],
  [1815.2, 'Sovereign Principality of the United Netherlands'], [INF, 'Kingdom of the Netherlands']];
const BM_SEGS: Seg[] = [[1684.9, 'Bermuda (Somers Isles Company colony)'], [2002.2, 'Colony of Bermuda'], [INF, 'Bermuda (British Overseas Territory)']];
const CA_SEGS: Record<string, Seg[]> = {
  ON: [[1763.1, 'New France'], [1791.9, 'Province of Quebec (British)'], [1841.1, 'Upper Canada'], [1867.5, 'Province of Canada (Canada West)'], [INF, 'Canada']],
  QC: [[1763.1, 'New France (Canada)'], [1791.9, 'Province of Quebec'], [1841.1, 'Lower Canada'], [1867.5, 'Province of Canada (Canada East)'], [INF, 'Canada']],
  NS: [[1713.3, 'Acadia (New France)'], [1867.5, 'Colony of Nova Scotia'], [INF, 'Canada']],
  NB: [[1713.3, 'Acadia (New France)'], [1784.5, 'Colony of Nova Scotia'], [1867.5, 'Colony of New Brunswick'], [INF, 'Canada']],
  PE: [[1763.1, 'Île Saint-Jean (New France)'], [1769.5, 'Colony of Nova Scotia'], [1873.5, 'Colony of Prince Edward Island'], [INF, 'Canada']],
  NL: [[1907.7, 'Colony of Newfoundland'], [1949.25, 'Dominion of Newfoundland'], [INF, 'Canada']],
  '': [[1763.1, 'New France'], [1867.5, 'British North America'], [INF, 'Canada']],
};
const OTHER_SEGS: Record<string, Seg[]> = {
  SE: [[INF, 'Kingdom of Sweden']], DK: [[INF, 'Kingdom of Denmark']],
  NO: [[1814.4, 'Denmark–Norway'], [1905.43, 'Sweden–Norway'], [INF, 'Norway']],
  AT: [[1804.6, 'Archduchy of Austria (Habsburg)'], [1867.4, 'Austrian Empire'], [1918.85, 'Austria-Hungary'], [1938.2, 'Republic of Austria'], [1945.3, 'Nazi Germany (annexed Austria)'], [INF, 'Austria']],
  IT: [[1861.2, 'Italian states'], [1946.45, 'Kingdom of Italy'], [INF, 'Italy']],
  BE: [[1795.8, 'Southern Netherlands'], [1815.45, 'France'], [1830.75, 'United Kingdom of the Netherlands'], [INF, 'Belgium']],
  ES: [[INF, 'Spain']], PT: [[INF, 'Portugal']], LU: [[1815.45, 'Duchy of Luxembourg'], [INF, 'Luxembourg']],
  MX: [[1821.7, 'New Spain'], [INF, 'Mexico']], PL: PL_GENERIC, US: [[COLONIAL_END, 'British North America'], [INF, 'United States']],
  CZ: [[1918.83, 'Kingdom of Bohemia (Habsburg)'], [1993, 'Czechoslovakia'], [INF, 'Czech Republic']],
  HU: [[1918.85, 'Kingdom of Hungary'], [INF, 'Hungary']],
  IT_88: [[1708.6, 'Kingdom of Sardinia (Spanish crown)'], [1720.6, 'Kingdom of Sardinia (Austrian Habsburg)'], [1861.2, 'Kingdom of Sardinia (House of Savoy)'], [1946.45, 'Kingdom of Italy'], [INF, 'Italy']], LT: [[1795.9, 'Polish–Lithuanian Commonwealth'], [1918.1, 'Russian Empire'], [INF, 'Lithuania']],
};

export const COUNTRY_NAME: Record<string, string> = { US: 'United States', GB: 'United Kingdom', IE: 'Ireland', DE: 'Germany', RU: 'Russia', CH: 'Switzerland', FR: 'France',
  NL: 'Netherlands', BM: 'Bermuda', CA: 'Canada', SE: 'Sweden', NO: 'Norway', DK: 'Denmark', AT: 'Austria', IT: 'Italy', BE: 'Belgium',
  ES: 'Spain', PT: 'Portugal', LU: 'Luxembourg', MX: 'Mexico', PL: 'Poland', CZ: 'Czech Republic', HU: 'Hungary', LT: 'Lithuania' };
/* (the list named NL and IT twice: each is written once here, the fuller one, in the place of the first, so the order of the keys is unchanged) */
export const REGION_NAME: Record<string, Record<string, string>> = {
  GB: { ENG: 'England', SCT: 'Scotland', WLS: 'Wales', NIR: 'Northern Ireland' },
  DE: { NI: 'Lower Saxony', HB: 'Bremen', HE: 'Hesse', RP: 'Rhineland-Palatinate', BW: 'Baden-Württemberg', BY: 'Bavaria', BE: 'Berlin', BB: 'Brandenburg',
    SN: 'Saxony', MV: 'Mecklenburg-Vorpommern', NW: 'North Rhine-Westphalia', TH: 'Thuringia', SH: 'Schleswig-Holstein', ST: 'Saxony-Anhalt', HH: 'Hamburg', SL: 'Saarland' },
  RU: { SAR: 'Saratov Oblast', SAM: 'Samara Oblast', KGD: 'Kaliningrad Oblast' },
  NL: { ZH: 'South Holland', NH: 'North Holland', ZE: 'Zeeland', FR: 'Friesland', GE: 'Gelderland', UT: 'Utrecht', GR: 'Groningen', OV: 'Overijssel', DR: 'Drenthe', NB: 'North Brabant', LI: 'Limburg' },
  IT: { 88: 'Sardinia' },
  CH: { VD: 'Vaud', BE: 'Bern', ZH: 'Zürich', BS: 'Basel', AG: 'Aargau', GL: 'Glarus', GR: 'Graubünden', TG: 'Thurgau', TI: 'Ticino', SG: 'St. Gallen',
    LU: 'Lucerne', SH: 'Schaffhausen', AR: 'Appenzell', SO: 'Solothurn', FR: 'Fribourg', NE: 'Neuchâtel', VS: 'Valais', GE: 'Geneva', SZ: 'Schwyz', UR: 'Uri', ZG: 'Zug' },
  FR: { GES: 'Grand Est', NOR: 'Normandy', BRE: 'Brittany', IDF: 'Île-de-France' },
  CA: { ON: 'Ontario', QC: 'Quebec', NS: 'Nova Scotia', NB: 'New Brunswick', PE: 'Prince Edward Island', NL: 'Newfoundland and Labrador', MB: 'Manitoba', BC: 'British Columbia', AB: 'Alberta', SK: 'Saskatchewan' },
  US: Object.fromEntries(Object.entries(US).map(([c, v]) => [c, v[0]])),
};

/* region-level names: key -> [cc, rg, sub] */
const REGION = new Map<string, Spot>();
const addR = (names: string[], cc: string, rg: string, sub?: string): void => { for (const n of names) REGION.set(key(n), [cc, rg, sub || '']); };
addR(['germany', 'deutschland', 'west germany', 'east germany', 'german empire', 'holy roman empire'], 'DE', '');
addR(['hanover', 'hannover', 'kingdom of hanover', 'electorate of hanover', 'province of hanover', 'lower saxony', 'niedersachsen', 'brunswick-luneburg', 'brunswick-lueneburg', 'braunschweig-luneburg'], 'DE', 'NI', 'hanover');
addR(['duchy of bremen', 'bremen-verden', 'duchies of bremen and verden', 'elbe-weser triangle'], 'DE', 'NI', 'bremen');
addR(['bremen', 'free city of bremen'], 'DE', 'HB', 'bremencity');
addR(['oldenburg', 'grand duchy of oldenburg', 'duchy of oldenburg'], 'DE', 'NI', 'oldenburg');
addR(['hesse', 'hessen'], 'DE', 'HE', 'hesse');
addR(['hesse-darmstadt', 'hessen-darmstadt', 'grand duchy of hesse', 'upper hesse', 'oberhessen'], 'DE', 'HE', 'darmstadt');
addR(['hesse-kassel', 'hesse-cassel', 'hessen-kassel', 'electorate of hesse', 'kurhessen'], 'DE', 'HE', 'kassel');
addR(['nassau', 'duchy of nassau', 'hesse-nassau'], 'DE', 'HE', 'nassau');
addR(['palatinate', 'pfalz', 'rhenish palatinate', 'rhine palatinate', 'electoral palatinate', 'kurpfalz', 'rheinpfalz', 'bavarian palatinate', 'the palatinate', 'pfaltz'], 'DE', 'RP', 'palatinate');
addR(['rhineland-palatinate', 'rheinland-pfalz'], 'DE', 'RP');
addR(['wurttemberg', 'wuerttemberg', 'wurtemberg', 'wurttemburg', 'wurtemburg', 'kingdom of wurttemberg', 'duchy of wurttemberg'], 'DE', 'BW', 'wurttemberg');
addR(['baden', 'grand duchy of baden', 'margraviate of baden'], 'DE', 'BW', 'baden');
addR(['baden-wurttemberg', 'baden-wuerttemberg'], 'DE', 'BW');
addR(['bavaria', 'bayern', 'kingdom of bavaria', 'electorate of bavaria'], 'DE', 'BY', 'bavaria');
addR(['franconia', 'franken'], 'DE', 'BY');
addR(['prussia', 'preussen', 'kingdom of prussia'], 'DE', '', 'prussia');
addR(['brandenburg'], 'DE', 'BB', 'prussia_e');
addR(['saxony', 'sachsen', 'kingdom of saxony', 'electorate of saxony'], 'DE', 'SN', 'saxony');
addR(['mecklenburg', 'mecklenburg-schwerin', 'mecklenburg-strelitz'], 'DE', 'MV', 'mecklenburg');
addR(['westphalia', 'westfalen'], 'DE', 'NW');
addR(['thuringia', 'thuringen'], 'DE', 'TH');
addR(['schleswig-holstein', 'holstein'], 'DE', 'SH', 'holstein');
addR(['west prussia', 'westpreussen', 'pomerania', 'posen', 'province of posen'], 'PL', '', 'prussia_pl');
addR(['silesia', 'schlesien'], 'PL', '', 'silesia');
addR(['alsace', 'elsass'], 'FR', 'GES', 'alsace');
addR(['lorraine', 'lothringen'], 'FR', 'GES', 'lorraine');
addR(['russia', 'russian empire', 'ussr', 'soviet union', 'russian federation'], 'RU', '');
addR(['saratov', 'saratov province', 'saratov governorate', 'saratov oblast', 'saratov region', 'saratov guberniya'], 'RU', 'SAR');
addR(['samara', 'samara province', 'samara governorate', 'samara oblast'], 'RU', 'SAM');
addR(['volga', 'volga region', 'volga colonies', 'volga german colonies', 'lower volga'], 'RU', '', 'volga');
addR(['switzerland', 'swiss confederation', 'helvetia', 'suisse', 'schweiz', 'old swiss confederacy'], 'CH', '');
addR(['vaud', 'pays de vaud', 'waadt', 'devand'], 'CH', 'VD');
for (const [rg, names] of Object.entries({ BE: ['bern', 'berne'], ZH: ['zurich', 'zuerich'], BS: ['basel', 'bale', 'basle'], AG: ['aargau', 'argovie'], GL: ['glarus'],
  GR: ['graubunden', 'grisons', 'graubuenden'], TG: ['thurgau'], TI: ['ticino', 'tessin'], SG: ['st gallen', 'saint gallen', 'sankt gallen'], LU: ['lucerne', 'luzern'],
  SH: ['schaffhausen'], AR: ['appenzell'], SO: ['solothurn'], FR: ['fribourg'], NE: ['neuchatel'], VS: ['valais', 'wallis'], GE: ['geneva', 'geneve', 'genf'],
  SZ: ['schwyz'], UR: ['uri'], ZG: ['zug'] })) addR(names, 'CH', rg);
addR(['england'], 'GB', 'ENG'); addR(['wales'], 'GB', 'WLS'); addR(['scotland'], 'GB', 'SCT'); addR(['northern ireland', 'ulster'], 'GB', 'NIR');
addR(['great britain', 'britain', 'united kingdom', 'uk', 'gb'], 'GB', '');
addR(['ireland', 'eire', 'irish free state', 'republic of ireland'], 'IE', '');
addR(['netherlands', 'the netherlands', 'holland', 'dutch republic', 'kingdom of the netherlands'], 'NL', '');
for (const [rg, names] of Object.entries({ ZH: ['south holland', 'zuid-holland'], NH: ['north holland', 'noord-holland'], ZE: ['zeeland'], FR: ['friesland'],
  GE: ['gelderland'], UT: ['utrecht'], GR: ['groningen'], OV: ['overijssel'], DR: ['drenthe'], NB: ['north brabant', 'noord-brabant'], LI: ['limburg'] })) addR(names, 'NL', rg);
addR(['france', 'kingdom of france'], 'FR', ''); addR(['normandy', 'normandie'], 'FR', 'NOR'); addR(['brittany', 'bretagne'], 'FR', 'BRE');
addR(['bermuda', 'somers isles', 'bermudas'], 'BM', '');
addR(['canada', 'british north america', 'dominion of canada'], 'CA', '');
for (const [rg, names] of Object.entries({ ON: ['ontario', 'upper canada', 'canada west'], QC: ['quebec', 'lower canada', 'canada east', 'new france'],
  NS: ['nova scotia', 'acadia'], NB: ['new brunswick'], PE: ['prince edward island', 'pei'], NL: ['newfoundland', 'newfoundland and labrador'], MB: ['manitoba'],
  BC: ['british columbia'], AB: ['alberta'], SK: ['saskatchewan'] })) addR(names, 'CA', rg);
addR(['usa', 'u s a', 'us', 'united states', 'united states of america', 'america', 'british america', 'the colonies'], 'US', '');
for (const [cc, names] of Object.entries({ SE: ['sweden'], NO: ['norway'], DK: ['denmark'], AT: ['austria', 'austrian empire'], IT: ['italy'],
  PL: ['poland'], BE: ['belgium'], ES: ['spain'], PT: ['portugal'], LU: ['luxembourg', 'luxemburg'], MX: ['mexico'], CZ: ['bohemia', 'czech republic', 'czechoslovakia'],
  HU: ['hungary'], LT: ['lithuania'] })) addR(names, cc, '');
addR(['sardinia', 'kingdom of sardinia', 'sardegna'], 'IT', '88');

/* historic counties of Great Britain and the counties of Ireland */
const UK_COUNTY = new Map<string, string>();
const addC = (rg: string, names: string[]): void => { for (const n of names) UK_COUNTY.set(key(n), rg); };
addC('ENG', ['bedfordshire', 'beds', 'berkshire', 'berks', 'buckinghamshire', 'bucks', 'cambridgeshire', 'cambs', 'cheshire', 'cornwall', 'cumberland', 'derbyshire',
  'devon', 'devonshire', 'dorset', 'dorsetshire', 'durham', 'county durham', 'essex', 'gloucestershire', 'glos', 'hampshire', 'hants', 'county of southampton',
  'herefordshire', 'hertfordshire', 'herts', 'huntingdonshire', 'kent', 'lancashire', 'lancs', 'leicestershire', 'lincolnshire', 'lincs', 'middlesex', 'london',
  'norfolk', 'northamptonshire', 'northants', 'northumberland', 'nottinghamshire', 'notts', 'oxfordshire', 'oxon', 'rutland', 'shropshire', 'salop',
  'somerset', 'somersetshire', 'staffordshire', 'staffs', 'suffolk', 'surrey', 'sussex', 'east sussex', 'west sussex', 'warwickshire', 'westmorland',
  'wiltshire', 'wilts', 'worcestershire', 'yorkshire', 'yorks', 'isle of wight', 'city of london']);
addC('WLS', ['glamorgan', 'glamorganshire', 'pembrokeshire', 'carmarthenshire', 'cardiganshire', 'monmouthshire', 'brecknockshire', 'breconshire', 'radnorshire',
  'montgomeryshire', 'merionethshire', 'caernarfonshire', 'carnarvonshire', 'anglesey', 'denbighshire', 'flintshire']);
addC('SCT', ['aberdeenshire', 'argyll', 'argyllshire', 'ayrshire', 'lanarkshire', 'midlothian', 'edinburghshire', 'fife', 'perthshire', 'renfrewshire', 'dumfriesshire',
  'kirkcudbrightshire', 'wigtownshire', 'inverness-shire', 'ross-shire', 'sutherland', 'caithness', 'orkney', 'shetland', 'stirlingshire', 'berwickshire',
  'roxburghshire', 'selkirkshire', 'peeblesshire', 'east lothian', 'west lothian', 'banffshire', 'moray', 'nairnshire', 'angus', 'forfarshire',
  'kincardineshire', 'clackmannanshire', 'kinross-shire', 'dunbartonshire', 'dumbartonshire', 'buteshire', 'galloway']);
const IRISH_COUNTIES: Record<string, string[]> = { IE: ['carlow', 'cavan', 'clare', 'cork', 'donegal', 'dublin', 'galway', 'kerry', 'kildare', 'kilkenny', 'laois', "queen's county", 'leitrim',
  'limerick', 'longford', 'louth', 'mayo', 'meath', 'monaghan', 'offaly', "king's county", 'roscommon', 'sligo', 'tipperary', 'waterford', 'westmeath', 'wexford', 'wicklow'],
  NIR: ['antrim', 'armagh', 'down', 'fermanagh', 'londonderry', 'derry', 'tyrone'] };
const IE_COUNTY = new Map<string, string>();
for (const [r, names] of Object.entries(IRISH_COUNTIES)) for (const n of names) IE_COUNTY.set(key(n), r);

/* towns, villages and parishes: key -> [cc, rg, sub] */
const TOWN = new Map<string, Spot>();
const addT = (names: string[], cc: string, rg: string, sub?: string): void => { for (const n of names) TOWN.set(key(n), [cc, rg, sub || '']); };
/* a family's own villages are added through configure({towns}) from the family config, not listed here */
addT(['hanover city', 'celle', 'luneburg', 'lueneburg', 'gottingen', 'goettingen'], 'DE', 'NI', 'hanover');
addT(['darmstadt', 'giessen', 'nidda', 'vogelsberg', 'vogelsbergkreis', 'alsfeld', 'schotten', 'friedberg', 'lauterbach'], 'DE', 'HE', 'darmstadt');
addT(['kassel', 'cassel', 'marburg', 'hersfeld', 'bad hersfeld', 'eschwege'], 'DE', 'HE', 'kassel');
addT(['budingen', 'buedingen', 'wetterau', 'wachtersbach'], 'DE', 'HE', 'ysenburg');
addT(['kaiserslautern', 'frankenthal'], 'DE', 'RP', 'palatinate');
addT(['heidelberg', 'mannheim'], 'DE', 'BW', 'palatinate_rb');
addT(['stuttgart', 'tubingen', 'tuebingen', 'ludwigsburg'], 'DE', 'BW', 'wurttemberg');
addT(['karlsruhe', 'pforzheim', 'durlach'], 'DE', 'BW', 'baden');
addT(['munich', 'munchen', 'muenchen', 'landshut', 'ingolstadt'], 'DE', 'BY', 'bavaria');
addT(['berlin'], 'DE', 'BE', 'prussia_e'); addT(['potsdam'], 'DE', 'BB', 'prussia_e');
addT(['konigsberg', 'koenigsberg'], 'RU', 'KGD', 'prussia_ru');
addT(['danzig', 'stettin', 'posen', 'thorn', 'elbing'], 'PL', '', 'prussia_pl'); addT(['breslau'], 'PL', '', 'silesia');
addT(['balzer', 'golyi karamysh', 'golyy karamysh', 'norka',
  'katharinenstadt', 'katharinenstadt (baronsk)', 'baronsk'], 'RU', 'SAR', 'volga');
addT(['saratov city'], 'RU', 'SAR');
addT(['lausanne', 'vevey', 'montreux', 'yverdon', 'morges', 'nyon', 'aigle', 'moudon', 'payerne'], 'CH', 'VD');
addT(['leiden', 'leyden', 'rotterdam', 'delft', 'the hague', 'den haag'], 'NL', 'ZH'); addT(['amsterdam', 'haarlem'], 'NL', 'NH');
addT(['strasbourg', 'strassburg', 'colmar', 'mulhouse'], 'FR', 'GES', 'alsace'); addT(['paris'], 'FR', 'IDF');
addT(['hamilton, bermuda', "st george's, bermuda"], 'BM', '');

/* ======================================================================================
   Parsing
   ====================================================================================== */
const HEDGE = /\b(probably|probable|prob\.|perhaps|possibly|presumably|presumed|likely|assumed|unproven|unproved|unverified|unconfirmed|inferred|tradition|traditionally|compiled|compilations?|maybe|reportedly|said to be|uncertain|unresolved|not stated|conjectur\w*)|\?/i;
const STRIP_WORDS = /\b(probably|probable|prob\.|perhaps|possibly|presumably|presumed|likely|assumed|unproven|unproved|unverified|near|nr\.|vicinity of|somewhere in|colonial|said to be|maybe)(?=\s|,|$)/gi;
const NOT_PLACE = /^(unknown|place unknown|not known|unk\.?|n\/a|none|—|-|\?|not stated|unrecorded|at sea)$/i;

/* what one comma-separated component of a place turns out to be */
interface StateCls { kind: 'state'; code: string; sub: string }
interface UkCountyCls { kind: 'ukcounty'; cc: string; rg: string; sub?: undefined }
interface UsCountyCls { kind: 'uscounty'; name: string }
interface RegionCls { kind: 'region'; cc: string; rg: string; sub: string }
interface IeCountyCls { kind: 'iecounty'; rg: string }
interface LocalCls { kind: 'local'; name: string }
type Cls = StateCls | UkCountyCls | UsCountyCls | RegionCls | IeCountyCls | LocalCls;
/* one cleaned place, resolved: exact = the text names something below the region */
interface Core { cc: string; rg: string; sub: string; exact: boolean }

/** What a place string resolves to (the fields the build adds to a person's `born`). */
export interface Resolved {
  cc: string;
  rg: string;
  then: string;
  q: 'exact' | 'region' | 'guess';
}
/** The birth of a people.json record, as far as this file reads it. */
export interface PlaceBirth { d?: string; p?: string; cc?: string; rg?: string; then?: string; q?: string }
/** A people.json record, as far as this file reads it. */
export interface PlacePerson {
  possible?: number;
  status?: string;
  gen?: number | null;
  born?: PlaceBirth | null;
  died?: { d?: string } | null;
}
export interface SummaryOptions { scope?: string; from?: number | string | null; to?: number | string | null }
export interface RegionCount { code: string; name: string; count: number; guess: number }
export interface ThenCount { name: string; count: number; from: number | null; to: number | null }
export interface CountryCount { cc: string; name: string; count: number; guess: number; regions: RegionCount[]; then: ThenCount[] }
/** The places.json shape (one scope of it). */
export interface PlaceSummary { total: number; unknown: number; countries: CountryCount[] }
/** [year, cc, rg, index into `then` (-1 for none), flags, how many people] */
export type BirthRow = [year: number, cc: string, rg: string, then: number, flags: number, n: number];
export interface Births { v: 1; then: string[]; rows: BirthRow[]; names: Record<string, string> }

function classify(g: Tables, comp: string): Cls | null {
  const raw = comp.trim();
  if (!raw) return null;
  const st = stateOf(raw);
  if (st) return { kind: 'state', code: st.code, sub: st.sub || '' };
  let k = key(raw);
  const irishPre = k.match(/^(?:co|county) (.+)$/);
  if (irishPre && IE_COUNTY.has(irishPre[1])) { const r = IE_COUNTY.get(irishPre[1]); return { kind: 'ukcounty', cc: r === 'NIR' ? 'GB' : 'IE', rg: r === 'NIR' ? 'NIR' : '' }; }
  const usCo = raw.match(/^(.+?)\s+(?:co\.?|county|cnty\.?|parish)(?:\s*\/.*)?$/i) || raw.match(/^(.+?)\s+co\.\s*\/.*$/i);
  if (usCo && !UK_COUNTY.has(k)) return { kind: 'uscounty', name: key(usCo[1]) };
  const canton = k.match(/^canton (?:of |de )?(.+)$/); if (canton) k = canton[1];
  const region = REGION.get(k);
  if (region) { const [cc, rg, sub] = region; return { kind: 'region', cc, rg, sub }; }
  const kk = k.replace(/ (region|province|governorate|area|district)$/, '');
  const wider = kk !== k ? REGION.get(kk) : undefined;
  if (wider) { const [cc, rg, sub] = wider; return { kind: 'region', cc, rg, sub }; }
  const ukCounty = UK_COUNTY.get(k);
  if (ukCounty !== undefined) return { kind: 'ukcounty', cc: 'GB', rg: ukCounty };
  const ieCounty = IE_COUNTY.get(k);
  if (ieCounty !== undefined && !g.towns.has(k)) return { kind: 'iecounty', rg: ieCounty };
  return { kind: 'local', name: k.replace(/^(parish|township|town|village|city) of /, '').replace(/ (area|vicinity|twp|township)$/, '') };
}
const COUNTRY_LEVEL = new Set<string | undefined>(['', undefined]);

/* resolve one cleaned place (comma-separated components, no parentheses or alternatives) */
function core(g: Tables, text: string): Core | null {
  const comps = text.split(',').map(c => c.replace(/\bno\.\s*\d+\w*\b/gi, '').replace(/\bhouse\b\s*$/i, '').replace(/\s+area$/i, '').replace(/\s{2,}/g, ' ').trim())
    .filter(c => c && !NOT_PLACE.test(c));
  if (!comps.length) return null;
  const cls = comps.map(c => classify(g, c)).filter((c): c is Cls => !!c);
  const states = cls.filter((c): c is StateCls => c.kind === 'state');
  if (states.length) {                       /* a US state anywhere wins over English or German look-alikes */
    const st = states[states.length - 1], code = st.code;
    const others = cls.filter(c => c !== st && !(c.kind === 'region' && c.cc === 'US') && !(c.kind === 'state' && c.code === code));
    let sub = st.sub;
    for (const c of cls) {
      const nm = c.kind === 'local' ? c.name : c.kind === 'ukcounty' || c.kind === 'region' || c.kind === 'iecounty' ? key(comps[cls.indexOf(c)]) : '';
      if (c.kind === 'uscounty' && SPECIAL_COUNTIES[code] && SPECIAL_COUNTIES[code][c.name]) sub = sub || SPECIAL_COUNTIES[code][c.name];
      if (nm && g.specialTowns[code] && g.specialTowns[code][nm]) sub = g.specialTowns[code][nm];
      if (nm && code === 'MA' && PLYMOUTH_TOWNS.has(nm) && !sub) sub = 'plymouth';
    }
    if (code === 'MA' && sub === 'plymouth') {
      const named = cls.find((c): c is UsCountyCls => c.kind === 'uscounty');
      if (named && !SPECIAL_COUNTIES.MA[named.name]) sub = '';  /* e.g. Hanover is Plymouth Co., but a town of that name elsewhere is not */
    }
    return { cc: 'US', rg: code, sub, exact: others.length > 0 };
  }
  const regs = cls.filter((c): c is RegionCls | UkCountyCls => c.kind === 'region' || c.kind === 'ukcounty');
  if (regs.length) {
    /* most specific region consistent with the rightmost country */
    const country = [...regs].reverse().find(c => c.kind === 'region' && COUNTRY_LEVEL.has(c.rg));
    const cc = country ? country.cc : regs[regs.length - 1].cc;
    let rg = '', sub = '';
    const mine = regs.filter(c => c.cc === cc);
    for (const c of mine) { if (c.rg && !rg) rg = c.rg; if (c.sub && (!sub || c.sub === 'bremen')) sub = c.sub; }
    if (cc === 'IE') for (const c of cls) if ((c.kind === 'iecounty' || c.kind === 'ukcounty') && c.rg === 'NIR') return { cc: 'GB', rg: 'NIR', sub: '', exact: true };
    const exact = cls.some(c => c.kind === 'local' || c.kind === 'ukcounty' || c.kind === 'iecounty' || c.kind === 'uscounty');
    for (const c of cls) {
      const town = c.kind === 'local' ? g.towns.get(c.name) : undefined;
      if (town) {
        const [tc, tr, ts] = town;
        if (tc === cc) { if (tr) rg = tr; if (ts) sub = ts; }
      }
    }
    if (cc === 'DE' && rg === 'NI' && mine.some(c => c.sub === 'bremen')) sub = 'bremen';
    return { cc, rg, sub, exact };
  }
  if (cls.some(c => c.kind === 'uscounty')) return null;   /* "Some Co." with no state: which state? */
  for (const c of [...cls].reverse()) {
    if (c.kind === 'iecounty') return { cc: c.rg === 'NIR' ? 'GB' : 'IE', rg: c.rg === 'NIR' ? 'NIR' : '', sub: '', exact: true };
    if (c.kind !== 'local') continue;
    const town = g.towns.get(c.name);
    if (town) { const [cc, rg, sub] = town; return { cc, rg, sub, exact: true }; }
    if (PLYMOUTH_BARE.has(c.name)) return { cc: 'US', rg: 'MA', sub: 'plymouth', exact: true };
    if (g.bareTowns[c.name]) { const st = g.bareTowns[c.name]; return { cc: 'US', rg: st, sub: (g.specialTowns[st] || {})[c.name] || '', exact: true }; }
  }
  return null;
}

export function thenFor(cc: string, rg: string, sub: string, year?: number | null): string {
  const known = typeof year === 'number' && isFinite(year);
  const t = known ? year + 0.5 : INF;
  let segs: Seg[];
  if (cc === 'US') {
    if (!rg) segs = OTHER_SEGS.US;
    else {
      if (known && sub && US_SPECIAL[sub]) for (const [a, b, name] of US_SPECIAL[sub]) if (t >= a && t < b) return name;
      segs = rg === 'MA' && sub === 'plymouth' ? PLYMOUTH_SEGS : US[rg][2];
    }
  } else if (cc === 'GB') segs = GB_SEGS[rg] || GB_SEGS[''];
  else if (cc === 'IE') segs = IE_SEGS;
  else if (cc === 'DE') segs = DE_SUB[sub] || DE_GENERIC(DE_EAST.has(rg));
  else if (cc === 'RU') segs = sub === 'volga' ? RU_VOLGA : sub === 'prussia_ru' ? [[1701.05, 'Duchy of Prussia'], [1871.05, 'Kingdom of Prussia'], [1918.86, 'German Empire'], [1945.35, 'Germany'], [1991.98, 'Soviet Union'], [INF, 'Russia']] : RU_BASE('Russian Empire');
  else if (cc === 'CH') segs = CH_SUB[rg] || CH_GENERIC;
  else if (cc === 'FR') segs = sub === 'alsace' ? FR_ALSACE : sub === 'lorraine' ? FR_LORRAINE : FR_SEGS;
  else if (cc === 'NL') segs = NL_SEGS;
  else if (cc === 'BM') segs = BM_SEGS;
  else if (cc === 'CA') segs = CA_SEGS[rg] || CA_SEGS[''];
  else if (cc === 'PL') segs = sub === 'silesia' ? PL_SILESIA : sub === 'prussia_pl' ? PL_PRUSSIA : PL_GENERIC;
  else segs = OTHER_SEGS[cc + '_' + rg] || OTHER_SEGS[cc] || [[INF, COUNTRY_NAME[cc] || cc]];
  return pick(segs, t);
}

/* fill an empty region from parenthetical commentary of the same country ("Russia (Saratov region)") */
function regionFromNotes(g: Tables, r: Core, notes: string): { rg: string; sub: string } | null {
  for (const piece of notes.split(/[,;:()]|\s+or\s+|\s+per\s+/i)) {
    const p = piece.replace(STRIP_WORDS, '').replace(/\s{2,}/g, ' ').trim(); if (!p) continue;
    const c = classify(g, p); if (!c) continue;
    if (c.kind === 'region' && c.cc === r.cc && (c.rg || c.sub)) return { rg: c.rg, sub: c.sub || r.sub };
    if (c.kind === 'ukcounty' && c.cc === r.cc && c.rg) return { rg: c.rg, sub: r.sub };
    const town = c.kind === 'local' ? g.towns.get(c.name) : undefined;
    if (town && town[0] === r.cc && town[1]) return { rg: town[1], sub: town[2] || r.sub };
  }
  return null;
}

function resolvePlaceRaw(g: Tables, placeString: unknown, year?: number | null): Resolved | null {
  if (placeString == null) return null;
  let s = String(placeString).normalize('NFC').replace(/[“”"]/g, '').trim();
  if (!s) return null;
  /* pull out parenthetical and bracketed commentary (innermost first) */
  const notes: string[] = [];
  let prev: string;
  /* a and b are the two capture groups: whichever bracket matched is a string, the other is undefined */
  do { prev = s; s = s.replace(/\(([^()]*)\)|\[([^\[\]]*)\]/g, (_m: string, a: string | undefined, b: string | undefined) => { notes.push((a != null ? a : b) as string); return ' '; }); } while (s !== prev);
  s = s.replace(/[()\[\]]/g, ' ').replace(/\s+,/g, ',').replace(/,\s*,/g, ',').replace(/\s{2,}/g, ' ').trim().replace(/^,|,$/g, '').trim();
  const note = notes.join('; ');
  let guess = HEDGE.test(s) || HEDGE.test(note) || /\bor\b/i.test(note);
  /* "Unknown — Georgia": the place is unknown but the state is not */
  let fromNote = false;
  const unk = s.match(/^(?:unknown|place unknown|not known|unk\.?)\s*(?:[—–:]|-\s|,)\s*(.*)$/i);
  if (unk) s = unk[1].trim();
  if (!s || NOT_PLACE.test(s)) {
    if (!note) return null;
    s = notes[notes.length - 1]; fromNote = true; guess = true;   /* "unknown (New York per compiled tree)" */
  }
  /* "England — perhaps St Leonard Shoreditch": keep what comes before the dash */
  s = s.split(/\s*[—–]\s*|\s+-\s+/).map(x => x.trim()).filter(Boolean)[0] || '';
  /* sequences: the first place */
  s = s.split(/\s*(?:→|->|=>|⇒|➝)\s*/)[0];
  /* drop "per <source>" tails and hedging words, now that they have been noted */
  s = s.replace(/\s+per\s+[^,;]*/gi, '').replace(STRIP_WORDS, ' ').replace(/\?/g, ' ').replace(/\s+area\b/gi, '').replace(/\s{2,}/g, ' ').replace(/\s+,/g, ',').replace(/^[,\s]+|[,\s]+$/g, '');
  if (!s) return null;
  /* alternatives: "A or B", "A / B", "A; B" */
  const parts = s.split(/(\s+or\s+|\s+\/\s+|\s*;\s*)/i);
  const alts: string[] = [], seps: string[] = [];
  parts.forEach((x, i) => { if (i % 2) seps.push(x.trim().toLowerCase()); else { x = x.replace(/^[,\s]+|[,\s]+$/g, ''); if (x) alts.push(x); } });
  const last = alts[alts.length - 1];
  const tail = last.includes(',') ? last.slice(last.indexOf(',') + 1).trim() : '';
  let first = core(g, alts[0]);
  if (!first && tail && alts.length > 1) first = core(g, alts[0] + ', ' + tail);
  if (!first && fromNote) return null;
  if (!first) return null;
  const r = first;
  if (alts.length > 1) {
    alts.slice(1).forEach((a, i) => {
      const o = core(g, a) || (tail ? core(g, a + ', ' + tail) : null);
      const container = o && !o.exact && o.cc === r.cc && (!o.rg || o.rg === r.rg);   /* "Town, County / Country" is not an alternative */
      /* "Hamlet / Creek …, Some Co., Tennessee": a slash between two spots in one state names the area, not a choice */
      const sameArea = seps[i] === '/' && o && o.cc === r.cc && o.rg && o.rg === r.rg;
      if (!container && !sameArea) guess = true;
    });
  }
  if (!r.rg && note) { const f = regionFromNotes(g, r, note); if (f) { r.rg = f.rg; r.sub = f.sub; } }
  const known = typeof year === 'number' && isFinite(year);
  const q = guess ? 'guess' : r.exact && known ? 'exact' : 'region';
  return { cc: r.cc, rg: r.rg || '', then: thenFor(r.cc, r.rg || '', r.sub || '', known ? year : null), q };
}

/* ======================================================================================
   Year estimate and the places.json summary
   ====================================================================================== */
export function estimateYear(rec: PlacePerson | null | undefined): number | null {
  const y = (s: string | null | undefined): number | null => { const m = String(s || '').match(/(?<!\d)(\d{4})(?!\d)/); return m ? +m[1] : null; };
  const b = y(rec && rec.born && rec.born.d);
  if (b) return b;
  const d = y(rec && rec.died && rec.died.d);
  return d ? d - 60 : null;
}

export function summarise(people: PlacePerson[], opts: SummaryOptions = {}): PlaceSummary {
  const scope = opts.scope || 'direct';
  const from = opts.from != null && opts.from !== '' ? +opts.from : null, to = opts.to != null && opts.to !== '' ? +opts.to : null;
  const inScope = people.filter(r => !r.possible && r.status !== 'lead' && r.status !== 'rejected' && (scope === 'all' || (r.gen ?? 0) > 0))
    .filter(r => { if (from == null && to == null) return true; const y = estimateYear(r); return y != null && (from == null || y >= from) && (to == null || y <= to); });
  interface Tally { cc: string; name: string; count: number; guess: number; regions: Map<string, RegionCount>; then: Map<string, ThenCount> }
  const countries = new Map<string, Tally>();
  let unknown = 0;
  for (const r of inScope) {
    const b = r.born;
    if (!b || !b.cc) { unknown++; continue; }
    const g = b.q === 'guess' ? 1 : 0, y = estimateYear(r);
    let c = countries.get(b.cc);
    if (!c) { c = { cc: b.cc, name: COUNTRY_NAME[b.cc] || b.cc, count: 0, guess: 0, regions: new Map(), then: new Map() }; countries.set(b.cc, c); }
    c.count++; c.guess += g;
    const code = b.rg || '';
    let rgn = c.regions.get(code);
    if (!rgn) { rgn = { code, name: code ? ((REGION_NAME[b.cc] || {})[code] || code) : 'Region unknown', count: 0, guess: 0 }; c.regions.set(code, rgn); }
    rgn.count++; rgn.guess += g;
    if (b.then) {
      let t = c.then.get(b.then);
      if (!t) { t = { name: b.then, count: 0, from: null, to: null }; c.then.set(b.then, t); }
      t.count++;
      if (y != null) { t.from = t.from == null ? y : Math.min(t.from, y); t.to = t.to == null ? y : Math.max(t.to, y); }
    }
  }
  const byCount = (a: { count: number; name: string }, b: { count: number; name: string }): number => b.count - a.count || String(a.name).localeCompare(String(b.name));
  return {
    total: inScope.length, unknown,
    countries: [...countries.values()].sort(byCount).map(c => ({ ...c, regions: [...c.regions.values()].sort(byCount),
      then: [...c.then.values()].sort((a, b) => (a.from ?? 9999) - (b.from ?? 9999) || b.count - a.count) })),
  };
}


/* One compact dataset for the Places globe and its time slider, so scrubbing never asks the server:
   every person as a birth event without a name or id, identical events merged.
     {v:1, then:[name…], rows:[[year, cc, rg, then, flags, n]…], names:{CC: country, "CC/RG": region}}
   year: the four-digit year in born.d (0 when there is none; such people only count under "all years");
   cc/rg: modern country and region ("" when unknown: cc "" means the birthplace is not resolved);
   then: index into `then` (-1 for none); flags: 1 = the place is a guess, 2 = a direct ancestor (gen > 0);
   n: how many people share the row. Everyone in the record is counted, as GET /api/places counts them.
   The API serves the same shape from GET /api/places/births (services/api/src/core/tree.ts birthEvents). */
export function births(people: PlacePerson[]): Births {
  const then: string[] = [], thenIdx = new Map<string, number>(), rows = new Map<string, BirthRow>(), names: Record<string, string> = {};
  for (const r of people) {
    if (r.possible || r.status === 'lead' || r.status === 'rejected') continue;   /* unproven people are not put on the map */
    const b: PlaceBirth = r.born || {}, m = /(\d{4})/.exec(b.d || '');
    const cc = b.cc || '', rg = cc ? b.rg || '' : '';
    let ti = -1;
    if (cc && b.then) {
      let known = thenIdx.get(b.then);
      if (known === undefined) { known = then.length; thenIdx.set(b.then, known); then.push(b.then); }
      ti = known;
    }
    const row: [number, string, string, number, number] = [m ? +m[1] : 0, cc, rg, ti, (cc && b.q === 'guess' ? 1 : 0) | ((r.gen ?? 0) > 0 ? 2 : 0)], k = row.join('|');
    const had = rows.get(k); if (had) had[5]++; else rows.set(k, [...row, 1]);
    if (cc) { names[cc] = COUNTRY_NAME[cc] || cc; if (rg) names[cc + '/' + rg] = (REGION_NAME[cc] || {})[rg] || rg; }
  }
  return { v: 1, then, rows: [...rows.values()].sort((a, b) => a[0] - b[0] || (a[1] + a[2] < b[1] + b[2] ? -1 : a[1] + a[2] > b[1] + b[2] ? 1 : a[3] - b[3] || a[4] - b[4])), names };
}

/* "Washington" on its own is ambiguous, and in this family it usually means the city (many relatives
   lived in and around Washington, D.C.), not the state. Never guess: a bare "Washington" stays
   unresolved and lands in the places report for a person to settle; "Washington City" is the
   old name of the federal city. A state only counts when the text says so (a town in it,
   "Washington State", "Washington Territory", or the "Wash." abbreviation after a town). */
function resolvePlaceCareful(g: Tables, placeString: unknown, year?: number | null): Resolved | null {
  const bare = String(placeString || '').replace(/\([^)]*\)/g, ' ').replace(/\b(probably|prob|perhaps|possibly|near|of|usa|united states|u s a?)\b/gi, ' ').replace(/[^a-z]+/gi, ' ').trim().toLowerCase();
  if (bare === 'washington') return null;
  if (bare === 'washington city') return resolvePlaceRaw(g, 'Washington, D.C.', year);
  return resolvePlaceRaw(g, placeString, year);
}

/* ======================================================================================
   The gazetteer a caller holds
   ====================================================================================== */
export interface Gazetteer {
  /** Adds a family's own towns to this gazetteer (family config, "places"). Nothing to add is not an error. */
  configure(extra?: GazetteerAdditions | null): void;
  resolvePlace(placeString: unknown, year?: number | null): Resolved | null;
}
/** A gazetteer of its own: the lists in this file, and nothing any other gazetteer was configured with. */
export function createGazetteer(): Gazetteer {
  const g: Tables = {
    towns: new Map(TOWN),
    bareTowns: { ...US_BARE_TOWNS },
    specialTowns: Object.fromEntries(Object.entries(SPECIAL_TOWNS).map(([st, towns]) => [st, { ...towns }])),
  };
  return {
    configure: extra => configureTables(g, extra),
    resolvePlace: (placeString, year) => resolvePlaceCareful(g, placeString, year),
  };
}
/* the one every caller shares unless it makes its own: the build configures it once from the family config */
const shared = createGazetteer();
export const configure = shared.configure;
export const resolvePlace = shared.resolvePlace;
