/**
 * Writing rows: a plan of inserts, updates and deletes, worked out by comparing the rows that are
 * there with the rows that should be, and carried out in transactions that respect Aurora DSQL's
 * limits.
 *
 * Every plan is applied in one order that keeps the foreign keys satisfied at each step: new rows
 * parent table first, then updates, then deletes child table first. A plan may therefore be cut
 * into several transactions anywhere (the import does: a transaction changes at most `TX_MAX_ROWS`
 * rows), while a change made through the site is always one transaction (`atomic`), with its
 * change-log entries and the bump of `fh.tree_version` inside it.
 */
import { randomBytes } from 'node:crypto';
import { isPlainObject } from '../core/validate';
import { canonical } from './records';
import type { Db, Queryable, Row } from './types';
import { INSERT_CHUNK, TX_MAX_ROWS, insertRows } from './types';

export interface TableSpec {
  table: string;
  key: readonly string[];
  /** The columns a plan compares and writes (the key columns included). */
  columns: readonly string[];
}

/** Insert order (parents first). Deletes run through it backwards. */
const ORDER = [
  'fh.branch', 'fh.place', 'fh.person', 'fh.repository', 'fh.source', 'fh.media', 'fh.story', 'fh.historical_event', 'fh.organization', 'fh.conflict', 'fh.conflict_side', 'fh.battle', 'fh.place_to_visit', 'fh.journey',
  'fh.parent_link', 'fh.partnership', 'fh.event', 'fh.source_file', 'fh.media_person', 'fh.story_person', 'fh.person_name', 'fh.occupation', 'fh.service_record', 'fh.service_battle', 'fh.place_to_visit_person',
  'fh.enslaved_record', 'fh.alternate_fact', 'fh.association',
  'fh.citation', 'fh.hidden_field', 'fh.document', 'fh.service_record_source', 'fh.story_place',
  'fh.journey_person', 'fh.journey_stop', 'fh.media_journey', 'fh.journey_place_to_visit', 'fh.story_journey',
  'fh.suggestion', 'fh.attachment', 'fh.account', 'fh.invite', 'fh.group_invite', 'fh.invite_use', 'fh.identity_request', 'fh.contribution',
];

export interface ChangeEntry {
  table: string;
  rowId: string;
  /** create | update | delete | merge | hide | unhide | remove | import | undo | … */
  action: string;
  before?: unknown;
  after?: unknown;
  suggestionId?: string | null;
  reason?: string | null;
  detail?: Record<string, unknown> | null;
  /** The change-log entry this one takes back. */
  undoes?: string | null;
  /** The account it is about, where that is not who the plan is written for. */
  by?: string;
}

export interface Actor {
  /** The account that made the change; null for an import or a script. */
  accountId: string | null;
  kind: 'account' | 'import' | 'script';
  /** Written to each row's `updated_by`. */
  label: string;
  /** Put in the `detail` of each change-log entry: `member` (no administrator made it), and the `assistant` it came through (core/hand.ts `actorOf`). */
  note?: { member?: true; assistant?: string };
}

/** What a plan does to rows by their keys, for a reader that compares it with what is stored before it is carried out (core/removals.ts `takesAway`). */
export interface Touched {
  /** The columns each row named is to hold. */
  changes: { table: string; key: Row; set: Row }[];
  inserts: { table: string; row: Row }[];
  deletes: { table: string; key: Row }[];
  /** Statements that say neither which rows they change nor that they take nothing away. */
  unread: string[];
}

interface Step {
  rows: number;
  bytes: number;
  run: (q: Queryable, nowIso: string, actor: Actor) => Promise<void>;
}

const keyOf = (spec: TableSpec, row: Row): string => spec.key.map((k) => String(row[k])).join('\u0001');
const sizeOf = (v: unknown): number => (v === null || v === undefined ? 4 : typeof v === 'string' ? v.length : typeof v === 'object' ? JSON.stringify(v).length : 8);
const rowSize = (row: Row): number => Object.values(row).reduce<number>((n, v) => n + sizeOf(v), 0);

/**
 * Time-ordered and unique: the millisecond the entry was made, then a counter (entries one process
 * writes in the same millisecond keep their order), then random.
 */
let sequence = 0;
export function changeId(nowMs: number): string {
  sequence = (sequence + 1) % 1679616;
  return `${nowMs.toString(36).padStart(9, '0')}${sequence.toString(36).padStart(4, '0')}${randomBytes(4).toString('hex')}`;
}

