/* npx tsx --test tools/ledger.test.ts   (source numbers that never move: tools/ledger.ts, docs/spec.md "Source
   numbers")

   The invented family in sample/ is built once; each case then changes the research of a copy of that built
   workspace and builds again. What has to hold is what the site relies on: a source that was there has its number
   still, and every citation of a person, of a dated line and of a chapter still names the same source. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { toolCommand } from './lib/run.ts';
import { LEDGER_FILE } from './ledger.ts';
import type { FindingsSource, LedgerFile, PersonRecord, SourceRecord } from './lib/types.ts';

const temp: string[] = [];
after(() => { for (const d of temp) fs.rmSync(d, { recursive: true, force: true }); });

function copy(from: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-numbers-'));
  temp.push(dir);
  fs.cpSync(from, dir, { recursive: true });
  return dir;
}
function run(dir: string): { status: number | null; out: string; err: string } {
  const env = { ...process.env };
  for (const k of ['FH_WORKSPACE', 'FH_CONFIG', 'FH_WALLS', 'FH_ACTIONS', 'FH_SKIP', 'FH_SKIP_PASS']) delete env[k];
  const r = spawnSync(...toolCommand(path.join(import.meta.dirname, 'build.ts'), ['--workspace', dir]), { env, encoding: 'utf8' });
  return { status: r.status, out: r.stdout, err: r.stderr };
}
const build = (dir: string): void => { const r = run(dir); assert.equal(r.status, 0, r.err); };

const text = (dir: string, file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');
const read = <T>(dir: string, file: string): T => JSON.parse(text(dir, file)) as T;
const write = (dir: string, file: string, value: unknown): void => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), JSON.stringify(value, null, 1)); };

interface Research { sources: FindingsSource[]; people: { id: string; src?: (string | number)[] }[] }
const FINDINGS = 'research/rowan-thorne/findings.json';
function edit(dir: string, change: (f: Research) => void, file = FINDINGS): void {
  const f = read<Research>(dir, file);
  change(f);
  write(dir, file, f);
}
const source = (key: string, title: string, more: Partial<FindingsSource> = {}): FindingsSource => ({ key, title, url: `https://example.org/sample/${title.replace(/\W+/g, '-').toLowerCase()}`, ...more });
/* a later pass whose sources hugh-rowan cites, so that they are in the built data */
const pass = (dir: string, n: number, sources: FindingsSource[]): void => write(dir, `research/rowan-thorne/pass${n}.json`, { sources, people: [{ id: 'hugh-rowan', src: sources.map((s) => s.key) }] });
const add = (f: Research, at: number, s: FindingsSource): void => { f.sources.splice(at, 0, s); f.people.find((p) => p.id === 'jonas-rowan')!.src!.push(s.key); };
const named = (f: Research, key: string): FindingsSource => f.sources.find((s) => s.key === key)!;

/* what a build says: each source's title under its number, and what every person, dated line and chapter cites,
   by title */
function built(dir: string) {
  const sources = read<SourceRecord[]>(dir, 'site/data/sources.json');
  const titles = new Map(sources.map((s) => [s.n, s.title]));
  const title = (n: number): string => titles.get(n) ?? assert.fail(`source ${n} is cited and is not in sources.json`);
  const cited: Record<string, string[]> = {};
  for (const p of read<PersonRecord[]>(dir, 'site/data/people.json')) {
    cited[p.id] = p.src.map(title).sort();
    for (const t of p.timeline || []) cited[`${p.id}: ${t.t}`] = t.s.map(title).sort();
  }
  const chapters = text(dir, 'site/data/stories.json').replace(/\[\^(\d+)\]/g, (_m, n: string) => `[^${title(+n)}]`).replace(/"src":\[([\d,]*)\]/g, (_m, ns: string) => `"src":${JSON.stringify(ns.split(',').map((n) => title(+n)))}`);
  return { titles, numbers: new Map(sources.map((s) => [s.title, s.n])), cited, chapters };
}
type Built = ReturnType<typeof built>;

/* every source of before is where it was, under the same number; citations name the same sources. `renamed`: titles
   the case corrected; `removed`: sources it took out; `added`: ones it put in, which people may now cite */
