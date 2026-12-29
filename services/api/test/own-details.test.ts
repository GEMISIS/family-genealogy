/**
 * What somebody says about themselves when they sign up reaches their page in the tree: the surname they go by now, how
 * their name is spelled, their date of birth, at once and as their own change; it goes again when an administrator says that
 * they are not that person. The last test walks a whole sign-up and says where each thing is, and who sees it.
 */
import { describe, expect, it } from 'vitest';
import { createGroupInvite } from '../src/core/invites';
import { SIGN_UP, detailsFor } from '../src/core/own-details';
import type { CurrentFields } from '../src/core/profile-changes';
import type { Person } from '../src/core/types';
import { holdPlace, requestId } from '../src/core/waiting';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, fixtureRaw, inviteFor, makeApp, reimport, signIn, signInAdmin, signUpRelative, uploadFile } from './fixtures';

const ok = <T extends { status: number; body: unknown }>(r: T): T => {
  expect(r.status, JSON.stringify(r.body).slice(0, 400)).toBeLessThan(300);
  return r;
};
async function world(names: { given?: string; family?: string; birth?: string } = {}, bea: Partial<Person> = {}) {
  const raw = fixtureRaw();
  raw.people = raw.people.map((p) => (p.id === 'bea' ? { ...p, ...bea } : p));
  const t = makeApp({ raw });
  const admin = await signInAdmin(t);
  const { code } = await createGroupInvite(t.db, { label: 'Alder cousins', expiresDays: 7, maxUses: 5 }, 'fixture-admin', t.now());
  const c = new Client(t.app), email = 'bea@family.test';
  ok(await c.post('/api/auth/register', { email, password: PASSWORD, givenName: names.given ?? 'Bea', familyName: names.family ?? 'Linden', ...(names.birth ? { birthSurname: names.birth } : {}), inviteCode: code }));
  ok(await c.post('/api/auth/confirm', { email, code: t.auth.lastCode(email), password: PASSWORD }));
  ok(await signIn(t, c, email));
  return { t, admin, c, raw, sub: (await c.get('/api/me')).body.user.sub as string };
}
type World = Awaited<ReturnType<typeof world>>;
async function claim(c: Client, typed: Record<string, string> = {}) {
  const found = ok(await c.post('/api/setup/identity/search', { name: 'Bea Alder', born: '1975', ...typed })).body.candidates;
  return ok(await c.post('/api/setup/identity/claim', { ref: found[0].ref }));
}
const page = async (c: Client, id = 'bea') => (await c.get(`/api/people/${id}`)).body.person as Person;
const names = (p: Person) => ({ name: p.name, given: p.given, surname: p.surname, birthSurname: p.birthSurname, nameAtBirth: p.nameAtBirth });
const rows = (t: TestApp, sql: string, params: unknown[] = []) => t.db.query<Record<string, unknown>>(sql, params);
const rivals = async (t: TestApp) => (await rows(t, "SELECT field, value_text FROM fh.alternate_fact WHERE subject_id = 'bea' ORDER BY field")).map((r) => [r.field, r.value_text]);
const also = async (t: TestApp) => (await rows(t, "SELECT full_text FROM fh.person_name WHERE person_id = 'bea' ORDER BY full_text")).map((r) => r.full_text);
const link = (admin: Client, sub: string, body: unknown) => admin.post(`/api/admin/users/${sub}/link`, body);
/** All that is stored of Bea and of what rests on her page. */
const stored = async (t: TestApp) => {
  const all: Record<string, unknown> = {};
  for (const [k, sql] of Object.entries({
    person: "SELECT * FROM fh.person WHERE id = 'bea'", names: "SELECT * FROM fh.person_name WHERE person_id = 'bea' ORDER BY id", rivals: "SELECT * FROM fh.alternate_fact WHERE subject_id = 'bea'",
    cites: "SELECT id, source_id, field, note, position FROM fh.citation WHERE person_id = 'bea' ORDER BY id", sources: 'SELECT id, title FROM fh.source ORDER BY id',
  })) all[k] = (await rows(t, sql)).map(({ updated_at: _at, updated_by: _by, created_at: _made, ...r }) => r);
  return all;
};

