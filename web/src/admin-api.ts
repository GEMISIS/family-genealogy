/* The administrators' side of accounts, identity, members' own contributions, hiding and the change log:
   the shapes the API answers with and the typed calls (api mode only).

   The shapes are those of services/api/src/routes/admin.ts, routes/setup.ts, core/admin.ts (`ChangeView`,
   `hidden`), core/setup.ts (`AdminNotice`, `identityQueue`) and core/story.ts (`queue`, `decide`). The review
   queue of suggestions, the help-wanted proposals and the invites keep their calls in store.ts
   (`store.admin.*`), which still match the API; a decision that carries the administrator's edited version of
   a chapter, a journey or a fact (core/suggestions.ts, `DecisionInput`) is `adminApi.decideEdited` here. */
import { api, enc, qs } from './store.ts';
import type { SetupState } from './setup-api.ts';
import type { JourneyRecord } from './journeys-api.ts';
import type { StoryDraft } from './stories-api.ts';
import type { DecisionInput, LinkStatus, OkAnswer, Suggestion } from './types.ts';

// ---------------------------------------------------------------------------------------------
// accounts
// ---------------------------------------------------------------------------------------------

/** One account, as `GET /api/admin/users` lists it. */
export interface AdminAccount {
  sub: string;
  email: string;
  name: string;
  birthSurname: string;
  /** DISABLED, PENDING (registered, the emailed code not entered yet), UNLINKED, or the identity provider's own status. */
  status: string;
  /** Read from the `admins` group of the user pool. */
  isAdmin: boolean;
  created: string;
  personId: string | null;
  personName: string | null;
  /** Made in the user pool without saying who it is, and not linked yet: it sees no family data. */
  unlinked: boolean;
  /** `confirmed`: an administrator's link. `pending`: the member found themselves; not confirmed yet. `none`: unlinked. */
  linkStatus: LinkStatus;
  /** The member has answered "Is this you?" with yes (a link they found themselves is settled from the start). */
  settled: boolean;
  /** The step their first sign-in is at. */
  setup: SetupState;
  researchConsent: boolean;
  researchConsentAt: string | null;
  /** The second factor, as recorded when it was set up through the site or, for one set up in the user pool, the
      first time it was used. null: none on record (not set up yet, not used yet, or reset). */
  mfa: 'totp' | 'email' | 'totp+email' | null;
  mfaSetAt: string | null;
  mfaResetAt: string | null;
  /** The last sign-in or renewal of the session, to the quarter hour. */
  lastSeenAt: string | null;
  /** The administrator's account id (or a word such as "local" for a seeded account). */
  invitedBy: string | null;
}

/** An account without a person (`GET /api/admin/users/unlinked`). */
export interface UnlinkedAccount {
  sub: string;
  email: string;
  name: string;
  isAdmin: boolean;
  created: string;
  lastSeenAt: string | null;
  /** The person named when the account was made in the user pool, if any. */
  suggestedPersonId: string | null;
}

export interface LinkAnswer {
  ok: true;
  personId: string | null;
  linkStatus: LinkStatus;
  /** When it was a link the member had made themselves, to somebody they were not. */
  left?: LeftBehind;
}

/** A person as the administrators' own search lists them (`GET /api/admin/people`). */
export interface AdminPersonHit {
  id: string;
  name: string;
  years: string;
  rel: string;
  living: boolean;
  minor: boolean;
  died: boolean;
}

// ---------------------------------------------------------------------------------------------
// identity and notices
// ---------------------------------------------------------------------------------------------

/** A link a member made themselves ("Yes, this is me"): they are in as that person, and an administrator says whether it is right. */
export interface SelfConfirmedLink {
  sub: string;
  email: string;
  name: string;
  personId: string;
  personName: string | null;
  since: string | null;
  birthYear: number | null;
  parents: string[];
  /** How much of their own they have added there; `onPage`: how much of it is on the page, `waiting`: how much waits for an administrator. The rest was declined, or is hidden. */
  added: { homes: number; events: number; pictures: number; onPage: number; waiting: number };
  /** Should they be somebody else: the name on their account, and what they had searched with. */
  details: IdentityRequestDetails;
  /** Who else they may be, closest first. */
  candidates: IdentityCandidate[];
  /** They were not in the tree, and added themselves as a relative of somebody who is (services/api/src/core/joining.ts). */
  join?: {
    relation: string;
    sex: string | null;
    /** false: nobody could be found to tie them to, and an administrator places them */
    placed: boolean;
    relative: { personId: string | null; name: string };
    /** the parent in between; `made`: added with them */
    parent: { personId: string | null; name: string; made: boolean } | null;
    siblingOf: string | null;
  };
  /** With `join`: others in the record of that very name. */
  namesakes?: IdentityCandidate[];
}

