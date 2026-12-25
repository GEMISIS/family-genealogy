/**
 * Writing person records: the one path by which the import, an approved suggestion, an
 * administrator's edit and an undo all change people.
 *
 * `planPeople` is given whole records (core/types.ts `Person`), compares each with what the
 * database holds, and plans the row changes: the person row, the parent links whose child the
 * person is, the partnerships the person is in, the timeline events, the citations, and any place
 * that is new. A record that is already as given plans nothing. Each record that does change gets
 * one change-log entry carrying the record before and after, which is what undo writes back.
 */
import type { Person } from '../core/types';
import type { CitationRow, EventRow, LinkRow, PartnershipRow, PersonNameRow, PlaceResolver, SpouseSide } from './records';
import { CITATION_COLUMNS, EVENT_COLUMNS, LINK_COLUMNS, PARTNERSHIP_COLUMNS, PERSON_COLUMNS, PERSON_NAME_COLUMNS, canonical, linkGradeOf, normalisePlace, partnershipIdOf, partnershipRow, personRows, placeIdOf } from './records';
import type { Plan, TableSpec } from './sync';
import { selectIn } from './sync';
import { loadPeopleFull } from './tree-store';
import type { Queryable, Row } from './types';

export const PERSON_SPEC: TableSpec = { table: 'fh.person', key: ['id'], columns: PERSON_COLUMNS };
export const LINK_SPEC: TableSpec = { table: 'fh.parent_link', key: ['child_id', 'parent_id'], columns: LINK_COLUMNS };
export const PARTNERSHIP_SPEC: TableSpec = { table: 'fh.partnership', key: ['id'], columns: PARTNERSHIP_COLUMNS };
export const EVENT_SPEC: TableSpec = { table: 'fh.event', key: ['id'], columns: EVENT_COLUMNS };
export const CITATION_SPEC: TableSpec = { table: 'fh.citation', key: ['id'], columns: CITATION_COLUMNS };
export const PERSON_NAME_SPEC: TableSpec = { table: 'fh.person_name', key: ['id'], columns: PERSON_NAME_COLUMNS };
export const PLACE_SPEC: TableSpec = { table: 'fh.place', key: ['id'], columns: ['id', 'name', 'normalised_name', 'kind', 'country', 'region', 'latitude', 'longitude', 'names_then', 'parent_place_id'] };
export const BRANCH_SPEC: TableSpec = { table: 'fh.branch', key: ['id'], columns: ['id', 'label', 'side', 'summary', 'open_questions', 'rejected_claims', 'position', 'listed'] };

/** A record as it is compared and logged: without what belongs to the picture rows or to the reader. */
export function comparable(p: Person): Person {
  const { media: _media, photo: _photo, overlay: _overlay, ...rest } = p;
  return rest as Person;
}

export interface PlanPeopleOptions {
  /** The change-log action: 'create' / 'update' are chosen per record unless one is given (e.g. 'import', 'undo'). */
  action?: string;
  suggestionId?: string | null;
  reason?: string | null;
  undoes?: string | null;
  resolve?: PlaceResolver;
  /** Import only: the hash of each record as the workspace has it (stored on the row). */
  importHash?: (p: Person) => string;
  /** Import only: where a new person stands in the list. Default: after everyone. */
  position?: (p: Person) => number;
  /** false: plan the rows without change-log entries (the caller writes its own). */
  log?: boolean;
  /** Branch ids the same plan already inserts. */
  plannedBranches?: ReadonlySet<string>;
}

export interface PlanPeopleResult {
  created: string[];
  updated: string[];
  unchanged: string[];
  /** The records as they were (null: new), for the caller's own log entry. */
  before: Map<string, Person | null>;
  /** Ids of the place rows this plan inserts. */
  plannedPlaces: string[];
}

/**
 * Plans writing `people`. Everyone a record refers to (parents, spouses) must exist already or be
 * in the same call. Sources cited must exist or be inserted by the same plan.
 */