/** Tables that carry `updated_by`. */
const STAMPED = new Set(['fh.branch', 'fh.place', 'fh.person', 'fh.parent_link', 'fh.partnership', 'fh.event', 'fh.source', 'fh.citation', 'fh.media', 'fh.story', 'fh.journey']);

/**
 * Tables a load of the record never reads (db/tree-store.ts `loadRecord`; test/reloads.test.ts holds the two together):
 * what is in them is asked for with the page that shows it.
 */
export const NOT_IN_RECORD: ReadonlySet<string> = new Set(['fh.occupation', 'fh.alternate_fact', 'fh.association', 'fh.enslaved_record', 'fh.source_fetch', 'fh.suggestion', 'fh.attachment', 'fh.account', 'fh.invite', 'fh.group_invite', 'fh.invite_use', 'fh.identity_request', 'fh.contribution']);

export class Plan {
  private readonly inserts = new Map<string, { spec: TableSpec; rows: Row[]; extraColumns: string[] }>();
  private readonly updates: { spec: TableSpec; row: Row; extra: Row }[] = [];
  private readonly deletes = new Map<string, { spec: TableSpec; keys: Row[] }>();
  private readonly entries: ChangeEntry[] = [];
  /** Statements that are not row-for-row (e.g. "delete this person's citations"): run after the updates. */
  private readonly statements: { sql: string; params: unknown[]; rows: number; keeps?: true; aside: boolean; one?: { table: string; key: Row; set: Row } }[] = [];

  /** `extra`: columns outside the spec to set on this row as well (import_hash, position). */
  insert(spec: TableSpec, row: Row, extra: Row = {}): void {
    const extraColumns = Object.keys(extra).sort();
    // one slot for each set of columns: two writers may fill different columns of one table (citations)
    const key = `${spec.table}|${spec.columns.join(',')}|${extraColumns.join(',')}`;
    const slot = this.inserts.get(key);
    if (slot) slot.rows.push({ ...row, ...extra });
    else this.inserts.set(key, { spec, rows: [{ ...row, ...extra }], extraColumns });
  }

  /** Sets the plan's columns of an existing row (and any `extra` columns, e.g. import_hash). */
  update(spec: TableSpec, row: Row, extra: Row = {}): void {
    this.updates.push({ spec, row, extra });
  }

  delete(spec: TableSpec, key: Row): void {
    const slot = this.deletes.get(spec.table);
    if (slot) slot.keys.push(key);
    else this.deletes.set(spec.table, { spec, keys: [key] });
  }

  /**
   * `keeps`: whoever wrote it says that it takes nothing out of a row. One that does not say so counts as taking something (`touched`).
   * `aside`: it writes nothing that a load of the record reads (`movesRecord`).
   */
  statement(sql: string, params: unknown[], rows: number, opts: { keeps?: true; aside?: boolean } = {}): void {
    this.statements.push({ sql, params, rows, ...(opts.keeps ? { keeps: true as const } : {}), aside: opts.aside === true });
  }

  /** Sets some columns of one row, after the updates; unlike a `statement`, what it does can be read before it is done. */
  set(table: string, key: Row, set: Row, opts: { aside?: boolean } = {}): void {
    const cols = Object.keys(set);
    const keys = Object.keys(key);
    if (!cols.length) return;
    this.statements.push({ sql: `UPDATE ${table} SET ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')} WHERE ${keys.map((k, i) => `${k} = $${cols.length + i + 1}`).join(' AND ')}`, params: [...cols.map((c) => set[c] ?? null), ...keys.map((k) => key[k])], rows: 1, aside: opts.aside === true, one: { table, key, set } });
  }

  touched(): Touched {
    const keyIn = (spec: TableSpec, row: Row): Row => Object.fromEntries(spec.key.map((k) => [k, row[k]]));
    return {
      changes: [
        ...this.updates.map(({ spec, row, extra }) => ({ table: spec.table, key: keyIn(spec, row), set: { ...Object.fromEntries(spec.columns.map((c) => [c, row[c] ?? null])), ...extra } })),
        ...this.statements.flatMap((s) => (s.one ? [s.one] : [])),
      ],
      inserts: [...this.inserts.values()].flatMap(({ spec, rows }) => rows.map((row) => ({ table: spec.table, row }))),
      deletes: [...this.deletes.values()].flatMap(({ spec, keys }) => keys.map((key) => ({ table: spec.table, key }))),
      unread: this.statements.filter((s) => !s.one && !s.keeps).map((s) => s.sql),
    };
  }

