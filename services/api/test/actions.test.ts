/**
 * "Help wanted" and attachments through the router on the in-memory implementations: the list and its
 * live state, taking, notes, reports (ordinary suggestions: sources, research scope, admin approval),
 * proposals, the admin's controls, and who may upload and fetch what.
 */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { metadataFound, storedMetadata, stripMetadata } from '../src/core/images';
import { BRANCH_CLOSED_MESSAGE } from '../src/core/research';
import { MAX_UPLOAD_BYTES, UPLOADS_PER_DAY, safeFileName } from '../src/core/uploads';
import type { TestApp } from './fixtures';
import { Client, exifTags, goodSources, makeApp, photo, signInAdmin, signUpRelative, uploadFile } from './fixtures';

interface World {
  t: TestApp;
  admin: Client;
  cora: Client;
  dan: Client;
}

async function world(opts: { extras?: boolean } = {}): Promise<World> {
  const t = makeApp({ extras: opts.extras ?? true });
  const admin = await signInAdmin(t);
  const code = (await admin.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 })).body.invite.code as string;
  const cora = await signUpRelative(t, code, 'cora@family.test', 'Cora', 'Alder');
  const dan = await signUpRelative(t, code, 'dan@family.test', 'Dan', 'Alder');
  return { t, admin, cora, dan };
}

const report = (extra: Record<string, unknown> = {}) => ({ answers: ['John and Mary Alder', '3 May 1850', ''], details: 'The clerk read it over the telephone.', sources: goodSources, ...extra });
/** Size of what the store holds under a key (a picture's clean copy is not the size that was sent). */
const sizeOf = (t: TestApp, key: string) => t.blobs.files.get(key)?.size;
const byId = (list: { id: string }[], id: string) => list.find((a) => a.id === id) as any; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('GET /api/actions', () => {
  it('needs a session, for reading and for every write', async () => {
    const { t } = await world();
    const anon = new Client(t.app);
    expect((await anon.get('/api/actions')).status).toBe(401);
    expect((await anon.get('/api/actions/act-order-cert')).status).toBe(401);
    for (const path of ['/api/actions', '/api/actions/act-order-cert/take', '/api/actions/act-order-cert/release', '/api/actions/act-order-cert/notes', '/api/actions/act-order-cert/report', '/api/uploads']) {
      expect((await anon.post(path, {})).status, path).toBe(401);
    }
    expect((await anon.get('/api/uploads/u1/file')).status).toBe(401);
  });

  it('refuses writes without the CSRF header or from another origin', async () => {
    const { cora } = await world();
    for (const path of ['/api/actions/act-order-cert/take', '/api/actions/act-order-cert/notes', '/api/actions/act-order-cert/report', '/api/actions', '/api/uploads']) {
      expect((await cora.post(path, {}, { csrf: false })).status, path).toBe(403);
      expect((await cora.post(path, {}, { origin: 'https://evil.example' })).status, path).toBe(403);
    }
    expect((await cora.get('/api/actions')).body.actions.every((a: { state: { status: string } }) => a.state.status === 'open')).toBe(true);
  });

  it('lists the built actions in their built order with an open state, people as the record names them', async () => {
    const { cora } = await world();
    const r = await cora.get('/api/actions');
    expect(r.status).toBe(200);
    expect(r.body.updated).toBe('2026-05-01');
    expect(r.body.actions.map((a: { id: string }) => a.id)).toEqual(['act-order-cert', 'act-read-register', 'act-retry-page', 'act-ask-hal', 'act-anyone']);
    const first = r.body.actions[0];
    expect(first.settles).toEqual([{ id: 'gus', name: 'Gus Alder', years: '1950 – 2015', rel: '' }]);
    expect(first.src).toEqual([1]);
    expect(first.state).toEqual({ status: 'open', notes: 0, reports: 0 });
    expect(r.body.resources.map((x: { id: string }) => x.id)).toEqual(['office']);
  });

  it('works on a data build without the list: nothing listed, nothing broken', async () => {
    const { cora } = await world({ extras: false });
    const r = await cora.get('/api/actions');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ updated: '', resources: [], actions: [] });
    expect((await cora.get('/api/actions/act-order-cert')).status).toBe(404);
    expect((await cora.post('/api/actions/act-order-cert/take')).status).toBe(404);
    expect((await cora.get('/api/people/gus')).body.actions).toEqual([]);
  });

  it('gives one action with its resource, notes and reports; 404 for anything else', async () => {
    const { cora } = await world();
    const r = await cora.get('/api/actions/act-order-cert');
    expect(r.status).toBe(200);
    expect(r.body.action.title).toBe('Title of act-order-cert');
    expect(r.body.resource.name).toBe('County record office');
    expect(r.body.notes).toEqual([]);
    expect(r.body.reports).toEqual([]);
    for (const id of ['act-nope', 'proposals%2Fx', '..', 'not%20an%20action%20id']) expect((await cora.get(`/api/actions/${id}`)).status, id).toBe(404);
  });

  it('shows on a profile the open actions that would settle that person', async () => {
    const { cora, admin } = await world();
    const gus = await cora.get('/api/people/gus');
    expect(gus.body.actions.map((a: { id: string }) => a.id)).toEqual(['act-order-cert', 'act-retry-page']);
    expect(gus.body.actions[0]).toEqual({ id: 'act-order-cert', title: 'Title of act-order-cert', kind: 'order-by-post', value: 'decisive', question: 'What act-order-cert would settle', cost: '$25', time: '10 minutes', who: 'anyone', status: 'open' });
    await admin.post('/api/admin/actions/act-order-cert/status', { status: 'done' });
    expect((await cora.get('/api/people/gus')).body.actions.map((a: { id: string }) => a.id)).toEqual(['act-retry-page']);
  });
});

