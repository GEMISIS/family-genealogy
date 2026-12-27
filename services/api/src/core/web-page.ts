/**
 * What a fetched file is, and whether it is worth keeping as the copy of a cited page. Pure: bytes in,
 * an answer out.
 *
 * What a file is comes from its bytes, never from the type its server named. A page is only a copy when a
 * reader would find the source in it: a "prove you are human" wall, a request for consent, a login form,
 * a "page not found" served as a page and a page with next to nothing on it are refused, each with its reason.
 */
import { SPACE, head, length, tokenize, trim } from '../../../../tools/lib/html-text.ts';

/** Why a cited address gave no copy (fh.source_fetch.reason; the list is also in db/schema/019). */
export const COPY_FAILURES = ['bad-address', 'not-public', 'unreachable', 'timeout', 'redirects', 'too-large', 'status', 'not-found', 'blocked', 'consent', 'login', 'empty', 'unsupported', 'storage', 'interrupted'] as const;
export type CopyFailure = (typeof COPY_FAILURES)[number];

/** A page or a text may be this large; a PDF or a picture may be as large as the fetch allows. */
export const MAX_PAGE_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
/** Tags and runs of text one walk over a page reads before the page is given up as too large: what bounds the time
    a page can take, whatever it is made of. A page of 5 MB written for readers has a fraction of this. */
export const MAX_PAGE_PARTS = 600_000;
/** Characters a reader sees on a page worth keeping, and bytes in a file worth keeping. */
const MIN_TEXT = 200;
const MIN_BYTES = 400;

export type FileExt = 'html' | 'txt' | 'pdf' | 'jpg' | 'png' | 'gif' | 'webp' | 'tif';
export type ReadFile = { ok: true; ext: FileExt; /** Of a page or a text: what a reader sees of it. */ text?: string; title?: string } | { ok: false; reason: CopyFailure };

const refused = (reason: CopyFailure): ReadFile => ({ ok: false, reason });
const ascii = (b: Uint8Array, from: number, to: number): string => String.fromCharCode(...b.subarray(from, to));

