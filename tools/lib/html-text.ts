/* The readable text of a saved web page (tools/archive.ts, tools/archive-fallback.ts).

   The archive keeps, beside each saved HTML page, a .txt of what a reader would see, and decides from that
   text whether the page is a real copy or a "prove you are human" wall. Those files and decisions were
   first made with Python's html.parser and html.unescape, so this is that tokenizer, step for step (same
   patterns, same tolerance of broken markup, same handling of text cut off at the end of the file): the
   same page must keep giving the same text. It finds tags and text; it does not build a tree. */
import { NAMED } from './html-entities.ts';

// ---- character references -------------------------------------------------------------------------------
const CHARREF = /&(#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[^\t\n\f <&#;]{1,32};?)/gu;

// Windows-1252 bytes written as numeric references (&#150; for a dash): what browsers show for them
const WINDOWS: Record<number, string> = {
  0x00: '\ufffd', 0x0d: '\r', 0x80: '\u20ac', 0x81: '\x81', 0x82: '\u201a', 0x83: '\u0192', 0x84: '\u201e', 0x85: '\u2026',
  0x86: '\u2020', 0x87: '\u2021', 0x88: '\u02c6', 0x89: '\u2030', 0x8a: '\u0160', 0x8b: '\u2039', 0x8c: '\u0152', 0x8d: '\x8d',
  0x8e: '\u017d', 0x8f: '\x8f', 0x90: '\x90', 0x91: '\u2018', 0x92: '\u2019', 0x93: '\u201c', 0x94: '\u201d', 0x95: '\u2022',
  0x96: '\u2013', 0x97: '\u2014', 0x98: '\u02dc', 0x99: '\u2122', 0x9a: '\u0161', 0x9b: '\u203a', 0x9c: '\u0153', 0x9d: '\x9d',
  0x9e: '\u017e', 0x9f: '\u0178',
};

// code points a reference may not name: they give nothing
function invalidCodePoint(n: number): boolean {
  return (n >= 0x1 && n <= 0x8) || (n >= 0xe && n <= 0x1f) || (n >= 0x7f && n <= 0x9f) || (n >= 0xfdd0 && n <= 0xfdef) || n === 0xb ||
    (n >= 0xfffe && (n & 0xfffe) === 0xfffe);
}

function charref(s: string): string {
  if (s[0] === '#') {
    const hex = s[1] === 'x' || s[1] === 'X';
    const num = parseInt(s.slice(hex ? 2 : 1).replace(/;+$/, ''), hex ? 16 : 10);
    if (num in WINDOWS) return WINDOWS[num]!;
    if ((num >= 0xd800 && num <= 0xdfff) || num > 0x10ffff) return '\ufffd';
    if (invalidCodePoint(num)) return '';
    return String.fromCodePoint(num);
  }
  const whole = NAMED.get(s);
  if (whole !== undefined) return whole;
  // the longest name the text begins with ("&notit;" is "¬it;"), as the standard says
  const chars = Array.from(s);
  for (let x = chars.length - 1; x > 1; x--) {
    const hit = NAMED.get(chars.slice(0, x).join(''));
    if (hit !== undefined) return hit + chars.slice(x).join('');
  }
  return '&' + s;
}

/** "&amp;" -> "&", "&#233;" -> "é", "&eacute" -> "é": every character reference in the text. */
export function unescape(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(CHARREF, (_m, ref: string) => charref(ref));
}

// ---- the tokenizer --------------------------------------------------------------------------------------
// The three patterns below are the ones the files were made with; they are matched at a position (sticky).
const TAGFIND = /([a-zA-Z][^\t\n\r\f />]*)(?:[\t\n\r\f ]|\/(?!>))*/y;
const ATTRFIND = /((?<=['"\t\n\r\f /])[^\t\n\r\f />][^\t\n\r\f /=>]*)([\t\n\r\f ]*=[\t\n\r\f ]*('[^']*'|"[^"]*"|(?!['"])[^>\t\n\r\f ]*))?(?:[\t\n\r\f ]|\/(?!>))*/y;
const LOCATETAGEND = /[a-zA-Z][^\t\n\r\f />]*[\t\n\r\f /]*(?:(?<=['"\t\n\r\f /])[^\t\n\r\f />][^\t\n\r\f /=>]*(?:[\t\n\r\f ]*=[\t\n\r\f ]*(?:'[^']*'|"[^"]*"|(?!['"])[^>\t\n\r\f ]*))?[\t\n\r\f /]*)*>?/y;
const COMMENT_CLOSE = /--!?>/g;
const COMMENT_ABRUPT = /-?>/y;
const LETTER = /[a-zA-Z]/;

