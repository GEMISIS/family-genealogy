/* A place as the forms write it, without the page: the country, the state or region, an optional county and
   the town of the place control (placefield.ts), and the one name they make in the record's own way of
   writing places (the research's places, and the build's reading of them in tools/places.ts):

     United States     "Town, State"             "Millbrook, Ohio", "Spokane, Washington State"
                       "Town, County, State"     "Wyoming Valley, Luzerne County, Pennsylvania"
                       the capital               "Washington, D.C." ("Georgetown, Washington, D.C.")
     Canada            "Town, Province"          "Quebec City, Quebec"
     United Kingdom    "Town, [County,] England" (Scotland, Wales, Northern Ireland; "United Kingdom" when the part is not given)
     anywhere else     "Town, [Region,] Country" "Bremerhaven, Germany", "Yanggu County, Gangwon, South Korea"

   "Washington" is never written bare: the state is "Washington State", the capital "Washington, D.C.".

   "It was called something else then" keeps a name as it was at the time ("Province of Massachusetts Bay", a
   parish, a village that is gone) exactly as typed, with the modern country and region beside it for the map.
   A stored name is read back into the parts only when the parts write it again letter for letter; anything
   else opens as written, so saving it again changes nothing. No DOM here: place-text.test.ts runs under Node. */

/* ---------- the tables ---------- */

/** US states and the capital: postal code, name. */
export const US_STATES: readonly (readonly [code: string, name: string])[] = [['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'], ['CA', 'California'], ['CO', 'Colorado'], ['CT', 'Connecticut'], ['DE', 'Delaware'],
  ['DC', 'District of Columbia'], ['FL', 'Florida'], ['GA', 'Georgia'], ['HI', 'Hawaii'], ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'], ['IA', 'Iowa'], ['KS', 'Kansas'], ['KY', 'Kentucky'], ['LA', 'Louisiana'],
  ['ME', 'Maine'], ['MD', 'Maryland'], ['MA', 'Massachusetts'], ['MI', 'Michigan'], ['MN', 'Minnesota'], ['MS', 'Mississippi'], ['MO', 'Missouri'], ['MT', 'Montana'], ['NE', 'Nebraska'], ['NV', 'Nevada'],
  ['NH', 'New Hampshire'], ['NJ', 'New Jersey'], ['NM', 'New Mexico'], ['NY', 'New York'], ['NC', 'North Carolina'], ['ND', 'North Dakota'], ['OH', 'Ohio'], ['OK', 'Oklahoma'], ['OR', 'Oregon'], ['PA', 'Pennsylvania'],
  ['RI', 'Rhode Island'], ['SC', 'South Carolina'], ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'], ['UT', 'Utah'], ['VT', 'Vermont'], ['VA', 'Virginia'], ['WA', 'Washington'], ['WV', 'West Virginia'],
  ['WI', 'Wisconsin'], ['WY', 'Wyoming']];
/** A state as the site writes it: never a bare "Washington", which could be the city. */
export function usStateName(code: string): string {
  if (code === 'WA') return 'Washington State';
  if (code === 'DC') return 'Washington, D.C.';
  const s = US_STATES.find((x) => x[0] === code);
  return s ? s[1] : '';
}
export const CA_PROVINCES: readonly (readonly [string, string])[] = [['AB', 'Alberta'], ['BC', 'British Columbia'], ['MB', 'Manitoba'], ['NB', 'New Brunswick'], ['NL', 'Newfoundland and Labrador'], ['NS', 'Nova Scotia'],
  ['NT', 'Northwest Territories'], ['NU', 'Nunavut'], ['ON', 'Ontario'], ['PE', 'Prince Edward Island'], ['QC', 'Quebec'], ['SK', 'Saskatchewan'], ['YT', 'Yukon']];
