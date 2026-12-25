/* npx tsx --test tools/*.test.ts   ("Help wanted": tools/actions.ts) */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildActions, costOf } from './actions.ts';
import type { ActionInput, ActionsFile, BasePerson, PersonLike } from './lib/types.ts';

const people: Record<string, PersonLike> = { abe: { id: 'abe', name: 'Abe Alder', years: '1840 – 1900', rel: '3rd great-grandfather' }, ann: { id: 'ann', name: 'Ann Alder', years: '', rel: '' } };
const A = (id: string, extra: ActionInput = {}): ActionInput => ({ id, title: 'Title of ' + id, kind: 'order-by-post', question: 'q', settles: ['abe'], branches: ['alder'], value: 'medium', cost: 'Free', ...extra });

test('costs are read for ordering only', () => {
  assert.equal(costOf('Free'), 0);
  assert.equal(costOf('$25 by post'), 25);
  assert.equal(costOf('about $12.50–$20'), 12.5);
  assert.equal(costOf('$1,150 for the full test'), 1150);
  assert.equal(costOf('Free at a library; $24.99 per month at home'), 0);
  assert.equal(costOf(''), Infinity);
  assert.equal(costOf('ask the office'), Infinity);
});

test('no file yet: an empty list, not an error', () => {
  assert.deepEqual(buildActions(null, { people }), { v: 1, updated: '', resources: [], actions: [] });
  assert.deepEqual(buildActions({}, { people }).actions, []);
});

test('actions are joined to people, cleaned, and ordered by value then cost', () => {
  const lines: string[] = [];
  const F: ActionsFile = {
    v: 1, updated: '2026-12-24',
    resources: [{ id: 'nara', name: 'National Archives', kind: 'archive', cost: '$30', cost_checked: '2026-12-24', url: 'https://example.org/nara', what: 'w', free_ways: ['a'], how_to_start: ['s'], notes: '' }, { id: 'nara', name: 'Again' }, { id: 'Bad Id', name: 'x' }],
    actions: [
      A('act-low-free', { value: 'low', branches: ['all'] }),
      A('act-high-dear', { value: 'high', cost: '$80' }),
      A('act-high-unknown', { value: 'high', cost: 'ask the office' }),
      A('act-high-free', { value: 'high', cost: 'Free', settles: ['abe', 'gone', 'abe', 'merged'], branches: ['alder', 'nowhere'], resource: 'nara', src: [3, 'old:5', 'x', 9, 'alder/pass5.json open_questions[0]', 'alder/pass5.json open_questions[0]', '_supplements/deep-ancestry.json', 'alder open_questions', 'D-results.json: the cemetery office'], where: { institution: 'Office', url: 'javascript:alert(1)', address: '1 Main St', phone: '' }, steps: ['one', ' ', 'two'], bring_back: ['names'], checked: '2026-12-24' }),
      A('act-decisive', { value: 'decisive', cost: '$119', resource: 'missing', kind: 'teleport', where: { institution: '', url: '', address: '', phone: '' } }),
      A('act-odd-value', { value: 'urgent' }),
      A('act-decisive'), { id: 'no-prefix', title: 'x' }, { id: 'act-untitled' },
    ],
  };
  const out = buildActions(F, { people, branches: ['alder'], hasSource: n => n !== 9, canon: id => (id === 'merged' ? 'ann' : id), log: l => lines.push(l) });
  assert.deepEqual(out.actions.map(a => a.id), ['act-decisive', 'act-high-free', 'act-high-dear', 'act-high-unknown', 'act-odd-value', 'act-low-free']);
  assert.deepEqual(out.resources.map(r => r.id), ['nara']);
  const a = out.actions[1];
  assert.deepEqual(a.settles, [{ id: 'abe', name: 'Abe Alder', years: '1840 – 1900', rel: '3rd great-grandfather' }, { id: 'ann', name: 'Ann Alder', years: '', rel: '' }]);
  assert.deepEqual(a.branches, ['alder']); assert.equal(a.resource, 'nara'); assert.deepEqual(a.src, [3, 5]);
  /* where in the research it was noted is provenance, not a source: kept as `from`, and not reported as unknown */
  assert.deepEqual(a.from, ['alder/pass5.json open_questions[0]', '_supplements/deep-ancestry.json', 'alder open_questions', 'D-results.json: the cemetery office']);
  assert.ok(!lines.some(l => /\.json|alder open_questions/.test(l)));
  assert.deepEqual(out.actions[0].from, []);
  assert.deepEqual(a.where, { institution: 'Office', url: '', address: '1 Main St', phone: '' });
  assert.deepEqual(a.steps, ['one', 'two']); assert.equal(a.who, 'anyone');
  const d = out.actions[0];
  assert.equal(d.resource, null); assert.equal(d.kind, 'phone-or-email'); assert.equal(d.where, null);
  assert.equal(out.actions[4].value, 'medium');
  assert.deepEqual([out.actions[5].whole, out.actions[5].branches], [1, []]);   /* branches: ["all"] is the whole family, not an unknown branch */
  assert.ok(!lines.some(l => /unknown branch all/.test(l)));
  for (const want of [/person gone is no longer in the record/, /unknown branch nowhere/, /unknown resource missing/, /unknown source x/, /unknown source 9/, /unknown kind "teleport"/, /unknown value "urgent"/, /act-decisive is listed twice/, /dropped action 8/, /dropped action 9/, /resource nara is listed twice/, /dropped a resource/]) {
    assert.ok(lines.some(l => want.test(l)), String(want));
  }
});

