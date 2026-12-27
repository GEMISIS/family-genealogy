/**
 * What an administrator does to the structured records (work, milestones, organisations,
 * repositories, conflicts, sides, battles, service records and battle links, names, the people a
 * family enslaved, conflicting evidence, other ties): list, create, edit and delete, each one
 * transaction with a change-log entry that holds the record before and after, so that any of it
 * can be taken back from the change log.
 */
import type { FactContext, FactSpec, FactType } from '../db/facts';
import { FACTS, FACT_TYPES, FactError, factColumns, factOut, factRowId, loadFact, newFactId, organizationIndex, planDeleteFact, planFact, readFact } from '../db/facts';
import { likeOf } from '../db/likeness';
import type { Actor } from '../db/sync';
import { Plan } from '../db/sync';
import type { Db, Queryable, Row } from '../db/types';
import { sqlState } from '../db/types';
import { auditReason } from './audit';
import type { TreeService } from './snapshot';
import type { SessionUser } from './types';
import { isPlainObject } from './validate';

export class FactAdminError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'FactAdminError';
  }
}
const refuse = (status: number, code: string, message: string): never => {
  throw new FactAdminError(status, code, message);
};

export const isFactType = (v: unknown): v is FactType => typeof v === 'string' && (FACT_TYPES as readonly string[]).includes(v);

/** A key from a route: an id, or `service~battle` for a battle link. */
function keyOf(spec: FactSpec, id: string): Row {
  const parts = spec.key.length === 1 ? [id] : id.split('~');
  if (parts.length !== spec.key.length || parts.some((p) => !(spec.key.length === 1 ? /^[A-Za-z0-9_:~.-]{1,200}$/ : /^[A-Za-z0-9_:.-]{1,200}$/).test(p))) return refuse(404, 'not_found', 'No such record.');
  return Object.fromEntries(spec.key.map((k, i) => [k, parts[i]]));
}

export interface FactAdmin {
  /** The records of one kind in their written form, newest first; `person` narrows to one person's. */
  list(type: FactType, opts: { person?: string; limit?: number; offset?: number }): Promise<{ total: number; facts: Record<string, unknown>[] }>;
  get(type: FactType, id: string): Promise<Record<string, unknown> | null>;
  create(admin: SessionUser, type: FactType, body: unknown): Promise<Record<string, unknown>>;
  edit(admin: SessionUser, type: FactType, id: string, body: unknown): Promise<Record<string, unknown>>;
  remove(admin: SessionUser, type: FactType, id: string, body: unknown): Promise<{ type: FactType; id: string }>;
}

/** What a record may point at, read once from the record in memory. */
export async function factContext(tree: TreeService, db: Queryable): Promise<FactContext> {
  const snap = await tree.get();
  return { hasPerson: (id) => snap.index.pos.has(id), hasSource: (n) => snap.sourceByN.has(n), orgId: await organizationIndex(db) };
}

/** Takes back one change-log entry of a structured record, inside the caller's transaction. Returns false when the entry is not one. */
export async function planFactUndo(q: Queryable, plan: Plan, entry: Row, changeId: string): Promise<boolean> {
  const type = isPlainObject(entry.detail) ? entry.detail.type : undefined;
  if (!isFactType(type)) return false;
  const spec = FACTS[type];
  if (entry.before === null) {
    // it was made by this entry: it goes again
    const key = isPlainObject(entry.after) && spec.key.length === 1 ? { id: entry.after.id } : keyOf(spec, String(entry.row_id));
    const stored = await loadFact(q, spec, key as Row);
    if (!stored) throw new FactAdminError(409, 'changed_since', 'That record is not there any more.');
    planDeleteFact(plan, spec, stored.row);
    plan.log({ table: spec.table, rowId: factRowId(spec, stored.row), action: 'undo', before: factOut(spec, stored.row, stored.src), after: null, undoes: changeId, detail: { type } });
    return true;
  }
  // the record as it was goes back; what it points at must still be there (the database says so if not)
  const fact = readFact(type, entry.before, { hasPerson: () => true, hasSource: () => true }, { lenient: true });
  await planFact(q, plan, fact, { action: 'undo', undoes: changeId });
  return true;
}

