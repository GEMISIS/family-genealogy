/**
 * Group invites: one link for several relatives, up to a number of places, always expiring.
 *
 * What limits a link that can be passed on is its places and its expiry: an account made with one is tied to nobody, and
 * its member is let in as the person they say they are (test/claims.test.ts). Person invites: test/invites.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { GROUP_DEFAULT_USES, createGroupInvite, findInvite, inviteStatus, listInvites, normalizeInviteCode, revokeInvite } from '../src/core/invites';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

const DAY = 86400_000;
const BAD = { error: 'invite_invalid', message: 'That invite code is not valid or has expired. If you have begun to register already, finish in the browser you began in.' };

const group = async (t: TestApp, maxUses = 3, expiresDays = 7) => createGroupInvite(t.db, { label: 'Alder cousins', expiresDays, maxUses }, 'fixture-admin', t.now());
const register = (t: TestApp, code: string, email: string, c = new Client(t.app)) => c.post('/api/auth/register', { email, password: PASSWORD, givenName: 'Cous', familyName: 'In', inviteCode: code });

const accounts = async (t: TestApp) => t.db.query<{ id: string; person_id: string | null; email: string; status: string }>('SELECT id, person_id, email, status FROM fh.account ORDER BY email');
const uses = async (t: TestApp, id: string) => Number((await t.db.query<{ uses: number }>('SELECT uses FROM fh.group_invite WHERE id = $1', [id]))[0].uses);

describe('group invites: made by an administrator only, always expiring, with a number of places', () => {
  it('an admin makes one with a name, an expiry of at most 30 days and at most 50 places (10 unless said); a member cannot', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    for (const body of [
      { kind: 'group', expiresDays: 7 }, // no name
      { kind: 'group', label: 'Alder cousins' }, // no expiry: nothing is permanent
      { kind: 'group', label: 'Alder cousins', expiresDays: 31 },
      { kind: 'group', label: 'Alder cousins', expiresDays: 7, maxUses: 0 },
      { kind: 'group', label: 'Alder cousins', expiresDays: 7, maxUses: 51 },
      { kind: 'group', label: 'Alder cousins', expiresDays: 7, maxUses: 2.5 },
      { kind: 'group', label: 'Alder cousins', expiresDays: 7, personId: 'lee' },
      { kind: 'crowd', label: 'Alder cousins', expiresDays: 7 },
    ]) {
      const r = await admin.post('/api/admin/invites', body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.body.error).toBe('invalid_input');
    }
    const made = await admin.post('/api/admin/invites', { kind: 'group', label: 'Alder cousins', expiresDays: 14 });
    expect(made.status).toBe(200);
    expect(made.body.invite).toMatchObject({ kind: 'group', personId: null, label: 'Alder cousins', status: 'open', maxUses: GROUP_DEFAULT_USES, uses: 0, joined: [], expiresAt: Math.floor((t.now() + 14 * DAY) / 1000) });
    expect(made.body.invite.code).toMatch(/^[A-Z2-9]{12}$/);
    // the code is kept beside its hash, and the administrators' list gives it again while the link works (test/invite-link-again.test.ts)
    expect((await t.db.query('SELECT code FROM fh.group_invite'))[0].code).toBe(made.body.invite.code);
    expect((await admin.get('/api/admin/invites')).body.invites[0].code).toBe(made.body.invite.code);
    // a person invite still takes no places
    expect((await admin.post('/api/admin/invites', { personId: 'lee', expiresDays: 7, maxUses: 5 })).body.error).toBe('invalid_input');
    expect((await admin.post('/api/admin/invites', { kind: 'person', personId: 'lee', expiresDays: 7 })).status).toBe(200);

    const member = await signUpRelative(t, await inviteFor(t, 'fay'), 'fay@family.test');
    expect((await member.post('/api/admin/invites', { kind: 'group', label: 'x', expiresDays: 7 })).status).toBe(403);
    expect((await new Client(t.app).post('/api/admin/invites', { kind: 'group', label: 'x', expiresDays: 7 })).status).toBe(401);
    expect((await member.del(`/api/admin/invites/${made.body.invite.id}`)).status).toBe(403);
  });

  it('a pasted link is read as its code, both forms', () => {
    expect(normalizeInviteCode('https://family.test/invite#abcd2345efgh')).toBe('ABCD2345EFGH');
    expect(normalizeInviteCode('https://family.test/#register-ABCD2345EFGH')).toBe('ABCD2345EFGH');
    expect(normalizeInviteCode(' abcd-efgh 2345 ')).toBe('ABCDEFGH2345');
  });
});

describe('registering with a group invite', () => {
  it('admits several people up to its limit and no more; each account is tied to nobody', async () => {
    const t = makeApp();
    const invite = await group(t, 3);
    for (const who of ['a', 'b', 'c']) expect((await register(t, invite.code, `${who}@family.test`)).body).toEqual({ next: 'confirm' });
    const fourth = await register(t, invite.code, 'd@family.test');
    expect(fourth.status).toBe(400);
    expect(fourth.body).toEqual(BAD);
    expect((await accounts(t)).map((a) => [a.email, a.person_id, a.status])).toEqual([
      ['a@family.test', null, 'unlinked'],
      ['b@family.test', null, 'unlinked'],
      ['c@family.test', null, 'unlinked'],
    ]);
    expect((await t.auth.listUsers()).map((u) => u.email).sort()).toEqual(['a@family.test', 'b@family.test', 'c@family.test']);
    expect(await uses(t, invite.id)).toBe(3);
    const [listed] = await listInvites(t.db);
    expect(inviteStatus(listed, t.now())).toBe('full');
    expect(listed.joined?.map((j) => j.email).sort()).toEqual(['a@family.test', 'b@family.test', 'c@family.test']);
  });

  it('two racing for the last place: exactly one gets it, and the loser leaves nothing behind', async () => {
    const t = makeApp();
    const invite = await group(t, 2);
    await register(t, invite.code, 'first@family.test');
    const [x, y] = await Promise.all([register(t, invite.code, 'racer1@family.test'), register(t, invite.code, 'racer2@family.test')]);
    expect([x.status, y.status].sort()).toEqual([200, 400]);
    expect(await uses(t, invite.id)).toBe(2);
    expect(await accounts(t)).toHaveLength(2);
    expect((await t.auth.listUsers()).map((u) => u.email).sort()).toEqual((await accounts(t)).map((a) => a.email).sort());
    expect((await t.db.query('SELECT 1 FROM fh.invite_use')).length).toBe(2);
    // the database holds the count to its limit as well
    await expect(t.db.execute('UPDATE fh.group_invite SET uses = 3 WHERE id = $1', [invite.id])).rejects.toThrow();
  });

  it('stops at its expiry and when revoked, with the one answer every failure gives', async () => {
    const t = makeApp();
    const short = await group(t, 5, 1);
    const revoked = await group(t, 5, 7);
    const full = await group(t, 1, 7);
    await register(t, full.code, 'only@family.test');
    await revokeInvite(t.db, revoked.id, 'fixture-admin', t.now());
    expect((await register(t, revoked.code, 'r@family.test')).body).toEqual(BAD);
    t.advance(DAY + 1000);
    expect((await register(t, short.code, 's@family.test')).body).toEqual(BAD);
    expect(await findInvite(t.db, short.code, t.now())).toBeNull();
    // never existed, full, expired, revoked: one answer, word for word
    for (const code of ['ABCDEFGH2345', full.code, short.code, revoked.code]) {
      const r = await register(t, code, 'n@family.test');
      expect(r.status).toBe(400);
      expect(r.body).toEqual(BAD);
    }
    expect((await accounts(t)).map((a) => a.email)).toEqual(['only@family.test']);
    const statuses = Object.fromEntries((await listInvites(t.db)).map((i) => [i.id, inviteStatus(i, t.now())]));
    expect(statuses).toEqual({ [short.id]: 'expired', [revoked.id]: 'revoked', [full.id]: 'full' });
    // the accounts already made with a revoked link stay
    const open = await group(t, 5, 7);
    await register(t, open.code, 'kept@family.test');
    const admin = await signInAdmin(t);
    expect((await admin.del(`/api/admin/invites/${open.id}`)).status).toBe(200);
    expect((await admin.del(`/api/admin/invites/${open.id}`)).status).toBe(200); // twice changes nothing
    expect((await accounts(t)).map((a) => a.email)).toContain('kept@family.test');
    expect((await register(t, open.code, 'late@family.test')).body).toEqual(BAD);
  });

  it('an email that already has an account takes no place and is told nothing', async () => {
    const t = makeApp();
    await signUpRelative(t, await inviteFor(t, 'fay'), 'fay@family.test');
    const invite = await group(t, 2);
    expect((await register(t, invite.code, 'fay@family.test')).body).toEqual({ next: 'confirm' });
    expect(await uses(t, invite.id)).toBe(0);
    expect((await accounts(t)).map((a) => a.email)).toEqual(['fay@family.test']);
  });

  it('starting over before the emailed code gives the place back first; a full link still lets that same person start over', async () => {
    const t = makeApp();
    const invite = await group(t, 1);
    const first = new Client(t.app);
    await register(t, invite.code, 'cous@family.test', first);
    const firstCode = t.auth.lastCode('cous@family.test');
    // the link is full, but this is the same browser finishing its own registration (another one is any stranger with the link)
    expect((await register(t, invite.code, 'cous@family.test')).body).toEqual(BAD);
    expect(t.auth.lastCode('cous@family.test')).toBe(firstCode);
    expect((await register(t, invite.code, 'cous@family.test', first)).status).toBe(200);
    expect(t.auth.lastCode('cous@family.test')).not.toBe(firstCode);
    expect(await uses(t, invite.id)).toBe(1);
    expect(await accounts(t)).toHaveLength(1);
    expect((await register(t, invite.code, 'thief@family.test')).body).toEqual(BAD);
    expect((await first.post('/api/auth/confirm', { email: 'cous@family.test', code: t.auth.lastCode('cous@family.test'), password: PASSWORD })).status).toBe(200);
    expect((await t.db.query<{ confirmed_at: unknown }>('SELECT confirmed_at FROM fh.invite_use'))[0].confirmed_at).not.toBeNull();
    // finished: nobody, the same address included, gets anything more out of a full link
    expect((await register(t, invite.code, 'cous@family.test')).body).toEqual(BAD);
  });
});
