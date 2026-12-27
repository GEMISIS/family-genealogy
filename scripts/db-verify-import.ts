/**
 * Imports a built workspace into a throw-away in-process database and checks that what comes back
 * out of SQL is what went in: every person record, source, picture, chapter and notebook, field
 * for field, against the same data read straight from the workspace's JSON; that service records
 * and places to visit are rows of their own, one for each entry; and that every chapter came
 * through the conversion to typed blocks with each paragraph, figure, quote and person link it
 * had. Also runs the import a second time and checks that it changes nothing. Reads the
 * workspace; writes nothing anywhere.
 *
 *   npx tsx scripts/db-verify-import.ts [--workspace <dir>] [--profiles 12]
 *
 * The workspace is --workspace, else FH_WORKSPACE, else ./family-history when it exists, else ./sample.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { convertLegacyBody, inlineMarkupOk, inlinePeople, storyRefs } from '../services/api/src/core/blocks';
import { composeNarrative } from '../services/api/src/core/narrative';
import { buildSnapshot, createTreeService, personDetail } from '../services/api/src/core/snapshot';
import type { Person } from '../services/api/src/core/types';
import { JOURNEY_SOURCE_BASE, importWorkspace, readWorkspace } from '../services/api/src/db/importer';
import { migrate } from '../services/api/src/db/migrate';
import { readConflictSeed, readHistorySeed, seedConflicts, seedHistory } from '../services/api/src/db/seed';
import { PgliteDb } from '../services/api/src/db/pglite';
import { loadPlaceResolver } from './db-lib';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const root = join(import.meta.dirname, '..');
const workspace = resolve(flag('workspace') ?? process.env.FH_WORKSPACE ?? (existsSync(join(root, 'family-history')) ? join(root, 'family-history') : join(root, 'sample')));
const profiles = Number(flag('profiles') ?? 12);

/** Where two values first differ, as a path (no values: the data is private). */
function firstDifference(a: unknown, b: unknown, path = ''): string | null {
  if (isDeepStrictEqual(a, b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
    for (const k of keys) {
      const d = firstDifference((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}/${k}`);
      if (d) return d;
    }
  }
  return path || '/';
}

/** A person without the name parts: the database serves them beside the record, the built JSON holds the surname only. */
function record<T>(v: T): T {
  return JSON.parse(JSON.stringify(v), (k, x: unknown) => (['given', 'surname', 'suffix', 'nickname', 'birthSurname', 'birthSurnameDerived', 'surnameAtBirth', 'middle', 'middleDerived', 'birthMiddle', 'birthMiddleDerived', 'nameAtBirth', 'unions'].includes(k) ? undefined : x)) as T;
}

async function main(): Promise<number> {
  const ws = readWorkspace(workspace);
  // a workspace built before the life story was one document: it is served composed all the same
  for (const p of ws.people) p.narrative ??= composeNarrative(p.summary, p.bio) || undefined;
  console.log(`workspace: ${workspace}`);
  const db = new PgliteDb();
  const t0 = Date.now();
  await migrate(db);
  // the generic seeds first, as a deployment has them: the import ties service to the seed's wars and battles
  const history = readHistorySeed();
  if (history) await seedHistory(db, history.rows, { nowMs: Date.now() });
  const wars = readConflictSeed();
  const seeded = wars ? await seedConflicts(db, wars, { nowMs: Date.now() }) : null;
  if (seeded) console.log(`seed: ${seeded.conflicts.created} wars, ${seeded.sides.created} sides, ${seeded.battles.created} battles${seeded.problems.length ? `; ${seeded.problems.length} problem(s): ${seeded.problems.slice(0, 3).join(' | ')}` : ''}`);
  const seededPlaces = Number((await db.query<{ n: number }>('SELECT count(*) AS n FROM fh.place WHERE latitude IS NOT NULL'))[0].n);
  const resolvePlace = await loadPlaceResolver();
  const first = await importWorkspace(db, ws, { nowMs: Date.now(), resolve: resolvePlace });
  console.log(`import: ${first.applied?.rows ?? 0} rows in ${first.applied?.transactions ?? 0} transactions, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  for (const [table, n] of Object.entries(first.tables)) console.log(`  ${table.padEnd(18)} +${n.insert} ~${n.update} -${n.delete}`);
  for (const line of first.skipped.slice(0, 40)) console.log(`  note: ${line.replace(/^(person|picture|service record|place to visit|chapter|journey) \S+:/, '$1 (id withheld):').replace(/(person|source|subject) [A-Za-z0-9_-]+ is not/g, '$1 (id withheld) is not').replace(/ is stored as \S+$/, ' is stored under that id with --2 added')}`);

  const count = async (table: string) => Number((await db.query<{ n: number }>(`SELECT count(*) AS n FROM ${table}`))[0].n);
  const counts = { people: await count('fh.person'), sources: await count('fh.source'), media: await count('fh.media') };
  const meta = ws.meta as { people?: number; sources?: number; media?: number };
  let failures = 0;
  const check = (what: string, ok: boolean, detail = '') => {
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`);
  };
  check('people count', counts.people === meta.people && counts.people === ws.people.length, `${counts.people} in SQL, ${meta.people} in meta.json`);
  // sources that only the journeys file gives are added to the built ones, numbered apart
  const journeySources = first.journeys.sources;
  check('sources count', counts.sources === (meta.sources ?? 0) + journeySources, `${counts.sources} in SQL, ${meta.sources} in meta.json${journeySources ? ` and ${journeySources} from the journeys file` : ''}`);
  check('media count', counts.media === meta.media, `${counts.media} in SQL, ${meta.media} in meta.json`);
  for (const t of ['parent_link', 'partnership', 'event', 'citation', 'place', 'source_file', 'media_person', 'story', 'story_person', 'story_place', 'service_record', 'service_record_source', 'place_to_visit', 'place_to_visit_person', 'historical_event', 'branch', 'document', 'change_log']) console.log(`     ${t}: ${await count(`fh.${t}`)}`);

  // journeys: a row for each entry of the journeys file, with its travellers
  const journeyEntries = ((ws.journeys as { journeys?: unknown[] } | null | undefined)?.journeys ?? []) as { id?: string; people?: unknown[]; stops?: unknown[] }[];
  if (ws.journeys) {
    const rows = await count('fh.journey');
    check('journeys', rows === journeyEntries.length && first.journeys.total === journeyEntries.length, `${rows} rows, ${journeyEntries.length} entries in the journeys file`);
    const travellers = await count('fh.journey_person');
    const wanted = journeyEntries.reduce((n, j) => n + new Set((j.people ?? []).map((p) => (p && typeof p === 'object' ? (p as { id?: string }).id : p)).filter((id) => typeof id === 'string' && ws.people.some((x) => x.id === id))).size, 0);
    check('journey travellers', travellers === wanted, `${travellers} rows, ${wanted} named in the file`);
    check('journey stops', (await count('fh.journey_stop')) === journeyEntries.reduce((n, j) => n + (j.stops ?? []).length, 0));
    const undated = Number((await db.query<{ n: number }>('SELECT count(*) AS n FROM fh.journey WHERE depart_year IS NULL AND arrive_year IS NULL'))[0].n);
    const unplaced = Number((await db.query<{ n: number }>('SELECT count(*) AS n FROM fh.journey j WHERE NOT EXISTS (SELECT 1 FROM fh.place p WHERE p.id IN (j.from_place_id, j.to_place_id) AND p.country IS NOT NULL)'))[0].n);
    console.log(`     journeys without any year: ${undated}; with neither end in a known country: ${unplaced}; cited sources: ${await count('fh.citation WHERE journey_id IS NOT NULL')}`);
  } else console.log('     journeys: the workspace has no journeys file');
  for (const t of ['journey', 'journey_person', 'journey_stop', 'media_journey', 'journey_place_to_visit', 'story_journey']) console.log(`     ${t}: ${await count(`fh.${t}`)}`);

  // service records and places to visit: a row for each entry of the research, none left in the notebook pages
  const wsService = ws.service?.entries ?? [];
  const wsVisit = ws.visit?.entries ?? [];
  const records = await count('fh.service_record');
  const visits = await count('fh.place_to_visit');
  const ownList = Number((await db.query<{ n: number }>('SELECT count(*) AS n FROM fh.service_record WHERE war_key IS NOT NULL'))[0].n);
  check('service records', ownList === wsService.length, `${ownList} rows for the ${wsService.length} entries of the research's list (${records} in all)`);
  check('places to visit', visits === wsVisit.length, `${visits} rows, ${wsVisit.length} entries in the workspace`);
  const pages = await db.query<{ kind: string; body: Record<string, unknown> }>("SELECT kind, body FROM fh.document WHERE kind IN ('service', 'visit')");
  check('the notebook pages hold no records', pages.every((d) => !('entries' in d.body)));
  const dated = await db.query<{ n: number }>('SELECT count(*) AS n FROM fh.service_record WHERE from_year IS NOT NULL');
  console.log(`     service records with years: ${Number(dated[0].n)} of ${records}`);

  // the structured file: a row for each entry, section by section
  const sf = (ws.structured ?? null) as Record<string, unknown[]> | null;
  const tables: [string, string, string][] = [
    ['organizations', 'fh.organization', "origin = 'import'"],
    ['occupations', 'fh.occupation', "origin = 'import'"],
    ['milestones', 'fh.event', "origin = 'milestone'"],
    ['enslaved', 'fh.enslaved_record', "origin = 'import'"],
    ['associations', 'fh.association', "origin = 'import'"],
    ['alternate_facts', 'fh.alternate_fact', "origin = 'import'"],
    ['names', 'fh.person_name', "origin = 'import'"],
  ];
  if (sf) {
    for (const [section, table, where] of tables) {
      const want = Array.isArray(sf[section]) ? sf[section].length : 0;
      const got = await count(`${table} WHERE ${where}`);
      const t = first.structured.sections[section];
      check(`structured ${section}`, got === want, `${got} rows, ${want} entries in the file${t?.skipped ? `, ${t.skipped} could not be read` : ''}`);
    }
    const wantService = Array.isArray(sf.service) ? sf.service.length : 0;
    const wantLinks = Array.isArray(sf.service) ? (sf.service as { battles?: unknown[] }[]).reduce((n, x) => n + (x.battles ?? []).length, 0) : 0;
    check('structured service', records === Math.max(wantService, wsService.length), `${records} service records, ${wantService} entries in the file (${ownList} in the research's own list)`);
    check('service battles', (await count('fh.service_battle')) === wantLinks, `${await count('fh.service_battle')} rows, ${wantLinks} links in the file`);
    const withConflict = await count('fh.service_record WHERE conflict_id IS NOT NULL');
    const withSide = await count('fh.service_record WHERE side_id IS NOT NULL');
    const changed = await count("fh.service_record WHERE ended_as = 'changed-sides'");
    console.log(`     service records with a conflict: ${withConflict}; with a side: ${withSide}; with a unit on record as an organisation: ${await count('fh.service_record WHERE organization_id IS NOT NULL')}; without a person in the tree: ${await count('fh.service_record WHERE person_id IS NULL')}; with a sequence above 1: ${await count('fh.service_record WHERE sequence > 1')}; ended "changed sides": ${changed}`);
    console.log(`     how service ended, mapped: ${(await db.query<{ ended_as: string; n: number }>('SELECT ended_as, count(*)::int AS n FROM fh.service_record GROUP BY ended_as ORDER BY 2 DESC')).map((r) => `${r.ended_as ?? 'not said'} ${r.n}`).join(', ')}`);
  } else console.log('     structured: the workspace has no structured file');
  for (const [t, where] of [['conflict', "origin = 'seed'"], ['conflict', "origin <> 'seed'"], ['conflict_side', "origin = 'seed'"], ['conflict_side', "origin <> 'seed'"], ['battle', "origin = 'seed'"], ['battle', "origin <> 'seed'"], ['service_battle', '1 = 1'], ['organization', '1 = 1'], ['repository', '1 = 1'], ['occupation', '1 = 1'], ['person_name', "origin = 'record'"], ['person_name', "origin <> 'record'"], ['enslaved_record', '1 = 1'], ['association', '1 = 1'], ['alternate_fact', '1 = 1']] as const) {
    console.log(`     ${t} (${where === '1 = 1' ? 'all' : where}): ${await count(`fh.${t} WHERE ${where}`)}`);
  }
  console.log(`     events by origin: ${(await db.query<{ origin: string; n: number }>('SELECT origin, count(*)::int AS n FROM fh.event GROUP BY origin ORDER BY 1')).map((r) => `${r.origin} ${r.n}`).join(', ')}; citations of occupations: ${await count('fh.citation WHERE occupation_id IS NOT NULL')}`);
  console.log(`     sources by access: ${(await db.query<{ access: string | null; n: number }>('SELECT access, count(*)::int AS n FROM fh.source GROUP BY access ORDER BY 2 DESC')).map((r) => `${r.access ?? 'not known'} ${r.n}`).join(', ')}`);
  console.log(`     sources by what was read: ${(await db.query<{ read_as: string | null; n: number }>('SELECT read_as, count(*)::int AS n FROM fh.source GROUP BY read_as ORDER BY 2 DESC')).map((r) => `${r.read_as ?? 'not known'} ${r.n}`).join(', ')}`);
  console.log(`     dates with a qualifier other than exact: births ${await count("fh.person WHERE birth_qualifier IS NOT NULL AND birth_qualifier <> 'exact'")}, deaths ${await count("fh.person WHERE death_qualifier IS NOT NULL AND death_qualifier <> 'exact'")}; double-dated or ranged births: ${await count('fh.person WHERE birth_year_to IS NOT NULL')}; memorial links: ${await count('fh.person WHERE memorial_url IS NOT NULL')}`);

  // chapters: the build's blocks as typed blocks, with nothing lost on the way
  const storyRows = await db.query<{ slug: string; body: unknown }>('SELECT slug, body FROM fh.story WHERE moved_to IS NULL');
  const bodyOf = new Map(storyRows.map((r) => [r.slug, r.body]));
  const storyPeople = await db.query<{ story_slug: string; person_id: string; in_list: boolean | null }>('SELECT story_slug, person_id, in_list FROM fh.story_person');
  const known = new Set(ws.people.map((p) => p.id));
  const totals = { chapters: 0, blocks: 0, text: 0, heading: 0, quote: 0, figure: 0, person: 0, links: 0, listed: 0 };
  let lost = 0;
  let unlinked = 0;
  let markup = 0;
  for (const s of ws.stories) {
    const legacy = (Array.isArray(s.body) ? s.body : []) as Record<string, unknown>[];
    const stored = bodyOf.get(s.slug);
    const blocks = convertLegacyBody(stored);
    const refs = storyRefs(blocks);
    totals.chapters++;
    totals.blocks += blocks.length;
    const n = (t: string) => legacy.filter((b) => b.t === t).length;
    const cards = legacy.filter((b) => b.t === 'people').reduce((sum, b) => sum + (Array.isArray(b.ids) ? b.ids.length : 0), 0);
    const links = legacy.reduce((sum, b) => sum + ['html', 'text', 'caption'].reduce((k, f) => k + (typeof b[f] === 'string' ? inlinePeople(b[f] as string).length : 0), 0), 0);
    const figures = legacy.filter((b) => b.t === 'fig').map((b) => b.media);
    const same =
      Array.isArray(stored) &&
      stored.every((b) => b && typeof (b as { type?: unknown }).type === 'string') &&
      (refs.counts.text ?? 0) === n('p') &&
      (refs.counts.heading ?? 0) === n('h') &&
      (refs.counts.quote ?? 0) === n('q') &&
      (refs.counts.figure ?? 0) === n('fig') &&
      (refs.counts.person ?? 0) === cards &&
      refs.inlineLinks === links &&
      isDeepStrictEqual(blocks.filter((b) => b.type === 'figure').map((b) => (b as { media: string }).media), figures) &&
      // every word: the texts in order are the texts that went in
      isDeepStrictEqual(
        blocks.filter((b) => b.type !== 'person').map((b) => (b.type === 'figure' ? (b.caption ?? '') : 'text' in b ? b.text : '')),
        legacy.filter((b) => b.t !== 'people').map((b) => (b.t === 'fig' ? (b.caption ?? '') : b.t === 'p' ? (b.html ?? b.text ?? '') : (b.text ?? ''))),
      );
    if (!same) lost++;
    totals.text += refs.counts.text ?? 0;
    totals.heading += refs.counts.heading ?? 0;
    totals.quote += refs.counts.quote ?? 0;
    totals.figure += refs.counts.figure ?? 0;
    totals.person += refs.counts.person ?? 0;
    totals.links += refs.inlineLinks;
    // every person the chapter lists, shows on a card or links in its text has a row in story_person
    const rows = storyPeople.filter((r) => r.story_slug === s.slug);
    const listed = (s.people ?? []).filter((id) => known.has(id));
    totals.listed += listed.length;
    const inList = rows.filter((r) => r.in_list !== false).map((r) => r.person_id);
    if (!isDeepStrictEqual([...inList].sort(), [...new Set(listed)].sort())) unlinked++;
    else if (refs.people.some((id) => known.has(id) && !rows.some((r) => r.person_id === id))) unlinked++;
    for (const b of blocks) if ((b.type === 'text' && !inlineMarkupOk(b.text)) || (b.type === 'figure' && b.caption !== undefined && !inlineMarkupOk(b.caption))) markup++;
  }
  check(`chapters converted to typed blocks (${totals.chapters})`, lost === 0 && storyRows.length === ws.stories.length, lost ? `${lost} lost something` : `${totals.blocks} blocks: ${totals.text} paragraphs, ${totals.heading} headings, ${totals.quote} quotes, ${totals.figure} figures, ${totals.person} person cards, ${totals.links} links to people in the text`);
  check('every person link of every chapter is in story_person', unlinked === 0, unlinked ? `${unlinked} chapter(s) differ` : `${totals.listed} listed, ${storyPeople.length} rows with those the text and cards name`);
  check('chapter text uses only the markup the format allows', markup === 0, markup ? `${markup} block(s)` : '');
  const placed = await db.query<{ n: number }>('SELECT count(*) AS n FROM fh.place WHERE latitude IS NOT NULL OR longitude IS NOT NULL');
  // coordinates come only from the generic battles seed (and a journeys file that gives them): the import makes none up
  const givenByJourneys = JSON.stringify(ws.journeys ?? null).match(/"lat"\s*:/g)?.length ?? 0;
  check('no invented coordinates', Number(placed[0].n) <= seededPlaces + givenByJourneys, `${placed[0].n} places with coordinates: ${seededPlaces} from the battles seed${givenByJourneys ? `, up to ${givenByJourneys} given by the journeys file` : ''}`);

  // the same data two ways: straight from the JSON, and out of SQL through the service the API uses
  const fromJson = buildSnapshot(ws, [], 'json');
  const tree = createTreeService({ db, now: Date.now });
  const fromSql = await tree.get();

  let peopleDiff = 0;
  const where = new Map<string, number>();
  for (const p of fromJson.index.people) {
    const want = record(personDetail(fromJson, p.id));
    const got = record(await tree.person(p.id));
    const d = firstDifference(want, got);
    if (d) {
      peopleDiff++;
      // the field that differs, without the position inside it
      const field = d.split('/').slice(0, 3).join('/');
      where.set(field, (where.get(field) ?? 0) + 1);
    }
  }
  check(`every profile (${fromJson.index.people.length}) matches the JSON-backed output field for field`, peopleDiff === 0, peopleDiff ? `${peopleDiff} differ: ${[...where].map(([f, n]) => `${n} at ${f}`).join(', ')}` : '');
  const sample: Person[] = [];
  const step = Math.max(1, Math.floor(fromJson.index.people.length / profiles));
  for (let i = 0; i < fromJson.index.people.length && sample.length < profiles; i += step) sample.push(fromJson.index.people[i]);
  let sampleDiff = 0;
  for (const p of sample) if (firstDifference(record(personDetail(fromJson, p.id)), record(await tree.person(p.id)))) sampleDiff++;
  check(`${sample.length} sampled profiles match`, sampleDiff === 0);

  // the search text of a person also holds the names recorded beside the record, so it may be longer than the JSON's
  const lightSql = fromSql.index.light.map((l, i) => ({ ...l, q: l.q.startsWith(fromJson.index.light[i]?.q ?? '\u0000') ? fromJson.index.light[i].q : l.q }));
  check('light index', firstDifference(record(fromJson.index.light), record(lightSql)) === null, firstDifference(record(fromJson.index.light), record(lightSql)) ?? '');
  console.log(`     people whose search text gained names recorded beside the record: ${fromSql.index.light.filter((l, i) => l.q !== fromJson.index.light[i]?.q).length}`);
  const builtSources = fromSql.sources.filter((x) => x.n <= JOURNEY_SOURCE_BASE);
  check('sources', firstDifference(fromJson.sources, builtSources) === null, firstDifference(fromJson.sources, builtSources) ?? '');
  check('cited-by', firstDifference([...fromJson.citedBy].sort((a, b) => a[0] - b[0]), [...fromSql.citedBy].sort((a, b) => a[0] - b[0])) === null);
  check('saved copies', firstDifference([...fromJson.copies].sort((a, b) => a[0] - b[0]), [...fromSql.copies].sort((a, b) => a[0] - b[0])) === null);
  check('media', firstDifference(fromJson.media, fromSql.media) === null, firstDifference(fromJson.media, fromSql.media) ?? '');
  const livedAt = [...fromSql.homes.values()].flat();
  console.log(`     dated places of living: ${livedAt.length} for ${fromSql.homes.size} people (${livedAt.filter((h) => h.basis === 'census').length} from censuses, ${livedAt.filter((h) => h.cc).length} in a known country)`);
  // the reading time and the places of a chapter come from its text, which only the database holds for the list
  const bare = (list: typeof fromSql.storyList) => list.map(({ minutes: _minutes, places: _places, ...rest }) => rest);
  check('chapter list', firstDifference(bare(fromJson.storyList), bare(fromSql.storyList)) === null, firstDifference(bare(fromJson.storyList), bare(fromSql.storyList)) ?? '');
  const timed = fromJson.stories.filter((x) => fromSql.storyList.find((l) => l.slug === x.slug)?.minutes === Math.max(1, Math.round(storyRefs(convertLegacyBody(x.body)).words / 220))).length;
  check(`chapter reading times (${fromSql.storyList.map((l) => l.minutes).join(', ')} minutes)`, timed === fromJson.stories.length, `${fromJson.stories.length - timed} differ`);
  let storyDiff = 0;
  // (the addresses a chapter had are not compared: the site may have added some)
  for (const { was: _was, ...s } of fromJson.stories) {
    const { was: _had, ...stored } = (await tree.story(s.slug)) ?? { was: undefined };
    if (firstDifference({ ...s, body: convertLegacyBody(s.body) }, stored)) storyDiff++;
  }
  check('chapters with their text (as typed blocks)', storyDiff === 0);
  const metaWant = { ...fromJson.meta, sources: (fromJson.meta.sources ?? 0) + journeySources };
  check('meta', firstDifference(metaWant, fromSql.meta) === null, firstDifference(metaWant, fromSql.meta) ?? '');
  if (ws.journeys) {
    // every journey comes back with the travellers it was given, in order
    let journeyDiff = 0;
    for (const j of journeyEntries) {
      const got = fromSql.journeyById.get(String(j.id));
      const want = (j.people ?? []).map((p) => (p && typeof p === 'object' ? (p as { id?: string }).id : p)).filter((id) => typeof id === 'string' && fromSql.index.pos.has(id));
      if (!got || firstDifference([...new Set(want)], got.people.map((p) => p.id))) journeyDiff++;
    }
    check('journeys come back with their travellers in order', journeyDiff === 0);
  }
  check('service', firstDifference(fromJson.service, fromSql.service) === null, firstDifference(fromJson.service, fromSql.service) ?? '');
  check('places to see', firstDifference(fromJson.visit, fromSql.visit) === null, firstDifference(fromJson.visit, fromSql.visit) ?? '');
  check('tasks', firstDifference(fromJson.actions, fromSql.actions) === null, firstDifference(fromJson.actions, fromSql.actions) ?? '');
  check('ends of line', firstDifference(fromJson.walls, fromSql.walls) === null, firstDifference(fromJson.walls, fromSql.walls) ?? '');

  const logBefore = await count('fh.change_log');
  const second = await importWorkspace(db, ws, { nowMs: Date.now(), resolve: resolvePlace });
  check('second import changes nothing', second.applied === null && Object.keys(second.tables).length === 0 && (await count('fh.change_log')) === logBefore, JSON.stringify(second.tables));

  await db.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  return failures ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
