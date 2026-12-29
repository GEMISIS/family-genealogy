/** `list_weak_points`: what on one person's page most needs a source, with the change that would give it one (core/weak.ts). */
import type { WeakPoint } from '../core/weak';
import { WEAK_CODES, WOULD_SETTLE, weakPoints } from '../core/weak';
import { resolvePerson } from './args';
import { SCOPE_EXPLANATION } from './person';
import { searchCount } from './searches';
import { PERSON_ID, ToolError, lean, object, ref, shorten } from './shared';
import type { ToolContext, ToolDefinition } from './shared';

const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 40;

async function run(args: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, unknown>> {
  const snap = await ctx.deps.tree.get();
  const id = resolvePerson(ctx, snap, args.id, 'id');
  // (the page as whoever's changes these would be reads it: mcp/update.ts)
  const found = await weakPoints(ctx.deps, ctx.user.assistantAdmin ? { ...ctx.user, isAdmin: true } : ctx.user, id);
  if (!found) throw new ToolError('No person with that id. Use search_people to find ids.');
  const limit = (args.limit as number | undefined) ?? DEFAULT_LIMIT, offset = (args.offset as number | undefined) ?? 0;
  const scope = await ctx.deps.research.scope(id, { fresh: true });
  const open = id === ctx.user.personId || scope?.open === true;
  const can = open && found.canEdit;
  const all = found.points, shown = all.slice(offset, offset + limit);
  // (a link is about the one at its other end as much: nothing is sent about somebody in a closed branch)
  const shut = new Set<string>();
  for (const { other } of can ? shown : []) if (other && other.id !== ctx.user.personId && !(await ctx.deps.research.scope(other.id))?.open) shut.add(other.id);
  const cited = new Set<number>();
  const view = (p: WeakPoint): Record<string, unknown> => {
    for (const n of [...p.src, ...(p.maybe ?? []).slice(0, 6), ...(p.rivals ?? []).flatMap((r) => r.src)]) cited.add(n);
    return lean({
      statement: p.statement,
      says: shorten(p.says, 200),
      why: p.why,
      src: p.src,
      maybeIn: p.maybe?.slice(0, 6),
      rivals: p.rivals?.map((r) => lean({ says: shorten(r.says, 160), src: r.src })),
      searchedFor: p.searched ? { count: searchCount({ searched: p.searched.searches, last: p.searched.last }), where: p.searched.where } : undefined,
      changeWaiting: p.waiting,
      cannotFix: p.fix && p.other && shut.has(p.other.id) ? `Nobody in the branch of ${p.other.name} has opened it for research.` : undefined,
      fix: can && p.fix && !shut.has(p.other?.id ?? '') ? { ...p.fix, sources: [{ ref: 'found' }] } : undefined,
    });
  };
  const points = shown.map(view);
  const counts = Object.fromEntries(WEAK_CODES.map((c) => [c, all.filter((p) => p.why.some((w) => w.code === c)).length] as const).filter(([, n]) => n));
  return {
    person: ref(ctx, snap, id),
    total: all.length,
    returned: points.length,
    ...(offset + points.length < all.length ? { more: all.length - offset - points.length, next: `list_weak_points {"id":"${id}","offset":${offset + points.length}}` } : {}),
    counts,
    ...(found.searches ? { searchedBefore: `${searchCount({ searched: found.searches.searches, last: found.searches.last })}: get_person has them` } : {}),
    ...(can
      ? { howToFix: { tool: 'update_person', arguments: { personId: id, summary: 'What you found, in a sentence', sources: [{ ref: 'found', title: 'The record', url: 'https://… (or "citation")', says: 'What it says of this very statement', read: 'record' }], changes: ['the `fix` of each statement this source shows'] }, note: 'A `fix` sends the statement back as it stands, so only the source is added. If the record says something else, change the value in it and say why in `note`. `maybeIn`: a source of the record that says it is cited by its number, {"n": 12}.' } }
      : { cannotUpdate: open ? 'This family member\'s own place in the tree has not been confirmed yet: they can change only their own page.' : SCOPE_EXPLANATION.closed }),
    points,
    ...(points.length ? { wouldSettle: Object.fromEntries([...new Set(shown.map((p) => p.statement))].map((k) => [k, WOULD_SETTLE[k]])) } : {}),
    ...(cited.size ? { sources: Object.fromEntries([...cited].sort((a, b) => a - b).flatMap((n) => { const s = snap.sourceByN.get(n); return s ? [[String(n), shorten(s.title, 100)]] : []; })) } : {}),
    ...(all.length ? {} : { note: 'Every statement on the page names a source of its own that is not a weak one.' }),
  };
}

export const weakPointsTool: ToolDefinition = {
  name: 'list_weak_points',
  title: 'What is weakest on a person\'s page',
  readOnly: true,
  description: 'The statements on one person\'s page that most need a source: none named, only an online tree, an index entry or somebody\'s word, a quotation that was not on its page, or records that disagree. The most important first, each with what kind of record would settle it, what was searched for it, and the update_person change that puts your source on it. More: get_help {"topic": "searches"}.',
  inputSchema: object(
    {
      id: PERSON_ID('Whose page.'),
      limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `How many. Default ${DEFAULT_LIMIT}.` },
      offset: { type: 'integer', minimum: 0, description: 'Skip this many. Default 0.' },
    },
    ['id'],
  ),
  run,
};
