/**
 * The long lists answered in parts (`?part=N`): the parts join to the whole list, each has an ETag of its
 * own, and none grows past what a Lambda may send. Every person here is invented.
 */
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PART_SIZES, SHAPE } from '../src/core/parts';
import { buildSnapshot, markedTags } from '../src/core/snapshot';
import type { Media, Person, RawData } from '../src/core/types';
import { importWorkspace } from '../src/db/importer';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, fixtureRaw, inviteFor, makeApp, reimport, secondFactor, signInAdmin, signUpRelative } from './fixtures';

async function signedIn(opts: Parameters<typeof makeApp>[0] = {}): Promise<{ t: TestApp; c: Client }> {
  const t = makeApp({ partSizes: { index: 5, media: 1, tags: 1 }, ...opts });
  await signInAdmin(t);
  return { t, c: await signUpRelative(t, await inviteFor(t, 'bea'), 'rel@family.test') };
}

/** Every part of a list, asked for as the app asks: part 0, then the rest naming its record. */
async function read(c: Client, path: string) {
  const first = await c.get(`${path}?part=0`);
  expect(first.status).toBe(200);
  const all = [first];
  for (let n = 1; n < first.body.parts; n++) all.push(await c.get(`${path}?part=${n}&rev=${first.body.rev}`));
  return all;
}

const renamed = (name: string): RawData => {
  const raw = fixtureRaw();
  return { ...raw, people: raw.people.map((p) => (p.id === 'nil' ? { ...p, name } : p)) };
};

