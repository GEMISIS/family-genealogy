/** Text made to be slow to read: every parser of a story reads the longest text it takes in time that grows with its length alone. */
import { describe, expect, it } from 'vitest';
import { validateStoryBlocks } from '../src/core/blocks';
import { NARRATIVE_MAX, deriveParagraphs, mergeNarrative } from '../src/core/narrative';
import { plainWords } from '../src/core/shares';
import { LIFE_STORY, STORY_MD_MAX, blocksToStoryMd, documentDiff, numberKeys, storyMdText, validateStoryMd } from '../src/core/story-md';

const ctx = { hasPerson: () => true, hasMedia: () => true, hasVisit: () => true, hasSource: () => true, hasRef: () => true };
/** Far above what any of them needs, and far below what each took when it read the rest of the text again for every opening. */
const LIMIT_MS = 1500;
const OPENINGS = ['[^', '[^a', '[^1', '[^a[', '![', '![a ', '[[', '[[a|', '[a](', '*a', '*a ', 'a**b*c', '<b ', '> ', ' ', '\t', '\n', ' \n'];
const texts = (max: number): [string, string][] => OPENINGS.flatMap((u): [string, string][] => {
  const half = u.repeat(Math.floor((max - 1) / 2 / u.length));
  return [[`${JSON.stringify(u)} over and over`, u.repeat(Math.floor(max / u.length))], [`${JSON.stringify(u)} between words`, `a${u.repeat(Math.floor((max - 2) / u.length))}a`], [`${JSON.stringify(u)} and back`, `${half}a${[...half].reverse().join('')}`]];
});
/** The slowest of the texts, by name, when it is too slow. */
function slowest(max: number, read: (s: string) => unknown): string[] {
  return texts(max).flatMap(([what, s]) => {
    const from = performance.now();
    try {
      read(s);
    } catch {
      // refused is an answer too
    }
    const ms = performance.now() - from;
    return ms > LIMIT_MS ? [`${what}: ${Math.round(ms)} ms`] : [];
  });
}

describe('a text made to be slow', () => {
  it.each<[string, number, (s: string) => unknown]>([
    ['checking a story', STORY_MD_MAX, (s) => validateStoryMd(s, ctx)],
    ['checking one sent at twice its length', STORY_MD_MAX * 2, (s) => validateStoryMd(s, ctx)],
    ['checking a life story', NARRATIVE_MAX, (s) => validateStoryMd(s, ctx, LIFE_STORY)],
    ['the words of a story', STORY_MD_MAX, storyMdText],
    ['numbering its sources', STORY_MD_MAX, (s) => numberKeys(s, new Map([['a', 1]]))],
    ['comparing two versions', STORY_MD_MAX, (s) => documentDiff(s, `${s}b`)],
    ['the paragraphs of a life story', NARRATIVE_MAX, deriveParagraphs],
    ['putting one back together', NARRATIVE_MAX, (s) => mergeNarrative(s, 'b', [s])],
    ['the older blocks', 6000, (s) => blocksToStoryMd(validateStoryBlocks(Array.from({ length: 30 }, () => ({ type: 'text', text: s })), ctx))],
    ['the words of a share', NARRATIVE_MAX, plainWords],
  ])('%s', (_what, max, read) => {
    expect(slowest(max, read)).toEqual([]);
  }, 120_000);

  it('a mark that is no mark is still refused, and one after an open bracket is still a mark', () => {
    expect(() => validateStoryMd('They sold the mill.[^The deed, book 4]', ctx)).toThrow(/is not a source mark/);
    expect(() => validateStoryMd(`They sold the mill.[^${'a'.repeat(200)}]`, ctx)).toThrow(/is not a source mark/);
    expect(validateStoryMd('They sold [^ the mill.[^12]', ctx).refs.sources).toEqual([12]);
    expect(() => validateStoryMd('Here ![the mill](picture:p1) stands', ctx)).toThrow(/a line of its own/);
    expect(validateStoryMd('Here \\![the mill](https://example.org/a) stands', ctx).markdown).toContain('mill');
  });

  it('looks inside one another are all kept', () => {
    expect(deriveParagraphs('*a **b *c* d** e* f')).toEqual(['<i>a <b>b c d</b> e</i> f']);
  });
});
