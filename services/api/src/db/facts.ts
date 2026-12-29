/**
 * The structured records beside a person's own record: work, life milestones, organisations,
 * repositories, conflicts with their sides and battles, service records and what happened at a
 * battle, names, the people a family enslaved, conflicting evidence, and other ties between people.
 *
 * Each kind of record is described once (`FACTS`): its table, its columns, and the name each
 * column has in the written form. From that description come the reader (`readFact`: the written
 * form checked and turned into a row), the writer (`planFact`: insert or update with a change-log
 * entry, places and organisations made when new, sources cited), the way back (`factOut`) and the
 * undo. The research import, an administrator's edit, an approved proposal and an undo all go
 * through the same three functions.
 *
 * The written form uses plain names: `person` (a person id), `place` (a town as written), `from`,
 * `to`, `date` (dates as written: the year and its qualifier are read from them), `source` (a
 * source number), `src` (source numbers, where a record cites several), `organization` (the id or
 * the name of one).
 */
import { randomBytes } from 'node:crypto';
import { fold } from '../core/tree';
import { placeWritten } from '../core/washington';
import { PLACE_SPEC } from './people-writer';
import type { PlaceResolver } from './records';
import { hashOf, normalisePlace, parseDate, placeIdOf, placeName, sourceIdOf } from './records';
import type { Plan, TableSpec } from './sync';
import type { Queryable, Row } from './types';

export const FACT_TYPES = ['occupation', 'milestone', 'organization', 'repository', 'conflict', 'side', 'battle', 'service', 'service-battle', 'name', 'enslaved', 'alternate', 'association'] as const;
export type FactType = (typeof FACT_TYPES)[number];
/** The kinds a member or an agent may propose; the rest are an administrator's to keep. */
export const PROPOSABLE_FACTS: readonly FactType[] = ['occupation', 'milestone', 'service', 'service-battle', 'name', 'enslaved', 'alternate', 'association'];

export const MILESTONE_KINDS = ['education', 'election', 'office', 'religious', 'legal', 'property', 'honour', 'census', 'membership', 'work', 'military', 'migration', 'residence', 'other'] as const;
export const ORGANIZATION_KINDS = ['military-unit', 'employer', 'church', 'school', 'government', 'society', 'ship', 'other'] as const;
export const REPOSITORY_KINDS = ['archive', 'courthouse', 'library', 'website', 'society', 'private'] as const;
export const CONFLICT_KINDS = ['war', 'campaign', 'rebellion', 'peacetime-service', 'unknown'] as const;
export const BATTLE_KINDS = ['battle', 'siege', 'raid', 'march', 'prison', 'garrison', 'campaign', 'surrender', 'other'] as const;
export const ENDED_AS = ['mustered-out', 'discharged', 'deserted', 'captured', 'died', 'changed-sides', 'unknown'] as const;
export const PRESENCE = ['present', 'probably-present', 'absent', 'unknown'] as const;
export const OUTCOMES = ['unharmed', 'wounded', 'captured', 'killed', 'missing', 'died-of-disease', 'none-recorded'] as const;
export const NAME_KINDS = ['birth', 'married', 'alias', 'spelling', 'nickname', 'title'] as const;
export const DISPOSITIONS = ['allotted', 'sold', 'bequeathed', 'given', 'hired-out', 'freed', 'listed', 'other'] as const;
export const ASSOCIATION_KINDS = ['guardian', 'godparent', 'witness', 'bondsman', 'executor', 'administrator', 'apprentice', 'master', 'neighbour', 'comrade', 'other'] as const;
export const ALTERNATE_SUBJECTS = ['person', 'event', 'partnership', 'occupation', 'journey', 'service_record'] as const;
const GRADES = ['confirmed', 'probable', 'lead', 'rejected', 'unknown'] as const;

type Col =
  | { f: string; c: string; t: 'text'; max?: number; req?: boolean; long?: boolean; also?: string[] }
  | { f: string; c: string; t: 'enum'; values: readonly string[]; def?: string; also?: string[] }
  | { f: string; c: string; t: 'int'; also?: string[] }
  | { f: string; c: string; t: 'json'; also?: string[] }
  | { f: string; c: string; t: 'person'; req?: boolean; also?: string[] }
  | { f: string; c: string; t: 'source'; more?: string; also?: string[] }
  | { f: string; c: string; t: 'bool'; also?: string[] }
  | { f: string; c: string; t: 'place'; text?: string; also?: string[] }
  | { f: string; c: string; t: 'org'; kind: string; also?: string[] }
  | { f: string; c: string; t: 'ref'; to: string; req?: boolean; also?: string[] }
  | { f: string; c: string; t: 'date'; year: string; qualifier?: string; yearTo?: string; also?: string[] };

export interface FactSpec {
  type: FactType;
  /** The table, without its schema: also the name the change log files entries under. */
  table: string;
  key: string[];
  cols: Col[];
  /** For a record that cites several sources through fh.citation: the citation column that points at it. */
  cite?: 'occupation_id' | 'event_id';
  /** Set on every row of this kind (a milestone is an event of origin 'milestone'). */
  fixed?: Row;
  /** Extra condition that tells this kind's rows from others in the same table. */
  only?: string;
  prefix: string;
}

const grade: Col = { f: 'grade', c: 'grade', t: 'enum', values: GRADES, def: 'unknown' };