function held(before: Built, now: Built, { renamed = {} as Record<string, string>, removed = [] as string[], added = [] as string[] } = {}): void {
  const is = (t: string): string => renamed[t] ?? t;
  const want = (ts: string[]): string[] => ts.filter((t) => !removed.includes(t)).map(is).sort();
  for (const [n, t] of before.titles) if (!removed.includes(t)) assert.equal(now.titles.get(n), is(t), `source ${n}`);
  for (const [n, t] of now.titles) if (!before.titles.has(n)) assert.ok(added.includes(t), `source ${n} (${t}) is new`);
  for (const [who, ts] of Object.entries(before.cited)) assert.deepEqual((now.cited[who] ?? []).filter((t) => !added.includes(t)), want(ts), who);
  let chapters = before.chapters;
  for (const [a, b] of Object.entries(renamed)) chapters = chapters.replaceAll(a, b);
  if (!removed.length) assert.equal(now.chapters, chapters);
}

const report = (dir: string): string[] => text(dir, 'research/_merge-report.txt').split('\n').filter((l) => l.startsWith('source numbers:'));
const ledger = (dir: string): LedgerFile => read<LedgerFile>(dir, LEDGER_FILE);
const numberOf = (dir: string, id: string): number | undefined => ledger(dir).sources[id]?.n;

const sample = copy(path.join(import.meta.dirname, '../sample'));
fs.rmSync(path.join(sample, LEDGER_FILE), { force: true });
build(sample);
const first = built(sample);
const MARRIAGE = 'Marriage register, 1958: a widow and a railway clerk', HEADSTONE = 'Headstone in the town cemetery, row 14', HISTORY = 'County history (1902), sketch of a carpenter', LEDGER_BOOK = 'Shop ledger kept by the family';
/* the sample built: R1 to R4 are 8 to 11, the highest number is 15 */
const changed = (change: (dir: string) => void): { dir: string; now: Built } => { const dir = copy(sample); change(dir); build(dir); return { dir, now: built(dir) }; };

test('the first build writes the ledger; a second changes nothing', () => {
  assert.deepEqual([...first.titles.keys()], Array.from({ length: 15 }, (_, i) => i + 1));
  assert.equal(ledger(sample).highest, 15);
  assert.match(report(sample)[0], /there was no research\/_source-numbers\.json/);
  const dir = copy(sample), was = text(dir, LEDGER_FILE), stamp = fs.statSync(path.join(dir, LEDGER_FILE)).mtimeMs;
  build(dir);
  assert.equal(text(dir, LEDGER_FILE), was);
  assert.equal(fs.statSync(path.join(dir, LEDGER_FILE)).mtimeMs, stamp, 'written only when it changed');
  assert.equal(text(dir, 'site/data/sources.json'), text(sample, 'site/data/sources.json'));
  assert.deepEqual(report(dir), []);
});

test('sources added at the start, in the middle and at the end of a research file take new numbers', () => {
  const added = ['A new first source', 'A new middle source', 'A new last source'];
  const { dir, now } = changed((ws) => edit(ws, (f) => { add(f, 0, source('N1', added[0])); add(f, 3, source('N2', added[1])); add(f, f.sources.length, source('N3', added[2])); }));
  held(first, now, { added });
  assert.deepEqual(added.map((t) => now.numbers.get(t)), [16, 17, 18]);
  assert.deepEqual(report(dir), ['source numbers: 3 new sources numbered 16 to 18']);
});

test('a source removed leaves its number free for good, and has it again when it returns', () => {
  const dir = copy(sample), original = text(dir, FINDINGS);
  edit(dir, (f) => { f.sources = f.sources.filter((s) => s.key !== 'R2'); });
  build(dir);
  let now = built(dir);
  held(first, now, { removed: [HEADSTONE] });
  assert.equal(now.titles.has(9), false);
  assert.deepEqual(report(dir), ['source numbers: source 9 is no longer in the research; its number is kept free']);
  assert.deepEqual(ledger(dir).gone, [9]);
  edit(dir, (f) => add(f, 1, source('N1', 'A new source in its place')));
  build(dir);
  assert.equal(built(dir).numbers.get('A new source in its place'), 16, 'never the number of another');
  assert.deepEqual(report(dir), ['source numbers: 1 new source numbered 16'], 'said once when it went, not at every build');
  fs.writeFileSync(path.join(dir, FINDINGS), original);
  build(dir);
  now = built(dir);
  held(first, now);
  assert.ok(report(dir).includes('source numbers: source 9 is in the research again, under the same number'), report(dir).join('\n'));
});

test('two sources that change places keep their numbers', () => {
  const { dir, now } = changed((ws) => edit(ws, (f) => { [f.sources[0], f.sources[1]] = [f.sources[1], f.sources[0]]; }));
  held(first, now);
  assert.deepEqual(report(dir), []);
});