describe('the index and the pictures in parts', () => {
  it('join to exactly the whole list, in order, and say what they are cut from', async () => {
    const raw = fixtureRaw();
    const more: Media[] = ['two', 'three'].map((w) => ({ id: `m-${w}`, file: `p/${w}.jpg`, w: 4, h: 3, people: ['gus'], kind: 'photo', caption: `Picture ${w}` }));
    const { c } = await signedIn({ raw: { ...raw, media: [...raw.media, ...more] } });
    const whole = (await c.get('/api/index')).body;
    const parts = await read(c, '/api/index');
    expect(parts).toHaveLength(Math.ceil(whole.people.length / 5));
    expect(parts.flatMap((r) => r.body.people)).toEqual(whole.people);
    parts.forEach((r, n) => {
      expect(r.body).toMatchObject({ etag: whole.etag, part: n, parts: parts.length, total: whole.people.length });
      expect(r.body.rev).toBe(parts[0].body.rev);
      expect(r.body.rev).toBeGreaterThan(0);
      expect(r.headers.etag).toBe(`"k${SHAPE}-${whole.etag}-index-${n}"`);
      expect(r.headers['cache-control']).toBe('private, no-cache');
    });

    const media = (await c.get('/api/media')).body;
    const pieces = await read(c, '/api/media');
    expect(media.length).toBeGreaterThanOrEqual(3);
    expect(pieces).toHaveLength(media.length);
    expect(pieces.flatMap((r) => r.body.media)).toEqual(media);
    expect(pieces[0].body.total).toBe(media.length);
    expect(pieces[0].headers.etag).toBe(`"k${SHAPE}-${whole.etag}-media-0"`);

    // the marks: the fixtures have none, which is one empty part
    const tags = await read(c, '/api/media/tags');
    expect(tags).toHaveLength(1);
    expect(tags[0].body).toMatchObject({ total: 0, tags: {} });
  });

  it('cut the marks by picture, in the pictures’ order, whatever order the rows came in', () => {
    const mark = (personId: string) => ({ personId, region: { x: 0, y: 0, w: 0.5, h: 0.5 }, label: null, order: null, listed: true, position: 0 });
    const tags = new Map([['m-c', [mark('gus')]], ['m-a', [mark('kit'), mark('hal')]], ['m-d', [{ ...mark('ned'), region: null }]], ['m-b', [mark('val')]]]);
    const snap = buildSnapshot(fixtureRaw(), [], 'e', { tags, partSizes: { tags: 2 } });
    expect(snap.parts.tags.count).toBe(2);
    const bodies = [0, 1].map((n) => JSON.parse(snap.parts.tags.body(n) as string));
    expect(bodies[0].total).toBe(3);
    expect(bodies.flatMap((b) => Object.keys(b.tags))).toEqual(['m-a', 'm-b', 'm-c']);
    expect(Object.assign({}, ...bodies.map((b) => b.tags))).toEqual(Object.fromEntries(markedTags(tags)));
    expect(snap.parts.tags.body(2)).toBeNull();
  });

  it('answer 304 part by part, and no more once something is written', async () => {
    const { t, c } = await signedIn();
    const before = await read(c, '/api/index');
    for (const [n, r] of before.entries()) {
      const again = await c.get(`/api/index?part=${n}`, { headers: { 'if-none-match': r.headers.etag } });
      expect(again.status).toBe(304);
      expect(again.headers.etag).toBe(r.headers.etag);
      expect(again.raw.body).toBeUndefined();
    }
    // one part's tag is not another's, nor the whole list's
    expect((await c.get('/api/index?part=1', { headers: { 'if-none-match': before[0].headers.etag } })).status).toBe(200);
    expect((await c.get('/api/index?part=0', { headers: { 'if-none-match': `"${before[0].body.etag}"` } })).status).toBe(200);

    await reimport(t, renamed('Nil Stonewall'));
    for (const [n, r] of before.entries()) expect((await c.get(`/api/index?part=${n}`, { headers: { 'if-none-match': r.headers.etag } })).status).toBe(200);
    const after = await read(c, '/api/index');
    expect(after[0].body.rev).toBeGreaterThan(before[0].body.rev);
    expect(after.flatMap((r) => r.body.people).find((p) => p.id === 'nil').name).toBe('Nil Stonewall');
  });

  it('read the record again when asked for a newer one than is held', async () => {
    const { t, c } = await signedIn({ treeRevalidateMs: 3_600_000 });
    t.app.deps.tree.invalidate();
    const rev = (await c.get('/api/index?part=0')).body.rev as number;
    // written by another instance: this one is not told, and trusts what it holds
    await importWorkspace(t.db, renamed('Nil Stonewall'), { nowMs: t.now() });
    expect((await c.get('/api/index?part=1')).body.rev).toBe(rev);
    expect((await c.get(`/api/index?part=1&rev=${rev}`)).body.rev).toBe(rev);
    expect((await c.get(`/api/index?part=1&rev=${rev + 1}`)).body.rev).toBeGreaterThan(rev);
  });

  it('refuse a part that is not one', async () => {
    const { c } = await signedIn();
    const { parts } = (await c.get('/api/index?part=0')).body;
    for (const path of ['/api/index', '/api/media', '/api/media/tags']) {
      for (const bad of ['part=', 'part=-1', 'part=1.5', 'part=two', 'part=1234567', 'part=0&rev=x']) {
        const r = await c.get(`${path}?${bad}`);
        expect(r.status, `${path}?${bad}`).toBe(400);
        expect(r.body.message).toMatch(/counted from 0/);
      }
    }
    const past = await c.get(`/api/index?part=${parts}`);
    expect(past.status).toBe(404);
    expect(past.body.message).toBe(`There is no part ${parts}: this list has ${parts}, counted from 0.`);
    expect((await c.get('/api/media/tags?part=1')).status).toBe(404);
  });

  it('are closed to the signed-out and to an account whose identity is not settled', async () => {
    const t = makeApp();
    await signInAdmin(t);
    const code = await inviteFor(t, 'bea');
    const c = new Client(t.app);
    const email = 'cousin@family.test';
    await c.post('/api/auth/register', { email, password: PASSWORD, givenName: 'Cora', familyName: 'Alder', birthSurname: 'Fenn', inviteCode: code });
    await c.post('/api/auth/confirm', { email, code: t.auth.lastCode(email), password: PASSWORD });
    expect((await c.get('/api/index?part=0')).status).toBe(401);
    await secondFactor(t, c, email, await c.post('/api/auth/login', { email, password: PASSWORD }));
    for (const path of ['/api/index?part=0', '/api/media?part=0', '/api/media/tags?part=0']) {
      const r = await c.get(path);
      expect(r.status, path).toBe(403);
      expect(r.body.error).toBe('identity_required');
    }
  });

  it('send the branches without their research notes', async () => {
    const { c } = await signedIn();
    expect((await c.get('/api/meta')).body.branches).toEqual([{ id: 'alder', label: 'Alder', side: 'p', count: expect.any(Number) }]);
  });
});

