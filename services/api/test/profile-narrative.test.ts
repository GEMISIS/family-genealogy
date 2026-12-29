/**
 * The life story as one markdown document (docs/spec.md, "Life story in one document"): served with a
 * person and as one fact of their profile, changed as the research's texts are, taking the changes of
 * the old form (`summary`, the paragraph ops), and kept by the import. Fixture family as elsewhere.
 */
import { describe, expect, it } from 'vitest';
import { composeNarrative, deriveParagraphs, deriveSummary } from '../src/core/narrative';
import { importWorkspace } from '../src/db/importer';
import type { Row } from '../src/db/types';
import type { Client, TestApp } from './fixtures';
import { fixtureRaw, inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

const self = [{ kind: 'self' }];
const link = [{ kind: 'link', url: 'https://example.org/obituary', title: 'Obituary' }];
const BEA = '# Keeps the family papers.\n\nBea still keeps **bees**.';
const GUS = '# A beekeeper.\n\nGus kept **bees**.';

async function world() {
  const t = makeApp({ memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, lee };
}
const change = (c: Client, personId: string, body: unknown) => c.post(`/api/people/${personId}/profile/changes`, body);
const write = (c: Client, personId: string, narrative: string | null, was: string | null, sources: unknown = self) =>
  change(c, personId, { op: { op: 'fields', fields: { narrative }, was: { narrative: was } }, sources });
const rows = (t: TestApp, sql: string, params: unknown[] = []) => t.db.query<Row>(sql, params);
const row = async (t: TestApp, id: string) => (await rows(t, 'SELECT summary, biography, narrative, narrative_research, site_fields FROM fh.person WHERE id = $1', [id]))[0];
const page = async (c: Client, id: string) => (await c.get(`/api/people/${id}`)).body.person;
const profile = async (c: Client, id: string) => (await c.get(`/api/people/${id}/profile`)).body;
const decide = (admin: Client, id: string) => admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve' });
/** A new build of the research: each record of `changes` changed; then the import runs. */
async function reimport(t: TestApp, changes: Record<string, Record<string, unknown>> = {}) {
  const raw = fixtureRaw();
  const report = await importWorkspace(t.db, { ...raw, people: raw.people.map((p) => (changes[p.id] ? { ...p, ...changes[p.id] } : p)) }, { nowMs: t.now() });
  t.app.deps.tree.invalidate();
  return report;
}
/** The rows as they are before the first run of the import after migration 010: the column empty. */
const unfilled = async (t: TestApp) => {
  await t.db.execute('UPDATE fh.person SET narrative = NULL');
  t.app.deps.tree.invalidate();
};

describe('the life story is one document', () => {
  it('is served beside its old form, filled by the import, and composed on reading until then', async () => {
    const { t, admin, bea } = await world();
    for (const filled of [true, false]) {
      if (!filled) await unfilled(t);
      expect((await row(t, 'bea')).narrative).toBe(filled ? BEA : null);
      expect(await page(admin, 'bea')).toMatchObject({ narrative: BEA, summary: 'Keeps the family papers.', bio: ['Bea still keeps <b>bees</b>.'] });
      const p = await profile(bea, 'bea');
      expect(p.texts.narrative).toMatchObject({ key: 'field:narrative', value: BEA, editable: true, removable: true, onChange: 'admin', origin: 'research', waiting: [], sources: [] });
      expect(p.facts.find((f: { key: string }) => f.key === 'field:narrative')).toMatchObject({ label: 'Life story', op: 'fields', value: BEA });
      expect(p.facts.filter((f: { key: string }) => f.key === 'field:summary' || f.key.startsWith('paragraph:'))).toEqual([]);
      // older pages still find the parts, with nothing to add to the list
      expect(p.texts.summary.value).toBe('Keeps the family papers.');
      expect(p.paragraphs.map((x: { text: string }) => x.text)).toEqual(['Bea still keeps <b>bees</b>.']);
      expect(p.lists.paragraphs.canAdd).toBe(false);
    }
    // none: no key on the person, null in the profile
    expect((await page(admin, 'lee')).narrative).toBeUndefined();
    expect((await profile(admin, 'lee')).texts.narrative).toMatchObject({ value: null, removable: false, onChange: 'at-once' });
    // lists and search carry neither form
    for (const path of ['/api/index', '/api/search?q=bea']) expect(JSON.stringify((await admin.get(path)).body)).not.toMatch(/narrative|family papers/);
    // the run that fills the column changes nothing else, and the next one nothing at all
    const first = await reimport(t);
    expect(first).toMatchObject({ people: { updated: 0 }, narrativesFilled: 3 });
    expect((await row(t, 'bea')).narrative).toBe(BEA);
    expect(await reimport(t)).toMatchObject({ people: { updated: 0 }, narrativesFilled: 0 });
  });

  it("on one's own page: a change to it waits for an administrator and needs a source; then the old form follows", async () => {
    const { t, admin, bea } = await world();
    const next = '# Keeps the *papers*.\n\n## Bees\n\n- [hives](https://example.org/h)\n- honey <raw> & wax';
    expect((await write(bea, 'bea', next, BEA, [])).body.error).toBe('source_required');
    const r = await write(bea, 'bea', `${next.replace(/\n/g, '\r\n')}   `, BEA);
    expect(r.status).toBe(202);
    expect(r.body.change.summary).toMatch(/^Life story: rewritten \(\+\d+ \/ −\d+ characters\)$/);
    const waiting = await profile(bea, 'bea');
    expect(waiting.texts.narrative.waiting).toEqual([r.body.change.id]);
    expect(waiting.review[0]).toMatchObject({ key: 'field:narrative', keys: ['field:narrative'], before: { narrative: BEA }, after: { narrative: next } });
    expect((await write(bea, 'bea', 'Again.', BEA)).body.error).toBe('already_pending');
    expect((await decide(admin, r.body.change.id)).status).toBe(200);
    const bio = ['<b>Bees</b>', '• hives (https://example.org/h)', '• honey &lt;raw&gt; &amp; wax'];
    expect(await page(admin, 'bea')).toMatchObject({ narrative: next, summary: 'Keeps the papers.', bio });
    expect(await row(t, 'bea')).toMatchObject({ narrative: next, summary: 'Keeps the papers.', biography: bio, site_fields: { narrative: { was: BEA } } });
    const after = await profile(bea, 'bea');
    expect(after.texts.narrative).toMatchObject({ value: next, origin: 'site', attribution: { decidedRole: 'admin', changeId: r.body.change.id } });
    expect(after.texts.narrative.sources).toHaveLength(1);
    expect(after.texts.narrative.setOnSite).toBeDefined();
    const log = await rows(t, "SELECT before, after FROM fh.change_log WHERE table_name = 'person' AND row_id = 'bea' AND suggestion_id = $1", [r.body.change.id]);
    expect(log[0]).toMatchObject({ before: { narrative: BEA }, after: { narrative: next } });
  });

  it('filling an empty one applies at once, with a source, as an empty summary does', async () => {
    const { bea, lee, t } = await world();
    expect((await write(lee, 'lee', 'I moved to Harwell.', null, [])).body.error).toBe('source_required');
    const r = await write(lee, 'lee', 'I moved to Harwell.', null);
    expect(r.status).toBe(200);
    expect(r.body.change.summary).toBe('Life story: added (+19 / −0 characters)');
    expect(r.body.profile.texts.narrative).toMatchObject({ value: 'I moved to Harwell.', origin: 'site', onChange: 'admin' });
    expect(await row(t, 'lee')).toMatchObject({ summary: null, biography: ['I moved to Harwell.'], site_fields: { narrative: { was: null } } });
    // saying the same again is nothing
    expect((await write(bea, 'bea', `${BEA}  `, BEA)).body).toMatchObject({ applied: true });
    expect((await row(t, 'bea')).site_fields).toBeNull();
  });

  it("on someone else's page the person agrees, then an administrator decides", async () => {
    const { admin, bea, lee } = await world();
    const r = await write(lee, 'bea', `${BEA}\n\nShe taught.`, BEA, link);
    expect(r.status).toBe(202);
    expect(r.body.change.needs).toBe('subject');
    expect((await bea.get('/api/me/approvals')).body.waiting[0]).toMatchObject({ key: 'field:narrative', before: { narrative: BEA }, critical: true });
    expect((await bea.post(`/api/me/approvals/${r.body.change.id}`, { decision: 'approve' })).body.change.needs).toBe('admin');
    expect((await page(admin, 'bea')).narrative).toBe(BEA);
    expect((await decide(admin, r.body.change.id)).status).toBe(200);
    expect((await page(admin, 'bea')).bio).toEqual(['Bea still keeps <b>bees</b>.', 'She taught.']);
  });

  it('an administrator changes and removes it at once, with no source; a page that has moved on is refused', async () => {
    const { t, admin, bea } = await world();
    expect((await write(admin, 'gus', 'Gus.', 'Gus', [])).body).toMatchObject({ error: 'changed_since', now: { narrative: GUS } });
    // the string served, exactly
    expect((await write(admin, 'gus', 'Gus.', `${GUS}\n`, [])).body.error).toBe('changed_since');
    const r = await write(admin, 'gus', 'Gus kept bees.', GUS, []);
    expect(r.status).toBe(200);
    expect((await page(admin, 'gus')).summary).toBeUndefined();
    const gone = await write(admin, 'gus', ' \n ', 'Gus kept bees.', []);
    expect(gone.body.change.summary).toBe('Life story: removed (+0 / −14 characters)');
    const p = await page(admin, 'gus');
    expect([p.narrative, p.summary, p.bio]).toEqual([undefined, undefined, undefined]);
    expect(await row(t, 'gus')).toMatchObject({ summary: null, biography: null, narrative: null, site_fields: { narrative: { was: GUS } } });
    // put back as the research had it, the mark goes
    await write(admin, 'gus', GUS, null, []);
    expect((await row(t, 'gus')).site_fields).toBeNull();
    for (const bad of ['x'.repeat(20_001), 'a\u0000b', 7]) expect((await write(admin, 'gus', bad as string, GUS, [])).body.error).toBe('invalid_change');
    expect((await change(admin, 'gus', { op: { op: 'fields', fields: { narrative: 'a', summary: 'b' }, was: { narrative: GUS, summary: 'A beekeeper.' } } })).body.error).toBe('invalid_change');
    // a long story in another alphabet, with the one it replaces, is more than other requests may send
    const long = 'ж'.repeat(20_000);
    expect((await write(admin, 'gus', long, GUS, [])).status).toBe(200);
    expect((await write(admin, 'gus', `${long.slice(1)}я`, long, [])).status).toBe(200);
    // what an administrator hid is not in the document, and the document is not offered
    await admin.post('/api/admin/hide', { kind: 'field', id: 'bea', field: 'bio', reason: 'Disputed' });
    expect((await page(bea, 'bea')).narrative).toBe('# Keeps the family papers.');
    expect((await profile(bea, 'bea')).texts.narrative).toMatchObject({ hidden: true, value: null, editable: false });
    expect((await write(bea, 'bea', 'x', BEA)).body.error).toBe('invalid_change');
  });

  it('the old ops change the document, keeping what they do not touch as it was written', async () => {
    const { t, admin } = await world();
    const written = '# Keeps the *papers*.\n\n## Bees\n\n- [hives](https://example.org/h)\n- honey';
    await write(admin, 'bea', written, BEA, []);
    const added = await change(admin, 'bea', { op: { op: 'paragraph-add', text: 'She taught * & sang.' } });
    expect(added.status).toBe(200);
    expect((await row(t, 'bea')).narrative).toBe(`${written}\n\nShe taught \\* & sang.`);
    const paras = added.body.profile.paragraphs.map((p: { text: string }) => p.text);
    expect(paras).toEqual(['<b>Bees</b>', '• hives (https://example.org/h)', '• honey', 'She taught * &amp; sang.']);
    // `was` is compared with the derived values
    expect((await change(admin, 'bea', { op: { op: 'paragraph-edit', index: 3, text: 'x', was: 'She taught * & sang!' } })).body.error).toBe('changed_since');
    expect((await change(admin, 'bea', { op: { op: 'paragraph-edit', index: 3, text: 'She sang.', was: 'She taught * &amp; sang.' } })).status).toBe(200);
    expect((await change(admin, 'bea', { op: { op: 'fields', fields: { summary: 'Papers and bees.' }, was: { summary: 'Keeps the papers.' } } })).status).toBe(200);
    expect((await row(t, 'bea')).narrative).toBe('# Papers and bees.\n\n## Bees\n\n- [hives](https://example.org/h)\n- honey\n\nShe sang.');
    expect((await change(admin, 'bea', { op: { op: 'paragraph-remove', index: 3, was: 'She sang.' } })).status).toBe(200);
    expect((await change(admin, 'bea', { op: { op: 'fields', fields: { summary: null }, was: { summary: 'Papers and bees.' } } })).status).toBe(200);
    expect((await row(t, 'bea')).narrative).toBe('## Bees\n\n- [hives](https://example.org/h)\n- honey');
  });

  it('paragraph changes that were waiting before the migration still apply when kept', async () => {
    const { t, admin, bea, lee } = await world();
    const edit = await change(bea, 'bea', { op: { op: 'paragraph-edit', index: 0, text: 'Bea keeps bees in Harwell.', was: 'Bea still keeps <b>bees</b>.' }, sources: self });
    const add = await change(lee, 'bea', { op: { op: 'paragraph-add', text: 'Lee remembers her hives.' }, sources: self });
    const line = await change(lee, 'gus', { op: { op: 'fields', fields: { summary: 'Kept bees.' }, was: { summary: 'A beekeeper.' } }, sources: link });
    await unfilled(t);
    const waiting = (await profile(admin, 'bea'));
    expect([...waiting.texts.narrative.waiting].sort()).toEqual([edit.body.change.id, add.body.change.id].sort());
    expect(waiting.review.map((i: { key: string; keys: string[] }) => `${i.key} ${i.keys.join(',')}`).sort()).toEqual(['field:narrative field:narrative,paragraph:0', 'field:narrative field:narrative,paragraph:new']);
    for (const r of [edit, add, line]) {
      if (r === add) await bea.post(`/api/me/approvals/${add.body.change.id}`, { decision: 'approve' });
      else expect((await decide(admin, r.body.change.id)).status).toBe(200);
    }
    expect((await row(t, 'bea')).narrative).toBe('# Keeps the family papers.\n\nBea keeps bees in Harwell.\n\nLee remembers her hives.');
    expect((await row(t, 'gus')).narrative).toBe('# Kept bees.\n\nGus kept **bees**.');
  });

  it("the record editor, its removal for good and an undo keep the two forms together", async () => {
    const { t, admin } = await world();
    await write(admin, 'gus', '# A beekeeper.\n\nGus kept **bees**.\n\n- hives', GUS, []);
    await admin.patch('/api/admin/people/gus', { fields: { bio: ['Gus kept <b>bees</b>.', '• hives', 'And hens.'] } });
    expect((await row(t, 'gus')).narrative).toBe('# A beekeeper.\n\nGus kept **bees**.\n\n- hives\n\nAnd hens.');
    const entry = (await rows(t, "SELECT id FROM fh.change_log WHERE table_name = 'person' AND row_id = 'gus' ORDER BY id DESC LIMIT 1"))[0];
    expect((await admin.post(`/api/admin/changes/${String(entry.id)}/undo`)).status).toBe(200);
    expect((await row(t, 'gus')).narrative).toBe('# A beekeeper.\n\nGus kept **bees**.\n\n- hives');
    expect((await admin.post('/api/admin/remove', { kind: 'field', id: 'gus', field: 'bio', reason: 'It named a living child.' })).status).toBe(200);
    expect(await row(t, 'gus')).toMatchObject({ narrative: '# A beekeeper.', biography: null, narrative_research: null });
    expect(JSON.stringify(await rows(t, "SELECT before, after FROM fh.change_log WHERE table_name = 'person' AND row_id = 'gus'"))).not.toMatch(/hives|Gus kept/);
    expect(JSON.stringify((await row(t, 'gus')).site_fields)).not.toMatch(/hives|Gus kept/);
  });
});

describe('the import and the life story', () => {
  const newer = { summary: 'A beekeeper and joiner.', bio: ['Gus kept bees, the research says.'] };
  const theirs = composeNarrative(newer.summary, newer.bio);
  const rivals = (t: TestApp) => rows(t, "SELECT field, value_text FROM fh.alternate_fact WHERE origin = 'import-kept' AND subject_id = 'gus' ORDER BY field");

  it("a story never changed on the site follows the research", async () => {
    const { t, admin } = await world();
    await reimport(t, { gus: newer });
    expect(await row(t, 'gus')).toMatchObject({ narrative: theirs, summary: newer.summary, biography: newer.bio, narrative_research: null, site_fields: null });
    expect((await page(admin, 'gus')).narrative).toBe(theirs);
  });

  it("one changed on the site is kept, the research's new one beside it, and another run changes nothing", async () => {
    const { t, admin } = await world();
    const mine = '# Gus\n\n> *Bees* and more.';
    await write(admin, 'gus', mine, GUS, []);
    // the research has not moved: no rival, whatever else of the person changed
    await reimport(t, { gus: { lived: 'Harwell' } });
    expect(await row(t, 'gus')).toMatchObject({ narrative: mine, narrative_research: null });
    expect(await rivals(t)).toEqual([]);
    await reimport(t, { gus: newer });
    expect(await row(t, 'gus')).toMatchObject({ narrative: mine, summary: 'Gus', narrative_research: theirs });
    expect(await page(admin, 'gus')).toMatchObject({ narrative: mine, summary: 'Gus', bio: deriveParagraphs(mine) });
    expect(await rivals(t)).toEqual([{ field: 'bio', value_text: newer.bio[0] }, { field: 'summary', value_text: newer.summary }]);
    const again = await reimport(t, { gus: newer });
    expect(again).toMatchObject({ people: { updated: 0 }, narrativesFilled: 0 });
    expect(await row(t, 'gus')).toMatchObject({ narrative: mine, narrative_research: theirs });
    // a removal on the site stays removed
    await write(admin, 'gus', null, mine, []);
    await reimport(t, { gus: { ...newer, summary: 'Newer still.' } });
    expect(await row(t, 'gus')).toMatchObject({ narrative: null, summary: null, biography: null, narrative_research: composeNarrative('Newer still.', newer.bio) });
  });

  it('carries the site\'s earlier changes of the summary and the paragraphs into the document', async () => {
    const { t, admin } = await world();
    // the rows as the code before migration 010 left them: the old columns changed, their marks, no document
    const by = { at: '2026-12-25T10:00:00.000Z', by: 'someone' };
    const old = async (id: string, summary: string, bio: string[], marks: Record<string, unknown>) => {
      await t.db.execute('UPDATE fh.person SET summary = $2, biography = $3, site_fields = $4, narrative = NULL WHERE id = $1', [id, summary, JSON.stringify(bio), JSON.stringify(marks)]);
    };
    // both changed; only the summary changed; a change of the summary that nothing in the research has moved since
    await old('gus', 'My summary.', ['My <i>paragraph</i> &amp; more.'], { summary: { ...by, was: 'A beekeeper.' }, bio: { ...by, was: ['Gus kept <b>bees</b>.'] } });
    await old('bea', 'My papers.', ['Bea still keeps <b>bees</b>.'], { summary: { ...by, was: 'Keeps the family papers.' } });
    await old('kit', 'Maps.', ['Kit likes maps.'], { summary: { ...by, was: null } });
    t.app.deps.tree.invalidate();
    // they read as one document before any run
    expect((await page(admin, 'gus')).narrative).toBe('# My summary.\n\nMy *paragraph* & more.');

    const report = await reimport(t, { gus: newer, bea: { bio: ['Bea has sold the bees.'] } });
    expect(report.siteKept.fields).toBeGreaterThanOrEqual(3);
    expect(await row(t, 'gus')).toMatchObject({ narrative: '# My summary.\n\nMy *paragraph* & more.', summary: 'My summary.', biography: ['My <i>paragraph</i> &amp; more.'], narrative_research: theirs });
    expect(await rivals(t)).toEqual([{ field: 'bio', value_text: newer.bio[0] }, { field: 'summary', value_text: newer.summary }]);
    // what the site had not changed was still the research's, and took its new words
    expect(await row(t, 'bea')).toMatchObject({ narrative: '# My papers.\n\nBea has sold the bees.', summary: 'My papers.', narrative_research: null });
    // one the research did not touch is filled from what the site holds
    expect((await row(t, 'kit')).narrative).toBe('# Maps.\n\nKit likes maps.');

    const again = await reimport(t, { gus: newer, bea: { bio: ['Bea has sold the bees.'] } });
    expect(again).toMatchObject({ people: { updated: 0 }, narrativesFilled: 0 });
    // from now on the whole document is the site's
    await reimport(t, { gus: newer, bea: { bio: ['Bea keeps hens.'] }, kit: { bio: ['Kit likes globes.'] } });
    expect(await row(t, 'bea')).toMatchObject({ narrative: '# My papers.\n\nBea has sold the bees.', narrative_research: composeNarrative('Keeps the family papers.', ['Bea keeps hens.']) });
    expect(await row(t, 'kit')).toMatchObject({ narrative: '# Maps.\n\nKit likes maps.', narrative_research: 'Kit likes globes.' });
    // the next change on the site leaves the one mark, holding the research's story
    await write(admin, 'bea', 'Anew.', '# My papers.\n\nBea has sold the bees.', []);
    expect((await row(t, 'bea')).site_fields).toMatchObject({ narrative: { was: '# Keeps the family papers.\n\nBea has sold the bees.' } });
    expect(Object.keys((await row(t, 'bea')).site_fields as object)).toEqual(['narrative']);
    expect(deriveSummary((await row(t, 'bea')).narrative as string)).toBeNull();
  });
});