describe('taking an action and leaving notes', () => {
  it('one person holds an action at a time; they or an admin can hand it back', async () => {
    const { cora, dan, admin } = await world();
    const took = await cora.post('/api/actions/act-order-cert/take');
    expect(took.status).toBe(200);
    expect(took.body.action.state).toMatchObject({ status: 'taken', takenBy: { name: 'Cora Alder', mine: true } });
    expect((await cora.post('/api/actions/act-order-cert/take')).status).toBe(200); // again: no harm

    const seen = byId((await dan.get('/api/actions')).body.actions, 'act-order-cert');
    expect(seen.state.takenBy).toEqual({ name: 'Cora Alder', mine: false });
    expect(JSON.stringify(seen)).not.toContain('cora@family.test');
    const second = await dan.post('/api/actions/act-order-cert/take');
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('already_taken');
    expect(second.body.message).toContain('Cora Alder');
    expect((await dan.post('/api/actions/act-order-cert/release')).status).toBe(403);

    expect((await cora.post('/api/actions/act-order-cert/release')).body.action.state.status).toBe('open');
    expect((await dan.post('/api/actions/act-order-cert/take')).body.action.state.takenBy.mine).toBe(true);
    expect((await admin.post('/api/actions/act-order-cert/release')).body.action.state.status).toBe('open');
    expect((await cora.post('/api/actions/act-nope/take')).status).toBe(404);
  });

  it('keeps a thread of notes with names, never emails', async () => {
    const { t, cora, dan } = await world();
    expect((await cora.post('/api/actions/act-order-cert/notes', { text: '   ' })).status).toBe(400);
    expect((await cora.post('/api/actions/act-order-cert/notes', { text: 'x'.repeat(2001) })).status).toBe(400);
    const made = await cora.post('/api/actions/act-order-cert/notes', { text: 'I wrote to the office today.\n\nNo reply yet.' });
    expect(made.status).toBe(200);
    expect(made.body.note).toMatchObject({ text: 'I wrote to the office today.\n\nNo reply yet.', by: 'Cora Alder', mine: true });
    t.advance(60_000);
    await dan.post('/api/actions/act-order-cert/notes', { text: 'They answer faster by telephone.' });
    const d = await dan.get('/api/actions/act-order-cert');
    expect(d.body.notes.map((n: { by: string; mine: boolean }) => [n.by, n.mine])).toEqual([['Cora Alder', false], ['Dan Alder', true]]);
    expect(d.body.action.state.notes).toBe(2);
    expect(JSON.stringify(d.body)).not.toContain('@family.test');
  });

  it('limits notes per person per day', async () => {
    const { t, cora } = await world();
    for (let i = 0; i < 60; i++) expect((await cora.post('/api/actions/act-anyone/notes', { text: `note ${i}` })).status).toBe(200);
    const over = await cora.post('/api/actions/act-anyone/notes', { text: 'one more' });
    expect(over.status).toBe(429);
    t.advance(24 * 3600_000);
    await cora.post('/api/auth/refresh');
    expect((await cora.post('/api/actions/act-anyone/notes', { text: 'the next day' })).status).toBe(200);
  });
});

describe('reporting on an action', () => {
  it('is an ordinary pending suggestion carrying the action and the answers', async () => {
    const { cora, admin } = await world();
    const r = await cora.post('/api/actions/act-order-cert/report', report());
    expect(r.status).toBe(200);
    expect(r.body.suggestion).toMatchObject({
      status: 'pending', kind: 'addition', personId: 'gus', personName: 'Gus Alder', via: 'web', summary: 'Report: Title of act-order-cert', actionId: 'act-order-cert', actionTitle: 'Title of act-order-cert',
      answers: [{ item: 'The names exactly as written', answer: 'John and Mary Alder' }, { item: 'The date', answer: '3 May 1850' }],
    });
    expect(r.body.suggestion.details).toContain('The names exactly as written\n→ John and Mary Alder');
    expect(r.body.suggestion.details).toContain('The clerk read it over the telephone.');
    expect(r.body.suggestion.reportNotes).toBe('The clerk read it over the telephone.');
    expect(r.body.action.state).toMatchObject({ status: 'reported', reports: 1 });
    // it is in the same queue as every other suggestion, and nothing has joined the record
    const queue = (await admin.get('/api/admin/suggestions?status=pending')).body.suggestions;
    expect(queue).toHaveLength(1);
    expect(queue[0].actionId).toBe('act-order-cert');
    expect((await cora.get('/api/suggestions')).body.suggestions[0].actionId).toBe('act-order-cert');
    expect((await cora.get('/api/people/gus')).body.person.overlay).toBeUndefined();
  });

  it('needs sources, exactly like a suggestion', async () => {
    const { cora } = await world();
    for (const sources of [undefined, [], [{ title: 'No link or citation' }], [{ url: 'https://example.org/x' }]]) {
      const r = await cora.post('/api/actions/act-order-cert/report', report({ sources }));
      expect(r.status, JSON.stringify(sources)).toBe(400);
      expect(r.body.error).toBe('invalid_suggestion');
    }
    expect((await cora.get('/api/actions/act-order-cert')).body.action.state).toEqual({ status: 'open', notes: 0, reports: 0 });
  });

  it('needs something to report, and a person the action is about', async () => {
    const { cora } = await world();
    expect((await cora.post('/api/actions/act-order-cert/report', { answers: ['', ' '], sources: goodSources })).body.error).toBe('invalid_report');
    expect((await cora.post('/api/actions/act-order-cert/report', report({ answers: 'all of it' }))).body.error).toBe('invalid_report');
    expect((await cora.post('/api/actions/act-order-cert/report', report({ personId: 'sam' }))).body.error).toBe('invalid_report');
    expect((await cora.post('/api/actions/act-order-cert/report', report({ answers: [], details: 'Nothing was found in the register.' }))).status).toBe(200);
  });

  it('goes through the research-scope gate, with no bypass for an admin', async () => {
    const { cora, admin } = await world();
    for (const c of [cora, admin]) {
      const closed = await c.post('/api/actions/act-ask-hal/report', report());
      expect(closed.status).toBe(403);
      expect(closed.body).toEqual({ error: 'branch_closed', message: BRANCH_CLOSED_MESSAGE });
    }
    expect((await admin.get('/api/admin/suggestions?status=pending')).body.suggestions).toHaveLength(0);
    expect((await cora.get('/api/actions/act-ask-hal')).body.action.state.status).toBe('open');
  });

  it('an action about nobody is reported as a general note', async () => {
    const { cora } = await world();
    const r = await cora.post('/api/actions/act-anyone/report', report());
    expect(r.status).toBe(200);
    expect(r.body.suggestion).toMatchObject({ kind: 'other', personId: null, actionId: 'act-anyone' });
    expect(r.body.suggestion.proposed).toBeUndefined();
  });

  it('shows reports to their author and to admins, and to everyone once approved', async () => {
    const { cora, dan, admin } = await world();
    const sid = (await cora.post('/api/actions/act-order-cert/report', report())).body.suggestion.id as string;
    expect((await cora.get('/api/actions/act-order-cert')).body.reports.map((x: { id: string; mine: boolean }) => [x.id, x.mine])).toEqual([[sid, true]]);
    expect((await dan.get('/api/actions/act-order-cert')).body.reports).toEqual([]);
    const forAdmin = (await admin.get('/api/actions/act-order-cert')).body.reports;
    expect(forAdmin).toHaveLength(1);
    expect(forAdmin[0].by).toBe('Cora Alder');
    expect((await admin.post(`/api/admin/suggestions/${sid}/decision`, { decision: 'approve', note: 'Thank you' })).status).toBe(200);
    const forDan = (await dan.get('/api/actions/act-order-cert')).body.reports;
    expect(forDan).toHaveLength(1);
    expect(forDan[0]).toMatchObject({ status: 'approved', by: 'Cora Alder', mine: false });
    expect(JSON.stringify(forDan)).not.toContain('@family.test');
    // approving a report does not close the action: an admin says when it is done
    expect((await dan.get('/api/actions/act-order-cert')).body.action.state.status).toBe('reported');
  });

  it('is refused once the action is done or set aside', async () => {
    const { cora, admin } = await world();
    await admin.post('/api/admin/actions/act-order-cert/status', { status: 'set aside', note: 'The office burned in 1911.' });
    const r = await cora.post('/api/actions/act-order-cert/report', report());
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('action_closed');
    expect((await cora.post('/api/actions/act-order-cert/take')).status).toBe(409);
  });
});

