/**
 * End to end through the router on the in-memory implementations: the same code path the Lambda
 * runs, minus AWS. Every request goes through `app.handle` exactly as a browser's would.
 */
import { describe, expect, it } from 'vitest';
import { BRANCH_CLOSED_MESSAGE } from '../src/core/research';
import { hashToken } from '../src/core/tokens';
import { TOOLS } from '../src/mcp/tools';
import { routes } from '../src/router';
import { totpNow } from '../src/core/totp';
import type { TestApp } from './fixtures';
import { ADMIN_EMAIL, Client, ORIGIN, PASSWORD, claim, fixturePeople, fixtureRaw, goodSources, inviteFor, makeApp, reimport, secondFactor, signIn, signInAdmin, signUpRelative, withStory, agentSources } from './fixtures';

async function inviteFrom(admin: Client, body: Record<string, unknown> = {}): Promise<string> {
  const r = await admin.post('/api/admin/invites', { personId: 'bea', expiresDays: 7, ...body });
  expect(r.status).toBe(200);
  return r.body.invite.code as string;
}

async function world(): Promise<{ t: TestApp; admin: Client; code: string }> {
  const t = makeApp();
  const admin = await signInAdmin(t);
  const code = await inviteFrom(admin);
  return { t, admin, code };
}

function suggestion(personId: string | null, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { personId, kind: 'correction', summary: 'A finding', details: 'Found in the register.', sources: goodSources, ...extra };
}

describe('the whole journey', () => {
  it('register with invite → confirm → login → cookies → me → search → suggest → admin approves with a patch → the person shows the overlay', async () => {
    const { t, admin, code } = await world();
    const email = 'cousin@family.test';
    const c = new Client(t.app);

    // register
    const reg = await c.post('/api/auth/register', { email, password: PASSWORD, givenName: 'Cora', familyName: 'Alder', birthSurname: 'Fenn', inviteCode: code.toLowerCase() });
    expect(reg.status).toBe(200);
    expect(reg.body).toEqual({ next: 'confirm' });

    // cannot sign in before the emailed code: there is no password yet, and the answer says nothing more
    const early = await c.post('/api/auth/login', { email, password: PASSWORD });
    expect(early.status).toBe(401);
    expect(early.body.error).toBe('invalid_credentials');

    // confirm with the emailed code
    const wrong = await c.post('/api/auth/confirm', { email, code: '000000' === t.auth.lastCode(email) ? '111111' : '000000', password: PASSWORD });
    expect(wrong.status).toBe(400);
    const conf = await c.post('/api/auth/confirm', { email, code: t.auth.lastCode(email), password: PASSWORD });
    expect(conf.status).toBe(200);
    // the sign-in goes straight on to its code: no session yet
    expect(conf.body).toEqual({ ok: true, next: 'code', factor: 'email', sentTo: 'c***@f***', canEmail: false });
    expect(c.cookie('fh_id')).toBeUndefined();

    // the password alone is not a session: it leads to the second factor
    const password = await c.post('/api/auth/login', { email: 'Cousin@Family.Test', password: PASSWORD });
    expect(password.status).toBe(200);
    expect(password.body).toEqual({ next: 'code', factor: 'email', sentTo: 'c***@f***', canEmail: false });
    expect(c.cookie('fh_id')).toBeUndefined();
    expect((await c.get('/api/me')).status).toBe(401);

    // the second factor sets the two cookies exactly as specified
    const login = await secondFactor(t, c, email, password);
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ email, givenName: 'Cora', familyName: 'Alder', birthSurname: 'Fenn', personId: 'bea', linkStatus: 'confirmed', isAdmin: false, researchConsent: false, researchConsentAt: null });
    const idCookie = login.setCookies.find((s) => s.startsWith('fh_id='))!;
    const rtCookie = login.setCookies.find((s) => s.startsWith('fh_rt='))!;
    expect(idCookie).toMatch(/^fh_id=[^;]+; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=3600$/);
    expect(rtCookie).toMatch(/^fh_rt=[^;]+; HttpOnly; Secure; SameSite=Strict; Path=\/api\/auth; Max-Age=31536000$/);
    expect(JSON.stringify(login.body)).not.toContain(c.cookie('fh_id')!);

    // me
    const me = await c.get('/api/me');
    expect(me.status).toBe(200);
    expect(me.body.user).toEqual(login.body.user);
    expect(me.headers['cache-control']).toBe('no-store');

    // the first step of the setup comes before any family data: "Is this you?"
    expect(me.body.user).toMatchObject({ personId: 'bea', settled: false, setup: 'confirm-identity' });
    expect((await c.get('/api/search?q=ivy')).body.error).toBe('identity_required');
    const asked = await c.get('/api/setup');
    expect(asked.body.identity).toEqual({ mode: 'confirm', person: { name: 'Bea Alder', birthYear: 1975, parents: ['Gus Alder', 'Ivy Alder'] } });
    expect((await c.post('/api/setup/identity', { confirm: true })).body).toMatchObject({ settled: true, state: 'details' });

    // search: birth surname and married surname both find her
    const byBirth = await c.get('/api/search?q=ivy%20marsh');
    expect(byBirth.status).toBe(200);
    expect(byBirth.body).toMatchObject({ total: 1 });
    expect(byBirth.body.people[0]).toMatchObject({ id: 'ivy', name: 'Ivy Alder' });
    expect(byBirth.body.people[0]).not.toHaveProperty('bio');
    const within = await c.get('/api/search?q=alder&within=lee&relation=descendants');
    expect(within.body.people.map((p: { id: string }) => p.id).sort()).toEqual(['lee', 'pip', 'roo']);

    // a person, before
    const before = await c.get('/api/people/gus');
    expect(before.status).toBe(200);
    expect(before.body.person.overlay).toBeUndefined();
    expect(before.body.person.photo).toBe('/api/media/file/a0b1c2.jpg');
    expect(before.body.sources.map((s: { n: number }) => s.n)).toEqual([1, 2, 5]);
    expect(before.body.media).toEqual([expect.objectContaining({ id: 'm-gus', file: '/api/media/file/abc123.jpg', url: '/api/media/file/abc123.jpg', avatar: '/api/media/file/a0b1c2.jpg' })]);
    expect(before.body.research).toEqual({ open: true, reason: 'direct-line' });

    // suggest: sources are required
    const noSource = await c.post('/api/suggestions', { ...suggestion('gus'), sources: [{ title: 'Just a title' }] });
    expect(noSource.status).toBe(400);
    expect(noSource.body.error).toBe('invalid_suggestion');
    const sent = await c.post('/api/suggestions', suggestion('gus', { summary: 'Gus was born in Leeds General Infirmary', proposed: { born: { p: 'Leeds General Infirmary' } } }));
    expect(sent.status).toBe(200);
    expect(sent.body.suggestion).toMatchObject({ status: 'pending', personId: 'gus', personName: 'Gus Alder', kind: 'correction', via: 'web' });
    const id = sent.body.suggestion.id as string;

    const mine = await c.get('/api/suggestions?mine=1');
    expect(mine.body.suggestions).toHaveLength(1);
    expect(mine.body.suggestions[0]).toMatchObject({ id, status: 'pending' });

    // the relative is not an admin
    for (const [method, path, body] of [
      ['GET', '/api/admin/suggestions', undefined],
      ['POST', `/api/admin/suggestions/${id}/decision`, { decision: 'approve' }],
      ['GET', '/api/admin/invites', undefined],
      ['POST', '/api/admin/invites', {}],
      ['DELETE', '/api/admin/invites/0123456789abcdef', undefined],
      ['GET', '/api/admin/users', undefined],
    ] as const) {
      const r = await c.send(method, path, body);
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(r.body.error).toBe('forbidden');
      expect(JSON.stringify(r.body)).not.toContain(code);
    }

    // the admin sees it and approves it with a patch
    const queue = await admin.get('/api/admin/suggestions?status=pending');
    expect(queue.body.suggestions.map((s: { id: string }) => s.id)).toEqual([id]);
    expect(queue.body.suggestions[0].by).toMatchObject({ name: 'Bea Alder', email });

    const badPatch = await admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve', patch: { op: 'set', personId: 'gus', fields: { parents: ['tom'] } } });
    expect(badPatch.status).toBe(400);
    expect(badPatch.body.error).toBe('invalid_patch');

    const etagBefore = (await c.get('/api/index')).body.etag as string;
    const decided = await admin.post(`/api/admin/suggestions/${id}/decision`, {
      decision: 'approve',
      note: 'Thank you, added.',
      patch: [
        { op: 'set', personId: 'gus', fields: { born: { d: '3 May 1950', p: 'Leeds General Infirmary, Leeds' } } },
        { op: 'note', personId: 'gus', text: 'Birthplace made more exact from a relative\u2019s source.' },
      ],
    });
    expect(decided.status).toBe(200);
    expect(decided.body.suggestion).toMatchObject({ id, status: 'approved', note: 'Thank you, added.' });

    // the person now shows the overlay
    const after = await c.get('/api/people/gus');
    expect(after.body.person.overlay).toBe(true);
    expect(after.body.person.born.p).toBe('Leeds General Infirmary, Leeds');
    expect(after.body.person.changes).toContain('Birthplace made more exact');
    const index = await c.get('/api/index');
    expect(index.body.etag).not.toBe(etagBefore);
    const light = index.body.people.find((p: { id: string }) => p.id === 'gus');
    expect(light).toMatchObject({ overlay: true, bp: 'Leeds General Infirmary, Leeds' });
    expect((await c.get('/api/search?q=infirmary')).body.people.map((p: { id: string }) => p.id)).toEqual(['gus']);
    // the birth events follow the overlay like the places counts do: a changed birthplace is unplaced until the next build
    const births = (await c.get('/api/places/births')).body as { rows: [number, string, string, number, number, number][] };
    expect(births.rows.filter((r) => r[0] === 1950)).toEqual([[1950, '', '', -1, 2, 1]]);
    expect(births.rows.filter((r) => r[1] && r[4] & 2).reduce((t, r) => t + r[5], 0)).toBe((await c.get('/api/places')).body.total);

    // the author sees the outcome and the note, but not the admin-only fields
    const outcome = (await c.get('/api/suggestions?mine=1')).body.suggestions[0];
    expect(outcome).toMatchObject({ status: 'approved', note: 'Thank you, added.' });
    expect(outcome).not.toHaveProperty('patch');
    expect(outcome).not.toHaveProperty('decidedBy');

    // it cannot be decided twice, and it left the pending queue
    const again = await admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'reject' });
    expect(again.status).toBe(409);
    expect((await admin.get('/api/admin/suggestions')).body.suggestions).toEqual([]);
    expect((await admin.get('/api/admin/suggestions?status=approved')).body.suggestions.map((s: { id: string }) => s.id)).toEqual([id]);

    // the change is real rows now, written with the decision in one transaction, and the change log
    // has the record before and after, linked to the suggestion
    expect((await t.db.query<{ birth_place: string }>("SELECT birth_place FROM fh.person WHERE id = 'gus'"))[0].birth_place).toBe('Leeds General Infirmary, Leeds');
    const changes = (await admin.get('/api/admin/changes?table=person&row=gus')).body.changes;
    // newest first: the approved change, then the import that first wrote the record
    expect(changes.map((x: { action: string }) => x.action)).toEqual(['update', 'import']);
    expect(changes[0]).toMatchObject({ table: 'person', rowId: 'gus', action: 'update', suggestionId: id, canUndo: true, undoneAt: null });
    expect(changes[0].before.born.p).toBe('Leeds, England');
    expect(changes[0].after.born.p).toBe('Leeds General Infirmary, Leeds');
    expect(typeof changes[0].by).toBe('string');
    expect((await c.get('/api/admin/changes')).status).toBe(403);
  });
});

