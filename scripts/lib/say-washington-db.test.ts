/* npx tsx --test scripts/lib/say-washington-db.test.ts   (scripts/say-washington.ts on a database in this process, on invented data) */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { PLACE_USES } from '../../services/api/src/core/waiting';
import { EXPORT_TABLES } from '../../services/api/src/db/export';
import { migrate } from '../../services/api/src/db/migrate';
import { PgliteDb } from '../../services/api/src/db/pglite';
import { normalisePlace, placeIdOf, sha256 } from '../../services/api/src/db/records';
import type { Row } from '../../services/api/src/db/types';
import { LEFT_COLUMNS, LEFT_TABLES, TEXTS, isPlumbing, sayWashingtonInDb } from './say-washington-db';

const NOW = Date.parse('2026-12-28T12:00:00Z');
/* a place as it was keyed before the two spellings were one */
const oldNorm = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const oldId = (name: string): string => `pl-${sha256(oldNorm(name)).slice(0, 20)}`;
const SPOKANE = oldId('Spokane, Washington State'), HARWELL = oldId('Harwell, Washington State'), STATE = oldId('Washington State'), BARE = oldId('Washington'), DUNMERE = oldId('Dunmere, Washington State');

let base: Blob | File;
const open: PgliteDb[] = [];
before(async () => {
  const db = new PgliteDb();
  await migrate(db);
  base = await db.snapshot();
  await db.close();
});
after(async () => { for (const db of open) await db.close(); });

async function put(db: PgliteDb, table: string, ...rows: Row[]): Promise<void> {
  for (const r of rows) {
    const names = Object.keys(r);
    await db.execute(`INSERT INTO fh.${table} (${names.join(', ')}) VALUES (${names.map((_n, i) => `$${i + 1}`).join(', ')})`, names.map((n) => r[n]));
  }
}
const place = (name: string, more: Row = {}): Row => ({ id: oldId(name), name, normalised_name: oldNorm(name), country: 'US', region: 'WA', ...more });

