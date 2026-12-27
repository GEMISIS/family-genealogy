/* npx tsx --test tools/*.test.ts   (citations in a chapter: tools/cite.ts, and tools/build.ts's use of it on a copy
   of the invented family in sample/) */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { toolCommand } from './lib/run.ts';
import { citeStory, findSource, type SourceFiles } from './cite.ts';
import { LEDGER_FILE } from './ledger.ts';
import type { SourceRecord, Story, StoryBlock } from './lib/types.ts';

const files: SourceFiles = new Map(Object.entries({
  'alder/findings': { R1: 8, 'fs:ABC-1': 10, 12: 11 },
  'alder/leads': { L1: 12, S1: 9, T1: 6 },
  'alder/pass4': { R1: 13, P4: 14, S1: 9, T1: 7 },
  'voss/findings': { R1: 15, V1: 16 },
  'voss/pass4': { V1: 17 },
  '_family/findings': { F1: 18 },
  '_supplements/service': { M1: 19 },
}).map(([file, keys]) => [file, new Map(Object.entries(keys))]));
const has = (n: number): boolean => n >= 1 && n <= 19;
const find = (id: string, own: string | undefined = 'alder'): number | string => findSource(id, own, { files, has });
const why = (id: string, own?: string): string => { const n = findSource(id, own, { files, has }); return typeof n === 'string' ? n : assert.fail(`${id} is ${n}`); };

test('a key of the chapter\'s branch, from findings.json or a later pass', () => {
  assert.equal(find('R1'), 8, 'findings.json goes before a pass that uses the key again');
  assert.equal(find('L1'), 12);
  assert.equal(find('P4'), 14);
  assert.equal(find('S1'), 9, 'two passes that give one key to the same source agree');
  assert.equal(find('fs:ABC-1'), 10, 'a key with a colon of its own');
});

test('a key two passes give to different sources names neither, and the report says what to write', () => {
  assert.equal(why('T1', 'alder'), 'more than one source has this key: write [^leads:T1] or [^pass4:T1]');
  assert.equal(find('leads:T1'), 6);
  assert.equal(find('findings:R1'), 8);
  assert.equal(find('pass4:R1'), 13);
  assert.equal(find('pass4.json:R1'), 13);
  assert.equal(find('findings:12'), 11, 'a key that is all digits needs its file');
});

test('another branch, family papers, a supplement, the first tree and a number of the record', () => {
  assert.equal(find('voss:R1'), 15);
  assert.equal(find('voss:V1'), 16);
  assert.equal(find('voss/pass4:V1'), 17);
  assert.equal(find('alder:L1', 'voss'), 12);
  assert.equal(find('_family:F1'), 18);
  assert.equal(find('_supplements:M1'), 19);
  assert.equal(find('_supplements/service:M1'), 19);
  assert.equal(find('old:3'), 3);
  assert.equal(find('3'), 3);
  assert.equal(find('voss:R1', undefined), 15, 'a chapter with no branch names one');
});

test('what names nothing says so', () => {
  for (const id of ['', 'R9', 'V1', 'voss:L1', 'nobody:R1', 'pass9:R1', 'R1, L1']) assert.equal(why(id, 'alder'), 'unknown source', id);
  assert.match(why('R1', undefined), /names no "branch"/);
  assert.equal(why('99', 'alder'), 'no source of that number in the record');
  assert.equal(why('old:99', 'alder'), 'no source of that number in the record');
});

const chapter = (body: StoryBlock[]): Story => ({ slug: 'mill', branch: 'alder', body });
const run = (body: StoryBlock[]): { body: StoryBlock[]; cited: number[]; lines: string[] } => {
  const story = chapter(body), lines: string[] = [];
  const cited = citeStory(story, '01-mill.json', { files, has, log: (l) => lines.push(l) });
  return { body: story.body!, cited, lines };
};

test('marks in the words of a block and a list for the whole block become the record\'s numbers', () => {
  const { body, cited, lines } = run([
    { t: 'p', html: 'Ivy came.[^L1] Ivy stayed.[^voss:R1][^L1]' },
    { t: 'q', text: 'We came in spring.[^_family:F1]', cite: 'A letter[^old:3]', src: ['P4'] },
    { t: 'fig', media: 'm', caption: 'The mill.[^pass4:R1]', src: ['L1', 12, 'S1'] },
    { type: 'timeline', items: [{ date: '1900', text: 'Born.[^S1]', src: ['_supplements:M1'] }] } as StoryBlock,
  ]);
  assert.deepEqual(body, [
    { t: 'p', html: 'Ivy came.[^12] Ivy stayed.[^15][^12]' },
    { t: 'q', text: 'We came in spring.[^18]', cite: 'A letter[^3]', src: [14] },
    { t: 'fig', media: 'm', caption: 'The mill.[^13]', src: [12, 9] },
    { type: 'timeline', items: [{ date: '1900', text: 'Born.[^9]', src: [19] }] },
  ]);
  assert.deepEqual([...cited].sort((a, b) => a - b), [3, 9, 12, 13, 14, 15, 18, 19]);
  assert.deepEqual(lines, []);
});

