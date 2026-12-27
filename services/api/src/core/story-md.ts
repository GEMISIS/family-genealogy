/**
 * A story (a published chapter) as one markdown document: fh.story.body_md. It is the life story's
 * subset (core/narrative.ts, whose parser reads it) with a little more. The server's validation and
 * the site's editor are both built to this text.
 *
 * Blocks, parted by an empty line:
 *  - a paragraph;
 *  - `# ` the large opening line (as in a life story);
 *  - `## ` a heading;
 *  - `- ` a list;
 *  - `1. ` a numbered list;
 *  - `> ` a quote, whose last line may be `> — who said or wrote it, where and when` (the attribution:
 *    an em dash and a space; a quote of one line has no attribution). A line `>` parts a quote's
 *    paragraphs;
 *  - a picture, on a line of its own: `![caption](picture:<picture id>)`, a picture already in the
 *    record; the caption may be empty, and may hold the inline marks below;
 *  - a card, on a line of its own: `::person <person id>`, `::place <place-to-visit id>` or
 *    `::journey <journey id>`, each with an optional ` | note` (the note is plain text).
 * A picture or card line needs no empty line round it: it is always a block of its own.
 *
 * Inline: `**bold**`, `*italic*`, `[words](https://…)` (http and https), `[words](person:<person id>)`
 * (a link to a person's page), `[^12]` (source number 12 of the record, placed after the sentence it
 * supports), and a backslash before any ASCII punctuation. There is no raw HTML (angle brackets are
 * text), and there are no tables or code.
 *
 * The site's editor sends a new picture as `![caption](upload:<upload id>)`; it is made a picture of
 * the record, and the reference rewritten, before a story is stored (core/story-pictures.ts), so no
 * stored story holds one, and a document that still does is refused.
 *
 * Limits: at most 60,000 characters; at least one paragraph; every person, picture, place to visit,
 * journey and source number named must be in the record. A line starting `::` or `![` that is not
 * one of the above is refused, as is a picture inside other text.
 *
 * Stored as sent, except that line endings become `\n`, spaces at the ends of lines go, and so do
 * empty lines at the start and the end.
 */
import { isId, isPlainObject } from './validate';
import type { StoryContext, StoryDraft, StoryRefs } from './blocks';
import { CLEARABLE, bad, convertLegacyBody, optional, plain, validateStoryBlocks } from './blocks';
import { CONTROL, blocksOf, escapeInline, lines, paragraphToMarkdown, parseInline } from './narrative';

export const STORY_MD_MAX = 60_000;
export const CARD_TYPES = ['person', 'place', 'journey'] as const;
export type CardType = (typeof CARD_TYPES)[number];

/** The grammar in a few lines, for the description of a tool. */
export const STORY_MD_HELP = [
  'The text of a story is one markdown document. Blocks, parted by an empty line:',
  '- a paragraph; `# ` the large opening line; `## ` a heading; `- ` a list; `1. ` a numbered list;',
  '- `> ` a quote; its last line may be `> — who said or wrote it, where and when`;',
  '- on a line of its own, a picture of the record: `![caption](picture:<picture id>)` (the caption may be empty);',
  '- on a line of its own, a card: `::person <person id> | optional note`, `::place <place-to-visit id> | optional note`, `::journey <journey id> | optional note`.',
  'Inline: `**bold**`, `*italic*`, `[words](https://…)`, `[words](person:<person id>)` (link a person the first time the story names them), `[^12]` (source number 12 of the record, after the sentence it supports), and a backslash before punctuation. No HTML, tables or code.',
  `At most ${STORY_MD_MAX} characters and at least one paragraph; every id and source number must exist in the record.`,
].join('\n');

// ---------------------------------------------------------------------------------------------
// reading the document
// ---------------------------------------------------------------------------------------------

export type StoryMdKind = 'big' | 'heading' | 'paragraph' | 'list' | 'numbered' | 'quote' | 'picture' | 'card';

export interface StoryMdBlock {
  kind: StoryMdKind;
  /** The line it starts on, from 1. */
  line: number;
  /** As written. */
  md: string;
  /** Its inline markdown: one for a paragraph or heading, one for each item of a list or paragraph of a quote. */
  texts: string[];
  attribution?: string;
  picture?: { id: string; caption: string };
  card?: { type: CardType; id: string; note?: string };
  /** A line that looks like a picture or a card and is neither. */
  wrong?: string;
}

