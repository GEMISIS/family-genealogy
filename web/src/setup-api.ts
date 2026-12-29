/* The first-sign-in setup: the shapes the API answers with and the typed calls (api mode only).

   The shapes are those of services/api/src/core/setup.ts (`SetupStatus`, `PersonCard`, `Candidate`,
   `IdentityRequestView`) and the routes are those of services/api/src/routes/setup.ts. Nothing here
   touches the family record: before identity is settled only `/api/setup*` are open, and, while a request about it waits
   for an administrator, the member's own name, story and pictures (services/api/src/router.ts, `WAITING`). */
import { api } from './store.ts';

/** Where the setup stands. `confirm-identity` until the account's person is settled. `research` ("May relatives
    research your branch of the family?") is not stored: it is current while a settled member past "Your details" has
    research consent off and has never answered it, and it is the one step a member who finished the setup before it
    existed is asked (once, alone). */
export type SetupState = 'confirm-identity' | 'details' | 'research' | 'picture' | 'life' | 'done';
/** The steps a member walks through (every state but `done`). */
export type SetupStepId = Exclude<SetupState, 'done'>;
/** The steps after identity: the ones `POST /api/setup/step` moves past. */
export type SetupLaterStep = 'details' | 'picture' | 'life';
export type SetupStepStatus = 'todo' | 'current' | 'done' | 'skipped';

export interface SetupStep {
  id: SetupStepId;
  status: SetupStepStatus;
}

/** All that is shown of a person before identity is settled. */
export interface SetupPersonCard {
  name: string;
  birthYear: number | null;
  parents: string[];
}

/** One answer to "who are you": `ref` is an opaque handle for `claim` (15 minutes, this account, single use), never a person id. */
export interface SetupCandidate extends SetupPersonCard {
  ref: string;
}

/** What the member wrote in a request, as the API keeps it: every part is there, '' when it was left empty. */
export interface SetupRequestDetails {
  name: string;
  birthSurname: string;
  born: string;
  parents: string;
  spouse: string;
  relation: string;
  /** They had said they were somebody in the tree, and an administrator says they are not: who that was, and the administrator's note. */
  notThem?: { name: string; note: string;
    /** They had added themselves to the tree, as this to that relative, and the entry was taken off it again. */
    added?: { relation: string; relative: string } };
  /** Of a claim nobody turned down: the person they had chosen has an account by now (`taken`), or is not in the record (`gone`). */
  fell?: 'taken' | 'gone';
}

/** How much a member has added about themselves while they wait. */
export interface SetupAdded {
  homes: number;
  events: number;
  pictures: number;
}

/** A request to the administrators from someone the record does not have yet. */
export interface SetupIdentityRequest {
  id: string;
  status: 'pending' | 'approved' | 'declined';
  /** The administrator's note (with a declined request); empty when there is none. */
  note: string;
  /** ISO time the request was sent. */
  created: string;
  decidedAt: string | null;
  /** What the member sent, as they typed it: shown back to them only, in any browser of theirs. Absent only for
      a request stored without one. */
  details?: SetupRequestDetails;
  /** `claim`: the member picked themselves in the tree, and this one waits for an administrator to confirm it. `request`: they
      asked to be found or added. */
  kind?: 'claim' | 'request';
}

export type SetupIdentityMode = 'confirm' | 'find' | 'waiting' | 'settled';

