/**
 * What makes every running copy of the function read the whole record again, and how often a member can: the version of
 * the record moves with what the copies keep in memory and with nothing else, and every write a member can repeat that
 * moves it counts toward a number a day.
 */
import { describe, expect, it } from 'vitest';
import { ANSWERS_PER_DAY, OWN_CHANGES_PER_DAY } from '../src/core/profile-changes';
import { allowToday } from '../src/core/rate';
import { NOT_IN_RECORD, Plan } from '../src/db/sync';
import { loadRecord } from '../src/db/tree-store';
import type { Queryable } from '../src/db/types';
import type { Client, TestApp } from './fixtures';
import { inviteFor, makeApp, signInAdmin, signUpRelative, uploadFile } from './fixtures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const version = async (t: TestApp) => Number((await t.db.query<{ version: number }>('SELECT version FROM fh.tree_version'))[0]!.version);
/** How far the version of the record moved while something was done. */
async function moved(t: TestApp, run: () => Promise<unknown>): Promise<number> {
  const before = await version(t);
  await run();
  return (await version(t)) - before;
}
const change = (who: Client, op: Record<string, unknown>, page = 'lee') => who.post(`/api/people/${page}/profile/changes`, { op, sources: [{ kind: 'self' }] });

async function world() {
  const t = makeApp({ extras: true, memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  const up = await uploadFile(t, lee);
  const id = (await lee.post('/api/me/story/pictures', { uploadId: up, caption: 'Me' })).body.picture.id as string;
  const c = (await admin.get('/api/admin/contributions')).body.contributions[0];
  await admin.post(`/api/admin/contributions/${c.id}/decision`, { decision: 'approve', events: [], pictures: c.pictures.map((x: { id: string }) => x.id) });
  return { t, admin, lee, id };
}

describe('the version of the record', () => {
  it('a load reads none of the tables that do not move it', async () => {
    const t = makeApp({ extras: true, memberChanges: 'approve-first' });
    const read: string[] = [];
    const heard = (q: Queryable): Queryable => ({ query: (sql, params) => (read.push(sql), q.query(sql, params)), execute: (sql, params) => q.execute(sql, params) });
    await loadRecord({ ...heard(t.db), dialect: t.db.dialect, close: () => t.db.close(), tx: (fn) => t.db.tx((q) => fn(heard(q))) });
    const tables = new Set(read.join(' ').match(/fh\.[a-z_]+/g));
    expect(tables).toContain('fh.person');
    expect([...NOT_IN_RECORD].filter((x) => tables.has(x))).toEqual([]);
  });

  it('moves for what the functions keep in memory, not for work, an event of one\'s own life or About', async () => {
    const { t, lee } = await world();
    // the day's statement of what they know themselves is a new source: the first change moves it
    expect(await moved(t, () => change(lee, { op: 'life-add', item: { type: 'work', title: 'Baker', date: '2010' } }))).toBe(1);
    for (const op of [
      { op: 'life-add', item: { type: 'work', title: 'Painter', date: '2011' } },
      { op: 'fields', fields: { about: 'I keep bees.' }, was: { about: null } },
    ]) {
      expect(await moved(t, async () => expect((await change(lee, op)).body.applied, op.op).toBe(true)), JSON.stringify(op)).toBe(0);
    }
    expect((await lee.get('/api/people/lee/profile')).body.about.value).toBe('I keep bees.');
    expect((await lee.get('/api/people/lee/life')).status).toBe(200);
    for (const op of [{ op: 'life-add', item: { type: 'home', place: 'Harwell', fromYear: 2010 } }, { op: 'name-add', name: { kind: 'nickname', full: 'Bee' } }]) {
      expect(await moved(t, async () => expect((await change(lee, op)).body.applied, op.op).toBe(true)), JSON.stringify(op)).toBe(1);
    }
    expect((await t.app.deps.tree.get()).homes.get('lee')?.map((h) => h.place)).toEqual(['Harwell']);
  });

  it('in doubt it moves', () => {
    const spec = (table: string) => ({ table, key: ['id'], columns: ['id'] });
    const of = (fill: (p: Plan) => void) => { const p = new Plan(); fill(p); return p.movesRecord; };
    expect(of((p) => p.insert(spec('fh.occupation'), { id: 'a' }))).toBe(false);
    expect(of((p) => p.insert(spec('fh.event'), { id: 'a', origin: 'milestone', kind: 'office' }))).toBe(false);
    // a census says where somebody lived
    expect(of((p) => p.insert(spec('fh.event'), { id: 'a', origin: 'milestone', kind: 'census' }))).toBe(true);
    expect(of((p) => p.insert(spec('fh.event'), { id: 'a', origin: 'self', kind: 'residence' }))).toBe(true);
    expect(of((p) => p.insert(spec('fh.citation'), { id: 'a', person_id: 'gus', field: 'born' }))).toBe(false);
    expect(of((p) => p.insert(spec('fh.citation'), { id: 'a', person_id: 'gus', field: null }))).toBe(true);
    expect(of((p) => p.insert(spec('fh.citation'), { id: 'a', event_id: 'elsewhere' }))).toBe(true);
    expect(of((p) => p.update(spec('fh.event'), { id: 'a', origin: 'milestone', kind: 'office' }))).toBe(true);
    expect(of((p) => p.statement('DELETE FROM fh.person', [], 1))).toBe(true);
    expect(of((p) => p.log({ table: 'person', rowId: 'gus', action: 'update', suggestionId: 's' }))).toBe(true);
  });
});

describe('how often a member can move it', () => {
  it('the square of a picture counts toward the changes of a day, and the same square again is no change', async () => {
    const { t, lee, id } = await world();
    const crop = (i: number) => lee.patch(`/api/me/story/pictures/${id}`, { crop: { x: i % 2, y: 0, size: 20 } });
    const file = async () => (await t.db.query<{ avatar_s3_key: string }>('SELECT avatar_s3_key FROM fh.media WHERE id = $1', [id]))[0]!.avatar_s3_key;
    const before = await version(t);
    for (let i = 0; i < OWN_CHANGES_PER_DAY; i++) expect((await crop(i)).status, String(i)).toBe(200);
    expect((await version(t)) - before).toBe(OWN_CHANGES_PER_DAY);
    // it is that square already: nothing is cut, stored or counted
    const cut = await file();
    expect((await crop(OWN_CHANGES_PER_DAY - 1)).status).toBe(200);
    expect([(await version(t)) - before, await file()]).toEqual([OWN_CHANGES_PER_DAY, cut]);
    expect(await crop(0)).toMatchObject({ status: 429, body: { error: 'too_many_changes' } });
    // one allowance with the changes of the page
    expect((await change(lee, { op: 'fields', fields: { about: 'One more' }, was: { about: null } })).body.error).toBe('too_many_changes');
    expect([(await version(t)) - before, await file()]).toEqual([OWN_CHANGES_PER_DAY, cut]);
  });

  it('so does the square of a picture that still waits: each is a run of the image function', async () => {
    const { t, lee } = await world();
    const up = await uploadFile(t, lee);
    const id = (await lee.post('/api/me/story/pictures', { uploadId: up, caption: 'Me again' })).body.picture.id as string;
    const sub = (await lee.get('/api/me')).body.user.sub as string;
    expect(await allowToday(t.app.deps.kv, sub, 'profile-own', OWN_CHANGES_PER_DAY, t.now(), OWN_CHANGES_PER_DAY - 1)).toBe(true);
    const first = await lee.patch(`/api/me/story/pictures/${id}`, { crop: { x: 0, y: 0, size: 20 } });
    expect(first.status).toBe(200);
    expect((await lee.patch(`/api/me/story/pictures/${first.body.picture.id}`, { crop: { x: 0, y: 0, size: 21 } })).status).toBe(429);
  });

  it('agreeing to what others sent has a number a day too', async () => {
    const { t, lee } = await world();
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    const sub = (await lee.get('/api/me')).body.user.sub as string;
    await allowToday(t.app.deps.kv, sub, 'answers', ANSWERS_PER_DAY, t.now(), ANSWERS_PER_DAY - 1);
    const ids: string[] = [];
    for (const title of ['Baker', 'Painter']) ids.push((await change(bea, { op: 'life-add', item: { type: 'work', title, date: '2010' } })).body.change.id);
    expect((await lee.post(`/api/me/approvals/${ids[0]}`, { decision: 'approve' })).body.error).toBeUndefined();
    expect(await lee.post(`/api/me/approvals/${ids[1]}`, { decision: 'approve' })).toMatchObject({ status: 429, body: { error: 'too_many_changes' } });
    // turning one down is always possible
    expect((await lee.post(`/api/me/approvals/${ids[1]}`, { decision: 'reject', note: 'Not me' })).status).toBe(200);
  });
});
