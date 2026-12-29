/**
 * Invites: the gate on registration. KEY RULE: only an administrator can invite.
 *
 * Two kinds, and both ALWAYS expire: the admin says after how many days (1 to 30; there is no
 * default that lasts for ever and no way to make a permanent code).
 *
 *  - A person invite (`fh.invite`) is made for ONE named person in the tree and works once. Whoever
 *    registers with it becomes the account of that person.
 *  - A group invite (`fh.group_invite`) is for nobody in particular: a label ("Alder cousins") and a
 *    number of places (1 to 50, 10 unless the admin says otherwise). Each registration takes a place
 *    until the link expires, is revoked or is full. The account it makes is tied to nobody; when its
 *    member picks themselves in the tree, an administrator approves the link before anything of the
 *    family opens (core/setup.ts, `claim`), because a group link can be forwarded to anyone. Who
 *    joined with which group invite is kept in `fh.invite_use`.
 *
 * A person invite may be one the site itself sent by email (`email`: core/invitations.ts). It admits that address and no
 * other, through a route of its own (`POST /api/auth/join`); its code is in that one message, longer than a code
 * somebody may have to type, and no administrator is shown it.
 *
 * A code is looked up by its SHA-256 (`code_hash`, the key). The code of an invite whose link an administrator
 * passes on by hand is kept beside it (`code`, migration 024) for as long as the invite can be used, so that the
 * Invites page can give the link again; revoking wipes it, and it is given to administrators on the site only
 * (`linkOf`), never to an assistant. The code of an invite the site emailed is in that one message and nowhere
 * else. Spending an invite is one conditional UPDATE inside the transaction that also
 * creates the account row (routes/auth.ts): for a person invite `used_at IS NULL AND revoked_at IS
 * NULL AND expires_at > now`, for a group invite `uses < max_uses AND revoked_at IS NULL AND
 * expires_at > now` with `uses = uses + 1`. So of two registrations racing for one code, or for the
 * last place of a group, exactly one gets it. Used, full, expired and revoked invites stay listed, so
 * the admin's page can say what became of each.
 */
import { createHash, randomInt } from 'node:crypto';
import type { Db, Queryable, Row } from '../db/types';
import { isDuplicate, sqlState } from '../db/types';
import { iso } from './profile';
import { asText, isId } from './validate';
import { placeOfAccount } from './waiting';

export type InviteKind = 'person' | 'group';
/** person invites: unused, used, expired, revoked. group invites: open (places left), full, expired, revoked. */
export type InviteStatus = 'unused' | 'used' | 'expired' | 'revoked' | 'open' | 'full';

/** Someone who registered with a group invite, as the admin page shows them. */
export interface InviteJoin {
  accountId: string;
  /** null once the account has been removed. */
  email: string | null;
  /** ISO time they registered. */
  at: string;
  /** They entered the emailed registration code (or have signed in since). */
  confirmed: boolean;
  /** The person the account is linked to. */
  personId: string | null;
  /** They said so themselves, and no administrator has confirmed it yet. */
  unconfirmed?: true;
  /** The person they said they are, where that waits for an administrator. */
  claimPersonId: string | null;
}

export interface Invite {
  /** What the admin pages call it by: the first 16 hex digits of the code's hash. */
  id: string;
  kind: InviteKind;
  /** On the invite `createInvite` returns, and on a listed one whose code is kept (never an emailed one). Read it for an administrator through `linkOf`. */
  code?: string;
  /** The person in the tree a person invite is for; null for a group invite. */
  personId: string | null;
  /** A person invite's note for the admin; a group invite's name ("Alder cousins"). */
  label: string;
  /** Seconds since the epoch. */
  expiresAt: number;
  /** ISO timestamp. */
  created: string;
  createdBy: string;
  /** Person invites: the account that registered with it (its email, when the account still exists), and when (ISO). */
  usedBy: string | null;
  usedAt: string | null;
  revokedAt: string | null;
  /** The address the site sent it to, and when last (ISO); null for one whose link an administrator passes on. For administrators only. */
  email: string | null;
  sentAt: string | null;
  /** Person invites: whoever used it has not entered the code of their first sign-in (or of their registration) yet. */
  waiting?: boolean;
  /** Person invites: an administrator's assistant made it, and was not given the link (core/accounts.ts `invites`, from the audit trail). */
  viaAssistant?: boolean;
  /** Group invites: how many may join, how many have, and who. */
  maxUses?: number;
  uses?: number;
  joined?: InviteJoin[];
}

