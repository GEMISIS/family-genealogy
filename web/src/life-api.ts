/* The typed calls and data shapes of life.ts and records.ts: a life over time (the person's own dates, the
   research's lines, homes, pictures, journeys, work, military service with its battles, and milestones), the
   evidence for each family link, the files of a source, and what a profile's answer carries beside the
   record itself (other names, rival values, ties to other people) with the records of people a family
   enslaved, and one source by its number. Api mode only (the static site has none of this). The shapes are the
   API's: services/api/src/core/life.ts, core/facts.ts and the routes in services/api/src/routes/tree.ts. */
import { api, enc, qs } from './store.ts';
import type { JourneyPlace } from './journeys-api.ts';
import type { Media, Source, StoreError } from './types.ts';

/** A shared place row. Coordinates are null until someone records them: they are never guessed. */
export interface LifePlace {
  id: string;
  name: string;
  /** ISO alpha-2, when the place has been matched to a modern country */
  country: string | null;
  region: string | null;
  latitude: number | null;
  longitude: number | null;
}

/** `record`: the person's own dates; `research`: the timeline and homes the research wrote; `self`: told by the person. */
export type LifeOrigin = 'record' | 'research' | 'self';

/** A date as a structured record gives it: the words, the year read from them, how it is qualified, and the second year of a range. */
export interface DateOut {
  text: string;
  year: number | null;
  /** exact | about | before | after | between | calculated | baptism-for-birth */
  qualifier: string | null;
  yearTo?: number;
}
export interface LifeOrganization {
  id: string;
  name: string;
  /** military-unit | employer | church | school | government | society | ship | other */
  kind: string;
}

/** type `occupation`: the work, with its organisation and both dates. */
export interface LifeOccupation {
  id: string;
  title: string;
  sector: string;
  organization: LifeOrganization | null;
  place: LifePlace | null;
  placeText: string;
  from: DateOut;
  to: DateOut;
  note: string;
  grade: string;
  sources: number[];
}

/** One battle (or siege, march, prison…) of a service record. */
export interface LifeBattle {
  id: string;
  name: string;
  /** battle | siege | raid | march | prison | garrison | campaign | surrender | other */
  kind: string;
  date: DateOut;
  place: LifePlace | null;
  placeText: string;
  verified: boolean;
  /** present | probably-present | absent | unknown */
  presence: string;
  /** unharmed | wounded | captured | killed | missing | died-of-disease | none-recorded */
  outcome: string;
  note: string;
  grade: string;
}

/** type `service`: one service record with its conflict, side, unit and the battles in order. */
export interface LifeService {
  id: string;
  conflict: { id: string; name: string; kind: string; from: number | null; to: number | null } | null;
  side: { id: string; name: string } | null;
  organization: LifeOrganization | null;
  unit: string;
  rank: string;
  from: DateOut;
  to: DateOut;
  /** mustered-out | discharged | deserted | captured | died | changed-sides | unknown; null when the record does not plainly say */
  endedAs: string | null;
  /** how it ended, in the record's own words */
  ended: string;
  /** the place of this record among the person's own (1 first): two in one war on different sides are someone who changed sides */
  sequence: number | null;
  fate: string;
  grade: string;
  sources: number[];
  battles: LifeBattle[];
}

/** type `milestone`: what it was, how it came out and what is particular to its kind. */
export interface LifeMilestone {
  id: string;
  title: string;
  outcome: string;
  /** an object: for an election `{office, party, opponent, votes}`; a sentence is kept as `{text}` */
  detail: unknown;
  organization: LifeOrganization | null;
  end: DateOut;
  grade: string;
  /** what the record adds in its own words */
  text?: string;
}

/** type `journey`: the whole journey as one item, with the person's own role and age in it. */
export interface LifeJourney {
  id: string;
  title: string;
  kind: string;
  /** ship | wagon | rail | road | air | foot | river | unknown */
  means: string;
  vessel: string;
  from: JourneyPlace | null;
  to: JourneyPlace | null;
  /** the stops between the two ends, in order */
  via: JourneyPlace[];
  arrive: { date: string; year: number | null };
  /** traveller | head | born-on-the-way | died-on-the-way | crew */
  role: string;
  age: string;
  /** how many others travelled, and who (person ids; one the reader may not see is not in the people index) */
  companions: number;
  companionIds: string[];
  grade: string;
}

export type LifeType = 'fact' | 'event' | 'home' | 'self' | 'picture' | 'journey' | 'occupation' | 'service' | 'milestone';

