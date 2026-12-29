/** Shapes of the data snapshot (docs/spec.md, "Data snapshot") and of what the API derives from it. */

export interface Spouse {
  id: string;
  /** Marriage date/place text. */
  m?: string;
}

/**
 * One partner of a person as the site serves it, beside `spouses` (in the same order): the kind of link,
 * when it began and whether, when and how it has ended. Never part of a record that is written.
 */
export interface Union {
  id: string;
  /** marriage or partnership. */
  kind: string;
  start: { d: string | null; year: number | null } | null;
  /**
   * Null: not ended, as far as the record says. `by: 'link'`: the end recorded on the link. `by: 'death'`: no end is
   * recorded and one of the two has a recorded death (`who`: whose, the earlier of the two).
   */
  end: { reason: string | null; d: string | null; year: number | null; p?: string; by: 'link' | 'death'; who?: string } | null;
  /** One of the two said so when they added themselves, and nobody has confirmed it (`Person.unconfirmed`). */
  unconfirmed?: true;
}

export interface TimelineEntry {
  d: string;
  t: string;
  s?: number[];
}

/** A full person record. Only id, name, parents, spouses and src are always present. */
export interface Person {
  id: string;
  name: string;
  sex?: 'M' | 'F' | 'U';
  side?: string;
  group?: string;
  status?: string;
  years?: string;
  rel?: string;
  gen?: number | null;
  parents: string[];
  leadParents?: string[];
  possible?: number;
  spouses: Spouse[];
  /** Served only: how each partner link stands (docs/spec.md, "Adding people, and ended marriages"). */
  unions?: Union[];
  src: number[];
  aka?: string[];
  /**
   * The name in parts and the surnames that connect people (docs/spec.md, "Names in parts"): served by
   * the index and the profile and written by the build; not part of the record that is imported or written.
   * `birthSurname` only where it differs from `surname`; `surnameAtBirth` is it, else the surname.
   */
  given?: string;
  /** The middle names in use now, a surname at birth kept as one included. `middleDerived`: read from the name, not set on the site. */
  middle?: string;
  middleDerived?: true;
  surname?: string;
  nickname?: string;
  birthSurname?: string;
  /** `birthSurname` is read from a parent's surname inside this name, not recorded. */
  birthSurnameDerived?: true;
  surnameAtBirth?: string;
  /** The middle names at birth; `birthMiddleDerived`: read from the name ("Ann" in "Mary Ann Sedge Rowan", born Sedge). */
  birthMiddle?: string;
  birthMiddleDerived?: true;
  /** The whole name at birth, only where it is known and is not the name in use now. */
  nameAtBirth?: string;
  living?: 1;
  minor?: 1;
  isNew?: 1;
  /** d = date text, p = place text; cc/rg/then/q are the build's normalised birthplace (may be absent). */
  born?: { d?: string; p?: string; cc?: string; rg?: string; then?: string; q?: string };
  died?: { d?: string; p?: string };
  /** p = the cemetery or place, u = the grave's page on a memorial site, plot = the plot within the cemetery. */
  buried?: { p?: string; u?: string; plot?: string };
  /** Capt., Rev.; Jr., III. */
  prefix?: string;
  suffix?: string;
  lived?: string;
  evidence?: string;
  summary?: string;
  /** HTML paragraphs using only <b>, <i>, <em>. */
  bio?: string[];
  /** The life story as one markdown document (core/narrative.ts); `summary` and `bio` are its old form. */
  narrative?: string;
  timeline?: TimelineEntry[];
  wall?: string;
  changes?: string;
  relVia?: string;
  /** Derived by the build: each husband or wife of a parent who is not the person's own parent. */
  steps?: { id: string; via?: string; kind?: 'step' | 'earlier' | 'other' | string }[];
  stepGen?: number;
  /** Adoptive parents (never part of `parents`). */
  adoptive?: string[];
  media?: string[];
  /** In API responses: `/api/media/file/<name>.jpg`. */
  photo?: string;
  /** Set on every record an approved suggestion touched or created. */
  overlay?: true;
  /**
   * Served only: nobody has confirmed that they belong here. `self`: they added themselves when they joined; `named`: the
   * parent somebody named who did (core/joined.ts). Gone once an administrator has said yes to that account, or graded them.
   */
  unconfirmed?: 'self' | 'named';
}

/**
 * The light record used by lists, search, the fan chart and the pedigree: a person without the
 * heavy fields, plus `q` (lower-case, accent-free search text), `bp` (birth place) and `nsrc`.
 */
