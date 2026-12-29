/**
 * Loading a built research workspace into the database: `<workspace>/site/data/*.json` and
 * `<workspace>/api-data/copies.json`, as tools/build writes them.
 *
 * The import is idempotent and never destructive to work done on the site:
 *  - every record carries the hash of what the workspace said about it (`import_hash`); a record
 *    whose hash has not changed is not looked at again, so running the import twice changes
 *    nothing, and an administrator's later edits to an unchanged record stay;
 *  - a record the workspace has changed is updated in place and logged in `change_log` as an
 *    import, with the record before and after;
 *  - nothing is deleted because the workspace no longer has it, except notebook pages (tasks, ends
 *    of line), which belong to the research. People missing from the workspace are only reported;
 *  - a chapter whose file has another `slug` now and says where it was (`was`) is the same story at
 *    another address: it is moved before anything else is looked at (db/story-moves.ts).
 *
 * Rows go in under Aurora DSQL's limits: db/sync.ts cuts the plan into transactions of at most
 * `TX_MAX_ROWS` rows. What an administrator hid stays hidden and what they removed for good stays away,
 * whatever the workspace still says (db/hidden.ts). Places are de-duplicated by normalised name and get no coordinates here.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convertLegacyBody, storyRefs } from '../core/blocks';
import { blocksToStoryMd, storyMdRefs } from '../core/story-md';
import { composeNarrative } from '../core/narrative';
import type { JourneyContext } from '../core/journeys';
import { JourneyError, validateJourney } from '../core/journeys';
import { JOURNEY_VISIT_SPEC, loadJourneyRecords, planJourney } from './journey-writer';
import { placeWritten } from '../core/washington';
import type { ActionsData, Media, Meta, Person, RawData, Source, SourceCopies, Story, VisitEntry, WallsData } from '../core/types';
import { PLACE_TO_VISIT_COLUMNS, PLACE_TO_VISIT_PERSON_SPEC, PLACE_TO_VISIT_SPEC, regionGroupParts, sourceAccess, visitPlaceNames, visitRows } from './notebooks';
import type { StructuredReport } from './structured';
import { planStructured } from './structured';
import { importedStory, isTextMark, planNarrativeSweep, storyEdited } from './narrative';
import { isPartMark, planPartsSweep } from './name-parts';
import { BRANCH_SPEC, PLACE_SPEC, comparable, planPeople } from './people-writer';
import { planFact, readFact } from './facts';
import { hides, removedForGood } from './hidden';
import type { SiteMarks } from './site-fields';
import { ALTERNATE_FIELD, fieldValue, marksOf, sameValue, setFieldValue } from './site-fields';
import { loadPeopleFull } from './tree-store';
import type { MediaPersonRow, PlaceResolver, SourceFileRow } from './records';
import { MEDIA_COLUMNS, MEDIA_PERSON_COLUMNS, SOURCE_COLUMNS, SOURCE_FILE_COLUMNS, STORY_COLUMNS, canonical, copyRows, hashOf, mediaRows, normalisePlace, placeIdOf, sourceIdOf, sourceRow, storyRow, tidyPlaceName } from './records';
import { numberedMedia } from './removed-files';
import { RETIRED_BY, editedOnSite, placeStories } from './story-moves';
import { STORY_PERSON_SPEC, STORY_PLACE_SPEC, STORY_SPEC, placeRowOf, storedMarkdown, storyLinkRows } from './story-writer';
import type { Actor, ApplyResult, TableSpec } from './sync';
import { Plan, selectIn } from './sync';
import type { Db, Row } from './types';

export const SOURCE_SPEC: TableSpec = { table: 'fh.source', key: ['id'], columns: SOURCE_COLUMNS };
export const SOURCE_FILE_SPEC: TableSpec = { table: 'fh.source_file', key: ['id'], columns: SOURCE_FILE_COLUMNS };
export const MEDIA_SPEC: TableSpec = { table: 'fh.media', key: ['id'], columns: MEDIA_COLUMNS };
export const MEDIA_PERSON_SPEC: TableSpec = { table: 'fh.media_person', key: ['media_id', 'person_id'], columns: MEDIA_PERSON_COLUMNS };
export { STORY_PERSON_SPEC, STORY_PLACE_SPEC, STORY_SPEC };
export const DOCUMENT_SPEC: TableSpec = { table: 'fh.document', key: ['kind', 'id'], columns: ['kind', 'id', 'body'] };

/** Sources that exist only in the journeys file are numbered above this. */
export const JOURNEY_SOURCE_BASE = 100_000;

export const IMPORT_ACTOR: Actor = { accountId: null, kind: 'import', label: 'import' };

/** Reads the built data of a workspace. Throws when the five required files are not there. */
export function readWorkspace(dir: string, dataDir?: string): RawData {
  const data = dataDir ?? join(dir, 'site', 'data');
  const read = <T>(path: string, required: boolean): T | null => {
    if (!existsSync(path)) {
      if (required) throw new Error(`Not a built workspace: ${path} is missing. Run the data build first.`);
      return null;
    }
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  };
  return {
    meta: read<Meta>(join(data, 'meta.json'), true) as Meta,
    people: read<Person[]>(join(data, 'people.json'), true) as Person[],
    sources: read<Source[]>(join(data, 'sources.json'), true) as Source[],
    media: read<Media[]>(join(data, 'media.json'), true) as Media[],
    stories: read<Story[]>(join(data, 'stories.json'), true) as Story[],
    service: read(join(data, 'service.json'), false),
    visit: read(join(data, 'visit.json'), false),
    actions: read<ActionsData>(join(data, 'actions.json'), false),
    walls: read<WallsData>(join(data, 'walls.json'), false),
    copies: read<SourceCopies>(join(dir, 'api-data', 'copies.json'), false),
    // journeys are read from the research itself: the supplement, or the file the static build passes through
    journeys: read<unknown>(join(dir, 'research', '_supplements', 'journeys.json'), false) ?? read<unknown>(join(dir, 'research', '_journeys.json'), false),
    structured: read<unknown>(join(dir, 'research', '_supplements', 'structured.json'), false),
  };
}

export interface ImportOptions {
  nowMs: number;
  /** Places the death, burial and home texts (the research tools' resolver). Without it only birthplaces carry a country. */
  resolve?: PlaceResolver;
  /** Plan and report only. */
  dryRun?: boolean;
  /** Byte size and checksum of a saved copy, when the archive is on this machine. */
  fileFacts?: (key: string) => { bytes: number; sha256: string } | null;
  actor?: Actor;
}

