/* The shapes of the data the browser handles: the files of the static build (data/*.json) and the answers
   of the API (/api/*), which are the same shapes wherever the two overlap.

   They mirror services/api/src/core/types.ts (and suggestions.ts, invites.ts, actions.ts, walls.ts, tree.ts
   there). Nothing is imported from the server: the browser bundle never contains server code. */
import type { StartAncestor } from './ancestry.ts';
import type { Tie } from './kinship.ts';
import type { LifeStoryRefs } from './profile-core.ts';
import type { SourceHow } from './source-check.ts';

// ---------------------------------------------------------------------------------------------
// people
// ---------------------------------------------------------------------------------------------

export interface Spouse {
  id: string;
  /** Marriage date/place text. */
  m?: string;
}

export interface TimelineEntry {
  d: string;
  t: string;
  /** Source numbers. */
  s?: number[];
}

/** d = date text, p = place text; cc/rg/then/q are the build's normalised birthplace (may be absent). */
export interface Born {
  d?: string;
  p?: string;
  /** Modern country, ISO alpha-2. */
  cc?: string;
  /** Modern first-level region code. */
  rg?: string;
  /** What the place was called then. */
  then?: string;
  /** How sure: "exact" | "region" | "guess". */
  q?: string;
}

export interface Died {
  d?: string;
  p?: string;
}

export interface Buried {
  p?: string;
  u?: string;
}

/** A husband or wife of a parent who is not the person's own parent (derived by the build). */
export interface StepParent {
  id: string;
  via?: string;
  kind?: 'step' | 'earlier' | 'other' | string;
}

/** `p` paternal, `m` maternal (the two halves of the fan chart); other values are possible. */
export type Side = 'p' | 'm' | string;
/** `confirmed`, `probable`, `lead`, `unknown`, `rejected`. */
export type PersonStatus = 'confirmed' | 'probable' | 'lead' | 'unknown' | 'rejected' | string;

/** The fields every person record has, light or full. */
export interface PersonBase {
  id: string;
  name: string;
  sex?: 'M' | 'F' | 'U';
  side?: Side;
  /** Branch id (`meta.branches[].id`). */
  group?: string;
  /** The name's parts ("Names in parts"), absent when empty. `birthSurname` only where it differs from `surname`;
      `surnameAtBirth` is it, else the surname. */
  surname?: string;
  suffix?: string;
  birthSurname?: string;
  surnameAtBirth?: string;
  /** `birthSurname` is read from a parent's surname inside the name, not recorded. */
  birthSurnameDerived?: true;
  status?: PersonStatus;
  /** "1907 – 1970", "b. 1961". */
  years?: string;
  /** What the person is to the roots ("great-grandmother"). */
  rel?: string;
  /** Generations above the roots (0 = a root, > 0 = a direct ancestor); null/absent for everyone else. */
  gen?: number | null;
  parents: string[];
  /** Possible, unproven parents. */
  leadParents?: string[];
  /** Reached only through a possible parent. */
  possible?: number;
  spouses: Spouse[];
  /** how each partner link stands, beside `spouses` and in its order (api mode) */
  unions?: Union[];
  /** Labels only: nobody's details are held back because of them. */
  living?: 1;
  minor?: 1;
  isNew?: 1;
  born?: Born;
  died?: Died;
  relVia?: string;
  steps?: StepParent[];
  stepGen?: number;
  /** Adoptive parents (never part of `parents`). */
  adoptive?: string[];
  /** Static build: a file beside the page; API: `/api/media/file/<name>.jpg`. */
  photo?: string;
  /** Set on every record an approved suggestion touched or created. */
  overlay?: true;
  /** Nobody has confirmed that they belong here: `self`, they added themselves when they joined; `named`, the parent somebody
      named who did. Gone once an administrator has said yes. */
  unconfirmed?: 'self' | 'named';
}

/** How one partner link stands (served only; docs/spec.md, "Adding people, and ended marriages"). `end` by `death`:
    none is recorded and one of the two has died (`who`: the earlier death). */
export interface Union {
  id: string;
  kind: string;
  start: { d: string | null; year: number | null } | null;
  end: { reason: string | null; d: string | null; year: number | null; p?: string; by: 'link' | 'death'; who?: string } | null;
  /** one of the two said so when they added themselves, and nobody has confirmed it */
  unconfirmed?: true;
}

/** A full person record (a profile). */
export interface Person extends PersonBase {
  /** The first name alone; `middle` the middle names in use now (a surname at birth kept as one included). */
  given?: string;
  middle?: string;
  middleDerived?: true;
  nickname?: string;
  birthMiddle?: string;
  birthMiddleDerived?: true;
  /** The whole name at birth, only where it is known and is not the name in use now. */
  nameAtBirth?: string;
  src: number[];
  aka?: string[];
  buried?: Buried;
  lived?: string;
  evidence?: string;
  summary?: string;
  /** HTML paragraphs using only <b>, <i>, <em>. */
  bio?: string[];
  timeline?: TimelineEntry[];
  wall?: string;
  changes?: string;
  /** Media ids. */
  media?: string[];
}

