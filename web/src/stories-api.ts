/* The data side of the Stories section (stories.ts): the reading of whatever a story arrives as, which places to
   visit belong to which story, and the few calls the section makes. Both modes: everything here comes through
   `store`, which answers from `data/*.json` in the read-only build.

   A story's text is one document (`markdown`, story-md.ts): `GET /api/stories/{slug}` answers with it, the version
   an edit is written against, the minutes it takes to read and the source records it cites (`refs.sources`);
   `GET /api/stories` lists the stories with `minutes` and `places`. `POST /api/stories` and
   `PUT /api/stories/{slug}` save one: an administrator's shows at once, anyone else's waits for one.

   Before that it was a list of typed blocks (`body`, services/api/src/core/blocks.ts). Drafts sent then still
   carry it, so it can still be drawn, and so can the read-only build's chapters: its `data/stories.json` still carries the research build's older blocks
   (`t: "h" | "p" | "q" | "fig" | "people"`), and `toBlocks` turns those into the same typed blocks the way
   the importer does (`convertLegacyBody`), so one renderer draws both. */
import { st } from './core.ts';
import { api, store } from './store.ts';
import { lifeApi } from './life-api.ts';
import { pictureSrc } from './story-api.ts';
import { marksOf, parseStory, storyRefs as textRefs } from './story-md.ts';
import type { SourceMark, StoryDoc as StoryText } from './story-md.ts';
import { PERSON_LINK } from './inline.ts';
import { draftSources } from './story-sources.ts';
import { held } from './people-cache.ts';
import { placesConcerning } from './visit-rank.ts';
import type { DraftSource } from './story-sources.ts';
import type { Run } from './md.ts';
import type { Media, Source, Story, StoreError, Suggestion, VisitData, VisitEntry } from './types.ts';

declare module './types.ts' {
  /** What `GET /api/stories` adds to each chapter of the list (the read-only build has neither). */
  interface Story {
    /** minutes to read it, at about 220 words a minute (at least 1) */
    minutes?: number;
    /** the names on its maps (at most 12) */
    places?: string[];
    /** the cover's picture, so that the list asks for no other */
    heroMedia?: Media;
  }
}

// ---------------------------------------------------------------------------------------------
// the blocks
// ---------------------------------------------------------------------------------------------

/** One dated line of a small timeline. `text` may carry the inline markup; `src` are source numbers; `people`
    are the people the line is about (they count among the people of the story). */
export interface StoryTimelineItem {
  date: string;
  text: string;
  src?: number[];
  people?: string[];
}

/** One place of a small map: the name as written, and the modern country and region codes that place it. */
export interface StoryMapPlace {
  name: string;
  /** ISO alpha-2 */
  cc?: string;
  /** the region code Places uses (a US state's postal code, "ENG", "HE") */
  rg?: string;
  year?: number;
  note?: string;
}

/** The common format. Inline markup (`<b>`, `<i>`, `<em>`, `[[person-id|words]]`) is allowed in the text
    of a `text` block, a figure's caption and a timeline line; everything else is plain text. `[^12]` in any words is
    the mark of source 12.

    These are the API's nine blocks, and a draft may carry every one of them. A pair of figures needs no block
    of its own: two `figure` blocks in a row are drawn side by side. */
export type StoryBlock =
  | { type: 'heading'; text: string }
  | { type: 'text'; text: string; src?: number[] }
  /** `source` says who said or wrote it and where; `n` is the record's source number when it has one; `src` (here and on
      a figure) are the sources of the whole block, marked after the quoted words or the caption */
  | { type: 'quote'; text: string; source: string; n?: number; src?: number[] }
  | { type: 'figure'; media: string; caption?: string; src?: number[] }
  | { type: 'person'; id: string; note?: string }
  /** `visit` is the id of a place to visit; `note` says why it matters to this story */
  | { type: 'place'; visit: string; note?: string }
  /** 1 to 12 dated lines */
  | { type: 'timeline'; title?: string; items: StoryTimelineItem[] }
  /** 1 to 12 places, town level at most */
  | { type: 'map'; title?: string; places: StoryMapPlace[] }
  /** one journey of the record, by its id: a small map of its route and who travelled, linking to its page;
      `note` says what it is to this story. A journey that is not in the record is left out. */
  | { type: 'journey'; id: string; note?: string };

/** The research build's blocks, as `data/stories.json` has them. `t` absent means a paragraph. */
export type LegacyStoryBlock =
  | { t: 'h'; text?: string }
  | { t?: 'p'; html?: string; src?: number[] }
  | { t: 'q'; text?: string; cite?: string; src?: number[] }
  | { t: 'fig'; media?: string; caption?: string; src?: number[] }
  | { t: 'people'; ids?: string[] };