/** The longest an invite may last. There is no shorter-than-a-day and no permanent invite. */
export const INVITE_MAX_DAYS = 30;
/** Places on a group invite: the most an admin may give, and what it has unless they say otherwise. */
export const GROUP_MAX_USES = 50;
export const GROUP_DEFAULT_USES = 10;
// no 0/O, 1/I/L: codes get read out over the phone
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/**
 * The one normal form of a code: upper case, letters and digits only. A whole invite link pasted in
 * place of the code (`…/invite#CODE`, or the older `…/#register-CODE`) is read as its code.
 */
export function normalizeInviteCode(code: unknown): string {
  if (typeof code !== 'string') return '';
  let c = code.slice(0, 300);
  const hash = c.lastIndexOf('#');
  if (hash >= 0) c = c.slice(hash + 1).replace(/^\s*register-/i, '');
  return c.slice(0, 200).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** A code in an email is never typed: twice as long (about 119 bits), and known by its length to the page that opens it (web/src/invitation.ts). */
export const EMAILED_CODE_LENGTH = 24;

/** Twelve random characters (about 59 bits), unless more are asked for. */
export function generateInviteCode(length = 12): string {
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

/** What is stored of a code. */
export const inviteHash = (code: string): string => createHash('sha256').update(normalizeInviteCode(code), 'utf8').digest('hex');
const idOf = (hash: string) => hash.slice(0, 16);

export class InviteError extends Error {
  constructor(
    readonly code: 'invalid' | 'exists' | 'used' | 'not_found',
    message: string,
  ) {
    super(message);
    this.name = 'InviteError';
  }
}

interface InviteRow extends Row {
  code_hash: string;
  id: string;
  person_id: string;
  label: string | null;
  created_by: string;
  expires_at: Date | string;
  used_at: Date | string | null;
  used_by: string | null;
  revoked_at: Date | string | null;
  created_at: Date | string;
  email: string | null;
  sent_at: Date | string | null;
  /** Migration 024: the code itself, for an invite passed on by hand. */
  code?: string | null;
  used_email?: string | null;
  used_status?: string | null;
}

interface GroupRow extends Row {
  code_hash: string;
  id: string;
  label: string;
  max_uses: number | string;
  uses: number | string;
  created_by: string;
  expires_at: Date | string;
  revoked_at: Date | string | null;
  created_at: Date | string;
  /** Migration 024: the code itself. */
  code?: string | null;
}

const epoch = (v: Date | string): number => Math.floor(new Date(v).getTime() / 1000);

function toInvite(r: InviteRow): Invite {
  return {
    id: r.id,
    kind: 'person',
    personId: r.person_id,
    label: r.label ?? '',
    expiresAt: epoch(r.expires_at),
    created: iso(r.created_at) ?? '',
    createdBy: r.created_by,
    usedBy: r.used_at !== null ? (r.used_email ?? r.used_by ?? '') : null,
    usedAt: iso(r.used_at),
    revokedAt: iso(r.revoked_at),
    email: r.email ?? null,
    sentAt: iso(r.sent_at ?? null),
    ...(r.used_at !== null && r.used_status === 'pending' ? { waiting: true } : {}),
    ...(typeof r.code === 'string' && r.code && !r.email ? { code: r.code } : {}),
  };
}

function toGroup(r: GroupRow, joined: InviteJoin[]): Invite {
  return {
    id: r.id,
    kind: 'group',
    personId: null,
    label: r.label,
    expiresAt: epoch(r.expires_at),
    created: iso(r.created_at) ?? '',
    createdBy: r.created_by,
    usedBy: null,
    usedAt: null,
    revokedAt: iso(r.revoked_at),
    email: null,
    sentAt: null,
    maxUses: Number(r.max_uses),
    uses: Number(r.uses),
    joined,
    ...(typeof r.code === 'string' && r.code ? { code: r.code } : {}),
  };
}

/**
 * The code of an invite, for an administrator who wants its link again: only while the invite can still admit
 * someone (`unused`, or `open` with a place left), and never for one the site emailed. Null otherwise, and for
 * an invite made before codes were kept.
 */
export function linkOf(invite: Invite, nowMs: number): string | null {
  if (!invite.code || invite.email) return null;
  const status = inviteStatus(invite, nowMs);
  return status === 'unused' || status === 'open' ? invite.code : null;
}

export function inviteStatus(invite: Invite, nowMs: number): InviteStatus {
  if (invite.revokedAt !== null) return 'revoked';
  if (invite.kind === 'group') {
    if (!(invite.expiresAt > Math.floor(nowMs / 1000))) return 'expired';
    return (invite.uses ?? 0) >= (invite.maxUses ?? 0) ? 'full' : 'open';
  }
  if (invite.usedAt !== null || invite.usedBy !== null) return 'used';
  return invite.expiresAt > Math.floor(nowMs / 1000) ? 'unused' : 'expired';
}

export interface CreateInviteInput {
  /** Required: the person in the tree the invite is for. The caller checks that they are in the record. */
  personId?: unknown;
  label?: unknown;
  /** Required: a whole number of days from 1 to INVITE_MAX_DAYS. */
  expiresDays?: unknown;
  /** The one address that may use it, in its normal form (`asEmail`), when the site sends it there. */
  email?: string;
}

export interface CreateGroupInviteInput {
  /** Required: what the admin calls the group ("Alder cousins"). */
  label?: unknown;
  /** Required: a whole number of days from 1 to INVITE_MAX_DAYS. */
  expiresDays?: unknown;
  /** How many people may join with it: a whole number from 1 to GROUP_MAX_USES; GROUP_DEFAULT_USES when left out. */
  maxUses?: unknown;
}

function expiryDays(days: unknown): number {
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > INVITE_MAX_DAYS) {
    throw new InviteError('invalid', `Say how many days the invite lasts: a whole number from 1 to ${INVITE_MAX_DAYS}. Every invite expires.`);
  }
  return days;
}

/** Inserts a new code into one of the two tables, trying again on the (very unlikely) clash of hashes. */
async function insertCode(db: Queryable, insert: (hash: string, code: string) => Promise<unknown>, length?: number): Promise<{ code: string; hash: string }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = generateInviteCode(length);
    const hash = inviteHash(code);
    try {
      // a code is looked up in both tables: never one whose hash the other kind holds
      if ((await db.query('SELECT 1 FROM fh.invite WHERE code_hash = $1 OR id = $2 UNION ALL SELECT 1 FROM fh.group_invite WHERE code_hash = $1 OR id = $2', [hash, idOf(hash)])).length) continue;
      await insert(hash, code);
    } catch (e) {
      if (isDuplicate(e)) continue;
      throw e;
    }
    return { code, hash };
  }
  throw new InviteError('exists', 'Could not make a new code. Try again.');
}

