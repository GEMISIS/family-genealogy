/**
 * Reading a person's page for changing it, and changing it: `get_person_for_update`, `update_person`,
 * `add_person`, and the sets in `list_my_suggestions`.
 *
 * Nothing here has rules of its own about who may change what. A set of changes is
 * `deps.profileEdits.submitSet(user, id, body, {via: 'mcp', asAdmin?})`, someone new is `addPerson`, and a
 * structured record is a suggestion of kind `fact` in the same set. `asAdmin` is said only when the account
 * lets its assistants act as the administrator it is; removals and pictures wait for a person all the same
 * (core/removals.ts). What this file adds is the shape: ids to name, plain words for what happened, and for
 * a refused set what is wrong with each change and how to put it right.
 */
import type { Warning } from '../core/cited';
import type { SourceRef, ProfileEdit, SendOptions, SetResult, ChangeView, Outcome, LifeItem } from '../core/profile-changes';
import { isLiving, recordSaysDied } from '../core/deaths';
import { shownChanges } from '../core/hidden-changes';
import { LIFE_EVENT_KINDS, MAX_SET_CHANGES, MAX_SOURCE_REFS, MAX_STORY_SOURCE_REFS, PROFILE_NAME_KINDS, ProfileError, sourceRefs, stateOf } from '../core/profile-changes';
import { JOURNEY_KINDS, JOURNEY_MEANS } from '../core/journeys';
import { END_REASONS, PARENT_KINDS, PARTNER_KINDS, SIBLING_KINDS } from '../core/profile-links';
import type { Snapshot } from '../core/snapshot';
import { MAX_SET_ROWS, SuggestionError, storyContext } from '../core/suggestions';
import { StoryDraftError } from '../core/blocks';
import { NARRATIVE_MAX } from '../core/narrative';
import { LIFE_STORY, validateStoryMd } from '../core/story-md';
import type { LikelyPerson } from '../core/setup';
import { candidatesFor, validateNewPerson } from '../core/tag-people';
import { TagError } from '../db/tag-writer';
import { yearIn } from '../db/records';
import { isId, isPlainObject } from '../core/validate';
import type { FactType, ReadFact } from '../db/facts';
import { ASSOCIATION_KINDS, BATTLE_KINDS, DISPOSITIONS, ENDED_AS, FACTS, FactError, MILESTONE_KINDS, NAME_KINDS, OUTCOMES, PRESENCE, PROPOSABLE_FACTS, organizationIndex, readFact } from '../db/facts';
import { selectIn } from '../db/sync';
import type { Row } from '../db/types';
import { iso } from '../core/profile';
import { noPerson, resolvePerson } from './args';
import { SCOPE_EXPLANATION } from './person';
import type { WebFile } from './web-files';
import { FILES_MS, MAX_WEB_FILES, PICTURE_KEYS, SCANS_HELP, STORY_PICTURES_HELP, fetchFiles, notTooMany, peopleOpen, pictureOp, readScans, storyPictures } from './web-files';
import { PEOPLE_IDS, PERSON_ID, ToolError, brief, lean, object, profileUrl, ref, shorten, siteUrl } from './shared';
import { DRY_RUN, DRY_SAID, FIXES, SOURCES, refusal, sourcesOf, warnings } from './sources';
import type { Fault as CallFault, ToolContext, ToolDefinition } from './shared';

type Args = Record<string, unknown>;

const FORM_BUDGET = 15_000;
const MAX_RECORDS = 20;
const SETS_SHOWN = 20;

/** How this caller's changes are sent. */
export const sending = (ctx: ToolContext): SendOptions & { via: 'mcp' } => ({ via: 'mcp', ...(ctx.user.assistantAdmin ? { asAdmin: true } : {}), ...(ctx.user.assistantChanges ? { asMember: true } : {}) });

const WAITS: Record<string, string> = { admin: 'waits for an administrator', subject: 'waits for the person it is about', parent: 'waits for a parent of the child it is about' };
const ON_SITE = 'waits for an administrator on the site';
const WITH_SCANS = `${ON_SITE}, because a scan came with it`;
const AT_ONCE = 'applied at once';
/** What the family member can do about what waits. */
const THEIRS = 'The family member can keep or decline it themselves on the site (their account page, under AI assistant), and so can an administrator.';

// ---------------------------------------------------------------------------------------------
// refusals
// ---------------------------------------------------------------------------------------------

interface Fault extends CallFault {
  /** "changes[2]", "records[0]". */
  at: string;
  message: string;
  candidates?: unknown;
}

const lookalike = (c: LikelyPerson): string => `${c.personId} (${c.name}${c.born || c.died ? `, ${c.born ?? '?'} – ${c.died ?? (c.living ? '' : '?')}` : ''})`;

function refusedSet(faults: readonly Fault[], sent: readonly unknown[] = []): never {
  // (a life story has a topic of its own)
  for (const f of faults) if (tellsLife(sent[Number(/^changes\[(\d+)\]/.exec(f.at)?.[1] ?? NaN)])) f.topic = 'life_story';
  const order = (f: Fault) => (f.at.startsWith('records') ? 1000 : 0) + Number(/\d+/.exec(f.at)?.[0] ?? 0);
  const lines = [...faults].sort((a, b) => order(a) - order(b)).map((f) => {
    const people = Array.isArray(f.candidates) && f.candidates.length ? ` On record already: ${(f.candidates as LikelyPerson[]).slice(0, 5).map(lookalike).join('; ')}.` : '';
    return `- ${f.at} (${f.code}): ${f.message}${people}${FIXES[f.code] ? ` Fix: ${FIXES[f.code]}` : ''}`;
  });
  throw new ToolError(`Refused (invalid_set): nothing was sent, because ${faults.length === 1 ? 'one entry' : `${faults.length} entries`} cannot be taken as sent (counted from 0). Correct and send the whole call again.\n${lines.join('\n')}`, { code: faults.length === 1 ? faults[0]!.code : 'invalid_set', argument: faults[0]!.at, faults });
}

/** Whether a change as sent has a life story in it. */
function tellsLife(raw: unknown): boolean {
  const change = isPlainObject(raw) && isPlainObject(raw.op) ? raw.op : raw;
  return isPlainObject(change) && isPlainObject(change.fields) && typeof change.fields.narrative === 'string';
}

function faultsOf(ctx: ToolContext, e: unknown, place: (index: number) => string): Fault[] {
  if (!(e instanceof ProfileError) || e.code !== 'invalid_set' || !Array.isArray(e.extra?.errors) || !e.extra.errors.length) return refusal(e, ctx.deps.now());
  return (e.extra.errors as { index: number; code: string; message: string; candidates?: unknown }[]).map((x) => ({ at: place(x.index), code: x.code, message: x.message, candidates: x.candidates }));
}

/** The person a write tool names: an id of the record, nothing looser. */
function strictPerson(snap: Snapshot, v: unknown, key: string): string {
  if (!isId(v) || !snap.index.pos.has(v)) throw new ToolError(noPerson(snap, key, v));
  return v;
}

const isBlank = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'string' && !v.trim());

// ---------------------------------------------------------------------------------------------
// someone of the same name
// ---------------------------------------------------------------------------------------------

/** Years between two births that may still be one: what an index, an age in a census and a register make of the same day. */
const SAME_BIRTH = 10;

/**
 * Whether somebody new may be added although the record has people of that name: when each of them who may be the same
 * by their year of birth is named in `not` (so somebody has looked), or none may. Throws ProfileError with those to look at.
 */
function anotherPerson(snap: Snapshot, person: Record<string, unknown>, not: unknown): boolean {
  let read;
  try {
    read = validateNewPerson(person);
  } catch (e) {
    // (what is wrong with it is said where it is looked at)
    if (e instanceof TagError) return false;
    throw e;
  }
  const { namesakes, candidates } = candidatesFor(snap, read, new Set());
  if (!namesakes.length) return false;
  const born = yearIn(read.born);
  const other = Array.isArray(not) ? not : [];
  const open = namesakes.filter((c) => !other.includes(c.personId) && (born === null || c.born === null || Math.abs(c.born - born) <= SAME_BIRTH));
  if (open.length) throw new ProfileError(409, 'namesake_exists', `The record has ${open.length === 1 ? 'somebody' : `${open.length} people`} of that name who may be the same person.`, { candidates: [...open, ...candidates.filter((c) => !open.includes(c) && !other.includes(c.personId))] });
  return true;
}

// ---------------------------------------------------------------------------------------------
// the changes
// ---------------------------------------------------------------------------------------------

