/**
 * A report that someone living has died is for administrators only, whatever kind of change tells it, sent alone or in
 * a set, from the site or through an assistant: nobody it is about, and nobody who answers for them, is asked, shown or
 * emailed it, nor anything sent on the same sources. The table has a row for every kind of change, typed by the
 * changes themselves. The invented test family: bea sends; lee and his wife uma have accounts, roo is a child whose
 * mother pip has one.
 */
import { describe, expect, it } from 'vitest';
import type { ProfileOp } from '../src/core/profile-changes';
import { recordSaysDied } from '../src/core/deaths';
import type { SessionUser } from '../src/core/types';
import type { TestApp } from './fixtures';
import { Client, fixtureRaw, fixtureService, inviteFor, makeApp, signInAdmin, signUpRelative, uploadFile, asAssistant } from './fixtures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const NOTICE = { kind: 'link', url: 'https://example.org/notice', title: 'Zannotice in the paper' };
const raw = () => ({
  ...fixtureRaw(),
  service: fixtureService(),
  journeys: { sources: [], journeys: [{ id: 'crossing', title: 'To York', kind: 'relocation', from: 'Leeds', to: 'York', depart: '2001', means: 'rail', grade: 'probable', people: [{ id: 'lee' }, { id: 'uma' }], src: [1] }] },
  structured: { organizations: [], associations: [], alternate_facts: [], enslaved: [], names: [], milestones: [], occupations: [], service: [{ service_id: 's9', person_id: 'lee', person_name: 'Lee Alder', conflict: 'World War II', unit: 'Co. L', rank: 'Private', from: '1999', to: '2003', grade: 'confirmed', order: 1, src: [1], battles: [{ battle: 'The Linden road', battle_name: 'The Linden road', presence: 'present', outcome: 'unharmed', grade: 'probable' }] }] },
}) as any;

