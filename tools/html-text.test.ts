/* npx tsx --test tools/*.test.ts   (tools/lib/html-text.ts: the text of a saved page, for the archive and for
   the site's own copies). Invented pages only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SPACE, toText, trim } from './lib/html-text.ts';

const within = (ms: number, what: string, run: () => void): void => {
  const started = performance.now();
  run();
  const took = performance.now() - started;
  assert.ok(took < ms, `${what}: ${Math.round(took)} ms`);
};

test('trim takes the same white space from both ends as the pattern it replaced', () => {
  const pattern = new RegExp(`^[${SPACE}]+|[${SPACE}]+$`, 'g');
  const some = [' ', '\t', '\n', '\v', '\f', '\r', '\x1c', '\x1f', '\x85', '\xa0', '\u1680', '\u2000', '\u200a', '\u200b', '\u2028', '\u3000', '\ufeff', 'a', '😀'];
  for (const a of some) for (const b of some) for (const c of ['', a, b, 'x']) assert.equal(trim(a + c + b), (a + c + b).replace(pattern, ''), JSON.stringify(a + c + b));
  assert.equal(trim(''), '');
});

test('a long run of white space that is not at the end does not stall it', () => {
  const run = ' '.repeat(100_000);
  within(1000, 'trim', () => assert.equal(trim(`a${run}b `), `a${run}b`));
  within(1000, 'toText', () => assert.equal(toText(`<p>${'\xa0'.repeat(100_000)}Rowan</p>`), 'Rowan'));
});