/** The light record used by lists, search, the fan chart and the pedigree: a person without the heavy
    fields, plus `q` (lower-case, accent-free search text), `bp` (birth place) and `nsrc`. */
export interface LightPerson extends PersonBase {
  q: string;
  bp: string;
  nsrc: number;
  /** Birthplace, normalised by the build: modern country (ISO alpha-2), modern region code, what the
      place was called then, and how sure ("exact" | "region" | "guess"). Absent when unknown. */
  bc?: string;
  br?: string;
  bt?: string;
  bq?: string;
}

/** One person as the server sends them a few at a time (`GET /api/people?ids=` and the rest: docs/spec.md, "People a
    few at a time"): the light record, its family's ids, and what they are to the person looking (`as`). */
export type PersonView = Omit<LightPerson, 'q' | 'nsrc' | 'rel' | 'gen' | 'side'> & {
  /** The word of their address. */
  slug: string;
  /** Every child by proven links; those who name them only as a possible parent; the stepchildren of their page. */
  children: string[];
  leadChildren?: string[];
  stepChildren?: string[];
  /** With a capital; '' for someone not connected, and for the person looking. */
  rel: string;
  /** On the direct line only, possible parents counted. */
  gen?: number;
  side: 'p' | 'm' | 'b' | 'r' | 's' | null;
  /** The Ahnentafel number, through proven links (1: the person looking). */
  ahn?: number;
  /** The link holds only through a possible parent. */
  proven?: false;
};
/** What every answer that carries people says of itself: the record's version, and whose view it is. */
export interface RecordAnswer {
  rev: number;
  as: string | null;
}
/** `GET /api/people?ids=`. */
export interface PeopleAnswer extends RecordAnswer {
  people: PersonView[];
  /** each word asked for → the id it names */
  found: Record<string, string>;
  /** the words that name nobody */
  missing: string[];
}
/** The counts of one person's ancestors, as Home and the Tree say them (ancestry.ts). */
export interface AncestrySummary { ancestors: number; generations: number; leads: number; earliest: number }
/** `GET /api/people/:id/ancestors`: one page. `ancestors` counts from `person`; `people`, one for one, are as `as` sees them. */
export interface AncestorsAnswer extends RecordAnswer {
  person: string;
  summary: AncestrySummary;
  total: number;
  ancestors: StartAncestor[];
  people: PersonView[];
  /** the `after` of the next page; null on the last */
  next: string | null;
}
/** `GET /api/home`. */
export interface HomeAnswer extends RecordAnswer {
  person: PersonView | null;
  numbers: (AncestrySummary & { living: number; pictures: number }) | null;
  /** the person, six generations up, four down with partners */
  people: PersonView[];
  truncated: boolean;
  /** the Ahnentafel numbers of every confirmed ancestor */
  line: number[];
}

/** Either record of a person. */
export type AnyPerson = LightPerson | Person;

/** The least the people helpers need to draw someone (a chip, an avatar, a line in a picker): a light
    person, a full one, or any line that names one. */
export interface PersonLine {
  id: string;
  name: string;
  side?: Side;
  photo?: string;
  years?: string;
  living?: number | boolean;
  rel?: string;
  status?: PersonStatus;
  unconfirmed?: PersonBase['unconfirmed'];
}

/** A person in a tree answer. */
export type TreePerson = LightPerson & {
  /** Signed generations from the root: ancestors positive, descendants negative, the root 0. */
  depth: number;
  /** True when the person is only reachable through a possible, unproven parent link. */
  lead?: true;
};

export interface Subtree {
  root: string;
  people: TreePerson[];
  truncated: boolean;
}

export type Relation = 'ancestors' | 'descendants' | 'both';
export type SearchOrder = 'gen' | 'name' | 'born';

export interface SearchParams {
  /** Every word must occur in the name, an also-known-as name or a place. */
  q?: string;
  /** Restrict to the tree of this person… */
  within?: string | null;
  /** …their ancestors, descendants or both (default both). The person is always included. */
  relation?: Relation;
  group?: string;
  status?: string;
  side?: string;
  /** Modern country of birth, ISO alpha-2 (`bc`). */
  country?: string;
  /** Modern first-level region of birth (`br`). */
  region?: string;
  /** Only people with a photograph. */
  photo?: boolean | number;
  /** Only direct ancestors of the roots (`gen > 0`). */
  ancestorsOnly?: boolean | number;
  order?: SearchOrder;
  /** API only: whose view the answer gives, and whom `side`, `ancestorsOnly` and the `gen` order count from (default:
      the member's own person). A page that looks from someone else and holds only some people says so. */
  as?: string | null;
  limit?: number;
  offset?: number;
}

export interface SearchResult {
  total: number;
  people: LightPerson[];
}

