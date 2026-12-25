// Make the link-preview images ("share cards"), 1200x630: web/dist/share-card.png for the sign-in page, and
// web/dist/share-card-invite.png for invite links (/invite#<code>): "You're invited" with the family's name beneath.
//
//   npx tsx scripts/share-card.ts [--out <file>] [--invite-out <file>] [--title <text>] [--short <text>]
//
// --invite-out defaults to share-card-invite.png beside --out.
//
// The card carries the family's name, which the repository does not, so it is made at deploy time from
// infra/config.json (siteShortName, else siteTitle): the oak photograph (web/img/oaks.jpg) darkened,
// the name large in a serif face, and a small line beneath it. scripts/deploy.ts runs this after the web
// build (web/build.ts empties web/dist) and before `cdk diff`; infra/lib/site.ts adds the og:image tags
// only when the file exists. --title/--short override the config (for trying it out without it).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import sharp from 'sharp';
import { die, parseArgs, readConfigFile, REPO_ROOT } from './lib/common.ts';

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;
export const DEFAULT_OUT = join(REPO_ROOT, 'web', 'dist', 'share-card.png');
export const INVITE_FILE = 'share-card-invite.png';
export const INVITE_HEADLINE = 'You\u2019re invited';
const PHOTO = join(REPO_ROOT, 'web', 'img', 'oaks.jpg');

// the site's palette (top of web/css/site.css): ink for the veil, paper for the words, acorn for the rule
const INK = '#1d2820';
const PAPER = '#e6ebdf';
const ACORN = '#d9b657';
const SERIF = "Georgia, 'Times New Roman', 'Liberation Serif', serif";
const MARGIN = 100;
const MAX_TEXT_WIDTH = CARD_WIDTH - 2 * MARGIN;
/** The small line under the name, when the configuration gives none (`siteTagline`). */
export const TAGLINE = 'Family history · A private record, by invitation';

/** The small line at 34 px, or smaller when it is long, so that it stays between the margins. */
function tagText(tagline: string, y: number): string {
  const text = tagline.replace(/\s+/g, ' ').trim() || TAGLINE;
  let size = 34;
  while (size > 20 && lineWidth(text, size) > MAX_TEXT_WIDTH) size -= 1;
  return `<text x="${MARGIN}" y="${y}" font-family="${SERIF}" font-size="${size}" fill="${ACORN}">${escapeXml(text)}</text>`;
}

export const escapeXml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** A deliberately generous estimate of how wide a serif line is (a fallback face may be wider than Georgia). */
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

/** The text layer: a veil for contrast, the name, a gold rule, the small line. */
export function cardSvg(name: string, tagline = TAGLINE): string {
  const { lines, size } = fitName(name);
  const lead = Math.round(size * 1.12);
  const block = lead * (lines.length - 1);
  const baseline = 330 - block / 2; // first line's baseline; the block sits a little above the centre
  const ruleY = baseline + block + Math.round(size * 0.32) + 28;
  const tagY = ruleY + 64;
  const tspans = lines
    .map((l, i) => `<text x="${MARGIN}" y="${baseline + i * lead}" font-size="${size}">${escapeXml(l)}</text>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">
<defs><linearGradient id="v" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${INK}" stop-opacity="0.9"/><stop offset="1" stop-color="${INK}" stop-opacity="0.68"/></linearGradient></defs>
<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="url(#v)"/>
<g font-family="${SERIF}" fill="${PAPER}">${tspans}</g>
<rect x="${MARGIN}" y="${ruleY}" width="96" height="4" fill="${ACORN}"/>
${tagText(tagline, tagY)}
</svg>`;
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

/** The invite card's text layer: the same veil, "You're invited" large, the family's name beneath, the gold rule, a small line. */
export function inviteCardSvg(name: string, tagline = TAGLINE): string {
  const head = 132;
  const sub = fitSubName(name);
  const subLead = Math.round(sub.size * 1.18);
  const headY = 250 - (sub.lines.length - 1) * Math.round(subLead / 2);
  const subY = headY + Math.round(sub.size * 1.15) + 24;
  const ruleY = subY + subLead * (sub.lines.length - 1) + Math.round(sub.size * 0.32) + 30;
  const tagY = ruleY + 62;
  const subs = sub.lines.map((l, i) => `<text x="${MARGIN}" y="${subY + i * subLead}" font-size="${sub.size}">${escapeXml(l)}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">
<defs><linearGradient id="v" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${INK}" stop-opacity="0.9"/><stop offset="1" stop-color="${INK}" stop-opacity="0.68"/></linearGradient></defs>
<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="url(#v)"/>
<g font-family="${SERIF}" fill="${PAPER}"><text x="${MARGIN}" y="${headY}" font-size="${head}">${escapeXml(INVITE_HEADLINE)}</text></g>
<g font-family="${SERIF}" fill="${PAPER}" fill-opacity="0.92">${subs}</g>
<rect x="${MARGIN}" y="${ruleY}" width="96" height="4" fill="${ACORN}"/>
${tagText(tagline, tagY)}
</svg>`;
}

/** The finished PNG: the main card, or with `invite` the card of an invite link. */
export async function renderCard(name: string, opts: { invite?: boolean; tagline?: string } = {}): Promise<Buffer> {
  if (!existsSync(PHOTO)) throw new Error(`${PHOTO} is missing`);
  return sharp(readFileSync(PHOTO))
    .resize(CARD_WIDTH, CARD_HEIGHT, { fit: 'cover', position: 'centre' })
    .composite([{ input: Buffer.from(opts.invite ? inviteCardSvg(name, opts.tagline) : cardSvg(name, opts.tagline)) }])
    // a palette PNG: link-preview fetchers skip large images, and a photograph as a full-colour PNG is over a megabyte
    .png({ compressionLevel: 9, palette: true, quality: 85, effort: 10 })
    .toBuffer();
}

/** What the card says: --short, else --title, else the config's siteShortName, else its siteTitle. */
export function cardName(flags: Record<string, string | true>, config: unknown): string {
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const raw = config && typeof config === 'object' ? (config as Record<string, unknown>) : {};
  const flag = (k: string): string => str(flags[k]);
  return flag('short') || flag('title') || str(raw.siteShortName) || str(raw.siteTitle) || 'Family history';
}

async function main(): Promise<void> {
  const { flags } = parseArgs(process.argv.slice(2));
  const out = typeof flags.out === 'string' ? resolve(flags.out) : DEFAULT_OUT;
  const overridden = typeof flags.short === 'string' || typeof flags.title === 'string';
  const config = overridden ? {} : readConfigFile();
  const name = cardName(flags, config);
  // --tagline, else the config's siteTagline, else the built-in line
  const fromConfig = config && typeof config === 'object' ? (config as Record<string, unknown>).siteTagline : undefined;
  const tagline = typeof flags.tagline === 'string' ? flags.tagline : typeof fromConfig === 'string' && fromConfig.trim() ? fromConfig.trim() : undefined;
  const inviteOut = typeof flags['invite-out'] === 'string' ? resolve(flags['invite-out']) : join(dirname(out), INVITE_FILE);
  mkdirSync(dirname(out), { recursive: true });
  mkdirSync(dirname(inviteOut), { recursive: true });
  writeFileSync(out, await renderCard(name, { tagline }));
  writeFileSync(inviteOut, await renderCard(name, { invite: true, tagline }));
  console.log(`share card: ${out}`);
  console.log(`invite card: ${inviteOut}`);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main().catch((e: unknown) => die(e instanceof Error ? e.message : String(e)));
}