/** Every block a chapter can arrive with today: the API's typed blocks or the static build's older ones. */
export type AnyStoryBlock = StoryBlock | LegacyStoryBlock;

export const BLOCK_TYPES = ['heading', 'text', 'quote', 'figure', 'person', 'place', 'journey', 'timeline', 'map'] as const;

/** A chapter ready to draw: the heading fields, and its body in the common format. */
export interface StoryDoc {
  slug: string;
  title: string;
  order?: number;
  branch?: string;
  side?: string;
  kicker?: string;
  dek?: string;
  /** a media id */
  hero?: string;
  /** the chapter's own list of people, in order */
  people: string[];
  /** the text, as the document it is stored as; `body` is then empty */
  text?: StoryText;
  markdown?: string;
  /** what an edit of it is written against */
  version?: string;
  /** new pictures that wait with a draft (their sender and the administrators can open them) */
  waiting?: Record<string, Media>;
  /** the pictures of the record the chapter shows, when it came with them (`refs.media` of the API) */
  gallery?: Record<string, Media>;
  /** the places to visit and the journeys its cards name, by id, when it came with them (`refs` of the API) */
  places?: Record<string, VisitEntry>;
  journeys?: Record<string, unknown>;
  body: StoryBlock[];
  /** the API's own count of the minutes it takes to read (a draft and the read-only build have none: readMinutes) */
  minutes?: number;
  /** the source records the story cites or draws on, by number, when the chapter came with them (`sources` of the API,
      `refs.sources` of an older answer) */
  sources?: Record<number, Source>;
  /** sources of the story as a whole, by number: no mark in the text points at them (absent: the draft says nothing of
      them, and the story keeps its own) */
  general?: number[];
  /** the sources that come with a draft, not in the record yet: those no mark points at are general ones too */
  fresh?: DraftSource[];
}

/** A chapter as a list of blocks, the form before the document: an administrator's own version of a draft that was
    sent in it (admin-draft.ts). */
export interface StoryDraft {
  slug?: string;
  title: string;
  kicker?: string;
  dek?: string;
  branch?: string;
  side?: string;
  hero?: string;
  people?: string[];
  body: StoryBlock[];
}

/** What is known of a new picture sent with a story, as of any picture of the gallery (all of it optional). */
export interface NewPicture {
  uploadId: string;
  caption?: string;
  date?: string;
  place?: string | { name: string; cc: string; rg?: string };
  people?: string[];
}
/** What the editor saves (`POST /api/stories`, `PUT /api/stories/{slug}`). In the text, and as `hero`, a new picture
    is `upload:<upload id>`. An empty `kicker`, `dek` or `hero` clears it. */
export interface StorySave {
  version?: string;
  title: string;
  markdown: string;
  kicker?: string;
  dek?: string;
  hero?: string;
  people?: string[];
  pictures?: NewPicture[];
  /** a member's: what the story is, or what changed */
  summary?: string;
  /** new sources that come with it: `ref` is the key of their marks in the text; one no mark points at is a source of
      the story as a whole */
  sources?: { ref?: string; title: string; url?: string; citation?: string }[];
  /** the sources of the record the story draws on as a whole: the list as it is to be */
  generalSources?: number[];
}
export type StorySaved = { published: true; story: Story & { slug: string } } | { published: false; suggestion: Suggestion };

/** The limits the API checks a draft against (core/blocks.ts), for saying so before it is sent. */
export const DRAFT_LIMITS = { titleMin: 3, title: 160, dek: 300, heading: 200, text: 6000, blocks: 200, quote: 3000, quoteSourceMin: 3, quoteSource: 500, caption: 600, note: 300, listTitle: 120, list: 12, lineDate: 40, lineText: 400, placeMin: 2, place: 160 } as const;

// ---------------------------------------------------------------------------------------------
// reading whatever arrives (never throws; what cannot be read is left out)
// ---------------------------------------------------------------------------------------------

function isRecord(x: unknown): x is Record<string, unknown> { return typeof x === 'object' && x !== null && !Array.isArray(x); }
function str(x: unknown): string { return typeof x === 'string' ? x : ''; }
function opt(x: unknown): string | undefined { return typeof x === 'string' && x.trim() ? x : undefined; }
function ids(x: unknown): string[] { return Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string' && y !== '') : []; }
function isSource(x: unknown): x is Source { return isRecord(x) && typeof x.n === 'number' && typeof x.title === 'string'; }
function numbers(x: unknown): number[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const out = x.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0);
  return out.length ? out : undefined;
}

