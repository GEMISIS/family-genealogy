/**
 * What happens to a member's own entries when who they are changes, or their account goes: what is taken back waits
 * again and is told nowhere, what is on a page or in the queue outlives the account, and a merge takes it along.
 * (The setup of somebody who waits: waiting-setup.test.ts.)
 */
import { describe, expect, it } from 'vitest';
import { createGroupInvite } from '../src/core/invites';
import { PLACE_USES, WAITING_LIMITS, placeOfAccount, settleOn, takeBack } from '../src/core/waiting';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, inviteFor, makeApp, photo, signIn, signInAdmin, signUpRelative, uploadFile } from './fixtures';

const ok = <T extends { status: number; body: unknown }>(r: T): T => {
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBeLessThan(300);
  return r;
};
const one = async (t: TestApp, sql: string, params: unknown[] = []) => (await t.db.query<Record<string, unknown>>(sql, params))[0];
const count = async (t: TestApp, from: string, params: unknown[] = []) => Number((await one(t, `SELECT count(*) AS n FROM ${from}`, params)).n);
const version = async (t: TestApp) => Number((await one(t, 'SELECT version FROM fh.tree_version')).version);
const queue = async (admin: Client) => (await admin.get('/api/admin/identity')).body.requests;
const contributions = async (admin: Client, status = 'pending') => (await admin.get(`/api/admin/contributions?status=${status}`)).body.contributions;
const approve = async (admin: Client, c: { id: string; events: { id: string }[]; pictures: { id: string }[] }) => ok(await admin.post(`/api/admin/contributions/${c.id}/decision`, { decision: 'approve', events: c.events.map((e) => e.id), pictures: c.pictures.map((p) => p.id) }));
const remove = (admin: Client, sub: string) => admin.post('/api/admin/remove', { kind: 'account', id: sub, reason: 'Asked for it' });
/** Lee, a cousin, with an account and no part in it: what they see the family sees. */
const cousin = async (t: TestApp) => signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
const seen = async (c: Client, id: string) => JSON.stringify([(await c.get(`/api/people/${id}/life`)).body, (await c.get(`/api/people/${id}`)).body]);

const story = async (c: Client) => (await c.get('/api/me/story')).body;
/** Somebody who joined with a group link and asked to be added. */
async function waiting(mode: 'approve-first' | 'at-once' = 'approve-first') {
  const t = makeApp({ memberChanges: mode });
  const admin = await signInAdmin(t);
  const { code } = await createGroupInvite(t.db, { label: 'Alder cousins', expiresDays: 7, maxUses: 5 }, 'fixture-admin', t.now());
  const c = new Client(t.app);
  ok(await c.post('/api/auth/register', { email: 'rowan@family.test', password: PASSWORD, givenName: 'Rowan', familyName: 'Linden', inviteCode: code }));
  ok(await c.post('/api/auth/confirm', { email: 'rowan@family.test', code: t.auth.lastCode('rowan@family.test'), password: PASSWORD }));
  ok(await signIn(t, c, 'rowan@family.test'));
  const sub = (await c.get('/api/me')).body.user.sub as string;
  ok(await c.post('/api/setup/identity/request', { name: 'Rowan Linden', relation: 'A cousin' }));
  return { t, admin, c, sub };
}
/** Bea, settled, whom an administrator takes off her person and links to her again: she is asked once more. */
async function settledBea(mode: 'approve-first' | 'at-once' = 'approve-first') {
  const t = makeApp({ memberChanges: mode });
  const admin = await signInAdmin(t);
  const c = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const sub = (await c.get('/api/me')).body.user.sub as string;
  const relinked = async () => {
    ok(await admin.post(`/api/admin/users/${sub}/link`, { unlink: true }));
    ok(await admin.post(`/api/admin/users/${sub}/link`, { set: 'bea' }));
    // (being taken off a person ends the session)
    t.advance(1000);
    ok(await signIn(t, c, 'bea@family.test'));
  };
  const notMe = async () => {
    ok(await c.post('/api/setup/identity', { confirm: false }));
    ok(await c.post('/api/setup/identity/request', { name: 'Bea Linden', relation: 'By marriage' }));
  };
  return { t, admin, c, sub, relinked, notMe };
}

