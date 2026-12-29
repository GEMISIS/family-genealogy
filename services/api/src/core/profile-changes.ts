/**
 * "Edit profile": changes to the fields of a person's page, made from the page itself.
 *
 * Phase 1 (docs/spec.md, "Edit profile"): a member changes their OWN page — the header (name, birth
 * surname, other names, sex, the portrait among their pictures), About, Born, homes, life events
 * and work — and says how they know (a link, a written citation, a source already in the record, or
 * "I know this myself"). What a member whose link an administrator has confirmed says about
 * themselves applies at once; a member whose link is only self-confirmed waits for an administrator.
 * An administrator's change applies at once, to anyone. A change about anyone else is refused (403).
 *
 * Every change is one suggestion of kind `profile` (core/suggestions.ts `create` with `profile`):
 * one that applies at once is stored already approved, in the same transaction that applies it, so
 * the change log's entries all carry its id. One that waits is applied by the administrator's
 * decision through the same planner (`planProfileChange`).
 *
 * The planner writes through the record's own writers, so the marks the import respects are the
 * same whoever writes: the person record through `planPeople` (fields marked in `site_fields`),
 * names, milestones and work through `planFact`, homes through `planLifeEvent`.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { FactType, ReadFact } from '../db/facts';
import { FACTS, FactError, MILESTONE_KINDS, attachSources, factOut, loadFact, newFactId, organizationIndex, planDeleteFact, planFact, readFact } from '../db/facts';
import { JOURNEY_SOURCE_BASE as SITE_SOURCE_BASE, SOURCE_SPEC } from '../db/importer';
import { planLifeEvent } from '../db/life-writer';
import { citationShown, hiddenFieldsOf, hides, lineShown } from '../db/hidden';
import { PART_ROW_COLUMNS, derivedBirthOf, partMark, planNameParts, storedParts } from '../db/name-parts';
import { planPeople } from '../db/people-writer';
import { canonical, livedPlaces, mediaFileOf, placeIdOf, placeName, sourceIdOf, sourceRow, yearIn } from '../db/records';
import { Plan, selectIn } from '../db/sync';
import type { TableSpec } from '../db/sync';
import { loadPeopleFull } from '../db/tree-store';
import type { Db, Queryable, Row } from '../db/types';
import type { DocStore } from '../db/documents';
import type { BlobStore, Crop, ImageProcessor, KV } from '../ports';
import { GONE_MEMBER, authorNameOf, typedName } from './author-name';
import { deathsReported, holderSaidDead, isLiving } from './deaths';
import type { DecidedBy, NoticeService, ProfileMessage } from './notices';
import { onceEach, organizationsById } from './facts';
import type { NameNow } from './name-fields';
import { NAME_MAX, isBirthNameKey, isNameKey, nameChange, namePartsSummary, nameWith, readNameFields, readOldGiven } from './name-fields';
import type { AnyNamePart, NameParts } from './name-parts';
import { ALL_NAME_PARTS, NAME_PARTS, nameAtBirth } from './name-parts';
import { planCopyNote } from './audit';
import type { Cited, SourceHow, Warning } from './cited';
import { MARK_NEEDED, READ_AS_STORED, WHY_BETTER, beforeTheirTime, beforeWords, ceilingOf, gradeHeld, neededWords, replacedWords, replacesOf, shownHow, sourceHow, sourceKey, statesSomething, toldTitle, uncitedIn, warningsOf } from './cited';
import type { Checkable, SourceChecks } from './source-checks';
import { NARRATIVE_MAX, composeNarrative, measureChange } from './narrative';
import { StoryDraftError } from './blocks';
import type { StoryDiff } from './story-md';
import { LIFE_STORY, SOURCE_KEY_RE, documentDiff, numberKeys, storyMdRefs, tidyDocument, validateStoryMd } from './story-md';
import { keepUnseen, shownIn, withoutUnseen } from './unseen';
import type { DraftPicture, SentPictures } from './story-pictures';
import { readStoryPictures } from './story-pictures';
import type { NewSource } from './story-sources';
import { knownSources, newSourcesOf } from './story-sources';
import { candidatesFor, linkedPeople, planNewPerson, refuseNamesake, validateNewPerson } from './tag-people';
import type { LikelyPerson } from './setup';
import { TagError } from '../db/tag-writer';
import type { NewPersonProposal } from '../db/tag-writer';
import type { ConnectionOp, ConnectionRelation } from './profile-links';
import { shownChanges } from './hidden-changes';
import type { LifeOp } from './profile-life';
import { LIFE_REMOVALS, derivedFacts, discardWaitingPicture, duplicateEntries, isLifeOp, lifeBeforeAfter, lifeFacts, lifeKeyOf, lifeNeedsAdmin, lifeNeedsSource, lifeSetsGrade, lifeSummary, lifeValueNow, picturePeople, planKeepPicture, planLifeRecord, prepareLifeOp, readLifeOp, sharedWith, storeWaitingPicture } from './profile-life';
import type { Duplicate } from './profile-duplicates';
import { findDuplicates } from './profile-duplicates';
import { MAX_STORY_PICTURES, findPictureUpload, preparePicture } from './story';
import { CONNECTION_RELATIONS, connectionBeforeAfter, connectionKey, connectionSides, connectionSummary, connectionsOf, hiddenInTheWay, linkValue, linksHiddenNear, linksHiddenThere, otherOf, planConnection, prepareConnection, readConnectionOp, roleWord } from './profile-links';
import type { Approver, Needs, WhoApproves } from './profile-approvals';
import { ProfileError, agreedOf, allSettled, approversOf, needsNow, sideOf, unsettledSides, whoApproves } from './profile-approvals';
import { patchContext, sanitizeBioHtml, validatePatch } from './overlays';
import { endedWord } from './tree';
import { PatchError, applyOps } from './patch';
import { iso } from './profile';
import type { MemberChanges } from './hand';
import { OWN_PAGE_ONLY, actorOf, askedAbout, holdersAmong, isConfirmed } from './hand';
import type { TagService } from './tags';
import { allowToday } from './rate';
import { inTime } from './web-files';
import { isPicture, isRemoval, takesAway, there } from './removals';
import type { ResearchService } from './research';
import { BRANCH_CLOSED_MESSAGE } from './research';
import type { DocumentRefs, LifeStoryView, PersonBrief, Snapshot, TreeService } from './snapshot';
import { briefById, documentRefs, lifeStoryView } from './snapshot';
import { looksLikeStreetAddress } from './story';
import type { SuggestionService, SuggestionSource } from './suggestions';
import { MAX_SET_ROWS, WITHDRAWN_NOTE, storyContext } from './suggestions';
import type { Person, SessionUser, Source } from './types';
import { asHttpUrl, asText, isId, isPlainObject } from './validate';
import { placeWritten } from './washington';
import { LONG_SOURCE, longSource } from './web-files';

// ---------------------------------------------------------------------------------------------
// shapes
// ---------------------------------------------------------------------------------------------

/**
 * How the sender knows. Phase 2 adds `upload` and `picture`. `ref`: what the life story sent with it marks
 * the source by, `[^ref]` (core/story-sources.ts); one it does not mark is for the whole of the text.
 */
export type SourceRef = SourceHow &
  (
    | { kind: 'link'; url: string; title: string; citation?: string; quote?: string; ref?: string }
    | { kind: 'citation'; title: string; citation: string; quote?: string; sourceKind?: string; ref?: string }
    | { kind: 'existing'; n: number; note?: string }
    | { kind: 'self'; note?: string }
  );

export interface DatePlace {
  d?: string | null;
  p?: string | null;
  /** From the place control: the modern country and region of `p`. */
  cc?: string;
  rg?: string;
}

export const PROFILE_NAME_KINDS = ['birth', 'married', 'alias', 'spelling', 'nickname'] as const;
export type ProfileNameKind = (typeof PROFILE_NAME_KINDS)[number];
/** Kinds of life event a page offers (a census or a residence milestone is the research's). */
export const LIFE_EVENT_KINDS = MILESTONE_KINDS.filter((k) => k !== 'census' && k !== 'residence');

export interface LifeItemIn {
  type: 'home' | 'event' | 'work';
  /** event: one of LIFE_EVENT_KINDS. */
  kind?: string;
  /** event and work: what it was ("Teacher", "Confirmed at St Mary's"). */
  title?: string;
  /** The date as written ("about 1998", "3 May 2001"); for work, when it began. */
  date?: string;
  /** When it ended, as written (event, work). */
  end?: string;
  /** home: the first and last year of the stay. `toYear` of an event added from My story: the last year of it; left out on an edit: kept. */
  fromYear?: number;
  toYear?: number | null;
  /** A town (never a street address): text, or {name, cc, rg} from the place control. */
  place?: string | { name: string; cc?: string; rg?: string };
  /** A sentence in the person's own words. */
  text?: string;
  /** work, event: the employer, school, church… by name. */
  organization?: string;
  /** An office, an election, a court case…: how it came out, and what is particular to it. Left out on an edit: kept. */
  outcome?: string;
  detail?: Record<string, string | number> | null;
  /** work: the trade or sector. Left out on an edit: kept. */
  sector?: string;
}

export type ProfileOp =
  | { op: 'fields'; fields: ProfileFields; was: Record<string, unknown> }
  | { op: 'name-add'; name: { kind: ProfileNameKind; full: string; fromYear?: number } }
  | { op: 'name-remove'; id: string; reason: string }
  | { op: 'life-add'; item: LifeItemIn }
  | { op: 'life-edit'; id: string; item: LifeItemIn; was?: Record<string, unknown> }
  | { op: 'life-remove'; id: string; reason: string }
  | { op: 'portrait'; mediaId: string }
  /** The paragraphs of the narrative (the research's `bio`), one at a time. `index`: where, counted from 0; `was`: the paragraph as shown. */
  | { op: 'paragraph-add'; text: string; index?: number }
  | { op: 'paragraph-edit'; index: number; text: string; was: string }
  | { op: 'paragraph-remove'; index: number; reason: string; was: string }
  /** The person's own parents, partners and children (core/profile-links.ts). */
  | ConnectionOp
  /** Someone new on their own, linked to nobody: `POST /api/people` only (`ProfileEditService.addPerson`), never a page's change. */
  | PersonAddOp
  /** Journeys, pictures, service records and their battles (core/profile-life.ts). */
  | LifeOp;

export interface PersonAddOp {
  op: 'person-add';
  person: NewPersonProposal;
  allowDuplicate?: true;
}

/** The fields of a page a `fields` change may set. */
export interface ProfileFields {
  name?: string;
  sex?: 'M' | 'F' | 'U';
  birthSurname?: string | null;
  /** The name in parts (core/name-fields.ts). Sent without `name`, they make it. */
  given?: string | null;
  middle?: string | null;
  surname?: string | null;
  suffix?: string | null;
  nickname?: string | null;
  /** The middle names at birth, beside `birthSurname` and by its rule. */
  birthMiddle?: string | null;
  /** The person's own words; an administrator may only empty it, with a reason (`note`). */
  about?: string | null;
  born?: DatePlace;
  died?: DatePlace;
  buried?: { p?: string | null; u?: string | null; cc?: string; rg?: string };
  /** false (or null): no longer marked as living. A member's report that someone living has died goes to administrators only. */
  living?: boolean | null;
  /** The life story, one markdown document (core/story-md.ts); in a change it may mark sources by `ref`. `summary` is the old form of its first line. */
  narrative?: string | null;
  /** The research's texts: the summary line, the evidence, "where the paper runs out", the research note. */
  summary?: string | null;
  evidence?: string | null;
  wall?: string | null;
  changes?: string | null;
  /** An administrator's judgement only: how sure the record is of the person, and their branch. */
  status?: 'confirmed' | 'probable' | 'lead' | 'rejected' | 'unknown';
  group?: string | null;
}

/** Fields made of parts that change one at a time (`born.d`, `died.p`, `buried.u`). */
export const PART_FIELDS: Record<'born' | 'died' | 'buried', readonly ('d' | 'p' | 'u')[]> = { born: ['d', 'p'], died: ['d', 'p'], buried: ['p', 'u'] };
/** The research's single texts a page shows. */
export const TEXT_FIELDS = ['summary', 'evidence', 'wall', 'changes'] as const;
/** Fields only an administrator sets (a judgement about the evidence, or the research's grouping). */
export const ADMIN_FIELDS = ['status', 'group'] as const;
const GRADES = ['confirmed', 'probable', 'lead', 'rejected', 'unknown'] as const;

export interface ProfileChange {
  op: ProfileOp;
  sources: SourceRef[];
  /** A few words for whoever looks at it (at most 600 characters). */
  note?: string;
  /** The new pictures its life story shows, stored waiting (core/story-pictures.ts); they join the gallery with it. */
  pictures?: DraftPicture[];
  /** Sent through an assistant: what its sources can carry, and what it replaces that rests on one (core/cited.ts). */
  cited?: Cited;
}

export interface Field<T> {
  /** The fact's stable key: what a waiting change about it targets (`field:<name>`). */
  key: string;
  value: T;
  /** Source numbers cited for this field (citations of the field, and for a name or a date the record's own sources). */
  sources: number[];
  /** An administrator has hidden the field: it is not offered for editing. */
  hidden?: true;
  /** When the field was last changed on the site (it is then kept by the import). */
  setOnSite?: string;
  editable: boolean;
  /** What happens when the caller changes or empties this field: it shows at once, or an administrator checks it first. Setting an empty field is always new information. */
  onChange: Outcome;
  /** born, died, buried: the same for each part on its own (d, p; u for buried). */
  parts?: Record<string, Outcome>;
  /** Whether the caller may empty it (a value is there and it may be emptied). */
  removable: boolean;
  /** subject / parent: after their agreement an administrator decides as well (a critical fact that has a value). */
  alsoAdmin?: true;
  /** research: as the research wrote it; site: changed on the site (kept by the import); own: the person's own words. */
  origin: FactOrigin;
  /** Ids of the waiting changes about it that the caller may see (in `pending`). */
  waiting: string[];
  /** died, buried, living: for this caller a change is a report that someone living has died, for administrators only. */
  report?: true;
  /** Who suggested and who kept its latest change made on the site (research facts have none). */
  attribution?: Attribution;
  /** birthSurname with nothing recorded: the one derived from a parent's surname inside the name (saving a value records the real one). */
  derived?: string;
  /** The name's parts: set on the site, or read from the display name (an empty one too). */
  reading?: 'set' | 'derived';
}

/**
 * What saving a change does for this caller: shows at once; waits for an administrator; or waits for the person it
 * is about (`subject`) or a parent of an account-less child (`parent`) first.
 */
export type Outcome = 'at-once' | 'admin' | 'subject' | 'parent';
export type FactOrigin = 'research' | 'site' | 'own';

/** One paragraph of the narrative (the research's `bio`). */
export interface ParagraphView {
  key: string;
  index: number;
  /** As stored (may hold <b>, <i>, <em>). */
  text: string;
  sources: number[];
  editable: boolean;
  removable: boolean;
  onChange: Outcome;
  alsoAdmin?: true;
  origin: FactOrigin;
  waiting: string[];
  attribution?: Attribution;
}

/** Every fact a profile page shows, in one shape. `op`: the change that edits it (`fields`, `name-remove`, `life-edit`, `paragraph-edit`, `portrait`). */
export interface FactView {
  key: string;
  label: string;
  op: string;
  value: unknown;
  editable: boolean;
  removable: boolean;
  onChange: Outcome;
  alsoAdmin?: true;
  sources: number[];
  origin: FactOrigin;
  waiting: string[];
  hidden?: true;
  attribution?: Attribution;
  /** An entry of the life that is not a fact of its own: the fact whose dialog changes it. */
  derivedFrom?: string;
  /** The same, when that fact is on someone else's page (a child's birth). */
  opens?: { personId: string; key: string };
  /** Lines of the life the entry carries (the research's words for the same event). */
  also?: string[];
  /** Why it cannot be changed here. */
  why?: string;
  /** The ways of removing it (a journey: take this person off it, or remove it for everyone), and what the first does. */
  onRemove?: Outcome;
  removes?: { op: string; onChange: Outcome; alsoAdmin?: true; others?: number }[];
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
  /** research: written by the family research (not changed here: "Tell us this is wrong"). self: added by the person. site: added on the site by someone else. */
  origin: 'research' | 'self' | 'site';
  editable: boolean;
  /** What happens when the caller changes or removes this line. */
  onChange?: Outcome;
  alsoAdmin?: true;
  key?: string;
  removable?: boolean;
  factOrigin?: FactOrigin;
  /** Ids of the waiting changes about this line that the caller may see. */
  waiting?: string[];
  attribution?: Attribution;
  /** Added from "My story" and waiting for an administrator (shown to its author and administrators). */
  pending?: true;
  /** event: how it came out and what is particular to it (offices, elections, court cases…). */
  outcome?: string;
  detail?: unknown;
  /** work: the trade or sector. */
  sector?: string;
}

export interface ChangeView {
  id: string;
  summary: string;
  op: ProfileOp;
  sources: SourceRef[];
  created: string;
  by: { name: string; mine: boolean };
  state: 'waiting' | 'applied' | 'declined' | 'withdrawn';
  /** The people who may still agree besides an administrator (empty when only an administrator answers). */
  waitingOn: PersonBrief[];
  note?: string;
  decidedRole?: string;
  decidedAt?: string;
  canWithdraw: boolean;
  /** While it waits: who answers now (an administrator once the person has agreed to a critical change). */
  needs?: Needs;
  /** The person (or a parent) has agreed; it waits for an administrator as well. */
  agreed?: true;
  /** The change set it was sent in, or null (sent on its own). */
  setId: string | null;
  /** How it was sent: on the site, or through an assistant. */
  via: 'web' | 'mcp';
  /** Where it was decided (absent: not decided, or before this was kept). */
  decidedVia?: 'web' | 'mcp';
  /** It takes something out of the record (core/removals.ts): always for an administrator, on the site. */
  removal: boolean;
  /** The new pictures of a life story that came with it. */
  pictures?: DraftPicture[];
}

/** A change of the life story as it is reviewed: what differs, block by block, and what both sides need to be drawn. */
export interface LifeStoryReview extends Pick<StoryDiff, 'blocks' | 'words'> {
  /** What either side points at that is in the record. */
  refs: DocumentRefs;
  /** The sources that come with it, until it is kept (`[^ref]` in the text; one the text does not mark is for the whole of it). */
  newSources: NewSource[];
  /** The pictures that come with it, until it is kept. `url` is null for who may not open them yet. */
  newPictures: (DraftPicture & { url: string | null })[];
  /** Numbers of the record's sources whose marks come in and go out, and ids of its pictures. */
  sources: { added: number[]; removed: number[] };
  pictures: { added: string[]; removed: string[] };
}

export interface ProfileEdit {
  person: PersonBrief;
  /** The caller's own page. */
  mine: boolean;
  can: {
    edit: boolean;
    why?: 'not_own_page' | 'link_unconfirmed';
    outcome: 'at-once' | 'admin';
    /** Whatever a member changes here applies at once (core/hand.ts), but for a picture where its own `onChange` says who is asked. */
    direct?: true;
    /** Someone else's page: who agrees to a change (`needs`), and those people. */
    approval?: { needs: Needs; by: PersonBrief[] };
  };
  header: {
    name: Field<string>;
    birthSurname: Field<string | null>;
    /** The first name alone; `middle` the middle names in use now, `birthMiddle` those at birth. */
    given: Field<string | null>;
    middle: Field<string | null>;
    birthMiddle: Field<string | null>;
    /** The whole name at birth, ready to show; null where it is the name in use now or is not known. */
    nameAtBirth: string | null;
    surname: Field<string | null>;
    suffix: Field<string | null>;
    nickname: Field<string | null>;
    sex: Field<'M' | 'F' | 'U'>;
    names: { id: string; key: string; kind: string; full: string; fromYear: number | null; sources: number[]; origin: string; factOrigin: FactOrigin; editable: boolean; removable: boolean; onChange: Outcome; alsoAdmin?: true; waiting: string[]; attribution?: Attribution }[];
    portrait: string | null;
    pictures: { mediaId: string; caption: string; photo: string | null; url: string | null; chosen: boolean; canBePortrait: boolean }[];
  };
  about: Field<string | null> & { by: PersonBrief | null; own: boolean };
  born: Field<DatePlace>;
  died: Field<{ d?: string; p?: string }>;
  buried: Field<{ p?: string; u?: string }>;
  living: Field<boolean>;
  /** The research's texts. */
  texts: { narrative: Field<string | null>; summary: Field<string | null>; evidence: Field<string | null>; wall: Field<string | null>; changes: Field<string | null> };
  /** What `texts.narrative` points at, for drawing it (absent when there is none). */
  lifeStory?: LifeStoryView;
  /** The narrative, paragraph by paragraph (derived from `texts.narrative`; for older pages). */
  paragraphs: ParagraphView[];
  /** An administrator's judgement: how sure the record is (the grade), and the branch. */
  status: Field<string>;
  group: Field<string | null>;
  life: LifeItem[];
  lists: { names: ListView; life: ListView; paragraphs: ListView; connections: Record<ConnectionRelation, ListView & { onNewPerson: Outcome }>; pictures: ListView & { asPortrait: boolean } };
  /** Entries of the life that seem to say the same thing twice; `keys[0]` is the one the others already tell. */
  duplicates: Duplicate[];
  /** The person's parents, partners and children, each a fact (phase 3). Brothers and sisters are not here: they share a parent. */
  connections: ConnectionFact[];
  /** Every fact above in one uniform list. */
  facts: FactView[];
  /** The waiting changes the caller may review (administrators: all; the person or an answering parent: all but death reports; a sender: their own), each tied to its fact `key`. */
  review: ProfileChangeItem[];
  sources: Record<string, { n: number; title: string; kind?: string; url?: string; checked?: string }>;
  /** Changes to this page that are waiting: the caller's own (an administrator sees all). */
  pending: ChangeView[];
}

/** One of the person's direct links, as a fact the page can change where it stands. */
export interface ConnectionFact {
  key: string;
  relation: ConnectionRelation;
  person: PersonBrief | null;
  /** parent and child: birth, adoptive, step, foster; partner: marriage, partnership. */
  kind: string;
  /** "mother", "adoptive father", "wife", "son". */
  role: string;
  grade: string;
  start: { d: string | null; p: string | null } | null;
  end: { d: string | null; reason: string | null } | null;
  /** What `was` compares for `connection-edit`. */
  value: Record<string, unknown>;
  editable: boolean;
  removable: boolean;
  /** Changing its kind or dates. */
  onChange: Outcome;
  alsoAdmin?: true;
  /** Removing it: always ends with an administrator (`alsoAdmin`), after the people who answer first. */
  onRemove: Outcome;
  sources: number[];
  origin: FactOrigin;
  waiting: string[];
  attribution?: Attribution;
}

/** Who suggested and who kept the latest change made on the site to a fact ("Suggested by Clara Linden, kept by an administrator on 25 Dec 2026"). */
export interface Attribution {
  proposedBy: Who;
  decidedBy: Who | null;
  /** self: the person changed their own page; admin: an administrator kept it (or made it); subject, parent: they agreed; members: both people of a link agreed. */
  decidedRole: string;
  when: string;
  /** The change it came from (in the page's history). */
  changeId: string;
}

/** Whether the caller may add to a list, and what adding does. */
export interface ListView {
  canAdd: boolean;
  onChange: Outcome;
  alsoAdmin?: true;
}

/** A refusal with the HTTP status and code the route passes on (core/profile-approvals.ts; re-exported here). */
export { ProfileError };

const refuse = (status: number, code: string, message: string, extra?: Record<string, unknown>): never => {
  throw new ProfileError(status, code, message, extra);
};
const invalid = (message: string): never => refuse(400, 'invalid_change', message);

export const ABOUT_MAX = 1200;
/** Sources one change may bring; a life story, which marks each where its text rests on it, and a set, which shares them among its changes, may bring more. */
export const MAX_SOURCE_REFS = 10;
export const MAX_STORY_SOURCE_REFS = 20;
/** Changes a day one member may make to their own page. */
export const OWN_CHANGES_PER_DAY = 100;
/** Changes others sent that one member may agree to in a day, where that applies them. */
export const ANSWERS_PER_DAY = 200;
/** Changes a day one member may make to other people's pages (as many as to their own, now that they apply at once: an afternoon of putting a branch right is ordinary use). */
export const OTHERS_CHANGES_PER_DAY = 100;
/** Changes one member may have waiting about one other person's page (those of a change set are not counted). */
export const WAITING_PER_PERSON = 5;
/** Changes one set may be sent with; sets one account may have with anything waiting, and may send in a day. */
export const MAX_SET_CHANGES = 40;
export const MAX_SETS_WAITING = 10;
export const SETS_PER_DAY = 30;
/** What the page showed, as a change says it back (`was`): the longest one text of it, and all of it as JSON. */
const WAS_TEXT_MAX = 60_000;
const WAS_MAX = 120_000;
const REASON_MIN = 3;
const REASON_MAX = 300;
const SOURCE_KIND_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** The kind of source "I know this myself" makes, and its `checked` badge. */
export const FAMILY_STATEMENT_KIND = 'family-statement';

// ---------------------------------------------------------------------------------------------
// reading a change (pure)
// ---------------------------------------------------------------------------------------------

const present = (v: unknown) => v !== undefined && v !== null && v !== '';
const optText = (v: unknown, max: number, what: string, multiline = false): string | undefined => {
  if (!present(v)) return undefined;
  const t = asText(v, { max, multiline, noAngles: true });
  return t === null ? invalid(`${what} must be plain text of at most ${max} characters.`) : t || undefined;
};
const reason = (v: unknown): string => {
  const t = asText(v, { min: REASON_MIN, max: REASON_MAX, multiline: true, noAngles: true });
  return t === null ? refuse(400, 'reason_required', `Say in a few words why (${REASON_MIN} to ${REASON_MAX} characters).`) : t;
};

function placeIn(v: unknown, what: string): LifeItemIn['place'] | undefined {
  if (!present(v)) return undefined;
  if (isPlainObject(v)) {
    const name = asText(v.name, { min: 1, max: 160, noAngles: true });
    if (name === null) return invalid(`${what}: name the town or village.`);
    const out: { name: string; cc?: string; rg?: string } = { name };
    if (present(v.cc)) {
      if (typeof v.cc !== 'string' || !/^[A-Z]{2}$/.test(v.cc)) return invalid(`${what}: cc must be a two-letter country code.`);
      out.cc = v.cc;
      if (present(v.rg)) {
        if (typeof v.rg !== 'string' || !/^[A-Za-z0-9-]{1,12}$/.test(v.rg)) return invalid(`${what}: rg must be a region code.`);
        out.rg = v.rg;
      }
    }
    out.name = placeWritten(name, out.cc, out.rg);
    return out;
  }
  const t = asText(v, { min: 1, max: 160, noAngles: true });
  return t === null ? invalid(`${what} must be a town as plain text (at most 160 characters).`) : placeWritten(t);
}
const placeText = (p: LifeItemIn['place']): string => (p === undefined ? '' : typeof p === 'string' ? p : p.name);

function year(v: unknown, what: string, nowMs: number): number | undefined {
  if (!present(v)) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1000 || v > new Date(nowMs).getUTCFullYear()) return invalid(`${what} must be a year.`);
  return v;
}

function detailIn(v: unknown): LifeItemIn['detail'] {
  if (!present(v)) return null;
  if (typeof v === 'string') return { text: asText(v, { min: 1, max: 3000, multiline: true, noAngles: true }) ?? invalid('item.detail must be plain text of at most 3000 characters.') };
  if (!isPlainObject(v) || Object.keys(v).length > 12) return invalid('item.detail is a sentence, or a few named values ({office, party, opponent, votes}).');
  const out: Record<string, string | number> = {};
  for (const [k, x] of Object.entries(v)) {
    if (!/^[a-z][a-z_]{0,39}$/.test(k)) invalid('item.detail has a name that cannot be used.');
    if (!present(x)) continue;
    out[k] = typeof x === 'number' && Number.isFinite(x) ? x : (asText(x, { min: 1, max: 1000, multiline: true, noAngles: true }) ?? invalid(`item.detail.${k} must be plain text or a number.`));
  }
  return Object.keys(out).length ? out : null;
}

const TITLE_NEEDED = 'Say what it was (item.title).';
/** Kinds of event "My story" offers beside those of a page. */
const STORY_ONLY_KINDS = ['birth', 'baptism', 'marriage'] as const;

/** `editing`: a line that exists may be of any kind the record has (a census, a residence), and keeps its own when none is sent. */
function lifeItemIn(v: unknown, nowMs: number, editing = false): LifeItemIn {
  if (!isPlainObject(v)) return invalid('item must be an object: {type: "home" | "event" | "work", …}.');
  if (v.type !== 'home' && v.type !== 'event' && v.type !== 'work') return invalid('item.type must be home, event or work.');
  const item: LifeItemIn = { type: v.type };
  const place = placeIn(v.place, 'item.place');
  if (place !== undefined) item.place = place;
  const text = optText(v.text, 600, 'item.text', true);
  if (text) item.text = text;
  const date = optText(v.date, 80, 'item.date');
  if (date) item.date = date;
  if (v.type === 'home') {
    const from = year(v.fromYear, 'item.fromYear', nowMs);
    const to = year(v.toYear, 'item.toYear', nowMs);
    if (from !== undefined) item.fromYear = from;
    if (to !== undefined) item.toYear = to;
    if (from !== undefined && to !== undefined && to < from) return invalid('The last year cannot be before the first.');
    if (!place) return invalid('A home needs its town or village (item.place).');
    return item;
  }
  const end = optText(v.end, 80, 'item.end');
  if (end) item.end = end;
  const title = optText(v.title, 200, 'item.title');
  // (an event of My story may be a place alone: `planProfileChange` knows which line it is)
  if (!title && !(editing && v.type === 'event' && place)) return invalid(v.type === 'work' ? 'Say what the work was (item.title).' : TITLE_NEEDED);
  if (title) item.title = title;
  const organization = optText(v.organization, 200, 'item.organization');
  if (organization) item.organization = organization;
  if (v.type === 'work' && v.sector !== undefined) item.sector = optText(v.sector, 120, 'item.sector') ?? '';
  if (v.type === 'event') {
    if (v.outcome !== undefined) item.outcome = optText(v.outcome, 200, 'item.outcome') ?? '';
    if (v.detail !== undefined) item.detail = detailIn(v.detail);
    const kind = v.kind ?? (editing ? undefined : 'other');
    const kinds: readonly string[] = editing ? [...MILESTONE_KINDS, ...STORY_ONLY_KINDS] : LIFE_EVENT_KINDS;
    if (editing && v.toYear !== undefined) item.toYear = year(v.toYear, 'item.toYear', nowMs) ?? null;
    if (kind !== undefined) item.kind = typeof kind === 'string' && kinds.includes(kind) ? kind : invalid(`item.kind must be one of ${kinds.join(', ')}.`);
  }
  return item;
}

function datePlaceIn(v: unknown, what: 'born' | 'died' | 'buried' = 'born'): DatePlace & { u?: string | null } {
  const parts = PART_FIELDS[what];
  if (!isPlainObject(v)) return invalid(`${what} must be an object: {${parts.join(', ')}, cc?, rg?}.`);
  for (const k of Object.keys(v)) if (![...parts, 'cc', 'rg'].includes(k)) invalid(`${what} has an unknown field "${k.slice(0, 20)}".`);
  const out: DatePlace & { u?: string | null } = {};
  if (parts.includes('d') && 'd' in v) out.d = present(v.d) ? (optText(v.d, 120, `${what}.d`) ?? null) : null;
  if ('p' in v) out.p = present(v.p) ? (optText(v.p, 200, `${what}.p`) ?? null) : null;
  if (parts.includes('u') && 'u' in v) out.u = present(v.u) ? (asHttpUrl(v.u) ?? invalid(`${what}.u must be an http(s) address (the grave's page on a memorial site).`)) : null;
  if (present(v.cc)) {
    if (typeof v.cc !== 'string' || !/^[A-Z]{2}$/.test(v.cc)) invalid(`${what}.cc must be a two-letter country code.`);
    if (!out.p) invalid(`${what}.cc goes with a place (${what}.p).`);
    out.cc = v.cc as string;
    if (present(v.rg)) {
      if (typeof v.rg !== 'string' || !/^[A-Za-z0-9-]{1,12}$/.test(v.rg)) invalid(`${what}.rg must be a region code.`);
      out.rg = v.rg as string;
    }
  }
  if (!parts.some((x) => x in out)) invalid(`${what}: give ${parts.join(' and/or ')}.`);
  if (out.p) out.p = placeWritten(out.p, out.cc, out.rg);
  return out;
}

/** `assistant`: each says what it says of the fact and how it was read (core/cited.ts); of anybody else's that is not read. */
export function sourceRefs(v: unknown, max = MAX_SOURCE_REFS, assistant = false): SourceRef[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > max) return refuse(400, 'invalid_source', `sources must be a list of at most ${max}.`);
  const out: SourceRef[] = [];
  const refs = new Set<string>();
  for (const [i, raw] of v.entries()) {
    // (which of them is only said where there is more than one, or an assistant or an editor has named it)
    const bad = (m: string): never => refuse(400, 'invalid_source', v.length > 1 || (isPlainObject(raw) && present(raw.ref)) ? `sources[${i}]: ${m}` : m);
    if (!isPlainObject(raw)) return bad('Each source must be an object with a kind.');
    // as a story's are written, {ref?, title, url?, citation?, quote?}, a source says its kind by what it has
    const kind = raw.kind ?? (present(raw.url) ? 'link' : present(raw.title) ? 'citation' : undefined);
    if (present(raw.ref)) {
      if (typeof raw.ref !== 'string' || !SOURCE_KEY_RE.test(raw.ref)) bad(`the ref "${String(raw.ref).slice(0, 40)}" is not valid. A ref is small letters, digits and hyphens, a letter first, at most 32 (for example "mill-deed").`);
      if (refs.has(raw.ref as string)) bad(`the ref "${raw.ref as string}" is given to another source too. Each source has a ref of its own.`);
      if (kind === 'existing') bad(`a source of the record is marked by its number, [^${String(raw.n).slice(0, 12)}], and has no ref.`);
      if (kind === 'self') bad('"I know this myself" is said of the whole text: it has no ref.');
      refs.add(raw.ref as string);
    }
    const ref = present(raw.ref) ? { ref: raw.ref as string } : {};
    const quote = present(raw.quote) ? (asText(raw.quote, { max: 3000, multiline: true }) ?? bad('A quote can be at most 3000 characters.')) : undefined;
    switch (kind) {
      case 'link': {
        if (longSource(raw.url)) bad(LONG_SOURCE);
        const url = asHttpUrl(raw.url) ?? bad('A link must be an http(s) address.');
        const title = asText(raw.title, { min: 1, max: 300, noAngles: true }) ?? bad('Give the link a title (at most 300 characters).');
        const citation = present(raw.citation) ? (asText(raw.citation, { max: 2000, multiline: true, noAngles: true }) ?? bad('A citation can be at most 2000 characters.')) : undefined;
        out.push({ kind: 'link', url, title, ...(citation ? { citation } : {}), ...(quote ? { quote } : {}), ...ref });
        break;
      }
      case 'citation': {
        const title = asText(raw.title, { min: 1, max: 300, noAngles: true }) ?? bad('Give the source a title (at most 300 characters).');
        const citation = asText(raw.citation, { min: 1, max: 2000, multiline: true, noAngles: true }) ?? bad('Say where it can be found: the book and page, the certificate, the record office reference (at most 2000 characters).');
        const cited: SourceRef = { kind: 'citation', title, citation, ...(quote ? { quote } : {}), ...ref };
        if (present(raw.sourceKind)) {
          if (typeof raw.sourceKind !== 'string' || !SOURCE_KIND_RE.test(raw.sourceKind) || raw.sourceKind === FAMILY_STATEMENT_KIND) bad('sourceKind must be a kind of source (certificate, book, census…).');
          cited.sourceKind = raw.sourceKind as string;
        }
        out.push(cited);
        break;
      }
      case 'existing': {
        if (typeof raw.n !== 'number' || !Number.isInteger(raw.n) || raw.n < 1) bad('n must be the number of a source in the record.');
        const note = present(raw.note) ? (asText(raw.note, { max: 600, multiline: true, noAngles: true }) ?? bad('A note can be at most 600 characters.')) : undefined;
        out.push({ kind: 'existing', n: raw.n as number, ...(note ? { note } : {}) });
        break;
      }
      case 'self': {
        const note = present(raw.note) ? (asText(raw.note, { max: 600, multiline: true, noAngles: true }) ?? bad('A note can be at most 600 characters.')) : undefined;
        out.push({ kind: 'self', ...(note ? { note } : {}) });
        break;
      }
      case 'upload':
      case 'picture':
        return bad('A scan or a picture as a source is not offered yet. Use a link, a written citation, a source in the record, or "I know this myself".');
      default:
        return bad('A source kind is link, citation, existing or self.');
    }
    if (assistant) Object.assign(out[out.length - 1] as SourceRef, sourceHow(raw, (out[out.length - 1] as SourceRef).kind, bad));
  }
  return out;
}

