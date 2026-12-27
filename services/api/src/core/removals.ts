/**
 * What takes something out of the record, and what only a person on the site may let into it.
 *
 * The owner's rule: a removal always waits for an administrator, and a picture always needs one to look at
 * it. Through an assistant that holds even with the administrator's own rights lent to it: an assistant may
 * ask for either and may turn one down, but never keeps one (`needs_person`).
 *
 * Some changes are removals by what they are called (`isRemoval`). Whether an edit takes something away is not read
 * from its words, nor from what its sender says the page showed: the change is planned, and every row as it would be
 * written is compared with the row that is there (`takesAway`), so what an edit empties as a side effect counts too.
 *
 * The words of a life story are text: taking a line that shows a picture, a card or a source mark out of it
 * is an edit of the text, for the picture and the source stay in the record. Emptying it is a removal.
 */
import { PART_COLUMNS, derivedBirthOf, partIsSet, storedParts } from '../db/name-parts';
import type { Plan } from '../db/sync';
import { selectIn } from '../db/sync';
import type { Queryable, Row } from '../db/types';
import { marriagePlaceOf } from './life';
import { ALL_NAME_PARTS } from './name-parts';
import { LIFE_REMOVALS } from './profile-life';
import type { ProfileFields, ProfileOp } from './profile-changes';
import { isPlainObject } from './validate';

const REMOVALS: ReadonlySet<string> = new Set(['name-remove', 'life-remove', 'paragraph-remove', 'connection-remove', ...LIFE_REMOVALS]);
const PART_KEYS: ReadonlySet<string> = new Set(['born', 'died', 'buried']);

/**
 * How the site, its forms and its data files write that they have nothing: "Not known", "Not recorded", "No date",
 * "none-recorded", "unknown (perhaps Leeds)", "?", a dash. In any case, and with spaces, hyphens or underscores.
 */
const NOTHING = /^(?:[\s.,;:?!…_"'“”‘’–—-]*|[\s"'“‘([]*(?:(?:date|year|place|name|age|details?)[\s_-]+)?(?:(?:is|was)[\s_-]+)?(?:unknown|undated|unrecorded|n\/a|not[\s_-]+(?:known|recorded|given|stated)|none(?:[\s_-]+(?:known|recorded|given))?|no[\s_-]+(?:date|year|place|name)(?:[\s_-]+(?:known|recorded|given))?)[\s"'”’)\]]*(?:[([][^()[\]]{0,300}[)\]])?[\s.?!]*)$/i;
/** Whether a value says something: the one notion of it for everything here. A list or an object does when any part of it does. */
export function there(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v === 'string') return v.length > 400 || !NOTHING.test(v);
  return Array.isArray(v) ? v.some(there) : isPlainObject(v) ? Object.values(v).some(there) : true;
}

/** Whether a `fields` change empties something. `was` says what the page showed; a value it does not mention counts as there. */
function empties(fields: ProfileFields, was: Record<string, unknown>): boolean {
  return Object.entries(fields).some(([k, v]) => {
    // "no longer living" is a report about someone, not a value taken away; a status says how sure, and is compared (`takesAway`)
    if (k === 'living' || k === 'status') return false;
    if (!PART_KEYS.has(k)) return k === 'sex' ? v === 'U' && (!(k in was) || (there(was[k]) && was[k] !== 'U')) : !there(v) && (!(k in was) || there(was[k]));
    const before = isPlainObject(was[k]) ? was[k] : {};
    return ['d', 'p', 'u'].some((part) => isPlainObject(v) && part in v && !there(v[part]) && (!(k in was) || there(before[part])));
  });
}

