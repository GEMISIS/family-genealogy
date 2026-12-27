/* The story document read, written, kept and drawn (story-md.ts), against the server's own reading of it
   (services/api/src/core/story-md.ts), which decides what is stored. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonical, parse, serialise } from './md.ts';
import { canonicalStory, marksOf, parseStory, personOf, renderStory, rewriteStory, serialiseStory, storyRefs } from './story-md.ts';
import type { StoryBlock, StoryDoc, StoryHooks } from './story-md.ts';

/* the server's module is written for its own bundler: loaded by address, so that it is not type-checked as one of these */
const { parseStoryMd, storyMdRefs, storyMdText } = await import(new URL('../../services/api/src/core/story-md.ts', import.meta.url).href) as {
  parseStoryMd(md: string): { kind: string }[];
  storyMdRefs(md: string): { people: string[]; media: string[]; visits: string[]; journeys: string[]; sources: number[]; words: number };
  storyMdText(md: string): string;
};

const EVERYTHING = [
  '# A swarm, and the week after it',
  '## The night of the swarm',
  'When the **hives** emptied, [Gus](person:gus) *ran*.[^1] The [society](https://example.org/bees) wrote of it.[^2]',
  '- one hive\n- another',
  '1. first\n2. second',
  '> Ned, head; Ada, wife\n> — Census return, 1950 [^2]',
  '![Gus with his [hives](person:gus)](picture:m-gus)',
  '::person ned | He kept the ledger',
  '::place v1 | Where it ended',
  '::journey alder-crossing',
  'They came home by dusk.[^5]',
].join('\n\n');

/* the server's kinds in this module's words */
const KIND: Record<string, StoryBlock['type']> = { big: 'big', heading: 'h', paragraph: 'p', list: 'ul', numbered: 'ol', quote: 'quote', picture: 'picture', card: 'card' };
const same = (md: string): void => {
  const doc = parseStory(md), theirs = parseStoryMd(md);
  assert.deepEqual(doc.map((b) => b.type), theirs.map((b) => KIND[b.kind]), md);
  const mine = storyRefs(doc), refs = storyMdRefs(md);
  assert.deepEqual([mine.people, mine.media, mine.visits, mine.journeys, mine.sources, mine.words], [refs.people, refs.media, refs.visits, refs.journeys, refs.sources, refs.words], md);
};
const DOCS = [
  EVERYTHING, 'One line.', '', '\n\nSpace round it.\n\n',
  'Before.\n![](picture:a)\nafter.\n::person b\n::person c | note\nEnd.',
  '> One line only — said nobody', '> — one line', '> a\n> b\n> — c', '> a\n>\n> b\n>\n> — c, *d* [^3]', '> a\n\n> b\n> — c',
  '- a\n\n- b\n- c [^4]', '3. c\n4. d', 'Text\n- item\nmore of it\n\nNext', 'A \\[^1] that is words, \\*not\\* bold, \\:: not a card.',
  '**He ran.[^1]** Then *walked [^2] home*.', '[He[^1] came](person:gus) with [her](https://example.org/a_(b)).', 'x[^1][^2]', '[^7] first', '*a [^1]*',
  '![A \\] bracket, *leaning*[^9]](picture:p.1-x)', '   ::journey j-1 |  spaced  ', 'Line one\nline two',
];

test('every document reads as the server reads it', () => { DOCS.forEach(same); });

test('the parts of each block are found', () => {
  const doc = parseStory(EVERYTHING);
  assert.deepEqual(doc[2], { type: 'p', runs: [{ text: 'When the ' }, { text: 'hives', b: true }, { text: ' emptied, ' }, { text: 'Gus', href: 'person:gus' }, { text: ' ' }, { text: 'ran', i: true }, { text: '.' }, { text: '', note: 1 }, { text: ' The ' }, { text: 'society', href: 'https://example.org/bees' }, { text: ' wrote of it.' }, { text: '', note: 2 }] });
  assert.deepEqual(doc[5], { type: 'quote', paras: [[{ text: 'Ned, head; Ada, wife' }]], by: [{ text: 'Census return, 1950 ' }, { text: '', note: 2 }] });
  assert.deepEqual(doc[6], { type: 'picture', ref: 'picture:m-gus', caption: [{ text: 'Gus with his ' }, { text: 'hives', href: 'person:gus' }] });
  assert.deepEqual(doc[7], { type: 'card', card: 'person', id: 'ned', note: 'He kept the ledger' });
  assert.deepEqual(doc[9], { type: 'card', card: 'journey', id: 'alder-crossing' });
});

