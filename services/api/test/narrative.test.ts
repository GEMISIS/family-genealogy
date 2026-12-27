/**
 * The life story as markdown (core/narrative.ts): composing it from the record's summary line and
 * paragraphs, deriving those back, validating, merging a change made through the old form.
 */
import { describe, expect, it } from 'vitest';
import { NARRATIVE_MAX, composeNarrative, deriveParagraphs, deriveSummary, measureChange, mergeNarrative } from '../src/core/narrative';
import { LIFE_STORY, tidyDocument, validateStoryMd } from '../src/core/story-md';

/** A record with nothing in it to point at. */
const NOTHING = { hasPerson: () => false, hasMedia: () => false, hasVisit: () => false, hasJourney: () => false, hasSource: () => false };

/**
 * [what it is, the summary, the paragraphs, the markdown]. Each shape is in the form the record
 * keeps (`&amp;`, `&lt;`, `<b>`, `<i>`), so deriving from the markdown gives exactly it back.
 */
const SHAPES: [string, string | null, string[], string][] = [
  ['nothing', null, [], ''],
  ['a summary alone', 'A beekeeper.', [], '# A beekeeper.'],
  ['a paragraph alone', null, ['Kit likes maps.'], 'Kit likes maps.'],
  ['both', 'A beekeeper.', ['Gus kept <b>bees</b>.', 'Then <i>hives</i>.'], '# A beekeeper.\n\nGus kept **bees**.\n\nThen *hives*.'],
  ['bold and italic together', null, ['<b><i>Both</i></b> at once.'], '***Both*** at once.'],
  ['italic inside bold', null, ['<b>one <i>two</i> three</b>'], '**one *two* three**'],
  ['bold inside italic', null, ['<i>one <b>two</b> three</i>'], '*one **two** three*'],
  ['italic going on after bold ends', null, ['<i><b>x</b>y</i>'], '***x**y*'],
  ['bold going on after italic ends', null, ['<b><i>x</i>y</b>'], '***x*y**'],
  ['a style inside a word', null, ['un<b>believ</b>able'], 'un**believ**able'],
  ['a style around punctuation', null, ['a<b>(b)</b>c'], 'a**(b)**c'],
  ['a style over a line break', null, ['<b>one\ntwo</b>'], '**one\ntwo**'],
  ['asterisks', 'Born * about 1900', ['5 * 3 * 2, and **not bold**.'], '# Born \\* about 1900\n\n5 \\* 3 \\* 2, and \\*\\*not bold\\*\\*.'],
  ['underscores', 'a_b_c', ['__init__ and _this_'], '# a_b_c\n\n__init__ and _this_'],
  ['a hash at the start', '#1 beekeeper', ['# not a heading'], '# #1 beekeeper\n\n\\# not a heading'],
  ['two hashes at the start', null, ['## not a heading either'], '\\## not a heading either'],
  ['a hash at the end of the summary', 'Lived at flat #', [], '# Lived at flat \\#'],
  ['a greater-than sign', 'Over > under', ['&gt; not a quote'], '# Over > under\n\n\\> not a quote'],
  ['a dash at the start', null, ['- not a list'], '\\- not a list'],
  ['a number at the start', null, ['1872. A year, not a list.'], '1872\\. A year, not a list.'],
  ['a rule-like line', null, ['---'], '\\---'],
  ['markers on a later line', null, ['First line\n- second\n3. third\n# fourth'], 'First line\n\\- second\n3\\. third\n\\# fourth'],
  ['square brackets', '[sic] Sedge', ['See [1] and [the register](p. 4).'], '# \\[sic\\] Sedge\n\nSee \\[1\\] and \\[the register\\](p. 4).'],
  ['a link-like text', null, ['[here](http://example.org)'], '\\[here\\](http://example.org)'],
  ['angle brackets', 'a <b> tag as words', ['1 &lt; 2 &gt; 0, &lt;script&gt;'], '# a <b> tag as words\n\n1 < 2 > 0, <script>'],
  ['ampersands', 'Sedge & Sons &amp; co', ['Sedge &amp; Sons; &amp;amp; written out.'], '# Sedge & Sons &amp; co\n\nSedge & Sons; &amp; written out.'],
  ['quotes', 'Called "Gus"', ['She said "no" and \'yes\' and “maybe”.'], '# Called "Gus"\n\nShe said "no" and \'yes\' and “maybe”.'],
  ['backslashes', 'C:\\bees', ['a \\* b \\', '\\\\server'], '# C:\\\\bees\n\na \\\\\\* b \\\\\n\n\\\\\\\\server'],
  ['backticks and pipes', null, ['`code` | a | b |'], '`code` | a | b |'],
  ['characters beyond the first plane', 'Bees 🐝', ['<b>🐝</b>🐝'], '# Bees 🐝\n\n**🐝**🐝'],
  ['accents', 'Zoë née Thørne', ['Café in Łódź.'], '# Zoë née Thørne\n\nCafé in Łódź.'],
  ['what looks like a mark, a card or a picture', 'Sedge[^1]', ['Sold.[^12] [^deed]', '::person gus', '![a](picture:m-gus)'], '# Sedge\\[^1\\]\n\nSold.\\[^12\\] \\[^deed\\]\n\n\\::person gus\n\n!\\[a\\](picture:m-gus)'],
  ['a no-break space', null, ['10\u00a0km'], '10\u00a0km'],
];

