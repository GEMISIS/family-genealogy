/**
 * The database layer on PGlite: migrations, the retry and batching rules, the record ↔ rows
 * mapping, the import (on the invented family in sample/ and on the fixture family) and the export.
 */
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSnapshot, createTreeService, personDetail } from '../src/core/snapshot';
import type { Person, RawData, SessionUser } from '../src/core/types';
import type { Row } from '../src/db/types';
import { exportAll, EXPORT_TABLES } from '../src/db/export';
import { convertLegacyBody } from '../src/core/blocks';
import { importWorkspace, readWorkspace } from '../src/db/importer';
import { SCHEMA_DIR, forDialect, migrate, readMigrations, splitStatements } from '../src/db/migrate';
import { planPeople } from '../src/db/people-writer';
import { PgliteDb } from '../src/db/pglite';
import { assemblePeople, hashOf, livedPlaces, partnershipRow, personRows, placeIdOf, placeName, splitName, tidyPlaceName, yearIn } from '../src/db/records';
import { Plan, PlanTooLargeError } from '../src/db/sync';
import { loadPeopleFull, treeVersion } from '../src/db/tree-store';
import { TX_ATTEMPTS, backoffMs, isRetryable, withRetry } from '../src/db/types';
import type { TestApp } from './fixtures';
import { fixtureActions, fixtureCopies, fixtureRaw, fixtureService, fixtureVisit, fixtureWalls, makeApp, seededDatabase, withStory } from './fixtures';

const ACTOR = { accountId: null, kind: 'script' as const, label: 'test' };
const count = async (db: PgliteDb, table: string) => Number((await db.query<{ n: number }>(`SELECT count(*) AS n FROM fh.${table}`))[0].n);
const full = () => ({ ...fixtureRaw(), service: fixtureService(), visit: fixtureVisit(), copies: fixtureCopies(), actions: fixtureActions(), walls: fixtureWalls() });

