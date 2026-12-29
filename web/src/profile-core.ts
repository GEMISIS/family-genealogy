/* "Edit profile", the part without the page: the shapes the API reads and answers with (services/api/src/core/
   profile-changes.ts, docs/spec.md "Edit profile"), what a form changed against what the page showed (`was`), a
   change said in words, which section of the page a change belongs to, and the checks of "How do you know?".

   Nothing here may touch `window` or `document`: profile-core.test.ts reads it under node. profile-api.ts makes
   the calls; profile-edit.ts and sourcefield.ts draw the page. */
import { lifeChangeRows, lifeChangeWords } from './profile-life-core.ts';
/* the server's own reading and putting together of names: pure, with no imports of its own */
import { birthMiddleOf, composeName, holdsWords, nameAtBirth, parseName, sameName, wordsBefore } from '../../services/api/src/core/name-parts.ts';
import { LONG_LINK, SOURCE_LIMITS } from './story-sources.ts';
import type { Cited, SourceHow } from './source-check.ts';
import type { LightPerson, Media, Source, VisitEntry } from './types.ts';

/* ---------- the shapes ---------- */

/** A person as a page names them. */
export interface PersonBrief {
  id: string;
  name: string;
  years?: string;
  sex?: string;
  living?: boolean;
  photo?: string;
}

/** How the sender knows. Phase 2 adds scans and pictures. */
export type SourceRef =
  | { kind: 'link'; url: string; title: string; quote?: string }
  | { kind: 'citation'; title: string; citation: string; quote?: string; sourceKind?: string }
  | { kind: 'existing'; n: number; note?: string }
  | { kind: 'self'; note?: string };
export type SourceChoice = SourceRef['kind'];

export interface DatePlace {
  d?: string | null;
  p?: string | null;
  cc?: string;
  rg?: string;
}

export const NAME_KINDS = ['married', 'nickname', 'spelling', 'birth', 'alias'] as const;
export type NameKind = (typeof NAME_KINDS)[number];
/** The kinds of name a member adds, in the words of the page (the server's `PROFILE_NAME_KINDS`). */
export const NAME_KIND_WORDS: Record<string, string> = { married: 'Married name', nickname: 'Nickname', spelling: 'Another spelling', birth: 'Name at birth', alias: 'Also known as', title: 'Title' };

/** The kinds of life event a page offers (the server's `LIFE_EVENT_KINDS`), in its words. */
export const EVENT_KINDS: readonly (readonly [string, string])[] = [
  ['education', 'School, college or training'], ['work', 'Work'], ['military', 'Military service'], ['religious', 'Religious: a baptism, a confirmation…'],
  ['migration', 'A move'], ['legal', 'Legal: a change of name, citizenship…'], ['property', 'A house or land'], ['membership', 'A club, society or union'],
  ['office', 'A post or office held'], ['election', 'An election'], ['honour', 'An honour or award'], ['other', 'Something else'],
];
const EVENT_WORD: Record<string, string> = { education: 'School or training', work: 'Work', military: 'Military service', religious: 'Religious', migration: 'A move', legal: 'Legal', property: 'House or land', membership: 'Club or society', office: 'Post held', election: 'Election', honour: 'Honour', other: 'Event', birth: 'Birth', baptism: 'Baptism', marriage: 'Marriage', residence: 'Home', census: 'Census' };
export function eventWord(kind: string): string { return EVENT_WORD[kind] || (kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : 'Event'); }
export function isEventKind(kind: string): boolean { return EVENT_KINDS.some((k) => k[0] === kind); }

export interface LifeItemIn {
  type: 'home' | 'event' | 'work';
  kind?: string;
  title?: string;
  date?: string;
  end?: string;
  fromYear?: number;
  toYear?: number;
  place?: string | { name: string; cc?: string; rg?: string };
  text?: string;
  organization?: string;
}

export type ProfileOp =
  | { op: 'fields'; fields: FieldsIn; was: Record<string, unknown> }
  | { op: 'name-add'; name: { kind: NameKind; full: string; fromYear?: number } }
  | { op: 'name-remove'; id: string; reason: string }
  | { op: 'life-add'; item: LifeItemIn }
  | { op: 'life-edit'; id: string; item: LifeItemIn; was?: Record<string, unknown> }
  | { op: 'life-remove'; id: string; reason: string }
  | { op: 'portrait'; mediaId: string }
  | { op: 'paragraph-add'; text: string; index?: number }
  | { op: 'paragraph-edit'; index: number; text: string; was: string }
  | { op: 'paragraph-remove'; index: number; reason: string; was: string }
  | ({ op: 'connection-add'; relation: AddRelation; other: { personId: string } | { newPerson: NewPersonIn }; coParentId?: string; sharedParentIds?: string[]; allowUnusual?: true; allowDuplicate?: true } & LinkDetails)
  | ({ op: 'connection-edit'; relation: Relation; otherId: string; was: Record<string, unknown>; allowUnusual?: true } & LinkDetails)
  | { op: 'connection-remove'; relation: Relation; otherId: string; reason: string };

/* ---------- family connections ---------- */
export type Relation = 'parent' | 'partner' | 'child';
/** What may be added: a direct link, or a brother or sister (kept as links to the parents they share). */
export type AddRelation = Relation | 'sibling';
/** A link's kind, its start and end (a partner's only; `end: null` clears it). */
export interface LinkDetails { kind?: string; start?: { d?: string | null; p?: string | null; cc?: string; rg?: string }; end?: { d?: string | null; reason?: string | null; p?: string | null } | null }
/** Someone not in the tree yet, as the API takes it (personfield.ts NewPersonProposal, without `relative`). */
export interface NewPersonIn { name: string; given?: string; middle?: string; surname?: string; suffix?: string; nickname?: string; birthSurname?: string; birthMiddle?: string; born?: string; died?: string; sex?: 'M' | 'F' | 'U'; living?: true; note?: string }
/** One link of the page's person, as `GET …/profile` lists them (`connections`). */
export interface ConnectionFact {
  key: string;
  relation: Relation;
  person: PersonBrief | null;
  kind: string;
  /** "mother", "adoptive father", "wife", "son" */
  role: string;
  grade?: string;
  start: { d: string | null; p: string | null } | null;
  end: { d: string | null; reason: string | null; p?: string | null } | null;
  value: Record<string, unknown>;
  editable: boolean;
  removable: boolean;
  onChange: OnChange;
  alsoAdmin?: true;
  onRemove: OnChange;
  sources: number[];
  origin: string;
  waiting: string[];
}
export interface ConnectionRule { canAdd: boolean; onChange: OnChange; onNewPerson: OnChange; alsoAdmin?: true }
export const PARENT_KINDS: readonly (readonly [string, string])[] = [['birth', 'Birth parent'], ['adoptive', 'Adoptive parent'], ['step', 'Step-parent'], ['foster', 'Foster parent']];
export const CHILD_KINDS: readonly (readonly [string, string])[] = [['birth', 'Birth child'], ['adoptive', 'Adopted child'], ['step', 'Stepchild'], ['foster', 'Foster child']];
export const PARTNER_KINDS: readonly (readonly [string, string])[] = [['marriage', 'Married'], ['partnership', 'Partners, not married']];
/** How a marriage or partnership ended ("Did it end?" asks first whether it did). */
export const END_REASONS: readonly (readonly [string, string])[] = [['divorce', 'Divorce'], ['separation', 'Separation'], ['annulment', 'Annulment'], ['death', 'A death'], ['other', 'Something else']];
const REL_NOUN: Record<AddRelation, string> = { parent: 'a parent', partner: 'a partner', child: 'a child', sibling: 'a brother or sister' };
/** "Add a parent", "Add a partner", "Add a child", "Add a step-parent" (`kind`), "Add a brother or sister". */
export function addWords(r: AddRelation, kind?: string): string { return 'Add ' + (r === 'parent' && kind === 'step' ? 'a step-parent' : REL_NOUN[r]); }
/** The kinds a link may be, for the form. */
export function kindsOf(r: Relation): readonly (readonly [string, string])[] { return r === 'partner' ? PARTNER_KINDS : r === 'parent' ? PARENT_KINDS : CHILD_KINDS; }
/** The kind in words, lower case ("birth parent", "married"). */
export function kindWord(r: Relation, kind: string): string { const k = kindsOf(r).find((x) => x[0] === kind); return k ? k[1].toLowerCase() : kind; }
/** Parent and child ages for "Greta would have been 11 when Tess was born. Is that right?" (null: the years are not known). */
export function unusualWords(parentName: string, childName: string, parentBorn: unknown, childBorn: unknown): string {
  const y = (v: unknown): number | null => { const m = /\b(\d{4})\b/.exec(String(v == null ? '' : v)); return m ? Number(m[1]) : null; };
  const a = y(parentBorn), b = y(childBorn);
  if (a === null || b === null) return 'The dates of birth look unusual for a parent and a child. Is the link right?';
  const age = b - a;
  return age <= 0 ? parentName + ' was born ' + (age === 0 ? 'the same year as' : -age + ' years after') + ' ' + childName + '. Is that right?' : parentName + ' would have been ' + age + ' when ' + childName + ' was born. Is that right?';
}