function opRemoves(op: ProfileOp): boolean {
  if (REMOVALS.has(op.op)) return true;
  if (op.op === 'fields') return empties(op.fields, isPlainObject(op.was) ? op.was : {});
  // a journey sent back without one of its travellers takes them off it
  if (op.op === 'journey-edit' && Array.isArray(op.journey.people)) {
    const ids = new Set(op.journey.people.map((p) => (isPlainObject(p) ? p.id : null)));
    return !Array.isArray(op.was.people) || op.was.people.some((p) => isPlainObject(p) && !ids.has(p.id));
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// the rows as they would be, against the rows as they are
// ---------------------------------------------------------------------------------------------

/** How sure the record is, from least to most: going down takes something away. */
const GRADES = ['rejected', 'unknown', 'lead', 'probable', 'confirmed'];
const gradeOf = (v: unknown): number => {
  const at = GRADES.indexOf(String(v ?? 'unknown') === 'alternative' ? 'lead' : String(v ?? 'unknown'));
  return at < 0 ? 1 : at;
};

/** Columns that keep the books and say nothing of the family, or that are written again from the rest whenever a row is (`lived`: its homes are rows). */
const BOOKS: ReadonlySet<string> = new Set(['id', 'origin', 'import_hash', 'site_fields', 'review', 'contributed_by', 'contribution_id', 'suggestion_id', 'tagged_by', 'about_by', 'created_at', 'updated_at', 'updated_by', 'hidden_at', 'hidden_by', 'position', 'step_position', 'person_position', 'position_a', 'position_b', 'seq', 'years_text', 'lived']);
/** Columns read from others: with those there, nothing is lost. */
const READ_FROM: Record<string, readonly string[]> = {
  place_id: ['place_text'], birth_place_id: ['birth_place'], death_place_id: ['death_place'], burial_place_id: ['burial_place'], from_place_id: ['from_text'], to_place_id: ['to_text'],
  date_qualifier: ['date_text'], year_to: ['date_text'], birth_qualifier: ['birth_date'], birth_year_to: ['birth_date'], death_qualifier: ['death_date'], death_year_to: ['death_date'],
  start_qualifier: ['start_date'], start_year_to: ['start_date'], end_qualifier: ['end_date'], from_qualifier: ['from_text', 'from_date_text'], from_year_to: ['from_text'], to_qualifier: ['to_text'], to_year_to: ['to_text'],
  depart_qualifier: ['depart_date_text'], depart_year_to: ['depart_date_text'], arrive_qualifier: ['arrive_date_text'], arrive_year_to: ['arrive_date_text'],
  // the old form of the life story, made from it
  summary: ['narrative'], biography: ['narrative'],
};
/** Columns that say more about the value of another, and go with it when that is replaced. */
const GOES_WITH: Record<string, string> = { birth_country: 'birth_place', birth_region: 'birth_place', birth_place_then: 'birth_place', birth_place_quality: 'birth_place', step_timing: 'kind', via_parent_id: 'kind', side_group: 'side', war_key: 'conflict_id' };

/** What `after` lacks of a stored value: the whole of it, or a part of an object or of a list. */
function lacks(before: unknown, after: unknown): boolean {
  if (!there(before)) return false;
  if (!there(after)) return true;
  if (Array.isArray(before)) return Array.isArray(after) && before.filter(there).length > after.filter(there).length;
  return isPlainObject(before) && isPlainObject(after) && Object.keys(before).some((k) => lacks(before[k], after[k]));
}

/**
 * A row as a page reads it, where that is not column by column: the parts of a name that nobody set are read from the
 * name (`birthMiddle` only counts as said where it was set), and the place of a marriage may stand only in its words.
 */
async function asRead(q: Queryable, table: string, row: Row): Promise<Row> {
  if (table === 'fh.partnership') return { ...row, start_place: row.start_place ?? marriagePlaceOf(row.text_a ?? row.text_b) };
  if (table !== 'fh.person') return row;
  const parts = storedParts(row, await derivedBirthOf(q, String(row.id), row));
  return { ...row, ...Object.fromEntries(ALL_NAME_PARTS.map((p) => [PART_COLUMNS[p], p === 'birthMiddle' && !partIsSet(row, p) ? null : parts[p]])) };
}

/** The columns of a row that say less than they did. */
function lost(table: string, before: Row, after: Row): string[] {
  const now = (c: string): unknown => (c in after ? after[c] : table === 'fh.event' ? null : before[c]);
  return Object.keys(before).filter((c) => {
    // one that is hidden, or taken off a picture (listed below 0), is as good as gone
    if (c === 'hidden_at') return before[c] === null && c in after && after[c] !== null;
    if (c === 'position' && table === 'fh.media_person') return Number(before[c]) >= 0 && Number(now(c)) < 0;
    if (BOOKS.has(c) || typeof before[c] === 'boolean') return false;
    if (c === 'grade') return gradeOf(now(c)) < gradeOf(before[c]);
    if (c === 'sex') return before[c] !== 'U' && there(before[c]) && (now(c) === 'U' || !there(now(c)));
    if (!lacks(before[c], now(c))) return false;
    // a word of the name that is read as another part of it now (a surname at birth, once it is recorded) is still there
    const part = table === 'fh.person' ? ALL_NAME_PARTS.find((p) => PART_COLUMNS[p] === c) : undefined;
    if (part && !partIsSet(before, part) && String(now('display_name')).toLowerCase().includes(String(before[c]).toLowerCase())) return false;
    if (READ_FROM[c]?.some((x) => x in before && there(now(x)))) return false;
    if (c in GOES_WITH) return !there(now(GOES_WITH[c])) || now(GOES_WITH[c]) === before[GOES_WITH[c]];
    // a home whose years are given has its date in them
    if (table === 'fh.event' && c === 'date_text' && now('kind') === 'residence' && there(now('year'))) return ['year', 'end_year'].every((x) => String(now(x) ?? '') === String(before[x] ?? ''));
    return true;
  });
}

/** Rows known by their place in a list (`gus:t2`, the third stop): when the list changes, what a row said may stand in another. `same`: what makes one the same thing in other words. */
const LISTED: Record<string, { said: readonly string[]; same?: string }> = {
  'fh.event': { said: ['person_id', 'kind', 'date_text', 'year', 'end_year', 'place_text', 'text', 'title'] },
  'fh.journey_stop': { said: ['journey_id', 'place_text', 'date_text', 'note'], same: 'place_text' },
  'fh.citation': { said: ['source_id', 'person_id', 'partnership_id', 'child_id', 'parent_id', 'journey_id', 'occupation_id', 'field', 'note'], same: 'source_id' },
};
const say = (row: Row, cols: readonly string[]): string => JSON.stringify(cols.map((c) => (there(row[c]) ? String(row[c]).trim().toLowerCase() : null)));

/**
 * What carrying out a plan would take out of the record, as `table.column` (or `table` for a whole row): each stored
 * value that its row would no longer have, each row that would go, each grade that would go down. Empty: it only adds
 * and changes. A replaced value takes with it what was read from it and the sources cited for it alone; those of a
 * field are the business of whoever plans it (core/profile-changes.ts).
 */
export async function takesAway(q: Queryable, plan: Plan): Promise<string[]> {
  const { changes, inserts, deletes, unread } = plan.touched();
  // (what a statement does that does not say is not known: it counts)
  const out = new Set<string>(unread.length ? ['statement'] : []);
  const keyOf = (key: Row): string => JSON.stringify(Object.keys(key).sort().map((k) => String(key[k])));
  const tables = new Map<string, Map<string, { key: Row; set: Row | null }>>();
  const at = (table: string, key: Row) => {
    const rows = tables.get(table) ?? tables.set(table, new Map()).get(table)!;
    return rows.get(keyOf(key)) ?? rows.set(keyOf(key), { key, set: {} }).get(keyOf(key))!;
  };
  for (const c of changes) Object.assign(at(c.table, c.key).set ?? {}, c.set);
  for (const d of deletes) at(d.table, d.key).set = null;
  // an employer or a regiment called "unknown" is a row of its own, and says as little
  const pointing = [...changes.map((c) => c.set), ...inserts.map((i) => i.row)].filter((r) => there(r.organization_id));
  const called = new Map(inserts.flatMap((i) => (i.table === 'fh.organization' ? [[i.row.id, i.row.name]] : [])));
  for (const o of pointing.length ? await selectIn<Row>(q, 'SELECT id, name FROM fh.organization', 'id', pointing.map((r) => r.organization_id)) : []) called.set(o.id, o.name);
  const plainly = (row: Row): Row => (called.has(row.organization_id) && !there(called.get(row.organization_id)) ? { ...row, organization_id: null } : row);

  for (const [table, touched] of tables) {
    const keys = Object.keys([...touched.values()][0]!.key);
    const stored = new Map((await selectIn<Row>(q, `SELECT * FROM ${table}`, keys[0]!, [...touched.values()].map((t) => t.key[keys[0]!]))).map((r) => [keyOf(Object.fromEntries(keys.map((k) => [k, r[k]]))), r]));
    const old = [...touched].flatMap(([k, t]) => (stored.has(k) ? [{ k, row: stored.get(k)!, set: t.set }] : []));
    const compare = async (before: Row, after: Row): Promise<void> => lost(table, await asRead(q, table, before), await asRead(q, table, plainly(after))).forEach((c) => out.add(`${table}.${c}`));
    const list = LISTED[table];
    if (!list) {
      for (const o of old) if (o.set) await compare(o.row, { ...o.row, ...o.set }); else out.add(table);
      continue;
    }
    // first what is said word for word as before, then the same thing, then what stands in its place
    const free = new Set([...old.flatMap((o) => (o.set ? [{ k: o.k, row: { ...o.row, ...o.set } }] : [])), ...inserts.filter((i) => i.table === table).map((i) => ({ k: '', row: i.row }))]);
    let left = old;
    const pairs: [Row, Row][] = [];
    const pair = (match: (o: (typeof old)[number], n: { k: string; row: Row }) => boolean): void => {
      left = left.filter((o) => {
        const now = [...free].find((n) => match(o, n));
        if (!now) return true;
        free.delete(now);
        pairs.push([o.row, now.row]);
        return false;
      });
    };
    pair((o, n) => say(o.row, list.said) === say(n.row, list.said));
    if (list.same) pair((o, n) => say(o.row, [list.same!]) === say(n.row, [list.same!]) && (table !== 'fh.citation' || say(o.row, list.said.slice(0, -1)) === say(n.row, list.said.slice(0, -1))));
    if (table !== 'fh.citation') pair((o, n) => o.k === n.k);
    // a home of the research's that is changed goes from its list, and is a line of its own from then on
    if (table === 'fh.event') pair((o, n) => n.k === '' && o.row.person_id === n.row.person_id);
    for (const [before, after] of pairs) await compare(before, after);
    // (the sources of a field go with its value)
    if (left.some((o) => table !== 'fh.citation' || o.row.field === null)) out.add(table);
  }
  return [...out];
}

// ---------------------------------------------------------------------------------------------
// what is asked of a change, or of a suggestion
// ---------------------------------------------------------------------------------------------

/** A suggestion as far as this module reads it (a row of fh.suggestion, or a `Suggestion`). */
export interface RowLike {
  kind: string;
  proposed?: unknown;
}

function read(row: RowLike): { op: ProfileOp | null; tag: string | null } {
  const proposed = isPlainObject(row.proposed) ? row.proposed : {};
  const change = isPlainObject(proposed.change) ? proposed.change : {};
  return { op: row.kind === 'profile' && isPlainObject(change.op) ? (change.op as unknown as ProfileOp) : null, tag: row.kind === 'tag' && isPlainObject(proposed.tag) ? String(proposed.tag.op) : null };
}

/** Whether a change (an op, or a stored suggestion of any kind) is a removal by what it says: how it is shown to whoever decides it. */
export function isRemoval(x: ProfileOp | RowLike): boolean {
  if ('op' in x) return opRemoves(x);
  const { op, tag } = read(x);
  return op ? opRemoves(op) : tag === 'remove' || tag === 'replace';
}

/** Whether a change brings a picture onto the site. */
export function isPicture(x: ProfileOp | RowLike): boolean {
  if ('op' in x) return x.op === 'picture-add';
  // a story, or a change of a life story, that brings new pictures with it (core/story-pictures.ts)
  const proposed = isPlainObject(x.proposed) ? x.proposed : {};
  const pictures = x.kind === 'story' ? proposed.pictures : isPlainObject(proposed.change) ? proposed.change.pictures : undefined;
  return x.kind === 'photo' || read(x).op?.op === 'picture-add' || (Array.isArray(pictures) && pictures.length > 0);
}

/** A proposed record or journey that names one already on record replaces it whole, and may leave out what it holds. */
function replaces(row: RowLike): boolean {
  const proposed = isPlainObject(row.proposed) ? row.proposed : {};
  const sent = row.kind === 'fact' ? proposed.fact : row.kind === 'journey' ? proposed.journey : null;
  return isPlainObject(sent) && there(sent.id);
}

/**
 * Whether only a person on the site may keep a suggestion, by what it is: a removal, a record sent to replace one, a
 * picture, or a story (a new one or a new version: what the whole family reads is published by a person who has read
 * it; an idea for a story is not a story and may be accepted). core/suggestions.ts `decide` looks besides at what
 * keeping it would take away (`takesAway`), and whether a record of the same key is there.
 */
export function needsPerson(row: RowLike): boolean {
  if (row.kind === 'story') return true;
  const { op, tag } = read(row);
  // (a value sent empty counts whatever the sender says was there)
  return tag === 'remove' || tag === 'replace' || isPicture(row) || replaces(row) || (op !== null && (REMOVALS.has(op.op) || (op.op === 'fields' && empties(op.fields, {}))));
}