/** White space as the first tools counted it: JavaScript's \s adds U+FEFF and leaves out U+001C..U+001F and U+0085. */
export const SPACE = '\\t\\n\\x0b\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const ONE_SPACE = new RegExp(`[${SPACE}]`);
// from both ends by hand: the pattern "spaces, then the end" is tried anew at every space of a long run that
// is not at the end, which takes minutes for a page of white space
export function trim(s: string): string {
  let from = 0, to = s.length;
  while (from < to && ONE_SPACE.test(s[from]!)) from++;
  while (to > from && ONE_SPACE.test(s[to - 1]!)) to--;
  return s.slice(from, to);
}

function endAt(re: RegExp, s: string, at: number): number {
  re.lastIndex = at;
  return re.exec(s) ? re.lastIndex : -1;
}

export interface TagHandler {
  start(tag: string): void;
  end(tag: string): void;
  data(text: string): void;
}

const RAW_TEXT = new Set(['script', 'style']);      // nothing inside is markup until the closing tag
const ESCAPABLE = new Set(['textarea', 'title']);   // the same, but character references still count

/** Walk the page once, calling the handler for each tag and each run of text. A tag or reference that is cut
    off at the end of the file is left unread (the page was fed in whole, without an "end of input" mark). */
export function tokenize(raw: string, on: TagHandler): void {
  const n = raw.length;
  let i = 0;
  // inside <script>, <style>, <textarea>, <title> only the closing tag ends the text (`closing` finds it)
  const mode: { closing: RegExp | null; escapable: boolean } = { closing: null, escapable: true };

  const startTag = (at: number): number => {
    const endpos = endAt(LOCATETAGEND, raw, at + 1);
    if (endpos < 0 || raw[endpos - 1] !== '>') return -1;
    TAGFIND.lastIndex = at + 1;
    const m = TAGFIND.exec(raw);
    if (!m) throw new Error('start tag without a name');
    const tag = m[1]!.toLowerCase();
    let k = TAGFIND.lastIndex;
    while (k < endpos) {
      const next = endAt(ATTRFIND, raw, k);
      if (next < 0) break;
      k = next;
    }
    const tail = trim(raw.slice(k, endpos));
    if (tail !== '>' && tail !== '/>') {
      on.data(raw.slice(at, endpos));
      return endpos;
    }
    if (tail.endsWith('/>')) {
      // XHTML-style empty tag: <span attr="value" />
      on.start(tag);
      on.end(tag);
    } else {
      on.start(tag);
      if (RAW_TEXT.has(tag) || ESCAPABLE.has(tag)) {
        mode.closing = new RegExp(`</${tag}(?=[\\t\\n\\r\\f />])`, 'gi');
        mode.escapable = ESCAPABLE.has(tag);
      }
    }
    return endpos;
  };

  const bogusComment = (at: number): number => {
    const pos = raw.indexOf('>', at + 2);
    return pos === -1 ? -1 : pos + 1;
  };

  const endTag = (at: number): number => {
    if (raw.indexOf('>', at + 2) < 0) return -1;
    if (!LETTER.test(raw[at + 2] ?? '')) return raw[at + 2] === '>' ? at + 3 : bogusComment(at);   // "</>" is ignored
    const j = endAt(LOCATETAGEND, raw, at + 2);
    if (j < 0 || raw[j - 1] !== '>') return -1;
    TAGFIND.lastIndex = at + 2;
    const m = TAGFIND.exec(raw);
    if (!m) throw new Error('end tag without a name');
    on.end(m[1]!.toLowerCase());
    mode.closing = null;
    mode.escapable = true;
    return j;
  };

  const comment = (at: number): number => {
    COMMENT_CLOSE.lastIndex = at + 4;
    if (COMMENT_CLOSE.exec(raw)) return COMMENT_CLOSE.lastIndex;
    return endAt(COMMENT_ABRUPT, raw, at + 4);
  };

  const declaration = (at: number): number => {
    if (raw.startsWith('<![CDATA[', at)) {
      const j = raw.indexOf(']]>', at + 9);
      return j < 0 ? -1 : j + 3;
    }
    if (raw.slice(at, at + 9).toLowerCase() === '<!doctype') {
      const gt = raw.indexOf('>', at + 9);
      return gt === -1 ? -1 : gt + 1;
    }
    return bogusComment(at);
  };

  while (i < n) {
    let j: number;
    const inside = mode.closing;
    if (!inside) {
      j = raw.indexOf('<', i);
      if (j < 0) {
        // No more tags. A "&" in the last few characters with no space or ";" after it may be a reference cut
        // in half: that tail is left unread.
        const amp = raw.lastIndexOf('&');
        if (amp >= Math.max(i, n - 34) && !/[\t\n\r\f ;]/.test(raw.slice(amp))) break;
        j = n;
      }
    } else {
      inside.lastIndex = i;
      const m = inside.exec(raw);
      if (!m) break;
      j = m.index;
    }
    if (i < j) on.data(mode.escapable ? unescape(raw.slice(i, j)) : raw.slice(i, j));
    i = j;
    if (i === n) break;
    let k: number;
    if (LETTER.test(raw[i + 1] ?? '')) k = startTag(i);
    else if (raw.startsWith('</', i)) k = endTag(i);
    else if (raw.startsWith('<!--', i)) k = comment(i);
    else if (raw.startsWith('<?', i)) k = raw.indexOf('>', i + 2) < 0 ? -1 : raw.indexOf('>', i + 2) + 1;
    else if (raw.startsWith('<!', i)) k = declaration(i);
    else if (i + 1 < n) {
      on.data('<');
      k = i + 1;
    } else break;
    if (k < 0) break;   // cut off in the middle of a tag: the rest is not read
    i = k;
  }
}