/** What saving or removing a link does, in the dialog's line. `add`: who is being added (null: a link already there). */
export interface LinkWhat { admin: boolean; /** a member whose changes apply at once (`can.direct`) */ direct?: boolean; own: boolean; remove: boolean; add: 'person' | 'new' | null; onChange: OnChange; alsoAdmin?: boolean; first: string; other: string }
export function linkWhat(o: LinkWhat): string {
  if (o.admin || o.direct && o.onChange === 'at-once') return 'Shows straight away. It is kept in the change log.';
  if (o.remove) return (o.own ? '' : 'This is a suggestion. ') + 'An administrator checks every removal. The link stays until then.';
  if (o.add === 'new') return 'An administrator checks someone new before they show.';
  if (o.onChange === 'at-once') return 'Shows straight away.';
  if (o.onChange === 'admin') return 'An administrator checks this before it shows.';
  /* a link not made yet: who answers for the other person (themself, a parent, nobody) is not known here */
  if (o.add === 'person') return (o.own ? o.other + ', or whoever answers for them, is' : o.first + ' and ' + o.other + ', or whoever answers for them, are') + ' asked to agree. An administrator answers if nobody can.';
  const who = o.own ? (o.onChange === 'parent' ? 'a parent of ' + o.other : o.other) : o.first + ' and ' + o.other;
  return 'It shows once ' + who + (o.own ? ' agrees' : ' agree') + (o.alsoAdmin ? ' and an administrator has checked it.' : '. An administrator answers if nobody can for them.');
}
/* ---------- partners in the order they are listed, and how a link that is over is said ---------- */
type UnionIn = { id: string; kind: string; start: { year: number | null } | null; end: { reason: string | null; year: number | null; by: string; who?: string } | null };
const ENDED_WORD: Record<string, string> = { divorce: 'divorced', separation: 'separated', annulment: 'annulled', other: 'ended' };
const yearOf = (d: unknown): number | null => { const m = /\b(\d{4})\b/.exec(String(d == null ? '' : d)); return m ? Number(m[1]) : null; };
/** The partners of `pageId`'s person: those of now first, then former ones by date. `label` is '' for one of now, else
    "Former wife · divorced 1984", "Late husband · died 2001", "Former partner". Where a death ended it, "late" is
    said of the one who died and never of the survivor (as the server words the role). `of`: sex, death and whether
    living, as the people index has them. */
export function partnerLines(pageId: string, ids: readonly string[], unions: readonly UnionIn[] | undefined, of: (id: string) => { sex?: string; died?: { d?: string } | null; living?: unknown } | undefined): { id: string; label: string }[] {
  const lines = ids.map((id) => {
    const x = (unions || []).find((y) => y.id === id), end = x ? x.end : null, p = of(id);
    const at = (x && x.start && x.start.year) ?? (end && end.year) ?? 9999;
    if (!x || !end) return { id, label: '', at };
    const word = x.kind === 'partnership' ? 'partner' : p && p.sex === 'F' ? 'wife' : p && p.sex === 'M' ? 'husband' : 'spouse';
    if (end.by === 'death' || end.reason === 'death') {
      /* the partner outlived the page's person: from here they are the wife or husband still */
      if (p && (p.living || (!p.died && !!of(pageId)?.died))) return { id, label: '', at };
      const died = (p && p.died && yearOf(p.died.d)) || end.year;
      return { id, label: 'Late ' + word + (died ? ' · died ' + died : ''), at };
    }
    return { id, label: 'Former ' + word + ' · ' + (ENDED_WORD[end.reason || 'other'] || 'ended') + (end.year ? ' ' + end.year : ''), at };
  });
  return lines.sort((a, b) => Number(!!a.label) - Number(!!b.label) || a.at - b.at).map((l) => ({ id: l.id, label: l.label }));
}
/** The heading over them in the Family panel. */
export function partnersHeading(unions: readonly { kind: string }[] | undefined, n: number): string {
  const loose = (unions || []).filter((x) => x.kind === 'partnership').length;
  if (loose && loose === n) return n > 1 ? 'Partners' : 'Partner';
  return loose ? 'Spouses and partners' : n > 1 ? 'Spouses' : 'Spouse';
}
/** What the record's "Married" row adds after when and where, for an end entered on the link ("divorced 1984", as
    the server words it). A death is its own fact, and words that say the end already are left alone. */
export function endedAfter(written: string, reason: string, date: string): string {
  if ((!reason && !date) || reason === 'death' || /divorc|annul|separat|ended/i.test(written)) return '';
  return [ENDED_WORD[reason || 'other'] || 'ended', date].filter(Boolean).join(' ');
}

/** A second marriage while one is open (`409 already_married`): asked in plain words. */
export function marriedAlreadyWords(name: string, partners: readonly string[]): string {
  return name + ' is recorded as married to ' + namesAnd(partners.filter(Boolean)) + ', with no end. Add this marriage anyway?';
}

/** A third birth parent, refused: whose, and the kinds to choose instead. */
export function twoParentsWords(relation: Relation, childName: string): string {
  return childName + ' already has two birth parents on record. Choose another kind: ' + (relation === 'child' ? 'adopted child, stepchild or foster child.' : 'adoptive, step or foster parent.');
}
/** The chip on a relative's card while a change of the link waits. `me`: the reader's own entry. */
export function linkWaitWords(c: { needs?: Needs; waitingOn: PersonBrief[] }, me?: string | null): string {
  if (me && c.needs !== 'admin' && c.waitingOn.some((p) => p.id === me)) return 'Waiting for your answer';
  return waitingFor({ needs: c.needs, waitingOn: c.waitingOn });
}
/** A marriage's date and place as the page says them. The research words both together (`written`); that wording is
    kept while the link's date is still the one it gives, and gives way once the date or place was entered on its own. */
