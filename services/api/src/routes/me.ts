/**
 * /api/me: the signed-in person's own account, person link, research consent, personal tokens and
 * connected assistants.
 *
 * Every account belongs to one person in the tree, chosen by the administrator who invited them;
 * a member cannot change that here. What a member does decide is research consent: switching it on
 * opens their branch (them, their ancestors and descendants) for submissions by every signed-in
 * relative, and switching it off closes it again at once.
 */
import type { ProfilePatch } from '../core/profile';
import { identitySettled, linkStatusOf, openBranchOf, setupShown } from '../core/profile';
import { carryNames } from '../core/own-details';
import type { PersonBrief, Snapshot } from '../core/snapshot';
import { briefById, personBrief } from '../core/snapshot';
import { AccessError, recordAdminRight, recordConnection, requireLending, setConnectionRight, signOutEverywhere } from '../core/accounts';
import { allowToday } from '../core/rate';
import { FORGET_COPIES, clearSessionCookies } from '../core/session';
import { WAITING_LIMITS, isWaiting } from '../core/waiting';
import { GrantEndedError, TokenLimitError } from '../core/tokens';
import type { SessionUser } from '../core/types';
import { asText, isId } from '../core/validate';
import type { AppDeps } from '../deps';
import { listConnections, removeConnection } from '../oauth/authorize';
import type { HttpRes } from '../http';
import { error, json, readJsonBody } from '../http';
import type { Route } from './types';
import { signedIn } from './types';

/** The `user` object of the API. A person link that is no longer in the record reads as null. */
/** `emailCodes`: the site can email codes to anybody (config.emailCodes), so that the app offers them. */
export function userView(user: SessionUser, snap: Snapshot, emailCodes: boolean): Omit<SessionUser, 'assistantAdmin'> & { emailCodes?: true } {
  const linked = user.personId !== null && snap.index.pos.has(user.personId);
  return {
    sub: user.sub,
    email: user.email,
    givenName: user.givenName,
    familyName: user.familyName,
    birthSurname: user.birthSurname,
    personId: linked ? user.personId : null,
    linkStatus: linked ? user.linkStatus : 'none',
    // present (true) only for an account no administrator has linked to a person yet: the app shows
    // a waiting page, and an admin the admin area
    ...(user.unlinked ? { unlinked: true } : {}),
    // settled: "Is this you?" answered with yes (false: only the setup is open). setup: the step the first-sign-in setup is at.
    ...(user.settled !== undefined ? { settled: user.settled, setup: user.setup } : {}),
    isAdmin: user.isAdmin,
    // the second step they sign in with, for their account page (absent until one is on record)
    ...(user.mfa ? { mfa: user.mfa } : {}),
    ...(user.choose ? { choose: true as const } : {}),
    ...(emailCodes ? { emailCodes: true as const } : {}),
    researchConsent: linked && user.researchConsent,
    researchConsentAt: user.researchConsentAt,
  };
}

export const RECENT_STARTS = 8;

/** The member's starting person: the one they chose, else their own; and their recent choices, newest first. */
async function startOf(deps: { db: import('../db/types').Db }, user: SessionUser, snap: Snapshot): Promise<{ start: PersonBrief | null; chosen: boolean; own: PersonBrief | null; recent: PersonBrief[] }> {
  const row = (await deps.db.query<{ start_person_id: string | null; recent_starts: unknown }>('SELECT start_person_id, recent_starts FROM fh.account WHERE id = $1', [user.sub]))[0];
  const own = user.personId ? briefById(snap, user.personId) : null;
  const chosen = row?.start_person_id ? briefById(snap, row.start_person_id) : null;
  const recent: PersonBrief[] = [];
  for (const id of Array.isArray(row?.recent_starts) ? row.recent_starts : []) {
    const brief = typeof id === 'string' ? briefById(snap, id) : null;
    if (brief && !recent.some((r) => r.id === brief.id)) recent.push(brief);
  }
  return { start: chosen ?? own, chosen: chosen !== null, own, recent };
}

const EDITABLE = new Set(['givenName', 'familyName', 'birthSurname', 'researchConsent']);

