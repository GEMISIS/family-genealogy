/**
 * The life story of a person as one markdown document (docs/spec.md, "Life story in one document").
 * Pure, and with no dependencies: the API, the import and the static build (tools/build.ts) use it.
 * It is a story's document: the grammar, what is refused and the help text are core/story-md.ts, which
 * reads both with the parser here. The first `# ` line is the life story's summary line.
 *
 * The record's older form, a plain summary line and paragraphs that may hold `<b>`, `<i>` and `<em>`
 * (with `&amp;`, `&lt;`, `&gt;`), is composed into the document and derived back from it. It is words
 * alone: pictures, cards and source marks are not in it, and a link to a person is its words.
 */

export const NARRATIVE_MAX = 20_000;

/** Controls, and the characters that turn the direction of text round. Tab and newline are ordinary white space. */
export const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const CONTROLS = new RegExp(CONTROL.source, 'g');
export const lines = (s: string): string => s.replace(/\r\n?|[\u2028\u2029]/g, '\n');

// --- what a document holds besides words (core/story-md.ts has the grammar in full) ---------------

/** A picture, and a card, each on a line of its own. */
export const PICTURE_RE = /^ {0,3}!\[(.*)\]\(picture:([^()\s]+)\)[ \t]*$/;
export const CARD_RE = /^ {0,3}::(person|place|journey)[ \t]+([^|\s]+)[ \t]*(?:\|(.*))?$/;
/** A picture sent with a draft (`upload:`) is one as well. */
const isShown = (line: string): boolean => CARD_RE.test(line) || PICTURE_RE.test(line.replace(/\]\(upload:(?=[^()\s]+\)[ \t]*$)/, '](picture:'));
/**
 * A source mark (of a number, of a key, or of neither), or a backslash and what it takes (so that `\[^1]` is read as words).
 * What is neither ends where the next `[^` begins, so that a text of thousands of them is still read once.
 */