/** What `a` is to `b`; `label` is null when no link is on record. */
export interface Relationship {
  label: string | null;
  /** What `b` is to `a`. */
  inverse: string | null;
  /** Ids from `a` to `b` through the link (up to the common ancestor and down again). */
  path: string[];
  /** API only: how the two are tied, as a small tree counted from `b`; null when no link is on record. */
  tie?: Tie | null;
  /** API only: the words of a link that holds only through a possible parent (`label` is null then). */
  possible?: string;
}

// ---------------------------------------------------------------------------------------------
// sources and saved copies
// ---------------------------------------------------------------------------------------------

/** A kind of saved copy: as served, readable text, a browser's PDF, or the Internet Archive's capture. */
export type CopyKind = 'file' | 'text' | 'pdf' | 'wayback';

export interface Source {
  n: number;
  title: string;
  says?: string;
  quote?: string;
  url?: string;
  kind?: string;
  /** "opened" when the source itself was read. */
  checked?: string;
  from?: string;
  dead?: number;
  kept?: number;
  /** The Internet Archive's capture. */
  wb?: string;
  /** Who holds the original, and where in it (volume, page, image), when recorded. */
  heldBy?: string | null;
  reference?: string | null;
  /** Added by the API: which saved copies of this source can be opened through `store.copyHref(n, kind)`. */
  copy?: CopyKind[];
  overlay?: true;
}

/** Who cites a source. */
export interface PersonRef {
  id: string;
  name: string;
  /** the word of their address, where the API says it (the list of sources) */
  slug?: string;
}

/** A source in the list of sources: with who cites it. */
export interface SourceView extends Source {
  citedBy: PersonRef[];
  citedCount: number;
}

export interface SourcesParams {
  q?: string;
  kind?: string;
  /** Only sources that were opened and read. */
  opened?: boolean;
  limit?: number;
  offset?: number;
}

export interface SourcesResult {
  total: number;
  sources: SourceView[];
  /** Across the whole record: sources with a saved copy, and sources with a link and no copy. */
  saved?: number;
  linkOnly?: number;
}

// ---------------------------------------------------------------------------------------------
// media and stories
// ---------------------------------------------------------------------------------------------

export interface Media {
  id: string;
  /** In the static build `p/<name>.jpg`; in API answers `/api/media/file/<name>.jpg`. */
  file: string;
  /** Static build only: a smaller rendition. */
  thumb?: string;
  w?: number;
  h?: number;
  /** Person ids. */
  people?: string[];
  kind?: string;
  caption?: string;
  year?: number | string;
  credit?: string;
  page_url?: string;
  rights?: string;
  hidden?: number;
  avatarFor?: string;
  avatar?: string;
  /** Added by the API: same as the rewritten `file`. */
  url?: string;
}

/** One block of a chapter. `t` is absent or "p" for a paragraph. */
export interface StoryBlock {
  /** `h` heading, `q` quotation, `fig` figure, `people` a row of people; anything else is a paragraph. */
  t?: 'h' | 'q' | 'fig' | 'people' | 'p' | string;
  /** h, q */
  text?: string;
  /** q */
  cite?: string;
  /** fig: a media id, and a caption that replaces the picture's own */
  media?: string;
  caption?: string;
  /** people: person ids */
  ids?: string[];
  /** paragraph: HTML using only <b>, <i>, <em> */
  html?: string;
}

/** A chapter. In the list of chapters `body` is left out. */
export interface Story {
  slug: string;
  /** The addresses it had before (the read-only build's; the API answers a former address with the story). */
  was?: string[];
  order?: number;
  branch?: string;
  side?: Side;
  kicker?: string;
  title: string;
  dek?: string;
  /** A media id. */
  hero?: string;
  people?: string[];
  body?: StoryBlock[];
}

// ---------------------------------------------------------------------------------------------
// meta
// ---------------------------------------------------------------------------------------------

export interface RejectedClaim {
  claim: string;
  why: string;
}

export interface Branch {
  id: string;
  label: string;
  side?: Side;
  summary?: string;
  /** Open questions. */
  open?: string[];
  rejected?: RejectedClaim[];
  count?: number;
}

/** data/meta.json, GET /api/meta. Every field may be absent in an older data build. */
export interface Meta {
  /** API only: what members change by hand waits for an administrator on this site (hand.ts). */
  approveFirst?: true;
  title?: string;
  rootNames?: string[];
  /** The day of the data build, `YYYY-MM-DD`. */
  built?: string;
  people?: number;
  ancestors?: number;
  generations?: number;
  /** Ends of line with a file, and how many of them are still open. */
  walls?: { total: number; open: number };
  /** Birth (or death) year of the earliest evidenced person, and of the earliest when leads count. */
  earliestYear?: number;
  earliestLeadYear?: number;
  sources?: number;
  /** Sources with a saved copy. */
  kept?: number;
  media?: number;
  /** People added since the tree was first imported. */
  added?: number;
  branches?: Branch[];
  /** API only, for whoever is signed in: the record's version, whose view the people here are, the member's own person,
      and the people at the centre of the record. */
  rev?: number;
  as?: string | null;
  you?: PersonView | null;
  roots?: PersonView[];
  /** Anyone at all has a possible, unproven parent. */
  anyLeads?: boolean;
}

