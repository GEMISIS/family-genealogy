/**
 * Ways past an approval that a security review found, each closed: "My story" changing what the family
 * already sees, an approval publishing what was not on screen, a proposal writing over someone else's
 * record, and what a decided or a waiting change says to people it is not for.
 */
import { describe, expect, it } from 'vitest';
import type { Client } from './fixtures';
import { goodSources, inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

const self = [{ kind: 'self' }];
const doc = [{ kind: 'link', url: 'https://example.org/register-7', title: 'A register' }];
const change = (c: Client, person: string, op: Record<string, unknown>, extra: Record<string, unknown> = {}) => c.post(`/api/people/${person}/profile/changes`, { op, ...extra });
const fields = (f: Record<string, unknown>, was: Record<string, unknown>) => ({ op: 'fields', fields: f, was });

async function world(o: Parameters<typeof makeApp>[0] = {}) {
  const t = makeApp({ extras: true, ...o });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, lee };
}
const decide = (admin: Client, id: string, body: Record<string, unknown> = {}) => admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve', ...body });
describe('a proposal that names a record already there', () => {
  it("does not take over someone else's record, and shows what a change of one's own would write over", async () => {
    const { t, admin, bea, lee } = await world();
    const make = async (person: string, title: string) => (await admin.post('/api/admin/facts/occupation', { fact: { person, title, note: 'In the directory.' } })).body.fact.id as string;
    const [theirs, hers] = [await make('fay', 'Judge'), await make('bea', 'Baker')];
    const send = (fact: Record<string, unknown>) => bea.post('/api/suggestions', { kind: 'fact', summary: 'My work', sources: goodSources, fact: { type: 'occupation', ...fact } });
    expect((await send({ id: theirs, person: 'bea', title: 'Baker' })).body.error).toBe('invalid_fact');
    // the person stays, and is in a branch nobody has opened
    expect((await send({ id: theirs, person: 'fay', title: 'Spy' })).body.error).toBe('branch_closed');
    expect((await send({ id: 'occ-nothing', person: 'bea', title: 'Baker' })).body.error).toBe('unknown_record');
    const own = await send({ id: hers, person: 'bea', title: 'Master baker' });
    expect(own.status).toBe(200);
    expect(own.body.suggestion.replaces).toBeUndefined();
    const { set } = (await admin.get('/api/admin/review/sets')).body.sets.map((s: any) => ({ set: s }))[0];
    const item = async () => (await admin.get(`/api/review/sets/${encodeURIComponent(set.ref)}`)).body.items[0];
    expect((await item()).before).toMatchObject({ type: 'occupation', id: hers, title: 'Baker', note: 'In the directory.' });
    expect((await admin.get('/api/admin/suggestions')).body.suggestions[0].replaces).toMatchObject({ title: 'Baker' });
    // one sent before this was checked, or whose record has moved since, does not go through either
    await t.db.execute("UPDATE fh.occupation SET person_id = 'uma' WHERE id = $1", [hers]);
    expect((await decide(admin, own.body.suggestion.id)).body.error).toBe('conflict');
    await t.db.execute("UPDATE fh.occupation SET person_id = 'bea' WHERE id = $1", [hers]);
    expect((await decide(admin, own.body.suggestion.id)).body.suggestion.proposed.replaced).toMatchObject({ title: 'Baker' });
    expect((await lee.get('/api/people/fay/life')).body.undated.map((e: any) => e.text)).toEqual([expect.stringContaining('Judge')]);
  });

  it('asks about the person of a service record before a battle is put on it', async () => {
    const { t, bea } = await world();
    await t.db.execute("INSERT INTO fh.conflict (id, name, kind, created_at, updated_at) VALUES ('hill-war', 'The Hill War', 'war', now(), now()) ON CONFLICT DO NOTHING");
    await t.db.execute("INSERT INTO fh.battle (id, conflict_id, name, kind, created_at, updated_at) VALUES ('hill-1', 'hill-war', 'First Hill', 'battle', now(), now())");
    await t.db.execute("INSERT INTO fh.service_record (id, person_id, name, conflict_id, origin, grade, position, created_at, updated_at) VALUES ('svc-fay', 'fay', 'Fay Alder', 'hill-war', 'site', 'lead', 0, now(), now())");
    const send = (service: string) => bea.post('/api/suggestions', { kind: 'fact', summary: 'A battle', sources: goodSources, fact: { type: 'service-battle', service, battle: 'hill-1' } });
    expect((await send('svc-fay')).body.error).toBe('branch_closed');
    expect((await send('svc-nothing')).body.error).toBe('unknown_record');
  });

  it('does not take over a journey of other people', async () => {
    const { admin, bea } = await world();
    const make = async (title: string, people: string[]) => (await admin.post('/api/admin/journeys', { journey: { title, kind: 'relocation', from: 'York', to: 'Harwell', people: people.map((id) => ({ id })) } })).body.journey.id as string;
    const [theirs, shared, hers] = [await make('Fay moves', ['fay']), await make('Fay and Bea move', ['fay', 'bea']), await make('Bea moves', ['bea'])];
    const send = (id: string) => bea.post('/api/suggestions', { kind: 'journey', summary: 'My journey', sources: goodSources, journey: { id, title: 'I moved', kind: 'relocation', from: 'York', to: 'Tarrow', people: [{ id: 'bea' }] } });
    expect((await send(theirs)).body.error).toBe('invalid_journey');
    expect((await send(shared)).body.error).toBe('branch_closed');
    expect((await send('no-such-journey')).body.error).toBe('unknown_record');
    expect((await send(hers)).status).toBe(200);
    expect((await admin.get('/api/admin/suggestions')).body.suggestions[0].replaces).toMatchObject({ id: hers, title: 'Bea moves', to: 'Harwell' });
  });

  it('takes no record, journey or anything else of the server\'s in `proposed`', async () => {
    const { admin, bea } = await world();
    const send = (kind: string, proposed: Record<string, unknown>) => bea.post('/api/suggestions', { kind, personId: 'bea', summary: 'My work', sources: goodSources, proposed });
    const fact = { type: 'occupation', person: 'fay', title: 'Spy' };
    const journey = { title: 'Fay flees', kind: 'relocation', from: 'York', to: 'Tarrow', people: [{ id: 'fay' }] };
    for (const [kind, proposed] of [['fact', { fact }], ['journey', { journey }], ['correction', { fact }], ['other', { tag: { op: 'remove', mediaId: 'm-gus', personId: 'gus' } }], ['addition', { change: { op: { op: 'portrait' } } }], ['correction', { name: 'Bea', applied: {} }], ['photo', { places: {} }], ['other', { outcome: {} }], ['other', { pitch: {} }]] as const) {
      const r = await send(kind, proposed);
      expect([r.status, r.body.error], JSON.stringify(proposed)).toEqual([400, 'invalid_suggestion']);
    }
    // a story's come back with it when it is sent again, and are left out
    expect((await send('story', { base: 'x', pictures: [{ id: 'm-gus' }] })).body.suggestion.proposed).toBeUndefined();
    expect((await send('correction', { 'born.d': '1976', lived: 'Leeds' })).body.suggestion.proposed).toEqual({ 'born.d': '1976', lived: 'Leeds' });
    expect(JSON.stringify((await admin.get('/api/admin/suggestions')).body)).not.toContain('Spy');
  });
});

