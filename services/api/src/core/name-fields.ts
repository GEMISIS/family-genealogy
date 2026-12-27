/**
 * The name parts as fields of a page's `fields` change (core/profile-changes.ts): how they are read,
 * what display name they make, and how they read in words. Pure.
 */
import type { NamePartsIn } from '../db/name-parts';
import type { AnyNamePart, NameParts } from './name-parts';
import { ALL_NAME_PARTS, NAME_PARTS, composeName, holdsWords, parseName, sameName, splitGiven, wordsBefore } from './name-parts';
import { asText } from './validate';

export const NAME_MAX = 200;
const LIMITS: Record<AnyNamePart, number> = { given: 120, middle: 120, surname: 100, suffix: 40, nickname: 80, birthMiddle: 120 };
const WORDS: Record<AnyNamePart, string> = { given: 'first name', middle: 'middle names', surname: 'surname', suffix: 'suffix', nickname: 'nickname', birthMiddle: 'middle names at birth' };

/** The parts a `fields` change may carry. */
export type NameFields = Partial<Record<AnyNamePart, string | null>>;

/** What the page holds of a person's name. */
export interface NameNow {
  name: string;
  birthSurname: string | null;
  /** The surname at birth derived from a parent, when none is recorded. */
  derivedBirth?: string | null;
  parts: NameParts;
}

/** What the display name is, or is made of. The middle names and the surname at birth are not: they follow the rule of a birth surname. */
export const isNameKey = (k: string): boolean => k === 'name' || (NAME_PARTS as readonly string[]).includes(k);
/** What says who someone was at birth; decided with the name when one change holds both. */
export const isBirthNameKey = (k: string): boolean => k === 'birthSurname' || k === 'birthMiddle';

/** Reads the parts sent: plain text, `null` (or '') empties. `invalid` throws. */
export function readNameFields(f: Record<string, unknown>, invalid: (message: string) => never): NameFields {
  const out: NameFields = {};
  for (const k of ALL_NAME_PARTS) {
    if (!(k in f)) continue;
    const v = f[k];
    const t = v === null ? '' : asText(v, { max: LIMITS[k], noAngles: true });
    if (t === null) invalid(`${k} must be plain text of at most ${LIMITS[k]} characters, without < or >.`);
    out[k] = (k === 'nickname' ? (t as string).replace(/^["“]+|["”]+$/g, '').trim() : t) || null;
  }
  return out;
}

const sentParts = (f: NameFields): Partial<NameParts> => Object.fromEntries(ALL_NAME_PARTS.filter((k) => f[k] !== undefined).map((k) => [k, f[k]]));

/** The parts a change sends, where the middle names were moved by hand into the first name ("Mary" to "Mary Ann", beside "Ann"): they are not said twice. */
function settled(now: NameNow, fields: NameFields): Partial<NameParts> {
  const sent = sentParts(fields);
  return sent.given && sent.middle === undefined && now.parts.middle && wordsBefore(sent.given, now.parts.middle) ? { ...sent, middle: null } : sent;
}

/**
 * A change written against the page as it was before first and middle names were told apart (one that
 * has waited since, or an old browser tab): its `was.given` holds all the given names, and so does its
 * `given`. It is read as a change of both. Any other change is returned as it is.
 */
export function readOldGiven<F extends NameFields & { name?: string }>(now: NameNow, fields: F, was: Record<string, unknown>): { fields: F; was: Record<string, unknown> } {
  const { given, middle } = now.parts;
  if (fields.given === undefined || fields.middle !== undefined || fields.name !== undefined || !middle || typeof was.given !== 'string') return { fields, was };
  const { inner } = parseName(now.name, now.birthSurname ?? now.derivedBirth);
  const before = inner ? wordsBefore(middle, inner) : undefined;
  const all = [given, before === undefined ? middle : before].filter(Boolean).join(' ');
  if (sameName(was.given, given) || !sameName(was.given, all)) return { fields, was };
  const said = splitGiven(fields.given);
  const kept = before !== undefined && !holdsWords(fields.given, inner) ? inner : null;
  return { fields: { ...fields, given: said.given, middle: [said.middle, kept].filter(Boolean).join(' ') || null }, was: { ...was, given, middle } };
}

/** The display name once these parts are changed: the name as it is when they would put it together the same way. */
export function nameWith(now: NameNow, sent: NameFields): string {
  const birth = now.birthSurname ?? now.derivedBirth;
  const said = parseName(now.name, birth);
  const base = { ...now.parts, prefix: said.prefix, inner: said.inner, maiden: said.maiden };
  const parts = { ...base, ...settled(now, sent) };
  // the surname at birth inside the name goes where the middle names that held it no longer do, and is known for one where they now do
  if (said.inner && holdsWords(now.parts.middle, said.inner) && !holdsWords(parts.middle, said.inner)) parts.inner = null;
  else if (!said.inner && birth && wordsBefore(parts.middle, birth) !== undefined) parts.inner = birth;
  const next = composeName(parts);
  return next === composeName(base) ? now.name : next;
}

/**
 * What a change does to names beside the record: the parts the site gives (kept by the import where
 * the name does not say them), a birth surname changing with them, and, when no `name` is sent, the
 * display name they make. `todo`: the fields that differ from the page. Null: no name is touched.
 * The middle names at birth the page shows are kept through a change of the name in use now: they were
 * read from it, and it no longer says them ("Mary Ann Sedge Rowan" becoming "Mary Sedge Rowan").
 */
export function nameChange(now: NameNow, fields: NameFields & { name?: string; birthSurname?: string | null }, todo: readonly string[]): { parts: NamePartsIn; name?: string } | null {
  const named = todo.some(isNameKey);
  if (!named && !todo.some(isBirthNameKey)) return null;
  const birth = todo.includes('birthSurname') ? { birthSurname: fields.birthSurname ?? null } : {};
  if (!named) return { parts: { ...birth, ...(todo.includes('birthMiddle') ? { set: { birthMiddle: fields.birthMiddle ?? null } } : {}) } };
  const { birthMiddle, ...current } = now.parts;
  const name = fields.name ?? nameWith(now, fields);
  // without a surname at birth (one derived goes with the word in the name) they would say nothing
  const born = now.birthSurname !== null || holdsWords(name, now.derivedBirth);
  const kept = birthMiddle && born && !todo.includes('birthSurname') ? { birthMiddle } : {};
  // a name typed whole: only the parts sent with it are kept, the others are read from it
  if (fields.name !== undefined) return { parts: { ...birth, set: { ...kept, ...sentParts(fields) } } };
  // a name made of parts: all of them are what it was made of, the ones not sent included
  const parts: NamePartsIn = { ...birth, set: { ...kept, ...current, ...settled(now, fields) } };
  return name === now.name ? { parts } : { parts, name };
}

/** "Name: Abel James Alder (first name: Abel; middle names: James; surname: Alder)", or null when the change carries no part of the name in use now. */
export function namePartsSummary(fields: NameFields & { name?: string }, now: NameNow | undefined): string | null {
  const sent = NAME_PARTS.filter((k) => fields[k] !== undefined);
  if (!sent.length) return null;
  const name = fields.name ?? (now ? nameWith(now, fields) : composeName(sentParts(fields)));
  return `Name: ${name} (${sent.map((k) => (fields[k] ? `${WORDS[k]}: ${fields[k]}` : `${WORDS[k]} removed`)).join('; ')})`;
}
