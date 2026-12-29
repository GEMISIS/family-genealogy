/**
 * scripts/say-washington.ts without its command line: what it reads and writes in the database. Tested on a database
 * in this process (say-washington-db.test.ts).
 *
 * Two parts, in this order. First the texts: every column that holds a place or words of the site's gets the wording rule
 * (say-washington.ts). Then the shared places: a row's id comes from its name (db/records.ts `placeIdOf`), so a place
 * whose name changes becomes the row its new name has, and everything that points at the old one is moved to it.
 *
 * Each transaction leaves the record whole, reads again what it is about to change, and tells the running site that its
 * copy in memory is out of date. So the work can stop anywhere: what is done is not done again, and the next run does the rest.
 */
import { PLACE_USES } from '../../services/api/src/core/waiting';
import { fold } from '../../services/api/src/core/tree';
import { EXPORT_TABLES } from '../../services/api/src/db/export';
import { canonical, normalisePlace, placeIdOf, tidyPlaceName } from '../../services/api/src/db/records';
import { TX_MAX_BYTES, bumpTreeVersion } from '../../services/api/src/db/sync';
import type { Db, Queryable, Row } from '../../services/api/src/db/types';
import { TX_MAX_ROWS } from '../../services/api/src/db/types';
import type { Tally } from './say-washington.ts';
import { addTally, noTally, sayInJson, sayPlace, sayWashington } from './say-washington.ts';

// ---------------------------------------------------------------------------------------------
// which columns
// ---------------------------------------------------------------------------------------------

export interface TableTexts {
  /** Columns that hold a place as written, with the column of the shared place beside it, if there is one. */
  places?: Record<string, string | null>;
  /** Columns of words. */
  words?: readonly string[];
  /** Columns of JSON whose texts are words. */
  json?: readonly string[];
  /** Only these rows. */
  only?: { column: string; values: readonly string[] };
}

/** The pages of fh.document the research writes, and an administrator's edit of a task. The rest is what members wrote to each other, and notices. */
const DOCUMENTS = ['meta', 'service', 'visit', 'action-list', 'action', 'action-edit', 'wall-list', 'wall'] as const;

export const TEXTS: Record<string, TableTexts> = {
  branch: { words: ['label', 'summary'], json: ['open_questions', 'rejected_claims'] },
  person: {
    places: { birth_place: 'birth_place_id', birth_place_then: null, death_place: 'death_place_id', burial_place: 'burial_place_id', lived: null },
    words: ['burial_plot', 'evidence', 'summary', 'research_note', 'change_note', 'narrative', 'narrative_research', 'about'],
    json: ['biography', 'site_fields'],
  },
  parent_link: { words: ['evidence'] },
  partnership: { places: { start_place: null, end_place: null }, words: ['end_reason', 'evidence', 'text_a', 'text_b'] },
  event: { places: { place_text: 'place_id' }, words: ['title', 'text', 'outcome'], json: ['detail'] },
  occupation: { places: { place_text: 'place_id' }, words: ['title', 'sector', 'note'] },
  source: { words: ['title', 'says', 'held_by', 'reference'] },
  citation: { words: ['note'] },
  media: { places: { place_text: 'place_id' }, words: ['caption', 'credit', 'rights'] },
  story: { words: ['kicker', 'title', 'dek', 'body_md', 'body_md_research'], json: ['body'] },
  organization: { words: ['name', 'note'] },
  repository: { words: ['name'] },
  conflict: { words: ['name', 'summary'] },
  conflict_side: { words: ['name'] },
  battle: { places: { place_text: 'place_id' }, words: ['name', 'summary'] },
  service_record: { words: ['era_label', 'detail', 'side', 'branch', 'unit', 'rank', 'fate', 'ties', 'ended_text', 'relation_text'], json: ['engagements', 'files', 'extra'] },
  service_battle: { words: ['note'] },
  historical_event: { words: ['title', 'summary'] },
  enslaved_record: { places: { place_text: 'place_id' }, words: ['description', 'record_text', 'valuation_text', 'disposition_text', 'note'] },
  alternate_fact: { words: ['value_text', 'preferred_text', 'note'] },
  association: { words: ['note'] },
  place_to_visit: { places: { town: null, region: null }, words: ['title', 'institution', 'what', 'catalogue', 'visit_note'] },
  journey: { places: { from_text: 'from_place_id', to_text: 'to_place_id' }, words: ['title', 'vessel', 'route', 'summary', 'evidence'] },
  journey_person: { words: ['note'] },
  journey_stop: { places: { place_text: 'place_id' }, words: ['note'] },
  document: { json: ['body'], only: { column: 'kind', values: DOCUMENTS } },
};

