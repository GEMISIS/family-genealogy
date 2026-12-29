/**
 * Ways past an approval that a security review found, each closed: "My story" changing what the family
 * already sees, an approval publishing what was not on screen, a proposal writing over someone else's
 * record, and what a decided or a waiting change says to people it is not for.
 */
import { describe, expect, it } from 'vitest';
import type { Client, TestApp } from './fixtures';
import { goodSources, inviteFor, makeApp, signInAdmin, signUpRelative, uploadFile } from './fixtures';

const self = [{ kind: 'self' }];
const doc = [{ kind: 'link', url: 'https://example.org/register-7', title: 'A register' }];
const change = (c: Client, person: string, op: Record<string, unknown>, extra: Record<string, unknown> = {}) => c.post(`/api/people/${person}/profile/changes`, { op, ...extra });
const fields = (f: Record<string, unknown>, was: Record<string, unknown>) => ({ op: 'fields', fields: f, was });

async function world(o: Parameters<typeof makeApp>[0] = {}) {
  const t = makeApp({ extras: true, memberChanges: 'approve-first', ...o });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, lee };
}
const decide = (admin: Client, id: string, body: Record<string, unknown> = {}) => admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve', ...body });
/** Everything on the administrator's screen of the contributions, approved as the page does it. */
async function approveStory(admin: Client): Promise<void> {
  for (const c of (await admin.get('/api/admin/contributions')).body.contributions) {
    const ids = (l: { id: string }[]) => l.map((x) => x.id);
    expect((await admin.post(`/api/admin/contributions/${c.id}/decision`, { decision: 'approve', events: ids(c.events), pictures: ids(c.pictures) })).status).toBe(200);
  }
}
const logOf = (t: TestApp, id: string) => t.db.query<{ action: string }>('SELECT action FROM fh.change_log WHERE row_id LIKE $1 ORDER BY id', [`${id}%`]);
async function unconfirm(t: TestApp, c: Client): Promise<string> {
  const { sub } = (await c.get('/api/me')).body.user;
  await t.db.execute("UPDATE fh.account SET link_state = 'self-confirmed' WHERE id = $1", [sub]);
  t.app.deps.forgetUser(sub);
  return sub as string;
}