describe('deny by default', () => {
  it('only the auth routes and the health check are public', () => {
    const open = routes.filter((r) => r.access === 'public').map((r) => `${r.method} ${r.path}`);
    expect(open.sort()).toEqual(
      [
        'GET /api/auth/mfa',
        'GET /api/auth/next',
        'GET /api/health',
        'POST /api/auth/address-back',
        'POST /api/auth/confirm',
        'POST /api/auth/invitation',
        'POST /api/auth/join',
        'POST /api/auth/new-password-link',
        'POST /api/auth/forgot',
        'POST /api/auth/login',
        'POST /api/auth/logout',
        'POST /api/auth/mfa/code',
        'POST /api/auth/new-password',
        'POST /api/auth/mfa/email',
        'POST /api/auth/mfa/setup/totp',
        'POST /api/auth/mfa/setup/verify',
        'POST /api/auth/refresh',
        'POST /api/auth/register',
        'POST /api/auth/resend',
        'POST /api/auth/reset',
      ].sort(),
    );
    expect(routes.filter((r) => r.path.startsWith('/api/admin/')).every((r) => r.access === 'admin')).toBe(true);
  });

  it('answers 401 without a session on every protected route, and gives nothing away', async () => {
    const { t } = await world();
    const anon = new Client(t.app);
    for (const r of routes.filter((x) => x.access !== 'public')) {
      const path = r.path.replace(':id', 'gus').replace(':slug', 'the-alders').replace(':name', 'abc123.jpg').replace(':code', 'ABCDEFGH2345').replace(':sub', '00000000-0000-4000-8000-000000000000');
      const res = await anon.send(r.method, path, r.method === 'GET' || r.method === 'DELETE' ? undefined : {});
      expect(res.status, `${r.method} ${r.path}`).toBe(401);
      expect(res.body).toEqual({ error: 'unauthorized', message: 'Please sign in.' });
    }
    // unknown paths look the same from outside
    expect((await anon.get('/api/nothing-here')).status).toBe(401);
    expect((await anon.get('/api/admin')).status).toBe(401);
    expect((await anon.get('/somewhere-else')).status).toBe(404);
  });

  it('answers 403 on every admin route for a signed-in relative', async () => {
    const { t, code } = await world();
    const c = await signUpRelative(t, code, 'rel@family.test');
    for (const r of routes.filter((x) => x.access === 'admin')) {
      const path = r.path.replace(':id', 'x').replace(':code', 'ABCDEFGH2345').replace(':sub', '00000000-0000-4000-8000-000000000000');
      const res = await c.send(r.method, path, r.method === 'GET' || r.method === 'DELETE' ? undefined : {});
      expect(res.status, `${r.method} ${r.path}`).toBe(403);
    }
    expect((await c.get('/api/nothing-here')).status).toBe(404);
    expect((await c.send('DELETE', '/api/me')).status).toBe(405);
  });

  it('does not accept a bearer token or a forged cookie on /api routes', async () => {
    const { t, admin } = await world();
    const pat = (await admin.post('/api/me/tokens', { label: 'Agent' })).body;
    expect(pat.token).toMatch(/^fhp_/);
    const anon = new Client(t.app);
    expect((await anon.get('/api/me', { headers: { authorization: `Bearer ${pat.token}` } })).status).toBe(401);
    expect((await anon.get('/api/me', { headers: { authorization: `Bearer ${admin.cookie('fh_id')}` } })).status).toBe(401);
    anon.jar.set('fh_id', { value: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4IiwidG9rZW5fdXNlIjoiaWQifQ.', path: '/' });
    expect((await anon.get('/api/me')).status).toBe(401);
  });
});

describe('CSRF', () => {
  it('refuses writes without X-FH or from another origin, before looking at anything else', async () => {
    const { admin } = await world();
    const noHeader = await admin.post('/api/admin/invites', {}, { csrf: false });
    expect(noHeader.status).toBe(403);
    expect(noHeader.body.error).toBe('forbidden');
    const wrongOrigin = await admin.post('/api/admin/invites', {}, { origin: 'https://evil.test' });
    expect(wrongOrigin.status).toBe(403);
    expect((await admin.post('/api/admin/invites', {}, { origin: 'null' })).status).toBe(403);
    expect((await admin.patch('/api/me', { givenName: 'X' }, { csrf: false })).status).toBe(403);
    expect((await admin.del('/api/admin/invites/ABCDEFGH2345', { origin: 'https://evil.test' })).status).toBe(403);
    expect((await admin.post('/api/auth/logout', {}, { csrf: false })).status).toBe(403);
    expect(admin.cookie('fh_id')).toBeDefined(); // the refused logout cleared nothing
    // nothing was created by the refused requests
    expect((await admin.get('/api/admin/invites')).body.invites).toHaveLength(1);
    // no Origin header at all (non-browser client) is fine as long as X-FH is there
    expect((await admin.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 }, { origin: null })).status).toBe(200);
    // reads need neither
    expect((await admin.get('/api/me')).status).toBe(200);
  });

  it('applies to the public auth routes too', async () => {
    const { t } = await world();
    const anon = new Client(t.app);
    expect((await anon.post('/api/auth/login', { email: ADMIN_EMAIL, password: PASSWORD }, { csrf: false })).status).toBe(403);
    expect((await anon.post('/api/auth/login', { email: ADMIN_EMAIL, password: PASSWORD }, { origin: 'https://evil.test' })).status).toBe(403);
    expect(anon.cookie('fh_id')).toBeUndefined();
  });
});

