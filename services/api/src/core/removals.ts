/**
 * What takes something out of the record, and what only a person on the site may let into it.
 *
 * The owner's rule: a removal always waits for an administrator, and a picture always needs one to look at
 * it. Through an assistant that holds even with the administrator's own rights lent to it: an assistant may
 * ask for either and may turn one down, but never keeps one (`needs_person`).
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
  // a story that brings new pictures with it (core/story-pictures.ts)
  const pictures = x.kind === 'story' && isPlainObject(x.proposed) ? x.proposed.pictures : undefined;
  return x.kind === 'photo' || read(x).op?.op === 'picture-add' || (Array.isArray(pictures) && pictures.length > 0);
}

/** Whether only a person on the site may keep a suggestion: a removal (emptying anything counts here), or a picture. */
export function needsPerson(row: RowLike): boolean {
  const { op } = read(row);
  return isRemoval(row) || isPicture(row) || (op !== null && opRemoves(op, true));
}
