/**
 * Removing something for good: the row, and every other place that kept a copy of what it said.
 *
 * What hiding a thing hides (db/hidden.ts) is what removing it takes away, so nothing comes back into sight when
 * its hiding mark goes. The copies are: rows beside the record (rival values, names, homes, links with their
 * citations), the notes of citations, the value a site mark remembers (`fh.person.site_fields`, `was`), the
 * suggestions that asked for it or changed it (core/hidden-changes.ts says which those are), and the change log.
 * Who, when and why stay, in the audit entry the caller writes; by that entry (`action = 'removed'`) the import
 * knows not to bring the thing back (db/hidden.ts `removedForGood`).
 *
 * Everything here runs inside the caller's transaction.
 */
import { likeOf } from '../db/likeness';
import { NO_END, PARENT_FIELDS, alternateField, forgetPlace, joinedTo, lineField, parentField } from '../db/hidden';
import { forgetStory } from '../db/narrative';
import { planDeletePerson, planPeople } from '../db/people-writer';
import { livedPlaces } from '../db/records';
import { marksOf } from '../db/site-fields';
import type { Actor } from '../db/sync';
import { Plan, selectIn } from '../db/sync';
import { loadPeopleFull } from '../db/tree-store';
import type { Queryable, Row } from '../db/types';
import { dropIds, touchesOf, without } from './hidden-changes';
import { lifespanOf } from './lifespan';
import type { Person } from './types';
import { isPlainObject } from './validate';

export interface RemovalContext {
  actor: Actor;
  /** The administrator's account. */
  by: string;
  nowMs: number;
}
const isoOf = (ctx: RemovalContext): string => new Date(ctx.nowMs).toISOString();
const json = (v: unknown): unknown => (v === null || v === undefined || (isPlainObject(v) && !Object.keys(v).length) ? null : v);
/** Rows whose JSON column holds this id as a whole text. */
const holding = (id: string): string => `%${JSON.stringify(id)}%`;

// ---------------------------------------------------------------------------------------------
// the suggestions
// ---------------------------------------------------------------------------------------------

export const REMOVED_WORDS = 'Removed for good by an administrator';

/**
 * Blanks what suggestions kept of what `gone` names (keys of core/hidden-changes.ts). One that was about nothing
 * else keeps its sender, its dates and how it was decided; one still waiting is closed, for approving it would
 * bring the thing back. The scans sent with it are of the same thing: nobody but an administrator opens them from
 * here on, and they go once the change is written (`blankedFiles`).
 * `near`: an id every such suggestion holds. `also`: others that hold it in another way.
 */
async function blankChanges(q: Queryable, gone: ReadonlySet<string>, near: string, ctx: RemovalContext, opts: { also?: (r: Row) => boolean; drop?: ReadonlySet<string> } = {}): Promise<void> {
  const at = isoOf(ctx);
  const rows = await q.query<Row>("SELECT * FROM fh.suggestion WHERE person_id = $1 OR other_person_id = $1 OR (proposed #>> '{}') LIKE $2 OR (patch #>> '{}') LIKE $2", [near, holding(near)]);
  const sets = new Set<string>();
  for (const r of rows) {
    const left = opts.also?.(r) ? null : without(r, (k) => gone.has(k));
    if (left === null) {
      await q.execute("UPDATE fh.suggestion SET summary = $2, details = '', proposed = NULL, sources = $3, patch = NULL, report = NULL, note = NULL, updated_at = $4 WHERE id = $1", [r.id, REMOVED_WORDS, [], at]);
      await q.execute('UPDATE fh.attachment SET hidden_at = $2, hidden_by = $3, updated_at = $2 WHERE suggestion_id = $1 AND hidden_at IS NULL', [r.id, at, ctx.by]);
      if (r.status === 'pending') await q.execute("UPDATE fh.suggestion SET status = 'rejected', decided_at = $2, decided_by = $3, decided_role = 'admin', decided_via = 'web' WHERE id = $1", [r.id, at, ctx.by]);
      if (typeof r.batch_id === 'string') sets.add(r.batch_id);
      continue;
    }
    const next = opts.drop ? { ...left, proposed: dropIds(left.proposed, opts.drop) } : left;
    if (next !== r && JSON.stringify([next.summary, next.proposed, next.sources]) !== JSON.stringify([r.summary, r.proposed, r.sources])) await q.execute('UPDATE fh.suggestion SET summary = $2, details = $3, proposed = $4, sources = $5, updated_at = $6 WHERE id = $1', [r.id, next.summary, next.details, next.proposed, next.sources, at]);
  }
  // a set says in a line of its own what its changes are about: when all of them are gone, so is that
  for (const id of sets) await q.execute('UPDATE fh.change_set SET summary = $2, target_name = NULL, updated_at = $3 WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM fh.suggestion s WHERE s.batch_id = $1 AND s.proposed IS NOT NULL)', [id, REMOVED_WORDS, at]);
}

