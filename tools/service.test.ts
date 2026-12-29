/* npx tsx --test tools/*.test.ts   (service by war, places to see, saved copies: tools/service.ts) */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as SV from './service.ts';
import * as PL from './places.ts';
import type { Findings, PersonLike, SourceKey } from './lib/types.ts';

const people: Record<string, PersonLike> = {
  abe: { id: 'abe', name: 'Abe Alder', years: '1840 – 1900', rel: '3rd great-grandfather', gen: 5, status: 'confirmed', buried: { p: 'Cedar Ridge Cemetery, Alderton, Centre Co., Pennsylvania (lot 4)', u: '' } },
  ike: { id: 'ike', name: 'Ike Alder', years: '1842 – 1864', rel: '4th great-uncle', gen: null, status: 'probable', buried: { p: 'Cedar Ridge Cemetery, Alderton, Centre Co., Pennsylvania', u: '' } },
  zed: { id: 'zed', name: 'Zed Alder', years: 'c. 1610', rel: 'Possible 9th great-grandfather', gen: null, status: 'lead', possible: 11 },
  ann: { id: 'ann', name: 'Ann Alder', years: '1898 – 1980', rel: '2nd great-aunt', gen: null, status: 'confirmed', buried: { p: 'Elmwood Cemetery, Millbrook, Ohio (section 84)', u: '' } },
  bo: { id: 'bo', name: 'Bo Alder', years: '1900 – 1970', rel: '2nd great-uncle', gen: null, status: 'confirmed', buried: { p: 'Unknown (not recorded)', u: '' } },
};
const smap: Record<string, number> = { A: 7, B: 9 };
const mapSrc = (arr?: SourceKey[]): number[] => [...new Set((arr || []).map(k => { const m = String(k).match(/^old:(\d+)$/); return m ? +m[1] : smap[k]; }).filter(Boolean))];

test('wars are recognised from the supplement wording and kept in timeline order', () => {
  assert.deepEqual(SV.warIds('Civil War'), ['civil-war']);
  assert.deepEqual(SV.warIds('World War I'), ['world-war-1']);
  assert.deepEqual(SV.warIds('World War II'), ['world-war-2']);
  assert.deepEqual(SV.warIds('Korean War and Vietnam War'), ['korean-war', 'vietnam-war']);
  assert.deepEqual(SV.warIds("King Philip's War"), ['king-philips-war']);
  assert.deepEqual(SV.warIds('Colonial militia officer'), ['colonial-militia']);
  assert.deepEqual(SV.warIds('State militia (peacetime)'), ['state-militia']);
  assert.deepEqual(SV.warIds('War not identified'), []);
  const order = SV.WARS.map(w => w.id);
  assert.equal(order[0], 'pequot-war');
  assert.equal(order[order.length - 1], 'unidentified');
  assert.equal(new Set(order).size, order.length);
});

test('sides are groups only for Union, Confederate, or both in turn', () => {
  assert.equal(SV.sideGroup('Union'), 'union');
  assert.equal(SV.sideGroup('Confederate'), 'confederate');
  assert.equal(SV.sideGroup('Confederate, then Union'), 'both');
  assert.equal(SV.sideGroup('Patriot (settler)'), '');
});