export const FACTS: Record<FactType, FactSpec> = {
  occupation: {
    type: 'occupation',
    table: 'occupation',
    key: ['id'],
    prefix: 'occ',
    cite: 'occupation_id',
    cols: [
      { f: 'person', c: 'person_id', t: 'person', req: true },
      { f: 'title', c: 'title', t: 'text', max: 200, req: true, also: ['occupation'] },
      { f: 'sector', c: 'sector', t: 'text', max: 120 },
      { f: 'organization', c: 'organization_id', t: 'org', kind: 'employer', also: ['employer'] },
      { f: 'place', c: 'place_id', t: 'place', text: 'place_text' },
      { f: 'from', c: 'from_text', t: 'date', year: 'from_year', qualifier: 'from_qualifier', yearTo: 'from_year_to' },
      { f: 'to', c: 'to_text', t: 'date', year: 'to_year', qualifier: 'to_qualifier', yearTo: 'to_year_to' },
      { f: 'note', c: 'note', t: 'text', max: 2000, long: true },
      grade,
    ],
  },
  milestone: {
    type: 'milestone',
    table: 'event',
    key: ['id'],
    prefix: 'ms',
    cite: 'event_id',
    fixed: { origin: 'milestone', review: 'approved' },
    only: "origin = 'milestone'",
    cols: [
      { f: 'person', c: 'person_id', t: 'person', req: true },
      { f: 'kind', c: 'kind', t: 'enum', values: MILESTONE_KINDS, def: 'other' },
      { f: 'title', c: 'title', t: 'text', max: 200, req: true },
      { f: 'date', c: 'date_text', t: 'date', year: 'year', qualifier: 'date_qualifier', yearTo: 'year_to', also: ['from'] },
      { f: 'end', c: 'end_date_text', t: 'date', year: 'end_year', also: ['to'] },
      { f: 'place', c: 'place_id', t: 'place', text: 'place_text' },
      { f: 'text', c: 'text', t: 'text', max: 3000, long: true, also: ['note'] },
      { f: 'organization', c: 'organization_id', t: 'org', kind: 'other' },
      { f: 'outcome', c: 'outcome', t: 'text', max: 200 },
      { f: 'detail', c: 'detail', t: 'json' },
      { f: 'grade', c: 'grade', t: 'enum', values: GRADES, def: 'unknown' },
    ],
  },
  organization: {
    type: 'organization',
    table: 'organization',
    key: ['id'],
    prefix: 'org',
    cols: [
      { f: 'name', c: 'name', t: 'text', max: 200, req: true },
      { f: 'kind', c: 'kind', t: 'enum', values: ORGANIZATION_KINDS, def: 'other' },
      { f: 'place', c: 'place_id', t: 'place' },
      { f: 'from_year', c: 'from_year', t: 'int' },
      { f: 'to_year', c: 'to_year', t: 'int' },
      { f: 'parent', c: 'parent_id', t: 'ref', to: 'organization', also: ['parent_id'] },
      { f: 'note', c: 'note', t: 'text', max: 2000, long: true },
    ],
  },
  repository: {
    type: 'repository',
    table: 'repository',
    key: ['id'],
    prefix: 'repo',
    cols: [
      { f: 'name', c: 'name', t: 'text', max: 200, req: true },
      { f: 'kind', c: 'kind', t: 'enum', values: REPOSITORY_KINDS, def: 'website' },
      { f: 'place', c: 'place_id', t: 'place' },
      { f: 'url', c: 'url', t: 'text', max: 2000 },
    ],
  },
  conflict: {
    type: 'conflict',
    table: 'conflict',
    key: ['id'],
    prefix: 'conflict',
    cols: [
      { f: 'name', c: 'name', t: 'text', max: 200, req: true, also: ['title', 'label'] },
      { f: 'kind', c: 'kind', t: 'enum', values: CONFLICT_KINDS, def: 'war' },
      { f: 'from_year', c: 'from_year', t: 'int', also: ['from'] },
      { f: 'to_year', c: 'to_year', t: 'int', also: ['to'] },
      { f: 'summary', c: 'summary', t: 'text', max: 3000, long: true },
      { f: 'source_url', c: 'source_url', t: 'text', max: 2000, also: ['url'] },
      { f: 'event', c: 'historical_event_id', t: 'text', max: 80, also: ['event_id'] },
    ],
  },
  side: {
    type: 'side',
    table: 'conflict_side',
    key: ['id'],
    prefix: 'side',
    cols: [
      { f: 'conflict', c: 'conflict_id', t: 'ref', to: 'conflict', req: true, also: ['conflict_id'] },
      { f: 'name', c: 'name', t: 'text', max: 120, req: true },
    ],
  },
  battle: {
    type: 'battle',
    table: 'battle',
    key: ['id'],
    prefix: 'battle',
    cols: [
      { f: 'conflict', c: 'conflict_id', t: 'ref', to: 'conflict', req: true, also: ['conflict_id'] },
      { f: 'name', c: 'name', t: 'text', max: 200, req: true },
      { f: 'kind', c: 'kind', t: 'enum', values: BATTLE_KINDS, def: 'battle' },
      { f: 'place', c: 'place_id', t: 'place', text: 'place_text' },
      { f: 'date', c: 'from_date_text', t: 'date', year: 'from_year', qualifier: 'from_qualifier', also: ['from_date', 'from'] },
      { f: 'to', c: 'to_date_text', t: 'date', year: 'to_year', also: ['to_date'] },
      { f: 'summary', c: 'summary', t: 'text', max: 3000, long: true },
      { f: 'source_url', c: 'source_url', t: 'text', max: 2000, also: ['url'] },
      { f: 'verified', c: 'is_verified', t: 'bool', also: ['checked'] },
    ],
  },
  service: {
    type: 'service',
    table: 'service_record',
    key: ['id'],
    prefix: 'svc',
    cols: [
      { f: 'person', c: 'person_id', t: 'person', req: true },
      { f: 'conflict', c: 'conflict_id', t: 'ref', to: 'conflict', req: true, also: ['conflict_id'] },
      { f: 'side', c: 'side_id', t: 'ref', to: 'conflict_side', also: ['side_id'] },
      { f: 'organization', c: 'organization_id', t: 'org', kind: 'military-unit' },
      { f: 'unit', c: 'unit', t: 'text', max: 300 },
      { f: 'rank', c: 'rank', t: 'text', max: 120 },
      { f: 'from', c: 'from_text', t: 'date', year: 'from_year', qualifier: 'from_qualifier' },
      { f: 'to', c: 'to_text', t: 'date', year: 'to_year', qualifier: 'to_qualifier' },
      { f: 'ended_as', c: 'ended_as', t: 'enum', values: ENDED_AS, def: 'unknown' },
      { f: 'ended', c: 'ended_text', t: 'text', max: 300, also: ['ended_text'] },
      { f: 'sequence', c: 'sequence', t: 'int', also: ['order'] },
      { f: 'fate', c: 'fate', t: 'text', max: 1000, long: true },
      { f: 'ties', c: 'ties', t: 'text', max: 2000, long: true, also: ['evidence'] },
      { f: 'grade', c: 'grade', t: 'enum', values: ['confirmed', 'probable', 'lead'], def: 'lead' },
    ],
  },
  'service-battle': {
    type: 'service-battle',
    table: 'service_battle',
    key: ['service_record_id', 'battle_id'],
    prefix: 'sb',
    cols: [
      { f: 'service', c: 'service_record_id', t: 'ref', to: 'service_record', req: true, also: ['service_record_id', 'service_record'] },
      { f: 'battle', c: 'battle_id', t: 'ref', to: 'battle', req: true, also: ['battle_id'] },
      { f: 'presence', c: 'presence', t: 'enum', values: PRESENCE, def: 'unknown' },
      { f: 'outcome', c: 'outcome', t: 'enum', values: OUTCOMES, def: 'none-recorded' },
      { f: 'note', c: 'note', t: 'text', max: 2000, long: true },
      { f: 'grade', c: 'grade', t: 'enum', values: GRADES, def: 'unknown' },
    ],
  },
  name: {
    type: 'name',
    table: 'person_name',
    key: ['id'],
    prefix: 'name',
    only: "origin <> 'record'",
    cols: [
      { f: 'person', c: 'person_id', t: 'person', req: true },
      { f: 'kind', c: 'kind', t: 'enum', values: NAME_KINDS, def: 'alias' },
      { f: 'given', c: 'given', t: 'text', max: 120 },
      { f: 'surname', c: 'surname', t: 'text', max: 120 },
      { f: 'full', c: 'full_text', t: 'text', max: 200, req: true, also: ['full_text', 'name'] },
      { f: 'from_year', c: 'from_year', t: 'int' },
      { f: 'source', c: 'source_id', t: 'source', more: 'other_source_ids' },
    ],
  },
  enslaved: {
    type: 'enslaved',
    table: 'enslaved_record',
    key: ['id'],
    prefix: 'enslaved',
    cols: [
      { f: 'name', c: 'name_as_written', t: 'text', max: 200, also: ['name_as_written'] },
      { f: 'description', c: 'description', t: 'text', max: 2000, long: true },
      { f: 'sex', c: 'sex', t: 'enum', values: ['M', 'F', 'U'] },
      { f: 'age', c: 'age_text', t: 'text', max: 60, also: ['age_text'] },
      { f: 'est_birth_year', c: 'est_birth_year', t: 'int' },
      { f: 'held_by', c: 'held_by_person_id', t: 'person', also: ['person'] },
      { f: 'source', c: 'source_id', t: 'source', more: 'other_source_ids' },
      { f: 'record', c: 'record_text', t: 'text', max: 600, also: ['record_text'] },
      { f: 'date', c: 'record_date_text', t: 'date', year: 'record_year', qualifier: 'record_qualifier', also: ['record_date_text', 'record_date'] },
      { f: 'place', c: 'place_id', t: 'place', text: 'place_text' },
      { f: 'valuation', c: 'valuation_text', t: 'text', max: 200, also: ['valuation_text'] },
      { f: 'disposition', c: 'disposition', t: 'enum', values: DISPOSITIONS },
      { f: 'disposition_text', c: 'disposition_text', t: 'text', max: 600, long: true },
      { f: 'received_by', c: 'received_by_person_id', t: 'person', also: ['to_person_id'] },
      { f: 'received_by_name', c: 'received_by_name', t: 'text', max: 200 },
      { f: 'note', c: 'note', t: 'text', max: 3000, long: true },
      { f: 'linked_person', c: 'linked_person_id', t: 'person', also: ['linked_person_id'] },
    ],
  },
  alternate: {
    type: 'alternate',
    table: 'alternate_fact',
    key: ['id'],
    prefix: 'alt',
    cols: [
      { f: 'subject_table', c: 'subject_table', t: 'enum', values: ALTERNATE_SUBJECTS, def: 'person' },
      { f: 'subject', c: 'subject_id', t: 'text', max: 200, req: true, also: ['person', 'person_id'] },
      { f: 'field', c: 'field', t: 'text', max: 60, req: true },
      { f: 'value', c: 'value_text', t: 'text', max: 1000, req: true, long: true, also: ['alternate'] },
      { f: 'preferred', c: 'preferred_text', t: 'text', max: 1000, long: true },
      { f: 'source', c: 'source_id', t: 'source', more: 'other_source_ids' },
      { f: 'note', c: 'note', t: 'text', max: 2000, long: true },
      grade,
    ],
  },
  association: {
    type: 'association',
    table: 'association',
    key: ['id'],
    prefix: 'assoc',
    cols: [
      { f: 'person', c: 'person_a_id', t: 'person', req: true, also: ['person_a', 'person_id'] },
      { f: 'other', c: 'person_b_id', t: 'person', also: ['person_b', 'other_person_id'] },
      { f: 'other_name', c: 'other_name_text', t: 'text', max: 200, also: ['other_name_text'] },
      { f: 'kind', c: 'kind', t: 'enum', values: ASSOCIATION_KINDS, def: 'other' },
      { f: 'date', c: 'date_text', t: 'date', year: 'year', qualifier: 'date_qualifier' },
      { f: 'source', c: 'source_id', t: 'source', more: 'other_source_ids' },
      { f: 'note', c: 'note', t: 'text', max: 2000, long: true },
    ],
  },
};

