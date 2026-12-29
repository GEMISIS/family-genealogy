/**
 * The name parts of a person row (`given_names`, `middle_names`, `surname`, `name_suffix`, `nickname`,
 * `birth_middle_names`).
 *
 * A part is what the display name says (core/name-parts.ts), unless it was set on the site: then it
 * is marked in `fh.person.site_fields` as `part.<name>` and the stored column is what counts. So the
 * parts read right whether or not a row has been filled yet, and an import never loses one set here.
 * An unmarked column is only a copy of what the name says, never read: `given_names` then holds all the
 * given names together (as it did before first and middle names were told apart, so nobody's row
 * changed for that) and the two columns of middle names nothing.
 * They are not part of the person *record* (core/types.ts `Person`): the record's writer keeps them
 * beside it, as it does the birth surname.
 */
import type { AnyNamePart, NameParts } from '../core/name-parts';
import { ALL_NAME_PARTS, beforeSurname, birthMiddleOf, birthSurnameFromParents, firstAndMiddle, middleBeside, nameAtBirth, parseName, sameName } from '../core/name-parts';
import type { ParentNames } from '../core/name-parts';
import type { Person } from '../core/types';
import { canonical } from './records';
import type { SiteMarks } from './site-fields';
import { marksOf } from './site-fields';
import type { Plan } from './sync';
import type { Queryable, Row } from './types';

export const PART_COLUMNS = { given: 'given_names', middle: 'middle_names', surname: 'surname', suffix: 'name_suffix', nickname: 'nickname', birthMiddle: 'birth_middle_names' } as const;
const COLUMNS = Object.values(PART_COLUMNS);
/** The columns the parts of a person are read from, for a query. */
export const PART_ROW_COLUMNS = `display_name, birth_surname, ${COLUMNS.join(', ')}, site_fields`;
export const partMark = (part: AnyNamePart): string => `part.${part}`;
export const isPartMark = (key: string): boolean => key.startsWith('part.');

const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/**
 * The parts of a stored row as they read now. `derived`: a surname at birth read from a parent
 * (`derivedBirth`), for a row with none recorded.
 */
export function storedParts(row: Row, derived: string | null = null): NameParts {
  const marks = marksOf(row.site_fields);
  const birth = text(row.birth_surname) ?? derived;
  const said = parseName(String(row.display_name), birth);
  const set = (p: AnyNamePart): boolean => partMark(p) in marks;
  const part = (p: AnyNamePart, else_: string | null): string | null => (set(p) ? text(row[PART_COLUMNS[p]]) : else_);
  const surname = part('surname', said.surname);
  const read = firstAndMiddle(beforeSurname(said, surname));
  // a first name set on the site stands as it was typed, whatever words it holds: no middle name is read beside it
  const middle = part('middle', set('given') ? null : read.middle);
  return {
    given: part('given', read.given),
    middle,
    surname,
    suffix: part('suffix', text(row.name_suffix) ?? said.suffix),
    nickname: part('nickname', said.nickname),
    birthMiddle: part('birthMiddle', birthMiddleOf(middle, birth, surname)),
  };
}

/** Whether a part of a stored row was set on the site (otherwise it is read from the display name). */
export const partIsSet = (row: Row, part: AnyNamePart): boolean => partMark(part) in marksOf(row.site_fields);

/** What an unmarked column holds: the name's own reading (see the top of this file). */
const copied = (said: ReturnType<typeof parseName>): Record<AnyNamePart, string | null> => ({ given: said.given, middle: null, surname: said.surname, suffix: said.suffix, nickname: said.nickname, birthMiddle: null });

/** The columns of a row as they are to be stored: a part set on the site as it is, the others copied from the name. */
export function storedColumns(row: Row): NextParts['columns'] {
  const from = copied(parseName(String(row.display_name), text(row.birth_surname)));
  from.suffix = text(row.name_suffix) ?? from.suffix;
  return Object.fromEntries(ALL_NAME_PARTS.map((p) => [PART_COLUMNS[p], partIsSet(row, p) ? text(row[PART_COLUMNS[p]]) : from[p]])) as NextParts['columns'];
}

