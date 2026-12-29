/**
 * What a member's own hand may do (the owner, 28 Dec 2026): "if people manually put in updates, there's no admin
 * approval required. only agent changes require it unless the user allows it to make those changes".
 *
 *  - A member whose place in the tree an administrator has confirmed changes any page by hand, at once.
 *  - One who said themselves who they are changes their own page only, until an administrator has said that it is them
 *    ("Own page only"); nothing of theirs waits.
 *  - "adding pictures to someone who has an account is the only thing that should require approval": theirs, or an
 *    administrator's (`askedAbout`).
 *  - Removing a person is an administrator's, and is on no route of a member's.
 *  - What comes through an assistant waits, unless its member has given that connection the right to make changes
 *    (core/tokens.ts): then it does what the member's hand does, and no more. What waits can be kept or declined by the
 *    member themselves (core/change-sets.ts), as by an administrator.
 *
 * Two things stop a hand besides, whoever's it is but an administrator's: a family link that would run into one an
 * administrator has hidden goes to them, unsaid (core/profile-links.ts `hiddenInTheWay`), and nobody with an account is
 * reported dead by somebody else (core/deaths.ts).
 *
 * A deployment may choose `approve-first` (`config.memberChanges`): then a hand is treated as an assistant without the
 * right is, and the rules from before this one hold ("Edit profile" in docs/spec.md).
 */
import type { Actor } from '../db/sync';
import { selectIn } from '../db/sync';
import type { Queryable, Row } from '../db/types';
import type { Approver } from './profile-approvals';
import { whoApproves } from './profile-approvals';
import type { Snapshot } from './snapshot';
import type { SessionUser } from './types';

export type MemberChanges = 'at-once' | 'approve-first';

/** An administrator, or a member whom one has confirmed. */
export const isConfirmed = (user: Pick<SessionUser, 'isAdmin' | 'linkStatus'>): boolean => user.isAdmin || user.linkStatus === 'confirmed';
export const OWN_PAGE_ONLY = 'An administrator has not confirmed yet who you are in the tree. Until they have, you can change your own page, and nothing else.';

/** Who a change is made by, for the change log: an administrator, or a member (whose changes the administrators look through afterwards), and the assistant it came through. */
export function actorOf(user: SessionUser): Actor & { accountId: string } {
  const note = { ...(user.isAdmin ? {} : { member: true as const }), ...(user.assistant ? { assistant: user.assistant } : {}) };
  return { accountId: user.sub, kind: 'account', label: user.sub, ...(Object.keys(note).length ? { note } : {}) };
}

/** Of these people, those with an account who are not the member themselves: a picture that would show on their page is theirs to agree to. */
export async function holdersAmong(q: Queryable, user: Pick<SessionUser, 'personId'>, people: readonly string[]): Promise<string[]> {
  const others = [...new Set(people)].filter((id) => id !== user.personId);
  if (!others.length) return [];
  const have = new Set((await selectIn<Row>(q, 'SELECT person_id FROM fh.account', 'person_id', others)).map((r) => String(r.person_id)));
  return others.filter((id) => have.has(id));
}

/** Who may agree for each of these account holders, besides an administrator (nobody, for one whose account is not confirmed). */
export async function askedAbout(q: Queryable, snap: Snapshot, holders: readonly string[]): Promise<Approver[]> {
  const out: Approver[] = [];
  for (const id of holders) out.push(...(await whoApproves(q, snap, id)).approvers.map((a) => ({ ...a, side: id })));
  return out;
}
