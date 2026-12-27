/* A story as one markdown document: the life story's subset (md.ts, whose inline and block reading this uses) with
   a little more. The grammar is the server's (services/api/src/core/story-md.ts, whose header has it in full):

     blocks   a paragraph; "# " the large opening line; "## " a heading; "- " a list; "1. " a numbered list;
              "> " a quote, whose last line may be "> — who said it, where and when" (a line ">" parts its paragraphs);
              a picture on a line of its own "![caption](picture:<id>)"; a card on a line of its own
              "::person <id>", "::place <id>" or "::journey <id>", each with an optional " | note"
     inline   **bold**, *italic*, [words](https://…), [words](person:<id>), [^12] (source 12 of the record),
              [^mill-ledger] (a source that comes with a draft, by its key: a letter, then letters, digits and hyphens;
              publishing makes it a source of the record and the mark its number, so a story that is up has none),
              and a backslash before any ASCII punctuation

   A picture that is still being added is written "![caption](upload:<upload id>)" in what the editor sends; the
   server makes it a picture and rewrites the reference before anything is stored.

   Pure (tested without a page): `parseStory` to a small tree, `renderStory` to HTML with everything escaped,
   `serialiseStory`, and `rewriteStory`, which keeps every block nobody changed exactly as it was written. */
import { LIFE, isMark, linesOf, readRuns, renderRuns, tidyRuns, unitsOf, writeRuns, writeUnit } from './md.ts';
import type { Dialect, Run } from './md.ts';

/** The longest story that can be saved (the server's). */
export const STORY_MAX = 60000;

export type CardKind = 'person' | 'place' | 'journey';
export type StoryBlock =
  | { type: 'p' | 'big' | 'h'; runs: Run[] }
  | { type: 'ul' | 'ol'; items: Run[][]; start?: number }
  /** `by`: who said or wrote it, where and when */
  | { type: 'quote'; paras: Run[][]; by?: Run[] }
  /** `ref`: "picture:<id>", or "upload:<upload id>" for one that is still being added */
  | { type: 'picture'; ref: string; caption: Run[] }
  | { type: 'card'; card: CardKind; id: string; note?: string };
export type StoryDoc = StoryBlock[];

const PERSON = /^person:([A-Za-z0-9_.-]{1,200})$/;
/** The person a link leads to, or ''. */
export const personOf = (href: string | undefined): string => (href ? PERSON.exec(href)?.[1] ?? '' : '');

