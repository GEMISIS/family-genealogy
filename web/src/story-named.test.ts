import { test } from 'node:test';
import assert from 'node:assert/strict';
import { namedBy } from './story-named.ts';
import { parseStory } from './story-md.ts';

test('names of a document: links anywhere, cards and pictures, each once', () => {
  const md = [
    '# [Gus](person:gus) went to Millbrook',
    'With [Abe](person:abe) and [Gus](person:gus) again.',
    '- beside [Kit](person:kit)',
    '> She said [Ned](person:ned) was late.\n> — [Val](person:val), in a letter',
    '![The mill, with [Tom](person:tom)](picture:mill-1)',
    '![a new one](upload:u1)',
    '::person bea | the eldest',
    '::place mill-museum',
    '::journey crossing',
    '![again](picture:mill-1)',
  ].join('\n\n');
  assert.deepEqual(namedBy(md), { people: ['gus', 'abe', 'kit', 'ned', 'val', 'tom', 'bea'], media: ['mill-1'] });
});

test('a story: its list and cover come first, then its text; a cover still being added is not looked for', () => {
  assert.deepEqual(namedBy({ people: ['ivy', 'sam'], hero: 'cover-1', text: parseStory('[Sam](person:sam) and [Mia](person:mia)\n\n![x](picture:two)') }), { people: ['ivy', 'sam', 'mia'], media: ['cover-1', 'two'] });
  assert.deepEqual(namedBy({ people: [], hero: 'upload:u2' }, { hero: 'picture:three' }), { people: [], media: ['three'] });
});

test('the older blocks: links in words, cards, figures and the people of a timeline', () => {
  const body = [
    { type: 'heading', text: 'With [[hal|Hal]]' },
    { type: 'text', text: '[[gus|Gus]] and [[abe|Abe]].' },
    { type: 'quote', text: 'Home.', source: '[[kit|Kit]]' },
    { type: 'figure', media: 'mill-1', caption: '[[ned|Ned]] at the mill' },
    { type: 'person', id: 'val' },
    { type: 'timeline', items: [{ text: '[[tom|Tom]] born', people: ['bea'] }] },
    { type: 'place', id: 'not-a-person' },
  ];
  assert.deepEqual(namedBy({ body }), { people: ['hal', 'gus', 'abe', 'kit', 'ned', 'val', 'tom', 'bea'], media: ['mill-1'] });
});

test('nothing to name', () => {
  assert.deepEqual(namedBy(null, undefined, '', {}), { people: [], media: [] });
});
