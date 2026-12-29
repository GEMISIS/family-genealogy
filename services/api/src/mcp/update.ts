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
import type { SourceRef, ProfileEdit, SendOptions, SetResult, ChangeView, Outcome, LifeItem } from '../core/profile-changes';
import { isLiving, recordSaysDied } from '../core/deaths';
import { shownChanges } from '../core/hidden-changes';
import { LIFE_EVENT_KINDS, MAX_SET_CHANGES, MAX_SOURCE_REFS, MAX_STORY_SOURCE_REFS, PROFILE_NAME_KINDS, ProfileError, stateOf } from '../core/profile-changes';
import { JOURNEY_KINDS, JOURNEY_MEANS } from '../core/journeys';
import { END_REASONS, PARENT_KINDS, PARTNER_KINDS, SIBLING_KINDS } from '../core/profile-links';
import type { Snapshot } from '../core/snapshot';
import type { SuggestionSource } from '../core/suggestions';
import { MAX_SET_ROWS, SuggestionError, storyContext } from '../core/suggestions';
import { StoryDraftError } from '../core/blocks';
import { NARRATIVE_MAX } from '../core/narrative';
import { LIFE_STORY, SOURCE_KEY_MAX, SOURCE_KEY_RE, validateStoryMd } from '../core/story-md';
import type { LikelyPerson } from '../core/setup';
import { isId, isPlainObject } from '../core/validate';
import { MAX_ADDRESS } from '../core/web-files';
import type { FactType, ReadFact } from '../db/facts';
import { ASSOCIATION_KINDS, BATTLE_KINDS, DISPOSITIONS, ENDED_AS, FACTS, FactError, MILESTONE_KINDS, NAME_KINDS, OUTCOMES, PRESENCE, PROPOSABLE_FACTS, organizationIndex, readFact } from '../db/facts';
import { selectIn } from '../db/sync';
import type { Row } from '../db/types';
import { iso } from '../core/profile';
import { noPerson, resolvePerson } from './args';
import { SCOPE_EXPLANATION } from './person';
import type { WebFile } from './web-files';
import { FILES_MS, MAX_WEB_FILES, PICTURE_HELP, PICTURE_KEYS, SCANS_HELP, STORY_PICTURES_HELP, fetchFiles, notTooMany, peopleOpen, pictureOp, readScans, storyPictures } from './web-files';
import { PERSON_ID, ToolError, lean, object, profileUrl, ref, shorten, siteUrl } from './shared';
import type { ToolContext, ToolDefinition } from './shared';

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

/** What to do about each refusal of one change. */
const FIXES: Record<string, string> = {
  source_required: 'Give `sources`, on the call or on this change.',
  invalid_source: 'A source is {title, url}, {title, citation} or {n: a source number of the record}, each with an optional quote; one the life story marks as [^ref] has that `ref`.',
  reason_required: 'Add `reason`: 3 to 300 characters saying why it should go.',
  not_found: 'Read get_person_for_update again and use an id it gives.',
  nothing_changes: 'Leave this change out.',
  already_pending: 'Do not send it again. The family member can withdraw the waiting one under "My suggestions" on the site.',
  duplicate_in_set: 'Keep one of the two.',
  unusual_dates: 'Check the dates against the sources; if they are right, add "allowUnusual": true.',
  already_married: 'Check the sources; if both are right, add "allowUnusual": true, or record how the earlier marriage ended.',
  namesake_exists: 'Look at the people named first. If it is one of them, send "other": {"personId": …}; if it is truly someone else, add "allowDuplicate": true.',
  street_address: 'Give the town or village only.',
  branch_closed: 'Leave this person out: nobody in their branch has opened it for research.',
};

interface Fault {
  /** "changes[2]", "records[0]". */
  at: string;
  code: string;
  message: string;
  candidates?: unknown;
}