describe('what is taken back from a person', () => {
  it('waits again, though the family saw it there at once, and arrives on the next page as their own entry, not as one an administrator approved', async () => {
    const { t, admin, c, sub, relinked, notMe } = await settledBea('at-once');
    const lee = await cousin(t);
    const event = ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill', place: 'Tarrow, England' })).body.event;
    expect(event.review).toBe('approved');
    expect(await seen(lee, 'bea')).toContain('Began at the mill');
    await relinked();
    const before = await version(t);
    await notMe();
    // off the page, for every function that holds the record
    expect(await version(t)).toBeGreaterThan(before);
    expect(await seen(lee, 'bea')).not.toContain('Began at the mill');
    expect(await one(t, 'SELECT person_id, review FROM fh.event WHERE id = $1', [event.id])).toEqual({ person_id: placeOfAccount(sub), review: 'pending' });
    // theirs to change and to take away meanwhile
    const again = ok(await c.patch(`/api/me/story/events/${event.id}`, { text: 'Began at the bakery' })).body.event;
    const other = ok(await c.post('/api/me/story/events', { kind: 'work', text: 'A year at sea' })).body.event;
    ok(await c.del(`/api/me/story/events/${other.id}`));

    ok(await admin.post(`/api/admin/identity/requests/${(await queue(admin))[0].id}/decision`, { decision: 'approve', existingPersonId: 'uma' }));
    expect(await one(t, 'SELECT person_id, review FROM fh.event WHERE id = $1', [again.id])).toEqual({ person_id: 'uma', review: 'approved' });
    expect(await seen(lee, 'uma')).toContain('Began at the bakery');
    expect(await contributions(admin)).toEqual([]);
    expect(await one(t, 'SELECT c.status, c.decided_by, c.person_id FROM fh.contribution c JOIN fh.event e ON e.contribution_id = c.id WHERE e.id = $1', [again.id])).toEqual({ status: 'approved', decided_by: sub, person_id: 'uma' });
    // in the log under their name, where it can be taken back
    const [line] = (await admin.get(`/api/admin/changes?table=event&row=${again.id}`)).body.changes;
    expect(line).toMatchObject({ action: 'create', by: sub, member: true, canUndo: true });
    ok(await admin.post(`/api/admin/changes/${line.id}/undo`, { reason: 'Not so' }));
    expect(await seen(lee, 'uma')).not.toContain('Began at the bakery');
  });

  it('a picture that names somebody else with an account waits for an administrator; the rest arrives, and the portrait waits with it', async () => {
    const { t, admin, c, sub, relinked, notMe } = await settledBea('at-once');
    // (Lee has no account yet, so the name is on it at once; they have one by the time it is delivered)
    const both = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), people: ['lee'], profile: true, caption: 'At the shore' })).body.picture.id as string;
    const alone = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), people: ['gus'], caption: 'On the quay' })).body.picture.id as string;
    const lee = await cousin(t);
    await relinked();
    await notMe();
    ok(await admin.post(`/api/admin/identity/requests/${(await queue(admin))[0].id}/decision`, { decision: 'approve', existingPersonId: 'uma' }));
    expect(await one(t, 'SELECT review FROM fh.media WHERE id = $1', [both])).toEqual({ review: 'pending' });
    expect(await one(t, 'SELECT review FROM fh.media WHERE id = $1', [alone])).toEqual({ review: 'approved' });
    expect((await lee.get(`/api/story/pictures/${both}/file`)).status).toBe(403);
    expect((await lee.get(`/api/story/pictures/${alone}/file`)).status).toBe(302);
    expect(await seen(lee, 'lee')).not.toContain('At the shore');
    expect((await lee.get('/api/people/uma')).body.person.photo).toBeFalsy();
    const [item, ...rest] = await contributions(admin);
    expect(rest).toEqual([]);
    expect(item).toMatchObject({ personId: 'uma', by: { sub }, events: [], pictures: [{ id: both, profile: true }] });
    expect((await admin.get('/api/admin/notices')).body.notices.filter((n: { type: string }) => n.type === 'contribution')).toEqual([expect.objectContaining({ refId: item.id })]);
    // changing something else about it does not let it out: it waits under its new id, for as long as it names them
    t.advance(1000);
    ok(await c.post('/api/setup/identity', { confirm: true }));
    const renamed = ok(await c.patch(`/api/me/story/pictures/${both}`, { caption: 'At the pier' })).body.picture;
    expect(renamed).toMatchObject({ review: 'pending', people: ['uma', 'lee'] });
    expect(await seen(lee, 'lee')).not.toContain('At the pier');
    expect((await lee.get(`/api/story/pictures/${renamed.id}/file`)).status).toBe(403);
    // the name taken off, it is a picture of their own
    const alone2 = ok(await c.patch(`/api/me/story/pictures/${renamed.id}`, { people: [] })).body.picture;
    expect(alone2).toMatchObject({ review: 'approved', people: ['uma'] });
    expect((await lee.get(`/api/story/pictures/${alone2.id}/file`)).status).toBe(302);
  });

  it('anybody else in a picture waits where no administrator has said that the link is right', async () => {
    const { t, c, sub, relinked, notMe } = await settledBea('at-once');
    const picture = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), people: ['gus'] })).body.picture.id as string;
    await relinked();
    await notMe();
    await t.db.tx(async (q) => {
      await q.execute("UPDATE fh.account SET person_id = 'uma', status = 'active', link_state = 'self-confirmed' WHERE id = $1", [sub]);
      await settleOn(q, sub, 'uma', t.now(), true);
    });
    expect(await one(t, 'SELECT review FROM fh.media WHERE id = $1', [picture])).toEqual({ review: 'pending' });
  });

  it('confirmed on the person it is on already, what waits there goes on waiting', async () => {
    const { t, admin, c, sub } = await settledBea('at-once');
    const lee = await cousin(t);
    await t.db.execute("UPDATE fh.account SET link_state = 'self-confirmed' WHERE id = $1", [sub]);
    t.app.deps.forgetUser(sub);
    const event = ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill' })).body.event;
    // (as an administrator left it while members' changes waited)
    await t.db.execute("UPDATE fh.event SET review = 'pending' WHERE id = $1", [event.id]);
    await t.db.execute("UPDATE fh.contribution SET status = 'pending', decided_by = NULL, decided_at = NULL WHERE account_id = $1", [sub]);
    ok(await admin.post(`/api/admin/users/${sub}/link`, { set: 'bea' }));
    expect(await one(t, 'SELECT person_id, review FROM fh.event WHERE id = $1', [event.id])).toEqual({ person_id: 'bea', review: 'pending' });
    expect(await seen(lee, 'bea')).not.toContain('Began at the mill');
  });

  it('a portrait sent while they waited takes the place of an earlier one of theirs', async () => {
    const { t, admin, c, sub } = await waiting('at-once');
    const picture = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), profile: true })).body.picture.id as string;
    await t.db.execute("INSERT INTO fh.media (id, s3_key, kind, origin, contributed_by, review, position, created_at, updated_at) VALUES ('self-old', 'media/old.jpg', 'portrait', 'self', $1, 'approved', 1, now(), now())", [sub]);
    await t.db.execute("INSERT INTO fh.media_person (media_id, person_id, is_profile_picture, position, person_position, created_at, updated_at) VALUES ('self-old', 'uma', true, 0, 1, now(), now())");
    ok(await admin.post(`/api/admin/users/${sub}/link`, { set: 'uma' }));
    expect(await t.db.query("SELECT media_id FROM fh.media_person WHERE person_id = 'uma' AND is_profile_picture")).toEqual([{ media_id: picture }]);
  });

  it.each(['approve-first', 'at-once'] as const)('takes no administrator\'s approval with it, whatever its row says (%s)', async (mode) => {
    const { t, admin, c, sub } = await waiting(mode);
    ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill' }));
    ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c) }));
    for (const table of ['event', 'media']) await t.db.execute(`UPDATE fh.${table} SET review = 'approved' WHERE contributed_by = $1`, [sub]);
    await t.db.execute("UPDATE fh.contribution SET status = 'approved', decided_by = 'fixture-admin' WHERE account_id = $1", [sub]);
    ok(await admin.post(`/api/admin/users/${sub}/link`, { set: 'uma' }));
    // it waits, or it is shown as their own: decided by them, or by nobody
    const made = await t.db.query('SELECT c.status, c.decided_by, e.review FROM fh.event e JOIN fh.contribution c ON c.id = e.contribution_id WHERE e.contributed_by = $1', [sub]);
    expect(made).toEqual([mode === 'at-once' ? { status: 'approved', decided_by: sub, review: 'approved' } : expect.objectContaining({ review: 'pending' })]);
    for (const table of ['event', 'media']) expect(await count(t, `fh.${table} WHERE contributed_by = $1 AND review <> $2`, [sub, mode === 'at-once' ? 'approved' : 'pending']), table).toBe(0);
  });

  it('a picture that shows the very person they are then linked to is put on them once, on either page', async () => {
    for (const how of ['identity', 'accounts'] as const) {
      const { t, admin, c, sub, relinked, notMe } = await settledBea();
      const picture = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), people: ['lee'], profile: true })).body.picture.id as string;
      await relinked();
      await notMe();
      // while they wait they are not shown who else is in it
      expect((await c.get('/api/me/story')).body.pictures).toEqual([expect.objectContaining({ id: picture, people: [placeOfAccount(sub)] })]);
      if (how === 'identity') ok(await admin.post(`/api/admin/identity/requests/${(await queue(admin))[0].id}/decision`, { decision: 'approve', existingPersonId: 'lee' }));
      else ok(await admin.post(`/api/admin/users/${sub}/link`, { set: 'lee' }));
      expect(await t.db.query('SELECT person_id, is_profile_picture FROM fh.media_person WHERE media_id = $1', [picture])).toEqual([{ person_id: 'lee', is_profile_picture: true }]);
      expect(await count(t, "fh.person WHERE id LIKE 'waiting%'")).toBe(0);
    }
  });

  it('is told by nothing: the change log keeps that it was, and a town only they named is no place any more', async () => {
    const { t, admin, c, sub } = await waiting();
    ok(await c.post('/api/me/story/events', { kind: 'residence', place: 'Millbrook, England', text: 'By the river' }));
    ok(await c.post('/api/me/story/events', { kind: 'work', place: 'Dunmere, England', text: 'Began at the mill' }));
    ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), caption: 'At the shore', place: 'Harwell, England' }));
    ok(await admin.post(`/api/admin/users/${sub}/link`, { set: 'lee' }));
    const lines = () => t.db.query<{ action: string; before: unknown; after: unknown; row_id: string }>("SELECT action, before, after, row_id FROM fh.change_log WHERE table_name IN ('event', 'media') AND account_id = $1", [sub]);
    const TOLD = /Millbrook|Dunmere|Harwell|mill|shore|river|lee/;
    expect(JSON.stringify(await lines())).toMatch(TOLD);
    // somebody else lived in one of the towns: that one is a place of the record
    const town = String((await one(t, "SELECT id FROM fh.place WHERE name LIKE 'Dunmere%'")).id);
    await t.db.execute("UPDATE fh.person SET birth_place_id = $1 WHERE id = 'uma'", [town]);

    ok(await c.post('/api/setup/identity', { confirm: false }));
    expect((await lines()).length).toBe(3);
    expect(JSON.stringify((await lines()).map((l) => [l.before, l.after]))).not.toMatch(TOLD);
    expect((await t.db.query<{ name: string }>("SELECT name FROM fh.place WHERE name LIKE 'Millbrook%' OR name LIKE 'Harwell%' OR name LIKE 'Dunmere%'")).map((p) => p.name)).toEqual(['Dunmere, England']);
    expect((await admin.get('/api/admin/changes?limit=200')).status).toBe(200);
    // the words are theirs still, until the account goes
    expect(await count(t, 'fh.event WHERE person_id = $1 AND text IS NOT NULL', [placeOfAccount(sub)])).toBe(2);
    ok(await remove(admin, sub));
    for (const table of ['event', 'media', 'person', 'change_log', 'contribution', 'identity_request', 'attachment', 'place']) {
      if (table !== 'place') expect(JSON.stringify(await t.db.query(`SELECT * FROM fh.${table}`)), table).not.toMatch(/Millbrook|Harwell|the mill|the shore|the river/);
    }
  });

  it('as the site left it before this was so: what is on the provisional person is untold when the account goes, with others in its pictures', async () => {
    const { t, admin, c, sub, relinked, notMe } = await settledBea();
    ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill' }));
    ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), people: ['lee'], caption: 'At the shore' }));
    const kept = await t.db.query<{ id: string; after: unknown }>("SELECT id, after FROM fh.change_log WHERE table_name IN ('event', 'media') AND after IS NOT NULL AND account_id = $1", [sub]);
    await relinked();
    await notMe();
    for (const k of kept) await t.db.execute('UPDATE fh.change_log SET after = $2 WHERE id = $1', [k.id, k.after]);
    ok(await remove(admin, sub));
    expect(await count(t, 'fh.media WHERE contributed_by = $1', [sub])).toBe(0);
    for (const k of kept) expect(await one(t, 'SELECT after FROM fh.change_log WHERE id = $1', [k.id])).toEqual({ after: null });
  });

  it('every column that names a place is known to it', async () => {
    const t = makeApp();
    const rows = await t.db.query<{ t: string; c: string }>("SELECT c.conrelid::regclass::text AS t, a.attname::text AS c FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] WHERE c.contype = 'f' AND c.confrelid = 'fh.place'::regclass");
    expect(rows.map((r) => `${r.t}.${r.c}`).sort()).toEqual(PLACE_USES.map(([table, column]) => `fh.${table}.${column}`).sort());
  });
});