test('entries that are given each other\'s keys, or new keys, take their numbers with them', () => {
  /* a source put at the start and every key counted again, as a rewritten research file does */
  const { dir, now } = changed((ws) => edit(ws, (f) => {
    const move: Record<string, string> = { R1: 'R2', R2: 'R3', R3: 'R4', R4: 'R5' };
    for (const s of f.sources) s.key = move[s.key];
    for (const p of f.people) p.src = p.src!.map((k) => move[k] ?? k);
    f.sources.unshift(source('R1', 'A rate book'));
    f.people.find((p) => p.id === 'jonas-rowan')!.src!.push('R1');
  }));
  assert.deepEqual([MARRIAGE, HEADSTONE, HISTORY, LEDGER_BOOK].map((t) => now.numbers.get(t)), [8, 9, 10, 11]);
  assert.equal(now.numbers.get('A rate book'), 16);
  assert.deepEqual(now.cited['jonas-rowan'].filter((t) => t !== 'A rate book'), first.cited['jonas-rowan']);
  assert.equal(numberOf(dir, 'rowan-thorne/findings:R5'), 11);
});

test('a title put right keeps the number, with a link or without one', () => {
  const marriage = 'Marriage register, 1958: a widow and a railway guard', book = 'Shop ledger kept by the Rowan family';
  const { dir, now } = changed((ws) => edit(ws, (f) => { named(f, 'R1').title = marriage; named(f, 'R4').title = book; }));
  held(first, now, { renamed: { [MARRIAGE]: marriage, [LEDGER_BOOK]: book } });
  assert.deepEqual(report(dir), []);
});

test('a link put right keeps the number', () => {
  const { dir, now } = changed((ws) => edit(ws, (f) => { named(f, 'R2').url = 'https://example.org/sample/headstone-row-41'; }));
  held(first, now);
  assert.deepEqual(report(dir), []);
});

test('a new pass read before an older one takes no number from it', () => {
  const dir = copy(sample);
  pass(dir, 5, [source('P1', 'A mill wage book')]);
  build(dir);
  const before = built(dir);
  assert.equal(before.numbers.get('A mill wage book'), 16);
  pass(dir, 4, [source('Q1', 'A school roll'), source('Q2', 'A mill wage book')]);
  build(dir);
  const now = built(dir);
  held(before, now, { added: ['A school roll'] });
  assert.equal(now.numbers.get('A school roll'), 17);
  assert.equal(numberOf(dir, 'rowan-thorne/pass4:Q2'), 16, 'one source listed by two files has one number');
});

test('a later file that uses a key again: the same link is the same source, another source gets its own number', () => {
  const { dir, now } = changed((ws) => {
    write(ws, 'research/rowan-thorne/pass4.json', { sources: [source('R1', MARRIAGE, { url: 'https://example.org/sample/marriage-1958' })] });
    pass(ws, 5, [source('R1', 'A second marriage book')]);
  });
  held(first, now, { added: ['A second marriage book'] });
  assert.deepEqual([numberOf(dir, 'rowan-thorne/pass4:R1'), numberOf(dir, 'rowan-thorne/pass5:R1')], [8, 16]);
});

test('a key used again in the same file for another source does not hand it the old number', () => {
  const { dir, now } = changed((ws) => edit(ws, (f) => { f.sources[2] = source('R3', 'A militia muster roll', { says: 'Another thing altogether, at some length.' }); }));
  assert.equal(now.numbers.get('A militia muster roll'), 16);
  assert.equal(now.titles.has(10), false);
  assert.match(report(dir).join('\n'), /rowan-thorne\/findings:R3 was source 10 and now names a different source .*numbered 16/);
  assert.match(report(dir).join('\n'), /source 10 is no longer in the research/);
  /* the first source is still remembered: under any key it has its own number */
  edit(dir, (f) => add(f, 0, source('N1', HISTORY, { url: 'https://example.org/sample/county-history' })));
  build(dir);
  assert.equal(built(dir).numbers.get(HISTORY), 10);
});

test('a source without a link does not lend its number to another of its title', () => {
  const dir = copy(sample);
  pass(dir, 4, [{ key: 'F1', title: 'A family letter', says: 'From an aunt, about the mill.' }]);
  build(dir);
  assert.equal(built(dir).numbers.get('A family letter'), 16);
  pass(dir, 4, [{ key: 'F2', title: 'A family letter', says: 'From a cousin, about the crossing.' }]);
  build(dir);
  assert.equal(built(dir).numbers.get('A family letter'), 17);
  /* the same words and a slip in the title, under the same key: the same letter */
  pass(dir, 4, [{ key: 'F2', title: 'A family leter', says: 'From a cousin, about the crossing.' }]);
  build(dir);
  assert.equal(built(dir).numbers.get('A family leter'), 17);
});

