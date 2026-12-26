/* The narrative's markdown (md.ts): npx tsx --test web/src/md.test.ts */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NARRATIVE_MAX, canonical, compose, narrativeBlock, narrativeOf, normalise, parse, renderDoc, rewrite, safeHref, serialise } from './md.ts';
import type { Block, Doc, Run } from './md.ts';
/* the server's own module: what it composes must come back as it is, and both must read a document alike */
import { NARRATIVE_MAX as SERVER_MAX, composeNarrative, deriveParagraphs, deriveSummary } from '../../services/api/src/core/narrative.ts';

const html = (md: string): string => renderDoc(parse(md));
const p = (...runs: Run[]): Block => ({ type: 'p', runs });
/* a tree written and read again is the same tree, and written again is the same words */
function round(doc: Doc, md?: string): void {
  const out = serialise(doc);
  if (md !== undefined) assert.equal(out, md);
  assert.deepEqual(parse(out), normalise(doc), 'read back from ' + JSON.stringify(out));
  assert.equal(serialise(parse(out)), out);
}
const stable = (md: string): void => { const once = canonical(md); assert.equal(canonical(once), once, JSON.stringify(md)); };

test('a paragraph', () => { assert.deepEqual(parse('Hello there.'), [p({ text: 'Hello there.' })]); });
test('nothing', () => { assert.deepEqual(parse(''), []); assert.equal(serialise([]), ''); assert.equal(canonical('  \n\n '), ''); });
test('paragraphs are set apart by empty lines', () => { assert.equal(html('One.\n\nTwo.'), '<p>One.</p><p>Two.</p>'); });
test('lines of one paragraph are one paragraph, the break showing as a space', () => { assert.equal(html('One\ntwo.'), '<p>One\ntwo.</p>'); round(parse('One\ntwo.'), 'One\ntwo.'); });
test('Windows line ends', () => { assert.equal(html('One.\r\n\r\nTwo.'), '<p>One.</p><p>Two.</p>'); });
test('large text is the summary line', () => { assert.equal(html('# A mill hand.'), '<p class="p-summary">A mill hand.</p>'); });
test('a heading', () => { assert.equal(html('## The war'), '<h2 class="p-story-h">The war</h2>'); });
test('three hashes are only words', () => { assert.equal(html('### x'), '<p>### x</p>'); stable('### x'); });
test('a list', () => { assert.equal(html('- one\n- two'), '<ul><li>one</li><li>two</li></ul>'); });
test('a numbered list', () => { assert.equal(html('1. one\n2. two'), '<ol><li>one</li><li>two</li></ol>'); });
test('a numbered list is numbered on from its first line', () => { assert.equal(canonical('7. one\n7. two'), '7. one\n8. two'); assert.equal(html('7. a'), '<ol start="7"><li>a</li></ol>'); });
test('a list with empty lines between is one list', () => { assert.equal(canonical('- one\n\n- two'), '- one\n- two'); });
test('the two kinds of list stay two', () => { assert.equal(html('- a\n1. b'), '<ul><li>a</li></ul><ol><li>b</li></ol>'); });
test('a year does not break into a paragraph', () => { assert.equal(html('He left in\n1952. It rained.'), '<p>He left in\n1952. It rained.</p>'); assert.equal(html('He said\n1. one'), '<p>He said</p><ol><li>one</li></ol>'); });
test('a quote', () => { assert.equal(html('> Never again,\n> he said.'), '<blockquote>Never again,\nhe said.</blockquote>'); assert.equal(html('>not a quote'), '<p>&gt;not a quote</p>'); });
test('the paragraphs of a quote', () => { assert.equal(html('> a\n>\n> b'), '<blockquote>a</blockquote><blockquote>b</blockquote>'); round(parse('> a\n>\n> b'), '> a\n>\n> b'); });
test('a block mark interrupts a paragraph', () => { assert.equal(html('Intro\n- one'), '<p>Intro</p><ul><li>one</li></ul>'); });
test('bold and italic', () => { assert.equal(html('a **b** *c*'), '<p>a <strong>b</strong> <em>c</em></p>'); });
test('both at once', () => { assert.equal(html('***x***'), '<p><strong><em>x</em></strong></p>'); });
test('italic inside bold, and bold inside italic', () => {
  assert.equal(html('**a *b* c**'), '<p><strong>a <em>b</em> c</strong></p>');
  assert.equal(html('*a **b** c*'), '<p><em>a </em><strong><em>b</em></strong><em> c</em></p>');
});
test('two marks opened together end in either order', () => { assert.equal(html('***a** b*'), '<p><strong><em>a</em></strong><em> b</em></p>'); });
test('a link', () => {
  assert.equal(html('See [the paper](https://example.org/a_(b)).'), '<p>See <a href="https://example.org/a_(b)" target="_blank" rel="noopener noreferrer">the paper</a>.</p>');
});
test('a link with looks inside and around', () => {
  assert.match(html('**see [*this*](http://x.test) now**'), /^<p><strong>see <\/strong><a [^>]+><strong><em>this<\/em><\/strong><\/a><strong> now<\/strong><\/p>$/);
  stable('**see [*this*](http://x.test) now**');
});