describe('linking at the same moment', () => {
  it('a request sent as the account is linked is refused, and none is left waiting', async () => {
    for (const how of ['request', 'claim'] as const) {
      const t = makeApp();
      const admin = await signInAdmin(t);
      const { code } = await createGroupInvite(t.db, { label: 'Alder cousins', expiresDays: 7, maxUses: 5 }, 'fixture-admin', t.now());
      const c = new Client(t.app);
      ok(await c.post('/api/auth/register', { email: 'rowan@family.test', password: PASSWORD, givenName: 'Rowan', familyName: 'Linden', inviteCode: code }));
      ok(await c.post('/api/auth/confirm', { email: 'rowan@family.test', code: t.auth.lastCode('rowan@family.test'), password: PASSWORD }));
      ok(await signIn(t, c, 'rowan@family.test'));
      const sub = (await c.get('/api/me')).body.user.sub as string;
      const ref = how === 'claim' ? (await c.post('/api/setup/identity/search', { name: 'Bea Alder', born: '1975' })).body.candidates[0].ref : '';
      // an administrator is quicker: between the look at the account and the write
      const { tx } = t.db;
      t.db.tx = async (fn) => {
        t.db.tx = tx;
        ok(await admin.post(`/api/admin/users/${sub}/link`, { set: 'uma' }));
        return t.db.tx(fn);
      };
      const r = how === 'claim' ? await c.post('/api/setup/identity/claim', { ref }) : await c.post('/api/setup/identity/request', { name: 'Rowan Linden', relation: 'A cousin' });
      expect(r, how).toMatchObject({ status: 409, body: { error: 'already_linked' } });
      expect(await count(t, 'fh.identity_request WHERE account_id = $1', [sub]), how).toBe(0);
      expect(await one(t, 'SELECT person_id FROM fh.account WHERE id = $1', [sub])).toEqual({ person_id: 'uma' });
      expect(await queue(admin)).toEqual([]);
    }
  });

  it('whichever way it is linked, no request is left waiting on it', async () => {
    for (const how of ['identity', 'accounts'] as const) {
      const { t, admin, sub } = await waiting();
      const [request] = await queue(admin);
      await t.db.execute("INSERT INTO fh.identity_request (id, account_id, status, details, created_at, updated_at) VALUES ('second', $1, 'pending', '{}', now(), now())", [sub]);
      if (how === 'identity') ok(await admin.post(`/api/admin/identity/requests/${request.id}/decision`, { decision: 'approve', existingPersonId: 'uma' }));
      else ok(await admin.post(`/api/admin/users/${sub}/link`, { set: 'uma' }));
      expect(await count(t, "fh.identity_request WHERE account_id = $1 AND status = 'pending'", [sub]), how).toBe(0);
    }
  });

  it('a refusal by the database is called what it is: a taken person only when the person is taken', async () => {
    const { t, admin, c } = await waiting();
    ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill' }));
    await t.db.execute("CREATE UNIQUE INDEX one_line ON fh.event (person_id) WHERE origin = 'self' AND person_id = 'uma'");
    await t.db.execute("INSERT INTO fh.event (id, person_id, kind, origin, position, created_at, updated_at) VALUES ('self-old', 'uma', 'work', 'self', 1, now(), now())");
    const [request] = await queue(admin);
    const r = await admin.post(`/api/admin/identity/requests/${request.id}/decision`, { decision: 'approve', existingPersonId: 'uma' });
    expect(r).toMatchObject({ status: 409, body: { error: 'conflict' } });
    expect(r.body.message).toContain('no other account');
    expect(await queue(admin)).toHaveLength(1);
  });
});

