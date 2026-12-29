/**
 * "Edit profile": every fact a profile page shows can be changed through the profile-changes route —
 * died, buried, living (a death report goes to administrators only), the research's texts, the
 * narrative's paragraphs, the timeline's lines, and the administrator's grade and branch — and the
 * profile answer describes each fact in one shape. Fixture family as elsewhere.
 */
import { describe, expect, it } from 'vitest';
import { importWorkspace } from '../src/db/importer';
import type { Row } from '../src/db/types';
import type { Client, TestApp } from './fixtures';
import { fixtureRaw, inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

const self = [{ kind: 'self' }];
const link = [{ kind: 'link', url: 'https://example.org/obituary', title: 'Obituary' }];

async function world() {
  const t = makeApp({ memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, lee };
}
const change = (c: Client, personId: string, body: unknown) => c.post(`/api/people/${personId}/profile/changes`, body);
const rows = (t: TestApp, sql: string, params: unknown[] = []) => t.db.query<Row>(sql, params);
const decide = (admin: Client, id: string) => admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve' });
/** The fixture family as a new build of the research would have it: `id`'s record changed by `change`. */
const rebuilt = (id: string, change: Record<string, unknown>) => {
  const raw = fixtureRaw();
  return { ...raw, people: raw.people.map((p) => (p.id === id ? { ...p, ...change } : p)) };
};

describe('every fact of a page has a change behind it', () => {
  it('on one\'s own page: an empty burial place applies at once (its country to the place row); the research\'s summary, a paragraph and a timeline line wait for an administrator; new ones apply', async () => {
    const { t, admin, bea } = await world();
    const buried = await change(bea, 'bea', { op: { op: 'fields', fields: { buried: { p: 'Harwell, Ohio', cc: 'US', rg: 'OH' } }, was: { buried: {} } }, sources: self });
    expect(buried.status).toBe(200);
    expect(buried.body.profile.buried).toMatchObject({ value: { p: 'Harwell, Ohio' }, origin: 'site', editable: true, removable: true });
    expect((await rows(t, "SELECT country, region FROM fh.place WHERE name = 'Harwell, Ohio'"))[0]).toEqual({ country: 'US', region: 'OH' });
    // an empty research text is new information; the summary the research wrote is critical
    expect((await change(bea, 'bea', { op: { op: 'fields', fields: { wall: 'Nothing before 1975.' }, was: { wall: null } }, sources: self })).status).toBe(200);
    const summary = await change(bea, 'bea', { op: { op: 'fields', fields: { summary: 'Keeps the papers and the bees.' }, was: { summary: 'Keeps the family papers.' } }, sources: self });
    expect(summary.status).toBe(202);
    expect((await change(bea, 'bea', { op: { op: 'fields', fields: { summary: 'x y' }, was: { summary: 'Keeps the family papers.' } } })).body.error).toBe('source_required');
    const added = await change(bea, 'bea', { op: { op: 'paragraph-add', text: 'She moved to Harwell in 1996.' }, sources: self });
    expect(added.status).toBe(200);
    expect(added.body.profile.paragraphs.map((p: { text: string }) => p.text)).toEqual(['Bea still keeps <b>bees</b>.', 'She moved to Harwell in 1996.']);
    const edited = await change(bea, 'bea', { op: { op: 'paragraph-edit', index: 0, text: 'Bea keeps bees in Harwell.', was: 'Bea still keeps <b>bees</b>.' }, sources: self });
    expect(edited.status).toBe(202);
    expect((await change(bea, 'bea', { op: { op: 'paragraph-edit', index: 1, text: 'x', was: 'Not what is there.' }, sources: self })).body.error).toBe('changed_since');
    const line = await change(bea, 'bea', { op: { op: 'life-edit', id: 'bea:t0', item: { type: 'event', kind: 'other', title: 'Born at home in Leeds', date: '1975' } }, sources: self });
    expect(line.status).toBe(202);
    // the administrator applies the three; the record has them, marked for the import
    for (const r of [summary, edited, line]) { const d = await decide(admin, r.body.change.id); expect(d.status, JSON.stringify(d.body)).toBe(200); }
    const page = (await admin.get('/api/people/bea')).body.person;
    expect(page).toMatchObject({ summary: 'Keeps the papers and the bees.', bio: ['Bea keeps bees in Harwell.', 'She moved to Harwell in 1996.'], timeline: [{ d: '1975', t: 'Born at home in Leeds' }], wall: 'Nothing before 1975.', buried: { p: 'Harwell, Ohio' } });
    expect(Object.keys((await rows(t, "SELECT site_fields FROM fh.person WHERE id = 'bea'"))[0].site_fields as object).sort()).toEqual(['buried.p', 'narrative', 'timeline', 'wall']);
  });

  it("on someone else's page the person agrees first; a critical change then waits for an administrator", async () => {
    const { admin, bea, lee } = await world();
    const r = await change(lee, 'bea', { op: { op: 'fields', fields: { summary: 'Keeps the papers.' }, was: { summary: 'Keeps the family papers.' } }, sources: link });
    expect(r.status).toBe(202);
    expect(r.body.change.needs).toBe('subject');
    expect((await bea.get('/api/me/approvals')).body.waiting[0]).toMatchObject({ before: { summary: 'Keeps the family papers.' }, after: { summary: 'Keeps the papers.' }, critical: true });
    expect((await bea.post(`/api/me/approvals/${r.body.change.id}`, { decision: 'approve' })).body.change.needs).toBe('admin');
    await decide(admin, r.body.change.id);
    expect((await admin.get('/api/people/bea')).body.person.summary).toBe('Keeps the papers.');
    // a new paragraph from someone else applies on her agreement alone
    const p = await change(lee, 'bea', { op: { op: 'paragraph-add', text: 'Lee remembers her hives.' }, sources: self });
    expect((await bea.post(`/api/me/approvals/${p.body.change.id}`, { decision: 'approve' })).body.change.state).toBe('applied');
    // the grade and the branch are an administrator's judgement
    expect((await change(lee, 'bea', { op: { op: 'fields', fields: { status: 'probable' }, was: { status: 'confirmed' } }, sources: link })).body.error).toBe('invalid_change');
    expect((await change(bea, 'bea', { op: { op: 'fields', fields: { group: 'fenn' }, was: { group: 'alder' } }, sources: link })).body.error).toBe('invalid_change');
  });

  it('an administrator just edits, with no source or reason needed; About may only be emptied, for a reason', async () => {
    const { t, admin, bea } = await world();
    const r = await change(admin, 'gus', { op: { op: 'fields', fields: { died: { d: '3 Jun 2015', p: 'York, England' }, status: 'probable', group: 'fenn', evidence: 'Death certificate seen.' }, was: { died: { d: '2015', p: 'York, England' }, status: 'confirmed', group: 'alder', evidence: null } }, note: 'Certificate seen at the record office.' });
    expect(r.status).toBe(200);
    expect(r.body.profile).toMatchObject({ died: { value: { d: '3 Jun 2015' } }, status: { value: 'probable', editable: true, onChange: 'at-once' }, group: { value: 'fenn' }, texts: { evidence: { value: 'Death certificate seen.' } } });
    expect((await rows(t, "SELECT reason FROM fh.change_log WHERE table_name = 'person' AND row_id = 'gus' AND suggestion_id = $1", [r.body.change.id]))[0].reason).toBe('Certificate seen at the record office.');
    expect((await change(admin, 'gus', { op: { op: 'paragraph-edit', index: 0, text: 'Gus kept bees for fifty years.', was: 'Gus kept <b>bees</b>.' } })).status).toBe(200);
    expect((await change(admin, 'gus', { op: { op: 'life-remove', id: 'gus:t0', reason: 'Duplicate of the birth.' } })).status).toBe(200);
    expect((await admin.get('/api/people/gus')).body.person).toMatchObject({ bio: ['Gus kept bees for fifty years.'], status: 'probable', group: 'fenn' });
    expect((await admin.get('/api/people/gus')).body.person.timeline).toBeUndefined();
    // About: the person's own words
    await change(bea, 'bea', { op: { op: 'fields', fields: { about: 'My words.' }, was: { about: null } } });
    expect((await change(admin, 'bea', { op: { op: 'fields', fields: { about: 'Words of mine.' }, was: { about: 'My words.' } } })).body.error).toBe('invalid_change');
    expect((await change(admin, 'bea', { op: { op: 'fields', fields: { about: null }, was: { about: 'My words.' } } })).body.error).toBe('reason_required');
    expect((await change(admin, 'bea', { op: { op: 'fields', fields: { about: null }, was: { about: 'My words.' } }, note: 'It named a living child.' })).status).toBe(200);
    // the portrait is the administrator's to choose
    expect((await change(admin, 'gus', { op: { op: 'portrait', mediaId: 'm-gus' } })).status).toBe(200);
  });

  it('a report that someone living has died goes to administrators only, never to the person; it needs a source, and "I know this myself" is marked to be checked', async () => {
    const { t, admin, bea, lee } = await world();
    const report = { op: { op: 'fields', fields: { died: { d: '1 Dec 2026' }, living: false }, was: { died: {}, living: true } } };
    expect((await change(lee, 'bea', report)).body.error).toBe('source_required');
    const before = t.outbox.length;
    const r = await change(lee, 'bea', { ...report, sources: link });
    expect(r.status).toBe(202);
    expect(r.body.change).toMatchObject({ needs: 'admin', waitingOn: [] });
    expect(t.outbox.length).toBe(before);
    expect((await bea.get('/api/me/approvals')).body.count).toBe(0);
    expect((await bea.get('/api/people/bea/profile')).body.pending).toEqual([]);
    const lees = (await lee.get('/api/people/bea/profile')).body;
    expect(lees.died).toMatchObject({ onChange: 'admin', report: true });
    expect(lees.pending.map((c: { id: string }) => c.id)).toEqual([r.body.change.id]);
    const queued = (await admin.get('/api/admin/suggestions?status=pending')).body.suggestions.find((s: { id: string }) => s.id === r.body.change.id);
    expect(queued.profile).toMatchObject({ deathReport: true, needs: 'admin', unverified: false, after: { died: { d: '1 Dec 2026' }, living: false } });
    // on the person's own word only: accepted, and marked to be checked
    const word = await change(lee, 'fay', { op: { op: 'fields', fields: { living: false }, was: { living: true } }, sources: self });
    expect((await admin.get('/api/admin/suggestions?status=pending')).body.suggestions.find((s: { id: string }) => s.id === word.body.change.id).profile).toMatchObject({ deathReport: true, unverified: true });
    // the administrator decides it; an administrator's own change applies at once
    await decide(admin, r.body.change.id);
    expect((await admin.get('/api/people/bea')).body.person).toMatchObject({ died: { d: '1 Dec 2026' } });
    expect((await admin.get('/api/people/bea')).body.person.living).toBeUndefined();
    expect((await change(admin, 'lee', { op: { op: 'fields', fields: { living: false }, was: { living: true } } })).status).toBe(200);
  });

  it('the import keeps an edited and a removed research paragraph and timeline line, and keeps the research\'s new version as a rival', async () => {
    const { t, admin } = await world();
    await change(admin, 'gus', { op: { op: 'paragraph-edit', index: 0, text: 'Gus kept bees for fifty years.', was: 'Gus kept <b>bees</b>.' } });
    await change(admin, 'gus', { op: { op: 'life-remove', id: 'gus:t0', reason: 'Duplicate of the birth.' } });
    await change(admin, 'bea', { op: { op: 'paragraph-remove', index: 0, reason: 'Wrong person.', was: 'Bea still keeps <b>bees</b>.' } });
    await change(admin, 'bea', { op: { op: 'life-edit', id: 'bea:t0', item: { type: 'event', kind: 'other', title: 'Born in Leeds General', date: '1975' } } });
    // a new build of the research changes both people, their paragraphs and timelines included
    const raw = rebuilt('gus', { summary: 'A beekeeper and a joiner.', bio: ['Gus kept bees, the research says.'], timeline: [{ d: '1950', t: 'Born in Leeds', s: [5] }, { d: '1970', t: 'Married', s: [] }] });
    const both = { ...raw, people: raw.people.map((p) => (p.id === 'bea' ? { ...p, summary: 'Keeps the family papers, still.', bio: ['Bea still keeps bees, says the research.'] } : p)) };
    const report = await importWorkspace(t.db, both, { nowMs: t.now() });
    t.app.deps.tree.invalidate();
    expect(report.siteKept.fields).toBeGreaterThanOrEqual(4);
    const gus = (await admin.get('/api/people/gus')).body.person;
    // the story is one document: once any of it is changed on the site, all of it stays
    expect(gus).toMatchObject({ summary: 'A beekeeper.', bio: ['Gus kept bees for fifty years.'], narrative: '# A beekeeper.\n\nGus kept bees for fifty years.' });
    expect(gus.timeline).toBeUndefined();
    const bea = (await admin.get('/api/people/bea')).body.person;
    expect(bea.bio).toBeUndefined();
    expect(bea.timeline).toEqual([{ d: '1975', t: 'Born in Leeds General', s: [1] }]);
    const rivals = await rows(t, "SELECT subject_id, field, value_text FROM fh.alternate_fact WHERE origin = 'import-kept' ORDER BY subject_id, field");
    expect(rivals).toEqual(expect.arrayContaining([
      { subject_id: 'gus', field: 'summary', value_text: 'A beekeeper and a joiner.' },
      { subject_id: 'gus', field: 'bio', value_text: 'Gus kept bees, the research says.' },
      { subject_id: 'gus', field: 'timeline', value_text: '1950: Born in Leeds\n\n1970: Married' },
      { subject_id: 'bea', field: 'bio', value_text: 'Bea still keeps bees, says the research.' },
    ]));
  });

  it('the profile answer describes every fact in one shape, for a member, the person, a parent and an administrator', async () => {
    const { t, admin, bea, lee } = await world();
    const keys = (p: { facts: { key: string }[] }) => p.facts.map((f) => f.key);
    const of = (p: { facts: { key: string }[] }, key: string) => p.facts.find((f) => f.key === key) as Record<string, unknown>;
    const mine = (await bea.get('/api/people/bea/profile')).body;
    expect(keys(mine)).toEqual(expect.arrayContaining(['field:name', 'field:birthSurname', 'field:sex', 'portrait', 'field:about', 'field:born', 'field:died', 'field:buried', 'field:living', 'field:narrative', 'field:evidence', 'field:wall', 'field:changes', 'field:status', 'field:group', 'life:bea:t0', 'life:bea:r0']));
    expect(keys(mine).filter((k) => k === 'field:summary' || k.startsWith('paragraph:'))).toEqual([]);
    expect(of(mine, 'field:born')).toMatchObject({ onChange: 'admin', editable: true, removable: true, origin: 'research', op: 'fields', waiting: [] });
    expect(of(mine, 'field:wall')).toMatchObject({ onChange: 'at-once', removable: false });
    expect(of(mine, 'field:status')).toMatchObject({ editable: false, onChange: 'admin' });
    expect(of(mine, 'field:living')).toMatchObject({ value: true, onChange: 'admin' });
    expect(of(mine, 'field:narrative')).toMatchObject({ op: 'fields', onChange: 'admin', origin: 'research', removable: true });
    expect(mine.paragraphs[0]).toMatchObject({ key: 'paragraph:0', onChange: 'admin', origin: 'research' });
    expect(mine.lists).toMatchObject({ names: { canAdd: true, onChange: 'at-once' }, life: { canAdd: true, onChange: 'at-once' }, paragraphs: { canAdd: false, onChange: 'at-once' } });
    // a waiting change is shown against the fact it is about
    const w = await change(bea, 'bea', { op: { op: 'fields', fields: { summary: 'Another summary.' }, was: { summary: 'Keeps the family papers.' } }, sources: self });
    expect(of((await bea.get('/api/people/bea/profile')).body, 'field:narrative').waiting).toEqual([w.body.change.id]);
    // another member: the person answers first, then an administrator for what is critical
    const lees = (await lee.get('/api/people/bea/profile')).body;
    expect(of(lees, 'field:born')).toMatchObject({ onChange: 'subject', alsoAdmin: true });
    expect(of(lees, 'field:wall')).toMatchObject({ onChange: 'subject' });
    expect(of(lees, 'field:wall').alsoAdmin).toBeUndefined();
    expect(of(lees, 'field:about')).toMatchObject({ editable: false });
    expect(of(lees, 'portrait')).toMatchObject({ editable: false });
    expect(lees.lists.paragraphs).toEqual({ canAdd: false, onChange: 'subject' });
    // a parent of an account-less child: rule 1 as on their own page
    const tom = await signUpRelative(t, await inviteFor(t, 'tom'), 'tom@family.test', 'Tom', 'Alder');
    const kit = (await tom.get('/api/people/kit/profile')).body;
    expect([of(kit, 'field:name').onChange, of(kit, 'field:wall').onChange, of(kit, 'field:living').onChange]).toEqual(['admin', 'at-once', 'admin']);
    // an administrator: everything at once, the grade and the branch included
    const a = (await admin.get('/api/people/bea/profile')).body;
    for (const key of ['field:born', 'field:status', 'field:group', 'field:living', 'field:narrative', 'life:bea:t0']) expect(of(a, key), key).toMatchObject({ editable: true, onChange: 'at-once' });
  });

  it('an administrator removes without a reason (kept when given); a member still says why', async () => {
    const { t, admin, bea, lee } = await world();
    await admin.patch('/api/admin/people/bea', { fields: { aka: ['Bea Fenwick'] } });
    const nameId = (await bea.get('/api/people/bea/profile')).body.header.names.find((n: { full: string }) => n.full === 'Bea Fenwick').id;
    expect((await change(bea, 'bea', { op: { op: 'name-remove', id: nameId } })).body.error).toBe('reason_required');
    expect((await change(bea, 'bea', { op: { op: 'paragraph-remove', index: 0, was: 'Bea still keeps <b>bees</b>.' } })).body.error).toBe('reason_required');
    expect((await change(lee, 'bea', { op: { op: 'connection-remove', relation: 'parent', otherId: 'gus' } })).body.error).toBe('reason_required');
    expect((await change(admin, 'bea', { op: { op: 'name-remove', id: nameId } })).status).toBe(200);
    expect((await change(admin, 'bea', { op: { op: 'paragraph-remove', index: 0, was: 'Bea still keeps <b>bees</b>.' } })).status).toBe(200);
    expect((await change(admin, 'bea', { op: { op: 'life-remove', id: 'bea:t0' } })).status).toBe(200);
    const removed = await change(admin, 'bea', { op: { op: 'connection-remove', relation: 'parent', otherId: 'ivy' } });
    expect(removed.status).toBe(200);
    expect(removed.body.change.summary).toBe('Remove the link to Ivy Alder');
    const withWhy = await change(admin, 'gus', { op: { op: 'life-remove', id: 'gus:t0', reason: 'A duplicate.' } });
    expect((await rows(t, 'SELECT reason FROM fh.change_log WHERE suggestion_id = $1', [withWhy.body.change.id]))[0].reason).toBe('A duplicate.');
    const without = await rows(t, "SELECT reason FROM fh.change_log WHERE table_name = 'parent_link' AND suggestion_id = $1", [removed.body.change.id]);
    expect(without[0].reason).toBeNull();
  });

  it('a source already in the record reads by its title and number; the sender is named by their person too', async () => {
    const { bea, lee } = await world();
    await change(lee, 'bea', { op: { op: 'life-add', item: { type: 'home', place: 'Harwell' } }, sources: [{ kind: 'existing', n: 2, note: 'Household list' }] });
    const item = (await bea.get('/api/me/approvals')).body.waiting[0];
    expect(item.sourceLines).toEqual([{ title: 'Census return', n: 2, url: 'https://example.org/census', citation: 'Household list' }]);
    expect(item.by).toMatchObject({ name: 'Lee Alder', person: { id: 'lee', name: 'Lee Alder' } });
  });
});
