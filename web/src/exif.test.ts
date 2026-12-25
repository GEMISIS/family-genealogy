/* npx tsx --test web/src/exif.test.ts   (the photo-metadata reader: web/src/exif.ts)

   Every fixture is assembled here from bytes: a TIFF with the tags wanted, wrapped as JPEG, PNG, WebP or a
   minimal HEIC. Nothing binary is committed. */
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { photoFactsFrom, readPhotoFacts } from './exif.ts';

/* ---------------------------------------------------------------- TIFF builder */

const be = (v: number, n: number): number[] => Array.from({ length: n }, (_, i) => Math.floor(v / 2 ** (8 * (n - 1 - i))) % 256);
const num = (le: boolean, v: number, n: number): number[] => (le ? be(v, n).reverse() : be(v, n));
const str = (s: string): number[] => [...Array.from(s, (c) => c.charCodeAt(0)), 0];

interface Ent { tag: number; type: number; count: number; data?: number[]; link?: number }
const ascii = (tag: number, s: string): Ent => ({ tag, type: 2, count: s.length + 1, data: str(s) });
const rats = (le: boolean, tag: number, v: [number, number][]): Ent => ({ tag, type: 5, count: v.length, data: v.flatMap(([n, d]) => [...num(le, n, 4), ...num(le, d, 4)]) });
const link = (tag: number, to: number): Ent => ({ tag, type: 4, count: 1, link: to });

/** A TIFF: `ifds[0]` is IFD0; an entry with `link: i` points at `ifds[i]`; long values go after the IFDs. */
function tiff(le: boolean, ifds: Ent[][]): number[] {
  const offs: number[] = [];
  let at = 8;
  for (const ifd of ifds) { offs.push(at); at += 2 + 12 * ifd.length + 4; }
  const tail: number[] = [];
  const body = ifds.flatMap((ifd) => [
    ...num(le, ifd.length, 2),
    ...ifd.flatMap((e) => {
      let value: number[];
      if (e.link !== undefined) value = num(le, offs[e.link], 4);
      else if ((e.data?.length ?? 0) <= 4) value = [...(e.data ?? []), 0, 0, 0, 0].slice(0, 4);
      else { value = num(le, at + tail.length, 4); tail.push(...e.data!); }
      return [...num(le, e.tag, 2), ...num(le, e.type, 2), ...num(le, e.count, 4), ...value];
    }),
    0, 0, 0, 0,
  ]);
  return [...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...num(le, 42, 2), ...num(le, 8, 4), ...body, ...tail];
}
interface Spec { dto?: string; dtd?: string; dt?: string; gps?: { latRef: string; lat: [number, number][]; lonRef: string; lon: [number, number][] } }
/** The usual layout: IFD0, with an Exif IFD (dates) and a GPS IFD when they are wanted. */
function exifTiff(le: boolean, s: Spec): number[] {
  const ifd0: Ent[] = [];
  const ifds = [ifd0];
  if (s.dt) ifd0.push(ascii(0x0132, s.dt));
  if (s.dto || s.dtd) {
    ifd0.push(link(0x8769, ifds.length));
    ifds.push([...(s.dto ? [ascii(0x9003, s.dto)] : []), ...(s.dtd ? [ascii(0x9004, s.dtd)] : [])]);
  }
  if (s.gps) {
    ifd0.push(link(0x8825, ifds.length));
    ifds.push([ascii(1, s.gps.latRef), rats(le, 2, s.gps.lat), ascii(3, s.gps.lonRef), rats(le, 4, s.gps.lon)]);
  }
  return tiff(le, ifds);
}

/* ---------------------------------------------------------------- containers */

