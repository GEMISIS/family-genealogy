/* Turn the researchers' downloaded images into the site's photo files.

   usage: npx tsx tools/photos.ts [--workspace <dir>]   (after tools/build.ts has written research/_raw-photos.json)
   Reads:  research/_raw-photos.json, photos/original/*, photos/overrides.json (optional)
   Writes: site/p/<hash>.jpg (each image), site/p/a<hash>.jpg (portrait crops),
           photos/manifest.json, photos/_contact-*.jpg (review sheets)

   overrides.json: { "<media id>": { "skip": true | "hidden": true | "crop": [x0,y0,x1,y1] (fractions) |
                                     "avatarFor": "person-id" | null | "caption": "...", "people": [...] , ... } }
   Portrait crops: a "crop" in overrides.json is used exactly; a "precropped" image is used whole; otherwise
   the square is chosen without knowing where the face is (see `portraitBox`). Look at
   photos/_contact-avatars-*.jpg after a run and add a "crop" for any portrait it got wrong. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { OverlayOptions, Sharp } from 'sharp';
import { insideOf, within } from './lib/inside.ts';
import { readJson, writeJson } from './lib/json-out.ts';
import { uniqueMediaIds } from './lib/media-ids.ts';
import type { CropBox, ManifestEntry, PhotoEntry, PhotoOverride, RawPhoto } from './lib/photo-types.ts';
import { resolve } from './lib/workspace.ts';

const ws = resolve();
const ROOT = ws.workspace;
// every path in the data is relative to the workspace, and may not lead out of it (tools/lib/inside.ts)
const at = (...parts: string[]): string => insideOf(ROOT, ...parts);

const raw = readJson<RawPhoto[]>(at('research/_raw-photos.json'), []);
const over = readJson<Record<string, PhotoOverride>>(at('photos/overrides.json'), {});
const entries: PhotoEntry[] = [];

// the photographs that were already in the first tree (the family's own library and earlier finds): family config, "basePhotos":
// [{id, src, people, kind, caption, year?, credit?, page_url?, rights?, avatarFor?, precropped?, hidden?}]
for (const e of ws.config.basePhotos) entries.push({ ...e });

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const baseName = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
/** The name without its extension ("a.b.jpg" -> "a.b"; ".hidden" has none). */
function stem(name: string): string {
  const dot = name.lastIndexOf('.');
  for (let i = 0; i < dot; i++) if (name[i] !== '.') return name.slice(0, dot);
  return name;
}

for (const ph of raw) {
  const f = ph.file ?? '';
  let src = path.join('research', ph.branch, f);
  if (within(ROOT, src) === null) {
    console.log('not in the workspace, left out', src);
    continue;
  }
  if (!fs.existsSync(at(src))) {
    const alt = path.join('research', ph.branch, 'photos', baseName(f));
    if (within(ROOT, alt) !== null && fs.existsSync(at(alt))) src = alt;
    else {
      console.log('missing file', src);
      continue;
    }
  }
  const mid = ph.branch.replace(/^_+|_+$/g, '').split('-')[0] + '--' + slug(stem(baseName(f)));
  const e: PhotoEntry = {
    id: mid, src, people: ph.people ?? [], kind: ph.kind ?? 'document', caption: ph.caption ?? '',
    year: String(ph.year || ''), credit: ph.credit ?? '', page_url: ph.page_url ?? '', rights: ph.rights ?? '',
    face_hint: ph.face_hint ?? '', conf: ph.identity_confidence ?? '',
  };
  if (e.kind === 'portrait' && e.people!.length === 1 && (e.conf === 'high' || e.conf === 'medium')) e.avatarFor = e.people![0];
  entries.push(e);
}

for (const e of entries) {
  const o = over[e.id];
  if (o) Object.assign(e, o);
}
for (const [mid, o] of Object.entries(over)) {   // entries that exist only in overrides (hand-added files)
  if (o.src && !entries.some((e) => e.id === mid)) entries.push({ id: mid, people: [], kind: 'document', caption: '', ...o });
}