describe('somebody nobody has vouched for', () => {
  it('sends JPEG and PNG only, by name and by content: no scan reaches the decoder', async () => {
    const { t, c } = await waiting();
    const lee = await cousin(t);
    const tiff = await photo({ type: 'image/tiff' });
    expect((await c.post('/api/uploads', { name: 'scan.tif', type: 'image/tiff', size: tiff.length })).body.error).toBe('invalid_upload');
    // announced as something else, it is turned away by its first bytes, and does not stay
    const uploadId = await uploadFile(t, c, { type: 'image/jpeg', bytes: tiff });
    const key = String((await one(t, 'SELECT s3_key FROM fh.attachment WHERE id = $1', [uploadId])).s3_key);
    expect((await c.post('/api/me/story/pictures', { uploadId })).body.error).toBe('not_an_image');
    expect(await t.blobs.head(key)).toBeNull();
    for (const type of ['image/jpeg', 'image/png']) ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c, { type, bytes: await photo({ type }) }) }));
    ok(await lee.post('/api/me/story/pictures', { uploadId: await uploadFile(t, lee, { type: 'image/tiff', bytes: tiff }) }));
  });

  it('changes their name as often as anything else of theirs in a day, and no more', async () => {
    const { t, c } = await waiting();
    let asked = 0;
    const { updateUser } = t.auth;
    t.auth.updateUser = (...a) => { asked++; return updateUser.apply(t.auth, a); };
    for (let i = 0; i < WAITING_LIMITS.changesPerDay; i++) ok(await c.patch('/api/me', { givenName: 'Rowan' }));
    expect(await c.patch('/api/me', { givenName: 'Rowan' })).toMatchObject({ status: 429, body: { error: 'too_many_changes' } });
    expect(asked).toBe(WAITING_LIMITS.changesPerDay);
    t.advance(86400_000);
    ok(await signIn(t, c, 'rowan@family.test'));
    ok(await c.patch('/api/me', { givenName: 'Rowan' }));
  });

  it('nothing in the log says whom they said they were, or were linked to', async () => {
    const { t, admin, c, sub } = await waiting();
    ok(await admin.post(`/api/admin/identity/requests/${(await queue(admin))[0].id}/decision`, { decision: 'decline' }));
    ok(await admin.post(`/api/admin/users/${sub}/link`, { set: 'uma' }));
    ok(await admin.post('/api/admin/invites', { personId: 'lee', expiresDays: 7 }));
    ok(await c.post('/api/setup/identity', { confirm: true }));
    for (const event of ['identity_requested', 'link_set', 'invite_created', 'identity_confirmed']) expect(t.log.some((l) => l.event === event), event).toBe(true);
    for (const l of t.log.filter((x) => /^(identity|link|invite)_/.test(x.event))) expect(Object.keys(l.fields ?? {}), l.event).not.toContain('personId');
  });
});