describe('My story, once the family sees an entry', () => {
  it('changes who is in an approved picture only by the tag rules, and keeps what an administrator put there', async () => {
    const { t, admin, bea, lee } = await world();
    const { id } = (await bea.post('/api/me/story/pictures', { uploadId: await uploadFile(t, bea), caption: 'Me' })).body.picture;
    await approveStory(admin);
    expect((await admin.post(`/api/media/${id}/tags`, { personId: 'gus', region: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, label: 'Gus' })).status).toBe(200);
    const r = await bea.patch(`/api/me/story/pictures/${id}`, { people: ['kit', 'wren'], caption: 'At the fair' });
    expect([r.status, r.body.waiting, r.body.picture.waiting]).toEqual([202, true, true]);
    // her words show at once, as they do when she changes them on her page; nobody is tagged or untagged until it is agreed to
    const seen = (await lee.get(`/api/media/${id}`)).body;
    expect(seen.media.caption).toBe('At the fair');
    expect(seen.tags.map((x: any) => [x.person.id, x.region !== null])).toEqual([['bea', false], ['gus', true]]);
    expect((await bea.get(`/api/media/${id}`)).body.pending.map((p: any) => [p.op, p.person.id]).sort()).toEqual([['add', 'kit'], ['add', 'wren'], ['remove', 'gus']]);
    expect((await logOf(t, id)).map((l) => l.action)).toContain('update');
    // asked again, nothing is asked twice
    expect((await bea.patch(`/api/me/story/pictures/${id}`, { people: ['kit', 'wren'] })).status).toBe(202);
    expect((await bea.get(`/api/media/${id}`)).body.pending).toHaveLength(3);
    expect((await bea.get('/api/me/story')).body.pictures).toMatchObject([{ id, waiting: true, people: ['bea', 'gus'] }]);
  });

  it('takes an approved picture off the site only with an administrator, its files kept until then', async () => {
    const { t, admin, bea, lee } = await world();
    const { id } = (await bea.post('/api/me/story/pictures', { uploadId: await uploadFile(t, bea), caption: 'Me' })).body.picture;
    await approveStory(admin);
    const r = await bea.del(`/api/me/story/pictures/${id}`);
    expect([r.status, r.body]).toEqual([202, { ok: true, waiting: true }]);
    expect((await lee.get(`/api/media/${id}`)).status).toBe(200);
    expect((await bea.del(`/api/me/story/pictures/${id}`)).body.error).toBe('already_pending');
    const asked = (await admin.get('/api/admin/suggestions')).body.suggestions[0];
    expect(asked.profile).toMatchObject({ removal: true, key: `picture:${id}` });
    expect((await decide(admin, asked.id)).status).toBe(200);
    expect((await lee.get(`/api/media/${id}`)).status).toBe(404);
    expect((await bea.get('/api/me/story')).body.pictures).toEqual([]);
  });

  it('moves the square and the choice of portrait of an approved picture, and says so in the change log', async () => {
    const { t, admin, bea, lee } = await world();
    const first = (await bea.post('/api/me/story/pictures', { uploadId: await uploadFile(t, bea), profile: true })).body.picture.id;
    await approveStory(admin);
    const portrait = async () => (await lee.get('/api/people/bea')).body.person.photo as string;
    const was = await portrait();
    expect((await bea.patch(`/api/me/story/pictures/${first}`, { crop: { x: 0, y: 0, size: 20 } })).status).toBe(200);
    const now = await portrait();
    expect(now).not.toBe(was);
    expect((await logOf(t, first)).map((l) => l.action)).toEqual(['create', 'update']);
    // a new choice that waits leaves the one the family sees, until it is approved
    const second = (await bea.post('/api/me/story/pictures', { uploadId: await uploadFile(t, bea), profile: true })).body.picture.id;
    expect(await portrait()).toBe(now);
    expect((await bea.get('/api/me/story')).body.pictures.filter((p: any) => p.profile).map((p: any) => p.id)).toEqual([second]);
    await approveStory(admin);
    expect(await portrait()).not.toBe(now);
    // and choosing the first again is the page's own choice of a portrait
    expect((await bea.patch(`/api/me/story/pictures/${first}`, { profile: true })).status).toBe(200);
    expect(await portrait()).toBe(now);
  });

  it('asks an administrator before a home that rests on a document is changed or removed, as the page does', async () => {
    const { admin, bea } = await world();
    const added = await change(bea, 'bea', { op: 'life-add', item: { type: 'home', place: 'Harwell', fromYear: 1999 } }, { sources: doc });
    const home = added.body.profile.life.find((l: any) => l.place === 'Harwell');
    const places = async () => (await admin.get('/api/people/bea/life')).body.entries.filter((e: any) => e.kind === 'residence').map((e: any) => e.placeText);
    const before = await places();
    const r = await bea.patch(`/api/me/story/events/${home.id}`, { place: 'Tarrow' });
    expect([r.status, r.body.waiting, r.body.event]).toEqual([202, true, expect.objectContaining({ place: 'Harwell', waiting: true })]);
    expect((await bea.del(`/api/me/story/events/${home.id}`)).body.error).toBe('already_pending');
    expect(await places()).toEqual(before);
    const asked = (await admin.get('/api/admin/suggestions')).body.suggestions[0];
    expect((await decide(admin, asked.id)).status).toBe(200);
    expect(await places()).toEqual(before.map((p: string) => (p === 'Harwell' ? 'Tarrow' : p)));
    const gone = await bea.del(`/api/me/story/events/${home.id}`);
    expect([gone.status, gone.body.waiting]).toEqual([202, true]);
  });

  it('changes and removes at once what rests on her own word, whole: its kind, its years and an entry that is only a place', async () => {
    const { t, admin, bea, lee } = await world();
    const spell = (await bea.post('/api/me/story/events', { kind: 'work', date: '1998', toYear: 2004, place: 'York', text: 'Bound books.' })).body.event.id;
    await approveStory(admin);
    const long = `Bound books ${'and mended them '.repeat(20)}`.trim();
    const r = await bea.patch(`/api/me/story/events/${spell}`, { kind: 'other', text: long });
    expect([r.status, r.body.waiting]).toEqual([200, false]);
    expect(r.body.event).toMatchObject({ id: spell, kind: 'other', date: '1998', year: 1998, endYear: 2004, place: 'York', text: long, status: 'approved' });
    expect((await bea.patch(`/api/me/story/events/${spell}`, { text: null, toYear: null })).body.event).toMatchObject({ text: '', endYear: null, place: 'York' });
    expect((await bea.patch(`/api/me/story/events/${spell}`, { place: null })).body.error).toBe('invalid_input');
    expect((await bea.patch(`/api/me/story/events/${spell}`, { kind: 'residence' })).body.error).toBe('invalid_input');
    expect((await lee.get('/api/people/bea/life')).body.entries.some((e: any) => e.placeText === 'York' && e.origin === 'self')).toBe(true);
    expect((await bea.del(`/api/me/story/events/${spell}`)).status).toBe(200);
    expect((await logOf(t, spell)).map((l) => l.action)).toEqual(['create', 'update', 'update', 'delete']);
  });

  it('approve-first: has an account an administrator has not confirmed wait for everything', async () => {
    const { t, admin, lee } = await world();
    const old = (await lee.post('/api/me/story/events', { kind: 'other', text: 'Learned to sail' })).body.event;
    const picture = (await lee.post('/api/me/story/pictures', { uploadId: await uploadFile(t, lee), caption: 'Me' })).body.picture;
    expect([old.review, picture.review]).toEqual(['pending', 'pending']);
    const [c] = (await admin.get('/api/admin/contributions')).body.contributions;
    await admin.post(`/api/admin/contributions/${c.id}/decision`, { decision: 'approve', events: [old.id], pictures: [picture.id] });
    await unconfirm(t, lee);
    expect((await lee.post('/api/me/story/events', { kind: 'other', text: 'Learned to row' })).body.event.review).toBe('pending');
    const r = await lee.patch(`/api/me/story/events/${old.id}`, { text: 'Rewritten' });
    expect([r.status, r.body.event.text]).toEqual([202, 'Learned to sail']);
    expect(JSON.stringify((await admin.get('/api/people/lee/life')).body)).not.toContain('Rewritten');
    expect((await lee.patch(`/api/me/story/pictures/${picture.id}`, { caption: 'Rewritten' })).status).toBe(202);
    expect((await lee.patch(`/api/me/story/pictures/${picture.id}`, { crop: { x: 0, y: 0, size: 20 } })).body.error).toBe('link_unconfirmed');
    expect((await admin.get(`/api/media/${picture.id}`)).body.media.caption).toBe('Me');
  });

  it('at once: what a member adds of themselves is on their page, with nobody to wait for, an account nobody has confirmed as well', async () => {
    const { t, admin, bea, lee } = await world({ memberChanges: 'at-once' });
    await unconfirm(t, bea);
    const event = (await bea.post('/api/me/story/events', { kind: 'other', text: 'Learned to sail' })).body.event;
    const { picture } = (await bea.post('/api/me/story/pictures', { uploadId: await uploadFile(t, bea), profile: true })).body;
    expect([event.review, picture.review, picture.status]).toEqual(['approved', 'approved', 'approved']);
    expect((await bea.patch(`/api/me/story/pictures/${picture.id}`, { caption: 'On the quay', crop: { x: 0, y: 0, size: 20 } })).body).toMatchObject({ waiting: false, picture: { caption: 'On the quay' } });
    expect((await lee.get(`/api/media/${picture.id}`)).body.media.caption).toBe('On the quay');
    expect((await lee.get('/api/people/bea')).body.person.photo).toBeTruthy();
    expect(JSON.stringify((await lee.get('/api/people/bea/life')).body)).toContain('Learned to sail');
    expect((await admin.get('/api/admin/contributions')).body.contributions).toEqual([]);
    expect((await admin.get('/api/admin/notices')).body.notices.filter((n: { type: string }) => n.type === 'contribution')).toEqual([]);
    // nobody else can be named while nobody has said who they are
    expect((await bea.post('/api/me/story/pictures', { uploadId: await uploadFile(t, bea), people: ['kit'] })).body.error).toBe('link_unconfirmed');
  });

  it('approve-first: a member’s picture waits for an administrator, changed while it waits too', async () => {
    const { t, admin, bea, lee } = await world();
    const event = (await bea.post('/api/me/story/events', { kind: 'other', text: 'Learned to sail' })).body.event;
    expect(event.review).toBe('pending');
    const { picture } = (await bea.post('/api/me/story/pictures', { uploadId: await uploadFile(t, bea), people: ['kit'], profile: true })).body;
    expect(picture).toMatchObject({ review: 'pending', status: 'pending', people: ['bea', 'kit'] });
    const again = (await bea.patch(`/api/me/story/pictures/${picture.id}`, { caption: 'On the quay' })).body.picture;
    expect(again).toMatchObject({ review: 'pending', caption: 'On the quay' });
    const seen = async (c: Client) => [(await c.get(`/api/media/${again.id}`)).status, (await c.get(`/api/story/pictures/${again.id}/file`)).status, JSON.stringify((await c.get('/api/people/bea/life')).body).includes(again.id), !!(await c.get('/api/people/bea')).body.person.photo];
    expect(await seen(lee)).toEqual([404, 403, false, false]);
    const [c] = (await admin.get('/api/admin/contributions')).body.contributions;
    expect((await admin.post(`/api/admin/contributions/${c.id}/decision`, { decision: 'approve', events: [event.id], pictures: [again.id] })).status).toBe(200);
    expect(await seen(lee)).toEqual([200, 302, true, true]);
    // what an administrator adds has an administrator's approval
    const own = (await admin.post('/api/me/story/pictures', { uploadId: await uploadFile(t, admin) })).body.picture;
    expect(own.review).toBe(event.review);
  });

  it('is about the person the account is linked to now', async () => {
    const { t, admin, lee } = await world();
    const event = (await lee.post('/api/me/story/events', { kind: 'other', text: 'Learned to sail' })).body.event.id;
    const waiting = (await lee.post('/api/me/story/events', { kind: 'other', text: 'Learned to swim' })).body.event.id;
    const picture = (await lee.post('/api/me/story/pictures', { uploadId: await uploadFile(t, lee) })).body.picture.id;
    const { sub } = (await lee.get('/api/me')).body.user;
    expect((await admin.post(`/api/admin/users/${sub}/link`, { set: 'uma' })).status).toBe(200);
    await lee.post('/api/setup/identity', { confirm: true });
    for (const [c, path] of [[lee, `events/${event}`], [lee, `events/${waiting}`], [lee, `pictures/${picture}`]] as const) {
      expect((await c.patch(`/api/me/story/${path}`, { text: 'Still here', caption: 'Still here' })).status).toBe(404);
      expect((await c.del(`/api/me/story/${path}`)).status).toBe(404);
    }
    expect((await lee.get('/api/me/story')).body).toMatchObject({ personId: 'uma', events: [], pictures: [], contribution: null });
    // what is added from now on is a contribution of its own, about uma
    await lee.post('/api/me/story/events', { kind: 'other', text: 'Took up rowing' });
    expect((await admin.get('/api/admin/contributions')).body.contributions.map((c: any) => [c.personId, c.events.length]).sort()).toEqual([['lee', 2], ['uma', 1]]);
  });
});

