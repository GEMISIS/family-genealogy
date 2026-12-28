/**
 * Invitations the site emails (core/invitations.ts): from the administrator's form to the relative signed in as themselves, and
 * every rule that keeps such a link from being anybody else's way in.
 */
import { describe, expect, it } from 'vitest';
import { INVITATIONS_PER_ADDRESS, INVITATIONS_PER_DAY } from '../src/core/invitations';
import { createGroupInvite } from '../src/core/invites';
import { renderInvitation } from '../src/core/notices';
import type { MailMessage } from '../src/ports';
import type { Reply } from './fixtures';
import { Client, ORIGIN, PASSWORD, inviteFor, lendRights, makeApp, seedAccount, signIn, signInAdmin } from './fixtures';

const DAY = 86400_000;
const EMAIL = 'bea@example.org';
const session = (r: Reply) => r.setCookies.some((s) => /^fh_(id|rt)=[^;]/.test(s));
const codeIn = (m: MailMessage) => /\/invite#([A-Z2-9]+)/.exec(m.text)![1];

async function world(opts: Parameters<typeof makeApp>[0] = {}) {
  const t = makeApp(opts);
  const admin = await signInAdmin(t);
  const invite = (body: Record<string, unknown> = {}) => admin.post('/api/admin/invites/email', { personId: 'bea', email: EMAIL, expiresDays: 7, ...body });
  const mails = (to = EMAIL) => t.outbox.filter((m) => m.to === to);
  const newest = (to = EMAIL) => codeIn(mails(to).at(-1)!);
  const open = (code: unknown, c = new Client(t.app)) => c.post('/api/auth/invitation', { code });
  const join = (c: Client, code: unknown, password = PASSWORD) => c.post('/api/auth/join', { code, password });
  const enter = (c: Client, email = EMAIL) => c.post('/api/auth/mfa/code', { code: t.auth.lastCode(email) });
  const list = async () => (await admin.get('/api/admin/invites')).body.invites as Record<string, unknown>[];
  const accounts = () => t.db.query<Record<string, unknown>>("SELECT person_id, email, status, link_state, setup_state FROM fh.account WHERE email <> 'admin@family.test' ORDER BY email");
  /** Time passes, and the administrator's session is renewed as a browser does it. */
  const later = async (ms: number) => {
    t.advance(ms);
    await admin.post('/api/auth/refresh');
  };
  return { t, admin, later, invite, mails, newest, open, join, enter, list, accounts };
}

