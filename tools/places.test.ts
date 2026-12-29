/* npx tsx --test tools/*.test.ts */
import test from 'node:test';
import assert from 'node:assert/strict';
import { births, configure, createGazetteer, estimateYear, resolvePlace, summarise } from './places.ts';
import type { GazetteerAdditions } from './places.ts';

/* [place, year, cc, rg, then, q] */
type Case = [place: string, year: number, cc: string, rg: string, then: string, q: string];
const CASES: Case[] = [
  /* traps: a US state in the string wins over an English county of the same name */
  ['Jenner Twp., Somerset Co., Pennsylvania', 1850, 'US', 'PA', 'Pennsylvania', 'exact'],
  ['Somerset County, Pennsylvania', 1770, 'US', 'PA', 'Province of Pennsylvania', 'exact'],
  ['Glastonbury, Somerset, England', 1600, 'GB', 'ENG', 'Kingdom of England', 'exact'],
  ['Somerset, England', 1720, 'GB', 'ENG', 'Kingdom of Great Britain', 'exact'],
  ['Chestertown, Kent Co., Maryland', 1760, 'US', 'MD', 'Province of Maryland', 'exact'],
  ['Kent, Connecticut', 1800, 'US', 'CT', 'Connecticut', 'exact'],
  ['Kent, England', 1620, 'GB', 'ENG', 'Kingdom of England', 'exact'],
  ['Maidstone, Kent (baptized at Ashford)', 1590, 'GB', 'ENG', 'Kingdom of England', 'exact'],
  ['Southold, Suffolk Co., Long Island, New York', 1700, 'US', 'NY', 'Province of New York', 'exact'],
  ['Lavenham, Suffolk, England', 1610, 'GB', 'ENG', 'Kingdom of England', 'exact'],
  ['Concord, Middlesex Co., Massachusetts', 1690, 'US', 'MA', 'Massachusetts Bay Colony', 'exact'],
  ['England — perhaps St Leonard Shoreditch, Middlesex (unproven)', 1600, 'GB', 'ENG', 'Kingdom of England', 'guess'],
  ['Thetford, Norfolk, England', 1630, 'GB', 'ENG', 'Kingdom of England', 'exact'],
  ['Norfolk, Norfolk Co., Virginia', 1880, 'US', 'VA', 'Virginia', 'exact'],
  /* Plymouth Colony → Province of Massachusetts Bay → Massachusetts */
  ['Marshfield, Plymouth Co., Massachusetts', 1680, 'US', 'MA', 'Plymouth Colony', 'exact'],
  ['Marshfield, Plymouth Co., Massachusetts', 1700, 'US', 'MA', 'Province of Massachusetts Bay', 'exact'],
  ['Marshfield, Plymouth Co., Massachusetts', 1800, 'US', 'MA', 'Massachusetts', 'exact'],
  ['Marshfield, Plymouth Co., MA', 1688, 'US', 'MA', 'Dominion of New England', 'exact'],
  ['Plymouth, Plymouth Colony', 1625, 'US', 'MA', 'Plymouth Colony', 'exact'],
  ['Sandwich, MA', 1660, 'US', 'MA', 'Plymouth Colony', 'exact'],
  ['probably Marshfield, MA', 1750, 'US', 'MA', 'Province of Massachusetts Bay', 'guess'],
  ['Dedham, Massachusetts Bay', 1640, 'US', 'MA', 'Massachusetts Bay Colony', 'exact'],
  ['Plymouth Colony', 1650, 'US', 'MA', 'Plymouth Colony', 'region'],
  ['Sandwich or Chatham, Plymouth Colony', 1640, 'US', 'MA', 'Plymouth Colony', 'guess'],
  /* Connecticut and New Haven */
  ['New Haven, Connecticut', 1645, 'US', 'CT', 'New Haven Colony', 'exact'],
  ['New Haven, Connecticut', 1670, 'US', 'CT', 'Connecticut Colony', 'exact'],
  ['Norwalk, Connecticut', 1652, 'US', 'CT', 'Connecticut Colony', 'exact'],
  ['Saybrook, Connecticut', 1640, 'US', 'CT', 'Saybrook Colony', 'exact'],
  ['East Haven (or Old Saybrook), Connecticut', 1720, 'US', 'CT', 'Connecticut Colony', 'guess'],
  ['Saybrook, Middlesex Co., Connecticut', 1780, 'US', 'CT', 'Connecticut', 'exact'],
  /* New York */
  ['Albany, Albany Co., New York', 1650, 'US', 'NY', 'New Netherland', 'exact'],
  ['East Manor, Rensselaerswyck, Albany Co. (now Greenbush/Kent area, Rensselaer Co.), New York', 1750, 'US', 'NY', 'Province of New York', 'exact'],
  ['Easthampton, Long Island, New York', 1650, 'US', 'NY', 'Connecticut Colony (Long Island towns)', 'exact'],
  ['unknown (New York per compiled tree)', 1790, 'US', 'NY', 'New York', 'guess'],
  /* the middle and southern colonies */
  ['York Co., Pennsylvania', 1740, 'US', 'PA', 'Province of Pennsylvania', 'exact'],
  ['York Co., Pennsylvania', 1776, 'US', 'PA', 'Province of Pennsylvania', 'exact'],
  ['York Co., Pennsylvania', 1777, 'US', 'PA', 'Pennsylvania', 'exact'],
  ['Wyoming Valley, Pennsylvania', 1778, 'US', 'PA', 'Connecticut (Westmoreland County, Wyoming Valley; claimed by Pennsylvania)', 'exact'],
  ['Sharpsburg, Washington Co., Maryland', 1760, 'US', 'MD', 'Province of Maryland', 'exact'],
  ['Accomack Co., Virginia', 1740, 'US', 'VA', 'Colony of Virginia', 'exact'],
  ['Chowan Co., North Carolina', 1700, 'US', 'NC', 'Province of Carolina', 'exact'],
  ['Chowan Co., North Carolina', 1760, 'US', 'NC', 'Province of North Carolina', 'exact'],
  ['South Carolina', 1750, 'US', 'SC', 'Province of South Carolina', 'region'],
  ['Unknown — Georgia', 1760, 'US', 'GA', 'Province of Georgia', 'region'],
  /* trans-Appalachian states and territories */
  ['Sumner Co., Tennessee', 1785, 'US', 'TN', 'North Carolina', 'exact'],
  ['Sumner Co., TN', 1793, 'US', 'TN', 'Southwest Territory', 'exact'],
  ['Sumner County, Tennessee', 1800, 'US', 'TN', 'Tennessee', 'exact'],
  ['Humphreys County, Tennessee', 1770, 'US', 'TN', 'Province of North Carolina (western lands)', 'exact'],
  ['Sullivan Co., Tenn.', 1786, 'US', 'TN', 'State of Franklin (unrecognised; claimed by North Carolina)', 'exact'],
  ['Lexington, Kentucky', 1790, 'US', 'KY', 'Virginia (District of Kentucky)', 'exact'],
  ['Lexington, Ky.', 1793, 'US', 'KY', 'Kentucky', 'exact'],
  ['Patriot, Switzerland County, Indiana', 1810, 'US', 'IN', 'Indiana Territory', 'exact'],
  ['Patriot, Switzerland County, Indiana', 1835, 'US', 'IN', 'Indiana', 'exact'],
  ['Patriot, IN → Lexington, KY', 1816, 'US', 'IN', 'Indiana Territory', 'exact'],
  ['Ohio', 1795, 'US', 'OH', 'Northwest Territory', 'region'],
  ['Morgantown, Monongalia Co., West Virginia', 1850, 'US', 'WV', 'Virginia', 'exact'],
  ['Morgantown, Monongalia Co., West Virginia', 1934, 'US', 'WV', 'West Virginia', 'exact'],
  ['Kennebunk, York Co., Maine', 1800, 'US', 'ME', 'Massachusetts (District of Maine)', 'exact'],
  ['Limestone Co., Alabama', 1818, 'US', 'AL', 'Alabama Territory', 'exact'],
  ['Bexar Co., Texas', 1840, 'US', 'TX', 'Republic of Texas', 'exact'],
  ['Bexar Co., Texas', 1830, 'US', 'TX', 'Mexico (Coahuila y Tejas)', 'exact'],
  ['Savannah, Georgia', 1900, 'US', 'GA', 'Georgia', 'exact'],
  ['Carlisle, Penna.', 1820, 'US', 'PA', 'Pennsylvania', 'exact'],
  ['Worcester, Mass.', 1820, 'US', 'MA', 'Massachusetts', 'exact'],
  /* hedging, alternatives, sequences */
  ['Tennessee (probably Sumner Co.)', 1810, 'US', 'TN', 'Tennessee', 'guess'],
  ['Unknown — Virginia assumed', 1750, 'US', 'VA', 'Colony of Virginia', 'guess'],
  ['Pennsylvania / Virginia', 1800, 'US', 'PA', 'Pennsylvania', 'guess'],
  ['Maryland?', 1790, 'US', 'MD', 'Maryland', 'guess'],
  ['near Annapolis, Maryland (family tradition)', 1760, 'US', 'MD', 'Province of Maryland', 'guess'],
  ['Walnut Grove / Dry Fork of Sulphur Creek, Sumner Co., Tennessee', 1830, 'US', 'TN', 'Tennessee', 'exact'],
  ['Lavenham, Suffolk / England', 1600, 'GB', 'ENG', 'Kingdom of England', 'exact'],
  ['Germany (1910 census) or Switzerland (1920 census)', 1850, 'DE', '', 'German Confederation', 'guess'],
  ['probably Ireland or colonial Virginia/Pennsylvania', 1700, 'IE', '', 'Kingdom of Ireland', 'guess'],
  /* England, Britain, Ireland */
  ['England', 1600, 'GB', 'ENG', 'Kingdom of England', 'region'],
  ['England', 1655, 'GB', 'ENG', 'Commonwealth of England', 'region'],
  ['England (per 1753 newspaper)', 1730, 'GB', 'ENG', 'Kingdom of Great Britain', 'region'],
  ['England (place unknown)', 1850, 'GB', 'ENG', 'United Kingdom', 'region'],
  ['probably Romsey, Hampshire, England', 1690, 'GB', 'ENG', 'Kingdom of England', 'guess'],
  ['Nether Wallop, Hampshire', 1780, 'GB', 'ENG', 'Kingdom of Great Britain', 'exact'],
  ['Houghton Regis, Bedfordshire, England', 1810, 'GB', 'ENG', 'United Kingdom', 'exact'],
  ['Evesham, Worcestershire, England', 1590, 'GB', 'ENG', 'Kingdom of England', 'exact'],
  ['St Mary, Lambeth, Surrey, England', 1620, 'GB', 'ENG', 'Kingdom of England', 'exact'],
  ['Ireland', 1780, 'IE', '', 'Kingdom of Ireland', 'region'],
  ['Ireland', 1850, 'IE', '', 'United Kingdom', 'region'],
  ['Co. Cork, Ireland', 1930, 'IE', '', 'Irish Free State', 'exact'],
  ['Belfast, Co. Antrim, Ireland', 1880, 'GB', 'NIR', 'United Kingdom', 'exact'],
  /* Germany */
  ['Stade, Kingdom of Hanover', 1754, 'DE', 'NI', 'Electorate of Hanover', 'exact'],
  ['Stade, Kingdom of Hanover', 1830, 'DE', 'NI', 'Kingdom of Hanover', 'exact'],
  ['Stade, Kingdom of Hanover', 1880, 'DE', 'NI', 'German Empire', 'exact'],
  ['Zeven (house no. 12a), Kingdom of Hanover (now Landkreis Rotenburg (Wümme), Lower Saxony), Germany', 1868, 'DE', 'NI', 'Prussian Province of Hanover', 'exact'],
  ['Stade, Duchy of Bremen', 1700, 'DE', 'NI', 'Duchy of Bremen (Swedish, Holy Roman Empire)', 'exact'],
  ['Nidda, Hesse', 1780, 'DE', 'HE', 'Landgraviate of Hesse-Darmstadt', 'exact'],
  ['Vogelsberg, Hessen', 1830, 'DE', 'HE', 'Grand Duchy of Hesse', 'exact'],
  ['Palatinate, Germany', 1720, 'DE', 'RP', 'Electoral Palatinate (Holy Roman Empire)', 'region'],
  ['Pfalz', 1840, 'DE', 'RP', 'Kingdom of Bavaria (Rhenish Palatinate)', 'region'],
  ['Stuttgart, Württemberg', 1850, 'DE', 'BW', 'Kingdom of Württemberg', 'exact'],
  ['Baden, Germany', 1760, 'DE', 'BW', 'Margraviate of Baden (Holy Roman Empire)', 'region'],
  ['Bavaria', 1900, 'DE', 'BY', 'German Empire', 'region'],
  ['Prussia', 1840, 'DE', '', 'Kingdom of Prussia', 'region'],
  ['Germany', 1925, 'DE', '', 'German Reich (Weimar Republic)', 'region'],
  ['Germany (Find a Grave: Stuttgart, unverified)', 1880, 'DE', 'BW', 'German Empire', 'guess'],
  /* Russia, Switzerland, France, Netherlands, Bermuda, Canada */
  ['Russia (Saratov region)', 1880, 'RU', 'SAR', 'Russian Empire', 'region'],
  ['Russia', 1700, 'RU', '', 'Tsardom of Russia', 'region'],
  ['Canton Vaud, Switzerland', 1790, 'CH', 'VD', 'Old Swiss Confederacy (Bernese subject territory of Vaud)', 'region'],
  ['Lausanne, Vaud, Switzerland', 1800, 'CH', 'VD', 'Helvetic Republic', 'exact'],
  ['Switzerland, probably Canton Vaud', 1820, 'CH', 'VD', 'Swiss Confederation', 'guess'],
  ['Switzerland', 1750, 'CH', '', 'Old Swiss Confederacy', 'region'],
  ['Strasbourg, Alsace, France', 1890, 'FR', 'GES', 'German Empire (Alsace-Lorraine)', 'exact'],
  ['France', 1800, 'FR', '', 'French First Republic', 'region'],
  ['probably Delft, Holland', 1615, 'NL', 'ZH', 'Dutch Republic', 'guess'],
  ['Delft, Netherlands', 1900, 'NL', 'ZH', 'Kingdom of the Netherlands', 'exact'],
  ['Bermuda', 1650, 'BM', '', 'Bermuda (Somers Isles Company colony)', 'region'],
  ['St. George\'s, Bermuda', 1750, 'BM', '', 'Colony of Bermuda', 'exact'],
  ['Halifax, Nova Scotia', 1800, 'CA', 'NS', 'Colony of Nova Scotia', 'exact'],
  ['Kingston, Upper Canada', 1820, 'CA', 'ON', 'Upper Canada', 'exact'],
  ['Toronto, Ontario, Canada', 1900, 'CA', 'ON', 'Canada', 'exact'],
  ['Sardinia (then a Spanish dominion)', 1690, 'IT', '88', 'Kingdom of Sardinia (Spanish crown)', 'region'],
];