describe('auth answers give nothing away', () => {
  it('answers a wrong password and an unknown email identically', async () => {
    const { t } = await world();
    const anon = new Client(t.app);
    const wrong = await anon.post('/api/auth/login', { email: ADMIN_EMAIL, password: 'Wrong-Password-1' });
    const unknown = await anon.post('/api/auth/login', { email: 'nobody@family.test', password: 'Wrong-Password-1' });
    const malformed = await anon.post('/api/auth/login', { email: 'not-an-email', password: '' });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toEqual({ error: 'invalid_credentials', message: 'Email or password is incorrect.' });
    expect(unknown.body).toEqual(wrong.body);
    expect(unknown.status).toBe(401);
    expect(malformed.body).toEqual(wrong.body);
    expect(wrong.setCookies).toEqual([]);
  });

  it('says nothing about a registration that is waiting for its code: any sign-in is the generic refusal', async () => {
    const { t, code } = await world();
    const c = new Client(t.app);
    await c.post('/api/auth/register', { email: 'slow@family.test', password: PASSWORD, givenName: 'S', familyName: 'L', inviteCode: code });
    const unknown = await c.post('/api/auth/login', { email: 'nobody@family.test', password: PASSWORD });
    for (const password of ['Wrong-Password-1', PASSWORD]) {
      const r = await c.post('/api/auth/login', { email: 'slow@family.test', password });
      expect(r.status).toBe(401);
      expect(r.body).toEqual(unknown.body);
    }
    // the emailed code is a temporary password: used on the sign-in page it only leads to choosing a
    // password and then to two-factor enrolment, never to a session
    const withCode = await c.post('/api/auth/login', { email: 'slow@family.test', password: t.auth.lastCode('slow@family.test') });
    expect(withCode.body).toEqual({ next: 'password' });
    expect(withCode.setCookies.some((x) => /^fh_(id|rt)=[^;]/.test(x))).toBe(false);
  });

  it('needs a valid invite, and without one reveals nothing about existing accounts', async () => {
    const { t, admin, code } = await world();
    const anon = new Client(t.app);
    const fields = { password: PASSWORD, givenName: 'N', familyName: 'O' };
    const none = await anon.post('/api/auth/register', { ...fields, email: 'new@family.test' });
    const bad = await anon.post('/api/auth/register', { ...fields, email: 'new@family.test', inviteCode: 'WRONGCODE234' });
    await signUpRelative(t, code, 'taken@family.test');
    const existing = await anon.post('/api/auth/register', { ...fields, email: 'taken@family.test', inviteCode: 'WRONGCODE234' });
    for (const r of [none, bad, existing]) {
      expect(r.status).toBe(400);
      expect(r.body.error).toBe('invite_invalid');
    }
    expect(existing.body).toEqual(bad.body);

    // an invite works once: the code that admitted one relative admits nobody else
    expect((await anon.post('/api/auth/register', { ...fields, email: 'two@family.test', inviteCode: code })).body.error).toBe('invite_invalid');
    expect((await admin.get('/api/admin/invites')).body.invites[0]).toMatchObject({ status: 'used', usedBy: 'taken@family.test' });
    // a revoked invite stops working
    const made = (await admin.post('/api/admin/invites', { personId: 'lee', expiresDays: 7 })).body.invite;
    expect((await admin.del(`/api/admin/invites/${made.id}`)).status).toBe(200);
    expect((await anon.post('/api/auth/register', { ...fields, email: 'three@family.test', inviteCode: made.code })).body.error).toBe('invite_invalid');
    // an expired one too
    const late = (await admin.post('/api/admin/invites', { personId: 'lee', expiresDays: 1 })).body.invite;
    t.advance(86400_000 + 1000);
    expect((await anon.post('/api/auth/register', { ...fields, email: 'four@family.test', inviteCode: late.code })).body.error).toBe('invite_invalid');
  });

  it('lets the person who registered with an invite register again with it until they have confirmed, and nobody else', async () => {
    const { t, code } = await world();
    const c = new Client(t.app);
    const fields = { email: 'slow@family.test', password: PASSWORD, givenName: 'S', familyName: 'L', inviteCode: code };
    expect((await c.post('/api/auth/register', fields)).status).toBe(200);
    // the confirmation email never came, or the browser was closed: the same person starts over
    const again = new Client(t.app);
    expect((await again.post('/api/auth/register', fields)).status).toBe(200);
    expect((await new Client(t.app).post('/api/auth/register', { ...fields, email: 'else@family.test' })).body.error).toBe('invite_invalid');
    expect((await again.post('/api/auth/confirm', { email: 'slow@family.test', code: t.auth.lastCode('slow@family.test'), password: PASSWORD })).status).toBe(200);
    const done = await signIn(t, again, 'slow@family.test');
    expect(done.body.user).toMatchObject({ personId: 'bea', linkStatus: 'confirmed' });
    // once the account exists the invite is worth nothing, to them or anyone
    expect((await new Client(t.app).post('/api/auth/register', fields)).body.error).toBe('invite_invalid');
    expect(await t.db.query('SELECT 1 FROM fh.account')).toHaveLength(2);
  });

  it('answers a registration for an existing account like a new one, and changes nothing', async () => {
    const { t, code } = await world();
    await signUpRelative(t, code, 'taken@family.test');
    const [forFresh, forDup] = [await inviteFor(t, 'lee'), await inviteFor(t, 'uma')];

    const attacker = new Client(t.app);
    const fresh = await attacker.post('/api/auth/register', { email: 'fresh@family.test', password: PASSWORD, givenName: 'F', familyName: 'R', inviteCode: forFresh });
    const dup = await attacker.post('/api/auth/register', { email: 'taken@family.test', password: 'Attacker-Pass-1', givenName: 'Mal', familyName: 'Lory', inviteCode: forDup });
    expect(dup.status).toBe(fresh.status);
    expect(dup.body).toEqual(fresh.body);
    expect(dup.setCookies.map((s) => s.replace(/=[^;]+/, '=…'))).toEqual(fresh.setCookies.map((s) => s.replace(/=[^;]+/, '=…')));

    // the existing account is untouched: old password works, the attacker's does not, no invite use was spent on it
    expect((await new Client(t.app).post('/api/auth/login', { email: 'taken@family.test', password: 'Attacker-Pass-1' })).status).toBe(401);
    expect((await new Client(t.app).post('/api/auth/login', { email: 'taken@family.test', password: PASSWORD })).status).toBe(200);
    const used = Object.fromEntries((await t.db.query<{ person_id: string; used_at: unknown }>('SELECT person_id, used_at FROM fh.invite')).map((r) => [r.person_id, r.used_at !== null]));
    expect(used).toMatchObject({ lee: true, uma: false });
    // and "confirming" it does nothing
    expect((await attacker.post('/api/auth/confirm', { email: 'taken@family.test', code: '123456', password: PASSWORD })).status).toBe(400);
  });

  it('checks the password policy before anything else', async () => {
    const { t, code } = await world();
    const anon = new Client(t.app);
    for (const password of ['short1A', 'alllowercase123', 'ALLUPPERCASE123', 'NoDigitsHereAtAll', 12345678901]) {
      const r = await anon.post('/api/auth/register', { email: 'p@family.test', password, givenName: 'P', familyName: 'W', inviteCode: code });
      expect(r.status).toBe(400);
      expect(r.body.error).toBe('weak_password');
    }
    expect((await anon.post('/api/auth/register', { email: 'not an email', password: PASSWORD, givenName: 'P', familyName: 'W', inviteCode: code })).body.error).toBe('invalid_input');
    expect((await anon.post('/api/auth/register', { email: 'p@family.test', password: PASSWORD, givenName: '<b>P</b>', familyName: 'W', inviteCode: code })).body.error).toBe('invalid_input');
  });

  it('always says ok to forgot and resend, and resets a password only with the emailed code', async () => {
    const { t, code } = await world();
    await signUpRelative(t, code, 'rel@family.test');
    // (with an authenticator app: a mailbox that is the second step as well gets no reset code)
    const app = new Client(t.app);
    await signIn(t, app, 'rel@family.test');
    const key = await app.post('/api/auth/app/setup');
    await app.post('/api/auth/app/verify', { code: totpNow(key.body.secret, t.now()) });
    const anon = new Client(t.app);
    for (const email of ['rel@family.test', 'nobody@family.test', 'garbage', undefined]) {
      expect((await anon.post('/api/auth/forgot', { email })).body).toEqual({ ok: true });
      expect((await anon.post('/api/auth/resend', { email })).body).toEqual({ ok: true });
    }
    const resetCode = t.auth.lastCode('rel@family.test')!;
    expect((await anon.post('/api/auth/reset', { email: 'rel@family.test', code: resetCode === '000000' ? '111111' : '000000', password: 'Brand-New-Pass-2' })).status).toBe(400);
    expect((await anon.post('/api/auth/reset', { email: 'nobody@family.test', code: resetCode, password: 'Brand-New-Pass-2' })).body.error).toBe('invalid_code');
    expect((await anon.post('/api/auth/reset', { email: 'rel@family.test', code: resetCode, password: 'weak' })).body.error).toBe('weak_password');
    expect((await anon.post('/api/auth/reset', { email: 'rel@family.test', code: resetCode, password: 'Brand-New-Pass-2' })).body).toEqual({ ok: true });
    expect((await anon.post('/api/auth/login', { email: 'rel@family.test', password: PASSWORD })).status).toBe(401);
    expect((await anon.post('/api/auth/login', { email: 'rel@family.test', password: 'Brand-New-Pass-2' })).status).toBe(200);
  });

  it('has no list of emails that may walk in: the first admin registers with an invite like everyone, and is made admin afterwards', async () => {
    const t = makeApp();
    const c = new Client(t.app);
    // no invite, no registration, whoever asks
    expect((await c.post('/api/auth/register', { email: ADMIN_EMAIL, password: PASSWORD, givenName: 'Ada', familyName: 'Admin' })).body.error).toBe('invite_invalid');
    expect(await t.auth.listUsers()).toEqual([]);
    // the bootstrap: one invite for a chosen person, made from outside (scripts/db-bootstrap-admin.ts) …
    const code = await inviteFor(t, 'mia', 'script:bootstrap', 3);
    expect((await c.post('/api/auth/register', { email: ADMIN_EMAIL, password: PASSWORD, givenName: 'Ada', familyName: 'Admin', inviteCode: code })).status).toBe(200);
    expect((await c.post('/api/auth/confirm', { email: ADMIN_EMAIL, code: t.auth.lastCode(ADMIN_EMAIL), password: PASSWORD })).status).toBe(200);
    const first = await signIn(t, c, ADMIN_EMAIL);
    expect(first.body.user).toMatchObject({ isAdmin: false, personId: 'mia' });
    expect((await c.get('/api/admin/invites')).status).toBe(403);
    // … then the make-admin step (the admins group of the identity provider), and a fresh sign-in
    await t.auth.setAdmin(first.body.user.sub, true);
    const again = new Client(t.app);
    expect((await signIn(t, again, ADMIN_EMAIL)).body.user.isAdmin).toBe(true);
    expect((await again.get('/api/admin/invites')).status).toBe(200);
    expect((await t.app.deps.profiles.get(first.body.user.sub, { fresh: true })).role).toBe('admin');
  });
});

describe('registration cannot be hijacked', () => {
  it('a confirmation only counts in the browser that registered, and an address someone else typed is free again when its code has run out', async () => {
    const { t, code } = await world();
    const email = 'victim@family.test';

    // someone with an invite registers the victim's address with a password they know
    const attacker = new Client(t.app);
    await attacker.post('/api/auth/register', { email, password: 'Attacker-Pass-1', givenName: 'Mal', familyName: 'Lory', inviteCode: code });

    // the real owner registers from their own browser: not over what waits (nobody can tell the two apart), but
    // once its code has run out, unused because it went to the owner's mailbox
    const victim = new Client(t.app);
    const typed = t.auth.lastCode(email);
    await victim.post('/api/auth/register', { email, password: PASSWORD, givenName: 'Vic', familyName: 'Tim', inviteCode: await inviteFor(t, 'uma') });
    expect(t.auth.lastCode(email)).toBe(typed);
    t.advance(24 * 3600_000 + 1000);
    expect((await victim.post('/api/auth/register', { email, password: PASSWORD, givenName: 'Vic', familyName: 'Tim', inviteCode: await inviteFor(t, 'lee') })).status).toBe(200);
    const emailed = t.auth.lastCode(email)!;

    // even with the code, the attacker's browser cannot confirm
    expect((await attacker.post('/api/auth/confirm', { email, code: emailed, password: PASSWORD })).status).toBe(400);
    // nor can a browser with no registration cookie
    expect((await new Client(t.app).post('/api/auth/confirm', { email, code: emailed, password: PASSWORD })).status).toBe(400);
    // the owner can
    expect((await victim.post('/api/auth/confirm', { email, code: emailed, password: PASSWORD })).status).toBe(200);

    // and the account has the owner's password and names, not the attacker's
    expect((await attacker.post('/api/auth/login', { email, password: 'Attacker-Pass-1' })).status).toBe(401);
    const login = await signIn(t, victim, email);
    expect(login.body.user).toMatchObject({ givenName: 'Vic', familyName: 'Tim' });
  });
});

