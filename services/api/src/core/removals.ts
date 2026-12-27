/**
 * What takes something out of the record, and what only a person on the site may let into it.
 *
 * The owner's rule: a removal always waits for an administrator, and a picture always needs one to look at
 * it. Through an assistant that holds even with the administrator's own rights lent to it: an assistant may
 * ask for either and may turn one down, but never keeps one (`needs_person`).
 *
 * The words of a life story are text: taking a line that shows a picture, a card or a source mark out of it
 * is an edit of the text, for the picture and the source stay in the record. Emptying it is a removal.
 */
import { LIFE_REMOVALS } from './profile-life';
import type { ProfileFields, ProfileOp } from './profile-changes';
import { isPlainObject } from './validate';

const REMOVALS: ReadonlySet<string> = new Set(['name-remove', 'life-remove', 'paragraph-remove', 'connection-remove', ...LIFE_REMOVALS]);
const PART_KEYS: ReadonlySet<string> = new Set(['born', 'died', 'buried']);
const empty = (v: unknown): boolean => v === undefined || v === null || v === '';

/**
 * Whether a `fields` change empties something. `was` says what the page showed; a value it does not mention
 * counts as there. `whatever`: emptying counts even where the page was empty when the change was sent.
 */
function empties(fields: ProfileFields, was: Record<string, unknown>, whatever: boolean): boolean {
  for (const [k, v] of Object.entries(fields)) {
    // "no longer living" is a report about someone, not a value taken away
    if (k === 'living') continue;
    if (PART_KEYS.has(k)) {
      const before = isPlainObject(was[k]) ? (was[k] as Record<string, unknown>) : null;
      for (const part of ['d', 'p', 'u']) if (isPlainObject(v) && part in v && empty(v[part]) && (whatever || !(k in was) || !empty(before?.[part]))) return true;
      continue;
    }
    // sex U is "not recorded"
    const gone = k === 'sex' ? v === 'U' : empty(v);
    if (gone && (whatever || !(k in was) || !(empty(was[k]) || (k === 'sex' && was[k] === 'U')))) return true;
  }
  return false;
}

function opRemoves(op: ProfileOp, whatever: boolean): boolean {
  if (REMOVALS.has(op.op)) return true;
  if (op.op === 'fields') return empties(op.fields, isPlainObject(op.was) ? op.was : {}, whatever);
  // a journey sent back without one of its travellers takes them off it
  if (op.op === 'journey-edit' && Array.isArray(op.journey.people)) {
    const ids = new Set(op.journey.people.map((p) => (isPlainObject(p) ? p.id : null)));
    return !Array.isArray(op.was.people) || op.was.people.some((p) => isPlainObject(p) && !ids.has(p.id));
  }
  return false;
}

/** Whether a value says something. "unknown" and "none-recorded" are how the record says that it has nothing (a date so written is kept as none). */
const there = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : isPlainObject(v) ? Object.values(v).some(there) : !empty(v) && !(typeof v === 'string' && /^\s*(?:unknown|none-recorded)?\s*$/i.test(v)));
/** Whether a value sent as null or empty takes away one the page showed (`was` without the key: it counts as there). */
const blanks = (sent: Record<string, unknown>, was: Record<string, unknown>): boolean => Object.entries(sent).some(([k, v]) => v !== undefined && !there(v) && (!(k in was) || there(was[k])));

type Entry = Record<string, unknown>;
const entries = (v: unknown): Entry[] => (Array.isArray(v) ? v.filter(isPlainObject) : []);
const placeOf = (stop: Entry): string => String((isPlainObject(stop.place) ? (stop.place.place ?? stop.place.name) : stop.place) ?? '').trim().toLowerCase();

/**
 * Whether a journey's stops, sent whole, lack one there was or a part of one (its date, its note). The same stop is
 * the one at the same place, else, for a place that is corrected, the one that stands where it stood.
 */
function stopsLose(was: unknown, sent: unknown): boolean {
  if (!Array.isArray(was)) return true;
  const now = entries(sent);
  const free = new Set(now);
  return entries(was).some((old, i) => {
    const same = [...free].find((s) => placeOf(s) === placeOf(old)) ?? (free.has(now[i] as Entry) ? now[i] : undefined);
    if (!same) return true;
    free.delete(same);
    return Object.keys(old).some((k) => there(old[k]) && !there(same[k]));
  });
}