export interface ImportReport {
  people: { created: number; updated: number; unchanged: number; total: number };
  sources: { created: number; updated: number; unchanged: number; total: number };
  media: { created: number; updated: number; unchanged: number; total: number };
  /** `removed`: chapters the research no longer has, taken off the site (hidden, not deleted). `moved`: chapters given the new address their file has (counted as changed or unchanged too). */
  stories: { created: number; updated: number; unchanged: number; total: number; removed: number; moved: number };
  /** Service records and places to visit: rows of their own; `removed` are those the research no longer lists. */
  service: { created: number; updated: number; unchanged: number; total: number; removed: number };
  /** The structured file: its sections, and the battles, conflicts and sides the family's own research adds to the seed's. */
  structured: StructuredReport;
  visit: { created: number; updated: number; unchanged: number; total: number; removed: number };
  /** Journeys from the research's journeys file. `sources`: sources the file gives that the built record does not have (added). */
  journeys: { created: number; updated: number; unchanged: number; total: number; sources: number };
  documents: { created: number; updated: number; removed: number; total: number };
  /** Rows per table the import adds, changes and removes. */
  tables: Record<string, { insert: number; update: number; delete: number }>;
  /** Picture records stored under `<id>--<n>` because the workspace lists their id more than once (the build should not). */
  duplicateMedia: number;
  /** Place rows the database held whose name was put right by the place-name rule (`tidyPlaceName`). */
  placesTidied: number;
  /** Rows whose name parts were filled or put right, beside the people created or updated. */
  namePartsFilled: number;
  /** Rows whose narrative column was filled, beside the people created or updated (the first run after migration 010). */
  narrativesFilled: number;
  /** Chapters whose markdown document was filled from their blocks, beside those created or updated (the first run after migration 013). */
  storiesFilled: number;
  /** People the database has and this workspace does not (left alone). */
  notInWorkspace: string[];
  /** References the workspace makes to things it does not have (left out). */
  skipped: string[];
  /**
   * What was changed on the site and stayed, though the workspace has changed these people: people and
   * fields kept as the site has them, links, partnerships and citations made on the site (or that the
   * record cannot express) left alone, and rival values recorded where the research now says something else.
   * `chapters`: chapters changed on the site whose new research text is kept beside them (fh.story.body_md_research).
   */
  siteKept: { people: number; fields: number; links: number; partnerships: number; citations: number; alternates: number; chapters: number };
  applied: ApplyResult | null;
}

interface Tally {
  created: number;
  updated: number;
  unchanged: number;
  total: number;
}

const tally = (total: number): Tally => ({ created: 0, updated: 0, unchanged: 0, total });

