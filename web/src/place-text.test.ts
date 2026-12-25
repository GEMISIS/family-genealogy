/* npx tsx --test web/src/place-text.test.ts   (the name the place control writes and reads back: web/src/place-text.ts)

   The places are the invented ones of the sample family (sample/) and well-known towns. Each case is written in the
   record's own way and read back into the same parts; a name the parts cannot write again opens as written and is
   sent unchanged; "Washington" is never written bare. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { blankPlace, codesIn, composePlace, parsePlace, placeCodes, placeProblem, regionTable } from './place-text.ts';
import type { PlaceParts } from './place-text.ts';

const at = (o: Partial<PlaceParts>): PlaceParts => ({ ...blankPlace(), ...o });
/* the cases of the report: the parts, the name they write, the codes for the map */
const CASES: [string, PlaceParts, string, { cc: string; rg: string }][] = [
  ['US town', at({ cc: 'US', rg: 'OH', town: 'Millbrook' }), 'Millbrook, Ohio', { cc: 'US', rg: 'OH' }],
  ['US town with a county', at({ cc: 'US', rg: 'PA', town: 'Wyoming Valley', county: 'Luzerne County' }), 'Wyoming Valley, Luzerne County, Pennsylvania', { cc: 'US', rg: 'PA' }],
  ['Washington State', at({ cc: 'US', rg: 'WA', town: 'Spokane' }), 'Spokane, Washington State', { cc: 'US', rg: 'WA' }],
  ['the capital', at({ cc: 'US', rg: 'DC', town: 'Washington' }), 'Washington, D.C.', { cc: 'US', rg: 'DC' }],
  ['a part of the capital', at({ cc: 'US', rg: 'DC', town: 'Georgetown' }), 'Georgetown, Washington, D.C.', { cc: 'US', rg: 'DC' }],
  ['a town called Washington elsewhere', at({ cc: 'US', rg: 'PA', town: 'Washington' }), 'Washington, Pennsylvania', { cc: 'US', rg: 'PA' }],
  ['Canada', at({ cc: 'CA', rg: 'QC', town: 'Quebec City' }), 'Quebec City, Quebec', { cc: 'CA', rg: 'QC' }],
  ['England with a county', at({ cc: 'GB', rg: 'ENG', town: 'Worcester', county: 'Worcestershire' }), 'Worcester, Worcestershire, England', { cc: 'GB', rg: 'ENG' }],
  ['the UK, part not given', at({ cc: 'GB', town: 'Belfast' }), 'Belfast, United Kingdom', { cc: 'GB', rg: '' }],
  ['Germany, town', at({ cc: 'DE', town: 'Bremerhaven' }), 'Bremerhaven, Germany', { cc: 'DE', rg: '' }],
  ['Germany, town and region', at({ cc: 'DE', town: 'Marburg', region: 'Hessen' }), 'Marburg, Hessen, Germany', { cc: 'DE', rg: 'HE' }],
  ['Ireland, county', at({ cc: 'IE', town: 'Cobh', county: 'County Cork' }), 'Cobh, County Cork, Ireland', { cc: 'IE', rg: '' }],
  ['South Korea, region', at({ cc: 'KR', town: 'Yanggu County', region: 'Gangwon' }), 'Yanggu County, Gangwon, South Korea', { cc: 'KR', rg: '' }],
];

test('each place is written in the record’s way and read back into the same parts', () => {
  for (const [name, parts, text, codes] of CASES) {
    assert.equal(composePlace(parts), text, name);
    assert.deepEqual(placeCodes(parts), codes, name + ': codes');
    const back = parsePlace(text);
    assert.equal(back.older, false, name + ': read into the parts');
    assert.equal(composePlace(back), text, name + ': written again');
    assert.deepEqual(placeCodes(back), codes, name + ': codes read back');
  }
});

test('“Washington” is never written bare', () => {
  const states = regionTable('US') || [];
  assert.ok(states.some((s) => s[1] === 'Washington State') && states.some((s) => s[1] === 'Washington, D.C.'), 'the list says which');
  assert.ok(!states.some((s) => s[1] === 'Washington'), 'the list never says bare Washington');
  assert.equal(composePlace(at({ cc: 'US', rg: 'DC' })), 'Washington, D.C.', 'the capital needs no town');
  assert.equal(composePlace(at({ cc: 'US', rg: 'DC', town: 'washington' })), 'Washington, D.C.');
  /* a stored "Seattle, Washington" is not read as the state: it opens as written */
  const old = parsePlace('Seattle, Washington');
  assert.equal(old.older, true); assert.equal(old.then, 'Seattle, Washington');
  assert.equal(placeProblem(old, { original: 'Seattle, Washington' }), null, 'sent back unchanged, it passes');
  /* typed new, it is refused with the way to say it */
  assert.match(placeProblem(at({ older: true, then: 'Seattle, Washington' }))!.msg, /Washington State.*Washington, D\.C\./);
  assert.match(placeProblem(at({ older: true, then: 'Washington' }))!.msg, /Say which Washington/);
  assert.equal(placeProblem(at({ older: true, then: 'Washington, D.C.' })), null);
});

