/**
 * The site's own copy of every web page cited as a source on the site.
 *
 * The research keeps a copy of each source it cites and lists them for the import. A source that enters the
 * record here (an approved suggestion or change, a published story, an administrator's own) had only its
 * link. Which of them want a copy is read from the record itself, not noted by whoever writes a source: a
 * row of fh.source that no import made (`import_hash` is null, numbered above the research's), with an address
 * and no copy. So no way of adding a source can be forgotten, a source from before this existed is found
 * like any other, and a waiting suggestion, which is not a source yet, is not.
 *
 *  - `start` (from the router, once the answer is ready) asks for a run when a request wrote an address into
 *    fh.source (`watchSources`). It is given a second and a half, and what goes wrong with it is only logged:
 *    the schedule finds the source later.
 *  - `run` fetches what is due, one address at a time, once for all the sources that cite it. It is what the
 *    copy function does (copyHandler.ts, on a schedule and when asked), and what the local server does in this process.
 *  - How much is asked for is bounded for each account: so many pages a day (core/audit.ts `planCopyNote`, where the
 *    source is made: past it the row below is there from the start, given up without a try), and so many bytes a day
 *    kept here (`BYTES_PER_DAY`: past it the page waits for the next day).
 *  - The function's readers all read the record again when its version moves, so a run moves it with the first copy it
 *    keeps and then at most once a minute, not with each. A run that is ended half-way may leave copies of its last
 *    minute unannounced: the next run, whatever it is asked for, announces them first.
 *  - fh.source_fetch says how it went. A page that could not be had is tried again after six hours, a day,
 *    three days and a week, then given up; `list` and `retry` are the administrator's.
 *
 * A run has a source to itself until its lease ends (`state` 'trying'), so two runs at once do not fetch
 * twice, and an address that brings the function down is counted before it is fetched. Nothing about a source
 * is logged but reasons and counts: never its address or title.
 */
import { createHash } from 'node:crypto';
import { JOURNEY_SOURCE_BASE as SITE_SOURCE_BASE } from '../db/importer';
import type { SourceFileRow } from '../db/records';
import { SOURCE_FILE_COLUMNS, contentTypeOfKey, sourceIdOf } from '../db/records';
import { bumpTreeVersion } from '../db/sync';
import type { Db, Queryable, Row } from '../db/types';
import { insertRows, isDuplicate, updateRow } from '../db/types';
import type { BlobStore, WebFetcher, WebFetchErrorCode } from '../ports';
import { WebFetchError } from '../ports';
import { copyDelivery, copyPath } from './copies';
import { urlKey } from './story-sources';
import type { CopyFailure } from './web-page';
import { MAX_FILE_BYTES, readWebFile } from './web-page';

export type CopyState = 'wanted' | 'trying' | 'waiting' | 'kept' | 'given-up';

const HOUR = 3_600_000;
/** How long after the first, second … failed try the next one is; after the last of them a page is given up. */
export const RETRY_AFTER_MS = [6 * HOUR, 24 * HOUR, 72 * HOUR, 168 * HOUR] as const;
export const MAX_ATTEMPTS = RETRY_AFTER_MS.length + 1;
/** Longer than a run may take: a source still 'trying' after it was left by a run that ended half-way. */
const LEASE_MS = 15 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;
/** One run: so many addresses, and none begun after so long (the function has five minutes). */
export const RUN_ADDRESSES = 40;
export const RUN_MS = 200_000;
/** Between two pages of one site. */
const PAUSE_MS = 1000;
/** What one account's cited pages may add to the archive in a day (whoever let the source into the record): half of what its thirty pages could come to at the most. */
export const BYTES_PER_DAY = 200 * 1024 * 1024;
/** The least time between two moves of the record's version in one run. */
const BUMP_MS = 60_000;
const START_TIMEOUT_MS = 1500;
const ACCEPT = 'text/html,application/xhtml+xml,application/pdf,image/*;q=0.9,text/plain;q=0.8,*/*;q=0.5';
/** `added_by` of a file the site fetched itself. */
export const COPIED_BY = 'web';

