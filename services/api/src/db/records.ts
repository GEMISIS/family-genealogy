/**
 * The two shapes of the record, and the way from one to the other. Pure functions, no I/O.
 *
 *  - The API (and the research build it grew out of) speaks in person records: one JSON object
 *    with `parents`, `spouses`, `src`, `timeline` … inside it (core/types.ts `Person`).
 *  - The database holds rows: a person, and separate rows for each parent link, partnership,
 *    event and citation (db/schema/001_tree.sql).
 *
 * `personRows` takes a record apart; `assemblePeople` puts records back together. Going there and
 * back gives the same record, field for field, which is what lets the import, an approved
 * suggestion, an admin's edit and an undo all be "write this record" (db/sync.ts).
 *
 * Text is kept exactly: an absent field is NULL and an empty one is '', so `died: {d: "1990", p: ""}`
 * comes back with its empty place.
 */
import { createHash } from 'node:crypto';
import { parseName } from '../core/name-parts';
import { fold, squash } from '../core/tree';
import type { CopyKind, Media, Person, Source, SourceCopies, Story, TimelineEntry } from '../core/types';
import { placeWritten } from '../core/washington';
import { servedNarrative } from './narrative';
import type { Row } from './types';

// ---------------------------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------------------------

export const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/** JSON with object keys in order, so the same record always hashes the same. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(',')}}`;
}

export const hashOf = (v: unknown): string => sha256(canonical(v)).slice(0, 40);

const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);

/**
 * The first year in a date as written ("c. 1435", "3 May 1950"), 100 to 2029; null when there is none.
 * A year whose last digit is unknown ("162?": some year of the 1620s) is not the year 162: it is left
 * out, and the next year written is read instead ("162? (baptised 1624)" is 1624), as the pages and
 * the build do. "912?" stays 912 with a doubt: there is no decade 9120 for it to be.
 */
export function yearIn(s: unknown): number | null {
  if (typeof s !== 'string') return null;
  const m = /(?<!\d)(\d{3,4})(?!\d)/.exec(s.replace(/(?<!\d)(?:1\d\d|20[0-2])\?/g, ' '));
  if (!m) return null;
  const y = Number(m[1]);
  return y >= 100 && y <= 2029 ? y : null;
}

export const DATE_QUALIFIERS = ['exact', 'about', 'before', 'after', 'between', 'calculated', 'baptism-for-birth'] as const;
export type DateQualifier = (typeof DATE_QUALIFIERS)[number];

/**
 * What a date as written says beyond its text: the year (the first one, as `yearIn` reads it), how
 * the date is qualified, and a second year where there is one: the end of a range ("1849–50",
 * "between 1849 and 1855") or the new-style year of a double date ("1736/7" is 1736 and 1737).
 * The text itself is always kept beside these; nothing here replaces it.
 */
export function parseDate(written: unknown): { year: number | null; yearTo: number | null; qualifier: DateQualifier | null } {
  const year = yearIn(written);
  if (typeof written !== 'string' || year === null) return { year: null, yearTo: null, qualifier: null };
  const t = written.toLowerCase();
  const first = /(?<!\d)(\d{3,4})(?!\d)/.exec(t) as RegExpExecArray;
  const rest = t.slice(first.index + first[1].length);
  const expand = (digits: string): number => (digits.length < first[1].length ? Number(first[1].slice(0, first[1].length - digits.length) + digits) : Number(digits));
  let yearTo: number | null = null;
  let range = false;
  const dual = /^\/(\d{1,2})(?!\d)/.exec(rest);
  const span = /^(?:s)?\s*(?:[–—-]|to|and)\s*(?:\d{1,2}\s+)?(?:[a-z]{3,9}\.?\s+)?(\d{2,4})(?!\d)/.exec(rest);
  if (dual) {
    const later = expand(dual[1]);
    yearTo = later > year ? later : year + 1;
  } else if (span) {
    const end = expand(span[1]);
    if (end > year && end - year < 200) {
      yearTo = end;
      range = true;
    }
  }
  let qualifier: DateQualifier = 'exact';
  if (/\b(bp|bapt|baptis|baptiz|christen|chr)\w*\.?/.test(t)) qualifier = 'baptism-for-birth';
  else if (/\b(calc|calculated|computed)\b/.test(t)) qualifier = 'calculated';
  else if (range || /\b(bet|betw|between)\b/.test(t)) qualifier = 'between';
  else if (/\b(bef|before|by|bur|buried)\b/.test(t)) qualifier = 'before';
  else if (/\b(aft|after|since)\b/.test(t)) qualifier = 'after';
  else if (/\b(c|ca|circa|abt|about|say|probably|prob|est|estimated|around)\b|~|\d{3}0s\b|\?/.test(t)) qualifier = 'about';
  return { year, yearTo, qualifier };
}

const GRADES = new Set(['confirmed', 'probable', 'lead', 'rejected', 'unknown']);
export const gradeOf = (status: unknown): string => (typeof status === 'string' && GRADES.has(status) ? status : 'unknown');

/**
 * The grade a child's parent links start with: the child's own grade. A person graded 'rejected' is
 * a rejected claim about who they are, not about their parents, so their links start as 'unknown'
 * (a link graded 'rejected' is one an administrator has taken out of the tree).
 */
export const linkGradeOf = (status: unknown): string => {
  const g = gradeOf(status);
  return g === 'rejected' ? 'unknown' : g;
};

/**
 * Given names (a suffix kept with them) and surname of a name in the list of names
 * (fh.person_name), read by core/name-parts.ts. The birth surname is never guessed.
 */