describe('answering a change of one\'s own page', () => {
  it('leaves to an administrator what has come to change something they recorded since it was sent', async () => {
    const { t, admin, bea, lee } = await world();
    await t.db.execute("UPDATE fh.person SET birth_place = NULL WHERE id = 'bea'");
    await t.db.execute('UPDATE fh.tree_version SET version = version + 1 WHERE id = 1');
    const sent = await change(lee, 'bea', fields({ born: { p: 'Tarrow' } }, { born: { p: null } }), { sources: self });
    expect(sent.body.change.needs).toBe('subject');
    expect((await change(admin, 'bea', fields({ born: { p: 'York' } }, { born: { p: null } }), { sources: doc })).status).toBe(200);
    const answer = await bea.post(`/api/me/approvals/${sent.body.change.id}`, { decision: 'approve', acceptCurrent: true });
    expect([answer.status, answer.body.change]).toEqual([200, expect.objectContaining({ state: 'waiting', needs: 'admin', critical: true, agreed: [expect.objectContaining({ role: 'subject' })] })]);
    expect((await admin.get('/api/people/bea')).body.person.born.p).toBe('York');
    // the administrator looks at it as it is now, and may keep it
    expect((await decide(admin, sent.body.change.id)).body.error).toBe('changed_since');
    expect((await decide(admin, sent.body.change.id, { acceptCurrent: true })).status).toBe(200);
    expect((await admin.get('/api/people/bea')).body.person.born.p).toBe('Tarrow');
  });
});