export const NOTE_RE = /\\.|\[\^(?:(\d{1,9})|([a-z][a-z0-9-]{0,31}))\]|\[\^(?:[^\]\n[]|\[(?!\^))*\](?!\()/gs;
export const PERSON_HREF = 'person:';

// ---------------------------------------------------------------------------------------------
// inline text: a list of characters, each with its style
// ---------------------------------------------------------------------------------------------

interface Ch {
  c: string;
  b: boolean;
  i: boolean;
  href?: string;
}
type Style = 'b' | 'i';

const ch = (c: string, b = false, i = false): Ch => ({ c, b, i });
const chars = (s: string, b = false, i = false): Ch[] => Array.from(s, (c) => ch(c, b, i));
/** White space that may be collapsed (a no-break space is a character). */
const isSpace = (c: string): boolean => c === ' ' || c === '\n' || c === '\t' || c === '\f' || c === '\v';
const PUNCT = /[!-/:-@[-`{-~]/;
/** The white space a text ends with. */
function endSpace(s: string): string {
  let k = s.length;
  while (k && isSpace(s[k - 1] as string)) k--;
  return s.slice(k);
}
/** Text on one line: a run of white space with a line break in it is one space. (A run is looked at from its start only, however long.) */
export const oneLine = (s: string): string => s.replace(/(?<!\s)\s*\n\s*/g, ' ').trim();

/** White space takes a style only when the words on both sides of it have it, so the same words always read alike. */
function settleSpaces(list: Ch[]): Ch[] {
  for (let a = 0; a < list.length; a++) {
    if (!isSpace(list[a].c)) continue;
    let z = a;
    while (z < list.length && isSpace(list[z].c)) z++;
    const before = list[a - 1];
    const after = list[z];
    for (let k = a; k < z; k++) list[k] = { ...list[k], b: !!before?.b && !!after?.b, i: !!before?.i && !!after?.i };
    a = z - 1;
  }
  return list;
}

/** Trims, and makes a run of white space with a line break in it one line break. */
function tidy(list: Ch[]): Ch[] {
  const out: Ch[] = [];
  for (let a = 0; a < list.length; a++) {
    if (!isSpace(list[a].c)) {
      out.push(list[a]);
      continue;
    }
    let z = a;
    let broken = false;
    for (; z < list.length && isSpace(list[z].c); z++) if (list[z].c === '\n') broken = true;
    if (out.length && z < list.length) out.push(...(broken ? [{ ...list[a], c: '\n' }] : list.slice(a, z)));
    a = z - 1;
  }
  return settleSpaces(out);
}

/** Runs of styled text written out with opening and closing marks, the longer-lasting one outside and spaces outside both. */
function marked(list: readonly Ch[], mark: (s: Style, closing: boolean) => string, text: (s: string) => string): string {
  const runs: { b: boolean; i: boolean; text: string }[] = [];
  for (const x of list) {
    const last = runs[runs.length - 1];
    if (last && last.b === x.b && last.i === x.i) last.text += x.c;
    else runs.push({ b: x.b, i: x.i, text: x.c });
  }
  const stack: Style[] = [];
  let out = '';
  const closeTo = (n: number) => {
    if (stack.length <= n) return;
    const space = endSpace(out);
    out = out.slice(0, out.length - space.length);
    while (stack.length > n) out += mark(stack.pop() as Style, true);
    out += space;
  };
  runs.forEach((run, k) => {
    let keep = 0;
    while (keep < stack.length && run[stack[keep]]) keep++;
    closeTo(keep);
    const lasts = (s: Style) => {
      let n = k;
      while (n < runs.length && runs[n][s]) n++;
      return n;
    };
    const space = /^[ \t\n\f\v]*/.exec(run.text)?.[0] ?? '';
    out += text(space);
    for (const s of (['b', 'i'] as const).filter((x) => run[x] && !stack.includes(x)).sort((a, b) => lasts(b) - lasts(a))) {
      out += mark(s, false);
      stack.push(s);
    }
    out += text(run.text.slice(space.length));
  });
  closeTo(0);
  return out;
}

// --- markdown → characters --------------------------------------------------------------------

interface Delim {
  len: number;
  rem: number;
  open: boolean;
  close: boolean;
  b: boolean;
  i: boolean;
}
type Node = Ch | Delim;

/** Where each `[` closes, found in one pass (a long text of brackets must not be read over and over). */
export function brackets(src: string): Map<number, number> {
  const open: number[] = [];
  const closes = new Map<number, number>();
  for (let k = 0; k < src.length; k++) {
    if (src[k] === '\\') k++;
    else if (src[k] === '[') open.push(k);
    else if (src[k] === ']' && open.length) closes.set(open.pop() as number, k);
  }
  return closes;
}

const ADDRESS_MAX = 2000;
/** How an address a link may point at begins, in its first eight characters. */
const ADDRESS_START = /^(?:https?:\/\/|person:)/i;

/** What a link may point at: a web address, or a person of the record. */
const linkable = (href: string): boolean => href.startsWith(PERSON_HREF) || /^https?:\/\/[^/]/i.test(href);

/** `[text](address)` starting at `from`, whose `]` is at `k`, or null. */
function linkAt(src: string, from: number, k: number | undefined): { label: string; href: string; end: number } | null {
  if (k === undefined || src[k + 1] !== '(') return null;
  let href = '';
  let open = 0;
  for (let j = k + 2; j < src.length && href.length <= ADDRESS_MAX; j++) {
    let c = src[j];
    if (c === '\\' && PUNCT.test(src[j + 1] ?? '')) c = src[++j];
    else if (/\s/.test(c)) return null;
    else if (c === '(') open++;
    else if (c === ')' && open-- === 0) return linkable(href) ? { label: src.slice(from + 1, k), href, end: j + 1 } : null;
    href += c;
    if (href.length === 8 && !ADDRESS_START.test(href)) return null;
  }
  return null;
}

/** Sets a style on every node inside the pairs that were found (each pair as the nodes it is between), in one pass. */
function styleBetween(nodes: Node[], pairs: readonly { from: number; to: number; s: Style }[]): void {
  for (const s of ['b', 'i'] as const) {
    const step = new Int32Array(nodes.length + 1);
    for (const p of pairs) if (p.s === s) (step[p.from]!++, step[p.to]!--);
    for (let k = 0, inside = 0; k < nodes.length; k++) if ((inside += step[k] as number)) nodes[k][s] = true;
  }
}

export function parseInline(src: string, depth = 0): Ch[] {
  const nodes: Node[] = [];
  const closes = brackets(src);
  for (let k = 0; k < src.length; ) {
    const c = String.fromCodePoint(src.codePointAt(k) as number);
    if (c === '\\' && (src[k + 1] === '\n' || PUNCT.test(src[k + 1] ?? ''))) {
      nodes.push(ch(src[k + 1]));
      k += 2;
      continue;
    }
    if (c === '*') {
      let z = k;
      while (src[z] === '*') z++;
      const before = src[k - 1] ?? ' ';
      const after = src[z] ?? ' ';
      nodes.push({ len: z - k, rem: z - k, open: !isSpace(after), close: !isSpace(before), b: false, i: false });
      k = z;
      continue;
    }
    if (c === '[' && depth < 3) {
      const link = linkAt(src, k, closes.get(k));
      if (link) {
        const label = parseInline(link.label || link.href, depth + 1);
        for (const x of label) nodes.push({ ...x, href: link.href });
        k = link.end;
        continue;
      }
    }
    nodes.push(ch(c));
    k += c.length;
  }

  // emphasis, as CommonMark pairs the runs of asterisks (its "multiple of three" rule included)
  const openers: number[] = [];
  const pairs: { from: number; to: number; s: Style }[] = [];
  nodes.forEach((d, at) => {
    if (!('len' in d)) return;
    while (d.close && d.rem > 0) {
      let j = openers.length - 1;
      for (; j >= 0; j--) {
        const o = nodes[openers[j]] as Delim;
        if (!((o.close || d.open) && (o.len + d.len) % 3 === 0 && !(o.len % 3 === 0 && d.len % 3 === 0))) break;
      }
      if (j < 0) break;
      const o = nodes[openers[j]] as Delim;
      const n = o.rem >= 2 && d.rem >= 2 ? 2 : 1;
      pairs.push({ from: openers[j] + 1, to: at, s: n === 2 ? 'b' : 'i' });
      o.rem -= n;
      d.rem -= n;
      openers.length = j + (o.rem > 0 ? 1 : 0);
    }
    if (d.open && d.rem > 0) openers.push(at);
  });
  styleBetween(nodes, pairs);
  return nodes.flatMap((n) => ('len' in n ? chars('*'.repeat(n.rem), n.b, n.i) : [n]));
}

/** A link reads as its words and then the address in brackets (only the address when the words are it); one to a person, as its words. */
function spellLinks(list: readonly Ch[]): Ch[] {
  const out: Ch[] = [];
  let words = '';
  list.forEach((x, k) => {
    out.push(x);
    if (!x.href) return;
    words += x.c;
    const next = list[k + 1];
    if (next?.href === x.href) return;
    if (words !== x.href && !x.href.startsWith(PERSON_HREF)) out.push(...chars(` (${x.href})`, x.b && !!next?.b, x.i && !!next?.i));
    words = '';
  });
  return out;
}

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const html = (list: readonly Ch[]): string => marked(tidy(spellLinks(list)), (s, closing) => `<${closing ? '/' : ''}${s}>`, escapeHtml);
const plain = (list: readonly Ch[]): string => tidy(spellLinks(list)).map((x) => x.c).join('').replace(/\n/g, ' ');

// --- the old inline form → characters → markdown ------------------------------------------------

/** The names of the characters 160 to 255, in order, and the few others a text is likely to hold. */
const LATIN1 = 'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml';
const ENTITIES: ReadonlyMap<string, string> = new Map<string, string>([
  ...LATIN1.split(' ').map((name, k): [string, string] => [name, String.fromCharCode(160 + k)]),
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['lsquo', '‘'], ['rsquo', '’'], ['ldquo', '“'], ['rdquo', '”'], ['ndash', '–'], ['mdash', '—'], ['hellip', '…'], ['bull', '•'], ['dagger', '†'],
]);
const decode = (s: string): string =>
  s.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,7});/gi, (all: string, name: string) => {
    if (name[0] !== '#') return ENTITIES.get(name) ?? all;
    const n = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : all;
  });

function parseOld(s: string): Ch[] {
  const out: Ch[] = [];
  let b = 0;
  let i = 0;
  lines(s).split(/(<\/?(?:b|strong|i|em)\s*>|<br\s*\/?>)/i).forEach((part, k) => {
    if (k % 2 === 0) {
      for (const c of decode(part).replace(CONTROLS, '')) out.push(ch(c, b > 0, i > 0));
      return;
    }
    const tag = /^<(\/?)([a-z]+)/i.exec(part) as RegExpExecArray;
    const name = tag[2].toLowerCase();
    if (name === 'br') out.push(ch('\n'));
    else if (name === 'b' || name === 'strong') b = Math.max(0, b + (tag[1] ? -1 : 1));
    else i = Math.max(0, i + (tag[1] ? -1 : 1));
  });
  return tidy(out);
}

export const escapeInline = (s: string): string => s.replace(/[\\*[\]]/g, '\\$&');
/** A line of plain text that would read as a block of another kind. */
const escapeStart = (l: string): string => (/^(?:[#>]|::)/.test(l) || /^-(?=[\s-]|$)/.test(l) ? `\\${l}` : l.replace(/^(\d{1,9})\.(?=\s|$)/, '$1\\.'));

/** The same words, styled alike (the style of a space does not show). */
const sameStyles = (a: readonly Ch[], b: readonly Ch[]): boolean => a.length === b.length && a.every((x, k) => x.c === b[k].c && (isSpace(x.c) || (x.b === b[k].b && x.i === b[k].i)));

/** One paragraph in the old form as markdown ('' when it says nothing). */
export function paragraphToMarkdown(paragraph: string): string {
  const list = parseOld(paragraph);
  const write = (l: readonly Ch[]) => marked(l, (s) => (s === 'b' ? '**' : '*'), escapeInline).split('\n').map((x) => escapeStart(x.trim())).join('\n');
  // styles that overlap in a way asterisks cannot say are given up, never a word of the text
  for (const simpler of [list, settleSpaces(list.map((x) => ({ ...x, i: x.i && !x.b }))), list.map((x) => ({ ...x, b: false, i: false }))]) {
    const out = write(simpler);
    if (sameStyles(parseInline(out), simpler)) return out;
  }
  return write(list.map((x) => ({ ...x, b: false, i: false })));
}

/** The summary line (plain text) as the large first block. */
function summaryToMarkdown(summary: string | null | undefined): string {
  const line = oneLine(lines(summary ?? '').replace(CONTROLS, ''));
  // a ` #` at the end would read as the closing mark of a heading
  return line ? `# ${escapeInline(line).replace(/(\s)(#+)$/, '$1\\$2')}` : '';
}

/** The document of an old record: its summary line, then its paragraphs ('' when it has neither). */
export function composeNarrative(summary: string | null | undefined, paragraphs: readonly string[] | null | undefined): string {
  return [summaryToMarkdown(summary), ...(paragraphs ?? []).map(paragraphToMarkdown)].filter(Boolean).join('\n\n');
}

// ---------------------------------------------------------------------------------------------
// blocks
// ---------------------------------------------------------------------------------------------

export interface Block {
  /** `shown`: a picture or a card, which has no words of its own. */
  kind: 'h1' | 'h2' | 'p' | 'ul' | 'ol' | 'quote' | 'shown';
  /** As written. */
  lines: string[];
  /** The inline markdown of it. */
  text: string[];
  /** An ordered item's number. */
  n?: number;
  /** The block before it, and what stood between them. */
  prev?: Block;
  gap: string;
}

export function blocksOf(md: string): Block[] {
  const out: Block[] = [];
  let open: Block | null = null;
  let gap = '\n\n';
  const start = (kind: Block['kind'], line: string, text: string, n?: number): Block => {
    const block: Block = { kind, lines: [line], text: [text.trim()], gap, ...(n !== undefined ? { n } : {}), ...(out.length ? { prev: out[out.length - 1] } : {}) };
    out.push(block);
    gap = '\n';
    return block;
  };
  for (const line of lines(md).split('\n')) {
    let m: RegExpExecArray | null;
    if (!line.trim()) {
      open = null;
      gap = '\n\n';
    } else if (isShown(line)) {
      start('shown', line, '');
      open = null;
    } else if ((m = /^ {0,3}(#{1,2})(?:[ \t]+(.*))?$/.exec(line))) {
      start(m[1] === '#' ? 'h1' : 'h2', line, m[2] ?? '');
      open = null;
    } else if ((m = /^ {0,3}-(?:[ \t]+(.*))?$/.exec(line))) open = start('ul', line, m[1] ?? '');
    // only a list that starts at 1 may break into a paragraph ("…in the year\n1872. He…")
    else if ((m = /^ {0,3}(\d{1,9})\.(?:[ \t]+(.*))?$/.exec(line)) && (open?.kind !== 'p' || Number(m[1]) === 1)) open = start('ol', line, m[2] ?? '', Number(m[1]));
    else if ((m = /^ {0,3}>(?:[ \t]+(.*))?$/.exec(line))) {
      const text = (m[1] ?? '').trim();
      if (!text) {
        // an empty line of a quote parts its paragraphs
        gap = open?.kind === 'quote' ? '\n>\n' : '\n\n';
        open = null;
      } else if (open?.kind === 'quote') {
        open.lines.push(line);
        open.text.push(text);
      } else open = start('quote', line, text);
    } else if (open) {
      open.lines.push(line);
      open.text.push(line.trim());
    } else open = start('p', line, line);
  }
  return out;
}

/** Stands for a source mark while a text is read, so that a mark inside bold or italic leaves nothing behind. */
const MARK = '\uE002';

/** Inline markdown as characters, without its source marks (nor the space before one that a stop, a space or the end follows). */
function wordsOf(src: string): Ch[] {
  const list = parseInline(src.replaceAll(MARK, '').replace(NOTE_RE, (all: string, n?: string, key?: string) => (n === undefined && key === undefined ? all : MARK)));
  const out: Ch[] = [];
  list.forEach((x, k) => {
    if (x.c !== MARK) {
      out.push(x);
      return;
    }
    let z = k;
    while (list[z]?.c === MARK) z++;
    const next = list[z]?.c;
    if (next === undefined || isSpace(next) || /[.,;:!?)]/.test(next)) while (out[out.length - 1]?.c === ' ') out.pop();
  });
  return out;
}
const inline = (b: Block): Ch[] => wordsOf(b.text.join('\n'));
const marksIn = (b: Block): string => [...b.text.join('\n').matchAll(NOTE_RE)].filter((m) => m[1] !== undefined || m[2] !== undefined).map((m) => m[0]).join('');

/** Who said a quote: its last line, after an em dash and a space (a quote of one line has none). */
export const ATTRIBUTION_RE = /^—[ \t]+(.*)$/;

/** Each block as a paragraph of the old form ('' for one that says nothing). */
function asParagraphs(blocks: readonly Block[]): string[] {
  let n = 0;
  let last: Block['kind'] | undefined;
  return blocks.map((b) => {
    if (b.kind === 'shown') {
      last = undefined;
      return '';
    }
    const said = b.kind === 'quote' && (b.text.length > 1 || b.gap === '\n>\n') && ATTRIBUTION_RE.test(b.text[b.text.length - 1]);
    const list = said ? wordsOf(b.text.slice(0, -1).join('\n')) : inline(b);
    const by = said ? html(wordsOf(b.text[b.text.length - 1])) : '';
    const out = html(b.kind === 'h1' || b.kind === 'h2' ? list.map((x) => ({ ...x, b: true })) : list);
    if (!out) return by;
    // a list is numbered on from its first item (an empty item is not one)
    if (b.kind === 'ol') n = last === 'ol' ? n + 1 : (b.n ?? 1);
    last = b.kind;
    if (b.kind === 'ul') return `• ${out}`;
    if (b.kind === 'ol') return `${n}. ${out}`;
    if (b.kind === 'quote') return (/^(<\/?[bi]>)*["“‘«]/.test(out) ? out : `“${out}”`) + (by ? ` ${by}` : '');
    return out;
  });
}

/** Where the summary line stands: the first `# ` block that says something. */
const summaryAt = (blocks: readonly Block[]): number => blocks.findIndex((b) => b.kind === 'h1' && plain(inline(b)) !== '');

/** The summary line a document gives (plain text), or null. */
export function deriveSummary(md: string | null | undefined): string | null {
  const blocks = blocksOf(md ?? '');
  const at = summaryAt(blocks);
  return at < 0 ? null : plain(inline(blocks[at]));
}

/** The paragraphs a document gives: every other block, in the old safe inline form. */
export function deriveParagraphs(md: string | null | undefined): string[] {
  const blocks = blocksOf(md ?? '');
  const at = summaryAt(blocks);
  return asParagraphs(blocks).filter((p, k) => p !== '' && k !== at);
}

/** The pairs of equal entries of the longest common subsequence: index in `b` → index in `a`. */
export function common(a: readonly string[], b: readonly string[]): Map<number, number> {
  const w = b.length + 1;
  const best = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i * w + j] = a[i] === b[j] ? best[(i + 1) * w + j + 1] + 1 : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
  const out = new Map<number, number>();
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) out.set(j++, i++);
    else if (best[(i + 1) * w + j] >= best[i * w + j + 1]) i++;
    else j++;
  }
  return out;
}

/**
 * A document after a writer of the old form changed its summary line or its paragraphs: the blocks
 * that still say what they said are kept as they were written; only what differs is composed anew.
 * Pictures and cards, which the old form does not have, stay where they stood, and a paragraph written
 * in the place of another keeps the other's source marks.
 */
export function mergeNarrative(md: string | null | undefined, summary: string | null | undefined, paragraphs: readonly string[] | null | undefined): string {
  const blocks = blocksOf(md ?? '');
  const placeOf = new Map(blocks.map((b, k) => [b, k]));
  const at = summaryAt(blocks);
  const said = asParagraphs(blocks);
  // compared in one spelling: what a paragraph reads as once it has been through the old form
  const spelt = (source: string): string => asParagraphs(blocksOf(paragraphToMarkdown(source)))[0] ?? '';
  const others = blocks.map((b, k) => ({ b, k, p: said[k] && k !== at ? spelt(said[k]) : '' })).filter((x) => x.p !== '');
  const want = (paragraphs ?? []).map((source) => ({ source, p: spelt(source) })).filter((x) => x.p !== '');
  const kept = common(others.map((x) => x.p), want.map((x) => x.p));
  // of a stretch where as many paragraphs went as came, each takes the place of one
  const replaces = new Map<number, Block>();
  for (let j = 0, i = 0; j < want.length; ) {
    let z = j;
    while (z < want.length && !kept.has(z)) z++;
    const end = kept.get(z) ?? others.length;
    if (end - i === z - j) for (let k = j; k < z; k++) replaces.set(k, others[i + k - j].b);
    i = end + 1;
    j = z + 1;
  }
  const out: Block[] = want.flatMap((x, j) => {
    const have = kept.get(j);
    if (have !== undefined) return [others[have].b];
    const was = replaces.get(j);
    return blocksOf(paragraphToMarkdown(x.source) + (was ? marksIn(was) : '')).map((b) => ({ ...b, prev: undefined }));
  });
  const from = (k: number) => out.findIndex((b) => (placeOf.get(b) ?? -1) > k);
  blocks.forEach((b, k) => {
    if (b.kind !== 'shown') return;
    // after the block it followed, else before the next that is still there
    const after = k ? out.indexOf(blocks[k - 1]) : -1;
    const before = from(k);
    out.splice(after >= 0 ? after + 1 : before >= 0 ? before : out.length, 0, b);
  });

  const line = summaryToMarkdown(summary);
  if (line) {
    const unchanged = at >= 0 && plain(inline(blocks[at])) === deriveSummary(line);
    // where it stood: before the first block kept from after it, else after as many as it followed
    const followed = blocks.filter((b, k) => k < at && (b.kind === 'shown' || others.some((x) => x.k === k))).length;
    const next = from(at);
    const place = followed === 0 ? 0 : next >= 0 ? next : Math.min(followed, out.length);
    out.splice(place, 0, unchanged ? blocks[at] : blocksOf(line + (at >= 0 ? marksIn(blocks[at]) : ''))[0]);
  } else {
    // no summary line: another `# ` block must not become one
    out.forEach((b, k) => {
      if (b.kind === 'h1') out[k] = { ...b, kind: 'h2', lines: [`#${b.lines[0].trimStart()}`], prev: undefined };
    });
  }
  return out.map((b, k) => (k ? (b.prev === out[k - 1] ? b.gap : '\n\n') : '') + b.lines.join('\n')).join('');
}

/** How much of a text a change adds and takes away, in characters (compared word by word). */
export function measureChange(before: string | null | undefined, after: string | null | undefined): { added: number; removed: number } {
  const a = (before ?? '').match(/\s+|[^\s]+/g) ?? [];
  const b = (after ?? '').match(/\s+|[^\s]+/g) ?? [];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const size = (words: readonly string[]) => words.reduce((n, w) => n + w.length, 0);
  // two very long rewrites are counted whole rather than compared
  const same = x.length * y.length <= 4_000_000 ? size([...common(x, y).values()].map((k) => x[k])) : 0;
  return { added: size(y) - same, removed: size(x) - same };
}