describe('attachments', () => {
  it('hands out an upload only for JPEG, PNG, TIFF and PDF, up to the size cap', async () => {
    const { cora } = await world();
    const ok = await cora.post('/api/uploads', { name: 'Birth cert (front).JPG', type: 'image/jpeg', size: 345_678 });
    expect(ok.status).toBe(200);
    const up = ok.body.upload;
    expect(up).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, name: 'Birth cert (front).jpg', type: 'image/jpeg', size: 345_678 });
    const url = new URL(up.url);
    expect(url.pathname).toBe(`/uploads/quarantine/${up.id}.jpg`);
    // the type and the exact length are part of what is signed
    expect(url.searchParams.get('content-type')).toBe('image/jpeg');
    expect(url.searchParams.get('content-length')).toBe('345678');
    for (const [body, status, code] of [
      [{ name: 'a.html', type: 'text/html', size: 10 }, 400, 'invalid_upload'],
      [{ name: 'a.svg', type: 'image/svg+xml', size: 10 }, 400, 'invalid_upload'],
      [{ name: 'a.jpg', type: 'image/jpeg', size: 0 }, 400, 'invalid_upload'],
      [{ name: 'a.jpg', type: 'image/jpeg', size: 1.5 }, 400, 'invalid_upload'],
      [{ name: 'a.jpg', type: 'image/jpeg' }, 400, 'invalid_upload'],
      [{ name: 'a.pdf', type: 'application/pdf', size: MAX_UPLOAD_BYTES + 1 }, 413, 'too_large'],
    ] as const) {
      const r = await cora.post('/api/uploads', body);
      expect(r.status, JSON.stringify(body)).toBe(status);
      expect(r.body.error).toBe(code);
    }
    expect((await cora.post('/api/uploads', { name: 'a.pdf', type: 'application/pdf', size: MAX_UPLOAD_BYTES })).status).toBe(200);
    // a scan as an archive hands it out
    const tiff = await cora.post('/api/uploads', { name: 'register page 12.TIFF', type: 'image/tiff', size: 9_000_000 });
    expect(tiff.status).toBe(200);
    expect(tiff.body.upload).toMatchObject({ name: 'register page 12.tif', type: 'image/tiff' });
    expect(new URL(tiff.body.upload.url).pathname).toBe(`/uploads/quarantine/${tiff.body.upload.id}.tif`);
  });

  it('names files safely and keeps the key free of the name', () => {
    expect(safeFileName('../../etc/passwd', 'jpg')).toBe('etc_passwd.jpg');
    expect(safeFileName('scan"; filename="x.html', 'pdf')).toBe('scan_ filename_x.pdf');
    expect(safeFileName('', 'png')).toBe('scan.png');
    expect(safeFileName('photo.html', 'jpg')).toBe('photo.jpg');
    expect(safeFileName(42, 'jpg')).toBe('scan.jpg');
  });

  it('caps uploads per person per day', async () => {
    const { t, cora, dan } = await world();
    for (let i = 0; i < UPLOADS_PER_DAY; i++) expect((await cora.post('/api/uploads', { name: 'a.jpg', type: 'image/jpeg', size: 10 })).status).toBe(200);
    const over = await cora.post('/api/uploads', { name: 'a.jpg', type: 'image/jpeg', size: 10 });
    expect(over.status).toBe(429);
    expect(over.body.error).toBe('too_many_uploads');
    expect((await dan.post('/api/uploads', { name: 'a.jpg', type: 'image/jpeg', size: 10 })).status).toBe(200);
    t.advance(24 * 3600_000);
    await cora.post('/api/auth/refresh');
    expect((await cora.post('/api/uploads', { name: 'a.jpg', type: 'image/jpeg', size: 10 })).status).toBe(200);
  });

  it('attaches the caller\'s own finished uploads to a report, and nothing else', async () => {
    const { t, cora, dan } = await world();
    const mine = await uploadFile(t, cora, { name: 'page 1.jpg' });
    const pdf = await uploadFile(t, cora, { name: 'whole file.pdf', type: 'application/pdf', size: 90_000 });
    const notSent = await uploadFile(t, cora, {}, { send: false });
    const wrongSize = await uploadFile(t, cora, { size: 500 }, { sentSize: 9_000_000 });
    const dans = await uploadFile(t, dan);
    for (const attachments of [[notSent], [wrongSize], [dans], ['u-no-such-upload'], ['../data/people.json'], 'not a list', Array.from({ length: 11 }, () => mine)]) {
      const r = await cora.post('/api/actions/act-order-cert/report', report({ attachments }));
      expect(r.status, JSON.stringify(attachments)).toBe(400);
      expect(r.body.error).toBe('invalid_attachment');
    }
    const r = await cora.post('/api/actions/act-order-cert/report', report({ attachments: [mine, pdf, mine] }));
    expect(r.status).toBe(200);
    expect(r.body.suggestion.attachments).toEqual([
      { id: mine, name: 'page 1.jpg', type: 'image/jpeg', size: sizeOf(t, `uploads/attached/${mine}.jpg`) },
      { id: pdf, name: 'whole file.pdf', type: 'application/pdf', size: 90_000 },
    ]);
    // one upload, one suggestion
    const again = await cora.post('/api/suggestions', { personId: 'gus', kind: 'photo', summary: 'The same scan again', details: 'x', sources: goodSources, attachments: [mine] });
    expect(again.status).toBe(400);
    expect(again.body.error).toBe('invalid_attachment');
  });

  it('are available to ordinary suggestions too, and a refused suggestion leaves the upload free', async () => {
    const { t, cora } = await world();
    const id = await uploadFile(t, cora, { name: 'headstone.png', type: 'image/png', size: 4000 });
    const bad = await cora.post('/api/suggestions', { personId: 'gus', kind: 'photo', summary: 'His headstone', details: 'Photographed in May.', sources: [], attachments: [id] });
    expect(bad.status).toBe(400);
    const good = await cora.post('/api/suggestions', { personId: 'gus', kind: 'photo', summary: 'His headstone', details: 'Photographed in May.', sources: goodSources, attachments: [id] });
    expect(good.status).toBe(200);
    expect(good.body.suggestion.attachments).toEqual([{ id, name: 'headstone.png', type: 'image/png', size: sizeOf(t, `uploads/attached/${id}.png`) }]);
    expect((await cora.get('/api/suggestions')).body.suggestions[0].attachments).toHaveLength(1);
  });

  it('can be fetched only by the uploader and admins, always as a download, until the suggestion is approved', async () => {
    const { t, cora, dan, admin } = await world();
    const id = await uploadFile(t, cora, { name: 'cert "1850".jpg' });
    const sid = (await cora.post('/api/actions/act-order-cert/report', report({ attachments: [id] }))).body.suggestion.id as string;
    expect((await dan.get(`/api/uploads/${id}/file`)).status).toBe(403);
    expect((await dan.get('/api/uploads/u-nope/file')).status).toBe(404);
    for (const c of [cora, admin]) {
      const r = await c.get(`/api/uploads/${id}/file`);
      expect(r.status).toBe(302);
      const url = new URL(r.headers.location);
      // the clean copy: the original left quarantine (every version) when the report was sent
      expect(url.pathname).toBe(`/uploads/attached/${id}.jpg`);
      expect(url.searchParams.get('X-Expires')).toBe('300');
      expect(url.searchParams.get('response-content-disposition')).toBe('attachment; filename="cert _1850.jpg"');
      expect(url.searchParams.get('response-content-type')).toBe('image/jpeg');
      expect(r.headers['cache-control']).toBe('private, no-store');
    }
    // the admin sees the attachment in the review queue
    expect((await admin.get('/api/admin/suggestions?status=pending')).body.suggestions[0].attachments).toEqual([{ id, name: 'cert _1850.jpg', type: 'image/jpeg', size: sizeOf(t, `uploads/attached/${id}.jpg`) }]);
    // approval copies it out of quarantine and opens it to signed-in relatives
    expect((await admin.post(`/api/admin/suggestions/${sid}/decision`, { decision: 'approve' })).status).toBe(200);
    expect(t.blobs.files.has(`uploads/approved/${sid}/${id}.jpg`)).toBe(true);
    const forDan = await dan.get(`/api/uploads/${id}/file`);
    expect(forDan.status).toBe(302);
    expect(new URL(forDan.headers.location).pathname).toBe(`/uploads/approved/${sid}/${id}.jpg`);
    expect(new URL(forDan.headers.location).searchParams.get('response-content-disposition')).toMatch(/^attachment; /);
  });

  it('stay private when the suggestion is rejected', async () => {
    const { t, cora, dan, admin } = await world();
    const id = await uploadFile(t, cora);
    const sid = (await cora.post('/api/actions/act-order-cert/report', report({ attachments: [id] }))).body.suggestion.id as string;
    await admin.post(`/api/admin/suggestions/${sid}/decision`, { decision: 'reject', note: 'Wrong family' });
    expect((await dan.get(`/api/uploads/${id}/file`)).status).toBe(403);
    expect((await cora.get(`/api/uploads/${id}/file`)).status).toBe(302);
    expect([...t.blobs.files.keys()].some((k) => k.startsWith('uploads/approved/'))).toBe(false);
  });
});