// ---------------------------------------------------------------------------------------------
// service by war and places to see
// ---------------------------------------------------------------------------------------------

export interface WarSide {
  id: string;
  label: string;
  count: number;
}

export interface War {
  id: string;
  label: string;
  from: number | null;
  to: number | null;
  count: number;
  /** A long stretch of militia or peacetime service rather than one conflict. */
  span?: 1;
  /** Present only where the family stood on more than one side. */
  sides?: WarSide[];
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
  /** The person's id, or null/absent for a relative without a profile (then `via` is the profile it is shown on). */
  person?: string | null;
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

/** Someone a likeness (a portrait, a photograph) may exist of. */
export interface LikenessLead {
  id: string;
  name: string;
  years?: string;
  rel?: string;
  description?: string;
  why?: string;
  url?: string;
}

/** data/service.json. */
export interface ServiceData {
  wars: War[];
  entries: ServiceEntry[];
  likeness: LikenessLead[];
  /** People with at least one entry, and men of military age checked with no service found. */
  people: number;
  checked: number;
  open?: string[];
}

/** What `store.service()` answers: the built file plus the source records its entries cite. */
export interface ServiceView extends ServiceData {
  sources: Source[];
}

/** A person named on a line (a place to see, a grave, what an action settles). */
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

export interface VisitRegion {
  id: string;
  label: string;
  country: string;
  places: number;
  graves: number;
  near?: 1;
}

export interface Grave {
  place: string;
  rg: string;
  near_home?: 1;
  people: VisitPerson[];
}

/** data/visit.json, GET /api/visit. */
export interface VisitData {
  regions: VisitRegion[];
  entries: VisitEntry[];
  graves: Grave[];
  unplaced?: number;
}
/** The same thing under the name the page has. */
export type Visit = VisitData;

// ---------------------------------------------------------------------------------------------
// birthplaces
// ---------------------------------------------------------------------------------------------

export interface PlaceRegion {
  code: string;
  name: string;
  count: number;
  guess: number;
}

export interface PlaceThen {
  name: string;
  count: number;
  /** Earliest and latest birth year among them (null when none has a year). */
  from: number | null;
  to: number | null;
}

export interface PlaceCountry {
  cc: string;
  name: string;
  /** Everyone born there, guesses included. */
  count: number;
  /** How many of `count` rest on a hedged place ("probably", "perhaps"). */
  guess: number;
  regions: PlaceRegion[];
  then: PlaceThen[];
}

export interface PlacesSummary {
  /** People counted (the sum of the countries' counts). */
  total: number;
  /** People in the same scope and years whose birthplace could not be resolved. */
  unknown: number;
  countries: PlaceCountry[];
}

/** `[year, cc, rg, then, flags, n]`: birth year (0 = none on record), modern country and region (`""` when
    unknown; an empty `cc` is an unresolved birthplace), index into `then` (-1 = none), flags (1 = the place
    is a guess, 2 = a direct ancestor) and how many people share the row. */
export type BirthRow = [year: number, cc: string, rg: string, then: number, flags: number, n: number];

/** Every birth as a nameless event, identical events merged: what the Places globe scrubs through. */
export interface BirthEvents {
  v?: number;
  /** What places were called then; rows point into it. */
  then: string[];
  rows: BirthRow[];
  /** Display names: `CC` → country, `CC/RG` → region. */
  names: Record<string, string>;
}
export type Births = BirthEvents;

/** data/places.json: the table for direct ancestors, the same for everyone, and the birth events. */
export interface PlacesFile extends PlacesSummary {
  all?: PlacesSummary;
  births?: BirthEvents;
}

// ---------------------------------------------------------------------------------------------
// "Help wanted": the next steps that need a person
// ---------------------------------------------------------------------------------------------

export type ActionKind = 'sign-in-and-read' | 'order-by-post' | 'order-online' | 'subscription' | 'membership' | 'dna' | 'ask-family' | 'visit-in-person' | 'phone-or-email' | 'free-online-retry';
export type ActionValue = 'decisive' | 'high' | 'medium' | 'low';
export type ActionStatus = 'open' | 'taken' | 'reported' | 'done' | 'set aside';

/** A paid or gated service several actions need (an archive, a subscription site). */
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
export type Resource = ActionResource;

export interface ActionWhere {
  institution?: string;
  url?: string;
  address?: string;
  phone?: string;
}

/** One action as the data build writes it (data/actions.json). */
export interface ActionBase {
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
  /** A resource id. */
  resource?: string | null;
  cost?: string;
  time?: string;
  who?: string;
  steps?: string[];
  bring_back?: string[];
  where?: ActionWhere | null;
  checked?: string;
  checked_note?: string;
  src?: number[];
  /** Where in the research the action was noted: provenance, not sources. */
  from?: string[];
}

export interface ActionState {
  status: ActionStatus;
  takenBy?: { name: string; mine: boolean };
  takenAt?: string;
  notes: number;
  reports: number;
  /** An admin's word on why it is done or set aside. */
  statusNote?: string;
  updated?: string;
}

/** An action as the page has it: with its live state (in static mode everything is open). */
export type ActionView = Action;
export interface Action extends ActionBase {
  state: ActionState;
  /** An admin has reworded it since the data build. */
  edited?: true;
  /** Proposed by a member (and approved), rather than by research. */
  proposedBy?: string;
}

/** data/actions.json. */
export interface ActionsFile {
  v?: number;
  updated?: string;
  resources: ActionResource[];
  actions: ActionBase[];
}

/** What `store.actions()` answers. */
export interface ActionsData {
  updated: string;
  resources: ActionResource[];
  actions: Action[];
}

export interface ActionNote {
  id: string;
  text: string;
  by: string;
  mine: boolean;
  created: string;
}

/** A wall an action would help with, as named on the action's page. */
export interface WallRef {
  id: string;
  name: string;
  verdict: WallVerdict | string;
}

/** What `store.action(id)` answers. */
export interface ActionDetail {
  action: Action;
  resource: ActionResource | null;
  notes: ActionNote[];
  reports: ReportView[];
  walls: WallRef[];
}

/** An action in brief, as a profile or a wall lists it. */
export interface ActionBrief {
  id: string;
  title: string;
  kind: ActionKind | string;
  value: ActionValue | string;
  question: string;
  cost: string;
  time: string;
  who: string;
  status: ActionStatus;
}

/** What a member sends to report on an action: an ordinary suggestion. */
export interface ActionReportInput {
  /** In the order of the action's `bring_back`. */
  answers?: string[];
  details?: string;
  personId?: string | null;
  sources?: SuggestionSource[];
  /** Upload ids. */
  attachments?: string[];
}

/** What a member sends to propose an action of their own. */
export interface ProposalInput {
  title?: string;
  kind?: string;
  question?: string;
  why?: string;
  settles?: string[];
  cost?: string;
  time?: string;
  who?: string;
  steps?: string[];
  bring_back?: string[];
  where?: ActionWhere | null;
  [field: string]: unknown;
}

export type ProposalStatus = 'pending' | 'approved' | 'declined';

export interface Proposal {
  id: string;
  status: ProposalStatus;
  action: ActionBase;
  why: string;
  by: Author;
  created: string;
  decidedAt?: string;
  decidedBy?: string;
  note?: string;
}

/** The fields an admin may reword on an action. */
export interface ActionEdit {
  title?: string;
  question?: string;
  value?: string;
  cost?: string;
  time?: string;
  who?: string;
  steps?: string[];
  bring_back?: string[];
}

// ---------------------------------------------------------------------------------------------
// "Where the trail stops": a file for every end of line
// ---------------------------------------------------------------------------------------------

export type WallVerdict = 'open-good' | 'open-offline' | 'cold-silent' | 'cold-lost' | 'unplaced';
export type SearchOutcome = 'found' | 'nothing' | 'partial' | 'blocked' | 'sign-in' | 'not online';

export interface WallWhere {
  place?: string;
  from?: string;
  to?: string;
  then?: string;
  now?: string;
  placed?: boolean;
}

export interface WallRecord {
  record: string;
  covers?: string;
  held_by?: string;
  access?: string;
  url?: string;
  note?: string;
}

export interface WallSearch {
  date?: string;
  where?: string;
  how?: string;
  url?: string;
  result?: SearchOutcome | string;
  found?: string;
  by?: string;
}

export interface WallNotYet {
  record: string;
  why?: string;
  access?: string;
  where?: string;
}

export interface WallCandidate {
  name: string;
  why?: string;
  grade?: string;
}

export interface WallRecheckItem {
  what: string;
  url?: string;
  news_would_be?: string;
}

/** One end of line as the data build writes it (data/walls.json): the whole file. */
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
  via?: PersonRef[];
  known?: string;
  where?: WallWhere;
  /** The modern region the place is in, for grouping. */
  area?: string;
  records?: WallRecord[];
  searched?: WallSearch[];
  not_yet?: WallNotYet[];
  candidates?: WallCandidate[];
  verdict: WallVerdict | string;
  verdict_why?: string;
  recheck?: WallRecheckItem[];
  added?: string[];
  last_checked?: string;
  /** Not checked for more than 180 days at the time of the build. */
  stale?: 1;
}

