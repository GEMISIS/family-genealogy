/**
 * First and middle names, now and at birth, over the API: how a stored row reads, what a change does and
 * who decides it, the search, the assistants, the import and the migration. Fixture family as elsewhere.
 */
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { composeName, parseName } from '../src/core/name-parts';
import { importWorkspace, readWorkspace } from '../src/db/importer';
import { SCHEMA_DIR, migrate, readMigrations } from '../src/db/migrate';
import { PgliteDb } from '../src/db/pglite';
import type { Row } from '../src/db/types';
import type { TestApp } from './fixtures';
import { Client, fixtureRaw, inviteFor, lendRights, makeApp, seededDatabase, signInAdmin, signUpRelative, asAssistant } from './fixtures';

const register = [{ title: 'Marriage register', url: 'https://example.org/register/7' }];
type Changes = Record<string, Record<string, unknown>>;
const rebuilt = (changes: Changes) => {
  const raw = fixtureRaw();
  return { ...raw, people: raw.people.map((p) => (changes[p.id] ? { ...p, ...changes[p.id] } : p)) };
};

/** The app over a family whose records are changed. Pip's father is an Alder, so "Alder" inside her name is derived; Ivy's surname at birth is recorded by a change. */
async function world(changes: Changes = {}) {
  const t = makeApp({ raw: rebuilt(changes), memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const page = async (id: string, c: Client = admin) => (await c.get(`/api/people/${id}/profile`)).body;
  const change = async (id: string, fields: Record<string, unknown>, c: Client = admin, extra: Record<string, unknown> = {}) => {
    const h = (await page(id, c)).header;
    return c.post(`/api/people/${id}/profile/changes`, { op: { op: 'fields', fields, was: Object.fromEntries(Object.keys(fields).map((k) => [k, h[k].value])) }, ...extra });
  };
  return {
    t,
    admin,
    page,
    change,
    ask: async (id: string) => (await admin.get(`/api/people/${id}`)).body.person,
    marks: async (id: string) => Object.keys(((await t.db.query<Row>('SELECT site_fields FROM fh.person WHERE id = $1', [id]))[0].site_fields ?? {}) as object).sort(),
    reimport: async () => {
      const report = await importWorkspace(t.db, rebuilt(changes), { nowMs: t.now() });
      t.app.deps.tree.invalidate();
      return report;
    },
  };
}
const row = async (t: TestApp, id: string) => (await t.db.query<Row>('SELECT * FROM fh.person WHERE id = $1', [id]))[0];
const ok = (r: { status: number; body: unknown }, status = 200) => expect(r.status, JSON.stringify(r.body).slice(0, 400)).toBe(status);

describe('reading first and middle names', () => {
  it('from the name where nobody has set them, saying so; the name at birth where the name says it plainly', async () => {
    const w = await world({ gus: { name: 'Gus James Alder' }, pip: { name: 'Pip Ann Alder Rowan' } });
    expect(await w.ask('gus')).toMatchObject({ given: 'Gus', middle: 'James', middleDerived: true, surname: 'Alder' });
    expect((await w.ask('gus')).nameAtBirth).toBeUndefined();
    // the surname at birth is derived from a parent here: it is a middle name now, and those before it are the middle names at birth
    expect(await w.ask('pip')).toMatchObject({ given: 'Pip', middle: 'Ann Alder', surname: 'Rowan', birthSurname: 'Alder', birthMiddle: 'Ann', birthMiddleDerived: true, nameAtBirth: 'Pip Ann Alder' });
    const { header, facts } = await w.page('pip');
    expect(header).toMatchObject({ given: { value: 'Pip', reading: 'derived' }, middle: { key: 'field:middle', value: 'Ann Alder', reading: 'derived', editable: true }, birthMiddle: { key: 'field:birthMiddle', value: 'Ann', reading: 'derived' }, birthSurname: { value: null, derived: 'Alder' }, nameAtBirth: 'Pip Ann Alder' });
    expect(facts.filter((f: { label: string }) => /name/i.test(f.label)).map((f: { label: string; value: unknown }) => [f.label, f.value])).toEqual([
      ['Name', 'Pip Ann Alder Rowan'], ['First name', 'Pip'], ['Middle names', 'Ann Alder'], ['Surname', 'Rowan'], ['Nickname', null], ['Middle names at birth', 'Ann'], ['Birth surname', null],
    ]);
    // the light records carry none of it
    const index = (await w.admin.get('/api/index')).body;
    const pip = ((Array.isArray(index) ? index : index.people) as Row[]).find((p) => p.id === 'pip')!;
    for (const k of ['given', 'middle', 'middleDerived', 'birthMiddle', 'birthMiddleDerived', 'nameAtBirth']) expect(pip[k], k).toBeUndefined();
  });

  it('given names set on the site before first and middle names were told apart stay whole, as the first name, until someone moves the words', async () => {
    const w = await world({ gus: { name: 'Gus James Alder' } });
    // as the earlier code stored them
    await w.t.db.execute("UPDATE fh.person SET given_names = 'Augustus James', site_fields = $1 WHERE id = 'gus'", [{ 'part.given': { at: '2026-12-20T00:00:00.000Z', by: null } }]);
    await w.t.db.execute('UPDATE fh.tree_version SET version = version + 1');
    w.t.app.deps.tree.invalidate();
    const gus = await w.ask('gus');
    expect([gus.given, gus.middle, gus.name]).toEqual(['Augustus James', undefined, 'Gus James Alder']);
    expect((await w.page('gus')).header).toMatchObject({ given: { value: 'Augustus James', reading: 'set' }, middle: { value: null, reading: 'derived' } });
    expect((await w.reimport()).namePartsFilled).toBe(0);
    ok(await w.change('gus', { given: 'Augustus', middle: 'James' }));
    // the parts put together say what they said before, so the name is left as it is written, and both are kept as set
    expect(await w.ask('gus')).toMatchObject({ name: 'Gus James Alder', given: 'Augustus', middle: 'James' });
    expect(await w.marks('gus')).toEqual(['part.given', 'part.middle']);
  });
});

describe('changing middle names', () => {
  it('a member\'s change of the middle names waits as the name does; first middle names at birth are new information, a change of them waits', async () => {
    const w = await world({ bea: { name: 'Bea Sedge Rowan' } });
    const bea = await signUpRelative(w.t, await inviteFor(w.t, 'bea'), 'bea@family.test', 'Bea', 'Rowan');
    ok(await w.change('bea', { birthSurname: 'Sedge' }));
    expect((await w.page('bea')).header).toMatchObject({ middle: { value: 'Sedge' }, birthMiddle: { value: null }, nameAtBirth: 'Bea Sedge' });
    // as a surname at birth: how the member knows is asked
    const bare = await w.change('bea', { birthMiddle: 'Ann' }, bea);
    expect(bare.body.error).toBe('source_required');
    const born = await w.change('bea', { birthMiddle: 'Ann' }, bea, { sources: register });
    ok(born);
    expect(born.body.change).toMatchObject({ summary: 'Middle names at birth: Ann', state: 'applied' });
    expect(born.body.profile.header).toMatchObject({ name: { value: 'Bea Sedge Rowan' }, birthMiddle: { value: 'Ann', reading: 'set' }, nameAtBirth: 'Bea Ann Sedge' });
    const again = await w.change('bea', { birthMiddle: 'Anna' }, bea, { sources: register });
    ok(again, 202);
    const middle = await w.change('bea', { middle: 'A. Sedge' }, bea);
    ok(middle, 202);
    expect(middle.body.change.summary).toBe('Name: Bea A. Sedge Rowan (middle names: A. Sedge)');
    const review = (await w.page('bea')).review as Row[];
    expect(review.find((r) => r.id === middle.body.change.id)).toMatchObject({ key: 'field:name', before: { name: 'Bea Sedge Rowan', middle: 'Sedge' }, after: { name: 'Bea A. Sedge Rowan', middle: 'A. Sedge' }, critical: true });
    expect(review.find((r) => r.id === again.body.change.id)).toMatchObject({ key: 'field:birthMiddle', before: { birthMiddle: 'Ann' }, after: { birthMiddle: 'Anna' }, critical: true });
    for (const c of [middle, again]) ok(await w.admin.post(`/api/admin/suggestions/${c.body.change.id}/decision`, { decision: 'approve' }));
    expect(await w.ask('bea')).toMatchObject({ name: 'Bea A. Sedge Rowan', middle: 'A. Sedge', birthMiddle: 'Anna', nameAtBirth: 'Bea Anna Sedge' });
    // what the page holds beside the name is the site's: the import leaves it, and finds nothing to do the second time
    await w.reimport();
    const report = await w.reimport();
    expect([report.people.updated, report.namePartsFilled]).toEqual([0, 0]);
    expect(await w.ask('bea')).toMatchObject({ middle: 'A. Sedge', birthMiddle: 'Anna' });
  });

  it('an administrator says a whole marriage in one change, at once; the parts the name says need no mark', async () => {
    const w = await world({ ivy: { name: 'Ivy Ann Sedge' } });
    ok(await w.change('ivy', { middle: 'Sedge', surname: 'Rowan', birthMiddle: 'Ann', birthSurname: 'Sedge' }));
    expect(await w.ask('ivy')).toMatchObject({ name: 'Ivy Sedge Rowan', given: 'Ivy', middle: 'Sedge', surname: 'Rowan', birthMiddle: 'Ann', birthSurname: 'Sedge', nameAtBirth: 'Ivy Ann Sedge' });
    expect(await w.marks('ivy')).toEqual(['name', 'part.birthMiddle']);
    expect(await row(w.t, 'ivy')).toMatchObject({ middle_names: null, birth_middle_names: 'Ann' });
  });

  it('the name at birth stays when the name in use now stops saying it; clearing it clears it', async () => {
    const w = await world({ ivy: { name: 'Ivy Ann Sedge Rowan' } });
    ok(await w.change('ivy', { birthSurname: 'Sedge' }));
    expect(await w.ask('ivy')).toMatchObject({ birthMiddle: 'Ann', birthMiddleDerived: true, nameAtBirth: 'Ivy Ann Sedge' });
    ok(await w.change('ivy', { middle: 'Sedge' }));
    const ivy = await w.ask('ivy');
    expect(ivy).toMatchObject({ name: 'Ivy Sedge Rowan', birthMiddle: 'Ann', nameAtBirth: 'Ivy Ann Sedge' });
    expect(ivy.birthMiddleDerived).toBeUndefined();
    // a name typed whole, too
    ok(await w.change('ivy', { name: 'Ivy Rowan' }));
    expect(await w.ask('ivy')).toMatchObject({ name: 'Ivy Rowan', nameAtBirth: 'Ivy Ann Sedge' });
    expect((await w.ask('ivy')).middle).toBeUndefined();
    ok(await w.change('ivy', { birthMiddle: null }));
    expect((await w.ask('ivy')).birthMiddle).toBeUndefined();
    expect((await w.ask('ivy')).nameAtBirth).toBe('Ivy Sedge');
    // one the name says can be cleared as well, and stays cleared
    ok(await w.change('ivy', { middle: 'Ann Sedge' }));
    expect((await w.ask('ivy')).birthMiddle).toBe('Ann');
    ok(await w.change('ivy', { birthMiddle: null }));
    expect(await w.marks('ivy')).toContain('part.birthMiddle');
    expect((await w.ask('ivy')).nameAtBirth).toBe('Ivy Sedge');
  });

  it('middle names at birth that hold a derived surname say it was a middle name', async () => {
    const w = await world({ pip: { name: 'Pip Alder Rowan' } });
    expect(await w.ask('pip')).toMatchObject({ middle: 'Alder', birthSurname: 'Alder', nameAtBirth: 'Pip Alder' });
    ok(await w.change('pip', { birthMiddle: 'Alder' }));
    const pip = await w.ask('pip');
    expect([pip.name, pip.middle, pip.birthSurname, pip.surnameAtBirth, pip.nameAtBirth]).toEqual(['Pip Alder Rowan', 'Alder', undefined, 'Rowan', undefined]);
  });

  it('a first name of two words is kept as typed; a change that waited since before is read as all the given names', async () => {
    const w = await world({ gus: { name: 'Gus James Alder' }, bea: { name: 'Bea May Alder' } });
    ok(await w.change('gus', { given: 'Gus James' }));
    const gus = await w.ask('gus');
    expect([gus.name, gus.given, gus.middle]).toEqual(['Gus James Alder', 'Gus James', undefined]);
    await w.reimport();
    expect((await w.ask('gus')).given).toBe('Gus James');
    // `was` as the page showed it then
    const bea = await signUpRelative(w.t, await inviteFor(w.t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    const old = await bea.post('/api/people/bea/profile/changes', { op: { op: 'fields', fields: { given: 'Beatrice May' }, was: { given: 'Bea May' } } });
    ok(old, 202);
    expect((await w.page('bea')).review[0]).toMatchObject({ before: { name: 'Bea May Alder', given: 'Bea', middle: 'May' }, after: { name: 'Beatrice May Alder', given: 'Beatrice', middle: 'May' } });
    ok(await w.admin.post(`/api/admin/suggestions/${old.body.change.id}/decision`, { decision: 'approve' }));
    expect(await w.ask('bea')).toMatchObject({ name: 'Beatrice May Alder', given: 'Beatrice', middle: 'May' });
    expect((await w.admin.post('/api/people/bea/profile/changes', { op: { op: 'fields', fields: { given: 'Ted' }, was: { given: 'Edmund' } } })).body.error).toBe('changed_since');
  });

  it('the administrator\'s editor takes and gives them, a change can be taken back, and a merge keeps those at birth', async () => {
    const w = await world({ ivy: { name: 'Ivy Rowan' } });
    const saved = await w.admin.patch('/api/admin/people/ivy', { names: { middle: 'Rose', birthMiddle: 'Ann', birthSurname: 'Sedge' } });
    ok(saved);
    expect(saved.body.names).toEqual({ given: 'Ivy', middle: 'Rose', surname: 'Rowan', birthMiddle: 'Ann', birthSurname: 'Sedge' });
    expect(await w.marks('ivy')).toEqual(['part.birthMiddle', 'part.middle']);
    const log = (await w.admin.get('/api/admin/changes?table=person-names&rowId=ivy')).body.changes[0];
    expect(log.after).toMatchObject({ given_names: 'Ivy', middle_names: 'Rose', birth_middle_names: 'Ann' });
    ok(await w.admin.post(`/api/admin/changes/${log.id}/undo`, {}));
    expect(await w.marks('ivy')).toEqual([]);
    expect(await row(w.t, 'ivy')).toMatchObject({ middle_names: null, birth_middle_names: null });
    const made = await w.admin.post('/api/people', { given: 'Ivy', middle: 'Sedge', surname: 'Rowan', birthMiddle: 'Ann', birthSurname: 'Sedge', sources: register, allowDuplicate: true });
    ok(made);
    expect(await w.ask(made.body.personId)).toMatchObject({ name: 'Ivy Sedge Rowan', middle: 'Sedge', nameAtBirth: 'Ivy Ann Sedge' });
    ok(await w.admin.post(`/api/admin/people/${made.body.personId}/merge`, { into: 'ivy', reason: 'The same woman' }));
    expect(await w.ask('ivy')).toMatchObject({ birthSurname: 'Sedge', birthMiddle: 'Ann', nameAtBirth: 'Ivy Ann Sedge' });
  });
});

describe('finding people, and assistants', () => {
  it('a person is found by a middle name and by the name at birth; the surnames are unchanged', async () => {
    const w = await world({ ivy: { name: 'Ivy Rose Rowan' } });
    const surnames = (await w.admin.get('/api/surnames')).body;
    const find = async (q: string) => (await w.admin.get(`/api/search?q=${encodeURIComponent(q)}`)).body.people.map((p: { id: string }) => p.id);
    expect(await find('rose')).toEqual(['ivy']);
    ok(await w.change('ivy', { birthMiddle: 'Philippa' }));
    expect(await find('philippa')).toEqual(['ivy']);
    expect((await w.admin.get('/api/surnames')).body).toEqual(surnames);
    ok(await w.change('ivy', { birthSurname: 'Sedge' }));
    expect(await find('ivy philippa sedge')).toEqual(['ivy']);
  });

  it('get_person and get_person_for_update show them, update_person sets them', async () => {
    const w = await world({ ivy: { name: 'Ivy Rose Sedge Rowan' } });
    ok(await w.change('ivy', { birthSurname: 'Sedge' }));
    const token = (await w.admin.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
    await lendRights(w.admin);
    const tool = async (name: string, args: Record<string, unknown>) => {
      const headers = { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' };
      const r = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, args) } }, { csrf: false, origin: null, cookies: false, headers });
      expect(r.body.result?.isError, JSON.stringify(r.body).slice(0, 400)).toBeFalsy();
      return r.body.result.structuredContent;
    };
    expect((await tool('get_person', { id: 'ivy' })).person.names).toMatchObject({ given: 'Ivy', middle: 'Rose Sedge', surname: 'Rowan', middleAtBirth: 'Rose', nameAtBirth: 'Ivy Rose Sedge', readFromName: ['middle', 'middleAtBirth'] });
    expect(await tool('get_person_for_update', { id: 'ivy', sections: ['fields'] })).toMatchObject({ fields: { given: { value: 'Ivy' }, middle: { value: 'Rose Sedge', readFromName: true }, birthMiddle: { value: 'Rose', readFromName: true } }, nameAtBirth: 'Ivy Rose Sedge' });
    const sent = await tool('update_person', { personId: 'ivy', summary: 'Her names in the registers', sources: register, changes: [{ op: 'fields', fields: { middle: 'Sedge', birthMiddle: 'Rosa' } }] });
    if (sent.changes[0].outcome !== 'applied') for (const r of await w.t.db.query<Row>("SELECT id FROM fh.suggestion WHERE status = 'pending'")) ok(await w.admin.post(`/api/admin/suggestions/${String(r.id)}/decision`, { decision: 'approve' }));
    expect(await w.ask('ivy')).toMatchObject({ name: 'Ivy Sedge Rowan', middle: 'Sedge', birthMiddle: 'Rosa', nameAtBirth: 'Ivy Rosa Sedge' });
  });
});

describe('nothing shifts for the people there are', () => {
  it('the sample family: every display name as it was, first and middle names together the given names, and an import that finds nothing to do', async () => {
    // (its names are all of two words: the first of them are given names of every other shape)
    const shapes = ['Abel James Rowan', 'Mary Ann Sedge Rowan', 'Abel J. Rowan Jr.', 'Mary A. "Polly" Rowan', 'Clara O. Voss ("Tilly") Linden', 'Pieter Jan van der Linden', 'Capt. Abel James Rowan', 'La Verne Rose Voss', 'Infant Son Rowan', 'Rose Ann Linden (née Voss)', 'Sarah Jane Unknown', 'Angus Mc Thorne'];
    const people0 = readWorkspace(join(import.meta.dirname, '..', '..', '..', 'sample')).people;
    const raw = { ...fixtureRaw(), people: people0.map((p, i) => (shapes[i] ? { ...p, name: shapes[i] } : p)) };
    const db = seededDatabase(fixtureRaw());
    await importWorkspace(db, raw, { nowMs: Date.now() });
    // the rows are as the code before middle names wrote them: given_names all the given names, the two new columns empty
    const rows = await db.query<Row>('SELECT id, display_name, given_names, middle_names, birth_middle_names FROM fh.person ORDER BY id');
    expect(rows.length).toBeGreaterThanOrEqual(raw.people.length);
    for (const r of rows) {
      expect([r.given_names, r.middle_names, r.birth_middle_names], String(r.id)).toEqual([parseName(String(r.display_name)).given, null, null]);
    }
    const report = await importWorkspace(db, raw, { nowMs: Date.now() });
    expect([report.people.created, report.people.updated, report.namePartsFilled]).toEqual([0, 0, 0]);
    const t = makeApp({ raw, memberChanges: 'approve-first' });
    const people = (await t.app.deps.tree.get()).index.people;
    const said = new Map(raw.people.map((p) => [p.id, p.name]));
    for (const p of people) {
      expect(p.name).toBe(said.get(p.id));
      const { given, inner } = parseName(p.name, p.birthSurname);
      expect([p.given, p.middle].filter(Boolean).join(' ')).toBe([given, inner].filter(Boolean).join(' '));
      expect(composeName({ ...parseName(p.name, p.birthSurname), given: p.given, middle: p.middle })).toBe(composeName(parseName(p.name, p.birthSurname)));
    }
  });

  it('migration 017 adds two empty columns to a database that holds people, one statement each, and can be sent again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fh-mig-'));
    try {
      for (const f of readdirSync(SCHEMA_DIR)) if (/^0(0\d|1[0-6])_.*\.sql$/.test(f)) copyFileSync(join(SCHEMA_DIR, f), join(dir, f));
      const db = new PgliteDb();
      await migrate(db, { dir });
      await db.execute("INSERT INTO fh.person (id, display_name, given_names, surname) VALUES ('ivy', 'Ivy Ann Rowan', 'Ivy Ann', 'Rowan')");
      const before = await db.query('SELECT * FROM fh.person');
      expect((await migrate(db)).applied).toContain('017_middle_names');
      expect(await db.query('SELECT * FROM fh.person')).toEqual(before.map((r) => ({ ...r, middle_names: null, birth_middle_names: null })));
      const { statements } = readMigrations().find((m) => m.version === '017')!;
      expect(statements).toEqual(['ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS middle_names text', 'ALTER TABLE fh.person ADD COLUMN IF NOT EXISTS birth_middle_names text']);
      for (const s of statements) await db.execute(s);
      await db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
