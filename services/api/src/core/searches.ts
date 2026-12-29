/**
 * "Searched before": where somebody looked for a person and found nothing, or nothing the record lacks (docs/spec.md, same
 * title). An assistant reports it (`report_search`), or a member from the person's page, and it applies at once: a
 * search that found nothing states no fact about the family, so there is nothing to review. What WAS found is never taken here:
 * it is a finding, and goes with its source where findings go.
 *
 * The file of an end of line (core/walls.ts) has a log of searches of its own, written by the research and brought in with
 * the workspace: nothing here writes into it. The two are read together instead (`trailOf`): a search is in what
 * `get_person`, `get_wall` and the person's page show whichever of them has it, and once where both do.
 *
 * What an administrator has hidden is not told by a search either: one whose words name a hidden person, or say what a hidden field
 * of this one says, is left out for everybody (`hiddenWords`), and goes for good with what is removed for good (`forgetSaid`).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { SearchRow, SearchRun } from '../db/searches';
import { SEARCH_COLUMNS, holdsSearches, joinedSearch, searchesOf } from '../db/searches';
import { alternateField, hiddenOf } from '../db/hidden';
import { marksOf } from '../db/site-fields';
import { Plan, selectIn } from '../db/sync';
import { loadPeopleFull } from '../db/tree-store';
import type { Db, Queryable, Row } from '../db/types';
import { isDuplicate } from '../db/types';
import type { KV } from '../ports';
import { GONE_MEMBER, personOrTypedName } from './author-name';
import { OWN_PAGE_ONLY, actorOf, isConfirmed } from './hand';
import { scrubLog } from './kept-log';
import { ProfileError } from './profile-approvals';
import { allowToday } from './rate';
import type { ResearchService } from './research';
import { BRANCH_CLOSED_MESSAGE } from './research';
import type { Snapshot, TreeService } from './snapshot';
import { fold, squash } from './tree';
import type { SessionUser, Wall } from './types';
import { asHttpUrl, asText, isId, isPlainObject } from './validate';
import type { RecheckReportView, WallService } from './walls';
import { MAX_ADDRESS } from './web-files';

/** What a search reported here came to. The first is the word of an end-of-line file (core/types.ts SEARCH_RESULTS). */
export const NOTHING_FOUND = ['nothing', 'nothing new'] as const;
export const COVERAGE = ['first page', 'every result', 'gap in the collection'] as const;
/** What a search was to answer: the same words `list_weak_points` has for what is weak (core/weak.ts). */
export const QUESTIONS = ['name', 'parents', 'birth', 'marriage', 'death', 'burial', 'children', 'home', 'event', 'work', 'service', 'journey'] as const;
export type Question = (typeof QUESTIONS)[number];

/** Reports of one account in a day, by hand and through its assistants together. */
export const SEARCHES_PER_DAY = 150;
export const WHERE_MAX = 200;
export const TERMS_MAX = 400;
export const NOTE_MAX = 300;

export const BEING_UPDATED = 'The site is being updated and cannot take this yet. Try again later today: nothing was recorded.';
const FOUND_WORDS = 'A search report only says what was NOT found. What you found is a finding: send it with update_person (or report_recheck, for the re-check list of an end of line), with the record as its source.';

/** One search as it is read: from the site, from the file of an end of line, or from a re-check that is not in that file yet. */
export interface Search {
  from: 'site' | 'file' | 'recheck';
  where: string;
  url?: string;
  /** The names, years and places tried (in a file: how it was searched). */
  terms: string;
  /** `nothing` or `nothing new`; a file has the other words of SEARCH_RESULTS too. */
  result: string;
  /** The last time, yyyy-mm-dd ('' where a file does not say). */
  date: string;
  times: number;
  coverage?: string;
  questions?: string[];
  note?: string;
  /** Who, the last time. */
  by?: string;
  /** Through their assistant. */
  assistant?: true;
  /** It is in the end-of-line file as well. */
  inFile?: true;
  /** A re-check that no administrator has looked at yet. */
  waiting?: true;
  /** Of the site's: its id, and whether the reader may take it out (all of it: an administrator; their own reports: a member). */
  id?: string;
  mine?: true;
  removable?: true;
}
export interface Trail {
  /** False while the table is not there: nothing can be reported yet. */
  ready: boolean;
  /** Newest first. */
  searches: Search[];
}