/**
 * Saves a member's names and research consent: the one path both the account page (`PATCH /api/me`) and
 * the setup's research question (`POST /api/setup/research`) take, so that switching consent on is the same
 * write, the same log line and the same refresh of the open branches wherever it is done. `requested`
 * undefined leaves consent as it is.
 */
export async function saveAccount(
  deps: AppDeps,
  user: SessionUser,
  names: { givenName?: string; familyName?: string; birthSurname?: string },
  requested: boolean | undefined,
): Promise<{ ok: true; user: SessionUser; snap: Snapshot } | { ok: false; res: HttpRes }> {
  const snap = await deps.tree.get();
  const current = await deps.profiles.get(user.sub, { fresh: true });
  const personId: string | null = typeof current.personId === 'string' && snap.index.pos.has(current.personId) ? current.personId : null;

  // Somebody who waits for an administrator to say who they are gives their answer now: it opens nothing before they are
  // linked and have said that it is them (core/profile.ts `openBranchOf`).
  const waiting = !current.personId && (await isWaiting(deps.db, user.sub));

  // Consent opens the branch of the person this account belongs to. Without that person in the
  // record (hidden, say) there is no branch to open.
  const wasOn = current.researchConsent === true;
  if (requested === true && personId === null && !waiting) {
    return { ok: false, res: error(400, 'link_required', 'Your account is not linked to anyone in the tree at the moment. Ask an administrator, then switch on research consent.') };
  }
  const consent = personId === null && !waiting ? false : requested !== undefined ? requested : wasOn;
  const nowIso = new Date(deps.now()).toISOString();
  const attrs: ProfilePatch = { ...names, researchConsent: consent };
  if (consent !== wasOn) attrs.researchConsentAt = nowIso;

  if (Object.keys(names).length) await deps.auth.updateUser(user.sub, names);
  // one row holds it: the branch is open exactly while this account has consent switched on
  const profile = await deps.profiles.patch(user.sub, attrs);
  // their name is their page's as well (core/own-details.ts)
  if (Object.keys(names).length && personId !== null && identitySettled(profile)) await carryNames(deps, user.sub, personId, { givenName: profile.givenName, familyName: profile.familyName, birthSurname: profile.birthSurname });
  deps.research.invalidate();
  if (consent !== wasOn) deps.log('research_consent', { on: consent, link: linkStatusOf(profile), open: openBranchOf(profile) !== null });

  const updated: SessionUser = {
    ...user,
    givenName: profile.givenName ?? user.givenName,
    familyName: profile.familyName ?? user.familyName,
    birthSurname: profile.birthSurname ?? user.birthSurname,
    personId: typeof profile.personId === 'string' && profile.personId ? profile.personId : null,
    linkStatus: linkStatusOf(profile),
    researchConsent: profile.researchConsent === true,
    researchConsentAt: profile.researchConsentAt ?? null,
    // the setup's research question is answered once consent is on
    ...(user.settled !== undefined ? { setup: setupShown(profile) } : {}),
  };
  return { ok: true, user: updated, snap };
}

/** Runs what core/accounts.ts does, turning its refusals into the API's error shape. */
async function answering(run: () => Promise<HttpRes>): Promise<HttpRes> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof AccessError) return error(e.status, e.code, e.message);
    throw e;
  }
}

