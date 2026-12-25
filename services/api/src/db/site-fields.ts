/**
 * Fields of a person's record changed on the site, marked so that the import keeps them.
 *
 * A person record (core/types.ts `Person`) is read here as a flat list of fields: each top-level
 * value is one field (`name`, `sex`, `summary`, `timeline`, …), except born, died and buried, whose
 * parts are fields of their own (`born.d`, `born.p`, `born.cc`, …), so that a date set on the site
 * and a place the research corrects later can both stand. The lists that are rows of their own
 * (parents, spouses, sources, step and adoptive links, pictures) are not fields: their rows carry
 * `origin = 'site'` instead (db/people-writer.ts).
 *
 * The marks are kept on the person row, `fh.person.site_fields`:
 * `{"born.d": {"at": "<ISO time>", "by": "<account>", "was": <the record's value before>}, …}`.
 * `was` is null when the field was empty; it is left out when the value must not be kept (an
 * administrator removed it for good).
 */
import type { Person } from '../core/types';
import { canonical } from './records';

export interface SiteMark {
  at: string | null;
  by: string | null;
  /** What the record held before the site changed it (null: nothing). Absent: not kept. */
  was?: unknown;
}

export type SiteMarks = Record<string, SiteMark>;

/** Lists that are rows of their own, and what belongs to the reader or the picture rows. */
const NOT_FIELDS = new Set(['id', 'parents', 'leadParents', 'adoptive', 'steps', 'spouses', 'src', 'media', 'photo', 'overlay']);
const PARTS = new Set(['born', 'died', 'buried']);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The record's fields, flat (see above). An empty field is left out. */
export function fieldValues(p: Person): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [k, v] of Object.entries(p as unknown as Record<string, unknown>)) {
    if (NOT_FIELDS.has(k) || v === undefined || v === null) continue;
    if (PARTS.has(k) && isObject(v)) {
      for (const [part, x] of Object.entries(v)) if (x !== undefined && x !== null) out.set(`${k}.${part}`, x);
    } else out.set(k, v);
  }
  return out;
}

/** One field's value (undefined: empty). */
export function fieldValue(p: Person, key: string): unknown {
  const r = p as unknown as Record<string, unknown>;
  const dot = key.indexOf('.');
  if (dot < 0) return r[key] ?? undefined;
  const part = r[key.slice(0, dot)];
  return isObject(part) ? (part[key.slice(dot + 1)] ?? undefined) : undefined;
}

/** Sets one field of a record in place (undefined or null empties it; an empty born/died/buried goes). */
export function setFieldValue(p: Person, key: string, value: unknown): void {
  const r = p as unknown as Record<string, unknown>;
  const dot = key.indexOf('.');
  const empty = value === undefined || value === null;
  if (dot < 0) {
    if (empty) delete r[key];
    else r[key] = value;
    return;
  }
  const head = key.slice(0, dot);
  const part = { ...(isObject(r[head]) ? r[head] : {}) };
  if (empty) delete part[key.slice(dot + 1)];
  else part[key.slice(dot + 1)] = value;
  if (Object.keys(part).length) r[head] = part;
  else delete r[head];
}

export const sameValue = (a: unknown, b: unknown): boolean => canonical(a ?? null) === canonical(b ?? null);

/** The marks stored on a row, read defensively. */
export function marksOf(v: unknown): SiteMarks {
  if (!isObject(v)) return {};
  const out: SiteMarks = {};
  for (const [k, m] of Object.entries(v)) if (isObject(m)) out[k] = m as unknown as SiteMark;
  return out;
}

/**
 * The marks after a record changed on the site from `before` to `after`. A field changed for the
 * first time is marked with its earlier value; one marked already keeps the value the record had
 * before the first change; a field put back to that value loses its mark.
 */
export function nextMarks(stored: SiteMarks, before: Person, after: Person, by: { at: string | null; by: string | null; keepValues?: boolean }): SiteMarks {
  const out: SiteMarks = { ...stored };
  const a = fieldValues(before);
  const b = fieldValues(after);
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const was = a.get(key);
    const now = b.get(key);
    if (sameValue(was, now)) continue;
    const mark = out[key];
    if (mark) {
      if ('was' in mark && sameValue(mark.was, now)) delete out[key];
      else out[key] = { ...mark, at: by.at, by: by.by, ...(by.keepValues === false ? { was: undefined } : {}) };
      if (out[key] && out[key].was === undefined) delete out[key].was;
    } else {
      out[key] = by.keepValues === false ? { at: by.at, by: by.by } : { at: by.at, by: by.by, was: was ?? null };
    }
  }
  return out;
}

/** The name an alternate fact (fh.alternate_fact.field) gives a field of the record. */
export const ALTERNATE_FIELD: Record<string, string> = { 'born.d': 'birth_date', 'born.p': 'birth_place', 'died.d': 'death_date', 'died.p': 'death_place', 'buried.p': 'burial_place', name: 'name', sex: 'sex' };