describe('the whole journey', () => {
  it('sent, opened, a password, one code, and in: linked, confirmed and settled, with nobody to wait for', async () => {
    const { t, admin, invite, mails, newest, open, join, enter, list, accounts } = await world();
    const sent = await invite({ message: 'Come and see the mill.' });
    expect(sent.status).toBe(200);
    expect(sent.body.invite).toMatchObject({ kind: 'person', personId: 'bea', personName: 'Bea Alder', status: 'unused', email: EMAIL, sentAt: new Date(t.now()).toISOString(), waiting: false });
    expect(mails()).toHaveLength(1);
    const code = newest();
    // as strong as a code that is typed, and more: 24 of 31 letters and digits
    expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{24}$/);
    // the administrator is not shown it, and the database has its hash only
    expect(JSON.stringify([sent.body, await list(), await t.db.query('SELECT * FROM fh.invite')])).not.toContain(code);

    const c = new Client(t.app);
    expect((await open(code, c)).body.invitation).toEqual({ person: 'Bea Alder', invitedBy: 'Mia Březina', sentTo: 'b•••@example.org', expiresAt: Math.floor((t.now() + 7 * DAY) / 1000) });
    expect((await join(c, code, 'weak')).body.error).toBe('weak_password');
    const chosen = await join(c, code);
    // no second proof of the mailbox by a registration code: the one code is that of the first sign-in, and Cognito insists on it
    expect(chosen.body).toEqual({ next: 'code', factor: 'email', sentTo: 'b***@e***', canEmail: false, first: true });
    expect(session(chosen)).toBe(false);
    expect((await c.get('/api/me')).status).toBe(401);
    expect(await accounts()).toMatchObject([{ person_id: 'bea', status: 'pending' }]);
    expect((await list())[0]).toMatchObject({ status: 'used', waiting: true });

    const done = await enter(c);
    expect(session(done)).toBe(true);
    expect(done.body.user).toMatchObject({ email: EMAIL, givenName: 'Bea', familyName: 'Alder', personId: 'bea', linkStatus: 'confirmed', settled: true, setup: 'details' });
    expect(await accounts()).toEqual([{ person_id: 'bea', email: EMAIL, status: 'active', link_state: 'confirmed', setup_state: 'details' }]);
    expect((await list())[0]).toMatchObject({ status: 'used', usedBy: EMAIL, waiting: false });
    // Cognito sent them no email of its own: an invitation, and nothing else from the site either
    expect(t.outbox).toHaveLength(1);

    // everything a confirmed member can, from the first minute: the record, their own page at once, a suggestion about another
    expect((await c.get('/api/people/gus')).status).toBe(200);
    const own = await c.post('/api/people/bea/profile/changes', { op: { op: 'fields', fields: { about: 'Keeps bees.' }, was: { about: null } }, sources: [{ kind: 'self' }] });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    const other = await c.post('/api/people/lee/profile/changes', { op: { op: 'life-add', item: { type: 'home', place: 'York, England', fromYear: 1996 } }, sources: [{ kind: 'citation', title: 'Electoral register', citation: 'York, 1996' }] });
    expect(other.status, JSON.stringify(other.body)).toBe(202);
    expect((await admin.get('/api/admin/notices')).body.notices.filter((n: { type: string }) => n.type.startsWith('identity'))).toEqual([]);
    expect((await admin.get('/api/admin/identity')).body).toMatchObject({ selfConfirmed: [], total: 0 });

    // the link is spent
    expect((await open(code)).body.error).toBe('invite_invalid');
    expect((await join(new Client(t.app), code, 'Another-Horse-7')).body.error).toBe('invite_invalid');
    expect((await signIn(t, new Client(t.app), EMAIL)).status).toBe(200);
  });

  it('says whose page is theirs, and "This is not me" undoes the link and tells the administrators', async () => {
    const { t, admin, invite, newest, join, enter, accounts } = await world();
    await invite();
    const c = new Client(t.app);
    await join(c, newest());
    await enter(c);
    expect((await c.get('/api/setup')).body).toMatchObject({ settled: true, state: 'details', identity: { mode: 'settled', welcome: true, person: { name: 'Bea Alder' } } });
    const token = (await c.post('/api/me/tokens', { label: 'a tool' })).body.token as string;
    const no = await c.post('/api/setup/identity', { confirm: false });
    expect(no.body).toMatchObject({ settled: false, identity: { mode: 'find', approvalFirst: true } });
    expect(await accounts()).toMatchObject([{ person_id: null, status: 'unlinked', link_state: null }]);
    expect((await admin.get('/api/admin/notices')).body.notices[0]).toMatchObject({ type: 'identity-declined', personId: 'bea' });
    // nothing it held opens the record any more, in any function
    expect((await c.get('/api/people/gus')).status).toBe(401);
    expect(await t.app.deps.tokens.verifyBearer(token)).toBeNull();
    await c.post('/api/auth/refresh');
    expect((await c.get('/api/people/gus')).body.error).toBe('unlinked');
  });

  it('is only while they are at the first step, and only for whoever was not asked', async () => {
    const { t, invite, newest, join, enter, accounts } = await world();
    await invite();
    const c = new Client(t.app);
    await join(c, newest());
    await enter(c);
    await c.post('/api/setup/step', { step: 'details', action: 'done' });
    expect((await c.get('/api/setup')).body.identity).toEqual({ mode: 'settled' });
    expect((await c.post('/api/setup/identity', { confirm: false })).body.settled).toBe(true);
    // somebody who answered "Is this you?" with yes has said so
    const lee = new Client(t.app);
    await lee.post('/api/auth/register', { email: 'lee@example.org', givenName: 'Lee', familyName: 'Alder', inviteCode: await inviteFor(t, 'lee') });
    await lee.post('/api/auth/confirm', { email: 'lee@example.org', code: t.auth.lastCode('lee@example.org'), password: PASSWORD });
    await enter(lee, 'lee@example.org');
    expect((await lee.get('/api/setup')).body.identity).toMatchObject({ mode: 'confirm' });
    await lee.post('/api/setup/identity', { confirm: true });
    expect((await lee.get('/api/setup')).body.identity).toEqual({ mode: 'settled' });
    expect((await lee.post('/api/setup/identity', { confirm: false })).body.settled).toBe(true);
    expect((await accounts()).map((a) => a.person_id)).toEqual(['bea', 'lee']);
  });
});

