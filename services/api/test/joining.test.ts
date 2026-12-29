/**
 * Whoever does not find themselves adds themselves, through a relative who is in the record: the search for the relative,
 * the parent in between, the one transaction, the mark until an administrator has looked, and what the administrator's
 * three answers do. (The claim of an entry that is there: claims.test.ts. The request in words: waiting-setup.test.ts.)
 */
import { describe, expect, it } from 'vitest';
import { createGroupInvite } from '../src/core/invites';
import { JOIN_TRIES_PER_DAY, RELATIVE_SEARCHES_PER_DAY } from '../src/core/joining';
import { whoApproves } from '../src/core/profile-approvals';
import { placeOfAccount } from '../src/core/waiting';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, goodSources, inviteFor, makeApp, reimport, fixtureRaw, signIn, signInAdmin, signUpRelative, uploadFile } from './fixtures';

const ok = <T extends { status: number; body: unknown }>(r: T): T => {
  expect(r.status, JSON.stringify(r.body).slice(0, 400)).toBeLessThan(300);
  return r;
};
async function enter(t: TestApp, email = 'rowan@family.test'): Promise<{ c: Client; sub: string }> {
  const { code } = await createGroupInvite(t.db, { label: 'Alder cousins', expiresDays: 7, maxUses: 5 }, 'fixture-admin', t.now());
  const c = new Client(t.app);
  ok(await c.post('/api/auth/register', { email, password: PASSWORD, givenName: 'Rowan', familyName: 'Linden', inviteCode: code }));
  ok(await c.post('/api/auth/confirm', { email, code: t.auth.lastCode(email), password: PASSWORD }));
  ok(await signIn(t, c, email));
  return { c, sub: (await c.get('/api/me')).body.user.sub as string };
}
async function world() {
  const t = makeApp({ extras: true });
  const admin = await signInAdmin(t);
  return { t, admin, ...(await enter(t)) };
}
type Relation = 'parent' | 'spouse' | 'grandparent' | 'uncle-aunt';
const search = (c: Client, relation: Relation, name: string, more: Record<string, unknown> = {}) => c.post('/api/setup/relative/search', { relation, name, ...more });
async function choose(c: Client, relation: Relation, name: string) {
  const [first] = ok(await search(c, relation, name)).body.candidates as { ref: string; name: string }[];
  expect(first?.name, name).toBe(name);
  return ok(await c.post('/api/setup/relative/choose', { ref: first.ref })).body as { choice: string; relative: { name: string }; parents: { ref: string; name: string; of: string }[]; sides: { ref: string; name: string }[] };
}
const send = (c: Client, body: Record<string, unknown>) => c.post('/api/setup/relative/join', { name: 'Rowan Linden', born: '1999', ...body });
/** Rowan, a child of Bea's. */
const asChild = async (c: Client, more: Record<string, unknown> = {}) => send(c, { choice: (await choose(c, 'parent', 'Bea Alder')).choice, sex: 'F', ...more });
/** Rowan, a grandchild of Gus through Ned Voss, whom nobody had recorded. */
async function asGrandchild(c: Client) {
  const { choice } = await choose(c, 'grandparent', 'Gus Alder');
  return send(c, { choice, parent: { name: 'Ned Voss', sex: 'M', living: true } });
}
const one = async (t: TestApp, sql: string, params: unknown[] = []) => (await t.db.query<Record<string, unknown>>(sql, params))[0];
const count = async (t: TestApp, from: string, params: unknown[] = []) => Number((await one(t, `SELECT count(*) AS n FROM ${from}`, params)).n);
const version = async (t: TestApp) => Number((await one(t, 'SELECT version FROM fh.tree_version')).version);
const personOf = async (c: Client, id: string) => (await c.get(`/api/people/${id}`)).body.person;
const view = async (c: Client, id: string) => (await c.get(`/api/people?ids=${id}`)).body.people[0];
const selfMade = async (admin: Client) => (await admin.get('/api/admin/identity')).body.selfConfirmed;
const link = (admin: Client, sub: string, body: unknown) => admin.post(`/api/admin/users/${sub}/link`, body);
const say = (personId: string) => ({ yes: { confirm: true, personId }, other: { set: 'uma', from: personId, unconfirmed: true }, no: { unlink: true, personId, unconfirmed: true } });
const noticesOf = async (admin: Client, sub: string) => (await admin.get('/api/admin/notices')).body.notices.filter((n: { accountId: string }) => n.accountId === sub).map((n: { type: string }) => n.type).sort();
const cousin = async (t: TestApp) => signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
async function addTwo(t: TestApp, c: Client) {
  const home = ok(await c.post('/api/me/story/events', { kind: 'residence', place: 'Millbrook, England', fromYear: 2004 })).body.event;
  const picture = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), caption: 'At the shore' })).body.picture;
  return { home, picture };
}
const NAMES = /linden|voss|"rowan/i;

