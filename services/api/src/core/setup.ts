/**
 * The first-sign-in setup, and "Is this you?".
 *
 * Every account goes through a short setup the first time it signs in: confirm-identity → details →
 * research → picture → life → done (`fh.account.setup_state`; a skipped step is recorded as skipped, not
 * done, and the setup can be left and picked up again).
 *
 * `research` ("May relatives research your branch of the family?") is not a stored state: it is the one
 * question that affects other people's work, so it is derived from the consent itself (`researchOwed` in
 * core/profile.ts). It is current while a settled member is past "Your details" (stored `picture`, `life`
 * or `done`), has consent off and has never decided about it (`research_consent_at` is null). "Yes" switches
 * consent on through the account page's own path (`saveAccount` in routes/me.ts); "Not now" leaves it off
 * and records the time of the answer in `research_consent_at`, so it is asked once. A member who settled
 * the setup before the question existed is asked it once, alone; nothing else of the setup comes back.
 *
 * Until identity is settled the account gets no family data: the router lets it reach its own account and these routes,
 * nothing else. But waiting stops nobody. While a request is with the administrators ((d), or a claim of (b) that waits), the
 * account goes through all the later steps, about itself: its names and the answer to the research question are kept on
 * the account, and its homes, events and pictures on a provisional person nobody else can see (core/waiting.ts; the few
 * routes for it are the router's `WAITING`). `status` then says `waiting` and the step they are at. Whoever links the
 * account puts all of it on the person they are linked to, in the same transaction, and it is reviewed there like any
 * member's; the steps they have done stay done. Nothing makes that provisional person beforehand: the first request or
 * the first entry does, so a request of any age is one like any other.
 *
 * Settling identity:
 *  (a) An account that arrives tied to a person (an invite, `custom:person_id`, an admin's link) is
 *      shown that person's name, birth year and parents' names, and asked. Yes settles it. No
 *      removes the link and tells the administrators; the member goes on as unlinked.
 *      EXCEPT an account made with an invitation the site emailed (core/invitations.ts): an administrator said whose
 *      mailbox it is and only that mailbox could use it, so it arrives settled and is not asked. While it is at its
 *      first step ("Your details") its member is told whose page is theirs (`identity.welcome`) and may still say
 *      "This is not me", which does what "No" does.
 *  (b) An unlinked account types its own name and birth date. The server looks for people whose
 *      name is the same or close AND whose birth year is the same, and, since most living people
 *      have no birth year on record, also for living people with no birth year whose name matches
 *      strictly (`strictName`: the same surname and the same first or known name; a typed year cannot
 *      contradict a year that is not on record). It shows at most three, name-and-year matches
 *      first, each as name, birth year and parents' names only. It is never a list to browse: both a
 *      name and a year are needed, attempts are limited per account per day, and each is logged. Saying yes
 *      links the account as `self-confirmed`, whether it joined with a group invite, was invited as somebody it says it
 *      is not, or was made in the user pool without a person: until an administrator has looked they are who they say they
 *      are. The record is open to them at once and the setup goes on; the administrators are told, once, and the claim is
 *      kept as a request the member answered themselves (`keepClaim`). What they add or change about that person waits
 *      for an administrator before the family sees it, whatever `selfContributions` says, and their branch opens for others'
 *      research only once the link is confirmed. A person who already has an account cannot be claimed, and the answer
 *      does not say whose account it is; nor can one who is hidden. An invite of either kind is what brings anybody this
 *      far, so whoever holds a group link and can name a living relative without an account is in as them until then.
 *      The name, the surname at birth and the date of birth they gave are put on that person's page with the link, as their
 *      own change (core/own-details.ts), and go again if an administrator says that it is not them.
 *      An administrator then says (the Identity page; core/accounts.ts `linkAccount`):
 *       - yes, that is them: the link is confirmed;
 *       - they are someone else, in the record or added to it: the link moves, and all they added that no administrator
 *         has approved moves with it, in one transaction. Linked to somebody they have not seen they are asked "Is this
 *         you?" once; added as a new person they are not;
 *       - not them: the link goes, all of that is theirs again on a provisional person, and a request of (d) is made for
 *         them (core/waiting.ts `refute`): they are told that they were not matched with that entry (`details.notThem`),
 *         and asked how they are related.
 *      EXCEPT an account that an administrator has said no to (`claimRule`, `removed`): one took its link away, or
 *      declined its request. It does not link itself again, as anybody, with no one looking: it has no search, it tells
 *      the administrators who it is (d), and a choice it was offered before is a claim that waits (`holdClaim`), which an
 *      administrator approves or turns into a request of (d).
 *      The search differs by kind: one that was invited or made as a particular person and answered "No, that is not
 *      me" is offered only people whose recorded birth year is the one typed (a name alone would say who is living).
 *      A claim that waits though its account may link itself (from when a group invite's did) is opened when its member
 *      next asks where they stand (`visit`, which is GET /api/setup): linked as above, with all they have added. If the
 *      person has an account by now, or is not in the record, the claim is closed (declined, by the account itself:
 *      `details.fell`), and they search again with all they have added kept.
 *  (c) Nobody matches: they add themselves, through a relative who is in the record (core/joining.ts): `findRelative`,
 *      `chooseRelative`, `join`. They say what somebody is to them (a parent; a husband, wife or partner; a grandparent; an
 *      uncle or aunt), find that person by name, and with one of the last two say which of the relative's children, or
 *      brothers and sisters, is their own mother or father, or name one who is not listed. In one transaction the person is
 *      made, and the parent they named, tied as they said; the account is linked to them as `self-confirmed` and settled;
 *      and whatever waited is put there. An uncle or aunt whose parents are not in the record gives nothing to tie a new
 *      parent to: nobody is invented, they are in, tied to nobody, and an administrator places them. The record is open to
 *      them at once, as to a claimant, with the same limits, and naming a relative gives nothing over that relative's page.
 *      They are in the record for everybody from that moment, marked as not confirmed wherever a person's grade is shown
 *      (core/joined.ts). Somebody of the same name who is there already is put to them first: "Is one of these you?" is a
 *      claim of (b). The handles of the two searches are never taken by one another. An account does this once, ever, and one
 *      that an administrator has said no to (`removed`) never.
 *      An administrator then says, on the Identity page, as of a claim:
 *       - yes, that is them: the link is confirmed, and the mark goes;
 *       - they are someone else in the record: the link moves with all they have added; the person they had made goes for
 *         good, with the parent they named unless others hang on that person;
 *       - not them: the same, and they wait with a request of (d), told that they could not be placed there.
 *  (d) They cannot name anybody, or have been said no to: the member says who they are and how they are related, which becomes a
 *      request for the administrators. The administrators are shown the likely existing entries for
 *      it (`likelyPeople`) and approve by linking one of them, or by making a person row (refused as
 *      `namesake_exists` while someone of the same full name is in the record, unless the page says
 *      `allowDuplicate`), or decline with a note. The member goes on with the setup meanwhile, still without
 *      family data. Somebody added as a new person is settled by that: the person is made of what they said of
 *      themselves. Somebody linked to an entry they have not seen is asked "Is this you?" once; a No gives them
 *      back what they had added (core/profile.ts `unlink`). Declined for good, the account stays unlinked and keeps
 *      its entries to itself, for a next request, until it is removed.
 *  (e) An administrator who is in nobody's place yet adds themselves (`addSelf`): there is no one they would have to ask,
 *      and in a new record nobody to find. The person is made, linked (confirmed) and settled in one step.
 *
 * The first administrator to settle who they are in a record without a root person becomes its root (core/roots.ts).
 */
import { randomBytes } from 'node:crypto';
import type { DocStore } from '../db/documents';
import { splitName, yearIn } from '../db/records';
import type { Db, Queryable, Row } from '../db/types';
import { isDuplicate } from '../db/types';
import { planDeletePerson } from '../db/people-writer';
import { Plan } from '../db/sync';
import { invitedAsPerson, invitedByEmail, joinedByGroup } from './invites';
import type { KV } from '../ports';
import type { AdminService } from './admin';
import { writeAudit } from './audit';
import type { Profile, ProfileService, SetupState } from './profile';
import { AccountError, SETUP_STATES, identitySettled, isTaken, iso, researchOwed } from './profile';
import { allowToday } from './rate';
import { plantRoot } from './roots';
import type { Joining } from './joining';
import { createJoining } from './joining';
import { hasJoined, joinOf } from './joined';
import { otherNames } from './snapshot';
import type { Snapshot, TreeService } from './snapshot';
import { fold, squash } from './tree';
import type { OwnDetails } from './own-details';
import { detailsOfName, writeOwnDetails } from './own-details';
import { sameName, splitGiven } from './name-parts';
import type { CurrentFields } from './profile-changes';
import type { SessionUser } from './types';
import { asText, isId, isPlainObject } from './validate';
import type { Added } from './waiting';
import { addedAs, addedBy, answerRequests, claimOf, holdPlace, isWaiting, keepClaim, notProvisional, requestId, settleOn } from './waiting';

export class SetupError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** More fields for the answer's body, beside `error` and `message`. */
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'SetupError';
  }
}

const refuse = (status: number, code: string, message: string, extra?: Record<string, unknown>): never => {
  throw new SetupError(status, code, message, extra);
};

/** All that is shown of a person before identity is settled. */
export interface PersonCard {
  name: string;
  birthYear: number | null;
  parents: string[];
}

