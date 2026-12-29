/**
 * Invites and registration: the only way in.
 *
 * Only an administrator invites; an invite is for one named person, works once and always expires
 * (the admin says after how many days, at most 30). Registration is refused without a valid,
 * unexpired, unused invite, and the account it makes is tied to the invite's person in the same
 * transaction that spends the invite.
 */
import { describe, expect, it } from 'vitest';
import { INVITE_MAX_DAYS, InviteError, createGroupInvite, createInvite, findInvite, generateInviteCode, inviteHash, inviteStatus, inviteUsable, linkOf, listInvites, normalizeInviteCode, revokeInvite } from '../src/core/invites';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, inviteFor, makeApp, signIn, signInAdmin, signUpRelative } from './fixtures';

const DAY = 86400_000;
const register = (t: TestApp, body: Record<string, unknown>, c = new Client(t.app)) => c.post('/api/auth/register', { email: 'bea@family.test', password: PASSWORD, givenName: 'Bea', familyName: 'Alder', ...body });
const accounts = async (t: TestApp) => t.db.query<{ id: string; person_id: string; email: string; status: string }>('SELECT id, person_id, email, status FROM fh.account ORDER BY email');

describe('invite codes', () => {
  it('have one normal form, and are looked up by their hash', async () => {
    expect(normalizeInviteCode(' abcd-efgh 2345 ')).toBe('ABCDEFGH2345');
    expect(generateInviteCode()).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{12}$/);
    const t = makeApp();
    const invite = await createInvite(t.db, { personId: 'bea', expiresDays: 7 }, 'admin-1', t.now());
    const rows = await t.db.query<Record<string, unknown>>('SELECT * FROM fh.invite');
    expect(rows).toHaveLength(1);
    expect(rows[0].code_hash).toBe(inviteHash(invite.code));
    expect(rows[0].id).toBe(inviteHash(invite.code).slice(0, 16));
    // the code is kept beside it, so that an administrator can copy the link again (test/invite-link-again.test.ts)
    expect(rows[0].code).toBe(invite.code);
    expect(await inviteUsable(t.db, invite.code.toLowerCase().replace(/(.{4})/g, '$1-'), t.now())).toBe(true);
  });

  it('always expire: the number of days is required, from 1 to 30, and there is no permanent invite', async () => {
    const t = makeApp();
    for (const expiresDays of [undefined, null, 0, -1, 1.5, '7', 31, 365, Infinity]) {
      await expect(createInvite(t.db, { personId: 'bea', expiresDays }, 'admin-1', t.now()), String(expiresDays)).rejects.toBeInstanceOf(InviteError);
    }
    expect(INVITE_MAX_DAYS).toBe(30);
    const invite = await createInvite(t.db, { personId: 'bea', expiresDays: 30 }, 'admin-1', t.now());
    expect(invite.expiresAt).toBe(Math.floor((t.now() + 30 * DAY) / 1000));
    // the column cannot be empty either
    await expect(t.db.execute("INSERT INTO fh.invite (code_hash, id, person_id, created_by) VALUES ('x', 'y', 'bea', 'admin-1')")).rejects.toThrow();
    expect(await t.db.query('SELECT 1 FROM fh.invite')).toHaveLength(1);
  });

  it('are for a person in the record', async () => {
    const t = makeApp();
    await expect(createInvite(t.db, { expiresDays: 7 }, 'admin-1', t.now())).rejects.toBeInstanceOf(InviteError);
    // the database refuses someone who is not in the record (the route checks first, and says so plainly)
    await expect(createInvite(t.db, { personId: 'nobody', expiresDays: 7 }, 'admin-1', t.now())).rejects.toThrow();
  });

  it('say what became of them: unused, used, expired, revoked', async () => {
    const t = makeApp();
    const a = await createInvite(t.db, { personId: 'bea', expiresDays: 1 }, 'admin-1', t.now());
    const b = await createInvite(t.db, { personId: 'lee', expiresDays: 7 }, 'admin-1', t.now());
    const list = async () => Object.fromEntries((await listInvites(t.db)).map((i) => [i.personId, inviteStatus(i, t.now())]));
    expect(await list()).toEqual({ bea: 'unused', lee: 'unused' });
    await revokeInvite(t.db, b.id, 'admin-1', t.now());
    t.advance(2 * DAY);
    expect(await list()).toEqual({ bea: 'expired', lee: 'revoked' });
    expect(await findInvite(t.db, a.code, t.now())).toBeNull();
    expect(await findInvite(t.db, b.code, t.now())).toBeNull();
    await expect(revokeInvite(t.db, 'ffffffffffffffff', 'admin-1', t.now())).rejects.toMatchObject({ code: 'not_found' });
    // neither has a link to give any more
    expect((await listInvites(t.db)).map((i) => linkOf(i, t.now()))).toEqual([null, null]);
  });
});