describe('looking for the relative', () => {
  it('shows at most three people, by name, years and parents, and nothing else; the dead and those with accounts too', async () => {
    const { t, c } = await world();
    await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    const { candidates, more, attemptsLeft } = ok(await search(c, 'grandparent', 'Gus Alder')).body;
    expect(candidates).toEqual([{ ref: expect.any(String), name: 'Gus Alder', birthYear: 1950, deathYear: 2015, died: true, parents: ['Ned Alder', 'Ada Alder'] }]);
    expect([more, attemptsLeft]).toEqual([false, RELATIVE_SEARCHES_PER_DAY - 1]);
    expect(ok(await search(c, 'parent', 'Aunt Bea Alder')).body.candidates).toMatchObject([{ name: 'Bea Alder', birthYear: 1975, deathYear: null, died: false }]);
    // by the name before a marriage, and by a husband's surname
    expect(ok(await search(c, 'grandparent', 'Ivy Marsh')).body.candidates).toMatchObject([{ name: 'Ivy Alder' }]);
    await t.db.execute("UPDATE fh.person SET display_name = 'Mia Quill' WHERE id = 'uma'");
    await t.db.execute('UPDATE fh.tree_version SET version = version + 1');
    t.app.deps.tree.invalidate();
    expect(ok(await search(c, 'uncle-aunt', 'Mia Alder')).body.candidates.map((x: { name: string }) => x.name)).toEqual(['Mia Quill']);
  });

  it('is no way to read the tree: a full name, never a child, nobody centuries back, a few times a day, handles that work once', async () => {
    const { t, c } = await world();
    for (const name of ['Alder', 'Bea', 'B A', '', undefined]) expect((await search(c, 'parent', name as string)).body.error, String(name)).toBe('invalid_input');
    expect((await search(c, 'cousin' as Relation, 'Bea Alder')).body.error).toBe('invalid_input');
    expect((await search(c, 'parent', 'Bea Alder', { born: 'long ago' })).body.error).toBe('invalid_input');
    // (none of these was a search: the allowance is whole)
    expect(ok(await search(c, 'uncle-aunt', 'Kit Alder')).body).toEqual({ candidates: [], more: false, attemptsLeft: RELATIVE_SEARCHES_PER_DAY - 1 });
    expect(ok(await search(c, 'spouse', 'Sam Alder')).body.candidates).toEqual([]);
    const { candidates } = ok(await search(c, 'parent', 'Bea Alder')).body;
    expect((await c.post('/api/setup/relative/choose', { ref: 'bea' })).body.error).toBe('invalid_choice');
    expect((await c.post('/api/setup/relative/choose', { ref: candidates[0].ref })).body.error).toBe('invalid_choice');
    const again = ok(await search(c, 'parent', 'Bea Alder')).body.candidates;
    t.advance(16 * 60_000);
    expect((await c.post('/api/setup/relative/choose', { ref: again[0].ref })).body.error).toBe('invalid_choice');
    for (let i = 4; i < RELATIVE_SEARCHES_PER_DAY; i++) ok(await search(c, 'parent', 'Bea Alder'));
    expect(await search(c, 'parent', 'Bea Alder')).toMatchObject({ status: 429, body: { error: 'too_many_attempts' } });
    // the search for oneself has its own
    ok(await c.post('/api/setup/identity/search', { name: 'Bea Alder', born: '1975' }));
  });

  it('more than three of one name: three, and what helps to tell them apart puts the right one first', async () => {
    const { t, admin, c } = await world();
    for (const born of ['1950', '1960', '1970', '1980']) ok(await admin.post('/api/admin/people', { person: { name: 'Val Sedge', born: { d: born }, living: 1, parents: born === '1960' ? ['hal'] : [] } }));
    t.app.deps.tree.invalidate();
    const all = ok(await search(c, 'uncle-aunt', 'Val Sedge')).body;
    expect([all.candidates.length, all.more]).toEqual([3, true]);
    expect(ok(await search(c, 'uncle-aunt', 'Val Sedge', { born: '1951' })).body.candidates[0].birthYear).toBe(1950);
    expect(ok(await search(c, 'uncle-aunt', 'Val Sedge', { parentName: 'Hal Fenn' })).body.candidates[0].birthYear).toBe(1960);
  });

  it('a handle of one search is never taken by the other', async () => {
    const { t, c } = await world();
    const relative = ok(await search(c, 'parent', 'Bea Alder')).body.candidates[0].ref;
    const me = ok(await c.post('/api/setup/identity/search', { name: 'Bea Alder', born: '1975' })).body.candidates[0].ref;
    expect((await c.post('/api/setup/identity/claim', { ref: relative })).body.error).toBe('invalid_choice');
    expect((await c.post('/api/setup/relative/choose', { ref: me })).body.error).toBe('invalid_choice');
    const chosen = await choose(c, 'grandparent', 'Gus Alder');
    ok(await c.post('/api/setup/identity/search', { name: 'Bea Alder', born: '1975' }));
    for (const ref of [chosen.choice, ...chosen.parents.map((p) => p.ref)]) {
      expect((await c.post('/api/setup/identity/claim', { ref })).body.error).toBe('invalid_choice');
      expect((await c.post('/api/setup/relative/choose', { ref })).body.error).toBe('invalid_choice');
    }
    expect(await count(t, "fh.account WHERE person_id = 'bea'")).toBe(0);
  });

  it('whoever is hidden is offered as nobody: not found, not among the children, the brothers and sisters or the parents’ names', async () => {
    const { admin, c } = await world();
    const early = ok(await search(c, 'parent', 'Bea Alder')).body.candidates[0].ref;
    ok(await admin.post('/api/admin/hide', { kind: 'person', id: 'bea', reason: 'Asked for it' }));
    ok(await admin.post('/api/admin/hide', { kind: 'person', id: 'ned', reason: 'Asked for it' }));
    expect((await c.post('/api/setup/relative/choose', { ref: early })).body.error).toBe('invalid_choice');
    expect(ok(await search(c, 'parent', 'Bea Alder')).body.candidates).toEqual([]);
    const found = ok(await search(c, 'grandparent', 'Gus Alder')).body.candidates[0];
    expect(found.parents).toEqual(['Ada Alder']);
    expect(ok(await c.post('/api/setup/relative/choose', { ref: found.ref })).body.parents.map((p: { name: string }) => p.name)).toEqual(['Tom Alder']);
  });

  it('somebody hidden between the choice and the last step is not tied to', async () => {
    const { t, admin, c } = await world();
    const { choice } = await choose(c, 'parent', 'Bea Alder');
    // (hidden by another instance: what this one holds of the record is older)
    await t.db.execute("UPDATE fh.person SET hidden_at = now() WHERE id = 'bea'");
    expect((await send(c, { choice })).body.error).toBe('invalid_choice');
    expect(await count(t, "fh.person WHERE display_name = 'Rowan Linden'")).toBe(0);
    expect(await selfMade(admin)).toEqual([]);
  });
});