/** A record that says "Washington State" everywhere it can, each referencing column pointing at the place that is renamed. */
async function world(): Promise<PgliteDb> {
  const db = new PgliteDb({ from: base });
  open.push(db);
  await put(db, 'place',
    // renamed; merged onto the row that has the name already; the state alone; the capital written bare, which has the id the state is to have
    place('Spokane, Washington State', { latitude: 47.6, longitude: -117.4, updated_by: 'somebody' }),
    place('Harwell, Washington State', { latitude: 46, longitude: -119, kind: 'town' }), place('Harwell, Washington', { country: null, region: null }),
    place('Washington State'), place('Washington', { region: 'DC' }),
    // the name is taken by a place in another region
    place('Dunmere, Washington State'), place('Dunmere, Washington', { region: 'DC' }),
    // left: a proper name, an old name, another state
    place('Washington State Cemetery, Tarrow'), place('Washington Territory'), place('Millbrook, Ohio', { region: 'OH' }));
  await db.execute('UPDATE fh.place SET parent_place_id = $1 WHERE name = $2', [SPOKANE, 'Millbrook, Ohio']);
  await db.execute('UPDATE fh.place SET parent_place_id = $1 WHERE name = $2', [oldId('Harwell, Washington'), 'Harwell, Washington State']);
  await put(db, 'person',
    { id: 'gus', display_name: 'Gus Alder', birth_place: 'Spokane, Washington State', birth_place_id: SPOKANE, death_place: 'Harwell, Washington State', death_place_id: HARWELL, burial_place: 'Washington State Cemetery, Tarrow', burial_place_id: SPOKANE, lived: 'Spokane, Washington State → Tarrow, Ohio',
      summary: 'Born in Washington State.', narrative: 'Born in Washington State. See the Washington State Archives.', biography: ['He left Washington state in 1900.', 'Washington State University'], change_note: 'State of Washington',
      site_fields: { 'born.p': { at: null, by: 'x', was: 'Harwell, WASHINGTON STATE' }, narrative: { at: null, by: 'x', was: 'In Washington State.' }, name: { at: null, by: 'x', was: 'Washington State Gus' } } },
    { id: 'abe', display_name: 'Abe Alder', death_place: 'Washington', death_place_id: BARE });
  await put(db, 'source', { id: 's1', number: 1, title: 'Washington State census', says: 'Lists him in Washington State.', quote: 'a farm in Washington State' }, { id: 's2', number: 2, title: 'Washington State Death Records' });
  await put(db, 'event', { id: 'e1', person_id: 'gus', place_id: SPOKANE, place_text: 'Spokane, Washington State', text: 'Moved to Washington State', detail: { office: 'clerk, Washington State' } });
  await put(db, 'organization', { id: 'org-mill', name: 'Mill of Washington State', place_id: SPOKANE });
  await put(db, 'repository', { id: 'r1', name: 'Washington State Library', place_id: SPOKANE });
  await put(db, 'occupation', { id: 'o1', person_id: 'gus', title: 'Carpenter', place_id: SPOKANE, place_text: 'Spokane, Washington State' });
  await put(db, 'media', { id: 'm1', s3_key: 'media/Washington State.jpg', caption: 'The farm, Washington State', place_id: SPOKANE, place_text: 'Spokane, Washington State', transcription: 'Washington State' });
  await put(db, 'journey', { id: 'j1', title: 'To Washington State', from_place_id: SPOKANE, from_text: 'Spokane, Washington State', to_place_id: STATE, to_text: 'Washington State' });
  await put(db, 'journey_stop', { journey_id: 'j1', seq: 1, place_id: SPOKANE, place_text: 'Spokane, Washington State' });
  await put(db, 'conflict', { id: 'c1', name: 'A war' });
  await put(db, 'battle', { id: 'b1', conflict_id: 'c1', name: 'A battle', place_id: SPOKANE, place_text: 'Spokane, Washington State' });
  await put(db, 'enslaved_record', { id: 'n1', name_as_written: 'Hal', description: 'taken to Washington State', search_text: 'hal taken to washington state', place_id: SPOKANE, place_text: 'Spokane, Washington State' });
  await put(db, 'place_to_visit', { id: 'v1', title: 'A mill', town: 'Harwell', region: 'Washington State', place_id: HARWELL }, { id: 'v2', title: 'A gate', place_id: DUNMERE, region: 'Washington State' });
  await put(db, 'story', { slug: 'first', title: 'Washington State', body_md: '## Washington State\nWe left.' }, { slug: 'second', title: 'Second' });
  await put(db, 'story_place', { story_slug: 'first', target: SPOKANE, place_id: SPOKANE }, { story_slug: 'second', target: HARWELL, place_id: HARWELL }, { story_slug: 'second', target: oldId('Harwell, Washington'), place_id: oldId('Harwell, Washington') });
  await put(db, 'document', { kind: 'wall', id: 'gus', body: { where: { place: 'Washington State', quote: 'Washington State' } } }, { kind: 'action-note', id: 'a#1', body: { text: 'Washington State' } });
  await put(db, 'change_log', { id: 'l1', at: '2026-01-01', table_name: 'person', row_id: 'gus', action: 'update', before: { p: 'Washington State' }, after: { p: 'Spokane, Washington State' }, detail: { a: 'Washington State' } });
  await put(db, 'suggestion', { id: 'g1', kind: 'profile', summary: 'Washington State', proposed: { p: 'Washington State' }, sources: [], author_id: 'x' });
  return db;
}
/** Everything the database holds, but the moments its rows were written and the counter. */
async function dump(db: PgliteDb): Promise<Record<string, Row[]>> {
  const out: Record<string, Row[]> = {};
  for (const { table, key } of EXPORT_TABLES) if (table !== 'tree_version') out[table] = (await db.query<Row>(`SELECT * FROM fh.${table} ORDER BY ${key.join(', ')}`)).map(({ created_at: _c, updated_at: _u, ...r }) => r);
  return out;
}
const version = async (db: PgliteDb): Promise<number> => Number((await db.query<{ version: number }>('SELECT version FROM fh.tree_version WHERE id = 1'))[0]!.version);
const placeOf = async (db: PgliteDb, name: string): Promise<Row | undefined> => (await db.query<Row>('SELECT * FROM fh.place WHERE name = $1', [name]))[0];

test('every column of the schema is either changed or left for a reason, and every column that names a place is known', async () => {
  const db = await world();
  const columns = await db.query<{ t: string; c: string }>("SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = 'fh' AND data_type IN ('text', 'jsonb', 'character varying')");
  const open = columns.filter(({ t, c }) => {
    const x = TEXTS[t];
    if (t === 'place') return !['id', 'name', 'normalised_name', 'kind', 'country', 'region', 'names_then', 'parent_place_id', 'updated_by'].includes(c);
    if (!x) return !(t in LEFT_TABLES || columns.filter((y) => y.t === t).every((y) => isPlumbing(y.c) || `${t}.${y.c}` in LEFT_COLUMNS));
    const touched = [...Object.keys(x.places ?? {}), ...(x.words ?? []), ...(x.json ?? [])].includes(c);
    return touched ? `${t}.${c}` in LEFT_COLUMNS : !isPlumbing(c) && !(`${t}.${c}` in LEFT_COLUMNS);
  });
  assert.deepEqual(open.map(({ t, c }) => `${t}.${c}`).sort(), []);
  const there = new Set(columns.map(({ t, c }) => `${t}.${c}`));
  for (const [t, x] of Object.entries(TEXTS)) for (const c of [...Object.entries(x.places ?? {}).flat(), ...(x.words ?? []), ...(x.json ?? [])]) if (c) assert.ok(there.has(`${t}.${c}`), `${t}.${c}`);
  const linked = await db.query<{ t: string; c: string }>("SELECT c.conrelid::regclass::text AS t, a.attname AS c FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey) WHERE c.contype = 'f' AND c.confrelid = 'fh.place'::regclass");
  assert.deepEqual(linked.map((r) => `${r.t.replace('fh.', '')}.${r.c}`).sort(), PLACE_USES.map(([t, c]) => `${t}.${c}`).sort());
});

