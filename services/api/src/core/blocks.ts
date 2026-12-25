/**
 * Chapters in one format: a chapter's body is a list of typed blocks.
 *
 *   heading   { type, text }
 *   text      { type, text, src? }            one paragraph
 *   quote     { type, text, source, n? }      words quoted, and where they come from
 *   figure    { type, media, caption? }       a picture, by its id
 *   person    { type, id, note? }             a person card
 *   place     { type, visit, note? }          a card for a place to visit, by its id
 *   journey   { type, id, note? }             a card for a journey, by its id
 *   timeline  { type, title?, items }         a few dated lines: [{ date, text, src?, people? }]
 *   map       { type, title?, places }        a few places: [{ name, cc?, rg?, year?, note? }]
 *
 * Inline markup, in `text` of a text block and in a figure's `caption` only: `<b>`, `<i>`, `<em>`
 * (no attributes) and `[[person-id|the words shown]]` for a link to a person. Nothing else that
 * looks like a tag is accepted in a draft. `src` and `n` are source numbers of the record.
 *
 * Everything here is pure: the conversion of the research build's older blocks (`h`, `p`, `fig`,
 * `q`, `people`), the validation of a draft, and the list of what a body refers to (people,
 * pictures, places), from which `story_person` and `story_place` are kept in step.
 */
import { asText, isId, isPlainObject } from './validate';

export type StoryBlock =
  | { type: 'heading'; text: string }
  | { type: 'text'; text: string; src?: number[] }
  | { type: 'quote'; text: string; source: string; n?: number }
  | { type: 'figure'; media: string; caption?: string }
  | { type: 'person'; id: string; note?: string }
  | { type: 'place'; visit: string; note?: string }
  | { type: 'journey'; id: string; note?: string }
  | { type: 'timeline'; title?: string; items: { date: string; text: string; src?: number[]; people?: string[] }[] }
  | { type: 'map'; title?: string; places: StoryMapPlace[] };

export interface StoryMapPlace {
  /** The place as written, most specific part first ("Millbrook, Ohio"). Town level at most for the living. */
  name: string;
  /** Modern country (ISO alpha-2) and region code, as places use them. */
  cc?: string;
  rg?: string;
  year?: number;
  note?: string;
}

export const BLOCK_TYPES = ['heading', 'text', 'quote', 'figure', 'person', 'place', 'journey', 'timeline', 'map'] as const;
export const STORY_MAX_BLOCKS = 200;
export const STORY_MAX_BYTES = 200_000;
export const BLOCK_LIST_MAX = 12;

/** A chapter as a member or an agent drafts it, and as an administrator publishes it. */
export interface StoryDraft {
  /** Names an existing chapter to replace its text, or the address of a new one. Made from the title when absent. */
  slug?: string;
  title: string;
  kicker?: string;
  dek?: string;
  branch?: string;
  side?: string;
  /** A picture id shown at the head of the chapter. */
  hero?: string;
  /** The people the chapter is about, in order (those only named in the text are found from the blocks). */
  people?: string[];
  body: StoryBlock[];
}

const PERSON_LINK_RE = /\[\[([^\]|]+)\|([^\]]*)\]\]/g;

/** `[[id|words]]` links in a piece of text, in order. */
export function inlinePeople(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PERSON_LINK_RE)) out.push(m[1].trim());
  return out;
}

/** True when the only things that look like tags are `<b>`, `<i>`, `<em>` and their closings. */
export function inlineMarkupOk(text: string): boolean {
  return !/[<>]/.test(text.replace(/<\/?(?:b|i|em)>/g, ''));
}

/**
 * The research build's blocks as typed blocks. Nothing is dropped: a block of an unknown kind is
 * kept as a paragraph of whatever text it carries, and a `people` block becomes one person card
 * for each id, in order.
 */
export function convertLegacyBody(body: unknown): StoryBlock[] {
  const out: StoryBlock[] = [];
  if (!Array.isArray(body)) return out;
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  for (const raw of body) {
    if (!isPlainObject(raw)) continue;
    // already in the common format
    if (typeof raw.type === 'string' && (BLOCK_TYPES as readonly string[]).includes(raw.type)) {
      out.push(raw as unknown as StoryBlock);
      continue;
    }
    switch (raw.t) {
      case 'h':
        out.push({ type: 'heading', text: str(raw.text) });
        break;
      case 'p':
        out.push({ type: 'text', text: str(raw.html) || str(raw.text) });
        break;
      case 'q':
        out.push({ type: 'quote', text: str(raw.text), source: str(raw.cite) });
        break;
      case 'fig': {
        const block: StoryBlock = { type: 'figure', media: str(raw.media) };
        if (typeof raw.caption === 'string' && raw.caption) block.caption = raw.caption;
        out.push(block);
        break;
      }
      case 'people':
        for (const id of Array.isArray(raw.ids) ? raw.ids : []) if (typeof id === 'string') out.push({ type: 'person', id });
        break;
      default: {
        const text = str(raw.html) || str(raw.text);
        if (text) out.push({ type: 'text', text });
      }
    }
  }
  return out;
}