export interface Candidate extends PersonCard {
  /** An opaque handle for `claim`, good for a quarter of an hour and for this account only. Never a person id. */
  ref: string;
}

/** For administrators: an entry already in the record that a request to be added may be about. */
export interface LikelyPerson {
  personId: string;
  name: string;
  born: number | null;
  died: number | null;
  living: boolean;
  minor: boolean;
  parents: string[];
  hasAccount: boolean;
  /** `name-and-year`: the name fits and the birth year is the one they gave; `name`: the name matches and no
   *  year contradicts it (none on record, or none given); `name-other-year`: the name matches, the years differ. */
  match: 'name-and-year' | 'name' | 'name-other-year';
  /** For a namesake found by another name they go by: that name. */
  also?: string;
}

export interface IdentityRequestView {
  id: string;
  status: 'pending' | 'approved' | 'declined';
  note: string;
  created: string;
  decidedAt: string | null;
  /** What the member sent, as they typed it (shown back to them only). */
  details?: Record<string, unknown>;
  /** `claim`: they picked themselves in the tree (one that waits is an administrator's to approve). `request`: they asked to be added or found. */
  kind: 'claim' | 'request';
}

/** A step as the API reports it: the stored states, and `research`, which is derived from the consent. */
export type SetupStep = SetupState | 'research';

export interface SetupStatus {
  state: SetupStep;
  /** Steps in order, each `todo`, `current`, `done` or `skipped`. */
  steps: { id: SetupStep; status: 'todo' | 'current' | 'done' | 'skipped' }[];
  /** Whether the account may see the family record yet. */
  settled: boolean;
  /**
   * What the first step shows: `confirm` (is this person you?), `find` (tell us who you are),
   * `waiting` (a request is with the administrators), `settled`.
   */
  identity: {
    mode: 'confirm' | 'find' | 'waiting' | 'settled';
    person?: PersonCard;
    /** With a request that waits, or one that was declined: what they have added about themselves, which is kept for them. */
    added?: Added;
    /** With `settled`: they came with an emailed invitation and were not asked: `person` is who they are, and `{confirm: false}` is still taken. */
    welcome?: true;
    request?: IdentityRequestView;
    lastRequest?: IdentityRequestView;
    /** With `find`: an administrator has said no to them, so picking themselves would wait for one (`claimRule`, `removed`). */
    approvalFirst?: boolean;
    /** With `find`: there is no search for this account, only the request to the administrators. */
    askOnly?: boolean;
    /** With `find` and `waiting`: they may add themselves through a relative (`findRelative`, `chooseRelative`, `join`). */
    mayJoin?: true;
    /** With `find`, for an administrator: they may add themselves (`addSelf`). `first`: the record has nobody in it yet, so there is nothing to search. */
    addSelf?: 'first' | 'missing';
  };
  /** The tree is built around this member (the record's root): their ancestors are open for research whatever they answer about their branch. */
  root?: true;
  /** How a member's own entries are published: see `selfContributions` in the site's settings. */
  selfContributions: 'approve-first' | 'publish-then-review';
}

export interface AdminNotice {
  id: string;
  at: string;
  /** identity-declined | identity-self-confirmed | identity-request | identity-claim | contribution; import-held of the import (`held`: how many of each kind may be something removed for good, in other words; no account) */
  type: string;
  accountId: string;
  /** A person id where one is involved; never anything the member typed. */
  personId?: string;
  refId?: string;
  /** With `identity-self-confirmed`: they added that person themselves. */
  added?: true;
  held?: Record<string, number>;
}

export interface SetupService {
  status(user: SessionUser): Promise<SetupStatus>;
  /** Where they stand, for a member who asks: a claim of theirs that waits though it need not is opened first. */
  visit(user: SessionUser): Promise<SetupStatus>;
  /** (a) `yes`: identity is settled. `no`: the link is removed and administrators are told. */
  confirmIdentity(user: SessionUser, body: unknown): Promise<SetupStatus>;
  /** (b) Candidates for an unlinked account: at most three, name, birth year and parents' names only. */
  findMe(user: SessionUser, body: unknown): Promise<{ candidates: Candidate[]; attemptsLeft: number }>;
  /** (b) "Yes, this is me": links the account as self-confirmed and settles identity; for an account that an
   *  administrator has said no to, a pending request for an administrator to approve instead. */
  claim(user: SessionUser, body: unknown): Promise<SetupStatus>;
  /** (c) Nobody matched: people in the record who may be the relative they name, at most three. */
  findRelative: Joining['findRelative'];
  /** (c) "This is my grandmother": who may be the parent in between, and a `choice` for `join`. */
  chooseRelative: Joining['chooseRelative'];
  /** (c) Adds them to the tree as what they said they are to that relative, linked as self-confirmed and settled. */
  join: Joining['join'];
  /** (d) They cannot name anybody: a request for the administrators. From somebody who was not who they said, and has a request waiting because of it: what they add to that one. */
  requestPerson(user: SessionUser, body: unknown): Promise<SetupStatus>;
  /** (e) An administrator with no person: adds themselves to the tree as `{name, born?, birthSurname?, sex?}`, linked and settled. */
  addSelf(user: SessionUser, body: unknown): Promise<SetupStatus>;
  /** Moves past a step after identity (settled, or waiting for an administrator): `{step, action: "done" | "skip"}`. */
  step(user: SessionUser, body: unknown): Promise<SetupStatus>;
  /** "Not now" to the research question: consent stays off and the answer's time is kept, so it is not asked again. ("Yes" is `saveAccount`.) */
  declineResearch(user: SessionUser): Promise<SetupStatus>;
  // administrators
  /** The oldest `IDENTITY_PAGE` requests after the one with the id `after`; `total` of them wait, and `more` is what to send as `after` for the next ones (null: that was all). */
  identityQueue(after?: string): Promise<{ selfConfirmed: Record<string, unknown>[]; requests: Record<string, unknown>[]; total: number; more: string | null }>;
  decideRequest(admin: SessionUser, id: string, body: unknown): Promise<Record<string, unknown>>;
  /** Somebody who linked themselves is someone else, whom the record does not have: `{person, parents?, allowDuplicate?, personId}` makes that person and moves the link to them, settled. */
  addInstead(admin: SessionUser, sub: string, body: Record<string, unknown>): Promise<{ personId: string }>;
  notices(): Promise<AdminNotice[]>;
  dismissNotice(id: string): Promise<void>;
  /** Tells the administrators something happened (shown on their pages; nothing is emailed). */
  notify(notice: Omit<AdminNotice, 'id' | 'at'>): Promise<void>;
  /** Who an account is was decided: the notices about that go, with those of entries that are no longer in the queue; what it brought to a person, or asks for now, is announced. */
  arrived(sub: string): Promise<void>;
  /** Removes the notices about something that has been decided (by its request or contribution id). */
  resolved(refId: string): Promise<void>;
}

export const FIND_ATTEMPTS_PER_DAY = 6;
/** Requests and claims for the administrators one account may send in a day (one at a time: the next only once they have decided). */
export const IDENTITY_REQUESTS_PER_DAY = 5;
/** How often a day somebody may add to a request that waits. */
const REQUEST_WORDS_PER_DAY = 20;
/** How many requests the administrators' queue shows at a time. */
export const IDENTITY_PAGE = 50;
export const MAX_CANDIDATES = 3;
/** How many likely existing entries an administrator is shown for a request. */
export const MAX_ADMIN_CANDIDATES = 10;
const CANDIDATE_TTL_SECONDS = 900;

/** Edit distance of at most one (a typo, a missing letter), for names of four letters or more. */
export function near(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const rest = (x: string, y: string) => x.slice(i + 1) === y.slice(i + 1);
  return a.length === b.length ? rest(a, b) : a.length > b.length ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i);
}

export const words = (s: string): string[] => squash(fold(s)).split(' ').filter((w) => w.length > 1);
const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
const nameWords = (s: string): string[] => words(s).filter((w) => !SUFFIXES.has(w));
/** A name folded for comparing whole names: case, accents, punctuation and spacing do not count. */
export const fullName = (s: string): string => squash(fold(s));

/**
 * The strict match used when no birth year backs it up: a typed surname (the last word of the name, or the
 * birth surname) is exactly the surname of one of the person's names (their name or an "also known as"),
 * and the typed first name is exactly the first given name of one of them, or a one-word known name. So
 * "Gil Quill" matches "Gil Oren Quill" and one known as "Gil", but a middle name alone ("Oren Quill") does
 * not, and nor does a typo. Accents, case and Jr/Sr do not count.
 */
export function strictName(typed: { name: string; birthSurname?: string }, person: { name: string; aka?: string[] }): boolean {
  const given = nameWords(typed.name);
  if (given.length < 2) return false;
  const typedSurnames = [given[given.length - 1], ...nameWords(typed.birthSurname ?? '').slice(-1)];
  const firsts = new Set<string>(), surnames = new Set<string>();
  for (const n of [person.name, ...(person.aka ?? [])]) {
    const w = typeof n === 'string' ? nameWords(n) : [];
    if (!w.length) continue;
    firsts.add(w[0]);
    if (w.length > 1) surnames.add(w[w.length - 1]);
  }
  return firsts.has(given[0]) && typedSurnames.some((s) => surnames.has(s));
}

/** Whether one of a person's parents has a name with one of these (folded) words in it. */
export function parentFits(idx: Snapshot['index'], i: number, typed: string[]): boolean {
  return typed.length > 0 && idx.parents[i].some((j) => typed.some((w) => words(idx.people[j].name).includes(w)));
}