export function splitName(name: string): { given: string | null; surname: string | null } {
  const p = parseName(name);
  return { given: [p.given, p.suffix].filter(Boolean).join(' ') || null, surname: p.surname };
}

// ---------------------------------------------------------------------------------------------
// places
// ---------------------------------------------------------------------------------------------

/**
 * The place a text names, without bracketed notes and trailing remarks, tidied (`tidyPlaceName`).
 * '' when nothing is left. `cc` and `rg`: the modern country and region given with it, if any. One rule, kept in two
 * places that must agree: here and tools/build.ts `placeName`.
 */
export function placeName(textAsWritten: unknown, cc?: string | null, rg?: string | null): string {
  if (typeof textAsWritten !== 'string') return '';
  const name = tidyPlaceName(
    textAsWritten
      .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
      .split(/\s[—–]\s/)[0]
      .replace(/\s+/g, ' ')
      .replace(/^[\s,;.?]+|[\s,;.?]+$/g, '')
      .trim(),
  );
  return placeWritten(name, cc, rg);
}

/** Initials at the end of a name without their last full stop ("Washington, D.C"). */
const INITIALS_AT_END = /(?:^|[\s,])(?:\p{L}\.)+\p{L}$/u;
/**
 * A place name as it is kept: no space before a comma (a note taken out of "Town (1900), State" leaves
 * "Town , State") and initials at the end with their full stop ("Washington, D.C."), which the ends'
 * stray punctuation took with it, and the state of Washington as the site writes it
 * (core/washington.ts `placeWritten`). Applied to what `placeName` reads, and by the import to the names of
 * the rows a database already holds (`placeNameRepairs`), so that both read alike. Idempotent.
 */
export function tidyPlaceName(name: string): string {
  const t = placeWritten(name.replace(/\s+([,;])/g, '$1'));
  return INITIALS_AT_END.test(t) ? `${t}.` : t;
}

/** One spelling per place: lower case, no accents, no punctuation; "Spokane, Washington State" is "spokane washington". */
export const normalisePlace = (name: string): string => squash(fold(placeWritten(name)));

export function placeIdOf(name: string): string | null {
  const n = normalisePlace(name);
  return n ? `pl-${sha256(n).slice(0, 20)}` : null;
}

export interface PlaceRow extends Row {
  id: string;
  name: string;
  normalised_name: string;
  kind: string | null;
  country: string | null;
  region: string | null;
  latitude: number | null;
  longitude: number | null;
  names_then: unknown;
  parent_place_id: string | null;
}

/** Works out the modern country and region of a place text; the import passes the research tools' resolver. */
export type PlaceResolver = (placeText: string, year: number | null) => { cc?: string; rg?: string } | null;

/** The homes a "lived" summary lists: "A → B; C" is three places, in that order. */
export function livedPlaces(lived: unknown): string[] {
  if (typeof lived !== 'string') return [];
  return lived
    .split(/\s*(?:→|;)\s*/)
    .map((s) => s.trim())
    .filter((s) => placeName(s) !== '');
}

// ---------------------------------------------------------------------------------------------
// person record → rows
// ---------------------------------------------------------------------------------------------

export interface PersonRow extends Row {
  id: string;
  display_name: string;
  given_names: string | null;
  surname: string | null;
  birth_surname: string | null;
  /** Only where set on the site (db/name-parts.ts). */
  middle_names: string | null;
  birth_middle_names: string | null;
  also_known_as: string[] | null;
  sex: string;
  birth_date: string | null;
  birth_year: number | null;
  birth_place: string | null;
  birth_place_id: string | null;
  birth_country: string | null;
  birth_region: string | null;
  birth_place_then: string | null;
  birth_place_quality: string | null;
  death_date: string | null;
  death_year: number | null;
  death_place: string | null;
  death_place_id: string | null;
  burial_place: string | null;
  memorial_url: string | null;
  burial_place_id: string | null;
  burial_plot: string | null;
  name_prefix: string | null;
  name_suffix: string | null;
  nickname: string | null;
  birth_qualifier: string | null;
  birth_year_to: number | null;
  death_qualifier: string | null;
  death_year_to: number | null;
  lived: string | null;
  is_living: boolean;
  is_minor: boolean;
  grade: string;
  evidence: string | null;
  summary: string | null;
  biography: string[] | null;
  narrative: string | null;
  research_note: string | null;
  change_note: string | null;
  branch_id: string | null;
  side: string | null;
  years_text: string | null;
  relation_label: string | null;
  relation_via_id: string | null;
  generation: number | null;
  possible_generation: number | null;
  step_generation: number | null;
  is_new: boolean;
}

/** Columns of fh.person that a person record decides (everything but the bookkeeping columns). */
export const PERSON_COLUMNS = [
  'id', 'display_name', 'given_names', 'middle_names', 'surname', 'birth_surname', 'birth_middle_names', 'also_known_as', 'sex',
  'birth_date', 'birth_year', 'birth_place', 'birth_place_id', 'birth_country', 'birth_region', 'birth_place_then', 'birth_place_quality',
  'death_date', 'death_year', 'death_place', 'death_place_id', 'burial_place', 'memorial_url', 'burial_place_id', 'burial_plot',
  'name_prefix', 'name_suffix', 'nickname', 'birth_qualifier', 'birth_year_to', 'death_qualifier', 'death_year_to',
  'lived', 'is_living', 'is_minor', 'grade', 'evidence', 'summary', 'biography', 'narrative', 'research_note', 'change_note', 'branch_id',
  'side', 'years_text', 'relation_label', 'relation_via_id', 'generation', 'possible_generation', 'step_generation', 'is_new',
] as const;

