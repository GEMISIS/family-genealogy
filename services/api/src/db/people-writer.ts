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
import type { NamePartsIn } from './name-parts';
import { derivedBirthOf, nextParts } from './name-parts';
import { foldTextMarks, reconcileTexts, sameTexts } from './narrative';
import { holdsSearches } from './searches';
import { marksOf, nextMarks } from './site-fields';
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

/** A record as it is compared and logged: without what belongs to the picture rows or to the reader, and the name parts (columns beside the record). */
export function comparable(p: Person): Person {
  const { media: _media, photo: _photo, overlay: _overlay, unconfirmed: _unconfirmed, given: _given, surname: _surname, nickname: _nickname, birthSurname: _birth, birthSurnameDerived: _derived, surnameAtBirth: _atBirth, middle: _middle, middleDerived: _middleRead, birthMiddle: _birthMiddle, birthMiddleDerived: _birthMiddleRead, nameAtBirth: _nameAtBirth, ...rest } = p;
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
  /**
   * Who changes the record on the site, and when: every writer but the import marks the fields it
   * changes (`fh.person.site_fields`, db/site-fields.ts) with this. `keepValues: false` marks without
   * keeping the earlier value (a value removed for good). Without it the marks carry no name or time.
   */
  siteEdit?: { by: string | null; at: string | null; keepValues?: boolean };
  /** Name parts (and a birth surname changing with them) the site gives, by person id (db/name-parts.ts). */
  nameParts?: ReadonlyMap<string, NamePartsIn>;
}

export interface PlanPeopleResult {
  created: string[];
  updated: string[];
  unchanged: string[];
  /** The records as they were (null: new), for the caller's own log entry. */
  before: Map<string, Person | null>;
  /** Ids of the place rows this plan inserts. */
  plannedPlaces: string[];
  /**
   * Rows of the people written that the record does not list (or lists otherwise) and that were
   * left as they are: links and partnerships made on the site (by the import), those the record
   * cannot express (a foster link, a rejected link or partnership; by every writer), citations of
   * sources made on the site (by the import) and citations of one field of a person (by every writer).
   */
  kept: { links: number; partnerships: number; citations: number };
}

/** A link the person record has no way to say: it is never rewritten from a record. */
export const inexpressibleLink = (l: { kind: string; grade: string }): boolean => l.kind === 'foster' || l.grade === 'rejected';
/** A partnership the person record has no way to say (a rejected one is left out of the record). */
export const inexpressiblePartnership = (s: { grade: string }): boolean => s.grade === 'rejected';

/**
 * Plans writing `people`. Everyone a record refers to (parents, spouses) must exist already or be
 * in the same call. Sources cited must exist or be inserted by the same plan.
 *
 * What the site made stays (docs/spec.md, "The import and what was changed on the site"):
 *  - every writer but the import marks the fields it changes (`siteEdit`) and gives the links and
 *    partnerships it makes or changes `origin = 'site'`;
 *  - the import leaves alone links and partnerships of origin 'site' and citations of sources the
 *    site made (`fh.source.import_hash` null);
 *  - no writer deletes or rewrites a row the record cannot express (a foster link, anything graded
 *    rejected) or a citation of one field (`citation.field`).
 */