const bytes = (...parts: number[][]): Uint8Array<ArrayBuffer> => Uint8Array.from(parts.flat());
const EXIF6 = str('Exif').concat([0]).slice(0, 6); // "Exif\0\0"
function jpeg(t: number[]): Uint8Array<ArrayBuffer> {
  const jfif = [0xff, 0xe0, 0, 16, ...str('JFIF'), 1, 1, 0, 0, 1, 0, 1, 0, 0];
  return bytes([0xff, 0xd8], jfif, [0xff, 0xe1, ...be(2 + 6 + t.length, 2), ...EXIF6, ...t], [0xff, 0xda, 0, 2, 0xff, 0xd9]);
}
const chunk = (type: string, data: number[], le = false): number[] => [...num(le, data.length, 4), ...Array.from(type, (c) => c.charCodeAt(0)), ...data, ...(le ? [] : [0, 0, 0, 0])];
function png(t: number[]): Uint8Array<ArrayBuffer> {
  return bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], chunk('IHDR', new Array(13).fill(0)), chunk('eXIf', t), chunk('IEND', []));
}
function webp(t: number[], prefix: boolean): Uint8Array<ArrayBuffer> {
  const riffChunk = (type: string, d: number[]): number[] => [...Array.from(type, (c) => c.charCodeAt(0)), ...num(true, d.length, 4), ...d, ...(d.length & 1 ? [0] : [])];
  const inner = [...str('WEBP').slice(0, 4), ...riffChunk('VP8 ', [1, 2, 3]), ...riffChunk('EXIF', prefix ? [...EXIF6, ...t] : t)];
  return bytes(Array.from('RIFF', (c) => c.charCodeAt(0)), num(true, inner.length, 4), inner);
}
const box = (type: string, body: number[]): number[] => [...be(8 + body.length, 4), ...Array.from(type, (c) => c.charCodeAt(0)), ...body];
interface HeicOpts { ilocVersion?: 0 | 1 | 2; method?: number; padding?: number; tiffSkip?: number; lead?: boolean; extents?: number }
/** A minimal HEIC: ftyp, meta (iinf with a picture item and an Exif item, iloc), then mdat holding the Exif item. */
function heic(t: number[], o: HeicOpts = {}): Uint8Array<ArrayBuffer> {
  const v = o.ilocVersion ?? 1, padding = o.padding ?? 0, skip = o.tiffSkip ?? 6;
  const item = [...be(skip, 4), ...(skip === 6 ? EXIF6 : new Array(skip).fill(0)), ...t];
  const idN = (n: number): number[] => be(n, v < 2 ? 2 : 4);
  const infe = (id: number, type: string): number[] => box('infe', [2, 0, 0, 0, ...be(id, 2), 0, 0, ...Array.from(type, (c) => c.charCodeAt(0)), 0]);
  const iinf = box('iinf', [0, 0, 0, 0, 0, 2, ...infe(1, 'hvc1'), ...infe(2, 'Exif')]);
  const build = (offset: number): number[] => {
    const ext = (eo: number, el: number): number[] => [...be(eo, 4), ...be(el, 4)];
    const items = [
      ...idN(1), ...(v ? [0, 0] : []), 0, 0, 0, 1, ...ext(0, 4),
      ...idN(2), ...(v ? [0, o.method ?? 0] : []), 0, 0, ...be(o.extents ?? 1, 2), ...ext(offset, item.length), ...(o.extents === 2 ? ext(offset, 1) : []),
    ];
    // offset size 4, length size 4, base offset size 0, index size 0
    const iloc = box('iloc', [v, 0, 0, 0, 0x44, 0x00, ...(v < 2 ? be(2, 2) : be(2, 4)), ...items]);
    return box('meta', [0, 0, 0, 0, ...box('hdlr', new Array(24).fill(0)), ...iinf, ...iloc]);
  };
  const ftyp = box('ftyp', [...Array.from('heic', (c) => c.charCodeAt(0)), 0, 0, 0, 0]);
  const meta0 = build(0);
  const offset = ftyp.length + meta0.length + 8 + padding; // inside mdat, after its header and the padding
  return bytes(ftyp, build(offset), box('mdat', [...new Array(padding).fill(7), ...item]));
}

const WHEN = '2004:07:19 13:45:09';
const NYC: Spec['gps'] = { latRef: 'N', lat: [[40, 1], [42, 1], [4626, 100]], lonRef: 'W', lon: [[74, 1], [0, 1], [2160, 100]] };
const close = (a: number | undefined, b: number): void => assert.ok(a !== undefined && Math.abs(a - b) < 1e-4, `${a} vs ${b}`);

/* ---------------------------------------------------------------- tests */

test('both byte orders: date and position', () => {
  for (const le of [true, false]) {
    const f = photoFactsFrom(jpeg(exifTiff(le, { dto: WHEN, gps: NYC })));
    assert.deepEqual(f.taken, { year: 2004, month: 7, day: 19 });
    close(f.place?.lat, 40 + 42 / 60 + 46.26 / 3600);
    close(f.place?.lon, -(74 + 21.6 / 3600));
  }
});