export function marriedWhen(written: string, startDate: string, startPlace: string): string {
  if (startPlace) return [startDate, startPlace].filter(Boolean).join(', ');
  const lead = written.split(/[,(;]/)[0].trim(), year = /\b\d{4}\b/.test(lead);
  if ((year ? lead : '') === startDate) return written || startDate;
  /* the date was changed: the place the record words after the old date still holds */
  const rest = written.slice(written.split(/[,(;]/)[0].length);
  return [startDate, year ? (rest.charAt(0) === ',' ? rest.slice(1).trim() : '') : written].filter(Boolean).join(', ');
}

export interface FieldsIn {
  name?: string;
  /** the name's parts, never sent with `name` (null empties) */
  given?: string | null;
  middle?: string | null;
  surname?: string | null;
  suffix?: string | null;
  nickname?: string | null;
  sex?: Sex;
  birthSurname?: string | null;
  /** the middle names at birth: no part of the name in use now */
  birthMiddle?: string | null;
  about?: string | null;
  born?: DatePlace;
  died?: DatePlace;
  buried?: { p?: string | null; u?: string | null; cc?: string; rg?: string };
  living?: boolean;
  /** the research's texts (plain, at most 6,000 characters; null empties) */
  summary?: string | null;
  /** the life story as one markdown document (story-md.ts; null empties) */
  narrative?: string | null;
  evidence?: string | null;
  wall?: string | null;
  changes?: string | null;
  /** an administrator's: the grade, and the branch */
  status?: string;
  group?: string | null;
}
/** The research's texts a page shows, by their field. */
export const TEXT_FIELDS = ['summary', 'evidence', 'wall', 'changes'] as const;
export type TextField = (typeof TEXT_FIELDS)[number];
export const TEXT_WORDS: Record<TextField, string> = { summary: 'summary', evidence: 'evidence', wall: 'where the paper runs out', changes: 'research note' };
export const TEXT_MAX = 6000;
/** The grades of the record, in the words the page uses. */
export const GRADES: readonly (readonly [string, string])[] = [['confirmed', 'Confirmed'], ['probable', 'Probable'], ['lead', 'Lead only'], ['unknown', 'Name not yet found'], ['rejected', 'Rejected']];
export type Sex = 'M' | 'F' | 'U';

/** A new source that comes with a life story: its marks in the text have `ref` as their key (story-sources.ts `DraftSource`). */
export interface TextSource { ref: string; title: string; url?: string; citation?: string }
export interface ProfileChange {
  op: ProfileOp;
  sources?: (SourceRef | TextSource)[];
  /** what is known of the new pictures a life story places ("upload:<id>" in its text; stories-api.ts `NewPicture`) */
  pictures?: { uploadId: string; caption?: string; date?: string; place?: string | { name: string; cc: string; rg?: string }; people?: string[] }[];
  note?: string;
}

export interface Field<T> {
  value: T;
  sources: number[];
  hidden?: true;
  setOnSite?: string;
  editable: boolean;
  /** What happens to a change of this field: it shows at once, or who answers first (absent on older answers). */
  onChange?: OnChange;
  key?: string;
  removable?: boolean;
  origin?: 'research' | 'site' | 'own';
  /** ids of the waiting changes about it (in `pending`) */
  waiting?: string[];
  /** an administrator decides as well */
  alsoAdmin?: true;
  /** died, living: a change is a death report for this caller (to the administrators only) */
  report?: true;
  attribution?: Attribution;
}
export type OnChange = 'at-once' | 'admin' | 'subject' | 'parent';
/** Someone who proposed, agreed to or decided a change. */
export interface Who { person: PersonBrief | null; name: string; accountId?: string }
/** The latest change made on the site that applied to a fact. */
export interface Attribution { proposedBy: Who; decidedBy: Who | null; decidedRole?: string; when?: string; changeId?: string }
/** "Suggested by Clara Linden, kept by Owen Rowan on 25 Dec 2026", "Changed by Clara Linden on …". */
export function attributionWords(a: Attribution | null | undefined, day: (iso: string) => string): string {
  if (!a || !a.proposedBy) return '';
  const p = a.proposedBy.name || 'someone', d = a.decidedBy ? a.decidedBy.name : '', when = a.when ? ' on ' + day(a.when) : '';
  if (!d || d === p) return (a.decidedRole === 'admin' ? 'Changed by an administrator, ' + p : 'Changed by ' + p) + when + '.';
  return 'Suggested by ' + p + ', ' + (a.decidedRole === 'admin' ? 'kept by ' + d : 'agreed by ' + d) + when + '.';
}
/** One fact of the page, as `GET …/profile` lists them all (`facts`). */
export interface FactView {
  key: string;
  label: string;
  op: string;
  value: unknown;
  editable: boolean;
  removable: boolean;
  onChange: OnChange;
  alsoAdmin?: true;
  sources: number[];
  origin: string;
  waiting: string[];
  hidden?: true;
  attribution?: Attribution;
}
export interface ParagraphView { key: string; index: number; text: string; sources: number[]; editable: boolean; removable: boolean; onChange: OnChange; alsoAdmin?: true; origin: string; waiting: string[] }
export interface ListRule { canAdd: boolean; onChange: OnChange; alsoAdmin?: true }

export interface NameRow {
  id: string;
  kind: string;
  full: string;
  fromYear: number | null;
  sources: number[];
  origin: string;
  editable: boolean;
  onChange?: OnChange;
  key?: string;
  removable?: boolean;
  waiting?: string[];
}

export interface PictureRow {
  mediaId: string;
  caption: string;
  /** "p/<file>.jpg", as the record names files (pictureUrl turns it into an address) */
  photo: string | null;
  /** the address the API serves it at */
  url?: string;
  chosen: boolean;
  canBePortrait: boolean;
}

export interface LifeItem {
  id: string;
  type: 'home' | 'event' | 'work';
  kind: string;
  title: string;
  date: string;
  end: string;
  fromYear: number | null;
  toYear: number | null;
  place: string;
  text: string;
  organization: string;
  sources: number[];
  origin: 'research' | 'self' | 'site';
  editable: boolean;
  pending?: true;
  onChange?: OnChange;
  key?: string;
  removable?: boolean;
  waiting?: string[];
}

export interface ChangeView {
  id: string;
  summary: string;
  op: ProfileOp;
  sources: SourceRef[];
  created: string;
  by: { name: string; mine: boolean };
  state: 'waiting' | 'applied' | 'declined' | 'withdrawn';
  waitingOn: PersonBrief[];
  note?: string;
  decidedRole?: string;
  decidedAt?: string;
  canWithdraw: boolean;
  /** While it waits: who answers now (an administrator once the person has agreed to a critical change). */
  needs?: Needs;
  /** The person (or a parent) has agreed; it waits for an administrator as well. */
  agreed?: true;
}

/** Who answers a change to someone else's page: the person, a parent of an account-less child, or an administrator. */
export type Needs = 'subject' | 'parent' | 'admin';

/** A change to a page as the person's inbox, the administrators' queue and My suggestions show it. */
export interface ProfileChangeItem {
  id: string;
  personId: string;
  person: PersonBrief | null;
  summary: string;
  /** the part of the page as it is now (null: the change adds something), and as the change would leave it (null: it removes it) */
  before: unknown;
  after: unknown;
  sources: SourceRef[];
  sourceLines: ({ title: string; url?: string; citation?: string; quote?: string; ref?: string } & SourceHow)[];
  /** sent through an assistant: what its sources can carry, and what it replaces that rests on one */
  cited?: Cited;
  /** the sender’s reason for a removal (served only to those concerned with the change) */
  reason?: string;
  created: string;
  by: { name: string; person: PersonBrief | null; mine: boolean };
  state: 'waiting' | 'applied' | 'declined' | 'withdrawn';
  needs: Needs;
  expected: PersonBrief[];
  agreed: { person: PersonBrief | null; role: 'subject' | 'parent'; at: string | null }[];
  critical: boolean;
  unverified: boolean;
  /** a member saying that someone marked living has died: it goes to the administrators only */
  deathReport?: true;
  /** a family connection */
  link?: true;
  /** who proposed, who agreed (each side), who decided, and what became of it, in words */
  proposedBy?: Who;
  agreedBy?: (Who & { role: 'subject' | 'parent'; side: PersonBrief | null; at: string | null })[];
  decidedBy?: Who | null;
  outcome?: string;
  when?: string;
  /** the fact it is about (`keys`: all of them); something new: where it would appear */
  key?: string;
  keys?: string[];
  appearsIn?: 'names' | 'life' | 'paragraphs' | 'connections';
  position?: number;
  /** administrators only, for a waiting family link: what is in the record already and hidden, in a sentence each */
  hiddenLink?: string[];
  /** for administrators, a new person's namesakes in the tree (first) */
  candidates?: { personId: string; name?: string; born?: string | number | null; died?: string | number | null; parents?: string[]; match?: string }[];
  note?: string;
  decidedRole?: string;
  decidedAt?: string;
  /** the changes it was sent together with (null: on its own), and whether an AI assistant sent it */
  setId?: string | null;
  via?: 'web' | 'mcp';
  /** it takes something away from the page */
  removal?: boolean;
  /** a change to the life story */
  lifeStory?: LifeStoryReview;
}

export interface SourceBrief {
  n: number;
  title: string;
  kind?: string;
  url?: string;
  checked?: string;
}

/** `derived`: only read from the display name, not set by anyone. */
export type PartField = Field<string | null> & { reading?: 'set' | 'derived' };

export interface ProfileEdit {
  person: PersonBrief;
  mine: boolean;
  can: { edit: boolean; why?: 'not_own_page' | 'link_unconfirmed'; outcome: 'at-once' | 'admin'; direct?: true; approval?: { needs: Needs; by: PersonBrief[] } };
  header: {
    name: Field<string>;
    /** `derived`: none is recorded, and the server read one from a parent's surname inside the name */
    birthSurname: Field<string | null> & { derived?: string };
    /* the name's parts (absent on an older server): `given` is the first name alone */
    given?: PartField;
    middle?: PartField;
    surname?: PartField;
    suffix?: PartField;
    nickname?: PartField;
    birthMiddle?: PartField;
    /** the whole name at birth, where it is known and is not the name in use now */
    nameAtBirth?: string | null;
    sex: Field<Sex>;
    names: NameRow[];
    portrait: string | null;
    pictures: PictureRow[];
  };
  about: Field<string | null> & { by: PersonBrief | null; own: boolean };
  born: Field<DatePlace> & { parts?: { d: OnChange; p: OnChange } };
  died: Field<{ d?: string; p?: string; cc?: string; rg?: string }> & { parts?: { d: OnChange; p: OnChange } };
  buried: Field<{ p?: string; u?: string }> & { parts?: { p: OnChange; u: OnChange } };
  life: LifeItem[];
  sources: Record<string, SourceBrief>;
  pending: ChangeView[];
  /* the server's per-fact description (absent on older answers) */
  living?: Field<boolean>;
  texts?: Partial<Record<TextField, Field<string | null>>>;
  paragraphs?: ParagraphView[];
  status?: Field<string>;
  group?: Field<string | null>;
  lists?: { names: ListRule; life: ListRule; paragraphs: ListRule; connections?: Record<Relation, ConnectionRule> };
  connections?: ConnectionFact[];
  /** the waiting changes this caller may review, oldest first, each tied to its fact (`key`) */
  review?: ProfileChangeItem[];
  facts?: FactView[];
  /** what the life story points at (absent where there is none) */
  lifeStory?: { refs: LifeStoryRefs; sources: Source[] };
}

/** What a life story points at, as far as it is in the record: with a person's answer (`lifeStory`), and with a change
    to it (a journey: the `JourneyBrief` of journeys-api.ts, which needs a page). */
export interface LifeStoryRefs { people: Record<string, Pick<LightPerson, 'id' | 'name'>>; media: Record<string, Media>; visits: Record<string, VisitEntry>; journeys: Record<string, { id: string; title: string }>; sources: Record<string, Source> }
/** A change to a life story, block by block (`ProfileChangeItem.lifeStory`). */
export interface LifeStoryReview {
  blocks: { op: 'same' | 'added' | 'removed' | 'changed'; before?: string; after?: string }[];
  words: { before: number; after: number };
  /** of both sides */
  refs: LifeStoryRefs;
  /** what comes with it while it waits (none once it is kept); `url` is null for a reader who may not open the picture yet */
  newSources: { ref?: string; title: string; url?: string; citation?: string }[];
  newPictures: { id: string; caption?: string; people?: string[]; page?: string; credit?: string; w?: number; h?: number; url: string | null }[];
  sources: { added: number[]; removed: number[] };
  pictures: { added: string[]; removed: string[] };
}

/** What `POST …/profile/changes` answers: applied at once (with the page as it is now), or waiting. */
export interface ChangeAnswer {
  applied: boolean;
  change: ChangeView;
  profile?: ProfileEdit;
  /** Parts of the change that wait for an administrator while the rest applied (the server may answer so). */
  waiting?: ChangeView[];
}

/** What `GET /api/people/{id}` adds for this feature. */
export interface OwnWords {
  text: string;
  by: PersonBrief | null;
  own: boolean;
}
export interface PersonOwn {
  about: OwnWords | null;
  /** the source numbers cited for one field of the person: born, name, sex */
  fieldSources: Record<string, number[]>;
}

/* ---------- reading answers ---------- */

function isRecord(x: unknown): x is Record<string, unknown> { return typeof x === 'object' && x !== null && !Array.isArray(x); }
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const nums = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0) : []);

