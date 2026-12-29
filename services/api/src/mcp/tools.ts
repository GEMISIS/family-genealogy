/**
 * The MCP tools. Each one reads the snapshot through the same pure functions the HTTP routes use
 * (core/tree.ts, core/snapshot.ts) or goes through the same services (`deps.suggestions`,
 * `deps.research`), so the rules are enforced in one place:
 *  - `update_person` and `add_person` (mcp/update.ts) are `deps.profileEdits.submitSet` and `addPerson` with
 *    `{via:'mcp'}`: sources and research scope are checked by the service, for every caller, with no bypass;
 *  - `report_action` is `deps.actions.report(user, id, body, {via:'mcp'})`, which files the same kind of
 *    suggestion through the same service; `take_action` is `deps.actions.take`;
 *  - the caller is always the account behind the bearer token, an ordinary relative: `isAdmin` is never true
 *    here. Only for a connection that an administrator lets act with their rights (`user.assistantAdmin`)
 *    does `update_person` say so on the call (`asAdmin`), and are the tools of mcp/admin.ts listed and answered.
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
import type { JourneyFilter } from '../core/journeys';
import { JOURNEY_KINDS, journeyDetail, listJourneys } from '../core/journeys';
import { viewerOf } from '../core/relative';
import type { Snapshot } from '../core/snapshot';
import { searchSources } from '../core/snapshot';
import type { Relation, TreePerson } from '../core/tree';
import { TREE_MAX_DOWN, TREE_MAX_UP, fold, relationship, squash, subtree } from '../core/tree';
import { ACTION_KINDS, ACTION_STATUSES, ACTION_VALUES, SEARCH_RESULTS, WALL_VERDICTS } from '../core/types';
import { listWalls } from '../core/walls';
import type { SessionUser } from '../core/types';
import { isId } from '../core/validate';
import type { AppDeps } from '../deps';
import { ADMIN_TOOLS } from './admin';
import { asCalled, note, resolvePerson } from './args';
import { searchFiltered, SEARCH_FILTER_SCHEMA, SEARCH_FILTERS } from './find';
import { HIGHLIGHT_KINDS, listHighlights } from './highlights';
import { SCOPE_EXPLANATION, SECTIONS, personAnswer, recordsAnswer } from './person';
import type { Section } from './person';
import { PUBLISHED, getStory, listStoryPitches, pitchStory, proposeStory, updateStory } from './stories';
import { SCANS, withScans } from './web-files';
import { DRY_RUN, DRY_SAID, FILE_OF_SCANS, SOURCES, refusal, sourcesOf, warnings } from './sources';
import { guidelinesTool } from './guidelines';
import { helpTool } from './help';
import { PEOPLE_IDS, PERSON_ID, ToolError, asSeenBy, brief, object, plain, profileUrl, ref, shorten, siteUrl, sourceView } from './shared';
import type { ToolContext, ToolDefinition } from './shared';
import { reportSearchTool, wallSearches } from './searches';
import { UNDER_RESEARCHED_TOOL } from './thin';
import { UPDATE_TOOLS, mySets } from './update';
import { weakPointsTool } from './weak';

export { ToolError } from './shared';
export type { ToolContext, ToolDefinition } from './shared';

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
const SCOPE_MAX = 50;
const HIGHLIGHTS_DEFAULT = 20;
const HIGHLIGHTS_MAX = 40;

// ---------------------------------------------------------------------------------------------
// arguments
// ---------------------------------------------------------------------------------------------

type Args = Record<string, unknown>;

// what an argument may be is said by the tool's schema, which it fits by the time a tool reads it (args.ts `fitting`)

function text(args: Args, key: string): string | undefined {
  return (args[key] as string | null | undefined)?.trim() || undefined;
}

const integer = (args: Args, key: string, def: number): number => (args[key] as number | null | undefined) ?? def;

const choice = <T extends string>(args: Args, key: string, _options: readonly T[]): T | undefined => text(args, key) as T | undefined;

/** A yes/no filter: absent is undefined. */
const flag = (args: Args, key: string): boolean | undefined => (args[key] as boolean | null | undefined) ?? undefined;

/** A war by its id or its name as the site shows it ("Civil War"); anything else is left for the tool to refuse. */
function warId(ctx: ToolContext, snap: Snapshot, v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  if (squashed(v) === 'any') return 'any';
  const wars = snap.service?.wars ?? [];
  return byLabel(ctx, 'war', v, wars.map((w) => ({ id: w.id, label: w.label })));
}

const squashed = (s: string): string => squash(fold(s));

/** A list's entry sent by its label instead of its id (a branch, a war, a region). */
function byLabel(ctx: ToolContext, key: string, v: string, list: readonly { id: string; label: string }[]): string {
  if (list.some((x) => x.id === v)) return v;
  const found = list.filter((x) => squashed(x.id) === squashed(v) || squashed(x.label) === squashed(v));
  if (found.length !== 1) return v;
  note(ctx, `Read "${key}": "${v.slice(0, 60)}" as the id "${found[0]!.id}".`);
  return found[0]!.id;
}

/** The branch a read tool's argument names, by id or label. */
function branchId(ctx: ToolContext, snap: Snapshot, args: Args): string | undefined {
  const v = text(args, 'branch');
  return v === undefined ? undefined : byLabel(ctx, 'branch', v, Array.isArray(snap.meta.branches) ? snap.meta.branches : []);
}

/** The person a read tool's argument names: an id, or what `resolvePerson` can read as one. */
function personId(ctx: ToolContext, snap: Snapshot, args: Args, key: string, required: true): string;
function personId(ctx: ToolContext, snap: Snapshot, args: Args, key: string, required: false): string | undefined;
function personId(ctx: ToolContext, snap: Snapshot, args: Args, key: string, required: boolean): string | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === '') {
    if (required) throw new ToolError(`"${key}" is required: the id of a person in the record, for example {"${key}": "given-surname-1850"}. Use search_people to find ids.`);
    return undefined;
  }
  return resolvePerson(ctx, snap, v, key);
}