/** Tables that are left alone as a whole, each with its reason. */
export const LEFT_TABLES: Record<string, string> = {
  change_log: 'history: what was changed, as it was written then',
  suggestion: 'history: what was sent and decided, as it was written then',
  change_set: 'history: what was sent together',
  contribution: 'history: what a member sent and how it was decided',
  identity_request: 'history: what somebody told an administrator of themselves',
  attachment: 'files that were sent, by the names they came with',
  account: 'accounts',
  invite: 'invitations',
  group_invite: 'invitations',
  invite_use: 'invitations',
  share_link: 'links, with no text of the record',
  hidden_field: 'no text of the record',
  source_file: 'files, by the names they have',
  source_fetch: 'addresses that were asked',
  record_search: 'history: where somebody looked and for what, as they wrote it then',
  schema_migration: 'the migrations',
  tree_version: 'a counter',
  media_journey: 'links alone',
  journey_place_to_visit: 'links alone',
  story_person: 'links alone',
  story_journey: 'links alone',
  place_to_visit_person: 'links alone',
  service_record_source: 'links alone',
  person_name: 'names of people',
};

/** Columns of the other tables that are left alone, each with its reason. (Ids, keys, hashes, dates and the words of a list are `isPlumbing`.) */
export const LEFT_COLUMNS: Record<string, string> = {
  'source.quote': 'copied from the source, word for word',
  'media.transcription': 'copied from the picture, word for word',
  'media_person.label': 'copied from the picture, word for word',
  'enslaved_record.name_as_written': 'copied from the record, word for word',
  'enslaved_record.received_by_name': 'the name of a person',
  'enslaved_record.search_text': 'made again from the name and the description when the description changes',
  'person.display_name': 'the name of a person', 'person.given_names': 'the name of a person', 'person.surname': 'the name of a person', 'person.birth_surname': 'the name of a person',
  'person.also_known_as': 'the name of a person', 'person.nickname': 'the name of a person', 'person.middle_names': 'the name of a person', 'person.birth_middle_names': 'the name of a person',
  'person.name_prefix': 'the name of a person', 'person.name_suffix': 'the name of a person',
  'person.relation_label': 'how somebody is related', 'person.side': 'a mark',
  'association.other_name_text': 'the name of a person',
  'service_record.name': 'the name of a person', 'service_record.via_name': 'the name of a person',
  'service_record.war_key': 'the war by the key of the research’s list',
  'service_record.also_eras': 'the war by the key of the research’s list',
  'service_record.side_group': 'a mark',
  'conflict.kind': 'a mark',
  'story.hero': 'a picture by its id', 'story.side': 'a mark', 'story.general_sources': 'source numbers', 'story.moved_to': 'an address of the site',
  'source.origin': 'where the research noted it, by its key', 'source.checked': 'a mark', 'source.read_as': 'a mark', 'source.access': 'a mark',
  'branch.side': 'a mark',
  'media.year': 'a date', 'media.avatar_crop': 'numbers', 'media.identity_confidence': 'a mark', 'media.review': 'a mark',
  'event.review': 'a mark',
  'place_to_visit.region_group': 'a code', 'place_to_visit.country': 'a country', 'place_to_visit.relevance': 'a mark',
  'journey.means': 'a mark',
  'journey_person.role': 'a mark',
  'parent_link.step_timing': 'a mark',
  'service_battle.presence': 'a mark', 'service_battle.outcome': 'a mark',
  'service_record.ended_as': 'a mark',
  'enslaved_record.sex': 'a mark', 'enslaved_record.disposition': 'a mark',
  'person.sex': 'a mark', 'person.birth_country': 'a code', 'person.birth_region': 'a code', 'person.birth_place_quality': 'a mark',
  'historical_event.country': 'a code', 'historical_event.region': 'a code',
};