/** 50,000 invented people in couples, with what a full record carries: places, other names, marriages, sources. */
function invented(total = 50_000, perGen = 2_000): Person[] {
  const given = ['Alba', 'Bruno', 'Cleo', 'Dario', 'Edda', 'Felix', 'Greta', 'Hugo', 'Ines', 'Jonas', 'Karla', 'Lino', 'Mara', 'Nils', 'Odile', 'Pavel'];
  const family = ['Ashdown', 'Birchall', 'Corwen', 'Dunmere', 'Elvet', 'Farrow', 'Glaisdale', 'Hartwell', 'Ingleby', 'Jesmond', 'Kirkby', 'Lowther'];
  const towns = ['Northford', 'Eastmere', 'Westbury', 'Southwick', 'Midvale', 'Älvsta', 'Saint-Rémy'];
  return Array.from({ length: total }, (_, i): Person => {
    const g = Math.floor(i / perGen), k = i % perGen, year = 1300 + g * 28 + (k % 20), mate = k % 2 === 0 ? i + 1 : i - 1;
    const name = `${given[(i * 13) % given.length]} ${family[(k + g * 5) % family.length]}`;
    const couple = (k * 7 + g) % (perGen / 2);
    return {
      id: `invented-person-${i}`,
      name,
      sex: k % 2 === 0 ? 'M' : 'F',
      side: 'p',
      group: `branch-${k % 16}`,
      status: i % 9 === 0 ? 'probable' : 'confirmed',
      years: `${year} – ${year + 60}`,
      gen: 24 - g,
      parents: g > 0 ? [`invented-person-${(g - 1) * perGen + couple * 2}`, `invented-person-${(g - 1) * perGen + couple * 2 + 1}`] : [],
      spouses: [{ id: `invented-person-${mate}`, m: `${year + 22}, ${towns[i % towns.length]}, Somewhere` }],
      unions: [{ id: `invented-person-${mate}`, kind: 'marriage', start: { d: `${year + 22}`, year: year + 22 }, end: { reason: 'death', d: `${year + 60}`, year: year + 60, by: 'death', who: `invented-person-${i}` } }],
      src: [i % 800],
      aka: [`${given[(i * 13) % given.length]} ${family[(k + 3) % family.length]}`],
      born: { d: `${year}`, p: `${towns[i % towns.length]}, Somewhere County, Old Realm`, cc: i % 3 === 0 ? 'SE' : 'GB', rg: i % 3 === 0 ? 'AB' : 'ENG', then: 'Old Realm', q: 'exact' },
      died: { d: `${year + 60}`, p: `${towns[(i + 3) % towns.length]}, Somewhere County` },
      lived: `${towns[(i + 1) % towns.length]} (${year + 30})`,
    };
  });
}

describe('at 50,000 invented people', () => {
  const pictures: Media[] = Array.from({ length: 3_000 }, (_, i) => ({
    id: `picture-${i}`, file: `p/abc${i}.jpg`, w: 2400, h: 1800, kind: 'photo', year: 1900, credit: 'From an album of the Alder family',
    caption: 'The household outside the farm at Northford, the summer the barn was rebuilt. '.repeat(5),
    people: [0, 1, 2, 3, 4, 5].map((k) => `invented-person-${(i * 6 + k) % 50_000}`),
  }));
  const raw: RawData = { meta: {}, people: invented(), sources: [], media: pictures, stories: [] };

  it('no part is over 1 MB, and the index is fifty of them', () => {
    const snap = buildSnapshot(raw, [], 'e', { rev: 7 });
    expect(PART_SIZES.index).toBeLessThanOrEqual(1000);
    expect(snap.parts.index.count).toBe(50);
    expect(snap.parts.media.count).toBe(3);
    let most = 0, encoded = 0;
    for (const list of [snap.parts.index, snap.parts.media]) {
      for (let n = 0; n < list.count; n++) {
        const body = list.body(n) as string;
        most = Math.max(most, Buffer.byteLength(body));
        if (n === 0) encoded = Math.max(encoded, gzipSync(body).toString('base64').length);
      }
    }
    expect(most).toBeLessThan(1_000_000);
    expect(encoded).toBeLessThan(400_000);
    // serialized once
    expect(snap.parts.index.body(3)).toBe(snap.parts.index.body(3));
  });
});
