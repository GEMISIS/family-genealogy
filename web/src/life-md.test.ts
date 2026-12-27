/* A person's life story: how it is drawn, and what a change to it is sent with (life-md.ts). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lifeStoryChange, lifeStoryTrouble, narrativeBlock, narrativeOf, newPictures, newlyCited, renderLife, sameStory } from './life-md.ts';
import { compose, parse, renderDoc } from './md.ts';
import { parseStory, wordsOf } from './story-md.ts';
import type { StoryHooks } from './story-md.ts';

const life = (md: string, h?: StoryHooks): string => renderLife(parseStory(md), h);
const hooks: StoryHooks = {
  person: (id) => '#p-' + id, sources: (m) => '<sup>' + m.join(',') + '</sup>', picture: (ref, caption) => '<img alt="' + ref + '">' + caption, card: (kind, id, note) => '<i>' + kind + ':' + id + ':' + note + '</i>',
};

test('narrativeOf tells none from not said', () => {
  assert.equal(narrativeOf({}), undefined); assert.equal(narrativeOf({ narrative: null }), null); assert.equal(narrativeOf({ narrative: 'x' }), 'x');
});
test('a page without the field is drawn as it was', () => { assert.equal(narrativeBlock({}, 'TODAY'), 'TODAY'); });
test('a page with it has one block, and its sources right after it', () => {
  assert.match(narrativeBlock({ narrative: '# S\n\nText.' }, 'TODAY'), /^<div class="p-story" data-fact="narrative" data-v="\w+"><p class="p-summary">S<\/p><p>Text\.<\/p><\/div>$/);
  assert.match(narrativeBlock({ narrative: 'Text.[^3]' }, 'TODAY', hooks, (body) => '<details>' + body.length + '</details>'), /<p>Text\.<sup>3<\/sup><\/p><\/div><details>\d+<\/details>$/);
});
test('and says where there is none', () => {
  assert.match(narrativeBlock({ narrative: null }, 'TODAY'), /^<p class="note" data-fact="bio-none">/);
  assert.match(narrativeBlock({ narrative: '# Only this.' }, 'TODAY'), /p-summary.*bio-none/);
});

test('a life story of words alone is drawn exactly as it was before it could hold more', () => {
  const pieces = ['Plain words, *some* **bold**, ***both***.', '# A large line with *looks*', '## A heading', '- one\n- two **b**\n- three', '1. one\n2. two', '4. four\n5. five', '> A quote.', '> One paragraph\n> on two lines.\n>\n> Another.',
    'A [link](https://example.org/a_(b)) and \\[not\\] one, 5 \\* 5.', 'Two\nlines, 1872\\. and < angle > & more', '- \n- x', '- a\n\n- b', '> \n> x', 'An *odd **mix* of** looks', '[words](javascript:alert(1))', '![not a picture](https://example.org/x.png)', '\\# not large', '•\u00a0dot'];
  for (const p of pieces) assert.equal(life(p), renderDoc(parse(p)), p);
  /* and any few of them together, however they are parted */
  let seed = 7;
  const next = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 3000; i++) {
    const md = Array.from({ length: 2 + next(5) }, () => pieces[next(pieces.length)]).reduce((a, b) => a + ['\n\n', '\n', '\n\n\n'][next(3)] + b);
    assert.equal(life(md), renderDoc(parse(md)), md);
  }
  const old = compose('He kept the *shop*.', ['He was <b>born</b> in 1915.<br>And <i>so on</i>.', '- not a list', '# nor this']);
  assert.equal(life(old), renderDoc(parse(old)));
});

