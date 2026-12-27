/**
 * Admin only: invites, accounts, and the record itself (people, links, sources and their files,
 * citations, hiding and removing, the change log with undo). The review queue is in
 * routes/suggestions.ts.
 *
 * KEY RULE: only an administrator can invite. Every invite route is declared `adminOnly`, nothing
 * else in the API (and no MCP tool) creates, lists, extends or revokes one, and the only way to
 * register is `POST /api/auth/register` with an unused, unexpired invite (routes/auth.ts). An invite
 * always expires: the admin says after how many days, at most 30. It is for one named person, or for
 * a group (a label and at most 50 places; whoever joins with it is approved by an administrator when
 * they say who they are).
 *
 * Every route here is `adminOnly`: a signed-in member gets 403, an MCP bearer token never reaches
 * `/api/*` at all, and bearer callers are never admins.
 */
import { AdminError } from '../core/admin';
import { FactAdminError, isFactType } from '../core/fact-admin';
import { writeAudit } from '../core/audit';
import type { Invite } from '../core/invites';
import { GROUP_MAX_USES, INVITE_MAX_DAYS, InviteError, createGroupInvite, createInvite, inviteStatus, listInvites, revokeInvite } from '../core/invites';
import { AccountError, identitySettled, linkStatusOf } from '../core/profile';
import type { Snapshot } from '../core/snapshot';
import { search } from '../core/tree';
import { intParam, isId, isPlainObject, isSub } from '../core/validate';
import type { HttpReq, HttpRes } from '../http';
import { error, json, readJsonBody } from '../http';
import { AuthError } from '../ports';
import type { Route } from './types';
import { adminOnly } from './types';

/** An account belongs to someone who can use it: a person in the record who is alive and not a child. */
function accountPerson(snap: Snapshot, personId: unknown): { id: string; name: string } | null {
  if (!isId(personId) || !snap.index.pos.has(personId)) return null;
  const person = snap.index.people[snap.index.pos.get(personId)!];
  if (isPlainObject(person.died) || person.minor === 1) return null;
  return { id: person.id, name: person.name };
}

/** An invite as the admin pages see it. The code is left out: it is shown once, in the answer that creates it. */
function inviteView(invite: Invite, snap: Snapshot, nowMs: number): Record<string, unknown> {
  const nameOf = (id: string | null): string | null => (id !== null && snap.index.pos.has(id) ? snap.index.people[snap.index.pos.get(id)!].name : null);
  if (invite.kind === 'group') {
    return {
      id: invite.id,
      kind: 'group',
      personId: null,
      personName: null,
      label: invite.label,
      status: inviteStatus(invite, nowMs),
      expiresAt: invite.expiresAt,
      created: invite.created,
      createdBy: invite.createdBy,
      usedBy: null,
      usedAt: null,
      revokedAt: invite.revokedAt,
      maxUses: invite.maxUses,
      uses: invite.uses,
      joined: (invite.joined ?? []).map((j) => ({ ...j, personName: nameOf(j.personId), claimPersonName: nameOf(j.claimPersonId) })),
    };
  }
  return {
    id: invite.id,
    kind: 'person',
    personId: invite.personId,
    personName: nameOf(invite.personId),
    label: invite.label,
    status: inviteStatus(invite, nowMs),
    expiresAt: invite.expiresAt,
    created: invite.created,
    createdBy: invite.createdBy,
    usedBy: invite.usedBy,
    usedAt: invite.usedAt,
    revokedAt: invite.revokedAt,
  };
}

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
    if (e instanceof AdminError) return error(e.status, e.code, e.message);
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

