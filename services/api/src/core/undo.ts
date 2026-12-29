/**
 * Taking back one entry of the change log: the record as it was before that entry goes back, by the same writers that
 * change it, and the entry is marked. An administrator does it from the change log (core/admin.ts `undo`); and what a
 * member changed on a page that turns out not to be theirs is taken back with their link (`undoOwn`).
 */
import type { JourneyRecord } from './journeys';
import { loadJourneyRecords, planDeleteJourney, planJourney } from '../db/journey-writer';
import { SOURCE_SPEC } from '../db/importer';
import { LIFE_EVENT_SPEC, loadLifeEvent } from '../db/life-writer';
import { PART_COLUMNS, PART_ROW_COLUMNS, isPartMark, planNameParts, storedColumns } from '../db/name-parts';
import { comparable, planDeletePerson, planPeople } from '../db/people-writer';
import type { SourceRow } from '../db/records';
import { LINK_COLUMNS, PARTNERSHIP_COLUMNS, SOURCE_COLUMNS, placeIdOf, placeName, sourceOf, sourceRow, yearIn } from '../db/records';
import { marksOf } from '../db/site-fields';
import type { TableSpec } from '../db/sync';
import { Plan } from '../db/sync';
import { TAG_COLUMNS, TAG_SPEC } from '../db/tag-writer';
import { loadPeopleFull } from '../db/tree-store';
import type { Queryable, Row } from '../db/types';
import { FactAdminError, isFactType, planFactUndo } from './fact-admin';
import { storyMdRefs } from './story-md';
import type { Person, Source } from './types';
import { isPlainObject } from './validate';

export class UndoError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'UndoError';
  }
}
const refuse = (status: number, code: string, message: string): never => {
  throw new UndoError(status, code, message);
};

const UNDOABLE = new Set(['person', 'source', 'parent_link', 'partnership', 'journey', 'person-profile', 'person-names', 'media_person', 'media']);
/** What a member's removal hides rather than deletes, by the log's name for it. (What an administrator hides is on the Hidden page.) */
const HIDES: Record<string, string> = { journey: 'journey', media: 'media', service_record: 'service_record', event: 'event', occupation: 'occupation' };
const CITATION_ROW_SPEC: TableSpec = { table: 'fh.citation', key: ['id'], columns: ['id', 'source_id', 'person_id', 'event_id', 'partnership_id', 'child_id', 'parent_id', 'note', 'position'] };

const detailOf = (entry: Row): Record<string, unknown> => (isPlainObject(entry.detail) ? entry.detail : {});
const isFactOf = (entry: Row): boolean => isFactType(detailOf(entry).type);
const isLine = (entry: Row): boolean => entry.table_name === 'event' && detailOf(entry).type === 'life';

/** Whether an entry can be taken back from the change log. */
export function canUndo(entry: Row): boolean {
  if (entry.actor === 'import' || entry.undone_at !== null || entry.action === 'merge' || entry.action === 'undo') return false;
  const table = String(entry.table_name);
  if (entry.action === 'hidden') return detailOf(entry).member === true && table in HIDES;
  return (UNDOABLE.has(table) || isFactOf(entry) || isLine(entry)) && (entry.before !== null || entry.after !== null);
}

/** A line of a life written on the site: it goes again, is as it was, or is back (the sources it cited are not kept with it). */
async function undoLine(q: Queryable, plan: Plan, entry: Row, changeId: string): Promise<void> {
  const rowId = String(entry.row_id);
  const current = await loadLifeEvent(q, rowId);
  if (entry.before === null) {
    if (!current) return refuse(409, 'changed_since', 'That line is not there any more.');
    plan.statement('DELETE FROM fh.citation WHERE event_id = $1', [rowId], 2);
    plan.statement("DELETE FROM fh.event WHERE id = $1 AND origin IN ('self', 'site')", [rowId], 1);
  } else if (current) plan.update(LIFE_EVENT_SPEC, entry.before as Row);
  else plan.insert(LIFE_EVENT_SPEC, entry.before as Row);
  plan.log({ table: 'event', rowId, action: 'undo', before: current, after: entry.before ?? null, undoes: changeId, detail: { type: 'life' } });
}