test('what it may hold besides is drawn by the page', () => {
  assert.equal(life('He met [Edith](person:edith-thorne).[^4][^5]', hooks), '<p>He met <a href="#p-edith-thorne">Edith</a>.<sup>4,5</sup></p>');
  assert.equal(life('> Said.\n>\n> More.\n> — Ada, 1900[^2]', hooks), '<figure class="p-quote"><blockquote>Said.</blockquote><blockquote>More.</blockquote><figcaption>Ada, 1900<sup>2</sup></figcaption></figure>');
  assert.equal(life('![The *mill*](picture:mill)\n\n::person hugh | His son', hooks), '<img alt="picture:mill">The <em>mill</em><i>person:hugh:His son</i>');
  /* with nothing to look things up in, the words stand and the rest is left out */
  assert.equal(life('He met [Edith](person:e).[^4]\n\n![x](picture:y)\n\n::person hugh'), '<p>He met Edith.</p>');
});

test('the words alone, for copying', () => {
  assert.equal(wordsOf(parseStory('# Large\n\nHe met [Edith](person:e).[^4]\n\n![x](picture:y)\n\n::person hugh | note\n\n2. a\n3. b\n\n- c\n\n> Said.\n> — Ada')), 'Large\n\nHe met Edith.\n\n2. a\n3. b\n\n• c\n\nSaid.\n— Ada');
});

test('a source counts as given with the change only when the text did not cite it before', () => {
  assert.deepEqual(newlyCited('One.[^3]', 'One.[^3] Two.[^3][^9] Three.[^mill-ledger][^9]'), [9, 'mill-ledger']);
  assert.deepEqual(newlyCited(null, 'Words \\[^4] only.'), []);
  assert.deepEqual(newPictures('![a](upload:u1)\n\n![b](picture:p)\n\n![c](upload:u1)'), ['u1']);
});

test('a change is sent with what its text uses, and only that', () => {
  const fresh = [{ ref: 'mill-ledger', title: 'Mill ledger', citation: 'p. 3' }, { ref: 'left-out', title: 'Left out' }], pictures = [{ uploadId: 'u1', people: ['kit'] }, { uploadId: 'u2' }];
  assert.deepEqual(lifeStoryChange({ was: 'One.[^3]', now: 'One.[^3][^mill-ledger][^9]\n\n![](upload:u1)', fresh, pictures, told: [] }), {
    op: { op: 'fields', fields: { narrative: 'One.[^3][^mill-ledger][^9]\n\n![](upload:u1)' }, was: { narrative: 'One.[^3]' } },
    sources: [{ ref: 'mill-ledger', title: 'Mill ledger', citation: 'p. 3' }, { kind: 'existing', n: 9 }], pictures: [{ uploadId: 'u1', people: ['kit'] }],
  });
  assert.deepEqual(lifeStoryChange({ was: 'x', now: null, fresh, pictures, told: [{ kind: 'self' }], note: 'Not theirs' }), { op: { op: 'fields', fields: { narrative: null }, was: { narrative: 'x' } }, sources: [{ kind: 'self' }], note: 'Not theirs' });
  assert.ok(sameStory('a  \n\n\nb', 'a\n\nb') && sameStory(null, '') && !sameStory('a', 'a[^1]'));
});

test('a refusal is said where it is put right', () => {
  const sent = lifeStoryChange({ was: null, now: 'One.[^9][^mill-ledger]', fresh: [{ ref: 'mill-ledger', title: 'Mill ledger' }], pictures: [], told: [{ kind: 'link', url: 'https://example.org', title: 'A page' }] });
  assert.deepEqual(lifeStoryTrouble({ code: 'invalid_source', message: 'sources[0]: The link is not an address.' }, sent), { at: 'list', msg: 'The source “Mill ledger”: the link is not an address.' });
  assert.equal(lifeStoryTrouble({ code: 'invalid_source', message: 'sources[2]: The link is not an address.' }, sent).at, 'source');
  assert.equal(lifeStoryTrouble({ code: 'source_required', message: 'Say how you know.' }, sent).at, 'source');
  assert.match(lifeStoryTrouble({ code: 'invalid_change', message: 'line 1: source 9 is not in the record.' }, sent).msg, /^The source with the number 1 in the text/);
  assert.deepEqual(lifeStoryTrouble({ code: 'invalid_change', message: 'line 4: this picture is not in the gallery.' }, sent), { at: 'text', msg: 'This picture is not in the gallery.' });
});
