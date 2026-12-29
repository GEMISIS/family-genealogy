import { test } from 'node:test';
import assert from 'node:assert/strict';
import { folded, pageBody, partsIn, treeHeading, treeTitle } from './person-parts.ts';
import type { Part, Parts } from './person-parts.ts';

const parts = (empty: Part[] = []): Parts => Object.fromEntries(partsIn(false).map((k) => [k, empty.includes(k) ? '' : '<i>' + k + '</i>'])) as Parts;
const order = (html: string): string[] => Array.from(html.matchAll(/<i>([a-z]+)<\/i>/g), (m) => m[1]);

test('both layouts hold the same parts, each once', () => {
  assert.deepEqual([...partsIn(true)].sort(), [...partsIn(false)].sort());
  assert.equal(new Set(partsIn(true)).size, partsIn(true).length);
});

test('on a phone: the tree, the family, the story, the life, and the sources last', () => {
  const got = order(pageBody(true, parts(), '<i>family</i>', '<i>tree</i>'));
  assert.deepEqual(got.slice(0, 5), ['tree', 'family', 'about', 'story', 'life']);
  assert.equal(got.at(-1), 'sources');
});

test('in a wide window the document is as it was: the main column, then the family and the line of descent', () => {
  assert.deepEqual(order(pageBody(false, parts(), '<i>family</i>', '<i>tree</i>')),
    ['about', 'story', 'stories', 'record', 'wall', 'help', 'searches', 'service', 'life', 'records', 'pictures', 'visit', 'sources', 'note', 'family', 'tree']);
});

test('a part the person has none of leaves nothing behind', () => {
  assert.equal(pageBody(true, parts([...partsIn(true)]), '', ''), '<aside class="p-rail"></aside><div class="p-main" id="p-main"></div>');
});

test('folded: one closed line on a phone, a plain heading in a wide window', () => {
  assert.equal(folded(true, 'Sources (2)', '<ol></ol>'), '<details class="p-fold"><summary><h2 class="h3">Sources (2)</h2></summary><ol></ol></details>');
  assert.equal(folded(false, 'Sources (2)', '<ol></ol>'), '<h2 class="h3">Sources (2)</h2><ol></ol>');
});

test('the tree says whom it leads from and to', () => {
  assert.equal(treeTitle('Abe', null), 'Family tree: from Abe down to you');
  assert.equal(treeTitle('Abe', 'Kit'), 'Family tree: from Abe down to Kit');
  assert.equal(treeTitle('<b>', 'Kit'), 'Family tree: from &lt;b&gt; down to Kit');
});

test('the tree of anyone off the direct line says how they are related', () => {
  assert.equal(treeTitle('Sam', null, 'descendant'), 'Family tree: from you down to Sam');
  assert.equal(treeTitle('Sam', 'Kit', 'descendant'), 'Family tree: from Kit down to Sam');
  assert.equal(treeTitle('Val', null, 'other'), 'Family tree: how Val is related to you');
  assert.equal(treeTitle('Val', '<i>', 'other'), 'Family tree: how Val is related to &lt;i&gt;');
  assert.equal(treeHeading('Abe', null, 'ancestor'), 'Line of descent');
  assert.equal(treeHeading('Sam', 'Kit', 'descendant'), 'Line of descent');
  assert.equal(treeHeading('Val', null, 'other'), 'How you are related');
  assert.equal(treeHeading('Val', 'Kit', 'other'), 'How Val is related to Kit');
});
