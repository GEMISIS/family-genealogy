/**
 * What the pages asked of the API once they were built against it: the routes that were missing,
 * the answers that lacked something, and the faults found on the way (a proposal's sources
 * dropped on approval, a year read out of "162?").
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateStoryBlocks } from '../src/core/blocks';
import { JOURNEY_SOURCE_BASE, importWorkspace } from '../src/db/importer';
import { parseDate, yearIn } from '../src/db/records';
import { seedConflicts } from '../src/db/seed';
import { FileArchiveStore, FileBlobStore } from '../src/memory/blobs';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, fixtureActions, fixtureCopies, fixtureRaw, fixtureService, fixtureVisit, fixtureWalls, goodSources, inviteFor, makeApp, reimport, signIn, signInAdmin, signUpRelative, uploadFile } from './fixtures';

const journeys = () => ({
  sources: [{ key: 'K1', title: 'Passenger list of the SS Marlow, 1885', url: 'https://example.org/marlow-1885' }],
  journeys: [
    { id: 'alder-crossing', title: 'The Alders cross to Philadelphia', kind: 'emigration', from: 'Liverpool, England', to: 'Philadelphia, Pennsylvania', depart: { date: '1 Mar 1885', year: 1885 }, arrive: { date: '20 Mar 1885', year: 1885 }, means: 'ship', grade: 'confirmed', people: [{ id: 'abe', role: 'head' }, { id: 'val' }], src: ['K1', 2] },
    // nobody could name where it began; the file does not place the date although its text has a year in it
    { id: 'eve-north', title: 'Eve comes north', kind: 'migration', from: 'unknown (somewhere in the west country)', to: 'Leeds, England', depart: { date: 'some years before 1920', year: null }, arrive: { date: 'unknown', year: null }, stops: [{ place: 'unknown' }, { place: 'Derby, England' }], people: [{ id: 'eve', age: '?', note: 'With an aunt.' }], vessel: 'unknown', route: 'Not known (by land, probably)', means: 'unknown' },
    { id: 'ned-to-york', title: 'Ned moves to York', kind: 'relocation', from: 'Leeds, England', to: 'York, England', depart: { date: 'winter 1946/7', year: 1947 }, people: [{ id: 'ned', age: 'unknown [about forty]' }], route: 'unknown; by the old road, the family says', src: [2] },
  ],
});

const structured = () => ({
  organizations: [],
  occupations: [{ person_id: 'ned', title: 'Weaver', place: 'Leeds, England', from: '1938', from_year: 1938, grade: 'confirmed', src: [2] }],
  milestones: [],
  service: [
    {
      service_id: 's1', person_id: 'sam', person_name: 'Sam Alder', conflict: 'Civil War', side: 'Union', from: '1862', to: '1865', ended_as: 'Mustered out', grade: 'confirmed', order: 1, src: [1],
      // in the order the research listed them, which is not the order they were fought in; the last is one nobody has dated
      battles: [
        { battle: 'Late fight', presence: 'present', src: [1] },
        { battle: 'A skirmish nobody dated', presence: 'present', src: [1] },
        { battle: 'Battle of Shiloh', presence: 'present', src: [1] },
        { battle: 'Spring fight', presence: 'present', src: [1] },
      ],
    },
  ],
  enslaved: [
    { name_as_written: 'Hannah', held_by_person_id: 'abe', record: 'Inventory, 1860', record_date: '1860', record_year: 1860, place: 'Tarrow County, Virginia', disposition: 'given to his son', to_person_id: 'sam', src: [1] },
    { name_as_written: 'Tom', held_by_person_id: 'zed', record: 'Tax list, 1855', record_date: '1855', record_year: 1855, place: 'Tarrow County, Virginia', src: [1] },
  ],
  associations: [],
  alternate_facts: [{ person_id: 'gus', field: 'birth_place', preferred: '', alternate: 'York, England', note: 'By the 1971 register.', src: [2] }],
  names: [],
});

const CONFLICTS = {
  conflicts: [{ id: 'american-civil-war', name: 'American Civil War', kind: 'war', from_year: 1861, to_year: 1865, summary: 'Four years of war.', source_url: 'https://example.org/acw', event_id: null, sides: [{ id: 'acw-union', name: 'Union' }], battles: [
    { id: 'late-fight', name: 'Late fight', kind: 'battle', place: 'Castle Point, Georgia', country: 'US', region: 'GA', latitude: null, longitude: null, from_date: '9 September 1864', to_date: null, from_year: 1864, to_year: 1864, summary: 'One day.', source_url: 'https://example.org/late' },
    { id: 'shiloh', name: 'Battle of Shiloh', kind: 'battle', place: 'Shiloh, Tennessee', country: 'US', region: 'TN', latitude: 35.15, longitude: -88.32, from_date: '6 April 1862', to_date: '7 April 1862', from_year: 1862, to_year: 1862, summary: 'Two days.', source_url: 'https://example.org/shiloh' },
    { id: 'spring-fight', name: 'Spring fight', kind: 'battle', place: 'Millbrook, Georgia', country: 'US', region: 'GA', latitude: null, longitude: null, from_date: '2 Mar 1864', to_date: null, from_year: 1864, to_year: 1864, summary: 'One day.', source_url: 'https://example.org/spring' },
  ] }],
};

const fullRaw = () => ({ ...fixtureRaw(), service: fixtureService(), visit: fixtureVisit(), copies: fixtureCopies(), actions: fixtureActions(), walls: fixtureWalls(), journeys: journeys(), structured: structured() });

async function world(opts: { conflicts?: boolean } = {}) {
  // the wars are seeded before the research names them, as on a real database: its battles are then the seed's
  const t = opts.conflicts ? makeApp({ raw: fixtureRaw(), memberChanges: 'approve-first' }) : makeApp({ raw: fullRaw(), extras: true, memberChanges: 'approve-first' });
  if (opts.conflicts) {
    await seedConflicts(t.db, CONFLICTS, { nowMs: t.now() });
    await reimport(t, fullRaw());
  }
  const admin = await signInAdmin(t);
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, lee };
}
const count = async (t: TestApp, what: string) => Number((await t.db.query<{ n: number }>(`SELECT count(*) AS n FROM fh.${what}`))[0].n);

describe('reading a year', () => {
  it('does not read a year whose last digit is unknown as a three-digit year', () => {
    expect(yearIn('162?')).toBeNull();
    expect(yearIn('162? (baptised 1624)')).toBe(1624);
    expect(yearIn('about 185?')).toBeNull();
    expect(yearIn('912?')).toBe(912);
    expect(yearIn('c. 1435')).toBe(1435);
    expect(yearIn('3 May 1950')).toBe(1950);
    expect(yearIn('1736/7')).toBe(1736);
    expect(parseDate('162?').year).toBeNull();
  });
});

describe('journeys from the research file', () => {
  it('makes no place of "unknown", keeps what was said about it, and places a date where the file says, not where its text might', async () => {
    const { t, lee } = await world();
    expect(await count(t, "place WHERE lower(name) LIKE 'unknown%'")).toBe(0);
    const eve = (await lee.get('/api/journeys/eve-north')).body;
    expect(eve.from).toBeNull();
    expect(eve.to).toMatchObject({ name: 'Leeds, England' });
    expect(eve.evidence).toContain('From unknown (somewhere in the west country).');
    // a vessel, a route and an age written "unknown" say nothing: they are empty, and a remark is kept (the route's with
    // the evidence, an age's with its traveller's note); "unknown" is a word of the means, and stays one
    expect([eve.vessel, eve.route, eve.means]).toEqual(['', '', 'unknown']);
    expect(eve.evidence).toBe('From unknown (somewhere in the west country). Route unknown (by land, probably).');
    expect(eve.people.map((p: { age: string; note: string }) => [p.age, p.note])).toEqual([['', 'With an aunt.']]);
    const ned = (await lee.get('/api/journeys/ned-to-york')).body;
    expect(ned.people.map((p: { age: string; note: string }) => [p.age, p.note])).toEqual([['', 'Age unknown (about forty).']]);
    // a route that says more than "unknown" is kept as written
    expect(ned.route).toBe('unknown; by the old road, the family says');
    expect(await count(t, "journey WHERE lower(vessel) = 'unknown' OR lower(route) = 'unknown'")).toBe(0);
    expect(await count(t, "journey_person WHERE lower(age_text) LIKE 'unknown%' OR age_text = '?'")).toBe(0);
    // the stop nobody could name is left out; the other stays
    expect(eve.stops.map((s: { place: { name: string } }) => s.place.name)).toEqual(['Derby, England']);
    // "some years before 1920" is not the year 1920: the file left it undated, and so it is
    expect([eve.depart, eve.arrive]).toEqual([{ date: 'some years before 1920', year: null }, { date: '', year: null }]);
    expect((await lee.get('/api/journeys')).body.journeys.find((j: { id: string }) => j.id === 'eve-north')).toMatchObject({ from: null, depart: { year: null }, arrive: { year: null } });
    expect((await lee.get('/api/journeys?yearFrom=1900&yearTo=1930')).body.journeys.map((j: { id: string }) => j.id)).not.toContain('eve-north');
    // a year the file gives wins over the first year in the text
    expect((await lee.get('/api/journeys/ned-to-york')).body.depart).toEqual({ date: 'winter 1946/7', year: 1947 });
    // importing the same file again changes nothing, and an edit that does not touch the date keeps the year
    const before = await t.db.query('SELECT id, depart_year, arrive_year, from_place_id FROM fh.journey ORDER BY id');
    await reimport(t, fullRaw());
    expect(await t.db.query('SELECT id, depart_year, arrive_year, from_place_id FROM fh.journey ORDER BY id')).toEqual(before);
  });
});

describe('sign-in, setup and accounts', () => {
  it('checks that the person an administrator links a request to is living and not a child', async () => {
    const { t, admin, lee } = await world();
    const sub = (await lee.get('/api/me')).body.user.sub as string;
    await t.db.execute("INSERT INTO fh.identity_request (id, account_id, status, details, created_at, updated_at) VALUES ('req1', $1, 'pending', $2, now(), now())", [sub, JSON.stringify({ name: 'Lee Alder' })]);
    const minor = (await t.db.query<{ id: string }>('SELECT id FROM fh.person WHERE is_minor = true LIMIT 1'))[0]?.id;
    // one that was linked meanwhile keeps its link: that is changed on the Accounts page
    expect((await admin.post('/api/admin/identity/requests/req1/decision', { decision: 'approve', existingPersonId: 'tom' })).body.error).toBe('already_linked');
    await t.app.deps.profiles.unlink(sub, sub);
    for (const who of ['abe', 'nobody', ...(minor ? [minor] : [])]) expect((await admin.post('/api/admin/identity/requests/req1/decision', { decision: 'approve', existingPersonId: who })).body.error, who).toBe('invalid_person');
    expect(await count(t, "identity_request WHERE id = 'req1' AND status = 'pending'")).toBe(1);
    // someone living and grown is accepted, and the member is asked once whether that is them
    expect((await admin.post('/api/admin/identity/requests/req1/decision', { decision: 'approve', existingPersonId: 'tom' })).body).toMatchObject({ status: 'approved', personId: 'tom' });
    expect((await lee.get('/api/setup')).body).toMatchObject({ settled: false, identity: { mode: 'confirm', person: { name: 'Tom Alder' } } });
  });

  it('lets an administrator who is not linked yet open a picture a member sent, and nothing else of the family', async () => {
    const { t, admin } = await world();
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    const { default: sharp } = await import('sharp');
    const bytes = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 90, g: 120, b: 150 } } }).jpeg().toBuffer();
    const up = await bea.post('/api/uploads', { name: 'me.jpg', type: 'image/jpeg', size: bytes.length, purpose: 'story' });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    await t.blobs.putBytes(up.body.upload.key ?? (await t.db.query<{ s3_key: string }>('SELECT s3_key FROM fh.attachment WHERE id = $1', [up.body.upload.id]))[0].s3_key, bytes, 'image/jpeg');
    const made = await bea.post('/api/me/story/pictures', { uploadId: up.body.upload.id, caption: 'Me' });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const id = made.body.picture.id as string;
    // the administrator's own link is taken away: they are an unlinked administrator now
    const adminSub = (await admin.get('/api/me')).body.user.sub as string;
    await t.db.execute("UPDATE fh.account SET person_id = NULL, status = 'unlinked', identity_settled_at = NULL WHERE id = $1", [adminSub]);
    t.app.deps.forgetUser(adminSub);
    expect((await admin.get('/api/index')).body.error).toBe('unlinked');
    expect((await admin.get(`/api/story/pictures/${id}/file`)).status).toBe(302);
    expect((await admin.get('/api/admin/contributions')).status).toBe(200);
  });

  it('gives the short name of the site with the rest of what it is called, when the deployment has one', async () => {
    const { t, lee } = await world();
    expect((await lee.get('/api/meta')).body.shortName).toBeUndefined();
    (t.app.deps.config as { siteShortName?: string }).siteShortName = 'The Alders';
    expect((await lee.get('/api/meta')).body).toMatchObject({ shortName: 'The Alders', title: expect.any(String) });
  });
});

describe("a member's own story", () => {
  async function storyWorld() {
    const t = makeApp({ memberChanges: 'approve-first' });
    const admin = await signInAdmin(t);
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
    return { t, admin, bea, lee };
  }
  const selfIn = async (c: Client) => {
    const life = (await c.get('/api/people/bea/life')).body;
    return [...life.entries, ...life.undated].filter((e: { origin: string }) => e.origin === 'self').map((e: { text: string; placeText: string }) => e.text || e.placeText);
  };

  it('decides some entries of a contribution and leaves the rest waiting', async () => {
    const { admin, bea, lee } = await storyWorld();
    const home = (await bea.post('/api/me/story/events', { kind: 'residence', place: 'York', fromYear: 1996 })).body.event;
    const job = (await bea.post('/api/me/story/events', { kind: 'work', date: '1998', text: 'Started at the bindery.' })).body.event;
    const club = (await bea.post('/api/me/story/events', { kind: 'other', date: '2001', text: 'Joined the choir.' })).body.event;
    const queue = (await admin.get('/api/admin/contributions')).body.contributions;
    expect(queue).toHaveLength(1);
    const id = queue[0].id as string;
    expect((await admin.get('/api/admin/notices')).body.notices.filter((n: { refId: string }) => n.refId === id)).toHaveLength(1);
    // refused: an entry of nobody's, an empty choice
    expect((await admin.post(`/api/admin/contributions/${id}/decision`, { decision: 'approve', events: ['nope'] })).body.error).toBe('invalid_input');
    expect((await admin.post(`/api/admin/contributions/${id}/decision`, { decision: 'approve', events: [] })).body.error).toBe('invalid_input');

    // one approved: everyone sees it; the others still wait, and the notice stays while they do
    const one = (await admin.post(`/api/admin/contributions/${id}/decision`, { decision: 'approve', events: [home.id] })).body;
    expect(one).toMatchObject({ id, status: 'approved', events: 1, pictures: 0, remaining: 2 });
    expect(one.decided).not.toBe(id);
    expect(await selfIn(lee)).toEqual(['York']);
    expect((await admin.get('/api/admin/contributions')).body.contributions[0].events.map((e: { id: string }) => e.id).sort()).toEqual([job.id, club.id].sort());
    expect((await admin.get('/api/admin/notices')).body.notices.filter((n: { refId: string }) => n.refId === id)).toHaveLength(1);

    // one declined with a note: its author reads that it was declined, not that it is waiting
    expect((await admin.post(`/api/admin/contributions/${id}/decision`, { decision: 'decline', events: [job.id], note: 'Which bindery?' })).body).toMatchObject({ status: 'declined', events: 1, remaining: 1 });
    const mine = (await bea.get('/api/me/story')).body;
    expect(Object.fromEntries(mine.events.map((e: { id: string; status: string; review: string }) => [e.id, [e.status, e.review]]))).toEqual({ [home.id]: ['approved', 'approved'], [job.id]: ['declined', 'pending'], [club.id]: ['pending', 'pending'] });

    // the last one decided by naming it: nothing remains, so the contribution itself is decided and its notice goes
    expect((await admin.post(`/api/admin/contributions/${id}/decision`, { decision: 'approve', events: [club.id] })).body).toMatchObject({ status: 'approved', remaining: 0, decided: id });
    expect((await admin.get('/api/admin/contributions')).body.contributions).toEqual([]);
    expect((await admin.get('/api/admin/notices')).body.notices.filter((n: { refId: string }) => n.refId === id)).toEqual([]);
    expect((await admin.post(`/api/admin/contributions/${id}/decision`, { decision: 'approve' })).body.error).toBe('already_decided');
    expect((await selfIn(lee)).sort()).toEqual(['Joined the choir.', 'York']);

    // changing the declined entry sends it again: a new contribution, a new notice, and it reads "waiting"
    const again = (await bea.patch(`/api/me/story/events/${job.id}`, { text: 'Started at the Micklegate bindery.' })).body.event;
    expect(again).toMatchObject({ status: 'pending', review: 'pending' });
    const next = (await admin.get('/api/admin/contributions')).body.contributions;
    expect(next).toHaveLength(1);
    // (under a new id: what an administrator has on screen is what they decide)
    expect(again.id).not.toBe(job.id);
    expect(next[0].events.map((e: { id: string }) => e.id)).toEqual([again.id]);
    expect((await admin.get('/api/admin/notices')).body.notices.filter((n: { refId: string }) => n.refId === next[0].id)).toHaveLength(1);
    // the whole of it, as before
    expect((await admin.post(`/api/admin/contributions/${next[0].id}/decision`, { decision: 'approve', events: [again.id] })).body).toMatchObject({ status: 'approved', events: 1, remaining: 0 });
    expect(await selfIn(lee)).toHaveLength(3);
  });

  it('marks what an administrator has hidden in the queue, and lists hidden entries with the reason and the people in a hidden picture', async () => {
    const { admin, bea } = await storyWorld();
    const job = (await bea.post('/api/me/story/events', { kind: 'work', date: '1998', text: 'Started at the bindery.' })).body.event;
    await bea.post('/api/me/story/events', { kind: 'other', date: '2001', text: 'Joined the choir.' });
    expect((await admin.post('/api/admin/hide', { kind: 'event', id: job.id, reason: 'Names an employer who asked not to be.' })).status).toBe(200);
    expect((await admin.post('/api/admin/hide', { kind: 'media', id: 'm-gus', reason: 'Asked by the family.' })).status).toBe(200);
    const queued = (await admin.get('/api/admin/contributions')).body.contributions[0].events;
    expect(queued.map((e: { id: string; hidden?: boolean }) => [e.id === job.id, e.hidden === true])).toEqual(expect.arrayContaining([[true, true], [false, false]]));
    const hidden = (await admin.get('/api/admin/hidden')).body;
    expect(hidden.events).toEqual([expect.objectContaining({ id: job.id, personId: 'bea', name: 'Bea Alder', kind: 'work', text: 'Started at the bindery.', origin: 'self', reason: 'Names an employer who asked not to be.' })]);
    expect(hidden.media).toEqual([expect.objectContaining({ id: 'm-gus', reason: 'Asked by the family.', people: expect.arrayContaining([{ id: 'gus', name: 'Gus Alder' }]) })]);
    // a person's admin answer lists their own pictures, hidden ones marked
    expect((await admin.get('/api/admin/people/gus')).body.media).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'm-gus', hidden: true })]));
    expect((await admin.get('/api/admin/people/ray')).body.media).toEqual([]);
  });
});

describe('suggestions', () => {
  it('lets the sender take back one that is waiting, and nobody else', async () => {
    const { t, admin, lee } = await world();
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    const sent = (await lee.post('/api/suggestions', { kind: 'other', personId: 'gus', summary: 'Gus moved to York in 1978', sources: goodSources })).body.suggestion;
    expect((await bea.post(`/api/suggestions/${sent.id}/withdraw`)).status).toBe(404);
    expect((await lee.post('/api/suggestions/nope/withdraw')).status).toBe(404);
    const back = await lee.post(`/api/suggestions/${sent.id}/withdraw`);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.suggestion).toMatchObject({ id: sent.id, status: 'rejected', note: 'Withdrawn by its sender.' });
    expect((await admin.get('/api/admin/suggestions')).body.suggestions ?? (await admin.get('/api/admin/suggestions')).body).toEqual([]);
    expect((await lee.post(`/api/suggestions/${sent.id}/withdraw`)).body.error).toBe('already_decided');
    expect((await admin.post(`/api/admin/suggestions/${sent.id}/decision`, { decision: 'approve' })).status).toBe(409);

    // a picture tag that is waiting, from the picture
    const asked = await lee.post('/api/media/m-gus/tags', { personId: 'ned', label: 'N. Alder' });
    expect(asked.status).toBe(202);
    expect((await bea.send('DELETE', `/api/media/m-gus/tags/pending/${asked.body.suggestionId}`)).status).toBe(404);
    expect((await lee.send('DELETE', `/api/media/m-gus/tags/pending/${asked.body.suggestionId}`)).body).toEqual({ ok: true });
    expect((await lee.get('/api/media/m-gus')).body.pending).toEqual([]);
    expect((await lee.post('/api/media/m-gus/tags', { personId: 'ned', label: 'N. Alder' })).status).toBe(202);
  });

  it('writes the sources sent with a record as sources of the record, cited by what the approval makes', async () => {
    const { t, admin, lee } = await world();
    // work cites through citations: the source named by number, a known link (the same source), and a new one
    const sources = [{ title: 'Trade directory, 1979', url: 'https://example.org/directory-1979', citation: 'Alder, G., apiarist.' }, { title: 'The census, by another name', url: 'https://example.org/census' }];
    const sent = await lee.post('/api/suggestions', { kind: 'fact', summary: 'Gus kept bees for a living from 1978', sources, fact: { type: 'occupation', person: 'gus', title: 'Beekeeper', from: '1978', src: [1] } });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect((await admin.post(`/api/admin/suggestions/${sent.body.suggestion.id}/decision`, { decision: 'approve' })).status).toBe(200);
    const work = (await t.db.query<{ id: string }>("SELECT id FROM fh.occupation WHERE title = 'Beekeeper'"))[0].id;
    const cited = (await t.db.query<{ source_id: string }>('SELECT source_id FROM fh.citation WHERE occupation_id = $1 ORDER BY position', [work])).map((r) => Number(r.source_id.slice(1)));
    expect(cited.slice(0, 1)).toEqual([1]);
    expect(cited).toContain(2);
    const made = cited.find((n) => n > JOURNEY_SOURCE_BASE) as number;
    expect(made).toBeGreaterThan(JOURNEY_SOURCE_BASE);
    expect(cited).toHaveLength(3);
    expect((await lee.get(`/api/sources/${made}`)).body).toMatchObject({ source: { n: made, title: 'Trade directory, 1979', says: 'Alder, G., apiarist.', from: 'suggestion', checked: 'suggested' }, occupations: [{ id: work, personId: 'gus', title: 'Beekeeper' }] });
    const entry = [...(await lee.get('/api/people/gus/life')).body.entries, ...(await lee.get('/api/people/gus/life')).body.undated].find((e: { type: string }) => e.type === 'occupation');
    expect(entry.sources).toEqual(cited);
    // the new source was written with the record, in one change, and is undone like any other
    expect((await admin.get(`/api/admin/changes?table=source&row=s${made}`)).body.changes[0]).toMatchObject({ action: 'create', suggestionId: sent.body.suggestion.id });

    // a name carries one source and a list of further ones: the proposal's sources fill them
    const named = await lee.post('/api/suggestions', { kind: 'fact', summary: 'Ada was written Adah in the register', sources: [{ title: 'Trade directory, 1979', url: 'https://example.org/directory-1979' }, { title: 'A second register', citation: 'Vol. 3, p. 12.' }], fact: { type: 'name', person: 'ada', kind: 'spelling', full: 'Adah Odell' } });
    expect(named.status, JSON.stringify(named.body)).toBe(200);
    expect((await admin.post(`/api/admin/suggestions/${named.body.suggestion.id}/decision`, { decision: 'approve' })).status).toBe(200);
    const name = (await t.db.query<{ source_id: string; other_source_ids: string[] | null }>("SELECT source_id, other_source_ids FROM fh.person_name WHERE full_text = 'Adah Odell'"))[0];
    expect(name.source_id).toBe(`s${made}`);
    expect(name.other_source_ids).toHaveLength(1);
    expect(Number(name.other_source_ids![0].slice(1))).toBeGreaterThan(made);
  });

  it('needs nobody else to consent to what a member says of their own journey', async () => {
    const { t } = await world();
    // fay is off the direct line, in a branch that is closed
    const fay = await signUpRelative(t, await inviteFor(t, 'fay'), 'fay@family.test', 'Fay', 'Alder');
    const journey = { title: 'Fay moves to York', kind: 'relocation', from: 'Leeds, England', to: 'York, England', depart: '1990', people: ['fay'] };
    const own = await fay.post('/api/suggestions', { kind: 'journey', summary: 'I moved to York in 1990', sources: goodSources, journey });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    // somebody else of that branch is another matter
    const other = await fay.post('/api/suggestions', { kind: 'journey', summary: 'We moved', sources: goodSources, journey: { ...journey, title: 'Fay and Hal move', people: ['fay', 'hal'] } });
    expect([other.status, other.body.error]).toEqual([403, 'branch_closed']);
  });

  it('lets a member whose branch is closed send anything about their own entry, and nothing about anyone else of it', async () => {
    const { t, lee } = await world();
    // fay is off the direct line, in a branch that is closed (nobody in it has switched research on)
    const fay = await signUpRelative(t, await inviteFor(t, 'fay'), 'fay@family.test', 'Fay', 'Alder');
    expect((await fay.get('/api/research/scope?personId=fay')).body.open).toBe(false);
    const fact = { type: 'occupation', person: 'fay', title: 'Teacher', from: '1992' };
    const own: Record<string, unknown>[] = [
      { kind: 'fact', personId: 'fay', summary: 'I taught from 1992', sources: goodSources, fact },
      { kind: 'fact', summary: 'I taught from 1992, without an anchor', sources: goodSources, fact },
      { kind: 'addition', personId: 'fay', summary: 'My middle name', details: 'It is Joan.', sources: goodSources },
      { kind: 'story', personId: 'fay', summary: 'A story of mine', details: 'About the move.', sources: goodSources },
    ];
    for (const body of own) {
      const r = await fay.post('/api/suggestions', body);
      expect(r.status, `${body.summary}: ${JSON.stringify(r.body)}`).toBe(200);
    }
    // the rule stands for everybody else of the branch, whoever sends it, and for a fact that also names someone else
    const others: Record<string, unknown>[] = [
      { kind: 'fact', personId: 'hal', summary: 'Hal taught', sources: goodSources, fact: { ...fact, person: 'hal' } },
      { kind: 'addition', personId: 'hal', summary: 'Hal\'s middle name', details: 'x', sources: goodSources },
      { kind: 'fact', personId: 'fay', summary: 'Hal witnessed for me', sources: goodSources, fact: { type: 'association', person: 'fay', other: 'hal', kind: 'witness' } },
    ];
    for (const body of others) {
      const r = await fay.post('/api/suggestions', body);
      expect([r.status, r.body.error], String(body.summary)).toEqual([403, 'branch_closed']);
    }
    // and another member may not send about fay: her own exception is hers alone
    const r = await lee.post('/api/suggestions', own[2]);
    expect([r.status, r.body.error]).toEqual([403, 'branch_closed']);
  });
});

describe('reading the record', () => {
  it('gives one source by its number, with everything that rests on it', async () => {
    const { t, admin, lee } = await world();
    expect((await admin.patch('/api/admin/sources/2', { heldBy: 'County record office', reference: 'RG 9/3321, f. 14' })).status).toBe(200);
    const link = (await t.db.query<{ child_id: string; parent_id: string }>('SELECT child_id, parent_id FROM fh.parent_link LIMIT 1'))[0];
    expect((await admin.post('/api/admin/citations', { source: 2, childId: link.child_id, parentId: link.parent_id })).status).toBe(200);
    const got = await lee.get('/api/sources/2');
    expect(got.status).toBe(200);
    expect(got.body.source).toMatchObject({ n: 2, title: 'Census return', heldBy: 'County record office', reference: 'RG 9/3321, f. 14' });
    expect(got.body.citedCount).toBe(got.body.citedBy.length);
    expect(got.body.citedBy.length).toBeGreaterThan(0);
    expect(got.body.links).toEqual([{ childId: link.child_id, parentId: link.parent_id }]);
    expect(got.body.journeys.sort()).toEqual(['alder-crossing', 'ned-to-york']);
    expect(got.body.occupations).toMatchObject([{ personId: 'ned', title: 'Weaver' }]);
    expect(got.body.alternates).toBe(1);
    // the list carries the holder and the reference too
    const listed = (await lee.get('/api/sources')).body;
    expect((Array.isArray(listed) ? listed : listed.sources).find((s: { n: number }) => s.n === 2)).toMatchObject({ heldBy: 'County record office', reference: 'RG 9/3321, f. 14' });
    for (const bad of ['0', '99999', 'abc', '2x']) expect((await lee.get(`/api/sources/${bad}`)).status, bad).toBe(404);
    expect((await new Client(t.app).get('/api/sources/2')).status).toBe(401);
  });

  it('gives every dated home at once, at town level', async () => {
    const { admin, lee } = await world();
    await admin.patch('/api/admin/people/gus', { fields: { lived: 'Leeds, England (1950–1971) → York, England (1978)' } });
    const got = await lee.get('/api/places/homes');
    expect(got.status).toBe(200);
    expect(got.body.homes.gus).toEqual([expect.objectContaining({ year: 1950, place: 'Leeds, England', cc: expect.any(String), rg: expect.any(String) }), expect.objectContaining({ year: 1978, place: 'York, England' })]);
    for (const list of Object.values(got.body.homes) as { year: number; endYear: number | null; place: string }[][]) for (const h of list) expect(Object.keys(h).sort()).toEqual(['basis', 'cc', 'endYear', 'lat', 'lon', 'place', 'rg', 'year']);
    expect(got.body.homes.gus.map((h: { basis: string }) => h.basis)).toEqual(['home', 'home']);
    expect(got.body.homes.hal).toBeUndefined();
    // a census that counted someone somewhere says where they were living that year; one that was rejected says nothing
    await admin.post('/api/admin/facts/milestone', { fact: { person: 'ned', kind: 'census', title: '1921 census', date: '1921', place: 'Leeds, England', grade: 'confirmed', src: [2] } });
    await admin.post('/api/admin/facts/milestone', { fact: { person: 'ned', kind: 'census', title: 'A census of another Ned', date: '1931', place: 'Hull, England', grade: 'rejected', src: [2] } });
    await admin.post('/api/admin/facts/milestone', { fact: { person: 'ned', kind: 'office', title: 'Churchwarden', date: '1935', place: 'York, England', src: [2] } });
    expect((await lee.get('/api/places/homes')).body.homes.ned).toEqual([expect.objectContaining({ year: 1921, endYear: null, place: 'Leeds, England', basis: 'census' })]);
    expect((await lee.get('/api/times?year=1925')).body.people.find((p: { id: string }) => p.id === 'ned')).toMatchObject({ place: 'Leeds, England', basis: 'home', since: 1921 });
  });

  it('gives two homes of one year in the order the record writes them, a home before a census of its year, the same every time', async () => {
    const { t, lee } = await world();
    // more than ten parts, so that an order by id ("gus:r10" before "gus:r2") would show
    const towns = ['Carrow', 'Abbey', 'Bale', 'Dunmore', 'Esk', 'Fallow', 'Garth', 'Hale', 'Ings', 'Jarrow', 'Kell', 'Lund'];
    const base = fullRaw();
    const raw = {
      ...base,
      people: base.people.map((p) => (p.id === 'gus' ? { ...p, lived: towns.map((n) => `${n}, England (1950)`).join('; ') } : p)),
      structured: { ...structured(), milestones: [{ person_id: 'gus', kind: 'census', title: '1950 census', date: '1950', place: 'Abbey, England', grade: 'confirmed', src: [2] }] },
    };
    await reimport(t, raw);
    const read = async () => ((await lee.get('/api/places/homes')).body.homes.gus as { place: string; basis: string }[]).map((h) => `${h.place}:${h.basis}`);
    const first = await read();
    expect(first).toEqual(towns.flatMap((n, i) => (i === 0 ? [`${n}, England:home`, 'Abbey, England:census'] : [`${n}, England:home`])));
    t.app.deps.tree.invalidate();
    expect(await read()).toEqual(first);
  });

  it('puts right the names of places a database held from before the place-name rule was tidied', async () => {
    const { t, lee } = await world();
    const leeds = (await t.db.query<{ id: string }>("SELECT id FROM fh.place WHERE name = 'Leeds, England'"))[0].id;
    await t.db.execute("UPDATE fh.place SET name = 'Leeds , England' WHERE id = $1", [leeds]);
    await t.db.execute("INSERT INTO fh.place (id, name, normalised_name) VALUES ('pl-test-dc', 'Washington, D.C', 'washington d c')");
    await reimport(t, fullRaw());
    expect((await t.db.query<{ id: string; name: string }>("SELECT id, name FROM fh.place WHERE id IN ($1, 'pl-test-dc') ORDER BY id", [leeds])).map((r) => r.name).sort()).toEqual(['Leeds, England', 'Washington, D.C.']);
    expect((await lee.get('/api/journeys/alder-crossing')).status).toBe(200);
    expect((await lee.get('/api/journeys/eve-north')).body.to).toMatchObject({ name: 'Leeds, England' });
    // and a second import has nothing more to put right
    expect((await importWorkspace(t.db, fullRaw(), { nowMs: t.now(), dryRun: true })).placesTidied).toBe(0);
  });

  it('fills in what the record keeps beside a rival value, orders battles by date, and finds the enslaved by anyone tied to the record', async () => {
    const { lee } = await world({ conflicts: true });
    expect((await lee.get('/api/people/gus')).body.alternates).toMatchObject([{ field: 'birth_place', preferred: 'Leeds, England', value: 'York, England' }]);
    const service = [...(await lee.get('/api/people/sam/life')).body.entries].find((e: { type: string }) => e.type === 'service');
    expect(service.service.battles.map((b: { name: string }) => b.name)).toEqual(['Battle of Shiloh', 'Spring fight', 'Late fight', 'A skirmish nobody dated']);
    expect((await lee.get('/api/conflicts/american-civil-war')).body.battles.map((b: { name: string }) => b.name)).toEqual(['Battle of Shiloh', 'Spring fight', 'Late fight', 'A skirmish nobody dated']);
    const of = async (q: string) => (await lee.get(`/api/enslaved?${q}`)).body.records.map((r: { name: string }) => r.name).sort();
    expect(await of('holder=abe')).toEqual(['Hannah']);
    expect(await of('person=sam')).toEqual(['Hannah']);
    expect(await of('person=zed')).toEqual(['Tom']);
    expect((await lee.get('/api/enslaved?person=nobody')).status).toBe(404);
  });

  it('gives the marriage as the record words it with a partner, and a journey\'s companions by id', async () => {
    const { lee } = await world();
    const links = (await lee.get('/api/people/gus/links')).body;
    expect(links.partners[0]).toMatchObject({ id: 'ivy', written: expect.any(String) });
    const life = (await lee.get('/api/people/abe/life')).body;
    const crossing = life.entries.find((e: { type: string }) => e.type === 'journey');
    expect(crossing.journey).toMatchObject({ companions: 1, companionIds: ['val'] });
    expect(life.sources[String(JOURNEY_SOURCE_BASE + 1)]).toMatchObject({ title: 'Passenger list of the SS Marlow, 1885', url: 'https://example.org/marlow-1885' });
  });

  it('gives the tags of every picture at once, and where a picture was taken', async () => {
    const { t, admin, lee } = await world();
    const region = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
    expect((await admin.post('/api/media/m-gus/tags', { personId: 'ned', region, label: 'N. Alder', order: 1 })).status).toBe(200);
    expect((await lee.get('/api/media/tags')).body.tags).toEqual({ 'm-gus': [{ personId: 'ned', region, label: 'N. Alder', order: 1 }] });
    await t.db.execute("UPDATE fh.media SET place_text = 'York, England' WHERE id = 'm-gus'");
    await t.db.execute('UPDATE fh.tree_version SET version = version + 1 WHERE id = 1');
    expect((await lee.get('/api/media')).body.find((m: { id: string }) => m.id === 'm-gus')).toMatchObject({ place: 'York, England' });
    // taking a tag away may say why; the reason is kept with the change
    expect((await admin.send('DELETE', '/api/media/m-gus/tags/ned?reason=Not%20him')).status).toBe(200);
    expect((await t.db.query<{ reason: string }>("SELECT reason FROM fh.change_log WHERE table_name = 'media_person' AND action = 'delete' ORDER BY id DESC LIMIT 1"))[0]?.reason ?? (await t.db.query<{ reason: string }>("SELECT reason FROM fh.change_log WHERE table_name = 'media_person' ORDER BY id DESC LIMIT 1"))[0].reason).toBe('Not him');
  });
});

describe('chapters', () => {
  const ctx = { hasPerson: (id: string) => ['gus', 'ned'].includes(id), hasMedia: () => true, hasVisit: () => true, hasSource: (n: number) => n === 2, hasJourney: (id: string) => id === 'alder-crossing' };

  it('takes a journey card and people on a dated line', () => {
    const words = { type: 'text', text: 'They left in the spring.' };
    const body = validateStoryBlocks([words, { type: 'journey', id: 'alder-crossing', note: 'Three weeks at sea.' }, { type: 'timeline', items: [{ date: '1885', text: 'They sailed.', src: [2], people: ['gus', 'ned', 'gus'] }] }], ctx as never);
    expect(body).toEqual([words, { type: 'journey', id: 'alder-crossing', note: 'Three weeks at sea.' }, { type: 'timeline', items: [{ date: '1885', text: 'They sailed.', src: [2], people: ['gus', 'ned'] }] }]);
    expect(() => validateStoryBlocks([words, { type: 'journey', id: 'no-such-journey' }], ctx as never)).toThrow(/journey in the record/);
    expect(() => validateStoryBlocks([words, { type: 'timeline', items: [{ date: '1885', text: 'x', people: ['stranger'] }] }], ctx as never)).toThrow(/people/);
  });

  it('publishes a chapter with a journey card: the journey lists the chapter, and the chapter comes with its journeys, sources and reading time', async () => {
    const { admin, lee } = await world();
    const story = {
      title: 'How the Alders came over',
      people: ['abe'],
      body: [
        { type: 'text', text: `${'They left in the spring and did not look back. '.repeat(60)}`, src: [2] },
        { type: 'journey', id: 'alder-crossing', note: 'Three weeks at sea.' },
        { type: 'timeline', items: [{ date: '1885', text: 'They sailed.', src: [5], people: ['val'] }] },
        { type: 'map', places: [{ name: 'Liverpool, England', cc: 'GB' }, { name: 'Philadelphia, Pennsylvania', cc: 'US', rg: 'PA' }] },
      ],
    };
    const sent = await lee.post('/api/suggestions', { kind: 'story', summary: 'A chapter about the crossing', sources: goodSources, story });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    // an administrator may change the draft before it is published
    const ok = await admin.post(`/api/admin/suggestions/${sent.body.suggestion.id}/decision`, { decision: 'approve', story: { ...story, dek: 'Edited before publishing.' } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const slug = 'how-the-alders-came-over';
    const chapter = (await lee.get(`/api/stories/${slug}`)).body;
    expect(chapter).toMatchObject({ dek: 'Edited before publishing.', minutes: 3, refs: { journeys: { 'alder-crossing': { id: 'alder-crossing', title: 'The Alders cross to Philadelphia' } }, sources: { 2: { n: 2, title: 'Census return' }, 5: { n: 5 } } } });
    expect(chapter.mentioned).toContain('val');
    expect((await lee.get('/api/journeys/alder-crossing')).body.chapters.map((c: { slug: string }) => c.slug)).toContain(slug);
    const listed = (await lee.get('/api/stories')).body.find((s: { slug: string }) => s.slug === slug);
    // a map is a list of places in the document: words, not places of the record
    expect(listed).toMatchObject({ minutes: 3, places: [] });
    expect(chapter.markdown).toContain('- Liverpool, England\n- Philadelphia, Pennsylvania');
    expect(listed.body).toBeUndefined();
  });
});

describe('an administrator edits the record', () => {
  it('previews a merge exactly and changes nothing', async () => {
    const { t, admin } = await world();
    const made = (await admin.post('/api/admin/people', { person: { name: 'Gus Alder', sex: 'M', born: { d: '1950' } }, reason: 'A second row for the same man' })).body.person;
    const snapshot = async () => [await count(t, 'person'), await count(t, 'change_log'), await count(t, "media_person WHERE person_id = 'gus'")];
    const before = await snapshot();
    const preview = await admin.post('/api/admin/people/gus/merge', { into: made.id, dryRun: true });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.merged).toMatchObject({ into: made.id, removed: 'gus', dryRun: true, person: { id: made.id, name: 'Gus Alder' } });
    expect(Object.values(preview.body.merged.moved as Record<string, number>).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    expect(await snapshot()).toEqual(before);
    expect((await admin.get('/api/admin/people/gus')).status).toBe(200);
    // the real thing needs its reason, and moves what the preview said
    expect((await admin.post('/api/admin/people/gus/merge', { into: made.id })).body.error).toBe('reason_required');
    expect((await admin.post('/api/admin/people/gus/merge', { into: 'nobody', dryRun: true })).status).toBe(404);
    const real = await admin.post('/api/admin/people/gus/merge', { into: made.id, reason: 'The same man twice' });
    expect(real.body.merged.moved).toEqual(preview.body.merged.moved);
    expect(real.body.merged.dryRun).toBeUndefined();
    expect((await admin.get('/api/admin/people/gus')).status).toBe(404);
  });

  it('clears one part of a birth, death or burial and answers with the name parts', async () => {
    const { admin, lee } = await world();
    const cleared = await admin.patch('/api/admin/people/gus', { fields: { born: { p: null }, buried: { p: 'York Cemetery', u: 'https://example.org/grave/1' } }, reason: 'The place was a guess' });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect(cleared.body.person.born).toEqual({ d: '3 May 1950' });
    expect(cleared.body.names).toEqual(Object.fromEntries(['given', 'middle', 'surname', 'birthMiddle', 'birthSurname'].map((k) => [k, expect.any(String)])));
    expect((await lee.get('/api/people/gus')).body.person.born).toEqual({ d: '3 May 1950' });
    expect((await admin.patch('/api/admin/people/gus', { fields: { buried: { u: null } } })).body.person.buried).toEqual({ p: 'York Cemetery' });
    // the last part gone: the field is gone
    expect((await admin.patch('/api/admin/people/gus', { fields: { buried: { p: '' } } })).body.person.buried).toBeUndefined();
    expect((await admin.patch('/api/admin/people/gus', { names: { given: 'Augustus' } })).body.names).toMatchObject({ given: 'Augustus' });
  });

  it('keeps the reason a link was removed for, and puts its citations back when the removal is undone', async () => {
    const { t, admin } = await world();
    const link = (await t.db.query<{ child_id: string; parent_id: string }>("SELECT child_id, parent_id FROM fh.parent_link WHERE child_id = 'gus' LIMIT 1"))[0];
    await admin.post('/api/admin/citations', { source: 2, childId: link.child_id, parentId: link.parent_id, note: 'Named as son.' });
    await admin.post('/api/admin/citations', { source: 5, childId: link.child_id, parentId: link.parent_id });
    const cites = () => t.db.query('SELECT source_id, note FROM fh.citation WHERE child_id = $1 AND parent_id = $2 ORDER BY source_id', [link.child_id, link.parent_id]);
    const had = await cites();
    expect(had).toHaveLength(2);
    expect((await admin.send('DELETE', `/api/admin/links/${link.child_id}/${link.parent_id}?reason=Wrong%20father`)).status).toBe(200);
    expect(await cites()).toEqual([]);
    const change = (await admin.get(`/api/admin/changes?table=parent_link&row=${link.child_id}|${link.parent_id}`)).body.changes[0];
    expect(change).toMatchObject({ action: 'delete', reason: 'Wrong father', canUndo: true });
    const undone = await admin.post(`/api/admin/changes/${change.id}/undo`, { reason: 'It was right after all' });
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    expect(await cites()).toEqual(had);
    expect((await admin.get(`/api/admin/changes?table=parent_link&row=${link.child_id}|${link.parent_id}`)).body.changes[0]).toMatchObject({ action: 'undo', reason: 'It was right after all' });
    // a citation and a partnership take a reason the same way (as a body, here)
    const one = (await t.db.query<{ id: string }>('SELECT id FROM fh.citation WHERE child_id = $1 AND parent_id = $2 LIMIT 1', [link.child_id, link.parent_id]))[0].id;
    expect((await admin.send('DELETE', `/api/admin/citations/${one}`, { reason: 'Cited twice' })).status).toBe(200);
    expect((await t.db.query<{ reason: string }>("SELECT reason FROM fh.change_log WHERE table_name = 'citation' AND row_id = $1 AND action = 'delete'", [one]))[0].reason).toBe('Cited twice');
  });

  it('does not offer to undo what the import wrote', async () => {
    const { t, admin } = await world();
    const raw = fullRaw();
    raw.people = raw.people.map((p) => (p.id === 'ray' ? { ...p, name: 'Raymond Alder' } : p));
    await reimport(t, raw);
    const change = (await admin.get('/api/admin/changes?table=person&row=ray')).body.changes[0];
    expect(change).toMatchObject({ actor: 'import', canUndo: false });
    expect((await admin.post(`/api/admin/changes/${change.id}/undo`, {})).body.error).toBe('not_undoable');
    expect((await admin.get('/api/admin/people/ray')).body.person.name).toBe('Raymond Alder');
  });

  it('puts the pages of a source in order with one request', async () => {
    const { t, admin } = await world();
    const ids: string[] = [];
    for (const name of ['one.jpg', 'two.jpg', 'three.jpg']) {
      const uploadId = await uploadFile(t, admin, { name });
      const sent = await admin.post('/api/suggestions', { kind: 'other', personId: 'gus', summary: `A scan (${name})`, sources: goodSources, attachments: [uploadId] });
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      expect((await admin.post(`/api/admin/suggestions/${sent.body.suggestion.id}/decision`, { decision: 'approve' })).status).toBe(200);
      const file = await admin.post('/api/admin/sources/2/files', { uploadId });
      expect(file.status, JSON.stringify(file.body)).toBe(200);
      ids.push(file.body.file.id);
    }
    const pages = async () => (await t.db.query<{ id: string }>("SELECT id FROM fh.source_file WHERE source_id = 's2' AND role = 'scan' ORDER BY page_number")).map((r) => r.id);
    expect(await pages()).toEqual(ids);
    const order = [ids[2], ids[0], ids[1]];
    expect((await admin.patch('/api/admin/sources/2/files', { order })).body).toEqual({ ok: true, moved: 3 });
    expect(await pages()).toEqual(order);
    expect((await admin.patch('/api/admin/sources/2/files', { order })).body).toEqual({ ok: true, moved: 0 });
    expect((await admin.patch('/api/admin/sources/2/files', { order: [ids[0], 'nope'] })).body.error).toBe('invalid_input');
    expect((await admin.patch('/api/admin/sources/2/files', { order: [ids[0], ids[0]] })).body.error).toBe('invalid_input');
  });
});

describe('the local server keeps attached scans in a folder of its own', () => {
  it('copies an approved upload into the scans folder, serves it from there, and never writes to the archive', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fh-scan-'));
    try {
      const uploads = join(dir, 'uploads');
      const scans = join(uploads, 'archive');
      mkdirSync(join(uploads, 'approved', 'sug1'), { recursive: true });
      writeFileSync(join(uploads, 'approved', 'sug1', 'file1.jpg'), 'scan-bytes');
      const blobs = new FileBlobStore(join(dir, 'data'), '/local-media/', {}, uploads);
      const archive = new FileArchiveStore('/local-archive/', scans);
      await archive.importFrom(blobs, 'uploads/approved/sug1/file1.jpg', 'sources/scan-s2-fabc.jpg');
      expect(readFileSync(join(scans, 'sources', 'scan-s2-fabc.jpg'), 'utf8')).toBe('scan-bytes');
      expect(await archive.head('sources/scan-s2-fabc.jpg')).toEqual({ size: 10 });
      expect(await archive.presign('sources/scan-s2-fabc.jpg', { expiresIn: 60, signingDate: new Date() })).toBe('/local-archive/sources/scan-s2-fabc.jpg');
      // nothing but a scan, nowhere but the scans folder
      await expect(archive.importFrom(blobs, 'uploads/approved/sug1/file1.jpg', 'sources/census.pdf')).rejects.toThrow('AccessDenied');
      await expect(archive.importFrom(blobs, 'uploads/approved/sug1/file1.jpg', 'sources/scan-../../x.jpg')).rejects.toThrow('AccessDenied');
      await expect(archive.importFrom(blobs, 'uploads/approved/sug1/missing.jpg', 'sources/scan-s2-fdef.jpg')).rejects.toThrow('NoSuchKey');
      await expect(archive.remove('sources/census.pdf')).rejects.toThrow('AccessDenied');
      expect(await archive.remove('sources/scan-s2-fabc.jpg')).toBe(1);
      // a store without a scans folder is read-only, as before
      await expect(new FileArchiveStore().importFrom(blobs, 'uploads/approved/sug1/file1.jpg', 'sources/scan-s2-fabc.jpg')).rejects.toThrow('AccessDenied');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('two-factor sign-in on record', () => {
  it('records a factor that was set up in the user pool the first time it is used', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const user = t.auth.seedUser({ email: 'pat@family.test', password: PASSWORD, givenName: 'Pat', familyName: 'Alder', mfa: 'totp' } as never);
    const row = async () => (await admin.get('/api/admin/users')).body.find((u: { sub: string }) => u.sub === user.sub);
    expect(await row()).toMatchObject({ mfa: null, settled: true });
    expect((await signIn(t, new Client(t.app), 'pat@family.test')).status).toBe(200);
    expect(await row()).toMatchObject({ mfa: 'totp', settled: true, setup: expect.any(String) });
  });
});
