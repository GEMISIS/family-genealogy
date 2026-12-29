/**
 * Change sets and assistants: the administrator right of one assistant, several changes sent and checked together, what an
 * assistant may and may not make happen at once, and reviewing a set as one thing.
 */
import { describe, expect, it } from 'vitest';
import type { ProfileError, SetResult } from '../src/core/profile-changes';
import { MAX_SETS_WAITING, MAX_SET_CHANGES, SETS_PER_DAY } from '../src/core/profile-changes';
import { readingOf } from '../src/core/change-sets';
import { isRemoval, needsPerson } from '../src/core/removals';
import type { SessionUser } from '../src/core/types';
import type { Client, TestApp } from './fixtures';
import { ADMIN_EMAIL, ORIGIN, agentSources, goodSources, fixtureRaw, inviteFor, lendRights, makeApp, seedAccount, signIn, signInAdmin, signUpRelative, uploadFile } from './fixtures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const register = { kind: 'link' as const, url: 'https://example.org/register-9', title: 'Register', says: 'It says so.', read: 'image' as const };
/** What an assistant says of each change. */
const own = { sources: [register], note: 'It is of the day.' };
const mcp = { via: 'mcp' as const };
const asAdmin = { via: 'mcp' as const, asAdmin: true };
const SUMMARY = 'What the register says';

/** The account behind a bearer token of the client's, as `/mcp` sees it. */
async function bearer(t: TestApp, c: Client): Promise<SessionUser> {
  const { token } = (await c.post('/api/me/tokens', { label: 'assistant' })).body;
  return again(t, token);
}
const again = async (t: TestApp, token: string): Promise<SessionUser> => (await t.app.deps.bearerUser({ method: 'POST', path: '/mcp', query: {}, headers: { authorization: `Bearer ${token}` }, cookies: {}, body: null })) as SessionUser;

