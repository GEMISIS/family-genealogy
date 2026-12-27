/**
 * Whether two records of the research's structured file are the same one in other words. Such a record has no id of
 * its own: it is known by a hash of what it says (db/facts.ts), so one that is reworded is another record. It is taken
 * for the same when it is the same person's, with the same title, or of the same kind and year.
 *
 * What is hidden stays hidden by this rule while its row is there to compare with (db/structured.ts). Of what was
 * removed for good nothing is there: the audit entry keeps a `like`, the same comparison as salted hashes, so that the
 * import knows the thing again and none of its words are kept. (A hash of a kind and a year can be found by trying
 * every year; it is in the change log alone, and no list gives it out.)
 */
import { randomBytes } from 'node:crypto';
import { fold } from '../core/tree';
import type { FactType } from './facts';
import { sha256 } from './records';
import type { Row } from './types';

/** The kinds that are compared: those whose rows an administrator can hide or remove one by one. */
export const LIKENED: readonly FactType[] = ['milestone', 'occupation', 'enslaved'];

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** What a record is the same by, each written alike however it was spelt: two records with one of these in common are the same. */
function likenesses(type: FactType, row: Row): string[] {
  const person = str(row.person_id) || str(row.held_by_person_id);
  if (!LIKENED.includes(type) || !person) return [];
  const words = fold(str(row.title) || str(row.name_as_written) || str(row.description)).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const year = row.year ?? row.from_year ?? row.record_year ?? null;
  return [...(words ? [['words', words]] : []), ...(year !== null ? [['year', str(row.kind), String(year)]] : [])].map((x) => JSON.stringify([type, person, ...x]));
}

/** Whether they are the same record in other words. */
export function sameRecord(type: FactType, a: Row, b: Row): boolean {
  const of = likenesses(type, a);
  return likenesses(type, b).some((x) => of.includes(x));
}

/** What an audit entry keeps of a record that is removed, to know it again (undefined: there is nothing to know it by). */
export function likeOf(type: FactType, row: Row): string | undefined {
  const salt = randomBytes(6).toString('hex');
  const hashes = likenesses(type, row).map((x) => sha256(salt + x).slice(0, 24));
  return hashes.length ? [salt, ...hashes].join('.') : undefined;
}

/** Whether a record is like one that was removed (`like`: what `likeOf` made of it). */
export function isLike(type: FactType, row: Row, like: string): boolean {
  const [salt, ...hashes] = like.split('.');
  return likenesses(type, row).some((x) => hashes.includes(sha256(salt + x).slice(0, 24)));
}
