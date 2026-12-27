/**
 * `GET /api/pictures`: the same pictures, in the same order, as the pages work out from the whole list; a page
 * at a time; and never one that is waiting, hidden or removed, or a person who is hidden. Every person and
 * picture here is invented.
 */
import { describe, expect, it } from 'vitest';
import { ancestorsOf } from '../../../web/src/ancestry.ts';
import { profileOrder, shownPictures } from '../../../web/src/photo-kinds.ts';
import { VIEW_SHAPE } from '../src/core/viewer';
import type { LightPerson, Media } from '../src/core/types';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, fixtureRaw, inviteFor, makeApp, secondFactor, signInAdmin, signUpRelative } from './fixtures';

const shot = (id: string, people: string[], more: Partial<Media> = {}): Media => ({ id, file: `p/${id.replace(/[^a-z0-9]/g, '')}.jpg`, w: 4, h: 3, people, kind: 'photo', caption: id, ...more });

/** In the record's order. `p-wait` waits for an administrator and `p-gone` is hidden by one (`world` marks them). */
const PICTURES = (): Media[] => [
  ...fixtureRaw().media,
  shot('p-group', ['gus', 'ivy', 'tom'], { kind: 'group', year: '1975', caption: 'The Alders at Harwell' }),
  shot('p-couple', ['ned', 'ada'], { kind: 'portrait', year: 1946, caption: 'Ned and Ada' }),
  shot('p-stone', ['sam', 'eve'], { kind: 'headstone', caption: 'A stone at Leeds' }),
  shot('p-doc', ['abe'], { kind: 'document', year: 'about 1885', caption: 'A manifest' }),
  shot('p-town', ['nil'], { caption: 'The market' }),
  shot('p-attic', ['gus'], { kind: 'portrait', year: 1960, caption: 'Left out of the gallery', hidden: 1 }),
  shot('p-undated', ['gus'], { kind: 'portrait', caption: 'Gus, some year' }),
  shot('p-nobody', [], { kind: 'object', caption: 'A silver spoon' }),
  shot('p-lead', ['zed'], { kind: 'portrait', year: 1861, caption: 'Said to be Zed' }),
  shot('p-wait', ['gus', 'bea'], { caption: 'Waiting to be checked' }),
  shot('p-gone', ['gus'], { caption: 'Taken out of sight' }),
];

async function world(): Promise<{ t: TestApp; admin: Client; c: Client }> {
  const t = makeApp({ raw: { ...fixtureRaw(), media: PICTURES() } });
  // the importer takes no place: it is said on the site
  await t.db.execute("UPDATE fh.media SET place_text = 'Saint-Étienne' WHERE id = 'p-town'");
  await t.db.execute("UPDATE fh.media SET review = 'pending' WHERE id = 'p-wait'");
  await t.db.execute("UPDATE fh.media SET hidden_at = '2026-12-01T00:00:00Z' WHERE id = 'p-gone'");
  await t.db.execute("UPDATE fh.media_person SET region_x = 0.1, region_y = 0.2, region_w = 0.3, region_h = 0.3, tag_order = 1 WHERE media_id = 'p-group' AND person_id = 'ivy'");
  const admin = await signInAdmin(t);
  return { t, admin, c: await signUpRelative(t, await inviteFor(t, 'bea'), 'rel@family.test') };
}

const idsOf = (list: { id: string }[]) => list.map((x) => x.id);
const and = (query: string, more: string) => (query ? `${query}&${more}` : more);
/** Every page of a list, three at a time; each picture once. */
async function walk(c: Client, query = ''): Promise<string[]> {
  const out: string[] = [];
  for (let offset = 0; ; ) {
    const r = await c.get(`/api/pictures?${and(query, `limit=3&offset=${offset}`)}`);
    expect(r.status, query).toBe(200);
    expect(r.body.offset).toBe(offset);
    expect(r.body.pictures.length).toBeLessThanOrEqual(3);
    out.push(...idsOf(r.body.pictures));
    offset += r.body.pictures.length;
    if (offset >= r.body.total) {
      expect(out).toHaveLength(r.body.total);
      expect(new Set(out).size).toBe(out.length);
      return out;
    }
  }
}