const REASON: Record<WebFetchErrorCode, CopyFailure> = { bad_url: 'bad-address', not_public: 'not-public', unreachable: 'unreachable', timeout: 'timeout', too_large: 'too-large', status: 'status', redirects: 'redirects' };
/** Another try would end the same way. */
const FINAL: ReadonlySet<CopyFailure> = new Set(['bad-address', 'not-public', 'too-large', 'unsupported']);

/** A source that is the site's to copy: it has an address, and no import made it. */
const OURS = `s.import_hash IS NULL AND s.number > ${SITE_SOURCE_BASE} AND s.url IS NOT NULL AND s.url <> ''`;
const HAS_COPY = "EXISTS (SELECT 1 FROM fh.source_file x WHERE x.source_id = s.id AND x.hidden_at IS NULL AND x.role <> 'scan')";

/** A site-added source without a copy of the page it cites, for an administrator. */
export interface MissingCopy {
  n: number;
  title: string;
  url: string;
  /** `wanted`: not tried yet, or asked for again. `removed`: a copy was kept, and has been hidden or removed since. */
  state: CopyState | 'removed';
  reason: CopyFailure | null;
  /** The status the site answered with, when that is the reason. */
  httpStatus: number | null;
  attempts: number;
  lastAt: string | null;
  nextAt: string | null;
  /** A copy is shown with the source, but it is of the address the source had before. */
  olderCopy: boolean;
}

export interface CopyRun {
  kept: number;
  failed: number;
  /** Sources another run had, or that changed while their page was fetched. */
  skipped: number;
}

export type RetryAnswer = 'asked' | 'trying' | 'unknown' | 'has_copy' | 'no_address' | 'research';

export interface SourceCopyService {
  /** An address was written into fh.source: the next `start` asks for a run. */
  noteWanted(): void;
  /** Asks for a run if there is reason to. Never throws, and never takes longer than a moment. */
  start(): Promise<void>;
  /** Fetches what is due. Needs the archive and a fetcher; without them it does nothing. */
  run(opts?: { addresses?: number; ms?: number }): Promise<CopyRun>;
  list(): Promise<{ kept: number; missing: MissingCopy[] }>;
  retry(n: number): Promise<RetryAnswer>;
}

export interface SourceCopyDeps {
  db: Db;
  archive?: BlobStore;
  web?: WebFetcher;
  /** Asks for a run elsewhere: the copy function, invoked without waiting for it (aws/copier.ts). */
  startRun?: () => Promise<void>;
  now: () => number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
  pauseMs?: number;
}

const WRITES_SOURCE = /^\s*(?:INSERT INTO|UPDATE)\s+fh\.source\b/i;

/** The database with one ear open: `wrote` is called when a write that has gone through put an address into fh.source. */
export function watchSources(db: Db, wrote: () => void): Db {
  const tells = (sql: string, params?: readonly unknown[]): boolean => WRITES_SOURCE.test(sql) && (params ?? []).some((p) => typeof p === 'string' && /^https?:\/\//i.test(p));
  return {
    dialect: db.dialect,
    close: () => db.close(),
    async query(sql, params) {
      const rows = await db.query(sql, params);
      if (tells(sql, params)) wrote();
      return rows as never;
    },
    async execute(sql, params) {
      const n = await db.execute(sql, params);
      if (tells(sql, params)) wrote();
      return n;
    },
    async tx(fn) {
      let told = false;
      const out = await db.tx((q) => {
        told = false;
        const hear = (sql: string, params?: readonly unknown[]) => void (told ||= tells(sql, params));
        return fn({
          query: (sql, params) => (hear(sql, params), q.query(sql, params)),
          execute: (sql, params) => (hear(sql, params), q.execute(sql, params)),
        });
      });
      if (told) wrote();
      return out;
    },
  };
}

/** Whether a source has a copy that can be opened, noted on its row again after a file of it was hidden, shown or removed. */
export async function noteCopyKept(q: Queryable, sourceId: string): Promise<void> {
  await q.execute(`UPDATE fh.source s SET copy_kept = ${HAS_COPY} WHERE s.id = $1 AND s.import_hash IS NULL`, [sourceId]);
}

/** The archive key of a fetched file: the site it came from, for whoever downloads it, and a part of its hash. */
export function webCopyKey(url: string, hash: string, ext: string): string {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    // named without it
  }
  const name = host.toLowerCase().replace(/^www\./, '').replace(/[^a-z0-9.-]+/g, '-').replace(/\.{2,}/g, '.').replace(/^[^a-z0-9]+/, '').slice(0, 60) || 'page';
  return `web/${name}-${hash.slice(0, 16)}.${ext}`;
}

