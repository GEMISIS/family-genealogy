/* The record as an administrator edits it: the shapes the API answers with and the typed calls (api mode
   only; every route here is `adminOnly` except the reads at the end, which are the members' own for an
   administrator who is linked to someone in the tree and the administrators' for one linked to nobody).

   The shapes are those of services/api/src/core/admin.ts (`getPerson`, `linkView`, `partnershipView`,
   `unsourcedLinks`, `hidden`, `remove`, …) and the routes are those of services/api/src/routes/admin.ts.
   A person patch goes through the same gate as a suggestion's (`validatePatch` in core/overlays.ts): the
   fields it may set are the keys of `PersonFields` below. */
import { st } from './core.ts';
import { needPictures, pictureOf, picturesHeard } from './photos-api.ts';
import { api, enc, qs } from './store.ts';
import type { HiddenList } from './admin-api.ts';
import type { Media, Person, Source, SourceView, StoreError, Suggestion } from './types.ts';

// ---------------------------------------------------------------------------------------------
// people
// ---------------------------------------------------------------------------------------------

/** One line of `GET /api/admin/people`. */
export interface AdminPersonLine {
  id: string;
  name: string;
  /** "1907 – 1970", "b. 1961"; '' when the record has none. */
  years: string;
  /** What the person is to the roots; '' when not worked out. */
  rel: string;
  living: boolean;
  minor: boolean;
  /** A death is on record. */
  died: boolean;
}

export interface AdminPeopleResult {
  total: number;
  people: AdminPersonLine[];
}

/** The parts of a name the record keeps beside the display name ('' when not set). */
export interface AdminNames {
  /** the first name alone */
  given: string;
  middle: string;
  surname: string;
  birthMiddle: string;
  birthSurname: string;
}

