/**
 * Suggestions: what signed-in relatives (and their MCP clients) send in, and what an admin decides.
 *
 * Rules enforced here, for every caller and every route (HTTP and MCP use the same service):
 *  - at least one source with a title and a url or a citation;
 *  - the anchor person must exist and must be in research scope (no bypass for admins), unless the
 *    anchor is the caller's own person: what a member sends about themselves needs nobody's consent;
 *  - no anchor only for kinds `story` and `other`, and then nothing may be proposed;
 *  - nothing reaches the record without an admin decision; a patch is validated before it is stored;
 *  - attachments are upload ids of the caller's own, checked by core/uploads.ts before anything is stored.
 *
 * Two kinds carry something an approval publishes as it stands:
 *  - a chapter draft (`kind: "story"` with `story`, core/story-md.ts): approving it publishes the
 *    chapter, the administrator's edited version when the decision carries one;
 *  - a journey (`kind: "journey"` with `journey`, core/journeys.ts): approving it writes the journey
 *    with its travellers, stops and links. Every traveller must be in research scope when it is
 *    sent, as an anchor would have to be;
 *  - a structured record (`kind: "fact"` with `fact: {type, …}`, db/facts.ts): an occupation, a
 *    milestone, a service record or a battle he was at, a name, a record of someone a family
 *    enslaved, a rival value for a fact, or a tie to another person. Everyone it names must be in
 *    research scope; approving it writes the record;
 *  - a picture tag (`kind: "tag"`, made only by the tag routes, core/tags.ts): approving it makes,
 *    moves, removes or replaces the tag, making the person first when it names someone not in the
 *    tree yet (or tagging the person the administrator links instead: core/tag-people.ts). A tag needs
 *    no source (the picture is the evidence) and is not research into a branch, so the scope rule does
 *    not apply to it here (core/tags.ts checks the relative a new person is attached to); an
 *    administrator still decides. Turning one down takes a reason (`note`, 3 to 300 characters): it is
 *    kept on the suggestion, written to the audit trail and emailed to the member.
 *
 * A report on a "Help wanted" action (core/actions.ts) is a suggestion like any other: it comes
 * through `create` with `opts.action`, so every rule above applies to it unchanged.
 *
 * Rows of `fh.suggestion` (attachments in `fh.attachment`). An approval with a patch is ONE
 * transaction: the suggestion is marked decided (only if it is still pending, so one admin wins),
 * the patch becomes real row changes (db/people-writer.ts), each changed record gets a change-log
 * entry linked to the suggestion, and the tree version moves. There is no read-time overlay any more.
 */
import { randomBytes } from 'node:crypto';
import { JOURNEY_SOURCE_BASE as SITE_SOURCE_BASE, SOURCE_SPEC } from '../db/importer';
import { planPeople } from '../db/people-writer';
import { sourceIdOf, sourceRow } from '../db/records';
import type { FactType, ReadFact } from '../db/facts';
import { FACTS, FactError, PROPOSABLE_FACTS, attachSources, factOut, loadFact, newFactId, organizationIndex, planFact, readFact } from '../db/facts';
import { loadJourneyRecords, planJourney } from '../db/journey-writer';
import { followStoryMoves, freeSlug } from '../db/story-moves';
import { draftShown, loadChapter, planPublishStory } from '../db/story-writer';
import type { NewPersonProposal, TagRequest } from '../db/tag-writer';
import { TagError } from '../db/tag-writer';
import { Plan, selectIn } from '../db/sync';
import { loadPeopleFull } from '../db/tree-store';
import type { Db, Queryable, Row } from '../db/types';
import { sqlState } from '../db/types';
import { auditReason, planCopyNote, writeAudit } from './audit';
import { authorNameOf } from './author-name';
import type { StoryContext, StoryDraft } from './blocks';
import { StoryDraftError, slugOf } from './blocks';
import type { Cited, SourceHow, Warning } from './cited';
import { MARK_NEEDED, READ_AS_STORED, SOURCE_NEEDED, beforeTheirTime, beforeWords, ceilingOf, heldTo, shownHow, toldTitle, uncitedIn, warningsOf } from './cited';
import type { SourceChecks } from './source-checks';
import type { DecidedBy } from './notices';
import { SOURCE_KEY_RE, documentDiff, onlyRewords, storyDiff, storyUnchanged, validateStoryDraft } from './story-md';
import type { PlaceHint, ValidatedJourney } from './journeys';
import { JourneyError, journeyContext, validateJourney } from './journeys';
import { patchContext, validatePatch } from './overlays';
import { PatchError, applyOps, peopleOfPatch } from './patch';
import { iso } from './profile';
import { allowToday } from './rate';
import type { KV } from '../ports';
import type { ResearchService } from './research';
import { BRANCH_CLOSED_MESSAGE } from './research';
import { needsPerson, there } from './removals';
import { planKeepPicture } from './profile-life';
import type { DraftPicture } from './story-pictures';
import { draftPictures, dropDraftPictures, shows } from './story-pictures';
import type { NewSource } from './story-sources';
import { bringsSources, newSourcesOf } from './story-sources';
import type { LikelyPerson } from './setup';
import type { Snapshot, TreeService } from './snapshot';
import { briefById } from './snapshot';
import type { ProfileChange, ProfileChangeItem, SourceRef } from './profile-changes';
import { shownChanges } from './hidden-changes';
import { isLiving, recordSaysDied } from './deaths';
import { FAMILY_STATEMENT_KIND, OTHERS_CHANGES_PER_DAY, ProfileError, TAKES_OUT, describeProfileChanges, newPersonIn, pictureMeta, planProfileChange, refuseByHand, refuseTaking, sourceRefs } from './profile-changes';
import type { ConnectionOp } from './profile-links';
import { hiddenInTheWay, linksHiddenNear } from './profile-links';
import type { Approver } from './profile-approvals';
import type { MemberChanges } from './hand';
import { OWN_PAGE_ONLY, actorOf, askedAbout, holdersAmong, isConfirmed } from './hand';
import { candidatesFor, linkedPeople, planTagRequest, refuseNamesake, validateNewPerson } from './tag-people';
import type { Attachment, PatchOp, SessionUser, Source } from './types';
import type { UploadService } from './uploads';
import { LONG_SOURCE, longSource } from './web-files';
import { asHttpUrl, asText, isId, isPlainObject } from './validate';

/** Moved to core/overlays.ts (core/tag-people.ts uses it too); kept here for the modules that import it from here. */
export { patchContext };

export const SUGGESTION_KINDS = ['correction', 'addition', 'new-person', 'photo', 'story', 'journey', 'fact', 'story-pitch', 'other'] as const;
/** `tag` is made by the picture tag routes only, `profile` by the profile routes only; neither can be sent as a suggestion. */
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number] | 'tag' | 'profile';
export const SUGGESTION_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];
/** Kinds that may be sent without an anchor person. */
const UNANCHORED_KINDS: readonly SuggestionKind[] = ['story', 'journey', 'fact', 'story-pitch', 'other'];
/** How long the reason for turning down a picture tag may be. */
export const TAG_REASON_MIN = 3;
export const TAG_REASON_MAX = 300;

/** What `proposed.relation` may say when a suggestion adds a parent. */
export const PARENT_RELATIONS = ['parent', 'step-parent', 'adoptive-parent'] as const;
/** `proposed` keys that mean "this adds a parent" and therefore need `proposed.relation`. */
const PARENT_KEYS = ['parent', 'parents', 'parentId'];

/**
 * What a sender may put in `proposed`: values for a person, by the record's own names or the words for a relative
 * (`born.d` is a part of `born`). Everything else in there is written by the server, for what it has checked: a
 * journey, a record, a chapter and a tag each have a field of their own in the request. The kinds that have one
 * take no values beside it.
 */
const PERSON_VALUES: ReadonlySet<string> = new Set([
  'name', 'given', 'middle', 'surname', 'suffix', 'nickname', 'birthSurname', 'birthMiddle', 'aka', 'sex', 'side', 'group', 'status', 'years', 'rel', 'gen', 'possible', 'living', 'minor',
  'born', 'died', 'buried', 'lived', 'occupation', 'place', 'date', 'caption', 'note', 'src', 'evidence', 'summary', 'wall', 'changes', 'bio', 'timeline',
  'relation', 'relVia', 'parent', 'parents', 'parentId', 'leadParents', 'adoptive', 'spouse', 'spouses', 'child', 'children', 'sibling', 'siblings',
]);
const NO_VALUES: readonly string[] = ['journey', 'fact'];

export const MAX_SOURCES = 20;
export const WITHDRAWN_NOTE = 'Withdrawn by its sender.';
export const MAX_PENDING_PER_USER = 50;
/** Rows one change set may hold: as many as one call may decide. (How many changes may be SENT in one: core/profile-changes.ts.) */
export const MAX_SET_ROWS = 100;
/** How long after it was sent a set still takes a piece sent on its own (a journey that belongs to it). */
export const JOIN_SET_MS = 60 * 60_000;
const MAX_PROPOSED_BYTES = 8 * 1024;
const MAX_PROPOSED_DEPTH = 5;

export interface SuggestionSource extends SourceHow {
  /** A source the record has, by its number (an assistant's only; the title and address beside it are the record's). */
  n?: number;
  /** Of a story's: what `[^ref]` in its text names it by (core/story-sources.ts). */
  ref?: string;
  title: string;
  url?: string;
  citation?: string;
  quote?: string;
}

export interface SuggestionInput {
  personId: string | null;
  kind: SuggestionKind;
  summary: string;
  details: string;
  proposed?: Record<string, unknown>;
  sources: SuggestionSource[];
}

/** What a report on a "Help wanted" action adds to its suggestion. */
export interface ActionReport {
  id: string;
  title: string;
  /** The action's `bring_back` items that were answered, with the answers. */
  answers: { item: string; answer: string }[];
  /** What the reporter wrote besides the answers. (`details` holds answers and notes together, as plain text.) */
  notes?: string;
}

/** What a report of a re-check of a wall ("Where the trail stops") adds to its suggestion. */
export interface WallRecheck {
  /** The person whose line stops (the wall's id). */
  id: string;
  /** The re-check item that was run, when it was one from the wall's list. */
  what?: string;
  url?: string;
  /** `nothing` is a result like any other: the check was made and the trail is still cold. */
  outcome: string;
  result: string;
  /** What the reporter wrote besides the result. */
  notes?: string;
}

export interface Suggestion extends SuggestionInput {
  id: string;
  /** Name of the anchor person when the suggestion was made. */
  personName: string | null;
  status: SuggestionStatus;
  /** ISO timestamp. */
  created: string;
  via: 'web' | 'mcp';
  by: { sub: string; name: string; email: string };
  decidedAt?: string;
  /** Admin's `sub`. Only shown to admins. */
  decidedBy?: string;
  /** The admin's note to the author. */
  note?: string;
  /** The overlay written on approval. Only shown to admins. */
  patch?: PatchOp | PatchOp[];
  /** Scans and photographs sent with it (fetched through `GET /api/uploads/{id}/file`). */
  attachments?: Attachment[];
  /** How many attached files an administrator has since removed for good. */
  attachmentsRemoved?: number;
  /** Set when this is a report on a "Help wanted" action. */
  actionId?: string;
  actionTitle?: string;
  answers?: { item: string; answer: string }[];
  reportNotes?: string;
  /** Set when this is a report of a re-check of a wall. */
  wallId?: string;
  recheck?: { what?: string; url?: string; outcome: string; result: string };
  /** Only ever shown to admins: an administrator has hidden this suggestion from everyone else. */
  hidden?: true;
  /** Admins only, on a waiting record or journey that names one already there: that one as it is now, which approving would write over. */
  replaces?: Record<string, unknown>;
  /** Admins only, on a waiting picture tag that names someone not in the tree yet: entries it may be (namesakes first). */
  candidates?: LikelyPerson[];
  /** The change set it was sent in (absent: sent on its own). */
  setId?: string;
  /** Where it was decided: on the site, or through an assistant (absent: not decided, or before this was kept). */
  decidedVia?: 'web' | 'mcp';
  /** Kind `story`, until it is published: the sources that came with the draft, so that `[^ref]` in its text can be shown (one the text does not mark is for the story as a whole). */
  newSources?: NewSource[];
  /** In the answer to an assistant that has just sent it, and nowhere else: what it should know of its sources (core/cited.ts). */
  warnings?: Warning[];
  /** Kind `profile`: the change as the people who decide it read it (summary, before and after, sources, who answers, who agreed). */
  profile?: ProfileChangeItem;
}

/**
 * Whether an administrator's assistant may decide a piece: only one that same administrator's own account sent. That is
 * read from the row (`author_id`, written from the session or the token it came with), never from what a caller says.
 * Which of their assistants, tokens or connections sent it makes no difference, nor that they typed it on the site
 * themselves: all of it is said in their name. Anybody else's words, another administrator's and those of a row
 * without an author included, are a person's to answer, since they may be written to an assistant.
 */
export const ownPiece = (admin: { sub: string }, row: { author_id?: unknown }): boolean => admin.sub !== '' && row.author_id === admin.sub;
export const OF_OTHERS = 'Somebody else sent this. An assistant decides only what its own administrator sent, themselves or through their assistants: an administrator decides this on the site.';

/** A refusal with the HTTP status and error code the routes (and MCP tools) pass on. */
export class SuggestionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** More fields for the answer's body, beside `error` and `message` (`candidates` with `namesake_exists`). */
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'SuggestionError';
  }
}

const invalid = (message: string): never => {
  throw new SuggestionError(400, 'invalid_suggestion', message);
};
const refuseRecord = (status: number, code: string, message: string): never => {
  throw new SuggestionError(status, code, message);
};

// ---------------------------------------------------------------------------------------------
// validation (pure)
// ---------------------------------------------------------------------------------------------

function cleanJson(v: unknown, depth: number): unknown {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return asText(v, { max: 4000, multiline: true }) ?? invalid('A proposed value is too long.');
  if (depth >= MAX_PROPOSED_DEPTH) return invalid('The proposed fields are nested too deeply.');
  if (Array.isArray(v)) {
    if (v.length > 100) invalid('A proposed list is too long.');
    return v.map((x) => cleanJson(x, depth + 1));
  }
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(v);
    if (keys.length > 60) invalid('Too many proposed fields.');
    for (const k of keys) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const key = asText(k, { min: 1, max: 60 });
      if (key === null) invalid('A proposed field name is not valid.');
      out[key as string] = cleanJson(v[k], depth + 1);
    }
    return out;
  }
  return invalid('The proposed fields must be plain JSON.');
}

