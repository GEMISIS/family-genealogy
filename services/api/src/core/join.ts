/** What somebody said when they added themselves to the tree through a relative, and the mark on whoever was made of it (core/joining.ts makes both, core/joined.ts ends them). */
import { isPlainObject } from './validate';

/** What the relative they named is to them. */
export const JOIN_RELATIONS = ['parent', 'spouse', 'grandparent', 'uncle-aunt'] as const;
export type JoinRelation = (typeof JOIN_RELATIONS)[number];

/** What they said, kept with the request (`fh.identity_request.details.join`). For administrators: it names people by id, so a member is never sent it. */
export interface Join {
  /** Who was made for the account. */
  personId: string;
  relation: JoinRelation;
  relativeId: string;
  relativeName: string;
  sex?: 'F' | 'M';
  /** The parent in between: somebody in the record, or made with them. Without an id: named, and not placed. */
  parent?: { id?: string; name: string; made?: true };
  /** With an uncle or an aunt: whose brother or sister that parent is, when it is the uncle's or aunt's husband or wife. */
  siblingOf?: { id: string; name: string };
  /** Nobody could be found to tie them to: an administrator places them. */
  unplaced?: true;
}

/** The join an answered request keeps, or null. */
export function joinIn(details: unknown): Join | null {
  const j = isPlainObject(details) ? details.join : null;
  return isPlainObject(j) && typeof j.personId === 'string' && typeof j.relation === 'string' ? (j as unknown as Join) : null;
}

/**
 * The mark on a person nobody has confirmed: a page of `fh.document` of this kind under the person's id, which the loader
 * reads (db/tree-store.ts). Beside the grade, for "probable" is said of many whom an administrator entered.
 */
export const UNCONFIRMED_KIND = 'unconfirmed';
export interface Unconfirmed {
  /** `self`: they added themselves; `named`: the parent somebody named who did. */
  how: 'self' | 'named';
  /** Whose children they were said to be, and the partnership: as sure as they are, until somebody says otherwise. */
  parents: string[];
  partnership?: string;
}
export function unconfirmedIn(body: unknown): Unconfirmed | null {
  return isPlainObject(body) && (body.how === 'self' || body.how === 'named') && Array.isArray(body.parents) ? (body as unknown as Unconfirmed) : null;
}