test('a quote of one line has no attribution; one of several paragraphs is one quote', () => {
  assert.deepEqual(parseStory('> — nobody'), [{ type: 'quote', paras: [[{ text: '— nobody' }]] }]);
  assert.deepEqual(parseStory('> a\n>\n> b\n> — c'), [{ type: 'quote', paras: [[{ text: 'a' }], [{ text: 'b' }]], by: [{ text: 'c' }] }]);
  assert.equal(parseStory('> a\n\n> b').length, 2);
});

test('a picture inside a line of text is not a picture, and an escaped mark is words', () => {
  assert.deepEqual(parseStory('See ![a](picture:b) here').map((b) => b.type), ['p']);
  assert.deepEqual(parseStory('\\[^1]'), [{ type: 'p', runs: [{ text: '[^1]' }] }]);
});

test('written anew, a document says the same, and writing it again changes nothing', () => {
  /* (a mark in the middle of a link makes two links of it, and the space between them is in neither) */
  for (const md of DOCS.filter((x) => !x.includes('[He[^1]'))) {
    const out = canonicalStory(md);
    assert.deepEqual(parseStory(out).map((b) => JSON.stringify(b).replace(/\\n/g, ' ')), parseStory(md).map((b) => JSON.stringify(b).replace(/\\n/g, ' ')), md);
    assert.equal(canonicalStory(out), out, md);
    same(out);
  }
  assert.equal(canonicalStory(EVERYTHING), EVERYTHING);
});

test('words that look like marks stay words', () => {
  for (const text of ['::person gus', '![a](picture:b)', '[^12]', '- not a list', '# no', '> no', '1. no', '*a*', '[a](person:b)', '— a dash first']) {
    const md = serialiseStory([{ type: 'p', runs: [{ text }] }]);
    assert.deepEqual(parseStory(md), [{ type: 'p', runs: [{ text }] }], md);
    assert.equal(storyMdText(md), text);
  }
});

test('nothing changed gives the very same document back', () => { for (const md of DOCS) assert.equal(rewriteStory(parseStory(md), md), md); });

test('one change touches one block, and every other stays byte for byte', () => {
  const was = 'First  with   spaces.\n\n\n*  not a list\n![Cap](picture:a)\n::person b |  two  spaces\n\n>  a quote\n> — by  me\n\n- x\n\n- y';
  const doc = parseStory(was);
  const at = doc.findIndex((b) => b.type === 'card');
  const next = doc.map((b, i): StoryBlock => (i === at ? { type: 'card', card: 'person', id: 'b', note: 'new' } : b));
  assert.equal(rewriteStory(next, was), was.replace('::person b |  two  spaces\n\n', '::person b | new\n\n').replace('![Cap](picture:a)\n::', '![Cap](picture:a)\n\n::'));
  /* taken out, put in, moved */
  assert.equal(rewriteStory(doc.filter((_b, i) => i !== at), was), was.replace('::person b |  two  spaces\n\n', '\n'));
  const more: StoryDoc = [...doc.slice(0, 1), { type: 'picture', ref: 'upload:u1', caption: [] }, ...doc.slice(1)];
  assert.equal(rewriteStory(more, was), was.replace('spaces.\n\n\n', 'spaces.\n\n![](upload:u1)\n\n'));
  assert.deepEqual(parseStory(rewriteStory(doc.slice().reverse(), was)), doc.slice().reverse());
});

test('empty blocks go, a name with no quote is words, and lists side by side are one', () => {
  assert.equal(serialiseStory([{ type: 'p', runs: [] }, { type: 'quote', paras: [[]], by: [{ text: 'Ada' }] }, { type: 'ul', items: [[{ text: 'a' }]] }, { type: 'ul', items: [[], [{ text: 'b' }]] }]), 'Ada\n\n- a\n- b');
});