describe('only administrators invite', () => {
  it('refuses a member and an anonymous caller on every invite route', async () => {
    const t = makeApp();
    const member = await signUpRelative(t, await inviteFor(t), 'bea@family.test');
    const anonymous = new Client(t.app);
    for (const [who, status] of [[member, 403], [anonymous, 401]] as const) {
      expect((await who.get('/api/admin/invites')).status).toBe(status);
      expect((await who.post('/api/admin/invites', { personId: 'lee', expiresDays: 7 })).status).toBe(status);
      expect((await who.del('/api/admin/invites/0123456789abcdef')).status).toBe(status);
    }
    expect(await t.db.query('SELECT 1 FROM fh.invite WHERE person_id = $1', ['lee'])).toHaveLength(0);
  });

  it('an admin makes one for a named person with an expiry of at most 30 days, sees its code, and can revoke it', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    for (const body of [{ personId: 'lee' }, { personId: 'lee', expiresDays: 0 }, { personId: 'lee', expiresDays: 31 }, { personId: 'lee', expiresDays: 365 }, { personId: 'lee', expiresDays: '7' }, { personId: 'lee', expiresDays: 7, maxUses: 5 }]) {
      const r = await admin.post('/api/admin/invites', body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.body.error).toBe('invalid_input');
    }
    // someone who died, a child, someone who is not in the record
    for (const personId of ['gus', 'kit', 'nobody']) expect((await admin.post('/api/admin/invites', { personId, expiresDays: 7 })).body.error).toBe('invalid_person');
    const made = await admin.post('/api/admin/invites', { personId: 'lee', label: 'By post', expiresDays: 14 });
    expect(made.status).toBe(200);
    expect(made.body.invite).toMatchObject({ personId: 'lee', personName: 'Lee Alder', label: 'By post', status: 'unused', expiresAt: Math.floor((t.now() + 14 * DAY) / 1000) });
    expect(made.body.invite.code).toMatch(/^[A-Z2-9]{12}$/);
    const listed = (await admin.get('/api/admin/invites')).body.invites;
    expect(listed).toHaveLength(1);
    expect(listed[0].code).toBe(made.body.invite.code);
    expect((await admin.del(`/api/admin/invites/${made.body.invite.id}`)).status).toBe(200);
    expect((await admin.get('/api/admin/invites')).body.invites[0]).toMatchObject({ status: 'revoked' });
    expect((await admin.get('/api/admin/invites')).body.invites[0].code).toBeUndefined();
    expect((await register(t, { inviteCode: made.body.invite.code, email: 'lee@family.test' })).body.error).toBe('invite_invalid');
  });
});