for (const [place, year, cc, rg, then, q] of CASES) {
  test(`${place} @ ${year}`, () => {
    assert.deepEqual(resolvePlace(place, year), { cc, rg, then, q });
  });
}

/* a family's own additions to the gazetteer (family config, "places") reach it through configure() */
const OWN: GazetteerAdditions = { towns: [{ names: ['Lindental'], cc: 'RU', rg: 'SAR', sub: 'volga' }, { names: ['Moorwick', 'parish of Moorwick', 'Heidhof'], cc: 'DE', rg: 'NI', sub: 'bremen' }] };
test('configure: a village the gazetteer does not know is placed by its region only, until the family config names it', () => {
  /* a gazetteer of its own, so that the order the tests run in does not matter */
  const fresh = createGazetteer();
  assert.deepEqual(fresh.resolvePlace('Lindental (Saratov), Russia', 1862), { cc: 'RU', rg: 'SAR', then: 'Russian Empire', q: 'exact' });
  assert.deepEqual(fresh.resolvePlace('Lindental, Saratov, Russia', 1930), { cc: 'RU', rg: 'SAR', then: 'Soviet Union', q: 'exact' });
  assert.equal(fresh.resolvePlace('Lindental', 1862), null);
  fresh.configure(OWN);
  assert.deepEqual(fresh.resolvePlace('Lindental', 1862), { cc: 'RU', rg: 'SAR', then: 'Russian Empire (Volga German colony)', q: 'exact' });
  fresh.configure(); fresh.configure({});                       /* nothing to add is not an error */
});
for (const [place, year, cc, rg, then, q] of [
  ['Lindental (Saratov), Russia', 1862, 'RU', 'SAR', 'Russian Empire (Volga German colony)', 'exact'],
  ['Lindental, Saratov, Russia', 1930, 'RU', 'SAR', 'Soviet Union (Volga German ASSR)', 'exact'],
  /* a bare village with a house number and its parish in brackets, in the historical jurisdiction the config names */
  ['Heidhof no. 2 (parish of Moorwick)', 1790, 'DE', 'NI', 'Electorate of Hanover', 'exact'],
  ['Moorwick', 1811, 'DE', 'NI', 'First French Empire', 'exact'],
] as Case[]) {
  test(`${place} @ ${year} (configured)`, () => {
    configure(OWN);
    assert.deepEqual(resolvePlace(place, year), { cc, rg, then, q });
  });
}
test('configure: bare towns name their state, and special towns take a historical jurisdiction the gazetteer already knows', () => {
  assert.equal(resolvePlace('Millbrook', 1900), null);
  assert.equal(resolvePlace('Exeter', 1778), null);
  assert.equal(resolvePlace('Exeter, Pennsylvania', 1778)?.then, 'Pennsylvania');
  assert.equal(resolvePlace('Larkspur, Connecticut', 1650)?.then, 'Connecticut Colony');
  configure({ bareTowns: { Millbrook: 'OH', Exeter: 'PA' }, specialTowns: { PA: { Exeter: 'wyoming', Hopewell: 'no-such-jurisdiction' }, CT: { Larkspur: 'newhaven' } } });
  assert.deepEqual(resolvePlace('Millbrook', 1900), { cc: 'US', rg: 'OH', then: 'Ohio', q: 'exact' });
  assert.deepEqual(resolvePlace('Millbrook', 1790), { cc: 'US', rg: 'OH', then: 'Northwest Territory', q: 'exact' });
  const westmoreland = 'Connecticut (Westmoreland County, Wyoming Valley; claimed by Pennsylvania)';
  assert.equal(resolvePlace('Exeter, Pennsylvania', 1778)?.then, westmoreland);
  assert.equal(resolvePlace('Exeter', 1778)?.then, westmoreland);             /* bare and special together */
  assert.equal(resolvePlace('Exeter, Pennsylvania', 1850)?.then, 'Pennsylvania');
  assert.equal(resolvePlace('Larkspur, Connecticut', 1650)?.then, 'New Haven Colony');
  assert.equal(resolvePlace('Hopewell, Pennsylvania', 1778)?.then, 'Pennsylvania');   /* an unknown jurisdiction key is ignored */
});

