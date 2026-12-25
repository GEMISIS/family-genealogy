// scripts/share-card.ts: the text fitting, the escaping, and that a real 1200x630 PNG comes out.
//
//   npx tsx --test scripts/share-card.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { INVITE_HEADLINE, cardName, cardSvg, fitName, fitSubName, inviteCardSvg, renderCard } from './share-card.ts';

test('a short name is one big line; a long one wraps and shrinks, always inside the margins', () => {
  const short = fitName('Alder');
  assert.equal(short.lines.length, 1);
  assert.equal(short.size, 150);
  const long = fitName('The Extraordinarily Long Surname-Hyphenated and Cousins');
  assert.ok(long.size < 150);
  for (const l of long.lines) assert.ok(l.length * long.size * 0.52 <= 1000);
  assert.ok(fitName('x'.repeat(200)).size >= 24);
});

test('the name is escaped in the SVG', () => {
  const svg = cardSvg('A <b> & "C"');
  assert.ok(!svg.includes('<b>'));
  assert.ok(svg.includes('A &lt;b&gt; &amp; &quot;C&quot;'));
});

test('flags beat the config; the short name beats the title', () => {
  assert.equal(cardName({ short: 'S' }, { siteShortName: 'X' }), 'S');
  assert.equal(cardName({}, { siteShortName: 'X', siteTitle: 'T' }), 'X');
  assert.equal(cardName({}, { siteShortName: ' ', siteTitle: 'T' }), 'T');
  assert.equal(cardName({}, {}), 'Family history');
});

test('renders a 1200x630 PNG', async () => {
  const meta = await sharp(await renderCard('Alder')).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['png', 1200, 630]);
});

test('the invite card says you are invited, with the family name beneath, escaped and inside the margins', async () => {
  const svg = inviteCardSvg('Rowan & <Linden>');
  assert.ok(svg.includes('You\u2019re invited'));
  assert.equal(INVITE_HEADLINE, 'You\u2019re invited');
  assert.ok(svg.includes('Rowan &amp; &lt;Linden&gt;'));
  assert.ok(INVITE_HEADLINE.length * 132 * 0.52 <= 1000);
  const long = fitSubName('The Extraordinarily Long Surname-Hyphenated and Cousins of Everywhere');
  assert.ok(long.lines.length <= 2);
  for (const l of long.lines) assert.ok(l.length * long.size * 0.52 <= 1000);
  const meta = await sharp(await renderCard('Rowan', { invite: true })).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['png', 1200, 630]);
});
