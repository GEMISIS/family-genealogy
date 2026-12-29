import assert from 'node:assert/strict';
import { test } from 'node:test';
import { citedHtml, howHtml, howList, howWords } from './source-check.ts';

const words = (s: Parameters<typeof howWords>[0]): string[] => howWords(s).map((m) => (m.warn ? '! ' : '') + m.words);

test('a source typed by hand has no marks', () => {
  assert.deepEqual(howWords({}), []);
  assert.equal(howHtml({}), '');
  assert.equal(howList([{ title: 'Register' }]), '');
  assert.equal(citedHtml(undefined), '');
});

test('how it was read, and what was seen at its address', () => {
  assert.deepEqual(words({ read: 'image', check: { address: 'opened', quote: 'found' } }), ['Read: a picture of the record', 'Quotation found on the page']);
  assert.deepEqual(words({ read: 'index', check: { address: 'opened', quote: 'not-found' } }), ['! Read: only an index entry', '! Quotation not found on the page']);
  assert.deepEqual(words({ read: 'record', check: { address: 'not-checked', why: 'refused' } }), ['Read: the record itself', 'Address not checked: the site does not let itself be read']);
  assert.deepEqual(words({ check: { address: 'not-checked', why: 'not-found' } }), ['! Address not checked: there is no such page']);
});

test('a member’s own word reads as that, and never as a record', () => {
  assert.deepEqual(words({ told: '2026-12-28' }), ['! Personal knowledge: their own word, with no record behind it']);
  assert.deepEqual(words({ told: '2026-12-28', tradition: true }), ['! Family tradition: handed down, with no record behind it']);
});

test('what a piece replaces and what it cannot carry is said, and what was sent is escaped', () => {
  const html = citedHtml({ ceiling: 'lead', replaces: [{ what: 'Born (date)', has: '<b>1850</b>', sources: [2, 5], rival: true }], uncited: ['The mill burned'] });
  assert.match(html, /that makes it “lead” at the most/);
  assert.match(html, /on source 2, 5\. If you keep this, the earlier value stays/);
  assert.match(html, /One new passage names no source: “The mill burned…”/);
  assert.ok(!html.includes('<b>1850</b>'));
  assert.ok(!howHtml({ says: '<img src=x>' }).includes('<img'));
});
