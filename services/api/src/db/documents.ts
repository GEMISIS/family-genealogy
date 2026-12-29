/**
 * `fh.document`: JSON pages keyed by (kind, id). The research notebooks live here as the import
 * wrote them (db/importer.ts), and so does the small live state the site keeps beside them: who has
 * taken a task, its notes, a member's proposed task.
 *
 * None of this is part of the tree the function holds in memory, so writing here does not move the
 * tree version. (One kind is, and is written in the transactions that make and confirm people: core/join.ts, `unconfirmed`.)
 */
import type { Db, Queryable, Row } from './types';
import { isDuplicate } from './types';

export interface Doc<T> extends Row {
  id: string;
  body: T;
}

export interface DocStore {
  get<T>(kind: string, id: string): Promise<T | null>;
  /** Creates or replaces. */
  put(kind: string, id: string, body: unknown): Promise<void>;
  /** Creates; false (and nothing written) when the page already exists: of two callers, one wins. */
  create(kind: string, id: string, body: unknown): Promise<boolean>;
  /**
   * Reads the page, lets `change` decide the new body (null: leave it), and writes it, all in one
   * transaction: two callers changing the same page cannot both go through on the same reading.
   */
  change<T>(kind: string, id: string, change: (current: T | null) => T | null): Promise<T | null>;
  remove(kind: string, id: string): Promise<void>;
  /** Pages of one kind in id order; `prefix` narrows to ids that start with it. */
  list<T>(kind: string, opts?: { prefix?: string; limit?: number; reverse?: boolean }): Promise<Doc<T>[]>;
}

export function createDocStore(db: Db, now: () => number): DocStore {
  const stamp = () => new Date(now()).toISOString();
  const write = async (q: Queryable, kind: string, id: string, body: unknown): Promise<void> => {
    const at = stamp();
    const updated = await q.execute('UPDATE fh.document SET body = $3, updated_at = $4 WHERE kind = $1 AND id = $2', [kind, id, body, at]);
    if (!updated) await q.execute('INSERT INTO fh.document (kind, id, body, created_at, updated_at) VALUES ($1, $2, $3, $4, $4)', [kind, id, body, at]);
  };
  return {
    async get<T>(kind: string, id: string) {
      const rows = await db.query<{ body: T }>('SELECT body FROM fh.document WHERE kind = $1 AND id = $2', [kind, id]);
      return rows.length ? rows[0].body : null;
    },
    put(kind, id, body) {
      return db.tx((q) => write(q, kind, id, body));
    },
    async create(kind, id, body) {
      const at = stamp();
      try {
        // a transaction of its own, so a lost race is a clean failure and not a half-finished one
        return await db.tx(async (q) => {
          if ((await q.query('SELECT 1 FROM fh.document WHERE kind = $1 AND id = $2', [kind, id])).length) return false;
          await q.execute('INSERT INTO fh.document (kind, id, body, created_at, updated_at) VALUES ($1, $2, $3, $4, $4)', [kind, id, body, at]);
          return true;
        });
      } catch (e) {
        if (isDuplicate(e)) return false;
        throw e;
      }
    },
    change<T>(kind: string, id: string, change: (current: T | null) => T | null) {
      return db.tx(async (q) => {
        const rows = await q.query<{ body: T }>('SELECT body FROM fh.document WHERE kind = $1 AND id = $2', [kind, id]);
        const next = change(rows.length ? rows[0].body : null);
        if (next !== null) await write(q, kind, id, next);
        return next;
      });
    },
    async remove(kind, id) {
      await db.execute('DELETE FROM fh.document WHERE kind = $1 AND id = $2', [kind, id]);
    },
    async list<T>(kind: string, opts: { prefix?: string; limit?: number; reverse?: boolean } = {}) {
      const limit = Math.min(1000, Math.max(1, opts.limit ?? 500));
      const order = opts.reverse ? 'DESC' : 'ASC';
      if (opts.prefix) {
        return db.query<Doc<T>>(`SELECT id, body FROM fh.document WHERE kind = $1 AND id >= $2 AND id < $3 ORDER BY id ${order} LIMIT $4`, [kind, opts.prefix, `${opts.prefix}\uffff`, limit]);
      }
      return db.query<Doc<T>>(`SELECT id, body FROM fh.document WHERE kind = $1 ORDER BY id ${order} LIMIT $2`, [kind, limit]);
    },
  };
}
