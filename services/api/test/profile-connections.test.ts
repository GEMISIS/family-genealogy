/**
 * "Edit profile", phase 3: a person's direct family connections (parents, partners, children), with
 * someone already in the tree or someone new. Each of the two people is asked; a link both agree to
 * applies without an administrator; a new person and a removal always end with an administrator.
 * Fixture family: bea and tom are gus and ivy's children; lee is ray and fay's; roo is pip's child;
 * gus, ivy and nil have died; fay has no account.
 */
import { describe, expect, it } from 'vitest';
import { importWorkspace } from '../src/db/importer';
import type { Row } from '../src/db/types';
import type { Client, TestApp } from './fixtures';
import { fixtureRaw, inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

const self = [{ kind: 'self' }];
const register = [{ kind: 'link', url: 'https://example.org/register', title: 'Register' }];

async function world() {
  const t = makeApp({ memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, lee };
}
const change = (c: Client, personId: string, body: unknown) => c.post(`/api/people/${personId}/profile/changes`, body);
const add = (relation: string, other: unknown, extra: Record<string, unknown> = {}) => ({ op: { op: 'connection-add', relation, other, ...extra }, sources: register });
const rows = (t: TestApp, sql: string, params: unknown[] = []) => t.db.query<Row>(sql, params);
const answer = (c: Client, id: string, decision = 'approve', note?: string) => c.post(`/api/me/approvals/${id}`, { decision, ...(note ? { note } : {}) });
const notices = async (admin: Client, type: string) => (await admin.get('/api/admin/notices')).body.notices.filter((n: { type: string }) => n.type === type);

describe('family connections', () => {
  it('a link between two members: the proposer\'s side counts as agreed, the other is asked, and both agreeing applies it without an administrator, who is told', async () => {
    const { t, admin, bea, lee } = await world();
    const r = await change(bea, 'bea', add('partner', { personId: 'lee' }, { kind: 'partnership', start: { d: '2001', p: 'Harwell' } }));
    expect(r.status).toBe(202);
    expect(r.body.change).toMatchObject({ summary: 'Add a partner: Lee Alder (partner)', needs: 'subject', waitingOn: [expect.objectContaining({ id: 'lee' })] });
    expect(t.outbox.filter((m) => m.subject.startsWith('A relative suggested')).map((m) => m.to)).toEqual(['lee@family.test']);
    const inbox = (await lee.get('/api/me/approvals')).body;
    expect(inbox.waiting[0]).toMatchObject({ link: true, critical: false, unverified: false, before: null, after: { relation: 'partner', person: expect.objectContaining({ id: 'lee' }), kind: 'partnership', start: { d: '2001', p: 'Harwell' } } });
    const ok = await answer(lee, r.body.change.id);
    expect(ok.body.change).toMatchObject({ state: 'applied', decidedRole: 'members' });
    expect(await rows(t, "SELECT kind, start_date, start_place, grade, origin FROM fh.partnership WHERE id = 'bea~lee'")).toEqual([{ kind: 'partnership', start_date: '2001', start_place: 'Harwell', grade: 'probable', origin: 'site' }]);
    expect((await notices(admin, 'connection-agreed')).length).toBe(1);
    expect((await bea.get('/api/people/bea')).body.person.spouses).toEqual([{ id: 'lee' }]);
    // the tree's index reads it at once: the people index has the partners on both sides
    const index = (await admin.get('/api/people/lee')).body.person;
    expect(index.spouses.map((s: { id: string }) => s.id)).toContain('bea');
  });

  it('a third member proposing asks both, and it applies when both have agreed', async () => {
    const { t, bea, lee } = await world();
    const tom = await signUpRelative(t, await inviteFor(t, 'tom'), 'tom@family.test', 'Tom', 'Alder');
    // lee is recorded as married to uma, so a second marriage is confirmed
    const r = await change(tom, 'bea', add('partner', { personId: 'lee' }, { allowUnusual: true }));
    expect(r.body.change.waitingOn.map((p: { id: string }) => p.id).sort()).toEqual(['bea', 'lee']);
    expect((await answer(bea, r.body.change.id)).body.change).toMatchObject({ state: 'waiting', needs: 'subject' });
    expect((await answer(bea, r.body.change.id)).status).toBe(409);
    expect((await answer(lee, r.body.change.id)).body.change.state).toBe('applied');
  });

  it('a side nobody can answer for (no account, or has died) is an administrator\'s; a child\'s side is answered by a parent with an account', async () => {
    const { t, admin, bea } = await world();
    const dead = await change(bea, 'bea', add('partner', { personId: 'nil' }));
    expect(dead.body.change).toMatchObject({ needs: 'admin', agreed: true });
    expect((await admin.post(`/api/admin/suggestions/${dead.body.change.id}/decision`, { decision: 'approve' })).status).toBe(200);
    expect((await rows(t, "SELECT origin FROM fh.partnership WHERE id = 'bea~nil'"))[0].origin).toBe('site');
    // roo is a child with no account: pip, his parent, answers for him
    const tom = await signUpRelative(t, await inviteFor(t, 'tom'), 'tom@family.test', 'Tom', 'Alder');
    const pip = await signUpRelative(t, await inviteFor(t, 'pip'), 'pip@family.test', 'Pip', 'Alder');
    const foster = await change(tom, 'tom', add('child', { personId: 'roo' }, { kind: 'foster' }));
    expect(foster.body.change).toMatchObject({ needs: 'parent', waitingOn: [expect.objectContaining({ id: 'pip' })] });
    expect((await answer(pip, foster.body.change.id)).body.change).toMatchObject({ state: 'applied', decidedRole: 'members' });
    expect(await rows(t, "SELECT kind, origin FROM fh.parent_link WHERE child_id = 'roo' AND parent_id = 'tom'")).toEqual([{ kind: 'foster', origin: 'site' }]);
  });

  it('a new person and every removal end with an administrator, after the people have agreed', async () => {
    const { t, admin, bea, lee } = await world();
    const made = await change(bea, 'bea', add('child', { newPerson: { name: 'Juno Reed', born: '2004', sex: 'F' } }));
    expect(made.status).toBe(202);
    expect(made.body.change).toMatchObject({ summary: 'New person: Juno Reed, as a child of Bea Alder', needs: 'admin' });
    const queued = (await admin.get('/api/admin/suggestions?status=pending')).body.suggestions.find((s: { id: string }) => s.id === made.body.change.id);
    expect(queued.profile).toMatchObject({ link: true, critical: true, candidates: expect.any(Array) });
    const decided = await admin.post(`/api/admin/suggestions/${made.body.change.id}/decision`, { decision: 'approve' });
    expect(decided.body).toMatchObject({ personId: expect.stringMatching(/^juno-reed/), person: { name: 'Juno Reed' } });
    expect((await rows(t, 'SELECT grade FROM fh.person WHERE id = $1', [decided.body.personId]))[0].grade).toBe('probable');
    expect(await rows(t, 'SELECT kind, origin FROM fh.parent_link WHERE child_id = $1', [decided.body.personId])).toEqual([{ kind: 'birth', origin: 'site' }]);
    // removing: a site-made link goes; the research's is kept as rejected (and so stays out of the tree)
    await change(admin, 'bea', add('partner', { personId: 'lee' }, { allowUnusual: true }));
    const gone = await change(bea, 'bea', { op: { op: 'connection-remove', relation: 'partner', otherId: 'lee', reason: 'We never married.' } });
    expect(gone.body.change).toMatchObject({ summary: 'Remove the link to Lee Alder: We never married.', needs: 'subject' });
    expect((await answer(lee, gone.body.change.id)).body.change).toMatchObject({ state: 'waiting', needs: 'admin' });
    await admin.post(`/api/admin/suggestions/${gone.body.change.id}/decision`, { decision: 'approve' });
    expect(await rows(t, "SELECT 1 FROM fh.partnership WHERE id = 'bea~lee'")).toEqual([]);
    const research = await change(bea, 'bea', { op: { op: 'connection-remove', relation: 'parent', otherId: 'ivy', reason: 'Not my mother.' } });
    expect(research.body.change.needs).toBe('admin');
    await admin.post(`/api/admin/suggestions/${research.body.change.id}/decision`, { decision: 'approve' });
    expect(await rows(t, "SELECT grade, origin FROM fh.parent_link WHERE child_id = 'bea' AND parent_id = 'ivy'")).toEqual([{ grade: 'rejected', origin: 'site' }]);
    expect((await admin.get('/api/people/bea')).body.person.parents).toEqual(['gus']);
  });

  it('refuses the impossible and the duplicate in plain words, and asks to confirm unusual dates', async () => {
    const { bea } = await world();
    const err = async (body: unknown) => (await change(bea, 'bea', body)).body;
    expect((await err(add('parent', { personId: 'bea' }))).error).toBe('invalid_change');
    expect((await err(add('child', { personId: 'gus' }))).error).toBe('would_loop');
    expect((await err(add('parent', { personId: 'gus' }))).error).toBe('already_connected');
    expect((await err(add('parent', { personId: 'lee' }))).error).toBe('too_many_parents');
    expect((await change(bea, 'bea', add('parent', { personId: 'lee' }, { kind: 'adoptive' }))).status).toBe(202);
    expect((await err(add('partner', { personId: 'gus' }))).error).toBe('conflict');
    expect((await err(add('parent', { personId: 'nobody-here' }))).error).toBe('unknown_person');
    // a child born five years after her: confirmable; one born before her (both dates exact): refused
    const young = await err(add('child', { newPerson: { name: 'Odo Reed', born: '1980' } }));
    expect(young).toMatchObject({ error: 'unusual_dates', parentBorn: 1975, childBorn: 1980 });
    expect((await change(bea, 'bea', add('child', { newPerson: { name: 'Odo Reed', born: '1980' } }, { allowUnusual: true }))).status).toBe(202);
    expect((await err(add('child', { newPerson: { name: 'Ula Reed', born: '1970' } }))).error).toBe('implausible_dates');
    // only direct connections
    const far = await err({ op: { op: 'connection-add', relation: 'grandparent', other: { personId: 'ned' } }, sources: register });
    expect(far.error).toBe('invalid_change');
    expect(far.message).toMatch(/open that person's page/);
    // tom is a child of both of her parents already
    expect((await err({ op: { op: 'connection-add', relation: 'sibling', other: { personId: 'tom' } }, sources: register })).error).toBe('already_connected');
    expect((await err({ op: { op: 'connection-add', relation: 'partner', other: { personId: 'lee' } } })).error).toBe('source_required');
  });

  it('a new person of a name already in the record: the candidates first; a second one only on an administrator\'s word', async () => {
    const { admin, bea } = await world();
    const same = await change(bea, 'bea', add('child', { newPerson: { name: 'Kit Alder', born: '2010' } }));
    expect(same.status).toBe(409);
    expect(same.body).toMatchObject({ error: 'namesake_exists', candidates: [expect.objectContaining({ personId: 'kit' })] });
    const sent = await change(bea, 'bea', add('child', { newPerson: { name: 'Kit Alder', born: '2010' } }, { allowDuplicate: true }));
    expect(sent.status).toBe(202);
    expect((await admin.post(`/api/admin/suggestions/${sent.body.change.id}/decision`, { decision: 'approve' })).body.error).toBe('namesake_exists');
    const linked = await admin.post(`/api/admin/suggestions/${sent.body.change.id}/decision`, { decision: 'approve', existingPersonId: 'nil' });
    expect(linked.body).toMatchObject({ suggestion: { status: 'approved' } });
    expect((await admin.get('/api/people/nil')).body.person.parents).toContain('bea');
    // an administrator's own: the namesake check, then at once with allowDuplicate
    expect((await change(admin, 'bea', add('child', { newPerson: { name: 'Kit Alder' } }))).body.error).toBe('namesake_exists');
    const mine = await change(admin, 'bea', add('child', { newPerson: { name: 'Kit Alder' } }, { allowDuplicate: true }));
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ applied: true, personId: expect.stringMatching(/^kit-alder/), person: { name: 'Kit Alder' } });
  });

  it('an administrator just edits: a link at once, its kind changed, without a source', async () => {
    const { t, admin } = await world();
    expect((await change(admin, 'nil', { op: { op: 'connection-add', relation: 'partner', other: { personId: 'zed' } } })).status).toBe(200);
    const edited = await change(admin, 'bea', { op: { op: 'connection-edit', relation: 'parent', otherId: 'gus', kind: 'adoptive', was: { kind: 'birth' } } });
    expect(edited.status).toBe(200);
    expect(await rows(t, "SELECT kind, origin FROM fh.parent_link WHERE child_id = 'bea' AND parent_id = 'gus'")).toEqual([{ kind: 'adoptive', origin: 'site' }]);
    expect((await change(admin, 'bea', { op: { op: 'connection-edit', relation: 'parent', otherId: 'gus', kind: 'foster', was: { kind: 'birth' } } })).body.error).toBe('changed_since');
  });

  it('the import keeps added, edited and removed links', async () => {
    const { t, admin } = await world();
    await change(admin, 'nil', { op: { op: 'connection-add', relation: 'parent', other: { personId: 'hal' }, allowUnusual: true } });
    await change(admin, 'bea', { op: { op: 'connection-edit', relation: 'parent', otherId: 'gus', kind: 'adoptive', was: { kind: 'birth' } } });
    await change(admin, 'gus', { op: { op: 'connection-remove', relation: 'partner', otherId: 'ivy', reason: 'Never married.' } });
    const raw = fixtureRaw();
    const changed = { ...raw, people: raw.people.map((p) => (['nil', 'bea', 'gus', 'ivy'].includes(p.id) ? { ...p, summary: 'Changed by the research.' } : p)) };
    const report = await importWorkspace(t.db, changed, { nowMs: t.now() });
    expect(report.people.updated).toBe(4);
    expect(await rows(t, "SELECT kind, origin FROM fh.parent_link WHERE child_id = 'nil' AND parent_id = 'hal'")).toEqual([{ kind: 'birth', origin: 'site' }]);
    expect(await rows(t, "SELECT kind, origin FROM fh.parent_link WHERE child_id = 'bea' AND parent_id = 'gus'")).toEqual([{ kind: 'adoptive', origin: 'site' }]);
    expect(await rows(t, "SELECT grade, origin FROM fh.partnership WHERE id = 'gus~ivy'")).toEqual([{ grade: 'rejected', origin: 'site' }]);
    t.app.deps.tree.invalidate();
    expect((await admin.get('/api/people/gus')).body.person.spouses).toEqual([]);
  });

  it('the page reads each link as a fact: for a member, each of the two people, and an administrator', async () => {
    const { t, admin, bea, lee } = await world();
    const conn = (p: { connections: { key: string }[] }, key: string) => p.connections.find((c) => c.key === key) as Record<string, unknown>;
    const mine = (await bea.get('/api/people/bea/profile')).body;
    expect(mine.connections.map((c: { key: string }) => c.key).sort()).toEqual(['connection:parent:gus', 'connection:parent:ivy']);
    // gus has died: an administrator decides; it is the research's link: changing it is critical anyway
    expect(conn(mine, 'connection:parent:gus')).toMatchObject({ relation: 'parent', person: expect.objectContaining({ id: 'gus' }), kind: 'birth', role: 'father', origin: 'research', editable: true, removable: true, onChange: 'admin', onRemove: 'admin', value: { kind: 'birth' }, waiting: [] });
    expect(mine.lists.connections).toEqual({ parent: { canAdd: true, onChange: 'subject', onNewPerson: 'admin', alsoAdmin: true }, partner: { canAdd: true, onChange: 'subject', onNewPerson: 'admin', alsoAdmin: true }, child: { canAdd: true, onChange: 'subject', onNewPerson: 'admin', alsoAdmin: true } });
    expect(mine.facts.some((f: { key: string; op: string }) => f.key === 'connection:parent:gus' && f.op === 'connection-edit')).toBe(true);
    // a link between two members, made on the site on nobody's document: each sees that the other answers
    await change(admin, 'bea', { op: { op: 'connection-add', relation: 'partner', other: { personId: 'lee' }, allowUnusual: true } });
    const asBea = conn((await bea.get('/api/people/bea/profile')).body, 'connection:partner:lee');
    expect(asBea, JSON.stringify(asBea)).toMatchObject({ origin: 'site', onChange: 'subject', onRemove: 'subject' });
    expect(asBea.alsoAdmin).toBeUndefined();
    const asLee = conn((await lee.get('/api/people/lee/profile')).body, 'connection:partner:bea');
    expect(asLee).toMatchObject({ role: 'wife', onChange: 'subject' });
    // a third member: both are asked
    const tom = await signUpRelative(t, await inviteFor(t, 'tom'), 'tom@family.test', 'Tom', 'Alder');
    expect(conn((await tom.get('/api/people/bea/profile')).body, 'connection:partner:lee')).toMatchObject({ onChange: 'subject' });
    // a waiting change is shown against the link
    const w = await change(bea, 'bea', { op: { op: 'connection-edit', relation: 'partner', otherId: 'lee', kind: 'partnership', was: { kind: 'marriage' } }, sources: self });
    expect(conn((await bea.get('/api/people/bea/profile')).body, 'connection:partner:lee').waiting).toEqual([w.body.change.id]);
    // an administrator: everything at once
    const a = (await admin.get('/api/people/bea/profile')).body;
    expect(conn(a, 'connection:parent:gus')).toMatchObject({ onChange: 'at-once', onRemove: 'at-once' });
    expect(a.lists.connections.child).toEqual({ canAdd: true, onChange: 'at-once', onNewPerson: 'at-once' });
  });
});