describe('the link is one mailbox\'s', () => {
  it('admits its address and no other: nothing sent with it says another, and the ordinary registration does not take it', async () => {
    const { t, invite, newest, accounts } = await world();
    await invite();
    const code = newest(), c = new Client(t.app);
    expect((await c.post('/api/auth/register', { email: 'mal@example.org', givenName: 'Mal', familyName: 'Voss', inviteCode: code })).body.error).toBe('invite_invalid');
    expect((await c.post('/api/auth/register', { email: EMAIL, givenName: 'Bea', familyName: 'Alder', inviteCode: code })).body.error).toBe('invite_invalid');
    await c.post('/api/auth/join', { code, password: PASSWORD, email: 'mal@example.org', personId: 'lee' });
    expect(await accounts()).toMatchObject([{ person_id: 'bea', email: EMAIL }]);
    expect(t.auth.lastCode('mal@example.org')).toBeUndefined();
  });

  it('whoever else gets hold of it chooses a password and gets no further; its owner opens it again and chooses theirs', async () => {
    const { t, invite, newest, open, join, enter, accounts } = await world();
    await invite();
    const code = newest(), stranger = new Client(t.app), bea = new Client(t.app);
    expect((await join(stranger, code, 'Strangers-Horse-1')).body.next).toBe('code');
    expect((await stranger.post('/api/auth/mfa/code', { code: t.auth.lastCode(EMAIL) === '123456' ? '654321' : '123456' })).status).toBe(400);
    expect((await stranger.get('/api/me')).status).toBe(401);
    // still open for its owner, on another device too
    expect((await open(code)).status).toBe(200);
    expect((await join(bea, code)).body.next).toBe('code');
    const forBea = t.auth.lastCode(EMAIL);
    // the stranger tries once more while bea types: her code does not finish a sign-in begun with a password that no longer holds …
    await join(stranger, code, 'Strangers-Horse-2');
    expect((await bea.post('/api/auth/mfa/code', { code: forBea })).body.error).toBe('signin_expired');
    // … and the stranger's own waits for a code that went to her
    await join(bea, code);
    expect((await stranger.post('/api/auth/mfa/code', { code: t.auth.lastCode(EMAIL) })).body.error).toBe('signin_expired');
    expect((await enter(bea)).body.user.personId).toBe('bea');
    expect(await accounts()).toHaveLength(1);
    for (const password of ['Strangers-Horse-1', 'Strangers-Horse-2']) expect((await new Client(t.app).post('/api/auth/login', { email: EMAIL, password })).status).toBe(401);
    expect((await signIn(t, new Client(t.app), EMAIL)).status).toBe(200);
  });

  it('begun and left: the sign-in page finishes it too, with the password they chose', async () => {
    const { t, invite, newest, join, enter, accounts } = await world();
    await invite();
    await join(new Client(t.app), newest());
    t.advance(DAY);
    const c = new Client(t.app);
    expect((await c.post('/api/auth/login', { email: EMAIL, password: PASSWORD })).body).toMatchObject({ next: 'code', first: true });
    expect((await enter(c)).body.user).toMatchObject({ personId: 'bea', settled: true });
    expect(await accounts()).toMatchObject([{ status: 'active' }]);
  });

  it('two at once make one account', async () => {
    const { t, invite, newest, join, accounts } = await world();
    await invite();
    const both = await Promise.all([join(new Client(t.app), newest()), join(new Client(t.app), newest(), 'Another-Horse-7')]);
    expect(both.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    expect(await accounts()).toHaveLength(1);
    expect((await t.auth.listUsers()).filter((u) => u.email === EMAIL)).toHaveLength(1);
  });

  it('runs out, can be revoked, and every link that does not work gets one answer', async () => {
    const { t, admin, later, invite, newest, open, join } = await world();
    await invite({ expiresDays: 1 });
    const lapsed = newest();
    await later(DAY + 1000);
    const id = (await invite()).body.invite.id as string, revoked = newest();
    expect((await admin.del(`/api/admin/invites/${id}`)).status).toBe(200);
    const byHand = await inviteFor(t, 'lee');
    const answers = [];
    for (const code of [lapsed, revoked, byHand, 'ABCDEFGHJKMNPQRSTUVWXYZ2', '', undefined, 'x'.repeat(9000)]) for (const r of [await open(code), await join(new Client(t.app), code)]) answers.push(JSON.stringify([r.status, r.body]));
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).toContain('has been used, was withdrawn or replaced');
  });

  it('can be taken back after it was opened, as long as nobody has signed in', async () => {
    const { t, admin, invite, newest, join, enter, accounts } = await world();
    const id = (await invite()).body.invite.id as string, c = new Client(t.app);
    await join(c, newest());
    expect((await admin.del(`/api/admin/invites/${id}`)).status).toBe(200);
    expect(await accounts()).toEqual([]);
    expect((await enter(c)).status).toBe(401);
    expect((await join(c, newest())).body.error).toBe('invite_invalid');
    // and not once they are in: then it is an account like any other
    const again = (await invite()).body.invite.id as string;
    await join(c, newest());
    await enter(c);
    expect((await admin.del(`/api/admin/invites/${again}`)).body.error).toBe('invite_used');
  });
});

