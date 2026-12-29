/**
 * A record that starts with nobody: a new deployment after its first migration, with one account, made in the user
 * pool as "Create user" in the Cognito console makes it. The first administrator gets in, adds themselves, their
 * family, and invites a relative; every page's reads answer on the way; and their ancestors are open for research.
 */
import { describe, expect, it } from 'vitest';
import { plantRoot } from '../src/core/roots';
import { routes } from '../src/router';
import type { TestApp } from './fixtures';
import { ADMIN_EMAIL, Client, PASSWORD, inviteFor, makeApp, secondFactor, signInAdmin, signUpRelative, asAssistant } from './fixtures';

const TEMP = 'Temporary-Pass-1';

/** As the console does it: an address, a temporary password, the `admins` group. No row in the database, no person. */
async function consoleAdmin(t: TestApp, email = ADMIN_EMAIL, personId?: string): Promise<Client> {
  t.auth.adminCreateUser({ email, temporaryPassword: TEMP, admin: true, ...(personId ? { personId } : {}) });
  const c = new Client(t.app);
  const first = await c.post('/api/auth/login', { email, password: TEMP });
  expect(first.body.next).toBe('password');
  const last = await secondFactor(t, c, email, await c.post('/api/auth/new-password', { password: PASSWORD }));
  expect(last.body.user).toMatchObject({ isAdmin: true, unlinked: true, settled: false });
  return c;
}

const addSelf = (c: Client, body: Record<string, unknown> = {}) => c.post('/api/setup/identity/add', { name: 'Rowan Alder', born: '1980', ...body });
const addKin = (c: Client, of: string, relation: 'parent' | 'partner' | 'child', person: Record<string, unknown>) =>
  c.post('/api/people', { ...person, link: { relation, personId: of, kind: relation === 'partner' ? 'marriage' : 'birth' } });
const roots = async (t: TestApp) => (await t.db.query<{ id: string }>('SELECT id FROM fh.person WHERE generation = 0 ORDER BY id')).map((r) => r.id);

/** What a read needs to be asked with, where it needs anything. */
const QUERY: Record<string, string> = {
  '/api/family/people': 'place=US/OH&year=1990', '/api/family/events': 'from=1900&to=2000',
  '/api/search': 'q=rowan', '/api/tree': 'root=ID', '/api/people': 'ids=ID', '/api/namesakes': 'name=Rowan+Alder', '/api/relationship': 'a=ID&b=ID', '/api/times': 'year=1990', '/api/research/scope': 'personId=ID',
};

