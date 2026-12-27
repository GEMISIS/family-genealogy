/**
 * The readable word in a person's address (`/people/abel-rowan-1915`), worked out once per record from
 * everyone in it, by the browser's own code (web/src/nav-core.ts), so that the two cannot differ.
 */
import { namesFor } from '../../../../web/src/nav-core.ts';
import type { PeopleNames } from '../../../../web/src/nav-core.ts';
import type { TreeIndex } from './tree';

const tables = new WeakMap<TreeIndex, PeopleNames>();

/** Id → slug, and slug or id → id. An unknown word passes through both ways. */
export function slugsOf(idx: TreeIndex): PeopleNames {
  let t = tables.get(idx);
  if (!t) tables.set(idx, (t = namesFor(idx.light)));
  return t;
}

/** The position of the person a word names, by id or by slug. Undefined when it names nobody in the record. */
export function positionOf(idx: TreeIndex, word: string): number | undefined {
  // an id is never someone else's slug (nav-core.ts `buildSlugs`), and most words asked for are ids
  return idx.pos.get(word) ?? idx.pos.get(slugsOf(idx).id(word));
}