/** Admin only: the caller is responsible for that check, and for checking the person against the record. */
export async function createInvite(db: Queryable, input: CreateInviteInput, createdBy: string, nowMs: number): Promise<Invite & { code: string }> {
  if (!isId(input.personId)) throw new InviteError('invalid', 'Choose the person in the tree this invite is for.');
  const personId = input.personId;
  let label = '';
  if (input.label !== undefined && input.label !== null && input.label !== '') {
    const l = asText(input.label, { max: 80, noAngles: true });
    if (l === null) throw new InviteError('invalid', 'The note must be plain text of at most 80 characters.');
    label = l;
  }
  const days = expiryDays(input.expiresDays);
  const created = new Date(nowMs).toISOString();
  const expires = new Date(nowMs + days * 86400_000).toISOString();
  const email = input.email ?? null;
  const { code, hash } = await insertCode(
    db,
    // (the columns of migration 020 are named only for an invite that has something in them)
    // (an emailed code is kept nowhere: it is in the message)
    (hash, code) => email === null ? db.execute('INSERT INTO fh.invite (code_hash, id, person_id, label, created_by, expires_at, created_at, updated_at, code) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8)', [hash, idOf(hash), personId, label || null, createdBy, expires, created, code]) : db.execute('INSERT INTO fh.invite (code_hash, id, person_id, label, created_by, expires_at, created_at, updated_at, email, sent_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9)', [hash, idOf(hash), personId, label || null, createdBy, expires, created, email, created]),
    email === null ? undefined : EMAILED_CODE_LENGTH,
  );
  return { id: idOf(hash), kind: 'person', code, personId, label, expiresAt: Math.floor(Date.parse(expires) / 1000), created, createdBy, usedBy: null, usedAt: null, revokedAt: null, email, sentAt: email === null ? null : created };
}

