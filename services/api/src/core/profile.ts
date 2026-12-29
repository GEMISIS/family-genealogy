/**
 * Accounts: what the site knows about a signed-in relative beyond their Cognito attributes. One
 * row of `fh.account` per account, keyed by the Cognito user id, tied to one person in the tree
 * (one account per person). The row is made at registration from the invite, never by the member.
 *
 * The exception is an account an administrator made directly in the user pool (the console, or
 * scripts/create-account.ts): its row is made at its first sign-in. If the administrator said who
 * it is (`custom:person_id`, valid and free), it is linked at once; otherwise it is `unlinked`,
 * with no person, and an unlinked account sees no family data until an administrator links it.
 *
 * The row also carries the two session controls an admin action sets (`status: disabled`,
 * `valid_after`), so it is read on every authenticated request and cached for a short time per
 * Lambda instance.
 *
 * A branch is open for research exactly while its member's account is active and has research
 * consent switched on (docs/spec.md, "Research scope and consent"); one query lists them.
 */
import type { Db, Queryable, Row } from '../db/types';
import { isDuplicate, updateRow } from '../db/types';
import type { ConsentLink } from './tree';
import type { MemberChanges } from './hand';
import type { LinkStatus } from './types';
import { writeAudit } from './audit';
import type { Join } from './join';
import type { confirmJoin as ConfirmJoin, joinOf as JoinOf, undoJoin as UndoJoin } from './joined';
import type { undoOwnDetails as UndoOwnDetails } from './own-details';
import type { reopenOwn as ReopenOwn } from './undo';
import { answerRequests, refute, settleOn, takeBack } from './waiting';

export const SETUP_STATES = ['confirm-identity', 'details', 'picture', 'life', 'done'] as const;
export type SetupState = (typeof SETUP_STATES)[number];

/** An account as the routes read it. `exists: false` is an identity with no account row: it has no access. */
export interface Profile {
  exists?: boolean;
  email?: string;
  role?: 'member' | 'admin';
  /** pending: registered, the emailed code not yet entered. unlinked: no person yet (and so no family data). */
  status?: 'pending' | 'active' | 'disabled' | 'unlinked';
  givenName?: string;
  familyName?: string;
  birthSurname?: string;
  personId?: string | null;
  /**
   * "confirmed": an administrator made or confirmed the link (an invite, the user pool, the Users
   * page). "pending": the member found themselves at first sign-in and no administrator has
   * confirmed it yet; it lets them use the site and opens no branch for research.
   */
  linkStatus?: 'pending' | 'confirmed' | null;
  /** ISO time the member answered "Is this you?" with yes. Without it the account gets no family data. */
  identitySettledAt?: string | null;
  /** Where the first-sign-in setup stands, and the steps the member skipped. */
  setupState?: SetupState;
  setupSkipped?: string[];
  /** ISO time and admin id of the link (the invite, or a later change by an admin). */
  linkDecidedAt?: string | null;
  linkDecidedBy?: string | null;
  researchConsent?: boolean;
  /** ISO time of the member's last decision about research consent: the switch changed, or "Not now" answered in the setup. */
  researchConsentAt?: string | null;
  /** The admin whose invite this account registered with. */
  invitedBy?: string | null;
  /** Second factor the member set up, as the site recorded it at enrolment: authenticator app, emailed codes or both.
      `choosing`: they signed in with an emailed code, which is their second step for the time being, and have not said yet whether it is to stay. */
  mfa?: 'totp' | 'email' | 'totp+email' | 'choosing' | null;
  mfaSetAt?: string | null;
  /** ISO time and admin id of the last "Help them sign in again". */
  mfaResetAt?: string | null;
  mfaResetBy?: string | null;
  /** Set by an admin: every session of this account is refused. */
  disabled?: boolean;
  /** Seconds since the epoch: ID tokens issued before this must be refreshed (role changes). */
  validAfter?: number;
  /** ISO time the account last signed in or refreshed its session. */
  lastSeenAt?: string | null;
  created?: string;
  updated?: string;
}