/** Puts first and middle names, those at birth and the name at birth on a person served, each saying whether it was only read from the name. */
function putNames(p: Person, row: Row, parts: NameParts, birth: string | null): void {
  for (const k of ALL_NAME_PARTS) {
    const v = parts[k];
    if (v !== null) p[k] = v;
    else delete p[k];
  }
  for (const [k, flag] of [['middle', 'middleDerived'], ['birthMiddle', 'birthMiddleDerived']] as const) {
    if (parts[k] !== null && !partIsSet(row, k)) p[flag] = true;
    else delete p[flag];
  }
  const born = nameAtBirth(parts, birth, partIsSet(row, 'birthMiddle'));
  if (born) p.nameAtBirth = born;
  else delete p.nameAtBirth;
}

/** Adds the parts to a person as the site serves them (the index and the profile; never a record that is written). */
export function addNameParts(p: Person, row: Row): void {
  const parts = storedParts(row);
  const birth = text(row.birth_surname);
  putNames(p, row, parts, birth);
  if (birth && !sameName(birth, parts.surname)) p.birthSurname = birth;
  const atBirth = birth ?? parts.surname;
  if (atBirth) p.surnameAtBirth = atBirth;
}

/** A link grade that does not say who someone's parent is. */
const UNPROVEN_LINK = new Set(['lead', 'rejected', 'alternative']);

/** Whether the words of a surname stand, whole, in a text of names. */
const holds = (names: unknown, surname: string): boolean => {
  const have = String(text(names) ?? '').split(' ');
  const want = surname.split(' ');
  return have.some((_w, i) => want.every((x, k) => sameName(x, have[i + k])));
};

/**
 * The surname at birth read from a parent for one row (core/name-parts.ts `birthSurnameFromParents`),
 * unless the site has set the first name, the middle names at birth or the surname so that they hold
 * it: that is how a reading that is wrong is put right without recording a birth surname. (The middle
 * names in use now say nothing against it: a surname at birth is often kept as one.)
 */
function derivedBirth(row: Row, parents: readonly ParentNames[]): string | null {
  if (text(row.birth_surname)) return null;
  const found = birthSurnameFromParents(String(row.display_name), { sex: text(row.sex), status: text(row.grade) }, parents);
  if (!found) return null;
  const marks = marksOf(row.site_fields);
  const kept = (['given', 'birthMiddle', 'surname'] as const).some((p) => marks[partMark(p)] && holds(row[PART_COLUMNS[p]], found));
  return kept ? null : found;
}

/**
 * Adds the derived surnames at birth to the people served, after `addNameParts` has run for all of
 * them. `rows`: the person rows, in the order of `people`. Their `parents` are the birth parents
 * that are not merely possible; a link graded unproven is left out here as well.
 */
export function addDerivedBirthSurnames(people: readonly Person[], rows: readonly Row[], links: readonly { child_id: string; parent_id: string; grade: string }[]): void {
  const at = new Map(people.map((p, i) => [p.id, i]));
  const weak = new Set(links.filter((l) => UNPROVEN_LINK.has(l.grade)).map((l) => `${l.child_id}\u0001${l.parent_id}`));
  people.forEach((p, i) => {
    const parents = p.parents.flatMap((id): ParentNames[] => {
      const j = at.get(id);
      if (j === undefined || weak.has(`${p.id}\u0001${id}`)) return [];
      return [{ sex: people[j].sex, status: people[j].status, surname: people[j].surname, birthSurname: text(rows[j].birth_surname) }];
    });
    if (!parents.length) return;
    const found = derivedBirth(rows[i], parents);
    if (!found) return;
    const parts = storedParts(rows[i], found);
    if (sameName(found, parts.surname)) return;
    putNames(p, rows[i], parts, found);
    p.birthSurname = found;
    p.birthSurnameDerived = true;
    p.surnameAtBirth = found;
  });
}

