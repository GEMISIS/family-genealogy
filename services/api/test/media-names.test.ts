/**
 * The names a picture's file may have (src/core/media-name.ts), where the API reads them: the record it serves,
 * GET /api/media/file/:name, and the image function. The data build's side is tools/media-names.test.ts.
 */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { runImageJob } from '../src/core/images';
import { MemoryBlobStore } from '../src/memory/blobs';
import { fixtureRaw, inviteFor, makeApp, signUpRelative } from './fixtures';

describe('a picture whose file name has hyphens and underscores', () => {
  it('stays in the record and is served by its name, and its portrait with it', async () => {
    const raw = fixtureRaw();
    raw.media = [{ id: 'rowan--gus.hives', file: 'p/gus-alder_hives.jpg', w: 10, h: 12, people: ['gus'], kind: 'portrait', caption: 'Gus', avatarFor: 'gus', avatar: 'p/gus-alder_face.jpg' }];
    raw.people.find((p) => p.id === 'gus')!.photo = 'p/gus-alder_face.jpg';
    const t = makeApp({ raw });
    const c = await signUpRelative(t, await inviteFor(t), 'rel@family.test');
    const media = await c.get('/api/media');
    expect(media.body).toEqual([expect.objectContaining({ id: 'rowan--gus.hives', url: '/api/media/file/gus-alder_hives.jpg', avatar: '/api/media/file/gus-alder_face.jpg' })]);
    expect((await c.get('/api/people/gus')).body.person.photo).toBe('/api/media/file/gus-alder_face.jpg');
    for (const name of ['gus-alder_hives.jpg', 'gus-alder_face.jpg']) {
      const r = await c.get(`/api/media/file/${name}`);
      expect(r.status, name).toBe(302);
      expect(r.headers.location).toContain(`media/${name}`);
    }
    for (const name of ['Gus-alder_hives.jpg', '-gus.jpg', 'gus.alder.jpg', 'gus%20alder.jpg', '..%2Fgus-alder_hives.jpg']) {
      expect((await c.get(`/api/media/file/${name}`)).status, name).toBe(404);
    }
  });

  it('can have a new portrait cut from it', async () => {
    const blobs = new MemoryBlobStore();
    const jpeg = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#888888' } }).jpeg().toBuffer();
    await blobs.putBytes('media/gus-alder_hives.jpg', jpeg, 'image/jpeg');
    const key = 'media/gus-alder_hives.jpg';
    await expect(runImageJob(blobs, { recrop: true, sourceKey: key, imageKey: key, avatarKey: 'media/0123abcda.jpg' })).resolves.toMatchObject({ width: 300, height: 300 });
    await expect(runImageJob(blobs, { recrop: true, sourceKey: 'media/../x.jpg', imageKey: 'media/../x.jpg', avatarKey: 'media/0123abcda.jpg' })).rejects.toThrow('BadImageJob');
  });
});