/** A name on a picture, or the choice of a portrait. */
async function undoTag(q: Queryable, plan: Plan, entry: Row, changeId: string): Promise<void> {
  const rowId = String(entry.row_id);
  const log = (before: unknown, after: unknown) => plan.log({ table: 'media_person', rowId, action: 'undo', before, after, undoes: changeId });
  if (entry.action === 'portrait') {
    const personId = rowId.slice(rowId.indexOf('|') + 1);
    const was = isPlainObject(entry.before) && Array.isArray(entry.before.portrait) ? entry.before.portrait : [];
    const rows = await q.query<Row>('SELECT media_id FROM fh.media_person WHERE person_id = $1', [personId]);
    plan.statement('UPDATE fh.media_person SET is_profile_picture = (media_id = $2) WHERE person_id = $1', [personId, was[0] ?? ''], rows.length, { keeps: true });
    return void log(entry.after ?? null, { portrait: was });
  }
  const row = (isPlainObject(entry.after) ? entry.after : entry.before) as Row;
  const key = { media_id: row.media_id, person_id: row.person_id };
  const current = (await q.query<Row>(`SELECT ${TAG_COLUMNS.join(', ')} FROM fh.media_person WHERE media_id = $1 AND person_id = $2`, [key.media_id, key.person_id]))[0];
  if (entry.before === null) {
    if (!current) return refuse(409, 'changed_since', 'That name is not on the picture any more.');
    plan.delete(TAG_SPEC, key);
  } else if (current) plan.update(TAG_SPEC, entry.before as Row);
  else plan.insert(TAG_SPEC, entry.before as Row);
  log(current ?? null, entry.before ?? null);
}

/** A picture added to the site leaves it (it is hidden, and can be shown again); one whose words were changed has the earlier ones. */
async function undoPicture(q: Queryable, plan: Plan, entry: Row, changeId: string, who: { by: string; at: string }): Promise<void> {
  const rowId = String(entry.row_id);
  if (!(await q.query('SELECT 1 FROM fh.media WHERE id = $1', [rowId])).length) return refuse(409, 'changed_since', 'That picture is not there any more.');
  if (entry.before === null) plan.set('fh.media', { id: rowId }, { hidden_at: who.at, hidden_by: who.by, updated_at: who.at });
  else {
    const was = entry.before as Record<string, unknown>;
    // (the square of a portrait was cut into a file that is gone)
    if (!('caption' in was)) return refuse(409, 'not_undoable', 'That change cannot be taken back from here.');
    const date = typeof was.date === 'string' ? was.date : null;
    const place = typeof was.place === 'string' ? was.place : null;
    const placeId = place ? placeIdOf(placeName(place)) : null;
    const known = placeId !== null && (await q.query('SELECT 1 FROM fh.place WHERE id = $1', [placeId])).length > 0;
    plan.set('fh.media', { id: rowId }, { caption: was.caption ?? null, taken_date: date, year: date, taken_year: yearIn(date), place_text: place, place_id: known ? placeId : null, updated_at: who.at, updated_by: who.by });
  }
  plan.log({ table: 'media', rowId, action: 'undo', before: entry.after ?? null, after: entry.before ?? null, undoes: changeId });
}

/**
 * Takes back one entry, in the caller's transaction. Throws UndoError: 404 not_found, 409 already_undone, not_undoable,
 * changed_since (it has been changed again since: `force` puts the earlier state back all the same), has_account, in_use.
 */