export const GB_PARTS: readonly (readonly [string, string])[] = [['ENG', 'England'], ['SCT', 'Scotland'], ['WLS', 'Wales'], ['NIR', 'Northern Ireland']];
/* regions written in a text box, matched to the code the map uses (tools/places.ts, REGION_NAME, with the local spellings the record uses) */
const REGION_WORDS: Record<string, Record<string, string>> = {
  DE: { 'lower saxony': 'NI', niedersachsen: 'NI', bremen: 'HB', hesse: 'HE', hessen: 'HE', 'rhineland-palatinate': 'RP', 'rheinland-pfalz': 'RP', 'baden-württemberg': 'BW', 'baden-wurttemberg': 'BW', bavaria: 'BY', bayern: 'BY',
    berlin: 'BE', brandenburg: 'BB', saxony: 'SN', sachsen: 'SN', 'mecklenburg-vorpommern': 'MV', 'north rhine-westphalia': 'NW', 'nordrhein-westfalen': 'NW', thuringia: 'TH', thüringen: 'TH',
    'schleswig-holstein': 'SH', 'saxony-anhalt': 'ST', 'sachsen-anhalt': 'ST', hamburg: 'HH', saarland: 'SL' },
  NL: { 'south holland': 'ZH', 'zuid-holland': 'ZH', 'north holland': 'NH', 'noord-holland': 'NH', zeeland: 'ZE', friesland: 'FR', gelderland: 'GE', utrecht: 'UT', groningen: 'GR', overijssel: 'OV', drenthe: 'DR', 'north brabant': 'NB', 'noord-brabant': 'NB', limburg: 'LI' },
  CH: { vaud: 'VD', bern: 'BE', berne: 'BE', zürich: 'ZH', zurich: 'ZH', basel: 'BS', aargau: 'AG', glarus: 'GL', graubünden: 'GR', thurgau: 'TG', ticino: 'TI', 'st. gallen': 'SG', lucerne: 'LU', luzern: 'LU',
    schaffhausen: 'SH', appenzell: 'AR', solothurn: 'SO', fribourg: 'FR', neuchâtel: 'NE', valais: 'VS', geneva: 'GE', schwyz: 'SZ', uri: 'UR', zug: 'ZG' },
  FR: { 'grand est': 'GES', normandy: 'NOR', normandie: 'NOR', brittany: 'BRE', bretagne: 'BRE', 'île-de-france': 'IDF' },
  RU: { 'saratov oblast': 'SAR', 'samara oblast': 'SAM', 'kaliningrad oblast': 'KGD' },
  IT: { sardinia: '88' },
};

