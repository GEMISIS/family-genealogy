/* The shapes the build reads and writes.

   Two halves. The RESEARCH FILES of a workspace are written by hand and by research agents: every field of
   them is optional here, because the build takes what it finds and fills in the rest (the tools keep their
   own checks for a field that is missing or of the wrong kind; a type in this half says what a field is
   meant to hold, not that it was checked). The BUILT DATA is what tools/build.ts writes under
   <workspace>/site/data and <workspace>/api-data, and what the browser app and the API read.

   Shapes in words: docs/spec.md. The family config and the workspace: tools/lib/workspace.ts. */
import type { Side } from './workspace.ts';
import type { Births, PlaceSummary, Resolved } from '../places.ts';

/* ======================================================================================
   Research files (read)
   ====================================================================================== */

/** A source as a research file cites it: its own key in that file, a built source number, or "old:N" (a source of the first tree). */
export type SourceKey = string | number;

/* ---------- research/_baseline/{people,sources}.json: the first tree ---------- */
export interface BasePerson {
  id: string;
  name: string;
  /** "1890 – 1962 · Millbrook": shown as it is for minors, and the fallback lifespan */
  years?: string;
  rel?: string;
  /** the first tree's own branch key (family config, firstTree) */
  branch?: string;
  /** "confirmed" | "probable" | …; "unknown" marks a placeholder */
  conf: string;
  parents?: string[];
  spouse?: string;
  /** [born, lived, died] as "date, place" strings */
  loc?: (string | null)[];
  src?: number[];
  ev?: string;
  story?: string;
  /** a list of names; the first tree also used a string of search keywords, which is not kept */
  aka?: string[] | string;
  wall?: string;
  gen?: number | null;
  /* layout and embedded pictures of the first tree's own page (tools/packets.ts leaves them out) */
  x?: number;
  y?: number;
  photo?: string;
  figure?: unknown;
  small?: unknown;
}
/** [title, what it says, url]; the list is numbered from 1, so entry 0 is null */
export type BaseSource = [title: string, says?: string, url?: string] | null;

/* ---------- research/_source-numbers.json: the number every research source has, for good (tools/ledger.ts) ---------- */
/** what a number was given to; `says` is a short hash of what the source says */
export interface LedgerEntry { n: number; title: string; url: string; says?: string }
/** what an identity names now; `before`: what it named under other numbers, so that those come back to their sources */
export interface LedgerIdentity extends LedgerEntry { before?: LedgerEntry[] }
export interface LedgerFile {
  v: 1;
  /** the highest research number ever given */
  highest: number;
  /** the highest number ever given to a source only the journeys file has (from 100,001 up) */
  highestJourney: number;
  /** the numbers that had no source at the last build */
  gone: number[];
  /** by "<folder of research/>/<name without .json>:<key>"; the first tree's by "_baseline/sources:<position>" */
  sources: Record<string, LedgerIdentity>;
}

/* ---------- research/<branch>/findings.json and every supplement of the same shape
   (leads.json, kin.json, passN.json, _family/findings.json, _supplements/*.json) ---------- */
export interface FindingsSource {
  key: string;
  title?: string;
  url?: string;
  kind?: string;
  says?: string;
  quote?: string;
  checked?: string;
  citation?: string;
}
export interface FindingsEvent { date?: string; place?: string }
export interface FindingsBurial { place?: string; url?: string }
export interface FindingsSpouse { id: string; married?: string }
export interface FindingsTimelineItem { date?: string | number; text?: string; src?: SourceKey[] }
export interface FindingsPerson {
  id?: string;
  name?: string;
  sex?: string;
  aka?: string[];
  birth?: FindingsEvent;
  death?: FindingsEvent;
  burial?: FindingsBurial;
  status?: string;
  parents?: string[];
  spouses?: FindingsSpouse[];
  evidence?: string;
  summary?: string;
  bio?: string;
  timeline?: FindingsTimelineItem[];
  src?: SourceKey[];
  changes?: string;
  /* supplements only */
  living?: boolean;
  alt_parents?: string[];
  bio_append?: string;
  note?: string;
  /** hand-checked supplements: which family line the person belongs to */
  group?: string;
}
/** A photograph a research file found (tools/photos.ts fetches and files it). */
export interface FindingsPhoto {
  file?: string;
  url?: string;
  page_url?: string;
  people?: string[];
  kind?: string;
  caption?: string;
  credit?: string;
  rights?: string;
  year?: string;
  identity_confidence?: string;
  [more: string]: unknown;
}
/** research/_raw-photos.json: every photograph the research files name, with the branch it came from. */
export interface RawPhoto extends FindingsPhoto {
  branch: string;
  people: string[];
}
export interface RejectedClaim { claim?: string; why?: string; [more: string]: unknown }