/** The files of every suggestion that was blanked: those just now, and any whose file the store would not give up then. */
export async function blankedFiles(q: Queryable): Promise<string[]> {
  const rows = await q.query<{ id: string; sources: unknown }>("SELECT a.id, s.sources FROM fh.attachment a JOIN fh.suggestion s ON s.id = a.suggestion_id WHERE s.summary = $1 AND s.details = '' AND s.proposed IS NULL AND s.patch IS NULL ORDER BY a.id", [REMOVED_WORDS]);
  // (nothing is sent without a source, so a suggestion that merely says these words is none of them)
  return rows.filter((r) => Array.isArray(r.sources) && !r.sources.length).map((r) => r.id);
}

// ---------------------------------------------------------------------------------------------
// the change log
// ---------------------------------------------------------------------------------------------

type Entry = Row & { id: string; table_name: string; row_id: string; before: unknown; after: unknown; detail: unknown };
const ENTRY = 'SELECT id, table_name, row_id, before, after, detail FROM fh.change_log';

/** What of an entry's `detail` is content: the citations a link had, what a picture or a record was called. */
const plainDetail = (v: unknown): unknown => (isPlainObject(v) ? json(Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'citations' && k !== 'caption' && k !== 'label'))) : (v ?? null));

async function blankEntries(q: Queryable, entries: readonly Entry[], ctx: RemovalContext): Promise<void> {
  for (const e of entries) await q.execute('UPDATE fh.change_log SET before = NULL, after = NULL, detail = $2, updated_at = $3 WHERE id = $1', [e.id, plainDetail(e.detail), isoOf(ctx)]);
}

/** Blanks what earlier change-log entries kept of some rows that are being removed for good. */
export async function scrubLog(q: Queryable, table: string, rowIds: readonly string[], ctx: RemovalContext): Promise<void> {
  if (rowIds.length) await blankEntries(q, (await selectIn<Entry>(q, ENTRY, 'row_id', rowIds, `AND table_name = '${table}'`)).filter((e) => e.before !== null || e.after !== null || isPlainObject(e.detail)), ctx);
}

/** Blanks the entries of these tables whose row, before or after, passes `about`. `near`: an id each of them holds. */
async function scrubRows(q: Queryable, tables: readonly string[], near: string, about: (row: Record<string, unknown>) => boolean, ctx: RemovalContext): Promise<void> {
  const entries = await q.query<Entry>(`${ENTRY} WHERE table_name IN (${tables.map((_t, i) => `$${i + 2}`).join(', ')}) AND ((before #>> '{}') LIKE $1 OR (after #>> '{}') LIKE $1)`, [holding(near), ...tables]);
  await blankEntries(q, entries.filter((e) => [e.before, e.after].some((v) => isPlainObject(v) && about(v))), ctx);
}

/** Changes what earlier entries of some people's records kept (a merge keeps two records in one entry). */
async function rewriteRecords(q: Queryable, personIds: readonly string[], change: (record: Record<string, unknown>) => Record<string, unknown>, ctx: RemovalContext, table = 'person'): Promise<void> {
  if (!personIds.length) return;
  const deep = (v: unknown): unknown => {
    if (!isPlainObject(v)) return v ?? null;
    const out = change({ ...v });
    for (const k of ['kept', 'merged']) if (isPlainObject(out[k])) out[k] = deep(out[k]);
    return out;
  };
  for (const e of await selectIn<Entry>(q, ENTRY, 'row_id', personIds, `AND table_name = '${table}' AND (before IS NOT NULL OR after IS NOT NULL)`)) {
    const [before, after] = [deep(e.before), deep(e.after)];
    if (JSON.stringify([before, after]) !== JSON.stringify([e.before ?? null, e.after ?? null])) await q.execute('UPDATE fh.change_log SET before = $2, after = $3, updated_at = $4 WHERE id = $1', [e.id, before, after, isoOf(ctx)]);
  }
}