/** Every column a kind's rows are written with. */
export function factColumns(spec: FactSpec): string[] {
  const out = new Set<string>(spec.key);
  for (const col of spec.cols) {
    out.add(col.c);
    if (col.t === 'date') for (const x of [col.year, col.qualifier, col.yearTo]) if (x) out.add(x);
    if (col.t === 'place' && col.text) out.add(col.text);
    if (col.t === 'source' && col.more) out.add(col.more);
  }
  if (spec.type === 'enslaved') out.add('search_text');
  if (spec.type === 'service') out.add('name');
  return [...out];
}

export const factSpec = (spec: FactSpec): TableSpec => ({ table: `fh.${spec.table}`, key: spec.key, columns: factColumns(spec) });
/** The tables fact kinds live in, by the name the change log uses, for undo. */
export const FACT_BY_TABLE = new Map<string, FactSpec>(FACT_TYPES.filter((t) => t !== 'milestone' && t !== 'name' && t !== 'service').map((t) => [FACTS[t].table, FACTS[t]]));

/** The category a record's own words about what happened plainly fit; `other` when they fit none. */
export function dispositionOf(said: string): (typeof DISPOSITIONS)[number] {
  const t = said.toLowerCase();
  if (/^allot/.test(t)) return 'allotted';
  if (/\b(sold|bought|purchased)\b/.test(t)) return 'sold';
  if (/\bbequeath|^to (my|his|her|son|daughter|grandson|granddaughter|wife|widow)\b/.test(t)) return 'bequeathed';
  if (/^(given|gave|gift)\b|\bdeed of gift\b/.test(t)) return 'given';
  if (/\bhired?\b/.test(t)) return 'hired-out';
  if (/\b(freed|emancipat|manumit)/.test(t)) return 'freed';
  if (/^(listed|named|inventoried)\b/.test(t)) return 'listed';
  return 'other';
}

