/**
 * "Help wanted" (the action list, taking, notes, reports, proposals) and attachments.
 * Every write is behind sign-in and the CSRF rule like the other write routes; a report is an
 * ordinary suggestion, made by `deps.actions.report` through `deps.suggestions.create`.
 */
import type { Proposal } from '../core/actions';
import { WALLS_DEFAULT_LIMIT, WALLS_MAX_LIMIT, listWalls } from '../core/walls';
import { WALL_VERDICTS } from '../core/types';
import { listAudit } from '../core/audit';
import { intParam } from '../core/validate';
import { error, json, readJsonBody } from '../http';
import { answering } from './suggestions';
import type { Route } from './types';
import { adminOnly, signedIn } from './types';

const noSuchAction = () => error(404, 'not_found', 'That action is not on the list.');

export const actionRoutes: Route[] = [
  signedIn('GET', '/api/actions', async ({ user, deps }) => json(200, await deps.actions.list(user))),

  // a member proposes a new action; an admin approves it before it is listed
  signedIn('POST', '/api/actions', ({ req, user, deps }) => answering(async () => json(200, { proposal: await deps.actions.propose(user, readJsonBody(req)) }))),

  // declared before /api/actions/:id (action ids begin "act-", so the word cannot be one)
  signedIn('GET', '/api/actions/proposals', async ({ user, deps }) => json(200, { proposals: await deps.actions.myProposals(user) })),

  signedIn('GET', '/api/actions/:id', async ({ params, user, deps }) => {
    const detail = await deps.actions.get(user, params.id);
    if (!detail) return noSuchAction();
    // the ends of line this action is about: the wall's file says what has been tried already
    const snap = await deps.tree.get();
    const walls = detail.action.settles.map((p) => snap.wallById.get(p.id)).filter((w) => w !== undefined).map((w) => ({ id: w.id, name: w.name, verdict: w.verdict }));
    return json(200, { ...detail, walls });
  }),

  signedIn('POST', '/api/actions/:id/take', ({ params, user, deps }) => answering(async () => json(200, { action: await deps.actions.take(user, params.id) }))),

  signedIn('POST', '/api/actions/:id/release', ({ params, user, deps }) => answering(async () => json(200, { action: await deps.actions.release(user, params.id) }))),

  signedIn('POST', '/api/actions/:id/notes', ({ req, params, user, deps }) =>
    answering(async () => json(200, { note: await deps.actions.addNote(user, params.id, readJsonBody(req)) })),
  ),

  signedIn('POST', '/api/actions/:id/report', ({ req, params, user, deps }) =>
    answering(async () => json(200, await deps.actions.report(user, params.id, readJsonBody(req), { via: 'web' }))),
  ),

  adminOnly('GET', '/api/admin/actions/proposals', async ({ req, deps }) => {
    const status = req.query.status || 'pending';
    if (status !== 'pending' && status !== 'approved' && status !== 'declined') return error(400, 'bad_request', 'status must be pending, approved or declined.');
    return json(200, { proposals: await deps.actions.listProposals(status as Proposal['status']) });
  }),

  adminOnly('POST', '/api/admin/actions/proposals/:id/decision', ({ req, params, user, deps }) =>
    answering(async () => json(200, { proposal: await deps.actions.decideProposal(user, params.id, readJsonBody(req)) })),
  ),

  adminOnly('POST', '/api/admin/actions/:id/status', ({ req, params, user, deps }) =>
    answering(async () => json(200, { action: await deps.actions.setStatus(user, params.id, readJsonBody(req)) })),
  ),

  adminOnly('PATCH', '/api/admin/actions/:id', ({ req, params, user, deps }) =>
    answering(async () => json(200, { action: await deps.actions.edit(user, params.id, readJsonBody(req)) })),
  ),

  // --- where the trail stops -------------------------------------------------------------------------
  // The list is brief (who, where, verdict, how much has been tried); one wall is the whole file.
  signedIn('GET', '/api/walls', async ({ req, deps }) => {
    const q = req.query;
    if (q.verdict && !(WALL_VERDICTS as readonly string[]).includes(q.verdict)) return error(400, 'bad_request', `verdict must be one of ${WALL_VERDICTS.join(', ')}.`);
    if (q.branch && !/^[A-Za-z0-9_-]{1,80}$/.test(q.branch)) return error(400, 'bad_request', 'A filter value is not valid.');
    if ((q.q ?? '').length > 200) return error(400, 'bad_request', 'The search text is too long.');
    const on = (v: string | undefined) => v === '1' || v === 'true';
    const list = listWalls(await deps.tree.get(), { verdict: q.verdict || undefined, branch: q.branch || undefined, open: on(q.open), stale: on(q.stale), q: q.q, limit: intParam(q.limit, WALLS_DEFAULT_LIMIT, 1, WALLS_MAX_LIMIT), offset: intParam(q.offset, 0, 0, 1_000_000) });
    // (what was reported on the site is counted with what the files log: core/searches.ts)
    const tried = await deps.searches.counts(list.walls.map((w) => w.id));
    return json(200, { ...list, walls: list.walls.map((w) => ({ ...w, searched: tried.get(w.id)?.searched ?? 0, nothing: tried.get(w.id)?.nothing ?? 0 })) });
  }),

  signedIn('GET', '/api/walls/:id', async ({ params, user, deps }) => {
    const detail = await deps.walls.get(user, params.id);
    if (!detail) return error(404, 'not_found', 'There is no end-of-line file for that person.');
    const actions = (await deps.actions.forPerson(user, params.id)).map((a) => ({ id: a.id, title: a.title, kind: a.kind, value: a.value, question: a.question ?? '', cost: a.cost ?? '', time: a.time ?? '', who: a.who ?? '', status: a.state.status }));
    // (the searches reported on the site, beside the file's own log)
    const searches = ((await deps.searches.of(user, params.id))?.searches ?? []).filter((s) => s.from === 'site');
    return json(200, { ...detail, actions, searches });
  }),

  // the result of running a wall's re-check again: an ordinary suggestion carrying wallId
  signedIn('POST', '/api/walls/:id/recheck', ({ req, params, user, deps }) =>
    answering(async () => json(200, { suggestion: await deps.walls.report(user, params.id, readJsonBody(req), { via: 'web' }) })),
  ),

  // --- attachments ---------------------------------------------------------------------------------
  // The file never passes through here: the answer is a presigned PUT into the quarantine prefix, with
  // the type and the exact size signed into it.
  signedIn('POST', '/api/uploads', ({ req, user, deps }) => answering(async () => json(200, { upload: await deps.uploads.create(user, readJsonBody(req)) }))),

  // Only the uploader and admins until the suggestion is approved. Always a download link, never a page.
  signedIn('GET', '/api/uploads/:id/file', async ({ params, user, deps }) => {
    const url = await deps.uploads.fileUrl(user, params.id);
    if (url === null) return error(404, 'not_found');
    if (url === 'forbidden') return error(403, 'forbidden');
    return { status: 302, headers: { location: url, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' } };
  }),

  // --- removing for good (admin) ---------------------------------------------------------------------
  // The stored file goes in every version, then the item; the audit trail keeps who, when and why, and
  // none of the content. A reason is required.
  adminOnly('POST', '/api/admin/uploads/:id/remove', ({ req, params, user, deps }) =>
    answering(async () => json(200, { removed: await deps.suggestions.removeAttachment(user, params.id, readJsonBody(req)) })),
  ),

  adminOnly('POST', '/api/admin/suggestions/:id/remove', ({ req, params, user, deps }) =>
    answering(async () => json(200, { removed: await deps.suggestions.remove(user, params.id, readJsonBody(req)) })),
  ),

  adminOnly('GET', '/api/admin/audit', async ({ req, deps }) => json(200, { entries: await listAudit(deps.db, deps.now(), req.query.month) })),
];
