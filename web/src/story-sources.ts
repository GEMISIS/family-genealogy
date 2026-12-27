/* The sources of a story as a reader sees them: which come first, the number each is shown with, and what its line in
   the list says. One counting for the reading pages (stories.ts, life-story.ts), the editor (story-desk.ts) and an
   administrator's before and after (story-review.ts).

   The number on the page is not the record's: it is the place of the source among those the story cites, by where each
   is cited first (1, 2, 3 …), and a source cited again keeps it. A source of the story that no mark points at is a
   general one ("Also drawn on"), and has none.

   Pure (tested without a page). */
import { safeHref } from './md.ts';
import { marksOf } from './story-md.ts';
import type { SourceMark, StoryDoc } from './story-md.ts';
import type { Source } from './types.ts';

export interface CitedSource {
  mark: SourceMark;
  /** the number it is shown with */
  no: number;
  /** the places that cite it: which marks of the story, counted from 0 in the order they are read */
  at: number[];
}

/** The sources some marks point at, each once, numbered by first appearance. */
export function numbered(marks: readonly SourceMark[]): CitedSource[] {
  const out: CitedSource[] = [], found = new Map<SourceMark, CitedSource>();
  marks.forEach((mark, i) => {
    let c = found.get(mark);
    if (!c) { c = { mark, no: out.length + 1, at: [] }; found.set(mark, c); out.push(c); }
    c.at.push(i);
  });
  return out;
}
/** The sources a story cites, numbered. */
export const citedSources = (doc: StoryDoc): CitedSource[] => numbered(marksOf(doc));
/** The general sources that are shown as such: one the text cites is in the numbered list already. */
export const onlyGeneral = (general: readonly SourceMark[], cited: readonly CitedSource[]): SourceMark[] => general.filter((m, i) => general.indexOf(m) === i && !cited.some((c) => c.mark === m));

/* ---------- a source that comes with a draft ---------- */

/** As it is sent and kept with a draft: `ref` is the key its marks have in the text. */
export interface DraftSource { ref: string; title: string; url?: string; citation?: string }
/** The longest title, link and "where it is from" the server takes. */
export const SOURCE_LIMITS = { title: 300, url: 500, citation: 2000 } as const;
/** Said of a longer one (a field takes more, so that nothing pasted is cut off unseen). */
export const LONG_LINK = 'That address is too long: at most ' + SOURCE_LIMITS.url + ' characters. Leave out what a search added to it (often everything after a “?”), or describe where the source can be found instead.';

