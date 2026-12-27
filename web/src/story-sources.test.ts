/* The numbers a reader sees for the sources of a story, and what their lines say (story-sources.ts); and the older
   blocks a chapter of the read-only build arrives as, whose citations become the same marks (stories-api.ts). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseStory } from './story-md.ts';
import { asSource, citedSources, draftSources, isKey, letterOf, newKey, numbered, onlyGeneral, sameSource, siteOf, webAddress, whereOf } from './story-sources.ts';

test('a source is numbered by where it is cited first, and keeps its number', () => {
  assert.deepEqual(citedSources(parseStory('One.[^40][^7] Two.[^40]\n\n> Said.[^mill-ledger]\n> — Ada [^7]\n\n- x[^3]')), [
    { mark: 40, no: 1, at: [0, 2] }, { mark: 7, no: 2, at: [1, 4] }, { mark: 'mill-ledger', no: 3, at: [3] }, { mark: 3, no: 4, at: [5] },
  ]);
  assert.deepEqual(citedSources(parseStory('Nothing \\[^1] here.')), []);
  assert.deepEqual(numbered([]), []);
});

test('a general source the text cites is in the numbered list only', () => {
  assert.deepEqual(onlyGeneral([5, 7, 5, 'letter', 9], numbered([7, 'letter'])), [5, 9]);
});

test('a key is made from the title, is one the server takes, and is not taken twice', () => {
  assert.equal(newKey('The Mill Ledger, 1900', []), 'the-mill-ledger-1900');
  assert.equal(newKey('The Mill Ledger, 1900', ['the-mill-ledger-1900', 'the-mill-ledger-1900-2']), 'the-mill-ledger-1900-3');
  for (const t of ['1900 census', '…', 'Père Thorne’s letter', 'x'.repeat(300), '- - -', '家族']) assert.ok(isKey(newKey(t, [])), t + ' → ' + newKey(t, []));
  assert.equal(newKey('1900 census', []), 'census');
});

test('what came with a draft is read whatever is missing from it', () => {
  assert.deepEqual(draftSources([{ ref: 'a', title: ' A ', url: '', citation: 'p. 3' }, { title: 'Told by Kit' }, { ref: 'a', title: 'again' }, { ref: 'Bad key', title: 'B' }, { ref: 'c' }, null, 'x']), [
    { ref: 'a', title: 'A', citation: 'p. 3' }, { ref: 'told-by-kit', title: 'Told by Kit' }, { ref: 'b', title: 'B' },
  ]);
  assert.deepEqual(draftSources(undefined), []);
});

test('two are one source as the server decides it', () => {
  const s = (title: string, url?: string, citation?: string) => asSource({ ref: 'x', title, url, citation });
  assert.ok(sameSource(s('A', 'https://example.org/a/#top'), s('B', 'https://example.org/a')));
  assert.ok(!sameSource(s('A', 'https://example.org/a'), s('A', 'https://example.org/b')));
  assert.ok(sameSource(s('Mill  Ledger', '', 'Page 3'), s('mill ledger', '', 'page 3')));
  assert.ok(!sameSource(s('Mill ledger'), s('Mill ledger')));
});

test('the line that says where it is from', () => {
  assert.equal(whereOf({ n: 1, title: 'x', kind: 'census', heldBy: 'County archive', reference: 'roll 12', url: 'https://www.example.org/a?b' }), 'Census · County archive · roll 12 · example.org');
  assert.equal(whereOf({ n: 1, title: 'x', kind: 'other' }), '');
  assert.equal(siteOf('javascript:alert(1)'), '');
  assert.equal(webAddress(' www.example.org/a '), 'https://www.example.org/a');
  assert.equal(webAddress('page 12'), '');
  assert.deepEqual([0, 1, 25, 26, 27].map(letterOf), ['a', 'b', 'z', 'aa', 'ab']);
});
