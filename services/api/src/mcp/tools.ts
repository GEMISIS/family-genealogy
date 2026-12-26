/**
 * The MCP tools. Each one reads the snapshot through the same pure functions the HTTP routes use
 * (core/tree.ts, core/snapshot.ts) or goes through the same services (`deps.suggestions`,
 * `deps.research`), so the rules are enforced in one place:
 *  - `suggest_change` is `deps.suggestions.create(user, body, {via:'mcp'})`: sources and research
 *    scope are checked by the service, for every caller, with no bypass;
 *  - `report_action` is `deps.actions.report(user, id, body, {via:'mcp'})`, which files the same kind of
 *    suggestion through the same service; `take_action` is `deps.actions.take`;
 *  - the caller is always the account behind the bearer token and never an admin.
 *
 * Results are returned as they are in the record; nothing is added and no one is filtered out.
 * What this file adds is shape: the profile URL on every person, names beside ids, plain text
 * instead of markup, and a cap on every list (with `truncated: true` when it cut something).
 *
 * A problem with the arguments is a `ToolError`: it comes back as a tool result with
 * `isError: true` and a message the model can act on (MCP: "tool execution error").
 */
import type { ActionView } from '../core/actions';
import { AGENT_KINDS } from '../core/actions';
import { BLOCK_FORMAT_HELP, STORY_MAX_BLOCKS, convertLegacyBody } from '../core/blocks';
import type { JourneyFilter } from '../core/journeys';
import { JOURNEY_FORMAT_HELP, JOURNEY_KINDS, journeyDetail, listJourneys } from '../core/journeys';
import { ASSOCIATION_KINDS, DISPOSITIONS, ENDED_AS, MILESTONE_KINDS, NAME_KINDS, OUTCOMES, PRESENCE, PROPOSABLE_FACTS } from '../db/facts';
import { BRANCH_CLOSED_MESSAGE } from '../core/research';
import type { Snapshot } from '../core/snapshot';
import { routeToPath } from '../../../../web/src/nav-core.ts';
import { searchSources } from '../core/snapshot';
import { SUGGESTION_KINDS, SuggestionError } from '../core/suggestions';
import type { Relation, TreePerson } from '../core/tree';
import { TREE_MAX_DOWN, TREE_MAX_UP, relationship, search, subtree } from '../core/tree';
import type { LightPerson, Person, SessionUser } from '../core/types';
import { ACTION_KINDS, ACTION_STATUSES, ACTION_VALUES, SEARCH_RESULTS, WALL_VERDICTS } from '../core/types';
import { listWalls } from '../core/walls';
import { isId } from '../core/validate';
import type { AppDeps } from '../deps';

export interface ToolContext {
  deps: AppDeps;
  /** The account behind the bearer token. `isAdmin` is always false here. */
  user: SessionUser;
}

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** False for the tools that write: `suggest_change`, `take_action`, `report_action`, `report_recheck`. */
  readOnly: boolean;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, unknown>>;
}

/** A refusal or a mistake in the arguments, told to the model as a tool result with `isError`. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

// ---------------------------------------------------------------------------------------------
// limits
// ---------------------------------------------------------------------------------------------

const SEARCH_DEFAULT = 20;
const SEARCH_MAX = 50;
const KIN_MAX = 200;
const ANCESTOR_DEFAULT_GENERATIONS = 4;
const DESCENDANT_DEFAULT_GENERATIONS = 3;
const RELATIVES_MAX = 60;
const SOURCES_DEFAULT = 20;
const SOURCES_MAX = 50;
const WALLS_MAX = 50;
const OVERVIEW_WALLS_MAX = 15;
const OVERVIEW_OPEN_MAX = 3;
const BRANCH_OPEN_MAX = 40;
const BRANCH_REJECTED_MAX = 30;
const BRANCHES_MAX = 60;
const SUMMARY_SHORT = 400;
const COUNTRIES_MAX = 60;
const OPEN_BRANCHES_MAX = 100;
const MY_SUGGESTIONS_MAX = 50;
const ACTIONS_DEFAULT = 20;
const ACTIONS_MAX = 50;
const ACTION_NOTES_MAX = 30;
const SERVICE_DEFAULT = 25;
const SERVICE_MAX = 60;
const VISIT_DEFAULT = 20;
const VISIT_MAX = 40;
const WALL_LIST_DEFAULT = 25;
const WALL_LIST_MAX = 60;
const WALL_ROWS_MAX = 40;
const QUERY_MAX_CHARS = 200;

// ---------------------------------------------------------------------------------------------
// arguments
// ---------------------------------------------------------------------------------------------

type Args = Record<string, unknown>;

function only(args: Args, allowed: readonly string[]): void {
  for (const k of Object.keys(args)) {
    if (!allowed.includes(k)) throw new ToolError(`Unknown argument "${k.slice(0, 40)}". This tool takes: ${allowed.length ? allowed.join(', ') : 'no arguments'}.`);
  }
}

function text(args: Args, key: string, max: number): string | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new ToolError(`"${key}" must be a string.`);
  if (v.length > max) throw new ToolError(`"${key}" is too long (at most ${max} characters).`);
  const s = v.trim();
  return s === '' ? undefined : s;
}

function integer(args: Args, key: string, def: number, min: number, max: number): number {
  const v = args[key];
  if (v === undefined || v === null) return def;
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new ToolError(`"${key}" must be a whole number.`);
  return Math.min(max, Math.max(min, v));
}

function choice<T extends string>(args: Args, key: string, options: readonly T[]): T | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || !(options as readonly string[]).includes(v)) throw new ToolError(`"${key}" must be one of: ${options.join(', ')}.`);
  return v as T;
}

/** A person id that exists in the record. */
function personId(snap: Snapshot, args: Args, key: string, required: true): string;
function personId(snap: Snapshot, args: Args, key: string, required: false): string | undefined;
function personId(snap: Snapshot, args: Args, key: string, required: boolean): string | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === '') {
    if (required) throw new ToolError(`"${key}" is required: the id of a person in the record. Use search_people to find ids.`);
    return undefined;
  }
  if (!isId(v) || !snap.index.pos.has(v)) throw new ToolError(`No person with that id ("${key}"). Use search_people to find ids.`);
  return v;
}

// ---------------------------------------------------------------------------------------------
// shaping
// ---------------------------------------------------------------------------------------------

/**
 * The address of a page of the site, from its route word, in the clean form the browser app uses (the one table of
 * addresses is web/src/nav-core.ts, shared so the two cannot drift). People are addressed by id here, not by the
 * readable name-and-year form: an address an assistant has handed out must keep working when a name is corrected,
 * and the app shows the readable address as soon as the page opens.
 */
function siteUrl(deps: AppDeps, route: string): string {
  return deps.config.siteOrigin + (routeToPath(route) ?? '/');
}

function profileUrl(deps: AppDeps, id: string): string {
  return siteUrl(deps, `p-${id}`);
}

/** Id, name and profile URL: how a person is named inside another record. Unknown ids keep their id. */
function ref(ctx: ToolContext, snap: Snapshot, id: string): Record<string, unknown> {
  const i = snap.index.pos.get(id);
  if (i === undefined) return { id };
  return { id, name: snap.index.people[i].name, url: profileUrl(ctx.deps, id) };
}

function refs(ctx: ToolContext, snap: Snapshot, ids: readonly string[], max = RELATIVES_MAX): Record<string, unknown>[] {
  return ids.slice(0, max).map((id) => ref(ctx, snap, id));
}

function place(v: { d?: string; p?: string } | undefined): Record<string, string> | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const out: Record<string, string> = {};
  if (typeof v.d === 'string' && v.d) out.d = v.d;
  if (typeof v.p === 'string' && v.p) out.p = v.p;
  return Object.keys(out).length ? out : undefined;
}

/** A person as a line in a list: the light record's own fields, with the profile URL. */
function brief(ctx: ToolContext, p: LightPerson): Record<string, unknown> {
  const out: Record<string, unknown> = { id: p.id, name: p.name, url: profileUrl(ctx.deps, p.id) };
  if (p.years) out.years = p.years;
  if (p.sex) out.sex = p.sex;
  if (p.status) out.status = p.status;
  if (p.rel) out.rel = p.rel;
  if (typeof p.gen === 'number') out.gen = p.gen;
  if (p.group) out.group = p.group;
  const born = place(p.born);
  if (born) out.born = born;
  const died = place(p.died);
  if (died) out.died = died;
  if (p.living === 1) out.living = true;
  if (p.minor === 1) out.minor = true;
  if (p.parents.length) out.parents = p.parents;
  if (p.spouses.length) out.spouses = p.spouses.map((s) => s.id);
  if (p.nsrc) out.sourceCount = p.nsrc;
  return out;
}

/** The first `max` characters, cut at a word, with an ellipsis. */
function shorten(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '') + '…';
}

