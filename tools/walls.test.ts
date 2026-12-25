/* npx tsx --test tools/*.test.ts   ("Where the trail stops": tools/walls.ts and tools/recheck.ts) */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as W from './walls.ts';
import * as R from './recheck.ts';
import { toolCommand } from './lib/run.ts';
import type { BasePerson, PersonLike, WallInput, WallList } from './lib/types.ts';

const people: Record<string, PersonLike> = {
  abe: { id: 'abe', name: 'Abe Alder', years: '1580 – 1640', rel: '12th great-grandfather', status: 'probable', group: 'alder', gen: 14 },
  ann: { id: 'ann', name: 'Ann Alder', years: '', rel: 'Possible 13th great-grandmother', status: 'lead', group: 'brook', gen: null, possible: 15 },
  bo: { id: 'bo', name: 'Bo Alder', years: '1606 – 1670', rel: '11th great-grandfather', status: 'confirmed', group: 'alder', gen: 13 },
  cy: { id: 'cy', name: 'Cy Alder', years: '', rel: '11th great-uncle', status: 'confirmed', group: 'alder', gen: null },
};
const wall = (person_id: string, extra: WallInput = {}): WallInput => ({ person_id, name: person_id, known: 'Known from one list.', where_when: { place: 'Alderton, Centre Co., Pennsylvania', from: '1580', to: '1640', then: 'Province of Pennsylvania', now: 'Alderton, Pennsylvania, USA', placed: true },
  records: [{ record: 'Parish register', covers: '1657–1875', held_by: 'Archive', access: 'free online', url: 'https://example.org/r', note: '' }],
  searched: [{ date: '2026-03-01', where: 'Index', how: 'Alder', url: 'https://example.org/s', result: 'nothing', found: '', by: 'this pass' }],
  not_yet_searched: [{ record: 'Tax list', why: 'Names householders', access: 'film or archive only', where: 'County archive' }],
  candidates: [{ name: 'Old Abe', why: 'same surname', grade: 'confirmed' }],
  verdict: 'open: good prospects', verdict_why: 'Unread records exist.', recheck: [{ what: 'Search the index again', url: 'https://example.org/s', news_would_be: 'An entry for Alder' }], added_this_pass: [], last_checked: '2026-03-01', ...extra });
const tmp = (files: Record<string, unknown>): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-walls-')); for (const [f, v] of Object.entries(files)) fs.writeFileSync(path.join(d, f), typeof v === 'string' ? v : JSON.stringify(v, null, 2)); return d; };

test('verdicts, access and results are read however they were typed', () => {
  assert.equal(W.verdictId('open: good prospects'), 'open-good');
  assert.equal(W.verdictId('Open: needs a record that is not online'), 'open-offline');
  assert.equal(W.verdictId('cold: searched and silent'), 'cold-silent');
  assert.equal(W.verdictId('cold: records do not survive or do not reach back'), 'cold-lost');
  assert.equal(W.verdictId('cannot be placed'), 'unplaced');
  assert.equal(W.verdictId('cold-lost'), 'cold-lost');
  assert.equal(W.verdictId('maybe'), '');
  assert.equal(W.accessOf('Subscription (Archion)'), 'subscription');
  assert.equal(W.accessOf('film or archive only'), 'film or archive only');
  assert.equal(W.accessOf('whatever'), 'unknown');
  assert.equal(W.resultOf('nothing'), 'nothing'); assert.equal(W.resultOf('Not found'), 'nothing'); assert.equal(W.resultOf('sign-in'), 'sign-in'); assert.equal(W.resultOf(''), 'nothing');
});