const HOOKS: StoryHooks = {
  person: (id) => (id === 'ghost' ? '' : '#p-' + id), sources: (marks) => '<sup>' + marks.join(',') + '</sup>',
  picture: (ref, caption, words) => '<img alt="' + words + '" data-ref="' + ref + '">' + caption, card: (k, id, note) => '<i>' + [k, id, note].join('/') + '</i>',
  row: (k, html) => '<div class="' + k + '">' + html.join('') + '</div>', first: () => 'first',
};
test('it is drawn with everything escaped', () => {
  assert.equal(renderStory(parseStory('A <b>[x](person:gus)</b>[^1] & [y](person:ghost)\n\nTwo'), HOOKS), '<p class="first">A &lt;b&gt;<a href="#p-gus">x</a>&lt;/b&gt;<sup>1</sup> &amp; y</p><p>Two</p>');
  assert.equal(renderStory(parseStory('> a\n>\n> b\n> — *c*'), HOOKS), '<figure class="sto-quote"><blockquote><p>a</p><p>b</p></blockquote><figcaption><em>c</em></figcaption></figure>');
  assert.equal(renderStory(parseStory('::person a\n::person b | n\n::place v\n![x *y*](picture:p)'), HOOKS), '<div class="person"><i>person/a/</i><i>person/b/n</i></div><i>place/v/</i><div class="picture"><img alt="x y" data-ref="picture:p">x <em>y</em></div>');
  assert.equal(renderStory([{ type: 'p', runs: [{ text: 'x', href: 'javascript:alert(1)' }] }], HOOKS), '<p class="first">x</p>');
  assert.equal(personOf('person:"><script>'), '');
});

test('a source that comes with a draft is marked by its key, and round trips are exact', () => {
  assert.deepEqual(parseStory('He kept it.[^mill-ledger] So[^2].'), [{ type: 'p', runs: [{ text: 'He kept it.' }, { text: '', key: 'mill-ledger' }, { text: ' So' }, { text: '', note: 2 }, { text: '.' }] }]);
  for (const md of ['A[^a]', '**Bold.[^k2]** and *so [^b-c] on*', '> q[^x]\n> — by[^1][^y]', '![c[^cap]](picture:p)', '- a[^k]\n- b[^k]', 'x[^' + 'a'.repeat(32) + ']']) {
    assert.equal(rewriteStory(parseStory(md), md), md);
    assert.deepEqual(marksOf(parseStory(canonicalStory(md))), marksOf(parseStory(md)), md);
    assert.ok(marksOf(parseStory(md)).length, md);
  }
  /* what is not a key is words, and words that look like one stay words */
  for (const text of ['[^Key]', '[^-a]', '[^1a]', '[^' + 'a'.repeat(33) + ']', '[^a b]', '[^]']) assert.deepEqual(marksOf(parseStory('x' + text)), [], text);
  const words = serialiseStory([{ type: 'p', runs: [{ text: 'see [^key]' }] }]);
  assert.deepEqual(parseStory(words), [{ type: 'p', runs: [{ text: 'see [^key]' }] }]);
  /* a changed mark is a changed block, and only that one */
  assert.equal(rewriteStory(parseStory('One[^b]\n\ntwo  spaces'), 'One[^a]\n\ntwo  spaces'), 'One[^b]\n\ntwo  spaces');
});

test('marks are drawn in the order they are counted, together where they stand together, against their word', () => {
  const seen: unknown[] = [], md = 'a [^1][^b], c [^2] d [^1]\n\n> q[^k]\n> — who [^3]\n\n![cap[^4]](picture:p)\n![x[^5]](picture:q)\n\n1. one[^6]';
  const html = renderStory(parseStory(md), { ...HOOKS, sources: (m) => { seen.push(...m); return '{' + m.join(',') + '}'; } });
  assert.deepEqual(seen, marksOf(parseStory(md)));
  assert.ok(html.includes('>a{1,b}, c{2} d{1}</p>'), html);
  assert.ok(html.includes('who{3}'));
  assert.ok(renderStory(parseStory('a[^1] [^2]b'), HOOKS).includes('a<sup>1,2</sup>b'));
  assert.ok(renderStory(parseStory('a [^1]b'), HOOKS).includes('a <sup>1</sup>b'), 'two words are not run together');
});

test('a life story still knows nothing of these: its marks are words there', () => {
  const md = 'One [Gus](person:gus)[^1]\n\n::person gus\n\n![a](picture:b)';
  assert.deepEqual(parse(md).map((b) => b.type), ['p', 'p', 'p']);
  assert.equal(serialise(parse('Said.[^1]')), 'Said.\\[^1\\]');
  assert.equal(canonical('[Gus](person:gus)'), '\\[Gus\\](person:gus)');
});