export interface LifeEntry {
  /** What sort of item this is: `fact` (the person's own birth, death, burial; a birth or a death carries the
      research's words and sources for the same event in the same year), `event` (a line of the research's
      timeline), `home`, `self` (added by the person), `picture`, `journey`, `occupation`, `service`, `milestone`. */
  type: LifeType;
  /** birth | baptism | residence | work | military | migration | marriage | death | burial | other | picture | journey |
      occupation | service | and a milestone's own kind: education | election | office | religious | legal | property |
      honour | census | membership */
  kind: string;
  year: number | null;
  /** the last year of a stay, a spell of work, a service or a journey */
  endYear?: number;
  /** the date as the record wrote it ("12 Feb 1915", "c. 1910", "about 1998") */
  date: string;
  /** how the date is qualified (exact, about, before, after, between, calculated, baptism-for-birth), and the second year of a range or a double date */
  qualifier?: string;
  yearTo?: number;
  text: string;
  /** the place as the record wrote it, and the shared place row behind it */
  placeText: string;
  place: LifePlace | null;
  /** source numbers cited for this line */
  sources: number[];
  /** kind `picture`: the picture record, with `url` (read it with pictureOf) */
  media?: unknown;
  occupation?: LifeOccupation;
  service?: LifeService;
  milestone?: LifeMilestone;
  journey?: LifeJourney;
  /** only on the entry of a marriage drawn from the partner link */
  marriage?: { partnerId: string };
  origin: LifeOrigin;
  /** only on an entry no administrator has approved yet (its author and administrators receive it) */
  pending?: true;
}

export interface Life {
  person: { id: string; name: string; years: string };
  /** everything with a year, in year order */
  entries: LifeEntry[];
  /** facts, homes and pictures without a year: a group of their own, never placed at a guessed year */
  undated: LifeEntry[];
  /** every place the entries name, once */
  places: LifePlace[];
  /** every source the entries cite (journeys, work, service and milestones included), by number: enough to name and open each */
  sources: Record<string, LifeSource>;
}
export interface LifeSource {
  n: number;
  title: string;
  url?: string;
  kind?: string;
}

/** A parent link, seen from either end: the other person, and the sources cited against the link itself. */
export interface FamilyLink {
  id: string;
  name: string;
  /** birth | adoptive | foster (step relations are not parent links here) */
  kind: string;
  /** confirmed | probable | lead | alternative | unknown */
  grade: string;
  possible: boolean;
  evidence: string;
  /** empty: no source yet */
  sources: number[];
  /** where they come from: cited on the link itself, cited by both people's entries, or the child's own entry */
  basis?: 'link' | 'both' | 'child' | 'none';
}

export interface PartnerLink {
  id: string;
  name: string;
  partnershipId: string;
  /** "marriage" unless the record says otherwise */
  kind: string;
  grade: string;
  /** filled only when an administrator has entered them */
  startDate: string;
  startPlace: string;
  /** the marriage as the record words it (date and place together); '' when it says nothing */
  written: string;
  endDate: string;
  endReason: string;
  evidence: string;
  /** empty: no source yet */
  sources: number[];
  /** where they come from: cited on the partnership itself, or cited by both partners' entries */
  basis?: 'link' | 'both' | 'child' | 'none';
}

export interface PersonLinks {
  parents: FamilyLink[];
  children: FamilyLink[];
  partners: PartnerLink[];
}

/** One file kept for a source: a scan an administrator attached (`role: "scan"`, with its page) or a saved copy. */
export interface SourceFile {
  id: string;
  /** scan | saved-page | page-text | printed-pdf | archive-capture */
  role: string;
  page: number | null;
  name: string;
  /** the content type ('' when it was not recorded) */
  type: string;
  bytes: number | null;
}

export interface SourceFiles {
  source: number;
  /** in page order */
  files: SourceFile[];
}

/** `GET /api/sources/{n}`: one source, who cites it, its files, and everything else that rests on it. */
export interface SourceDetail {
  source: Source & {
    heldBy: string | null;
    reference: string | null;
    access: string | null;
    readAs: string | null;
    readOn: string | null;
    repository: { id: string; name: string; kind: string; url: string | null } | null;
  };
  citedBy: { id: string; name: string }[];
  citedCount: number;
  files: SourceFile[];
  /** the parent links it is cited for (both people are in the record for the reader) */
  links: { childId: string; parentId: string }[];
  partnerships: { id: string; a: string; b: string }[];
  /** journey ids */
  journeys: string[];
  occupations: { id: string; personId: string; title: string }[];
  service: { id: string; personId: string | null }[];
  /** how many other names, rival values, ties between people and records of the enslaved rest on it */
  names: number;
  alternates: number;
  associations: number;
  enslaved: number;
}