/* the parts of a supplement that are not people (tools/service.ts) */
export interface ServiceEntryInput {
  person_id?: string | null;
  /** for a relative with no profile of their own: "Name (1918–1945), relation", and whose page names them */
  name?: string;
  mentioned_in?: string;
  war?: string;
  war_detail?: string;
  side?: string;
  branch_of_service?: string;
  unit?: string;
  rank?: string;
  from?: string;
  to?: string;
  engagements?: string[];
  fate?: string;
  files?: string[];
  /** "confirmed" | "probable" | "lead" (anything else counts as a lead) */
  identification?: string;
  ties?: string;
  src?: SourceKey[];
}
export interface LikenessLeadInput { person_id?: string; description?: string; url?: string; why_uncertain?: string }
export interface ServiceCheckInput { person_id?: string; war?: string; result?: string }
export interface PlaceToSeeInput {
  title?: string;
  institution?: string;
  town?: string;
  region?: string;
  country?: string;
  kind?: string;
  relates_to?: string[];
  relevance?: string;
  what?: string;
  catalogue?: string;
  url?: string;
  visit_note?: string;
  image?: string;
}

export interface Findings {
  branch?: string;
  summary?: string;
  open_questions?: string[];
  rejected?: RejectedClaim[];
  sources?: FindingsSource[];
  photos?: FindingsPhoto[];
  people?: FindingsPerson[];
  /* one hand-checked supplement carries these */
  service?: ServiceEntryInput[];
  service_checks?: ServiceCheckInput[];
  likeness_leads?: LikenessLeadInput[];
  places_to_see?: PlaceToSeeInput[];
}

/* ---------- research/_overrides.json ---------- */
export interface Overrides {
  /** {duplicate id: the id that is kept} */
  alias?: Record<string, string>;
  drop?: string[];
  /** {person id: fields of the build's own person record to set} */
  patch?: Record<string, Record<string, unknown>>;
  /** ["branch:person id"]: leave that branch's record of the person out */
  dropBranchPerson?: string[];
  /** {source number: {title?, says?, quote?}} */
  sourcePatch?: Record<string, Partial<SourceRecord>>;
  /** {person id: a person record to add when nobody has that id} */
  add?: Record<string, Record<string, unknown>>;
}

/* ---------- research/_actions.json ("Help wanted") ---------- */
export interface ActionResourceInput {
  id?: string;
  name?: string;
  kind?: string;
  cost?: string;
  cost_checked?: string;
  url?: string;
  what?: string;
  free_ways?: string[];
  how_to_start?: string[];
  notes?: string;
}
export interface ActionWhereInput { institution?: string; url?: string; address?: string; phone?: string }
export interface ActionInput {
  id?: string;
  title?: string;
  kind?: string;
  question?: string;
  settles?: string[];
  branches?: string[];
  unlocks?: string;
  value?: string;
  value_why?: string;
  resource?: string | null;
  cost?: string;
  time?: string;
  who?: string;
  steps?: string[];
  bring_back?: string[];
  where?: ActionWhereInput | null;
  checked?: string;
  checked_note?: string;
  /** source keys, and references to where in the research the action was noted */
  src?: SourceKey[];
}
export interface ActionsFile {
  v?: number;
  updated?: string;
  resources?: ActionResourceInput[];
  actions?: ActionInput[];
}

