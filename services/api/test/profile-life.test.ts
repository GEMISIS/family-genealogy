/**
 * "Every entry of a life, changeable from the page": journeys, pictures, military service and its battles,
 * offices and census lines, the entries derived from a fact, a picture added from the page, and the
 * likely duplicates. Fixture family as elsewhere.
 */
import { describe, expect, it } from 'vitest';
import type { DuplicateEntry, DuplicateJourney } from '../src/core/profile-duplicates';
import { findDuplicates, samePlace, withinPlace } from '../src/core/profile-duplicates';
import type { Row } from '../src/db/types';
import type { RawData } from '../src/core/types';
import type { Client, TestApp } from './fixtures';
import { fixtureMedia, fixtureRaw, fixtureService, inviteFor, makeApp, reimport, signInAdmin, signUpRelative, uploadFile } from './fixtures';

const self = [{ kind: 'self' }];
const link = [{ kind: 'link', url: 'https://example.org/proof', title: 'A record' }];

function raw(): RawData {
  const base = fixtureRaw();
  const service = fixtureService();
  service.entries.push({ ...service.entries[0], id: 's9', war: 'cold-war', person: 'lee', name: 'Lee Alder', unit: 'Signals', rank: 'Corporal', from: '1994', to: '1996', src: [1], side: '', sg: '' });
  const m = 'm' as const;
  const people = base.people.map((p) => {
    if (p.id === 'gus') return { ...p, spouses: [{ id: 'ivy', [m]: '13 May 1972, Harrogate' }], timeline: [{ d: '1950', t: 'Born in Leeds', s: [5] }, { d: '1972', t: 'Married Ivy at Harrogate', s: [1] }] };
    if (p.id === 'ivy') return { ...p, spouses: [{ id: 'gus', [m]: '13 May 1972, Harrogate' }, { id: 'rex' }] };
    return p;
  });
  const move = (id: string, from: string, to: string, depart: string, ids: string[], extra: Record<string, unknown> = {}) => ({ id, title: `${from} to ${to}`, kind: 'relocation', from, to, ...(depart ? { depart } : {}), grade: 'probable', people: ids.map((x) => ({ id: x })), src: [1], ...extra });
  return {
    ...base,
    people,
    media: [...fixtureMedia(), { id: 'm-group', file: 'p/def456.jpg', w: 10, h: 12, people: ['bea', 'lee', 'gus'], kind: 'photo', caption: 'The family at York', year: 1996, avatarFor: 'bea', avatar: 'p/d4e5f6.jpg' }],
    service,
    journeys: {
      journeys: [
        move('whole-move', 'Dakota', 'Harwell, Oregon State', '', ['bea']),
        move('move-1', 'Fargo, Dakota', 'Quarry Town, Pennsylvania', '2012', ['bea']),
        move('move-2', 'Quarry Town, Pennsylvania', 'Astoria, Oregon', '2015', ['bea']),
        move('move-3', 'Astoria, Oregon', 'Harwell, Oregon', '2017', ['bea']),
        move('to-york', 'Leeds, England', 'York, England', '1996', ['bea', 'lee', 'gus'], { means: 'rail' }),
      ],
    },
    structured: {
      occupations: [{ person_id: 'ned', title: 'Weaver', sector: 'textiles', organization: 'Leeds Mill Co.', place: 'Leeds, England', from: '1938', to: '1960', note: 'At the looms.', grade: 'confirmed', src: [2] }],
      milestones: [
        { person_id: 'sam', kind: 'election', title: 'Ran for sheriff', date: 'Nov 1920', year: 1920, place: 'Leeds, England', outcome: 'lost', detail: { office: 'sheriff', party: 'Liberal', votes: 412 }, grade: 'confirmed', src: [1] },
        { person_id: 'abe', kind: 'census', title: '1880 census', date: '1880', year: 1880, place: 'Pennsylvania', grade: 'confirmed', src: [2] },
      ],
      service: [
        { service_id: 's1', person_id: 'sam', person_name: 'Sam Alder', conflict: 'Civil War', side: 'Union', unit: 'Co. A', rank: 'Private', from: '1862', to: '1865', grade: 'confirmed', order: 1, src: [1], battles: [{ battle: 'Battle of Shiloh', battle_name: 'Battle of Shiloh', presence: 'present', outcome: 'wounded', note: 'Shot in the arm.', grade: 'probable' }] },
        { service_id: 's9', person_id: 'lee', person_name: 'Lee Alder', conflict: 'Cold War and later', unit: 'Signals', rank: 'Corporal', from: '1994', to: '1996', grade: 'confirmed', order: 1, src: [1], battles: [{ battle: 'Harwell exercise', battle_name: 'Harwell exercise', presence: 'present', outcome: 'unharmed', grade: 'probable' }] },
      ],
    },
  };
}