test('the sample workspace list builds', () => {
  /* the invented family in sample/: what the list holds is read from it, so the sample may change without this test */
  /* the sample's own files, taken as the shapes they are written to */
  const read = (file: string): unknown => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../sample', file), 'utf8'));
  const F = read('research/_actions.json') as Required<ActionsFile>, config = read('family.config.json') as { branches: { id: string }[] };
  const people: Record<string, PersonLike> = Object.fromEntries((read('research/_baseline/people.json') as BasePerson[]).map(p => [p.id, p]));
  const lines: string[] = [];
  const out = buildActions(F, { people, branches: config.branches.map(b => b.id), hasSource: () => true, log: l => lines.push(l) });
  assert.deepEqual(lines, []);                                        /* nothing dropped, nothing unknown */
  assert.ok(F.actions.length >= 4); assert.ok(F.resources.length >= 2);
  assert.deepEqual(out.actions.map(a => a.id).sort(), F.actions.map(a => a.id).sort());
  assert.deepEqual(out.resources.map(r => r.id), F.resources.map(r => r.id));
  assert.equal(out.updated, F.updated);
  /* the most valuable first, and among equals the cheapest */
  const rank = ['decisive', 'high', 'medium', 'low'];
  assert.equal(out.actions[0].value, rank.find(v => F.actions.some(a => a.value === v)));
  for (let i = 1; i < out.actions.length; i++) {
    const a = out.actions[i - 1], b = out.actions[i];
    assert.ok(rank.indexOf(a.value) < rank.indexOf(b.value) || (a.value === b.value && costOf(a.cost) <= costOf(b.cost)), a.id + ' before ' + b.id);
  }
  const register = out.actions.find(a => a.id === 'act-voss-parish-register')!, retry = out.actions.find(a => a.id === 'act-retry-census-index')!;
  assert.deepEqual(register.settles.map(p => [p.id, p.name]), [['karl-voss', people['karl-voss'].name]]);
  assert.deepEqual(register.branches, ['linden-voss']);
  assert.ok(out.resources.some(r => r.id === register.resource));
  assert.deepEqual(retry.settles.map(p => p.id), ['jonas-rowan']); assert.equal(retry.resource, null);
});