/** The columns the function does not keep in memory: read when one person's page is asked for. */
export const PERSON_HEAVY_COLUMNS = ['evidence', 'summary', 'biography', 'narrative', 'change_note'] as const;

export interface LinkRow extends Row {
  child_id: string;
  parent_id: string;
  kind: string;
  grade: string;
  evidence: string | null;
  is_possible: boolean;
  step_timing: string | null;
  via_parent_id: string | null;
  position: number;
  step_position: number | null;
  /** 'site': made or changed on the site (the import leaves it alone); null: the research's. Read where a write compares. */
  origin?: string | null;
}

export const LINK_COLUMNS = ['child_id', 'parent_id', 'kind', 'grade', 'evidence', 'is_possible', 'step_timing', 'via_parent_id', 'position', 'step_position'] as const;

export interface PartnershipRow extends Row {
  id: string;
  person_a_id: string;
  person_b_id: string;
  kind: string;
  start_date: string | null;
  start_year: number | null;
  start_place: string | null;
  end_date: string | null;
  end_reason: string | null;
  grade: string;
  evidence: string | null;
  text_a: string | null;
  text_b: string | null;
  position_a: number;
  position_b: number;
  /** 'site': made or changed on the site (the import leaves it alone); null: the research's. */
  origin?: string | null;
}

export const PARTNERSHIP_COLUMNS = ['id', 'person_a_id', 'person_b_id', 'kind', 'start_date', 'start_year', 'start_place', 'end_date', 'end_reason', 'grade', 'evidence', 'text_a', 'text_b', 'position_a', 'position_b', 'start_qualifier', 'start_year_to', 'end_year', 'end_qualifier', 'end_place'] as const;

export interface EventRow extends Row {
  id: string;
  person_id: string;
  kind: string;
  date_text: string | null;
  year: number | null;
  end_year: number | null;
  place_id: string | null;
  place_text: string | null;
  text: string | null;
  origin: string;
  position: number;
}

export const EVENT_COLUMNS = ['id', 'person_id', 'kind', 'date_text', 'year', 'end_year', 'place_id', 'place_text', 'text', 'origin', 'position', 'date_qualifier', 'year_to'] as const;

export interface CitationRow extends Row {
  id: string;
  source_id: string;
  person_id: string | null;
  event_id: string | null;
  partnership_id: string | null;
  child_id: string | null;
  parent_id: string | null;
  note: string | null;
  position: number;
}

export const CITATION_COLUMNS = ['id', 'source_id', 'person_id', 'event_id', 'partnership_id', 'child_id', 'parent_id', 'note', 'position'] as const;

export const sourceIdOf = (n: number): string => `s${n}`;
export const partnershipIdOf = (a: string, b: string): string => (a < b ? `${a}~${b}` : `${b}~${a}`);

const STEP_TIMING: Record<string, string> = { step: 'after-birth', earlier: 'before-birth', other: 'unknown' };
const STEP_KIND: Record<string, string> = { 'after-birth': 'step', 'before-birth': 'earlier', unknown: 'other' };

/** What a timeline line is, read from how it begins. Anything else is 'other'. */
export function eventKind(line: string): string {
  const t = line.trimStart().toLowerCase();
  if (/^born\b/.test(t)) return 'birth';
  if (/^(bapti[sz]ed|christened)\b/.test(t)) return 'baptism';
  if (/^married\b/.test(t)) return 'marriage';
  if (/^died\b/.test(t)) return 'death';
  if (/^buried\b/.test(t)) return 'burial';
  return 'other';
}

/** What one side of a couple's record says about the marriage. */
export interface SpouseSide {
  personId: string;
  otherId: string;
  text: string | null;
  position: number;
}

export interface PersonParts {
  person: PersonRow;
  /** Rows whose child is this person. */
  links: LinkRow[];
  /** This person's side of each partnership. */
  spouses: SpouseSide[];
  events: EventRow[];
  /** Citations of the person and of the person's events. */
  citations: CitationRow[];
  /** Place texts this record names, with what is known of each (name → country/region). */
  places: Map<string, { country: string | null; region: string | null }>;
  /** The record's other names ("also known as"), one row each. */
  names: PersonNameRow[];
}

/** A row of fh.person_name. `origin` 'record': from the person's own record; anything else was added beside it. */
export interface PersonNameRow extends Row {
  id: string;
  person_id: string;
  kind: string;
  given: string | null;
  surname: string | null;
  full_text: string;
  from_year: number | null;
  source_id: string | null;
  position: number;
  origin: string;
}

export const PERSON_NAME_COLUMNS = ['id', 'person_id', 'kind', 'given', 'surname', 'full_text', 'from_year', 'source_id', 'position', 'origin'] as const;

/** The name rows a record's "also known as" stands for. */
export function nameRows(personId: string, aka: unknown): PersonNameRow[] {
  const out: PersonNameRow[] = [];
  for (const a of Array.isArray(aka) ? aka : []) {
    if (typeof a !== 'string' || out.some((n) => n.full_text === a)) continue;
    const parts = splitName(a);
    out.push({ id: `${personId}:n${out.length}`, person_id: personId, kind: 'alias', given: parts.given, surname: parts.surname, full_text: a, from_year: null, source_id: null, position: out.length, origin: 'record' });
  }
  return out;
}