/** Columns that never hold words, by their names: ids and links, dates and years as written, who wrote a row and when, marks. */
export const isPlumbing = (column: string): boolean =>
  /^(id|slug|kind|url|grade|origin|visibility|status|target|field|subject_table)$/.test(column) || /(^|_)(id|ids|key|hash|slug|url|qualifier|date|date_text|by)$/.test(column) || /^(years_text|from_text|to_text|age_text|read_on|page_url)$/.test(column);

const keyOf = new Map(EXPORT_TABLES.map((t) => [t.table, t.key]));

// ---------------------------------------------------------------------------------------------
// one row
// ---------------------------------------------------------------------------------------------

/** What of `fh.person.site_fields` is a place: the marks' `was` is compared with what the research says of the same field. */
const PLACE_MARKS = new Set(['born.p', 'died.p', 'buried.p', 'lived']);
const PERSON_NAME_MARKS = /^(name|aka|part\.|birthSurname|surname|given|middle|nickname)/;
function sayMarks(marks: unknown, tally: Tally): unknown {
  if (marks === null || typeof marks !== 'object' || Array.isArray(marks)) return marks;
  return Object.fromEntries(Object.entries(marks as Record<string, unknown>).map(([k, mark]) => {
    if (PERSON_NAME_MARKS.test(k) || mark === null || typeof mark !== 'object' || !('was' in mark)) return [k, mark];
    const was = (mark as { was: unknown }).was;
    if (!PLACE_MARKS.has(k) || typeof was !== 'string') return [k, { ...mark, was: sayInJson(was, tally) }];
    const said = sayPlace(was);
    addTally(tally, said);
    return [k, { ...mark, was: said.text }];
  }));
}

/** The columns of a row that change, with their new values. `capitals`: the shared places that are the capital, written bare. */
function newValues(table: string, row: Row, capitals: ReadonlySet<string>, count?: (column: string, tally: Tally) => void): Row {
  const texts = TEXTS[table]!, out: Row = {};
  const put = (column: string, was: unknown, now: unknown, tally: Tally): void => {
    if (canonical(was) !== canonical(now)) out[column] = now;
    count?.(column, tally);
  };
  for (const [column, idColumn] of Object.entries(texts.places ?? {})) {
    const was = row[column];
    if (typeof was !== 'string') continue;
    const capital = idColumn !== null && capitals.has(String(row[idColumn]));
    const said = sayPlace(was, capital ? 'US' : null, capital ? 'DC' : null);
    put(column, was, said.text, said);
  }
  for (const column of texts.words ?? []) {
    const was = row[column];
    if (typeof was !== 'string') continue;
    const said = sayWashington(was);
    put(column, was, said.text, said);
  }
  for (const column of texts.json ?? []) {
    const was = row[column];
    if (was === null || was === undefined) continue;
    const tally = noTally();
    put(column, was, column === 'site_fields' ? sayMarks(was, tally) : sayInJson(was, tally), tally);
  }
  // what a search of these records reads is made of the name and the description (db/facts.ts `readFact`)
  if (table === 'enslaved_record' && 'description' in out) out.search_text = fold(`${String(row.name_as_written ?? '')} ${String(out.description ?? '')}`).trim();
  return out;
}

const columnsOf = (table: string): string[] => {
  const t = TEXTS[table]!, ids = Object.values(t.places ?? {}).filter((x): x is string => x !== null);
  return [...new Set([...keyOf.get(table)!, ...Object.keys(t.places ?? {}), ...ids, ...(t.words ?? []), ...(t.json ?? []), ...(table === 'enslaved_record' ? ['name_as_written'] : [])])];
};