/** The derived surname at birth of one person, from the database (`row`: theirs, as it is or is about to be). */
export async function derivedBirthOf(q: Queryable, personId: string, row: Row): Promise<string | null> {
  if (text(row.birth_surname)) return null;
  if ((await q.query("SELECT 1 FROM fh.hidden_field WHERE person_id = $1 AND field = 'parents'", [personId])).length) return null;
  const own = (await q.query<Row>('SELECT sex, grade FROM fh.person WHERE id = $1', [personId]))[0];
  const parents = await q.query<Row>(
    `SELECT ${PART_ROW_COLUMNS.replace(/(\w+)(,|$)/g, 'p.$1$2')}, p.sex, p.grade, l.grade AS link_grade
       FROM fh.parent_link l JOIN fh.person p ON p.id = l.parent_id
      WHERE l.child_id = $1 AND l.kind = 'birth' AND l.is_possible = FALSE AND p.hidden_at IS NULL ORDER BY l.position`,
    [personId],
  );
  return derivedBirth(
    { ...row, sex: own?.sex, grade: own?.grade },
    parents.filter((r) => !UNPROVEN_LINK.has(String(r.link_grade))).map((r) => ({ sex: text(r.sex), status: text(r.grade), surname: storedParts(r).surname, birthSurname: text(r.birth_surname) })),
  );
}

export interface NextParts {
  /** The columns as the row is to hold them. */
  columns: Record<(typeof PART_COLUMNS)[AnyNamePart], string | null>;
  marks: SiteMarks;
}

/**
 * The columns and marks after a write. `set`: parts the site gives now. `keepMarks`: false when the
 * display name is changed on the site, so every part not given is read from the new name (but the
 * middle names at birth, which are no part of the name in use now). A first name given without
 * middle names leaves those the name says beside it.
 * `recordSuffix`: a suffix the person record states itself.
 */
export function nextParts(input: { name: string; birthSurname: string | null; derivedBirth?: string | null; row?: Row; marks: SiteMarks; set?: Partial<NameParts>; keepMarks: boolean; recordSuffix?: string | null; by?: string | null; at?: string | null }): NextParts {
  const said = parseName(input.name, input.birthSurname);
  if (input.recordSuffix) said.suffix = input.recordSuffix;
  // what the page reads where a surname at birth is derived: a part given so needs no mark, and the column stays the name's own reading
  const read = input.derivedBirth && !input.birthSurname ? parseName(input.name, input.derivedBirth) : said;
  const birth = input.birthSurname ?? input.derivedBirth ?? null;
  const marks: SiteMarks = { ...input.marks };
  const columns = {} as NextParts['columns'];
  const copy = copied(said);
  const set: Partial<NameParts> = { ...input.set };
  // the parts as they will read; the surname first, since the others are read from what stands before it
  const now = {} as NameParts;
  const order: AnyNamePart[] = ['surname', ...ALL_NAME_PARTS.filter((p) => p !== 'surname')];
  const readable: Record<AnyNamePart, () => string | null> = {
    given: () => firstAndMiddle(beforeSurname(read, now.surname)).given,
    middle: () => (partMark('given') in marks ? null : firstAndMiddle(beforeSurname(read, now.surname)).middle),
    surname: () => read.surname,
    suffix: () => said.suffix,
    nickname: () => read.nickname,
    birthMiddle: () => birthMiddleOf(now.middle, birth, now.surname),
  };
  for (const p of order) {
    const column = PART_COLUMNS[p];
    const key = partMark(p);
    if (p === 'middle' && set.given !== undefined && set.middle === undefined) set.middle = middleBeside(set.given, beforeSurname(read, now.surname));
    if (!input.keepMarks && p !== 'birthMiddle') delete marks[key];
    const sent = set[p];
    const derivable = readable[p]();
    if (sent !== undefined) {
      columns[column] = sent === derivable ? copy[p] : sent;
      if (sent === derivable) delete marks[key];
      // a part marked already and given again unchanged keeps who set it and when
      else if (!marks[key] || !input.row || text(input.row[column]) !== sent) marks[key] = { at: input.at ?? null, by: input.by ?? null, was: marks[key] ? marks[key].was : text(input.row?.[column]) };
    } else columns[column] = marks[key] && input.row ? text(input.row[column]) : copy[p];
    now[p] = marks[key] ? columns[column] : derivable;
  }
  return { columns, marks };
}

