/**
 * Who may come in, and as whom: invites and accounts as an administrator manages them. The admin pages
 * (routes/admin.ts) and an administrator's assistant (mcp/admin.ts) both go through here, so the checks, the
 * notices and the audit trail are the same for both.
 *
 * The caller has checked that it acts for an administrator. `via: 'assistant'` adds what holds for an
 * assistant only: the audit entry says so (`detail.via`), the log keeps no ids, invites are counted (at most
 * `ASSISTANT_INVITES_PER_DAY`), and no administrator's account is touched, the caller's own included: whoever
 * could undo what an assistant did keeps their access.
 */
import type { AppDeps } from '../deps';
import type { SentTo } from '../oauth/sent-to';
import { AuthError } from '../ports';
import type { AuditEntry } from './audit';
import { writeAudit } from './audit';
import type { Invite } from './invites';
import { forgetRegistration } from './pending-registration';
import { INVITE_MAX_DAYS, InviteError, createGroupInvite, createInvite, inviteStatus, joinedByGroup, listInvites, renewCode, revokeInvite, withdrawRegistration } from './invites';
import type { Profile } from './profile';
import { AccountError, identitySettled, linkStatusOf } from './profile';
import { allowToday } from './rate';
import { endIdTokens } from './session';
import { addedAs } from './waiting';
import type { Snapshot } from './snapshot';
import type { Join } from './join';
import { confirmJoin, joinOf } from './joined';
import type { LinkStatus, SessionUser } from './types';
import type { ConnectionRef, Right } from './tokens';
import { isId, isPlainObject, isSub } from './validate';

export const ASSISTANT_INVITES_PER_DAY = 10;

/** A refusal with the HTTP status and code the route passes on. */
export class AccessError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AccessError';
  }
}
export const refuse = (status: number, code: string, message: string): never => {
  throw new AccessError(status, code, message);
};

export type By = Pick<SessionUser, 'sub'>;
export interface How {
  via?: 'assistant';
}

/** The entry of the audit trail, marked when it came through an assistant. */
async function audit(deps: AppDeps, admin: By, how: How, entry: Omit<AuditEntry, 'at' | 'by'>): Promise<void> {
  const detail = { ...(entry.detail ?? {}), ...(how.via ? { via: how.via } : {}) };
  await writeAudit(deps.db, deps.now(), admin, { ...entry, ...(Object.keys(detail).length ? { detail } : {}) });
}
/** What an assistant does is logged by name only. */
const log = (deps: AppDeps, how: How, event: string, fields: Record<string, unknown>): void => deps.log(event, how.via ? { via: how.via } : fields);

/** An account belongs to someone who can use it: a person in the record who is alive and not a child. */
export function accountPerson(snap: Snapshot, personId: unknown): { id: string; name: string } | null {
  if (!isId(personId) || !snap.index.pos.has(personId)) return null;
  const person = snap.index.people[snap.index.pos.get(personId)!];
  if (isPlainObject(person.died) || person.minor === 1) return null;
  return { id: person.id, name: person.name };
}
/**
 * An account opens the family's record to whoever holds it, so the person it is for has to be living. Where the record
 * only has no death for them (which many an ancestor has not) an assistant is refused, and an administrator on the
 * site is asked: `sure` is their yes.
 */
function refuseUnlessLiving(snap: Snapshot, personId: string, how: How, sure: unknown): void {
  const p = snap.index.people[snap.index.pos.get(personId) as number];
  if (!p || p.living === 1 || (sure === true && !how.via)) return;
  const known = `No death is recorded for ${p.name}${p.born?.d ? ` (born ${p.born.d})` : ''}, and they are not marked as living.`;
  if (how.via) refuse(400, 'not_marked_living', `${known} Through an assistant only someone marked as living can be given an account: a person can do it on the site.`);
  refuse(409, 'not_marked_living', `${known} An account is for someone living: is this the right person?`);
}
const nameOf = (snap: Snapshot, id: string | null): string | null => (id !== null && snap.index.pos.has(id) ? snap.index.people[snap.index.pos.get(id)!].name : null);

/** Through an assistant, an administrator's account is left alone. */
async function refuseAdministrators(deps: AppDeps, admin: By, sub: string, how: How): Promise<void> {
  if (!how.via) return;
  if (sub === admin.sub) refuse(400, 'cannot_change_self', 'An assistant cannot change the account of the administrator it acts for. They can do it themselves on the site, or ask another administrator.');
  if ((await deps.auth.getUser(sub))?.isAdmin) refuse(403, 'needs_person', 'That is an administrator\'s account. A person changes it on the site, not an assistant.');
}