export interface SetupIdentity {
  /** `confirm`: is this person you? `find`: tell us who you are. `waiting`: with the administrators. `settled`. */
  mode: SetupIdentityMode;
  /** With `confirm`: the person the account is tied to (by an invite, or by an administrator: also the person an
      administrator found or made in answer to a request). The member answers once; nothing is settled before. */
  person?: SetupPersonCard;
  /** With `settled`: they came with an invitation the site emailed, and were told who they are (`person`) instead of being asked.
      `confirm(false)` ("This is not me") is still taken. */
  welcome?: true;
  /** With `waiting`, when a request is pending (absent when the linked person cannot be shown: an administrator sorts it out). */
  request?: SetupIdentityRequest;
  /** With a request that waits, or was declined: what they have added meanwhile, which is kept for them. While one waits, `state` says which
      of the later steps they are at, and every one of them can be done. */
  added?: SetupAdded;
  /** With `find`: the member's last request, already decided (declined, with its note). */
  lastRequest?: SetupIdentityRequest;
  /** With `find`: an administrator has said no to them, so what they say of themselves waits for one. */
  approvalFirst?: boolean;
  /** With `find`: no search, only the note to the administrators (one of them took the link away, or declined a request). */
  askOnly?: boolean;
  /** With `find` and `waiting`: they may add themselves to the tree through a relative who is in it (setup-join.ts). */
  mayJoin?: true;
  /** With `find`, for an administrator: they add themselves to the tree instead of asking the administrators. `first`:
      there is nobody in the record yet, so there is nothing to search either. */
  addSelf?: 'first' | 'missing';
}

/** The answer of `GET /api/setup` and of every `POST /api/setup/*` except the search. */
export interface SetupStatus {
  state: SetupState;
  /** The steps in order. */
  steps: SetupStep[];
  /** Whether the account may see the family record yet. */
  settled: boolean;
  identity: SetupIdentity;
  /** How a member's own entries are published. */
  selfContributions: 'approve-first' | 'publish-then-review';
  /** The tree is built around this member: their ancestors are open for research whatever they answer about their branch. */
  root?: true;
}

/** `POST /api/setup/identity/search`: `name` needs a first name and a surname, `born` a year. */
export interface SetupSearch {
  name: string;
  birthSurname?: string;
  born: string;
  parentName?: string;
}

export interface SetupSearchResult {
  /** At most three. */
  candidates: SetupCandidate[];
  /** Searches left today for this account. */
  attemptsLeft: number;
}

/** `POST /api/setup/identity/add` (administrators): who they are, for a tree they are not in yet. */
export interface SetupAddSelf {
  name: string;
  birthSurname?: string;
  born?: string;
  sex?: string;
  /** somebody of the same name is on record, and it is not them */
  allowDuplicate?: true;
}

/* ---------- adding oneself through a relative (services/api/src/core/joining.ts) ---------- */
/** What the relative is to them. */
export type SetupRelation = 'parent' | 'spouse' | 'grandparent' | 'uncle-aunt';
/** `POST /api/setup/relative/search`: `name` needs a first name and a surname. */
export interface SetupRelativeSearch {
  relation: SetupRelation;
  name: string;
  born?: string;
  parentName?: string;
}
export interface SetupRelativeCard extends SetupPersonCard {
  deathYear: number | null;
  /** they have died, whether or not the year is on record */
  died: boolean;
}
/** `ref` is good for `chooseRelative` alone, and once: "This is me" does not take it. */
export interface SetupRelativeFound extends SetupRelativeCard {
  ref: string;
}
export interface SetupRelativeResult {
  /** At most three; `more`: there are others of that name. */
  candidates: SetupRelativeFound[];
  more: boolean;
  attemptsLeft: number;
}
/** `POST /api/setup/relative/choose`: who may be the parent in between (none for a parent or a partner), and, with an uncle or aunt,
    whose brother or sister a parent who is not listed may be. */
export interface SetupRelativeChosen {
  choice: string;
  relation: SetupRelation;
  relative: SetupRelativeCard;
  parents: { ref: string; name: string; birthYear: number | null; deathYear: number | null; of: string }[];
  sides: { ref: string; name: string }[];
}
export type SetupParentInBetween = { ref: string } | { name: string; sex?: string; living?: true; side?: string };
/** `POST /api/setup/relative/join`: `409 namesake_exists {candidates}` while somebody of that name is in the tree. */
export interface SetupJoin {
  choice: string;
  name: string;
  born?: string;
  birthSurname?: string;
  sex?: string;
  parent?: SetupParentInBetween;
  allowDuplicate?: true;
}

/** `POST /api/setup/identity/request`: free text; `name` and `relation` are required. */
export interface SetupPersonRequest {
  name: string;
  birthSurname?: string;
  born?: string;
  parents?: string;
  spouse?: string;
  relation: string;
}