/** A wall as a line in a list: who, where, the verdict and how much has been tried. */
export interface WallBrief {
  id: string;
  name: string;
  years: string;
  rel: string;
  status: string;
  group: string;
  gen?: number;
  possible?: number;
  area: string;
  place: string;
  verdict: WallVerdict | string;
  last_checked: string;
  stale?: 1;
  /** Searches logged, and how many of them found nothing. */
  searched: number;
  nothing: number;
  /** How many re-checks the file lists. */
  recheck: number;
}

/** The short form of a wall on its person's profile. */
export interface PersonWall extends WallBrief {
  verdict_why: string;
  /** The first five. */
  not_yet: WallNotYet[];
}

export interface WallCounts {
  total: number;
  open: number;
  stale: number;
  verdict: Record<string, number>;
  branch: Record<string, number>;
}

/** data/walls.json. */
export interface WallsFile {
  v?: number;
  built?: string;
  lists?: { list: string; updated?: string; walls: number }[];
  counts: WallCounts;
  walls: Wall[];
}

/** What `store.walls()` answers: every end of line in brief (the views filter). `counts` describe every wall. */
export interface WallsData {
  built: string;
  counts: WallCounts;
  total: number;
  walls: WallBrief[];
}

/** What `store.wall(id)` answers. */
export interface WallDetail {
  wall: Wall;
  reports: ReportView[];
  actions: ActionBrief[];
  /** API only: the searches reported on the site, beside the file's own. */
  searches?: SearchMade[];
}