export const FIELDS = ['name', 'given', 'middle', 'surname', 'suffix', 'nickname', 'birthMiddle', 'birthSurname', 'sex', 'born', 'died', 'buried', 'living', 'about', 'narrative', 'evidence', 'wall', 'changes'];
const ADMIN_FIELDS = ['status', 'group'];
/** The changes an assistant may send, with what each names. The life story is one text, so its paragraphs are not here. */
export const OPS: Record<string, readonly string[]> = {
  fields: ['fields'],
  'name-add': ['name'],
  'name-remove': ['id', 'reason'],
  'life-add': ['item'],
  'life-edit': ['id', 'item'],
  'life-remove': ['id', 'reason'],
  'connection-add': ['relation', 'other', 'kind', 'start', 'end', 'coParentId', 'sharedParentIds', 'allowUnusual', 'notTheSameAs'],
  'connection-edit': ['relation', 'otherId', 'kind', 'start', 'end', 'allowUnusual'],
  'connection-remove': ['relation', 'otherId', 'reason'],
  'journey-edit': ['id', 'journey'],
  'journey-leave': ['id', 'reason'],
  'journey-remove': ['id', 'reason'],
  'picture-add': [...PICTURE_KEYS, 'asPortrait'],
  'picture-edit': ['mediaId', 'picture'],
  'picture-untag': ['mediaId', 'reason'],
  'picture-remove': ['mediaId', 'reason'],
  'service-edit': ['id', 'service'],
  'service-remove': ['id', 'reason'],
  'battle-edit': ['id', 'battleId', 'battle'],
  'battle-remove': ['id', 'battleId', 'reason'],
  portrait: ['mediaId'],
};
/** What an op cannot do without. (The core refuses it too; here an id that is not given is asked for by its name.) */
export const NEEDS: Record<string, readonly string[]> = {
  fields: ['fields'],
  'name-add': ['name'],
  'name-remove': ['id', 'reason'],
  'life-add': ['item'],
  'life-edit': ['id', 'item'],
  'life-remove': ['id', 'reason'],
  'connection-add': ['relation', 'other'],
  'connection-edit': ['relation', 'otherId'],
  'connection-remove': ['relation', 'otherId', 'reason'],
  'journey-edit': ['id', 'journey'],
  'journey-leave': ['id', 'reason'],
  'journey-remove': ['id', 'reason'],
  'picture-add': ['url', 'caption', 'page', 'credit'],
  'picture-edit': ['mediaId', 'picture'],
  'picture-untag': ['mediaId', 'reason'],
  'picture-remove': ['mediaId', 'reason'],
  'service-edit': ['id', 'service'],
  'service-remove': ['id', 'reason'],
  'battle-edit': ['id', 'battleId', 'battle'],
  'battle-remove': ['id', 'battleId', 'reason'],
  portrait: ['mediaId'],
};
const NAMES_WHICH: Record<string, string> = { id: 'which entry it is', otherId: 'who is at the other end', mediaId: 'which picture it is', battleId: 'which battle it is' };
export const ITEM_KEYS: Record<string, readonly string[]> = {
  home: ['type', 'place', 'fromYear', 'toYear', 'date', 'text'],
  event: ['type', 'kind', 'title', 'date', 'end', 'place', 'text', 'organization', 'outcome', 'detail'],
  work: ['type', 'title', 'date', 'end', 'place', 'text', 'organization', 'sector'],
};

export const OPS_HELP = [
  '| op | what it does | example |',
  '|---|---|---|',
  '| fields | set header facts and texts: name, given (the first name alone), middle, surname, suffix, nickname, birthMiddle, birthSurname, sex (M, F, U), born and died {d, p}, buried {p, u: the grave\'s page}, living, narrative (the whole life story, see below), evidence, wall (what is still missing), changes (the research note), about (only on the family member\'s own page); an administrator also status and group | {"op":"fields","fields":{"born":{"d":"3 May 1850","p":"Marlow, Tarrow County"}}} |',
  `| name-add / name-remove | another name (${PROFILE_NAME_KINDS.join(', ')}) | {"op":"name-add","name":{"kind":"married","full":"Ada Voss"}} |`,
  `| life-add / life-edit / life-remove | a home, an event (kind: ${LIFE_EVENT_KINDS.join(', ')}) or work; an edit names only what changes | {"op":"life-add","item":{"type":"home","place":"Marlow","fromYear":1870,"toYear":1881}} |`,
  `| connection-add | a parent, child (${PARENT_KINDS.join(', ')}), partner (${PARTNER_KINDS.join(', ')}; start {d, p}, end {d, reason: ${END_REASONS.join(', ')}}) or sibling (${SIBLING_KINDS.join(', ')}); someone on record, or "other":{"newPerson":{"name","born","died","sex"}} ("notTheSameAs": the ids of namesakes on record it is not) | {"op":"connection-add","relation":"parent","kind":"birth","other":{"personId":"given-surname-1820"}} |`,
  '| connection-edit / connection-remove | the kind or dates of a parent, partner or child link; or the link itself | {"op":"connection-edit","relation":"partner","otherId":"given-surname-1852","start":{"d":"1872"}} |',
  `| journey-edit / journey-leave / journey-remove | title, kind (${JOURNEY_KINDS.join(', ')}), from, to, depart, arrive, means (${JOURNEY_MEANS.join(', ')}), vessel, route, summary, and stops or people as whole lists; take this person off it; remove it for everyone | {"op":"journey-edit","id":"…","journey":{"vessel":"SS Marlow"}} |`,
  '| picture-add | a new picture of the person, by its web address (see "New pictures" below); `asPortrait`: true asks for it as the profile picture (own page, or an administrator) | {"op":"picture-add","url":"https://files.example.org/ada-rowan.jpg","caption":"Ada Rowan at the mill","page":"https://example.org/marlow-mill","credit":"Tarrow County Archive, public domain: taken about 1890","date":"about 1890","place":"Marlow","people":["given-surname-1852"]} |',
  '| picture-edit / picture-untag / picture-remove | caption, date, place; not in this picture; remove it from the site | {"op":"picture-edit","mediaId":"…","picture":{"date":"about 1890"}} |',
  `| service-edit / service-remove | conflict, side, unit, organization, rank, from, to, endedAs (${ENDED_AS.join(', ')}), ended, fate | {"op":"service-edit","id":"…","service":{"rank":"Corporal"}} |`,
  `| battle-edit / battle-remove | presence (${PRESENCE.join(', ')}), outcome, note; and for everyone who was there name, kind (${BATTLE_KINDS.join(', ')}), date, place | {"op":"battle-edit","id":"<service id>","battleId":"…","battle":{"outcome":"wounded"}} |`,
  '| portrait | which picture is the profile picture (own page, or an administrator) | {"op":"portrait","mediaId":"…"} |',
  '- `middle` (in fields): the middle names in use now, a surname at birth kept as one included ("Ann Sedge").',
  '- `birthMiddle` (in fields): the middle names at birth ("Ann"), beside `birthSurname`; the display name does not change with them.',
].join('\n');

/** What each op takes, from the tables that check it. */
export const FIELDS_OF_OPS = `What each op cannot do without, and in brackets what it may have: ${Object.entries(OPS)
  .map(([op, takes]) => {
    const needs = NEEDS[op] ?? [];
    const may = takes.filter((k) => !needs.includes(k));
    return `${op}: ${needs.join(', ')}${may.length ? ` (${may.join(', ')})` : ''}`;
  })
  .join('; ')}. Each takes \`sources\` and may have a \`note\` beside them.`;
/** What an entry of a life cannot do without, beside its type. */
export const ITEM_NEEDS: Record<string, string> = { home: 'place', event: 'title', work: 'title' };
const itemKeys = (type: string): string => `\`${ITEM_NEEDS[type]}\` (and ${(ITEM_KEYS[type] ?? []).filter((k) => k !== 'type' && k !== ITEM_NEEDS[type]).join(', ')})`;
export const ITEMS_HELP = `An \`item\` has its \`type\`, and what it cannot do without: a home ${itemKeys('home')}; an event ${itemKeys('event')}; work ${itemKeys('work')}.`;

export const LIFE_STORY_HELP =
  `\`narrative\` is one markdown document of at most ${NARRATIVE_MAX} characters, in the format of a story (\`get_help {"topic": "life_story"}\` has it): a \`# \` summary line, headings, lists, quotes, pictures of the record by id, cards, people linked by id, and a source mark after each sentence that needs one: \`[^12]\`, or \`[^mill-deed]\` for the source sent with \`"ref": "mill-deed"\`. ` +
  `It replaces the whole text: send back every line, mark and picture that stays. ${STORY_PICTURES_HELP} There \`pictures\` stands beside the op: {"op":"fields","fields":{"narrative":"…"},"pictures":[{"ref":"old-mill","url":…,"caption":…,"page":…,"credit":…}]}.`;