/* ---------- hostile and broken input ---------- */
test('a script is words', () => { assert.equal(html('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>'); stable('<script>alert(1)</script>'); });
test('an image tag is words', () => { assert.ok(!html('<img src=x onerror=alert(1)>').includes('<img')); });
test('javascript: makes no link: the words stay as written', () => {
  for (const md of ['[x](javascript:alert(1))', '[x](JAVASCRIPT:alert(1))', '[x]( javascript:alert(1))', '[x](data:text/html,<b>)', '[x](vbscript:y)', '[x](//evil.test)', '[x](/path)', '[x](mailto:a@b.test)']) {
    assert.ok(!html(md).includes('<a'), md);
    assert.ok(!html(md).includes('href'), md);
    stable(md);
  }
});
test('an address cannot break out of its attribute', () => {
  const h = html('[x](https://a.test/"onmouseover="alert(1))');
  assert.ok(!/"onmouseover=/.test(h), h);
  assert.match(h, /href="https:\/\/a\.test\/&quot;onmouseover=&quot;alert\(1\)"/);
});
test('a javascript: address in a tree given to the renderer stays words', () => {
  assert.equal(renderDoc([p({ text: 'x', href: 'javascript:alert(1)' })]), '<p>x</p>');
  assert.equal(serialise([p({ text: 'x', href: 'javascript:alert(1)' })]), 'x');
});
test('nested brackets', () => {
  assert.equal(html('[a [b] c](https://x.test)'), '<p><a href="https://x.test" target="_blank" rel="noopener noreferrer">a [b] c</a></p>');
  assert.equal(html('[[x]]'), '<p>[[x]]</p>');
  assert.equal(html('[a](b'), '<p>[a](b</p>');
  stable('[a [b] c](https://x.test)'); stable('[[[[](((('); stable('[out [in](https://in.test)](https://out.test)');
});
test('marks never closed are only stars', () => {
  assert.equal(html('**bold'), '<p>**bold</p>');
  assert.equal(html('a *b'), '<p>a *b</p>');
  assert.equal(html('**a *b** c'), '<p>*<em>a b</em> c</p>');
  assert.equal(html('2 * 3 = 6 ** 1'), '<p>2 * 3 = 6 ** 1</p>');
  assert.equal(html('****'), '<p>****</p>');
  for (const s of ['**bold', 'a *b', '**a *b** c', '*a **b*', '***', '* * *', '**** x ****']) stable(s);
});
test('a very long run of marks is read at once', () => { const s = '*a'.repeat(3000) + '['.repeat(2000); const t = Date.now(); parse(s); assert.ok(Date.now() - t < 3000); });
test('control characters are dropped', () => { assert.equal(html('a\u0000b\u0007c'), '<p>abc</p>'); });
test('safeHref', () => {
  assert.equal(safeHref('https://a.test/x?y=1#z'), 'https://a.test/x?y=1#z');
  for (const u of ['', 'a.test', 'https://', 'https:///x', 'javascript://a.test', 'https://a b', ' ftp://a.test']) assert.equal(safeHref(u), '', u);
});

/* ---------- round trips ---------- */
const AWKWARD = ['2 * 3', '**not bold**', 'snake_case_name _x_', '# not large', '## not a heading', '- not a list', '-', '1. not numbered', '1987.', '> not a quote', '>x', '[not](a link)', '[x]', 'a < b & c > d', '&amp; &lt;', 'back\\slash \\* end\\', '`code`', '![img](https://a.test)', '# ', 'C# and F#'];
test('words that look like markdown survive as paragraphs', () => { for (const t of AWKWARD) round([p({ text: t })]); });
test('and in every other kind of block', () => {
  for (const t of AWKWARD) {
    for (const type of ['big', 'h', 'quote'] as const) round([{ type, runs: [{ text: t }] }]);
    round([{ type: 'ul', items: [[{ text: t }]] }]); round([{ type: 'ol', items: [[{ text: t }]] }]);
  }
});
test('and bold, italic and linked', () => {
  for (const t of AWKWARD) {
    round([p({ text: t, b: true })]); round([p({ text: 'a ' }, { text: t, i: true }, { text: ' b' })]);
    round([p({ text: t, href: 'https://a.test' })]);
  }
});
test('< & _ are written as they are', () => { assert.equal(serialise([p({ text: 'a_b <c> & d' })]), 'a_b <c> & d'); });
test('marks touching marks', () => {
  round([p({ text: 'a', i: true }, { text: 'b', b: true, i: true })], '*a**b***');
  round([p({ text: 'a', b: true }, { text: 'b', i: true })], '**a***b*');
  round([p({ text: 'a', i: true }, { text: 'b', b: true })], '*a***b**');
  round([p({ text: 'a', b: true, i: true }, { text: 'b', b: true })]);
  round([p({ text: 'a', b: true, i: true }, { text: 'b', i: true })]);
});
test('where bold and italic cross inside a word, an italic is given up and nothing else', () => {
  const doc = [p({ text: 'a', i: true }, { text: 'b', b: true, i: true }, { text: 'c', b: true })];
  assert.equal(serialise(doc), '*a***bc**');
  assert.equal(serialise(parse(serialise(doc))), '*a***bc**');
});
test('marks around punctuation inside a word', () => { round([p({ text: 'a' }, { text: '"quoted"', b: true }, { text: 'b' })]); round([p({ text: 'foo.', i: true }, { text: 'bar' })]); });
test('space at the edge of a mark goes outside it', () => {
  assert.equal(serialise([p({ text: 'a ' }, { text: ' b ', b: true }, { text: 'c' })]), 'a  **b** c');
  assert.equal(serialise([p({ text: '   ', b: true })]), '');
});
test('a link whose address has brackets and spaces', () => {
  round([p({ text: 'x', href: 'https://a.test/(1)' })], '[x](https://a.test/(1))');
  round([p({ text: 'x', href: 'https://a.test/)(' })]);
  assert.equal(serialise([p({ text: 'a]b', href: 'https://a.test' })]), '[a\\]b](https://a.test)');
});
test('a whole story, written and read', () => {
  const doc: Doc = [
    { type: 'big', runs: [{ text: 'A mill hand.' }] },
    p({ text: 'He worked at ' }, { text: 'Mill Street', b: true }, { text: '.' }),
    { type: 'h', runs: [{ text: 'After the war' }] },
    { type: 'ul', items: [[{ text: 'Married' }], [{ text: 'Two ' }, { text: 'children', i: true }]] },
    { type: 'ol', items: [[{ text: 'first' }], [{ text: 'second' }]] },
    { type: 'quote', runs: [{ text: 'Home at last.' }] },
    p({ text: 'the county paper', href: 'https://example.org' }),
  ];
  round(doc, '# A mill hand.\n\nHe worked at **Mill Street**.\n\n## After the war\n\n- Married\n- Two *children*\n\n1. first\n2. second\n\n> Home at last.\n\n[the county paper](https://example.org)');
});
test('many made-up trees read back as they were written', () => {
  let seed = 7;
  const rnd = (n: number): number => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const WORDS = ['a', 'b', ' ', 'x y', '*', '**', '[', ']', '(', ')', '#', '-', '1.', '>', '\\', '.', '_', '<', '&', ' z '];
  const run = (): Run => {
    let text = '';
    for (let n = 1 + rnd(3); n; n--) text += WORDS[rnd(WORDS.length)];
    return { text, ...(rnd(3) === 0 ? { b: true as const } : {}), ...(rnd(3) === 0 ? { i: true as const } : {}), ...(rnd(6) === 0 ? { href: 'https://a.test/' + rnd(2) } : {}) };
  };
  const runs = (): Run[] => Array.from({ length: 1 + rnd(5) }, run);
  /* every letter and link stays; a bold or an italic is lost only where the marks cross, which is rare here and
     nearly unheard of in words with spaces between them */
  const seen = (d: Doc, looks: boolean): string => d.map((x) => ('runs' in x ? [x.runs] : x.items).map((rs) => rs.flatMap((r) => [...r.text].map((c) => (c === ' ' || c === '\n' ? ' ' : c + (looks && r.b ? 'B' : '') + (looks && r.i ? 'I' : '') + (r.href || '')))).join('')).join('|')).join('/');
  let lost = 0;
  for (let n = 0; n < 4000; n++) {
    const kind = (['p', 'big', 'h', 'quote', 'ul', 'ol'] as const)[rnd(6)];
    const doc: Doc = [kind === 'ul' || kind === 'ol' ? { type: kind, items: [runs(), runs()] } : { type: kind, runs: runs() }];
    const out = serialise(doc);
    assert.equal(serialise(parse(out)), out, JSON.stringify(doc));
    assert.equal(seen(parse(out), false), seen(normalise(doc), false), JSON.stringify(doc) + ' → ' + out);
    if (seen(parse(out), true) !== seen(normalise(doc), true)) lost++;
  }
  console.log('# made-up trees that lost a look: ' + lost + ' of 4000');
  assert.ok(lost < 400, lost + ' of 4000 trees lost a look');
});
test('made-up markdown is stable once read', () => {
  let seed = 11;
  const rnd = (n: number): number => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const BITS = ['a', ' ', '*', '**', '***', '[', ']', '(', ')', '](', 'https://a.test', '#', '-', '1.', '>', '\\', '\n', '\n\n', '<', '&'];
  for (let n = 0; n < 4000; n++) {
    let md = '';
    for (let k = 1 + rnd(14); k; k--) md += BITS[rnd(BITS.length)];
    stable(md);
    assert.ok(!/<(?!\/?(p|h2|ul|ol|li|blockquote|strong|em|a)\b)/.test(html(md)), JSON.stringify(md));
  }
});

/* ---------- the server's composing and reading ---------- */
const SHAPES: [string, string | null, string[]][] = [
  ['a summary and two paragraphs', 'A mill hand who came home from the war and died young.', ['Abel Rowan worked at the flour mill.', 'He married Edith Thorne.']],
  ['bold and italic', null, ['Hugh kept the hardware shop on <b>Mill Street</b> for <i>forty</i> years.']],
  ['marks inside marks', 'S', ['<b>He was <i>very</i> old</b> and <i>quite <b>deaf</b></i>.', '<b><i>both</i></b>']],
  ['characters that are marks', '* A [star] \\ summary #', ['2 * 3 = 6, [sic], a \\ b, **not bold** and _this_ & that <c>']],
  ['starts that look like blocks', '#1 mill hand', ['# not large', '## not a heading', '#tag', '> not a quote', '>x', '- not a list', '-', '-- dashes', '1. not numbered', '1872. He came.', '-5 degrees', '1.5 miles']],
  ['single newlines inside a paragraph', null, ['First line\nsecond line\n- third looks like a list\n1. fourth\n# fifth\n> sixth', 'a<br>b<br/>c']],
  ['bold across a newline', null, ['<b>one\ntwo</b> three']],
  ['entities', 'Tom &amp; Sons', ['Caf\u00e9 &quot;quoted&quot; &lt;b&gt; &#169; &amp;amp; <script>x</script>']],
  ['no-break spaces', 'A\u00a0B', ['10\u00a0000 men', '<b>a\u00a0</b>b']],
  ['punctuation beside a mark', null, ['a<b>"quoted"</b>b', '<i>foo.</i>bar', '(<b>x</b>)']],
  ['marks that cross', null, ['<i>a <b>b</i> c</b>', 'x<i>a<b>b</b></i><b>c</b>y']],
  ['only a summary', 'Just this line.', []],
  ['only paragraphs', null, ['One.', 'Two.', 'Three.']],
  ['a long research story', 'Long.', Array.from({ length: 60 }, (_, i) => 'Paragraph ' + i + ' of <b>what</b> was found. '.repeat(10))],
];
for (const [name, summary, paragraphs] of SHAPES) {
  test('composed by the server, read and written again: ' + name, () => {
    const md = composeNarrative(summary, paragraphs);
    assert.equal(serialise(parse(md)), md);
    assert.equal(rewrite(parse(md), md), md);
    assert.equal(compose(summary, paragraphs), md);
    sameAsServer(md);
    /* one small edit changes only that part */
    const doc = parse(md), last = doc[doc.length - 1];
    assert.ok('runs' in last);
    last.runs.push({ text: ' Added.' });
    const out = rewrite(doc, md);
    assert.ok(out.startsWith(md) || out.startsWith(md.slice(0, md.lastIndexOf('\n\n') + 2)), out.slice(-200));
    assert.ok(out.endsWith('Added.') || out.endsWith('Added.**') || out.endsWith('Added.*'), out.slice(-60));
  });
}

test('the same limit as the server', () => { assert.equal(NARRATIVE_MAX, SERVER_MAX); });

/* The paragraphs the server derives from a document, and those our reading of it gives, letter by letter with
   their looks. */
function lettersOfHtml(h: string): string {
  let b = 0, i = 0, out = '';
  for (const part of h.split(/(<\/?[bi]>)/)) {
    if (/^<\/?[bi]>$/.test(part)) { const by = part[1] === '/' ? -1 : 1; if (part.includes('b')) b += by; else i += by; continue; }
    for (const c of part.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')) out += /\s/.test(c) ? ' ' : c + (b ? 'B' : '') + (i ? 'I' : '');
  }
  return plainAddresses(out);
}
/* The server spells a link's address out before it tidies the spaces, so the space beside an address and its looks
   can fall either way: not compared. */
const plainAddresses = (s: string): string => s.replace(/ *(\([BI]*h[BI]*t[BI]*t[BI]*p[^)]*\))[BI]* */g, (_, a: string) => a.replace(/[BI]/g, ''));
const letters = (runs: readonly Run[]): string => runs.map((r) => Array.from(r.text, (c) => (/\s/.test(c) ? ' ' : c + (r.b ? 'B' : '') + (r.i ? 'I' : ''))).join('')).join('');
function sameAsServer(md: string): void {
  /* a link with nothing but space for its words shows nothing: the server still spells its address */
  if (/\[\s*]\(http/.test(md)) return;
  const doc = parse(md), big = doc.findIndex((x) => x.type === 'big');
  const bolded = (runs: Run[]): Run[] => runs.map((r) => ({ ...r, b: true as const }));
  const linked = (runs: Run[]): Run[] => runs.flatMap((r, n) => {
    if (!r.href || runs[n + 1]?.href === r.href) return [r];
    let words = '';
    for (let k = n; k >= 0 && runs[k].href === r.href; k--) words = runs[k].text + words;
    return words === r.href ? [r] : [r, { text: ' (' + r.href + ')', ...(r.b && runs[n + 1]?.b ? { b: true as const } : {}), ...(r.i && runs[n + 1]?.i ? { i: true as const } : {}) }];
  });
  const ours: string[] = [];
  doc.forEach((x, n) => {
    if (n === big) return;
    if ('items' in x) x.items.forEach((r, k) => { ours.push(letters([{ text: x.type === 'ul' ? '• ' : ((x.start ?? 1) + k) + '. ' }]) + letters(linked(r))); });
    else {
      /* a heading reads as a bold line; an address spelled after it is bold only between bold words */
      let t = letters(linked(x.type === 'big' || x.type === 'h' ? bolded(x.runs) : x.runs));
      if (x.type === 'quote' && !/^["“‘«]/.test(x.runs[0].text)) t = '“' + t + '”';
      ours.push(t);
    }
  });
  ours.forEach((t, n) => { ours[n] = plainAddresses(t); });
  const summary = big < 0 ? null : (doc[big] as { runs: Run[] });
  const line = deriveSummary(md);
  assert.equal(line === null ? null : plainAddresses(line), summary ? plainAddresses(linked(summary.runs).map((r) => r.text).join('').replace(/\n/g, ' ')) : null, JSON.stringify(md));
  assert.deepEqual(deriveParagraphs(md).map(lettersOfHtml), ours, JSON.stringify(md));
}
test('made-up documents are read as the server reads them', () => {
  let seed = 23;
  const rnd = (n: number): number => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const BITS = ['a', 'b', ' ', ' ', '*', '**', '***', '[', ']', '(', ')', '](', 'https://a.test', 'x](http://b.test)', '# ', '## ', '- ', '1. ', '2. ', '> ', '>', '#', '-', '.', '\\', '\n', '\n', '\n\n', '<', '&', '"'];
  for (let n = 0; n < 6000; n++) {
    let md = '';
    for (let k = 1 + rnd(16); k; k--) md += BITS[rnd(BITS.length)];
    sameAsServer(md);
    /* and nothing changed gives the document back, byte for byte */
    assert.equal(rewrite(parse(md), md), md);
  }
});
test('writing a tree anew says to the server what the tree says', () => {
  let seed = 31;
  const rnd = (n: number): number => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const WORDS = ['a', 'b', ' ', 'x y', '*', '[', ']', '(', ')', '#', '-', '1.', '>', '\\', '.', '\n', '_', '<', '&'];
  const run = (): Run => { let text = ''; for (let n = 1 + rnd(3); n; n--) text += WORDS[rnd(WORDS.length)]; return { text, ...(rnd(3) === 0 ? { b: true as const } : {}), ...(rnd(3) === 0 ? { i: true as const } : {}), ...(rnd(6) === 0 ? { href: 'https://a.test/' + rnd(2) } : {}) }; };
  for (let n = 0; n < 3000; n++) {
    const doc: Doc = Array.from({ length: 1 + rnd(4) }, (): Block => { const kind = (['p', 'big', 'h', 'quote', 'ul', 'ol'] as const)[rnd(6)]; const runs = (): Run[] => Array.from({ length: 1 + rnd(4) }, run); return kind === 'ul' || kind === 'ol' ? { type: kind, items: [runs(), runs()] } : { type: kind, runs: runs() }; });
    sameAsServer(serialise(doc));
  }
});
test('blocks nobody changed stay as they were written', () => {
  const was = '# S\nIntro line\n- one\n\n- two *x*\n> q\n>\n> r\n\nlast_one (keep)\\\nhard break';
  assert.equal(rewrite(parse(was), was), was);
  const doc = parse(was);
  assert.ok('runs' in doc[1]);
  doc[1].runs = [{ text: 'A new intro' }];
  assert.equal(rewrite(doc, was), was.replace('Intro line', 'A new intro'));
});
test('a block added or taken away leaves the others alone', () => {
  const was = composeNarrative('S', ['one\ntwo', '3 * 4', '- dash']), doc = parse(was);
  doc.splice(2, 1);
  assert.equal(rewrite(doc, was), '# S\n\none\ntwo\n\n\\- dash');
  doc.splice(1, 0, { type: 'ul', items: [[{ text: 'new' }]] });
  assert.equal(rewrite(doc, was), '# S\n\n- new\n\none\ntwo\n\n\\- dash');
});
test('narrativeOf tells none from not said', () => {
  assert.equal(narrativeOf({}), undefined); assert.equal(narrativeOf({ narrative: null }), null); assert.equal(narrativeOf({ narrative: 'x' }), 'x');
});
test('a page without the field is drawn as it was', () => { assert.equal(narrativeBlock({}, 'TODAY'), 'TODAY'); });
test('a page with it has one block', () => {
  assert.match(narrativeBlock({ narrative: '# S\n\nText.' }, 'TODAY'), /^<div class="p-story" data-fact="narrative" data-v="\w+"><p class="p-summary">S<\/p><p>Text\.<\/p><\/div>$/);
});
test('and says where there is none', () => {
  assert.match(narrativeBlock({ narrative: null }, 'TODAY'), /^<p class="note" data-fact="bio-none">/);
  assert.match(narrativeBlock({ narrative: '# Only this.' }, 'TODAY'), /p-summary.*bio-none/);
});