// ---------------------------------------------------------------------------------------------
// one field of a person
// ---------------------------------------------------------------------------------------------

/** The fields of a record that are lists of rows: emptied, never left out. */
const LISTS: ReadonlySet<string> = new Set(['parents', 'spouses', 'src']);
const personOf = (v: Record<string, unknown>): unknown => v.person_id ?? v.person;

/** False when there is no such person. */
export async function removeField(q: Queryable, id: string, field: string, ctx: RemovalContext): Promise<boolean> {
  const at = isoOf(ctx);
  const { people } = await loadPeopleFull(q, [id]);
  const person = people.get(id);
  if (!person) return false;
  const joins = field === 'spouses' || (PARENT_FIELDS as readonly string[]).includes(field);
  const joinedBefore = joins ? await joinedNow(q) : null;
  const story = field === 'summary' || field === 'bio';
  // the line of years says the year of a birth and of a death as well
  const dated = field === 'born' || field === 'died';
  const empty = (record: Record<string, unknown>): Record<string, unknown> => {
    if (!(field in record) && !(dated && 'years' in record)) return record;
    if (LISTS.has(field)) record[field] = [];
    else delete record[field];
    if (story) delete record.narrative;
    if (dated && typeof record.years === 'string') {
      const p = record as unknown as Person;
      const years = lifespanOf({ born: p.born?.d, died: p.died?.d, living: p.living === 1 });
      if (years) record.years = years;
      else delete record.years;
    }
    return record;
  };

  // --- the record, marked so that the import keeps the field out ---
  const plan = new Plan();
  await planPeople(q, plan, [empty(structuredClone(person) as unknown as Record<string, unknown>) as unknown as Person], { log: false, siteEdit: { by: ctx.by, at, keepValues: false } });
  await plan.applyIn(q, { actor: ctx.actor, nowMs: ctx.nowMs });
  if (story) await forgetStory(q, id);
  // a field emptied on the site before has a mark that remembers what it held
  const marks = marksOf((await q.query<Row>('SELECT site_fields FROM fh.person WHERE id = $1', [id]))[0]?.site_fields);
  const mine = Object.keys(marks).filter((k) => (k === field || k.startsWith(`${field}.`) || (dated && k === 'years')) && 'was' in marks[k]);
  if (mine.length) {
    for (const k of mine) delete marks[k].was;
    await q.execute('UPDATE fh.person SET site_fields = $2 WHERE id = $1', [id, marks]);
  }

  // --- what stands beside the record ---
  const gone = new Set([`field:${id}/${field}`]);
  const partners: string[] = [];
  if (field === 'about') {
    await q.execute('UPDATE fh.person SET about = NULL, about_by = NULL, updated_at = $2 WHERE id = $1', [id, at]);
    await rewriteRecords(q, [id], ({ about: _about, about_by: _by, ...rest }) => rest, ctx, 'person-profile');
  }
  if (field === 'aka') {
    await q.execute('DELETE FROM fh.person_name WHERE person_id = $1', [id]);
    await q.execute('UPDATE fh.person SET also_known_as = NULL WHERE id = $1', [id]);
    await scrubRows(q, ['person_name'], id, (v) => personOf(v) === id, ctx);
  }
  if ((PARENT_FIELDS as readonly string[]).includes(field)) {
    // those the record cannot say (a foster parent, a link that was turned down) go with the rest
    for (const l of (await q.query<Row>('SELECT child_id, parent_id, kind, is_possible FROM fh.parent_link WHERE child_id = $1', [id])).filter((x) => parentField(x) === field)) {
      await q.execute('DELETE FROM fh.citation WHERE child_id = $1 AND parent_id = $2', [id, l.parent_id]);
      await q.execute('DELETE FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2', [id, l.parent_id]);
    }
    await scrubRows(q, ['parent_link'], id, (v) => v.child_id === id && parentField(v) === field, ctx);
    await scrubRows(q, ['citation'], id, (v) => v.child_id === id, ctx);
  }
  if (field === 'spouses') {
    const links = await q.query<Row>('SELECT id FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1', [id]);
    for (const s of links) {
      await q.execute('DELETE FROM fh.citation WHERE partnership_id = $1', [s.id]);
      await q.execute('DELETE FROM fh.partnership WHERE id = $1', [s.id]);
    }
    await scrubRows(q, ['partnership'], id, (v) => {
      if (v.person_a_id !== id && v.person_b_id !== id) return false;
      partners.push(String(v.person_a_id === id ? v.person_b_id : v.person_a_id));
      return true;
    }, ctx);
    // the same marriage in the partner's own record
    partners.push(...person.spouses.map((s) => s.id));
    await rewriteRecords(q, [...new Set(partners)], (r) => (Array.isArray(r.spouses) ? { ...r, spouses: r.spouses.filter((s) => !isPlainObject(s) || s.id !== id) } : r), ctx);
    // someone said to be related through a partner is said to be married to them
    for (const other of new Set(partners)) {
      for (const [one, via] of [[id, other], [other, id]]) {
        await q.execute('UPDATE fh.person SET relation_via_id = NULL WHERE id = $1 AND relation_via_id = $2', [one, via]);
        await rewriteRecords(q, [one], ({ relVia, ...r }) => (relVia === undefined || relVia === via ? r : { ...r, relVia }), ctx);
      }
    }
  }
  if (field === 'died') {
    // the marriages their death ended say its date too (one that gives the partner's own is the partner's)
    const ended = await q.query<Row>("SELECT s.id, s.end_date, p.death_date FROM fh.partnership s JOIN fh.person p ON p.id = CASE WHEN s.person_a_id = $1 THEN s.person_b_id ELSE s.person_a_id END WHERE (s.person_a_id = $1 OR s.person_b_id = $1)", [id]);
    for (const s of ended) {
      const theirs = (end: unknown): boolean => typeof end === 'string' && end === s.death_date;
      if (!theirs(s.end_date)) await q.execute("UPDATE fh.partnership SET end_date = NULL, end_year = NULL, end_qualifier = NULL, end_reason = NULL, end_place = NULL WHERE id = $1 AND end_reason = 'death'", [s.id]);
      await q.execute('UPDATE fh.citation SET note = NULL WHERE partnership_id = $1', [s.id]);
      await rewriteRecords(q, [String(s.id)], (r) => (r.end_reason === 'death' && !theirs(r.end_date) ? { ...r, ...NO_END } : r), ctx, 'partnership');
    }
  }
  // a step-parent is one by a marriage to a parent, and says both
  if (field === 'spouses') await removeSteps(q, 'parent_id = $1 OR via_parent_id = $1', id, ctx);
  if (field === 'parents') await removeSteps(q, 'child_id = $1', id, ctx);
  if (field === 'lived' || field === 'timeline') {
    // hidden with the field were the lines and homes added on the site too
    const lines = (await q.query<Row>('SELECT id, origin, kind FROM fh.event WHERE person_id = $1', [id])).filter((e) => lineField(e) === field).map((e) => String(e.id));
    for (const line of lines) {
      gone.add(`line:${line}`);
      await q.execute('DELETE FROM fh.citation WHERE event_id = $1', [line]);
      await q.execute('DELETE FROM fh.event WHERE id = $1', [line]);
    }
    await scrubRows(q, ['event'], id, (v) => v.person_id === id && lineField(v) === field, ctx);
  }
  if (joinedBefore) {
    // whoever was joined to the root children by these links alone is nothing to them now
    const now = await joinedNow(q);
    const lost = [...joinedBefore].filter((x) => !now.has(x));
    const apart = lost.length ? [...(await loadPeopleFull(q, lost)).people.values()].map((p) => structuredClone(p)) : [];
    apart.forEach(forgetPlace);
    const places = new Plan();
    await planPeople(q, places, apart, { log: false, siteEdit: { by: ctx.by, at, keepValues: false } });
    await places.applyIn(q, { actor: ctx.actor, nowMs: ctx.nowMs });
  }
  // what was said to support it, and the values that rival it
  await q.execute('DELETE FROM fh.citation WHERE person_id = $1 AND field = $2', [id, field]);
  if (story) await q.execute("UPDATE fh.citation SET note = NULL WHERE person_id = $1 AND field = 'narrative'", [id]);
  for (const a of (await q.query<Row>("SELECT id, field FROM fh.alternate_fact WHERE subject_table = 'person' AND subject_id = $1", [id])).filter((x) => alternateField(x.field) === field)) await q.execute('DELETE FROM fh.alternate_fact WHERE id = $1', [a.id]);
  await scrubRows(q, ['alternate_fact'], id, (v) => v.subject === id && alternateField(v.field) === field, ctx);

  // --- what was kept of it ---
  await rewriteRecords(q, [id], empty, ctx);
  await blankChanges(q, gone, id, ctx);
  // nothing is left for the mark to hide
  await q.execute('DELETE FROM fh.hidden_field WHERE person_id = $1 AND field = $2', [id, field]);
  return true;
}