const STORY: Dialect = {
  href: (url) => (personOf(url) ? url : LIFE.href(url)),
  link: (url) => url.startsWith('person:') || LIFE.link(url),
  notes: true,
  guard: (l) => l.replace(/^(::|!\[)/, '\\$1'),
};
/** Words kept as a story keeps them. */
export const storyRuns = (runs: readonly Run[]): Run[] => tidyRuns(runs, STORY);

/* ---------- reading ---------- */

const PICTURE = /^ {0,3}!\[(.*)\]\((picture|upload):([^()\s]+)\)[ \t]*$/;
const CARD = /^ {0,3}::(person|place|journey)[ \t]+([^|\s]+)[ \t]*(?:\|(.*))?$/;
const BY = /^—[ \t]+(.*)$/;

/** One block with the lines it was written on, and the empty lines (or none) before it. */
interface Written { block: StoryBlock; raw: string; from: number; to: number }

function special(line: string): StoryBlock | null {
  const p = PICTURE.exec(line);
  if (p && !/(?<!\\)\]\((?:picture|upload):/.test(p[1])) return { type: 'picture', ref: p[2] + ':' + p[3], caption: readRuns(p[1], STORY) };
  const c = CARD.exec(line);
  if (!c) return null;
  const note = c[3]?.replace(/\s+/g, ' ').trim();
  return { type: 'card', card: c[1] as CardKind, id: c[2], ...(note ? { note } : {}) };
}

/* the attribution is the last line of a quote of more than one line */
function quoted(lines: readonly string[]): StoryBlock {
  const words = lines.filter((l) => l.trim()).map((l) => (/^ {0,3}>[ \t]*(.*)$/.exec(l)?.[1] ?? l).trim());
  while (words.length && !words[words.length - 1]) words.pop();
  const by = words.length > 1 ? BY.exec(words[words.length - 1]) : null;
  if (by) words.pop();
  const paras = words.join('\n').split(/\n{2,}/).map((p) => readRuns(p, STORY)).filter((r) => r.length), who = by ? readRuns(by[1], STORY) : [];
  return { type: 'quote', paras, ...(who.length ? { by: who } : {}) };
}

function read(md: string): Written[] {
  const all = linesOf(md), out: Written[] = [];
  const text = (from: number, to: number): void => {
    const chunk = all.slice(from, to), units = unitsOf(chunk.join('\n'), STORY);
    for (let i = 0; i < units.length;) {
      const first = units[i];
      let j = i + 1;
      /* the lines of one list, and the paragraphs of one quote, are one block */
      if (first.type === 'ul' || first.type === 'ol') while (j < units.length && units[j].type === first.type) j++;
      else if (first.type === 'quote') while (j < units.length && units[j].type === 'quote' && units[j].gap !== '\n\n') j++;
      const last = units[j - 1], a = first.at, z = last.at + last.lines.length, raw = chunk.slice(a, z);
      const block: StoryBlock = first.type === 'ul' || first.type === 'ol'
        ? { type: first.type, items: units.slice(i, j).map((u) => u.runs), ...(first.type === 'ol' && first.n !== 1 ? { start: first.n } : {}) }
        : first.type === 'quote' ? quoted(raw) : { type: first.type, runs: first.runs };
      if (block.type !== 'quote' || block.paras.length) out.push({ block, raw: raw.join('\n'), from: from + a, to: from + z });
      i = j;
    }
  };
  let from = 0;
  all.forEach((line, i) => {
    const b = /^ {0,3}(?:::|!\[)/.test(line) ? special(line) : null;
    if (!b) return;
    text(from, i);
    out.push({ block: b, raw: line, from: i, to: i + 1 });
    from = i + 1;
  });
  text(from, all.length);
  return out;
}

export const parseStory = (md: string): StoryDoc => read(md).map((w) => w.block);

/* ---------- writing ---------- */

/** Empty blocks dropped, lists of one kind side by side joined, words kept tidy. */
export function normaliseStory(doc: StoryDoc): StoryDoc {
  const out: StoryDoc = [];
  for (const b of doc) {
    const last = out[out.length - 1];
    if ('items' in b) {
      const items = b.items.map(storyRuns).filter((r) => r.length);
      if (!items.length) continue;
      if (last && 'items' in last && last.type === b.type) last.items.push(...items);
      else out.push({ type: b.type, items, ...(b.type === 'ol' && b.start !== undefined && b.start !== 1 ? { start: b.start } : {}) });
    } else if (b.type === 'quote') {
      const paras = b.paras.map(storyRuns).filter((r) => r.length), by = b.by ? storyRuns(b.by) : [];
      /* a name alone is words, not a quote */
      if (paras.length) out.push({ type: 'quote', paras, ...(by.length ? { by } : {}) });
      else if (by.length) out.push({ type: 'p', runs: by });
    } else if (b.type === 'picture') out.push({ type: 'picture', ref: b.ref, caption: storyRuns(b.caption) });
    else if (b.type === 'card') { const note = (b.note || '').replace(/\s+/g, ' ').trim(); out.push({ type: 'card', card: b.card, id: b.id, ...(note ? { note } : {}) }); }
    else { const runs = storyRuns(b.runs); if (runs.length) out.push({ type: b.type, runs }); }
  }
  return out;
}

const oneLine = (runs: readonly Run[]): string => writeRuns(runs, STORY).replace(/(?<!\s)\s*\n\s*/g, ' ');
function write(b: StoryBlock): string {
  switch (b.type) {
    case 'ul': case 'ol': return b.items.map((r, i) => writeUnit(b.type, r, (b.start ?? 1) + i, STORY)).join('\n');
    case 'quote': return b.paras.map((r) => writeUnit('quote', r, 0, STORY)).join('\n>\n') + (b.by ? '\n> — ' + oneLine(b.by) : '');
    case 'picture': return '![' + oneLine(b.caption) + '](' + b.ref + ')';
    case 'card': return '::' + b.card + ' ' + b.id + (b.note ? ' | ' + b.note : '');
    default: return writeUnit(b.type, b.runs, 0, STORY);
  }
}

/** The markdown of a story ('' when there is nothing in it). */
export const serialiseStory = (doc: StoryDoc): string => normaliseStory(doc).map(write).join('\n\n');

/* what can be told apart in a block: a line break is a space */
const runsKey = (runs: readonly Run[]): unknown => runs.map((r) => [r.text.replace(/\n/g, ' '), !!r.b, !!r.i, r.href || '', r.note ?? r.key ?? 0]);
function keyOf(b: StoryBlock): string {
  switch (b.type) {
    case 'ul': case 'ol': return JSON.stringify([b.type, b.start ?? 1, b.items.map(runsKey)]);
    case 'quote': return JSON.stringify([b.type, b.paras.map(runsKey), b.by ? runsKey(b.by) : 0]);
    case 'picture': return JSON.stringify([b.type, b.ref, runsKey(b.caption)]);
    case 'card': return JSON.stringify([b.type, b.card, b.id, b.note || '']);
    default: return JSON.stringify([b.type, runsKey(b.runs)]);
  }
}
const shape = (doc: StoryDoc): string => JSON.stringify(doc.map(keyOf));

/** The markdown of a story that was read from `was` and perhaps changed: every block nobody changed stays exactly as
    it was written, and no change at all gives `was` back. */
export function rewriteStory(doc: StoryDoc, was: string): string {
  const now = normaliseStory(doc), old = read(was), want = shape(now);
  if (want === JSON.stringify(old.map((o) => keyOf(o.block)))) return was;
  const a = old.map((o) => keyOf(o.block)), b = now.map(keyOf), w = b.length + 1, lines = linesOf(was);
  /* the longest run of blocks that both have, in order */
  const best = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i * w + j] = a[i] === b[j] ? best[(i + 1) * w + j + 1] + 1 : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
  const from: (number | undefined)[] = b.map(() => undefined);
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) from[j++] = i++;
    else if (best[(i + 1) * w + j] >= best[i * w + j + 1]) i++;
    else j++;
  }
  const out = now.map((block, j) => {
    const at = from[j], before = j ? from[j - 1] : undefined;
    /* two kept neighbours keep what stood between them */
    const gap = !j ? '' : at !== undefined && before === at - 1 ? '\n' + lines.slice(old[before].to, old[at].from).map((l) => l + '\n').join('') : '\n\n';
    return gap + (at === undefined ? write(block) : old[at].raw);
  }).join('');
  /* a block kept as written may read otherwise beside new neighbours: then all of it is written anew */
  return shape(parseStory(out)) === want ? out : serialiseStory(now);
}