export interface AccountRow extends Row {
  id: string;
  person_id: string | null;
  email: string;
  role: string;
  status: string;
  given_name: string | null;
  family_name: string | null;
  birth_surname: string | null;
  research_consent: boolean;
  research_consent_at: Date | string | null;
  invited_by: string | null;
  link_state: string | null;
  identity_settled_at: Date | string | null;
  setup_state: string;
  setup_skipped: unknown;
  link_decided_at: Date | string | null;
  link_decided_by: string | null;
  valid_after: number | string | null;
  mfa: string | null;
  mfa_set_at: Date | string | null;
  mfa_reset_at: Date | string | null;
  mfa_reset_by: string | null;
  last_seen_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export const iso = (v: Date | string | null | undefined): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString());

export function profileOf(r: AccountRow): Profile {
  const p: Profile = {
    exists: true,
    email: r.email,
    role: r.role === 'admin' ? 'admin' : 'member',
    status: r.status === 'disabled' ? 'disabled' : r.status === 'pending' ? 'pending' : r.status === 'unlinked' || r.person_id === null ? 'unlinked' : 'active',
    personId: r.person_id,
    linkStatus: r.person_id === null ? null : r.link_state === 'self-confirmed' ? 'pending' : 'confirmed',
    identitySettledAt: iso(r.identity_settled_at),
    setupState: (SETUP_STATES as readonly string[]).includes(r.setup_state) ? (r.setup_state as SetupState) : 'confirm-identity',
    setupSkipped: Array.isArray(r.setup_skipped) ? (r.setup_skipped as string[]) : [],
    linkDecidedAt: iso(r.link_decided_at),
    linkDecidedBy: r.link_decided_by,
    researchConsent: r.research_consent === true,
    researchConsentAt: iso(r.research_consent_at),
    invitedBy: r.invited_by,
    mfa: r.mfa === 'totp' || r.mfa === 'email' || r.mfa === 'totp+email' || r.mfa === 'choosing' ? r.mfa : null,
    mfaSetAt: iso(r.mfa_set_at),
    mfaResetAt: iso(r.mfa_reset_at),
    mfaResetBy: r.mfa_reset_by,
    disabled: r.status === 'disabled',
    lastSeenAt: iso(r.last_seen_at),
    created: iso(r.created_at) ?? undefined,
    updated: iso(r.updated_at) ?? undefined,
  };
  if (r.given_name !== null) p.givenName = r.given_name;
  if (r.family_name !== null) p.familyName = r.family_name;
  if (r.birth_surname !== null) p.birthSurname = r.birth_surname;
  if (r.valid_after !== null) p.validAfter = Number(r.valid_after);
  return p;
}

/** The link state of a profile: an account that exists is linked, and the link is an administrator's. */
export function linkStatusOf(profile: Profile): LinkStatus {
  if (typeof profile.personId !== 'string' || !profile.personId) return 'none';
  return profile.linkStatus === 'pending' ? 'pending' : 'confirmed';
}

/** Whether the account may see the family record: it has a person, and its member has said "yes, this is me". */
export function identitySettled(profile: Profile): boolean {
  return typeof profile.personId === 'string' && profile.personId !== '' && typeof profile.identitySettledAt === 'string';
}

/** The person whose branch this account opens for research, or null: an active account, its link an administrator's and its member's own word too, with consent switched on. */
export function openBranchOf(profile: Profile): string | null {
  return profile.exists !== false && profile.researchConsent === true && profile.status === 'active' && identitySettled(profile) && linkStatusOf(profile) === 'confirmed' ? (profile.personId as string) : null;
}

