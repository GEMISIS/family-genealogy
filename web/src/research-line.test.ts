/* npx tsx --test web/src/research-line.test.ts   (the research line of a person's page: web/src/research-line.ts) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { researchLineHtml } from './research-line.ts';

const line = (r: Parameters<typeof researchLineHtml>[0]) => researchLineHtml(r, (s) => s.replace(/</g, '&lt;'));

test('says why a page is open, or that it is closed', () => {
  assert.equal(line({ open: true, reason: 'unattached' }), '<p class="research open"><b>Open for research</b> — not attached to the living family’s tree yet</p>');
  assert.match(line({ open: true, reason: 'direct-line' }), /a direct line of the family/);
  assert.match(line({ open: true, reason: 'consented', via: { personId: 'lee', name: '<Lee>' } }), /opened by <a href="#p-lee">&lt;Lee>/);
  assert.match(line({ open: false }), /^<p class="research closed">/);
  assert.equal(line(null), '');
});

test('on their own page the reader is told where to open it', () => {
  const own = researchLineHtml({ open: false }, (s) => s, true);
  assert.match(own, /^<p class="research closed">/);
  assert.match(own, /href="#account-research"/);
  assert.equal(researchLineHtml({ open: true, reason: 'unattached' }, (s) => s, true), line({ open: true, reason: 'unattached' }));
});
