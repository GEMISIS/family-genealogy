/* npx tsx --test scripts/lib/say-washington.test.ts   (the wording rule, on plain text and on the text of a JSON file, the command line, and the script for a folder) */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { placeWritten, searchedAs } from '../../services/api/src/core/washington.ts';
import { toolCommand } from '../../tools/lib/run.ts';
import { sayInJson, sayInJsonText, sayPlace, sayRefusal, sayWashington } from './say-washington.ts';

test('a place as the site writes it: the state is "Washington", the capital "Washington, D.C."', () => {
  for (const [written, said] of [
    ['Spokane, Washington State', 'Spokane, Washington'], ['Spokane, WASHINGTON  STATE', 'Spokane, Washington'], ['washington state', 'Washington'], ['Washington State.', 'Washington.'],
    ['Harwell, Washington State, U.S.A.', 'Harwell, Washington, U.S.A.'], ['Harwell, Washington State (1900 census)', 'Harwell, Washington (1900 census)'], ['Harwell, Washington State → Tarrow, Ohio; Washington State', 'Harwell, Washington → Tarrow, Ohio; Washington'],
    ['Washington State Cemetery, Harwell', 'Washington State Cemetery, Harwell'], ['Washington Territory', 'Washington Territory'], ['State of Washington', 'State of Washington'], ['Washington City', 'Washington City'], ['Washington, D.C.', 'Washington, D.C.'], ['Washington', 'Washington'],
  ] as const) {
    assert.equal(placeWritten(written), said, written);
    assert.equal(placeWritten(said), said, `${said}: again`);
  }
  assert.equal(placeWritten('Washington', 'US', 'DC'), 'Washington, D.C.');
  assert.equal(placeWritten('Washington', 'US', 'WA'), 'Washington');
  assert.equal(placeWritten('Georgetown', 'US', 'DC'), 'Georgetown');
  assert.equal(searchedAs('alder Washington State 1900'), 'alder Washington 1900');
  assert.equal(searchedAs('washington statesman'), 'washington statesman');
});

test('the wording rule: "Washington State" is "Washington", except at the start of a proper name', () => {
  const changes: [string, string][] = [
    ['He went to Washington State.', 'He went to Washington.'], ['Washington State', 'Washington'], ['in Washington state, by rail', 'in Washington, by rail'], ['Washington State and Oregon', 'Washington and Oregon'],
    ['Washington State’s first mill', 'Washington’s first mill'], ['(Washington State)', '(Washington)'], ['Washington State 1900 census', 'Washington 1900 census'], ['moved to Washington\nState in 1900', 'moved to Washington in 1900'],
    ['## Washington State\nThe mill stood here.', '## Washington\nThe mill stood here.'], ['to Washington State\n\nThe mill', 'to Washington\n\nThe mill'],
    ['Washington State Archives; Washington State', 'Washington State Archives; Washington'],
  ];
  for (const [was, now] of changes) {
    assert.equal(sayWashington(was).text, now, was);
    assert.equal(sayWashington(now).replaced, 0, `${now}: again`);
  }
  for (const stays of ['Washington State Archives', 'the Washington State University', 'Washington State Death Records', 'Washington state Senate', 'Washington State\nArchives', 'Washington State *Archives*', 'State of Washington', 'the Washington Statesman', 'Washington Territory', 'Washington, D.C.', '[the page](files/Washington State fair.pdf)'])
    assert.equal(sayWashington(stays).text, stays);
  assert.deepEqual(sayWashington('Washington State, the Washington State Archives and “a farm in Washington State”'), { text: 'Washington, the Washington State Archives and “a farm in Washington”', replaced: 2, quoted: 1, kept: 1 });
  assert.equal(sayWashington('> In Washington State').quoted, 1);
  assert.equal(sayPlace('WASHINGTON STATE').text, 'Washington');
  assert.equal(sayPlace('Eastern Washington State').text, 'Eastern Washington');
});

test('in JSON: every text and the names of fields; copied texts and addresses stay', () => {
  const value = { place: 'Spokane, Washington State', quote: 'from Washington State', url: 'https://example.org/Washington State', file: 'photos/Washington State fair.jpg', list: ['Washington State', { transcription: 'Washington State', note: 'in Washington state' }], 'Harwell, Washington State': 1 };
  const said = { place: 'Spokane, Washington', quote: 'from Washington State', url: 'https://example.org/Washington State', file: 'photos/Washington State fair.jpg', list: ['Washington', { transcription: 'Washington State', note: 'in Washington' }], 'Harwell, Washington': 1 };
  assert.deepEqual(sayInJson(value), said);
  assert.deepEqual(JSON.parse(sayInJsonText(JSON.stringify(value)).text), said);
  // two fields do not become one
  assert.deepEqual(sayInJson({ 'Washington State': 1, Washington: 2 }), { 'Washington State': 1, Washington: 2 });
  assert.equal(sayInJsonText('{"Washington State":1,"Washington":2}').text, '{"Washington State":1,"Washington":2}');
});

