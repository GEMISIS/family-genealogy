/**
 * Letters as shapes: reads a TrueType file and gives the outlines and widths of its characters, so that the
 * words of a link-preview card can be drawn as SVG paths.
 *
 * Why not `<text>`: sharp draws that with whatever fonts the machine has, found by the machine's own means
 * (fontconfig on Linux, Core Text on a Mac, where a font shipped beside the code is not even looked at).
 * Lambda has no fonts, so the words would be missing there and nowhere else. Drawn as shapes, a card is the
 * same on every machine, and what the tests see is what the deployed function makes.
 *
 * Enough of the format for a line of Latin, Greek or Cyrillic text (character map, widths, outlines, the plain
 * `kern` table) and no more: no ligatures, no right-to-left scripts, no hinting. Pure, no dependencies.
 */

type Point = { x: number; y: number; on: boolean };

export class Face {
  private readonly table = new Map<string, { at: number; length: number }>();
  private readonly b: Buffer;
  private readonly glyphs = new Map<number, number>();
  private readonly pairs = new Map<number, number>();
  private readonly outlines = new Map<number, Point[][]>();
  private readonly unitsPerEm: number;
  private readonly longLoca: boolean;
  private readonly nWidths: number;

  /** Throws for a file that is not a TrueType font with outlines of its own. */
  constructor(bytes: Uint8Array) {
    const b = (this.b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    for (let i = 0; i < b.readUInt16BE(4); i++) {
      const at = 12 + i * 16;
      this.table.set(b.toString('latin1', at, at + 4), { at: b.readUInt32BE(at + 8), length: b.readUInt32BE(at + 12) });
    }
    const head = this.at('head');
    this.unitsPerEm = b.readUInt16BE(head + 18);
    this.longLoca = b.readInt16BE(head + 50) === 1;
    this.nWidths = b.readUInt16BE(this.at('hhea') + 34);
    for (const t of ['hmtx', 'loca', 'glyf']) this.at(t);
    this.readCharacters();
    this.readKerning();
    if (!this.glyphs.size) throw new Error('FontUnreadable');
  }

  private at(name: string): number {
    const t = this.table.get(name);
    if (!t) throw new Error('FontUnreadable');
    return t.at;
  }

  /** The character map: the full one (format 12) when there is one, else the basic plane's (format 4). */
  private readCharacters(): void {
    const { b } = this;
    const cmap = this.at('cmap');
    const subs = [...Array(b.readUInt16BE(cmap + 2)).keys()].map((i) => cmap + b.readUInt32BE(cmap + 4 + i * 8 + 4));
    const full = subs.find((s) => b.readUInt16BE(s) === 12);
    const basic = subs.find((s) => b.readUInt16BE(s) === 4);
    if (full !== undefined) {
      for (let i = 0; i < b.readUInt32BE(full + 12); i++) {
        const g = full + 16 + i * 12;
        const first = b.readUInt32BE(g);
        for (let c = first; c <= b.readUInt32BE(g + 4); c++) this.glyphs.set(c, b.readUInt32BE(g + 8) + c - first);
      }
    } else if (basic !== undefined) {
      const segX2 = b.readUInt16BE(basic + 6);
      const [ends, starts, deltas, offsets] = [basic + 14, basic + 16 + segX2, basic + 16 + 2 * segX2, basic + 16 + 3 * segX2];
      for (let s = 0; s < segX2; s += 2) {
        const first = b.readUInt16BE(starts + s);
        const offset = b.readUInt16BE(offsets + s);
        for (let c = first; c <= b.readUInt16BE(ends + s) && c < 0xffff; c++) {
          const direct = offset ? b.readUInt16BE(offsets + s + offset + 2 * (c - first)) : c;
          const glyph = offset && !direct ? 0 : (direct + b.readUInt16BE(deltas + s)) & 0xffff;
          if (glyph) this.glyphs.set(c, glyph);
        }
      }
    }
  }

  /** The plain pair table, when the font has one (one that kerns by GPOS alone is set without: nobody sees it at the size of a line of text). */
  private readKerning(): void {
    const { b } = this;
    const t = this.table.get('kern');
    if (!t || b.readUInt16BE(t.at) !== 0 || b.readUInt16BE(t.at + 2) < 1 || b.readUInt16BE(t.at + 8) !== 1) return;
    for (let i = 0; i < b.readUInt16BE(t.at + 10); i++) {
      const at = t.at + 18 + i * 6;
      this.pairs.set(b.readUInt32BE(at), b.readInt16BE(at + 4));
    }
  }

  get characters(): number {
    return this.glyphs.size;
  }

  has(code: number): boolean {
    return this.glyphs.has(code);
  }

  /** The width of a character, in ems. */
  advance(code: number): number {
    return this.b.readUInt16BE(this.at('hmtx') + 4 * Math.min(this.glyphs.get(code) ?? 0, this.nWidths - 1)) / this.unitsPerEm;
  }

  /** What the space between two characters changes by, in ems (mostly 0). */
  kern(left: number, right: number): number {
    return (this.pairs.get((this.glyphs.get(left) ?? 0) * 65536 + (this.glyphs.get(right) ?? 0)) ?? 0) / this.unitsPerEm;
  }

  /** The character as the `d` of an SVG path, its origin on the baseline at x, y. '' for a space. */
  path(code: number, x: number, y: number, size: number): string {
    const k = size / this.unitsPerEm;
    const at = (px: number, py: number): string => `${(x + px * k).toFixed(1)} ${(y - py * k).toFixed(1)}`;
    let d = '';
    for (const c of this.contours(this.glyphs.get(code) ?? 0)) {
      // start on the curve: at a point that is on it, else half way between the last and the first
      const first = c.findIndex((p) => p.on);
      const ring = first >= 0 ? [...c.slice(first), ...c.slice(0, first)] : [{ x: (c[0].x + c[c.length - 1].x) / 2, y: (c[0].y + c[c.length - 1].y) / 2, on: true }, ...c];
      d += `M${at(ring[0].x, ring[0].y)}`;
      for (let i = 1; i < ring.length; i++) {
        const p = ring[i];
        if (p.on) {
          d += `L${at(p.x, p.y)}`;
          continue;
        }
        // a control point; two in a row have a point of the curve half way between them
        const next = ring[(i + 1) % ring.length];
        d += next.on ? `Q${at(p.x, p.y)} ${at(next.x, next.y)}` : `Q${at(p.x, p.y)} ${at((p.x + next.x) / 2, (p.y + next.y) / 2)}`;
        if (next.on) i++;
      }
      d += 'Z';
    }
    return d;
  }

  /** The outlines of a glyph in the font's own units. `depth`: an accented letter is made of others, which are not made of others for ever. */
  private contours(glyph: number, depth = 0): Point[][] {
    const known = this.outlines.get(glyph);
    if (known) return known;
    const { b } = this;
    const loca = this.at('loca');
    const place = (i: number): number => (this.longLoca ? b.readUInt32BE(loca + i * 4) : b.readUInt16BE(loca + i * 2) * 2);
    let out: Point[][] = [];
    if (place(glyph + 1) > place(glyph) && depth < 5) {
      const g = this.at('glyf') + place(glyph);
      const n = b.readInt16BE(g);
      out = n >= 0 ? this.simple(g + 10, n) : this.composed(g + 10, depth);
    }
    this.outlines.set(glyph, out);
    return out;
  }

  private simple(at: number, n: number): Point[][] {
    const { b } = this;
    if (!n) return [];
    const ends = [...Array(n).keys()].map((i) => b.readUInt16BE(at + i * 2));
    const count = ends[n - 1] + 1;
    let p = at + n * 2 + 2 + b.readUInt16BE(at + n * 2); // past the hinting instructions
    const flags: number[] = [];
    while (flags.length < count) {
      const f = b[p++];
      for (let times = f & 8 ? b[p++] + 1 : 1; times > 0; times--) flags.push(f);
    }
    const axis = (short: number, same: number): number[] => {
      let v = 0;
      return flags.map((f) => {
        if (f & short) v += f & same ? b[p++] : -b[p++];
        else if (!(f & same)) {
          v += b.readInt16BE(p);
          p += 2;
        }
        return v;
      });
    };
    const xs = axis(2, 16);
    const ys = axis(4, 32);
    return ends.map((end, i) => flags.slice(i ? ends[i - 1] + 1 : 0, end + 1).map((f, j) => {
      const q = (i ? ends[i - 1] + 1 : 0) + j;
      return { x: xs[q], y: ys[q], on: (f & 1) === 1 };
    })).filter((c) => c.length > 1);
  }

  private composed(at: number, depth: number): Point[][] {
    const { b } = this;
    const out: Point[][] = [];
    for (let p = at, more = true; more; ) {
      const flags = b.readUInt16BE(p);
      const part = b.readUInt16BE(p + 2);
      p += 4;
      const words = (flags & 1) !== 0;
      // placed by an offset (matching two points instead is not used by the fonts here: left at the origin)
      const [dx, dy] = !(flags & 2) ? [0, 0] : words ? [b.readInt16BE(p), b.readInt16BE(p + 2)] : [b.readInt8(p), b.readInt8(p + 1)];
      p += words ? 4 : 2;
      const f = (o: number): number => b.readInt16BE(p + o) / 16384;
      let m = [1, 0, 0, 1];
      if (flags & 0x08) { m = [f(0), 0, 0, f(0)]; p += 2; }
      else if (flags & 0x40) { m = [f(0), 0, 0, f(2)]; p += 4; }
      else if (flags & 0x80) { m = [f(0), f(2), f(4), f(6)]; p += 8; }
      for (const c of this.contours(part, depth + 1)) out.push(c.map((q) => ({ x: q.x * m[0] + q.y * m[2] + dx, y: q.x * m[1] + q.y * m[3] + dy, on: q.on })));
      more = (flags & 0x20) !== 0;
    }
    return out;
  }
}

const CODE = (ch: string): number => (ch === '\u00a0' ? 32 : ch.codePointAt(0)!);

/** Faces in order of preference: a character is drawn with the first that has it. */
export class Type {
  private readonly faces: readonly Face[];