describe('on saying "this is me"', () => {
  it('a surname that has changed: theirs now, the page’s as the surname at birth; shown to everybody at once', async () => {
    const { t, c } = await world();
    const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
    await claim(c, { name: 'Bea Linden', birthSurname: 'Alder' });
    for (const who of [c, lee]) expect(names(await page(who))).toEqual({ name: 'Bea Linden', given: 'Bea', surname: 'Linden', birthSurname: 'Alder', nameAtBirth: 'Bea Alder' });
    expect((await lee.get('/api/search?q=bea%20linden')).body.people[0].id).toBe('bea');
    expect((await lee.get('/api/search?q=bea%20alder')).body.people.map((p: { id: string }) => p.id)).toContain('bea');
  });

  it('looked for under the old name: the surname on the account is the one they go by', async () => {
    const { c } = await world();
    await claim(c);
    expect(names(await page(c))).toMatchObject({ name: 'Bea Linden', birthSurname: 'Alder' });
    // … but an account in quite another name says nothing about this person
    const other = await world({ given: 'Rowan' });
    await claim(other.c);
    expect(names(await page(other.c))).toMatchObject({ name: 'Bea Alder', birthSurname: undefined });
  });

  it('the surname at birth: the one they typed, else the page’s own, else the surname that gave way', async () => {
    const typed = await world({}, {});
    await claim(typed.c, { birthSurname: 'Voss' });
    expect(names(await page(typed.c))).toMatchObject({ surname: 'Linden', birthSurname: 'Voss' });
    const had = await world();
    ok(await had.admin.patch('/api/admin/people/bea', { names: { birthSurname: 'Sedge' } }));
    await claim(had.c);
    expect(names(await page(had.c))).toMatchObject({ surname: 'Linden', birthSurname: 'Sedge' });
    // the same surname, and the one at birth is news
    const same = await world({ family: 'Alder' });
    await claim(same.c, { birthSurname: 'Thorne' });
    expect(names(await page(same.c))).toMatchObject({ name: 'Bea Alder', birthSurname: 'Thorne' });
  });

  it('middle names stay, and are read as hers at birth too', async () => {
    const { c } = await world({}, { name: 'Bea Ivy Alder' });
    await claim(c);
    expect(names(await page(c))).toEqual({ name: 'Bea Ivy Linden', given: 'Bea', surname: 'Linden', birthSurname: 'Alder', nameAtBirth: 'Bea Ivy Alder' });
  });

  it('the date of birth: an empty one is filled, a year completed, another one replaced and kept beside it', async () => {
    const empty = await world({ family: 'Alder' }, { born: undefined, years: '' });
    await claim(empty.c, { born: '3 May 1976' });
    expect((await page(empty.c)).born).toMatchObject({ d: '3 May 1976' });
    const year = await world({ family: 'Alder' }, { born: { d: '1975', p: 'Leeds, England' } });
    await claim(year.c, { born: '12 March 1975' });
    expect((await page(year.c)).born).toMatchObject({ d: '12 March 1975', p: 'Leeds, England' });
    const other = await world({ family: 'Alder' });
    await claim(other.c, { born: '3 May 1975' });
    expect((await page(other.c)).born).toMatchObject({ d: '3 May 1975', p: 'Leeds, England' });
    expect(await rivals(other.t)).toEqual([['birth_date', '12 Mar 1975']]);
    // a bare year beside the full date it agrees with changes nothing
    const bare = await world({ family: 'Alder' });
    const before = await stored(bare.t);
    await claim(bare.c);
    expect(await stored(bare.t)).toEqual(before);
  });

  it('is in the change log under their account, and an administrator can undo it there; a new import leaves it', async () => {
    const { t, admin, c, sub, raw } = await world();
    await claim(c, { born: '3 May 1975', parentName: 'Hal Thorne' });
    const log = (await admin.get('/api/admin/changes?limit=100')).body.changes.filter((x: { reason: string | null }) => x.reason === SIGN_UP);
    expect(new Set(log.map((x: { by: string }) => x.by))).toEqual(new Set([sub]));
    const person = log.find((x: { table: string }) => x.table === 'person');
    expect(person).toMatchObject({ rowId: 'bea', canUndo: true });
    // the parent's name was a help for the search, and is written nowhere
    expect(JSON.stringify([await stored(t), log])).not.toContain('Thorne');
    raw.people = raw.people.map((p) => (p.id === 'bea' ? { ...p, summary: 'Keeps the papers, still.' } : p));
    await reimport(t, raw);
    expect(await page(c)).toMatchObject({ name: 'Bea Linden', born: { d: '3 May 1975' } });
    ok(await admin.post(`/api/admin/changes/${person.id}/undo`, { force: true }));
    expect(await page(c)).toMatchObject({ name: 'Bea Alder', born: { d: '12 Mar 1975' } });
  });

  it('a claim made earlier, when it opens by itself, does the same', async () => {
    const { t, c, sub } = await world();
    const at = new Date(t.now()).toISOString();
    await t.db.tx(async (q) => {
      await q.execute("INSERT INTO fh.identity_request (id, account_id, status, details, person_id, created_at, updated_at) VALUES ($1, $2, 'pending', $3, 'bea', $4, $4)", [requestId(t.now()), sub, { claim: true, name: 'Bea Alder', born: '1975', typed: { name: 'Bea Linden', birthSurname: 'Alder', born: '3 May 1975', parents: '' } }, at]);
      await holdPlace(q, sub, at);
    });
    ok(await c.get('/api/setup'));
    expect(await page(c)).toMatchObject({ name: 'Bea Linden', birthSurname: 'Alder', born: { d: '3 May 1975' } });
  });

  it('what is hidden on the page, or what the editor refuses, does not stand in the way', async () => {
    const { t, admin, c, sub } = await world();
    ok(await admin.post('/api/admin/hide', { kind: 'field', id: 'bea', field: 'born', reason: 'Asked for it' }));
    ok(await claimAnyway(c));
    expect(await page(c)).toMatchObject({ name: 'Bea Linden' });
    expect((await rows(t, "SELECT birth_date FROM fh.person WHERE id = 'bea'"))[0].birth_date).toBe('12 Mar 1975');
    expect((await rows(t, 'SELECT person_id FROM fh.account WHERE id = $1', [sub]))[0].person_id).toBe('bea');
  });
  async function claimAnyway(c: Client) {
    // (a hidden year is no year on record: she is found by the name)
    const [first] = ok(await c.post('/api/setup/identity/search', { name: 'Bea Alder', born: '3 May 1975' })).body.candidates;
    return c.post('/api/setup/identity/claim', { ref: first.ref });
  }
});