/* ---------- research/_walls/<list>.json ("Where the trail stops") ---------- */
export interface WallWhereInput { place?: string; from?: string | number; to?: string | number; then?: string; now?: string; placed?: boolean }
export interface WallRecordInput { record?: string; covers?: string; held_by?: string; access?: string; url?: string; note?: string }
export interface WallSearchInput { date?: string; where?: string; how?: string; url?: string; result?: string; found?: string; by?: string }
export interface WallNotYetInput { record?: string; why?: string; access?: string; where?: string }
export interface WallCandidateInput { name?: string; why?: string; grade?: string }
export interface WallRecheckInput { what?: string; url?: string; news_would_be?: string }
export interface WallInput {
  person_id?: string;
  name?: string;
  known?: string;
  where_when?: WallWhereInput;
  records?: WallRecordInput[];
  searched?: WallSearchInput[];
  not_yet_searched?: WallNotYetInput[];
  candidates?: WallCandidateInput[];
  verdict?: string;
  verdict_why?: string;
  recheck?: WallRecheckInput[];
  added_this_pass?: string[];
  last_checked?: string;
}
export interface WallsFile {
  list?: string;
  updated?: string;
  walls?: WallInput[];
}
/** One list of the walls folder as tools/walls.ts reads it. */
export interface WallList {
  file: string;
  list: string;
  updated: string;
  walls: WallInput[];
}

/* ---------- stories/*.json ---------- */
export interface StoryBlock {
  t?: string;
  html?: string;
  text?: string;
  media?: string;
  caption?: string;
  /** who a quote is from */
  cite?: string;
  ids?: string[];
  /** the sources the whole block rests on: ids in a chapter's file, the record's numbers once built (tools/cite.ts) */
  src?: SourceKey[];
  [more: string]: unknown;
}
export interface Story {
  slug?: string;
  /** the addresses the chapter had before its `slug` changed: they keep working, and lead to it */
  was?: string[];
  order?: number;
  branch?: string;
  side?: string;
  kicker?: string;
  title?: string;
  dek?: string;
  hero?: string;
  people?: string[];
  body?: StoryBlock[];
  [more: string]: unknown;
}

/* ---------- archive/index.json: {url: what was saved of it} (tools/archive.ts writes it) ---------- */
export interface ArchiveEntry {
  n?: number;
  fetched?: string;
  status?: number;
  type?: string;
  /** "archive/sources/0030-….html" */
  file?: string;
  text?: string;
  bytes?: number;
  /** the download met a robot check or a login wall: what was saved is not the page */
  blocked?: boolean;
  /** a page saved through a browser, or page text a researcher saved by hand ("research/<branch>/cache/<file>.txt") */
  browser_file?: string;
  browser_pdf?: string;
  /** the address of a Wayback Machine copy, and the file saved from it */
  wayback?: string;
  wayback_file?: string;
  [more: string]: unknown;
}
export type ArchiveIndex = Record<string, ArchiveEntry>;
/** research/_linkcheck.json: {url: HTTP status} */
export type LinkCheck = Record<string, number>;

/* ---------- photos/manifest.json (tools/photos.ts writes it; the build attaches it and writes it out as media.json) ---------- */
export interface MediaItem {
  id: string;
  file?: string;
  w?: number;
  h?: number;
  people?: string[];
  kind?: string;
  caption?: string;
  credit?: string;
  rights?: string;
  year?: string;
  avatarFor?: string;
  avatar?: string;
  [more: string]: unknown;
}

/* ======================================================================================
   Built data (written)
   ====================================================================================== */

