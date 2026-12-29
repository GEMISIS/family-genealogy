/**
 * A member's own story (their homes, events and pictures), the image processing that every
 * uploaded picture goes through, and the administrators' queue for it.
 */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { AVATAR_SIZE, IMAGE_MAX, processImage, squareIn } from '../src/core/images';
import { looksLikeStreetAddress } from '../src/core/story';
import { ImageError } from '../src/ports';
import type { TestApp } from './fixtures';
import { Client, inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

/** A JPEG as a phone writes it: sideways with an orientation tag, EXIF with camera and GPS position. */
async function phonePhoto(width = 3000, height = 2000): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 180, g: 120, b: 60 } } })
    .jpeg()
    .withExif({ IFD0: { Make: 'PhoneCo', Model: 'Phone 12', Software: 'secret-build' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '53/1 48/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '1/1 33/1 0/1' } })
    .withMetadata({ orientation: 6 })
    .toBuffer();
}

/** Asks for an upload and puts the bytes where the presigned PUT would. */
async function upload(t: TestApp, c: Client, bytes: Uint8Array, type = 'image/jpeg', name = 'me.jpg'): Promise<string> {
  const r = await c.post('/api/uploads', { name, type, size: bytes.length });
  if (r.status !== 200) throw new Error(`upload refused: ${r.status}`);
  await t.blobs.putBytes(new URL(r.body.upload.url).pathname.slice(1), bytes, type);
  return r.body.upload.id as string;
}

async function world(mode?: 'approve-first' | 'at-once') {
  const t = makeApp({ memberChanges: mode });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const other = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, other };
}

describe('image processing', () => {
  it('re-encodes: upright, no metadata at all (no camera, no GPS), no larger than it needs to be, with a square portrait', async () => {
    const original = await phonePhoto();
    const before = await sharp(original).metadata();
    expect(before.exif).toBeDefined();
    expect(before.orientation).toBe(6);
    expect(original.toString('latin1')).toContain('PhoneCo');

    const out = await processImage(original);
    const after = await sharp(out.image).metadata();
    expect(after.format).toBe('jpeg');
    expect(after.exif).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.iptc).toBeUndefined();
    expect(after.orientation).toBeUndefined();
    for (const secret of ['PhoneCo', 'Phone 12', 'secret-build', 'GPS']) expect(out.image.toString('latin1'), secret).not.toContain(secret);
    // turned upright by its orientation tag (3000×2000 on its side is 2000×3000), then scaled to fit
    expect([out.width, out.height]).toEqual([IMAGE_MAX * (2 / 3), IMAGE_MAX]);
    const avatar = await sharp(out.avatar).metadata();
    expect([avatar.width, avatar.height, avatar.exif]).toEqual([AVATAR_SIZE, AVATAR_SIZE, undefined]);
    expect(out.crop).toEqual({ x: 0, y: 400, size: 1600 });
    // a small picture is not blown up; a PNG with transparency comes out as a plain JPEG
    const small = await processImage(await sharp({ create: { width: 300, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer(), { x: 50, y: 0, size: 150 });
    expect([small.width, small.height, small.crop]).toEqual([300, 200, { x: 50, y: 0, size: 150 }]);
    expect((await sharp(small.image).metadata()).format).toBe('jpeg');
    expect(squareIn(300, 200, { x: 9999, y: -5, size: 5000 })).toEqual({ x: 100, y: 0, size: 200 });
  });

  it('refuses anything that does not decode as a picture', async () => {
    for (const bytes of [Buffer.from('<html><script>alert(1)</script></html>'), Buffer.from('%PDF-1.7 not a picture'), Buffer.alloc(0), Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('truncated')]), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')]) {
      await expect(processImage(bytes)).rejects.toBeInstanceOf(ImageError);
    }
    // what sharp's build can and cannot read: HEIC (HEVC) from phones is not among the formats
    expect(sharp.format.heif.input.fileSuffix).toEqual(['.avif']);
    expect(sharp.format.jpeg.input.buffer && sharp.format.png.input.buffer && sharp.format.webp.input.buffer).toBe(true);
  });
});

describe("a member's own story", () => {
  it('homes and events go on their own person, marked as their own, and are theirs to change', async () => {
    const { t, bea, other } = await world('approve-first');
    const home = (await bea.post('/api/me/story/events', { kind: 'residence', place: 'Leeds, England', fromYear: 1975, toYear: 1996 })).body.event;
    expect(home).toMatchObject({ kind: 'residence', place: 'Leeds, England', year: 1975, endYear: 1996, review: 'pending' });
    const job = (await bea.post('/api/me/story/events', { kind: 'work', date: 'about 1998', place: 'York', text: 'Started at the bindery.' })).body.event;
    expect(job).toMatchObject({ kind: 'work', date: 'about 1998', year: 1998, text: 'Started at the bindery.' });
    const rows = await t.db.query<Record<string, unknown>>("SELECT person_id, origin, contributed_by, review, place_id FROM fh.event WHERE origin = 'self' ORDER BY year");
    const sub = (await bea.get('/api/me')).body.user.sub;
    expect(rows).toEqual([expect.objectContaining({ person_id: 'bea', origin: 'self', contributed_by: sub, review: 'pending' }), expect.objectContaining({ person_id: 'bea', origin: 'self', contributed_by: sub })]);
    // the town is a shared place row (the one the research already had), without invented coordinates
    expect((await t.db.query("SELECT 1 FROM fh.place WHERE id = $1 AND name = 'Leeds, England' AND latitude IS NULL", [rows[0].place_id])).length).toBe(1);
    // no street addresses: a place is a town
    for (const place of ['12 Mill Street, Leeds', '4b High Road', 'Flat 3, Leeds', 'Apt 12 Leeds', '221 Tanner St, Harwell']) {
      expect(looksLikeStreetAddress(place), place).toBe(true);
      expect((await bea.post('/api/me/story/events', { kind: 'residence', place, fromYear: 2000 })).body.error, place).toBe('street_address');
    }
    for (const place of ['Leeds, England', 'St Albans', 'Saint-Étienne', 'York']) expect(looksLikeStreetAddress(place), place).toBe(false);
    expect((await bea.post('/api/me/story/events', { kind: 'residence', fromYear: 2000 })).status).toBe(400);
    expect((await bea.post('/api/me/story/events', { kind: 'coronation', text: 'x' })).status).toBe(400);
    expect((await bea.post('/api/me/story/events', { kind: 'residence', place: 'York', fromYear: 2001, toYear: 1999 })).status).toBe(400);
    // theirs to change and remove, and nobody else's
    expect((await other.patch(`/api/me/story/events/${job.id}`, { text: 'Hijacked' })).status).toBe(404);
    expect((await other.del(`/api/me/story/events/${job.id}`)).status).toBe(404);
    const changed = (await bea.patch(`/api/me/story/events/${job.id}`, { text: 'Started at the bindery in Micklegate.' })).body.event;
    expect(changed.text).toContain('Micklegate');
    expect((await bea.del(`/api/me/story/events/${home.id}`)).status).toBe(200);
    expect((await bea.get('/api/me/story')).body).toMatchObject({ personId: 'bea', mode: 'approve-first', events: [expect.objectContaining({ id: changed.id })], contribution: { status: 'pending' } });
    // the research's own timeline of the person is untouched by any of it
    expect((await bea.get('/api/people/bea')).body.person.timeline).toEqual([{ d: '1975', t: 'Born in Leeds', s: [1] }]);
  });

  it('approve-first: an entry is seen by its author and the administrators at once, by the rest of the family once approved, in one action', async () => {
    const { t, admin, bea, other } = await world('approve-first');
    await bea.post('/api/me/story/events', { kind: 'residence', place: 'York', fromYear: 1996 });
    await bea.post('/api/me/story/events', { kind: 'work', date: '1998', text: 'Started at the bindery.' });
    const pictureId = (await bea.post('/api/me/story/pictures', { uploadId: await upload(t, bea, await phonePhoto(800, 600)), takenDate: 'about 1999', place: 'York', caption: 'At the bindery', profile: true })).body.picture.id as string;
    const life = async (c: Client) => (await c.get('/api/people/bea/life')).body;
    const selfEntries = (l: { entries: { origin: string }[]; undated: { origin: string }[] }) => [...l.entries, ...l.undated].filter((e) => e.origin === 'self');
    // before approval
    expect(selfEntries(await life(bea)).map((e: any) => [e.kind, e.year, e.pending])).toEqual([['residence', 1996, true], ['work', 1998, true], ['picture', 1999, true]]);
    expect(selfEntries(await life(admin))).toHaveLength(3);
    expect(selfEntries(await life(other))).toEqual([]);
    expect((await other.get('/api/people/bea')).body.person.photo).toBeUndefined();
    expect((await other.get('/api/media')).body.find((m: { id: string }) => m.id === pictureId)).toBeUndefined();
    expect((await other.get(`/api/story/pictures/${pictureId}/file`)).status).toBe(403);
    expect((await bea.get(`/api/story/pictures/${pictureId}/file`)).status).toBe(302);
    expect((await admin.get(`/api/story/pictures/${pictureId}/file?avatar=1`)).status).toBe(302);
    // origins are shown: the person's own dates, the research's lines, their own entries
    expect([...new Set([...(await life(bea)).entries, ...(await life(bea)).undated].map((e: { origin: string }) => e.origin))].sort()).toEqual(['record', 'research', 'self']);

    // one item in the administrators' queue for all of it, and they were told once
    const queue = (await admin.get('/api/admin/contributions')).body.contributions;
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ status: 'pending', personId: 'bea', personName: 'Bea Alder', by: { name: 'Bea Alder' } });
    expect([queue[0].events.length, queue[0].pictures.length]).toEqual([2, 1]);
    expect((await admin.get('/api/admin/notices')).body.notices.filter((n: { type: string }) => n.type === 'contribution')).toHaveLength(1);
    expect((await other.get('/api/admin/contributions')).status).toBe(403);
    expect((await bea.post(`/api/admin/contributions/${queue[0].id}/decision`, { decision: 'approve' })).status).toBe(403);
    expect((await admin.post(`/api/admin/contributions/${queue[0].id}/decision`, { decision: 'maybe' })).status).toBe(400);
    // approving names what was looked at
    expect((await admin.post(`/api/admin/contributions/${queue[0].id}/decision`, { decision: 'approve' })).body.error).toBe('entries_required');
    expect((await admin.post(`/api/admin/contributions/${queue[0].id}/decision`, { decision: 'approve', events: queue[0].events.map((e: { id: string }) => e.id), pictures: [pictureId] })).body).toMatchObject({ status: 'approved', events: 2, pictures: 1 });
    expect((await admin.post(`/api/admin/contributions/${queue[0].id}/decision`, { decision: 'approve' })).body.error).toBe('already_decided');

    // after approval: part of the record for everyone, the portrait included
    expect(selfEntries(await life(other)).map((e: any) => [e.kind, e.year, e.pending])).toEqual([['residence', 1996, undefined], ['work', 1998, undefined], ['picture', 1999, undefined]]);
    const profile = (await other.get('/api/people/bea')).body;
    expect(profile.person.photo).toMatch(/^\/api\/media\/file\/[a-f0-9]+a\.jpg$/);
    expect(profile.media.map((m: { id: string }) => m.id)).toContain(pictureId);
    expect((await other.get(profile.person.photo)).status).toBe(302);
    expect((await other.get(`/api/story/pictures/${pictureId}/file`)).status).toBe(302);
    // what is added next waits again, as a new item
    await bea.post('/api/me/story/events', { kind: 'other', date: '2005', text: 'Moved the hives.' });
    expect(selfEntries(await life(other))).toHaveLength(3);
    expect((await admin.get('/api/admin/contributions')).body.contributions).toHaveLength(1);
    // each entry can still be hidden or removed afterwards
    const eventId = (await t.db.query<{ id: string }>("SELECT id FROM fh.event WHERE origin = 'self' AND kind = 'work'"))[0].id;
    expect((await admin.post('/api/admin/hide', { kind: 'event', id: eventId, reason: 'Checking the date' })).status).toBe(200);
    expect(selfEntries(await life(other)).map((e: any) => e.kind)).toEqual(['residence', 'picture']);
    expect((await admin.post('/api/admin/remove', { kind: 'media', id: pictureId, reason: 'Asked by the member' })).body.removed.versions).toBe(2);
    expect((await other.get('/api/people/bea')).body.person.photo).toBeUndefined();
  });

  it('at once, which is what a site does unless it is set otherwise: shown to everyone, in nobody’s queue, and taken back from the change log', async () => {
    const { admin, bea, other } = await world();
    expect((await bea.get('/api/setup')).body.selfContributions).toBe('publish-then-review');
    expect((await bea.post('/api/me/story/events', { kind: 'work', date: '1998', text: 'Started at the bindery.' })).body.event.review).toBe('approved');
    const seen = async (c: Client) => [...(await c.get('/api/people/bea/life')).body.entries].filter((e: { origin: string }) => e.origin === 'self').length;
    expect(await seen(other)).toBe(1);
    for (const status of ['pending', 'approved']) expect((await admin.get(`/api/admin/contributions?status=${status}`)).body.contributions).toEqual([]);
    const [entry] = (await admin.get('/api/admin/changes?members=1')).body.changes;
    expect(entry).toMatchObject({ table: 'event', action: 'create', member: true, canUndo: true });
    expect((await admin.post(`/api/admin/changes/${entry.id}/undo`, { reason: 'Wrong year, I think.' })).status).toBe(200);
    expect(await seen(other)).toBe(0);
    expect(await seen(bea)).toBe(0);
  });

  it('a picture is re-encoded before it is ever served, the original is deleted, and a non-image is refused and deleted', async () => {
    const { t, bea, other } = await world('approve-first');
    const original = await phonePhoto(1200, 900);
    const id = await upload(t, bea, original);
    const quarantine = [...t.blobs.files.keys()].find((k) => k.startsWith('uploads/quarantine/')) as string;
    const picture = (await bea.post('/api/me/story/pictures', { uploadId: id, caption: 'Me, with <b>bees</b>'.replace(/<[^>]+>/g, ''), people: ['lee', 'bea'], takenDate: '3 May 2001', place: 'Leeds, England' })).body.picture;
    expect(picture).toMatchObject({ width: 900, height: 1200, caption: 'Me, with bees', takenYear: 2001, place: 'Leeds, England', people: ['bea', 'lee'], profile: false, review: 'pending' });
    // the upload is gone from quarantine (every version) and from the table; only the processed files exist
    expect(t.blobs.files.has(quarantine)).toBe(false);
    expect(t.blobs.removals).toContainEqual({ key: quarantine, versions: 1 });
    expect(await t.db.query('SELECT 1 FROM fh.attachment WHERE id = $1', [id])).toEqual([]);
    const media = (await t.db.query<Record<string, string>>('SELECT s3_key, avatar_s3_key, origin, contributed_by, review FROM fh.media WHERE id = $1', [picture.id]))[0];
    expect(media).toMatchObject({ origin: 'self', review: 'pending' });
    expect(media.s3_key).toMatch(/^media\/[a-f0-9]{24}\.jpg$/);
    // what is stored carries none of the phone's metadata
    const stored = Buffer.from(await t.blobs.getBytes(media.s3_key));
    expect((await sharp(stored).metadata()).exif).toBeUndefined();
    expect(stored.toString('latin1')).not.toContain('PhoneCo');
    expect((await sharp(Buffer.from(await t.blobs.getBytes(media.avatar_s3_key))).metadata()).width).toBe(AVATAR_SIZE);
    // the member moves the portrait square: cut again from the processed picture
    const moved = (await bea.patch(`/api/me/story/pictures/${picture.id}`, { crop: { x: 0, y: 0, size: 400 }, profile: true })).body.picture;
    expect(moved).toMatchObject({ crop: { x: 0, y: 0, size: 400 }, profile: true });
    // people in a picture come from the tree
    expect((await bea.patch(`/api/me/story/pictures/${moved.id}`, { people: ['nobody'] })).body.error).toBe('invalid_person');
    expect((await other.patch(`/api/me/story/pictures/${moved.id}`, { caption: 'x' })).status).toBe(404);

    // not a picture: refused, and the upload does not stay
    const fake = await upload(t, bea, Buffer.from('<html>not a picture</html>'), 'image/jpeg', 'page.jpg');
    const fakeKey = [...t.blobs.files.keys()].find((k) => k.startsWith('uploads/quarantine/')) as string;
    const refused = await bea.post('/api/me/story/pictures', { uploadId: fake });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('not_an_image');
    expect(refused.body.message).toContain('JPEG or PNG');
    expect(t.blobs.files.has(fakeKey)).toBe(false);
    expect(await t.db.query('SELECT 1 FROM fh.attachment WHERE id = $1', [fake])).toEqual([]);
    // a PDF is not a picture either, HEIC is not accepted for upload at all, and someone else's upload is not yours
    const pdf = await upload(t, bea, Buffer.from('%PDF-1.7'), 'application/pdf', 'scan.pdf');
    expect((await bea.post('/api/me/story/pictures', { uploadId: pdf })).body.error).toBe('invalid_upload');
    expect((await bea.post('/api/uploads', { name: 'IMG_0001.heic', type: 'image/heic', size: 1000 })).body.error).toBe('invalid_upload');
    const theirs = await upload(t, other, original);
    expect((await bea.post('/api/me/story/pictures', { uploadId: theirs })).body.error).toBe('invalid_upload');
    // removing a picture deletes its files for good
    expect((await bea.del(`/api/me/story/pictures/${moved.id}`)).status).toBe(200);
    expect([...t.blobs.files.keys()].filter((k) => k === media.s3_key || /^media\/[a-f0-9]+a\.jpg$/.test(k))).toEqual([]);
  });

  it('is closed to an account whose identity is not settled, and entries about other people are not made here', async () => {
    const t = makeApp();
    const c = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder', { confirmIdentity: false });
    for (const [method, path, body] of [['GET', '/api/me/story'], ['POST', '/api/me/story/events', { kind: 'other', text: 'x' }], ['POST', '/api/me/story/pictures', { uploadId: 'u1' }], ['GET', '/api/story/pictures/x/file']] as const) {
      expect((await c.send(method, path, body)).body.error, path).toBe('identity_required');
    }
    await c.post('/api/setup/identity', { confirm: true });
    // there is no person to name: an entry here is always about the member's own person
    const made = (await c.post('/api/me/story/events', { kind: 'other', text: 'About gus, really', personId: 'gus' })).body.event;
    expect((await t.db.query<{ person_id: string }>('SELECT person_id FROM fh.event WHERE id = $1', [made.id]))[0].person_id).toBe('bea');
  });
});