/**
 * The accounts of which nobody has verified whose they are: joined with a group link (which can be forwarded to
 * anyone), or saying who they are in a request that waits for an administrator. The name on them is what the person typed.
 */
export async function unverifiedAccounts(deps: AppDeps, only?: string): Promise<Set<string>> {
  const rows = await deps.db.query<{ id: string }>(
    `SELECT a.id FROM fh.account a WHERE (a.person_id IS NULL OR a.link_state IS DISTINCT FROM 'confirmed')${only === undefined ? '' : ' AND a.id = $1'}
        AND (EXISTS (SELECT 1 FROM fh.invite_use u WHERE u.account_id = a.id) OR EXISTS (SELECT 1 FROM fh.identity_request r WHERE r.account_id = a.id AND r.status = 'pending'))`,
    only === undefined ? [] : [only],
  );
  return new Set(rows.map((r) => r.id));
}

/** An assistant does not say who such an account is: a person, who can ask them, decides it on the site. */
async function refuseUnverified(deps: AppDeps, sub: string, how: How): Promise<void> {
  if (how.via && ((await joinedByGroup(deps.db, sub)) || (await unverifiedAccounts(deps, sub)).size)) refuse(403, 'needs_person', 'Nobody has verified whose account this is: they joined with a group link, which can be passed on to anyone, or are waiting for an administrator to say who they are. A person decides that on the site, on the Identity page, not an assistant.');
}

// ---------------------------------------------------------------------------------------------
// invites
// ---------------------------------------------------------------------------------------------

/** An invite as the admin pages and an administrator's assistant see it. The code is left out: the routes of the site add it for an administrator (routes/admin.ts, `linkOf`), and nothing gives it to an assistant. */
export function inviteView(invite: Invite, snap: Snapshot, nowMs: number): Record<string, unknown> {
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
      viaAssistant: false,
      email: null,
      sentAt: null,
      waiting: false,
      maxUses: invite.maxUses,
      uses: invite.uses,
      joined: (invite.joined ?? []).map((j) => ({ ...j, personName: nameOf(snap, j.personId), claimPersonName: nameOf(snap, j.claimPersonId) })),
    };
  }
  return {
    id: invite.id,
    kind: 'person',
    personId: invite.personId,
    personName: nameOf(snap, invite.personId),
    label: invite.label,
    status: inviteStatus(invite, nowMs),
    expiresAt: invite.expiresAt,
    created: invite.created,
    createdBy: invite.createdBy,
    usedBy: invite.usedBy,
    usedAt: invite.usedAt,
    revokedAt: invite.revokedAt,
    viaAssistant: invite.viaAssistant === true,
    // where the site sent it, for administrators' eyes (an assistant's list leaves it out: mcp/admin.ts)
    email: invite.email,
    sentAt: invite.sentAt,
    waiting: invite.waiting === true,
  };
}

export async function invites(deps: AppDeps): Promise<{ list: Invite[]; snap: Snapshot }> {
  const [list, snap] = await Promise.all([listInvites(deps.db), deps.tree.get()]);
  return { list, snap };
}

/**
 * The link of an invite that was made through an assistant, for an administrator on the site: nobody has been given
 * its code (what an assistant is told can be got out of it), so a new one is made here, each time it is asked for.
 */
export async function inviteLink(deps: AppDeps, admin: By, id: unknown): Promise<Invite & { code: string }> {
  if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) return refuse(404, 'not_found', 'There is no such invite.');
  const made = await deps.db.query("SELECT 1 FROM fh.change_log WHERE table_name = 'invite' AND row_id = $1 AND action = 'invite-created' AND (detail ->> 'via') = 'assistant'", [id]);
  if (!made.length) return refuse(409, 'link_shown', 'The link of this invite was shown when it was made, before links were kept. If it is lost, revoke the invite and make another: its link can be copied from the list for as long as it works.');
  const invite = (await renewCode(deps.db, id, deps.now())) ?? refuse(409, 'invite_used', 'That invite has been used, was revoked or has run out.');
  await audit(deps, admin, {}, { action: 'invite-link-made', target: id, reason: '' });
  deps.log('invite_link_made', { invite: id, by: admin.sub });
  return { ...invite, viaAssistant: true };
}