export interface StoryRefs {
  /** Person ids on cards and in `[[id|…]]` links, each once, in order of first appearance. */
  people: string[];
  /** Picture ids of the figures. */
  media: string[];
  /** Ids of the places to visit on `place` cards. */
  visits: string[];
  /** The places on the maps. */
  places: StoryMapPlace[];
  /** Ids of the journeys on `journey` cards. */
  journeys: string[];
  /** Source numbers the blocks cite (`src` of paragraphs and dated lines, `n` of quotes), each once. */
  sources: number[];
  /** Words of text, for a reading time. */
  words: number;
  counts: Record<string, number>;
  /** How many `[[id|…]]` links the text holds (repeats counted). */
  inlineLinks: number;
}

/** What a body refers to. */
export function storyRefs(body: readonly StoryBlock[]): StoryRefs {
  const people: string[] = [];
  const media: string[] = [];
  const visits: string[] = [];
  const places: StoryMapPlace[] = [];
  const journeys: string[] = [];
  const sources: number[] = [];
  let words = 0;
  const cite = (list: readonly number[] | undefined) => {
    for (const n of list ?? []) if (!sources.includes(n)) sources.push(n);
  };
  const counts: Record<string, number> = {};
  let inlineLinks = 0;
  const person = (id: string) => {
    if (id && !people.includes(id)) people.push(id);
  };
  const scan = (text: string | undefined) => {
    if (!text) return;
    words += text.replace(/<[^>]*>/g, ' ').replace(/\[\[[^\]|]*\|/g, ' ').split(/\s+/).filter(Boolean).length;
    for (const id of inlinePeople(text)) {
      inlineLinks++;
      person(id);
    }
  };
  for (const b of body) {
    counts[b.type] = (counts[b.type] ?? 0) + 1;
    switch (b.type) {
      case 'text':
        scan(b.text);
        cite(b.src);
        break;
      case 'heading':
        scan(b.text);
        break;
      case 'quote':
        scan(b.text);
        if (typeof b.n === 'number') cite([b.n]);
        break;
      case 'journey':
        if (b.id && !journeys.includes(b.id)) journeys.push(b.id);
        break;
      case 'figure':
        if (b.media && !media.includes(b.media)) media.push(b.media);
        scan(b.caption);
        break;
      case 'person':
        person(b.id);
        break;
      case 'place':
        if (b.visit && !visits.includes(b.visit)) visits.push(b.visit);
        break;
      case 'timeline':
        for (const item of b.items) {
          scan(item.text);
          cite(item.src);
          for (const id of item.people ?? []) person(id);
        }
        break;
      case 'map':
        for (const p of b.places) places.push(p);
        break;
    }
  }
  return { people, media, visits, places, journeys, sources, words, counts, inlineLinks };
}

export class StoryDraftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoryDraftError';
  }
}

/** What a draft may point at. */
export interface StoryContext {
  hasPerson(id: string): boolean;
  hasMedia(id: string): boolean;
  hasVisit(id: string): boolean;
  hasSource(n: number): boolean;
  hasBranch?(id: string): boolean;
  hasJourney?(id: string): boolean;
}

const bad = (message: string): never => {
  throw new StoryDraftError(message);
};

function sourceNumbers(v: unknown, ctx: StoryContext, where: string): number[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > 20) return bad(`${where}: src must be a short list of source numbers.`);
  const out: number[] = [];
  for (const n of v) {
    if (typeof n !== 'number' || !Number.isInteger(n) || !ctx.hasSource(n)) return bad(`${where}: source ${String(n)} is not in the record.`);
    if (!out.includes(n)) out.push(n);
  }
  return out.length ? out : undefined;
}

function marked(v: unknown, max: number, where: string, ctx: StoryContext): string {
  const text = asText(v, { min: 1, max, multiline: true });
  if (text === null) return bad(`${where}: text of 1 to ${max} characters is needed.`);
  if (!inlineMarkupOk(text)) return bad(`${where}: only <b>, <i> and <em> may be used in text.`);
  for (const id of inlinePeople(text)) if (!isId(id) || !ctx.hasPerson(id)) return bad(`${where}: [[${id.slice(0, 40)}|…]] does not name a person in the record.`);
  return text;
}

