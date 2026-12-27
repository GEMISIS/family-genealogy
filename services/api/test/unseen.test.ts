/** A text without what is hidden in it, and what its writer was not shown put back (core/unseen.ts). */
import { describe, expect, it } from 'vitest';
import type { Shown } from '../src/core/unseen';
import { keepUnseen, withoutUnseen } from '../src/core/unseen';

const hides = (...ids: string[]): Shown => {
  const ok = (id: string) => !ids.includes(id);
  return { person: ok, media: ok, journey: ok };
};
const shown = hides('m-zan', 'zed', 'zan-voyage');
const STORY = [
  '# Out of [Zandra Rowan](person:zed) and *old* bricks',
  '',
  '![Zandra at the kiln, by [Ada](person:ada)](picture:m-zan)',
  '',
  'It began with [Ada Rowan](person:ada) and [Zandra\nRowan](person:zed), who made bricks.[^2]',
  '',
  '![The mill](picture:m-gus)',
  '::person zed | Zandra herself',
  '::journey zan-voyage',
  '',
  '- one',
  '- two, with [her **aunt**](person:zed)',
  '',
  'The end.',
].join('\n');
const READ = ['# Out of Zandra Rowan and *old* bricks', '', 'It began with [Ada Rowan](person:ada) and Zandra\nRowan, who made bricks.[^2]', '', '![The mill](picture:m-gus)', '', '- one', '- two, with her **aunt**', '', 'The end.'].join('\n');

describe('a text with something hidden in it', () => {
  it('is read without its pictures, cards and links', () => {
    expect(withoutUnseen(STORY, shown)).toBe(READ);
    expect(withoutUnseen(STORY, hides())).toBe(STORY);
    expect(withoutUnseen('![Zan](picture:m-zan)', shown)).toBe('');
    // what only looks like a link or a card is words
    for (const words of ['\\[Zandra](person:zed) and a [bracket', 'See picture:m-zan and ::person zed here.']) expect(withoutUnseen(words, shown)).toBe(words);
  });

  it('sent back as it was read is what is stored, to the letter', () => {
    expect(keepUnseen(STORY, READ, shown)).toBe(STORY);
    expect(keepUnseen(STORY, STORY, shown)).toBe(STORY);
    expect(keepUnseen(READ, 'Something else.', shown)).toBe('Something else.');
  });

  it('changed somewhere else, keeps all of it in its place', () => {
    expect(keepUnseen(STORY, READ.replace('The end.', 'The very end.'), shown)).toBe(STORY.replace('The end.', 'The very end.').replace('picture:m-gus)\n::person', 'picture:m-gus)\n\n::person'));
    const longer = keepUnseen(STORY, `A line before.\n\n${READ}`, shown);
    expect(withoutUnseen(longer, shown)).toBe(`A line before.\n\n${READ}`);
    expect(longer).toContain('bricks\n\n![Zandra at the kiln, by [Ada](person:ada)](picture:m-zan)\n\nIt began');
  });

  it('changed around it, keeps the picture after the block it followed and the links whose words still stand', () => {
    const out = keepUnseen(STORY, READ.replace('*old* bricks', 'new bricks').replace('who made bricks', 'who fired bricks').replace('two, with her **aunt**', 'two, with someone'), shown);
    expect(out).toContain('# Out of [Zandra Rowan](person:zed) and new bricks\n\n![Zandra at the kiln');
    expect(out).toContain('and [Zandra\nRowan](person:zed), who fired bricks.[^2]');
    expect(out).toContain('- two, with someone\n');
    expect(withoutUnseen(out, shown)).toBe(READ.replace('*old* bricks', 'new bricks').replace('who made bricks', 'who fired bricks').replace('two, with her **aunt**', 'two, with someone'));
    // the block it followed is gone: after the one before that
    const cut = keepUnseen(STORY, READ.replace('![The mill](picture:m-gus)\n\n', ''), shown);
    expect(cut).toContain('bricks.[^2]\n\n::person zed | Zandra herself\n::journey zan-voyage\n\n- one');
  });

  it('written anew, or emptied, still holds it, and nothing twice', () => {
    for (const sent of ['', 'All new.', `${READ}\n\n${READ}`]) {
      const out = keepUnseen(STORY, sent, shown);
      for (const x of ['picture:m-zan', '::person zed |', '::journey zan-voyage']) expect(out.split(x).length, x).toBe(2);
      expect(withoutUnseen(out, shown)).toBe(sent);
    }
  });

  it('a picture put in the middle of what was one paragraph does not part it', () => {
    const stored = 'One line\nand another.\n\n![Zan](picture:m-zan)\n\nLast.';
    expect(keepUnseen(stored, 'One line\nand a third\nand more.\n\nLast.', shown)).toBe('One line\nand a third\nand more.\n\n![Zan](picture:m-zan)\n\nLast.');
  });

  it('two links side by side, and a very long text', () => {
    const two = 'See [Ann](person:zed)[Bea](person:zed) now, and [](person:zed).';
    expect(withoutUnseen(two, shown)).toBe('See AnnBea now, and .');
    expect(keepUnseen(two, 'See AnnBea now, and .\n\nMore.', shown)).toBe(`${two}\n\nMore.`);
    const many = Array.from({ length: 20_000 }, (_x, i) => `w${i}`);
    const start = Date.now();
    keepUnseen(`${many.join('\n')}\n\n![Zan](picture:m-zan)`, many.map((x) => `${x}.`).join('\n'), shown);
    expect(Date.now() - start).toBeLessThan(4000);
  });
});