/** About and the field sources of a person's answer; an older answer (or the static build) has neither. */
export function ownOf(answer: unknown): PersonOwn {
  const out: PersonOwn = { about: null, fieldSources: {} };
  if (!isRecord(answer)) return out;
  const a = answer.about;
  if (isRecord(a) && str(a.text)) {
    const by = isRecord(a.by) && str(a.by.id) && str(a.by.name) ? { id: str(a.by.id), name: str(a.by.name) } : null;
    out.about = { text: str(a.text), by, own: a.own === true };
  }
  if (isRecord(answer.fieldSources)) Object.keys(answer.fieldSources).forEach((k) => { const l = nums((answer.fieldSources as Record<string, unknown>)[k]); if (l.length) out.fieldSources[k] = l; });
  return out;
}

/** The heading over a person's own words: "In Kit’s own words" (they wrote it), "In your own words" (it is the
    reader's own page), else "Written by Lee Alder", or "In the family’s words" when the writer is not known. */
export function aboutHeading(about: { by: PersonBrief | null; own: boolean }, firstName: string, readerIsSubject: boolean): string {
  if (about.own) return readerIsSubject ? 'In your own words' : 'In ' + firstName + '’s own words';
  return about.by ? 'Written by ' + about.by.name : 'In the family’s words';
}

