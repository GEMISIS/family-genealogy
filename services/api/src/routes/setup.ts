/**
 * The first-sign-in setup ("Is this you?", then the member's own details, picture and life), the
 * member's own story afterwards, and the administrators' side of both.
 *
 * `/api/setup/*` are the only data routes open to any account whose identity is not settled, and
 * they show nothing of the family beyond what "Is this you?" needs: a name, a birth year and the
 * parents' names of at most three people who match what the member typed about themselves.
 * `/api/me/story/*` need a settled identity, or a request about it that waits for an administrator (the router's `WAITING`).
 */
import { SetupError } from '../core/setup';
import { StoryError } from '../core/story';
import { identitySettled } from '../core/profile';
import { AccessError, linkAccount } from '../core/accounts';
import { isId, isSub } from '../core/validate';
import { isWaiting } from '../core/waiting';
import type { HttpRes } from '../http';
import { error, json, readJsonBody } from '../http';
import { saveAccount } from './me';
import type { Route } from './types';
import { adminOnly, signedIn } from './types';

async function answering(run: () => Promise<HttpRes>): Promise<HttpRes> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof SetupError && e.extra) return json(e.status, { error: e.code, message: e.message, ...e.extra });
    if (e instanceof SetupError || e instanceof StoryError || e instanceof AccessError) return error(e.status, e.code, e.message);
    throw e;
  }
}
const ok = { ok: true };
/** 202 when what was asked waits for an administrator, as the profile routes answer. */
const sent = (r: { waiting: boolean }): HttpRes => json(r.waiting ? 202 : 200, r);