describe('sessions over time', () => {
  it('expires after an hour, refreshes with the refresh cookie, and ends on logout', async () => {
    const { t, code } = await world();
    const c = await signUpRelative(t, code, 'rel@family.test');
    expect((await c.get('/api/me')).status).toBe(200);

    t.advance(3601_000);
    const expired = await c.get('/api/me');
    expect(expired.status).toBe(401);
    expect(expired.body.error).toBe('expired');

    const oldId = c.cookie('fh_id');
    const refreshed = await c.post('/api/auth/refresh');
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.user.email).toBe('rel@family.test');
    expect(refreshed.setCookies.some((s) => /^fh_id=[^;]+; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=3600$/.test(s))).toBe(true);
    expect(c.cookie('fh_id')).not.toBe(oldId);
    expect((await c.get('/api/me')).status).toBe(200);

    const rt = c.cookie('fh_rt')!;
    const out = await c.post('/api/auth/logout');
    expect(out.status).toBe(200);
    expect(out.setCookies).toEqual(['fh_id=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0', 'fh_rt=; HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=0']);
    expect((await c.get('/api/me')).status).toBe(401);
    // the refresh token was revoked, not just forgotten by the browser
    c.jar.set('fh_rt', { value: rt, path: '/api/auth' });
    const replay = await c.post('/api/auth/refresh');
    expect(replay.status).toBe(401);
  });

  it('refuses refresh without a cookie and only sends the refresh cookie to /api/auth', async () => {
    const { t, code } = await world();
    expect((await new Client(t.app).post('/api/auth/refresh')).status).toBe(401);
    const c = await signUpRelative(t, code, 'rel@family.test');
    expect(c.jar.get('fh_rt')?.path).toBe('/api/auth');
    expect(c.jar.get('fh_id')?.path).toBe('/');
  });
});

describe('only administrators invite', () => {
  it('every invite route is admin-only: 403 for a signed-in relative, 401 signed out, and nothing else touches invites', async () => {
    const { t, admin, code } = await world();
    const relative = await signUpRelative(t, code, 'rel@family.test');
    const made = (await admin.post('/api/admin/invites', { personId: 'lee', expiresDays: 7 })).body.invite;

    const inviteRoutes = routes.filter((r) => /invite/i.test(r.path) && r.access !== 'public');
    expect(inviteRoutes.map((r) => `${r.method} ${r.path} ${r.access}`).sort()).toEqual(['DELETE /api/admin/invites/:id admin', 'GET /api/admin/invites admin', 'POST /api/admin/invites admin', 'POST /api/admin/invites/:id/link admin', 'POST /api/admin/invites/:id/send admin', 'POST /api/admin/invites/email admin']);
    // no tool a relative's assistant is offered makes, lists or revokes one; an administrator's may, for one person,
    // once they have allowed it (test/mcp-admin.test.ts)
    expect(TOOLS.filter((x) => !x.adminOnly && /invite/i.test(x.name + JSON.stringify(x.inputSchema)))).toEqual([]);
    expect(TOOLS.filter((x) => x.adminOnly && /invite/.test(x.name)).map((x) => x.name)).toEqual(['list_invites', 'create_invite', 'revoke_invite']);

    for (const [method, path, body] of [
      ['GET', '/api/admin/invites', undefined],
      ['POST', '/api/admin/invites', { personId: 'lee', expiresDays: 7 }],
      ['POST', '/api/admin/invites', { personId: 'lee', expiresDays: 365 }],
      ['POST', `/api/admin/invites/${made.id}/link`, {}],
      ['POST', '/api/admin/invites/email', { personId: 'lee', email: 'lee@example.org', expiresDays: 7 }],
      ['POST', `/api/admin/invites/${made.id}/send`, {}],
      ['DELETE', `/api/admin/invites/${made.id}`, undefined],
      ['PATCH', `/api/admin/invites/${made.id}`, { expiresDays: 365 }],
      ['PUT', `/api/admin/invites/${made.id}`, { expiresDays: 365 }],
    ] as const) {
      const asRelative = await relative.send(method, path, body);
      expect([403, 404, 405], `${method} ${path}`).toContain(asRelative.status);
      if (method !== 'PATCH' && method !== 'PUT') expect(asRelative.status, `${method} ${path}`).toBe(403);
      const signedOut = await new Client(t.app).send(method, path, body);
      expect([401, 404, 405], `${method} ${path}`).toContain(signedOut.status);
      if (method !== 'PATCH' && method !== 'PUT') expect(signedOut.status, `${method} ${path}`).toBe(401);
    }
    // nothing was made, revoked or extended by any of that
    const list = (await admin.get('/api/admin/invites')).body.invites as { id: string; status: string; expiresAt: number }[];
    expect(list.map((i) => i.status).sort()).toEqual(['unused', 'used']);
    expect(list.find((i) => i.id === made.id)!.expiresAt).toBe(made.expiresAt);
    // and an invite cannot be made or changed through any other door a member has
    expect((await relative.patch('/api/me', { inviteCode: 'X' })).status).toBe(400);
  });

  it('an invite is for one named person, and the list says what became of each', async () => {
    const { t, admin, code } = await world();
    const adminSub = (await admin.get('/api/me')).body.user.sub as string;
    // for someone who could hold an account, and nothing but a person, a note and a number of days
    for (const body of [{}, { personId: 'nobody' }, { personId: 'gus' }, { personId: 'kit' }, { personId: '../x' }, { label: 'Cousins' }]) {
      const r = await admin.post('/api/admin/invites', body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.body.error).toBe('invalid_person');
    }
    for (const body of [{ personId: 'lee', maxUses: 25 }, { personId: 'lee', code: 'FAMILYCODE23' }, { personId: 'lee', uses: 0 }, { personId: 'lee' }, { personId: 'lee', expiresDays: 31 }, { personId: 'lee', expiresDays: 366 }, { personId: 'lee', expiresDays: 1.5 }]) {
      expect((await admin.post('/api/admin/invites', body)).body.error, JSON.stringify(body)).toBe('invalid_input');
    }

    const created = await admin.post('/api/admin/invites', { personId: 'lee', label: 'By post', expiresDays: 14 });
    expect(created.status).toBe(200);
    const invite = created.body.invite;
    expect(invite).toMatchObject({ personId: 'lee', personName: 'Lee Alder', label: 'By post', status: 'unused', createdBy: adminSub, usedBy: null, usedAt: null, expiresAt: Math.floor(t.now() / 1000) + 14 * 86400 });
    expect(invite.code).toMatch(/^[A-HJKMNP-Z2-9]{12}$/);
    expect(t.log.find((l) => l.event === 'invite_created' && l.fields?.invite === invite.id)?.fields).toEqual({ invite: invite.id, by: adminSub });
    expect(JSON.stringify(t.log)).not.toContain(invite.code);

    // the list gives the code of an invite that can still be used (the link can be copied again), and of no other
    const listed = await admin.get('/api/admin/invites');
    expect(listed.body.invites.map((i: { code?: string }) => i.code).sort()).toEqual([code, invite.code].sort());
    expect(listed.body.invites.map((i: { personId: string; status: string }) => [i.personId, i.status]).sort()).toEqual([['bea', 'unused'], ['lee', 'unused']]);

    // registering with it makes the account of that person, already confirmed, at the first sign-in
    t.advance(60_000);
    const lee = await signUpRelative(t, invite.code, 'lee@family.test', 'Lee', 'Alder');
    const me = (await lee.get('/api/me')).body.user;
    expect(me).toMatchObject({ personId: 'lee', linkStatus: 'confirmed', researchConsent: false });
    expect(await t.app.deps.profiles.get(me.sub, { fresh: true })).toMatchObject({ personId: 'lee', linkStatus: 'confirmed', linkDecidedBy: adminSub, invitedBy: adminSub, status: 'active' });
    expect(t.log.find((l) => l.event === 'registered')?.fields).toEqual({ sub: me.sub, personId: 'lee', invite: invite.id });
    const used = (await admin.get('/api/admin/invites')).body.invites.find((i: { id: string }) => i.id === invite.id);
    expect(used).toMatchObject({ status: 'used', usedBy: 'lee@family.test' });
    expect(typeof used.usedAt).toBe('string');
    expect(used.code).toBeUndefined();
    expect((await admin.get('/api/admin/users')).body.find((u: { email: string }) => u.email === 'lee@family.test')).toMatchObject({ personId: 'lee', linkStatus: 'confirmed' });
    // an admin can take the link away: the account is unlinked, and stays so at its next sign-in
    expect((await admin.post(`/api/admin/users/${me.sub}/link`, { confirm: false })).body).toEqual({ ok: true, personId: null, linkStatus: 'none' });
    t.advance(60_000);
    expect((await signIn(t, new Client(t.app), 'lee@family.test')).body.user).toMatchObject({ personId: null, linkStatus: 'none', unlinked: true, settled: false });

    // a used invite cannot be revoked (the account is what is left to manage); an unused one can, once
    expect((await admin.del(`/api/admin/invites/${invite.id}`)).body.error).toBe('invite_used');
    const spare = listed.body.invites.find((i: { personId: string }) => i.personId === 'bea');
    expect((await admin.del(`/api/admin/invites/${spare.id}`)).status).toBe(200);
    expect((await admin.del('/api/admin/invites/0000000000000000')).status).toBe(404);
    expect((await admin.del(`/api/admin/invites/${invite.code}`)).status).toBe(404); // a code is not an id
    expect((await admin.get('/api/admin/invites')).body.invites.map((i: { status: string }) => i.status).sort()).toEqual(['revoked', 'used']);
  });
});

