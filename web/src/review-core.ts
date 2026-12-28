/* The review of what waits on a page, without a page: the shapes the API answers with, how the pieces are grouped
   and ordered, what the foot of the dialog says and offers, and what is sent. The dialog itself is review.ts. */
import { changeRows } from './profile-core.ts';
import { parseStory, storyRefs } from './story-md.ts';
import type { PersonBrief, ProfileChangeItem } from './profile-core.ts';

/** Changes sent together, or (`id: null`) what waits on its own about one page. */
export interface ReviewSet {
  id: string | null;
  /** what `GET /api/review/sets/{ref}` takes */
  ref: string;
  summary: string;
  via: 'web' | 'mcp';
  author: { name: string; person: PersonBrief | null };
  target: { kind: 'person' | 'new-person' | 'journey' | 'story' | 'other'; id: string | null; name: string | null; url: string | null };
  created: string;
  counts: { waiting: number; applied: number; declined: number; withdrawn: number };
}
/** A piece that is not a change to a page: a journey, a record, a story, words sent from a form. */
export interface OtherItem {
  id: string;
  kind: string;
  summary: string;
  details: string;
  before: null;
  after: Record<string, unknown> | null;
  sources: { title?: string; url?: string; citation?: string; quote?: string }[];
  created: string;
  by: { name: string; person: PersonBrief | null; mine: boolean };
  state: ProfileChangeItem['state'];
  removal: boolean;
  setId: string | null;
  via: 'web' | 'mcp';
  note?: string;
}
export type PageItem = ProfileChangeItem & { kind: 'profile' };
export type ReviewItem = PageItem | OtherItem;
export const isPageItem = (i: ReviewItem): i is PageItem => i.kind === 'profile';

/** One block of the dialog: what one person sent, together or on its own. */
export interface ReviewGroup {
  key: string;
  /** in the sender's words; '' for changes sent one by one */
  summary: string;
  from: string;
  mine: boolean;
  assistant: boolean;
  created: string;
  /** for a block that was sent for another page than the one being reviewed: that page's name */
  otherPage?: string;
  items: ReviewItem[];
}

const waits = (i: ReviewItem): boolean => i.state === 'waiting';
const senderOf = (i: ReviewItem): string => (i.by.person ? i.by.person.name : i.by.name) || 'A member of the family';

/** The blocks of what an answer holds: a set is one; what was sent on its own is one for each sender (and apart when an assistant sent it). Only what still waits. */
export function groupsOf(answers: readonly { set: ReviewSet | null; items: readonly ReviewItem[]; otherPage?: string }[]): ReviewGroup[] {
  const out: ReviewGroup[] = [], seen = new Set<string>();
  for (const { set, items, otherPage } of answers) {
    for (const i of items) {
      if (!waits(i) || seen.has(i.id)) continue;
      seen.add(i.id);
      const assistant = i.via === 'mcp', key = set && set.id ? set.id : 'by:' + senderOf(i) + (assistant ? ':ai' : '');
      let g = out.find((x) => x.key === key);
      if (!g) {
        g = { key, summary: set && set.id ? set.summary : '', from: senderOf(i), mine: i.by.mine, assistant: set && set.id ? set.via === 'mcp' : assistant, created: set && set.id ? set.created : i.created, ...(otherPage ? { otherPage } : {}), items: [] };
        out.push(g);
      }
      if (!g.summary && i.created > g.created) g.created = i.created;
      g.items.push(i);
    }
  }
  return out;
}

/** How many pieces wait on a person's page: all that was sent for it, and links sent for another page that touch it. */
export function waitingOnPage(sets: readonly ReviewSet[], personId: string, review: readonly ProfileChangeItem[]): number {
  const here = sets.filter((s) => s.target.kind === 'person' && s.target.id === personId), ids = new Set(here.map((s) => s.id));
  return here.reduce((n, s) => n + s.counts.waiting, 0) + review.filter((x) => !!x.setId && !ids.has(x.setId)).length;
}