export const RECORDS_HELP = [
  '`records` are structured records that are not lines of the page yet: {"type", …fields}, the person being this one unless said otherwise. Read get_person_records first.',
  '- occupation: title, sector, organization, place, from, to, note.',
  `- milestone: kind (${MILESTONE_KINDS.join(' | ')}), title, date, end, place, organization, outcome, detail ({"office","party","opponent","votes"} for an election), text.`,
  `- service: conflict (its id), side (its id), organization (the unit), unit, rank, from, to, ended_as (${ENDED_AS.join(' | ')}), ended, sequence. A man who changed sides is two service records in order, each with its own side.`,
  `- service-battle: service (a service id of this person), battle (its id), presence (${PRESENCE.join(' | ')}), outcome (${OUTCOMES.join(' | ')}), note.`,
  `- name: kind (${NAME_KINDS.join(' | ')}), given, surname, full, from_year.`,
  `- enslaved: name (as written) and/or description, sex, age, est_birth_year, held_by (a person id), record, date, place, valuation, disposition (${DISPOSITIONS.join(' | ')}), disposition_text, received_by or received_by_name, linked_person, note. Say what the record says, in its words; do not infer.`,
  '- alternate: a rival value: field (birth_date, birth_place, death_date, parents, name, …), value, preferred (what the record holds), note.',
  `- association: a tie to someone who is not close family: other (a person id) or other_name, kind (${ASSOCIATION_KINDS.join(' | ')}: what the other was to the person), date, note.`,
  `Each carries its own \`sources\`, and may carry a \`summary\` line and \`details\` for the reviewer, \`grade\` (confirmed, probable, lead), and \`scans\`. ${SCANS_HELP} When the record is kept and cites one source, they become pages of that source.`,
].join('\n');

/** One line of a life as an edit sends it: what is not named stays as it is; null empties it. */
function wholeLine(now: LifeItem, sent: Record<string, unknown>): Record<string, unknown> {
  const home = now.type === 'home';
  const sentence = now.type === 'event' && now.text === now.title;
  const kept: Record<string, unknown> = home
    ? { place: now.place, fromYear: now.fromYear, toYear: now.toYear, text: now.text, ...('fromYear' in sent || 'toYear' in sent ? {} : { date: now.date }) }
    : { title: now.title, date: now.date, end: now.end, place: now.place, organization: now.organization, ...(sentence ? {} : { text: now.text }), ...(now.type === 'event' ? { kind: now.kind } : {}) };
  // (an event's outcome and detail, and the sector of work, are kept by the server unless they are named)
  return { ...kept, ...sent, type: sent.type ?? now.type };
}

interface ReadChange {
  op: Record<string, unknown>;
  sources: SourceRef[];
  note?: unknown;
  /** The new pictures of a life story (core/story-pictures.ts). */
  pictures?: Record<string, unknown>[];
}

/** One change as sent → as the page's own service takes it. The files it names by web address go to `files`. Throws ProfileError. */
function readChange(raw: unknown, i: number, life: ReadonlyMap<string, LifeItem>, asAdmin: boolean, files: WebFile[], shared: readonly SourceRef[], snap: Snapshot): ReadChange {
  const bad = (m: string): never => {
    throw new ProfileError(400, 'invalid_change', m);
  };
  if (!isPlainObject(raw)) return bad('a change is an object with "op".');
  // the site's own wrapping, {op: {op, …}, sources}, says the same
  const { sources, note, was: _was, op: named, pictures, ...flat } = isPlainObject(raw.op) ? { ...raw.op, sources: raw.sources, note: raw.note, pictures: raw.pictures } : raw;
  const name = typeof named === 'string' ? named : '';
  if (name.startsWith('paragraph-')) return bad('The life story is one text: send {"op":"fields","fields":{"narrative":"…"}} with all of it.');
  const keys = Object.prototype.hasOwnProperty.call(OPS, name) ? (OPS[name] as readonly string[]) : bad(`"op" must be one of ${Object.keys(OPS).join(', ')}.`);
  for (const k of Object.keys(flat)) if (!keys.includes(k)) bad(`"${name}" has no "${k.slice(0, 30)}". It takes: ${keys.join(', ')}.`);
  for (const k of NEEDS[name] ?? []) if (isBlank(flat[k]) && (NAMES_WHICH[k] || k === 'relation')) bad(`"${name}" needs "${k}": ${NAMES_WHICH[k] ? `${NAMES_WHICH[k]}, as get_person_for_update gives it` : 'parent, partner, child or sibling'}.`);
  let op: Record<string, unknown> = { ...flat, op: name };
  if (name === 'picture-add') {
    const picture = pictureOp(flat, `changes[${i}]`);
    op = picture.op;
    files.push(picture.file);
  }
  if (name === 'connection-add') {
    const { notTheSameAs, ...link } = op;
    op = isPlainObject(link.other) && isPlainObject(link.other.newPerson) && anotherPerson(snap, link.other.newPerson, notTheSameAs) ? { ...link, allowDuplicate: true } : link;
  }
  const story = name === 'fields' && isPlainObject(op.fields) ? op.fields : {};
  if (!isBlank(pictures) && !(Array.isArray(pictures) && !pictures.length) && typeof story.narrative !== 'string') bad('`pictures` go with a life story (fields.narrative) that shows them. To add a picture to the page, send {"op":"picture-add", …}.');
  const shown = storyPictures(pictures, [story.narrative], `changes[${i}]`);
  if (shown.files.length) {
    const fields: Record<string, unknown> = { ...story };
    op.fields = fields;
    files.push(...shown.files.map((f) => ({ ...f, put: (id: string) => { f.put(id); fields.narrative = shown.told(String(fields.narrative)); } })));
  }
  if (name === 'fields' && isPlainObject(op.fields)) {
    for (const k of Object.keys(op.fields)) {
      if (k === 'summary') bad('The summary line is the first line ("# …") of the life story: change `narrative`.');
      if (!FIELDS.includes(k) && !(asAdmin && ADMIN_FIELDS.includes(k))) bad(ADMIN_FIELDS.includes(k) ? `"${k}" is an administrator's judgement.` : `"${k.slice(0, 30)}" is not a field of the page. The fields are: ${FIELDS.join(', ')}.`);
    }
  }
  if ((name === 'life-add' || name === 'life-edit') && isPlainObject(op.item)) {
    const now = name === 'life-edit' ? life.get(String(op.id)) : undefined;
    const type = String(op.item.type ?? now?.type ?? '');
    const takes = ITEM_KEYS[type];
    if (takes) for (const k of Object.keys(op.item)) if (!takes.includes(k)) bad(`item: ${type === 'event' ? 'an event' : type === 'work' ? 'work' : 'a home'} has no "${k.slice(0, 30)}". It takes: ${takes.join(', ')}.`);
    if (now) op.item = wholeLine(now, op.item);
  }
  return { op, ...(shown.list.length ? { pictures: shown.list } : {}), sources: sourcesOf(sources, 'sources', { shared }), ...(note === undefined || note === null ? {} : { note }) };
}

// ---------------------------------------------------------------------------------------------
// the structured records
// ---------------------------------------------------------------------------------------------

interface ReadRecord {
  type: FactType;
  summary: string;
  details: string;
  fact: Record<string, unknown>;
  sources: SourceRef[];
  /** The uploads of its scans, once they are fetched. */
  scans: string[];
  /** How many scans it was sent with. */
  scanned: number;
}

/** What a record calls the person it is about, by type. */
const PERSON_KEY: Partial<Record<FactType, string>> = { occupation: 'person', milestone: 'person', service: 'person', name: 'person', association: 'person', alternate: 'subject' };
const RECORD_WORD: Record<string, string> = { occupation: 'Work', milestone: 'A milestone', service: 'Military service', 'service-battle': 'A battle', name: 'A name', enslaved: 'A record of someone enslaved', alternate: 'Records disagree', association: 'A tie' };

/**
 * One structured record, checked before anything is sent, so that a set and its records go together or not at all.
 * (The suggestion service checks it again as it stores it.) Throws ProfileError.
 */