describe('approving what was looked at', () => {
  it('does not let a picture waiting with a change of a page be changed or deleted from My story, before or after it is kept', async () => {
    const { t, admin, bea, lee } = await world();
    const sent = await change(lee, 'bea', { op: 'picture-add', uploadId: await uploadFile(t, lee), caption: 'Bea in the garden' });
    const id = sent.body.change.op.mediaId as string;
    expect((await lee.patch(`/api/me/story/pictures/${id}`, { caption: 'Other words', people: ['kit'] })).body.error).toBe('waiting');
    expect((await lee.del(`/api/me/story/pictures/${id}`)).body.error).toBe('waiting');
    expect((await lee.get('/api/me/story')).body.pictures).toEqual([]);
    // the review reads the picture as it is stored, which is what keeping it publishes
    await t.db.execute("UPDATE fh.media SET caption = 'As stored' WHERE id = $1", [id]);
    const asked = (await admin.get('/api/admin/suggestions')).body.suggestions.find((s: any) => s.id === sent.body.change.id);
    expect(asked.profile.after).toMatchObject({ caption: 'As stored' });
    expect((await decide(admin, asked.id)).status).toBe(200);
    expect((await lee.del(`/api/me/story/pictures/${id}`)).body.error).toBe('change_on_page');
    expect((await bea.get(`/api/media/${id}`)).body.tags.map((x: any) => x.person.id)).toEqual(['bea']);
  });

  it('sends a changed entry in place of the one on screen, whose approval is then refused', async () => {
    const { t, admin, bea, lee } = await world();
    const event = (await bea.post('/api/me/story/events', { kind: 'other', text: 'Moved the hives.' })).body.event.id;
    const picture = (await bea.post('/api/me/story/pictures', { uploadId: await uploadFile(t, bea), caption: 'Me' })).body.picture.id;
    const c = (await admin.get('/api/admin/contributions')).body.contributions[0];
    const approve = (body: Record<string, unknown>) => admin.post(`/api/admin/contributions/${c.id}/decision`, { decision: 'approve', ...body });
    const event2 = (await bea.patch(`/api/me/story/events/${event}`, { text: 'Sold the hives.' })).body.event;
    const changed = await bea.patch(`/api/me/story/pictures/${picture}`, { caption: 'Somebody else', people: ['kit'], crop: { x: 0, y: 0, size: 20 } });
    expect([changed.status, changed.body.waiting]).toEqual([200, false]);
    const picture2 = changed.body.picture;
    expect([event2.id === event, picture2.id === picture]).toEqual([false, false]);
    expect(picture2).toMatchObject({ caption: 'Somebody else', people: ['bea', 'kit'], review: 'pending', crop: { size: 20 } });
    expect((await approve({ events: [event], pictures: [picture] })).body.error).toBe('invalid_input');
    expect((await lee.get(`/api/media/${picture2.id}`)).status).toBe(404);
    // what is there now, by its own ids, is still one contribution
    expect((await approve({ events: [event2.id], pictures: [picture2.id] })).body).toMatchObject({ events: 1, pictures: 1, remaining: 0 });
    expect((await lee.get(`/api/media/${picture2.id}`)).body.media.caption).toBe('Somebody else');
    expect((await bea.get(`/api/story/pictures/${picture2.id}/file`)).status).toBe(302);
  });

  it('approves only the entries named: what was added after the page was opened goes on waiting', async () => {
    const { t, admin, bea, lee } = await world();
    const event = (await bea.post('/api/me/story/events', { kind: 'residence', place: 'York', fromYear: 1996 })).body.event.id;
    const c = (await admin.get('/api/admin/contributions')).body.contributions[0];
    const late = (await bea.post('/api/me/story/pictures', { uploadId: await uploadFile(t, bea), caption: 'Never looked at' })).body.picture.id;
    expect((await admin.post(`/api/admin/contributions/${c.id}/decision`, { decision: 'approve' })).body.error).toBe('entries_required');
    expect((await admin.post(`/api/admin/contributions/${c.id}/decision`, { decision: 'approve', events: [event], pictures: [] })).body).toMatchObject({ events: 1, pictures: 0, remaining: 1 });
    expect((await lee.get(`/api/media/${late}`)).status).toBe(404);
    expect((await bea.get('/api/me/story')).body.pictures).toMatchObject([{ id: late, status: 'pending' }]);
  });
});