const plain = (v: unknown, max: number, where: string, min = 1): string => asText(v, { min, max, noAngles: true }) ?? bad(`${where}: plain text of ${min} to ${max} characters is needed.`);
const optional = (v: unknown, max: number, where: string): string | undefined => (v === undefined || v === null || v === '' ? undefined : plain(v, max, where));

function block(raw: unknown, i: number, ctx: StoryContext): StoryBlock {
  const where = `block ${i + 1}`;
  if (!isPlainObject(raw) || typeof raw.type !== 'string') return bad(`${where}: every block needs a type (${BLOCK_TYPES.join(', ')}).`);
  switch (raw.type) {
    case 'heading':
      return { type: 'heading', text: plain(raw.text, 200, where) };
    case 'text': {
      const out: StoryBlock = { type: 'text', text: marked(raw.text, 6000, where, ctx) };
      const src = sourceNumbers(raw.src, ctx, where);
      if (src) out.src = src;
      return out;
    }
    case 'quote': {
      const text = asText(raw.text, { min: 1, max: 3000, multiline: true });
      if (text === null || /[<>]/.test(text)) return bad(`${where}: a quote needs its words (plain text, at most 3,000 characters).`);
      const source = asText(raw.source, { min: 3, max: 500, noAngles: true });
      if (source === null) return bad(`${where}: a quote needs its source (who said or wrote it, and where it is recorded).`);
      const out: StoryBlock = { type: 'quote', text, source };
      if (raw.n !== undefined && raw.n !== null) {
        if (typeof raw.n !== 'number' || !ctx.hasSource(raw.n)) return bad(`${where}: source ${String(raw.n)} is not in the record.`);
        out.n = raw.n;
      }
      return out;
    }
    case 'figure': {
      if (!isId(raw.media) || !ctx.hasMedia(raw.media)) return bad(`${where}: media must be the id of a picture in the record.`);
      const out: StoryBlock = { type: 'figure', media: raw.media };
      if (raw.caption !== undefined && raw.caption !== null && raw.caption !== '') out.caption = marked(raw.caption, 600, where, ctx);
      return out;
    }
    case 'person': {
      if (!isId(raw.id) || !ctx.hasPerson(raw.id)) return bad(`${where}: id must be a person in the record.`);
      const out: StoryBlock = { type: 'person', id: raw.id };
      const note = optional(raw.note, 300, where);
      if (note) out.note = note;
      return out;
    }
    case 'place': {
      if (!isId(raw.visit) || !ctx.hasVisit(raw.visit)) return bad(`${where}: visit must be the id of a place to visit.`);
      const out: StoryBlock = { type: 'place', visit: raw.visit };
      const note = optional(raw.note, 300, where);
      if (note) out.note = note;
      return out;
    }
    case 'journey': {
      if (!isId(raw.id) || (ctx.hasJourney && !ctx.hasJourney(raw.id))) return bad(`${where}: id must be a journey in the record.`);
      const out: StoryBlock = { type: 'journey', id: raw.id };
      const note = optional(raw.note, 300, where);
      if (note) out.note = note;
      return out;
    }
    case 'timeline': {
      if (!Array.isArray(raw.items) || raw.items.length < 1 || raw.items.length > BLOCK_LIST_MAX) return bad(`${where}: a timeline has 1 to ${BLOCK_LIST_MAX} dated lines.`);
      const items = raw.items.map((item: unknown, k: number) => {
        if (!isPlainObject(item)) return bad(`${where}, line ${k + 1}: each line needs a date and text.`);
        const line: { date: string; text: string; src?: number[]; people?: string[] } = { date: plain(item.date, 40, `${where}, line ${k + 1}`), text: marked(item.text, 400, `${where}, line ${k + 1}`, ctx) };
        const src = sourceNumbers(item.src, ctx, `${where}, line ${k + 1}`);
        if (src) line.src = src;
        if (item.people !== undefined && item.people !== null) {
          if (!Array.isArray(item.people) || item.people.length > 12 || item.people.some((id: unknown) => !isId(id) || !ctx.hasPerson(id))) return bad(`${where}, line ${k + 1}: people is a short list of person ids of the record.`);
          if (item.people.length) line.people = [...new Set(item.people as string[])];
        }
        return line;
      });
      const out: StoryBlock = { type: 'timeline', items };
      const title = optional(raw.title, 120, where);
      if (title) out.title = title;
      return out;
    }
    case 'map': {
      if (!Array.isArray(raw.places) || raw.places.length < 1 || raw.places.length > BLOCK_LIST_MAX) return bad(`${where}: a map has 1 to ${BLOCK_LIST_MAX} places.`);
      const places = raw.places.map((p: unknown, k: number) => {
        const at = `${where}, place ${k + 1}`;
        if (!isPlainObject(p)) return bad(`${at}: each place needs a name.`);
        const place: StoryMapPlace = { name: plain(p.name, 160, at, 2) };
        if (p.cc !== undefined && p.cc !== null && p.cc !== '') {
          if (typeof p.cc !== 'string' || !/^[A-Z]{2}$/.test(p.cc)) return bad(`${at}: cc is a two-letter country code in capitals.`);
          place.cc = p.cc;
        }
        if (p.rg !== undefined && p.rg !== null && p.rg !== '') {
          if (typeof p.rg !== 'string' || !/^[A-Za-z0-9-]{1,12}$/.test(p.rg) || !place.cc) return bad(`${at}: rg is a region code, given together with cc.`);
          place.rg = p.rg;
        }
        if (p.year !== undefined && p.year !== null) {
          if (typeof p.year !== 'number' || !Number.isInteger(p.year) || p.year < 100 || p.year > 2100) return bad(`${at}: year must be a year.`);
          place.year = p.year;
        }
        const note = optional(p.note, 300, at);
        if (note) place.note = note;
        return place;
      });
      const out: StoryBlock = { type: 'map', places };
      const title = optional(raw.title, 120, where);
      if (title) out.title = title;
      return out;
    }
    default:
      return bad(`${where}: "${raw.type.slice(0, 30)}" is not a block type. Use ${BLOCK_TYPES.join(', ')}.`);
  }
}