async function readRecord(ctx: ToolContext, snap: Snapshot, personId: string, raw: unknown, i: number, shared: readonly SourceRef[], orgId: (name: string) => string | undefined, files: WebFile[]): Promise<ReadRecord> {
  const bad = (m: string, code = 'invalid_fact', status = 400): never => {
    throw new ProfileError(status, code, m);
  };
  const { db } = ctx.deps;
  if (!isPlainObject(raw) || !(PROPOSABLE_FACTS as readonly unknown[]).includes(raw.type)) return bad(`a record is an object whose "type" is one of ${PROPOSABLE_FACTS.join(', ')}.`);
  const type = raw.type as FactType;
  const spec = FACTS[type];
  const { type: _type, sources: own, summary, details, scans: sentScans, ...given } = raw;
  const asked = readScans(sentScans);
  if ('id' in given) return bad('a record adds something new, so it has no "id". To correct what is on the page, use life-edit, service-edit or battle-edit in `changes`.');
  const known = new Set(['src', 'source', 'cc', 'rg']);
  for (const c of spec.cols) for (const k of [c.f, c.c, ...(c.also ?? []), ...(c.t === 'date' ? [c.year, `${c.f}_year`] : [])]) known.add(k);
  for (const k of Object.keys(given)) if (!known.has(k)) bad(`${type} has no "${k.slice(0, 30)}". It takes: ${spec.cols.map((c) => c.f).filter((f) => f !== 'subject_table').join(', ')}.`);
  if (given.subject_table !== undefined && given.subject_table !== 'person') return bad('a rival value is about a person here.');
  const personKey = PERSON_KEY[type];
  const personCol = personKey ? spec.cols.find((c) => c.f === personKey) : undefined;
  if (personCol && ![personCol.f, personCol.c, ...(personCol.also ?? [])].some((k) => !isBlank(given[k]))) given[personCol.f] = personId;

  // sources of the record by number are cited by the record itself; the rest become sources when it is kept
  const sources = sourcesOf(own, 'sources', { shared, scans: sentScans });
  if (!sources.length) return bad('Say in `sources` of this very record which source it rests on.', 'source_required');
  sourceRefs(sources, undefined, true);
  const numbers = [given.src, given.source].flatMap((v) => (Array.isArray(v) ? v : [v])).filter((n) => !isBlank(n));
  delete given.source;
  for (const r of sources) if (r.kind === 'existing') numbers.push(snap.sourceByN.has(r.n) ? r.n : bad(`Source ${String(r.n).slice(0, 12)} is not in the record.`, 'invalid_source'));
  const src = [...new Set(numbers)];
  if (src.length) given.src = src;

  let fact: ReadFact;
  try {
    fact = readFact(type, given, { hasPerson: (p) => snap.index.pos.has(p), hasSource: (n) => snap.sourceByN.has(n), orgId });
  } catch (e) {
    if (e instanceof FactError) return bad(e.message);
    throw e;
  }
  // what it points at is there (named, when it is not: no tool lists these)
  const row = fact.row;
  const list = async (sql: string, params: unknown[] = []) => (await db.query<{ id: string; name: string }>(sql, params)).map((x) => `${x.id} (${x.name})`).join(', ') || '(none)';
  const has = async (table: 'conflict' | 'conflict_side' | 'battle', id: unknown) => (await db.query(`SELECT 1 FROM fh.${table} WHERE id = $1`, [id])).length > 0;
  if (type === 'service') {
    if (!(await has('conflict', row.conflict_id))) return bad(`conflict must be the id of one on record: ${await list('SELECT id, name FROM fh.conflict ORDER BY from_year NULLS LAST, id LIMIT 60')}.`);
    if (row.side_id && !(await db.query('SELECT 1 FROM fh.conflict_side WHERE id = $1 AND conflict_id = $2', [row.side_id, row.conflict_id])).length) return bad(`side must be the id of a side of that conflict: ${await list('SELECT id, name FROM fh.conflict_side WHERE conflict_id = $1 ORDER BY position, id', [row.conflict_id])}.`);
  }
  if (type === 'service-battle') {
    const service = (await db.query<Row>('SELECT conflict_id FROM fh.service_record WHERE id = $1 AND person_id = $2 AND hidden_at IS NULL', [row.service_record_id, personId]))[0] ?? bad('service must be the id of a service record of this person (get_person_for_update lists them).');
    if (!(await has('battle', row.battle_id))) return bad(`battle must be the id of one on record: ${await list('SELECT id, name FROM fh.battle WHERE conflict_id = $1 ORDER BY from_year NULLS LAST, id LIMIT 60', [service.conflict_id])}.`);
    if ((await db.query('SELECT 1 FROM fh.service_battle WHERE service_record_id = $1 AND battle_id = $2', [row.service_record_id, row.battle_id])).length) return bad('That battle is on that service record already: use battle-edit in `changes`.');
  } else if (!fact.people.includes(personId)) return bad(`the record is not about ${personId}. Send it in a call for the person it is about.`);
  for (const p of new Set(fact.people)) {
    if (p === ctx.user.personId) continue;
    const scope = await ctx.deps.research.scope(p, { fresh: true });
    if (!scope?.open) return bad(`${snap.index.people[snap.index.pos.get(p) as number]!.name}: ${SCOPE_EXPLANATION.closed}`, 'branch_closed', 403);
  }
  const scans: string[] = [];
  files.push(...asked.map((one, n) => ({ at: `records[${i}]`, which: `scans[${n}]: `, asked: one, put: (id: string) => { scans[n] = id; } })));
  const about = [given.title, given.full, given.full_text, given.name, given.value, given.other_name, given.unit, given.description].find((v): v is string => typeof v === 'string' && v.trim() !== '');
  return {
    type,
    summary: typeof summary === 'string' && summary.trim().length >= 3 ? shorten(summary.trim(), 290) : `${RECORD_WORD[type] ?? type}${about ? `: ${shorten(about, 200)}` : ''}`,
    details: typeof details === 'string' ? details : '',
    fact: { ...given, type },
    sources,
    scans,
    scanned: asked.length,
  };
}

// ---------------------------------------------------------------------------------------------
// update_person
// ---------------------------------------------------------------------------------------------

interface Said {
  outcome: string;
  waits: boolean;
}

/** What became of one stored piece (or would become of it), in plain words. */
function inWords(r: { outcome: 'applied' | 'waiting'; needs?: string; takesOut: boolean }, asAdmin: boolean): Said {
  if (r.outcome === 'applied') return { outcome: AT_ONCE, waits: false };
  if (asAdmin) return { outcome: r.takesOut ? `${ON_SITE}, because it takes something out of the record` : ON_SITE, waits: true };
  return { outcome: WAITS[r.needs ?? 'admin'] ?? WAITS.admin!, waits: true };
}