describe('adding themselves', () => {
  it('as a child: made, tied, linked and in at once, with one notice for the administrators', async () => {
    const { t, admin, c, sub } = await world();
    expect((await c.get('/api/setup')).body.identity).toEqual({ mode: 'find', mayJoin: true });
    const before = await version(t);
    expect(ok(await asChild(c, { birthSurname: 'Voss' })).body).toMatchObject({ settled: true, state: 'details', identity: { mode: 'settled' } });
    expect(await version(t)).toBeGreaterThan(before);
    const me = (await c.get('/api/me')).body.user;
    expect(me).toMatchObject({ personId: 'rowan-linden', linkStatus: 'pending', settled: true });
    expect(await personOf(c, me.personId)).toMatchObject({ name: 'Rowan Linden', sex: 'F', living: 1, status: 'probable', unconfirmed: 'self', parents: ['bea'], birthSurname: 'Voss', evidence: 'Added by themselves when they joined.' });
    expect(await noticesOf(admin, sub)).toEqual(['identity-self-confirmed']);
    // relationships are worded from them, and to them, at once
    expect((await view(c, 'bea')).rel).toBe('Mother');
    expect((await view(c, 'gus')).rel).toBe('Grandfather');
    const [line] = await selfMade(admin);
    expect(line).toMatchObject({ sub, personId: 'rowan-linden', join: { relation: 'parent', sex: 'F', placed: true, relative: { personId: 'bea', name: 'Bea Alder' }, parent: null, siblingOf: null }, namesakes: [], added: { approved: 0 } });
    // no id of anybody is told to the member in what is kept of their request
    expect(JSON.stringify((await c.get('/api/setup')).body)).not.toMatch(/personId|"bea"/);
  });

  it('is seen where relatives look: the page, the list, the search, both trees and an assistant, marked', async () => {
    const { t, c } = await world();
    const lee = await cousin(t);
    ok(await asChild(c));
    t.app.deps.tree.invalidate();
    const id = 'rowan-linden';
    expect((await view(lee, 'bea')).children).toContain(id);
    for (const p of [await view(lee, id), (await lee.get('/api/search?q=rowan')).body.people[0], (await lee.get('/api/index')).body.people.find((x: { id: string }) => x.id === id)]) expect(p).toMatchObject({ id, status: 'probable', unconfirmed: 'self', living: 1 });
    expect((await lee.get('/api/home?as=bea')).body.people.find((x: { id: string }) => x.id === id)).toMatchObject({ unconfirmed: 'self' });
    const { token } = ok(await lee.post('/api/me/tokens', { label: 'Agent' })).body;
    const call = async (name: string, args: unknown) => JSON.stringify((await new Client(t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { csrf: false, origin: null, cookies: false, headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' } })).body);
    expect(await call('search_people', { query: 'rowan linden' })).toMatch(/added themselves/i);
    expect(await call('get_person', { id })).toMatch(/added themselves/i);
  });

  it('as a husband, wife or partner: the partnership is marked with them', async () => {
    const { t, c } = await world();
    const { choice } = await choose(c, 'spouse', 'Bea Alder');
    ok(await send(c, { choice }));
    expect(await personOf(c, 'rowan-linden')).toMatchObject({ spouses: [{ id: 'bea' }], unions: [{ id: 'bea', unconfirmed: true }], parents: [] });
    expect(await personOf(c, 'bea')).toMatchObject({ unions: [{ id: 'rowan-linden', unconfirmed: true }] });
    expect(await one(t, "SELECT grade FROM fh.partnership WHERE person_b_id = 'rowan-linden'")).toEqual({ grade: 'probable' });
  });

  it('as a grandchild: through one of the grandparent’s children, or through one nobody had recorded', async () => {
    const listed = await world();
    const { choice, parents } = await choose(listed.c, 'grandparent', 'Gus Alder');
    expect(parents).toEqual([{ ref: expect.any(String), name: 'Tom Alder', birthYear: null, deathYear: null, of: 'Gus Alder' }, { ref: expect.any(String), name: 'Bea Alder', birthYear: 1975, deathYear: null, of: 'Gus Alder' }]);
    expect((await send(listed.c, { choice })).body.error).toBe('parent_needed');
    ok(await send(listed.c, { choice, parent: { ref: parents[1].ref } }));
    expect(await personOf(listed.c, 'rowan-linden')).toMatchObject({ parents: ['bea'] });

    const { t, c, admin } = await world();
    ok(await asGrandchild(c));
    expect(await personOf(c, 'rowan-linden')).toMatchObject({ parents: ['ned-voss'], unconfirmed: 'self' });
    expect(await personOf(c, 'ned-voss')).toMatchObject({ parents: ['gus'], sex: 'M', living: 1, status: 'probable', unconfirmed: 'named' });
    // their own line stands on Home's tree of an imported record, though nobody has confirmed the parent they named
    expect((await c.get('/api/home')).body.line).toEqual(expect.arrayContaining([2, 4]));
    expect((await selfMade(admin))[0].join).toMatchObject({ relation: 'grandparent', placed: true, parent: { personId: 'ned-voss', name: 'Ned Voss', made: true } });
    expect(await count(t, "fh.change_log WHERE row_id IN ('rowan-linden', 'ned-voss') AND action = 'create'")).toBe(2);
    // named, and on the list all the same: that is who it is
    const third = await enter(t, 'val@family.test');
    const again = await choose(third.c, 'grandparent', 'Gus Alder');
    ok(await send(third.c, { choice: again.choice, name: 'Val Linden', parent: { name: 'bea alder' } }));
    expect(await count(t, "fh.person WHERE display_name = 'Bea Alder'")).toBe(1);
  });

  it('as a niece or nephew: the brothers and sisters of both, or a parent added beside them', async () => {
    const listed = await world();
    const { choice, parents, sides } = await choose(listed.c, 'uncle-aunt', 'Fay Alder');
    // (Fay is an only child: Gus is her husband's brother)
    expect(parents).toMatchObject([{ name: 'Gus Alder', of: 'Ray Alder' }]);
    expect(sides.map((s) => s.name)).toEqual(['Fay Alder', 'Ray Alder']);
    ok(await send(listed.c, { choice, parent: { ref: parents[0].ref } }));
    expect(await personOf(listed.c, 'rowan-linden')).toMatchObject({ parents: ['gus'] });

    const { admin, c } = await world();
    const aunt = await choose(c, 'uncle-aunt', 'Fay Alder');
    expect((await send(c, { choice: aunt.choice, parent: { name: 'Ned Voss' } })).body.error).toBe('invalid_choice');
    ok(await send(c, { choice: aunt.choice, parent: { name: 'Ned Voss', side: aunt.sides[1].ref } }));
    expect(await personOf(c, 'ned-voss')).toMatchObject({ parents: ['ned', 'ada'] });
    expect((await view(c, 'fay')).rel).toBe('Wife of uncle');
    expect((await selfMade(admin))[0].join).toMatchObject({ relation: 'uncle-aunt', siblingOf: 'Ray Alder', placed: true });
  });

  it('an uncle or aunt nobody can be tied to: nobody is invented, they are in, and the administrators are told where they belong', async () => {
    const { t, admin, c, sub } = await world();
    const people = await count(t, 'fh.person');
    const { choice, parents, sides } = await choose(c, 'uncle-aunt', 'Nil Stone');
    expect([parents, sides.length]).toEqual([[], 1]);
    expect(ok(await send(c, { choice, parent: { name: 'Ned Voss' } })).body).toMatchObject({ settled: true });
    expect(await count(t, 'fh.person')).toBe(people + 1);
    expect(await personOf(c, 'rowan-linden')).toMatchObject({ parents: [], spouses: [], unconfirmed: 'self' });
    expect((await c.get('/api/index')).status).toBe(200);
    expect(await selfMade(admin)).toEqual([expect.objectContaining({ sub, join: { relation: 'uncle-aunt', sex: null, placed: false, relative: { personId: 'nil', name: 'Nil Stone' }, parent: { personId: null, name: 'Ned Voss', made: false }, siblingOf: null } })]);
  });

  it('with what they had added while they waited, and the request in words is answered by it', async () => {
    const { t, admin, c, sub } = await world();
    ok(await c.post('/api/setup/identity/request', { name: 'Rowan Linden', relation: 'A daughter of Bea' }));
    await addTwo(t, c);
    expect((await c.get('/api/setup')).body.identity).toMatchObject({ mode: 'waiting', mayJoin: true });
    ok(await asChild(c));
    expect(await count(t, "fh.event WHERE person_id = 'rowan-linden' AND review = 'pending'")).toBe(1);
    expect(await count(t, "fh.person WHERE id LIKE 'waiting%'")).toBe(0);
    expect((await admin.get('/api/admin/identity')).body).toMatchObject({ requests: [], total: 0 });
    expect(await count(t, "fh.identity_request WHERE account_id = $1 AND status = 'approved' AND decided_by = $1 AND person_id = 'rowan-linden'", [sub])).toBe(2);
    expect(await noticesOf(admin, sub)).toEqual(['contribution', 'identity-self-confirmed']);
    // … and "Not them" finds the one that says how, whichever came first
    ok(await link(admin, sub, say('rowan-linden').no));
    expect(await count(t, "fh.person WHERE id = 'rowan-linden'")).toBe(0);
  });

  it('somebody of that name is there: they are asked first, may say "this is me", or go on, and the administrators see it', async () => {
    const { t, admin, c, sub } = await world();
    ok(await admin.post('/api/admin/people', { person: { name: 'Rowan Linden', born: { d: '1998' }, living: 1, parents: ['bea'] } }));
    const { choice } = await choose(c, 'parent', 'Bea Alder');
    const asked = await send(c, { choice });
    expect(asked).toMatchObject({ status: 409, body: { error: 'namesake_exists', candidates: [{ ref: expect.any(String), name: 'Rowan Linden', birthYear: 1998, parents: ['Bea Alder'] }] } });
    expect(JSON.stringify(asked.body)).not.toContain('rowan-linden');
    const other = await enter(t, 'val@family.test');
    ok(await other.c.post('/api/setup/relative/join', { choice: (await choose(other.c, 'parent', 'Bea Alder')).choice, name: 'Rowan Linden', allowDuplicate: true }));
    expect((await selfMade(admin))[0]).toMatchObject({ sub: other.sub, namesakes: [{ personId: 'rowan-linden', name: 'Rowan Linden', born: 1998 }] });
    // "this is me" is the claim there always was
    ok(await c.post('/api/setup/identity/claim', { ref: asked.body.candidates[0].ref }));
    expect(await one(t, 'SELECT person_id, link_state FROM fh.account WHERE id = $1', [sub])).toEqual({ person_id: 'rowan-linden', link_state: 'self-confirmed' });
    expect((await selfMade(admin)).find((x: { sub: string }) => x.sub === sub)).not.toHaveProperty('join');
    // a brother or sister of nearly the same name is asked about too; a child, or somebody who died, is not
    const third = await enter(t, 'mia@family.test');
    expect((await third.c.post('/api/setup/relative/join', { choice: (await choose(third.c, 'parent', 'Bea Alder')).choice, name: 'Rowann Voss' })).body.error).toBe('namesake_exists');
    ok(await third.c.post('/api/setup/relative/join', { choice: (await choose(third.c, 'uncle-aunt', 'Bea Alder')).choice, name: 'Kit Alder', parent: { name: 'Sam Thorne' } }));
  });

  it('years that cannot be are said, and nothing is made', async () => {
    const { t, c } = await world();
    const people = await count(t, 'fh.person');
    const { choice } = await choose(c, 'parent', 'Bea Alder');
    expect((await send(c, { choice, born: '1980' })).body).toMatchObject({ error: 'impossible_years', message: expect.stringContaining('Bea Alder was born in 1975') });
    for (const born of ['1850', '2999', 'soon']) expect((await send(c, { choice, born })).body.error, born).toBe('invalid_input');
    expect((await send(c, { choice, name: 'Rowan' })).body.error).toBe('invalid_input');
    expect((await send(c, { choice: 'another' })).body.error).toBe('invalid_choice');
    expect(await count(t, 'fh.person')).toBe(people);
    ok(await send(c, { choice, born: '' }));
  });

  it('is limited: so many tries a day, and once for an account, ever', async () => {
    const { t, admin, c, sub } = await world();
    ok(await admin.post('/api/admin/people', { person: { name: 'Rowan Linden', living: 1 } }));
    const { choice } = await choose(c, 'parent', 'Bea Alder');
    for (let i = 0; i < JOIN_TRIES_PER_DAY; i++) expect((await send(c, { choice })).body.error).toBe('namesake_exists');
    expect((await send(c, { choice, allowDuplicate: true })).status).toBe(429);
    t.advance(86400_000);
    await signIn(t, c, 'rowan@family.test');
    await signIn(t, admin, 'admin@family.test');
    ok(await asChild(c, { allowDuplicate: true }));
    for (const r of [await search(c, 'parent', 'Bea Alder'), await c.post('/api/setup/relative/choose', { ref: 'x' }), await send(c, { choice })]) expect(r).toMatchObject({ status: 409, body: { error: 'already_linked' } });
    // put on somebody else, who they say is not them either: not a second time
    const id = (await selfMade(admin))[0].personId;
    ok(await link(admin, sub, say(id).other));
    await c.post('/api/auth/refresh');
    ok(await c.post('/api/setup/identity', { confirm: false }));
    const told = (await c.get('/api/setup')).body.identity;
    expect(told).toMatchObject({ mode: 'find', askOnly: true });
    expect(told.mayJoin).toBeUndefined();
    expect(JSON.stringify(told)).not.toMatch(/personId|"bea"/);
    expect((await search(c, 'parent', 'Bea Alder')).body.error).toBe('ask_administrator');
  });
});

describe('all of it or nothing', () => {
  it('sent twice at once, or as an administrator links the account: one state, and nobody left over', async () => {
    for (const how of ['twice', 'linked', 'declined'] as const) {
      const { t, admin, c, sub } = await world();
      ok(await c.post('/api/setup/identity/request', { name: 'Rowan Linden', relation: 'A grandchild of Gus' }));
      const request = (await admin.get('/api/admin/identity')).body.requests[0].id;
      const { choice } = await choose(c, 'grandparent', 'Gus Alder');
      const body = { choice, parent: { name: 'Ned Voss' } };
      const both = await Promise.all([send(c, body), how === 'twice' ? send(c, body) : how === 'linked' ? link(admin, sub, { set: 'uma' }) : admin.post(`/api/admin/identity/requests/${request}/decision`, { decision: 'decline' })]);
      expect(both.map((r) => r.status).filter((s) => s >= 500), how).toEqual([]);
      const { person_id: is } = await one(t, 'SELECT person_id FROM fh.account WHERE id = $1', [sub]);
      const mine = is === 'rowan-linden' ? 1 : 0;
      if (how === 'twice') expect(mine).toBe(1);
      expect(await count(t, "fh.person WHERE display_name = 'Rowan Linden'"), how).toBe(mine);
      expect(await count(t, "fh.person WHERE display_name = 'Ned Voss'"), how).toBe(mine);
      if (is !== null) expect(await count(t, "fh.identity_request WHERE account_id = $1 AND status = 'pending'", [sub]), how).toBe(0);
    }
  });

  it('two people of one name at the same moment, each a person of their own', async () => {
    const { t, c } = await world();
    const other = await enter(t, 'val@family.test');
    const [a, b] = [(await choose(c, 'parent', 'Bea Alder')).choice, (await choose(other.c, 'parent', 'Bea Alder')).choice];
    const both = await Promise.all([send(c, { choice: a }), send(other.c, { choice: b })]);
    for (const [i, r] of both.entries()) if (r.status !== 200) ok(await send(i ? other.c : c, { choice: i ? b : a, allowDuplicate: true }));
    expect(await count(t, "fh.person WHERE display_name = 'Rowan Linden'")).toBe(2);
    expect(await count(t, "fh.account WHERE link_state = 'self-confirmed'")).toBe(2);
  });

  it('should the last step fail, nothing is left: no person, no parent, no link; and they can try again', async () => {
    const { t, c, sub } = await world();
    const people = await count(t, 'fh.person'), links = await count(t, 'fh.parent_link');
    await t.db.execute("ALTER TABLE fh.change_log ADD CONSTRAINT no_more CHECK (action <> 'identity-self-confirmed')");
    const { choice } = await choose(c, 'grandparent', 'Gus Alder');
    const body = { choice, parent: { name: 'Ned Voss' } };
    expect((await send(c, body)).status).toBe(500);
    expect([await count(t, 'fh.person'), await count(t, 'fh.parent_link')]).toEqual([people, links]);
    expect(await one(t, 'SELECT person_id, status FROM fh.account WHERE id = $1', [sub])).toEqual({ person_id: null, status: 'unlinked' });
    await t.db.execute('ALTER TABLE fh.change_log DROP CONSTRAINT no_more');
    ok(await send(c, body));
  });

  it('an administrator’s answer fails as a whole too', async () => {
    for (const what of ['yes', 'other', 'no'] as const) {
      const { t, admin, c, sub } = await world();
      ok(await asGrandchild(c));
      await addTwo(t, c);
      const id = 'rowan-linden';
      await t.db.execute(what === 'yes' ? "ALTER TABLE fh.person ADD CONSTRAINT no_more CHECK (id <> 'ned-voss' OR grade <> 'confirmed')" : "ALTER TABLE fh.change_log ADD CONSTRAINT no_more CHECK (action <> 'removed')");
      expect((await link(admin, sub, say(id)[what])).status, what).toBe(500);
      expect(await one(t, 'SELECT person_id, link_state FROM fh.account WHERE id = $1', [sub]), what).toEqual({ person_id: id, link_state: 'self-confirmed' });
      expect(await count(t, "fh.person WHERE id IN ('rowan-linden', 'ned-voss') AND grade = 'probable'"), what).toBe(2);
      expect(await count(t, 'fh.event WHERE person_id = $1', [id]), what).toBe(1);
    }
  });
});

describe('before an administrator has looked', () => {
  it('they add to their own page, for review, and do nothing to anybody else’s: naming a relative gives nothing over them', async () => {
    const { t, admin, c } = await world();
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    ok(await asChild(c));
    const { home } = await addTwo(t, c);
    expect(home.review).toBe('pending');
    const seen = JSON.stringify([(await bea.get('/api/people/rowan-linden')).body, (await bea.get('/api/people/rowan-linden/life')).body]);
    expect(seen).not.toMatch(/Millbrook|shore/);
    const about = { op: { op: 'fields', fields: { about: 'Keeps bees.' }, was: { about: null } }, sources: [{ kind: 'self' }] };
    expect(await c.post('/api/people/rowan-linden/profile/changes', about)).toMatchObject({ status: 202, body: { applied: false } });
    // the parent they named: no change of theirs, nothing to approve, no consent
    expect((await c.post('/api/people/bea/profile/changes', about)).body.error).toBe('link_unconfirmed');
    expect((await c.post('/api/people', { name: 'Sam Linden', sources: goodSources })).status).toBeGreaterThanOrEqual(400);
    const lee = await cousin(t);
    const asked = ok(await lee.post('/api/people/bea/profile/changes', { op: { op: 'life-add', item: { type: 'home', place: 'Harwell, England', fromYear: 1999 } }, sources: [{ kind: 'self' }] })).body;
    expect(asked.applied).toBe(false);
    expect((await c.get('/api/me/approvals')).body).toMatchObject({ count: 0 });
    const snap = await t.app.deps.tree.get();
    expect((await whoApproves(t.db, snap, 'bea')).approvers.map((a) => a.personId)).toEqual(['bea']);
    expect((await whoApproves(t.db, snap, 'rowan-linden')).approvers).toEqual([]);
    ok(await c.post('/api/setup/step', { step: 'details', action: 'done' }));
    ok(await c.post('/api/setup/research', { consent: true }));
    expect((await t.app.deps.profiles.consents()).map((x) => x.personId)).not.toContain('rowan-linden');
    expect((await admin.get('/api/admin/contributions')).body.contributions[0]).toMatchObject({ personId: 'rowan-linden' });
  });

  it('an account an administrator has said no to cannot add itself, nor one that is linked', async () => {
    const { t, admin, c, sub } = await world();
    ok(await c.post('/api/setup/identity/request', { name: 'Rowan Linden', relation: 'A cousin' }));
    const early = await choose(c, 'parent', 'Bea Alder');
    ok(await admin.post(`/api/admin/identity/requests/${(await admin.get('/api/admin/identity')).body.requests[0].id}/decision`, { decision: 'decline' }));
    expect((await send(c, { choice: early.choice })).body.error).toBe('ask_administrator');
    expect((await search(c, 'parent', 'Bea Alder')).body.error).toBe('ask_administrator');
    expect((await c.get('/api/setup')).body.identity).toMatchObject({ mode: 'find', askOnly: true });
    expect((await c.get('/api/setup')).body.identity.mayJoin).toBeUndefined();
    expect(await count(t, "fh.person WHERE display_name = 'Rowan Linden'")).toBe(0);
    ok(await link(admin, sub, { set: 'uma' }));
    for (const r of [await search(c, 'parent', 'Bea Alder'), await send(c, { choice: early.choice })]) expect(r.body.error).toBe('already_linked');
    // and one that nobody has signed in to: not at all
    expect((await new Client(t.app).post('/api/setup/relative/search', { relation: 'parent', name: 'Bea Alder' })).status).toBe(401);
  });
});

describe('an administrator says', () => {
  it('"Yes, that is them": the mark comes off them, the parent they named and what ties them', async () => {
    const { t, admin, c, sub } = await world();
    ok(await asGrandchild(c));
    const before = await version(t);
    expect(ok(await link(admin, sub, say('rowan-linden').yes)).body).toEqual({ ok: true, personId: 'rowan-linden', linkStatus: 'confirmed' });
    expect(await version(t)).toBeGreaterThan(before);
    for (const id of ['rowan-linden', 'ned-voss']) {
      const p = await personOf(admin, id);
      expect([p.status, p.unconfirmed]).toEqual(['confirmed', undefined]);
    }
    expect(await count(t, "fh.parent_link WHERE child_id IN ('rowan-linden', 'ned-voss') AND grade = 'confirmed'")).toBe(2);
    expect(await selfMade(admin)).toEqual([]);

    const w = await world();
    ok(await send(w.c, { choice: (await choose(w.c, 'spouse', 'Bea Alder')).choice }));
    ok(await link(w.admin, w.sub, say('rowan-linden').yes));
    expect((await personOf(w.admin, 'bea')).unions[0]).not.toHaveProperty('unconfirmed');
    expect(await one(w.t, "SELECT grade FROM fh.partnership WHERE person_b_id = 'rowan-linden'")).toEqual({ grade: 'confirmed' });
  });

  it('… after correcting the connection with the ordinary editor: what the administrator said stays', async () => {
    const { t, admin, c, sub } = await world();
    ok(await asChild(c));
    ok(await admin.del('/api/admin/links/rowan-linden/bea'));
    ok(await admin.post('/api/admin/links', { childId: 'rowan-linden', parentId: 'tom', kind: 'birth', grade: 'probable' }));
    expect(await personOf(c, 'rowan-linden')).toMatchObject({ parents: ['tom'], unconfirmed: 'self' });
    ok(await link(admin, sub, say('rowan-linden').yes));
    expect(await personOf(c, 'rowan-linden')).toMatchObject({ parents: ['tom'], status: 'confirmed' });
    expect(await count(t, "fh.parent_link WHERE child_id = 'rowan-linden'")).toBe(1);
  });

  it('"They are someone else": the account and all they added move, what others tied to the entry too, and the entry goes', async () => {
    const { t, admin, c, sub } = await world();
    ok(await asGrandchild(c));
    const { home, picture } = await addTwo(t, c);
    ok(await admin.post(`/api/admin/contributions/${(await admin.get('/api/admin/contributions')).body.contributions[0].id}/decision`, { decision: 'approve', events: [home.id], pictures: [] }));
    ok(await admin.post('/api/admin/people', { person: { name: 'Sam Linden', living: 1, parents: ['rowan-linden'] } }));
    ok(await admin.post('/api/media/m-gus/tags', { personId: 'rowan-linden' }));
    const said = ok(await link(admin, sub, say('rowan-linden').other)).body;
    expect(said).toEqual({ ok: true, personId: 'uma', linkStatus: 'confirmed', left: { personId: 'rowan-linden', approved: 0, changes: 0, gone: { parent: { name: 'Ned Voss', stays: false } } } });
    expect(await count(t, "fh.person WHERE id IN ('rowan-linden', 'ned-voss')")).toBe(0);
    // approved or not, it waits on the right page now
    expect(await one(t, 'SELECT person_id, review FROM fh.event WHERE id = $1', [home.id])).toEqual({ person_id: 'uma', review: 'pending' });
    expect(await one(t, 'SELECT person_id FROM fh.media_person WHERE media_id = $1', [picture.id])).toEqual({ person_id: 'uma' });
    expect((await personOf(admin, 'sam-linden')).parents).toEqual(['uma']);
    expect(await count(t, "fh.media_person WHERE media_id = 'm-gus' AND person_id = 'uma'")).toBe(1);
    // nothing of who they said they were is guessed onto that person
    expect((await personOf(admin, 'uma')).parents).toEqual([]);
    expect(await count(t, "fh.person_name WHERE person_id = 'uma' AND full_text LIKE 'Rowan%'")).toBe(0);
    await c.post('/api/auth/refresh');
    expect((await c.get('/api/setup')).body).toMatchObject({ settled: false, identity: { mode: 'confirm', person: { name: 'Uma Alder' } } });
  });

  it('"Not them": no trace in the family’s view, their own entries back with them, and told kindly', async () => {
    const { t, admin, c, sub } = await world();
    const lee = await cousin(t);
    ok(await asGrandchild(c));
    const { home } = await addTwo(t, c);
    ok(await admin.post(`/api/admin/contributions/${(await admin.get('/api/admin/contributions')).body.contributions[0].id}/decision`, { decision: 'approve', events: [home.id], pictures: [] }));
    ok(await c.post('/api/people/rowan-linden/profile/changes', { op: { op: 'fields', fields: { about: 'Rowan Linden keeps bees.' }, was: { about: null } }, sources: [{ kind: 'self' }] }));
    expect(JSON.stringify((await lee.get('/api/index')).body)).toMatch(NAMES);
    const before = await version(t);
    expect(ok(await link(admin, sub, say('rowan-linden').no)).body).toMatchObject({ personId: null, left: { gone: { parent: { name: 'Ned Voss', stays: false } } } });
    expect(await version(t)).toBeGreaterThan(before);
    for (const path of ['/api/index', '/api/people?ids=gus', '/api/people/gus', '/api/people/gus/links', '/api/people/gus/life', '/api/people/gus/profile/history', '/api/search?q=rowan', '/api/home?as=gus', '/api/tree?root=gus&up=1&down=3', '/api/places/known', '/api/media', '/api/suggestions']) expect(JSON.stringify((await lee.get(path)).body), path).not.toMatch(NAMES);
    for (const id of ['rowan-linden', 'ned-voss']) expect((await lee.get(`/api/people/${id}`)).status).toBe(404);
    for (const from of ['fh.parent_link WHERE child_id = $1 OR parent_id = $1', 'fh.partnership WHERE person_a_id = $1 OR person_b_id = $1', 'fh.event WHERE person_id = $1', 'fh.contribution WHERE person_id = $1', "fh.suggestion WHERE person_id = $1 OR (proposed #>> '{}') LIKE '%bees%'"]) expect(await count(t, from, ['rowan-linden']), from).toBe(0);
    // everything they entered is theirs, what had been approved too
    expect(await count(t, "fh.event WHERE person_id = $1 AND review = 'pending'", [placeOfAccount(sub)])).toBe(1);
    await c.post('/api/auth/refresh');
    expect((await c.get('/api/index')).body.error).toBe('unlinked');
    const told = (await c.get('/api/setup')).body.identity;
    expect(told).toMatchObject({ mode: 'waiting', added: { homes: 1, pictures: 1 }, request: { kind: 'request', details: { name: 'Rowan Linden', relation: '', notThem: { name: 'Rowan Linden', note: '', added: { relation: 'grandparent', relative: 'Gus Alder' } } } } });
    expect(told.mayJoin).toBeUndefined();
    // more research brings nobody back, and they cannot do it again
    await reimport(t, fixtureRaw());
    expect(await count(t, "fh.person WHERE id IN ('rowan-linden', 'ned-voss')")).toBe(0);
    expect((await search(c, 'parent', 'Bea Alder')).body.error).toBe('ask_administrator');
    // as before, an administrator can add them from the request
    const [request] = (await admin.get('/api/admin/identity')).body.requests;
    ok(await admin.post(`/api/admin/identity/requests/${request.id}/decision`, { decision: 'approve', person: { name: 'Rowan Linden' }, allowDuplicate: true }));
  });

  it('"Your details" of somebody who added themselves changes their entry, and is gone with it, their statement too', async () => {
    const { t, admin, c, sub } = await world();
    const sources = await count(t, 'fh.source');
    ok(await asChild(c));
    ok(await c.patch('/api/me', { givenName: 'Rowan', familyName: 'Thorne', birthSurname: '' }));
    expect(await personOf(c, 'rowan-linden')).toMatchObject({ name: 'Rowan Thorne', birthSurname: 'Linden', unconfirmed: 'self' });
    expect(await count(t, 'fh.source')).toBe(sources + 1);
    ok(await link(admin, sub, say('rowan-linden').no));
    expect(await count(t, "fh.person WHERE id = 'rowan-linden'")).toBe(0);
    expect(await count(t, 'fh.source')).toBe(sources);
    expect(await count(t, "fh.alternate_fact WHERE subject_id = 'rowan-linden'")).toBe(0);
  });

  it('the parent they named stays while somebody else hangs on them', async () => {
    const { t, admin, c, sub } = await world();
    ok(await asGrandchild(c));
    const sister = await enter(t, 'val@family.test');
    const { choice, parents } = await choose(sister.c, 'grandparent', 'Gus Alder');
    ok(await sister.c.post('/api/setup/relative/join', { choice, name: 'Val Linden', parent: { ref: parents.find((p) => p.name === 'Ned Voss')!.ref } }));
    expect(ok(await link(admin, sub, say('rowan-linden').no)).body.left.gone).toEqual({ parent: { name: 'Ned Voss', stays: true } });
    expect(await personOf(sister.c, 'val-linden')).toMatchObject({ parents: ['ned-voss'] });
    // … and goes with the last who came through them only when it was they who named them
    ok(await link(admin, sister.sub, say('val-linden').no));
    expect(await count(t, "fh.person WHERE id = 'ned-voss'")).toBe(1);
  });

  it('an entry that others were merged into is nobody’s to take out, and carries no mark', async () => {
    const { t, admin, c, sub } = await world();
    ok(await asChild(c));
    ok(await admin.post('/api/admin/people/uma/merge', { into: 'rowan-linden', reason: 'The same person' }));
    expect((await personOf(admin, 'rowan-linden')).unconfirmed).toBeUndefined();
    ok(await link(admin, sub, say('rowan-linden').no));
    expect(await count(t, "fh.person WHERE id = 'rowan-linden'")).toBe(1);
    expect((await personOf(admin, 'rowan-linden')).spouses).toEqual([{ id: 'lee' }]);
  });

  it('the mark outlives the account, and goes when an administrator grades them on their page', async () => {
    const { t, admin, c, sub } = await world();
    ok(await asGrandchild(c));
    ok(await admin.patch('/api/admin/people/ned-voss', { fields: { status: 'confirmed' } }));
    expect(await personOf(admin, 'ned-voss')).toMatchObject({ status: 'confirmed' });
    expect((await personOf(admin, 'ned-voss')).unconfirmed).toBeUndefined();
    ok(await admin.post(`/api/admin/users/${sub}/remove`, { reason: 'Asked to go' }));
    t.app.deps.tree.invalidate();
    expect((await personOf(admin, 'rowan-linden')).unconfirmed).toBe('self');
    ok(await admin.patch('/api/admin/people/rowan-linden', { fields: { status: 'confirmed' } }));
    expect((await personOf(admin, 'rowan-linden')).unconfirmed).toBeUndefined();
  });

  it('a parent somebody else had named is confirmed with whoever came through them', async () => {
    const { t, admin, c } = await world();
    ok(await asGrandchild(c));
    const sister = await enter(t, 'val@family.test');
    const { choice, parents } = await choose(sister.c, 'grandparent', 'Gus Alder');
    ok(await sister.c.post('/api/setup/relative/join', { choice, name: 'Val Linden', parent: { ref: parents.find((p) => p.name === 'Ned Voss')!.ref } }));
    ok(await link(admin, sister.sub, say('val-linden').yes));
    expect((await personOf(admin, 'ned-voss')).unconfirmed).toBeUndefined();
    expect((await personOf(admin, 'rowan-linden')).unconfirmed).toBe('self');
  });

  it('an assistant neither removes such an entry nor decides about it', async () => {
    const { t, admin, c, sub } = await world();
    ok(await asChild(c));
    const { linkAccount } = await import('../src/core/accounts');
    const by = { sub: (await admin.get('/api/me')).body.user.sub as string };
    for (const change of [{ unlink: true as const }, { set: 'uma' }, { confirm: true as const }]) await expect(linkAccount(t.app.deps, by, sub, change, { via: 'assistant' })).rejects.toMatchObject({ code: 'needs_person' });
    expect(await count(t, "fh.person WHERE id = 'rowan-linden'")).toBe(1);
  });

  it('two of these at once end in one consistent state', async () => {
    for (const [a, b] of [['yes', 'no'], ['no', 'no'], ['other', 'no'], ['yes', 'other']] as const) {
      const { t, admin, c, sub } = await world();
      ok(await asGrandchild(c));
      await addTwo(t, c);
      const both = await Promise.all([link(admin, sub, say('rowan-linden')[a]), link(admin, sub, say('rowan-linden')[b])]);
      expect(both.filter((r) => r.status === 200).length, `${a} ${b}`).toBe(1);
      const { person_id: is } = await one(t, 'SELECT person_id FROM fh.account WHERE id = $1', [sub]);
      expect(await count(t, "fh.person WHERE id IN ('rowan-linden', 'ned-voss')"), `${a} ${b}`).toBe(is === 'rowan-linden' ? 2 : 0);
      expect(await count(t, 'fh.event WHERE contributed_by = $1 AND person_id = $2', [sub, is ?? placeOfAccount(sub)])).toBe(1);
    }
  });
});

it('the log says what happened by names of events, words of ours and counts: no person, no name, nothing typed', async () => {
  const { t, admin, c, sub } = await world();
  ok(await search(c, 'parent', 'Nobody Thorne'));
  ok(await asGrandchild(c));
  const lines = t.log.filter((l) => /^(relative_|join_|identity_added)/.test(l.event)).map(({ event, fields }) => ({ event, ...fields }));
  expect(lines).toEqual([
    { event: 'relative_search', relation: 'parent', candidates: 0, matched: 0 },
    { event: 'relative_search', relation: 'grandparent', candidates: 1, matched: 1 },
    { event: 'relative_chosen', relation: 'grandparent', listed: 2 },
    { event: 'identity_added_themselves', relation: 'grandparent', placed: true, parent: 'made' },
  ]);
  ok(await link(admin, sub, say('rowan-linden').no));
  expect(JSON.stringify(t.log.filter((l) => l.event !== 'request' && !/^(admin_|invite_|tree_)/.test(l.event)))).not.toMatch(/linden|voss|gus|thorne|1999/i);
});