export const adminRoutes: Route[] = [
  adminOnly('GET', '/api/admin/invites', async ({ deps }) => {
    const [invites, snap] = await Promise.all([listInvites(deps.db), deps.tree.get()]);
    return json(200, { invites: invites.map((i) => inviteView(i, snap, deps.now())) });
  }),

  // An invite is for one named person in the tree, works once, and expires: `expiresDays` is
  // required (1 to 30). There is no permanent invite. `{kind: "group", label, expiresDays, maxUses?}`
  // makes a group invite instead: up to `maxUses` people (1 to 50, 10 when left out) may join with it.
  adminOnly('POST', '/api/admin/invites', async ({ req, user, deps }) => {
    const body = readJsonBody(req);
    if (body.kind === 'group') {
      for (const k of Object.keys(body)) {
        if (!['kind', 'label', 'expiresDays', 'maxUses'].includes(k)) return error(400, 'invalid_input', 'A group invite takes a name, a number of days and a number of places.');
      }
      try {
        const invite = await createGroupInvite(deps.db, { label: body.label, expiresDays: body.expiresDays, maxUses: body.maxUses }, user.sub, deps.now());
        await writeAudit(deps.db, deps.now(), user, { action: 'invite-created', target: invite.id, reason: '', detail: { days: Number(body.expiresDays), group: true, places: invite.maxUses ?? 0 } });
        deps.log('invite_created', { invite: invite.id, group: true, places: invite.maxUses, by: user.sub });
        return json(200, { invite: { ...inviteView(invite, await deps.tree.get(), deps.now()), code: invite.code } });
      } catch (e) {
        if (e instanceof InviteError) return error(e.code === 'exists' ? 409 : 400, e.code === 'exists' ? 'invite_exists' : 'invalid_input', e.message);
        throw e;
      }
    }
    if (body.kind !== undefined && body.kind !== 'person') return error(400, 'invalid_input', `kind is "person" or "group" (at most ${GROUP_MAX_USES} places).`);
    for (const k of Object.keys(body)) {
      if (k === 'kind') continue;
      if (!['personId', 'label', 'expiresDays'].includes(k)) return error(400, 'invalid_input', 'An invite takes a person, a note and a number of days. It works once.');
    }
    const snap = await deps.tree.get();
    const person = accountPerson(snap, body.personId);
    if (!person) return error(400, 'invalid_person', 'Choose the person in the tree this invite is for: someone living who is not a child.');
    if (typeof body.expiresDays !== 'number' || !Number.isInteger(body.expiresDays) || body.expiresDays < 1 || body.expiresDays > INVITE_MAX_DAYS) {
      return error(400, 'invalid_input', `Say how many days the invite lasts: expiresDays, a whole number from 1 to ${INVITE_MAX_DAYS}. Every invite expires.`);
    }
    if ((await deps.db.query('SELECT 1 FROM fh.account WHERE person_id = $1', [person.id])).length) return error(409, 'has_account', 'That person already has an account.');
    try {
      const invite = await createInvite(deps.db, { personId: person.id, label: body.label, expiresDays: body.expiresDays }, user.sub, deps.now());
      await writeAudit(deps.db, deps.now(), user, { action: 'invite-created', target: invite.id, reason: '', detail: { days: body.expiresDays } });
      deps.log('invite_created', { invite: invite.id, personId: person.id, by: user.sub });
      // the one time the code leaves the server
      return json(200, { invite: { ...inviteView(invite, snap, deps.now()), code: invite.code } });
    } catch (e) {
      if (e instanceof InviteError) return error(e.code === 'exists' ? 409 : 400, e.code === 'exists' ? 'invite_exists' : 'invalid_input', e.message);
      throw e;
    }
  }),

  adminOnly('DELETE', '/api/admin/invites/:id', async ({ params, user, deps }) => {
    if (!/^[0-9a-f]{16}$/.test(params.id)) return error(404, 'not_found');
    try {
      await revokeInvite(deps.db, params.id, user.sub, deps.now());
    } catch (e) {
      if (e instanceof InviteError) return e.code === 'used' ? error(409, 'invite_used', e.message) : error(404, 'not_found');
      throw e;
    }
    await writeAudit(deps.db, deps.now(), user, { action: 'invite-revoked', target: params.id, reason: '' });
    deps.log('invite_revoked', { invite: params.id, by: user.sub });
    return json(200, { ok: true });
  }),

  // One row per account (every account belongs to a person), with what the identity provider says of it.
  adminOnly('GET', '/api/admin/users', async ({ deps }) => {
    const [accounts, users, snap] = await Promise.all([deps.profiles.list(), deps.auth.listUsers({ limit: 2000 }), deps.tree.get()]);
    const identity = new Map(users.map((u) => [u.sub, u]));
    return json(
      200,
      accounts.map((p) => {
        const u = identity.get(p.sub);
        const personId = typeof p.personId === 'string' && snap.index.pos.has(p.personId) ? p.personId : null;
        return {
          sub: p.sub,
          email: p.email ?? u?.email ?? '',
          name: `${p.givenName ?? u?.givenName ?? ''} ${p.familyName ?? u?.familyName ?? ''}`.trim(),
          birthSurname: p.birthSurname ?? u?.birthSurname ?? '',
          // DISABLED, PENDING (registered, the emailed code not entered yet) or the provider's own status
          status: p.status === 'disabled' || u?.enabled === false ? 'DISABLED' : p.status === 'pending' ? 'PENDING' : p.status === 'unlinked' ? 'UNLINKED' : (u?.status ?? 'CONFIRMED'),
          // the admins group of the user pool decides; the account's own copy is only a fallback for display
          isAdmin: u ? u.isAdmin : p.role === 'admin',
          created: p.created ?? u?.created ?? '',
          personId,
          personName: personId !== null ? snap.index.people[snap.index.pos.get(personId)!].name : null,
          // made in the user pool without saying who it is, and not linked by an administrator yet
          unlinked: p.status === 'unlinked',
          linkStatus: personId !== null ? linkStatusOf(p) : 'none',
          // settled: the member has answered "Is this you?" with yes; setup: the step their first sign-in is at
          settled: identitySettled(p),
          setup: p.setupState ?? 'confirm-identity',
          researchConsent: personId !== null && p.researchConsent === true,
          researchConsentAt: p.researchConsentAt ?? null,
          // two-factor sign-in as recorded at enrolment or, for a factor set up in the user pool, at its first use (null: not set up yet, or reset)
          mfa: p.mfa ?? null,
          mfaSetAt: p.mfaSetAt ?? null,
          mfaResetAt: p.mfaResetAt ?? null,
          // the last time the account signed in or renewed its session (to the quarter hour)
          lastSeenAt: p.lastSeenAt ?? null,
          invitedBy: p.invitedBy ?? null,
        };
      }),
    );
  }),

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
    // Tokens issued before now carry the old groups: make them refresh. An account that stops being an
    // administrator loses the switch for its assistants too: it is not on again should the role come back.
    await deps.profiles.patch(params.sub, { validAfter: Math.floor(deps.now() / 1000), role: body.isAdmin ? 'admin' : 'member', ...(body.isAdmin ? {} : { assistantAdmin: false, assistantAdminAt: new Date(deps.now()).toISOString() }) });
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
  //   {confirm: true}      answered for older clients: a linked account's link is an administrator's already.
  adminOnly('POST', '/api/admin/users/:sub/link', async ({ req, params, user, deps }) => {
    const body = readJsonBody(req);
    if (!isSub(params.sub)) return error(404, 'not_found');
    const current = await deps.profiles.get(params.sub, { fresh: true });
    if (current.exists !== true) return error(404, 'not_found');
    const changed = () => {
      deps.research.invalidate();
      deps.forgetUser(params.sub);
    };
    try {
      if (body.set !== undefined) {
        if (body.confirm !== undefined || body.unlink !== undefined || body.personId !== undefined) return error(400, 'invalid_input', 'Send one of set, unlink or confirm.');
        const person = accountPerson(await deps.tree.get(), body.set);
        if (!person) return error(400, 'invalid_person', 'Choose someone in the record who is living and not a child.');
        const saved = await deps.profiles.relink(params.sub, person.id, user.sub);
        changed();
        deps.log('link_set', { target: params.sub, personId: person.id, by: user.sub });
        return json(200, { ok: true, personId: person.id, linkStatus: linkStatusOf(saved) });
      }
      const unlink = body.unlink === true || body.confirm === false;
      if (!unlink && body.confirm !== true) return error(400, 'invalid_input', 'Send one of set, unlink or confirm.');
      if (body.personId !== undefined && body.personId !== (current.personId ?? null)) {
        return error(409, 'link_changed', 'That account has been linked to someone else since the page was loaded. Reload and check again.');
      }
      if (current.personId === null || current.personId === undefined) return error(409, 'no_link', 'That account is not linked to anyone in the tree.');
      if (!unlink) {
        // confirming: a link the member made themselves becomes an administrator's (it can open their branch from now on)
        if (current.linkStatus === 'pending') {
          await deps.db.execute("UPDATE fh.account SET link_state = 'confirmed', link_decided_at = $2, link_decided_by = $3, updated_at = $2 WHERE id = $1", [params.sub, new Date(deps.now()).toISOString(), user.sub]);
          await writeAudit(deps.db, deps.now(), user, { action: 'link-confirmed', kind: 'account', target: params.sub, reason: '' });
          changed();
        }
        return json(200, { ok: true, personId: current.personId, linkStatus: 'confirmed' });
      }
      await deps.profiles.unlink(params.sub, user.sub);
      // what the account could reach by token goes with its access to the record
      await deps.tokens.revokeAllForUser(params.sub);
      changed();
      await writeAudit(deps.db, deps.now(), user, { action: 'link-removed', kind: 'account', target: params.sub, reason: '' });
      deps.log('link_removed', { target: params.sub, by: user.sub });
      return json(200, { ok: true, personId: null, linkStatus: 'none' });
    } catch (e) {
      if (e instanceof AccountError) return e.code === 'person_taken' ? error(409, 'person_taken', 'That person already has an account. One account per person.') : error(404, 'not_found');
      throw e;
    }
  }),

  // "Reset two-factor": for a member who lost their phone (or who signs in with emailed codes and
  // forgot their password). Removes every second factor and signs the member out everywhere; the
  // next sign-in, with the password, starts enrolment again. Check that the request really comes
  // from the member before doing this: until they enrol again, the password alone opens enrolment.
  adminOnly('POST', '/api/admin/users/:sub/mfa-reset', async ({ params, user, deps }) => {
    if (!isSub(params.sub)) return error(404, 'not_found');
    if (params.sub === user.sub) return error(400, 'cannot_change_self', 'You cannot reset your own two-factor sign-in. Ask another admin.');
    const target = await deps.auth.getUser(params.sub);
    if (!target) return error(404, 'not_found');
    try {
      await deps.auth.resetMfa(params.sub);
    } catch (e) {
      if (e instanceof AuthError) return error(404, 'not_found');
      throw e;
    }
    const nowMs = deps.now();
    // who and when stay on the profile; ID tokens issued before now stop being accepted
    await deps.profiles.patch(params.sub, { mfa: null, mfaSetAt: null, mfaResetAt: new Date(nowMs).toISOString(), mfaResetBy: user.sub, validAfter: Math.floor(nowMs / 1000) });
    deps.forgetUser(params.sub);
    await writeAudit(deps.db, nowMs, user, { action: 'two-factor-reset', target: params.sub, reason: '' });
    deps.log('mfa_reset', { target: params.sub, by: user.sub });
    // until they enrol again the password alone opens enrolment: the holder must know at once
    await deps.notices.send(target.email, { kind: 'second-step-reset' });
    return json(200, { ok: true });
  }),

  // Disabling ends the account's sessions and agent tokens at once; the person row stays.
  adminOnly('POST', '/api/admin/users/:sub/disable', ({ req, params, user, deps }) =>
    answering(async () => {
      const body = readJsonBody(req);
      if (!isSub(params.sub)) return error(404, 'not_found');
      if (typeof body.disabled !== 'boolean') return error(400, 'invalid_input', 'disabled must be true or false.');
      if (params.sub === user.sub) return error(400, 'cannot_change_self', 'You cannot disable your own account.');
      try {
        await deps.admin.hide(user, { kind: 'account', id: params.sub, reason: typeof body.reason === 'string' && body.reason.trim() ? body.reason : 'Disabled on the Users page' }, body.disabled);
      } catch (e) {
        if (e instanceof AuthError) return error(404, 'not_found');
        throw e;
      }
      deps.log('user_disabled', { target: params.sub, disabled: body.disabled, by: user.sub });
      return json(200, { ok: true });
    }),
  ),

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
  adminOnly('GET', '/api/admin/links/unsourced', async ({ deps }) => json(200, await deps.admin.unsourcedLinks())),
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
    return json(200, { changes: await deps.admin.changes({ table: q.table || undefined, rowId: q.row || undefined, before: q.before || undefined, limit: intParam(q.limit, 50, 1, 200) }) });
  }),
  adminOnly('POST', '/api/admin/changes/:id/undo', ({ req, params, user, deps }) => answering(async () => json(200, await deps.admin.undo(user, params.id, readJsonBody(req))))),
];