/** Whether a typed first name fits a word of somebody's name: the same, a slip of the pen, or one the beginning of the other. */
export const firstNear = (x: string, first: string): boolean => near(x, first) || (first.length >= 3 && (x.startsWith(first) || first.startsWith(x)) && x.length >= 3);

/**
 * Who has each word in one of their names, by position in the record: made once for a loaded record, so that a
 * request is held against the few thousand different words there are and the people who have one that fits, and
 * never against everyone.
 */
const nameWordsOf = new WeakMap<object, Map<string, number[]>>();
function peopleByWord(idx: Snapshot['index']): Map<string, number[]> {
  let map = nameWordsOf.get(idx);
  if (!map) {
    map = new Map();
    for (let i = 0; i < idx.people.length; i++) {
      const { name, aka } = idx.people[i];
      for (const w of new Set([name, ...(aka ?? [])].filter((n) => typeof n === 'string').flatMap(words))) {
        const had = map.get(w);
        if (had) had.push(i);
        else map.set(w, [i]);
      }
    }
    nameWordsOf.set(idx, map);
  }
  return map;
}
/** Everyone `nameScore` or `strictName` could say yes to: both want the first name, so whoever has no word like it is out. */
export function maybeNamed(idx: Snapshot['index'], name: string): number[] {
  const first = words(name)[0], strictFirst = nameWords(name)[0];
  const out = new Set<number>();
  for (const [w, who] of peopleByWord(idx)) if (w === strictFirst || firstNear(w, first)) for (const i of who) out.add(i);
  return [...out];
}

/**
 * For administrators: the entries already in the record that a request to be added may be about, closest
 * first, at most ten. Unlike the member's own search there is no privacy cap: living or not, children too,
 * with or without an account (the page says which can be linked).
 */
export function likelyPeople(snap: Snapshot, typed: { name: string; birthSurname?: string; born?: string; parents?: string }, accounts: Set<string>): LikelyPerson[] {
  const idx = snap.index;
  if (nameWords(typed.name).length < 2) return [];
  const year = yearIn(typed.born ?? '');
  const parentWords = words(typed.parents ?? '');
  const whole = fullName(typed.name);
  const found: { i: number; tier: number; parent: boolean; same: boolean; score: number }[] = [];
  for (const i of maybeNamed(idx, typed.name)) {
    const p = idx.people[i];
    const theirs = yearIn(p.born?.d);
    const score = nameScore(typed, p);
    const strict = strictName(typed, p);
    const tier = year !== null && theirs === year && score ? 0 : strict && (theirs === null || year === null) ? 1 : strict ? 2 : -1;
    if (tier < 0) continue;
    const same = [p.name, ...(p.aka ?? [])].some((n) => typeof n === 'string' && fullName(n) === whole);
    found.push({ i, tier, parent: parentFits(idx, i, parentWords), same, score });
  }
  found.sort((a, b) => a.tier - b.tier || Number(b.parent) - Number(a.parent) || Number(b.same) - Number(a.same) || b.score - a.score || a.i - b.i);
  return found.slice(0, MAX_ADMIN_CANDIDATES).map(({ i, tier }) => likelyEntry(snap, i, LIKELY_MATCH[tier], accounts));
}

const LIKELY_MATCH = ['name-and-year', 'name', 'name-other-year'] as const;

function likelyEntry(snap: Snapshot, i: number, match: LikelyPerson['match'], accounts: Set<string>): LikelyPerson {
  const idx = snap.index, p = idx.people[i];
  return {
    personId: p.id,
    name: p.name,
    born: yearIn(p.born?.d),
    died: yearIn(p.died?.d),
    living: p.living === 1 && !p.died,
    minor: p.minor === 1,
    parents: idx.parents[i].map((j) => idx.people[j].name),
    hasAccount: accounts.has(p.id),
    match,
  };
}

/**
 * Everyone already in the record whose full name (or one of whose other names) is exactly `typed.name`,
 * folded (`namesakes`, empty when there is nobody), and for an administrator the list to choose from: the
 * namesakes first, then the other likely entries for what was typed, at most ten. Shared by identity
 * requests and picture tags that name someone new (core/tag-people.ts): a second person of a name already
 * in the record is made only when the administrator says so (`allowDuplicate`).
 */
export function namesakeCandidates(snap: Snapshot, typed: { name: string; birthSurname?: string; born?: string; parents?: string }, accounts: Set<string>): { namesakes: LikelyPerson[]; candidates: LikelyPerson[] } {
  const whole = fullName(typed.name);
  const found: LikelyPerson[] = [];
  if (whole) snap.index.people.forEach((p, i) => {
    const also = fullName(p.name) === whole ? undefined : otherNames(snap, p).find((n) => fullName(n) === whole);
    if (also !== undefined || fullName(p.name) === whole) found.push({ ...likelyEntry(snap, i, 'name', accounts), ...(also === undefined ? {} : { also }) });
  });
  // those of that very name before those who also go by it
  const namesakes = found.sort((a, b) => Number(a.also !== undefined) - Number(b.also !== undefined));
  const rest = likelyPeople(snap, typed, accounts).filter((c) => !namesakes.some((f) => f.personId === c.personId));
  return { namesakes, candidates: [...namesakes, ...rest].slice(0, MAX_ADMIN_CANDIDATES) };
}

/** "There is already a Bea Alder in the record", or "… a Bea Alder, also known as Bea Stone, in the record": what a refused second person is told first. */
export const namesakeSaid = (n: LikelyPerson): string => `There is already a ${n.name}${n.also === undefined ? '' : `, also known as ${n.also},`} in the record.`;

/** How well a typed name fits a person: 0 no match; higher is closer. The first name and a surname must both fit. */
export function nameScore(typed: { name: string; birthSurname?: string }, person: { name: string; aka?: string[] }): number {
  const given = words(typed.name);
  if (given.length < 2) return 0;
  const first = given[0];
  const surnames = [given[given.length - 1], ...words(typed.birthSurname ?? '').slice(-1)];
  const theirs = [person.name, ...(person.aka ?? [])].map(words).filter((w) => w.length > 0);
  let best = 0;
  for (const w of theirs) {
    const firstFits = w.some((x) => x === first) ? 2 : w.some((x) => firstNear(x, first)) ? 1 : 0;
    if (!firstFits) continue;
    // the surname may be on another of the person's names (a married name here, a birth name there)
    const all = theirs.flat();
    const surnameFits = surnames.some((s) => all.includes(s)) ? 2 : surnames.some((s) => all.some((x) => near(x, s))) ? 1 : 0;
    if (!surnameFits) continue;
    best = Math.max(best, firstFits + surnameFits + (given.every((g) => w.includes(g)) ? 1 : 0));
  }
  return best;
}

/** Whether an administrator has said no to an account: took a person away from it, or declined its request, now or ever. */
export async function saidNo(q: Queryable, sub: string): Promise<boolean> {
  return (
    (await q.query('SELECT 1 FROM fh.account WHERE id = $1 AND link_decided_at IS NOT NULL AND link_decided_by IS DISTINCT FROM $1', [sub])).length > 0 ||
    (await q.query("SELECT 1 FROM fh.identity_request WHERE account_id = $1 AND status = 'declined' AND decided_by IS DISTINCT FROM $1 LIMIT 1", [sub])).length > 0 ||
    (await q.query("SELECT 1 FROM fh.change_log WHERE table_name = 'account' AND row_id = $1 AND action = 'link-removed' LIMIT 1", [sub])).length > 0
  );
}

/**
 * What a claimant gave about themselves: the name, the birth surname and the date they looked for themselves with, and the
 * name on their account. Many look under the name the tree has; the surname on the account is then the one they go by.
 */
function ownDetailsOf(page: CurrentFields, account: Profile, typed: ReturnType<typeof typedIn>): OwnDetails {
  const said = detailsOfName(typed.name, typed.birthSurname, page), given = splitGiven(account.givenName ?? null).given, family = account.familyName ?? '';
  const known = [page.parts.surname, page.birthSurname, page.derivedBirth, typed.birthSurname].some((s) => sameName(s, said.surname));
  // (an account in quite another name says nothing about this person)
  const theirs = !!given && !!said.given && (sameName(given, said.given) || near(fold(given), fold(said.given)));
  return { ...said, born: typed.born, birthSurname: typed.birthSurname || (theirs ? account.birthSurname : undefined), ...(known && theirs && family ? { surname: family } : {}) };
}

/** What a member typed in a request, as text for matching. */
function typedIn(details: unknown): { name: string; birthSurname: string; born: string; parents: string } {
  const d = isPlainObject(details) ? details : {};
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  return { name: text(d.name), birthSurname: text(d.birthSurname), born: text(d.born), parents: text(d.parents) };
}