/* ---------- the pages' own searches, as they are written there (they need a page to import) ---------- */
/** web/src/story-pictures.ts `findPictures`. */
function findPictures(all: Media[], P: Record<string, LightPerson>, people: string[], typed: string): string[] {
  const words = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const says = (m: Media): string => words([m.caption || '', ...(m.people || []).map((id) => P[id]?.name || ''), m.place || '', String(m.year || '')].join(' '));
  const want = words(typed).split(/\s+/).filter(Boolean), ours = new Set(people);
  const list = all.filter((m) => !m.hidden && want.every((w) => says(m).includes(w)));
  const near = (m: Media): number => (m.people || []).filter((id) => ours.has(id)).length;
  return idsOf(list.map((m, i) => ({ m, i, n: near(m) })).sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.m));
}
/** web/src/admin-record.ts `matchPictures`, without its cut at twelve. */
function matchPictures(all: Media[], P: Record<string, LightPerson>, q: string): string[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length ? idsOf(all.filter((m) => { const text = (m.id + ' ' + (m.caption || '') + ' ' + (m.people || []).map((x) => (P[x] ? P[x].name : x)).join(' ')).toLowerCase(); return words.every((w) => text.indexOf(w) >= 0); })) : [];
}

/** What a browser holds: the whole index and the whole list of pictures. */
async function browser(c: Client) {
  const index = (await c.get('/api/index')).body.people as LightPerson[];
  const media = (await c.get('/api/media')).body as Media[];
  return { index, media, P: Object.fromEntries(index.map((p) => [p.id, p])) };
}

const GALLERY = ['m-gus', 'p-group', 'p-couple', 'p-stone', 'p-doc', 'p-town', 'p-undated', 'p-nobody', 'p-lead'];

