/* A small QR code writer, used once: to show the authenticator key while two-factor sign-in is set up.
   Written here so that the key never leaves the page: no library is fetched, no image service is asked,
   and nothing is put in a URL. Byte mode, error correction level M, versions 1 to 15 (up to 412 bytes),
   the mask with the lowest penalty. Follows ISO/IEC 18004; the picture is drawn on a <canvas>. */

/** [count, data codewords] */
type BlockGroup = readonly [count: number, dataCodewords: number];
/** [error-correction codewords per block, the groups of blocks] */
type VersionBlocks = readonly [ecPerBlock: number, groups: readonly BlockGroup[]];

/** The finished code: `dark[y][x]` is 1 for a dark module, 0 for a light one. */
export interface QrMatrix {
  size: number;
  dark: Uint8Array[];
}

/* per version (index 1..15), level M: error-correction codewords per block, then the blocks as
   [count, data codewords] pairs */
const BLOCKS: readonly (VersionBlocks | null)[] = [null,
  [10, [[1, 16]]], [16, [[1, 28]]], [26, [[1, 44]]], [18, [[2, 32]]], [24, [[2, 43]]],
  [16, [[4, 27]]], [18, [[4, 31]]], [22, [[2, 38], [2, 39]]], [22, [[3, 36], [2, 37]]], [26, [[4, 43], [1, 44]]],
  [30, [[1, 50], [4, 51]]], [22, [[6, 36], [2, 37]]], [22, [[8, 37], [1, 38]]], [24, [[4, 40], [5, 41]]], [24, [[5, 41], [5, 42]]]];
/* centres of the alignment patterns */
const ALIGN: readonly (readonly number[] | null)[] = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
  [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70]];
const MAX_VERSION = 15;

function blocksOf(version: number): VersionBlocks {
  const b = BLOCKS[version];
  if (!b) throw new Error('No QR version ' + version);
  return b;
}

/* ---------- Reed–Solomon over GF(256), polynomial x^8+x^4+x^3+x^2+1 ---------- */
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
function mul(a: number, b: number): number { return a && b ? EXP[LOG[a] + LOG[b]] : 0; }
/* the generator polynomial of the given degree, highest power first, without its leading 1 */
function generator(degree: number): number[] {
  let g = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) { next[j] ^= g[j]; next[j + 1] ^= mul(g[j], EXP[i]); }
    g = next;
  }
  return g.slice(1);
}
function remainder(data: readonly number[], gen: readonly number[]): number[] {
  const rem = new Array<number>(gen.length).fill(0);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ (rem.shift() ?? 0);
    rem.push(0);
    for (let j = 0; j < gen.length; j++) rem[j] ^= mul(gen[j], factor);
  }
  return rem;
}

/* ---------- text → codewords ---------- */
function dataCodewords(version: number): number { return blocksOf(version)[1].reduce((n, b) => n + b[0] * b[1], 0); }
function capacity(version: number): number { return dataCodewords(version) - (version < 10 ? 2 : 3); }
function utf8(text: string): number[] {
  if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(text));
  const s = unescape(encodeURIComponent(text)), out: number[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  return out;
}
function codewords(bytes: readonly number[], version: number): number[] {
  const total = dataCodewords(version), bits: number[] = [];
  function push(value: number, length: number): void { for (let k = length - 1; k >= 0; k--) bits.push((value >>> k) & 1); }
  push(4, 4);                                  /* byte mode */
  push(bytes.length, version < 10 ? 8 : 16);
  for (let i = 0; i < bytes.length; i++) push(bytes[i], 8);
  push(0, Math.min(4, total * 8 - bits.length)); /* terminator */
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let i = 0; data.length < total; i++) data.push(i % 2 ? 0x11 : 0xec);

  /* split into blocks, add error correction to each, then interleave */
  const [ecLen, groups] = blocksOf(version), gen = generator(ecLen), blocks: { data: number[]; ec: number[] }[] = [];
  let at = 0;
  groups.forEach((group) => {
    for (let n = 0; n < group[0]; n++) {
      const d = data.slice(at, at + group[1]); at += group[1];
      blocks.push({ data: d, ec: remainder(d, gen) });
    }
  });
  const out: number[] = [], longest = blocks[blocks.length - 1].data.length;
  for (let i = 0; i < longest; i++) blocks.forEach((b) => { if (i < b.data.length) out.push(b.data[i]); });
  for (let i = 0; i < ecLen; i++) blocks.forEach((b) => { out.push(b.ec[i]); });
  return out;
}

/* ---------- the matrix ---------- */
/* the data, in the zigzag from the bottom right, is masked as it is written */
const MASKS: readonly ((mx: number, my: number) => boolean)[] = [
  (mx, my) => (mx + my) % 2 === 0,
  (_mx, my) => my % 2 === 0,
  (mx) => mx % 3 === 0,
  (mx, my) => (mx + my) % 3 === 0,
  (mx, my) => (Math.floor(mx / 3) + Math.floor(my / 2)) % 2 === 0,
  (mx, my) => (mx * my) % 2 + (mx * my) % 3 === 0,
  (mx, my) => ((mx * my) % 2 + (mx * my) % 3) % 2 === 0,
  (mx, my) => ((mx + my) % 2 + (mx * my) % 3) % 2 === 0,
];