const refuse = (status: number, code: string, message: string): never => {
  throw new ProfileError(status, code, message);
};

/** Somebody else's report came between reading the row and writing it: the transaction runs again (db/types.ts `isRetryable`). */
const stillSo = (rows: number): void => {
  if (!rows) throw Object.assign(new Error('The search was reported again meanwhile.'), { code: '40001' });
};

// ---------------------------------------------------------------------------------------------
// the same search, and words that are hidden
// ---------------------------------------------------------------------------------------------

const wordsOf = (s: string): string[] => squash(fold(s)).split(' ').filter(Boolean);
/** The same place and the same terms, whatever their capitals, accents and marks, and in whatever order the terms are. */
export const searchKey = (where: string, terms: string): string => createHash('sha256').update(`${wordsOf(where).join('')}\n${[...new Set(wordsOf(terms))].sort().join(' ')}`).digest('hex').slice(0, 32);

/** What a text may not say. `all`: every one of these words, in any order (a name). `phrase`: these, one after the other. */
type Hidden = { all: string[] } | { phrase: string };
const saysAny = (hidden: readonly Hidden[], text: string): boolean => {
  if (!hidden.length) return false;
  const words = wordsOf(text), line = ` ${words.join(' ')} `;
  return hidden.some((h) => ('all' in h ? h.all.every((w) => words.includes(w)) : line.includes(` ${h.phrase} `)));
};
const textOfRow = (r: Pick<SearchRow, 'place' | 'url' | 'terms' | 'note'>): string => {
  let url = r.url ?? '';
  try {
    url = decodeURIComponent(url.replace(/\+/g, ' '));
  } catch {
    // read as it stands
  }
  return [r.place, url, r.terms, r.note ?? ''].join(' ');
};

/** A name, by its first word and its last: "Rowan, Ada" and "Ada B. Rowan" are both her. */
const nameWords = (name: unknown): Hidden[] => {
  const w = typeof name === 'string' ? wordsOf(name) : [];
  return w.length > 1 ? [{ all: [w[0] as string, w[w.length - 1] as string] }] : [];
};
const namesOfPeople = (rows: readonly Row[]): Hidden[] => rows.flatMap((r) => [r.display_name, ...(Array.isArray(r.also_known_as) ? r.also_known_as : [])].flatMap(nameWords));
const LINKS = ['parents', 'leadParents', 'adoptive', 'steps', 'spouses'];
/** The fields that are a date and a place. */
const FACT_FIELDS: ReadonlySet<string> = new Set(['born', 'died', 'buried']);