export async function undoEntry(q: Queryable, by: string, changeId: string, opts: { force?: boolean; reason: string | null; nowMs: number }): Promise<{ undone: string; table: string; rowId: string }> {
  const { reason, nowMs } = opts;
  const force = opts.force === true;
  const at = new Date(nowMs).toISOString();
  const entry = (await q.query<Row>('SELECT * FROM fh.change_log WHERE id = $1', [changeId]))[0];
  if (!entry) return refuse(404, 'not_found', 'No such change.');
  const table = String(entry.table_name);
  const rowId = String(entry.row_id);
  if (entry.undone_at !== null) return refuse(409, 'already_undone', 'That change has already been taken back.');
  const isFact = isFactOf(entry);
  if (entry.actor !== 'import' && !canUndo(entry)) return refuse(409, 'not_undoable', 'That change cannot be taken back from here.');
  // What the import wrote comes from the research files: taking it back here would only last
  // until the next import (and for a new row would delete it). It is changed in the files, or hidden.
  if (entry.actor === 'import') return refuse(409, 'not_undoable', 'That change came from the import of the research files. Change the files and import again, or hide the record.');
  // one undo wins: the entry is marked first, and only if nobody has marked it
  if (!(await q.execute('UPDATE fh.change_log SET undone_at = $2, undone_by = $3, updated_at = $2 WHERE id = $1 AND undone_at IS NULL', [changeId, at, by]))) return refuse(409, 'already_undone', 'That change has already been taken back.');
  const plan = new Plan();
  const stale = () => refuse(409, 'changed_since', 'The record has been changed again since. Look at it first; send {force: true} to put the earlier state back anyway.');
  // Changed again since? A later entry for the same row that still stands (not itself taken
  // back), or the undo of an earlier one, means the record is no longer as this entry left it.
  const later = await q.query(
    "SELECT 1 FROM fh.change_log WHERE table_name = $1 AND row_id = $2 AND id > $3 AND ((action <> 'undo' AND undone_at IS NULL) OR (action = 'undo' AND undoes < $3)) LIMIT 1",
    [table, rowId, changeId],
  );
  if (later.length && !force) return stale();

  if (HIDES[table] && entry.action === 'hidden') {
    // taken off the site by a member's hand: it was hidden, and is shown again
    plan.set(`fh.${HIDES[table]}`, { id: rowId }, { hidden_at: null, hidden_by: null });
    plan.log({ table, rowId, action: 'undo', before: null, after: entry.before ?? null, undoes: changeId });
  } else if (table === 'event' && !isFact) await undoLine(q, plan, entry, changeId);
  else if (table === 'media_person') await undoTag(q, plan, entry, changeId);
  else if (table === 'media') await undoPicture(q, plan, entry, changeId, { by, at });
  else if (isFact) {
    try {
      await planFactUndo(q, plan, entry, changeId);
    } catch (e) {
      if (e instanceof FactAdminError) return refuse(e.status, e.code, e.message);
      throw e;
    }
  } else if (table === 'person') {
    const current = (await loadPeopleFull(q, [rowId])).people.get(rowId) ?? null;
    if (entry.before === null) {
      if ((await q.query('SELECT 1 FROM fh.account WHERE person_id = $1', [rowId])).length) return refuse(409, 'has_account', 'This person has an account by now.');
      await planDeletePerson(q, plan, rowId);
      plan.log({ table, rowId, action: 'undo', before: current ? comparable(current) : null, after: null, undoes: changeId });
    } else {
      await planPeople(q, plan, [entry.before as Person], { action: 'undo', undoes: changeId, siteEdit: { by, at } });
    }
  } else if (table === 'person-names') {
    const was = isPlainObject(entry.before) ? entry.before : {};
    const cols = [...Object.values(PART_COLUMNS), 'birth_surname'].filter((c) => c in was);
    const current = (await q.query<Row>(`SELECT ${PART_ROW_COLUMNS} FROM fh.person WHERE id = $1`, [rowId]))[0];
    if (!current || !cols.length) return stale();
    const marks = Object.fromEntries(Object.entries(marksOf(current.site_fields)).filter(([k]) => !isPartMark(k)));
    if (isPlainObject(was.part_marks)) Object.assign(marks, was.part_marks);
    // the log holds first and middle names as the page read them; where no mark says they were set, the columns hold a copy of what the name says
    const back: Row = { ...current, ...Object.fromEntries(cols.map((c) => [c, was[c] ?? null])), site_fields: marks };
    if (isPlainObject(was.part_marks)) {
      const { given_names, middle_names, birth_middle_names } = storedColumns(back);
      Object.assign(back, { given_names, middle_names, birth_middle_names });
    }
    plan.statement(`UPDATE fh.person SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, site_fields = $${cols.length + 2} WHERE id = $1`, [rowId, ...cols.map((c) => back[c] ?? null), Object.keys(marks).length ? marks : null], 1);
    const { site_fields: _marks, display_name: _name, ...shown } = current;
    plan.log({ table, rowId, action: 'undo', before: shown, after: was, undoes: changeId });
  } else if (table === 'person-profile') {
    // About and the birth surname as they were (the person's own row, beside the record)
    const was = isPlainObject(entry.before) ? entry.before : {};
    const current = (await q.query<Row>('SELECT about, about_by, birth_surname FROM fh.person WHERE id = $1', [rowId]))[0];
    if (!current) return stale();
    const cols = ['about', 'about_by', 'birth_surname'].filter((c) => c in was);
    if (cols.length) plan.statement(`UPDATE fh.person SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [rowId, ...cols.map((c) => was[c] ?? null)], 1);
    if (cols.includes('birth_surname')) await planNameParts(q, plan, rowId, { birthSurname: (was.birth_surname as string | null) ?? null }, { by, at });
    plan.log({ table, rowId, action: 'undo', before: current, after: was, undoes: changeId });
  } else if (table === 'journey') {
    const current = (await loadJourneyRecords(q, [rowId])).get(rowId) ?? null;
    if (entry.before === null) {
      // it was made by this entry: it goes again
      if (!current) return stale();
      planDeleteJourney(plan, rowId);
      plan.log({ table, rowId, action: 'undo', before: current.record, after: null, undoes: changeId });
    } else {
      await planJourney(q, plan, entry.before as JourneyRecord, { action: 'undo', undoes: changeId, before: current, origin: 'site' });
    }
  } else if (table === 'source') {
    const current = (await q.query<SourceRow>(`SELECT ${SOURCE_COLUMNS.join(', ')} FROM fh.source WHERE id = $1`, [rowId]))[0];
    if (entry.before === null) {
      if (!current) return stale();
      if ((await q.query('SELECT 1 FROM fh.citation WHERE source_id = $1', [rowId])).length && !force) return refuse(409, 'changed_since', 'That source is cited by now. Send {force: true} to remove it and its citations.');
      // a story's marks are its text, which is not changed from here; and the number would be given to another source
      const n = current.number;
      const told = await q.query<Row>('SELECT title, body_md, general_sources FROM fh.story WHERE body_md LIKE $1 OR general_sources IS NOT NULL', [`%[^${n}]%`]);
      const by = told.find((s) => (Array.isArray(s.general_sources) && s.general_sources.includes(n)) || (typeof s.body_md === 'string' && storyMdRefs(s.body_md).sources.includes(n)));
      if (by) return refuse(409, 'in_use', `The story “${String(by.title)}” rests on that source. Take it out of the story first.`);
      const life = (await q.query<Row>('SELECT display_name, narrative FROM fh.person WHERE narrative LIKE $1', [`%[^${n}]%`])).find((p) => storyMdRefs(String(p.narrative)).sources.includes(n));
      if (life) return refuse(409, 'in_use', `The life story of ${String(life.display_name)} marks that source. Take the mark out of the text first.`);
      plan.statement('DELETE FROM fh.citation WHERE source_id = $1', [rowId], 5);
      plan.statement('DELETE FROM fh.source_file WHERE source_id = $1', [rowId], 2);
      // the number may be given to another source, whose page has not been fetched
      plan.statement('DELETE FROM fh.source_fetch WHERE source_id = $1', [rowId], 1);
      plan.statement('DELETE FROM fh.source WHERE id = $1', [rowId], 1);
    } else if (current) {
      plan.update(SOURCE_SPEC, sourceRow(entry.before as Source, () => false));
    } else return stale();
    plan.log({ table, rowId, action: 'undo', before: current ? sourceOf(current) : null, after: entry.before ?? null, undoes: changeId });
  } else {
    // a parent link or a partnership: the row as it was goes back (or goes away)
    const spec = table === 'parent_link' ? { table: 'fh.parent_link', key: ['child_id', 'parent_id'], columns: LINK_COLUMNS } : { table: 'fh.partnership', key: ['id'], columns: PARTNERSHIP_COLUMNS };
    const key = (table === 'parent_link' ? (entry.after ?? entry.before) : { id: rowId }) as Row;
    const where = spec.key.map((k, i) => `${k} = $${i + 1}`).join(' AND ');
    const params = spec.key.map((k) => key[k]);
    const current = (await q.query<Row>(`SELECT ${spec.columns.join(', ')} FROM ${spec.table} WHERE ${where}`, params))[0];
    if (entry.before === null) {
      if (!current) return stale();
      plan.statement(table === 'parent_link' ? 'DELETE FROM fh.citation WHERE child_id = $1 AND parent_id = $2' : 'DELETE FROM fh.citation WHERE partnership_id = $1', params, 2);
      plan.statement(`DELETE FROM ${spec.table} WHERE ${where}`, params, 1);
    } else if (current) plan.update(spec, entry.before as Row, { origin: 'site' });
    else {
      plan.insert(spec, entry.before as Row, { origin: 'site' });
      // the citations that went with it come back, where their sources are still in the record
      const kept = isPlainObject(entry.detail) && Array.isArray(entry.detail.citations) ? (entry.detail.citations as Row[]).filter((c) => isPlainObject(c) && typeof c.id === 'string' && typeof c.source_id === 'string') : [];
      if (kept.length) {
        const sources = new Set((await q.query<{ id: string }>(`SELECT id FROM fh.source WHERE id IN (${kept.map((_c, i) => `$${i + 1}`).join(', ')})`, kept.map((c) => c.source_id))).map((r) => r.id));
        const there = new Set((await q.query<{ id: string }>(`SELECT id FROM fh.citation WHERE id IN (${kept.map((_c, i) => `$${i + 1}`).join(', ')})`, kept.map((c) => c.id))).map((r) => r.id));
        for (const c of kept) if (sources.has(String(c.source_id)) && !there.has(String(c.id))) plan.insert(CITATION_ROW_SPEC, c);
      }
    }
    plan.log({ table, rowId, action: 'undo', before: current ?? null, after: entry.before ?? null, undoes: changeId });
  }
  // why it was taken back, when the administrator said
  if (reason) plan.reasonForAll(reason);
  await plan.applyIn(q, { actor: { accountId: by, kind: 'account', label: by }, nowMs });
  return { undone: changeId, table, rowId };
}

/** How many entries go back with one link: as many as one transaction carries with room to spare. What is older stays in the change log, to be taken back there. */
const OWN_AT_ONCE = 200;

/**
 * Inside the transaction that takes away a link its member had made themselves, and no administrator has confirmed: the
 * page they said was theirs is as it was. What they changed on it is taken back, newest first, unless somebody else has
 * changed it since; what they added of themselves (homes, events, pictures) is theirs again, for core/waiting.ts
 * `takeBack` to carry off, whether it was shown at once or not. `by`: the administrator.
 */
export async function undoOwn(q: Queryable, sub: string, from: string, by: string, nowMs: number): Promise<number> {
  const at = new Date(nowMs).toISOString();
  const since = (await q.query<{ identity_settled_at: Date | string | null }>('SELECT identity_settled_at FROM fh.account WHERE id = $1', [sub]))[0]?.identity_settled_at;
  // entries that are part of no contribution (added with the page's own editor) are carried off with the others
  const loose = "origin = 'self' AND contributed_by = $1 AND contribution_id IS NULL AND hidden_at IS NULL";
  const id = `k${nowMs.toString(36)}-${sub.slice(0, 8)}`;
  const events = (await q.query<{ id: string }>(`SELECT id FROM fh.event WHERE person_id = $2 AND ${loose}`, [sub, from])).length;
  const pictures = (await q.query<{ id: string }>(`SELECT id FROM fh.media WHERE review = 'approved' AND ${loose} AND EXISTS (SELECT 1 FROM fh.media_person p WHERE p.media_id = fh.media.id AND p.person_id = $2)`, [sub, from])).map((r) => r.id);
  if (events || pictures.length) {
    await q.execute("INSERT INTO fh.contribution (id, account_id, person_id, status, created_at, updated_at) VALUES ($1, $2, $3, 'pending', $4, $4)", [id, sub, from, at]);
    await q.execute(`UPDATE fh.event SET contribution_id = $3 WHERE person_id = $2 AND ${loose}`, [sub, from, id]);
    for (const p of pictures) await q.execute('UPDATE fh.media SET contribution_id = $2 WHERE id = $1', [p, id]);
  }
  await q.execute("UPDATE fh.contribution SET status = 'pending' WHERE account_id = $1 AND person_id = $2 AND status = 'approved' AND decided_by = $1", [sub, from]);

  if (!since) return 0;
  const mine = await q.query<Row>(
    "SELECT * FROM fh.change_log WHERE account_id = $1 AND at >= $2 AND undone_at IS NULL AND action <> 'undo' AND (detail ->> 'member') = 'true' ORDER BY id DESC LIMIT $3",
    [sub, new Date(since).toISOString(), OWN_AT_ONCE],
  );
  let undone = 0;
  for (const entry of mine) {
    // (their own entries go with them, above; a source stays in the record)
    if (!canUndo(entry) || entry.table_name === 'source' || isLine(entry) || (entry.table_name === 'media' && entry.before === null && entry.action !== 'hidden')) continue;
    try {
      await undoEntry(q, by, String(entry.id), { reason: 'The member who changed this is not this person.', nowMs });
      undone++;
    } catch (e) {
      if (!(e instanceof UndoError)) throw e;
      // it stays as it is, in the log too
      await q.execute('UPDATE fh.change_log SET undone_at = NULL, undone_by = NULL WHERE id = $1', [entry.id]);
    }
  }
  return undone;
}