/** The rows of a table that may have something to change: the database looks for the two words, the rule decides. */
async function candidates(q: Queryable, table: string, capitals: ReadonlySet<string>): Promise<Row[]> {
  const t = TEXTS[table]!, params: unknown[] = ['%washington%state%'];
  const mark = (v: unknown): string => `$${params.push(v)}`;
  const tests = [...Object.keys(t.places ?? {}), ...(t.words ?? [])].map((c) => `lower(${c}) LIKE $1`).concat((t.json ?? []).map((c) => `lower(CAST(${c} AS text)) LIKE $1`));
  for (const id of Object.values(t.places ?? {})) if (id !== null && capitals.size) tests.push(`${id} IN (${[...capitals].map(mark).join(', ')})`);
  const only = t.only ? ` AND ${t.only.column} IN (${t.only.values.map(mark).join(', ')})` : '';
  return q.query<Row>(`SELECT ${columnsOf(table).join(', ')} FROM fh.${table} WHERE (${tests.join(' OR ')})${only}`, params);
}

const whereKey = (key: readonly string[], params: unknown[], row: Row): string => key.map((k) => `${k} = $${params.push(row[k])}`).join(' AND ');

// ---------------------------------------------------------------------------------------------
// the shared places
// ---------------------------------------------------------------------------------------------

const PLACE_COLUMNS = ['id', 'name', 'normalised_name', 'kind', 'country', 'region', 'latitude', 'longitude', 'names_then', 'parent_place_id', 'created_at', 'updated_by'];

/** The name a place row should have: the rule for places, then as every place name is kept. */
const nameOf = (r: Row): string => tidyPlaceName(sayPlace(String(r.name), r.country as string | null, r.region as string | null).text);
const misnamed = (r: Row): boolean => sayPlace(String(r.name), r.country as string | null, r.region as string | null).text !== r.name || (/\bwashington state\b/.test(String(r.normalised_name)) && normalisePlace(nameOf(r)) !== r.normalised_name);
/** Two rows that say they are in different countries or regions are not one place, whatever their names. */
const apart = (a: Row, b: Row): boolean => (a.country !== null && b.country !== null && a.country !== b.country) || (a.country !== null && a.country === b.country && a.region !== null && b.region !== null && a.region !== b.region);

interface Move {
  id: string;
  name: string;
  /** The rows that become this one. */
  from: string[];
}
interface PlacePlan {
  moves: Move[];
  /** Rows whose name alone changes. */
  renames: string[];
  /** Rows left as they are: a place in another region has the name already. */
  held: number;
  /** Moves onto a row that is there already. */
  merged: number;
  /** Of those, how many have coordinates, or a kind, that say something else than the row that stays. */
  disagree: number;
}

async function planPlaces(q: Queryable): Promise<PlacePlan> {
  const rows = await q.query<Row>(`SELECT ${PLACE_COLUMNS.join(', ')} FROM fh.place WHERE lower(name) LIKE '%washington%' OR normalised_name LIKE '%washington%'`);
  const plan: PlacePlan = { moves: [], renames: [], held: 0, merged: 0, disagree: 0 };
  // the capital written bare goes first: it has the name, and the id, that the state is to have
  const wrong = rows.filter(misnamed).sort((a, b) => Number(b.region === 'DC') - Number(a.region === 'DC') || (String(a.id) < String(b.id) ? -1 : 1));
  // the rows as they are once the moves planned so far are made
  const left = new Set(rows), becoming = new Map<string, { move: Move; rows: Row[] }>();
  for (const r of wrong) {
    const name = nameOf(r), id = placeIdOf(name), norm = normalisePlace(name);
    if (id === null) continue;
    if (id === r.id) {
      plan.renames.push(id);
      continue;
    }
    const made = becoming.get(id), there = made?.rows ?? [...left].filter((x) => x !== r && (x.id === id || x.normalised_name === norm));
    if (there.some((x) => apart(x, r))) {
      plan.held++;
      continue;
    }
    if (there.length) {
      plan.merged++;
      if (there.some((x) => (x.latitude !== null && r.latitude !== null && (x.latitude !== r.latitude || x.longitude !== r.longitude)) || (x.kind !== null && r.kind !== null && x.kind !== r.kind))) plan.disagree++;
    }
    const to = made ?? { move: { id, name, from: [] }, rows: there };
    if (!made) {
      becoming.set(id, to);
      plan.moves.push(to.move);
    }
    // (a row that has the name under an id of another making becomes this one too)
    for (const x of [r, ...there]) if (x.id !== id && left.delete(x)) to.move.from.push(String(x.id));
    to.rows = [...to.rows, r];
  }
  return plan;
}