describe('attached pictures lose their metadata', () => {
  /** What another member gets when they follow their download link: the object behind it, and what it says it is. */
  async function downloadAs(t: TestApp, c: Client, id: string) {
    const r = await c.get(`/api/uploads/${id}/file`);
    expect(r.status).toBe(302);
    const url = new URL(r.headers.location);
    const key = url.pathname.slice(1);
    return { key, type: url.searchParams.get('response-content-type'), bytes: Buffer.from(await t.blobs.getBytes(key)) };
  }

  it('a phone photograph with a GPS position reaches other members with no EXIF at all, upright and at its size', async () => {
    const { t, cora, dan, admin } = await world();
    // 60×40 stored sideways (orientation 6: turn 90° clockwise to view), with camera, time and position
    const sent = await photo({ width: 60, height: 40, orientation: 6 });
    const before = await sharp(sent).metadata();
    expect(before.orientation).toBe(6);
    expect(exifTags(before.exif).gps).toBe(true);
    const id = await uploadFile(t, cora, { name: 'kitchen table.jpg', bytes: sent });
    const quarantined = `uploads/quarantine/${id}.jpg`;
    const sid = (await cora.post('/api/actions/act-order-cert/report', report({ attachments: [id] }))).body.suggestion.id as string;
    // the original is gone, every version of it, the moment the report exists
    expect(t.blobs.files.has(quarantined)).toBe(false);
    expect(t.blobs.removals).toContainEqual({ key: quarantined, versions: 1 });
    expect([...t.blobs.files.keys()].filter((k) => k.startsWith('uploads/'))).toEqual([`uploads/attached/${id}.jpg`]);
    // the uploader and admins already get only the clean copy
    for (const c of [cora, admin]) expect((await downloadAs(t, c, id)).key).toBe(`uploads/attached/${id}.jpg`);
    expect((await admin.post(`/api/admin/suggestions/${sid}/decision`, { decision: 'approve' })).status).toBe(200);

    const got = await downloadAs(t, dan, id);
    expect(got.key).toBe(`uploads/approved/${sid}/${id}.jpg`);
    expect(got.type).toBe('image/jpeg');
    const after = await sharp(got.bytes).metadata();
    expect(after.format).toBe('jpeg');
    expect(after.exif).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.iptc).toBeUndefined();
    expect(after.orientation).toBeUndefined();
    // no APP1 segment of any kind, and none of what the camera wrote
    expect(got.bytes.includes(Buffer.from('Exif\0\0'))).toBe(false);
    expect(got.bytes.includes(Buffer.from('TestPhone'))).toBe(false);
    expect(got.bytes.includes(Buffer.from('2026:05:01'))).toBe(false);
    // turned upright into its pixels: 40 wide, 60 high, nothing scaled
    expect([after.width, after.height]).toEqual([40, 60]);
    // the black quarter was top-left as stored; after the turn it is top-right
    const { data, info } = await sharp(got.bytes).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => data[(y * info.width + x) * info.channels];
    expect(at(info.width - 5, 5)).toBeLessThan(60);
    expect(at(5, 5)).toBeGreaterThan(200);
  });

  it('PNG and TIFF stay PNG and TIFF, without their metadata and at their size', async () => {
    const { t, cora, dan, admin } = await world();
    const png = await uploadFile(t, cora, { name: 'headstone.png', type: 'image/png' });
    const tif = await uploadFile(t, cora, { name: 'register.tif', type: 'image/tiff' });
    const sid = (await cora.post('/api/actions/act-order-cert/report', report({ attachments: [png, tif] }))).body.suggestion.id as string;
    await admin.post(`/api/admin/suggestions/${sid}/decision`, { decision: 'approve' });
    for (const [id, format, type] of [[png, 'png', 'image/png'], [tif, 'tiff', 'image/tiff']] as const) {
      const got = await downloadAs(t, dan, id);
      expect(got.type).toBe(type);
      const m = await sharp(got.bytes).metadata();
      expect(m.format).toBe(format);
      expect([m.width, m.height]).toEqual([48, 32]);
      expect(m.exif).toBeUndefined();
      expect(m.xmp).toBeUndefined();
      expect(got.bytes.includes(Buffer.from('TestPhone'))).toBe(false);
      expect(await storedMetadata(got.bytes), type).toEqual([]);
    }
  });

  it('finds the camera, GPS and text tags of a TIFF from its directories', async () => {
    // a TIFF as a scanner or camera writes it: Make, Software and a GPS directory pointer in IFD0
    const plain = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#888' } }).tiff().toBuffer();
    expect(await storedMetadata(plain)).toEqual([]);
    const tagged = Buffer.from(plain);
    const ifd = tagged.readUInt32LE(4);
    // rename three of its structural tags in place (the values do not matter for the check)
    const n = tagged.readUInt16LE(ifd);
    const ids = Array.from({ length: n }, (_, i) => tagged.readUInt16LE(ifd + 2 + i * 12));
    const at = (tag: number) => ifd + 2 + ids.indexOf(tag) * 12;
    tagged.writeUInt16LE(0x010f, at(0x0128)); // ResolutionUnit → Make
    tagged.writeUInt16LE(0x8825, at(0x011c)); // PlanarConfiguration → GPS
    expect(await storedMetadata(tagged)).toEqual(expect.arrayContaining(['GPS', 'Make']));
  });

  it('a picture that cannot be rewritten is never attached, never kept, and the sender is told why', async () => {
    const { t, cora, dan, admin } = await world();
    const broken = Buffer.concat([(await photo()).subarray(0, 300), Buffer.alloc(200, 7)]);
    const bad = await uploadFile(t, cora, { name: 'blurry.jpg', bytes: broken });
    const good = await uploadFile(t, cora, { name: 'page 1.jpg' });
    const r = await cora.post('/api/actions/act-order-cert/report', report({ attachments: [good, bad] }));
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('invalid_attachment');
    expect(r.body.message).toContain('“blurry.jpg” could not be read as a picture, so nothing was sent');
    // nothing was sent, and nothing of the broken file is left anywhere
    expect((await cora.get('/api/suggestions')).body.suggestions).toEqual([]);
    expect([...t.blobs.files.keys()].some((k) => k.includes(bad))).toBe(false);
    expect(await t.db.query('SELECT 1 FROM fh.attachment WHERE id = $1', [bad])).toEqual([]);
    for (const c of [cora, dan, admin]) expect((await c.get(`/api/uploads/${bad}/file`)).status).toBe(404);
    // the good picture is still the sender's to attach (its clean copy is ready)
    const again = await cora.post('/api/actions/act-order-cert/report', report({ attachments: [good] }));
    expect(again.status).toBe(200);
    expect(again.body.suggestion.attachments.map((a: { id: string }) => a.id)).toEqual([good]);
  });

  it('a picture still in quarantine at approval is rewritten then, or stays private when it cannot be', async () => {
    const { t, cora, dan, admin } = await world();
    const ok = await uploadFile(t, cora, { name: 'old ok.jpg' });
    const broken = await uploadFile(t, cora, { name: 'old broken.jpg' });
    const sid = (await cora.post('/api/actions/act-order-cert/report', report({ attachments: [ok, broken] }))).body.suggestion.id as string;
    // as a suggestion sent before pictures were rewritten left them: the original, in quarantine
    for (const id of [ok, broken]) {
      const key = `uploads/quarantine/${id}.jpg`;
      const bytes = id === ok ? await photo() : Buffer.from('not a picture at all');
      await t.blobs.remove(`uploads/attached/${id}.jpg`);
      await t.blobs.putBytes(key, bytes, 'image/jpeg');
      await t.db.execute('UPDATE fh.attachment SET s3_key = $2, bytes = $3 WHERE id = $1', [id, key, bytes.length]);
    }
    expect((await admin.post(`/api/admin/suggestions/${sid}/decision`, { decision: 'approve' })).status).toBe(200);
    const got = await downloadAs(t, dan, ok);
    expect(got.key).toBe(`uploads/approved/${sid}/${ok}.jpg`);
    expect((await sharp(got.bytes).metadata()).exif).toBeUndefined();
    // the one that could not be rewritten: no approved copy, nothing for other members
    expect([...t.blobs.files.keys()].some((k) => k.startsWith('uploads/approved/') && k.includes(broken))).toBe(false);
    expect((await dan.get(`/api/uploads/${broken}/file`)).status).toBe(403);
    expect(t.log.some((l) => l.event === 'attachment_copy_failed')).toBe(true);
  });

  it('a multi-page TIFF keeps every page; what is not a picture of the announced kind is refused', async () => {
    const page = (c: string) => sharp({ create: { width: 30, height: 20, channels: 3, background: c } }).png().toBuffer();
    const multi = await sharp([await page('#0c0'), await page('#00c')], { join: { animated: true } }).tiff({ compression: 'lzw' }).toBuffer();
    const out = await stripMetadata(multi, 'image/tiff');
    expect([out.width, out.height, out.pages]).toEqual([30, 20, 2]);
    expect((await sharp(out.data).metadata()).pages).toBe(2);
    await expect(stripMetadata(Buffer.from('%PDF-1.7 not a picture'), 'image/jpeg')).rejects.toMatchObject({ code: 'not_an_image' });
    await expect(stripMetadata(await photo(), 'application/pdf')).rejects.toMatchObject({ code: 'not_an_image' });
    // what the clean-up script looks for: found in what a phone sends, never in what was rewritten,
    // so a second run of scripts/strip-attachment-metadata.ts has nothing to do
    for (const type of ['image/jpeg', 'image/png', 'image/tiff']) {
      const sent = await sharp(await photo({ type, orientation: 6 })).keepMetadata().withIccProfile('p3').toBuffer();
      expect(metadataFound(await sharp(sent).metadata()), type).toEqual(expect.arrayContaining(type === 'image/tiff' ? ['colour profile', 'orientation'] : ['EXIF', 'colour profile', 'orientation']));
      expect(metadataFound(await sharp((await stripMetadata(sent, type)).data).metadata()), type).toEqual([]);
      expect(await storedMetadata((await stripMetadata(sent, type)).data), type).toEqual([]);
    }
    // a PNG sent as .jpg is written as the JPEG it was announced as
    const fixed = await stripMetadata(await photo({ type: 'image/png' }), 'image/jpeg');
    expect((await sharp(fixed.data).metadata()).format).toBe('jpeg');
  });

  it('a PDF is kept exactly as it was sent', async () => {
    const { t, cora, dan, admin } = await world();
    const id = await uploadFile(t, cora, { name: 'whole file.pdf', type: 'application/pdf', size: 90_000 });
    const sid = (await cora.post('/api/actions/act-order-cert/report', report({ attachments: [id] }))).body.suggestion.id as string;
    expect(t.blobs.files.has(`uploads/quarantine/${id}.pdf`)).toBe(false);
    await admin.post(`/api/admin/suggestions/${sid}/decision`, { decision: 'approve' });
    const r = await dan.get(`/api/uploads/${id}/file`);
    const key = new URL(r.headers.location).pathname.slice(1);
    expect(key).toBe(`uploads/approved/${sid}/${id}.pdf`);
    expect(t.blobs.files.get(key)).toEqual({ size: 90_000, contentType: 'application/pdf' });
    expect(t.log.some((l) => l.event === 'attachment_stripped')).toBe(false);
  });

  it('an abandoned upload goes with its file, and an unattached one is forgotten after two days', async () => {
    const { t, cora } = await world();
    const id = await uploadFile(t, cora, { name: 'never sent.jpg' });
    const key = `uploads/quarantine/${id}.jpg`;
    t.advance(2 * 86400_000 + 1000);
    await cora.post('/api/auth/refresh');
    expect((await cora.get(`/api/uploads/${id}/file`)).status).toBe(404);
    expect(t.blobs.files.has(key)).toBe(true);
    // the next upload clears the row and deletes the file, every version
    await uploadFile(t, cora, { name: 'next.jpg' });
    expect(t.blobs.files.has(key)).toBe(false);
    expect(t.blobs.removals).toContainEqual({ key, versions: 1 });
    expect(await t.db.query('SELECT 1 FROM fh.attachment WHERE id = $1', [id])).toEqual([]);
  });
});

