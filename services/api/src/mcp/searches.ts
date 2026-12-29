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

/** What `fix` of list_weak_points rests on, for the topic of update_person too. */
export const AS_IT_STANDS = 'To give a source to something the page says already, send that very change back as it stands (the same value, item, kind or title) with the source: only the source is added. It is refused as `nothing_changes` when the page cites that source for it already.';
/** The topic `searches` of get_help. */
export const SEARCHES_HELP = [
  'Searched before. `searchedBefore` in get_person says where a person was looked for and nothing new was there, by place, the latest first: the `terms` tried, the `date`, the `result`, how `thorough` it was, what it was `for`, how many `times`, and who. The log of an end-of-line file is among them (get_wall has it whole). Do not make such a search again, unless with other terms or because the place has new material.',
  '',
  'report_search records yours, one call for each place and set of terms. It is kept at once, without review, because it states nothing about the family; it is shown as the family member\'s, through an assistant, and they or an administrator can take it out on the person\'s page.',
  '- `where`: the archive, site, index or record set, with its years: "Tarrow County marriage index, 1840 to 1870". `url`: its address, kept as you give it and never opened.',
  '- `terms`: all you tried: names and other spellings, years, places.',
  '- `result`: "nothing", or "nothing new" when all it showed is on record already. **Something you found is refused** (found_something): send it with update_person, with the record as its source. A search you could not make (blocked, a sign-in, a payment) is not reported.',
  `- \`date\`: the day of the search, yyyy-mm-dd; today when left out. \`coverage\`: ${COVERAGE.map((c) => `"${c}"`).join(', ')} (it has nothing for those years).`,
  `- \`questions\`: what you hoped to answer: ${QUESTIONS.join(', ')}. list_weak_points shows the search beside those statements.`,
  '- `note`: what the search could not cover. Never what was found.',
  'The same place and terms, however they are written, are the same search: it counts once more, and `alreadyOnRecord` and `before` say that it was made. Research scope holds as for a finding. For an item of a re-check list use report_recheck.',
  'Example: {"personId":"given-surname-1850","where":"Tarrow County marriage index, 1840 to 1870","url":"https://example.org/marriages","terms":"Ada Rowan, Rowen, 1868 to 1875","result":"nothing","coverage":"every result","questions":["marriage"],"note":"The years 1871 and 1872 are missing."}',
  '',
  'list_weak_points: what on a page needs a source, the most important first (who they are and whose child, the dates, the life). `why`: "records-disagree" (another value is on record, in `rivals`, and nobody has settled it), "quote-not-found" (the words quoted were not on the page they were said to be from), "no-source", "weak-source" (only an online tree, tradition, an index entry, an encyclopaedia or somebody\'s word), "not-named" (nobody has said which source is for it; one in `maybeIn`, cited on the page as a whole, may be: read it, then cite it by its number). `wouldSettle` says what kind of record would do; it does not say that one exists. `searchedFor`: what was looked for already.',
  '`fix` is a change of update_person for that statement: put it in `changes`, and your source in `sources` with the `ref` "found" (`howToFix` has the whole call). There is none while a change of it waits (`changeWaiting`), or where the branch is closed.',
  AS_IT_STANDS,
].join('\n');

export const reportSearchTool: ToolDefinition = {
  name: 'report_search',
  title: 'Report a search that found nothing',
  readOnly: false,
  help: 'searches',
  sourced: { by: 'none', why: 'it says where somebody looked and that nothing new was there: the place searched is its source, and it states nothing about the family' },
  description:
    'Record that you looked for a person somewhere and found nothing, or only what the record already has, so that nobody repeats it. One call for each place and set of terms; kept at once, without review. ' +
    'Never for something you found: that goes to update_person with its source. Arguments: get_help {"topic": "searches"}.',
  inputSchema: object(
    {
      personId: PERSON_ID('Whom.'),
      where: { type: 'string', maxLength: WHERE_MAX, description: 'The archive, site or index, with its years.' },
      url: { type: 'string', maxLength: MAX_ADDRESS, description: 'Its address. Not opened.' },
      terms: { type: 'string', maxLength: TERMS_MAX, description: 'Names and spellings, years, places tried.' },
      result: { type: 'string', maxLength: 20, description: '"nothing", or "nothing new" (only what the record has already).' },
      date: { type: 'string', maxLength: 10, description: 'yyyy-mm-dd. Default today.' },
      coverage: { type: 'string', enum: [...COVERAGE], description: 'How far you looked.' },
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