export const setupRoutes: Route[] = [
  // --- the setup ------------------------------------------------------------------------------------
  // (a claim that waits though its account may link itself is carried out here: the member has said it, and asks what came
  // of it. Asked twice at once it is carried out once.)
  signedIn('GET', '/api/setup', ({ user, deps }) => answering(async () => json(200, await deps.setup.visit(user)))),
  // (a) "Is this you?" about the person the account arrived tied to: {confirm: true | false}
  signedIn('POST', '/api/setup/identity', ({ req, user, deps }) => answering(async () => {
    const now = await deps.setup.confirmIdentity(user, readJsonBody(req));
    // (consent they gave before opens their branch from here on)
    deps.research.invalidate();
    return json(200, now);
  })),
  // (b) an unlinked account says who it is: {name, birthSurname?, born, parentName?} → at most three candidates
  signedIn('POST', '/api/setup/identity/search', ({ req, user, deps }) => answering(async () => json(200, await deps.setup.findMe(user, readJsonBody(req))))),
  // (b) "Yes, this is me": {ref}
  signedIn('POST', '/api/setup/identity/claim', ({ req, user, deps }) => answering(async () => json(200, await deps.setup.claim(user, readJsonBody(req))))),
  // (c) nobody matched, so they add themselves through a relative (core/joining.ts):
  // {relation: "parent" | "spouse" | "grandparent" | "uncle-aunt", name, born?, parentName?} → at most three people
  signedIn('POST', '/api/setup/relative/search', ({ req, user, deps }) => answering(async () => json(200, await deps.setup.findRelative(user, readJsonBody(req))))),
  // {ref} → {choice, relative, parents, sides}: who may be the parent in between
  signedIn('POST', '/api/setup/relative/choose', ({ req, user, deps }) => answering(async () => json(200, await deps.setup.chooseRelative(user, readJsonBody(req))))),
  // {choice, name, born?, birthSurname?, sex?, parent?: {ref} | {name, sex?, living?, side?}, allowDuplicate?: true} → the status
  // (409 namesake_exists {candidates}: "Is one of these you?", with handles for the claim above)
  signedIn('POST', '/api/setup/relative/join', ({ req, user, deps }) => answering(async () => json(200, await deps.setup.join(user, readJsonBody(req))))),
  // (d) they cannot name anybody: {name, birthSurname?, born?, parents?, spouse?, relation}
  signedIn('POST', '/api/setup/identity/request', ({ req, user, deps }) => answering(async () => json(200, await deps.setup.requestPerson(user, readJsonBody(req))))),
  // (e) an administrator who is not in the tree adds themselves: {name, born?, birthSurname?, sex?, allowDuplicate?: true}
  // (409 namesake_exists {candidates} while one of that name is in the record)
  adminOnly('POST', '/api/setup/identity/add', ({ req, user, deps }) => answering(async () => json(200, await deps.setup.addSelf(user, readJsonBody(req))))),
  // the steps after identity: {step: "details" | "picture" | "life", action: "done" | "skip"}
  signedIn('POST', '/api/setup/step', ({ req, user, deps }) => answering(async () => json(200, await deps.setup.step(user, readJsonBody(req))))),
  // "May relatives research your branch of the family?": {consent: true} switches research consent on through
  // the account page's own path (saveAccount); {consent: false} ("Not now") leaves it off and keeps when it was answered
  signedIn('POST', '/api/setup/research', ({ req, user, deps }) =>
    answering(async () => {
      const consent = readJsonBody(req).consent;
      if (typeof consent !== 'boolean') return error(400, 'invalid_input', 'Answer with {consent: true} or {consent: false}.');
      if (!consent) return json(200, await deps.setup.declineResearch(user));
      if (!identitySettled(await deps.profiles.get(user.sub, { fresh: true })) && !(await isWaiting(deps.db, user.sub))) return error(409, 'identity_required', 'Settle who you are first.');
      const saved = await saveAccount(deps, user, {}, true);
      if (!saved.ok) return saved.res;
      deps.forgetUser(user.sub);
      return json(200, await deps.setup.status(user));
    }),
  ),

  // --- the member's own story (in the setup and later from the account page) ---------------------------
  signedIn('GET', '/api/me/story', ({ user, deps }) => answering(async () => json(200, await deps.story.get(user)))),
  signedIn('POST', '/api/me/story/events', ({ req, user, deps }) => answering(async () => json(200, { event: await deps.story.addEvent(user, readJsonBody(req)) }))),
  signedIn('PATCH', '/api/me/story/events/:id', ({ req, params, user, deps }) => answering(async () => sent(await deps.story.updateEvent(user, params.id, readJsonBody(req))))),
  signedIn('DELETE', '/api/me/story/events/:id', ({ params, user, deps }) =>
    answering(async () => {
      const { waiting } = await deps.story.removeEvent(user, params.id);
      return sent({ ...ok, waiting });
    }),
  ),
  signedIn('POST', '/api/me/story/pictures', ({ req, user, deps }) => answering(async () => json(200, { picture: await deps.story.addPicture(user, readJsonBody(req)) }))),
  signedIn('PATCH', '/api/me/story/pictures/:id', ({ req, params, user, deps }) => answering(async () => sent(await deps.story.updatePicture(user, params.id, readJsonBody(req))))),
  signedIn('DELETE', '/api/me/story/pictures/:id', ({ params, user, deps }) =>
    answering(async () => {
      const { waiting } = await deps.story.removePicture(user, params.id);
      return sent({ ...ok, waiting });
    }),
  ),
  // a picture a member added: to its contributor and administrators always, to everyone once approved
  signedIn('GET', '/api/story/pictures/:id/file', async ({ req, params, user, deps }) => {
    const url = await deps.story.pictureUrl(user, params.id, req.query.avatar === '1');
    if (url === null) return error(404, 'not_found');
    if (url === 'forbidden') return error(403, 'forbidden');
    return { status: 302, headers: { location: url, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } };
  }),

  // --- administrators ---------------------------------------------------------------------------------
  // what happened that an administrator should look at (shown on the admin pages; nothing is emailed)
  adminOnly('GET', '/api/admin/notices', async ({ deps }) => json(200, { notices: await deps.setup.notices() })),
  adminOnly('POST', '/api/admin/notices/:id/dismiss', async ({ params, deps }) => {
    if (!isId(params.id)) return error(404, 'not_found');
    await deps.setup.dismissNotice(params.id);
    return json(200, ok);
  }),
  // links members made themselves (to confirm or undo) and requests from people who are not in the tree,
  // each request with `candidates`: the entries already in the record it may be about (at most ten); fifty requests at
  // a time, `?after=<more>` for the next ones
  adminOnly('GET', '/api/admin/identity', async ({ req, deps }) => {
    const after = req.query.after;
    if (after !== undefined && after !== '' && !isId(after)) return error(400, 'bad_request');
    return json(200, await deps.setup.identityQueue(after || undefined));
  }),
  // {decision: "approve", person: {name, …}, parents?: [ids], allowDuplicate?: true} | {decision: "approve", existingPersonId} | {decision: "decline", note?}
  // (making a person while one of the same full name is in the record: 409 namesake_exists {candidates} unless allowDuplicate)
  adminOnly('POST', '/api/admin/identity/requests/:id/decision', ({ req, params, user, deps }) => answering(async () => {
    const decided = await deps.setup.decideRequest(user, params.id, readJsonBody(req));
    deps.research.invalidate();
    return json(200, decided);
  })),
  // confirms a link a member made themselves: from then on their consent can open their branch
  adminOnly('POST', '/api/admin/users/:sub/link/confirm', ({ params, user, deps }) => answering(async () => {
    if (!isSub(params.sub)) return error(404, 'not_found');
    return json(200, { ok: true, ...(await linkAccount(deps, user, params.sub, { confirm: true })) });
  })),
  // members' own entries and pictures waiting to be looked at: ?status=pending|approved|declined
  adminOnly('GET', '/api/admin/contributions', async ({ req, deps }) => json(200, { contributions: await deps.story.queue(req.query.status ?? 'pending') })),
  // {decision: "approve" | "decline", note?}: the whole contribution in one action
  adminOnly('POST', '/api/admin/contributions/:id/decision', ({ req, params, user, deps }) => answering(async () => json(200, await deps.story.decide(user, params.id, readJsonBody(req))))),
];
