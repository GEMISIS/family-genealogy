/**
 * A story (a published chapter, fh.story.body_md) and the life story on a person's page
 * (fh.person.narrative) are each one markdown document, in the one format below. What the two differ in
 * is `STORY` and `LIFE_STORY`: their limits and what they are called. The parser is core/narrative.ts.
 * The server's validation and the site's editor are both built to this text.
 *
 * Blocks, parted by an empty line:
 *  - a paragraph;
 *  - `# ` the large opening line (a life story's summary line);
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
 * A draft may also hold `[^key]` (a letter, then letters, digits and hyphens, all small, at most 32): a
 * source that comes with the draft, named by its `ref`. Publishing makes it a source of the record and
 * the mark `[^n]` (core/story-sources.ts), so no published text holds one. What else stands in `[^…]`,
 * and a source written out below the text (`[^key]: …`), is refused; `\[^` is words.
 *
 * The site's editor sends a new picture as `![caption](upload:<upload id>)`; it is made a picture of
 * the record, and the reference rewritten, before a story is stored (core/story-pictures.ts), so no
 * stored story holds one, and a document that still does is refused.
 *
 * Limits: at most 60,000 characters (a life story: 20,000); at least one paragraph (a life story may
 * be its summary line alone); every person, picture, place to visit,
 * journey and source number named must be in the record. A line starting `::` or `![` that is not
 * one of the above is refused, as is a picture inside other text.
 *
 * Stored as sent, except that line endings become `\n`, spaces at the ends of lines go, and so do
 * empty lines at the start and the end.
 */
import { isId, isPlainObject } from './validate';
import type { StoryContext, StoryDraft, StoryRefs } from './blocks';
import { CLEARABLE, PERSON_LINK_RE, bad, convertLegacyBody, optional, plain, validateStoryBlocks } from './blocks';
import { ATTRIBUTION_RE, CARD_RE, CONTROL, NARRATIVE_MAX, NOTE_RE, PERSON_HREF, PICTURE_RE, blocksOf, escapeInline, lines, oneLine, paragraphToMarkdown, parseInline } from './narrative';

export const STORY_MD_MAX = 60_000;
const GENERAL_MAX = 200;
export const CARD_TYPES = ['person', 'place', 'journey'] as const;
export type CardType = (typeof CARD_TYPES)[number];