describe('an account that is removed', () => {
  it('leaves what was approved on the page, and what waits in the queue, from a member who has no account any more', async () => {
    const { t, admin, c, sub } = await settledBea();
    const lee = await cousin(t);
    ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill' }));
    ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), caption: 'At the shore' }));
    await approve(admin, (await contributions(admin))[0]);
    ok(await c.post('/api/me/story/events', { kind: 'residence', place: 'Millbrook, England' }));
    const portrait = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), profile: true })).body.picture.id as string;

    ok(await remove(admin, sub));
    expect(await count(t, 'fh.account WHERE id = $1', [sub])).toBe(0);
    expect(await seen(lee, 'bea')).toContain('Began at the mill');
    expect(await seen(lee, 'bea')).toContain('At the shore');
    expect(await seen(lee, 'bea')).not.toContain('Millbrook');
    const [item, ...rest] = await contributions(admin);
    expect(rest).toEqual([]);
    expect(item).toMatchObject({ personId: 'bea', personName: 'Bea Alder', by: { sub, name: 'A member', email: '', gone: true } });
    expect([item.events.length, item.pictures.length]).toEqual([1, 1]);
    expect((await contributions(admin, 'approved'))[0].by).toMatchObject({ name: 'A member', gone: true });
    expect((await admin.get(`/api/story/pictures/${portrait}/file`)).status).toBe(302);
    // it is decided as any other, and its notice goes with it
    await approve(admin, item);
    expect(await seen(lee, 'bea')).toContain('Millbrook');
    expect((await admin.get('/api/admin/notices')).body.notices.filter((n: { type: string }) => n.type === 'contribution')).toEqual([]);

    // the same person with a new account: their page as it is, and entries of its own
    const back = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea2@family.test', 'Bea', 'Alder');
    expect((await back.get('/api/me/story')).body).toMatchObject({ events: [], pictures: [], contribution: null });
  });

  it('what was declined is still listed as that, and can be removed for good', async () => {
    const { t, admin, c, sub } = await settledBea();
    const event = ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill' })).body.event;
    const [item] = await contributions(admin);
    ok(await remove(admin, sub));
    ok(await admin.post(`/api/admin/contributions/${item.id}/decision`, { decision: 'decline' }));
    expect((await contributions(admin, 'declined'))[0]).toMatchObject({ id: item.id, events: [{ id: event.id }], by: { gone: true } });
    ok(await admin.post('/api/admin/remove', { kind: 'event', id: event.id, reason: 'Not so' }));
    expect(await count(t, 'fh.event WHERE id = $1', [event.id])).toBe(0);
  });

  it('takes the notice of its own request with it', async () => {
    const { t, admin, sub } = await waiting();
    const mine = async () => (await admin.get('/api/admin/notices')).body.notices.filter((n: { accountId: string }) => n.accountId === sub);
    expect(await mine()).toHaveLength(1);
    ok(await remove(admin, sub));
    expect(await mine()).toEqual([]);
    expect(await count(t, 'fh.identity_request')).toBe(0);
  });
});