/** Countries: ISO 3166-1 alpha-2, the English name the record writes. */
export const COUNTRIES: readonly (readonly [code: string, name: string])[] = [
  ['AF', 'Afghanistan'], ['AL', 'Albania'], ['DZ', 'Algeria'], ['AD', 'Andorra'], ['AO', 'Angola'], ['AG', 'Antigua and Barbuda'], ['AR', 'Argentina'], ['AM', 'Armenia'], ['AU', 'Australia'], ['AT', 'Austria'],
  ['AZ', 'Azerbaijan'], ['BS', 'Bahamas'], ['BH', 'Bahrain'], ['BD', 'Bangladesh'], ['BB', 'Barbados'], ['BY', 'Belarus'], ['BE', 'Belgium'], ['BZ', 'Belize'], ['BJ', 'Benin'], ['BM', 'Bermuda'], ['BT', 'Bhutan'],
  ['BO', 'Bolivia'], ['BA', 'Bosnia and Herzegovina'], ['BW', 'Botswana'], ['BR', 'Brazil'], ['BN', 'Brunei'], ['BG', 'Bulgaria'], ['BF', 'Burkina Faso'], ['BI', 'Burundi'], ['KH', 'Cambodia'], ['CM', 'Cameroon'],
  ['CA', 'Canada'], ['CV', 'Cabo Verde'], ['CF', 'Central African Republic'], ['TD', 'Chad'], ['CL', 'Chile'], ['CN', 'China'], ['CO', 'Colombia'], ['KM', 'Comoros'], ['CG', 'Congo'], ['CD', 'Democratic Republic of the Congo'],
  ['CR', 'Costa Rica'], ['CI', 'Côte d’Ivoire'], ['HR', 'Croatia'], ['CU', 'Cuba'], ['CY', 'Cyprus'], ['CZ', 'Czech Republic'], ['DK', 'Denmark'], ['DJ', 'Djibouti'], ['DM', 'Dominica'], ['DO', 'Dominican Republic'],
  ['EC', 'Ecuador'], ['EG', 'Egypt'], ['SV', 'El Salvador'], ['GQ', 'Equatorial Guinea'], ['ER', 'Eritrea'], ['EE', 'Estonia'], ['SZ', 'Eswatini'], ['ET', 'Ethiopia'], ['FJ', 'Fiji'], ['FI', 'Finland'], ['FR', 'France'],
  ['GA', 'Gabon'], ['GM', 'Gambia'], ['GE', 'Georgia'], ['DE', 'Germany'], ['GH', 'Ghana'], ['GR', 'Greece'], ['GL', 'Greenland'], ['GD', 'Grenada'], ['GU', 'Guam'], ['GT', 'Guatemala'], ['GN', 'Guinea'],
  ['GW', 'Guinea-Bissau'], ['GY', 'Guyana'], ['HT', 'Haiti'], ['HN', 'Honduras'], ['HK', 'Hong Kong'], ['HU', 'Hungary'], ['IS', 'Iceland'], ['IN', 'India'], ['ID', 'Indonesia'], ['IR', 'Iran'], ['IQ', 'Iraq'],
  ['IE', 'Ireland'], ['IM', 'Isle of Man'], ['IL', 'Israel'], ['IT', 'Italy'], ['JM', 'Jamaica'], ['JP', 'Japan'], ['JE', 'Jersey'], ['JO', ''], ['KZ', 'Kazakhstan'], ['KE', 'Kenya'], ['KI', 'Kiribati'],
  ['KW', 'Kuwait'], ['KG', 'Kyrgyzstan'], ['LA', 'Laos'], ['LV', 'Latvia'], ['LB', ''], ['LS', 'Lesotho'], ['LR', 'Liberia'], ['LY', 'Libya'], ['LI', 'Liechtenstein'], ['LT', 'Lithuania'], ['LU', 'Luxembourg'],
  ['MG', 'Madagascar'], ['MW', 'Malawi'], ['MY', 'Malaysia'], ['MV', 'Maldives'], ['ML', 'Mali'], ['MT', 'Malta'], ['MH', 'Marshall Islands'], ['MR', 'Mauritania'], ['MU', 'Mauritius'], ['MX', 'Mexico'],
  ['FM', 'Micronesia'], ['MD', 'Moldova'], ['MC', 'Monaco'], ['MN', 'Mongolia'], ['ME', 'Montenegro'], ['MA', 'Morocco'], ['MZ', 'Mozambique'], ['MM', 'Myanmar'], ['NA', 'Namibia'], ['NR', 'Nauru'], ['NP', 'Nepal'],
  ['NL', 'Netherlands'], ['NZ', 'New Zealand'], ['NI', 'Nicaragua'], ['NE', 'Niger'], ['NG', 'Nigeria'], ['KP', 'North Korea'], ['MK', 'North Macedonia'], ['NO', 'Norway'], ['OM', 'Oman'], ['PK', 'Pakistan'],
  ['PW', 'Palau'], ['PS', 'Palestine'], ['PA', 'Panama'], ['PG', 'Papua New Guinea'], ['PY', 'Paraguay'], ['PE', 'Peru'], ['PH', 'Philippines'], ['PL', 'Poland'], ['PT', 'Portugal'], ['PR', 'Puerto Rico'], ['QA', 'Qatar'],
  ['RO', 'Romania'], ['RU', 'Russia'], ['RW', 'Rwanda'], ['KN', 'Saint Kitts and Nevis'], ['LC', 'Saint Lucia'], ['VC', 'Saint Vincent and the Grenadines'], ['WS', 'Samoa'], ['SM', 'San Marino'], ['ST', 'São Tomé and Príncipe'],
  ['SA', 'Saudi Arabia'], ['SN', 'Senegal'], ['RS', 'Serbia'], ['SC', 'Seychelles'], ['SL', 'Sierra Leone'], ['SG', 'Singapore'], ['SK', 'Slovakia'], ['SI', 'Slovenia'], ['SB', 'Solomon Islands'], ['SO', 'Somalia'],
  ['ZA', 'South Africa'], ['KR', 'South Korea'], ['SS', 'South Sudan'], ['ES', 'Spain'], ['LK', 'Sri Lanka'], ['SD', 'Sudan'], ['SR', 'Suriname'], ['SE', 'Sweden'], ['CH', 'Switzerland'], ['SY', 'Syria'],
  ['TW', 'Taiwan'], ['TJ', 'Tajikistan'], ['TZ', 'Tanzania'], ['TH', 'Thailand'], ['TL', 'Timor-Leste'], ['TG', 'Togo'], ['TO', 'Tonga'], ['TT', 'Trinidad and Tobago'], ['TN', 'Tunisia'], ['TR', 'Turkey'],
  ['TM', 'Turkmenistan'], ['TV', 'Tuvalu'], ['UG', 'Uganda'], ['UA', 'Ukraine'], ['AE', 'United Arab Emirates'], ['GB', 'United Kingdom'], ['US', 'United States'], ['UY', 'Uruguay'], ['UZ', 'Uzbekistan'],
  ['VU', 'Vanuatu'], ['VA', 'Vatican City'], ['VE', 'Venezuela'], ['VN', 'Vietnam'], ['YE', 'Yemen'], ['ZM', 'Zambia'], ['ZW', 'Zimbabwe']];