// ---- page -> text ---------------------------------------------------------------------------------------
const UNSEEN = new Set(['script', 'style', 'noscript', 'svg', 'head']);
const BREAKS = new Set(['p', 'br', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'td', 'pre']);
const BLANK_LINES = new RegExp(`\\n[${SPACE}]*\\n+`, 'g');

/** What a reader sees of an HTML page: no scripts, styles or head; a new line at each block; runs of spaces
    closed up. `verticalTab` says whether a vertical tab counts as a space to close up (the second pass of the
    archive has always counted it, the first has not). */
export function toText(raw: string, verticalTab = false): string {
  const out: string[] = [];
  let skip = 0;
  try {
    tokenize(raw, {
      start(tag) {
        if (UNSEEN.has(tag)) skip += 1;
        if (BREAKS.has(tag)) out.push('\n');
      },
      end(tag) {
        if (UNSEEN.has(tag) && skip) skip -= 1;
      },
      data(text) {
        if (!skip) out.push(text);
      },
    });
  } catch {
    // markup too broken to walk any further: keep the text found so far
  }
  // (references are resolved a second time here, as they always were: "&amp;lt;" ends up as "<")
  const text = unescape(out.join('')).replace(verticalTab ? /[ \t\r\f\v]+/g : /[ \t\r\f]+/g, ' ');
  return trim(text.replace(BLANK_LINES, '\n\n'));
}

/** Length in characters (code points): an emoji counts once, as it did for the thresholds these tools use. */
export function length(s: string): number {
  let n = s.length;
  for (let i = 0; i < s.length - 1; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { n -= 1; i += 1; }
    }
  }
  return n;
}

/** The first `count` characters (code points). */
export function head(s: string, count: number): string {
  let i = 0;
  for (let taken = 0; taken < count && i < s.length; taken++) {
    const c = s.charCodeAt(i);
    i += c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && s.charCodeAt(i + 1) >= 0xdc00 && s.charCodeAt(i + 1) <= 0xdfff ? 2 : 1;
  }
  return s.slice(0, i);
}