test('the folder is read tolerantly: absent, empty, half-written and work-list files do no harm', () => {
  const lines: string[] = [];
  assert.deepEqual(W.readLists(path.join(os.tmpdir(), 'fh-no-such-folder-' + process.pid), l => lines.push(l)), []);
  const dir = tmp({ 'a.json': { list: 'a', updated: '2026-12-24', walls: [wall('abe')] }, 'empty.json': '', 'half.json': '{ "list": "half", "walls": [ { "person_id": "bo", "kno', 'odd.json': '{"list":"odd"}', 'targets-1-x.json': [{ id: 'abe' }], 'notes.txt': 'x' });
  const lists = W.readLists(dir, l => lines.push(l));
  assert.deepEqual(lists.map(l => [l.file, l.list, l.walls.length]), [['a.json', 'a', 1]]);
  assert.ok(lines.some(l => /empty\.json is empty/.test(l)));
  assert.ok(lines.some(l => /half\.json is not complete JSON yet/.test(l)));
  assert.ok(lines.some(l => /odd\.json has no "walls" list/.test(l)));
  assert.ok(!lines.some(l => /targets-/.test(l)));
});

test('walls are joined to people, normalised, counted and marked stale', () => {
  const lines: string[] = [];
  const lists: WallList[] = [
    { file: 'a.json', list: 'a', updated: '2026-12-24', walls: [wall('abe'), wall('ann', { verdict: 'cannot be placed', where_when: { place: '', placed: false }, last_checked: '', searched: [], recheck: [] }), wall('gone'), wall('bo', { verdict: 'somewhere', last_checked: '2026-12-01' })] },
    { file: 'b.json', list: 'b', updated: '', walls: [wall('abe', { verdict: 'cold: searched and silent', last_checked: '2026-12-20', known: 'The later file.' })] },
  ];
  const out = W.buildWalls(lists, { people, kids: { abe: ['bo', 'cy'], ann: ['abe'] }, placeOf: t => (/Pennsylvania/.test(t) ? { label: 'Pennsylvania' } : null), branches: ['brook', 'alder'], today: '2026-12-24', log: l => lines.push(l) });
  assert.deepEqual(out.walls.map(w => w.id), ['ann', 'bo', 'abe']);          /* branch order, then place, then the nearer generation */
  const abe = out.walls[2], ann = out.walls[0], bo = out.walls[1];
  assert.equal(abe.list, 'b'); assert.equal(abe.known, 'The later file.'); assert.equal(abe.verdict, 'cold-silent');   /* the later last_checked wins */
  assert.deepEqual([abe.name, abe.years, abe.rel, abe.status, abe.group, abe.gen], ['Abe Alder', '1580 – 1640', '12th great-grandfather', 'probable', 'alder', 14]);
  assert.deepEqual(abe.via, [{ id: 'bo', name: 'Bo Alder' }]);                  /* the child on the line, not the uncle */
  assert.equal(abe.area, 'Pennsylvania'); assert.equal(abe.stale, undefined);
  assert.deepEqual(abe.candidates, [{ name: 'Old Abe', why: 'same surname', grade: 'lead' }]);   /* a candidate is only ever a lead */
  assert.equal(abe.records[0].access, 'free online'); assert.equal(abe.searched[0].result, 'nothing'); assert.equal(abe.not_yet[0].access, 'film or archive only');
  assert.equal(ann.verdict, 'unplaced'); assert.equal(ann.area, 'Not placed'); assert.equal(ann.where.placed, false); assert.equal(ann.stale, 1); assert.equal(ann.possible, 15);
  assert.equal(bo.verdict, 'open-offline');
  assert.deepEqual(out.counts, { total: 3, open: 1, stale: 1, verdict: { 'open-good': 0, 'open-offline': 1, 'cold-silent': 1, 'cold-lost': 0, unplaced: 1 }, branch: { brook: 1, alder: 2 } });
  assert.deepEqual(out.lists, [{ list: 'a', updated: '2026-12-24', walls: 2 }, { list: 'b', updated: '', walls: 1 }]);
  for (const want of [/person gone is not in the record/, /abe is in a and b; kept the one last checked 2026-12-20 \(b\)/, /bo: unrecognised verdict "somewhere"/]) assert.ok(lines.some(l => want.test(l)), String(want));
  /* stale: more than 180 days before the build date */
  const later = W.buildWalls([{ file: 'a.json', list: 'a', updated: '', walls: [wall('abe')] }], { people, today: '2026-09-15' });
  assert.equal(later.walls[0].stale, 1); assert.equal(later.counts.stale, 1);
  assert.equal(W.buildWalls([], { people, today: '2026-12-24' }).counts.total, 0);
});

