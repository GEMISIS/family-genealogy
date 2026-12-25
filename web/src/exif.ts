/* What a photo says about itself: when it was taken and where, read from its EXIF block so the upload form can
   prefill "when" and "where". No dependencies and nothing from Node: it runs in the browser on a file the person
   just picked.

   Containers: JPEG (APP1 "Exif"), PNG (`eXIf`), WebP (RIFF `EXIF`) and HEIC/HEIF/AVIF (ISO BMFF: `meta` →
   `iinf` finds the item of type `Exif`, `iloc` says where its bytes are). For HEIC only `construction_method` 0
   and a single extent are understood; any other variant answers {} rather than a guess.

   The file is untrusted. Every read is bounds-checked (a failed read is -1), every walk has a cap, nothing follows
   an offset more than once (the only pointers followed are the two fixed ones out of IFD0), and nothing throws:
   what cannot be read is {}. Dates are the camera's own clock with no zone; values that cannot be true (year before
   photography, month 13, the all-zero date, a position past the poles, 0,0) are dropped. */

export interface PhotoFacts {
  /** When the picture was taken, from the camera's own clock (no time zone): parts that are present and plausible. */
  taken?: { year: number; month?: number; day?: number };
  /** Where, in decimal degrees (WGS 84), when the file carries a position. */
  place?: { lat: number; lon: number };
}

/** How much of the front of a file is read: JPEG, PNG and WebP keep their metadata at the head. */
const HEAD = 256 * 1024;
/** The most an HEIC `Exif` item may be, which is fetched from wherever `iloc` says it lies. */
const ITEM_MAX = 4 * 1024 * 1024;
const FIRST_YEAR = 1826; // the earliest photograph

type Bytes = Uint8Array;

/** An unsigned integer of `n` bytes at `o`, or -1 when it does not lie wholly inside `b` (or is beyond 2^48). */
function uint(b: Bytes, o: number, n: number, little = false): number {
  if (!Number.isInteger(o) || o < 0 || n < 0 || o + n > b.length) return -1;
  let v = 0;
  for (let i = 0; i < n; i++) v = v * 256 + b[little ? o + n - 1 - i : o + i];
  return v > 2 ** 48 ? -1 : v;
}
/** Four characters at `o` ('' when out of range). */
function tag4(b: Bytes, o: number): string {
  return o >= 0 && o + 4 <= b.length ? String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]) : '';
}
function startsWith(b: Bytes, s: string, at = 0): boolean {
  if (at < 0 || at + s.length > b.length) return false;
  for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
  return true;
}

/* ------------------------------------------------------------------ TIFF */

interface Entry { type: number; count: number; at: number }
const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
const IFD_ENTRIES_MAX = 512;