export async function creating<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof InviteError) return refuse(e.code === 'exists' ? 409 : 400, e.code === 'exists' ? 'invite_exists' : 'invalid_input', e.message);
    throw e;
  }
}

export interface InviteeInput {
  personId?: unknown;
  expiresDays?: unknown;
  livingConfirmed?: unknown;
}

/** Whom an invite may be for, and how long it may last. `begun`: the account of theirs that does not count, because it was never finished and goes. */
export async function checkInvitee(deps: AppDeps, input: InviteeInput, how: How = {}, begun?: string): Promise<{ person: { id: string; name: string }; days: number }> {
  const snap = await deps.tree.get();
  const person = accountPerson(snap, input.personId) ?? refuse(400, 'invalid_person', 'Choose the person in the tree this invite is for: someone living who is not a child.');
  const days = input.expiresDays;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > INVITE_MAX_DAYS) return refuse(400, 'invalid_input', `Say how many days the invite lasts: expiresDays, a whole number from 1 to ${INVITE_MAX_DAYS}. Every invite expires.`);
  if ((await deps.db.query('SELECT 1 FROM fh.account WHERE person_id = $1 AND id <> $2', [person.id, begun ?? ''])).length) refuse(409, 'has_account', 'That person already has an account.');
  refuseUnlessLiving(snap, person.id, how, input.livingConfirmed);
  return { person, days };
}

/** An invite for one named person: someone living who is not a child and has no account. It works once, and expires. */
export async function invitePerson(deps: AppDeps, admin: By, input: InviteeInput & { label?: unknown }, how: How = {}): Promise<Invite & { code: string }> {
  const { person, days } = await checkInvitee(deps, input, how);
  if (how.via && !(await allowToday(deps.kv, admin.sub, 'assistant-invites', ASSISTANT_INVITES_PER_DAY, deps.now()))) refuse(429, 'too_many_invites', `At most ${ASSISTANT_INVITES_PER_DAY} invites a day can be made through assistants. More can be made on the site, on the Invites page.`);
  const invite = await creating(() => createInvite(deps.db, { personId: person.id, label: input.label, expiresDays: days }, admin.sub, deps.now()));
  await audit(deps, admin, how, { action: 'invite-created', target: invite.id, reason: '', detail: { days } });
  log(deps, how, 'invite_created', { invite: invite.id, by: admin.sub });
  // It is this administrator's invite and stays good when the assistant's right is taken away again (revoking it
  // is the way to end it), so they hear of each one and see in the list which ones an assistant made.
  if (how.via) await deps.notices.toAccount(admin.sub, { kind: 'assistant-invite' });
  return how.via ? { ...invite, viaAssistant: true } : invite;
}

/** A group invite (the site only: no assistant makes one). */
export async function inviteGroup(deps: AppDeps, admin: By, input: { label?: unknown; expiresDays?: unknown; maxUses?: unknown }): Promise<Invite & { code: string }> {
  const invite = await creating(() => createGroupInvite(deps.db, input, admin.sub, deps.now()));
  await audit(deps, admin, {}, { action: 'invite-created', target: invite.id, reason: '', detail: { days: Number(input.expiresDays), group: true, places: invite.maxUses ?? 0 } });
  deps.log('invite_created', { invite: invite.id, group: true, places: invite.maxUses, by: admin.sub });
  return invite;
}

/** Takes away the account that was begun with an emailed invite and never signed in, so that the invite is unused again. */
export async function dropBegun(deps: AppDeps, inviteId: string): Promise<void> {
  const begun = (await deps.db.query<{ account: string; email?: string | null }>("SELECT i.*, a.id AS account FROM fh.invite i JOIN fh.account a ON a.id = i.used_by WHERE i.id = $1 AND a.status = 'pending'", [inviteId]))[0];
  if (begun && begun.email) await dropRegistration(deps, begun.account);
}

/** A registration that was never finished goes, with its user. False when it was finished in the meantime. */
export async function dropRegistration(deps: AppDeps, sub: string): Promise<boolean> {
  const [row] = await deps.db.query<{ email: string }>('SELECT email FROM fh.account WHERE id = $1', [sub]);
  if (!(await deps.db.tx((q) => withdrawRegistration(q, sub, deps.now())))) return false;
  if (row) await forgetRegistration(deps.kv, row.email);
  deps.profiles.forget(sub);
  await deps.auth.deleteUser(sub);
  return true;
}