const lookalike = (c: LikelyPerson): string => `${c.personId} (${c.name}${c.born || c.died ? `, ${c.born ?? '?'} – ${c.died ?? (c.living ? '' : '?')}` : ''})`;

function refusedSet(faults: readonly Fault[]): never {
  const order = (f: Fault) => (f.at.startsWith('records') ? 1000 : 0) + Number(/\d+/.exec(f.at)?.[0] ?? 0);
  const lines = [...faults].sort((a, b) => order(a) - order(b)).map((f) => {
    const people = Array.isArray(f.candidates) && f.candidates.length ? ` On record already: ${(f.candidates as LikelyPerson[]).slice(0, 5).map(lookalike).join('; ')}.` : '';
    return `- ${f.at} (${f.code}): ${f.message}${people}${FIXES[f.code] ? ` Fix: ${FIXES[f.code]}` : ''}`;
  });
  throw new ToolError(`Refused (invalid_set): nothing was sent, because ${faults.length === 1 ? 'one entry' : `${faults.length} entries`} cannot be taken as sent (counted from 0). Correct and send the whole call again.\n${lines.join('\n')}`);
}

/** A refusal of the whole call, in words the model can act on; anything unexpected is thrown on. */
export function refusal(e: unknown): never {
  if (!(e instanceof ProfileError) && !(e instanceof SuggestionError)) throw e;
  if (e.code === 'branch_closed') {
    throw new ToolError(`Refused (branch_closed): ${e.message} Nothing was submitted. Do not research this branch further and do not send this again. Tell the family member that research here has to be opened by someone in that branch; nobody, including administrators, can bypass this. list_open_branches shows where research is welcome.`);
  }
  throw new ToolError(`Refused (${e.code}): ${e.message} Nothing was submitted.${FIXES[e.code] ? ` ${FIXES[e.code]}` : ''}`);
}

function faultsOf(e: unknown, place: (index: number) => string): Fault[] {
  if (!(e instanceof ProfileError) || e.code !== 'invalid_set' || !Array.isArray(e.extra?.errors) || !e.extra.errors.length) return refusal(e);
  return (e.extra.errors as { index: number; code: string; message: string; candidates?: unknown }[]).map((x) => ({ at: place(x.index), code: x.code, message: x.message, candidates: x.candidates }));
}

/** The person a write tool names: an id of the record, nothing looser. */
function strictPerson(snap: Snapshot, v: unknown, key: string): string {
  if (!isId(v) || !snap.index.pos.has(v)) throw new ToolError(noPerson(snap, key, v));
  return v;
}

// ---------------------------------------------------------------------------------------------
// sources
// ---------------------------------------------------------------------------------------------

const UPDATE_SOURCES = (what: string, marked = false): Record<string, unknown> => ({
  type: 'array',
  minItems: 1,
  maxItems: marked ? MAX_STORY_SOURCE_REFS : MAX_SOURCE_REFS,
  description: `${what} Each is {title, url} (a link), {title, citation} (a full written reference when there is no link) or {n} (a source already in the record, by its number), with the words that support the claim in \`quote\`.`,
  items: {
    type: 'object',
    properties: {
      ...(marked ? { ref: { type: 'string', pattern: SOURCE_KEY_RE.source, maxLength: SOURCE_KEY_MAX, description: 'What the life story marks it by: `[^ref]`.' } } : {}),
      title: { type: 'string', maxLength: 300, description: 'What the source is, for example "1850 US census, Tarrow County, household 212".' },
      url: { type: 'string', maxLength: MAX_ADDRESS, description: 'An http(s) link to it.' },
      citation: { type: 'string', maxLength: 2000, description: 'A full reference when there is no link (book and page, certificate number, archive and call number).' },
      n: { type: 'integer', minimum: 1, description: 'Instead of the above: the number of a source the record has.' },
      quote: { type: 'string', maxLength: 3000, description: 'The words in the source that support the claim.' },
    },
    additionalProperties: false,
  },
});

