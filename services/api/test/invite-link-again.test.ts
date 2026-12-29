/**
 * The link of an invite, given again: an administrator who has lost it copies it from the Invites page.
 *
 * The code is kept beside its hash (migration 024) for an invite whose link is passed on by hand, and the
 * administrators' list carries it for as long as the invite can still admit someone: `unused`, or `open` with a
 * place left. Never once it is used, full, expired or revoked (revoking wipes it), never for an invite the site
 * emailed, never for a member, and never in the logs. What an assistant is told: test/mcp-admin.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { createGroupInvite, createInvite, findInvite, linkOf, listInvites, renewCode } from '../src/core/invites';
import type { TestApp } from './fixtures';
import { ADMIN_EMAIL, Client, PASSWORD, inviteFor, makeApp, signIn, signInAdmin, signUpRelative } from './fixtures';

const DAY = 86400_000;
type Listed = { id: string; status: string; code?: string };
const listed = async (admin: Client): Promise<Listed[]> => (await admin.get('/api/admin/invites')).body.invites;
const one = async (admin: Client, id: string): Promise<Listed> => (await listed(admin)).find((i) => i.id === id) as Listed;
const kept = async (t: TestApp, table: 'invite' | 'group_invite', id: string) => (await t.db.query<{ code: string | null }>(`SELECT code FROM fh.${table} WHERE id = $1`, [id]))[0].code;

describe('an invite for one person', () => {
  it('has its link in the list until it is used', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const made = (await admin.post('/api/admin/invites', { personId: 'lee', expiresDays: 7 })).body.invite;
    expect(await one(admin, made.id)).toMatchObject({ status: 'unused', code: made.code });
    // read again and again: it is the same link, and it still works
    expect((await one(admin, made.id)).code).toBe(made.code);
    await signUpRelative(t, made.code, 'lee@family.test', 'Lee', 'Alder');
    const after = await one(admin, made.id);
    expect(after.status).toBe('used');
    expect(after.code).toBeUndefined();
    expect(JSON.stringify(t.log)).not.toContain(made.code);
  });

  it('has none once it has run out, and none once it is revoked: the code is wiped', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const a = (await admin.post('/api/admin/invites', { personId: 'lee', expiresDays: 1 })).body.invite;
    const b = (await admin.post('/api/admin/invites', { personId: 'fay', expiresDays: 7 })).body.invite;
    expect((await admin.del(`/api/admin/invites/${b.id}`)).status).toBe(200);
    expect(await one(admin, b.id)).toMatchObject({ status: 'revoked' });
    expect((await one(admin, b.id)).code).toBeUndefined();
    expect(await kept(t, 'invite', b.id)).toBeNull();
    t.advance(DAY + 60_000);
    // (the code of one that ran out is still in its row, and is given to nobody)
    const late = (await listInvites(t.db)).find((i) => i.id === a.id);
    expect(late?.code).toBe(a.code);
    expect(late && linkOf(late, t.now())).toBeNull();
    const seen = (await signIn(t, admin, ADMIN_EMAIL), await admin.get('/api/admin/invites'));
    expect(seen.status).toBe(200);
    expect(seen.body.invites.find((i: Listed) => i.id === a.id)).toMatchObject({ status: 'expired' });
    expect(JSON.stringify(seen.body)).not.toContain(a.code);
  });

  it('that the site emailed has none: its code is kept nowhere', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const sent = await createInvite(t.db, { personId: 'lee', expiresDays: 7, email: 'lee@family.test' }, 'fixture-admin', t.now());
    expect(await kept(t, 'invite', sent.id)).toBeNull();
    expect((await listInvites(t.db)).map((i) => linkOf(i, t.now()))).toEqual([null]);
    expect((await one(admin, sent.id)).code).toBeUndefined();
    expect(JSON.stringify((await admin.get('/api/admin/invites')).body)).not.toContain(sent.code);
  });

  it('made before codes were kept has none, and goes on working', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const old = await createInvite(t.db, { personId: 'lee', expiresDays: 7 }, 'fixture-admin', t.now());
    await t.db.execute('UPDATE fh.invite SET code = NULL WHERE id = $1', [old.id]);
    expect(await one(admin, old.id)).toMatchObject({ status: 'unused' });
    expect((await one(admin, old.id)).code).toBeUndefined();
    expect(await findInvite(t.db, old.code, t.now())).not.toBeNull();
  });

  it('given a new code keeps the new one, and the old link stops', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const first = await createInvite(t.db, { personId: 'lee', expiresDays: 7 }, 'fixture-admin', t.now());
    const again = await renewCode(t.db, first.id, t.now());
    expect(again?.code).toMatch(/^[A-Z2-9]{12}$/);
    expect(again?.code).not.toBe(first.code);
    expect((await one(admin, first.id)).code).toBe(again?.code);
    expect(await findInvite(t.db, first.code, t.now())).toBeNull();
    expect(await findInvite(t.db, again?.code as string, t.now())).not.toBeNull();
  });
});

describe('a group invite', () => {
  const register = (t: TestApp, code: string, email: string) => new Client(t.app).post('/api/auth/register', { email, password: PASSWORD, givenName: 'Cous', familyName: 'In', inviteCode: code });

  it('has its link in the list while it has a place left, and not once it is full', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const made = (await admin.post('/api/admin/invites', { kind: 'group', label: 'Alder cousins', expiresDays: 7, maxUses: 2 })).body.invite;
    expect(await one(admin, made.id)).toMatchObject({ status: 'open', code: made.code });
    expect((await register(t, made.code, 'a@family.test')).body).toEqual({ next: 'confirm' });
    // one has joined, and the link is still the one to give the next
    expect(await one(admin, made.id)).toMatchObject({ status: 'open', code: made.code });
    expect((await register(t, made.code, 'b@family.test')).body).toEqual({ next: 'confirm' });
    const full = await one(admin, made.id);
    expect(full.status).toBe('full');
    expect(full.code).toBeUndefined();
  });

  it('has none once it has run out or is revoked: the code is wiped', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const a = await createGroupInvite(t.db, { label: 'Alder cousins', expiresDays: 1 }, 'fixture-admin', t.now());
    const b = await createGroupInvite(t.db, { label: 'Voss cousins', expiresDays: 7 }, 'fixture-admin', t.now());
    expect((await one(admin, b.id)).code).toBe(b.code);
    expect((await admin.del(`/api/admin/invites/${b.id}`)).status).toBe(200);
    expect((await one(admin, b.id)).code).toBeUndefined();
    expect(await kept(t, 'group_invite', b.id)).toBeNull();
    t.advance(DAY + 60_000);
    // (the code of one that ran out is still in its row, and is given to nobody)
    const late = (await listInvites(t.db)).find((i) => i.id === a.id);
    expect(late?.code).toBe(a.code);
    expect(late && linkOf(late, t.now())).toBeNull();
    const seen = (await signIn(t, admin, ADMIN_EMAIL), await admin.get('/api/admin/invites'));
    expect(seen.status).toBe(200);
    expect(seen.body.invites.find((i: Listed) => i.id === a.id)).toMatchObject({ status: 'expired' });
    expect(JSON.stringify(seen.body)).not.toContain(a.code);
  });
});

describe('who is given it', () => {
  it('an administrator on the site, and nobody else', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const made = (await admin.post('/api/admin/invites', { kind: 'group', label: 'Alder cousins', expiresDays: 7 })).body.invite;
    const member = await signUpRelative(t, await inviteFor(t, 'fay'), 'fay@family.test');
    const refused = await member.get('/api/admin/invites');
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).not.toContain(made.code);
    expect((await new Client(t.app).get('/api/admin/invites')).status).toBe(401);
    // and no log line has it
    await listed(admin);
    expect(JSON.stringify(t.log)).not.toContain(made.code);
  });
});
