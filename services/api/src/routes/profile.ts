/**
 * "Edit profile": a person's page as its editor reads it, and a change to it (core/profile-changes.ts).
 * Signed in with identity settled (the router sees to that). Phase 1: only the caller's own page can
 * be changed, and an administrator's change applies to anyone (docs/spec.md, "Edit profile").
 */
import type { DecisionOutcome } from '../core/profile-changes';
import { MAX_BULK, ProfileError, outcomeOfError } from '../core/profile-changes';
import { isPlainObject } from '../core/validate';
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
  // Several decisions at once ("Keep all"): each is decided on its own, all-or-nothing, and reported.
  adminOnly('POST', '/api/admin/profile-changes/decisions', ({ req, user, deps }) =>
    profiling(async () => {
      const body = readJsonBody(req);
      const list = isPlainObject(body) && Array.isArray(body.decisions) ? body.decisions : null;
      if (!list || !list.length || list.length > MAX_BULK) return error(400, 'invalid_decision', `Send {decisions: [{id, decision: "keep" | "decline", note?, acceptCurrent?}]}, 1 to ${MAX_BULK} of them.`);
      const results: DecisionOutcome[] = [];
      for (const d of list) {
        const id = isPlainObject(d) && typeof d.id === 'string' ? d.id : '';
        try {
          const item = await deps.suggestions.get(id);
          if (!item || item.kind !== 'profile') {
            results.push({ id, outcome: 'refused', code: 'not_found', message: 'No such change to a page.' });
            continue;
          }
          const decision = isPlainObject(d) && (d.decision === 'keep' || d.decision === 'approve') ? 'approve' : isPlainObject(d) && (d.decision === 'decline' || d.decision === 'reject') ? 'reject' : null;
          if (!decision) {
            results.push({ id, outcome: 'refused', code: 'invalid_decision', message: 'decision must be "keep" or "decline".' });
            continue;
          }
          const done = await deps.suggestions.decide(user, id, { decision, ...(isPlainObject(d) && typeof d.note === 'string' && d.note ? { note: d.note } : {}), ...(isPlainObject(d) && d.acceptCurrent === true ? { acceptCurrent: true } : {}) });
          results.push({ id, outcome: done.status === 'approved' ? 'applied' : 'declined' });
        } catch (e) {
          results.push(outcomeOfError(id, e));
        }
      }
      return json(200, { results });
    }),
  ),
  // The same for the changes waiting for the member's own answer.
  signedIn('POST', '/api/me/approvals/decisions', ({ req, user, deps }) => profiling(async () => json(200, { results: await deps.profileEdits.answerMany(user, readJsonBody(req)) }))),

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