/** The sources as they are kept. `story`: each may have a `ref` its text marks it by, and what is wrong with one says which (400 invalid_source). */
function readSources(v: readonly unknown[], story: boolean): SuggestionSource[] {
  if (v.length > MAX_SOURCES) invalid(`At most ${MAX_SOURCES} sources.`);
  const out: SuggestionSource[] = [];
  v.forEach((raw, i) => {
    const invalid = (message: string): never => {
      throw new SuggestionError(400, story ? 'invalid_source' : 'invalid_suggestion', story ? `sources[${i}]: ${message}` : message);
    };
    if (!isPlainObject(raw)) invalid('Each source must have a title and a link or citation.');
    const s = raw as Record<string, unknown>;
    const blank = (x: unknown) => x === undefined || x === null || (typeof x === 'string' && x.trim() === '');
    const ref = story && !blank(s.ref) ? s.ref : undefined;
    if (ref === undefined && blank(s.title) && blank(s.url) && blank(s.citation) && blank(s.quote)) return; // an empty row of the form
    if (ref !== undefined && (typeof ref !== 'string' || !SOURCE_KEY_RE.test(ref))) invalid(`the ref "${String(ref).slice(0, 40)}" is not valid. A ref is small letters, digits and hyphens, a letter first, at most 32 (for example "mill-deed").`);
    if (ref !== undefined && out.some((x) => x.ref === ref)) invalid(`the ref "${ref as string}" is given to another source too. Each source has a ref of its own.`);
    const title = asText(s.title, { min: 1, max: 300 });
    if (title === null) invalid('Each source needs a title (at most 300 characters).');
    const source: SuggestionSource = { ...(ref !== undefined ? { ref: ref as string } : {}), title: title as string };
    if (!blank(s.url)) {
      if (longSource(s.url)) invalid(LONG_SOURCE);
      const url = asHttpUrl(s.url);
      if (!url) invalid('Source links must be http(s) addresses.');
      source.url = url as string;
    }
    if (!blank(s.citation)) {
      const c = asText(s.citation, { min: 1, max: 2000, multiline: true });
      if (c === null) invalid('A citation can be at most 2000 characters.');
      source.citation = c as string;
    }
    if (!blank(s.quote)) {
      const q = asText(s.quote, { min: 1, max: 3000, multiline: true });
      if (q === null) invalid('A quote can be at most 3000 characters.');
      source.quote = q as string;
    }
    out.push(source);
  });
  return out;
}

/** The sources sent with a story, as the site's editor reads them before anything else: none is needed here. */
export function storySources(v: unknown): SuggestionSource[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new SuggestionError(400, 'invalid_source', 'sources must be a list of {ref?, title, url?, citation?}.');
  return readSources(v, true);
}

function cleanSources(v: unknown, story: boolean): SuggestionSource[] {
  if (!Array.isArray(v)) return invalid('Add at least one source: a title with a link or a citation.');
  const out = readSources(v, story);
  if (!out.some((s) => s.url || s.citation)) invalid('Add at least one source: a title with a link or a citation.');
  return out;
}

function profileSources(v: unknown): SuggestionSource[] {
  const out: SuggestionSource[] = [];
  for (const s of Array.isArray(v) ? v.slice(0, MAX_SOURCES) : []) {
    if (!isPlainObject(s)) continue;
    const title = asText(s.title, { min: 1, max: 300 });
    if (title === null) continue;
    const source: SuggestionSource = { title };
    const url = typeof s.url === 'string' ? asHttpUrl(s.url) : null;
    if (url) source.url = url;
    const citation = typeof s.citation === 'string' ? asText(s.citation, { min: 1, max: 2000, multiline: true }) : null;
    if (citation) source.citation = citation;
    const quote = typeof s.quote === 'string' ? asText(s.quote, { min: 1, max: 3000, multiline: true }) : null;
    if (quote) source.quote = quote;
    out.push(source);
  }
  return out;
}

/**
 * Checks the shape of a suggestion. Throws SuggestionError(400). Whether the anchor exists and is
 * in scope is checked by the service, which has the snapshot.
 */
export function validateSuggestionInput(body: unknown, opts: { tag?: boolean; profile?: boolean } = {}): SuggestionInput {
  if (!isPlainObject(body)) return invalid('The suggestion must be a JSON object.');
  const kind = opts.tag ? 'tag' : opts.profile ? 'profile' : body.kind;
  if (typeof kind !== 'string' || (!opts.tag && !opts.profile && !(SUGGESTION_KINDS as readonly string[]).includes(kind))) {
    return invalid(`kind must be one of ${SUGGESTION_KINDS.join(', ')}.`);
  }
  let personId: string | null = null;
  if (body.personId !== undefined && body.personId !== null && body.personId !== '') {
    if (!isId(body.personId)) return invalid('personId is not valid.');
    personId = body.personId;
  }
  // a story pitch is its own summary and details, and needs no source: nothing of it joins the record
  if (kind === 'story-pitch') {
    if (personId !== null || (body.proposed !== undefined && body.proposed !== null)) return invalid('A story pitch names its people in pitch.people.');
    const pitch = readPitch(body.pitch);
    return { personId, kind, summary: pitch.pitch, details: pitch.why, sources: [], proposed: { pitch } };
  }
  const summary = asText(body.summary, { min: 3, max: 300 });
  if (summary === null) return invalid('Give a short summary (3 to 300 characters).');
  const details = body.details === undefined || body.details === null ? '' : asText(body.details, { max: 10000, multiline: true });
  if (details === null) return invalid('Details can be at most 10,000 characters.');

  let proposed: Record<string, unknown> | undefined;
  if (body.proposed !== undefined && body.proposed !== null) {
    if (!isPlainObject(body.proposed)) return invalid('proposed must be an object.');
    const cleaned = cleanJson(body.proposed, 0) as Record<string, unknown>;
    if (Buffer.byteLength(JSON.stringify(cleaned), 'utf8') > MAX_PROPOSED_BYTES) return invalid('The proposed fields are too large.');
    // what `create` and `decide` write in a chapter draft's `proposed` comes back with one that is sent again: it is not the sender's to write
    if (kind === 'story') for (const k of ['story', 'base', 'newStory', 'pitchId', 'pictures', 'cited']) delete cleaned[k];
    const other = Object.keys(cleaned).find((k) => NO_VALUES.includes(kind) || !PERSON_VALUES.has(k.split('.')[0] as string));
    if (other !== undefined) return invalid(NO_VALUES.includes(kind) ? `A ${kind === 'fact' ? 'record' : 'journey'} is sent in \`${kind}\`, not in \`proposed\`.` : `proposed cannot carry "${other.slice(0, 40)}": it holds values for a person (name, born, died, parent, relation and so on).`);
    if (Object.keys(cleaned).length || Object.keys(body.proposed).length) proposed = cleaned;
  }
  // the picture is a tag's evidence; a profile change's sources were read by core/profile-changes.ts
  // (a family statement has no link or citation), and only their plain projection is kept here
  // a new version of a chapter may come without sources (an assistant's only when it just rewords: `create` checks)
  const reworded = kind === 'story' && typeof body.base === 'string' && isPlainObject(body.story) && (body.sources === undefined || (Array.isArray(body.sources) && !body.sources.length));
  const sources = opts.tag || reworded ? [] : opts.profile ? profileSources(body.sources) : cleanSources(body.sources, kind === 'story');

  // Adding a parent must say what kind of parent: only a biological/legal parent becomes a parent
  // link; step-parents are derived from marriages and adoptive parents are recorded separately.
  if (proposed) {
    const relation = proposed.relation;
    if (relation !== undefined && !(PARENT_RELATIONS as readonly unknown[]).includes(relation)) {
      return invalid(`proposed.relation must be one of ${PARENT_RELATIONS.join(', ')}.`);
    }
    if (relation === undefined && PARENT_KEYS.some((k) => Object.prototype.hasOwnProperty.call(proposed, k))) {
      return invalid(`Say what kind of parent this is: proposed.relation must be one of ${PARENT_RELATIONS.join(', ')}.`);
    }
  }

  if (personId === null) {
    // a picture tag for someone new who is attached to nobody has no anchor either
    // (nor has a new person added on their own from the site: core/profile-changes.ts `addPerson`)
    if (!UNANCHORED_KINDS.includes(kind as SuggestionKind) && !opts.tag && !opts.profile) {
      throw new SuggestionError(400, 'anchor_required', 'Choose the person this is about (for a new person: the relative they attach to).');
    }
    if (proposed) {
      throw new SuggestionError(400, 'anchor_required', 'A suggestion that is not about a person in the record cannot propose people or fields.');
    }
  }
  const out: SuggestionInput = { personId, kind: kind as SuggestionKind, summary, details, sources };
  if (proposed && Object.keys(proposed).length) out.proposed = proposed;
  return out;
}

export interface DecisionInput {
  decision: 'approve' | 'reject';
  note?: string;
  patch?: unknown;
  /** For a chapter draft: the administrator's edited version, published instead of the draft. */
  story?: unknown;
  /** For a proposed journey: the administrator's edited version, written instead of the proposal. */
  journey?: unknown;
  /** For a proposed structured record: the administrator's edited version. */
  fact?: unknown;
  /** For a picture tag naming someone not in the tree yet: tag this person already in the record instead (nobody is made). */
  existingPersonId?: string;
  /** For a picture tag naming someone not in the tree yet: the person to make, as the administrator corrected it. */
  person?: NewPersonProposal;
  /** Make the new person even though someone of the same name is in the record. */
  allowDuplicate?: true;
  /** For a profile change: apply it although the page has changed since it was sent (the administrator has looked). */
  acceptCurrent?: true;
}

export function validateDecisionInput(body: unknown): DecisionInput {
  if (!isPlainObject(body)) throw new SuggestionError(400, 'invalid_decision', 'The decision must be a JSON object.');
  if (body.decision !== 'approve' && body.decision !== 'reject') {
    throw new SuggestionError(400, 'invalid_decision', 'decision must be "approve" or "reject".');
  }
  const out: DecisionInput = { decision: body.decision };
  if (body.note !== undefined && body.note !== null && body.note !== '') {
    const note = asText(body.note, { max: 2000, multiline: true });
    if (note === null) throw new SuggestionError(400, 'invalid_decision', 'The note can be at most 2000 characters.');
    if (note) out.note = note;
  }
  if (body.patch !== undefined && body.patch !== null) {
    if (body.decision !== 'approve') throw new SuggestionError(400, 'invalid_decision', 'Only an approval can carry a patch.');
    out.patch = body.patch;
  }
  if (body.story !== undefined && body.story !== null) {
    if (body.decision !== 'approve') throw new SuggestionError(400, 'invalid_decision', 'Only an approval can carry a chapter.');
    out.story = body.story;
  }
  if (body.journey !== undefined && body.journey !== null) {
    if (body.decision !== 'approve') throw new SuggestionError(400, 'invalid_decision', 'Only an approval can carry a journey.');
    out.journey = body.journey;
  }
  if (body.fact !== undefined && body.fact !== null) {
    if (body.decision !== 'approve') throw new SuggestionError(400, 'invalid_decision', 'Only an approval can carry a record.');
    out.fact = body.fact;
  }
  if (body.existingPersonId !== undefined && body.existingPersonId !== null) {
    if (body.decision !== 'approve') throw new SuggestionError(400, 'invalid_decision', 'Only an approval can link a person.');
    if (!isId(body.existingPersonId)) throw new SuggestionError(400, 'invalid_person', 'existingPersonId must be a person in the record.');
    out.existingPersonId = body.existingPersonId;
  }
  if (body.person !== undefined && body.person !== null) {
    if (body.decision !== 'approve') throw new SuggestionError(400, 'invalid_decision', 'Only an approval can make a person.');
    if (out.existingPersonId) throw new SuggestionError(400, 'invalid_decision', 'Send existingPersonId or person, not both.');
    try {
      out.person = validateNewPerson(body.person);
    } catch (e) {
      if (e instanceof TagError) throw new SuggestionError(400, 'invalid_decision', e.message.replace(/^newPerson/, 'person'));
      throw e;
    }
  }
  if (body.allowDuplicate === true) out.allowDuplicate = true;
  if (body.acceptCurrent === true) out.acceptCurrent = true;
  return out;
}

/** What a chapter draft may point at, given the current snapshot (and the pictures and the sources that come with it). */
export function storyContext(snap: Snapshot, waiting?: ReadonlySet<string>, sources: readonly SuggestionSource[] = []): StoryContext {
  const branches = new Set((snap.meta.branches ?? []).map((b) => b.id));
  return {
    hasPerson: (id) => snap.index.pos.has(id),
    hasMedia: (id) => snap.mediaById.has(id) || waiting?.has(id) === true,
    hasVisit: (id) => snap.visitById.has(id),
    hasSource: (n) => snap.sourceByN.has(n),
    hasRef: (key) => sources.some((s) => s.ref === key),
    hasBranch: (id) => branches.has(id),
    hasJourney: (id) => snap.journeyById.has(id),
  };
}

function checkedDraft(raw: unknown, snap: Snapshot, pictures: readonly DraftPicture[], sources: readonly SuggestionSource[]): StoryDraft {
  try {
    return validateStoryDraft(raw, storyContext(snap, new Set(pictures.map((p) => p.id)), sources));
  } catch (e) {
    if (e instanceof StoryDraftError) throw new SuggestionError(400, 'invalid_story', e.message);
    throw e;
  }
}

/** Of what an assistant adds to a story: how the passages begin that mark no source. Refused when none of them marks any (core/cited.ts `uncitedIn`). */
function marked(blocks: Parameters<typeof uncitedIn>[0]): string[] | undefined {
  const { added, bare } = uncitedIn(blocks);
  if (added && bare.length === added) throw new SuggestionError(400, 'mark_required', MARK_NEEDED);
  return bare.length ? bare.slice(0, 10) : undefined;
}

/** A proposed journey, checked against the record as it is now. Proposals carry at most 80 travellers. */
function checkedJourney(raw: unknown, snap: Snapshot): ValidatedJourney {
  try {
    return validateJourney(raw, journeyContext(snap), { maxPeople: 80 });
  } catch (e) {
    if (e instanceof JourneyError) throw new SuggestionError(400, 'invalid_journey', e.message);
    throw e;
  }
}

/** A proposed structured record `{type, …}`, checked against the record as it is now. */
function checkedFact(raw: unknown, snap: Snapshot, orgId: (name: string) => string | undefined, id?: string): ReadFact {
  if (!isPlainObject(raw) || typeof raw.type !== 'string' || !(PROPOSABLE_FACTS as readonly string[]).includes(raw.type)) {
    throw new SuggestionError(400, 'invalid_fact', `fact.type must be one of ${PROPOSABLE_FACTS.join(', ')}.`);
  }
  const { type, ...fields } = raw;
  try {
    return readFact(type as FactType, fields, { hasPerson: (p) => snap.index.pos.has(p), hasSource: (n) => snap.sourceByN.has(n), orgId }, id === undefined ? {} : { id });
  } catch (e) {
    if (e instanceof FactError) throw new SuggestionError(400, 'invalid_fact', e.message);
    throw e;
  }
}