const joinedNow = async (q: Queryable): Promise<Set<string>> =>
  joinedTo((await q.query<{ id: string }>('SELECT id FROM fh.person WHERE generation = 0')).map((r) => r.id), await q.query<Row>('SELECT child_id, parent_id, kind, grade, origin FROM fh.parent_link'), await q.query<Row>('SELECT person_a_id, person_b_id, grade FROM fh.partnership'));

/** Step links that name the marriage they come from: the research's go, one recorded on the site stays without it. */
async function removeSteps(q: Queryable, where: string, id: string, ctx: RemovalContext): Promise<void> {
  const rows = await q.query<Row>(`SELECT child_id, parent_id, kind, origin FROM fh.parent_link WHERE via_parent_id IS NOT NULL AND (${where})`, [id]);
  for (const l of rows) {
    const ends = [l.child_id, l.parent_id];
    if (l.kind === 'step' && l.origin !== 'site') {
      await q.execute('DELETE FROM fh.citation WHERE child_id = $1 AND parent_id = $2', ends);
      await q.execute('DELETE FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2', ends);
    } else await q.execute('UPDATE fh.parent_link SET via_parent_id = NULL WHERE child_id = $1 AND parent_id = $2', ends);
  }
  const gone = new Set(rows.map((l) => `${String(l.child_id)} ${String(l.parent_id)}`));
  await scrubRows(q, ['parent_link'], id, (v) => gone.has(`${String(v.child_id)} ${String(v.parent_id)}`) && isPlainObject(v) && typeof v.via_parent_id === 'string', ctx);
  for (const child of new Set(rows.map((l) => String(l.child_id)))) await rewriteRecords(q, [child], (r) => (Array.isArray(r.steps) ? { ...r, steps: r.steps.filter((s) => !isPlainObject(s) || !s.via || !gone.has(`${child} ${String(s.id)}`)) } : r), ctx);
}