function typed(raw: Record<string, unknown>): StoryBlock | null {
  switch (raw.type) {
    case 'heading': { const text = str(raw.text).trim(); return text ? { type: 'heading', text } : null; }
    case 'text': {
      const text = str(raw.text); if (!text.trim()) return null;
      const b: StoryBlock = { type: 'text', text }, src = numbers(raw.src);
      if (src) b.src = src;
      return b;
    }
    case 'quote': {
      const text = str(raw.text); if (!text.trim()) return null;
      const b: StoryBlock = { type: 'quote', text, source: str(raw.source) };
      if (typeof raw.n === 'number' && Number.isInteger(raw.n) && raw.n > 0) b.n = raw.n;
      const src = numbers(raw.src);
      if (src) b.src = src;
      return b;
    }
    case 'figure': {
      const media = str(raw.media); if (!media) return null;
      const b: StoryBlock = { type: 'figure', media }, caption = opt(raw.caption), src = numbers(raw.src);
      if (caption) b.caption = caption;
      if (src) b.src = src;
      return b;
    }
    case 'person': {
      const id = str(raw.id); if (!id) return null;
      const b: StoryBlock = { type: 'person', id }, note = opt(raw.note);
      if (note) b.note = note;
      return b;
    }
    case 'place': {
      const visit = str(raw.visit); if (!visit) return null;
      const b: StoryBlock = { type: 'place', visit }, note = opt(raw.note);
      if (note) b.note = note;
      return b;
    }
    case 'timeline': {
      const items: StoryTimelineItem[] = [];
      (Array.isArray(raw.items) ? raw.items : []).forEach((it: unknown) => {
        if (!isRecord(it)) return;
        const date = typeof it.date === 'number' ? String(it.date) : str(it.date).trim(), text = str(it.text);
        if (!date && !text.trim()) return;
        const line: StoryTimelineItem = { date, text }, src = numbers(it.src), people = ids(it.people);
        if (src) line.src = src;
        if (people.length) line.people = people;
        items.push(line);
      });
      if (!items.length) return null;
      const b: StoryBlock = { type: 'timeline', items }, title = opt(raw.title);
      if (title) b.title = title;
      return b;
    }
    case 'map': {
      const places: StoryMapPlace[] = [];
      (Array.isArray(raw.places) ? raw.places : []).forEach((p: unknown) => {
        if (!isRecord(p)) return;
        const name = str(p.name).trim(); if (!name) return;
        const place: StoryMapPlace = { name }, cc = str(p.cc).toUpperCase(), rg = str(p.rg), note = opt(p.note);
        if (/^[A-Z]{2}$/.test(cc)) place.cc = cc;
        if (place.cc && /^[A-Za-z0-9-]{1,12}$/.test(rg)) place.rg = rg;
        if (typeof p.year === 'number' && Number.isInteger(p.year)) place.year = p.year;
        if (note) place.note = note;
        places.push(place);
      });
      if (!places.length) return null;
      const b: StoryBlock = { type: 'map', places }, title = opt(raw.title);
      if (title) b.title = title;
      return b;
    }
    case 'journey': {
      const id = str(raw.id); if (!id) return null;
      const b: StoryBlock = { type: 'journey', id }, note = opt(raw.note);
      if (note) b.note = note;
      return b;
    }
    default:
      return null; /* a block type this version does not know: left out, quietly */
  }
}

/** The older blocks as typed ones, as the API's importer converts them: a `people` block becomes one
    person card for each id, and a block of an unknown kind is kept as a paragraph of the text it carries. */
function legacy(raw: Record<string, unknown>, out: StoryBlock[]): void {
  const src = numbers(raw.src), cited = src ? { src } : {};
  switch (raw.t) {
    case 'h': { const text = str(raw.text).trim(); if (text) out.push({ type: 'heading', text }); break; }
    case 'q': if (str(raw.text).trim()) out.push({ type: 'quote', text: str(raw.text), source: str(raw.cite), ...cited }); break;
    case 'fig': {
      const media = str(raw.media); if (!media) break;
      const b: StoryBlock = { type: 'figure', media, ...cited }, caption = opt(raw.caption);
      if (caption) b.caption = caption;
      out.push(b);
      break;
    }
    case 'people': ids(raw.ids).forEach((id) => { out.push({ type: 'person', id }); }); break;
    default: { const text = str(raw.html) || str(raw.text); if (text.trim()) out.push({ type: 'text', text, ...cited }); }
  }
}