/** What the author (not an admin) may see of a suggestion. */
export function ownerView(s: Suggestion): Omit<Suggestion, 'patch' | 'decidedBy'> {
  const { patch: _patch, decidedBy: _decidedBy, candidates: _candidates, replaces: _replaces, ...rest } = s;
  if (s.kind === 'profile' && isPlainObject(rest.proposed)) {
    // who else a change to a page is about is kept by id, for finding it: someone may be hidden by now
    const { people: _people, ...proposed } = rest.proposed;
    const change = isPlainObject(proposed.change) ? proposed.change : null;
    if (change && isPlainObject(change.op) && 'others' in change.op) {
      const { others: _others, ...op } = change.op;
      proposed.change = { ...change, op };
    }
    rest.proposed = proposed;
  }
  return rest;
}

// ---------------------------------------------------------------------------------------------
// a proposed record or journey that names one already there
// ---------------------------------------------------------------------------------------------

/** What a proposal would write over: the record as it is, whose it is, and everyone it names. */
interface Replaced {
  before: Record<string, unknown>;
  /** The person it is about (null: nobody in the tree). */
  of: string | null;
  people: string[];
}

/** Whose a structured record is: the first person its kind names (a battle: the person of the service record). */
async function peopleOfFact(q: Queryable, fact: Pick<ReadFact, 'spec' | 'row'>): Promise<{ of: string | null; people: string[] }> {
  const { spec, row } = fact;
  if (spec.type === 'service-battle') {
    const of = (await q.query<{ person_id: string | null }>('SELECT person_id FROM fh.service_record WHERE id = $1 AND hidden_at IS NULL', [row.service_record_id]))[0]?.person_id ?? null;
    return { of, people: of ? [of] : [] };
  }
  const people = spec.type === 'alternate' ? [row.subject_table === 'person' ? row.subject_id : null] : spec.cols.filter((c) => c.t === 'person').map((c) => row[c.c]);
  return { of: typeof people[0] === 'string' ? people[0] : null, people: people.filter((p): p is string => typeof p === 'string') };
}

/** Kinds of record an administrator can hide. */
const HIDEABLE: readonly FactType[] = ['occupation', 'milestone', 'service'];
/** The stored record a proposed one lands on; null when it adds one. */
async function replacedFact(q: Queryable, fact: Pick<ReadFact, 'spec' | 'row'>): Promise<Replaced | null> {
  const { spec, row } = fact;
  const stored = await loadFact(q, spec, row);
  if (!stored || (HIDEABLE.includes(spec.type) && (await q.query(`SELECT 1 FROM fh.${spec.table} WHERE id = $1 AND hidden_at IS NOT NULL`, [row.id])).length)) return null;
  return { before: { type: spec.type, ...factOut(spec, stored.row, stored.src) }, ...(await peopleOfFact(q, { spec, row: stored.row })) };
}
async function replacedJourney(q: Queryable, id: string): Promise<Replaced | null> {
  const stored = (await loadJourneyRecords(q, [id])).get(id);
  return stored && !stored.hidden ? { before: { ...stored.record }, of: null, people: stored.record.people.map((p) => p.id) } : null;
}

/** What approving a waiting suggestion of a record or a journey would write over, for whoever decides it (null: nothing, it adds something). Once decided, as it was then. */
export async function replacedBy(q: Queryable, r: { kind: string; status: string; proposed?: unknown }): Promise<Record<string, unknown> | null> {
  const p = isPlainObject(r.proposed) ? r.proposed : {};
  if (r.status !== 'pending') return isPlainObject(p.replaced) ? p.replaced : null;
  const sent = r.kind === 'fact' ? p.fact : r.kind === 'journey' ? p.journey : null;
  if (!isPlainObject(sent)) return null;
  if (r.kind === 'journey') return typeof sent.id === 'string' && sent.id ? ((await replacedJourney(q, sent.id))?.before ?? null) : null;
  const spec = (PROPOSABLE_FACTS as readonly unknown[]).includes(sent.type) ? FACTS[sent.type as FactType] : null;
  if (!spec) return null;
  // its key as `readFact` finds it, under any of the names a field goes by: an id, or for a battle the service and the battle
  const key = Object.fromEntries(spec.key.map((k) => {
    const col = spec.cols.find((c) => c.c === k);
    return [k, (col ? [col.f, ...(col.also ?? []), col.c] : [k]).map((name) => sent[name]).find((v) => v !== undefined && v !== null && v !== '')];
  }));
  return Object.values(key).every((v) => typeof v === 'string') ? ((await replacedFact(q, { spec, row: key }))?.before ?? null) : null;
}

const NO_SUCH_RECORD = 'There is no such record. Leave `id` out to add a new one.';
const NOT_THEIRS = 'That record is about someone else. A change of a record keeps whose it is: leave `id` out to add one about this person.';

// ---------------------------------------------------------------------------------------------
// story pitches: ideas for a chapter (kind `story-pitch`, `proposed.pitch`)
// ---------------------------------------------------------------------------------------------

export interface StoryPitch {
  /** The story in one sentence, with something happening. */
  pitch: string;
  /** What is at stake, and why it is a good read. */
  why: string;
  people: string[];
  /** The records, journeys or source numbers it would use. */
  drawsOn?: string[];
  /** How it would open. */
  opening?: string;
  /** The chapter it would grow out of. */
  relatedStory?: string;
  /** Set when a draft written from it is published: the chapter's slug, and the draft's suggestion id. */
  writtenAs?: string;
  writtenBy?: string;
}