describe('first names', () => {
  const at = (given: string | null, more: Partial<CurrentFields> = {}): CurrentFields => ({ name: `${given ?? ''} Alder`.trim(), birthSurname: null, derivedBirth: null, parts: { given, middle: null, surname: 'Alder', suffix: null, nickname: null, birthMiddle: null }, born: {}, ...more }) as CurrentFields;
  it('fill a gap or an initial, correct a spelling, and never write over another name', () => {
    for (const [there, theirs, fields, also] of [
      [null, 'Bea', { given: 'Bea' }, null], ['B.', 'Bea', { given: 'Bea' }, null], ['bea', 'Bea', {}, null],
      ['Rowann', 'Rowan', { given: 'Rowan' }, 'Rowann Alder'], ['Zoe', 'Zoë', { given: 'Zoë' }, 'Zoe Alder'],
      ['Christopher', 'Kit', {}, 'Kit Alder'], ['Mia', 'Ivy', {}, 'Ivy Alder'],
    ] as const) expect(detailsFor(at(there), { given: theirs, surname: 'Alder' }), `${there} ${theirs}`).toEqual({ fields, also });
    // a name that is there already is not added again
    expect(detailsFor(at('Mia'), { given: 'Ivy', surname: 'Alder' }, ['Ivy Alder']).also).toBeNull();
    // middle names are added where there are none, and never taken out
    expect(detailsFor(at('Mia'), { given: 'Mia', middle: 'Ivy', surname: 'Alder' }).fields).toEqual({ middle: 'Ivy' });
  });
});

describe('"Your details"', () => {
  it('saves to the page as to the account, by the same rules, before and after an administrator has confirmed them', async () => {
    const { t, admin, c, sub } = await world({ family: 'Alder' });
    await claim(c);
    expect(names(await page(c))).toMatchObject({ name: 'Bea Alder', birthSurname: undefined });
    ok(await c.patch('/api/me', { givenName: 'Beaa', familyName: 'Linden', birthSurname: '' }));
    expect((await c.get('/api/me')).body.user).toMatchObject({ givenName: 'Beaa', familyName: 'Linden' });
    expect(names(await page(c))).toMatchObject({ surname: 'Linden', birthSurname: 'Alder' });
    ok(await link(admin, sub, { confirm: true, personId: 'bea' }));
    ok(await c.patch('/api/me', { givenName: 'Bea', familyName: 'Voss', birthSurname: 'Alder' }));
    expect(names(await page(c))).toMatchObject({ name: 'Bea Voss', birthSurname: 'Alder' });
    // the research answer alone is no change of a name
    const before = await stored(t);
    ok(await c.patch('/api/me', { researchConsent: true }));
    expect(await stored(t)).toEqual(before);
  });

  it('a first name that is another altogether is kept as "also known as"', async () => {
    const { t, c } = await world({ family: 'Alder' });
    await claim(c);
    ok(await c.patch('/api/me', { givenName: 'Mia', familyName: 'Alder', birthSurname: '' }));
    expect(names(await page(c))).toMatchObject({ name: 'Bea Alder' });
    expect(await also(t)).toEqual(['Mia Alder']);
  });

  it('of somebody who waits, stays on the account until they are linked', async () => {
    const { t, c } = await world();
    const before = await stored(t);
    ok(await c.post('/api/setup/identity/request', { name: 'Bea Linden', relation: 'A cousin' }));
    ok(await c.patch('/api/me', { givenName: 'Bea', familyName: 'Voss', birthSurname: '' }));
    expect(await stored(t)).toEqual(before);
  });
});