describe('a proposal that names a record already there', () => {
  it("does not take over someone else's record, and shows what a change of one's own would write over", async () => {
    const { t, admin, bea, lee } = await world();
    const make = async (person: string, title: string) => (await admin.post('/api/admin/facts/occupation', { fact: { person, title, note: 'In the directory.' } })).body.fact.id as string;
    const [theirs, hers] = [await make('fay', 'Judge'), await make('bea', 'Baker')];
    const send = (fact: Record<string, unknown>) => bea.post('/api/suggestions', { kind: 'fact', summary: 'My work', sources: goodSources, fact: { type: 'occupation', ...fact } });
    // a closed branch comes first, and it is not said whose the record is; of somebody open, that it is not hers
    const closed = await send({ id: theirs, person: 'bea', title: 'Baker' });
    expect(closed.body.error).toBe('branch_closed');
    expect(closed.body.message).not.toMatch(/Fay|someone else/);
    expect((await send({ id: await make('sam', 'Smith'), person: 'bea', title: 'Baker' })).body.error).toBe('invalid_fact');
    // the person stays, and is in a branch nobody has opened
    expect((await send({ id: theirs, person: 'fay', title: 'Spy' })).body.error).toBe('branch_closed');
    expect((await send({ id: 'occ-nothing', person: 'bea', title: 'Baker' })).body.error).toBe('unknown_record');
    const own = await send({ id: hers, person: 'bea', title: 'Master baker' });
    expect(own.status).toBe(200);
    expect(own.body.suggestion.replaces).toBeUndefined();
    const { set } = (await admin.get('/api/admin/review/sets')).body.sets.map((s: any) => ({ set: s }))[0];
    const item = async () => (await admin.get(`/api/review/sets/${encodeURIComponent(set.ref)}`)).body.items[0];
    expect((await item()).before).toMatchObject({ type: 'occupation', id: hers, title: 'Baker', note: 'In the directory.' });
    expect((await admin.get('/api/admin/suggestions')).body.suggestions[0].replaces).toMatchObject({ title: 'Baker' });
    // one sent before this was checked, or whose record has moved since, does not go through either
    await t.db.execute("UPDATE fh.occupation SET person_id = 'uma' WHERE id = $1", [hers]);
    expect((await decide(admin, own.body.suggestion.id)).body.error).toBe('conflict');
    await t.db.execute("UPDATE fh.occupation SET person_id = 'bea' WHERE id = $1", [hers]);
    expect((await decide(admin, own.body.suggestion.id)).body.suggestion.proposed.replaced).toMatchObject({ title: 'Baker' });
    expect((await lee.get('/api/people/fay/life')).body.undated.map((e: any) => e.text)).toEqual([expect.stringContaining('Judge')]);
  });

  it('asks about the person of a service record before a battle is put on it', async () => {
    const { t, bea } = await world();
    await t.db.execute("INSERT INTO fh.conflict (id, name, kind, created_at, updated_at) VALUES ('hill-war', 'The Hill War', 'war', now(), now()) ON CONFLICT DO NOTHING");
    await t.db.execute("INSERT INTO fh.battle (id, conflict_id, name, kind, created_at, updated_at) VALUES ('hill-1', 'hill-war', 'First Hill', 'battle', now(), now())");
    await t.db.execute("INSERT INTO fh.service_record (id, person_id, name, conflict_id, origin, grade, position, created_at, updated_at) VALUES ('svc-fay', 'fay', 'Fay Alder', 'hill-war', 'site', 'lead', 0, now(), now())");
    const send = (service: string) => bea.post('/api/suggestions', { kind: 'fact', summary: 'A battle', sources: goodSources, fact: { type: 'service-battle', service, battle: 'hill-1' } });
    expect((await send('svc-fay')).body.error).toBe('branch_closed');
    expect((await send('svc-nothing')).body.error).toBe('unknown_record');
  });

  it('does not take over a journey of other people', async () => {
    const { admin, bea } = await world();
    const make = async (title: string, people: string[]) => (await admin.post('/api/admin/journeys', { journey: { title, kind: 'relocation', from: 'York', to: 'Harwell', people: people.map((id) => ({ id })) } })).body.journey.id as string;
    const [theirs, shared, hers] = [await make('Fay moves', ['fay']), await make('Fay and Bea move', ['fay', 'bea']), await make('Bea moves', ['bea'])];
    const send = (id: string) => bea.post('/api/suggestions', { kind: 'journey', summary: 'My journey', sources: goodSources, journey: { id, title: 'I moved', kind: 'relocation', from: 'York', to: 'Tarrow', people: [{ id: 'bea' }] } });
    const closed = await send(theirs);
    expect(closed.body.error).toBe('branch_closed');
    expect(closed.body.message).not.toMatch(/Fay|other people/);
    expect((await send(await make('Sam moves', ['sam']))).body.error).toBe('invalid_journey');
    expect((await send(shared)).body.error).toBe('branch_closed');
    expect((await send('no-such-journey')).body.error).toBe('unknown_record');
    expect((await send(hers)).status).toBe(200);
    expect((await admin.get('/api/admin/suggestions')).body.suggestions[0].replaces).toMatchObject({ id: hers, title: 'Bea moves', to: 'Harwell' });
  });

  it('takes no record, journey or anything else of the server\'s in `proposed`', async () => {
    const { admin, bea } = await world();
    const send = (kind: string, proposed: Record<string, unknown>) => bea.post('/api/suggestions', { kind, personId: 'bea', summary: 'My work', sources: goodSources, proposed });
    const fact = { type: 'occupation', person: 'fay', title: 'Spy' };
    const journey = { title: 'Fay flees', kind: 'relocation', from: 'York', to: 'Tarrow', people: [{ id: 'fay' }] };
    for (const [kind, proposed] of [['fact', { fact }], ['journey', { journey }], ['correction', { fact }], ['other', { tag: { op: 'remove', mediaId: 'm-gus', personId: 'gus' } }], ['addition', { change: { op: { op: 'portrait' } } }], ['correction', { name: 'Bea', applied: {} }], ['photo', { places: {} }], ['other', { outcome: {} }], ['other', { pitch: {} }]] as const) {
      const r = await send(kind, proposed);
      expect([r.status, r.body.error], JSON.stringify(proposed)).toEqual([400, 'invalid_suggestion']);
    }
    // a story's come back with it when it is sent again, and are left out
    expect((await send('story', { base: 'x', pictures: [{ id: 'm-gus' }] })).body.suggestion.proposed).toBeUndefined();
    expect((await send('correction', { 'born.d': '1976', lived: 'Leeds' })).body.suggestion.proposed).toEqual({ 'born.d': '1976', lived: 'Leeds' });
    expect(JSON.stringify((await admin.get('/api/admin/suggestions')).body)).not.toContain('Spy');
  });
});

