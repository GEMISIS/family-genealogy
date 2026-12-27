/* In a review every link says where it goes: a link shows only its words. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderLife, WORDS_ONLY } from './life-md.ts';
import { shortAddress } from './profile-life-core.ts';
import { addressLine, linkReview, linksOf } from './review-links.ts';
import { parseStory, renderStory } from './story-md.ts';

const was = 'The shop is in [the island records](https://records.example.org/a).';
const will = 'The shop is in [the island records](https://records-example.org/a).';
const draw = (md: string, link: (href: string, words: string) => string): string => renderLife(parseStory(md), { ...WORDS_ONLY, link });

test('a changed address reads differently before and after, and is marked in words', () => {
  const r = linkReview(was, will);
  assert.match(draw(was, r.before), /the island records<\/a> <span class="lk">\(to records\.example\.org\)<\/span>/);
  assert.match(draw(will, r.after), /the island records<\/a> <span class="lk lk-mark"><b>Goes somewhere else now:<\/b> records-example\.org\/a <span class="lk-was">\(was records\.example\.org\/a\)<\/span><\/span>/);
  assert.deepEqual([r.changed, r.fresh, r.words], [1, 0, '1 link now goes somewhere else']);
});

test('a new link, also one in a paragraph that is all new, is marked', () => {
  const md = was + '\n\nMore in [a ledger](https://ledger.example/p?n=2) and [the island records](https://records.example.org/a).';
  const r = linkReview(was, md), out = draw(md, r.after);
  assert.match(out, /a ledger<\/a> <span class="lk lk-mark"><b>New link:<\/b> to ledger\.example\/p\?n=2<\/span>/);
  assert.equal(out.match(/lk-mark/g)?.length, 1);
  assert.equal(r.words, '1 new link');
  assert.equal(linkReview('', md).words, '3 new links');
});

test('what did not change is not marked, wherever it moved to and whatever the words', () => {
  const two = '[one](https://a.example/1)\n\n[two](https://b.example/2)';
  assert.equal(linkReview(two, '[two](https://b.example/2)\n\n[one](https://a.example/1)').words, '');
  assert.equal(linkReview(was, was.replace('the island records', 'the records')).words, '');
  /* the same words for a second place are a new link, not a moved one */
  assert.equal(linkReview('[here](https://a.example/1)', '[here](https://a.example/1) and [here](https://c.example/3)').words, '1 new link');
  /* two that swapped their words' places with addresses the page had: each pair of words and address must be there */
  assert.equal(linkReview('[records](https://a.example/1) [archive](https://b.example/2)', '[records](https://b.example/2)').words, '1 link now goes somewhere else');
  /* a link to a person is the site's own */
  assert.deepEqual(linksOf('[Gus](person:gus-alder) and [out](https://a.example/)'), [{ href: 'https://a.example/', words: 'out' }]);
});

test('every link of a text is found where it is drawn: lists, quotes, captions', () => {
  const md = '# A [a](https://a.example/)\n\n## [b](https://b.example/)\n\n- [c](https://c.example/)\n\n> [d **e**](https://d.example/)\n> — [f](https://f.example/)\n\n![g [h](https://h.example/)](picture:p1)';
  assert.deepEqual(linksOf(md).map((l) => l.words), ['a', 'b', 'c', 'd e', 'f', 'h']);
  const hooks = { ...WORDS_ONLY, picture: (_: string, caption: string) => caption, link: linkReview('', md).after };
  assert.equal(renderStory(parseStory(md), hooks).match(/New link:/g)?.length, 6);
});

test('the address shown is where a browser would go', () => {
  /* a name before "@" is not the host */
  assert.equal(shortAddress('https://records.example.org@other.example/a'), 'other.example/a');
  /* a letter of another alphabet shows */
  assert.match(shortAddress('https://rec\u043erds.example/a'), /^xn--/);
  /* a long host is never cut before its end */
  const long = 'https://records.example.org.' + 'x'.repeat(60) + '.other.example/path';
  assert.ok(shortAddress(long).includes('.other.example'));
  assert.equal(shortAddress('https://www.example.org/caf%C3%A9/'), 'example.org/café');
  assert.equal(shortAddress('https://example.org/a%20b'), 'example.org/a%20b');
  /* two that shorten alike are written whole */
  const r = linkReview('[x](https://a.example/1)', '[x](http://a.example/1)');
  assert.match(r.after('http://a.example/1', 'x'), /http:\/\/a\.example\/1 <span class="lk-was">\(was https:\/\/a\.example\/1\)/);
  /* nothing of an address is markup */
  assert.doesNotMatch(linkReview('', '[x](https://a.example/"><img>)').after('https://a.example/"><img>', 'x') + addressLine('https://a.example/<img>'), /<img/);
});

test('a source is shown with its address, not only the title its sender gave it', () => {
  assert.equal(addressLine('https://records-example.org/a'), '<small class="lk-addr">records-example.org/a</small>');
});