  constructor(faces: readonly Face[]) {
    this.faces = faces;
  }

  private face(code: number): Face | undefined {
    return this.faces.find((f) => f.has(code));
  }

  /**
   * One line of what these faces can draw: a letter with an accent none of them has loses the accent, and any other
   * character none has (another script, a picture character, a control character) is left out: better than a box in
   * its place. '' when no letter of it is left.
   */
  drawable(text: string): string {
    // typewriter quotes as printed ones: an old face draws the straight mark as a closing quote on both sides
    const printed = text.replace(/\s+/g, ' ').replace(/(^|[\s([])"/g, '$1\u201c').replace(/"/g, '\u201d').replace(/(^|[\s([\u201c])'(?=\p{L})/gu, '$1\u2018').replace(/'/g, '\u2019');
    const kept = [...printed.normalize('NFC')].map((ch) => {
      if (this.face(CODE(ch))) return ch;
      const bare = ch.normalize('NFD')[0];
      return bare !== ch && this.face(CODE(bare)) ? bare : '';
    }).join('');
    const out = kept.replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').trim();
    return /\p{L}/u.test(text) && !/\p{L}/u.test(out) ? '' : out;
  }

  /** Lays a line out from x: each character with its face and place, and where the line ends. */
  private set(text: string, size: number, x = 0): { glyphs: { face: Face; code: number; x: number }[]; end: number } {
    const glyphs: { face: Face; code: number; x: number }[] = [];
    let before: { face: Face; code: number } | undefined;
    for (const ch of text) {
      const code = CODE(ch), face = this.face(code);
      if (!face) continue;
      if (before?.face === face) x += face.kern(before.code, code) * size;
      glyphs.push({ face, code, x });
      x += face.advance(code) * size;
      before = { face, code };
    }
    return { glyphs, end: x };
  }

  width(text: string, size: number): number {
    return this.set(text, size).end;
  }

  /** The line as the `d` of one SVG path, starting at x on the baseline y. */
  path(text: string, x: number, y: number, size: number): string {
    return this.set(text, size, x).glyphs.map((g) => g.face.path(g.code, g.x, y, size)).join('');
  }
}