function build(version: number, words: readonly number[], mask: number): QrMatrix {
  const size = version * 4 + 17, dark: Uint8Array[] = [], fixed: Uint8Array[] = [];
  for (let y = 0; y < size; y++) { dark.push(new Uint8Array(size)); fixed.push(new Uint8Array(size)); }
  function set(px: number, py: number, on: boolean | number): void { dark[py][px] = on ? 1 : 0; fixed[py][px] = 1; }

  function finder(cx: number, cy: number): void {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const px = cx + dx, py = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));
      if (px >= 0 && px < size && py >= 0 && py < size) set(px, py, d !== 2 && d !== 4);
    }
  }
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  const centres = ALIGN[version] ?? [];
  for (let i = 0; i < centres.length; i++) for (let j = 0; j < centres.length; j++) {
    if ((i === 0 && j === 0) || (i === 0 && j === centres.length - 1) || (i === centres.length - 1 && j === 0)) continue; /* the finders are there */
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(centres[i] + x, centres[j] + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  }
  for (let i = 8; i < size - 8; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); } /* timing */
  set(8, size - 8, 1);                                                             /* the dark module */

  /* format information: level M (00) and the mask, BCH(15,5), written twice */
  let format = mask, rem = format;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  format = ((format << 10) | rem) ^ 0x5412;
  function bit(v: number, n: number): number { return (v >>> n) & 1; }
  for (let i = 0; i <= 5; i++) set(8, i, bit(format, i));
  set(8, 7, bit(format, 6)); set(8, 8, bit(format, 7)); set(7, 8, bit(format, 8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(format, i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(format, i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(format, i));

  /* version information, BCH(18,6), from version 7 */
  if (version >= 7) {
    let vrem = version;
    for (let i = 0; i < 12; i++) vrem = (vrem << 1) ^ ((vrem >>> 11) * 0x1f25);
    const vbits = (version << 12) | vrem;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3), b = Math.floor(i / 3);
      set(a, b, bit(vbits, i)); set(b, a, bit(vbits, i));
    }
  }

  /* the data, in the zigzag from the bottom right, masked as it is written */
  const masked = MASKS[mask], total = words.length * 8;
  let n = 0, up = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++) {
      const y = up ? size - 1 - v : v;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (fixed[y][x]) continue;
        const on = n < total ? (words[n >>> 3] >>> (7 - (n & 7))) & 1 : 0;
        n++;
        dark[y][x] = on ^ (masked(x, y) ? 1 : 0);
      }
    }
    up = !up;
  }
  return { size, dark };
}

/* the four penalty rules of the standard; lower is better */
function penalty(m: QrMatrix): number {
  const size = m.size, d = m.dark;
  let score = 0, darkCount = 0;
  function line(get: (i: number) => number): void {
    let run = 1, colour = get(0);
    for (let k = 1; k < size; k++) {
      if (get(k) === colour) { run++; if (run === 5) score += 3; else if (run > 5) score++; }
      else { colour = get(k); run = 1; }
    }
  }
  function pattern(get: (i: number) => number): void { /* 1011101 with four light modules on either side */
    for (let k = 0; k + 10 < size; k++) {
      let bits = 0;
      for (let i = 0; i < 11; i++) bits = (bits << 1) | get(k + i);
      if (bits === 0x5d || bits === 0x5d0) score += 40;
    }
  }
  for (let row = 0; row < size; row++) {
    line((i) => d[row][i]); pattern((i) => d[row][i]);
    line((i) => d[i][row]); pattern((i) => d[i][row]);
  }
  for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
    const c = d[y][x];
    if (c === d[y][x + 1] && c === d[y + 1][x] && c === d[y + 1][x + 1]) score += 3;
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) darkCount += d[y][x];
  score += Math.floor(Math.abs(darkCount * 20 - size * size * 10) / (size * size)) * 10;
  return score;
}

/** text → {size, dark[y][x]}; throws when the text is too long for version 15 */
export function matrix(text: string): QrMatrix {
  const bytes = utf8(text);
  let version = 1;
  while (version <= MAX_VERSION && capacity(version) < bytes.length) version++;
  if (version > MAX_VERSION) throw new Error('Too long for a QR code');
  const words = codewords(bytes, version);
  let best: QrMatrix | null = null, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const m = build(version, words, mask), s = penalty(m);
    if (s < bestScore) { best = m; bestScore = s; }
  }
  if (!best) throw new Error('No QR code could be built');
  return best;
}

/** Draws the code on a canvas: black on white whatever the page colours are, with the four-module
    quiet zone scanners need. `px` is the wanted width in CSS pixels; modules are whole device pixels.
    Throws when the text is too long or the canvas cannot be drawn on. */
export function draw(canvas: HTMLCanvasElement, text: string, px: number): void {
  const m = matrix(text), quiet = 4, cells = m.size + quiet * 2;
  const ratio = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const cell = Math.max(2, Math.floor(((px || 220) * ratio) / cells));
  canvas.width = canvas.height = cell * cells;
  canvas.style.width = (cell * cells) / ratio + 'px'; /* one module is a whole number of device pixels */
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This canvas cannot be drawn on');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  for (let y = 0; y < m.size; y++) for (let x = 0; x < m.size; x++) if (m.dark[y][x]) ctx.fillRect((x + quiet) * cell, (y + quiet) * cell, cell, cell);
}