/** Finds an organisation by its id or its name, from the rows there are. */
export async function organizationIndex(q: Queryable): Promise<(name: string) => string | undefined> {
  const rows = await q.query<Row>('SELECT id, name FROM fh.organization');
  const ids = new Set(rows.map((r) => String(r.id)));
  const byName = new Map(rows.map((r) => [fold(String(r.name)), String(r.id)]));
  return (name) => (ids.has(name) ? name : byName.get(fold(name)));
}

export class FactError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FactError';
  }
}

export interface FactContext {
  hasPerson(id: string): boolean;
  hasSource(n: number): boolean;
  /** The id of the organisation of this name, when one is on record. */
  orgId?(name: string): string | undefined;
  /** Whether a row another record points at exists (table without schema, id). When absent, the database's own rule decides at write time. */
  hasRef?(table: string, id: string): boolean;
}

export interface ReadFact {
  spec: FactSpec;
  row: Row;
  /** Source numbers the record cites through fh.citation (occupations, milestones). */
  src: number[];
  places: Map<string, { name: string; text: string; year: number | null; cc?: string; rg?: string; lat?: number; lon?: number }>;
  /** Organisations named by name rather than id: id → what to make when it is new. */
  orgs: Map<string, { name: string; kind: string }>;
  /** Every person the record names. */
  people: string[];
  /** Lenient reading only: what it pointed at that is not in the record (left out). */
  dropped: string[];
}

const clean = (v: unknown, max: number, long: boolean, lenient = false): string | null => {
  if (typeof v === 'number') v = String(v);
  if (typeof v !== 'string') return null;
  let t = (long ? v.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n') : v.replace(/\s+/g, ' ')).trim();
  // the research's own text is kept with look-alike quotes in place of angle brackets; anyone else's is refused
  if (lenient) t = t.replace(/</g, '‹').replace(/>/g, '›');
  return t.length > max || /[<>]/.test(t) ? null : t;
};
const word = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase().replace(/[\s_]+/g, '-') : '');
export const organizationIdOf = (name: string): string => `org-${fold(name).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)}`;