describe('sending again', () => {
  it('makes a new link that lasts as long again, and ends the one before', async () => {
    const { t, admin, later, invite, newest, open, join, enter, mails, list } = await world();
    const id = (await invite({ expiresDays: 3 })).body.invite.id as string, first = newest();
    await later(2 * DAY);
    const again = await admin.post(`/api/admin/invites/${id}/send`, { message: 'Did you see it?' });
    expect(again.body.invite).toMatchObject({ id, status: 'unused', email: EMAIL, sentAt: new Date(t.now()).toISOString(), expiresAt: Math.floor((t.now() + 3 * DAY) / 1000) });
    expect(JSON.stringify(again.body)).not.toContain(newest());
    expect(mails().at(-1)!.text).toContain('“Did you see it?”');
    expect(newest()).not.toBe(first);
    expect((await open(first)).status).toBe(400);
    // one that has run out comes back to life, and so does one that was opened and left
    await later(4 * DAY);
    expect((await open(newest())).status).toBe(400);
    await admin.post(`/api/admin/invites/${id}/send`);
    await join(new Client(t.app), newest());
    await later(DAY);
    expect((await admin.post(`/api/admin/invites/${id}/send`)).status).toBe(200);
    expect((await list())[0]).toMatchObject({ status: 'unused', waiting: false });
    const c = new Client(t.app);
    await join(c, newest());
    expect((await enter(c)).body.user.personId).toBe('bea');
    expect((await admin.post(`/api/admin/invites/${id}/send`)).body.error).toBe('invite_used');
  });

  it('not one whose link was copied, and not one that was revoked', async () => {
    const { admin, invite } = await world();
    const byHand = (await admin.post('/api/admin/invites', { personId: 'lee', expiresDays: 7 })).body.invite.id;
    expect((await admin.post(`/api/admin/invites/${byHand}/send`)).body.error).toBe('not_emailed');
    const id = (await invite()).body.invite.id;
    // nor is there a link to be had of one that was emailed
    expect((await admin.post(`/api/admin/invites/${id}/link`)).body.error).toBe('link_shown');
    await admin.del(`/api/admin/invites/${id}`);
    expect((await admin.post(`/api/admin/invites/${id}/send`)).body.error).toBe('invite_used');
    expect((await admin.post('/api/admin/invites/ffffffffffffffff/send')).status).toBe(404);
  });

  it('the same person at another address: what went to the first, perhaps a stranger\'s, stops working', async () => {
    const { t, invite, newest, open, join, list, accounts } = await world();
    await invite({ email: 'baa@example.org' });
    const wrong = newest('baa@example.org'), c = new Client(t.app);
    // even when it was opened there already
    await join(c, wrong);
    expect((await invite()).status).toBe(200);
    expect((await open(wrong)).status).toBe(400);
    expect((await c.post('/api/auth/mfa/code', { code: t.auth.lastCode('baa@example.org') })).status).toBe(401);
    expect(await accounts()).toEqual([]);
    expect((await list()).map((i) => [i.email, i.status]).sort()).toEqual([['baa@example.org', 'revoked'], [EMAIL, 'unused']]);
    expect((await open(newest())).status).toBe(200);
  });

  it('when the mail service will not take it nothing is left behind, and the link before goes on working', async () => {
    let fails = false;
    const kept: MailMessage[] = [];
    const { admin, invite, open, list } = await world({ mailer: { send: async (m) => { if (fails) throw Object.assign(new Error(m.to), { name: 'MessageRejected' }); kept.push(m); } } });
    const id = (await invite()).body.invite.id, code = codeIn(kept[0]);
    fails = true;
    expect((await admin.post(`/api/admin/invites/${id}/send`)).body.error).toBe('mail_failed');
    expect((await open(code)).status).toBe(200);
    const other = await invite({ personId: 'lee', email: 'lee@example.org' });
    expect([other.status, other.body.error]).toEqual([502, 'mail_failed']);
    expect(await list()).toHaveLength(1);
  });
});