// ---------------------------------------------------------------------------------------------
// one line of a life
// ---------------------------------------------------------------------------------------------

/** Null when there is no such line. `like`: what the audit entry keeps of a milestone, so that the import knows it again in other words. */
export async function removeEvent(q: Queryable, id: string, ctx: RemovalContext): Promise<{ like?: string } | null> {
  const e = (await q.query<Row>('SELECT id, person_id, origin, kind, title, year, date_text, text, place_text FROM fh.event WHERE id = $1', [id]))[0];
  if (!e) return null;
  const personId = String(e.person_id);
  const line: Line = e.origin === 'lived' ? { said: String(e.place_text ?? '') } : { said: String(e.text ?? ''), date: String(e.date_text ?? '') };
  if ((e.origin === 'timeline' || e.origin === 'lived') && (await removeRecordLine(q, personId, e.origin, line, ctx))) {
    // such a line is known by its place in the list, which others have had: what was kept of it is found by its words
    const key = e.origin;
    const lines = key === 'timeline' ? await wordingsOf(q, personId, line) : [line];
    await rewriteRecords(q, [personId], (r) => lines.reduce((x, l) => withoutLine(x, key, l), r), ctx);
    const words = lines.map((l) => l.said).filter(Boolean);
    const rivals = await q.query<Row>("SELECT id, field, value_text, preferred_text FROM fh.alternate_fact WHERE subject_table = 'person' AND subject_id = $1", [personId]);
    const tells = rivals.filter((a) => a.field === key && words.some((said) => [a.value_text, a.preferred_text].some((v) => typeof v === 'string' && v.includes(said)))).map((a) => String(a.id));
    for (const a of tells) await q.execute('DELETE FROM fh.alternate_fact WHERE id = $1', [a]);
    await scrubLog(q, 'alternate_fact', tells, ctx);
    await blankChanges(q, new Set(), personId, ctx, { also: (r) => r.person_id === personId && touchesOf(r).some((k) => k.startsWith('line:')) && words.some((said) => JSON.stringify(r.proposed).includes(JSON.stringify(said).slice(1, -1))) });
    return {};
  }
  // a home of the research's that was changed on the site became this line: its earlier words are this one's too
  for (const r of await q.query<Row>("SELECT * FROM fh.suggestion WHERE person_id = $1 AND kind = 'profile' AND (proposed #>> '{}') LIKE $2", [personId, holding(id)])) {
    const shown = isPlainObject(r.proposed) && isPlainObject(r.proposed.applied) && isPlainObject(r.proposed.applied.shown) ? r.proposed.applied.shown.before : null;
    if (isPlainObject(shown) && shown.type === 'home' && typeof shown.place === 'string' && touchesOf(r).includes(`line:${id}`)) await rewriteRecords(q, [personId], (x) => withoutLine(x, 'lived', { said: shown.place as string }), ctx);
  }
  await q.execute('DELETE FROM fh.citation WHERE event_id = $1', [id]);
  await q.execute('DELETE FROM fh.event WHERE id = $1', [id]);
  await scrubLog(q, 'event', await earlierIds(q, id), ctx);
  await scrubRows(q, ['citation'], id, (v) => v.event_id === id, ctx);
  await blankChanges(q, new Set([`line:${id}`]), id, ctx);
  const like = e.origin === 'milestone' ? likeOf('milestone', e) : undefined;
  return like ? { like } : {};
}