test('a dry run counts and changes nothing; the run changes; the next one has nothing to do', async () => {
  const db = await world(), was = await dump(db), from = await version(db);
  const dry = await sayWashingtonInDb(db, { nowMs: NOW });
  assert.deepEqual(await dump(db), was);
  assert.equal(await version(db), from);
  assert.deepEqual(dry.places, { renamed: 0, moved: 4, merged: 1, disagree: 0, held: 1, pointers: 18 });
  assert.equal(dry.nothing, false);

  const done = await sayWashingtonInDb(db, { nowMs: NOW, apply: true });
  assert.deepEqual([done.columns, done.places], [dry.columns, dry.places], 'the dry run said what would happen');
  assert.ok((await version(db)) > from, 'the site reads the record again');
  const now = await dump(db);

  const again = await sayWashingtonInDb(db, { nowMs: NOW, apply: true });
  assert.deepEqual([again.nothing, again.transactions, again.places.held], [true, 0, 1]);
  assert.deepEqual(await dump(db), now);

  // the texts
  const [gus, abe] = [now.person!.find((p) => p.id === 'gus')!, now.person!.find((p) => p.id === 'abe')!];
  assert.deepEqual([gus.birth_place, gus.death_place, gus.burial_place, gus.lived, gus.change_note], ['Spokane, Washington', 'Harwell, Washington', 'Washington State Cemetery, Tarrow', 'Spokane, Washington → Tarrow, Ohio', 'State of Washington']);
  assert.deepEqual([gus.summary, gus.narrative, gus.biography], ['Born in Washington.', 'Born in Washington. See the Washington State Archives.', ['He left Washington in 1900.', 'Washington State University']]);
  assert.deepEqual(Object.values(gus.site_fields as Record<string, { was: string }>).map((m) => m.was).sort(), ['Harwell, Washington', 'In Washington.', 'Washington State Gus']);
  assert.equal(abe.death_place, 'Washington, D.C.', 'the capital, recorded with its codes');
  assert.deepEqual(now.source!.map((s) => [s.title, s.says, s.quote]), [['Washington census', 'Lists him in Washington.', 'a farm in Washington State'], ['Washington State Death Records', null, null]]);
  assert.deepEqual([now.media![0]!.s3_key, now.media![0]!.transcription, now.media![0]!.caption], ['media/Washington State.jpg', 'Washington State', 'The farm, Washington']);
  assert.equal(now.enslaved_record![0]!.search_text, 'hal taken to washington');
  assert.deepEqual([now.repository![0]!.name, now.organization![0]!.name, now.story![0]!.body_md], ['Washington State Library', 'Mill of Washington', '## Washington\nWe left.']);
  assert.deepEqual(now.document!.map((d) => d.body), [{ text: 'Washington State' }, { where: { place: 'Washington', quote: 'Washington State' } }]);
  // the history stays
  for (const t of ['change_log', 'suggestion']) assert.deepEqual(now[t], was[t]);
  const left = JSON.stringify(Object.entries(now).filter(([t]) => !['change_log', 'suggestion'].includes(t)).map(([, rows]) => rows)).match(/Washington State(?! (Archives|University|Death|Library|Cemetery|Gus))/g);
  assert.equal(left?.length, 6, 'two quotations, a transcription, a file, a member’s note, and the place whose name is taken');
});