/** A body, however it arrived, in the common format. */
export function toBlocks(body: unknown): StoryBlock[] {
  const out: StoryBlock[] = [];
  if (!Array.isArray(body)) return out;
  body.forEach((raw: unknown) => {
    if (!isRecord(raw)) return;
    if (typeof raw.type === 'string') { const b = typed(raw); if (b) out.push(b); }
    else legacy(raw, out);
  });
  /* a source the words mark themselves is not marked again for the whole block (as the API converts it) */
  const once = (b: { src?: number[] }, ...said: (string | undefined)[]): void => { if (!b.src) return; const own = said.flatMap(marksIn), src = b.src.filter((n, i, l) => l.indexOf(n) === i && !own.includes(n)); if (src.length) b.src = src; else delete b.src; };
  out.forEach((b) => {
    if (b.type === 'text') once(b, b.text);
    else if (b.type === 'figure') once(b, b.caption);
    else if (b.type === 'timeline') b.items.forEach((it) => { once(it, it.text); });
    else if (b.type === 'quote') { if (b.n && marksIn(b.source).includes(b.n)) delete b.n; once(b, b.text, b.source, b.n ? '[^' + b.n + ']' : ''); }
  });
  return out;
}

/** The new pictures that wait with a draft (`proposed.pictures`), as pictures to draw. */
export function waitingPictures(list: unknown): Record<string, Media> {
  const out: Record<string, Media> = {};
  (Array.isArray(list) ? list : []).forEach((p: unknown) => {
    if (!isRecord(p) || !str(p.id)) return;
    const id = str(p.id), url = pictureSrc(id), m: Media = { id, file: url, url, people: ids(p.people) }, caption = opt(p.caption), year = opt(p.date);
    if (caption) m.caption = caption;
    if (year) m.year = year;
    if (opt(p.credit)) m.credit = opt(p.credit);
    if (opt(p.page)) m.page_url = opt(p.page);
    if (typeof p.w === 'number' && typeof p.h === 'number') { m.w = p.w; m.h = p.h; }
    out[id] = m;
  });
  return out;
}

/** A chapter, or a draft of one, as something to draw. `x` may be a whole chapter, what a suggestion proposes
    (`{story, pictures}`), or only its blocks. */
export function toDoc(x: unknown): StoryDoc {
  if (Array.isArray(x)) return { slug: '', title: '', people: [], body: toBlocks(x) };
  if (isRecord(x) && isRecord(x.story)) {
    const doc: StoryDoc = { ...toDoc(x.story), waiting: waitingPictures(x.pictures) }, fresh = draftSources(x.newSources);
    if (fresh.length) doc.fresh = fresh;
    return doc;
  }
  const s = isRecord(x) ? x : {};
  const doc: StoryDoc = { slug: str(s.slug), title: str(s.title), people: ids(s.people), body: toBlocks(s.body) };
  if (typeof s.markdown === 'string') { doc.markdown = s.markdown; doc.text = parseStory(s.markdown); }
  if (typeof s.version === 'string') doc.version = s.version;
  if (typeof s.order === 'number') doc.order = s.order;
  if (typeof s.minutes === 'number' && s.minutes >= 1) doc.minutes = s.minutes;
  /* what the API sends with a chapter: the source records it cites or draws on */
  const refs = isRecord(s.refs) ? s.refs.sources : undefined, all = Array.isArray(s.sources) ? s.sources : isRecord(refs) ? Object.values(refs) : null;
  if (all) doc.sources = Object.fromEntries(all.filter(isSource).map((x) => [x.n, x]));
  if (isRecord(s.refs) && isRecord(s.refs.media)) doc.gallery = s.refs.media as Record<string, Media>;
  if (isRecord(s.refs) && isRecord(s.refs.visits)) doc.places = s.refs.visits as Record<string, VisitEntry>;
  if (isRecord(s.refs) && isRecord(s.refs.journeys)) doc.journeys = s.refs.journeys;
  const fresh = draftSources(s.newSources);
  if (Array.isArray(s.generalSources)) doc.general = numbers(s.generalSources) || [];
  if (fresh.length) doc.fresh = fresh;
  (['branch', 'side', 'kicker', 'dek', 'hero'] as const).forEach((k) => { const val = opt(s[k]); if (val) doc[k] = val; });
  return doc;
}

// ---------------------------------------------------------------------------------------------
// what a body refers to, and how long it takes to read
// ---------------------------------------------------------------------------------------------

/** The mark of a source in the words of a block. */
export const BLOCK_MARK = /(?<!\\)\[\^(\d{1,9})\]/g;
const marksIn = (t: string | undefined): number[] => (t ? Array.from(t.matchAll(BLOCK_MARK), (m) => Number(m[1])) : []);

