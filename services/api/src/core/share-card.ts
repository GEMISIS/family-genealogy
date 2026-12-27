/**
 * The card of a share link's preview (core/shares.ts): the site's own background, the words on the left and the
 * picture of the person, story or place on the right, like a print mounted on paper. Read at a glance and mostly
 * at 300 pixels wide, a quarter of its size: so nothing on it is small.
 */
import sharp from 'sharp';
import type { CardWords } from '../ports';
import { ACORN, PAPER, cardBackground, cardType, layer, line, rule, type CardType, type Pixels } from './card-art.ts';
import type { Type } from './font-outline.ts';
import { CARD_HEIGHT, CARD_WIDTH } from './share-tags.ts';

/** How far a small picture is enlarged; past that it looks soft. */
export const PREVIEW_UPSCALE = 1.5;
/** What a card may weigh (messaging apps pass over heavy pictures); a busy picture is written at a lower quality to stay under it. */
export const PREVIEW_MAX_BYTES = 300_000;

const MARGIN = 72;
/** Between the words and the picture. */
const GAP = 60;
/** The paper around the picture. */
const MAT = 9;
/** The picture itself: at most this wide, this high, and this much of the card, so that a square does not crowd the words out. */
const PICTURE = { width: 500, height: 480, area: 440 * 440 };
/** A narrow or small picture stands in the middle of a column at least this wide: at the very edge it looks lost. */
const COLUMN_MIN = 300;
/** Lines longer than this are tiring, however much room there is. */
const MEASURE = 720;

