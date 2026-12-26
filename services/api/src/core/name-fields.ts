/**
 * The name parts as fields of a page's `fields` change (core/profile-changes.ts): how they are read,
 * what display name they make, and how they read in words. Pure.
 */
import type { NamePartsIn } from '../db/name-parts';
import type { NamePart, NameParts } from './name-parts';
import { NAME_PARTS, composeName, parseName } from './name-parts';
import { asText } from './validate';

export const NAME_MAX = 200;
const LIMITS: Record<NamePart, number> = { given: 120, surname: 100, suffix: 40, nickname: 80 };
const WORDS: Record<NamePart, string> = { given: 'given names', surname: 'surname', suffix: 'suffix', nickname: 'nickname' };

/** The parts a `fields` change may carry. */
export type NameFields = Partial<Record<NamePart, string | null>>;

/** What the page holds of a person's name. */
export interface NameNow {
  name: string;
  birthSurname: string | null;
  /** The surname at birth derived from a parent, when none is recorded. */
  derivedBirth?: string | null;
  parts: NameParts;
}

export const isNameKey = (k: string): boolean => k === 'name' || (NAME_PARTS as readonly string[]).includes(k);

/** Reads the parts sent: plain text, `null` (or '') empties. `invalid` throws. */
export function readNameFields(f: Record<string, unknown>, invalid: (message: string) => never): NameFields {
  const out: NameFields = {};
  for (const k of NAME_PARTS) {
    if (!(k in f)) continue;
    const v = f[k];
    const t = v === null ? '' : asText(v, { max: LIMITS[k], noAngles: true });
    if (t === null) invalid(`${k} must be plain text of at most ${LIMITS[k]} characters, without < or >.`);
    out[k] = (k === 'nickname' ? (t as string).replace(/^["“]+|["”]+$/g, '').trim() : t) || null;
  }
  return out;
}

const sentParts = (f: NameFields): Partial<NameParts> => Object.fromEntries(NAME_PARTS.filter((k) => f[k] !== undefined).map((k) => [k, f[k]]));

/** The display name once these parts are changed: the name as it is when they would put it together the same way. */
export function nameWith(now: NameNow, sent: NameFields): string {
  const said = parseName(now.name, now.birthSurname ?? now.derivedBirth);
  const base = { ...now.parts, prefix: said.prefix, inner: said.inner, maiden: said.maiden };
  const next = composeName({ ...base, ...sentParts(sent) });
  return next === composeName(base) ? now.name : next;
}

/**
 * What a change does to names beside the record: the parts the site gives (kept by the import where
 * the name does not say them), a birth surname changing with them, and, when no `name` is sent, the
 * display name they make. `todo`: the fields that differ from the page. Null: no name is touched.
 */
export function nameChange(now: NameNow, fields: NameFields & { name?: string; birthSurname?: string | null }, todo: readonly string[]): { parts: NamePartsIn; name?: string } | null {
  const named = todo.some(isNameKey);
  if (!named && !todo.includes('birthSurname')) return null;
  const birth = todo.includes('birthSurname') ? { birthSurname: fields.birthSurname ?? null } : {};
  if (!named) return { parts: birth };
  // a name typed whole: only the parts sent with it are kept, the others are read from it
  if (fields.name !== undefined) return { parts: { ...birth, set: sentParts(fields) } };
  // a name made of parts: all of them are what it was made of, the ones not sent included
  const parts: NamePartsIn = { ...birth, set: { ...now.parts, ...sentParts(fields) } };
  const name = nameWith(now, fields);
  return name === now.name ? { parts } : { parts, name };
}

/** "Name: Abel James Alder (given names: Abel James; surname: Alder)", or null when the change carries no part. */
export function namePartsSummary(fields: NameFields & { name?: string }, now: NameNow | undefined): string | null {
  const sent = NAME_PARTS.filter((k) => fields[k] !== undefined);
  if (!sent.length) return null;
  const name = fields.name ?? (now ? nameWith(now, fields) : composeName(sentParts(fields)));
  return `Name: ${name} (${sent.map((k) => (fields[k] ? `${WORDS[k]}: ${fields[k]}` : `${WORDS[k]} removed`)).join('; ')})`;
}