export function createFactAdmin(deps: { db: Db; tree: TreeService; now: () => number; log?: (event: string, fields?: Record<string, unknown>) => void }): FactAdmin {
  const { db, tree, now } = deps;
  const actorOf = (admin: SessionUser): Actor => ({ accountId: admin.sub, kind: 'account', label: admin.sub });
  const write = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      const out = await fn();
      tree.invalidate();
      return out;
    } catch (e) {
      if (sqlState(e) === '23503') return refuse(409, 'conflict', 'Something this refers to is not in the record (or something else still refers to it).');
      if (sqlState(e) === '23505') return refuse(409, 'conflict', 'That already exists.');
      if (sqlState(e) === '23514') return refuse(400, 'invalid_fact', 'A value is not one the record takes.');
      throw e;
    }
  };
  const read = async (type: FactType, input: unknown, id?: string) => {
    try {
      return readFact(type, input, await factContext(tree, db), id === undefined ? {} : { id });
    } catch (e) {
      if (e instanceof FactError) return refuse(400, 'invalid_fact', e.message);
      throw e;
    }
  };
  const citations = async (q: Queryable, spec: FactSpec, ids: string[]): Promise<Map<string, number[]>> => {
    const out = new Map<string, number[]>();
    if (!spec.cite || !ids.length) return out;
    const rows = await q.query<Row>(`SELECT ${spec.cite} AS id, source_id FROM fh.citation WHERE ${spec.cite} IN (${ids.map((_x, i) => `$${i + 1}`).join(', ')}) ORDER BY position`, ids);
    for (const r of rows) out.set(String(r.id), [...(out.get(String(r.id)) ?? []), Number(String(r.source_id).slice(1))]);
    return out;
  };

  return {
    async list(type, opts) {
      const spec = FACTS[type];
      const personCol = spec.cols.find((c) => c.t === 'person')?.c;
      const where: string[] = spec.only ? [spec.only] : [];
      const params: unknown[] = [];
      if (opts.person !== undefined) {
        if (!personCol) return refuse(400, 'bad_request', 'Records of this kind do not belong to a person.');
        params.push(opts.person);
        where.push(`${personCol} = $1`);
      }
      const total = Number((await db.query<{ n: number }>(`SELECT count(*) AS n FROM fh.${spec.table}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`, params))[0].n);
      const limit = Math.min(500, Math.max(1, opts.limit ?? 100));
      const rows = await db.query<Row>(`SELECT ${factColumns(spec).join(', ')} FROM fh.${spec.table}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${spec.key.join(', ')} LIMIT ${limit} OFFSET ${Math.max(0, opts.offset ?? 0)}`, params);
      const cited = await citations(db, spec, spec.key.length === 1 ? rows.map((r) => String(r.id)) : []);
      return { total, facts: rows.map((r) => factOut(spec, r, cited.get(String(r.id)))) };
    },

    async get(type, id) {
      const spec = FACTS[type];
      const stored = await loadFact(db, spec, keyOf(spec, id));
      return stored ? factOut(spec, stored.row, stored.src) : null;
    },

    async create(admin, type, body) {
      if (!isPlainObject(body) || !isPlainObject(body.fact)) return refuse(400, 'invalid_input', 'Send the new record as {fact: {…}}.');
      const spec = FACTS[type];
      const nowMs = now();
      const fact = await read(type, body.fact, spec.key.length === 1 && (body.fact.id === undefined || body.fact.id === null || body.fact.id === '') ? newFactId(spec, nowMs) : undefined);
      return write(() =>
        db.tx(async (q) => {
          if (await loadFact(q, spec, fact.row)) return refuse(409, 'conflict', 'A record with that id exists already.');
          const plan = new Plan();
          const out = await planFact(q, plan, fact, { origin: 'site', reason: auditReason(body) ?? null, stored: null });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
          deps.log?.('admin_fact_created', { type, by: admin.sub });
          return out.after;
        }),
      );
    },

    async edit(admin, type, id, body) {
      if (!isPlainObject(body) || !isPlainObject(body.fact)) return refuse(400, 'invalid_input', 'Send what changes as {fact: {…}}: the fields given replace what is there.');
      const spec = FACTS[type];
      const key = keyOf(spec, id);
      const stored = await loadFact(db, spec, key);
      if (!stored) return refuse(404, 'not_found', 'No such record.');
      // the fields given replace the stored ones; null or "" clears one
      const merged: Record<string, unknown> = { ...factOut(spec, stored.row, stored.src), ...body.fact };
      if (spec.key.length > 1) for (const col of spec.cols) if (spec.key.includes(col.c)) merged[col.f] = stored.row[col.c];
      const fact = await read(type, merged, spec.key.length === 1 ? String(stored.row.id) : undefined);
      const nowMs = now();
      return write(() =>
        db.tx(async (q) => {
          const plan = new Plan();
          const out = await planFact(q, plan, fact, { reason: auditReason(body) ?? null });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
          deps.log?.('admin_fact_edited', { type, by: admin.sub });
          return out.after;
        }),
      );
    },

    async remove(admin, type, id, body) {
      const spec = FACTS[type];
      const key = keyOf(spec, id);
      const nowMs = now();
      await write(() =>
        db.tx(async (q) => {
          const stored = await loadFact(q, spec, key);
          if (!stored) return refuse(404, 'not_found', 'No such record.');
          const plan = new Plan();
          planDeleteFact(plan, spec, stored.row);
          // (by its id and this, until the deletion is taken back, the import leaves it out: db/hidden.ts `removedForGood`)
          const like = likeOf(type, stored.row);
          plan.log({ table: spec.table, rowId: factRowId(spec, stored.row), action: 'delete', before: factOut(spec, stored.row, stored.src), after: null, reason: auditReason(body) ?? null, detail: { type, ...(like ? { like } : {}) } });
          await plan.applyIn(q, { actor: actorOf(admin), nowMs });
        }),
      );
      deps.log?.('admin_fact_removed', { type, by: admin.sub });
      return { type, id };
    },
  };
}