/** Whether a traveller's entry is sent with a part of it empty (what an entry does not name stays; a traveller left out is a removal). */
function travellersLose(was: unknown, sent: unknown): boolean {
  if (!Array.isArray(was)) return true;
  const before = new Map(entries(was).map((p) => [p.id, p]));
  return entries(sent).some((p) => Object.keys(p).some((k) => !there(p[k]) && there(before.get(p.id)?.[k])));
}

/**
 * Whether an edit of one entry (a line of the life, a link, a journey, a picture, a service record, a battle)
 * empties a part of it, or whether a change marks someone or something as rejected: the entry stays, so it is
 * not shown as a removal (`isRemoval`), but something goes from the record all the same, and through an
 * assistant that waits for a person.
 *
 * It goes by `was`, which the sender may have left out or made up: where the answer decides anything, `op` is the
 * change as the record has it (core/profile-changes.ts `asOnRecord`). An edit without `was` counts as emptying.
 */
export function emptiesPart(op: ProfileOp): boolean {
  switch (op.op) {
    case 'fields':
      return op.fields.status === 'rejected';
    case 'life-edit': {
      // a line is sent whole: what is left out is emptied, but for what an edit keeps unless it is named
      if (!isPlainObject(op.was)) return true;
      const { was, item } = op;
      if (blanks({ ...('outcome' in item ? { outcome: item.outcome } : {}), ...('detail' in item ? { detail: item.detail } : {}), ...('sector' in item ? { sector: item.sector } : {}) }, was)) return true;
      const home = item.type === 'home';
      const years = item.fromYear !== undefined || item.toYear !== undefined;
      return (home ? (['fromYear', 'toYear', 'date', 'text'] as const) : (['date', 'end', 'place', 'text', 'organization'] as const)).some((k) => {
        if (k === 'date' && home && years) return false;
        // of a line that is one sentence, the page gives it as the title and the text
        if (k === 'text' && was.text === was.title) return false;
        return there(was[k]) && !there(item[k]);
      });
    }
    case 'connection-edit':
      return (['start', 'end'] as const).some((k) => op[k] !== undefined && blanks(op[k] as Record<string, unknown>, isPlainObject(op.was[k]) ? (op.was[k] as Record<string, unknown>) : k in op.was ? { d: null, p: null, reason: null } : {}));
    case 'picture-edit':
      return blanks(op.picture as Record<string, unknown>, op.was);
    case 'service-edit':
      return blanks(op.service as Record<string, unknown>, op.was);
    case 'battle-edit':
      return op.battle.grade === 'rejected' || blanks(op.battle as Record<string, unknown>, op.was);
    case 'journey-edit':
      return op.journey.grade === 'rejected' || blanks(op.journey, op.was) || (Array.isArray(op.journey.stops) && stopsLose(op.was.stops, op.journey.stops)) || (Array.isArray(op.journey.people) && travellersLose(op.was.people, op.journey.people));
    default:
      return false;
  }
}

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

/** Whether a change (an op, or a stored suggestion of any kind) takes something out of the record. */
export function isRemoval(x: ProfileOp | RowLike): boolean {
  if ('op' in x) return opRemoves(x, false);
  const { op, tag } = read(x);
  return op ? opRemoves(op, false) : tag === 'remove' || tag === 'replace';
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
  return isPlainObject(sent) && !empty(sent.id);
}

/**
 * Whether only a person on the site may keep a suggestion: a removal (emptying anything counts here), a record sent
 * to replace one, a picture, or a story (a new one or a new version: what the whole family reads is published by
 * a person who has read it; an idea for a story is not a story and may be accepted).
 *
 * `row` is the suggestion as the record has it: core/suggestions.ts `decide` puts what an entry really holds in the
 * place of what the sender said it held, and looks whether a record of the same key is there.
 */
export function needsPerson(row: RowLike): boolean {
  if (row.kind === 'story') return true;
  const { op } = read(row);
  return isRemoval(row) || isPicture(row) || replaces(row) || (op !== null && (opRemoves(op, true) || emptiesPart(op)));
}
