/* text made to be slow to read: the site's readers of a story take the longest one in time that grows with its length alone */
import test from 'node:test';
import assert from 'node:assert/strict';
import { canonical, NARRATIVE_MAX } from './md.ts';
import { parseStory, renderStory, serialiseStory, STORY_MAX } from './story-md.ts';

const LIMIT_MS = 600;
const hooks = { person: () => '#', sources: () => '', picture: () => '', card: () => '' };
const readers: [string, number, (s: string) => unknown][] = [
  ['a story', STORY_MAX, (s) => { const doc = parseStory(s); renderStory(doc, hooks); return serialiseStory(doc); }],
  ['a life story of the research', NARRATIVE_MAX, canonical],
];
for (const [what, max, read] of readers) {
  test('a text made to be slow: ' + what, () => {
    for (const u of ['[^', '[^a', '![', '[[', '[a](', '*a', '*a ', 'a**b*c', ' ', '\n', ' \n']) {
      const half = u.repeat(Math.floor((max - 1) / 2 / u.length));
      for (const s of [u.repeat(Math.floor(max / u.length)), 'a' + u.repeat(Math.floor((max - 2) / u.length)) + 'a', half + 'a' + [...half].reverse().join('')]) {
        const from = performance.now();
        read(s);
        const ms = performance.now() - from;
        assert.ok(ms < LIMIT_MS, JSON.stringify(u) + ' took ' + Math.round(ms) + ' ms');
      }
    }
  });
}