test('what cannot be resolved is left out and reported with the chapter\'s file; nothing else is lost', () => {
  const { body, cited, lines } = run([
    { t: 'p', html: 'A[^R9] b[^T1] c[^L1] d[^R9]', src: ['nothing', 'L1'] },
    { t: 'p', html: 'Kept.', src: ['R9', 99] },
    { t: 'p', html: 'Kept too.', src: 'L1' as unknown as string[] },
    { t: 'h', text: 'A heading', src: ['L1'] },
    { t: 'people', ids: ['gus'], src: ['L1'] },
  ]);
  assert.deepEqual(body, [
    { t: 'p', html: 'A b c[^12] d', src: [12] },
    { t: 'p', html: 'Kept.' },
    { t: 'p', html: 'Kept too.' },
    { t: 'h', text: 'A heading' },
    { t: 'people', ids: ['gus'] },
  ]);
  assert.deepEqual(cited, [12]);
  assert.deepEqual(lines, [
    'stories/01-mill.json: [^R9] left out: unknown source',
    'stories/01-mill.json: [^T1] left out: more than one source has this key: write [^leads:T1] or [^pass4:T1]',
    'stories/01-mill.json: "src" "nothing" left out: unknown source',
    'stories/01-mill.json: "src" "R9" left out: unknown source',
    'stories/01-mill.json: "src" 99 left out: no source of that number in the record',
    'stories/01-mill.json: "src" left out: it must be a list, as in "src": ["R1"]',
    'stories/01-mill.json: "src" left out: a "h" block shows no sources; cite in a paragraph, a quote or a picture',
    'stories/01-mill.json: "src" left out: a "people" block shows no sources; cite in a paragraph, a quote or a picture',
  ]);
});

test('a chapter without citations is left exactly as it was', () => {
  const body: StoryBlock[] = [
    { t: 'p', html: 'See [[gus|Gus]] [1] ^2; \\[^L1] is how a mark looks.' },
    { t: 'fig', media: 'm', caption: '' },
    { t: 'p', html: 'Numbers already.[^12]', src: [12, 12] },
    { t: 'people', ids: ['gus'] },
  ];
  const before = JSON.stringify(body);
  const { body: after, cited, lines } = run(body);
  assert.equal(JSON.stringify(after), before);
  assert.deepEqual(cited, [12]);
  assert.deepEqual(lines, []);
});

/** Builds a copy of the sample with `change` applied to it; gives its built chapters, sources and report. */
function build(change: (dir: string) => void): { stories: string; sources: SourceRecord[]; report: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-cite-'));
  try {
    fs.cpSync(path.join(import.meta.dirname, '../sample'), dir, { recursive: true });
    /* a sample that was built here has a ledger of source numbers: each case starts without one */
    fs.rmSync(path.join(dir, LEDGER_FILE), { force: true });
    change(dir);
    const env = { ...process.env };
    for (const k of ['FH_WORKSPACE', 'FH_CONFIG', 'FH_WALLS', 'FH_SKIP', 'FH_SKIP_PASS']) delete env[k];
    execFileSync(...toolCommand(path.join(import.meta.dirname, 'build.ts'), ['--workspace', dir]), { env, stdio: 'ignore' });
    const read = (file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');
    return { stories: read('site/data/stories.json'), sources: JSON.parse(read('site/data/sources.json')) as SourceRecord[], report: read('research/_merge-report.txt').split('\n').filter((l) => l && !l.startsWith('source numbers:')).map((l) => `${l}\n`).join('') };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const write = (dir: string, file: string, value: unknown): void => fs.writeFileSync(path.join(dir, file), JSON.stringify(value, null, 1));

test('the build: keys of findings.json, of a later pass, of another branch and of a supplement; an uncalled-for source is kept', () => {
  const source = (key: string, title: string): object => ({ key, title, url: `https://example.org/sample/${title.replace(/\W+/g, '-').toLowerCase()}` });
  const { stories, sources, report } = build((ws) => {
    /* sources no person cites: they reach sources.json only because the chapter does */
    write(ws, 'research/rowan-thorne/pass4.json', { sources: [source('P1', 'A mill wage book'), source('R1', 'A second marriage book'), source('P2', 'A rate book')] });
    write(ws, 'research/rowan-thorne/pass5.json', { sources: [source('P2', 'A school roll')] });
    write(ws, 'stories/02-cited.json', { slug: 'cited', order: 2, branch: 'rowan-thorne', title: 'Cited', body: [
      { t: 'p', html: 'One.[^P1] Two.[^linden-voss:L1] Three.[^R1] Four.[^pass4:R1] Five.[^P2] Six.[^nothing]' },
      { t: 'p', html: 'Seven.', src: ['pass5:P2', 'sedge-quill:M1', '_supplements:V2'] },
    ] });
  });
  const n = (title: string): number => sources.find((s) => s.title === title)?.n ?? assert.fail(`${title} is not in sources.json`);
  const built = (JSON.parse(stories) as Story[]).find((s) => s.slug === 'cited')!;
  assert.deepEqual(built.body, [
    { t: 'p', html: `One.[^${n('A mill wage book')}] Two.[^${n('Parish family book of a village in Hessen')}] Three.[^${n('Marriage register, 1958: a widow and a railway clerk')}] Four.[^${n('A second marriage book')}] Five. Six.` },
    { t: 'p', html: 'Seven.', src: [n('A school roll'), n('Naturalisation index card'), n('Roster of a volunteer infantry company, 1862')] },
  ]);
  assert.equal(report, 'stories/02-cited.json: [^P2] left out: more than one source has this key: write [^pass4:P2] or [^pass5:P2]\n'
    + 'stories/02-cited.json: [^nothing] left out: unknown source\n');
});

test('the build writes a chapter without citations byte for byte as it was written', () => {
  const plain = { slug: 'plain', order: 2, branch: 'rowan-thorne', title: 'Plain', people: ['abel-rowan'], body: [{ t: 'p', html: 'When [[abel-rowan|Abel]] came home, in 1945 [they say].' }, { t: 'q', text: 'Home.', cite: 'Abel' }] };
  const { stories, report } = build((ws) => write(ws, 'stories/02-plain.json', plain));
  assert.ok(stories.includes(`\n${JSON.stringify(plain)}\n]`), stories);
  assert.equal(report, '');
});