/** Takes a person record apart. `resolve` (optional) places the death, burial and home texts. */
export function personRows(p: Person, resolve?: PlaceResolver): PersonParts {
  const places = new Map<string, { country: string | null; region: string | null }>();
  const place = (written: unknown, known?: { cc?: string; rg?: string } | null, year?: number | null): string | null => {
    const name = placeName(written, known?.cc, known?.rg);
    const id = placeIdOf(name);
    if (!id) return null;
    const found = known ?? (resolve ? resolve(name, year ?? null) : null);
    const have = places.get(name);
    if (!have || (!have.country && found?.cc)) places.set(name, { country: found?.cc || null, region: found?.rg || null });
    return id;
  };

  const born = p.born && typeof p.born === 'object' ? p.born : undefined;
  const died = p.died && typeof p.died === 'object' ? p.died : undefined;
  const buried = p.buried && typeof p.buried === 'object' ? p.buried : undefined;
  const birthYear = yearIn(born?.d);
  const deathYear = yearIn(died?.d);
  const birth = parseDate(born?.d);
  const death = parseDate(died?.d);
  const name = parseName(p.name);

  const person: PersonRow = {
    id: p.id,
    display_name: p.name,
    given_names: name.given,
    nickname: name.nickname,
    surname: name.surname,
    birth_surname: null,
    middle_names: null,
    birth_middle_names: null,
    // other names are rows of fh.person_name now
    also_known_as: null,
    sex: p.sex === 'M' || p.sex === 'F' ? p.sex : 'U',
    birth_date: text(born?.d),
    birth_year: birthYear,
    birth_place: text(born?.p),
    birth_place_id: place(born?.p, born?.cc ? { cc: born.cc, rg: born.rg } : undefined, birthYear),
    birth_country: text(born?.cc),
    birth_region: text(born?.rg),
    birth_place_then: text(born?.then),
    birth_place_quality: text(born?.q),
    death_date: text(died?.d),
    death_year: deathYear,
    death_place: text(died?.p),
    death_place_id: place(died?.p, undefined, deathYear),
    burial_place: text(buried?.p),
    memorial_url: text(buried?.u),
    burial_place_id: place(buried?.p, undefined, deathYear),
    burial_plot: text(buried?.plot),
    name_prefix: text(p.prefix),
    name_suffix: text(p.suffix) ?? name.suffix,
    birth_qualifier: birth.qualifier,
    birth_year_to: birth.yearTo,
    death_qualifier: death.qualifier,
    death_year_to: death.yearTo,
    lived: text(p.lived),
    is_living: p.living === 1,
    is_minor: p.minor === 1,
    grade: gradeOf(p.status),
    evidence: text(p.evidence),
    summary: text(p.summary),
    biography: Array.isArray(p.bio) ? p.bio.filter((b): b is string => typeof b === 'string') : null,
    narrative: text(p.narrative),
    research_note: text(p.wall),
    change_note: text(p.changes),
    branch_id: text(p.group),
    side: text(p.side),
    years_text: text(p.years),
    relation_label: text(p.rel),
    relation_via_id: text(p.relVia),
    generation: int(p.gen),
    possible_generation: int(p.possible),
    step_generation: int(p.stepGen),
    is_new: p.isNew === 1,
  };

  // --- parent links: proven parents, possible parents, adoptive parents, step relations --------
  const links = new Map<string, LinkRow>();
  const link = (parentId: unknown, make: () => LinkRow): LinkRow | null => {
    if (typeof parentId !== 'string' || !parentId || parentId === p.id) return null;
    let row = links.get(parentId);
    if (!row) links.set(parentId, (row = make()));
    return row;
  };
  const blank = (parentId: string, kind: string, grade: string, isPossible: boolean, position: number): LinkRow => ({
    child_id: p.id, parent_id: parentId, kind, grade, evidence: null, is_possible: isPossible, step_timing: null, via_parent_id: null, position, step_position: null,
  });
  const linkGrade = linkGradeOf(p.status);
  (Array.isArray(p.parents) ? p.parents : []).forEach((id, i) => link(id, () => blank(id, 'birth', linkGrade, false, i)));
  (Array.isArray(p.leadParents) ? p.leadParents : []).forEach((id, i) => link(id, () => blank(id, 'birth', 'lead', true, i)));
  (Array.isArray(p.adoptive) ? p.adoptive : []).forEach((id, i) => link(id, () => blank(id, 'adoptive', linkGrade, false, i)));
  (Array.isArray(p.steps) ? p.steps : []).forEach((s, i) => {
    if (!s || typeof s.id !== 'string') return;
    // someone who is a possible parent and also married a parent is one row carrying both facts
    const row = link(s.id, () => blank(s.id, 'step', 'confirmed', false, i));
    if (!row) return;
    // no kind given: the row is still a step relation (step_position says so), its timing simply not stated
    row.step_timing = s.kind === undefined || s.kind === null ? null : (STEP_TIMING[String(s.kind)] ?? 'unknown');
    row.via_parent_id = typeof s.via === 'string' ? s.via : null;
    row.step_position = i;
  });

  // --- spouses ------------------------------------------------------------------------------------
  const spouses: SpouseSide[] = [];
  (Array.isArray(p.spouses) ? p.spouses : []).forEach((s) => {
    if (!s || typeof s.id !== 'string' || s.id === p.id || spouses.some((x) => x.otherId === s.id)) return;
    spouses.push({ personId: p.id, otherId: s.id, text: typeof s.m === 'string' ? s.m : null, position: spouses.length });
  });

  // --- timeline → events, homes → residence events ---------------------------------------------------
  const events: EventRow[] = [];
  const citations: CitationRow[] = [];
  (Array.isArray(p.src) ? p.src : []).forEach((n, i) => {
    if (typeof n !== 'number') return;
    citations.push({ id: `p:${p.id}:${i}`, source_id: sourceIdOf(n), person_id: p.id, event_id: null, partnership_id: null, child_id: null, parent_id: null, note: null, position: i });
  });
  (Array.isArray(p.timeline) ? p.timeline : []).forEach((t: TimelineEntry, i) => {
    if (!t || typeof t !== 'object') return;
    const id = `${p.id}:t${i}`;
    const line = typeof t.t === 'string' ? t.t : '';
    const when = parseDate(t.d);
    events.push({ id, person_id: p.id, kind: eventKind(line), date_text: text(t.d), year: yearIn(t.d), end_year: null, place_id: null, place_text: null, text: line, origin: 'timeline', position: i, date_qualifier: when.qualifier, year_to: when.yearTo });
    (Array.isArray(t.s) ? t.s : []).forEach((n, k) => {
      if (typeof n !== 'number') return;
      citations.push({ id: `e:${id}:${k}`, source_id: sourceIdOf(n), person_id: null, event_id: id, partnership_id: null, child_id: null, parent_id: null, note: null, position: k });
    });
  });
  livedPlaces(p.lived).forEach((written, i) => {
    // a year the research wrote beside a home ("Millbrook (1900 census)") dates it; a home without one stays undated
    const noted = /\(([^)]*)\)/.exec(written);
    events.push({ id: `${p.id}:r${i}`, person_id: p.id, kind: 'residence', date_text: null, year: noted ? yearIn(noted[1]) : null, end_year: null, place_id: place(written, undefined, birthYear), place_text: written, text: null, origin: 'lived', position: i });
  });

  return { person, links: [...links.values()], spouses, events, citations, places, names: nameRows(p.id, p.aka) };
}