describe('addresses and people that have an account already', () => {
  it('an address in use: the administrator is told what the Accounts page shows, and no email goes there', async () => {
    const { t, invite, mails } = await world();
    await seedAccount(t, { email: 'uma@example.org', personId: 'uma' });
    expect((await invite({ email: 'Uma@Example.org' })).body.error).toBe('address_has_account');
    expect((await invite({ personId: 'uma' })).body.error).toBe('has_account');
    expect(mails('uma@example.org')).toEqual([]);
  });

  it('an account made since the invitation went out is never taken over: the link is dead, and says no more than any dead link', async () => {
    const { t, invite, newest, open, join } = await world();
    await invite();
    const sub = await seedAccount(t, { email: EMAIL, personId: 'uma', mfa: 'totp' });
    const answer = await join(new Client(t.app), newest(), 'Another-Horse-7');
    const dead = await join(new Client(t.app), 'ABCDEFGHJKMNPQRSTUVWXYZ2', 'Another-Horse-7');
    expect([answer.status, answer.body]).toEqual([dead.status, dead.body]);
    expect(await t.auth.factorsOf(sub)).toEqual(['totp']);
    expect((await new Client(t.app).post('/api/auth/login', { email: EMAIL, password: PASSWORD })).status).toBe(200);
    expect((await new Client(t.app).post('/api/auth/login', { email: EMAIL, password: 'Another-Horse-7' })).status).toBe(401);
    expect((await open(newest())).status).toBe(200); // (it names whom the email named, and nothing about the address)
  });

  it('a user somebody made in the user pool, who has not signed in here: left as it is, and the administrator is told nothing the site does not show', async () => {
    const { t, invite, newest, join, accounts } = await world();
    const made = t.auth.adminCreateUser({ email: EMAIL, temporaryPassword: 'Temp-Pass-123', admin: true });
    expect((await invite()).status).toBe(200);
    expect((await join(new Client(t.app), newest())).body.error).toBe('invite_invalid');
    expect(await t.auth.getUser(made.sub)).toMatchObject({ isAdmin: true, status: 'FORCE_CHANGE_PASSWORD' });
    expect(await accounts()).toEqual([]);
  });

  it('a registration with another link that was never finished makes way for whoever has the mailbox', async () => {
    const { t, invite, newest, join, enter, accounts } = await world();
    const { code } = await createGroupInvite(t.db, { label: 'Alder cousins', expiresDays: 7, maxUses: 3 }, 'fixture-admin', t.now());
    await new Client(t.app).post('/api/auth/register', { email: EMAIL, givenName: 'Mal', familyName: 'Voss', inviteCode: code });
    expect((await invite()).status).toBe(200);
    const c = new Client(t.app);
    await join(c, newest());
    expect((await enter(c)).body.user).toMatchObject({ personId: 'bea', givenName: 'Bea' });
    expect(await accounts()).toHaveLength(1);
    expect(await t.db.query('SELECT uses FROM fh.group_invite')).toEqual([{ uses: 0 }]);
  });
});