describe('a record with nobody in it', () => {
  it('lets an administrator made in the console in, and says that they are the first', async () => {
    const t = makeApp({ empty: true });
    const c = await consoleAdmin(t);
    expect((await c.get('/api/setup')).body).toMatchObject({ state: 'confirm-identity', settled: false, identity: { mode: 'find', addSelf: 'first' } });
    for (const { method, path, access } of routes) {
      if (method !== 'GET' || access !== 'admin' || path.includes(':')) continue;
      const r = await c.get(path);
      expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBeLessThan(500);
    }
  });

  it('is not started by a member, and tells them nothing of it', async () => {
    const t = makeApp({ empty: true });
    t.auth.adminCreateUser({ email: 'gus@family.test', temporaryPassword: PASSWORD, permanent: true });
    const c = new Client(t.app);
    await secondFactor(t, c, 'gus@family.test', await c.post('/api/auth/login', { email: 'gus@family.test', password: PASSWORD }));
    expect((await c.get('/api/setup')).body.identity).toEqual({ mode: 'find' });
    expect((await addSelf(c)).status).toBe(403);
    expect(await t.db.query('SELECT 1 FROM fh.person')).toEqual([]);
  });

  it('starts with the administrator: made, linked, settled and the root, in one step', async () => {
    const t = makeApp({ empty: true });
    const c = await consoleAdmin(t);
    const r = await addSelf(c, { birthSurname: 'Linden', sex: 'F' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ state: 'details', settled: true, root: true, identity: { mode: 'settled' } });
    // the account is called what they typed: nobody gave the pool a name
    expect((await c.get('/api/me')).body.user).toMatchObject({ personId: 'rowan-alder', linkStatus: 'confirmed', settled: true, givenName: 'Rowan', familyName: 'Alder', birthSurname: 'Linden' });
    expect((await c.get('/api/people/rowan-alder')).body.person).toMatchObject({ name: 'Rowan Alder', status: 'confirmed', living: 1, gen: 0, sex: 'F', born: { d: '1980' }, surnameAtBirth: 'Linden' });
    expect(await roots(t)).toEqual(['rowan-alder']);
    // once: they are somebody now
    expect((await addSelf(c)).body.error).toBe('already_linked');
    expect((await t.db.query('SELECT id FROM fh.person')).length).toBe(1);
  });

  it('makes one person of two presses of the button', async () => {
    const t = makeApp({ empty: true });
    const c = await consoleAdmin(t);
    const both = await Promise.all([addSelf(c), addSelf(c)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await t.db.query('SELECT id FROM fh.person')).length).toBe(1);
  });

  it('refuses half a name and a date that is none', async () => {
    const t = makeApp({ empty: true });
    const c = await consoleAdmin(t);
    for (const bad of [{ name: 'Rowan' }, { name: '' }, { name: '<b>Rowan</b> Alder' }, { born: 'long ago' }, { sex: 'yes' }]) expect((await addSelf(c, bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await addSelf(c, { born: '' })).status).toBe(200);
  });

  it('answers every read of the site with one person in it, and with a family of five', async () => {
    const t = makeApp({ empty: true });
    const c = await consoleAdmin(t);
    await addSelf(c);
    const readAll = async () => {
      const bad: string[] = [];
      for (const { method, path, access } of routes) {
        if (method !== 'GET' || access === 'public' || (path.includes(':') && !path.startsWith('/api/people/:id'))) continue;
        const at = path.replace(':id', 'rowan-alder') + (QUERY[path] ? '?' + QUERY[path].replaceAll('ID', 'rowan-alder') : '');
        const r = await c.get(at);
        // what is not there is an empty list, not something missing
        if (r.status !== 200 && r.status !== 302) bad.push(`${at} ${r.status} ${JSON.stringify(r.body)}`);
      }
      expect(bad).toEqual([]);
    };
    await readAll();
    expect((await c.get('/api/service')).body).toMatchObject({ entries: [], wars: [] });
    expect((await c.get('/api/visit')).body).toMatchObject({ entries: [] });
    expect((await c.get('/api/visit?people=rowan-alder')).body).toMatchObject({ total: 0, entries: [] });
    expect((await c.get('/api/home')).body).toMatchObject({ person: { id: 'rowan-alder' }, numbers: { ancestors: 0 }, line: [] });

    for (const [rel, p] of [['parent', { name: 'Linden Alder', sex: 'M', living: false, born: '1950' }], ['parent', { name: 'Sedge Voss', sex: 'F', born: '1954', living: true }], ['partner', { name: 'Harwell Thorne', living: true }], ['child', { name: 'Tarrow Alder', born: '2012', living: true }]] as const) {
      const r = await addKin(c, 'rowan-alder', rel, p);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    await readAll();
    // the tree on Home grows: in a record like this one everybody is there on somebody's word
    expect((await c.get('/api/home')).body).toMatchObject({ numbers: { ancestors: 2 }, line: [2, 3] });
  });

  it('answers an assistant’s reading tools with one person in it: nothing yet, and not an error', async () => {
    const t = makeApp({ empty: true });
    const c = await consoleAdmin(t);
    await addSelf(c);
    const token = (await c.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
    const ARGS: Record<string, Record<string, unknown>> = { search_people: { query: 'Rowan' }, search_sources: { query: 'register' } };
    const refused: string[] = [];
    for (const name of ['search_people', 'list_highlights', 'list_branches', 'search_sources', 'list_open_questions', 'birthplaces', 'list_open_branches', 'list_journeys', 'list_my_suggestions', 'list_service', 'list_places_to_see', 'list_actions', 'list_walls', 'list_under_researched', 'get_story', 'list_story_pitches']) {
      const r = await new Client(t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, ARGS[name] ?? {}) } }, { csrf: false, origin: null, cookies: false, headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' } });
      if (!r.body.result || r.body.result.isError) refused.push(`${name}: ${JSON.stringify(r.body).slice(0, 240)}`);
    }
    expect(refused).toEqual([]);
  });

  it('shows a relative the same family, and does not make them a second root', async () => {
    const t = makeApp({ empty: true });
    const c = await consoleAdmin(t);
    await addSelf(c);
    await addKin(c, 'rowan-alder', 'parent', { name: 'Sedge Voss', sex: 'F', living: true });
    const made = await c.post('/api/admin/invites', { personId: 'sedge-voss', expiresDays: 7 });
    const sedge = await signUpRelative(t, made.body.invite.code, 'sedge@family.test', 'Sedge', 'Voss');
    expect((await sedge.get('/api/home')).body).toMatchObject({ person: { id: 'sedge-voss' } });
    // made an administrator afterwards: rights, and nothing about their branch
    t.auth.consoleSet('sedge@family.test', { admin: true });
    await sedge.post('/api/auth/refresh');
    expect(await roots(t)).toEqual(['rowan-alder']);
    expect((await sedge.get('/api/setup')).body.root).toBeUndefined();
  });

  it('a person an administrator adds without saying how sure it is stands on somebody’s word, not as a missing name', async () => {
    const t = makeApp({ empty: true });
    const c = await consoleAdmin(t);
    expect((await c.post('/api/admin/people', { person: { name: 'Linden Alder' } })).body.person.status).toBe('probable');
  });
});

describe('the root of a record that has none', () => {
  it('opens the ancestors of the first administrator for research, whatever they say about their own branch', async () => {
    const t = makeApp({ empty: true });
    const c = await consoleAdmin(t);
    await addSelf(c);
    const linden = (await addKin(c, 'rowan-alder', 'parent', { name: 'Linden Alder', living: false })).body.personId as string;
    const wife = (await addKin(c, 'rowan-alder', 'partner', { name: 'Harwell Thorne', living: true })).body.personId as string;
    const herFather = (await addKin(c, wife, 'parent', { name: 'Tobias Thorne', living: false })).body.personId as string;
    await c.post('/api/setup/research', { consent: false });
    const scope = async (id: string) => (await c.get(`/api/research/scope?personId=${id}`)).body;
    expect(await scope(linden)).toEqual({ open: true, reason: 'direct-line' });
    // not themselves, nor their wife's family: that is hers to open
    expect((await scope('rowan-alder')).open).toBe(false);
    expect((await scope(herFather)).open).toBe(false);
    // and an assistant of theirs can send a finding about their father, and not about hers
    const token = (await c.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
    const call = async (name: string, args: Record<string, unknown>) =>
      (await new Client(t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, args) } }, { csrf: false, origin: null, cookies: false, headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' } })).body.result;
    const finding = (personId: string) => ({ personId, summary: 'The register has his birth', sources: [{ url: 'https://example.org/register/12', title: 'Parish register' }], changes: [{ op: 'fields', fields: { born: { d: '3 May 1950' } } }] });
    const sent = await call('update_person', finding(linden));
    expect(sent.isError, sent.content?.[0]?.text).toBeFalsy();
    const refused = await call('update_person', finding(herFather));
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/approved research/);
  });

  it('is found on every way an administrator settles who they are', async () => {
    // linked to somebody they added on the admin pages, then "Is this you?"
    const t = makeApp({ empty: true });
    const c = await consoleAdmin(t);
    const id = (await c.post('/api/admin/people', { person: { name: 'Rowan Alder', living: 1 } })).body.person.id as string;
    expect((await c.get('/api/setup')).body.identity).toMatchObject({ addSelf: 'missing' });
    const sub = (await c.get('/api/me')).body.user.sub as string;
    await c.post(`/api/admin/users/${sub}/link`, { set: id });
    expect(await roots(t)).toEqual([]);
    expect((await c.post('/api/setup/identity', { confirm: true })).body.root).toBe(true);
    expect(await roots(t)).toEqual([id]);

    // or found in the search
    const u = makeApp({ empty: true });
    const d = await consoleAdmin(u);
    await d.post('/api/admin/people', { person: { name: 'Rowan Alder', living: 1, born: { d: '1980' } } });
    const found = (await d.post('/api/setup/identity/search', { name: 'Rowan Alder', born: '1980' })).body.candidates;
    expect((await d.post('/api/setup/identity/claim', { ref: found[0].ref })).body.root).toBe(true);
    expect(await roots(u)).toEqual(['rowan-alder']);
  });

  it('asks about somebody of the same name first', async () => {
    const t = makeApp({ empty: true });
    const c = await consoleAdmin(t);
    await c.post('/api/admin/people', { person: { name: 'Rowan Alder' } });
    expect(await addSelf(c)).toMatchObject({ status: 409, body: { error: 'namesake_exists' } });
    expect((await addSelf(c, { allowDuplicate: true })).body.settled).toBe(true);
  });

  it('changes nothing in a record that has its own', async () => {
    const t = makeApp();
    const before = await roots(t);
    expect(before).toEqual(['kit', 'wren']);
    const c = await consoleAdmin(t, 'new-admin@family.test', 'lee').catch(() => null);
    expect(c).toBeNull(); // (tied to a person in the pool: asked about them, not unlinked)
    const admin = await signInAdmin(t);
    await inviteFor(t);
    expect((await admin.get('/api/setup')).body.root).toBeUndefined();
    expect(await t.db.tx((q) => plantRoot(q, 'mia', new Date(t.now()).toISOString()))).toBe(false);
    // hidden, they are still the roots of the record
    await t.db.execute("UPDATE fh.person SET hidden_at = now() WHERE generation = 0");
    expect(await t.db.tx((q) => plantRoot(q, 'mia', new Date(t.now()).toISOString()))).toBe(false);
    expect(await roots(t)).toEqual(before);
  });
});