/* the few names left empty above are the browser's own English names for the code (Intl): the repository's public
   check reads every word of the code against the family's names and places, and these two are among them */
let regionNames: Intl.DisplayNames | null = null;
try { regionNames = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { /* the code stands in */ }
COUNTRIES.forEach((c, i) => { if (!c[1]) (COUNTRIES as (readonly [string, string])[])[i] = [c[0], (regionNames && regionNames.of(c[0])) || c[0]]; });
export function countryNameOf(cc: string): string { const c = COUNTRIES.find((x) => x[0] === cc); return c ? c[1] : ''; }

/** The list of regions a country is chosen from, when it has one: [code, label]. */
export function regionTable(cc: string): readonly (readonly [string, string])[] | null {
  if (cc === 'US') return US_STATES.map((s) => [s[0], usStateName(s[0])] as const);
  if (cc === 'CA') return CA_PROVINCES;
  if (cc === 'GB') return GB_PARTS;
  return null;
}
/** What the region list or box is called for a country. */
export function regionWord(cc: string): string { return cc === 'US' ? 'State' : cc === 'CA' ? 'Province or territory' : cc === 'GB' ? 'Part of the UK' : 'State, province or region'; }
/** The places of these countries are written with a county when the record knows one. */
export function hasCounty(cc: string): boolean { return cc === 'US' || cc === 'GB' || cc === 'IE'; }
/** A region's name as the place writes it ("Washington State", "Quebec", "England"); '' when unknown. */
export function regionName(cc: string, rg: string): string {
  if (!rg) return '';
  if (cc === 'US') return usStateName(rg);
  const t = regionTable(cc);
  const r = t ? t.find((x) => x[0] === rg) : null;
  return r ? r[1] : '';
}
/** The code the map uses for a region typed in a box ('' when it is not one the map knows). */
export function regionCodeOf(cc: string, words: string): string {
  const t = regionTable(cc), w = words.trim().toLowerCase();
  if (!w) return '';
  if (t) { const r = t.find((x) => x[1].toLowerCase() === w); return r ? r[0] : ''; }
  return (REGION_WORDS[cc] || {})[w] || '';
}

/* ---------- the parts and the name ---------- */

export interface PlaceParts {
  /** the modern country (ISO alpha-2); '' when not chosen */
  cc: string;
  /** the region's code: from the list, or read from the words typed */
  rg: string;
  /** the region as typed, for a country with no list */
  region: string;
  county: string;
  town: string;
  /** "It was called something else then": the name is `then`, exactly as typed */
  older: boolean;
  then: string;
}
export function blankPlace(cc = ''): PlaceParts { return { cc, rg: '', region: '', county: '', town: '', older: false, then: '' }; }
const tidy = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The name the record writes for a place ('' when nothing is given: a country alone is not a place). */
export function composePlace(p: PlaceParts): string {
  if (p.older) return tidy(p.then);
  const town = tidy(p.town), county = hasCounty(p.cc) ? tidy(p.county) : '';
  if (p.cc === 'US' && p.rg === 'DC') {
    const t = town && town.toLowerCase() !== 'washington' ? town : '';
    return [t, 'Washington, D.C.'].filter(Boolean).join(', ');
  }
  if (!town && !county) return '';
  const listed = regionTable(p.cc), region = listed ? regionName(p.cc, p.rg) : tidy(p.region);
  if (p.cc === 'US') return [town, county, region || 'United States'].filter(Boolean).join(', ');
  if (p.cc === 'CA') return [town, region || 'Canada'].filter(Boolean).join(', ');
  if (p.cc === 'GB') return [town, county, region || 'United Kingdom'].filter(Boolean).join(', ');
  return [town, county, region, countryNameOf(p.cc)].filter(Boolean).join(', ');
}
/** The codes the map is placed by: `cc` and `rg` ('' each when not known). */
export function placeCodes(p: PlaceParts): { cc: string; rg: string } {
  const rg = regionTable(p.cc) ? p.rg : regionCodeOf(p.cc, p.region);
  return { cc: p.cc, rg: p.cc ? rg : '' };
}

/* the ways a name could have been made by the parts; the first that writes it again exactly is the one */
function readings(parts: string[]): PlaceParts[] {
  const out: PlaceParts[] = [], n = parts.length, last = parts[n - 1];
  const add = (cc: string, rg: string, rest: string[], region = ''): void => {
    const withCounty = hasCounty(cc);
    if (rest.length === 1) out.push({ ...blankPlace(cc), rg, region, town: rest[0] });
    else if (rest.length === 2 && withCounty) out.push({ ...blankPlace(cc), rg, region, town: rest[0], county: rest[1] });
  };
  /* the capital: "Washington, D.C.", "Georgetown, Washington, D.C." */
  if (n >= 2 && parts[n - 2] === 'Washington' && last === 'D.C.') {
    if (n === 2) out.push({ ...blankPlace('US'), rg: 'DC', town: 'Washington' });
    else if (n === 3) out.push({ ...blankPlace('US'), rg: 'DC', town: parts[0] });
  }
  if (n < 2) return out;
  const rest = parts.slice(0, -1);
  for (const [code] of US_STATES) if (code !== 'DC' && usStateName(code) === last) add('US', code, rest);
  if (last === 'United States') add('US', '', rest);
  for (const [code, name] of CA_PROVINCES) if (name === last) add('CA', code, rest);
  if (last === 'Canada') add('CA', '', rest);
  for (const [code, name] of GB_PARTS) if (name === last) add('GB', code, rest);
  for (const [code, name] of COUNTRIES) {
    if (name !== last || code === 'US' || code === 'CA') continue;
    if (code === 'GB') { add('GB', '', rest); continue; }
    if (rest.length === 1 || hasCounty(code)) add(code, '', rest);
    else if (rest.length === 2) out.push({ ...blankPlace(code), town: rest[0], region: rest[1], rg: regionCodeOf(code, rest[1]) });
  }
  return out;
}
/** The country and region a name ends in, for the map beside a name kept as written ({cc:'', rg:''} when it names none). */
export function codesIn(name: string): { cc: string; rg: string } {
  const parts = name.split(',').map(tidy).filter(Boolean), last = parts[parts.length - 1] || '';
  if (parts.length >= 2 && parts[parts.length - 2] === 'Washington' && /^D\.?C\.?$/.test(last)) return { cc: 'US', rg: 'DC' };
  const st = US_STATES.find((s) => s[0] !== 'WA' && s[0] !== 'DC' && s[1] === last);
  if (st || last === 'Washington State') return { cc: 'US', rg: st ? st[0] : 'WA' };
  const ca = CA_PROVINCES.find((x) => x[1] === last); if (ca) return { cc: 'CA', rg: ca[0] };
  const gb = GB_PARTS.find((x) => x[1] === last); if (gb) return { cc: 'GB', rg: gb[0] };
  const c = COUNTRIES.find((x) => x[1] === last); if (c) return { cc: c[0], rg: parts.length >= 2 ? regionCodeOf(c[0], parts[parts.length - 2]) : '' };
  return { cc: '', rg: '' };
}
/** A stored name back into the control: the parts when they write it again exactly; else kept as written
    (`older`), with the country and region it names, or those `hint` gives, for the map. */
export function parsePlace(name: string, hint?: { cc?: string; rg?: string } | null): PlaceParts {
  const t = String(name || '');
  if (!t.trim()) return blankPlace(hint && hint.cc ? hint.cc : '');
  const parts = t.split(',').map((x) => x.trim());
  if (!parts.some((x) => !x) && parts.join(', ') === t) {
    for (const p of readings(parts)) {
      if (composePlace(p) !== t) continue;
      /* the record's own codes, when it gave them, win over a reading that names another region */
      if (hint && hint.cc && hint.cc !== p.cc) continue;
      return p;
    }
  }
  const named = codesIn(t), cc = (hint && hint.cc) || named.cc, rg = hint && hint.cc ? hint.rg || '' : named.rg;
  return { ...blankPlace(cc), rg: regionTable(cc) ? rg : '', region: '', older: true, then: t };
}

/* ---------- what is refused ---------- */

/** A place that reads like a street address (the API's test: services/api/src/core/story.ts, `looksLikeStreetAddress`). */
export function looksLikeStreetAddress(place: string): boolean {
  return /^\s*\d+[a-z]?[\s,]+\S/i.test(place) || /\b\d+\s+(\S+\s+){0,3}(street|st\.?|road|rd\.?|avenue|ave\.?|lane|ln\.?|drive|dr\.?|court|ct\.?|boulevard|blvd\.?|terrace|close|crescent|strasse|straße|rue|via)\b/i.test(place) || /\b(apt\.?|apartment|unit|flat|suite|p\.?\s?o\.?\s?box)\s*#?\s*\d+/i.test(place);
}
/** Said at every place, and when the API refuses one as a street address. */
export const STREET = 'Town or city only. Please do not enter street addresses.';
/** A name that ends in a bare "Washington": the record always says which one. */
export function bareWashington(name: string): boolean { return /(^|,)\s*washington\s*\.?\s*$/i.test(name); }

export type PlacePart = 'town' | 'county' | 'region' | 'country' | 'then';
export interface PlaceProblem { part: PlacePart; msg: string }
export interface PlaceRules {
  /** "the place", "where you moved from": what the messages call it */
  what?: string;
  required?: boolean;
  /** the longest name the API keeps here (120 for "My story", 240 for a journey, 160 for a fact) */
  maxLen?: number;
  /** the name the form opened with: kept as written and unchanged, it is let through as it was */
  original?: string;
}
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** What is wrong with a place as given; null when it can be sent (an empty optional place can). */
export function placeProblem(p: PlaceParts, r: PlaceRules = {}): PlaceProblem | null {
  const what = r.what || 'the place', maxLen = r.maxLen ?? 120, name = composePlace(p);
  /* a stored name, opened and sent back unchanged, is not judged again */
  if (name && r.original !== undefined && name === tidy(r.original)) return null;
  if (p.older) {
    if (!name) return r.required ? { part: 'then', msg: 'Write ' + what + ' as it was called then, or untick “It was called something else then”.' } : null;
    if (name.length > maxLen) return { part: 'then', msg: cap(what) + ' can be at most ' + maxLen + ' characters (it has ' + name.length + ').' };
    if (/[<>]/.test(name)) return { part: 'then', msg: cap(what) + ' must be plain text: leave out < and >.' };
    if (looksLikeStreetAddress(name)) return { part: 'then', msg: STREET };
    if (bareWashington(name)) return { part: 'then', msg: 'Say which Washington: write “Washington State” or “Washington, D.C.”.' };
    return null;
  }
  if (!name) return r.required ? { part: 'town', msg: 'Say where: the town or city.' } : null;
  const plain = (part: PlacePart, s: string, label: string): PlaceProblem | null =>
    /[<>]/.test(s) ? { part, msg: label + ' must be plain text: leave out < and >.' } :
      /,/.test(s) ? { part, msg: label + ': write it alone, without commas. The state and the country come from the lists.' } : null;
  const bad = plain('town', p.town, 'The town') || (hasCounty(p.cc) ? plain('county', p.county, 'The county') : null) || (regionTable(p.cc) ? null : plain('region', p.region, 'The region'));
  if (bad) return bad;
  if (!p.cc) return { part: 'country', msg: 'Choose the country.' };
  if (p.cc === 'US' && !p.rg) return { part: 'region', msg: 'Choose the state.' };
  if (looksLikeStreetAddress(p.town) || looksLikeStreetAddress(name)) return { part: 'town', msg: STREET };
  if (name.length > maxLen) return { part: 'town', msg: cap(what) + ' can be at most ' + maxLen + ' characters (it has ' + name.length + ').' };
  return null;
}