/* ---------- the parts of the page, top to bottom ---------- */
type Part = 'new' | 'name' | 'dates' | 'about' | 'story' | 'record' | 'life' | 'family' | 'pictures' | 'records' | 'journeys' | 'stories' | 'other';
const PARTS: readonly (readonly [Part, string])[] = [
  ['new', 'Someone new'], ['name', 'Name and picture'], ['dates', 'Dates and places'], ['about', 'In their own words'], ['story', 'Life story'], ['record', 'The record'],
  ['life', 'A life over time'], ['family', 'Family'], ['pictures', 'Pictures'], ['records', 'Records'], ['journeys', 'Journeys'], ['stories', 'Stories'], ['other', 'Other suggestions'],
];
const FIELD: Record<string, Part> = { born: 'dates', died: 'dates', living: 'dates', buried: 'dates', about: 'about', narrative: 'story', summary: 'story', evidence: 'record', wall: 'record', changes: 'record', status: 'record', group: 'record' };
const KEY: Record<string, Part> = { person: 'new', portrait: 'name', name: 'name', paragraph: 'story', life: 'life', journey: 'life', service: 'life', battle: 'life', picture: 'pictures', connection: 'family' };
const KIND: Record<string, Part> = { fact: 'records', journey: 'journeys', photo: 'pictures', tag: 'pictures', story: 'stories', 'story-pitch': 'stories', 'new-person': 'new' };
function partOf(i: ReviewItem): Part {
  if (!isPageItem(i)) return KIND[i.kind] || 'other';
  const [word, what] = (i.key || '').split(':');
  return word === 'field' ? FIELD[what] || 'name' : KEY[word] || 'other';
}
/** The pieces under the page's own headings, in the page's order (within a heading: as the server ordered them). */
export function sectionsOf(items: readonly ReviewItem[]): { title: string; items: ReviewItem[] }[] {
  return PARTS.map(([id, title]) => ({ title, items: items.filter((i) => partOf(i) === id) })).filter((s) => s.items.length);
}
/** What a piece is, in a word or two ("Date of birth", "Home", "Child"). */
export function pieceTitle(i: ReviewItem): string {
  if (!isPageItem(i)) return i.summary;
  const word = (i.key || '').split(':')[0], rows = changeRows(i);
  if (word === 'person') return 'Someone new';
  if (i.key === 'field:narrative') return 'The life story';
  if (rows.length === 1) return rows[0].label;
  const many: Record<string, string> = { journey: 'Journey', picture: 'Picture', service: 'Military service', battle: 'Battle' };
  return many[word] || (rows.length ? rows[0].label : i.summary);
}

/* ---------- what is chosen, and the foot of the dialog ---------- */
export type Choice = 'keep' | 'drop' | null;
/** What became of a piece once it was sent; `left`: it stays waiting, by choice; `moved`: the page has changed since. */
export type Fate = 'kept' | 'agreed' | 'dropped' | 'gone' | 'left' | 'moved' | null;
/** A piece being reviewed. */
export interface Piece {
  item: ReviewItem;
  choice: Choice;
  fate: Fate;
  note: string;
  /** for someone new whose name is in the tree already: `new`, or the id of the person they are */
  who?: string;
}
export const namesakesOf = (i: ReviewItem): NonNullable<ProfileChangeItem['candidates']> => (isPageItem(i) && i.candidates ? i.candidates.slice(0, 5) : []);
/** Wants a look of its own, so it is never kept with the others: a death report, or someone who may be in the tree already. */
export const needsOwnAnswer = (i: ReviewItem): boolean => (isPageItem(i) && !!i.deathReport) || namesakesOf(i).length > 0;

export type FootAction = 'keep-all' | 'drop-all' | 'save' | 'save-keep' | 'save-drop' | 'save-later' | 'close';
export interface Foot { line: string; buttons: { act: FootAction; label: string }[] }

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const other = (n: number): string => (n === 1 ? 'the other one' : 'the other ' + n);

