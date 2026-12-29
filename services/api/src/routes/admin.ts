/**
 * Admin only: invites, accounts, and the record itself (people, links, sources and their files,
 * citations, hiding and removing, the change log with undo). The review queue is in
 * routes/suggestions.ts.
 *
 * KEY RULE: only an administrator can invite. Every invite route is declared `adminOnly`; the only
 * other way to make, list or revoke one is an administrator's own assistant, once they have allowed
 * their assistants to act as an administrator (mcp/admin.ts: for one named person, ten a day). Both
 * go through core/accounts.ts, as linking and disabling an account do. The only way to register is `POST /api/auth/register` with an unused, unexpired invite (routes/auth.ts). An invite
 * always expires: the admin says after how many days, at most 30. It is for one named person, or for
 * a group (a label and at most 50 places; whoever joins with it is approved by an administrator when
 * they say who they are).
 *
 * Every route here is `adminOnly`: a signed-in member gets 403, an MCP bearer token never reaches
 * `/api/*` at all, and `isAdmin` is never true for a bearer caller.
 */
import { AdminError } from '../core/admin';
import { ADMIN_NAMES_MAX, adminNames, adminPictures, adminSource, adminSources } from '../core/admin-reads';
import { FactAdminError, isFactType } from '../core/fact-admin';
import { AccessError, inviteGroup, inviteLink, invitePerson, inviteView, invites, linkAccount, listAccounts, setAccountDisabled, signOutEverywhere, withdrawInvite } from '../core/accounts';
import { writeAudit } from '../core/audit';
import { GROUP_MAX_USES, linkOf } from '../core/invites';
import { canInviteByEmail, inviteByEmail, sendAgain } from '../core/invitations';
import { sendResetAgain } from '../core/reset-codes';
import { HELP_DAYS, makeHelpLink } from '../core/sign-in-help';
import { endIdTokens } from '../core/session';
import { SOURCES_DEFAULT_LIMIT, SOURCES_MAX_LIMIT } from '../core/snapshot';
import { search } from '../core/tree';
import { SetupError } from '../core/setup';
import { intParam, isPlainObject, isSub } from '../core/validate';
import { PICTURES_DEFAULT_LIMIT, PICTURES_MAX_LIMIT } from '../core/pictures';
import type { HttpReq, HttpRes } from '../http';
import { error, json, readJsonBody } from '../http';
import { AuthError } from '../ports';
import type { Route } from './types';
import { adminOnly } from './types';

/** Runs an admin service call, turning its refusals into the API's error shape. */
async function facting(run: () => Promise<HttpRes>): Promise<HttpRes> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof FactAdminError) return error(e.status, e.code, e.message);
    throw e;
  }
}

async function answering(run: () => Promise<HttpRes>): Promise<HttpRes> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof AccessError) return e.code === 'not_found' ? error(404, 'not_found') : error(e.status, e.code, e.message);
    if (e instanceof AdminError) return error(e.status, e.code, e.message);
    if (e instanceof SetupError) return json(e.status, { error: e.code, message: e.message, ...e.extra });
    throw e;
  }
}

/**
 * Why something is being removed, for the routes that take it optionally: `?reason=` on the address,
 * or `{reason}` as a JSON body (a DELETE may carry either; some clients cannot send a body with one).
 */
function reasonOf(req: HttpReq): { reason?: string } {
  if (typeof req.query.reason === 'string' && req.query.reason) return { reason: req.query.reason };
  if (req.body == null || req.body === '') return {};
  const body = readJsonBody(req);
  return typeof body.reason === 'string' ? { reason: body.reason } : {};
}

/** Ids separated by commas, each once. */
const idList = (v: string | undefined): string[] => [...new Set((v ?? '').split(',').map((w) => w.trim()).filter((w) => w !== '' && w.length <= 200))];

