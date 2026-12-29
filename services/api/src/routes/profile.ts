/**
 * "Edit profile": a person's page as its editor reads it, and a change to it (core/profile-changes.ts).
 * Signed in with identity settled (the router sees to that). Phase 1: only the caller's own page can
 * be changed, and an administrator's change applies to anyone (docs/spec.md, "Edit profile").
 */
import { ProfileError } from '../core/profile-changes';
import { SuggestionError } from '../core/suggestions';
import type { HttpRes } from '../http';
import { MAX_LONG_BODY_BYTES, error, json, readJsonBody } from '../http';
import type { Route } from './types';
import { adminOnly, signedIn } from './types';


async function profiling(run: () => Promise<HttpRes>): Promise<HttpRes> {
  try {
    return await run();
  } catch (e) {
    if ((e instanceof ProfileError || e instanceof SuggestionError) && e.extra) return json(e.status, { error: e.code, message: e.message, ...e.extra });
    if (e instanceof ProfileError || e instanceof SuggestionError) return error(e.status, e.code, e.message);
    throw e;
  }
}

export const profileRoutes: Route[] = [
  signedIn('GET', '/api/people/:id/profile', ({ params, user, deps }) =>
    profiling(async () => {
      const profile = await deps.profileEdits.get(user, params.id);
      return profile ? json(200, profile) : error(404, 'not_found', 'That person is not in the record.');
    }),
  ),

  // The page's decided changes, newest first: who suggested each, who agreed, who kept or declined it (paged by `cursor`).
  signedIn('GET', '/api/people/:id/profile/history', ({ req, params, user, deps }) =>
    profiling(async () => {
      const out = await deps.profileEdits.history(user, params.id, req.query.cursor);
      return out ? json(200, out) : error(404, 'not_found', 'That person is not in the record.');
    }),
  ),
  // The pages with changes waiting, for the administrators' review page by page.
  adminOnly('GET', '/api/admin/profile-changes/pages', ({ deps }) => profiling(async () => json(200, { pages: await deps.profileEdits.pagesWaiting() }))),
  // Several decisions at once ("Keep all") about changes to pages: each is decided on its own, all-or-nothing, and reported.
  adminOnly('POST', '/api/admin/profile-changes/decisions', ({ req, user, deps }) =>
    profiling(async () => json(200, { results: (await deps.review.decide(user, readJsonBody(req), { profileOnly: true })).results })),
  ),

  // Everything waiting (or the sets that are done), set by set, and what waits on its own by page: `?state=waiting|done`.
  adminOnly('GET', '/api/admin/review/sets', ({ req, deps }) =>
    profiling(async () => {
      const state = req.query.state || 'waiting';
      return state === 'waiting' || state === 'done' ? json(200, { sets: await deps.review.list(state) }) : error(400, 'bad_request', 'state must be waiting or done.');
    }),
  ),
  // The same as the route below, for the administrators: one who is linked to nobody has no member route.
  adminOnly('GET', '/api/admin/review/sets/:id', ({ params, user, deps }) =>
    profiling(async () => {
      const out = await deps.review.one(user, params.id);
      return out ? json(200, out) : error(404, 'not_found', 'There is no such set of changes.');
    }),
  ),
  // What the member's own assistants sent and waits: they keep or decline it themselves, as an administrator may.
  signedIn('GET', '/api/me/assistant-changes', ({ user, deps }) => profiling(async () => json(200, { sets: await deps.review.ofAssistants(user) }))),
  // One set as a diff: all of it for an administrator, else the pieces that wait for the member's own answer, or that their own assistant sent.
  signedIn('GET', '/api/review/sets/:id', ({ params, user, deps }) =>
    profiling(async () => {
      const out = await deps.review.one(user, params.id);
      return out ? json(200, out) : error(404, 'not_found', 'There is no such set of changes.');
    }),
  ),
  // Decisions about pieces of any kind, and `rest`: whatever of a set is left, for whoever sends back the `reading` it came with.
  adminOnly('POST', '/api/admin/review/decisions', ({ req, user, deps }) => profiling(async () => json(200, await deps.review.decide(user, readJsonBody(req))))),
  // The same for the changes waiting for the member's own answer (`rest`: what else of a set waits for them), and for what their own assistants sent.
  signedIn('POST', '/api/me/approvals/decisions', ({ req, user, deps }) => profiling(async () => json(200, { results: await deps.review.answer(user, readJsonBody(req)) }))),

  // The changes to the member's page (and their account-less children's) waiting for their answer.
  signedIn('GET', '/api/me/approvals', ({ user, deps }) => profiling(async () => json(200, await deps.profileEdits.approvals(user)))),
  signedIn('POST', '/api/me/approvals/:id', ({ req, params, user, deps }) => profiling(async () => json(200, { change: await deps.profileEdits.answer(user, params.id, readJsonBody(req)) }))),

  // Someone not on a page yet (docs/spec.md, "Adding people, and ended marriages"): 200 an administrator's, made; 202 a member's, waiting.
  signedIn('POST', '/api/people', ({ req, user, deps }) =>
    profiling(async () => {
      const out = await deps.profileEdits.addPerson(user, readJsonBody(req));
      return json(out.applied ? 200 : 202, out);
    }),
  ),

  // 200 {applied: true, change, profile}: it shows already. 202 {applied: false, change}: it waits for an administrator.
  signedIn('POST', '/api/people/:id/profile/changes', ({ req, params, user, deps }) =>
    profiling(async () => {
      const out = await deps.profileEdits.submit(user, params.id, readJsonBody(req, MAX_LONG_BODY_BYTES), { via: 'web' });
      return json(out.applied ? 200 : 202, out);
    }),
  ),
];