/** What the foot says and offers. `admin`: keeps and does not keep; a member agrees and turns down. */
export function footOf(pieces: readonly Piece[], admin: boolean): Foot {
  const open = pieces.filter((p) => !p.fate), n = (f: (p: Piece) => boolean): number => pieces.filter(f).length;
  const keep = open.filter((p) => p.choice === 'keep').length, drop = open.filter((p) => p.choice === 'drop').length;
  const rest = open.filter((p) => !p.choice), own = rest.filter((p) => needsOwnAnswer(p.item)).length, many = rest.length - own, all = rest.length;
  const kept = n((p) => p.fate === 'kept' || p.fate === 'agreed'), dropped = n((p) => p.fate === 'dropped'), moved = n((p) => p.fate === 'moved'), left = n((p) => p.fate === 'left');
  const begun = pieces.some((p) => p.fate);
  if (keep || drop) {
    const parts = [keep ? (admin ? 'keep ' : 'agree to ') + keep : '', drop ? (admin ? 'don’t keep ' : 'turn down ') + drop : '', all ? all + ' not looked at yet' : ''].filter(Boolean);
    const line = cap(parts.join(', ')) + (own ? (own === 1 ? ' (1 needs its own answer)' : ' (' + own + ' need their own answer)') : '') + '.';
    if (!all) return { line, buttons: [{ act: 'save', label: 'Save' }] };
    const buttons: Foot['buttons'] = [];
    if (many) buttons.push({ act: 'save-keep', label: admin ? 'Save and keep ' + other(many) : 'Save and agree to ' + other(many) });
    buttons.push({ act: 'save-drop', label: admin ? 'Save and don’t keep ' + other(all) : 'Save and turn down ' + other(all) });
    buttons.push({ act: 'save-later', label: 'Save these, leave the rest for later' });
    return { line, buttons };
  }
  const saved = savedWords(kept, dropped, admin);
  const still = all + left ? (saved ? ' ' : '') + (all + left) + ' still waiting.' : '';
  const see = moved ? (saved || still ? ' ' : '') + (moved === 1 ? 'One has changed since: say above what to do with it.' : moved + ' have changed since: say above what to do with them.') : '';
  const alone = own ? (own === all ? (all === 1 ? ' It needs its own answer, above.' : ' Each needs its own answer, above.') : own === 1 ? ' One needs its own answer, above.' : ' ' + own + ' need their own answer, above.') : '';
  const line = begun ? (saved + still + see + (all ? alone : '')).trim() : (all === 1 ? '1 change to look at.' : all + ' changes to look at.') + alone;
  const buttons: Foot['buttons'] = [];
  if (many) buttons.push({ act: 'keep-all', label: all === 1 && !begun ? (admin ? 'Keep it' : 'Agree') : (admin ? 'Keep ' : 'Agree to ') + (begun || own ? other(many) : 'all ' + many) });
  if (many) buttons.push({ act: 'drop-all', label: all === 1 && !begun ? (admin ? 'Don’t keep it' : 'Not right') : begun ? (admin ? 'Don’t keep ' : 'Turn down ') + other(all) : admin ? 'Don’t keep any' : 'Turn them all down' });
  if (begun || !buttons.length) buttons.push({ act: 'close', label: 'Close' });
  return { line, buttons };
}
/** "Saved: 3 kept, 1 not kept." ('' when nothing was decided). */
export function savedWords(kept: number, dropped: number, admin: boolean): string {
  const parts = [kept ? kept + (admin ? ' kept' : ' agreed') : '', dropped ? dropped + (admin ? ' not kept' : ' turned down') : ''].filter(Boolean);
  return parts.length ? 'Saved: ' + parts.join(', ') + '.' : '';
}

/* ---------- what is sent ---------- */
export interface Decision { id: string; decision: 'keep' | 'decline'; note?: string; acceptCurrent?: true; allowDuplicate?: true; existingPersonId?: string }
/** Someone new who is on no page yet cannot be turned into a link: when they are in the tree already, they are not added. */
export const standsAlone = (i: ReviewItem): boolean => isPageItem(i) && (i.key || '').indexOf('person:') === 0;
export function decisionOf(p: Piece): Decision {
  const note = p.note.trim();
  if (p.choice === 'drop') return { id: p.item.id, decision: 'decline', ...(note ? { note } : {}) };
  const same = p.who && p.who !== 'new' ? p.who : '';
  return { id: p.item.id, decision: 'keep', ...(same ? { existingPersonId: same } : p.who === 'new' ? { allowDuplicate: true as const } : {}) };
}
/** Every decision one press of the foot makes, by name: only what was on screen is ever decided. The rest leaves out
    what needs its own answer when it is kept. */