/**
 * Reads one record in its written form. Strict (an edit, a proposal): anything wrong is a
 * FactError. Lenient (the research's own files): a person, source or other record that is not
 * there is left out and noted, a category the list does not have falls back to its default, and
 * only a missing required value is an error.
 */
export function readFact(type: FactType, input: unknown, ctx: FactContext, opts: { lenient?: boolean; id?: string } = {}): ReadFact {
  const spec = FACTS[type];
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new FactError('The record must be a JSON object.');
  const raw = input as Record<string, unknown>;
  const lenient = opts.lenient === true;
  const row: Row = {};
  const dropped: string[] = [];
  const places: ReadFact['places'] = new Map();
  const orgs: ReadFact['orgs'] = new Map();
  const people: string[] = [];
  const allSources: number[] = [];
  const bad = (message: string): never => {
    throw new FactError(message);
  };
  const miss = (what: string, required: boolean): null => {
    if (!lenient || required) bad(`${what} is not in the record.`);
    dropped.push(what);
    return null;
  };
  const present = (v: unknown): boolean => v !== undefined && v !== null && v !== '';
  const given = (col: Col): unknown => {
    for (const k of [col.f, ...(col.also ?? []), col.c]) if (present(raw[k])) return raw[k];
    return undefined;
  };
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  let firstYear: number | null = null;
  for (const col of spec.cols) {
    let v = given(col);
    const required = 'req' in col && col.req === true;
    // a record may cite its source as `src: [numbers]`: the first is the source, the rest follow in `more`
    if (col.t === 'source' && v === undefined && Array.isArray(raw.src) && raw.src.length) v = raw.src;
    if (v === undefined) {
      if (required) bad(`${col.f} is needed.`);
      if (col.t === 'enum') row[col.c] = col.def ?? null;
      else if (col.t === 'bool') row[col.c] = false;
      else if (col.t === 'date') {
        // a year given without the date as written is still a year
        const y = num(raw[col.year]) ?? num(raw[`${col.f}_year`]);
        row[col.c] = null;
        row[col.year] = y !== null && Number.isInteger(y) ? y : null;
        if (col.qualifier) row[col.qualifier] = null;
        if (col.yearTo) row[col.yearTo] = null;
        if (firstYear === null) firstYear = row[col.year] as number | null;
      } else {
        row[col.c] = null;
        if (col.t === 'place' && col.text) row[col.text] = null;
        if (col.t === 'source' && col.more) row[col.more] = null;
      }
      continue;
    }
    switch (col.t) {
      case 'text': {
        const t = clean(v, col.max ?? 300, col.long === true, lenient);
        if (t === null) bad(`${col.f} must be plain text of at most ${col.max ?? 300} characters.`);
        row[col.c] = t === '' ? (required ? bad(`${col.f} is needed.`) : null) : t;
        break;
      }
      case 'enum': {
        const w = word(v);
        // the list's own word, or wording that begins with it ("spelling in a record", "probably present (unit was there)")
        const found = col.values.find((x) => x.toLowerCase() === w) ?? col.values.find((x) => x === v) ?? [...col.values].sort((a, b) => b.length - a.length).find((x) => w.startsWith(`${x.toLowerCase()}-`));
        if (found === undefined && !lenient) bad(`${col.f} must be one of ${col.values.join(', ')}.`);
        row[col.c] = found ?? col.def ?? null;
        break;
      }
      case 'int':
        if (typeof v !== 'number' || !Number.isInteger(v) || Math.abs(v) > 100000) bad(`${col.f} must be a whole number.`);
        row[col.c] = v;
        break;
      case 'bool':
        row[col.c] = v === true || v === 1 || v === 'true';
        break;
      case 'json': {
        // free text is kept as {text}; anything structured as it is
        const value = typeof v === 'string' ? { text: clean(v, 3000, true, lenient) ?? bad(`${col.f} is too long.`) } : v;
        if (typeof value !== 'object' || JSON.stringify(value).length > 8000) bad(`${col.f} must be a small JSON object or a sentence.`);
        row[col.c] = lenient ? JSON.parse(JSON.stringify(value).replace(/</g, '‹').replace(/>/g, '›')) : /[<>]/.test(JSON.stringify(value)) ? bad(`${col.f} must be plain text.`) : value;
        break;
      }
      case 'person':
        if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(v)) bad(`${col.f} must be a person id.`);
        if (ctx.hasPerson(v as string)) {
          row[col.c] = v;
          people.push(v as string);
        } else row[col.c] = miss(`person ${String(v)}`, required);
        break;
      case 'source': {
        const numbers: number[] = [];
        for (const n of Array.isArray(v) ? v : [v]) {
          if (typeof n !== 'number' || !Number.isInteger(n)) bad(`${col.f} must be a source number of the record.`);
          if (numbers.includes(n as number)) continue;
          if (ctx.hasSource(n as number)) numbers.push(n as number);
          else miss(`source ${String(n)}`, false);
        }
        row[col.c] = numbers.length ? sourceIdOf(numbers[0]) : null;
        if (col.more) row[col.more] = numbers.length > 1 ? numbers.slice(1).map(sourceIdOf) : null;
        else if (numbers.length > 1 && !lenient) bad(`${col.f}: one source number.`);
        allSources.push(...numbers);
        break;
      }
      case 'place': {
        const obj = typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
        const t = clean(obj ? (obj.place ?? obj.name) : v, 160, false, lenient);
        if (!t) bad(`${col.f} must be a place as plain text (a town at most, never a street address).`);
        // what people send is held to towns; the research's own places are kept as it wrote them
        if (!lenient && (/^\s*\d+[a-z]?[\s,]+\S/i.test(t as string) || /\b\d+\s+(\S+\s+){0,3}(street|st\.?|road|rd\.?|avenue|ave\.?|lane|ln\.?|drive|dr\.?)\b/i.test(t as string))) bad(`${col.f}: give the town or village, not a street address.`);
        // the country, region and coordinates may stand in the place object or beside it
        const beside = obj ?? raw;
        const cc = [beside.cc, beside.country].find((x): x is string => typeof x === 'string' && /^[A-Z]{2}$/.test(x));
        const rg = [beside.rg, beside.region].find((x): x is string => typeof x === 'string' && /^[A-Za-z0-9-]{1,12}$/.test(x));
        const lat = num(beside.lat) ?? num(beside.latitude);
        const lon = num(beside.lon) ?? num(beside.longitude);
        const said = placeWritten(t as string, cc, rg);
        const name = placeName(said);
        const id = placeIdOf(name);
        row[col.c] = id;
        if (col.text) row[col.text] = said;
        if (id) places.set(id, { name, text: said, year: null, ...(cc ? { cc, ...(rg ? { rg } : {}) } : {}), ...(lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : {}) });
        break;
      }
      case 'org': {
        const t = clean(v, 200, false, lenient);
        if (!t) bad(`${col.f} must be the id or the name of an organisation.`);
        // an organisation on record by that name (or id) is used; any other name becomes one, made when it is new
        const known = ctx.orgId?.(t as string);
        if (known) row[col.c] = known;
        else if (/^org-[a-z0-9-]+$/.test(t as string)) row[col.c] = t;
        else {
          const id = organizationIdOf(t as string);
          row[col.c] = id;
          orgs.set(id, { name: t as string, kind: col.kind });
        }
        break;
      }
      case 'ref':
        if (typeof v !== 'string' || !/^[A-Za-z0-9_:~.-]{1,200}$/.test(v)) bad(`${col.f} must be an id.`);
        if (ctx.hasRef && !ctx.hasRef(col.to, v as string)) {
          if (required || !lenient) bad(`${col.f} ${String(v)} is not in the record.`);
          dropped.push(`${col.f} ${String(v)}`);
          row[col.c] = null;
        } else row[col.c] = v;
        break;
      case 'date': {
        const obj = typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
        const t = clean(obj ? (obj.text ?? obj.date ?? obj.date_text) : v, 80, false, lenient);
        if (t === null) bad(`${col.f} must be a date as written, at most 80 characters.`);
        const when = parseDate(t);
        const explicit = num(raw[col.year]) ?? num(raw[`${col.f}_year`]) ?? (obj ? num(obj.year) : null);
        row[col.c] = t === '' || /^unknown$/i.test(t as string) ? null : t;
        row[col.year] = when.year ?? (explicit !== null && Number.isInteger(explicit) ? explicit : null);
        if (col.qualifier) row[col.qualifier] = when.qualifier;
        if (col.yearTo) row[col.yearTo] = when.yearTo;
        if (firstYear === null) firstYear = row[col.year] as number | null;
        break;
      }
    }
  }
  for (const p of places.values()) p.year = firstYear;
  // what only some kinds have
  if (type === 'enslaved') {
    if (!row.name_as_written && !row.description) bad('name or description is needed: the name as the record writes it, or how it describes the person.');
    // what the record says happened is kept in its own words; the category only where the words plainly fit one
    const said = typeof raw.disposition === 'string' ? clean(raw.disposition, 600, true, lenient) : null;
    if (said && !(DISPOSITIONS as readonly string[]).includes(said.toLowerCase())) {
      if (!row.disposition_text) row.disposition_text = said;
      row.disposition = dispositionOf(said);
    }
    row.search_text = fold(`${String(row.name_as_written ?? '')} ${String(row.description ?? '')}`).trim();
  }
  if (type === 'association' && !row.person_b_id && !row.other_name_text) bad('other (a person id) or other_name is needed.');
  if (type === 'alternate' && row.subject_table === 'person') {
    if (!ctx.hasPerson(String(row.subject_id))) bad(`person ${String(row.subject_id)} is not in the record.`);
    people.push(String(row.subject_id));
  }
  const src: number[] = [];
  if (spec.cite) {
    for (const n of Array.isArray(raw.src) ? raw.src : typeof raw.source === 'number' ? [raw.source] : []) {
      if (typeof n !== 'number' || !Number.isInteger(n)) bad('src is a list of source numbers of the record.');
      if (src.includes(n)) continue;
      if (ctx.hasSource(n)) src.push(n);
      else miss(`source ${n}`, false);
    }
  } else src.push(...allSources);
  // the id: the one given, else one made from what the record says (the same record gets the same id)
  if (spec.key.length === 1) {
    const id = opts.id ?? raw.id;
    if (present(id)) {
      if (typeof id !== 'string' || !/^[A-Za-z0-9_:~.-]{2,120}$/.test(id)) bad('id is 2 to 120 letters, digits, hyphens, colons and dots.');
      row.id = id;
    } else row.id = `${spec.prefix}-${hashOf({ row, src }).slice(0, 16)}`;
  }
  return { spec, row, src, places, orgs, people, dropped };
}