describe('removing for good', () => {
  const stored = (t: Awaited<ReturnType<typeof world>>['t']) => [...t.blobs.files.keys()].filter((k) => k.startsWith('uploads/'));

  it('is for admins only, and needs a reason', async () => {
    const { t, cora, dan, admin } = await world();
    const id = await uploadFile(t, cora);
    const sid = (await cora.post('/api/actions/act-order-cert/report', report({ attachments: [id] }))).body.suggestion.id as string;
    for (const c of [cora, dan]) {
      expect((await c.post(`/api/admin/suggestions/${sid}/remove`, { reason: 'mine' })).status).toBe(403);
      expect((await c.post(`/api/admin/uploads/${id}/remove`, { reason: 'mine' })).status).toBe(403);
      expect((await c.get('/api/admin/audit')).status).toBe(403);
    }
    for (const body of [{}, { reason: '' }, { reason: '   ' }]) {
      const r = await admin.post(`/api/admin/suggestions/${sid}/remove`, body);
      expect(r.status).toBe(400);
      expect(r.body.error).toBe('reason_required');
      expect((await admin.post(`/api/admin/uploads/${id}/remove`, body)).body.error).toBe('reason_required');
    }
    expect((await admin.post('/api/admin/suggestions/nope/remove', { reason: 'x' })).status).toBe(404);
    expect((await admin.post('/api/admin/uploads/u-nope/remove', { reason: 'x' })).status).toBe(404);
    // nothing went
    expect(stored(t)).toEqual([`uploads/attached/${id}.jpg`]);
    expect((await cora.get('/api/suggestions')).body.suggestions).toHaveLength(1);
  });

  it('removes one attached file: the stored object, its item and its place on the suggestion', async () => {
    const { t, cora, admin } = await world();
    const keep = await uploadFile(t, cora, { name: 'page 1.jpg' });
    const drop = await uploadFile(t, cora, { name: 'someone else entirely.jpg' });
    const sid = (await cora.post('/api/actions/act-order-cert/report', report({ attachments: [keep, drop] }))).body.suggestion.id as string;
    const r = await admin.post(`/api/admin/uploads/${drop}/remove`, { reason: 'Shows a living person who did not agree' });
    expect(r.status).toBe(200);
    expect(r.body.removed).toEqual({ id: drop, suggestionId: sid, versions: 1 });
    expect(stored(t)).toEqual([`uploads/attached/${keep}.jpg`]);
    // no link can be signed for it again, for anyone
    for (const c of [cora, admin]) expect((await c.get(`/api/uploads/${drop}/file`)).status).toBe(404);
    expect((await cora.get(`/api/uploads/${keep}/file`)).status).toBe(302);
    const s = (await admin.get('/api/admin/suggestions?status=pending')).body.suggestions[0];
    expect(s.attachments.map((a: { id: string }) => a.id)).toEqual([keep]);
    expect(s.attachmentsRemoved).toBe(1);
    // a second try finds nothing
    expect((await admin.post(`/api/admin/uploads/${drop}/remove`, { reason: 'again' })).status).toBe(404);
  });

  it('removes a suggestion with its files, attached and approved, and leaves an audit entry without the content', async () => {
    const { t, cora, dan, admin } = await world();
    const id = await uploadFile(t, cora, { name: 'private letter.pdf', type: 'application/pdf', size: 50_000 });
    const sid = (await cora.post('/api/actions/act-order-cert/report', report({ attachments: [id] }))).body.suggestion.id as string;
    expect((await admin.post(`/api/admin/suggestions/${sid}/decision`, { decision: 'approve' })).status).toBe(200);
    expect(stored(t).sort()).toEqual([`uploads/approved/${sid}/${id}.pdf`, `uploads/attached/${id}.pdf`]);
    expect((await dan.get(`/api/uploads/${id}/file`)).status).toBe(302);

    const r = await admin.post(`/api/admin/suggestions/${sid}/remove`, { reason: 'Sent by mistake; the sender asked for it to go' });
    expect(r.status).toBe(200);
    expect(r.body.removed).toEqual({ id: sid, attachments: 1, versions: 2, changeKept: false });
    // both stored copies are gone, and so is every way to reach them
    expect(stored(t)).toEqual([]);
    for (const c of [cora, dan, admin]) expect((await c.get(`/api/uploads/${id}/file`)).status).toBe(404);
    // the suggestion is in nobody's list: not the sender's, not the queue, not the action's reports
    expect((await cora.get('/api/suggestions')).body.suggestions).toEqual([]);
    for (const status of ['pending', 'approved', 'rejected']) expect((await admin.get(`/api/admin/suggestions?status=${status}`)).body.suggestions).toEqual([]);
    expect(JSON.stringify((await admin.get('/api/actions/act-order-cert')).body)).not.toContain(sid);
    expect(await t.db.query('SELECT 1 FROM fh.suggestion WHERE id = $1', [sid])).toEqual([]);
    expect(await t.db.query('SELECT 1 FROM fh.attachment WHERE id = $1 OR suggestion_id = $2', [id, sid])).toEqual([]);
    expect(await t.db.query("SELECT 1 FROM fh.suggestion WHERE action_id = 'act-order-cert'")).toEqual([]);
    expect((await admin.post(`/api/admin/suggestions/${sid}/remove`, { reason: 'again' })).status).toBe(404);

    // the audit trail says who, when, what and why, and nothing of what it was
    const audit = (await admin.get('/api/admin/audit')).body.entries.filter((e: { action: string }) => e.action === 'suggestion-removed');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'suggestion-removed', target: sid, reason: 'Sent by mistake; the sender asked for it to go', detail: { status: 'approved', attachments: 1, versions: 2 } });
    expect(audit[0].by).toBeTruthy();
    expect(audit[0].at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(JSON.stringify(audit)).not.toContain('private letter');
  });
});