const isBlank = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'string' && !v.trim());

/** Sources as the tools take them → as a page's change takes them. What a value may hold is checked by the server's own reader. */
function sourceRefs(v: unknown, where: string): SourceRef[] {
  const bad = (m: string): never => {
    throw new ProfileError(400, 'invalid_source', `${where}: ${m}`);
  };
  if (!Array.isArray(v) || !v.length || v.length > MAX_STORY_SOURCE_REFS) return bad(`give 1 to ${MAX_STORY_SOURCE_REFS} sources.`);
  return v.map((raw, i): SourceRef => {
    if (!isPlainObject(raw)) return bad(`source ${i} must be an object.`);
    for (const k of Object.keys(raw)) if (!['ref', 'title', 'url', 'citation', 'n', 'quote'].includes(k)) bad(`source ${i} has an unknown field "${k.slice(0, 30)}".`);
    const quote = { ...(isBlank(raw.quote) ? {} : { quote: raw.quote as string }), ...(isBlank(raw.ref) ? {} : { ref: raw.ref as string }) };
    if (!isBlank(raw.n) && !isBlank(raw.ref)) return bad(`source ${i}: a source of the record is marked by its number, [^${String(raw.n).slice(0, 12)}], and has no ref.`);
    if (!isBlank(raw.n)) return { kind: 'existing', n: raw.n as number, ...(isBlank(raw.quote) ? {} : { note: shorten(String(raw.quote), 590) }) };
    if (!isBlank(raw.url) && !isBlank(raw.citation)) return bad(`source ${i}: give url or citation, not both (the wording that matters goes in quote).`);
    if (!isBlank(raw.url)) return { kind: 'link', title: raw.title as string, url: raw.url as string, ...quote };
    if (!isBlank(raw.citation)) return { kind: 'citation', title: raw.title as string, citation: raw.citation as string, ...quote };
    return bad(`source ${i} needs a url, a citation, or n (the number of a source in the record).`);
  });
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
  'connection-add': ['relation', 'other', 'kind', 'start', 'end', 'coParentId', 'sharedParentIds', 'allowUnusual', 'allowDuplicate'],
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
export const ITEM_KEYS: Record<string, readonly string[]> = {
  home: ['type', 'place', 'fromYear', 'toYear', 'date', 'text'],
  event: ['type', 'kind', 'title', 'date', 'end', 'place', 'text', 'organization', 'outcome', 'detail'],
  work: ['type', 'title', 'date', 'end', 'place', 'text', 'organization', 'sector'],
};

const OPS_HELP = [
  '| op | what it does | example |',
  '|---|---|---|',
  '| fields | set header facts and texts: name, given (the first name alone), middle, surname, suffix, nickname, birthMiddle, birthSurname, sex (M, F, U), born and died {d, p}, buried {p, u: the grave\'s page}, living, narrative (the whole life story, see below), evidence, wall (what is still missing), changes (the research note), about (only on the family member\'s own page); an administrator also status and group | {"op":"fields","fields":{"born":{"d":"3 May 1850","p":"Marlow, Tarrow County"}}} |',
  `| name-add / name-remove | another name (${PROFILE_NAME_KINDS.join(', ')}) | {"op":"name-add","name":{"kind":"married","full":"Ada Voss"}} |`,
  `| life-add / life-edit / life-remove | a home, an event (kind: ${LIFE_EVENT_KINDS.join(', ')}) or work; an edit names only what changes | {"op":"life-add","item":{"type":"home","place":"Marlow","fromYear":1870,"toYear":1881}} |`,
  `| connection-add | a parent, child (${PARENT_KINDS.join(', ')}), partner (${PARTNER_KINDS.join(', ')}; start {d, p}, end {d, reason: ${END_REASONS.join(', ')}}) or sibling (${SIBLING_KINDS.join(', ')}); someone on record, or "other":{"newPerson":{"name","born","died","sex"}} | {"op":"connection-add","relation":"parent","kind":"birth","other":{"personId":"given-surname-1820"}} |`,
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

const STORY_HELP =
  `\`narrative\` is one markdown document of at most ${NARRATIVE_MAX} characters, in the format propose_story describes: a \`# \` summary line, headings, lists, quotes, pictures of the record by id, cards, people linked by id, and a source mark after each sentence that needs one: \`[^12]\`, or \`[^mill-deed]\` for the source sent with \`"ref": "mill-deed"\`. ` +
  `It replaces the whole text: send back every line, mark and picture that stays. ${STORY_PICTURES_HELP} There \`pictures\` stands beside the op: {"op":"fields","fields":{"narrative":"…"},"pictures":[{"ref":"old-mill","url":…,"caption":…,"page":…,"credit":…}]}.`;

const RECORDS_HELP = [
  '`records` are structured records that are not lines of the page yet: {"type", …fields}, the person being this one unless said otherwise. Read get_person_records first.',
  '- occupation: title, sector, organization, place, from, to, note.',
  `- milestone: kind (${MILESTONE_KINDS.join(' | ')}), title, date, end, place, organization, outcome, detail ({"office","party","opponent","votes"} for an election), text.`,
  `- service: conflict (its id), side (its id), organization (the unit), unit, rank, from, to, ended_as (${ENDED_AS.join(' | ')}), ended, sequence. A man who changed sides is two service records in order, each with its own side.`,
  `- service-battle: service (a service id of this person), battle (its id), presence (${PRESENCE.join(' | ')}), outcome (${OUTCOMES.join(' | ')}), note.`,
  `- name: kind (${NAME_KINDS.join(' | ')}), given, surname, full, from_year.`,
  `- enslaved: name (as written) and/or description, sex, age, est_birth_year, held_by (a person id), record, date, place, valuation, disposition (${DISPOSITIONS.join(' | ')}), disposition_text, received_by or received_by_name, linked_person, note. Say what the record says, in its words; do not infer.`,
  '- alternate: a rival value: field (birth_date, birth_place, death_date, parents, name, …), value, preferred (what the record holds), note.',
  `- association: a tie to someone who is not close family: other (a person id) or other_name, kind (${ASSOCIATION_KINDS.join(' | ')}: what the other was to the person), date, note.`,
  `Each may carry its own \`sources\`, a \`summary\` line and \`details\` for the reviewer, \`grade\` (confirmed, probable, lead), and \`scans\`. ${SCANS_HELP} When the record is kept and cites one source, they become pages of that source.`,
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
  sources?: SourceRef[];
  note?: unknown;
  /** The new pictures of a life story (core/story-pictures.ts). */
  pictures?: Record<string, unknown>[];
}

/** One change as sent → as the page's own service takes it. The files it names by web address go to `files`. Throws ProfileError. */
function readChange(raw: unknown, i: number, life: ReadonlyMap<string, LifeItem>, asAdmin: boolean, files: WebFile[]): ReadChange {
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
  let op: Record<string, unknown> = { ...flat, op: name };
  if (name === 'picture-add') {
    const picture = pictureOp(flat, `changes[${i}]`);
    op = picture.op;
    files.push(picture.file);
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
  return { op, ...(shown.list.length ? { pictures: shown.list } : {}), ...(sources === undefined || sources === null ? {} : { sources: sourceRefs(sources, `changes[${i}]`) }), ...(note === undefined || note === null ? {} : { note }) };
}

// ---------------------------------------------------------------------------------------------
// the structured records
// ---------------------------------------------------------------------------------------------

interface ReadRecord {
  type: FactType;
  summary: string;
  details: string;
  fact: Record<string, unknown>;
  sources: SuggestionSource[];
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
  const refs = own === undefined || own === null ? shared : sourceRefs(own, `records[${i}]`);
  if (!refs.length) return bad('Say where this comes from.', 'source_required');
  const numbers = [given.src, given.source].flatMap((v) => (Array.isArray(v) ? v : [v])).filter((n) => !isBlank(n));
  delete given.source;
  const sources: SuggestionSource[] = [];
  for (const r of refs) {
    if (r.kind === 'link') sources.push({ title: r.title, url: r.url, ...(r.quote ? { quote: r.quote } : {}) });
    else if (r.kind === 'citation') sources.push({ title: r.title, citation: r.citation, ...(r.quote ? { quote: r.quote } : {}) });
    else if (r.kind === 'existing') {
      const s = snap.sourceByN.get(r.n) ?? bad(`Source ${String(r.n).slice(0, 12)} is not in the record.`, 'invalid_source');
      if (!s.url && !s.says) bad(`Source ${r.n} has neither a link nor a written reference in the record: give this record another source as well.`, 'invalid_source');
      sources.push(s.url ? { title: s.title, url: s.url } : { title: s.title, citation: s.says as string });
      numbers.push(r.n);
    }
  }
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
  let shared: SourceRef[];
  try {
    shared = sourceRefs(args.sources, 'sources');
  } catch (e) {
    return refusal(e);
  }

  // everything is read and checked first, so that all that is wrong is said at once and nothing goes half-way
  const faults: Fault[] = [];
  const fault = (at: string, e: unknown): void => {
    if (!(e instanceof ProfileError)) throw e;
    faults.push({ at, code: e.code, message: e.message, candidates: e.extra?.candidates });
  };
  const editsLife = sentChanges.some((c) => isPlainObject(c) && (c.op === 'life-edit' || (isPlainObject(c.op) && c.op.op === 'life-edit')));
  const life = new Map(((editsLife ? await deps.profileEdits.get(viewer(ctx), id) : null)?.life ?? []).map((l) => [l.id, l]));
  const changes: ReadChange[] = [];
  const places: number[] = [];
  const files: WebFile[] = [];
  for (const [i, raw] of sentChanges.entries()) {
    try {
      const change = readChange(raw, i, life, asAdmin, files);
      for (const people of [change.op.op === 'picture-add' ? change.op.people : [], ...(change.pictures ?? []).map((p) => p.people)]) await peopleOpen(ctx, snap, people);
      changes.push(change);
      places.push(i);
    } catch (e) {
      fault(`changes[${i}]`, e);
    }
  }
  const records: ReadRecord[] = [];
  const orgId = sentRecords.length ? await organizationIndex(deps.db) : () => undefined;
  for (const [i, raw] of sentRecords.entries()) {
    try {
      records.push(await readRecord(ctx, snap, id, raw, i, shared, orgId, files));
    } catch (e) {
      fault(`records[${i}]`, e);
    }
  }
  notTooMany(files.length);
  const at = (index: number) => `changes[${places[index] ?? index}]`;
  // a record that says they have died tells it by the sources it shares with the changes, too
  const how = { ...sending(ctx), ...(records.some((r) => recordSaysDied(r.fact)) && (await isLiving(deps.db, id)) ? { death: true } : {}) };
  const body = { summary: args.summary, changes, sources: shared };
  let planned: SetResult | null = null;
  if (changes.length && (dry || faults.length || records.length || files.length)) {
    try {
      planned = await deps.profileEdits.submitSet(user, id, body, { ...how, dryRun: true });
    } catch (e) {
      faults.push(...faultsOf(e, at));
    }
  }
  if (faults.length) return refusedSet(faults);
  if ((planned?.results.length ?? 0) + records.length > MAX_SET_ROWS) throw new ToolError(`These come to more than ${MAX_SET_ROWS} separate changes. Send them in two calls. Nothing was submitted.`);

  // the files last, when all the rest can be taken: every one of them, or nothing is sent
  const until = Date.now() + FILES_MS;
  let fetched: string[] = [];
  if (!dry && files.length) {
    try {
      const got = await fetchFiles(ctx, files, until);
      if (got.faults.length) return refusedSet(got.faults);
      fetched = got.ids;
    } catch (e) {
      return refusal(e);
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
        const more = faultsOf(e, at);
        return refusedSet(more);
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
    const bare = <T extends Said>({ waits: _waits, ...rest }: T) => rest;
    return {
      ...(dry ? { dryRun: true } : { set: setId }),
      person: ref(ctx, snap, id),
      ...(asAdmin ? { actingAs: 'administrator' } : {}),
      applied,
      waiting: all.length - applied,
      ...(pieces.length ? { changes: pieces.map(bare) } : {}),
      ...(stored.length ? { records: stored.map(bare) } : {}),
      ...(dry ? {} : { reviewAt: profileUrl(deps, id) }),
      message: dry
        ? 'Nothing was sent or changed: this is what would happen. Send the same call without dry_run to do it.'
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

/** Puts a record in the set, and for an administrator's assistant keeps it at once, as the changes beside it are. */
async function sendRecord(ctx: ToolContext, personId: string, setId: string, r: ReadRecord): Promise<Said & { id?: string; why?: string }> {
  const { suggestions } = ctx.deps;
  const asAdmin = ctx.user.assistantAdmin === true;
  let id: string;
  try {
    const made = await suggestions.create(ctx.user, { personId, kind: 'fact', summary: r.summary, details: r.details, sources: r.sources, fact: r.fact, ...(r.scans.length ? { attachments: r.scans } : {}) }, { via: 'mcp', batchId: setId });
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
    // never at once, whoever's assistant it is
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

const RULES =
  'What the server enforces, for everyone:\n' +
  '1. `sources` are always required. No guesses, and no other online tree as proof; a lead is welcome when it is said to be one.\n' +
  '2. Research scope: a person outside the direct lines and the opened branches is refused (branch_closed), administrators included, and so is a change to an open page that names such a person: as a relative, a co-parent, a traveller, someone in a picture. (People not attached to the living family\'s tree, with nobody living connected to them, are in no branch, and open.) Check get_research_scope before researching.\n' +
  '3. Places are towns or villages, never street addresses. For living people and children, use published obituaries, public records and what the family supplies; nothing from people-search or social-media sites, and no telephone numbers.\n' +
  '4. NOTHING CHANGES AT ONCE for a family member\'s assistant: the call waits, as one set, for whoever has to agree (an administrator, the person, or a parent of a child), who keeps or declines each piece. Say so when you send it. When the account is an administrator\'s who lets this assistant act with their rights, additions and changes apply at once; every removal (emptying a value is one) still waits for a person on the site, as every picture and everything with a scan does. The answer says which is which.';

const GET_FOR_UPDATE: ToolDefinition = {
  name: 'get_person_for_update',
  title: 'Get a person\'s page for updating',
  readOnly: true,
  description:
    'The pieces of one person\'s page that update_person can change, each with the id to name and its value now: `fields` (name, dates, places, texts), `empty` (fields with nothing in them), `narrative` (the life story, with the `sources` its text marks: `cite` is the mark to keep or use again), `names`, `life` (homes, events, work), `family` (parents, partners, children), `journeys`, `pictures`, and `service` with its battles. `src` are the sources a piece cites (`uncited: true`: none); `whatHappens` says what a change, an addition, a new picture and a removal do for this family member (applied at once, or who it waits for), and `ifChanged`/`ifRemoved` where a piece differs. `canUpdate: false` says `why` the page takes no changes. ' +
    '`waitingChanges` are the changes to the page already waiting that this family member may see: do not send the same again. Read this right before update_person; use get_person to understand someone and get_person_records for what is behind the page. Long texts and lists are shortened to keep the answer near 15,000 characters, and said so: ask for `sections` with `full: true`.',
  inputSchema: object(
    {
      id: PERSON_ID('The person whose page is to be updated.'),
      sections: { type: 'array', maxItems: PARTS.length, items: { type: 'string', enum: [...PARTS] }, description: 'Only these parts. Omit for the whole page.' },
      full: { type: 'boolean', description: 'true: nothing shortened. Needed before rewriting a long life story.' },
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
  description:
    'Send what was found about one person as ONE set of changes to their page, reviewed together as a before-and-after comparison. Call get_person_for_update first: it gives the ids, the values now and what is waiting already.\n' +
    `${RULES}\n` +
    `\`changes\` (up to ${MAX_SET_CHANGES}) are objects with \`op\` and that op\'s fields; each may carry its own \`sources\` (instead of the call\'s; at most ${MAX_SOURCE_REFS}, for a life story ${MAX_STORY_SOURCE_REFS}) and a \`note\` for the reviewer:\n${OPS_HELP}\n` +
    'Dates are given as the documents give them ("about 1850", "1736/7"). In an edit send only what changes; null empties a value, which counts as a removal. `-remove`, `-leave` and `-untag` ops need a `reason`. \n' +
    `New pictures: ${PICTURE_HELP} At most ${MAX_WEB_FILES} files a call, pictures and scans together.\n` +
    `${STORY_HELP}\n${RECORDS_HELP}\n` +
    'All or nothing: if any entry cannot be taken, nothing is sent and the answer lists each fault by its index and how to fix it. `dry_run: true` checks everything but the files, which it does not fetch, and says what would happen, without sending. Returns the set id, what became of each change, and `reviewAt`, the page where a person reviews it.',
  inputSchema: object(
    {
      personId: PERSON_ID('Whose page.'),
      summary: { type: 'string', minLength: 3, maxLength: 300, description: 'One or two sentences for the reviewer: what was found, and why it changes the page.' },
      sources: UPDATE_SOURCES('Where it comes from: used for every change and record that brings none of its own.', true),
      changes: { type: 'array', maxItems: MAX_SET_CHANGES, items: { type: 'object', properties: { op: { type: 'string', enum: Object.keys(OPS) } }, required: ['op'], additionalProperties: { maxLength: NARRATIVE_MAX } }, description: `The changes, in the order they should be made (see the table above). A life story has at most ${NARRATIVE_MAX} characters, the other long texts 6000, a reason or a note 300.` },
      records: { type: 'array', maxItems: MAX_RECORDS, items: { type: 'object', properties: { type: { type: 'string', enum: [...PROPOSABLE_FACTS] } }, required: ['type'], additionalProperties: { maxLength: 10_000 } }, description: 'Structured records about the person, reviewed in the same set (see above).' },
      dry_run: { type: 'boolean', description: 'true: check everything and say what would happen; nothing is sent.' },
    },
    ['personId', 'summary', 'sources'],
  ),
  run: updatePerson,
};

const PERSON_KEYS = ['name', 'given', 'middle', 'surname', 'suffix', 'nickname', 'birthMiddle', 'birthSurname', 'born', 'died', 'sex', 'living', 'note'] as const;

const ADD_PERSON: ToolDefinition = {
  name: 'add_person',
  title: 'Add someone new to the record',
  readOnly: false,
  description:
    'Add someone who is not in the record yet, with how they are related to someone who is. FIRST look for them with search_people (birth and married surnames, other spellings): the same person must not be added twice. If someone of that name is on record, nothing is sent and `candidates` lists who it may be; send `allowDuplicate: true` only after checking that it is truly someone else.\n' +
    `${RULES}\n` +
    'The new person starts as "probable". Give the dates known here and add places, events and the rest with update_person once they are in the record. Returns whether they were added (with their id) or wait for an administrator.',
  inputSchema: object(
    {
      name: { type: 'string', maxLength: 120, description: 'Their full name, as the sources give it. Or give `given` and `surname`.' },
      given: { type: 'string', maxLength: 120, description: 'First name.' },
      middle: { type: 'string', maxLength: 120, description: 'Middle names in use now.' },
      surname: { type: 'string', maxLength: 120, description: 'Surname.' },
      suffix: { type: 'string', maxLength: 40, description: 'For example "Jr".' },
      nickname: { type: 'string', maxLength: 80, description: 'What they were called.' },
      birthSurname: { type: 'string', maxLength: 200, description: 'Surname at birth, when it is another.' },
      birthMiddle: { type: 'string', maxLength: 120, description: 'Middle names at birth, when they were others.' },
      born: { type: 'string', maxLength: 120, description: 'Date of birth as written ("about 1850"). No place here.' },
      died: { type: 'string', maxLength: 120, description: 'Date of death as written.' },
      sex: { type: 'string', enum: ['M', 'F', 'U'], description: 'M, F or U (not recorded).' },
      living: { type: 'boolean', description: 'true only for someone known to be living.' },
      note: { type: 'string', maxLength: 300, description: 'A few words for the reviewer: how this person was found.' },
      relation: {
        type: 'object',
        description: `What the new person is to someone in the record: {"personId": who, "relation": "parent" | "partner" | "child" | "sibling" (of that person), "kind"?: ${[...PARENT_KINDS, ...PARTNER_KINDS, ...SIBLING_KINDS].join(' | ')}, "coParentId"?: a child's other parent, "sharedParentIds"?: the parents a half-sibling shares, "start"?, "end"?: of a marriage}.`,
        properties: {
          personId: PERSON_ID('Someone in the record.'),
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
      sources: UPDATE_SOURCES('Where it comes from.'),
      allowDuplicate: { type: 'boolean', description: 'true: someone of this name is on record, and this is another person.' },
      allowUnusual: { type: 'boolean', description: 'true: dates that look wrong (a parent of 11, a second open marriage) have been checked.' },
    },
    ['relation', 'sources'],
  ),
  async run(args, ctx) {
    const { deps, user } = ctx;
    const snap = await deps.tree.get();
    const relation = args.relation as Args;
    const other = strictPerson(snap, relation.personId, 'relation.personId');
    const asAdmin = user.assistantAdmin === true;
    try {
      const body = {
        ...Object.fromEntries(PERSON_KEYS.flatMap((k) => (isBlank(args[k]) ? [] : [[k, args[k]]]))),
        link: { ...relation },
        sources: sourceRefs(args.sources, 'sources'),
        allowDuplicate: args.allowDuplicate === true,
        allowUnusual: args.allowUnusual === true,
      };
      const sent = await deps.profileEdits.addPerson(user, body, sending(ctx));
      const made = sent.personId ? ref(ctx, await deps.tree.get(), sent.personId) : null;
      return {
        added: sent.applied,
        id: sent.change.id,
        what: sent.change.summary,
        ...(made ? { person: made } : {}),
        relatedTo: ref(ctx, snap, other),
        outcome: sent.applied ? AT_ONCE : asAdmin ? ON_SITE : WAITS[sent.change.needs ?? 'admin'],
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
          candidates: (e.extra.candidates as LikelyPerson[]).map((c) => lean({ ...ref(ctx, snap, c.personId), alsoKnownAs: c.also, born: c.born, died: c.died, living: c.living || undefined, parents: c.parents, match: c.match })),
          next: 'Open each with get_person. If it is one of them, use update_person (connection-add with "other": {"personId": …} for the family link). If it is someone else, send this again with allowDuplicate: true.',
        };
      }
      return refusal(e);
    }
  },
};

/** Read, then write, in the order they are used. */
export const UPDATE_TOOLS = { read: GET_FOR_UPDATE, write: [UPDATE_PERSON, ADD_PERSON] } as const;
/** Where an administrator reviews what is not about one page. */
export const queueUrl = (ctx: ToolContext): string => siteUrl(ctx.deps, 'admin');