test('the shared places have the id of their name, know what both rows knew, and nothing points at a row that is gone', async () => {
  const db = await world();
  await sayWashingtonInDb(db, { nowMs: NOW, apply: true });
  for (const r of await db.query<Row>("SELECT id, name, normalised_name FROM fh.place WHERE name <> 'Dunmere, Washington State'")) assert.deepEqual([r.id, r.normalised_name], [placeIdOf(String(r.name)), normalisePlace(String(r.name))], String(r.name));
  const ids = new Set((await db.query<{ id: string }>('SELECT id FROM fh.place')).map((r) => r.id));
  for (const [t, c] of PLACE_USES) for (const r of await db.query<Row>(`SELECT ${c} AS id FROM fh.${t} WHERE ${c} IS NOT NULL`)) assert.ok(ids.has(String(r.id)), `${t}.${c}`);
  for (const [t, c] of PLACE_USES) if (`${t}.${c}` !== 'journey.to_place_id' && `${t}.${c}` !== 'person.death_place_id') assert.ok((await db.query(`SELECT 1 FROM fh.${t} WHERE ${c} = $1`, [t === 'place_to_visit' ? placeIdOf('Harwell, Washington') : placeIdOf('Spokane, Washington')])).length, `${t}.${c} was moved`);
  assert.deepEqual(await db.query('SELECT story_slug, target, place_id FROM fh.story_place ORDER BY story_slug'), [['first', 'Spokane, Washington'], ['second', 'Harwell, Washington']].map(([story_slug, name]) => ({ story_slug, target: placeIdOf(name!), place_id: placeIdOf(name!) })));
  const harwell = await placeOf(db, 'Harwell, Washington'), spokane = await placeOf(db, 'Spokane, Washington');
  assert.deepEqual([harwell!.country, harwell!.region, harwell!.latitude, harwell!.kind, harwell!.parent_place_id], ['US', 'WA', 46, 'town', null]);
  assert.deepEqual([spokane!.latitude, spokane!.longitude, spokane!.updated_by], [47.6, -117.4, 'somebody']);
  assert.deepEqual([(await placeOf(db, 'Washington'))!.region, (await placeOf(db, 'Washington, D.C.'))!.region], ['WA', 'DC']);
  assert.deepEqual([(await db.query<Row>("SELECT death_place_id FROM fh.person WHERE id = 'abe'"))[0]!.death_place_id, (await db.query<Row>("SELECT to_place_id FROM fh.journey WHERE id = 'j1'"))[0]!.to_place_id], [placeIdOf('Washington, D.C.'), placeIdOf('Washington')]);
  // a place whose new name belongs to a place in another region stays, with what points at it
  assert.equal((await placeOf(db, 'Dunmere, Washington State'))!.id, DUNMERE);
  assert.equal((await db.query<Row>("SELECT place_id FROM fh.place_to_visit WHERE id = 'v2'"))[0]!.place_id, DUNMERE);
});

test('what both rows say differently: the row that is there already is kept, and it is counted', async () => {
  const db = await world();
  await db.execute('UPDATE fh.place SET latitude = 1, longitude = 2 WHERE id = $1', [oldId('Harwell, Washington')]);
  assert.equal((await sayWashingtonInDb(db, { nowMs: NOW, apply: true })).places.disagree, 1);
  const harwell = await placeOf(db, 'Harwell, Washington');
  assert.deepEqual([harwell!.latitude, harwell!.longitude, harwell!.kind], [1, 2, 'town']);
});

test('a run cut short after any of its transactions is finished by the next, with the same result; so are small transactions', async () => {
  const whole = await world();
  const { transactions } = await sayWashingtonInDb(whole, { nowMs: NOW, apply: true });
  const want = await dump(whole);
  assert.ok(transactions > 10);
  for (const stop of [1, Math.floor(transactions / 2), transactions - 3, transactions - 2, transactions - 1]) {
    const db = await world();
    let n = 0;
    await assert.rejects(sayWashingtonInDb(db, { nowMs: NOW, apply: true, after: () => { if (++n === stop) throw new Error('cut short'); } }), /cut short/);
    await sayWashingtonInDb(db, { nowMs: NOW, apply: true });
    assert.deepEqual(await dump(db), want, `after ${stop}`);
  }
  const small = await world();
  await sayWashingtonInDb(small, { nowMs: NOW, apply: true, maxRows: 1 });
  assert.deepEqual(await dump(small), want);
});

test('a move that was left between two of its own transactions goes on from there', async () => {
  const db = await world(), whole = await world();
  await sayWashingtonInDb(whole, { nowMs: NOW, apply: true });
  // as such a move leaves it: the new row is there, some of the pointers are on it, the old row still has the rest
  await put(db, 'place', { ...place('Spokane, Washington'), latitude: 47.6, longitude: -117.4, updated_by: 'somebody' });
  await db.execute('UPDATE fh.event SET place_id = $1', [placeIdOf('Spokane, Washington')]);
  await sayWashingtonInDb(db, { nowMs: NOW, apply: true });
  assert.deepEqual(await dump(db), await dump(whole));
});