export type LightPerson = Omit<
  Person,
  'narrative' | 'bio' | 'timeline' | 'src' | 'evidence' | 'summary' | 'wall' | 'changes' | 'media' | 'buried' | 'lived' | 'aka'
> & {
  q: string;
  bp: string;
  nsrc: number;
  /** Birthplace, normalised by the build: modern country (ISO alpha-2), modern region code, what the place was called then, and how sure ("exact" | "region" | "guess"). Absent when unknown. */
  bc?: string;
  br?: string;
  bt?: string;
  bq?: string;
};

export interface Source {
  n: number;
  title: string;
  says?: string;
  quote?: string;
  url?: string;
  kind?: string;
  checked?: string;
  from?: string;
  dead?: number;
  kept?: number;
  wb?: string;
  /** Who holds the original, and where in it (volume, page, film or image number), when an administrator has recorded them. */
  heldBy?: string;
  reference?: string;
  /**
   * Added by the API from `data/copies.json`: which saved copies of this source can be opened through
   * `GET /api/sources/{n}/copy?kind=`. Only the kinds; the archive paths never leave the server.
   */
  copy?: CopyKind[];
  overlay?: true;
}

/** A kind of saved copy: as served, readable text, a browser's PDF, or the Internet Archive's capture. */
export type CopyKind = 'file' | 'text' | 'pdf' | 'wayback';
export const COPY_KINDS: readonly CopyKind[] = ['text', 'file', 'pdf', 'wayback'];
/** `data/copies.json`: source number → archive-relative path of each copy that exists (`sources/<file>`). */
export type SourceCopies = Record<string, Partial<Record<CopyKind, string>>>;

// ---------------------------------------------------------------------------------------------
// service by war and places to see (docs/spec.md, "Service, places to see and saved copies")
// ---------------------------------------------------------------------------------------------

export interface War {
  id: string;
  label: string;
  from: number | null;
  to: number | null;
  count: number;
  /** A long stretch of militia or peacetime service rather than one conflict. */
  span?: 1;
  /** Present only where the family stood on more than one side. */
  sides?: { id: string; label: string; count: number }[];
}

export interface ServiceEntry {
  id: string;
  /** A war id; `also` lists further wars the same service covered. */
  war: string;
  /** That war's label, so a profile can name it without the wars table. */
  label?: string;
  also?: string[];
  detail?: string;
  side?: string;
  /** Side group: `union`, `confederate` or `both`. */
  sg?: string;
  /** The person's id, or null for a relative without a profile (then `via` is the profile it is shown on). */
  person: string | null;
  name: string;
  years?: string;
  rel?: string;
  gen?: number;
  /** The person is only a lead to the family (or is reached only through one). */
  unproven?: 1;
  via?: string;
  viaName?: string;
  branch?: string;
  unit?: string;
  rank?: string;
  from?: string;
  to?: string;
  engagements?: string[];
  fate?: string;
  files?: string[];
  grade: 'confirmed' | 'probable' | 'lead' | string;
  ties?: string;
  src: number[];
}

export interface LikenessLead {
  id: string;
  name: string;
  years?: string;
  rel?: string;
  description?: string;
  why?: string;
  url?: string;
}

/** `data/service.json`. */
export interface ServiceData {
  wars: War[];
  entries: ServiceEntry[];
  likeness: LikenessLead[];
  /** People with at least one entry, and men of military age checked with no service found. */
  people: number;
  checked: number;
  open?: string[];
}

export interface VisitPerson {
  id: string;
  name: string;
  years?: string;
  rel?: string;
}

export interface VisitEntry {
  id: string;
  title: string;
  institution?: string;
  town?: string;
  region?: string;
  country?: string;
  /** Region group id (`US-PA`, `BM`). */
  rg: string;
  kind: string;
  relevance: 'names' | 'unit' | 'context' | string;
  people: VisitPerson[];
  what?: string;
  catalogue?: string;
  url?: string;
  visit_note?: string;
  /** A media id (the picture), when the built media has it. */
  media?: string;
  near_home?: 1;
}

/** `data/visit.json`. */
export interface VisitData {
  regions: { id: string; label: string; country: string; places: number; graves: number; near?: 1 }[];
  entries: VisitEntry[];
  graves: { place: string; rg: string; near_home?: 1; people: VisitPerson[] }[];
  unplaced?: number;
}

export interface Media {
  id: string;
  /** In the snapshot `p/<name>.jpg`; in API responses `/api/media/file/<name>.jpg`. */
  file: string;
  w?: number;
  h?: number;
  people?: string[];
  kind?: string;
  caption?: string;
  year?: number | string;
  credit?: string;
  page_url?: string;
  rights?: string;
  hidden?: number;
  /** Where it was taken (a town), when somebody has said. */
  place?: string;
  avatarFor?: string;
  avatar?: string;
  /** Added by the API: same as the rewritten `file`. */
  url?: string;
}