/** The grammar in a few lines, for the description of a tool: the one text for stories and life stories. */
export const STORY_MD_HELP = [
  'The text of a story, and the life story on a person\'s page (`narrative`, update_person), is one markdown document. Blocks, parted by an empty line:',
  '- a paragraph; `# ` the large opening line; `## ` a heading; `- ` a list; `1. ` a numbered list;',
  '- `> ` a quote; its last line may be `> — who said or wrote it, where and when`;',
  '- on a line of its own, a picture of the record: `![caption](picture:<picture id>)` (the caption may be empty);',
  '- on a line of its own, a card: `::person <person id> | optional note`, `::place <place-to-visit id> | optional note`, `::journey <journey id> | optional note`.',
  'Inline: `**bold**`, `*italic*`, `[words](https://…)`, `[words](person:<person id>)` (link a person the first time the story names them), source marks, and a backslash before punctuation. No HTML, tables or code.',
  'A source mark goes right after the sentence it supports. `[^12]` is source number 12 of the record (search_sources finds the numbers). A source the record does not have yet is listed in `sources` with a `ref` and marked by it: "They sold the mill.[^mill-deed]" with `{"ref": "mill-deed", "title": "Deed of the mill", "citation": "Deed book 4, page 12"}`; it gets a number when the text is kept. A source listed without a mark is one the whole text draws on.',
  `At most ${STORY_MD_MAX} characters and at least one paragraph (a life story: ${NARRATIVE_MAX}); every id and source number must exist in the record.`,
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

const SPECIAL_RE = /^ {0,3}(?:::|!\[)/;

const KINDS = { h1: 'big', h2: 'heading', p: 'paragraph', ul: 'list', ol: 'numbered', quote: 'quote', shown: 'card' } as const;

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

/** What names a source that comes with a draft: it starts with a letter, so it is never read as a number. */
export const SOURCE_KEY_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const SOURCE_KEY_MAX = 32;
/** A source written out under its mark, as markdown's footnotes are. */
const FOOTNOTE_RE = /^\[\^[^\]\n]+\]:/m;

interface Inline {
  words: string;
  people: string[];
  /** Every mark of a source by its number, and by its key, in order. */
  sources: number[];
  keys: string[];
  /** A `[^…]` that is neither. */
  wrong?: string;
  picture: boolean;
}

/** Whether a picture stands inside a text. (Where a `![` ends is found once for all that end there.) */
function showsPicture(src: string): boolean {
  let end = -1;
  for (const m of src.matchAll(/\\.|!\[/g)) {
    if (m[0] !== '![') continue;
    if (end < m.index + 2) for (end = m.index + 2; end < src.length && src[end] !== ']' && src[end] !== '\n'; ) end++;
    if (/^\]\((?:picture|upload):/.test(src.slice(end, end + 10))) return true;
  }
  return false;
}

/** One piece of inline markdown: its words as read, the people it links, the sources it marks. */
function inlineOf(src: string): Inline {
  const sources: number[] = [];
  const keys: string[] = [];
  let wrong: string | undefined;
  const bare = src.replace(NOTE_RE, (all: string, n: string | undefined, key: string | undefined) => {
    if (n !== undefined) sources.push(Number(n));
    else if (key !== undefined) keys.push(key);
    else {
      if (!all.startsWith('\\')) wrong ??= all;
      return all;
    }
    return '';
  });
  const read = parseInline(bare);
  const people: string[] = [];
  for (const x of read) if (x.href?.startsWith(PERSON_HREF) && !people.includes(x.href.slice(PERSON_HREF.length))) people.push(x.href.slice(PERSON_HREF.length));
  return { words: read.map((x) => x.c).join(''), people, sources, keys, ...(wrong !== undefined ? { wrong } : {}), picture: showsPicture(bare) };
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

export interface StoryMdRefs extends StoryRefs {
  /** Keys of the sources that come with a draft, each once, in order of first appearance. */
  keys: string[];
  /** How many marks each source number has. */
  cited: Record<number, number>;
}

/** What a document refers to, in the shape the blocks' references have (there are no map places). */
export function storyMdRefs(md: string): StoryMdRefs {
  const refs: StoryMdRefs = { keys: [], cited: {}, people: [], media: [], visits: [], places: [], journeys: [], sources: [], words: 0, counts: {}, inlineLinks: 0 };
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
      for (const n of read.sources) {
        add(refs.sources, n);
        refs.cited[n] = (refs.cited[n] ?? 0) + 1;
      }
      for (const key of read.keys) add(refs.keys, key);
      // the attribution is not part of the story's words
      if (t !== b.attribution) refs.words += read.words.split(/\s+/).filter(Boolean).length;
    }
  }
  return refs;
}

/** The document with each `[^key]` as the mark of the number its source got. Two marks side by side that turn out to be of one source are one. */
export function numberKeys(md: string, numbers: ReadonlyMap<string, number>): string {
  return lines(md)
    .split('\n')
    .map((line) => {
      // a card's note is plain text
      if (CARD_RE.test(line)) return line;
      let last = { end: -1, n: 0, made: false };
      return line.replace(NOTE_RE, (all: string, n: string | undefined, key: string | undefined, at: number) => {
        const number = n !== undefined ? Number(n) : key !== undefined ? numbers.get(key) : undefined;
        if (number === undefined) return all;
        // (two marks the writer made alike are the writer's)
        const again = last.end === at && last.n === number && (last.made || key !== undefined);
        last = { end: at + all.length, n: number, made: (again && last.made) || key !== undefined };
        return again ? '' : key === undefined ? all : `[^${number}]`;
      });
    })
    .join('\n');
}

/** What a story and a life story differ in. */
export interface DocumentRule {
  max: number;
  /** "A story", "The story". */
  a: string;
  the: string;
  /** Whether it needs a paragraph. */
  paragraph: boolean;
}
export const STORY: DocumentRule = { max: STORY_MD_MAX, a: 'A story', the: 'The story', paragraph: true };
export const LIFE_STORY: DocumentRule = { max: NARRATIVE_MAX, a: 'A life story', the: 'The life story', paragraph: false };

/** A document sent to be stored, spelt as it is stored ('' when it is empty). Throws StoryDraftError for what no text may be. */
export function tidyDocument(input: unknown, rule: DocumentRule): string {
  const long = `${rule.a} is at most ${rule.max} characters.`;
  if (typeof input !== 'string') return bad(`${rule.the} must be text (markdown).`);
  if (input.length > rule.max * 2) return bad(long);
  const text = lines(input);
  if (CONTROL.test(text)) return bad(`${rule.the} holds a control character. Type it again, or paste it as plain text.`);
  // (a run of spaces or of empty lines is looked at from its start only, however long)
  const markdown = text.split('\n').map((l) => l.replace(/(?<![ \t])[ \t]+$/, '')).join('\n').replace(/^\n+|(?<!\n)\n+$/g, '');
  return markdown.length > rule.max ? bad(long) : markdown;
}

/** Checks a document and returns it as it is stored, with what it refers to. Throws StoryDraftError naming the line. */
export function validateStoryMd(input: unknown, ctx: StoryContext, rule: DocumentRule = STORY): { markdown: string; refs: StoryMdRefs } {
  const markdown = tidyDocument(input, rule);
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
      if (FOOTNOTE_RE.test(t)) return bad(`${at}: a source is not written out in the text. List it in sources, with a ref, and leave only its mark, [^ref], after the sentence it supports.`);
      if (read.wrong) return bad(`${at}: ${read.wrong.slice(0, 40)} is not a source mark. A mark is [^12], a source number of the record, or [^mill-deed], the ref of a source in sources (small letters, digits and hyphens, a letter first, at most 32). Write \\[^ for the characters themselves.`);
      for (const n of read.sources) if (!ctx.hasSource(n)) return bad(`${at}: source ${n} is not in the record.`);
      for (const key of read.keys) if (!ctx.hasRef?.(key)) return bad(`${at}: the mark [^${key}] has no source. Add one with the ref "${key}" to sources, or mark a source of the record by its number.`);
      if (b.kind === 'paragraph' && read.words.trim()) paragraph = true;
    }
  }
  if (rule.paragraph && !paragraph) return bad(`${rule.a} needs at least one paragraph of text.`);
  return { markdown, refs: storyMdRefs(markdown) };
}