/** One search that was made for a person (services/api/src/core/searches.ts): reported on the site, in the file of an end of line, or a re-check on its way there. */
export interface SearchMade {
  from: 'site' | 'file' | 'recheck';
  where: string;
  url?: string;
  terms: string;
  result: string;
  /** yyyy-mm-dd, the last time ('' where a file does not say). */
  date: string;
  times: number;
  coverage?: string;
  questions?: string[];
  note?: string;
  by?: string;
  assistant?: true;
  inFile?: true;
  waiting?: true;
  id?: string;
  mine?: true;
  removable?: true;
}
export interface SearchTrail {
  /** False while the site is being updated: none can be added. */
  ready: boolean;
  /** Newest first. */
  searches: SearchMade[];
}
/** What a member sends of a search that found nothing (`POST /api/people/{id}/searches`). */
export interface SearchInput { where: string; url?: string; terms: string; result: string; date?: string; coverage?: string; questions?: string[]; note?: string }

/** What a member sends to report a re-check: an ordinary suggestion. */
export interface RecheckInput {
  /** The re-check item that was run, when it was one from the wall's list. */
  item?: string | number;
  outcome: SearchOutcome | string;
  result: string;
  details?: string;
  sources?: SuggestionSource[];
  /** Upload ids. */
  attachments?: string[];
}

// ---------------------------------------------------------------------------------------------
// a profile
// ---------------------------------------------------------------------------------------------

/** Whether a person is open for research (a direct line, a member of their branch consented, or they are in no branch). */
export interface ResearchScope {
  open: boolean;
  reason: 'direct-line' | 'consented' | 'unattached' | 'closed';
  /** The linked person whose consent opened the branch. Never an account or an email. */
  via?: { personId: string; name: string };
}

export interface OpenBranch {
  personId: string;
  name: string;
  since: string;
}

export interface OpenResearch {
  /** The direct lines are always open. */
  directLine: true;
  /** The linked people whose consent has opened their branch. */
  branches: OpenBranch[];
}

/** What `store.person(id)` answers. */
export interface PersonDetail {
  person: Person;
  sources: Source[];
  media: Media[];
  /** Service entries shown on this profile (the person's own, or a relative's who has no profile). */
  service: ServiceEntry[];
  /** Places to see that relate to this person. */
  visit: VisitEntry[];
  /** The open "Help wanted" steps that would settle something about this person. */
  actions: ActionBrief[];
  /** When this person is an end of line, the short form of their file. */
  wall: PersonWall | null;
  /** API only: where they were looked for in vain. */
  searches?: SearchTrail;
  /** API only. */
  research?: ResearchScope;
  /** API only: how the person is tied to whoever is looking (`as`); `cast`: everyone its Family part and `tie` name. */
  rev?: number;
  as?: string | null;
  cast?: PersonView[];
  tie?: Tie | null;
  /** API only: what the life story points at (absent where there is none; the read-only build looks it up) */
  lifeStory?: { refs: LifeStoryRefs; sources: Source[] };
}

// ---------------------------------------------------------------------------------------------
// suggestions and attachments
// ---------------------------------------------------------------------------------------------

export type SuggestionKind = 'correction' | 'addition' | 'new-person' | 'photo' | 'story' | 'journey' | 'fact' | 'other';
export type SuggestionStatus = 'pending' | 'approved' | 'rejected';

export interface SuggestionSource extends SourceHow {
  title: string;
  url?: string;
  citation?: string;
  quote?: string;
}

/** A scan or photograph attached to a suggestion (the file itself stays in the upload quarantine). */
export interface Attachment {
  id: string;
  name: string;
  type: string;
  size: number;
}

/** What a member sends. */
export interface SuggestionInput {
  /** The anchor person; may be left out for a story or "other". */
  personId?: string | null;
  kind: SuggestionKind;
  summary: string;
  details: string;
  proposed?: Record<string, unknown>;
  sources: SuggestionSource[];
  /** Upload ids. */
  attachments?: string[];
}

export interface Author {
  sub: string;
  name: string;
  email: string;
}

/** One operation of the change an approval writes onto the record. */
export type PatchOp =
  | { op: 'set'; personId: string; fields: Record<string, unknown> }
  | { op: 'addPerson'; person: Record<string, unknown> & { id: string; name: string } }
  | { op: 'addSource'; source: Record<string, unknown> & { title: string }; personIds: string[] }
  | { op: 'note'; personId: string; text: string };