describe('migrations', () => {
  it('are plain SQL that both dialects take: ASYNC indexes for DSQL, the same statements without the word for PostgreSQL', () => {
    const migrations = readMigrations();
    expect(migrations.map((m) => m.version)).toEqual([...migrations.map((m) => m.version)].sort());
    const all = migrations.flatMap((m) => m.statements);
    // DSQL: every secondary index is built in the background, nothing it refuses is used
    for (const s of all) {
      if (/\bCREATE\s+(UNIQUE\s+)?INDEX\b/i.test(s)) expect(s, s).toMatch(/\bINDEX ASYNC IF NOT EXISTS\b/);
      expect(s, s).not.toMatch(/\b(TRUNCATE|TEMP|TEMPORARY|SERIAL|CREATE EXTENSION|ON CONFLICT)\b/i);
    }
    expect(forDialect('CREATE INDEX ASYNC IF NOT EXISTS a ON fh.t (x)', 'postgres')).toBe('CREATE INDEX IF NOT EXISTS a ON fh.t (x)');
    expect(forDialect('CREATE UNIQUE INDEX ASYNC IF NOT EXISTS a ON fh.t (x)', 'postgres')).toBe('CREATE UNIQUE INDEX IF NOT EXISTS a ON fh.t (x)');
    expect(forDialect('CREATE INDEX ASYNC IF NOT EXISTS a ON fh.t (x)', 'dsql')).toContain('INDEX ASYNC');
    // one statement per transaction on DSQL: the files split cleanly at each semicolon
    expect(splitStatements('-- a comment\nCREATE TABLE a (\n  id text\n);\n\nCREATE TABLE b (id text);\n')).toEqual(['CREATE TABLE a (\n  id text\n)', 'CREATE TABLE b (id text)']);
    expect(() => splitStatements('CREATE TABLE a (id text)')).toThrow();
  });

  it('every table has created_at and updated_at, and the tables of the approved design are all there', async () => {
    const db = new PgliteDb();
    await migrate(db);
    const tables = (await db.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'fh' ORDER BY table_name")).map((r) => r.table_name);
    for (const t of ['person', 'parent_link', 'partnership', 'event', 'place', 'source', 'source_file', 'citation', 'media', 'media_person', 'branch', 'story', 'story_person', 'account', 'invite', 'suggestion', 'attachment', 'change_log', 'document', 'schema_migration', 'tree_version']) expect(tables, t).toContain(t);
    expect(tables.sort()).toEqual(EXPORT_TABLES.map((t) => t.table).sort());
    for (const t of tables) {
      const cols = (await db.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'fh' AND table_name = $1", [t])).map((r) => r.column_name);
      expect(cols, t).toContain('created_at');
      expect(cols, t).toContain('updated_at');
    }
    // hiding is a mark beside the row wherever something can be hidden
    for (const t of ['person', 'media', 'source_file', 'attachment', 'suggestion', 'event', 'source', 'story']) {
      const cols = (await db.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'fh' AND table_name = $1", [t])).map((r) => r.column_name);
      expect(cols, t).toEqual(expect.arrayContaining(['hidden_at', 'hidden_by']));
    }
    await db.close();
  });

  it('run once: a second run applies nothing, and a changed file is reported, not re-applied', async () => {
    const db = new PgliteDb();
    const first = await migrate(db);
    expect(first.applied.length).toBe(readMigrations().length);
    const second = await migrate(db);
    expect(second.applied).toEqual([]);
    expect(second.skipped.length).toBe(first.applied.length);
    await db.execute("UPDATE fh.schema_migration SET checksum = 'changed' WHERE version = '001'");
    const lines: string[] = [];
    expect((await migrate(db, { log: (l) => lines.push(l) })).applied).toEqual([]);
    expect(lines.join('\n')).toContain('has changed since it was applied');
    expect((await migrate(new PgliteDb(), { dryRun: true })).applied.length).toBe(first.applied.length);
    await db.close();
  });

  it('007 (group invites) applies on top of a database at 006 that holds invites and accounts, and leaves them as they were', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fh-mig-'));
    try {
      for (const f of readdirSync(SCHEMA_DIR)) if (/^00[1-6]_.*\.sql$/.test(f)) copyFileSync(join(SCHEMA_DIR, f), join(dir, f));
      const db = new PgliteDb();
      expect((await migrate(db, { dir })).applied.map((m) => m.slice(0, 3))).toEqual(['001', '002', '003', '004', '005', '006']);
      await db.execute("INSERT INTO fh.person (id, display_name) VALUES ('bea', 'Bea Alder'), ('lee', 'Lee Alder')");
      await db.execute("INSERT INTO fh.invite (code_hash, id, person_id, created_by, expires_at, used_at, used_by) VALUES ('h1', 'i1', 'bea', 'admin-1', now() + interval '7 days', now(), 'acct-1'), ('h2', 'i2', 'lee', 'admin-1', now() + interval '7 days', NULL, NULL)");
      await db.execute("INSERT INTO fh.account (id, person_id, email, status) VALUES ('acct-1', 'bea', 'bea@family.test', 'active')");
      const before = await db.query('SELECT * FROM fh.invite ORDER BY id');
      const result = await migrate(db);
      // 007 first (later migrations follow it)
      expect(result.applied.map((m) => m.slice(0, 3))[0]).toBe('007');
      // (020 gives an invite an address and the time it was sent, 024 its code kept: none, for one that is there)
      expect(await db.query('SELECT * FROM fh.invite ORDER BY id')).toEqual(before.map((r) => ({ ...r, email: null, sent_at: null, code: null })));
      expect((await db.query('SELECT id, person_id, status FROM fh.account'))).toEqual([{ id: 'acct-1', person_id: 'bea', status: 'active' }]);
      // the new tables, empty, with their rules: places 1 to 50, never more used than there are
      expect(await db.query('SELECT 1 FROM fh.group_invite')).toEqual([]);
      const g = (uses: number, max: number) => db.execute("INSERT INTO fh.group_invite (code_hash, id, label, max_uses, uses, created_by, expires_at) VALUES ($1, $1, 'Alder cousins', $2, $3, 'admin-1', now())", [`g${uses}-${max}`, max, uses]);
      await expect(g(0, 0)).rejects.toThrow();
      await expect(g(0, 51)).rejects.toThrow();
      await expect(g(3, 2)).rejects.toThrow();
      await g(2, 2);
      await expect(db.execute("INSERT INTO fh.invite_use (account_id, invite_id, used_at) VALUES ('a', 'nope', now())")).rejects.toThrow();
      // the API's role may write the new tables (grants run again after a migration)
      expect((await db.query<{ ok: boolean }>("SELECT has_table_privilege('fh_api', 'fh.invite_use', 'INSERT') AS ok"))[0].ok).toBe(true);
      expect((await migrate(db)).applied).toEqual([]);
      await db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('008 (profile edits), 009 (name parts), 010 (the life story), 011 (where a marriage ended) and 012 (change sets) apply on top of a database at 007 that holds people, links, partnerships, suggestions and citations, and leaves every row as it was', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fh-mig-'));
    try {
      for (const f of readdirSync(SCHEMA_DIR)) if (/^00[1-7]_.*\.sql$/.test(f)) copyFileSync(join(SCHEMA_DIR, f), join(dir, f));
      const db = new PgliteDb();
      expect((await migrate(db, { dir })).applied.map((m) => m.slice(0, 3))).toEqual(['001', '002', '003', '004', '005', '006', '007']);
      await db.execute("INSERT INTO fh.person (id, display_name) VALUES ('bea', 'Bea Alder'), ('gus', 'Gus Alder'), ('ivy', 'Ivy Alder')");
      await db.execute("INSERT INTO fh.parent_link (child_id, parent_id, kind, grade) VALUES ('bea', 'gus', 'birth', 'confirmed'), ('bea', 'ivy', 'foster', 'rejected')");
      await db.execute("INSERT INTO fh.partnership (id, person_a_id, person_b_id) VALUES ('gus~ivy', 'gus', 'ivy')");
      await db.execute("INSERT INTO fh.source (id, number, title) VALUES ('s1', 1, 'Parish register')");
      await db.execute("INSERT INTO fh.citation (id, source_id, person_id) VALUES ('c1', 's1', 'bea')");
      await db.execute("INSERT INTO fh.citation (id, source_id, child_id, parent_id) VALUES ('c3', 's1', 'bea', 'gus')");
      await db.execute("INSERT INTO fh.suggestion (id, kind, person_id, summary, sources, author_id) VALUES ('sg1', 'correction', 'bea', 'A date', '[]', 'acct-1')");
      const tables = ['person', 'parent_link', 'partnership', 'source', 'citation', 'suggestion'];
      const before = Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await db.query(`SELECT * FROM fh.${t} ORDER BY 1, 2`)])));
      // (later migrations follow them)
      expect((await migrate(db)).applied.map((m) => m.slice(0, 3))).toEqual(expect.arrayContaining(['008', '009', '010', '011', '012']));
      // every row is as it was, with the new columns empty
      const added: Record<string, string[]> = { person: ['about', 'about_by', 'site_fields', 'nickname', 'narrative', 'narrative_research', 'middle_names', 'birth_middle_names'], parent_link: ['origin'], partnership: ['origin', 'end_place'], source: ['media_id'], citation: ['field'], suggestion: ['other_person_id', 'approvals', 'decided_role', 'batch_id', 'batch_seq', 'decided_via'] };
      for (const t of tables) {
        const after = await db.query<Row>(`SELECT * FROM fh.${t} ORDER BY 1, 2`);
        expect(after.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !added[t].includes(k)))), t).toEqual(before[t]);
        for (const r of after) for (const c of added[t]) expect(r[c], `${t}.${c}`).toBeNull();
      }
      const indexes = (await db.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE schemaname = 'fh' AND tablename = 'suggestion'")).map((r) => r.indexname);
      expect(indexes).toEqual(expect.arrayContaining(['suggestion_person_idx', 'suggestion_other_person_idx', 'suggestion_batch_idx']));
      expect((await migrate(db)).applied).toEqual([]);
      await db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforce the rules of the design: an account needs a person and a person has one account; a citation is for exactly one thing', async () => {
    const db = seededDatabase(fixtureRaw());
    const acct = (id: string, person: string | null) => db.execute("INSERT INTO fh.account (id, person_id, email) VALUES ($1, $2, 'a@family.test')", [id, person]);
    await expect(acct('a1', null)).rejects.toThrow();
    await expect(acct('a1', 'nobody')).rejects.toThrow();
    await acct('a1', 'bea');
    await expect(acct('a2', 'bea')).rejects.toThrow();
    const cite = (cols: string, vals: string) => db.execute(`INSERT INTO fh.citation (id, source_id, ${cols}) VALUES ('c-test', 's1', ${vals})`);
    await expect(db.execute("INSERT INTO fh.citation (id, source_id) VALUES ('c-test', 's1')")).rejects.toThrow();
    await expect(cite('person_id, event_id', "'gus', 'gus:t0'")).rejects.toThrow();
    await expect(cite('child_id', "'gus'")).rejects.toThrow();
    await expect(cite('child_id, parent_id', "'gus', 'nil'")).rejects.toThrow(); // no such link
    await cite('child_id, parent_id', "'gus', 'ned'");
    // the API's own role exists, with no right to the migration record
    expect((await db.query("SELECT 1 FROM pg_roles WHERE rolname IN ('fh_api', 'fh_export')")).length).toBe(2);
    expect((await db.query<{ ok: boolean }>("SELECT has_table_privilege('fh_api', 'fh.person', 'INSERT') AS ok"))[0].ok).toBe(true);
    expect((await db.query<{ ok: boolean }>("SELECT has_table_privilege('fh_api', 'fh.schema_migration', 'INSERT') AS ok"))[0].ok).toBe(false);
    expect((await db.query<{ ok: boolean }>("SELECT has_table_privilege('fh_export', 'fh.person', 'INSERT') AS ok"))[0].ok).toBe(false);
    expect((await db.query<{ ok: boolean }>("SELECT has_table_privilege('fh_export', 'fh.person', 'SELECT') AS ok"))[0].ok).toBe(true);
  });
});