export interface Story {
  slug: string;
  /** The addresses it had before (db/story-moves.ts). */
  was?: string[];
  order?: number;
  branch?: string;
  side?: string;
  kicker?: string;
  title: string;
  dek?: string;
  hero?: string;
  people?: string[];
  body?: unknown[];
}

export interface Branch {
  id: string;
  label: string;
  side?: string;
  summary?: string;
  open?: string[];
  rejected?: { claim: string; why: string }[];
  count?: number;
}

export interface Meta {
  title?: string;
  rootNames?: string[];
  built?: string;
  people?: number;
  ancestors?: number;
  generations?: number;
  sources?: number;
  media?: number;
  branches?: Branch[];
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------------------------
// "Help wanted": the next steps that need a person (docs/spec.md, "Help wanted")
// ---------------------------------------------------------------------------------------------

export const ACTION_KINDS = ['sign-in-and-read', 'order-by-post', 'order-online', 'subscription', 'membership', 'dna', 'ask-family', 'visit-in-person', 'phone-or-email', 'free-online-retry'] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];
export const ACTION_VALUES = ['decisive', 'high', 'medium', 'low'] as const;
export type ActionValue = (typeof ACTION_VALUES)[number];
export const ACTION_STATUSES = ['open', 'taken', 'reported', 'done', 'set aside'] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

export interface ActionResource {
  id: string;
  name: string;
  kind?: string;
  cost?: string;
  cost_checked?: string;
  url?: string;
  what?: string;
  free_ways?: string[];
  how_to_start?: string[];
  notes?: string;
}

/** One action as the data build writes it (`data/actions.json`). */
export interface Action {
  id: string;
  title: string;
  kind: ActionKind | string;
  question?: string;
  settles: VisitPerson[];
  branches?: string[];
  /** For the whole family rather than particular branches. */
  whole?: 1;
  unlocks?: string;
  value: ActionValue | string;
  value_why?: string;
  resource?: string | null;
  cost?: string;
  time?: string;
  who?: string;
  steps?: string[];
  bring_back?: string[];
  where?: { institution?: string; url?: string; address?: string; phone?: string } | null;
  checked?: string;
  checked_note?: string;
  src?: number[];
  /** Where in the research the action was noted (file and branch references): provenance, not sources. */
  from?: string[];
}

/** `data/actions.json`. */
export interface ActionsData {
  v?: number;
  updated?: string;
  resources: ActionResource[];
  actions: Action[];
}

// ---------------------------------------------------------------------------------------------
// "Where the trail stops": a file for every end of line (docs/spec.md, "Where the trail stops")
// ---------------------------------------------------------------------------------------------

export const WALL_VERDICTS = ['open-good', 'open-offline', 'cold-silent', 'cold-lost', 'unplaced'] as const;
export type WallVerdict = (typeof WALL_VERDICTS)[number];
export const SEARCH_RESULTS = ['found', 'nothing', 'partial', 'blocked', 'sign-in', 'not online'] as const;
export type SearchResult = (typeof SEARCH_RESULTS)[number];

/** One end of line as the data build writes it (`data/walls.json`). */
export interface Wall {
  id: string;
  list?: string;
  name: string;
  years?: string;
  rel?: string;
  status?: string;
  group?: string;
  gen?: number;
  possible?: number;
  /** The children through whom the family descends. */
  via?: { id: string; name: string }[];
  known?: string;
  where?: { place?: string; from?: string; to?: string; then?: string; now?: string; placed?: boolean };
  /** The modern region the place is in, for grouping ("Pennsylvania", "Lower Saxony, Germany", "Not placed"). */
  area?: string;
  records?: { record: string; covers?: string; held_by?: string; access?: string; url?: string; note?: string }[];
  searched?: { date?: string; where?: string; how?: string; url?: string; result?: SearchResult | string; found?: string; by?: string }[];
  not_yet?: { record: string; why?: string; access?: string; where?: string }[];
  candidates?: { name: string; why?: string; grade?: string }[];
  verdict: WallVerdict | string;
  verdict_why?: string;
  recheck?: { what: string; url?: string; news_would_be?: string }[];
  added?: string[];
  last_checked?: string;
  /** Not checked for more than 180 days at the time of the build. */
  stale?: 1;
}

export interface WallCounts {
  total: number;
  open: number;
  stale: number;
  verdict: Record<string, number>;
  branch: Record<string, number>;
}