/** Every column that names a place: those the API knows, and any the database has besides, by its name. */
async function placeColumns(q: Queryable): Promise<{ table: string; column: string }[]> {
  const found = await q.query<{ t: string; c: string }>("SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = 'fh' AND (column_name = 'place_id' OR column_name LIKE '%\\_place\\_id') ORDER BY table_name, column_name");
  const all = new Set([...PLACE_USES.map(([t, c]) => `${t}.${c}`), ...found.map((r) => `${r.t}.${r.c}`)]);
  return [...all].sort().map((x) => ({ table: x.split('.')[0]!, column: x.split('.')[1]! }));
}

/** What the rows that become one know together: the row that is there first, then the others in turn; a country goes with its region, a latitude with its longitude. */
function together(rows: readonly Row[], gone: ReadonlySet<unknown>, id: string): Row {
  const first = (has: (r: Row) => boolean): Row | undefined => rows.find(has);
  const at = first((r) => r.latitude !== null && r.longitude !== null), where = first((r) => r.country !== null && r.region !== null) ?? first((r) => r.country !== null);
  const parent = first((r) => r.parent_place_id !== null && r.parent_place_id !== id && !gone.has(r.parent_place_id));
  return {
    kind: first((r) => r.kind !== null)?.kind ?? null, country: where?.country ?? null, region: where?.region ?? null, latitude: at?.latitude ?? null, longitude: at?.longitude ?? null,
    names_then: first((r) => r.names_then !== null)?.names_then ?? null, parent_place_id: parent?.parent_place_id ?? null,
  };
}

/**
 * One place moved to the row its name has. In one transaction: the row is made (or completed), what points at the old
 * ones is moved, and they go. Where more points at them than one transaction may change, the first ones move the rest of
 * the pointers, and the old rows go with the last.
 */