export async function importWorkspace(db: Db, ws: RawData, opts: ImportOptions): Promise<ImportReport> {
  const plan = new Plan();
  const skipped: string[] = [];
  // what an administrator removed for good does not come back with the files that still have it (each is a line of the report)
  const removed = await removedForGood(db);
  const stays = (gone: ReadonlySet<string>, what: string) => (x: { id: string }): boolean => {
    if (gone.has(x.id)) skipped.push(`${what} ${x.id}: removed for good on the site; left out`);
    return !gone.has(x.id);
  };
  const people = (Array.isArray(ws.people) ? ws.people : []).filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string').filter(stays(removed.people, 'person'));
  const sources = (Array.isArray(ws.sources) ? ws.sources : []).filter((s) => s && typeof s.n === 'number' && Number.isInteger(s.n));
  // (a guard: the build makes picture ids unique, tools/photos.ts `uniqueMediaIds`, so none should be numbered; the research is told)
  const numbered = numberedMedia(ws.media);
  const duplicateMedia = numbered.again.length;
  for (const { id, n } of numbered.again) skipped.push(`picture ${id}: the workspace lists this id ${n} times; record ${n} is stored as ${id}--${n}`);
  const media = numbered.media.filter(stays(removed.media, 'picture'));
  // the chapters under the addresses they have on the site: those that move are moved here, before anything else is read
  const placed = await placeStories(db, (Array.isArray(ws.stories) ? ws.stories : []).filter((s) => s && typeof s.slug === 'string'), { nowMs: opts.nowMs, actor: opts.actor ?? IMPORT_ACTOR, dryRun: opts.dryRun === true, skipped });
  const stories = placed.stories;
  const copies: SourceCopies = ws.copies && typeof ws.copies === 'object' ? ws.copies : {};
  const personIds = new Set(people.map((p) => p.id));
  const sourceNumbers = new Set(sources.map((s) => s.n));

  // --- branches ------------------------------------------------------------------------------------
  const branchRows = (Array.isArray(ws.meta?.branches) ? ws.meta.branches : [])
    .filter((b) => b && typeof b.id === 'string')
    .map((b, i) => ({ id: b.id, label: typeof b.label === 'string' ? b.label : b.id, side: b.side ?? null, summary: b.summary ?? null, open_questions: Array.isArray(b.open) ? b.open : null, rejected_claims: Array.isArray(b.rejected) ? b.rejected : null, position: i, listed: true }));
  const haveBranches = await db.query<Row>('SELECT id, label, side, summary, open_questions, rejected_claims, position, listed FROM fh.branch');
  plan.diff(BRANCH_SPEC, haveBranches, branchRows, { noDelete: true });
  const branchIds = new Set([...haveBranches.map((b) => String(b.id)), ...branchRows.map((b) => b.id)]);

  // --- the names of the places the database already holds ---------------------------------------------
  // A name read before the place-name rule was tidied (a space left before a comma, the last full stop
  // of initials lost) is put right, as the rule now reads it; the row's id (from the normalised name)
  // does not change, and nothing else of it does. (One whose id would change too, a state written in full,
  // is left as it is: scripts/say-washington.ts moves such a row with everything that points at it.)
  let placesTidied = 0;
  for (const row of await db.query<Row>(`SELECT ${PLACE_SPEC.columns.join(', ')} FROM fh.place`)) {
    const name = typeof row.name === 'string' ? row.name : '';
    const tidy = tidyPlaceName(name);
    if (!name || tidy === name || normalisePlace(tidy) !== row.normalised_name) continue;
    plan.update(PLACE_SPEC, { ...row, name: tidy });
    placesTidied++;
  }

  // --- sources and their saved copies ----------------------------------------------------------------
  const sourceTally = tally(sources.length);
  const haveSources = new Map((await db.query<{ id: string; import_hash: string | null }>('SELECT id, import_hash FROM fh.source')).map((r) => [r.id, r.import_hash]));
  const changedSources: Source[] = [];
  const sourceHash = (s: Source) => hashOf({ s, copies: copies[String(s.n)] ?? null });
  const filesOf = (s: Source): SourceFileRow[] =>
    copyRows(s.n, copies[String(s.n)]).filter((f) => !removed.files.has(f.id)).map((f) => {
      const facts = opts.fileFacts?.(f.s3_key);
      return facts ? { ...f, bytes: facts.bytes, sha256: facts.sha256 } : f;
    });
  sources.forEach((s, i) => {
    const id = sourceIdOf(s.n);
    const hash = sourceHash(s);
    if (!haveSources.has(id)) {
      // how it can be reached and what was read of it, as far as the research says; set once, an administrator's to change after
      plan.insert(SOURCE_SPEC, sourceRow(s, (b) => branchIds.has(b)), { import_hash: hash, position: i, ...sourceAccess(s) });
      for (const f of filesOf(s)) plan.insert(SOURCE_FILE_SPEC, f);
      plan.log({ table: 'source', rowId: id, action: 'import', before: null, after: s });
      sourceTally.created++;
    } else if (haveSources.get(id) !== hash) {
      changedSources.push(s);
    } else sourceTally.unchanged++;
  });
  if (changedSources.length) {
    const ids = changedSources.map((s) => sourceIdOf(s.n));
    const rows = new Map((await selectIn<Row>(db, `SELECT ${SOURCE_COLUMNS.join(', ')} FROM fh.source`, 'id', ids)).map((r) => [String(r.id), r]));
    // only the saved copies the import itself put there are compared: scans added on the site stay
    const files = await selectIn<Row>(db, `SELECT ${SOURCE_FILE_COLUMNS.join(', ')} FROM fh.source_file`, 'source_id', ids, "AND added_by = 'import'");
    for (const s of changedSources) {
      const id = sourceIdOf(s.n);
      plan.update(SOURCE_SPEC, sourceRow(s, (b) => branchIds.has(b)), { import_hash: sourceHash(s) });
      plan.diff(SOURCE_FILE_SPEC, files.filter((f) => f.source_id === id), filesOf(s), {
        keep: (old, w) => ({ ...w, bytes: w.bytes ?? old.bytes ?? null, sha256: w.sha256 ?? old.sha256 ?? null }),
      });
      plan.log({ table: 'source', rowId: id, action: 'import', before: rows.get(id) ?? null, after: s });
      sourceTally.updated++;
    }
  }

  // --- people ------------------------------------------------------------------------------------------
  const peopleTally = tally(people.length);
  const havePeople = new Map((await db.query<{ id: string; import_hash: string | null }>('SELECT id, import_hash FROM fh.person')).map((r) => [r.id, r.import_hash]));
  const clean = (p: Person): Person => {
    // a record may not point at people or sources the workspace does not have
    const known = (id: unknown): id is string => typeof id === 'string' && personIds.has(id);
    const cited = (n: unknown): n is number => typeof n === 'number' && (sourceNumbers.has(n) || haveSources.has(sourceIdOf(n)));
    // (partners removed for good are removed from both sides)
    const out: Person = { ...p, parents: (p.parents ?? []).filter(known), spouses: (p.spouses ?? []).filter((s) => s && known(s.id) && !hides(removed.fields, p.id, 'spouses') && !hides(removed.fields, s.id, 'spouses')), src: (p.src ?? []).filter(cited) };
    // places as the site writes them
    for (const k of ['born', 'died', 'buried'] as const) {
      const at = p[k] as { p?: string; cc?: string; rg?: string } | undefined;
      if (at && typeof at.p === 'string') Object.assign(out, { [k]: { ...at, p: placeWritten(at.p, at.cc, at.rg) } });
    }
    if (typeof p.lived === 'string') out.lived = placeWritten(p.lived);
    if (p.leadParents) out.leadParents = p.leadParents.filter(known);
    if (p.adoptive) out.adoptive = p.adoptive.filter(known);
    // (a step-parent by a marriage, or to a parent, that was removed for good is none)
    const gone = (via: string | undefined, s: string) => !!via && (removed.people.has(via) || hides(removed.fields, p.id, 'parents') || hides(removed.fields, via, 'spouses') || hides(removed.fields, s, 'spouses'));
    if (p.steps) out.steps = p.steps.filter((s) => s && known(s.id) && !gone(s.via, s.id));
    const wed = (p.spouses ?? []).some((s) => s && s.id === p.relVia) && (hides(removed.fields, p.id, 'spouses') || hides(removed.fields, p.relVia, 'spouses'));
    if (p.relVia && (removed.people.has(p.relVia) || wed)) delete out.relVia;
    if (p.timeline) out.timeline = p.timeline.map((t) => ({ ...t, s: (t.s ?? []).filter(cited) }));
    const dropped = (p.parents ?? []).length - out.parents.length + ((p.spouses ?? []).length - out.spouses.length) + ((p.src ?? []).length - out.src.length);
    if (dropped) skipped.push(`person ${p.id}: ${dropped} reference(s) to people or sources the workspace does not have`);
    return out;
  };
  // the document is composed from the research's summary and biography, so it says nothing the hash does not
  const personHash = (p: Person) => {
    const { narrative: _composed, ...rest } = comparable(p);
    return hashOf(rest);
  };
  const position = new Map(people.map((p, i) => [p.id, i]));
  // the hash is of the record as the workspace has it, whatever the site keeps of the database's
  const hashes = new Map<string, string>();
  const changedPeople = people.map(clean).filter((p) => {
    const hash = personHash(p);
    hashes.set(p.id, hash);
    return havePeople.get(p.id) !== hash;
  });
  // What was changed on the site stays: each field marked on the row is taken from the database.
  // Where the research now says something else again, that is kept beside it as a rival value.
  const siteKept = { people: 0, fields: 0, links: 0, partnerships: 0, citations: 0, alternates: 0, chapters: 0 };
  const marked = changedPeople.length ? await selectIn<{ id: string; site_fields: unknown; narrative: unknown; narrative_research: unknown }>(db, 'SELECT id, site_fields, narrative, narrative_research FROM fh.person', 'id', changedPeople.map((p) => p.id), 'AND site_fields IS NOT NULL') : [];
  const marksById = new Map(marked.map((r) => [r.id, marksOf(r.site_fields)]).filter(([, m]) => Object.keys(m as SiteMarks).length) as [string, SiteMarks][]);
  const stored = marksById.size ? (await loadPeopleFull(db, [...marksById.keys()])).people : new Map<string, Person>();
  const alternates: { personId: string; key: string; research: unknown; site: unknown }[] = [];
  const storyRows = new Map(marked.map((r) => [r.id, r]));
  const candidates = changedPeople.map((sent) => {
    // a field removed for good is left out of what the research says; what the site has said since is marked, and kept below
    const given: Person = { ...sent };
    for (const f of removed.fields.get(sent.id) ?? []) {
      if (f === 'parents' || f === 'spouses' || f === 'src') given[f] = [];
      else delete (given as unknown as Record<string, unknown>)[f];
    }
    const narrative = composeNarrative(given.summary, given.bio);
    const p: Person = { ...given };
    if (narrative) p.narrative = narrative;
    else delete p.narrative;
    const marks = marksById.get(p.id);
    const current = stored.get(p.id);
    if (!marks || !current) return p;
    const merged = structuredClone(p);
    let kept = 0;
    for (const [key, mark] of Object.entries(marks)) {
      // name parts are columns beside the record: its writer keeps them
      if (isPartMark(key) || isTextMark(key)) continue;
      const research = fieldValue(p, key);
      const site = fieldValue(current, key);
      if (!sameValue(research, site)) kept++;
      setFieldValue(merged, key, site);
      // the research has moved on from what the site replaced, and differs from the site's value
      if ('was' in mark && research !== undefined && !sameValue(research, mark.was) && !sameValue(research, site)) alternates.push({ personId: p.id, key, research, site });
    }
    // the story is one document: the site's stays, and the research's new one is kept beside it
    if (storyEdited(marks)) {
      const row = storyRows.get(p.id);
      const story = importedStory(p, current, marks, row?.narrative);
      for (const k of ['summary', 'bio', 'narrative'] as const) delete merged[k];
      Object.assign(merged, story.texts);
      kept += story.kept;
      for (const a of story.alternates) alternates.push({ personId: p.id, ...a });
      if (story.rival !== (row?.narrative_research ?? null)) plan.statement('UPDATE fh.person SET narrative_research = $2 WHERE id = $1', [p.id, story.rival], 1);
    }
    if (kept) {
      siteKept.people++;
      siteKept.fields += kept;
    }
    return merged;
  });
  const written = await planPeople(db, plan, candidates, { action: 'import', importHash: (p) => hashes.get(p.id) ?? personHash(p), position: (p) => position.get(p.id) ?? 0, resolve: opts.resolve, plannedBranches: branchIds });
  peopleTally.created = written.created.length;
  peopleTally.updated = written.updated.length;
  peopleTally.unchanged = people.length - written.created.length - written.updated.length;
  siteKept.links = written.kept.links;
  siteKept.partnerships = written.kept.partnerships;
  siteKept.citations = written.kept.citations;
  // the name parts of everyone the writer above did not write (the first run after migration 009 fills them all)
  const namePartsFilled = await planPartsSweep(db, plan, new Set([...written.created, ...written.updated]), new Date(opts.nowMs).toISOString());
  const narrativesFilled = await planNarrativeSweep(db, plan, new Set([...written.created, ...written.updated]), new Date(opts.nowMs).toISOString());
  for (const a of alternates) {
    // one rival value per person and field from the import, under a fixed id: a later import replaces it
    // a list the research wrote (the narrative's paragraphs, the timeline's lines) is kept as one text
    const asText = (v: unknown): string | null => (typeof v === 'string' || typeof v === 'number' ? String(v) : Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : x && typeof x === 'object' ? [(x as { d?: unknown }).d, (x as { t?: unknown }).t].filter((y) => typeof y === 'string' && y).join(': ') : '')).filter(Boolean).join('\n\n').slice(0, 1000) : null);
    const value = asText(a.research);
    if (value === null || !value.trim() || value.length > 1000) continue;
    const site = asText(a.site)?.slice(0, 1000) ?? null;
    const id = `alt-import-${a.personId}-${a.key.replace(/[^A-Za-z0-9]+/g, '-')}`.slice(0, 120);
    const fact = readFact('alternate', { subject_table: 'person', subject: a.personId, field: ALTERNATE_FIELD[a.key] ?? a.key, value, ...(site ? { preferred: site } : {}), note: 'What the family research says. The page shows the value set on the site.', grade: 'unknown' }, { hasPerson: (id) => id === a.personId, hasSource: () => false }, { id, lenient: true });
    // its own origin: the structured file's rival values (origin 'import') are those the structured import replaces
    await planFact(db, plan, fact, { action: 'import', origin: 'import-kept', importHash: hashOf(a.research) });
    siteKept.alternates++;
  }

  // --- pictures ------------------------------------------------------------------------------------------
  const mediaTally = tally(media.length);
  const haveMedia = new Map((await db.query<{ id: string; import_hash: string | null }>('SELECT id, import_hash FROM fh.media')).map((r) => [r.id, r.import_hash]));
  const orderOf = new Map<string, Map<string, number>>();
  for (const p of people) {
    if (!Array.isArray(p.media)) continue;
    const order = new Map<string, number>();
    const times = new Map<string, number>();
    p.media.forEach((id, i) => {
      // the second mention of a picture id that the workspace has twice is the second record
      const n = (times.get(id) ?? 0) + 1;
      times.set(id, n);
      const key = n === 1 ? id : `${id}--${n}`;
      if (!order.has(key)) order.set(key, i);
    });
    orderOf.set(p.id, order);
  }
  const changedMedia: { hash: string; rows: ReturnType<typeof mediaRows>; record: Media }[] = [];
  media.forEach((m, i) => {
    const rows = mediaRows(m, i, (personId) => orderOf.get(personId)?.get(m.id) ?? 10_000 + i);
    const before = rows.people.length;
    rows.people = rows.people.filter((x) => personIds.has(x.person_id) || havePeople.has(x.person_id));
    if (rows.people.length !== before) skipped.push(`picture ${m.id}: names ${before - rows.people.length} person(s) the workspace does not have`);
    const hash = hashOf({ m: rows.media, people: rows.people });
    if (!haveMedia.has(m.id)) {
      plan.insert(MEDIA_SPEC, rows.media, { import_hash: hash });
      for (const mp of rows.people) plan.insert(MEDIA_PERSON_SPEC, mp);
      plan.log({ table: 'media', rowId: m.id, action: 'import', before: null, after: m });
      mediaTally.created++;
    } else if (haveMedia.get(m.id) !== hash) changedMedia.push({ hash, rows, record: m });
    else mediaTally.unchanged++;
  });
  if (changedMedia.length) {
    const ids = changedMedia.map((c) => c.rows.media.id);
    const oldRows = new Map((await selectIn<Row>(db, `SELECT ${MEDIA_COLUMNS.join(', ')}, origin FROM fh.media`, 'id', ids)).map((r) => [String(r.id), r]));
    // tags made on the site (tagged_by) are not the import's to move or remove
    const oldPeople = await selectIn<MediaPersonRow>(db, `SELECT ${MEDIA_PERSON_COLUMNS.join(', ')}, tagged_by FROM fh.media_person`, 'media_id', ids);
    for (const c of changedMedia) {
      const old = oldRows.get(c.rows.media.id);
      // what the site may have added to a picture (a date, a place, how sure the identification is) stays
      // words changed on a person's page (origin 'site') are the site's: the caption and the year stay
      const words = old?.origin === 'site' ? { caption: old.caption, year: old.year, taken_year: old.taken_year } : {};
      plan.update(MEDIA_SPEC, { ...c.rows.media, taken_date: old?.taken_date ?? null, taken_year: c.rows.media.taken_year ?? old?.taken_year ?? null, identity_confidence: old?.identity_confidence ?? null, place_id: old?.place_id ?? null, ...words }, { import_hash: c.hash });
      const mine = oldPeople.filter((x) => x.media_id === c.rows.media.id);
      const siteTagged = new Set(mine.filter((x) => x.tagged_by !== null && x.tagged_by !== undefined).map((x) => x.person_id));
      plan.diff(MEDIA_PERSON_SPEC, mine.filter((x) => !siteTagged.has(x.person_id)), c.rows.people.filter((x) => !siteTagged.has(x.person_id)));
      plan.log({ table: 'media', rowId: c.rows.media.id, action: 'import', before: old ?? null, after: c.record });
      mediaTally.updated++;
    }
  }

  const knownPerson = (id: unknown): id is string => typeof id === 'string' && (personIds.has(id) || havePeople.has(id));

  // --- places to visit ----------------------------------------------------------------------------------
  const visitTally = { ...tally(0), removed: 0 };
  // place rows this plan inserts already (a place is only ever added once)
  const plannedPlaces = new Set(written.plannedPlaces);
  const serviceTally = { ...tally(0), removed: 0 };
  const visitIds = new Set((await db.query<{ id: string }>('SELECT id FROM fh.place_to_visit')).map((r) => r.id));
  if (ws.visit && Array.isArray(ws.visit.entries)) {
    const haveVisits = new Map((await db.query<{ id: string; import_hash: string | null }>('SELECT id, import_hash FROM fh.place_to_visit')).map((r) => [r.id, r.import_hash]));
    const havePlaces = new Set([...(await db.query<{ id: string }>('SELECT id FROM fh.place')).map((r) => r.id), ...plannedPlaces]);
    const mediaIds = new Set([...media.map((m) => m.id), ...haveMedia.keys()]);
    // the town as the rest of the record already names it, else a new shared place (no coordinates)
    const placeFor = (e: VisitEntry): string | null => {
      const names = visitPlaceNames(e);
      const ids = names.map((n) => placeIdOf(n));
      const at = ids.findIndex((id) => id !== null && havePlaces.has(id));
      if (at >= 0) return ids[at];
      if (!names.length || !ids[0]) return null;
      havePlaces.add(ids[0]);
      plannedPlaces.add(ids[0]);
      const { country, region } = regionGroupParts(e.rg);
      plan.insert(PLACE_SPEC, placeRowOf(ids[0], { name: names[0], country, region }));
      return ids[0];
    };
    const rowsFor = (e: VisitEntry, position: number) => {
      const rows = visitRows(e, position, placeFor(e));
      const before = rows.people.length;
      rows.people = rows.people.filter(knownPerson);
      if (rows.people.length !== before) skipped.push(`place to visit ${e.id}: names ${before - rows.people.length} person(s) the workspace does not have`);
      if (rows.place.media_id !== null && !mediaIds.has(String(rows.place.media_id))) rows.place.media_id = null;
      return rows;
    };
    const wanted = new Set<string>();
    const changed: { e: VisitEntry; position: number }[] = [];
    ws.visit.entries.forEach((e, i) => {
      if (!e || typeof e.id !== 'string' || typeof e.title !== 'string' || wanted.has(e.id)) return;
      wanted.add(e.id);
      visitIds.add(e.id);
      visitTally.total++;
      const hash = hashOf(e);
      if (!haveVisits.has(e.id)) {
        const rows = rowsFor(e, i);
        plan.insert(PLACE_TO_VISIT_SPEC, rows.place, { import_hash: hash });
        rows.people.forEach((id, k) => plan.insert(PLACE_TO_VISIT_PERSON_SPEC, { place_to_visit_id: e.id, person_id: id, position: k }));
        plan.log({ table: 'place_to_visit', rowId: e.id, action: 'import', before: null, after: e });
        visitTally.created++;
      } else if (haveVisits.get(e.id) !== hash) changed.push({ e, position: i });
      else visitTally.unchanged++;
    });
    if (changed.length) {
      const ids = changed.map((c) => c.e.id);
      const old = new Map((await selectIn<Row>(db, `SELECT ${PLACE_TO_VISIT_COLUMNS.join(', ')} FROM fh.place_to_visit`, 'id', ids)).map((r) => [String(r.id), r]));
      const oldPeople = await selectIn<Row>(db, 'SELECT place_to_visit_id, person_id, position FROM fh.place_to_visit_person', 'place_to_visit_id', ids);
      for (const { e, position } of changed) {
        const rows = rowsFor(e, position);
        plan.update(PLACE_TO_VISIT_SPEC, rows.place, { import_hash: hashOf(e) });
        plan.diff(PLACE_TO_VISIT_PERSON_SPEC, oldPeople.filter((x) => x.place_to_visit_id === e.id), rows.people.map((id, k) => ({ place_to_visit_id: e.id, person_id: id, position: k })));
        plan.log({ table: 'place_to_visit', rowId: e.id, action: 'import', before: old.get(e.id) ?? null, after: e });
        visitTally.updated++;
      }
    }
    const gone = [...haveVisits.keys()].filter((id) => !wanted.has(id));
    if (gone.length) {
      for (const link of await selectIn<Row>(db, 'SELECT place_to_visit_id, person_id FROM fh.place_to_visit_person', 'place_to_visit_id', gone)) plan.delete(PLACE_TO_VISIT_PERSON_SPEC, { place_to_visit_id: link.place_to_visit_id, person_id: link.person_id });
      for (const link of await selectIn<Row>(db, 'SELECT story_slug, target FROM fh.story_place', 'place_to_visit_id', gone)) plan.delete(STORY_PLACE_SPEC, { story_slug: link.story_slug, target: link.target });
      for (const link of await selectIn<Row>(db, 'SELECT journey_id, place_to_visit_id FROM fh.journey_place_to_visit', 'place_to_visit_id', gone)) plan.delete(JOURNEY_VISIT_SPEC, { journey_id: link.journey_id, place_to_visit_id: link.place_to_visit_id });
      for (const id of gone) {
        visitIds.delete(id);
        plan.delete(PLACE_TO_VISIT_SPEC, { id });
        plan.log({ table: 'place_to_visit', rowId: id, action: 'import', before: { import_hash: haveVisits.get(id) ?? null }, after: null });
      }
      visitTally.removed = gone.length;
    }
  }

  // --- chapters: the build's blocks become typed blocks; the link tables follow the blocks ---------------
  const storyTally = { ...tally(stories.length), removed: 0, moved: placed.moved };
  const haveStories = placed.rows;
  const converted = (s: Story): Story => ({ ...s, body: convertLegacyBody(s.body) });
  const storyHash = (s: Story) => placed.hashes.get(s.slug) as string;
  const linksOf = (s: Story) => {
    const listed = [...new Set((Array.isArray(s.people) ? s.people : []).filter((id) => typeof id === 'string'))];
    // from the research's blocks, not the document made of them: a map's places are linked, which the document only names
    const links = storyLinkRows(s.slug, listed, storyRefs(convertLegacyBody(s.body)), { person: knownPerson, visit: (id) => visitIds.has(id) });
    const unknown = storyMdRefs(documentOf(s)).sources.filter((n) => !sourceNumbers.has(n) && !haveSources.has(sourceIdOf(n)));
    if (unknown.length) skipped.push(`chapter ${s.slug}: marks ${unknown.length} source number(s) the record does not have`);
    if (links.missing.length) skipped.push(`chapter ${s.slug}: points at ${links.missing.length} thing(s) the workspace does not have`);
    return links;
  };
  const planMapPlaces = async (links: ReturnType<typeof linksOf>) => {
    const ids = [...links.mapPlaces.keys()].filter((id) => !plannedPlaces.has(id));
    if (!ids.length) return;
    const have = new Set((await selectIn<{ id: string }>(db, 'SELECT id FROM fh.place', 'id', ids)).map((r) => r.id));
    for (const id of ids) {
      plannedPlaces.add(id);
      if (!have.has(id)) plan.insert(PLACE_SPEC, placeRowOf(id, links.mapPlaces.get(id) as { name: string; country: string | null; region: string | null }));
    }
  };
  const changedStories: Story[] = [];
  const writtenStories = new Set<string>();
  const documentOf = (s: Story) => blocksToStoryMd(s.body);
  // (fh.story.general_sources is the site's alone: nothing below writes it)
  for (const s of stories) {
    const hash = storyHash(s);
    const have = haveStories.get(s.slug);
    // a chapter the import took off the site is in the workspace again: it is shown again
    if (have && have.hidden_at != null && have.hidden_by === RETIRED_BY) {
      plan.statement('UPDATE fh.story SET hidden_at = NULL, hidden_by = NULL WHERE slug = $1', [s.slug], 1);
      plan.log({ table: 'story', rowId: s.slug, action: 'unhide', before: { hidden: true }, after: { hidden: false }, reason: 'the research has this chapter again' });
    }
    if (!have) {
      const links = linksOf(s);
      await planMapPlaces(links);
      plan.insert(STORY_SPEC, storyRow(converted(s)), { import_hash: hash, body_md: documentOf(s) });
      for (const row of links.people) plan.insert(STORY_PERSON_SPEC, row);
      for (const row of links.places) plan.insert(STORY_PLACE_SPEC, row);
      plan.log({ table: 'story', rowId: s.slug, action: 'import', before: null, after: { slug: s.slug, title: s.title } });
      storyTally.created++;
    } else if (have.import_hash === null && have.contributed_by !== null) {
      // a chapter written on the site under the same address: not the import's to replace
      skipped.push(`chapter ${s.slug}: a chapter written on the site has this address; the workspace's is left out`);
      storyTally.unchanged++;
    } else if (have.import_hash !== hash) changedStories.push(s);
    else storyTally.unchanged++;
  }
  if (changedStories.length) {
    // (in a dry run a chapter that would move is still stored under its old address)
    const at = new Map(changedStories.map((s) => [placed.stored(s.slug), s.slug]));
    const slugs = [...at.keys()];
    const here = (key: string) => (r: Row): Row => ({ ...r, [key]: at.get(String(r[key])) });
    const old = new Map((await selectIn<Row>(db, `SELECT ${STORY_COLUMNS.join(', ')}, body_md FROM fh.story`, 'slug', slugs)).map(here('slug')).map((r) => [String(r.slug), r]));
    const oldPeople = (await selectIn<Row>(db, 'SELECT story_slug, person_id, position, in_list FROM fh.story_person', 'story_slug', slugs)).map(here('story_slug'));
    const oldPlaces = (await selectIn<Row>(db, 'SELECT story_slug, target, place_to_visit_id, place_id, position FROM fh.story_place', 'story_slug', slugs)).map(here('story_slug'));
    for (const s of changedStories) {
      const row = storyRow(converted(s));
      const have = haveStories.get(s.slug);
      // changed on the site: the site's text and links stay, and the research's text waits beside them
      if (have && editedOnSite(have)) {
        // the research has only given it another address: nothing new is waiting
        if (placed.onlyMoved.has(s.slug)) {
          plan.statement('UPDATE fh.story SET import_hash = $2 WHERE slug = $1', [s.slug, storyHash(s)], 1);
          storyTally.unchanged++;
          continue;
        }
        const site = old.get(s.slug) as Row;
        const listed = oldPeople.filter((x) => x.story_slug === s.slug && x.in_list !== false).sort((x, y) => Number(x.position) - Number(y.position)).map((x) => String(x.person_id));
        const theirs = documentOf(s);
        const same =
          theirs === storedMarkdown(site) &&
          canonical([...new Set((Array.isArray(s.people) ? s.people : []).filter(knownPerson))]) === canonical(listed) &&
          STORY_COLUMNS.every((c) => c === 'position' || c === 'body' || canonical(site[c] ?? null) === canonical(row[c] ?? null));
        plan.statement('UPDATE fh.story SET body_md_research = $2, import_hash = $3 WHERE slug = $1', [s.slug, same ? null : theirs, storyHash(s)], 1);
        if (!same) siteKept.chapters++;
        storyTally.unchanged++;
        continue;
      }
      const links = linksOf(s);
      await planMapPlaces(links);
      plan.update(STORY_SPEC, row, { import_hash: storyHash(s), body_md: documentOf(s) });
      writtenStories.add(s.slug);
      plan.diff(STORY_PERSON_SPEC, oldPeople.filter((x) => x.story_slug === s.slug), links.people);
      plan.diff(STORY_PLACE_SPEC, oldPlaces.filter((x) => x.story_slug === s.slug), links.places);
      plan.log({ table: 'story', rowId: s.slug, action: 'import', before: old.get(s.slug) ?? null, after: row });
      storyTally.updated++;
    }
  }

  // A chapter the research wrote and no longer has is taken off the site: hidden, so its address and its text
  // are kept, and it comes back when the workspace has it again. One that was changed on the site stays. A
  // workspace without a single chapter retires nothing (a partial workspace must not empty the site).
  if (stories.length) {
    const listedSlugs = new Set(stories.map((s) => s.slug));
    for (const [slug, have] of haveStories) {
      if (listedSlugs.has(slug) || have.import_hash === null || have.hidden_at != null) continue;
      if (editedOnSite(have)) {
        skipped.push(`chapter ${slug}: the workspace no longer has it, but it was changed on the site, so it stays`);
        continue;
      }
      plan.statement('UPDATE fh.story SET hidden_at = $2, hidden_by = $3 WHERE slug = $1', [slug, new Date(opts.nowMs).toISOString(), RETIRED_BY], 1);
      plan.log({ table: 'story', rowId: slug, action: 'hide', before: { hidden: false }, after: { hidden: true }, reason: 'the research no longer has this chapter' });
      storyTally.removed++;
    }
  }

  // every other chapter whose document is still empty gets the one its blocks make (the first run after migration 013)
  let storiesFilled = 0;
  for (const r of await db.query<Row>('SELECT slug, body FROM fh.story WHERE body_md IS NULL AND body IS NOT NULL')) {
    if (writtenStories.has(String(r.slug))) continue;
    plan.statement('UPDATE fh.story SET body_md = $2 WHERE slug = $1', [r.slug, blocksToStoryMd(r.body)], 1);
    storiesFilled++;
  }

  // --- journeys -------------------------------------------------------------------------------------------
  // A journey cites sources by built number, by `old:<number>`, or by a key of the file's own
  // `sources` list. A keyed source is the built source with the same link (or, without a link, the
  // same title) when there is one; otherwise it is added, numbered from JOURNEY_SOURCE_BASE up so
  // that no later build of the research can be given its number.
  const journeyTally = { ...tally(0), sources: 0 };
  const journeysFile = ws.journeys && typeof ws.journeys === 'object' ? (ws.journeys as { journeys?: unknown; sources?: unknown }) : null;
  const journeyEntries = Array.isArray(ws.journeys) ? ws.journeys : Array.isArray(journeysFile?.journeys) ? journeysFile.journeys : null;
  if (journeyEntries) {
    const dbSources = await db.query<{ number: number; title: string; url: string | null }>('SELECT number, title, url FROM fh.source');
    const byUrl = new Map<string, number>();
    const byTitle = new Map<string, number>();
    let lastAdded = JOURNEY_SOURCE_BASE;
    for (const s of [...dbSources.map((r) => ({ n: Number(r.number), title: r.title, url: r.url ?? '' })), ...sources.map((x) => ({ n: x.n, title: x.title, url: x.url ?? '' }))]) {
      if (s.url) byUrl.set(s.url, s.n);
      if (s.title) byTitle.set(s.title.trim().toLowerCase(), s.n);
      if (s.n > lastAdded) lastAdded = s.n;
    }
    const added = new Set<number>();
    const byKey = new Map<string, number>();
    for (const raw of Array.isArray(journeysFile?.sources) ? journeysFile.sources : []) {
      if (!raw || typeof raw !== 'object') continue;
      const fs = raw as Record<string, unknown>;
      const key = typeof fs.key === 'string' || typeof fs.key === 'number' ? String(fs.key) : '';
      const title = typeof fs.title === 'string' ? fs.title.trim() : '';
      if (!key || !title) continue;
      const url = typeof fs.url === 'string' ? fs.url : '';
      let n = (url ? byUrl.get(url) : undefined) ?? (url ? undefined : byTitle.get(title.toLowerCase()));
      if (n === undefined) {
        n = ++lastAdded;
        const record: Source = { n, title, from: `journeys:${key}` };
        for (const k of ['says', 'quote', 'kind', 'checked'] as const) if (typeof fs[k] === 'string' && fs[k]) record[k] = fs[k] as string;
        if (url) record.url = url;
        plan.insert(SOURCE_SPEC, sourceRow(record, () => false), { import_hash: hashOf(record), position: n });
        plan.log({ table: 'source', rowId: sourceIdOf(n), action: 'import', before: null, after: record });
        if (url) byUrl.set(url, n);
        byTitle.set(title.toLowerCase(), n);
        added.add(n);
        journeyTally.sources++;
      }
      byKey.set(key, n);
    }
    const numbersOf = (src: unknown, id: string): number[] => {
      const out: number[] = [];
      let unknown = 0;
      for (const k of Array.isArray(src) ? src : []) {
        const old = typeof k === 'string' ? /^old:(\d+)$/.exec(k) : null;
        const n = typeof k === 'number' ? k : old ? Number(old[1]) : byKey.get(String(k));
        if (n === undefined) unknown++;
        else if (!out.includes(n)) out.push(n);
      }
      if (unknown) skipped.push(`journey ${id}: ${unknown} source key(s) the file does not explain`);
      return out;
    };
    const mediaKnown = new Set([...media.map((m) => m.id), ...haveMedia.keys()]);
    const storyKnown = new Set([...stories.map((s) => s.slug), ...haveStories.keys()]);
    const ctx: JourneyContext = {
      hasPerson: knownPerson,
      hasMedia: (id) => mediaKnown.has(id),
      hasVisit: (id) => visitIds.has(id),
      hasStory: (slug) => storyKnown.has(slug),
      hasSource: (n) => sourceNumbers.has(n) || haveSources.has(sourceIdOf(n)) || added.has(n),
      // the shared timeline is seeded on its own: an id is kept as written
      hasEvent: () => true,
    };
    const haveJourneys = new Map((await db.query<{ id: string; import_hash: string | null; origin: string }>('SELECT id, import_hash, origin FROM fh.journey')).map((r) => [r.id, r]));
    const wantedJourneys: { record: ReturnType<typeof validateJourney>['record']; hints: ReturnType<typeof validateJourney>['hints']; hash: string; position: number }[] = [];
    const seenJourneys = new Set<string>();
    journeyEntries.forEach((raw, i) => {
      const entry = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const id = typeof entry.id === 'string' ? entry.id : '';
      if (removed.journeys.has(id)) return void skipped.push(`journey ${id}: removed for good on the site; left out`);
      if (!id) return void skipped.push(`journey ${i + 1}: no id; left out`);
      if (seenJourneys.has(id)) return void skipped.push(`journey ${id}: listed twice; the second is left out`);
      try {
        const checked = validateJourney({ ...entry, src: numbersOf(entry.src, id) }, ctx, { lenient: true });
        if (checked.dropped.length) skipped.push(`journey ${id}: points at ${checked.dropped.length} thing(s) the workspace does not have`);
        seenJourneys.add(id);
        wantedJourneys.push({ record: checked.record, hints: checked.hints, hash: hashOf({ entry, record: checked.record }), position: i });
      } catch (e) {
        if (!(e instanceof JourneyError)) throw e;
        skipped.push(`journey ${id}: ${e.message} Left out.`);
      }
    });
    journeyTally.total = wantedJourneys.length;
    const changed = wantedJourneys.filter((w) => haveJourneys.has(w.record.id) && haveJourneys.get(w.record.id)?.import_hash !== w.hash);
    const stored = changed.length ? await loadJourneyRecords(db, changed.map((w) => w.record.id)) : new Map();
    for (const w of wantedJourneys) {
      const have = haveJourneys.get(w.record.id);
      const common = { hints: w.hints, resolve: opts.resolve, plannedPlaces, action: 'import', importHash: w.hash };
      if (!have) {
        await planJourney(db, plan, w.record, { ...common, origin: 'import', position: w.position, before: null });
        journeyTally.created++;
      } else if (have.import_hash === null && have.origin !== 'import') {
        // a journey made on the site under the same id: not the import's to replace
        skipped.push(`journey ${w.record.id}: a journey made on the site has this id; the file's is left out`);
        journeyTally.unchanged++;
      } else if (have.import_hash !== w.hash) {
        await planJourney(db, plan, w.record, { ...common, before: stored.get(w.record.id) ?? null });
        journeyTally.updated++;
      } else journeyTally.unchanged++;
    }
    // like people, a journey the file no longer lists is left alone and only counted
    const left = [...haveJourneys.values()].filter((j) => j.origin === 'import' && !seenJourneys.has(j.id)).length;
    if (left) skipped.push(`${left} journey(s) are in the database and not in the journeys file (left alone)`);
  }

  // --- military service, and what the research holds in structured form -----------------------------------
  const structured = await planStructured(db, plan, ws.service, ws.structured, {
    knownPerson,
    hasSource: (n) => sourceNumbers.has(n) || haveSources.has(sourceIdOf(n)),
    resolve: opts.resolve,
    plannedPlaces,
    skipped,
    removed,
  });
  Object.assign(serviceTally, { created: structured.service.created, updated: structured.service.updated, unchanged: structured.service.unchanged, total: structured.service.total, removed: structured.service.removed });

  // --- the notebooks and the headline figures ---------------------------------------------------------------
  const docs: { kind: string; id: string; body: unknown }[] = [];
  const { branches: _branches, ...metaRest } = ws.meta ?? {};
  docs.push({ kind: 'meta', id: 'site', body: metaRest });
  // what is left of the two notebooks once their records are rows
  if (ws.service) {
    // the list of wars as the research names them stays with the page: GET /api/service serves it unchanged
    const { entries: _entries, ...rest } = ws.service;
    docs.push({ kind: 'service', id: 'main', body: rest });
  }
  if (ws.visit) {
    const { entries: _entries, ...rest } = ws.visit;
    docs.push({ kind: 'visit', id: 'main', body: rest });
  }
  if (ws.actions && Array.isArray(ws.actions.actions)) {
    const list = ws.actions.actions.filter((a) => a && typeof a.id === 'string');
    const { actions: _actions, ...rest } = ws.actions;
    docs.push({ kind: 'action-list', id: 'main', body: { ...rest, order: list.map((a) => a.id) } });
    for (const a of list) docs.push({ kind: 'action', id: a.id, body: a });
  }
  if (ws.walls && Array.isArray(ws.walls.walls)) {
    const list = ws.walls.walls.filter((w) => w && typeof w.id === 'string' && !removed.people.has(w.id));
    const { walls: _walls, ...rest } = ws.walls;
    docs.push({ kind: 'wall-list', id: 'main', body: { ...rest, order: list.map((w) => w.id) } });
    for (const w of list) docs.push({ kind: 'wall', id: w.id, body: w });
  }
  const docTally = { created: 0, updated: 0, removed: 0, total: docs.length };
  const kinds = ['meta', 'service', 'visit', 'action-list', 'action', 'wall-list', 'wall'];
  const haveDocs = new Map(
    (await db.query<{ kind: string; id: string; import_hash: string | null }>(`SELECT kind, id, import_hash FROM fh.document WHERE kind IN (${kinds.map((_k, i) => `$${i + 1}`).join(', ')})`, kinds)).map((r) => [`${r.kind}\u0001${r.id}`, r]),
  );
  const wantedDocs = new Set<string>();
  for (const d of docs) {
    const key = `${d.kind}\u0001${d.id}`;
    if (wantedDocs.has(key)) continue;
    wantedDocs.add(key);
    const hash = hashOf(d.body);
    const old = haveDocs.get(key);
    if (!old) {
      plan.insert(DOCUMENT_SPEC, d, { import_hash: hash });
      docTally.created++;
    } else if (old.import_hash !== hash) {
      plan.update(DOCUMENT_SPEC, d, { import_hash: hash });
      plan.log({ table: 'document', rowId: `${d.kind}/${d.id}`, action: 'import', before: { import_hash: old.import_hash }, after: { import_hash: hash } });
      docTally.updated++;
    }
  }
  for (const [key, old] of haveDocs) {
    // a task or an end of line the research no longer lists (the other kinds are single pages and stay)
    if (wantedDocs.has(key) || (old.kind !== 'action' && old.kind !== 'wall')) continue;
    plan.delete(DOCUMENT_SPEC, { kind: old.kind, id: old.id });
    plan.log({ table: 'document', rowId: `${old.kind}/${old.id}`, action: 'import', before: { import_hash: old.import_hash }, after: null });
    docTally.removed++;
  }

  // the administrators hear of what the import kept as the site has it (counts only, nothing of the record)
  if (siteKept.fields + siteKept.links + siteKept.partnerships + siteKept.citations + siteKept.alternates + siteKept.chapters > 0) {
    const at = new Date(opts.nowMs).toISOString();
    const id = `${opts.nowMs.toString(36).padStart(9, '0')}${randomBytes(4).toString('hex')}`;
    plan.insert(DOCUMENT_SPEC, { kind: 'admin-notice', id, body: { id, at, type: 'import-kept', accountId: '', counts: siteKept } });
  }
  // and of what it held back because it may be something they removed, in other words (how many of each kind): once, until
  // it is something else that is held
  const held = Object.entries(structured.held).map(([section, list]) => ({ section, ids: list.map((x) => x.id).sort() }));
  const state = { held };
  const [before] = await db.query<{ body: unknown }>("SELECT body FROM fh.document WHERE kind = 'import-held' AND id = 'main'");
  if (canonical(before?.body ?? { held: [] }) !== canonical(state)) {
    if (before) plan.update(DOCUMENT_SPEC, { kind: 'import-held', id: 'main', body: state });
    else plan.insert(DOCUMENT_SPEC, { kind: 'import-held', id: 'main', body: state });
    if (held.length) {
      const at = new Date(opts.nowMs).toISOString();
      const id = `${opts.nowMs.toString(36).padStart(9, '0')}${randomBytes(4).toString('hex')}`;
      plan.insert(DOCUMENT_SPEC, { kind: 'admin-notice', id, body: { id, at, type: 'import-held', accountId: '', held: Object.fromEntries(held.map((h) => [h.section, h.ids.length])) } });
    }
  }
  const report: ImportReport = {
    people: peopleTally,
    sources: sourceTally,
    media: mediaTally,
    stories: storyTally,
    service: serviceTally,
    visit: visitTally,
    journeys: journeyTally,
    structured,
    documents: docTally,
    tables: plan.summary(),
    duplicateMedia,
    placesTidied,
    namePartsFilled,
    narrativesFilled,
    storiesFilled,
    notInWorkspace: [...havePeople.keys()].filter((id) => !personIds.has(id)).sort(),
    skipped,
    siteKept,
    applied: null,
  };
  if (!opts.dryRun && !plan.isEmpty) report.applied = await plan.apply(db, { actor: opts.actor ?? IMPORT_ACTOR, nowMs: opts.nowMs });
  return report;
}