export async function withdrawInvite(deps: AppDeps, admin: By, id: unknown, how: How = {}): Promise<void> {
  if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) return refuse(404, 'not_found', 'There is no such invite.');
  // an emailed one that was opened, and whose first sign-in was never finished, can still be taken back
  await dropBegun(deps, id);
  try {
    await revokeInvite(deps.db, id, admin.sub, deps.now());
  } catch (e) {
    if (e instanceof InviteError) return e.code === 'used' ? refuse(409, 'invite_used', e.message) : refuse(404, 'not_found', 'There is no such invite.');
    throw e;
  }
  await audit(deps, admin, how, { action: 'invite-revoked', target: id, reason: '' });
  log(deps, how, 'invite_revoked', { invite: id, by: admin.sub });
}

// ---------------------------------------------------------------------------------------------
// what an assistant may do
// ---------------------------------------------------------------------------------------------

/** What a connection is called and where it sends people: the name is the app's own claim (or the label of a token), the address the fact. */
export interface Named {
  name?: string | null;
  to?: SentTo;
}
/** The part of an audit entry that says which connection: the host alone, never the rest of the address. */
const whichOne = (ref: ConnectionRef, who: Named) => ({
  ...('grant' in ref ? { connection: ref.grant } : { token: ref.token }),
  ...(who.name ? { name: who.name } : {}),
  ...(who.to ? { to: who.to.kind, ...(who.to.host ? { host: who.to.host } : {}) } : {}),
});

/** One connection of an administrator was given the administrator right, or lost it: in the log, in the audit trail (by what the connection calls itself and where it sends people, which is what a reader can place) and, when given, emailed to them. */
export async function recordAdminRight(deps: AppDeps, sub: string, ref: ConnectionRef, on: boolean, who: Named): Promise<void> {
  await writeAudit(deps.db, deps.now(), { sub }, { action: 'assistant-admin-changed', target: sub, reason: '', detail: { on, ...whichOne(ref, who) } });
  deps.log('assistant_admin_connection', { on, kind: 'grant' in ref ? 'app' : 'token' });
  if (on) await deps.notices.toAccount(sub, { kind: 'assistant-admin-connection', ...(who.to ? { app: who.name ?? null, to: who.to } : {}) });
}
/** The same for the right to make changes without review. */
async function recordChangesRight(deps: AppDeps, sub: string, ref: ConnectionRef, on: boolean, who: Named): Promise<void> {
  await writeAudit(deps.db, deps.now(), { sub }, { action: 'assistant-changes-changed', target: sub, reason: '', detail: { on, ...whichOne(ref, who) } });
  deps.log('assistant_changes_connection', { on, kind: 'grant' in ref ? 'app' : 'token' });
  if (on) await deps.notices.toAccount(sub, { kind: 'assistant-changes-connection', ...(who.to ? { app: who.name ?? null, to: who.to } : {}) });
}

/**
 * Something can read the record as this account from now on: an app that was allowed, or a personal token. Whoever
 * holds the account hears of it by email, member or administrator, and the administrators see it in the change log:
 * a link on the site's own address can lead a relative to allow a stranger's app, and nothing else would tell them.
 */
export async function recordConnection(deps: AppDeps, sub: string, ref: ConnectionRef, who: Named): Promise<void> {
  // (a token has a label its owner typed: theirs to know)
  await writeAudit(deps.db, deps.now(), { sub }, { action: 'assistant-connected', target: sub, reason: '', detail: whichOne(ref, 'grant' in ref ? who : {}) });
  deps.log('assistant_connected', { kind: 'grant' in ref ? 'app' : 'token', ...(who.to ? { to: who.to.kind } : {}) });
  await deps.notices.toAccount(sub, 'grant' in ref && who.to ? { kind: 'assistant-connected', app: who.name ?? null, to: who.to } : { kind: 'token-created' });
}

/**
 * Gives one of the caller's own connections a right, or takes it away: `{admin: true | false}` (an administrator's, to
 * act as one) or `{changes: true | false}` (anybody's, to make changes without review). One at a time, from a browser
 * session only: no route a token opens leads here. `nameOf` is asked only when something changed.
 */
