/**
 * What every link-preview card is made of: the darkened photograph of the oaks, the site's colours, and its
 * type. Used by the card of a share link (share-card.ts, in the image function) and by the site's own cards,
 * which the deployment draws (scripts/share-card.ts), so that they plainly belong together.
 *
 * The files are in services/api/assets/card: the photograph (web/img/oaks.jpg at the size of a card) and two
 * fonts, each with its licence (SIL Open Font License) beside it. The stack copies the folder next to the image
 * function's bundle (infra/lib/family-history-stack.ts), and nothing is fetched when a card is made.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { Face, Type } from './font-outline.ts';
import { CARD_HEIGHT, CARD_WIDTH } from './share-tags.ts';

// the site's palette (top of web/css/site.css): ink for the veil, paper for the words, acorn for the rule
export const INK = '#1d2820';
export const PAPER = '#e6ebdf';
export const ACORN = '#d9b657';

const PHOTO = 'oaks.jpg';
/** The site's own faces: the headings' (`--display`) and the text's (`--body`). Each stands in for characters the other lacks. */
const FONTS = { display: join('fonts', 'IMFellEnglish-Regular.ttf'), body: join('fonts', 'SourceSerif4-Regular.ttf') } as const;

/** Beside the bundle on Lambda; in the repository when run from the source. */
const PLACES = [join(import.meta.dirname, 'card'), join(import.meta.dirname, '..', '..', 'assets', 'card')];
/** Null for a file that is not there or cannot be read: what a card is missing never stops it, nor the function. */
const read = (name: string): Buffer | null => {
  try {
    const dir = PLACES.find((d) => existsSync(join(d, name)));
    return dir ? readFileSync(join(dir, name)) : null;
  } catch {
    return null;
  }
};

export const escapeXml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export interface CardType {
  display: Type;
  body: Type;
}
let type: CardType | null | undefined;
/** The type, read once. Null when either font is missing or unreadable: a card is then made without words. */
export function cardType(): CardType | null {
  if (type !== undefined) return type;
  try {
    const [display, body] = [read(FONTS.display), read(FONTS.body)].map((b) => (b ? new Face(b) : null));
    type = display && body ? { display: new Type([display, body]), body: new Type([body, display]) } : null;
  } catch {
    type = null;
  }
  return type;
}

/** What was found, for the log at a cold start: names of our own files and numbers. */
export function cardFiles(): { photo: boolean; fonts: { file: string; characters: number }[]; words: boolean } {
  const fonts = Object.values(FONTS).map((file) => {
    try {
      const b = read(file);
      return { file, characters: b ? new Face(b).characters : 0 };
    } catch {
      return { file, characters: 0 };
    }
  });
  return { photo: read(PHOTO) !== null, fonts, words: cardType() !== null };
}

/** One line of text as a shape. The words stand beside it as a label, for whoever reads the SVG. */
export const line = (t: Type, text: string, x: number, y: number, size: number, fill: string, opacity = 1): string =>
  `<path aria-label="${escapeXml(text)}" fill="${fill}"${opacity < 1 ? ` fill-opacity="${opacity}"` : ''} d="${t.path(text, x, y, size)}"/>`;

/** The gold rule between a title and what stands under it. */
export const rule = (x: number, y: number): string => `<rect x="${x}" y="${y}" width="96" height="4" fill="${ACORN}"/>`;

export const layer = (inner: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">${inner}</svg>`;

/** The veil over the photograph: darker on the left, where the words begin. */
const VEIL = `<defs><linearGradient id="v" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${INK}" stop-opacity="0.9"/><stop offset="1" stop-color="${INK}" stop-opacity="0.68"/></linearGradient></defs><rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="url(#v)"/>`;

export interface Pixels {
  data: Buffer;
  width: number;
  height: number;
  channels: 3;
}
let back: Promise<Pixels> | undefined;
/** The photograph under its veil, made once and kept (2 MB). Without the photograph: plain ink. */
export function cardBackground(): Promise<Pixels> {
  back ??= (async () => {
    const photo = read(PHOTO);
    const base = photo ? sharp(photo).resize(CARD_WIDTH, CARD_HEIGHT, { fit: 'cover', position: 'centre' }) : sharp({ create: { width: CARD_WIDTH, height: CARD_HEIGHT, channels: 3, background: INK } });
    const { data } = await base.composite([{ input: Buffer.from(layer(VEIL)) }]).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, width: CARD_WIDTH, height: CARD_HEIGHT, channels: 3 as const };
  })();
  return back;
}