/** A date or a place, as a search might say it: the whole of it, the year of a birth or a death alone, and a place by its first name. */
function wordsOfText(v: unknown, dated: boolean): Hidden[] {
  if (typeof v !== 'string' || !v.trim()) return [];
  const years = dated ? (v.match(/(?<!\d)\d{4}(?!\d)/g) ?? []) : [];
  return [...new Set([v, v.split(/[,(]/)[0] as string].map((s) => wordsOf(s).join(' ')).concat(years))].filter(Boolean).map((phrase) => ({ phrase }));
}

/** What these fields of a person say, for fields that are hidden or about to be removed: their values, the rival ones, and what they said before they were changed on the site. */
async function saidIn(q: Queryable, personId: string, fields: Iterable<string>): Promise<Hidden[]> {
  const person = (await loadPeopleFull(q, [personId])).people.get(personId) as unknown as Record<string, unknown> | undefined;
  if (!person) return [];
  const some = [...fields];
  const linked = some.filter((f) => LINKS.includes(f)).flatMap((f) => (Array.isArray(person[f]) ? (person[f] as unknown[]) : []));
  const ids = [...new Set(linked.map((x) => String(isPlainObject(x) ? x.id : x)))];
  const out: Hidden[] = [...(ids.length ? namesOfPeople(await selectIn<Row>(q, 'SELECT display_name, also_known_as FROM fh.person', 'id', ids)) : []), ...linked.flatMap((x) => (isPlainObject(x) ? wordsOfText(x.m, false) : []))];
  const marks = marksOf((await q.query<Row>('SELECT site_fields FROM fh.person WHERE id = $1', [personId]))[0]?.site_fields);
  const rivals = await q.query<Row>("SELECT field, value_text, preferred_text FROM fh.alternate_fact WHERE subject_table = 'person' AND subject_id = $1", [personId]);
  for (const f of some) {
    if (f === 'aka' && Array.isArray(person.aka)) out.push(...person.aka.flatMap(nameWords));
    if (f === 'aka') out.push(...(await q.query<Row>('SELECT full_text FROM fh.person_name WHERE person_id = $1', [personId])).flatMap((r) => nameWords(r.full_text)));
    if (f === 'lived' && typeof person.lived === 'string') out.push(...person.lived.split('→').flatMap((h) => wordsOfText(h, false)));
    if (!FACT_FIELDS.has(f)) continue;
    const now = isPlainObject(person[f]) ? (person[f] as Record<string, unknown>) : {};
    const before = Object.entries(marks).flatMap(([k, m]) => (k.startsWith(`${f}.`) ? [(m as { was?: unknown }).was] : []));
    const beside = rivals.filter((r) => alternateField(r.field) === f).flatMap((r) => [r.value_text, r.preferred_text]);
    for (const v of [now.d, now.p, ...before, ...beside]) out.push(...wordsOfText(v, f !== 'buried'));
  }
  return out;
}

/** What no search shown may say: the names of everybody who is hidden, and for each of these people what their own hidden fields say. */
async function hiddenWords(q: Queryable, snap: Snapshot, personIds: readonly string[]): Promise<(personId: string) => Hidden[]> {
  const people = namesOfPeople(await q.query<Row>('SELECT display_name, also_known_as FROM fh.person WHERE hidden_at IS NOT NULL'));
  const own = new Map<string, Hidden[]>();
  for (const id of personIds) {
    const fields = hiddenOf(snap.hidden, id);
    if (fields.size) own.set(id, await saidIn(q, id, fields));
  }
  return (id) => [...people, ...(own.get(id) ?? [])];
}

/** Takes out, for good, the searches that say what is being removed: of a person (their name, wherever it was searched for), or of one field (on their own page). Run before the rows it is read from go; in the caller's transaction. */
export async function forgetSaid(q: Queryable, personId: string, field: string | null, at: string): Promise<void> {
  if (!(await holdsSearches(q))) return;
  const said = field === null ? namesOfPeople(await q.query<Row>('SELECT display_name, also_known_as FROM fh.person WHERE id = $1', [personId])) : await saidIn(q, personId, [field]);
  if (!said.length && field !== null) return;
  const rows = await q.query<SearchRow>(`SELECT ${SEARCH_COLUMNS} FROM fh.record_search ${field === null ? '' : 'WHERE person_id = $1'}`, field === null ? [] : [personId]);
  const gone = rows.filter((r) => (field === null && r.person_id === personId) || saysAny(said, textOfRow(r))).map((r) => r.id);
  for (const id of gone) await q.execute('DELETE FROM fh.record_search WHERE id = $1', [id]);
  await scrubLog(q, 'record_search', gone, at);
}

// ---------------------------------------------------------------------------------------------
// the trail: the site's searches, the file's, and the re-checks on their way into it
// ---------------------------------------------------------------------------------------------

const byDate = (a: Search, b: Search): number => (a.date === b.date ? 0 : a.date > b.date ? -1 : 1);

/** Everything on record about where somebody was looked for: once each, newest first. */
export function trailOf(site: readonly (Search & { key: string })[], wall: Wall | undefined, reports: readonly RecheckReportView[] = []): Search[] {
  const file = (wall?.searched ?? []).map((s) => ({ key: searchKey(s.where ?? '', s.how ?? ''), s }));
  const mine = new Set(site.map((s) => s.key));
  const out: Search[] = site.map(({ key, ...s }) => {
    const also = file.filter((f) => f.key === key);
    return also.length ? { ...s, times: s.times + also.length, inFile: true as const, date: [s.date, ...also.map((f) => f.s.date ?? '')].sort().at(-1) as string } : s;
  });
  for (const { key, s } of file) if (!mine.has(key)) out.push({ from: 'file', where: s.where ?? 'Search', ...(s.url ? { url: s.url } : {}), terms: s.how ?? '', result: String(s.result ?? ''), date: s.date ?? '', times: 1 });
  // (one that was kept before the file was last gone over is in the file by now)
  const inFile = (r: RecheckReportView): boolean => r.status === 'approved' && !!wall?.last_checked && (r.decidedAt ?? r.created).slice(0, 10) <= wall.last_checked;
  for (const r of reports) {
    if (!r.recheck || r.status === 'rejected' || inFile(r)) continue;
    const source = r.sources[0] as { title?: string; url?: string } | undefined;
    const url = r.recheck.url ?? source?.url;
    out.push({ from: 'recheck', where: source?.title || r.recheck.what || 'A re-check', ...(url ? { url } : {}), terms: r.recheck.what ?? '', result: r.recheck.outcome, date: r.created.slice(0, 10), times: 1, by: r.mine ? 'you' : r.by, ...(r.status === 'pending' ? { waiting: true as const } : {}) });
  }
  return out.sort(byDate);
}

/** How many searches there are, and found nothing, as a line about an end of line counts them: a re-check nobody has looked at is not one yet. */
export function searchTally(list: readonly Search[]): { searched: number; nothing: number } {
  const made = list.filter((s) => s.from !== 'recheck');
  return { searched: made.length, nothing: made.filter((s) => s.result.startsWith('nothing')).length };
}

export interface SearchReport {
  search: Search;
  /** It was on record already: how it stood before this report. */
  before: { times: number; last: string } | null;
}

export interface SearchService {
  /** Where this person was looked for, as the caller may see it. Null: no such person. */
  of(user: SessionUser, personId: string): Promise<Trail | null>;
  /** How many searches each of these people has on record, the file's included, and the day of the last. */
  counts(personIds: readonly string[]): Promise<Map<string, { searched: number; nothing: number; last: string }>>;
  /** Records a search that found nothing: at once, whoever's it is. Throws ProfileError. */
  report(user: SessionUser, personId: string, body: unknown, opts: { via: 'web' | 'mcp' }): Promise<SearchReport>;
  /** Takes one out: all of it for an administrator, a member's own reports of it for them. Throws ProfileError. */
  remove(user: SessionUser, id: string): Promise<{ removed: 'all' | 'mine' }>;
}

export function createSearchService(deps: { db: Db; kv: KV; tree: TreeService; research: ResearchService; walls: WallService; now: () => number; log?: (event: string, fields?: Record<string, unknown>) => void }): SearchService {
  const { db, tree } = deps;

  /** What is on record of some people, without what says what is hidden: the site's own rows (null: no table yet), and the file of an end of line. */
  async function shown(snap: Snapshot, personIds: readonly string[]): Promise<{ rows: SearchRow[] | null; wallOf: (id: string) => Wall | undefined }> {
    const ids = personIds.filter((id) => snap.index.pos.has(id));
    const rows = await searchesOf(db, ids);
    const about = ids.filter((id) => rows?.some((r) => r.person_id === id) || snap.wallById.get(id)?.searched?.length);
    const hidden = about.length ? await hiddenWords(db, snap, about) : () => [];
    const wallOf = (id: string): Wall | undefined => {
      const wall = snap.wallById.get(id), words = hidden(id);
      return wall && words.length ? { ...wall, searched: (wall.searched ?? []).filter((s) => !saysAny(words, textOfRow({ place: s.where ?? '', url: s.url ?? null, terms: s.how ?? '', note: null }))) } : wall;
    };
    return { rows: rows?.filter((r) => !saysAny(hidden(r.person_id), textOfRow(r))) ?? null, wallOf };
  }

  async function views(user: SessionUser, snap: Snapshot, rows: readonly SearchRow[]): Promise<(Search & { key: string })[]> {
    const last = (r: SearchRow): SearchRun | undefined => r.runs[r.runs.length - 1];
    const accounts = [...new Set(rows.flatMap((r) => last(r)?.by ?? []))];
    const who = new Map((accounts.length ? await selectIn<Row>(db, 'SELECT id, person_id, given_name, family_name FROM fh.account', 'id', accounts) : []).map((a) => [String(a.id), personOrTypedName(snap, a.person_id, `${String(a.given_name ?? '')} ${String(a.family_name ?? '')}`)]));
    return rows.map((r) => {
      const run = last(r), mine = r.runs.some((x) => x.by === user.sub);
      return {
        key: r.same_key, from: 'site' as const, id: r.id, where: r.place, ...(r.url ? { url: r.url } : {}), terms: r.terms, result: r.result, date: r.searched_on, times: r.times,
        ...(r.coverage ? { coverage: r.coverage } : {}), ...(r.questions?.length ? { questions: r.questions } : {}), ...(r.note ? { note: r.note } : {}),
        by: run?.by === user.sub ? 'you' : who.get(run?.by ?? '') || GONE_MEMBER, ...(run?.via === 'mcp' ? { assistant: true as const } : {}),
        ...(mine ? { mine: true as const } : {}), ...(mine || user.isAdmin ? { removable: true as const } : {}),
      };
    });
  }

  function read(body: unknown, nowMs: number): Pick<SearchRow, 'place' | 'url' | 'terms' | 'result' | 'coverage' | 'questions' | 'note' | 'searched_on'> {
    const input = isPlainObject(body) ? body : refuse(400, 'invalid_search', 'Say where you looked, for what, and that nothing was there: {where, terms, result}.');
    const bad = (m: string): never => refuse(400, 'invalid_search', m);
    const given = (k: string): boolean => input[k] !== undefined && input[k] !== null && input[k] !== '';
    if (input.result === 'found' || input.result === 'partial') return refuse(400, 'found_something', FOUND_WORDS);
    if (!(NOTHING_FOUND as readonly unknown[]).includes(input.result)) return bad(`result: "nothing", or "nothing new" when all it showed is on record already. A search that could not be made (blocked, a sign-in) is not one: leave it out. ${FOUND_WORDS}`);
    const place = asText(input.where, { min: 2, max: WHERE_MAX, noAngles: true }) ?? bad(`where: the archive, site, index or record set, in 2 to ${WHERE_MAX} characters.`);
    const terms = asText(input.terms, { min: 2, max: TERMS_MAX, noAngles: true }) ?? bad(`terms: the names and spellings, years and places you tried, in 2 to ${TERMS_MAX} characters.`);
    if (!wordsOf(place).length || !wordsOf(terms).length) return bad('where and terms need words.');
    const url = given('url') ? (asHttpUrl(input.url, MAX_ADDRESS) ?? bad(`url: an http(s) address of at most ${MAX_ADDRESS} characters.`)) : null;
    if (given('coverage') && !(COVERAGE as readonly unknown[]).includes(input.coverage)) return bad(`coverage is one of: ${COVERAGE.join(', ')}.`);
    const asked = given('questions') ? input.questions : [];
    if (!Array.isArray(asked) || asked.length > QUESTIONS.length || asked.some((x) => !(QUESTIONS as readonly unknown[]).includes(x))) return bad(`questions: a list from ${QUESTIONS.join(', ')}.`);
    const note = given('note') ? (asText(input.note, { max: NOTE_MAX, noAngles: true }) || bad(`note: what the search could not cover, in at most ${NOTE_MAX} characters.`)) : null;
    const today = new Date(nowMs).toISOString().slice(0, 10);
    let on = today;
    if (given('date')) {
      const d = input.date;
      if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d) return bad('date: the day of the search as yyyy-mm-dd. Leave it out for today.');
      // (it is tomorrow already where some of the family live)
      if (Date.parse(d) > nowMs + 86_400_000 || d < '1900-01-01') return bad('date: the day the search was made, which is not in the future.');
      on = d;
    }
    return { place, url, terms, result: input.result as string, coverage: given('coverage') ? (input.coverage as string) : null, questions: asked.length ? [...new Set(asked as string[])] : null, note, searched_on: on };
  }

  return {
    async of(user, personId) {
      const snap = await tree.get();
      if (!isId(personId) || !snap.index.pos.has(personId)) return null;
      const { rows, wallOf } = await shown(snap, [personId]);
      const wall = wallOf(personId);
      const reports = wall ? ((await deps.walls.get(user, personId))?.reports ?? []) : [];
      return { ready: rows !== null, searches: trailOf(await views(user, snap, rows ?? []), wall, reports) };
    },

    async counts(personIds) {
      const snap = await tree.get();
      const { rows, wallOf } = await shown(snap, personIds);
      const out = new Map<string, { searched: number; nothing: number; last: string }>();
      for (const id of new Set(personIds)) {
        if (!snap.index.pos.has(id)) continue;
        const site = (rows ?? []).filter((r) => r.person_id === id).map((r) => ({ key: r.same_key, from: 'site' as const, where: r.place, terms: r.terms, result: r.result, date: r.searched_on, times: r.times }));
        const all = trailOf(site, wallOf(id));
        if (all.length) out.set(id, { ...searchTally(all), last: all[0]?.date ?? '' });
      }
      return out;
    },

    async report(user, personId, body, opts) {
      if (!isId(personId)) return refuse(404, 'unknown_person', 'That person is not in the record.');
      if (!user.personId || user.settled === false) return refuse(403, 'identity_required', 'Settle who you are in the tree first.');
      const snap = await tree.get();
      if (!snap.index.pos.has(personId)) return refuse(404, 'unknown_person', 'That person is not in the record.');
      if (user.personId !== personId) {
        if (!isConfirmed(user)) return refuse(403, 'link_unconfirmed', OWN_PAGE_ONLY);
        // (as every finding of an assistant's: core/profile-changes.ts `refuseOutOfScope`)
        if (opts.via === 'mcp' && !(await deps.research.scope(personId, { fresh: true }))?.open) return refuse(403, 'branch_closed', BRANCH_CLOSED_MESSAGE);
      }
      const nowMs = deps.now(), at = new Date(nowMs).toISOString();
      const said = read(body, nowMs);
      if ((await searchesOf(db, [personId])) === null) return refuse(503, 'being_updated', BEING_UPDATED);
      if (!(await allowToday(deps.kv, user.sub, 'record-search', SEARCHES_PER_DAY, nowMs))) return refuse(429, 'too_many_searches', `At most ${SEARCHES_PER_DAY} searches can be reported in one day. Carry on tomorrow (the count starts again at 00:00 UTC).`);
      const run: SearchRun = { on: said.searched_on, at, by: user.sub, via: opts.via };
      const key = searchKey(said.place, said.terms);

      const write = () => db.tx(async (q): Promise<{ id: string; before: SearchReport['before'] }> => {
        const plan = new Plan();
        const had = (await q.query<SearchRow>(`SELECT ${SEARCH_COLUMNS} FROM fh.record_search WHERE person_id = $1 AND same_key = $2`, [personId, key]))[0];
        const now: SearchRow = { id: had?.id ?? `rs-${nowMs.toString(36)}${randomBytes(5).toString('hex')}`, person_id: personId, same_key: key, ...said, times: 1, runs: [run] };
        // (`joinedSearch` takes the words of the later day: of two reports of one day, those of this one)
        const next = had ? { ...now, ...joinedSearch(now, { ...had, times: Number(had.times) }) } : now;
        if (had) stillSo(await q.execute('UPDATE fh.record_search SET searched_on = $2, times = $3, runs = $4, questions = $5, coverage = $6, url = $7, note = $8, result = $9, updated_at = $10 WHERE id = $1 AND times = $11', [next.id, next.searched_on, next.times, next.runs, next.questions, next.coverage, next.url, next.note, next.result, at, Number(had.times)]));
        else await q.execute('INSERT INTO fh.record_search (id, person_id, same_key, place, url, terms, result, coverage, questions, note, searched_on, times, runs, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)', [next.id, personId, key, next.place, next.url, next.terms, next.result, next.coverage, next.questions, next.note, next.searched_on, next.times, next.runs, at]);
        plan.log({ table: 'record_search', rowId: next.id, action: had ? 'update' : 'create', before: null, after: { person_id: personId, where: next.place, terms: next.terms, result: next.result, date: run.on, times: next.times, ...(next.url ? { url: next.url } : {}) } });
        await plan.applyIn(q, { actor: actorOf(user), nowMs, bumpTree: false });
        return { id: next.id, before: had ? { times: Number(had.times), last: had.searched_on } : null };
      });
      // two reports of a new search at the same moment: the second finds the first's row
      const done = await write().catch((e: unknown) => { if (isDuplicate(e)) return write(); throw e; });

      const row = ((await searchesOf(db, [personId])) ?? []).filter((r) => r.id === done.id);
      const [search] = trailOf(await views(user, snap, row), undefined);
      // the file may have had it before the site did
      const file = (snap.wallById.get(personId)?.searched ?? []).filter((s) => searchKey(s.where ?? '', s.how ?? '') === key);
      const before = done.before || file.length ? { times: (done.before?.times ?? 0) + file.length, last: [done.before?.last ?? '', ...file.map((s) => s.date ?? '')].sort().at(-1) as string } : null;
      deps.log?.('search_reported', { via: opts.via, again: before !== null });
      return { search: { ...(search as Search), ...(file.length ? { times: (search as Search).times + file.length, inFile: true as const } : {}) }, before };
    },

    async remove(user, id) {
      const gone = (): never => refuse(404, 'not_found', 'That search is not on record any more.');
      if (!isId(id)) return gone();
      const snap = await tree.get(), nowMs = deps.now(), at = new Date(nowMs).toISOString();
      const removed = await db.tx(async (q): Promise<'all' | 'mine'> => {
        if (!(await holdsSearches(q))) return gone();
        const row = (await q.query<SearchRow>(`SELECT ${SEARCH_COLUMNS} FROM fh.record_search WHERE id = $1`, [id]))[0];
        if (!row || !snap.index.pos.has(row.person_id)) return gone();
        const mine = row.runs.filter((r) => r.by === user.sub), rest = row.runs.filter((r) => r.by !== user.sub);
        if (!user.isAdmin && !mine.length) return refuse(403, 'forbidden', 'Only who reported a search, or an administrator, can take it out.');
        const plan = new Plan();
        const all = user.isAdmin || !rest.length;
        if (all) {
          await q.execute('DELETE FROM fh.record_search WHERE id = $1', [id]);
          await scrubLog(q, 'record_search', [id], at);
        } else {
          const on = rest.map((r) => r.on).sort().at(-1) as string;
          stillSo(await q.execute('UPDATE fh.record_search SET runs = $2, times = $3, searched_on = $4, updated_at = $5 WHERE id = $1 AND times = $6', [id, rest, Math.max(rest.length, Number(row.times) - mine.length), on, at, Number(row.times)]));
        }
        plan.log({ table: 'record_search', rowId: id, action: all ? 'delete' : 'update', before: null, after: null, detail: { person: row.person_id } });
        await plan.applyIn(q, { actor: actorOf(user), nowMs, bumpTree: false });
        return all ? 'all' : 'mine';
      });
      deps.log?.('search_removed', { how: removed });
      return { removed };
    },
  };
}
