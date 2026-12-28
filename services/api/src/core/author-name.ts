/**
 * How the sender of something is named wherever it is kept or sent: sources ("Family statement by …"), the change
 * log, suggestions and sets, and the messages to whoever answers them.
 *
 * It is the name the record has for the person the account is linked to. The names of an account are the holder's
 * to change (`PATCH /api/me`), so they never stand for a relative: they are used only where the account is linked
 * to nobody the record shows, and then say whose words they are.
 */
import type { Snapshot } from './snapshot';
import { briefById } from './snapshot';
import type { SessionUser } from './types';

/** Whoever sent something with an account that has been removed: nothing says any more who that was. */
export const GONE_MEMBER = 'A member';

/** The name an account was given by its holder, said to be that ('' when it has none). */
export function typedName(name: string): string {
  const typed = name.replace(/\s+/g, ' ').trim();
  return typed ? `${typed} (name typed by the account holder)` : '';
}

export function personOrTypedName(snap: Snapshot, personId: unknown, typed: string): string {
  return (typeof personId === 'string' && briefById(snap, personId)?.name) || typedName(typed);
}

export const authorNameOf = (user: Pick<SessionUser, 'personId' | 'givenName' | 'familyName'>, snap: Snapshot): string => personOrTypedName(snap, user.personId, `${user.givenName} ${user.familyName}`);