describe('two people who are one', () => {
  it('what their members sent goes to the one who is kept, and what waits is one contribution, as the preview says', async () => {
    const { t, admin, c, sub } = await settledBea();
    ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill' }));
    await approve(admin, (await contributions(admin))[0]);
    ok(await c.post('/api/me/story/events', { kind: 'work', text: 'A year at sea' }));
    // the account is somebody else by now, and has sent something as them too
    ok(await admin.post(`/api/admin/users/${sub}/link`, { set: 'uma' }));
    ok(await c.post('/api/setup/identity', { confirm: true }));
    const picture = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), caption: 'At the shore' })).body.picture.id as string;
    expect(await contributions(admin)).toHaveLength(2);

    const preview = ok(await admin.post('/api/admin/people/bea/merge', { into: 'uma', dryRun: true })).body.merged;
    expect(preview).toMatchObject({ dryRun: true, moved: { contributions: 2 } });
    expect(await contributions(admin)).toHaveLength(2);
    const merged = ok(await admin.post('/api/admin/people/bea/merge', { into: 'uma', reason: 'The same woman' })).body.merged;
    expect(merged.moved).toEqual(preview.moved);
    const [item, ...rest] = await contributions(admin);
    expect(rest).toEqual([]);
    expect(item).toMatchObject({ personId: 'uma', events: [{ text: 'A year at sea' }], pictures: [{ id: picture }] });
    expect((await contributions(admin, 'approved'))[0]).toMatchObject({ personId: 'uma', events: [{ text: 'Began at the mill' }] });
    expect((await admin.get('/api/admin/notices')).body.notices.filter((n: { type: string }) => n.type === 'contribution')).toEqual([expect.objectContaining({ refId: item.id })]);
    const story = (await c.get('/api/me/story')).body;
    expect(story.events.map((e: { text: string }) => e.text).sort()).toEqual(['A year at sea', 'Began at the mill']);
  });

  it('also when the account that sent it is gone', async () => {
    const { t, admin, c, sub } = await settledBea();
    ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill' }));
    ok(await remove(admin, sub));
    ok(await admin.post('/api/admin/people/bea/merge', { into: 'uma', reason: 'The same woman' }));
    expect((await contributions(admin))[0]).toMatchObject({ personId: 'uma', by: { gone: true } });
    expect(await count(t, "fh.event WHERE person_id = 'uma' AND contributed_by = $1", [sub])).toBe(1);
  });
});