describe('who may send, and how much', () => {
  it('administrators on the site; for someone living who is not a child; to a real address; with a day it ends', async () => {
    const { t, admin, invite, mails } = await world();
    for (const [body, error] of [[{ personId: 'gus' }, 'invalid_person'], [{ personId: 'kit' }, 'invalid_person'], [{ email: 'bea' }, 'invalid_email'], [{ email: `${EMAIL}\r\nbcc: mal@example.org` }, 'invalid_email'], [{ email: undefined }, 'invalid_email'], [{ expiresDays: 31 }, 'invalid_input'], [{ expiresDays: undefined }, 'invalid_input'], [{ message: 'x'.repeat(301) }, 'invalid_message'], [{ via: 'web' }, 'invalid_input']] as const) expect((await invite(body)).body.error, JSON.stringify(body)).toBe(error);
    const bea = new Client(t.app);
    await seedAccount(t, { email: 'uma@example.org', personId: 'uma' });
    await signIn(t, bea, 'uma@example.org');
    for (const [who, status] of [[bea, 403], [new Client(t.app), 401]] as const) for (const path of ['/api/admin/invites/email', '/api/admin/invites/0123456789abcdef/send']) expect((await who.post(path, { personId: 'bea', email: EMAIL, expiresDays: 7 })).status).toBe(status);
    expect(mails()).toEqual([]);
    expect((await admin.get('/api/admin/invites')).body).toMatchObject({ invites: [], canEmail: true });
  });

  it('a deployment that cannot email strangers says so, and links go on being copied', async () => {
    const { t, admin, invite } = await world({ auth: { emailCodes: false } });
    expect((await admin.get('/api/admin/invites')).body.canEmail).toBe(false);
    expect((await invite()).body.error).toBe('mail_off');
    expect(t.outbox).toEqual([]);
    expect((await admin.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 })).body.invite.code).toMatch(/^[A-Z2-9]{12}$/);
  });

  it('one address gets few, whoever sends them, and one administrator sends so many a day', async () => {
    const { admin, later, invite, mails } = await world();
    const id = (await invite()).body.invite.id as string;
    for (let i = 1; i < INVITATIONS_PER_ADDRESS; i++) expect((await admin.post(`/api/admin/invites/${id}/send`)).status).toBe(200);
    for (const r of [await admin.post(`/api/admin/invites/${id}/send`), await invite({ personId: 'lee' })]) expect([r.status, r.body.error]).toEqual([429, 'too_many_to_address']);
    expect(mails()).toHaveLength(INVITATIONS_PER_ADDRESS);
    for (let i = INVITATIONS_PER_ADDRESS; i < INVITATIONS_PER_DAY; i++) expect((await invite({ email: `a${i}@example.org` })).status).toBe(200);
    expect((await invite({ email: 'one-more@example.org' })).body.error).toBe('too_many_invites');
    // tomorrow again; and not for ever
    let got = INVITATIONS_PER_ADDRESS;
    for (let day = 0; day < 8; day++) {
      await later(DAY);
      for (let i = 0; i < 3; i++) if ((await invite({ email: 'lee@example.org', personId: 'lee' })).status === 200) got++;
    }
    expect(got - INVITATIONS_PER_ADDRESS).toBeLessThanOrEqual(16); // (8 in each window of thirty days, of which these may touch two)
    expect(mails('lee@example.org').length).toBeLessThan(24);
  });

  it('an assistant sends none, whatever it is given, and is shown neither a link nor an address', async () => {
    const { t, admin, invite, newest } = await world();
    await lendRights(admin);
    const token = (await admin.post('/api/me/tokens', { label: 'an assistant', admin: true })).body.token as string;
    const rpc = async (method: string, params: unknown) => {
      const r = await t.app.handle({ method: 'POST', path: '/mcp', query: {}, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, cookies: {}, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      return String(r.body);
    };
    await invite({ message: 'Between us.' });
    const before = t.outbox.length;
    const listed = await rpc('tools/call', { name: 'list_invites', arguments: {} });
    expect(listed).toContain('Bea Alder');
    for (const secret of [EMAIL, newest(), 'Between us']) expect(listed).not.toContain(secret);
    // its own tool makes an invite that is emailed to nobody but tells the administrator; an address with it is refused or ignored
    await rpc('tools/call', { name: 'create_invite', arguments: { personId: 'lee', expiresDays: 7, email: 'lee@example.org', message: 'x' } });
    await rpc('tools/call', { name: 'create_invite', arguments: { personId: 'lee', expiresDays: 7 } });
    expect(t.outbox.slice(before).map((m) => m.to).filter((to) => to !== 'admin@family.test')).toEqual([]);
    expect(await t.db.query("SELECT 1 FROM fh.invite WHERE person_id = 'lee' AND email IS NOT NULL")).toEqual([]);
    expect(await t.db.query("SELECT 1 FROM fh.invite WHERE person_id = 'lee'")).toHaveLength(1);
    // and a bearer token opens no route of the site
    expect((await t.app.handle({ method: 'POST', path: '/api/admin/invites/email', query: {}, headers: { authorization: `Bearer ${token}`, 'x-fh': '1', origin: ORIGIN }, cookies: {}, body: JSON.stringify({ personId: 'lee', email: 'lee@example.org', expiresDays: 7 }) })).status).toBe(401);
  });
});