/** A line of the record's own as it is written: a line of the timeline has a date, a home has none. */
interface Line {
  said: string;
  date?: string;
}
const isLine = (t: unknown, l: Line): boolean => isPlainObject(t) && t.t === l.said && (t.d ?? '') === (l.date ?? '');

/** A line of the timeline as it is now, and as it was before each time it was changed: the entry that changed it has both, in one place of the list. */
async function wordingsOf(q: Queryable, personId: string, line: Line): Promise<Line[]> {
  const out = [line];
  const lines = (v: unknown): unknown[] => (isPlainObject(v) && Array.isArray(v.timeline) ? v.timeline : []);
  for (const e of await q.query<Entry>(`${ENTRY} WHERE table_name = 'person' AND row_id = $1 AND before IS NOT NULL AND after IS NOT NULL ORDER BY id DESC`, [personId])) {
    const [was, now] = [lines(e.before), lines(e.after)];
    const at = now.findIndex((t) => out.some((l) => isLine(t, l)));
    const old = was[at];
    if (at < 0 || was.length !== now.length || !isPlainObject(old) || typeof old.t !== 'string') continue;
    const earlier: Line = { said: old.t, date: typeof old.d === 'string' ? old.d : '' };
    if (!now.some((t) => isLine(t, earlier))) out.push(earlier);
  }
  return out;
}

/** An entry of My story changed while it waited was sent again under a new id (core/story.ts): the ids it had before, and this one. */
async function earlierIds(q: Queryable, id: string): Promise<string[]> {
  const ids = [id];
  for (let at = 0; at < ids.length; at++) {
    const made = (await q.query<Row>("SELECT at, account_id FROM fh.change_log WHERE table_name = 'event' AND row_id = $1 AND action = 'create' ORDER BY id LIMIT 1", [ids[at]]))[0];
    if (!made) continue;
    // one request takes the old one out and puts the new one in
    for (const e of await q.query<Row>("SELECT row_id FROM fh.change_log WHERE table_name = 'event' AND action = 'delete' AND at = $1 AND account_id = $2", [made.at, made.account_id])) if (!ids.includes(String(e.row_id))) ids.push(String(e.row_id));
  }
  return ids;
}