export function decisionsOf(pieces: readonly Piece[], act: FootAction, note = ''): Decision[] {
  const open = pieces.filter((p) => !p.fate), restNote = note.trim();
  const rest = open.filter((p) => !p.choice);
  const chosen = open.filter((p) => p.choice).map(decisionOf);
  if (act === 'keep-all' || act === 'save-keep') return chosen.concat(rest.filter((p) => !needsOwnAnswer(p.item)).map((p) => ({ id: p.item.id, decision: 'keep' })));
  if (act === 'drop-all' || act === 'save-drop') return chosen.concat(rest.map((p) => ({ id: p.item.id, decision: 'decline', ...(restNote ? { note: restNote } : {}) })));
  return act === 'save' || act === 'save-later' ? chosen : [];
}

/* ---------- the queue's rows ---------- */
/** What a row of the queue is: whose page, or what was sent. */
export function setTitle(s: ReviewSet): string {
  const name = s.target.name || '';
  if (s.target.kind === 'person') return name ? name + '’s page' : 'A page';
  if (s.target.kind === 'new-person') return 'Someone new' + (name ? ': ' + name : '');
  if (s.target.kind === 'journey') return (s.target.url ? 'Journey' : 'A new journey') + (name ? ': ' + name : '');
  if (s.target.kind === 'story') return (s.target.url ? 'Story' : 'A new story') + (name ? ': ' + name : '');
  return s.summary || 'A suggestion';
}

/* ---------- whom a review, or a queue of suggestions, names ---------- */
const record = (x: unknown): Record<string, unknown> => (typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const listOf = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

/** Everyone these pieces of a review (or suggestions of the queue) name by id, each once, as their cards draw them:
    whom each is about, and whom a change names inside it. The page asks for them (`needNames`) before it draws.
    A story as it was drafted is not read here (`hasStoryDraft`): the story pages' code draws it. */
export function peopleNamed(list: readonly object[]): string[] {
  const out = new Set<string>(), add = (id: unknown): void => { if (typeof id === 'string' && id) out.add(id); };
  const links = (side: unknown): void => { const t = record(side).narrative; if (typeof t === 'string') storyRefs(parseStory(t)).people.forEach(add); };
  const look = (x: Record<string, unknown>): void => {
    add(x.personId);
    add(x.wallId);
    /* a change to a life story: the links of both sides, and whoever a new picture is said to show */
    const story = record(x.lifeStory);
    links(x.before); links(x.after);
    listOf(story.blocks).forEach((b) => { links({ narrative: record(b).before }); links({ narrative: record(b).after }); });
    Object.keys(record(record(story.refs).people)).forEach(add);
    listOf(story.newPictures).forEach((p) => { listOf(record(p).people).forEach(add); });
    /* a journey's travellers and whom a fact is about, as proposed and as the record has it now (a piece of a review
       carries what is proposed as `after`) */
    const proposed = record(x.proposed ?? x.after);
    for (const d of [proposed.journey, proposed.fact, x.replaces].map(record)) {
      listOf(d.people).forEach((p) => { add(record(p).id); });
      add(d.person);
      add(d.subject);
    }
    /* who an idea for a story is about */
    listOf(record(proposed.pitch).people).forEach(add);
    if (x.profile) look(record(x.profile));
  };
  list.forEach((x) => { look(record(x)); });
  return [...out];
}
/** One of these carries a story as it was drafted, which the story pages' code draws from the whole record. */
export function hasStoryDraft(list: readonly object[]): boolean {
  return list.some((x) => {
    const story = record(record(record(x).proposed ?? record(x).after).story);
    return typeof story.markdown === 'string' || Array.isArray(story.body);
  });
}