export const LINK_KINDS = ['birth', 'adoptive', 'step', 'foster'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export const LINK_GRADES = ['confirmed', 'probable', 'lead', 'rejected', 'alternative', 'unknown'] as const;
export type LinkGrade = (typeof LINK_GRADES)[number];

/** One child-and-parent pair. */
export interface AdminLink {
  childId: string;
  parentId: string;
  kind: LinkKind;
  grade: LinkGrade;
  /** An unproven lead: drawn only when the viewer has leads switched on. */
  possible: boolean;
  evidence: string;
  /** Set when the pair is (also) a step relation. */
  stepTiming: string | null;
  /** The parent through whom a step-parent is one. */
  via: string | null;
}

/** A marriage or partnership. `a` < `b`; the id is `<a>~<b>`. */
export interface AdminPartnership {
  id: string;
  a: string;
  b: string;
  /** "marriage" unless said otherwise (free text, at most 40 characters). */
  kind: string;
  startDate: string;
  startYear: number | null;
  startPlace: string;
  endDate: string;
  endReason: string;
  grade: LinkGrade;
  evidence: string;
}

/** A source cited for a parent link (childId + parentId) or for a partnership. */
export interface LinkCitation {
  id: string;
  /** The source's number. */
  source: number;
  childId: string | null;
  parentId: string | null;
  partnershipId: string | null;
  note: string;
}

export interface AdminAccount {
  sub: string;
  email: string;
  role: string;
  status: string;
}

/** A picture a person is in, as their admin record lists it (the hidden ones included). */
export interface AdminPicture {
  id: string;
  caption: string;
  /** photo, document, …; '' when not said */
  kind: string;
  /** record (the research's) or self (a member added it) */
  origin: string;
  hidden: boolean;
}

/** `GET /api/admin/people/{id}`: the whole record with what members do not see. */
export interface AdminPersonRecord {
  person: Person;
  names: AdminNames;
  /** The whole person is hidden from members. */
  hidden: boolean;
  /** Fields hidden one at a time (API names: born, died, bio, …). */
  hiddenFields: string[];
  /** Links in which this person is the child. */
  parentLinks: AdminLink[];
  /** Links in which this person is the parent. */
  childLinks: AdminLink[];
  partnerships: AdminPartnership[];
  /** Citations on any of those links and partnerships. */
  linkCitations: LinkCitation[];
  /** Every picture this person is in. */
  media: AdminPicture[];
  account: AdminAccount | null;
}

/** The fields `PATCH /api/admin/people/{id} {fields}` may set (null removes one; `name` cannot be removed).
    `born`, `died` and `buried` change part by part: `{born: {d}}` keeps the place, and a part sent as null is
    cleared while the rest of the field is kept (the field goes when its last part does). */
export interface PersonFields {
  name?: string;
  sex?: 'M' | 'F' | 'U' | null;
  side?: 'p' | 'm' | 'r' | null;
  status?: string | null;
  group?: string | null;
  years?: string | null;
  rel?: string | null;
  lived?: string | null;
  relVia?: string | null;
  gen?: number | null;
  possible?: number | null;
  living?: 1 | null;
  minor?: 1 | null;
  isNew?: 1 | null;
  born?: { d?: string | null; p?: string | null } | null;
  died?: { d?: string | null; p?: string | null } | null;
  buried?: { p?: string | null; u?: string | null } | null;
  aka?: string[] | null;
  src?: number[] | null;
  evidence?: string | null;
  summary?: string | null;
  wall?: string | null;
  changes?: string | null;
  bio?: string[] | null;
  timeline?: { d: string; t: string; s: number[] }[] | null;
}

export interface PersonPatch {
  fields?: PersonFields;
  names?: Partial<AdminNames>;
  reason?: string;
}

/** What `POST /api/admin/people` takes as the new person: a name, and any field a patch may set (the id is
    made by the API from the name). */
export type NewPerson = PersonFields & { name: string };

/** `PATCH /api/admin/people/{id}` answers with the person and the parts of the name as they are now. */
export interface PersonSaved {
  person: Person;
  names: AdminNames;
}

export interface MergeResult {
  /** The person kept. */
  into: string;
  /** The row that is gone. */
  removed: string;
  /** How many rows of each kind moved (parentLinks, citations, partnerships, events, pictures, chapters, service,
      placesToVisit, journeys, invites, accounts, suggestions). A kind nothing moved in may be left out. */
  moved: Record<string, number>;
}

/** What a merge would do (`{into, dryRun: true}`): the API carries it out in a transaction it then undoes, so
    the counts and the person it would leave are exact, and nothing changes. */
export interface MergePreview extends MergeResult {
  dryRun: true;
  /** The kept person as the merge would leave them. */
  person: Person;
}

// ---------------------------------------------------------------------------------------------
// links, partnerships, citations
// ---------------------------------------------------------------------------------------------

export interface LinkInput {
  kind?: LinkKind;
  grade?: LinkGrade;
  possible?: boolean;
  evidence?: string;
  reason?: string;
}

export interface PartnershipInput {
  kind?: string;
  startDate?: string;
  startPlace?: string;
  endDate?: string;
  endReason?: string;
  grade?: LinkGrade;
  evidence?: string;
  reason?: string;
}

/** What a citation is for: one parent link, or one partnership. */
export type CitationTarget = { childId: string; parentId: string } | { partnershipId: string };

export interface UnsourcedParentLink {
  childId: string;
  childName: string;
  parentId: string;
  parentName: string;
  kind: LinkKind;
  grade: LinkGrade;
  possible: boolean;
}

export interface UnsourcedPartnership {
  id: string;
  a: string;
  aName: string;
  b: string;
  bName: string;
  grade: LinkGrade;
}

/** `GET /api/admin/links/unsourced`. Rejected links and step relations are not counted: neither is asked for a source. */
export interface UnsourcedLinks {
  parentLinks: UnsourcedParentLink[];
  partnerships: UnsourcedPartnership[];
  totals: { parentLinks: number; unsourcedParentLinks: number; partnerships: number; unsourcedPartnerships: number };
}

// ---------------------------------------------------------------------------------------------
// sources and their files
// ---------------------------------------------------------------------------------------------

/** Why the site has no copy of a web page it was to save. */
export type CopyFailure = 'bad-address' | 'not-public' | 'unreachable' | 'timeout' | 'redirects' | 'too-large' | 'status' | 'not-found' | 'blocked' | 'consent' | 'login' | 'empty' | 'unsupported' | 'storage' | 'interrupted';

/** A source added on the site without a copy of the page it cites. `removed`: a copy was kept, and hidden or removed since. */
export interface MissingCopy {
  n: number;
  title: string;
  url: string;
  state: 'wanted' | 'trying' | 'waiting' | 'given-up' | 'removed';
  reason: CopyFailure | null;
  httpStatus: number | null;
  attempts: number;
  lastAt: string | null;
  nextAt: string | null;
  /** a copy is shown, of the address the source had before */
  olderCopy: boolean;
}

/** What `POST /api/admin/sources` and `PATCH /api/admin/sources/{n}` take ('' clears a text). */
export interface SourceInput {
  title?: string;
  url?: string;
  kind?: string;
  says?: string;
  quote?: string;
  checked?: string;
  heldBy?: string;
  reference?: string;
  reason?: string;
}

/** A source as a list gives it, with who holds it and where in their holdings it is when an administrator has
    recorded them. */
export interface HeldSource extends SourceView {
  heldBy?: string | null;
  reference?: string | null;
}

/** `GET /api/sources/{n}`: one source (with `heldBy` and `reference`, null when not recorded), who cites it and
    its files in page order. The answer also says what else rests on the source (links, journeys, work and so
    on) and how it was read; the admin pages do not use those. */
export interface SourceDetail {
  source: Source & { heldBy: string | null; reference: string | null };
  citedBy: { id: string; name: string }[];
  citedCount: number;
  files: SourceFile[];
}

/** One file of a source: a scan an administrator attached (`role: "scan"`) or a saved copy. */
export interface SourceFile {
  id: string;
  role: string;
  page: number;
  name: string;
  type: string;
  bytes: number | null;
}

// ---------------------------------------------------------------------------------------------
// hide and remove
// ---------------------------------------------------------------------------------------------

/** What this module hides or removes (the API also takes event, upload, suggestion and account). */
export type ModeratedKind = 'person' | 'field' | 'media' | 'source-file';

export interface HideAnswer {
  kind: string;
  id: string;
  hidden: boolean;
}

export interface RemovedAnswer {
  kind: string;
  id: string;
  /** Stored versions of files that were deleted. */
  versions: number;
  detail: Record<string, number | boolean | string>;
}

/** `GET /api/admin/hidden`, as the record pages read it: the hidden people, fields, pictures and source files
    (the whole answer is `HiddenList` in admin-api.ts). */
export type HiddenMarks = Pick<HiddenList, 'people' | 'fields' | 'media' | 'sourceFiles'>;

// ---------------------------------------------------------------------------------------------
// calls
// ---------------------------------------------------------------------------------------------

/* The reads members have, at the members' address for an account that has the record open, else the
   administrators' own (core/admin-reads.ts): an administrator linked to nobody is refused the member routes. */
const read = (path: string): string => (st.loaded ? '/api/' : '/api/admin/') + path;
/** Picture ids of one request of the administrators' route: they are long, and the gateway takes about 10 kB of address. */
const PICTURES_AT_ONCE = 40;

/* every picture of these ids that members can see, in the order asked (hidden and unknown ones are left out) */
function picturesById(ids: readonly string[]): Promise<Media[]> {
  /* with the record open, what every page knows of them (photos-api.ts) */
  if (st.loaded) return needPictures(ids).then(() => ids.flatMap((id) => pictureOf(id) || []));
  const out: Media[] = [];
  const next = (at: number, offset: number): Promise<Media[]> => {
    const some = ids.slice(at, at + PICTURES_AT_ONCE);
    if (!some.length) return Promise.resolve(out);
    return api<{ total: number; pictures: Media[] }>('GET', '/api/admin/pictures' + qs({ ids: some.join(','), limit: PICTURES_AT_ONCE, offset })).then((r) => {
      out.push(...r.pictures);
      /* an answer cut short is followed to its end */
      return r.pictures.length && offset + r.pictures.length < r.total ? next(at, offset + r.pictures.length) : next(at + PICTURES_AT_ONCE, 0);
    });
  };
  return next(0, 0);
}

const link = (child: string, parent: string): string => '/api/admin/links/' + enc(child) + '/' + enc(parent);
/* a reason goes with a write only when one was given */
function withReason<T extends object>(body: T, reason?: string): T & { reason?: string } { return reason ? { ...body, reason } : body; }

export const recordApi = {
  // --- people
  people: (q: string, limit: number): Promise<AdminPeopleResult> => api<AdminPeopleResult>('GET', '/api/admin/people' + qs({ q, limit })),
  person: (id: string): Promise<AdminPersonRecord> => api<AdminPersonRecord>('GET', '/api/admin/people/' + enc(id)),
  createPerson: (person: NewPerson, reason?: string): Promise<Person> => api<{ person: Person }>('POST', '/api/admin/people', withReason({ person }, reason)).then((j) => j.person),
  /** Fields and names in one call; a part of born, died or buried sent as null is cleared. */
  editPerson: (id: string, patch: PersonPatch): Promise<PersonSaved> => api<PersonSaved>('PATCH', '/api/admin/people/' + enc(id), patch),
  /** Merges `id` into `into`: `id`'s links, events, citations and pictures move, then that row is gone. Not undoable. */
  merge: (id: string, into: string, reason: string): Promise<MergeResult> => api<{ merged: MergeResult }>('POST', '/api/admin/people/' + enc(id) + '/merge', { into, reason }).then((j) => j.merged),
  /** What that merge would move and the person it would leave; nothing changes. `409 both_have_accounts` as for the merge itself. */
  mergePreview: (id: string, into: string): Promise<MergePreview> => api<{ merged: MergePreview }>('POST', '/api/admin/people/' + enc(id) + '/merge', { into, dryRun: true }).then((j) => j.merged),

  // --- parent links and partnerships
  addLink: (childId: string, parentId: string, body: LinkInput): Promise<AdminLink> => api<{ link: AdminLink }>('POST', '/api/admin/links', { childId, parentId, ...body }).then((j) => j.link),
  editLink: (childId: string, parentId: string, body: LinkInput): Promise<AdminLink> => api<{ link: AdminLink }>('PATCH', link(childId, parentId), body).then((j) => j.link),
  /** The link goes with its citations; the change log keeps them with the entry, and undoing the removal there
      puts the link back with the citations whose sources are still in the record. */
  removeLink: (childId: string, parentId: string, reason: string): Promise<unknown> => api<unknown>('DELETE', link(childId, parentId) + qs({ reason })),
  addPartnership: (a: string, b: string, body: PartnershipInput): Promise<AdminPartnership> => api<{ partnership: AdminPartnership }>('POST', '/api/admin/partnerships', { a, b, ...body }).then((j) => j.partnership),
  editPartnership: (id: string, body: PartnershipInput): Promise<AdminPartnership> => api<{ partnership: AdminPartnership }>('PATCH', '/api/admin/partnerships/' + enc(id), body).then((j) => j.partnership),
  /** As for a link: the partnership and its citations, which come back with it when the removal is undone. */
  removePartnership: (id: string, reason: string): Promise<unknown> => api<unknown>('DELETE', '/api/admin/partnerships/' + enc(id) + qs({ reason })),
  /** `limit` rows of each list from `offset`, or of the one `list` named; the totals are of all of them. */
  unsourced: (page: { limit: number; offset?: number; list?: 'parentLinks' | 'partnerships' }): Promise<UnsourcedLinks> => api<UnsourcedLinks>('GET', '/api/admin/links/unsourced' + qs(page)),

  // --- citations on links and partnerships
  cite: (source: number, target: CitationTarget, note?: string): Promise<LinkCitation> => api<{ citation: LinkCitation }>('POST', '/api/admin/citations', note ? { source, ...target, note } : { source, ...target }).then((j) => j.citation),
  removeCitation: (id: string, reason: string): Promise<unknown> => api<unknown>('DELETE', '/api/admin/citations/' + enc(id) + qs({ reason })),

  // --- sources and their files
  createSource: (body: SourceInput): Promise<Source> => api<{ source: Source }>('POST', '/api/admin/sources', body).then((j) => j.source),
  editSource: (n: number, body: SourceInput): Promise<Source> => api<{ source: Source }>('PATCH', '/api/admin/sources/' + enc(n), body).then((j) => j.source),
  /** An approved upload becomes a scan of the source, after the others or at `page`. `409 not_approved` otherwise. */
  attachFile: (n: number, uploadId: string, page?: number): Promise<SourceFile> => api<{ file: SourceFile }>('POST', '/api/admin/sources/' + enc(n) + '/files', page ? { uploadId, page } : { uploadId }).then((j) => j.file),
  /** The scans of a source become pages 1, 2, 3… in this order, in one request. → how many changed page. */
  orderFiles: (n: number, order: string[]): Promise<number> => api<{ ok: true; moved: number }>('PATCH', '/api/admin/sources/' + enc(n) + '/files', { order }).then((j) => j.moved),

  /** `GET /api/admin/source-copies`: the sources added on the site whose page has no saved copy, the newest first. */
  missingCopies: (): Promise<{ kept: number; missing: MissingCopy[] }> => api<{ kept: number; missing: MissingCopy[] }>('GET', '/api/admin/source-copies'),
  /** Asks for the page to be fetched once more; it happens within a minute or so, not in this request. */
  retryCopy: (n: number): Promise<unknown> => api<unknown>('POST', '/api/admin/source-copies/' + enc(n) + '/retry', {}),

  // --- hide (instant, reversible) and remove for good
  hide: (kind: ModeratedKind, id: string, reason: string, field?: string): Promise<HideAnswer> => api<HideAnswer>('POST', '/api/admin/hide', field ? { kind, id, field, reason } : { kind, id, reason }),
  unhide: (kind: ModeratedKind, id: string, field?: string): Promise<HideAnswer> => api<HideAnswer>('POST', '/api/admin/unhide', field ? { kind, id, field } : { kind, id }),
  remove: (kind: ModeratedKind, id: string, reason: string, field?: string): Promise<RemovedAnswer> => api<{ removed: RemovedAnswer }>('POST', '/api/admin/remove', field ? { kind, id, field, reason } : { kind, id, reason }).then((j) => j.removed),
  hidden: (): Promise<HiddenMarks> => api<HiddenMarks>('GET', '/api/admin/hidden'),

  // --- what the pages read beside the admin routes
  /** The approved suggestions: their attachments are the uploads that may become a scan of a source. */
  approvedSuggestions: (): Promise<Suggestion[]> => api<{ suggestions?: Suggestion[] }>('GET', '/api/admin/suggestions?status=approved').then((j) => j.suggestions || []),
  sources: (q: string, limit: number): Promise<{ total: number; sources: HeldSource[] }> =>
    api<{ total?: number; sources?: HeldSource[] }>('GET', read('sources') + qs({ q, limit })).then((j) => ({ total: j.total || 0, sources: j.sources || [] })),
  /** One source by its number, with the files members can see in page order (hidden ones are in
      `hidden().sourceFiles`); null when the record has no source of that number. */
  source: (n: number): Promise<SourceDetail | null> => api<SourceDetail>('GET', read('sources/' + enc(n))).then(null, (e: StoreError) => { if (e.status === 404) return null; throw e; }),
  /** Where a file of a source downloads from (a five-minute link, always an attachment); '' for an account with
      no record access, which cannot open one. */
  fileHref: (n: number, fileId: string): string => (st.loaded ? '/api/sources/' + enc(n) + '/files/' + enc(fileId) : ''),

  // --- the pictures members can see (`GET /api/pictures?all=1`)
  findPictures: (q: string, limit: number): Promise<Media[]> => {
    const path = read('pictures') + qs({ all: true, q, limit });
    return (st.loaded ? picturesHeard(path) : api<{ pictures: Media[] }>('GET', path)).then((r) => r.pictures);
  },
  picturesById,
};