/** The size a picture is shown at: whole, never cropped (a face may be anywhere in it). */
export function pictureSize(w: number, h: number): { width: number; height: number } {
  const k = Math.min(PREVIEW_UPSCALE, PICTURE.width / w, PICTURE.height / h, Math.sqrt(PICTURE.area / (w * h)));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

// ---------------------------------------------------------------------------------------------
// the words
// ---------------------------------------------------------------------------------------------

/** Greedy lines no wider than `width`. A word that is wider alone stays whole unless `split`, which breaks it where it must. */
function wrap(t: Type, text: string, size: number, width: number, split = false): string[] {
  const lines: string[] = [];
  const fits = (s: string): boolean => t.width(s, size) <= width;
  // a plain space only: a no-break space holds what is around it together
  for (let word of text.split(' ')) {
    const last = lines.length - 1;
    if (last >= 0 && fits(`${lines[last]} ${word}`)) {
      lines[last] += ` ${word}`;
      continue;
    }
    while (split && !fits(word)) {
      const chars = [...word];
      let n = chars.length - 1;
      while (n > 1 && !fits(chars.slice(0, n).join(''))) n--;
      lines.push(chars.slice(0, n).join(''));
      word = chars.slice(n).join('');
      if (chars.length <= 1) break;
    }
    lines.push(word);
  }
  return lines;
}

/** The first `max` lines; when there were more, the last of them ends in an ellipsis, after a whole word. */
function clip(t: Type, lines: string[], max: number, size: number, width: number): string[] {
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  let last = kept[max - 1];
  const ended = (): string => `${last.replace(/[\s,;:.…\u2013\u2014-]+$/, '')}…`;
  while (t.width(ended(), size) > width && last.length > 1) last = last.includes(' ') ? last.slice(0, last.lastIndexOf(' ')) : last.slice(0, -1);
  kept[max - 1] = ended();
  return kept;
}

/** The same number of lines, as even as they can be: no single word left over on the last one. */
function balance(t: Type, text: string, size: number, width: number, lines: string[]): string[] {
  let best = lines;
  for (let lo = width / 2, hi = width; hi - lo > 4; ) {
    const mid = (lo + hi) / 2, tried = wrap(t, text, size, mid);
    if (tried.length <= lines.length && tried.every((l) => t.width(l, size) <= mid)) [best, hi] = [tried, mid];
    else lo = mid;
  }
  return best;
}

/** The title in at most three lines, as large as `sizes` (for one, two and three lines) and the width allow. */
function fitTitle(t: Type, title: string, width: number, sizes: readonly number[]): { lines: string[]; size: number } {
  // a person's years stay together, on the line under the name when there is no room beside it
  const text = title.replace(/\([^()]{1,18}\)/g, (years) => years.replace(/ /g, '\u00a0'));
  const smallest = 44;
  for (let size = sizes[0]; size >= smallest; size -= 2) {
    const lines = wrap(t, text, size, width);
    if (lines.length <= 3 && size <= sizes[lines.length - 1] && lines.every((l) => t.width(l, size) <= width)) return { lines: balance(t, text, size, width, lines), size };
  }
  // longer still: cut after a word, and a word wider than the column is broken
  return { lines: clip(t, wrap(t, text, smallest, width, true), 3, smallest, width), size: smallest };
}

/** The words as SVG, in a column from `x` of this width and in the middle of its height; `lines`: how many were drawn. */
function drawWords(type: CardType, words: CardWords, x: number, width: number, alone: boolean): { svg: string; lines: number } {
  const site = type.body.drawable(words.site);
  const title = type.display.drawable(words.title);
  const text = type.body.drawable(words.description);
  let siteSize = 32;
  while (siteSize > 24 && type.body.width(site, siteSize) > width) siteSize--;
  const siteLines = site ? clip(type.body, wrap(type.body, site, siteSize, width, true), 1, siteSize, width) : [];
  const head = title ? fitTitle(type.display, title, width, alone ? [120, 100, 80] : [92, 84, 68]) : { lines: [], size: 0 };
  const lead = Math.round(head.size * 1.06);
  const textSize = alone ? 40 : 36, textLead = Math.round(textSize * 1.3);

  // from top to bottom, each part with the room above it; the room left decides how many lines the text gets
  // (the rule keeps clear of what hangs below the title's last line: a g, the brackets around a person's years)
  const above = { title: siteLines.length ? 26 : 0, rule: 22 + Math.round(head.size * 0.2), text: 22 };
  const used = siteLines.length * siteSize + (head.lines.length ? above.title + head.size * 0.74 + lead * (head.lines.length - 1) : 0) + above.rule + 4 + above.text;
  const room = Math.floor((CARD_HEIGHT - 2 * 48 - used) / textLead);
  const most = Math.max(1, Math.min(4, room));
  const whole = text ? wrap(type.body, text, textSize, width, true) : [];
  const lines = whole.length > most ? clip(type.body, whole, most, textSize, width) : balance(type.body, text, textSize, width, whole);

  const out: string[] = [];
  let y = (CARD_HEIGHT - used - lines.length * textLead) / 2;
  if (siteLines.length) {
    y += siteSize;
    out.push(line(type.body, siteLines[0], x, y - siteSize * 0.22, siteSize, ACORN));
  }
  if (head.lines.length) {
    y += above.title + head.size * 0.74;
    for (const [i, l] of head.lines.entries()) out.push(line(type.display, l, x, y + i * lead, head.size, PAPER));
    y += lead * (head.lines.length - 1);
  }
  if (out.length) out.push(rule(x, Math.round(y + above.rule)));
  y += above.rule + 4 + above.text;
  for (const [i, l] of lines.entries()) out.push(line(type.body, l, x, y + textSize * 0.78 + i * textLead, textSize, PAPER, 0.92));
  return { svg: out.join(''), lines: siteLines.length + head.lines.length + lines.length };
}

// ---------------------------------------------------------------------------------------------
// the card
// ---------------------------------------------------------------------------------------------

/**
 * The finished JPEG, CARD_WIDTH×CARD_HEIGHT, without metadata. `picture`: at the size `pictureSize` gives.
 * Without words (none given, or no font to draw them with) the picture stands in the middle; without a picture
 * the words take the card. Throws when there would be neither: the site's own card says more than a bare background.
 */
export async function shareCard(picture: Pixels | null, words: CardWords | null): Promise<{ jpeg: Buffer; lines: number }> {
  const type = words && cardType();
  const column = picture ? Math.max(COLUMN_MIN, picture.width + 2 * MAT) : 0;
  const drawn = words && type ? (picture ? drawWords(type, words, MARGIN, Math.min(MEASURE, CARD_WIDTH - 2 * MARGIN - GAP - column), false) : drawWords(type, words, 100, 940, true)) : { svg: '', lines: 0 };
  if (!picture && !drawn.lines) throw new Error('NothingToDraw');

  let mount = '', at = { left: 0, top: 0 };
  if (picture) {
    const middle = drawn.lines ? CARD_WIDTH - MARGIN - column / 2 : CARD_WIDTH / 2;
    at = { left: Math.round(middle - picture.width / 2), top: Math.round((CARD_HEIGHT - picture.height) / 2) };
    const frame = `x="${at.left - MAT}" y="${at.top - MAT}" width="${picture.width + 2 * MAT}" height="${picture.height + 2 * MAT}" rx="5"`;
    mount = `<defs><filter id="s" x="-20%" y="-20%" width="140%" height="150%"><feGaussianBlur stdDeviation="14"/></filter></defs><rect ${frame} fill="#000" fill-opacity="0.5" transform="translate(0 10)" filter="url(#s)"/><rect ${frame} fill="${PAPER}"/>`;
  }
  const { data, ...raw } = await cardBackground();
  const card = await sharp(data, { raw })
    .composite([{ input: Buffer.from(layer(mount + drawn.svg)) }, ...(picture ? [{ input: picture.data, raw: { width: picture.width, height: picture.height, channels: picture.channels }, ...at }] : [])])
    .removeAlpha()
    .raw()
    .toBuffer();
  const encode = (quality: number): Promise<Buffer> => sharp(card, { raw }).jpeg({ quality, mozjpeg: true }).toBuffer();
  let jpeg = await encode(84);
  for (const quality of [70, 55, 40, 25]) if (jpeg.length > PREVIEW_MAX_BYTES) jpeg = await encode(quality);
  return { jpeg, lines: drawn.lines };
}