/** What stays on the page of the person a member was not: entries of theirs that are on it, and changes to it they had asked for. */
export interface LeftBehind {
  personId: string;
  onPage: number;
  changes: number;
  /** They had added that person themselves, who is out of the tree now, and the parent they had named, unless others hang on that one. */
  gone?: { parent?: { name: string; stays: boolean } };
}

/** What a member wrote when nobody in the tree matched them. Free text throughout. */
export interface IdentityRequestDetails {
  name?: string;
  birthSurname?: string;
  born?: string;
  parents?: string;
  spouse?: string;
  relation?: string;
  /** They had said they were somebody in the tree, and an administrator said they are not. */
  notThem?: { name: string; note: string; added?: { relation: string; relative: string } };
}

/** An entry already in the record that a request may be about (core/setup.ts `LikelyPerson`). */
export interface IdentityCandidate {
  personId: string;
  name: string;
  born: number | null;
  died: number | null;
  living: boolean;
  minor: boolean;
  parents: string[];
  hasAccount: boolean;
  match: 'name-and-year' | 'name' | 'name-other-year';
}

export interface IdentityRequest {
  id: string;
  sub: string;
  email: string;
  details: IdentityRequestDetails | null;
  created: string | null;
  /** How much they have added about themselves while they wait (nothing of what: it is reviewed once the account is linked). */
  added?: { homes: number; events: number; pictures: number };
  /** Likely existing entries, closest first, at most ten. */
  candidates?: IdentityCandidate[];
  /** `claim`: someone picked themselves in the tree and waits for you to approve it (an administrator had said no to them before, or they have not been back since). */
  kind?: 'claim' | 'request';
  /** With `claim`: who they say they are. */
  claim?: { personId: string; name: string | null; birthYear: number | null; parents: string[]; hasAccount: boolean };
}

export interface IdentityQueue {
  selfConfirmed: SelfConfirmedLink[];
  /** the oldest ones, fifty at a time */
  requests: IdentityRequest[];
  /** how many requests wait in all */
  total: number;
  /** what asks for the next ones; null: these are the last */
  more: string | null;
}

/** The person an approval creates: `name` and whatever else a patch may set on a new person. */
export interface NewPersonInput {
  name: string;
  sex?: 'M' | 'F' | 'U';
  side?: string;
  group?: string;
  status?: string;
  born?: { d?: string; p?: string };
}

export type IdentityDecision =
  /* a claim is approved as it stands */
  | { decision: 'approve' }
  | { decision: 'approve'; existingPersonId: string }
  | { decision: 'approve'; person: NewPersonInput; parents?: string[]; allowDuplicate?: true }
  | { decision: 'decline'; note?: string };

export interface IdentityDecided {
  id: string;
  status: 'approved' | 'declined';
  sub: string;
  personId?: string;
  /** The member chose this person themselves, or the person was made of what they wrote, so they are not asked "Is this you?". */
  settled?: boolean;
}

export type NoticeType = 'identity-declined' | 'identity-self-confirmed' | 'identity-request' | 'identity-claim' | 'contribution' | 'import-held';

/** Something an administrator should look at. Nothing is emailed: the admin pages show these. */
export interface AdminNotice {
  id: string;
  at: string;
  type: NoticeType | string;
  accountId: string;
  personId?: string;
  refId?: string;
  /** of `identity-self-confirmed`: they added that person to the tree themselves */
  added?: true;
  /** of `import-held`: how many of each kind */
  held?: Record<string, number>;
}

// ---------------------------------------------------------------------------------------------
// members' own contributions
// ---------------------------------------------------------------------------------------------

export type ContributionStatus = 'pending' | 'approved' | 'declined';

export interface ContributionEvent {
  id: string;
  kind: string;
  date: string;
  year: number | null;
  endYear: number | null;
  place: string;
  text: string;
  /** Who can see it: `pending` its author and administrators, `approved` everyone signed in. */
  review: 'pending' | 'approved';
  /** What became of the contribution it was sent with. */
  status: ContributionStatus;
  /** Present (true) on an entry an administrator has hidden. */
  hidden?: boolean;
}