describe('answering a change of one\'s own page', () => {
  it('leaves to an administrator what has come to change something they recorded since it was sent', async () => {
    const { t, admin, bea, lee } = await world();
    await t.db.execute("UPDATE fh.person SET birth_place = NULL WHERE id = 'bea'");
    await t.db.execute('UPDATE fh.tree_version SET version = version + 1 WHERE id = 1');
    const sent = await change(lee, 'bea', fields({ born: { p: 'Tarrow' } }, { born: { p: null } }), { sources: self });
    expect(sent.body.change.needs).toBe('subject');
    expect((await change(admin, 'bea', fields({ born: { p: 'York' } }, { born: { p: null } }), { sources: doc })).status).toBe(200);
    const answer = await bea.post(`/api/me/approvals/${sent.body.change.id}`, { decision: 'approve', acceptCurrent: true });
    expect([answer.status, answer.body.change]).toEqual([200, expect.objectContaining({ state: 'waiting', needs: 'admin', critical: true, agreed: [expect.objectContaining({ role: 'subject' })] })]);
    expect((await admin.get('/api/people/bea')).body.person.born.p).toBe('York');
    // the administrator looks at it as it is now, and may keep it
    expect((await decide(admin, sent.body.change.id)).body.error).toBe('changed_since');
    expect((await decide(admin, sent.body.change.id, { acceptCurrent: true })).status).toBe(200);
    expect((await admin.get('/api/people/bea')).body.person.born.p).toBe('Tarrow');
  });
});