test('a research file that cannot be read for one build gets its numbers back', () => {
  const dir = copy(sample), original = text(dir, FINDINGS);
  fs.writeFileSync(path.join(dir, FINDINGS), original.slice(0, 200));
  build(dir);
  assert.match(report(dir).join('\n'), /sources 8, 9, 10, 11 are no longer in the research/);
  fs.writeFileSync(path.join(dir, FINDINGS), original);
  build(dir);
  held(first, built(dir));
});

test('a first ledger is not written when a research file cannot be read', () => {
  const dir = copy(sample);
  fs.rmSync(path.join(dir, LEDGER_FILE));
  fs.writeFileSync(path.join(dir, FINDINGS), '{');
  build(dir);
  assert.equal(fs.existsSync(path.join(dir, LEDGER_FILE)), false);
  assert.match(report(dir)[0], /was NOT written/);
});

test('without the ledger the numbers are those of a new workspace: not safe once the site has data', () => {
  const dir = copy(sample);
  edit(dir, (f) => add(f, 0, source('N1', 'A new first source')));
  fs.rmSync(path.join(dir, LEDGER_FILE));
  build(dir);
  const now = built(dir);
  assert.equal(now.numbers.get('A new first source'), 8);
  assert.equal(now.numbers.get(MARRIAGE), 9, 'every later source moved');
});

test('a ledger that cannot be read stops the build before anything is written', () => {
  const dir = copy(sample), was = text(dir, 'site/data/sources.json');
  edit(dir, (f) => add(f, 0, source('N1', 'A new first source')));
  for (const broken of ['{"v": 1, "highest"', '<<<<<<< ours\n{}', '{"v": 2}']) {
    fs.writeFileSync(path.join(dir, LEDGER_FILE), broken);
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.err, /_source-numbers\.json .*Do not delete it/);
    assert.equal(text(dir, LEDGER_FILE), broken);
    assert.equal(text(dir, 'site/data/sources.json'), was);
  }
});

test('the first tree keeps its positions: a list that was reordered or grew into given numbers stops the build', () => {
  const BASE = 'research/_baseline/sources.json';
  const attempt = (change: (list: (string[] | null)[]) => void): { status: number | null; err: string } => {
    const dir = copy(sample), list = read<(string[] | null)[]>(dir, BASE);
    change(list);
    write(dir, BASE, list);
    return run(dir);
  };
  for (const change of [
    (l: (string[] | null)[]) => { [l[1], l[2]] = [l[2], l[1]]; },
    (l: (string[] | null)[]) => { l.splice(1, 0, ['A source put first', '', '']); },
    (l: (string[] | null)[]) => { l.push(['A source put last', '', '']); },
    (l: (string[] | null)[]) => { l[3] = ['Another source altogether', 'Not the church book.', 'https://example.org/sample/other']; },
  ]) {
    const r = attempt(change);
    assert.equal(r.status, 1);
    assert.match(r.err, /research\/_baseline\/sources\.json: entry \d+ /);
  }
  /* words put right are no move, and an entry taken out leaves its number empty */
  assert.equal(attempt((l) => { l[3]![0] = 'Dunmere Lutheran church books'; l[5] = null; }).status, 0);
});

test('the sources only the journeys file gives keep their numbers too', () => {
  const FILE = 'research/_supplements/journeys.json';
  const list = (dir: string): [number, string][] => read<{ sources: SourceRecord[] }>(dir, 'site/data/journeys.json').sources.map((s) => [s.n, s.title]);
  const dir = copy(sample), before = list(dir);
  edit(dir, (f) => { f.sources.unshift(source('J0', 'A ticket stub')); }, FILE);
  build(dir);
  assert.deepEqual(list(dir), [[100003, 'A ticket stub'], ...before]);
  assert.deepEqual(report(dir), ['source numbers: 1 new journey source numbered 100003']);
  edit(dir, (f) => { f.sources = f.sources.filter((s) => s.key !== 'J1'); }, FILE);
  build(dir);
  assert.deepEqual(list(dir), [[100003, 'A ticket stub'], before[1]]);
  assert.deepEqual(report(dir), ['source numbers: source 100001 is no longer in the research; its number is kept free']);
});
