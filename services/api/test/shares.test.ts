/**
 * Share links (core/shares.ts, routes/shares.ts): what an outsider holding a link can read and for how
 * long, that a link which shows nothing cannot be told from one that never was, who may make and stop
 * one, and that neither the logs nor the database ever hold the token.
 */
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import type { ApiGatewayV2Event } from '../src/http';
import { fromApiGatewayV2, gzipResult, toApiGatewayV2 } from '../src/http';
import { cardBackground, cardFiles, cardType } from '../src/core/card-art';
import { previewImage, runPreviewJob } from '../src/core/images';
import { PREVIEW_MAX_BYTES } from '../src/core/share-card';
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
    // without a picture of its own it has a card all the same, of its words alone; every card is stated at one size
    expect([tag(html, 'og:image'), tag(html, 'og:image:width'), tag(html, 'og:image:height')]).toEqual([`${plain.url}/image`, '1200', '630']);
    expect((await anon.get(`${plain.path}/image`)).headers['content-type']).toBe('image/jpeg');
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

describe('the card', () => {
  /** A plain magenta picture: a colour nothing else on a card has, so that its edges can be found. */
  const plain = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#e010d0' } }).jpeg({ quality: 95 });
  const WORDS = { site: 'The Alder family', title: 'Abel Rowan (1915 – 1955)', description: 'Kept bees above the mill, and mended every clock in the valley.' };
  type Box = { left: number; top: number; width: number; height: number };

  /** Where the pixels are that `is` picks out, or null when there are none; `within`: columns looked at. */
  async function find(card: Buffer, is: (r: number, g: number, b: number, at: number) => boolean, within: [number, number] = [0, 1200]): Promise<Box | null> {
    const { data, info } = await sharp(card).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([1200, 630, 3]);
    let [l, t, r, b] = [1200, 630, -1, -1];
    for (let y = 0; y < 630; y++) for (let x = within[0]; x < within[1]; x++) {
      const i = (y * 1200 + x) * 3;
      if (is(data[i], data[i + 1], data[i + 2], i)) [l, t, r, b] = [Math.min(l, x), Math.min(t, y), Math.max(r, x), Math.max(b, y)];
    }
    return r < 0 ? null : { left: l, top: t, width: r - l + 1, height: b - t + 1 };
  }
  const picture = (card: Buffer): Promise<Box | null> => find(card, (r, g, b) => r > 170 && g < 90 && b > 150);
  /** The bright letters: brighter than anything the darkened photograph has. */
  const letters = (card: Buffer, to = 1200): Promise<Box | null> => find(card, (r, g, b) => r > 185 && g > 185 && b > 170, [0, to]);
  const near = (got: Box | null, want: Partial<Box>) => {
    for (const [k, v] of Object.entries(want)) expect(Math.abs((got?.[k as keyof Box] ?? -999) - v), `${k} of ${JSON.stringify(got)}, not ${v}`).toBeLessThanOrEqual(3);
  };
  const jpeg = async (input: Buffer | null, words: typeof WORDS | null = WORDS): Promise<Buffer> => (await previewImage(input, words)).jpeg;

  it('has the whole picture on the right, whatever its shape, on its paper, and the words clear of it on the left', async () => {
    for (const [w, h, want] of [
      [900, 900, { left: 679, top: 95, width: 440, height: 440 }], // a portrait
      [2000, 1000, { left: 619, top: 190, width: 500, height: 250 }], // a wide cover
      [600, 1800, { left: 898, top: 75, width: 160, height: 480 }], // a tall document, in the middle of its column
      [150, 150, { left: 866, top: 203, width: 225, height: 225 }], // a small one: half as large again, no more
    ] as const) {
      const card = await jpeg(await plain(w, h).toBuffer());
      near(await picture(card), want);
      const words = await letters(card, want.left - 9 - 40);
      near(words, { left: 72 });
      expect(words!.height).toBeGreaterThan(150);
      // the space between the two is the photograph alone
      expect(await letters((await sharp(card).composite([{ input: { create: { width: want.left - 9 - 40, height: 630, channels: 3, background: '#000' } }, left: 0, top: 0 }]).jpeg({ quality: 95 }).toBuffer()), want.left - 15)).toBeNull();
      // the paper around it
      const { data } = await sharp(card).extract({ left: want.left - 6, top: 315, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
      expect(Math.min(...data)).toBeGreaterThan(200);
    }
    // stored on its side with a tag that turns it upright: tall, and enlarged by its upright size
    near(await picture(await jpeg(await plain(300, 100).withMetadata({ orientation: 6 }).toBuffer())), { width: 150, height: 450 });
  });

  it('has the words alone when there is no picture, and the picture alone when there are no words', async () => {
    const words = await jpeg(null);
    near(await letters(words), { left: 100 });
    expect((await letters(words))!.width).toBeGreaterThan(500);
    near(await picture(await jpeg(await plain(900, 900).toBuffer(), null)), { left: 380, top: 95, width: 440, height: 440 });
    await expect(jpeg(null, null)).rejects.toThrow('NothingToDraw');
  });

  it('is drawn on the photograph of the site’s own card', async () => {
    const card = await sharp(await jpeg(null)).raw().toBuffer();
    const { data } = await cardBackground();
    // along the bottom, where no words are
    let off = 0;
    for (let i = 600 * 1200 * 3; i < data.length; i++) off += Math.abs(card[i] - data[i]);
    expect(off / (30 * 1200 * 3)).toBeLessThan(6);
  });

  it('wraps and shortens what is long, always inside the margins', async () => {
    const long = { site: 'The Rowan, Linden, Thorne, Sedge, Voss and Alder family history, with all their cousins', title: 'What the ledger says and what it leaves out, being forty years of a shop as told by all of the people who swept it', description: 'Every debt was written down, and every debt forgiven was written down twice. '.repeat(3) };
    const square = await plain(900, 900).toBuffer();
    const { jpeg: card, lines } = await previewImage(square, long);
    expect(lines).toBe(8); // the site, three of the title, four of the text
    const b = (await letters(card, 660))!;
    near(b, { left: 72 });
    expect(b.left + b.width).toBeLessThanOrEqual(612);
    expect([b.top > 40, b.top + b.height < 590]).toEqual([true, true]);
    // one word longer than the card
    const word = (await letters(await jpeg(square, { site: 'x', title: 'Ab'.repeat(60), description: 'y'.repeat(200) }), 660))!;
    expect(word.left + word.width).toBeLessThanOrEqual(612);
  });

  it('draws accents, marks and other alphabets, and leaves out what its fonts lack without failing', async () => {
    const { display } = cardType()!;
    expect(display.drawable('Łucja Žofie Ångström & Søn')).toBe('Łucja Žofie Ångström & Søn');
    expect(display.drawable('Tom "Tam" O\'Voss')).toBe('Tom “Tam” O’Voss');
    expect(display.drawable('Анна Ελένη')).toBe('Анна Ελένη');
    expect(display.drawable('李 Voss 🌳\u0000\ud800')).toBe('Voss');
    expect(display.drawable('李明 (1890 – 1960)')).toBe('');
    // an accented letter is drawn with its accent, a letter is not drawn as nothing
    expect(display.path('é', 0, 0, 100).length).toBeGreaterThan(display.path('e', 0, 0, 100).length);
    for (const title of ['<b>&"\'</b>', '李明', '\u0000\ud800', 'e\u0301\u0302\u0303', '']) {
      const { jpeg: card, lines } = await previewImage(await plain(300, 300).toBuffer(), { ...WORDS, title });
      expect((await sharp(card).metadata()).format).toBe('jpeg');
      expect(lines).toBeGreaterThanOrEqual(3);
    }
    // nothing at all that can be drawn, and no picture: the site's own card says more (routes/shares.ts)
    await expect(jpeg(null, { site: '', title: '李明', description: '' })).rejects.toThrow('NothingToDraw');
  });

  it('takes grey pictures and see-through ones, and stays under 300 kB even for the busiest', async () => {
    const grey = await sharp({ create: { width: 90, height: 60, channels: 3, background: '#808080' } }).greyscale().jpeg().toBuffer();
    const clear = await sharp({ create: { width: 90, height: 60, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    for (const input of [grey, clear]) expect((await sharp(await jpeg(input)).metadata()).width).toBe(1200);
    const noise = await sharp({ create: { width: 1200, height: 1000, channels: 3, background: '#000', noise: { type: 'gaussian', mean: 128, sigma: 90 } } }).jpeg({ quality: 95 }).toBuffer();
    expect((await jpeg(noise)).length).toBeLessThanOrEqual(PREVIEW_MAX_BYTES);
  });

  it('of a person is made from the whole picture the portrait was cut from, else from the portrait', async () => {
    const { t, member, anon } = await world();
    await t.blobs.putBytes('media/abc123.jpg', await plain(600, 1800).toBuffer(), 'image/jpeg');
    await t.blobs.putBytes('media/a0b1c2.jpg', await plain(200, 200).toBuffer(), 'image/jpeg');
    const s = await make(member, 'person', 'gus');
    const card = async () => picture(Buffer.from((await anon.get(`${s.path}/image`)).raw.bytes as Uint8Array));
    near(await card(), { width: 160, height: 480 });
    // the whole picture is not one the site can serve
    await t.db.execute("UPDATE fh.media SET s3_key = 'media/not servable.png' WHERE id = 'm-gus'");
    await t.db.execute('UPDATE fh.tree_version SET version = version + 1');
    near(await card(), { width: 300, height: 300 });
  });

  it('says what the preview says: the image function is given the site’s name and the preview’s own words', async () => {
    const { t, member, anon } = await world();
    const jobs: unknown[] = [];
    const s = await make(member, 'person', 'gus');
    const plain = await make(member, 'person', 'tom');
    const real = t.app.deps.images!.preview;
    t.app.deps.images!.preview = (job) => (jobs.push(job), real(job));
    await anon.get(`${s.path}/image`);
    await anon.get(`${plain.path}/image`);
    expect(jobs).toEqual([
      { kind: 'preview', sourceKey: 'media/abc123.jpg', words: { site: 'Alder', title: s.preview.title, description: s.preview.description } },
      { kind: 'preview', sourceKey: null, words: { site: 'Alder', title: 'Tom Alder', description: 'On the Alder family site' } },
    ]);
    // the key is checked by the function as well
    await expect(runPreviewJob(t.blobs, { kind: 'preview', sourceKey: 'uploads/quarantine/x.jpg' })).rejects.toThrow('BadImageJob');
  });

  it('finds its photograph and both fonts, and reports them by file name and number alone', () => {
    expect(cardFiles()).toEqual({ photo: true, fonts: [{ file: 'fonts/IMFellEnglish-Regular.ttf', characters: 352 }, { file: 'fonts/SourceSerif4-Regular.ttf', characters: 920 }], words: true });
  });

  it('without a font it is the picture on the background', async () => {
    vi.resetModules();
    vi.doMock('node:fs', async (original) => {
      const real = await original<typeof import('node:fs')>();
      return { ...real, existsSync: (p: string) => !p.endsWith('.ttf') && real.existsSync(p) };
    });
    try {
      const { previewImage: bare } = await import('../src/core/images');
      const { cardFiles: found } = await import('../src/core/card-art');
      expect(found()).toMatchObject({ photo: true, words: false });
      const { jpeg: card, lines } = await bare(await plain(900, 900).toBuffer(), WORDS);
      expect(lines).toBe(0);
      near(await picture(card), { left: 380, width: 440 });
      expect(await letters(card, 360)).toBeNull();
    } finally {
      vi.doUnmock('node:fs');
      vi.resetModules();
    }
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

  it('a picture that waits for review, or is hidden, is never shown: the card is the one of a person who has none', async () => {
    const { t, member, anon } = await world();
    const s = await make(member, 'person', 'gus');
    const image = async (): Promise<Buffer> => Buffer.from((await anon.get(`${s.path}/image`)).raw.bytes as Uint8Array);
    const { jpeg: without } = await previewImage(null, { site: 'Alder', title: 'Gus Alder (1950 – 2015)', description: 'A beekeeper.' });
    expect((await image()).equals(without)).toBe(false);
    for (const set of ["review = 'pending'", "review = 'approved', hidden_at = now()"]) {
      await t.db.execute(`UPDATE fh.media SET ${set} WHERE id = 'm-gus'`);
      await t.db.execute('UPDATE fh.tree_version SET version = version + 1');
      // to the byte: nothing tells that there is a picture the family cannot see
      expect((await image()).equals(without)).toBe(true);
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