async function updatePerson(args: Args, ctx: ToolContext): Promise<Record<string, unknown>> {
  const { deps, user } = ctx;
  const asAdmin = user.assistantAdmin === true;
  const snap = await deps.tree.get();
  const id = strictPerson(snap, args.personId, 'personId');
  const dry = args.dry_run === true;
  const summary = args.summary as string;
  if (summary.trim().length < 3) throw new ToolError('"summary" is required: what was found and why it changes the page, 3 to 300 characters, for the person who reviews it.');
  const sentChanges = (args.changes ?? []) as unknown[];
  const sentRecords = (args.records ?? []) as unknown[];
  if (!sentChanges.length && !sentRecords.length) throw new ToolError('Send `changes` (what changes on the page), `records` (structured records), or both. get_person_for_update shows what can be changed.');
  const started = Date.now();
  let shared: SourceRef[];
  try {
    shared = sourceRefs(sourcesOf(args.sources, 'sources'), MAX_STORY_SOURCE_REFS, true);
  } catch (e) {
    return refusal(e, deps.now(), 'sources');
  }

  // everything is read and checked first, so that all that is wrong is said at once and nothing goes half-way
  const faults: Fault[] = [];
  const fault = (at: string, e: unknown): void => {
    if (!(e instanceof ProfileError) && !(e instanceof SuggestionError)) throw e;
    faults.push({ at, code: e.code, message: e.message, candidates: e.extra?.candidates });
  };
  const editsLife = sentChanges.some((c) => isPlainObject(c) && (c.op === 'life-edit' || (isPlainObject(c.op) && c.op.op === 'life-edit')));
  const life = new Map(((editsLife ? await deps.profileEdits.get(viewer(ctx), id) : null)?.life ?? []).map((l) => [l.id, l]));
  const changes: ReadChange[] = [];
  const places: number[] = [];
  const files: WebFile[] = [];
  for (const [i, raw] of sentChanges.entries()) {
    try {
      const change = readChange(raw, i, life, asAdmin, files, shared, snap);
      for (const people of [change.op.op === 'picture-add' ? change.op.people : [], ...(change.pictures ?? []).map((p) => p.people)]) await peopleOpen(ctx, snap, people);
      changes.push(change);
      places.push(i);
    } catch (e) {
      fault(`changes[${i}]`, e);
    }
  }
  const records: ReadRecord[] = [];
  const orgId = sentRecords.length ? await organizationIndex(deps.db) : () => undefined;
  const told: (Warning & { at: string })[] = [];
  for (const [i, raw] of sentRecords.entries()) {
    try {
      const record = await readRecord(ctx, snap, id, raw, i, shared, orgId, files);
      records.push(record);
      // the store's own check of it, its sources with it, before anything of the set is written
      if (!faults.length) told.push(...((await deps.suggestions.create(user, bodyOf(id, record), { via: 'mcp', dryRun: 'in-set' })).warnings ?? []).map((w) => ({ at: `records[${i}]`, ...w })));
    } catch (e) {
      fault(`records[${i}]`, e);
    }
  }
  notTooMany(files.length);
  const at = (index: number) => `changes[${places[index] ?? index}]`;
  // a record that says they have died tells it by the sources it shares with the changes, too
  const how = { ...sending(ctx), ...(records.some((r) => recordSaysDied(r.fact)) && (await isLiving(deps.db, id)) ? { death: true, deathOn: records.filter((r) => recordSaysDied(r.fact)).flatMap((r) => r.sources) } : {}) };
  const body = { summary: args.summary, changes, sources: shared };
  let planned: SetResult | null = null;
  if (changes.length && (dry || faults.length || records.length || files.length)) {
    try {
      planned = await deps.profileEdits.submitSet(user, id, body, { ...how, dryRun: true });
    } catch (e) {
      faults.push(...faultsOf(ctx, e, at));
    }
  }
  if (faults.length) return refusedSet(faults, sentChanges);
  if ((planned?.results.length ?? 0) + records.length > MAX_SET_ROWS) throw new ToolError(`These come to more than ${MAX_SET_ROWS} separate changes. Send them in two calls. Nothing was submitted.`);

  // the files last, when all the rest can be taken: every one of them, or nothing is sent
  // (what looking at the addresses of the sources took is taken off: the call has so long in all)
  const until = started + FILES_MS;
  let fetched: string[] = [];
  if (!dry && files.length) {
    try {
      const got = await fetchFiles(ctx, files, until);
      if (got.faults.length) return refusedSet(got.faults, sentChanges);
      fetched = got.ids;
    } catch (e) {
      return refusal(e, deps.now());
    }
  }
  try {
    return await sendSet();
  } finally {
    // what the set did not take after all (an upload that is attached, or a picture by now, is not touched)
    if (fetched.length) await deps.uploads.forget(user, fetched);
  }

  async function sendSet(): Promise<Record<string, unknown>> {
    let sent: SetResult | null = planned;
    let setId = '';
    if (!dry) {
      try {
        if (changes.length) {
          sent = await deps.profileEdits.submitSet(user, id, body, { ...how, until });
          setId = sent.set.id;
        } else setId = await deps.profileEdits.openSet(user, { targetKind: 'person', targetId: id, summary, via: 'mcp' });
      } catch (e) {
        const more = faultsOf(ctx, e, at);
        return refusedSet(more, sentChanges);
      }
    }
    const pieces = (sent?.results ?? []).map((r) => ({ change: places[r.index] ?? r.index, what: r.summary, ...inWords(r, asAdmin), ...(dry ? {} : { id: r.id }) }));
    const stored: (Said & { record: number; what: string; id?: string; why?: string })[] = [];
    for (const [i, r] of records.entries()) {
      if (dry) stored.push({ record: i, what: r.summary, ...(asAdmin && !user.assistantChanges && r.scanned ? { outcome: WITH_SCANS, waits: true } : inWords({ outcome: asAdmin || user.assistantChanges ? 'applied' : 'waiting', takesOut: false }, asAdmin)) });
      else stored.push({ record: i, what: r.summary, ...(await sendRecord(ctx, id, setId, r)) });
    }
    const all = [...pieces, ...stored];
    const applied = all.filter((x) => !x.waits).length;
    const before = await declinedBefore(ctx, id, pieces);
    const said = [...(sent?.warnings ?? []).map(({ index, ...w }) => ({ at: at(index), ...w })), ...told, ...before];
    const bare = <T extends Said>({ waits: _waits, ...rest }: T) => rest;
    return {
      ...(dry ? { dryRun: true } : { set: setId }),
      person: ref(ctx, snap, id),
      ...(asAdmin ? { actingAs: 'administrator' } : {}),
      applied,
      waiting: all.length - applied,
      ...(pieces.length ? { changes: pieces.map(bare) } : {}),
      ...(stored.length ? { records: stored.map(bare) } : {}),
      ...warnings(said),
      ...(dry ? {} : { reviewAt: profileUrl(deps, id) }),
      message: dry
        ? DRY_SAID
        : applied === 0
          ? `Sent as one set, to be reviewed together on the person's page. Nothing on the page has changed yet: tell the family member that it waits for the people named here. ${THEIRS} list_my_suggestions shows what becomes of it.`
          : !asAdmin
            ? `${applied === all.length ? 'Applied' : `${applied} applied`} at once as the family member's own change, and kept in the change log.${applied === all.length ? ' Say what was changed.' : ` ${all.length - applied} wait. Say which is which.`}`
          : applied === all.length
            ? 'Applied at once with the administrator\'s rights, and kept in the change log. Say what was changed.'
            : `${applied} applied at once with the administrator's rights; ${all.length - applied} wait. A removal or a picture is never applied through an assistant, nor is what a scan came with: a person keeps or declines it on the site. Say which is which.`,
    };
  }
}

/** What this family member has sent about the page before, in the same words, and somebody declined: with the reason, which is theirs to read. */
async function declinedBefore(ctx: ToolContext, personId: string, pieces: readonly { change: number; what: string }[]): Promise<(Warning & { at: string })[]> {
  if (!pieces.length) return [];
  const rows = await ctx.deps.db.query<Row>("SELECT summary, note FROM fh.suggestion WHERE author_id = $1 AND person_id = $2 AND kind = 'profile' AND status = 'rejected' AND hidden_at IS NULL AND coalesce(decided_role, '') <> 'sender' ORDER BY created_at DESC LIMIT 200", [ctx.user.sub, personId]);
  return pieces.flatMap((p) => {
    const had = rows.find((r) => r.summary === p.what);
    return had ? [{ at: `changes[${p.change}]`, code: 'declined_before' as const, message: `The same was sent before and declined${typeof had.note === 'string' && had.note ? `: “${had.note}”` : ', without a reason'}. Send it again only with something new, and say in \`note\` what that is.` }] : [];
  });
}

const bodyOf = (personId: string, r: ReadRecord): Record<string, unknown> => ({ personId, kind: 'fact', summary: r.summary, details: r.details, sources: r.sources, fact: r.fact });

/** Puts a record in the set, and for an administrator's assistant keeps it at once, as the changes beside it are. */
async function sendRecord(ctx: ToolContext, personId: string, setId: string, r: ReadRecord): Promise<Said & { id?: string; why?: string }> {
  const { suggestions } = ctx.deps;
  const asAdmin = ctx.user.assistantAdmin === true;
  let id: string;
  try {
    const made = await suggestions.create(ctx.user, { ...bodyOf(personId, r), ...(r.scans.length ? { attachments: r.scans } : {}) }, { via: 'mcp', batchId: setId });
    id = made.id;
    // (its member lets it make changes: the store has published it)
    if (made.status === 'approved') return { outcome: AT_ONCE, waits: false, id };
  } catch (e) {
    // it was checked before anything was sent: only the record or a branch moving in between comes here
    if (!(e instanceof SuggestionError)) throw e;
    return { outcome: 'not sent', waits: true, why: `${e.code}: ${e.message}` };
  }
  if (!asAdmin) return { outcome: WAITS.admin!, waits: true, id };
  // a file is for a person to open before anybody else can (core/suggestions.ts `decide` says the same)
  if (r.scans.length) return { outcome: WITH_SCANS, waits: true, id };
  try {
    await suggestions.decide(ctx.user, id, { decision: 'approve' }, { via: 'mcp', quiet: true });
    return { outcome: AT_ONCE, waits: false, id };
  } catch (e) {
    if (!(e instanceof SuggestionError)) throw e;
    return { outcome: ON_SITE, waits: true, id, why: `${e.code}: ${e.message}` };
  }
}

// ---------------------------------------------------------------------------------------------
// get_person_for_update
// ---------------------------------------------------------------------------------------------

const PARTS = ['fields', 'story', 'names', 'life', 'family', 'journeys', 'pictures', 'service'] as const;
type Part = (typeof PARTS)[number];

/** The caller as the page's own form is read: with an administrator's eyes only when this assistant may act as one. */
const viewer = (ctx: ToolContext) => (ctx.user.assistantAdmin ? { ...ctx.user, isAdmin: true } : ctx.user);

/** How much of the form is shown: tried from the first until the answer fits. */
const LEVELS = [
  { text: 600, title: 120, list: 100 },
  { text: 240, title: 80, list: 60 },
  { text: 120, title: 50, list: 30 },
  { text: 80, title: 0, list: 15 },
];

function waitsFor(c: ChangeView): string {
  if (c.needs === 'subject' || c.needs === 'parent') return c.waitingOn.length ? c.waitingOn.map((p) => p.name).join(' or ') : (WAITS[c.needs] as string).replace('waits for ', '');
  return 'an administrator';
}