const PICTURE_RE = /^ {0,3}!\[(.*)\]\(picture:([^()\s]+)\)[ \t]*$/;
const CARD_RE = /^ {0,3}::(person|place|journey)[ \t]+([^|\s]+)[ \t]*(?:\|(.*))?$/;
const SPECIAL_RE = /^ {0,3}(?:::|!\[)/;
const ATTRIBUTION_RE = /^—[ \t]+(.*)$/;

const KINDS = { h1: 'big', h2: 'heading', p: 'paragraph', ul: 'list', ol: 'numbered', quote: 'quote' } as const;

/** The blocks of the ordinary lines from `from` to `to` (those between pictures and cards). */
function textBlocks(all: readonly string[], from: number, to: number): StoryMdBlock[] {
  const chunk = all.slice(from, to);
  const out: (StoryMdBlock & { start: number; end: number })[] = [];
  let at = 0;
  for (const unit of blocksOf(chunk.join('\n'))) {
    // the units' lines are lines of the chunk, in order
    const start = chunk.indexOf(unit.lines[0] as string, at);
    at = start + unit.lines.length;
    const kind = KINDS[unit.kind];
    const text = unit.text.join('\n');
    const last = out[out.length - 1];
    // the items of one list, and the paragraphs of one quote, are one block
    const joins = last?.kind === kind && (kind === 'list' || kind === 'numbered' || (kind === 'quote' && unit.gap !== '\n\n'));
    if (joins && last) {
      last.texts.push(text);
      last.end = at;
    } else out.push({ kind, line: from + start + 1, md: '', texts: [text], start, end: at });
  }
  return out.map(({ start, end, ...b }) => {
    b.md = chunk.slice(start, end).join('\n');
    if (b.kind === 'quote') {
      const said = b.texts.join('\n\n').split('\n');
      const by = ATTRIBUTION_RE.exec(said[said.length - 1] as string);
      if (by && said.length > 1) {
        b.attribution = by[1] as string;
        const i = b.texts.length - 1;
        const rest = (b.texts[i] as string).split('\n').slice(0, -1).join('\n');
        if (rest) b.texts[i] = rest;
        else b.texts.pop();
      }
    }
    return b;
  });
}

export function parseStoryMd(md: string): StoryMdBlock[] {
  const all = lines(md).split('\n');
  const out: StoryMdBlock[] = [];
  let from = 0;
  all.forEach((line, i) => {
    if (!SPECIAL_RE.test(line)) return;
    out.push(...textBlocks(all, from, i));
    from = i + 1;
    const picture = PICTURE_RE.exec(line);
    const card = CARD_RE.exec(line);
    const b: StoryMdBlock = { kind: line.trimStart().startsWith('!') ? 'picture' : 'card', line: i + 1, md: line, texts: [] };
    if (picture && !/(?<!\\)\]\(picture:/.test(picture[1] as string)) b.picture = { id: picture[2] as string, caption: picture[1] as string };
    else if (card) {
      const note = card[3]?.trim();
      b.card = { type: card[1] as CardType, id: card[2] as string, ...(note ? { note } : {}) };
    } else b.wrong = b.kind === 'picture' ? 'a picture is written ![caption](picture:<picture id>), one to a line, and only pictures of the record can be shown' : 'a card is written ::person, ::place or ::journey, then the id, then optionally | and a note';
    out.push(b);
  });
  out.push(...textBlocks(all, from, all.length));
  return out;
}

const PERSON_HREF = 'person:';
const linkable = (href: string): boolean => href.startsWith(PERSON_HREF) || /^https?:\/\/[^/]/i.test(href);
/** A source mark, or a backslash and what it takes (so that `\[^1]` is read as words). */
const NOTE_RE = /\\.|\[\^(\d{1,9})\]/gs;

/** One piece of inline markdown: its words as read, the people it links, the sources it marks. */
function inlineOf(src: string): { words: string; people: string[]; sources: number[]; picture: boolean } {
  const sources: number[] = [];
  const bare = src.replace(NOTE_RE, (all: string, n: string | undefined) => {
    if (n === undefined) return all;
    sources.push(Number(n));
    return '';
  });
  const read = parseInline(bare, linkable);
  const people: string[] = [];
  for (const x of read) if (x.href?.startsWith(PERSON_HREF) && !people.includes(x.href.slice(PERSON_HREF.length))) people.push(x.href.slice(PERSON_HREF.length));
  const picture = [...bare.matchAll(/\\.|!\[[^\]\n]*\]\((?:picture|upload):/g)].some((m) => m[0].startsWith('!'));
  return { words: read.map((x) => x.c).join(''), people, sources, picture };
}

/** Every piece of inline markdown of a block. */
const inlines = (b: StoryMdBlock): string[] => [...b.texts, ...(b.attribution !== undefined ? [b.attribution] : []), ...(b.picture ? [b.picture.caption] : [])];

/** The words alone, for searching and counting: a line for each paragraph, item, caption and note. */
export function storyMdText(md: string): string {
  return parseStoryMd(md)
    .flatMap((b) => [...inlines(b).map((t) => inlineOf(t).words), ...(b.card?.note ? [b.card.note] : [])])
    .filter(Boolean)
    .join('\n');
}

/** What a document refers to, in the shape the blocks' references have (there are no map places). */
export function storyMdRefs(md: string): StoryRefs {
  const refs: StoryRefs = { people: [], media: [], visits: [], places: [], journeys: [], sources: [], words: 0, counts: {}, inlineLinks: 0 };
  const add = <T>(list: T[], v: T) => {
    if (!list.includes(v)) list.push(v);
  };
  for (const b of parseStoryMd(md)) {
    refs.counts[b.kind] = (refs.counts[b.kind] ?? 0) + 1;
    if (b.picture) add(refs.media, b.picture.id);
    if (b.card) add(b.card.type === 'person' ? refs.people : b.card.type === 'place' ? refs.visits : refs.journeys, b.card.id);
    for (const t of inlines(b)) {
      const read = inlineOf(t);
      for (const id of read.people) add(refs.people, id);
      refs.inlineLinks += read.people.length;
      for (const n of read.sources) add(refs.sources, n);
      // the attribution is not part of the story's words
      if (t !== b.attribution) refs.words += read.words.split(/\s+/).filter(Boolean).length;
    }
  }
  return refs;
}

/** Checks a document and returns it as it is stored, with what it refers to. Throws StoryDraftError naming the line. */
export function validateStoryMd(input: unknown, ctx: StoryContext): { markdown: string; refs: StoryRefs } {
  const long = `A story is at most ${STORY_MD_MAX} characters.`;
  if (typeof input !== 'string') return bad('markdown must be the text of the story.');
  if (input.length > STORY_MD_MAX * 2) return bad(long);
  const text = lines(input);
  if (CONTROL.test(text)) return bad('The story holds a control character. Type it again, or paste it as plain text.');
  const markdown = text.split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n').replace(/^\n+|\n+$/g, '');
  if (markdown.length > STORY_MD_MAX) return bad(long);
  let paragraph = false;
  for (const b of parseStoryMd(markdown)) {
    const at = `line ${b.line}`;
    if (b.wrong) return bad(`${at}: ${b.wrong}.`);
    if (b.picture && (!isId(b.picture.id) || !ctx.hasMedia(b.picture.id))) return bad(`${at}: "${b.picture.id.slice(0, 40)}" is not a picture in the record.`);
    if (b.card) {
      const { type, id } = b.card;
      const known = type === 'person' ? ctx.hasPerson(id) : type === 'place' ? ctx.hasVisit(id) : !ctx.hasJourney || ctx.hasJourney(id);
      if (!isId(id) || !known) return bad(`${at}: "${id.slice(0, 40)}" is not ${type === 'person' ? 'a person' : type === 'place' ? 'a place to visit' : 'a journey'} in the record.`);
    }
    for (const t of inlines(b)) {
      const read = inlineOf(t);
      if (read.picture) return bad(`${at}: a picture stands on a line of its own.`);
      for (const id of read.people) if (!isId(id) || !ctx.hasPerson(id)) return bad(`${at}: [words](person:${id.slice(0, 40)}) does not name a person in the record.`);
      for (const n of read.sources) if (!ctx.hasSource(n)) return bad(`${at}: source ${n} is not in the record.`);
      if (b.kind === 'paragraph' && read.words.trim()) paragraph = true;
    }
  }
  if (!paragraph) return bad('A story needs at least one paragraph of text.');
  return { markdown, refs: storyMdRefs(markdown) };
}

// ---------------------------------------------------------------------------------------------
// the older form → the document
// ---------------------------------------------------------------------------------------------

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Old inline text (`<b>`, `<i>`, `<em>`, `[[id|words]]`, entities) as markdown, one paragraph. */
function inline(s: string): string {
  const links: string[] = [];
  const held = s.replace(/[\uE000\uE001]/g, '').replace(/\[\[([^\]|]+)\|([^\]]*)\]\]/g, (_all: string, id: string, words: string) => {
    links.push(`[${paragraphToMarkdown(words) || escapeInline(id.trim())}](${PERSON_HREF}${id.trim()})`);
    return `\uE000${links.length - 1}\uE001`;
  });
  return (
    paragraphToMarkdown(held)
      .replace(/\uE000(\d+)\uE001/g, (_all: string, n: string) => links[Number(n)] ?? '')
      // words that would be read as a card or a picture
      .split('\n')
      .map((l) => l.replace(/^(::|!\[)/, '\\$1'))
      .join('\n')
  );
}

