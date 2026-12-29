/**
 * "Searched before" on a person's page (core/searches.ts): where they were looked for, a search that found nothing added by
 * hand, and one taken out again. All of it applies at once.
 */
import { ProfileError } from '../core/profile-approvals';
import type { HttpRes } from '../http';
import { error, json, readJsonBody } from '../http';
import type { Route } from './types';
import { signedIn } from './types';

async function answering(run: () => Promise<HttpRes>): Promise<HttpRes> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof ProfileError) return error(e.status, e.code, e.message);
    throw e;
  }
}

export const searchRoutes: Route[] = [
  signedIn('GET', '/api/people/:id/searches', async ({ params, user, deps }) => {
    const trail = await deps.searches.of(user, params.id);
    return trail ? json(200, trail) : error(404, 'not_found', 'That person is not in the record.');
  }),
  signedIn('POST', '/api/people/:id/searches', ({ req, params, user, deps }) => answering(async () => json(200, { applied: true, ...(await deps.searches.report(user, params.id, readJsonBody(req), { via: 'web' })) }))),
  signedIn('DELETE', '/api/searches/:id', ({ params, user, deps }) => answering(async () => json(200, await deps.searches.remove(user, params.id)))),
];
