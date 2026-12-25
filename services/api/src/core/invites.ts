/**
 * Invites: the gate on registration. KEY RULE: only an administrator can invite.
 *
 * An invite is made by an admin for ONE named person in the tree, works once, and ALWAYS expires:
 * the admin says after how many days (1 to 30; there is no default that lasts for ever and no way
 * to make a permanent code). Whoever registers with it becomes the account of that person.
 *
 * Rows of `fh.invite`. Only the SHA-256 of the code is stored: the code itself leaves the server
 * once, in the answer that creates the invite. Spending an invite is one conditional UPDATE
 * (`used_at IS NULL AND revoked_at IS NULL AND expires_at > now`) inside the transaction that also
 * creates the account row (routes/auth.ts), so of two registrations racing for one code exactly
 * one gets it. Used, expired and revoked invites stay listed, so the admin's page can say what
 * became of each.
 */
import { createHash, randomInt } from 'node:crypto';
import type { Queryable, Row } from '../db/types';
import { isDuplicate } from '../db/types';
import { iso } from './profile';
import { asText, isId } from './validate';

export type InviteStatus = 'unused' | 'used' | 'expired' | 'revoked';

export interface Invite {
  /** What the admin pages call it by: the first 16 hex digits of the code's hash. */
  id: string;
  /** Only present on the invite `createInvite` returns: the one time the code exists outside its hash. */
  code?: string;
  /** The person in the tree this invite is for. */
  personId: string;
  label: string;
  /** Seconds since the epoch. */
  expiresAt: number;
  /** ISO timestamp. */
  created: string;
  createdBy: string;
  /** The account that registered with it (its email, when the account still exists), and when (ISO). */
  usedBy: string | null;
  usedAt: string | null;
  revokedAt: string | null;
}

/** The longest an invite may last. There is no shorter-than-a-day and no permanent invite. */
export const INVITE_MAX_DAYS = 30;
// no 0/O, 1/I/L: codes get read out over the phone
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** The one normal form of a code: upper case, letters and digits only. */
export function normalizeInviteCode(code: unknown): string {
  return typeof code === 'string' ? code.slice(0, 200).toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
}

/** Twelve random characters (about 59 bits). */
export function generateInviteCode(): string {
  let out = '';
  for (let i = 0; i < 12; i++) out += ALPHABET[randomInt(ALPHABET.length)];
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
  used_email?: string | null;
}

function toInvite(r: InviteRow): Invite {
  return {
    id: r.id,
    personId: r.person_id,
    label: r.label ?? '',
    expiresAt: Math.floor(new Date(r.expires_at).getTime() / 1000),
    created: iso(r.created_at) ?? '',
    createdBy: r.created_by,
    usedBy: r.used_at !== null ? (r.used_email ?? r.used_by ?? '') : null,
    usedAt: iso(r.used_at),
    revokedAt: iso(r.revoked_at),
  };
}

export function inviteStatus(invite: Invite, nowMs: number): InviteStatus {
  if (invite.revokedAt !== null) return 'revoked';
  if (invite.usedAt !== null || invite.usedBy !== null) return 'used';
  return invite.expiresAt > Math.floor(nowMs / 1000) ? 'unused' : 'expired';
}

export interface CreateInviteInput {
  /** Required: the person in the tree the invite is for. The caller checks that they are in the record. */
  personId?: unknown;
  label?: unknown;
  /** Required: a whole number of days from 1 to INVITE_MAX_DAYS. */
  expiresDays?: unknown;
}