/** `<b>bold</b> &amp; more` → `bold & more`. The record only uses <b>, <i> and <em>. */
function plain(html: unknown): string {
  if (typeof html !== 'string') return '';
  return html
    .replace(/<[^>]{0,200}>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** Story text links people as `[[id|Name]]`; for a reader that is `Name (person id)`. */
function storyText(html: unknown): string {
  return plain(html).replace(/\[\[([A-Za-z0-9_-]{1,80})\|([^\]]{1,200})\]\]/g, '$2 (person $1)');
}

function sourceView(s: { n: number; title: string; says?: string; quote?: string; url?: string; kind?: string; checked?: string; dead?: number; wb?: string }): Record<string, unknown> {
  const out: Record<string, unknown> = { n: s.n, title: s.title };
  if (s.says) out.says = s.says;
  if (s.quote) out.quote = s.quote;
  if (s.url) out.url = s.url;
  if (s.kind) out.kind = s.kind;
  if (s.checked) out.checked = s.checked;
  if (s.dead) out.linkDead = true;
  if (s.wb) out.archivedCopy = s.wb;
  return out;
}

function kinView(ctx: ToolContext, p: TreePerson): Record<string, unknown> {
  const out = brief(ctx, p);
  out.generation = Math.abs(p.depth);
  if (p.lead) out.possibleLine = true;
  return out;
}

function wallUrl(deps: AppDeps, id: string): string {
  return siteUrl(deps, `wall-${id}`);
}

const VERDICT_GUIDE =
  'Verdicts: "open-good" (unsearched records that plausibly name them exist and can be reached), "open-offline" (it needs a record that is not online), "cold-silent" (the surviving records were read and do not name them), "cold-lost" (the records do not survive or do not reach back), "unplaced" (the person cannot be placed anywhere yet).';

function actionUrl(deps: AppDeps, id: string): string {
  return siteUrl(deps, `help-${id}`);
}

/** An action as a line in a list. */
function actionBrief(ctx: ToolContext, a: ActionView): Record<string, unknown> {
  const out: Record<string, unknown> = { id: a.id, title: a.title, url: actionUrl(ctx.deps, a.id), kind: a.kind, value: a.value, status: a.state.status };
  if (a.question) out.question = a.question;
  if (a.settles.length) out.settles = a.settles.map((p) => ({ id: p.id, name: p.name, url: profileUrl(ctx.deps, p.id) }));
  if (a.cost) out.cost = a.cost;
  if (a.time) out.time = a.time;
  if (a.who) out.who = a.who;
  if (a.state.takenBy) out.takenBy = a.state.takenBy.mine ? 'you (this family member)' : a.state.takenBy.name;
  out.assistantCanDoIt = AGENT_KINDS.includes(a.kind);
  return out;
}

const ACTION_KIND_GUIDE =
  'Kinds: "free-online-retry" (a free web page to read again: an assistant can do this itself); "sign-in-and-read" (a record behind a free or paid sign-in: an assistant can do it only when the family member is signed in to that site in a browser the assistant is driving, or pastes what the page says); ' +
  '"order-online", "order-by-post", "subscription", "membership", "dna", "ask-family", "visit-in-person" and "phone-or-email" need the person: an assistant can explain the steps, draft the letter or the questions, and afterwards help write up what came back, but must not claim to have done them.';

function refused(e: SuggestionError): never {
  if (e.code === 'branch_closed') {
    throw new ToolError(
      `Refused (branch_closed): ${e.message} Nothing was submitted. Do not research this branch further and do not send this again. Tell the family member that research here has to be opened by someone in that branch; nobody, including administrators, can bypass this. list_open_branches shows where research is welcome.`,
    );
  }
  throw new ToolError(`Refused (${e.code}): ${e.message} Nothing was submitted.`);
}

const SOURCES_SCHEMA: Record<string, unknown> = {
  type: 'array',
  minItems: 1,
  maxItems: 20,
  description: 'The evidence. At least one source must have a title and a url or a citation.',
  items: {
    type: 'object',
    properties: {
      title: { type: 'string', maxLength: 300, description: 'What the source is, for example "1850 US census, Tarrow County, household 212".' },
      url: { type: 'string', maxLength: 2000, description: 'An http(s) link to the source.' },
      citation: { type: 'string', maxLength: 2000, description: 'A full reference when there is no link (book and page, certificate number, archive and call number).' },
      quote: { type: 'string', maxLength: 3000, description: 'The words in the source that support the claim.' },
    },
    required: ['title'],
    additionalProperties: false,
  },
};

const SCOPE_EXPLANATION: Record<string, string> = {
  'direct-line': 'Open. This person is on the direct ancestral lines of the family (a direct ancestor, the husband or wife of one, or a deceased brother or sister of one), which are always open for research.',
  consented: 'Open. A family member in this branch has switched on research consent, which opens it for every signed-in relative.',
  closed: BRANCH_CLOSED_MESSAGE,
};

// ---------------------------------------------------------------------------------------------
// schema fragments
// ---------------------------------------------------------------------------------------------

const PERSON_ID = (what: string): Record<string, unknown> => ({ type: 'string', description: `${what} Person ids look like "given-surname-1850"; find them with search_people.`, maxLength: 80 });
const object = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({ type: 'object', properties, required, additionalProperties: false });

// ---------------------------------------------------------------------------------------------
// the tools
// ---------------------------------------------------------------------------------------------

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: 'search_people',
    title: 'Search people',
    readOnly: true,
    description:
      'Find people in the family record by name or place. Every word of `query` must match the person\'s name, another name they were known by (birth and married surnames both work) or a place they were born, died or lived; matching ignores case, accents and punctuation. ' +
      'Use `within` with a person id to search only that person\'s tree: their `ancestors`, `descendants` or `both` (the default). With `within` and no `query` you get that whole sub-tree. ' +
      'Returns `{total, people, truncated}`: each person has id, name, url (their profile on the family site), years, status, rel (relationship to the children at the root of the tree), birth and death, parents and spouses (ids). Results come nearest generation first; use `offset` for the next page. Follow with get_person for the full profile.',
    inputSchema: object({
      query: { type: 'string', description: 'Name and/or place words, for example "mary rowan" or "rowan ohio". At most 8 words are used.', maxLength: QUERY_MAX_CHARS },
      within: PERSON_ID('Restrict the search to the tree of this person.'),
      relation: { type: 'string', enum: ['ancestors', 'descendants', 'both'], description: 'With `within`: which side of that person\'s tree. Default both.' },
      limit: { type: 'integer', minimum: 1, maximum: SEARCH_MAX, description: `How many people to return. Default ${SEARCH_DEFAULT}, at most ${SEARCH_MAX}.` },
      offset: { type: 'integer', minimum: 0, description: 'Skip this many matches (for the next page). Default 0.' },
    }),
    async run(args, ctx) {
      only(args, ['query', 'within', 'relation', 'limit', 'offset']);
      const snap = await ctx.deps.tree.get();
      const query = text(args, 'query', QUERY_MAX_CHARS);
      const within = personId(snap, args, 'within', false);
      const relation = choice<Relation>(args, 'relation', ['ancestors', 'descendants', 'both']);
      if (!query && !within) throw new ToolError('Give a `query` (name or place words), or `within` (a person id) to list that person\'s tree.');
      const limit = integer(args, 'limit', SEARCH_DEFAULT, 1, SEARCH_MAX);
      const offset = integer(args, 'offset', 0, 0, 10_000_000);
      const found = search(snap.index, { q: query, within, relation: within ? (relation ?? 'both') : undefined, limit, offset, order: 'gen' });
      const truncated = offset + found.people.length < found.total;
      const out: Record<string, unknown> = { total: found.total, returned: found.people.length, offset, truncated, people: found.people.map((p) => brief(ctx, p)) };
      if (truncated) out.note = `Showing ${found.people.length} of ${found.total}. Ask again with offset ${offset + found.people.length} for more, or add words to narrow the search.`;
      return out;
    },
  },

  {
    name: 'get_person',
    title: 'Get a person\'s profile',
    readOnly: true,
    description:
      'The full profile of one person: names, dates and places, biography, timeline, the research notes (`evidence`, `summary`, `wall` for a brick wall, `changes`), their family (parents, possible parents that are only leads, step-parents, spouses, children, brothers and sisters, each with id, name and url), every source the profile cites (`sources`, numbered) and whether research on this person is open (`research`). ' +
      'Cite source numbers when you repeat facts. `status` tells you how firm the person\'s place in the tree is; never present a `lead` or `probable` link as proven.',
    inputSchema: object({ id: PERSON_ID('The person to read.') }, ['id']),
    async run(args, ctx) {
      only(args, ['id']);
      const snap = await ctx.deps.tree.get();
      const id = personId(snap, args, 'id', true);
      // through the same service the site's own profile route reads: nothing an admin has hidden is in it
      const detail = await ctx.deps.tree.person(id);
      if (!detail) throw new ToolError('No person with that id. Use search_people to find ids.');
      const p: Person = detail.person;
      const idx = snap.index;
      const i = idx.pos.get(id) as number;

      // the record as it is, minus what only makes sense in a browser (image paths behind the site login)
      const { photo: _photo, media: _media, narrative: _document, bio, parents, leadParents, spouses, steps, adoptive, ...rest } = p;
      const person: Record<string, unknown> = { ...rest, url: profileUrl(ctx.deps, id) };
      if (Array.isArray(bio) && bio.length) person.bio = bio.map(plain);

      const children = idx.children[i].map((c) => idx.people[c].id);
      const siblings: string[] = [];
      for (const parent of idx.parents[i]) {
        for (const c of idx.children[parent]) {
          const cid = idx.people[c].id;
          if (c !== i && !siblings.includes(cid)) siblings.push(cid);
        }
      }
      const family: Record<string, unknown> = {
        parents: refs(ctx, snap, parents),
        spouses: spouses.slice(0, RELATIVES_MAX).map((s) => (s.m ? { ...ref(ctx, snap, s.id), married: s.m } : ref(ctx, snap, s.id))),
        children: refs(ctx, snap, children),
        siblings: refs(ctx, snap, siblings),
      };
      if (Array.isArray(leadParents) && leadParents.length) family.possibleParents = refs(ctx, snap, leadParents);
      if (Array.isArray(adoptive) && adoptive.length) family.adoptiveParents = refs(ctx, snap, adoptive);
      if (Array.isArray(steps) && steps.length) {
        family.stepParents = steps.slice(0, RELATIVES_MAX).map((s) => ({ ...ref(ctx, snap, s.id), ...(s.via ? { marriedTo: s.via } : {}), ...(s.kind ? { kind: s.kind } : {}) }));
      }
      if (children.length > RELATIVES_MAX || siblings.length > RELATIVES_MAX) family.truncated = true;

      const scope = (await ctx.deps.research.scope(id)) ?? { open: false, reason: 'closed' as const };
      const research: Record<string, unknown> = { open: scope.open, reason: scope.reason, explanation: SCOPE_EXPLANATION[scope.reason] };
      if (scope.via) research.openedBy = ref(ctx, snap, scope.via.personId);

      const out: Record<string, unknown> = { person, family, sources: detail.sources.map(sourceView), research };
      if (detail.media.length) {
        out.media = detail.media.map((m) => {
          const v: Record<string, unknown> = { id: m.id };
          if (m.kind) v.kind = m.kind;
          if (m.caption) v.caption = m.caption;
          if (m.year !== undefined) v.year = m.year;
          if (m.credit) v.credit = m.credit;
          if (m.page_url) v.page_url = m.page_url;
          return v;
        });
        out.mediaNote = 'The images themselves are on the profile page (url), behind the site login.';
      }
      return out;
    },
  },

  {
    name: 'get_ancestors',
    title: 'Get ancestors',
    readOnly: true,
    description:
      `The ancestors of a person, nearest generation first: parents (generation 1), grandparents (2) and so on, up to \`generations\` (default ${ANCESTOR_DEFAULT_GENERATIONS}, at most ${TREE_MAX_UP}). ` +
      'Ancestors reached only through a possible, unproven parent are included and marked `possibleLine: true`: describe those as leads, not as established ancestors. ' +
      `At most ${KIN_MAX} people are returned; \`truncated: true\` means there are more (ask for fewer generations, or start from an ancestor further up).`,
    inputSchema: object(
      {
        id: PERSON_ID('Whose ancestors.'),
        generations: { type: 'integer', minimum: 1, maximum: TREE_MAX_UP, description: `How many generations up. Default ${ANCESTOR_DEFAULT_GENERATIONS}.` },
      },
      ['id'],
    ),
    async run(args, ctx) {
      only(args, ['id', 'generations']);
      const snap = await ctx.deps.tree.get();
      const id = personId(snap, args, 'id', true);
      const generations = integer(args, 'generations', ANCESTOR_DEFAULT_GENERATIONS, 1, TREE_MAX_UP);
      const tree = subtree(snap.index, id, generations, 0, { leads: true, maxPeople: KIN_MAX + 1 });
      if (!tree) throw new ToolError('No person with that id. Use search_people to find ids.');
      const people = tree.people.filter((p) => p.depth !== 0);
      const out: Record<string, unknown> = { person: ref(ctx, snap, id), generations, returned: people.length, truncated: tree.truncated, ancestors: people.map((p) => kinView(ctx, p)) };
      if (tree.truncated) out.note = `Only the nearest ${people.length} ancestors are shown. Ask for fewer generations, or call get_ancestors on one of these ancestors to go further up.`;
      return out;
    },
  },

  {
    name: 'get_descendants',
    title: 'Get descendants',
    readOnly: true,
    description:
      `The descendants of a person, nearest generation first: children (generation 1), grandchildren (2) and so on, down to \`generations\` (default ${DESCENDANT_DEFAULT_GENERATIONS}, at most ${TREE_MAX_DOWN}). Only proven parent links are followed. ` +
      `At most ${KIN_MAX} people are returned; \`truncated: true\` means there are more (ask for fewer generations, or start from a descendant).`,
    inputSchema: object(
      {
        id: PERSON_ID('Whose descendants.'),
        generations: { type: 'integer', minimum: 1, maximum: TREE_MAX_DOWN, description: `How many generations down. Default ${DESCENDANT_DEFAULT_GENERATIONS}.` },
      },
      ['id'],
    ),
    async run(args, ctx) {
      only(args, ['id', 'generations']);
      const snap = await ctx.deps.tree.get();
      const id = personId(snap, args, 'id', true);
      const generations = integer(args, 'generations', DESCENDANT_DEFAULT_GENERATIONS, 1, TREE_MAX_DOWN);
      const tree = subtree(snap.index, id, 0, generations, { maxPeople: KIN_MAX + 1 });
      if (!tree) throw new ToolError('No person with that id. Use search_people to find ids.');
      const people = tree.people.filter((p) => p.depth !== 0);
      const out: Record<string, unknown> = { person: ref(ctx, snap, id), generations, returned: people.length, truncated: tree.truncated, descendants: people.map((p) => kinView(ctx, p)) };
      if (tree.truncated) out.note = `Only the nearest ${people.length} descendants are shown. Ask for fewer generations, or call get_descendants on one of them.`;
      return out;
    },
  },

  {
    name: 'find_relationship',
    title: 'Find how two people are related',
    readOnly: true,
    description:
      'How two people in the record are related. `label` is what person `a` is to person `b` (for example "great-grandmother", "2nd cousin once removed", "wife of great-uncle", "step-great-grandmother"); `inverse` is what `b` is to `a`; `path` lists the people linking them, from a to b. ' +
      'Blood relationships follow proven parent links only; relationships by marriage and step relationships are named as such. `label: null` means the record holds no link between them.',
    inputSchema: object({ a: PERSON_ID('The first person.'), b: PERSON_ID('The second person.') }, ['a', 'b']),
    async run(args, ctx) {
      only(args, ['a', 'b']);
      const snap = await ctx.deps.tree.get();
      const a = personId(snap, args, 'a', true);
      const b = personId(snap, args, 'b', true);
      const r = relationship(snap.index, a, b);
      const out: Record<string, unknown> = { a: ref(ctx, snap, a), b: ref(ctx, snap, b), label: r.label, inverse: r.inverse ?? null };
      if (r.path) out.path = r.path.map((id) => ref(ctx, snap, id));
      if (r.label === null) out.note = 'The record holds no blood or marriage link between these two people.';
      return out;
    },
  },

  {
    name: 'list_branches',
    title: 'List the branches of the family',
    readOnly: true,
    description:
      'An overview of the record: its title, when it was built, how many people, direct ancestors, generations and sources it holds, and the branches of the family it is organised into. Each branch has an id, a label (usually the surnames), which side of the family it is on, a summary, how many people it has and how many open questions. ' +
      `Without arguments the summaries are shortened to about ${SUMMARY_SHORT} characters (\`summaryShortened: true\`); pass \`branch\` (a branch id) to get one branch with its full summary. ` +
      'A good first call. Follow with list_open_questions for a branch, get_story for its written chapter, or search_people.',
    inputSchema: object({ branch: { type: 'string', description: 'A branch id from this tool\'s own list, to get that branch with its full summary. Omit for the overview.', maxLength: 80 } }),
    async run(args, ctx) {
      only(args, ['branch']);
      const snap = await ctx.deps.tree.get();
      const m = snap.meta;
      const all = Array.isArray(m.branches) ? m.branches : [];
      const branch = text(args, 'branch', 80);
      if (branch && !all.some((b) => b.id === branch)) throw new ToolError(`No branch with that id. The branch ids are: ${all.map((b) => b.id).join(', ') || '(none)'}.`);
      const record: Record<string, unknown> = {};
      for (const k of ['title', 'rootNames', 'built', 'people', 'ancestors', 'generations', 'earliestYear', 'sources', 'media'] as const) {
        if (m[k] !== undefined && m[k] !== null) record[k] = m[k];
      }
      let shortened = false;
      const branches = all
        .filter((b) => !branch || b.id === branch)
        .slice(0, BRANCHES_MAX)
        .map((b) => {
          const v: Record<string, unknown> = { id: b.id, label: b.label };
          if (b.side) v.side = b.side;
          if (typeof b.summary === 'string' && b.summary) {
            if (branch || b.summary.length <= SUMMARY_SHORT) v.summary = b.summary;
            else {
              v.summary = shorten(b.summary, SUMMARY_SHORT);
              v.summaryShortened = true;
              shortened = true;
            }
          }
          if (typeof b.count === 'number') v.people = b.count;
          v.openQuestions = Array.isArray(b.open) ? b.open.length : 0;
          v.rejectedClaims = Array.isArray(b.rejected) ? b.rejected.length : 0;
          return v;
        });
      const truncated = !branch && all.length > branches.length;
      const out: Record<string, unknown> = { record, site: ctx.deps.config.siteOrigin, branches, stories: snap.storyList.length, truncated };
      if (shortened) out.note = 'Summaries are shortened here. Pass `branch` for one branch with its full summary.';
      return out;
    },
  },

  {
    name: 'get_story',
    title: 'Read a story',
    readOnly: true,
    description:
      'The written chapters of the family history, one per branch. Without `slug`: the list of stories (slug, title, summary line, branch). With `slug`: the whole story as ordered blocks: headings, paragraphs (people are named as "Name (person id)"), quotations with their citation, picture captions, and the people it is about (with urls). ' +
      'Stories are the family\'s own narrative; for the evidence behind a statement, open the person with get_person.',
    inputSchema: object({ slug: { type: 'string', description: 'The story to read, from the list this tool returns when called without arguments.', maxLength: 80 } }),
    async run(args, ctx) {
      only(args, ['slug']);
      const snap = await ctx.deps.tree.get();
      const slug = text(args, 'slug', 80);
      if (!slug) {
        return {
          stories: snap.storyList.map((s) => {
            const v: Record<string, unknown> = { slug: s.slug, title: s.title };
            if (s.kicker) v.kicker = s.kicker;
            if (s.dek) v.dek = s.dek;
            if (s.branch) v.branch = s.branch;
            if (s.side) v.side = s.side;
            return v;
          }),
        };
      }
      const story = isId(slug) ? await ctx.deps.tree.story(slug) : null;
      if (!story) throw new ToolError('No story with that slug. Call get_story without arguments to list the stories.');
      const body: Record<string, unknown>[] = [];
      for (const b of convertLegacyBody(story.body)) {
        switch (b.type) {
          case 'heading':
            body.push({ heading: plain(b.text) });
            break;
          case 'text':
            body.push({ text: storyText(b.text) });
            break;
          case 'quote':
            body.push(b.source ? { quote: plain(b.text), cite: plain(b.source) } : { quote: plain(b.text) });
            break;
          case 'figure':
            body.push({ picture: plain(b.caption ?? '') });
            break;
          case 'person': {
            // cards that follow one another read as one list of people
            const last = body[body.length - 1];
            const card = refs(ctx, snap, [b.id]);
            if (last && Array.isArray(last.people)) last.people.push(...card);
            else body.push({ people: card });
            break;
          }
          case 'place': {
            const v = snap.visitById.get(b.visit);
            if (v) body.push({ place: { title: v.title, where: [v.institution, v.town, v.region, v.country].filter(Boolean).join(', '), ...(b.note ? { note: b.note } : {}) } });
            break;
          }
          case 'timeline':
            body.push({ timeline: b.items.map((item) => ({ date: item.date, text: storyText(item.text) })), ...(b.title ? { title: b.title } : {}) });
            break;
          case 'map':
            body.push({ places: b.places.map((p) => ({ name: p.name, ...(p.year ? { year: p.year } : {}), ...(p.note ? { note: p.note } : {}) })), ...(b.title ? { title: b.title } : {}) });
            break;
        }
      }
      const out: Record<string, unknown> = { slug: story.slug, title: story.title };
      if (story.kicker) out.kicker = story.kicker;
      if (story.dek) out.dek = story.dek;
      if (story.branch) out.branch = story.branch;
      if (story.side) out.side = story.side;
      out.url = siteUrl(ctx.deps, `s-${story.slug}`);
      if (Array.isArray(story.people) && story.people.length) out.people = refs(ctx, snap, story.people);
      out.body = body;
      return out;
    },
  },

  {
    name: 'search_sources',
    title: 'Search sources',
    readOnly: true,
    description:
      'Search the numbered sources behind the record (census returns, parish registers, obituaries, headstones, probate, books and so on). Every word of `query` must occur in the source\'s title, what it says or its quotation. ' +
      'Each source has its number `n` (the number profiles cite), title, what it says, a quotation when one was taken, its link, its kind, how it was checked (`opened` means read in full) and the people citing it (`citedBy`, up to 8, with urls; `citedCount` is the full number). ' +
      `Returns at most ${SOURCES_MAX} sources per call; \`truncated: true\` means more matched (use \`offset\`).`,
    inputSchema: object(
      {
        query: { type: 'string', description: 'Words to look for, for example "census 1850" or a surname.', maxLength: QUERY_MAX_CHARS },
        kind: { type: 'string', description: 'Only sources of this kind, for example census, church, obituary, headstone, probate, newspaper, vital, military, land, book.', maxLength: 40 },
        limit: { type: 'integer', minimum: 1, maximum: SOURCES_MAX, description: `How many to return. Default ${SOURCES_DEFAULT}, at most ${SOURCES_MAX}.` },
        offset: { type: 'integer', minimum: 0, description: 'Skip this many matches. Default 0.' },
      },
      ['query'],
    ),
    async run(args, ctx) {
      only(args, ['query', 'kind', 'limit', 'offset']);
      const snap = await ctx.deps.tree.get();
      const query = text(args, 'query', QUERY_MAX_CHARS);
      const kind = text(args, 'kind', 40);
      if (!query && !kind) throw new ToolError('Give a `query` (words to look for in the sources).');
      if (kind && !/^[A-Za-z0-9_-]{1,40}$/.test(kind)) throw new ToolError('"kind" must be a single word such as census or obituary.');
      const limit = integer(args, 'limit', SOURCES_DEFAULT, 1, SOURCES_MAX);
      const offset = integer(args, 'offset', 0, 0, 10_000_000);
      const found = searchSources(snap, { q: query, kind, limit, offset });
      const truncated = offset + found.sources.length < found.total;
      const out: Record<string, unknown> = {
        total: found.total,
        returned: found.sources.length,
        offset,
        truncated,
        sources: found.sources.map((s) => ({ ...sourceView(s), citedBy: s.citedBy.map((c) => ({ id: c.id, name: c.name, url: profileUrl(ctx.deps, c.id) })), citedCount: s.citedCount })),
      };
      if (truncated) out.note = `Showing ${found.sources.length} of ${found.total}. Ask again with offset ${offset + found.sources.length} for more, or add words.`;
      return out;
    },
  },

  {
    name: 'list_open_questions',
    title: 'List open research questions',
    readOnly: true,
    description:
      'What is still unknown. For a branch: the open questions and next records to look for (`open`), the claims that were examined and rejected, with the reason (`rejected`: do not suggest these again without new evidence), and the people whose line stops at a brick wall (`brickWalls`, each with the note saying what is known and what is missing). ' +
      `Without arguments you get an overview of every branch: its first ${OVERVIEW_OPEN_MAX} open questions with the totals (\`openTotal\`, \`rejectedTotal\`, \`brickWallTotal\`) and the first ${OVERVIEW_WALLS_MAX} brick walls overall. Pass \`branch\` (a branch id from list_branches) for one branch in full: up to ${BRANCH_OPEN_MAX} open questions, ${BRANCH_REJECTED_MAX} rejected claims and ${WALLS_MAX} brick walls. \`truncated: true\` means something was left out. ` +
      'Before researching any of these, call get_research_scope for the person: only the direct lines and opened branches accept suggestions.',
    inputSchema: object({ branch: { type: 'string', description: 'A branch id from list_branches, for that branch in full. Omit for the overview of all branches.', maxLength: 80 } }),
    async run(args, ctx) {
      only(args, ['branch']);
      const snap = await ctx.deps.tree.get();
      const all = Array.isArray(snap.meta.branches) ? snap.meta.branches : [];
      const branch = text(args, 'branch', 80);
      if (branch && !all.some((b) => b.id === branch)) {
        throw new ToolError(`No branch with that id. The branch ids are: ${all.map((b) => b.id).join(', ') || '(none)'}.`);
      }
      const idx = snap.index;
      const wallsMax = branch ? WALLS_MAX : OVERVIEW_WALLS_MAX;
      const walls: Record<string, unknown>[] = [];
      const wallsByGroup = new Map<string, number>();
      let wallTotal = 0;
      for (let i = 0; i < idx.people.length; i++) {
        const p = idx.people[i];
        if (typeof p.wall !== 'string' || !p.wall) continue;
        if (p.group) wallsByGroup.set(p.group, (wallsByGroup.get(p.group) ?? 0) + 1);
        if (branch && p.group !== branch) continue;
        wallTotal++;
        if (walls.length < wallsMax) {
          const v: Record<string, unknown> = { id: p.id, name: p.name, url: profileUrl(ctx.deps, p.id) };
          if (p.years) v.years = p.years;
          if (p.status) v.status = p.status;
          if (p.group) v.group = p.group;
          v.wall = p.wall;
          walls.push(v);
        }
      }
      let truncated = wallTotal > walls.length;
      const openMax = branch ? BRANCH_OPEN_MAX : OVERVIEW_OPEN_MAX;
      const shown = all.filter((b) => !branch || b.id === branch).slice(0, BRANCHES_MAX);
      if (!branch && all.length > shown.length) truncated = true;
      const branches = shown.map((b) => {
        const open = Array.isArray(b.open) ? b.open : [];
        const rejected = Array.isArray(b.rejected) ? b.rejected : [];
        const v: Record<string, unknown> = { id: b.id, label: b.label, open: open.slice(0, openMax), openTotal: open.length };
        if (branch) v.rejected = rejected.slice(0, BRANCH_REJECTED_MAX);
        v.rejectedTotal = rejected.length;
        v.brickWallTotal = wallsByGroup.get(b.id) ?? 0;
        if (open.length > openMax || (branch ? rejected.length > BRANCH_REJECTED_MAX : rejected.length > 0)) truncated = true;
        return v;
      });
      const out: Record<string, unknown> = { branches, brickWalls: walls, brickWallTotal: wallTotal, truncated };
      if (truncated) {
        out.note = branch
          ? `This branch has more than fits in one answer; ${walls.length} of ${wallTotal} brick walls are shown.`
          : `This is the overview: ${walls.length} of ${wallTotal} brick walls, the first open questions of each branch, and no rejected claims. Pass \`branch\` for one branch in full.`;
      }
      return out;
    },
  },

  {
    name: 'birthplaces',
    title: 'Count birthplaces',
    readOnly: true,
    description:
      'Where the family came from: how many people were born in each modern country and region (US state, UK nation, German state and so on), and what those places were called politically at the time (`then`, with the years it covers, for example a colony, kingdom or empire), so modern borders are not read back into the past. ' +
      '`scope: "direct"` (the default) counts only direct ancestors; `"all"` counts everyone. `from` and `to` limit by birth year. `guess` counts the birthplaces that are hedged in the record ("probably…"); `unknown` is how many people in scope have no resolved birthplace.',
    inputSchema: object({
      scope: { type: 'string', enum: ['direct', 'all'], description: 'direct = direct ancestors only (default); all = everyone in the record.' },
      from: { type: 'integer', minimum: 0, maximum: 9999, description: 'Only people born in or after this year.' },
      to: { type: 'integer', minimum: 0, maximum: 9999, description: 'Only people born in or before this year.' },
    }),
    async run(args, ctx) {
      only(args, ['scope', 'from', 'to']);
      const scope = choice(args, 'scope', ['direct', 'all'] as const) ?? 'direct';
      const from = args.from === undefined || args.from === null ? undefined : integer(args, 'from', 0, 0, 9999);
      const to = args.to === undefined || args.to === null ? undefined : integer(args, 'to', 9999, 0, 9999);
      const summary = await ctx.deps.places({ scope, from, to });
      const countries = summary.countries.slice(0, COUNTRIES_MAX);
      const out: Record<string, unknown> = { scope, total: summary.total, unknown: summary.unknown, countries, truncated: summary.countries.length > countries.length };
      if (from !== undefined) out.from = from;
      if (to !== undefined) out.to = to;
      return out;
    },
  },

  {
    name: 'get_research_scope',
    title: 'Check whether research on a person is open',
    readOnly: true,
    description:
      'Whether suggestions about a person are accepted. Call this BEFORE researching someone. The family\'s rule: research is always open on the direct ancestral lines (a direct ancestor of the children at the root of the tree, the husband or wife of one, or a deceased brother or sister of one), and otherwise only in a branch that one of its own members has opened: they register on the site, link themselves to their entry in the tree, an administrator confirms that link, and they switch on research consent. ' +
      'Returns `open` (true or false), `reason` ("direct-line", "consented" or "closed"), `explanation`, and for a consented branch `openedBy` (the person whose consent opened it). If it is closed, do not research that person or their branch: tell the family member that a relative in that branch has to open it. Nobody, including administrators, can bypass this.',
    inputSchema: object({ personId: PERSON_ID('The person you want to research or suggest a change about.') }, ['personId']),
    async run(args, ctx) {
      only(args, ['personId']);
      const snap = await ctx.deps.tree.get();
      const id = personId(snap, args, 'personId', true);
      const scope = await ctx.deps.research.scope(id);
      if (!scope) throw new ToolError('No person with that id. Use search_people to find ids.');
      const out: Record<string, unknown> = { person: ref(ctx, snap, id), open: scope.open, reason: scope.reason, explanation: SCOPE_EXPLANATION[scope.reason] };
      if (scope.via) out.openedBy = ref(ctx, snap, scope.via.personId);
      return out;
    },
  },

  {
    name: 'list_open_branches',
    title: 'List where research is welcome',
    readOnly: true,
    description:
      'Where suggestions are accepted right now. The direct ancestral lines are always open (`directLine: true`). `branches` lists the family members who have switched on research consent (and whose link to their entry in the tree an administrator has confirmed): for each, suggestions are accepted about that person, their ancestors, their descendants, and the husbands and wives of any of those. Everything else is closed until someone in that branch opens it. Use get_research_scope to check one particular person.',
    inputSchema: object({}),
    async run(args, ctx) {
      only(args, []);
      const snap = await ctx.deps.tree.get();
      const open = await ctx.deps.research.open();
      const branches = open.branches.slice(0, OPEN_BRANCHES_MAX).map((b) => ({ ...ref(ctx, snap, b.personId), since: b.since }));
      return {
        directLine: true,
        directLineRule: 'Always open: direct ancestors of the children at the root of the tree (including ancestors that are only leads), the husband or wife of a direct ancestor, and a direct ancestor\'s deceased brothers and sisters.',
        branches,
        branchRule: 'Each person listed has opened their branch: themselves, their ancestors, their descendants, and the husbands and wives of any of those.',
        truncated: open.branches.length > branches.length,
      };
    },
  },

  {
    name: 'suggest_change',
    title: 'Suggest a change to the record',
    readOnly: false,
    description:
      'Send a suggestion to the family site in the name of the signed-in family member: a correction, an addition, a new person, a photograph, a story or a general note. THIS DOES NOT CHANGE THE RECORD. The suggestion waits in a queue, and nothing is added until an administrator of the site has reviewed and approved it. Tell the family member that when you submit. ' +
      'The rules, which the server enforces:\n' +
      '1. Sources are required. `sources` must hold at least one source with a `title` and either a `url` or a `citation` (a full reference to a book, certificate or archive record). Add the `quote` that supports the claim when you have it. Details must come with sources: a suggestion without one is refused.\n' +
      '2. Research scope. `personId` is the anchor: the person the suggestion is about, or for kind "new-person" the existing person the new one attaches to. The anchor must be on a direct ancestral line or in a branch a family member has opened. Call get_research_scope for the anchor FIRST; if it is closed the suggestion is refused, and you should not research that branch.\n' +
      '3. Only the kinds "story" and "other" may be sent without `personId`, and then `proposed` must be left out.\n' +
      '4. A suggestion that adds a parent must say what kind: `proposed.relation` is "parent" (biological or legally recorded), "step-parent" or "adoptive-parent".\n' +
      'For living people and children, use published obituaries, public records and what the family supplies. Never submit street addresses, phone numbers, or material from people-search or social-media sites.\n' +
      'Write `summary` as one sentence saying what should change, and `details` as the reasoning: what each source says and how it supports the change. Mark uncertainty honestly; a lead is welcome as a lead. Returns the suggestion id with status "pending".',
    inputSchema: object(
      {
        personId: PERSON_ID('The anchor person: who the suggestion is about, or for "new-person" the existing person the new one attaches to. Required except for kinds "story" and "other".'),
        kind: { type: 'string', enum: [...SUGGESTION_KINDS], description: 'correction = fix something recorded; addition = add facts to an existing person; new-person = someone not yet in the record; photo; story; other.' },
        summary: { type: 'string', minLength: 3, maxLength: 300, description: 'One sentence: what should change.' },
        details: { type: 'string', maxLength: 10000, description: 'The reasoning: what each source says and how it supports the change, and how sure you are.' },
        proposed: {
          type: 'object',
          description:
            'Optional structured fields for the administrator, free-form, for example {"born": {"d": "3 May 1850", "p": "Town, County, State"}} or for a new person {"name": "...", "relation": "parent", "born": {...}}. Needs `personId`. When it adds a parent, include "relation": "parent" | "step-parent" | "adoptive-parent".',
        },
        sources: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: 'The evidence. At least one source must have a title and a url or a citation.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', maxLength: 300, description: 'What the source is, for example "1850 US census, Tarrow County, household 212".' },
              url: { type: 'string', maxLength: 2000, description: 'An http(s) link to the source.' },
              citation: { type: 'string', maxLength: 2000, description: 'A full reference when there is no link (book and page, certificate number, archive and call number).' },
              quote: { type: 'string', maxLength: 3000, description: 'The words in the source that support the claim.' },
            },
            required: ['title'],
            additionalProperties: false,
          },
        },
      },
      ['kind', 'summary', 'details', 'sources'],
    ),
    async run(args, ctx) {
      only(args, ['personId', 'kind', 'summary', 'details', 'proposed', 'sources']);
      const body: Record<string, unknown> = {
        personId: args.personId,
        kind: args.kind,
        summary: args.summary,
        details: args.details,
        sources: args.sources,
      };
      if (args.proposed !== undefined && args.proposed !== null) body.proposed = args.proposed;
      try {
        const made = await ctx.deps.suggestions.create(ctx.user, body, { via: 'mcp' });
        return {
          id: made.id,
          status: made.status,
          kind: made.kind,
          person: made.personId ? { id: made.personId, name: made.personName, url: profileUrl(ctx.deps, made.personId) } : null,
          message:
            'The suggestion is saved and is waiting for review. Nothing has been added to the family record: an administrator of the site must approve it first. The family member can follow it under "My suggestions" on the site, or with list_my_suggestions.',
        };
      } catch (e) {
        if (!(e instanceof SuggestionError)) throw e;
        if (e.code === 'branch_closed') {
          throw new ToolError(
            `Refused (branch_closed): ${e.message} Nothing was submitted. Do not research this branch further and do not send this again. Tell the family member that research here has to be opened by someone in that branch; nobody, including administrators, can bypass this. list_open_branches shows where research is welcome.`,
          );
        }
        throw new ToolError(`Refused (${e.code}): ${e.message} Nothing was submitted.`);
      }
    },
  },

  {
    name: 'propose_story',
    title: 'Propose a chapter',
    readOnly: false,
    description:
      'Send a draft chapter of the family history to the family site in the name of the signed-in family member. THIS DOES NOT PUBLISH ANYTHING. The draft waits as a suggestion of kind "story"; an administrator reads it, may edit it, and publishes it or declines it. Say so to the user in plain words.\n' +
      'A chapter is a title and a `body` of typed blocks:\n' +
      BLOCK_FORMAT_HELP +
      '\n' +
      'The rules, which the server enforces or an administrator will check:\n' +
      '1. Sources are required for factual claims. `sources` must hold at least one source with a `title` and either a `url` or a `citation`; list there every source the chapter rests on that the record does not have yet. In the blocks, put the record\'s source numbers in `src` on each paragraph or dated line that states a fact, and give every quote its `source`. A statement you cannot source belongs in the text as a family story or a possibility, said as such.\n' +
      '2. Person ids, picture ids and place-to-visit ids must exist in the record (search_people, get_person, list_places_to_see). A person named in the text is linked as [[person-id|Name]].\n' +
      '3. Places are towns or villages, never street addresses. For living people and children write only what the family has supplied or what is published.\n' +
      '4. To propose new text for a chapter that exists, give its `slug` (get_story lists them); without `slug` the draft is a new chapter.\n' +
      'Write `summary` as one sentence saying what the chapter is about. Returns the suggestion id and its status ("pending").',
    inputSchema: object(
      {
        title: { type: 'string', minLength: 3, maxLength: 160, description: 'The chapter\'s title.' },
        slug: { type: 'string', maxLength: 60, description: 'Only to replace the text of an existing chapter: its slug.' },
        kicker: { type: 'string', maxLength: 80, description: 'A short line above the title, for example the branch name.' },
        dek: { type: 'string', maxLength: 300, description: 'One sentence under the title.' },
        branch: { type: 'string', maxLength: 80, description: 'The branch id the chapter belongs to, from list_branches.' },
        side: { type: 'string', enum: ['p', 'm'], description: 'p = the father\'s side, m = the mother\'s side.' },
        hero: { type: 'string', maxLength: 80, description: 'The id of a picture in the record to show at the head of the chapter.' },
        people: { type: 'array', maxItems: 60, items: { type: 'string' }, description: 'The ids of the people the chapter is about, most important first.' },
        body: { type: 'array', minItems: 1, maxItems: STORY_MAX_BLOCKS, items: { type: 'object' }, description: 'The blocks, in reading order (see the format above).' },
        summary: { type: 'string', minLength: 3, maxLength: 300, description: 'One sentence: what the chapter is about.' },
        details: { type: 'string', maxLength: 10000, description: 'Notes for the administrator: what is well sourced, what is family story, what you are unsure of.' },
        sources: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: 'The evidence. At least one source must have a title and a url or a citation.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', maxLength: 300 },
              url: { type: 'string', maxLength: 2000 },
              citation: { type: 'string', maxLength: 2000 },
              quote: { type: 'string', maxLength: 3000 },
            },
            required: ['title'],
            additionalProperties: false,
          },
        },
      },
      ['title', 'body', 'summary', 'sources'],
    ),
    async run(args, ctx) {
      only(args, ['title', 'slug', 'kicker', 'dek', 'branch', 'side', 'hero', 'people', 'body', 'summary', 'details', 'sources']);
      const story: Record<string, unknown> = { title: args.title, body: args.body };
      for (const k of ['slug', 'kicker', 'dek', 'branch', 'side', 'hero', 'people']) if (args[k] !== undefined && args[k] !== null && args[k] !== '') story[k] = args[k];
      try {
        const made = await ctx.deps.suggestions.create(ctx.user, { kind: 'story', summary: args.summary, details: args.details ?? '', sources: args.sources, story }, { via: 'mcp' });
        const draft = (made.proposed?.story ?? {}) as { body?: unknown[]; slug?: string };
        return {
          id: made.id,
          status: made.status,
          kind: made.kind,
          blocks: Array.isArray(draft.body) ? draft.body.length : 0,
          replaces: draft.slug ?? null,
          message:
            'The draft is saved and is waiting for review. Nothing has been published: an administrator of the site must read it and publish it first. The family member can follow it under "My suggestions" on the site.',
        };
      } catch (e) {
        if (!(e instanceof SuggestionError)) throw e;
        throw new ToolError(`Refused (${e.code}): ${e.message} Nothing was submitted.`);
      }
    },
  },

  {
    name: 'list_journeys',
    title: 'Journeys: who travelled from where to where',
    readOnly: true,
    description:
      'The journeys on record: emigrations, moves within a country, voyages and military movements, each with where it started and ended, when, by what means (and the ship\'s name when known), and who travelled. ' +
      'Filter by `personId`, `kind`, a range of years, or the modern country (ISO two letters) a journey started in or ended in. A journey nobody has dated is listed unless a range of years is asked for. Use get_journey for the stops, the documents and the pictures of one journey.',
    inputSchema: object({
      personId: PERSON_ID('Only the journeys this person made.'),
      kind: { type: 'string', enum: [...JOURNEY_KINDS], description: 'Only journeys of this kind.' },
      yearFrom: { type: 'integer', minimum: 100, maximum: 2100, description: 'Only journeys under way in or after this year.' },
      yearTo: { type: 'integer', minimum: 100, maximum: 2100, description: 'Only journeys under way in or before this year.' },
      fromCountry: { type: 'string', maxLength: 2, description: 'Modern country it started in, for example "DE".' },
      toCountry: { type: 'string', maxLength: 2, description: 'Modern country it ended in, for example "US".' },
    }),
    async run(args, ctx) {
      only(args, ['personId', 'kind', 'yearFrom', 'yearTo', 'fromCountry', 'toCountry']);
      const snap = await ctx.deps.tree.get();
      const f: JourneyFilter = {};
      if (typeof args.personId === 'string' && args.personId) {
        if (!snap.index.pos.has(args.personId)) throw new ToolError('No person with that id. Use search_people to find the id.');
        f.person = args.personId;
      }
      if (typeof args.kind === 'string' && (JOURNEY_KINDS as readonly string[]).includes(args.kind)) f.kind = args.kind;
      if (typeof args.yearFrom === 'number') f.yearFrom = args.yearFrom;
      if (typeof args.yearTo === 'number') f.yearTo = args.yearTo;
      if (typeof args.fromCountry === 'string' && args.fromCountry) f.fromCountry = args.fromCountry.toUpperCase();
      if (typeof args.toCountry === 'string' && args.toCountry) f.toCountry = args.toCountry.toUpperCase();
      const found = listJourneys(snap, f);
      return {
        total: found.length,
        truncated: found.length > 100,
        journeys: found.slice(0, 100).map((j) => ({
          id: j.id,
          title: j.title,
          kind: j.kind,
          from: j.from?.name ?? '',
          to: j.to?.name ?? '',
          via: j.via.map((p) => p.name),
          depart: j.depart.date,
          arrive: j.arrive.date,
          means: j.means,
          ...(j.vessel ? { vessel: j.vessel } : {}),
          grade: j.grade,
          people: refs(ctx, snap, j.people),
          travellers: j.people.length,
        })),
      };
    },
  },

  {
    name: 'get_journey',
    title: 'One journey in full',
    readOnly: true,
    description: 'One journey from list_journeys: the travellers with their role and age as the documents give them, the stops in order, the route, the summary and the evidence, the numbered sources it rests on, and the places to visit and chapters connected with it.',
    inputSchema: object({ id: { type: 'string', maxLength: 80, description: 'The journey id, from list_journeys.' } }, ['id']),
    async run(args, ctx) {
      only(args, ['id']);
      const snap = await ctx.deps.tree.get();
      const j = typeof args.id === 'string' && isId(args.id) ? journeyDetail(snap, args.id) : null;
      if (!j) throw new ToolError('No journey with that id. Call list_journeys to see the journeys.');
      const out: Record<string, unknown> = { id: j.id, title: j.title, kind: j.kind, from: j.from?.name ?? '', to: j.to?.name ?? '', depart: j.depart.date, arrive: j.arrive.date, means: j.means, grade: j.grade };
      for (const k of ['vessel', 'route', 'summary', 'evidence'] as const) if (j[k]) out[k] = j[k];
      if (j.event) out.partOf = { id: j.event.id, title: j.event.title, years: `${j.event.from}–${j.event.to}` };
      out.stops = j.stops.map((s) => ({ place: s.place.name, ...(s.date ? { date: s.date } : {}), ...(s.note ? { note: s.note } : {}) }));
      out.people = j.people.map((p) => ({ ...ref(ctx, snap, p.person.id), role: p.role, ...(p.age ? { age: p.age } : {}), ...(p.note ? { note: p.note } : {}) }));
      out.sources = j.sources.map((s) => ({ ...sourceView(s), files: s.files.length }));
      if (j.pictures.length) out.pictures = j.pictures.map((m) => plain(m.caption ?? ''));
      if (j.visits.length) out.placesToVisit = j.visits.map((v) => ({ id: v.id, title: v.title, where: [v.institution, v.town, v.region, v.country].filter(Boolean).join(', ') }));
      if (j.chapters.length) out.stories = j.chapters.map((c) => ({ slug: c.slug, title: c.title }));
      return out;
    },
  },

  {
    name: 'propose_journey',
    title: 'Propose a journey',
    readOnly: false,
    description:
      'Send a journey (an emigration, a move, a voyage, a military movement) to the family site in the name of the signed-in family member. THIS DOES NOT CHANGE THE RECORD. It waits as a suggestion of kind "journey"; an administrator checks it, may edit it, and adds it or declines it. Say so to the user in plain words.\n' +
      JOURNEY_FORMAT_HELP +
      '\n' +
      'The rules, which the server enforces:\n' +
      '1. Sources are required. `sources` must hold at least one source with a `title` and either a `url` or a `citation` (the passenger list, the manifest, the land-entry record, the census pair that brackets a move). Put source numbers the record already has in `journey.src`.\n' +
      '2. Everyone in `journey.people` must be a person in the record and in research scope: on a direct ancestral line or in a branch a family member has opened. Call get_research_scope first when unsure. If the server answers branch_closed, stop and tell the user why.\n' +
      '3. Places are towns or villages, never street addresses. Dates are given as the documents give them; leave out what is not known.\n' +
      'Returns the suggestion id and its status ("pending").',
    inputSchema: object(
      {
        journey: { type: 'object', description: 'The journey (see the format above).' },
        summary: { type: 'string', minLength: 3, maxLength: 300, description: 'One sentence: who went from where to where, and when.' },
        details: { type: 'string', maxLength: 10000, description: 'The reasoning: what each source says and how sure the identification of the travellers is.' },
        sources: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: 'The evidence. At least one source must have a title and a url or a citation.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', maxLength: 300 },
              url: { type: 'string', maxLength: 2000 },
              citation: { type: 'string', maxLength: 2000 },
              quote: { type: 'string', maxLength: 3000 },
            },
            required: ['title'],
            additionalProperties: false,
          },
        },
      },
      ['journey', 'summary', 'sources'],
    ),
    async run(args, ctx) {
      only(args, ['journey', 'summary', 'details', 'sources']);
      try {
        const made = await ctx.deps.suggestions.create(ctx.user, { kind: 'journey', summary: args.summary, details: args.details ?? '', sources: args.sources, journey: args.journey ?? {} }, { via: 'mcp' });
        const j = (made.proposed?.journey ?? {}) as { title?: string; people?: unknown[] };
        return {
          id: made.id,
          status: made.status,
          kind: made.kind,
          journey: j.title ?? '',
          travellers: Array.isArray(j.people) ? j.people.length : 0,
          message: 'The journey is saved and is waiting for review. Nothing has been added to the family record: an administrator of the site must approve it first. The family member can follow it under "My suggestions" on the site.',
        };
      } catch (e) {
        if (!(e instanceof SuggestionError)) throw e;
        if (e.code === 'branch_closed') throw new ToolError(`Refused (branch_closed): ${e.message} Nothing was submitted. Do not research this branch further and do not send this again.`);
        throw new ToolError(`Refused (${e.code}): ${e.message} Nothing was submitted.`);
      }
    },
  },

  {
    name: 'propose_fact',
    title: 'Propose a structured record about a person',
    readOnly: false,
    description:
      'Send one structured record about a person to the family site in the name of the signed-in family member: work, a life milestone, military service, a battle, a name, a record of someone a family enslaved, a rival value for a fact, or a tie to another person. THIS DOES NOT CHANGE THE RECORD. It waits as a suggestion of kind "fact"; an administrator checks it and adds it or declines it.\n' +
      '`fact` is an object with a `type` and that type\'s fields. Dates are given as the documents give them ("about 1850", "1736/7", "between 1849 and 1855"); places are towns, never street addresses; `src` and `source` are source numbers the record already has.\n' +
      '- occupation: person, title, sector, organization (a name), place, from, to, note, grade, src.\n' +
      `- milestone: person, kind (${MILESTONE_KINDS.join(' | ')}), title, date, end, place, organization, outcome, detail (for an election: {"office","party","opponent","votes"}), text, grade, src.\n` +
      `- service: person, conflict (a conflict id), side (a side id), organization (the unit), unit, rank, from, to, ended_as (${ENDED_AS.join(' | ')}), ended (in the record's words), sequence, grade. A man who changed sides is two service records in order, each with its own side.\n` +
      `- service-battle: service (a service record id), battle (a battle id), presence (${PRESENCE.join(' | ')}), outcome (${OUTCOMES.join(' | ')}), note, grade.\n` +
      `- name: person, kind (${NAME_KINDS.join(' | ')}), given, surname, full, from_year, source.\n` +
      `- enslaved: name (as the record writes it) and/or description, sex, age, est_birth_year, held_by (a person id), record (which document), date, place, valuation, disposition (${DISPOSITIONS.join(' | ')}), disposition_text (the record's own words), received_by (a person id) or received_by_name, note, source. Write what the record says, in its words; do not infer.\n` +
      `- alternate: subject (a person id), field (birth_date, birth_place, death_date, parents, name, …), value (the rival value), preferred (what the record holds), note, source.\n` +
      `- association: person, other (a person id) or other_name, kind (${ASSOCIATION_KINDS.join(' | ')}: what the other was to the person), date, note, source.\n` +
      'The rules, which the server enforces: `sources` must hold at least one source with a `title` and a `url` or a `citation`; every person the record names must be in the record and in research scope (branch_closed otherwise: stop and tell the user). Returns the suggestion id and its status ("pending").',
    inputSchema: object(
      {
        fact: { type: 'object', description: `The record: {"type": ${PROPOSABLE_FACTS.join(' | ')}, …that type's fields}.` },
        summary: { type: 'string', minLength: 3, maxLength: 300, description: 'One sentence: what the record says about whom.' },
        details: { type: 'string', maxLength: 10000, description: 'The reasoning: what each source says and how sure the identification is.' },
        sources: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: 'The evidence. At least one source must have a title and a url or a citation.',
          items: {
            type: 'object',
            properties: { title: { type: 'string', maxLength: 300 }, url: { type: 'string', maxLength: 2000 }, citation: { type: 'string', maxLength: 2000 }, quote: { type: 'string', maxLength: 3000 } },
            required: ['title'],
            additionalProperties: false,
          },
        },
      },
      ['fact', 'summary', 'sources'],
    ),
    async run(args, ctx) {
      only(args, ['fact', 'summary', 'details', 'sources']);
      try {
        const made = await ctx.deps.suggestions.create(ctx.user, { kind: 'fact', summary: args.summary, details: args.details ?? '', sources: args.sources, fact: args.fact ?? {} }, { via: 'mcp' });
        return {
          id: made.id,
          status: made.status,
          kind: made.kind,
          type: (made.proposed?.fact as { type?: string } | undefined)?.type ?? '',
          message: 'The record is saved and is waiting for review. Nothing has been added to the family record: an administrator of the site must approve it first.',
        };
      } catch (e) {
        if (!(e instanceof SuggestionError)) throw e;
        if (e.code === 'branch_closed') throw new ToolError(`Refused (branch_closed): ${e.message} Nothing was submitted. Do not research this branch further and do not send this again.`);
        throw new ToolError(`Refused (${e.code}): ${e.message} Nothing was submitted.`);
      }
    },
  },

  {
    name: 'list_my_suggestions',
    title: 'List my suggestions',
    readOnly: true,
    description:
      `The suggestions this family member has sent (through the site or through an assistant), newest first, with their status: "pending" (waiting for an administrator), "approved" or "rejected", and the administrator's note when there is one. At most ${MY_SUGGESTIONS_MAX} are returned; \`truncated: true\` means there are older ones. Check here before sending a suggestion again.`,
    inputSchema: object({}),
    async run(args, ctx) {
      only(args, []);
      const all = await ctx.deps.suggestions.listMine(ctx.user);
      const shown = all.slice(0, MY_SUGGESTIONS_MAX);
      return {
        total: all.length,
        returned: shown.length,
        truncated: all.length > shown.length,
        suggestions: shown.map((s) => {
          const v: Record<string, unknown> = { id: s.id, status: s.status, kind: s.kind, summary: s.summary, created: s.created, via: s.via };
          if (s.personId) v.person = { id: s.personId, name: s.personName, url: profileUrl(ctx.deps, s.personId) };
          if (s.decidedAt) v.decidedAt = s.decidedAt;
          if (s.note) v.note = s.note;
          v.sources = s.sources.length;
          if (s.actionId) v.reportOnAction = { id: s.actionId, title: s.actionTitle };
          if (s.wallId) v.recheckOfWall = { id: s.wallId, outcome: s.recheck?.outcome };
          if (s.attachments?.length) v.attachments = s.attachments.length;
          return v;
        }),
      };
    },
  },

  {
    name: 'list_service',
    title: 'List military service',
    readOnly: true,
    description:
      'Who in the family served, war by war (the "In uniform" page of the site). Each entry has the war, the side where the family stood on more than one (the Civil War: Union, Confederate, or both in turn), the person (id, name, url; or, for a relative without a profile, the name and the profile it is shown on), unit, rank, dates, engagements, fate, the record files still unread (`files`: good next steps), the sources (`src`, source numbers) and `grade`: how sure it is that the man in the military record is the man in this family ("confirmed", "probable" or "lead"). Never present a "lead" or a "probable" identification as proven. ' +
      `Without arguments you get the wars with their counts and the first ${SERVICE_DEFAULT} entries; filter with \`war\` (a war id from the \`wars\` list), \`person\` (a person id) or \`grade\`. \`truncated: true\` means there are more (use \`offset\`). \`checked\` is the number of men of military age who were looked for and not found in any service record.`,
    inputSchema: object({
      war: { type: 'string', maxLength: 40, description: 'A war id from the `wars` list, for example "civil-war" or "world-war-2".' },
      person: PERSON_ID('Only the entries shown on this person\'s profile.'),
      grade: { type: 'string', enum: ['confirmed', 'probable', 'lead'], description: 'Only entries with this identification grade.' },
      limit: { type: 'integer', minimum: 1, maximum: SERVICE_MAX, description: `How many entries to return. Default ${SERVICE_DEFAULT}, at most ${SERVICE_MAX}.` },
      offset: { type: 'integer', minimum: 0, description: 'Skip this many entries. Default 0.' },
    }),
    async run(args, ctx) {
      only(args, ['war', 'person', 'grade', 'limit', 'offset']);
      const snap = await ctx.deps.tree.get();
      if (!snap.service) throw new ToolError('The service records have not been published to the site yet.');
      const war = text(args, 'war', 40);
      if (war && !snap.service.wars.some((w) => w.id === war)) throw new ToolError(`No war with that id. The wars on record are: ${snap.service.wars.map((w) => w.id).join(', ')}.`);
      const person = personId(snap, args, 'person', false);
      const grade = choice(args, 'grade', ['confirmed', 'probable', 'lead'] as const);
      const limit = integer(args, 'limit', SERVICE_DEFAULT, 1, SERVICE_MAX);
      const offset = integer(args, 'offset', 0, 0, 100_000);
      const all = snap.service.entries.filter((e) => (!war || e.war === war || (e.also ?? []).includes(war)) && (!person || e.person === person || (!e.person && e.via === person)) && (!grade || e.grade === grade));
      const shown = all.slice(offset, offset + limit);
      return {
        wars: snap.service.wars.map((w) => ({ id: w.id, label: w.label, from: w.from, to: w.to, entries: w.count, ...(w.sides ? { sides: w.sides.map((x) => ({ side: x.label, entries: x.count })) } : {}) })),
        people: snap.service.people,
        checked: snap.service.checked,
        total: all.length,
        returned: shown.length,
        offset,
        truncated: offset + shown.length < all.length,
        entries: shown.map((e) => {
          const v: Record<string, unknown> = { war: e.label ?? e.war, warId: e.war, grade: e.grade };
          if (e.detail) v.detail = e.detail;
          if (e.side) v.side = e.side;
          if (e.person) v.person = { ...ref(ctx, snap, e.person), ...(e.years ? { years: e.years } : {}), ...(e.rel ? { rel: e.rel } : {}) };
          else v.person = { name: e.name, ...(e.years ? { years: e.years } : {}), ...(e.rel ? { rel: e.rel } : {}), noProfile: true, shownOn: e.via ? ref(ctx, snap, e.via) : undefined };
          if (e.unproven) v.personIsOnlyALead = true;
          for (const k of ['branch', 'unit', 'rank', 'from', 'to', 'fate', 'ties'] as const) if (e[k]) v[k] = e[k];
          if (e.engagements?.length) v.engagements = e.engagements;
          if (e.files?.length) v.files = e.files;
          if (e.src.length) v.src = e.src;
          return v;
        }),
      };
    },
  },

  {
    name: 'list_places_to_see',
    title: 'List places to see',
    readOnly: true,
    description:
      'Museums, monuments, battlefields, buildings and graves where this family\'s history can be seen in person (the "Places to see" page). Each place has a title, the institution, town, region and country, its `kind` (museum object, manuscript, monument, flag, battlefield, cemetery, building, marker), what it is (`what`), the catalogue or grave reference, a visiting note, a link, the people it concerns, and `relevance`: "names" (it names an ancestor), "unit" (their unit or community) or "context" (it only sets the scene: say so). `nearHome: true` marks places within a day\'s drive of the family\'s home (the regions flagged `nearHome` in `regions`). ' +
      `Filter with \`region\` (a region id from \`regions\`, such as "US-PA"), \`kind\`, \`relevance\`, \`nearHome\` or \`person\`. With \`region\` you also get the family graves recorded there (\`graves\`: burial ground and who lies in it). At most ${VISIT_MAX} places per call; \`truncated: true\` means more (use \`offset\`).`,
    inputSchema: object({
      region: { type: 'string', maxLength: 40, description: 'A region id from the `regions` list, for example "US-WA" or "BM".' },
      kind: { type: 'string', enum: ['museum object', 'manuscript', 'monument', 'flag', 'battlefield', 'cemetery', 'building', 'marker'], description: 'Only places of this kind.' },
      relevance: { type: 'string', enum: ['names', 'unit', 'context'], description: 'names = names an ancestor; unit = their unit or community; context = context only.' },
      nearHome: { type: 'boolean', description: 'Only places in the regions the record marks as within a day\'s drive of the family\'s home.' },
      person: PERSON_ID('Only places that concern this person.'),
      limit: { type: 'integer', minimum: 1, maximum: VISIT_MAX, description: `How many places to return. Default ${VISIT_DEFAULT}, at most ${VISIT_MAX}.` },
      offset: { type: 'integer', minimum: 0, description: 'Skip this many places. Default 0.' },
    }),
    async run(args, ctx) {
      only(args, ['region', 'kind', 'relevance', 'nearHome', 'person', 'limit', 'offset']);
      const snap = await ctx.deps.tree.get();
      const visit = snap.visit;
      if (!visit) throw new ToolError('The places to see have not been published to the site yet.');
      const region = text(args, 'region', 40);
      if (region && !visit.regions.some((r) => r.id === region)) throw new ToolError(`No region with that id. The regions are: ${visit.regions.map((r) => r.id).join(', ')}.`);
      const kind = choice(args, 'kind', ['museum object', 'manuscript', 'monument', 'flag', 'battlefield', 'cemetery', 'building', 'marker'] as const);
      const relevance = choice(args, 'relevance', ['names', 'unit', 'context'] as const);
      if (args.nearHome !== undefined && args.nearHome !== null && typeof args.nearHome !== 'boolean') throw new ToolError('"nearHome" must be true or false.');
      const person = personId(snap, args, 'person', false);
      const limit = integer(args, 'limit', VISIT_DEFAULT, 1, VISIT_MAX);
      const offset = integer(args, 'offset', 0, 0, 100_000);
      const all = visit.entries.filter((e) => (!region || e.rg === region) && (!kind || e.kind === kind) && (!relevance || e.relevance === relevance) && (args.nearHome !== true || e.near_home === 1) && (!person || e.people.some((p) => p.id === person)));
      const shown = all.slice(offset, offset + limit);
      const out: Record<string, unknown> = {
        regions: visit.regions.map((r) => ({ id: r.id, label: r.label, country: r.country, places: r.places, graves: r.graves, ...(r.near ? { nearHome: true } : {}) })),
        total: all.length,
        returned: shown.length,
        offset,
        truncated: offset + shown.length < all.length,
        places: shown.map((e) => {
          const v: Record<string, unknown> = { title: e.title, kind: e.kind, relevance: e.relevance, region: e.rg };
          for (const k of ['institution', 'town', 'country', 'what', 'catalogue', 'url'] as const) if (e[k]) v[k] = e[k];
          if (e.region) v.regionName = e.region;
          if (e.visit_note) v.visiting = e.visit_note;
          if (e.near_home) v.nearHome = true;
          if (e.people.length) v.people = e.people.map((p) => ({ id: p.id, name: p.name, url: profileUrl(ctx.deps, p.id) }));
          return v;
        }),
      };
      if (region) {
        const graves = visit.graves.filter((g) => g.rg === region);
        out.graves = graves.slice(0, 60).map((g) => ({ place: g.place, people: g.people.map((p) => ({ id: p.id, name: p.name, url: profileUrl(ctx.deps, p.id) })) }));
        if (graves.length > 60) out.gravesTruncated = true;
      }
      return out;
    },
  },

  {
    name: 'list_actions',
    title: 'List the help-wanted actions',
    readOnly: true,
    description:
      'The "Help wanted" list: the next steps the research needs that only a person, or a signed-in person\'s assistant, can take, ranked by what they would settle (`value`: decisive, high, medium, low) and then by cost. Each action has an id, a title, the question it would settle, the people it concerns (`settles`), cost, time, who can do it (`who`), its `status` ("open", "taken" by someone, "reported" = a report is waiting for an administrator, "done", "set aside") and `assistantCanDoIt`. ' +
      ACTION_KIND_GUIDE +
      ` Filter with \`kind\`, \`value\`, \`status\`, \`branch\` (a branch id from list_branches), \`person\` (a person id) or \`assistantCanDoIt: true\`. By default actions that are done or set aside are left out. At most ${ACTIONS_MAX} per call; \`truncated: true\` means more (use \`offset\`). Use get_action for the exact steps and what to bring back.`,
    inputSchema: object({
      kind: { type: 'string', enum: [...ACTION_KINDS], description: 'Only actions of this kind (see the kinds above).' },
      value: { type: 'string', enum: [...ACTION_VALUES], description: 'Only actions of this value: decisive (would settle an open question outright), high, medium or low.' },
      status: { type: 'string', enum: [...ACTION_STATUSES], description: 'Only actions in this state. Without it, everything except "done" and "set aside".' },
      branch: { type: 'string', maxLength: 80, description: 'A branch id from list_branches.' },
      person: PERSON_ID('Only actions that would settle something about this person.'),
      assistantCanDoIt: { type: 'boolean', description: 'true: only the kinds an assistant can carry out itself (free-online-retry, sign-in-and-read).' },
      limit: { type: 'integer', minimum: 1, maximum: ACTIONS_MAX, description: `How many to return. Default ${ACTIONS_DEFAULT}, at most ${ACTIONS_MAX}.` },
      offset: { type: 'integer', minimum: 0, description: 'Skip this many. Default 0.' },
    }),
    async run(args, ctx) {
      only(args, ['kind', 'value', 'status', 'branch', 'person', 'assistantCanDoIt', 'limit', 'offset']);
      const snap = await ctx.deps.tree.get();
      const kind = choice(args, 'kind', ACTION_KINDS);
      const value = choice(args, 'value', ACTION_VALUES);
      const status = choice(args, 'status', ACTION_STATUSES);
      const branch = text(args, 'branch', 80);
      const person = personId(snap, args, 'person', false);
      if (args.assistantCanDoIt !== undefined && args.assistantCanDoIt !== null && typeof args.assistantCanDoIt !== 'boolean') throw new ToolError('"assistantCanDoIt" must be true or false.');
      const limit = integer(args, 'limit', ACTIONS_DEFAULT, 1, ACTIONS_MAX);
      const offset = integer(args, 'offset', 0, 0, 100_000);
      const listed = await ctx.deps.actions.list(ctx.user);
      const all = listed.actions.filter(
        (a) =>
          (!kind || a.kind === kind) &&
          (!value || a.value === value) &&
          (status ? a.state.status === status : a.state.status !== 'done' && a.state.status !== 'set aside') &&
          (!branch || a.whole === 1 || (a.branches ?? []).includes(branch)) &&
          (!person || a.settles.some((p) => p.id === person)) &&
          (args.assistantCanDoIt !== true || AGENT_KINDS.includes(a.kind)),
      );
      const shown = all.slice(offset, offset + limit);
      const out: Record<string, unknown> = { updated: listed.updated, total: all.length, returned: shown.length, offset, truncated: offset + shown.length < all.length, actions: shown.map((a) => actionBrief(ctx, a)) };
      if (out.truncated) out.note = `Showing ${shown.length} of ${all.length}. Ask again with offset ${offset + shown.length} for more, or add a filter.`;
      return out;
    },
  },

  {
    name: 'get_action',
    title: 'Get one help-wanted action',
    readOnly: true,
    description:
      'One action in full: the question it would settle and what follows if it comes back as hoped (`unlocks`), why it matters (`valueWhy`), the exact numbered `steps`, what to record or scan (`bringBack`: a report answers these in order), where (`where`: institution, link, address, phone), cost and time, who can do it, the resource it uses (a subscription, archive or test, with its cost as checked on `costChecked` and the free ways in), when and how the instructions were checked, its state (status, who has taken it), the notes people have left and the reports made so far. ' +
      '`scope` says, for each person it concerns, whether research on them is open: a report is a suggestion anchored on one of them, so if that person\'s branch is closed the report will be refused. ' +
      ACTION_KIND_GUIDE,
    inputSchema: object({ id: { type: 'string', maxLength: 80, description: 'An action id from list_actions; they begin "act-".' } }, ['id']),
    async run(args, ctx) {
      only(args, ['id']);
      const id = text(args, 'id', 80);
      const detail = id ? await ctx.deps.actions.get(ctx.user, id) : null;
      if (!detail) throw new ToolError('No action with that id. Use list_actions to find ids.');
      const a = detail.action;
      const out = actionBrief(ctx, a);
      if (a.unlocks) out.unlocks = a.unlocks;
      if (a.value_why) out.valueWhy = a.value_why;
      out.steps = a.steps ?? [];
      out.bringBack = a.bring_back ?? [];
      if (a.where) out.where = a.where;
      if (a.branches?.length) out.branches = a.branches;
      if (detail.resource) {
        const r = detail.resource;
        out.resource = { name: r.name, kind: r.kind, cost: r.cost, costChecked: r.cost_checked, url: r.url, what: r.what, freeWays: r.free_ways ?? [], howToStart: r.how_to_start ?? [], ...(r.notes ? { notes: r.notes } : {}) };
      }
      if (a.checked) out.checked = a.checked;
      if (a.checked_note) out.checkedNote = a.checked_note;
      if (a.src?.length) out.src = a.src;
      if (a.proposedBy) out.proposedBy = a.proposedBy;
      if (a.state.statusNote) out.statusNote = a.state.statusNote;
      const scopes = await Promise.all(a.settles.slice(0, 12).map((p) => ctx.deps.research.scope(p.id)));
      out.scope = a.settles.slice(0, 12).map((p, i) => ({ id: p.id, name: p.name, open: scopes[i]?.open === true, reason: scopes[i]?.reason ?? 'closed' }));
      out.notes = detail.notes.slice(-ACTION_NOTES_MAX).map((n) => ({ by: n.mine ? 'you (this family member)' : n.by, created: n.created, text: n.text }));
      if (detail.notes.length > ACTION_NOTES_MAX) out.notesTruncated = true;
      out.reports = detail.reports.map((r) => ({ id: r.id, status: r.status, by: r.mine ? 'you (this family member)' : r.by, created: r.created, answers: r.answers ?? [], ...(r.note ? { note: r.note } : {}), attachments: (r.attachments ?? []).length }));
      return out;
    },
  },

  {
    name: 'take_action',
    title: 'Take a help-wanted action',
    readOnly: false,
    description:
      'Marks an action as taken by the signed-in family member, so that two people do not order the same certificate. Do this only when the family member has said they will do it, or when it is a kind you can carry out yourself and are about to (`assistantCanDoIt` in list_actions). It changes nothing in the family record. One person holds an action at a time; if someone else has it you are told who. Pass `release: true` to hand it back.',
    inputSchema: object({ id: { type: 'string', maxLength: 80, description: 'An action id from list_actions.' }, release: { type: 'boolean', description: 'true to hand the action back instead of taking it.' } }, ['id']),
    async run(args, ctx) {
      only(args, ['id', 'release']);
      const id = text(args, 'id', 80) ?? '';
      if (args.release !== undefined && args.release !== null && typeof args.release !== 'boolean') throw new ToolError('"release" must be true or false.');
      try {
        const a = args.release === true ? await ctx.deps.actions.release(ctx.user, id) : await ctx.deps.actions.take(ctx.user, id);
        return { ...actionBrief(ctx, a), message: args.release === true ? 'Handed back: the action is open for anyone again.' : 'Taken in the family member\'s name. When it is done, send what was found with report_action; the report waits for an administrator.' };
      } catch (e) {
        if (!(e instanceof SuggestionError)) throw e;
        throw new ToolError(`Refused (${e.code}): ${e.message}`);
      }
    },
  },

  {
    name: 'report_action',
    title: 'Report what was found on an action',
    readOnly: false,
    description:
      'Send what came back from an action, in the name of the signed-in family member. THIS DOES NOT CHANGE THE RECORD: the report is a suggestion that waits in the queue until an administrator of the site has reviewed and approved it. Say that plainly when you submit. ' +
      'The rules, which the server enforces exactly as for suggest_change:\n' +
      '1. Sources are required: `sources` needs at least one source with a `title` and a `url` or a full `citation` (for a certificate that came by post: the office, the certificate number and the date). Quote the words that matter.\n' +
      '2. `answers` answer the action\'s `bringBack` items in order (see get_action); leave an item out by sending an empty string. Record names, dates and places exactly as written in the document, and say what could not be read. `details` is for anything else.\n' +
      '3. Research scope: the report is anchored on `personId`, which must be one of the people the action concerns (default: the first). If that person\'s branch is closed the report is refused; get_action shows `scope`.\n' +
      '4. Report only what was actually done and seen. Do not report an action of a kind you cannot carry out (ordering, visiting, telephoning, a DNA test, asking a relative) unless the family member did it and gave you the result.\n' +
      '`attachments` are upload ids of scans or photographs the family member has already attached on the site (the report form shows each file\'s reference); you cannot upload files through this server. Returns the suggestion id with status "pending".',
    inputSchema: object(
      {
        id: { type: 'string', maxLength: 80, description: 'The action id.' },
        personId: PERSON_ID('Which of the people the action concerns this report is about. Default: the first.'),
        answers: {
          type: 'array',
          maxItems: 20,
          description: 'One answer per `bringBack` item of the action, in the same order. An empty string skips an item.',
          items: { type: 'string', maxLength: 3000 },
        },
        details: { type: 'string', maxLength: 6000, description: 'Anything else: how it was done, what was not found, how sure the reading is.' },
        sources: SOURCES_SCHEMA,
        attachments: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 80 }, description: 'Upload ids of files the family member attached on the site.' },
      },
      ['id', 'sources'],
    ),
    async run(args, ctx) {
      only(args, ['id', 'personId', 'answers', 'details', 'sources', 'attachments']);
      const id = text(args, 'id', 80) ?? '';
      const body: Record<string, unknown> = { answers: args.answers, details: args.details, sources: args.sources };
      if (args.personId !== undefined && args.personId !== null) body.personId = args.personId;
      if (args.attachments !== undefined && args.attachments !== null) body.attachments = args.attachments;
      try {
        const made = await ctx.deps.actions.report(ctx.user, id, body, { via: 'mcp' });
        return {
          id: made.suggestion.id,
          status: made.suggestion.status,
          action: { id: made.action.id, title: made.action.title, url: actionUrl(ctx.deps, made.action.id), status: made.action.state.status },
          person: made.suggestion.personId ? { id: made.suggestion.personId, name: made.suggestion.personName, url: profileUrl(ctx.deps, made.suggestion.personId) } : null,
          attachments: (made.suggestion.attachments ?? []).length,
          message:
            'The report is saved and is waiting for review. Nothing has been added to the family record: an administrator of the site must approve it first. The family member can follow it under "My suggestions" on the site, or with list_my_suggestions.',
        };
      } catch (e) {
        if (!(e instanceof SuggestionError)) throw e;
        return refused(e);
      }
    },
  },

  {
    name: 'list_walls',
    title: 'List where the trail stops',
    readOnly: true,
    description:
      'The ends of line: every person at the top of a line, whose parents are not known, each with a file of what is known, what records exist, exactly what has been searched and with what result, a verdict and a short re-check list (the "Where the trail stops" page). This tool lists them briefly: id, name, url, years, relationship, branch, the place and its modern region, the `verdict`, when the file was last checked (`lastChecked`; `stale: true` means more than six months ago), how many searches are logged and how many of those found nothing, and how many re-check items there are. ' +
      VERDICT_GUIDE +
      ` Filter with \`verdict\`, \`branch\` (a branch id from list_branches), \`openOnly\`, \`stale\` or \`query\` (words in the name or place). \`counts\` describe every wall, whatever the filter. At most ${WALL_LIST_MAX} per call; \`truncated: true\` means more (use \`offset\`). ` +
      'A good use of an assistant: take the walls that are stale, run their re-check items again (get_wall gives them) and report each result with report_recheck. "Still nothing" is a useful and expected answer: it is how the family knows a cold trail was looked at again.',
    inputSchema: object({
      verdict: { type: 'string', enum: [...WALL_VERDICTS], description: 'Only walls with this verdict.' },
      branch: { type: 'string', maxLength: 80, description: 'A branch id from list_branches.' },
      openOnly: { type: 'boolean', description: 'true: only the two "open" verdicts.' },
      stale: { type: 'boolean', description: 'true: only walls not checked for more than six months.' },
      query: { type: 'string', maxLength: QUERY_MAX_CHARS, description: 'Words to match in the person\'s name or the place.' },
      limit: { type: 'integer', minimum: 1, maximum: WALL_LIST_MAX, description: `How many to return. Default ${WALL_LIST_DEFAULT}, at most ${WALL_LIST_MAX}.` },
      offset: { type: 'integer', minimum: 0, description: 'Skip this many. Default 0.' },
    }),
    async run(args, ctx) {
      only(args, ['verdict', 'branch', 'openOnly', 'stale', 'query', 'limit', 'offset']);
      const snap = await ctx.deps.tree.get();
      const verdict = choice(args, 'verdict', WALL_VERDICTS);
      const branch = text(args, 'branch', 80);
      for (const k of ['openOnly', 'stale']) if (args[k] !== undefined && args[k] !== null && typeof args[k] !== 'boolean') throw new ToolError(`"${k}" must be true or false.`);
      const limit = integer(args, 'limit', WALL_LIST_DEFAULT, 1, WALL_LIST_MAX);
      const offset = integer(args, 'offset', 0, 0, 100_000);
      const found = listWalls(snap, { verdict, branch, open: args.openOnly === true, stale: args.stale === true, q: text(args, 'query', QUERY_MAX_CHARS), limit, offset });
      const out: Record<string, unknown> = {
        counts: found.counts,
        total: found.total,
        returned: found.walls.length,
        offset,
        truncated: offset + found.walls.length < found.total,
        walls: found.walls.map((w) => {
          const v: Record<string, unknown> = { id: w.id, name: w.name, url: wallUrl(ctx.deps, w.id), profile: profileUrl(ctx.deps, w.id), verdict: w.verdict, searches: w.searched, foundNothing: w.nothing, recheckItems: w.recheck };
          if (w.years) v.years = w.years;
          if (w.rel) v.rel = w.rel;
          if (w.status) v.status = w.status;
          if (w.group) v.branch = w.group;
          if (w.place) v.place = w.place;
          if (w.area) v.region = w.area;
          if (w.last_checked) v.lastChecked = w.last_checked;
          if (w.stale) v.stale = true;
          return v;
        }),
      };
      if (out.truncated) out.note = `Showing ${found.walls.length} of ${found.total}. Ask again with offset ${offset + found.walls.length} for more, or add a filter.`;
      return out;
    },
  },

  {
    name: 'get_wall',
    title: 'Get one end-of-line file',
    readOnly: true,
    description:
      'The whole file for one person at the top of a line: what is known and how (`known`); where and when they lived, with the jurisdictions then and now (`where`; `placed: false` means they cannot be placed yet); the records that exist for that place and time, who holds them and how they can be reached (`records`: free online, sign-in, subscription, film or archive only, lost, unknown); the search log (`searched`: date, where, how, link, and the result, where "nothing" means the search was made and found nothing, which is information and must not be repeated as if untried); what has not been searched yet (`notYetSearched`); `candidates` (possible parents: every one is only a lead, never state them as parents); the `verdict` and why; and the re-check list (`recheck`, numbered: the exact searches worth repeating when new material goes online, with what would count as news). Also the children through whom the family descends, the help-wanted actions that name the same person, whether research on this person is open (`scope`), and the re-check reports already made. ' +
      VERDICT_GUIDE +
      ' Read this before researching the person, so you do not repeat a logged search without saying so; then run the `recheck` items and send each result with report_recheck.',
    inputSchema: object({ id: PERSON_ID('The person whose line stops (a wall\'s id is the person\'s id).') }, ['id']),
    async run(args, ctx) {
      only(args, ['id']);
      const id = text(args, 'id', 80);
      const detail = id ? await ctx.deps.walls.get(ctx.user, id) : null;
      if (!detail) throw new ToolError('There is no end-of-line file for that person. Use list_walls to find them; a person with known parents has none.');
      const snap = await ctx.deps.tree.get();
      const w = detail.wall;
      const scope = await ctx.deps.research.scope(w.id);
      const actions = await ctx.deps.actions.forPerson(ctx.user, w.id);
      const out: Record<string, unknown> = { id: w.id, name: w.name, url: wallUrl(ctx.deps, w.id), profile: profileUrl(ctx.deps, w.id), verdict: w.verdict };
      if (w.verdict_why) out.verdictWhy = w.verdict_why;
      if (w.years) out.years = w.years;
      if (w.rel) out.rel = w.rel;
      if (w.status) out.status = w.status;
      if (w.group) out.branch = w.group;
      if (w.known) out.known = w.known;
      out.where = w.where ?? {};
      if (w.area) out.region = w.area;
      if (w.via?.length) out.descendsThrough = refs(ctx, snap, w.via.map((c) => c.id));
      out.records = (w.records ?? []).slice(0, WALL_ROWS_MAX);
      out.searched = (w.searched ?? []).slice(-WALL_ROWS_MAX);
      if ((w.searched ?? []).length > WALL_ROWS_MAX) out.searchedTruncated = true;
      out.notYetSearched = (w.not_yet ?? []).slice(0, WALL_ROWS_MAX);
      out.candidates = (w.candidates ?? []).map((c) => ({ name: c.name, why: c.why ?? '', grade: 'lead' }));
      out.recheck = (w.recheck ?? []).map((r, i) => ({ item: i + 1, what: r.what, ...(r.url ? { url: r.url } : {}), ...(r.news_would_be ? { newsWouldBe: r.news_would_be } : {}) }));
      if (w.last_checked) out.lastChecked = w.last_checked;
      if (w.stale) out.stale = true;
      out.scope = { open: scope?.open === true, reason: scope?.reason ?? 'closed' };
      out.actions = actions.map((a) => actionBrief(ctx, a));
      out.recheckReports = detail.reports.map((r) => ({ id: r.id, status: r.status, by: r.mine ? 'you (this family member)' : r.by, created: r.created, recheck: r.recheck ?? null, ...(r.note ? { note: r.note } : {}) }));
      return out;
    },
  },

  {
    name: 'report_recheck',
    title: 'Report the result of a re-check',
    readOnly: false,
    description:
      'Send the result of looking again at an end of line, in the name of the signed-in family member. THIS DOES NOT CHANGE THE RECORD: it is a suggestion that waits until an administrator of the site has reviewed and approved it, and research then logs it in the person\'s file. Say that plainly when you submit. ' +
      'Re-running a wall\'s `recheck` items and reporting "still nothing" is useful and expected: a dated note that a database was searched again and is still silent is exactly what these files are for, and it stops the next person repeating the search. Report every item you ran, one call each, whatever the result.\n' +
      '1. `item` is the number of the re-check item you ran (from get_wall); leave it out for a search that is not on the list, and describe it in `result`.\n' +
      '2. `outcome` is one of: "nothing" (searched, nothing new), "found" (something that bears on the person), "partial", "blocked" (the site refused), "sign-in" (it needs an account you do not have: do not try to get past a login or a human check), "not online". `result` says exactly what you searched (the terms, the pages) and what it showed.\n' +
      '3. Sources are required, as for every suggestion: at least one with a `title` and a `url` or a full `citation`. For "nothing", the source is the database or page you searched, with the date.\n' +
      '4. Research scope: the report is anchored on that person; if their branch is closed it is refused (get_wall shows `scope`).\n' +
      'If you found something, give the wording exactly as the record has it and do not present a candidate parent as proven: a parent known only by surname and place is a lead. Returns the suggestion id with status "pending".',
    inputSchema: object(
      {
        id: PERSON_ID('The person whose line stops.'),
        item: { type: 'integer', minimum: 1, maximum: 50, description: 'Which re-check item was run (its number in get_wall). Omit for a search that is not on the list.' },
        outcome: { type: 'string', enum: [...SEARCH_RESULTS], description: 'What came of it. Default "nothing".' },
        result: { type: 'string', minLength: 3, maxLength: 3000, description: 'What was searched and what it showed, including "nothing found".' },
        details: { type: 'string', maxLength: 6000, description: 'Anything else: how sure the reading is, what to try next.' },
        sources: SOURCES_SCHEMA,
      },
      ['id', 'result', 'sources'],
    ),
    async run(args, ctx) {
      only(args, ['id', 'item', 'outcome', 'result', 'details', 'sources']);
      const id = text(args, 'id', 80) ?? '';
      const body: Record<string, unknown> = { result: args.result, sources: args.sources };
      for (const k of ['item', 'outcome', 'details']) if (args[k] !== undefined && args[k] !== null) body[k] = args[k];
      try {
        const made = await ctx.deps.walls.report(ctx.user, id, body, { via: 'mcp' });
        return {
          id: made.id,
          status: made.status,
          wall: { id, name: made.personName, url: wallUrl(ctx.deps, id) },
          recheck: made.recheck ?? null,
          message:
            'The re-check is saved and is waiting for review. Nothing has been added to the family record or to the person\'s file: an administrator of the site must approve it first. The family member can follow it under "My suggestions" on the site, or with list_my_suggestions.',
        };
      } catch (e) {
        if (!(e instanceof SuggestionError)) throw e;
        return refused(e);
      }
    },
  },
];

export const TOOL_BY_NAME: ReadonlyMap<string, ToolDefinition> = new Map(TOOLS.map((t) => [t.name, t]));

/** The `tools/list` entry of a tool. */
export function describeTool(t: ToolDefinition): Record<string, unknown> {
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: t.readOnly
      ? { title: t.title, readOnlyHint: true, openWorldHint: false }
      : { title: t.title, readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  };
}