test('the sample workspace lists build', () => {
  /* the invented family in sample/: what the lists hold is read from them, so the sample may change without this test */
  const sample = path.join(import.meta.dirname, '../sample'), lines: string[] = [];
  const lists = W.readLists(path.join(sample, 'research/_walls'), l => lines.push(l));
  assert.ok(lists.length >= 1);
  assert.ok(lists.some(l => l.list === 'sample'));
  const ids = [...new Set(lists.flatMap(l => l.walls.map(w => w.person_id)))];
  assert.ok(ids.length >= 3);
  for (const id of ['jonas-rowan', 'karl-voss', 'nora-quill']) assert.ok(ids.includes(id), id);
  const baseline = JSON.parse(fs.readFileSync(path.join(sample, 'research/_baseline/people.json'), 'utf8')) as BasePerson[];   /* the sample's first tree */
  const people: Record<string, PersonLike> = Object.fromEntries(baseline.map(p => [p.id, { ...p, group: p.branch || 'x' }]));
  const out = W.buildWalls(lists, { people, today: '2026-12-24', log: l => lines.push(l) });
  assert.deepEqual(lines, []);                                        /* every wall is for someone in the sample record */
  assert.deepEqual(out.walls.map(w => w.id).sort(), ids.slice().sort());
  assert.equal(out.counts.total, ids.length);
  assert.equal(Object.values(out.counts.verdict).reduce((a, b) => a + b, 0), ids.length);   /* every verdict was recognised */
  assert.equal(out.lists.reduce((t, l) => t + l.walls, 0), ids.length);
  const jonas = out.walls.find(w => w.id === 'jonas-rowan')!;
  assert.equal(jonas.list, 'sample'); assert.equal(jonas.name, people['jonas-rowan'].name);
  assert.ok(jonas.candidates.every(c => c.grade === 'lead'));
  /* and the re-check queue reads the same folder */
  const q = R.queue(path.join(sample, 'research/_walls'), { today: '2026-12-24' });
  assert.ok(q.length >= ids.length - 1); assert.ok(q.every(x => ids.includes(x.person_id)));
});

test('recheck: the queue is every re-check item, the wall checked longest ago first', () => {
  const dir = tmp({ 'a.json': { list: 'a', walls: [wall('abe'), wall('bo', { last_checked: '2025-01-10', verdict: 'cold: searched and silent', recheck: [{ what: 'First', url: '', news_would_be: 'x' }, { what: 'Second', url: 'https://example.org/2', news_would_be: 'y' }] })] }, 'b.json': { list: 'b', walls: [wall('ann', { last_checked: '2026-12-20' })] }, 'half.json': '{"walls":[' });
  const q = R.queue(dir, { today: '2026-12-24' });
  assert.deepEqual(q.map(x => [x.person_id, x.item, x.what]), [['bo', 1, 'First'], ['bo', 2, 'Second'], ['abe', 1, 'Search the index again'], ['ann', 1, 'Search the index again']]);
  assert.deepEqual([q[0].list, q[0].verdict, q[0].last_checked, q[0].days_since], ['a', 'cold-silent', '2025-01-10', 713]);
  assert.deepEqual(R.queue(dir, { today: '2026-12-24', list: 'b' }).map(x => x.person_id), ['ann']);
  assert.deepEqual(R.queue(dir, { today: '2026-12-24', verdict: 'cold-silent' }).map(x => x.person_id), ['bo', 'bo']);
  assert.deepEqual(R.queue(dir, { today: '2026-12-24', olderThan: 180 }).map(x => x.person_id), ['bo', 'bo', 'abe']);
  assert.deepEqual(R.queue(dir, { today: '2026-12-24', limit: 1 }).length, 1);
  assert.deepEqual(R.queue(path.join(dir, 'nope')), []);
});