describe('what is written down', () => {
  it('the change log says who invited whom at which address; the log says neither, and the link is in neither', async () => {
    const { t, admin, invite, newest, join, enter } = await world();
    const id = (await invite({ message: 'Between us.' })).body.invite.id as string, first = newest();
    await admin.post(`/api/admin/invites/${id}/send`);
    const c = new Client(t.app);
    await join(c, newest());
    await enter(c);
    const entries = (await admin.get('/api/admin/changes?table=invite')).body.changes as { action: string; invited: unknown }[];
    expect(entries.map((e) => [e.action, e.invited])).toEqual([['invite-sent-again', { personId: 'bea', to: EMAIL }], ['invite-created', { personId: 'bea', to: EMAIL }]]);
    const everything = JSON.stringify([await t.db.query('SELECT * FROM fh.change_log'), t.log]);
    for (const secret of [first, newest(), PASSWORD, 'Between us']) expect(everything).not.toContain(secret);
    expect(JSON.stringify(t.log)).not.toMatch(/example\.org|Alder/);
    expect((await c.get('/api/admin/changes?table=invite')).status).toBe(403);
    // an account that is removed for good takes its address with it
    const { sub } = (await c.get('/api/me')).body.user;
    expect((await admin.post(`/api/admin/users/${sub}/remove`, { reason: 'Asked to go.' })).status).toBe(200);
    expect(JSON.stringify([await t.db.query('SELECT * FROM fh.change_log'), await t.db.query('SELECT * FROM fh.invite')])).not.toContain(EMAIL);
  });
});

describe('the email', () => {
  const SITE = { siteTitle: 'Rowan <i>family</i> history', siteOrigin: ORIGIN };
  const what = { code: 'ABCDEFGHJKMNPQRSTUVWXYZ2', person: 'Bea Alder', invitedBy: 'Gus Alder', until: Date.parse('2026-06-08T12:00:00Z'), words: '' };

  it('says who, as whom, how long, and what to do if it is not for them; one button, one address, and nothing fetched', () => {
    const { subject, html, text } = renderInvitation(SITE, what);
    expect(subject).toBe('You’re invited · Rowan <i>family</i> history');
    for (const said of ['Gus Alder has invited you to', 'You are: Bea Alder', 'works until 8 June 2026', 'Not Bea Alder, or not expecting this?', `${ORIGIN}/invite#ABCDEFGHJKMNPQRSTUVWXYZ2`]) expect(text).toContain(said);
    expect(html).toContain(`<a href="${ORIGIN}/invite#ABCDEFGHJKMNPQRSTUVWXYZ2"`);
    expect(html.match(/href="/g)).toHaveLength(1);
    expect(html).not.toMatch(/<img|<script|<i>|src=/);
    // nobody's name where the record has none
    expect(renderInvitation(SITE, { ...what, invitedBy: null }).text).toContain('A family administrator has invited you');
  });

  it('an administrator\'s own words are escaped, and a name from the record brings no address along', () => {
    const { html, text } = renderInvitation(SITE, { ...what, words: 'See <b>you</b>\n\nsoon\u202e' });
    expect(html).toContain('“See &lt;b&gt;you&lt;/b&gt;<br>soon”');
    expect(text).toContain('“See <b>you</b>\n\nsoon”');
    expect(renderInvitation(SITE, { ...what, person: 'Bea www.records.example Alder' }).text).toContain('You are: Bea Alder');
  });
});