export async function setConnectionRight(deps: AppDeps, user: SessionUser, ref: ConnectionRef, body: Record<string, unknown>, nameOf: () => Promise<Named>): Promise<void> {
  const right: Right = body.changes !== undefined ? 'changes' : 'admin';
  const on = body[right];
  if (typeof on !== 'boolean' || (body.admin !== undefined && body.changes !== undefined)) return refuse(400, 'invalid_input', 'Send admin or changes, one of them, as true or false.');
  if (on && right === 'admin') requireLending(user);
  const done = (await deps.tokens.setRight(user.sub, ref, right, on)) ?? refuse(404, 'not_found', 'That connection is not there any more.');
  if (done.was !== on) await (right === 'admin' ? recordAdminRight : recordChangesRight)(deps, user.sub, ref, on, await nameOf());
}

/** Refuses anyone who has no administrator rights to lend to an assistant at the moment. */
export function requireLending(user: SessionUser): void {
  if (!user.isAdmin) refuse(403, 'forbidden', 'Only an administrator has administrator rights to lend to an assistant.');
}

// ---------------------------------------------------------------------------------------------
// signing out everywhere
// ---------------------------------------------------------------------------------------------

/**
 * Signs an account out of every browser on every device, the caller's own included, and (unless `assistants` is
 * false) ends every app it connected and every personal token. By its holder, or by an administrator for a member.
 * The identity provider comes first: if it cannot be reached nothing has changed yet and it can be tried again.
 */
export async function signOutEverywhere(deps: AppDeps, by: By, sub: string, assistants: boolean): Promise<void> {
  // no refresh token works again, so nothing new can be had for an old session …
  await deps.auth.signOutEverywhere(sub);
  // … then the ID tokens that are out are refused, in every warm function at once …
  await endIdTokens(deps.kv, sub, deps.now());
  // … and last what the sessions could have made in the meantime
  if (assistants) await deps.tokens.revokeAllForUser(sub);
  deps.forgetUser(sub);
  await writeAudit(deps.db, deps.now(), by, { action: 'signed-out-everywhere', target: sub, reason: '', detail: { assistants } });
  deps.log('signed_out_everywhere', { target: sub, by: by.sub, assistants });
}

// ---------------------------------------------------------------------------------------------
// accounts
// ---------------------------------------------------------------------------------------------

/** One row per account, with what the identity provider says of it. */
export async function listAccounts(deps: AppDeps) {
  const [accounts, users, snap] = await Promise.all([deps.profiles.list(), deps.auth.listUsers({ limit: 2000 }), deps.tree.get()]);
  const identity = new Map(users.map((u) => [u.sub, u]));
  return accounts.map((p) => {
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
      personName: nameOf(snap, personId),
      // made in the user pool without saying who it is, and not linked by an administrator yet
      unlinked: p.status === 'unlinked',
      linkStatus: personId !== null ? linkStatusOf(p) : ('none' as const),
      // settled: the member has answered "Is this you?" with yes; setup: the step their first sign-in is at
      settled: identitySettled(p),
      setup: p.setupState ?? 'confirm-identity',
      researchConsent: personId !== null && p.researchConsent === true,
      researchConsentAt: p.researchConsentAt ?? null,
      // two-factor sign-in as recorded at enrolment or, for a factor set up in the user pool, at its first use (null: not set up yet, or reset)
      mfa: p.mfa === 'choosing' ? ('email' as const) : (p.mfa ?? null),
      mfaSetAt: p.mfaSetAt ?? null,
      mfaResetAt: p.mfaResetAt ?? null,
      // the last time the account signed in or renewed its session (to the quarter hour)
      lastSeenAt: p.lastSeenAt ?? null,
      invitedBy: p.invitedBy ?? null,
    };
  });
}

async function accountOf(deps: AppDeps, sub: unknown): Promise<{ sub: string; profile: Profile }> {
  if (!isSub(sub)) return refuse(404, 'not_found', 'There is no such account.');
  const profile = await deps.profiles.get(sub, { fresh: true });
  return profile.exists === true ? { sub, profile } : refuse(404, 'not_found', 'There is no such account.');
}

/**
 * `personId` with `add`, `confirm` and `unlink`, and `from` with `set`: who the caller saw the account linked to (refused when
 * it has moved since). `unconfirmed`: and that it was a link its member had made, which nobody had confirmed.
 */
