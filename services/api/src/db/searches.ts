/**
 * The rows of "searched before" (`fh.record_search`, db/schema/022): where they are written about by whoever removes or
 * merges people. What a search is, who may report one and how it is shown is core/searches.ts.
 *
 * The table came with migration 022, and a new version of the site runs before it is applied. A statement about a table
 * that is not there ends the transaction it is in, so inside one the list of migrations is asked first (`holdsSearches`).
 */
import type { Queryable, Row } from './types';
import { sqlState } from './types';

export interface SearchRun {
  /** The day it was made, yyyy-mm-dd. */
  on: string;
  /** When it was reported. */
  at: string;
  /** The account. */
  by: string;
  via: 'web' | 'mcp';
}
export interface SearchRow extends Row {
  id: string;
  person_id: string;
  same_key: string;
  place: string;
  url: string | null;
  terms: string;
  result: string;
  coverage: string | null;
  questions: string[] | null;
  note: string | null;
  searched_on: string;
  times: number;
  runs: SearchRun[];
}

export const SEARCH_COLUMNS = 'id, person_id, same_key, place, url, terms, result, coverage, questions, note, searched_on, times, runs';
/** Reports of one search that are kept one by one: older ones are only counted. */
export const RUNS_KEPT = 50;

/** Whether the table is there: safe inside a transaction. */
export const holdsSearches = async (q: Queryable): Promise<boolean> => (await q.query("SELECT 1 FROM fh.schema_migration WHERE version = '022'")).length > 0;

/** The searches of some people, or null while the table is not there. Not inside a transaction. */
export async function searchesOf(db: Queryable, personIds: readonly string[]): Promise<SearchRow[] | null> {
  const out: SearchRow[] = [];
  try {
    for (let at = 0; at < personIds.length; at += 200) {
      const some = personIds.slice(at, at + 200);
      out.push(...(await db.query<SearchRow>(`SELECT ${SEARCH_COLUMNS} FROM fh.record_search WHERE person_id IN (${some.map((_p, i) => `$${i + 1}`).join(', ')}) ORDER BY searched_on DESC, updated_at DESC, id`, some)));
    }
  } catch (e) {
    if (sqlState(e) === '42P01') return null;
    throw e;
  }
  return out.map((r) => ({ ...r, times: Number(r.times) }));
}

/** What two rows of the same search come to: counted together, the later one's words. */
export function joinedSearch(a: SearchRow, b: SearchRow): Pick<SearchRow, 'searched_on' | 'times' | 'runs' | 'questions' | 'coverage' | 'url' | 'note' | 'result'> {
  const [late, early] = a.searched_on >= b.searched_on ? [a, b] : [b, a];
  const questions = [...new Set([...(early.questions ?? []), ...(late.questions ?? [])])];
  return {
    searched_on: late.searched_on, times: a.times + b.times, result: late.result,
    runs: [...a.runs, ...b.runs].sort((x, y) => (x.at < y.at ? -1 : 1)).slice(-RUNS_KEPT),
    questions: questions.length ? questions : null, coverage: late.coverage ?? early.coverage, url: late.url ?? early.url, note: late.note ?? early.note,
  };
}

/** Two people are one: the searches made for either are the kept one's. How many moved. In the caller's transaction. */
export async function mergeSearches(q: Queryable, fromId: string, into: string, at: string): Promise<number> {
  if (!(await holdsSearches(q))) return 0;
  const rows = (await q.query<SearchRow>(`SELECT ${SEARCH_COLUMNS} FROM fh.record_search WHERE person_id IN ($1, $2)`, [fromId, into])).map((r) => ({ ...r, times: Number(r.times) }));
  const theirs = new Map(rows.filter((r) => r.person_id === into).map((r) => [r.same_key, r]));
  const mine = rows.filter((r) => r.person_id === fromId);
  for (const r of mine) {
    const same = theirs.get(r.same_key);
    if (!same) {
      await q.execute('UPDATE fh.record_search SET person_id = $2, updated_at = $3 WHERE id = $1', [r.id, into, at]);
      continue;
    }
    const one = joinedSearch(same, r);
    await q.execute('DELETE FROM fh.record_search WHERE id = $1', [r.id]);
    await q.execute('UPDATE fh.record_search SET searched_on = $2, times = $3, runs = $4, questions = $5, coverage = $6, url = $7, note = $8, result = $9, updated_at = $10 WHERE id = $1', [same.id, one.searched_on, one.times, one.runs, one.questions, one.coverage, one.url, one.note, one.result, at]);
  }
  return mine.length;
}
