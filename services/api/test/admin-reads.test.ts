/**
 * What the admin pages read by id (core/admin-reads.ts), and that an administrator who is linked to nobody in the
 * tree, and so has no member route, can read everything those pages show.
 */
import { describe, expect, it } from 'vitest';
import { ADMIN_NAMES_MAX } from '../src/core/admin-reads';
import type { TestApp } from './fixtures';
import { Client, inviteFor, makeApp, seedAccount, signIn, signInAdmin, signUpRelative } from './fixtures';

async function world() {
  const t = makeApp({ extras: true, memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const member = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  return { t, admin, member };
}
/** An administrator who is linked to nobody: their own account, unlinked by another administrator. */
async function unlinkedAdmin(t: TestApp, admin: Client): Promise<Client> {
  const email = 'second@family.test';
  await seedAccount(t, { email, personId: 'kit', admin: true, givenName: 'Sec', familyName: 'Ond' });
  const c = new Client(t.app);
  await signIn(t, c, email);
  const sub = (await c.get('/api/me')).body.user.sub as string;
  expect((await admin.post(`/api/admin/users/${sub}/link`, { unlink: true })).status).toBe(200);
  await c.post('/api/auth/refresh');
  await signIn(t, c, email);
  expect((await c.get('/api/me')).body.user).toMatchObject({ isAdmin: true, unlinked: true, settled: false });
  return c;
}
const hide = async (c: Client, body: object) => expect((await c.post('/api/admin/hide', { reason: 'x', ...body })).status).toBe(200);

describe('names by id', () => {
  it('names people as members see them, the hidden ones by name alone, and leaves out whoever is not there', async () => {
    const { admin } = await world();
    const all = (await admin.get('/api/admin/names?people=gus,nil,nobody-here&pictures=m-gus,no-such')).body;
    expect(all.people).toEqual([expect.objectContaining({ id: 'gus', name: 'Gus Alder', hidden: false, years: expect.any(String), born: { d: expect.any(String) } }), expect.objectContaining({ id: 'nil', hidden: false })]);
    expect(all.pictures).toEqual([{ id: 'm-gus', caption: 'Gus with his hives', hidden: false }]);
    expect(all.branches).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'alder', label: expect.any(String) })]));
    await hide(admin, { kind: 'person', id: 'gus' });
    await hide(admin, { kind: 'media', id: 'm-gus' });
    const after = (await admin.get('/api/admin/names?people=gus&pictures=m-gus')).body;
    expect(after.people).toEqual([{ id: 'gus', name: 'Gus Alder', hidden: true }]);
    expect(after.pictures).toEqual([{ id: 'm-gus', caption: 'Gus with his hives', hidden: true }]);
    expect((await admin.post('/api/admin/remove', { kind: 'person', id: 'gus', reason: 'Asked' })).status).toBe(200);
    expect((await admin.get('/api/admin/names?people=gus')).body.people).toEqual([]);
  });

  it('takes a hundred of each at a time', async () => {
    const { admin } = await world();
    const many = Array.from({ length: ADMIN_NAMES_MAX + 1 }, (_, i) => `p${i}`).join(',');
    expect((await admin.get(`/api/admin/names?people=${many}`)).status).toBe(400);
    expect((await admin.get(`/api/admin/names?pictures=${many}`)).status).toBe(400);
  });
});

describe('the invite form reads the side the record holds', () => {
  it('the administrators’ person route gives the stored side and line, hidden from members or not', async () => {
    const { admin } = await world();
    const person = async () => (await admin.get('/api/admin/people/gus')).body.person;
    const before = await person();
    expect(before.side).toBeDefined();
    expect(before.group).toBeDefined();
    await hide(admin, { kind: 'field', id: 'gus', field: 'side' });
    expect(await person()).toMatchObject({ side: before.side, group: before.group });
  });
});

describe('an administrator linked to nobody', () => {
  it('reads everything the admin pages show, by the administrators’ routes', async () => {
    const { t, admin, member } = await world();
    expect((await member.post('/api/people/gus/profile/changes', { op: { op: 'life-add', item: { type: 'home', place: 'Harwell', fromYear: 1960, toYear: 1970 } }, sources: [{ kind: 'self', note: 'I was there' }] })).status).toBeLessThan(300);
    const c = await unlinkedAdmin(t, admin);
    for (const url of ['/api/admin/suggestions?status=pending', '/api/admin/suggestions?status=approved', '/api/admin/actions/proposals?status=pending', '/api/admin/review/sets?state=waiting', '/api/admin/contributions?status=pending', '/api/admin/notices', '/api/admin/invites', '/api/admin/users', '/api/admin/users/unlinked', '/api/admin/identity', '/api/admin/people?q=gus', '/api/admin/people/gus', '/api/admin/hidden', '/api/admin/changes', '/api/admin/links/unsourced', '/api/admin/source-copies',
      '/api/admin/names?people=gus', '/api/admin/pictures?q=hives&limit=12', '/api/admin/pictures?ids=m-gus', '/api/admin/sources?q=&limit=20', '/api/admin/sources/1']) {
      expect((await c.get(url)).status, url).toBe(200);
    }
    // the member routes stay shut
    for (const url of ['/api/people?ids=gus', '/api/pictures?all=1&q=hives', '/api/sources', '/api/sources/1', '/api/meta', '/api/places/known']) expect((await c.get(url)).status, url).toBe(403);
    // a set can be read before it is decided
    const [set] = (await c.get('/api/admin/review/sets?state=waiting')).body.sets;
    expect((await c.get(`/api/review/sets/${set.ref}`)).status).toBe(403);
    const read = await c.get(`/api/admin/review/sets/${set.ref}`);
    expect(read.status).toBe(200);
    expect(read.body.items).toHaveLength(1);
    expect((await admin.get(`/api/admin/review/sets/${set.ref}`)).body).toEqual((await admin.get(`/api/review/sets/${set.ref}`)).body);
    expect((await c.get('/api/admin/review/sets/no-such')).status).toBe(404);
    expect((await c.get('/api/admin/sources/999999')).status).toBe(404);
  });

  it('is given the same pictures and sources as a member’s routes give', async () => {
    const { admin } = await world();
    for (const [mine, theirs] of [['/api/admin/sources/1', '/api/sources/1'], ['/api/admin/sources?q=census&limit=20', '/api/sources?q=census&limit=20']]) {
      const a = (await admin.get(mine)).body, b = (await admin.get(theirs)).body;
      if (a.sources) expect(a).toEqual(b);
      else expect([a.source.n, a.citedCount, a.files]).toEqual([b.source.n, b.citedCount, b.files]);
    }
    const found = (await admin.get('/api/admin/pictures?q=hives&limit=12')).body;
    expect(found.pictures.map((m: { id: string }) => m.id)).toEqual((await admin.get('/api/pictures?all=1&q=hives&limit=12')).body.pictures.map((m: { id: string }) => m.id));
    await hide(admin, { kind: 'media', id: 'm-gus' });
    expect((await admin.get('/api/admin/pictures?ids=m-gus')).body.pictures).toEqual([]);
  });
});