describe('proposing an action', () => {
  const proposal = (extra: Record<string, unknown> = {}) => ({ title: 'Ask Aunt Bea for the family Bible', kind: 'ask-family', question: 'Whether the Bible lists the children of Ned and Ada.', settles: ['ned', 'ada'], steps: 'Telephone Bea\nAsk for a photograph of the family pages', bring_back: ['A photograph of each page'], cost: 'Free', time: 'An afternoon', who: 'a descendant or next of kin', why: 'She mentioned it at the reunion.', ...extra });

  it('waits for an admin, then joins the list', async () => {
    const { cora, dan, admin } = await world();
    const made = await cora.post('/api/actions', proposal());
    expect(made.status).toBe(200);
    expect(made.body.proposal).toMatchObject({ status: 'pending', why: 'She mentioned it at the reunion.' });
    expect(made.body.proposal.action).toMatchObject({ kind: 'ask-family', value: 'medium', steps: ['Telephone Bea', 'Ask for a photograph of the family pages'], settles: [{ id: 'ned', name: 'Ned Alder', years: '1920 – 1990', rel: '' }, { id: 'ada', name: 'Ada Alder', years: '1922 – 1999', rel: '' }] });
    const pid = made.body.proposal.id as string;
    expect((await dan.get('/api/actions')).body.actions).toHaveLength(5);
    expect((await cora.get('/api/actions/proposals')).body.proposals.map((p: { id: string; status: string }) => [p.id, p.status])).toEqual([[pid, 'pending']]);
    expect((await dan.get('/api/actions/proposals')).body.proposals).toEqual([]);
    // only an admin sees and decides the queue
    expect((await cora.get('/api/admin/actions/proposals')).status).toBe(403);
    expect((await cora.post(`/api/admin/actions/proposals/${pid}/decision`, { decision: 'approve' })).status).toBe(403);
    expect((await admin.get('/api/admin/actions/proposals')).body.proposals).toHaveLength(1);
    const ok = await admin.post(`/api/admin/actions/proposals/${pid}/decision`, { decision: 'approve', note: 'Good idea', action: { value: 'high', cost: 'Free; a telephone call' } });
    expect(ok.status).toBe(200);
    expect(ok.body.proposal.action).toMatchObject({ value: 'high', cost: 'Free; a telephone call', title: 'Ask Aunt Bea for the family Bible' });
    expect((await admin.post(`/api/admin/actions/proposals/${pid}/decision`, { decision: 'decline' })).status).toBe(409);
    const listed = (await dan.get('/api/actions')).body.actions;
    expect(listed).toHaveLength(6);
    // approved as "high", it sits with the other high-value actions, after the built ones
    expect(listed.map((a: { id: string }) => a.id)).toEqual(['act-order-cert', 'act-read-register', 'act-retry-page', `act-m-${pid}`, 'act-ask-hal', 'act-anyone']);
    const added = listed[3];
    expect(added).toMatchObject({ id: `act-m-${pid}`, proposedBy: 'Cora Alder', value: 'high', state: { status: 'open' } });
    expect(JSON.stringify(added)).not.toContain('@family.test');
    // and it behaves like any other action
    expect((await dan.post(`/api/actions/act-m-${pid}/take`)).body.action.state.status).toBe('taken');
    expect((await dan.get('/api/people/ned')).body.actions.map((a: { id: string }) => a.id)).toEqual([`act-m-${pid}`]);
  });

  it('is validated, and a declined one is never listed', async () => {
    const { cora, admin } = await world();
    for (const bad of [proposal({ title: 'x' }), proposal({ kind: 'teleport' }), proposal({ question: '' }), proposal({ settles: ['nobody-here'] }), proposal({ where: { url: 'javascript:alert(1)' } }), proposal({ steps: Array.from({ length: 21 }, (_, i) => `step ${i}`) })]) {
      const r = await cora.post('/api/actions', bad);
      expect([400, 404], JSON.stringify(bad).slice(0, 80)).toContain(r.status);
    }
    const pid = (await cora.post('/api/actions', proposal())).body.proposal.id as string;
    expect((await admin.post(`/api/admin/actions/proposals/${pid}/decision`, { decision: 'decline', note: 'Bea has no Bible' })).body.proposal.status).toBe('declined');
    expect((await cora.get('/api/actions')).body.actions).toHaveLength(5);
    expect((await cora.get('/api/actions/proposals')).body.proposals[0]).toMatchObject({ status: 'declined', note: 'Bea has no Bible' });
    expect((await admin.get('/api/admin/actions/proposals?status=declined')).body.proposals).toHaveLength(1);
    expect((await admin.get('/api/admin/actions/proposals?status=nonsense')).status).toBe(400);
  });

  it('limits how many proposals one person may have waiting', async () => {
    const { cora } = await world();
    for (let i = 0; i < 10; i++) expect((await cora.post('/api/actions', proposal({ title: `Proposal number ${i}` }))).status).toBe(200);
    const over = await cora.post('/api/actions', proposal());
    expect(over.status).toBe(429);
    expect(over.body.error).toBe('too_many_pending');
  });
});