  /**
   * Whether anything planned is part of the record as the functions keep it in memory, so that all of them have to read
   * it again. What is not (work, a milestone, About, the sources of a field) is read with the page that shows it. In doubt, yes.
   */
  get movesRecord(): boolean {
    const own = new Set<unknown>();
    const inserted = (table: string, r: Row): boolean => {
      if (NOT_IN_RECORD.has(table) || table === 'fh.place') return false;
      // (a census says where somebody lived: db/tree-store.ts, the homes)
      if (table === 'fh.event') return !(r.origin === 'milestone' && typeof r.kind === 'string' && r.kind !== 'census' && own.add(r.id));
      if (table === 'fh.citation') return !(r.field || (r.event_id ? own.has(r.event_id) : !r.person_id && !r.journey_id));
      return true;
    };
    const inOrder = [...this.inserts.values()].sort((a, b) => ORDER.indexOf(a.spec.table) - ORDER.indexOf(b.spec.table));
    return (
      inOrder.some((s) => s.rows.some((r) => inserted(s.spec.table, r))) ||
      this.updates.some((u) => !NOT_IN_RECORD.has(u.spec.table)) ||
      [...this.deletes.values()].some((d) => !NOT_IN_RECORD.has(d.spec.table)) ||
      this.statements.some((s) => !s.aside) ||
      // (what an approved suggestion made or changed is marked)
      this.entries.some((e) => !!e.undoes || ((e.table === 'person' || e.table === 'source') && !!e.suggestionId))
    );
  }

  log(entry: ChangeEntry): void {
    this.entries.push(entry);
  }

  /** Drops the entries planned so far: what is written is not part of the record (core/waiting.ts). */
  unlogged(): void {
    this.entries.length = 0;
  }

  /** How many of the entries planned so far are of a kind. */
  logged(is: (e: ChangeEntry) => boolean): number {
    return this.entries.filter(is).length;
  }

  /** Gives every entry planned so far that has no reason of its own this one (why an administrator took a change back); not one about someone else (`by`). */
  reasonForAll(reason: string): void {
    for (const e of this.entries) if (!e.reason && e.by === undefined) e.reason = reason;
  }

  /**
   * Compares the rows that exist with the rows wanted, by primary key, and plans the difference.
   * `keep(existing, wanted)` may adjust a row before it is compared (to leave an administrator's
   * grade alone, say). `extra` columns are written on insert and whenever the row changes.
   * Returns how many rows will change.
   */
  diff(spec: TableSpec, existing: readonly Row[], wanted: readonly Row[], opts: { keep?: (existing: Row, wanted: Row) => Row; extra?: Row; noDelete?: boolean } = {}): number {
    const have = new Map(existing.map((r) => [keyOf(spec, r), r]));
    let changed = 0;
    const seen = new Set<string>();
    for (const w of wanted) {
      const k = keyOf(spec, w);
      if (seen.has(k)) continue;
      seen.add(k);
      const old = have.get(k);
      if (!old) {
        this.insert(spec, w, opts.extra);
        changed++;
        continue;
      }
      const next = opts.keep ? opts.keep(old, w) : w;
      if (spec.columns.some((c) => canonical(old[c] ?? null) !== canonical(next[c] ?? null))) {
        this.update(spec, next, opts.extra);
        changed++;
      }
    }
    if (!opts.noDelete) {
      for (const [k, old] of have) {
        if (seen.has(k)) continue;
        this.delete(spec, Object.fromEntries(spec.key.map((c) => [c, old[c]])));
        changed++;
      }
    }
    return changed;
  }

  get size(): number {
    let n = this.updates.length + this.entries.length;
    for (const s of this.inserts.values()) n += s.rows.length;
    for (const s of this.deletes.values()) n += s.keys.length;
    for (const s of this.statements) n += s.rows;
    return n;
  }

  get isEmpty(): boolean {
    return this.size === 0;
  }

  /** How many rows of each table the plan adds, changes and removes (for reports and dry runs). */
  summary(): Record<string, { insert: number; update: number; delete: number }> {
    const out: Record<string, { insert: number; update: number; delete: number }> = {};
    const at = (table: string) => (out[table] ??= { insert: 0, update: 0, delete: 0 });
    for (const s of this.inserts.values()) at(s.spec.table).insert += s.rows.length;
    for (const u of this.updates) at(u.spec.table).update++;
    for (const s of this.deletes.values()) at(s.spec.table).delete += s.keys.length;
    return out;
  }

