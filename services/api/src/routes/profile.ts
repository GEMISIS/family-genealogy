/**
 * "Edit profile": a person's page as its editor reads it, and a change to it (core/profile-changes.ts).
 * Signed in with identity settled (the router sees to that). Phase 1: only the caller's own page can
 * be changed, and an administrator's change applies to anyone (docs/spec.md, "Edit profile").
 */
import { ProfileError } from '../core/profile-changes';
import { SuggestionError } from '../core/suggestions';
import type { HttpRes } from '../http';
import { error, json, readJsonBody } from '../http';
import type { Route } from './types';
import { signedIn } from './types';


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

  // The changes to the member's page (and their account-less children's) waiting for their answer.
  signedIn('GET', '/api/me/approvals', ({ user, deps }) => profiling(async () => json(200, await deps.profileEdits.approvals(user)))),
  signedIn('POST', '/api/me/approvals/:id', ({ req, params, user, deps }) => profiling(async () => json(200, { change: await deps.profileEdits.answer(user, params.id, readJsonBody(req)) }))),

  // 200 {applied: true, change, profile}: it shows already. 202 {applied: false, change}: it waits for an administrator.
  signedIn('POST', '/api/people/:id/profile/changes', ({ req, params, user, deps }) =>
    profiling(async () => {
      const out = await deps.profileEdits.submit(user, params.id, readJsonBody(req), { via: 'web' });
      return json(out.applied ? 200 : 202, out);
    }),
  ),
];