/** Old values that are not in that form: what they read back as. */
const OTHERS: [string, string | null, string[], string | null, string[]][] = [
  ['strong and em', null, ['<strong>a</strong> <em>b</em>'], null, ['<b>a</b> <i>b</i>']],
  ['a bare ampersand and bare angles', null, ['A & B > C'], null, ['A &amp; B &gt; C']],
  ['named and numbered entities', null, ['&quot;Caf&eacute;&quot;&nbsp;&#8212;&#x2019; &nothing;'], null, ['"Café"\u00a0—’ &amp;nothing;']],
  ['spaces inside a tag', null, ['a<b> b </b>c'], null, ['a <b>b</b> c']],
  ['an unclosed tag', null, ['<b>rest of it'], null, ['<b>rest of it</b>']],
  ['a closing tag alone', null, ['it</i> is'], null, ['it is']],
  ['an empty tag', null, ['a<b></b>b'], null, ['ab']],
  // asterisks cannot say styles that cross: an italic is given up, never a letter
  ['tags that cross', null, ['<b>x<i>y</b>z</i>'], null, ['<b>xy</b><i>z</i>']],
  ['italic alone going on after bold', null, ['<b><i>x</i></b><i>y</i>'], null, ['<i><b>x</b>y</i>']],
  ['a space between two words of one style', null, ['<b>a</b> <b>b</b>'], null, ['<b>a b</b>']],
  ['two neighbours of one style', null, ['<b>a</b><b>b</b>'], null, ['<b>ab</b>']],
  ['a blank line inside a paragraph', null, ['one\n\ntwo'], null, ['one\ntwo']],
  ['space around', '  Padded  ', ['  padded  \r\n  too  ', '', '   '], 'Padded', ['padded\ntoo']],
  ['a summary of two lines', 'one\ntwo', [], 'one two', []],
  ['a br', null, ['a<br>b<br/>c'], null, ['a\nb\nc']],
];