/** `PersonBrief` of the API: enough to name and link a person. */
export interface BriefPerson {
  id: string;
  name: string;
  years: string;
  sex?: string;
}

/** A name a person goes by, beside the one the record is filed under. */
export interface PersonName {
  id: string;
  /** birth | married | alias | spelling | nickname | title */
  kind: string;
  given: string;
  surname: string;
  full: string;
  fromYear: number | null;
  /** the sources it was found in */
  src: number[];
  /** record: the record's own "also known as"; import, site: recorded beside it */
  origin: string;
}

/** A rival value on record for one of a person's facts. The preferred value is the one the record itself holds:
    the record keeps no source per field, so the kept value comes without one; `src` are the rival's sources. */
export interface AlternateFact {
  id: string;
  /** which fact, as the research names it ("birth_date", "birth_place", …) */
  field: string;
  /** what the other source says */
  value: string;
  /** what the record holds: as written down with the rival, else filled from the record for the fields it has
      (birth_date, birth_place, death_date, death_place, burial_place, name); '' for any other field */
  preferred: string;
  /** why the record prefers its own; '' when nobody has said */
  note: string;
  grade: string;
  src: number[];
}

/** A tie to another person that is not family: `of`: the other was this person's guardian, witness…; `to`: this person was the other's. */
export interface Association {
  id: string;
  /** guardian | godparent | witness | bondsman | executor | administrator | apprentice | master | neighbour | comrade | other */
  kind: string;
  direction: 'of' | 'to';
  other: BriefPerson | null;
  /** the other party when they are not in the tree */
  otherName: string;
  date: DateOut;
  note: string;
  src: number[];
}

/** What `GET /api/people/{id}` carries beside the record: read it out of the answer with extrasOf. */
export interface PersonExtras {
  names: PersonName[];
  alternates: AlternateFact[];
  associations: Association[];
}

/** One time a document names or describes a person a family enslaved: a record in its own right. */
export interface EnslavedRecord {
  id: string;
  /** the name as the record writes it; '' when it names nobody and only describes */
  name: string;
  description: string;
  sex: string;
  age: string;
  estBirthYear: number | null;
  /** null also when an administrator has hidden the holder */
  heldBy: BriefPerson | null;
  /** which document, in words */
  record: string;
  date: DateOut;
  place: LifePlace | null;
  placeText: string;
  valuation: string;
  /** allotted | sold | bequeathed | given | hired-out | freed | listed | other, only where the record's words plainly fit */
  disposition: string | null;
  /** what the record says happened, in its own words */
  dispositionText: string;
  receivedBy: BriefPerson | null;
  receivedByName: string;
  note: string;
  /** the same individual as a person in the tree, when they are one */
  linkedPerson: BriefPerson | null;
  src: number[];
}

function isRecord(x: unknown): x is Record<string, unknown> { return typeof x === 'object' && x !== null; }
function str(x: unknown): string { return typeof x === 'string' ? x : ''; }
function numbers(x: unknown): number[] { return Array.isArray(x) ? x.filter((n): n is number => typeof n === 'number') : []; }
function dateOut(x: unknown): DateOut {
  const d: DateOut = { text: '', year: null, qualifier: null };
  if (!isRecord(x)) return d;
  d.text = str(x.text); d.year = typeof x.year === 'number' ? x.year : null; d.qualifier = typeof x.qualifier === 'string' ? x.qualifier : null;
  if (typeof x.yearTo === 'number') d.yearTo = x.yearTo;
  return d;
}
function brief(x: unknown): BriefPerson | null {
  if (!isRecord(x) || typeof x.id !== 'string') return null;
  const b: BriefPerson = { id: x.id, name: str(x.name), years: str(x.years) };
  if (typeof x.sex === 'string') b.sex = x.sex;
  return b;
}

/** The names, rival values and other ties in a person's answer. An answer without them (the static build, an
    older API) gives three empty lists; anything that is not shaped as the API shapes it is left out. */