export async function planPeople(q: Queryable, plan: Plan, people: readonly Person[], opts: PlanPeopleOptions = {}): Promise<PlanPeopleResult> {
  const result: PlanPeopleResult = { created: [], updated: [], unchanged: [], before: new Map(), plannedPlaces: [], kept: { links: 0, partnerships: 0, citations: 0 } };
  if (!people.length) return result;
  const isImport = opts.action === 'import';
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
    // the summary, the paragraphs and the one document they are the old form of (db/narrative.ts)
    if (!isImport) reconcileTexts(was, p);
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
      // the fields changed on the site are marked, so that the import keeps them (db/site-fields.ts)
      const stored = marksOf(row.site_fields);
      const by = { at: opts.siteEdit?.at ?? null, by: opts.siteEdit?.by ?? null, keepValues: opts.siteEdit?.keepValues };
      const marked = !isImport && was ? foldTextMarks(stored, nextMarks(stored, comparable(was), comparable(p), by), was, p, by) : stored;
      // the name's parts: those set on the site stay, until the site itself changes the name (db/name-parts.ts)
      const given = opts.nameParts?.get(p.id);
      const birthSurname = given?.birthSurname !== undefined ? given.birthSurname : (row.birth_surname ?? null);
      const derivedBirth = given ? await derivedBirthOf(q, p.id, { display_name: p.name, birth_surname: birthSurname, site_fields: null }) : null;
      const named = nextParts({ name: p.name, birthSurname, derivedBirth, row, marks: marked, set: given?.set, keepMarks: isImport || row.display_name === p.name, recordSuffix: typeof p.suffix === 'string' ? p.suffix : null, by: opts.siteEdit?.by ?? null, at: opts.siteEdit?.at ?? null });
      if (canonical(named.marks) !== canonical(stored)) extra.site_fields = Object.keys(named.marks).length ? named.marks : null;
      // a birth surname recorded on the site is not part of the record and stays
      // a write on the site that leaves the story alone leaves its column as it is
      const story = !isImport && was && sameTexts(was, p) ? { narrative: row.narrative ?? null } : {};
      plan.update(PERSON_SPEC, { ...parts.person, ...named.columns, ...story, birth_surname: row.birth_surname ?? null }, extra);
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
  // what a writer on the site makes or changes is the site's: the import leaves it alone from then on
  const siteOrigin: Row | undefined = isImport ? undefined : { origin: 'site' };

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
  const linkKey = (l: { child_id: string; parent_id: string }) => `${l.child_id}\u0001${l.parent_id}`;
  const statusBefore = (childId: string) => linkGradeOf(before.get(childId)?.status);
  const leaveLink = (l: LinkRow) => inexpressibleLink(l) || (isImport && l.origin === 'site');
  const allOldLinks = rows.links.filter((l) => changed.has(l.child_id));
  const keptLinks = allOldLinks.filter(leaveLink);
  const keptLinkKeys = new Set(keptLinks.map(linkKey));
  const wantedLinkKeys = new Set(wantedLinks.map(linkKey));
  result.kept.links = keptLinks.filter((l) => l.origin === 'site' || !wantedLinkKeys.has(linkKey(l))).length;
  const oldLinks = allOldLinks.filter((l) => !leaveLink(l));
  for (const l of oldLinks) {
    if (!wantedLinkKeys.has(linkKey(l))) {
      plan.statement('DELETE FROM fh.citation WHERE child_id = $1 AND parent_id = $2', [l.child_id, l.parent_id], 2);
    }
  }
  plan.diff(LINK_SPEC, oldLinks, wantedLinks.filter((w) => !keptLinkKeys.has(linkKey(w))), {
    keep: (old, w) => {
      const o = old as LinkRow;
      const derived = o.is_possible ? 'lead' : o.kind === 'step' ? 'confirmed' : statusBefore(o.child_id);
      // a grade an administrator gave this link stays as long as the link is still the same kind of link
      const sameKind = o.kind === w.kind && o.is_possible === w.is_possible;
      return { ...w, grade: sameKind && o.grade !== derived ? o.grade : w.grade, evidence: o.evidence ?? null };
    },
    extra: siteOrigin,
  });

  // --- partnerships ------------------------------------------------------------------------------
  const leavePartnership = (s: PartnershipRow) => inexpressiblePartnership(s) || (isImport && s.origin === 'site');
  const allOldPartnerships = rows.partnerships.filter((s) => changed.has(s.person_a_id) || changed.has(s.person_b_id));
  const keptPartnerships = new Set(allOldPartnerships.filter(leavePartnership).map((s) => s.id));
  const oldPartnerships = allOldPartnerships.filter((s) => !keptPartnerships.has(s.id));
  const oldById = new Map(allOldPartnerships.map((s) => [s.id, s]));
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
  result.kept.partnerships = [...keptPartnerships].filter((id) => oldById.get(id)?.origin === 'site' || !wanted.has(id)).length;
  for (const id of keptPartnerships) wanted.delete(id);
  for (const old of oldPartnerships) {
    if (!wanted.has(old.id)) plan.statement('DELETE FROM fh.citation WHERE partnership_id = $1', [old.id], 2);
  }
  plan.diff(PARTNERSHIP_SPEC, oldPartnerships, [...wanted.values()], {
    keep: (old, w) => {
      const o = old as PartnershipRow;
      const untouched = o.start_date === null && o.start_place === null && o.end_date === null && o.end_reason === null && (o.end_place ?? null) === null;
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
        end_place: o.end_place ?? null,
      };
    },
    extra: siteOrigin,
  });

  // --- events and citations (of the person and of the person's events) -----------------------------
  // what the person added about themselves from their account is theirs: writing the record leaves it alone
  // and so are the milestones recorded beside the record: only its own timeline and homes are rewritten
  const oldEvents = rows.events.filter((e) => changed.has(e.person_id) && (e.origin === 'timeline' || e.origin === 'lived'));
  // (a year given to a line on the site stays with its words: the row of a line taken out may hold the next one now)
  const sameLine = (a: Row, b: Row) => (['date_text', 'text', 'place_text'] as const).every((k) => (a[k] ?? null) === (b[k] ?? null));
  plan.diff(EVENT_SPEC, oldEvents, wantedEvents, { keep: (old, w) => (sameLine(old, w) ? { ...w, end_year: (old as EventRow).end_year ?? w.end_year, year: w.year ?? (old as EventRow).year } : w) });
  planHiddenLines(plan, oldEvents, wantedEvents);
  const oldEventIds = new Set(oldEvents.map((e) => e.id));
  const allOldCitations = rows.allCitations.filter((c) => (c.person_id !== null && changed.has(String(c.person_id))) || (c.event_id !== null && oldEventIds.has(String(c.event_id))));
  // the sources the site made (the import did not bring them): their citations are not the import's to remove
  const siteSources = isImport ? await siteMadeSources(q, allOldCitations.map((c) => String(c.source_id))) : new Set<string>();
  const leaveCitation = (c: Row) => (c.field !== null && c.field !== undefined) || (isImport && c.person_id !== null && siteSources.has(String(c.source_id)));
  const keptCitations = allOldCitations.filter(leaveCitation);
  const oldCitations = allOldCitations.filter((c) => !leaveCitation(c));
  result.kept.citations = keptCitations.filter((c) => c.field === null || c.field === undefined).length;
  // A person's citation keeps its row (and its note) while it cites the same source; one that is new
  // gets an id no other row of the person has.
  const kept = new Set(keptCitations.filter((c) => c.field === null || c.field === undefined).map((c) => `${String(c.person_id)}\u0001${String(c.source_id)}`));
  const keptIds = new Set(keptCitations.map((c) => String(c.id)));
  const reusable = new Map<string, string>();
  for (const c of oldCitations) if (c.person_id !== null) reusable.set(`${String(c.person_id)}\u0001${String(c.source_id)}`, String(c.id));
  const usedIds = new Set<string>();
  const citationIds: (string | null)[] = wantedCitations.map((w) => {
    if (w.person_id === null) return w.id;
    const pair = `${w.person_id}\u0001${w.source_id}`;
    if (kept.has(pair)) return null;
    const id = reusable.get(pair);
    if (id === undefined || usedIds.has(id)) return '';
    usedIds.add(id);
    return id;
  });
  const finalCitations: CitationRow[] = [];
  wantedCitations.forEach((w, i) => {
    let id = citationIds[i];
    if (id === null) return;
    if (id === '') {
      id = w.id;
      for (let n = 1; keptIds.has(id) || usedIds.has(id); n++) id = `${w.id}~${n}`;
      usedIds.add(id);
    }
    finalCitations.push({ ...w, id });
  });
  plan.diff(CITATION_SPEC, oldCitations, finalCitations, { keep: (old, w) => ({ ...w, note: (old as CitationRow).note ?? null }) });
  return result;
}