/** What a change on the site says about a person's names besides the record. */
export interface NamePartsIn {
  set?: Partial<NameParts>;
  /** Given when the birth surname changes too: the parts are read with it. */
  birthSurname?: string | null;
}

/** Plans one `person-names` entry of the change log back: the parts and their marks as they were. False when there is nothing to put back. */
export async function planNamesUndo(q: Queryable, plan: Plan, entry: Row, changeId: string): Promise<boolean> {
  const rowId = String(entry.row_id);
  const was = (typeof entry.before === 'object' && entry.before !== null ? entry.before : {}) as Row;
  const cols = [...COLUMNS, 'birth_surname'].filter((c) => c in was);
  const current = (await q.query<Row>(`SELECT ${PART_ROW_COLUMNS} FROM fh.person WHERE id = $1`, [rowId]))[0];
  if (!current || !cols.length) return false;
  const marks = Object.fromEntries(Object.entries(marksOf(current.site_fields)).filter(([k]) => !isPartMark(k)));
  const partsWere = typeof was.part_marks === 'object' && was.part_marks !== null ? (was.part_marks as SiteMarks) : null;
  if (partsWere) Object.assign(marks, partsWere);
  // the log holds first and middle names as the page read them; where no mark says they were set, the columns hold a copy of what the name says
  const back: Row = { ...current, ...Object.fromEntries(cols.map((c) => [c, was[c] ?? null])), site_fields: marks };
  if (partsWere) {
    const { given_names, middle_names, birth_middle_names } = storedColumns(back);
    Object.assign(back, { given_names, middle_names, birth_middle_names });
  }
  plan.statement(`UPDATE fh.person SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, site_fields = $${cols.length + 2} WHERE id = $1`, [rowId, ...cols.map((c) => back[c] ?? null), Object.keys(marks).length ? marks : null], 1);
  const { site_fields: _marks, display_name: _name, ...shown } = current;
  plan.log({ table: 'person-names', rowId, action: 'undo', before: shown, after: was, undoes: changeId });
  return true;
}

const partMarks = (marks: SiteMarks): SiteMarks => Object.fromEntries(Object.entries(marks).filter(([k]) => isPartMark(k)));

/**
 * Plans the parts of one person after a change on the site, logged as `person-names` (which can be
 * undone). `name`: the display name after the change. `written`: the record's writer is already
 * writing this row in the same plan (with the same `NamePartsIn`), so only the log entry is added.
 */