export interface ContributionPicture {
  id: string;
  /** `/api/story/pictures/{id}/file`: answers with a redirect to a five-minute link. */
  url: string;
  avatarUrl: string;
  width: number | null;
  height: number | null;
  caption: string;
  takenDate: string;
  takenYear: number | null;
  place: string;
  people: string[];
  profile: boolean;
  crop: { x: number; y: number; size: number } | null;
  review: 'pending' | 'approved';
  status: ContributionStatus;
  /** Present (true) on a picture an administrator has hidden. */
  hidden?: boolean;
}

export interface Contribution {
  id: string;
  status: ContributionStatus;
  note: string;
  created: string | null;
  decidedAt: string | null;
  /** `gone`: the account it came from has been removed (its name is "A member", and there is no address). */
  by: { sub: string; name: string; email: string; gone?: true };
  personId: string;
  personName: string | null;
  events: ContributionEvent[];
  pictures: ContributionPicture[];
}

/** Which entries of a contribution a decision is about: approving names them, for only what was looked at is approved. */
export interface ContributionChoice {
  note?: string;
  events?: string[];
  pictures?: string[];
}

export interface ContributionDecided {
  /** The contribution that was asked about. */
  id: string;
  status: 'approved' | 'declined';
  /** How many entries and pictures the decision covered. */
  events: number;
  pictures: number;
  /** How many go on waiting under `id` (0: `id` itself is decided). */
  remaining: number;
  /** The contribution that carries the decision: `id`, or a new one the entries named moved to. */
  decided: string;
}

// ---------------------------------------------------------------------------------------------
// a suggestion approved in the administrator's edited version
// ---------------------------------------------------------------------------------------------

/** A structured record as a decision carries it: `{type, …}` with the fields of that type (services/api/src/db/facts.ts).
    What a form does not edit (ids, source numbers) travels as the proposal had it. */
export type FactEdit = { type: string; [field: string]: unknown };

/** A chapter as a decision carries it: the draft's heading fields, and the body either rewritten or exactly as
    the API stored it (blocks this page does not know by name included). */
export type StoryEdit = Omit<StoryDraft, 'body'> & { body: readonly unknown[] };

/** An approval that publishes the administrator's version instead of what was sent: one of `story`, `journey`
    and `fact`, for a suggestion of that kind (`400 invalid_story | invalid_journey | invalid_fact` say what is
    wrong with it). */
export interface EditedDecision extends DecisionInput {
  decision: 'approve';
  story?: StoryEdit;
  journey?: JourneyRecord;
  fact?: FactEdit;
}

// ---------------------------------------------------------------------------------------------
// hiding and removing
// ---------------------------------------------------------------------------------------------

export type ModeratedKind = 'person' | 'field' | 'media' | 'event' | 'source-file' | 'upload' | 'suggestion' | 'account' | 'journey';

export interface ModerationTarget {
  kind: ModeratedKind;
  id: string;
  /** With `kind: "field"`: which field of the person. */
  field?: string;
}

export interface HiddenStamp {
  hiddenAt: string | null;
  /** The administrator's account id. */
  hiddenBy: string | null;
  /** The reason given when it was hidden ('' when none is on record: a file hidden with its suggestion). */
  reason: string;
}

/** Everything hidden now (`GET /api/admin/hidden`). */
export interface HiddenList {
  people: ({ id: string; name: string } & HiddenStamp)[];
  fields: ({ personId: string; name: string; field: string } & HiddenStamp)[];
  /** `people`: who is in the picture. */
  media: ({ id: string; caption: string; people: { id: string; name: string }[] } & HiddenStamp)[];
  /** Life entries: `name` is the person's, `origin` is record, research or self. */
  events: ({ id: string; personId: string; name: string; kind: string; date: string; place: string; text: string; origin: string } & HiddenStamp)[];
  sourceFiles: ({ id: string; source: number; role: string; page: number | null; name: string } & HiddenStamp)[];
  uploads: ({ id: string; name: string; suggestionId: string | null } & HiddenStamp)[];
  suggestions: ({ id: string; summary: string } & HiddenStamp)[];
  journeys: ({ id: string; title: string } & HiddenStamp)[];
}

export interface Removed {
  kind: ModeratedKind;
  id: string;
  /** How many stored versions of files were deleted. */
  versions: number;
  detail: Record<string, number | boolean | string>;
}

// ---------------------------------------------------------------------------------------------
// the change log
// ---------------------------------------------------------------------------------------------