/**
 * Whether the setup's research question is still owed: a settled member who is past "Your details", has
 * consent off, and has never decided about it. `research_consent_at` is the time of the member's last
 * decision about research consent (switching it either way, or answering "Not now" in the setup), so a
 * member who has decided once, here or on the account page, is never asked again. It is never cleared.
 * `goesOn`: somebody who waits for an administrator goes through the same steps meanwhile (core/setup.ts).
 */
export function researchOwed(profile: Profile, goesOn = identitySettled(profile)): boolean {
  return goesOn && profile.researchConsent !== true && !profile.researchConsentAt && (profile.setupState === 'picture' || profile.setupState === 'life' || profile.setupState === 'done');
}

/** The setup step an account is at as the API reports it (`user.setup`): the stored state, or `research` while that question is owed. */
export function setupShown(profile: Profile): SetupState | 'research' {
  return researchOwed(profile) ? 'research' : (profile.setupState ?? 'confirm-identity');
}

const CACHE_MS = 30_000;
const CACHE_MAX = 5000;
/** A session's activity is written down at most this often per account. */
const SEEN_EVERY_MS = 15 * 60_000;

/** What `patch` may set. A link is changed with `relink`, never here. */
export type ProfilePatch = Partial<Pick<Profile, 'givenName' | 'familyName' | 'birthSurname' | 'researchConsent' | 'researchConsentAt' | 'mfa' | 'mfaSetAt' | 'mfaResetAt' | 'mfaResetBy' | 'disabled' | 'validAfter' | 'role' | 'status' | 'linkDecidedAt' | 'linkDecidedBy'>>;

const COLUMN: Record<keyof ProfilePatch, string> = {
  givenName: 'given_name',
  familyName: 'family_name',
  birthSurname: 'birth_surname',
  researchConsent: 'research_consent',
  researchConsentAt: 'research_consent_at',
  mfa: 'mfa',
  mfaSetAt: 'mfa_set_at',
  mfaResetAt: 'mfa_reset_at',
  mfaResetBy: 'mfa_reset_by',
  disabled: 'status',
  validAfter: 'valid_after',
  role: 'role',
  status: 'status',
  linkDecidedAt: 'link_decided_at',
  linkDecidedBy: 'link_decided_by',
};

export class AccountError extends Error {
  constructor(
    readonly code: 'person_taken' | 'not_found' | 'link_changed',
    message: string,
  ) {
    super(message);
    this.name = 'AccountError';
  }
}

/** Whether somebody else's account is this person's: what a unique rule that was broken by linking an account may, or may not, have been about. */
export const isTaken = async (q: Queryable, personId: string, sub: string): Promise<boolean> => (await q.query('SELECT 1 FROM fh.account WHERE person_id = $1 AND id <> $2', [personId, sub])).length > 0;

export interface NewAccount {
  id: string;
  /** null: an unlinked account (made in the user pool without saying who it is). */
  personId: string | null;
  email: string;
  givenName?: string;
  familyName?: string;
  birthSurname?: string;
  role?: 'member' | 'admin';
  /** Ignored for an unlinked account, whose status is `unlinked`. */
  status?: 'pending' | 'active';
  invitedBy?: string | null;
  /**
   * true: the account starts past "Is this you?" and the rest of the setup (accounts made by
   * scripts and tests). `details`: past "Is this you?" only, with the later steps still to come (an invitation the
   * site emailed: core/invitations.ts). Default: it starts at the first step, without access to the record.
   */
  settled?: boolean | 'details';
}

/** Inserts an account row inside a transaction the caller holds (registration does it with the invite). */
export async function insertAccount(q: Queryable, a: NewAccount, nowIso: string): Promise<void> {
  await q.execute(
    `INSERT INTO fh.account (id, person_id, email, role, status, given_name, family_name, birth_surname, invited_by, link_decided_at, link_decided_by, created_at, updated_at, link_state, identity_settled_at, setup_state)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $13, $14, $15)`,
    [a.id, a.personId, a.email, a.role ?? 'member', a.personId === null ? 'unlinked' : (a.status ?? 'pending'), a.givenName || null, a.familyName || null, a.birthSurname || null, a.invitedBy ?? null, a.personId === null ? null : nowIso, a.personId === null ? null : (a.invitedBy ?? null), nowIso, a.personId === null ? null : 'confirmed', a.settled && a.personId !== null ? nowIso : null, a.settled && a.personId !== null ? (a.settled === 'details' ? 'details' : 'done') : 'confirm-identity'],
  );
}

