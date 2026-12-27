/**
 * A cited page is chosen by whoever cites it, so reading one must take a bounded time whatever it is made of
 * (core/web-page.ts, tools/lib/html-text.ts): each of these is as large as a page may be.
 */
import { describe, expect, it } from 'vitest';
import { toText, trim } from '../../../tools/lib/html-text';
import { MAX_PAGE_BYTES, MAX_PAGE_PARTS, readWebFile } from '../src/core/web-page';

const AT = 'https://records.example/burials/1850';
const HTML = '<html><body>';
/** `unit` over and over between `before` and `after`, to the largest size a page may have. */
const fill = (unit: string, before = HTML, after = '') => before + unit.repeat(Math.floor((MAX_PAGE_BYTES - before.length - after.length) / unit.length)) + after;
const read = (page: string) => readWebFile(new Uint8Array(Buffer.from(page, 'latin1')), AT, AT);
const timed = <T>(run: () => T): [T, number] => {
  const started = performance.now();
  return [run(), performance.now() - started];
};
// generous: a shared CI machine is slow, and what this guards against is minutes and hours
const LIMIT_MS = 8000;

describe('a hostile page', () => {
  // first, and small: before it was mended this took seconds here and hours at full size
  it('of white space does not stall trimming', () => {
    const [, took] = timed(() => trim(`a${' '.repeat(100_000)}b`));
    expect(took).toBeLessThan(1000);
  });

  const shapes: [string, () => string][] = [
    ['spaces', () => fill(' ', HTML, 'x')],
    ['plain text with a run of spaces', () => fill(' ', 'a', 'x')],
    ['tabs', () => fill('\t', HTML, 'x')],
    ['new lines', () => fill('\n', HTML, 'x')],
    ['new lines and hard spaces', () => fill('\n\xa0', `${HTML}<pre>`, 'x')],
    ['less-than signs', () => fill('<')],
    ['ampersands', () => fill('&')],
    ['long references', () => fill(`&${'a'.repeat(32)}`)],
    ['an unclosed tag', () => fill('a ', `${HTML}<a `)],
    ['an unclosed attribute', () => fill('a', `${HTML}<a x="`)],
    ['spaces inside a tag', () => fill(' ', `${HTML}<a x`, '>')],
    ['many attributes', () => fill('a="b" ', `${HTML}<a `, '>')],
    ['tags cut off', () => fill('<a b=\'')],
    ['unclosed comments', () => fill('<!--')],
    ['short comments', () => fill('<!-->')],
    ['nested tags', () => fill('<div>')],
    ['titles', () => fill('<title></title>')],
    ['a script that never ends', () => fill('</scrip', `${HTML}<script>`)],
    ['inputs', () => fill('<input typex')],
    ['a long space after "type"', () => fill(' ', `${HTML}${'<input'.repeat(66)}type`)],
  ];

  it.each(shapes)('%s is read in a bounded time', (_name, page) => {
    const text = page();
    const [r, took] = timed(() => read(text));
    expect(r).toHaveProperty('ok');
    expect(took).toBeLessThan(LIMIT_MS);
    const [, again] = timed(() => toText(text, true));
    expect(again).toBeLessThan(LIMIT_MS);
  }, 60_000);

  it('of more tags and runs of text than any page written to be read is given up as too large', () => {
    const rows = (n: number) => `${HTML}<h1>Burials</h1>${'<p>Abel Rowan 1850</p>'.repeat(n)}`;
    expect(read(rows(MAX_PAGE_PARTS / 3 - 100))).toMatchObject({ ok: true, ext: 'html' });
    expect(read(rows(MAX_PAGE_PARTS / 3 + 100))).toEqual({ ok: false, reason: 'too-large' });
    expect(read(fill('<'))).toEqual({ ok: false, reason: 'too-large' });
  }, 60_000);
});