export async function planNameParts(
  q: Queryable,
  plan: Plan,
  personId: string,
  change: NamePartsIn,
  ctx: { name?: string; written?: boolean; by: string | null; at: string; suggestionId?: string | null; reason?: string | null },
): Promise<void> {
  const row = (await q.query<Row>(`SELECT ${PART_ROW_COLUMNS} FROM fh.person WHERE id = $1`, [personId]))[0];
  if (!row) return;
  const name = ctx.name ?? String(row.display_name);
  const stored = marksOf(row.site_fields);
  const birthSurname = change.birthSurname === undefined ? text(row.birth_surname) : change.birthSurname;
  // a suffix the record states itself (one the name does not say) stays while the name does
  const own = name === row.display_name && text(row.name_suffix) !== parseName(name, text(row.birth_surname)).suffix ? text(row.name_suffix) : null;
  const after = { ...row, display_name: name, birth_surname: birthSurname };
  // read without the site's marks: a part set to overrule a derived surname at birth keeps its mark
  const derivedBirth = await derivedBirthOf(q, personId, { ...after, site_fields: null });
  const next = nextParts({ name, birthSurname, derivedBirth, row, marks: stored, set: change.set, keepMarks: name === row.display_name, recordSuffix: own, by: ctx.by, at: ctx.at });
  // as the page reads them, before and after
  const was = storedParts(row, await derivedBirthOf(q, personId, row));
  const written = { ...after, ...next.columns, site_fields: next.marks };
  const now = storedParts(written, await derivedBirthOf(q, personId, written));
  const changed = ALL_NAME_PARTS.some((p) => was[p] !== now[p]);
  if (!ctx.written && (COLUMNS.some((c) => text(row[c]) !== next.columns[c]) || canonical(next.marks) !== canonical(stored))) {
    plan.set('fh.person', { id: personId }, { ...Object.fromEntries(COLUMNS.map((c) => [c, next.columns[c]])), site_fields: Object.keys(next.marks).length ? next.marks : null, updated_at: ctx.at });
  }
  if (!changed) return;
  const logged = (parts: NameParts, marks: SiteMarks) => ({ ...Object.fromEntries(ALL_NAME_PARTS.map((p) => [PART_COLUMNS[p], parts[p]])), part_marks: partMarks(marks) });
  plan.log({ table: 'person-names', rowId: personId, action: 'update', before: logged(was, stored), after: logged(now, next.marks), suggestionId: ctx.suggestionId ?? null, ...(ctx.reason ? { reason: ctx.reason } : {}) });
}

/**
 * The import's pass over every row the record's writer did not write: the columns are filled with
 * what the name says (parts set on the site as they are). Returns how many rows changed.
 */
export async function planPartsSweep(q: Queryable, plan: Plan, written: ReadonlySet<string>, at: string): Promise<number> {
  const rows = await q.query<Row>(`SELECT id, ${PART_ROW_COLUMNS} FROM fh.person`);
  // parts an administrator typed before they were marked are found in the change log, and marked now
  const typed = new Map<string, { column: string; value: unknown; at: unknown; by: unknown }[]>();
  for (const e of await q.query<Row>("SELECT row_id, at, account_id, before, after FROM fh.change_log WHERE table_name = 'person-names' AND undone_at IS NULL ORDER BY id")) {
    const before = (e.before ?? {}) as Record<string, unknown>;
    const after = (e.after ?? {}) as Record<string, unknown>;
    if ('part_marks' in after) continue;
    for (const column of ['given_names', 'surname']) {
      if (column in after && after[column] !== before[column]) typed.set(String(e.row_id), [...(typed.get(String(e.row_id)) ?? []), { column, value: after[column], at: e.at, by: e.account_id }]);
    }
  }
  let filled = 0;
  for (const row of rows) {
    const id = String(row.id);
    if (written.has(id)) continue;
    const marks = marksOf(row.site_fields);
    let marked = false;
    for (const t of typed.get(id) ?? []) {
      const part = t.column === 'surname' ? 'surname' : 'given';
      const said = parseName(String(row.display_name), text(row.birth_surname))[part];
      if (!marks[partMark(part)] && text(row[t.column]) === text(t.value) && text(t.value) !== said) {
        marks[partMark(part)] = { at: t.at instanceof Date ? t.at.toISOString() : null, by: typeof t.by === 'string' ? t.by : null };
        marked = true;
      }
    }
    const columns = storedColumns({ ...row, site_fields: marks });
    if (!marked && COLUMNS.every((c) => text(row[c]) === columns[c])) continue;
    filled++;
    plan.statement(
      `UPDATE fh.person SET ${COLUMNS.map((c, i) => `${c} = $${i + 2}`).join(', ')}, site_fields = $${COLUMNS.length + 2}, updated_at = $${COLUMNS.length + 3} WHERE id = $1`,
      [id, ...COLUMNS.map((c) => columns[c]), Object.keys(marks).length ? marks : null, at],
      1,
    );
  }
  return filled;
}
