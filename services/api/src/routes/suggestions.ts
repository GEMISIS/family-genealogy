/** Suggestions from signed-in relatives, and the admin review queue. */
import type { SuggestionStatus } from '../core/suggestions';
import { SUGGESTION_STATUSES, SuggestionError } from '../core/suggestions';
import type { HttpRes } from '../http';
import { error, json, readJsonBody } from '../http';
import { briefById } from '../core/snapshot';
import type { StoryDraft } from '../core/blocks';
import { reviewStory } from '../db/story-writer';
import type { Route } from './types';
import { adminOnly, signedIn } from './types';

/** Runs a service call, turning its refusals into the API's error shape. */
export async function answering(run: () => Promise<HttpRes>): Promise<HttpRes> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof SuggestionError && e.extra) return json(e.status, { error: e.code, message: e.message, ...e.extra });
    if (e instanceof SuggestionError) return error(e.status, e.code, e.message);
    throw e;
  }
}

export const suggestionRoutes: Route[] = [
  signedIn('POST', '/api/suggestions', ({ req, user, deps }) =>
    answering(async () => {
      const suggestion = await deps.suggestions.create(user, readJsonBody(req), { via: 'web' });
      return json(200, { suggestion });
    }),
  ),

  // The sender takes back one of their own that is still waiting (to revise it: withdraw, then send again).
  signedIn('POST', '/api/suggestions/:id/withdraw', ({ params, user, deps }) => answering(async () => json(200, { suggestion: await deps.suggestions.withdraw(user, params.id) }))),
  // the same for a picture tag that is waiting, addressed from the picture
  signedIn('DELETE', '/api/media/:id/tags/pending/:suggestionId', ({ params, user, deps }) =>
    answering(async () => {
      const waiting = await deps.suggestions.pendingTags(params.id, user.sub);
      if (!waiting.some((w) => w.id === params.suggestionId)) return error(404, 'not_found', 'No tag of yours is waiting under that id.');
      await deps.suggestions.withdraw(user, params.suggestionId);
      return json(200, { ok: true });
    }),
  ),

  // Always the caller's own; there is no way to list anyone else's from here.
  signedIn('GET', '/api/suggestions', async ({ user, deps }) => json(200, { suggestions: await deps.suggestions.listMine(user) })),

  adminOnly('GET', '/api/admin/suggestions', async ({ req, deps }) => {
    const status = req.query.status || 'pending';
    if (!(SUGGESTION_STATUSES as readonly string[]).includes(status)) return error(400, 'bad_request', 'status must be pending, approved or rejected.');
    return json(200, { suggestions: await deps.suggestions.listByStatus(status as SuggestionStatus) });
  }),

  // what publishing a chapter draft would change, against the chapter as it stands now
  adminOnly('GET', '/api/admin/suggestions/:id/story-diff', async ({ params, deps }) => {
    const suggestion = await deps.suggestions.get(params.id);
    const proposed = suggestion?.proposed as { story?: StoryDraft; base?: string; newStory?: boolean } | undefined;
    const story = proposed?.story;
    if (!story || typeof story.title !== 'string' || (typeof story.markdown !== 'string' && !Array.isArray((story as { body?: unknown }).body))) return error(404, 'not_found', 'That suggestion carries no chapter.');
    return json(200, await reviewStory(deps.db, { ...proposed, story }, suggestion?.newSources));
  }),

  adminOnly('POST', '/api/admin/suggestions/:id/decision', ({ req, params, user, deps }) =>
    answering(async () => {
      const suggestion = await deps.suggestions.decide(user, params.id, readJsonBody(req));
      // a decision that made (or linked) a person for a picture tag names them, with a small record of them
      const outcome = suggestion.proposed?.outcome;
      const made = (suggestion.proposed?.applied as { made?: unknown[] } | undefined)?.made;
      // (or, for a family link to someone new or a new person on their own, the person the approval made)
      const linked = suggestion.kind === 'profile' && Array.isArray(made) && typeof made[0] === 'string' && (suggestion.profile?.link || suggestion.profile?.key?.startsWith('person:')) ? (made[0] as string) : null;
      const personId = outcome && typeof outcome === 'object' && typeof (outcome as { personId?: unknown }).personId === 'string' ? (outcome as { personId: string }).personId : linked;
      return json(200, { suggestion, ...(personId ? { personId, person: briefById(await deps.tree.get(), personId) } : {}) });
    }),
  ),
];