test('the text of a JSON file keeps its spacing and the way its letters are written', () => {
  const raw = '{ "b":1,\n\t"a" : [ "caf\\u00e9 \\"in Washington State\\"\\n", "\\/Washington\\u0020State\\/" ],\r\n  "quote": "Washington State" , "x": {"y": "Washington State Archives"} }\n';
  const said = sayInJsonText(raw);
  assert.equal(said.text, '{ "b":1,\n\t"a" : [ "caf\\u00e9 \\"in Washington\\"\\n", "\\/Washington\\/" ],\r\n  "quote": "Washington State" , "x": {"y": "Washington State Archives"} }\n');
  assert.deepEqual([said.replaced, said.quoted, said.kept], [2, 1, 2]);
  assert.throws(() => sayInJsonText('{"a": "Washington State",}'));
});

test('a flag that is not known is refused, and nothing writes without --apply', () => {
  for (const argv of [[], ['--dry-run'], ['--apply'], ['--local', 'd'], ['--local=d', '--apply']]) assert.equal(sayRefusal(argv, 'database'), null, argv.join(' '));
  for (const argv of [['--help'], ['--aply'], ['--apply=true'], ['--dry-run', '--apply'], ['--local'], ['--local', '--apply'], ['--local='], ['folder']]) assert.notEqual(sayRefusal(argv, 'database'), null, argv.join(' '));
  for (const argv of [['f'], ['f', '--dry-run'], ['--apply', 'f']]) assert.equal(sayRefusal(argv, 'folder'), null, argv.join(' '));
  for (const argv of [[], ['--apply'], ['f', 'g'], ['f', '--local', 'd'], ['f', '-n']]) assert.notEqual(sayRefusal(argv, 'folder'), null, argv.join(' '));
});

test('the files of a workspace: counted, then changed, then nothing left to do; what is made anew and saved pages stay', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-washington-'));
  try {
    const say = '{\n  "place": "Harwell, Washington State",\n  "says": "Washington State Archives"\n}\n';
    const files: Record<string, string> = {
      'research/alder/findings.json': say, 'research/_source-numbers.json': say, 'notes/a.md': 'Washington State and Oregon\n', 'stories/01.json': '{"title":"The mill"}',
      'site/data/people.json': say, 'api-data/copies.json': say, 'archive/index.json': say, 'research/_raw-photos.json': say, 'research/alder/lead-targets.json': say, '.git/x.json': say, 'node_modules/y/z.json': say, 'research/b.txt': 'Washington State',
      'research/broken.json': '{"a": "Washington State"',
    };
    for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), text); }
    const go = (...args: string[]) => { const r = spawnSync(...toolCommand(join(import.meta.dirname, '..', 'say-washington-files.ts'), [dir, ...args]), { encoding: 'utf8' }); return { status: r.status, out: r.stdout }; };
    const now = (): Record<string, string> => Object.fromEntries(Object.keys(files).map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
    const dry = go();
    assert.match(dry.out, /\*\.json +2 of 4 files: "Washington State" becomes "Washington" 2 times/);
    assert.match(dry.out, /\*\.md +1 of 1 files/);
    assert.match(dry.out, /1 files say it and could not be read safely/);
    assert.equal(dry.status, 1);
    assert.ok(!/Harwell|findings|alder/.test(dry.out.replace(dir, '')), 'no text and no name of a file');
    assert.deepEqual(now(), files);
    go('--apply');
    const said = '{\n  "place": "Harwell, Washington",\n  "says": "Washington State Archives"\n}\n';
    assert.deepEqual(now(), { ...files, 'research/alder/findings.json': said, 'research/_source-numbers.json': said, 'notes/a.md': 'Washington and Oregon\n' });
    assert.deepEqual(readdirSync(join(dir, 'research')).sort(), ['_raw-photos.json', '_source-numbers.json', 'alder', 'b.txt', 'broken.json']);
    assert.match(go('--apply').out, /nothing to do/);
    assert.equal(go('--force').status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