test('date only, and position only', () => {
  assert.deepEqual(photoFactsFrom(jpeg(exifTiff(true, { dto: WHEN }))), { taken: { year: 2004, month: 7, day: 19 } });
  const g = photoFactsFrom(jpeg(exifTiff(false, { gps: NYC })));
  assert.equal(g.taken, undefined);
  assert.ok(g.place);
});

test('south and west are negative, north and east positive', () => {
  const at = (latRef: string, lonRef: string) => photoFactsFrom(jpeg(exifTiff(true, { gps: { latRef, lat: [[33, 1], [51, 1], [0, 1]], lonRef, lon: [[151, 1], [12, 1], [0, 1]] } }))).place!;
  const sw = at('S', 'W'), ne = at('N', 'E'), se = at('S', 'E');
  assert.ok(sw.lat < 0 && sw.lon < 0 && ne.lat > 0 && ne.lon > 0 && se.lat < 0 && se.lon > 0);
  close(se.lat, -(33 + 51 / 60));
  close(se.lon, 151.2);
});

test('PNG, WebP (with and without the Exif prefix) and HEIC', () => {
  const t = exifTiff(false, { dto: WHEN, gps: NYC });
  const want = { year: 2004, month: 7, day: 19 };
  for (const f of [png(t), webp(t, false), webp(t, true), heic(t), heic(t, { tiffSkip: 0 }), heic(t, { ilocVersion: 0 }), heic(t, { ilocVersion: 2 })]) {
    const facts = photoFactsFrom(f);
    assert.deepEqual(facts.taken, want);
    assert.ok(facts.place && facts.place.lat > 40);
  }
});

test('HEIC variants that are not understood answer {}', () => {
  const t = exifTiff(true, { dto: WHEN });
  assert.deepEqual(photoFactsFrom(heic(t, { method: 1 })), {}); // item in idat
  assert.deepEqual(photoFactsFrom(heic(t, { extents: 2 })), {}); // several extents
  const h = heic(t);
  assert.deepEqual(photoFactsFrom(h.subarray(0, h.length - 10)), {}); // item cut off
});

test('the date falls back from DateTimeOriginal to Digitized to IFD0 DateTime', () => {
  assert.equal(photoFactsFrom(jpeg(exifTiff(true, { dto: '2001:02:03 00:00:00', dtd: '2002:02:03 00:00:00', dt: '2003:02:03 00:00:00' }))).taken?.year, 2001);
  assert.equal(photoFactsFrom(jpeg(exifTiff(true, { dtd: '2002:02:03 00:00:00', dt: '2003:02:03 00:00:00' }))).taken?.year, 2002);
  assert.equal(photoFactsFrom(jpeg(exifTiff(false, { dt: '2003:02:03 00:00:00' }))).taken?.year, 2003);
  // an unusable first tag does not hide a good second one
  assert.equal(photoFactsFrom(jpeg(exifTiff(true, { dto: '0000:00:00 00:00:00', dt: '1999:12:31 23:59:59' }))).taken?.year, 1999);
});

test('implausible values are dropped', () => {
  const taken = (s: string) => photoFactsFrom(jpeg(exifTiff(true, { dto: s }))).taken;
  assert.equal(taken('0000:00:00 00:00:00'), undefined);
  assert.equal(taken('1700:01:01 00:00:00'), undefined);
  assert.equal(taken(`${new Date().getFullYear() + 2}:01:01 00:00:00`), undefined);
  assert.equal(taken('garbage'), undefined);
  assert.deepEqual(taken(`${new Date().getFullYear() + 1}:01:01 00:00:00`), { year: new Date().getFullYear() + 1, month: 1, day: 1 });
  assert.deepEqual(taken('1950:13:05 00:00:00'), { year: 1950 }); // month out of range: the year survives
  assert.deepEqual(taken('1950:00:00 00:00:00'), { year: 1950 });
  assert.deepEqual(taken('1950:02:30 00:00:00'), { year: 1950, month: 2 }); // no 30th of February
  assert.deepEqual(taken('1952:02:29 00:00:00'), { year: 1952, month: 2, day: 29 });
  const place = (g: Spec['gps']) => photoFactsFrom(jpeg(exifTiff(true, { gps: g }))).place;
  const r = (n: number): [number, number][] => [[n, 1], [0, 1], [0, 1]];
  assert.equal(place({ latRef: 'N', lat: r(91), lonRef: 'E', lon: r(10) }), undefined);
  assert.equal(place({ latRef: 'N', lat: r(10), lonRef: 'E', lon: r(181) }), undefined);
  assert.equal(place({ latRef: 'N', lat: r(0), lonRef: 'E', lon: r(0) }), undefined); // 0,0 placeholder
  assert.equal(place({ latRef: 'X', lat: r(10), lonRef: 'E', lon: r(10) }), undefined);
  assert.equal(place({ latRef: 'N', lat: [[10, 0], [0, 1], [0, 1]], lonRef: 'E', lon: r(10) }), undefined); // zero denominator
  assert.deepEqual(place({ latRef: 'N', lat: r(90), lonRef: 'W', lon: r(180) }), { lat: 90, lon: -180 });
});