export interface ReportAnswer {
  item: string;
  answer: string;
}

export interface SuggestionRecheck {
  what?: string;
  url?: string;
  outcome: SearchOutcome | string;
  result: string;
}

export interface Suggestion {
  id: string;
  personId: string | null;
  /** Name of the anchor person when the suggestion was made. */
  personName: string | null;
  kind: SuggestionKind;
  summary: string;
  details: string;
  proposed?: Record<string, unknown>;
  /** Admins only, on a waiting record or journey that names one already there: that one as it is now, which approving would write over. */
  replaces?: Record<string, unknown>;
  sources: SuggestionSource[];
  status: SuggestionStatus;
  /** ISO timestamp. */
  created: string;
  via: 'web' | 'mcp';
  /** Left out of a member's own list. */
  by?: Author;
  decidedAt?: string;
  /** Admin's `sub`. Only shown to admins. */
  decidedBy?: string;
  /** The admin's note to the author. */
  note?: string;
  /** The overlay written on approval. Only shown to admins. */
  patch?: PatchOp | PatchOp[];
  /** Scans and photographs sent with it (opened through `store.uploadHref(id)`). */
  attachments?: Attachment[];
  /** How many attached files an administrator has since removed for good. */
  attachmentsRemoved?: number;
  /** Set when this is a report on a "Help wanted" action. */
  actionId?: string;
  actionTitle?: string;
  answers?: ReportAnswer[];
  reportNotes?: string;
  /** Set when this is a report of a re-check of a wall. */
  wallId?: string;
  recheck?: SuggestionRecheck;
}

/** A report (on an action, or of a re-check) as the caller may see it: `by` is a display name. */
export type ReportView = Omit<Suggestion, 'patch' | 'decidedBy' | 'by'> & { by: string; mine: boolean };

/** What an admin sends to decide a suggestion. */
export interface DecisionInput {
  decision: 'approve' | 'reject';
  note?: string;
  patch?: PatchOp | PatchOp[];
}

/** What an admin sends to decide a proposed action. `action` may set fields of it on approval. */
export interface ProposalDecisionInput {
  decision: 'approve' | 'decline';
  note?: string;
  action?: ActionEdit;
}

/** What an admin sends to set an action's status. */
export interface ActionStatusInput {
  status: ActionStatus | string;
  note?: string;
}

/** The API's ticket for one upload: where the browser sends the file. */
export interface UploadTicket {
  id: string;
  url: string;
  method?: 'PUT' | string;
  headers?: Record<string, string>;
  name: string;
  type: string;
  size: number;
  /** Seconds the URL works for. */
  expiresIn?: number;
}

// ---------------------------------------------------------------------------------------------
// people who use the site
// ---------------------------------------------------------------------------------------------

/** State of a "This is me" link. */
export type LinkStatus = 'none' | 'pending' | 'confirmed';
export type MfaFactor = 'totp' | 'email';

/** The signed-in person. */
export interface User {
  sub: string;
  email: string;
  givenName: string;
  familyName: string;
  birthSurname: string;
  /** "This is me in the tree"; null when not set (or no longer in the record). */
  personId: string | null;
  /** "none" without a link, "pending" until an admin agrees, "confirmed" after. */
  linkStatus: LinkStatus;
  /** Api mode: how many suggested changes to the member's page (or their account-less child's) wait for their answer. */
  approvalsWaiting?: number;
  isAdmin: boolean;
  /** The second step they sign in with; absent until one has been used. */
  mfa?: 'totp' | 'email' | 'totp+email';
  /** They have just proved their mailbox and not said yet how they want to sign in from now on (own-sign-in.ts asks). */
  choose?: true;
  /** The site can email codes to anybody: codes by email and another address are on offer. */
  emailCodes?: true;
  /** "You may research my branch of the family". */
  researchConsent: boolean;
  /** ISO time the consent switch was last changed; null if it never was. */
  researchConsentAt: string | null;
}

/** What a member may change on their own account. */
export interface ProfileUpdate {
  givenName?: string;
  familyName?: string;
  birthSurname?: string;
  researchConsent?: boolean;
}

/** What registering takes. `birthSurname` is left out when it is the family name. */
export interface RegisterInput {
  email: string;
  password: string;
  givenName: string;
  familyName: string;
  birthSurname?: string;
  inviteCode: string;
}

/** The answer to a step of signing in: what comes next, or the person once they are signed in.
    `next`: "code" (enter a code: `factor`, `sentTo`, `canEmail`), "setup" (set up a second factor:
    `factors`), "signin" (start again with the password), "confirm" (after registering). */
export interface SignInStep {
  next?: 'code' | 'setup' | 'signin' | 'confirm';
  factor?: MfaFactor;
  /** The (masked) address an emailed code went to. */
  sentTo?: string | null;
  /** An emailed code can be asked for instead of the authenticator's. */
  canEmail?: boolean;
  /** setup: what may be set up. */
  factors?: MfaFactor[];
  user?: User;
}

