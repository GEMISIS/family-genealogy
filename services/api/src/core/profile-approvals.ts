/**
 * "Edit profile", phase 2 (part A): who agrees to a change to someone else's page, and how such a change
 * reads for the people who decide it (the person's inbox, the administrators' queue, My suggestions).
 *
 * The owner's decisions (docs/spec.md, "Changes to someone else's page"):
 *  - a change about someone else needs "either their approval or an admin's approval";
 *  - a child's page: a parent may approve "if they don't have an account"; if the child has an account,
 *    "the account owner or admin must approve";
 *  - changes to a closed branch "can still be allowed for approval" (they are sent, not refused);
 *  - rule 1 still holds for the result: what the person (or the parent) agrees to applies on that agreement
 *    alone only when it is new information; a change to a critical fact that has a value waits for an
 *    administrator as well (core/profile-changes.ts `changeNeedsAdmin`).
 */
import type { Queryable, Row } from '../db/types';
import { iso } from './profile';
import type { PersonBrief, Snapshot } from './snapshot';
import { briefById } from './snapshot';

/** A refusal with the HTTP status and code the route passes on (and anything else for the answer's body). */
export class ProfileError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ProfileError';
  }
}

/** Who answers a change: the person, a parent of an account-less child, or only an administrator. */
export type Needs = 'subject' | 'parent' | 'admin';

export interface Approver {
  personId: string;
  role: 'subject' | 'parent';
  /**
   * The person of the change this approver answers for. A change to one page has one side (the page's
   * person: absent here); a family link has two, and each side must agree (`allSettled`).
   */
  side?: string;
  /** The account that agreed, and when (absent: not yet). */
  by?: string;
  at?: string;
}

export interface WhoApproves {
  needs: Needs;
  /** The people (each with a confirmed, active account) who may agree besides an administrator. */
  approvers: Approver[];
  /** Why, in words, for logs, tests and the spec. */
  reason: 'own-account' | 'child-without-account' | 'child-without-parent-account' | 'has-died' | 'no-account' | 'account-not-confirmed';
}

/** An account that may act for its person: active, linked by an administrator, and "Is this you?" answered. */
const confirmed = (a: Row | undefined): boolean => !!a && a.status === 'active' && a.link_state !== 'self-confirmed' && a.identity_settled_at !== null && a.identity_settled_at !== undefined;

/**
 * Who, besides an administrator, may agree to a change to `personId`'s page.
 *  1. Someone who has died: administrators only (nobody holds their account).
 *  2. Someone with an account: that account's owner, if the account is active and confirmed by an
 *     administrator; otherwise (disabled, waiting, self-confirmed) administrators only. A child with an
 *     account is in this case too: "the account owner or admin must approve".
 *  3. A child (marked as a minor: `person.is_minor`, the same mark that keeps a child from holding an
 *     account when one is provisioned) with no account: each recorded parent (a birth or adoptive link that
 *     is not rejected and not only possible) who has a confirmed account. With none: administrators only.
 *  4. Anyone else without an account: administrators only.
 * A closed branch changes nothing here: such a change is sent for approval, not refused (owner's rule 2).
 */
export async function whoApproves(q: Queryable, snap: Snapshot, personId: string): Promise<WhoApproves> {
  const person = (await q.query<Row>('SELECT death_date, death_year, is_minor FROM fh.person WHERE id = $1', [personId]))[0];
  const light = snap.index.pos.has(personId) ? snap.index.light[snap.index.pos.get(personId) as number] : undefined;
  if (!person || person.death_date !== null || person.death_year !== null || light?.died) return { needs: 'admin', approvers: [], reason: 'has-died' };
  const account = (await q.query<Row>('SELECT id, status, link_state, identity_settled_at FROM fh.account WHERE person_id = $1', [personId]))[0];
  if (account) return confirmed(account) ? { needs: 'subject', approvers: [{ personId, role: 'subject' }], reason: 'own-account' } : { needs: 'admin', approvers: [], reason: 'account-not-confirmed' };
  if (person.is_minor === true) {
    const parents = await q.query<Row>(
      `SELECT l.parent_id, a.status, a.link_state, a.identity_settled_at FROM fh.parent_link l JOIN fh.account a ON a.person_id = l.parent_id
        WHERE l.child_id = $1 AND l.kind IN ('birth', 'adoptive') AND l.grade <> 'rejected' AND l.is_possible = false ORDER BY l.position, l.parent_id`,
      [personId],
    );
    const approvers: Approver[] = parents.filter(confirmed).map((p) => ({ personId: String(p.parent_id), role: 'parent' }));
    return approvers.length ? { needs: 'parent', approvers, reason: 'child-without-account' } : { needs: 'admin', approvers: [], reason: 'child-without-parent-account' };
  }
  return { needs: 'admin', approvers: [], reason: 'no-account' };
}

/** The approvers stored on a suggestion, read defensively. */
export function approversOf(v: unknown): Approver[] {
  if (!Array.isArray(v)) return [];
  return v.filter((a): a is Approver => !!a && typeof a === 'object' && typeof (a as Approver).personId === 'string' && ((a as Approver).role === 'subject' || (a as Approver).role === 'parent'));
}

/** The side an approver answers for (`fallback`: the change's own person, for a change to one page). */
export const sideOf = (a: Approver, fallback: string): string => a.side ?? fallback;

/** The sides of a change nobody has agreed for yet. */
export function unsettledSides(approvers: readonly Approver[], fallback: string): string[] {
  const sides = [...new Set(approvers.map((a) => sideOf(a, fallback)))];
  return sides.filter((side) => !approvers.some((a) => a.by && sideOf(a, fallback) === side));
}

/** Every side that has people to ask has agreed. */
export const allSettled = (approvers: readonly Approver[], fallback: string): boolean => approvers.length > 0 && unsettledSides(approvers, fallback).length === 0;

/**
 * Who a waiting change is waiting for now: the people of a side nobody has agreed for yet; once every side
 * has agreed (a change that needs an administrator as well), or when nobody can be asked, an administrator.
 */
export function needsNow(approvers: readonly Approver[], fallback: string): Needs {
  const open = unsettledSides(approvers, fallback);
  if (!approvers.length || !open.length) return 'admin';
  return (approvers.find((a) => sideOf(a, fallback) === open[0]) as Approver).role;
}

/** How a person who has agreed is shown. */
export function agreedOf(approvers: readonly Approver[], snap: Snapshot): { person: PersonBrief | null; role: 'subject' | 'parent'; at: string | null }[] {
  return approvers.filter((a) => a.by).map((a) => ({ person: briefById(snap, a.personId), role: a.role, at: a.at ?? null }));
}

export const isoOf = (v: unknown): string => iso(v as Date) ?? '';