async function movePlace(db: Db, move: Move, columns: readonly { table: string; column: string }[], nowMs: number, budget: number): Promise<number> {
  let pointers = 0;
  for (;;) {
    const step = await db.tx(async (q) => {
      const at = new Date(nowMs).toISOString();
      const rows = await q.query<Row>(`SELECT ${PLACE_COLUMNS.join(', ')} FROM fh.place WHERE id IN ($1, ${move.from.map((_x, i) => `$${i + 2}`).join(', ')}) ORDER BY created_at, id`, [move.id, ...move.from]);
      const old = rows.filter((r) => r.id !== move.id), there = rows.find((r) => r.id === move.id);
      if (!old.length) return { done: true, moved: 0 };
      const gone = new Set(old.map((r) => r.id)), norm = normalisePlace(move.name);
      const facts = together(there ? [there, ...old] : old, gone, move.id);
      if (!there) {
        // (the name is one row's alone: a row that has it under another id gives it up first)
        for (const r of old) if (r.normalised_name === norm) await q.execute('UPDATE fh.place SET normalised_name = id WHERE id = $1', [r.id]);
        const row: Row = { id: move.id, name: move.name, normalised_name: norm, ...facts, created_at: old[0]!.created_at, updated_at: at, updated_by: old[0]!.updated_by };
        const names = Object.keys(row);
        await q.execute(`INSERT INTO fh.place (${names.join(', ')}) VALUES (${names.map((_n, i) => `$${i + 1}`).join(', ')})`, names.map((n) => row[n] ?? null));
      } else if (Object.entries(facts).some(([k, v]) => canonical(there[k] ?? null) !== canonical(v ?? null))) {
        const names = Object.keys(facts);
        await q.execute(`UPDATE fh.place SET ${names.map((n, i) => `${n} = $${i + 2}`).join(', ')}, updated_at = $${names.length + 2} WHERE id = $1`, [move.id, ...names.map((n) => facts[n] ?? null), at]);
      }
      let left = budget, moved = 0;
      for (const { table, column } of columns) {
        const key = keyOf.get(table);
        if (!key) throw new Error(`fh.${table} names a place, and its key is not known here.`);
        for (const from of gone) {
          if (left <= 0) return { done: false, moved };
          const pointing = await q.query<Row>(`SELECT ${key.join(', ')} FROM fh.${table} WHERE ${column} = $1 ORDER BY ${key.join(', ')} LIMIT ${left + 1}`, [from]);
          const more = pointing.length > left;
          for (const r of pointing.slice(0, left)) {
            const params: unknown[] = [move.id];
            if (table === 'story_place') {
              // the place is part of the row's key: a story that names both spellings names it once
              const both = await q.query('SELECT 1 FROM fh.story_place WHERE story_slug = $1 AND target = $2', [r.story_slug, move.id]);
              if (both.length) await q.execute('DELETE FROM fh.story_place WHERE story_slug = $1 AND target = $2', [r.story_slug, r.target]);
              else await q.execute(`UPDATE fh.story_place SET place_id = $1, target = $1, updated_at = $2 WHERE ${whereKey(key, (params.push(at), params), r)}`, params);
            } else await q.execute(`UPDATE fh.${table} SET ${column} = $1, updated_at = $2 WHERE ${whereKey(key, (params.push(at), params), r)}`, params);
          }
          moved += Math.min(pointing.length, left);
          left -= pointing.length;
          if (more) {
            await bumpTreeVersion(q, at);
            return { done: false, moved };
          }
        }
      }
      for (const from of gone) await q.execute('DELETE FROM fh.place WHERE id = $1', [from]);
      await bumpTreeVersion(q, at);
      return { done: true, moved };
    });
    pointers += step.moved;
    if (step.done) return pointers;
  }
}

// ---------------------------------------------------------------------------------------------
// the whole
// ---------------------------------------------------------------------------------------------

export interface ColumnReport extends Tally {
  column: string;
  /** Rows that change. */
  rows: number;
}
export interface SayReport {
  columns: ColumnReport[];
  /** Rows of the shared places that are renamed under the id they have, moved to another id, merged on the way, and left. */
  places: { renamed: number; moved: number; merged: number; disagree: number; held: number; pointers: number };
  /** Place texts and rows that said "Washington" for the capital, counted in the above too. */
  capitals: number;
  transactions: number;
  nothing: boolean;
}

export interface SayOptions {
  apply?: boolean;
  nowMs: number;
  /** Rows one transaction changes at most. */
  maxRows?: number;
  /** For the tests: called after each transaction. */
  after?: () => void;
}