describe('GET /api/pictures', () => {
  it('is the Photos page: everything, each kind, and one’s ancestors, in the record’s order', async () => {
    const { c } = await world();
    const { index, media } = await browser(c);
    const of = (id: string) => index.find((p) => p.id === id);
    const first = (await c.get('/api/pictures')).body;
    expect(first).toMatchObject({ as: 'bea', total: GALLERY.length, offset: 0, inRecord: 10, rev: expect.any(Number) });
    expect(idsOf(first.pictures)).toEqual(GALLERY);
    for (const as of ['bea', 'kit', 'nil']) {
      for (const leads of [false, true]) {
        const anc = new Set(ancestorsOf(as, leads, of).map((a) => a.id));
        for (const kind of ['', 'portrait', 'group', 'paper', 'other']) {
          for (const line of [false, true]) {
            const query = [`as=${as}`, kind && `kind=${kind}`, line && 'line=ancestors', leads && 'leads=1'].filter(Boolean).join('&');
            expect(await walk(c, query), query).toEqual(idsOf(shownPictures(media, { kind, anc: line ? anc : null })));
          }
        }
      }
    }
    // by hand
    expect(await walk(c, 'kind=portrait')).toEqual(['m-gus', 'p-undated', 'p-lead']);
    expect(await walk(c, 'kind=group')).toEqual(['p-group', 'p-couple']);
    expect(await walk(c, 'kind=paper')).toEqual(['p-stone', 'p-doc', 'p-nobody']);
    expect(await walk(c, 'line=ancestors')).toEqual(['m-gus', 'p-group', 'p-couple', 'p-stone', 'p-doc', 'p-undated']);
    expect(await walk(c, 'line=ancestors&leads=1')).toEqual(['m-gus', 'p-group', 'p-couple', 'p-stone', 'p-doc', 'p-undated', 'p-lead']);
    expect((await c.get('/api/pictures?as=nil&line=ancestors')).body).toMatchObject({ total: 0, pictures: [], cast: [], inRecord: 10 });
  });

  it('is one person’s: their gallery page in the record’s order, their profile’s portrait first and by year', async () => {
    const { c } = await world();
    const { media } = await browser(c);
    for (const id of ['gus', 'ivy', 'abe', 'nil', 'kit']) {
      expect(await walk(c, `person=${id}`), id).toEqual(idsOf(shownPictures(media, { who: id })));
      expect(await walk(c, `person=${id}&order=profile`), id).toEqual(idsOf(profileOrder(shownPictures(media, { who: id }), id)));
    }
    // those left out of the gallery are on the person's own page
    expect(await walk(c, 'person=gus')).toEqual(['m-gus', 'p-group', 'p-attic', 'p-undated']);
    expect(await walk(c, 'person=gus&order=profile')).toEqual(['m-gus', 'p-attic', 'p-group', 'p-undated']);
    // by address too; a line does not narrow one person's, as on the page
    expect(await walk(c, 'person=gus-alder-1950&line=ancestors&as=nil')).toEqual(['m-gus', 'p-group', 'p-attic', 'p-undated']);
    expect(await walk(c, 'person=gus&kind=group')).toEqual(['p-group']);
    expect((await c.get('/api/pictures?person=nobody')).status).toBe(404);
  });

  it('sends who is in them, and the marks', async () => {
    const { c } = await world();
    const r = (await c.get('/api/pictures?ids=p-group,m-gus')).body;
    expect(r.pictures[0].tags).toEqual([{ personId: 'ivy', region: { x: 0.1, y: 0.2, w: 0.3, h: 0.3 }, label: null, order: 1 }]);
    expect(r.pictures[0].tags).toEqual((await c.get('/api/media/tags')).body.tags['p-group']);
    const { tags: _, ...record } = r.pictures[1];
    expect(record).toEqual(((await c.get('/api/media')).body as Media[]).find((m) => m.id === 'm-gus'));
    expect(idsOf(r.cast)).toEqual(['gus', 'ivy', 'tom']);
    expect(r.cast[0]).toMatchObject({ rel: 'Father', slug: 'gus-alder-1950' });
    expect(r.cast).toEqual((await c.get('/api/people?ids=gus,ivy,tom')).body.people);
    expect((await c.get('/api/pictures?ids=p-group&as=kit')).body.cast[0]).toMatchObject({ rel: 'Grandfather' });
  });

  it('opens at a picture: the page that holds it, its neighbours either side', async () => {
    const { c } = await world();
    const at = async (query: string) => (await c.get(`/api/pictures?limit=3&${query}`)).body;
    expect(await at('around=p-town')).toMatchObject({ offset: 3, total: GALLERY.length, pictures: [{ id: 'p-stone' }, { id: 'p-doc' }, { id: 'p-town' }] });
    expect(await at('around=m-gus')).toMatchObject({ offset: 0 });
    expect(idsOf((await at('around=p-town&offset=6')).pictures)).toEqual(['p-undated', 'p-nobody', 'p-lead']);
    // one left out of the gallery is listed where the record has it when it is the one asked for, and stays with `around`
    expect(await at('around=p-attic')).toMatchObject({ offset: 6, total: GALLERY.length + 1, pictures: [{ id: 'p-attic' }, { id: 'p-undated' }, { id: 'p-nobody' }] });
    expect(idsOf((await at('around=p-attic&offset=3')).pictures)).toEqual(['p-stone', 'p-doc', 'p-town']);
    expect(await walk(c, 'around=p-attic')).toEqual(idsOf(shownPictures((await c.get('/api/media')).body as Media[], { keep: 'p-attic' })));
    // within a person's
    expect(await at('person=gus&order=profile&around=p-undated')).toMatchObject({ offset: 3, pictures: [{ id: 'p-undated' }] });
    for (const [query, message] of [['around=p-none', 'That picture is not in the record.'], ['around=p-wait', 'That picture is not in the record.'], ['around=p-gone', 'That picture is not in the record.'], ['around=..%2Fx', 'That picture is not in the record.'], ['around=p-town&kind=group', 'That picture is not among these.']]) {
      const r = await c.get(`/api/pictures?${query}`);
      expect([r.status, r.body.message], query).toEqual([404, message]);
    }
  });

  it('gives pictures by id, in the order asked, and leaves out what it does not have', async () => {
    const { c } = await world();
    const r = (await c.get('/api/pictures?ids=p-lead,p-wait,p-attic,p-gone,p-none,m-gus,p-lead')).body;
    expect(idsOf(r.pictures)).toEqual(['p-lead', 'p-attic', 'm-gus']);
    expect(r.total).toBe(3);
  });

  it('searches as the story’s picture sheet does, and as the admin pages do', async () => {
    const { c, admin } = await world();
    const { media, P } = await browser(c);
    const found = async (query: string, who: Client = c) => walk(who, query);
    for (const typed of ['gus', 'GUS  alder', 'alder', 'saint etienne', 'Étienne', '19', 'a', 'ada ned', 'left out', 'waiting', 'zzz', 'p-group', 'm-']) {
      for (const first of [[], ['ivy', 'tom'], ['sam', 'gus']]) {
        const query = [`q=${encodeURIComponent(typed)}`, first.length ? `first=${first}` : ''].filter(Boolean).join('&');
        expect(await found(query), query).toEqual(findPictures(media, P, first, typed));
      }
      expect(await found(`all=1&q=${encodeURIComponent(typed)}`, admin), typed).toEqual(matchPictures((await admin.get('/api/media')).body, P, typed));
    }
    // the sheet as it opens: the pictures of the people in the story first
    expect(await found('first=ivy,tom')).toEqual(findPictures(media, P, ['ivy', 'tom'], ''));
    expect((await found('first=ivy,tom'))[0]).toBe('p-group');
    // by hand: accents aside, places and years; the admin's also by id, with those left out of the gallery
    expect(await found('q=etienne')).toEqual(['p-town']);
    expect(await found('q=1946')).toEqual(['p-couple']);
    expect(await found('q=left')).toEqual([]);
    expect(await found('all=1&q=left')).toEqual(['p-attic']);
    expect(await found('all=1&q=p-att')).toEqual(['p-attic']);
  });

  it('never has one that waits or is hidden, nor a hidden person, for a member or an administrator', async () => {
    const { c, admin } = await world();
    expect((await admin.post('/api/admin/hide', { kind: 'person', id: 'eve', reason: 'Asked by the family' })).status).toBe(200);
    expect((await admin.post('/api/admin/hide', { kind: 'media', id: 'p-doc', reason: 'Asked by the family' })).status).toBe(200);
    for (const who of [c, admin]) {
      for (const query of ['', 'all=1', 'person=gus', 'person=gus&order=profile', 'q=waiting', 'q=taken', 'all=1&q=manifest', 'ids=p-wait,p-gone,p-doc', 'line=ancestors', 'limit=200']) {
        const r = await who.get(`/api/pictures?${query}`);
        expect(r.status, query).toBe(200);
        const text = JSON.stringify(r.body);
        expect(text, query).not.toMatch(/p-wait|p-gone|p-doc|Waiting to be checked|"eve"|Eve Alder|Eve Quill/);
      }
      // the same list as `GET /api/media` sends to that person
      expect(await walk(who, 'all=1')).toEqual(idsOf((await who.get('/api/media')).body));
      expect((await who.get('/api/pictures?person=eve')).status).toBe(404);
      expect((await who.get('/api/pictures?as=eve')).status).toBe(404);
      expect((await who.get('/api/pictures?ids=p-stone')).body.pictures[0].people).toEqual(['sam']);
    }
  });

  it('refuses what it cannot read, and the accounts that may see nothing', async () => {
    const { t, c } = await world();
    for (const bad of ['line=cousins', 'kind=film', `q=${'x'.repeat(201)}`, 'ids=', 'ids=a%20b', `ids=${Array.from({ length: 201 }, (_, i) => `x${i}`)}`, 'first=%3Cb%3E', 'order=year', 'order=profile', 'rev=x']) {
      expect((await c.get(`/api/pictures?${bad}`)).status, bad).toBe(400);
    }
    expect((await c.get('/api/pictures?limit=9999')).body.pictures.length).toBe(GALLERY.length);
    expect((await c.get('/api/pictures?offset=999')).body).toMatchObject({ pictures: [], total: GALLERY.length, offset: 999 });
    const code = await inviteFor(t, 'ana');
    const u = new Client(t.app);
    const email = 'cousin@family.test';
    await u.post('/api/auth/register', { email, password: PASSWORD, givenName: 'Cora', familyName: 'Alder', birthSurname: 'Fenn', inviteCode: code });
    await u.post('/api/auth/confirm', { email, code: t.auth.lastCode(email), password: PASSWORD });
    expect((await u.get('/api/pictures')).status).toBe(401);
    await secondFactor(t, u, email, await u.post('/api/auth/login', { email, password: PASSWORD }));
    const r = await u.get('/api/pictures');
    expect([r.status, r.body.error]).toEqual([403, 'identity_required']);
  });

  it('answers 304 until the record, the question or the view changes, and reads again for a newer rev', async () => {
    const { t, admin, c } = await world();
    const url = '/api/pictures?person=gus';
    const first = await c.get(url);
    const etag = first.headers.etag;
    expect(etag).toMatch(new RegExp(`^"k${VIEW_SHAPE}-v`));
    expect(first.headers['cache-control']).toBe('private, no-cache');
    const same = { headers: { 'if-none-match': etag } };
    const again = await c.get(url, same);
    expect([again.status, again.raw.body]).toEqual([304, undefined]);
    for (const other of [`${url}&as=kit`, `${url}&limit=2`, `${url}&order=profile`, '/api/pictures?person=ivy']) expect((await c.get(other, same)).status, other).toBe(200);
    await admin.post('/api/admin/hide', { kind: 'media', id: 'p-group', reason: 'Asked by the family' });
    const after = await c.get(`${url}&rev=${first.body.rev + 1}`, same);
    expect(after.status).toBe(200);
    expect(after.body.rev).toBeGreaterThan(first.body.rev);
    expect(idsOf(after.body.pictures)).not.toContain('p-group');
    expect(t.log.filter((l) => l.event === 'error')).toEqual([]);
  });
});
