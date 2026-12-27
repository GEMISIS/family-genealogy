/* The inline tags a browser lets through from a profile's paragraphs, "where the paper runs out" and a story's blocks. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { allowInline, bioParagraphs, wallNote } from './inline.ts';

const HOSTILE = [
  '<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '<ScRiPt SRC=data:text/javascript,alert(1)></ScRiPt>', '<a href="javascript:alert(1)">records</a>', '<a href="data:text/html,<b>x</b>">records</a>',
  '<b onclick=alert(1)>x</b>', '<b\nonmouseover="alert(1)">x', '<i style=x>y</i >', '<em/onload=alert(1)>', '<strong id="p-name">x', '<B><I><EM>never closed', '</div></span></b></p>', '<<b>script>', '<b<img src=x>>',
  '<svg/onload=alert(1)>', '<iframe srcdoc="&lt;script&gt;x&lt;/script&gt;">', '<!--', '<![CDATA[x]]>', '<br><p>x</p>', '" onmouseover="alert(1)',
];

/* what is left once the tags that are let through are taken out must hold no markup, and those must pair */
function safe(html: string): void {
  assert.doesNotMatch(html.replace(/<\/?(?:b|i|em|strong)>/g, ''), /[<>"]/, html);
  const open: string[] = [];
  for (const [, shut, tag] of html.matchAll(/<(\/?)([a-z]+)>/g)) if (shut) assert.equal(open.pop(), tag, html); else open.push(tag);
  assert.deepEqual(open, [], html);
}

test('anything but the plain tags is shown as text', () => {
  for (const h of HOSTILE) safe(allowInline(h));
  assert.equal(allowInline('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(allowInline('<a href="javascript:x">y</a>'), '&lt;a href=&quot;javascript:x&quot;&gt;y&lt;/a&gt;');
  assert.equal(allowInline('<B>Mill <i>Street'), '<b>Mill <i>Street</i></b>');
  assert.equal(allowInline('one</b> two</div>'), 'one two&lt;/div&gt;');
  /* an entity is the character, never a tag */
  assert.equal(allowInline('&lt;script&gt; &#60;img&#62; &amp; & co'), '&lt;script&gt; &#60;img&#62; &amp; &amp; co');
});

test('a profile draws its paragraphs and its end of line through it', () => {
  assert.equal(bioParagraphs(['He kept <b>the shop</b>.', '<img src=x onerror=alert(1)>']), '<div class="prose" data-fact="bio"><p data-para="0">He kept <b>the shop</b>.</p><p data-para="1">&lt;img src=x onerror=alert(1)&gt;</p></div>');
  assert.equal(wallNote('<b onclick=x>none</b>'), '<div class="wallbox" data-fact="wall"><b>Where the paper runs out</b><span>&lt;b onclick=x&gt;none</span></div>');
  /* a value that is not text at all (a write that forgot) draws as words, and nothing throws */
  safe(allowInline(['<img>'] as unknown as string));
});

/* every text of the sample family's research, and others in the form the server's cleaners give: each must look as it
   did when it was put into the page as it came (a quotation mark written as an entity is the same mark) */
function texts(dir: string): string[] {
  const out: string[] = [], walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (typeof x === 'string' && ['bio', 'story', 'wall'].includes(k)) out.push(...x.split(/\n\n+/)); else walk(x);
  };
  for (const f of readdirSync(dir, { recursive: true, encoding: 'utf8' })) if (f.endsWith('.json')) walk(JSON.parse(readFileSync(join(dir, f), 'utf8')));
  return out;
}
test('the markup the sample family has looks as before', () => {
  const all = [...texts(join(import.meta.dirname, '../../sample/research')), 'The <i>Alder</i> &amp; <em>Thorne</em> shop, 5 &lt; 6 &gt; 4.', 'She said "no" at O’Hare\'s.', '<strong>1.</strong>&nbsp;Born.'];
  assert.ok(all.some((t) => t.includes('<b>')) && all.length > 5);
  for (const t of all) {
    assert.equal(allowInline(t).replace(/&quot;/g, '"'), t);
    safe(allowInline(t));
  }
});