/** The entries of the IFD at `off`, by tag; an entry whose value would lie outside the data is left out. */
function readIfd(d: Bytes, off: number, le: boolean): Map<number, Entry> {
  const out = new Map<number, Entry>();
  const n = uint(d, off, 2, le);
  if (n < 0) return out;
  for (let i = 0; i < Math.min(n, IFD_ENTRIES_MAX); i++) {
    const e = off + 2 + i * 12;
    const tag = uint(d, e, 2, le), type = uint(d, e + 2, 2, le), count = uint(d, e + 4, 4, le);
    if (tag < 0 || type < 0 || count < 0) break; // ran off the end
    const sz = TYPE_SIZE[type];
    if (!sz) continue;
    const size = count * sz;
    const at = size <= 4 ? e + 8 : uint(d, e + 8, 4, le);
    if (at < 0 || at + size > d.length || out.has(tag)) continue;
    out.set(tag, { type, count, at });
  }
  return out;
}
function ascii(d: Bytes, e: Entry | undefined): string {
  if (!e || e.type !== 2) return '';
  let s = '';
  for (let i = 0; i < Math.min(e.count, 64) && d[e.at + i] !== 0; i++) s += String.fromCharCode(d[e.at + i]);
  return s;
}
/** "YYYY:MM:DD hh:mm:ss" → the plausible parts; undefined when not even the year is. */
function parseDate(s: string): PhotoFacts['taken'] {
  const m = /^\s*(\d{4})[:\-.](\d{2})[:\-.](\d{2})/.exec(s);
  if (!m) return undefined;
  const year = +m[1], month = +m[2], day = +m[3];
  if (year < FIRST_YEAR || year > new Date().getFullYear() + 1) return undefined;
  if (month < 1 || month > 12) return { year };
  if (day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return { year, month };
  return { year, month, day };
}
/** One coordinate: degrees, minutes, seconds as rationals, and a hemisphere letter → signed decimal degrees. */
function coordinate(d: Bytes, le: boolean, ref: Entry | undefined, val: Entry | undefined, minus: string, plus: string, limit: number): number | undefined {
  const r = ascii(d, ref).charAt(0).toUpperCase();
  if (!val || val.type !== 5 || val.count < 1 || val.count > 3 || (r !== minus && r !== plus)) return undefined;
  let deg = 0;
  for (let i = 0; i < val.count; i++) {
    const num = uint(d, val.at + i * 8, 4, le), den = uint(d, val.at + i * 8 + 4, 4, le);
    if (num < 0 || den <= 0) return undefined;
    deg += num / den / 60 ** i;
  }
  if (!Number.isFinite(deg) || deg > limit) return undefined;
  return r === minus ? -deg : deg;
}

/** The facts in a TIFF structure (the EXIF block without its "Exif\0\0" lead-in). */
function parseTiff(d: Bytes): PhotoFacts {
  if (startsWith(d, 'Exif\0\0')) d = d.subarray(6);
  const le = startsWith(d, 'II') ? true : startsWith(d, 'MM') ? false : null;
  if (le === null || uint(d, 2, 2, le) !== 42) return {};
  const ifd0Off = uint(d, 4, 4, le);
  if (ifd0Off < 8) return {};
  const ifd0 = readIfd(d, ifd0Off, le);
  const seen = new Set([ifd0Off]); // each IFD is read once: a pointer back at one already read is ignored
  const sub = (tag: number): Map<number, Entry> => {
    const e = ifd0.get(tag), off = e && e.type === 4 ? uint(d, e.at, 4, le) : -1;
    if (off < 8 || seen.has(off)) return new Map();
    seen.add(off);
    return readIfd(d, off, le);
  };
  const exif = sub(0x8769), gps = sub(0x8825);
  const facts: PhotoFacts = {};
  for (const e of [exif.get(0x9003), exif.get(0x9004), ifd0.get(0x0132)]) {
    const taken = parseDate(ascii(d, e));
    if (taken) { facts.taken = taken; break; }
  }
  const lat = coordinate(d, le, gps.get(1), gps.get(2), 'S', 'N', 90);
  const lon = coordinate(d, le, gps.get(3), gps.get(4), 'W', 'E', 180);
  if (lat !== undefined && lon !== undefined && (lat !== 0 || lon !== 0)) facts.place = { lat, lon };
  return facts;
}

/* ------------------------------------------------------------------ containers */

function fromJpeg(b: Bytes): PhotoFacts {
  let p = 2;
  for (let n = 0; n < 64 && p + 4 <= b.length; n++) {
    if (b[p] !== 0xff) return {};
    const m = b[p + 1];
    if (m === 0xff) { p++; continue; } // fill byte
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { p += 2; continue; } // no length
    if (m === 0xda || m === 0xd9) return {}; // image data or end: no Exif before it
    const len = uint(b, p + 2, 2);
    if (len < 2) return {};
    if (m === 0xe1 && startsWith(b, 'Exif\0\0', p + 4)) {
      const facts = parseTiff(b.subarray(p + 4, Math.min(p + 2 + len, b.length)));
      if (facts.taken || facts.place) return facts;
    }
    p += 2 + len;
  }
  return {};
}
function fromPng(b: Bytes): PhotoFacts {
  let p = 8;
  for (let n = 0; n < 256; n++) {
    const len = uint(b, p, 4);
    if (len < 0 || p + 8 > b.length) return {};
    if (tag4(b, p + 4) === 'eXIf') return parseTiff(b.subarray(p + 8, Math.min(p + 8 + len, b.length)));
    p += 12 + len;
  }
  return {};
}
function fromWebp(b: Bytes): PhotoFacts {
  let p = 12;
  for (let n = 0; n < 64; n++) {
    const len = uint(b, p + 4, 4, true);
    if (len < 0) return {};
    if (tag4(b, p) === 'EXIF') return parseTiff(b.subarray(p + 8, Math.min(p + 8 + len, b.length)));
    p += 8 + len + (len & 1);
  }
  return {};
}

interface Box { type: string; body: number; end: number }
/** The boxes lying side by side in `b[start, end)`; a box that claims more than is there is cut at `end`. */
function boxes(b: Bytes, start: number, end: number, cap = 64): Box[] {
  const out: Box[] = [];
  let p = start;
  while (out.length < cap && p + 8 <= end) {
    let size = uint(b, p, 4), head = 8;
    if (size === 1) { size = uint(b, p + 8, 8); head = 16; } else if (size === 0) size = end - p;
    if (size < head) break;
    out.push({ type: tag4(b, p + 4), body: p + head, end: Math.min(p + size, end) });
    p += size;
  }
  return out;
}
/** Where the `Exif` item's bytes lie in the file (absolute), if `meta` says so in a form that is understood. */
function locateHeicExif(b: Bytes): { offset: number; length: number } | null {
  const meta = boxes(b, 0, b.length, 32).find((x) => x.type === 'meta');
  if (!meta) return null;
  const kids = boxes(b, meta.body + 4, meta.end); // `meta` is a full box: 4 bytes of version and flags first
  const iinf = kids.find((x) => x.type === 'iinf'), iloc = kids.find((x) => x.type === 'iloc');
  if (!iinf || !iloc) return null;

  // iinf: the id of the first item whose type is 'Exif' (infe versions 2 and 3 carry the type)
  const iv = b[iinf.body];
  const infeStart = iinf.body + 4 + (iv === 0 ? 2 : 4);
  let exifId = -1;
  for (const e of boxes(b, infeStart, iinf.end, 2048)) {
    const v = b[e.body];
    if (e.type !== 'infe' || (v !== 2 && v !== 3)) continue;
    const idSize = v === 2 ? 2 : 4, id = uint(b, e.body + 4, idSize);
    if (id >= 0 && tag4(b, e.body + 4 + idSize + 2) === 'Exif') { exifId = id; break; }
  }
  if (exifId < 0) return null;

  // iloc: versions 0–2; the item must be in the file itself (construction_method 0) in a single extent
  const v = b[iloc.body];
  if (v > 2) return null;
  const sizes = [b[iloc.body + 4] >> 4, b[iloc.body + 4] & 15, b[iloc.body + 5] >> 4, v === 0 ? 0 : b[iloc.body + 5] & 15];
  if (sizes.some((s) => s !== 0 && s !== 4 && s !== 8)) return null;
  const [offSize, lenSize, baseSize, idxSize] = sizes;
  const idWidth = v < 2 ? 2 : 4;
  let p = iloc.body + 6;
  const count = uint(b, p, idWidth);
  p += idWidth;
  for (let i = 0; i < Math.min(count, 4096); i++) {
    const id = uint(b, p, idWidth);
    p += idWidth;
    let method = 0;
    if (v >= 1) { method = uint(b, p, 2) & 15; p += 2; }
    const ref = uint(b, p + 0, 2), base = uint(b, p + 2, baseSize), extents = uint(b, p + 2 + baseSize, 2);
    p += 4 + baseSize;
    if (id < 0 || ref < 0 || base < 0 || extents < 0) return null;
    let first: { offset: number; length: number } | null = null;
    for (let x = 0; x < Math.min(extents, 64); x++) {
      p += v >= 1 ? idxSize : 0;
      const eo = uint(b, p, offSize), el = uint(b, p + offSize, lenSize);
      p += offSize + lenSize;
      if (eo < 0 || el < 0) return null;
      first ??= { offset: base + eo, length: el };
    }
    if (id !== exifId) continue;
    if (method !== 0 || ref !== 0 || extents !== 1 || !first || first.length < 8 || first.length > ITEM_MAX) return null;
    return first;
  }
  return null;
}
/** An HEIC `Exif` item: a 4-byte count of bytes to skip, then (usually "Exif\0\0" and) the TIFF. */
function fromHeicItem(item: Bytes): PhotoFacts {
  const skip = uint(item, 0, 4);
  return skip < 0 || 4 + skip >= item.length ? {} : parseTiff(item.subarray(4 + skip));
}

type Kind = 'jpeg' | 'png' | 'webp' | 'heic' | null;
function kindOf(b: Bytes): Kind {
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpeg';
  if (startsWith(b, '\x89PNG\r\n\x1a\n')) return 'png';
  if (startsWith(b, 'RIFF') && startsWith(b, 'WEBP', 8)) return 'webp';
  if (startsWith(b, 'ftyp', 4)) return 'heic';
  return null;
}

/** The same, from bytes already in memory (what the tests use). */
export function photoFactsFrom(bytes: Uint8Array): PhotoFacts {
  try {
    switch (kindOf(bytes)) {
      case 'jpeg': return fromJpeg(bytes);
      case 'png': return fromPng(bytes);
      case 'webp': return fromWebp(bytes);
      case 'heic': {
        const at = locateHeicExif(bytes);
        return at && at.offset + at.length <= bytes.length ? fromHeicItem(bytes.subarray(at.offset, at.offset + at.length)) : {};
      }
      default: return {};
    }
  } catch {
    return {};
  }
}

/** Reads only the head of the file it needs; never throws: a file it cannot read answers {}. */
export async function readPhotoFacts(file: Blob): Promise<PhotoFacts> {
  try {
    const head = new Uint8Array(await file.slice(0, HEAD).arrayBuffer());
    if (kindOf(head) !== 'heic') return photoFactsFrom(head);
    // HEIC keeps the Exif item wherever `iloc` says (often after the pictures): fetch just that
    const at = locateHeicExif(head);
    if (!at) return {};
    const item = at.offset + at.length <= head.length
      ? head.subarray(at.offset, at.offset + at.length)
      : new Uint8Array(await file.slice(at.offset, at.offset + at.length).arrayBuffer());
    return item.length === at.length ? fromHeicItem(item) : {};
  } catch {
    return {};
  }
}
