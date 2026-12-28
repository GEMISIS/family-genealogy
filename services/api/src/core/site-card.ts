/**
 * The pictures a link to the site shows in a message, for its own address and for an invite link: the oak photograph
 * darkened, the family's name large, and a small line beneath it. scripts/share-card.ts draws them before a deploy; a
 * self-hosted site draws them when they are first asked for (disk/shell.ts). In the look of a share link's card (card-art.ts).
 */
import sharp from 'sharp';
import { ACORN, PAPER, cardBackground, cardType, layer, line, rule, type CardType } from './card-art.ts';
import { CARD_WIDTH } from './share-tags.ts';

export const INVITE_HEADLINE = 'You\u2019re invited';

const MARGIN = 100;
const MAX_TEXT_WIDTH = CARD_WIDTH - 2 * MARGIN;
/** The small line under the name, when the configuration gives none (`siteTagline`). */
export const TAGLINE = 'Family history · A private record, by invitation';

/** The small line at 34 px, or smaller when it is long, so that it stays between the margins. */
function tagText(tagline: string, y: number): string {
  const text = tagline.replace(/\s+/g, ' ').trim() || TAGLINE;
  let size = 34;
  while (size > 20 && lineWidth(text, size) > MAX_TEXT_WIDTH) size -= 1;
  return line(type().body, text, MARGIN, y, size, ACORN);
}

/** The fonts are in the repository: without them there is no card to make. */
function type(): CardType {
  const t = cardType();
  if (!t) throw new Error('the fonts in services/api/assets/card/fonts are missing or unreadable');
  return t;
}

/** A deliberately generous estimate of how wide a serif line is (the face is narrower). */
const lineWidth = (text: string, size: number): number => text.length * size * 0.52;

/** Greedy word wrap to the widest line that fits at this size; a word too long for a line stays whole. */
function wrap(words: string[], size: number): string[] {
  const lines: string[] = [];
  for (const w of words) {
    const last = lines.length - 1;
    if (last >= 0 && lineWidth(lines[last] + ' ' + w, size) <= MAX_TEXT_WIDTH) lines[last] += ' ' + w;
    else lines.push(w);
  }
  return lines;
}

/** The name in up to three lines at the largest size that fits between the margins (fewer lines allow bigger type). */
export function fitName(name: string): { lines: string[]; size: number } {
  const text = name.replace(/\s+/g, ' ').trim() || 'Family history';
  const words = text.split(' ');
  const biggest = [150, 120, 96]; // by number of lines
  for (let size = 150; size >= 40; size -= 2) {
    const lines = wrap(words, size);
    if (lines.length <= 3 && size <= biggest[lines.length - 1]! && lines.every((l) => lineWidth(l, size) <= MAX_TEXT_WIDTH)) return { lines, size };
  }
  // one enormous word, or a very long name: the smallest size, clipped at the edge rather than overflowing the card
  return { lines: [text], size: Math.max(24, Math.floor(MAX_TEXT_WIDTH / (text.length * 0.52))) };
}

/** The words, for the darkened photograph: the name, a gold rule, the small line. */
export function cardSvg(name: string, tagline = TAGLINE): string {
  const { lines, size } = fitName(name);
  const lead = Math.round(size * 1.12);
  const block = lead * (lines.length - 1);
  const baseline = 330 - block / 2; // first line's baseline; the block sits a little above the centre
  const ruleY = baseline + block + Math.round(size * 0.32) + 28;
  const tagY = ruleY + 64;
  const names = lines.map((l, i) => line(type().display, l, MARGIN, baseline + i * lead, size, PAPER)).join('');
  return layer(names + rule(MARGIN, ruleY) + tagText(tagline, tagY));
}

/** The family's name beneath the headline of the invite card: up to two lines, at most 72 px. */
export function fitSubName(name: string): { lines: string[]; size: number } {
  const text = name.replace(/\s+/g, ' ').trim() || 'Family history';
  const words = text.split(' ');
  for (let size = 72; size >= 32; size -= 2) {
    const lines = wrap(words, size);
    if (lines.length <= 2 && lines.every((l) => lineWidth(l, size) <= MAX_TEXT_WIDTH)) return { lines, size };
  }
  return { lines: [text], size: Math.max(20, Math.floor(MAX_TEXT_WIDTH / (text.length * 0.52))) };
}

/** The invite card's words: "You're invited" large, the family's name beneath, the gold rule, a small line. */
export function inviteCardSvg(name: string, tagline = TAGLINE): string {
  const head = 132;
  const sub = fitSubName(name);
  const subLead = Math.round(sub.size * 1.18);
  const headY = 250 - (sub.lines.length - 1) * Math.round(subLead / 2);
  const subY = headY + Math.round(sub.size * 1.15) + 24;
  const ruleY = subY + subLead * (sub.lines.length - 1) + Math.round(sub.size * 0.32) + 30;
  const tagY = ruleY + 62;
  const subs = sub.lines.map((l, i) => line(type().display, l, MARGIN, subY + i * subLead, sub.size, PAPER, 0.92)).join('');
  return layer(line(type().display, INVITE_HEADLINE, MARGIN, headY, head, PAPER) + subs + rule(MARGIN, ruleY) + tagText(tagline, tagY));
}

/** The finished PNG: the main card, or with `invite` the card of an invite link. */
export async function renderCard(name: string, opts: { invite?: boolean; tagline?: string } = {}): Promise<Buffer> {
  const { data, ...raw } = await cardBackground();
  return sharp(data, { raw })
    .composite([{ input: Buffer.from(opts.invite ? inviteCardSvg(name, opts.tagline) : cardSvg(name, opts.tagline)) }])
    // a palette PNG: link-preview fetchers skip large images, and a photograph as a full-colour PNG is over a megabyte
    .png({ compressionLevel: 9, palette: true, quality: 85, effort: 10 })
    .toBuffer();
}