export function createSetupService(deps: { db: Db; kv: KV; docs: DocStore; tree: TreeService; profiles: ProfileService; admin: AdminService; mode: 'approve-first' | 'publish-then-review'; now: () => number; log?: (event: string, fields?: Record<string, unknown>) => void; forgetUser(sub: string): void; /** The account is nobody any more: what it could reach the record with goes. */ declined?: (sub: string) => Promise<void> }): SetupService {
  const { db, kv, docs, tree, profiles, now } = deps;
  const nowIso = () => new Date(now()).toISOString();
  const atOnce = deps.mode !== 'approve-first';

  function card(snap: Snapshot, personId: string): PersonCard | null {
    const i = snap.index.pos.get(personId);
    if (i === undefined) return null;
    const p = snap.index.people[i];
    return { name: p.name, birthYear: yearIn(p.born?.d) ?? null, parents: snap.index.parents[i].map((j) => snap.index.people[j].name) };
  }

  const linkedPeople = async (): Promise<Set<string>> => new Set((await db.query<Row>('SELECT person_id FROM fh.account WHERE person_id IS NOT NULL')).map((r) => String(r.person_id)));

  const isClaim = (r: Row): boolean => isPlainObject(r.details) && r.details.claim === true;
  const requestView = (r: Row): IdentityRequestView => ({ id: String(r.id), status: r.status as IdentityRequestView['status'], note: typeof r.note === 'string' ? r.note : '', created: iso(r.created_at as Date) ?? '', decidedAt: iso(r.decided_at as Date | null), kind: isClaim(r) ? 'claim' : 'request' });

  async function notify(notice: Omit<AdminNotice, 'id' | 'at'>): Promise<void> {
    const at = nowIso();
    const id = `${now().toString(36).padStart(9, '0')}${randomBytes(4).toString('hex')}`;
    await docs.put('admin-notice', id, { ...notice, id, at });
  }

  async function resolved(refId: string): Promise<void> {
    for (const d of await docs.list<AdminNotice>('admin-notice', { limit: 500 })) if (d.body.refId === refId) await docs.remove('admin-notice', d.body.id);
  }

  async function arrived(sub: string): Promise<void> {
    const notices = (await docs.list<AdminNotice>('admin-notice', { limit: 500 })).map((d) => d.body).filter((n) => n.accountId === sub);
    const waits = await db.query<Row>(`SELECT id, person_id FROM fh.contribution WHERE account_id = $1 AND status = 'pending' AND ${notProvisional('person_id')}`, [sub]);
    const asks = await db.query<Row>("SELECT id FROM fh.identity_request WHERE account_id = $1 AND status = 'pending' AND person_id IS NULL", [sub]);
    const stays = (n: AdminNotice): boolean => (n.type === 'contribution' ? waits.some((c) => c.id === n.refId && c.person_id === n.personId) : n.type === 'identity-request' ? asks.some((r) => r.id === n.refId) : n.type !== 'identity-claim' && n.type !== 'identity-self-confirmed');
    for (const n of notices) if (!stays(n)) await docs.remove('admin-notice', n.id);
    const told = (id: unknown): boolean => notices.some((n) => n.refId === id && stays(n));
    for (const c of waits) if (!told(c.id)) await notify({ type: 'contribution', accountId: sub, personId: String(c.person_id), refId: String(c.id) });
    for (const r of asks) if (!told(r.id)) await notify({ type: 'identity-request', accountId: sub, refId: String(r.id) });
  }
  /** A request that waits, and the place where its member keeps what they add meanwhile. Of an account that was linked a moment ago nothing is asked: the request is not left behind. */
  async function sendRequest(q: Queryable, r: { id: string; sub: string; details: Record<string, unknown>; personId?: string }): Promise<void> {
    await q.execute("INSERT INTO fh.identity_request (id, account_id, status, details, person_id, created_at, updated_at) VALUES ($1, $2, 'pending', $3, $4, $5, $5)", [r.id, r.sub, r.details, r.personId ?? null, nowIso()]);
    if (!(await holdPlace(q, r.sub, nowIso()))) return refuse(409, 'already_linked', 'The account has just been linked to someone in the tree. Open this page again.');
  }
  /** Why linking an account broke a unique rule: the person is somebody else's, or it is not that, and then it is said to be something else. */
  async function clash(personId: string, sub: string, taken: string): Promise<never> {
    if (await isTaken(db, personId, sub)) return refuse(409, 'person_taken', taken);
    deps.log?.('identity_link_conflict');
    return refuse(409, 'conflict', 'What this account has added could not be put on that person just now, so nothing was changed. That person has no other account. Try again in a moment.');
  }

  /**
   * What an unlinked account may do about who it is.
   *  - `at-once`: made in the user pool, and nobody has decided about it: a claim links it, and administrators are told.
   *  - `group`: it joined with a group link: the same.
   *  - `invited`: it was made as a particular person and said "No, that is not me": the same, and it is offered fewer people.
   *  - `removed`: an administrator took a person away from it, or declined its request, now or ever: a claim waits, and there is no search.
   * An account that is made without a person has no `link_decided_at`; the invite, an administrator's link and
   * `unlink` each set it, with who decided (the member themselves for their "No"). That "No" may come after an
   * administrator's: they put the account on somebody else, who was not them either. So what came before is asked for too:
   * the audit entry of a link taken away, and a request declined by anybody but the account itself (`details.fell`).
   */
  async function claimRule(sub: string, profile: Profile): Promise<'at-once' | 'group' | 'invited' | 'removed'> {
    if (await saidNo(db, sub)) return 'removed';
    if (await joinedByGroup(db, sub)) return 'group';
    return profile.linkDecidedAt || (await invitedAsPerson(db, sub)) ? 'invited' : 'at-once';
  }

  async function status(user: SessionUser): Promise<SetupStatus> {
    const profile = await profiles.get(user.sub, { fresh: true });
    const settled = identitySettled(profile);
    // somebody who waits for an administrator goes on meanwhile
    const goesOn = settled || (await isWaiting(db, user.sub));
    const state: SetupState = goesOn ? (profile.setupState === 'confirm-identity' ? 'details' : (profile.setupState ?? 'details')) : 'confirm-identity';
    const skipped = new Set(profile.setupSkipped ?? []);
    const at = SETUP_STATES.indexOf(state);
    const owed = researchOwed(profile, goesOn);
    const steps: SetupStatus['steps'] = SETUP_STATES.filter((s) => s !== 'done').map((id, i) => ({ id, status: skipped.has(id) ? ('skipped' as const) : i < at ? ('done' as const) : i === at && !owed ? ('current' as const) : ('todo' as const) }));
    // after "Your details": done once answered (either way) or consent is on; current while owed
    const answered = profile.researchConsent === true || !!profile.researchConsentAt;
    steps.splice(SETUP_STATES.indexOf('details') + 1, 0, { id: 'research', status: owed ? 'current' : answered ? 'done' : 'todo' });
    const identity: SetupStatus['identity'] = { mode: 'settled' };
    if (!settled) {
      const requests = await db.query<Row>("SELECT id, status, note, details, created_at, decided_at FROM fh.identity_request WHERE account_id = $1 ORDER BY (status = 'pending') DESC, created_at DESC, id DESC LIMIT 1", [user.sub]);
      // their own request comes back with what they sent, so that any browser of theirs can show it
      // (not what names people by id: core/join.ts)
      const { join: _join, ...wrote } = requests[0] && isPlainObject(requests[0].details) ? requests[0].details : {};
      const last = requests[0] ? { ...requestView(requests[0]), ...(isPlainObject(requests[0].details) ? { details: wrote } : {}) } : undefined;
      const mayJoin = async (): Promise<boolean> => !user.isAdmin && (await claimRule(user.sub, profile)) !== 'removed' && !(await hasJoined(db, user.sub)) && (await db.query(`SELECT 1 FROM fh.person WHERE ${notProvisional('id')} LIMIT 1`)).length > 0;
      if (typeof profile.personId === 'string' && profile.personId) {
        const person = card(await tree.get(), profile.personId);
        identity.mode = 'confirm';
        // a person the member cannot be shown (hidden since) is not put to them: an administrator sorts it out
        if (person) identity.person = person;
        else identity.mode = 'waiting';
      } else if (last?.status === 'pending') {
        identity.mode = 'waiting';
        identity.request = last;
        identity.added = (await addedBy(db, [user.sub])).get(user.sub);
        if (await mayJoin()) identity.mayJoin = true;
      } else {
        identity.mode = 'find';
        if (last) identity.lastRequest = last;
        const added = (await addedBy(db, [user.sub])).get(user.sub);
        if (added && added.homes + added.events + added.pictures) identity.added = added;
        if ((await claimRule(user.sub, profile)) === 'removed') Object.assign(identity, { approvalFirst: true, askOnly: true });
        else if (await mayJoin()) identity.mayJoin = true;
        if (user.isAdmin) identity.addSelf = (await db.query(`SELECT 1 FROM fh.person WHERE ${notProvisional('id')} LIMIT 1`)).length ? 'missing' : 'first';
      }
    }
    if (await mayDecline(user.sub, profile)) {
      const person = card(await tree.get(), String(profile.personId));
      if (person) Object.assign(identity, { person, welcome: true });
    }
    const root = settled && (await db.query('SELECT 1 FROM fh.person WHERE id = $1 AND generation = 0', [profile.personId])).length > 0;
    return { state: owed ? 'research' : state, steps, settled, identity, selfContributions: deps.mode, ...(root ? { root: true as const } : {}) };
  }

  /** Settled by an emailed invitation, and still at the first step: they were told who they are and not asked. */
  const mayDecline = async (sub: string, profile: Profile): Promise<boolean> => identitySettled(profile) && profile.setupState === 'details' && !profile.setupSkipped?.length && (await invitedByEmail(db, sub));

  const done = async (user: SessionUser): Promise<SetupStatus> => {
    deps.forgetUser(user.sub);
    return status(user);
  };

  /**
   * Runs `insert` when the account has nothing with the administrators, and counts it. Looking and inserting are two
   * steps, so only one request of an account is between them at a time (a short-lived item only one can write): of
   * many sent at once one gets through and the others find its request, or it on its way.
   */
  async function oneRequest(sub: string, insert: () => Promise<void>): Promise<void> {
    const busy = { pk: `IDREQUEST#${sub}`, sk: 'META' };
    const already = () => refuse(409, 'already_requested', 'Your request is with the administrators already.');
    if (!(await kv.put({ ...busy, type: 'identity-request', ttl: Math.floor(now() / 1000) + 60 }, { ifNotExists: true }))) return already();
    try {
      if ((await db.query("SELECT 1 FROM fh.identity_request WHERE account_id = $1 AND status = 'pending'", [sub])).length) return already();
      if (!(await allowToday(kv, sub, 'identity-request', IDENTITY_REQUESTS_PER_DAY, now()))) return refuse(429, 'too_many_attempts', 'That is enough requests for today. Ask an administrator to link your account, or try again tomorrow.');
      await insert();
    } finally {
      await kv.delete(busy.pk, busy.sk);
    }
  }

  /**
   * The member's own word about who they are, carried out in one transaction: the account is linked (`self-confirmed`) and
   * settled, with all they had added while they waited, if they did. `waited`: the claim this opens, when it was made
   * before; else `said` is kept as one. False: that claim has been decided this very moment, and nothing was done.
   */
  async function linkSelf(user: SessionUser, personId: string, from: { waited: string } | { said: Record<string, unknown> }): Promise<boolean> {
    const at = nowIso(), snap = await tree.get(), profile = await profiles.get(user.sub, { fresh: true });
    let done = false, wrote = false, brought = false;
    try {
      done = await db.tx(async (q) => {
        if ('waited' in from && !(await q.execute("UPDATE fh.identity_request SET status = 'approved', decided_at = $2, decided_by = $3, updated_at = $2 WHERE id = $1 AND status = 'pending'", [from.waited, at, user.sub]))) return false;
        if ((await q.query('SELECT 1 FROM fh.account WHERE person_id = $1', [personId])).length) return refuse(409, 'person_taken', TAKEN);
        if (!(await q.query('SELECT 1 FROM fh.person WHERE id = $1 AND hidden_at IS NULL', [personId])).length) return refuse(400, 'invalid_choice', RUN_OUT);
        const linked = await q.execute(
          "UPDATE fh.account SET person_id = $2, status = 'active', link_state = 'self-confirmed', link_decided_at = NULL, link_decided_by = NULL, identity_settled_at = $3, setup_state = CASE WHEN setup_state = 'confirm-identity' THEN 'details' ELSE setup_state END, updated_at = $3 WHERE id = $1 AND person_id IS NULL",
          [user.sub, personId, at],
        );
        if (!linked) return refuse(409, 'already_linked', 'Your account is tied to someone already.');
        await answerRequests(q, user.sub, personId, user.sub, at);
        // what they said of themselves is put on the page, as their own change
        const claimed = 'said' in from ? from.said : (await q.query<Row>('SELECT details FROM fh.identity_request WHERE id = $1', [from.waited]))[0]?.details;
        wrote = (await writeOwnDetails(q, snap, { sub: user.sub, personId }, (page) => ownDetailsOf(page, profile, typedIn(isPlainObject(claimed) ? claimed.typed : undefined)), now(), deps.log)) !== null;
        if ('said' in from) await keepClaim(q, user.sub, personId, from.said, now());
        brought = await settleOn(q, user.sub, personId, now(), atOnce);
        const root = user.isAdmin && (await plantRoot(q, personId, at));
        await writeAudit(q, now(), user, { action: 'identity-self-confirmed', kind: 'account', target: user.sub, reason: '', detail: { person: personId, ...(root ? { root: true } : {}) } });
        return true;
      });
    } catch (e) {
      // the same person claimed by two accounts at once: the unique rule lets one through
      if (isDuplicate(e)) return clash(personId, user.sub, TAKEN);
      throw e;
    }
    if (!done) return false;
    if (user.isAdmin || wrote || brought) tree.invalidate();
    deps.forgetUser(user.sub);
    await arrived(user.sub);
    await notify({ type: 'identity-self-confirmed', accountId: user.sub, personId });
    deps.log?.('identity_self_confirmed', { sub: user.sub });
    return true;
  }
  const TAKEN = 'That person is already linked to an account. Ask an administrator.';
  const RUN_OUT = 'That choice has run out. Search again.';

  /**
   * A claim that waits, of an account that may link itself: it is linked now. If the person cannot be theirs any more the
   * claim is closed by the account itself, which holds nothing against it, and they search again. Should it fail in any
   * other way it goes on waiting, for the next visit or an administrator.
   */
  async function openClaim(user: SessionUser): Promise<void> {
    const held = (await db.query<Row>("SELECT id, person_id, details FROM fh.identity_request WHERE account_id = $1 AND status = 'pending' AND person_id IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1", [user.sub]))[0];
    if (!held || !isClaim(held)) return;
    const profile = await profiles.get(user.sub, { fresh: true });
    if (profile.personId || (await claimRule(user.sub, profile)) === 'removed') return;
    const id = String(held.id);
    try {
      await linkSelf(user, String(held.person_id), { waited: id });
    } catch (e) {
      const why = e instanceof SetupError ? e.code : '';
      if (why === 'person_taken' || why === 'invalid_choice') {
        const fell = why === 'person_taken' ? 'taken' : 'gone';
        await db.execute("UPDATE fh.identity_request SET status = 'declined', details = $2, decided_at = $3, decided_by = $4, updated_at = $3 WHERE id = $1 AND status = 'pending'", [id, { ...(held.details as Record<string, unknown>), fell }, nowIso(), user.sub]);
        await resolved(id);
        deps.log?.('identity_claim_fell', { reason: fell });
      } else deps.log?.('identity_claim_not_opened', { reason: why || (e instanceof Error ? e.name : 'unknown') });
    }
  }

  /**
   * "Yes, this is me" from an account an administrator has said no to (`claimRule`): nothing is linked. The choice
   * becomes a pending identity request naming the person, for an administrator to approve or decline.
   * The account stays unlinked, and so limited to itself and the setup, until then. `typed`: what they searched with.
   */
  async function holdClaim(user: SessionUser, personId: string, typed: unknown): Promise<SetupStatus> {
    if ((await db.query('SELECT 1 FROM fh.account WHERE person_id = $1', [personId])).length) return refuse(409, 'person_taken', 'That person is already linked to an account. Ask an administrator.');
    const person = card(await tree.get(), personId);
    if (!person) return refuse(400, 'invalid_choice', 'That choice has run out. Search again.');
    const id = requestId(now());
    // what the member is shown back: the name and year they picked (never the person id, which stays in its column)
    const details = { claim: true, name: person.name, born: person.birthYear === null ? '' : String(person.birthYear), typed: typedIn(typed) };
    await oneRequest(user.sub, () => db.tx((q) => sendRequest(q, { id, sub: user.sub, details, personId })));
    await writeAudit(db, now(), user, { action: 'identity-claimed', kind: 'account', target: user.sub, reason: '', detail: { person: personId } });
    await notify({ type: 'identity-claim', accountId: user.sub, personId, refId: id });
    deps.log?.('identity_claim_held', { sub: user.sub });
    return done(user);
  }

  /**
   * "Not them", of a claim: they are somebody the administrators do not know yet, so the claim becomes a request to be
   * added, and all they have added stays with them. Of a request: it is declined for good, with the note.
   */
  async function decline(admin: SessionUser, request: Row, note: string | null): Promise<Record<string, unknown>> {
    const id = String(request.id), sub = String(request.account_id), at = nowIso();
    const profile = await profiles.get(sub, { fresh: true });
    const claim = isClaim(request) ? (request.details as Record<string, unknown>) : null;
    const next = claim && !profile.personId ? requestId(now()) : null;
    await db.tx(async (q) => {
      if (!(await q.execute("UPDATE fh.identity_request SET status = 'declined', note = $2, decided_at = $3, decided_by = $4, updated_at = $3 WHERE id = $1 AND status = 'pending'", [id, note, at, admin.sub]))) return refuse(409, 'already_decided', 'That request has already been decided.');
      if (claim && next) {
        const typed = typedIn(claim.typed);
        const name = typed.name || `${profile.givenName ?? ''} ${profile.familyName ?? ''}`.trim();
        await sendRequest(q, { id: next, sub, details: { name, birthSurname: typed.birthSurname || (profile.birthSurname ?? ''), born: typed.born, parents: typed.parents, spouse: '', relation: '', notThem: { name: String(claim.name ?? ''), note: note ?? '' } } });
      }
      await writeAudit(q, now(), admin, { action: 'identity-request-declined', kind: 'account', target: sub, reason: '', detail: claim ? { claim: true } : {} });
    });
    deps.forgetUser(sub);
    await resolved(id);
    if (next) await notify({ type: 'identity-request', accountId: sub, refId: next });
    return { id, status: 'declined', sub, ...(next ? { request: next } : {}) };
  }

  /** Keeps these people as the ones the account may say it is, a quarter of an hour, in place of any it was offered before; the handles, and what is shown. */
  async function offer(sub: string, personIds: readonly string[], typed: Record<string, string>): Promise<Candidate[]> {
    const snap = await tree.get(), refs: Record<string, string> = {};
    const candidates = personIds.map((id): Candidate => {
      const ref = randomBytes(9).toString('base64url');
      refs[ref] = id;
      return { ref, ...(card(snap, id) as PersonCard) };
    });
    await kv.put({ pk: `IDFIND#${sub}`, sk: 'META', type: 'identity-candidates', refs, typed, ttl: Math.floor(now() / 1000) + CANDIDATE_TTL_SECONDS });
    return candidates;
  }
  const joining = createJoining({
    db, kv, tree, now, log: deps.log, offer, atOnce,
    profileOf: (sub) => profiles.get(sub, { fresh: true }),
    refused: async (sub, profile) => (await claimRule(sub, profile)) === 'removed',
    async joined(user, personId) {
      deps.forgetUser(user.sub);
      await arrived(user.sub);
      await notify({ type: 'identity-self-confirmed', accountId: user.sub, personId, added: true });
      return done(user);
    },
  });

  /** The person an administrator adds for a member, with the parent links they chose. `typed`: what the member wrote of themselves. */
  async function makePerson(admin: SessionUser, body: Record<string, unknown>, typed: ReturnType<typeof typedIn>, reason: string): Promise<string> {
    if (!isPlainObject(body.person)) return refuse(400, 'invalid_input', 'Send the person to create as {person: {name, …}}, or {existingPersonId}.');
    // someone of the same full name is in the record already: only make a second one when the page says so
    const newName = typeof body.person.name === 'string' ? fullName(body.person.name) : '';
    if (newName && body.allowDuplicate !== true) {
      const snap = await tree.get();
      // the namesakes first, then whatever else is likely for what the member wrote
      const { namesakes, candidates } = namesakeCandidates(snap, { ...typed, name: String(body.person.name) }, await linkedPeople());
      if (namesakes.length) return refuse(409, 'namesake_exists', `${namesakeSaid(namesakes[0])} Link the account to that person, or send {allowDuplicate: true} to add a second person of that name.`, { candidates });
    }
    const parents = Array.isArray(body.parents) ? body.parents : [];
    // the admin service validates every field like any other new person; a member is living
    const person = await deps.admin.createPerson(admin, { person: { ...body.person, living: 1, parents }, reason }).catch((e: unknown) => {
      const err = e as { status?: number; code?: string; message?: string };
      return typeof err.status === 'number' ? refuse(err.status, String(err.code), String(err.message)) : Promise.reject(e);
    });
    return person.id;
  }
  /** Nobody is left in the record for an account that was not linked to them. */
  async function unmakePerson(admin: SessionUser, personId: string): Promise<void> {
    await db.tx(async (q) => {
      const plan = new Plan();
      await planDeletePerson(q, plan, personId);
      await plan.applyIn(q, { actor: { accountId: admin.sub, kind: 'account', label: admin.sub }, nowMs: now() });
    });
    tree.invalidate();
  }
  /** One administrator at a time decides who somebody is: making a person and linking the account to them are two steps. */
  async function deciding<T>(sub: string, run: () => Promise<T>): Promise<T> {
    const busy = { pk: `IDDECIDE#${sub}`, sk: 'META' };
    if (!(await kv.put({ ...busy, type: 'identity-decision', ttl: Math.floor(now() / 1000) + 60 }, { ifNotExists: true }))) return refuse(409, 'already_decided', 'Another administrator is deciding that request at this moment.');
    try {
      return await run();
    } finally {
      await kv.delete(busy.pk, busy.sk);
    }
  }

  /** Links the account to somebody in the record, or to the person made for it (with the parent links the admin chose), with all its member added while they waited. */
  async function approve(admin: SessionUser, request: Row, note: string | null, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = String(request.id), sub = String(request.account_id), at = nowIso();
    const profile = await profiles.get(sub, { fresh: true });
    if (profile.exists !== true) return refuse(404, 'not_found', 'That account no longer exists.');
    if (profile.personId) return refuse(409, 'already_linked', 'That account is linked to someone already. Look at it on the Accounts page.');
    // A claim (a group link's member picked themselves) is approved as it stands with no more than {decision: "approve"}.
    const claimed = isClaim(request) && typeof request.person_id === 'string' ? request.person_id : null;
    let personId: string;
    let made = false;
    if (claimed !== null && body.existingPersonId === undefined && body.person === undefined) {
      if (!(await db.query('SELECT 1 FROM fh.person WHERE id = $1 AND hidden_at IS NULL', [claimed])).length) return refuse(400, 'invalid_person', 'The person they chose is no longer in the record. Link the account to someone else, or say “not them”.');
      personId = claimed;
    } else if (body.existingPersonId !== undefined) {
      // an account belongs to someone living who is not a child, as for an invite or a link
      if (!isId(body.existingPersonId) || !(await db.query('SELECT 1 FROM fh.person WHERE id = $1 AND hidden_at IS NULL AND is_living = true AND is_minor = false', [body.existingPersonId])).length) return refuse(400, 'invalid_person', 'Choose someone in the record who is living and not a child.');
      personId = body.existingPersonId;
    } else {
      personId = await makePerson(admin, body, typedIn(request.details), `Identity request ${id}`);
      made = true;
    }
    let settled = false;
    try {
      await db.tx(async (q) => {
        if (!(await q.execute("UPDATE fh.identity_request SET status = 'approved', note = $2, person_id = $3, decided_at = $4, decided_by = $5, updated_at = $4 WHERE id = $1 AND status = 'pending'", [id, note, personId, at, admin.sub]))) return refuse(409, 'already_decided', 'That request has already been decided.');
        // (it had one request at a time; should there be another, this answers that too)
        await answerRequests(q, sub, personId, admin.sub, at);
        const brought = await settleOn(q, sub, personId, now(), atOnce);
        // An administrator linked the account to somebody its member has not been shown: they are asked "Is this you?" once,
        // at their next request. Not of the very person they chose themselves, nor of one made of what they wrote.
        settled = (claimed !== null && personId === claimed) || (made && brought);
        const linked = await q.execute(
          "UPDATE fh.account SET person_id = $2, status = CASE WHEN status = 'unlinked' THEN 'active' ELSE status END, link_state = 'confirmed', link_decided_at = $3, link_decided_by = $4, identity_settled_at = $5, setup_state = CASE WHEN $5::timestamptz IS NOT NULL AND setup_state = 'confirm-identity' THEN 'details' ELSE setup_state END, updated_at = $3 WHERE id = $1 AND person_id IS NULL",
          [sub, personId, at, admin.sub, settled ? at : null],
        );
        if (!linked) return refuse(409, 'already_linked', 'That account has just been linked to someone, or is gone. Look at it on the Accounts page.');
        await writeAudit(q, now(), admin, { action: 'identity-request-approved', kind: 'account', target: sub, reason: '', detail: { person: personId, ...(claimed !== null ? { claim: true } : {}) } });
      });
    } catch (e) {
      if (made) await unmakePerson(admin, personId);
      if (isDuplicate(e)) return clash(personId, sub, 'That person already has an account. One account per person.');
      throw e;
    }
    tree.invalidate();
    deps.forgetUser(sub);
    await arrived(sub);
    return { id, status: 'approved', sub, personId, ...(claimed !== null || made ? { settled } : {}) };
  }

  return {
    status,
    notify,
    arrived,

    ...joining,

    async visit(user) {
      await openClaim(user);
      return status(user);
    },

    async confirmIdentity(user, body) {
      const answer = isPlainObject(body) ? body.confirm : undefined;
      if (typeof answer !== 'boolean') return refuse(400, 'invalid_input', 'Answer with {confirm: true} or {confirm: false}.');
      const profile = await profiles.get(user.sub, { fresh: true });
      if (identitySettled(profile) && (answer || !(await mayDecline(user.sub, profile)))) return status(user);
      if (typeof profile.personId !== 'string' || !profile.personId) return refuse(409, 'no_link', 'Your account is not tied to anyone yet. Tell us who you are instead.');
      const personId = profile.personId;
      if (answer) {
        await db.tx(async (q) => {
          await q.execute("UPDATE fh.account SET identity_settled_at = $2, setup_state = CASE WHEN setup_state = 'confirm-identity' THEN 'details' ELSE setup_state END, updated_at = $2 WHERE id = $1 AND person_id = $3", [user.sub, nowIso(), personId]);
          const root = user.isAdmin && (await plantRoot(q, personId, nowIso()));
          await writeAudit(q, now(), user, { action: 'identity-confirmed', kind: 'account', target: user.sub, reason: '', detail: { how: 'asked', ...(root ? { root: true } : {}) } });
        });
        if (user.isAdmin) tree.invalidate();
        deps.log?.('identity_confirmed', { sub: user.sub });
      } else {
        // "No, that is not me": the link goes, and the administrators hear of it
        await profiles.unlink(user.sub, user.sub);
        tree.invalidate();
        if (identitySettled(profile)) await deps.declined?.(user.sub);
        await writeAudit(db, now(), user, { action: 'identity-declined', kind: 'account', target: user.sub, reason: '' });
        await notify({ type: 'identity-declined', accountId: user.sub, personId });
        // (what they had added there is theirs again, and not in the queue)
        await arrived(user.sub);
        deps.log?.('identity_declined', { sub: user.sub });
      }
      return done(user);
    },

    async findMe(user, body) {
      const profile = await profiles.get(user.sub, { fresh: true });
      if (typeof profile.personId === 'string' && profile.personId) return refuse(409, 'already_linked', 'Your account is tied to someone already.');
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Give your full name and your date (or year) of birth.');
      const name = asText(body.name, { min: 3, max: 120, noAngles: true });
      const birthSurname = body.birthSurname === undefined || body.birthSurname === null || body.birthSurname === '' ? '' : asText(body.birthSurname, { max: 80, noAngles: true });
      const born = asText(body.born, { min: 4, max: 40 });
      const parentName = body.parentName === undefined || body.parentName === null || body.parentName === '' ? '' : asText(body.parentName, { max: 120, noAngles: true });
      const year = yearIn(born);
      // both are needed, always: a name alone, or a year alone, is a way to browse the family
      if (name === null || birthSurname === null || parentName === null || words(name).length < 2) return refuse(400, 'invalid_input', 'Give your full name: a first name and a surname.');
      if (year === null) return refuse(400, 'invalid_input', 'Give your date of birth, or at least the year.');
      const rule = await claimRule(user.sub, profile);
      if (rule === 'removed') return refuse(403, 'ask_administrator', 'An administrator has to say who you are in the family tree. Tell them who you are, and they link your account.');
      if (!(await allowToday(kv, user.sub, 'find-me', FIND_ATTEMPTS_PER_DAY, now()))) return refuse(429, 'too_many_attempts', 'That is enough tries for today. Ask an administrator to link your account, or try again tomorrow.');

      const snap = await tree.get();
      const idx = snap.index;
      const parentWords = words(parentName);
      const linked = await linkedPeople();
      const scored: { i: number; tier: number; parent: boolean; score: number }[] = [];
      for (let i = 0; i < idx.people.length; i++) {
        const p = idx.people[i];
        // never someone who has died or is a child
        if (p.died || p.minor === 1) continue;
        const theirs = yearIn(p.born?.d);
        let tier: number;
        if (theirs === year) {
          // born in that very year, and the name fits (close is enough: the year backs it up)
          if (!nameScore({ name, birthSurname }, p)) continue;
          tier = 0;
        } else if (rule !== 'invited' && theirs === null && p.living === 1 && !linked.has(p.id) && strictName({ name, birthSurname }, p)) {
          // no birth year on record, so the year cannot contradict it: living, no account yet, and the name
          // matches strictly (the surname, and the first or a known name)
          tier = 1;
        } else continue;
        scored.push({ i, tier, parent: parentFits(idx, i, parentWords), score: nameScore({ name, birthSurname }, p) });
      }
      // name and year first, then name only; within each, a parent who matches, then the closer name
      scored.sort((a, b) => a.tier - b.tier || Number(b.parent) - Number(a.parent) || b.score - a.score || a.i - b.i);
      const top = scored.slice(0, MAX_CANDIDATES);
      const candidates = await offer(user.sub, top.map(({ i }) => idx.people[i].id), { name, birthSurname, born: born ?? '', parents: parentName });
      // counts only: never the name or the date that was typed
      deps.log?.('identity_search', { sub: user.sub, candidates: candidates.length, matched: scored.length, nameOnly: scored.filter((x) => x.tier === 1).length });
      const used = await kv.get<{ pk: string; sk: string; n?: number }>(`RATE#${user.sub}`, `find-me#${nowIso().slice(0, 10)}`);
      return { candidates, attemptsLeft: Math.max(0, FIND_ATTEMPTS_PER_DAY - Number(used?.n ?? 0)) };
    },

    async claim(user, body) {
      const ref = isPlainObject(body) && typeof body.ref === 'string' ? body.ref : '';
      const profile = await profiles.get(user.sub, { fresh: true });
      if (typeof profile.personId === 'string' && profile.personId) return refuse(409, 'already_linked', 'Your account is tied to someone already.');
      // single use: the handles are gone once one is presented, right or wrong
      const found = await kv.take<{ pk: string; sk: string; refs?: Record<string, string>; typed?: unknown }>(`IDFIND#${user.sub}`, 'META');
      const personId = found?.refs && Object.prototype.hasOwnProperty.call(found.refs, ref) ? found.refs[ref] : undefined;
      if (!personId) return refuse(400, 'invalid_choice', 'That choice has run out. Search again.');
      if ((await claimRule(user.sub, profile)) === 'removed') return holdClaim(user, personId, found?.typed);
      const person = card(await tree.get(), personId);
      if (!person) return refuse(400, 'invalid_choice', RUN_OUT);
      await linkSelf(user, personId, { said: { name: person.name, born: person.birthYear === null ? '' : String(person.birthYear), typed: typedIn(found?.typed) } });
      return done(user);
    },

    async requestPerson(user, body) {
      const profile = await profiles.get(user.sub, { fresh: true });
      if (typeof profile.personId === 'string' && profile.personId) return refuse(409, 'already_linked', 'Your account is tied to someone already.');
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Tell us your name, when you were born and how you are related.');
      const field = (v: unknown, max: number, min = 0): string | null => (v === undefined || v === null || v === '' ? (min ? null : '') : asText(v, { min, max, multiline: max > 200 }));
      const details = { name: field(body.name, 120, 3), birthSurname: field(body.birthSurname, 80), born: field(body.born, 40), parents: field(body.parents, 300), spouse: field(body.spouse, 200), relation: field(body.relation, 1000, 3) };
      if (Object.values(details).some((v) => v === null) || /[<>]/.test(`${details.name}${details.birthSurname}`)) {
        return refuse(400, 'invalid_input', 'Give your full name and say how you are related to the family (your parents\' or your husband\'s or wife\'s names).');
      }
      // they were not who they said they were: that request waits, and this is how they are related
      const asked = (await db.query<Row>("SELECT id, details FROM fh.identity_request WHERE account_id = $1 AND status = 'pending'", [user.sub]))[0];
      const notThem = asked && isPlainObject(asked.details) ? asked.details.notThem : undefined;
      if (notThem) {
        if (!(await allowToday(kv, user.sub, 'identity-words', REQUEST_WORDS_PER_DAY, now()))) return refuse(429, 'too_many_attempts', 'That is enough changes for today. What you sent before is with the administrators.');
        await db.execute("UPDATE fh.identity_request SET details = $2, updated_at = $3 WHERE id = $1 AND status = 'pending'", [asked.id, { ...details, notThem }, nowIso()]);
        deps.log?.('identity_request_words', { sub: user.sub });
        return done(user);
      }
      const id = requestId(now());
      await oneRequest(user.sub, () => db.tx((q) => sendRequest(q, { id, sub: user.sub, details })));
      await notify({ type: 'identity-request', accountId: user.sub, refId: id });
      deps.log?.('identity_requested', { sub: user.sub });
      return done(user);
    },

    async addSelf(user, body) {
      if (!user.isAdmin) return refuse(403, 'forbidden', 'Only an administrator can add themselves. Tell the administrators who you are, and they add you.');
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Give your full name.');
      const name = asText(body.name, { min: 3, max: 120, noAngles: true });
      const birthSurname = body.birthSurname === undefined || body.birthSurname === null || body.birthSurname === '' ? '' : asText(body.birthSurname, { max: 80, noAngles: true });
      const born = body.born === undefined || body.born === null || body.born === '' ? '' : asText(body.born, { min: 4, max: 40 });
      const sex = body.sex === undefined || body.sex === null || body.sex === '' ? null : body.sex === 'F' || body.sex === 'M' ? body.sex : undefined;
      if (name === null || birthSurname === null || words(name).length < 2) return refuse(400, 'invalid_input', 'Give your full name: a first name and a surname.');
      if (born === null || (born !== '' && yearIn(born) === null)) return refuse(400, 'invalid_input', 'Give your date of birth, or the year, or leave it empty.');
      if (sex === undefined) return refuse(400, 'invalid_input', 'sex is F or M, or left out.');
      const profile = await profiles.get(user.sub, { fresh: true });
      if (typeof profile.personId === 'string' && profile.personId) return refuse(409, 'already_linked', 'Your account is tied to someone already.');
      if (body.allowDuplicate !== true) {
        const { namesakes, candidates } = namesakeCandidates(await tree.get(), { name, birthSurname, born }, await linkedPeople());
        if (namesakes.length) return refuse(409, 'namesake_exists', `${namesakeSaid(namesakes[0])} If that is you, link your account to them on the Accounts page; if not, send {allowDuplicate: true}.`, { candidates });
      }
      // making the person and linking the account are two steps: a second press of the button must not make a second person
      const busy = { pk: `ADDSELF#${user.sub}`, sk: 'META' };
      if (!(await kv.put({ ...busy, type: 'add-self', ttl: Math.floor(now() / 1000) + 60 }, { ifNotExists: true }))) return refuse(409, 'busy', 'You are being added already. Wait a moment, then open this page again.');
      try {
        const saying = <T>(p: Promise<T>): Promise<T> =>
          p.catch((e: unknown) => {
            const err = e as { status?: number; code?: string; message?: string };
            return typeof err.status === 'number' ? refuse(err.status, String(err.code), String(err.message)) : Promise.reject(e);
          });
        // their own word about themselves, and there is nobody who knows better: confirmed
        const person = await saying(deps.admin.createPerson(user, { person: { name, ...(sex ? { sex } : {}), ...(born ? { born: { d: born } } : {}), living: 1, status: 'confirmed', evidence: 'Entered by themselves.', parents: [] }, reason: 'Added themselves' }));
        if (birthSurname) await saying(deps.admin.editPerson(user, person.id, { names: { birthSurname } }));
        const at = nowIso(), parts = splitName(name);
        await db.tx(async (q) => {
          const linked = await q.execute(
            "UPDATE fh.account SET person_id = $2, status = 'active', link_state = 'confirmed', link_decided_at = $3, link_decided_by = $1, identity_settled_at = $3, setup_state = 'details', given_name = COALESCE(given_name, $4), family_name = COALESCE(family_name, $5), birth_surname = COALESCE(birth_surname, $6), updated_at = $3 WHERE id = $1 AND person_id IS NULL",
            [user.sub, person.id, at, parts.given, parts.surname, birthSurname || null],
          );
          if (!linked) return refuse(409, 'already_linked', 'Your account is tied to someone already.');
          // a request they had sent to themselves is answered by this
          await answerRequests(q, user.sub, person.id, user.sub, at);
          await settleOn(q, user.sub, person.id, now(), atOnce);
          const root = await plantRoot(q, person.id, at);
          await writeAudit(q, now(), user, { action: 'identity-confirmed', kind: 'account', target: user.sub, reason: '', detail: { how: 'added-themselves', person: person.id, ...(root ? { root: true } : {}) } });
        });
        tree.invalidate();
        await arrived(user.sub);
        deps.log?.('identity_added_self', { sub: user.sub });
      } finally {
        await kv.delete(busy.pk, busy.sk);
      }
      return done(user);
    },

    async step(user, body) {
      const step = isPlainObject(body) ? body.step : undefined;
      const action = isPlainObject(body) ? body.action : undefined;
      if (step !== 'details' && step !== 'picture' && step !== 'life') return refuse(400, 'invalid_input', 'step must be details, picture or life.');
      if (action !== 'done' && action !== 'skip') return refuse(400, 'invalid_input', 'action must be done or skip.');
      const profile = await profiles.get(user.sub, { fresh: true });
      if (!identitySettled(profile) && !(await isWaiting(db, user.sub))) return refuse(409, 'identity_required', 'Settle who you are first.');
      const skipped = new Set(profile.setupSkipped ?? []);
      if (action === 'skip') skipped.add(step);
      else skipped.delete(step);
      // the setup only moves forward; going back to add something later is the account page's job
      const current = SETUP_STATES.indexOf(profile.setupState === 'confirm-identity' ? 'details' : (profile.setupState ?? 'details'));
      const next = SETUP_STATES[Math.max(current, SETUP_STATES.indexOf(step) + 1)];
      await db.execute('UPDATE fh.account SET setup_state = $2, setup_skipped = $3, updated_at = $4 WHERE id = $1', [user.sub, next, [...skipped], nowIso()]);
      return done(user);
    },

    async declineResearch(user) {
      const profile = await profiles.get(user.sub, { fresh: true });
      if (!identitySettled(profile) && !(await isWaiting(db, user.sub))) return refuse(409, 'identity_required', 'Settle who you are first.');
      // only an unanswered question is answered: consent that is on stays on (switching it off is the account page's job)
      if (profile.researchConsent !== true && !profile.researchConsentAt) {
        await db.execute('UPDATE fh.account SET research_consent_at = $2, updated_at = $2 WHERE id = $1 AND research_consent = false AND research_consent_at IS NULL', [user.sub, nowIso()]);
        deps.log?.('research_question', { answer: 'not-now' });
      }
      return done(user);
    },

    async identityQueue(after = '') {
      const snap = await tree.get();
      const self = await db.query<Row>("SELECT id, email, given_name, family_name, birth_surname, person_id, identity_settled_at FROM fh.account WHERE link_state = 'self-confirmed' ORDER BY identity_settled_at DESC LIMIT 200");
      // (an id begins with the time it was made at, so ids are in the order the requests came)
      const found = await db.query<Row>("SELECT r.id, r.account_id, r.details, r.person_id, r.created_at, a.email FROM fh.identity_request r JOIN fh.account a ON a.id = r.account_id WHERE r.status = 'pending' AND r.id > $1 ORDER BY r.id LIMIT $2", [after, IDENTITY_PAGE + 1]);
      const requests = found.slice(0, IDENTITY_PAGE);
      const total = Number((await db.query<Row>("SELECT count(*) AS n FROM fh.identity_request r JOIN fh.account a ON a.id = r.account_id WHERE r.status = 'pending'"))[0].n);
      const linked = requests.length || self.length ? await linkedPeople() : new Set<string>();
      const added = await addedBy(db, [...new Set(requests.map((r) => String(r.account_id)))]);
      const links: Record<string, unknown>[] = [];
      for (const a of self) {
        const sub = String(a.id), personId = String(a.person_id), name = `${a.given_name ?? ''} ${a.family_name ?? ''}`.trim(), person = card(snap, personId);
        const said = await claimOf(db, sub, personId), join = await joinOf(db, sub, personId), inTree = (id: string) => snap.index.pos.has(id);
        // what they say of themselves, should they turn out to be somebody else: the name on their account, and what they had searched with
        const typed = typedIn((said?.details as Record<string, unknown> | undefined)?.typed);
        const wrote = { ...typed, name: name || typed.name, birthSurname: typed.birthSurname || String(a.birth_surname ?? '') };
        links.push({
          sub, email: a.email, name, personId, personName: person?.name ?? null, since: iso(a.identity_settled_at as Date | null),
          birthYear: person?.birthYear ?? null,
          parents: person?.parents ?? [],
          added: await addedAs(db, sub, personId),
          details: wrote,
          candidates: likelyPeople(snap, wrote, linked).filter((c) => c.personId !== personId),
          // they added themselves: as what, through whom, and who else in the record has that very name
          ...(join ? {
            join: {
              relation: join.relation, sex: join.sex ?? null, placed: !join.unplaced,
              relative: { personId: inTree(join.relativeId) ? join.relativeId : null, name: join.relativeName },
              parent: join.parent ? { personId: join.parent.id && inTree(join.parent.id) ? join.parent.id : null, name: join.parent.name, made: join.parent.made === true } : null,
              siblingOf: join.siblingOf?.name ?? null,
            },
            namesakes: namesakeCandidates(snap, { name: person?.name ?? wrote.name }, linked).namesakes.filter((n) => n.personId !== personId).slice(0, MAX_CANDIDATES),
          } : {}),
        });
      }
      return {
        selfConfirmed: links,
        // each with the entries already in the record it may be about, so that nobody is added twice
        requests: requests.map((r) => {
          // somebody who picked themselves and has to wait: who they say they are, for one tap
          const claimed = isClaim(r) && typeof r.person_id === 'string' ? r.person_id : null;
          const person = claimed ? card(snap, claimed) : null;
          return {
            id: r.id,
            sub: r.account_id,
            email: r.email,
            details: r.details,
            created: iso(r.created_at as Date),
            // how much they have filled in meanwhile: how many, and nothing of what
            added: added.get(String(r.account_id)),
            kind: claimed ? 'claim' : 'request',
            ...(claimed ? { claim: { personId: claimed, name: person?.name ?? null, birthYear: person?.birthYear ?? null, parents: person?.parents ?? [], hasAccount: linked.has(claimed) } } : {}),
            candidates: likelyPeople(snap, typedIn(r.details), linked),
          };
        }),
        total,
        more: found.length > requests.length ? String(requests[requests.length - 1].id) : null,
      };
    },

    async decideRequest(admin, id, body) {
      if (!isPlainObject(body) || (body.decision !== 'approve' && body.decision !== 'decline')) return refuse(400, 'invalid_input', 'decision must be "approve" or "decline".');
      const first = isId(id) ? (await db.query<Row>('SELECT account_id FROM fh.identity_request WHERE id = $1', [id]))[0] : undefined;
      if (!first) return refuse(404, 'not_found', 'No such request.');
      const sub = String(first.account_id);
      return deciding(sub, async () => {
        const request = (await db.query<Row>('SELECT * FROM fh.identity_request WHERE id = $1', [id]))[0];
        if (request?.status !== 'pending') return refuse(409, 'already_decided', 'That request has already been decided.');
        const note = body.note === undefined || body.note === null || body.note === '' ? null : asText(body.note, { max: 1000, multiline: true });
        return body.decision === 'decline' ? decline(admin, request, note) : approve(admin, request, note, body);
      });
    },

    async addInstead(admin, sub, body) {
      const was = typeof body.personId === 'string' ? body.personId : '';
      const moved = () => refuse(409, 'link_changed', 'That account has been decided about since the page was loaded. Reload and look again.');
      return deciding(sub, async () => {
        const profile = await profiles.get(sub, { fresh: true });
        if (!was || profile.personId !== was || profile.linkStatus !== 'pending') return moved();
        const typed = typedIn(((await claimOf(db, sub, was))?.details as Record<string, unknown> | undefined)?.typed);
        const personId = await makePerson(admin, body, typed, 'Somebody who was not who they said they were');
        try {
          await profiles.relink(sub, personId, admin.sub, { was: { personId: was, unconfirmed: true }, settled: true });
        } catch (e) {
          await unmakePerson(admin, personId);
          if (e instanceof AccountError) return moved();
          throw e;
        }
        return { personId };
      });
    },

    async notices() {
      return (await docs.list<AdminNotice>('admin-notice', { reverse: true, limit: 200 })).map((d) => d.body);
    },

    async dismissNotice(id) {
      await docs.remove('admin-notice', id);
    },
    resolved,
  };
}