/** Runs a check of a document, whose refusal is one of the change. */
function lifeStory<T>(check: () => T): T {
  try {
    return check();
  } catch (e) {
    if (e instanceof StoryDraftError) return invalid(e.message);
    throw e;
  }
}

/** Checks a life story against the record as it is now: it is a story's document (core/story-md.ts), and may show the pictures and mark the sources that come with it. */
const checkLifeStory = (markdown: string, snap: Snapshot, { sources, pictures }: Pick<ProfileChange, 'sources' | 'pictures'>): string =>
  lifeStory(() => validateStoryMd(markdown, storyContext(snap, new Set(pictures?.map((p) => p.id)), newRefs(sources)), LIFE_STORY)).markdown;

/** The sources a change brings that the record may not have yet, in the shape stories have them. */
const newRefs = (sources: readonly SourceRef[]): SuggestionSource[] =>
  sources.flatMap((r) => (r.kind === 'link' || r.kind === 'citation' ? [{ ...(r.ref ? { ref: r.ref } : {}), title: r.title, ...(r.kind === 'link' ? { url: r.url } : {}), ...(r.citation ? { citation: r.citation } : {}), ...(r.quote ? { quote: r.quote } : {}) }] : []));

/**
 * The sources of a life story: those sent, those of the set (`shared`) that its text marks, and those of
 * the record it marks that the text before did not, for marking a source says how the sender knows.
 */
function lifeStorySources(text: string, was: unknown, sent: readonly SourceRef[], shared: readonly SourceRef[]): SourceRef[] {
  const { keys, sources: marked } = storyMdRefs(text);
  const before = typeof was === 'string' ? storyMdRefs(was).sources : [];
  const out = [...sent];
  const named = new Set(out.flatMap((r) => ('ref' in r && r.ref ? [r.ref] : [])));
  for (const r of shared) if ('ref' in r && r.ref && keys.includes(r.ref) && !named.has(r.ref)) out.push(r);
  for (const n of marked) if (!before.includes(n) && !out.some((r) => r.kind === 'existing' && r.n === n)) out.push({ kind: 'existing', n });
  return out;
}

/** Refuses what no page can have shown: `was` is the sender's word for it, and is held to a size like everything sent. */
function boundedWas(was: unknown): void {
  const long = (v: unknown): boolean => (typeof v === 'string' ? v.length > WAS_TEXT_MAX : v !== null && typeof v === 'object' && Object.values(v).some(long));
  if (was !== undefined && (long(was) || JSON.stringify(was).length > WAS_MAX)) invalid('was is longer than anything a page shows: send the values as the page showed them.');
}

/** Checks the shape of a change. Throws ProfileError(400). What it points at is checked when it is planned. `shared`: the sources of the set it is in, used when it brings none. */
export function validateProfileChange(body: unknown, nowMs: number, opts: { admin?: boolean; shared?: readonly SourceRef[]; assistant?: boolean } = {}): ProfileChange {
  if (!isPlainObject(body) || !isPlainObject(body.op)) return invalid('Send {op: {op: "fields" | "name-add" | …, …}, sources: […]}.');
  // a removal says why; an administrator "can just edit": their reason is optional (kept in the change log when given)
  const why = (v: unknown): string => {
    if (!opts.admin) return reason(v);
    if (!present(v)) return '';
    return asText(v, { min: 1, max: REASON_MAX, multiline: true, noAngles: true }) ?? refuse(400, 'invalid_change', `The reason is plain text of at most ${REASON_MAX} characters.`);
  };
  const raw = body.op;
  // before anything of it is read: it is compared, and a life story's is parsed
  boundedWas(raw.was);
  let sources = sourceRefs(body.sources, raw.op === 'fields' && isPlainObject(raw.fields) && typeof raw.fields.narrative === 'string' ? MAX_STORY_SOURCE_REFS : undefined, opts.assistant);
  const note = optText(body.note, 600, 'note', true);
  let op: ProfileOp;
  switch (raw.op) {
    case 'fields': {
      if (!isPlainObject(raw.fields) || !Object.keys(raw.fields).length) return invalid('fields must name at least one field.');
      const f = raw.fields;
      const fields: Extract<ProfileOp, { op: 'fields' }>['fields'] = {};
      for (const k of Object.keys(f)) {
        if (!['name', ...ALL_NAME_PARTS, 'sex', 'birthSurname', 'about', 'born', 'died', 'buried', 'living', 'narrative', ...TEXT_FIELDS, ...ADMIN_FIELDS].includes(k)) return invalid(`"${k.slice(0, 30)}" is not a field of the page that can be changed here.`);
      }
      if ('name' in f) fields.name = asText(f.name, { min: 1, max: 200, noAngles: true }) ?? invalid('name must be 1 to 200 characters of plain text.');
      Object.assign(fields, readNameFields(f, invalid));
      if ('sex' in f) fields.sex = f.sex === 'M' || f.sex === 'F' || f.sex === 'U' ? f.sex : invalid('sex must be M, F or U.');
      if ('birthSurname' in f) fields.birthSurname = present(f.birthSurname) ? (asText(f.birthSurname, { min: 1, max: 200, noAngles: true }) ?? invalid('birthSurname must be at most 200 characters of plain text.')) : null;
      if ('about' in f) fields.about = present(f.about) ? (asText(f.about, { min: 1, max: ABOUT_MAX, multiline: true, noAngles: true }) ?? invalid(`About is plain text of at most ${ABOUT_MAX} characters, without < or >.`)) : null;
      if ('born' in f) fields.born = datePlaceIn(f.born, 'born');
      if ('died' in f) fields.died = datePlaceIn(f.died, 'died');
      if ('buried' in f) fields.buried = datePlaceIn(f.buried, 'buried') as ProfileFields['buried'];
      if ('living' in f) fields.living = f.living === true ? true : f.living === false || f.living === null ? false : invalid('living must be true or false.');
      if ('narrative' in f) {
        if ('summary' in f) return invalid('Send the life story (narrative) or the summary line, not both.');
        const text = f.narrative;
        fields.narrative = text === null || text === undefined ? null : lifeStory(() => tidyDocument(text, LIFE_STORY)) || null;
      }
      for (const k of TEXT_FIELDS) if (k in f) fields[k] = present(f[k]) ? (asText(f[k], { min: 1, max: 6000, multiline: true, noAngles: true }) ?? invalid(`${k} is plain text of at most 6000 characters, without < or >.`)) : null;
      if ('status' in f) fields.status = (GRADES as readonly unknown[]).includes(f.status) ? (f.status as ProfileFields['status']) : invalid(`status must be one of ${GRADES.join(', ')}.`);
      if ('group' in f) fields.group = present(f.group) ? (typeof f.group === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(f.group) ? f.group : invalid('group must be a branch id.')) : null;
      if (!isPlainObject(raw.was)) return invalid('was must hold the values the page showed for each field changed.');
      for (const k of Object.keys(fields)) if (!(k in raw.was)) invalid(`was.${k} is missing: send the value the page showed.`);
      op = { op: 'fields', fields, was: raw.was };
      break;
    }
    case 'name-add': {
      const n = isPlainObject(raw.name) ? raw.name : invalid('name must be {kind, full, fromYear?}.');
      const kind = (PROFILE_NAME_KINDS as readonly unknown[]).includes(n.kind) ? (n.kind as ProfileNameKind) : invalid(`name.kind must be one of ${PROFILE_NAME_KINDS.join(', ')}.`);
      const full = asText(n.full, { min: 1, max: 200, noAngles: true }) ?? invalid('name.full must be 1 to 200 characters of plain text.');
      const fromYear = year(n.fromYear, 'name.fromYear', nowMs);
      op = { op: 'name-add', name: { kind, full, ...(fromYear !== undefined ? { fromYear } : {}) } };
      break;
    }
    case 'name-remove':
    case 'life-remove':
      if (!isId(raw.id) && !(typeof raw.id === 'string' && /^[A-Za-z0-9_:~.-]{1,200}$/.test(raw.id))) return invalid('id must be the id of the line to remove.');
      op = { op: raw.op, id: raw.id as string, reason: why(raw.reason) };
      break;
    case 'life-add':
      op = { op: 'life-add', item: lifeItemIn(raw.item, nowMs) };
      break;
    case 'life-edit':
      if (typeof raw.id !== 'string' || !/^[A-Za-z0-9_:~.-]{1,200}$/.test(raw.id)) return invalid('id must be the id of the line to change.');
      if (raw.was !== undefined && !isPlainObject(raw.was)) return invalid('was must be the line as the page showed it.');
      op = { op: 'life-edit', id: raw.id, item: lifeItemIn(raw.item, nowMs, true), ...(isPlainObject(raw.was) ? { was: raw.was } : {}) };
      break;
    case 'portrait':
      if (typeof raw.mediaId !== 'string' || !/^[A-Za-z0-9_.-]{1,200}$/.test(raw.mediaId)) return invalid('mediaId must be one of the pictures of the page.');
      op = { op: 'portrait', mediaId: raw.mediaId };
      break;
    case 'paragraph-add':
    case 'paragraph-edit':
    case 'paragraph-remove': {
      const index = raw.index === undefined && raw.op === 'paragraph-add' ? undefined : typeof raw.index === 'number' && Number.isInteger(raw.index) && raw.index >= 0 && raw.index <= 1000 ? raw.index : invalid('index must be the place of the paragraph, counted from 0.');
      const text = raw.op === 'paragraph-remove' ? '' : (asText(raw.text, { min: 1, max: 6000, multiline: true, noAngles: true }) ?? invalid('text is a paragraph of plain text, at most 6000 characters, without < or >.'));
      const was = raw.op === 'paragraph-add' ? '' : typeof raw.was === 'string' ? raw.was : invalid('was must be the paragraph as the page showed it.');
      op = raw.op === 'paragraph-add' ? { op: 'paragraph-add', text, ...(index !== undefined ? { index } : {}) } : raw.op === 'paragraph-edit' ? { op: 'paragraph-edit', index: index as number, text, was } : { op: 'paragraph-remove', index: index as number, reason: why(raw.reason), was };
      break;
    }
    case 'connection-add':
    case 'connection-edit':
    case 'connection-remove':
      op = readConnectionOp(raw, why);
      break;
    case 'journey-edit':
    case 'journey-leave':
    case 'journey-remove':
    case 'picture-untag':
    case 'picture-edit':
    case 'picture-remove':
    case 'picture-add':
    case 'service-edit':
    case 'service-remove':
    case 'battle-edit':
    case 'battle-remove':
      op = readLifeOp(raw, why);
      break;
    default:
      return invalid('op must be fields, name-add, name-remove, life-add, life-edit, life-remove, portrait, paragraph-add, paragraph-edit, paragraph-remove, connection-add, connection-edit, connection-remove, journey-edit, journey-leave, journey-remove, picture-add, picture-edit, picture-untag, picture-remove, service-edit, service-remove, battle-edit or battle-remove.');
  }
  // the set's sources are for what a source can support, not for About or the choice of a picture
  // (an assistant says of each change which source it rests on: none is taken from the set)
  if (opts.shared && !opts.assistant && !sources.length && (memberNeedsSource(op) || isRemoval(op))) sources = [...opts.shared];
  if (op.op === 'fields' && op.fields.narrative) sources = lifeStorySources(op.fields.narrative, op.was.narrative, sources, opts.shared ?? []);
  return { op, sources, ...(note ? { note } : {}) };
}

/** Every place a change names: none may read like a street address (docs/spec.md, "Privacy"). */
function refuseStreetAddresses(op: ProfileOp): void {
  const places: string[] = [];
  if (op.op === 'fields') for (const k of ['born', 'died', 'buried'] as const) if (op.fields[k]?.p) places.push(op.fields[k]?.p as string);
  if ((op.op === 'life-add' || op.op === 'life-edit') && op.item.place) places.push(placeText(op.item.place));
  if (op.op === 'connection-add' || op.op === 'connection-edit') for (const at of [op.start?.p, op.end?.p]) if (at) places.push(at);
  for (const p of places) if (looksLikeStreetAddress(p)) refuse(400, 'street_address', 'Give the town or village, not a street address. Street addresses are not kept.');
}

const SOURCE_REQUIRED = 'Say how you know: a link, a book or record, a source in the record, or "I know this myself".';
const NOTHING_CHANGES = 'The page says this already: nothing would change.';

/**
 * Whether a member's change to someone else's page must say how they know, and anything sent through an
 * assistant, whoever's page it is on: all but a removal, a picture (its own evidence), and what only the
 * person themselves says or chooses (About, the profile picture).
 */
function memberNeedsSource(op: ProfileOp): boolean {
  if (isLifeOp(op)) return lifeNeedsSource(op);
  if (op.op === 'fields') return Object.keys(op.fields).some((k) => k !== 'about');
  return op.op !== 'name-remove' && op.op !== 'life-remove' && op.op !== 'connection-remove' && op.op !== 'portrait';
}

/** Whether a change must say how the sender knows (an administrator may apply one without). */
function needsSource(op: ProfileOp, current: CurrentFields | null): boolean {
  if (isLifeOp(op)) return lifeNeedsSource(op);
  switch (op.op) {
    case 'fields': {
      const f = op.fields;
      const partChanged = (k: 'born' | 'died' | 'buried') => f[k] !== undefined && current !== null && PART_FIELDS[k].some((x) => x in (f[k] as object) && !same((f[k] as Record<string, unknown>)[x], (current[k] as Record<string, unknown>)[x]));
      const surnameChanged = f.birthSurname !== undefined && f.birthSurname !== null && current !== null && !same(f.birthSurname, current.birthSurname);
      const birthMiddleChanged = !!f.birthMiddle && current !== null && !same(f.birthMiddle, current.parts.birthMiddle);
      // the research's texts too: a correction of what the research wrote says where it comes from
      const textChanged = (['narrative', ...TEXT_FIELDS] as const).some((k) => f[k] !== undefined && current !== null && !alike(k, f[k], current[k]));
      const deathChanged = f.living === false && current !== null && current.living;
      return partChanged('born') || partChanged('died') || partChanged('buried') || surnameChanged || birthMiddleChanged || textChanged || deathChanged;
    }
    case 'name-add':
      return op.name.kind === 'birth' || op.name.kind === 'married' || op.name.kind === 'alias';
    case 'life-add':
    case 'life-edit':
      return op.item.type === 'home' || !!op.item.date || !!op.item.end;
    case 'paragraph-add':
    case 'paragraph-edit':
    case 'connection-add':
    case 'connection-edit':
      return true;
    default:
      return false;
  }
}

const same = (a: unknown, b: unknown): boolean => canonical(norm(a)) === canonical(norm(b));
/** Whether a field holds the value already. The life story is compared exactly: its spaces say something. */
const alike = (key: string, a: unknown, b: unknown): boolean => (key === 'narrative' ? (a || null) === (b || null) : same(a, b));
function norm(v: unknown): unknown {
  if (v === undefined || v === '') return null;
  if (typeof v === 'string') return v.trim() || null;
  if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)]).filter(([, x]) => x !== null));
  return v;
}

/** A line saying what a change does, for lists (the sender's own words and values). */
function storyWords(was: unknown, now: string | null): string {
  const before = typeof was === 'string' && was ? was : null;
  const { added, removed } = measureChange(before, now);
  return `Life story: ${!now ? 'removed' : before ? 'rewritten' : 'added'} (+${added} / −${removed} characters)`;
}

export function summaryOf(op: ProfileOp, names?: Names): string {
  const cut = (s: string) => (s.length > 120 ? `${s.slice(0, 117)}…` : s);
  // (a link, a journey or a service record sent back as it was is sent for its source)
  const asItWas = (now: Record<string, unknown>, was: unknown): boolean => isPlainObject(was) && Object.keys(now).length > 0 && Object.entries(now).every(([k, v]) => k in was && same(v, was[k]));
  const said = (s: string) => cut(s.replace(/^Change (.)/, (_m, c: string) => `A source for what stands. ${c.toUpperCase()}`));
  if (op.op === 'journey-edit' && asItWas({ ...op.journey }, op.was)) return said(lifeSummary(op));
  if (op.op === 'service-edit' && asItWas({ ...op.service }, op.was)) return said(lifeSummary(op));
  if (isLifeOp(op)) return cut(lifeSummary(op));
  switch (op.op) {
    case 'connection-add':
    case 'connection-edit':
    case 'connection-remove':
      if (op.op === 'connection-edit' && op.kind && !op.start && !op.end && asItWas({ kind: op.kind }, op.was)) return said(connectionSummary(op, names?.page ?? 'this person', names?.who ?? (() => null), names?.pageLife));
      return cut(connectionSummary(op, names?.page ?? 'this person', names?.who ?? (() => null), names?.pageLife));
    case 'person-add':
      return cut(`New person: ${op.person.name}`);
    case 'fields': {
      const f = op.fields;
      const parts: string[] = [];
      const inParts = namePartsSummary(f, names?.self);
      if (inParts) parts.push(inParts);
      else if (f.name !== undefined) parts.push(`Name: ${f.name}`);
      if (f.birthSurname !== undefined) parts.push(f.birthSurname ? `Birth surname: ${f.birthSurname}` : 'Birth surname removed');
      if (f.birthMiddle !== undefined) parts.push(f.birthMiddle ? `Middle names at birth: ${f.birthMiddle}` : 'Middle names at birth removed');
      if (f.sex !== undefined) parts.push(`Sex: ${f.sex}`);
      if (f.born !== undefined) parts.push(`Born: ${[f.born.d, f.born.p].filter(Boolean).join(', ') || '(removed)'}`);
      if (f.died !== undefined) parts.push(`Died: ${[f.died.d, f.died.p].filter(Boolean).join(', ') || '(removed)'}`);
      if (f.buried !== undefined) parts.push(`Buried: ${[f.buried.p, f.buried.u].filter(Boolean).join(', ') || '(removed)'}`);
      if (f.living !== undefined) parts.push(f.living ? 'Marked as living' : 'No longer living');
      if (f.narrative !== undefined) parts.push(storyWords(op.was.narrative, f.narrative));
      const TEXT_WORDS: Record<string, string> = { summary: 'Summary', evidence: 'Evidence', wall: 'Where the paper runs out', changes: 'Research note' };
      for (const k of TEXT_FIELDS) if (f[k] !== undefined) parts.push(f[k] ? `${TEXT_WORDS[k]}: ${f[k]}` : `${TEXT_WORDS[k]} removed`);
      if (f.status !== undefined) parts.push(`How sure the record is: ${f.status}`);
      if (f.group !== undefined) parts.push(f.group ? `Branch: ${f.group}` : 'Branch removed');
      if (f.about !== undefined) parts.push(f.about ? 'About changed' : 'About removed');
      // (what is sent as it was is sent for its source: `sourcedAsItIs`)
      if (sourcedAsItIs({ op, sources: [{ kind: 'self' }] })) return cut(`A source for what stands. ${parts.join('; ')}`);
      return cut(parts.join('; '));
    }
    case 'name-add':
      return cut(`Added a name (${op.name.kind}): ${op.name.full}`);
    case 'name-remove':
      return 'Removed a name';
    case 'life-add':
      return cut(op.item.type === 'home' ? `Added a home: ${placeText(op.item.place)}` : op.item.type === 'work' ? `Added work: ${op.item.title}` : `Added a life event: ${op.item.title}`);
    case 'life-edit':
      if (op.was && sameLine(op.item, op.was)) return cut(`A source for what stands. ${op.item.type === 'home' ? `Home: ${placeText(op.item.place)}` : `${op.item.type === 'work' ? 'Work' : 'Life event'}: ${op.item.title ?? placeText(op.item.place)}`}`);
      return cut(op.item.type === 'home' ? `Changed a home: ${placeText(op.item.place)}` : `Changed ${op.item.type === 'work' ? 'work' : 'a life event'}: ${op.item.title ?? placeText(op.item.place)}`);
    case 'life-remove':
      return 'Removed a line of the life';
    case 'portrait':
      return 'Chose the profile picture';
    case 'paragraph-add':
      return cut(`Added a paragraph: ${op.text}`);
    case 'paragraph-edit':
      return cut(`Changed a paragraph: ${op.text}`);
    case 'paragraph-remove':
      return cut(`Removed a paragraph: ${op.was}`);
  }
}

/** Names for the summary of a change about links: the page's person, and anyone else by id. */
export interface Names {
  page: string;
  who: (id: string) => { name: string; sex?: string; died?: unknown; living?: unknown } | null;
  /** Whether the page's person has a recorded death (the words for a partner). */
  pageLife?: { died?: unknown };
  /** The page's person's name as it is, for a change of its parts. */
  self?: NameNow;
}

/** The names a summary uses, from the snapshot. */
export function namesFor(snap: Snapshot, personId: string): Names {
  const who = (id: string) => {
    const i = snap.index.pos.get(id);
    return i === undefined ? null : { name: snap.index.light[i].name, sex: snap.index.light[i].sex, died: snap.index.light[i].died, living: snap.index.light[i].living };
  };
  const i = snap.index.pos.get(personId);
  const p = i === undefined ? null : snap.index.people[i];
  const self: NameNow | undefined = p ? { name: p.name, birthSurname: p.birthSurname ?? null, parts: Object.fromEntries(ALL_NAME_PARTS.map((k) => [k, p[k] ?? null])) as NameParts } : undefined;
  return { page: who(personId)?.name ?? 'this person', who, pageLife: { died: p?.died }, ...(self ? { self } : {}) };
}

/** A refusal of one decision of a bulk request, as its outcome. */
export function outcomeOfError(id: string, e: unknown): DecisionOutcome {
  const err = e as { status?: number; code?: string; message?: string; extra?: Record<string, unknown> };
  if (typeof err?.code !== 'string' || typeof err?.status !== 'number') throw e;
  if (err.code === 'changed_since') return { id, outcome: 'changed_since', code: err.code, message: err.message, ...(err.extra?.now !== undefined ? { now: err.extra.now } : {}) };
  if (err.code === 'already_decided') return { id, outcome: 'already_decided', code: err.code, message: err.message };
  return { id, outcome: 'refused', code: err.code, message: err.message };
}

/** What `fh.suggestion.sources` keeps of the refs: titles, links and citations, as every suggestion's sources read. */
function sourceProjection(refs: SourceRef[], authorName: string, snap?: Snapshot): ProfileChangeItem['sourceLines'] {
  return refs.map((r) => {
    if (r.kind === 'link') return { ...(r.ref ? { ref: r.ref } : {}), title: r.title, url: r.url, ...(r.citation ? { citation: r.citation } : {}), ...(r.quote ? { quote: r.quote } : {}), ...shownHow(r) };
    if (r.kind === 'citation') return { ...(r.ref ? { ref: r.ref } : {}), title: r.title, citation: r.citation, ...(r.quote ? { quote: r.quote } : {}), ...shownHow(r) };
    if (r.kind === 'existing') {
      // a source already in the record, by its own title and number
      const s = snap?.sourceByN.get(r.n);
      return { title: s?.title || `Source ${r.n} of the record`, n: r.n, ...(s?.url ? { url: s.url } : {}), ...(r.note ? { citation: r.note } : {}), ...shownHow(r) };
    }
    return { title: r.told ? toldTitle(authorName, r) : `I know this myself (${authorName || 'family statement'})`, ...(r.note ? { citation: r.note } : {}), ...shownHow(r) };
  });
}

// ---------------------------------------------------------------------------------------------
// what the page holds now
// ---------------------------------------------------------------------------------------------

export interface CurrentFields {
  name: string;
  sex: 'M' | 'F' | 'U';
  birthSurname: string | null;
  /** With none recorded: the one derived from a parent's surname inside the name. */
  derivedBirth: string | null;
  parts: NameParts;
  about: string | null;
  aboutBy: string | null;
  born: DatePlace;
  died: { d?: string; p?: string };
  buried: { p?: string; u?: string };
  living: boolean;
  /** The life story: the column, else composed from the summary and the paragraphs. As it is shown: without what it shows or names that is hidden (core/unseen.ts). */
  narrative: string | null;
  /** The same as it is stored. */
  storedNarrative: string | null;
  summary: string | null;
  evidence: string | null;
  wall: string | null;
  changes: string | null;
  status: string;
  group: string | null;
  bio: string[];
  marks: Record<string, { at?: string | null }>;
}

/** The fields of a person as stored now (null: no such person). */
export async function currentFields(q: Queryable, personId: string): Promise<CurrentFields | null> {
  const r = (await q.query<Row>(`SELECT ${PART_ROW_COLUMNS}, sex, about, about_by, birth_date, birth_place, birth_country, birth_region, death_date, death_place, burial_place, memorial_url, is_living, summary, evidence, research_note, change_note, grade, branch_id, biography, narrative FROM fh.person WHERE id = $1 AND hidden_at IS NULL`, [personId]))[0];
  if (!r) return null;
  const s = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
  const derivedBirth = await derivedBirthOf(q, personId, r);
  const storedNarrative = s(r.narrative) || composeNarrative(s(r.summary), Array.isArray(r.biography) ? r.biography.filter((x): x is string => typeof x === 'string') : []) || null;
  const born: DatePlace = {};
  if (s(r.birth_date) !== undefined) born.d = s(r.birth_date);
  if (s(r.birth_place) !== undefined) born.p = s(r.birth_place);
  if (s(r.birth_country)) born.cc = s(r.birth_country);
  if (s(r.birth_region)) born.rg = s(r.birth_region);
  const died: { d?: string; p?: string } = {};
  if (s(r.death_date) !== undefined) died.d = s(r.death_date);
  if (s(r.death_place) !== undefined) died.p = s(r.death_place);
  const buried: { p?: string; u?: string } = {};
  if (s(r.burial_place) !== undefined) buried.p = s(r.burial_place);
  if (s(r.memorial_url) !== undefined) buried.u = s(r.memorial_url);
  return {
    name: String(r.display_name),
    sex: r.sex === 'M' || r.sex === 'F' ? r.sex : 'U',
    birthSurname: s(r.birth_surname) ?? null,
    derivedBirth,
    parts: storedParts(r, derivedBirth),
    about: s(r.about) ?? null,
    aboutBy: s(r.about_by) ?? null,
    born,
    died,
    buried,
    living: r.is_living === true,
    narrative: (storedNarrative && withoutUnseen(storedNarrative, await shownIn(q, [storedNarrative]))) || null,
    storedNarrative,
    summary: s(r.summary) ?? null,
    evidence: s(r.evidence) ?? null,
    wall: s(r.research_note) ?? null,
    changes: s(r.change_note) ?? null,
    status: s(r.grade) ?? 'unknown',
    group: s(r.branch_id) ?? null,
    bio: Array.isArray(r.biography) ? r.biography.filter((x): x is string => typeof x === 'string') : [],
    marks: isPlainObject(r.site_fields) ? (r.site_fields as CurrentFields['marks']) : {},
  };
}

/** The value of a field as `was` compares it. */
function fieldNow(current: CurrentFields, key: string): unknown {
  switch (key) {
    case 'born':
      return { d: current.born.d ?? null, p: current.born.p ?? null };
    case 'died':
      return { d: current.died.d ?? null, p: current.died.p ?? null };
    case 'buried':
      return { p: current.buried.p ?? null, u: current.buried.u ?? null };
    case 'living':
      return current.living;
    case 'narrative':
    case 'summary':
    case 'evidence':
    case 'wall':
    case 'changes':
    case 'status':
    case 'group':
      return current[key];
    case 'about':
      return current.about;
    case 'birthSurname':
      return current.birthSurname;
    case 'name':
      return current.name;
    case 'sex':
      return current.sex;
    case 'given':
    case 'middle':
    case 'surname':
    case 'suffix':
    case 'nickname':
    case 'birthMiddle':
      return current.parts[key];
    default:
      return null;
  }
}
const wasOf = (key: string, v: unknown): unknown => (key in PART_FIELDS && isPlainObject(v) ? Object.fromEntries(PART_FIELDS[key as 'born'].map((x) => [x, v[x] ?? null])) : key === 'living' ? v === true : key === 'narrative' ? v || null : v);

interface LifeRow {
  item: LifeItem;
  /** Where the line is stored, for writing it. */
  store: 'life' | 'milestone' | 'occupation';
}

/** The lines of a life a page lists, the research's included (they are not editable). One an administrator has hidden, alone or with its field, is not there to show or to change. */
export async function lifeRows(q: Queryable, personId: string, viewer: { sub: string; isAdmin: boolean }): Promise<LifeRow[]> {
  const hidden = await hiddenFieldsOf(q, personId);
  const events = await q.query<Row>(
    "SELECT id, kind, date_text, year, end_year, place_text, text, origin, title, end_date_text, organization_id, import_hash, review, contributed_by, position, outcome, detail FROM fh.event WHERE person_id = $1 AND hidden_at IS NULL AND (review = 'approved' OR contributed_by = $2 OR $3) ORDER BY year NULLS LAST, position, id",
    [personId, viewer.sub, viewer.isAdmin],
  );
  const occupations = await q.query<Row>('SELECT id, title, organization_id, place_text, from_text, from_year, to_text, to_year, note, origin, sector FROM fh.occupation WHERE person_id = $1 AND hidden_at IS NULL ORDER BY from_year NULLS LAST, id', [personId]).catch(() => [] as Row[]);
  const cites = await q.query<{ event_id: string | null; occupation_id: string | null; source_id: string }>(
    'SELECT c.event_id, c.occupation_id, c.source_id FROM fh.citation c WHERE c.event_id IN (SELECT id FROM fh.event WHERE person_id = $1) OR c.occupation_id IN (SELECT id FROM fh.occupation WHERE person_id = $1) ORDER BY c.position',
    [personId],
  );
  const orgs = await organizationsById(q, [...events.map((e) => e.organization_id), ...occupations.map((o) => o.organization_id)]);
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const sourcesOf = (pick: (c: { event_id: string | null; occupation_id: string | null }) => boolean) => cites.filter(pick).map((c) => Number(String(c.source_id).slice(1)));
  const out: LifeRow[] = [];
  for (const e of events) {
    if (!lineShown(hidden, e)) continue;
    const origin = String(e.origin);
    const sources = sourcesOf((c) => c.event_id === e.id);
    const base = { id: String(e.id), date: str(e.date_text), place: str(e.place_text), text: str(e.text), sources, fromYear: null as number | null, toYear: null as number | null, end: '', organization: '', title: '' };
    if (origin === 'lived' || ((origin === 'self' || origin === 'site') && e.kind === 'residence')) {
      const mine = origin !== 'lived';
      out.push({ store: 'life', item: { ...base, type: 'home', kind: 'residence', fromYear: num(e.year), toYear: num(e.end_year), origin: mine ? (origin as 'self' | 'site') : 'research', editable: true, ...(e.review === 'pending' ? { pending: true as const } : {}) } });
    } else if (origin === 'self' || origin === 'site') {
      out.push({ store: 'life', item: { ...base, type: 'event', kind: String(e.kind), title: str(e.text), fromYear: num(e.year), toYear: num(e.end_year), origin: origin as 'self' | 'site', editable: true, ...(e.review === 'pending' ? { pending: true as const } : {}) } });
    } else if (origin === 'milestone') {
      const site = e.import_hash === null;
      out.push({ store: 'milestone', item: { ...base, type: 'event', kind: String(e.kind), title: str(e.title), end: str(e.end_date_text), fromYear: num(e.year), toYear: num(e.end_year), organization: str(orgs.get(String(e.organization_id))?.name), origin: site ? 'site' : 'research', editable: true, outcome: str(e.outcome), detail: e.detail ?? null } });
    } else if (origin === 'timeline') {
      out.push({ store: 'life', item: { ...base, type: 'event', kind: String(e.kind), title: str(e.text), fromYear: num(e.year), origin: 'research', editable: true } });
    }
  }
  for (const o of occupations) {
    const site = o.origin === 'site';
    out.push({ store: 'occupation', item: { id: String(o.id), type: 'work', kind: 'work', title: str(o.title), date: str(o.from_text), end: str(o.to_text), fromYear: num(o.from_year), toYear: num(o.to_year), place: str(o.place_text), text: str(o.note), organization: str(orgs.get(String(o.organization_id))?.name), sources: sourcesOf((c) => c.occupation_id === o.id), origin: site ? 'site' : 'research', editable: true, sector: str(o.sector) } });
  }
  return out;
}

/** A line as `was` compares it: only what the editor shows. */
const lineValue = (i: LifeItem): Record<string, unknown> => ({ type: i.type, kind: i.kind, title: i.title, date: i.date, end: i.end, fromYear: i.fromYear, toYear: i.toYear, place: i.place, text: i.text, organization: i.organization, ...(i.outcome !== undefined ? { outcome: i.outcome, detail: i.detail } : {}), ...(i.sector !== undefined ? { sector: i.sector } : {}) });

/** Whether an edit of a line sends back what it says: it is sent for its source. (An event of My story has one text, which is its title too.) */
function sameLine(item: LifeItemIn, line: Record<string, unknown>): boolean {
  const now = { ...item, place: item.place === undefined ? undefined : placeText(item.place) } as Record<string, unknown>;
  if (!same(line.text, line.title) && !same(now.text, line.text)) return false;
  return ['kind', 'title', 'date', 'end', 'place', 'organization', ...(item.type === 'home' ? ['fromYear', 'toYear'] : [])].every((k) => same(now[k], line[k]) || (k === 'kind' && now[k] === undefined) || (k === 'title' && item.type === 'home'))
    && ['outcome', 'detail', 'sector'].every((k) => now[k] === undefined || same(now[k], line[k]));
}

// ---------------------------------------------------------------------------------------------
// sources
// ---------------------------------------------------------------------------------------------

export interface SourceContext {
  /** The sender's person (a family statement is made once per author per day), else their account. */
  authorPersonId: string | null;
  accountId: string;
  authorName: string;
  /** ISO time of the change. */
  at: string;
  suggestionId: string | null;
  /** An administrator sends it or lets it in: more of the pages it cites are copied in a day (core/audit.ts `planCopyNote`). */
  byAdmin?: boolean;
  /** The change is part of a set: a written citation the set's other changes made already is the same source, not another. */
  inSet?: boolean;
}

export interface PlannedSources {
  numbers: number[];
  /** The number each source with a `ref` got. */
  byRef: Map<string, number>;
  /** The note each citation carries (what was stated, and how the sender knows). */
  notes: Map<number, string>;
  /** No source but family statements: the fact is at most `probable`, and a replaced value is kept as a rival. */
  statementOnly: boolean;
}

const LONG_DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * Turns what the sender said into sources of the record, in the plan: the source with the same link
 * when there is one, an existing source by number, a new source for a written citation, and for "I
 * know this myself" the sender's family statement of the day (made the first time). New sources are
 * numbered above every other, from the site's range (above 100,000).
 * `asStory`: the change is one of a life story, whose sources are found again as a story's are
 * (core/story-sources.ts), a written citation too, so that sending the same ones again adds nothing.
 */