test('garbage, truncated files and offset cycles answer {} without throwing', () => {
  const good = jpeg(exifTiff(true, { dto: WHEN, gps: NYC }));
  assert.deepEqual(photoFactsFrom(new Uint8Array(0)), {});
  assert.deepEqual(photoFactsFrom(bytes([1, 2, 3])), {});
  assert.deepEqual(photoFactsFrom(Uint8Array.from({ length: 5000 }, (_, i) => (i * 7919) % 256)), {});
  assert.deepEqual(photoFactsFrom(bytes([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff])), {});
  assert.deepEqual(photoFactsFrom(bytes([0xff, 0xd8], new Array(1000).fill(0xff))), {}); // endless fill bytes
  // every truncation of every container is survived
  const t = exifTiff(false, { dto: WHEN, gps: NYC });
  for (const f of [good, png(t), webp(t, true), heic(t)]) for (let n = 0; n < f.length; n++) photoFactsFrom(f.subarray(0, n));
  // every single-byte corruption too
  for (const f of [good, png(t), webp(t, true), heic(t)]) for (let i = 0; i < f.length; i++) { const c = f.slice(); c[i] ^= 0xff; photoFactsFrom(c); }
  // an IFD0 whose Exif and GPS pointers lead back to itself and to each other
  const loop = tiff(true, [[link(0x8769, 0), link(0x8825, 0)]]);
  assert.deepEqual(photoFactsFrom(jpeg(loop)), {});
  const loop2 = tiff(true, [[link(0x8769, 1), link(0x8825, 1)], [link(0x8769, 0), link(0x8825, 1)]]);
  assert.deepEqual(photoFactsFrom(jpeg(loop2)), {});
  // an entry whose value offset is far outside the data
  const t2 = tiff(true, [[ascii(0x0132, WHEN + ' and then some more text to push it out')]]);
  t2.splice(8 + 2 + 8, 4, 0xff, 0xff, 0xff, 0x7f);
  assert.deepEqual(photoFactsFrom(jpeg(t2)), {});
  // a HEIC box that claims the whole world, and a box walk that would never advance
  assert.deepEqual(photoFactsFrom(bytes([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0])), {});
  assert.deepEqual(photoFactsFrom(bytes(box('ftyp', [1, 2, 3, 4]), [0xff, 0xff, 0xff, 0xff], str('meta').slice(0, 4))), {});
});

test('readPhotoFacts reads from a Blob: a JPEG, and a HEIC whose Exif lies far past the head', async () => {
  const t = exifTiff(true, { dto: WHEN, gps: NYC });
  const j = await readPhotoFacts(new Blob([jpeg(t)]));
  assert.deepEqual(j.taken, { year: 2004, month: 7, day: 19 });
  const h = await readPhotoFacts(new Blob([heic(t, { padding: 600 * 1024 })]));
  assert.deepEqual(h.taken, { year: 2004, month: 7, day: 19 });
  assert.ok(h.place);
  assert.deepEqual(await readPhotoFacts(new Blob([new Uint8Array(10)])), {});
  assert.deepEqual(await readPhotoFacts(new Blob([])), {});
});

test('independent check: a JPEG written by sharp with EXIF', async () => {
  const img = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#888' } })
    .jpeg()
    .withExif({
      IFD2: { DateTimeOriginal: '1987:06:05 04:03:02' },
      IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '33/1 51/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '151/1 12/1 0/1' },
    })
    .toBuffer();
  const f = photoFactsFrom(new Uint8Array(img));
  assert.deepEqual(f.taken, { year: 1987, month: 6, day: 5 });
  close(f.place?.lat, -(33 + 51 / 60));
  close(f.place?.lon, 151.2);
});