/** `The Mill Town!` → `the-mill-town`. */
export function slugOf(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

/** Checks a draft and returns it in its stored form. Throws StoryDraftError with a message for the writer. */
export function validateStoryDraft(input: unknown, ctx: StoryContext): StoryDraft {
  if (!isPlainObject(input)) return bad('The chapter must be a JSON object with a title and a body.');
  const title = plain(input.title, 160, 'title', 3);
  if (!Array.isArray(input.body) || input.body.length < 1) return bad('body must be a list of at least one block.');
  if (input.body.length > STORY_MAX_BLOCKS) return bad(`A chapter has at most ${STORY_MAX_BLOCKS} blocks.`);
  const body = input.body.map((b: unknown, i: number) => block(b, i, ctx));
  if (!body.some((b) => b.type === 'text')) return bad('A chapter needs at least one paragraph of text.');
  const draft: StoryDraft = { title, body };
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
  if (input.people !== undefined && input.people !== null) {
    if (!Array.isArray(input.people) || input.people.length > 60) return bad('people is a list of at most 60 person ids.');
    const people: string[] = [];
    for (const id of input.people) {
      if (!isId(id) || !ctx.hasPerson(id)) return bad('people: every id must be a person in the record.');
      if (!people.includes(id)) people.push(id);
    }
    if (people.length) draft.people = people;
  }
  if (Buffer.byteLength(JSON.stringify(draft), 'utf8') > STORY_MAX_BYTES) return bad('The chapter is too long.');
  return draft;
}

/** The block format, in words, for the description of a tool or a form. */
export const BLOCK_FORMAT_HELP = [
  'body is a list of blocks, each an object with a "type":',
  '- {"type":"heading","text":"…"}: a section heading (plain text).',
  '- {"type":"text","text":"…","src":[12,40]}: one paragraph. Inline markup is limited to <b>, <i>, <em> and [[person-id|words shown]] for a link to a person. "src" lists the record\'s source numbers the paragraph rests on.',
  '- {"type":"quote","text":"…","source":"Who said or wrote it, where and when","n":12}: quoted words; "source" is required, "n" is the source number when the record has it.',
  '- {"type":"figure","media":"<picture id>","caption":"…"}: a picture already in the record.',
  '- {"type":"person","id":"<person id>","note":"…"}: a card for one person.',
  '- {"type":"place","visit":"<place-to-visit id>","note":"…"}: a card for a place to visit.',
  '- {"type":"journey","id":"<journey id>","note":"…"}: a card for a journey on record.',
  `- {"type":"timeline","title":"…","items":[{"date":"1862","text":"…","src":[7],"people":["<person id>"]}]}: 1 to ${BLOCK_LIST_MAX} dated lines.`,
  `- {"type":"map","title":"…","places":[{"name":"Town, Region","cc":"US","rg":"OH","year":1900,"note":"…"}]}: 1 to ${BLOCK_LIST_MAX} places; town level at most, never a street address.`,
].join('\n');