export async function planPeople(q: Queryable, plan: Plan, people: readonly Person[], opts: PlanPeopleOptions = {}): Promise<PlanPeopleResult> {
  const result: PlanPeopleResult = { created: [], updated: [], unchanged: [], before: new Map(), plannedPlaces: [] };
  if (!people.length) return result;
  const ids = people.map((p) => p.id);
  const { people: before, rows } = await loadPeopleFull(q, ids);
  const existingRow = new Map(rows.personRows.map((r) => [r.id, r]));

  let nextPosition: number | null = null;
  const positionFor = async (p: Person): Promise<number> => {
    if (opts.position) return opts.position(p);
    if (nextPosition === null) nextPosition = Number((await q.query<{ n: number | null }>('SELECT max(position) AS n FROM fh.person'))[0]?.n ?? -1) + 1;
    return nextPosition++;
  };

  const branchIds = new Set([...(await q.query<{ id: string }>('SELECT id FROM fh.branch')).map((b) => b.id), ...(opts.plannedBranches ?? [])]);
  const wantedLinks: LinkRow[] = [];
  const wantedEvents: EventRow[] = [];
  const wantedCitations: CitationRow[] = [];
  const wantedNames: PersonNameRow[] = [];
  const sides = new Map<string, SpouseSide[]>();
  const places = new Map<string, { name: string; country: string | null; region: string | null }>();
  const changed = new Set<string>();

  for (const p of people) {
    const was = before.get(p.id) ?? null;
    result.before.set(p.id, was);
    const row = existingRow.get(p.id);
    const hash = opts.importHash?.(p);
    if (was && canonical(comparable(was)) === canonical(comparable(p))) {
      result.unchanged.push(p.id);
      if (hash !== undefined && row && row.import_hash !== hash) plan.statement('UPDATE fh.person SET import_hash = $2 WHERE id = $1', [p.id, hash], 1);
      continue;
    }
    changed.add(p.id);
    const parts = personRows(p, opts.resolve);
    if (parts.person.branch_id && !branchIds.has(parts.person.branch_id)) {
      branchIds.add(parts.person.branch_id);
      plan.insert(BRANCH_SPEC, { id: parts.person.branch_id, label: parts.person.branch_id, side: null, summary: null, open_questions: null, rejected_claims: null, position: 1000, listed: false });
    }
    for (const [name, known] of parts.places) {
      const id = placeIdOf(name) as string;
      const have = places.get(id);
      if (!have || (!have.country && known.country)) places.set(id, { name, ...known });
    }
    const extra: Row = hash !== undefined ? { import_hash: hash } : {};
    if (row) {
      // a birth surname an administrator recorded is not part of the record and stays
      plan.update(PERSON_SPEC, { ...parts.person, birth_surname: row.birth_surname ?? null }, extra);
      result.updated.push(p.id);
    } else {
      plan.insert(PERSON_SPEC, parts.person, { ...extra, position: await positionFor(p) });
      result.created.push(p.id);
    }
    wantedLinks.push(...parts.links);
    wantedEvents.push(...parts.events);
    wantedCitations.push(...parts.citations);
    wantedNames.push(...parts.names);
    sides.set(p.id, parts.spouses);
    if (opts.log !== false) {
      plan.log({
        table: 'person',
        rowId: p.id,
        action: opts.action ?? (was ? 'update' : 'create'),
        before: was ? comparable(was) : null,
        after: comparable(p),
        suggestionId: opts.suggestionId ?? null,
        reason: opts.reason ?? null,
        undoes: opts.undoes ?? null,
      });
    }
  }
  if (!changed.size) return result;

  // --- places: only ever added (an administrator may have given an existing one its coordinates) ---
  if (places.size) {
    const have = new Set((await selectIn<{ id: string }>(q, 'SELECT id FROM fh.place', 'id', [...places.keys()])).map((r) => r.id));
    for (const [id, pl] of places) {
      if (have.has(id)) continue;
      result.plannedPlaces.push(id);
      plan.insert(PLACE_SPEC, { id, name: pl.name, normalised_name: normalisePlace(pl.name), kind: null, country: pl.country, region: pl.region, latitude: null, longitude: null, names_then: null, parent_place_id: null });
    }
  }

  // --- other names: the record's own rows follow the record; names added beside it are left alone ---
  plan.diff(PERSON_NAME_SPEC, (rows.names ?? []).filter((n) => changed.has(n.person_id) && n.origin === 'record'), wantedNames);

  // --- parent links ------------------------------------------------------------------------------
  const statusBefore = (childId: string) => linkGradeOf(before.get(childId)?.status);
  const oldLinks = rows.links.filter((l) => changed.has(l.child_id));
  for (const l of oldLinks) {
    if (!wantedLinks.some((w) => w.child_id === l.child_id && w.parent_id === l.parent_id)) {
      plan.statement('DELETE FROM fh.citation WHERE child_id = $1 AND parent_id = $2', [l.child_id, l.parent_id], 2);
    }
  }
  plan.diff(LINK_SPEC, oldLinks, wantedLinks, {
    keep: (old, w) => {
      const o = old as LinkRow;
      const derived = o.is_possible ? 'lead' : o.kind === 'step' ? 'confirmed' : statusBefore(o.child_id);
      // a grade an administrator gave this link stays as long as the link is still the same kind of link
      const sameKind = o.kind === w.kind && o.is_possible === w.is_possible;
      return { ...w, grade: sameKind && o.grade !== derived ? o.grade : w.grade, evidence: o.evidence ?? null };
    },
  });

  // --- partnerships ------------------------------------------------------------------------------
  const oldPartnerships = rows.partnerships.filter((s) => changed.has(s.person_a_id) || changed.has(s.person_b_id));
  const oldById = new Map(oldPartnerships.map((s) => [s.id, s]));
  const wanted = new Map<string, PartnershipRow>();
  const sideOf = (personId: string, otherId: string): SpouseSide | undefined => {
    const mine = sides.get(personId)?.find((s) => s.otherId === otherId);
    if (mine) return mine;
    if (changed.has(personId)) return undefined; // this record was given and does not name the other
    // the other partner's record is not being written: their side is what the row already says
    const old = oldById.get(partnershipIdOf(personId, otherId));
    if (!old) return undefined;
    return old.person_a_id === personId ? { personId, otherId, text: old.text_a, position: old.position_a } : { personId, otherId, text: old.text_b, position: old.position_b };
  };
  for (const [personId, list] of sides) {
    for (const s of list) {
      const id = partnershipIdOf(personId, s.otherId);
      if (wanted.has(id)) continue;
      const other = sideOf(s.otherId, personId) ?? { personId: s.otherId, otherId: personId, text: null, position: await spousePosition(q, s.otherId, sides, rows.partnerships) };
      wanted.set(id, partnershipRow(s, other));
    }
  }
  for (const old of oldPartnerships) {
    if (!wanted.has(old.id)) plan.statement('DELETE FROM fh.citation WHERE partnership_id = $1', [old.id], 2);
  }
  plan.diff(PARTNERSHIP_SPEC, oldPartnerships, [...wanted.values()], {
    keep: (old, w) => {
      const o = old as PartnershipRow;
      const untouched = o.start_date === null && o.start_place === null && o.end_date === null && o.end_reason === null;
      return {
        ...w,
        kind: o.kind,
        grade: o.grade,
        evidence: o.evidence,
        // dates an administrator entered are kept; otherwise they follow the wording
        start_date: untouched ? w.start_date : o.start_date,
        start_year: untouched ? w.start_year : o.start_year,
        start_qualifier: untouched ? w.start_qualifier : (o.start_qualifier ?? null),
        start_year_to: untouched ? w.start_year_to : (o.start_year_to ?? null),
        end_year: o.end_year ?? null,
        end_qualifier: o.end_qualifier ?? null,
        start_place: o.start_place,
        end_date: o.end_date,
        end_reason: o.end_reason,
      };
    },
  });

  // --- events and citations (of the person and of the person's events) -----------------------------
  // what the person added about themselves from their account is theirs: writing the record leaves it alone
  // and so are the milestones recorded beside the record: only its own timeline and homes are rewritten
  const oldEvents = rows.events.filter((e) => changed.has(e.person_id) && (e.origin === 'timeline' || e.origin === 'lived'));
  plan.diff(EVENT_SPEC, oldEvents, wantedEvents, { keep: (old, w) => ({ ...w, end_year: (old as EventRow).end_year ?? w.end_year, year: w.year ?? (old as EventRow).year }) });
  const oldEventIds = new Set(oldEvents.map((e) => e.id));
  const oldCitations = rows.allCitations.filter((c) => (c.person_id !== null && changed.has(String(c.person_id))) || (c.event_id !== null && oldEventIds.has(String(c.event_id))));
  plan.diff(CITATION_SPEC, oldCitations, wantedCitations, { keep: (old, w) => ({ ...w, note: (old as CitationRow).note ?? null }) });
  return result;
}