/** The row of an invite under another hash (the hash is its key, so it is written anew), with the code that hash is of where it is kept. False when it was used, revoked or changed in the meantime. */
async function rehash(q: Queryable, row: InviteRow, hash: string, expires: Date | string, sent: Date | string | null, at: string, code: string | null = null): Promise<boolean> {
  if (!(await q.execute('DELETE FROM fh.invite WHERE code_hash = $1 AND used_at IS NULL AND revoked_at IS NULL', [row.code_hash]))) return false;
  if (!row.email) await q.execute('INSERT INTO fh.invite (code_hash, id, person_id, label, created_by, expires_at, created_at, updated_at, code) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [hash, row.id, row.person_id, row.label, row.created_by, expires, row.created_at, at, code]);
  else await q.execute('INSERT INTO fh.invite (code_hash, id, person_id, label, created_by, expires_at, created_at, updated_at, email, sent_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [hash, row.id, row.person_id, row.label, row.created_by, expires, row.created_at, at, row.email, sent]);
  return true;
}

/**
 * An emailed invite made ready to be sent once more: a new code, the one before stops working, and it lasts as long
 * again as it did. Null when there is no such invite, or it was used or revoked. `undo` puts the earlier code back, for
 * when the new one could not be sent.
 */
export async function renewEmailed(db: Db, id: string, nowMs: number): Promise<{ invite: Invite & { code: string }; undo(): Promise<void> } | null> {
  const at = new Date(nowMs).toISOString();
  return db.tx(async (q) => {
    const row = (await q.query<InviteRow>('SELECT * FROM fh.invite WHERE id = $1 AND email IS NOT NULL AND used_at IS NULL AND revoked_at IS NULL', [id]))[0];
    if (!row) return null;
    const lasted = new Date(row.expires_at).getTime() - new Date(row.sent_at ?? row.created_at).getTime();
    const expires = new Date(nowMs + Math.min(INVITE_MAX_DAYS * 86400_000, Math.max(86400_000, lasted))).toISOString();
    const code = generateInviteCode(EMAILED_CODE_LENGTH), hash = inviteHash(code);
    if (!(await rehash(q, row, hash, expires, at, at))) return null;
    const now = { ...row, code_hash: hash, expires_at: expires, sent_at: at };
    return { invite: { ...toInvite(now), code }, undo: () => db.tx(async (back) => void (await rehash(back, now, row.code_hash, row.expires_at, row.sent_at, at))) };
  });
}

/** Ends what the site has emailed for a person and nobody has used: they have been sent another (`but`). Returns the ids of what ended. */
export async function revokeEmailed(q: Queryable, personId: string, by: string, nowMs: number, but: string): Promise<string[]> {
  const at = new Date(nowMs).toISOString();
  return (await q.query<{ id: string }>('UPDATE fh.invite SET revoked_at = $2, revoked_by = $3, updated_at = $2 WHERE person_id = $1 AND email IS NOT NULL AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2 AND id <> $4 RETURNING id', [personId, at, by, but])).map((r) => r.id);
}

/** An invite that was never sent (the mail service would not take it) leaves nothing behind. */
export async function forgetInvite(q: Queryable, id: string): Promise<void> {
  await q.execute('DELETE FROM fh.invite WHERE id = $1 AND used_at IS NULL', [id]);
}

/**
 * Withdraws a registration that was never finished, inside the caller's transaction: a person invite's waiting account,
 * or a group invite's that never got past its code (it is unlinked, as every account made with a group invite is, and
 * has not signed in, so it has added nothing: core/waiting.ts). Either gives its invite or place back. Asked here again: its code may have been entered a moment ago.
 */
export async function withdrawRegistration(q: Queryable, accountId: string, nowMs: number): Promise<boolean> {
  const n = await q.execute(
    `DELETE FROM fh.account WHERE id = $1 AND (status = 'pending'
       OR (status = 'unlinked' AND last_seen_at IS NULL AND id IN (SELECT account_id FROM fh.invite_use WHERE account_id = $1 AND confirmed_at IS NULL)))
       AND NOT EXISTS (SELECT 1 FROM fh.person WHERE id = $2)`,
    [accountId, placeOfAccount(accountId)],
  );
  if (!n) return false;
  await q.execute('UPDATE fh.invite SET used_at = NULL, used_by = NULL, updated_at = $2 WHERE used_by = $1', [accountId, new Date(nowMs).toISOString()]);
  await releaseGroupUse(q, accountId, nowMs);
  return true;
}

/**
 * A new code for a person invite that can still be used: the one before stops working, and everything else of the
 * invite stays. Null when there is no such invite, or it was used, revoked or ran out. Admin only: the caller checks.
 */
export async function renewCode(db: Db, id: string, nowMs: number): Promise<(Invite & { code: string }) | null> {
  const at = new Date(nowMs).toISOString();
  return db.tx(async (q) => {
    const row = (await q.query<InviteRow>('SELECT * FROM fh.invite WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2', [id, at]))[0];
    if (!row) return null;
    const code = generateInviteCode();
    return (await rehash(q, row, inviteHash(code), row.expires_at, row.sent_at, at, row.email ? null : code)) ? { ...toInvite(row), code } : null;
  });
}

/** Admin only: the caller is responsible for that check. */
export async function createGroupInvite(db: Queryable, input: CreateGroupInviteInput, createdBy: string, nowMs: number): Promise<Invite & { code: string }> {
  const label = asText(input.label, { min: 1, max: 80, noAngles: true });
  if (label === null) throw new InviteError('invalid', 'Give the group a name of at most 80 characters, for example “Alder cousins”.');
  const days = expiryDays(input.expiresDays);
  const maxUses = input.maxUses === undefined || input.maxUses === null ? GROUP_DEFAULT_USES : input.maxUses;
  if (typeof maxUses !== 'number' || !Number.isInteger(maxUses) || maxUses < 1 || maxUses > GROUP_MAX_USES) {
    throw new InviteError('invalid', `Say how many people may join with the link: a whole number from 1 to ${GROUP_MAX_USES}.`);
  }
  const created = new Date(nowMs).toISOString();
  const expires = new Date(nowMs + days * 86400_000).toISOString();
  const { code, hash } = await insertCode(db, (hash, code) =>
    db.execute('INSERT INTO fh.group_invite (code_hash, id, label, max_uses, uses, created_by, expires_at, created_at, updated_at, code) VALUES ($1, $2, $3, $4, 0, $5, $6, $7, $7, $8)', [hash, idOf(hash), label, maxUses, createdBy, expires, created, code]),
  );
  return { id: idOf(hash), kind: 'group', code, personId: null, label, expiresAt: Math.floor(Date.parse(expires) / 1000), created, createdBy, usedBy: null, usedAt: null, revokedAt: null, email: null, sentAt: null, maxUses, uses: 0, joined: [] };
}

/** Both kinds, newest first, group invites with who joined. Admin only: the caller is responsible for that check. */
export async function listInvites(db: Queryable): Promise<Invite[]> {
  const rows = await db.query<InviteRow>(
    'SELECT i.*, a.email AS used_email, a.status AS used_status FROM fh.invite i LEFT JOIN fh.account a ON a.id = i.used_by ORDER BY i.created_at DESC, i.id LIMIT 500',
  );
  const groups = await db.query<GroupRow>('SELECT code_hash, id, label, max_uses, uses, created_by, expires_at, revoked_at, created_at, code FROM fh.group_invite ORDER BY created_at DESC, id LIMIT 200');
  const joined = new Map<string, InviteJoin[]>();
  if (groups.length) {
    const uses = await db.query<Row>(
      `SELECT u.invite_id, u.account_id, u.used_at, u.confirmed_at, a.email, a.person_id, a.link_state, a.last_seen_at,
              (SELECT r.person_id FROM fh.identity_request r WHERE r.account_id = u.account_id AND r.status = 'pending' AND r.person_id IS NOT NULL ORDER BY r.created_at DESC LIMIT 1) AS claim_person_id
         FROM fh.invite_use u LEFT JOIN fh.account a ON a.id = u.account_id
        WHERE u.invite_id IN (SELECT id FROM fh.group_invite ORDER BY created_at DESC, id LIMIT 200)
        ORDER BY u.used_at, u.account_id`,
    );
    for (const u of uses) {
      const list = joined.get(String(u.invite_id)) ?? [];
      list.push({
        accountId: String(u.account_id),
        email: typeof u.email === 'string' ? u.email : null,
        at: iso(u.used_at as Date) ?? '',
        confirmed: u.confirmed_at !== null || u.last_seen_at !== null,
        personId: typeof u.person_id === 'string' ? u.person_id : null,
        ...(u.person_id !== null && u.link_state === 'self-confirmed' ? { unconfirmed: true as const } : {}),
        claimPersonId: typeof u.claim_person_id === 'string' ? u.claim_person_id : null,
      });
      joined.set(String(u.invite_id), list);
    }
  }
  // which ones an assistant made: the entry each invite has in the audit trail (core/accounts.ts)
  const made = rows.length ? await db.query<Row>("SELECT row_id, detail FROM fh.change_log WHERE table_name = 'invite' AND action = 'invite-created' AND detail IS NOT NULL") : [];
  const assisted = new Set(made.filter((r) => (r.detail as { via?: unknown }).via === 'assistant').map((r) => String(r.row_id)));
  const all = [...rows.map((r) => ({ ...toInvite(r), viaAssistant: assisted.has(r.id) })), ...groups.map((g) => toGroup(g, joined.get(g.id) ?? []))];
  return all.sort((a, b) => (a.created < b.created ? 1 : a.created > b.created ? -1 : a.id < b.id ? -1 : 1));
}

/**
 * Revokes an invite by its id. Admin only. A person invite that has been used is refused (`used`);
 * a group invite can be revoked at any time (the accounts already made with it stay), and revoking
 * one twice changes nothing.
 */
export async function revokeInvite(db: Queryable, id: unknown, by: string, nowMs: number): Promise<InviteKind> {
  const wanted = typeof id === 'string' ? id.toLowerCase() : '';
  const at = new Date(nowMs).toISOString();
  const rows = await db.query<InviteRow>('SELECT * FROM fh.invite WHERE id = $1', [wanted]);
  if (!rows.length) {
    if (!(await db.query('SELECT 1 FROM fh.group_invite WHERE id = $1', [wanted])).length) throw new InviteError('not_found', 'There is no such invite.');
    // (the kept code goes with it: a revoked link is never given again)
    await db.execute('UPDATE fh.group_invite SET revoked_at = $2, revoked_by = $3, updated_at = $2, code = NULL WHERE id = $1 AND revoked_at IS NULL', [wanted, at, by]);
    return 'group';
  }
  if (rows[0].used_at !== null) throw new InviteError('used', 'That invite has already been used. To stop the account, disable it on the Users page.');
  // conditional, so a registration that spends the invite at the same moment is not undone
  const done = await db.execute('UPDATE fh.invite SET revoked_at = $2, revoked_by = $3, updated_at = $2, code = NULL WHERE id = $1 AND used_at IS NULL', [wanted, at, by]);
  if (!done) throw new InviteError('used', 'That invite has already been used. To stop the account, disable it on the Users page.');
  return 'person';
}

export interface UsableInvite {
  kind: InviteKind;
  codeHash: string;
  id: string;
  /** A person invite's person; null for a group invite. */
  personId: string | null;
  createdBy: string;
  /** The one address it admits, for an invite the site emailed; null for one whose holder says their own. */
  email: string | null;
  /** Seconds since the epoch. */
  expiresAt: number;
  /** Person invites: the account that has already registered with it (and may finish that registration), if any. */
  usedBy: string | null;
  /** Group invites: every place is taken (only someone finishing their own registration may go on). */
  full: boolean;
}

/**
 * The invite behind a code, if it could still admit someone: not revoked and not expired. A person
 * invite is either unused or spent on a registration that has not been confirmed yet (`usedBy` names
 * that account); a group invite says whether it is `full`. Read-only.
 */
export async function findInvite(db: Queryable, code: unknown, nowMs: number): Promise<UsableInvite | null> {
  const c = normalizeInviteCode(code);
  if (c.length < 8 || c.length > 40) return null;
  const hash = inviteHash(c);
  const rows = await db.query<InviteRow>('SELECT * FROM fh.invite WHERE code_hash = $1', [hash]);
  const r = rows[0];
  if (r) {
    if (r.revoked_at !== null || !(new Date(r.expires_at).getTime() > nowMs)) return null;
    return { kind: 'person', codeHash: r.code_hash, id: r.id, personId: r.person_id, createdBy: r.created_by, email: r.email ?? null, expiresAt: epoch(r.expires_at), usedBy: r.used_at !== null ? (r.used_by ?? '') : null, full: false };
  }
  const g = (await db.query<GroupRow>('SELECT code_hash, id, label, max_uses, uses, created_by, expires_at, revoked_at, created_at FROM fh.group_invite WHERE code_hash = $1', [hash]))[0];
  if (!g || g.revoked_at !== null || !(new Date(g.expires_at).getTime() > nowMs)) return null;
  return { kind: 'group', codeHash: g.code_hash, id: g.id, personId: null, createdBy: g.created_by, email: null, expiresAt: epoch(g.expires_at), usedBy: null, full: Number(g.uses) >= Number(g.max_uses) };
}

/** Read-only check: would this code admit a new registration right now? */
export async function inviteUsable(db: Queryable, code: unknown, nowMs: number): Promise<boolean> {
  const invite = await findInvite(db, code, nowMs);
  return invite !== null && invite.usedBy === null && !invite.full;
}

/**
 * Spends a person invite for an account, inside the caller's transaction: one conditional UPDATE, so
 * it can be spent once. False when it was used, revoked or ran out in the meantime.
 */
export async function spendInvite(q: Queryable, codeHash: string, accountId: string, nowMs: number): Promise<boolean> {
  const at = new Date(nowMs).toISOString();
  return (await q.execute('UPDATE fh.invite SET used_at = $2, used_by = $3, updated_at = $2 WHERE code_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2', [codeHash, at, accountId])) === 1;
}

/**
 * Takes one place of a group invite for an account, inside the caller's transaction: one conditional
 * UPDATE (`uses < max_uses`, not revoked, not expired), then the record of who joined. False when the
 * link filled up, was revoked or ran out in the meantime. Of two registrations racing for the last
 * place, one UPDATE finds `uses = max_uses` and moves nothing (on Aurora DSQL the second of two
 * writers of one row fails at commit and is retried, and then finds it full).
 */
export async function spendGroupInvite(q: Queryable, codeHash: string, accountId: string, nowMs: number): Promise<boolean> {
  const at = new Date(nowMs).toISOString();
  const rows = await q.query<{ id: string }>('UPDATE fh.group_invite SET uses = uses + 1, updated_at = $2 WHERE code_hash = $1 AND revoked_at IS NULL AND expires_at > $2 AND uses < max_uses RETURNING id', [codeHash, at]);
  if (rows.length !== 1) return false;
  await q.execute('INSERT INTO fh.invite_use (account_id, invite_id, used_at, created_at, updated_at) VALUES ($1, $2, $3, $3, $3)', [accountId, rows[0].id, at]);
  return true;
}

/**
 * Gives back the place a registration took that was never finished (its account is being withdrawn),
 * inside the caller's transaction. Nothing for an account that did not join with a group invite.
 */
export async function releaseGroupUse(q: Queryable, accountId: string, nowMs: number): Promise<void> {
  const rows = await q.query<{ invite_id: string }>('DELETE FROM fh.invite_use WHERE account_id = $1 RETURNING invite_id', [accountId]);
  for (const r of rows) await q.execute('UPDATE fh.group_invite SET uses = uses - 1, updated_at = $2 WHERE id = $1 AND uses > 0', [r.invite_id, new Date(nowMs).toISOString()]);
}

/** Whether an account joined through a group invite, which may have been passed on to anyone. */
export async function joinedByGroup(q: Queryable, accountId: string): Promise<boolean> {
  try {
    return (await q.query('SELECT 1 FROM fh.invite_use WHERE account_id = $1', [accountId])).length > 0;
  } catch (e) {
    // a database from before migration 007 has no group invites, so nobody joined with one
    if (sqlState(e) === '42P01') return false;
    throw e;
  }
}

/** Whether an account registered with a person invite: an administrator said who it is, whatever its link says now. */
export async function invitedAsPerson(q: Queryable, accountId: string): Promise<boolean> {
  return (await q.query('SELECT 1 FROM fh.invite WHERE used_by = $1', [accountId])).length > 0;
}

/** Whether an account joined through an invitation the site emailed: who they are was settled with it, and they were not asked. */
export async function invitedByEmail(q: Queryable, accountId: string): Promise<boolean> {
  return (await q.query<InviteRow>('SELECT * FROM fh.invite WHERE used_by = $1', [accountId])).some((r) => Boolean(r.email));
}

/** Whether this database can hold emailed invitations. One from before migration 020 cannot: everything else works on it. */
export async function holdsAddresses(db: Queryable): Promise<boolean> {
  try {
    await db.query('SELECT email, sent_at FROM fh.invite LIMIT 0');
    return true;
  } catch (e) {
    if (sqlState(e) === '42703') return false;
    throw e;
  }
}

/** Whether an invitation the site emailed to this address can still be taken up. Not inside a transaction (see `holdsAddresses`). */
export async function addressInvited(db: Queryable, email: string, nowMs: number): Promise<boolean> {
  try {
    return (await db.query("SELECT 1 FROM fh.invite i LEFT JOIN fh.account a ON a.id = i.used_by WHERE i.email = $1 AND i.revoked_at IS NULL AND i.expires_at > $2 AND (i.used_at IS NULL OR a.status = 'pending')", [email, new Date(nowMs).toISOString()])).length > 0;
  } catch (e) {
    if (sqlState(e) === '42703') return false;
    throw e;
  }
}

/**
 * An account that was begun with an emailed invitation and has not been signed in to yet, by its address. The invitation can be
 * opened again until then and another password chosen, so the sign-in that finishes it has to be one that began with
 * the password that holds. `at` says which that is: it is the row's own `updated_at`, moved on by every choice of a password
 * (`beginAnew`), read before a password is checked, and compared in the very statement that makes the account active
 * (`finishBegun`). So of a choice and a finish at the same moment the database lets one through.
 */
export interface Begun { id: string; at: string; invite: string; createdBy: string; personId: string }
export async function begunAt(db: Queryable, email: string): Promise<Begun | null> {
  const rows = await db.query<InviteRow & { account: string; begun_at: Date | string }>("SELECT i.*, a.id AS account, a.updated_at AS begun_at FROM fh.account a JOIN fh.invite i ON i.used_by = a.id WHERE a.email = $1 AND a.status = 'pending'", [email]);
  const r = rows.find((x) => Boolean(x.email));
  return r ? { id: r.account, at: iso(r.begun_at) as string, invite: r.id, createdBy: r.created_by, personId: r.person_id } : null;
}
/** Another password is being chosen for it: false when it has been finished (or is gone), and then the password is not to be touched. */
export async function beginAnew(db: Queryable, accountId: string, nowMs: number): Promise<boolean> {
  return (await db.execute("UPDATE fh.account SET updated_at = GREATEST($2::timestamptz, updated_at + interval '1 millisecond') WHERE id = $1 AND status = 'pending'", [accountId, new Date(nowMs).toISOString()])) === 1;
}
export async function finishBegun(db: Queryable, begun: Begun, at: string | undefined): Promise<boolean> {
  return at !== undefined && (await db.execute("UPDATE fh.account SET status = 'active' WHERE id = $1 AND status = 'pending' AND updated_at = $2", [begun.id, at])) === 1;
}

/** The emailed code of a group registration was entered (or the account signed in): it can no longer be withdrawn as abandoned. */
export async function confirmGroupUse(q: Queryable, accountIds: string[], nowMs: number): Promise<number> {
  let n = 0;
  const at = new Date(nowMs).toISOString();
  for (const id of accountIds) n += await q.execute('UPDATE fh.invite_use SET confirmed_at = $2, updated_at = $2 WHERE account_id = $1 AND confirmed_at IS NULL', [id, at]);
  return n;
}