test('not places return null', () => {
  for (const s of ['unknown', 'Unknown', 'place unknown', 'Unknown — Navy family', 'Unknown — maiden name unknown', '', null, undefined, 'Unknown — Somerset Co. assumed'])
    assert.equal(resolvePlace(s, 1800), null, String(s));
});

test('unknown year: modern name, q no better than region', () => {
  assert.deepEqual(resolvePlace('Sumner Co., Tennessee', null), { cc: 'US', rg: 'TN', then: 'Tennessee', q: 'region' });
  assert.deepEqual(resolvePlace('Stade, Kingdom of Hanover', undefined), { cc: 'DE', rg: 'NI', then: 'Germany', q: 'region' });
  assert.deepEqual(resolvePlace('probably Romsey, Hampshire, England'), { cc: 'GB', rg: 'ENG', then: 'United Kingdom', q: 'guess' });
});

test('estimateYear: birth year, else death year − 60, else null', () => {
  assert.equal(estimateYear({ born: { d: '12 Jun 1795', p: 'x' } }), 1795);
  assert.equal(estimateYear({ born: { d: 'c. 1700' } }), 1700);
  assert.equal(estimateYear({ born: { d: '', p: 'England' }, died: { d: 'bef. 1690' } }), 1630);
  assert.equal(estimateYear({ born: { p: 'England' } }), null);
});