/** The partnership row of one couple, from what each side's record says (either may be absent). */
export function partnershipRow(a: SpouseSide | undefined, b: SpouseSide | undefined): PartnershipRow {
  const one = (a ?? b) as SpouseSide;
  const [idA, idB] = one.personId < one.otherId ? [one.personId, one.otherId] : [one.otherId, one.personId];
  const sideA = a?.personId === idA ? a : b?.personId === idA ? b : undefined;
  const sideB = a?.personId === idB ? a : b?.personId === idB ? b : undefined;
  const written = sideA?.text ?? sideB?.text ?? null;
  // "13 May 1955, Some County" → the date is what comes before the first comma, when it holds a year
  const lead = written ? written.split(/[,(;]/)[0].trim() : '';
  const year = yearIn(lead);
  const when = parseDate(year !== null ? lead : null);
  return {
    start_qualifier: when.qualifier,
    start_year_to: when.yearTo,
    end_year: null,
    end_qualifier: null,
    id: partnershipIdOf(idA, idB),
    person_a_id: idA,
    person_b_id: idB,
    kind: 'marriage',
    start_date: year !== null ? lead : null,
    start_year: year,
    start_place: null,
    end_date: null,
    end_reason: null,
    end_place: null,
    grade: 'confirmed',
    evidence: null,
    text_a: sideA?.text ?? null,
    text_b: sideB?.text ?? null,
    position_a: sideA?.position ?? 0,
    position_b: sideB?.position ?? 0,
  };
}

// ---------------------------------------------------------------------------------------------
// rows → person records
// ---------------------------------------------------------------------------------------------

export interface PeopleRows {
  people: PersonRow[];
  links: LinkRow[];
  partnerships: PartnershipRow[];
  /** Person citations as (person, source number), in position order. */
  personCitations: { person_id: string; number: number }[];
  /** Present when the full record was asked for. */
  events?: EventRow[];
  eventCitations?: { event_id: string; number: number }[];
  /** Pictures of each person in the person's own order, and the portrait crop when there is one. */
  mediaOf?: Map<string, string[]>;
  photoOf?: Map<string, string>;
  /** Fields an administrator has hidden: person id → field names (API names). */
  hiddenFields?: Map<string, Set<string>>;
  /** People an approved suggestion has changed or created (they carry `overlay: true`, as they always have). */
  changedBySuggestion?: ReadonlySet<string>;
  /** Rows of fh.person_name for these people. */
  names?: PersonNameRow[];
}

function group<T, K>(rows: readonly T[], key: (r: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
}

/** A link that counts in the tree: a rejected claim stays in the table and out of the record. */
const live = (l: LinkRow) => l.grade !== 'rejected';

/**
 * Person records from rows, in the order of `rows.people`. Links to people who are not among the
 * rows (hidden, or simply not loaded) are left out, so a hidden person leaves no trace in anyone
 * else's record. With `heavy`, the long texts and the timeline are filled in as well.
 */
export function assemblePeople(rows: PeopleRows, opts: { heavy: boolean; known?: (id: string) => boolean; allNames?: boolean }): Person[] {
  const namesOf = group(rows.names ?? [], (n) => n.person_id);
  const here = new Set(rows.people.map((p) => p.id));
  const known = opts.known ?? ((id: string) => here.has(id));
  const linksOf = group(rows.links, (l) => l.child_id);
  const partnersOf = new Map<string, { other: string; text: string | null; position: number }[]>();
  // a partnership graded 'rejected' is a claim that was looked at and turned down: not a spouse
  for (const s of rows.partnerships.filter((x) => x.grade !== 'rejected')) {
    const add = (id: string, other: string, t: string | null, position: number) => {
      const list = partnersOf.get(id);
      const entry = { other, text: t, position };
      if (list) list.push(entry);
      else partnersOf.set(id, [entry]);
    };
    add(s.person_a_id, s.person_b_id, s.text_a, s.position_a);
    add(s.person_b_id, s.person_a_id, s.text_b, s.position_b);
  }
  const srcOf = group(rows.personCitations, (c) => c.person_id);
  const eventsOf = rows.events ? group(rows.events, (e) => e.person_id) : null;
  const eventSrc = rows.eventCitations ? group(rows.eventCitations, (c) => c.event_id) : null;
  const byPosition = <T extends { position: number }>(a: T, b: T) => a.position - b.position;

  return rows.people.map((r) => {
    const hidden = rows.hiddenFields?.get(r.id);
    const shown = (field: string) => !hidden || !hidden.has(field);
    const p: Person = { id: r.id, name: r.display_name, parents: [], spouses: [], src: [] };
    const set = <K extends keyof Person>(field: K, value: Person[K] | null | undefined) => {
      if (value !== null && value !== undefined && shown(field)) p[field] = value;
    };
    p.sex = r.sex as Person['sex'];
    set('side', r.side ?? undefined);
    set('group', r.branch_id ?? undefined);
    p.status = r.grade;
    set('years', r.years_text ?? undefined);
    set('rel', r.relation_label ?? undefined);
    p.gen = shown('gen') ? r.generation : null;

    const mine = (linksOf.get(r.id) ?? []).filter((l) => live(l) && known(l.parent_id));
    const pick = (test: (l: LinkRow) => boolean) => mine.filter(test).sort(byPosition).map((l) => l.parent_id);
    p.parents = shown('parents') ? pick((l) => l.kind === 'birth' && !l.is_possible) : [];
    const leads = pick((l) => l.kind === 'birth' && l.is_possible);
    if (leads.length && shown('leadParents')) p.leadParents = leads;
    set('possible', r.possible_generation ?? undefined);
    p.spouses = shown('spouses')
      ? (partnersOf.get(r.id) ?? [])
          .filter((s) => known(s.other))
          .sort(byPosition)
          .map((s) => (s.text !== null ? { id: s.other, m: s.text } : { id: s.other }))
      : [];
    p.src = shown('src') ? (srcOf.get(r.id) ?? []).map((c) => c.number) : [];
    // other names: the record's own, in its order; with `allNames`, those added beside it follow (for search)
    const names = (namesOf.get(r.id) ?? []).filter((n) => n.kind !== 'birth' && n.kind !== 'title' && (opts.allNames || n.origin === 'record')).sort((a, b) => (a.origin === 'record' ? 0 : 1) - (b.origin === 'record' ? 0 : 1) || a.position - b.position);
    set('aka', names.length ? [...new Set(names.map((n) => n.full_text))] : Array.isArray(r.also_known_as) && !rows.names ? r.also_known_as : undefined);
    set('prefix', r.name_prefix ?? undefined);
    // only a suffix the record itself states: one the name already says is a part of the name (db/name-parts.ts)
    if (r.name_suffix !== null && r.name_suffix !== parseName(r.display_name, r.birth_surname).suffix) set('suffix', r.name_suffix);
    if (r.is_living) p.living = 1;
    if (r.is_minor) p.minor = 1;
    if (r.is_new) p.isNew = 1;

    if (shown('born')) {
      const born: NonNullable<Person['born']> = {};
      if (r.birth_date !== null) born.d = r.birth_date;
      if (r.birth_place !== null) born.p = r.birth_place;
      if (r.birth_country !== null) born.cc = r.birth_country;
      if (r.birth_region !== null) born.rg = r.birth_region;
      if (r.birth_place_then !== null) born.then = r.birth_place_then;
      if (r.birth_place_quality !== null) born.q = r.birth_place_quality;
      if (Object.keys(born).length) p.born = born;
    }
    if (shown('died')) {
      const died: NonNullable<Person['died']> = {};
      if (r.death_date !== null) died.d = r.death_date;
      if (r.death_place !== null) died.p = r.death_place;
      if (Object.keys(died).length) p.died = died;
    }
    if (shown('buried')) {
      const buried: NonNullable<Person['buried']> = {};
      if (r.burial_place !== null) buried.p = r.burial_place;
      if (r.memorial_url !== null) buried.u = r.memorial_url;
      if (r.burial_plot !== null && r.burial_plot !== undefined) buried.plot = r.burial_plot;
      if (Object.keys(buried).length) p.buried = buried;
    }
    set('lived', r.lived ?? undefined);
    set('wall', r.research_note ?? undefined);
    set('relVia', r.relation_via_id ?? undefined);

    const steps = mine
      .filter((l) => l.step_position !== null)
      .sort((a, b) => (a.step_position ?? 0) - (b.step_position ?? 0))
      .map((l) => {
        // a step-parent added on the site names no marriage of its own: the one to a parent of the child, when there is one
        const via = l.via_parent_id ?? (l.origin === 'site' ? (partnersOf.get(l.parent_id) ?? []).find((s) => mine.some((m) => m.parent_id === s.other && (m.kind === 'birth' || m.kind === 'adoptive') && !m.is_possible))?.other : undefined);
        return { id: l.parent_id, ...(via ? { via } : {}), ...(l.step_timing !== null ? { kind: STEP_KIND[l.step_timing] ?? 'other' } : {}) };
      });
    if (steps.length && shown('steps')) p.steps = steps;
    set('stepGen', r.step_generation ?? undefined);
    const adoptive = pick((l) => l.kind === 'adoptive');
    if (adoptive.length && shown('adoptive')) p.adoptive = adoptive;

    const media = rows.mediaOf?.get(r.id);
    if (media?.length && shown('media')) p.media = media;
    const photo = rows.photoOf?.get(r.id);
    if (photo && shown('photo')) p.photo = photo;
    if (rows.changedBySuggestion?.has(r.id)) p.overlay = true;

    if (opts.heavy) {
      set('evidence', r.evidence ?? undefined);
      set('summary', r.summary ?? undefined);
      set('bio', Array.isArray(r.biography) ? r.biography : undefined);
      const story = servedNarrative(r.narrative, r.summary, r.biography, hidden);
      if (story !== undefined) p.narrative = story;
      set('changes', r.change_note ?? undefined);
      const timeline = (eventsOf?.get(r.id) ?? [])
        .filter((e) => e.origin === 'timeline')
        .sort(byPosition)
        .map((e) => ({ d: e.date_text ?? '', t: e.text ?? '', s: (eventSrc?.get(e.id) ?? []).map((c) => c.number) }));
      if (timeline.length && shown('timeline')) p.timeline = timeline;
    }
    return p;
  });
}

// ---------------------------------------------------------------------------------------------
// sources, their files, pictures, chapters
// ---------------------------------------------------------------------------------------------

export interface SourceRow extends Row {
  id: string;
  number: number;
  title: string;
  kind: string | null;
  url: string | null;
  says: string | null;
  quote: string | null;
  checked: string | null;
  held_by: string | null;
  reference: string | null;
  branch_id: string | null;
  origin: string | null;
  dead_link: boolean;
  wayback_url: string | null;
  copy_kept: boolean;
}

export const SOURCE_COLUMNS = ['id', 'number', 'title', 'kind', 'url', 'says', 'quote', 'checked', 'held_by', 'reference', 'branch_id', 'origin', 'dead_link', 'wayback_url', 'copy_kept'] as const;

export function sourceRow(s: Source, isBranch: (id: string) => boolean): SourceRow {
  return {
    id: sourceIdOf(s.n),
    number: s.n,
    title: typeof s.title === 'string' ? s.title : '',
    kind: text(s.kind),
    url: text(s.url),
    says: text(s.says),
    quote: text(s.quote),
    checked: text(s.checked),
    held_by: null,
    reference: null,
    branch_id: typeof s.from === 'string' && isBranch(s.from) ? s.from : null,
    origin: text(s.from),
    dead_link: Boolean(s.dead),
    wayback_url: text(s.wb),
    copy_kept: Boolean(s.kept),
  };
}

export function sourceOf(r: SourceRow, fromSuggestion = false): Source {
  const s: Source = { n: r.number, title: r.title };
  if (fromSuggestion) s.overlay = true;
  if (r.says !== null) s.says = r.says;
  if (r.quote !== null) s.quote = r.quote;
  if (r.url !== null) s.url = r.url;
  if (r.kind !== null) s.kind = r.kind;
  if (r.checked !== null) s.checked = r.checked;
  if (r.origin !== null) s.from = r.origin;
  if (r.dead_link) s.dead = 1;
  if (r.copy_kept) s.kept = 1;
  if (r.wayback_url !== null) s.wb = r.wayback_url;
  if (typeof r.held_by === 'string' && r.held_by) s.heldBy = r.held_by;
  if (typeof r.reference === 'string' && r.reference) s.reference = r.reference;
  return s;
}

export interface SourceFileRow extends Row {
  id: string;
  source_id: string;
  bucket: string;
  s3_key: string;
  role: string;
  page_number: number;
  content_type: string | null;
  bytes: number | null;
  sha256: string | null;
  original_name: string | null;
  added_by: string | null;
}

export const SOURCE_FILE_COLUMNS = ['id', 'source_id', 'bucket', 's3_key', 'role', 'page_number', 'content_type', 'bytes', 'sha256', 'original_name', 'added_by'] as const;

/** The saved copies the research keeps of a source, as source_file roles. */
export const COPY_ROLE: Record<CopyKind, string> = { file: 'saved-page', text: 'page-text', pdf: 'printed-pdf', wayback: 'archive-capture' };
export const ROLE_COPY: Record<string, CopyKind> = { 'saved-page': 'file', 'page-text': 'text', 'printed-pdf': 'pdf', 'archive-capture': 'wayback' };

const CONTENT_TYPES: Record<string, string> = { html: 'text/html', htm: 'text/html', txt: 'text/plain', json: 'application/json', pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', tif: 'image/tiff', tiff: 'image/tiff', gif: 'image/gif', webp: 'image/webp' };
export const contentTypeOfKey = (key: string): string | null => CONTENT_TYPES[key.slice(key.lastIndexOf('.') + 1).toLowerCase()] ?? null;

/** The saved copies of one source (an entry of copies.json) as source_file rows. */
export function copyRows(n: number, copies: Partial<Record<CopyKind, string>> | undefined): SourceFileRow[] {
  const out: SourceFileRow[] = [];
  for (const kind of ['file', 'text', 'pdf', 'wayback'] as const) {
    const key = copies?.[kind];
    if (typeof key !== 'string' || !key) continue;
    out.push({
      id: `${sourceIdOf(n)}:${kind}`,
      source_id: sourceIdOf(n),
      bucket: 'archive',
      s3_key: key,
      role: COPY_ROLE[kind],
      page_number: 1,
      content_type: contentTypeOfKey(key),
      bytes: null,
      sha256: null,
      original_name: key.slice(key.lastIndexOf('/') + 1),
      added_by: 'import',
    });
  }
  return out;
}

/** copies.json again, from the saved-copy rows (scans are not part of it). */
export function copiesOf(files: readonly Pick<SourceFileRow, 'source_id' | 's3_key' | 'role'>[], numberOf: (sourceId: string) => number | undefined): SourceCopies {
  const out: SourceCopies = {};
  for (const f of files) {
    const kind = ROLE_COPY[f.role];
    const n = numberOf(f.source_id);
    if (!kind || n === undefined) continue;
    (out[String(n)] ??= {})[kind] ??= f.s3_key;
  }
  return out;
}

export interface MediaRow extends Row {
  id: string;
  s3_key: string;
  avatar_s3_key: string | null;
  kind: string | null;
  caption: string | null;
  year: string | null;
  taken_date: string | null;
  taken_year: number | null;
  credit: string | null;
  page_url: string | null;
  rights: string | null;
  width: number | null;
  height: number | null;
  identity_confidence: string | null;
  place_id: string | null;
  gallery_hidden: boolean;
  position: number;
}

export const MEDIA_COLUMNS = ['id', 's3_key', 'avatar_s3_key', 'kind', 'caption', 'year', 'taken_date', 'taken_year', 'credit', 'page_url', 'rights', 'width', 'height', 'identity_confidence', 'place_id', 'gallery_hidden', 'position'] as const;

export interface MediaPersonRow extends Row {
  media_id: string;
  person_id: string;
  is_profile_picture: boolean;
  position: number;
  person_position: number;
}

export const MEDIA_PERSON_COLUMNS = ['media_id', 'person_id', 'is_profile_picture', 'position', 'person_position'] as const;

/** `p/abc.jpg` (as the research build names a picture) ↔ `media/abc.jpg` (its key in the data bucket). */
export const mediaKeyOf = (file: unknown): string | null => (typeof file === 'string' && file ? `media/${file.slice(file.lastIndexOf('/') + 1)}` : null);
export const mediaFileOf = (key: string): string => `p/${key.slice(key.lastIndexOf('/') + 1)}`;

/**
 * A picture record as rows. `orderFor(personId)` is where this picture stands among that person's
 * own pictures (the order of the person record's `media`).
 */
export function mediaRows(m: Media, position: number, orderFor: (personId: string) => number): { media: MediaRow; people: MediaPersonRow[] } {
  const year = m.year === undefined || m.year === null ? null : String(m.year);
  const people: MediaPersonRow[] = [];
  (Array.isArray(m.people) ? m.people : []).forEach((id) => {
    if (typeof id !== 'string' || people.some((x) => x.person_id === id)) return;
    people.push({ media_id: m.id, person_id: id, is_profile_picture: m.avatarFor === id, position: people.length, person_position: orderFor(id) });
  });
  // a portrait crop of someone who is not listed in the picture still belongs to that person
  if (typeof m.avatarFor === 'string' && m.avatarFor && !people.some((x) => x.person_id === m.avatarFor)) {
    people.push({ media_id: m.id, person_id: m.avatarFor, is_profile_picture: true, position: -1, person_position: -1 });
  }
  return {
    media: {
      id: m.id,
      s3_key: mediaKeyOf(m.file) ?? '',
      avatar_s3_key: mediaKeyOf(m.avatar),
      kind: text(m.kind),
      caption: text(m.caption),
      year,
      taken_date: null,
      taken_year: yearIn(year),
      credit: text(m.credit),
      page_url: text(m.page_url),
      rights: text(m.rights),
      width: int(m.w),
      height: int(m.h),
      identity_confidence: null,
      place_id: null,
      gallery_hidden: Boolean(m.hidden),
      position,
    },
    people,
  };
}

export function mediaOf(r: MediaRow, people: readonly MediaPersonRow[], known: (id: string) => boolean): Media {
  const m: Media = { id: r.id, file: mediaFileOf(r.s3_key) };
  if (r.width !== null) m.w = r.width;
  if (r.height !== null) m.h = r.height;
  m.people = people
    .filter((x) => x.position >= 0 && known(x.person_id))
    .sort((a, b) => a.position - b.position)
    .map((x) => x.person_id);
  if (r.kind !== null) m.kind = r.kind;
  if (r.caption !== null) m.caption = r.caption;
  if (r.year !== null) m.year = r.year;
  if (r.credit !== null) m.credit = r.credit;
  if (r.page_url !== null) m.page_url = r.page_url;
  if (r.rights !== null) m.rights = r.rights;
  if (r.gallery_hidden) m.hidden = 1;
  // where it was taken (a town), when somebody has said
  if (typeof r.place_text === 'string' && r.place_text) m.place = r.place_text;
  const portrait = people.find((x) => x.is_profile_picture && known(x.person_id));
  if (portrait && r.avatar_s3_key !== null) {
    m.avatarFor = portrait.person_id;
    m.avatar = mediaFileOf(r.avatar_s3_key);
  }
  return m;
}

export interface StoryRow extends Row {
  slug: string;
  position: number;
  branch_id: string | null;
  side: string | null;
  kicker: string | null;
  title: string;
  dek: string | null;
  hero: string | null;
  body: unknown;
}

export const STORY_COLUMNS = ['slug', 'position', 'branch_id', 'side', 'kicker', 'title', 'dek', 'hero', 'body'] as const;

export function storyRow(s: Story): StoryRow {
  return {
    slug: s.slug,
    position: typeof s.order === 'number' ? s.order : 0,
    branch_id: text(s.branch),
    side: text(s.side),
    kicker: text(s.kicker),
    title: typeof s.title === 'string' ? s.title : s.slug,
    dek: text(s.dek),
    hero: text(s.hero),
    body: Array.isArray(s.body) ? s.body : null,
  };
}

export function storyOf(r: StoryRow, people: string[], withBody: boolean): Story {
  const s: Story = { slug: r.slug, order: r.position, title: r.title };
  if (r.branch_id !== null) s.branch = r.branch_id;
  if (r.side !== null) s.side = r.side;
  if (r.kicker !== null) s.kicker = r.kicker;
  if (r.dek !== null) s.dek = r.dek;
  if (r.hero !== null) s.hero = r.hero;
  s.people = people;
  if (withBody && Array.isArray(r.body)) s.body = r.body;
  return s;
}