/* ---------- site/data/people.json ---------- */
export interface PersonSpouse { id: string; m?: string }
/** A parent's other husband or wife: "step" married the parent after this child was born, "earlier" before; "other" = order not known. */
export interface PersonStep { id: string; via: string; kind: 'step' | 'earlier' | 'other' }
export interface PersonBirth extends Partial<Resolved> { d: string; p: string }
export interface PersonDeath { d: string; p: string }
export interface PersonBurial { p: string; u: string }
/** d: the date as written, a string (a bare number only where a second branch's file gave the year as one: the build keeps it as it is) */
export interface PersonTimelineItem { d: string | number; t: string; s: number[] }
export interface PersonRecord {
  id: string;
  name: string;
  /** "M" | "F" | "U" */
  sex: string;
  /** "p" | "m" | "r" (paternal, maternal, the root itself) */
  side: string | null;
  group: string;
  /** "confirmed" | "probable" | "lead" | "rejected" | "unknown" */
  status: string;
  years: string;
  rel: string;
  /** generations above the people at the root; null for everyone who is not a direct ancestor */
  gen: number | null;
  parents: string[];
  steps?: PersonStep[];
  stepGen?: number;
  leadParents?: string[];
  /** reachable from the root only by crossing a lead link: the generation it would be */
  possible?: number;
  spouses: PersonSpouse[];
  src: number[];
  aka?: string[];
  /** read from the name (services/api/src/core/name-parts.ts); the import works out its own */
  surname?: string;
  /** only ever derived from a parent's surname here: the research records none */
  birthSurname?: string;
  birthSurnameDerived?: true;
  surnameAtBirth?: string;
  living?: 1;
  minor?: 1;
  isNew?: 1;
  born?: PersonBirth;
  died?: PersonDeath;
  buried?: PersonBurial;
  lived?: string;
  evidence?: string;
  summary?: string;
  timeline?: PersonTimelineItem[];
  wall?: string;
  changes?: string;
  bio?: string[];
  /** The summary line and the paragraphs as one markdown document (services/api/src/core/narrative.ts). */
  narrative?: string;
  relVia?: string;
  media?: string[];
  photo?: string;
}
/** What the builders of service, actions and walls read of a built person (a whole PersonRecord, or less). */
export interface PersonLike {
  id: string;
  name: string;
  years?: string;
  rel?: string;
  status?: string;
  group?: string;
  gen?: number | null;
  possible?: number;
  born?: { d?: string; p?: string } | null;
  died?: { d?: string; p?: string } | null;
  buried?: { p?: string; u?: string } | null;
  lived?: string;
}
/** The four fields a person is listed by wherever another record names them. */
export interface PersonRef { id: string; name: string; years: string; rel: string }

/* ---------- site/data/sources.json ---------- */
export interface SourceRecord {
  n: number;
  title: string;
  says: string;
  quote?: string;
  url: string;
  kind: string;
  /** how far it was read: "earlier" (the first tree), "snippet", "full", … */
  checked: string;
  /** the branch or pass that added it */
  from: string;
  dead?: 1;
  /** a saved copy exists */
  kept?: 1;
  /** a Wayback Machine address */
  wb?: string;
}

/* ---------- site/data/meta.json ---------- */
export interface MetaBranch {
  id: string;
  label: string;
  side: Side;
  summary: string;
  open: string[];
  rejected: RejectedClaim[];
  count: number;
}
export interface Meta {
  title: string;
  rootNames: string[];
  /** the one name the header shows, when the family config gives one */
  shortName?: string;
  built: string;
  people: number;
  ancestors: number;
  generations: number;
  walls: { total: number; open: number };
  earliestYear: number;
  earliestLeadYear: number;
  sources: number;
  kept: number;
  media: number;
  added: number;
  branches: MetaBranch[];
}

/* ---------- site/data/places.json ---------- */
export interface PlacesFile extends PlaceSummary {
  /** the same summary for everyone in the record, not only direct ancestors */
  all: PlaceSummary;
  births: Births;
}

/* ---------- site/data/service.json ---------- */
export interface War { id: string; label: string; from: number | null; to: number | null; span?: 1 }
export interface WarCount {
  id: string;
  label: string;
  from: number | null;
  to: number | null;
  count: number;
  span?: 1;
  sides?: { id: string; label: string; count: number }[];
}
export interface ServiceEntry {
  id: string;
  war: string;
  label: string;
  also?: string[];
  detail?: string;
  side?: string;
  sg?: string;
  /** null for a relative who has no profile: `via` is then the person whose page names them */
  person: string | null;
  name: string;
  years: string;
  rel: string;
  gen?: number;
  unproven?: 1;
  via?: string | null;
  viaName?: string;
  branch: string;
  unit: string;
  rank: string;
  from: string;
  to: string;
  engagements: string[];
  fate: string;
  files: string[];
  grade: string;
  ties: string;
  src: number[];
}
export interface LikenessLead extends PersonRef { description: string; why: string; url?: string }
export interface ServiceData {
  wars: WarCount[];
  entries: ServiceEntry[];
  likeness: LikenessLead[];
  people: number;
  checked: number;
  open: string[];
}