test('summarise counts direct ancestors by country, region and historical name', () => {
  const people = [
    { id: 'a', gen: 3, born: { d: '1785', p: 'Sumner Co., TN', ...resolvePlace('Sumner Co., TN', 1785) } },
    { id: 'b', gen: 4, born: { d: '1793', p: 'Sumner Co., TN', ...resolvePlace('Sumner Co., TN', 1793) } },
    { id: 'c', gen: 5, born: { d: '1754', p: 'Stade', ...resolvePlace('Stade, Kingdom of Hanover', 1754) } },
    { id: 'd', gen: 5, born: { d: '1750', p: 'prob. England', ...resolvePlace('prob. England', 1750) } },
    { id: 'e', gen: 6, born: { d: '1700', p: 'unknown' } },
    { id: 'f', gen: null, born: { d: '1800', p: 'Tennessee', ...resolvePlace('Tennessee', 1800) } },
    { id: 'g', gen: null, living: 1 },
  ];
  const s = summarise(people);
  assert.equal(s.total, 5); assert.equal(s.unknown, 1);
  assert.deepEqual(s.countries.map(c => [c.cc, c.count, c.guess]), [['US', 2, 0], ['DE', 1, 0], ['GB', 1, 1]]);
  const us = s.countries[0];
  assert.deepEqual(us.regions, [{ code: 'TN', name: 'Tennessee', count: 2, guess: 0 }]);
  assert.deepEqual(us.then, [{ name: 'North Carolina', count: 1, from: 1785, to: 1785 }, { name: 'Southwest Territory', count: 1, from: 1793, to: 1793 }]);
  const all = summarise(people, { scope: 'all' });
  assert.equal(all.total, 7); assert.equal(all.countries[0].count, 3);   // the living count like anyone else
  const early = summarise(people, { from: 1700, to: 1760 });
  assert.equal(early.total, 3); assert.deepEqual(early.countries.map(c => c.cc).sort(), ['DE', 'GB']);
});