  private steps(nowMs: number): Step[] {
    const steps: Step[] = [];
    const rank = (table: string) => {
      const i = ORDER.indexOf(table);
      if (i < 0) throw new Error(`No write order for ${table}.`);
      return i;
    };

    const inserts = [...this.inserts.values()].sort((a, b) => rank(a.spec.table) - rank(b.spec.table));
    for (const { spec, rows, extraColumns } of inserts) {
      for (let at = 0; at < rows.length; at += INSERT_CHUNK) {
        const chunk = rows.slice(at, at + INSERT_CHUNK);
        steps.push({
          rows: chunk.length,
          bytes: chunk.reduce((n, r) => n + rowSize(r), 0),
          run: async (q, nowIso, actor) => {
            const stamp: Row = { created_at: nowIso, updated_at: nowIso, ...(STAMPED.has(spec.table) ? { updated_by: actor.label } : {}) };
            const columns = [...spec.columns, ...extraColumns, ...Object.keys(stamp)];
            await insertRows(q, spec.table, columns, chunk.map((r) => ({ ...r, ...stamp })));
          },
        });
      }
    }

    for (const { spec, row, extra } of this.updates) {
      steps.push({
        rows: 1,
        bytes: rowSize(row),
        run: async (q, nowIso, actor) => {
          const values: Row = { updated_at: nowIso, ...(STAMPED.has(spec.table) ? { updated_by: actor.label } : {}), ...extra };
          for (const c of spec.columns) if (!spec.key.includes(c)) values[c] = row[c] ?? null;
          const params: unknown[] = spec.key.map((k) => row[k]);
          const sets = Object.keys(values).map((c) => {
            params.push(values[c]);
            return `${c} = $${params.length}`;
          });
          await q.execute(`UPDATE ${spec.table} SET ${sets.join(', ')} WHERE ${spec.key.map((k, i) => `${k} = $${i + 1}`).join(' AND ')}`, params);
        },
      });
    }

    for (const s of this.statements) steps.push({ rows: s.rows, bytes: 0, run: async (q) => void (await q.execute(s.sql, s.params)) });

    const deletes = [...this.deletes.values()].sort((a, b) => rank(b.spec.table) - rank(a.spec.table));
    for (const { spec, keys } of deletes) {
      const chunkSize = spec.key.length === 1 ? 200 : 60;
      for (let at = 0; at < keys.length; at += chunkSize) {
        const chunk = keys.slice(at, at + chunkSize);
        steps.push({
          rows: chunk.length,
          bytes: 0,
          run: async (q) => {
            const params: unknown[] = [];
            let where: string;
            if (spec.key.length === 1) {
              where = `${spec.key[0]} IN (${chunk.map((k) => (params.push(k[spec.key[0]]), `$${params.length}`)).join(', ')})`;
            } else {
              where = chunk.map((k) => `(${spec.key.map((c) => (params.push(k[c]), `${c} = $${params.length}`)).join(' AND ')})`).join(' OR ');
            }
            await q.execute(`DELETE FROM ${spec.table} WHERE ${where}`, params);
          },
        });
      }
    }

    for (let at = 0; at < this.entries.length; at += 50) {
      const chunk = this.entries.slice(at, at + 50);
      const rows = chunk.map((e) => ({
        id: changeId(nowMs),
        table_name: e.table,
        row_id: e.rowId,
        action: e.action,
        before: e.before === undefined ? null : e.before,
        after: e.after === undefined ? null : e.after,
        suggestion_id: e.suggestionId ?? null,
        reason: e.reason ?? null,
        detail: e.detail ?? null,
        undoes: e.undoes ?? null,
        account_id: e.by ?? null,
      }));
      steps.push({
        rows: rows.length,
        bytes: rows.reduce((n, r) => n + rowSize(r), 0),
        run: async (q, nowIso, actor) => {
          await insertRows(
            q,
            'fh.change_log',
            ['id', 'at', 'account_id', 'actor', 'table_name', 'row_id', 'action', 'before', 'after', 'suggestion_id', 'reason', 'detail', 'undoes', 'created_at', 'updated_at'],
            rows.map((r) => ({ ...r, ...(actor.note && !r.account_id ? { detail: { ...(isPlainObject(r.detail) ? r.detail : {}), ...actor.note } } : {}), at: nowIso, account_id: r.account_id ?? actor.accountId, actor: actor.kind, created_at: nowIso, updated_at: nowIso })),
          );
        },
      });
    }
    return steps;
  }

