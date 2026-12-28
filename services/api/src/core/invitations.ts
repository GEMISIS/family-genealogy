/**
 * Invitations the site sends by email: an administrator gives a relative's address, and the relative joins with the link
 * that arrives there. The invite itself is an ordinary one for one named person (core/invites.ts), with three differences.
 *
 *  - It belongs to its address. The link opens a page that has no field for one, and `POST /api/auth/join`
 *    (routes/auth.ts) takes the address from the invite. The ordinary registration route does not accept it.
 *  - Nobody is shown the link: it is in the email and nowhere else. Sending it again makes a new one and ends the one
 *    before; so does an invitation of the same person at another address (the first may have gone to a stranger).
 *  - The account it makes is confirmed AND settled: an administrator said who has this mailbox, and only that mailbox
 *    can use the link and receive the sign-in code after it. The member is told whose page is theirs and may say "This
 *    is not me" (core/setup.ts), and is not asked first.
 *
 * What proves the mailbox: the link, which was sent nowhere else, and then the code of the first sign-in, which goes to
 * the same address and which Cognito insists on. So a link that was forwarded or read over a shoulder is not enough: whoever
 * has it can choose a password and gets no further, and the owner of the mailbox opens the link again and
 * chooses their own. Until the first sign-in is finished the account is `pending`, and nothing else is spent for good.
 *
 * Only an administrator on the site sends one (routes/admin.ts). There is no `via` here and no tool that leads here:
 * an assistant makes invites with core/accounts.ts `invitePerson`, which emails nothing to anyone but its administrator.
 * So the few words an administrator may add are their own, and may stand in the email.
 */
import { createHash } from 'node:crypto';
import type { Queryable } from '../db/types';
import type { AppDeps } from '../deps';
import type { By, InviteeInput } from './accounts';
import { accountPerson, checkInvitee, creating, dropBegun, dropRegistration, refuse } from './accounts';
import { writeAudit } from './audit';
import type { Invite, UsableInvite } from './invites';
import { createInvite, findInvite, forgetInvite, holdsAddresses, renewEmailed, revokeEmailed } from './invites';
import { maskEmail } from './notices';
import { allowToday, allowWithin } from './rate';
import { asEmail, asText } from './validate';

/** Invitations one administrator may send in a day, those sent again included. */
export const INVITATIONS_PER_DAY = 20;
/** And how many one address is sent, by all of them together: nobody's mailbox can be filled from here. */
export const INVITATIONS_PER_ADDRESS = 3;
export const INVITATIONS_PER_ADDRESS_IN_30_DAYS = 8;
const THIRTY_DAYS = 30 * 86400;
/** The words an administrator may add. */
export const INVITATION_WORDS_MAX = 300;

const ID = /^[0-9a-f]{16}$/;

/** Whether the site can send one: its mail goes to anyone, and its database has where to keep the address (migration 020). */
export const canInviteByEmail = async (deps: AppDeps): Promise<boolean> => deps.config.emailCodes === true && (await holdsAddresses(deps.db));

async function requireMail(deps: AppDeps): Promise<void> {
  if (!(await canInviteByEmail(deps))) refuse(409, 'mail_off', 'This site cannot email people who are not members yet. Copy a link and send it yourself.');
}

async function countIt(deps: AppDeps, admin: By, email: string): Promise<void> {
  const key = `invited-${createHash('sha256').update(email, 'utf8').digest('hex').slice(0, 32)}`;
  if (!(await allowToday(deps.kv, key, 'invitation', INVITATIONS_PER_ADDRESS, deps.now())) || !(await allowWithin(deps.kv, key, 'invitation', INVITATIONS_PER_ADDRESS_IN_30_DAYS, THIRTY_DAYS, deps.now()))) {
    deps.log('invitation_limit', { scope: 'address' });
    refuse(429, 'too_many_to_address', 'That address has been sent as many invitations as one address gets for now. Ask them to look in their spam folder, or copy a link and send it yourself.');
  }
  if (!(await allowToday(deps.kv, admin.sub, 'invitations', INVITATIONS_PER_DAY, deps.now()))) {
    deps.log('invitation_limit', { scope: 'administrator' });
    refuse(429, 'too_many_invites', `At most ${INVITATIONS_PER_DAY} invitations a day can be sent by email. More can be sent tomorrow, or as links you pass on yourself.`);
  }
}