describe('registration needs a valid, unexpired, unused invite', () => {
  it('valid: the account is made for the invite\'s person, and the invite is used', async () => {
    const t = makeApp();
    const code = await inviteFor(t, 'bea', 'admin-1');
    const c = new Client(t.app);
    expect((await register(t, { inviteCode: code }, c)).body).toEqual({ next: 'confirm' });
    // the account exists already, tied to the person, but cannot be used before the emailed code
    expect(await accounts(t)).toMatchObject([{ person_id: 'bea', email: 'bea@family.test', status: 'pending' }]);
    expect((await c.post('/api/auth/login', { email: 'bea@family.test', password: PASSWORD })).status).toBe(401);
    const [invite] = await listInvites(t.db);
    expect(inviteStatus(invite, t.now())).toBe('used');
    expect(invite.usedBy).toBe('bea@family.test');
    expect((await c.post('/api/auth/confirm', { email: 'bea@family.test', code: t.auth.lastCode('bea@family.test'), password: PASSWORD })).status).toBe(200);
    expect((await accounts(t))[0].status).toBe('active');
    const signedIn = await signIn(t, c, 'bea@family.test');
    expect(signedIn.body.user).toMatchObject({ personId: 'bea', linkStatus: 'confirmed', isAdmin: false });
  });

  it('refuses without a code, with a wrong one, and with one that names nobody', async () => {
    const t = makeApp();
    await inviteFor(t);
    for (const inviteCode of [undefined, '', 'NOTACODE1234', 'short', 12345]) {
      const r = await register(t, { inviteCode });
      expect(r.status, String(inviteCode)).toBe(400);
      expect(r.body.error).toBe('invite_invalid');
    }
    expect(await accounts(t)).toEqual([]);
    expect(await t.auth.listUsers()).toEqual([]);
  });

  it('refuses an expired invite', async () => {
    const t = makeApp();
    const code = await inviteFor(t, 'bea', 'admin-1', 1);
    t.advance(DAY + 1000);
    expect((await register(t, { inviteCode: code })).body.error).toBe('invite_invalid');
    expect(await accounts(t)).toEqual([]);
    expect(await t.auth.listUsers()).toEqual([]);
  });

  it('refuses a used invite: it admits one registration', async () => {
    const t = makeApp();
    const code = await inviteFor(t);
    await signUpRelative(t, code, 'bea@family.test');
    const second = await register(t, { inviteCode: code, email: 'thief@family.test' });
    expect(second.status).toBe(400);
    expect(second.body.error).toBe('invite_invalid');
    expect((await accounts(t)).map((a) => a.email)).toEqual(['bea@family.test']);
    expect((await t.auth.listUsers()).map((u) => u.email)).toEqual(['bea@family.test']);
  });

  it('refuses a revoked invite', async () => {
    const t = makeApp();
    const invite = await createInvite(t.db, { personId: 'bea', expiresDays: 7 }, 'admin-1', t.now());
    await revokeInvite(t.db, invite.id, 'admin-1', t.now());
    expect((await register(t, { inviteCode: invite.code })).body.error).toBe('invite_invalid');
    expect(await accounts(t)).toEqual([]);
  });

  it('wrong person: whoever holds an invite becomes its person and nobody else, and a person has one account', async () => {
    const t = makeApp();
    // an invite for lee cannot make an account for anyone but lee, whatever the form says
    const forLee = await inviteFor(t, 'lee');
    await register(t, { inviteCode: forLee, email: 'someone@family.test', personId: 'bea' });
    expect(await accounts(t)).toMatchObject([{ person_id: 'lee', email: 'someone@family.test' }]);
    // a second invite for the same person admits nobody once that person has an account
    const again = await inviteFor(t, 'lee');
    expect((await register(t, { inviteCode: again, email: 'other@family.test' })).body.error).toBe('invite_invalid');
    expect(await accounts(t)).toHaveLength(1);
    // and an admin cannot make one for them from the page
    const admin = await signInAdmin(t);
    expect((await admin.post('/api/admin/invites', { personId: 'lee', expiresDays: 7 })).body.error).toBe('has_account');
  });

  it('concurrent: two registrations with one invite, exactly one succeeds', async () => {
    const t = makeApp();
    const code = await inviteFor(t);
    const [a, b] = await Promise.all([register(t, { inviteCode: code, email: 'first@family.test' }), register(t, { inviteCode: code, email: 'second@family.test' })]);
    expect([a.status, b.status].sort()).toEqual([200, 400]);
    const rows = await accounts(t);
    expect(rows).toHaveLength(1);
    expect(rows[0].person_id).toBe('bea');
    // the loser's identity was withdrawn again: one user exists, the one with the account
    const users = await t.auth.listUsers();
    expect(users.map((u) => u.email)).toEqual([rows[0].email]);
    expect(users[0].sub).toBe(rows[0].id);
    const [invite] = await listInvites(t.db);
    expect(invite.usedBy).toBe(rows[0].email);
  });

  it('the same person may start over with their invite until they have entered their code; nobody else may', async () => {
    const t = makeApp();
    const code = await inviteFor(t);
    const first = new Client(t.app);
    await register(t, { inviteCode: code }, first);
    const firstCode = t.auth.lastCode('bea@family.test');
    // another browser, same email, same invite: a fresh code, the same account
    const second = new Client(t.app);
    expect((await register(t, { inviteCode: code }, second)).status).toBe(200);
    expect(t.auth.lastCode('bea@family.test')).not.toBe(firstCode);
    expect(await accounts(t)).toHaveLength(1);
    expect((await register(t, { inviteCode: code, email: 'thief@family.test' })).body.error).toBe('invite_invalid');
    // the earlier browser's confirmation no longer counts; the newer one's does
    expect((await first.post('/api/auth/confirm', { email: 'bea@family.test', code: t.auth.lastCode('bea@family.test'), password: PASSWORD })).status).toBe(400);
    expect((await second.post('/api/auth/confirm', { email: 'bea@family.test', code: t.auth.lastCode('bea@family.test'), password: PASSWORD })).status).toBe(200);
    // confirmed: the invite is spent for good, for them too
    expect((await register(t, { inviteCode: code })).body.error).toBe('invite_invalid');
  });

  it('nobody else can register over an address that is still waiting, whatever invite they hold', async () => {
    const t = makeApp();
    await signInAdmin(t);
    const other = await createGroupInvite(t.db, { label: 'Alder cousins', expiresDays: 5, maxUses: 9 }, 'admin-1', t.now());
    // a user an administrator made in the user pool, who has not signed in yet
    const made = t.auth.adminCreateUser({ email: 'gus@family.test', temporaryPassword: 'Temp-Pass-123', admin: true, personId: 'lee' });
    const stranger = new Client(t.app);
    expect((await register(t, { inviteCode: other.code, email: 'gus@family.test' }, stranger)).body).toEqual({ next: 'confirm' });
    expect(await t.auth.getUser(made.sub)).toMatchObject({ isAdmin: true, personId: 'lee' });
    expect((await new Client(t.app).post('/api/auth/login', { email: 'gus@family.test', password: 'Temp-Pass-123' })).body.next).toBe('password');

    // a relative between registering and entering their code
    const code = await inviteFor(t, 'bea');
    const bea = new Client(t.app);
    await register(t, { inviteCode: code }, bea);
    const [before, sent] = [await accounts(t), t.auth.lastCode('bea@family.test')];
    for (const inviteCode of [other.code, await inviteFor(t, 'uma')]) expect((await register(t, { inviteCode }, stranger)).body).toEqual({ next: 'confirm' });
    expect(await accounts(t)).toEqual(before);
    expect(t.auth.lastCode('bea@family.test')).toBe(sent);
    // the stranger's invites are not spent, and their browser cannot finish the registration
    expect((await listInvites(t.db)).map((i) => inviteStatus(i, t.now())).sort()).toEqual(['open', 'unused', 'used']);
    expect((await stranger.post('/api/auth/confirm', { email: 'bea@family.test', code: sent, password: PASSWORD })).status).toBe(400);
    expect((await bea.post('/api/auth/confirm', { email: 'bea@family.test', code: sent, password: PASSWORD })).status).toBe(200);
  });

  it('one\'s own half-finished registration can be started again under another invite, and so can one whose code has run out', async () => {
    const t = makeApp();
    const [first, second, third] = [await inviteFor(t, 'bea'), await inviteFor(t, 'uma'), await inviteFor(t, 'lee')];
    const c = new Client(t.app);
    await register(t, { inviteCode: first }, c);
    // the same browser: the new invite's person, and the first invite is free again
    await register(t, { inviteCode: second }, c);
    expect(await accounts(t)).toMatchObject([{ person_id: 'uma', email: 'bea@family.test', status: 'pending' }]);
    expect(await inviteUsable(t.db, first, t.now())).toBe(true);
    // another browser: not while the code works, and only once it has run out
    const later = new Client(t.app);
    t.advance(DAY - 60_000);
    await register(t, { inviteCode: third }, later);
    expect(await accounts(t)).toMatchObject([{ person_id: 'uma' }]);
    t.advance(120_000);
    await register(t, { inviteCode: third }, later);
    expect(await accounts(t)).toMatchObject([{ person_id: 'lee', status: 'pending' }]);
    expect((await later.post('/api/auth/confirm', { email: 'bea@family.test', code: t.auth.lastCode('bea@family.test'), password: PASSWORD })).status).toBe(200);
  });

  it('a new code is sent only to the browser that registered, five times a day, with one answer for everyone', async () => {
    const t = makeApp();
    await signInAdmin(t);
    t.auth.adminCreateUser({ email: 'gus@family.test', temporaryPassword: 'Temp-Pass-123' });
    const c = new Client(t.app);
    await register(t, { inviteCode: await inviteFor(t) }, c);
    const code = () => t.auth.lastCode('bea@family.test');
    const resend = (who: Client, email = 'bea@family.test') => who.post('/api/auth/resend', { email });
    const first = code();
    // no cookie, and the cookie of another registration
    for (const who of [new Client(t.app), c]) for (const email of ['bea@family.test', 'gus@family.test']) if (who !== c || email !== 'bea@family.test') expect((await resend(who, email)).body).toEqual({ ok: true });
    expect(code()).toBe(first);
    expect((await new Client(t.app).post('/api/auth/login', { email: 'gus@family.test', password: 'Temp-Pass-123' })).status).toBe(200);
    const sent = new Set([first]);
    for (let i = 0; i < 8; i++) {
      expect((await resend(c)).body).toEqual({ ok: true });
      sent.add(code());
    }
    expect(sent.size).toBe(6);
    // the newest one still works
    expect((await c.post('/api/auth/confirm', { email: 'bea@family.test', code: code(), password: PASSWORD })).status).toBe(200);
  });

  it('the password is set with the emailed code, and a weak one is refused at either step', async () => {
    const t = makeApp();
    const code = await inviteFor(t);
    const c = new Client(t.app);
    expect((await register(t, { inviteCode: code, password: 'short' }, c)).body.error).toBe('weak_password');
    expect(await accounts(t)).toEqual([]);
    // registering without a password is fine: it is chosen with the code
    expect((await register(t, { inviteCode: code, password: undefined }, c)).status).toBe(200);
    const emailed = t.auth.lastCode('bea@family.test') as string;
    expect((await c.post('/api/auth/confirm', { email: 'bea@family.test', code: emailed })).body.error).toBe('weak_password');
    expect((await c.post('/api/auth/confirm', { email: 'bea@family.test', code: emailed, password: 'alllowercase1' })).body.error).toBe('weak_password');
    expect((await c.post('/api/auth/confirm', { email: 'bea@family.test', code: 'WRONGcode123', password: PASSWORD })).body.error).toBe('invalid_code');
    expect((await c.post('/api/auth/confirm', { email: 'bea@family.test', code: emailed, password: PASSWORD })).status).toBe(200);
    expect((await signIn(t, c, 'bea@family.test')).status).toBe(200);
  });

  it('there is no other way in for a member: self sign-up is off, and only an administrator makes an account in the user pool', async () => {
    const t = makeApp();
    // nothing in the API creates a user without a valid invite (see above); the provider's own
    // createUser is reachable only from the registration route
    const anon = new Client(t.app);
    for (const [method, path] of [['POST', '/api/auth/signup'], ['POST', '/api/auth/create'], ['POST', '/api/users'], ['POST', '/api/admin/users']] as const) {
      expect([401, 404, 405]).toContain((await anon.send(method, path, { email: 'x@family.test', password: PASSWORD })).status);
    }
    expect(await t.auth.listUsers()).toEqual([]);
    expect(await accounts(t)).toEqual([]);
  });
});
