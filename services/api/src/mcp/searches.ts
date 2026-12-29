/**
 * "Searched before" for an assistant (core/searches.ts): `report_search`, which records a search that found nothing, and
 * how what is on record is told by the tools that are read before anybody searches (`get_person`, `get_wall`, `list_walls`,
 * `list_under_researched`).
 */
import type { Search, Trail } from '../core/searches';
import { COVERAGE, NOTE_MAX, QUESTIONS, TERMS_MAX, WHERE_MAX } from '../core/searches';
import { MAX_ADDRESS } from '../core/web-files';
import { PERSON_ID, lean, object, profileUrl, ref, shorten } from './shared';
import type { ToolContext, ToolDefinition } from './shared';
import { refusal } from './sources';

/** Places, and searches of one place, that `get_person` tells. */
const PLACES_MAX = 12;
const EACH_MAX = 6;
const TERMS_SHOWN = 200;

/** One sentence for the tools that are called before a person is researched, and for the guidelines. */
export const LOOK_FIRST = '`searchedBefore` in get_person is where they were looked for in vain: do not repeat that, and record your own search that finds nothing with report_search.';

const who = (s: Search): string | undefined => (s.from === 'file' ? 'the end-of-line file' : s.by ? `${s.by}${s.assistant ? ', through an assistant' : ''}` : undefined);
/** One search as it is told, without its place. */
const told = (s: Search): Record<string, unknown> =>
  lean({ terms: shorten(s.terms, TERMS_SHOWN), date: s.date, result: s.result, times: s.times > 1 ? s.times : undefined, thorough: s.coverage, for: s.questions, note: s.note, by: who(s), waitingForReview: s.waiting });

/** `searchedBefore` of get_person: by place, the latest first. Nothing when nothing was searched. */
export function searchedBefore(trail: Trail): Record<string, unknown> | undefined {
  if (!trail.searches.length) return undefined;
  const places = new Map<string, Search[]>();
  for (const s of trail.searches) {
    const key = s.where.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    places.set(key, [...(places.get(key) ?? []), s]);
  }
  const shown = [...places.values()].slice(0, PLACES_MAX);
  return {
    searches: trail.searches.length,
    last: trail.searches[0]?.date || undefined,
    places: shown.map((list) => lean({ where: list[0]?.where, url: list.find((s) => s.url)?.url, more: list.length > EACH_MAX ? list.length - EACH_MAX : undefined, searches: list.slice(0, EACH_MAX).map(told) })),
    ...(places.size > PLACES_MAX ? { morePlaces: places.size - PLACES_MAX } : {}),
    note: 'Do not make these searches again, unless with other terms or because the place has new material. Report yours with report_search.',
  };
}

/** The search log of an end-of-line file as `get_wall` gives it: its own entries, and with them what was reported on the site, in the same shape. */
export async function wallSearches(ctx: ToolContext, id: string, file: readonly Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
  const site = ((await ctx.deps.searches.of(ctx.user, id))?.searches ?? []).filter((s) => s.from === 'site');
  return [...file, ...[...site].reverse().map((s) => lean({ date: s.date, where: s.where, how: s.terms, url: s.url, result: s.result, by: who(s), times: s.times > 1 ? s.times : undefined, thorough: s.coverage, inFileToo: s.inFile }))];
}

/** "7 searches, last 2026-12-07". */
export const searchCount = (c: { searched: number; last: string }): string => `${c.searched} search${c.searched === 1 ? '' : 'es'}${c.last ? `, last ${c.last}` : ''}`;

export const reportSearchTool: ToolDefinition = {
  name: 'report_search',
  title: 'Report a search that found nothing',
  readOnly: false,
  sourced: { by: 'none', why: 'it says where somebody looked and that nothing new was there: the place searched is its source, and it states nothing about the family' },
  description:
    'Record that you looked for a person somewhere and found nothing, or only what the record already has, so that nobody repeats it. One call for each place and set of terms. It is kept at once, without review. ' +
    'Never for something you found: that goes to update_person with its source.',
  inputSchema: object(
    {
      personId: PERSON_ID('Whom you looked for.'),
      where: { type: 'string', maxLength: WHERE_MAX, description: 'The archive, site, index or record set: "Tarrow County marriage index, 1840 to 1870".' },
      url: { type: 'string', maxLength: MAX_ADDRESS, description: 'Its address, when it has one. It is not opened.' },
      terms: { type: 'string', maxLength: TERMS_MAX, description: 'What you tried: names and spellings, years, places.' },
      result: { type: 'string', maxLength: 20, description: '"nothing", or "nothing new" (only what the record has already).' },
      date: { type: 'string', maxLength: 10, description: 'The day, yyyy-mm-dd. Default today.' },
      coverage: { type: 'string', enum: [...COVERAGE], description: 'How far you looked, or that the collection has a gap for those years.' },
      questions: { type: 'array', maxItems: QUESTIONS.length, items: { type: 'string', enum: [...QUESTIONS] }, description: 'What you hoped to answer.' },
      note: { type: 'string', maxLength: NOTE_MAX, description: 'What the search could not cover. Never a finding.' },
    },
    ['personId', 'where', 'terms', 'result'],
  ),
  async run(args, ctx) {
    const { personId, ...body } = args;
    const id = String(personId).trim();
    try {
      const { search, before } = await ctx.deps.searches.report(ctx.user, id, body, { via: 'mcp' });
      const snap = await ctx.deps.tree.get();
      return {
        recorded: true,
        alreadyOnRecord: before !== null,
        ...(before ? { before: lean({ times: before.times, last: before.last }) } : {}),
        id: search.id,
        person: ref(ctx, snap, id),
        search: { where: search.where, ...(search.url ? { url: search.url } : {}), ...told(search) },
        ...(snap.wallById.has(id) ? { endOfLine: `They have an end-of-line file. A search from its re-check list is reported with report_recheck: get_wall {"id":"${id}"}.` } : {}),
        shownAt: profileUrl(ctx.deps, id),
        message: before
          ? `This search was on record already${before.last ? ` (last on ${before.last})` : ''}: it now counts ${search.times} times. Read \`searchedBefore\` in get_person before you search, so that nobody repeats one.`
          : 'Recorded, and shown to the family on the person\'s page. The family member can take it out there, and so can an administrator.',
      };
    } catch (e) {
      return refusal(e, ctx.deps.now());
    }
  },
};