/** The link an administrator had before them when they decided: with `unconfirmed`, one its member made and nobody has confirmed. Another by now is `link_changed`. */
export interface LinkSeen {
  personId: string;
  unconfirmed?: boolean;
}

export interface ProfileService {
  /** The account (`{exists: false}` when there is none). Cached ~30 s unless `fresh`. */
  get(sub: string, opts?: { fresh?: boolean }): Promise<Profile>;
  /** Sets the given attributes (null removes a value). Does nothing for an account that does not exist. */
  patch(sub: string, attrs: ProfilePatch): Promise<Profile>;
  /**
   * Points the account at a person (an admin's decision), with whatever it added while it waited, or on a person it had
   * linked itself to and no administrator approved; an unlinked account becomes active. `settled`: the person was made for
   * this member, who is not asked "Is this you?". A person they had added themselves is taken out of the record. Throws AccountError `person_taken` / `not_found` / `link_changed`.
   */
  relink(sub: string, personId: string, by: string, opts?: { was?: LinkSeen; settled?: boolean }): Promise<Profile>;
  /**
   * Takes the account's person away: it is unlinked, and it sees no family data. Research consent goes off. From a link its
   * member made and an administrator takes away they keep what they added and answered, and wait (core/waiting.ts `refute`);
   * a person they had added themselves is taken out of the record (core/joined.ts `undoJoin`).
   */
  unlink(sub: string, by: string, opts?: { was?: LinkSeen }): Promise<Profile>;
  /** Every account, newest first (admin pages). */
  list(): Promise<(Profile & { sub: string })[]>;
  /** Every open branch, read fresh: the people whose accounts have consent on. */
  consents(): Promise<ConsentLink[]>;
  /** Notes that the account is in use (at most once in a quarter of an hour per account). */
  seen(sub: string): Promise<void>;
  /** Drops the cached row (after a write somewhere else in this process). */
  forget(sub: string): void;
  /** Kept for callers of the earlier interface: consent now lives on the account row itself. */
  setConsentLink(sub: string, before: string | null, after: { personId: string; since: string } | null): Promise<void>;
}

/**
 * What ends with a link that its member had made themselves, handed in by whoever builds the service (deps.ts): core/own-details.ts
 * `undoOwnDetails`, core/undo.ts `reopenOwn`, and core/joined.ts `joinOf`, `confirmJoin`, `undoJoin`. They are not imported here: those modules read and
 * write pages, and this one is read by what the database layer loads first, so importing them would be a loop.
 */