describe('admin: users', () => {
  it('lists users for admins only, with their link and consent, and never to anyone else', async () => {
    const { t, admin, code } = await world();
    const c = await signUpRelative(t, code, 'lee@family.test', 'Lee', 'Alder');
    await claim(c, 'lee');
    await c.patch('/api/me', { researchConsent: true });
    const users = await admin.get('/api/admin/users');
    expect(users.status).toBe(200);
    expect(users.body).toHaveLength(2);
    const lee = users.body.find((u: { email: string }) => u.email === 'lee@family.test');
    expect(lee).toMatchObject({ name: 'Lee Alder', status: 'CONFIRMED', isAdmin: false, personId: 'lee', personName: 'Lee Alder', linkStatus: 'confirmed', researchConsent: true });
    expect(typeof lee.researchConsentAt).toBe('string');
    // when the account last signed in
    expect(lee.lastSeenAt).toBe(new Date(t.now()).toISOString());
    const self = users.body.find((u: { email: string }) => u.email === ADMIN_EMAIL);
    // every account is someone in the tree, the admin's too
    expect(self).toMatchObject({ isAdmin: true, personId: 'mia', linkStatus: 'confirmed', researchConsent: false, researchConsentAt: null });
    // a registration that is waiting for its code is listed as such
    await new Client(t.app).post('/api/auth/register', { email: 'slow@family.test', password: PASSWORD, givenName: 'S', familyName: 'L', inviteCode: await inviteFor(t, 'uma') });
    expect((await admin.get('/api/admin/users')).body.find((u: { email: string }) => u.email === 'slow@family.test')).toMatchObject({ status: 'PENDING', personId: 'uma', lastSeenAt: null });
    expect(JSON.stringify(users.body)).not.toMatch(/password|salt|hash/i);
  });

  it('makes and unmakes admins; the change reaches a signed-in user at their next refresh', async () => {
    const { t, admin, code } = await world();
    const c = await signUpRelative(t, code, 'rel@family.test');
    const sub = (await c.get('/api/me')).body.user.sub as string;
    expect((await c.get('/api/admin/invites')).status).toBe(403);

    t.advance(5000);
    expect((await admin.post(`/api/admin/users/${sub}/admin`, { isAdmin: true })).status).toBe(200);
    t.advance(5000);
    // the old token (without the group) is no longer accepted as-is: refresh, then it works
    expect((await c.get('/api/admin/invites')).body.error).toBe('expired');
    expect((await c.post('/api/auth/refresh')).body.user.isAdmin).toBe(true);
    expect((await c.get('/api/admin/invites')).status).toBe(200);

    t.advance(5000);
    expect((await admin.post(`/api/admin/users/${sub}/admin`, { isAdmin: false })).status).toBe(200);
    t.advance(5000);
    // the token that still says "admins" is refused straight away
    expect((await c.get('/api/admin/invites')).status).toBe(401);
    await c.post('/api/auth/refresh');
    expect((await c.get('/api/admin/invites')).status).toBe(403);
  });

  it('disables an account: its session, refresh token and personal tokens all stop', async () => {
    const { t, admin, code } = await world();
    const c = await signUpRelative(t, code, 'rel@family.test');
    const sub = (await c.get('/api/me')).body.user.sub as string;
    const pat = (await c.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
    const bearer = { method: 'POST', path: '/mcp', query: {}, headers: { authorization: `Bearer ${pat}` }, cookies: {}, body: null };
    expect((await t.app.deps.bearerUser(bearer))?.sub).toBe(sub);

    expect((await admin.post(`/api/admin/users/${sub}/disable`, { disabled: true })).status).toBe(200);
    expect((await c.get('/api/me')).status).toBe(401);
    expect((await c.post('/api/auth/refresh')).status).toBe(401);
    expect(await t.app.deps.bearerUser(bearer)).toBeNull();
    expect((await new Client(t.app).post('/api/auth/login', { email: 'rel@family.test', password: PASSWORD })).status).toBe(401);
    expect((await admin.get('/api/admin/users')).body.find((u: { sub: string }) => u.sub === sub).status).toBe('DISABLED');

    expect((await admin.post(`/api/admin/users/${sub}/disable`, { disabled: false })).status).toBe(200);
    expect((await new Client(t.app).post('/api/auth/login', { email: 'rel@family.test', password: PASSWORD })).status).toBe(200);
    expect(await t.app.deps.bearerUser(bearer)).toBeNull(); // revoked tokens do not come back
  });

  it('refuses changes to oneself, unknown users and malformed input', async () => {
    const { admin } = await world();
    const me = (await admin.get('/api/me')).body.user.sub as string;
    // the only administrator cannot be unmade from inside the app, by themselves or by anyone
    expect((await admin.post(`/api/admin/users/${me}/admin`, { isAdmin: false })).body.error).toBe('last_admin');
    expect((await admin.post(`/api/admin/users/${me}/admin`, { isAdmin: true })).body.error).toBe('cannot_change_self');
    expect((await admin.post(`/api/admin/users/${me}/disable`, { disabled: true })).body.error).toBe('cannot_change_self');
    expect((await admin.post('/api/admin/users/00000000-0000-4000-8000-000000000000/admin', { isAdmin: true })).status).toBe(404);
    expect((await admin.post('/api/admin/users/not-a-sub/disable', { disabled: true })).status).toBe(404);
    expect((await admin.post(`/api/admin/users/${me}/admin`, { isAdmin: 'yes' })).status).toBe(400);
  });
});

describe('account', () => {
  it('updates names and birth surname, and validates the person link', async () => {
    const { t, code } = await world();
    const c = await signUpRelative(t, code, 'rel@family.test', 'Rel', 'Ative');
    const r = await c.patch('/api/me', { givenName: '  Rhea ', birthSurname: 'Marsh' });
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ givenName: 'Rhea', familyName: 'Ative', birthSurname: 'Marsh' });
    expect((await c.get('/api/me')).body.user.givenName).toBe('Rhea');

    // who the account is in the tree came with the invite, and is not the member's to change
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: 'bea', linkStatus: 'confirmed' });
    for (const personId of ['lee', 'bea', 'nobody', null, '']) {
      const refused = await c.patch('/api/me', { personId });
      expect(refused.status, String(personId)).toBe(410);
      expect(refused.body.error).toBe('link_by_admin');
    }
    expect((await c.patch('/api/me', { personId: 'lee', givenName: 'Sneaky' })).status).toBe(410);
    expect((await c.patch('/api/me', { linkStatus: 'confirmed' })).status).toBe(400);
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: 'bea', linkStatus: 'confirmed', givenName: 'Rhea' });

    expect((await c.patch('/api/me', { isAdmin: true })).status).toBe(400);
    expect((await c.patch('/api/me', { email: 'other@family.test' })).status).toBe(400);
    expect((await c.patch('/api/me', { givenName: '<script>' })).status).toBe(400);
    expect((await c.patch('/api/me', { researchConsent: 'yes' })).status).toBe(400);
    expect((await c.get('/api/me')).body.user.isAdmin).toBe(false);
  });

  it('creates, lists and deletes personal tokens; the token text is shown once and never stored', async () => {
    const { t, code } = await world();
    const c = await signUpRelative(t, code, 'rel@family.test');
    const other = await signUpRelative(t, code, 'other@family.test');
    const made = await c.post('/api/me/tokens', { label: 'Research agent' });
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ label: 'Research agent' });
    expect(made.body.token).toMatch(/^fhp_/);

    const list = await c.get('/api/me/tokens');
    expect(list.body).toEqual([expect.objectContaining({ id: made.body.id, label: 'Research agent', lastUsed: null })]);
    expect(JSON.stringify(list.body)).not.toContain(made.body.token);
    expect(JSON.stringify(await t.kv.get(`TOKEN#${hashToken(made.body.token)}`, 'META'))).not.toContain(made.body.token);
    expect((await other.get('/api/me/tokens')).body).toEqual([]);

    expect((await other.del(`/api/me/tokens/${made.body.id}`)).status).toBe(404);
    expect((await c.del(`/api/me/tokens/${made.body.id}`)).status).toBe(200);
    expect((await c.get('/api/me/tokens')).body).toEqual([]);
    expect((await c.post('/api/me/tokens', { label: '' })).status).toBe(400);
  });
});