export interface Change {
  id: string;
  at: string;
  /** The account that made the change; null for the import. */
  by: string | null;
  actor: string;
  table: string;
  rowId: string;
  action: string;
  /** The row before and after. Both null: an audit entry (it never had content), or a row a removal emptied. */
  before: unknown;
  after: unknown;
  suggestionId: string | null;
  reason: string | null;
  undoneAt: string | null;
  /** The id of the change this entry took back. */
  undoes: string | null;
  /** Whether `undo` can take it back (never what the import wrote: that is changed in the research files, or hidden). */
  canUndo: boolean;
  /** A member made it, not an administrator; and what the assistant it came through calls itself (absent: by hand). */
  member?: true;
  assistant?: string;
  /** Of a file fetched from the web for a member (`rowId` is the host): 'fetched', or why it gave nothing. */
  fetch?: { outcome: string; via: string; from?: string };
  /** Of `assistant-admin-changed`: an assistant (by its name, where that was kept) may now act as an administrator, or no longer. `one` false: an entry from when the choice was one for the whole account. */
  right?: { on: boolean; one: boolean; name: string | null; to?: string; host?: string };
  /** Of `assistant-connected`: an app (what it calls itself, and the host it sends people to: 'known', 'device', 'other') or a personal token. */
  connected?: { token: boolean; name: string | null; to?: string; host?: string };
  /** Of an invitation the site emailed: for whom, and to which address (null once that account was removed for good). */
  invited?: { personId: string; to: string | null };
}

export interface ChangeQuery {
  table?: string;
  row?: string;
  /** Only entries older than this id. */
  before?: string;
  limit?: number;
  /** Only what members changed. */
  members?: boolean;
}

// ---------------------------------------------------------------------------------------------
// the calls
// ---------------------------------------------------------------------------------------------

const user = (sub: string): string => '/api/admin/users/' + enc(sub);