// ---------------------------------------------------------------------------------------------
// the older form → the document
// ---------------------------------------------------------------------------------------------

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Old inline text (`<b>`, `<i>`, `<em>`, `[[id|words]]`, entities, and the source marks `[^12]`) as markdown, one paragraph. */
function inline(s: string): string {
  const links: string[] = [];
  // marks are held back so that they are not escaped as words (`\[^12]` is words; a style round nothing but marks goes)
  const marked = s
    .replace(/[\uE000-\uE003]/g, '')
    .replace(/\\\[\^|\[\^(\d{1,9})\]/g, (_all: string, n: string | undefined) => (n === undefined ? '[^' : `\uE002${n}\uE003`))
    .replace(/<(b|strong|i|em)>((?:\s|\uE002\d+\uE003)+)<\/\1>/gi, '$2');
  const held = marked.replace(PERSON_LINK_RE, (_all: string, id: string, words: string) => {
    links.push(`[${paragraphToMarkdown(words) || escapeInline(id.trim())}](${PERSON_HREF}${id.trim()})`);
    return `\uE000${links.length - 1}\uE001`;
  });
  return (
    paragraphToMarkdown(held)
      .replace(/\uE000(\d+)\uE001/g, (_all: string, n: string) => links[Number(n)] ?? '')
      .replace(/\uE002(\d+)\uE003/g, '[^$1]')
      // words that would be read as a picture
      .split('\n')
      .map((l) => l.replace(/^!\[/, '\\$&'))
      .join('\n')
  );
}

/** Text that may hold empty lines, as its paragraphs. */
const paragraphs = (s: string): string[] => lines(s).split(/\n[ \t]*\n/).map(inline).filter(Boolean);
/** The marks of a block's source numbers, for the end of its text; one the text (`said`) marks itself is not marked again. */
const marks = (src: unknown, said: readonly string[] = []): string => {
  const own = said.flatMap((t) => inlineOf(t).sources);
  return [...new Set(list(src).filter((n): n is number => Number.isInteger(n)))].filter((n) => !own.includes(n)).map((n) => `[^${n}]`).join('');
};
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
    for (const t of texts) for (const m of t.matchAll(/\[\[([^[\]|]+)\|/g)) named.add((m[1] as string).trim());
  }
  for (const b of body) {
    switch (b.type) {
      case 'heading':
        out.push(...heading(b.text));
        break;
      case 'text': {
        const said = paragraphs(str(b.text));
        if (said.length) said[said.length - 1] += marks(b.src, said);
        out.push(...said);
        break;
      }
      case 'quote': {
        const words = paragraphs(str(b.text));
        if (!words.length) break;
        const from = oneLine(inline(str(b.source)));
        const own = marks([b.n], [from]);
        const by = from + (own ? ` ${own}` : '');
        // (one that stands with the attribution is not said after the words too)
        words[words.length - 1] += marks(b.src, [...words, by]);
        const said = words.map((p) => p.split('\n').map((l) => `> ${l}`).join('\n'));
        out.push(said.join('\n>\n') + (by.trim() ? `\n> — ${by.trim()}` : ''));
        break;
      }
      case 'figure': {
        const written = oneLine(inline(str(b.caption)));
        const caption = written + marks(b.src, [written]);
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
        const said = items.map((i) => {
          const words = oneLine(inline(str(i.text)));
          return `- ${[str(i.date).trim() ? `**${oneLine(escapeInline(str(i.date).trim()))}**` : '', words].filter(Boolean).join(' ')}${marks(i.src, [words])}`;
        });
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
  // the sources the story draws on as a whole, by number: the whole list (one left out is taken off)
  if (input.generalSources !== undefined && input.generalSources !== null) {
    if (!Array.isArray(input.generalSources) || input.generalSources.length > GENERAL_MAX) return bad(`generalSources is a list of at most ${GENERAL_MAX} source numbers.`);
    for (const n of input.generalSources) if (typeof n !== 'number' || !Number.isInteger(n) || !ctx.hasSource(n)) return bad(`generalSources: source ${String(n).slice(0, 20)} is not in the record.`);
    draft.generalSources = [...new Set(input.generalSources as number[])];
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
  /** The parts beside the text that differ (`title`, `kicker`, `dek`, `hero`, `people`, `branch`, `side`, and `generalSources`, as numbers). */
  fields: { name: string; before: string | string[] | number[] | null; after: string | string[] | number[] | null }[];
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

/** What one document changes in another, block by block (a longest common subsequence; a block that moved shows as removed and added). `before` '': everything added. */
export function documentDiff(before: string, after: string): Pick<StoryDiff, 'blocks' | 'words'> {
  const a = parseStoryMd(before);
  const b = parseStoryMd(after);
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
  return { blocks, words: { before: storyMdRefs(before).words, after: storyMdRefs(after).words } };
}

/**
 * What publishing `after` over `before` changes. `before` null: a new chapter, everything added.
 * A field `after` does not give is kept by publishing (db/story-writer.ts), so it is no change, unless
 * `clear` names it.
 */
export function storyDiff(before: StoryDraft | null, after: StoryDraft): StoryDiff {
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
  // (an empty list takes them all off)
  const drew = before?.generalSources ?? [];
  const draws = after.generalSources ?? drew;
  if (JSON.stringify(drew) !== JSON.stringify(draws)) fields.push({ name: 'generalSources', before: drew.length ? drew : null, after: draws.length ? draws : null });
  return { fields, ...documentDiff(before?.markdown ?? '', after.markdown) };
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