describe('transactions', () => {
  it('are retried on a serialization failure (40001) with backoff, and give up after a few attempts', async () => {
    const conflict = Object.assign(new Error('change conflicts with another transaction (OC000)'), { code: '40001' });
    expect(isRetryable(conflict)).toBe(true);
    expect(isRetryable(Object.assign(new Error('unique'), { code: '23505' }))).toBe(false);
    let calls = 0;
    const retried: number[] = [];
    const out = await withRetry(async () => {
      if (++calls < 3) throw conflict;
      return 'done';
    }, (n) => retried.push(n));
    expect(out).toBe('done');
    expect(retried).toEqual([1, 2]);
    calls = 0;
    await expect(withRetry(async () => { calls++; throw conflict; })).rejects.toBe(conflict);
    expect(calls).toBe(TX_ATTEMPTS);
    // anything else is not retried
    calls = 0;
    await expect(withRetry(async () => { calls++; throw new Error('boom'); })).rejects.toThrow('boom');
    expect(calls).toBe(1);
    for (let attempt = 0; attempt < 10; attempt++) expect(backoffMs(attempt, () => 0.999)).toBeLessThanOrEqual(1000);
    expect(backoffMs(0, () => 0.5)).toBeLessThan(backoffMs(4, () => 0.5));
  });

  it('roll back as a whole, and a retried transaction leaves one result', async () => {
    const db = seededDatabase(fixtureRaw());
    const before = await count(db, 'person');
    await expect(db.tx(async (q) => {
      await q.execute("DELETE FROM fh.citation WHERE person_id = 'gus'");
      throw new Error('stop');
    })).rejects.toThrow('stop');
    expect(await count(db, 'person')).toBe(before);
    expect((await db.query("SELECT 1 FROM fh.citation WHERE person_id = 'gus'")).length).toBeGreaterThan(0);
    let attempt = 0;
    const v0 = await treeVersion(db);
    await db.tx(async (q) => {
      await q.execute('UPDATE fh.tree_version SET version = version + 1 WHERE id = 1');
      if (++attempt === 1) throw Object.assign(new Error('conflict'), { code: '40001' });
    });
    expect(attempt).toBe(2);
    expect(await treeVersion(db)).toBe(v0 + 1);
  });

  it('a plan is cut into transactions under the row limit, in an order that keeps the foreign keys whole; a site change must fit in one', async () => {
    const db = new PgliteDb();
    await migrate(db);
    const plan = new Plan();
    const spec = { table: 'fh.place', key: ['id'], columns: ['id', 'name', 'normalised_name', 'kind', 'country', 'region', 'latitude', 'longitude', 'names_then', 'parent_place_id'] };
    for (let i = 0; i < 950; i++) plan.insert(spec, { id: `pl-${i}`, name: `Place ${i}`, normalised_name: `place ${i}`, kind: null, country: null, region: null, latitude: null, longitude: null, names_then: null, parent_place_id: null });
    await expect(plan.apply(db, { actor: ACTOR, nowMs: Date.now(), atomic: true, maxRows: 300 })).rejects.toBeInstanceOf(PlanTooLargeError);
    expect(await count(db, 'place')).toBe(0);
    const v0 = await treeVersion(db);
    const done = await plan.apply(db, { actor: ACTOR, nowMs: Date.now(), maxRows: 300 });
    expect(done).toEqual({ transactions: 5, rows: 950 });
    expect(await count(db, 'place')).toBe(950);
    // each transaction moved the tree version with it
    expect(await treeVersion(db)).toBe(v0 + 5);
    await db.close();
  });
});