/* What `GET /api/me` (and every answer that carries the user) says about the setup, added to the app's `User`:
   the router reads these before anything else, and shows nothing of the record until `settled` is true. */
declare module './types.ts' {
  interface User {
    /** "Is this you?" has been answered with yes. `false`: only the setup (and, for an administrator, the admin pages) is open. */
    settled?: boolean;
    /** The step the first-sign-in setup is at. */
    setup?: SetupState;
    /** Present (true) only for an account that is tied to nobody in the tree yet. */
    unlinked?: true;
  }
}

/** The id of the element in the setup page that the later steps are drawn into (see `SetupStepsView`). */
export const SETUP_STEP_BOX = 'setup-step';

/**
 * `v.setupSteps`, provided by story.ts: draws the step `status.state` (details, picture or life) into the element
 * with the id `SETUP_STEP_BOX`, which the setup page (setup.ts) has put on the page under its title, its list of
 * steps and its note on who sees what. It calls `refresh()` after each `POST /api/setup/step`: the shell then reads
 * `GET /api/setup` again and draws the next step, or opens the record when the setup is done. `n` is the page's
 * sequence number, for `A.current(n)`.
 */
export type SetupStepsView = (n: number, status: SetupStatus, refresh: () => void) => void;

/**
 * "Skip for now" on "Who are you?": remembered in this browser (local storage, so it outlasts the tab and a
 * sign-out) for the one account that chose it. It is a page state only and opens nothing: the API still refuses an
 * account tied to nobody everything but `/api/me`, `/api/auth/*` and `/api/setup*`. A member then sees a holding
 * page instead of the form; an administrator lands on the admin pages.
 */
const SKIP_KEY = 'fh-setup-skipped';
export const setupSkip = {
  has(sub: string | undefined): boolean { try { return !!sub && localStorage.getItem(SKIP_KEY) === sub; } catch (e) { return false; } },
  set(sub: string): void { try { localStorage.setItem(SKIP_KEY, sub); } catch (e) { } },
  clear(): void { try { localStorage.removeItem(SKIP_KEY); } catch (e) { } },
};

export const setupApi = {
  status: (): Promise<SetupStatus> => api<SetupStatus>('GET', '/api/setup'),
  /** "Is this you?": yes settles identity; no removes the link and tells the administrators. */
  confirm: (confirm: boolean): Promise<SetupStatus> => api<SetupStatus>('POST', '/api/setup/identity', { confirm }),
  search: (body: SetupSearch): Promise<SetupSearchResult> => api<SetupSearchResult>('POST', '/api/setup/identity/search', body),
  claim: (ref: string): Promise<SetupStatus> => api<SetupStatus>('POST', '/api/setup/identity/claim', { ref }),
  request: (body: SetupPersonRequest): Promise<SetupStatus> => api<SetupStatus>('POST', '/api/setup/identity/request', body),
  findRelative: (body: SetupRelativeSearch): Promise<SetupRelativeResult> => api<SetupRelativeResult>('POST', '/api/setup/relative/search', body),
  chooseRelative: (ref: string): Promise<SetupRelativeChosen> => api<SetupRelativeChosen>('POST', '/api/setup/relative/choose', { ref }),
  join: (body: SetupJoin): Promise<SetupStatus> => api<SetupStatus>('POST', '/api/setup/relative/join', body),
  addSelf: (body: SetupAddSelf): Promise<SetupStatus> => api<SetupStatus>('POST', '/api/setup/identity/add', body),
  /** Moves past one of the later steps. */
  step: (step: SetupLaterStep, action: 'done' | 'skip'): Promise<SetupStatus> => api<SetupStatus>('POST', '/api/setup/step', { step, action }),
  /** The research question: true switches research consent on (as the account page's switch does), false ("Not now")
      leaves it off; either way it is not asked again. */
  research: (consent: boolean): Promise<SetupStatus> => api<SetupStatus>('POST', '/api/setup/research', { consent }),
};