export interface StoryRefs {
  /** people on cards and in `[[id|…]]` links, each once, in order of first appearance */
  people: string[];
  /** pictures of the figures */
  media: string[];
  /** ids of the places to visit on `place` cards */
  visits: string[];
  /** source numbers cited by paragraphs, quotations and timeline lines, in order */
  sources: number[];
  /** ids of the journeys on `journey` cards */
  journeys: string[];
}

/* older inline text (`<b>`, `<i>`, `<em>`, `[[id|words]]`, entities) as words with looks */
function oldRuns(text: string, src?: number[]): Run[] {
  const plain = (t: string): string => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&');
  const out: Run[] = [];
  let b = 0, i = 0;
  text.split(/(<\/?(?:b|i|em)>|\[\[[^[\]|]+\|(?:[^[\]]|\[(?!\[))*\]\]|(?<!\\)\[\^\d{1,9}\])/).forEach((t) => {
    const mark = /^\[\^(\d+)\]$/.exec(t);
    if (mark) { out.push({ text: '', note: Number(mark[1]) }); return; }
    const tag = /^<(\/?)(b|i|em)>$/.exec(t), who = /^\[\[([^\]|]+)\|([^\]]*)\]\]$/.exec(t), by = tag && tag[1] ? -1 : 1;
    if (tag) { if (tag[2] === 'b') b = Math.max(0, b + by); else i = Math.max(0, i + by); }
    else if (t) out.push({ text: plain(who ? who[2] : t), ...(b ? { b: true as const } : {}), ...(i ? { i: true as const } : {}), ...(who ? { href: 'person:' + who[1] } : {}) });
  });
  (src || []).forEach((n) => { out.push({ text: '', note: n }); });
  return out;
}
/** A story's text as a document, also when it was sent as blocks (as the server converts them: a timeline and a map
    become a heading and a list): what a draft of that kind is changed from. */
export function textOf(doc: Pick<StoryDoc, 'body' | 'text'>): StoryText {
  if (doc.text) return doc.text;
  const head = (t: string | undefined): StoryText => (t ? [{ type: 'h', runs: [{ text: t }] }] : []);
  return doc.body.flatMap((b): StoryText => {
    switch (b.type) {
      case 'heading': return b.text ? [{ type: 'h', runs: oldRuns(b.text) }] : [];
      case 'text': return [{ type: 'p', runs: oldRuns(b.text, b.src) }];
      case 'quote': return [{ type: 'quote', paras: b.text.split(/\n\s*\n/).map((t, i, l) => oldRuns(t, i === l.length - 1 ? b.src : undefined)), by: [...oldRuns(b.source), ...(b.n ? [{ text: ' ' }, { text: '', note: b.n }] : [])] }];
      case 'figure': return [{ type: 'picture', ref: 'picture:' + b.media, caption: oldRuns(b.caption || '', b.src) }];
      case 'person': return [{ type: 'card', card: 'person', id: b.id, note: b.note }];
      case 'place': return [{ type: 'card', card: 'place', id: b.visit, note: b.note }];
      case 'journey': return [{ type: 'card', card: 'journey', id: b.id, note: b.note }];
      case 'timeline': return [...head(b.title), { type: 'ul', items: b.items.map((it) => [...(it.date ? [{ text: it.date, b: true as const }, { text: ' ' }] : []), ...oldRuns(it.text, it.src)]) }];
      case 'map': return [...head(b.title), { type: 'ul', items: b.places.map((p) => [{ text: p.name + (p.year != null ? ' (' + p.year + ')' : '') + (p.note ? ': ' + p.note : '') }]) }];
      default: return [];
    }
  });
}