/** The key of an authenticator app being enrolled. */
export interface TotpSetup {
  secret: string;
  account: string;
  issuer: string;
}

export interface PersonalToken {
  id: string;
  label: string;
  created: string;
  lastUsed: string | null;
  expires: string;
  /** The same rights, for what uses this token. */
  admin?: boolean;
  changes?: boolean;
}

/** What an assistant may be let do, each by a switch of its own (account-connect.ts). */
export type AssistantRight = 'admin' | 'changes';

/** An assistant (an OAuth app) the account has connected (`GET /api/me/connections`): never a token or a secret. */
export interface AssistantConnection {
  id: string;
  /** what the app calls itself (unverified); null without one */
  name: string | null;
  /** the site that identifies it; null for an app that registered itself */
  host: string | null;
  connectedAt: string;
  lastUsedAt: string | null;
  /** It may act as an administrator (never true for a member). */
  admin?: boolean;
  /** It may make changes without review, as its member does by hand. */
  changes?: boolean;
  /** Where it sends people, which is a fact (the name is its own claim): services/api/src/oauth/sent-to.ts. `recorded` false: worked out from what it registered. */
  to: { host: string | null; kind: 'known' | 'device' | 'other' | 'unsure'; assistant: string | null; recorded: boolean };
}

/** The answer that creates a token: the only time its text is shown. */
export interface CreatedToken extends PersonalToken {
  token: string;
}

/** person invites: unused, used, expired, revoked. group invites: open (places left), full, expired, revoked. */
export type InviteStatus = 'unused' | 'used' | 'expired' | 'revoked' | 'open' | 'full';

/** Someone who registered with a group invite. */
export interface InviteJoin {
  accountId: string;
  /** null once the account has been removed. */
  email: string | null;
  /** ISO time they registered. */
  at: string;
  /** They entered the emailed code (or have signed in since). */
  confirmed: boolean;
  /** The person the account is linked to. */
  personId: string | null;
  personName: string | null;
  /** They said so themselves, and no administrator has confirmed it yet. */
  unconfirmed?: true;
  /** The person they said they are, where that waits for an administrator. */
  claimPersonId: string | null;
  claimPersonName: string | null;
}

/** An invite as the admin pages see it: for one named person, or for a group. */
export interface Invite {
  id: string;
  kind: 'person' | 'group';
  /** The person in the tree a person invite is for; null for a group invite. */
  personId: string | null;
  personName: string | null;
  /** A person invite's note; a group invite's name. */
  label: string;
  status: InviteStatus;
  /** Seconds since the epoch. */
  expiresAt: number;
  /** ISO timestamp. */
  created: string;
  createdBy: string;
  /** Person invites: the email that registered with it, and when (ISO). */
  usedBy: string | null;
  usedAt: string | null;
  revokedAt: string | null;
  /** Where the site sent it, and when last (ISO); null for one whose link somebody passes on. */
  email?: string | null;
  sentAt?: string | null;
  /** It was opened, and the code of the first sign-in (or of the registration) has not been entered yet. */
  waiting?: boolean;
  /** An administrator's AI assistant made it, and was not given the link: `inviteLink` makes one. */
  viaAssistant?: boolean;
  /** Group invites: places, places taken, and who joined. */
  maxUses?: number;
  uses?: number;
  joined?: InviteJoin[];
  /** In the answer that creates the invite or makes its link, and in the list for one that can still be used (never one the site emailed, nor one from before codes were kept). */
  code?: string;
}

export type InviteInput =
  /** `livingConfirmed`: yes, they are, though the record does not say so (asked for by `409 not_marked_living`) */
  | { kind?: 'person'; personId: string; label?: string; expiresDays?: number; livingConfirmed?: true }
  | { kind: 'group'; label: string; expiresDays: number; maxUses?: number };

/** An invitation the site sends by email, for one person. */
export interface InvitationInput { personId: string; email: string; expiresDays: number; message?: string; livingConfirmed?: true }

export interface OkAnswer {
  ok: true;
}

/** The answers to an admin removing a suggestion, or one attached file, for good. */
export interface RemovedSuggestion {
  removed: { id: string; attachments: number; versions: number; changeKept: boolean };
}
export interface RemovedUpload {
  removed: { id: string; suggestionId?: string; versions: number };
}

/** The answer to a report on an action. */
export interface ActionReportAnswer {
  suggestion: Suggestion;
  action: Action;
}

// ---------------------------------------------------------------------------------------------
// errors
// ---------------------------------------------------------------------------------------------

/** What the store rejects with. `status` is the HTTP status (0 when the server was not reached); `code`
    is the API's error code, or one of the store's own: `network`, `signin`, `load`, `unsupported`,
    `not_found`, `upload_failed`, `http_<status>`. */
export interface StoreError extends Error {
  status: number;
  code: string;
  /** the parsed JSON error body, whole (e.g. `candidates` of `namesake_exists`, `now` of `changed_since`) */
  body?: Record<string, unknown>;
}
