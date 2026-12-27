// The invented family of scripts/invent-tree.ts: well-formed, with every hard case, the same from the same seed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { toolCommand } from '../tools/lib/run.ts';
import { REPO } from '../tools/lib/workspace.ts';
import { inventTree, MIN_PEOPLE, outputDir } from './invent-tree.ts';
import type { Report } from './invent-tree.ts';

interface Built {
  id: string; name: string; parents: string[]; leadParents?: string[]; possible?: number; steps?: { id: string; kind: string }[];
  spouses: { id: string }[]; src: number[]; aka?: string[]; born?: { d: string; p: string; cc?: string }; died?: unknown; living?: 1; minor?: 1; gen: number | null; group: string; media?: string[];
}

const temp = mkdtempSync(join(tmpdir(), 'fh-invent-'));
const dir = join(temp, 'a');
let report: Report;
let people: Built[];
const data = <T>(name: string): T => JSON.parse(readFileSync(join(dir, 'site/data', name), 'utf8')) as T;
const files = (root: string, under = ''): string[] =>
  readdirSync(join(root, under)).flatMap((f) => (statSync(join(root, under, f)).isDirectory() ? files(root, join(under, f)) : [join(under, f)])).sort();
const bytes = (root: string): string[] => files(root).map((f) => `${f}:${readFileSync(join(root, f)).toString('base64')}`);

before(async () => {
  report = await inventTree(dir, { people: 300, seed: 1 });
  await inventTree(join(temp, 'b'), { people: 300, seed: 1 });
  await inventTree(join(temp, 'c'), { people: MIN_PEOPLE, seed: 2 });
  assert.deepEqual(bytes(dir), bytes(join(temp, 'b')));
  const built = spawnSync(...toolCommand(join(REPO, 'tools/build.ts')), { env: { ...process.env, FH_WORKSPACE: dir, FH_CONFIG: '', FH_ACTIONS: '', FH_WALLS: '' }, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  people = data<Built[]>('people.json');
});
after(() => rmSync(temp, { recursive: true, force: true }));

test('the build finds nothing wrong with it', () => {
  const lines = readFileSync(join(dir, 'research/_merge-report.txt'), 'utf8').split('\n').filter((l) => l && !/^(POSSIBLE DUPLICATE|source numbers)/.test(l));
  assert.deepEqual(lines, []);
});

test('ids are unique, every reference exists and nobody is their own ancestor', () => {
  assert.equal(people.length, 300);
  const byId = new Map(people.map((p) => [p.id, p]));
  assert.equal(byId.size, people.length);
  const sources = new Set(data<{ n: number }[]>('sources.json').map((s) => s.n));
  const media = data<{ id: string; file: string; people: string[] }[]>('media.json');
  for (const p of people) {
    for (const id of [...p.parents, ...(p.leadParents ?? []), ...p.spouses.map((s) => s.id), ...(p.steps ?? []).map((s) => s.id)]) assert.ok(byId.has(id), `${p.id} names ${id}`);
    for (const n of p.src) assert.ok(sources.has(n), `${p.id} cites ${n}`);
  }
  for (const m of media) {
    assert.ok(m.people.length >= 1 && m.people.length <= 4 && m.people.every((id) => byId.has(id)), m.id);
    assert.ok(statSync(join(dir, 'site', m.file)).isFile(), m.file);
  }
  for (const s of data<{ people: string[] }[]>('stories.json')) for (const id of s.people) assert.ok(byId.has(id), id);
  for (const j of data<{ journeys: { people: { id: string }[]; src: number[] }[] }>('journeys.json').journeys) for (const x of j.people) assert.ok(byId.has(x.id), x.id);
  const seen = new Map<string, boolean>();
  const visit = (id: string): void => {
    assert.notEqual(seen.get(id), false, `${id} is their own ancestor`);
    if (seen.has(id)) return;
    seen.set(id, false);
    const p = byId.get(id)!;
    for (const parent of [...p.parents, ...(p.leadParents ?? [])]) visit(parent);
    seen.set(id, true);
  };
  for (const p of people) visit(p.id);
});

test('each hard case occurs', () => {
  for (const what of ['shared ancestors', 'sibling of an ancestor', 'second marriage', 'marriage ended by divorce', 'marriage ended by death', 'step-parent', 'half-sibling', 'cousin marriage', 'adoption', 'lead',
    'ancestor behind a lead', 'namesake', 'namesakes born the same year', 'married name', 'other spelling', 'no dates', 'rejected claim', 'branch with nobody living']) assert.ok(report.cases[what], what);
  const some = (what: string, f: (p: Built) => unknown): void => assert.ok(people.some(f), what);
  some('a lead', (p) => p.leadParents?.length);
  some('an ancestor reached only through a lead', (p) => p.possible && p.possible > 1);
  some('a step-parent', (p) => p.steps?.some((s) => s.kind === 'step'));
  some('a second marriage', (p) => p.spouses.length > 1);
  some('a person with no dates', (p) => !p.born && !p.died);
  some('a living child', (p) => p.living && p.minor);
  some('another name', (p) => p.aka?.length);
  some('a cousin of the root', (p) => p.gen === null);
  assert.ok(new Set(people.map((p) => p.name)).size < people.length, 'namesakes');
  assert.ok(people.filter((p) => p.gen === null).length > people.length / 2, 'most are not on the direct line');
  assert.equal(people.filter((p) => p.group === 'far-side' && p.living).length, 0);
  assert.ok(people.filter((p) => p.group === 'far-side').length >= 6);
  assert.equal(people.filter((p) => p.born?.p && !p.born.cc).length, 0, 'every birthplace is in a country');
});

test('the output is not written inside the repository, nor over a folder it did not write', () => {
  assert.throws(() => outputDir(join(REPO, 'invented')), /inside the repository/);
  assert.throws(() => outputDir(REPO), /inside the repository/);
  assert.throws(() => outputDir(temp), /not empty/);
});