it('My story says an administrator approved something only when one did', async () => {
  for (const mode of ['at-once', 'approve-first'] as const) {
    const t = makeApp({ memberChanges: mode });
    const admin = await signInAdmin(t);
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    const told = async () => (await bea.get('/api/me/story')).body.contribution;
    await bea.post('/api/me/story/events', { kind: 'work', text: 'Began at the mill' });
    if (mode === 'at-once') {
      // theirs by hand, shown at once: decided by themselves, which is nobody's approval
      expect(await told()).toBeNull();
      continue;
    }
    expect(await told()).toMatchObject({ status: 'pending' });
    const [item] = (await admin.get('/api/admin/contributions')).body.contributions;
    await admin.post(`/api/admin/contributions/${item.id}/decision`, { decision: 'approve', events: item.events.map((e: { id: string }) => e.id), pictures: [] });
    expect(await told()).toMatchObject({ status: 'approved' });
    // something they decide themselves afterwards (as while the site showed members' changes at once) is not covered by it
    const { sub } = (await bea.get('/api/me')).body.user;
    await t.db.execute("INSERT INTO fh.contribution (id, account_id, person_id, status, decided_at, decided_by, created_at, updated_at) SELECT 'kown', $1, 'bea', 'approved', created_at + interval '1 second', $1, created_at + interval '1 second', created_at FROM fh.contribution WHERE account_id = $1 LIMIT 1", [sub]);
    expect(await told()).toBeNull();
  }
});