/**
 * Adds sources to a record that has been read: as citations where the kind cites through
 * fh.citation, else as its source (the first when it has none) and its further sources.
 */
export function attachSources(fact: ReadFact, numbers: readonly number[]): void {
  if (!numbers.length) return;
  if (fact.spec.cite) {
    for (const n of numbers) if (!fact.src.includes(n)) fact.src.push(n);
    return;
  }
  const col = fact.spec.cols.find((c) => c.t === 'source');
  if (!col || col.t !== 'source') return;
  const have: string[] = [...(typeof fact.row[col.c] === 'string' ? [fact.row[col.c] as string] : []), ...(col.more && Array.isArray(fact.row[col.more]) ? (fact.row[col.more] as string[]) : [])];
  for (const n of numbers) if (!have.includes(sourceIdOf(n))) have.push(sourceIdOf(n));
  fact.row[col.c] = have[0] ?? null;
  if (col.more) fact.row[col.more] = have.length > 1 ? have.slice(1) : null;
  fact.src.splice(0, fact.src.length, ...have.map((id) => Number(id.slice(1))));
}

/** A new id for a record made on the site. */
export const newFactId = (spec: FactSpec, nowMs: number): string => `${spec.prefix}-${nowMs.toString(36)}${randomBytes(3).toString('hex')}`;