describe('who hears what', () => {
  it("keeps an administrator's note to the sender and the administrators", async () => {
    const { t, admin, bea, lee } = await world();
    const note = 'Between us: ask her brother.';
    const report = (await bea.post('/api/actions/act-order-cert/report', { answers: ['x'], sources: goodSources })).body.suggestion.id;
    await decide(admin, report, { note });
    const wall = (await t.app.deps.tree.get()).wallById.keys().next().value as string;
    const recheck = (await bea.post(`/api/walls/${wall}/recheck`, { outcome: 'nothing', result: 'Still nothing.', sources: goodSources })).body.suggestion.id;
    await decide(admin, recheck, { note });
    // a change to lee's page, sent by bea
    const home = (await change(bea, 'lee', { op: 'life-add', item: { type: 'home', place: 'Harwell' } }, { sources: self })).body.change.id;
    await decide(admin, home, { decision: 'reject', note });
    for (const path of ['/api/actions/act-order-cert', `/api/walls/${wall}`]) {
      const read = async (c: Client) => (await c.get(path)).body.reports as { note?: string }[];
      expect((await read(lee)).map((r) => r.note), path).toEqual([undefined]);
      for (const c of [bea, admin]) expect((await read(c)).map((r) => r.note), path).toEqual([note]);
    }
    const history = async (c: Client) => JSON.stringify((await c.get('/api/people/lee/profile/history')).body);
    expect(await history(lee)).toContain('Not kept by an administrator');
    expect(await history(lee)).not.toContain('Between us');
    expect(await history(admin)).toContain('Between us');
  });

  // (a surname they give there is their page's from then on, as their own change in the log: core/own-details.ts. Another
  // first name is not, so an account cannot take on another relative's name)
  it("names the sender by the record, not by what they call their account", async () => {
    const { t, admin, bea, lee } = await world();
    expect((await lee.patch('/api/me', { givenName: 'Mia', familyName: 'Voss' })).status).toBe(200);
    const sent = await change(lee, 'bea', { op: 'life-add', item: { type: 'home', place: 'Harwell' } }, { sources: self });
    const mail = t.outbox.find((m) => /suggested a change/.test(m.subject))!;
    expect(`${mail.subject}\n${mail.text}`).toContain('Lee Voss');
    expect((await bea.post(`/api/me/approvals/${sent.body.change.id}`, { decision: 'approve' })).status).toBe(200);
    await change(lee, 'lee', { op: 'life-add', item: { type: 'home', place: 'Harwell' } }, { sources: self });
    await lee.post('/api/me/story/events', { kind: 'other', text: 'Took up rowing' });
    await lee.post('/api/actions/act-order-cert/take');
    const titles = (await bea.get('/api/sources?q=statement')).body.sources.map((s: any) => s.title);
    expect(titles).toEqual([expect.stringMatching(/^Family statement by Lee Alder, /)]);
    expect((await admin.get('/api/admin/contributions')).body.contributions[0].by.name).toBe('Lee Voss');
    const kept = JSON.stringify([mail, (await t.db.query('SELECT author_name FROM fh.suggestion')), (await t.db.query("SELECT reason, after FROM fh.change_log WHERE table_name <> 'person_name'")), (await bea.get('/api/actions')).body]);
    expect(kept).not.toContain('Mia Voss');
  });

  it('never hints to someone that they are said to have died: nothing sent with the report reaches them', async () => {
    const { admin, bea, lee } = await world();
    const obituary = [{ kind: 'link', url: 'https://example.org/obituary', title: 'Obituary' }];
    const r = await change(lee, 'bea', fields({ born: { d: '13 Mar 1975' }, buried: { p: 'Hill Cemetery' }, died: { d: '2026' }, living: false }, { born: { d: '12 Mar 1975', p: 'Leeds, England' }, buried: { p: null }, died: { d: null, p: null }, living: true }), { sources: obituary, note: 'She has died' });
    expect(r.status).toBe(202);
    const all = [r.body.change, ...r.body.waiting];
    expect(all.map((c: any) => c.needs)).toEqual(all.map(() => 'admin'));
    // each part says only what the page showed of its own
    for (const c of all) expect(Object.keys(c.op.was).sort()).toEqual(Object.keys(c.op.fields).sort());
    expect(all.find((c: any) => c.op.fields.born).op.was).toEqual({ born: { d: '12 Mar 1975' } });
    // a burial alone says it too
    expect((await change(lee, 'tom', fields({ buried: { p: 'Hill Cemetery' } }, { buried: { p: null } }), { sources: obituary })).body.change?.needs).toBe('admin');
    expect((await bea.get('/api/me/approvals')).body).toMatchObject({ waiting: [], count: 0 });
    const page = (await bea.get('/api/people/bea/profile')).body;
    expect([page.pending, page.review]).toEqual([[], []]);
    expect((await admin.get('/api/people/bea/profile')).body.review.every((x: any) => x.deathReport)).toBe(true);
  });

  it('does not name someone hidden among those a change is about', async () => {
    const { admin, bea, lee } = await world();
    const id = (await admin.post('/api/admin/journeys', { journey: { title: 'Trip', kind: 'relocation', from: 'York', to: 'Harwell', people: [{ id: 'bea' }, { id: 'uma' }, { id: 'tom' }] } })).body.journey.id;
    const early = await change(lee, 'bea', { op: 'journey-remove', id, reason: 'not so' });
    expect(early.body.change.op.others.sort()).toEqual(['tom', 'uma']);
    await admin.post('/api/admin/hide', { kind: 'person', id: 'uma', reason: 'x' });
    expect(JSON.stringify((await lee.get('/api/people/bea/profile')).body.pending)).not.toContain('uma');
    expect(JSON.stringify((await lee.get('/api/suggestions')).body)).not.toContain('"uma"');
    await lee.post(`/api/suggestions/${early.body.change.id}/withdraw`);
    const late = await change(lee, 'bea', { op: 'journey-remove', id, reason: 'not so' });
    expect(late.body.change.op.others).toEqual(['tom']);
    // with only someone hidden beside her it is still not hers alone to take away
    const two = (await admin.post('/api/admin/journeys', { journey: { title: 'Short trip', kind: 'relocation', from: 'York', to: 'Tarrow', people: [{ id: 'bea' }, { id: 'tom' }] } })).body.journey.id;
    await admin.post('/api/admin/hide', { kind: 'person', id: 'tom', reason: 'x' });
    const own = await change(bea, 'bea', { op: 'journey-remove', id: two, reason: 'not so' });
    expect([own.status, own.body.change.op.others]).toEqual([202, []]);
  });
});

describe('long texts', () => {
  it('are measured before anything is looked for in them', async () => {
    const { bea } = await world();
    const quick = async (run: () => Promise<{ status: number; body: { error?: string } }>, error: string) => {
      const at = performance.now();
      const r = await run();
      expect([r.status, r.body.error]).toEqual([400, error]);
      expect(performance.now() - at).toBeLessThan(1500);
    };
    const marks = '[^'.repeat(61_000);
    await quick(() => bea.post('/api/stories', { title: 'x', summary: 'abc', sources: goodSources, markdown: marks }), 'invalid_story');
    await quick(() => change(bea, 'bea', fields({ narrative: 'Hello.' }, { narrative: marks }), { sources: doc }), 'invalid_change');
    // and what the page showed is held to a size whatever it is of
    await quick(() => change(bea, 'bea', fields({ sex: 'F' }, { sex: 'U', more: new Array(30_000).fill('abc') })), 'invalid_change');
    await quick(() => change(bea, 'bea', { op: 'paragraph-edit', index: 0, text: 'Hello.', was: marks }, { sources: doc }), 'invalid_change');
  });
});