describe('who hears what', () => {
  it("keeps an administrator's note to the sender and the administrators", async () => {
    const { t, admin, bea, lee } = await world();
    const note = 'Between us: ask her brother.';
    const report = (await bea.post('/api/actions/act-order-cert/report', { answers: ['x'], sources: goodSources })).body.suggestion.id;
    await decide(admin, report, { note });
    const wall = (await t.app.deps.tree.get()).wallById.keys().next().value as string;
    const recheck = (await bea.post(`/api/walls/${wall}/recheck`, { outcome: 'nothing', result: 'Still nothing.', sources: goodSources })).body.suggestion.id;
    await decide(admin, recheck, { note });
    // a change to lee's page, sent by bea
    const home = (await change(bea, 'lee', { op: 'life-add', item: { type: 'home', place: 'Harwell' } }, { sources: self })).body.change.id;
    await decide(admin, home, { decision: 'reject', note });
    for (const path of ['/api/actions/act-order-cert', `/api/walls/${wall}`]) {
      const read = async (c: Client) => (await c.get(path)).body.reports as { note?: string }[];
      expect((await read(lee)).map((r) => r.note), path).toEqual([undefined]);
      for (const c of [bea, admin]) expect((await read(c)).map((r) => r.note), path).toEqual([note]);
    }
    const history = async (c: Client) => JSON.stringify((await c.get('/api/people/lee/profile/history')).body);
    expect(await history(lee)).toContain('Not kept by an administrator');
    expect(await history(lee)).not.toContain('Between us');
    expect(await history(admin)).toContain('Between us');
  });

  it("names the sender by the record, not by what they call their account", async () => {
    const { t, bea, lee } = await world();
    expect((await lee.patch('/api/me', { givenName: 'Mia', familyName: 'Voss' })).status).toBe(200);
    const sent = await change(lee, 'bea', { op: 'life-add', item: { type: 'home', place: 'Harwell' } }, { sources: self });
    const mail = t.outbox.find((m) => /suggested a change/.test(m.subject))!;
    expect(`${mail.subject}\n${mail.text}`).toContain('Lee Alder');
    expect((await bea.post(`/api/me/approvals/${sent.body.change.id}`, { decision: 'approve' })).status).toBe(200);
    await change(lee, 'lee', { op: 'life-add', item: { type: 'home', place: 'Harwell' } }, { sources: self });
    await lee.post('/api/me/story/events', { kind: 'other', text: 'Took up rowing' });
    await lee.post('/api/actions/act-order-cert/take');
    const titles = (await bea.get('/api/sources?q=statement')).body.sources.map((s: any) => s.title);
    expect(titles).toEqual([expect.stringMatching(/^Family statement by Lee Alder, /)]);
    const kept = JSON.stringify([mail, (await t.db.query('SELECT author_name FROM fh.suggestion')), (await t.db.query('SELECT reason, after FROM fh.change_log')), (await bea.get('/api/actions')).body]);
    expect(kept).not.toContain('Voss');
  });

  it('never hints to someone that they are said to have died: nothing sent with the report reaches them', async () => {
    const { admin, bea, lee } = await world();
    const obituary = [{ kind: 'link', url: 'https://example.org/obituary', title: 'Obituary' }];
    const r = await change(lee, 'bea', fields({ born: { d: '13 Mar 1975' }, buried: { p: 'Hill Cemetery' }, died: { d: '2026' }, living: false }, { born: { d: '12 Mar 1975', p: 'Leeds, England' }, buried: { p: null }, died: { d: null, p: null }, living: true }), { sources: obituary, note: 'She has died' });
    expect(r.status).toBe(202);
    const all = [r.body.change, ...r.body.waiting];
    expect(all.map((c: any) => c.needs)).toEqual(all.map(() => 'admin'));
    // each part says only what the page showed of its own
    for (const c of all) expect(Object.keys(c.op.was).sort()).toEqual(Object.keys(c.op.fields).sort());
    expect(all.find((c: any) => c.op.fields.born).op.was).toEqual({ born: { d: '12 Mar 1975' } });
    // a burial alone says it too
    expect((await change(lee, 'tom', fields({ buried: { p: 'Hill Cemetery' } }, { buried: { p: null } }), { sources: obituary })).body.change?.needs).toBe('admin');
    expect((await bea.get('/api/me/approvals')).body).toMatchObject({ waiting: [], count: 0 });
    const page = (await bea.get('/api/people/bea/profile')).body;
    expect([page.pending, page.review]).toEqual([[], []]);
    expect((await admin.get('/api/people/bea/profile')).body.review.every((x: any) => x.deathReport)).toBe(true);
  });

  it('does not name someone hidden among those a change is about', async () => {
    const { admin, bea, lee } = await world();
    const id = (await admin.post('/api/admin/journeys', { journey: { title: 'Trip', kind: 'relocation', from: 'York', to: 'Harwell', people: [{ id: 'bea' }, { id: 'uma' }, { id: 'tom' }] } })).body.journey.id;
    const early = await change(lee, 'bea', { op: 'journey-remove', id, reason: 'not so' });
    expect(early.body.change.op.others.sort()).toEqual(['tom', 'uma']);
    await admin.post('/api/admin/hide', { kind: 'person', id: 'uma', reason: 'x' });
    expect(JSON.stringify((await lee.get('/api/people/bea/profile')).body.pending)).not.toContain('uma');
    expect(JSON.stringify((await lee.get('/api/suggestions')).body)).not.toContain('"uma"');
    await lee.post(`/api/suggestions/${early.body.change.id}/withdraw`);
    const late = await change(lee, 'bea', { op: 'journey-remove', id, reason: 'not so' });
    expect(late.body.change.op.others).toEqual(['tom']);
    // with only someone hidden beside her it is still not hers alone to take away
    const two = (await admin.post('/api/admin/journeys', { journey: { title: 'Short trip', kind: 'relocation', from: 'York', to: 'Tarrow', people: [{ id: 'bea' }, { id: 'tom' }] } })).body.journey.id;
    await admin.post('/api/admin/hide', { kind: 'person', id: 'tom', reason: 'x' });
    const own = await change(bea, 'bea', { op: 'journey-remove', id: two, reason: 'not so' });
    expect([own.status, own.body.change.op.others]).toEqual([202, []]);
  });
});

describe('long texts', () => {
  it('are measured before anything is looked for in them', async () => {
    const { bea } = await world();
    const quick = async (run: () => Promise<{ status: number; body: { error?: string } }>, error: string) => {
      const at = performance.now();
      const r = await run();
      expect([r.status, r.body.error]).toEqual([400, error]);
      expect(performance.now() - at).toBeLessThan(1500);
    };
    const marks = '[^'.repeat(61_000);
    await quick(() => bea.post('/api/stories', { title: 'x', summary: 'abc', sources: goodSources, markdown: marks }), 'invalid_story');
    await quick(() => change(bea, 'bea', fields({ narrative: 'Hello.' }, { narrative: marks }), { sources: doc }), 'invalid_change');
    // and what the page showed is held to a size whatever it is of
    await quick(() => change(bea, 'bea', fields({ sex: 'F' }, { sex: 'U', more: new Array(30_000).fill('abc') })), 'invalid_change');
    await quick(() => change(bea, 'bea', { op: 'paragraph-edit', index: 0, text: 'Hello.', was: marks }, { sources: doc }), 'invalid_change');
  });
});