export async function planSources(q: Queryable, plan: Plan, refs: readonly SourceRef[], ctx: SourceContext, statementText: string, asStory = false): Promise<PlannedSources> {
  const out: PlannedSources = { numbers: [], byRef: new Map(), notes: new Map(), statementOnly: refs.length > 0 };
  // (an assistant's are looked for the same way: the same address in another spelling, or the same title and holder, is one source)
  const known = asStory || refs.some((r) => r.read !== undefined) ? await knownSources(q) : null;
  let next: number | null = null;
  const nextNumber = async () => {
    if (next === null) next = Math.max(SITE_SOURCE_BASE, Number((await q.query<{ n: number | string | null }>('SELECT max(number) AS n FROM fh.source'))[0]?.n ?? 0));
    return ++next;
  };
  const add = (n: number, note?: string) => {
    if (!out.numbers.includes(n)) out.numbers.push(n);
    if (note) out.notes.set(n, out.notes.has(n) ? `${out.notes.get(n)}\n${note}` : note);
  };
  const create = async (source: Omit<Source, 'n'>, extra: Row = {}): Promise<number> => {
    const n = await nextNumber();
    const s: Source = { ...source, n } as Source;
    plan.insert(SOURCE_SPEC, sourceRow(s, () => false), { position: n, ...extra });
    plan.log({ table: 'source', rowId: sourceIdOf(n), action: 'create', before: null, after: s, suggestionId: ctx.suggestionId });
    await planCopyNote(q, plan, s, { accountId: ctx.accountId, at: ctx.at, byAdmin: ctx.byAdmin === true, suggestionId: ctx.suggestionId });
    return n;
  };
  for (const r of refs) {
    if (known && (r.kind === 'link' || r.kind === 'citation')) {
      out.statementOnly = false;
      const [s] = newRefs([r]);
      let n = await known.find(s);
      if (n === null) {
        n = await create({ title: r.title, url: s.url ?? '', kind: (r.kind === 'citation' && r.sourceKind) || 'other', checked: 'suggested', from: 'profile', ...((r.citation ?? r.says) ? { says: r.citation ?? r.says } : {}), ...(r.quote ? { quote: r.quote } : {}) }, r.read ? { read_as: READ_AS_STORED[r.read] } : {});
        known.add({ number: n, title: r.title, url: s.url ?? '', says: r.citation ?? '' });
      }
      if (r.ref) out.byRef.set(r.ref, n);
      add(n, r.says);
    } else if (r.kind === 'link') {
      out.statementOnly = false;
      const same = (await q.query<{ number: number }>('SELECT number FROM fh.source WHERE url = $1 AND hidden_at IS NULL ORDER BY number LIMIT 1', [r.url]))[0];
      add(same ? Number(same.number) : await create({ title: r.title, url: r.url, kind: 'other', checked: 'suggested', from: 'profile', ...(r.citation ? { says: r.citation } : {}), ...(r.quote ? { quote: r.quote } : {}) }));
    } else if (r.kind === 'citation') {
      out.statementOnly = false;
      const made = ctx.inSet ? (await q.query<{ number: number; quote: string | null }>("SELECT number, quote FROM fh.source WHERE origin = 'profile' AND title = $1 AND says = $2 AND hidden_at IS NULL ORDER BY number", [r.title, r.citation])).find((x) => (x.quote ?? '') === (r.quote ?? '')) : undefined;
      add(made ? Number(made.number) : await create({ title: r.title, url: '', says: r.citation, kind: r.sourceKind ?? 'other', checked: 'suggested', from: 'profile', ...(r.quote ? { quote: r.quote } : {}) }));
    } else if (r.kind === 'existing') {
      const row = (await q.query<{ number: number; kind: string | null }>('SELECT number, kind FROM fh.source WHERE number = $1 AND hidden_at IS NULL', [r.n]))[0];
      if (!row) refuse(400, 'invalid_source', `Source ${r.n} is not in the record.`);
      if (row.kind !== FAMILY_STATEMENT_KIND) out.statementOnly = false;
      add(r.n, [r.says, r.note].filter(Boolean).join('\n') || undefined);
    } else {
      // one family statement per author per day: found again by its origin
      const day = ctx.at.slice(0, 10);
      const origin = `statement:${ctx.authorPersonId ?? `account-${ctx.accountId}`}:${day}`;
      const have = (await q.query<{ number: number }>('SELECT number FROM fh.source WHERE origin = $1 ORDER BY number LIMIT 1', [origin]))[0];
      const n = have ? Number(have.number) : await create({ title: `Family statement by ${ctx.authorName || 'a member of the family'}, ${LONG_DATE.format(new Date(ctx.at))}`, url: '', kind: FAMILY_STATEMENT_KIND, checked: 'statement', from: origin }, { access: 'private' });
      add(n, [statementText, r.note ? `${r.tradition ? 'Handed down in the family' : 'How they know'}: ${r.note}` : ''].filter(Boolean).join('\n'));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// applying a change
// ---------------------------------------------------------------------------------------------

export interface ApplyContext extends SourceContext {
  /** Who the page is about. */
  personId: string;
  /** self: the person's own page. admin: an administrator's change to someone else's. */
  role: 'self' | 'admin';
  /** An administrator who has looked at the page as it is now applies a change made to an earlier version. */
  acceptCurrent?: boolean;
  /** Whether the change may go without a source (an administrator's). */
  sourceOptional: boolean;
  /** The change is only looked at, before anything is stored: its new pictures are still uploads. */
  check?: true;
  /** A family link a member proposes: what an administrator has hidden is not told by a refusal (core/profile-links.ts `hiddenInTheWay`). */
  unsaid?: true;
}

export interface Applied {
  /** Nothing was changed: the page holds what the change asks for already. */
  noop: boolean;
  fields: string[];
  /** The source numbers cited. */
  sources: number[];
  /** Ids of rows the change made (a life line, a name). */
  made: string[];
  /** The part of the page it changes, as it was just before and as the change leaves it (kept with the change, for its history). */
  shown?: { before: unknown; after: unknown };
}

const CITE_FIELD_SPEC: TableSpec = { table: 'fh.citation', key: ['id'], columns: ['id', 'source_id', 'person_id', 'field', 'note', 'position'] };
const CITE_EVENT_SPEC: TableSpec = { table: 'fh.citation', key: ['id'], columns: ['id', 'source_id', 'event_id', 'note', 'position'] };
/** Statement-only facts are never graded higher than this; nothing a page writes is graded higher (an administrator confirms in their editors). */
export const PAGE_GRADE = 'probable';

const newId = (nowMs: number, prefix: string) => `${prefix}${nowMs.toString(36)}${randomBytes(4).toString('hex')}`;

/** Whether a value that the sources of a field are cited for stays as it is through a change of others they are cited for. */
function citedStill(current: CurrentFields, field: string, sent: ProfileFields): boolean {
  if (field === 'born' || field === 'died' || field === 'buried') return PART_FIELDS[field].some((x) => there((current[field] as Record<string, unknown>)[x]) && (!(x in (sent[field] ?? {})) || same((sent[field] as Record<string, unknown>)[x], (current[field] as Record<string, unknown>)[x])));
  return field === 'name' && (sent.name === undefined || same(sent.name, current.name)) && !NAME_PARTS.some((k) => k in sent && there(current.parts[k]) && !same(sent[k], current.parts[k]));
}

/** A change made through the old form may not take the document past its length (one already longer may still shrink). */
function refuseLongStory(after: Person, current: CurrentFields): void {
  if ((after.narrative?.length ?? 0) > Math.max(NARRATIVE_MAX, current.narrative?.length ?? 0)) refuse(400, 'invalid_change', `The life story is at most ${NARRATIVE_MAX} characters.`);
}

/**
 * The sources of a value go with it when it is replaced: they are kept with an entry of the change log, to be put back with
 * the value should its sender turn out not to be this person (core/own-details.ts `undoOwnDetails`). `cited`: the fields.
 */
export async function planKeepCitations(q: Queryable, plan: Plan, personId: string, cited: readonly string[], sources: readonly number[]): Promise<void> {
  if (!cited.length) return;
  const had: Row[] = [];
  for (const f of cited) had.push(...(await q.query<Row>('SELECT id, source_id, person_id, field, note, position FROM fh.citation WHERE person_id = $1 AND field = $2', [personId, f])));
  plan.log({ table: 'citation', rowId: personId, action: 'update', before: { of: cited, sources: [...new Set(had.map((r) => Number(String(r.source_id).slice(1))))] }, after: { of: cited, sources }, detail: { citations: had, made: cited.flatMap((f) => sources.map((n) => `f:${personId}:${f}:${n}`)) } });
}
/** What each field of a page is cited as (`citation.field`). */
const CITED_AS: Record<string, string> = { born: 'born', died: 'died', living: 'died', buried: 'buried', name: 'name', given: 'name', middle: 'name', surname: 'name', suffix: 'name', nickname: 'name', birthSurname: 'name', birthMiddle: 'name', sex: 'sex', summary: 'summary', evidence: 'evidence', wall: 'wall', changes: 'changes', narrative: 'narrative' };

/** The fields a source can be added to without changing them: not the texts, whose sources stand in them or are given with them. */
const STATED: ReadonlySet<string> = new Set(['born', 'died', 'buried', 'name', 'given', 'middle', 'surname', 'suffix', 'nickname', 'birthSurname', 'birthMiddle', 'sex']);
/**
 * Whether a `fields` change says what the page said to its sender already, and brings a source: then it is that source, for what
 * stands there. (One whose value has come to be there since it was sent changes nothing, as before.)
 */
function sourcedAsItIs({ op, sources }: ProfileChange): boolean {
  if (op.op !== 'fields' || !sources.length) return false;
  const sent = Object.entries(op.fields);
  const part = (k: string, v: unknown, of: unknown): unknown => (k in PART_FIELDS && isPlainObject(v) && isPlainObject(of) ? Object.fromEntries(PART_FIELDS[k as 'born'].filter((x) => x in of).map((x) => [x, v[x] ?? null])) : v);
  return sent.length > 0 && sent.every(([k, v]) => STATED.has(k) && v !== 'U' && norm(part(k, v, v)) !== null && canonical(norm(part(k, v, v))) !== '{}' && alike(k, part(k, op.was[k], v), part(k, v, v)));
}

/**
 * Plans one change to one person's page in `plan`, checking it against the page as it is now
 * (`was`: 409 changed_since when it has moved on, nothing to do when it holds the change already).
 * Pure planning: no service is called. Throws ProfileError.
 */
export async function planProfileChange(q: Queryable, plan: Plan, snap: Snapshot, change: ProfileChange, ctx: ApplyContext): Promise<Applied> {
  const { op } = change;
  const id = ctx.personId;
  const nowMs = Date.parse(ctx.at);
  if (op.op === 'person-add') {
    // someone on their own: no page to compare with; what was sent about them is cited against the person
    const src = await planSources(q, plan, change.sources, ctx, summaryOf(op));
    const shown = await beforeAfter(q, snap, id, op);
    const told = !src.numbers.length || src.statementOnly ? '; no document yet' : '';
    const made = await planNewPerson(q, plan, snap, op.person, { suggestionId: ctx.suggestionId, reason: `Added on the site by ${ctx.authorName || 'a member'} (account ${ctx.accountId})`, evidence: `Added on the site by a relative${told}.${op.person.note ? ` In their words: “${op.person.note}”` : ''}`, by: ctx.accountId, at: ctx.at });
    src.numbers.forEach((n, i) => plan.insert(CITE_FIELD_SPEC, { id: `p:${made.personId}:${i}`, source_id: sourceIdOf(n), person_id: made.personId, field: null, note: src.notes.get(n) ?? null, position: i }));
    return { noop: false, fields: ['person'], sources: src.numbers, made: [made.personId], shown };
  }
  const current = await currentFields(q, id);
  if (!current) return refuse(404, 'unknown_person', 'That person is not in the record.');
  refuseStreetAddresses(op);
  if (op.op === 'fields') {
    const read = readOldGiven(current, op.fields, op.was);
    if (read.fields !== op.fields) return planProfileChange(q, plan, snap, { ...change, op: { ...op, ...read } }, ctx);
  }
  const hidden = await hiddenFieldsOf(q, id);
  const result: Applied = { noop: false, fields: [], sources: [], made: [], shown: await beforeAfter(q, snap, id, op) };
  const statement = summaryOf(op, namesFor(snap, id));
  if (!ctx.sourceOptional && !change.sources.length && needsSource(op, current)) refuse(400, 'source_required', SOURCE_REQUIRED);

  if (isLifeOp(op)) {
    const src = await planSources(q, plan, lifeNeedsSource(op) ? change.sources : [], ctx, statement);
    const why = 'reason' in op ? op.reason : change.note;
    const out = await planLifeRecord(q, plan, snap, id, op, { suggestionId: ctx.suggestionId, accountId: ctx.accountId, at: ctx.at, reason: why || null, sources: src, acceptCurrent: ctx.acceptCurrent });
    return { ...result, fields: out.fields, sources: src.numbers, made: out.made, noop: out.noop };
  }

  if (op.op === 'fields') {
    // the page as it was shown, against the page as it is
    const keys = Object.keys(op.fields);
    const HIDDEN_AS: Record<string, string> = { narrative: hidden.has('bio') ? 'bio' : 'summary', about: 'about', born: 'born', died: 'died', buried: 'buried', summary: 'summary', evidence: 'evidence', wall: 'wall', changes: 'changes', group: 'group' };
    for (const k of keys) if (HIDDEN_AS[k] && hidden.has(HIDDEN_AS[k])) refuse(400, 'invalid_change', `"${k}" is not offered for editing on this page.`);
    const fields = op.fields as Record<string, unknown>;
    // a field of parts (born, died, buried) is compared on the parts the change sends: a change of the date alone does not depend on the place
    const partsSent = (k: string): string[] => (k in PART_FIELDS ? PART_FIELDS[k as 'born'].filter((x) => isPlainObject(fields[k]) && x in (fields[k] as object)) : []);
    const pick = (v: unknown, k: string): unknown => (k in PART_FIELDS && isPlainObject(v) ? Object.fromEntries(partsSent(k).map((x) => [x, v[x] ?? null])) : v);
    const proposed = (k: string): unknown => (k in PART_FIELDS ? Object.fromEntries(partsSent(k).map((x) => [x, (fields[k] as Record<string, unknown>)[x] ?? null])) : k === 'living' ? fields.living === true : fields[k]);
    const moved: Record<string, unknown> = {};
    const todo = keys.filter((k) => !alike(k, pick(fieldNow(current, k), k), proposed(k)));
    for (const k of todo) if (!ctx.acceptCurrent && !alike(k, pick(fieldNow(current, k), k), pick(wasOf(k, op.was[k]), k))) moved[k] = fieldNow(current, k);
    if (Object.keys(moved).length) refuse(409, 'changed_since', 'This part of the page has changed since you opened it. Look at it again.', { now: moved });
    if (!todo.length) {
      const stands = sourcedAsItIs(change) ? [...new Set(keys.map((k) => CITED_AS[k] as string))] : [];
      if (!stands.length) return { ...result, noop: true };
      const src = await planSources(q, plan, change.sources, ctx, statement);
      let cites = 0;
      for (const field of stands) {
        const had = await q.query<Row>('SELECT source_id FROM fh.citation WHERE person_id = $1 AND field = $2', [id, field]);
        for (const n of src.numbers.filter((x) => !had.some((r) => r.source_id === sourceIdOf(x)))) {
          const row: Row = { id: `f:${id}:${field}:${n}`, source_id: sourceIdOf(n), person_id: id, field, note: src.notes.get(n) ?? null, position: had.length + cites++ };
          plan.insert(CITE_FIELD_SPEC, row);
          plan.log({ table: 'citation', rowId: String(row.id), action: 'create', before: null, after: row, suggestionId: ctx.suggestionId });
        }
      }
      return { ...result, fields: keys, sources: src.numbers, noop: !cites };
    }
    result.fields = todo;
    const story = todo.includes('narrative');
    // the text as the record is now, then with its new sources by number; its new pictures join the gallery
    const sent = story && op.fields.narrative ? checkLifeStory(op.fields.narrative, snap, change) : '';
    const src = await planSources(q, plan, change.sources, ctx, statement, story);
    result.sources = src.numbers;
    const written = numberKeys(sent, src.byRef);
    // what is hidden in the text as it is stored was not shown to the sender, and stays
    const narrative = story && current.storedNarrative ? keepUnseen(current.storedNarrative, written, await shownIn(q, [current.storedNarrative, written])) : written;
    if (story) {
      (result.shown as { after: Record<string, unknown> }).after.narrative = written || null;
      if (!ctx.check) for (const p of change.pictures ?? []) await planKeepPicture(q, plan, p.id, { at: ctx.at, suggestionId: ctx.suggestionId, reason: change.note, about: { personId: id } });
    }

    // the name in parts: beside the record, and making the display name when none is sent
    const naming = nameChange(current, op.fields, todo);
    if (naming?.name !== undefined && (!naming.name || naming.name.length > NAME_MAX)) refuse(400, 'invalid_change', naming.name ? `A name is at most ${NAME_MAX} characters.` : 'A name cannot be left empty.');
    let saved = false;
    // the fields of the person record: the record's writer marks them for the import
    const set: Record<string, unknown> = {};
    if (naming?.name !== undefined) set.name = naming.name;
    const placed: { place: string; cc: string; rg?: string }[] = [];
    for (const k of todo) {
      if (k === 'name' || k === 'sex' || k === 'status') set[k] = fields[k];
      else if (k === 'born') set.born = op.fields.born;
      else if (k === 'died' || k === 'buried') {
        // the record keeps no country for these: the place control's country and region go to the place row
        const { cc, rg, ...rest } = fields[k] as Record<string, unknown>;
        set[k] = rest;
        if (typeof cc === 'string' && typeof rest.p === 'string') placed.push({ place: rest.p, cc, ...(typeof rg === 'string' ? { rg } : {}) });
      } else if (k === 'living') set.living = fields.living === true ? 1 : null;
      else if ((TEXT_FIELDS as readonly string[]).includes(k) || k === 'group') set[k] = fields[k] ?? null;
    }
    // the life story is not a field of a suggestion's patch: it is put on the record itself
    if (Object.keys(set).length || story) {
      const check = Object.keys(set).length ? validatePatch({ op: 'set', personId: id, fields: set }, patchContext(snap)) : null;
      if (check && !check.ok) refuse(400, 'invalid_change', check.message);
      const { people } = await loadPeopleFull(q, [id]);
      let out;
      try {
        out = applyOps(check?.ok ? check.ops : [], people, 0);
      } catch (e) {
        if (e instanceof PatchError) refuse(409, 'changed_since', e.message);
        throw e;
      }
      if (!out.people.length) out.people.push(structuredClone(people.get(id) as Person));
      if (story) out.people[0].narrative = narrative;
      const done = await planPeople(q, plan, out.people, { suggestionId: ctx.suggestionId, siteEdit: { by: ctx.accountId, at: ctx.at }, ...(naming ? { nameParts: new Map([[id, naming.parts]]) } : {}) });
      saved = done.updated.includes(id);
      if (todo.includes('summary')) refuseLongStory(out.people[0], current);
      for (const pl of placed) {
        const placeId = placeIdOf(placeName(pl.place));
        if (placeId) plan.statement('UPDATE fh.place SET country = $2, region = $3 WHERE id = $1 AND country IS NULL', [placeId, pl.cc, pl.rg ?? null], 1, { keeps: true });
      }
      const before = people.get(id) as Person;
      // a value the person defines for themselves, replacing a different one, leaves the earlier one beside it;
      // so does one an assistant puts in the place of a value that has a source (with that source)
      const rested = change.cited?.replaces?.find((r) => r.rival)?.sources ?? [];
      if (src.statementOnly || rested.length) {
        const rivals: [string, unknown, unknown][] = [];
        if (set.name !== undefined) rivals.push(['name', before.name, set.name]);
        for (const [k, part, field] of [['born', 'd', 'birth_date'], ['born', 'p', 'birth_place'], ['died', 'd', 'death_date'], ['died', 'p', 'death_place']] as const) {
          const sent = fields[k] as Record<string, unknown> | undefined;
          if (sent && part in sent && todo.includes(k)) rivals.push([field, (before[k] as Record<string, unknown> | undefined)?.[part], sent[part]]);
        }
        for (const [field, was, now] of rivals) {
          if (typeof was !== 'string' || !was.trim() || same(was, now)) continue;
          const fact = readFact('alternate', { subject_table: 'person', subject: id, field, value: was.slice(0, 1000), ...(typeof now === 'string' ? { preferred: now.slice(0, 1000) } : {}), note: `The record said this until ${ctx.authorName || 'a member of the family'} changed it on ${LONG_DATE.format(new Date(ctx.at))}.`, grade: 'unknown' }, { hasPerson: (p) => p === id, hasSource: () => false }, { id: newFactId(FACTS.alternate, nowMs) });
          attachSources(fact, rested);
          await planFact(q, plan, fact, { origin: 'site', suggestionId: ctx.suggestionId, stored: null });
        }
      }
    }
    // the person's own row: About and the birth surname are not part of the research's record
    const row: Row = {};
    if (todo.includes('about')) {
      row.about = op.fields.about ?? null;
      row.about_by = op.fields.about ? ctx.accountId : null;
    }
    if (todo.includes('birthSurname')) row.birth_surname = op.fields.birthSurname ?? null;
    if (Object.keys(row).length) {
      const before = { about: current.about, about_by: current.aboutBy, birth_surname: current.birthSurname };
      plan.set('fh.person', { id }, row, { aside: !('birth_surname' in row) });
      plan.log({ table: 'person-profile', rowId: id, action: 'update', before, after: { ...before, ...row }, suggestionId: ctx.suggestionId, ...(change.note ? { reason: change.note } : {}) });
    }
    if (naming) await planNameParts(q, plan, id, naming.parts, { name: naming.name ?? op.fields.name, written: saved, by: ctx.accountId, at: ctx.at, suggestionId: ctx.suggestionId, reason: change.note });
    // each field changed is cited by the sources given (those of its earlier value go with it)
    const cited = todo.map((k) => CITED_AS[k]).filter((x): x is string => !!x);
    for (const field of [...new Set(cited)]) {
      const old: Row[] = [];
      // the sources of the story's earlier parts go with the document's
      for (const f of field === 'narrative' ? ['narrative', 'summary', 'bio'] : [field]) old.push(...(await q.query<Row>('SELECT id, source_id, person_id, field, note, position FROM fh.citation WHERE person_id = $1 AND field = $2', [id, f])));
      if (field === 'narrative') {
        // what the text marks, then what is said of the whole of it: those given now, else those it had
        const marked = storyMdRefs(narrative).sources;
        const whole = src.numbers.filter((n) => !marked.includes(n));
        const had = storyMdRefs(current.storedNarrative ?? '').sources;
        const numberOf = (r: Row) => Number(String(r.source_id).slice(1));
        const stay = whole.length ? [] : old.filter((r) => !marked.includes(numberOf(r)) && !had.includes(numberOf(r)));
        const rows = [...marked, ...whole].map((n) => ({ id: `f:${id}:${field}:${n}`, source_id: sourceIdOf(n), person_id: id, field, note: src.notes.get(n) ?? old.find((r) => numberOf(r) === n)?.note ?? null }));
        plan.diff(CITE_FIELD_SPEC, old, [...rows, ...stay].map((r, position) => ({ ...r, position })));
        continue;
      }
      if (!src.numbers.length) continue;
      const now = src.numbers.map((n) => ({ id: `f:${id}:${field}:${n}`, source_id: sourceIdOf(n), person_id: id, field, note: src.notes.get(n) ?? null }));
      // the sources of a value go with it; where something they may be cited for stays (the place beside a new date, the name beside a new nickname) so do they
      const stay = citedStill(current, field, op.fields) ? old.filter((r) => !now.some((x) => x.id === r.id)) : [];
      plan.diff(CITE_FIELD_SPEC, old, [...now, ...stay].map((r, position) => ({ ...r, position })));
    }
    return result;
  }

  if (op.op === 'paragraph-add' || op.op === 'paragraph-edit' || op.op === 'paragraph-remove') {
    // the paragraphs are the document's old form: the record's writer takes the change into the document (db/narrative.ts)
    if (hidden.has('bio')) refuse(400, 'invalid_change', 'The narrative is not offered for editing on this page.');
    const bio = [...current.bio];
    if (op.op !== 'paragraph-add') {
      if (op.index >= bio.length || (!ctx.acceptCurrent && !same(bio[op.index], op.was))) refuse(409, 'changed_since', 'This paragraph has changed since you opened the page. Look at it again.', { now: { index: op.index, text: bio[op.index] ?? null } });
      if (op.op === 'paragraph-edit' && same(bio[op.index], op.text)) return { ...result, noop: true };
    }
    if (op.op === 'paragraph-add') bio.splice(Math.min(op.index ?? bio.length, bio.length), 0, sanitizeBioHtml(op.text));
    else if (op.op === 'paragraph-edit') bio[op.index] = sanitizeBioHtml(op.text);
    else bio.splice(op.index, 1);
    const src = await planSources(q, plan, change.sources, ctx, statement);
    const { people } = await loadPeopleFull(q, [id]);
    const person = structuredClone(people.get(id) as Person);
    if (bio.length) person.bio = bio;
    else delete person.bio;
    await planPeople(q, plan, [person], { suggestionId: ctx.suggestionId, reason: op.op === 'paragraph-remove' ? op.reason || null : null, siteEdit: { by: ctx.accountId, at: ctx.at } });
    refuseLongStory(person, current);
    if (src.numbers.length) src.numbers.forEach((n, i) => plan.insert(CITE_FIELD_SPEC, { id: `f:${id}:bio:${n}:${randomBytes(4).toString('hex')}`, source_id: sourceIdOf(n), person_id: id, field: 'bio', note: src.notes.get(n) ?? null, position: 100 + i }));
    return { ...result, fields: ['bio'], sources: src.numbers };
  }

  if (op.op === 'portrait') {
    const pictures = await q.query<Row>("SELECT mp.media_id, mp.is_profile_picture, m.avatar_s3_key FROM fh.media_person mp JOIN fh.media m ON m.id = mp.media_id WHERE mp.person_id = $1 AND (mp.position >= 0 OR mp.is_profile_picture) AND m.hidden_at IS NULL AND m.review = 'approved'", [id]);
    const chosen = pictures.find((p) => p.media_id === op.mediaId) ?? refuse(400, 'invalid_change', 'That picture is not one of the pictures of this page.');
    if (!chosen.avatar_s3_key) refuse(400, 'invalid_change', 'That picture has no portrait cut from it yet.');
    const was = pictures.filter((p) => p.is_profile_picture === true).map((p) => String(p.media_id));
    if (was.length === 1 && was[0] === op.mediaId) return { ...result, noop: true };
    plan.statement('UPDATE fh.media_person SET is_profile_picture = (media_id = $2) WHERE person_id = $1', [id, op.mediaId], pictures.length, { keeps: true });
    plan.log({ table: 'media_person', rowId: `${op.mediaId}|${id}`, action: 'portrait', before: { portrait: was }, after: { portrait: [op.mediaId] }, suggestionId: ctx.suggestionId });
    result.fields = ['portrait'];
    return result;
  }

  if (op.op === 'connection-add' || op.op === 'connection-edit' || op.op === 'connection-remove') {
    const src = await planSources(q, plan, op.op === 'connection-remove' ? [] : change.sources, ctx, statement);
    const out = await planConnection(q, plan, snap, id, op, { suggestionId: ctx.suggestionId, accountId: ctx.accountId, authorName: ctx.authorName, reason: op.op === 'connection-remove' ? op.reason || null : (change.note ?? null), sources: src, acceptCurrent: ctx.acceptCurrent, unsaid: ctx.unsaid });
    return { ...result, fields: ['connections'], sources: src.numbers, made: out.made ? [out.made] : [] };
  }

  if (op.op === 'name-add') {
    const src = await planSources(q, plan, change.sources, ctx, statement);
    // a name that was added before is not added twice: its source joins the others of it
    const there = (await q.query<Row>("SELECT id, full_text FROM fh.person_name WHERE person_id = $1 AND kind = $2 AND origin <> 'record' ORDER BY position, id", [id, op.name.kind])).find((r) => same(r.full_text, op.name.full));
    const stored = there ? await loadFact(q, FACTS.name, { id: String(there.id) }) : null;
    if (stored) {
      const more = src.numbers.filter((n) => !stored.src.includes(n));
      if (!more.length) return { ...result, noop: true };
      const again: ReadFact = { spec: FACTS.name, row: { ...stored.row }, src: [...stored.src], places: new Map(), orgs: new Map(), people: [id], dropped: [] };
      attachSources(again, more);
      await planFact(q, plan, again, { origin: 'site', suggestionId: ctx.suggestionId, stored });
      return { ...result, fields: ['names'], sources: src.numbers, made: [String(there?.id)] };
    }
    const fact = factOrRefuse('name', { person: id, kind: op.name.kind, full: op.name.full, ...(op.name.fromYear !== undefined ? { from_year: op.name.fromYear } : {}) }, snap, id, newFactId(FACTS.name, nowMs));
    attachSources(fact, src.numbers);
    await planFact(q, plan, fact, { origin: 'site', suggestionId: ctx.suggestionId, stored: null });
    return { ...result, fields: ['names'], sources: src.numbers, made: [String(fact.row.id)] };
  }

  if (op.op === 'name-remove') {
    const row = (await q.query<Row>('SELECT id, person_id, full_text, origin, kind FROM fh.person_name WHERE id = $1', [op.id]))[0];
    if (!row || row.person_id !== id || row.kind === 'title') return refuse(404, 'not_found', 'No such name on this page.');
    if (row.origin === 'record') {
      // one of the record's own "also known as": the record loses it (marked, so the import keeps it out)
      const { people } = await loadPeopleFull(q, [id]);
      const person = structuredClone(people.get(id) as Person);
      const aka = (person.aka ?? []).filter((a) => a !== row.full_text);
      if (aka.length) person.aka = aka;
      else delete person.aka;
      await planPeople(q, plan, [person], { suggestionId: ctx.suggestionId, reason: op.reason || null, siteEdit: { by: ctx.accountId, at: ctx.at } });
      return { ...result, fields: ['names'] };
    }
    if (row.origin === 'import') return refuse(400, 'invalid_change', 'This name comes from the research\'s own files and cannot be removed here. Tell an administrator (on the page, "Something else…").');
    const stored = await loadFact(q, FACTS.name, { id: op.id });
    if (!stored) return refuse(404, 'not_found', 'No such name on this page.');
    planDeleteFact(plan, FACTS.name, { id: op.id });
    plan.log({ table: FACTS.name.table, rowId: op.id, action: 'delete', before: factOut(FACTS.name, stored.row, stored.src), after: null, reason: op.reason || null, suggestionId: ctx.suggestionId, detail: { type: 'name' } });
    return { ...result, fields: ['names'] };
  }

  // the lines of a life
  const lines = await lifeRows(q, id, { sub: ctx.accountId, isAdmin: true });
  const line = op.op === 'life-edit' || op.op === 'life-remove' ? lines.find((l) => l.item.id === op.id) : undefined;
  if ((op.op === 'life-edit' || op.op === 'life-remove') && (!line || !line.item.editable)) return refuse(404, 'not_found', 'No such line of this life that can be changed here (what the research wrote is changed by telling an administrator).');
  if (op.op === 'life-remove') {
    const l = line as LifeRow;
    if (l.store === 'life' && l.item.origin === 'research') {
      if (/:t\d+$/.test(l.item.id)) await planTimelineLine(q, plan, id, l.item.id, null, ctx, op.reason || null);
      else await planLivedWithout(q, plan, id, l.item.id, ctx, op.reason || null);
    }
    // one the research's files gave, changed here since or not, is hidden: deleted, the next import would bring it back
    else if (l.item.origin === 'research' || (l.store !== 'life' && (await fromTheFiles(q, l)))) planHideResearchLine(plan, l, ctx, op.reason || null);
    else if (l.store === 'life') await planLifeEvent(q, plan, { op: 'delete', id: op.id }, { suggestionId: ctx.suggestionId, reason: op.reason || null });
    else {
      const spec = l.store === 'milestone' ? FACTS.milestone : FACTS.occupation;
      const stored = await loadFact(q, spec, { id: op.id });
      planDeleteFact(plan, spec, { id: op.id });
      plan.log({ table: spec.table, rowId: op.id, action: 'delete', before: stored ? factOut(spec, stored.row, stored.src) : null, after: null, reason: op.reason || null, suggestionId: ctx.suggestionId, detail: { type: spec.type } });
    }
    return { ...result, fields: ['life'] };
  }
  const item = op.item;
  if (op.op === 'life-edit') {
    const l = line as LifeRow;
    if (l.item.type !== item.type && !(l.item.type === 'event' && item.type === 'event')) refuse(400, 'invalid_change', 'A line keeps its type: a home stays a home, work stays work.');
    if (item.type === 'event' && !item.title && !(l.store === 'life' && l.item.origin !== 'research')) invalid(TITLE_NEEDED);
    if ((item.kind === 'census' || item.kind === 'residence') && item.kind !== l.item.kind) refuse(400, 'invalid_change', 'A census entry or a home entry is the research\'s kind of line: an event is not turned into one.');
    if (op.was && !ctx.acceptCurrent) {
      const nowValue = lineValue(l.item);
      const moved = Object.keys(op.was).some((k) => k in nowValue && !same(nowValue[k], op.was?.[k]));
      if (moved) refuse(409, 'changed_since', 'This line has changed since you opened it. Look at it again.', { now: nowValue });
    }
  }
  const src = await planSources(q, plan, change.sources, ctx, statement);
  const place = item.place === undefined ? null : typeof item.place === 'string' ? { name: placeName(item.place), text: item.place } : { name: placeName(item.place.name), text: item.place.name, cc: item.place.cc, rg: item.place.rg };
  const placeRef = place ? { id: placeIdOf(place.name), name: place.name, cc: place.cc ?? null, rg: place.rg ?? null } : null;

  let existing = op.op === 'life-edit' ? (line as LifeRow) : null;
  const cited = existing?.item.sources ?? [];
  // a line of the research's timeline is changed in the record's own timeline (marked, so the import keeps it)
  if (existing && existing.store === 'life' && existing.item.origin === 'research' && /:t\d+$/.test(existing.item.id)) {
    await planTimelineLine(q, plan, id, existing.item.id, item, ctx, null, src.numbers);
    return { ...result, fields: ['timeline'], sources: src.numbers };
  }
  // a home the research wrote: it leaves the record's homes (marked) and the edited one is a home of the site's
  if (existing && existing.store === 'life' && existing.item.origin === 'research') {
    await planLivedWithout(q, plan, id, existing.item.id, ctx, null);
    existing = null;
  }
  if (item.type === 'home' || existing?.store === 'life') {
    // homes, and the lines added from "My story", are life lines of their own (db/life-writer.ts)
    const fields: Row = {
      kind: item.type === 'home' ? 'residence' : (item.kind ?? existing?.item.kind ?? 'other'),
      date_text: item.date ?? null,
      year: item.type === 'home' ? (item.fromYear ?? yearIn(item.date) ?? null) : yearIn(item.date),
      end_year: item.type === 'home' ? (item.toYear ?? null) : item.toYear !== undefined ? item.toYear : (existing?.item.toYear ?? null),
      place_id: placeRef?.id ?? null,
      place_text: place?.text ?? null,
      text: item.type === 'home' ? (item.text ?? null) : (item.text ?? item.title ?? null),
    };
    let eventId: string;
    if (existing) {
      eventId = existing.item.id;
      await planLifeEvent(q, plan, { op: 'update', id: eventId, fields, place: placeRef }, { suggestionId: ctx.suggestionId });
    } else {
      eventId = newId(nowMs, ctx.role === 'self' ? 'self-' : 'site-');
      const row: Row = { ...fields, id: eventId, person_id: id, origin: ctx.role === 'self' ? 'self' : 'site', position: 5000 + (nowMs % 100000), contributed_by: ctx.accountId, contribution_id: null, review: 'approved', grade: change.cited?.ceiling ?? PAGE_GRADE };
      await planLifeEvent(q, plan, { op: 'insert', row, place: placeRef }, { suggestionId: ctx.suggestionId });
      result.made.push(eventId);
    }
    // (what a home of the research's rested on, the line it has become rests on)
    const have = existing ? cited : [];
    [...(existing ? [] : cited), ...src.numbers.filter((n) => !cited.includes(n))].forEach((n, i) => plan.insert(CITE_EVENT_SPEC, { id: `e:${eventId}:${n}`, source_id: sourceIdOf(n), event_id: eventId, note: src.notes.get(n) ?? null, position: have.length + i }));
    return { ...result, fields: ['life'], sources: src.numbers };
  }
  // a life event or work: a structured record of the site, graded no higher than probable
  const type: FactType = item.type === 'work' ? 'occupation' : 'milestone';
  const written: Record<string, unknown> =
    type === 'occupation'
      ? { person: id, title: item.title, organization: item.organization, place: place ? { place: place.text, ...(place.cc ? { cc: place.cc, ...(place.rg ? { rg: place.rg } : {}) } : {}) } : undefined, from: item.date, to: item.end, note: item.text, grade: change.cited?.ceiling ?? PAGE_GRADE, sector: item.sector || undefined }
      : { person: id, kind: item.kind ?? existing?.item.kind ?? 'other', title: item.title, date: item.date, end: item.end, place: place ? { place: place.text, ...(place.cc ? { cc: place.cc, ...(place.rg ? { rg: place.rg } : {}) } : {}) } : undefined, text: item.text, organization: item.organization, grade: change.cited?.ceiling ?? PAGE_GRADE, outcome: item.outcome || undefined, detail: item.detail ?? undefined };
  const factId = existing ? existing.item.id : newFactId(FACTS[type], nowMs);
  const fact = factOrRefuse(type, Object.fromEntries(Object.entries(written).filter(([, v]) => v !== undefined)), snap, id, factId, await organizationIndex(q));
  const stored = existing ? await loadFact(q, FACTS[type], { id: factId }) : null;
  attachSources(fact, [...(stored?.src ?? []), ...src.numbers]);
  if (stored) {
    // what the page's form did not send stays as it was; an administrator's edit, or one a document supports, keeps how sure the record is
    for (const [column, given] of type === 'milestone' ? ([['outcome', item.outcome], ['detail', item.detail]] as const) : ([['sector', item.sector]] as const)) if (given === undefined) fact.row[column] = stored.row[column] ?? null;
    // (and one sent back as it stands, for its source alone, is no less sure for having one more)
    if (ctx.sourceOptional || (change.sources.length > 0 && !src.statementOnly && !change.cited?.ceiling) || (existing && sameLine(item, lineValue(existing.item)))) fact.row.grade = stored.row.grade;
  }
  await planFact(q, plan, fact, { origin: 'site', suggestionId: ctx.suggestionId, stored, contributedBy: ctx.accountId });
  // a line of the research's structured files, once changed here, is the site's: that import leaves it alone from now on
  if (existing && existing.item.origin === 'research') plan.set(`fh.${FACTS[type].table}`, { id: factId }, { import_hash: null, ...(type === 'milestone' ? {} : { origin: 'site' }) });
  if (!existing) result.made.push(factId);
  return { ...result, fields: ['life'], sources: src.numbers };
}

// ---------------------------------------------------------------------------------------------
// the owner's rule 1 (25 Dec 2026): "for new information yes, for editing existing requires admin on critical pieces"
// ---------------------------------------------------------------------------------------------

/** Fields of a page whose existing value an administrator checks before a member's change to it shows. */
export const CRITICAL_FIELDS: ReadonlySet<string> = new Set(['name', ...ALL_NAME_PARTS, 'birthSurname', 'sex', 'born.d', 'born.p', 'died.d', 'died.p', 'buried.p', 'buried.u', 'living', 'narrative', 'summary', 'evidence', 'wall', 'changes', 'bio', 'status', 'group']);

/**
 * Whether a member's change to a piece of their own page waits for an administrator. A field: when it
 * is critical and has a value on record (setting an empty one is new information). A line of the life
 * or a name: when the research wrote it, or it rests on a document (any cited source that is not a
 * family statement). Everything else — About, the portrait, what the member added on their own word —
 * applies at once. (An administrator's own change, and a self-confirmed member's, are decided before this.)
 */
export function changeNeedsAdmin(piece: { field: string; hasValue: boolean } | { research: boolean; documented: boolean }): boolean {
  if ('field' in piece) return CRITICAL_FIELDS.has(piece.field) && piece.hasValue;
  return piece.research || piece.documented;
}

/** Whether any of these sources is a document (not a family statement). */
const documented = (sources: readonly number[], kindOf: (n: number) => string | undefined): boolean => sources.some((n) => kindOf(n) !== FAMILY_STATEMENT_KIND);

/** Whether a field of the page has a value on record (sex U is "not recorded"). */
function hasValue(current: CurrentFields, field: string): boolean {
  switch (field) {
    // a part, even an empty one, is part of the name the page shows: changed by the same rule as the name
    case 'name':
    case 'given':
    case 'middle':
    case 'surname':
    case 'suffix':
    case 'nickname':
      return !!current.name;
    case 'birthSurname':
      return !!current.birthSurname;
    // as the surname at birth: one only read from the name is not on record yet
    case 'birthMiddle':
      return !!current.parts.birthMiddle && partMark('birthMiddle') in current.marks;
    case 'sex':
      return current.sex !== 'U';
    case 'born.d':
      return !!current.born.d;
    case 'born.p':
      return !!current.born.p;
    case 'about':
      return !!current.about;
    case 'died':
      return !!(current.died.d || current.died.p);
    case 'buried':
      return !!(current.buried.p || current.buried.u);
    case 'died.d':
    case 'died.p':
      return !!current.died[field.slice(5) as 'd' | 'p'];
    case 'buried.p':
    case 'buried.u':
      return !!current.buried[field.slice(7) as 'p' | 'u'];
    case 'living':
      return current.living;
    case 'narrative':
    case 'summary':
    case 'evidence':
    case 'wall':
    case 'changes':
    case 'group':
      return !!current[field];
    case 'status':
      return true;
    case 'bio':
      return current.bio.length > 0;
    default:
      return false;
  }
}

/** Takes one of the research's homes out of the person's `lived` (the field is marked, so the import keeps it out). */
async function planLivedWithout(q: Queryable, plan: Plan, personId: string, eventId: string, ctx: ApplyContext, why: string | null): Promise<void> {
  const at = /:r(\d+)$/.exec(eventId);
  const { people } = await loadPeopleFull(q, [personId]);
  const person = structuredClone(people.get(personId) as Person);
  const homes = livedPlaces(person.lived);
  if (!at || Number(at[1]) >= homes.length) refuse(409, 'changed_since', 'The homes on record have changed since. Look at the page again.');
  const rest = homes.filter((_h, i) => i !== Number((at as RegExpExecArray)[1]));
  if (rest.length) person.lived = rest.join(' → ');
  else delete person.lived;
  await planPeople(q, plan, [person], { suggestionId: ctx.suggestionId, reason: why, siteEdit: { by: ctx.accountId, at: ctx.at } });
}

/** Changes or removes one line of the record's own timeline (the field is marked, so the import keeps the site's timeline). */
async function planTimelineLine(q: Queryable, plan: Plan, personId: string, eventId: string, item: LifeItemIn | null, ctx: ApplyContext, why: string | null, cite: readonly number[] = []): Promise<void> {
  const at = /:t(\d+)$/.exec(eventId);
  const { people } = await loadPeopleFull(q, [personId]);
  const person = structuredClone(people.get(personId) as Person);
  const lines = person.timeline ?? [];
  const i = at ? Number(at[1]) : -1;
  if (i < 0 || i >= lines.length) refuse(409, 'changed_since', 'The timeline has changed since. Look at the page again.');
  if (item) lines[i] = { d: item.date ?? '', t: item.title ?? item.text ?? '', s: [...new Set([...(lines[i].s ?? []), ...cite])] };
  else lines.splice(i, 1);
  if (lines.length) person.timeline = lines;
  else delete person.timeline;
  await planPeople(q, plan, [person], { suggestionId: ctx.suggestionId, reason: why, siteEdit: { by: ctx.accountId, at: ctx.at } });
}

/** Whether an import ever wrote this milestone or work (the change log says). */
async function fromTheFiles(q: Queryable, l: LifeRow): Promise<boolean> {
  const table = l.store === 'milestone' ? 'event' : 'occupation';
  return (await q.query("SELECT 1 FROM fh.change_log WHERE table_name = $1 AND row_id = $2 AND action = 'import' LIMIT 1", [table, l.item.id])).length > 0;
}

/** A milestone or work of the research's structured files is hidden, not deleted (that import would bring it back). */
function planHideResearchLine(plan: Plan, l: LifeRow, ctx: ApplyContext, why: string | null): void {
  const table = l.store === 'milestone' ? 'event' : 'occupation';
  plan.set(`fh.${table}`, { id: l.item.id }, { hidden_at: ctx.at, hidden_by: ctx.accountId });
  plan.log({ table, rowId: l.item.id, action: 'hidden', before: lineValue(l.item), after: null, reason: why, suggestionId: ctx.suggestionId, detail: { type: l.store } });
}

function factOrRefuse(type: FactType, written: Record<string, unknown>, snap: Snapshot, personId: string, id: string, orgId?: (name: string) => string | undefined): ReadFact {
  try {
    return readFact(type, written, { hasPerson: (p) => p === personId || snap.index.pos.has(p), hasSource: (n) => snap.sourceByN.has(n), orgId }, { id });
  } catch (e) {
    if (e instanceof FactError) return refuse(400, 'invalid_change', e.message);
    throw e;
  }
}

/** What only an administrator may change: the grade and the branch (judgements about the evidence and the research's grouping). */
function refuseAdminOnly(op: ProfileOp, user: SessionUser): void {
  if (!user.isAdmin && isLifeOp(op) && lifeSetsGrade(op)) refuse(400, 'invalid_change', 'How sure the record is stays an administrator\'s judgement.');
  if (user.isAdmin || op.op !== 'fields') return;
  for (const k of ADMIN_FIELDS) if (k in op.fields) refuse(400, 'invalid_change', `"${k}" is an administrator's judgement and is changed by an administrator.`);
}

/** The facts a `fields` change is about: a change of name parts is a change of the name too (named first). */
function fieldKeys(fields: ProfileFields): string[] {
  const keys = Object.keys(fields);
  return [...new Set(keys.some(isNameKey) ? ['name', ...keys] : keys)].map((k) => `field:${k}`);
}

/** The fields or lines a change touches, for "one waiting change per field and sender". */
function targetsOf(op: ProfileOp): string[] {
  if (isLifeOp(op)) return [lifeKeyOf(op)];
  switch (op.op) {
    case 'fields':
      return fieldKeys(op.fields);
    case 'name-remove':
      return [`name:${op.id}`];
    case 'life-edit':
    case 'life-remove':
      return [`life:${op.id}`];
    case 'portrait':
      return ['portrait'];
    case 'paragraph-edit':
    case 'paragraph-remove':
      return [`paragraph:${op.index}`];
    case 'connection-add':
      return [connectionKey(op.relation, otherOf(op) ?? 'new')];
    case 'connection-edit':
    case 'connection-remove':
      return [connectionKey(op.relation, op.otherId)];
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------------------------
// how a change reads for those who decide it
// ---------------------------------------------------------------------------------------------

/** A change to a page as the inbox, the administrators' queue and My suggestions show it. */
export interface ProfileChangeItem {
  id: string;
  personId: string;
  person: PersonBrief | null;
  /** What it does, in words ("Born: 3 May 1950, Leeds"). */
  summary: string;
  /** The part of the page it changes, as it is now (null: it adds something new), and as it would be (null: it removes it). */
  before: unknown;
  after: unknown;
  sources: SourceRef[];
  /** The sources as titles, links and citations (as every suggestion's `sources` read). */
  sourceLines: ({ ref?: string; title: string; n?: number; url?: string; citation?: string; quote?: string } & SourceHow)[];
  /** Sent through an assistant: what its sources can carry, and what it replaces that the record has on a source (core/cited.ts). */
  cited?: Cited;
  created: string;
  by: { name: string; person: PersonBrief | null; mine: boolean };
  state: 'waiting' | 'applied' | 'declined' | 'withdrawn';
  /** Who is expected to answer now. */
  needs: Needs;
  /** The people who may agree besides an administrator. */
  expected: PersonBrief[];
  /** Who has agreed (a critical change then waits for an administrator as well). */
  agreed: { person: PersonBrief | null; role: 'subject' | 'parent'; at: string | null }[];
  /** It changes a critical fact that has a value: an administrator decides it in the end. */
  critical: boolean;
  /** It rests only on someone's word about another person ("I know this myself"): to be verified. */
  unverified: boolean;
  /** A report that someone marked as living has died: administrators only, never shown to the person. */
  deathReport: boolean;
  /** A family link (two people, each asked). */
  link?: true;
  /** Administrators only, for a link that makes a new person: entries already in the record it may be (namesakes first). */
  candidates?: LikelyPerson[];
  /** Administrators only, for a waiting family link: what is in the record already and hidden, in a sentence each. Its sender was not told. */
  hiddenLink?: string[];
  /** The fact it is about (`keys[0]`), and every fact (a `fields` change may touch several). */
  key: string;
  keys: string[];
  /** Something new: the list it would appear in, and where among the paragraphs. */
  appearsIn?: 'names' | 'life' | 'paragraphs' | 'connections';
  position?: number;
  /** Who proposed it, who agreed (and for which side), who kept or declined it. Names are the people's, never addresses. */
  proposedBy: Who;
  agreedBy: (Who & { role: 'subject' | 'parent'; side: PersonBrief | null; at: string | null })[];
  decidedBy: Who | null;
  /** How it ended, in words ("Kept by an administrator", "Not kept by an administrator: <reason>"). */
  outcome: string;
  /** When it was decided (or sent, while it waits). */
  when: string;
  /** The sender's reason for a removal (emptying About included). */
  reason?: string;
  /** The decider's reason. */
  note?: string;
  decidedRole?: string;
  decidedAt?: string;
  /** The change set it was sent in, or null (sent on its own). */
  setId: string | null;
  /** How it was sent: on the site, or through an assistant. */
  via: 'web' | 'mcp';
  /** Where it was decided (absent: not decided, or before this was kept). */
  decidedVia?: 'web' | 'mcp';
  /** It takes something out of the record (core/removals.ts): always for an administrator, on the site. */
  removal: boolean;
  /** A change of the life story: `before.narrative` and `after.narrative` compared, with what is needed to draw them. */
  lifeStory?: LifeStoryReview;
}

function lifeStoryReview(snap: Snapshot, before: string, after: string, change: ProfileChange, state: ProfileChangeItem['state'], opens: boolean): LifeStoryReview {
  const [was, now] = [storyMdRefs(before), storyMdRefs(after)];
  const differ = <T>(a: readonly T[], b: readonly T[]) => ({ added: b.filter((x) => !a.includes(x)), removed: a.filter((x) => !b.includes(x)) });
  // once it is kept, its sources and its pictures are the record's
  const kept = state === 'applied';
  return {
    ...documentDiff(before, after),
    refs: documentRefs(snap, [was, now]),
    newSources: kept ? [] : newSourcesOf(newRefs(change.sources)),
    newPictures: kept ? [] : (change.pictures ?? []).map(({ page, credit, ...p }) => (opens && state === 'waiting' ? { ...p, ...(page ? { page } : {}), ...(credit ? { credit } : {}), url: `/api/story/pictures/${p.id}/file` } : { ...p, url: null })),
    sources: differ(was.sources, now.sources),
    pictures: differ(was.media, now.media),
  };
}

/** The page's part a change touches, now, and as the change would leave it. */
async function beforeAfter(q: Queryable, snap: Snapshot, personId: string, op: ProfileOp): Promise<{ before: unknown; after: unknown }> {
  if (isLifeOp(op)) return lifeBeforeAfter(q, snap, personId, op);
  switch (op.op) {
    case 'connection-add':
    case 'connection-edit':
    case 'connection-remove':
      return connectionBeforeAfter(q, snap, personId, op);
    case 'person-add':
      return { before: null, after: { newPerson: op.person } };
    case 'fields': {
      const current = await currentFields(q, personId);
      const read = current ? readOldGiven(current, op.fields, op.was) : op;
      if (read.fields !== op.fields) return beforeAfter(q, snap, personId, { ...op, ...read });
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(op.fields)) {
        if (k in PART_FIELDS) {
          const sent = v as Record<string, unknown>;
          const parts = PART_FIELDS[k as 'born'].filter((x) => x in sent);
          before[k] = Object.fromEntries(parts.map((x) => [x, (current?.[k as 'born'] as Record<string, unknown> | undefined)?.[x] ?? null]));
          after[k] = Object.fromEntries(parts.map((x) => [x, sent[x] ?? null]));
        } else {
          before[k] = current ? fieldNow(current, k) : null;
          after[k] = v ?? null;
        }
      }
      // parts sent without the name: the name they make is shown beside them
      if (current && !('name' in op.fields) && Object.keys(op.fields).some(isNameKey)) {
        before.name = current.name;
        after.name = nameWith(current, op.fields);
      }
      return { before, after };
    }
    case 'name-add':
      return { before: null, after: op.name };
    case 'name-remove': {
      const n = (await q.query<Row>('SELECT kind, full_text, from_year FROM fh.person_name WHERE id = $1', [op.id]))[0];
      return { before: n ? { kind: n.kind, full: n.full_text, fromYear: n.from_year ?? null } : null, after: null };
    }
    case 'life-add':
      return { before: null, after: op.item };
    case 'life-edit':
    case 'life-remove': {
      const line = (await lifeRows(q, personId, { sub: '', isAdmin: true })).find((l) => l.item.id === op.id);
      return { before: line ? lineValue(line.item) : null, after: op.op === 'life-edit' ? op.item : null };
    }
    case 'paragraph-add':
      return { before: null, after: { index: op.index ?? null, text: op.text } };
    case 'paragraph-edit':
    case 'paragraph-remove': {
      const current = await currentFields(q, personId);
      const now = current?.bio[op.index] ?? op.was;
      return { before: { index: op.index, text: now }, after: op.op === 'paragraph-edit' ? { index: op.index, text: op.text } : null };
    }
    case 'portrait': {
      const chosen = (await q.query<{ media_id: string }>('SELECT mp.media_id FROM fh.media_person mp JOIN fh.media m ON m.id = mp.media_id AND m.hidden_at IS NULL WHERE mp.person_id = $1 AND mp.is_profile_picture = true', [personId]))[0];
      return { before: chosen ? { mediaId: chosen.media_id } : null, after: { mediaId: op.mediaId } };
    }
  }
}

/**
 * Whether a change takes something out of the record: by what it is, or by what the rows would lose if it were made
 * now (core/removals.ts `takesAway`), whatever its sender says the page showed. One that cannot be made is not judged:
 * it is refused where it is looked at.
 */
async function takesOut(q: Queryable, snap: Snapshot, change: ProfileChange, ctx: ApplyContext): Promise<boolean> {
  const { op } = change;
  if (op.op === 'fields') {
    const current = await currentFields(q, ctx.personId);
    if (isRemoval({ ...op, was: current ? Object.fromEntries(Object.keys(op.fields).map((k) => [k, fieldNow(current, k)])) : {} })) return true;
  } else if (op.op !== 'journey-edit' && isRemoval(op)) return true;
  if (op.op === 'picture-add') return false;
  const plan = new Plan();
  try {
    await planProfileChange(q, plan, snap, op.op === 'connection-add' ? { ...change, op: await prepareConnection(q, snap, ctx.personId, op) } : change, { ...ctx, suggestionId: 'check', check: true, acceptCurrent: true });
  } catch (e) {
    if (e instanceof ProfileError || e instanceof TagError) return false;
    throw e;
  }
  return (await takesAway(q, plan)).length > 0;
}

/** Refuses to carry out what an assistant sent or decides, when the record has moved and it takes something away by now. */
export async function refuseTaking(q: Queryable, plan: Plan): Promise<void> {
  if ((await takesAway(q, plan)).length) refuse(403, 'needs_person', TAKES_OUT);
}
export const TAKES_OUT = 'Taking something out of the record, and every picture, is kept by a person on the site, not through an assistant. An assistant may turn it down.';

/** Profile suggestions (rows of fh.suggestion) as the people who decide them read them. `viewer`: the account asking. */
/** Someone who proposed, agreed to or decided a change: their entry in the tree by its display name (never an address). */
export interface Who {
  person: PersonBrief | null;
  /** The person's display name, else the account's names, else "A member" / "An administrator". */
  name: string;
  /** Administrators only. */
  accountId?: string;
}

/** Reads accounts as people (cached per call). */
function whoReader(q: Queryable, snap: Snapshot, admin: boolean) {
  const cache = new Map<string, { personId: string | null; names: string }>();
  return async (accountId: string | null | undefined, fallback = GONE_MEMBER): Promise<Who | null> => {
    if (!accountId) return null;
    if (!cache.has(accountId)) {
      const a = (await q.query<Row>('SELECT person_id, given_name, family_name FROM fh.account WHERE id = $1', [accountId]))[0];
      cache.set(accountId, { personId: a?.person_id ? String(a.person_id) : null, names: a ? `${a.given_name ?? ''} ${a.family_name ?? ''}`.trim() : '' });
    }
    const c = cache.get(accountId) as { personId: string | null; names: string };
    const person = c.personId ? briefById(snap, c.personId) : null;
    return { person, name: person?.name || typedName(c.names) || fallback, ...(admin ? { accountId } : {}) };
  };
}

/**
 * The fact keys a change is about (`field:born`, `life:<id>`, `connection:parent:gus`), and for something new,
 * where it would appear: `name:new`, `life:new`, `paragraph:new` (at `position`), `connection:<relation>:new`
 * (someone new) or the key the link will have. `made`: rows an applied change made (their keys once made).
 */
export function keysOf(op: ProfileOp, made: readonly string[] = []): { keys: string[]; appearsIn?: 'names' | 'life' | 'paragraphs' | 'connections'; position?: number } {
  const found = ownKeysOf(op, made);
  // the summary line and the paragraphs are parts of the life story: a change of one is a change of it (named first)
  return { ...found, keys: [...new Set(found.keys.flatMap((k) => (k === 'field:summary' || k.startsWith('paragraph:') ? ['field:narrative', k] : [k])))] };
}

function ownKeysOf(op: ProfileOp, made: readonly string[]): ReturnType<typeof keysOf> {
  if (op.op === 'picture-add') return { keys: [lifeKeyOf(op)], appearsIn: 'life' };
  switch (op.op) {
    case 'fields':
      return { keys: fieldKeys(op.fields) };
    case 'name-add':
      return { keys: [made[0] ? `name:${made[0]}` : 'name:new'], appearsIn: 'names' };
    case 'life-add':
      return { keys: [made[0] ? `life:${made[0]}` : 'life:new'], appearsIn: 'life' };
    case 'paragraph-add':
      return { keys: ['paragraph:new'], appearsIn: 'paragraphs', ...(op.index !== undefined ? { position: op.index } : {}) };
    case 'connection-add':
      return { keys: [connectionKey(op.relation, otherOf(op) ?? made[0] ?? 'new')], appearsIn: 'connections' };
    case 'person-add':
      return { keys: [`person:${made[0] ?? 'new'}`] };
    default:
      return { keys: targetsOf(op) };
  }
}

/** Why the sender wants something removed (an emptied About's reason travels as the change's `note`); undefined for anything else. */
function removalReason({ op, note }: ProfileChange): string | undefined {
  if (op.op === 'name-remove' || op.op === 'life-remove' || op.op === 'paragraph-remove' || op.op === 'connection-remove') return op.reason || undefined;
  if (isLifeOp(op) && LIFE_REMOVALS.has(op.op) && 'reason' in op) return op.reason || undefined;
  return op.op === 'fields' && 'about' in op.fields && !op.fields.about ? note || undefined : undefined;
}

/** The person a change would make (a link to someone new, or someone on their own), or null. */
export function newPersonIn(op: ProfileOp): NewPersonProposal | null {
  if (op.op === 'person-add') return op.person;
  return op.op === 'connection-add' && 'newPerson' in op.other ? op.other.newPerson : null;
}

/** The words for how a change ended, for the sender and the page ("Kept by an administrator", "Not kept by an administrator"). */
function outcomeText(state: ProfileChangeItem['state'], role: unknown, note: string | null, sides = 2): string {
  const by = role === 'admin' ? 'an administrator' : role === 'subject' ? 'the person' : role === 'parent' ? 'a parent' : role === 'members' ? (sides > 2 ? 'everyone it concerns' : 'both people of the link') : role === 'self' ? 'the person themselves' : role === 'member' ? 'its sender' : 'an administrator';
  if (state === 'waiting') return 'Waiting';
  if (state === 'withdrawn') return 'Withdrawn by its sender';
  if (state === 'applied') return role === 'self' ? 'Changed by the person themselves' : role === 'member' ? 'Changed by a relative' : `Kept by ${by}`;
  return note ? `Not kept by ${by}: ${note}` : `Not kept by ${by}`;
}

/** How a suggestion of any kind stands. An administrator who turns down what their own assistant sent has declined it, not withdrawn it. */
export function stateOf(r: Row): ProfileChangeItem['state'] {
  if (r.status === 'pending') return 'waiting';
  if (r.status === 'approved') return 'applied';
  if (r.decided_role === 'sender') return 'withdrawn';
  // before the sender's role was kept: closed by its author, without a decider's role
  return r.decided_by === r.author_id && (r.kind === 'profile' ? !r.decided_role : r.note === WITHDRAWN_NOTE) ? 'withdrawn' : 'declined';
}

/** The approvers a page may name: not the parent of someone whose parents are hidden. */
const namedApprovers = (snap: Snapshot, approvers: readonly Approver[], side0: string): Approver[] => approvers.filter((a) => a.role !== 'parent' || !hides(snap.hidden, sideOf(a, side0), 'parents'));

const viaOf = (v: unknown): 'web' | 'mcp' => (v === 'mcp' ? 'mcp' : 'web');
/** What both views of a change say of how it was sent and decided. */
const sentOf = (r: Row, op: ProfileOp): Pick<ProfileChangeItem, 'setId' | 'via' | 'decidedVia' | 'removal'> => ({
  setId: typeof r.batch_id === 'string' ? r.batch_id : null,
  via: viaOf(r.via),
  ...(typeof r.decided_via === 'string' ? { decidedVia: viaOf(r.decided_via) } : {}),
  removal: isRemoval(op),
});

/** Every page a change touches: its own, the other person's of a link, and those a shared change names. */
export function pagesOf(r: Row): string[] {
  const people = isPlainObject(r.proposed) && Array.isArray(r.proposed.people) ? r.proposed.people : [];
  return [...new Set([r.person_id, r.other_person_id, ...people].filter((x): x is string => typeof x === 'string' && x !== ''))];
}

/** `viewer` without `admin` or `candidates`: a member, who is shown nothing that is hidden or was removed (core/hidden-changes.ts). */
export async function describeProfileChanges(q: Queryable, snap: Snapshot, given: readonly Row[], viewer?: string, opts: { candidates?: boolean; admin?: boolean } = {}): Promise<ProfileChangeItem[]> {
  const member = viewer !== undefined && opts.admin !== true && opts.candidates !== true;
  const rows = member ? await shownChanges(q, given) : given;
  let accounts: Set<string> | null = null;
  const out: ProfileChangeItem[] = [];
  const persons = new Map<string, string | null>();
  const who = whoReader(q, snap, opts.admin === true);
  for (const r of rows) {
    if (r.kind !== 'profile') continue;
    const proposed = isPlainObject(r.proposed) ? r.proposed : {};
    const change = (isPlainObject(proposed.change) ? proposed.change : null) as unknown as ProfileChange | null;
    if (!change || !isPlainObject(change.op)) continue;
    const personId = String(r.person_id ?? '');
    const approvers = approversOf(r.approvals);
    const named = member ? namedApprovers(snap, approvers, personId) : approvers;
    const author = String(r.author_id);
    if (!persons.has(author)) persons.set(author, (await q.query<{ person_id: string | null }>('SELECT person_id FROM fh.account WHERE id = $1', [author]))[0]?.person_id ?? null);
    const authorPerson = persons.get(author) ?? null;
    const authorName = (authorPerson && briefById(snap, authorPerson)?.name) || String(r.author_name ?? '');
    const state = stateOf(r);
    // a decided change shows what it changed then (kept with it); a waiting one, the page as it is now
    const kept = isPlainObject(proposed.applied) && isPlainObject((proposed.applied as Record<string, unknown>).shown) ? ((proposed.applied as Record<string, unknown>).shown as { before: unknown; after: unknown }) : null;
    const { before, after } = kept && r.status !== 'pending' ? kept : await beforeAfter(q, snap, personId, change.op);
    const made = isPlainObject(proposed.applied) && Array.isArray((proposed.applied as Record<string, unknown>).made) ? ((proposed.applied as Record<string, unknown>).made as string[]) : [];
    const where = keysOf(change.op as ProfileOp, made);
    // what a decider wrote is for the sender, whoever decides with them (administrators) and the one who wrote it
    const note = typeof r.note === 'string' && r.note && (viewer === undefined || opts.admin === true || viewer === author || viewer === r.decided_by) ? r.note : null;
    const decidedBy = r.status === 'pending' ? null : await who(r.decided_by as string | null, r.decided_role === 'admin' ? 'An administrator' : 'A member');
    const item: ProfileChangeItem = {
      key: where.keys[0] ?? '',
      keys: where.keys,
      ...(where.appearsIn ? { appearsIn: where.appearsIn } : {}),
      ...(where.position !== undefined ? { position: where.position } : {}),
      proposedBy: (await who(author)) as Who,
      agreedBy: await Promise.all(named.filter((a) => a.by).map(async (a) => ({ ...((await who(a.by)) as Who), role: a.role, side: briefById(snap, sideOf(a, personId)), at: a.at ?? null }))),
      // (nor is the parent who decided it named, where the parents are hidden)
      decidedBy: member && r.decided_role === 'parent' && !named.some((a) => a.by === r.decided_by) ? null : decidedBy,
      outcome: outcomeText(state, r.decided_role, note, new Set(approvers.map((a) => sideOf(a, personId))).size),
      when: iso((r.decided_at ?? r.created_at) as Date) ?? '',
      id: String(r.id),
      personId,
      person: personId ? briefById(snap, personId) : null,
      summary: String(r.summary),
      before,
      after,
      sources: Array.isArray(change.sources) ? change.sources : [],
      // read again from the change: a source already in the record by its title and number (earlier rows stored only its number)
      sourceLines: Array.isArray(change.sources) ? sourceProjection(change.sources, authorName, snap) : Array.isArray(r.sources) ? (r.sources as ProfileChangeItem['sourceLines']) : [],
      created: iso(r.created_at as Date) ?? '',
      by: { name: authorName, person: authorPerson ? briefById(snap, authorPerson) : null, mine: viewer !== undefined && viewer === author },
      state,
      // own-page changes that wait (rule 1, or a self-confirmed link) have no people to ask: an administrator answers
      needs: needsNow(approvers, personId),
      expected: named.map((a) => briefById(snap, a.personId)).filter((b): b is PersonBrief => b !== null),
      agreed: agreedOf(named, snap),
      critical: proposed.critical === true || (approvers.length === 0 && authorPerson === personId),
      unverified: proposed.unverified === true,
      deathReport: proposed.deathReport === true,
      ...(change.cited ? { cited: change.cited } : {}),
      ...(proposed.link === true ? { link: true as const } : {}),
      ...sentOf(r, change.op as ProfileOp),
    };
    if (change.op.op === 'fields' && 'narrative' in change.op.fields) {
      const text = (v: unknown) => (isPlainObject(v) && typeof v.narrative === 'string' ? v.narrative : '');
      item.lifeStory = lifeStoryReview(snap, text(before), text(after), change, state, opts.admin === true || opts.candidates === true || viewer === author);
    }
    // a new person: the administrator sees who in the record it may be, as for a picture tag
    const cop = change.op as ProfileOp;
    const proposedPerson = newPersonIn(cop);
    if (opts.candidates && r.status === 'pending' && proposedPerson) {
      accounts ??= await linkedPeople(q);
      item.candidates = candidatesFor(snap, proposedPerson, accounts).candidates;
    }
    if (opts.candidates && r.status === 'pending' && (cop.op === 'connection-add' || cop.op === 'connection-edit')) {
      const hiddenLink = await hiddenInTheWay(q, snap, personId, cop);
      if (hiddenLink.length) item.hiddenLink = hiddenLink;
    }
    const why = removalReason(change);
    if (why) item.reason = why;
    if (note) item.note = note;
    if (typeof r.decided_role === 'string') item.decidedRole = r.decided_role;
    if (r.decided_at) item.decidedAt = iso(r.decided_at as Date) ?? undefined;
    out.push(item);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// the service
// ---------------------------------------------------------------------------------------------

export interface ProfileEditService {
  /** `GET /api/people/{id}/profile`. Null: no such person. */
  get(user: SessionUser, personId: string): Promise<ProfileEdit | null>;
  /**
   * `POST /api/people/{id}/profile/changes`. Applied at once (`applied: true`, with the page as it
   * is now) or stored to wait for an administrator. Throws ProfileError (and SuggestionError from
   * the store: 429 too_many_pending).
   */
  submit(user: SessionUser, personId: string, body: unknown, opts?: SendOptions): Promise<Sent>;
  /**
   * Several changes to one page, sent and reviewed together: `{summary, changes, sources?}` (`ChangeSetInput`).
   * All are checked first: if any cannot be taken, nothing is written and ProfileError 400 `invalid_set`
   * carries `extra.errors: SetError[]`, one entry per fault. A change may leave out `was` (the page as it
   * stands is taken) and its sources (the set's are). A `fields` change of several facts is stored in
   * pieces, so `results` may hold an `index` more than once. Other refusals: 403 branch_closed (through an
   * assistant, outside research scope), 403 link_unconfirmed, 404 unknown_person, 429 too_many_sets.
   * `dryRun`: everything is checked and the answer says what would happen, but nothing is written: its ids are
   * empty, and the day's allowance is not touched. Through an assistant the uploads it names need not be there yet.
   */
  submitSet(user: SessionUser, personId: string, body: unknown, opts: SendOptions & { via: 'web' | 'mcp'; dryRun?: boolean }): Promise<SetResult>;
  /** Starts a set for rows added with `SuggestionService.create(…, {batchId})`. A set nothing is added to is never listed. */
  openSet(user: SessionUser, input: { targetKind: SetTargetKind; targetId?: string | null; targetName?: string; summary: string; via: 'web' | 'mcp' }): Promise<string>;
  /** `GET /api/me/approvals`: changes to the member's page (or their account-less children's) waiting for their answer. */
  approvals(user: SessionUser): Promise<{ waiting: ProfileChangeItem[]; agreed: ProfileChangeItem[]; count: number }>;
  /** How many changes wait for the member's answer (the navigation badge). */
  approvalsWaiting(user: SessionUser): Promise<number>;
  /** `POST /api/me/approvals/{id}`: the person (or a parent) agrees or turns it down (a reason, 3 to 300 characters). */
  answer(user: SessionUser, id: string, body: unknown): Promise<ProfileChangeItem>;
  /** Asks people about their name on a picture that is in the record by now (they have an account). Never throws. */
  askInPicture(user: SessionUser, who: readonly { mediaId: string; personId: string }[]): Promise<void>;
  /** Tells the people who may agree to something that it waits for them, and nothing of what it is. Never throws. */
  tellAsked(approvers: readonly Approver[], who: string, line: string): Promise<void>;
  /** The waiting changes this member is asked to answer, as rows (`approvals` describes them). */
  waitingFor(user: SessionUser): Promise<Row[]>;
  /** One message to the sender of each set some of whose changes were decided together. Never throws. */
  tellSets(decided: readonly DecidedRow[], decider: string, by: DecidedBy): Promise<void>;
  /** Tells an account about a change (skipped for an account that is not active). Never throws. */
  tell(sub: string, message: ProfileMessage): Promise<void>;
  /** `GET /api/people/{id}/profile/history`: the page's decided changes, newest first, as far as the caller may see them. Null: no such person. */
  history(user: SessionUser, personId: string, cursor?: string): Promise<{ changes: ProfileChangeItem[]; next: string | null } | null>;
  /** `GET /api/admin/profile-changes/pages`: the pages with changes waiting, for review page by page. */
  pagesWaiting(): Promise<PageWaiting[]>;
  /** `POST /api/me/approvals/decisions`: several answers at once (`decisions`, and `rest`: what else of a set waits for this member), each on its own. */
  answerMany(user: SessionUser, body: unknown): Promise<DecisionOutcome[]>;
  /**
   * `POST /api/people`: someone who is not on a page yet. With `link`, it is `connection-add` of a new person on
   * that person's page; without, the person alone. An administrator's is made at once; a member's waits, and
   * so does one sent through an assistant without `asAdmin`. `setId`: a set of `openSet` it is part of.
   */
  addPerson(user: SessionUser, body: unknown, opts?: SendOptions & { setId?: string }): Promise<Sent>;
}

/**
 * How a change is sent. `via: 'mcp'` (an assistant): nothing applies at once and a source is always needed,
 * whoever's page it is. With `asAdmin` as well, which only an account with `assistantAdmin` may say (403
 * forbidden otherwise), additions and changes apply at once as the administrator's own; a removal and a
 * picture wait for an administrator on the site all the same. `asAdmin` means nothing on the site itself.
 * `asMember`, which only a connection with the right to make changes may say (403 forbidden otherwise): the change is
 * taken as the member's own hand would make it on the site (core/hand.ts), and still needs its source.
 */
export interface SendOptions {
  via?: 'web' | 'mcp';
  asAdmin?: boolean;
  asMember?: boolean;
  /** When its new pictures have to have been read (`Date.now`): one that takes longer is refused as too large. */
  until?: number;
  /** A set: something else that goes in it, on the same sources, says that the person has died (core/deaths.ts `recordSaysDied`). */
  death?: boolean;
  /** Through an assistant, with `death`: the sources of what says so. A change that names one of them would tell of it too. */
  deathOn?: readonly SourceRef[];
  /** `addPerson`: everything is checked and the answer says what would happen; nothing is written. */
  dryRun?: boolean;
}

export interface Sent {
  applied: boolean;
  change: ChangeView;
  profile?: ProfileEdit;
  waiting?: ChangeView[];
  personId?: string;
  person?: PersonBrief | null;
  /** What an assistant should know of its sources (core/cited.ts). */
  warnings?: Warning[];
}

export type SetTargetKind = 'person' | 'new-person' | 'journey' | 'story';
export interface ChangeSetInput {
  summary: string;
  changes: { op: unknown; sources?: SourceRef[]; note?: string }[];
  sources?: SourceRef[];
}
/** What is wrong with one change of a refused set (`index`: its place in `changes`). More of the refusal may follow (`now`, `candidates`). */
export interface SetError {
  index: number;
  code: string;
  message: string;
  [more: string]: unknown;
}
export interface SetResult {
  set: { id: string; target: { kind: SetTargetKind; id: string | null; name: string | null }; summary: string };
  /** `summary`: the change in words; `takesOut`: it takes something out of the record, if only a part of an entry. */
  results: { index: number; outcome: 'applied' | 'waiting'; needs?: Needs; id: string; summary: string; takesOut: boolean }[];
  /** Through an assistant: what it should know of the sources of its changes (`index`: which change), so that it can correct itself. */
  warnings?: (Warning & { index: number })[];
}

/** What `tellSets` reads of a decided row. */
export interface DecidedRow {
  batchId: string;
  authorId: string;
  summary: string;
  kept: boolean;
  note?: string;
}

/** A page with changes waiting, for the administrators' review by page. */
export interface PageWaiting {
  person: PersonBrief | null;
  personId: string;
  waiting: number;
  /** Who sent them (each once). */
  from: Who[];
  /** When the oldest was sent. */
  oldest: string;
  deathReport: boolean;
  newPerson: boolean;
  /** How many wait for an administrator now (the rest wait for the people first). */
  forAdmin: number;
}

/** What became of one decision of a bulk request. */
export interface DecisionOutcome {
  id: string;
  outcome: 'applied' | 'declined' | 'waiting' | 'changed_since' | 'already_decided' | 'refused';
  /** The error's code and message, when it was not decided. */
  code?: string;
  message?: string;
  now?: unknown;
}

export const HISTORY_PAGE = 50;
export const MAX_BULK = 100;

export interface ProfileEditDeps {
  db: Db;
  tree: TreeService;
  /** The consent rule, for what is sent through an assistant. */
  research: ResearchService;
  suggestions: SuggestionService;
  docs: DocStore;
  kv: KV;
  now: () => number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
  /** Messages to the person asked to agree, and to the sender when it is decided (never failing the request). */
  notices?: NoticeService;
  /** What a member's own hand does (core/hand.ts). Left out: `at-once`. */
  memberChanges?: MemberChanges;
  /** Asks the people in a new picture who have an account, where the picture itself need not wait for them (core/tags.ts). */
  tags?: Pick<TagService, 'change'>;
  /** For a picture added from a page: the files, and the function that re-encodes them. */
  blobs?: BlobStore;
  images?: ImageProcessor;
  /** Looks at the addresses an assistant cites. */
  checks?: SourceChecks;
}

/** Rows in the order they were sent: a set's together, by their place in it. */
export function inSentOrder<T extends Row>(rows: readonly T[]): T[] {
  const at = (r: Row) => Date.parse(iso(r.created_at as Date) ?? '') || 0;
  const starts = new Map<unknown, number>();
  for (const r of rows) if (r.batch_id) starts.set(r.batch_id, Math.min(starts.get(r.batch_id) ?? Infinity, at(r)));
  const key = (r: Row) => (r.batch_id ? (starts.get(r.batch_id) as number) : at(r));
  return [...rows].sort((a, b) => key(a) - key(b) || String(a.batch_id ?? '').localeCompare(String(b.batch_id ?? '')) || Number(a.batch_seq ?? 0) - Number(b.batch_seq ?? 0) || String(a.id).localeCompare(String(b.id)));
}

/** What is decided, by id and as it was asked. */
export interface DecisionEntry {
  id: string;
  raw: Record<string, unknown>;
}

/**
 * Decides each entry on its own, in the order the changes were sent (so that a set applies as it was made),
 * and answers in the order they were asked. A refusal is that entry's outcome; anything else is thrown.
 */
export async function decideInOrder(db: Db, entries: readonly DecisionEntry[], decide: (entry: DecisionEntry, row: Row | undefined) => Promise<DecisionOutcome>): Promise<DecisionOutcome[]> {
  if (entries.length > MAX_BULK) return refuse(400, 'invalid_decision', `Decide at most ${MAX_BULK} changes in one go.`);
  const ids = [...new Set(entries.map((e) => e.id).filter(isId))];
  const rows = ids.length ? inSentOrder(await selectIn<Row>(db, 'SELECT id, kind, summary, batch_id, batch_seq, created_at, author_id, hidden_at FROM fh.suggestion', 'id', ids)) : [];
  const place = new Map(rows.map((r, i) => [String(r.id), i]));
  const turn = entries.map((e, at) => ({ e, at })).sort((a, b) => (place.get(a.e.id) ?? Infinity) - (place.get(b.e.id) ?? Infinity) || a.at - b.at);
  const out: DecisionOutcome[] = [];
  for (const { e, at } of turn) {
    try {
      out[at] = await decide(e, rows[place.get(e.id) ?? -1]);
    } catch (err) {
      out[at] = outcomeOfError(e.id, err);
    }
  }
  return out;
}

/** A mark of exactly these pieces of a set, whatever has been decided of them since. One more, or one fewer, and it is another. */
export const readingOf = (ids: readonly string[]): string => `read-${createHash('sha256').update([...ids].sort().join(' ')).digest('hex').slice(0, 20)}`;
/** The rest of a set is decided by whoever has read it as it is: `ids`, its pieces now (null: it is changing at this moment). */
export function checkReading(reading: unknown, ids: readonly string[] | null): void {
  if (typeof reading !== 'string' || !reading) refuse(400, 'reading_required', 'The rest of a set is decided by whoever has read it: send the `reading` that came with the set.');
  if (!ids || reading !== readingOf(ids)) refuse(409, 'set_changed', 'The set has changed since it was read: a piece was added to it, or taken away. Read it again before deciding the rest.');
}

/** Reads `{decisions?: [{id, decision, …}], rest?: {setId, decision, note?}}` (at least one of the two, at most `MAX_BULK` decisions). */
export function readDecisions(body: unknown): { list: DecisionEntry[]; rest: { setId: string; reading: unknown; raw: Record<string, unknown> } | null } {
  const bad = (): never => refuse(400, 'invalid_decision', `Send {decisions: [{id, decision, note?, acceptCurrent?}], rest?: {setId, reading, decision, note?}}, 1 to ${MAX_BULK} decisions.`);
  if (!isPlainObject(body)) return bad();
  const given = body.decisions === undefined && body.rest !== undefined ? [] : body.decisions;
  if (!Array.isArray(given) || given.length > MAX_BULK || (!given.length && body.rest === undefined)) return bad();
  let rest: { setId: string; reading: unknown; raw: Record<string, unknown> } | null = null;
  if (body.rest !== undefined && body.rest !== null) {
    if (!isPlainObject(body.rest) || !isId(body.rest.setId)) return refuse(400, 'invalid_decision', 'rest is {setId, reading, decision, note?}: what else of that set is waiting.');
    const { setId, reading, decision, note } = body.rest;
    rest = { setId, reading, raw: { decision, ...(note !== undefined ? { note } : {}) } };
  }
  return { list: given.map((d) => (isPlainObject(d) ? { id: typeof d.id === 'string' ? d.id : '', raw: d } : { id: '', raw: {} })), rest };
}

/**
 * How a change is being sent, settled (`acting`). `inSet`: the set's own limits, checks and answer stand in for
 * a single change's. `toCome`: an assistant's set is only looked at, and its new pictures have not been fetched:
 * the ids it names them by are no uploads yet. `until`: see SendOptions.
 */
interface Sending {
  via: 'web' | 'mcp';
  /** It is made by the member's own hand, or by an assistant they let make changes as if it were (core/hand.ts). */
  hand: boolean;
  inSet: boolean;
  toCome?: boolean;
  until?: number;
  /** What is sent with it, or in the set whose sources it rests on, says that the person, whom the record has living, has died: it is not theirs to see (rule 7). */
  death?: boolean;
  /** Through an assistant: the page's facts with their sources, read once for all that is sent. */
  page?: () => Promise<readonly FactView[]>;
}
/** What storing a prepared change is given. */
interface Commit {
  batchId?: string;
  /** Gathers who is asked and for what, instead of writing to them. */
  asked?: Map<string, string[]>;
  /** Store it to wait even if it could apply. */
  hold?: boolean;
  /** The record as it is by now, when changes of the same set have moved it since this one was checked. */
  snap?: Snapshot;
}
/** The new pictures of a change's life story: `final` puts them in it once they are stored; `used` when a stored change holds them. */
interface Pictured {
  final: (c: ProfileChange) => ProfileChange;
  used: () => void;
  /** Who else is said to be in them. */
  people?: readonly string[];
}
/** A change that has been looked at and can be taken: nothing is written until `commit`. */
interface Prepared {
  /** What has to be done before anything is written, and may still fail (a picture is read). */
  ready?: () => Promise<void>;
  /** Takes back what `ready` stored, when the change is then not kept. */
  undo?: () => Promise<void>;
  /** What `commit` would do with it, in the parts it would be stored in. */
  would: { op: ProfileOp; outcome: 'applied' | 'waiting'; needs?: Needs }[];
  /** It takes something out of the record. */
  takes?: boolean;
  /** Through an assistant: what it rests on. The very objects that `commit` stores, so that what is seen at their addresses goes with them. */
  cites?: Pick<ProfileChange, 'sources' | 'cited'>;
  commit: (c: Commit) => Promise<Sent>;
}

/** What the page showed, of these fields alone: a part of a change says nothing of what the other parts are about. */
const wasFor = (fields: Record<string, unknown>, was: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, k in PART_FIELDS && isPlainObject(v) && isPlainObject(was[k]) ? Object.fromEntries(Object.entries(was[k]).filter(([part]) => part in v)) : was[k]]));

/**
 * A `fields` change of several facts as one change each, so that a reviewer can keep one and not another:
 * the name and its parts stay together (with the name at birth, which says how they are read), the dates and
 * places of birth, death and burial are apart, and what the page says already is left out. Any other change
 * is one piece. When all of it is what the page says, and it brings a source, it is a source for that. Empty: nothing would change.
 */
export function splitPieces(change: ProfileChange, current: CurrentFields): ProfileChange[] {
  const { op } = change;
  if (op.op !== 'fields') return [change];
  const sent = op.fields as Record<string, unknown>;
  const out: ProfileChange[] = [];
  const piece = (fields: Record<string, unknown>) => out.push({ ...change, op: { op: 'fields', fields: fields as ProfileFields, was: wasFor(fields, op.was) } });
  const keys = Object.keys(sent);
  const named = keys.some(isNameKey);
  const naming = keys.filter((k) => (named && isNameKey(k)) || isBirthNameKey(k));
  const differs = (k: string) => !alike(k, fieldNow(current, k), k === 'living' ? sent[k] === true : sent[k]);
  if (naming.some(differs)) piece(Object.fromEntries(naming.map((k) => [k, sent[k]])));
  for (const k of keys) {
    if (naming.includes(k)) continue;
    if (!(k in PART_FIELDS)) {
      if (differs(k)) piece({ [k]: sent[k] });
      continue;
    }
    const value = sent[k] as Record<string, unknown>;
    for (const part of PART_FIELDS[k as 'born']) {
      if (!(part in value) || same((current[k as 'born'] as Record<string, unknown>)[part], value[part])) continue;
      piece({ [k]: { [part]: value[part], ...(part === 'p' && value.cc ? { cc: value.cc, ...(value.rg ? { rg: value.rg } : {}) } : {}) } });
    }
  }
  // nothing differs, and it brings a source: that is what it is sent for
  if (!out.length && sourcedAsItIs({ ...change, op: { ...op, was: Object.fromEntries(keys.map((k) => [k, fieldNow(current, k)])) } })) {
    if (naming.length) piece(Object.fromEntries(naming.map((k) => [k, sent[k]])));
    for (const k of keys) if (!naming.includes(k)) piece({ [k]: sent[k] });
  }
  return out;
}

/** A change as it is served: who else it is about are the people the site shows (someone may have been hidden since it was sent). */
const shownOp = (op: ProfileOp, snap?: Snapshot): ProfileOp => (isLifeOp(op) && op.others ? { ...op, others: op.others.filter((id) => snap?.index.pos.has(id)) } : op);

/** The pieces of the page a change settles, finer than `targetsOf`: no two changes of one set may settle the same one. */
function settles(op: ProfileOp): string[] {
  if (op.op !== 'fields') return targetsOf(op).filter((t) => !t.endsWith(':new'));
  return [...new Set(Object.entries(op.fields).flatMap(([k, v]) => (k in PART_FIELDS ? Object.keys(v as object).filter((x) => x === 'd' || x === 'p' || x === 'u').map((x) => `field:${k}.${x}`) : isNameKey(k) ? ['field:name'] : [`field:${k}`])))];
}

/** A refusal (of ours, or of the store's) as an entry of a refused set's list; anything else is thrown on. */
function setError(index: number, e: unknown): SetError {
  const err = e as { status?: unknown; code?: unknown; message?: string; extra?: Record<string, unknown> };
  if (typeof err?.status !== 'number' || typeof err.code !== 'string') throw e;
  return { ...(err.extra ?? {}), index, code: err.code, message: err.message ?? '' };
}

/** What is kept with a picture that waits for the people whose pages it would show on: an administrator's in the end only where one of them cannot be asked. */
export const pictureMeta = (asked: readonly Approver[], holders: readonly string[]): Record<string, unknown> => ({ picture: true, critical: !holders.every((id) => asked.some((a) => sideOf(a, '') === id)) });
const deadHolder = (name: string | undefined): string => `This says that ${name ?? 'someone'} has died, and ${name ?? 'they'} has an account here. Ask an administrator to record it.`;

/**
 * What a member's hand is not to do on a page, whatever the page allows: on somebody else's, write About; anywhere,
 * report the death of somebody with an account; and, while nobody has confirmed who they are, change who they are
 * related to. Throws ProfileError.
 */
export async function refuseByHand(q: Queryable, user: SessionUser, personId: string, change: ProfileChange): Promise<void> {
  const { op } = change;
  if (!isConfirmed(user) && (user.personId !== personId || op.op.startsWith('connection-') || op.op === 'person-add')) refuse(403, 'link_unconfirmed', OWN_PAGE_ONLY);
  if (user.personId !== personId && op.op === 'fields' && 'about' in op.fields) refuse(400, 'invalid_change', 'About is only ever written by the person themselves.');
  const dead = await holderSaidDead(q, personId, op, user.personId);
  if (dead) refuse(403, 'ask_administrator', deadHolder((await q.query<Row>('SELECT display_name FROM fh.person WHERE id = $1 AND hidden_at IS NULL', [dead]))[0]?.display_name as string | undefined));
}

/** A name on a picture that waits for the person named, as the inbox shows a change: the picture, new to their page. */
async function describeTags(q: Queryable, snap: Snapshot, rows: readonly Row[], viewer: string): Promise<ProfileChangeItem[]> {
  const who = whoReader(q, snap, false);
  const out: ProfileChangeItem[] = [];
  for (const r of rows) {
    const tag = r.kind === 'tag' && isPlainObject(r.proposed) && isPlainObject(r.proposed.tag) ? (r.proposed.tag as { mediaId?: unknown }) : null;
    if (!tag || typeof tag.mediaId !== 'string') continue;
    const personId = String(r.person_id ?? '');
    const author = String(r.author_id);
    const by = (await who(author)) as Who;
    const state = stateOf(r);
    const key = `picture:${tag.mediaId}`;
    const media = (await q.query<Row>('SELECT caption, taken_date, place_text FROM fh.media WHERE id = $1', [tag.mediaId]))[0];
    const { after } = await lifeBeforeAfter(q, snap, personId, { op: 'picture-add', uploadId: '', mediaId: tag.mediaId });
    const note = typeof r.note === 'string' && r.note ? r.note : null;
    out.push({
      key, keys: [key], proposedBy: by, agreedBy: [], decidedBy: r.status === 'pending' ? null : await who(r.decided_by as string | null, 'A member'), outcome: outcomeText(state, r.decided_role, note), when: iso((r.decided_at ?? r.created_at) as Date) ?? '',
      id: String(r.id), personId, person: briefById(snap, personId), summary: String(r.summary), before: null,
      after: { ...(after as object), caption: media?.caption ?? null, date: media?.taken_date ?? null, place: media?.place_text ?? null, tag: true },
      sources: [], sourceLines: [], created: iso(r.created_at as Date) ?? '', by: { name: by.name, person: by.person, mine: author === viewer }, state, needs: 'subject', expected: [], agreed: [],
      critical: false, unverified: false, deathReport: false, setId: null, via: viaOf(r.via), removal: false, ...(note ? { note } : {}),
      ...(typeof r.decided_role === 'string' ? { decidedRole: r.decided_role } : {}),
    });
  }
  return out;
}

/** An id as it stands in the JSON text of `proposed.people` (the other pages a shared change is about). */
const onPage = (personId: string): string => `%"${personId.replace(/[\\%_]/g, '\\$&')}"%`;

export function createProfileEditService(deps: ProfileEditDeps): ProfileEditService {
  const { db, tree, now } = deps;

  /** Who acts: on the site the caller as they are; through an assistant a member, or with `asAdmin` the administrator they are. */
  /** The image function, for as long as this sending may wait for it. */
  const imagesFor = (how: Sending): ImageProcessor | undefined => (deps.images && how.until !== undefined ? inTime(deps.images, how.until) : deps.images);
  const atOnce = deps.memberChanges !== 'approve-first';
  const byHand = (user: SessionUser, opts?: SendOptions): boolean => atOnce && (opts?.via === 'mcp' ? opts.asMember === true : user.assistant === undefined || user.assistantChanges === true);
  function acting(user: SessionUser, opts: SendOptions | undefined): SessionUser {
    if (opts?.asMember && user.assistantChanges !== true) return refuse(403, 'forbidden', 'Only an assistant whose family member lets it make changes may do that.');
    if (opts?.asAdmin && user.assistantAdmin !== true) return refuse(403, 'forbidden', 'Only an assistant that an administrator has let act as one may do that.');
    const isAdmin = opts?.via === 'mcp' ? opts.asAdmin === true : user.isAdmin;
    return isAdmin === user.isAdmin ? user : { ...user, isAdmin };
  }

  /** Research by an assistant stays where the family has allowed it (docs/spec.md, "Research scope and consent"); one's own page needs nobody's consent. */
  async function refuseOutOfScope(user: SessionUser, personId: string): Promise<void> {
    if (personId === user.personId) return;
    const scope = await deps.research.scope(personId, { fresh: true });
    if (!scope || !scope.open) refuse(403, 'branch_closed', BRANCH_CLOSED_MESSAGE);
  }

  /**
   * The same for everyone else of the tree a change names: a link, a journey or a picture is about them as much as
   * about the person whose page it is made from, and joining them to an open page would open them too. (Someone the
   * change adds is nobody's branch yet. A traveller sent back as the journey has them is not what it is about.)
   */
  async function refuseNamedOutOfScope(user: SessionUser, personId: string, op: ProfileOp, snap: Snapshot): Promise<void> {
    let named: unknown[] = [];
    if (op.op === 'connection-add') named = [otherOf(op), op.coParentId, ...(op.sharedParentIds ?? [])];
    else if (op.op === 'connection-edit' || op.op === 'connection-remove') named = [op.otherId];
    else if (op.op === 'picture-add') named = op.people ?? [];
    else if (op.op === 'journey-edit' && Array.isArray(op.journey.people)) {
      const now = (await lifeValueNow(db, snap, personId, { op: op.op, id: op.id }))?.people;
      const there = new Map((Array.isArray(now) ? (now as Record<string, unknown>[]) : []).map((p) => [p.id, p]));
      named = (op.journey.people as Record<string, unknown>[]).filter((p) => { const was = there.get(p.id); return !was || Object.keys(p).some((k) => !same(p[k], was[k])); }).map((p) => p.id);
    }
    let fresh = true;
    for (const id of new Set(named)) {
      if (!isId(id) || id === personId || id === user.personId || !snap.index.pos.has(id)) continue;
      const scope = await deps.research.scope(id, { fresh });
      fresh = false;
      if (!scope?.open) refuse(403, 'branch_closed', `${briefById(snap, id)?.name ?? id}: ${BRANCH_CLOSED_MESSAGE}`);
    }
  }

  /**
   * What an assistant's change rests on (core/cited.ts), held to the owner's rule before anything else is looked at:
   * whatever it states has a source of its own, a member's word is not given for what was before their time, and what
   * takes the place of something the record has on a source says why. Whether it waits or applies makes no difference.
   */
  async function cite(user: SessionUser, personId: string, change: ProfileChange, snap: Snapshot, nowMs: number, how: Sending): Promise<ProfileChange> {
    const { op } = change;
    const { cited: _cited, ...sent } = change;
    if (!statesSomething(op)) return sent;
    if (!sent.sources.length) return refuse(400, 'source_required', neededWords(op));
    const told = sent.sources.filter((r) => r.kind === 'self');
    for (const r of told) r.told = new Date(nowMs).toISOString().slice(0, 10);
    if (told.some((r) => !r.tradition)) {
      const other = op.op === 'connection-add' || op.op === 'connection-edit' || op.op === 'connection-remove' ? otherOf(op) : null;
      const before = beforeTheirTime(snap, user.personId, [personId, ...(other ? [other] : [])], [newPersonIn(op)].flatMap((p) => (p ? [p] : [])));
      if (before) return refuse(400, 'told_before_their_time', beforeWords(before));
    }
    const ceiling = await ceilingOf(db, sent.sources);
    const uncited = op.op === 'fields' && op.fields.narrative ? uncitedIn(documentDiff(typeof op.was.narrative === 'string' ? op.was.narrative : '', op.fields.narrative).blocks) : null;
    if (uncited?.added && uncited.bare.length === uncited.added) return refuse(400, 'mark_required', MARK_NEEDED);
    const edits = op.op === 'fields' || /-(?:edit|remove|leave)$/.test(op.op);
    const replaces = edits && personId ? replacesOf(op, keysOf(op).keys, await (how.page ?? (async () => (await get(user, personId, how.hand))?.facts ?? []))()) : [];
    if (replaces.length && !sent.note && !('reason' in op && op.reason)) return refuse(400, 'why_needed', `${replaces.map((r) => replacedWords(snap, r)).join('; ')}. ${WHY_BETTER}`);
    const cited: Cited = { ...(ceiling ? { ceiling } : {}), ...(replaces.length ? { replaces } : {}), ...(uncited?.bare.length ? { uncited: uncited.bare.slice(0, 10) } : {}) };
    return { ...sent, op: gradeHeld(op, ceiling), ...(Object.keys(cited).length ? { cited } : {}) };
  }

  /** Looks at the addresses of what is about to be stored; what is seen is kept with each source. */
  const lookAtSources = async (user: SessionUser, snap: Snapshot, prepared: readonly Pick<Prepared, 'cites'>[]): Promise<void> => {
    const sources = prepared.flatMap((p) => p.cites?.sources ?? []);
    if (sources.length) await deps.checks?.look(user, snap, sources as Checkable[]);
  };
  const titled = (snap: Snapshot, r: SourceRef): SourceHow & { title?: string } => ({ ...shownHow(r), ...('title' in r ? { title: r.title } : r.kind === 'existing' ? { title: snap.sourceByN.get(r.n)?.title ?? '' } : {}) });
  const warned = (snap: Snapshot, p: Pick<Prepared, 'cites'>): Warning[] => (p.cites ? warningsOf(snap, p.cites.sources.map((r) => titled(snap, r)), p.cites.cited) : []);

  /** Who may change this page, and what happens when they do. */
  function authority(user: SessionUser, personId: string, hand: boolean, approval?: WhoApproves | null): ProfileEdit['can'] & { role?: 'self' | 'admin' | 'member' | 'other'; parent?: boolean } {
    const mine = user.personId === personId;
    // an administrator's change applies at once, to anyone (the record editor's rule); through an assistant only when it says it acts as one (`acting`)
    if (user.isAdmin) return { edit: true, outcome: 'at-once', role: mine ? 'self' : 'admin' };
    // by hand: any page, or until an administrator has confirmed who they are, their own
    if (hand && (mine || user.linkStatus === 'confirmed')) return { edit: true, outcome: 'at-once', role: mine ? 'self' : 'member' };
    if (!mine) {
      // someone else's page: a member whose link an administrator confirmed proposes; the person (or a parent of an
      // account-less child, or an administrator) agrees. A parent proposing for their own account-less child agrees as they send.
      if (user.linkStatus !== 'confirmed') return { edit: false, why: 'link_unconfirmed', outcome: 'admin' };
      const parent = !!approval?.approvers.some((a) => a.role === 'parent' && a.personId === user.personId);
      return { edit: true, outcome: parent ? 'at-once' : 'admin', role: 'other', parent };
    }
    // a link the member chose themselves is not enough to rewrite a page at once: an administrator looks first
    if (user.linkStatus !== 'confirmed') return { edit: true, why: 'link_unconfirmed', outcome: 'admin', role: 'self' };
    return { edit: true, outcome: 'at-once', role: 'self' };
  }

  async function changeViews(user: SessionUser, personId: string, snap: Snapshot): Promise<ChangeView[]> {
    // a waiting change is seen by its sender, by administrators, and by the person it is about (or the parent who answers for them)
    const all = user.isAdmin || (await pagesInMyCare(user)).includes(personId);
    const rows = await db.query<Row>(
      "SELECT id, kind, summary, proposed, sources, created_at, author_id, author_name, status, note, decided_role, decided_at, decided_by, approvals, person_id, other_person_id, batch_id, via, decided_via FROM fh.suggestion WHERE kind = 'profile' AND (person_id = $1 OR (proposed ->> 'people') LIKE $4) AND status = 'pending' AND hidden_at IS NULL AND (author_id = $2 OR $3) ORDER BY created_at, id LIMIT 200",
      [personId, user.sub, all, onPage(personId)],
    );
    // a report that someone has died is never shown to the person (nor to a parent answering for them): its sender and administrators only
    return (user.isAdmin ? rows : await notReports(user, await shownChanges(db, rows))).map((r) => viewOf(r, user, snap));
  }

  function viewOf(r: Row, user: SessionUser, snap?: Snapshot): ChangeView {
    const proposed = isPlainObject(r.proposed) ? r.proposed : {};
    const change = (isPlainObject(proposed.change) ? proposed.change : { op: { op: 'fields', fields: {}, was: {} }, sources: [] }) as unknown as ProfileChange;
    const state = stateOf({ ...r, kind: 'profile' });
    const view: ChangeView = { id: String(r.id), summary: String(r.summary), op: shownOp(change.op, snap), sources: change.sources ?? [], created: iso(r.created_at as Date) ?? '', by: { name: String(r.author_name ?? ''), mine: r.author_id === user.sub }, state, waitingOn: [], canWithdraw: state === 'waiting' && r.author_id === user.sub, ...sentOf(r, change.op), ...(change.pictures?.length ? { pictures: change.pictures } : {}) };
    const approvers = approversOf(r.approvals);
    if (state === 'waiting') {
      view.needs = needsNow(approvers, String(r.person_id ?? ''));
      const open = unsettledSides(approvers, String(r.person_id ?? ''));
      if (snap) view.waitingOn = view.needs === 'admin' ? [] : [...new Set(namedApprovers(snap, approvers, String(r.person_id ?? '')).filter((a) => !a.by && open.includes(sideOf(a, String(r.person_id ?? '')))).map((a) => a.personId))].map((p) => briefById(snap, p)).filter((b): b is PersonBrief => b !== null);
    }
    if (approvers.some((a) => a.by)) view.agreed = true;
    if (typeof r.note === 'string' && r.note && (user.isAdmin || r.author_id === user.sub)) view.note = r.note;
    if (typeof r.decided_role === 'string') view.decidedRole = r.decided_role;
    if (r.decided_at) view.decidedAt = iso(r.decided_at as Date) ?? undefined;
    return view;
  }

  async function get(user: SessionUser, personId: string, hand: boolean): Promise<ProfileEdit | null> {
    if (!isId(personId)) return null;
    const snap = await tree.get();
    const brief = briefById(snap, personId);
    const current = await currentFields(db, personId);
    if (!brief || !current) return null;
    const mine = user.personId === personId;
    const mineOrAdmin = mine || user.isAdmin;
    const approval = mineOrAdmin || hand ? null : await whoApproves(db, snap, personId);
    const can = authority(user, personId, hand, approval);
    const editable = can.edit;
    // what somebody whose place nobody has confirmed changes of their own page is what is theirs alone
    const withOthers = editable && (!hand || isConfirmed(user));
    // by hand, a picture that would show on the page of somebody with an account is the one thing to be agreed to
    const holder = hand && !mineOrAdmin && (await holdersAmong(db, user, [personId])).length > 0;
    const picturing: Outcome = !holder ? 'at-once' : (await askedAbout(db, snap, [personId])).length ? 'subject' : 'admin';
    const hidden = await hiddenFieldsOf(db, personId);
    const fieldCites = (await db.query<{ field: string; source_id: string }>('SELECT c.field, c.source_id FROM fh.citation c JOIN fh.source s ON s.id = c.source_id WHERE c.person_id = $1 AND c.field IS NOT NULL AND s.hidden_at IS NULL ORDER BY c.position', [personId])).filter((c) => citationShown(hidden, c.field));
    const citesOf = (field: string) => [...new Set(fieldCites.filter((c) => c.field === field).map((c) => Number(c.source_id.slice(1))))];
    const marked = (...keys: string[]) => {
      const at = keys.map((k) => current.marks[k]?.at).filter((x): x is string => typeof x === 'string').sort();
      return at.length ? { setOnSite: at[at.length - 1] } : {};
    };
    const pending = await changeViews(user, personId, snap);
    // the waiting changes about each fact, by the key the change targets
    const waitingOn = new Map<string, string[]>();
    for (const c of pending) {
      const story = keysOf(c.op).keys.includes('field:narrative') ? ['field:narrative'] : [];
      for (const t of new Set([...targetsOf(c.op), ...story])) waitingOn.set(t, [...(waitingOn.get(t) ?? []), c.id]);
    }
    const kindOf = (n: number) => snap.sourceByN.get(n)?.kind;
    /**
     * What saving a change to a fact does, for this caller: an administrator's applies at once; a self-confirmed
     * member's waits for an administrator; on one's own page (and a parent's on their account-less child's) rule 1
     * decides; on anyone else's page the person, a parent, or an administrator answers first (`alsoAdmin`: then an
     * administrator too, for a critical fact that has a value). A report that someone living has died: administrators only.
     */
    const outcomeOf = (critical: boolean, report = false): { onChange: Outcome; alsoAdmin?: true } => {
      if (!can.edit) return { onChange: 'admin' };
      if (user.isAdmin || hand) return { onChange: 'at-once' };
      if (report || can.outcome === 'admin' && can.role !== 'other') return { onChange: 'admin' };
      if (mine || can.parent) return { onChange: critical ? 'admin' : 'at-once' };
      const needs = approval?.needs ?? 'admin';
      return needs === 'admin' ? { onChange: 'admin' } : { onChange: needs, ...(critical ? { alsoAdmin: true as const } : {}) };
    };
    const fieldOutcome = (key: string, report = false) => outcomeOf(changeNeedsAdmin({ field: key, hasValue: hasValue(current, key) }), report);
    const lineOutcome = (research: boolean, sources: number[]) => outcomeOf(changeNeedsAdmin({ research, documented: documented(sources, kindOf) }));
    const originOf = (...marks: string[]): FactOrigin => (marks.some((m) => current.marks[m]) ? 'site' : 'research');
    const field = <T>(key: string, value: T, sources: number[], hiddenAs: string | null, marks: string[], o: { removable?: boolean; editable?: boolean; outcome?: { onChange: Outcome; alsoAdmin?: true }; origin?: FactOrigin } = {}): Field<T> => {
      const base = { key: `field:${key}`, waiting: waitingOn.get(`field:${key}`) ?? [] };
      if (hiddenAs && hidden.has(hiddenAs)) return { ...base, value: null as T, sources: [], hidden: true, editable: false, removable: false, onChange: 'admin', origin: 'research' };
      const ok = o.editable ?? editable;
      const has = value !== null && value !== undefined && value !== '' && !(isPlainObject(value) && !Object.keys(value).length) && value !== false;
      return { ...base, value, sources, ...marked(...marks), editable: ok, removable: ok && (o.removable ?? true) && has, ...(o.outcome ?? fieldOutcome(key)), origin: o.origin ?? originOf(...marks) };
    };
    const partsOf = (key: 'born' | 'died' | 'buried', report: boolean) => {
      const parts = Object.fromEntries(PART_FIELDS[key].map((x) => [x, fieldOutcome(`${key}.${x}`, report).onChange])) as Record<string, Outcome>;
      const all = PART_FIELDS[key].map((x) => fieldOutcome(`${key}.${x}`, report));
      const worst = all.find((x) => x.onChange !== 'at-once') ?? all[0];
      return { parts, outcome: { onChange: worst.onChange, ...(all.some((x) => x.alsoAdmin) ? { alsoAdmin: true as const } : {}) } };
    };
    // marking someone living as dead is a report for administrators only (for anyone but an administrator)
    const lives = !user.isAdmin && (current.living || (await isLiving(db, personId)));
    const reportsDeath = lives && !hand;
    // (by hand it is a change like any other, except of somebody with an account: that is an administrator's to record)
    const deathKept = lives && hand && (mine || holder);
    const names = hidden.has('aka') ? [] : onceEach(await db.query<Row>('SELECT id, kind, full_text, from_year, source_id, other_source_ids, origin FROM fh.person_name WHERE person_id = $1 ORDER BY position, id', [personId])).map((n) => {
      const sourcesN = [n.source_id, ...(Array.isArray(n.other_source_ids) ? n.other_source_ids : [])].filter((x): x is string => typeof x === 'string').map((x) => Number(x.slice(1)));
      const research = n.origin === 'record' || n.origin === 'import';
      // the record's own names are removed with an administrator's check; those of the research's structured files and titles are not offered
      const ok = editable && n.origin !== 'import' && n.kind !== 'title';
      return { id: String(n.id), key: `name:${String(n.id)}`, kind: String(n.kind), full: String(n.full_text), fromYear: n.from_year === null ? null : Number(n.from_year), sources: sourcesN, origin: String(n.origin), factOrigin: (research ? 'research' : 'site') as FactOrigin, editable: ok, removable: ok, waiting: waitingOn.get(`name:${String(n.id)}`) ?? [], ...lineOutcome(research, sourcesN) };
    });
    const pictures = hidden.has('media')
      ? []
      : (await db.query<Row>("SELECT m.id, m.caption, m.avatar_s3_key, mp.is_profile_picture FROM fh.media_person mp JOIN fh.media m ON m.id = mp.media_id WHERE mp.person_id = $1 AND (mp.position >= 0 OR mp.is_profile_picture) AND m.hidden_at IS NULL AND m.review = 'approved' ORDER BY mp.person_position, m.id", [personId])).map((m) => ({
          mediaId: String(m.id),
          caption: typeof m.caption === 'string' ? m.caption : '',
          photo: typeof m.avatar_s3_key === 'string' && !(hidden.has('photo') && m.is_profile_picture === true) ? mediaFileOf(m.avatar_s3_key) : null,
          chosen: m.is_profile_picture === true && !hidden.has('photo'),
          canBePortrait: typeof m.avatar_s3_key === 'string',
          // an address the page can show as it is (photo stays as Person.photo writes it)
          url: typeof m.avatar_s3_key === 'string' && !(hidden.has('photo') && m.is_profile_picture === true) ? `/api/media/file/${m.avatar_s3_key.slice(m.avatar_s3_key.lastIndexOf('/') + 1)}` : null,
        }));
    const light = snap.index.light[snap.index.pos.get(personId) as number];
    const shownLife = (await lifeRows(db, personId, { sub: user.sub, isAdmin: user.isAdmin })).map((l) => {
      const ok = l.item.editable && editable;
      return { ...l.item, key: `life:${l.item.id}`, factOrigin: (l.item.origin === 'self' ? 'own' : l.item.origin) as FactOrigin, editable: ok, removable: ok, waiting: waitingOn.get(`life:${l.item.id}`) ?? [], ...lineOutcome(l.item.origin === 'research', l.item.sources) };
    });
    const paragraphs: ParagraphView[] = hidden.has('bio')
      ? []
      : current.bio.map((text, index) => ({ key: `paragraph:${index}`, index, text, sources: citesOf('bio'), editable, removable: editable, origin: originOf('narrative', 'bio'), waiting: waitingOn.get(`paragraph:${index}`) ?? [], ...outcomeOf(true) }));
    const numbers = new Set<number>([...fieldCites.map((c) => Number(c.source_id.slice(1))), ...names.flatMap((n) => n.sources), ...shownLife.flatMap((i) => i.sources)]);
    const sources: ProfileEdit['sources'] = {};
    for (const n of numbers) {
      const s = snap.sourceByN.get(n);
      if (s) sources[String(n)] = { n, title: s.title, ...(s.kind ? { kind: s.kind } : {}), ...(s.url ? { url: s.url } : {}), ...(s.checked ? { checked: s.checked } : {}) };
    }
    const aboutBy = current.aboutBy ? ((await db.query<{ person_id: string | null }>('SELECT person_id FROM fh.account WHERE id = $1', [current.aboutBy]))[0]?.person_id ?? null) : null;
    const born = partsOf('born', false);
    const died = partsOf('died', reportsDeath);
    // (one's own grave is a plan, not a report)
    const buried = partsOf('buried', reportsDeath && !mine);
    const adminOnly = { editable: user.isAdmin, outcome: { onChange: (user.isAdmin ? 'at-once' : 'admin') as Outcome } };
    const part = (k: AnyNamePart): Field<string | null> => ({ ...field(k, current.parts[k], citesOf('name'), null, k === 'birthMiddle' ? [partMark(k)] : [partMark(k), 'name']), reading: partMark(k) in current.marks ? 'set' : 'derived' });
    const header = {
      name: field('name', current.name, citesOf('name'), null, ['name'], { removable: false }),
      birthSurname: { ...field('birthSurname', current.birthSurname, citesOf('name'), null, []), ...(current.derivedBirth ? { derived: current.derivedBirth } : {}) },
      given: part('given'),
      middle: part('middle'),
      surname: part('surname'),
      suffix: part('suffix'),
      nickname: part('nickname'),
      birthMiddle: part('birthMiddle'),
      nameAtBirth: nameAtBirth(current.parts, current.birthSurname ?? current.derivedBirth, partMark('birthMiddle') in current.marks),
      sex: field('sex', current.sex, citesOf('sex'), null, ['sex'], { removable: false }),
      names,
      portrait: hidden.has('photo') ? null : (light.photo ?? null),
      pictures,
    };
    // About is only ever the person's own words: an administrator may empty it (with a reason), never write it on someone else's page
    const about = { ...field('about', current.about, [], 'about', [], { editable: mineOrAdmin && editable, outcome: outcomeOf(false), origin: aboutBy === personId ? 'own' : 'site' }), by: aboutBy ? briefById(snap, aboutBy) : null, own: aboutBy !== null && aboutBy === personId };
    const texts = {
      // one document: hidden when the summary or the paragraphs are
      narrative: field('narrative', current.narrative, [...new Set(['narrative', 'summary', 'bio'].flatMap(citesOf))], hidden.has('bio') ? 'bio' : 'summary', ['narrative', 'summary', 'bio']),
      summary: field('summary', current.summary, citesOf('summary'), 'summary', ['narrative', 'summary']),
      evidence: field('evidence', current.evidence, citesOf('evidence'), 'evidence', ['evidence']),
      wall: field('wall', current.wall, citesOf('wall'), 'wall', ['wall']),
      changes: field('changes', current.changes, citesOf('changes'), 'changes', ['changes']),
    };
    const portraitFact: FactView = { key: 'portrait', label: 'Profile picture', op: 'portrait', value: pictures.find((p) => p.chosen)?.mediaId ?? null, editable: (mineOrAdmin || hand) && editable && pictures.some((p) => p.canBePortrait), removable: false, onChange: hand && editable && !user.isAdmin ? picturing : mineOrAdmin && editable ? (user.isAdmin || can.outcome === 'at-once' ? 'at-once' : 'admin') : 'admin', sources: [], origin: 'research', waiting: waitingOn.get('portrait') ?? [] };
    const profile: ProfileEdit = {
      person: brief,
      mine,
      can: { edit: can.edit, ...(can.why ? { why: can.why } : {}), outcome: can.outcome, ...(hand && editable && !user.isAdmin ? { direct: true as const } : {}), ...(approval ? { approval: { needs: approval.needs, by: namedApprovers(snap, approval.approvers, personId).map((a) => briefById(snap, a.personId)).filter((b): b is PersonBrief => b !== null) } } : {}) },
      header,
      about,
      born: { ...field('born', current.born, citesOf('born'), 'born', ['born.d', 'born.p'], { outcome: born.outcome }), ...(hidden.has('born') ? {} : { parts: born.parts }) },
      died: { ...field('died', current.died, citesOf('died'), 'died', ['died.d', 'died.p'], { outcome: died.outcome, ...(deathKept ? { editable: false } : {}) }), ...(hidden.has('died') ? {} : { parts: died.parts, ...(reportsDeath ? { report: true as const } : {}) }) },
      buried: { ...field('buried', current.buried, citesOf('buried'), 'buried', ['buried.p', 'buried.u'], { outcome: buried.outcome, ...(deathKept && !mine ? { editable: false } : {}) }), ...(hidden.has('buried') ? {} : { parts: buried.parts, ...(reportsDeath && !mine ? { report: true as const } : {}) }) },
      living: { ...field('living', current.living, citesOf('died'), null, ['living'], { outcome: fieldOutcome('living', reportsDeath), ...(deathKept ? { editable: false } : {}) }), ...(reportsDeath ? { report: true as const } : {}) },
      texts,
      ...(texts.narrative.value ? { lifeStory: lifeStoryView(snap, texts.narrative.value) } : {}),
      paragraphs,
      status: field('status', current.status, [], null, ['status'], { ...adminOnly, removable: false }),
      group: field('group', current.group, [], 'group', ['group'], adminOnly),
      life: shownLife,
      // whether the caller may add to each list, and what adding does (new information: no administrator's check on one's own page)
      lists: {
        names: { canAdd: editable && !hidden.has('aka'), ...outcomeOf(false) },
        life: { canAdd: editable, ...outcomeOf(false) },
        // the story is edited as one document; the list stays for older pages, with nothing to add to it
        paragraphs: { canAdd: false, ...outcomeOf(false) },
        // adding someone already in the tree: the other person answers (or an administrator, when nobody can for them);
        // someone new: an administrator decides in the end
        connections: Object.fromEntries(CONNECTION_RELATIONS.map((r) => [r, { canAdd: withOthers, onChange: (!editable ? 'admin' : user.isAdmin || hand ? 'at-once' : user.linkStatus !== 'confirmed' ? 'admin' : 'subject') as Outcome, onNewPerson: (editable && (user.isAdmin || hand) ? 'at-once' : 'admin') as Outcome, ...(editable && !user.isAdmin && !hand ? { alsoAdmin: true as const } : {}) }])) as ProfileEdit['lists']['connections'],
        // a picture of somebody with an account waits for them; an assistant's always waits
        pictures: { canAdd: editable && !hidden.has('media'), onChange: !editable ? 'admin' : user.isAdmin ? 'at-once' : hand ? picturing : 'admin', asPortrait: editable && (mineOrAdmin || hand) && !hidden.has('media') },
      },
      duplicates: [],
      connections: [],
      review: [],
      facts: [],
      sources,
      pending,
    };
    // the person's direct links, and what changing or removing each would do for this caller
    const linkOutcome = async (others: string[], critical: boolean): Promise<{ onChange: Outcome; alsoAdmin?: true }> => {
      if (!can.edit) return { onChange: 'admin' };
      if (user.isAdmin || hand) return { onChange: 'at-once' };
      let adminAfter = critical || user.linkStatus !== 'confirmed';
      const asked: Approver[] = [];
      for (const side of [personId, ...others]) {
        const w = await whoApproves(db, snap, side);
        if (w.needs === 'admin') adminAfter = true;
        for (const a of w.approvers) asked.push({ ...a, side, ...(a.personId === user.personId ? { by: user.sub } : {}) });
      }
      const open = unsettledSides(asked, personId);
      if (open.length) return { onChange: (asked.find((a) => sideOf(a, personId) === open[0]) as Approver).role, ...(adminAfter ? { alsoAdmin: true as const } : {}) };
      return { onChange: adminAfter ? 'admin' : 'at-once' };
    };
    for (const c of await connectionsOf(db, personId)) {
      const other = briefById(snap, c.otherId);
      if (!other) continue;
      const key = connectionKey(c.relation, c.otherId);
      const [here, there] = [snap.index.people[snap.index.pos.get(personId) as number], snap.index.people[snap.index.pos.get(c.otherId) as number]];
      const ended = c.relation === 'partner' ? endedWord(here.unions?.find((u) => u.id === c.otherId)?.end, there, here) : '';
      const edit = await linkOutcome([c.otherId], changeNeedsAdmin({ research: c.origin === 'research', documented: documented(c.sources, kindOf) }));
      const remove = await linkOutcome([c.otherId], true);
      profile.connections.push({ key, relation: c.relation, person: other, kind: c.kind, role: roleWord(c.relation, other.sex, c.kind, ended), grade: c.grade, start: c.start, end: c.end, value: linkValue(c), editable: withOthers, removable: withOthers, ...edit, onRemove: remove.onChange, sources: c.sources, origin: c.origin, waiting: waitingOn.get(key) ?? [] });
    }
    // every fact the page shows, in one uniform list (the same objects' summary), so an edit control goes beside each
    const fact = (label: string, op: string, f: Field<unknown>): FactView => ({ key: f.key, label, op, value: f.value, editable: f.editable, removable: f.removable, onChange: f.onChange, ...(f.alsoAdmin ? { alsoAdmin: true as const } : {}), sources: f.sources, origin: f.origin, waiting: f.waiting, ...(f.hidden ? { hidden: true as const } : {}) });
    profile.facts = [
      fact('Name', 'fields', header.name),
      fact('First name', 'fields', header.given),
      fact('Middle names', 'fields', header.middle),
      fact('Surname', 'fields', header.surname),
      fact('Suffix', 'fields', header.suffix),
      fact('Nickname', 'fields', header.nickname),
      fact('Middle names at birth', 'fields', header.birthMiddle),
      fact('Birth surname', 'fields', header.birthSurname),
      fact('Sex', 'fields', header.sex),
      portraitFact,
      fact('About', 'fields', about),
      fact('Born', 'fields', profile.born),
      fact('Died', 'fields', profile.died),
      fact('Buried', 'fields', profile.buried),
      fact('Living', 'fields', profile.living),
      fact('Life story', 'fields', texts.narrative),
      fact('Evidence', 'fields', texts.evidence),
      fact('Where the paper runs out', 'fields', texts.wall),
      fact('Research note', 'fields', texts.changes),
      fact('How sure the record is', 'fields', profile.status),
      fact('Branch', 'fields', profile.group),
      ...names.map((n) => ({ key: n.key, label: `Name (${n.kind})`, op: 'name-remove', value: n.full, editable: n.editable, removable: n.removable, onChange: n.onChange, ...(n.alsoAdmin ? { alsoAdmin: true as const } : {}), sources: n.sources, origin: n.factOrigin, waiting: n.waiting })),
      ...shownLife.map((l) => ({ key: l.key, label: l.type === 'home' ? 'Home' : l.type === 'work' ? 'Work' : 'Life event', op: 'life-edit', value: lineValue(l), editable: l.editable, removable: l.removable, onChange: l.onChange, ...(l.alsoAdmin ? { alsoAdmin: true as const } : {}), sources: l.sources, origin: l.factOrigin, waiting: l.waiting })),
      ...profile.connections.map((c) => ({ key: c.key, label: c.relation === 'partner' ? 'Partner' : c.relation === 'parent' ? 'Parent' : 'Child', op: 'connection-edit', value: { person: c.person, ...c.value }, editable: c.editable, removable: c.removable, onChange: c.onChange, ...(c.alsoAdmin ? { alsoAdmin: true as const } : {}), sources: c.sources, origin: c.origin, waiting: c.waiting })),
    ];
    // every other entry of "A life over time": journeys, pictures, service and battles, and what is derived
    const others = await lifeFacts(db, snap, {
      personId,
      viewer: { sub: user.sub, isAdmin: user.isAdmin },
      editable,
      ...(withOthers ? {} : { onlyOwn: true as const }),
      outcome: (critical) => outcomeOf(critical),
      shared: (ids) => linkOutcome(ids, true),
      waiting: (key) => waitingOn.get(key) ?? [],
      documented: (ns) => documented(ns, kindOf),
      hidePictures: hidden.has('media'),
    });
    // a child's birth is the child's own date and place of birth, changed on their page
    const childBirth = async (childId: string): Promise<{ editable: boolean; onChange: Outcome; alsoAdmin?: true }> => {
      if (user.isAdmin) return { editable: true, onChange: 'at-once' };
      if (user.linkStatus !== 'confirmed') return { editable: childId === user.personId, onChange: 'admin' };
      if (hand) return { editable: true, onChange: 'at-once' };
      const w = await whoApproves(db, snap, childId);
      if (childId === user.personId || w.approvers.some((a) => a.role === 'parent' && a.personId === user.personId) || w.needs === 'admin') return { editable: true, onChange: 'admin' };
      return { editable: true, onChange: w.needs, alsoAdmin: true };
    };
    profile.facts.push(...others.facts, ...(await derivedFacts(snap, { born: profile.born, died: profile.died, buried: profile.buried, connections: profile.connections, life: shownLife, child: childBirth })));
    for (const n of others.sources) {
      const s = snap.sourceByN.get(n);
      if (s) sources[String(n)] = { n, title: s.title, ...(s.kind ? { kind: s.kind } : {}), ...(s.url ? { url: s.url } : {}), ...(s.checked ? { checked: s.checked } : {}) };
    }
    profile.duplicates = findDuplicates(duplicateEntries(shownLife), others.journeys);
    // the waiting changes the caller may review, each a full item tied to the fact it is about (or where it would appear)
    profile.review = await describeProfileChanges(db, snap, await visiblePending(user, personId), user.sub, { admin: user.isAdmin, candidates: user.isAdmin });
    // who suggested and who kept the latest change made on the site to each fact
    const attribution = await attributionsOf(personId, snap, user.isAdmin);
    const tag = (x: { key?: string; attribution?: Attribution }) => {
      const a = x.key ? attribution.get(x.key) : undefined;
      if (a) x.attribution = a;
    };
    [header.name, ...ALL_NAME_PARTS.map((k) => header[k]), header.birthSurname, header.sex, about, profile.born, profile.died, profile.buried, profile.living, texts.narrative, texts.summary, texts.evidence, texts.wall, texts.changes, profile.status, profile.group].forEach(tag);
    [...names, ...shownLife, ...paragraphs, ...profile.connections, ...profile.facts].forEach(tag);
    return profile;
  }

  /** Waiting changes to a page that the caller may see: administrators all; the person (or an answering parent) all but death reports; a sender their own. */
  async function visiblePending(user: SessionUser, personId: string): Promise<Row[]> {
    const all = user.isAdmin || (await pagesInMyCare(user)).includes(personId);
    const rows = await db.query<Row>(
      "SELECT * FROM fh.suggestion WHERE kind = 'profile' AND status = 'pending' AND hidden_at IS NULL AND (person_id = $1 OR other_person_id = $1 OR (proposed ->> 'people') LIKE $4) AND (author_id = $2 OR $3) ORDER BY created_at, id LIMIT 200",
      [personId, user.sub, all, onPage(personId)],
    );
    return user.isAdmin ? rows : notReports(user, rows);
  }

  /** For each fact key of a page: who proposed and who kept its latest change made on the site. */
  async function attributionsOf(personId: string, snap: Snapshot, admin: boolean): Promise<Map<string, Attribution>> {
    const who = whoReader(db, snap, admin);
    const out = new Map<string, Attribution>();
    // (who made one that is hidden is an administrator's to know)
    const rows = await db.query<Row>(`SELECT * FROM fh.suggestion WHERE kind = 'profile' AND status = 'approved'${admin ? '' : ' AND hidden_at IS NULL'} AND (person_id = $1 OR other_person_id = $1 OR (proposed ->> 'people') LIKE $2) ORDER BY decided_at, id`, [personId, onPage(personId)]);
    for (const r of rows) {
      const proposed = isPlainObject(r.proposed) ? r.proposed : {};
      const change = isPlainObject(proposed.change) ? (proposed.change as unknown as ProfileChange) : null;
      if (!change || !isPlainObject(change.op)) continue;
      if ((proposed.applied as { noop?: boolean } | undefined)?.noop === true) continue;
      const made = Array.isArray((proposed.applied as { made?: unknown } | undefined)?.made) ? ((proposed.applied as { made: string[] }).made) : [];
      let keys = keysOf(change.op as ProfileOp, made).keys;
      // a link seen from its other end: the relation turned round
      const cop = change.op as ProfileOp;
      if (cop.op === 'connection-add' && (cop.coParentId || cop.relation === 'sibling')) {
        // several parent links made at once: each page shows its own end of them
        const child = otherOf(cop) ?? made[0];
        const parents = cop.relation === 'sibling' ? (cop.sharedParentIds ?? []) : [String(r.person_id), cop.coParentId as string];
        if (child && personId === child) keys = parents.map((p) => connectionKey('parent', p));
        else if (child && parents.includes(personId)) keys = [connectionKey('child', child)];
      } else if (r.person_id !== personId && (cop.op === 'connection-add' || cop.op === 'connection-edit' || cop.op === 'connection-remove') && cop.relation !== 'sibling') {
        const turned: Record<ConnectionRelation, ConnectionRelation> = { parent: 'child', child: 'parent', partner: 'partner' };
        keys = [connectionKey(turned[cop.relation], String(r.person_id))];
      }
      const a: Attribution = { proposedBy: (await who(String(r.author_id))) as Who, decidedBy: r.decided_role === 'parent' && !admin && hides(snap.hidden, personId, 'parents') ? null : await who(r.decided_by as string | null, r.decided_role === 'admin' ? 'An administrator' : 'A member'), decidedRole: typeof r.decided_role === 'string' ? r.decided_role : 'admin', when: iso(r.decided_at as Date) ?? '', changeId: String(r.id) };
      for (const k of keys) out.set(k, a);
      // a new name alone gives the first and middle names and the surname anew
      if (cop.op === 'fields' && 'name' in cop.fields && !NAME_PARTS.some((p) => p in cop.fields)) for (const p of ['given', 'middle', 'surname']) out.set(`field:${p}`, a);
    }
    return out;
  }

  /**
   * Rule 1 on a member's own page: what of a change applies at once and what waits for an administrator.
   * A `fields` change that holds both is split in two, by field (the date and the place of birth apart).
   */
  async function splitByRule(personId: string, change: ProfileChange, snap: Snapshot, accountId: string, q: Queryable = db): Promise<{ now: ProfileChange | null; later: ProfileChange | null; report: ProfileChange | null }> {
    const kindOf = (n: number) => snap.sourceByN.get(n)?.kind;
    const whole = (admin: boolean) => (admin ? { now: null, later: change, report: null } : { now: change, later: null, report: null });
    const { op } = change;
    if (isLifeOp(op)) return whole(await lifeNeedsAdmin(q, personId, op, accountId, (ns) => documented(ns, kindOf)));
    if (op.op === 'fields') {
      const current = await currentFields(q, personId);
      if (!current) return whole(false);
      const living = await isLiving(q, personId);
      const now: Record<string, unknown> = {};
      const later: Record<string, unknown> = {};
      // a report that someone marked as living has died: administrators only, never the person (owner's rule 7)
      const reported: Record<string, unknown> = {};
      const put = (target: Record<string, unknown>, key: string, value: unknown) => {
        if (key in PART_FIELDS) target[key] = { ...((target[key] as object) ?? {}), ...(value as object) };
        else target[key] = value;
      };
      for (const [key, value] of Object.entries(op.fields)) {
        if (key in PART_FIELDS) {
          const v = value as Record<string, unknown>;
          const now0 = current[key as 'born'] as Record<string, unknown>;
          for (const part of PART_FIELDS[key as 'born']) {
            if (!(part in v)) continue;
            const sent: Record<string, unknown> = { [part]: v[part], ...(part === 'p' && v.cc ? { cc: v.cc, ...(v.rg ? { rg: v.rg } : {}) } : {}) };
            const changes = !same(now0[part], v[part]);
            const report = key === 'died' && living && changes && present(v[part]);
            const waits = changes && changeNeedsAdmin({ field: `${key}.${part}`, hasValue: hasValue(current, `${key}.${part}`) });
            put(report ? reported : waits ? later : now, key, sent);
          }
          continue;
        }
        if (key === 'living' && current.living && value === false) {
          put(reported, key, value);
          continue;
        }
        const waits = !alike(key, fieldNow(current, key), key === 'living' ? value === true : value) && changeNeedsAdmin({ field: key, hasValue: hasValue(current, key) });
        put(waits ? later : now, key, value);
      }
      // the parts of one name are decided together, unchanged ones and the name at birth (which says how it is read) with them
      const inParts = NAME_PARTS.some((k) => k in later);
      if (inParts || Object.keys(later).some(isBirthNameKey)) {
        for (const k of Object.keys(now).filter((k) => (inParts && isNameKey(k)) || isBirthNameKey(k))) {
          later[k] = now[k];
          delete now[k];
        }
      }
      // a new picture is for an administrator to look at, and what came with it waits as one piece
      if (change.pictures?.length) for (const k of Object.keys(now)) {
        put(later, k, now[k]);
        delete now[k];
      }
      const { pictures, ...rest } = change;
      const half = (fields: Record<string, unknown>): ProfileChange | null => (Object.keys(fields).length ? { ...rest, op: { op: 'fields', fields: fields as ProfileFields, was: wasFor(fields, op.was) }, ...(pictures && 'narrative' in fields ? { pictures } : {}) } : null);
      return { now: half(now), later: half(later), report: half(reported) };
    }
    if (op.op === 'name-remove') {
      const row = (await q.query<Row>('SELECT origin, source_id, other_source_ids FROM fh.person_name WHERE id = $1 AND person_id = $2', [op.id, personId]))[0];
      if (!row) return whole(false);
      const sources = [row.source_id, ...(Array.isArray(row.other_source_ids) ? row.other_source_ids : [])].filter((x): x is string => typeof x === 'string').map((x) => Number(x.slice(1)));
      return whole(changeNeedsAdmin({ research: row.origin === 'record' || row.origin === 'import', documented: documented(sources, kindOf) }));
    }
    if (op.op === 'life-edit' || op.op === 'life-remove') {
      const line = (await lifeRows(q, personId, { sub: '', isAdmin: true })).find((l) => l.item.id === op.id);
      if (!line) return whole(false);
      return whole(changeNeedsAdmin({ research: line.item.origin === 'research', documented: documented(line.item.sources, kindOf) }));
    }
    // a paragraph of the narrative was written by the research: changing or removing one is critical; adding one is new
    if (op.op === 'paragraph-edit' || op.op === 'paragraph-remove') return whole(true);
    // new information (a name, a line, a paragraph, a field that was empty), About and the portrait
    return whole(false);
  }

  // -------------------------------------------------------------------------------------------
  // someone else's page (phase 2, part A)
  // -------------------------------------------------------------------------------------------

  /** Sends one message about a change to an account, unless it is not active (disabled, waiting, unlinked). Never throws. */
  async function tell(sub: string, message: ProfileMessage): Promise<void> {
    if (!deps.notices) return;
    try {
      const account = (await db.query<{ status: string }>('SELECT status FROM fh.account WHERE id = $1', [sub]))[0];
      if (!account || account.status !== 'active') {
        deps.log?.('profile_message_skipped', { kind: message.kind, reason: account ? account.status : 'no_account' });
        return;
      }
      await deps.notices.profileMessage(sub, message);
    } catch (e) {
      deps.log?.('profile_message_failed', { kind: message.kind, reason: e instanceof Error ? e.name : 'unknown' });
    }
  }

  /** The accounts of the people who may agree and have not yet: each is told once about a change. */
  async function tellApprovers(approvers: readonly Approver[], who: string, line: string, asked?: Map<string, string[]>): Promise<void> {
    const told = new Set<string>();
    for (const a of approvers) {
      if (a.by || told.has(a.personId)) continue;
      told.add(a.personId);
      // a set asks each person once, for all of it (`submitSet`)
      if (asked) {
        asked.set(a.personId, [...(asked.get(a.personId) ?? []), line]);
        continue;
      }
      const account = (await db.query<{ id: string }>("SELECT id FROM fh.account WHERE person_id = $1 AND status = 'active'", [a.personId]))[0];
      if (account) await tell(account.id, { kind: 'proposed', who, line });
    }
  }

  /** Whether a change reports the death of anyone but its sender (core/deaths.ts): then it is for administrators only. */
  const tellsOfDeath = async (user: SessionUser, personId: string, op: unknown): Promise<boolean> => (await deathsReported(db, personId, op)).some((id) => id !== user.personId);

  /**
   * A confirmed member's change to someone else's page. It waits for the person (or, for an account-less
   * child, a parent; else an administrator); a part that changes a critical fact that has a value waits
   * for an administrator as well, after that agreement. A parent's change to their own account-less
   * child's page counts as that parent's agreement: new information applies at once.
   */
  async function propose(user: SessionUser, personId: string, change: ProfileChange, snap: Snapshot, approval: WhoApproves, parent: boolean, nowMs: number, how: Sending, pictured: Pictured): Promise<Prepared> {
    const { op } = change;
    if (op.op === 'fields' && 'about' in op.fields) return refuse(400, 'invalid_change', 'About is only ever written by the person themselves.');
    if (op.op === 'portrait' && !atOnce) return refuse(400, 'invalid_change', 'The profile picture is chosen by the person themselves or an administrator.');
    // a removal, and a change to a picture (its own evidence), need no source
    if (memberNeedsSource(op) && !change.sources.length) return refuse(400, 'source_required', SOURCE_REQUIRED);
    // "I know this myself" about someone else is allowed, and marked for the person or an administrator to verify
    const unverified = change.sources.length > 0 && change.sources.every((r) => r.kind === 'self' || (r.kind === 'existing' && snap.sourceByN.get(r.n)?.kind === FAMILY_STATEMENT_KIND));
    const waitingHere = Number((await db.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.suggestion WHERE kind = 'profile' AND status = 'pending' AND hidden_at IS NULL AND author_id = $1 AND person_id = $2 AND batch_id IS NULL", [user.sub, personId]))[0]?.n ?? 0);
    if (!how.inSet && waitingHere >= WAITING_PER_PERSON) return refuse(429, 'too_many_pending', `You have ${WAITING_PER_PERSON} changes to this page waiting already. Wait for some to be decided.`);
    if (!how.inSet && !how.toCome && !(await allowToday(deps.kv, user.sub, 'profile-others', OTHERS_CHANGES_PER_DAY, nowMs))) return refuse(429, 'too_many_changes', 'That is a great many changes to other pages for one day. Carry on tomorrow.');
    const parts = await splitByRule(personId, change, snap, user.sub);
    // a report that someone living has died: administrators only, never the person (owner's rule 7), and so is all
    // that comes with it, for its sources and its note tell of the death too
    const death = how.death || (await tellsOfDeath(user, personId, op));
    const pieces: { change: ProfileChange; critical: boolean; report?: true }[] = [
      ...(parts.now ? [{ change: parts.now, critical: false }] : []),
      ...(parts.later ? [{ change: parts.later, critical: true }] : []),
      ...(parts.report ? [{ change: parts.report, critical: true }] : []),
    ].map((p) => (death ? { ...p, critical: true, report: true as const } : p));
    const authorName = authorNameOf(user, snap);
    const at = new Date(nowMs).toISOString();
    const ctxFor = (suggestionId: string): ApplyContext => ({ personId, role: 'admin', authorPersonId: user.personId, accountId: user.sub, authorName, at, suggestionId, sourceOptional: false, inSet: how.inSet, ...(suggestionId === 'check' ? { check: true as const } : {}) });
    // each part is checked now against the page as it is (it is checked again when it is decided)
    await db.tx(async (q) => {
      const mine = await q.query<Row>("SELECT proposed FROM fh.suggestion WHERE kind = 'profile' AND status = 'pending' AND hidden_at IS NULL AND author_id = $1 AND person_id = $2", [user.sub, personId]);
      for (const piece of pieces) {
        const checked = await planProfileChange(q, new Plan(), snap, piece.change, ctxFor('check'));
        if (how.inSet) {
          if (checked.noop) refuse(400, 'nothing_changes', NOTHING_CHANGES);
          continue;
        }
        const wanted = new Set(targetsOf(piece.change.op));
        for (const r of mine) {
          const other = isPlainObject(r.proposed) && isPlainObject(r.proposed.change) ? (r.proposed.change as unknown as ProfileChange) : null;
          if (other && targetsOf(other.op).some((t) => wanted.has(t))) refuse(409, 'already_pending', 'A change of yours to this part of the page is waiting already. Withdraw it first to send another.');
        }
      }
    });
    const approvers = approval.approvers.map((a) => (parent && a.personId === user.personId ? { ...a, by: user.sub, at } : a));
    const would: Prepared['would'] = pieces.map((p) => (parent && !p.critical && how.via === 'web' ? { op: p.change.op, outcome: 'applied' } : { op: p.change.op, outcome: 'waiting', needs: p.report ? 'admin' : needsNow(approvers, personId) }));
    return { would, commit: async (c) => {
      let applied: ChangeView | null = null;
      const waiting: ChangeView[] = [];
      for (const looked of pieces) {
        const piece = { ...looked, change: pictured.final(looked.change) };
        // nothing sent through an assistant applies at once, a parent's own agreement included
        const now = parent && !piece.critical && how.via === 'web' && !c.hold;
        const asked = piece.report ? [] : approvers;
        const stored = await deps.suggestions.create(
          user,
          { personId, kind: 'profile', summary: summaryOf(piece.change.op, namesFor(snap, personId)), details: piece.change.note ?? '', sources: sourceProjection(piece.change.sources, authorName, snap) },
          {
            via: how.via,
            ...(c.batchId ? { batchId: c.batchId } : {}),
            profile: {
              change: piece.change as unknown as Record<string, unknown>,
              approvals: asked,
              meta: { critical: piece.critical, unverified, ...(piece.report ? { deathReport: true } : {}) },
              ...(now
                ? {
                    decidedRole: 'parent' as const,
                    apply: async (q: Queryable, suggestionId: string) => {
                      const plan = new Plan();
                      const out = await planProfileChange(q, plan, snap, piece.change, ctxFor(suggestionId));
                      plan.reasonForAll(`Proposed and agreed by a parent (account ${user.sub}).`);
                      await plan.applyIn(q, { actor: actorOf(user), nowMs, bumpTree: 'if-moved' });
                      return { fields: out.fields, sources: out.sources, made: out.made, noop: out.noop, shown: out.shown };
                    },
                  }
                : {}),
            },
          },
        );
        if (piece.change.pictures) pictured.used();
        const view = viewOf((await db.query<Row>('SELECT * FROM fh.suggestion WHERE id = $1', [stored.id]))[0], user, snap);
        if (now) applied = view;
        else {
          waiting.push(view);
          // the person (or the parents) hear of it once; nobody when only an administrator answers
          if (needsNow(asked, personId) !== 'admin') await tellApprovers(asked, authorName, summaryOf(piece.change.op, namesFor(snap, personId)), c.asked);
        }
      }
      if (!how.inSet) tree.invalidate();
      deps.log?.('profile_proposed', { op: op.op, needs: approval.needs, reason: approval.reason, parts: pieces.length, applied: !!applied, unverified, via: how.via });
      if (applied) return { applied: true, change: applied, ...(how.inSet ? {} : { profile: (await get(user, personId, how.hand)) ?? undefined }), ...(waiting.length ? { waiting } : {}) };
      return { applied: false, change: waiting[0], ...(waiting.length > 1 ? { waiting: waiting.slice(1) } : {}) };
    } };
  }

  /** The people whose pages wait for this member's answer: themselves, and their account-less children. */
  async function pagesInMyCare(user: SessionUser): Promise<string[]> {
    if (!user.personId || user.linkStatus !== 'confirmed') return [];
    const children = await db.query<{ child_id: string }>(
      `SELECT l.child_id FROM fh.parent_link l JOIN fh.person p ON p.id = l.child_id
        WHERE l.parent_id = $1 AND l.kind IN ('birth', 'adoptive') AND l.grade <> 'rejected' AND l.is_possible = false AND p.is_minor = true
          AND NOT EXISTS (SELECT 1 FROM fh.account a WHERE a.person_id = l.child_id)`,
      [user.personId],
    );
    return [user.personId, ...children.map((c) => c.child_id)];
  }

  /** Whether a waiting change says now that someone has died, marked so when it was sent or not. */
  async function reportToo(r: Row): Promise<boolean> {
    const proposed = isPlainObject(r.proposed) ? r.proposed : {};
    return proposed.deathReport === true || (isPlainObject(proposed.change) && (await deathsReported(db, String(r.person_id ?? ''), proposed.change.op)).length > 0);
  }

  /** Waiting changes without the reports of a death that others sent. */
  async function notReports(user: SessionUser, rows: readonly Row[]): Promise<Row[]> {
    const out: Row[] = [];
    for (const r of rows) if (r.author_id === user.sub || !(await reportToo(r))) out.push(r);
    return out;
  }

  /** Waiting changes this member may answer (not their own proposals): their side not answered yet, and answered and waiting for others or an administrator. */
  async function answerable(user: SessionUser): Promise<{ open: Row[]; agreed: Row[] }> {
    const pages = await pagesInMyCare(user);
    if (!pages.length) return { open: [], agreed: [] };
    const tail = "AND kind IN ('profile', 'tag') AND status = 'pending' AND hidden_at IS NULL ORDER BY created_at, id";
    const byId = new Map<string, Row>();
    const shared: Row[] = [];
    for (const page of pages) shared.push(...(await db.query<Row>(`SELECT * FROM fh.suggestion WHERE (proposed ->> 'people') LIKE $1 ${tail}`, [onPage(page)])));
    for (const r of [...(await selectIn<Row>(db, 'SELECT * FROM fh.suggestion', 'person_id', pages, tail)), ...(await selectIn<Row>(db, 'SELECT * FROM fh.suggestion', 'other_person_id', pages, tail)), ...shared]) byId.set(String(r.id), r);
    const open: Row[] = [];
    const agreed: Row[] = [];
    for (const r of (await notReports(user, await shownChanges(db, [...byId.values()]))).sort((a, b) => String(a.id).localeCompare(String(b.id)))) {
      if (r.author_id === user.sub) continue;
      const approvers = approversOf(r.approvals);
      const side0 = String(r.person_id ?? '');
      const mine = approvers.filter((a) => a.personId === user.personId && pages.includes(sideOf(a, side0)));
      if (!mine.length) continue;
      const unsettled = unsettledSides(approvers, side0);
      if (mine.some((a) => unsettled.includes(sideOf(a, side0)))) open.push(r);
      else agreed.push(r);
    }
    return { open, agreed };
  }

  /** Whether a change to a link already there is an administrator's in the end (rule 1). Null: there is no such link. */
  async function linkEditCritical(personId: string, op: Extract<ConnectionOp, { op: 'connection-edit' }>, snap: Snapshot, q: Queryable = db): Promise<boolean | null> {
    const row = (await connectionsOf(q, personId)).find((c) => c.relation === op.relation && c.otherId === op.otherId);
    return row ? changeNeedsAdmin({ research: row.origin === 'research', documented: documented(row.sources, (n) => snap.sourceByN.get(n)?.kind) }) : null;
  }

  /** Whether a waiting change needs an administrator, asked of the page as it is now. (A link added or removed says so once, as it is sent.) */
  async function criticalNow(q: Queryable, row: Row, change: ProfileChange, snap: Snapshot): Promise<boolean> {
    const personId = String(row.person_id ?? '');
    const { op } = change;
    if ((op.op === 'connection-add' || op.op === 'connection-edit') && (await hiddenInTheWay(q, snap, personId, op)).length) return true;
    if (op.op === 'connection-edit') return (await linkEditCritical(personId, op, snap, q)) === true;
    if (op.op === 'connection-add' || op.op === 'connection-remove' || op.op === 'person-add') return false;
    const parts = await splitByRule(personId, change, snap, String(row.author_id), q);
    return parts.later !== null || parts.report !== null;
  }

  async function decideAsApprover(user: SessionUser, id: string, body: unknown, quiet = false): Promise<ProfileChangeItem> {
    // a name on a picture is applied by the store, as an administrator's answer to it is
    const tag = isId(id) ? (await answerable(user)).open.find((r) => r.kind === 'tag' && r.id === id) : undefined;
    if (tag) {
      await deps.suggestions.decide(user, id, body, { as: 'subject', quiet });
      return (await describeTags(db, await tree.get(), await db.query<Row>('SELECT * FROM fh.suggestion WHERE id = $1', [id]), user.sub))[0];
    }
    if (!isPlainObject(body) || (body.decision !== 'approve' && body.decision !== 'reject')) return refuse(400, 'invalid_decision', 'decision must be "approve" or "reject".');
    const note = present(body.note) ? asText(body.note, { max: REASON_MAX, multiline: true, noAngles: true }) : null;
    if (present(body.note) && note === null) return refuse(400, 'invalid_decision', `The note can be at most ${REASON_MAX} characters of plain text.`);
    if (body.decision === 'reject' && (!note || note.length < REASON_MIN)) return refuse(400, 'reason_required', `Say in a few words why it is turned down (${REASON_MIN} to ${REASON_MAX} characters, in note). The sender is told.`);
    const row = isId(id) ? (await db.query<Row>("SELECT * FROM fh.suggestion WHERE id = $1 AND kind = 'profile' AND hidden_at IS NULL", [id]))[0] : undefined;
    const approvers = row ? approversOf(row.approvals) : [];
    const side0 = String(row?.person_id ?? '');
    const pages = await pagesInMyCare(user);
    const unsettled = unsettledSides(approvers, side0);
    // nobody answers their own proposal, and only someone it is waiting for sees it at all; each side answers once
    const mineAll = approvers.filter((a) => a.personId === user.personId && pages.includes(sideOf(a, side0)));
    if (!row || !mineAll.length || row.author_id === user.sub || (await reportToo(row)) || !(await shownChanges(db, [row])).length) return refuse(404, 'not_found', 'No such change is waiting for you.');
    const me = mineAll.find((a) => unsettled.includes(sideOf(a, side0)));
    if (row.status !== 'pending' || !me) return refuse(409, 'already_decided', 'That has already been answered.');
    const nowMs = now();
    const at = new Date(nowMs).toISOString();
    /** Who has agreed once this member's sides have. */
    const withMine = (all: readonly Approver[], open: readonly string[]): Approver[] => all.map((a) => (a.personId === me.personId && open.includes(sideOf(a, side0)) && pages.includes(sideOf(a, side0)) ? { ...a, by: user.sub, at } : a));
    const line = String(row.summary);
    const sides = new Set(approvers.map((a) => sideOf(a, side0)));
    const role = sides.size > 1 ? 'members' : me.role;
    let critical = false;
    if (body.decision === 'reject') {
      const done = await db.execute("UPDATE fh.suggestion SET status = 'rejected', decided_at = $2, decided_by = $3, decided_role = $4, decided_via = 'web', note = $5, approvals = $6, updated_at = $2 WHERE id = $1 AND status = 'pending' AND hidden_at IS NULL", [id, at, user.sub, me.role, note, withMine(approvers, unsettled)]);
      if (!done) return refuse(409, 'already_decided', 'That has already been answered.');
      if (!quiet) await tell(String(row.author_id), { kind: 'declined', line, reason: note as string, by: { role: 'member', via: 'web' } });
    } else {
      const snap = await tree.get();
      const author = (await db.query<{ person_id: string | null }>('SELECT person_id FROM fh.account WHERE id = $1', [row.author_id]))[0]?.person_id ?? null;
      if (!(await allowToday(deps.kv, user.sub, 'answers', ANSWERS_PER_DAY, nowMs))) return refuse(429, 'too_many_changes', 'That is a great many changes to agree to in one day. Carry on tomorrow.');
      // whether it needs an administrator, and who has agreed, are asked of the record as it is in the transaction that writes: an
      // administrator may have recorded something, or the other side answered, since the row was read
      const applied = await db.tx(async (q) => {
        // (writing the row first: two answers at once are one after the other)
        if (!(await q.execute("UPDATE fh.suggestion SET updated_at = $2 WHERE id = $1 AND status = 'pending' AND hidden_at IS NULL", [id, at]))) refuse(409, 'already_decided', 'That has already been answered.');
        const current = (await q.query<Row>('SELECT * FROM fh.suggestion WHERE id = $1', [id]))[0];
        const proposed = isPlainObject(current.proposed) ? current.proposed : {};
        const change = proposed.change as unknown as ProfileChange;
        const open = unsettledSides(approversOf(current.approvals), side0);
        if (!mineAll.some((a) => open.includes(sideOf(a, side0)))) refuse(409, 'already_decided', 'That has already been answered.');
        const agreed = withMine(approversOf(current.approvals), open);
        // what was new information when it was sent may by now change what an administrator has recorded: the rule is asked of the page as it is
        // (a picture a member added by hand is the person's to agree to, with nobody after them)
        critical = proposed.critical === true || (proposed.picture !== true && isPlainObject(change?.op) && (await criticalNow(q, current, change, snap)));
        if (!allSettled(agreed, side0) || critical) {
          // this side agrees; the other side still has to (a family link), or an administrator decides as well (rule 1, rule 3)
          await q.execute('UPDATE fh.suggestion SET approvals = $2, proposed = $3 WHERE id = $1', [id, agreed, critical ? { ...proposed, critical } : proposed]);
          return false;
        }
        await q.execute("UPDATE fh.suggestion SET status = 'approved', decided_at = $2, decided_by = $3, decided_role = $4, decided_via = 'web', note = $5, approvals = $6 WHERE id = $1", [id, at, user.sub, role, note, agreed]);
        const plan = new Plan();
        const out = await planProfileChange(q, plan, snap, change, { personId: String(row.person_id), role: 'admin', authorPersonId: author, accountId: String(row.author_id), authorName: (author && briefById(snap, author)?.name) || String(row.author_name ?? ''), at, suggestionId: id, sourceOptional: false, inSet: typeof row.batch_id === 'string', acceptCurrent: body.acceptCurrent === true });
        plan.reasonForAll(role === 'members' ? `Proposed by account ${String(row.author_id)}; agreed by ${sides.size > 2 ? 'everyone it concerns' : 'both people of the link'} (last: account ${user.sub}).` : `Proposed by account ${String(row.author_id)}; agreed by the ${me.role === 'parent' ? 'parent' : 'person'} (account ${user.sub}).`);
        await plan.applyIn(q, { actor: actorOf(user), nowMs, bumpTree: 'if-moved' });
        await q.execute('UPDATE fh.suggestion SET proposed = $2 WHERE id = $1', [id, { ...proposed, applied: { fields: out.fields, sources: out.sources, made: out.made, noop: out.noop, shown: out.shown } }]);
        return true;
      });
      if (applied) {
        tree.invalidate();
        if (!quiet) await tell(String(row.author_id), { kind: 'approved', line });
        // a link both people agreed to applies without an administrator, who hears of it afterwards (rule 3)
        if (role === 'members') await noticeLinkAgreed(String(row.author_id), String(row.person_id), id);
      }
    }
    deps.log?.('profile_answered', { decision: body.decision, role: me.role, critical });
    const fresh = (await db.query<Row>('SELECT * FROM fh.suggestion WHERE id = $1', [id]))[0];
    return (await describeProfileChanges(db, await tree.get(), [fresh], user.sub))[0];
  }

  /** The administrators hear of a family link the people agreed to without them. */
  async function noticeLinkAgreed(accountId: string, personId: string, refId: string): Promise<void> {
    const at = new Date(now()).toISOString();
    const id = `${now().toString(36).padStart(9, '0')}${randomBytes(4).toString('hex')}`;
    try {
      await deps.docs.put('admin-notice', id, { id, at, type: 'connection-agreed', accountId, personId, refId });
    } catch (e) {
      deps.log?.('profile_notice_failed', { reason: e instanceof Error ? e.name : 'unknown' });
    }
  }

  /**
   * A member's change to a family link (their own page's or anyone's). Each of the two people is asked (their
   * side counts as agreed when the proposer is that person, or a parent answering for that account-less child);
   * a side nobody can answer for (no confirmed account, a child with no parent account, someone who has died)
   * is an administrator's. When every side has agreed it applies without an administrator, who is told — unless
   * it makes a new person, removes a link, or changes one the research made or a document supports: an
   * administrator decides those in the end (rule 3, rule 1).
   */
  async function proposeLink(user: SessionUser, personId: string, change: ProfileChange, snap: Snapshot, nowMs: number, how: Sending): Promise<Prepared> {
    const op = change.op as ConnectionOp;
    if (op.op !== 'connection-remove' && !change.sources.length) return refuse(400, 'source_required', SOURCE_REQUIRED);
    const otherId = otherOf(op);
    // the two people of each link it makes (a child of two: three sides; a brother or sister: the parents, not the page's person)
    const sides = await connectionSides(db, personId, op);
    // a new person: the namesake check first (a member's allowDuplicate sends it on; only an administrator's makes the second person)
    if (op.op === 'connection-add' && 'newPerson' in op.other && op.allowDuplicate !== true) {
      try {
        await refuseNamesake(db, snap, op.other.newPerson);
      } catch (e) {
        if (e instanceof TagError) return refuse(e.status, e.code, e.message.replace('Tag that person instead', 'Choose that person instead (other.personId)'), e.extra);
        throw e;
      }
    }
    let critical = op.op === 'connection-remove' || (op.op === 'connection-add' && 'newPerson' in op.other);
    if (op.op === 'connection-edit') {
      critical = (await linkEditCritical(personId, op, snap)) ?? refuse(404, 'not_found', 'There is no such link on this page.');
    }
    // what is hidden is looked at by an administrator, and not told of; where such links are hidden nobody else is asked
    if ((await hiddenInTheWay(db, snap, personId, op)).length) critical = true;
    const quiet = linksHiddenThere(snap.hidden, personId, op);
    // a side that is neither the page's person nor the one other finds the change through `people`
    const wider = sides.some((id) => id !== personId && id !== otherId) || !sides.includes(personId);
    return proposeToSides(user, personId, change, snap, nowMs, how, { sides, critical, quiet, otherId, meta: { link: true, ...(wider ? { people: [...new Set([personId, ...sides])] } : {}) } });
  }

  /**
   * Stores a change that is about more than one person (a family link, a journey several travelled), asking
   * each side who can be asked (with `quiet`, nobody but an administrator). `meta.link`: a family link, which applies on
   * everyone's agreement unless critical.
   */
  async function proposeToSides(user: SessionUser, personId: string, change: ProfileChange, snap: Snapshot, nowMs: number, how: Sending, o: { sides: string[]; critical: boolean; quiet?: boolean; otherId: string | null; meta: Record<string, unknown> }): Promise<Prepared> {
    const { op } = change;
    const { sides, otherId } = o;
    let { critical } = o;
    // (a marriage that ended by a death, for one)
    const death = how.death || (await tellsOfDeath(user, personId, op));
    const at = new Date(nowMs).toISOString();
    const approvers: Approver[] = [];
    for (const side of sides) {
      const w = await whoApproves(db, snap, side);
      // a side nobody can answer for is an administrator's
      if (w.needs === 'admin') critical = true;
      for (const a of w.approvers) approvers.push({ ...a, side, ...(a.personId === user.personId ? { by: user.sub, at } : {}) });
    }
    if (user.linkStatus !== 'confirmed') critical = true;
    if (death || o.quiet) {
      critical = true;
      approvers.length = 0;
    }
    const statementOnly = change.sources.length > 0 && change.sources.every((r) => r.kind === 'self' || (r.kind === 'existing' && snap.sourceByN.get(r.n)?.kind === FAMILY_STATEMENT_KIND));
    // "I know this myself" is enough from one of the two people when the other agrees; otherwise it is to be verified
    const otherAnswers = otherId !== null && approvers.some((a) => a.side === otherId && a.personId !== user.personId);
    const unverified = statementOnly && !(sides.includes(user.personId as string) && otherAnswers);
    const waitingHere = Number((await db.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.suggestion WHERE kind = 'profile' AND status = 'pending' AND hidden_at IS NULL AND author_id = $1 AND person_id = $2 AND batch_id IS NULL", [user.sub, personId]))[0]?.n ?? 0);
    if (!how.inSet && waitingHere >= WAITING_PER_PERSON) return refuse(429, 'too_many_pending', `You have ${WAITING_PER_PERSON} changes to this page waiting already. Wait for some to be decided.`);
    if (!how.inSet && !how.toCome && !(await allowToday(deps.kv, user.sub, 'profile-others', OTHERS_CHANGES_PER_DAY, nowMs))) return refuse(429, 'too_many_changes', 'That is a great many changes to other pages for one day. Carry on tomorrow.');
    const authorName = authorNameOf(user, snap);
    const ctxFor = (suggestionId: string): ApplyContext => ({ personId, role: 'admin', authorPersonId: user.personId, accountId: user.sub, authorName, at, suggestionId, sourceOptional: false, inSet: how.inSet, unsaid: true });
    await db.tx(async (q) => {
      const checked = await planProfileChange(q, new Plan(), snap, change, ctxFor('check'));
      if (how.inSet) {
        if (checked.noop) refuse(400, 'nothing_changes', NOTHING_CHANGES);
        return;
      }
      const wanted = new Set(targetsOf(op));
      for (const r of await q.query<Row>("SELECT proposed FROM fh.suggestion WHERE kind = 'profile' AND status = 'pending' AND hidden_at IS NULL AND author_id = $1 AND person_id = $2", [user.sub, personId])) {
        const other = isPlainObject(r.proposed) && isPlainObject(r.proposed.change) ? (r.proposed.change as unknown as ProfileChange) : null;
        if (other && targetsOf(other.op).some((t) => wanted.has(t))) refuse(409, 'already_pending', `A change of yours to this ${o.meta.link ? 'link' : 'entry'} is waiting already. Withdraw it first to send another.`);
      }
    });
    const agreed = !critical && allSettled(approvers, personId) && how.via === 'web';
    return { would: [agreed ? { op, outcome: 'applied' } : { op, outcome: 'waiting', needs: needsNow(approvers, personId) }], commit: async (c) => {
      const applyNow = agreed && !c.hold;
      const names = namesFor(snap, personId);
      const stored = await deps.suggestions.create(
        user,
        { personId, kind: 'profile', summary: summaryOf(op, names), details: change.note ?? '', sources: sourceProjection(change.sources, authorName, snap) },
        {
          via: how.via,
          ...(c.batchId ? { batchId: c.batchId } : {}),
          profile: {
            change: change as unknown as Record<string, unknown>,
            approvals: approvers,
            otherPersonId: otherId,
            meta: { critical, unverified, ...o.meta, ...(death ? { deathReport: true } : {}) },
            ...(applyNow
              ? {
                  decidedRole: 'members' as const,
                  apply: async (q: Queryable, suggestionId: string) => {
                    const plan = new Plan();
                    const out = await planProfileChange(q, plan, snap, change, ctxFor(suggestionId));
                    plan.reasonForAll(`Proposed by account ${user.sub}, for ${sides.length > 2 ? 'everyone it concerns' : 'both people of the link'}.`);
                    await plan.applyIn(q, { actor: actorOf(user), nowMs, bumpTree: 'if-moved' });
                    return { fields: out.fields, sources: out.sources, made: out.made, noop: out.noop, shown: out.shown };
                  },
                }
              : {}),
          },
        },
      );
      const view = viewOf((await db.query<Row>('SELECT * FROM fh.suggestion WHERE id = $1', [stored.id]))[0], user, snap);
      if (!how.inSet) tree.invalidate();
      deps.log?.(o.meta.link ? 'profile_link_proposed' : 'profile_shared_proposed', { op: op.op, ...('relation' in op ? { relation: op.relation } : {}), critical, applied: applyNow, sides: sides.length, via: how.via });
      if (applyNow) {
        await noticeLinkAgreed(user.sub, personId, stored.id);
        return { applied: true, change: view, ...(how.inSet ? {} : { profile: (await get(user, personId, how.hand)) ?? undefined }) };
      }
      // the people of each side who have not agreed hear of it once
      const unsettled = unsettledSides(approvers, personId);
      await tellApprovers(approvers.filter((a) => unsettled.includes(sideOf(a, personId))), authorName, summaryOf(op, names), c.asked);
      return { applied: false, change: view };
    } };
  }

  /**
   * `picture-add`: the upload is checked and re-encoded as every picture is (core/story.ts), stored waiting
   * and tagged with the person. An administrator's is on the site at once; anyone else's waits for an
   * administrator, and nobody else can open it until it is kept.
   */
  async function addPicture(user: SessionUser, personId: string, change: ProfileChange, snap: Snapshot, role: 'self' | 'admin' | 'member' | 'other', nowMs: number, how: Sending): Promise<Prepared> {
    const op = change.op as Extract<LifeOp, { op: 'picture-add' }>;
    const mine = user.personId === personId;
    const { blobs } = deps;
    const images = imagesFor(how);
    if (!images || !blobs) return refuse(503, 'unavailable', 'Pictures cannot be added at the moment.');
    if (op.asPortrait && !user.isAdmin && !mine && !atOnce) return refuse(400, 'invalid_change', 'The profile picture is chosen by the person themselves or an administrator.');
    if ((await db.query("SELECT 1 FROM fh.hidden_field WHERE person_id = $1 AND field = 'media'", [personId])).length) return refuse(400, 'invalid_change', 'Pictures are not offered on this page.');
    const inIt = [...new Set([personId, ...picturePeople(op.people ?? [], (id) => snap.index.pos.has(id))])];
    if (!isConfirmed(user) && inIt.length > 1) return refuse(403, 'link_unconfirmed', 'You can say who else is in a picture once an administrator has confirmed who you are.');
    const byMember = how.hand && (!user.isAdmin || how.via === 'mcp');
    // by hand: on the page of somebody with an account it waits for them (and for anybody else in it who has one);
    // on any other it shows at once, and whoever in it has an account is asked about their name on it
    const holders = byMember ? await holdersAmong(db, user, inIt) : [];
    const pageAsked = holders.includes(personId);
    const later = pageAsked ? [] : holders;
    const people = inIt.filter((id) => !later.includes(id));
    const asked = pageAsked ? await askedAbout(db, snap, holders) : [];
    const upload = how.toCome ? null : await findPictureUpload({ db, blobs }, user.sub, op.uploadId, refuse);
    if (!user.isAdmin) {
      if (!how.inSet && !mine && Number((await db.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.suggestion WHERE kind = 'profile' AND status = 'pending' AND hidden_at IS NULL AND author_id = $1 AND person_id = $2 AND batch_id IS NULL", [user.sub, personId]))[0]?.n ?? 0) >= WAITING_PER_PERSON) return refuse(429, 'too_many_pending', `You have ${WAITING_PER_PERSON} changes to this page waiting already. Wait for some to be decided.`);
      if (!how.inSet && !how.toCome && !(await allowToday(deps.kv, user.sub, mine ? 'profile-own' : 'profile-others', mine ? OWN_CHANGES_PER_DAY : OTHERS_CHANGES_PER_DAY, nowMs))) return refuse(429, 'too_many_changes', 'That is a great many changes for one day. Carry on tomorrow.');
      if (Number((await db.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.media WHERE contributed_by = $1 AND origin = 'self'", [user.sub]))[0].n) >= MAX_STORY_PICTURES) return refuse(429, 'too_many', 'That is a great many pictures. Remove some first.');
    }
    // a picture sent through an assistant waits, an administrator's too: it is stored as any waiting picture is
    const applies = byMember ? !pageAsked : user.isAdmin && how.via === 'web';
    let picture: Awaited<ReturnType<typeof preparePicture>>;
    let made = false;
    // re-encoding uses the upload up: it is done once everything that may be refused has been looked at
    return { would: [applies ? { op, outcome: 'applied' } : { op, outcome: 'waiting', needs: needsNow(asked, personId) }], ready: async () => {
        picture = await preparePicture({ db, images }, upload ?? refuse(400, 'invalid_upload', 'That upload could not be found. Choose the picture again.'), undefined as Crop | undefined, refuse);
        made = true;
    }, undo: async () => {
        // read, and not stored after all: another change of its set was refused
        if (made) for (const key of [picture.imageKey, picture.avatarKey]) await blobs.remove(key);
    }, commit: async (c) => {
      const { uploadId, mediaId: _sent, asPortrait, op: _op, people: _people, ...words } = op;
      const mediaId = await storeWaitingPicture(db, people, { ...picture, uploadId }, words, { accountId: user.sub, origin: applies && !byMember ? 'admin' : 'self', nowMs, portrait: asPortrait === true });
      made = false; // its files are the stored picture's now
      const { people: _named, ...bare } = op;
      const sent: ProfileChange = { ...change, op: { ...bare, mediaId, ...(people.length > 1 ? { people: people.slice(1) } : {}) } };
      const authorName = authorNameOf(user, snap);
      const at = new Date(nowMs).toISOString();
      const decidedRole = mine ? ('self' as const) : user.isAdmin ? ('admin' as const) : ('member' as const);
      let id: string;
      try {
        const stored = await deps.suggestions.create(
          user,
          { personId, kind: 'profile', summary: summaryOf(sent.op), details: change.note ?? '', sources: sourceProjection(change.sources, authorName, snap) },
          {
            via: how.via,
            ...(c.batchId ? { batchId: c.batchId } : {}),
            profile: {
              change: sent as unknown as Record<string, unknown>,
              ...(applies
                ? {
                    decidedRole,
                    apply: async (q: Queryable, suggestionId: string) => {
                      const plan = new Plan();
                      const out = await planProfileChange(q, plan, snap, sent, { personId, role: role === 'self' ? 'self' : 'admin', authorPersonId: user.personId, accountId: user.sub, authorName, at, suggestionId, byAdmin: user.isAdmin, sourceOptional: true });
                      await plan.applyIn(q, { actor: actorOf(user), nowMs, bumpTree: 'if-moved' });
                      return { fields: out.fields, sources: out.sources, made: out.made, noop: out.noop, shown: out.shown };
                    },
                  }
                : { ...(asked.length ? { approvals: asked } : {}), meta: { ...(pageAsked ? pictureMeta(asked, holders) : { critical: true }), ...(how.death ? { deathReport: true } : {}) } }),
            },
          },
        );
        id = stored.id;
      } catch (e) {
        // nothing points at the picture: it does not stay
        await discardWaitingPicture(db, blobs, mediaId);
        throw e;
      }
      if (!how.inSet || later.length) tree.invalidate();
      await askInPicture(user, later.map((id) => ({ mediaId, personId: id })));
      if (asked.length) await tellApprovers(asked, authorName, summaryOf(sent.op), c.asked);
      deps.log?.('profile_picture_added', { applied: applies, portrait: asPortrait === true, width: picture.width, height: picture.height });
      const view = viewOf((await db.query<Row>('SELECT * FROM fh.suggestion WHERE id = $1', [id]))[0], user, snap);
      return applies ? { applied: true, change: view, ...(how.inSet ? {} : { profile: (await get(user, personId, how.hand)) ?? undefined }) } : { applied: false, change: view };
    } };
  }

  /** Asks each of these people about their name on a picture that is in the record by now: they have an account, so it is theirs to agree to. */
  async function askInPicture(user: SessionUser, who: readonly { mediaId: string; personId: string }[]): Promise<void> {
    for (const w of who) {
      try {
        await deps.tags?.change(user, { op: 'add', ...w });
      } catch (e) {
        // (the picture is there, and can be tagged from its own page)
        deps.log?.('picture_person_not_asked', { reason: e instanceof Error ? e.name : 'unknown' });
      }
    }
  }

  /** "Kit changed their own page": one notice a day per member, for the administrators (nothing is emailed). */
  async function noticeApplied(user: SessionUser, personId: string): Promise<void> {
    const at = new Date(now()).toISOString();
    const id = `profile-applied-${user.sub}-${at.slice(0, 10)}`;
    try {
      await deps.docs.put('admin-notice', id, { id, at, type: 'profile-applied', accountId: user.sub, personId });
    } catch (e) {
      deps.log?.('profile_notice_failed', { reason: e instanceof Error ? e.name : 'unknown' });
    }
  }

  /** The person without a link (`addPerson`). */
  async function addAlone(user: SessionUser, body: Record<string, unknown>, how: Sending, setId?: string, dry = false): Promise<Sent> {
    // as for any change about someone else: an administrator has confirmed who is asking
    if (!isConfirmed(user)) return refuse(403, 'link_unconfirmed', OWN_PAGE_ONLY);
    const applies = user.isAdmin || how.hand;
    let person: NewPersonProposal;
    try {
      const { relative: _r, ...np } = validateNewPerson(body);
      person = np;
    } catch (e) {
      if (e instanceof TagError) return invalid(e.message.replace(/^newPerson\.?/, ''));
      throw e;
    }
    const nowMs = now();
    const snap = await tree.get();
    const change: ProfileChange = { op: { op: 'person-add', person, ...(body.allowDuplicate === true ? { allowDuplicate: true as const } : {}) }, sources: sourceRefs(body.sources, undefined, how.via === 'mcp') };
    const cites = how.via === 'mcp' ? await cite(user, '', change, snap, nowMs, how) : null;
    if (cites?.cited) change.cited = cites.cited;
    if (body.allowDuplicate !== true) {
      try {
        await refuseNamesake(db, snap, person);
      } catch (e) {
        if (e instanceof TagError) return refuse(e.status, e.code, e.message.replace('Tag that person instead', 'Choose that person instead'), e.extra);
        throw e;
      }
    }
    const authorName = authorNameOf(user, snap);
    const at = new Date(nowMs).toISOString();
    const ctxFor = (suggestionId: string): ApplyContext => ({ personId: '', role: 'admin', authorPersonId: user.personId, accountId: user.sub, authorName, at, suggestionId, byAdmin: user.isAdmin, sourceOptional: true, inSet: how.inSet });
    if (!user.isAdmin) {
      if (!dry && !how.inSet && !(await allowToday(deps.kv, user.sub, 'profile-others', OTHERS_CHANGES_PER_DAY, nowMs))) return refuse(429, 'too_many_changes', 'That is a great many changes for one day. Carry on tomorrow.');
      // what waits is checked now (and again when it is decided)
      await db.tx(async (q) => {
        await planProfileChange(q, new Plan(), snap, change, ctxFor('check'));
      });
    }
    const unverified = change.sources.every((r) => r.kind === 'self');
    if (cites) await lookAtSources(user, snap, [{ cites }]);
    const warnings = cites ? warned(snap, { cites }) : [];
    if (dry) return { applied: applies, change: dryView(summaryOf(change.op), applies ? undefined : 'admin'), ...(warnings.length ? { warnings } : {}) };
    const stored = await deps.suggestions.create(
      user,
      { personId: null, kind: 'profile', summary: summaryOf(change.op), details: person.note ?? '', sources: sourceProjection(change.sources, authorName, snap) },
      {
        via: how.via,
        ...(setId ? { batchId: setId } : {}),
        profile: {
          change: change as unknown as Record<string, unknown>,
          ...(applies
            ? {
                decidedRole: user.isAdmin ? ('admin' as const) : ('member' as const),
                apply: async (q: Queryable, suggestionId: string) => {
                  const plan = new Plan();
                  const out = await planProfileChange(q, plan, snap, change, ctxFor(suggestionId));
                  await plan.applyIn(q, { actor: actorOf(user), nowMs, bumpTree: 'if-moved' });
                  return { fields: out.fields, sources: out.sources, made: out.made, noop: out.noop, shown: out.shown };
                },
              }
            : { meta: { critical: true, unverified } }),
        },
      },
    );
    tree.invalidate();
    deps.log?.('profile_person_added', { applied: applies, sources: change.sources.length, via: how.via });
    const row = (await db.query<Row>('SELECT * FROM fh.suggestion WHERE id = $1', [stored.id]))[0];
    const view = viewOf(row, user, snap);
    if (!applies) return { applied: false, change: view, ...(warnings.length ? { warnings } : {}) };
    const made = (row.proposed as { applied?: { made?: string[] } } | undefined)?.applied?.made?.[0];
    return { applied: true, change: view, ...(warnings.length ? { warnings } : {}), ...(made ? { personId: made, person: briefById(await tree.get(), made) } : {}) };
  }

  /**
   * `look`, for a change whose life story is checked first and may bring new pictures (`sentPictures`,
   * core/story-pictures.ts). They are stored waiting by `ready`; until then the text names each upload.
   */
  async function prepare(user: SessionUser, personId: string, given: ProfileChange, snap: Snapshot, nowMs: number, how: Sending, sentPictures?: unknown): Promise<Prepared> {
    if (how.via !== 'mcp') return prepareAs(user, personId, given, snap, nowMs, how, sentPictures);
    const change = await cite(user, personId, given, snap, nowMs, how);
    return { ...(await prepareAs(user, personId, change, snap, nowMs, how, sentPictures)), cites: { sources: change.sources, ...(change.cited ? { cited: change.cited } : {}) } };
  }

  async function prepareAs(user: SessionUser, personId: string, change: ProfileChange, snap: Snapshot, nowMs: number, how: Sending, sentPictures?: unknown): Promise<Prepared> {
    const text = change.op.op === 'fields' ? change.op.fields.narrative : undefined;
    if (!text) {
      if (Array.isArray(sentPictures) && sentPictures.length) return invalid('pictures go with a change of the life story (fields.narrative) that shows them.');
      return look(user, personId, change, snap, nowMs, how, { final: (c) => c, used: () => {} });
    }
    // by hand on a page that is nobody's to ask about, whoever in a new picture has an account is asked once it is there
    const stripping = how.hand && !user.isAdmin && !(await holdersAmong(db, user, [personId])).length;
    // (an administrator's that comes through an assistant is stored as a member's is, for it waits like one)
    let pictures: SentPictures | null = deps.blobs ? await readStoryPictures({ db, blobs: deps.blobs, images: imagesFor(how), now: () => nowMs, toCome: how.toCome, ...(stripping ? { asks: (people: readonly string[]) => holdersAmong(db, user, people) } : {}) }, how.via === 'mcp' ? { ...user, isAdmin: false } : user, snap, { markdown: text, pictures: sentPictures }, personId) : null;
    if (!pictures?.ids.size) pictures = null;
    const withStory = (c: ProfileChange, narrative: string, made?: DraftPicture[]): ProfileChange => (c.op.op === 'fields' && c.op.fields.narrative ? { ...c, op: { ...c.op, fields: { ...c.op.fields, narrative } }, ...(made ? { pictures: made } : {}) } : c);
    const looked = withStory(change, pictures?.markdown ?? text, pictures ? [...pictures.ids].map((id) => ({ id })) : undefined);
    checkLifeStory((looked.op as { fields: ProfileFields }).fields.narrative as string, snap, looked);
    let stored: Awaited<ReturnType<SentPictures['store']>> | null = null;
    let used = false;
    const prepared = await look(user, personId, looked, snap, nowMs, how, { final: (c) => (stored ? withStory(c, stored.markdown, stored.pictures) : c), used: () => { used = true; }, people: pictures?.people ?? [] });
    if (!pictures) return prepared;
    if (!isConfirmed(user) && (pictures.people ?? []).some((p) => p !== user.personId)) return refuse(403, 'link_unconfirmed', 'You can say who else is in a picture once an administrator has confirmed who you are.');
    const { store, drop } = pictures;
    const commit: Prepared['commit'] = async (c) => {
      const sent = await prepared.commit(c);
      const asks = stored?.asks ?? [];
      if (sent.applied && asks.length) {
        tree.invalidate();
        await askInPicture(user, asks);
      }
      return sent;
    };
    return { ...prepared, commit, ready: async () => { stored = await store(); }, undo: async () => { if (!used) await drop(); } };
  }

  /**
   * Looks at one change to `personId`'s page and says how it can be taken: who may, who is asked, what
   * applies at once, whether it can be planned against the page as it is. Refuses (ProfileError) or answers
   * with what stores it. `user` is who acts (`acting`), `given` a change that `validateProfileChange` has read.
   */
  async function look(user: SessionUser, personId: string, given: ProfileChange, snap: Snapshot, nowMs: number, how: Sending, pictured: Pictured): Promise<Prepared> {
    const takes = (how.via === 'mcp' || how.inSet) && (await takesOut(db, snap, given, { personId, role: 'admin', authorPersonId: user.personId, accountId: user.sub, authorName: '', at: new Date(nowMs).toISOString(), suggestionId: null, sourceOptional: true, inSet: how.inSet }));
    return { ...(await lookAt(user, personId, given, snap, nowMs, how, pictured, takes)), takes };
  }

  async function lookAt(user: SessionUser, personId: string, given: ProfileChange, snap: Snapshot, nowMs: number, how: Sending, pictured: Pictured, takes: boolean): Promise<Prepared> {
    let change = given;
    // as a member's own hand does it (an administrator's on the site just edits; their assistant, let make changes, asks as a member's does)
    const byMember = how.hand && (!user.isAdmin || how.via === 'mcp');
    const approval = user.personId !== personId && !user.isAdmin && !how.hand ? await whoApproves(db, snap, personId) : null;
    const can = authority(user, personId, how.hand, approval);
    if (can.why === 'link_unconfirmed' && user.personId !== personId) return refuse(403, 'link_unconfirmed', OWN_PAGE_ONLY);
    if (!can.edit || !can.role) return refuse(403, 'not_own_page', 'This page cannot be changed by you.');
    refuseAdminOnly(change.op, user);
    if (how.via === 'mcp' && statesSomething(change.op) && !change.sources.length) return refuse(400, 'source_required', neededWords(change.op));
    if (can.role === 'member' && memberNeedsSource(change.op) && !change.sources.length) return refuse(400, 'source_required', SOURCE_REQUIRED);
    if (byMember && !user.isAdmin) await refuseByHand(db, user, personId, change);
    // an administrator's assistant asks for a removal (of an entry, or of a part of one), and an administrator on the site decides it
    const held = how.via === 'mcp' && user.isAdmin && !how.hand && (takes || isPicture(change.op) || !!change.pictures?.length);
    if (how.via === 'mcp') await refuseNamedOutOfScope(user, personId, change.op, snap);
    if (change.op.op === 'picture-add') return addPicture(user, personId, change, snap, can.role, nowMs, how);
    // what an entry is and who else it is about, from the record (404 when it is not on this page)
    if (isLifeOp(change.op)) {
      const op = await prepareLifeOp(db, snap, personId, change.op, { sub: user.sub, isAdmin: user.isAdmin });
      change = { ...change, op };
      const others = sharedWith(op);
      // (what others are part of, or somebody else put there, is not theirs to change yet: `onlyOwn` of the page's facts)
      if (how.hand && !isConfirmed(user) && ('mediaId' in op ? !(await db.query("SELECT 1 FROM fh.media WHERE id = $1 AND origin = 'self' AND contributed_by = $2", [op.mediaId, user.sub])).length : !!op.others?.length || op.op.startsWith('battle-'))) return refuse(403, 'link_unconfirmed', OWN_PAGE_ONLY);
      if (byMember && lifeNeedsSource(op) && !change.sources.length) return refuse(400, 'source_required', SOURCE_REQUIRED);
      if (others.length && !user.isAdmin && !how.hand) {
        if (lifeNeedsSource(op) && !change.sources.length) return refuse(400, 'source_required', SOURCE_REQUIRED);
        return proposeToSides(user, personId, change, snap, nowMs, how, { sides: [personId, ...others], critical: await lifeNeedsAdmin(db, personId, op, user.sub, (ns) => documented(ns, (n) => snap.sourceByN.get(n)?.kind)), otherId: others[0], meta: { shared: true, people: [personId, ...others] } });
      }
    }
    // a brother or sister is added as a child of parents on record: which ones is settled as the change is sent
    if (change.op.op === 'connection-add') {
      change = { ...change, op: await prepareConnection(db, snap, personId, change.op) };
      // (those parents are named by it now)
      if (how.via === 'mcp') await refuseNamedOutOfScope(user, personId, change.op, snap);
    }
    // a family link is about two people: each is asked, whoever proposes it (an administrator just edits)
    // … nor is anybody asked about what is done by hand, except where links are hidden: that goes to an administrator, whether there is one in its way or not
    if (change.op.op.startsWith('connection-') && !user.isAdmin) {
      if (can.why === 'link_unconfirmed' && user.personId !== personId) return refuse(403, 'link_unconfirmed', OWN_PAGE_ONLY);
      if (!how.hand || linksHiddenNear(snap.hidden, personId, change.op as ConnectionOp)) return proposeLink(user, personId, change, snap, nowMs, how);
      if (change.op.op !== 'connection-remove' && !change.sources.length) return refuse(400, 'source_required', SOURCE_REQUIRED);
    }
    if ((user.isAdmin || how.hand) && change.op.op === 'connection-add' && 'newPerson' in change.op.other && change.op.allowDuplicate !== true) {
      try {
        await refuseNamesake(db, snap, change.op.other.newPerson);
      } catch (e) {
        if (e instanceof TagError) return refuse(e.status, e.code, e.message.replace('Tag that person instead', 'Choose that person instead (other.personId)'), e.extra);
        throw e;
      }
    }
    if (can.role === 'other' && approval) return propose(user, personId, change, snap, approval, can.parent === true, nowMs, how, pictured);
    // an administrator just edits; About stays the person's own words: an administrator may empty it, for a reason, but not write it
    if (user.isAdmin && user.personId !== personId && change.op.op === 'fields' && 'about' in change.op.fields) {
      if (change.op.fields.about !== null) return refuse(400, 'invalid_change', 'About is only ever the person\'s own words. An administrator may empty it (with a reason in note), not write it.');
      if (!change.note || change.note.length < REASON_MIN) return refuse(400, 'reason_required', 'Say why About is being emptied (in note). The reason is kept.');
    }
    // nothing sent through an assistant applies at once, unless it acts as the administrator (and then no removal and no picture)
    const mayApply = can.outcome === 'at-once' && (how.via === 'web' || user.isAdmin || how.hand) && !held;
    // a picture that would show on the page of somebody with an account is theirs, or an administrator's, to agree to: as one piece with what came with it
    const holders = byMember && (change.op.op === 'portrait' || change.pictures?.length) && (await holdersAmong(db, user, [personId])).length ? await holdersAmong(db, user, [personId, ...(pictured.people ?? [])]) : [];
    const asked = await askedAbout(db, snap, holders);
    // a member's own page, where not everything of theirs applies by hand: new information applies at once, a change to a critical piece waits (rule 1)
    const parts = holders.length ? { now: null, later: change, report: null } : mayApply && !user.isAdmin && !how.hand ? await splitByRule(personId, change, snap, user.sub) : mayApply ? { now: change, later: null, report: null } : { now: null, later: change, report: null };
    // a report of a death needs a source (a link to a death record, a written citation; "I know this myself" is marked to be checked)
    if (parts.report && !change.sources.length) return refuse(400, 'source_required', 'Say how you know of the death: a link to a death record online (a certificate, an obituary, a burial register, a memorial page), or where it is written.');
    if (!how.inSet && !how.toCome && (parts.now || holders.length) && !user.isAdmin && !(await allowToday(deps.kv, user.sub, can.role === 'self' ? 'profile-own' : 'profile-others', can.role === 'self' ? OWN_CHANGES_PER_DAY : OTHERS_CHANGES_PER_DAY, nowMs))) {
      return refuse(429, 'too_many_changes', 'That is a great many changes for one day. Carry on tomorrow.');
    }
    const authorName = authorNameOf(user, snap);
    const at = new Date(nowMs).toISOString();
    const ctxFor = (suggestionId: string): ApplyContext => ({ personId, role: can.role === 'self' ? 'self' : 'admin', authorPersonId: user.personId, accountId: user.sub, authorName, at, suggestionId, byAdmin: user.isAdmin, sourceOptional: user.isAdmin && how.via === 'web', inSet: how.inSet, ...(byMember && change.op.op.startsWith('connection-') ? { unsaid: true as const } : {}), ...(suggestionId === 'check' ? { check: true as const } : {}) });
    const later = parts.later;
    const report = parts.report;
    const unverified = change.sources.length > 0 && change.sources.every((r) => r.kind === 'self' || (r.kind === 'existing' && snap.sourceByN.get(r.n)?.kind === FAMILY_STATEMENT_KIND));
    // (of a set, what applies at once is checked first too: nothing is written unless all of it can be taken)
    for (const waits of [later, report, how.inSet ? parts.now : null]) {
      if (!waits) continue;
      // what waits is checked now against the page as it is (it is checked again when it is decided)
      await db.tx(async (q) => {
        const dry = new Plan();
        const checked = await planProfileChange(q, dry, snap, waits, ctxFor('check'));
        if (how.inSet) {
          if (checked.noop) refuse(400, 'nothing_changes', NOTHING_CHANGES);
          return;
        }
        const mine = await q.query<Row>("SELECT proposed FROM fh.suggestion WHERE kind = 'profile' AND status = 'pending' AND hidden_at IS NULL AND author_id = $1 AND person_id = $2", [user.sub, personId]);
        const wanted = new Set(targetsOf(waits.op));
        for (const r of mine) {
          const other = isPlainObject(r.proposed) && isPlainObject(r.proposed.change) ? (r.proposed.change as unknown as ProfileChange) : null;
          if (other && targetsOf(other.op).some((t) => wanted.has(t))) refuse(409, 'already_pending', 'A change of yours to this part of the page is waiting already. Withdraw it first to send another.');
        }
      });
    }
    const would: Prepared['would'] = [...(parts.now ? [{ op: parts.now.op, outcome: 'applied' as const }] : []), ...[later, report].flatMap((c) => (c ? [{ op: c.op, outcome: 'waiting' as const, needs: needsNow(asked, personId) }] : []))];
    return { would, commit: async (o) => {
      const store = async (sent: ProfileChange, apply: boolean, meta?: Record<string, unknown>, otherPersonId?: string | null): Promise<ChangeView> => {
        const c = pictured.final(sent);
        const stored = await deps.suggestions.create(
          user,
          { personId, kind: 'profile', summary: summaryOf(c.op, namesFor(snap, personId)), details: c.note ?? '', sources: sourceProjection(c.sources, authorName, snap) },
          {
            via: how.via,
            ...(o.batchId ? { batchId: o.batchId } : {}),
            profile: {
              change: c as unknown as Record<string, unknown>,
              ...(otherPersonId ? { otherPersonId } : {}),
              ...(meta ? { meta } : {}),
              ...(asked.length && !apply ? { approvals: asked } : {}),
              ...(apply
                ? {
                    decidedRole: can.role as 'self' | 'admin' | 'member',
                    apply: async (q, suggestionId) => {
                      const plan = new Plan();
                      // a birth parent too many, where one is somebody hidden: to refuse it, or to let it wait, would tell of them. It applies, and the change log says it to the administrators
                      const unsaid = byMember && !user.isAdmin && c.op.op.startsWith('connection-') ? await hiddenInTheWay(q, o.snap ?? snap, personId, c.op as ConnectionOp) : [];
                      const applied = await planProfileChange(q, plan, o.snap ?? snap, c, ctxFor(suggestionId));
                      if (how.hand && !isConfirmed(user) && c.op.op === 'fields') await planKeepCitations(q, plan, personId, [...new Set(applied.fields.flatMap((f) => CITED_AS[f] ?? []))], applied.sources);
                      // an administrator's reason, when they gave one, is kept with every entry
                      if (user.isAdmin && how.via === 'mcp') plan.reasonForAll(`${c.note ? `${c.note} ` : ''}(Made through an assistant of account ${user.sub}.)`);
                      else if (user.isAdmin && c.note) plan.reasonForAll(c.note);
                      if (unsaid.length) plan.reasonForAll(unsaid.join(' '));
                      if (how.via === 'mcp' && !how.hand) await refuseTaking(q, plan);
                      await plan.applyIn(q, { actor: actorOf(user), nowMs, bumpTree: 'if-moved' });
                      return { fields: applied.fields, sources: applied.sources, made: applied.made, noop: applied.noop, shown: applied.shown };
                    },
                  }
                : {}),
            },
          },
        );
        if (c.pictures) pictured.used();
        return viewOf((await db.query<Row>('SELECT * FROM fh.suggestion WHERE id = $1', [stored.id]))[0], user, snap);
      };
      // a shared change an administrator makes is on the other pages' history too
      const others = isLifeOp(change.op) ? sharedWith(change.op) : [];
      // and several links made at once are on the history of each page they touch
      const joined = change.op.op === 'connection-add' && (change.op.coParentId || change.op.relation === 'sibling') ? [...new Set([personId, ...(change.op.coParentId ? [change.op.coParentId] : []), ...(change.op.sharedParentIds ?? []), ...(otherOf(change.op) ? [otherOf(change.op) as string] : [])])] : null;
      const sharedMeta = others.length ? { shared: true, people: [personId, ...others] } : joined ? { people: joined } : undefined;
      const applied = parts.now && !o.hold ? await store(parts.now, true, sharedMeta) : null;
      // a person the change made (a family link to someone new): named in the answer, with a small record of them
      let madePerson: { personId: string; person: PersonBrief | null } | null = null;
      if (applied && change.op.op === 'connection-add' && 'newPerson' in change.op.other) {
        const made = (await db.query<Row>('SELECT proposed FROM fh.suggestion WHERE id = $1', [applied.id]))[0]?.proposed as { applied?: { made?: string[] } } | undefined;
        const personMade = made?.applied?.made?.[0];
        if (personMade) madePerson = { personId: personMade, person: briefById(await tree.get(), personMade) };
      }
      const waiting: ChangeView[] = [];
      // who else a held removal is about, so that it is found from their page as well
      const link = held && change.op.op === 'connection-remove' ? change.op.otherId : null;
      const waits = later ?? (o.hold ? parts.now : null);
      if (waits) waiting.push(await store(waits, false, holders.length ? pictureMeta(asked, holders) : mayApply || held ? { critical: true, ...(held || o.hold ? sharedMeta : {}), ...(link ? { link: true } : {}) } : undefined, link));
      if (report) waiting.push(await store(report, false, { critical: true, deathReport: true, unverified }));
      if (asked.length) await tellApprovers(asked, authorName, summaryOf(change.op, namesFor(snap, personId)), o.asked);
      if (!how.inSet) tree.invalidate();
      if (applied && can.role === 'self' && !user.isAdmin) await noticeApplied(user, personId);
      deps.log?.('profile_change', { op: change.op.op, applied: !!applied, waits: waiting.length, role: can.role, sources: change.sources.length, via: how.via });
      if (!applied) return { applied: false, change: waiting[0], ...(waiting.length > 1 ? { waiting: waiting.slice(1) } : {}) };
      return { applied: true, change: applied, ...(how.inSet ? {} : { profile: (await get(user, personId, how.hand)) ?? undefined }), ...(waiting.length ? { waiting } : {}), ...(madePerson ? madePerson : {}) };
    } };
  }

  /** Before anything of a change is read. */
  function settled(user: SessionUser, personId: string): void {
    if (!isId(personId)) refuse(404, 'unknown_person', 'That person is not in the record.');
    if (!user.personId || user.settled === false) refuse(403, 'identity_required', 'Settle who you are in the tree first.');
  }

  /** The record, when the page is in it and may be written about this way. */
  async function pageFor(user: SessionUser, personId: string, how: Sending): Promise<Snapshot> {
    const snap = await tree.get();
    if (!snap.index.pos.has(personId)) return refuse(404, 'unknown_person', 'That person is not in the record.');
    if (how.via === 'mcp') await refuseOutOfScope(user, personId);
    return snap;
  }

  /** A change that was only looked at, for the answer of a dry run. */
  const dryView = (summary: string, needs: Needs | undefined): ChangeView => ({ id: '', summary, ...(needs ? { needs } : {}) }) as unknown as ChangeView;

  async function submit(given: SessionUser, personId: string, body: unknown, opts?: SendOptions, setId?: string): Promise<Sent> {
    const user = acting(given, opts);
    const how: Sending = { via: opts?.via ?? 'web', hand: byHand(given, opts), inSet: setId !== undefined, until: opts?.until, ...(opts?.dryRun ? { toCome: true } : {}) };
    const nowMs = now();
    settled(user, personId);
    // through an assistant a removal always says why: someone on the site decides it
    const change = validateProfileChange(body, nowMs, { admin: user.isAdmin && how.via === 'web', assistant: how.via === 'mcp' });
    const prepared = await prepare(user, personId, change, await pageFor(user, personId, how), nowMs, how, isPlainObject(body) ? body.pictures : undefined);
    const snap = await tree.get();
    await lookAtSources(user, snap, [prepared]);
    const warnings = warned(snap, prepared);
    if (opts?.dryRun) return { applied: prepared.would.every((w) => w.outcome === 'applied'), change: dryView(summaryOf(change.op, namesFor(snap, personId)), prepared.would.find((w) => w.needs)?.needs), ...(warnings.length ? { warnings } : {}) };
    try {
      await prepared.ready?.();
      return { ...(await prepared.commit(setId ? { batchId: setId } : {})), ...(warnings.length ? { warnings } : {}) };
    } catch (e) {
      await prepared.undo?.();
      throw e;
    }
  }

  // -------------------------------------------------------------------------------------------
  // change sets
  // -------------------------------------------------------------------------------------------

  /** A change as it was sent, with the page's values where it does not say what it saw. */
  async function withWas(snap: Snapshot, personId: string, raw: unknown, current: CurrentFields): Promise<unknown> {
    if (!isPlainObject(raw) || !isPlainObject(raw.op)) return raw;
    const op = raw.op;
    const filled = (was: unknown) => ({ ...raw, op: { ...op, was } });
    if (op.op === 'fields' && isPlainObject(op.fields)) return filled({ ...Object.fromEntries(Object.keys(op.fields).map((k) => [k, fieldNow(current, k)])), ...(isPlainObject(op.was) ? op.was : {}) });
    if (op.was !== undefined) return raw;
    const gone = (what: string): never => refuse(404, 'not_found', `There is no such ${what} on this page.`);
    switch (op.op) {
      case 'paragraph-edit':
      case 'paragraph-remove':
        return filled(current.bio[typeof op.index === 'number' ? op.index : -1] ?? gone('paragraph'));
      case 'life-edit': {
        const line = (await lifeRows(db, personId, { sub: '', isAdmin: true })).find((l) => l.item.id === op.id);
        return filled(line ? lineValue(line.item) : gone('line of the life'));
      }
      case 'connection-edit': {
        const link = (await connectionsOf(db, personId)).find((c) => c.relation === op.relation && c.otherId === op.otherId);
        return filled(link ? linkValue(link) : gone('link'));
      }
      case 'journey-edit':
      case 'picture-edit':
      case 'service-edit':
      case 'battle-edit':
        return filled((await lifeValueNow(db, snap, personId, op)) ?? gone(op.op.slice(0, op.op.indexOf('-'))));
      default:
        return raw;
    }
  }

  const setSummary = (v: unknown): string => asText(v, { min: 3, max: 300, noAngles: true }) ?? refuse(400, 'invalid_set', 'Say in a line what the changes are about (summary, 3 to 300 characters).', { errors: [] });

  /** An account's allowance of sets. Counted once the set can be taken (`dry`: looked at, not counted). */
  async function allowSet(user: SessionUser, nowMs: number, dry = false): Promise<void> {
    const waiting = Number((await db.query<{ n: number | string }>("SELECT count(DISTINCT batch_id) AS n FROM fh.suggestion WHERE author_id = $1 AND status = 'pending' AND hidden_at IS NULL AND batch_id IS NOT NULL", [user.sub]))[0]?.n ?? 0);
    if (waiting >= MAX_SETS_WAITING) refuse(429, 'too_many_sets', `You have ${MAX_SETS_WAITING} sets of changes waiting already. Wait for some to be decided.`);
    if (!dry && !(await allowToday(deps.kv, user.sub, 'change-sets', SETS_PER_DAY, nowMs))) refuse(429, 'too_many_sets', `That is ${SETS_PER_DAY} sets of changes today. Carry on tomorrow.`);
  }

  async function writeSet(user: SessionUser, set: { targetKind: SetTargetKind; targetId: string | null; targetName: string | null; summary: string; via: 'web' | 'mcp' }, authorName: string, nowMs: number): Promise<string> {
    const id = `set-${newId(nowMs, '')}`;
    await db.execute('INSERT INTO fh.change_set (id, author_id, author_name, via, target_kind, target_id, target_name, summary, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)', [id, user.sub, authorName, set.via, set.targetKind, set.targetId, set.targetName, set.summary, new Date(nowMs).toISOString()]);
    return id;
  }

  async function openSet(user: SessionUser, input: Parameters<ProfileEditService['openSet']>[1]): Promise<string> {
    if (!user.personId || user.settled === false) return refuse(403, 'identity_required', 'Settle who you are in the tree first.');
    const summary = setSummary(input.summary);
    const snap = await tree.get();
    const id = input.targetId || null;
    if (input.targetKind === 'person') {
      if (!id || !snap.index.pos.has(id)) return refuse(404, 'unknown_person', 'That person is not in the record.');
      if (input.via === 'mcp') await refuseOutOfScope(user, id);
    }
    const known = !id ? null : input.targetKind === 'person' ? briefById(snap, id)?.name : input.targetKind === 'journey' ? snap.journeyById.get(id)?.title : input.targetKind === 'story' ? snap.storyBySlug.get(id)?.title : null;
    const nowMs = now();
    await allowSet(user, nowMs);
    const set = await writeSet(user, { targetKind: input.targetKind, targetId: id, targetName: known ?? (asText(input.targetName, { min: 1, max: 200, noAngles: true }) || null), summary, via: input.via }, authorNameOf(user, snap), nowMs);
    deps.log?.('change_set_opened', { target: input.targetKind, via: input.via });
    return set;
  }

  async function submitSet(given: SessionUser, personId: string, body: unknown, opts: SendOptions & { via: 'web' | 'mcp'; dryRun?: boolean }): Promise<SetResult> {
    const user = acting(given, opts);
    const how: Sending = { via: opts.via, hand: byHand(given, opts), inSet: true, until: opts.until, toCome: opts.dryRun === true && opts.via === 'mcp' };
    const nowMs = now();
    const input = isPlainObject(body) ? body : refuse(400, 'invalid_set', 'Send {summary, changes: [{op, sources?, note?}], sources?}.', { errors: [] });
    const summary = setSummary(input.summary);
    const list = Array.isArray(input.changes) && input.changes.length && input.changes.length <= MAX_SET_CHANGES ? input.changes : refuse(400, 'invalid_set', `A set holds 1 to ${MAX_SET_CHANGES} changes.`, { errors: [] });
    const assistant = how.via === 'mcp';
    const shared = sourceRefs(input.sources, MAX_STORY_SOURCE_REFS, assistant);
    let page: Promise<readonly FactView[]> | undefined;
    if (assistant) how.page = () => (page ??= get(user, personId, how.hand).then((p) => p?.facts ?? []));
    settled(user, personId);
    let snap = await pageFor(user, personId, how);
    if (!user.isAdmin && user.personId !== personId && user.linkStatus !== 'confirmed') return refuse(403, 'link_unconfirmed', OWN_PAGE_ONLY);
    if (how.hand && !user.isAdmin && opts.death === true && (await holdersAmong(db, user, [personId])).length) return refuse(403, 'ask_administrator', deadHolder(briefById(snap, personId)?.name));
    const current = (await currentFields(db, personId)) ?? refuse(404, 'unknown_person', 'That person is not in the record.');
    // a change that says the person has died, and any that rests on the sources of a set that says so, is not theirs to see
    const saying = new Set<unknown>();
    if (!user.isAdmin && !how.hand) for (const x of list) if (isPlainObject(x) && (await tellsOfDeath(user, personId, x.op))) saying.add(x);
    const reports = saying.size > 0 || (opts.death === true && !user.isAdmin && !how.hand && user.personId !== personId);
    // (an assistant's changes name their sources one by one: one that names a source of such a change tells of it as well)
    const telling = new Set((assistant && reports ? [...(opts.deathOn ?? []), ...[...saying].flatMap((x) => sourceRefs((x as { sources?: unknown }).sources, MAX_STORY_SOURCE_REFS))] : []).map(sourceKey));
    const tells = (x: unknown): boolean => telling.size > 0 && isPlainObject(x) && Array.isArray(x.sources) && sourceRefs(x.sources, MAX_STORY_SOURCE_REFS).some((r) => telling.has(sourceKey(r)));
    const howFor = (x: unknown): Sending => (saying.has(x) || tells(x) || (reports && shared.length > 0 && !(isPlainObject(x) && Array.isArray(x.sources) && x.sources.length)) ? { ...how, death: true } : how);
    // what this account has waiting on this page already, from another set or on its own
    const taken = new Set((await db.query<Row>("SELECT proposed FROM fh.suggestion WHERE kind = 'profile' AND status = 'pending' AND hidden_at IS NULL AND author_id = $1 AND person_id = $2", [user.sub, personId])).flatMap((r) => (isPlainObject(r.proposed) && isPlainObject(r.proposed.change) ? targetsOf((r.proposed.change as unknown as ProfileChange).op) : [])).filter((t) => !t.endsWith(':new')));
    const seen = new Map<string, number>();
    const errors: SetError[] = [];
    const ready: { index: number; op: ProfileOp; prepared: Prepared }[] = [];
    for (const [index, raw] of list.entries()) {
      let pieces: ProfileChange[] = [];
      try {
        const change = validateProfileChange(await withWas(snap, personId, raw, current), nowMs, { admin: user.isAdmin && how.via === 'web', shared, assistant });
        pieces = splitPieces(change, current);
        if (!pieces.length) refuse(400, 'nothing_changes', NOTHING_CHANGES);
      } catch (e) {
        errors.push(setError(index, e));
      }
      for (const piece of pieces) {
        try {
          if (targetsOf(piece.op).some((t) => taken.has(t))) refuse(409, 'already_pending', 'A change of yours to this part of the page is waiting already. Withdraw it first to send another.');
          for (const t of settles(piece.op)) {
            // the summary line and the paragraphs are parts of the life story: beside a change of the whole they would undo it
            const clash = seen.get(t) ?? (t === 'field:narrative' ? [...seen].find(([k]) => k === 'field:summary' || k.startsWith('paragraph:'))?.[1] : t === 'field:summary' || t.startsWith('paragraph:') ? seen.get('field:narrative') : undefined);
            if (clash !== undefined) refuse(400, 'duplicate_in_set', `This changes the same part of the page as change ${clash} of the set (counted from 0). Send one of them.`);
            seen.set(t, index);
          }
          ready.push({ index, op: piece.op, prepared: await prepare(user, personId, piece, snap, nowMs, howFor(raw), isPlainObject(raw) && piece.op.op === 'fields' && piece.op.fields.narrative ? raw.pictures : undefined) });
        } catch (e) {
          errors.push(setError(index, e));
        }
      }
    }
    if (!errors.length && ready.length > MAX_SET_ROWS) return refuse(400, 'invalid_set', `These come to ${ready.length} separate changes; a set holds at most ${MAX_SET_ROWS}. Send them in two.`, { errors: [] });
    const refuseAll = (): never => refuse(400, 'invalid_set', `Nothing was sent: ${new Set(errors.map((x) => x.index)).size === 1 ? 'one of the changes cannot be taken as it is. Correct it' : 'some of the changes cannot be taken as they are. Correct them'} and send the set again.`, { errors });
    if (errors.length) return refuseAll();
    const target = { kind: 'person' as const, id: personId, name: briefById(snap, personId)?.name ?? null };
    await allowSet(user, nowMs, opts.dryRun);
    // what applies at once is counted change by change, as it is when it is sent on its own
    const atOnce = user.isAdmin ? 0 : ready.flatMap((r) => r.prepared.would).filter((w) => w.outcome === 'applied').length;
    if (!opts.dryRun && atOnce && !(await allowToday(deps.kv, user.sub, 'profile-own', OWN_CHANGES_PER_DAY, nowMs, atOnce))) return refuse(429, 'too_many_changes', 'That is a great many changes for one day. Carry on tomorrow.');
    await lookAtSources(user, snap, ready.map((r) => r.prepared));
    // (the pieces of one change rest on the same sources: what is to be said of them is said once)
    const told = new Map(ready.flatMap((r) => warned(snap, r.prepared).map((w) => [`${r.index} ${w.message}`, { index: r.index, ...w }] as const)));
    const warnings = told.size ? { warnings: [...told.values()] } : {};
    if (opts.dryRun) {
      const names = namesFor(snap, personId);
      return { set: { id: '', target, summary }, results: ready.flatMap((r) => r.prepared.would.map((w) => ({ index: r.index, outcome: w.outcome, ...(w.needs ? { needs: w.needs } : {}), id: '', summary: summaryOf(w.op, names), takesOut: r.prepared.takes === true }))), ...warnings };
    }
    // the pictures are read at the same time: each is its own run of the image function
    const failed = (await Promise.allSettled(ready.map((r) => r.prepared.ready?.()))).flatMap((r, i) => (r.status === 'rejected' ? [{ index: ready[i].index, reason: r.reason as unknown }] : []));
    if (failed.length) {
      for (const r of ready) await r.prepared.undo?.();
      // (anything but a refusal is thrown on)
      errors.push(...failed.map((f) => setError(f.index, f.reason)));
      return refuseAll();
    }

    const authorName = authorNameOf(user, snap);
    const id = await writeSet(user, { targetKind: 'person', targetId: personId, targetName: target.name, summary, via: how.via }, authorName, nowMs);
    const results: SetResult['results'] = [];
    const asked = new Map<string, string[]>();
    let moved = false;
    for (const r of ready) {
      // a link made just before decides what the next one may be (who descends from whom)
      if (moved) {
        tree.invalidate();
        snap = await tree.get();
        moved = false;
      }
      let sent: Sent;
      let takes = r.prepared.takes === true;
      try {
        sent = await r.prepared.commit({ batchId: id, asked, snap });
      } catch (e) {
        // each was checked against the page as it was: one that no longer goes with those applied before it waits to be looked at
        // (anything but a refusal is thrown on)
        const { code } = setError(r.index, e);
        deps.log?.('change_set_piece_held', { op: r.op.op, code });
        takes ||= code === 'needs_person';
        sent = await r.prepared.commit({ batchId: id, asked, hold: true });
      }
      const say = (v: ChangeView) => ({ id: v.id, summary: v.summary, takesOut: takes });
      if (sent.applied) results.push({ index: r.index, outcome: 'applied', ...say(sent.change) });
      for (const w of sent.applied ? (sent.waiting ?? []) : [sent.change, ...(sent.waiting ?? [])]) results.push({ index: r.index, outcome: 'waiting', ...(w.needs ? { needs: w.needs } : {}), ...say(w) });
      if (sent.applied && r.op.op.startsWith('connection-')) moved = true;
    }
    tree.invalidate();
    // each person asked hears of the set once, and only how many wait for them: never the set's own words (core/notices.ts)
    for (const [person, lines] of asked) {
      const account = (await db.query<{ id: string }>("SELECT id FROM fh.account WHERE person_id = $1 AND status = 'active'", [person]))[0];
      if (account) await tell(account.id, { kind: 'proposed', who: authorName, from: briefById(snap, user.personId as string)?.name, count: lines.length, page: person === personId ? null : target.name });
    }
    deps.log?.('change_set_sent', { via: how.via, asAdmin: how.via === 'mcp' && user.isAdmin, sent: list.length, applied: results.filter((r) => r.outcome === 'applied').length, waiting: results.filter((r) => r.outcome === 'waiting').length });
    return { set: { id, target, summary }, results, ...warnings };
  }

  /** One message to each sender for each set, whatever became of how many of its changes. */
  async function tellSets(decided: readonly DecidedRow[], decider: string, by: DecidedBy): Promise<void> {
    const sets = new Map<string, DecidedRow[]>();
    for (const d of decided) if (d.authorId !== decider) sets.set(d.batchId, [...(sets.get(d.batchId) ?? []), d]);
    for (const [id, rows] of sets) {
      const set = (await db.query<{ summary: string }>('SELECT summary FROM fh.change_set WHERE id = $1', [id]))[0];
      // the same reason given for several is said once
      const notes = new Map<string, number>();
      for (const r of rows) if (r.note) notes.set(r.note, (notes.get(r.note) ?? 0) + 1);
      await tell(rows[0].authorId, { kind: 'set-decided', line: set?.summary ?? rows[0].summary, kept: rows.filter((r) => r.kept).length, declined: rows.filter((r) => !r.kept).length, notes: [...notes].map(([note, about]) => ({ note, about })), by });
    }
  }

  return {
    get: (user, personId) => get(user, personId, byHand(user)),
    tell,
    async approvals(user) {
      const { open, agreed } = await answerable(user);
      const snap = await tree.get();
      const waiting = [...(await describeProfileChanges(db, snap, open, user.sub)), ...(await describeTags(db, snap, open, user.sub))].sort((a, b) => a.id.localeCompare(b.id));
      return { waiting, agreed: await describeProfileChanges(db, snap, agreed, user.sub), count: waiting.length };
    },
    async approvalsWaiting(user) {
      return (await answerable(user)).open.length;
    },
    answer: (user, id, body) => decideAsApprover(user, id, body),
    waitingFor: async (user) => (await answerable(user)).open,
    tellSets,
    tellAsked: (approvers, who, line) => tellApprovers(approvers, who, line),
    askInPicture,

    async answerMany(user, body) {
      const { list, rest } = readDecisions(body);
      const entries = [...list];
      if (rest) {
        const named = new Set(list.map((d) => d.id));
        const all = (await answerable(user)).open.filter((r) => r.batch_id === rest.setId);
        const more = all.filter((r) => !named.has(String(r.id)));
        if (!more.length && !list.length) return refuse(404, 'not_found', 'Nothing of that set is waiting for you.');
        checkReading(rest.reading, all.map((r) => String(r.id)));
        entries.push(...inSentOrder(more).map((r) => ({ id: String(r.id), raw: rest.raw })));
      }
      const told: DecidedRow[] = [];
      const results = await decideInOrder(db, entries, async ({ id, raw }, row) => {
        const batchId = typeof row?.batch_id === 'string' ? row.batch_id : null;
        const decision = raw.decision === 'keep' ? 'approve' : raw.decision === 'decline' ? 'reject' : raw.decision;
        const item = await decideAsApprover(user, id, { ...raw, decision }, batchId !== null);
        if (batchId !== null && item.state !== 'waiting') told.push({ batchId, authorId: String(row?.author_id), summary: item.summary, kept: item.state === 'applied', ...(item.note ? { note: item.note } : {}) });
        return { id, outcome: item.state === 'applied' ? 'applied' : item.state === 'declined' ? 'declined' : 'waiting' };
      });
      await tellSets(told, user.sub, { role: 'member', via: 'web' });
      return results;
    },

    async history(user, personId, cursor) {
      if (!isId(personId)) return null;
      const snap = await tree.get();
      if (!snap.index.pos.has(personId)) return null;
      const mine = await pagesInMyCare(user);
      const care = user.isAdmin || mine.includes(personId);
      const params: unknown[] = [personId, HISTORY_PAGE + 1, onPage(personId)];
      // everything that hides a row is in the WHERE, so that the LIMIT counts only rows that are served
      let where = "kind = 'profile' AND status <> 'pending' AND hidden_at IS NULL AND (person_id = $1 OR other_person_id = $1 OR (proposed ->> 'people') LIKE $3) AND jsonb_typeof(proposed #> '{change,op}') = 'object'";
      if (cursor && /^[0-9a-z]{9,40}$/.test(cursor)) {
        params.push(cursor);
        where += ` AND id < $${params.length}`;
      }
      // other members: what was applied only, without what was turned down or why
      if (!care) where += " AND status = 'approved'";
      // a report that someone has died: administrators (and its sender) only
      if (!user.isAdmin) {
        params.push(user.sub);
        where += ` AND (author_id = $${params.length} OR (proposed -> 'deathReport') IS DISTINCT FROM 'true'::jsonb)`;
      }
      // (what is hidden or was removed is known only from what each row says: more are read until the page is full)
      const rows: Row[] = [];
      for (let after: string | null = null; ; ) {
        const got: Row[] = await db.query<Row>(`SELECT * FROM fh.suggestion WHERE ${where}${after === null ? '' : ` AND id < $${params.length + 1}`} ORDER BY id DESC LIMIT $2`, after === null ? params : [...params, after]);
        rows.push(...(user.isAdmin ? got : await shownChanges(db, got)));
        if (rows.length > HISTORY_PAGE || got.length <= HISTORY_PAGE) break;
        after = String(got[got.length - 1].id);
      }
      const page = rows.slice(0, HISTORY_PAGE);
      const items = await describeProfileChanges(db, snap, page, user.sub, { admin: user.isAdmin });
      if (!care) {
        // reasons stay with those concerned: the sender, and anyone who was asked to decide the change
        const asked = new Set(page.filter((r) => approversOf(r.approvals).some((a) => mine.includes(a.personId))).map((r) => String(r.id)));
        for (const i of items) {
          delete i.note;
          if (!i.by.mine && !asked.has(i.id)) delete i.reason;
        }
      }
      return { changes: items, next: rows.length > HISTORY_PAGE ? String(page[page.length - 1].id) : null };
    },

    async pagesWaiting() {
      const snap = await tree.get();
      const rows = await db.query<Row>("SELECT * FROM fh.suggestion WHERE kind = 'profile' AND status = 'pending' AND hidden_at IS NULL ORDER BY created_at, id LIMIT 2000");
      const who = whoReader(db, snap, true);
      const pages = new Map<string, PageWaiting>();
      for (const r of rows) {
        const proposed = isPlainObject(r.proposed) ? r.proposed : {};
        const change = isPlainObject(proposed.change) ? (proposed.change as unknown as ProfileChange) : null;
        // a change is on every page its review shows it on: its own, and the other people's it is about
        // (someone new on their own has no page yet: `GET /api/admin/review/sets` lists them)
        for (const personId of pagesOf(r)) {
          const page = pages.get(personId) ?? { person: briefById(snap, personId), personId, waiting: 0, from: [], oldest: iso(r.created_at as Date) ?? '', deathReport: false, newPerson: false, forAdmin: 0 };
          page.waiting++;
          const sender = (await who(String(r.author_id))) as Who;
          if (!page.from.some((f) => f.accountId === sender.accountId)) page.from.push(sender);
          if (proposed.deathReport === true) page.deathReport = true;
          if (change && (change.op as ProfileOp).op === 'connection-add' && 'newPerson' in (change.op as Extract<ProfileOp, { op: 'connection-add' }>).other) page.newPerson = true;
          if (needsNow(approversOf(r.approvals), String(r.person_id ?? '')) === 'admin') page.forAdmin++;
          pages.set(personId, page);
        }
      }
      return [...pages.values()].sort((a, b) => a.oldest.localeCompare(b.oldest));
    },

    async addPerson(given, body, opts) {
      const user = acting(given, opts);
      const how: Sending = { via: opts?.via ?? 'web', hand: byHand(given, opts), inSet: opts?.setId !== undefined };
      if (!user.personId || user.settled === false) return refuse(403, 'identity_required', 'Settle who you are in the tree first.');
      if (!isPlainObject(body)) return invalid('Send {name or given and surname, born?, died?, sex?, living?, note?, link?: {relation, personId, kind?}}.');
      const link = body.link;
      if (link === undefined || link === null) return addAlone(user, body, how, opts?.setId, opts?.dryRun === true);
      if (!isPlainObject(link) || !isId(link.personId)) return invalid('link is {relation, personId, kind?}: what the new person is to someone in the tree.');
      const { personId, ...relation } = link;
      // the link is the page's own `connection-add`, so who may, who is asked and what is refused are the same
      const newPerson = Object.fromEntries(['name', ...ALL_NAME_PARTS, 'birthSurname', 'born', 'died', 'sex', 'living', 'note'].flatMap((k) => (body[k] === undefined ? [] : [[k, body[k]]])));
      return submit(given, personId as string, {
        op: { ...relation, op: 'connection-add', other: { newPerson }, ...(body.allowDuplicate === true ? { allowDuplicate: true } : {}), ...(body.allowUnusual === true ? { allowUnusual: true } : {}) },
        sources: body.sources,
      }, opts, opts?.setId);
    },

    submit: (user, personId, body, opts) => submit(user, personId, body, opts),
    submitSet,
    openSet,
  };
}