const keyWhere = (spec: FactSpec): string => spec.key.map((k, i) => `${k} = $${i + 1}`).join(' AND ');
export const factRowId = (spec: FactSpec, row: Row): string => spec.key.map((k) => String(row[k])).join('~');

/** A row in its written form (what the API serves and the change log keeps). */
export function factOut(spec: FactSpec, row: Row, src?: number[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (spec.key.length === 1) out.id = row.id;
  for (const col of spec.cols) {
    const v = row[col.c];
    switch (col.t) {
      case 'date':
        if (v !== null && v !== undefined) {
          out[col.f] = v;
          out[`${col.f}_year`] = row[col.year] ?? null;
          if (col.qualifier) out[`${col.f}_qualifier`] = row[col.qualifier] ?? null;
          if (col.yearTo && row[col.yearTo] !== null && row[col.yearTo] !== undefined) out[`${col.f}_year_to`] = row[col.yearTo];
        }
        break;
      case 'place':
        if (col.text ? row[col.text] : v) out[col.f] = col.text ? row[col.text] : (row[`${col.c}_name`] ?? v);
        break;
      case 'source':
        if (typeof v === 'string') out[col.f] = Number(v.slice(1));
        if (col.more) out.src = [...(typeof v === 'string' ? [Number(v.slice(1))] : []), ...(Array.isArray(row[col.more]) ? (row[col.more] as string[]).map((x) => Number(String(x).slice(1))) : [])];
        break;
      default:
        if (v !== null && v !== undefined) out[col.f] = v;
    }
  }
  if (spec.cite) out.src = src ?? [];
  return out;
}

export interface PlanFactOptions {
  action?: string;
  importHash?: string;
  origin?: string;
  suggestionId?: string | null;
  reason?: string | null;
  undoes?: string | null;
  position?: number;
  resolve?: PlaceResolver;
  /** Place and organisation rows the same plan inserts already. */
  planned?: Set<string>;
  /** false: no change-log entry (the import of generic seed data). */
  log?: boolean;
  /** The row as stored, when the caller knows (null: there is none): saves the look-up for each record of a large import. */
  stored?: { row: Row; src: number[] } | null;
  /** The account that adds a milestone on the site (written to a new event row's `contributed_by`). */
  contributedBy?: string;
  /** Every place id (with whether it has coordinates) and organisation id there is, when the caller has read them once. */
  knownPlaces?: Map<string, boolean>;
  knownOrgs?: Set<string>;
}

async function citedBy(q: Queryable, spec: FactSpec, id: string): Promise<Row[]> {
  return spec.cite ? q.query<Row>(`SELECT id, source_id, ${spec.cite}, position FROM fh.citation WHERE ${spec.cite} = $1 ORDER BY position`, [id]) : [];
}

/** The row as stored, with the sources it cites. Null when there is none. */
export async function loadFact(q: Queryable, spec: FactSpec, key: Row): Promise<{ row: Row; src: number[] } | null> {
  const row = (await q.query<Row>(`SELECT ${factColumns(spec).join(', ')} FROM fh.${spec.table} WHERE ${keyWhere(spec)}${spec.only ? ` AND ${spec.only}` : ''}`, spec.key.map((k) => key[k])))[0];
  if (!row) return null;
  return { row, src: (await citedBy(q, spec, String(row[spec.key[0]]))).map((c) => Number(String(c.source_id).slice(1))) };
}

/** Plans writing one record: places and organisations made when new, the row, its citations, the change-log entry. */
export async function planFact(q: Queryable, plan: Plan, fact: ReadFact, opts: PlanFactOptions = {}): Promise<{ created: boolean; before: Record<string, unknown> | null; after: Record<string, unknown> }> {
  const { spec, row } = fact;
  const table = factSpec(spec);
  const stored = opts.stored !== undefined ? opts.stored : await loadFact(q, spec, row);
  const planned = opts.planned ?? new Set<string>();
  // places and organisations: found by id, made when new
  const wantPlaces = [...fact.places.keys()].filter((id) => !planned.has(id));
  if (wantPlaces.length) {
    const have = opts.knownPlaces
      ? new Map(wantPlaces.filter((id) => opts.knownPlaces?.has(id)).map((id) => [id, { latitude: opts.knownPlaces?.get(id) ? 1 : null } as Row]))
      : new Map((await q.query<Row>(`SELECT id, latitude FROM fh.place WHERE id IN (${wantPlaces.map((_x, i) => `$${i + 1}`).join(', ')})`, wantPlaces)).map((r) => [String(r.id), r]));
    for (const id of wantPlaces) {
      planned.add(id);
      const p = fact.places.get(id) as NonNullable<ReturnType<ReadFact['places']['get']>>;
      const old = have.get(id);
      if (old) {
        // a place gets coordinates only when the record gives them and it has none
        if (p.lat !== undefined && old.latitude === null) plan.statement('UPDATE fh.place SET latitude = $2, longitude = $3 WHERE id = $1 AND latitude IS NULL AND longitude IS NULL', [id, p.lat, p.lon], 1, { keeps: true });
        continue;
      }
      const where = p.cc ? { cc: p.cc, rg: p.rg } : (opts.resolve?.(p.text, p.year) ?? null);
      plan.insert(PLACE_SPEC, { id, name: p.name, normalised_name: normalisePlace(p.name), kind: null, country: where?.cc ?? null, region: where?.cc ? (where.rg ?? null) : null, latitude: p.lat ?? null, longitude: p.lon ?? null, names_then: null, parent_place_id: null });
    }
  }
  const wantOrgs = [...fact.orgs.keys()].filter((id) => !planned.has(id));
  if (wantOrgs.length) {
    const have = opts.knownOrgs ?? new Set((await q.query<{ id: string }>(`SELECT id FROM fh.organization WHERE id IN (${wantOrgs.map((_x, i) => `$${i + 1}`).join(', ')})`, wantOrgs)).map((r) => r.id));
    for (const id of wantOrgs) {
      planned.add(id);
      if (have.has(id)) continue;
      const o = fact.orgs.get(id) as { name: string; kind: string };
      plan.insert(factSpec(FACTS.organization), { id, name: o.name, kind: o.kind, place_id: null, from_year: null, to_year: null, parent_id: null, note: null }, { origin: opts.origin ?? 'site' });
    }
  }
  if (spec.type === 'service') row.name = stored?.row.name ?? row.name ?? (await q.query<{ display_name: string }>('SELECT display_name FROM fh.person WHERE id = $1', [row.person_id]))[0]?.display_name ?? '';

  const extra: Row = { ...(spec.fixed ?? {}) };
  if (opts.importHash !== undefined) extra.import_hash = opts.importHash;
  if (stored) plan.update(table, row, opts.importHash !== undefined && extra.import_hash !== undefined ? { import_hash: extra.import_hash } : {});
  else {
    if (spec.table !== 'event') extra.origin = opts.origin ?? 'site';
    else if (opts.contributedBy) extra.contributed_by = opts.contributedBy;
    if (opts.position !== undefined && spec.table !== 'repository' && spec.table !== 'organization') extra.position = opts.position;
    plan.insert(table, row, extra);
  }
  if (spec.cite) {
    const id = String(row.id);
    const prefix = spec.cite === 'occupation_id' ? 'o' : 'e';
    plan.diff({ table: 'fh.citation', key: ['id'], columns: ['id', 'source_id', spec.cite, 'position'] }, stored ? await citedBy(q, spec, id) : [], fact.src.map((n, i) => ({ id: `${prefix}:${id}:${n}`, source_id: sourceIdOf(n), [spec.cite as string]: id, position: i })));
  }
  const before = stored ? factOut(spec, stored.row, stored.src) : null;
  const after = factOut(spec, row, fact.src);
  if (opts.log !== false) plan.log({ table: spec.table, rowId: factRowId(spec, row), action: opts.action ?? (stored ? 'update' : 'create'), before, after, suggestionId: opts.suggestionId ?? null, reason: opts.reason ?? null, undoes: opts.undoes ?? null, detail: { type: spec.type } });
  return { created: !stored, before, after };
}

/** Plans the removal of one record and what points only at it. */
export function planDeleteFact(plan: Plan, spec: FactSpec, key: Row): void {
  const params = spec.key.map((k) => key[k]);
  if (spec.cite) plan.statement(`DELETE FROM fh.citation WHERE ${spec.cite} = $1`, params, 2);
  if (spec.type === 'service') {
    plan.statement('DELETE FROM fh.service_battle WHERE service_record_id = $1', params, 2);
    plan.statement('DELETE FROM fh.service_record_source WHERE service_record_id = $1', params, 2);
  }
  if (spec.type === 'battle') plan.statement('DELETE FROM fh.service_battle WHERE battle_id = $1', params, 2);
  plan.statement(`DELETE FROM fh.${spec.table} WHERE ${keyWhere(spec)}${spec.only ? ` AND ${spec.only}` : ''}`, params, 1);
}