test('recheck --mark appends a dated entry, bumps last_checked and touches nothing else', () => {
  const dir = tmp({ 'a.json': { list: 'a', walls: [wall('abe'), wall('bo')] }, 'b.json': { list: 'b', walls: [wall('abe', { last_checked: '2026-06-01' })] }, 'targets-1.json': [{ id: 'abe' }] });
  const before = fs.readFileSync(path.join(dir, 'a.json'), 'utf8'), targets = fs.readFileSync(path.join(dir, 'targets-1.json'), 'utf8');
  const done = R.mark(dir, 'abe', { result: 'Still nothing: no Alder in the new index', item: 1, date: '2026-12-24' });
  assert.equal(done.file, 'b.json');                                  /* the list last checked is the one the site shows */
  assert.deepEqual(done.entry, { date: '2026-12-24', where: 'Search the index again', how: 're-check item 1', url: 'https://example.org/s', result: 'nothing', found: 'Still nothing: no Alder in the new index', by: 're-check' });
  const b = JSON.parse(fs.readFileSync(path.join(dir, 'b.json'), 'utf8'));
  assert.equal(b.walls[0].searched.length, 2); assert.equal(b.walls[0].last_checked, '2026-12-24');
  assert.equal(fs.readFileSync(path.join(dir, 'a.json'), 'utf8'), before); assert.equal(fs.readFileSync(path.join(dir, 'targets-1.json'), 'utf8'), targets);
  assert.match(fs.readFileSync(path.join(dir, 'b.json'), 'utf8'), /\n  "list"/);     /* keeps the file's own indentation */
  assert.deepEqual(fs.readdirSync(dir).filter(f => f.endsWith('.tmp')), []);
  const found = R.mark(dir, 'bo', { result: 'A baptism of 1606 names the father', outcome: 'found', where: 'New register scans', url: 'https://example.org/new', date: '2026-01-01' });
  assert.equal(found.entry.result, 'found'); assert.equal(found.last_checked, '2026-03-01');   /* an older date does not move last_checked back */
  assert.equal(R.mark(dir, 'bo', { result: 'The page loads again and has a new index' }).entry.result, 'found');
  const refused: [id: string, entry: R.MarkEntry, want: RegExp][] = [['nobody', { result: 'x' }, /No wall for "nobody"/], ['abe', {}, /--result is required/], ['abe', { result: 'x', outcome: 'maybe' }, /--outcome must be one of/], ['abe', { result: 'x', item: 9 }, /no re-check item 9/], ['abe', { result: 'x', date: 'yesterday' }, /--date must be/], ['', { result: 'x' }, /needs a person id/]];
  for (const [id, entry, want] of refused) {
    assert.throws(() => R.mark(dir, id, entry), want);
  }
  /* a list that is still being written is never overwritten */
  fs.writeFileSync(path.join(dir, 'c.json'), '{ "list": "c", "walls": [ { "person_id": "cy", "kno');
  assert.throws(() => R.mark(dir, 'cy', { result: 'nothing' }), /not complete JSON/);
  assert.equal(fs.readFileSync(path.join(dir, 'c.json'), 'utf8'), '{ "list": "c", "walls": [ { "person_id": "cy", "kno');
});

test('recheck on the command line: JSON out, errors plain, writes only in the walls folder', () => {
  const dir = tmp({ 'a.json': { list: 'a', walls: [wall('abe')] } });
  /* the same Node, and the same way of reading TypeScript, as this test runs with */
  const run = (args: string[]): string => execFileSync(...toolCommand(path.join(import.meta.dirname, 'recheck.ts'), args), { env: { ...process.env, FH_WALLS: dir }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const q = JSON.parse(run(['--older-than', '0']));
  assert.equal(q.length, 1); assert.equal(q[0].person_id, 'abe');
  const done = JSON.parse(run(['--mark', 'abe', '--result', 'nothing new', '--date', '2026-12-24']));
  assert.equal(done.entry.result, 'nothing'); assert.equal(done.file, 'a.json');
  assert.throws(() => run(['--mark', '../../etc/passwd', '--result', 'x']), /No wall for/);
  assert.throws(() => run(['--verdict', 'warm']), /--verdict must be one of/);
  assert.throws(() => run(['--frobnicate', '1']), /Unknown option/);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.json']);
});