describe('composing the life story and deriving its old form', () => {
  it.each(SHAPES)('%s', (_name, summary, paragraphs, markdown) => {
    const md = composeNarrative(summary, paragraphs);
    expect(md).toBe(markdown);
    expect(deriveSummary(md)).toBe(summary);
    expect(deriveParagraphs(md)).toEqual(paragraphs);
    // what is composed is stored as it is
    expect(tidyDocument(md, LIFE_STORY)).toBe(md);
    // (words that look like a mark, a card or a picture stay words)
    expect(validateStoryMd(md, NOTHING, LIFE_STORY).markdown).toBe(md);
  });

  it.each(OTHERS)('%s', (_name, summary, paragraphs, wantSummary, wantParagraphs) => {
    const md = composeNarrative(summary, paragraphs);
    expect(deriveSummary(md)).toBe(wantSummary);
    expect(deriveParagraphs(md)).toEqual(wantParagraphs);
    expect(composeNarrative(deriveSummary(md), deriveParagraphs(md))).toBe(md);
  });

  it('keeps every word of any text, and settles after one round', () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const pieces = ['a', 'b', ' ', ' ', '\n', '\n\n', '*', '**', '_', '#', '# ', '- ', '1. ', '> ', '>', '[', ']', '(', ')', '\\', '"', '.', 'http://x.y', '🐝'];
    const tags = ['<b>', '</b>', '<i>', '</i>'];
    const text = (from: string[]) => Array.from({ length: next(14) }, () => from[next(from.length)]).join('');
    const words = (s: string) => s.replace(/\s+/g, '');
    for (let n = 0; n < 4000; n++) {
      const plain = text(pieces);
      // plain words come back as they were, whatever they look like
      const md = composeNarrative(plain, [plain]);
      const back = deriveParagraphs(md).join('');
      expect(words(back.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')), JSON.stringify(plain)).toBe(words(plain));
      expect(words(deriveSummary(md) ?? ''), JSON.stringify(plain)).toBe(words(plain));
      // with tags anywhere: the same words, and no further change the second time
      const styled = text([...pieces, ...tags]);
      const once = composeNarrative(null, [styled]);
      const derived = deriveParagraphs(once);
      expect(words(derived.join('').replace(/<\/?[bi]>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')), JSON.stringify(styled)).toBe(words(styled.replace(/<\/?[bi]>/g, '')));
      expect(deriveParagraphs(composeNarrative(null, derived)), JSON.stringify(styled)).toEqual(derived);
    }
  });
});

describe('what the editor writes, read as the old form', () => {
  const md = [
    '# A *keeper* of bees',
    '',
    'Born in [Leeds](https://example.org/leeds_(city)), she **kept** bees.',
    'Still does.\\',
    'Always.',
    '## Later *years*',
    '- hives',
    '- **honey**',
    '  and wax',
    '',
    '1. first',
    '1. second',
    '',
    '> Said she,',
    '> "never".',
    '>',
    '> “Twice”',
    '',
    '# A second large line',
  ].join('\n');

  it('the first large line is the summary; every other block is a paragraph', () => {
    expect(deriveSummary(md)).toBe('A keeper of bees');
    expect(deriveParagraphs(md)).toEqual([
      'Born in Leeds (https://example.org/leeds_(city)), she <b>kept</b> bees.\nStill does.\nAlways.',
      '<b>Later <i>years</i></b>',
      '• hives',
      '• <b>honey</b>\nand wax',
      '1. first',
      '2. second',
      '“Said she,\n"never".”',
      '“Twice”',
      '<b>A second large line</b>',
    ]);
  });

  it.each([
    ['only http and https are links', '[a](javascript:alert(1)) [b](mailto:someone) [c](/x)', ['[a](javascript:alert(1)) [b](mailto:someone) [c](/x)']],
    ['an address as its own words is said once', '[https://example.org](https://example.org)', ['https://example.org']],
    ['a link inside bold', '**see [this](http://a.b) now**', ['<b>see this (http://a.b) now</b>']],
    ['there is no raw HTML', '<img src=x onerror=1> <b>x</b>', ['&lt;img src=x onerror=1&gt; &lt;b&gt;x&lt;/b&gt;']],
    ['escapes of any punctuation', 'a\\_b \\# \\. \\! \\q', ['a_b # . ! \\q']],
    ['a lone asterisk is a character', '2 * 3 and a*', ['2 * 3 and a*']],
    ['a number does not break a paragraph unless it is 1', 'in the year\n1872. He left.', ['in the year\n1872. He left.']],
    ['a list that starts further on keeps its numbers', '3. three\n4. four', ['3. three', '4. four']],
    ['source marks go, and leave nothing behind', 'Sold it.[^12][^deed] He left [^3]. **Gone[^4]** \\[^5] *[^6]*', ['Sold it. He left. <b>Gone</b> [^5]']],
    ['pictures and cards say nothing', 'One\n![The *hive*](picture:m-gus)\n![](upload:u1)\n\n::person gus | a note\n::journey ned-west\ntwo', ['One', 'two']],
    ['a link to a person is its words', 'With [Ned *Alder*](person:ned) and [a page](https://example.org).', ['With Ned <i>Alder</i> and a page (https://example.org).']],
    ['who said a quote follows it', '> Never.[^2]\n> — Ada Rowan, 1901 [^3]\n\n> One line\n\n> — alone', ['“Never.” — Ada Rowan, 1901', '“One line”', '“— alone”']],
    ['empty blocks say nothing', '# \n\n-\n\n>\n\n## ', []],
  ])('%s', (_name, text, paragraphs) => {
    expect(deriveParagraphs(text)).toEqual(paragraphs);
  });

  it('a change through the old form keeps the blocks it does not touch', () => {
    const paragraphs = deriveParagraphs(md);
    // nothing changed: nothing but the spacing of dropped blocks may differ
    expect(mergeNarrative(md, 'A keeper of bees', paragraphs)).toBe(md);
    const edited = [...paragraphs];
    edited[0] = 'Born in York.';
    expect(mergeNarrative(md, 'A keeper of bees', edited)).toBe(md.replace(/Born in .*\nStill does\.\\\nAlways\./, 'Born in York.\n'));
    expect(mergeNarrative(md, 'Bees', paragraphs)).toBe(md.replace('# A *keeper* of bees', '# Bees'));
    // the summary goes: the other large line does not take its place
    const without = mergeNarrative(md, null, paragraphs);
    expect(deriveSummary(without)).toBeNull();
    expect(deriveParagraphs(without)).toEqual(paragraphs);
    expect(mergeNarrative('## Kept\n\n*as written*', 'New line', ['<b>Kept</b>', '<i>as written</i>', 'Added.'])).toBe('# New line\n\n## Kept\n\n*as written*\n\nAdded.');
    expect(mergeNarrative('before\n\n# Large\n\nafter', 'Large', ['before', 'after!'])).toBe('before\n\n# Large\n\nafter!');
    expect(mergeNarrative('', null, [])).toBe('');
  });

  it('keeps the pictures, the cards and the marks a change through the old form cannot see', () => {
    const text = '![A hive](picture:m-gus)\n\n# Keeper.[^1]\n\nBorn here.[^2]\n\n::person ned | his son\n\nHe left.[^3]\n![Late](picture:m-2)\n\nHe died.';
    expect(deriveSummary(text)).toBe('Keeper.');
    expect(deriveParagraphs(text)).toEqual(['Born here.', 'He left.', 'He died.']);
    expect(mergeNarrative(text, 'Keeper.', ['Born here.', 'He left.', 'He died.'])).toBe(text);
    expect(mergeNarrative(text, 'Keeper.', ['Born here.', 'He went away.', 'He died.'])).toBe(text.replace('He left.[^3]\n', 'He went away.[^3]\n\n'));
    expect(mergeNarrative(text, 'A keeper.', ['Born here.', 'He died.'])).toBe(text.replace('Keeper.', 'A keeper.').replace('He left.[^3]\n', ''));
    expect(deriveParagraphs(mergeNarrative(text, null, []))).toEqual([]);
  });

  it('is validated: its length, no control characters, line endings and trailing spaces', () => {
    const tidy = (v: unknown) => tidyDocument(v, LIFE_STORY);
    expect(tidy('a  \r\nb\t\r\rc \u2028d')).toBe('a\nb\n\nc\nd');
    expect(tidy('  # not rewritten\n\n\n\n<b>&amp;')).toBe('  # not rewritten\n\n\n\n<b>&amp;');
    for (const empty of ['', ' \n\n ']) expect(tidy(empty)).toBe('');
    for (const bad of ['a\u0000', 'a\u001bb', 'a\u202eb', 7, ['a'], null]) expect(() => tidy(bad), JSON.stringify(bad)).toThrow('The life story');
    expect(tidy('x'.repeat(NARRATIVE_MAX))).toHaveLength(NARRATIVE_MAX);
    expect(() => tidy('x'.repeat(NARRATIVE_MAX + 1))).toThrow('A life story is at most 20000 characters');
  });

  it('measures what a change adds and takes away', () => {
    expect(measureChange(null, 'abc')).toEqual({ added: 3, removed: 0 });
    expect(measureChange('abc', null)).toEqual({ added: 0, removed: 3 });
    expect(measureChange('one two three', 'one 2 three')).toEqual({ added: 1, removed: 3 });
    expect(measureChange('a b c d', 'a x c y')).toEqual({ added: 2, removed: 2 });
  });
});