export interface LinkEnds {
  undoOwnDetails: typeof UndoOwnDetails;
  reopenOwn: typeof ReopenOwn;
  joinOf: typeof JoinOf;
  confirmJoin: typeof ConfirmJoin;
  undoJoin: typeof UndoJoin;
}
export function createProfileService(deps: { db: Db; now: () => number; ends: LinkEnds; /** What becomes of what a member adds by hand (core/hand.ts). */ memberChanges?: MemberChanges }): ProfileService {
  const { undoOwnDetails, reopenOwn, joinOf, confirmJoin, undoJoin } = deps.ends;
  const { db, now } = deps;
  const cache = new Map<string, { at: number; profile: Profile }>();
  const seenAt = new Map<string, number>();

  const remember = (sub: string, profile: Profile) => {
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(sub, { at: now(), profile });
  };
  const read = async (sub: string): Promise<Profile> => {
    const rows = await db.query<AccountRow>('SELECT * FROM fh.account WHERE id = $1', [sub]);
    const profile = rows.length ? profileOf(rows[0]) : { exists: false };
    remember(sub, profile);
    return profile;
  };

  /**
   * First in the transaction that takes a link away. Where its member has never said that it is right, or no administrator
   * has (they said it themselves), what they had added goes with them. `selfMade`: the person of a link of the second kind;
   * `join`: that person is one they added themselves, who goes too unless it is `to` (core/joined.ts).
   */
  const letGo = async (q: Queryable, sub: string, at: string, to: string | null, seen?: LinkSeen): Promise<{ was: string | null; selfMade: string | null; join: Join | null; since: string | null }> => {
    const row = (await q.query<{ person_id: string | null; link_state: string | null; identity_settled_at: unknown }>('SELECT person_id, link_state, identity_settled_at FROM fh.account WHERE id = $1', [sub]))[0];
    const was = row?.person_id ?? null, selfMade = row?.link_state === 'self-confirmed' ? was : null;
    if (seen && (was !== seen.personId || (seen.unconfirmed && !selfMade))) throw new AccountError('link_changed', 'That account has been decided about since the page was loaded. Reload and look again.');
    const join = selfMade ? await joinOf(q, sub, selfMade) : null;
    // (put on the very person they said they are, what is on the page stays there)
    if (was && was !== to && (selfMade || row.identity_settled_at === null)) await reopenOwn(q, sub, was, Date.parse(at));
    if (was && (selfMade || row.identity_settled_at === null)) await takeBack(q, sub, was, at, join !== null && was !== to);
    return { was, selfMade, join, since: iso(row?.identity_settled_at as Date | string | null) };
  };

  return {
    async get(sub, opts) {
      const hit = cache.get(sub);
      if (hit && !opts?.fresh && now() - hit.at < CACHE_MS) return hit.profile;
      return read(sub);
    },

    async patch(sub, attrs) {
      const values: Row = { updated_at: new Date(now()).toISOString() };
      for (const [k, v] of Object.entries(attrs) as [keyof ProfilePatch, unknown][]) {
        if (v === undefined) continue;
        if (k === 'disabled') continue; // handled below: it depends on whether the account has a person
        else values[COLUMN[k]] = v;
      }
      await updateRow(db, 'fh.account', 'id', sub, values);
      // an unlinked account has no other status to take (the identity provider holds its disabling)
      if (attrs.disabled === true) await db.execute("UPDATE fh.account SET status = 'disabled' WHERE id = $1 AND person_id IS NOT NULL", [sub]);
      if (attrs.disabled === false) await db.execute("UPDATE fh.account SET status = 'active' WHERE id = $1 AND status = 'disabled'", [sub]);
      cache.delete(sub);
      return read(sub);
    },

    async relink(sub, personId, by, opts) {
      const at = new Date(now()).toISOString();
      try {
        const done = await db.tx(async (q) => {
          if (await isTaken(q, personId, sub)) throw new AccountError('person_taken', 'That person already has an account.');
          // an unlinked account becomes an ordinary one; a disabled or pending one stays as it is
          // The member is asked "Is this you?" about the new person at their next visit, and consent to
          // research (which was about the branch of the person they were) starts switched off again. What an account
          // that was nobody's, or only its member's word, said and did in its setup was about its member, and stays.
          const { was, selfMade, join, since } = await letGo(q, sub, at, personId, opts?.was);
          const keeps = "(person_id IS NULL OR link_state = 'self-confirmed')";
          const linked = await q.execute(`UPDATE fh.account SET person_id = $2, status = CASE WHEN status = 'unlinked' THEN 'active' ELSE status END, link_state = 'confirmed', identity_settled_at = $5, setup_state = CASE WHEN ${keeps} THEN setup_state ELSE 'confirm-identity' END, research_consent = (research_consent AND ${keeps}), research_consent_at = CASE WHEN research_consent AND NOT ${keeps} THEN $3::timestamptz ELSE research_consent_at END, link_decided_at = $3, link_decided_by = $4, updated_at = $3 WHERE id = $1`, [sub, personId, at, by, opts?.settled ? at : null]);
          if (linked) {
            if (was && was !== personId) {
              // (that an administrator took a person away from this account is what core/setup.ts `claimRule` reads)
              if (selfMade) await refute(q, sub, was, by, now(), false);
              // (what they had said of themselves on that page goes, before the page itself may)
              if (selfMade) await undoOwnDetails(q, sub, by, now(), since);
              await writeAudit(q, now(), { sub: by }, { action: 'link-removed', kind: 'account', target: sub, reason: '', detail: { moved: true } });
            }
            await answerRequests(q, sub, personId, by, at);
            // (confirmed on the person it is on already, nothing moves: what waited or was turned down there goes on waiting)
            await settleOn(q, sub, personId, now(), deps.memberChanges !== 'approve-first' && was !== personId);
            if (join) await (was === personId ? confirmJoin(q, join, at) : undoJoin(q, join, by, now(), personId));
          }
          return linked;
        });
        if (!done) throw new AccountError('not_found', 'No such account.');
      } catch (e) {
        // (two accounts linked to one person at once: the unique rule lets one through)
        if (isDuplicate(e) && (await isTaken(db, personId, sub))) throw new AccountError('person_taken', 'That person already has an account.');
        throw e;
      } finally {
        cache.delete(sub);
      }
      return read(sub);
    },

    async unlink(sub, by, opts) {
      const at = new Date(now()).toISOString();
      const done = await db.tx(async (q) => {
        const { selfMade, join, since } = await letGo(q, sub, at, null, opts?.was);
        const refuted = selfMade !== null && by !== sub;
        const n = await q.execute("UPDATE fh.account SET person_id = NULL, status = 'unlinked', link_state = NULL, identity_settled_at = NULL, setup_state = CASE WHEN $4 THEN setup_state ELSE 'confirm-identity' END, research_consent = (research_consent AND $4), research_consent_at = CASE WHEN research_consent AND NOT $4 THEN $2::timestamptz ELSE research_consent_at END, link_decided_at = $2, link_decided_by = $3, updated_at = $2 WHERE id = $1", [sub, at, by, refuted]);
        if (refuted) await refute(q, sub, selfMade, by, now(), true);
        if (selfMade !== null) await undoOwnDetails(q, sub, by, now(), since);
        if (join) await undoJoin(q, join, by, now());
        return n;
      });
      cache.delete(sub);
      if (!done) throw new AccountError('not_found', 'No such account.');
      return read(sub);
    },

    async list() {
      const rows = await db.query<AccountRow>('SELECT * FROM fh.account ORDER BY created_at DESC, id');
      return rows.map((r) => ({ sub: r.id, ...profileOf(r) }));
    },

    async consents() {
      const rows = await db.query<{ person_id: string | null; research_consent_at: Date | string | null; created_at: Date | string }>(
        "SELECT person_id, research_consent_at, created_at FROM fh.account WHERE research_consent = true AND status = 'active' AND link_state = 'confirmed' AND person_id IS NOT NULL AND identity_settled_at IS NOT NULL",
      );
      return rows.map((r) => ({ personId: r.person_id as string, since: iso(r.research_consent_at) ?? iso(r.created_at) ?? '' }));
    },

    async seen(sub) {
      const t = now();
      const last = seenAt.get(sub);
      if (last !== undefined && t - last < SEEN_EVERY_MS) return;
      if (seenAt.size >= CACHE_MAX) seenAt.clear();
      seenAt.set(sub, t);
      await db.execute('UPDATE fh.account SET last_seen_at = $2 WHERE id = $1', [sub, new Date(t).toISOString()]);
    },

    forget(sub) {
      cache.delete(sub);
    },

    async setConsentLink() {
      // nothing to move: `consents()` reads the account rows
    },
  };
}