/** A picture's file as the record names it ("p/<file>.jpg") → the address the API serves it at. */
export function pictureUrl(photo: string | null | undefined): string {
  const p = String(photo || '');
  if (!p) return '';
  if (/^\/api\//.test(p) || /^https?:\/\//.test(p)) return p;
  const m = /^p\/([^/]+)$/.exec(p);
  return m ? '/api/media/file/' + m[1] : '';
}

/* ---------- what changed ---------- */

/** The header and Born as the form holds them. */
export interface HeaderValues {
  name: string;
  birthSurname: string;
  sex: Sex;
}
const same = (a: unknown, b: unknown): boolean => norm(a) === norm(b);
function norm(v: unknown): string { return v === undefined || v === null ? '' : String(v).trim(); }

/** The `fields` op for the header, or null when nothing changed. `was` holds, for each key sent, the value shown. */
export function headerChange(shown: { name: string; birthSurname: string | null; sex: Sex }, now: HeaderValues): Extract<ProfileOp, { op: 'fields' }> | null {
  const fields: FieldsIn = {}, was: Record<string, unknown> = {};
  if (!same(shown.name, now.name)) { fields.name = now.name.trim(); was.name = shown.name; }
  if (!same(shown.birthSurname, now.birthSurname)) { fields.birthSurname = now.birthSurname.trim() || null; was.birthSurname = shown.birthSurname; }
  if (shown.sex !== now.sex) { fields.sex = now.sex; was.sex = shown.sex; }
  return Object.keys(fields).length ? { op: 'fields', fields, was } : null;
}

/* ---------- names in parts ---------- */

/** The parts the display name is made of: `given` is the first name alone. */
export const NAME_PARTS = ['given', 'middle', 'surname', 'suffix', 'nickname'] as const;
/** With the middle names at birth, which are no part of the display name. */
export const ALL_NAME_PARTS = [...NAME_PARTS, 'birthMiddle'] as const;
export type NamePart = (typeof ALL_NAME_PARTS)[number];
export type NameParts = Record<NamePart, string>;
const PART_LABEL: Record<NamePart, string> = { given: 'First name', middle: 'Middle name or names', surname: 'Last name', suffix: 'Suffix', nickname: 'Known as', birthMiddle: 'Middle name or names at birth' };
const BIRTH_SURNAME_LABEL = 'Last name at birth';
/** "middle name Ann", "middle names Ann Sedge", "no last name" (`v` null or empty). */
function partWords(k: NamePart, v: string | null | undefined): string {
  const many = !!v && v.trim().split(/\s+/).length > 1;
  const word = k === 'middle' ? (many ? 'middle names' : 'middle name') : k === 'birthMiddle' ? (many ? 'middle names' : 'middle name') + ' at birth' : k === 'given' ? 'first name' : k === 'surname' ? 'last name' : k;
  return v ? word + ' ' + v : 'no ' + word;
}
/** A nickname is kept without the quotes someone types around it, as the server keeps it. */
const partValue = (k: NamePart, v: string): string => (k === 'nickname' ? v.trim().replace(/^["“]+|["”]+$/g, '') : v).trim();

/** What the page holds of a name. `birthSurname`: recorded, else the one read from a parent. */
export type NameShown = { name: string; birthSurname: string | null } & NameParts;

/** The name the page will show once the parts are these: the name as written when they would not change it.
    This is `nameWith` of the server (core/name-fields.ts), which the test compares it with. */
export function showsAs(shown: NameShown, now: NameParts): string {
  const said = parseName(shown.name, shown.birthSurname), birth = shown.birthSurname;
  const base = { given: shown.given, middle: shown.middle, surname: shown.surname, suffix: shown.suffix, nickname: shown.nickname, prefix: said.prefix, inner: said.inner, maiden: said.maiden };
  const parts = { ...base };
  const changed = (k: (typeof NAME_PARTS)[number]): boolean => partValue(k, now[k]) !== partValue(k, shown[k]);
  NAME_PARTS.forEach((k) => { if (changed(k)) parts[k] = partValue(k, now[k]); });
  /* a first name that has taken the middle names over ("Mary" to "Mary Ann", beside "Ann") does not say them twice */
  if (changed('given') && !changed('middle') && shown.middle && wordsBefore(parts.given, shown.middle)) parts.middle = '';
  /* the surname at birth inside the name goes where the middle names that held it no longer do, and is known for one where they now do */
  if (said.inner && holdsWords(shown.middle, said.inner) && !holdsWords(parts.middle, said.inner)) parts.inner = null;
  else if (!said.inner && birth && wordsBefore(parts.middle, birth) !== undefined) parts.inner = birth;
  const next = composeName(parts);
  return next === composeName(base) ? shown.name : next;
}

/** The name at birth in words, where it is not the name in use now: "born Mary Ann Sedge", else, where only the
    surname then is known, "born with the surname Sedge"; '' where neither differs. */
export function bornWords(full: string | null | undefined, birthSurname: string | null | undefined): string {
  return full ? 'born ' + full : birthSurname ? 'born with the surname ' + birthSurname : '';
}

/** What the form's live line says: the name as it will read, and the name at birth where that differs.
    `shown.birthSurname` is the recorded one, `derived` the one read from a parent; `birthMiddleSet`: somebody has
    said the middle names at birth, so none means none. */
export function liveName(shown: NameShown & { derived?: string | null; birthMiddleSet: boolean }, now: NameParts & { birthSurname: string }): string {
  const name = showsAs({ ...shown, birthSurname: shown.birthSurname || shown.derived || null }, now);
  const part = (k: NamePart): string => partValue(k, now[k]);
  /* one read from a parent counts only while the name still holds it */
  const birth = now.birthSurname.trim() || (!shown.birthSurname && shown.derived && holdsWords(name, shown.derived) ? shown.derived : '');
  const typed = part('birthMiddle'), untouched = typed === partValue('birthMiddle', shown.birthMiddle);
  const birthMiddle = typed || (untouched && !shown.birthMiddleSet ? birthMiddleOf(part('middle') || null, birth, part('surname') || null) : null);
  const full = nameAtBirth({ given: part('given') || null, middle: part('middle') || null, surname: part('surname') || null, birthMiddle }, birth, shown.birthMiddleSet || !!typed || !untouched);
  const born = bornWords(full, birth && !sameName(birth, part('surname')) ? birth : '');
  return born ? name + ' · ' + born : name;
}

/** The `fields` op for the name in parts and the name at birth, or null. Those of one save wait together, so they
    go in one request. */
export function partsChange(shown: { birthSurname: string | null } & NameParts, now: { birthSurname: string } & NameParts): Extract<ProfileOp, { op: 'fields' }> | null {
  const fields: FieldsIn = {}, was: Record<string, unknown> = {};
  for (const k of [...ALL_NAME_PARTS, 'birthSurname'] as const) {
    const v = k === 'birthSurname' ? now[k].trim() : partValue(k, now[k]);
    if (!same(shown[k], v)) { fields[k] = v || null; was[k] = shown[k] || null; }
  }
  return Object.keys(fields).length ? { op: 'fields', fields, was } : null;
}

/** The `fields` op for About (an emptied text is null), or null when it is as it was. */
export function aboutChange(shown: string | null, now: string): Extract<ProfileOp, { op: 'fields' }> | null {
  const t = now.replace(/\r\n/g, '\n').trim();
  if (same(shown, t)) return null;
  return { op: 'fields', fields: { about: t || null }, was: { about: shown } };
}

/** The date an "Expected Jan 2027" names ("Jan 2027"); null when the words are not of a date still expected. */
export function expectedRest(s: string): string | null { const m = /^\s*expected\s+(.+?)\s*$/i.exec(s || ''); return m ? m[1] : null; }
/** A date still expected, as the record writes it: the month short ("14 January 2027" → "Expected 14 Jan 2027"). */
export function expectedWords(date: string): string {
  return 'Expected ' + date.replace(/\b(January|February|March|April|June|July|August|September|October|November|December)\b/, (m) => m.slice(0, 3));
}

/** The `fields` op for Born: the date and the place, compared as the server compares them (on `d` and `p`); the
    place control's country and region go with a place that changed. Null when neither changed. */
export function bornChange(shown: DatePlace, d: string, place: { text: string; cc: string; rg: string }): Extract<ProfileOp, { op: 'fields' }> | null {
  const born: DatePlace = {};
  if (!same(shown.d, d)) born.d = d.trim() || null;
  if (!same(shown.p, place.text)) {
    born.p = place.text.trim() || null;
    if (born.p && place.cc) { born.cc = place.cc; if (place.rg) born.rg = place.rg; }
  }
  if (!('d' in born) && !('p' in born)) return null;
  return { op: 'fields', fields: { born }, was: { born: { d: shown.d ?? null, p: shown.p ?? null } } };
}

/** A line as `was` sends it: what the editor showed. */
export function lineWas(i: LifeItem): Record<string, unknown> {
  return { type: i.type, kind: i.kind, title: i.title, date: i.date, end: i.end, fromYear: i.fromYear, toYear: i.toYear, place: i.place, text: i.text, organization: i.organization };
}

/** Whether the line as typed says anything other than the line as shown. */
export function lineChanged(i: LifeItem, item: LifeItemIn): boolean {
  const place = item.place === undefined ? '' : typeof item.place === 'string' ? item.place : item.place.name;
  if (!same(i.place, place)) return true;
  if (item.type === 'home') return !same(i.fromYear, item.fromYear) || !same(i.toYear, item.toYear) || !same(i.text, item.text);
  return !same(i.title, item.title) || !same(i.date, item.date) || !same(i.end, item.end) || !same(i.text, item.text) || !same(i.organization, item.organization) || (item.type === 'event' && !!item.kind && item.kind !== i.kind && isEventKind(i.kind));
}

/** Store lines (added from "My story") keep one text: the server writes `text` from the title when no text is sent. */
export function isStoryLine(i: LifeItem): boolean { return i.type === 'event' && i.origin === 'self'; }

/* ---------- the parts of the page ---------- */

export type SectionKey = 'header' | 'names' | 'about' | 'born' | 'homes' | 'events' | 'work' | 'died' | 'buried' | 'text' | 'para' | 'status' | 'group' | 'conn';
const TYPE_SECTION: Record<LifeItem['type'], SectionKey> = { home: 'homes', event: 'events', work: 'work' };
export function sectionOfType(t: LifeItem['type']): SectionKey { return TYPE_SECTION[t]; }

/** The section of the page a change is about (a removal of a line: the section the line is in). */
export function sectionOf(op: ProfileOp, life: readonly LifeItem[]): SectionKey {
  switch (op.op) {
    case 'fields': {
      const f = op.fields || {};
      if ('born' in f) return 'born';
      if ('about' in f) return 'about';
      if ('died' in f || 'living' in f) return 'died';
      if ('buried' in f) return 'buried';
      if (TEXT_FIELDS.some((k) => k in f)) return 'text';
      if ('status' in f) return 'status';
      if ('group' in f) return 'group';
      return 'header';
    }
    case 'portrait': return 'header';
    case 'paragraph-add': case 'paragraph-edit': case 'paragraph-remove': return 'para';
    case 'connection-add': case 'connection-edit': case 'connection-remove': return 'conn';
    case 'name-add': case 'name-remove': return 'names';
    case 'life-add': case 'life-edit': return op.item ? sectionOfType(op.item.type) : 'events';
    case 'life-remove': { const l = life.find((x) => x.id === op.id); return l ? sectionOfType(l.type) : 'events'; }
  }
  return 'header';
}

/** The line or name a waiting change is about, when it is about one (to show the chip under it). */
export function targetOf(op: ProfileOp): string | null {
  return op.op === 'life-edit' || op.op === 'life-remove' || op.op === 'name-remove' ? op.id : null;
}

/* ---------- in words ---------- */

const SEX_WORD: Record<string, string> = { F: 'female', M: 'male', U: 'not recorded' };
export function sexWord(s: string): string { return SEX_WORD[s] || 'not recorded'; }
const cut = (s: string, n = 90): string => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const placeOf = (p: LifeItemIn['place']): string => (p === undefined ? '' : typeof p === 'string' ? p : p.name);
function yearsOf(from?: number | null, to?: number | null): string {
  if (from && to) return from === to ? String(from) : from + ' to ' + to;
  if (from) return 'from ' + from;
  if (to) return 'until ' + to;
  return '';
}

/** What a change does, in a few plain words, starting with a small letter ("born 3 May 1950, Millbrook"). */
export function changeWords(op: ProfileOp, life: readonly LifeItem[] = []): string {
  const entry = lifeChangeWords(op); if (entry) return entry;
  switch (op.op) {
    case 'fields': {
      const f = op.fields || {}, parts: string[] = [];
      if (f.name !== undefined) parts.push('name ' + f.name);
      ALL_NAME_PARTS.forEach((k) => { const t = f[k]; if (t !== undefined) parts.push(partWords(k, t)); });
      if (f.birthSurname !== undefined) parts.push(f.birthSurname ? 'surname at birth ' + f.birthSurname : 'no surname at birth');
      if (f.sex !== undefined) parts.push('sex ' + sexWord(f.sex));
      if (f.born) {
        const b = f.born, d = 'd' in b ? b.d : undefined, p = 'p' in b ? b.p : undefined;
        const said = [d, p].filter(Boolean).join(', ');
        parts.push(said ? 'born ' + said : 'date and place of birth taken away');
      }
      if (f.about !== undefined) parts.push(f.about ? 'your own words: “' + cut(f.about, 60) + '”' : 'the own words taken away');
      if (f.died) { const said = [f.died.d, f.died.p].filter(Boolean).join(', '); parts.push(said ? 'died ' + said : 'date and place of death taken away'); }
      if (f.living !== undefined) parts.push(f.living ? 'living' : 'has died');
      if (f.buried) { const said = [f.buried.p, f.buried.u ? 'memorial page' : ''].filter(Boolean).join(', '); parts.push(said ? 'buried ' + said : 'burial taken away'); }
      if (f.narrative !== undefined) parts.push(f.narrative ? 'the life story, rewritten' : 'the life story taken away');
      TEXT_FIELDS.forEach((k) => { const t = f[k]; if (t !== undefined) parts.push(t ? TEXT_WORDS[k] + ': “' + cut(t, 60) + '”' : TEXT_WORDS[k] + ' taken away'); });
      if (f.status !== undefined) parts.push('how sure: ' + (GRADES.find((g) => g[0] === f.status) || ['', f.status])[1].toLowerCase());
      if (f.group !== undefined) parts.push(f.group ? 'branch ' + f.group : 'no branch');
      return parts.join('; ') || 'a change to the page';
    }
    case 'portrait': return 'a new profile picture';
    case 'paragraph-add': return 'a new paragraph: “' + cut(op.text, 60) + '”';
    case 'paragraph-edit': return 'a paragraph changed: “' + cut(op.text, 60) + '”';
    case 'paragraph-remove': return 'taking away a paragraph';
    case 'connection-add': return 'adding ' + ('newPerson' in op.other ? op.other.newPerson.name + ' (not in the tree yet)' : 'a link') + ' as ' + REL_NOUN[op.relation];
    case 'connection-edit': return 'a change to the link: ' + kindWord(op.relation, op.kind || '');
    case 'connection-remove': return 'taking away the link';
    case 'name-add': return (NAME_KIND_WORDS[op.name.kind] || 'another name').toLowerCase() + ' ' + op.name.full;
    case 'name-remove': return 'taking away a name';
    case 'life-add': case 'life-edit': {
      const i = op.item, verb = op.op === 'life-add' ? '' : 'changed: ';
      if (i.type === 'home') return verb + 'home in ' + placeOf(i.place) + (yearsOf(i.fromYear, i.toYear) ? ', ' + yearsOf(i.fromYear, i.toYear) : '');
      const when = [i.date, i.end].filter(Boolean).join(' to ');
      return verb + (i.type === 'work' ? 'work: ' : '') + cut(i.title || '') + (when ? ', ' + when : '');
    }
    case 'life-remove': {
      const l = life.find((x) => x.id === op.id);
      return 'taking away ' + (l ? (l.type === 'home' ? 'the home in ' + l.place : '“' + cut(l.title || l.text, 50) + '”') : 'a line');
    }
  }
  return 'a change to the page';
}

/** When a change was sent, for the chip: "today", "yesterday", "on 3 May 2026". */
export function sentWhen(iso: string, nowMs: number): string {
  const t = Date.parse(iso);
  if (!isFinite(t)) return '';
  const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
  if (day(t) === day(nowMs)) return 'today';
  if (day(t) === day(nowMs - 86400000)) return 'yesterday';
  return 'on ' + new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** The quiet line under a value that waits: "Waiting for an administrator: born 1950 (you sent this today)." */
export function waitingWords(c: ChangeView, life: readonly LifeItem[], nowMs: number, agreedBy = ''): string {
  const when = sentWhen(c.created, nowMs);
  return waitingFor(c, agreedBy) + ': ' + changeWords(c.op, life) + (c.by.mine ? ' (you sent this' + (when ? ' ' + when : '') + ')' : when ? ' (' + (c.by.name ? c.by.name + ' sent this' : 'sent') + ' ' + when + ')' : '') + '.';
}

/** Names as a list in words: "Greta", "Emil and Greta", "Ann, Bea and Cal". */
export function namesAnd(names: readonly string[]): string {
  return names.length < 2 ? names[0] || '' : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}
const firstOf = (p: { name?: string } | null | undefined): string => String((p && p.name) || '').trim().split(/\s+/)[0] || '';
const firstNames = (l: readonly ({ name?: string } | null)[]): string => namesAnd(l.map(firstOf).filter(Boolean));

/** Who a waiting change waits for, at the start of its chip: "Waiting for Greta to agree", "Greta agreed. Waiting for
    an administrator", "Waiting for an administrator". */
export function waitingFor(c: { needs?: Needs; agreed?: true; waitingOn: PersonBrief[]; op?: ProfileOp }, agreedBy = ''): string {
  /* a link (and a journey others are on) counts its sender's own side as agreed from the start: it says who is still to answer, never "Agreed" */
  if (c.op && /^(connection|journey)-/.test(c.op.op) && c.agreed) return waitingFor({ needs: c.needs, waitingOn: c.waitingOn });
  if (c.agreed) return (agreedBy ? agreedBy + ' agreed' : 'Agreed') + '. Waiting for an administrator';
  if ((c.needs === 'subject' || c.needs === 'parent') && c.waitingOn.length) return 'Waiting for ' + firstNames(c.waitingOn) + ' to agree';
  return 'Waiting for an administrator';
}

/** The top line of edit mode where a member's changes apply at once. */
const DIRECT = 'What you change shows straight away. It is kept in the change log.';
/** The top line of edit mode on someone else's page: who will be asked. */
export function approvalWords(can: ProfileEdit['can'], firstName: string): string {
  if (!can.edit) return can.why === 'link_unconfirmed' ? 'You can change other pages once an administrator has confirmed who you are in the tree.' : 'This page can be changed by the person themselves and by administrators.';
  if (can.direct) return DIRECT;
  const a = can.approval;
  if (can.outcome === 'at-once') return 'New things you add show straight away; an administrator checks changes to what is already there.';
  if (a && a.needs === 'subject') return (firstOf(a.by[0]) || firstName) + ' will be asked to agree to each change.';
  if (a && a.needs === 'parent' && a.by.length) return firstNames(a.by) + ' will be asked to agree to each change to ' + firstName + '’s page.';
  return 'An administrator checks each change.';
}

/** Who confirms a change resting on the sender's own word: "Greta", "Emil and Greta", "an administrator". */
export function confirmer(can: ProfileEdit['can']): string {
  const a = can.approval;
  if (a && (a.needs === 'subject' || a.needs === 'parent') && a.by.length) return firstNames(a.by);
  return 'an administrator';
}

/** What the section says after a change to someone else's page was sent. */
export function sentWords(can: ProfileEdit['can'], n = 1): string {
  const a = can.approval, it = n === 1 ? 'it' : 'them';
  if (a && (a.needs === 'subject' || a.needs === 'parent') && a.by.length) return 'Sent. ' + firstNames(a.by) + ' will be asked to agree to ' + it + '.';
  return 'Sent. An administrator will check ' + it + '.';
}

/* ---------- a change, before and after, in plain words ---------- */

/** One line of a change: what part, how it is now, how it would be ('' for nothing). */
/** `url`: what `after` is the address of (where a new picture was found). */
export interface ChangeRow { label: string; before: string; after: string; url?: string }
const sv = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
function rec(v: unknown): Record<string, unknown> { return isRecord(v) ? v : {}; }
function placeName(v: unknown): string { return typeof v === 'string' ? v : isRecord(v) ? sv(v.name) || sv(v.place) : ''; }
/** A line of a life (or an item sent for one) in words: "Millbrook, Ohio, 2002 to 2008", "Teacher, Millbrook High, 1990 to 1995". */
export function lineWords(v: unknown): string {
  const l = rec(v);
  if (!Object.keys(l).length) return '';
  if (l.type === 'home') return [placeName(l.place), yearsOf(l.fromYear as number, l.toYear as number), sv(l.text)].filter(Boolean).join(', ');
  const when = [sv(l.date), sv(l.end)].filter(Boolean).join(' to ');
  return [sv(l.title) || sv(l.text), sv(l.organization), placeName(l.place), when].filter(Boolean).join(', ');
}
const LINE_LABEL: Record<string, string> = { home: 'Home', event: 'Life event', work: 'Work' };
const nameWords = (v: unknown): string => { const n = rec(v); return [sv(n.full), n.fromYear ? 'from ' + n.fromYear : ''].filter(Boolean).join(', '); };

/** The rows of a change, from its `before` and `after` (the shapes of `ProfileChangeItem`). */
export function changeRows(item: { before: unknown; after: unknown }): ChangeRow[] {
  const entry = lifeChangeRows(item); if (entry) return entry;
  const b = item.before, a = item.after, out: ChangeRow[] = [];
  const ra = rec(a), rb = rec(b);
  const isFields = ['name', ...ALL_NAME_PARTS, 'birthSurname', 'sex', 'about', 'born', 'died', 'buried', 'living', 'summary', 'evidence', 'wall', 'changes', 'status', 'group'].some((k) => k in ra || k in rb);
  if (isFields) {
    const LABEL: Record<string, string> = { name: 'Name', ...PART_LABEL, birthSurname: BIRTH_SURNAME_LABEL, sex: 'Sex', about: 'In their own words', summary: 'Summary', evidence: 'Evidence', wall: 'Where the paper runs out', changes: 'Research note', status: 'How sure the record is', group: 'Branch', living: 'Living' };
    for (const k of ['name', ...ALL_NAME_PARTS, 'birthSurname', 'sex', 'about', 'summary', 'evidence', 'wall', 'changes', 'status', 'group', 'living']) {
      if (!(k in ra) && !(k in rb)) continue;
      const f = (v: unknown): string => (k === 'sex' ? (sv(v) ? sexWord(sv(v)).replace(/^./, (c) => c.toUpperCase()) : '') : k === 'living' ? (v === true ? 'Yes' : v === false ? 'No: has died' : '') : k === 'status' ? (GRADES.find((g) => g[0] === v) || ['', sv(v)])[1] : sv(v));
      out.push({ label: LABEL[k], before: f(rb[k]), after: f(ra[k]) });
    }
    if ('born' in ra || 'born' in rb) {
      const nb = rec(rb.born), na = rec(ra.born);
      const parts = Object.keys(na).filter((x) => x === 'd' || x === 'p');
      const keys = parts.length ? parts : ['d', 'p'].filter((x) => x in nb);
      if (keys.length === 2) out.push({ label: 'Born', before: [sv(nb.d), sv(nb.p)].filter(Boolean).join(', '), after: [sv(na.d), sv(na.p)].filter(Boolean).join(', ') });
      else keys.forEach((x) => { out.push({ label: x === 'd' ? 'Date of birth' : 'Place of birth', before: sv(nb[x]), after: sv(na[x]) }); });
    }
    if ('died' in ra || 'died' in rb) {
      const nb = rec(rb.died), na = rec(ra.died);
      (['d', 'p'] as const).filter((x) => x in na || x in nb).forEach((x) => { out.push({ label: x === 'd' ? 'Date of death' : 'Place of death', before: sv(nb[x]), after: sv(na[x]) }); });
    }
    if ('buried' in ra || 'buried' in rb) {
      const nb = rec(rb.buried), na = rec(ra.buried);
      (['p', 'u'] as const).filter((x) => x in na || x in nb).forEach((x) => { out.push({ label: x === 'p' ? 'Buried' : 'Memorial page', before: sv(nb[x]), after: sv(na[x]) }); });
    }
    return out;
  }
  if ('relation' in ra || 'relation' in rb) return [linkRow(rb, ra)];
  if ('newPerson' in ra) {
    const p = rec(ra.newPerson), sex = sv(p.sex);
    const said: [string, string][] = [['Name', sv(p.name)], [PART_LABEL.birthMiddle, sv(p.birthMiddle)], [BIRTH_SURNAME_LABEL, sv(p.birthSurname)], ['Born', sv(p.born)], ['Died', sv(p.died)], ['Living', p.living === true ? 'Yes' : ''], ['Sex', sex && sex !== 'U' ? sexWord(sex).replace(/^./, (c) => c.toUpperCase()) : ''], ['Note', sv(p.note)]];
    return said.filter((x) => x[1]).map(([label, after]) => ({ label, before: '', after }));
  }
  if (('index' in ra || 'index' in rb) && ('text' in ra || 'text' in rb) && !('type' in ra || 'type' in rb)) return [{ label: 'A paragraph of the life story', before: sv(rb.text), after: sv(ra.text) }];
  if ('mediaId' in ra || 'mediaId' in rb) return [{ label: 'Profile picture', before: rb.mediaId ? 'The picture before' : '', after: ra.mediaId ? 'Another of their pictures' : '' }];
  const one = Object.keys(ra).length ? ra : rb;
  if ('full' in one && 'kind' in one) return [{ label: NAME_KIND_WORDS[sv(one.kind)] || 'Another name', before: nameWords(b), after: nameWords(a) }];
  if ('type' in one) return [{ label: LINE_LABEL[sv(one.type)] || 'A line of the life', before: lineWords(b), after: lineWords(a) }];
  return out;
}

/** A link, before and after (`{relation, person | newPerson, kind, start?, end?}`), as one row. */
function linkRow(b: Record<string, unknown>, a: Record<string, unknown>): ChangeRow {
  const one = Object.keys(a).length ? a : b, rel = (sv(one.relation) || 'parent') as Relation;
  const said = (x: Record<string, unknown>): string => {
    if (!Object.keys(x).length) return '';
    const per = rec(x.person), np = rec(x.newPerson);
    const who = sv(per.name) || (sv(np.name) ? sv(np.name) + ' (not in the tree yet)' : '');
    const st = rec(x.start), en = rec(x.end);
    const when = [sv(st.d) ? 'from ' + sv(st.d) : '', sv(st.p), sv(en.d) ? 'until ' + sv(en.d) : '', sv(en.reason)].filter(Boolean).join(', ');
    return [who, sv(x.kind) ? kindWord(rel, sv(x.kind)) : '', when].filter(Boolean).join(', ');
  };
  return { label: rel === 'partner' ? 'Partner' : rel === 'parent' ? 'Parent' : 'Child', before: said(b), after: Object.keys(a).length ? said({ ...b, ...a }) : '' }; /* what a change does not mention stays as it is */
}

/** What became of a change, for its sender: "Applied", "Not accepted: “…”", "Taken back", or who it waits for. */
export function outcomeOf(item: ProfileChangeItem): string {
  if (item.state === 'applied') return item.decidedRole === 'admin' ? 'Approved by an administrator. It shows on the page.' : item.decidedRole === 'subject' ? 'Agreed by ' + (firstOf(item.person) || 'the person') + '. It shows on the page.' : item.decidedRole === 'parent' ? 'Agreed by a parent. It shows on the page.' : 'It shows on the page.';
  if (item.state === 'declined') return 'Not accepted' + (item.decidedRole === 'subject' ? ' by ' + (firstOf(item.person) || 'the person') : item.decidedRole === 'parent' ? ' by a parent' : item.decidedRole === 'admin' ? ' by an administrator' : '') + (item.note ? ': “' + item.note + '”' : '.');
  if (item.state === 'withdrawn') return 'You took it back.';
  if (item.agreed.length) return firstNames(item.agreed.map((x) => x.person)) + ' agreed. Waiting for an administrator.';
  if (item.needs !== 'admin' && item.expected.length) return 'Waiting for ' + firstNames(item.expected) + ' to agree.';
  return 'Waiting for an administrator.';
}

/** The reasons offered under "Not right" (one tap fills the box; the words can be changed). */
export const DECLINE_REASONS: readonly string[] = ['That is not correct', 'I would rather not share this', 'The source is about someone else', 'It is already on the page'];

/** The reason given when turning a change down: problems in words ('' when it may be sent). */
export function reasonProblem(t: string): string {
  const s = t.trim();
  if (s.length < 3) return 'Say in a few words why it is not right (at least 3 characters).';
  if (s.length > 300) return 'At most 300 characters (it has ' + s.length + ').';
  if (/[<>]/.test(s)) return 'Plain text only: leave out < and >.';
  return '';
}

/** The prompt on a member's own page when changes wait for them. */
export function promptWords(n: number): string {
  return n === 1 ? 'A suggested change to your page is waiting for you.' : n + ' suggested changes to your page are waiting for you.';
}

/** What the top of edit mode says will happen to a change. */
export function outcomeWords(can: ProfileEdit['can']): string {
  if (!can.edit) return 'This page can be changed by the person themselves and by administrators.';
  if (can.direct) return DIRECT;
  if (can.outcome === 'at-once') return 'New things you add show straight away. Changes to what is already on your page are checked by an administrator first.';
  return 'An administrator looks at each change before it shows, because the link between your account and this page has not been confirmed yet.';
}

/** Whether changing this value waits for an administrator: the API's own flag when it sends one, else the page's
    outcome. A value that is empty today never waits (filling it in is new information). */
export function changeWaits(x: { onChange?: OnChange } | null | undefined, hasValue: boolean, can: ProfileEdit['can']): boolean {
  if (!hasValue) return false;
  if (x && x.onChange) return x.onChange !== 'at-once';
  return can.outcome === 'admin';
}

/** One line for a save made of several changes: "Saved your home. Your date of birth was sent to an administrator." */
export function resultWords(saved: readonly string[], sent: readonly string[]): string {
  const list = (l: readonly string[]): string => (l.length < 2 ? l[0] || '' : l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1]);
  const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
  const out: string[] = [];
  if (saved.length) out.push('Saved ' + list(saved) + '.');
  if (sent.length) out.push(saved.length ? cap(list(sent)) + (sent.length === 1 ? ' was' : ' were') + ' sent to an administrator.' : 'Sent. An administrator will check ' + (sent.length === 1 ? 'it' : 'them') + '.');
  return out.join(' ') || 'Nothing had changed.';
}

/** What one change is called in that line ("your date of birth", "the home in Millbrook"). */
export function opNoun(op: ProfileOp): string {
  switch (op.op) {
    case 'fields': {
      const f = op.fields || {}, k = Object.keys(f);
      const one: Record<string, string> = { name: 'your name', birthSurname: 'your surname at birth', birthMiddle: 'your middle name at birth', sex: 'your sex', about: 'your own words', narrative: 'the life story', living: 'the death', summary: 'the summary', evidence: 'the evidence', wall: 'where the paper runs out', changes: 'the research note', status: 'how sure the record is', group: 'the branch' };
      if (f.born) { const b = f.born; return 'd' in b && 'p' in b ? 'your date and place of birth' : 'd' in b ? 'your date of birth' : 'your place of birth'; }
      if (f.died) return 'the date and place of death';
      if (f.buried) return 'the burial';
      if (NAME_PARTS.some((x) => x in f)) return 'your name';
      if ('birthMiddle' in f && 'birthSurname' in f) return 'your name at birth';
      return k.length === 1 ? one[k[0]] || 'the change' : 'your details';
    }
    case 'portrait': return 'your profile picture';
    case 'paragraph-add': return 'the new paragraph';
    case 'paragraph-edit': return 'the paragraph';
    case 'paragraph-remove': return 'taking away the paragraph';
    case 'connection-add': return 'the new link';
    case 'connection-edit': return 'the link';
    case 'connection-remove': return 'taking away the link';
    case 'name-add': return 'the name ' + op.name.full;
    case 'name-remove': return 'taking away the name';
    case 'life-add': case 'life-edit': return op.item.type === 'home' ? 'your home' : op.item.type === 'work' ? 'your work' : 'the event';
    case 'life-remove': return 'taking away the line';
  }
  return 'the change';
}

/** The header's `fields` change, one field to a request (so a field that waits never holds up one that does not). */
export function splitFields(op: Extract<ProfileOp, { op: 'fields' }>): Extract<ProfileOp, { op: 'fields' }>[] {
  return (Object.keys(op.fields) as (keyof FieldsIn)[]).map((k) => ({ op: 'fields', fields: { [k]: op.fields[k] } as FieldsIn, was: { [k]: op.was[k] } }));
}

/** The count under the About box: "312 of 1,200 characters" (and how many too many). */
export function countWords(n: number, max: number): string {
  const f = (x: number): string => x.toLocaleString('en-US');
  return n > max ? f(n - max) + ' characters too many (' + f(n) + ' of ' + f(max) + ')' : f(n) + ' of ' + f(max) + ' characters';
}

/** A fact known only by family statements (no other kind of source is cited for it). */
export function statementOnly(numbers: readonly number[], sources: Record<string, { kind?: string; checked?: string } | undefined>): boolean {
  const known = numbers.map((n) => sources[String(n)]).filter((s): s is { kind?: string; checked?: string } => !!s);
  return known.length > 0 && known.every((s) => s.kind === 'family-statement' || s.checked === 'statement');
}

/* ---------- "How do you know?" ---------- */

/** What the picker holds, before it is checked. */
export interface SourceDraft {
  choice: SourceChoice;
  url: string;
  linkTitle: string;
  title: string;
  citation: string;
  quote: string;
  sourceKind: string;
  n: number | null;
  note: string;
}
/** A part of the picker a problem is about, and what to say there. */
export interface SourceProblem {
  part: 'url' | 'linkTitle' | 'title' | 'citation' | 'quote' | 'n' | 'note';
  msg: string;
}
const angle = /[<>]/;

/** The source the picker sends, and the problems that stop it. */
export function sourceOf(d: SourceDraft): { ref: SourceRef | null; problems: SourceProblem[] } {
  const problems: SourceProblem[] = [];
  const text = (part: SourceProblem['part'], v: string, what: string, max: number, need: boolean): string => {
    const t = v.trim();
    if (need && !t) problems.push({ part, msg: what + ' is needed.' });
    else if (t.length > max) problems.push({ part, msg: what + ' can be at most ' + max.toLocaleString('en-US') + ' characters (it has ' + t.length.toLocaleString('en-US') + ').' });
    else if (angle.test(t) && part !== 'quote') problems.push({ part, msg: what + ' must be plain text: leave out < and >.' });
    return t;
  };
  if (d.choice === 'self') {
    const note = text('note', d.note, 'How you know', 600, false);
    return { ref: problems.length ? null : { kind: 'self', ...(note ? { note } : {}) }, problems };
  }
  if (d.choice === 'link') {
    const url = d.url.trim();
    if (!url) problems.push({ part: 'url', msg: 'Paste the address of the page, starting with https://.' });
    else if (!/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(url)) problems.push({ part: 'url', msg: 'That does not look like a web address. It should start with https://.' });
    else if (url.length > SOURCE_LIMITS.url) problems.push({ part: 'url', msg: LONG_LINK });
    const title = text('linkTitle', d.linkTitle, 'A title for the page', 300, true);
    const quote = text('quote', d.quote, 'The quote', 3000, false);
    return { ref: problems.length ? null : { kind: 'link', url, title, ...(quote ? { quote } : {}) }, problems };
  }
  if (d.choice === 'citation') {
    const title = text('title', d.title, 'What it is', 300, true);
    const citation = text('citation', d.citation, 'Where it can be found', 2000, true);
    const quote = text('quote', d.quote, 'The quote', 3000, false);
    const kind = /^[a-z0-9][a-z0-9-]{0,39}$/.test(d.sourceKind) && d.sourceKind !== 'family-statement' ? d.sourceKind : '';
    return { ref: problems.length ? null : { kind: 'citation', title, citation, ...(quote ? { quote } : {}), ...(kind ? { sourceKind: kind } : {}) }, problems };
  }
  if (!d.n || !Number.isInteger(d.n) || d.n < 1) problems.push({ part: 'n', msg: 'Search for the source by its title, then choose it.' });
  const note = text('note', d.note, 'The note', 600, false);
  return { ref: problems.length ? null : { kind: 'existing', n: d.n as number, ...(note ? { note } : {}) }, problems };
}

/** The picker's own one line: what is chosen now ("I know this myself", "A web page: …"). */
export function sourceSaid(r: SourceRef | null, titles: Record<number, string> = {}): string {
  if (!r) return 'Not said yet';
  if (r.kind === 'self') return 'I know this myself' + (r.note ? ': ' + cut(r.note, 60) : '');
  if (r.kind === 'link') return 'A web page: ' + cut(r.title, 60);
  if (r.kind === 'citation') return cut(r.title, 70);
  return 'Source ' + r.n + (titles[r.n] ? ': ' + cut(titles[r.n], 60) : '');
}

/** The kinds a written reference may say it is (the record's own kinds of source). */
export const CITATION_KINDS: readonly (readonly [string, string])[] = [
  ['', 'Not sure'], ['vital', 'A birth, marriage or death certificate'], ['church', 'A church register'], ['census', 'A census'],
  ['book', 'A book or journal'], ['newspaper', 'A newspaper'], ['military', 'A military record'], ['immigration', 'Passenger list or citizenship papers'],
  ['probate', 'A will'], ['other', 'Something else'],
];

/* ---------- where a line of the life stands on the page ---------- */

/** One key for a line of a life, the same from the profile (LifeItem) and from "A life over time" (life.ts):
    which list it is in, its first year, and its words. The life view marks each entry with it (`data-lk`), so the
    editor can put an edit button beside the entry it changes. */
export function lifeKey(group: 'home' | 'event' | 'work', year: number | null | undefined, words: string): string {
  return group + '|' + (year || '') + '|' + String(words || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 60);
}
/** The key of a line of the profile. */
export function itemKey(i: Pick<LifeItem, 'type' | 'fromYear' | 'title' | 'text' | 'place'>): string {
  return lifeKey(i.type, i.fromYear, i.type === 'home' ? i.place : i.title || i.text);
}
/** The key of an entry of "A life over time" (null: an entry no profile line stands behind, such as a picture). */
export function entryKey(e: { type: string; kind: string; year: number | null; text: string; placeText: string; occupation?: { title?: string } | null; milestone?: { title?: string } | null }): string | null {
  if (e.type === 'home' || (e.type === 'self' && e.kind === 'residence')) return lifeKey('home', e.year, e.placeText);
  if (e.type === 'occupation') return lifeKey('work', e.year, (e.occupation && e.occupation.title) || e.text);
  if (e.type === 'milestone') return lifeKey('event', e.year, (e.milestone && e.milestone.title) || e.text);
  if (e.type === 'self' || e.type === 'event') return lifeKey('event', e.year, e.text);
  /* the person's own birth or death: the life view carries the research's timeline words for it */
  if (e.type === 'fact' && e.text) return lifeKey('event', e.year, e.text);
  return null;
}