export const adminApi = {
  accounts: (): Promise<AdminAccount[]> => api<AdminAccount[]>('GET', '/api/admin/users'),
  unlinked: (): Promise<UnlinkedAccount[]> => api<UnlinkedAccount[]>('GET', '/api/admin/users/unlinked'),
  /** Links or re-links: the member is asked "Is this you?" again and their research consent is switched off. */
  /** `living`: yes, they are, though the record does not say so (asked for by `409 not_marked_living`). */
  link: (sub: string, personId: string, living?: true): Promise<LinkAnswer> => api<LinkAnswer>('POST', user(sub) + '/link', { set: personId, ...(living ? { livingConfirmed: true } : {}) }),
  unlink: (sub: string): Promise<LinkAnswer> => api<LinkAnswer>('POST', user(sub) + '/link', { unlink: true }),
  /** Confirms a link the member made themselves. */
  confirmLink: (sub: string): Promise<LinkAnswer> => api<LinkAnswer>('POST', user(sub) + '/link', { confirm: true }),
  /** The three answers about a link a member made themselves. Each is refused (`link_changed`) once somebody has decided it. */
  yesThem: (x: SelfConfirmedLink): Promise<LinkAnswer> => api<LinkAnswer>('POST', user(x.sub) + '/link', { confirm: true, personId: x.personId }),
  notThem: (x: SelfConfirmedLink): Promise<LinkAnswer> => api<LinkAnswer>('POST', user(x.sub) + '/link', { unlink: true, personId: x.personId, unconfirmed: true }),
  someoneElse: (x: SelfConfirmedLink, who: { existingPersonId: string } | { person: NewPersonInput; parents?: string[]; allowDuplicate?: true }, living?: true): Promise<LinkAnswer> =>
    api<LinkAnswer>('POST', user(x.sub) + '/link', 'person' in who ? { add: who, personId: x.personId } : { set: who.existingPersonId, from: x.personId, unconfirmed: true, ...(living ? { livingConfirmed: true } : {}) }),
  /** Changes membership of the user pool's `admins` group. */
  setAdmin: (sub: string, isAdmin: boolean): Promise<OkAnswer> => api<OkAnswer>('POST', user(sub) + '/admin', { isAdmin }),
  setDisabled: (sub: string, disabled: boolean, reason?: string): Promise<OkAnswer> => api<OkAnswer>('POST', user(sub) + '/disable', reason ? { disabled, reason } : { disabled }),
  /** Signs a member out of every browser; `assistants`: and ends their assistants and personal tokens. */
  signOut: (sub: string, assistants: boolean): Promise<OkAnswer> => api<OkAnswer>('POST', user(sub) + '/sign-out', { assistants }),
  /** "Help them sign in again"; `assistants`: and ends their assistants and personal tokens; `sent`: the email that tells them what to do went out. */
  resetMfa: (sub: string, assistants: boolean): Promise<OkAnswer & { sent?: boolean }> => api<OkAnswer & { sent?: boolean }>('POST', user(sub) + '/mfa-reset', { assistants }),
  removeAccount: (sub: string, reason: string): Promise<{ removed: Removed }> => api<{ removed: Removed }>('POST', user(sub) + '/remove', { reason }),
  /** People by name, for an administrator whose own account is not linked yet (the ordinary search is closed to them). */
  people: (q: string, limit = 8): Promise<AdminPersonHit[]> => api<{ people: AdminPersonHit[] }>('GET', '/api/admin/people' + qs({ q, limit })).then((j) => j.people || []),

  identity: (after?: string): Promise<IdentityQueue> => api<IdentityQueue>('GET', '/api/admin/identity' + (after ? '?after=' + enc(after) : '')).then((j) => { const requests = j.requests || []; return { selfConfirmed: j.selfConfirmed || [], requests, total: j.total || requests.length, more: j.more || null }; }),
  decideRequest: (id: string, body: IdentityDecision): Promise<IdentityDecided> => api<IdentityDecided>('POST', '/api/admin/identity/requests/' + enc(id) + '/decision', body),
  notices: (): Promise<AdminNotice[]> => api<{ notices: AdminNotice[] }>('GET', '/api/admin/notices').then((j) => j.notices || []),
  dismissNotice: (id: string): Promise<OkAnswer> => api<OkAnswer>('POST', '/api/admin/notices/' + enc(id) + '/dismiss', {}),

  contributions: (status: ContributionStatus): Promise<Contribution[]> => api<{ contributions: Contribution[] }>('GET', '/api/admin/contributions' + qs({ status })).then((j) => j.contributions || []),
  /** The entries and pictures named in `choice` (declining may leave both out, for the whole of it): with others left, those named move to a
      contribution of their own that carries the decision, and the rest go on waiting. */
  decideContribution: (id: string, decision: 'approve' | 'decline', choice: ContributionChoice = {}): Promise<ContributionDecided> =>
    api<ContributionDecided>('POST', '/api/admin/contributions/' + enc(id) + '/decision', { decision, ...choice }),
  /** Approves a suggestion of kind story, journey or fact in the administrator's edited version. */
  decideEdited: (id: string, body: EditedDecision): Promise<Suggestion> => api<{ suggestion: Suggestion }>('POST', '/api/admin/suggestions/' + enc(id) + '/decision', body).then((j) => j.suggestion),

  hidden: (): Promise<HiddenList> => api<HiddenList>('GET', '/api/admin/hidden'),
  hide: (t: ModerationTarget, reason: string): Promise<{ kind: ModeratedKind; id: string; hidden: boolean }> => api('POST', '/api/admin/hide', { ...t, reason }),
  unhide: (t: ModerationTarget): Promise<{ kind: ModeratedKind; id: string; hidden: boolean }> => api('POST', '/api/admin/unhide', { ...t }),
  /** For good: the rows, every stored version of the files, and what the change log kept of them. */
  remove: (t: ModerationTarget, reason: string): Promise<Removed> => api<{ removed: Removed }>('POST', '/api/admin/remove', { ...t, reason }).then((j) => j.removed),

  changes: (q: ChangeQuery): Promise<Change[]> => api<{ changes: Change[] }>('GET', '/api/admin/changes' + qs({ table: q.table, row: q.row, before: q.before, limit: q.limit, members: q.members ? 1 : undefined })).then((j) => j.changes || []),
  /** How much members have changed since this administrator last looked, and the newest entry they had seen then. */
  newChanges: (): Promise<{ count: number; seen: string | null }> => api('GET', '/api/admin/changes/new'),
  sawChanges: (upTo: string): Promise<unknown> => api('POST', '/api/admin/changes/seen', { upTo }),
  /** Takes a change back; the reason is kept on the undo's own entry. `force`: also when the row has changed again since. */
  undo: (id: string, reason: string, force?: boolean): Promise<{ undone: string; table: string; rowId: string }> => api('POST', '/api/admin/changes/' + enc(id) + '/undo', force ? { force: true, reason } : { reason }),
};