function wordsOf(message: unknown): string {
  if (message === undefined || message === null || message === '') return '';
  return asText(message, { max: INVITATION_WORDS_MAX, multiline: true }) ?? refuse(400, 'invalid_message', `Your own words can be at most ${INVITATION_WORDS_MAX} characters of plain text.`);
}

/** The administrator as the record names them, or null when they are nobody in it. */
async function nameOf(deps: AppDeps, sub: string): Promise<string | null> {
  const { personId } = await deps.profiles.get(sub);
  const { index } = await deps.tree.get();
  const at = personId ? index.pos.get(personId) : undefined;
  return at === undefined ? null : index.people[at].name;
}

const send = async (deps: AppDeps, admin: By, invite: Invite & { code: string }, person: string, words: string): Promise<boolean> =>
  deps.notices.invitation(invite.email as string, { code: invite.code, person, invitedBy: await nameOf(deps, admin.sub), until: invite.expiresAt * 1000, words });

const NOT_SENT = 'The email could not be sent just now. Nothing was changed: try again in a minute, or copy a link and send it yourself.';

/** Whatever else was emailed for this person and is still unused ends: one link at a time, at one address. */
async function endOthers(q: Queryable, deps: AppDeps, admin: By, personId: string, but: string): Promise<void> {
  for (const id of await revokeEmailed(q, personId, admin.sub, deps.now(), but)) await writeAudit(q, deps.now(), admin, { action: 'invite-revoked', target: id, reason: '', detail: { replaced: true } });
}

/** Whether the address belongs to an account that is in use (one that was begun and never finished makes way). */
async function addressTaken(deps: AppDeps, email: string): Promise<boolean> {
  return (await deps.db.query("SELECT 1 FROM fh.account a WHERE a.email = $1 AND a.status <> 'pending' AND NOT (a.status = 'unlinked' AND a.last_seen_at IS NULL AND EXISTS (SELECT 1 FROM fh.invite_use u WHERE u.account_id = a.id AND u.confirmed_at IS NULL))", [email])).length > 0;
}

/** Sends an invitation for one person to one address. The answer never has the code. */
export async function inviteByEmail(deps: AppDeps, admin: By, input: InviteeInput & { email?: unknown; message?: unknown; label?: unknown }): Promise<Invite> {
  await requireMail(deps);
  const email = asEmail(input.email) ?? refuse(400, 'invalid_email', 'Enter a full email address, like name@example.org.');
  const words = wordsOf(input.message);
  // (an account of theirs that was begun with an earlier invitation and never finished is no account)
  const begun = typeof input.personId === 'string' ? (await deps.db.query<{ id: string }>("SELECT a.id FROM fh.account a JOIN fh.invite i ON i.used_by = a.id WHERE a.person_id = $1 AND a.status = 'pending' AND i.email IS NOT NULL", [input.personId]))[0]?.id : undefined;
  const { person, days } = await checkInvitee(deps, input, {}, begun);
  // the Accounts page shows an administrator every address that has an account: this says no more
  if (await addressTaken(deps, email)) refuse(409, 'address_has_account', 'That address has an account already: it is on the Accounts page.');
  await countIt(deps, admin, email);
  const invite = await creating(() => createInvite(deps.db, { personId: person.id, label: input.label, expiresDays: days, email }, admin.sub, deps.now()));
  if (!(await send(deps, admin, invite, person.name, words))) {
    await forgetInvite(deps.db, invite.id);
    return refuse(502, 'mail_failed', NOT_SENT);
  }
  // only now that this one is on its way: whatever was sent for them before ends
  if (begun) await dropRegistration(deps, begun);
  await deps.db.tx(async (q) => {
    await endOthers(q, deps, admin, person.id, invite.id);
    await writeAudit(q, deps.now(), admin, { action: 'invite-created', target: invite.id, reason: '', detail: { days, emailed: true, person: person.id, to: email } });
  });
  deps.log('invite_emailed', { invite: invite.id, by: admin.sub });
  return { ...invite, code: undefined };
}