test('service entries are joined to people, sources translated, and missing people dropped with a report line', () => {
  const lines: string[] = [];
  const F: Findings = {
    service: [
      { person_id: 'ike', war: 'Civil War', side: 'Confederate, then Union', unit: 'Co. A', rank: 'Private', from: '1862', to: '1864', engagements: ['Shiloh'], fate: 'Died', files: ['CMSR'], identification: 'probable', ties: 't', src: ['A', 'old:3', 'nope'] },
      { person_id: 'abe', war: 'Civil War', side: 'Union', unit: 'Co. D', rank: 'Sergeant', from: '8 Aug 1862', to: '1865', engagements: [], fate: '', files: [], identification: 'confirmed', ties: '', src: ['B'] },
      { person_id: 'gone', war: 'Civil War', side: 'Union', identification: 'confirmed', src: [] },
      { person_id: null, name: 'Cpl. Al Alder Jr. (1918–1945), son of Ann', mentioned_in: 'ann', war: 'World War II', side: 'United States', identification: 'confirmed', src: ['A'] },
      { person_id: 'zed', war: 'Pequot War', side: 'Plymouth Colony', identification: 'bogus', src: [] },
      { person_id: 'ann', war: 'Korean War and Vietnam War', war_detail: '', side: 'United States', identification: 'lead', src: [] },
    ],
    likeness_leads: [{ person_id: 'abe', description: 'A tintype', url: 'https://example.org/x', why_uncertain: 'No caption' }, { person_id: 'gone', description: 'x', url: '', why_uncertain: 'y' }, { person_id: 'ike', description: 'None found', url: 'javascript:alert(1)', why_uncertain: 'z' }],
    service_checks: [{ person_id: 'bo', war: 'World War I', result: 'none' }, { person_id: 'bo', war: 'World War II', result: 'none' }, { person_id: 'ann', war: 'x', result: 'none' }],
    open_questions: ['Read the pension file'],
  };
  const { data, cited } = SV.buildService(F, { people, mapSrc, log: l => lines.push(l) });
  assert.deepEqual(data.entries.map(e => e.person || e.name), ['zed', 'abe', 'ike', 'Cpl. Al Alder Jr.', 'ann']);
  assert.deepEqual(data.wars.map(w => [w.id, w.count]), [['pequot-war', 1], ['civil-war', 2], ['world-war-2', 1], ['korean-war', 1], ['vietnam-war', 1]]);
  assert.deepEqual(data.wars.find(w => w.id === 'civil-war')!.sides!.map(s => [s.id, s.count]), [['union', 1], ['both', 1]]);
  const ike = data.entries.find(e => e.person === 'ike')!, abe = data.entries.find(e => e.person === 'abe')!, al = data.entries.find(e => !e.person)!, zed = data.entries.find(e => e.person === 'zed')!, ann = data.entries.find(e => e.person === 'ann')!;
  assert.deepEqual(ike.src, [7, 3]);
  assert.equal(ike.sg, 'both'); assert.equal(ike.grade, 'probable'); assert.equal(ike.name, 'Ike Alder'); assert.equal(ike.rel, '4th great-uncle');
  assert.equal(abe.gen, 5); assert.equal(ike.gen, undefined);
  assert.deepEqual([al.name, al.years, al.rel, al.via, al.viaName], ['Cpl. Al Alder Jr.', '1918–1945', 'son of Ann', 'ann', 'Ann Alder']);
  assert.equal(zed.grade, 'lead'); assert.equal(zed.unproven, 1);
  assert.deepEqual(ann.also, ['vietnam-war']); assert.equal(ann.detail, 'Korean War and Vietnam War');
  assert.deepEqual(cited, { ike: [7, 3], abe: [9], ann: [7] });
  assert.equal(data.people, 5); assert.equal(data.checked, 2);
  assert.deepEqual(data.likeness.map(l => [l.id, l.url]), [['abe', 'https://example.org/x'], ['ike', undefined]]);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /person gone is no longer in the record/);
});