/**
 * A line of the timeline or of the homes is known by its place in the list (`gus:t2`), so when the list changes
 * a hidden one has another id. The mark follows its words; a line whose words were changed is still the one it
 * was where the new line has its date, or stands in its place.
 */
function planHiddenLines(plan: Plan, old: readonly EventRow[], wanted: readonly EventRow[]): void {
  const hidden = old.filter((e) => e.hidden_at !== null && e.hidden_at !== undefined);
  if (!hidden.length) return;
  const list = (e: EventRow) => `${e.person_id}|${e.origin}`;
  const words = (e: EventRow) => canonical([list(e), e.date_text ?? null, e.text ?? null, e.place_text ?? null]);
  const had = new Set(old.map(words));
  const now = new Map<string, EventRow>();
  const take = (h: EventRow, match: (w: EventRow) => boolean): boolean => {
    const w = wanted.find((x) => list(x) === list(h) && !now.has(x.id) && match(x));
    if (w) now.set(w.id, h);
    return !!w;
  };
  for (const h of hidden) take(h, (w) => words(w) === words(h)) || take(h, (w) => !had.has(words(w)) && !!h.date_text && w.date_text === h.date_text) || take(h, (w) => !had.has(words(w)) && w.id === h.id);
  const mark = (id: string, h: EventRow | null) => plan.statement('UPDATE fh.event SET hidden_at = $2, hidden_by = $3 WHERE id = $1', [id, h?.hidden_at ?? null, h?.hidden_by ?? null], 1, { keeps: true });
  for (const h of hidden) if (!now.has(h.id) && wanted.some((w) => w.id === h.id)) mark(h.id, null);
  for (const [id, h] of now) if (id !== h.id) mark(id, h);
}