const KEY = /^[a-z][a-z0-9-]{0,31}$/;
/** Whether some words are a key a mark may have. */
export const isKey = (s: string): boolean => KEY.test(s);
/** A key for a new source, from its title, that none of `taken` is. */
export function newKey(title: string, taken: Iterable<string>): string {
  const used = new Set(taken), words = title.normalize('NFKD').replace(/[\u0300-\u036f'’]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '');
  const stem = words.slice(0, 24).replace(/-+$/, '') || 'source';
  let key = stem;
  for (let n = 2; used.has(key); n++) key = stem + '-' + n;
  return key;
}
/** What came with a draft, as it is kept here, whatever it arrived as: one without a key of its own is given one. */
export function draftSources(list: unknown): DraftSource[] {
  const out: DraftSource[] = [], rows = (Array.isArray(list) ? list : []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  const s = (x: Record<string, unknown>, k: string): string => { const v = x[k]; return typeof v === 'string' ? v.trim() : ''; };
  const keys = rows.map((x) => s(x, 'ref')).filter(isKey);
  rows.forEach((x) => {
    const title = s(x, 'title'), url = s(x, 'url'), citation = s(x, 'citation');
    if (!title) return;
    const ref = isKey(s(x, 'ref')) ? s(x, 'ref') : newKey(title, keys.concat(out.map((d) => d.ref)));
    if (!out.some((d) => d.ref === ref)) out.push({ ref, title, ...(url ? { url } : {}), ...(citation ? { citation } : {}) });
  });
  return out;
}
/** One of those in the shape every other source has, as publishing makes it one (it has no number in the record yet). */
export const asSource = (d: DraftSource): Source => ({ n: 0, title: d.title, ...(d.url ? { url: d.url } : {}), ...(d.citation ? { says: d.citation } : {}) });

/** A web address as typed ("www.example.org" too), or '' when it is not one. */
export function webAddress(typed: string): string {
  const t = typed.trim();
  if (/^https?:\/\//i.test(t)) return safeHref(t);
  return /^[^\s/:@]+\.[a-z]{2,}(?=$|[/?#:])/i.test(t) ? safeHref('https://' + t) : '';
}
/* two links to one page: the end slash and the part after # make no difference (the server's rule) */
function page(url: string | undefined): string {
  const t = (url || '').trim();
  try { const x = new URL(t); x.hash = ''; return x.toString().replace(/\/+$/, ''); } catch { return t; }
}
const words = (s: string | null | undefined): string => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
/** Whether two are the same source, as the server decides it when a story is published: the same page, else the same title and
    the same words on where it is from (without any, only where neither has a link). */
export function sameSource(a: Source, b: Source): boolean {
  if (page(a.url) && page(a.url) === page(b.url)) return true;
  return words(a.title) === words(b.title) && words(a.says) === words(b.says) && (!!words(a.says) || (!page(a.url) && !page(b.url)));
}

/** The sources that came with a draft, without one that only says again, with no number of its own, a source of the record
    the story cites: a member's story is sent with a source even when all it cites is in the record (story-edit.ts). */
export const withoutTwins = (fresh: readonly DraftSource[], marks: readonly SourceMark[], known: Record<number, Source>): DraftSource[] =>
  fresh.filter((d) => marks.includes(d.ref) || !marks.some((m) => typeof m === 'number' && !!known[m] && sameSource(known[m], asSource(d))));

/* ---------- what its line says ---------- */

/** The site a link leads to, as people say it ("example.org"), or ''. */
export function siteOf(url: string | undefined): string {
  const href = safeHref(url || '');
  if (!href) return '';
  try { return new URL(href).hostname.replace(/^www\./, ''); } catch { return ''; }
}
/* one source of each kind ("other" says nothing) */
const KIND_ONE: Record<string, string> = { vital: 'Birth, marriage or death record', census: 'Census', probate: 'Will or estate', land: 'Land record', court: 'Court record', church: 'Church register', military: 'Military record', immigration: 'Immigration record', obituary: 'Obituary', newspaper: 'Newspaper', headstone: 'Grave', book: 'Book or journal', 'county-history': 'Local history', 'compiled-tree': 'Compiled tree', 'archive-index': 'Archive index', museum: 'Museum', yearbook: 'Yearbook', 'family-statement': 'Family statement' };
/** Where a source is from, in one quiet line: what kind it is, who holds it and where in it, the site of its link. */
export const whereOf = (s: Source): string => [KIND_ONE[s.kind || ''] || '', s.heldBy || '', s.reference || '', siteOf(s.url)].filter((x, i, l) => x && l.indexOf(x) === i).join(' · ');
/** That and what it says, in one line, for a list with little room. */
export const lineOf = (s: Source): string => [whereOf(s), s.says || ''].filter(Boolean).join(' · ');
/** a, b, c … for the places that cite one source (after z: aa, ab). */
export const letterOf = (i: number): string => (i >= 26 ? letterOf(Math.floor(i / 26) - 1) : '') + String.fromCharCode(97 + (i % 26));

/* ---------- what the server says is wrong with one ---------- */

/** A refusal that is about a source, in the words of the page: where it is (`list`: under the editor) and what to do.
    Null when it is about something else. `sent`: the new sources as they were sent; `cited`: the story's numbers. */
export function sourceTrouble(code: string | undefined, message: string, sent: readonly { title: string }[], cited: readonly CitedSource[]): { at: 'text' | 'list'; msg: string } | null {
  const one = /^sources\[(\d+)\]: (.*)$/s.exec(message);
  if (code === 'invalid_source') {
    const what = one ? sent[Number(one[1])] : undefined, why = one ? one[2] : message;
    return { at: 'list', msg: (what ? 'The source “' + what.title + '”: ' : '') + (what ? why.charAt(0).toLowerCase() + why.slice(1) : why) };
  }
  if (code !== 'invalid_story' && code !== 'invalid_change') return null;
  if (/^generalSources: /.test(message)) return { at: 'list', msg: 'A source under “Also drawn on” is not in the family record any more. Remove it, then save again.' };
  const gone = /^line \d+: (?:source (\d+) is not in the record|the mark \[\^([a-z0-9-]+)\] has no source)/.exec(message);
  if (!gone) return null;
  const mark: SourceMark = gone[1] ? Number(gone[1]) : gone[2], c = cited.find((x) => x.mark === mark);
  return { at: 'text', msg: 'The source with the number ' + (c ? c.no : '') + ' in the text is not in the family record any more. Choose the number, then choose another source or remove it.' };
}