  /** The ids the plan's change-log entries will get are made at `apply`; this returns them in order. */
  async apply(db: Db, opts: ApplyOptions): Promise<ApplyResult> {
    const steps = this.steps(opts.nowMs);
    const nowIso = new Date(opts.nowMs).toISOString();
    const result: ApplyResult = { transactions: 0, rows: 0 };
    if (!steps.length) return result;
    const maxRows = opts.maxRows ?? TX_MAX_ROWS;
    const maxBytes = opts.maxBytes ?? TX_MAX_BYTES;

    const groups: Step[][] = [];
    let current: Step[] = [];
    let rows = 0;
    let bytes = 0;
    for (const s of steps) {
      if (current.length && (rows + s.rows > maxRows || bytes + s.bytes > maxBytes)) {
        groups.push(current);
        current = [];
        rows = 0;
        bytes = 0;
      }
      current.push(s);
      rows += s.rows;
      bytes += s.bytes;
    }
    if (current.length) groups.push(current);
    if (opts.atomic && groups.length > 1) throw new PlanTooLargeError(this.size);

    for (const group of groups) {
      await db.tx(async (q) => {
        if (opts.before) await opts.before(q);
        for (const s of group) await s.run(q, nowIso, opts.actor);
        if (opts.bumpTree !== false) await bumpTreeVersion(q, nowIso);
      });
      result.transactions++;
      result.rows += group.reduce((n, s) => n + s.rows, 0);
    }
    return result;
  }

  /** Carries the plan out inside a transaction the caller already holds (it must fit in one). */
  async applyIn(q: Queryable, opts: Omit<ApplyOptions, 'atomic' | 'before'>): Promise<number> {
    if (this.size > (opts.maxRows ?? TX_MAX_ROWS)) throw new PlanTooLargeError(this.size);
    const nowIso = new Date(opts.nowMs).toISOString();
    for (const s of this.steps(opts.nowMs)) await s.run(q, nowIso, opts.actor);
    if (opts.bumpTree === 'if-moved' ? this.movesRecord : opts.bumpTree !== false && !this.isEmpty) await bumpTreeVersion(q, nowIso);
    return this.size;
  }
}

/** Bytes of row data one transaction carries here (DSQL allows 10 MiB). */
export const TX_MAX_BYTES = 3 * 1024 * 1024;

export interface ApplyOptions {
  actor: Actor;
  nowMs: number;
  /** One transaction or none: for a change made through the site. Throws PlanTooLargeError otherwise. */
  atomic?: boolean;
  /** Runs first inside each transaction (a guard that must hold for the write to go ahead). */
  before?: (q: Queryable) => Promise<void>;
  /** false: the plan touches nothing the function keeps in memory. 'if-moved' (`applyIn`): it says so itself (`movesRecord`), for a writer that writes nothing but its plan. */
  bumpTree?: boolean | 'if-moved';
  maxRows?: number;
  maxBytes?: number;
}

export interface ApplyResult {
  transactions: number;
  rows: number;
}

export class PlanTooLargeError extends Error {
  constructor(readonly rows: number) {
    super(`This change touches ${rows} rows, more than one transaction may carry.`);
    this.name = 'PlanTooLargeError';
  }
}

/** Tells every running copy of the function that its in-memory tree is out of date. */
export async function bumpTreeVersion(q: Queryable, nowIso: string): Promise<void> {
  await q.execute('UPDATE fh.tree_version SET version = version + 1, updated_at = $1 WHERE id = 1', [nowIso]);
}

/** `SELECT … WHERE column IN (…)` for any number of values, in chunks. */
export async function selectIn<T extends Row = Row>(q: Queryable, select: string, column: string, values: readonly unknown[], tail = ''): Promise<T[]> {
  const out: T[] = [];
  const unique = [...new Set(values)];
  for (let at = 0; at < unique.length; at += 500) {
    const chunk = unique.slice(at, at + 500);
    const marks = chunk.map((_v, i) => `$${i + 1}`).join(', ');
    out.push(...(await q.query<T>(`${select} WHERE ${column} IN (${marks}) ${tail}`, chunk)));
  }
  return out;
}
