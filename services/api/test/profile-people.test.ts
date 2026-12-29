/**
 * Adding people, and ended marriages (docs/spec.md, "Adding people, and ended marriages"): parents of every
 * kind, a child with both parents at once, a brother or sister, someone on their own, divorces and the like.
 * Fixture family: bea and tom are gus and ivy's children (both have died); rex was ivy's earlier husband;
 * lee is ray (died) and fay (no account)'s child, married to uma; pip is lee and uma's; roo is pip's.
 */
import { describe, expect, it } from 'vitest';
import { findDuplicates } from '../src/core/profile-duplicates';
import type { Row } from '../src/db/types';
import type { RawData } from '../src/core/types';
import type { Client, Reply, TestApp } from './fixtures';
import { fixtureRaw, inviteFor, makeApp, reimport, signInAdmin, signUpRelative } from './fixtures';

const self = [{ kind: 'self' }];
const register = [{ kind: 'link', url: 'https://example.org/register', title: 'Register' }];

async function world() {
  const t = makeApp({ memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const join = async (id: string) => signUpRelative(t, await inviteFor(t, id), `${id}@family.test`, id[0].toUpperCase() + id.slice(1), 'Alder');
  return { t, admin, join };
}
const change = (c: Client, personId: string, body: unknown) => c.post(`/api/people/${personId}/profile/changes`, body);
const add = (relation: string, other: unknown, extra: Record<string, unknown> = {}) => ({ op: { op: 'connection-add', relation, other, ...extra }, sources: register });
const edit = (otherId: string, how: Record<string, unknown>, was: Record<string, unknown> = {}) => ({ op: { op: 'connection-edit', relation: 'partner', otherId, ...how, was }, sources: register });
const who = (personId: string) => ({ personId });
const someone = (name: string, extra: Record<string, unknown> = {}) => ({ newPerson: { name, ...extra } });
const rows = (t: TestApp, sql: string, params: unknown[] = []) => t.db.query<Row>(sql, params);
const links = (t: TestApp, childId: string) => rows(t, "SELECT parent_id, kind, origin FROM fh.parent_link WHERE child_id = $1 AND grade <> 'rejected' ORDER BY position, parent_id", [childId]);
const ok = (r: Reply, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r;
};
const answer = (c: Client, id: string) => c.post(`/api/me/approvals/${id}`, { decision: 'approve' });
const decide = (admin: Client, id: string, more: Record<string, unknown> = {}) => admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve', ...more });
const person = async (c: Client, id: string) => (await c.get(`/api/people/${id}`)).body.person;
const profile = async (c: Client, id: string) => (await c.get(`/api/people/${id}/profile`)).body;
const lifeOf = async (c: Client, id: string) => {
  const l = (await c.get(`/api/people/${id}/life`)).body;
  return [...l.entries, ...l.undated] as { kind: string; text: string; date: string; placeText: string; year: number | null }[];
};
const queued = async (admin: Client, id: string) => (await admin.get('/api/admin/suggestions?status=pending')).body.suggestions.find((s: { id: string }) => s.id === id);
/** The record as the research has it, with these people's entries changed (so the import writes them again). */
const rebuilt = (ids: string[]): RawData => {
  const raw = fixtureRaw();
  return { ...raw, people: raw.people.map((p) => (ids.includes(p.id) ? { ...p, summary: 'Changed by the research.' } : p)) };
};

describe('parents', () => {
  it('a first parent, a second one, and step, adoptive or foster parents beside two by birth; the same from the parent\'s side', async () => {
    const { t, admin, join } = await world();
    const uma = await join('uma');
    // no parent on record: the person adds one (nobody can answer for fay: an administrator)
    const first = ok(await change(uma, 'uma', add('parent', who('fay'))), 202);
    expect(first.body.change.needs).toBe('admin');
    ok(await decide(admin, first.body.change.id));
    // a second, someone new: an administrator
    const second = ok(await change(uma, 'uma', add('parent', someone('Odo Reed', { sex: 'M' }))), 202);
    const made = ok(await decide(admin, second.body.change.id)).body.personId as string;
    expect(await links(t, 'uma')).toEqual([
      { parent_id: 'fay', kind: 'birth', origin: 'site' },
      { parent_id: made, kind: 'birth', origin: 'site' },
    ]);
    expect((await change(admin, 'uma', add('parent', who('hal')))).body.error).toBe('too_many_parents');
    // beside them, each other kind: from the child's page, and from the parent's as a child of that kind
    ok(await change(admin, 'uma', add('parent', who('val'), { kind: 'step' })));
    ok(await change(admin, 'uma', add('parent', who('hal'), { kind: 'adoptive' })));
    ok(await change(admin, 'nil', add('child', who('uma'), { kind: 'foster' })));
    expect((await links(t, 'uma')).map((l) => `${l.parent_id} ${l.kind}`).sort()).toEqual([`fay birth`, `hal adoptive`, `nil foster`, `${made} birth`, 'val step'].sort());
    const p = await person(admin, 'uma');
    expect(p.parents).toEqual(['fay', made]);
    expect(p.adoptive).toEqual(['hal']);
    expect(p.steps).toEqual([{ id: 'val', kind: 'step' }]);
    expect((await profile(admin, 'uma')).connections.filter((c: { relation: string }) => c.relation === 'parent').map((c: { role: string }) => c.role).sort()).toEqual(['adoptive father', 'foster father', 'mother', 'father', 'step-mother'].map((x) => x.replace('step-mother', 'stepmother')).sort());
    // the import leaves them all
    await reimport(t, rebuilt(['uma', 'fay', 'hal', 'val', 'nil']));
    expect((await links(t, 'uma')).length).toBe(5);
    expect((await person(admin, 'uma')).steps).toEqual([{ id: 'val', kind: 'step' }]);
  });

  it('a step-parent who is a parent\'s partner: the marriage is not asked for again, and the research\'s derived step relation is the same one', async () => {
    const { t, admin, join } = await world();
    const bea = await join('bea');
    const partnerships = async () => (await rows(t, 'SELECT id FROM fh.partnership')).length;
    const before = await partnerships();
    // bea says it of herself; rex has died, so an administrator
    const r = ok(await change(bea, 'bea', add('parent', who('rex'), { kind: 'step' })), 202);
    ok(await decide(admin, r.body.change.id));
    expect((await person(admin, 'bea')).steps).toEqual([{ id: 'rex', via: 'ivy', kind: 'step' }]);
    expect((await admin.get('/api/relationship?a=rex&b=bea')).body.label).toBe('stepfather');
    // tom has the research's own step relation to rex (an earlier marriage): saying he was a step-father makes that one say so
    expect((await person(admin, 'tom')).steps).toEqual([{ id: 'rex', via: 'ivy', kind: 'earlier' }]);
    ok(await change(admin, 'tom', add('parent', who('rex'), { kind: 'step' })));
    expect((await person(admin, 'tom')).steps).toEqual([{ id: 'rex', via: 'ivy', kind: 'step' }]);
    expect(await rows(t, "SELECT kind, origin, step_timing FROM fh.parent_link WHERE child_id = 'tom' AND parent_id = 'rex'")).toEqual([{ kind: 'step', origin: 'site', step_timing: 'after-birth' }]);
    expect(await partnerships()).toBe(before);
    expect((await change(admin, 'tom', add('parent', who('rex'), { kind: 'step' }))).body.error).toBe('already_connected');
    await reimport(t, rebuilt(['tom', 'bea', 'rex', 'ivy']));
    expect((await person(admin, 'tom')).steps).toEqual([{ id: 'rex', via: 'ivy', kind: 'step' }]);
    // taken off: it was the research's row, so it is kept as turned down and an import does not bring it back
    ok(await change(admin, 'tom', { op: { op: 'connection-remove', relation: 'parent', otherId: 'rex' } }));
    expect(await rows(t, "SELECT grade FROM fh.parent_link WHERE child_id = 'tom' AND parent_id = 'rex'")).toEqual([{ grade: 'rejected' }]);
    const again = rebuilt(['tom']);
    await reimport(t, { ...again, people: again.people.map((p) => (p.id === 'tom' ? { ...p, summary: 'Changed once more.' } : p)) });
    expect((await person(admin, 'tom')).steps).toBeUndefined();
  });

  it('a step-parent with an account is asked like any parent; ages are only confirmed for parents not by birth', async () => {
    const { t, admin, join } = await world();
    const bea = await join('bea');
    const uma = await join('uma');
    const r = ok(await change(bea, 'bea', add('parent', who('uma'), { kind: 'step' })), 202);
    expect(r.body.change).toMatchObject({ needs: 'subject', waitingOn: [expect.objectContaining({ id: 'uma' })] });
    expect(ok(await answer(uma, r.body.change.id)).body.change).toMatchObject({ state: 'applied', decidedRole: 'members' });
    expect((await links(t, 'bea')).map((l) => `${l.parent_id} ${l.kind}`)).toContain('uma step');
    // a step-parent younger than the child is confirmed, not refused; an adoptive parent born after the child likewise
    const young = someone('Ula Reed', { born: '1980' });
    expect((await change(admin, 'bea', add('parent', young, { kind: 'step' }))).body.error).toBe('unusual_dates');
    ok(await change(admin, 'bea', add('parent', young, { kind: 'step', allowUnusual: true })));
    expect((await change(admin, 'bea', add('parent', someone('Una Reed', { born: '1981' }), { kind: 'adoptive' }))).body.error).toBe('unusual_dates');
  });
});

describe('a child with both parents', () => {
  const both = (t: TestApp, childId: string) => links(t, childId).then((l) => l.map((x) => x.parent_id));

  it('one change makes both links: the proposer\'s side counts, the other parent and the child are asked', async () => {
    const { t, admin, join } = await world();
    const bea = await join('bea');
    const tom = await join('tom');
    const uma = await join('uma');
    const r = ok(await change(bea, 'bea', add('child', who('uma'), { coParentId: 'tom' })), 202);
    expect(r.body.change).toMatchObject({ summary: 'Add a child: Uma Alder (daughter of Bea Alder and Tom Alder)', needs: 'subject' });
    expect(r.body.change.waitingOn.map((p: { id: string }) => p.id).sort()).toEqual(['tom', 'uma']);
    expect(t.outbox.filter((m) => m.subject.startsWith('A relative suggested')).map((m) => m.to).sort()).toEqual(['tom@family.test', 'uma@family.test']);
    expect((await tom.get('/api/me/approvals')).body.waiting[0]).toMatchObject({ after: { relation: 'child', coParent: expect.objectContaining({ id: 'tom' }) } });
    expect(ok(await answer(tom, r.body.change.id)).body.change.state).toBe('waiting');
    expect(ok(await answer(uma, r.body.change.id)).body.change).toMatchObject({ state: 'applied', decidedRole: 'members', outcome: 'Kept by everyone it concerns' });
    expect((await both(t, 'uma')).sort()).toEqual(['bea', 'tom']);
    // each page shows its own end of it, and who suggested and kept it
    for (const [page, key] of [['bea', 'connection:child:uma'], ['tom', 'connection:child:uma'], ['uma', 'connection:parent:tom']]) {
      expect((await profile(admin, page)).connections.find((c: { key: string }) => c.key === key)?.attribution, `${page} ${key}`).toMatchObject({ decidedRole: 'members' });
    }
  });

  it('a new child waits for an administrator after the other parent; an administrator\'s is made at once, father first', async () => {
    const { t, admin, join } = await world();
    const lee = await join('lee');
    const uma = await join('uma');
    const r = ok(await change(uma, 'uma', add('child', someone('Juno Reed', { sex: 'F' }), { coParentId: 'lee' })), 202);
    expect(r.body.change).toMatchObject({ summary: 'New person: Juno Reed, as a child of Uma Alder and Lee Alder', needs: 'subject', waitingOn: [expect.objectContaining({ id: 'lee' })] });
    expect(ok(await answer(lee, r.body.change.id)).body.change).toMatchObject({ state: 'waiting', needs: 'admin' });
    const done = ok(await decide(admin, r.body.change.id));
    expect(await both(t, done.body.personId)).toEqual(['lee', 'uma']);
    const at = ok(await change(admin, 'lee', add('child', someone('Kai Reed'), { coParentId: 'uma' })));
    expect(await both(t, at.body.personId)).toEqual(['lee', 'uma']);
    await reimport(t, rebuilt(['lee', 'uma']));
    expect(await both(t, at.body.personId)).toEqual(['lee', 'uma']);
  });

  it('a third member asks both parents; an existing child of one gets only the link it lacks', async () => {
    const { t, admin, join } = await world();
    const bea = await join('bea');
    const lee = await join('lee');
    const uma = await join('uma');
    const r = ok(await change(bea, 'lee', add('child', someone('Juno Reed'), { coParentId: 'uma' })), 202);
    expect(r.body.change.waitingOn.map((p: { id: string }) => p.id).sort()).toEqual(['lee', 'uma']);
    expect(ok(await answer(lee, r.body.change.id)).body.change.state).toBe('waiting');
    expect(ok(await answer(uma, r.body.change.id)).body.change).toMatchObject({ state: 'waiting', needs: 'admin' });
    // tom is bea's brother; nil is given as lee's child alone first, then "with uma"
    ok(await change(admin, 'lee', add('child', who('nil'))));
    ok(await change(admin, 'lee', add('child', who('nil'), { coParentId: 'uma' })));
    expect(await both(t, 'nil')).toEqual(['lee', 'uma']);
    expect((await change(admin, 'lee', add('child', who('nil'), { coParentId: 'uma' }))).body.error).toBe('already_connected');
  });

  it('refusals and the unusual-dates confirmation look at both parents', async () => {
    const { admin } = await world();
    const err = async (body: unknown) => (await change(admin, 'bea', body)).body;
    expect(await err(add('child', someone('Odo Reed', { born: '2000' }), { coParentId: 'ned' }))).toMatchObject({ error: 'unusual_dates', parentId: 'ned', message: expect.stringMatching(/^Ned Alder would be 80/) });
    expect((await err(add('child', someone('Odo Reed'), { coParentId: 'bea' }))).error).toBe('invalid_change');
    expect((await err(add('child', who('tom'), { coParentId: 'tom' }))).error).toBe('invalid_change');
    expect((await err(add('child', someone('Odo Reed'), { coParentId: 'nobody-here' }))).error).toBe('unknown_person');
    // roo has one parent by birth already: two more would be three
    expect((await err(add('child', who('roo'), { coParentId: 'tom' }))).error).toBe('too_many_parents');
    // gus is bea's father: a loop from either parent's side
    expect((await err(add('child', who('gus'), { coParentId: 'nil' }))).error).toBe('would_loop');
    expect((await err(add('parent', who('nil'), { coParentId: 'tom' }))).error).toBe('invalid_change');
  });
});

describe('a brother or sister', () => {
  const sibling = (other: unknown, extra: Record<string, unknown> = {}) => add('sibling', other, extra);

  it('is added as a child of the parents on record, full or half, and needs a parent first', async () => {
    const { t, admin } = await world();
    const full = ok(await change(admin, 'bea', sibling(someone('Juno Reed', { sex: 'F' }))));
    expect(full.body.change.summary).toBe('Add a sister: Juno Reed (a child of Gus Alder and Ivy Alder)');
    expect((await links(t, full.body.personId)).map((l) => l.parent_id)).toEqual(['gus', 'ivy']);
    expect((await change(admin, 'bea', sibling(someone('Kai Reed'), { kind: 'half' }))).body.message).toMatch(/which parent/);
    expect((await change(admin, 'bea', sibling(someone('Kai Reed'), { sharedParentIds: ['ivy'] }))).body.message).toMatch(/kind "half"/);
    expect((await change(admin, 'bea', sibling(someone('Kai Reed'), { kind: 'half', sharedParentIds: ['ned'] }))).body.error).toBe('invalid_change');
    const half = ok(await change(admin, 'bea', sibling(someone('Kai Reed', { sex: 'M' }), { kind: 'half', sharedParentIds: ['ivy'] })));
    expect(half.body.change.summary).toBe('Add a half-brother: Kai Reed (a child of Ivy Alder)');
    expect((await links(t, half.body.personId)).map((l) => l.parent_id)).toEqual(['ivy']);
    // uma has no parent on record
    const none = await change(admin, 'uma', sibling(someone('Lou Reed')));
    expect(none.status).toBe(409);
    expect(none.body).toMatchObject({ error: 'no_parents', message: expect.stringMatching(/Add a parent first/) });
    expect((await change(admin, 'bea', sibling(who('gus')))).body.error).toBe('invalid_change');
    expect((await change(admin, 'bea', sibling(who('kit')))).body.error).toBe('too_many_parents');
    expect((await change(admin, 'bea', { op: { op: 'connection-remove', relation: 'sibling', otherId: 'tom' } })).body.error).toBe('invalid_change');
    await reimport(t, rebuilt(['gus', 'ivy', 'bea']));
    expect((await links(t, full.body.personId)).map((l) => l.parent_id)).toEqual(['gus', 'ivy']);
  });
});

describe('a brother or sister, who answers', () => {
  it('each parent, and the brother or sister with an account; then it applies without an administrator', async () => {
    // nil, here, is a living person with an account and no parents
    const raw = fixtureRaw();
    const t = makeApp({ memberChanges: 'approve-first', raw: { ...raw, people: raw.people.map((p) => (p.id === 'nil' ? { ...p, years: '', died: undefined, living: 1 } : p)) } });
    const admin = await signInAdmin(t);
    const join = async (id: string, name: string) => signUpRelative(t, await inviteFor(t, id), `${id}@family.test`, name, 'Alder');
    const pip = await join('pip', 'Pip');
    const lee = await join('lee', 'Lee');
    const uma = await join('uma', 'Uma');
    const nil = await join('nil', 'Nil');
    const r = ok(await change(pip, 'pip', add('sibling', who('nil'))), 202);
    expect(r.body.change.waitingOn.map((p: { id: string }) => p.id).sort()).toEqual(['lee', 'nil', 'uma']);
    // the person whose page it is sees it waiting, and has no say of their own in it
    expect((await pip.get('/api/me/approvals')).body.count).toBe(0);
    expect((await profile(pip, 'pip')).pending.map((c: { id: string }) => c.id)).toContain(r.body.change.id);
    expect(ok(await answer(lee, r.body.change.id)).body.change.state).toBe('waiting');
    expect(ok(await answer(uma, r.body.change.id)).body.change.state).toBe('waiting');
    expect(ok(await answer(nil, r.body.change.id)).body.change).toMatchObject({ state: 'applied', decidedRole: 'members' });
    expect((await links(t, 'nil')).map((l) => l.parent_id)).toEqual(['lee', 'uma']);
    expect((await profile(admin, 'uma')).connections.find((c: { key: string }) => c.key === 'connection:child:nil')?.attribution).toBeDefined();
    // a parent who proposes it answers their own side; someone new still ends with an administrator
    const n = ok(await change(lee, 'pip', add('sibling', someone('Juno Reed', { sex: 'F' }))), 202);
    expect(n.body.change.waitingOn.map((p: { id: string }) => p.id)).toEqual(['uma']);
    expect(ok(await answer(uma, n.body.change.id)).body.change).toMatchObject({ state: 'waiting', needs: 'admin' });
    const done = ok(await decide(admin, n.body.change.id));
    expect((await links(t, done.body.personId)).map((l) => l.parent_id)).toEqual(['lee', 'uma']);
  });

  it('parents who have died cannot be asked: an administrator decides', async () => {
    const { admin, join } = await world();
    const bea = await join('bea');
    const r = ok(await change(bea, 'bea', add('sibling', someone('Juno Reed', { sex: 'F' }))), 202);
    expect(r.body.change).toMatchObject({ needs: 'admin', waitingOn: [] });
    expect((await queued(admin, r.body.change.id)).profile).toMatchObject({ after: { relation: 'sibling', sharedParents: [expect.objectContaining({ id: 'gus' }), expect.objectContaining({ id: 'ivy' })] }, candidates: expect.any(Array) });
    ok(await decide(admin, r.body.change.id));
  });
});

describe('someone on their own: POST /api/people', () => {
  const parts = { given: 'Juno May', surname: 'Reed', nickname: 'Jay', born: '2004', sex: 'F', living: true, note: 'My neighbour\'s girl.' };

  it('an administrator\'s is made at once, with the name in parts, and kept through an import', async () => {
    const { t, admin } = await world();
    const r = ok(await admin.post('/api/people', { ...parts, birthSurname: 'Fenn', sources: register }));
    expect(r.body).toMatchObject({ applied: true, personId: expect.stringMatching(/^juno-may/), person: { name: 'Juno May "Jay" Reed' }, change: { summary: 'New person: Juno May "Jay" Reed', state: 'applied' } });
    const id = r.body.personId as string;
    expect(await person(admin, id)).toMatchObject({ given: 'Juno May', surname: 'Reed', nickname: 'Jay', birthSurname: 'Fenn', surnameAtBirth: 'Fenn', living: 1, born: { d: '2004' }, status: 'probable' });
    // what was sent is cited for the person
    expect((await person(admin, id)).src).toHaveLength(1);
    await reimport(t, rebuilt(['bea']));
    expect(await person(admin, id)).toMatchObject({ surname: 'Reed', nickname: 'Jay', src: [expect.any(Number)] });
    expect((await admin.post('/api/people', {})).status).toBe(400);
  });

  it('a member\'s waits for an administrator, in My suggestions and the queue; the administrator makes them or not', async () => {
    const { t, admin, join } = await world();
    const bea = await join('bea');
    const r = ok(await bea.post('/api/people', parts), 202);
    expect(r.body).toMatchObject({ applied: false, change: { state: 'waiting', needs: 'admin', waitingOn: [] } });
    expect((await bea.get('/api/suggestions')).body.suggestions[0]).toMatchObject({ id: r.body.change.id, summary: 'New person: Juno May "Jay" Reed', personId: null });
    expect((await queued(admin, r.body.change.id)).profile).toMatchObject({ person: null, critical: true, after: { newPerson: expect.objectContaining({ surname: 'Reed' }) }, candidates: expect.any(Array), key: 'person:new' });
    const done = ok(await decide(admin, r.body.change.id));
    expect(done.body).toMatchObject({ personId: expect.stringMatching(/^juno-may/), person: { name: 'Juno May "Jay" Reed' } });
    expect(await person(admin, done.body.personId)).toMatchObject({ surname: 'Reed' });
    const no = ok(await bea.post('/api/people', { name: 'Lou Reed' }), 202);
    ok(await admin.post(`/api/admin/suggestions/${no.body.change.id}/decision`, { decision: 'reject' }));
    expect(await rows(t, "SELECT 1 FROM fh.person WHERE display_name = 'Lou Reed'")).toEqual([]);
  });

  it('the namesake check and allowDuplicate, as for a link', async () => {
    const { t, admin, join } = await world();
    const bea = await join('bea');
    const asked = await bea.post('/api/people', { name: 'Nil Stone' });
    expect(asked.status).toBe(409);
    expect(asked.body).toMatchObject({ error: 'namesake_exists', candidates: expect.any(Array) });
    const r = ok(await bea.post('/api/people', { name: 'Nil Stone', allowDuplicate: true }), 202);
    expect((await queued(admin, r.body.change.id)).profile.candidates[0]).toMatchObject({ personId: 'nil' });
    expect((await decide(admin, r.body.change.id)).body.error).toBe('namesake_exists');
    expect((await decide(admin, r.body.change.id, { existingPersonId: 'nil' })).body.error).toBe('invalid_decision');
    ok(await decide(admin, r.body.change.id, { allowDuplicate: true }));
    expect(await rows(t, "SELECT 1 FROM fh.person WHERE display_name = 'Nil Stone'")).toHaveLength(2);
    expect((await admin.post('/api/people', { name: 'Nil Stone' })).body.error).toBe('namesake_exists');
    ok(await admin.post('/api/people', { name: 'Nil Stone', allowDuplicate: true }));
  });

  it('with a first link it is that link added on the other person\'s page', async () => {
    const { t, admin, join } = await world();
    const bea = await join('bea');
    const at = ok(await admin.post('/api/people', { given: 'Kai', surname: 'Reed', link: { relation: 'child', personId: 'nil', kind: 'adoptive' } }));
    expect(await links(t, at.body.personId)).toEqual([{ parent_id: 'nil', kind: 'adoptive', origin: 'site' }]);
    expect(await person(admin, at.body.personId)).toMatchObject({ name: 'Kai Reed', surname: 'Reed' });
    expect((await bea.post('/api/people', { name: 'Lou Reed', link: { relation: 'partner', personId: 'bea' } })).body.error).toBe('source_required');
    const r = ok(await bea.post('/api/people', { name: 'Lou Reed', link: { relation: 'partner', personId: 'bea' }, sources: self }), 202);
    expect(r.body.change).toMatchObject({ summary: 'New person: Lou Reed, as the partner of Bea Alder', needs: 'admin' });
    ok(await decide(admin, r.body.change.id));
  });
});

describe('marriages and partnerships that ended', () => {
  const spouseOf = async (c: Client, id: string, other: string) => {
    const p = await person(c, id);
    return { spouse: p.spouses.find((s: { id: string }) => s.id === other), union: p.unions.find((u: { id: string }) => u.id === other) };
  };

  it('an end is set, changed and cleared; the link stays; both pages, the index and the record\'s words say it', async () => {
    const { t, admin } = await world();
    const was = { kind: 'marriage', start: { d: null, p: null }, end: { d: null, reason: null } };
    ok(await change(admin, 'lee', edit('uma', { start: { d: '1970', p: 'Dunmere' } }, was)));
    ok(await change(admin, 'lee', edit('uma', { end: { d: '1984', reason: 'divorce', p: 'Reno' } }, { end: { d: null, reason: null } })));
    const here = await spouseOf(admin, 'lee', 'uma');
    expect(here.spouse.m).toBe('1970, Dunmere; divorced 1984, Reno');
    expect(here.union).toEqual({ id: 'uma', kind: 'marriage', start: { d: '1970', year: 1970 }, end: { reason: 'divorce', d: '1984', year: 1984, p: 'Reno', by: 'link' } });
    expect((await spouseOf(admin, 'uma', 'lee')).union.end).toMatchObject({ reason: 'divorce', by: 'link' });
    const index = (await admin.get('/api/index')).body.people.find((p: { id: string }) => p.id === 'uma');
    expect(index.unions[0].end).toMatchObject({ reason: 'divorce', d: '1984' });
    const fact = (await profile(admin, 'uma')).connections.find((c: { key: string }) => c.key === 'connection:partner:lee');
    expect(fact).toMatchObject({ role: 'former husband', end: { d: '1984', reason: 'divorce', p: 'Reno' }, editable: true });
    expect((await profile(admin, 'uma')).facts.find((f: { key: string }) => f.key === 'derived:marriage-end:lee')).toMatchObject({ derivedFrom: 'connection:partner:lee', label: 'Marriage ended', removable: false, value: { d: '1984', p: 'Reno', reason: 'divorce' } });
    for (const [id, name] of [['lee', 'Uma Alder'], ['uma', 'Lee Alder']]) {
      expect((await lifeOf(admin, id)).filter((e) => e.kind === 'marriage-end')).toEqual([expect.objectContaining({ text: `Divorced from ${name}`, date: '1984', year: 1984, placeText: 'Reno' })]);
    }
    // changed
    ok(await change(admin, 'lee', edit('uma', { end: { reason: 'separation', p: null } }, { end: { d: '1984', reason: 'divorce', p: 'Reno' } })));
    expect((await lifeOf(admin, 'uma')).find((e) => e.kind === 'marriage-end')?.text).toBe('Separated from Lee Alder');
    ok(await change(admin, 'lee', edit('uma', { end: { reason: 'annulment' } })));
    expect((await lifeOf(admin, 'uma')).find((e) => e.kind === 'marriage-end')?.text).toBe('Marriage annulled');
    // a death is already its own fact
    ok(await change(admin, 'lee', edit('uma', { end: { reason: 'death' } })));
    expect((await lifeOf(admin, 'uma')).filter((e) => e.kind === 'marriage-end')).toEqual([]);
    expect((await profile(admin, 'uma')).facts.some((f: { key: string }) => f.key.startsWith('derived:marriage-end'))).toBe(false);
    // cleared
    ok(await change(admin, 'lee', edit('uma', { end: null }, { end: { d: '1984', reason: 'death' } })));
    expect((await spouseOf(admin, 'lee', 'uma')).union.end).toBeNull();
    expect((await spouseOf(admin, 'lee', 'uma')).spouse.m).toBeUndefined();
    expect(await rows(t, "SELECT grade, end_date, end_reason, end_place, end_year FROM fh.partnership WHERE id = 'lee~uma'")).toEqual([{ grade: expect.not.stringMatching('rejected'), end_date: null, end_reason: null, end_place: null, end_year: null }]);
    expect((await change(admin, 'lee', edit('uma', { end: { d: '1990' } }, { end: { d: '1984', reason: 'divorce' } }))).body.error).toBe('changed_since');
    expect((await change(admin, 'lee', edit('uma', { end: { p: '12 Elm Street' } }))).body.error).toBe('street_address');
  });

  it('a member records a divorce: the other is asked, and an administrator decides for a link the research made; another member asks both', async () => {
    const { admin, join } = await world();
    const bea = await join('bea');
    const lee = await join('lee');
    const uma = await join('uma');
    const end = { end: { d: '2001', reason: 'divorce' } };
    const r = ok(await change(lee, 'lee', edit('uma', end)), 202);
    expect(r.body.change).toMatchObject({ needs: 'subject', waitingOn: [expect.objectContaining({ id: 'uma' })] });
    expect(ok(await answer(uma, r.body.change.id)).body.change).toMatchObject({ state: 'waiting', needs: 'admin' });
    ok(await decide(admin, r.body.change.id));
    expect((await spouseOf(admin, 'uma', 'lee')).union.end).toMatchObject({ reason: 'divorce' });
    const again = ok(await change(bea, 'uma', edit('lee', { end: { d: '2002' } })), 202);
    expect(again.body.change.waitingOn.map((p: { id: string }) => p.id).sort()).toEqual(['lee', 'uma']);
  });

  it('a second marriage is accepted when the first has ended, and confirmed when it has not', async () => {
    const { admin, join } = await world();
    const lee = await join('lee');
    const open = await change(lee, 'lee', add('partner', who('nil')));
    expect(open.status).toBe(409);
    expect(open.body).toMatchObject({ error: 'already_married', personId: 'lee', partners: [expect.objectContaining({ id: 'uma' })], message: expect.stringMatching(/allowUnusual/) });
    // from the other end too, and an administrator is asked to confirm the same way
    expect((await change(admin, 'nil', add('partner', who('lee')))).body.error).toBe('already_married');
    // a new person as the second spouse is asked about as well
    expect((await change(admin, 'lee', add('partner', someone('Lou Reed')))).body.error).toBe('already_married');
    // overridden
    ok(await change(lee, 'lee', add('partner', who('nil'), { allowUnusual: true })), 202);
    // a former marriage added with its end is no second one, and a partnership is not asked about
    ok(await change(admin, 'lee', add('partner', someone('Ida Reed'), { end: { d: '1999', reason: 'divorce' } })));
    ok(await change(admin, 'lee', add('partner', someone('Ima Reed'), { kind: 'partnership' })));
    // divorced on the link: a later marriage goes straight in
    ok(await change(admin, 'lee', edit('uma', { end: { d: '2001', reason: 'divorce' } })));
    ok(await change(admin, 'lee', add('partner', who('val'))));
    expect((await person(admin, 'lee')).spouses.map((s: { id: string }) => s.id)).toEqual(expect.arrayContaining(['uma', 'val']));
    expect((await spouseOf(admin, 'lee', 'uma')).union.end).toMatchObject({ reason: 'divorce' });
    // the same two again is a change of that link
    expect((await change(admin, 'lee', add('partner', who('uma')))).body.error).toBe('already_connected');
  });

  it('a partner\'s recorded death ends a marriage though the link does not say so: "widow of", and free to marry again', async () => {
    const { admin, join } = await world();
    const fay = await join('fay');
    const { union } = await spouseOf(admin, 'fay', 'ray');
    expect(union).toEqual({ id: 'ray', kind: 'marriage', start: null, end: { reason: 'death', d: '2018', year: 2018, by: 'death', who: 'ray' } });
    expect((await lifeOf(admin, 'fay')).filter((e) => e.kind === 'marriage-end')).toEqual([]);
    // of two who have both died, the earlier death ended it
    expect((await spouseOf(admin, 'gus', 'ivy')).union.end).toMatchObject({ who: 'gus', d: '2015' });
    ok(await change(fay, 'fay', add('partner', who('nil'))), 202);
    ok(await change(admin, 'fay', add('partner', who('val'))));
  });

  it('a marriage recorded while a partner waited to be added: the decider is told, and may apply it all the same', async () => {
    const { admin, join } = await world();
    const bea = await join('bea');
    const r = ok(await change(bea, 'bea', add('partner', who('nil'))), 202);
    ok(await change(admin, 'bea', add('partner', someone('Lou Reed'))));
    const refused = await decide(admin, r.body.change.id);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('changed_since');
    ok(await decide(admin, r.body.change.id, { acceptCurrent: true }));
  });

  it('an end recorded on the site survives an import', async () => {
    const { t, admin } = await world();
    ok(await change(admin, 'lee', edit('uma', { end: { d: '1984', reason: 'divorce', p: 'Reno' } })));
    ok(await change(admin, 'gus', edit('ivy', { start: { d: '1972' }, end: { d: '1990', reason: 'divorce' } })));
    ok(await change(admin, 'bea', add('partner', who('nil'), { start: { d: '1995' }, end: { d: '1999', reason: 'separation' } })));
    await reimport(t, rebuilt(['lee', 'uma', 'gus', 'ivy', 'bea', 'nil']));
    expect(await rows(t, "SELECT id, end_date, end_reason, end_place, origin FROM fh.partnership WHERE end_reason IS NOT NULL ORDER BY id")).toEqual([
      { id: 'bea~nil', end_date: '1999', end_reason: 'separation', end_place: null, origin: 'site' },
      { id: 'gus~ivy', end_date: '1990', end_reason: 'divorce', end_place: null, origin: 'site' },
      { id: 'lee~uma', end_date: '1984', end_reason: 'divorce', end_place: 'Reno', origin: 'site' },
    ]);
    expect((await spouseOf(admin, 'bea', 'nil')).spouse.m).toBe('1995; separated 1999');
  });

  it('marriage and marriage-end entries are never offered as duplicates', () => {
    const entry = (key: string, kind: string) => ({ key, type: 'event' as const, kind, title: 'Married Ivy', organization: '', place: 'Harrogate', year: 1972, endYear: null });
    for (const kind of ['marriage', 'marriage-end']) expect(findDuplicates([entry('a', kind), entry('b', kind)], [])).toEqual([]);
    expect(findDuplicates([entry('a', 'other'), entry('b', 'other')], [])).toHaveLength(1);
  });
});

describe('the words for a partner once a link has ended, and for a step-parent', () => {
  const role = async (c: Client, id: string, other: string) => (await profile(c, id)).connections.find((x: { key: string }) => x.key === `connection:partner:${other}`)?.role;
  const label = async (c: Client, a: string, b: string) => (await c.get(`/api/relationship?a=${a}&b=${b}`)).body.label;

  it('former after a divorce, separation, annulment or other end; unchanged while it has not ended', async () => {
    const { admin } = await world();
    expect([await role(admin, 'lee', 'uma'), await label(admin, 'uma', 'lee')]).toEqual(['wife', 'wife']);
    let was: Record<string, unknown> = {};
    for (const reason of ['divorce', 'separation', 'annulment', 'other']) {
      ok(await change(admin, 'lee', edit('uma', { end: { reason } }, was)));
      was = { end: { reason } };
      expect([await role(admin, 'lee', 'uma'), await role(admin, 'uma', 'lee'), await label(admin, 'uma', 'lee'), await label(admin, 'lee', 'uma')], reason).toEqual(['former wife', 'former husband', 'former wife', 'former husband']);
    }
    const added = ok(await change(admin, 'lee', add('partner', who('val'), { kind: 'partnership', end: { d: '1999', reason: 'separation' } })));
    expect(added.body.change.summary).toBe('Add a partner: Val Alder (former partner)');
    expect(await label(admin, 'val', 'lee')).toBe('former partner');
  });

  it('late for the one who died, never for the one who survived', async () => {
    const { admin, join } = await world();
    const fay = await join('fay');
    // ray has died; fay is living
    expect([await role(admin, 'fay', 'ray'), await label(admin, 'ray', 'fay')]).toEqual(['late husband', 'late husband']);
    expect([await role(admin, 'ray', 'fay'), await label(admin, 'fay', 'ray')]).toEqual(['wife', 'wife']);
    // both have died
    expect([await role(admin, 'gus', 'ivy'), await role(admin, 'ivy', 'gus')]).toEqual(['late wife', 'late husband']);
    const r = ok(await change(fay, 'fay', add('partner', who('nil'))), 202);
    expect(r.body.change.summary).toBe('Add a partner: Nil Stone (late husband)');
  });

  it('a step-parent with no marriage to a parent on record is one by the link', async () => {
    const { admin } = await world();
    ok(await change(admin, 'bea', add('parent', who('val'), { kind: 'step' })));
    expect((await person(admin, 'bea')).steps).toEqual([{ id: 'val', kind: 'step' }]);
    expect((await profile(admin, 'bea')).connections.find((x: { key: string }) => x.key === 'connection:parent:val').role).toBe('stepmother');
    expect([await label(admin, 'val', 'bea'), await label(admin, 'bea', 'val')]).toEqual(['stepmother', 'stepdaughter']);
    ok(await change(admin, 'bea', add('parent', someone('Sol Reed'), { kind: 'step' })));
    const sol = (await person(admin, 'bea')).steps.find((s: { id: string }) => s.id !== 'val').id as string;
    expect(await label(admin, sol, 'bea')).toBe('step-parent');
  });
});

describe('nothing points at the retired Suggest a change page', () => {
  it('emails about changes and additions link to the inbox and My suggestions', async () => {
    const { t, admin, join } = await world();
    const bea = await join('bea');
    await join('uma');
    const r = ok(await change(bea, 'bea', add('partner', who('uma'), { kind: 'partnership' })), 202);
    ok(await decide(admin, r.body.change.id));
    const all = t.outbox.map((m) => `${m.text}\n${m.html ?? ''}`).join('\n');
    expect(all).toMatch(/\/changes-to-my-page/);
    expect(all).toMatch(/\/my-suggestions/);
    expect(all).not.toMatch(/\/suggest(?![a-z-])|#suggest/);
  });
});