export function extrasOf(answer: unknown): PersonExtras {
  const out: PersonExtras = { names: [], alternates: [], associations: [] };
  if (!isRecord(answer)) return out;
  if (Array.isArray(answer.names)) answer.names.forEach((n: unknown) => {
    if (isRecord(n) && typeof n.full === 'string' && n.full) out.names.push({ id: str(n.id), kind: str(n.kind), given: str(n.given), surname: str(n.surname), full: n.full, fromYear: typeof n.fromYear === 'number' ? n.fromYear : null, src: numbers(n.src), origin: str(n.origin) });
  });
  if (Array.isArray(answer.alternates)) answer.alternates.forEach((a: unknown) => {
    if (isRecord(a) && typeof a.value === 'string' && a.value) out.alternates.push({ id: str(a.id), field: str(a.field), value: a.value, preferred: str(a.preferred), note: str(a.note), grade: str(a.grade), src: numbers(a.src) });
  });
  if (Array.isArray(answer.associations)) answer.associations.forEach((a: unknown) => {
    if (!isRecord(a)) return;
    const other = brief(a.other), otherName = str(a.otherName);
    if (other || otherName) out.associations.push({ id: str(a.id), kind: str(a.kind), direction: a.direction === 'to' ? 'to' : 'of', other, otherName, date: dateOut(a.date), note: str(a.note), src: numbers(a.src) });
  });
  return out;
}

/** The picture of a `picture` entry as the lightbox takes it. An approved picture is ordinary media
    (`/api/media/file/…`); one that waits for an administrator comes with the address of its own route
    (`/api/story/pictures/{id}/file`). Either way `url` is where it is fetched. Null when there is none. */
export function pictureOf(e: LifeEntry): Media | null {
  const m = e.media;
  if (!isRecord(m)) return null;
  const id = str(m.id), url = str(m.url);
  if (!id || !/^\/api\/(media\/file|story\/pictures)\//.test(url)) return null;
  const out: Media = { id, file: url, url, caption: str(m.caption) || e.text };
  const year = typeof m.year === 'number' || typeof m.year === 'string' ? m.year : e.date || (e.year != null ? e.year : '');
  if (year !== '') out.year = year;
  if (str(m.credit)) out.credit = str(m.credit);
  if (str(m.page_url)) out.page_url = str(m.page_url);
  return out;
}

/* one source by its number, kept for five minutes (a profile may name the same source in several places) */
const sourceKept = new Map<number, { at: number; got: Promise<SourceDetail | null> }>();

export const lifeApi = {
  /** → the dated entries in year order, the undated ones apart, the places they name and the sources they cite */
  life: (id: string): Promise<Life> =>
    api<Partial<Life>>('GET', '/api/people/' + enc(id) + '/life').then((j) => ({ person: j.person || { id, name: '', years: '' }, entries: j.entries || [], undated: j.undated || [], places: j.places || [], sources: j.sources || {} })),
  /** → the person's parent links (both ways) and partnerships, each with the sources cited against it */
  links: (id: string): Promise<PersonLinks> =>
    api<Partial<PersonLinks>>('GET', '/api/people/' + enc(id) + '/links').then((j) => ({ parents: j.parents || [], children: j.children || [], partners: j.partners || [] })),
  /** → one source with its files and what rests on it; null when the record has no source of that number */
  source: (n: number): Promise<SourceDetail | null> => {
    const had = sourceKept.get(n);
    if (had && Date.now() - had.at < 300000) return had.got;
    const got = api<SourceDetail>('GET', '/api/sources/' + enc(n)).then((d): SourceDetail | null => d, (e: StoreError) => { if (e.status === 404) return null; sourceKept.delete(n); throw e; });
    sourceKept.set(n, { at: Date.now(), got });
    return got;
  },
  /** → the files kept for one source, in page order (names and sizes only) */
  files: (n: number): Promise<SourceFiles> =>
    api<Partial<SourceFiles>>('GET', '/api/sources/' + enc(n) + '/files').then((j) => ({ source: n, files: j.files || [] })),
  /** where one file of a source opens: the API answers with a five-minute download */
  fileHref: (n: number, fileId: string): string => '/api/sources/' + enc(n) + '/files/' + enc(fileId),
  /** → the records of people a family enslaved that are tied to this person in any way (who held, who received,
      or the individual themselves), by the year of the record */
  enslaved: (personId: string): Promise<EnslavedRecord[]> => {
    const page = (offset: number, got: EnslavedRecord[]): Promise<EnslavedRecord[]> =>
      api<{ total?: number; records?: EnslavedRecord[] }>('GET', '/api/enslaved' + qs({ person: personId, limit: 200, offset })).then((j) => {
        const all = got.concat(j.records || []);
        return (j.records || []).length === 200 && all.length < (j.total || 0) && all.length < 2000 ? page(offset + 200, all) : all;
      });
    return page(0, []);
  },
};