async function formAnswer(ctx: ToolContext, id: string, parts: readonly Part[], full: boolean): Promise<Record<string, unknown>> {
  const edit = await ctx.deps.profileEdits.get(viewer(ctx), id);
  if (!edit) throw new ToolError('No person with that id. Use search_people to find ids.');
  const snap = await ctx.deps.tree.get();
  const scope = await ctx.deps.research.scope(id, { fresh: true });
  for (const level of full ? [{ text: Infinity, title: 200, list: Infinity }] : LEVELS) {
    const out = form(ctx, snap, edit, scope, parts, level);
    if (full || JSON.stringify(out).length <= FORM_BUDGET || level === LEVELS[LEVELS.length - 1]) return out;
  }
  throw new Error('unreachable');
}

function form(ctx: ToolContext, snap: Snapshot, edit: ProfileEdit, scope: { open: boolean; reason: string } | null, parts: readonly Part[], level: { text: number; title: number; list: number }): Record<string, unknown> {
  const asAdmin = ctx.user.assistantAdmin === true;
  const id = edit.person.id;
  const open = edit.mine || scope?.open === true;
  const cited = new Set<number>();
  let cut = false;

  type Doing = { onChange?: Outcome; alsoAdmin?: true };
  const change = (d: Doing): string => (asAdmin || (ctx.user.assistantChanges && d.onChange === 'at-once') ? AT_ONCE : `${WAITS[d.onChange === 'subject' || d.onChange === 'parent' ? d.onChange : 'admin']}${d.alsoAdmin && d.onChange !== 'admin' && d.onChange !== 'at-once' ? ', then for an administrator' : ''}`);
  const usual = change(edit.facts.find((f) => f.key === 'field:evidence') ?? { onChange: 'admin' });
  const removal = (d: Doing): string => (asAdmin && !ctx.user.assistantChanges ? ON_SITE : change(d));
  const usualRemoval = removal({ onChange: edit.facts.find((f) => f.key === 'field:evidence')?.onChange });

  const text = (v: unknown): unknown => {
    if (typeof v !== 'string' || v.length <= level.text) return v;
    cut = true;
    return shorten(v, level.text);
  };
  /** What every piece carries: its sources (or that it has none), what waits about it, and what a change does where that is not the usual. */
  const about = (d: Doing & { sources?: number[]; waiting?: string[]; editable?: boolean; why?: string; onRemove?: Outcome }, cites = true): Record<string, unknown> => {
    for (const n of d.sources ?? []) cited.add(n);
    const onRemove = d.onRemove ? removal({ onChange: d.onRemove, alsoAdmin: d.alsoAdmin }) : usualRemoval;
    return lean({
      src: d.sources,
      uncited: cites && !d.sources?.length ? true : undefined,
      waiting: d.waiting,
      ifChanged: d.editable !== false && change(d) !== usual ? change(d) : undefined,
      ifRemoved: d.editable !== false && d.onRemove && onRemove !== usualRemoval ? onRemove : undefined,
      cannotChange: d.editable === false ? (d.why ?? true) : undefined,
    });
  };
  const some = <T>(list: readonly T[], view: (x: T) => Record<string, unknown>): Record<string, unknown>[] => {
    if (list.length > level.list) cut = true;
    return list.slice(0, level.list).map(view);
  };
  const dated = (v: object | null) => { const kept = lean({ ...(v ?? {}) }); return Object.keys(kept).length ? kept : undefined; };
  const strip = (v: Record<string, unknown>) => lean(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, text(x)])));

  const out: Record<string, unknown> = {
    person: { id, name: edit.person.name, url: profileUrl(ctx.deps, id) },
    ...(edit.mine ? { ownPage: true } : {}),
    canUpdate: open && edit.can.edit,
  };
  if (!open) out.why = SCOPE_EXPLANATION.closed;
  else if (!edit.can.edit) out.why = 'This family member\'s own place in the tree has not been confirmed by an administrator yet, so they cannot suggest changes to other pages.';
  out.actingAs = asAdmin ? 'administrator' : 'family member';
  out.whatHappens = {
    change: usual,
    add: change(edit.lists.life),
    // never at once, unless its member lets this assistant make changes
    addPicture: !edit.lists.pictures.canAdd ? 'cannot be added to this page' : !ctx.deps.web ? 'only on the site, by the family member' : ctx.user.assistantChanges ? change(edit.lists.pictures) : `${asAdmin ? ON_SITE : WAITS.admin!}; until then only the family member and the administrators see it`,
    remove: usualRemoval,
    ...(asAdmin || ctx.user.assistantChanges ? {} : { addFamily: 'waits for the other person where they have an account, otherwise for an administrator' }),
  };

  if (parts.includes('fields')) {
    const h = edit.header;
    const fields: [string, { value: unknown; sources: number[]; hidden?: true; editable: boolean; onChange: Outcome; waiting: string[]; alsoAdmin?: true }][] = [
      ['name', h.name], ['given', h.given], ['middle', h.middle], ['surname', h.surname], ['suffix', h.suffix], ['nickname', h.nickname], ['birthMiddle', h.birthMiddle], ['birthSurname', h.birthSurname], ['sex', h.sex],
      ['born', edit.born], ['died', edit.died], ['buried', edit.buried], ['living', edit.living], ['evidence', edit.texts.evidence], ['wall', edit.texts.wall], ['changes', edit.texts.changes],
      ...(edit.mine || edit.about.value ? ([['about', edit.about]] as [string, typeof edit.about][]) : []),
      ...(asAdmin ? ([['status', edit.status], ['group', edit.group]] as [string, typeof edit.status][]) : []),
    ];
    const blank = (v: unknown) => v === null || v === undefined || v === '' || (isPlainObject(v) && !Object.values(v).some((x) => x));
    out.fields = Object.fromEntries(fields.filter(([k, f]) => !f.hidden && !blank(f.value) && !(k === 'living' && f.value === false)).map(([k, f]) => [k, { value: text(f.value), ...(k.toLowerCase().endsWith('middle') && 'reading' in f && f.reading === 'derived' ? { readFromName: true } : {}), ...about(f, ['name', 'born', 'died', 'buried'].includes(k)) }]));
    if (h.nameAtBirth) out.nameAtBirth = h.nameAtBirth;
    out.empty = fields.filter(([k, f]) => !f.hidden && f.editable && blank(f.value) && !(edit.living.value && (k === 'died' || k === 'buried'))).map(([k]) => k);
  }
  if (parts.includes('story')) {
    const s = edit.texts.narrative;
    const whole = typeof s.value === 'string' ? s.value : '';
    if (whole && whole.length > level.text) {
      cut = true;
      out.narrative = { beginsWith: shorten(whole, level.text), characters: whole.length, note: 'Not the whole text. A new `narrative` replaces all of it: read it with {"sections":["story"],"full":true} first.', ...about(s, false) };
    } else if (!s.hidden) out.narrative = whole ? { value: whole, ...about(s, false) } : null;
    if (whole && isPlainObject(out.narrative)) {
      const marked = edit.lifeStory?.sources ?? [];
      if (marked.length) out.narrative.sources = some(marked, (x) => ({ n: x.n, cite: `[^${x.n}]`, title: text(x.title) }));
      try {
        validateStoryMd(whole, storyContext(snap), LIFE_STORY);
      } catch (e) {
        if (!(e instanceof StoryDraftError)) throw e;
        out.narrative.problem = `A new text is refused until this is put right in it: ${e.message}`;
      }
    }
  }
  if (parts.includes('names')) out.names = some(edit.header.names, (n) => ({ id: n.id, kind: n.kind, full: n.full, ...lean({ fromYear: n.fromYear }), ...about(n) }));
  if (parts.includes('life')) {
    out.life = some(edit.life, (l) => {
      const { id: lineId, type, kind, title, date, end, fromYear, toYear, place, text: words, organization, outcome, detail, sector } = l;
      return { id: lineId, type, ...strip({ kind: type === 'event' ? kind : undefined, title, date, end, fromYear: type === 'home' ? fromYear : undefined, toYear: type === 'home' ? toYear : undefined, place, text: words === title ? undefined : words, organization, outcome, sector }), ...lean({ detail }), ...about(l) };
    });
  }
  if (parts.includes('family')) out.family = some(edit.connections, (c) => ({ relation: c.relation, otherId: c.person?.id, name: c.person?.name, role: c.role, kind: c.kind, ...lean({ start: dated(c.start), end: dated(c.end), grade: c.grade === 'confirmed' ? undefined : c.grade }), ...about(c) }));
  // the entries that are facts of their own kind, by what their key begins with
  const facts = (word: string) => edit.facts.filter((f) => f.key.startsWith(`${word}:`) && isPlainObject(f.value));
  const idOf = (key: string) => key.slice(key.indexOf(':') + 1);
  if (parts.includes('journeys')) {
    out.journeys = some(facts('journey'), (f) => {
      const { travellers: _t, companions: _c, people, stops, ...v } = f.value as Record<string, unknown>;
      return { id: idOf(f.key), ...strip(v), ...lean({ stops, people: Array.isArray(people) ? people.map((p: Record<string, unknown>) => lean(p)) : undefined }), ...about(f) };
    });
  }
  if (parts.includes('pictures')) {
    out.pictures = some(facts('picture'), (f) => {
      const v = f.value as Record<string, unknown>;
      return { mediaId: v.mediaId, ...strip({ caption: v.caption, date: v.date, place: v.place }), ...lean({ portrait: v.isPortrait || undefined }), ...about(f, false) };
    });
  }
  if (parts.includes('service')) {
    const battles = facts('battle');
    out.service = some(facts('service'), (f) => {
      const { label: _l, ...v } = f.value as Record<string, unknown>;
      const mine = battles.filter((b) => (b.value as Record<string, unknown>).serviceId === idOf(f.key));
      return { id: idOf(f.key), ...strip(v), ...about(f), ...(mine.length ? { battles: mine.map((b) => { const { serviceId: _s, battleId, ...w } = b.value as Record<string, unknown>; return { battleId, ...strip(w), ...lean({ waiting: b.waiting }) }; }) } : {}) };
    });
  }
  for (const k of ['names', 'life', 'family', 'journeys', 'pictures', 'service']) if (Array.isArray(out[k]) && !(out[k] as unknown[]).length) delete out[k];
  if (edit.pending.length) {
    out.waitingChanges = edit.pending.map((c) => lean({ id: c.id, set: c.setId, change: text(c.summary), from: c.by.mine ? 'you (this family member)' : c.by.name, waitsFor: waitsFor(c), sent: c.created.slice(0, 10) }));
  }
  if (cited.size) out.sources = Object.fromEntries([...cited].sort((a, b) => a - b).flatMap((n) => { const s = snap.sourceByN.get(n); return s ? [[String(n), level.title ? shorten(s.title, level.title) : '']] : []; }));
  if (cited.size && !level.title) {
    delete out.sources;
    cut = true;
  }
  if (cut) out.note = 'Long texts and lists are shortened here (never send a shortened text back). Ask for some `sections`, with `full: true` for all of them.';
  return out;
}