/** Markdown as `serialiseStory` would write it: two that say the same are equal. */
export const canonicalStory = (md: string | null | undefined): string => serialiseStory(parseStory(md || ''));

/* ---------- what it says and points at ---------- */

const plain = (runs: readonly Run[]): string => runs.map((r) => r.text.replace(/\n/g, ' ')).join('');
/** The words of some runs, without their looks. */
export const plainRuns = plain;

/** The words alone, a paragraph to each block, for copying: no marks, no pictures, no cards. */
export const wordsOf = (doc: StoryDoc): string => doc.map((b) => ('items' in b ? b.items.map((r, i) => (b.type === 'ul' ? '• ' : (b.start ?? 1) + i + '. ') + plain(r)).join('\n')
  : b.type === 'quote' ? [...b.paras.map(plain), ...(b.by ? ['— ' + plain(b.by)] : [])].join('\n') : b.type === 'picture' || b.type === 'card' ? '' : plain(b.runs))).filter(Boolean).join('\n\n');

/** Every stretch of words in a block. */
const stretches = (b: StoryBlock): Run[][] => ('items' in b ? b.items : b.type === 'quote' ? [...b.paras, ...(b.by ? [b.by] : [])] : b.type === 'picture' ? [b.caption] : b.type === 'card' ? [] : [b.runs]);

/** The mark of a source: a source of the record by its number, or one that comes with the draft by its key. */
export type SourceMark = number | string;
const marked = (r: Run): SourceMark => r.note ?? r.key ?? 0;
/** Every mark of a story in the order it is read (and drawn), repeats included: what the numbers a reader sees are
    counted from (story-sources.ts). */
export const marksOf = (doc: StoryDoc): SourceMark[] => doc.flatMap((b) => stretches(b).flatMap((runs) => runs.filter(isMark).map(marked)));

export interface StoryRefs { people: string[]; media: string[]; visits: string[]; journeys: string[]; sources: number[]; words: number }
/** Who and what a story names, each once, in order of first appearance, and how many words it has (as the server counts). */
export function storyRefs(doc: StoryDoc): StoryRefs {
  const out: StoryRefs = { people: [], media: [], visits: [], journeys: [], sources: [], words: 0 };
  const add = <T>(list: T[], x: T): void => { if (list.indexOf(x) < 0) list.push(x); };
  for (const b of doc) {
    if (b.type === 'picture' && b.ref.startsWith('picture:')) add(out.media, b.ref.slice(8));
    if (b.type === 'card') add(b.card === 'person' ? out.people : b.card === 'place' ? out.visits : out.journeys, b.id);
    for (const runs of stretches(b)) {
      for (const r of runs) { const who = personOf(r.href); if (who) add(out.people, who); if (r.note !== undefined) add(out.sources, r.note); }
      if (b.type !== 'quote' || runs !== b.by) out.words += plain(runs).split(/\s+/).filter(Boolean).length;
    }
  }
  return out;
}

/* ---------- drawing ---------- */

const ENT: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ENT[c]);

