/* What the change log says of a file asked for from the web: how it went, and which site answered. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchWords } from './fetch-words.ts';

test('the site that answered is named when it is not the one that was asked', () => {
  assert.equal(fetchWords({ outcome: 'fetched', via: 'assistant' }), 'The site asked for a file there because this member’s assistant named its address. The file came. Only the name of the site is kept here.');
  assert.equal(fetchWords({ outcome: 'fetched', via: 'assistant', from: 'cdn.example.net' }), 'The site asked for a file there because this member’s assistant named its address. The address led on to cdn.example.net, and the file came from there. Only the name of the site is kept here.');
  assert.match(fetchWords({ outcome: 'wrong_file_type', via: 'assistant', from: 'cdn.example.net' }), /led on to cdn\.example\.net\. What came was not a picture or a scan\./);
  assert.match(fetchWords({ outcome: 'something new', via: 'assistant' }), /It could not be had\./);
});

test('a cited page: that it will be copied, or that this account has had its number for the day', () => {
  assert.match(fetchWords({ outcome: 'to-copy', via: 'site' }), /^A page there was cited as a source, and the site asks for a copy of it\./);
  assert.match(fetchWords({ outcome: 'to-copy', via: 'assistant' }), /by this member’s assistant/);
  assert.match(fetchWords({ outcome: 'over-allowance', via: 'site' }), /did not ask for a copy.*Web pages without a saved copy/);
});