export type LinkChange =
  | { set: unknown; livingConfirmed?: unknown; from?: unknown; unconfirmed?: boolean }
  | { add: Record<string, unknown>; personId?: unknown }
  | { confirm: true; personId?: unknown }
  | { unlink: true; personId?: unknown; unconfirmed?: boolean };

/** What stays behind on the page of the person a member was not: entries of theirs that are on it, and changes to that page they had asked for. */
export interface LeftBehind {
  personId: string;
  onPage: number;
  changes: number;
  /** They had added that person themselves (core/joined.ts), who is out of the tree now; `parent`: the one they had named with them, and whether that person stays, because others hang on them. */
  gone?: { parent?: { name: string; stays: boolean } };
}
async function leftBehind(deps: AppDeps, sub: string, personId: string, join: Join | null): Promise<LeftBehind> {
  const there = async (id: string): Promise<boolean> => (await deps.db.query('SELECT 1 FROM fh.person WHERE id = $1', [id])).length > 0;
  if (join && !(await there(personId))) {
    const parent = join.parent?.made && join.parent.id ? { name: join.parent.name, stays: await there(join.parent.id) } : undefined;
    return { personId, onPage: 0, changes: 0, gone: parent ? { parent } : {} };
  }
  const changes = Number((await deps.db.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.suggestion WHERE author_id = $1 AND person_id = $2 AND status = 'pending' AND hidden_at IS NULL", [sub, personId]))[0].n);
  return { personId, onPage: (await addedAs(deps.db, sub, personId)).onPage, changes };
}

/**
 * Who an account is in the tree.
 *  - `set`: links or re-links the account to that person: someone living, not a child, who has no account
 *    (409 person_taken; 409 not_marked_living until `livingConfirmed`, for someone the record only has no death for). An unlinked account becomes active; its member is asked "Is this you?" again.
 *  - `unlink`: takes the person away: the account is unlinked, its research consent is off, its tokens are
 *    revoked, and it sees no family data.
 *  - `add`: a member who linked themselves is somebody the record does not have: the person is made and the link moves to
 *    them, settled (core/setup.ts `addInstead`). Not through an assistant.
 *  A link the member made themselves that is set to somebody else, or taken away, takes with it all they added that no
 *  administrator has approved (core/profile.ts `relink`, `unlink`); `left` says what stays on the first person's page.
 *  A person the member had added to the tree themselves (core/joining.ts) goes out of the record when the account leaves them (`left.gone`).
 *  - `confirm`: a link the member made themselves becomes an administrator's (it can open their branch from now on), and
 *    whoever they had added with it is as sure as the rest of the record.
 */
export async function linkAccount(deps: AppDeps, admin: By, account: unknown, change: LinkChange, how: How = {}): Promise<{ personId: string | null; linkStatus: LinkStatus; left?: LeftBehind }> {
  const { sub, profile: current } = await accountOf(deps, account);
  await refuseAdministrators(deps, admin, sub, how);
  // (taking an account off a person is always possible)
  if (!('unlink' in change)) await refuseUnverified(deps, sub, how);
  const seen = 'set' in change ? change.from : change.personId;
  if (seen !== undefined && seen !== (current.personId ?? null)) refuse(409, 'link_changed', 'That account has been linked to someone else since the page was loaded. Reload and check again.');
  // what the write itself is held to: the link as it is here, or was on the page
  const was = typeof current.personId === 'string' && seen !== undefined ? { was: { personId: current.personId, unconfirmed: 'unconfirmed' in change && change.unconfirmed === true } } : undefined;
  const from = current.linkStatus === 'pending' && typeof current.personId === 'string' ? current.personId : null;
  const join = from === null ? null : await joinOf(deps.db, sub, from);
  // (taking a person out of the record is a person's to do, on the site)
  if (how.via && join && !('confirm' in change)) return refuse(403, 'needs_person', 'They added themselves to the tree, and taking the account off that entry removes the entry. A person decides that on the site, on the Identity page, not an assistant.');
  const left = async (): Promise<{ left?: LeftBehind }> => (from === null ? {} : { left: await leftBehind(deps, sub, from, join) });
  const changed = () => {
    deps.research.invalidate();
    // (what they had added there may have left the person's page with them)
    deps.tree.invalidate();
    deps.forgetUser(sub);
  };
  try {
    if ('set' in change) {
      const snap = await deps.tree.get();
      const person = accountPerson(snap, change.set) ?? refuse(400, 'invalid_person', 'Choose someone in the record who is living and not a child.');
      refuseUnlessLiving(snap, person.id, how, change.livingConfirmed);
      const saved = await deps.profiles.relink(sub, person.id, admin.sub, was);
      await deps.setup.arrived(sub);
      changed();
      // (on the site the account row itself keeps who linked it and when; what an assistant does is always in the audit trail)
      if (how.via) await audit(deps, admin, how, { action: 'link-confirmed', kind: 'account', target: sub, reason: '', detail: { set: true } });
      log(deps, how, 'link_set', { target: sub, by: admin.sub });
      return { personId: person.id, linkStatus: linkStatusOf(saved), ...(from === person.id ? {} : await left()) };
    }
    if ('add' in change) {
      if (how.via) return refuse(403, 'needs_person', 'A person adds somebody to the tree on the site, on the Identity page, not an assistant.');
      const made = await deps.setup.addInstead(admin as SessionUser, sub, { ...change.add, personId: change.personId });
      await deps.setup.arrived(sub);
      changed();
      log(deps, how, 'link_set', { target: sub, by: admin.sub });
      return { personId: made.personId, linkStatus: 'confirmed', ...(await left()) };
    }
    if (current.personId === null || current.personId === undefined) return refuse(409, 'no_link', 'That account is not linked to anyone in the tree.');
    if ('confirm' in change) {
      if (how.via) refuseUnlessLiving(await deps.tree.get(), current.personId, how, false);
      if (current.linkStatus === 'pending') {
        const at = new Date(deps.now()).toISOString(), personId = current.personId;
        await deps.db.tx(async (q) => {
          if (!(await q.execute("UPDATE fh.account SET link_state = 'confirmed', link_decided_at = $2, link_decided_by = $3, updated_at = $2 WHERE id = $1 AND person_id = $4 AND link_state = 'self-confirmed'", [sub, at, admin.sub, personId]))) refuse(409, 'link_changed', 'That account has been decided about since the page was loaded. Reload and check again.');
          const added = await joinOf(q, sub, personId);
          if (added) await confirmJoin(q, added, at);
        });
        await deps.setup.arrived(sub);
        await audit(deps, admin, how, { action: 'link-confirmed', kind: 'account', target: sub, reason: '' });
        changed();
      }
      return { personId: current.personId, linkStatus: 'confirmed' };
    }
    await deps.profiles.unlink(sub, admin.sub, was);
    await deps.setup.arrived(sub);
    // no function goes on serving the record from the row it holds …
    await endIdTokens(deps.kv, sub, deps.now());
    // … and what the account could reach by token goes with its access to the record
    await deps.tokens.revokeAllForUser(sub);
    changed();
    await audit(deps, admin, how, { action: 'link-removed', kind: 'account', target: sub, reason: '' });
    log(deps, how, 'link_removed', { target: sub, by: admin.sub });
    return { personId: null, linkStatus: 'none', ...(await left()) };
  } catch (e) {
    if (e instanceof AccountError && e.code === 'link_changed') return refuse(409, 'link_changed', e.message);
    if (e instanceof AccountError) return e.code === 'person_taken' ? refuse(409, 'person_taken', 'That person already has an account. One account per person.') : refuse(404, 'not_found', 'There is no such account.');
    throw e;
  }
}

/** Disabling ends the account's sessions and agent tokens at once; the person row stays. Its holder is told. Throws AdminError too (core/admin.ts `hide`). */
export async function setAccountDisabled(deps: AppDeps, admin: SessionUser, account: unknown, disabled: boolean, reason: unknown, how: How = {}): Promise<void> {
  if (!isSub(account)) return refuse(404, 'not_found', 'There is no such account.');
  if (account === admin.sub) refuse(400, 'cannot_change_self', 'You cannot disable your own account.');
  await refuseAdministrators(deps, admin, account, how);
  try {
    await deps.admin.hide(admin, { kind: 'account', id: account, reason: typeof reason === 'string' && reason.trim() ? reason : 'Disabled on the Users page' }, disabled, how.via ? { via: how.via } : undefined);
  } catch (e) {
    if (e instanceof AuthError) return refuse(404, 'not_found', 'There is no such account.');
    throw e;
  }
  log(deps, how, 'user_disabled', { target: account, disabled, by: admin.sub });
}