/** Place texts as the research writes them, and the place each names (the same list is in tools/build.test.ts). */
const PLACE_NAME_CASES: [string, string][] = [
  ['Pellham Twp. (1900 census), Ostery Co., Pennsylvania', 'Pellham Twp., Ostery Co., Pennsylvania'],
  ['Ward 3 (east side), Carrow, Ohio', 'Ward 3, Carrow, Ohio'],
  ['Carrow , Ohio', 'Carrow, Ohio'],
  ['Carrow, Ohio.', 'Carrow, Ohio'],
  ['Washington, D.C.', 'Washington, D.C.'],
  ['Washington, D.C. (assumed)', 'Washington, D.C.'],
  ['Washington, D.C.?', 'Washington, D.C.'],
  ['Washington, D.C', 'Washington, D.C.'],
  ['Tarrow, Washington State, U.S.A.', 'Tarrow, Washington, U.S.A.'],
  ['Spokane, washington state (1900 census)', 'Spokane, Washington'],
  ['Washington State', 'Washington'],
  ['Washington State Cemetery, Harwell', 'Washington State Cemetery, Harwell'],
  ['Harwell, Washington Territory', 'Harwell, Washington Territory'],
  ['Washington City', 'Washington City'],
];

describe('records and rows', () => {
  it('reads years, names and places without inventing anything', () => {
    expect([yearIn('c. 1435'), yearIn('3 May 1950'), yearIn('about 12 June'), yearIn('99'), yearIn(undefined)]).toEqual([1435, 1950, null, null, null]);
    expect(splitName('Nora "Nell" (Quill) Sedge')).toEqual({ given: 'Nora', surname: 'Sedge' });
    expect(splitName('Abel Rowan Jr.')).toEqual({ given: 'Abel Jr.', surname: 'Rowan' });
    expect(placeName('Mill Lane Burial Ground, Harwell (probable — service there)')).toBe('Mill Lane Burial Ground, Harwell');
    expect(placeIdOf(placeName('Saint-Étienne, France'))).toBe(placeIdOf('saint etienne  france'));
    expect(placeIdOf('')).toBeNull();
    // both spellings of the state are one place, and the capital is another
    expect(placeIdOf('Spokane, Washington State')).toBe(placeIdOf('Spokane, Washington'));
    expect(placeIdOf('Washington State')).toBe(placeIdOf('Washington'));
    expect(placeIdOf('Washington')).not.toBe(placeIdOf('Washington, D.C.'));
    expect(placeName('Washington', 'US', 'DC')).toBe('Washington, D.C.');
    // a note taken out before a comma leaves no space before it; initials at the end keep their full stop
    // (tools/build.test.ts reads the same cases through the build: the two must agree)
    for (const [written, name] of PLACE_NAME_CASES) expect(placeName(written), written).toBe(name);
    for (const [, name] of PLACE_NAME_CASES) expect(tidyPlaceName(name), name).toBe(name);
    expect(tidyPlaceName('Pellham Twp. , Ostery Co., Pennsylvania')).toBe('Pellham Twp., Ostery Co., Pennsylvania');
    // the id comes from the normalised name, so tidying a name never moves a place to another row
    for (const [written, name] of PLACE_NAME_CASES) expect(placeIdOf(name), written).toBe(placeIdOf(written.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')));
    expect(livedPlaces('Millbrook, Ohio → Harwell, Ohio; Tarrow')).toEqual(['Millbrook, Ohio', 'Harwell, Ohio', 'Tarrow']);
    const parts = personRows({ id: 'x', name: 'X Y', parents: [], spouses: [], src: [], born: { d: '1900', p: 'Leeds, England', cc: 'GB', rg: 'ENG' }, died: { d: '1970', p: 'York' }, lived: 'Leeds → York' });
    expect([...parts.places]).toEqual([['Leeds, England', { country: 'GB', region: 'ENG' }], ['York', { country: null, region: null }], ['Leeds', { country: null, region: null }]]);
    expect(parts.events.map((e) => [e.kind, e.origin, e.place_text])).toEqual([['residence', 'lived', 'Leeds'], ['residence', 'lived', 'York']]);
  });

  it('a record taken apart and put back together is the same record, for every person of the fixture family', () => {
    const people = fixtureRaw().people;
    const parts = people.map((p) => personRows(p));
    const sides = new Map(parts.flatMap((x) => x.spouses).map((s) => [`${s.personId}>${s.otherId}`, s]));
    const partnerships = new Map<string, ReturnType<typeof partnershipRow>>();
    for (const s of sides.values()) {
      const row = partnershipRow(s, sides.get(`${s.otherId}>${s.personId}`));
      partnerships.set(row.id, row);
    }
    const cites = parts.flatMap((x) => x.citations);
    const back = assemblePeople(
      {
        people: parts.map((x) => x.person),
        links: parts.flatMap((x) => x.links),
        partnerships: [...partnerships.values()],
        personCitations: cites.filter((c) => c.person_id).map((c) => ({ person_id: c.person_id as string, number: Number(c.source_id.slice(1)) })),
        events: parts.flatMap((x) => x.events),
        eventCitations: cites.filter((c) => c.event_id).map((c) => ({ event_id: c.event_id as string, number: Number(c.source_id.slice(1)) })),
        names: parts.flatMap((x) => x.names),
      },
      { heavy: true },
    );
    const strip = ({ media: _m, photo: _p, ...rest }: Person) => rest;
    for (let i = 0; i < people.length; i++) {
      const want = strip(people[i]);
      // a marriage is one row: someone married to a person who does not name them back is still their spouse
      if (people[i].id === 'rex' || people[i].id === 'val' || people[i].id === 'abe') continue;
      expect(strip(back[i]), people[i].id).toEqual({ ...withStory(want), gen: want.gen ?? null });
    }
  });
});

describe('import', () => {
  it('the fixture family comes back out of SQL as it went in, profile by profile', async () => {
    const raw = full();
    const db = seededDatabase(raw);
    const fromJson = buildSnapshot(raw, [], 'json');
    const tree = createTreeService({ db, now: Date.now });
    const fromSql = await tree.get();
    for (const p of fromJson.index.people) {
      // (see above: spouses are two-way in the database)
      if (['rex', 'val', 'abe', 'ivy'].includes(p.id)) continue;
      // the database also serves the name in parts and how each partner link stands (the fixture records carry neither)
      const got = (await tree.person(p.id))!;
      const { given: _given, surname: _surname, surnameAtBirth: _atBirth, unions: _unions, ...person } = got.person;
      const want = personDetail(fromJson, p.id)!;
      expect({ ...got, person }, p.id).toEqual({ ...want, person: withStory(want.person) });
    }
    expect(fromSql.sources).toEqual(fromJson.sources);
    expect(fromSql.media).toEqual(fromJson.media);
    expect(fromSql.service).toEqual(fromJson.service);
    expect(fromSql.visit).toEqual(fromJson.visit);
    expect(fromSql.actions).toEqual(fromJson.actions);
    expect(fromSql.walls).toEqual(fromJson.walls);
    expect([...fromSql.copies]).toEqual([...fromJson.copies]);
    // chapters come back in the common format: the build's blocks converted, nothing else changed
    for (const s of fromJson.stories) expect(await tree.story(s.slug)).toEqual({ ...s, body: convertLegacyBody(s.body) });
    // places: one row per normalised name, a country only where the record gave one, never a coordinate
    expect(Number((await db.query<{ n: number }>('SELECT count(*) AS n FROM fh.place WHERE latitude IS NOT NULL OR longitude IS NOT NULL'))[0].n)).toBe(0);
    expect((await db.query<{ n: number }>('SELECT count(*) AS n FROM (SELECT normalised_name FROM fh.place GROUP BY normalised_name HAVING count(*) > 1) d'))[0].n).toBe(0);
    expect((await db.query<{ country: string }>("SELECT country FROM fh.place WHERE name = 'Leeds, England'"))[0].country).toBe('GB');
  });

  it('is idempotent on the invented family in sample/: a second run changes nothing', async () => {
    const dir = join(import.meta.dirname, '..', '..', '..', 'sample');
    if (!existsSync(join(dir, 'site', 'data', 'people.json'))) return; // the sample is built by tools/build.ts (CI does it before the tests)
    const ws = readWorkspace(dir);
    const db = new PgliteDb();
    await migrate(db);
    const first = await importWorkspace(db, ws, { nowMs: Date.now() });
    expect(first.people).toMatchObject({ created: ws.people.length, updated: 0, unchanged: 0 });
    expect(first.sources.created).toBe(ws.sources.length);
    expect(first.applied!.rows).toBeGreaterThan(ws.people.length);
    const tables = ['person', 'parent_link', 'partnership', 'event', 'citation', 'place', 'source', 'source_file', 'media', 'media_person', 'story', 'story_person', 'branch', 'document', 'change_log'];
    const before = Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await count(db, t)])));
    const version = await treeVersion(db);
    const stamps = await db.query('SELECT id, updated_at FROM fh.person ORDER BY id');
    expect(before.person).toBe(ws.people.length);
    expect(before.change_log).toBeGreaterThanOrEqual(ws.people.length + ws.sources.length);

    const second = await importWorkspace(db, ws, { nowMs: Date.now() + 60_000 });
    expect(second.applied).toBeNull();
    expect(second.tables).toEqual({});
    expect(second.people).toMatchObject({ created: 0, updated: 0, unchanged: ws.people.length });
    expect(Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await count(db, t)])))).toEqual(before);
    expect(await treeVersion(db)).toBe(version);
    expect(await db.query('SELECT id, updated_at FROM fh.person ORDER BY id')).toEqual(stamps);
    await db.close();
  });

  it('a changed record is updated in place and logged as an import; an unchanged one keeps what an admin did to it', async () => {
    const raw = fixtureRaw();
    const db = seededDatabase(raw);
    const logBefore = await count(db, 'change_log');
    // an administrator grades one link and gives a place its coordinates
    await db.execute("UPDATE fh.parent_link SET grade = 'probable', evidence = 'Baptism register' WHERE child_id = 'gus' AND parent_id = 'ned'");
    await db.execute("UPDATE fh.place SET latitude = 53.8, longitude = -1.55 WHERE name = 'Leeds, England'");
    const changed = { ...raw, people: raw.people.map((p) => (p.id === 'nil' ? { ...p, name: 'Nil Stonewall', src: [1], timeline: [{ d: '1920', t: 'Apprenticed', s: [2] }] } : p)) };
    const report = await importWorkspace(db, changed, { nowMs: Date.now() });
    expect(report.people).toMatchObject({ created: 0, updated: 1 });
    expect(report.tables['fh.person']).toEqual({ insert: 0, update: 1, delete: 0 });
    const entries = await db.query<{ action: string; actor: string; before: Person; after: Person }>("SELECT action, actor, before, after FROM fh.change_log WHERE table_name = 'person' AND row_id = 'nil' ORDER BY id DESC");
    expect(entries.length).toBe(2);
    expect(entries[0]).toMatchObject({ action: 'import', actor: 'import' });
    expect(entries[0].before.name).toBe('Nil Stone');
    expect(entries[0].after.name).toBe('Nil Stonewall');
    expect(await count(db, 'change_log')).toBe(logBefore + 1);
    const { people } = await loadPeopleFull(db, ['nil', 'gus']);
    expect(people.get('nil')).toMatchObject({ name: 'Nil Stonewall', src: [1], timeline: [{ d: '1920', t: 'Apprenticed', s: [2] }] });
    // untouched by the import, the admin's work stands
    expect((await db.query("SELECT grade, evidence FROM fh.parent_link WHERE child_id = 'gus' AND parent_id = 'ned'"))[0]).toEqual({ grade: 'probable', evidence: 'Baptism register' });
    expect(Number((await db.query<{ latitude: number }>("SELECT latitude FROM fh.place WHERE name = 'Leeds, England'"))[0].latitude)).toBe(53.8);
    // and going back to the first build is one more logged update
    const back = await importWorkspace(db, raw, { nowMs: Date.now() });
    expect(back.people.updated).toBe(1);
    expect((await loadPeopleFull(db, ['nil'])).people.get('nil')!.timeline).toBeUndefined();
    expect(await count(db, 'event')).toBe(await count(seededDatabase(raw), 'event'));
  });

  it('writing a record plans only what differs', async () => {
    const db = seededDatabase(fixtureRaw());
    const gus = (await loadPeopleFull(db, ['gus'])).people.get('gus') as Person;
    const same = new Plan();
    expect((await planPeople(db, same, [gus])).unchanged).toEqual(['gus']);
    expect(same.isEmpty).toBe(true);
    const plan = new Plan();
    await planPeople(db, plan, [{ ...gus, spouses: [], src: [2] }]);
    expect(plan.summary()).toEqual({ 'fh.person': { insert: 0, update: 1, delete: 0 }, 'fh.partnership': { insert: 0, update: 0, delete: 1 }, 'fh.citation': { insert: 0, update: 1, delete: 1 } });
    expect(hashOf({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(hashOf({ a: [2, { c: 2, d: 1 }], b: 1 }));
  });
});

describe('import and what was changed on the site', () => {
  const ADMIN = { sub: 'admin-1', isAdmin: true } as unknown as SessionUser;
  /** The fixture family as a new build of the research would have it: `id`'s record changed by `change`. */
  const rebuilt = (raw: RawData, id: string, change: Partial<Person>): RawData => ({ ...raw, people: raw.people.map((p) => (p.id === id ? { ...p, ...change } : p)) });
  const linkRow = async (t: TestApp, child: string, parent: string) => (await t.db.query<Row>('SELECT kind, grade, origin FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2', [child, parent]))[0];

  it('a field changed on the site stays when the research changes the person; the research\'s new value is kept beside it; an undo takes the mark away', async () => {
    const t = makeApp();
    const raw = fixtureRaw();
    await t.app.deps.admin.editPerson(ADMIN, 'gus', { fields: { born: { d: '4 May 1950' } } });
    const marks = (await t.db.query<{ site_fields: Record<string, { was: unknown; by: string }> }>("SELECT site_fields FROM fh.person WHERE id = 'gus'"))[0].site_fields;
    expect(marks['born.d']).toMatchObject({ was: '3 May 1950', by: 'admin-1' });
    // the administrator takes the edit back: the record's value returns and the mark goes with it
    const edit = (await t.app.deps.admin.changes({ table: 'person', rowId: 'gus' })).find((c) => c.actor === 'account');
    await t.app.deps.admin.undo(ADMIN, edit!.id, {});
    expect((await t.db.query<{ site_fields: unknown }>("SELECT site_fields FROM fh.person WHERE id = 'gus'"))[0].site_fields).toBeNull();
    expect(((await loadPeopleFull(t.db, ['gus'])).people.get('gus') as Person).born?.d).toBe('3 May 1950');
    await t.app.deps.admin.editPerson(ADMIN, 'gus', { fields: { born: { d: '4 May 1950' } } });
    // the research changes something else about him: his summary comes in, his date of birth stays the site's
    const report = await importWorkspace(t.db, rebuilt(raw, 'gus', { summary: 'A beekeeper and a carpenter.' }), { nowMs: t.now() });
    expect(report.people.updated).toBe(1);
    expect(report.siteKept).toMatchObject({ people: 1, fields: 1, alternates: 0 });
    let gus = (await loadPeopleFull(t.db, ['gus'])).people.get('gus') as Person;
    expect(gus).toMatchObject({ summary: 'A beekeeper and a carpenter.', born: { d: '4 May 1950', p: 'Leeds, England' } });
    // the research now says a third thing: the page keeps the site's value, and the research's is a rival value
    const again = await importWorkspace(t.db, rebuilt(raw, 'gus', { summary: 'A beekeeper and a carpenter.', born: { ...raw.people.find((p) => p.id === 'gus')!.born, d: '5 May 1950' } }), { nowMs: t.now() });
    expect(again.siteKept).toMatchObject({ fields: 1, alternates: 1 });
    // and the same build once more changes nothing
    const same = await importWorkspace(t.db, rebuilt(raw, 'gus', { summary: 'A beekeeper and a carpenter.', born: { ...raw.people.find((p) => p.id === 'gus')!.born, d: '5 May 1950' } }), { nowMs: t.now() });
    expect(same.applied).toBeNull();
    gus = (await loadPeopleFull(t.db, ['gus'])).people.get('gus') as Person;
    expect(gus.born?.d).toBe('4 May 1950');
    expect(await t.db.query("SELECT field, value_text, preferred_text, origin FROM fh.alternate_fact WHERE subject_id = 'gus'")).toEqual([{ field: 'birth_date', value_text: '5 May 1950', preferred_text: '4 May 1950', origin: 'import-kept' }]);
  });

  it('a parent link, a partnership and a citation of a source made on the site stay when the research changes the person', async () => {
    const t = makeApp();
    const raw = fixtureRaw();
    await t.app.deps.admin.putLink(ADMIN, { childId: 'nil', parentId: 'hal', kind: 'birth', grade: 'probable' });
    await t.app.deps.admin.putPartnership(ADMIN, { a: 'nil', b: 'zed', startDate: '1925' });
    const source = await t.app.deps.admin.putSource(ADMIN, { title: 'A letter in the family papers', url: 'https://example.org/letter' });
    await t.app.deps.admin.addCitation(ADMIN, { source: source.n, personId: 'nil', note: 'Names his father' });
    expect(await linkRow(t, 'nil', 'hal')).toMatchObject({ origin: 'site' });
    const report = await importWorkspace(t.db, rebuilt(raw, 'nil', { name: 'Nil Stonewall' }), { nowMs: t.now() });
    expect(report.people.updated).toBe(1);
    expect(report.siteKept).toMatchObject({ links: 1, partnerships: 1, citations: 1 });
    expect(await linkRow(t, 'nil', 'hal')).toEqual({ kind: 'birth', grade: 'probable', origin: 'site' });
    expect((await t.db.query("SELECT start_date, origin FROM fh.partnership WHERE id = 'nil~zed'"))).toEqual([{ start_date: '1925', origin: 'site' }]);
    expect(await t.db.query("SELECT source_id, note FROM fh.citation WHERE person_id = 'nil'")).toEqual([{ source_id: `s${source.n}`, note: 'Names his father' }]);
    const nil = (await loadPeopleFull(t.db, ['nil'])).people.get('nil') as Person;
    expect(nil).toMatchObject({ name: 'Nil Stonewall', parents: ['hal'], spouses: [{ id: 'zed' }], src: [source.n] });
  });

  it('no writer deletes or revives what the record cannot express: a rejected or foster link, a rejected partnership (no longer a spouse)', async () => {
    const t = makeApp();
    const raw = fixtureRaw();
    await t.app.deps.admin.putLink(ADMIN, { grade: 'rejected' }, { childId: 'gus', parentId: 'ned' });
    await t.app.deps.admin.putLink(ADMIN, { childId: 'nil', parentId: 'abe', kind: 'foster' });
    await t.app.deps.admin.putPartnership(ADMIN, { grade: 'rejected' }, 'ada~ned');
    expect(((await t.app.deps.tree.person('ned'))!.person.spouses)).toEqual([]);
    // an administrator rewrites each record through the editor
    await t.app.deps.admin.editPerson(ADMIN, 'gus', { fields: { summary: 'A beekeeper, son of Ada.' } });
    await t.app.deps.admin.editPerson(ADMIN, 'nil', { fields: { summary: 'Fostered.' } });
    await t.app.deps.admin.editPerson(ADMIN, 'ned', { fields: { summary: 'Married once.' } });
    expect(await linkRow(t, 'gus', 'ned')).toMatchObject({ kind: 'birth', grade: 'rejected' });
    expect(await linkRow(t, 'nil', 'abe')).toMatchObject({ kind: 'foster' });
    expect((await t.db.query("SELECT grade FROM fh.partnership WHERE id = 'ada~ned'"))).toEqual([{ grade: 'rejected' }]);
    // and the research, which still names ned as gus's father and ada as ned's wife, does not bring either back
    await importWorkspace(t.db, rebuilt(rebuilt(raw, 'gus', { summary: 'Research says more.' }), 'ned', { summary: 'Research says more.' }), { nowMs: t.now() });
    expect(await linkRow(t, 'gus', 'ned')).toMatchObject({ grade: 'rejected' });
    expect(((await loadPeopleFull(t.db, ['gus'])).people.get('gus') as Person).parents).toEqual(['ada']);
    expect((await t.db.query("SELECT grade FROM fh.partnership WHERE id = 'ada~ned'"))).toEqual([{ grade: 'rejected' }]);
  });
});

describe('export', () => {
  it('writes every table as newline-delimited JSON under exports/<date>/, with a manifest written last', async () => {
    const db = seededDatabase(full());
    const objects = new Map<string, { body: string; type: string }>();
    const order: string[] = [];
    const result = await exportAll(db, async (key, body, type) => {
      objects.set(key, { body, type });
      order.push(key);
    }, { prefix: 'exports/', date: '2026-06-01', startedAt: '2026-06-01T08:15:00.000Z' });
    expect(result.prefix).toBe('exports/2026-06-01/');
    expect([...objects.keys()].sort()).toEqual([...EXPORT_TABLES.map((t) => `exports/2026-06-01/${t.table}.ndjson`), 'exports/2026-06-01/manifest.json'].sort());
    expect(order[order.length - 1]).toBe('exports/2026-06-01/manifest.json');
    const people = objects.get('exports/2026-06-01/person.ndjson')!.body.trimEnd().split('\n').map((l) => JSON.parse(l) as { id: string; display_name: string });
    expect(people.length).toBe(fixtureRaw().people.length);
    expect(people.find((p) => p.id === 'gus')!.display_name).toBe('Gus Alder');
    const manifest = JSON.parse(objects.get('exports/2026-06-01/manifest.json')!.body) as { tables: Record<string, number> };
    for (const t of EXPORT_TABLES) expect(manifest.tables[t.table], t.table).toBe(await count(db, t.table));
    expect(manifest.tables.person).toBe(people.length);
    await expect(exportAll(db, async () => undefined, { prefix: 'exports/', date: '../x', startedAt: '' })).rejects.toThrow();
  });
});