/** What a story refers to, whichever form its text is in. */
export function refsOf(doc: Pick<StoryDoc, 'body' | 'text'>): StoryRefs { return doc.text ? textRefs(doc.text) : storyRefs(doc.body); }
/** Every mark of a story in the order it is drawn, repeats included, whichever form its text is in. */
export function marksOfDoc(doc: Pick<StoryDoc, 'body' | 'text'>): SourceMark[] {
  if (doc.text) return marksOf(doc.text);
  return doc.body.flatMap((b): number[] => {
    switch (b.type) {
      case 'heading': return marksIn(b.text);
      case 'text': return [...marksIn(b.text), ...(b.src || [])];
      case 'quote': return [...marksIn(b.text), ...(b.src || []), ...marksIn(b.source), ...(b.n ? [b.n] : [])];
      case 'figure': return [...marksIn(b.caption), ...(b.src || [])];
      case 'timeline': return b.items.flatMap((it) => [...marksIn(it.text), ...(it.src || [])]);
      default: return [];
    }
  });
}
export function storyRefs(body: readonly StoryBlock[]): StoryRefs {
  const people: string[] = [], media: string[] = [], visits: string[] = [], journeys: string[] = [];
  const add = <T>(list: T[], x: T): void => { if (list.indexOf(x) < 0) list.push(x); };
  const scan = (text: string | undefined): void => { if (text) for (const m of text.matchAll(PERSON_LINK)) add(people, m[1]); };
  body.forEach((b) => {
    switch (b.type) {
      case 'text': scan(b.text); break;
      case 'figure': add(media, b.media); scan(b.caption); break;
      case 'person': add(people, b.id); break;
      case 'place': add(visits, b.visit); break;
      case 'timeline': b.items.forEach((it) => { scan(it.text); (it.people || []).forEach((id) => { add(people, id); }); }); break;
      case 'journey': add(journeys, b.id); break;
      default: break;
    }
  });
  const sources = marksOfDoc({ body: [...body] }).filter((m, i, l): m is number => typeof m === 'number' && l.indexOf(m) === i);
  return { people, media, visits, sources, journeys };
}

/** Everyone a chapter is about: its own list first, then whoever its cards and links name. */
export function storyPeople(doc: Pick<StoryDoc, 'people' | 'body' | 'text'>): string[] {
  const out = doc.people.slice();
  refsOf(doc).people.forEach((id) => { if (out.indexOf(id) < 0) out.push(id); });
  return out;
}

/** Minutes to read a body at about 220 words a minute, as the API counts them (at least one): for a draft and
    for the read-only build, which come without the API's own count. */
export function readMinutes(doc: Pick<StoryDoc, 'body' | 'text'>): number {
  const { body } = doc;
  let words = doc.text ? textRefs(doc.text).words : 0;
  const count = (t: string | undefined): void => { if (t) words += t.replace(BLOCK_MARK, '').replace(PERSON_LINK, '$2').replace(/<[^<>]*>/g, ' ').split(/\s+/).filter(Boolean).length; };
  body.forEach((b) => {
    if (b.type === 'text' || b.type === 'heading' || b.type === 'quote') count(b.text);
    else if (b.type === 'figure') count(b.caption);
    else if (b.type === 'timeline') b.items.forEach((it) => { count(it.text); });
  });
  return Math.max(1, Math.round(words / 220));
}

// ---------------------------------------------------------------------------------------------
// which places to visit belong to which story
// ---------------------------------------------------------------------------------------------

/** A place to visit attached to a story, and why. */
export interface StoryPlace {
  entry: VisitEntry;
  /** the note of the story's own `place` block ("why it matters to this story"), when it has one */
  note?: string;
  /** how many of the story's people the place concerns (0 for a place the story names itself) */
  overlap: number;
}

/* THE RULE. A place to visit belongs to a story when
     1. the story has a `place` block that names it (all of them, in the order of the blocks); or,
     2. for a story that carries no `place` block at all (every chapter written before the blocks existed),
        when at least one of the place's people is one of the story's people (its own list, its person
        cards and the people its text links to). Those are ranked by how many people they share, then by
        how closely the place touches the family (names an ancestor, their community, context), then
        near home first, and the first six are kept.
   Rule 2 stops applying to a story the day it gets its first `place` block: its writer then decides. */
export function placesOfStory(doc: Pick<StoryDoc, 'people' | 'body' | 'text'>, visit: Pick<VisitData, 'entries'> | null): StoryPlace[] {
  if (!visit) return [];
  const byId = new Map<string, VisitEntry>();
  visit.entries.forEach((e) => { byId.set(e.id, e); });
  const named: StoryPlace[] = [];
  let hasBlock = false;
  const cards: { visit: string; note?: string }[] = doc.text ? doc.text.flatMap((b) => (b.type === 'card' && b.card === 'place' ? [{ visit: b.id, ...(b.note ? { note: b.note } : {}) }] : [])) : doc.body.flatMap((b) => (b.type === 'place' ? [b] : []));
  cards.forEach((b) => {
    hasBlock = true;
    const entry = byId.get(b.visit);
    if (!entry || named.some((x) => x.entry === entry)) return;
    const sp: StoryPlace = { entry, overlap: 0 };
    if (b.note) sp.note = b.note;
    named.push(sp);
  });
  if (hasBlock) return named;
  return placesConcerning(visit.entries, new Set(storyPeople(doc)));
}

// ---------------------------------------------------------------------------------------------
// the calls
// ---------------------------------------------------------------------------------------------

/* Chapters with their text, kept while the list of chapters in memory is the same one (the router
   replaces `st.stories` whenever the record is read again). */
