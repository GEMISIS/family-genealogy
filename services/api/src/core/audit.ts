/**
 * The audit trail of what an administrator took away or put out of sight: who, when, what kind of
 * thing and why, and never the content itself (that is the point of removing it).
 *
 * Entries are rows of `fh.change_log` with `before` and `after` left empty: `row_id` is an opaque id
 * (a suggestion id, an upload id, a person id), `reason` what the admin wrote, `detail` only counts
 * and flags (and what an assistant calls itself, where an entry is about one; and the person and the address of an
 * invitation the site emailed, which only administrators read). Changes to the tree that can be undone are in the same table with their content
 * (db/sync.ts); `listAudit` shows the content-free kind.
 */
import type { Plan } from '../db/sync';
import { changeId } from '../db/sync';
import { sourceIdOf } from '../db/records';
import type { Queryable, Row } from '../db/types';
import { iso } from './profile';
import type { SessionUser } from './types';
import { asText } from './validate';

export const AUDIT_ACTIONS = [
  'suggestion-removed', 'attachment-removed', 'two-factor-reset', 'hidden', 'unhidden', 'removed',
  'account-removed', 'account-disabled', 'account-enabled', 'signed-out-everywhere', 'address-changed', 'address-put-back', 'role-changed', 'assistant-admin-changed', 'assistant-changes-changed', 'assistant-connected', 'invite-created', 'invite-link-made', 'invite-sent-again', 'invite-revoked',
  'identity-confirmed', 'identity-declined', 'identity-self-confirmed', 'identity-claimed', 'identity-request-approved', 'identity-request-declined', 'link-confirmed', 'link-removed',
  'contribution-approved', 'contribution-declined', 'tag-request-declined', 'profile-change-declined',
  'share-created', 'share-stopped',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditEntry {
  at: string;
  /** The administrator's account id. */
  by: string;
  action: AuditAction;
  /** What kind of thing: person, field, media, source_file, attachment, suggestion, account, invite, share. */
  kind?: string;
  target: string;
  reason: string;
  detail?: Record<string, number | boolean | string>;
}

export const REASON_MAX = 500;

/** Cited pages a day the site asks for a copy of by itself: as many for one member as it takes files from them (core/uploads.ts `UPLOADS_PER_DAY`), and more for what an administrator adds or approves. */
export const COPIES_PER_DAY = 30;
export const ADMIN_COPIES_PER_DAY = 300;

/** The reason an admin must give; undefined when it is missing or empty. */
export function auditReason(body: unknown): string | undefined {
  const raw = body && typeof body === 'object' ? (body as Record<string, unknown>).reason : undefined;
  return asText(raw, { max: REASON_MAX }) || undefined;
}

/** Writes one entry. Pass the transaction when the act it records is in one, so both stand or fall together. */
export async function writeAudit(q: Queryable, nowMs: number, admin: Pick<SessionUser, 'sub'>, entry: Omit<AuditEntry, 'at' | 'by'>): Promise<AuditEntry> {
  const at = new Date(nowMs).toISOString();
  await q.execute(
    `INSERT INTO fh.change_log (id, at, account_id, actor, table_name, row_id, action, reason, detail, created_at, updated_at)
     VALUES ($1, $2, $3, 'account', $4, $5, $6, $7, $8, $2, $2)`,
    [changeId(nowMs), at, admin.sub, entry.kind ?? kindOf(entry.action), entry.target, entry.action, entry.reason, entry.detail ?? null],
  );
  return { at, by: admin.sub, ...entry };
}

/**
 * Notes that this server is about to fetch a file from the web for a member, before it is asked for, so that no
 * address is asked without a trace: who, when, and the host alone (an address can carry anything in its path).
 * What is returned notes how it went: 'fetched', or the code of the fault; and, where the address led on to another site,
 * the host that the answer came from (the host alone, too). The change log shows these entries
 * (`GET /api/admin/changes`, the kind `web-file`); `listAudit` leaves them out, for there may be many in a day.
 */
export async function noteWebFetch(q: Queryable, nowMs: number, member: Pick<SessionUser, 'sub'>, host: string): Promise<(outcome: string, from?: string) => Promise<void>> {
  const id = changeId(nowMs);
  const at = new Date(nowMs).toISOString();
  const detail = (outcome: string, from?: string) => ({ via: 'assistant', outcome, ...(from && from !== host ? { from } : {}) });
  await q.execute(
    `INSERT INTO fh.change_log (id, at, account_id, actor, table_name, row_id, action, reason, detail, created_at, updated_at)
     VALUES ($1, $2, $3, 'account', 'web-file', $4, 'web-file-fetched', '', $5, $2, $2)`,
    [id, at, member.sub, host, detail('asked')],
  );
  return async (outcome, from) => {
    await q.execute('UPDATE fh.change_log SET detail = $2 WHERE id = $1', [id, detail(outcome, from)]);
  };
}

/**
 * Plans the same for a page that a new source cites: the site will ask for a copy of it (core/web-copies.ts), once the
 * plan is written. Who cited it, by their assistant or not, and the host alone. The copy is fetched later, by a function
 * that may not write here: how it went is in fh.source_fetch, for the administrators' list of pages without a copy.
 * With `suggestionId` the way it was sent is read from the suggestion.
 *
 * A member decides by it what this server asks for and keeps, so there is a number of pages a day for each account
 * (`by.byAdmin`: an administrator sent it or let it in, which has the higher one). The source is recorded with its link
 * all the same; past the number its page is given up before the first try, with no reason and no attempt: nothing else
 * leaves such a row. The administrators find it among the pages without a copy, with "Try again".
 */
export async function planCopyNote(q: Queryable, plan: Plan, source: { n: number; url?: string }, by: { accountId: string; at: string; byAdmin: boolean; suggestionId?: string | null; via?: 'web' | 'mcp' }): Promise<void> {
  const { url } = source;
  if (!url || !/^https?:/i.test(url) || !URL.canParse(url)) return;
  const via = by.via ?? (by.suggestionId ? (await q.query<{ via: string }>('SELECT via FROM fh.suggestion WHERE id = $1', [by.suggestionId]))[0]?.via : undefined);
  const before = await q.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.change_log WHERE at >= $1 AND account_id = $2 AND action = 'web-copy-wanted' AND (detail ->> 'outcome') = 'to-copy'", [`${by.at.slice(0, 10)}T00:00:00.000Z`, by.accountId]);
  const now = plan.logged((e) => e.action === 'web-copy-wanted' && e.by === by.accountId && e.detail?.outcome === 'to-copy');
  const over = Number(before[0]?.n ?? 0) + now >= (by.byAdmin ? ADMIN_COPIES_PER_DAY : COPIES_PER_DAY);
  if (over) {
    // (the note of a page that is not fetched is no part of the record, and takes nothing out of it)
    plan.statement('DELETE FROM fh.source_fetch WHERE source_id = $1', [sourceIdOf(source.n)], 1, { aside: true, keeps: true });
    plan.statement("INSERT INTO fh.source_fetch (source_id, url, state, attempts, created_at, updated_at) VALUES ($1, $2, 'given-up', 0, $3, $3)", [sourceIdOf(source.n), url, by.at], 1, { aside: true, keeps: true });
  }
  plan.log({ table: 'web-file', rowId: new URL(url).hostname, action: 'web-copy-wanted', by: by.accountId, detail: { via: via === 'mcp' ? 'assistant' : 'site', outcome: over ? 'over-allowance' : 'to-copy' } });
}

function kindOf(action: AuditAction): string {
  if (action === 'suggestion-removed') return 'suggestion';
  if (action === 'attachment-removed') return 'attachment';
  if (action.startsWith('invite')) return 'invite';
  if (action.startsWith('contribution')) return 'contribution';
  if (action.startsWith('share')) return 'share';
  if (action === 'tag-request-declined' || action === 'profile-change-declined') return 'suggestion';
  return action === 'hidden' || action === 'unhidden' || action === 'removed' ? 'record' : 'account';
}

/** Newest first, for one month (`yyyy-mm`; default: the current month). */
export async function listAudit(q: Queryable, nowMs: number, month?: string): Promise<AuditEntry[]> {
  const m = month && /^\d{4}-\d{2}$/.test(month) ? month : new Date(nowMs).toISOString().slice(0, 7);
  const from = `${m}-01T00:00:00.000Z`;
  const [y, mo] = m.split('-').map(Number);
  const to = new Date(Date.UTC(mo === 12 ? y + 1 : y, mo === 12 ? 0 : mo, 1)).toISOString();
  const marks = AUDIT_ACTIONS.map((_a, i) => `$${i + 3}`).join(', ');
  const rows = await q.query<Row>(`SELECT at, account_id, table_name, row_id, action, reason, detail FROM fh.change_log WHERE at >= $1 AND at < $2 AND action IN (${marks}) ORDER BY at DESC, id DESC LIMIT 200`, [from, to, ...AUDIT_ACTIONS]);
  return rows.map((r) => {
    const entry: AuditEntry = { at: iso(r.at as Date) ?? '', by: String(r.account_id ?? ''), action: r.action as AuditAction, kind: String(r.table_name), target: String(r.row_id), reason: typeof r.reason === 'string' ? r.reason : '' };
    if (r.detail && typeof r.detail === 'object') {
      // (what the import knows a removed record by is for the import alone: db/likeness.ts)
      const { like: _like, ...detail } = r.detail as NonNullable<AuditEntry['detail']>;
      if (Object.keys(detail).length) entry.detail = detail;
    }
    return entry;
  });
}