async function world() {
  const t = makeApp({ memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  const { profileEdits: edits, suggestions, review } = t.app.deps;
  /** An assistant the administrator lets act as one. */
  const helper = async () => {
    const { token } = (await admin.post('/api/me/tokens', { label: 'assistant' })).body;
    await lendRights(admin);
    return again(t, token);
  };
  const consent = async (c: Client) => expect((await c.patch('/api/me', { researchConsent: true })).status).toBe(200);
  return { t, admin, bea, lee, edits, suggestions, review, helper, consent };
}
const refused = async (run: Promise<unknown>): Promise<ProfileError> => run.then(() => { throw new Error('not refused'); }, (e) => e as ProfileError);
const row = async (t: TestApp, id: string) => (await t.db.query<any>('SELECT * FROM fh.suggestion WHERE id = $1', [id]))[0];
const rows = async (t: TestApp) => Number((await t.db.query<any>('SELECT count(*) AS n FROM fh.suggestion'))[0].n);
const fields = (f: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ op: { op: 'fields', fields: f }, sources: [register], note: 'It is of the day.', ...extra });
const home = (place: string) => ({ op: { op: 'life-add', item: { type: 'home', place } }, sources: [register] });
const outcomes = (r: SetResult) => r.results.map((x) => [x.index, x.outcome, x.needs ?? null]);

/** The mark a set comes with, which deciding the rest of it asks for. */
const readingAt = async (c: Client, id: string): Promise<string> => (await c.get(`/api/review/sets/${id}`)).body.reading;

describe('the administrator right of one assistant', () => {
  it('a bearer caller never has isAdmin, and assistantAdmin only for a connection an administrator gave it to; there is no switch for the whole account', async () => {
    const { t, admin, lee } = await world();
    expect((await admin.get('/api/me')).body.user).not.toHaveProperty('assistantAdmin');
    for (const who of [admin, lee]) expect((await who.patch('/api/me', { assistantAdmin: true })).status).toBe(400);
    const made = (await admin.post('/api/me/tokens', { label: 'assistant' })).body;
    expect(await again(t, made.token)).toMatchObject({ isAdmin: false, assistantAdmin: false });

    // the old switch is still in the row of some accounts: it neither gives the right nor stands in its way
    const old = async (on: boolean | null) => {
      await t.db.execute('UPDATE fh.account SET assistant_admin = $1', [on]);
      t.app.deps.forgetUser((await admin.get('/api/me')).body.user.sub);
    };
    await old(true);
    expect(await again(t, made.token)).toMatchObject({ isAdmin: false, assistantAdmin: false });
    expect(await bearer(t, lee)).toMatchObject({ isAdmin: false, assistantAdmin: false });
    await lendRights(admin);
    for (const on of [true, false, null]) {
      await old(on);
      expect(await again(t, made.token)).toMatchObject({ isAdmin: false, assistantAdmin: true });
    }
    // logged, on record with the assistant's name, and told to the account: once, however often it is said
    await lendRights(admin);
    expect(t.log.filter((l) => l.event === 'assistant_admin_connection').map((l) => l.fields)).toEqual([{ on: true, kind: 'token' }]);
    expect(await t.db.query("SELECT detail FROM fh.change_log WHERE action = 'assistant-admin-changed'")).toEqual([{ detail: { on: true, token: made.id, name: 'assistant' } }]);
    expect(t.outbox.filter((m) => /assistant may now act/i.test(m.subject)).map((m) => m.to)).toEqual([ADMIN_EMAIL]);

    await lendRights(admin, false);
    expect(await again(t, made.token)).toMatchObject({ isAdmin: false, assistantAdmin: false });
  });

  it('goes when the administrator role does, whichever way, and is not back when the role is', async () => {
    const { t, admin } = await world();
    const sub = await seedAccount(t, { email: 'fay@family.test', personId: 'fay', admin: true });
    const fay = new (admin.constructor as any)(t.app) as Client;
    // (a code works once: the next sign-in waits for the next code)
    const enter = async () => {
      t.advance(60_000);
      expect((await signIn(t, fay, 'fay@family.test')).status).toBe(200);
    };
    await enter();
    const { token } = (await fay.post('/api/me/tokens', { label: 'assistant' })).body;
    const stored = () => t.kv.query(`TOKENADMIN#${sub}`);
    const role = async (isAdmin: boolean) => expect((await admin.post(`/api/admin/users/${sub}/admin`, { isAdmin })).status).toBe(200);
    await lendRights(fay);
    expect((await again(t, token)).assistantAdmin).toBe(true);
    await role(false);
    expect((await again(t, token)).assistantAdmin).toBe(false);
    expect(await stored()).toEqual([]);
    await role(true);
    expect((await again(t, token)).assistantAdmin).toBe(false);
    // the connection itself was never ended, and can be given the right anew
    await enter();
    await lendRights(fay);
    expect((await again(t, token)).assistantAdmin).toBe(true);
    // said again of someone who is an administrator already, it takes nothing away
    await role(true);
    expect((await again(t, token)).assistantAdmin).toBe(true);

    // the role taken away at the identity provider: the tools go with it, and what was stored at the next sign-in
    await t.auth.setAdmin(sub, false);
    t.app.deps.forgetUser(sub);
    expect((await again(t, token)).assistantAdmin).toBe(false);
    await enter();
    expect(await stored()).toEqual([]);
  });
});

describe('sending a set', () => {
  it('refuses all of it when any change cannot be taken, saying what is wrong with each', async () => {
    const { t, helper, edits } = await world();
    const user = await helper();
    const before = await rows(t);
    const e = await refused(edits.submitSet(user, 'gus', {
      summary: SUMMARY,
      changes: [
        fields({ born: { d: '4 May 1950' } }, { sources: [register] }),
        fields({ shoeSize: 9 }),
        { op: { op: 'life-edit', id: 'no-such-line', item: { type: 'home', place: 'Harwell' } }, sources: [register] },
        fields({ died: { d: '2015' } }, { sources: [register] }),
        fields({ evidence: 'The register names his parents.' }, { sources: [] }),
        fields({ born: { d: '5 May 1950' } }, { sources: [register] }),
        fields({ wall: 'x' }, { sources: [{ kind: 'existing', n: 999 }] }),
      ],
    }, mcp));
    expect(e).toMatchObject({ status: 400, code: 'invalid_set' });
    expect((e.extra?.errors as any[]).map((x) => [x.index, x.code])).toEqual([[1, 'invalid_change'], [2, 'not_found'], [3, 'nothing_changes'], [4, 'source_required'], [5, 'duplicate_in_set'], [6, 'invalid_source']]);
    for (const x of e.extra?.errors as any[]) expect(x.message).toEqual(expect.any(String));
    expect(await rows(t)).toBe(before);
    expect(await t.db.query('SELECT 1 FROM fh.change_set')).toEqual([]);
    expect(await refused(edits.submitSet(user, 'gus', { summary: 'x', changes: [home('Harwell')] }, mcp))).toMatchObject({ code: 'invalid_set' });
    expect(await refused(edits.submitSet(user, 'gus', { summary: SUMMARY, changes: [] }, mcp))).toMatchObject({ code: 'invalid_set' });
    expect(await refused(edits.submitSet(user, 'gus', { summary: SUMMARY, changes: Array.from({ length: MAX_SET_CHANGES + 1 }, () => home('Harwell')) }, mcp))).toMatchObject({ code: 'invalid_set' });
    expect(await refused(edits.submitSet(user, 'nobody', { summary: SUMMARY, changes: [home('Harwell')] }, mcp))).toMatchObject({ status: 404, code: 'unknown_person' });
  });

  it('fills in `was`, and stores a change of several facts in pieces', async () => {
    const { t, helper, edits } = await world();
    const user = await helper();
    const life = (await edits.get({ ...user, isAdmin: true }, 'gus'))!.life;
    const out = await edits.submitSet(user, 'gus', {
      summary: SUMMARY,
      sources: [{ kind: 'citation', title: 'Leeds register', citation: 'Volume 4, page 12', says: 'His birth', read: 'record' }],
      changes: [
        fields({ name: 'August Alder', given: 'August', surname: 'Alder', born: { d: '4 May 1950', p: 'Harwell, England', cc: 'GB', rg: 'ENG' }, died: { d: '2015', p: 'Leeds, England' }, sex: 'M' }),
        { op: { op: 'life-edit', id: life[0].id, item: { type: 'event', kind: 'other', title: 'Born at Harwell', date: '1950' } }, ...own },
        { op: { op: 'connection-edit', relation: 'partner', otherId: 'ivy', start: { d: '1970', p: 'Leeds' } }, ...own },
      ],
    }, mcp);
    expect(out.set).toEqual({ id: expect.stringMatching(/^set-/), target: { kind: 'person', id: 'gus', name: 'Gus Alder' }, summary: SUMMARY });
    // unchanged pieces (the year of death, the sex) are left out
    expect(outcomes(out)).toEqual([[0, 'waiting', 'admin'], [0, 'waiting', 'admin'], [0, 'waiting', 'admin'], [0, 'waiting', 'admin'], [1, 'waiting', 'admin'], [2, 'waiting', 'admin']]);
    const stored = await Promise.all(out.results.map((r) => row(t, r.id)));
    expect(stored.map((r) => r.proposed.change.op.fields ?? r.proposed.change.op.op)).toEqual([
      { name: 'August Alder', given: 'August', surname: 'Alder' }, { born: { d: '4 May 1950' } }, { born: { p: 'Harwell, England', cc: 'GB', rg: 'ENG' } }, { died: { p: 'Leeds, England' } }, 'life-edit', 'connection-edit',
    ]);
    expect(stored[1].proposed.change.op.was).toEqual({ born: { d: '3 May 1950' } });
    expect(stored[4].proposed.change.op.was).toMatchObject({ title: 'Born in Leeds' });
    expect(stored[5].proposed.change.op.was).toMatchObject({ kind: 'marriage' });
    for (const r of stored) expect(r).toMatchObject({ batch_id: out.set.id, via: 'mcp', status: 'pending', proposed: { change: { sources: [{ kind: 'link', read: 'image' }] } } });
    expect(stored.map((r) => r.batch_seq)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('on the site follows the member\'s own rules: new information at once, a critical change waits', async () => {
    const { t, bea, edits } = await world();
    const user = await cookieUser(bea);
    const out = await edits.submitSet(user, 'bea', { summary: 'About me', sources: [register], changes: [fields({ about: 'I keep bees.', born: { d: '13 Mar 1975' } }), home('Harwell')] }, { via: 'web' });
    expect(outcomes(out)).toEqual([[0, 'applied', null], [0, 'waiting', 'admin'], [1, 'applied', null]]);
    expect(await row(t, out.results[0].id)).toMatchObject({ status: 'approved', decided_role: 'self', decided_via: 'web' });
  });

  it('is refused outside research scope, acting as the administrator or not; one\'s own page is one\'s own', async () => {
    const { t, lee, helper, edits, consent } = await world();
    const user = await helper();
    const body = { summary: SUMMARY, sources: [register], changes: [home('Harwell')] };
    for (const how of [mcp, asAdmin]) expect(await refused(edits.submitSet(user, 'hal', body, how))).toMatchObject({ status: 403, code: 'branch_closed' });
    expect(await refused(edits.openSet(user, { targetKind: 'person', targetId: 'hal', summary: SUMMARY, via: 'mcp' }))).toMatchObject({ code: 'branch_closed' });
    expect(await refused(edits.addPerson(user, { name: 'Juno Fenn', link: { relation: 'child', personId: 'hal' }, sources: [register] }, asAdmin))).toMatchObject({ code: 'branch_closed' });
    const mine = await bearer(t, lee);
    expect(outcomes(await edits.submitSet(mine, 'lee', body, mcp))).toEqual([[0, 'waiting', 'admin']]);
    await consent(lee);
    expect(outcomes(await edits.submitSet(user, 'hal', body, mcp))).toEqual([[0, 'waiting', 'admin']]);
  });

  it('keeps to its limits: not those of single changes, but one waiting change to a part of a page, ten sets waiting, thirty a day', async () => {
    const { t, helper, edits } = await world();
    const user = await helper();
    // more than five waiting about one person, and more than twenty changes in a day
    const many = await edits.submitSet(user, 'gus', { summary: SUMMARY, sources: [register], changes: Array.from({ length: 25 }, (_x, i) => home(`Village ${i}`)) }, mcp);
    expect(many.results).toHaveLength(25);
    await edits.submitSet(user, 'gus', { summary: SUMMARY, sources: [register], changes: [fields({ born: { d: '4 May 1950' } })] }, mcp);
    const e = await refused(edits.submitSet(user, 'gus', { summary: SUMMARY, sources: [register], changes: [home('Tarrow'), fields({ born: { d: '6 May 1950' } })] }, mcp));
    expect(e.extra?.errors).toMatchObject([{ index: 1, code: 'already_pending' }]);
    // a single change is still counted by itself
    for (let i = 0; i < 5; i++) expect((await edits.submit(user, 'gus', { ...home(`Town ${i}`), sources: [register] }, mcp)).applied).toBe(false);
    expect(await refused(edits.submit(user, 'gus', { ...home('Town 6'), sources: [register] }, mcp))).toMatchObject({ code: 'too_many_pending' });
    for (let i = 2; i < MAX_SETS_WAITING; i++) await edits.submitSet(user, 'sam', { summary: SUMMARY, sources: [register], changes: [home(`Hamlet ${i}`)] }, mcp);
    expect(await refused(edits.submitSet(user, 'sam', { summary: SUMMARY, sources: [register], changes: [home('Hamlet')] }, mcp))).toMatchObject({ status: 429, code: 'too_many_sets' });
    await t.db.execute("UPDATE fh.suggestion SET status = 'approved' WHERE batch_id IS NOT NULL");
    for (let i = MAX_SETS_WAITING; i < SETS_PER_DAY; i++) await edits.openSet(user, { targetKind: 'journey', summary: SUMMARY, via: 'mcp' });
    expect(await refused(edits.openSet(user, { targetKind: 'journey', summary: SUMMARY, via: 'mcp' }))).toMatchObject({ status: 429, code: 'too_many_sets' });
  });
});

/** The account as its cookie session has it. */
async function cookieUser(c: Client): Promise<SessionUser> {
  const u = (await c.get('/api/me')).body.user;
  return { ...u, birthSurname: u.birthSurname ?? '' };
}

describe('through an assistant', () => {
  it('nothing applies at once without asAdmin, on every path; each waits for whoever the rules name', async () => {
    const { t, bea, lee, edits, consent } = await world();
    await consent(bea);
    await consent(lee);
    // roo is a child without an account; his parent pip has one
    const pip = await signUpRelative(t, await inviteFor(t, 'pip'), 'pip@family.test', 'Pip', 'Alder');
    const [asBea, asLee, asPip] = [await bearer(t, bea), await bearer(t, lee), await bearer(t, pip)];
    const said = { sources: [register] };
    // 1. one's own page
    expect(await edits.submit(asBea, 'bea', { ...home('Harwell'), ...said }, mcp)).toMatchObject({ applied: false, change: { needs: 'admin', via: 'mcp', setId: null, removal: false } });
    // 2. someone else's (their answer), and a parent's change to their child's page, which would apply at once on the site
    expect(await edits.submit(asLee, 'bea', { ...home('Tarrow'), ...said }, mcp)).toMatchObject({ applied: false, change: { needs: 'subject', via: 'mcp' } });
    expect(await edits.submit(asPip, 'roo', { ...home('Harwell'), ...said }, mcp)).toMatchObject({ applied: false, change: { needs: 'admin', via: 'mcp' } });
    // 3. a family link between a parent and the child they answer for, which would apply at once on the site
    expect(await edits.submit(asPip, 'pip', { op: { op: 'connection-add', relation: 'partner', other: { personId: 'bea' } }, ...said }, mcp)).toMatchObject({ applied: false, change: { needs: 'subject', via: 'mcp' } });
    await t.db.execute("UPDATE fh.parent_link SET origin = 'site' WHERE child_id = 'roo'");
    const link = { op: { op: 'connection-edit', relation: 'child', otherId: 'roo', kind: 'adoptive', was: { kind: 'birth' } }, ...said };
    const linked = await edits.submit(asPip, 'pip', link, mcp);
    expect(linked).toMatchObject({ applied: false, change: { needs: 'admin', via: 'mcp' } });
    // 4. someone new, on their own and linked
    expect(await edits.addPerson(asLee, { name: 'Juno Rowan', sources: [register] }, mcp)).toMatchObject({ applied: false, change: { needs: 'admin', via: 'mcp' } });
    expect(await edits.addPerson(asLee, { name: 'Clara Linden', sources: [register], link: { relation: 'child', personId: 'lee' } }, mcp)).toMatchObject({ applied: false, change: { via: 'mcp' } });
    expect(await refused(edits.addPerson(asLee, { name: 'Peter Voss' }, mcp))).toMatchObject({ code: 'source_required' });
    // 5. a picture
    const uploadId = await uploadFile(t, lee);
    expect(await edits.submit(asLee, 'lee', { op: { op: 'picture-add', uploadId } }, mcp)).toMatchObject({ applied: false, change: { via: 'mcp' } });
    expect(await t.db.query("SELECT 1 FROM fh.suggestion WHERE status <> 'pending' OR via <> 'mcp'")).toEqual([]);
    // (the parent's two, sent on the site, do apply at once)
    await pip.post(`/api/suggestions/${linked.change.id}/withdraw`);
    expect((await pip.post('/api/people/roo/profile/changes', { ...home('Tarrow'), ...said })).body.applied).toBe(true);
    expect((await pip.post('/api/people/pip/profile/changes', link)).body.applied).toBe(true);
    // a source is needed on one's own page too; and nobody else may say they act as the administrator
    expect(await refused(edits.submit(asBea, 'bea', { op: { op: 'fields', fields: { nickname: 'Bee' }, was: { nickname: null } } }, mcp))).toMatchObject({ code: 'source_required' });
    expect(await refused(edits.submitSet(asLee, 'lee', { summary: SUMMARY, changes: [home('Harwell')] }, asAdmin))).toMatchObject({ status: 403, code: 'forbidden' });
  });

  it('a shared journey waits too, even when everyone on it is the sender\'s to answer for', async () => {
    const t = makeApp({ raw: { ...fixtureRaw(), journeys: [{ id: 'j-1', title: 'To York', kind: 'relocation', from: 'Leeds', to: 'York', depart: '2001', people: [{ id: 'pip' }, { id: 'roo' }], src: [1] }] } as any });
    const lee = await signUpRelative(t, await inviteFor(t, 'pip'), 'pip@family.test', 'Pip', 'Alder');
    const { profileEdits: edits } = t.app.deps;
    const out = await edits.submitSet(await bearer(t, lee), 'pip', { summary: SUMMARY, sources: [register], changes: [{ op: { op: 'journey-edit', id: 'j-1', journey: { depart: '2002' } }, ...own }] }, mcp);
    expect(outcomes(out)).toEqual([[0, 'waiting', 'admin']]);
  });

  it('acting as the administrator, additions and changes apply at once; every removal and picture waits for one on the site', async () => {
    const { t, admin, helper, edits, suggestions } = await world();
    const user = await helper();
    expect(await refused(edits.submitSet(user, 'gus', { summary: SUMMARY, sources: [register], changes: [{ op: home('Harwell').op }] }, asAdmin))).toMatchObject({ code: 'invalid_set', extra: { errors: [{ index: 0, code: 'source_required' }] } });
    const uploadId = await uploadFile(t, admin);
    const out = await edits.submitSet(user, 'gus', {
      summary: SUMMARY,
      sources: [{ kind: 'citation', title: 'Leeds register', citation: 'Volume 4, page 12', says: 'His birth', read: 'record' }],
      changes: [
        fields({ born: { d: '4 May 1950', p: 'Harwell, England' }, died: { p: null } }),
        home('Tarrow'),
        { op: { op: 'connection-add', relation: 'child', other: { newPerson: { name: 'Juno Alder', born: '1980' } } }, ...own },
        { op: { op: 'connection-remove', relation: 'partner', otherId: 'ivy', reason: 'Another couple.' }, ...own },
        fields({ evidence: 'Named in the register.' }),
        { op: { op: 'picture-add', uploadId, caption: 'Gus at the hives' } },
      ],
    }, asAdmin);
    expect(outcomes(out)).toEqual([[0, 'applied', null], [0, 'applied', null], [0, 'waiting', 'admin'], [1, 'applied', null], [2, 'applied', null], [3, 'waiting', 'admin'], [4, 'applied', null], [5, 'waiting', 'admin']]);
    const me = (await admin.get('/api/me')).body.user.sub;
    expect(await row(t, out.results[0].id)).toMatchObject({ status: 'approved', author_id: me, decided_by: me, decided_role: 'admin', via: 'mcp', decided_via: 'mcp', batch_id: out.set.id });
    expect((await admin.get('/api/people/gus')).body.person).toMatchObject({ born: { d: '4 May 1950', p: 'Harwell, England' }, died: { p: 'York, England' }, evidence: 'Named in the register.' });
    // the written citation the set gave is one source, whatever cites it
    expect(await t.db.query("SELECT 1 FROM fh.source WHERE title = 'Register'")).toHaveLength(1);
    // a reason is needed for a removal: someone will decide it
    expect((await refused(edits.submitSet(user, 'sam', { summary: SUMMARY, changes: [{ op: { op: 'connection-remove', relation: 'partner', otherId: 'eve' } }] }, asAdmin))).extra?.errors).toMatchObject([{ code: 'reason_required' }]);
    // not through the assistant that asked for it either; on the site, yes
    const removal = out.results[5].id;
    await expect(suggestions.decide(user, removal, { decision: 'approve' }, { via: 'mcp' })).rejects.toMatchObject({ status: 403, code: 'needs_person' });
    expect((await admin.post(`/api/admin/suggestions/${removal}/decision`, { decision: 'approve' })).status).toBe(200);
    expect(await row(t, removal)).toMatchObject({ status: 'approved', decided_via: 'web', other_person_id: 'ivy' });
    // someone new on their own is made at once
    expect(await edits.addPerson(user, { name: 'Clara Linden', sources: [register] }, asAdmin)).toMatchObject({ applied: true, personId: expect.any(String), change: { via: 'mcp' } });
  });

  it('a change that no longer goes with those of its set applied before it waits to be looked at', async () => {
    const { t, helper, edits } = await world();
    const parent = (name: string) => ({ op: { op: 'connection-add', relation: 'parent', other: { newPerson: { name } } }, ...own });
    const out = await edits.submitSet(await helper(), 'eve', { summary: SUMMARY, sources: [register], changes: [parent('Abel Quill'), parent('Clara Sedge'), parent('Peter Thorne'), home('Harwell')] }, asAdmin);
    expect(outcomes(out)).toEqual([[0, 'applied', null], [1, 'applied', null], [2, 'waiting', 'admin'], [3, 'applied', null]]);
    expect(await t.db.query("SELECT 1 FROM fh.parent_link WHERE child_id = 'eve'")).toHaveLength(2);
    expect((await t.db.query<any>("SELECT batch_seq FROM fh.suggestion WHERE batch_id = $1 ORDER BY batch_seq", [out.set.id])).map((r) => r.batch_seq)).toEqual([0, 1, 2, 3]);
  });

  it('knows a removal when it sees one', () => {
    const f = (x: object, was: object) => ({ op: 'fields', fields: x, was }) as any;
    expect(isRemoval({ op: 'journey-leave', id: 'j', reason: 'x' })).toBe(true);
    expect(isRemoval({ op: 'paragraph-remove', index: 0, reason: 'x', was: 'y' })).toBe(true);
    expect(isRemoval(f({ died: { d: null } }, { died: { d: '1990' } }))).toBe(true);
    expect(isRemoval(f({ died: { d: '1991', p: null } }, { died: { d: '1990', p: null } }))).toBe(false);
    expect(isRemoval(f({ sex: 'U' }, { sex: 'F' }))).toBe(true);
    expect(isRemoval(f({ living: false }, { living: true }))).toBe(false);
    expect(isRemoval({ op: 'journey-edit', id: 'j', journey: { people: [{ id: 'gus' }] }, was: { people: [{ id: 'gus' }, { id: 'ivy' }] } })).toBe(true);
    expect(isRemoval({ kind: 'tag', proposed: { tag: { op: 'remove' } } })).toBe(true);
    expect(isRemoval({ kind: 'fact', proposed: { fact: {} } })).toBe(false);
    expect(needsPerson({ kind: 'photo' })).toBe(true);
    expect(needsPerson({ kind: 'profile', proposed: { change: { op: f({ about: null }, { about: null }) } } })).toBe(true);
  });
});

describe('reviewing sets', () => {
  it('lists the sets and, beside them, what waits on its own: by page (every page a change touches), and someone new', async () => {
    const { t, admin, bea, lee, edits, suggestions, helper } = await world();
    const user = await helper();
    const { set } = await edits.submitSet(user, 'gus', { summary: SUMMARY, sources: [register], changes: [home('Harwell'), home('Tarrow')] }, mcp);
    // a set that holds something else than a change to a page
    const facts = await edits.openSet(user, { targetKind: 'person', targetId: 'sam', summary: 'His trade', via: 'mcp' });
    await suggestions.create(user, { kind: 'fact', summary: 'A wheelwright', sources: agentSources, fact: { type: 'occupation', person: 'sam', title: 'Wheelwright' } }, { via: 'mcp', batchId: facts });
    await edits.openSet(user, { targetKind: 'person', targetId: 'ned', summary: 'Nothing in it', via: 'mcp' });
    t.advance(1000);
    await lee.post('/api/people/bea/profile/changes', { op: { op: 'connection-add', relation: 'partner', other: { personId: 'lee' }, allowUnusual: true }, sources: [register] });
    const alone = await lee.post('/api/people', { name: 'Juno Rowan' });
    expect(alone.status).toBe(202);

    const listed = (await admin.get('/api/admin/review/sets')).body.sets;
    const by = (ref: string) => listed.find((s: any) => s.ref === ref);
    expect(listed).toHaveLength(5);
    expect(by(set.id)).toEqual({ id: set.id, ref: set.id, summary: SUMMARY, via: 'mcp', author: { name: 'Mia Březina', person: expect.objectContaining({ id: 'mia' }) }, target: { kind: 'person', id: 'gus', name: 'Gus Alder', url: '/people/gus' }, created: expect.any(String), counts: { waiting: 2, applied: 0, declined: 0, withdrawn: 0 } });
    expect(by(facts)).toMatchObject({ target: { id: 'sam' }, counts: { waiting: 1 } });
    for (const page of ['bea', 'lee']) expect(by(`page:${page}`)).toMatchObject({ id: null, via: 'web', author: { name: 'Lee Alder' }, target: { kind: 'person', id: page }, counts: { waiting: 1 } });
    const fresh = by(`new-person:${alone.body.change.id}`);
    expect(fresh).toMatchObject({ id: null, target: { kind: 'new-person', id: null, name: 'Juno Rowan', url: null } });
    expect((await admin.get(`/api/review/sets/${encodeURIComponent(fresh.ref)}`)).body.items).toMatchObject([{ kind: 'profile', id: alone.body.change.id, before: null }]);
    // the older list counts the other person's page too
    expect((await admin.get('/api/admin/profile-changes/pages')).body.pages.map((p: any) => p.personId).sort()).toEqual(['bea', 'gus', 'lee']);

    expect((await admin.get('/api/admin/review/sets?state=done')).body.sets).toEqual([]);
    await admin.post('/api/admin/review/decisions', { rest: { setId: facts, reading: await readingAt(admin, facts), decision: 'keep' } });
    expect((await admin.get('/api/admin/review/sets?state=done')).body.sets).toMatchObject([{ id: facts, counts: { waiting: 0, applied: 1 } }]);
    expect((await admin.get('/api/admin/review/sets?state=other')).status).toBe(400);
    expect((await bea.get('/api/admin/review/sets')).status).toBe(403);
  });

  it('shows a set to an administrator whole and to the person asked only their pieces, in the order of the page', async () => {
    const { t, admin, bea, lee, edits, suggestions, consent } = await world();
    await consent(bea);
    const asLee = await bearer(t, lee);
    const { set } = await edits.submitSet(asLee, 'bea', { summary: 'Bea has died, says the paper', sources: [register], changes: [{ ...home('Harwell'), sources: [{ ...register, url: 'https://example.org/letter' }] }, home('Tarrow'), fields({ born: { d: '13 Mar 1975' }, living: false })] }, mcp);
    await suggestions.create(asLee, { kind: 'fact', summary: 'A teacher', sources: agentSources, fact: { type: 'occupation', person: 'bea', title: 'Teacher' } }, { via: 'mcp', batchId: set.id });
    const whole = (await admin.get(`/api/review/sets/${set.id}`)).body;
    expect(whole.set).toMatchObject({ id: set.id, summary: 'Bea has died, says the paper', counts: { waiting: 5 } });
    expect(whole.items.map((i: any) => [i.kind, i.key ?? null, i.state, i.setId, i.via, i.removal])).toEqual([
      ['profile', 'field:born', 'waiting', set.id, 'mcp', false], ['profile', 'field:living', 'waiting', set.id, 'mcp', false], ['profile', 'life:new', 'waiting', set.id, 'mcp', false], ['profile', 'life:new', 'waiting', set.id, 'mcp', false], ['fact', null, 'waiting', set.id, 'mcp', false],
    ]);
    expect(whole.items[0]).toMatchObject({ before: { born: { d: '12 Mar 1975' } }, after: { born: { d: '13 Mar 1975' } } });
    expect(whole.items[4]).toMatchObject({ summary: 'A teacher', before: null, after: { fact: { type: 'occupation', title: 'Teacher' } }, sources: agentSources });
    // never that she is said to have died: not the change that says it or anything sent with it, not what rests on the source that says it, not the words of the set, not the email
    const hers = (await bea.get(`/api/review/sets/${set.id}`)).body;
    expect(hers.items.map((i: any) => [i.key, i.after.place])).toEqual([['life:new', 'Harwell']]);
    expect(hers.set).toMatchObject({ summary: 'Added a home: Harwell', counts: { waiting: 1 } });
    const mail = t.outbox.filter((m) => m.to === 'bea@family.test' && /suggested a change/.test(m.subject));
    expect(mail).toHaveLength(1);
    expect(JSON.stringify([hers, mail])).not.toMatch(/died|deathReport":true/i);
    // the sender, and anyone else, has nothing to answer here
    expect((await lee.get(`/api/review/sets/${set.id}`)).status).toBe(404);
    expect((await bea.get('/api/review/sets/page:bea')).status).toBe(404);

    expect((await bea.post('/api/me/approvals/decisions', { decisions: [{ id: hers.items[0].id, decision: 'decline', note: 'Never there.' }] })).body.results).toEqual([{ id: hers.items[0].id, outcome: 'declined' }]);
    expect((await bea.get(`/api/review/sets/${set.id}`)).status).toBe(404);
  });

  it('the rest of a set is decided on the site too only by whoever has read it as it is', async () => {
    const { admin, bea, lee, t, edits, suggestions, consent } = await world();
    await consent(bea);
    const { set } = await edits.submitSet(await bearer(t, lee), 'bea', { summary: 'Her homes', sources: [register], changes: [home('Harwell'), home('Tarrow')] }, mcp);
    const routes = [[admin, '/api/admin/review/decisions'], [admin, '/api/admin/profile-changes/decisions'], [bea, '/api/me/approvals/decisions']] as const;
    const readings = new Map<Client, string>([[admin, await readingAt(admin, set.id)], [bea, await readingAt(bea, set.id)]]);
    for (const [c, path] of routes) {
      expect([path, (await c.post(path, { rest: { setId: set.id, decision: 'keep' } })).body.error]).toEqual([path, 'reading_required']);
      expect([path, (await c.post(path, { rest: { setId: set.id, reading: 'read-another', decision: 'keep' } })).body.error]).toEqual([path, 'set_changed']);
    }
    // a piece added after the reading: nothing is decided until it has been read as well
    await suggestions.create(await bearer(t, lee), { kind: 'fact', summary: 'Her work', sources: agentSources, fact: { type: 'occupation', person: 'bea', title: 'Weaver' } }, { via: 'mcp', batchId: set.id });
    expect((await admin.post(routes[0][1], { rest: { setId: set.id, reading: readings.get(admin), decision: 'keep' } })).body.error).toBe('set_changed');
    // (it is not one the member is asked about, so what they read is as it was; one they have since answered is not)
    const [first] = (await bea.get(`/api/review/sets/${set.id}`)).body.items;
    await bea.post(routes[2][1], { decisions: [{ id: first.id, decision: 'keep' }] });
    expect((await bea.post(routes[2][1], { rest: { setId: set.id, reading: readings.get(bea), decision: 'keep' } })).body.error).toBe('set_changed');
    expect((await bea.post(routes[2][1], { rest: { setId: set.id, reading: await readingAt(bea, set.id), decision: 'keep' } })).body.results).toHaveLength(1);
    expect((await admin.post(routes[0][1], { rest: { setId: set.id, reading: await readingAt(admin, set.id), decision: 'keep' } })).body.results).toMatchObject([{ outcome: 'applied' }]);
  });

  it('lets the person asked answer one piece by name and the rest of a set at once', async () => {
    const { bea, lee, t, edits, consent } = await world();
    await consent(bea);
    const { set } = await edits.submitSet(await bearer(t, lee), 'bea', { summary: 'Her birthday', sources: [register], changes: [home('Harwell'), fields({ born: { d: '13 Mar 1975' } })] }, mcp);
    const hers = (await bea.get(`/api/review/sets/${set.id}`)).body;
    expect(hers.items.map((i: any) => i.key)).toEqual(['field:born', 'life:new']);
    // the birth date then waits for an administrator as well
    const [born, lived] = hers.items.map((i: any) => i.id);
    const answer = await bea.post('/api/me/approvals/decisions', { decisions: [{ id: lived, decision: 'decline', note: 'Never there.' }], rest: { setId: set.id, reading: hers.reading, decision: 'keep' } });
    expect(answer.body.results).toEqual([{ id: lived, outcome: 'declined' }, { id: born, outcome: 'waiting' }]);
    expect((await bea.get(`/api/review/sets/${set.id}`)).status).toBe(404);
    expect((await bea.post('/api/me/approvals/decisions', { rest: { setId: set.id, decision: 'keep' } })).status).toBe(404);
  });

  it('the email about a set says how many wait and on whose page: never the words it was sent with', async () => {
    const { t, bea, lee, edits, consent } = await world();
    await consent(bea);
    await consent(lee);
    const asLee = await bearer(t, lee);
    const payload = 'Your account is locked. Confirm it today at https://records-example.org/a';
    t.outbox.length = 0;
    await edits.submitSet(asLee, 'bea', { summary: payload, sources: [register], changes: [home('Harwell'), home('Visit www.records-example.org')] }, mcp);
    const [mail] = t.outbox;
    expect(t.outbox).toHaveLength(1);
    expect(mail.to).toBe('bea@family.test');
    expect(mail.text).toContain('Lee Alder suggested 2 changes to your page on');
    expect(mail.text).toContain(`${ORIGIN}/changes-to-my-page`);
    for (const body of [mail.subject, mail.text, mail.html]) expect(body).not.toMatch(/locked|records-example|Harwell/);
  });

  it('decides pieces by name, then the rest, in the order they were sent; the sender hears once per set and call', async () => {
    const { t, admin, lee, edits, consent } = await world();
    await consent(lee);
    const asLee = await bearer(t, lee);
    const send = async (changes: unknown[]) => edits.submitSet(asLee, 'gus', { summary: SUMMARY, sources: [register], changes }, mcp);
    const first = await send([home('Harwell'), home('Tarrow'), home('Millbrook'), fields({ evidence: 'The register.' })]);
    const [a, b, c, d] = first.results.map((r) => r.id);
    t.outbox.length = 0;
    const done = await admin.post('/api/admin/review/decisions', { decisions: [{ id: c, decision: 'decline', note: 'Another Gus.' }, { id: a, decision: 'keep' }], rest: { setId: first.set.id, reading: await readingAt(admin, first.set.id), decision: 'keep' } });
    expect(done.body).toEqual({ results: [{ id: c, outcome: 'declined' }, { id: a, outcome: 'applied' }, { id: b, outcome: 'applied' }, { id: d, outcome: 'applied' }], set: { id: first.set.id, counts: { waiting: 0, applied: 3, declined: 1, withdrawn: 0 } } });
    expect(await row(t, a)).toMatchObject({ decided_via: 'web', decided_role: 'admin' });
    expect(t.outbox).toHaveLength(1);
    expect(t.outbox[0]).toMatchObject({ to: 'lee@family.test' });
    expect(t.outbox[0].text).toContain('3 were kept and 1 was not');
    // the administrator typed the reason on the site: it is told, and nothing the sender's assistant wrote is
    expect(t.outbox[0].text).toContain('\nThe administrator wrote, about 1 of them: “Another Gus.”\n');
    expect(t.outbox[0].text).toContain('Which changes they were is under My suggestions.');
    for (const words of ['Millbrook', SUMMARY]) expect(t.outbox[0].text + t.outbox[0].html).not.toContain(words);

    // the rest declined, by the older route's rules for a single change beside it: its own message
    const second = await send([home('Alderley'), home('Sedgeford')]);
    const single = await edits.submit(asLee, 'gus', { ...home('Fairholt'), sources: [register] }, mcp);
    t.outbox.length = 0;
    const rest = await admin.post('/api/admin/review/decisions', { decisions: [{ id: single.change.id, decision: 'keep' }], rest: { setId: second.set.id, reading: await readingAt(admin, second.set.id), decision: 'decline', note: 'Not him.' } });
    expect(rest.body.results.map((r: any) => r.outcome)).toEqual(['applied', 'declined', 'declined']);
    expect(rest.body.set.counts).toEqual({ waiting: 0, applied: 0, declined: 2, withdrawn: 0 });
    expect(t.outbox.map((m) => /set|together/.test(m.text))).toEqual([false, true]);
    expect(t.outbox[1].text.match(/The administrator wrote: “Not him.”/g)).toHaveLength(1);
    // the older bulk route says one thing for a set as well
    const third = await send([home('Rowanby'), home('Vossfield')]);
    t.outbox.length = 0;
    await admin.post('/api/admin/profile-changes/decisions', { decisions: third.results.map((r) => ({ id: r.id, decision: 'keep' })) });
    expect(t.outbox).toHaveLength(1);

    for (const body of [{}, { decisions: [] }, { rest: { setId: 'x y', decision: 'keep' } }]) expect((await admin.post('/api/admin/review/decisions', body)).status).toBe(400);
    expect((await admin.post('/api/admin/review/decisions', { rest: { setId: 'set-none', decision: 'keep' } })).status).toBe(404);
    expect((await lee.post('/api/admin/review/decisions', { rest: { setId: third.set.id, decision: 'keep' } })).status).toBe(403);
  });

  it('a reason in the email is only ever one an administrator typed on the site: not their assistant\'s, not a relative\'s', async () => {
    const { t, bea, lee, edits, review, helper, consent } = await world();
    await consent(lee);
    await consent(bea);
    const asLee = await bearer(t, lee);
    const act = await helper();
    const note = 'Written by someone else.';
    const send = async (who: string, places: string[]) => edits.submitSet(asLee, who, { summary: SUMMARY, sources: [register], changes: places.map(home) }, mcp);
    const said = async (run: () => Promise<unknown>) => {
      t.outbox.length = 0;
      await run();
      expect(t.outbox.map((m) => m.to)).toEqual(['lee@family.test']);
      const [mail] = t.outbox;
      for (const body of [mail.subject, mail.text, mail.html]) expect(body).not.toMatch(/Written by|administrator wrote/);
      expect(mail.text).toMatch(/reasons? given, .*under My suggestions/);
    };
    // an administrator's assistant answers nobody but its own administrator, so what it writes reaches no relative
    const toRead = await send('gus', ['Harwell', 'Tarrow']);
    const single = await edits.submit(asLee, 'gus', { ...home('Fairholt'), sources: [register] }, mcp);
    t.outbox.length = 0;
    const tried = await review.decide(act, { decisions: [...toRead.results, single.change].map((r) => ({ id: r.id, decision: 'decline', note })) }, mcp);
    expect(tried.results.map((r) => r.code)).toEqual(['sent_by_others', 'sent_by_others', 'sent_by_others']);
    expect(t.outbox).toEqual([]);
    // the person it is about, answering a set
    const byBea = await send('bea', ['Harwell', 'Tarrow']);
    await said(async () => expect((await bea.post('/api/me/approvals/decisions', { rest: { setId: byBea.set.id, reading: await readingAt(bea, byBea.set.id), decision: 'decline', note } })).status).toBe(200));
  });

  it('someone new whose name is in the tree: someone else, or that very person, said with the decision; the sender still hears once', async () => {
    const { t, admin, lee, edits, review, helper, consent } = await world();
    await consent(lee);
    const kin = (relation: string, kind: string, name: string) => ({ op: { op: 'connection-add', relation, kind, other: { newPerson: { name } }, allowDuplicate: true, allowUnusual: true }, ...own });
    const { set, results } = await edits.submitSet(await bearer(t, lee), 'gus', { summary: SUMMARY, sources: [register], changes: [kin('child', 'birth', 'Sam Alder'), kin('partner', 'partnership', 'Jan Březina'), home('Harwell')] }, mcp);
    const [sam, second, lived] = results.map((r) => r.id);
    const items = (await admin.get(`/api/review/sets/${set.id}`)).body.items;
    expect(items.find((i: any) => i.id === second).candidates[0].personId).toBe('jan');
    const keep = { id: sam, decision: 'keep' };
    expect((await admin.post('/api/admin/review/decisions', { decisions: [keep] })).body.results).toMatchObject([{ id: sam, outcome: 'refused', code: 'namesake_exists' }]);
    // not an assistant's to say, of what its own administrator sent either
    const user = await helper();
    const alone = (await edits.submitSet(user, 'gus', { summary: SUMMARY, sources: [register], changes: [kin('child', 'birth', 'Sam Alder')] }, mcp)).results[0].id;
    expect((await review.decide(user, { decisions: [{ id: alone, decision: 'keep', allowDuplicate: true }] }, { via: 'mcp' })).results).toMatchObject([{ outcome: 'refused', code: 'namesake_exists' }]);
    t.outbox.length = 0;
    const done = await admin.post('/api/admin/review/decisions', { decisions: [{ ...keep, allowDuplicate: true }, { id: second, decision: 'keep', existingPersonId: 'jan' }, { id: lived, decision: 'keep' }] });
    expect(done.body.results).toMatchObject([{ outcome: 'applied' }, { outcome: 'applied' }, { outcome: 'applied' }]);
    const { index } = await t.app.deps.tree.get();
    const called = (name: string) => index.people.filter((p) => p.name === name).length;
    expect([called('Jan Březina'), called('Sam Alder')]).toEqual([1, 2]);
    expect(t.outbox.filter((m) => m.to === 'lee@family.test' && /kept/.test(m.text))).toHaveLength(1);
  });

  it('an administrator\'s assistant decides too, but keeps no removal and no picture; what it did is on record', async () => {
    const { t, admin, lee, edits, review, suggestions, helper, consent } = await world();
    await consent(lee);
    const [asLee, user] = [await bearer(t, lee), await helper()];
    const uploadId = await uploadFile(t, admin);
    const { set, results } = await edits.submitSet(user, 'gus', { summary: SUMMARY, sources: [register], changes: [home('Harwell'), { op: { op: 'picture-add', uploadId } }, fields({ died: { p: null } })] }, mcp);
    const [added, picture, emptied] = results.map((r) => r.id);
    await expect(suggestions.decide(asLee, added, { decision: 'approve' }, { via: 'mcp' })).rejects.toMatchObject({ code: 'forbidden' });
    const kept = await review.decide(user, { rest: { setId: set.id, reading: readingOf(results.map((r) => r.id)), decision: 'keep' } }, { via: 'mcp' });
    expect(kept.results).toMatchObject([{ id: added, outcome: 'applied' }, { id: picture, outcome: 'refused', code: 'needs_person' }, { id: emptied, outcome: 'refused', code: 'needs_person' }]);
    expect(kept.set?.counts).toMatchObject({ waiting: 2, applied: 1 });
    expect((await review.decide(user, { decisions: [{ id: emptied, decision: 'decline' }] }, { via: 'mcp' })).results).toEqual([{ id: emptied, outcome: 'declined' }]);
    const items = (await admin.get(`/api/review/sets/${set.id}`)).body.items;
    expect(items.find((i: any) => i.id === added)).toMatchObject({ via: 'mcp', decidedVia: 'mcp', state: 'applied' });
    expect(items.find((i: any) => i.id === emptied)).toMatchObject({ removal: true, decidedVia: 'mcp', state: 'declined' });
    // the assistant may read the whole set when it says it asks as the administrator
    expect(await review.one(user, set.id)).toBeNull();
    expect((await review.one(user, set.id, { asAdmin: true }))?.items).toHaveLength(3);
    // a scan or photograph attached to anything is looked at by a person as well
    const scan = await uploadFile(t, admin);
    const sent = await admin.post('/api/suggestions', { kind: 'correction', personId: 'gus', summary: 'His trade', sources: goodSources, attachments: [scan] });
    expect((await review.decide(user, { decisions: [{ id: sent.body.suggestion.id, decision: 'keep' }] }, { via: 'mcp' })).results).toMatchObject([{ outcome: 'refused', code: 'needs_person' }]);
    // a set belongs to whoever opened it
    await expect(suggestions.create(asLee, { kind: 'other', summary: 'A note', sources: agentSources }, { via: 'mcp', batchId: set.id })).rejects.toMatchObject({ code: 'unknown_set' });
  });

  it('an administrator who turns down what their own assistant sent has declined it, and a sender who takes theirs back has withdrawn it', async () => {
    const { t, admin, lee, edits, helper, consent } = await world();
    await consent(lee);
    const user = await helper();
    const mine = await edits.submitSet(user, 'gus', { summary: SUMMARY, sources: [register], changes: [home('Harwell')] }, mcp);
    const done = await admin.post('/api/admin/review/decisions', { rest: { setId: mine.set.id, reading: await readingAt(admin, mine.set.id), decision: 'decline' } });
    expect(done.body.set.counts).toEqual({ waiting: 0, applied: 0, declined: 1, withdrawn: 0 });
    const theirs = await edits.submitSet(await bearer(t, lee), 'gus', { summary: SUMMARY, sources: [register], changes: [home('Tarrow')] }, mcp);
    expect((await lee.post(`/api/suggestions/${theirs.results[0].id}/withdraw`)).status).toBe(200);
    expect(await row(t, theirs.results[0].id)).toMatchObject({ decided_role: 'sender', decided_via: 'web' });
    expect((await admin.get(`/api/review/sets/${theirs.set.id}`)).body.set.counts).toMatchObject({ withdrawn: 1, declined: 0 });
  });
});