// ---- images ---------------------------------------------------------------------------------------------
/** An image in memory: upright, 8-bit RGB, transparency already flattened onto white. */
interface Picture {
  data: Buffer;
  width: number;
  height: number;
  channels: 1 | 2 | 3 | 4;
}

const picture = (p: Picture): Sharp => sharp(p.data, { raw: { width: p.width, height: p.height, channels: p.channels } });

async function openRgb(file: string): Promise<Picture> {
  // autoOrient: turned the way its EXIF orientation says; flatten: transparent areas become white, not black
  const { data, info } = await sharp(file).autoOrient().flatten({ background: '#ffffff' }).toColourspace('srgb').raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

/** The size an image gets when it is shrunk to fit inside maxW x maxH (never enlarged). The manifest records
    it, and site/data/media.json is built from the manifest, so the rounding is spelled out here instead of
    being left to the resizer: of the two whole numbers either side of the exact value, the one that keeps
    the proportions closest (the lower one on a tie), and never less than 1. */
function fitWithin(width: number, height: number, maxW: number, maxH: number): [number, number] {
  if (maxW >= width && maxH >= height) return [width, height];
  const aspect = width / height;
  const closest = (exact: number, error: (n: number) => number): number => {
    const lo = Math.floor(exact), hi = Math.ceil(exact);
    return Math.max(error(lo) <= error(hi) ? lo : hi, 1);
  };
  if (maxW / maxH >= aspect) return [closest(maxH * aspect, (n) => Math.abs(aspect - n / maxH)), maxH];
  return [maxW, closest(maxW / aspect, (n) => (n === 0 ? 0 : Math.abs(aspect - maxW / n)))];
}

async function shrink(p: Picture, maxW: number, maxH: number, kernel: 'lanczos3' | 'cubic'): Promise<Picture> {
  const [width, height] = fitWithin(p.width, p.height, maxW, maxH);
  if (width === p.width && height === p.height) return p;
  const data = await picture(p).resize(width, height, { fit: 'fill', kernel }).raw().toBuffer();
  return { data, width, height, channels: p.channels };
}

/** A box in pixels: left, top, right, bottom. */
type Box = [number, number, number, number];

const AVATAR = 240;

/** The square of a portrait to show as someone's round picture, when nobody has chosen one by hand.
    Three steps, settled by looking at every portrait in the family's own set:
    1. a plain margin (the paper around a printed plate, the white of a scanned page) is left out;
    2. what remains, if it is clearly taller than wide, gives its top square (a little below the top edge):
       a head-and-shoulders portrait has the face there, and "the most interesting part" of one is as often
       the collar and tie as the face;
    3. otherwise sharp's attention strategy chooses where along the longer side the square sits (skin tones,
       strong edges, saturated colour).
    None of this knows where a face is or how large: a small figure in a wide scene stays small. Those need
    a "crop" in photos/overrides.json. */
async function portraitBox(p: Picture): Promise<Box> {
  let left = 0, top = 0, width = p.width, height = p.height;
  try {
    const { info } = await picture(p).trim({ threshold: 28 }).raw().toBuffer({ resolveWithObject: true });
    // (a "margin" that is most of the picture is a plain studio backdrop, not paper: keep it)
    if (info.width > p.width * 0.3 && info.height > p.height * 0.3) {
      left = -(info.trimOffsetLeft ?? 0);
      top = -(info.trimOffsetTop ?? 0);
      width = info.width;
      height = info.height;
    }
  } catch {
    // nothing but margin: use the whole image
  }
  const side = Math.min(width, height);
  if (height > width * 1.15) {
    const y0 = top + Math.min(height - side, Math.round(height * 0.04));
    return [left, y0, left + side, y0 + side];
  }
  const scale = AVATAR / side;
  const { info } = await picture(p).extract({ left, top, width, height })
    .resize(AVATAR, AVATAR, { fit: 'cover', position: sharp.strategy.attention }).raw().toBuffer({ resolveWithObject: true });
  // cropOffsetLeft/Top: where the square sits in the shrunken image (zero or negative)
  const x0 = left + Math.min(Math.max(Math.round(-(info.cropOffsetLeft ?? 0) / scale), 0), width - side);
  const y0 = top + Math.min(Math.max(Math.round(-(info.cropOffsetTop ?? 0) / scale), 0), height - side);
  return [x0, y0, x0 + side, y0 + side];
}

/** That part of the picture as a 240 x 240 square (a box that is not square is squeezed into one, as a manual crop always was). */
async function avatarFrom(p: Picture, box: Box): Promise<Picture> {
  const left = Math.min(Math.max(Math.trunc(box[0]), 0), p.width - 1), top = Math.min(Math.max(Math.trunc(box[1]), 0), p.height - 1);
  const right = Math.min(Math.max(Math.trunc(box[2]), left + 1), p.width), bottom = Math.min(Math.max(Math.trunc(box[3]), top + 1), p.height);
  const data = await picture(p).extract({ left, top, width: right - left, height: bottom - top })
    .resize(AVATAR, AVATAR, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
  return { data, width: AVATAR, height: AVATAR, channels: p.channels };
}

/** Python-style truth: '', 0, null, [] and {} all count as "not given". */
function given(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (v && typeof v === 'object') return Object.keys(v).length > 0;
  return Boolean(v);
}

type SheetItem = [label: string, image: Picture, note: string];

// ---- review sheets --------------------------------------------------------------------------------------
const xml = (s: string): string =>
  Array.from(s).slice(0, 30).join('').replace(/[^\t\n\r\x20-\ud7ff\ue000-\ufffd]/g, '')
    .replace(/[&<>]/g, (ch) => (ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : '&gt;'));

async function sheet(items: SheetItem[], file: string, cell = 200, cols = 8): Promise<void> {
  if (!items.length) return;
  const rows = Math.floor((items.length + cols - 1) / cols);
  const width = cols * cell, height = rows * (cell + 28);
  const layers: OverlayOptions[] = [];
  const text: string[] = [];
  for (const [i, [label, im, note]] of items.entries()) {
    const t = await shrink(im, cell - 6, cell - 6, 'cubic');
    const x = (i % cols) * cell, y = Math.floor(i / cols) * (cell + 28);
    layers.push({
      input: t.data, raw: { width: t.width, height: t.height, channels: t.channels },
      left: x + Math.floor((cell - t.width) / 2), top: y + Math.floor((cell - t.height) / 2),
    });
    text.push(`<text x="${x + 4}" y="${y + cell + 10}" fill="#ffffff">${xml(label)}</text>`,
      `<text x="${x + 4}" y="${y + cell + 23}" fill="#ffc85a">${xml(note)}</text>`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Helvetica, Arial, sans-serif" font-size="10">${text.join('')}</svg>`;
  layers.push({ input: Buffer.from(svg), left: 0, top: 0 });
  await sharp({ create: { width, height, channels: 3, background: { r: 30, g: 30, b: 30 } } }).composite(layers)
    .jpeg({ quality: 80 }).toFile(file);
}

// ---- the run ---------------------------------------------------------------------------------------------
async function main(): Promise<void> {
  fs.rmSync(at('site/p'), { recursive: true, force: true });
  fs.mkdirSync(at('site/p'), { recursive: true });
  // served names are short and stable (a hash of the media id) so a republish only sends what changed
  const short = (key: string): string => crypto.createHash('md5').update(key, 'utf8').digest('hex').slice(0, 7);
  const thumbs = new Map<string, Picture>();
  const manifest: ManifestEntry[] = [];
  const avatars: SheetItem[] = [];
  const usedAvatars = new Set<string>();
  /* one id for each picture of the manifest: the research may list one file twice, or two files may make one slug
     (tools/lib/media-ids.ts); the later gets `<id>--2`, and an override written for that id applies to it */
  const unique = uniqueMediaIds();
  let renamed = 0;

  for (const listed of entries) {
    let e = listed;
    if (given(e.skip)) continue;
    let im: Picture;
    try {
      im = await openRgb(at(e.src ?? ''));
    } catch (ex) {
      console.log('cannot open', e.src, ex instanceof Error ? ex.message : String(ex));
      continue;
    }
    if (Math.min(im.width, im.height) < 90) {
      console.log('too small', e.src, `(${im.width}, ${im.height})`);
      continue;
    }
    const id = unique(e.id);
    if (id !== e.id) {
      renamed++;
      e = { ...e, ...(over[id] ?? {}), id };
    }
    const doc = e.kind === 'document' || e.kind === 'newspaper';
    const full = doc ? await shrink(im, 1500, 1700, 'lanczos3') : await shrink(im, 1150, 1150, 'lanczos3');
    const fn = `p/${short(e.id)}.jpg`;
    await picture(full).jpeg({ quality: doc ? 80 : 78, optimiseCoding: true, progressive: true }).toFile(at('site', fn));
    thumbs.set(e.id, await shrink(im, 240, 240, 'cubic'));
    const m: ManifestEntry = {
      id: e.id, file: fn, w: full.width, h: full.height, people: e.people === undefined ? [] : e.people,
      kind: e.kind === undefined ? 'document' : e.kind, caption: e.caption === undefined ? '' : e.caption,
    };
    if (given(e.year)) m.year = e.year;
    if (given(e.credit)) m.credit = e.credit;
    if (given(e.page_url)) m.page_url = e.page_url;
    if (given(e.rights)) m.rights = e.rights;
    if (given(e.hidden)) m.hidden = 1;
    const av = e.avatarFor;
    if (av && !usedAvatars.has(av)) {
      let box: Box, how: string;
      if (given(e.crop)) {
        const [x0, y0, x1, y1] = e.crop as CropBox;
        box = [x0 * im.width, y0 * im.height, x1 * im.width, y1 * im.height];
        how = 'manual';
      } else if (given(e.precropped)) {
        box = [0, 0, im.width, im.height];
        how = 'pre';
      } else {
        box = await portraitBox(im);
        how = 'auto';
      }
      const a = await avatarFrom(im, box);
      const afn = `p/a${short(av)}.jpg`;
      await picture(a).jpeg({ quality: 82, optimiseCoding: true }).toFile(at('site', afn));
      m.avatarFor = av;
      m.avatar = afn;
      usedAvatars.add(av);
      avatars.push([av, a, how]);
    }
    manifest.push(m);
  }

  writeJson(at('photos/manifest.json'), manifest, { indent: 1 });

  for (let i = 0; i < avatars.length; i += 48) await sheet(avatars.slice(i, i + 48), at(`photos/_contact-avatars-${i / 48 + 1}.jpg`));
  const alls: SheetItem[] = manifest.map((m) => [m.id, thumbs.get(m.id)!, m.kind + ' ' + Array.from(m.people.join(',')).slice(0, 22).join('')]);
  for (let i = 0; i < alls.length; i += 40) await sheet(alls.slice(i, i + 40), at(`photos/_contact-all-${i / 40 + 1}.jpg`), 240, 8);
  if (renamed) console.log(`${renamed} picture(s) share an id with an earlier one (one file listed twice, or two names that make one id): kept as <id>--<n>`);
  console.log(`media ${manifest.length} · avatars ${avatars.length} · portrait crops: ${avatars.filter(([, , how]) => how === 'auto').length} chosen automatically, ${avatars.filter(([, , how]) => how !== 'auto').length} set by hand`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