let kept: { of: Story[]; docs: Map<string, Promise<StoryDoc>>; all: Promise<StoryDoc[]> | null; places: Map<string, Promise<VisitEntry[] | null>> } | null = null;
function cache(): NonNullable<typeof kept> {
  if (!kept || kept.of !== st.stories) kept = { of: st.stories, docs: new Map(), all: null, places: new Map() };
  return kept;
}

/** One chapter in the common format. Rejects as `store.story` does (404: not in the record). */
function story(slug: string): Promise<StoryDoc> {
  const c = cache(), had = c.docs.get(slug);
  if (had) return had;
  const p = store.story(slug).then((s) => toDoc(s));
  c.docs.set(slug, p);
  p.catch(() => { if (c.docs.get(slug) === p) c.docs.delete(slug); });
  return p;
}

/* More chapters than this and the list is not read text by text (api mode asks once per chapter). */
const ALL_MAX = 60;
/** Every chapter with its text, in the order of the list; a chapter that cannot be read is left out. Which
    places to visit belong to which story is worked out from each chapter's blocks and people (placesOfStory),
    which the list of chapters does not carry: the Places tab asks for this, and the read-only build (which has
    every chapter in memory) for its reading times. */
function all(): Promise<StoryDoc[]> {
  const c = cache();
  if (c.all) return c.all;
  const list = st.stories.slice(0, ALL_MAX);
  const p = Promise.all(list.map((s) => story(s.slug).then((d) => d, () => null))).then((r) => r.filter((d): d is StoryDoc => d !== null));
  c.all = p;
  return p;
}

/** The places to visit; null when this copy of the record has none, or they could not be read. */
function visit(): Promise<VisitData | null> {
  return store.visit().then((d) => d, () => null);
}

/* What the server takes of ids at once, and what the gateway takes of an address. A story that names more reads every
   place of the record, as the read-only build does. */
const NAMED_AT_ONCE = 200, NAMED_LENGTH = 4000, ID = /^[A-Za-z0-9_-]{1,80}$/;
/* the entries of these ids, or (`people`) those that concern any of these people the most; null when they cannot be had so */
function placesAsked(by: 'ids' | 'people', ids: readonly string[]): Promise<VisitEntry[] | null> {
  /* (anything else is the id of nothing) */
  const named = ids.filter((id) => ID.test(id));
  if (!named.length) return Promise.resolve([]);
  const list = named.join(','), c = cache(), path = '/api/visit?' + by + '=' + list, had = c.places.get(path);
  if (had) return had;
  if (named.length > NAMED_AT_ONCE || list.length > NAMED_LENGTH) return Promise.resolve(null);
  const p = api<{ total: number; entries: VisitEntry[] }>('GET', path + '&rev=' + (held.rev() || '')).then((r) => (r.entries.length < r.total ? null : r.entries));
  c.places.set(path, p);
  p.catch(() => { if (c.places.get(path) === p) c.places.delete(path); });
  return p;
}
/** The places to visit that belong to a story (placesOfStory). Online only those are read: the ones its cards name came
    with it, or are asked for by id (a draft); for a story that names none, the server picks them by its people. */
function placesOf(doc: StoryDoc): Promise<StoryPlace[]> {
  const whole = (): Promise<StoryPlace[]> => visit().then((d) => placesOfStory(doc, d));
  if (!st.api) return whole();
  /* (an administrator linked to nobody, at a draft: the record is closed to them) */
  if (!st.loaded) return Promise.resolve([]);
  const own = refsOf(doc).visits, came = doc.places;
  return (own.length && came ? Promise.resolve(own.flatMap((id) => came[id] || [])) : own.length ? placesAsked('ids', own) : placesAsked('people', storyPeople(doc)))
    .then((entries) => (entries ? placesOfStory(doc, { entries }) : whole()), () => []);
}

/* ---------- the places to visit a page at a time (online; services/api/src/core/lookup.ts) ---------- */

/** What "Places to visit" lays out: a page of places in the page's order, and what its headings and choices count. */
export interface PlaceListing {
  total: number;
  offset: number;
  entries: VisitEntry[];
  all: number;
  counts: { names: number; unit: number; context: number };
  regions: VisitData['regions'];
  unplaced: number;
  /** people in all the burial grounds */
  buried: number;
  sections: { key: string; places: number; grounds: number; buried: number }[];
  stories: Record<string, { slug: string; title: string }[]>;
  /** every burial ground, with the first page, while there are few enough */
  graves?: VisitData['graves'];
}