test('births lists every birth as a nameless event, merging identical ones', () => {
  const people = [
    { id: 'a', name: 'Ann', gen: 3, born: { d: 'c. 1785', p: 'x', cc: 'US', rg: 'TN', then: 'North Carolina', q: 'exact' } },
    { id: 'b', name: 'Bob', gen: 3, born: { d: '4 May 1785', p: 'x', cc: 'US', rg: 'TN', then: 'North Carolina', q: 'region' } },
    { id: 'c', name: 'Cy', gen: 0, living: 1, born: { d: '1990', p: 'x', cc: 'US', rg: 'TN', then: 'Tennessee', q: 'exact' } },
    { id: 'd', name: 'Di', gen: 5, born: { p: 'probably England', cc: 'GB', rg: 'ENG', then: 'Kingdom of England', q: 'guess' } },
    { id: 'e', name: 'Ed', gen: 2, born: { d: '1850', p: 'somewhere' } },
    { id: 'f', name: 'Flo', status: 'rejected' },
    { id: 'g', name: 'Gil', gen: 4, born: { d: '1740', p: 'Germany', cc: 'DE', then: 'Holy Roman Empire', q: 'region' } },
  ];
  const b = births(people);
  assert.equal(b.v, 1);
  assert.deepEqual(b.then, ['North Carolina', 'Tennessee', 'Kingdom of England', 'Holy Roman Empire']);
  assert.deepEqual(b.rows, [
    [0, 'GB', 'ENG', 2, 3, 1],      // Di: a guessed place with no year (counts under "all years" only)
    [1740, 'DE', '', 3, 2, 1],      // Gil: country only
    [1785, 'US', 'TN', 0, 2, 2],    // Ann and Bob merged
    [1850, '', '', -1, 2, 1],       // Ed: a year but no resolved place
    [1990, 'US', 'TN', 1, 0, 1],    // Cy: living and not a direct ancestor, counted like anyone else
  ]);
  assert.deepEqual(b.names, { US: 'United States', 'US/TN': 'Tennessee', GB: 'United Kingdom', 'GB/ENG': 'England', DE: 'Germany' });
  assert.equal(b.rows.reduce((t, r) => t + r[5], 0), people.length - 1);   // Flo is rejected: unproven people stay off the map
  assert.ok(!/Ann|Bob|"a"|"id"/.test(JSON.stringify(b)), 'no names or ids');
});