/** "The life of Ada Rowan": the whole sentence is one person's name, and nothing happens in it. */
const LIFE_SUMMARY_RE = /^(?:the |a |an )?(?:life(?: story)?|story of the life|biography)(?: and times)? of(?: (?:\p{Lu}[\p{L}'’.-]*|de|van|von|der|den|la|le|du)){1,6},?(?: \(?\d{4} ?[-–] ?(?:\d{4})?\)?)?\.?$/iu;
const NAMES_ONLY_RE = / of(?: (?:\p{Lu}[\p{L}'’.-]*|de|van|von|der|den|la|le|du)){1,6},?(?: \(?\d{4} ?[-–] ?(?:\d{4})?\)?)?\.?$/u;

export const isLifeSummary = (sentence: string): boolean => LIFE_SUMMARY_RE.test(sentence) && NAMES_ONLY_RE.test(sentence);

function readPitch(raw: unknown): StoryPitch {
  if (!isPlainObject(raw)) return invalid('A story pitch is sent in `pitch`: {pitch, why, people}.');
  const given = (v: unknown) => v !== undefined && v !== null && v !== '';
  const pitch = asText(raw.pitch, { min: 20, max: 300, noAngles: true }) ?? invalid('pitch: the story in one sentence with something happening (20 to 300 characters).');
  if (isLifeSummary(pitch)) return invalid('pitch: a life summary belongs on the person\'s page, not in a story. Say what happens, in one sentence.');
  const why = asText(raw.why, { min: 20, max: 1500, multiline: true }) ?? invalid('why: what is at stake and why it is a good read (20 to 1500 characters).');
  const list = (v: unknown, max: number, what: string, ok: (x: unknown) => boolean): string[] => {
    if (!given(v)) return [];
    if (!Array.isArray(v) || v.length > max || !v.every(ok)) return invalid(what);
    return [...new Set((v as string[]).map((x) => x.trim()))];
  };
  const out: StoryPitch = { pitch, why, people: list(raw.people, 30, 'people: at most 30 person ids.', isId) };
  const drawsOn = list(raw.drawsOn, 20, 'draws_on: at most 20 short lines (1 to 200 characters each).', (x) => asText(x, { min: 1, max: 200 }) !== null);
  if (drawsOn.length) out.drawsOn = drawsOn;
  if (given(raw.opening)) out.opening = asText(raw.opening, { min: 1, max: 600, multiline: true }) ?? invalid('opening: at most 600 characters.');
  if (given(raw.relatedStory)) {
    if (!isId(raw.relatedStory)) return invalid('related_story: the slug of a chapter.');
    out.relatedStory = raw.relatedStory;
  }
  return out;
}

export interface ListedPitch extends StoryPitch {
  id: string;
  /** `waiting` for an administrator, `accepted` (wanted, not yet written), `declined`, `withdrawn` by its sender, or `written`. */
  state: 'waiting' | 'accepted' | 'declined' | 'withdrawn' | 'written';
  mine: boolean;
  /** Name of the member who pitched it. */
  by: string;
  note?: string;
  created: string;
}

/** The viewer's own pitches, and every accepted one that nobody has written yet, newest first. */
export async function listPitches(q: Queryable, viewer: string): Promise<ListedPitch[]> {
  // (someone hidden since is not among its people)
  const rows = await shownChanges(q, await followStoryMoves(q, await q.query<SuggestionRow>("SELECT * FROM fh.suggestion WHERE kind = 'story-pitch' AND hidden_at IS NULL AND (author_id = $1 OR status = 'approved') ORDER BY created_at DESC, id DESC LIMIT 500", [viewer])));
  return rows.flatMap((r) => {
    const pitch = r.proposed?.pitch as StoryPitch | undefined;
    if (!pitch) return [];
    const mine = r.author_id === viewer;
    const state: ListedPitch['state'] = pitch.writtenAs ? 'written' : r.status === 'approved' ? 'accepted' : r.status === 'pending' ? 'waiting' : r.decided_by === r.author_id && r.note === WITHDRAWN_NOTE ? 'withdrawn' : 'declined';
    if (!mine && state !== 'accepted') return [];
    const out: ListedPitch = { ...pitch, id: r.id, state, mine, by: r.author_name, created: iso(r.created_at) ?? '' };
    if (mine && r.note !== null && state !== 'withdrawn') out.note = r.note;
    return [out];
  });
}

/** The pitch a new draft may be written from: any accepted one, or a waiting one of the writer's own; not yet written. */
async function openPitch(q: Queryable, user: SessionUser, id: unknown): Promise<string> {
  const row = isId(id) ? (await q.query<SuggestionRow>("SELECT * FROM fh.suggestion WHERE id = $1 AND kind = 'story-pitch' AND hidden_at IS NULL", [id]))[0] : undefined;
  if (!row || !(row.status === 'approved' || (row.status === 'pending' && row.author_id === user.sub))) throw new SuggestionError(404, 'unknown_pitch', 'pitchId: that is not an accepted pitch, or a waiting one of yours.');
  if ((row.proposed?.pitch as StoryPitch | undefined)?.writtenAs) throw new SuggestionError(409, 'pitch_written', 'That pitch has been written already.');
  return row.id;
}

/** A draft written from a pitch has been published: the pitch says so (and, if it was still waiting, is thereby accepted). */
async function markPitchWritten(q: Queryable, pitchId: string, what: { slug: string; suggestionId: string; adminId: string; at: string }): Promise<void> {
  const row = (await q.query<SuggestionRow>("SELECT * FROM fh.suggestion WHERE id = $1 AND kind = 'story-pitch' AND hidden_at IS NULL", [pitchId]))[0];
  if (!row || !isPlainObject(row.proposed?.pitch)) return;
  await q.execute('UPDATE fh.suggestion SET proposed = $2, updated_at = $3 WHERE id = $1', [pitchId, { ...row.proposed, pitch: { ...row.proposed.pitch, writtenAs: what.slug, writtenBy: what.suggestionId } }, what.at]);
  await q.execute("UPDATE fh.suggestion SET status = 'approved', decided_at = $2, decided_by = $3 WHERE id = $1 AND status = 'pending'", [pitchId, what.at, what.adminId]);
}

// ---------------------------------------------------------------------------------------------
// service
// ---------------------------------------------------------------------------------------------

export interface SuggestionService {
  /**
   * Validates, checks research scope and stores a pending suggestion.
   * Throws SuggestionError: 400 invalid_suggestion / anchor_required, 404 unknown_person,
   * 403 branch_closed, 429 too_many_pending.
   *
   * `pictures`: new pictures of a story, stored waiting already (core/story-pictures.ts).
   *
   * `files`: gives the upload ids to attach, instead of `attachments` in the body. Asked only once everything
   * else that may be refused has been looked at (an assistant's scans are fetched from the web then).
   *
   * `batchId`: the change set (made by the same account: core/profile-changes.ts `openSet`, `submitSet`) it
   * belongs to. Rows of a set do not count against `MAX_PENDING_PER_USER`. 400 unknown_set, 429 set_full.
   *
   * `approvals`: who may agree to a picture tag besides an administrator. `hand`: a member's own hand sends it
   * (`send`), who is held to no consent to research.
   *
   * `joins`: it was not sent with the set but is to join it. Then the set must have been sent within the hour
   * (`JOIN_SET_MS`) and still have something waiting (409 set_closed), so that nothing is slipped into one that was
   * decided and no set comes to wait anew; and the piece counts as one sent on its own does.
   *
   * `via: 'mcp'`: its sources are an assistant's (core/cited.ts): 400 source_required, invalid_source or
   * told_before_their_time where they are not, whoever's assistant it is. `dryRun`: everything is checked and
   * what would be stored is given back with an empty id; nothing is written, and no file is fetched ('in-set': it is to go
   * in a set that is not there yet, and does not count as one sent on its own).
   */
  create(user: SessionUser, body: unknown, opts?: { via?: 'web' | 'mcp'; action?: ActionReport; wall?: WallRecheck; tag?: TagRequest; approvals?: readonly Approver[]; hand?: boolean; profile?: ProfileStore; batchId?: string; joins?: boolean; pictures?: DraftPicture[]; files?: () => Promise<unknown[]>; dryRun?: boolean | 'in-set' }): Promise<Suggestion>;
  /**
   * A journey, a structured record or a chapter that a member sends by hand from the site: it is stored and published
   * in one go (core/hand.ts), as their own decision. Anything else, and anybody whose hand waits, is `create`. If it
   * cannot be published as it is, nothing is kept and the refusal is thrown.
   */
  send(user: SessionUser, body: unknown): Promise<Suggestion>;
  /**
   * The sender takes back a suggestion that is still waiting: it is closed as `rejected` with the note
   * "Withdrawn by its sender", and nothing of it joins the record. To revise one, withdraw it and send it again.
   * Throws SuggestionError: 404 not_found (not theirs, or no such suggestion), 409 already_decided.
   */
  withdraw(user: SessionUser, id: string, opts?: { via?: 'web' | 'mcp' }): Promise<Omit<Suggestion, 'patch' | 'decidedBy'>>;
  /** Pending picture tags: the caller's own, or everyone's (for an administrator). */
  pendingTags(mediaId: string, authorId: string | null): Promise<{ id: string; by: string; tag: TagRequest; created: string }[]>;
  /** One member's picture tags on one picture that an administrator turned down (not those they withdrew), newest first, with the reason. */
  declinedTags(mediaId: string, authorId: string): Promise<{ id: string; tag: TagRequest; created: string; decidedAt: string; note: string }[]>;
  /** The caller's own suggestions, newest first, without admin-only fields. */
  listMine(user: SessionUser): Promise<Omit<Suggestion, 'patch' | 'decidedBy'>[]>;
  /** Admin only (the caller checks): suggestions by status, newest first. */
  listByStatus(status: SuggestionStatus, opts?: { limit?: number }): Promise<Suggestion[]>;
  /** Reports on one "Help wanted" action, or re-checks of one wall, newest first (hidden ones left out). */
  listFor(what: { actionId: string } | { wallId: string }, limit?: number): Promise<Suggestion[]>;
  get(id: string): Promise<Suggestion | null>;
  /**
   * Admin only (the caller checks): records a decision; an approval with a patch changes the record,
   * in the same transaction. Throws SuggestionError: 400 invalid_decision / invalid_patch /
   * reason_required (a picture tag turned down without a reason) / invalid_person, 404 not_found,
   * 409 already_decided / conflict / namesake_exists / hidden (one an administrator has hidden: through an
   * assistant 404, as an id nobody has).
   *
   * `via: 'mcp'`: the administrator's assistant decides. Needs `assistantAdmin` (403 forbidden),
   * decides only what that administrator's own account sent, on the site or through any assistant of theirs (403
   * sent_by_others, `ownPiece`), and never keeps a removal or a picture (403 needs_person: a person on the site
   * decides those); it may turn one down. `quiet`: the sender is told by the caller (one message for a whole set).
   *
   * `as`: it is not an administrator who decides. `own`: a member on the site, of what an assistant of theirs sent (404
   * for anything else); keeping it makes it their own change, so what their hand may not do is refused, and a picture of
   * somebody with an account goes on to them (it is then still `pending`). `hand`: the same of what they have just sent
   * themselves (`send`). `subject`: the person a picture tag names (the caller has checked that they are asked).
   */
  decide(admin: SessionUser, id: string, body: unknown, opts?: { via?: 'web' | 'mcp'; quiet?: boolean; as?: 'own' | 'hand' | 'subject' }): Promise<Suggestion>;
  /**
   * Admin only (the caller checks): removes a suggestion for good — its attached files (every stored
   * version) and the suggestion itself — and writes an audit entry that keeps who, when and why but
   * none of the content. A change to the tree that an approval already made is a separate record and
   * stays. Body: `{ reason }` (required).
   * Throws SuggestionError: 400 reason_required, 404 not_found.
   */
  remove(admin: SessionUser, id: string, body: unknown): Promise<{ id: string; attachments: number; versions: number; changeKept: boolean }>;
  /**
   * Admin only (the caller checks): removes one attached file for good and takes it off its suggestion.
   * Body: `{ reason }` (required). Throws SuggestionError: 400 reason_required, 404 not_found.
   */
  removeAttachment(admin: SessionUser, uploadId: string, body: unknown): Promise<{ id: string; suggestionId?: string; versions: number }>;
  /** Admin only: hides a suggestion (and its files) from everyone but admins, or shows it again. */
  setHidden(admin: SessionUser, id: string, hidden: boolean, body: unknown): Promise<void>;
}

export interface SuggestionServiceDeps {
  /** What a member's own hand does (core/hand.ts). Left out: `at-once`. */
  memberChanges?: MemberChanges;
  /** Somebody is asked to agree to a picture of them. Must not throw. */
  asked?: (approvers: readonly Approver[], who: string, line: string) => Promise<void>;
  /** People in a new picture who have an account, and are asked once it is there. Must not throw. */
  askInPicture?: (user: SessionUser, who: readonly { mediaId: string; personId: string }[]) => Promise<void>;
  db: Db;
  kv: KV;
  tree: TreeService;
  research: ResearchService;
  /** Attachments; without it a suggestion that names any is refused. */
  uploads?: UploadService;
  now: () => number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
  /** Looks at the addresses an assistant cites. */
  checks?: SourceChecks;
  /**
   * Files an approved attachment under a source, as an administrator does by hand
   * (core/admin.ts `addSourceFile`: the clean copy goes to the archive as the next page of scans).
   * Without it, the scans of an approved record are left for an administrator to file.
   */
  fileUnderSource?: (admin: SessionUser, n: number, uploadId: string) => Promise<unknown>;
  /**
   * Tells a member their picture tag was turned down (core/notices.ts `tagDeclined`). Called after the
   * decision is stored; it must not throw (a failure is caught here as well) and the decision stands either way.
   */
  tagDeclined?: (authorId: string, what: { mediaId: string; reason: string; by: DecidedBy }) => Promise<void>;
  /** A change to a page that will not be kept (turned down, withdrawn, removed): what was stored for it goes. */
  profileDiscarded?: (change: Record<string, unknown>) => Promise<void>;
  /** Drops one waiting picture of a story: its files and rows. */
  pictureDiscarded?: (mediaId: string) => Promise<void>;
  /** Tells the sender of a change to a page that an administrator approved it or turned it down (and why). Must not throw. */
  profileDecided?: (authorId: string, what: { approved: boolean; line: string; reason?: string; by: DecidedBy }) => Promise<void>;
}

/**
 * A change to a person's page (core/profile-changes.ts), stored as a suggestion of kind `profile`.
 * With `apply` it is applied at once: the row is stored already approved (`decided_role` as given) and
 * `apply` runs in the same transaction, so the change and its record go together or not at all.
 */
export interface ProfileStore {
  change: Record<string, unknown>;
  /** `member`: by a member's own hand, on somebody else's page (core/hand.ts). */
  decidedRole?: 'self' | 'admin' | 'member' | 'parent' | 'subject' | 'members';
  /** The second person of a change that joins two (a family link). */
  otherPersonId?: string | null;
  apply?: (q: Queryable, suggestionId: string) => Promise<Record<string, unknown>>;
  /** Who besides an administrator may agree (`fh.suggestion.approvals`); some may have agreed already. */
  approvals?: unknown[];
  /** Kept beside the change in `proposed` (whether it is critical, whether it rests only on a family statement). */
  meta?: Record<string, unknown>;
}

/** The person a waiting picture tag proposes to make, when it names someone not in the tree yet. */
function newPersonOf(tag: unknown): NewPersonProposal | null {
  return isPlainObject(tag) && !tag.personId && isPlainObject(tag.newPerson) && typeof tag.newPerson.name === 'string' ? (tag.newPerson as unknown as NewPersonProposal) : null;
}

function newId(nowMs: number): string {
  // time-ordered, so ids sort by age
  return `${nowMs.toString(36).padStart(9, '0')}${randomBytes(6).toString('hex')}`;
}

interface SuggestionRow extends Row {
  id: string;
  status: SuggestionStatus;
  kind: SuggestionKind;
  person_id: string | null;
  person_name: string | null;
  summary: string;
  details: string;
  proposed: Record<string, unknown> | null;
  sources: SuggestionSource[];
  via: 'web' | 'mcp';
  author_id: string;
  author_name: string;
  author_email: string;
  decided_at: Date | string | null;
  decided_by: string | null;
  note: string | null;
  patch: PatchOp | PatchOp[] | null;
  action_id: string | null;
  wall_id: string | null;
  report: { assistant?: string; actionTitle?: string; answers?: { item: string; answer: string }[]; reportNotes?: string; recheck?: Suggestion['recheck'] } | null;
  attachments_removed: number;
  batch_id: string | null;
  decided_via: string | null;
  hidden_at: Date | string | null;
  created_at: Date | string;
}

function toSuggestion(r: SuggestionRow, attachments: Attachment[]): Suggestion {
  const s: Suggestion = {
    personId: r.person_id,
    kind: r.kind,
    summary: r.summary,
    details: r.details,
    sources: Array.isArray(r.sources) ? r.sources : [],
    id: r.id,
    personName: r.person_name,
    status: r.status,
    created: iso(r.created_at) ?? '',
    via: r.via === 'mcp' ? 'mcp' : 'web',
    by: { sub: r.author_id, name: r.author_name, email: r.author_email },
  };
  if (r.proposed) s.proposed = r.proposed;
  if (r.decided_at !== null) s.decidedAt = iso(r.decided_at) ?? undefined;
  if (r.decided_by !== null) s.decidedBy = r.decided_by;
  if (r.note !== null) s.note = r.note;
  if (r.patch !== null) s.patch = r.patch;
  if (attachments.length) s.attachments = attachments;
  if (r.attachments_removed > 0) s.attachmentsRemoved = r.attachments_removed;
  if (r.action_id !== null) {
    s.actionId = r.action_id;
    if (r.report?.actionTitle !== undefined) s.actionTitle = r.report.actionTitle;
    if (r.report?.answers !== undefined) s.answers = r.report.answers;
  }
  if (r.wall_id !== null) {
    s.wallId = r.wall_id;
    if (r.report?.recheck !== undefined) s.recheck = r.report.recheck;
  }
  if (r.report?.reportNotes !== undefined) s.reportNotes = r.report.reportNotes;
  if (r.batch_id) s.setId = r.batch_id;
  if (r.kind === 'story' && r.proposed?.story && r.status !== 'approved') s.newSources = newSourcesOf(s.sources);
  if (r.decided_via === 'web' || r.decided_via === 'mcp') s.decidedVia = r.decided_via;
  if (r.hidden_at !== null) s.hidden = true;
  return s;
}

export function createSuggestionService(deps: SuggestionServiceDeps): SuggestionService {
  const { db, tree, research, uploads, now } = deps;

  async function withAttachments(rows: SuggestionRow[]): Promise<Suggestion[]> {
    if (!rows.length) return [];
    const files = await selectIn<Row>(db, 'SELECT id, name, content_type, bytes, suggestion_id, position FROM fh.attachment', 'suggestion_id', rows.map((r) => r.id), 'AND hidden_at IS NULL ORDER BY position, id');
    return (await followStoryMoves(db, rows)).map((r) =>
      toSuggestion(
        r,
        files.filter((f) => f.suggestion_id === r.id).map((f) => ({ id: String(f.id), name: String(f.name), type: String(f.content_type), size: Number(f.bytes) })),
      ),
    );
  }
  /** Adds the readable form of each change to a page. */
  async function withProfile(rows: SuggestionRow[], list: Suggestion[], viewer?: string, candidates = false): Promise<Suggestion[]> {
    const profiles = rows.filter((r) => r.kind === 'profile');
    if (!profiles.length) return list;
    const items = new Map((await describeProfileChanges(db, await tree.get(), profiles, viewer, { candidates })).map((x) => [x.id, x]));
    for (const s of list) {
      const item = items.get(s.id);
      if (item) s.profile = item;
    }
    return list;
  }
  /** Cleans up after a change to a page that will not be kept (a picture waiting for it). */
  async function discarded(row: { id: string; author_id: string; kind: string; proposed: Record<string, unknown> | null }): Promise<void> {
    if (row.kind === 'story') return dropPictures(row, draftPictures(row.proposed).map((p) => p.id));
    if (row.kind !== 'profile' || !isPlainObject(row.proposed?.change)) return;
    try {
      await deps.profileDiscarded?.(row.proposed.change);
    } catch (e) {
      deps.log?.('profile_discard_failed', { name: e instanceof Error ? e.name : 'unknown' });
    }
  }
  /** Waiting pictures of a story that it will not show (core/story-pictures.ts). Never throws. */
  async function dropPictures(row: { id: string; author_id: string }, ids: readonly string[]): Promise<void> {
    try {
      if (deps.pictureDiscarded) await dropDraftPictures(db, deps.pictureDiscarded, row, ids);
    } catch (e) {
      deps.log?.('story_picture_discard_failed', { name: e instanceof Error ? e.name : 'unknown' });
    }
  }
  /**
   * Everyone named must be open for research; what a member says about themselves needs nobody's consent. `found`:
   * they were not named by the sender but found through the id of a record or a journey, so the refusal does not say who they are.
   */
  async function allOpen(user: SessionUser, snap: Snapshot, people: Iterable<string>, found = false): Promise<void> {
    let fresh = true;
    for (const p of new Set(people)) {
      if (p === user.personId) continue;
      const scope = await research.scope(p, { fresh });
      fresh = false;
      if (!scope || !scope.open) throw new SuggestionError(403, 'branch_closed', [found ? null : briefById(snap, p)?.name, BRANCH_CLOSED_MESSAGE].filter(Boolean).join(': '));
    }
  }
  /** Who a decision is made by, for the change log: with the assistant the piece came through, when it did. */
  const madeBy = (user: SessionUser, item: SuggestionRow) => actorOf(item.via === 'mcp' && !user.assistant ? { ...user, assistant: item.report?.assistant || 'an assistant' } : user);

  /**
   * What a member keeps themselves, of what their assistant sent (or their own hand has just sent), is held to what
   * their hand may do. Refuses, or answers with the people to ask once it is there; or, where the whole of it waits for
   * somebody with an account (a picture on their page), with the piece, which now waits for them.
   */
  async function ownKeep(user: SessionUser, item: SuggestionRow): Promise<{ mediaId: string; personId: string }[] | Suggestion> {
    const forAdministrator = (): never => refuseRecord(403, 'needs_administrator', 'An administrator decides this one. You can take it back, or leave it waiting for them.');
    if (deps.memberChanges === 'approve-first') return forAdministrator();
    if (!isConfirmed(user) && item.person_id !== user.personId) return refuseRecord(403, 'link_unconfirmed', OWN_PAGE_ONLY);
    const proposed = item.proposed ?? {};
    if (item.kind === 'story' && proposed.story) {
      const pictures = draftPictures(proposed);
      const holders = await holdersAmong(db, user, pictures.flatMap((p) => p.people ?? []));
      return pictures.flatMap((p) => (p.people ?? []).filter((x) => holders.includes(x)).map((personId) => ({ mediaId: p.id, personId })));
    }
    if (item.kind === 'journey' && proposed.journey) return [];
    if (item.kind === 'fact' && proposed.fact) {
      // (nor is anybody with an account made out to be dead by a record of theirs)
      if (recordSaysDied(proposed.fact)) {
        const { people } = await peopleOfFact(db, checkedFact(proposed.fact, await tree.get(), await organizationIndex(db)));
        for (const id of await holdersAmong(db, user, people)) if (await isLiving(db, id)) return refuseRecord(403, 'ask_administrator', 'This says that somebody has died who has an account here. Ask an administrator to record it.');
      }
      return [];
    }
    // (words for an administrator to act on: there is nothing in them to keep)
    if (item.kind !== 'profile' || !isPlainObject(proposed.change)) return forAdministrator();
    const change = proposed.change as unknown as ProfileChange;
    const { op } = change;
    const snap = await tree.get();
    const personId = item.person_id ?? '';
    try {
      await refuseByHand(db, user, personId, change);
    } catch (e) {
      if (e instanceof ProfileError) throw new SuggestionError(e.status, e.code, e.message, e.extra);
      throw e;
    }
    // what rests on the sources of a report of a death tells of it (core/deaths.ts): of somebody with an account, that is an administrator's
    if (proposed.deathReport === true && (await holdersAmong(db, user, [personId, ...(item.other_person_id ? [String(item.other_person_id)] : [])])).length) return forAdministrator();
    if (op.op.startsWith('connection-') && linksHiddenNear(snap.hidden, personId, op as ConnectionOp)) return forAdministrator();
    if (op.op !== 'picture-add' && op.op !== 'portrait' && !change.pictures?.length) return [];
    const holders = await holdersAmong(db, user, [personId, ...(op.op === 'picture-add' ? (op.people ?? []) : []), ...(change.pictures ?? []).flatMap((p) => p.people ?? [])]);
    if (!holders.length) return [];
    const approvals = await askedAbout(db, snap, holders);
    const done = await db.execute("UPDATE fh.suggestion SET approvals = $2, proposed = $3, updated_at = $4 WHERE id = $1 AND status = 'pending' AND hidden_at IS NULL", [item.id, approvals.length ? approvals : null, { ...proposed, ...pictureMeta(approvals, holders) }, new Date(now()).toISOString()]);
    if (!done) return refuseRecord(409, 'already_decided', 'That suggestion has already been decided.');
    await deps.asked?.(approvals, item.author_name, item.summary);
    return (await withAttachments([(await one(db, item.id)) as SuggestionRow]))[0];
  }

  const one = async (q: Queryable, id: string): Promise<SuggestionRow | null> => (await q.query<SuggestionRow>('SELECT * FROM fh.suggestion WHERE id = $1', [id]))[0] ?? null;

  /**
   * The sources of what an assistant sends (core/cited.ts) → as a suggestion keeps them, or a refusal: whatever it
   * states says where it comes from. A story that only rewords what it marks already may come without (`create` looks).
   */
  async function assistantSources(user: SessionUser, body: Record<string, unknown>): Promise<{ refs: SourceRef[]; sources: SuggestionSource[] }> {
    let refs: SourceRef[];
    try {
      refs = sourceRefs(body.sources, MAX_SOURCES, true);
    } catch (e) {
      if (e instanceof ProfileError) throw new SuggestionError(e.status, e.code, e.message);
      throw e;
    }
    if (!refs.length && (body.kind !== 'story' || typeof body.base !== 'string')) throw new SuggestionError(400, 'source_required', SOURCE_NEEDED.replace('of this very change ', ''));
    const snap = await tree.get();
    const told = new Date(now()).toISOString().slice(0, 10);
    const sources = refs.map((r, i): SuggestionSource => {
      if (r.kind === 'self') return { title: toldTitle(authorNameOf(user, snap), { ...r, told }), citation: r.note as string, ...shownHow({ ...r, told }) };
      if (r.kind === 'existing') {
        const s = snap.sourceByN.get(r.n);
        if (!s) throw new SuggestionError(400, 'invalid_source', `sources[${i}]: source ${r.n} is not in the record. search_sources finds the numbers.`);
        return { n: r.n, title: s.title, ...(s.url ? { url: s.url } : { citation: s.says || `Source ${r.n} of the record` }), ...(r.note ? { quote: r.note } : {}), ...shownHow(r) };
      }
      return { ...(r.ref ? { ref: r.ref } : {}), title: r.title, ...(r.kind === 'link' ? { url: r.url } : {}), ...(r.citation ? { citation: r.citation } : {}), ...(r.quote ? { quote: r.quote } : {}), ...shownHow(r) };
    });
    return { refs, sources };
  }

  return {
    async create(user, sentBody, opts) {
      // what an assistant says of its sources beside what everybody does is read here, and put back on them once the rest is read
      const cites = opts?.via === 'mcp' && !opts.tag && !opts.profile && isPlainObject(sentBody) && sentBody.kind !== 'story-pitch' ? await assistantSources(user, sentBody) : null;
      const body = cites ? { ...(sentBody as Record<string, unknown>), sources: cites.sources.length ? cites.sources : (sentBody as Record<string, unknown>).sources } : sentBody;
      const input = validateSuggestionInput(body, { tag: opts?.tag !== undefined, profile: opts?.profile !== undefined });
      if (cites) input.sources = input.sources.map((s, i) => ({ ...s, ...(cites.sources[i]?.n ? { n: cites.sources[i].n } : {}), ...shownHow(cites.sources[i] ?? {}) }));
      const cited: Cited = {};
      const about = new Set<string>(input.personId === null ? [] : [input.personId]);
      let personName: string | null = null;
      // until an administrator has confirmed who they are, a member (and their assistant) sends what is about themselves
      // (a tag and a change to a page have looked at that already)
      if (!isConfirmed(user) && !opts?.tag && !opts?.profile && input.personId !== user.personId) throw new SuggestionError(403, 'link_unconfirmed', OWN_PAGE_ONLY);
      if (input.personId !== null) {
        const snap = await tree.get();
        const i = snap.index.pos.get(input.personId);
        if (i === undefined) throw new SuggestionError(404, 'unknown_person', 'That person is not in the record.');
        personName = snap.index.people[i].name;
        // What a member sends about their own entry needs nobody's consent (the branch rule is about other
        // people researching them), as with the travellers of a journey and the people of a record below.
        // (a profile change is checked by core/profile-changes.ts, which knows who may change which page)
        if (!opts?.tag && !opts?.profile && !opts?.hand && input.personId !== user.personId) {
          // The consent list is read fresh: a branch closes the moment its consent is switched off.
          const scope = await research.scope(input.personId, { fresh: true });
          if (!scope || !scope.open) throw new SuggestionError(403, 'branch_closed', BRANCH_CLOSED_MESSAGE);
        }
      }
      if (opts?.tag) input.proposed = { tag: opts.tag };
      if (opts?.profile) input.proposed = { ...(opts.profile.meta ?? {}), change: opts.profile.change };
      const atOnce = opts?.profile?.apply !== undefined;
      // a chapter draft travels in `story`, checked block by block against the record as it is now
      if (isPlainObject(body) && body.story !== undefined && body.story !== null) {
        if (input.kind !== 'story') throw new SuggestionError(400, 'invalid_suggestion', 'Only a suggestion of kind "story" can carry a chapter.');
        const draft = checkedDraft(body.story, await tree.get(), opts?.pictures ?? [], input.sources);
        input.proposed = { story: draft };
        if (opts?.pictures?.length) input.proposed.pictures = opts.pictures;
        for (const p of draft.people ?? []) about.add(p);
        // `base`: the version of the chapter a new version of it was written against
        if (body.base !== undefined && body.base !== null) {
          const current = draft.slug ? await loadChapter(db, draft.slug) : null;
          if (!current) throw new SuggestionError(404, 'unknown_story', 'There is no chapter with that address.');
          draft.slug = current.slug;
          if (body.base !== current.version) throw new SuggestionError(409, 'changed_since', 'The chapter has changed since you read it. Read it again and make the change to what it says now.');
          const diff = storyDiff(current, { ...current, ...draft });
          if (storyUnchanged(diff) && !(await bringsSources(db, input.sources, current))) invalid('Nothing is changed: the chapter says this already.');
          // a member editing on the site may leave them out (an administrator reads it); an assistant only when it adds nothing
          if (cites && !input.sources.length && !onlyRewords(diff)) throw new SuggestionError(400, 'source_required', 'This adds to the story, or changes what a paragraph rests on: give the source in `sources`, and mark it in the text.');
          if (cites && !onlyRewords(diff)) cited.uncited = marked(diff.blocks);
          input.proposed.base = current.version;
        } else if (draft.slug && body.newStory !== true) {
          // which text it was written against has to be known: another version may be there by the time it is approved
          if (await loadChapter(db, draft.slug)) throw new SuggestionError(409, 'changed_since', 'There is a story at that address, and it may have changed since you read it. Read it again, make the change to what it says now, and send the version you read as `base`.');
          input.proposed.newStory = true;
        }
        if (cites && (body.base === undefined || body.base === null)) cited.uncited = marked(documentDiff('', draft.markdown).blocks);
        if (cited.uncited?.length) input.proposed.cited = { uncited: cited.uncited };
        if (body.newStory === true) input.proposed.newStory = true;
        if (body.pitchId !== undefined && body.pitchId !== null) input.proposed.pitchId = await openPitch(db, user, body.pitchId);
      }
      // a story pitch may only name people and a chapter that are there
      if (input.kind === 'story-pitch') {
        const snap = await tree.get();
        const pitch = input.proposed?.pitch as StoryPitch;
        const unknown = pitch.people.find((p) => !snap.index.pos.has(p));
        if (unknown !== undefined) throw new SuggestionError(404, 'unknown_person', `people: "${unknown}" is not in the record.`);
        const related = pitch.relatedStory ? snap.storyBySlug.get(pitch.relatedStory) : undefined;
        if (pitch.relatedStory && !related) throw new SuggestionError(404, 'unknown_story', 'related_story: there is no chapter with that address.');
        if (related) pitch.relatedStory = related.slug;
      }
      // a proposed journey travels in `journey`; everyone it names must be open for research
      if (isPlainObject(body) && body.journey !== undefined && body.journey !== null) {
        if (input.kind !== 'journey') throw new SuggestionError(400, 'invalid_suggestion', 'Only a suggestion of kind "journey" can carry a journey.');
        const snap = await tree.get();
        const { record, hints } = checkedJourney(body.journey, snap);
        if (!record.people.length) throw new SuggestionError(400, 'invalid_journey', 'people: say who travelled (at least one person in the record).');
        // (whether research is allowed comes first, here and below: only then is it said what is there and whose it is)
        if (!isConfirmed(user) && record.people.some((p) => p.id !== user.personId)) throw new SuggestionError(403, 'link_unconfirmed', OWN_PAGE_ONLY);
        if (!opts?.hand) await allOpen(user, snap, record.people.map((p) => p.id));
        // one that names a journey already there would replace it: those on it now are asked about too
        const there = record.id ? ((await replacedJourney(db, record.id)) ?? refuseRecord(404, 'unknown_record', 'There is no journey with that id. Leave `id` out to add a new one.')) : null;
        if (!opts?.hand) await allOpen(user, snap, there?.people ?? [], true);
        if (there && !there.people.some((p) => record.people.some((x) => x.id === p))) refuseRecord(400, 'invalid_journey', 'That is a journey of other people. Leave `id` out to add a new one.');
        for (const p of record.people) about.add(p.id);
        if (cites) {
          cited.ceiling = (await ceilingOf(db, [...cites.refs, ...record.src.map((n): SourceRef => ({ kind: 'existing', n }))])) ?? undefined;
          record.grade = heldTo(record.grade, cited.ceiling) as typeof record.grade;
        }
        input.proposed = { journey: record, places: Object.fromEntries(hints), ...(cited.ceiling ? { cited: { ceiling: cited.ceiling } } : {}) };
      }
      // a proposed structured record travels in `fact`; everyone it names must be open for research
      if (isPlainObject(body) && body.fact !== undefined && body.fact !== null) {
        if (input.kind !== 'fact') throw new SuggestionError(400, 'invalid_suggestion', 'Only a suggestion of kind "fact" can carry a record.');
        const snap = await tree.get();
        const fact = checkedFact(body.fact, snap, await organizationIndex(db));
        if (!fact.people.length && fact.spec.type !== 'service-battle') throw new SuggestionError(400, 'invalid_fact', 'The record must be about a person in the tree.');
        if (!isConfirmed(user) && fact.people.some((p) => p !== user.personId)) throw new SuggestionError(403, 'link_unconfirmed', OWN_PAGE_ONLY);
        if (!opts?.hand) await allOpen(user, snap, fact.people);
        // one that names a record already there would replace it: whose it is stays, and is asked about as well as who the new words name
        const named = fact.spec.key.length === 1 ? isPlainObject(body.fact) && body.fact.id !== undefined && body.fact.id !== null && body.fact.id !== '' : true;
        const there = named ? await replacedFact(db, fact) : null;
        const now = await peopleOfFact(db, fact);
        if (named && !there && fact.spec.key.length === 1) refuseRecord(404, 'unknown_record', NO_SUCH_RECORD);
        if (fact.spec.type === 'service-battle' && !now.of) refuseRecord(404, 'unknown_record', 'service: there is no such service record.');
        if (!opts?.hand) await allOpen(user, snap, [...now.people, ...(there?.people ?? [])], true);
        if (there?.of && there.of !== now.of) refuseRecord(400, 'invalid_fact', NOT_THEIRS);
        // kept as the writer sent it (it has passed the check): the approval reads it again against the record as it is then
        const kept = cleanJson(body.fact, 0) as Record<string, unknown>;
        for (const p of fact.people) about.add(p);
        if (cites) {
          cited.ceiling = (await ceilingOf(db, [...cites.refs, ...(Array.isArray(kept.src) ? kept.src : []).flatMap((n): SourceRef[] => (typeof n === 'number' ? [{ kind: 'existing', n }] : []))])) ?? undefined;
          if (kept.grade !== undefined) kept.grade = heldTo(kept.grade, cited.ceiling);
        }
        input.proposed = { fact: kept, ...(cited.ceiling ? { cited: { ceiling: cited.ceiling } } : {}) };
      }
      if (cites?.refs.some((r) => r.kind === 'self' && !r.tradition)) {
        const before = beforeTheirTime(await tree.get(), user.personId, about);
        if (before) throw new SuggestionError(400, 'told_before_their_time', beforeWords(before));
      }
      const batchId = opts?.batchId ?? null;
      if (batchId !== null) {
        const set = (await db.query<{ author_id: string; created_at: Date | string }>('SELECT author_id, created_at FROM fh.change_set WHERE id = $1', [batchId]))[0];
        if (!set || set.author_id !== user.sub) throw new SuggestionError(400, 'unknown_set', 'There is no such set of changes of yours.');
        const held = Number((await db.query<{ n: number | string }>('SELECT count(*) AS n FROM fh.suggestion WHERE batch_id = $1', [batchId]))[0]?.n ?? 0);
        if (opts?.joins && (now() - new Date(set.created_at).getTime() > JOIN_SET_MS || !(await db.query("SELECT 1 FROM fh.suggestion WHERE batch_id = $1 AND status = 'pending' AND hidden_at IS NULL LIMIT 1", [batchId])).length)) {
          throw new SuggestionError(409, 'set_closed', 'That set of changes takes nothing more: it was sent more than an hour ago, or nothing in it is waiting any more. Send this on its own, without the set.');
        }
        if (held >= MAX_SET_ROWS) throw new SuggestionError(429, 'set_full', `One set holds at most ${MAX_SET_ROWS} changes. Send the rest as another.`);
      }
      // (a set has limits of its own: how many an account may have waiting, and send in a day; a journey in one joined it later, and counts)
      const pending = Number((await db.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.suggestion WHERE author_id = $1 AND status = 'pending' AND hidden_at IS NULL AND (batch_id IS NULL OR kind = 'journey')", [user.sub]))[0]?.n ?? 0);
      if (pending >= MAX_PENDING_PER_USER && !atOnce && opts?.dryRun !== 'in-set' && (batchId === null || opts?.joins)) {
        throw new SuggestionError(429, 'too_many_pending', 'You have many suggestions waiting for review. Please wait for some to be decided.');
      }
      // (its addresses are asked for once all the rest of it can be taken)
      if (cites) await deps.checks?.look(user, await tree.get(), input.sources.filter((x) => !x.n));
      const warnings = cites ? warningsOf(await tree.get(), input.sources, cited) : [];
      if (opts?.dryRun) return { ...input, id: '', personName, status: 'pending', created: new Date(now()).toISOString(), via: opts.via ?? 'web', by: { sub: user.sub, name: '', email: '' }, ...(warnings.length ? { warnings } : {}) };
      // last, so a refusal above leaves the uploads free to be attached to a corrected suggestion
      const raw = opts?.files ? await opts.files() : isPlainObject(body) ? body.attachments : undefined;
      const wanted = Array.isArray(raw) ? raw.length : raw === undefined || raw === null ? 0 : 1;
      if (wanted && !uploads) throw new SuggestionError(400, 'invalid_attachment', 'Files cannot be attached here.');
      const attachments = wanted && uploads ? await uploads.claim(user, raw) : [];

      const nowMs = now();
      const created = new Date(nowMs).toISOString();
      const suggestion: Suggestion = {
        ...input,
        id: newId(nowMs),
        personName,
        status: atOnce ? 'approved' : 'pending',
        created,
        via: opts?.via ?? 'web',
        by: { sub: user.sub, name: authorNameOf(user, await tree.get()), email: user.email },
      };
      if (batchId !== null) suggestion.setId = batchId;
      if (suggestion.proposed?.story) suggestion.newSources = newSourcesOf(suggestion.sources);
      if (attachments.length) suggestion.attachments = attachments;
      const report: NonNullable<SuggestionRow['report']> = suggestion.via === 'mcp' && user.assistant ? { assistant: user.assistant } : {};
      if (opts?.action) {
        suggestion.actionId = opts.action.id;
        suggestion.actionTitle = report.actionTitle = opts.action.title;
        suggestion.answers = report.answers = opts.action.answers;
        if (opts.action.notes) suggestion.reportNotes = report.reportNotes = opts.action.notes;
      }
      if (opts?.wall) {
        suggestion.wallId = opts.wall.id;
        suggestion.recheck = { outcome: opts.wall.outcome, result: opts.wall.result };
        if (opts.wall.what) suggestion.recheck.what = opts.wall.what;
        if (opts.wall.url) suggestion.recheck.url = opts.wall.url;
        report.recheck = suggestion.recheck;
        if (opts.wall.notes) suggestion.reportNotes = report.reportNotes = opts.wall.notes;
      }
      // the suggestion and its files in one transaction: a file is never attached to nothing
      if (atOnce) {
        suggestion.decidedAt = created;
        suggestion.decidedBy = user.sub;
        suggestion.decidedVia = suggestion.via;
      }
      await db.tx(async (q) => {
        // its place in the set: the order the set is decided in
        const seq = batchId === null ? null : Number((await q.query<{ n: number | string }>('SELECT coalesce(max(batch_seq), -1) + 1 AS n FROM fh.suggestion WHERE batch_id = $1', [batchId]))[0]?.n ?? 0);
        await q.execute(
          `INSERT INTO fh.suggestion (id, status, kind, person_id, person_name, summary, details, proposed, sources, via, author_id, author_name, author_email, action_id, wall_id, report, created_at, updated_at, decided_at, decided_by, decided_role, approvals, other_person_id, batch_id, batch_seq, decided_via)
           VALUES ($1, $17, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $16, $18, $19, $20, $21, $22, $23, $24, $25)`,
          [suggestion.id, suggestion.kind, suggestion.personId, personName, suggestion.summary, suggestion.details, suggestion.proposed ?? null, suggestion.sources, suggestion.via, user.sub, suggestion.by.name, user.email, suggestion.actionId ?? null, suggestion.wallId ?? null, Object.keys(report).length ? report : null, created, suggestion.status, atOnce ? created : null, atOnce ? user.sub : null, atOnce ? (opts?.profile?.decidedRole ?? 'self') : null, opts?.profile?.approvals?.length ? opts.profile.approvals : opts?.approvals?.length ? opts.approvals : null, opts?.profile?.otherPersonId ?? null, batchId, seq, atOnce ? suggestion.via : null],
        );
        if (attachments.length && uploads) await uploads.attach(q, user, attachments, suggestion.id);
        // a change applied at once: the record changes in this same transaction, and the suggestion keeps what it did
        if (atOnce && opts?.profile?.apply) {
          const applied = await opts.profile.apply(q, suggestion.id);
          suggestion.proposed = { ...(suggestion.proposed ?? {}), applied };
          await q.execute('UPDATE fh.suggestion SET proposed = $2 WHERE id = $1', [suggestion.id, suggestion.proposed]);
        }
      });
      deps.log?.('suggestion_created', { id: suggestion.id, kind: suggestion.kind, via: suggestion.via, attachments: attachments.length, action: !!opts?.action });
      // an assistant that its member lets make changes: what stands as it is, is published as the member's own hand would publish it
      if (suggestion.via === 'mcp' && user.assistantChanges === true && deps.memberChanges !== 'approve-first' && (suggestion.proposed?.journey || suggestion.proposed?.fact || suggestion.proposed?.story)) {
        try {
          return { ...(await this.decide(user, suggestion.id, { decision: 'approve' }, { via: 'mcp', as: 'hand', quiet: true })), ...(warnings.length ? { warnings } : {}) };
        } catch (e) {
          // (what the record does not take as it is waits, to be looked at)
          if (!(e instanceof SuggestionError)) throw e;
          deps.log?.('assistant_change_held', { kind: suggestion.kind, code: e.code });
        }
      }
      if (warnings.length) suggestion.warnings = warnings;
      return suggestion;
    },

    async send(user, body) {
      const kind = isPlainObject(body) ? body.kind : null;
      const published = isPlainObject(body) && ((kind === 'journey' && isPlainObject(body.journey)) || (kind === 'fact' && isPlainObject(body.fact)) || (kind === 'story' && isPlainObject(body.story)));
      if (!published || user.isAdmin || user.assistant !== undefined || deps.memberChanges === 'approve-first') return this.create(user, body, { via: 'web' });
      if (!(await allowToday(deps.kv, user.sub, 'profile-others', OTHERS_CHANGES_PER_DAY, now()))) throw new SuggestionError(429, 'too_many_changes', 'That is a great many changes for one day. Carry on tomorrow.');
      const made = await this.create(user, body, { via: 'web', hand: true });
      try {
        return await this.decide(user, made.id, { decision: 'approve' }, { as: 'hand', quiet: true });
      } catch (e) {
        await this.withdraw(user, made.id);
        throw e;
      }
    },

    async listMine(user) {
      // a change someone applied to a page at once themselves is not something sent for a decision: it is not listed
      const rows = await shownChanges(db, await db.query<SuggestionRow>("SELECT * FROM fh.suggestion WHERE author_id = $1 AND hidden_at IS NULL AND NOT (kind = 'profile' AND status = 'approved' AND decided_by IS NOT NULL AND decided_by = author_id AND coalesce(decided_via, via) = via) ORDER BY created_at DESC, id DESC LIMIT 200", [user.sub]));
      return (await withProfile(rows, await withAttachments(rows), user.sub)).map(ownerView);
    },

    async listByStatus(status, opts) {
      const limit = Math.min(500, Math.max(1, opts?.limit ?? 200));
      const rows = await db.query<SuggestionRow>('SELECT * FROM fh.suggestion WHERE status = $1 ORDER BY created_at DESC, id DESC LIMIT $2', [status, limit]);
      const list = await withProfile(rows, await withAttachments(rows), undefined, true);
      if (status === 'pending') {
        for (const x of list) {
          const replaces = x.kind === 'fact' || x.kind === 'journey' ? await replacedBy(db, x) : null;
          if (replaces) x.replaces = replaces;
        }
      }
      // a waiting picture tag that names someone new comes with the entries already in the record it may be
      const naming = status === 'pending' ? list.filter((x) => x.kind === 'tag' && newPersonOf(x.proposed?.tag)) : [];
      if (naming.length) {
        const snap = await tree.get();
        const accounts = await linkedPeople(db);
        for (const x of naming) x.candidates = candidatesFor(snap, newPersonOf(x.proposed?.tag) as NewPersonProposal, accounts).candidates;
      }
      return list;
    },

    async withdraw(user, id, opts) {
      const item = isId(id) ? await one(db, id) : null;
      if (!item || item.author_id !== user.sub || item.hidden_at !== null) throw new SuggestionError(404, 'not_found', 'That suggestion does not exist.');
      const at = new Date(now()).toISOString();
      const done = await db.execute("UPDATE fh.suggestion SET status = 'rejected', decided_at = $2, decided_by = $3, decided_role = 'sender', decided_via = $5, note = $4, updated_at = $2 WHERE id = $1 AND status = 'pending' AND hidden_at IS NULL", [id, at, user.sub, WITHDRAWN_NOTE, opts?.via ?? 'web']);
      if (!done) throw new SuggestionError(409, 'already_decided', 'That suggestion has already been decided.');
      await discarded(item);
      const row = (await one(db, id)) as SuggestionRow;
      // neither the page's value nor what was sent about it is told of something hidden meanwhile
      const shown = await shownChanges(db, [row]);
      const [withdrawn] = shown.length ? await withProfile(shown, await withAttachments(shown), user.sub) : await withAttachments([{ ...row, proposed: null }]);
      if (!withdrawn) throw new SuggestionError(404, 'not_found', 'That suggestion does not exist.');
      if (uploads && withdrawn.attachments?.length) await uploads.decided(withdrawn.attachments, id, 'rejected');
      deps.log?.('suggestion_withdrawn', { id, kind: item.kind });
      return ownerView(withdrawn);
    },

    async pendingTags(mediaId, authorId) {
      const rows = authorId
        ? await db.query<SuggestionRow>("SELECT * FROM fh.suggestion WHERE kind = 'tag' AND status = 'pending' AND hidden_at IS NULL AND author_id = $1 ORDER BY created_at, id LIMIT 200", [authorId])
        : await db.query<SuggestionRow>("SELECT * FROM fh.suggestion WHERE kind = 'tag' AND status = 'pending' AND hidden_at IS NULL ORDER BY created_at, id LIMIT 500");
      const out: { id: string; by: string; tag: TagRequest; created: string }[] = [];
      for (const r of rows) {
        const tag = r.proposed?.tag as TagRequest | undefined;
        if (tag && tag.mediaId === mediaId) out.push({ id: r.id, by: r.author_id, tag, created: iso(r.created_at) ?? '' });
      }
      return out;
    },

    async declinedTags(mediaId, authorId) {
      // withdrawn ones are closed by their sender (decided_by is the author): not turned down
      const rows = await db.query<SuggestionRow>("SELECT * FROM fh.suggestion WHERE kind = 'tag' AND status = 'rejected' AND hidden_at IS NULL AND author_id = $1 AND (decided_by IS NULL OR decided_by <> $1) ORDER BY decided_at DESC, id DESC LIMIT 200", [authorId]);
      const out: { id: string; tag: TagRequest; created: string; decidedAt: string; note: string }[] = [];
      for (const r of rows) {
        const tag = r.proposed?.tag as TagRequest | undefined;
        if (tag && tag.mediaId === mediaId) out.push({ id: r.id, tag, created: iso(r.created_at) ?? '', decidedAt: iso(r.decided_at) ?? '', note: r.note ?? '' });
      }
      return out;
    },

    async listFor(what, limit = 50) {
      const [column, value] = 'actionId' in what ? ['action_id', what.actionId] : ['wall_id', what.wallId];
      const rows = await shownChanges(db, await db.query<SuggestionRow>(`SELECT * FROM fh.suggestion WHERE ${column} = $1 AND hidden_at IS NULL ORDER BY created_at DESC, id DESC LIMIT $2`, [value, limit]));
      return withAttachments(rows);
    },

    async get(id) {
      if (!isId(id)) return null;
      const row = await one(db, id);
      return row ? (await withProfile([row], await withAttachments([row])))[0] : null;
    },

    async decide(admin, id, body, opts) {
      const via = opts?.via ?? 'web';
      const as = opts?.as;
      if (as && isPlainObject(body)) body = Object.fromEntries(['decision', 'note', ...(as === 'subject' ? [] : ['acceptCurrent', 'allowDuplicate', 'existingPersonId'])].filter((k) => k in (body as object)).map((k) => [k, (body as Record<string, unknown>)[k]]));
      if (as === 'hand' && via === 'mcp' && admin.assistantChanges !== true) throw new SuggestionError(403, 'forbidden', 'Only an assistant whose family member lets it make changes may do that.');
      if (via === 'mcp' && !as && admin.assistantAdmin !== true) throw new SuggestionError(403, 'forbidden', 'Only an assistant that an administrator has let act as one may decide.');
      const input = validateDecisionInput(body);
      if (!isId(id)) throw new SuggestionError(404, 'not_found', 'That suggestion does not exist.');
      const sent = await one(db, id);
      // what an administrator hid is decided by nobody until it is shown again: an assistant is not told that it is there
      const hidden = (): never => {
        throw via === 'mcp' ? new SuggestionError(404, 'not_found', 'That suggestion does not exist.') : new SuggestionError(409, 'hidden', 'This is hidden. Show it again first (Admin, “Hidden”), then decide it.');
      };
      if (!sent || ((as === 'own' || as === 'hand') && (sent.author_id !== admin.sub || (as === 'own' && sent.via !== 'mcp') || sent.hidden_at !== null))) throw new SuggestionError(404, 'not_found', 'That suggestion does not exist.');
      if (sent.hidden_at !== null) hidden();
      // a draft for a story that has moved since is for the story where it is now
      const item = (await followStoryMoves(db, [sent]))[0]!;
      if (item.status !== 'pending') throw new SuggestionError(409, 'already_decided', 'That suggestion has already been decided.');
      if (via === 'mcp' && !as && !ownPiece(admin, item)) throw new SuggestionError(403, 'sent_by_others', OF_OTHERS);
      if (via === 'mcp' && !as && input.decision === 'approve') {
        // a removal, a picture (or anything with a scan or photograph attached) is for a person to look at
        // (what keeping it would take out of the rows as they are is looked at once it is planned, `refuseTaking`)
        const patched = (Array.isArray(input.patch) ? input.patch : [input.patch]).some((p) => isPlainObject(p) && isPlainObject(p.fields) && !Object.values(p.fields).every(there));
        if (patched || needsPerson(item) || (await replacedBy(db, item)) !== null || (await db.query('SELECT 1 FROM fh.attachment WHERE suggestion_id = $1 LIMIT 1', [id])).length) {
          throw new SuggestionError(403, 'needs_person', TAKES_OUT);
        }
      }

      const role = !as ? 'admin' : as === 'subject' ? 'subject' : item.person_id !== null && item.person_id === admin.personId ? 'self' : 'member';
      let untagged: { mediaId: string; personId: string }[] = [];
      if ((as === 'own' || as === 'hand') && input.decision === 'approve') {
        const asks = await ownKeep(admin, item);
        if (Array.isArray(asks)) untagged = asks;
        else return asks;
      }

      let ops: PatchOp[] | null = null;
      if (input.patch !== undefined) {
        const check = validatePatch(input.patch, patchContext(await tree.get()));
        if (!check.ok) throw new SuggestionError(400, 'invalid_patch', check.message);
        ops = check.ops;
        const relation = item.proposed?.relation;
        if ((relation === 'step-parent' || relation === 'adoptive-parent') && ops.some((op) => op.op === 'set' && 'parents' in op.fields)) {
          throw new SuggestionError(400, 'invalid_patch', 'A step-parent or adoptive parent is not recorded as a parent link. Use "adoptive" for adoptive parents; step-parents come from marriages.');
        }
      }

      // approving a story pitch records that it is wanted, and changes nothing else
      if (item.kind === 'story-pitch' && ops) throw new SuggestionError(400, 'invalid_decision', 'A story pitch is only accepted or declined.');

      // what an approval publishes as it stands: a chapter draft, or a picture tag
      let draft: StoryDraft | null = null;
      let slug = '';
      // its new pictures, which wait with it: approving keeps those the text shows
      const pictures = item.kind === 'story' ? draftPictures(item.proposed) : [];
      // set for a new version of a chapter: the version it was written against
      const base = item.kind === 'story' && typeof item.proposed?.base === 'string' ? item.proposed.base : null;
      // one sent before it had to say: it names a story that is there, and not which version of it it was written against
      let unread = false;
      if (input.decision === 'approve' && item.kind === 'story' && (input.story !== undefined || item.proposed?.story !== undefined)) {
        const snap = await tree.get();
        // (a picture or a person hidden since it was sent is not published; what the chapter has of them stays)
        draft = checkedDraft(input.story ?? (await draftShown(db, item.proposed?.story as StoryDraft)), snap, pictures, Array.isArray(item.sources) ? item.sources : []);
        slug = draft.slug ?? slugOf(draft.title);
        if (!slug) throw new SuggestionError(400, 'invalid_story', 'Give the chapter an address (slug): its title has no letters or digits to make one from.');
        // a new version of a chapter is of that chapter, whatever an edited version says
        if (base !== null) slug = draft.slug = (item.proposed?.story as StoryDraft).slug as string;
        // a draft without an address, or sent as a new chapter, never lands on one that is there
        else if (!draft.slug || item.proposed?.newStory === true || !(await loadChapter(db, slug))) slug = await freeSlug(db, slug);
        else unread = true;
      } else if (input.story !== undefined) throw new SuggestionError(400, 'invalid_decision', 'Only a chapter draft can be approved with a chapter.');
      let journey: ValidatedJourney | null = null;
      // what is proposed names a journey or a record that is there, and changes it
      let changesOne = false;
      if (input.decision === 'approve' && item.kind === 'journey' && (input.journey !== undefined || item.proposed?.journey !== undefined)) {
        const snap = await tree.get();
        journey = checkedJourney(input.journey ?? item.proposed?.journey, snap);
        changesOne = journey.record.id !== '';
        if (input.journey === undefined && isPlainObject(item.proposed?.places)) for (const [k, v] of Object.entries(item.proposed.places)) if (!journey.hints.has(k)) journey.hints.set(k, v as PlaceHint);
        if (!journey.record.id) {
          // a proposal without an id is a new journey: it never lands on one that is there
          const base = slugOf(journey.record.title).slice(0, 70) || 'journey';
          const taken = new Set((await db.query<{ id: string }>('SELECT id FROM fh.journey WHERE id = $1 OR id LIKE $2', [base, `${base}-%`])).map((r) => r.id));
          let slugId = base.length < 2 || base === 'arcs' ? `${base}-1` : base;
          for (let n = 2; taken.has(slugId); n++) slugId = `${base}-${n}`;
          journey.record.id = slugId;
        }
      } else if (input.journey !== undefined) throw new SuggestionError(400, 'invalid_decision', 'Only a proposed journey can be approved with a journey.');
      let fact: ReadFact | null = null;
      if (input.decision === 'approve' && item.kind === 'fact' && (input.fact !== undefined || item.proposed?.fact !== undefined)) {
        const raw = input.fact ?? item.proposed?.fact;
        // with an id the proposal changes that record; without, it is a new one
        const given = isPlainObject(raw) && typeof raw.id === 'string' && raw.id ? raw.id : undefined;
        changesOne = given !== undefined;
        const type = isPlainObject(raw) && typeof raw.type === 'string' ? raw.type : '';
        fact = checkedFact(raw, await tree.get(), await organizationIndex(db), given ?? ((PROPOSABLE_FACTS as readonly string[]).includes(type) && FACTS[type as FactType].key.length === 1 ? newFactId(FACTS[type as FactType], now()) : undefined));
      } else if (input.fact !== undefined) throw new SuggestionError(400, 'invalid_decision', 'Only a proposed record can be approved with a record.');
      // a picture tag: turning it down takes a reason; approving one that names someone new makes them, or links someone else
      const asked = item.kind === 'tag' ? ((item.proposed?.tag as TagRequest | undefined) ?? null) : null;
      if (item.kind === 'tag' && input.decision === 'reject' && (!input.note || input.note.length < TAG_REASON_MIN || input.note.length > TAG_REASON_MAX)) {
        throw new SuggestionError(400, 'reason_required', `Say in a few words why it is turned down (${TAG_REASON_MIN} to ${TAG_REASON_MAX} characters, in note). The member is told.`);
      }
      // an administrator's "don't keep" of a change to a page needs no reason (the owner's rule); one given is logged and shown to the sender
      if (item.kind === 'profile' && input.decision === 'reject' && input.note && input.note.length > TAG_REASON_MAX) {
        throw new SuggestionError(400, 'invalid_decision', `The reason can be at most ${TAG_REASON_MAX} characters.`);
      }
      const naming = asked && !asked.personId ? (asked.newPerson ?? null) : null;
      // a family link that makes a new person: the administrator may link someone in the record instead, or make them
      const linkChange = item.kind === 'profile' && isPlainObject(item.proposed?.change) ? (item.proposed.change as unknown as ProfileChange) : null;
      const newInLink = linkChange ? newPersonIn(linkChange.op) : null;
      const alone = linkChange?.op.op === 'person-add';
      if (alone && input.existingPersonId !== undefined) throw new SuggestionError(400, 'invalid_decision', 'This person is linked to nobody: if they are in the record already, turn it down.');
      if ((input.existingPersonId !== undefined || input.person !== undefined) && !(input.decision === 'approve' && (naming || newInLink))) {
        throw new SuggestionError(400, 'invalid_decision', 'Only a picture tag or a family link that names someone not in the tree yet can be approved with existingPersonId or person.');
      }
      const tag = input.decision === 'approve' && asked ? asked : null;
      // a change to a page that waited (a member whose link is self-confirmed): applied as it would have been, checked against the page now
      let profileChange = item.kind === 'profile' && input.decision === 'approve' && isPlainObject(item.proposed?.change) ? (item.proposed.change as unknown as ProfileChange) : null;
      if (profileChange && newInLink && profileChange.op.op === 'person-add') {
        const person = input.person ? { ...input.person, relative: undefined } : newInLink;
        profileChange = { ...profileChange, op: { ...profileChange.op, person } };
        if (input.allowDuplicate !== true) {
          try {
            await refuseNamesake(db, await tree.get(), person);
          } catch (e) {
            if (e instanceof TagError) throw new SuggestionError(e.status, e.code, e.message.replace('Tag that person instead', 'Turn this down, or send {allowDuplicate: true}'), e.extra);
            throw e;
          }
        }
      }
      if (profileChange && newInLink && profileChange.op.op === 'connection-add') {
        if (input.existingPersonId !== undefined) {
          if (!(await tree.get()).index.pos.has(input.existingPersonId)) throw new SuggestionError(400, 'invalid_person', 'Choose someone who is in the record.');
          profileChange = { ...profileChange, op: { ...profileChange.op, other: { personId: input.existingPersonId } } };
        } else {
          const person = input.person ? { ...input.person, relative: undefined } : newInLink;
          profileChange = { ...profileChange, op: { ...profileChange.op, other: { newPerson: person } } };
          if (input.allowDuplicate !== true) {
            try {
              await refuseNamesake(db, await tree.get(), person);
            } catch (e) {
              if (e instanceof TagError) throw new SuggestionError(e.status, e.code, e.message.replace('Tag that person instead', 'Link that person ({existingPersonId})'), e.extra);
              throw e;
            }
          }
        }
      }
      if (input.acceptCurrent && item.kind !== 'profile' && base === null && !unread) throw new SuggestionError(400, 'invalid_decision', 'Only a change to a page or a chapter can be approved with acceptCurrent.');
      const profileSnap = profileChange ? await tree.get() : null;
      const profileAuthor = profileChange ? ((await db.query<{ person_id: string | null }>('SELECT person_id FROM fh.account WHERE id = $1', [item.author_id]))[0]?.person_id ?? null) : null;
      let tagSnap: Snapshot | null = null;
      let tagAuthor: string | null = null;
      if (tag) {
        tagAuthor = (await db.query<{ person_id: string | null }>('SELECT person_id FROM fh.account WHERE id = $1', [item.author_id]))[0]?.person_id ?? null;
        tagSnap = await tree.get();
        if (input.existingPersonId !== undefined) {
          if (!tagSnap.index.pos.has(input.existingPersonId)) throw new SuggestionError(400, 'invalid_person', 'Choose someone who is in the record.');
          if (input.existingPersonId === tag.replacesId) throw new SuggestionError(400, 'invalid_person', 'That is the person the box names now. Choose someone else, or turn the request down.');
        } else if (naming && input.allowDuplicate !== true) {
          try {
            await refuseNamesake(db, tagSnap, input.person ?? naming);
          } catch (e) {
            if (e instanceof TagError) throw new SuggestionError(e.status, e.code, e.message.replace('Tag that person instead', 'Link that person ({existingPersonId})'), e.extra);
            throw e;
          }
        }
      }

      const nowMs = now();
      const decidedAt = new Date(nowMs).toISOString();
      const status: SuggestionStatus = input.decision === 'approve' ? 'approved' : 'rejected';
      const patch = ops ? (ops.length === 1 ? ops[0] : ops) : undefined;
      const changes = ops;
      // the source the scans of an approved record are filed under: the one source the proposal sent, as the
      // record now cites it; with several the choice is the administrator's (they are left unfiled)
      let scanSource: number | null = null;
      try {
        await db.tx(async (q) => {
          // One admin wins: only a suggestion that is still pending can be decided.
          const locked = await q.execute("UPDATE fh.suggestion SET status = $2, decided_at = $3, decided_by = $4, note = $5, patch = $6, decided_via = $7, updated_at = $3 WHERE id = $1 AND status = 'pending' AND hidden_at IS NULL", [id, status, decidedAt, admin.sub, input.note ?? null, patch ?? null, via]);
          if (!locked && ((await one(q, id))?.hidden_at ?? null) !== null) hidden();
          if (!locked) throw new SuggestionError(409, 'already_decided', 'That suggestion has already been decided.');
          if (item.kind === 'profile' || as) await q.execute('UPDATE fh.suggestion SET decided_role = $2 WHERE id = $1', [id, role]);
          for (const u of untagged) await q.execute('DELETE FROM fh.media_person WHERE media_id = $1 AND person_id = $2', [u.mediaId, u.personId]);
          // who turned it down, and why if they said, go to the audit trail with the decision
          if (item.kind === 'profile' && status === 'rejected' && !as) await writeAudit(q, nowMs, admin, { action: 'profile-change-declined', kind: 'suggestion', target: id, reason: input.note ?? '', detail: { role: 'admin' } });
          if (profileChange && profileSnap && (item.person_id || alone)) {
            const plan = new Plan();
            const applied = await planProfileChange(q, plan, profileSnap, profileChange, {
              personId: item.person_id ?? '',
              role: profileAuthor === item.person_id ? 'self' : 'admin',
              authorPersonId: profileAuthor,
              accountId: item.author_id,
              authorName: (profileAuthor && briefById(profileSnap, profileAuthor)?.name) || item.author_name,
              at: decidedAt,
              suggestionId: id,
              byAdmin: !as,
              sourceOptional: false,
              inSet: item.batch_id !== null,
              acceptCurrent: input.acceptCurrent === true,
              ...(as ? { unsaid: true as const } : {}),
            });
            const unsaid = as && profileChange.op.op.startsWith('connection-') ? await hiddenInTheWay(q, profileSnap, item.person_id ?? '', profileChange.op as ConnectionOp) : [];
            plan.reasonForAll(as === 'own' ? `Sent through an assistant of account ${item.author_id}, who kept it themselves.${unsaid.length ? ` ${unsaid.join(' ')}` : ''}` : `Proposed by account ${item.author_id}; approved by an administrator (account ${admin.sub})${via === 'mcp' ? ' through an assistant' : ''}.`);
            if (via === 'mcp' && !as) await refuseTaking(q, plan);
            await plan.applyIn(q, { actor: madeBy(admin, item), nowMs });
            await q.execute('UPDATE fh.suggestion SET proposed = $2 WHERE id = $1', [id, { ...(item.proposed ?? {}), applied: { fields: applied.fields, sources: applied.sources, made: applied.made, noop: applied.noop, shown: applied.shown } }]);
          }
          // a turned-down picture tag: who, when and why go to the audit trail (the change log), with the decision
          if (asked && status === 'rejected') await writeAudit(q, nowMs, admin, { action: 'tag-request-declined', kind: 'suggestion', target: id, reason: input.note ?? '', detail: { op: asked.op, newPerson: !!naming } });
          if (draft || tag || journey || fact) {
            const plan = new Plan();
            // The sources sent with a journey or a record become sources of the record and are cited by
            // what the approval writes: the same link, or the same written citation, is the same source; anything else is added.
            const cited: number[] = [];
            if (journey || fact) {
              let next = Math.max(SITE_SOURCE_BASE, Number((await q.query<{ n: number | string | null }>('SELECT max(number) AS n FROM fh.source'))[0]?.n ?? 0)) + 1;
              for (const sent of Array.isArray(item.sources) ? item.sources : []) {
                if (!sent || !sent.title || (!sent.url && !sent.citation)) continue;
                const same = sent.n ? (await q.query<{ number: number }>('SELECT number FROM fh.source WHERE number = $1 AND hidden_at IS NULL', [sent.n]))[0] : sent.url ? (await q.query<{ number: number }>('SELECT number FROM fh.source WHERE url = $1 AND hidden_at IS NULL ORDER BY number LIMIT 1', [sent.url]))[0] : (await q.query<{ number: number }>('SELECT number FROM fh.source WHERE title = $1 AND says = $2 AND ($3::text IS NULL OR quote = $3) AND hidden_at IS NULL ORDER BY number LIMIT 1', [sent.title, sent.citation, sent.quote ?? null]))[0];
                if (same) {
                  if (!cited.includes(Number(same.number))) cited.push(Number(same.number));
                  continue;
                }
                const source: Source = { n: next++, title: sent.title, url: sent.url ?? '', kind: sent.told ? FAMILY_STATEMENT_KIND : 'other', checked: sent.told ? 'statement' : 'suggested', from: 'suggestion' };
                if (sent.citation || sent.says) source.says = sent.citation ?? sent.says;
                if (sent.quote) source.quote = sent.quote;
                plan.insert(SOURCE_SPEC, sourceRow(source, () => false), { position: source.n, ...(sent.read ? { read_as: READ_AS_STORED[sent.read] } : {}), ...(sent.told ? { access: 'private' } : {}) });
                plan.log({ table: 'source', rowId: sourceIdOf(source.n), action: 'create', before: null, after: source, suggestionId: id });
                await planCopyNote(q, plan, source, { accountId: item.author_id, at: decidedAt, byAdmin: !as, suggestionId: id });
                cited.push(source.n);
              }
              if (journey) for (const n of cited) if (!journey.record.src.includes(n)) journey.record.src.push(n);
              if (fact) attachSources(fact, cited);
              const sent = (Array.isArray(item.sources) ? item.sources : []).filter((x) => x && x.title && (x.url || x.citation));
              if (fact && sent.length === 1 && cited.length === 1) scanSource = cited[0];
            }
            // what it writes over, read inside this transaction: kept with the suggestion, and still about whom it was
            const replaced = fact ? await replacedFact(q, fact) : journey && changesOne ? await replacedJourney(q, journey.record.id) : null;
            if (changesOne && !replaced) throw new SuggestionError(409, 'conflict', 'What this changes is not in the record any more. Turn it down.');
            if (fact && replaced?.of && replaced.of !== (await peopleOfFact(q, fact)).of) throw new SuggestionError(409, 'conflict', 'This would move a record from one person to another. Turn it down, and change each of them on their own page.');
            const was = replaced ? { replaced: replaced.before } : {};
            if (fact) {
              const stored = await loadFact(q, fact.spec, fact.row);
              const out = await planFact(q, plan, fact, { origin: 'site', suggestionId: id, stored });
              await q.execute('UPDATE fh.suggestion SET proposed = $2 WHERE id = $1', [id, { ...(item.proposed ?? {}), ...was, fact: { type: fact.spec.type, ...out.after } }]);
            }
            if (journey) {
              await planJourney(q, plan, journey.record, { hints: journey.hints, origin: 'site', contributedBy: item.author_id, suggestionId: id });
              // the suggestion keeps the journey as it was written, under the id it got
              await q.execute('UPDATE fh.suggestion SET proposed = $2 WHERE id = $1', [id, { ...(item.proposed ?? {}), ...was, journey: journey.record }]);
            }
            if (draft) {
              // the chapter as it is now, read inside this transaction: somebody else's text is not written over unseen
              if ((base !== null || unread) && input.acceptCurrent !== true) {
                const now = await loadChapter(q, slug);
                if (now?.version !== base) throw new SuggestionError(409, 'changed_since', 'The chapter has changed since this was written. Look at what publishing it would change, then send {acceptCurrent: true} to publish it anyway, or turn it down.', { currentVersion: now?.version ?? null });
              }
              const { story, slug: address } = await planPublishStory(q, plan, draft, slug, { authorId: item.author_id, suggestionId: id, at: decidedAt, sources: Array.isArray(item.sources) ? item.sources : [] });
              for (const p of pictures.filter((x) => shows(draft as StoryDraft)(x.id))) await planKeepPicture(q, plan, p.id, { at: decidedAt, suggestionId: id, about: { story: address } });
              if (typeof item.proposed?.pitchId === 'string') await markPitchWritten(q, item.proposed.pitchId, { slug: address, suggestionId: id, adminId: admin.sub, at: decidedAt });
              // the suggestion keeps the chapter as it was published, under the address it got
              await q.execute('UPDATE fh.suggestion SET proposed = $2 WHERE id = $1', [id, { ...(item.proposed ?? {}), story: { ...story, slug: address } }]);
            }
            if (tag && tagSnap) {
              const made = await planTagRequest(q, plan, tagSnap, tag, {
                accountId: item.author_id,
                suggestionId: id,
                // who proposed the person is kept with every record the approval writes
                personReason: `Named in a picture by ${briefById(tagSnap, tagAuthor ?? '')?.name || item.author_name || 'a member'} (account ${item.author_id}); tag request ${id}`,
                ...(input.existingPersonId !== undefined ? { personId: input.existingPersonId } : {}),
                ...(input.person !== undefined ? { newPerson: input.person } : {}),
              });
              // the suggestion keeps who the tag went to: the person made, or the one linked instead
              if (naming) await q.execute('UPDATE fh.suggestion SET proposed = $2 WHERE id = $1', [id, { ...(item.proposed ?? {}), outcome: { personId: made.personId, created: made.created, ...(made.attached !== undefined ? { attached: made.attached } : {}) } }]);
            }
            if (via === 'mcp' && !as) await refuseTaking(q, plan);
            await plan.applyIn(q, { actor: madeBy(admin, item), nowMs });
          }
          if (!changes) return;
          // the patch becomes row changes, here, in the same transaction
          const { people } = await loadPeopleFull(q, peopleOfPatch(changes));
          const next = Math.max(SITE_SOURCE_BASE, Number((await q.query<{ n: number | string | null }>('SELECT max(number) AS n FROM fh.source'))[0]?.n ?? 0)) + 1;
          const result = applyOps(changes, people, next);
          const plan = new Plan();
          for (const s of result.sources) {
            plan.insert(SOURCE_SPEC, sourceRow(s, () => false), { position: s.n });
            plan.log({ table: 'source', rowId: sourceIdOf(s.n), action: 'create', before: null, after: s, suggestionId: id });
            // (an administrator adds this one, in place of what was sent)
            await planCopyNote(q, plan, s, { accountId: admin.sub, at: decidedAt, byAdmin: true, via });
          }
          await planPeople(q, plan, result.people, { suggestionId: id, siteEdit: { by: admin.sub, at: decidedAt } });
          if (via === 'mcp' && !as) await refuseTaking(q, plan);
          await plan.applyIn(q, { actor: madeBy(admin, item), nowMs });
        });
      } catch (e) {
        if (e instanceof ProfileError) throw new SuggestionError(e.status, e.code, e.message, e.extra);
        if (e instanceof PatchError) throw new SuggestionError(409, 'conflict', `${e.message} Reload and look at the suggestion again.`);
        if (e instanceof TagError) throw new SuggestionError(409, 'conflict', `${e.message} The tag cannot be applied as it was asked for; turn it down, or tag the picture yourself.`);
        // a foreign key or unique violation: the record moved between the check and the write
        if (sqlState(e) === '23514') throw new SuggestionError(409, 'conflict', 'A value of the record is not one the record takes. Edit it, or reject it.');
        if (sqlState(e) === '23503' || sqlState(e) === '23505') throw new SuggestionError(409, 'conflict', 'The record changed while this was being approved. Reload and try again.');
        throw e;
      }
      if (patch || draft || tag || journey || fact || profileChange) tree.invalidate();
      if (untagged.length) await deps.askInPicture?.(admin, untagged);
      const decided = await this.get(id);
      if (uploads && decided?.attachments?.length) await uploads.decided(decided.attachments, id, status);
      // An approved record's scans become files of the source it cites. Not in the approval's transaction: the
      // clean copy a file is made from exists only once the approval is through (uploads.decided, above), and a
      // file that cannot be filed leaves the decision standing, for an administrator to file by hand.
      let filed = 0;
      if (fact && status === 'approved' && decided?.attachments?.length) {
        if (scanSource === null || !deps.fileUnderSource) deps.log?.('suggestion_scans_left_for_admin', { id, attachments: decided.attachments.length, sources: Array.isArray(item.sources) ? item.sources.length : 0 });
        else {
          for (const a of decided.attachments) {
            try {
              await deps.fileUnderSource(admin, scanSource, a.id);
              filed++;
            } catch (e) {
              deps.log?.('suggestion_scan_not_filed', { id, attachment: a.id, code: e instanceof Error && 'code' in e ? String((e as { code: unknown }).code) : 'error' });
            }
          }
          if (filed) tree.invalidate();
        }
      }
      // (a story turned down keeps its pictures: its writer may change it and send it again)
      if (status === 'rejected' && item.kind !== 'story') await discarded(item);
      if (draft) await dropPictures(item, pictures.map((p) => p.id).filter((x) => !shows(draft as StoryDraft)(x)));
      // the sender of a change to a page is told how it was decided (a change they applied themselves is not "decided")
      if (item.kind === 'profile' && deps.profileDecided && item.author_id !== admin.sub && !opts?.quiet) {
        try {
          await deps.profileDecided(item.author_id, { approved: status === 'approved', line: item.summary, ...(input.note ? { reason: input.note } : {}), by: { role: 'admin', via } });
        } catch (e) {
          deps.log?.('profile_decided_notice_failed', { id, reason: e instanceof Error ? e.name : 'unknown' });
        }
      }
      // the member is told, by email, that their picture tag was turned down and why (never for an approval)
      if (asked && status === 'rejected' && deps.tagDeclined) {
        try {
          await deps.tagDeclined(item.author_id, { mediaId: asked.mediaId, reason: input.note ?? '', by: { role: as ? 'member' : 'admin', via } });
        } catch (e) {
          deps.log?.('tag_declined_notice_failed', { id, reason: e instanceof Error ? e.name : 'unknown' });
        }
      }
      deps.log?.('suggestion_decided', { id, status, via, role, patch: !!patch, story: !!draft, tag: !!tag, journey: !!journey, ...(filed ? { filed, source: scanSource } : {}) });
      return decided ?? toSuggestion({ ...item, status }, []);
    },

    async remove(admin, id, body) {
      const reason = auditReason(body);
      if (!reason) throw new SuggestionError(400, 'reason_required', 'Say why this is being removed. The reason is kept; the content is not.');
      const item = isId(id) ? await one(db, id) : null;
      if (!item) throw new SuggestionError(404, 'not_found', 'No such suggestion.');
      // Files first, then the rows: a failure part-way leaves the suggestion in the queue, so the
      // removal can simply be asked for again.
      const attached = await db.query<{ id: string }>('SELECT id FROM fh.attachment WHERE suggestion_id = $1', [id]);
      if (attached.length && !uploads) throw new SuggestionError(503, 'unavailable', 'Attachments cannot be removed right now.');
      let versions = 0;
      for (const a of attached) versions += (await uploads?.remove(a.id))?.versions ?? 0;
      const changeKept = item.status === 'approved' && item.patch !== null;
      await db.tx(async (q) => {
        await q.execute('DELETE FROM fh.attachment WHERE suggestion_id = $1', [id]);
        await q.execute('DELETE FROM fh.suggestion WHERE id = $1', [id]);
        // what the change log kept of the approved change stays; its link to the suggestion's text is gone with the text
        await writeAudit(q, now(), admin, { action: 'suggestion-removed', target: id, reason, detail: { status: item.status, attachments: attached.length, versions, changeKept } });
      });
      await discarded(item);
      deps.log?.('suggestion_removed', { id, attachments: attached.length, versions });
      return { id, attachments: attached.length, versions, changeKept };
    },

    async removeAttachment(admin, uploadId, body) {
      const reason = auditReason(body);
      if (!reason) throw new SuggestionError(400, 'reason_required', 'Say why this is being removed. The reason is kept; the content is not.');
      const gone = uploads ? await uploads.remove(uploadId) : null;
      if (!gone) throw new SuggestionError(404, 'not_found', 'No such file.');
      await db.tx(async (q) => {
        if (gone.suggestionId) await q.execute('UPDATE fh.suggestion SET attachments_removed = attachments_removed + 1, updated_at = $2 WHERE id = $1', [gone.suggestionId, new Date(now()).toISOString()]);
        await writeAudit(q, now(), admin, { action: 'attachment-removed', target: uploadId, reason, detail: { versions: gone.versions, ...(gone.suggestionId ? { suggestion: gone.suggestionId } : {}) } });
      });
      return gone;
    },

    async setHidden(admin, id, hidden, body) {
      const reason = auditReason(body);
      if (hidden && !reason) throw new SuggestionError(400, 'reason_required', 'Say why this is being hidden.');
      const at = new Date(now()).toISOString();
      await db.tx(async (q) => {
        const done = await q.execute('UPDATE fh.suggestion SET hidden_at = $2, hidden_by = $3, updated_at = $4 WHERE id = $1', [id, hidden ? at : null, hidden ? admin.sub : null, at]);
        if (!done) throw new SuggestionError(404, 'not_found', 'No such suggestion.');
        await q.execute('UPDATE fh.attachment SET hidden_at = $2, hidden_by = $3, updated_at = $4 WHERE suggestion_id = $1', [id, hidden ? at : null, hidden ? admin.sub : null, at]);
        await writeAudit(q, now(), admin, { action: hidden ? 'hidden' : 'unhidden', kind: 'suggestion', target: id, reason: reason ?? '' });
      });
    },
  };
}