/** Sends an invitation again: a new link that lasts as long as the first did, and the one before stops working. */
export async function sendAgain(deps: AppDeps, admin: By, id: unknown, input: { message?: unknown }): Promise<Invite> {
  await requireMail(deps);
  const words = wordsOf(input.message);
  const row = typeof id === 'string' && ID.test(id) ? (await deps.db.query<{ person_id: string; email: string | null; used_by: string | null; revoked: boolean; begun: boolean }>("SELECT i.person_id, i.email, i.used_by, i.revoked_at IS NOT NULL AS revoked, COALESCE(a.status = 'pending', false) AS begun FROM fh.invite i LEFT JOIN fh.account a ON a.id = i.used_by WHERE i.id = $1", [id]))[0] : undefined;
  if (!row || typeof id !== 'string') return refuse(404, 'not_found', 'There is no such invite.');
  if (row.email === null) return refuse(409, 'not_emailed', 'The site did not send this invite. Revoke it and make another.');
  if (row.revoked || (row.used_by !== null && !row.begun)) return refuse(409, 'invite_used', 'That invite has been used or was revoked. Make a new one.');
  const { person } = await checkInvitee(deps, { personId: row.person_id, expiresDays: 1, livingConfirmed: true }, {}, row.begun ? (row.used_by as string) : undefined);
  if (await addressTaken(deps, row.email)) refuse(409, 'address_has_account', 'That address has an account already: it is on the Accounts page.');
  await countIt(deps, admin, row.email);
  if (row.begun) await dropBegun(deps, id);
  const renewed = (await renewEmailed(deps.db, id, deps.now())) ?? refuse(409, 'invite_used', 'That invite has been used or was revoked. Make a new one.');
  if (!(await send(deps, admin, renewed.invite, person.name, words))) {
    await renewed.undo();
    return refuse(502, 'mail_failed', NOT_SENT);
  }
  await deps.db.tx(async (q) => {
    await endOthers(q, deps, admin, person.id, id);
    await writeAudit(q, deps.now(), admin, { action: 'invite-sent-again', target: id, reason: '', detail: { person: person.id, to: row.email as string } });
  });
  deps.log('invite_emailed', { invite: id, by: admin.sub, again: true });
  return { ...renewed.invite, code: undefined };
}

/** An emailed invitation that can still be taken up, by its code: unused, or used by someone who has not finished their first sign-in; and with nobody in the way (an account of that address or person made since, or a user in the pool). */
export async function openInvitation(deps: AppDeps, code: unknown): Promise<{ invite: UsableInvite & { email: string }; person: { id: string; name: string } } | null> {
  const invite = await findInvite(deps.db, code, deps.now());
  if (!invite || invite.email === null) return null;
  // they may have died, or been merged away, since
  const person = accountPerson(await deps.tree.get(), invite.personId);
  if (!person) return null;
  if (invite.usedBy !== null) {
    if ((await deps.profiles.get(invite.usedBy, { fresh: true })).status !== 'pending') return null;
  } else {
    if ((await addressTaken(deps, invite.email)) || (await deps.db.query('SELECT 1 FROM fh.account WHERE person_id = $1 AND email <> $2', [person.id, invite.email])).length) return null;
    // (somebody who registers there and has not finished has a user, and makes way: any other is somebody's)
    if (!(await deps.db.query('SELECT 1 FROM fh.account WHERE email = $1', [invite.email])).length && (await deps.auth.hasUser(invite.email))) return null;
  }
  return { invite: { ...invite, email: invite.email }, person };
}

/** What the page behind the link says before anything is chosen: what the email said already. The address is masked. */
export async function invitationView(deps: AppDeps, code: unknown): Promise<Record<string, unknown> | null> {
  const open = await openInvitation(deps, code);
  return open && { person: open.person.name, invitedBy: await nameOf(deps, open.invite.createdBy), sentTo: maskEmail(open.invite.email), expiresAt: open.invite.expiresAt };
}