// ---------------------------------------------------------------------------------------------
// list_my_suggestions: the sets
// ---------------------------------------------------------------------------------------------

/** The sets this account has sent, newest first, each with what became of its pieces (what was applied at once too). */
export async function mySets(ctx: ToolContext): Promise<{ sets: Record<string, unknown>[]; total: number }> {
  const { db } = ctx.deps;
  const snap = await ctx.deps.tree.get();
  const mine = 'FROM fh.change_set c WHERE c.author_id = $1 AND EXISTS (SELECT 1 FROM fh.suggestion s WHERE s.batch_id = c.id AND s.hidden_at IS NULL)';
  const inRecord = (kind: unknown, id: unknown): boolean => kind !== 'person' || (typeof id === 'string' && snap.index.pos.has(id));
  const all = (await db.query<Row>(`SELECT c.target_kind, c.target_id ${mine}`, [ctx.user.sub])).filter((r) => inRecord(r.target_kind, r.target_id)).length;
  if (!all) return { sets: [], total: 0 };
  const heads = await db.query<Row>(`SELECT c.id, c.target_kind, c.target_id, c.target_name, c.summary, c.via, c.created_at ${mine} ORDER BY c.created_at DESC, c.id DESC LIMIT ${SETS_SHOWN}`, [ctx.user.sub]);
  const rows = await shownChanges(db, await selectIn<Row>(db, 'SELECT * FROM fh.suggestion', 'batch_id', heads.map((h) => String(h.id)), 'AND hidden_at IS NULL'));
  // (a set of which nothing may be shown any more says nothing itself either)
  const sets = heads.filter((h) => rows.some((r) => r.batch_id === h.id)).map((h) => {
    const pieces = rows.filter((r) => r.batch_id === h.id).sort((a, b) => Number(a.batch_seq ?? 0) - Number(b.batch_seq ?? 0)).map((r) => lean({ id: r.id, what: r.summary, outcome: stateOf(r), note: r.note }));
    const n = (state: string) => pieces.filter((p) => p.outcome === state).length;
    const target = typeof h.target_id === 'string' ? h.target_id : '';
    return {
      set: h.id,
      summary: h.summary,
      sent: iso(h.created_at as Date),
      via: h.via,
      target: h.target_kind === 'person' && snap.index.pos.has(target) ? ref(ctx, snap, target) : lean({ kind: h.target_kind, id: target, name: h.target_name }),
      applied: n('applied'),
      waiting: n('waiting'),
      declined: n('declined'),
      ...(n('withdrawn') ? { withdrawn: n('withdrawn') } : {}),
      pieces,
    };
  });
  // (of those looked at, one about somebody in the record of which nothing may be shown is not counted either)
  return { sets, total: all - heads.filter((h) => inRecord(h.target_kind, h.target_id) && !sets.some((s) => s.set === h.id)).length };
}

// ---------------------------------------------------------------------------------------------
// the tools
// ---------------------------------------------------------------------------------------------

export const RULES =
  'What the server enforces, for everyone:\n' +
  '1. Every piece has its own `sources`: which one says so. No guesses. An online tree, an index entry or an encyclopaedia never makes a statement "confirmed". What the family member told you is {"told": …}: only what they really said.\n' +
  '2. Research scope: a person outside the direct lines and the opened branches is refused (branch_closed), administrators included, and so is a change to an open page that names such a person: as a relative, a co-parent, a traveller, someone in a picture. (People not attached to the living family\'s tree, with nobody living connected to them, are in no branch, and open.) Check get_research_scope before researching.\n' +
  '3. Places are towns or villages, never street addresses. For living people and children, use published obituaries, public records and what the family supplies; nothing from people-search or social-media sites, and no telephone numbers.\n' +
  '4. NOTHING CHANGES AT ONCE for a family member\'s assistant: the call waits, as one set, for whoever has to agree (the family member themselves on their account page, or an administrator), who keeps or declines each piece. Say so when you send it. When the family member lets this assistant make changes without review, they apply at once as their own; a picture of somebody with an account still waits for that person. When the account is an administrator\'s who lets this assistant act with their rights, additions and changes apply at once; every removal (emptying a value is one) still waits for a person on the site, as every picture and everything with a scan does. The answer says which is which.';

export const SET_HELP =
  'update_person sends what was found about one person as ONE set of changes to their page, reviewed together as a before-and-after comparison. Call get_person_for_update first: it gives the ids, the values now and what is waiting already.\n' +
  `\`changes\` (up to ${MAX_SET_CHANGES}) are objects with \`op\` and that op\'s fields; each carries its own \`sources\` (at most ${MAX_SOURCE_REFS}, for a life story ${MAX_STORY_SOURCE_REFS}; \`{"ref": "register"}\` points at one of the call\'s, and may add what it \`says\` about this fact) and may carry a \`note\` for the reviewer. A removal gives the source that shows the old statement to be wrong, or the numbered one that does not say it. A change of something the record has on a source needs a \`note\` saying why yours is better; the earlier value is kept.\n` +
  'Dates are given as the documents give them ("about 1850", "1736/7"). In an edit send only what changes; null empties a value, which counts as a removal. `-remove`, `-leave` and `-untag` ops need a `reason`. \n' +
  `A life story has at most ${NARRATIVE_MAX} characters, the other long texts 6000, a reason or a note 300; at most ${MAX_WEB_FILES} files a call, pictures and scans together.\n` +
  'All or nothing: if any entry cannot be taken, nothing is sent and the answer lists each fault by its index and how to fix it. `dry_run: true` checks everything first. Returns the set id, what became of each change, `warnings` (a quotation that is not on its page, a source too weak for what it carries: correct it), and `reviewAt`, the page where a person reviews it.';

/** Said of every tool whose changes wait. */
const WAITS_FIRST = 'Nothing changes at once: it waits for whoever has to agree, unless the family member lets you make changes without review. The answer says which: tell them.';

const GET_FOR_UPDATE: ToolDefinition = {
  name: 'get_person_for_update',
  title: 'Get a person\'s page for updating',
  readOnly: true,
  description:
    'The pieces of one person\'s page that update_person can change, each with its id, its value now and its sources, and `whatHappens` to a change. Read it right before update_person. `canUpdate: false` says `why` not; `waitingChanges` wait already: do not send the same again. ' +
    'Long texts and lists are shortened, and said so: never send a shortened text back, ask for its `sections` with `full: true`.',
  inputSchema: object(
    {
      id: PERSON_ID('Whose page.'),
      sections: { type: 'array', maxItems: PARTS.length, items: { type: 'string', enum: [...PARTS] }, description: 'Only these parts.' },
      full: { type: 'boolean', description: 'Nothing shortened: before rewriting a life story.' },
    },
    ['id'],
  ),
  async run(args, ctx) {
    const id = resolvePerson(ctx, await ctx.deps.tree.get(), args.id, 'id');
    const parts = (args.sections ?? []) as Part[];
    return formAnswer(ctx, id, parts.length ? parts : PARTS, args.full === true);
  },
};