describe('when an administrator says otherwise', () => {
  const typed = { name: 'Bea Linden', birthSurname: 'Alder', born: '3 May 1975' };
  /** Bea's date is cited, and she goes by another name on record: both have to be there again. */
  async function changed(): Promise<World & { before: Record<string, unknown> }> {
    const w = await world();
    await rows(w.t, "INSERT INTO fh.citation (id, source_id, person_id, field, note, position) VALUES ('f:bea:born:1', 's1', 'bea', 'born', 'Baptism', 0)");
    ok(await w.admin.patch('/api/admin/people/bea', { names: { middle: 'Ivy' } }));
    const before = await stored(w.t);
    await claim(w.c, typed);
    w.t.advance(1000);
    ok(await w.c.patch('/api/me', { givenName: 'Mia', familyName: 'Thorne', birthSurname: 'Sedge' }));
    expect(names(await page(w.c))).toMatchObject({ surname: 'Thorne', birthSurname: 'Sedge' });
    expect(await also(w.t)).toEqual(['Mia Thorne']);
    return { ...w, before };
  }
  it('"Not them" and "They are someone else" put the page back to the letter, and the log shows both', async () => {
    for (const body of [{ unlink: true, personId: 'bea', unconfirmed: true }, { set: 'uma', from: 'bea', unconfirmed: true }, { add: { person: { name: 'Rowan Voss' } }, personId: 'bea' }]) {
      const { t, admin, sub, before } = await changed();
      ok(await link(admin, sub, body));
      expect(await stored(t), JSON.stringify(body)).toEqual(before);
      const log = await rows(t, "SELECT action, reason, account_id, undone_at IS NOT NULL AS undone FROM fh.change_log WHERE row_id = 'bea' AND table_name IN ('person', 'person-names')");
      expect(log.filter((x) => x.reason === SIGN_UP).every((x) => x.undone === true)).toBe(true);
      expect(log.filter((x) => x.action === 'undo').length).toBeGreaterThanOrEqual(2);
      expect((await page(admin)).name).toBe('Bea Alder');
    }
  });

  it('should the unlink fail, nothing is put back', async () => {
    const { t, admin, c, sub } = await changed();
    await t.db.execute("ALTER TABLE fh.identity_request ADD CONSTRAINT no_more CHECK (status <> 'declined')");
    expect((await link(admin, sub, { unlink: true, personId: 'bea', unconfirmed: true })).status).toBe(500);
    expect(names(await page(c))).toMatchObject({ surname: 'Thorne', birthSurname: 'Sedge' });
  });

  it('what somebody else has corrected since stays', async () => {
    const { t, admin, c, sub } = await world();
    await claim(c, typed);
    ok(await admin.patch('/api/admin/people/bea', { fields: { name: 'Bea Quill' } }));
    ok(await link(admin, sub, { unlink: true, personId: 'bea', unconfirmed: true }));
    expect(await page(admin)).toMatchObject({ name: 'Bea Quill', born: { d: '12 Mar 1975' } });
    expect(await rivals(t)).toEqual([]);
  });

  it('"Yes, that is them" keeps it all', async () => {
    const { admin, c, sub } = await world();
    await claim(c, typed);
    ok(await link(admin, sub, { confirm: true, personId: 'bea' }));
    expect(await page(admin)).toMatchObject({ name: 'Bea Linden', birthSurname: 'Alder', born: { d: '3 May 1975' } });
  });
});

it('nothing typed is in the log lines', async () => {
  const { t, c } = await world();
  await claim(c, { name: 'Bea Linden', birthSurname: 'Alder', born: '3 May 1975' });
  ok(await c.patch('/api/me', { givenName: 'Bea', familyName: 'Voss', birthSurname: '' }));
  expect(JSON.stringify(t.log.filter((l) => !/^(request|tree_|admin_|invite)/.test(l.event)))).not.toMatch(/linden|voss|alder|1975/i);
});