test('places to see: regions, near home, images and graves', () => {
  const lines: string[] = [];
  const F: Findings = {
    photos: [{ file: 'photos/ann__stone.jpg' }],
    places_to_see: [
      { title: 'A monument', institution: 'NPS', town: 'Alderton', region: 'Centre County, Pennsylvania', country: 'USA', kind: 'monument', relates_to: ['ike', 'gone'], relevance: 'his unit / his community', what: 'w', catalogue: 'c', url: 'https://example.org/m', visit_note: 'n', image: 'photos/not-listed.jpg' },
      { title: 'Grave of Ann', institution: 'Elmwood', town: 'Millbrook', region: 'Ohio', country: 'United States', kind: 'cemetery', relates_to: ['ann'], relevance: 'names this ancestor', what: 'w', catalogue: '', url: 'ftp://nope', visit_note: '', image: 'photos/ann__stone.jpg' },
      { title: 'A museum', institution: 'Museum', town: 'St George’s', region: 'Bermuda', country: 'Bermuda', kind: 'museum object', relates_to: [], relevance: 'context only', what: 'w', catalogue: '', url: '', visit_note: '', image: '' },
    ],
  };
  const v = SV.buildVisit(F, { people, media: [{ id: 'supplements--ann-stone' }, { id: 'supplements--not-listed' }], places: PL, home: ['OH'], log: l => lines.push(l) });
  assert.deepEqual(v.regions.map(r => r.id), ['US-OH', 'US-PA', 'BM']);
  /* near home runs in the order the family config gives (home.states), whatever the alphabet says; the rest follow by name */
  const seen = { places_to_see: ['Indiana', 'Michigan', 'Ohio', 'Washington State', 'Alabama'].map(region => ({ title: 'x', region, country: 'USA', relates_to: [] })) };
  const near = SV.buildVisit(seen, { people: {}, places: PL, home: ['OH', 'MI', 'IN'] });
  assert.deepEqual(near.regions.map(r => [r.id, r.near || 0]), [['US-OH', 1], ['US-MI', 1], ['US-IN', 1], ['US-AL', 0], ['US-WA', 0]]);
  assert.equal(near.regions[4].label, 'Washington');
  /* no home given: nowhere is near, and the states run by name */
  const far = SV.buildVisit(seen, { people: {}, places: PL });
  assert.deepEqual(far.regions.map(r => [r.id, r.near || 0]), [['US-AL', 0], ['US-IN', 0], ['US-MI', 0], ['US-OH', 0], ['US-WA', 0]]);
  assert.equal(v.regions[0].label, 'Ohio'); assert.equal(v.regions[0].near, 1);
  const [ann, mon, mus] = v.entries;
  assert.equal(ann.title, 'Grave of Ann'); assert.equal(ann.near_home, 1); assert.equal(ann.media, 'supplements--ann-stone'); assert.equal(ann.url, ''); assert.equal(ann.relevance, 'names');
  assert.equal(mon.rg, 'US-PA'); assert.equal(mon.near_home, undefined); assert.equal(mon.media, undefined); assert.equal(mon.relevance, 'unit');
  assert.deepEqual(mon.people.map(p => p.id), ['ike']);
  assert.equal(mus.rg, 'BM'); assert.equal(mus.relevance, 'context');
  /* ann has a card of her own grave; abe and ike share one burial ground; bo's is not a place */
  assert.equal(v.graves.length, 1); assert.equal(v.unplaced, 0);
  assert.equal(v.graves[0].rg, 'US-PA'); assert.deepEqual(v.graves[0].people.map(p => p.id).sort(), ['abe', 'ike']);
  assert.equal(v.graves[0].place, 'Cedar Ridge Cemetery, Alderton, Centre Co., Pennsylvania');
  assert.ok(lines.some(l => /person gone is no longer in the record/.test(l)));
  assert.equal(SV.stateLabel('WA', PL.REGION_NAME.US), 'Washington');
  assert.equal(SV.stateLabel('DC', PL.REGION_NAME.US), 'Washington, D.C.');
  assert.equal(SV.usState('Washington County, Maryland', PL.REGION_NAME.US), 'MD');
  for (const [region, code] of [['Washington', 'WA'], ['Spokane County, Washington', 'WA'], ['Washington State', 'WA'], ['Washington, D.C.', 'DC'], ['Washington DC', 'DC'], ['Washington County', '']]) assert.equal(SV.usState(region, PL.REGION_NAME.US), code, region);
  assert.equal(SV.mediaIdFor('_supplements', 'photos/nora-quill__headstone-millbrook.jpg'), 'supplements--nora-quill-headstone-millbrook');
});