/** A page of the places to visit, in the page's order (`rel`: the kinds shown, when not all); null when the record has none to show. */
function placeListing(o: { offset: number; limit: number; rel?: string }): Promise<PlaceListing | null> {
  return api<PlaceListing>('GET', '/api/visit?order=page&limit=' + o.limit + '&offset=' + o.offset + (o.rel === undefined ? '' : '&rel=' + o.rel) + '&rev=' + (held.rev() || ''))
    .then((r) => r, (e: StoreError) => { if (e.status === 404) return null; throw e; });
}
/** The burial grounds of one section of the page, from `offset`. */
function placeGrounds(section: string, offset: number): Promise<{ total: number; graves: VisitData['graves'] }> {
  return api<{ total: number; graves: VisitData['graves'] }>('GET', '/api/visit?graves=' + encodeURIComponent(section) + '&offset=' + offset + '&rev=' + (held.rev() || ''));
}
/** A search of the places to visit: those concerning `first` (the story's people) come first. A record with none answers so. */
function findPlaces(q: string, first: readonly string[], limit: number): Promise<{ total: number; entries: VisitEntry[] }> {
  /* (what the gateway takes of an address) */
  const who = first.filter((id) => ID.test(id)).slice(0, 100).join(',');
  return api<{ total: number; entries: VisitEntry[] }>('GET', '/api/visit?cast=0&limit=' + limit + (q ? '&q=' + encodeURIComponent(q) : '') + (who ? '&first=' + who : '') + '&rev=' + (held.rev() || ''))
    .then((r) => r, (e: StoreError) => { if (e.status === 404) return { total: 0, entries: [] }; throw e; });
}
/** The places of these ids that are in the record (the cards of a text being written). */
function placesById(ids: readonly string[]): Promise<VisitEntry[]> {
  return placesAsked('ids', ids).then((e) => e || visit().then((d) => (d ? d.entries.filter((x) => ids.includes(x.id)) : [])), (e: StoreError) => { if (e.status === 404) return []; throw e; });
}

/** The source records behind some numbers: one request for each (`GET /api/sources/{n}`); the read-only build
    has every source in memory. A number the record does not have is left out. A published chapter needs
    none of this (it arrives with its sources); a draft, a journey and the change log do. */
function sources(wanted: readonly number[]): Promise<Record<number, Source>> {
  const out: Record<number, Source> = {}, need = wanted.filter((n, i) => wanted.indexOf(n) === i);
  if (!need.length) return Promise.resolve(out);
  if (st.api) return Promise.all(need.map((n) => lifeApi.source(n).then((d) => { if (d) out[n] = d.source; }, () => { /* left out */ }))).then(() => out);
  const left = new Set(need);
  const step = (offset: number): Promise<Record<number, Source>> =>
    store.sources({ limit: 500, offset }).then((r) => {
      r.sources.forEach((x) => { if (left.has(x.n)) { out[x.n] = x; left.delete(x.n); } });
      const next = offset + r.sources.length;
      return left.size && r.sources.length && next < r.total ? step(next) : out;
    }, () => out);
  return step(0);
}

/** Saves a story (api mode only): a new one, or with `slug` a new version of that one. Rejects with the API's message:
    `400 invalid_story` names the line that is wrong, `409 changed_since` says somebody else saved it meanwhile. */
function save(slug: string | null, body: StorySave): Promise<StorySaved> {
  return api<StorySaved>(slug ? 'PUT' : 'POST', '/api/stories' + (slug ? '/' + encodeURIComponent(slug) : ''), body).then((r) => { kept = null; return r; });
}
/** A story as it is now, whatever was read of it before. */
function fresh(slug: string): Promise<StoryDoc> { return api<Story>('GET', '/api/stories/' + encodeURIComponent(slug)).then((s) => toDoc(s)); }

/** What a suggestion proposes, with the new sources that wait with it, for drawing and changing its draft (`toDoc`). */
export function proposedOf(s: { proposed?: Record<string, unknown>; sources?: unknown; newSources?: unknown }): Record<string, unknown> {
  const p = s.proposed || {};
  return { ...p, newSources: s.newSources ?? p.newSources ?? s.sources };
}
/** The chapter a suggestion carries as a draft (`suggestion.proposed.story`), or null when it carries none. */
export function draftOf(s: { kind?: string; proposed?: Record<string, unknown> } | null | undefined): unknown | null {
  const story = s && s.proposed ? s.proposed.story : undefined;
  return isRecord(story) && (typeof story.markdown === 'string' || Array.isArray(story.body)) ? story : null;
}

export const storiesApi = { story, fresh, all, visit, placesOf, placeListing, placeGrounds, findPlaces, placesById, sources, save };