/* ---------- site/data/visit.json ---------- */
export interface VisitRegion { id: string; label: string; country: string; near?: 1; places: number; graves: number }
export interface VisitEntry {
  id: string;
  title: string;
  institution: string;
  town: string;
  region: string;
  country: string;
  rg: string;
  kind: string;
  relevance: 'names' | 'context' | 'unit';
  people: PersonRef[];
  what: string;
  catalogue: string;
  url: string;
  visit_note: string;
  media?: string;
  near_home?: 1;
}
export interface VisitGrave { place: string; rg: string; people: PersonRef[]; near_home?: 1 }
export interface VisitData { regions: VisitRegion[]; entries: VisitEntry[]; graves: VisitGrave[]; unplaced: number }

/* ---------- site/data/homes.json and journeys.json: what GET /api/places/homes and the journeys routes answer ---------- */
/** One dated place of living. `cc`/`rg` are "" when the place is in no known country; coordinates are null unless the place has them. */
export interface HomeEntry {
  year: number;
  /** always null in the build: a census says where someone was in its own year, and the research's homes carry no last year */
  endYear: number | null;
  place: string;
  cc: string;
  rg: string;
  lat: number | null;
  lon: number | null;
  /** "home": a home of the record that carries a year. "census": a census milestone that counted the person there. */
  basis: 'home' | 'census';
}
/** site/data/homes.json: each person's homes by year; people without one are left out. */
export interface HomesData { homes: Record<string, HomeEntry[]> }
/** An end or a stop of a journey: the name of the place, the modern country and region ("" when not known), coordinates only when the place has them. */
export interface JourneyPlace { name: string; cc: string; rg: string; lat?: number; lon?: number }

/* ---------- api-data/copies.json: {source number: the saved copies of it, as keys in the archive bucket} ---------- */
export interface SavedCopy { file?: string; text?: string; pdf?: string; wayback?: string }

/* ---------- site/data/actions.json ---------- */
export interface ActionResource {
  id: string;
  name: string;
  kind: string;
  cost: string;
  cost_checked: string;
  url: string;
  what: string;
  free_ways: string[];
  how_to_start: string[];
  notes: string;
}
export interface ActionWhere { institution: string; url: string; address: string; phone: string }
export interface Action {
  id: string;
  /** for the whole family, not one branch */
  whole?: 1;
  title: string;
  kind: string;
  question: string;
  settles: PersonRef[];
  branches: string[];
  unlocks: string;
  value: string;
  value_why: string;
  resource: string | null;
  cost: string;
  time: string;
  who: string;
  steps: string[];
  bring_back: string[];
  where: ActionWhere | null;
  checked: string;
  checked_note: string;
  src: number[];
  /** where in the research the action was noted */
  from: string[];
}
export interface ActionsData { v: 1; updated: string; resources: ActionResource[]; actions: Action[] }

/* ---------- site/data/walls.json ---------- */
export interface WallRecord {
  id: string;
  list: string;
  name: string;
  years: string;
  rel: string;
  status: string;
  group: string;
  via: { id: string; name: string }[];
  known: string;
  where: { place: string; from: string; to: string; then: string; now: string; placed: boolean };
  area: string;
  records: { record: string; covers: string; held_by: string; access: string; url: string; note: string }[];
  searched: { date: string; where: string; how: string; url: string; result: string; found: string; by: string }[];
  not_yet: { record: string; why: string; access: string; where: string }[];
  candidates: { name: string; why: string; grade: 'lead' }[];
  verdict: string;
  verdict_why: string;
  recheck: { what: string; url: string; news_would_be: string }[];
  added: string[];
  last_checked: string;
  gen?: number;
  possible?: number;
  stale?: 1;
}
export interface WallCounts {
  total: number;
  open: number;
  stale: number;
  verdict: Record<string, number>;
  branch: Record<string, number>;
}
export interface WallsData {
  v: 1;
  built: string;
  lists: { list: string; updated: string; walls: number }[];
  counts: WallCounts;
  walls: WallRecord[];
}