interface Due {
  id: string;
  /** The account that wrote the source as it is. */
  by: string;
  url: string;
  tried: string | null;
  state: CopyState | null;
  attempts: number;
}
interface Claimed {
  id: string;
  url: string;
  attempt: number;
}
interface CopyFile {
  role: 'saved-page' | 'page-text';
  key: string;
  bytes: Uint8Array;
}
type Fetched = { ok: true; files: CopyFile[] } | { ok: false; reason: CopyFailure; status?: number };

const isoOf = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string | Date).toISOString());

export function createSourceCopyService(deps: SourceCopyDeps): SourceCopyService {
  const { db, now } = deps;
  const at = (ms = 0) => new Date(now() + ms).toISOString();
  let wanted = false;

  // a source a run ended on goes after all the others: whatever ended it does not hold the rest back again
  async function due(limit: number): Promise<Due[]> {
    const rows = await db.query<Row>(
      `SELECT s.id, s.url, s.updated_by, f.url AS tried, f.state, f.attempts
         FROM fh.source s LEFT JOIN fh.source_fetch f ON f.source_id = s.id
        WHERE ${OURS} AND s.hidden_at IS NULL
          AND ((f.source_id IS NULL AND NOT ${HAS_COPY}) OR (f.url <> s.url AND f.state <> 'trying') OR f.next_at <= $1)
        ORDER BY CASE WHEN f.state = 'trying' THEN 1 ELSE 0 END, f.next_at NULLS FIRST, s.number DESC LIMIT ${limit}`,
      [at()],
    );
    return rows.map((r) => ({ id: String(r.id), by: String(r.updated_by ?? ''), url: String(r.url), tried: (r.tried as string | null) ?? null, state: (r.state as CopyState | null) ?? null, attempts: Number(r.attempts ?? 0) }));
  }

  /** Takes a source for this run, its try counted. Null: another run has it, or it was left half-way for the last time. */
  async function claim(d: Due): Promise<Claimed | null> {
    const attempt = d.tried === d.url ? d.attempts + 1 : 1;
    const stamp = at();
    if (d.state === null) {
      try {
        await db.tx((q) => insertRows(q, 'fh.source_fetch', ['source_id', 'url', 'state', 'attempts', 'last_at', 'next_at', 'created_at', 'updated_at'], [{ source_id: d.id, url: d.url, state: 'trying', attempts: attempt, last_at: stamp, next_at: at(LEASE_MS), created_at: stamp, updated_at: stamp }]));
      } catch (e) {
        if (isDuplicate(e)) return null;
        throw e;
      }
      return { id: d.id, url: d.url, attempt };
    }
    const over = attempt > MAX_ATTEMPTS;
    // only if the row is as it was read: of two runs one finds it so
    const mine = await db.execute(
      `UPDATE fh.source_fetch SET url = $4, state = $5, attempts = $6, reason = $7, http_status = NULL, last_at = $8, next_at = $9, updated_at = $8 WHERE source_id = $1 AND state = $2 AND attempts = $3`,
      [d.id, d.state, d.attempts, d.url, over ? 'given-up' : 'trying', over ? d.attempts : attempt, over ? 'interrupted' : null, stamp, over ? null : at(LEASE_MS)],
    );
    return mine && !over ? { id: d.id, url: d.url, attempt } : null;
  }

  /** Bytes kept today of the pages an account's sources cite. */
  async function keptToday(by: string): Promise<number> {
    const rows = await db.query<Row>('SELECT sum(f.bytes) AS n FROM fh.source_file f JOIN fh.source s ON s.id = f.source_id WHERE f.added_by = $1 AND f.updated_at >= $2 AND s.updated_by = $3', [COPIED_BY, `${at().slice(0, 10)}T00:00:00.000Z`, by]);
    return Number(rows[0]?.n ?? 0);
  }

  /** Leaves a source for tomorrow, its tries as they were. */
  async function postpone(d: Due): Promise<void> {
    const stamp = at();
    const next = new Date(Date.parse(`${stamp.slice(0, 10)}T00:00:00.000Z`) + 24 * HOUR).toISOString();
    if (d.state === null) {
      try {
        await db.tx((q) => insertRows(q, 'fh.source_fetch', ['source_id', 'url', 'state', 'attempts', 'next_at', 'created_at', 'updated_at'], [{ source_id: d.id, url: d.url, state: 'waiting', attempts: 0, next_at: next, created_at: stamp, updated_at: stamp }]));
      } catch (e) {
        if (!isDuplicate(e)) throw e;
      }
      return;
    }
    // (only if the row is as it was read: another run may have the source by now)
    await db.execute(`UPDATE fh.source_fetch SET url = $4, state = 'waiting', attempts = $5, reason = NULL, http_status = NULL, next_at = $6, updated_at = $7 WHERE source_id = $1 AND state = $2 AND attempts = $3`, [d.id, d.state, d.attempts, d.url, d.tried === d.url ? d.attempts : 0, next, stamp]);
  }

  /** Tells every running copy of the API of copies that a run kept and did not live to announce. */
  async function announceLeftOvers(): Promise<void> {
    const left = await db.query<Row>('SELECT 1 AS x FROM fh.source_file f, fh.tree_version v WHERE f.added_by = $1 AND f.updated_at > v.updated_at LIMIT 1', [COPIED_BY]);
    if (left.length) await db.tx((q) => bumpTreeVersion(q, at()));
  }

  async function fetchCopy(web: WebFetcher, archive: BlobStore, url: string): Promise<Fetched> {
    let got;
    try {
      // an address cited as http:// is asked for over https, which is all the fetcher speaks and what nearly every site answers on by now
      got = await web.get(url.replace(/^http:\/\//i, 'https://'), { maxBytes: MAX_FILE_BYTES, timeoutMs: FETCH_TIMEOUT_MS, accept: ACCEPT });
    } catch (e) {
      return e instanceof WebFetchError ? { ok: false, reason: REASON[e.code] ?? 'unreachable', status: e.status } : { ok: false, reason: 'unreachable' };
    }
    let read;
    try {
      read = readWebFile(got.bytes, url, got.url);
    } catch {
      // whatever a page does to the reading of it, the other pages of the run are still fetched
      return { ok: false, reason: 'unsupported' };
    }
    if (!read.ok) return read;
    const hash = createHash('sha256').update(got.bytes).digest('hex');
    const files: CopyFile[] = [];
    if (read.ext !== 'txt') files.push({ role: 'saved-page', key: webCopyKey(url, hash, read.ext), bytes: got.bytes });
    // the readable text begins as the research's do: the page's title, its address and the day
    if (read.text !== undefined) files.push({ role: 'page-text', key: webCopyKey(url, hash, 'txt'), bytes: Buffer.from(`${read.title ? `${read.title}\n` : ''}${url}\nSaved ${at().slice(0, 10)}\n\n${read.text}\n`, 'utf8') });
    try {
      for (const f of files) {
        if (!copyPath(f.key)) throw new Error('BadKey');
        // stored under the type it is handed over with: a page is no page here either
        await archive.putBytes(f.key, f.bytes, copyDelivery(f.key).contentType);
      }
    } catch {
      return { ok: false, reason: 'storage' };
    }
    return { ok: true, files };
  }

  /** Records what became of one source; `announce` moves the record's version with a copy that is kept. False: it was no longer this run's, or is not what it was. */
  async function settle(c: Claimed, got: Fetched, announce: boolean): Promise<boolean> {
    const stamp = at();
    return db.tx(async (q) => {
      const f = (await q.query<Row>('SELECT state, attempts FROM fh.source_fetch WHERE source_id = $1', [c.id]))[0];
      if (!f || f.state !== 'trying' || Number(f.attempts) !== c.attempt) return false;
      const note = (values: Row) => updateRow(q, 'fh.source_fetch', 'source_id', c.id, { ...values, updated_at: stamp });
      const s = (await q.query<{ url: string | null }>('SELECT url FROM fh.source WHERE id = $1', [c.id]))[0];
      if (!s) {
        await q.execute('DELETE FROM fh.source_fetch WHERE source_id = $1', [c.id]);
        return false;
      }
      // it cites another address by now: that one is due at once
      if (s.url !== c.url) {
        await note({ state: 'wanted', attempts: 0, next_at: stamp });
        return false;
      }
      if (!got.ok) {
        const wait = FINAL.has(got.reason) ? undefined : RETRY_AFTER_MS[c.attempt - 1];
        await note({ state: wait === undefined ? 'given-up' : 'waiting', reason: got.reason, http_status: got.status ?? null, next_at: wait === undefined ? null : at(wait) });
        return true;
      }
      const have = await q.query<{ id: string; hidden_at: unknown }>('SELECT id, hidden_at FROM fh.source_file WHERE source_id = $1 AND added_by = $2', [c.id, COPIED_BY]);
      const rows: SourceFileRow[] = got.files.map((x) => {
        const name = x.key.slice(x.key.lastIndexOf('/') + 1);
        return { id: `${c.id}:web:${x.role}:${name.slice(name.lastIndexOf('-') + 1, name.lastIndexOf('.'))}`, source_id: c.id, bucket: 'archive', s3_key: x.key, role: x.role, page_number: 1, content_type: contentTypeOfKey(x.key), bytes: x.bytes.length, sha256: createHash('sha256').update(x.bytes).digest('hex'), original_name: name, added_by: COPIED_BY };
      });
      // the copy before it (of another address, or of the page as it was) steps back; an administrator can bring it out again
      for (const old of have) if (old.hidden_at === null && !rows.some((r) => r.id === old.id)) await updateRow(q, 'fh.source_file', 'id', old.id, { hidden_at: stamp, hidden_by: COPIED_BY, updated_at: stamp });
      for (const r of rows) {
        const { id, ...rest } = r;
        if (have.some((old) => old.id === id)) await updateRow(q, 'fh.source_file', 'id', id, { ...rest, hidden_at: null, hidden_by: null, updated_at: stamp });
        else await insertRows(q, 'fh.source_file', [...SOURCE_FILE_COLUMNS, 'added_at', 'created_at', 'updated_at'], [{ ...r, added_at: stamp, created_at: stamp, updated_at: stamp }]);
      }
      await q.execute('UPDATE fh.source SET copy_kept = true WHERE id = $1', [c.id]);
      await note({ state: 'kept', reason: null, http_status: null, next_at: null });
      // every running copy of the API reads the tree again after it. Here, with the copy, and not at the end of the
      // run alone: a later page can end the run without warning
      if (announce) await bumpTreeVersion(q, stamp);
      return true;
    });
  }

  return {
    noteWanted() {
      wanted = true;
    },

    async start() {
      if (!wanted) return;
      wanted = false;
      if (!deps.startRun) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([deps.startRun(), new Promise((_resolve, reject) => (timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { name: 'Timeout' })), START_TIMEOUT_MS)))]);
      } catch (e) {
        deps.log?.('source_copies_not_started', { name: e instanceof Error ? e.name : 'unknown' });
      } finally {
        clearTimeout(timer);
      }
    },

    async run(opts = {}) {
      const out: CopyRun = { kept: 0, failed: 0, skipped: 0 };
      const { archive, web } = deps;
      if (!archive || !web) return out;
      const started = now();
      await announceLeftOvers();
      let announced: number | null = null;
      let unsaid = false;
      const spent = new Map<string, number>();
      const groups = new Map<string, Due[]>();
      for (const d of await due(200)) groups.set(urlKey(d.url), [...(groups.get(urlKey(d.url)) ?? []), d]);
      const reasons: Partial<Record<CopyFailure, number>> = {};
      let lastHost = '';
      for (const group of [...groups.values()].slice(0, opts.addresses ?? RUN_ADDRESSES)) {
        if (now() - started >= (opts.ms ?? RUN_MS)) break;
        const { by } = group[0] as Due;
        if (!spent.has(by)) spent.set(by, await keptToday(by));
        if ((spent.get(by) as number) >= BYTES_PER_DAY) {
          for (const d of group) await postpone(d);
          out.skipped += group.length;
          continue;
        }
        const mine: Claimed[] = [];
        for (const d of group) {
          const c = await claim(d);
          if (c) mine.push(c);
          else out.skipped++;
        }
        if (!mine.length) continue;
        const host = urlKey(mine[0].url).split('/')[2] ?? '';
        const pause = deps.pauseMs ?? PAUSE_MS;
        if (host === lastHost && pause) await new Promise((r) => setTimeout(r, pause));
        lastHost = host;
        const got = await fetchCopy(web, archive, mine[0].url);
        for (const c of mine) {
          const announce = got.ok && (announced === null || now() - announced >= BUMP_MS);
          if (!(await settle(c, got, announce))) out.skipped++;
          else if (got.ok) {
            out.kept++;
            if (announce) announced = now();
            unsaid = !announce;
            spent.set(by, (spent.get(by) as number) + got.files.reduce((n, f) => n + f.bytes.length, 0));
          } else {
            out.failed++;
            reasons[got.reason] = (reasons[got.reason] ?? 0) + 1;
          }
        }
      }
      if (unsaid) await db.tx((q) => bumpTreeVersion(q, at()));
      if (out.kept || out.failed || out.skipped) deps.log?.('source_copies', { ...out, reasons, ms: now() - started });
      return out;
    },

    async list() {
      const rows = await db.query<Row>(
        `SELECT s.number, s.title, s.url, f.url AS tried, f.state, f.reason, f.http_status, f.attempts, f.last_at, f.next_at, ${HAS_COPY} AS has_copy
           FROM fh.source s LEFT JOIN fh.source_fetch f ON f.source_id = s.id
          WHERE ${OURS} AND s.hidden_at IS NULL ORDER BY s.number DESC`,
      );
      const missing: MissingCopy[] = [];
      for (const r of rows) {
        const current = r.tried === r.url;
        if (r.has_copy === true && (r.state === null || (current && r.state === 'kept'))) continue;
        // what is known of another address says nothing about this one
        const known = current && r.state !== 'wanted';
        missing.push({
          n: Number(r.number),
          title: String(r.title),
          url: String(r.url),
          state: !current ? 'wanted' : r.state === 'kept' ? 'removed' : (r.state as CopyState),
          reason: known ? ((r.reason as CopyFailure | null) ?? null) : null,
          httpStatus: known && r.http_status !== null ? Number(r.http_status) : null,
          attempts: current ? Number(r.attempts) : 0,
          lastAt: current ? isoOf(r.last_at) : null,
          nextAt: current && r.state === 'waiting' ? isoOf(r.next_at) : null,
          olderCopy: r.has_copy === true,
        });
      }
      return { kept: rows.length - missing.length, missing };
    },

    async retry(n) {
      const id = sourceIdOf(n);
      const answer = await db.tx(async (q): Promise<RetryAnswer> => {
        const s = (await q.query<Row>(`SELECT s.url, s.import_hash, ${HAS_COPY} AS has_copy FROM fh.source s WHERE s.id = $1`, [id]))[0];
        if (!s) return 'unknown';
        if (s.import_hash !== null || n <= SITE_SOURCE_BASE) return 'research';
        if (!s.url) return 'no_address';
        const f = (await q.query<Row>('SELECT url, state, next_at FROM fh.source_fetch WHERE source_id = $1', [id]))[0];
        if (s.has_copy === true && (!f || (f.url === s.url && f.state === 'kept'))) return 'has_copy';
        if (f?.state === 'trying' && Date.parse(isoOf(f.next_at) ?? '') > now()) return 'trying';
        const stamp = at();
        const values = { url: s.url, state: 'wanted', attempts: 0, next_at: stamp, updated_at: stamp };
        if (f) await updateRow(q, 'fh.source_fetch', 'source_id', id, values);
        else await insertRows(q, 'fh.source_fetch', ['source_id', ...Object.keys(values), 'created_at'], [{ source_id: id, ...values, created_at: stamp }]);
        return 'asked';
      });
      if (answer === 'asked') wanted = true;
      return answer;
    },
  };
}