// "Washington" traps: the city, the state, and counties named for the man
test('bare Washington is the state', () => {
  assert.deepEqual(resolvePlace('Washington', 1950), { cc: 'US', rg: 'WA', then: 'Washington', q: 'region' });
  assert.strictEqual(resolvePlace('Washington', 1870)?.then, 'Washington Territory');
  assert.strictEqual(resolvePlace('Washington (probably)', 1900)?.q, 'guess');
});
test('Washington the city, the state and the counties stay apart', () => {
  assert.strictEqual(resolvePlace('Washington, D.C.', 1893)?.rg, 'DC');
  assert.strictEqual(resolvePlace('Washington, District of Columbia', 1893)?.rg, 'DC');
  assert.strictEqual(resolvePlace('Washington City', 1850)?.rg, 'DC');
  assert.strictEqual(resolvePlace('Washington (D.C.)', 1950)?.rg, 'DC');
  assert.strictEqual(resolvePlace('State of Washington', 1950)?.rg, 'WA');
  assert.strictEqual(resolvePlace('Spokane, Washington', 1943)?.rg, 'WA');
  assert.strictEqual(resolvePlace('Washington State', 1990)?.rg, 'WA');
  assert.strictEqual(resolvePlace('Sharpsburg, Washington Co., Maryland', 1871)?.rg, 'MD');
  assert.strictEqual(resolvePlace('Washington Co., Pennsylvania', 1850)?.rg, 'PA');
  assert.strictEqual(resolvePlace('Washington Hill Cemetery, Bellefonte, Centre Co., Pennsylvania', 2008)?.rg, 'PA');
});