describe('an admin\'s controls', () => {
  it('are for admins only', async () => {
    const { cora } = await world();
    expect((await cora.post('/api/admin/actions/act-order-cert/status', { status: 'done' })).status).toBe(403);
    expect((await cora.patch('/api/admin/actions/act-order-cert', { fields: { title: 'Mine now' } })).status).toBe(403);
  });

  it('mark an action done or set aside, and reopen it', async () => {
    const { cora, admin } = await world();
    await cora.post('/api/actions/act-order-cert/take');
    const done = await admin.post('/api/admin/actions/act-order-cert/status', { status: 'done', note: 'The certificate came and is on the profile.' });
    expect(done.status).toBe(200);
    expect(done.body.action.state).toMatchObject({ status: 'done', statusNote: 'The certificate came and is on the profile.' });
    expect(done.body.action.state.takenBy).toBeUndefined();
    expect((await admin.post('/api/admin/actions/act-order-cert/status', { status: 'open' })).body.action.state.status).toBe('open');
    expect((await admin.post('/api/admin/actions/act-order-cert/status', { status: 'finished' })).status).toBe(400);
    expect((await admin.post('/api/admin/actions/act-nope/status', { status: 'done' })).status).toBe(404);
    // reopening one that has a report waiting goes back to "reported"
    await cora.post('/api/actions/act-read-register/report', report());
    await admin.post('/api/admin/actions/act-read-register/status', { status: 'set aside' });
    expect((await admin.post('/api/admin/actions/act-read-register/status', { status: 'open' })).body.action.state.status).toBe('reported');
  });

  it('reword an action as an overlay on the built text, and can take the edit away again', async () => {
    const { cora, admin } = await world();
    const r = await admin.patch('/api/admin/actions/act-order-cert', { fields: { title: 'Order the long-form certificate', cost: '$32 since January', steps: ['Write to the new address', 'Enclose a cheque'] } });
    expect(r.status).toBe(200);
    const seen = byId((await cora.get('/api/actions')).body.actions, 'act-order-cert');
    expect(seen).toMatchObject({ title: 'Order the long-form certificate', cost: '$32 since January', steps: ['Write to the new address', 'Enclose a cheque'], edited: true, question: 'What act-order-cert would settle' });
    expect(seen.settles).toEqual([{ id: 'gus', name: 'Gus Alder', years: '1950 – 2015', rel: '' }]);
    for (const fields of [{ id: 'act-other' }, { settles: [] }, {}, { kind: 'teleport' }, { title: '<' }]) {
      const bad = await admin.patch('/api/admin/actions/act-order-cert', { fields });
      expect(bad.status, JSON.stringify(fields)).toBe(400);
    }
    expect((await admin.patch('/api/admin/actions/act-order-cert', { fields: null })).body.action.title).toBe('Title of act-order-cert');
  });
});

describe('the snapshot', () => {
  it('ignores a malformed action and people who have left the record', async () => {
    const { cora } = await world();
    const ids = (await cora.get('/api/actions')).body.actions.map((a: { id: string }) => a.id);
    expect(ids).not.toContain('not an action id');
    expect(JSON.stringify((await cora.get('/api/actions')).body)).not.toContain('Gone Alder');
  });
});