/** Admin only: the caller is responsible for that check, and for checking the person against the record. */
export async function createInvite(db: Queryable, input: CreateInviteInput, createdBy: string, nowMs: number): Promise<Invite & { code: string }> {
  if (!isId(input.personId)) throw new InviteError('invalid', 'Choose the person in the tree this invite is for.');
  let label = '';
  if (input.label !== undefined && input.label !== null && input.label !== '') {
    const l = asText(input.label, { max: 80, noAngles: true });
    if (l === null) throw new InviteError('invalid', 'The note must be plain text of at most 80 characters.');
    label = l;
  }
  const days = input.expiresDays;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > INVITE_MAX_DAYS) {
    throw new InviteError('invalid', `Say how many days the invite lasts: a whole number from 1 to ${INVITE_MAX_DAYS}. Every invite expires.`);
  }
  const created = new Date(nowMs).toISOString();
  const expires = new Date(nowMs + days * 86400_000).toISOString();
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = generateInviteCode();
    const hash = inviteHash(code);
    try {
      await db.execute('INSERT INTO fh.invite (code_hash, id, person_id, label, created_by, expires_at, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $7)', [hash, idOf(hash), input.personId, label || null, createdBy, expires, created]);
    } catch (e) {
      if (isDuplicate(e)) continue;
      throw e;
    }
    return { id: idOf(hash), code, personId: input.personId, label, expiresAt: Math.floor(Date.parse(expires) / 1000), created, createdBy, usedBy: null, usedAt: null, revokedAt: null };
  }
  throw new InviteError('exists', 'Could not make a new code. Try again.');
}

/** Newest first. Admin only: the caller is responsible for that check. */
export async function listInvites(db: Queryable): Promise<Invite[]> {
  const rows = await db.query<InviteRow>(
    'SELECT i.code_hash, i.id, i.person_id, i.label, i.created_by, i.expires_at, i.used_at, i.used_by, i.revoked_at, i.created_at, a.email AS used_email FROM fh.invite i LEFT JOIN fh.account a ON a.id = i.used_by ORDER BY i.created_at DESC, i.id LIMIT 500',
  );
  return rows.map(toInvite);
}

/** Revokes an unused invite by its id. Admin only. */
export async function revokeInvite(db: Queryable, id: unknown, by: string, nowMs: number): Promise<void> {
  const wanted = typeof id === 'string' ? id.toLowerCase() : '';
  const rows = await db.query<InviteRow>('SELECT * FROM fh.invite WHERE id = $1', [wanted]);
  if (!rows.length) throw new InviteError('not_found', 'There is no such invite.');
  if (rows[0].used_at !== null) throw new InviteError('used', 'That invite has already been used. To stop the account, disable it on the Users page.');
  const at = new Date(nowMs).toISOString();
  // conditional, so a registration that spends the invite at the same moment is not undone
  const done = await db.execute('UPDATE fh.invite SET revoked_at = $2, revoked_by = $3, updated_at = $2 WHERE id = $1 AND used_at IS NULL', [wanted, at, by]);
  if (!done) throw new InviteError('used', 'That invite has already been used. To stop the account, disable it on the Users page.');
}

export interface UsableInvite {
  codeHash: string;
  id: string;
  personId: string;
  createdBy: string;
  /** The account that has already registered with it (and may finish that registration), if any. */
  usedBy: string | null;
}

/**
 * The invite behind a code, if it could still admit someone: not revoked, not expired, and either
 * unused or spent on a registration that has not been confirmed yet (`usedBy` names that account).
 * Read-only.
 */
export async function findInvite(db: Queryable, code: unknown, nowMs: number): Promise<UsableInvite | null> {
  const c = normalizeInviteCode(code);
  if (c.length < 8 || c.length > 40) return null;
  const rows = await db.query<InviteRow>('SELECT code_hash, id, person_id, created_by, expires_at, used_at, used_by, revoked_at FROM fh.invite WHERE code_hash = $1', [inviteHash(c)]);
  const r = rows[0];
  if (!r || r.revoked_at !== null || !(new Date(r.expires_at).getTime() > nowMs)) return null;
  return { codeHash: r.code_hash, id: r.id, personId: r.person_id, createdBy: r.created_by, usedBy: r.used_at !== null ? (r.used_by ?? '') : null };
}

/** Read-only check: would this code admit a new registration right now? */
export async function inviteUsable(db: Queryable, code: unknown, nowMs: number): Promise<boolean> {
  const invite = await findInvite(db, code, nowMs);
  return invite !== null && invite.usedBy === null;
}

/**
 * Spends the invite for an account, inside the caller's transaction: one conditional UPDATE, so it
 * can be spent once. False when it was used, revoked or ran out in the meantime.
 */
export async function spendInvite(q: Queryable, codeHash: string, accountId: string, nowMs: number): Promise<boolean> {
  const at = new Date(nowMs).toISOString();
  return (await q.execute('UPDATE fh.invite SET used_at = $2, used_by = $3, updated_at = $2 WHERE code_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2', [codeHash, at, accountId])) === 1;
}