interface World {
  t: TestApp;
  admin: Client;
  bea: Client;
  asked: Record<string, Client>;
  battleId: string;
}
async function world(): Promise<World> {
  const t = makeApp({ raw: raw(), extras: true, memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const join = async (id: string) => signUpRelative(t, await inviteFor(t, id), `${id}@family.test`, id[0]!.toUpperCase() + id.slice(1), 'Alder');
  const bea = await join('bea');
  const asked = { lee: await join('lee'), uma: await join('uma'), pip: await join('pip') };
  await t.db.execute("INSERT INTO fh.person_name (id, person_id, kind, full_text, position, origin, created_at, updated_at) VALUES ('nm', 'lee', 'alias', 'Leo', 0, 'site', now(), now())");
  await t.db.execute("INSERT INTO fh.event (id, person_id, kind, date_text, year, text, origin, position, review, created_at, updated_at) VALUES ('site-ev', 'lee', 'other', '1999', 1999, 'Won the race', 'site', 9000, 'approved', now(), now())");
  await t.db.execute("UPDATE fh.media_person SET person_id = 'lee' WHERE media_id = 'm-gus'");
  await t.db.execute("UPDATE fh.person SET biography = '[\"Lee keeps goats.\"]' WHERE id = 'lee'");
  t.app.deps.tree.invalidate();
  t.outbox.length = 0;
  return { t, admin, bea, asked, battleId: String((await t.db.query<any>('SELECT id FROM fh.battle LIMIT 1'))[0].id) };
}
const partner = (end: object, was: object = {}) => ({ op: 'connection-edit', relation: 'partner', otherId: 'uma', end, was });
const event = (item: object) => ({ op: 'life-add', item: { type: 'event', ...item } });

/** Whom it is about (lee, unless said), by every kind of change: those that tell of a death, and one like it that does not. Null: that kind tells of none. */
const SAYS: Record<ProfileOp['op'], { reports: Record<string, { person?: string; op: (w: World) => object }>; not?: (w: World) => object } | null> = {
  fields: {
    reports: {
      'the date of death': { op: () => ({ op: 'fields', fields: { died: { d: '3 May 2026' } }, was: { died: {} } }) },
      'a date of death that is not known': { op: () => ({ op: 'fields', fields: { died: { d: 'unknown' } }, was: { died: {} } }) },
      'the place of death': { op: () => ({ op: 'fields', fields: { died: { p: 'York' } }, was: { died: {} } }) },
      'the burial': { op: () => ({ op: 'fields', fields: { buried: { p: 'York' } }, was: { buried: {} } }) },
      'the page of the grave': { op: () => ({ op: 'fields', fields: { buried: { u: 'https://example.org/grave' } }, was: { buried: {} } }) },
      'no longer living': { op: () => ({ op: 'fields', fields: { living: false }, was: { living: true } }) },
      'a child, whose mother answers': { person: 'roo', op: () => ({ op: 'fields', fields: { died: { d: '3 May 2026' }, nickname: 'Zanroo' }, was: { died: {}, nickname: null } }) },
    },
    not: () => ({ op: 'fields', fields: { nickname: 'Lefty' }, was: { nickname: null } }),
  },
  'connection-edit': {
    reports: {
      'a marriage ended by a death': { op: () => partner({ d: '3 May 2026', reason: 'death' }) },
      'the reason alone': { op: () => partner({ reason: 'death' }) },
      'from the other page': { person: 'uma', op: () => ({ ...partner({ reason: 'death' }), otherId: 'lee' }) },
    },
    not: () => partner({ d: '2020', reason: 'divorce' }),
  },
  'connection-add': {
    reports: { 'a new partner, and a marriage ended by a death': { op: () => ({ op: 'connection-add', relation: 'partner', other: { newPerson: { name: 'Quin Rowan', sex: 'F', living: true } }, end: { d: '2 May 2026', reason: 'death' } }) }, 'someone in the tree': { op: () => ({ op: 'connection-add', relation: 'partner', other: { personId: 'mia' }, end: { reason: 'death' } }) } },
    not: () => ({ op: 'connection-add', relation: 'partner', other: { newPerson: { name: 'Quin Rowan', sex: 'F', died: '1999' } }, end: { reason: 'death' } }),
  },
  'life-add': {
    reports: { 'a funeral': { op: () => event({ kind: 'religious', title: 'Funeral at St Mary\'s', date: '5 May 2026' }) }, 'an obituary': { op: () => event({ title: 'Obituary in the paper' }) }, 'in its text': { op: () => event({ title: 'His last day', text: 'At home with Uma. He died in the evening.' }) }, 'an office he died in': { op: () => event({ kind: 'office', title: 'Clerk', outcome: 'Died in office' }) } },
    not: () => event({ title: 'Won another race' }),
  },
  'life-edit': { reports: { 'a line rewritten': { op: () => ({ op: 'life-edit', id: 'site-ev', item: { type: 'event', title: 'Died at York', date: '2026' } }) } }, not: () => ({ op: 'life-edit', id: 'site-ev', item: { type: 'event', title: 'Won the long race', date: '1999' } }) },
  'service-edit': { reports: { 'how it ended': { op: () => ({ op: 'service-edit', id: 's9', service: { endedAs: 'died' }, was: {} }) }, 'his fate': { op: () => ({ op: 'service-edit', id: 's9', service: { fate: 'Killed on the road' }, was: {} }) }, 'the end in words': { op: () => ({ op: 'service-edit', id: 's9', service: { ended: 'Died of fever' }, was: {} }) } }, not: () => ({ op: 'service-edit', id: 's9', service: { rank: 'Corporal' }, was: {} }) },
  'battle-edit': { reports: { killed: { op: (w) => ({ op: 'battle-edit', id: 's9', battleId: w.battleId, battle: { outcome: 'killed' }, was: {} }) }, 'of disease': { op: (w) => ({ op: 'battle-edit', id: 's9', battleId: w.battleId, battle: { outcome: 'died-of-disease' }, was: {} }) } }, not: (w) => ({ op: 'battle-edit', id: 's9', battleId: w.battleId, battle: { outcome: 'wounded' }, was: {} }) },
  'person-add': null, 'name-add': null, 'name-remove': null, 'life-remove': null, 'connection-remove': null, portrait: null, 'paragraph-add': null, 'paragraph-edit': null, 'paragraph-remove': null,
  'journey-edit': null, 'journey-leave': null, 'journey-remove': null, 'picture-add': null, 'picture-edit': null, 'picture-untag': null, 'picture-remove': null, 'service-remove': null, 'battle-remove': null,
};
/** A change of each kind that tells of nobody's death, for the last part of the table. */
const QUIET = {
  'name-add': () => ({ op: 'name-add', name: { kind: 'nickname', full: 'Lefty' } }), 'name-remove': () => ({ op: 'name-remove', id: 'nm', reason: 'Not his.' }), 'life-remove': () => ({ op: 'life-remove', id: 'site-ev', reason: 'Not his.' }),
  'connection-remove': () => ({ op: 'connection-remove', relation: 'partner', otherId: 'uma', reason: 'Another couple.' }), 'paragraph-add': () => ({ op: 'paragraph-add', text: 'He sings.' }),
  'journey-edit': () => ({ op: 'journey-edit', id: 'crossing', journey: { depart: '2002' }, was: {} }), 'journey-leave': () => ({ op: 'journey-leave', id: 'crossing', reason: 'Not him.' }), 'journey-remove': () => ({ op: 'journey-remove', id: 'crossing', reason: 'Not theirs.' }),
  'picture-edit': () => ({ op: 'picture-edit', mediaId: 'm-gus', picture: { date: '1990' }, was: {} }), 'picture-untag': () => ({ op: 'picture-untag', mediaId: 'm-gus', reason: 'Not him.' }),
  'service-remove': () => ({ op: 'service-remove', id: 's9', reason: 'Not his.' }), 'battle-remove': (w: World) => ({ op: 'battle-remove', id: 's9', battleId: w.battleId, reason: 'Not there.' }),
} satisfies Partial<Record<ProfileOp['op'], (w: World) => object>>;

/** A set sent by bea on the site. */
async function sendSet(w: World, person: string, changes: { op: object }[]) {
  const { deps } = w.t.app;
  const token = (await w.bea.post('/api/me/tokens', { label: 'Set' })).body.token as string;
  const user = (await deps.bearerUser({ method: 'POST', path: '/mcp', query: {}, headers: { authorization: `Bearer ${token}` }, cookies: {}, body: null })) as SessionUser;
  return deps.profileEdits.submitSet(user, person, { summary: 'What the Zanpaper says', sources: [NOTICE], changes }, { via: 'web' });
}

/** What each of those who could be asked can see of it, anywhere: their inbox, the page, its history, the set, their email. */
async function told(w: World, person: string, set?: string): Promise<string> {
  const seen: unknown[] = [w.t.outbox.filter((m) => m.to !== 'bea@family.test')];
  for (const c of Object.values(w.asked)) {
    seen.push((await c.get('/api/me/approvals')).body);
    for (const id of new Set([person, 'lee', 'uma'])) {
      const { pending, review } = (await c.get(`/api/people/${id}/profile`)).body.profile ?? (await c.get(`/api/people/${id}/profile`)).body;
      seen.push([pending, review], (await c.get(`/api/people/${id}/profile/history`)).body.changes);
    }
    if (set) seen.push((await c.get(`/api/review/sets/${set}`)).body);
  }
  return JSON.stringify(seen);
}
const nothing = async (w: World, person: string, set?: string) => {
  const seen = await told(w, person, set);
  expect(seen).not.toMatch(/Zan|notice|3 May 2026|2 May 2026|suggested a change/i);
  expect((await w.t.db.query<any>("SELECT approvals FROM fh.suggestion WHERE status = 'pending'")).map((r) => r.approvals ?? [])).toEqual((await w.t.db.query<any>("SELECT 1 FROM fh.suggestion WHERE status = 'pending'")).map(() => []));
};

const REPORTS = Object.entries(SAYS).flatMap(([op, s]) => Object.entries(s?.reports ?? {}).map(([name, r]) => [`${op}: ${name}`, r] as const));
describe('a death, told by any kind of change', () => {
  it.each(REPORTS)('%s, sent alone', async (_name, r) => {
    const w = await world();
    const person = r.person ?? 'lee';
    const sent = await w.bea.post(`/api/people/${person}/profile/changes`, { op: r.op(w), sources: [NOTICE] });
    expect(sent.status, JSON.stringify(sent.body).slice(0, 300)).toBe(202);
    expect(sent.body.change).toMatchObject({ needs: 'admin', waitingOn: [] });
    await nothing(w, person);
    expect((await w.admin.get(`/api/people/${person}/profile`)).body.review.map((x: any) => x.deathReport)).not.toContain(false);
    // nor can they answer it by its id
    for (const c of Object.values(w.asked)) expect((await c.post(`/api/me/approvals/${sent.body.change.id}`, { decision: 'approve' })).status).toBe(404);
  });

  it.each(REPORTS)('%s, in a set with something else on the same sources', async (_name, r) => {
    const w = await world();
    const person = r.person ?? 'lee';
    const sent = await sendSet(w, person, [{ op: { op: 'life-add', item: { type: 'home', place: 'Zantown' } } }, { op: r.op(w) }]);
    expect(sent.results.map((x) => [x.outcome, x.needs])).toEqual(sent.results.map(() => ['waiting', 'admin']));
    await nothing(w, person, sent.set.id);
  });

  it.each(Object.entries(SAYS).flatMap(([op, s]) => (s?.not ? [[op, s.not] as const] : [])).concat(Object.entries(QUIET)))('%s that tells of none is asked of them as ever', async (_op, op) => {
    const w = await world();
    const sent = await w.bea.post('/api/people/lee/profile/changes', { op: op(w), sources: [NOTICE] });
    expect(sent.status, JSON.stringify(sent.body).slice(0, 300)).toBe(202);
    expect(sent.body.change.needs).toBe('subject');
    expect((await w.asked.lee!.get('/api/me/approvals')).body.count).toBe(1);
  });

  it('someone the record has as dead is no news, nor is the marriage their death ended', async () => {
    const w = await world();
    await w.t.db.execute("UPDATE fh.person SET is_living = false, death_date = '2001', death_year = 2001 WHERE id = 'uma'");
    w.t.app.deps.tree.invalidate();
    const sent = await w.bea.post('/api/people/lee/profile/changes', { op: partner({ d: '2001', reason: 'death' }), sources: [NOTICE] });
    expect(sent.body.change.needs).toBe('subject');
    expect((await w.asked.lee!.get('/api/me/approvals')).body.waiting).toMatchObject([{ deathReport: false }]);
  });

  it('someone with an account whom the record does not say to be living is one all the same; and a date put to such an end', async () => {
    const w = await world();
    await w.t.db.execute("UPDATE fh.person SET is_living = false WHERE id IN ('lee', 'uma')");
    await w.t.db.execute("UPDATE fh.partnership SET end_reason = 'death' WHERE id = 'lee~uma'");
    w.t.app.deps.tree.invalidate();
    for (const op of [{ op: 'fields', fields: { died: { d: '3 May 2026' } }, was: { died: {} } }, partner({ d: '3 May 2026' })]) {
      const sent = await w.bea.post('/api/people/lee/profile/changes', { op, sources: [NOTICE] });
      expect(sent.body.change, JSON.stringify(sent.body).slice(0, 200)).toMatchObject({ needs: 'admin' });
    }
    await nothing(w, 'lee');
  });

  it('one\'s own husband, reported on one\'s own page, is not asked whether he has died', async () => {
    const w = await world();
    const sent = await w.asked.uma!.post('/api/people/uma/profile/changes', { op: { ...partner({ d: '3 May 2026', reason: 'death' }), otherId: 'lee' }, sources: [NOTICE] });
    expect(sent.body.change).toMatchObject({ needs: 'admin' });
    expect((await w.asked.lee!.get('/api/me/approvals')).body.count).toBe(0);
    expect(w.t.outbox.filter((m) => m.to === 'lee@family.test')).toEqual([]);
  });

  it('one that was waiting for them from before this was known is not theirs to see or answer', async () => {
    const w = await world();
    const sent = await w.bea.post('/api/people/lee/profile/changes', { op: partner({ d: '2020', reason: 'divorce' }), sources: [NOTICE] });
    const { id } = sent.body.change;
    const row = (await w.t.db.query<any>('SELECT proposed FROM fh.suggestion WHERE id = $1', [id]))[0];
    row.proposed.change.op.end = { d: '3 May 2026', reason: 'death' };
    await w.t.db.execute('UPDATE fh.suggestion SET proposed = $2, summary = $3 WHERE id = $1', [id, row.proposed, 'to 3 May 2026']);
    w.t.outbox.length = 0;
    expect(await told(w, 'lee')).not.toMatch(/3 May 2026/);
    expect((await w.asked.uma!.post(`/api/me/approvals/${id}`, { decision: 'approve' })).status).toBe(404);
  });

  it('a picture sent with a report, and a record that is the report, through an assistant', async () => {
    const w = await world();
    const token = (await w.bea.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
    const call = async (args: Record<string, unknown>) => (await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_person', arguments: asAssistant('update_person', args) } }, { csrf: false, origin: null, cookies: false, headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' } })).body.result;
    expect((await w.asked.lee!.patch('/api/me', { researchConsent: true })).status).toBe(200);
    const sources = [{ title: NOTICE.title, url: NOTICE.url }];
    const out = await call({ personId: 'lee', summary: 'What the Zanpaper says', sources, changes: [{ op: 'life-add', item: { type: 'home', place: 'Zantown' } }], records: [{ type: 'alternate', field: 'death_date', value: '3 May 2026' }] });
    expect(out.isError, out.content[0].text).toBe(false);
    expect(out.structuredContent.changes[0].outcome).toBe('waits for an administrator');
    await nothing(w, 'lee', out.structuredContent.set);
    const uploadId = await uploadFile(w.t, w.bea);
    const { set } = await sendSet(w, 'lee', [{ op: { op: 'picture-add', uploadId, caption: 'Zanpicture' } }, { op: partner({ reason: 'death' }) }]);
    await nothing(w, 'lee', set.id);
    // beside something with a source of its own, which they are asked about, the words of the set are not theirs to read either
    const both = await call({ personId: 'lee', summary: 'What the Zanpaper says', sources, changes: [{ op: 'life-add', item: { type: 'home', place: 'Harwell' }, sources: [{ title: 'A letter', url: 'https://example.org/letter' }] }], records: [{ type: 'alternate', field: 'death_date', value: '4 May 2026' }] });
    expect(both.structuredContent.changes[0].outcome).toBe('waits for the person it is about');
    const seen = await told(w, 'lee', both.structuredContent.set);
    expect(seen).toContain('Harwell');
    expect(seen).not.toContain('Zan');
  });

  it('knows a record that says so', () => {
    for (const f of [{ type: 'service', ended_as: 'died' }, { type: 'service', fate: 'Killed in action' }, { type: 'service-battle', outcome: 'killed' }, { type: 'alternate', field: 'death_place' }, { type: 'alternate', field: 'burial_place' }, { type: 'milestone', title: 'Buried at York' }, { type: 'milestone', kind: 'office', title: 'Clerk', outcome: 'died in office' }, { type: 'occupation', title: 'Clerk', note: 'He died at his desk.' }]) expect(recordSaysDied(f), JSON.stringify(f)).toBe(true);
    for (const f of [null, {}, { type: 'service', ended_as: 'discharged' }, { type: 'service-battle', outcome: 'wounded' }, { type: 'alternate', field: 'birth_date' }, { type: 'occupation', title: 'Funeral director' }, { type: 'name', full: 'Leo' }]) expect(recordSaysDied(f), JSON.stringify(f)).toBe(false);
  });
});