describe('research consent gates suggestions', () => {
  /** `cousin` is the account of lee (a living cousin), `other` the account of bea. Nobody has consented to anything. */
  async function family() {
    const w = await world();
    const cousin = await signUpRelative(w.t, await inviteFor(w.t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
    const other = await signUpRelative(w.t, w.code, 'other@family.test', 'Olive', 'Other');
    return { ...w, cousin, other };
  }
  const closed = { error: 'branch_closed', message: BRANCH_CLOSED_MESSAGE };
  const pending = async (t: TestApp) => t.db.query("SELECT id FROM fh.suggestion WHERE status = 'pending'");

  it('accepts direct-line anchors from anyone', async () => {
    const { other } = await family();
    for (const id of ['gus', 'ned', 'zed', 'ray', 'rex']) {
      const r = await other.post('/api/suggestions', suggestion(id));
      expect(r.status, id).toBe(200);
    }
  });

  it('refuses a closed cousin branch with 403 branch_closed and the explanation', async () => {
    const { other, cousin, t } = await family();
    // having an account in a branch opens nothing: its member has to say so (bea is other's own entry: below)
    for (const id of ['lee', 'hal', 'pip', 'fay', 'uma', 'kit']) {
      const r = await other.post('/api/suggestions', suggestion(id));
      expect(r.status, id).toBe(403);
      expect(r.body).toEqual(closed);
    }
    expect(closed.message).toBe(
      'No one in this branch of the family has approved research yet. A relative in this branch can register, link themselves in the tree and switch on research consent on their account page.',
    );
    expect((await other.get('/api/suggestions?mine=1')).body.suggestions).toEqual([]);
    expect(await pending(t)).toEqual([]);
    // what a member sends about their own entry needs nobody's consent: other's account is bea's
    expect((await other.get('/api/me')).body.user.personId).toBe('bea');
    expect((await other.post('/api/suggestions', suggestion('bea'))).status).toBe(200);
    expect((await cousin.post('/api/suggestions', suggestion('bea'))).body).toEqual(closed);
  });

  it('is off until the member switches it on, and a member cannot choose who they are', async () => {
    const { cousin } = await family();
    expect((await cousin.get('/api/me')).body.user).toMatchObject({ personId: 'lee', linkStatus: 'confirmed', researchConsent: false, researchConsentAt: null });
    // "this is me" is an administrator's decision (the invite), not a field of the profile
    for (const personId of ['hal', 'lee', null]) {
      const r = await cousin.patch('/api/me', { personId });
      expect(r.status).toBe(410);
      expect(r.body.error).toBe('link_by_admin');
    }
    expect((await cousin.patch('/api/me', { researchConsent: 'yes' })).status).toBe(400);
    const on = await cousin.patch('/api/me', { researchConsent: true });
    expect(on.body.user).toMatchObject({ personId: 'lee', linkStatus: 'confirmed', researchConsent: true });
    expect(typeof on.body.user.researchConsentAt).toBe('string');
  });

  it("opens the cousin's branch to other users once the cousin consents, and closes it again when consent is switched off", async () => {
    const { t, cousin, other } = await family();
    expect((await other.get('/api/research/open')).body).toEqual({ directLine: true, branches: [] });
    await cousin.patch('/api/me', { researchConsent: true });
    const since = (await cousin.get('/api/me')).body.user.researchConsentAt as string;
    expect((await other.get('/api/research/open')).body).toEqual({ directLine: true, branches: [{ personId: 'lee', name: 'Lee Alder', since }] });

    // lee, his ancestors, his descendants and their spouses; never an account or an email
    for (const id of ['lee', 'hal', 'fay', 'pip', 'roo', 'uma']) {
      const scope = (await other.get(`/api/research/scope?personId=${id}`)).body;
      expect(scope, id).toEqual({ open: true, reason: 'consented', via: { personId: 'lee', name: 'Lee Alder' } });
      expect((await other.post('/api/suggestions', suggestion(id))).status, id).toBe(200);
    }
    expect(JSON.stringify((await other.get('/api/people/hal')).body.research)).not.toContain('@');
    // other branches stay closed
    for (const id of ['wren', 'kit']) expect((await other.post('/api/suggestions', suggestion(id))).body, id).toEqual(closed);

    // switching it off closes the branch for the next submission at once; what is pending stays for the admin
    t.advance(1000);
    await cousin.patch('/api/me', { researchConsent: false });
    expect((await other.post('/api/suggestions', suggestion('hal'))).body).toEqual(closed);
    expect((await other.get('/api/research/open')).body.branches).toEqual([]);
    expect(await pending(t)).toHaveLength(6);
  });

  it('gives admins no bypass: refused on a closed branch, accepted on direct-line and consented anchors', async () => {
    const { admin, cousin } = await family();
    expect((await admin.get('/api/me')).body.user.isAdmin).toBe(true);
    expect((await admin.post('/api/suggestions', suggestion('hal'))).body).toEqual(closed);
    expect((await admin.post('/api/suggestions', suggestion('bea'))).body).toEqual(closed);
    expect((await admin.post('/api/suggestions', suggestion('gus'))).status).toBe(200);
    // an admin cannot switch someone else's consent on, by any route
    const sub = (await cousin.get('/api/me')).body.user.sub as string;
    for (const [method, path, body] of [
      ['PATCH', `/api/admin/users/${sub}`, { researchConsent: true }],
      ['POST', `/api/admin/users/${sub}/consent`, { researchConsent: true }],
      ['POST', `/api/admin/users/${sub}/link`, { confirm: true, researchConsent: true }],
    ] as const) {
      await admin.send(method, path, body);
      expect((await cousin.get('/api/me')).body.user.researchConsent, path).toBe(false);
    }
    expect((await admin.post('/api/suggestions', suggestion('hal'))).body).toEqual(closed);
    // the admin's own consent opens the admin's own branch (mia: her husband jan's line is direct anyway) and nothing else
    await admin.patch('/api/me', { researchConsent: true });
    expect((await admin.post('/api/suggestions', suggestion('hal'))).body).toEqual(closed);
    // once the member of that branch says so, it is open to the admin like to everyone
    await cousin.patch('/api/me', { researchConsent: true });
    expect((await admin.post('/api/suggestions', suggestion('hal'))).status).toBe(200);
    // and approving is still a separate act: nothing joined the record by being accepted for review
    expect((await admin.get('/api/people/hal')).body.person.changes).toBeUndefined();
  });

  it('follows the account: an admin moving the link moves the open branch, and disabling the account closes it', async () => {
    const { admin, cousin, other } = await family();
    const sub = (await cousin.get('/api/me')).body.user.sub as string;
    await cousin.patch('/api/me', { researchConsent: true });
    expect((await other.post('/api/suggestions', suggestion('hal'))).status).toBe(200);

    // one account per person, and only someone living who is not a child
    expect((await admin.post(`/api/admin/users/${sub}/link`, { set: 'bea' })).body.error).toBe('person_taken');
    for (const set of ['gus', 'kit', 'nobody']) expect((await admin.post(`/api/admin/users/${sub}/link`, { set })).body.error).toBe('invalid_person');
    expect((await other.post(`/api/admin/users/${sub}/link`, { set: 'uma' })).status).toBe(403);
    expect((await admin.post(`/api/admin/users/${sub}/link`, { confirm: true, personId: 'uma' })).body.error).toBe('link_changed');
    expect((await admin.post(`/api/admin/users/${sub}/link`, { confirm: true })).body).toEqual({ ok: true, personId: 'lee', linkStatus: 'confirmed' });

    // the account becomes tom's: tom's branch is what its consent opens now
    expect((await admin.post(`/api/admin/users/${sub}/link`, { set: 'tom' })).body).toEqual({ ok: true, personId: 'tom', linkStatus: 'confirmed' });
    // the member is asked "Is this you?" again, and their consent (given as lee) is off until they give it as tom
    expect((await cousin.get('/api/me')).body.user).toMatchObject({ personId: 'tom', researchConsent: false, settled: false });
    expect((await cousin.get('/api/index')).body.error).toBe('identity_required');
    expect((await other.post('/api/suggestions', suggestion('kit'))).body).toEqual(closed);
    expect((await cousin.post('/api/setup/identity', { confirm: true })).body.settled).toBe(true);
    expect((await cousin.patch('/api/me', { researchConsent: true })).status).toBe(200);
    expect((await other.post('/api/suggestions', suggestion('hal'))).body).toEqual(closed);
    expect((await other.get('/api/research/open')).body.branches.map((b: { personId: string }) => b.personId)).toEqual(['tom']);
    expect((await other.post('/api/suggestions', suggestion('kit'))).status).toBe(200);

    // access taken away: the branch closes with it
    expect((await admin.post(`/api/admin/users/${sub}/disable`, { disabled: true })).status).toBe(200);
    expect((await other.post('/api/suggestions', suggestion('kit'))).body).toEqual(closed);
    expect((await cousin.get('/api/me')).status).toBe(401);
  });

  it('requires an anchor unless it is a story idea or general note that proposes nobody', async () => {
    const { other } = await family();
    const none = await other.post('/api/suggestions', suggestion(null));
    expect(none.status).toBe(400);
    expect(none.body.error).toBe('anchor_required');
    expect((await other.post('/api/suggestions', suggestion(null, { kind: 'new-person', proposed: { name: 'Someone' } }))).body.error).toBe('anchor_required');
    expect((await other.post('/api/suggestions', suggestion(null, { kind: 'other', proposed: { name: 'Someone' } }))).body.error).toBe('anchor_required');
    expect((await other.post('/api/suggestions', suggestion(null, { kind: 'story' }))).status).toBe(200);
    expect((await other.post('/api/suggestions', suggestion(null, { kind: 'other' }))).status).toBe(200);
    // a story about a closed person is still about that person
    expect((await other.post('/api/suggestions', suggestion('hal', { kind: 'story' }))).body).toEqual(closed);
    expect((await other.post('/api/suggestions', suggestion('nobody'))).status).toBe(404);
  });

  it('exposes the same check to the MCP module through deps, with no bypass', async () => {
    const { t, admin, cousin } = await family();
    const { deps } = t.app;
    expect(await deps.research.scope('hal')).toEqual({ open: false, reason: 'closed' });
    expect(await deps.research.scope('gus')).toEqual({ open: true, reason: 'direct-line' });
    expect(await deps.research.scope('nobody')).toBeNull();
    expect(await deps.research.open()).toEqual({ directLine: true, branches: [] });

    const adminUser = (await admin.get('/api/me')).body.user;
    expect(adminUser.isAdmin).toBe(true);
    await expect(deps.suggestions.create(adminUser, { ...suggestion('hal'), sources: agentSources }, { via: 'mcp' })).rejects.toMatchObject({ status: 403, code: 'branch_closed', message: BRANCH_CLOSED_MESSAGE });
    await cousin.patch('/api/me', { researchConsent: true });
    const made = await deps.suggestions.create(adminUser, { ...suggestion('hal'), sources: agentSources }, { via: 'mcp' });
    expect(made).toMatchObject({ status: 'pending', via: 'mcp', personId: 'hal' });
    // no tool a relative's assistant is offered approves, decides, invites or touches an account; and none at all, an
    // administrator's included, hides, removes, merges or undoes anything, or answers for someone's consent
    const names = TOOLS.map((tool) => tool.name);
    const ordinary = TOOLS.filter((tool) => !tool.adminOnly).map((tool) => tool.name);
    for (const word of ['approve', 'decide', 'review', 'invite', 'admin', 'account']) expect(ordinary.filter((n) => n.includes(word)), word).toEqual([]);
    for (const word of ['approve', 'admin', 'hide', 'remove', 'delete', 'merge', 'undo', 'consent']) expect(names.filter((n) => n.includes(word)), word).toEqual([]);
  });

  it('a hidden person is outside every scope: nothing can be suggested about someone members cannot see', async () => {
    const { admin, cousin, other } = await family();
    await cousin.patch('/api/me', { researchConsent: true });
    expect((await other.post('/api/suggestions', suggestion('hal'))).status).toBe(200);
    expect((await admin.post('/api/admin/hide', { kind: 'person', id: 'hal', reason: 'Asked by the family' })).status).toBe(200);
    expect((await other.post('/api/suggestions', suggestion('hal'))).status).toBe(404);
    expect((await admin.post('/api/suggestions', suggestion('hal'))).status).toBe(404);
  });
});


describe('parents, step-parents and adoptive parents', () => {
  it('never lets a step-parent or adoptive parent become a parent link', async () => {
    const { t, admin, code } = await world();
    const c = await signUpRelative(t, code, 'rel@family.test');
    expect((await c.post('/api/suggestions', suggestion('ike', { kind: 'addition', proposed: { parent: 'val' } }))).status).toBe(400);
    const sent = await c.post('/api/suggestions', suggestion('ike', { kind: 'addition', proposed: { parent: 'val', relation: 'adoptive-parent' } }));
    expect(sent.status).toBe(200);
    const id = sent.body.suggestion.id as string;

    const asParent = await admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve', patch: { op: 'set', personId: 'ike', fields: { parents: ['abe', 'val'] } } });
    expect(asParent.status).toBe(400);
    expect(asParent.body.error).toBe('invalid_patch');
    expect((await c.get('/api/people/ike')).body.person.parents).toEqual(['abe']);

    const asAdoptive = await admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve', patch: { op: 'set', personId: 'ike', fields: { adoptive: ['val'] } } });
    expect(asAdoptive.status).toBe(200);
    const ike = (await c.get('/api/people/ike')).body.person;
    expect(ike).toMatchObject({ parents: ['abe'], adoptive: ['val'], overlay: true });
    // the pedigree does not follow it
    expect((await c.get('/api/tree?root=ike&up=3&down=0')).body.people.map((p: { id: string }) => p.id)).toEqual(['ike', 'abe']);
  });
});

describe('reading the record', () => {
  async function reader() {
    const w = await world();
    return { ...w, c: await signUpRelative(w.t, w.code, 'rel@family.test') };
  }

  it('serves meta, stories and sources', async () => {
    const { c } = await reader();
    expect((await c.get('/api/meta')).body).toMatchObject({ title: 'Test family', rootNames: ['Kit', 'Wren'], people: 27, sources: 3 });
    const stories = await c.get('/api/stories');
    expect(stories.body).toEqual([expect.objectContaining({ slug: 'the-alders', title: 'The Alders' })]);
    expect(stories.body[0]).not.toHaveProperty('body');
    expect((await c.get('/api/stories/the-alders')).body.markdown).toBe('Once there were bees.');
    expect((await c.get('/api/stories/nope')).status).toBe(404);

    const sources = await c.get('/api/sources?q=cafe');
    expect(sources.body.total).toBe(1);
    expect(sources.body.sources[0]).toMatchObject({ n: 5, citedCount: 1, citedBy: [{ id: 'gus', name: 'Gus Alder' }] });
    expect((await c.get('/api/sources?kind=census')).body.sources.map((s: { n: number }) => s.n)).toEqual([2]);
    expect((await c.get('/api/sources?opened=1')).body.total).toBe(2);
    expect((await c.get('/api/sources?limit=1&offset=1')).body.sources.map((s: { n: number }) => s.n)).toEqual([2]);
  });

  it('passes the build\'s step relations (`steps`, `stepGen`) through the profile and the light index untouched', async () => {
    const { t, code } = await world();
    const c = await signUpRelative(t, code, 'steps@family.test');
    const raw = new Map(fixturePeople().map((p) => [p.id, p]));
    const index = (await c.get('/api/index')).body.people as { id: string; steps?: unknown; stepGen?: number }[];
    const light = new Map(index.map((p) => [p.id, p]));
    for (const id of ['sam', 'tom', 'otto', 'ike', 'val', 'gus']) {
      const full = (await c.get(`/api/people/${id}`)).body.person;
      expect(full.steps, id).toEqual(raw.get(id)!.steps);
      expect(full.stepGen, id).toEqual(raw.get(id)!.stepGen);
      expect(light.get(id)!.steps, id).toEqual(raw.get(id)!.steps);
      expect(light.get(id)!.stepGen, id).toEqual(raw.get(id)!.stepGen);
    }
    // all three kinds survive: a step-parent, an earlier marriage, and one with no order known
    expect(light.get('sam')!.steps).toEqual([{ id: 'val', via: 'abe', kind: 'step' }]);
    expect(light.get('tom')!.steps).toEqual([{ id: 'rex', via: 'ivy', kind: 'earlier' }]);
    expect(light.get('ike')!.steps).toEqual([{ id: 'val', via: 'abe' }]);
    expect(light.get('val')!.stepGen).toBe(5);
    // search and sub-tree results are the same light records
    expect((await c.get('/api/search?q=sam%20alder')).body.people[0].steps).toEqual([{ id: 'val', via: 'abe', kind: 'step' }]);
    const tree = (await c.get('/api/tree?root=tom&up=3')).body.people as { id: string; steps?: unknown }[];
    expect(tree.find((p) => p.id === 'tom')!.steps).toEqual([{ id: 'rex', via: 'ivy', kind: 'earlier' }]);
    // an approved patch cannot set them: they are derived by the build
    expect(Object.keys(raw.get('gus')!)).not.toContain('steps');
  });

  it('serves the index with an ETag and answers 304 when it has not changed', async () => {
    const { c } = await reader();
    const first = await c.get('/api/index');
    expect(first.status).toBe(200);
    expect(first.headers.etag).toBe(`"${first.body.etag}"`);
    expect(first.headers['cache-control']).toBe('private, no-cache');
    expect(first.body.people).toHaveLength(27);
    expect(first.body.people[0]).toHaveProperty('q');
    for (const p of first.body.people) for (const k of ['bio', 'timeline', 'src', 'summary', 'media', 'aka']) expect(p).not.toHaveProperty(k);

    for (const tag of [first.headers.etag, first.body.etag, `W/${first.headers.etag}`]) {
      const again = await c.get('/api/index', { headers: { 'if-none-match': tag } });
      expect(again.status).toBe(304);
      expect(again.raw.body).toBeUndefined();
    }
    expect((await c.get('/api/index', { headers: { 'if-none-match': '"something-else"' } })).status).toBe(200);
  });

  it('serves sub-trees, relationships and places, validating every id', async () => {
    const { c } = await reader();
    const tree = await c.get('/api/tree?root=gus&up=2&down=1');
    expect(tree.body.root).toBe('gus');
    expect(Object.fromEntries(tree.body.people.map((p: { id: string; depth: number }) => [p.id, p.depth]))).toEqual({ gus: 0, ned: 1, ada: 1, sam: 2, eve: 2, tom: -1, bea: -1 });
    expect((await c.get('/api/tree?root=sam&up=99&down=0&leads=1')).body.people.map((p: { id: string }) => p.id)).toEqual(['sam', 'abe', 'zed']);
    expect((await c.get('/api/tree?root=nobody')).status).toBe(404);
    expect((await c.get('/api/tree')).status).toBe(404);

    expect((await c.get('/api/relationship?a=lee&b=kit')).body).toMatchObject({ label: '1st cousin once removed', inverse: '1st cousin once removed', path: ['lee', 'ray', 'ned', 'gus', 'tom', 'kit'] });
    expect((await c.get('/api/relationship?a=nil&b=kit')).body).toMatchObject({ label: null, tie: null });
    expect((await c.get('/api/relationship?a=nobody&b=kit')).status).toBe(404);

    const places = await c.get('/api/places');
    expect(places.body).toMatchObject({ total: 7, unknown: 4 }); // the unproven zed is left off the map
    expect(places.body.countries[0]).toMatchObject({ cc: 'GB', count: 4, guess: 1 });
    expect((await c.get('/api/places?scope=all&from=1950&to=1960')).body.total).toBe(3);
    expect((await c.get('/api/places?scope=everyone')).status).toBe(400);
    expect((await c.get('/api/places?from=abc')).status).toBe(400);
    // the globe's dataset: one nameless row per kind of birth, adding up to the same counts
    const births = await c.get('/api/places/births');
    expect(births.status).toBe(200);
    expect(Object.keys(births.body).sort()).toEqual(['names', 'rows', 'then', 'v']);
    const rows = births.body.rows as [number, string, string, number, number, number][];
    expect(rows.filter((r) => r[1] && r[4] & 2).reduce((t, r) => t + r[5], 0)).toBe(7);
    expect(rows.filter((r) => !r[1] && r[4] & 2).reduce((t, r) => t + r[5], 0)).toBe(4);
    expect(rows).toContainEqual([1950, 'GB', 'ENG', births.body.then.indexOf('United Kingdom'), 2, 1]);
    expect(JSON.stringify(births.body)).not.toMatch(/Alder|"gus"/);
    expect((await c.get('/api/search?country=GB&region=WLS')).body.people.map((p: { id: string }) => p.id)).toEqual(['ada']);
  });

  it('search counts sides, direct ancestors and nearness from the signed-in member', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test');
    const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test');
    const found = async (c: Client, query: string): Promise<string[]> => (await c.get(`/api/search?limit=200&${query}`)).body.people.map((p: { id: string }) => p.id);

    // the same call, each member's own mother's and father's side
    expect((await found(bea, 'side=m')).sort()).toEqual(['ivy', 'otto', 'rex']);
    expect((await found(lee, 'side=m')).sort()).toEqual(['fay', 'hal']);
    expect(await found(lee, 'side=p')).toContain('gus');
    expect((await found(bea, 'ancestorsOnly=1')).slice(0, 2)).toEqual(['gus', 'ivy']);
    // Lee's parents, then on up, the other grandfather among them
    expect((await found(lee, 'ancestorsOnly=1')).slice(0, 2).sort()).toEqual(['fay', 'ray']);
    expect(await found(lee, 'ancestorsOnly=1')).toContain('hal');
    expect(await found(lee, 'ancestorsOnly=1')).not.toContain('gus');
    expect((await found(bea, 'q=alder')).slice(0, 3)).toEqual(['bea', 'gus', 'ivy']);
    expect((await found(lee, 'q=alder'))[0]).toBe('lee');
    // asking inside one person's tree is as it was, and the other orders are nobody's in particular
    expect((await found(lee, 'within=tom&relation=ancestors&q=alder&order=name'))).toEqual((await found(bea, 'within=tom&relation=ancestors&q=alder&order=name')));
    expect(await found(lee, 'order=born')).toEqual(await found(bea, 'order=born'));

    // a member whose person has left the record: the root children's side and generations, as before
    expect((await admin.post('/api/admin/hide', { kind: 'person', id: 'lee', reason: 'Asked by the family' })).status).toBe(200);
    expect((await found(lee, 'side=m')).sort()).toEqual(['ana', 'jan', 'mia']);
    expect((await found(lee, 'q=alder')).slice(0, 2).sort()).toEqual(['kit', 'wren']);
  });

  it('validates search input and caps limits', async () => {
    const { c } = await reader();
    expect((await c.get('/api/search?limit=100000')).body.people).toHaveLength(27);
    expect((await c.get('/api/search?limit=2&offset=1&order=name')).body.people.map((p: { name: string }) => p.name)).toEqual(['Ada Alder', 'Ana Alder']);
    expect((await c.get('/api/search?limit=-3')).body.people).toHaveLength(1);
    expect((await c.get('/api/search?within=nobody')).status).toBe(404);
    expect((await c.get('/api/search?relation=sideways')).status).toBe(400);
    expect((await c.get('/api/search?order=random')).status).toBe(400);
    expect((await c.get('/api/search?group=a%20b%27--')).status).toBe(400);
    expect((await c.get(`/api/search?q=${'x'.repeat(201)}`)).status).toBe(400);
    expect((await c.get('/api/people/nobody')).status).toBe(404);
    expect((await c.get('/api/people/..%2F..%2Fetc')).status).toBe(404);
  });

  it('returns living people and children exactly as the snapshot has them: nothing added, nothing held back', async () => {
    const { c } = await reader();
    const raw = new Map(fixturePeople().map((p) => [p.id, p]));
    // someone with only a name and links on record
    const lee = (await c.get('/api/people/lee')).body.person;
    expect(Object.keys(lee).sort()).toEqual(['gen', 'given', 'group', 'id', 'living', 'name', 'parents', 'rel', 'sex', 'side', 'spouses', 'src', 'status', 'surname', 'surnameAtBirth', 'unions', 'years'].sort());
    // a living adult and a child with details: the whole record, with its sources
    for (const id of ['bea', 'kit']) {
      const got = (await c.get(`/api/people/${id}`)).body;
      // what is added: a living person with a birth year on record has a lifespan to show, and the name in parts
      expect(got.person, id).toEqual({ ...withStory(raw.get(id)!), years: got.person.years, given: got.person.name.split(' ')[0], surname: 'Alder', surnameAtBirth: 'Alder' });
      expect(got.person.years, id).toMatch(/^\d{4} – now$/);
    }
    const bea = (await c.get('/api/people/bea')).body;
    expect(bea.person).toMatchObject({ living: 1, born: { d: '12 Mar 1975', p: 'Leeds, England' }, bio: ['Bea still keeps <b>bees</b>.'], summary: 'Keeps the family papers.' });
    expect(bea.sources.map((s: { n: number }) => s.n)).toEqual([1, 2]);
    expect((await c.get('/api/search?q=leeds')).body.people.map((p: { id: string }) => p.id).sort()).toEqual(['bea', 'gus', 'ned', 'sam']);
    // living people with a birthplace count on the map under "everyone"
    const all = (await c.get('/api/places?scope=all')).body;
    expect(all.countries.find((x: { cc: string }) => x.cc === 'GB').count).toBe(7);
  });

  it('redirects media to a presigned URL that is stable within the hour, for known files only', async () => {
    const { t, c } = await reader();
    const media = await c.get('/api/media');
    expect(media.body).toHaveLength(1); // the record without a servable file is dropped
    expect(media.body[0]).toMatchObject({ file: '/api/media/file/abc123.jpg', url: '/api/media/file/abc123.jpg', avatar: '/api/media/file/a0b1c2.jpg' });

    const first = await c.get('/api/media/file/abc123.jpg');
    expect(first.status).toBe(302);
    expect(first.headers['cache-control']).toBe('private, max-age=3000');
    expect(first.headers.location).toContain('media/abc123.jpg');
    expect(first.headers.location).toContain('X-Expires=7200');
    t.advance(20 * 60_000);
    expect((await c.get('/api/media/file/abc123.jpg')).headers.location).toBe(first.headers.location);
    t.advance(60 * 60_000);
    await c.post('/api/auth/refresh');
    expect((await c.get('/api/media/file/abc123.jpg')).headers.location).not.toBe(first.headers.location);
    expect((await c.get('/api/media/file/a0b1c2.jpg')).status).toBe(302);

    for (const name of ['unknown1.jpg', 'ABC123.jpg', 'abc123.png', 'abc123.jpg.exe', '..%2Fdata%2Fpeople.json', '%2e%2e%2fabc123.jpg', 'abc123.jpg%00', 'abc 123.jpg']) {
      expect((await c.get(`/api/media/file/${name}`)).status, name).toBe(404);
    }
    expect((await new Client(t.app).get('/api/media/file/abc123.jpg')).status).toBe(401);
  });

  it('picks up a new import of the research at once: the tree version moved', async () => {
    const { t, c } = await reader();
    const etag = (await c.get('/api/index')).body.etag;
    expect((await c.get('/api/index')).body.etag).toBe(etag);
    const raw = fixtureRaw();
    await reimport(t, { ...raw, people: raw.people.map((p) => (p.id === 'nil' ? { ...p, name: 'Nil Stonewall' } : p)) });
    const fresh = await c.get('/api/index');
    expect(fresh.body.etag).not.toBe(etag);
    expect((await c.get('/api/people/nil')).body.person.name).toBe('Nil Stonewall');
  });
});

describe('robustness', () => {
  it('rejects bodies that are not JSON objects or are too large', async () => {
    const { admin } = await world();
    expect((await admin.send('POST', '/api/admin/invites', '{not json')).status).toBe(400);
    expect((await admin.send('POST', '/api/admin/invites', '[1,2]')).status).toBe(400);
    expect((await admin.send('POST', '/api/admin/invites', '"text"')).status).toBe(400);
    expect((await admin.send('POST', '/api/suggestions', JSON.stringify({ details: 'x'.repeat(70_000) }))).status).toBe(413);
    expect((await admin.send('POST', '/api/suggestions')).status).toBe(400);
  });

  it('keeps the health check boring, and the MCP and OAuth entry points closed to anonymous callers', async () => {
    const { t } = await world();
    const anon = new Client(t.app);
    expect((await anon.get('/api/health')).body).toEqual({ ok: true });
    // (the placeholders that used to answer 501 here are implemented: test/mcp.test.ts, test/oauth.test.ts)
    const send = (method: string, path: string) => anon.send(method, path, method === 'POST' ? {} : undefined, { csrf: false, origin: null });
    expect((await send('POST', '/mcp')).status).toBe(401);
    expect((await send('GET', '/mcp')).status).toBe(405);
    // the same endpoint with a closing slash, and a robots file that names the machine endpoints as allowed
    expect((await send('POST', '/mcp/')).status).toBe(401);
    const robots = await send('GET', '/robots.txt');
    expect(robots.status).toBe(200);
    expect(String(robots.raw.body)).toBe('User-agent: *\nAllow: /mcp\nAllow: /oauth/\nAllow: /.well-known/\nAllow: /s/\nDisallow: /\n');
    expect((await send('POST', '/oauth/token')).status).toBe(400);
    expect((await send('GET', '/oauth/authorize')).status).toBe(400);
    expect((await send('GET', '/.well-known/oauth-authorization-server')).status).toBe(200);
    expect((await send('GET', '/oauth/nothing-here')).status).toBe(404);
  });

  it('never writes passwords, tokens, codes, emails or search text to the log', async () => {
    const { t, admin, code } = await world();
    const c = await signUpRelative(t, code, 'private.person@family.test', 'Priya', 'Vate');
    await c.get('/api/search?q=secretsearchterm');
    const pat = (await c.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
    await c.post('/api/suggestions', suggestion('gus', { details: 'confidentialdetailtext' }));
    await c.post('/api/auth/login', { email: 'private.person@family.test', password: 'Wrong-Password-1' });
    await admin.get('/api/admin/users');
    const lines = JSON.stringify(t.log);
    expect(t.log.length).toBeGreaterThan(10);
    for (const secret of [PASSWORD, 'Wrong-Password-1', pat, code, c.cookie('fh_id')!, c.cookie('fh_rt')!, 'private.person', 'secretsearchterm', 'confidentialdetailtext', 'Priya', ORIGIN]) {
      expect(lines.includes(secret), secret.slice(0, 12)).toBe(false);
    }
    expect(t.log.some((l) => l.event === 'request' && l.fields?.route === '/api/search' && l.fields?.status === 200)).toBe(true);
  });

  it('turns an unexpected failure into a generic 500', async () => {
    const { t, admin } = await world();
    t.db.query = async () => {
      throw new Error('table name and account id in here');
    };
    const r = await admin.get('/api/admin/invites');
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: 'internal', message: 'Something went wrong. Please try again.' });
    expect(JSON.stringify(t.log)).not.toContain('account id');
  });
});