/** Where a newly named spouse goes in the other partner's own list: after the ones they have. */
async function spousePosition(q: Queryable, personId: string, sides: Map<string, SpouseSide[]>, loaded: readonly PartnershipRow[]): Promise<number> {
  const given = sides.get(personId);
  if (given) return given.length;
  const mine = loaded.filter((s) => s.person_a_id === personId || s.person_b_id === personId);
  if (mine.length) return Math.max(...mine.map((s) => (s.person_a_id === personId ? s.position_a : s.position_b))) + 1;
  const rows = await q.query<{ n: number | string }>('SELECT count(*) AS n FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1', [personId]);
  return Number(rows[0]?.n ?? 0);
}

/**
 * Plans taking a person out of the database altogether: their own rows and every row that points
 * at them. The caller decides whether that is allowed (an account must go first) and what is logged.
 * Returns how many rows of each kind go.
 */
export async function planDeletePerson(q: Queryable, plan: Plan, id: string): Promise<Record<string, number>> {
  const one = async (sql: string): Promise<number> => Number((await q.query<{ n: number | string }>(sql, [id]))[0]?.n ?? 0);
  const counts = {
    citations: await one(
      `SELECT count(*) AS n FROM fh.citation WHERE person_id = $1 OR child_id = $1 OR parent_id = $1
         OR event_id IN (SELECT id FROM fh.event WHERE person_id = $1)
         OR partnership_id IN (SELECT id FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1)`,
    ),
    events: await one('SELECT count(*) AS n FROM fh.event WHERE person_id = $1'),
    links: await one('SELECT count(*) AS n FROM fh.parent_link WHERE child_id = $1 OR parent_id = $1'),
    partnerships: await one('SELECT count(*) AS n FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1'),
    pictures: await one('SELECT count(*) AS n FROM fh.media_person WHERE person_id = $1'),
    chapters: await one('SELECT count(*) AS n FROM fh.story_person WHERE person_id = $1'),
    invites: await one('SELECT count(*) AS n FROM fh.invite WHERE person_id = $1'),
    service: await one('SELECT count(*) AS n FROM fh.service_record WHERE person_id = $1 OR via_person_id = $1'),
    placesToVisit: await one('SELECT count(*) AS n FROM fh.place_to_visit_person WHERE person_id = $1'),
    journeys: await one('SELECT count(*) AS n FROM fh.journey_person WHERE person_id = $1'),
  };
  const run = (sql: string, rows: number) => plan.statement(sql, [id], rows);
  run(
    `DELETE FROM fh.citation WHERE person_id = $1 OR child_id = $1 OR parent_id = $1
       OR event_id IN (SELECT id FROM fh.event WHERE person_id = $1)
       OR partnership_id IN (SELECT id FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1)`,
    counts.citations,
  );
  run('DELETE FROM fh.event WHERE person_id = $1', counts.events);
  run('DELETE FROM fh.parent_link WHERE child_id = $1 OR parent_id = $1', counts.links);
  run('DELETE FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1', counts.partnerships);
  run('DELETE FROM fh.media_person WHERE person_id = $1', counts.pictures);
  run('DELETE FROM fh.story_person WHERE person_id = $1', counts.chapters);
  run('DELETE FROM fh.person_name WHERE person_id = $1', 5);
  run('DELETE FROM fh.service_record_source WHERE service_record_id IN (SELECT id FROM fh.service_record WHERE person_id = $1 OR via_person_id = $1)', counts.service);
  run('DELETE FROM fh.service_record WHERE person_id = $1 OR via_person_id = $1', counts.service);
  run('DELETE FROM fh.place_to_visit_person WHERE person_id = $1', counts.placesToVisit);
  run('DELETE FROM fh.journey_person WHERE person_id = $1', counts.journeys);
  run('UPDATE fh.account SET start_person_id = NULL WHERE start_person_id = $1', 1);
  run('DELETE FROM fh.hidden_field WHERE person_id = $1', 1);
  run('DELETE FROM fh.invite WHERE person_id = $1', counts.invites);
  run('UPDATE fh.person SET relation_via_id = NULL WHERE relation_via_id = $1', 1);
  run('UPDATE fh.parent_link SET via_parent_id = NULL WHERE via_parent_id = $1', 1);
  run('UPDATE fh.suggestion SET person_id = NULL, person_name = NULL WHERE person_id = $1', 1);
  run('DELETE FROM fh.person WHERE id = $1', 1);
  return counts;
}