/** Which of these sources the site made (the import never wrote them: no import hash). */
async function siteMadeSources(q: Queryable, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  return new Set((await selectIn<{ id: string }>(q, 'SELECT id FROM fh.source', 'id', ids, 'AND import_hash IS NULL')).map((r) => r.id));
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
  // what is kept about them beside the record: work, rival values, ties, their end-of-line file
  run('DELETE FROM fh.citation WHERE occupation_id IN (SELECT id FROM fh.occupation WHERE person_id = $1)', 5);
  run('DELETE FROM fh.occupation WHERE person_id = $1', 5);
  run("DELETE FROM fh.alternate_fact WHERE subject_table = 'person' AND subject_id = $1", 5);
  run('DELETE FROM fh.association WHERE person_a_id = $1 OR person_b_id = $1', 5);
  run("DELETE FROM fh.document WHERE kind IN ('wall', 'unconfirmed') AND id = $1", 2);
  run('DELETE FROM fh.contribution WHERE person_id = $1', 1);
  // a record of someone enslaved is that individual's: it stays, without the person who goes
  for (const c of ['held_by_person_id', 'received_by_person_id', 'linked_person_id']) run(`UPDATE fh.enslaved_record SET ${c} = NULL WHERE ${c} = $1`, 2);
  run('DELETE FROM fh.service_battle WHERE service_record_id IN (SELECT id FROM fh.service_record WHERE person_id = $1 OR via_person_id = $1)', counts.service);
  run('DELETE FROM fh.service_record_source WHERE service_record_id IN (SELECT id FROM fh.service_record WHERE person_id = $1 OR via_person_id = $1)', counts.service);
  run('DELETE FROM fh.service_record WHERE person_id = $1 OR via_person_id = $1', counts.service);
  run('DELETE FROM fh.place_to_visit_person WHERE person_id = $1', counts.placesToVisit);
  run('DELETE FROM fh.journey_person WHERE person_id = $1', counts.journeys);
  run('UPDATE fh.account SET start_person_id = NULL WHERE start_person_id = $1', 1);
  run('DELETE FROM fh.hidden_field WHERE person_id = $1', 1);
  if (await holdsSearches(q)) run('DELETE FROM fh.record_search WHERE person_id = $1', 1);
  run('DELETE FROM fh.invite WHERE person_id = $1', counts.invites);
  run('UPDATE fh.person SET relation_via_id = NULL WHERE relation_via_id = $1', 1);
  // a step-parent the research has by a marriage to them is one no more; one recorded on the site stays, without the marriage
  run("DELETE FROM fh.citation WHERE EXISTS (SELECT 1 FROM fh.parent_link l WHERE l.child_id = fh.citation.child_id AND l.parent_id = fh.citation.parent_id AND l.via_parent_id = $1 AND l.kind = 'step' AND (l.origin IS NULL OR l.origin <> 'site'))", 1);
  run("DELETE FROM fh.parent_link WHERE via_parent_id = $1 AND kind = 'step' AND (origin IS NULL OR origin <> 'site')", 1);
  run('UPDATE fh.parent_link SET via_parent_id = NULL WHERE via_parent_id = $1', 1);
  run('UPDATE fh.suggestion SET person_id = NULL, person_name = NULL WHERE person_id = $1', 1);
  run('DELETE FROM fh.person WHERE id = $1', 1);
  return counts;
}