export const adminRoutes: Route[] = [
  adminOnly('GET', '/api/admin/invites', async ({ deps }) => {
    const { list, snap } = await invites(deps);
    // canEmail: the site can send an invitation itself (else its administrators pass links on by hand)
    // an invite that can still be used comes with its code, so that the page can give the link again (`linkOf`: never an emailed one)
    const now = deps.now();
    return json(200, { invites: list.map((i) => { const code = linkOf(i, now); return code ? { ...inviteView(i, snap, now), code } : inviteView(i, snap, now); }), canEmail: await canInviteByEmail(deps) });
  }),

  // An invite is for one named person in the tree, works once, and expires: `expiresDays` is
  // required (1 to 30). There is no permanent invite. `{kind: "group", label, expiresDays, maxUses?}`
  // makes a group invite instead: up to `maxUses` people (1 to 50, 10 when left out) may join with it.
  // The answer is the one time the code leaves the server.
  adminOnly('POST', '/api/admin/invites', ({ req, user, deps }) =>
    answering(async () => {
      const body = readJsonBody(req);
      const answer = async (invite: Awaited<ReturnType<typeof invitePerson>>) => json(200, { invite: { ...inviteView(invite, await deps.tree.get(), deps.now()), code: invite.code } });
      if (body.kind === 'group') {
        for (const k of Object.keys(body)) {
          if (!['kind', 'label', 'expiresDays', 'maxUses'].includes(k)) return error(400, 'invalid_input', 'A group invite takes a name, a number of days and a number of places.');
        }
        return answer(await inviteGroup(deps, user, { label: body.label, expiresDays: body.expiresDays, maxUses: body.maxUses }));
      }
      if (body.kind !== undefined && body.kind !== 'person') return error(400, 'invalid_input', `kind is "person" or "group" (at most ${GROUP_MAX_USES} places).`);
      for (const k of Object.keys(body)) {
        if (k === 'kind') continue;
        if (!['personId', 'label', 'expiresDays', 'livingConfirmed'].includes(k)) return error(400, 'invalid_input', 'An invite takes a person, a note and a number of days. It works once.');
      }
      return answer(await invitePerson(deps, user, { personId: body.personId, label: body.label, expiresDays: body.expiresDays, livingConfirmed: body.livingConfirmed }));
    }),
  ),

  // The site emails the invitation itself (core/invitations.ts): {personId, email, expiresDays, message?, label?, livingConfirmed?}. Neither
  // this answer nor any other has the link. No assistant gets here: a bearer token never reaches /api/admin.
  adminOnly('POST', '/api/admin/invites/email', ({ req, user, deps }) =>
    answering(async () => {
      const body = readJsonBody(req);
      for (const k of Object.keys(body)) if (!['personId', 'email', 'expiresDays', 'message', 'label', 'livingConfirmed'].includes(k)) return error(400, 'invalid_input', 'An invitation takes a person, their email address, a number of days, and a few words of your own.');
      const invite = await inviteByEmail(deps, user, body);
      return json(200, { invite: inviteView(invite, await deps.tree.get(), deps.now()) });
    }),
  ),
  // Sends it again: {message?}. A new link, and the one before stops working.
  adminOnly('POST', '/api/admin/invites/:id/send', ({ req, params, user, deps }) =>
    answering(async () => json(200, { invite: inviteView(await sendAgain(deps, user, params.id, { message: readJsonBody(req).message }), await deps.tree.get(), deps.now()) })),
  ),

  // The link of an invite an assistant made before codes were kept (migration 024): it was given to nobody. Each time a new one, and the one before stops working.
  // (One made since is listed with its code, like any other: the page copies its link and does not ask here.)
  adminOnly('POST', '/api/admin/invites/:id/link', ({ params, user, deps }) =>
    answering(async () => {
      const invite = await inviteLink(deps, user, params.id);
      return json(200, { invite: { ...inviteView(invite, await deps.tree.get(), deps.now()), code: invite.code } });
    }),
  ),

  adminOnly('DELETE', '/api/admin/invites/:id', ({ params, user, deps }) =>
    answering(async () => {
      await withdrawInvite(deps, user, params.id);
      return json(200, { ok: true });
    }),
  ),

  // One row per account (every account belongs to a person), with what the identity provider says of it.
  adminOnly('GET', '/api/admin/users', async ({ deps }) => json(200, await listAccounts(deps))),

  // Accounts that are not linked to a person yet (made directly in the user pool): they see no
  // family data until one of these is linked with POST /api/admin/users/{sub}/link {set}.
  adminOnly('GET', '/api/admin/users/unlinked', async ({ deps }) => {
    const [accounts, users] = await Promise.all([deps.profiles.list(), deps.auth.listUsers({ limit: 2000 })]);
    const identity = new Map(users.map((u) => [u.sub, u]));
    return json(
      200,
      accounts
        .filter((p) => p.status === 'unlinked')
        .map((p) => {
          const u = identity.get(p.sub);
          return { sub: p.sub, email: p.email ?? '', name: `${p.givenName ?? ''} ${p.familyName ?? ''}`.trim(), isAdmin: u ? u.isAdmin : p.role === 'admin', created: p.created ?? '', lastSeenAt: p.lastSeenAt ?? null, suggestedPersonId: u?.personId ?? null };
        }),
    );
  }),

  // Admin rights are membership of the `admins` group of the user pool, and that group is what this
  // changes: never just the table. (Changing it in the Cognito console does the same; either way the
  // account has it at its next token refresh at the latest.) The last admin cannot be unmade here.
  adminOnly('POST', '/api/admin/users/:sub/admin', async ({ req, params, user, deps }) => {
    const body = readJsonBody(req);
    if (!isSub(params.sub)) return error(404, 'not_found');
    if (typeof body.isAdmin !== 'boolean') return error(400, 'invalid_input', 'isAdmin must be true or false.');
    if (!body.isAdmin) {
      const admins = (await deps.auth.listUsers({ limit: 2000 })).filter((u) => u.isAdmin && u.enabled);
      if (admins.length <= 1 && admins.some((u) => u.sub === params.sub)) return error(409, 'last_admin', 'This is the only administrator. Make someone else an administrator first.');
    }
    if (params.sub === user.sub) return error(400, 'cannot_change_self', 'You cannot change your own admin rights.');
    const target = await deps.auth.getUser(params.sub);
    if (!target) return error(404, 'not_found');
    try {
      await deps.auth.setAdmin(params.sub, body.isAdmin);
    } catch (e) {
      if (e instanceof AuthError) return error(404, 'not_found');
      throw e;
    }
    // Tokens issued before now carry the old groups: they are refused, and the next renewal brings the new ones. The rights the account's
    // assistants were given go when the role does, and once more when it is given: a new administrator starts with none.
    if (!body.isAdmin || !target.isAdmin) await deps.tokens.clearAdminRights(params.sub);
    await endIdTokens(deps.kv, params.sub, deps.now());
    await deps.profiles.patch(params.sub, { role: body.isAdmin ? 'admin' : 'member' });
    deps.forgetUser(params.sub);
    await writeAudit(deps.db, deps.now(), user, { action: 'role-changed', target: params.sub, reason: '', detail: { admin: body.isAdmin } });
    deps.log('admin_changed', { target: params.sub, isAdmin: body.isAdmin, by: user.sub });
    // the account holder hears of it, when it was a change
    if (target.isAdmin !== body.isAdmin) await deps.notices.send(target.email, { kind: body.isAdmin ? 'admin-granted' : 'admin-removed' });
    return json(200, { ok: true });
  }),

  // Who an account is in the tree is an administrator's decision: the invite sets it at registration
  // (or `custom:person_id` in the user pool, for an account made there), and this changes it.
  //   {set: "<personId>"}  links or re-links the account to that person: someone living, not a child,
  //                        who has no account (`409 person_taken`). An unlinked account becomes active.
  //   {unlink: true}       (or the older {confirm: false}) takes the person away: the account is
  //                        unlinked, its research consent is off, and it sees no family data.
  //   {confirm: true}      a link the member made themselves becomes an administrator's.
  //   {add: {person: {name, …}, parents?: [ids], allowDuplicate?: true}, personId}
  //                        a member who linked themselves to `personId` is somebody the record does not have: adds them and
  //                        moves the link (`409 namesake_exists` {candidates} as for a request to be added).
  // `personId` (with set: `from`) is who the page showed the account linked to, and `unconfirmed: true` that the link was
  // the member's own: `409 link_changed` when it is not so any more. Taken from such a link, all they added that no
  // administrator has approved goes with them, and `left` says what stays: {personId, onPage, changes}.
  adminOnly('POST', '/api/admin/users/:sub/link', ({ req, params, user, deps }) =>
    answering(async () => {
      const body = readJsonBody(req);
      if (body.set !== undefined) {
        if (body.confirm !== undefined || body.unlink !== undefined || body.personId !== undefined) return error(400, 'invalid_input', 'Send one of set, unlink or confirm.');
        return json(200, { ok: true, ...(await linkAccount(deps, user, params.sub, { set: body.set, livingConfirmed: body.livingConfirmed, from: body.from, unconfirmed: body.unconfirmed === true })) });
      }
      if (isPlainObject(body.add)) return json(200, { ok: true, ...(await linkAccount(deps, user, params.sub, { add: body.add, personId: body.personId })) });
      const unlink = body.unlink === true || body.confirm === false;
      if (!unlink && body.confirm !== true) return error(400, 'invalid_input', 'Send one of set, unlink or confirm.');
      return json(200, { ok: true, ...(await linkAccount(deps, user, params.sub, { ...(unlink ? { unlink: true as const, unconfirmed: body.unconfirmed === true } : { confirm: true as const }), personId: body.personId })) });
    }),
  ),

  // "Help them sign in again": for a member who lost their phone, or who signs in with emailed codes and
  // forgot their password. Removes every second factor and signs the member out everywhere.
  // Where codes are emailed they are the second factor from here on, and one email tells the member what to do, with a link
  // for choosing a new password (core/sign-in-help.ts); `sent`: whether that email went out (if not, this can be done again).
  // Where they are not, the next sign-in, with the password, starts enrolment again, and until they
  // enrol the password alone opens enrolment.
  // Their assistants and personal tokens go as well unless `assistants` is false, and the email says which it was.
  // Either way: check that the request really comes from the member before doing this.
  adminOnly('POST', '/api/admin/users/:sub/mfa-reset', async ({ req, params, user, deps }) => {
    const { assistants: tick } = readJsonBody(req);
    if (!isSub(params.sub)) return error(404, 'not_found');
    if (tick !== undefined && typeof tick !== 'boolean') return error(400, 'invalid_input', 'assistants must be true or false.');
    const assistants = tick !== false;
    if (params.sub === user.sub) return error(400, 'cannot_change_self', 'You cannot reset your own two-factor sign-in. Ask another admin.');
    const target = await deps.auth.getUser(params.sub);
    if (!target) return error(404, 'not_found');
    try {
      await deps.auth.resetMfa(params.sub);
    } catch (e) {
      if (e instanceof AuthError && e.code === 'no_factor') return error(502, 'no_code', 'That could not be done just now. Nothing was changed: try again in a little while.');
      if (e instanceof AuthError) return error(404, 'not_found');
      throw e;
    }
    const nowMs = deps.now();
    // ID tokens issued before now stop being accepted; who and when stay on the profile
    await endIdTokens(deps.kv, params.sub, nowMs);
    await deps.profiles.patch(params.sub, { mfa: null, mfaSetAt: null, mfaResetAt: new Date(nowMs).toISOString(), mfaResetBy: user.sub });
    deps.forgetUser(params.sub);
    if (assistants) await deps.tokens.revokeAllForUser(params.sub);
    await writeAudit(deps.db, nowMs, user, { action: 'two-factor-reset', target: params.sub, reason: '', detail: { assistants } });
    deps.log('mfa_reset', { target: params.sub, by: user.sub });
    // ("Forgot your password?" sent them nothing while their mailbox was the second step: they may ask again at once)
    await sendResetAgain(deps, target.email);
    // until they enrol again the password alone opens enrolment: the holder must know at once
    const sent = await deps.notices.send(target.email, deps.config.emailCodes ? { kind: 'sign-in-help', link: await makeHelpLink(deps, params.sub), days: HELP_DAYS, assistants } : { kind: 'second-step-reset', assistants });
    return json(200, { ok: true, sent });
  }),

  // "Sign out everywhere" for a member (a lost laptop, say): every browser at once and, unless `assistants` is false,
  // every assistant and personal token. The account itself stays as it is: they sign in again as usual.
  adminOnly('POST', '/api/admin/users/:sub/sign-out', async ({ req, params, user, deps }) => {
    const { assistants } = readJsonBody(req);
    if (!isSub(params.sub)) return error(404, 'not_found');
    if (assistants !== undefined && typeof assistants !== 'boolean') return error(400, 'invalid_input', 'assistants must be true or false.');
    if (params.sub === user.sub) return error(400, 'cannot_change_self', 'Sign yourself out everywhere on your own account page.');
    if ((await deps.profiles.get(params.sub, { fresh: true })).exists !== true) return error(404, 'not_found');
    await signOutEverywhere(deps, user, params.sub, assistants !== false);
    await deps.notices.toAccount(params.sub, { kind: 'signed-out-by-admin', assistants: assistants !== false });
    return json(200, { ok: true });
  }),

  // Disabling ends the account's sessions and agent tokens at once; the person row stays.
  adminOnly('POST', '/api/admin/users/:sub/disable', ({ req, params, user, deps }) =>
    answering(async () => {
      const body = readJsonBody(req);
      if (!isSub(params.sub)) return error(404, 'not_found');
      if (typeof body.disabled !== 'boolean') return error(400, 'invalid_input', 'disabled must be true or false.');
      await setAccountDisabled(deps, user, params.sub, body.disabled, body.reason);
      return json(200, { ok: true });
    }),
  ),

  // --- what the admin pages name and read by id (core/admin-reads.ts) -------------------------------------
  // The people and pictures a list or the change log mentions, hidden ones included: {people, pictures, branches}.
  adminOnly('GET', '/api/admin/names', async ({ req, deps }) => {
    const people = idList(req.query.people);
    const pictures = idList(req.query.pictures);
    if (people.length > ADMIN_NAMES_MAX || pictures.length > ADMIN_NAMES_MAX) return error(400, 'bad_request', `At most ${ADMIN_NAMES_MAX} people and ${ADMIN_NAMES_MAX} pictures at a time.`);
    return json(200, await adminNames(deps.db, await deps.tree.get(), people, pictures));
  }),
  // The member routes `/api/pictures`, `/api/sources` and `/api/sources/:n`, for an administrator linked to nobody.
  adminOnly('GET', '/api/admin/pictures', async ({ req, deps }) => {
    const q = (req.query.q ?? '').trim();
    if (q.length > 200) return error(400, 'bad_request', 'The search text is too long.');
    const ids = req.query.ids === undefined ? null : idList(req.query.ids);
    if (ids && ids.length > PICTURES_MAX_LIMIT) return error(400, 'bad_request', `At most ${PICTURES_MAX_LIMIT} pictures at a time.`);
    return json(200, adminPictures(await deps.tree.get(), { q, ids, limit: intParam(req.query.limit, PICTURES_DEFAULT_LIMIT, 1, PICTURES_MAX_LIMIT), offset: intParam(req.query.offset, 0, 0, 999_999_999) }));
  }),
  adminOnly('GET', '/api/admin/sources', async ({ req, deps }) => {
    const q = req.query.q ?? '';
    if (q.length > 200) return error(400, 'bad_request', 'The search text is too long.');
    return json(200, adminSources(await deps.tree.get(), { q, limit: intParam(req.query.limit, SOURCES_DEFAULT_LIMIT, 1, SOURCES_MAX_LIMIT), offset: intParam(req.query.offset, 0, 0, 10_000_000) }));
  }),
  adminOnly('GET', '/api/admin/sources/:n', async ({ params, deps }) => {
    const found = /^\d{1,7}$/.test(params.n ?? '') ? await adminSource(deps.db, await deps.tree.get(), Number(params.n)) : null;
    return found ? json(200, found) : error(404, 'not_found', 'That source is not in the record.');
  }),

  // --- the record: people ------------------------------------------------------------------------------
  // GET: the whole record with what members do not see (hidden marks, link grades, the account).
  // people by name, for the admin's own pickers (linking an account works before the admin is linked)
  adminOnly('GET', '/api/admin/people', async ({ req, deps }) => {
    if ((req.query.q ?? '').length > 200) return error(400, 'bad_request', 'The search text is too long.');
    const snap = await deps.tree.get();
    const found = search(snap.index, { q: req.query.q, order: 'name', limit: intParam(req.query.limit, 20, 1, 100), offset: 0 });
    return json(200, { total: found.total, people: found.people.map((p) => ({ id: p.id, name: p.name, years: p.years ?? '', rel: p.rel ?? '', living: p.living === 1, minor: p.minor === 1, died: p.died !== undefined })) });
  }),
  adminOnly('GET', '/api/admin/people/:id', async ({ params, deps }) => {
    const found = await deps.admin.getPerson(params.id);
    return found ? json(200, found) : error(404, 'not_found');
  }),
  adminOnly('POST', '/api/admin/people', ({ req, user, deps }) => answering(async () => json(200, { person: await deps.admin.createPerson(user, readJsonBody(req)) }))),
  // {fields} and/or {names}; a part of born, died or buried sent as null is cleared ({fields: {born: {p: null}}} keeps the date)
  adminOnly('PATCH', '/api/admin/people/:id', ({ req, params, user, deps }) =>
    answering(async () => {
      const person = await deps.admin.editPerson(user, params.id, readJsonBody(req));
      return json(200, { person, names: await deps.admin.personNames(params.id) });
    }),
  ),
  // merges this row into `{into}`: its links, events, citations and pictures move, then the row goes
  adminOnly('POST', '/api/admin/people/:id/merge', ({ req, params, user, deps }) => answering(async () => json(200, { merged: await deps.admin.mergePeople(user, params.id, readJsonBody(req)) }))),

  // --- journeys ------------------------------------------------------------------------------------------
  // The journeys as they are written (hidden ones included), and writing them: {journey: {…}}.
  adminOnly('GET', '/api/admin/journeys', async ({ deps }) => json(200, { journeys: await deps.admin.listJourneys() })),
  adminOnly('GET', '/api/admin/journeys/:id', async ({ params, deps }) => {
    const found = await deps.admin.getJourney(params.id);
    return found ? json(200, { journey: found }) : error(404, 'not_found');
  }),
  adminOnly('POST', '/api/admin/journeys', ({ req, user, deps }) => answering(async () => json(200, { journey: await deps.admin.createJourney(user, readJsonBody(req)) }))),
  adminOnly('PATCH', '/api/admin/journeys/:id', ({ req, params, user, deps }) => answering(async () => json(200, { journey: await deps.admin.editJourney(user, params.id, readJsonBody(req)) }))),
  // merges this journey into `{into}`: travellers, sources, pictures, places to visit and chapters are joined, then it goes
  adminOnly('POST', '/api/admin/journeys/:id/merge', ({ req, params, user, deps }) => answering(async () => json(200, { merged: await deps.admin.mergeJourneys(user, params.id, readJsonBody(req)) }))),

  // --- structured records: work, milestones, organisations, conflicts, battles, service, names, … ------------
  // :type is one of occupation, milestone, organization, repository, conflict, side, battle, service,
  // service-battle, name, enslaved, alternate, association. Bodies carry the record as {fact: {…}}.
  adminOnly('GET', '/api/admin/facts/:type', ({ req, params, deps }) =>
    facting(async () => (isFactType(params.type) ? json(200, await deps.facts.list(params.type, { person: req.query.person || undefined, limit: intParam(req.query.limit, 100, 1, 500), offset: intParam(req.query.offset, 0, 0, 10_000_000) })) : error(404, 'not_found'))),
  ),
  adminOnly('GET', '/api/admin/facts/:type/:id', ({ params, deps }) =>
    facting(async () => {
      const found = isFactType(params.type) ? await deps.facts.get(params.type, params.id) : null;
      return found ? json(200, { fact: found }) : error(404, 'not_found');
    }),
  ),
  adminOnly('POST', '/api/admin/facts/:type', ({ req, params, user, deps }) => facting(async () => (isFactType(params.type) ? json(200, { fact: await deps.facts.create(user, params.type, readJsonBody(req)) }) : error(404, 'not_found')))),
  adminOnly('PATCH', '/api/admin/facts/:type/:id', ({ req, params, user, deps }) => facting(async () => (isFactType(params.type) ? json(200, { fact: await deps.facts.edit(user, params.type, params.id, readJsonBody(req)) }) : error(404, 'not_found')))),
  adminOnly('POST', '/api/admin/facts/:type/:id/delete', ({ req, params, user, deps }) => facting(async () => (isFactType(params.type) ? json(200, { deleted: await deps.facts.remove(user, params.type, params.id, readJsonBody(req)) }) : error(404, 'not_found')))),

  // --- parent links and partnerships ---------------------------------------------------------------------
  // with `limit`, `offset` or `list`, a page of each list (or of one): without, the first 2000 of each, as before
  adminOnly('GET', '/api/admin/links/unsourced', async ({ req, deps }) => {
    const q = req.query;
    if (q.limit === undefined && q.offset === undefined && q.list === undefined) return json(200, await deps.admin.unsourcedLinks());
    if (q.list !== undefined && q.list !== 'parentLinks' && q.list !== 'partnerships') return error(400, 'bad_request', 'list must be parentLinks or partnerships.');
    return json(200, await deps.admin.unsourcedLinks({ limit: intParam(q.limit, 100, 1, 200), offset: intParam(q.offset, 0, 0, 10_000_000), list: q.list }));
  }),
  adminOnly('POST', '/api/admin/links', ({ req, user, deps }) => answering(async () => json(200, { link: await deps.admin.putLink(user, readJsonBody(req)) }))),
  adminOnly('PATCH', '/api/admin/links/:child/:parent', ({ req, params, user, deps }) =>
    answering(async () => json(200, { link: await deps.admin.putLink(user, readJsonBody(req), { childId: params.child, parentId: params.parent }) })),
  ),
  adminOnly('DELETE', '/api/admin/links/:child/:parent', ({ req, params, user, deps }) =>
    answering(async () => {
      await deps.admin.deleteLink(user, params.child, params.parent, reasonOf(req));
      return json(200, { ok: true });
    }),
  ),
  adminOnly('POST', '/api/admin/partnerships', ({ req, user, deps }) => answering(async () => json(200, { partnership: await deps.admin.putPartnership(user, readJsonBody(req)) }))),
  adminOnly('PATCH', '/api/admin/partnerships/:id', ({ req, params, user, deps }) => answering(async () => json(200, { partnership: await deps.admin.putPartnership(user, readJsonBody(req), params.id) }))),
  adminOnly('DELETE', '/api/admin/partnerships/:id', ({ req, params, user, deps }) =>
    answering(async () => {
      await deps.admin.deletePartnership(user, params.id, reasonOf(req));
      return json(200, { ok: true });
    }),
  ),

  // --- sources, their files, citations ---------------------------------------------------------------------
  adminOnly('POST', '/api/admin/sources', ({ req, user, deps }) => answering(async () => json(200, { source: await deps.admin.putSource(user, readJsonBody(req)) }))),
  adminOnly('PATCH', '/api/admin/sources/:n', ({ req, params, user, deps }) =>
    answering(async () => (/^\d{1,7}$/.test(params.n) ? json(200, { source: await deps.admin.putSource(user, readJsonBody(req), Number(params.n)) }) : error(404, 'not_found'))),
  ),
  // an approved upload becomes a file of the source (a scan), after the others or at `page`
  adminOnly('POST', '/api/admin/sources/:n/files', ({ req, params, user, deps }) =>
    answering(async () => (/^\d{1,7}$/.test(params.n) ? json(200, { file: await deps.admin.addSourceFile(user, Number(params.n), readJsonBody(req)) }) : error(404, 'not_found'))),
  ),
  // every page of a source put in order with one request: {order: [fileId, …]}
  adminOnly('PATCH', '/api/admin/sources/:n/files', ({ req, params, user, deps }) =>
    answering(async () => (/^\d{1,7}$/.test(params.n) ? json(200, { ok: true, moved: await deps.admin.reorderSourceFiles(user, Number(params.n), readJsonBody(req)) }) : error(404, 'not_found'))),
  ),
  adminOnly('PATCH', '/api/admin/source-files/:id', ({ req, params, user, deps }) =>
    answering(async () => {
      await deps.admin.reorderSourceFile(user, params.id, readJsonBody(req));
      return json(200, { ok: true });
    }),
  ),
  // sources added on the site whose page has no saved copy, and why; and another try for one of them
  adminOnly('GET', '/api/admin/source-copies', async ({ deps }) => json(200, await deps.copies.list())),
  adminOnly('POST', '/api/admin/source-copies/:n/retry', async ({ params, user, deps }) => {
    const answer = /^\d{1,7}$/.test(params.n) ? await deps.copies.retry(Number(params.n)) : 'unknown';
    if (answer === 'unknown') return error(404, 'not_found', 'That source is not in the record.');
    if (answer === 'has_copy') return error(409, 'has_copy', 'A copy of that page is kept already.');
    if (answer === 'no_address') return error(409, 'no_address', 'That source has no web address.');
    if (answer === 'research') return error(409, 'research_source', 'That source comes from the research, which keeps its own copies.');
    deps.log('admin_source_copy_retry', { by: user.sub, state: answer });
    return json(200, { ok: true, state: answer === 'trying' ? 'trying' : 'wanted' });
  }),
  adminOnly('POST', '/api/admin/citations', ({ req, user, deps }) => answering(async () => json(200, { citation: await deps.admin.addCitation(user, readJsonBody(req)) }))),
  adminOnly('DELETE', '/api/admin/citations/:id', ({ req, params, user, deps }) =>
    answering(async () => {
      await deps.admin.deleteCitation(user, params.id, reasonOf(req));
      return json(200, { ok: true });
    }),
  ),

  // --- hide (instant, reversible) and remove for good ---------------------------------------------------------
  // Body: {kind: person|field|media|source-file|upload|suggestion|account, id, field?, reason}.
  adminOnly('GET', '/api/admin/hidden', async ({ deps }) => json(200, await deps.admin.hidden())),
  adminOnly('POST', '/api/admin/hide', ({ req, user, deps }) => answering(async () => json(200, await deps.admin.hide(user, readJsonBody(req), true)))),
  adminOnly('POST', '/api/admin/unhide', ({ req, user, deps }) => answering(async () => json(200, await deps.admin.hide(user, readJsonBody(req), false)))),
  adminOnly('POST', '/api/admin/remove', ({ req, user, deps }) => answering(async () => json(200, { removed: await deps.admin.remove(user, readJsonBody(req)) }))),
  adminOnly('POST', '/api/admin/users/:sub/remove', ({ req, params, user, deps }) =>
    answering(async () => (isSub(params.sub) ? json(200, { removed: await deps.admin.remove(user, { ...readJsonBody(req), kind: 'account', id: params.sub }) }) : error(404, 'not_found'))),
  ),

  // --- the change log, with undo -----------------------------------------------------------------------------
  adminOnly('GET', '/api/admin/changes', async ({ req, deps }) => {
    const q = req.query;
    const ok = (v: string | undefined) => v === undefined || v === '' || /^[A-Za-z0-9_|:~/.-]{1,200}$/.test(v);
    if (!ok(q.table) || !ok(q.row) || !ok(q.before)) return error(400, 'bad_request', 'A filter value is not valid.');
    return json(200, { changes: await deps.admin.changes({ table: q.table || undefined, rowId: q.row || undefined, before: q.before || undefined, limit: intParam(q.limit, 50, 1, 200), members: q.members === '1' }) });
  }),
  // how much members have changed since this administrator last looked, and that they have looked now ({upTo: the newest entry shown})
  adminOnly('GET', '/api/admin/changes/new', async ({ user, deps }) => json(200, await deps.admin.newChanges(user))),
  adminOnly('POST', '/api/admin/changes/seen', ({ req, user, deps }) =>
    answering(async () => {
      await deps.admin.sawChanges(user, readJsonBody(req).upTo);
      return json(200, { ok: true });
    }),
  ),
  adminOnly('POST', '/api/admin/changes/:id/undo', ({ req, params, user, deps }) => answering(async () => json(200, await deps.admin.undo(user, params.id, readJsonBody(req))))),
];
