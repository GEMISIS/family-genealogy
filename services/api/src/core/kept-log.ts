/**
 * What the change log kept of rows whose content is taken back or removed for good. An entry is never deleted: who did
 * what, to which row and when stays, and what it said goes (`before`, `after`, and what of `detail` is content).
 * Used by removing something for good (core/removed.ts) and by a provisional person's entries (core/waiting.ts).
 */
import { selectIn } from '../db/sync';
import type { Queryable, Row } from '../db/types';
import { isPlainObject } from './validate';

export type Entry = Row & { id: string; table_name: string; row_id: string; before: unknown; after: unknown; detail: unknown };
export const ENTRY = 'SELECT id, table_name, row_id, before, after, detail FROM fh.change_log';

/** What of an entry's `detail` is not content: without the citations a link had, and what a picture or a record was called. */
export function plainDetail(v: unknown): unknown {
  if (!isPlainObject(v)) return v ?? null;
  const left = Object.entries(v).filter(([k]) => k !== 'citations' && k !== 'caption' && k !== 'label');
  return left.length ? Object.fromEntries(left) : null;
}

export async function blankEntries(q: Queryable, entries: readonly Entry[], at: string): Promise<void> {
  for (const e of entries) await q.execute('UPDATE fh.change_log SET before = NULL, after = NULL, detail = $2, updated_at = $3 WHERE id = $1', [e.id, plainDetail(e.detail), at]);
}

/** Blanks what earlier change-log entries kept of some rows. */
export async function scrubLog(q: Queryable, table: string, rowIds: readonly string[], at: string): Promise<void> {
  if (rowIds.length) await blankEntries(q, (await selectIn<Entry>(q, ENTRY, 'row_id', rowIds, `AND table_name = '${table}'`)).filter((e) => e.before !== null || e.after !== null || isPlainObject(e.detail)), at);
}

/** An entry of My story changed while it waited was sent again under a new id (core/story.ts): the ids it had before, and this one. */
export async function earlierIds(q: Queryable, table: 'event' | 'media', id: string): Promise<string[]> {
  const ids = [id];
  for (let at = 0; at < ids.length; at++) {
    const made = (await q.query<Row>("SELECT at, account_id FROM fh.change_log WHERE table_name = $2 AND row_id = $1 AND action = 'create' ORDER BY id LIMIT 1", [ids[at], table]))[0];
    if (!made) continue;
    // one request takes the old one out and puts the new one in
    for (const e of await q.query<Row>("SELECT row_id FROM fh.change_log WHERE table_name = $3 AND action = 'delete' AND at = $1 AND account_id = $2", [made.at, made.account_id, table])) if (!ids.includes(String(e.row_id))) ids.push(String(e.row_id));
  }
  return ids;
}