export async function sayWashingtonInDb(db: Db, opts: SayOptions): Promise<SayReport> {
  const maxRows = Math.max(1, Math.min(opts.maxRows ?? 200, TX_MAX_ROWS)), at = new Date(opts.nowMs).toISOString();
  const capitals = new Set((await db.query<{ id: string }>("SELECT id FROM fh.place WHERE normalised_name = 'washington' AND country = 'US' AND region = 'DC'")).map((r) => String(r.id)));
  const report: SayReport = { columns: [], places: { renamed: 0, moved: 0, merged: 0, disagree: 0, held: 0, pointers: 0 }, capitals: capitals.size, transactions: 0, nothing: true };

  // --- the texts ---
  for (const table of Object.keys(TEXTS)) {
    const key = keyOf.get(table)!, columns = new Map<string, ColumnReport>();
    const rows = await candidates(db, table, capitals), changing: { row: Row; bytes: number }[] = [];
    for (const row of rows) {
      const set = newValues(table, row, capitals, (column, tally) => {
        let c = columns.get(column);
        if (!c) columns.set(column, (c = { column: `${table}.${column}`, rows: 0, ...noTally() }));
        addTally(c, tally);
      });
      for (const column of Object.keys(set)) if (columns.has(column)) columns.get(column)!.rows++;
      if (Object.keys(set).length) changing.push({ row, bytes: JSON.stringify(set).length });
    }
    report.columns.push(...[...columns.values()].filter((c) => c.rows || c.kept));
    if (changing.length) report.nothing = false;
    if (!opts.apply) continue;
    for (let i = 0; i < changing.length;) {
      const batch: Row[] = [];
      for (let bytes = 0; i < changing.length && batch.length < maxRows && (!batch.length || bytes + changing[i]!.bytes <= TX_MAX_BYTES); i++) {
        batch.push(changing[i]!.row);
        bytes += changing[i]!.bytes;
      }
      await db.tx(async (q) => {
        const params: unknown[] = [];
        // read again: somebody may have edited one of them since
        const fresh = await q.query<Row>(`SELECT ${columnsOf(table).join(', ')} FROM fh.${table} WHERE ${batch.map((r) => `(${whereKey(key, params, r)})`).join(' OR ')}`, params);
        for (const row of fresh) {
          const set = newValues(table, row, capitals), names = Object.keys(set);
          if (!names.length) continue;
          // (a JSON column whose value is one text: the drivers would send it bare)
          const values: unknown[] = names.map((n) => (typeof set[n] === 'string' && TEXTS[table]!.json?.includes(n) ? JSON.stringify(set[n]) : set[n]));
          values.push(at);
          await q.execute(`UPDATE fh.${table} SET ${names.map((n, k) => `${n} = $${k + 1}`).join(', ')}, updated_at = $${names.length + 1} WHERE ${whereKey(key, values, row)}`, values);
        }
        await bumpTreeVersion(q, at);
      });
      report.transactions++;
      opts.after?.();
    }
  }

  // --- the shared places ---
  const places = await planPlaces(db);
  Object.assign(report.places, { renamed: places.renames.length, moved: places.moves.reduce((n, m) => n + m.from.length, 0), merged: places.merged, disagree: places.disagree, held: places.held });
  if (places.moves.length || places.renames.length) report.nothing = false;
  const columns = await placeColumns(db);
  if (!opts.apply) {
    const from = places.moves.flatMap((m) => m.from);
    for (const { table, column } of from.length ? columns : []) report.places.pointers += Number((await db.query<{ n: number | string }>(`SELECT count(*) AS n FROM fh.${table} WHERE ${column} IN (${from.map((_x, i) => `$${i + 1}`).join(', ')})`, from))[0]!.n);
    return report;
  }
  for (const id of places.renames) {
    await db.tx(async (q) => {
      const [r] = await q.query<Row>(`SELECT ${PLACE_COLUMNS.join(', ')} FROM fh.place WHERE id = $1`, [id]);
      if (!r || !misnamed(r)) return;
      await q.execute('UPDATE fh.place SET name = $2, normalised_name = $3, updated_at = $4 WHERE id = $1', [id, nameOf(r), normalisePlace(nameOf(r)), at]);
      await bumpTreeVersion(q, at);
    });
    report.transactions++;
    opts.after?.();
  }
  for (const move of places.moves) {
    report.places.pointers += await movePlace(db, move, columns, opts.nowMs, maxRows);
    report.transactions++;
    opts.after?.();
  }
  return report;
}

/** The columns the script looks at, one line for each table. */
export function columnLines(): string[] {
  return Object.entries(TEXTS).map(([table, t]) => `${table}: ${[...Object.keys(t.places ?? {}), ...(t.words ?? []), ...(t.json ?? [])].join(', ')}${t.only ? ` (${t.only.column} ${t.only.values.join(', ')})` : ''}`);
}