/** The whole of a sign-up, and then her page: what an administrator, another member and she herself see of each thing she entered. */
it.each(['approve-first', 'at-once'] as const)('a whole sign-up, and where each thing is (%s)', async (mode) => {
  const t = makeApp({ memberChanges: mode });
  const admin = await signInAdmin(t);
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  const { code } = await createGroupInvite(t.db, { label: 'Alder cousins', expiresDays: 7, maxUses: 5 }, 'fixture-admin', t.now());
  const c = new Client(t.app), email = 'bea@family.test';
  ok(await c.post('/api/auth/register', { email, password: PASSWORD, givenName: 'Bea', familyName: 'Linden', inviteCode: code }));
  ok(await c.post('/api/auth/confirm', { email, code: t.auth.lastCode(email), password: PASSWORD }));
  ok(await signIn(t, c, email));
  await claim(c, { name: 'Bea Linden', birthSurname: 'Alder', born: '3 May 1975' });
  ok(await c.patch('/api/me', { givenName: 'Bea', familyName: 'Linden', birthSurname: 'Alder' }));
  ok(await c.post('/api/setup/step', { step: 'details', action: 'done' }));
  ok(await c.post('/api/setup/research', { consent: true }));
  const portrait = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), profile: true, caption: 'At the shore' })).body.picture;
  ok(await c.post('/api/setup/step', { step: 'picture', action: 'done' }));
  const home = ok(await c.post('/api/me/story/events', { kind: 'residence', place: 'Millbrook, England', fromYear: 1998 })).body.event;
  const event = ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill', date: '1995' })).body.event;
  expect(ok(await c.post('/api/setup/step', { step: 'life', action: 'done' })).body.state).toBe('done');

  const sees = async (who: Client) => {
    const [detail, life] = [(await who.get('/api/people/bea')).body, JSON.stringify((await who.get('/api/people/bea/life')).body)];
    return { name: detail.person.name, birthSurname: detail.person.birthSurname, born: detail.person.born.d, portrait: (await who.get(`/api/story/pictures/${portrait.id}/file`)).status === 302, home: life.includes('Millbrook'), event: life.includes('Began at the mill') };
  };
  const said = { name: 'Bea Linden', birthSurname: 'Alder', born: '3 May 1975' };
  if (mode === 'at-once') {
    // the family sees all of it at once: before an administrator has said that it is her, and after, with nothing for them to approve
    const all = { ...said, portrait: true, home: true, event: true };
    expect(await sees(lee)).toEqual(all);
    expect((await page(lee)).photo).toBeTruthy();
    expect((await admin.get('/api/admin/contributions')).body.contributions).toEqual([]);
    expect((await admin.get('/api/admin/suggestions')).body.suggestions).toEqual([]);
    const { sub } = (await c.get('/api/me')).body.user;
    ok(await link(admin, sub, { confirm: true, personId: 'bea' }));
    expect(await sees(lee)).toEqual(all);
    return;
  }
  // the family: who she is, at once; her picture, home and event only once an administrator has looked
  expect(await sees(lee)).toEqual({ ...said, portrait: false, home: false, event: false });
  // she sees all of it under My story, and it says that it waits
  expect((await c.get('/api/me/story')).body).toMatchObject({ events: expect.arrayContaining([expect.objectContaining({ id: home.id, review: 'pending' }), expect.objectContaining({ id: event.id, review: 'pending' })]), pictures: [expect.objectContaining({ id: portrait.id, profile: true, review: 'pending' })] });
  const [waits] = (await admin.get('/api/admin/contributions')).body.contributions;
  expect(waits).toMatchObject({ personId: 'bea', pictures: [{ id: portrait.id }] });
  expect(waits.events.map((e: { id: string }) => e.id).sort()).toEqual([home.id, event.id].sort());
  expect(await sees(admin)).toMatchObject({ ...said, portrait: true });
  // confirming who she is lets none of that through: it is another decision
  ok(await link(admin, (await c.get('/api/me')).body.user.sub, { confirm: true, personId: 'bea' }));
  expect(await sees(lee)).toEqual({ ...said, portrait: false, home: false, event: false });
  ok(await admin.post(`/api/admin/contributions/${waits.id}/decision`, { decision: 'approve', events: [home.id, event.id], pictures: [portrait.id] }));
  t.app.deps.tree.invalidate();
  expect(await sees(lee)).toEqual({ ...said, portrait: true, home: true, event: true });
  expect((await page(lee)).photo).toBeTruthy();
});