test('the older name: kept exactly as typed, with the modern country and region for the map', () => {
  const p = at({ cc: 'US', rg: 'MA', older: true, then: 'Province of Massachusetts Bay' });
  assert.equal(composePlace(p), 'Province of Massachusetts Bay');
  assert.deepEqual(placeCodes(p), { cc: 'US', rg: 'MA' });
  const back = parsePlace('Province of Massachusetts Bay', { cc: 'US', rg: 'MA' });
  assert.equal(back.older, true); assert.equal(back.then, 'Province of Massachusetts Bay'); assert.equal(back.cc, 'US'); assert.equal(back.rg, 'MA');
  assert.equal(composePlace(at({ cc: 'DE', older: true, then: 'Kingdom of Hanover' })), 'Kingdom of Hanover');
});

test('a name the parts cannot write again opens as written, unchanged', () => {
  for (const old of ['Ohio', 'Germany', 'near Harwell Ohio', 'Fenmoor, Kettle Island, Nova Scotia', 'Upstate New York and northeastern Pennsylvania', 'Millbrook,Ohio', 'Millbrook , Ohio', 'Hessen, Germany, Europe', 'White Mountain (Bílá hora), near Prague', 'York and Cherokee counties, South Carolina, USA']) {
    const back = parsePlace(old);
    assert.equal(back.older, true, old);
    assert.equal(back.then, old, old + ': kept exactly');
    assert.equal(composePlace(back), old.replace(/\s+/g, ' ').trim(), old + ': written again');
    assert.equal(placeProblem(back, { original: old }), null, old + ': unchanged passes');
  }
  /* what it names is still put on the map */
  assert.deepEqual(codesIn('Fenmoor, Kettle Island, Nova Scotia'), { cc: 'CA', rg: 'NS' });
  assert.equal(parsePlace('Fenmoor, Kettle Island, Nova Scotia').cc, 'CA');
  /* the record's own codes choose between two readings: Georgia the country, Georgia the state */
  const ge = parsePlace('Tbilisi, Georgia', { cc: 'GE' });
  assert.equal(ge.older, false); assert.equal(ge.cc, 'GE'); assert.equal(ge.town, 'Tbilisi');
  assert.equal(parsePlace('Millbrook, Georgia').cc, 'US');
  assert.equal(parsePlace('Millbrook, Georgia').rg, 'GA');
});

test('the rules: a town, a country, a US state; no street address; no commas in a part', () => {
  assert.equal(placeProblem(blankPlace('US')), null, 'an empty optional place (a country alone is not a place)');
  assert.equal(composePlace(blankPlace('US')), '');
  assert.equal(placeProblem(blankPlace('US'), { required: true })?.part, 'town');
  assert.equal(placeProblem(at({ town: 'Millbrook' }))?.part, 'country');
  assert.equal(placeProblem(at({ cc: 'US', town: 'Millbrook' }))?.part, 'region');
  assert.equal(placeProblem(at({ cc: 'US', rg: 'OH', town: '12 Elm Street' }))?.msg, 'Town or city only. Please do not enter street addresses.');
  assert.equal(placeProblem(at({ cc: 'US', rg: 'OH', older: true, then: 'Flat 3, Millbrook' }))?.part, 'then');
  assert.equal(placeProblem(at({ cc: 'US', rg: 'OH', town: 'Millbrook, Ohio' }))?.part, 'town');
  assert.equal(placeProblem(at({ cc: 'US', rg: 'OH', county: 'A, B', town: 'Millbrook' }))?.part, 'county');
  assert.equal(placeProblem(at({ cc: 'DE', town: 'Marburg', region: '<b>' }))?.part, 'region');
  assert.equal(placeProblem(at({ cc: 'DE', town: 'Mar<b>urg' }))?.part, 'town');
  assert.equal(placeProblem(at({ cc: 'US', rg: 'OH', town: 'x'.repeat(130) }), { maxLen: 120 })?.part, 'town');
  assert.equal(placeProblem(at({ older: true, then: '' }), { required: true })?.part, 'then');
  assert.equal(placeProblem(at({ cc: 'US', rg: 'OH', town: 'Millbrook' })), null);
});