test('saved copies: archive-relative paths only, and a blocked download is not a copy', () => {
  assert.deepEqual(SV.copyOf({ file: 'archive/sources/0001-a.html', text: 'archive/sources/0001-a.txt', wayback: 'https://web.archive.org/x' }), { file: 'sources/0001-a.html', text: 'sources/0001-a.txt' });
  assert.deepEqual(SV.copyOf({ browser_file: 'archive/sources/0030-a.rendered.html', browser_pdf: 'archive/sources/0030-a.pdf', text: 'archive/sources/0030-a.txt' }), { file: 'sources/0030-a.rendered.html', text: 'sources/0030-a.txt', pdf: 'sources/0030-a.pdf' });
  assert.deepEqual(SV.copyOf({ wayback_file: 'archive/sources/0017-a.wayback.txt' }), { wayback: 'sources/0017-a.wayback.txt' });
  assert.equal(SV.copyOf({ blocked: true, file: 'archive/sources/1109-a.html', text: 'archive/sources/1109-a.txt' }), null);
  /* page text a researcher saved by hand is the text copy when the archive has none */
  assert.deepEqual(SV.copyOf({ browser_file: 'research/linden-voss/cache/x.txt' }), { text: 'cache/linden-voss/x.txt' });
  assert.deepEqual(SV.copyOf({ blocked: true, file: 'archive/sources/9-a.html', text: 'archive/sources/9-a.txt', browser_file: 'research/north-branch/cache/y.txt' }), { text: 'cache/north-branch/y.txt' });
  assert.equal(SV.copyOf({ browser_file: 'research/../secrets/cache/x.txt' }), null);
  assert.equal(SV.copyOf({ browser_file: 'research/linden-voss/cache/x.html' }), null);
  assert.equal(SV.copyOf({ file: 'archive/sources/../index.json' }), null);
  assert.equal(SV.copyOf({ file: 'archive/../secrets.txt', text: '/etc/passwd' }), null);
  assert.equal(SV.copyOf({ wayback: 'https://web.archive.org/x' }), null);
  assert.equal(SV.copyOf(undefined), null);
});

test('burial places are sorted into states where their wording allows, and the rest go under Elsewhere', () => {
  const P = (id: string, buried: string, extra: Partial<PersonLike> = {}): PersonLike => ({ id, name: id, years: '1800 – 1870', rel: '', status: 'confirmed', buried: { p: buried, u: '' }, ...extra });
  const folk = Object.fromEntries([
    P('full', 'Alder Cemetery, Alders Crossroads, Somerset Co., Pennsylvania'),
    P('bare', 'Alder Cemetery'),                                                        /* the same ground, named in full above */
    P('lot', 'Riverside Cemetery, Oswego, Section C, Lot 32 Circle, Grave 2', { died: { d: '1870', p: 'Oswego, Oswego Co., New York' } }),
    P('town', 'Cedarville Cemetery (per Find a Grave)', { lived: 'Cedarville, Sumner County, Tennessee' }),
    P('note', 'Hopewell Cemetery, Pinehurst (stone not found); Tennessee'),                 /* nothing in the text or the person places it */
    P('farm', "Family burial ground on Enoch Alder's farm"),
    P('none', 'None — body never recovered'),
  ].map(p => [p.id, p]));
  const v = SV.buildVisit({}, { people: folk, places: PL });
  const where = Object.fromEntries(v.graves.flatMap(g => g.people.map(p => [p.id, g.rg])));
  assert.deepEqual(where, { full: 'US-PA', bare: 'US-PA', lot: 'US-NY', town: 'US-TN', note: 'elsewhere', farm: 'elsewhere' });
  assert.equal(v.unplaced, 2);
  assert.equal(v.graves.find(g => g.rg === 'US-PA')!.people.length, 1 + 0 || 1); /* "Alder Cemetery" alone is its own line beside the full one */
  assert.deepEqual(v.regions.map(r => r.id), ['US-NY', 'US-PA', 'US-TN', 'elsewhere']);
  assert.equal(v.regions[3].label, 'Elsewhere');
});