/** The formats told by their first bytes; null for anything else (a page, a text, or something not kept). */
export function binaryExt(b: Uint8Array): Exclude<FileExt, 'html' | 'txt'> | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (ascii(b, 0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (/^GIF8[79]a/.test(ascii(b, 0, 6))) return 'gif';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'webp';
  if (ascii(b, 0, 4) === 'II*\0' || ascii(b, 0, 4) === 'MM\0*') return 'tif';
  // a few bytes in front of a PDF's own first line are allowed, and seen
  if (/^[\s\S]{0,16}%PDF-\d/.test(ascii(b, 0, 32))) return 'pdf';
  return null;
}

/** The bytes as text, in the charset their mark or their own `<meta>` names, else UTF-8, else Windows-1252. Null: not text. */
export function decodeText(b: Uint8Array): string | null {
  const start = ascii(b, 0, 2048);
  const utf16 = b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : null;
  if (!utf16 && start.includes('\0')) return null;
  const named = utf16 ?? /<meta[^>]{0,200}charset\s*=\s*["']?([a-z0-9_:-]{2,40})/i.exec(start)?.[1];
  // (a page that says UTF-16 in readable letters is not in UTF-16)
  if (named && (utf16 || !/^utf-?(8|16)/i.test(named))) {
    try {
      return new TextDecoder(named).decode(b);
    } catch {
      // a charset nobody knows: read it as if none was named
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('windows-1252').decode(b);
  }
}

const UNSEEN = new Set(['script', 'style', 'noscript', 'svg', 'head', 'template', 'select']);
/** The parts of a page around what it says. */
const AROUND = new Set(['nav', 'footer']);
const BLOCKS = new Set(['p', 'div', 'section', 'article', 'header', 'main', 'table', 'ul', 'ol', 'dl', 'blockquote', 'pre', 'figure', 'form', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const LINES = new Set(['br', 'li', 'tr', 'dt', 'dd', 'figcaption', 'caption', 'option']);
const CELLS = new Set(['td', 'th']);
const BLANK_LINES = new RegExp(`\\n[${SPACE}]*\\n[${SPACE}]*`, 'g');

class TooManyParts extends Error {}

function seen(html: string, unseen: ReadonlySet<string>, around: ReadonlySet<string>): { title: string; text: string } {
  const out: string[] = [];
  const title: string[] = [];
  let skip = 0;
  let pre = 0;
  let inTitle = false;
  let parts = 0;
  const count = () => {
    if (++parts > MAX_PAGE_PARTS) throw new TooManyParts();
  };
  const gone = (tag: string) => unseen.has(tag) || around.has(tag);
  try {
    tokenize(html, {
      start(tag) {
        count();
        if (gone(tag)) skip++;
        if (tag === 'title') inTitle = !title.length;
        if (tag === 'pre') pre++;
        if (skip) return;
        if (BLOCKS.has(tag)) out.push('\n\n');
        else if (LINES.has(tag)) out.push('\n');
        else if (CELLS.has(tag)) out.push(' | ');
      },
      end(tag) {
        count();
        if (gone(tag) && skip) skip--;
        if (tag === 'title') inTitle = false;
        if (tag === 'pre' && pre) pre--;
        if (!skip && BLOCKS.has(tag)) out.push('\n\n');
      },
      data(text) {
        count();
        if (inTitle) title.push(text);
        else if (!skip) out.push(pre ? text : text.replace(/[\r\n]+/g, ' '));
      },
    });
  } catch (e) {
    if (e instanceof TooManyParts) throw e;
    // markup too broken to walk any further: the text found so far stands
  }
  const text = out.join('').replace(/[ \t\r\f\v\u00a0]+/g, ' ').replace(/ \n/g, '\n').replace(/(^|\n)[ |]+/g, '$1').replace(BLANK_LINES, '\n\n');
  return { title: trim(title.join('').replace(/\s+/g, ' ')).slice(0, 300), text: trim(text) };
}

/** What a reader sees of a page: a line for each row and list item, a blank line between paragraphs, no menus or scripts. */
export function pageText(html: string): { title: string; text: string } {
  const whole = seen(html, UNSEEN, new Set());
  const lean = seen(html, UNSEEN, AROUND);
  // a menu that is never closed would take the page with it: then the menus stay
  return lean.text.length >= MIN_TEXT && lean.text.length * 5 >= whole.text.length ? lean : whole;
}

const BOT = /just a moment|checking (if the site connection|your browser)|enable (javascript|cookies)|javascript is (disabled|required)|are you a (robot|human)|not a robot|captcha|verify(ing)? (that )?you are (a )?human|unusual traffic|pardon our interruption|request (was |has been )?blocked|you have been blocked|access (to this (page|site) (has been |is |was ))?denied|403 forbidden|attention required|ddos protection|complete the security check/i;
/** What the pages of the usual gatekeepers carry in their markup (looked for only where there is little to read). */
const BOT_MARKUP = /_cf_chl_opt|cf-chl-|px-captcha|_incapsula_resource|incapsula incident|awswafcookiedomainlist|gokuprops|captcha-delivery\.com/i;
const CONSENT = /before you continue|we value your privacy|(accept|allow|reject) all( cookies)?|cookie (consent|preferences|settings)|consent to (the use of )?cookies/i;
const LOGIN = /(sign|log) ?in to (continue|view|see|access|your account)|(please|must|need to) (sign|log) ?in(?! to (comment|reply|post|edit))|create (a |your )?free account|create an account to|start (a |your )?free trial|subscribe to (view|read|continue)/i;
const PASSWORD = /<input[^>]{0,400}type\s*=\s*["']?password/i;
// only what is said of the page itself: a record that was not found, or a church that no longer exists, is what sources tell of
const NOT_FOUND = /page (was |could |can ?)?not (be )?found|404 not found|error 404|404 error|page (you are looking for|you requested) .{0,40}(no longer|not|n['’]t)\b/i;
const LOGIN_PATH = /(^|\/)(log-?in|sign-?in|log-?on|sign-?on|sso|auth|authorize|authenticate)(\/|\.|$)/i;
const LOGIN_HOST = /^(login|signin|auth|sso|accounts?|idp)\./i;

const parsed = (url: string): URL | null => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};

/** Why a page is not a copy of what was cited, or null when it is one. A long page is taken at its word: the walls are short. */
export function pageRefusal(page: { html: string; title: string; text: string }, asked: string, got: string): CopyFailure | null {
  const n = length(page.text);
  const top = `${page.title}\n${head(page.text, 900)}`;
  const [from, to] = [parsed(asked), parsed(got)];
  if (n < 1500 && (BOT.test(top) || BOT_MARKUP.test(page.html))) return 'blocked';
  if ((to && /^consent\./i.test(to.hostname)) || (n < 1000 && CONSENT.test(top))) return 'consent';
  const sentToLogin = to && from && ((LOGIN_PATH.test(to.pathname) && !LOGIN_PATH.test(from.pathname)) || (LOGIN_HOST.test(to.hostname) && to.hostname !== from.hostname));
  if (sentToLogin || (n < 2000 && LOGIN.test(top)) || (n < 1500 && PASSWORD.test(page.html))) return 'login';
  if (n < 2000 && (NOT_FOUND.test(top) || /^\W*(404|not found)\b/i.test(page.title))) return 'not-found';
  return n < MIN_TEXT ? 'empty' : null;
}

/** Reads one fetched file: what it is, its readable text, or why it is not kept. `asked`: the cited address; `got`: where the bytes came from. */
export function readWebFile(bytes: Uint8Array, asked: string, got: string): ReadFile {
  const binary = binaryExt(bytes);
  if (binary) return bytes.length < MIN_BYTES ? refused('empty') : { ok: true, ext: binary };
  if (!bytes.length) return refused('empty');
  const raw = decodeText(bytes);
  if (raw === null) return refused('unsupported');
  if (bytes.length > MAX_PAGE_BYTES) return refused('too-large');
  const isPage = /<(!doctype\s+html|html|head|title|meta|body|table|div|h1|p|pre)\b/i.test(raw.slice(0, 4096));
  let page: { title: string; text: string };
  try {
    page = isPage ? pageText(raw) : { title: '', text: trim(raw) };
  } catch (e) {
    if (e instanceof TooManyParts) return refused('too-large');
    throw e;
  }
  const why = pageRefusal({ html: isPage ? raw : '', ...page }, asked, got);
  if (why) return refused(why);
  return { ok: true, ext: isPage ? 'html' : 'txt', text: page.text, title: page.title };
}