const UPDATE_PERSON: ToolDefinition = {
  name: 'update_person',
  title: 'Update a person\'s page',
  readOnly: false,
  sourced: { by: 'piece' },
  once: true,
  description:
    'Send what was found about one person as ONE set of changes to their page, reviewed together. Read get_help {"topic": "update_person"} once before your first call (every change with its fields), and {"topic": "records"} before you send `records`. get_person_for_update gives the ids and the values now. ' +
    'Each change and record has `sources` of its own; one that replaces something sourced a `note` saying why yours is better; a removal a `reason`. Refused: anybody in a closed branch (get_research_scope), street addresses; send nothing from people-search or social-media sites. If one entry cannot be taken nothing is sent, and every fault is listed. ' +
    `${WAITS_FIRST} Send \`dry_run: true\` first.`,
  help: (f) => (f.at?.startsWith('records') ? 'records' : 'update_person'),
  inputSchema: object(
    {
      personId: PERSON_ID('Whose page.'),
      summary: { type: 'string', minLength: 3, maxLength: 300, description: 'For the reviewer: what was found, why it changes the page.' },
      sources: SOURCES('Sources several changes share ({"ref": "register"}) or a life story marks (`[^register]`).', { ref: 'Your name for it.' }),
      changes: { type: 'array', maxItems: MAX_SET_CHANGES, items: { type: 'object', properties: { op: { type: 'string', enum: Object.keys(OPS) } }, required: ['op'], additionalProperties: { maxLength: NARRATIVE_MAX } }, description: 'For example {"op": "fields", "fields": {"born": {"d": "3 May 1850", "p": "Marlow"}}, "sources": [{"n": 12}]}.' },
      records: { type: 'array', maxItems: MAX_RECORDS, items: { type: 'object', properties: { type: { type: 'string', enum: [...PROPOSABLE_FACTS] } }, required: ['type'], additionalProperties: { maxLength: 10_000 } }, description: 'Structured records, in the same set.' },
      dry_run: DRY_RUN,
    },
    ['personId', 'summary'],
  ),
  run: updatePerson,
};

const PERSON_KEYS = ['name', 'given', 'middle', 'surname', 'suffix', 'nickname', 'birthMiddle', 'birthSurname', 'born', 'died', 'sex', 'living', 'note'] as const;

const ADD_PERSON: ToolDefinition = {
  name: 'add_person',
  title: 'Add someone new to the record',
  readOnly: false,
  sourced: { by: 'finding' },
  once: true,
  description:
    'Add someone who is not in the record, with how they are related to someone who is. FIRST look for them with search_people (birth and married surnames, other spellings). If somebody on record may be the same, nothing is sent and `candidates` lists them: open each, and only when it is none of them send again with their ids in `notTheSameAs`. ' +
    `Read get_help {"topic": "add_person"} once before your first call. ${WAITS_FIRST} Places, events and the rest follow with update_person.`,
  help: 'add_person',
  inputSchema: object(
    {
      name: { type: 'string', maxLength: 120, description: 'Full name, as the sources give it; or `given` and `surname`.' },
      given: { type: 'string', maxLength: 120, description: 'First name.' },
      middle: { type: 'string', maxLength: 120, description: 'In use now.' },
      surname: { type: 'string', maxLength: 120, description: 'Surname.' },
      suffix: { type: 'string', maxLength: 40, description: '"Jr"' },
      nickname: { type: 'string', maxLength: 80, description: 'Nickname.' },
      birthSurname: { type: 'string', maxLength: 200, description: 'When it is another.' },
      birthMiddle: { type: 'string', maxLength: 120, description: 'When they were others.' },
      born: { type: 'string', maxLength: 120, description: 'Date as written ("about 1850"), no place.' },
      died: { type: 'string', maxLength: 120, description: 'Date as written.' },
      sex: { type: 'string', enum: ['M', 'F', 'U'], description: 'U: not recorded.' },
      living: { type: 'boolean', description: 'Only if known to be living.' },
      note: { type: 'string', maxLength: 300, description: 'For the reviewer.' },
      relation: {
        type: 'object',
        description: 'What the new person is (`relation`) to someone on record (`personId`).',
        properties: {
          personId: PERSON_ID('Who is on record.'),
          relation: { type: 'string', enum: ['parent', 'partner', 'child', 'sibling'] },
          kind: { type: 'string', maxLength: 40 },
          coParentId: { type: 'string', maxLength: 80 },
          sharedParentIds: { type: 'array', items: { type: 'string', maxLength: 80 }, maxItems: 4 },
          start: { type: 'object', additionalProperties: { maxLength: 200 } },
          end: { type: 'object', additionalProperties: { maxLength: 200 } },
        },
        required: ['personId', 'relation'],
        additionalProperties: false,
      },
      sources: SOURCES('What shows that they lived, and how they are related.', { max: MAX_SOURCE_REFS }),
      notTheSameAs: PEOPLE_IDS(20, 'Ids of namesakes on record whom you looked at and who are somebody else.'),
      allowUnusual: { type: 'boolean', description: 'Dates that look wrong have been checked.' },
      dry_run: DRY_RUN,
    },
    ['relation', 'sources'],
  ),
  async run(args, ctx) {
    const { deps, user } = ctx;
    const snap = await deps.tree.get();
    const relation = args.relation as Args;
    const other = strictPerson(snap, relation.personId, 'relation.personId');
    const asAdmin = user.assistantAdmin === true;
    const dry = args.dry_run === true;
    try {
      const person = Object.fromEntries(PERSON_KEYS.flatMap((k) => (isBlank(args[k]) ? [] : [[k, args[k]]])));
      const body = {
        ...person,
        link: { ...relation },
        sources: sourcesOf(args.sources, 'sources'),
        allowDuplicate: anotherPerson(snap, person, args.notTheSameAs),
        allowUnusual: args.allowUnusual === true,
      };
      const sent = await deps.profileEdits.addPerson(user, body, { ...sending(ctx), ...(dry ? { dryRun: true } : {}) });
      if (dry) return { dryRun: true, what: sent.change.summary, relatedTo: ref(ctx, snap, other), outcome: sent.applied ? AT_ONCE : asAdmin ? ON_SITE : WAITS[sent.change.needs ?? 'admin'], ...warnings(sent.warnings), message: DRY_SAID };
      const made = sent.personId ? ref(ctx, await deps.tree.get(), sent.personId) : null;
      return {
        added: sent.applied,
        id: sent.change.id,
        what: sent.change.summary,
        ...(made ? { person: made } : {}),
        relatedTo: ref(ctx, snap, other),
        outcome: sent.applied ? AT_ONCE : asAdmin ? ON_SITE : WAITS[sent.change.needs ?? 'admin'],
        ...warnings(sent.warnings),
        ...(sent.applied ? {} : { reviewAt: profileUrl(deps, other) }),
        message: sent.applied
          ? 'Added ' + (asAdmin ? 'with the administrator\'s rights' : 'as the family member\'s own change') + ', as "probable". Continue with get_person_for_update and update_person for places, events and the rest.'
          : 'Sent. The person is not in the record yet: an administrator decides in the end. Do not send them again; list_my_suggestions shows what becomes of it.',
      };
    } catch (e) {
      if (e instanceof ProfileError && e.code === 'namesake_exists' && Array.isArray(e.extra?.candidates)) {
        return {
          added: false,
          sent: false,
          why: 'Someone of this name is in the record already. Nothing was sent.',
          code: e.code,
          candidates: (e.extra.candidates as LikelyPerson[]).map((c) => ({ ...brief(ctx, snap, snap.index.light[snap.index.pos.get(c.personId) as number]!), ...lean({ alsoKnownAs: c.also, match: c.match }) })),
          next: 'Open each with get_person. If it is one of them, use update_person (connection-add with "other": {"personId": …} for the family link). If it is none of them, send this again with the ids of those of the same name in notTheSameAs.',
        };
      }
      return refusal(e, deps.now());
    }
  },
};

/** Read, then write, in the order they are used. */
export const UPDATE_TOOLS = { read: GET_FOR_UPDATE, write: [UPDATE_PERSON, ADD_PERSON] } as const;
/** Where an administrator reviews what is not about one page. */
export const queueUrl = (ctx: ToolContext): string => siteUrl(ctx.deps, 'admin');