// ---------------------------------------------------------------------------------------------
// shaping
// ---------------------------------------------------------------------------------------------

function refs(ctx: ToolContext, snap: Snapshot, ids: readonly string[], max = RELATIVES_MAX): Record<string, unknown>[] {
  return ids.slice(0, max).map((id) => ref(ctx, snap, id));
}

function kinView(ctx: ToolContext, snap: Snapshot, p: TreePerson): Record<string, unknown> {
  const out = brief(ctx, snap, p);
  out.generation = Math.abs(p.depth);
  if (p.lead) out.possibleLine = true;
  return out;
}

function wallUrl(deps: AppDeps, id: string): string {
  return siteUrl(deps, `wall-${id}`);
}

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

// ---------------------------------------------------------------------------------------------
// the tools
// ---------------------------------------------------------------------------------------------

/** Said of every finding that an administrator decides. */
const WAITS_FOR_ADMIN = 'THIS DOES NOT CHANGE THE RECORD: it waits until an administrator of the site has approved it. Say so.';

const DEFINED: readonly ToolDefinition[] = [
  guidelinesTool,
  helpTool,

  {
    name: 'search_people',
    title: 'Search people',
    readOnly: true,
    description:
      'Find people in the family record by name or place, and by filters. Every word of `query` must match a name they had (birth and married surnames both work) or a place they were born, died or lived. `within` a person id searches only that person\'s tree, and alone gives all of it. ' +
      'Those nearest in the direct line of the family member you act for come first. Follow with get_person for the full profile.',
    inputSchema: object({
      query: { type: 'string', description: 'Name or place words ("rowan ohio"), at most 8. No years.', maxLength: QUERY_MAX_CHARS },
      within: PERSON_ID('Only this person\'s tree.'),
      relation: { type: 'string', enum: ['ancestors', 'descendants', 'both'], description: 'With `within`. Default both.' },
      ...SEARCH_FILTER_SCHEMA,
      limit: { type: 'integer', minimum: 1, maximum: SEARCH_MAX, description: `Default ${SEARCH_DEFAULT}.` },
      offset: { type: 'integer', minimum: 0, description: 'Skip this many.' },
    }),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const query = text(args, 'query');
      const within = personId(ctx, snap, args, 'within', false);
      const relation = choice<Relation>(args, 'relation', ['ancestors', 'descendants', 'both']);
      const year = (k: string) => args[k] as number | undefined;
      const filters = {
        surname: text(args, 'surname'),
        place: text(args, 'place'),
        bornFrom: year('bornFrom'),
        bornTo: year('bornTo'),
        diedFrom: year('diedFrom'),
        diedTo: year('diedTo'),
        hasStory: flag(args, 'hasStory'),
        hasPictures: flag(args, 'hasPictures'),
        war: warId(ctx, snap, text(args, 'war')),
        travelled: flag(args, 'travelled'),
      };
      if (!query && !within && Object.values(filters).every((v) => v === undefined || v === false)) {
        throw new ToolError(`Say what to look for: \`query\` (name or place words, {"query": "surname"}), \`within\` (a person id), or a filter (${SEARCH_FILTERS.join(', ')}).`);
      }
      const limit = integer(args, 'limit', SEARCH_DEFAULT);
      const offset = integer(args, 'offset', 0);
      return searchFiltered(ctx, snap, { query, within, relation, limit, offset, ...filters });
    },
  },

  {
    name: 'get_person',
    title: 'Get a person\'s profile',
    readOnly: true,
    description:
      'One person\'s full profile: names, dates and places, timeline, life story, family, journeys, service, pictures and the numbered `sources`. `gaps` lists what is missing, unsourced or disputed: start research there. `searchedBefore` says where they were looked for in vain: do not search there again. `moreOnRecord` counts what get_person_records holds. ' +
      'Cite source numbers when you repeat facts, and never present a `lead` or `probable` link as proven. A very long profile is shortened, and says so, unless `full`.',
    inputSchema: object({ id: PERSON_ID('Whom to read.'), full: { type: 'boolean', description: 'Nothing shortened.' } }, ['id']),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const id = personId(ctx, snap, args, 'id', true);
      return personAnswer(ctx, id, flag(args, 'full') === true);
    },
  },

  {
    name: 'get_person_records',
    title: 'Get the records behind a person\'s page',
    readOnly: true,
    description:
      'The structured records behind a person\'s page, which get_person only counts: work, military service, milestones (offices, court cases, land), homes, events, names, records that disagree, ties, records of the enslaved, pictures, places, and the sources of each family link. ' +
      'Read this before you send anything with update_person, so you do not send what is already there.',
    inputSchema: object(
      { id: PERSON_ID('Whose records.'), sections: { type: 'array', maxItems: SECTIONS.length, items: { type: 'string', enum: [...SECTIONS] }, description: 'Only these.' } },
      ['id'],
    ),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const id = personId(ctx, snap, args, 'id', true);
      const sections = args.sections as Section[] | undefined;
      return recordsAnswer(ctx, id, sections?.length ? sections : undefined);
    },
  },

  UPDATE_TOOLS.read,

  {
    name: 'get_ancestors',
    title: 'Get ancestors',
    readOnly: true,
    description:
      'The ancestors of a person, nearest generation first: parents (`generation` 1), grandparents (2) and so on. ' +
      `Those marked \`possibleLine: true\` are reached only through a possible, unproven parent: describe them as leads. At most ${KIN_MAX} people; \`truncated: true\` means there are more (ask for fewer generations, or start further up).`,
    inputSchema: object(
      {
        id: PERSON_ID('Whose ancestors.'),
        generations: { type: 'integer', minimum: 1, maximum: TREE_MAX_UP, description: `Default ${ANCESTOR_DEFAULT_GENERATIONS}.` },
      },
      ['id'],
    ),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const id = personId(ctx, snap, args, 'id', true);
      const generations = integer(args, 'generations', ANCESTOR_DEFAULT_GENERATIONS);
      const tree = subtree(snap.index, id, generations, 0, { leads: true, maxPeople: KIN_MAX + 1 });
      if (!tree) throw new ToolError('No person with that id. Use search_people to find ids.');
      const people = tree.people.filter((p) => p.depth !== 0);
      const out: Record<string, unknown> = { person: ref(ctx, snap, id), generations, returned: people.length, truncated: tree.truncated, ancestors: people.map((p) => kinView(ctx, snap, p)) };
      if (tree.truncated) out.note = `Only the nearest ${people.length} ancestors are shown. Ask for fewer generations, or call get_ancestors on one of these ancestors to go further up.`;
      return out;
    },
  },

  {
    name: 'get_descendants',
    title: 'Get descendants',
    readOnly: true,
    description:
      'The descendants of a person, nearest generation first: children (`generation` 1), grandchildren (2) and so on. Only proven parent links are followed. ' +
      `At most ${KIN_MAX} people; \`truncated: true\` means there are more (ask for fewer generations, or start from a descendant).`,
    inputSchema: object(
      {
        id: PERSON_ID('Whose descendants.'),
        generations: { type: 'integer', minimum: 1, maximum: TREE_MAX_DOWN, description: `Default ${DESCENDANT_DEFAULT_GENERATIONS}.` },
      },
      ['id'],
    ),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const id = personId(ctx, snap, args, 'id', true);
      const generations = integer(args, 'generations', DESCENDANT_DEFAULT_GENERATIONS);
      const tree = subtree(snap.index, id, 0, generations, { maxPeople: KIN_MAX + 1 });
      if (!tree) throw new ToolError('No person with that id. Use search_people to find ids.');
      const people = tree.people.filter((p) => p.depth !== 0);
      const out: Record<string, unknown> = { person: ref(ctx, snap, id), generations, returned: people.length, truncated: tree.truncated, descendants: people.map((p) => kinView(ctx, snap, p)) };
      if (tree.truncated) out.note = `Only the nearest ${people.length} descendants are shown. Ask for fewer generations, or call get_descendants on one of them.`;
      return out;
    },
  },

  {
    name: 'list_highlights',
    title: 'Find something interesting in the family',
    readOnly: true,
    description:
      'Threads worth pulling, worked out from the record: emigrations, soldiers, earliest ancestors, offices and court cases, long lives, large families, chapters, trails still open, surnames, birthplaces. Start here for "show me something interesting about my family". ' +
      'Each says `why` in one sentence, and `next` is the call that opens it. Without `kind` you get a mix. Do not add to the sentence, and say so when it calls something a lead or probable.',
    inputSchema: object({
      kind: { type: 'string', enum: [...HIGHLIGHT_KINDS], description: 'Only this kind.' },
      within: PERSON_ID('Only this person and their ancestors.'),
      limit: { type: 'integer', minimum: 1, maximum: HIGHLIGHTS_MAX, description: `Default ${HIGHLIGHTS_DEFAULT}.` },
      offset: { type: 'integer', minimum: 0, description: 'With `kind`: skip this many.' },
    }),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const kind = choice(args, 'kind', HIGHLIGHT_KINDS);
      const within = personId(ctx, snap, args, 'within', false);
      return listHighlights(ctx, snap, { kind, within, limit: integer(args, 'limit', HIGHLIGHTS_DEFAULT), offset: integer(args, 'offset', 0) });
    },
  },

  UNDER_RESEARCHED_TOOL,

  {
    name: 'find_relationship',
    title: 'Find how two people are related',
    readOnly: true,
    description:
      'How two people in the record are related. `label` is what `a` is to `b`, `inverse` what `b` is to `a`, `path` the people linking them. "possible …" holds only through an unproven parent: a lead. `label: null` means the record holds no link between them.',
    inputSchema: object({ a: PERSON_ID('The first person.'), b: PERSON_ID('The second person.') }, ['a', 'b']),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const a = personId(ctx, snap, args, 'a', true);
      const b = personId(ctx, snap, args, 'b', true);
      const r = relationship(snap.index, a, b);
      // the lists word a link through a possible parent "Possible …": the same pair says the same here
      const possible = (x: string, y: string): string | null => {
        const found = viewerOf(snap, y)?.relative(x);
        return found && !found.proven ? found.label.charAt(0).toLowerCase() + found.label.slice(1) : null;
      };
      const label = r.label ?? possible(a, b);
      const out: Record<string, unknown> = { a: ref(ctx, snap, a), b: ref(ctx, snap, b), label, inverse: r.inverse ?? possible(b, a) };
      if (r.path) out.path = r.path.map((id) => ref(ctx, snap, id));
      if (label === null) out.note = 'The record holds no blood or marriage link between these two people.';
      return out;
    },
  },

  {
    name: 'list_branches',
    title: 'List the branches of the family',
    readOnly: true,
    description:
      'An overview of the record, and the branches of the family it is organised into: id, label, side, summary, how many people and open questions. A good first call. The summaries are shortened unless you ask for one `branch`.',
    inputSchema: object({ branch: { type: 'string', description: 'A branch id.', maxLength: 80 } }),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const m = snap.meta;
      const all = Array.isArray(m.branches) ? m.branches : [];
      const branch = branchId(ctx, snap, args);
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

  getStory,

  {
    name: 'search_sources',
    title: 'Search sources',
    readOnly: true,
    description:
      'Search the numbered sources behind the record (census returns, parish registers, obituaries, headstones, probate, books), or read some by `numbers`. Every word of `query` must occur in the title, what it says or its quotation. `n` is the number to cite; `citedBy` names up to 8 of the people who cite it.',
    inputSchema: object(
      {
        query: { type: 'string', description: '"census 1850"', maxLength: QUERY_MAX_CHARS },
        numbers: { type: 'array', maxItems: SOURCES_MAX, items: { type: 'integer' }, description: 'Source numbers to read, instead of `query`.' },
        kind: { type: 'string', description: 'census, church, obituary, headstone, probate, newspaper, vital, military, land, book…', maxLength: 40 },
        limit: { type: 'integer', minimum: 1, maximum: SOURCES_MAX, description: `Default ${SOURCES_DEFAULT}.` },
        offset: { type: 'integer', minimum: 0, description: 'Skip this many.' },
      },
    ),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const query = text(args, 'query');
      const kind = text(args, 'kind');
      if (args.numbers !== undefined) {
        const sources = (args.numbers as number[]).map((n) => snap.sourceByN.get(n)).filter((x) => x !== undefined);
        return {
          total: sources.length,
          returned: sources.length,
          truncated: false,
          sources: sources.map((x) => ({ ...sourceView(x), citedCount: (snap.citedBy.get(x.n) ?? []).length, citedBy: (snap.citedBy.get(x.n) ?? []).slice(0, 8).map((i) => ref(ctx, snap, snap.index.people[i]!.id)) })),
        };
      }
      if (!query && !kind) throw new ToolError('Give a `query` (words to look for in the sources), for example {"query": "census 1850"}, or `numbers` (source numbers).');
      if (kind && !/^[A-Za-z0-9_-]{1,40}$/.test(kind)) throw new ToolError('"kind" must be a single word such as census or obituary.');
      const limit = integer(args, 'limit', SOURCES_DEFAULT);
      const offset = integer(args, 'offset', 0);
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
      'What is still unknown: open questions and records to look for, claims that were examined and `rejected` (do not send these again without new evidence), and the people whose line stops at a brick wall. An overview, or one `branch` in full. ' +
      'Before researching any of these, call get_research_scope for the person.',
    inputSchema: object({ branch: { type: 'string', description: 'A branch id (list_branches).', maxLength: 80 } }),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const all = Array.isArray(snap.meta.branches) ? snap.meta.branches : [];
      const branch = branchId(ctx, snap, args);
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
      'Where the family came from: how many people were born in each modern country and region, and what those places were called at the time (`then`), so modern borders are not read back into the past. `guess` counts birthplaces that are hedged in the record, `unknown` the people without one.',
    inputSchema: object({
      scope: { type: 'string', enum: ['direct', 'all'], description: 'direct (default): only the direct ancestors of the member you act for.' },
      from: { type: 'integer', minimum: 0, maximum: 9999, description: 'Born in or after.' },
      to: { type: 'integer', minimum: 0, maximum: 9999, description: 'Born in or before.' },
    }),
    async run(args, ctx) {
      const scope = choice(args, 'scope', ['direct', 'all'] as const) ?? 'direct';
      const { from, to } = args as { from?: number; to?: number };
      const me = viewerOf(await ctx.deps.tree.get(), ctx.user.personId);
      const summary = await ctx.deps.places({ scope, from, to, ancestors: me?.provenAncestors() });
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
      'Whether findings about a person are accepted. Call this BEFORE researching someone, for several people at once with `personIds`. Open are the direct lines, branches that one of their own members has opened, and people not attached to the living family\'s tree. ' +
      'If it is closed, do not research that person or their branch: tell the family member that a relative in that branch has to open it. Nobody, including administrators, can bypass this.',
    inputSchema: object({
      personId: PERSON_ID('One person, or `personIds`.'),
      personIds: PEOPLE_IDS(SCOPE_MAX, 'Several at once.'),
    }),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const one = async (id: string) => {
        const scope = await ctx.deps.research.scope(id);
        if (!scope) throw new ToolError('No person with that id. Use search_people to find ids.');
        const out: Record<string, unknown> = { person: ref(ctx, snap, id), open: scope.open, reason: scope.reason, explanation: SCOPE_EXPLANATION[scope.reason] };
        if (scope.via) out.openedBy = ref(ctx, snap, scope.via.personId);
        return out;
      };
      const several = args.personIds as string[] | undefined;
      if (several === undefined) return one(personId(ctx, snap, args, 'personId', true));
      if (!several.length) throw new ToolError('"personIds" must be a list of person ids, for example {"personIds": ["given-surname-1850", "given-surname-1852"]}.');
      const single = personId(ctx, snap, args, 'personId', false);
      const sent = [...(single ? [single] : []), ...several];
      const results: Record<string, unknown>[] = [];
      for (const v of sent.slice(0, SCOPE_MAX)) {
        try {
          const { explanation: _explanation, ...rest } = await one(resolvePerson(ctx, snap, v, 'personIds'));
          results.push(rest);
        } catch (e) {
          // one wrong id does not lose the answers for the others
          if (!(e instanceof ToolError)) throw e;
          results.push({ sent: v.slice(0, 80), error: e.message });
        }
      }
      const reasons = [...new Set(results.map((r) => r.reason).filter((r): r is string => typeof r === 'string'))];
      return { results, explanations: Object.fromEntries(reasons.map((r) => [r, SCOPE_EXPLANATION[r]])), truncated: sent.length > SCOPE_MAX };
    },
  },

  {
    name: 'list_open_branches',
    title: 'List where research is welcome',
    readOnly: true,
    description:
      'Where findings are accepted right now: the direct lines, the branches whose members have switched on research consent, and people not attached to the living family\'s tree, with the rule for each. Use get_research_scope to check one particular person.',
    inputSchema: object({}),
    async run(_args, ctx) {
      const snap = await ctx.deps.tree.get();
      const open = await ctx.deps.research.open();
      const branches = open.branches.slice(0, OPEN_BRANCHES_MAX).map((b) => ({ ...ref(ctx, snap, b.personId), since: b.since }));
      return {
        directLine: true,
        directLineRule: 'Always open: direct ancestors of the children at the root of the tree (including ancestors that are only leads), the husband or wife of a direct ancestor, and a direct ancestor\'s deceased brothers and sisters.',
        branches,
        branchRule: 'Each person listed has opened their branch: themselves, their ancestors, their descendants, and the husbands and wives of any of those.',
        unattachedRule: 'Always open: people not attached to the living family\'s tree, meaning neither they nor anyone connected to them through any number of family links (even possible ones) is living, since no branch has a say over them.',
        truncated: open.branches.length > branches.length,
      };
    },
  },

  ...UPDATE_TOOLS.write,

  proposeStory,
  updateStory,
  listStoryPitches,
  pitchStory,

  {
    name: 'list_journeys',
    title: 'Journeys: who travelled from where to where',
    readOnly: true,
    description:
      'The journeys on record (emigrations, moves, voyages, military movements): from where to where, when, by what means, and who travelled. A journey nobody has dated is listed unless a range of years is asked for. get_journey has the stops and the sources.',
    inputSchema: object({
      personId: PERSON_ID('Who travelled.'),
      kind: { type: 'string', enum: [...JOURNEY_KINDS], description: 'Only this kind.' },
      yearFrom: { type: 'integer', minimum: 100, maximum: 2100, description: 'Year.' },
      yearTo: { type: 'integer', minimum: 100, maximum: 2100, description: 'Year.' },
      fromCountry: { type: 'string', maxLength: 2, description: 'The two-letter code of the modern country ("DE").' },
      toCountry: { type: 'string', maxLength: 2, description: 'The two-letter code of the modern country ("US").' },
    }),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const f: JourneyFilter = {};
      const person = personId(ctx, snap, args, 'personId', false);
      if (person) f.person = person;
      const kind = choice(args, 'kind', JOURNEY_KINDS);
      if (kind) f.kind = kind;
      for (const k of ['yearFrom', 'yearTo'] as const) if (args[k] !== undefined) f[k] = args[k] as number;
      for (const k of ['fromCountry', 'toCountry'] as const) {
        const v = text(args, k);
        if (v === undefined) continue;
        if (!/^[A-Za-z]{2}$/.test(v)) throw new ToolError(`"${k}" must be a two-letter country code, for example "DE", "IE" or "US".`);
        f[k] = v.toUpperCase();
      }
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
    description:
      'One journey from list_journeys: the travellers with their role and age, the stops in order, the route, the evidence, the numbered sources, and the places to visit and chapters connected with it.',
    inputSchema: object({ id: { type: 'string', maxLength: 80, description: 'From list_journeys.' } }, ['id']),
    async run(args, ctx) {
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
    sourced: { by: 'finding' },
    once: true,
    description:
      'Send a journey (an emigration, a move, a voyage, a military movement). Read get_help {"topic": "journeys"} once before your first call: the fields of `journey`. It needs a title, where it began or ended, and who travelled: people on record, all of them open for research. Sources are required, and places are towns, never street addresses. ' +
      `${WAITS_FOR_ADMIN} Only when the family member lets you make changes without review does it apply at once: the answer says which.`,
    help: 'journeys',
    inputSchema: object(
      {
        journey: { type: 'object', additionalProperties: { maxLength: 3000 }, description: '{title, kind, from, to, depart, arrive, means, people: [{id, role}], …}' },
        summary: { type: 'string', minLength: 3, maxLength: 300, description: 'One sentence: who went where, and when.' },
        details: { type: 'string', maxLength: 10000, description: 'The reasoning, and how sure it is.' },
        set_id: { type: 'string', maxLength: 80, description: 'A set sent with update_person within the hour, still waiting, to join.' },
        scans: SCANS,
        sources: SOURCES('The evidence.', { file: FILE_OF_SCANS }),
        dry_run: DRY_RUN,
      },
      ['journey', 'summary', 'sources'],
    ),
    async run(args, ctx) {
      const batchId = text(args, 'set_id');
      try {
        const sources = sourcesOf(args.sources, 'sources', { scans: args.scans });
        const dry = args.dry_run === true;
        const made = await withScans(ctx, args.scans, undefined, (how) => ctx.deps.suggestions.create(ctx.user, { kind: 'journey', summary: args.summary, details: args.details ?? '', sources, journey: args.journey ?? {} }, { via: 'mcp', ...(batchId ? { batchId, joins: true } : {}), ...how, ...(dry ? { dryRun: true } : {}) }));
        const j = (made.proposed?.journey ?? {}) as { title?: string; people?: unknown[] };
        if (dry) return { dryRun: true, journey: j.title ?? '', travellers: Array.isArray(j.people) ? j.people.length : 0, outcome: ctx.user.assistantChanges ? 'applied at once' : 'waits for an administrator', ...warnings(made.warnings), message: DRY_SAID };
        return {
          id: made.id,
          status: made.status,
          kind: made.kind,
          ...(batchId ? { set: batchId } : {}),
          journey: j.title ?? '',
          travellers: Array.isArray(j.people) ? j.people.length : 0,
          ...(made.attachments?.length ? { scans: made.attachments.length } : {}),
          ...warnings(made.warnings),
          message: made.status === 'approved' ? PUBLISHED : 'The journey is saved and is waiting for review. Nothing has been added to the family record: an administrator of the site must approve it first. The family member can follow it under "My suggestions" on the site.',
        };
      } catch (e) {
        return refusal(e, ctx.deps.now(), e instanceof Error && 'code' in e && e.code === 'invalid_journey' ? 'journey' : undefined);
      }
    },
  },

  {
    name: 'list_my_suggestions',
    title: 'List my suggestions',
    readOnly: true,
    description:
      'What this family member has sent, on the site or through an assistant, and what became of it: `sets` (update_person) piece by piece, and single `suggestions`. The `note` of a declined piece is the reviewer\'s reason: do not send the same again without something new. Check here before sending something again.',
    inputSchema: object({}),
    async run(_args, ctx) {
      const all = (await ctx.deps.suggestions.listMine(ctx.user)).filter((s) => !s.setId);
      const { sets, total: setsTotal } = await mySets(ctx);
      const shown = all.slice(0, MY_SUGGESTIONS_MAX);
      return {
        total: all.length,
        returned: shown.length,
        truncated: all.length > shown.length,
        setsTotal,
        sets,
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
      'Who in the family served, war by war: side, unit, rank, dates, engagements, and `files`, the records still unread (good next steps). `grade` is how sure it is that the man in the military record is the man in this family: never present a "lead" or a "probable" as proven. Without arguments: the wars with their ids and counts, and the first entries.',
    inputSchema: object({
      war: { type: 'string', maxLength: 40, description: 'A war id ("civil-war").' },
      person: PERSON_ID('Only this person.'),
      grade: { type: 'string', enum: ['confirmed', 'probable', 'lead'], description: 'Only this grade.' },
      limit: { type: 'integer', minimum: 1, maximum: SERVICE_MAX, description: `Default ${SERVICE_DEFAULT}.` },
      offset: { type: 'integer', minimum: 0, description: 'Skip this many.' },
    }),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      if (!snap.service) throw new ToolError('The service records have not been published to the site yet.');
      const named = warId(ctx, snap, text(args, 'war'));
      const war = named === 'any' ? undefined : named;
      if (war && !snap.service.wars.some((w) => w.id === war)) throw new ToolError(`No war with that id. The wars on record are: ${snap.service.wars.map((w) => w.id).join(', ')}.`);
      const person = personId(ctx, snap, args, 'person', false);
      const grade = choice(args, 'grade', ['confirmed', 'probable', 'lead'] as const);
      const limit = integer(args, 'limit', SERVICE_DEFAULT);
      const offset = integer(args, 'offset', 0);
      const all = snap.service.entries.filter((e) => (!war || e.war === war || (e.also ?? []).includes(war)) && (!person || e.person === person || (!e.person && e.via === person)) && (!grade || e.grade === grade));
      const shown = all.slice(offset, offset + limit);
      const me = viewerOf(snap, ctx.user.personId);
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
          // without a profile, `rel` is what the record says of them beside the person they are shown on ("son of …")
          const rel = e.person ? asSeenBy(me, e.person, e).rel : e.rel;
          if (e.person) v.person = { ...ref(ctx, snap, e.person), ...(e.years ? { years: e.years } : {}), ...(rel ? { rel } : {}) };
          else v.person = { name: e.name, ...(e.years ? { years: e.years } : {}), ...(rel ? { rel } : {}), noProfile: true, shownOn: e.via ? ref(ctx, snap, e.via) : undefined };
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
      'Museums, monuments, battlefields, buildings and graves where this family\'s history can be seen in person. `relevance` says how closely each touches it: "context" only sets the scene (say so). `regions` has the ids; with `region` you also get the family graves there.',
    inputSchema: object({
      region: { type: 'string', maxLength: 40, description: 'A region id ("US-WA").' },
      kind: { type: 'string', enum: ['museum object', 'manuscript', 'monument', 'flag', 'battlefield', 'cemetery', 'building', 'marker'], description: 'Only this kind.' },
      relevance: { type: 'string', enum: ['names', 'unit', 'context'], description: 'names: names an ancestor; unit: their unit or community.' },
      nearHome: { type: 'boolean', description: 'Within a day\'s drive of the family\'s home.' },
      person: PERSON_ID('Only this person.'),
      limit: { type: 'integer', minimum: 1, maximum: VISIT_MAX, description: `Default ${VISIT_DEFAULT}.` },
      offset: { type: 'integer', minimum: 0, description: 'Skip this many.' },
    }),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const visit = snap.visit;
      if (!visit) throw new ToolError('The places to see have not been published to the site yet.');
      const region = text(args, 'region');
      if (region && !visit.regions.some((r) => r.id === region)) throw new ToolError(`No region with that id. The regions are: ${visit.regions.map((r) => r.id).join(', ')}.`);
      const kind = choice(args, 'kind', ['museum object', 'manuscript', 'monument', 'flag', 'battlefield', 'cemetery', 'building', 'marker'] as const);
      const relevance = choice(args, 'relevance', ['names', 'unit', 'context'] as const);
      const person = personId(ctx, snap, args, 'person', false);
      const limit = integer(args, 'limit', VISIT_DEFAULT);
      const offset = integer(args, 'offset', 0);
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
      'The "Help wanted" list: next steps that need a person, or a signed-in person\'s assistant, ranked by what they would settle. `assistantCanDoIt` marks the kinds you can do: "free-online-retry", and "sign-in-and-read" when the family member is signed in to that site with you. ' +
      'The others need the person: explain the steps and draft the letter, but you must not claim to have done them. Done and set aside are left out unless asked for by `status`. Then get_action.',
    inputSchema: object({
      kind: { type: 'string', enum: [...ACTION_KINDS], description: 'Only this kind.' },
      value: { type: 'string', enum: [...ACTION_VALUES], description: 'decisive: would settle a question outright.' },
      status: { type: 'string', enum: [...ACTION_STATUSES], description: 'Only this state.' },
      branch: { type: 'string', maxLength: 80, description: 'A branch id (list_branches).' },
      person: PERSON_ID('Whom it concerns.'),
      assistantCanDoIt: { type: 'boolean', description: 'Only the kinds you can do.' },
      limit: { type: 'integer', minimum: 1, maximum: ACTIONS_MAX, description: `Default ${ACTIONS_DEFAULT}.` },
      offset: { type: 'integer', minimum: 0, description: 'Skip this many.' },
    }),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const kind = choice(args, 'kind', ACTION_KINDS);
      const value = choice(args, 'value', ACTION_VALUES);
      const status = choice(args, 'status', ACTION_STATUSES);
      const branch = branchId(ctx, snap, args);
      const person = personId(ctx, snap, args, 'person', false);
      const limit = integer(args, 'limit', ACTIONS_DEFAULT);
      const offset = integer(args, 'offset', 0);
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
      'One action in full: the question it would settle, the numbered `steps`, what to bring back (`bringBack`: a report answers these in order), where, the cost, who has taken it, the notes and the reports so far. `scope` says for each person it concerns whether a report would be accepted.',
    inputSchema: object({ id: { type: 'string', maxLength: 80, description: 'From list_actions ("act-…").' } }, ['id']),
    async run(args, ctx) {
      const id = text(args, 'id');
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
    sourced: { by: 'none', why: 'It says who does a task, and nothing about the family.' },
    description:
      'Marks an action as taken by the signed-in family member, so that two people do not order the same certificate. Do this only when they have said they will do it, or when you are about to carry it out yourself (`assistantCanDoIt`). `release: true` hands it back. Nothing in the record changes.',
    inputSchema: object({ id: { type: 'string', maxLength: 80, description: 'From list_actions.' }, release: { type: 'boolean', description: 'Hand it back.' } }, ['id']),
    async run(args, ctx) {
      const id = text(args, 'id') ?? '';
      try {
        const a = args.release === true ? await ctx.deps.actions.release(ctx.user, id) : await ctx.deps.actions.take(ctx.user, id);
        return { ...actionBrief(ctx, a), message: args.release === true ? 'Handed back: the action is open for anyone again.' : 'Taken in the family member\'s name. When it is done, send what was found with report_action; the report waits for an administrator.' };
      } catch (e) {
        return refusal(e, ctx.deps.now(), 'id');
      }
    },
  },

  {
    name: 'report_action',
    title: 'Report what was found on an action',
    readOnly: false,
    sourced: { by: 'finding' },
    once: true,
    description:
      'Send what came back from an action. Read get_help {"topic": "actions"} once before your first call. `answers` follow the `bringBack` items in order, in the document\'s own words. Sources are required (a certificate: the office, its number and the date). Report only what was actually done and seen. ' +
      `${WAITS_FOR_ADMIN}`,
    help: 'actions',
    inputSchema: object(
      {
        id: { type: 'string', maxLength: 80, description: 'The action.' },
        personId: PERSON_ID('Which of the people it concerns. Default: the first.'),
        answers: {
          type: 'array',
          maxItems: 20,
          description: 'One for each `bringBack` item, in order; "" skips one.',
          items: { type: 'string', maxLength: 3000 },
        },
        details: { type: 'string', maxLength: 6000, description: 'Anything else: what was not found, how sure the reading is.' },
        sources: SOURCES('The evidence for what is reported.', { file: `${FILE_OF_SCANS} Or an id of \`attachments\`.` }),
        attachments: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 80 }, description: 'Upload ids of files attached on the site.' },
        scans: SCANS,
        dry_run: DRY_RUN,
      },
      ['id', 'sources'],
    ),
    async run(args, ctx) {
      const id = text(args, 'id') ?? '';
      const dry = args.dry_run === true;
      const body: Record<string, unknown> = { answers: args.answers, details: args.details };
      if (args.personId !== undefined && args.personId !== null) body.personId = args.personId;
      if (args.attachments !== undefined && args.attachments !== null) body.attachments = args.attachments;
      try {
        body.sources = sourcesOf(args.sources, 'sources', { scans: args.scans, attached: args.attachments });
        const made = await withScans(ctx, args.scans, args.attachments, (how) => ctx.deps.actions.report(ctx.user, id, body, { via: 'mcp', ...how, ...(dry ? { dryRun: true } : {}) }));
        if (dry) return { dryRun: true, action: { id: made.action.id, title: made.action.title }, outcome: 'waits for an administrator', ...warnings(made.suggestion.warnings), message: DRY_SAID };
        return {
          id: made.suggestion.id,
          status: made.suggestion.status,
          action: { id: made.action.id, title: made.action.title, url: actionUrl(ctx.deps, made.action.id), status: made.action.state.status },
          person: made.suggestion.personId ? { id: made.suggestion.personId, name: made.suggestion.personName, url: profileUrl(ctx.deps, made.suggestion.personId) } : null,
          attachments: (made.suggestion.attachments ?? []).length,
          ...warnings(made.suggestion.warnings),
          message:
            'The report is saved and is waiting for review. Nothing has been added to the family record: an administrator of the site must approve it first. The family member can follow it under "My suggestions" on the site, or with list_my_suggestions.',
        };
      } catch (e) {
        return refusal(e, ctx.deps.now());
      }
    },
  },

  {
    name: 'list_walls',
    title: 'List where the trail stops',
    readOnly: true,
    description:
      'The ends of line: everybody whose parents are not known, each with a `verdict`, when it was last checked, and how much has been searched. ' +
      'Good work for an assistant: take the walls that are `stale`, run their re-check items (get_wall) and send each result with report_recheck. "Still nothing" is a useful and expected answer.',
    inputSchema: object({
      verdict: { type: 'string', enum: [...WALL_VERDICTS], description: 'Only this verdict.' },
      branch: { type: 'string', maxLength: 80, description: 'A branch id (list_branches).' },
      openOnly: { type: 'boolean', description: 'Only the two "open" verdicts.' },
      stale: { type: 'boolean', description: 'Not checked for six months.' },
      query: { type: 'string', maxLength: QUERY_MAX_CHARS, description: 'Words of the name or the place.' },
      limit: { type: 'integer', minimum: 1, maximum: WALL_LIST_MAX, description: `Default ${WALL_LIST_DEFAULT}.` },
      offset: { type: 'integer', minimum: 0, description: 'Skip this many.' },
    }),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const verdict = choice(args, 'verdict', WALL_VERDICTS);
      const branch = branchId(ctx, snap, args);
      const limit = integer(args, 'limit', WALL_LIST_DEFAULT);
      const offset = integer(args, 'offset', 0);
      const found = listWalls(snap, { verdict, branch, open: args.openOnly === true, stale: args.stale === true, q: text(args, 'query'), limit, offset });
      const me = viewerOf(snap, ctx.user.personId);
      const tried = await ctx.deps.searches.counts(found.walls.map((w) => w.id));
      const out: Record<string, unknown> = {
        counts: found.counts,
        total: found.total,
        returned: found.walls.length,
        offset,
        truncated: offset + found.walls.length < found.total,
        walls: found.walls.map((w) => {
          const v: Record<string, unknown> = { id: w.id, name: w.name, url: wallUrl(ctx.deps, w.id), profile: profileUrl(ctx.deps, w.id), verdict: w.verdict, searches: tried.get(w.id)?.searched ?? 0, foundNothing: tried.get(w.id)?.nothing ?? 0, recheckItems: w.recheck };
          if (tried.get(w.id)?.last) v.lastSearched = tried.get(w.id)?.last;
          if (w.years) v.years = w.years;
          const { rel } = asSeenBy(me, w.id, w);
          if (rel) v.rel = rel;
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
      'The whole file for one end of line: what is known, the records that exist and how they can be reached, every search made and its result (`searched`), what is `notYetSearched`, possible parents (`candidates`: every one is only a lead), the `verdict`, and the numbered `recheck` list. Read it before researching the person, so you do not repeat a logged search without saying so.',
    inputSchema: object({ id: PERSON_ID('Whose line stops.') }, ['id']),
    async run(args, ctx) {
      const snap = await ctx.deps.tree.get();
      const id = personId(ctx, snap, args, 'id', true);
      const detail = await ctx.deps.walls.get(ctx.user, id);
      if (!detail) throw new ToolError('There is no end-of-line file for that person. Use list_walls to find them; a person with known parents has none.');
      const w = detail.wall;
      const scope = await ctx.deps.research.scope(w.id);
      const actions = await ctx.deps.actions.forPerson(ctx.user, w.id);
      const out: Record<string, unknown> = { id: w.id, name: w.name, url: wallUrl(ctx.deps, w.id), profile: profileUrl(ctx.deps, w.id), verdict: w.verdict };
      if (w.verdict_why) out.verdictWhy = w.verdict_why;
      if (w.years) out.years = w.years;
      const { rel } = asSeenBy(viewerOf(snap, ctx.user.personId), w.id, w);
      if (rel) out.rel = rel;
      if (w.status) out.status = w.status;
      if (w.group) out.branch = w.group;
      if (w.known) out.known = w.known;
      out.where = w.where ?? {};
      if (w.area) out.region = w.area;
      if (w.via?.length) out.descendsThrough = refs(ctx, snap, w.via.map((c) => c.id));
      out.records = (w.records ?? []).slice(0, WALL_ROWS_MAX);
      const searched = await wallSearches(ctx, w.id, w.searched ?? []);
      out.searched = searched.slice(-WALL_ROWS_MAX);
      if (searched.length > WALL_ROWS_MAX) out.searchedTruncated = true;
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
    sourced: { by: 'finding' },
    once: true,
    description:
      'Send the result of looking again at an end of line, one call for each `recheck` item, whatever came of it: "still nothing" is useful and expected. Read get_help {"topic": "walls"} once before your first call. Sources are required; for "nothing" it is the database you searched. ' +
      `Do not try to get past a login or a human check: report "sign-in" or "blocked". ${WAITS_FOR_ADMIN}`,
    help: 'walls',
    inputSchema: object(
      {
        id: PERSON_ID('Whose line stops.'),
        item: { type: 'integer', minimum: 1, maximum: 50, description: 'The item\'s number in get_wall; none for another search.' },
        outcome: { type: 'string', enum: [...SEARCH_RESULTS], description: 'Default "nothing".' },
        result: { type: 'string', minLength: 3, maxLength: 3000, description: 'Exactly what was searched, and what it showed.' },
        details: { type: 'string', maxLength: 6000, description: 'Anything else: what to try next.' },
        sources: SOURCES('What was searched or read.', { file: FILE_OF_SCANS }),
        scans: SCANS,
        dry_run: DRY_RUN,
      },
      ['id', 'result', 'sources'],
    ),
    async run(args, ctx) {
      const id = text(args, 'id') ?? '';
      const dry = args.dry_run === true;
      const body: Record<string, unknown> = { result: args.result };
      for (const k of ['item', 'outcome', 'details']) if (args[k] !== undefined && args[k] !== null) body[k] = args[k];
      try {
        body.sources = sourcesOf(args.sources, 'sources', { scans: args.scans });
        const made = await withScans(ctx, args.scans, undefined, (how) => ctx.deps.walls.report(ctx.user, id, body, { via: 'mcp', ...how, ...(dry ? { dryRun: true } : {}) }));
        if (dry) return { dryRun: true, wall: { id, name: made.personName, url: wallUrl(ctx.deps, id) }, recheck: made.recheck ?? null, outcome: 'waits for an administrator', ...warnings(made.warnings), message: DRY_SAID };
        return {
          id: made.id,
          status: made.status,
          wall: { id, name: made.personName, url: wallUrl(ctx.deps, id) },
          recheck: made.recheck ?? null,
          ...(made.attachments?.length ? { scans: made.attachments.length } : {}),
          ...warnings(made.warnings),
          message:
            'The re-check is saved and is waiting for review. Nothing has been added to the family record or to the person\'s file: an administrator of the site must approve it first. The family member can follow it under "My suggestions" on the site, or with list_my_suggestions.',
        };
      } catch (e) {
        return refusal(e, ctx.deps.now());
      }
    },
  },

  reportSearchTool,
  weakPointsTool,

  // for an administrator's assistant only: see `toolsFor`
  ...ADMIN_TOOLS,
];

/** The tools as they are called: each holds its arguments to its schema first, the read tools after reading them leniently (args.ts). */
export const TOOLS: readonly ToolDefinition[] = DEFINED.map(asCalled);

/** The tools a caller is offered: an administrator's own only to an assistant that may act as one. */
export const toolsFor = (user: SessionUser): readonly ToolDefinition[] => TOOLS.filter((t) => !t.adminOnly || user.assistantAdmin);

export const TOOL_BY_NAME: ReadonlyMap<string, ToolDefinition> = new Map(TOOLS.map((t) => [t.name, t]));

/** Whether a tool takes a web address anywhere in its arguments (a source, a picture, a scan, the page a picture is on). */
function takesAddress(schema: unknown): boolean {
  if (Array.isArray(schema)) return schema.some(takesAddress);
  if (!schema || typeof schema !== 'object') return false;
  const { properties } = schema as { properties?: Record<string, unknown> };
  return (!!properties && ('url' in properties || 'page' in properties)) || Object.values(schema).some(takesAddress);
}

/**
 * The `tools/list` entry of a tool. One that takes a web address reaches the open world: what it names is asked for by
 * this server, or by whoever opens it, so a careful client asks first.
 */
export function describeTool(t: ToolDefinition): Record<string, unknown> {
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: t.readOnly
      ? { title: t.title, readOnlyHint: true, openWorldHint: false }
      : { title: t.title, readOnlyHint: false, destructiveHint: t.destructive === true, idempotentHint: false, openWorldHint: takesAddress(t.inputSchema) },
  };
}