const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, ' ').trim();
/** Text that may hold empty lines, as its paragraphs. */
const paragraphs = (s: string): string[] => lines(s).split(/\n[ \t]*\n/).map(inline).filter(Boolean);
const marks = (src: unknown): string => [...new Set(list(src).filter((n): n is number => Number.isInteger(n)))].map((n) => `[^${n}]`).join('');
const note = (v: unknown): string => (str(v).trim() ? ` | ${oneLine(str(v))}` : '');
const heading = (title: unknown): string[] => (str(title).trim() ? [`## ${oneLine(inline(str(title))).replace(/(\s)(#+)$/, '$1\\$2')}`] : []);

/**
 * A body of typed blocks, or of the research's older blocks, as the document. Every word, link,
 * picture, card and source number is kept: a timeline is its title as a heading and a list of dated
 * lines (a person only its lines' `people` name gets a card after it), a map its title and a list of
 * places (country and region codes, which are not words, are not written).
 */
export function blocksToStoryMd(blocks: unknown): string {
  const body = convertLegacyBody(blocks) as unknown as Record<string, unknown>[];
  const out: string[] = [];
  // people the text already links or cards, so that a timeline's own are not said twice
  const named = new Set<string>();
  for (const b of body) {
    if (b.type === 'person') named.add(str(b.id));
    const texts = [str(b.text), str(b.caption), ...list(b.items).map((i) => str((i as Record<string, unknown> | null)?.text))];
    for (const t of texts) for (const m of t.matchAll(/\[\[([^\]|]+)\|/g)) named.add((m[1] as string).trim());
  }
  for (const b of body) {
    switch (b.type) {
      case 'heading':
        out.push(...heading(b.text));
        break;
      case 'text': {
        const said = paragraphs(str(b.text));
        if (said.length) said[said.length - 1] += marks(b.src);
        out.push(...said);
        break;
      }
      case 'quote': {
        const said = paragraphs(str(b.text)).map((p) => p.split('\n').map((l) => `> ${l}`).join('\n'));
        if (!said.length) break;
        const by = oneLine(inline(str(b.source))) + (typeof b.n === 'number' ? ` ${marks([b.n])}` : '');
        out.push(said.join('\n>\n') + (by.trim() ? `\n> — ${by.trim()}` : ''));
        break;
      }
      case 'figure': {
        const caption = oneLine(inline(str(b.caption)));
        if (str(b.media)) out.push(`![${caption}](picture:${str(b.media)})`);
        else if (caption) out.push(caption);
        break;
      }
      case 'person':
        out.push(`::person ${str(b.id)}${note(b.note)}`);
        break;
      case 'place':
        out.push(`::place ${str(b.visit)}${note(b.note)}`);
        break;
      case 'journey':
        out.push(`::journey ${str(b.id)}${note(b.note)}`);
        break;
      case 'timeline': {
        const items = list(b.items).filter(isPlainObject);
        out.push(...heading(b.title));
        const said = items.map((i) => `- ${[str(i.date).trim() ? `**${oneLine(escapeInline(str(i.date).trim()))}**` : '', oneLine(inline(str(i.text)))].filter(Boolean).join(' ')}${marks(i.src)}`);
        if (said.length) out.push(said.join('\n'));
        for (const id of new Set(items.flatMap((i) => list(i.people).map(str)))) {
          if (!id || named.has(id)) continue;
          named.add(id);
          out.push(`::person ${id}`);
        }
        break;
      }
      case 'map': {
        out.push(...heading(b.title));
        const said = list(b.places)
          .filter(isPlainObject)
          .map((p) => `- ${escapeInline(oneLine(str(p.name)))}${typeof p.year === 'number' ? ` (${p.year})` : ''}${str(p.note).trim() ? `: ${escapeInline(oneLine(str(p.note)))}` : ''}`);
        if (said.length) out.push(said.join('\n'));
        break;
      }
    }
  }
  return out.join('\n\n');
}

/** A draft as it is kept, whichever form it was sent or stored in (the older one: `body`, typed blocks). */
export function withMarkdown(story: StoryDraft & { body?: unknown }): StoryDraft {
  const { body, ...rest } = story;
  return typeof rest.markdown === 'string' ? rest : { ...rest, markdown: blocksToStoryMd(body) };
}

// ---------------------------------------------------------------------------------------------
// a draft
// ---------------------------------------------------------------------------------------------

/**
 * Checks a draft and returns it in its stored form. Throws StoryDraftError with a message for the
 * writer. `body` (typed blocks, the form before the document) is still taken, for one release, when
 * there is no `markdown`: it is checked as blocks and converted.
 */
export function validateStoryDraft(input: unknown, ctx: StoryContext): StoryDraft {
  if (!isPlainObject(input)) return bad('The chapter must be a JSON object with a title and a text.');
  const title = plain(input.title, 160, 'title', 3);
  const markdown = input.markdown === undefined && input.body !== undefined ? blocksToStoryMd(validateStoryBlocks(input.body, ctx)) : input.markdown;
  const draft: StoryDraft = { title, markdown: validateStoryMd(markdown, ctx).markdown };
  if (input.slug !== undefined && input.slug !== null && input.slug !== '') {
    if (typeof input.slug !== 'string' || !/^[a-z0-9][a-z0-9-]{1,59}$/.test(input.slug)) return bad('slug is 2 to 60 lower-case letters, digits and hyphens.');
    draft.slug = input.slug;
  }
  const kicker = optional(input.kicker, 80, 'kicker');
  if (kicker) draft.kicker = kicker;
  const dek = optional(input.dek, 300, 'dek');
  if (dek) draft.dek = dek;
  if (input.branch !== undefined && input.branch !== null && input.branch !== '') {
    if (!isId(input.branch) || (ctx.hasBranch && !ctx.hasBranch(input.branch))) return bad('branch must be a branch of the record.');
    draft.branch = input.branch;
  }
  if (input.side !== undefined && input.side !== null && input.side !== '') {
    if (input.side !== 'p' && input.side !== 'm') return bad('side is "p" (father\'s side) or "m" (mother\'s side).');
    draft.side = input.side;
  }
  if (input.hero !== undefined && input.hero !== null && input.hero !== '') {
    if (!isId(input.hero) || !ctx.hasMedia(input.hero)) return bad('hero must be the id of a picture in the record.');
    draft.hero = input.hero;
  }
  if (Array.isArray(input.clear)) {
    const asked = input.clear;
    const clear = CLEARABLE.filter((k) => asked.includes(k) && draft[k] === undefined);
    if (clear.length) draft.clear = clear;
  }
  if (input.people !== undefined && input.people !== null) {
    if (!Array.isArray(input.people) || input.people.length > 60) return bad('people is a list of at most 60 person ids.');
    const people: string[] = [];
    for (const id of input.people) {
      if (!isId(id) || !ctx.hasPerson(id)) return bad('people: every id must be a person in the record.');
      if (!people.includes(id)) people.push(id);
    }
    if (people.length) draft.people = people;
  }
  return draft;
}

// ---------------------------------------------------------------------------------------------
// what a new version changes
// ---------------------------------------------------------------------------------------------

export interface StoryDiffBlock {
  op: 'same' | 'added' | 'removed' | 'changed';
  /** The block as written, before and after. */
  before?: string;
  after?: string;
}

export interface StoryDiff {
  /** The parts beside the text that differ (`title`, `kicker`, `dek`, `hero`, `people`, `branch`, `side`). */
  fields: { name: string; before: string | string[] | null; after: string | string[] | null }[];
  blocks: StoryDiffBlock[];
  words: { before: number; after: number };
}

/** Old blocks × new blocks above which the difference is not worked out block by block. */
const COMPARE_MAX = 1_000_000;

const DIFF_FIELDS = ['title', 'kicker', 'dek', 'hero', 'people', 'branch', 'side'] as const;

/** One run of removed and added blocks: a removed and an added block of the same kind are one changed block. */
function paired(removed: readonly StoryMdBlock[], added: readonly StoryMdBlock[]): StoryDiffBlock[] {
  const gone = (b: StoryMdBlock): StoryDiffBlock => ({ op: 'removed', before: b.md });
  const come = (b: StoryMdBlock): StoryDiffBlock => ({ op: 'added', after: b.md });
  const out: StoryDiffBlock[] = [];
  let r = 0;
  let a = 0;
  removed.forEach((old, i) => {
    let j = a;
    while (j < added.length && (added[j] as StoryMdBlock).kind !== old.kind) j++;
    if (j === added.length) return;
    out.push(...removed.slice(r, i).map(gone), ...added.slice(a, j).map(come), { op: 'changed', before: old.md, after: (added[j] as StoryMdBlock).md });
    r = i + 1;
    a = j + 1;
  });
  return [...out, ...removed.slice(r).map(gone), ...added.slice(a).map(come)];
}

/**
 * What publishing `after` over `before` changes, block by block (a longest common subsequence; a
 * block that moved shows as removed and added). `before` null: a new chapter, everything added.
 * A field `after` does not give is kept by publishing (db/story-writer.ts), so it is no change, unless
 * `clear` names it.
 */
export function storyDiff(before: StoryDraft | null, after: StoryDraft): StoryDiff {
  const a = before ? parseStoryMd(before.markdown) : [];
  const b = parseStoryMd(after.markdown);
  const same = (i: number, j: number) => (a[i] as StoryMdBlock).md === (b[j] as StoryMdBlock).md;
  // two very long documents are not compared block by block: all of one is taken out and all of the other put in
  const compared = a.length * b.length <= COMPARE_MAX;
  // length of the longest common subsequence of what is left from (i, j)
  const rest = Array.from({ length: compared ? a.length + 1 : 0 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = compared ? a.length - 1 : -1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) rest[i]![j] = same(i, j) ? rest[i + 1]![j + 1]! + 1 : Math.max(rest[i + 1]![j]!, rest[i]![j + 1]!);
  }
  const blocks: StoryDiffBlock[] = [];
  let removed: StoryMdBlock[] = [];
  let added: StoryMdBlock[] = [];
  const flush = () => {
    blocks.push(...paired(removed, added));
    removed = [];
    added = [];
  };
  if (!compared) {
    removed = a;
    added = b;
  }
  for (let i = compared ? 0 : a.length, j = compared ? 0 : b.length; i < a.length || j < b.length; ) {
    if (i < a.length && j < b.length && same(i, j)) {
      flush();
      blocks.push({ op: 'same', before: a[i++]!.md, after: b[j++]!.md });
    } else if (j >= b.length || (i < a.length && rest[i + 1]![j]! >= rest[i]![j + 1]!)) removed.push(a[i++]!);
    else added.push(b[j++]!);
  }
  flush();
  const fields: StoryDiff['fields'] = [];
  for (const name of DIFF_FIELDS) {
    const now = after[name];
    const old = before?.[name];
    if (old?.length && (after.clear as readonly string[] | undefined)?.includes(name)) {
      fields.push({ name, before: old, after: null });
      continue;
    }
    if (!now?.length || JSON.stringify(now) === JSON.stringify(old)) continue;
    fields.push({ name, before: old ?? null, after: now });
  }
  return { fields, blocks, words: { before: before ? storyMdRefs(before.markdown).words : 0, after: storyMdRefs(after.markdown).words } };
}

/** True when publishing would change nothing. */
export const storyUnchanged = (d: StoryDiff): boolean => !d.fields.length && d.blocks.every((b) => b.op === 'same');

/**
 * Whether an assistant may send a new version without sources: it adds no paragraph, list, quote or
 * opening line, every one of those it changes was marked with sources and keeps all of them, and a
 * changed quote keeps its attribution. Taking blocks out or moving them, and new or changed
 * headings, pictures and cards, need none.
 */
export function onlyRewords(d: StoryDiff): boolean {
  const states = (b: StoryMdBlock) => b.kind !== 'heading' && b.kind !== 'picture' && b.kind !== 'card';
  const read = (md: string) => parseStoryMd(md)[0] as StoryMdBlock;
  const gone = new Set(d.blocks.filter((x) => x.op === 'removed').map((x) => x.before));
  return d.blocks.every((x) => {
    if (x.op === 'same' || x.op === 'removed') return true;
    const now = read(x.after as string);
    if (!states(now)) return true;
    // put in somewhere else unaltered: moved, not added
    if (x.op === 'added') return gone.has(x.after);
    const was = read(x.before as string);
    if (now.kind === 'quote' && was.attribution !== now.attribution) return false;
    const marked = (b: StoryMdBlock) => inlines(b).flatMap((t) => inlineOf(t).sources);
    const have = marked(now);
    return marked(was).length > 0 && marked(was).every((n) => have.includes(n));
  });
}