export const meRoutes: Route[] = [
  // approvalsWaiting: changes to the member's page (or their account-less children's) waiting for their answer (the badge)
  signedIn('GET', '/api/me', async ({ user, deps }) => json(200, { user: userView(user, await deps.tree.get(), deps.config.emailCodes === true), approvalsWaiting: user.settled === false || !user.personId ? 0 : await deps.profileEdits.approvalsWaiting(user) })),

  signedIn('PATCH', '/api/me', async ({ req, user, deps }) => {
    const body = readJsonBody(req);
    // Who an account is in the tree is no longer the member's to choose: the invite sets it at
    // registration and only an administrator changes it (POST /api/admin/users/{sub}/link).
    if (body.personId !== undefined) {
      return error(410, 'link_by_admin', 'Your account is linked to your entry in the tree by an administrator. Ask one of them if it is wrong.');
    }
    for (const k of Object.keys(body)) {
      if (!EDITABLE.has(k)) return error(400, 'invalid_input', 'That field cannot be changed here.');
    }
    const names: { givenName?: string; familyName?: string; birthSurname?: string } = {};
    if (body.givenName !== undefined) {
      const v = asText(body.givenName, { min: 1, max: 80, noAngles: true });
      if (v === null) return error(400, 'invalid_input', 'Given name must be 1 to 80 characters.');
      names.givenName = v;
    }
    if (body.familyName !== undefined) {
      const v = asText(body.familyName, { min: 1, max: 80, noAngles: true });
      if (v === null) return error(400, 'invalid_input', 'Family name must be 1 to 80 characters.');
      names.familyName = v;
    }
    if (body.birthSurname !== undefined) {
      const v = body.birthSurname === null ? '' : asText(body.birthSurname, { max: 80, noAngles: true });
      if (v === null) return error(400, 'invalid_input', 'Birth surname can be at most 80 characters.');
      names.birthSurname = v;
    }
    if (body.researchConsent !== undefined && typeof body.researchConsent !== 'boolean') {
      return error(400, 'invalid_input', 'researchConsent must be true or false.');
    }

    // each one asks the identity provider: whoever nobody has vouched for has the day's allowance of what they add
    if (user.waiting && !(await allowToday(deps.kv, user.sub, 'waiting-change', WAITING_LIMITS.changesPerDay, deps.now()))) return error(429, 'too_many_changes', 'That is a great many changes for one day. Carry on tomorrow.');
    const done = await saveAccount(deps, user, names, body.researchConsent as boolean | undefined);
    if (!done.ok) return done.res;
    return json(200, { user: userView(done.user, done.snap, deps.config.emailCodes === true) });
  }),

  // The person the member sees the family from, and their recent choices.
  signedIn('GET', '/api/me/start', async ({ user, deps }) => json(200, await startOf(deps, user, await deps.tree.get()))),

  // Choose a starting person (`{ personId }`), or go back to one's own (`{ personId: null }`).
  signedIn('PUT', '/api/me/start', async ({ req, user, deps }) => {
    const body = readJsonBody(req);
    const snap = await deps.tree.get();
    const id = body.personId;
    if (id !== null && (!isId(id) || !snap.index.pos.has(id))) return error(404, 'not_found', 'That person is not in the record.');
    const row = (await deps.db.query<{ recent_starts: unknown }>('SELECT recent_starts FROM fh.account WHERE id = $1', [user.sub]))[0];
    if (!row) return error(404, 'not_found', 'There is no account to keep the choice on.');
    const before = (Array.isArray(row.recent_starts) ? row.recent_starts : []).filter((x): x is string => typeof x === 'string');
    // newest first, each person once, one's own person never (it is always offered)
    const recent = id === null || id === user.personId ? before : [id, ...before.filter((x) => x !== id)].slice(0, RECENT_STARTS);
    await deps.db.execute('UPDATE fh.account SET start_person_id = $2, recent_starts = $3, updated_at = $4 WHERE id = $1', [user.sub, id === user.personId ? null : id, recent, new Date(deps.now()).toISOString()]);
    return json(200, await startOf(deps, user, snap));
  }),

  // The member's own children and grandchildren, for switching the starting person to one of them.
  signedIn('GET', '/api/me/family', async ({ user, deps }) => {
    const snap = await deps.tree.get();
    const idx = snap.index;
    const me = user.personId === null ? undefined : idx.pos.get(user.personId);
    if (me === undefined) return json(200, { person: null, children: [] });
    const byBirth = (a: number, b: number) => (idx.bornYear[a] || 9999) - (idx.bornYear[b] || 9999) || a - b;
    const children = [...idx.children[me]].sort(byBirth).map((c) => ({ ...personBrief(idx.light[c]), children: [...idx.children[c]].sort(byBirth).map((g) => personBrief(idx.light[g])) }));
    return json(200, { person: personBrief(idx.light[me]), children });
  }),

  signedIn('GET', '/api/me/tokens', async ({ user, deps }) => json(200, (await deps.tokens.listPersonalTokens(user.sub)).map((t) => ({ ...t, admin: t.admin && user.isAdmin })))),

  // {label, admin?: true}: `admin` gives this one token the administrator right (an administrator only)
  signedIn('POST', '/api/me/tokens', ({ req, user, deps }) =>
    answering(async () => {
      const body = readJsonBody(req);
      const label = asText(body.label, { min: 1, max: 60, noAngles: true });
      if (label === null) return error(400, 'invalid_input', 'Give the token a name of 1 to 60 characters.');
      if (body.admin !== undefined && typeof body.admin !== 'boolean') return error(400, 'invalid_input', 'admin must be true or false.');
      const admin = body.admin === true;
      if (admin) requireLending(user);
      try {
        const created = await deps.tokens.createPersonalToken(user.sub, label, { admin, sessionEnded: () => deps.sessions.endedSince(req) });
        deps.log('token_created', { id: created.id });
        // a key to the family record was made in the holder's name: they hear of it, whoever made it
        await recordConnection(deps, user.sub, { token: created.id }, {});
        if (admin) await recordAdminRight(deps, user.sub, { token: created.id }, true, { name: created.label });
        return json(200, created);
      } catch (e) {
        if (e instanceof GrantEndedError) return error(401, 'expired');
        if (e instanceof TokenLimitError) return error(409, 'token_limit', 'You have the maximum number of tokens. Delete one first.');
        throw e;
      }
    }),
  ),

  // {admin: true | false}: whether what uses this token may act as an administrator; {changes: true | false}: whether it may make changes without review
  signedIn('PATCH', '/api/me/tokens/:id', ({ req, params, user, deps }) =>
    answering(async () => {
      await setConnectionRight(deps, user, { token: params.id }, readJsonBody(req), async () => ({ name: (await deps.tokens.listPersonalTokens(user.sub)).find((t) => t.id === params.id)?.label }));
      return json(200, { ok: true });
    }),
  ),

  signedIn('DELETE', '/api/me/tokens/:id', async ({ params, user, deps }) => {
    if (!isId(params.id)) return error(404, 'not_found');
    const removed = await deps.tokens.revokeToken(user.sub, params.id);
    return removed ? json(200, { ok: true }) : error(404, 'not_found');
  }),

  // "Sign out everywhere": every browser on every device, this one included; `assistants` (true unless it is sent as
  // false) also ends every connected app and personal token.
  signedIn('POST', '/api/me/sign-out-everywhere', async ({ req, user, deps }) => {
    const { assistants } = readJsonBody(req);
    if (assistants !== undefined && typeof assistants !== 'boolean') return error(400, 'invalid_input', 'assistants must be true or false.');
    await signOutEverywhere(deps, user, user.sub, assistants !== false);
    return json(200, { ok: true }, { cookies: clearSessionCookies(deps.config.secureCookies), headers: FORGET_COPIES });
  }),

  // The assistants (OAuth apps) the account has connected: the same list as the Connected apps page
  // (/oauth/connections), and the same removal. Never a token or a client secret.
  signedIn('GET', '/api/me/connections', async ({ user, deps }) =>
    json(
      200,
      (await listConnections(deps, user.sub)).map((c) => ({ id: c.id, name: c.name, host: c.host, connectedAt: c.connectedAt, lastUsedAt: c.lastUsedAt, admin: c.admin && user.isAdmin, changes: c.changes, to: c.to })),
    ),
  ),

  // {admin: true | false}: whether this one assistant may act as an administrator, without connecting it again; {changes: true | false}: whether it may make changes without review
  signedIn('PATCH', '/api/me/connections/:id', ({ req, params, user, deps }) =>
    answering(async () => {
      await setConnectionRight(deps, user, { grant: params.id }, readJsonBody(req), async () => {
        const c = (await listConnections(deps, user.sub)).find((x) => x.id === params.id);
        return { name: c?.name ?? c?.host, to: c?.to };
      });
      return json(200, { ok: true });
    }),
  ),

  signedIn('DELETE', '/api/me/connections/:id', async ({ params, user, deps }) => {
    if (!isId(params.id)) return error(404, 'not_found');
    return (await removeConnection(deps, user.sub, params.id)) ? json(200, { ok: true }) : error(404, 'not_found');
  }),
];
