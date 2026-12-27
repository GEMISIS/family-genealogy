/**
 * Share links (core/shares.ts, routes/shares.ts): what an outsider holding a link can read and for how
 * long, that a link which shows nothing cannot be told from one that never was, who may make and stop
 * one, and that neither the logs nor the database ever hold the token.
 */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import type { ApiGatewayV2Event } from '../src/http';
import { fromApiGatewayV2, gzipResult, toApiGatewayV2 } from '../src/http';
import { PREVIEW_MAX_BYTES, previewImage } from '../src/core/images';
import { DESCRIPTION_MAX, PREVIEW_HOURS, SHARES_PER_DAY, cutAtWord, firstSentence, plainWords } from '../src/core/shares';
import { SHARE_DESCRIPTION, headTags, siteTags } from '../src/core/share-tags';
import { hashToken } from '../src/core/tokens';
import type { RawData } from '../src/core/types';
import { Client, ORIGIN, fixturePeople, fixtureRaw, fixtureVisit, inviteFor, makeApp, photo, signInAdmin, signUpRelative } from './fixtures';
import type { Reply, TestApp } from './fixtures';

const CARD = `${ORIGIN}/dist/share-card.png`;
const HOUR = 3600_000;
const HEADERS = {
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
const LONG = `${'Kept bees, and wrote about them at length. '.repeat(12)}The end.`;

/** The fixture family with the texts, pictures and places these tests need. */
function family(): RawData {
  const raw = fixtureRaw();
  const visit = fixtureVisit();
  visit.entries[0].what = 'A flat marker by the c. 1900 gate, cut by Mr. J. Stone. Bring a brush.';
  return {
    ...raw,
    visit,
    people: fixturePeople().map((p) =>
      p.id === 'ned' ? { ...p, summary: LONG }
      : p.id === 'kit' ? { ...p, summary: 'Draws maps of everywhere.', photo: 'p/kitface.jpg' }
      : p),
    media: [...raw.media, { id: 'm-kit', file: 'p/kitfull.jpg', w: 10, h: 10, people: ['kit'], kind: 'portrait', caption: 'Kit', avatarFor: 'kit', avatar: 'p/kitface.jpg' }],
    stories: [...raw.stories, { slug: 'places', order: 2, branch: 'alder', side: 'p', title: 'Tom & "Ann" <b>Alder</b>', people: [], body: [{ t: 'p', text: 'Text.' }] }],
  };
}

async function world() {
  const t = makeApp({ raw: family(), extras: true });
  t.app.deps.config.shareCard = true;
  t.app.deps.config.siteShortName = 'Alder';
  for (const f of ['abc123', 'a0b1c2', 'kitface', 'kitfull']) await t.blobs.putBytes(`media/${f}.jpg`, await photo({ width: f === 'abc123' ? 2000 : 400, height: f === 'abc123' ? 1000 : 400 }), 'image/jpeg');
  const admin = await signInAdmin(t);
  const member = await signUpRelative(t, await inviteFor(t), 'bea@family.test');
  return { t, admin, member, anon: new Client(t.app) };
}

const make = async (c: Client, kind: string, id: string): Promise<{ id: string; url: string; path: string; token: string; previewUntil: string; preview: { title: string; description: string; image: boolean } }> => {
  const r = await c.post('/api/shares', { kind, id });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const path = new URL(r.body.url).pathname;
  return { ...r.body, path, token: path.slice('/s/'.length) };
};
const tag = (html: string, key: string): string | undefined => new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`).exec(html)?.[1];
/** All a caller can see of an answer, with the token it asked with taken out. */
const seen = (r: Reply, token: string) => ({ status: r.status, headers: r.headers, cookies: r.setCookies, body: String(r.raw.body).split(token).join('TOKEN'), bytes: r.raw.bytes });
const UNKNOWN = 'A'.repeat(43);

/** That the link shows exactly what an unknown one does, page and picture, GET and HEAD. */
async function expectNothing(t: TestApp, token: string): Promise<void> {
  const c = new Client(t.app);
  for (const method of ['GET', 'HEAD']) for (const rest of ['', '/image']) {
    const [one, other] = [await c.send(method, `/s/${token}${rest}`), await c.send(method, `/s/${UNKNOWN}${rest}`)];
    expect(seen(one, token), `${method} ${rest}`).toEqual(seen(other, UNKNOWN));
    expect(one.raw.body?.length).toBe(other.raw.body?.length);
  }
}

describe('what a preview says', () => {
  it('a person: name and years, the summary line, the portrait; the page leads to the app and holds no script', async () => {
    const { t, member, anon } = await world();
    const s = await make(member, 'person', 'gus');
    expect(s.url).toMatch(/^https:\/\/family\.test\/s\/[A-Za-z0-9_-]{43}$/);
    expect(s.preview).toEqual({ title: 'Gus Alder (1950 – 2015)', description: 'A beekeeper.', image: true });
    expect(Date.parse(s.previewUntil) - t.now()).toBe(PREVIEW_HOURS * HOUR);

    const r = await anon.get(s.path);
    expect(r.status).toBe(200);
    expect(r.headers).toEqual({ 'content-type': 'text/html; charset=utf-8', ...HEADERS });
    const html = String(r.raw.body);
    for (const k of ['og:title', 'twitter:title']) expect(tag(html, k)).toBe('Gus Alder (1950 – 2015)');
    for (const k of ['og:description', 'twitter:description', 'description']) expect(tag(html, k)).toBe('A beekeeper.');
    for (const k of ['og:image', 'twitter:image']) expect(tag(html, k)).toBe(`${s.url}/image`);
    expect([tag(html, 'og:site_name'), tag(html, 'og:url'), tag(html, 'og:image:width'), tag(html, 'og:image:height')]).toEqual(['Test family', s.url, '1200', '630']);
    expect(html).toContain(`<meta http-equiv="refresh" content="0; url=/shared/${s.token}">`);
    expect(html).toContain(`<a href="/shared/${s.token}">`);
    expect(html).not.toMatch(/<script|<style|style=|\bon[a-z]+=/i);
    // nothing of the record but the three things: not the id, a date of birth, a place, a story
    expect(html).not.toMatch(/"gus"|people\/|3 May|Leeds|York|bees\b/);
  });

  it('the living and children are previewed like everyone else', async () => {
    const { member, anon } = await world();
    const living = await make(member, 'person', 'bea');
    expect(living.preview).toEqual({ title: 'Bea Alder (1975 – now)', description: 'Keeps the family papers.', image: false });
    const child = await make(member, 'person', 'kit');
    expect(child.preview).toEqual({ title: 'Kit Alder (2015 – now)', description: 'Draws maps of everywhere.', image: true });
    expect((await anon.get(`${child.path}/image`)).headers['content-type']).toBe('image/jpeg');
    // years as the page shows them: none on record, none in the title; and always a line beneath it
    expect((await make(member, 'person', 'tom')).preview).toEqual({ title: 'Tom Alder', description: 'On the Alder family site', image: false });
  });

  it('a story: its title, the line beneath it, its cover; without a line or a cover the family line and the card', async () => {
    const { member, anon } = await world();
    expect((await make(member, 'story', 'the-alders')).preview).toEqual({ title: 'The Alders', description: 'Bees and ledgers', image: true });
    const plain = await make(member, 'story', 'places');
    expect(plain.preview).toEqual({ title: 'Tom & "Ann" Alder', description: 'On the Alder family site', image: false });
    const html = String((await anon.get(plain.path)).raw.body);
    expect(tag(html, 'og:title')).toBe('Tom &amp; &quot;Ann&quot; Alder');
    // the site's own card, by the address the site's own pages give it; every picture is stated at one size
    expect([tag(html, 'og:image'), tag(html, 'og:image:width'), tag(html, 'og:image:height')]).toEqual([CARD, '1200', '630']);
    // and its picture address is no dead end either
    expect((await anon.get(`${plain.path}/image`)).headers.location).toBe(CARD);
  });

  it('a place to visit: its name, where it is and the first sentence of what it is, its picture', async () => {
    const { member } = await world();
    expect((await make(member, 'place', 'v1')).preview).toEqual({ title: 'Grave of Gus Alder', description: 'Hillside Cemetery · Harwell, Washington State. A flat marker by the c. 1900 gate, cut by Mr. J. Stone.', image: true });
    // its picture is not in the record: the card
    expect((await make(member, 'place', 'v2')).preview).toMatchObject({ title: 'The regiment’s monument', image: false });
  });

  it('text is one plain line: no marks, tags or addresses, at most 200 characters, cut at a word', async () => {
    const { member } = await world();
    const long = (await make(member, 'person', 'ned')).preview.description;
    expect(long.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    expect(long.length).toBeGreaterThan(DESCRIPTION_MAX - 20);
    expect(long).toMatch(/[a-z]…$/);
    expect(LONG).toContain(long.slice(0, -1));

    expect(plainWords('# A **bold** and *quiet* <b>man</b>,\n[[abe|Abe]] of [Leeds](https://example.org/a)[^12], see the page (https://example.org/x)')).toBe('A bold and quiet man, Abe of Leeds, see the page');
    expect(plainWords('left\u202eright\u0007 5 < 6 & "so"')).toBe('leftright 5 < 6 & "so"');
    expect(cutAtWord('one two three', 13)).toBe('one two three');
    expect(cutAtWord('one two, three', 10)).toBe('one two…');
    expect(cutAtWord('abcdefghij', 5)).toBe('abcd…');
    expect(cutAtWord('abc😀😀', 5)).toBe('abc…');
    expect(firstSentence('Built by Capt. Voss in 1801. Later burnt.')).toBe('Built by Capt. Voss in 1801.');
    expect(firstSentence('The U.S. Army camp')).toBe('The U.S. Army camp');
    expect(headTags({ ...siteTags({ title: 'T', origin: ORIGIN, withImage: false }), pageTitle: '"><script>x</script>', description: "a'b" })).not.toMatch(/<script|a'b/);
  });

  it('the picture is a 1200×630 JPEG card with no metadata, for every kind, and survives API Gateway', async () => {
    const { t, member, anon } = await world();
    const s = await make(member, 'story', 'the-alders');
    const r = await anon.get(`${s.path}/image`);
    expect([r.status, r.headers]).toEqual([200, { 'content-type': 'image/jpeg', ...HEADERS }]);
    for (const link of [s, await make(member, 'person', 'gus'), await make(member, 'person', 'kit'), await make(member, 'place', 'v1')]) {
      const meta = await sharp((await anon.get(`${link.path}/image`)).raw.bytes).metadata();
      expect([meta.format, meta.width, meta.height, meta.exif, meta.icc]).toEqual(['jpeg', 1200, 630, undefined, undefined]);
    }

    const event: ApiGatewayV2Event = { rawPath: `${s.path}/image`, headers: { 'accept-encoding': 'gzip' }, requestContext: { http: { method: 'GET' } } };
    const out = gzipResult(event, toApiGatewayV2(await t.app.handle(fromApiGatewayV2(event))));
    expect([out.statusCode, out.isBase64Encoded, out.headers?.['content-encoding']]).toEqual([200, true, undefined]);
    expect(Buffer.from(out.body ?? '', 'base64').equals(Buffer.from(r.raw.bytes as Uint8Array))).toBe(true);
    // HEAD: the same headers and no body
    const head = await anon.send('HEAD', `${s.path}/image`);
    expect([head.status, head.headers, head.raw.bytes, head.raw.body]).toEqual([200, r.headers, undefined, undefined]);
  });
});

describe('the card a picture is made into', () => {
  /** A plain orange picture; the card's background is the same colour, darker, so the picture's edges can be found. */
  const plain = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#f08020' } }).jpeg({ quality: 95 });
  /** The box of the bright picture on its darker background, read along the middle row and the middle column. */
  async function box(card: Buffer): Promise<{ left: number; top: number; width: number; height: number }> {
    const { data, info } = await sharp(card).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([1200, 630]);
    const bright = (x: number, y: number) => data[(y * info.width + x) * info.channels] > 200;
    const xs = [...Array(1200).keys()].filter((x) => bright(x, 315));
    const ys = [...Array(630).keys()].filter((y) => bright(600, y));
    return { left: xs[0], top: ys[0], width: xs.length, height: ys.length };
  }
  const near = (got: Record<string, number>, want: Record<string, number>) => {
    for (const k of Object.keys(want)) expect(Math.abs(got[k] - want[k]), `${k}: ${got[k]}, not ${want[k]}`).toBeLessThanOrEqual(3);
  };

  it('holds the whole picture in the middle, whatever its shape: small and square, wide, tall, or lying on its side', async () => {
    // a small square portrait: enlarged one and a half times, no more
    near(await box(await previewImage(await plain(200, 200).toBuffer())), { left: 450, top: 165, width: 300, height: 300 });
    // one that would need less than that to fit fills the height
    near(await box(await previewImage(await plain(500, 500).toBuffer())), { left: 285, top: 0, width: 630, height: 630 });
    // a wide cover, a tall picture
    near(await box(await previewImage(await plain(2000, 500).toBuffer())), { left: 0, top: 165, width: 1200, height: 300 });
    near(await box(await previewImage(await plain(600, 1800).toBuffer())), { left: 495, top: 0, width: 210, height: 630 });
    // stored on its side with a tag that turns it upright: tall again, and enlarged by its upright size
    near(await box(await previewImage(await plain(300, 100).withMetadata({ orientation: 6 }).toBuffer())), { left: 525, top: 90, width: 150, height: 450 });
  });

  it('takes grey pictures and see-through ones, and stays under 300 kB even for the busiest', async () => {
    const grey = await sharp({ create: { width: 90, height: 60, channels: 3, background: '#808080' } }).greyscale().jpeg().toBuffer();
    const clear = await sharp({ create: { width: 90, height: 60, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    for (const input of [grey, clear]) expect((await sharp(await previewImage(input)).metadata()).width).toBe(1200);
    const noise = await sharp({ create: { width: 1200, height: 630, channels: 3, background: '#000', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).jpeg({ quality: 95 }).toBuffer();
    expect((await previewImage(noise)).length).toBeLessThanOrEqual(PREVIEW_MAX_BYTES);
  });

  it('of a person is made from the whole picture the portrait was cut from, else from the portrait', async () => {
    const { t, member, anon } = await world();
    await t.blobs.putBytes('media/abc123.jpg', await plain(600, 1800).toBuffer(), 'image/jpeg');
    await t.blobs.putBytes('media/a0b1c2.jpg', await plain(200, 200).toBuffer(), 'image/jpeg');
    const s = await make(member, 'person', 'gus');
    const card = async () => box(Buffer.from((await anon.get(`${s.path}/image`)).raw.bytes as Uint8Array));
    near(await card(), { width: 210, height: 630 });
    // the whole picture is not one the site can serve
    await t.db.execute("UPDATE fh.media SET s3_key = 'media/not servable.png' WHERE id = 'm-gus'");
    await t.db.execute('UPDATE fh.tree_version SET version = version + 1');
    near(await card(), { width: 300, height: 300 });
  });
});

describe('a link that shows nothing', () => {
  it('is the site’s own preview, word for word, and an unknown link reads the same', async () => {
    const { t, anon } = await world();
    const r = await anon.get(`/s/${UNKNOWN}`);
    expect([r.status, r.headers]).toEqual([200, { 'content-type': 'text/html; charset=utf-8', ...HEADERS }]);
    const site = headTags(siteTags({ title: 'Test family', origin: ORIGIN, withImage: true }));
    expect(site).toContain(SHARE_DESCRIPTION);
    expect(String(r.raw.body)).toContain(site);
    expect(tag(String(r.raw.body), 'og:url')).toBe(`${ORIGIN}/`);
    const image = await anon.get(`/s/${UNKNOWN}/image`);
    expect([image.status, image.headers, image.raw.body]).toEqual([302, { location: CARD, ...HEADERS }, undefined]);
    // a deployment without a card promises none
    t.app.deps.config.shareCard = false;
    expect(String((await anon.get(`/s/${UNKNOWN}`)).raw.body)).not.toContain('og:image');
    expect((await anon.get(`/s/${UNKNOWN}/image`)).status).toBe(404);
  });

  it('over, stopped, hidden, gone, its maker disabled: the same answer as unknown, to the byte', async () => {
    const { t, admin, member, anon } = await world();
    const hide = async (sql: string) => {
      await t.db.execute(sql);
      await t.db.execute('UPDATE fh.tree_version SET version = version + 1');
    };
    await expectNothing(t, 'B'.repeat(43));

    const over = await make(member, 'person', 'gus');
    t.advance(PREVIEW_HOURS * HOUR - 1);
    expect(tag(String((await anon.get(over.path)).raw.body), 'og:title')).toContain('Gus Alder');
    t.advance(1);
    await expectNothing(t, over.token);

    // (four hours on, the session needs renewing)
    for (const c of [admin, member]) expect((await c.post('/api/auth/refresh')).status).toBe(200);
    const stopped = await make(member, 'person', 'gus');
    await member.post(`/api/shares/${stopped.id}/stop`);
    await expectNothing(t, stopped.token);

    // each target hidden after its link was made, and shown again
    const links = [await make(member, 'person', 'gus'), await make(member, 'story', 'the-alders'), await make(member, 'place', 'v1')];
    // a loaded record that would be trusted for a while is not trusted for this
    for (const [i, where] of ["person SET hidden_at = $ WHERE id = 'gus'", "story SET hidden_at = $ WHERE slug = 'the-alders'", "place_to_visit SET hidden_at = $ WHERE id = 'v1'"].entries()) {
      await hide(`UPDATE fh.${where.replace('$', 'now()')}`);
      await expectNothing(t, links[i].token);
      await hide(`UPDATE fh.${where.replace('$', 'NULL')}`);
      expect((await anon.get(`${links[i].path}/image`)).status).toBe(200);
    }

    const sub = (await member.get('/api/me')).body.user.sub;
    await t.db.execute("UPDATE fh.account SET status = 'disabled' WHERE id = $1", [sub]);
    await expectNothing(t, links[0].token);
  });

  it('hides at once even while the loaded record is still trusted', async () => {
    const t = makeApp({ raw: family(), extras: true });
    const { createShareService } = await import('../src/core/shares');
    const { createTreeService } = await import('../src/core/snapshot');
    const tree = createTreeService({ db: t.db, now: t.now, revalidateMs: 10 * 60_000 });
    const admin = await signInAdmin(t);
    const s = await make(admin, 'person', 'gus');
    const shares = createShareService({ db: t.db, kv: t.kv, tree, config: t.app.deps.config, now: t.now, log: () => undefined });
    expect((await shares.preview(s.token))?.title).toContain('Gus');
    await t.db.execute("UPDATE fh.person SET hidden_at = now() WHERE id = 'gus'");
    await t.db.execute('UPDATE fh.tree_version SET version = version + 1');
    expect(await shares.preview(s.token)).toBeNull();
  });

  it('a picture that waits for review, or is hidden, is never shown: the preview has the card', async () => {
    const { t, member, anon } = await world();
    const s = await make(member, 'person', 'gus');
    for (const set of ["review = 'pending'", "review = 'approved', hidden_at = now()"]) {
      await t.db.execute(`UPDATE fh.media SET ${set} WHERE id = 'm-gus'`);
      await t.db.execute('UPDATE fh.tree_version SET version = version + 1');
      expect(tag(String((await anon.get(s.path)).raw.body), 'og:image')).toBe(CARD);
      expect((await anon.get(`${s.path}/image`)).headers.location).toBe(CARD);
      expect((await make(member, 'person', 'gus')).preview.image).toBe(false);
    }
  });

  it('a picture that cannot be read is the card, and the failure is logged by name alone', async () => {
    const { t, member, anon } = await world();
    const s = await make(member, 'person', 'gus');
    await t.blobs.remove('media/abc123.jpg');
    const r = await anon.get(`${s.path}/image`);
    expect([r.status, r.headers.location]).toEqual([302, CARD]);
    expect(t.log.filter((l) => l.event === 'share_preview_failed')).toEqual([{ event: 'share_preview_failed', fields: { name: 'Error' } }]);
  });

  it('answers by the token alone: a session changes nothing, other shapes and methods are refused without a lookup, nothing odd is repeated', async () => {
    const { member, anon } = await world();
    const s = await make(member, 'person', 'gus');
    expect(seen(await member.get(s.path), s.token)).toEqual(seen(await anon.get(s.path), s.token));
    for (const odd of ['x', '%3Cscript%3E', '"onload=', `${UNKNOWN}A`, '..', s.id, hashToken(s.token)]) {
      const r = await anon.get(`/s/${odd}`);
      expect(r.status, odd).toBe(200);
      expect(String(r.raw.body)).toContain('url=/shared/unknown"');
      expect(String(r.raw.body)).not.toContain(odd === 'x' ? '/x' : odd);
    }
    for (const path of ['/s', `/s/${s.token}/other`, `/s/${s.token}/image/x`]) expect((await anon.get(path)).status, path).toBe(404);
    for (const token of [s.token, UNKNOWN]) for (const m of ['POST', 'DELETE']) expect((await anon.send(m, `/s/${token}`)).status).toBe(405);
  });
});

describe('making, listing, stopping and following', () => {
  it('takes a signed-in member: not an outsider, not a bearer token, not a page of another site; and assistants have no tool for it', async () => {
    const { t, member, anon } = await world();
    const { token } = (await member.post('/api/me/tokens', { label: 'Assistant' })).body;
    const s = await make(member, 'person', 'gus');
    const bearer = { headers: { authorization: `Bearer ${token}` } };
    for (const opts of [undefined, bearer]) {
      expect((await anon.post('/api/shares', { kind: 'person', id: 'gus' }, opts)).status).toBe(401);
      expect((await anon.get('/api/shares', opts)).status).toBe(401);
      expect((await anon.get(`/api/shares/${s.token}`, opts)).status).toBe(401);
      expect((await anon.post(`/api/shares/${s.id}/stop`, {}, opts)).status).toBe(401);
    }
    // signed out, a real token and an unknown one are refused alike
    expect((await anon.get(`/api/shares/${s.token}`)).body).toEqual((await anon.get(`/api/shares/${UNKNOWN}`)).body);
    // the share token is no bearer token either
    expect((await anon.get('/api/shares', { headers: { authorization: `Bearer ${s.token}` } })).status).toBe(401);
    expect((await member.post('/api/shares', { kind: 'person', id: 'gus' }, { csrf: false })).status).toBe(403);
    expect((await member.post('/api/shares', { kind: 'person', id: 'gus' }, { origin: 'https://elsewhere.test' })).status).toBe(403);
    const tools = await anon.send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { ...bearer, csrf: false, origin: null });
    expect(tools.body.result.tools.length).toBeGreaterThan(5);
    expect(tools.body.result.tools.map((x: { name: string }) => x.name).filter((n: string) => /share/i.test(n))).toEqual([]);
    expect(await t.db.query('SELECT id FROM fh.share_link')).toHaveLength(1);
  });

  it('refuses what is not in the record or not a kind, and makes nothing', async () => {
    const { t, member } = await world();
    const refused = async (body: unknown) => (await member.post('/api/shares', body)).status;
    expect(await refused({ kind: 'person', id: 'nobody' })).toBe(404);
    expect(await refused({ kind: 'story', id: 'gus' })).toBe(404);
    expect(await refused({ kind: 'source', id: '1' })).toBe(400);
    expect(await refused({ kind: 'person' })).toBe(400);
    expect(await refused({ kind: 'person', id: ['gus'] })).toBe(400);
    expect(await refused({ kind: 'constructor', id: 'gus' })).toBe(400);
    expect(await t.db.query('SELECT 1 FROM fh.share_link')).toEqual([]);
  });

  it('gives a new link each time, keeps the old ones working, and lists one’s own open ones without a token', async () => {
    const { t, member, admin, anon } = await world();
    const a = await make(member, 'person', 'gus');
    t.advance(HOUR / 2);
    const b = await make(member, 'person', 'gus');
    expect(a.token).not.toBe(b.token);
    for (const s of [a, b]) expect(tag(String((await anon.get(s.path)).raw.body), 'og:title')).toContain('Gus');
    const row = (s: typeof a, at: number) => ({ id: s.id, kind: 'person', targetId: 'gus', title: 'Gus Alder (1950 – 2015)', created: new Date(at).toISOString(), previewUntil: s.previewUntil });
    expect((await member.get('/api/shares')).body).toEqual([row(b, t.now()), row(a, t.now() - HOUR / 2)]);
    expect((await admin.get('/api/shares')).body).toEqual([]);
    await member.post(`/api/shares/${b.id}/stop`);
    expect((await member.get('/api/shares')).body).toEqual([row(a, t.now() - HOUR / 2)]);
  });

  it('is stopped at once by its maker or an administrator, by nobody else, and only once', async () => {
    const { t, member, admin, anon } = await world();
    const other = await signUpRelative(t, await inviteFor(t, 'fay'), 'fay@family.test');
    const s = await make(member, 'person', 'gus');
    const refused = await other.post(`/api/shares/${s.id}/stop`);
    expect(refused.status).toBe(404);
    expect(refused.body).toEqual((await other.post('/api/shares/sh-none/stop')).body);
    expect(tag(String((await anon.get(s.path)).raw.body), 'og:title')).toContain('Gus');

    t.advance(60_000);
    const at = new Date(t.now()).toISOString();
    expect((await admin.post(`/api/shares/${s.id}/stop`)).body).toEqual({ id: s.id, previewUntil: at });
    await expectNothing(t, s.token);
    t.advance(60_000);
    // again: it ended when it ended
    expect((await member.post(`/api/shares/${s.id}/stop`)).body).toEqual({ id: s.id, previewUntil: at });
    // it still leads a member to the page
    expect((await member.get(`/api/shares/${s.token}`)).body).toEqual({ kind: 'person', id: 'gus', path: '/people/gus' });
  });

  it('leads a signed-in member to the target for as long as it is in the record', async () => {
    const { t, member, admin } = await world();
    const links = [await make(member, 'person', 'gus'), await make(member, 'story', 'the-alders'), await make(member, 'story', 'places'), await make(member, 'place', 'v1')];
    t.advance(30 * 24 * HOUR);
    await admin.post('/api/auth/refresh');
    const follow = async (token: string) => admin.get(`/api/shares/${token}`);
    expect(await Promise.all(links.map(async (s) => (await follow(s.token)).body))).toEqual([
      { kind: 'person', id: 'gus', path: '/people/gus' },
      { kind: 'story', id: 'the-alders', path: '/stories/the-alders' },
      { kind: 'story', id: 'places', path: '/stories/story/places' },
      { kind: 'place', id: 'v1', path: '/stories/places' },
    ]);
    const unknown = await follow(UNKNOWN);
    expect([unknown.status, unknown.body.error]).toEqual([404, 'not_found']);
    await t.db.execute("UPDATE fh.person SET hidden_at = now() WHERE id = 'gus'");
    await t.db.execute('UPDATE fh.tree_version SET version = version + 1');
    expect((await follow(links[0].token)).body).toEqual(unknown.body);
    expect((await follow('not-a-token')).body).toEqual(unknown.body);
  });

  it('makes at most 30 a day for an account', async () => {
    const { t, member, admin } = await world();
    for (let i = 0; i < SHARES_PER_DAY; i++) await make(member, 'person', 'gus');
    const r = await member.post('/api/shares', { kind: 'person', id: 'gus' });
    expect([r.status, r.body.error]).toEqual([429, 'too_many_shares']);
    await make(admin, 'person', 'gus');
    t.advance(12 * HOUR); // the next day (the test clock starts at noon)
    await member.post('/api/auth/refresh');
    await make(member, 'person', 'gus');
  });
});

describe('what is kept', () => {
  it('the token only as its hash; making and stopping in the audit trail; no token, title or address in the log', async () => {
    const { t, member, admin, anon } = await world();
    const s = await make(member, 'person', 'gus');
    await anon.get(s.path);
    await anon.get(`${s.path}/image`);
    await member.get(`/api/shares/${s.token}`);
    await admin.post(`/api/shares/${s.id}/stop`);
    await anon.get(s.path);

    const sub = async (c: Client) => (await c.get('/api/me')).body.user.sub as string;
    const rows = await t.db.query('SELECT * FROM fh.share_link');
    expect(rows).toEqual([expect.objectContaining({ id: s.id, token_hash: hashToken(s.token), kind: 'person', target_id: 'gus', created_by: await sub(member), stopped_by: await sub(admin) })]);
    const log = await t.db.query('SELECT * FROM fh.change_log');
    expect(JSON.stringify([rows, log])).not.toContain(s.token);

    const entries = (await admin.get('/api/admin/audit')).body.entries.filter((e: { kind: string }) => e.kind === 'share');
    const at = new Date(t.now()).toISOString();
    const entry = { at, kind: 'share', target: s.id, reason: '', detail: { kind: 'person', id: 'gus' } };
    expect(entries).toEqual([{ ...entry, by: await sub(admin), action: 'share-stopped' }, { ...entry, by: await sub(member), action: 'share-created' }]);

    const lines = JSON.stringify(t.log);
    for (const secret of [s.token, hashToken(s.token), 'Gus', 'beekeeper', 'a0b1c2', 'abc123']) expect(lines).not.toContain(secret);
    expect(t.log.filter((l) => l.event.startsWith('share')).map((l) => [l.event, l.fields])).toEqual([['share_created', { kind: 'person' }], ['share_stopped', { kind: 'person' }]]);
    expect(t.log.filter((l) => String(l.fields?.route).startsWith('/s')).map((l) => l.fields?.route)).toEqual(['/s/:token', '/s/:token/image', '/s/:token']);
  });
});
