/**
 * Names in parts over the API: the import fills the parts and keeps those set on the site; the
 * `fields` change edits them by the same rules as the name; the profile describes them; the index,
 * the surnames list and the search connect people by either surname. Fixture family as elsewhere.
 */
import { describe, expect, it } from 'vitest';
import { toLight } from '../src/core/tree';
import { importWorkspace } from '../src/db/importer';
import type { Row } from '../src/db/types';
import type { Client, TestApp } from './fixtures';
import { Client as Browser, fixtureRaw, inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

const self = [{ kind: 'self' }];

async function world() {
  const t = makeApp({ memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, lee };
}
const change = (c: Client, personId: string, fields: Record<string, unknown>, was: Record<string, unknown>, extra: Record<string, unknown> = {}) => c.post(`/api/people/${personId}/profile/changes`, { op: { op: 'fields', fields, was }, ...extra });
const row = async (t: TestApp, id: string) => (await t.db.query<Row>('SELECT display_name, given_names, surname, name_suffix, nickname, birth_surname, site_fields FROM fh.person WHERE id = $1', [id]))[0];
const marks = async (t: TestApp, id: string) => Object.keys(((await row(t, id)).site_fields ?? {}) as object).sort();
const decide = (admin: Client, id: string) => admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve' });
/** The fixture family as a new build of the research would have it. */
const rebuilt = (changes: Record<string, Record<string, unknown>>) => {
  const raw = fixtureRaw();
  return { ...raw, people: raw.people.map((p) => (changes[p.id] ? { ...p, ...changes[p.id] } : p)) };
};
const reimport = async (t: TestApp, changes: Record<string, Record<string, unknown>> = {}) => {
  const report = await importWorkspace(t.db, rebuilt(changes), { nowMs: t.now() });
  t.app.deps.tree.invalidate();
  return report;
};

describe('the import fills the name parts', () => {
  it('for everyone, a suffix and a nickname included, without changing the record; rows of an earlier import are filled by the next run', async () => {
    const t = makeApp({ memberChanges: 'approve-first' });
    const admin = await signInAdmin(t);
    expect(await row(t, 'gus')).toMatchObject({ given_names: 'Gus', surname: 'Alder', name_suffix: null, nickname: null });
    await reimport(t, { gus: { name: 'Gus "Bees" van der Alder Jr.' } });
    expect(await row(t, 'gus')).toMatchObject({ given_names: 'Gus', surname: 'van der Alder', name_suffix: 'Jr.', nickname: 'Bees' });
    expect((await admin.get('/api/people/gus')).body.person).toMatchObject({ given: 'Gus', surname: 'van der Alder', suffix: 'Jr.', nickname: 'Bees', surnameAtBirth: 'van der Alder' });
    // as a database filled before migration 009 holds them: an unchanged record is not looked at again, the parts are filled all the same
    await t.db.execute("UPDATE fh.person SET given_names = 'Gus Jr.', surname = 'Alder', name_suffix = NULL, nickname = NULL WHERE id = 'gus'");
    t.app.deps.tree.invalidate();
    // the page reads them from the name already
    expect((await admin.get('/api/people/gus')).body.person).toMatchObject({ given: 'Gus', surname: 'van der Alder', nickname: 'Bees' });
    const report = await reimport(t, { gus: { name: 'Gus "Bees" van der Alder Jr.' } });
    expect(report).toMatchObject({ namePartsFilled: 1, people: { updated: 0 } });
    expect(await row(t, 'gus')).toMatchObject({ given_names: 'Gus', surname: 'van der Alder', name_suffix: 'Jr.', nickname: 'Bees' });
    expect((await reimport(t, { gus: { name: 'Gus "Bees" van der Alder Jr.' } })).namePartsFilled).toBe(0);
    // the built file's own `surname` is no part of the record: nothing is rewritten for it
    const withSurname = rebuilt({ ned: { surname: 'Alder', surnameAtBirth: 'Alder' } });
    expect((await importWorkspace(t.db, withSurname, { nowMs: t.now() })).people.updated).toBeLessThanOrEqual(1);
  });

  it('and never overwrites parts set on the site, by a change to the page or by the administrator\'s editor', async () => {
    const { t, admin } = await world();
    // a two-word surname the name alone would not give, and a nickname
    expect((await change(admin, 'gus', { surname: 'St Alder Marsh', given: 'Gus' }, { surname: 'Alder', given: 'Gus' })).status).toBe(200);
    expect((await change(admin, 'gus', { nickname: 'Bees' }, { nickname: null })).status).toBe(200);
    expect((await admin.patch('/api/admin/people/ned', { names: { given: 'Edward' } })).status).toBe(200);
    expect(await row(t, 'gus')).toMatchObject({ display_name: 'Gus "Bees" St Alder Marsh', surname: 'St Alder Marsh', nickname: 'Bees' });
    // the first name is what the name says before that surname: it needs no mark
    expect(await marks(t, 'gus')).toEqual(['name', 'part.surname']);
    expect(await marks(t, 'ned')).toEqual(['part.given']);
    const report = await reimport(t, { gus: { name: 'Augustus Alder', summary: 'A beekeeper and a joiner.' }, ned: { name: 'Ned Allder' } });
    expect(await row(t, 'gus')).toMatchObject({ display_name: 'Gus "Bees" St Alder Marsh', surname: 'St Alder Marsh', nickname: 'Bees' });
    // the research renamed ned: the given names typed on the site stay, the surname follows the name
    expect(await row(t, 'ned')).toMatchObject({ display_name: 'Ned Allder', given_names: 'Edward', surname: 'Allder' });
    expect(report.siteKept.fields).toBe(1);
    expect((await admin.get('/api/people/gus')).body.person).toMatchObject({ given: 'Gus', surname: 'St Alder Marsh', summary: 'A beekeeper and a joiner.' });
    expect((await admin.get('/api/people/gus')).body.person.middle).toBeUndefined();
  });

  it('keeps parts an administrator typed before they were marked (found in the change log)', async () => {
    const t = makeApp({ memberChanges: 'approve-first' });
    await t.db.execute("UPDATE fh.person SET given_names = 'Edward', site_fields = NULL WHERE id = 'ned'");
    await t.db.execute("INSERT INTO fh.change_log (id, at, actor, table_name, row_id, action, before, after) VALUES ('0old', now(), 'admin', 'person-names', 'ned', 'update', $1, $2)", [{ given_names: 'Ned', surname: 'Alder' }, { given_names: 'Edward', surname: 'Alder' }]);
    await reimport(t);
    expect(await row(t, 'ned')).toMatchObject({ given_names: 'Edward', surname: 'Alder' });
    expect(await marks(t, 'ned')).toEqual(['part.given']);
  });
});

describe('editing a name in parts', () => {
  it('a member\'s change on their own page waits, as a change of the name does, and makes the display name when applied', async () => {
    const { t, admin, bea } = await world();
    const r = await change(bea, 'bea', { given: 'Beatrice', middle: 'May', surname: 'Alder' }, { given: 'Bea', middle: null, surname: 'Alder' });
    expect(r.status).toBe(202);
    expect(r.body.change.summary).toBe('Name: Beatrice May Alder (first name: Beatrice; middle names: May; surname: Alder)');
    const page = (await bea.get('/api/people/bea/profile')).body;
    expect(page.header.name.waiting).toEqual([r.body.change.id]);
    expect(page.header.given).toMatchObject({ value: 'Bea', onChange: 'admin', waiting: [r.body.change.id] });
    // one waiting change of the name at a time
    expect((await change(bea, 'bea', { name: 'Bee Alder' }, { name: 'Bea Alder' })).body.error).toBe('already_pending');
    const review = (await admin.get('/api/people/bea/profile')).body.review[0];
    expect(review).toMatchObject({ key: 'field:name', before: { name: 'Bea Alder', given: 'Bea', middle: null }, after: { name: 'Beatrice May Alder', given: 'Beatrice', middle: 'May' }, critical: true });
    expect((await decide(admin, r.body.change.id)).status).toBe(200);
    expect(await row(t, 'bea')).toMatchObject({ display_name: 'Beatrice May Alder', given_names: 'Beatrice May', surname: 'Alder' });
    expect(await marks(t, 'bea')).toEqual(['name']);
    const after = (await bea.get('/api/people/bea/profile')).body;
    for (const fact of [after.header.name, after.header.given, after.header.middle]) expect(fact).toMatchObject({ origin: 'site', attribution: { changeId: r.body.change.id } });
    expect(after.facts.filter((f: { key: string }) => ['field:given', 'field:middle', 'field:surname', 'field:suffix', 'field:nickname'].includes(f.key)).map((f: { label: string; value: string | null }) => [f.label, f.value])).toEqual([['First name', 'Beatrice'], ['Middle names', 'May'], ['Surname', 'Alder'], ['Suffix', null], ['Nickname', null]]);
    const logged = await t.db.query<Row>("SELECT table_name, before, after FROM fh.change_log WHERE suggestion_id = $1 AND table_name IN ('person', 'person-names') ORDER BY table_name", [r.body.change.id]);
    expect(logged.map((l) => l.table_name)).toEqual(['person', 'person-names']);
  });

  it('refuses a stale value, an emptied name and anything not plain text', async () => {
    const { bea, admin } = await world();
    expect((await change(admin, 'bea', { surname: 'Marsh' }, { surname: 'Quill' })).body).toMatchObject({ error: 'changed_since', now: { surname: 'Alder' } });
    expect((await change(admin, 'bea', { given: null, surname: null }, { given: 'Bea', surname: 'Alder' })).body.error).toBe('invalid_change');
    expect((await change(bea, 'bea', { surname: '<b>' }, { surname: 'Alder' })).body.error).toBe('invalid_change');
    expect((await change(bea, 'bea', { surname: 'x'.repeat(101) }, { surname: 'Alder' })).body.error).toBe('invalid_change');
    expect((await change(bea, 'bea', { surname: 'Marsh' }, {})).body.error).toBe('invalid_change');
  });

  it('an administrator\'s applies at once; an old client\'s name alone reads the parts again; parts sent with a name are kept', async () => {
    const { t, admin } = await world();
    const r = await change(admin, 'gus', { suffix: 'Sr.', nickname: '"Bees"' }, { suffix: null, nickname: null });
    expect(r.status).toBe(200);
    expect(r.body.profile.header).toMatchObject({ name: { value: 'Gus "Bees" Alder Sr.' }, suffix: { value: 'Sr.' }, nickname: { value: 'Bees' } });
    await change(admin, 'gus', { surname: 'Alder Marsh' }, { surname: 'Alder' });
    expect((await row(t, 'gus')).surname).toBe('Alder Marsh');
    await change(admin, 'gus', { name: 'Augustus Quill' }, { name: 'Gus "Bees" Alder Marsh Sr.' });
    expect(await row(t, 'gus')).toMatchObject({ given_names: 'Augustus', surname: 'Quill', name_suffix: null, nickname: null });
    expect(await marks(t, 'gus')).toEqual(['name']);
    expect((await admin.get('/api/people/gus')).body.person.suffix).toBeUndefined();
    await change(admin, 'gus', { name: 'Gus Quill Alder', surname: 'Quill Alder', given: 'Gus' }, { name: 'Augustus Quill', surname: 'Quill', given: 'Augustus' });
    expect(await row(t, 'gus')).toMatchObject({ display_name: 'Gus Quill Alder', surname: 'Quill Alder' });
    expect(await marks(t, 'gus')).toEqual(['name', 'part.surname']);
    const gus = (await admin.get('/api/people/gus')).body.person;
    expect([gus.given, gus.middle, gus.surname]).toEqual(['Gus', undefined, 'Quill Alder']);
  });

  it('on another member\'s page the person answers first, then an administrator', async () => {
    const { admin, bea, lee } = await world();
    const r = await change(lee, 'bea', { surname: 'Marsh' }, { surname: 'Alder' }, { sources: self });
    expect(r.status).toBe(202);
    expect(r.body.change).toMatchObject({ needs: 'subject', summary: 'Name: Bea Marsh (surname: Marsh)' });
    expect((await lee.get('/api/people/bea/profile')).body.header.surname).toMatchObject({ onChange: 'subject', alsoAdmin: true });
    expect((await bea.post(`/api/me/approvals/${r.body.change.id}`, { decision: 'approve' })).body.change.needs).toBe('admin');
    await decide(admin, r.body.change.id);
    expect((await admin.get('/api/people/bea')).body.person).toMatchObject({ name: 'Bea Marsh', surname: 'Marsh' });
  });

  it('a new birth surname is new information; with parts that wait, it waits with them', async () => {
    const { t, admin, bea } = await world();
    const alone = await change(bea, 'bea', { birthSurname: 'Quill' }, { birthSurname: null }, { sources: self });
    expect(alone.status).toBe(200);
    expect(alone.body.profile.header.surname.value).toBe('Alder');
    expect((await admin.get('/api/people/bea')).body.person).toMatchObject({ surname: 'Alder', birthSurname: 'Quill', surnameAtBirth: 'Quill' });
    await change(admin, 'bea', { birthSurname: null }, { birthSurname: 'Quill' });
    const both = await change(bea, 'bea', { birthSurname: 'Quill', surname: 'Marsh' }, { birthSurname: null, surname: 'Alder' }, { sources: self });
    expect(both.status).toBe(202);
    expect(both.body.change.op.fields).toEqual({ surname: 'Marsh', birthSurname: 'Quill' });
    expect((await decide(admin, both.body.change.id)).status).toBe(200);
    expect(await row(t, 'bea')).toMatchObject({ display_name: 'Bea Marsh', surname: 'Marsh', birth_surname: 'Quill' });
  });

  it('a birth surname found inside the name splits it, and stays in it when a part changes', async () => {
    const { t, admin } = await world();
    await change(admin, 'ivy', { name: 'Ivy Rose Marsh Alder' }, { name: 'Ivy Alder' });
    await change(admin, 'ivy', { birthSurname: 'Marsh' }, { birthSurname: null });
    expect(await row(t, 'ivy')).toMatchObject({ given_names: 'Ivy Rose', surname: 'Alder' });
    await change(admin, 'ivy', { middle: 'Marsh' }, { middle: 'Rose Marsh' });
    expect(await row(t, 'ivy')).toMatchObject({ display_name: 'Ivy Marsh Alder', given_names: 'Ivy', surname: 'Alder' });
  });

  it('the administrator can take a change of parts back from the change log', async () => {
    const { t, admin } = await world();
    await change(admin, 'gus', { surname: 'St Alder', given: 'Augustus Gus' }, { surname: 'Alder', given: 'Gus' });
    await change(admin, 'ned', { name: 'Ned St Alder', surname: 'St Alder', given: 'Ned' }, { name: 'Ned Alder', surname: 'Alder', given: 'Ned' });
    const log = (await admin.get('/api/admin/changes?table=person-names&rowId=ned')).body.changes[0];
    expect(log.canUndo).toBe(true);
    expect((await admin.post(`/api/admin/changes/${log.id}/undo`, {})).status).toBe(200);
    expect(await row(t, 'ned')).toMatchObject({ surname: 'Alder', given_names: 'Ned' });
    expect(await marks(t, 'ned')).toEqual(['name']);
  });
});

describe('surnames connect people', () => {
  it('the index, /api/surnames and the search go by either surname', async () => {
    const { t, admin, bea } = await world();
    const before = (await bea.get('/api/surnames')).body;
    const alders = before.find((s: { surname: string }) => s.surname === 'Alder').count;
    await change(admin, 'ivy', { birthSurname: 'Quillfeather' }, { birthSurname: null });
    await change(admin, 'eve', { birthSurname: 'alder' }, { birthSurname: null });
    const index = (await bea.get('/api/index')).body;
    const people = (Array.isArray(index) ? index : index.people) as Record<string, unknown>[];
    const ivy = people.find((p) => p.id === 'ivy')!;
    expect(ivy).toMatchObject({ surname: 'Alder', birthSurname: 'Quillfeather', surnameAtBirth: 'Quillfeather' });
    expect(ivy.given).toBeUndefined();
    // the same surname at birth is not said twice, and counted once
    expect(people.find((p) => p.id === 'eve')!.birthSurname).toBeUndefined();
    const after = (await bea.get('/api/surnames')).body;
    expect(after.find((s: { surname: string }) => s.surname === 'Alder').count).toBe(alders);
    expect(after.find((s: { surname: string }) => s.surname === 'Quillfeather')).toEqual({ surname: 'Quillfeather', count: 1 });
    expect((await bea.get('/api/search?q=quillfeather')).body.people.map((p: { id: string }) => p.id)).toEqual(['ivy']);
    expect((await new Browser(t.app).get('/api/surnames')).status).toBe(401);
  });
});

describe('a surname at birth read from a parent', () => {
  /** The app over a family whose records are changed; `ask` reads one person as served. */
  async function family(changes: Record<string, Record<string, unknown>>) {
    const t = makeApp({ raw: rebuilt(changes), memberChanges: 'approve-first' });
    const admin = await signInAdmin(t);
    const ask = async (id: string) => (await admin.get(`/api/people/${id}`)).body.person;
    return { t, admin, ask };
  }
  const derived = (surname: string, given: string) => ({ given, birthSurname: surname, birthSurnameDerived: true, surnameAtBirth: surname });
  const notDerived = (p: Record<string, unknown>, surname: string) => {
    expect(p.birthSurnameDerived).toBeUndefined();
    expect(p.birthSurname).toBeUndefined();
    expect(p.surnameAtBirth).toBe(surname);
  };

  it('through the father, else the mother, where the name holds it before the final surname; nothing is stored', async () => {
    const { t, admin, ask } = await family({ pip: { name: 'Pip Alder Quill' }, bea: { name: 'Bea Marsh Quill' }, ivy: { name: 'Ivy Marsh' } });
    expect(await ask('pip')).toMatchObject(derived('Alder', 'Pip'));
    // the father's surname is not in the name: the mother's
    expect(await ask('bea')).toMatchObject(derived('Marsh', 'Bea'));
    expect(await row(t, 'pip')).toMatchObject({ birth_surname: null, given_names: 'Pip Alder', surname: 'Quill' });
    expect((await admin.get('/api/surnames')).body.find((s: { surname: string }) => s.surname === 'Marsh').count).toBeGreaterThanOrEqual(3);
    const index = (await admin.get('/api/index')).body;
    const people = (Array.isArray(index) ? index : index.people) as { id: string }[];
    expect(people.find((p) => p.id === 'pip')).toMatchObject({ birthSurname: 'Alder', birthSurnameDerived: true, surnameAtBirth: 'Alder', surname: 'Quill' });
    expect((await admin.get('/api/search?q=alder+pip')).body.people.map((p: { id: string }) => p.id)).toContain('pip');
    expect((await importWorkspace(t.db, rebuilt({ pip: { name: 'Pip Alder Quill' }, bea: { name: 'Bea Marsh Quill' }, ivy: { name: 'Ivy Marsh' } }), { nowMs: t.now() })).namePartsFilled).toBe(0);
  });

  it('is not read from a name without it, from the final surname, for a man, or from a middle name beside the father\'s surname', async () => {
    const { ask } = await family({ pip: { name: 'Pip Quill' }, bea: { name: 'Bea Marsh Alder' }, ivy: { name: 'Ivy Marsh' }, roo: { name: 'Roo Alder Quill' } });
    notDerived(await ask('pip'), 'Quill');
    notDerived(await ask('bea'), 'Alder');
    notDerived(await ask('roo'), 'Quill');
    notDerived(await ask('wren'), 'Alder');
  });

  it('is not read from step, adoptive, possible or unproven parents', async () => {
    const raw = { name: 'Val Stone Quill', parents: [] as string[] };
    for (const link of [{ steps: [{ id: 'nil', kind: 'step' }] }, { adoptive: ['nil'] }, { leadParents: ['nil'] }]) {
      const { ask } = await family({ val: { ...raw, ...link } });
      notDerived(await ask('val'), 'Quill');
    }
    notDerived(await (await family({ val: { name: 'Val Stone Quill', parents: ['nil'] }, nil: { status: 'lead' } })).ask('val'), 'Quill');
    expect(await (await family({ val: { name: 'Val Stone Quill', parents: ['nil'] } })).ask('val')).toMatchObject(derived('Stone', 'Val'));
  });

  it('keeps particles with the surname, and takes no piece of a longer one', async () => {
    const whole = await family({ gus: { name: 'Gus van der Berg' }, bea: { name: 'Bea van der Berg Quill' } });
    expect(await whole.ask('bea')).toMatchObject(derived('van der Berg', 'Bea'));
    const piece = await family({ gus: { name: 'Gus Berg' }, bea: { name: 'Bea van der Berg Quill' } });
    notDerived(await piece.ask('bea'), 'Quill');
  });

  it('gives way to a recorded birth surname and to given names set on the site; the page shows it as derived', async () => {
    const { t, admin, ask } = await family({ pip: { name: 'Pip Alder Quill' } });
    const page = async () => (await admin.get('/api/people/pip/profile')).body.header;
    expect((await page()).birthSurname).toMatchObject({ value: null, derived: 'Alder', editable: true });
    expect((await page()).given.value).toBe('Pip');
    // the administrator's editor saved as it stands, and a change of another part, leave the reading as it is
    expect((await admin.patch('/api/admin/people/pip', { names: { given: 'Pip', surname: 'Quill' } })).status).toBe(200);
    expect((await change(admin, 'pip', { nickname: 'Pippa' }, { nickname: null })).status).toBe(200);
    expect(await ask('pip')).toMatchObject({ ...derived('Alder', 'Pip'), name: 'Pip "Pippa" Alder Quill' });
    expect(await marks(t, 'pip')).toEqual(['name']);
    // "Alder is one of the given names": the reading is overruled, and stays so through later changes and an import
    expect((await change(admin, 'pip', { given: 'Pip Alder' }, { given: 'Pip' })).status).toBe(200);
    notDerived(await ask('pip'), 'Quill');
    await change(admin, 'pip', { nickname: null }, { nickname: 'Pippa' });
    await reimport(t, { pip: { name: 'Pip Alder Quill' } });
    notDerived(await ask('pip'), 'Quill');
    expect((await ask('pip')).given).toBe('Pip Alder');
    // a recorded one wins, whatever the parents say
    expect((await change(admin, 'pip', { birthSurname: 'Marsh' }, { birthSurname: null })).status).toBe(200);
    const recorded = await ask('pip');
    expect(recorded).toMatchObject({ birthSurname: 'Marsh', surnameAtBirth: 'Marsh' });
    expect(recorded.birthSurnameDerived).toBeUndefined();
    expect((await page()).birthSurname.derived).toBeUndefined();
  });
});

describe('the search text', () => {
  it('gains a surname only where the name does not say it, so one read or derived from the name leaves it as the record has it', () => {
    const [pip] = fixtureRaw().people.filter((p) => p.id === 'pip');
    const named = { ...pip, name: 'Pip Alder Quill', born: { p: 'York, England' } };
    const bare = toLight(named).q;
    expect(toLight({ ...named, surname: 'Quill', birthSurname: 'Alder', birthSurnameDerived: true, surnameAtBirth: 'Alder' }).q).toBe(bare);
    expect(toLight({ ...named, surname: 'Quill', birthSurname: 'Marsh' }).q).toBe('pip alder quill marsh york, england');
  });
});