/** How a page draws what a story points at. Each answers HTML, '' to leave it out. */
export interface StoryHooks {
  /** where a link to a person leads ('' for no link: the words stand as words) */
  person(id: string): string;
  /** the marks of sources that stand together ("[^1][^2]"), called for each such place in the order `marksOf` gives */
  sources(marks: SourceMark[]): string;
  /** `caption` as HTML, `words` the same without looks */
  picture(ref: string, caption: string, words: string): string;
  card(kind: CardKind, id: string, note: string): string;
  /** for a paragraph: a class ('' for none), given its words and whether it is the first of the story */
  first?(words: string): string;
  /** pictures, or people, that stand one after another: drawn together */
  row?(kind: 'picture' | 'person', html: string[]): string;
  /** a heading, and a quote with who it is from ('' where that is not said), where the page draws them its own way */
  heading?(html: string): string;
  quote?(paras: string[], by: string): string;
  /** HTML put behind a link to another site, for a page that reviews the text (review-links.ts) */
  link?(href: string, words: string): string;
}

/** Words as HTML: everything escaped, a person's link and a source's mark as the page draws them. */
export function renderStoryRuns(runs: readonly Run[], h: Pick<StoryHooks, 'person' | 'sources' | 'link'>): string {
  let out = '';
  for (let i = 0; i < runs.length;) {
    const r = runs[i];
    let j = i + 1;
    if (isMark(r)) {
      const marks = [marked(r)];
      /* marks with only a space between them stand together */
      for (; j < runs.length; j++) if (isMark(runs[j])) marks.push(marked(runs[j])); else if (runs[j].text.trim() || !runs[j + 1] || !isMark(runs[j + 1])) break;
      out += h.sources(marks);
      i = j;
      continue;
    }
    while (j < runs.length && !isMark(runs[j]) && runs[j].href === r.href) j++;
    const who = personOf(r.href), some = runs.slice(i, j);
    /* a mark stands against the word it supports, also where a space was written before it */
    if (runs[j] && isMark(runs[j]) && /\s$/.test(some[some.length - 1].text)) {
      let k = j;
      while (k < runs.length && isMark(runs[k])) k++;
      if (!runs[k] || /^[\s.,;:!?)\]”’]/.test(runs[k].text)) some[some.length - 1] = { ...some[some.length - 1], text: some[some.length - 1].text.trimEnd() };
    }
    if (who) {
      const to = h.person(who), inner = renderRuns(some.map(({ href: _to, ...x }) => x));
      out += to ? '<a href="' + esc(to) + '">' + inner + '</a>' : inner;
    } else out += renderRuns(some, h.link);
    i = j;
  }
  return out;
}

export function renderStory(doc: StoryDoc, h: StoryHooks): string {
  const words = (runs: readonly Run[]): string => renderStoryRuns(runs, h);
  let out = '', opened = false;
  for (let i = 0; i < doc.length; i++) {
    const b = doc[i];
    switch (b.type) {
      case 'big': out += '<p class="p-summary">' + words(b.runs) + '</p>'; break;
      case 'h': out += h.heading ? h.heading(words(b.runs)) : '<h2>' + words(b.runs) + '</h2>'; break;
      case 'ul': case 'ol': out += '<' + b.type + (b.start !== undefined && b.start !== 1 ? ' start="' + Number(b.start) + '"' : '') + '>' + b.items.map((r) => '<li>' + words(r) + '</li>').join('') + '</' + b.type + '>'; break;
      case 'quote': {
        const paras = b.paras.map(words), by = b.by ? words(b.by) : '';
        out += h.quote ? h.quote(paras, by) : '<figure class="sto-quote"><blockquote>' + paras.map((x) => '<p>' + x + '</p>').join('') + '</blockquote>' + (by ? '<figcaption>' + by + '</figcaption>' : '') + '</figure>';
        break;
      }
      case 'picture': case 'card': {
        /* neighbours of one kind stand together where the page has a way of drawing them so */
        const kind = b.type === 'picture' ? 'picture' : b.card === 'person' ? 'person' : '', set: string[] = [];
        for (; i < doc.length; i++) {
          const x = doc[i];
          if (x.type === 'picture' && b.type === 'picture') set.push(h.picture(x.ref, words(x.caption), plain(x.caption)));
          else if (x.type === 'card' && b.type === 'card' && x.card === b.card) set.push(h.card(x.card, x.id, x.note || ''));
          else break;
        }
        i--;
        const shown = set.filter(Boolean);
        out += kind && h.row && shown.length ? h.row(kind, shown) : shown.join('');
        break;
      }
      default: {
        const cls = !opened && h.first ? h.first(plain(b.runs)) : '';
        opened = true;
        out += '<p' + (cls ? ' class="' + esc(cls) + '"' : '') + '>' + words(b.runs) + '</p>';
      }
    }
  }
  return out;
}