/** A record without one line of its timeline or one of its homes. */
function withoutLine(r: Record<string, unknown>, key: 'timeline' | 'lived', line: Line): Record<string, unknown> {
  const left = key === 'timeline' ? (Array.isArray(r.timeline) ? r.timeline.filter((t) => !isLine(t, line)) : []) : livedPlaces(r.lived).filter((h) => h !== line.said);
  const { [key]: was, ...rest } = r;
  if (was === undefined || left.length === (Array.isArray(was) ? was : livedPlaces(was)).length) return r;
  return left.length ? { ...rest, [key]: key === 'timeline' ? left : left.join(' → ') } : rest;
}

/** Takes the line out of the person's own record, marked so that the import keeps the list as it is here. False: the record does not have it. */
async function removeRecordLine(q: Queryable, personId: string, key: 'timeline' | 'lived', line: Line, ctx: RemovalContext): Promise<boolean> {
  const person = (await loadPeopleFull(q, [personId])).people.get(personId);
  if (!person) return false;
  const next = withoutLine(structuredClone(person) as unknown as Record<string, unknown>, key, line) as unknown as Person;
  if (JSON.stringify(next) === JSON.stringify(person)) return false;
  const plan = new Plan();
  await planPeople(q, plan, [next], { log: false, siteEdit: { by: ctx.by, at: isoOf(ctx), keepValues: false } });
  await plan.applyIn(q, { actor: ctx.actor, nowMs: ctx.nowMs });
  return true;
}

// ---------------------------------------------------------------------------------------------
// a person, a picture, a journey
// ---------------------------------------------------------------------------------------------

/** The columns, and the written forms of them, by which a row is about someone. */
const ABOUT = ['person', 'person_id', 'subject', 'subject_id', 'child_id', 'parent_id', 'person_a_id', 'person_b_id'] as const;

/** Every row about them, and what is kept of them elsewhere. Returns how many rows of each kind went. */
export async function removePerson(q: Queryable, id: string, ctx: RemovalContext): Promise<Record<string, number>> {
  const plan = new Plan();
  const counts = await planDeletePerson(q, plan, id);
  await blankChanges(q, new Set([`person:${id}`]), id, ctx, { drop: new Set([id]) });
  await plan.applyIn(q, { actor: ctx.actor, nowMs: ctx.nowMs });
  for (const table of ['person', 'person-names', 'person-profile']) await scrubLog(q, table, [id], ctx);
  const ids = new Set([id]);
  for (const e of await q.query<Entry>(`${ENTRY} WHERE (before #>> '{}') LIKE $1 OR (after #>> '{}') LIKE $1 OR (detail #>> '{}') LIKE $1`, [holding(id)])) {
    if ([e.before, e.after].some((v) => isPlainObject(v) && ABOUT.some((k) => v[k] === id))) await blankEntries(q, [e], ctx);
    else await q.execute('UPDATE fh.change_log SET before = $2, after = $3, detail = $4, updated_at = $5 WHERE id = $1', [e.id, dropIds(e.before, ids) ?? null, dropIds(e.after, ids) ?? null, dropIds(plainDetail(e.detail), ids) ?? null, isoOf(ctx)]);
  }
  return counts;
}

/** What is kept of a picture besides its row and its files: its tags' entries, and the changes that brought or described it. */
export async function forgetPicture(q: Queryable, id: string, ctx: RemovalContext): Promise<void> {
  await scrubLog(q, 'media', [id], ctx);
  await scrubRows(q, ['media_person'], id, (v) => v.media_id === id, ctx);
  await q.execute('UPDATE fh.source SET media_id = NULL WHERE media_id = $1', [id]);
  await blankChanges(q, new Set([`media:${id}`]), id, ctx, { drop: new Set([id]) });
}

export async function forgetJourney(q: Queryable, id: string, ctx: RemovalContext): Promise<void> {
  await scrubLog(q, 'journey', [id], ctx);
  await blankChanges(q, new Set([`journey:${id}`]), id, ctx);
}