/** `data/walls.json`. */
export interface WallsData {
  v?: number;
  built?: string;
  lists?: { list: string; updated?: string; walls: number }[];
  counts: WallCounts;
  walls: Wall[];
}

/** A scan or photograph attached to a suggestion (the file itself stays in the upload quarantine). */
export interface Attachment {
  id: string;
  name: string;
  type: string;
  size: number;
}

/** The snapshot files, parsed. The first five are required; the rest are absent in an older data build. */
export interface RawData {
  meta: Meta;
  people: Person[];
  sources: Source[];
  media: Media[];
  stories: Story[];
  service?: ServiceData | null;
  visit?: VisitData | null;
  copies?: SourceCopies | null;
  actions?: ActionsData | null;
  walls?: WallsData | null;
  /** The research's journeys file as read: `{journeys: [...], sources: [...]}` (db/importer.ts checks it). */
  journeys?: unknown;
  /** The research's structured file as read (work, milestones, service detail, names, …); db/structured.ts checks it. */
  structured?: unknown;
}

// ---------------------------------------------------------------------------------------------
// overlays (approved suggestions applied on top of the snapshot)
// ---------------------------------------------------------------------------------------------

export type PatchOp =
  | { op: 'set'; personId: string; fields: Record<string, unknown> }
  | { op: 'addPerson'; person: Record<string, unknown> & { id: string; name: string } }
  | { op: 'addSource'; source: Record<string, unknown> & { title: string }; personIds: string[] }
  | { op: 'note'; personId: string; text: string };

export interface Overlay {
  /** Overlay id (the suggestion id it came from). */
  id: string;
  /** ISO timestamp; overlays apply in this order. */
  approvedAt: string;
  suggestionId?: string;
  approvedBy?: string;
  /** One op, or several applied in order. */
  patch: PatchOp | PatchOp[];
}

// ---------------------------------------------------------------------------------------------
// people who use the site
// ---------------------------------------------------------------------------------------------

/** State of a "This is me" link (docs/spec.md, "Research scope and consent"). */
export type LinkStatus = 'none' | 'pending' | 'confirmed';

/** The signed-in person as the routes, the MCP tools and the OAuth consent page see them. */
export interface SessionUser {
  sub: string;
  email: string;
  givenName: string;
  familyName: string;
  birthSurname: string;
  /** "This is me in the tree"; null when not set (or no longer in the record). */
  personId: string | null;
  /**
   * Whether an admin has confirmed that link: "none" without a link, "pending" from the moment the
   * person declares it, "confirmed" once an admin agrees. Only a confirmed link can open a branch.
   */
  linkStatus: LinkStatus;
  /**
   * True for an account that has no person yet (made directly in the user pool, not linked by an
   * administrator so far). An unlinked account gets no family data; an unlinked admin gets the
   * admin area only.
   */
  unlinked?: boolean;
  /** The second step this account signs in with, as the site recorded it; absent until one was used. */
  mfa?: 'totp' | 'email' | 'totp+email';
  /** They have not said yet how they want to sign in from now on: the app asks once, after the first emailed code. */
  choose?: true;
  /**
   * Whether "Is this you?" has been answered with yes for the person the account is tied to. Without
   * it the account gets no family data: only its own account and the setup routes (and, for an
   * admin, the admin area).
   */
  settled?: boolean;
  /**
   * Set by the router alone, on the few routes it opens to an account that is linked to nobody and has a request with
   * the administrators: what it adds goes to its provisional person (core/waiting.ts).
   */
  waiting?: true;
  /** Where the first-sign-in setup stands: confirm-identity, details, research, picture, life or done (`research` while that question is owed). */
  setup?: string;
  /** Always false for bearer-token callers: tokens never carry admin rights. */
  isAdmin: boolean;
  /**
   * Of a bearer caller: the account is an administrator's now (at the identity provider) and this very
   * connection was given the right to act as one (core/tokens.ts `verifyBearer`). It is then the only sign of an
   * administrator, and it grants nothing by itself: code that acts as the administrator for an assistant says so
   * on each call (`asAdmin`). Always false for a browser session.
   */
  assistantAdmin: boolean;
  /**
   * Of a bearer caller: this connection was given the right to make changes without review (core/tokens.ts). As with
   * `assistantAdmin` it grants nothing by itself: code that makes such a change says so (`asMember`, core/hand.ts).
   * Absent for a browser session.
   */
  assistantChanges?: boolean;
  /** Of a bearer caller: what the connection calls itself, for the change log. */
  assistant?: string;
  /** "You may research my branch of the family". False until the person switches it on. */
  researchConsent: boolean;
  /** ISO time the consent switch was last changed; null if it never was. */
  researchConsentAt: string | null;
}