it('nothing is taken back where nothing waits', async () => {
  const t = makeApp();
  await t.db.tx((q) => takeBack(q, 'nobody', 'bea', new Date(t.now()).toISOString()));
  expect(await count(t, "fh.person WHERE id LIKE 'waiting%'")).toBe(0);
});

describe('what an administrator has said no to', () => {
  /** An entry and a portrait of Bea's that an administrator turned down, with a note. */
  async function turnedDown(mode: 'approve-first' | 'at-once') {
    const world = await settledBea(mode);
    const { t, admin, c, sub } = world;
    const event = ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill', date: '1995' })).body.event.id as string;
    const picture = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), profile: true, caption: 'At the shore' })).body.picture.id as string;
    if (mode === 'approve-first') {
      for (const item of await contributions(admin)) ok(await admin.post(`/api/admin/contributions/${item.id}/decision`, { decision: 'decline', note: 'Not so.' }));
    } else {
      // (as it was left while members' changes waited)
      for (const table of ['event', 'media']) await t.db.execute(`UPDATE fh.${table} SET review = 'pending' WHERE contributed_by = $1`, [sub]);
      await t.db.execute("UPDATE fh.contribution SET status = 'declined', note = 'Not so.', decided_by = 'fixture-admin' WHERE account_id = $1", [sub]);
      t.app.deps.tree.invalidate();
    }
    return { ...world, event, picture };
  }
  const unseen = async (lee: Client, id: string, picture: string) => {
    expect(await seen(lee, id)).not.toMatch(/Began at the mill|At the shore/);
    expect((await lee.get(`/api/story/pictures/${picture}/file`)).status).toBeGreaterThanOrEqual(403);
  };

  it.each(['approve-first', 'at-once'] as const)('stays said wherever it goes with the account, and its member still has it with the note (%s)', async (mode) => {
    const { t, admin, c, sub, relinked, notMe, event, picture } = await turnedDown(mode);
    const lee = await cousin(t);
    const kept = async (personId: string) => {
      for (const [table, id] of [['event', event], ['media', picture]]) {
        expect(await one(t, `SELECT e.review, c.status, c.note, c.decided_by IS NOT NULL AS decided, c.person_id FROM fh.${table} e JOIN fh.contribution c ON c.id = e.contribution_id WHERE e.id = $1`, [id]), table).toEqual({ review: 'pending', status: 'declined', note: 'Not so.', decided: true, person_id: personId });
      }
    };
    await relinked();
    await notMe();
    await kept(placeOfAccount(sub));
    expect(await story(c)).toMatchObject({ events: [{ id: event, status: 'declined' }], pictures: [{ id: picture, status: 'declined' }], contribution: { status: 'declined', note: 'Not so.' } });
    ok(await admin.post(`/api/admin/identity/requests/${(await queue(admin))[0].id}/decision`, { decision: 'approve', existingPersonId: 'uma' }));
    await kept('uma');
    await unseen(lee, 'uma', picture);
    expect((await lee.get('/api/people/uma')).body.person.photo).toBeFalsy();
    expect(await contributions(admin)).toEqual([]);
    // (the line that says it came along is theirs, and not among what members changed on the site)
    const [came] = await t.db.query<{ marked: boolean | null }>("SELECT (detail ->> 'member') = 'true' AS marked FROM fh.change_log WHERE action = 'create' AND row_id = $1 ORDER BY id DESC LIMIT 1", [event]);
    expect(came).toEqual({ marked: null });
    ok(await c.post('/api/setup/identity', { confirm: true }));
    expect(await story(c)).toMatchObject({ events: [{ id: event, status: 'declined' }], contribution: { status: 'declined', note: 'Not so.' } });

    if (mode === 'at-once') {
      // sent as it was, or only chosen as the portrait, it is not let through
      for (const r of [await c.patch(`/api/me/story/events/${event}`, { text: 'Began at the mill', date: '1995' }), await c.patch(`/api/me/story/pictures/${picture}`, { profile: true }), await c.patch(`/api/me/story/pictures/${picture}`, { caption: 'At the shore' })]) expect(r).toMatchObject({ status: 409, body: { error: 'declined' } });
      await kept('uma');
      await unseen(lee, 'uma', picture);
      // a corrected one is their own entry by hand, and shows; the note about what is still declined stays
      t.advance(1000);
      expect(ok(await c.patch(`/api/me/story/events/${event}`, { text: 'Began at the bakery' })).body.event).toMatchObject({ review: 'approved' });
      expect(await seen(lee, 'uma')).toContain('Began at the bakery');
      expect(await story(c)).toMatchObject({ contribution: { status: 'declined', note: 'Not so.' } });
      ok(await c.del(`/api/me/story/pictures/${picture}`));
      // nothing declined is left: there is nothing to say of it
      expect((await story(c)).contribution).toBeNull();
    } else {
      // sent again, it is for an administrator to look at
      expect(ok(await c.patch(`/api/me/story/events/${event}`, { text: 'Began at the mill', date: '1995' })).body.event).toMatchObject({ review: 'pending', status: 'pending' });
      expect(await seen(lee, 'uma')).not.toContain('Began at the mill');
    }
  });

  it('what was hidden stays hidden too', async () => {
    const { t, admin, c, sub, relinked, notMe } = await settledBea('at-once');
    const lee = await cousin(t);
    const event = ok(await c.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill' })).body.event.id as string;
    const picture = ok(await c.post('/api/me/story/pictures', { uploadId: await uploadFile(t, c), profile: true, caption: 'At the shore' })).body.picture.id as string;
    for (const [kind, id] of [['event', event], ['media', picture]]) ok(await admin.post('/api/admin/hide', { kind, id, reason: 'Asked for it' }));
    await relinked();
    await notMe();
    expect(await story(c)).toMatchObject({ events: [], pictures: [] });
    ok(await admin.post(`/api/admin/identity/requests/${(await queue(admin))[0].id}/decision`, { decision: 'approve', existingPersonId: 'uma' }));
    for (const table of ['event', 'media']) expect(await count(t, `fh.${table} WHERE contributed_by = $1 AND hidden_at IS NOT NULL`, [sub]), table).toBe(1);
    await unseen(lee, 'uma', picture);
    expect((await lee.get('/api/people/uma')).body.person.photo).toBeFalsy();
    ok(await c.post('/api/setup/identity', { confirm: true }));
    expect(await story(c)).toMatchObject({ events: [], pictures: [] });
    // not among what members changed on the site: nobody sees it there
    const lines = await t.db.query<{ marked: boolean | null }>("SELECT (detail ->> 'member') = 'true' AS marked FROM fh.change_log WHERE action = 'create' AND row_id IN ($1, $2) AND id > (SELECT max(id) FROM fh.change_log WHERE action = 'hidden')", [event, picture]);
    expect(lines).toEqual([{ marked: null }, { marked: null }]);
  });
});