async function world() {
  const t = makeApp({ raw: raw(), extras: true, memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, lee };
}
type World = Awaited<ReturnType<typeof world>>;
const change = (c: Client, personId: string, body: unknown) => c.post(`/api/people/${personId}/profile/changes`, body);
const rows = (t: TestApp, sql: string, params: unknown[] = []) => t.db.query<Row>(sql, params);
const profile = async (c: Client, id: string) => (await c.get(`/api/people/${id}/profile`)).body;
const factOf = async (c: Client, id: string, key: string) => (await profile(c, id)).facts.find((f: { key: string }) => f.key === key);
const life = async (c: Client, id: string) => (await c.get(`/api/people/${id}/life`)).body;
type Entry = { type: string; kind: string; text: string; date: string; placeText: string; year: number | null; journey?: { id: string }; marriage?: unknown; media?: { id: string }; pending?: true };
const entries = async (c: Client, id: string): Promise<Entry[]> => {
  const l = await life(c, id);
  return [...l.entries, ...l.undated];
};
const journeyIds = async (c: Client, id: string) => (await entries(c, id)).filter((e) => e.journey).map((e) => (e.journey as { id: string }).id);
const decide = async (admin: Client, id: string) => {
  const d = await admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve' });
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  return d;
};
const ok = (r: { status: number; body: unknown }, status = 200) => expect(r.status, JSON.stringify(r.body)).toBe(status);
/** A new build of the research in which every journey, service record and picture it lists has changed. */
const rebuilt = (): RawData => {
  const r = raw();
  const j = r.journeys as { journeys: Record<string, unknown>[] };
  j.journeys = j.journeys.map((x) => ({ ...x, summary: 'As the research tells it now.' }));
  const s = r.structured as { service: Record<string, unknown>[] };
  s.service = s.service.map((x) => ({ ...x, rank: 'General' }));
  r.service = { ...fixtureService(), entries: (r.service?.entries ?? []).map((x) => ({ ...x, rank: 'General' })) };
  r.media = r.media.map((m) => ({ ...m, caption: `${m.caption}, says the research` }));
  return r;
};

describe('every entry of a life is described, and derived ones name the fact they come from', () => {
  it('journeys, pictures, service and battles each have a key, a value, and ways to change and remove them', async () => {
    const { admin, bea, lee } = await world();
    const solo = await factOf(bea, 'bea', 'journey:whole-move');
    expect(solo).toMatchObject({ label: 'Journey', op: 'journey-edit', editable: true, removable: true, onChange: 'admin', onRemove: 'admin', origin: 'research', sources: [1], removes: [{ op: 'journey-remove', onChange: 'admin' }], value: { from: 'Dakota', to: 'Harwell, Oregon State', companions: 0 } });
    const shared = await factOf(bea, 'bea', 'journey:to-york');
    expect(shared).toMatchObject({ onChange: 'subject', alsoAdmin: true, value: { means: 'rail', companions: 2 }, removes: [{ op: 'journey-leave', onChange: 'admin' }, { op: 'journey-remove', onChange: 'subject', alsoAdmin: true, others: 2 }] });
    expect(await factOf(bea, 'bea', 'picture:m-group')).toMatchObject({ op: 'picture-edit', onChange: 'admin', value: { caption: 'The family at York', date: '1996', isPortrait: true, others: 2, url: '/api/media/file/def456.jpg' }, removes: [{ op: 'picture-untag' }, { op: 'picture-remove', others: 2 }] });
    expect(await factOf(lee, 'lee', 'service:s9')).toMatchObject({ op: 'service-edit', onChange: 'admin', value: { unit: 'Signals', rank: 'Corporal', conflictName: 'Cold War and later' }, sources: [1], removes: [{ op: 'service-remove' }] });
    const battle = (await profile(lee, 'lee')).facts.find((f: { key: string }) => f.key.startsWith('battle:s9/'));
    expect(battle).toMatchObject({ label: 'Battle', op: 'battle-edit', value: { name: 'Harwell exercise', presence: 'present', outcome: 'unharmed', serviceId: 's9' }, removes: [{ op: 'battle-remove' }] });
    const page = await profile(admin, 'gus');
    expect(page.lists.pictures).toMatchObject({ canAdd: true, onChange: 'at-once', asPortrait: true });
    expect((await profile(lee, 'bea')).lists.pictures).toMatchObject({ canAdd: true, onChange: 'admin', asPortrait: false });
  });

  it('a birth, a death, a marriage and a child\'s birth say which fact changes them', async () => {
    const { admin } = await world();
    const gus = (await profile(admin, 'gus')).facts;
    const by = (key: string) => gus.find((f: { key: string }) => f.key === key);
    expect(by('derived:birth')).toMatchObject({ derivedFrom: 'field:born', op: 'fields', removable: false, editable: true, also: ['life:gus:t0'] });
    expect(by('derived:death')).toMatchObject({ derivedFrom: 'field:died' });
    expect(by('derived:marriage:ivy')).toMatchObject({ derivedFrom: 'connection:partner:ivy', op: 'connection-edit', also: ['life:gus:t1'], value: { d: '13 May 1972', p: 'Harrogate', kind: 'marriage' } });
    // the research kept the place only in the marriage's words: the link says it all the same
    expect((await profile(admin, 'gus')).connections.find((c: { key: string }) => c.key === 'connection:partner:ivy').start).toEqual({ d: '13 May 1972', p: 'Harrogate' });
    expect((await factOf(admin, 'tom', 'derived:child:kit'))).toMatchObject({ derivedFrom: 'connection:child:kit', op: 'fields', opens: { personId: 'kit', key: 'field:born' }, value: { d: '2015' } });
  });

  it('editing the fact behind each derived entry changes what the life list says', async () => {
    const { t, admin } = await world();
    // the birth: one entry, at the new date and place, though the research's own line said the old one
    ok(await change(admin, 'gus', { op: { op: 'fields', fields: { born: { d: '4 May 1951', p: 'Bradford, England' } }, was: { born: { d: '3 May 1950', p: 'Leeds, England' } } } }));
    let births = (await entries(admin, 'gus')).filter((e) => e.kind === 'birth');
    expect(births).toEqual([expect.objectContaining({ type: 'fact', date: '4 May 1951', placeText: 'Bradford, England', year: 1951, text: '' })]);
    expect((await factOf(admin, 'gus', 'derived:birth')).also).toEqual(['life:gus:t0']);
    // the marriage: date, place, kind, and how it ended
    const was = { kind: 'marriage', start: { d: '13 May 1972', p: 'Harrogate' }, end: { d: null, reason: null } };
    expect((await entries(admin, 'gus')).filter((e) => e.kind === 'marriage')).toEqual([expect.objectContaining({ type: 'event', year: 1972, text: 'Married Ivy at Harrogate', placeText: 'Harrogate', marriage: { partnerId: 'ivy', kind: 'marriage', end: null } })]);
    ok(await change(admin, 'gus', { op: { op: 'connection-edit', relation: 'partner', otherId: 'ivy', start: { d: '2 June 1973', p: 'Ripon' }, end: { d: '1990', reason: 'divorce' }, was } }));
    const married = (await entries(admin, 'gus')).filter((e) => e.kind === 'marriage');
    expect(married).toEqual([expect.objectContaining({ date: '2 June 1973', year: 1973, placeText: 'Ripon', text: 'Married Ivy Alder (ended 1990, divorce)' })]);
    // the record's "Married" row is drawn from the marriage's words, and the link's from its date and place
    expect((await admin.get('/api/people/gus')).body.person.spouses).toEqual([{ id: 'ivy', m: '2 June 1973, Ripon; divorced 1990' }]);
    expect((await admin.get('/api/people/gus/links')).body.partners[0]).toMatchObject({ startDate: '2 June 1973', startPlace: 'Ripon', written: '2 June 1973, Ripon', endDate: '1990', endReason: 'divorce' });
    // the date alone: the place the research kept in its words is not lost; the place can be emptied for good
    ok(await change(admin, 'gus', { op: { op: 'connection-edit', relation: 'partner', otherId: 'ivy', start: { p: null }, kind: 'partnership', was: { kind: 'marriage' } } }));
    expect((await admin.get('/api/people/gus/links')).body.partners[0]).toMatchObject({ kind: 'partnership', startPlace: '', written: '2 June 1973' });
    expect((await entries(admin, 'gus')).find((e) => e.kind === 'marriage')).toMatchObject({ placeText: '', text: 'Partners with Ivy Alder (ended 1990, divorce)' });
    // a child's birth is the child's own field, on the child's page
    ok(await change(admin, 'kit', { op: { op: 'fields', fields: { born: { d: '9 Sep 2016', p: 'Hull, England' } }, was: { born: { d: '2015', p: 'York, England' } } } }));
    expect((await factOf(admin, 'tom', 'derived:child:kit')).value).toMatchObject({ d: '9 Sep 2016', p: 'Hull, England' });
    // and an import keeps all of it
    await reimport(t, rebuilt());
    births = (await entries(admin, 'gus')).filter((e) => e.kind === 'birth');
    expect(births).toHaveLength(1);
    expect((await admin.get('/api/people/gus/links')).body.partners[0]).toMatchObject({ kind: 'partnership', startDate: '2 June 1973' });
  });

  it('a date alone changed on a marriage keeps the place its words named', async () => {
    const { admin } = await world();
    ok(await change(admin, 'ivy', { op: { op: 'connection-edit', relation: 'partner', otherId: 'gus', start: { d: '14 May 1972' }, was: {} } }));
    expect((await admin.get('/api/people/ivy/links')).body.partners.find((p: { id: string }) => p.id === 'gus')).toMatchObject({ startDate: '14 May 1972', startPlace: 'Harrogate', written: '14 May 1972, Harrogate' });
  });
});

describe('journeys', () => {
  const edit = (journey: Record<string, unknown>, was: Record<string, unknown>, id = 'whole-move') => ({ op: { op: 'journey-edit', id, journey, was }, sources: link });

  it("a member's edit of a research journey waits; an administrator's applies at once; `was` is checked; the grade is an administrator's", async () => {
    const { t, admin, bea } = await world();
    expect((await change(bea, 'bea', { op: edit({ depart: '2019' }, { depart: '' }).op })).body.error).toBe('source_required');
    expect((await change(bea, 'bea', edit({ grade: 'confirmed' }, {}))).body.error).toBe('invalid_change');
    expect((await change(bea, 'bea', edit({ nonsense: 'x' }, {}))).body.error).toBe('invalid_change');
    expect((await change(bea, 'bea', edit({ from: '12 Mill Street, Leeds' }, { from: 'Dakota' }))).body.error).toBe('invalid_change');
    const r = await change(bea, 'bea', edit({ depart: 'spring 2019', means: 'road', from: 'Stowe, Dakota' }, { depart: '', means: 'unknown', from: 'Dakota' }));
    ok(r, 202);
    expect(r.body.change.summary).toBe('Change the journey Dakota → Harwell, Oregon State');
    expect((await profile(bea, 'bea')).review[0]).toMatchObject({ key: 'journey:whole-move', before: { from: 'Dakota', depart: '' }, after: { from: 'Stowe, Dakota', depart: 'spring 2019' } });
    expect((await factOf(bea, 'bea', 'journey:whole-move')).waiting).toEqual([r.body.change.id]);
    expect((await change(bea, 'bea', edit({ depart: '2020' }, { depart: '' }))).body.error).toBe('already_pending');
    await decide(admin, r.body.change.id);
    expect(await factOf(bea, 'bea', 'journey:whole-move')).toMatchObject({ origin: 'site', value: { from: 'Stowe, Dakota', depart: 'spring 2019', means: 'road' }, attribution: { decidedRole: 'admin' } });
    expect((await entries(admin, 'bea')).find((e) => e.journey?.id === 'whole-move')).toMatchObject({ year: 2019, date: 'spring 2019' });
    expect((await change(admin, 'bea', edit({ depart: '2021' }, { depart: '' }))).body.error).toBe('changed_since');
    ok(await change(admin, 'bea', { op: { op: 'journey-edit', id: 'whole-move', journey: { grade: 'confirmed', title: 'The big move' }, was: {} } }));
    await reimport(t, rebuilt());
    expect(await factOf(admin, 'bea', 'journey:whole-move')).toMatchObject({ value: { title: 'The big move', from: 'Stowe, Dakota', grade: 'confirmed', summary: '' } });
    // one nobody touched still follows the research
    expect((await factOf(admin, 'bea', 'journey:move-1')).value.summary).toBe('As the research tells it now.');
    // someone who is not on it has no such entry
    expect((await change(admin, 'ned', edit({ depart: '2001' }, {}))).status).toBe(404);
  });

  it('leaving a shared journey takes only this person off; the others keep it, and an import keeps them off', async () => {
    const { t, admin, bea } = await world();
    expect((await change(admin, 'bea', { op: { op: 'journey-leave', id: 'whole-move' } })).body.error).toBe('invalid_change');
    expect((await change(bea, 'bea', { op: { op: 'journey-leave', id: 'to-york' } })).body.error).toBe('reason_required');
    const r = await change(bea, 'bea', { op: { op: 'journey-leave', id: 'to-york', reason: 'I stayed in Leeds.' } });
    ok(r, 202);
    expect(r.body.change).toMatchObject({ summary: 'Take off the journey Leeds, England → York, England (2 other people stay on it)', needs: 'admin' });
    await decide(admin, r.body.change.id);
    expect(await journeyIds(admin, 'bea')).not.toContain('to-york');
    expect(await journeyIds(admin, 'lee')).toContain('to-york');
    await reimport(t, rebuilt());
    expect(await journeyIds(admin, 'bea')).not.toContain('to-york');
    expect(await journeyIds(admin, 'gus')).toContain('to-york');
  });

  it("removing a shared journey asks each other person with an account, then an administrator; it shows on their page too", async () => {
    const { t, admin, bea, lee } = await world();
    const r = await change(bea, 'bea', { op: { op: 'journey-remove', id: 'to-york', reason: 'Never happened.' } });
    ok(r, 202);
    expect(r.body.change).toMatchObject({ summary: 'Remove the journey Leeds, England → York, England (2 other people are on it)', needs: 'subject' });
    const inbox = (await lee.get('/api/me/approvals')).body;
    expect(inbox.waiting).toEqual([expect.objectContaining({ id: r.body.change.id, key: 'journey:to-york', reason: 'Never happened.', after: null, critical: true })]);
    expect((await profile(lee, 'lee')).review.map((i: { id: string }) => i.id)).toEqual([r.body.change.id]);
    expect((await profile(admin, 'gus')).pending.map((c: { id: string }) => c.id)).toEqual([r.body.change.id]);
    expect((await lee.post(`/api/me/approvals/${r.body.change.id}`, { decision: 'approve' })).body.change).toMatchObject({ state: 'waiting', needs: 'admin' });
    expect(await journeyIds(admin, 'lee')).toContain('to-york');
    await decide(admin, r.body.change.id);
    for (const id of ['bea', 'lee', 'gus']) expect(await journeyIds(admin, id)).not.toContain('to-york');
    expect((await lee.get('/api/people/lee/profile/history')).body.changes.map((c: { id: string }) => c.id)).toContain(r.body.change.id);
    await reimport(t, rebuilt());
    for (const id of ['bea', 'lee', 'gus']) expect(await journeyIds(admin, id)).not.toContain('to-york');
    expect((await rows(t, "SELECT count(*) AS n FROM fh.journey WHERE id = 'to-york'"))[0].n).toBeTruthy();
  });

  it("another member's change to a journey on someone's page asks that person first; an administrator just removes", async () => {
    const { admin, bea, lee } = await world();
    const r = await change(lee, 'bea', { op: { op: 'journey-remove', id: 'whole-move', reason: 'Told by the other moves.' } });
    ok(r, 202);
    expect(r.body.change.needs).toBe('subject');
    expect((await bea.post(`/api/me/approvals/${r.body.change.id}`, { decision: 'approve' })).body.change.needs).toBe('admin');
    await decide(admin, r.body.change.id);
    expect(await journeyIds(admin, 'bea')).not.toContain('whole-move');
    ok(await change(admin, 'bea', { op: { op: 'journey-remove', id: 'move-1' } }));
    expect(await journeyIds(admin, 'bea')).not.toContain('move-1');
  });
});

describe('pictures', () => {
  const tagged = async (c: Client, id: string) => (await entries(c, id)).filter((e) => e.type === 'picture').map((e) => e.media?.id);

  it('taking someone off a picture, changing its words and removing it wait for an administrator, and an import brings none of it back', async () => {
    const { t, admin, bea, lee } = await world();
    const untag = await change(bea, 'bea', { op: { op: 'picture-untag', mediaId: 'm-group', reason: 'That is not me.' } });
    ok(untag, 202);
    expect(untag.body.change.summary).toBe('Not in this picture: The family at York');
    expect(await tagged(admin, 'bea')).toContain('m-group');
    await decide(admin, untag.body.change.id);
    expect(await tagged(admin, 'bea')).toEqual([]);
    expect((await profile(admin, 'bea')).header.pictures).toEqual([]);
    expect((await admin.get('/api/people/bea')).body.person.photo).toBeUndefined();
    // on someone else's page: they agree, then an administrator
    const words = await change(bea, 'lee', { op: { op: 'picture-edit', mediaId: 'm-group', picture: { caption: 'At York station', date: 'summer 1997', place: 'York, England' }, was: { caption: 'The family at York', date: '1996', place: null } } });
    ok(words, 202);
    expect((await lee.post(`/api/me/approvals/${words.body.change.id}`, { decision: 'approve' })).body.change).toMatchObject({ state: 'waiting', needs: 'admin' });
    await decide(admin, words.body.change.id);
    expect((await factOf(lee, 'lee', 'picture:m-group')).value).toMatchObject({ caption: 'At York station', date: 'summer 1997', year: 1997, place: 'York, England' });
    expect((await change(admin, 'lee', { op: { op: 'picture-edit', mediaId: 'm-group', picture: { caption: 'x' }, was: { caption: 'The family at York' } } })).body.error).toBe('changed_since');
    await reimport(t, rebuilt());
    expect(await tagged(admin, 'bea')).toEqual([]);
    expect((await factOf(lee, 'lee', 'picture:m-group')).value).toMatchObject({ caption: 'At York station', date: 'summer 1997', year: 1997 });
    // off the site
    const remove = await change(lee, 'lee', { op: { op: 'picture-remove', mediaId: 'm-group', reason: 'A child is in it.' } });
    ok(remove, 202);
    await decide(admin, remove.body.change.id);
    expect(await tagged(admin, 'lee')).toEqual([]);
    expect((await lee.get('/api/media/m-group')).status).toBe(404);
    await reimport(t, raw());
    expect((await lee.get('/api/media/m-group')).status).toBe(404);
    expect(await tagged(admin, 'gus')).not.toContain('m-group');
  });

  it("a member's new picture waits, is opened by nobody else, and is tagged and made the portrait when kept", async () => {
    const { t, admin, bea, lee } = await world();
    const uploadId = await uploadFile(t, bea);
    const r = await change(bea, 'bea', { op: { op: 'picture-add', uploadId, caption: 'Me in the garden', date: '2024', place: 'Harwell, Ohio', asPortrait: true } });
    ok(r, 202);
    expect(r.body.change).toMatchObject({ summary: 'Add a picture: Me in the garden (as the profile picture)', needs: 'admin' });
    const item = (await profile(bea, 'bea')).review[0];
    expect(item).toMatchObject({ appearsIn: 'life', before: null, after: { caption: 'Me in the garden', asPortrait: true, place: 'Harwell, Ohio' } });
    const mediaId = item.after.mediaId;
    expect(item.key).toBe(`picture:${mediaId}`);
    expect(await factOf(bea, 'bea', `picture:${mediaId}`)).toMatchObject({ editable: false, removable: false, why: expect.any(String), value: { pending: true } });
    expect((await bea.get(item.after.url)).status).toBe(302);
    expect((await admin.get(item.after.url)).status).toBe(302);
    // nobody else: not by its file, not in the life, not on the page, not in the pictures
    expect((await lee.get(item.after.url)).status).toBe(403);
    expect(await tagged(lee, 'bea')).toEqual(['m-group']);
    expect(await factOf(lee, 'bea', `picture:${mediaId}`)).toBeUndefined();
    expect((await lee.get(`/api/media/${mediaId}`)).status).toBe(404);
    const key = String((await rows(t, 'SELECT s3_key FROM fh.media WHERE id = $1', [mediaId]))[0].s3_key);
    expect((await lee.get(`/api/media/file/${key.slice(6)}`)).status).toBe(404);
    expect((await change(lee, 'bea', { op: { op: 'picture-remove', mediaId, reason: 'Guessing.' } })).status).toBe(404);
    expect((await change(bea, 'bea', { op: { op: 'picture-untag', mediaId, reason: 'Changed my mind.' } })).body.error).toBe('waiting');
    await decide(admin, r.body.change.id);
    expect(await tagged(lee, 'bea')).toContain(mediaId);
    expect((await admin.get('/api/people/bea')).body.person.photo).toBe(`/api/media/file/${key.slice(6).replace('.jpg', 'a.jpg')}`);
    expect((await profile(admin, 'bea')).header.pictures.filter((p: { chosen: boolean }) => p.chosen).map((p: { mediaId: string }) => p.mediaId)).toEqual([mediaId]);
  });

  it("an administrator's is on the site at once; a member adds to another's page without choosing the portrait; one turned down or withdrawn goes", async () => {
    const { t, admin, bea, lee } = await world();
    const a = await change(admin, 'gus', { op: { op: 'picture-add', uploadId: await uploadFile(t, admin), caption: 'Gus at work', asPortrait: true } });
    ok(a);
    const added = a.body.profile.header.pictures.find((p: { chosen: boolean }) => p.chosen);
    expect(added.caption).toBe('Gus at work');
    expect((await lee.get('/api/people/gus')).body.person.photo).toBe(added.url);
    // not "told by Gus": someone else added it to his page
    expect((await life(lee, 'gus')).undated.concat((await life(lee, 'gus')).entries).find((e: Entry) => e.media?.id === added.mediaId).origin).not.toBe('self');
    const uploadId = await uploadFile(t, lee);
    expect((await change(lee, 'bea', { op: { op: 'picture-add', uploadId, asPortrait: true } })).body.error).toBe('invalid_change');
    // someone else's upload is nobody's to use
    expect((await change(bea, 'bea', { op: { op: 'picture-add', uploadId } })).body.error).toBe('invalid_upload');
    const before = Number((await rows(t, 'SELECT count(*) AS n FROM fh.media'))[0].n);
    const r = await change(lee, 'bea', { op: { op: 'picture-add', uploadId } });
    ok(r, 202);
    expect((await bea.get('/api/me/approvals')).body.count).toBe(0);
    ok(await admin.post(`/api/admin/suggestions/${r.body.change.id}/decision`, { decision: 'reject' }));
    expect(Number((await rows(t, 'SELECT count(*) AS n FROM fh.media'))[0].n)).toBe(before);
    const w = await change(lee, 'lee', { op: { op: 'picture-add', uploadId: await uploadFile(t, lee) } });
    ok(await lee.post(`/api/suggestions/${w.body.change.id}/withdraw`));
    expect(Number((await rows(t, 'SELECT count(*) AS n FROM fh.media'))[0].n)).toBe(before);
    // a file that is not a picture is refused and nothing is kept
    const pdf = await uploadFile(t, lee, { type: 'application/pdf', name: 'x.pdf' });
    expect((await change(lee, 'lee', { op: { op: 'picture-add', uploadId: pdf } })).body.error).toBe('invalid_upload');
  });
});

describe('military service and its battles', () => {
  const battleKey = async (w: World, id: string) => (await profile(w.admin, id)).facts.find((f: { key: string }) => f.key.startsWith('battle:'));

  it('every field of a record is changed, a member waiting for an administrator, and an import leaves it alone', async () => {
    const w = await world();
    const { t, admin, lee, bea } = w;
    const op = { op: 'service-edit', id: 's9', service: { rank: 'Sergeant', unit: 'Royal Signals', to: 'May 1997', endedAs: 'discharged', ended: 'Left in May', fate: 'Came home' }, was: { rank: 'Corporal', unit: 'Signals', to: '1996' } };
    expect((await change(lee, 'lee', { op })).body.error).toBe('source_required');
    expect((await change(lee, 'lee', { op: { ...op, service: { grade: 'confirmed' } }, sources: link })).body.error).toBe('invalid_change');
    const r = await change(lee, 'lee', { op, sources: link });
    ok(r, 202);
    expect(r.body.change.summary).toBe('Change military service: Cold War and later, Signals');
    await decide(admin, r.body.change.id);
    const after = await factOf(lee, 'lee', 'service:s9');
    expect(after).toMatchObject({ origin: 'site', value: { rank: 'Sergeant', unit: 'Royal Signals', to: 'May 1997', endedAs: 'discharged', ended: 'Left in May', fate: 'Came home', from: '1994', grade: 'confirmed' } });
    expect((await entries(admin, 'lee')).find((e) => e.type === 'service')).toMatchObject({ year: 1994 });
    expect((await change(admin, 'lee', { op })).body.error).toBe('changed_since');
    expect((await change(admin, 'lee', { op: { op: 'service-edit', id: 's9', service: { side: 'side-nope' }, was: {} } })).body.error).toBe('invalid_change');
    // the war and the side
    const sam = (await factOf(admin, 'sam', 'service:s1')).value;
    ok(await change(admin, 'lee', { op: { op: 'service-edit', id: 's9', service: { conflict: sam.conflict, side: sam.side }, was: {} } }));
    expect((await factOf(admin, 'lee', 'service:s9')).value).toMatchObject({ conflictName: 'Civil War', sideName: 'Union' });
    await reimport(t, rebuilt());
    expect((await factOf(admin, 'lee', 'service:s9')).value).toMatchObject({ rank: 'Sergeant', conflictName: 'Civil War' });
    expect((await factOf(admin, 'sam', 'service:s1')).value.rank).toBe('General');
    // removed, and it stays removed
    const gone = await change(bea, 'lee', { op: { op: 'service-remove', id: 's9', reason: 'Wrong Lee.' } });
    ok(gone, 202);
    expect((await lee.post(`/api/me/approvals/${gone.body.change.id}`, { decision: 'approve' })).body.change.needs).toBe('admin');
    await decide(admin, gone.body.change.id);
    await reimport(t, raw());
    expect((await entries(admin, 'lee')).filter((e) => e.type === 'service')).toEqual([]);
  });

  it("a battle: this person's part in it is changed or taken off; its name, date and place change for everyone, with an administrator", async () => {
    const w = await world();
    const { t, admin, lee } = w;
    const fact = await battleKey(w, 'lee');
    const [serviceId, battleId] = fact.key.slice(7).split('/');
    const r = await change(lee, 'lee', { op: { op: 'battle-edit', id: serviceId, battleId, battle: { outcome: 'wounded', note: 'Broke an arm.', kind: 'raid', date: '3 May 1995', place: 'Harwell, Ohio' }, was: { outcome: 'unharmed' } }, sources: self });
    ok(r, 202);
    await decide(admin, r.body.change.id);
    expect((await battleKey(w, 'lee')).value).toMatchObject({ outcome: 'wounded', kind: 'raid', note: 'Broke an arm.', date: '3 May 1995', place: 'Harwell, Ohio', presence: 'present' });
    const service = (await life(admin, 'lee')).entries.find((e: Entry) => e.type === 'service').service;
    expect(service.battles).toEqual([expect.objectContaining({ outcome: 'wounded', date: expect.objectContaining({ text: '3 May 1995', year: 1995 }) })]);
    expect((await change(admin, 'lee', { op: { op: 'battle-edit', id: serviceId, battleId, battle: { outcome: 'eaten' }, was: {} } })).body.error).toBe('invalid_change');
    await reimport(t, rebuilt());
    expect((await battleKey(w, 'lee')).value).toMatchObject({ outcome: 'wounded', date: '3 May 1995' });
    ok(await change(admin, 'lee', { op: { op: 'battle-remove', id: serviceId, battleId } }));
    await reimport(t, raw());
    expect(await battleKey(w, 'lee')).toBeUndefined();
  });
});

describe('offices, census lines, work and the research\'s timeline', () => {
  const line = async (c: Client, id: string, match: (i: { id: string; type: string; kind: string }) => boolean) => (await profile(c, id)).life.find(match);

  it('keeps what the form did not send, changes what it did, and keeps a census line a census line', async () => {
    const { t, admin } = await world();
    const election = await line(admin, 'sam', (i) => i.kind === 'election');
    expect(election).toMatchObject({ outcome: 'lost', detail: { office: 'sheriff', votes: 412 } });
    ok(await change(admin, 'sam', { op: { op: 'life-edit', id: election.id, item: { type: 'event', title: 'Stood for sheriff', date: 'Nov 1920', place: 'Leeds, England' } } }));
    expect(await line(admin, 'sam', (i) => i.id === election.id)).toMatchObject({ kind: 'election', title: 'Stood for sheriff', outcome: 'lost', detail: { party: 'Liberal' } });
    ok(await change(admin, 'sam', { op: { op: 'life-edit', id: election.id, item: { type: 'event', kind: 'election', title: 'Stood for sheriff', date: 'Nov 1920', outcome: 'won', detail: { office: 'sheriff', votes: 900 } } } }));
    expect((await entries(admin, 'sam')).find((e) => e.kind === 'election')).toMatchObject({ milestone: { outcome: 'won', detail: { office: 'sheriff', votes: 900 }, grade: 'confirmed' } });
    const census = await line(admin, 'abe', (i) => i.kind === 'census');
    ok(await change(admin, 'abe', { op: { op: 'life-edit', id: census.id, item: { type: 'event', kind: 'census', title: '1880 census, Tarrow', date: '1880' } } }));
    expect((await line(admin, 'abe', (i) => i.id === census.id)).kind).toBe('census');
    expect((await change(admin, 'abe', { op: { op: 'life-add', item: { type: 'event', kind: 'census', title: 'x y z' } } })).body.error).toBe('invalid_change');
    const work = await line(admin, 'ned', (i) => i.type === 'work');
    ok(await change(admin, 'ned', { op: { op: 'life-edit', id: work.id, item: { type: 'work', title: 'Master weaver', organization: 'Leeds Mill Co.', date: '1938', end: '1960' } } }));
    expect(await line(admin, 'ned', (i) => i.type === 'work')).toMatchObject({ title: 'Master weaver', sector: 'textiles' });
    ok(await change(admin, 'ned', { op: { op: 'life-edit', id: work.id, item: { type: 'work', title: 'Master weaver', sector: 'wool' } } }));
    expect((await line(admin, 'ned', (i) => i.type === 'work')).sector).toBe('wool');
    await reimport(t, raw());
    expect(await line(admin, 'sam', (i) => i.kind === 'election')).toMatchObject({ title: 'Stood for sheriff', outcome: 'won' });
    ok(await change(admin, 'abe', { op: { op: 'life-remove', id: census.id } }));
    await reimport(t, raw());
    expect(await line(admin, 'abe', (i) => i.kind === 'census')).toBeUndefined();
  });

  it("a timeline line changed with a new source cites it beside the one it had", async () => {
    const { admin } = await world();
    const r = await change(admin, 'gus', { op: { op: 'life-edit', id: 'gus:t1', item: { type: 'event', title: 'Married Ivy in Ripon', date: '1972' } }, sources: [{ kind: 'citation', title: 'Marriage certificate', citation: 'Family papers' }] });
    ok(r);
    const cited = (await profile(admin, 'gus')).life.find((i: { id: string }) => i.id === 'gus:t1');
    expect(cited.title).toBe('Married Ivy in Ripon');
    expect(cited.sources).toHaveLength(2);
    expect(cited.sources[0]).toBe(1);
  });
});

describe('likely duplicates', () => {
  const journey = (key: string, from: string, to: string, year: number | null, o: Partial<DuplicateJourney> = {}): DuplicateJourney => ({ key, kind: 'relocation', from, to, year, arriveYear: null, means: 'unknown', vessel: '', stops: 0, ...o });
  const entry = (key: string, place: string, year: number | null, endYear: number | null = null, o: Partial<DuplicateEntry> = {}): DuplicateEntry => ({ key, type: 'home', kind: 'residence', title: '', organization: '', place, year, endYear, ...o });
  const moves = [journey('a', 'Fargo, Dakota', 'Quarry Town, Pennsylvania', 2012), journey('b', 'Quarry Town, Pennsylvania', 'Astoria, Oregon', 2015), journey('c', 'Astoria, Oregon', 'Harwell, Oregon', 2017)];
  const whole = journey('all', 'Dakota', 'Harwell, Oregon State', null);

  it('places: a state holds its towns, and names that only look alike are not the same', () => {
    expect([withinPlace('Fargo, Dakota', 'Dakota'), withinPlace('Ludlow, West Dakota', 'Dakota'), samePlace('Harwell', 'Harwell, Oregon State'), samePlace('Harwell, Oregon', 'Harwell, Nebraska'), withinPlace('New York', 'York'), withinPlace('Oregon, IL', 'Oregon State')]).toEqual([true, false, true, false, false, false]);
  });

  it("the owner's case: an undated move that the dated moves within it already tell", () => {
    const home = entry('h', 'Harwell, Oregon', 2018);
    expect(findDuplicates([home], [whole, ...moves])).toEqual([{ keys: ['all', 'a', 'b', 'c'], why: 'The move Dakota → Harwell, Oregon State is already told by the 3 moves within it.' }]);
    // without the middle of the chain, the move from Dakota and the home in Harwell tell its two ends
    expect(findDuplicates([home], [whole, moves[0]])).toEqual([expect.objectContaining({ keys: ['all', 'a', 'h'] })]);
  });

  it('does not flag what only looks alike', () => {
    const none = (e: DuplicateEntry[], j: DuplicateJourney[]) => expect(findDuplicates(e, j)).toEqual([]);
    // only one end is told
    none([entry('h', 'Harwell, Oregon', 2018)], [whole]);
    none([], [whole, moves[0]]);
    // the ends are told the wrong way round in time: that is a return, not this move
    none([entry('v', 'Fargo, Dakota', 2020), entry('h', 'Harwell, Oregon', 2018)], [whole]);
    // a voyage on a named ship, or a journey with stops, adds something of its own
    none([entry('v', 'Dakota', 2000), entry('h', 'Harwell, Oregon', 2018)], [{ ...whole, vessel: 'SS Marlow' }]);
    none([entry('v', 'Dakota', 2000), entry('h', 'Harwell, Oregon', 2018)], [{ ...whole, kind: 'military' }]);
    // a dated move is not made redundant by homes, nor by moves outside its years
    none([entry('v', 'Dakota', 2000), entry('h', 'Harwell, Oregon', 2018)], [{ ...whole, year: 2000 }, moves[0], moves[1], moves[2]]);
    // the same two places in different years; the other way; West Dakota
    none([], [journey('x', 'Leeds', 'York', 1990), journey('y', 'Leeds', 'York', 1996), journey('z', 'York', 'Leeds', 1990)]);
    none([entry('h', 'Harwell, Oregon', 2018), entry('w', 'Ludlow, West Dakota', 2000)], [whole]);
    // homes one after the other, the same town in different years, undated homes, different kinds
    none([entry('p', 'Leeds', 1990, 1995), entry('q', 'Leeds', 1995, 2000), entry('r', 'Leeds', 2005), entry('s', 'York', 1990), entry('u', 'Leeds', null), entry('w', 'Leeds', null)], []);
    none([entry('e', 'Leeds', 1990, null, { type: 'event', kind: 'education', title: 'First degree' }), entry('f', 'Leeds', 1990, null, { type: 'event', kind: 'education', title: 'Diploma' }), entry('g', 'Leeds', 1990, null, { type: 'work', kind: 'work', title: 'Teacher' })], []);
  });

  it('flags the same home, work, event or move told twice', () => {
    expect(findDuplicates([entry('p', 'Leeds, England', 1990, 1996), entry('q', 'Leeds', 1993)], [])).toEqual([expect.objectContaining({ keys: ['p', 'q'] })]);
    expect(findDuplicates([entry('w', '', 1990, 1996, { type: 'work', kind: 'work', title: 'Teacher' }), entry('x', '', 1990, null, { type: 'work', kind: 'work', title: 'teacher' })], [])).toHaveLength(1);
    // the undated copy is the one offered for removing
    expect(findDuplicates([], [journey('d', 'Leeds', 'York', 1996), journey('u', 'Leeds', 'York', null)])).toEqual([expect.objectContaining({ keys: ['u', 'd'] })]);
  });

  it("is in the profile answer, and removing the entry resolves it", async () => {
    const { admin, bea } = await world();
    const found = (await profile(bea, 'bea')).duplicates;
    expect(found).toEqual([expect.objectContaining({ keys: ['journey:whole-move', 'journey:move-1', 'journey:move-2', 'journey:move-3'] })]);
    ok(await change(admin, 'bea', { op: { op: 'journey-remove', id: 'whole-move' } }));
    expect((await profile(bea, 'bea')).duplicates).toEqual([]);
  });
});
