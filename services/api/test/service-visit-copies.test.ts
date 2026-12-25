/**
 * Service by war, places to see and the saved copies of sources, through the router on the in-memory
 * implementations: `GET /api/service`, `GET /api/visit`, `GET /api/sources/{n}/copy`, and what the
 * person and sources routes add.
 */
import { describe, expect, it } from 'vitest';
import { COPY_PATH_RE, copyDelivery, copyPath, readCopies } from '../src/core/copies';
import { buildSnapshot } from '../src/core/snapshot';
import { Client, fixtureCopies, fixtureRaw, fixtureService, fixtureVisit, makeApp, signInAdmin, reimport } from './fixtures';

const fullRaw = () => ({ ...fixtureRaw(), service: fixtureService(), visit: fixtureVisit(), copies: fixtureCopies() });

describe('GET /api/service', () => {
  it('needs a session', async () => {
    const t = makeApp({ extras: true });
    const r = await new Client(t.app).get('/api/service');
    expect(r.status).toBe(401);
    expect(r.body.error).toBe('unauthorized');
  });

  it('serves the built entries joined to the people and sources of the record as it is now', async () => {
    const t = makeApp({ extras: true });
    const c = await signInAdmin(t);
    const r = await c.get('/api/service');
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    // the entry for someone who has left the record is dropped; names come from the record, not the file
    expect(r.body.entries.map((e: { id: string }) => e.id)).toEqual(['s1', 's2', 's4']);
    expect(r.body.entries[0]).toMatchObject({ person: 'sam', name: 'Sam Alder', years: '1890 – 1960', gen: 4, war: 'civil-war', sg: 'union', grade: 'confirmed', src: [1, 5] });
    expect(r.body.entries[2]).toMatchObject({ person: null, name: 'Al Marsh', via: 'ivy', viaName: 'Ivy Alder' });
    // wars keep their order and are recounted; a war nobody is left in goes
    expect(r.body.wars.map((w: { id: string; count: number }) => [w.id, w.count])).toEqual([['civil-war', 2], ['world-war-2', 1]]);
    expect(r.body.people).toBe(3);
    expect(r.body.checked).toBe(7);
    expect(r.body.likeness.map((l: { id: string }) => l.id)).toEqual(['sam']);
    // the cited source records come with it, carrying copy kinds but never archive paths
    expect(r.body.sources.map((s: { n: number }) => s.n)).toEqual([1, 2, 5]);
    expect(r.body.sources[0].copy).toEqual(['text', 'file', 'pdf', 'wayback']);
    expect(JSON.stringify(r.body)).not.toContain('sources/0001');
  });

  it('is 404 for a signed-in caller while the data build predates it', async () => {
    const t = makeApp();
    const c = await signInAdmin(t);
    expect((await c.get('/api/service')).status).toBe(404);
    expect((await c.get('/api/visit')).status).toBe(404);
    // and the rest of the record is unaffected
    const p = await c.get('/api/people/sam');
    expect(p.status).toBe(200);
    expect(p.body.service).toEqual([]);
    expect(p.body.visit).toEqual([]);
  });

  it('appears once an import has brought it', async () => {
    const t = makeApp();
    const c = await signInAdmin(t);
    expect((await c.get('/api/service')).status).toBe(404);
    // the next import of the research brings the service records
    await reimport(t, { ...fixtureRaw(), service: fixtureService() });
    expect((await c.get('/api/service')).status).toBe(200);
  });
});

describe('GET /api/visit', () => {
  it('needs a session', async () => {
    const t = makeApp({ extras: true });
    expect((await new Client(t.app).get('/api/visit')).status).toBe(401);
  });

  it('serves places to see with related people limited to the record and pictures to media that exist', async () => {
    const t = makeApp({ extras: true });
    const c = await signInAdmin(t);
    const r = await c.get('/api/visit');
    expect(r.status).toBe(200);
    expect(r.body.regions.map((x: { id: string }) => x.id)).toEqual(['US-WA', 'US-PA']);
    const [grave, monument] = r.body.entries;
    expect(grave).toMatchObject({ id: 'v1', near_home: 1, media: 'm-gus', relevance: 'names' });
    expect(grave.people).toEqual([{ id: 'gus', name: 'Gus Alder', years: '1950 – 2015', rel: '' }]);
    expect(monument.media).toBeUndefined();
    expect(monument.url).toBe(''); // only http(s) links are passed on
    expect(r.body.graves).toHaveLength(1);
    expect(r.body.graves[0].people.map((p: { id: string }) => p.id)).toEqual(['abe']);
    expect(r.body.unplaced).toBe(3);
  });
});

describe('GET /api/people/{id}', () => {
  it('carries the service entries and places to see for that person', async () => {
    const t = makeApp({ extras: true });
    const c = await signInAdmin(t);
    const sam = await c.get('/api/people/sam');
    expect(sam.body.service.map((e: { id: string }) => e.id)).toEqual(['s1']);
    expect(sam.body.visit.map((e: { id: string }) => e.id)).toEqual(['v2']);
    // a relative without a profile is shown on the profile that mentions them
    const ivy = await c.get('/api/people/ivy');
    expect(ivy.body.service.map((e: { name: string }) => e.name)).toEqual(['Al Marsh']);
    const gus = await c.get('/api/people/gus');
    expect(gus.body.visit.map((e: { id: string }) => e.id)).toEqual(['v1']);
    expect(gus.body.sources.find((s: { n: number }) => s.n === 1).copy).toEqual(['text', 'file', 'pdf', 'wayback']);
    expect(gus.body.sources.find((s: { n: number }) => s.n === 2).copy).toEqual(['text']);
  });
});

describe('GET /api/sources', () => {
  it('says which copies each source has and counts saved and link-only sources', async () => {
    const t = makeApp({ extras: true });
    const c = await signInAdmin(t);
    const r = await c.get('/api/sources');
    expect(r.status).toBe(200);
    const byN = Object.fromEntries(r.body.sources.map((s: { n: number; copy?: string[] }) => [s.n, s.copy]));
    expect(byN).toEqual({ 1: ['text', 'file', 'pdf', 'wayback'], 2: ['text'], 5: undefined });
    expect(r.body.saved).toBe(2);
    expect(r.body.linkOnly).toBe(1);
    expect(JSON.stringify(r.body)).not.toMatch(/sources\/000|passwd|secrets/);
  });

  it('counts a copy kept outside the archive as saved, and a source without a link as neither', () => {
    const raw = fullRaw();
    raw.sources.push({ n: 6, title: 'Kept by hand', url: 'https://example.org/kept', kept: 1 }, { n: 7, title: 'A book on a shelf' });
    const snap = buildSnapshot(raw, [], 'e');
    expect(snap.copyCounts).toEqual({ saved: 3, linkOnly: 1 });
    expect(snap.sourceByN.get(6)?.copy).toBeUndefined();
  });
});

describe('GET /api/sources/{n}/copy', () => {
  it('needs a session', async () => {
    const t = makeApp({ extras: true });
    const r = await new Client(t.app).get('/api/sources/1/copy?kind=text');
    expect(r.status).toBe(401);
    expect(r.headers.location).toBeUndefined();
  });

  it('is 404 for a source that is not in the record', async () => {
    const t = makeApp({ extras: true });
    const c = await signInAdmin(t);
    for (const n of ['3', '999999', '0', 'abc', '1e0', '-1', '1.0', '12345678']) {
      const r = await c.get(`/api/sources/${n}/copy?kind=text`);
      expect(r.status, n).toBe(404);
      expect(r.body.error, n).toBe('not_found');
    }
  });

  it('is 404 no_copy for a source without a copy, or without that kind of copy', async () => {
    const t = makeApp({ extras: true });
    const c = await signInAdmin(t);
    const none = await c.get('/api/sources/5/copy?kind=text');
    expect(none.status).toBe(404);
    expect(none.body.error).toBe('no_copy');
    const wrongKind = await c.get('/api/sources/2/copy?kind=pdf');
    expect(wrongKind.status).toBe(404);
    expect(wrongKind.body.error).toBe('no_copy');
  });

  it('is 404 no_copy for every source while the snapshot has no copy list, or the archive is not configured', async () => {
    const older = makeApp();
    expect((await (await signInAdmin(older)).get('/api/sources/1/copy?kind=text')).body.error).toBe('no_copy');
    const noArchive = makeApp({ extras: true, archive: false });
    const r = await (await signInAdmin(noArchive)).get('/api/sources/1/copy?kind=text');
    expect(r.status).toBe(404);
    expect(r.body.error).toBe('no_copy');
  });

  it('refuses a kind that is not one of the four', async () => {
    const t = makeApp({ extras: true });
    const c = await signInAdmin(t);
    for (const q of ['', '?kind=', '?kind=html', '?kind=FILE', '?kind=file%2Ftext', '?kind=..%2F..%2Fdata%2Fpeople.json', '?kind=__proto__', '?kind=constructor']) {
      const r = await c.get(`/api/sources/1/copy${q}`);
      expect(r.status, q).toBe(400);
      expect(r.headers.location, q).toBeUndefined();
    }
  });

  it('redirects each kind to a short-lived link into the archive bucket, with a type and disposition that cannot render a page', async () => {
    const t = makeApp({ extras: true });
    const c = await signInAdmin(t);
    const expected: Record<string, { key: string; type: string; disposition: string }> = {
      file: { key: 'sources/0001-parish-register.html', type: 'application/octet-stream', disposition: 'attachment; filename="0001-parish-register.html"' },
      text: { key: 'sources/0001-parish-register.txt', type: 'text/plain; charset=utf-8', disposition: 'inline; filename="0001-parish-register.txt"' },
      pdf: { key: 'sources/0001-parish-register.pdf', type: 'application/pdf', disposition: 'inline; filename="0001-parish-register.pdf"' },
      wayback: { key: 'sources/0001-parish-register.wayback.html', type: 'application/octet-stream', disposition: 'attachment; filename="0001-parish-register.wayback.html"' },
    };
    for (const [kind, want] of Object.entries(expected)) {
      const r = await c.get(`/api/sources/1/copy?kind=${kind}`);
      expect(r.status, kind).toBe(302);
      const url = new URL(r.headers.location);
      expect(url.host, kind).toBe('archive.invalid'); // the archive bucket, not the data bucket
      expect(url.pathname, kind).toBe('/' + want.key);
      expect(url.searchParams.get('X-Expires'), kind).toBe('300');
      expect(url.searchParams.get('X-Date'), kind).toBe(String(Math.floor(t.now() / 1000)));
      expect(url.searchParams.get('response-content-type'), kind).toBe(want.type);
      expect(url.searchParams.get('response-content-disposition'), kind).toBe(want.disposition);
      expect(r.headers['cache-control'], kind).toBe('private, no-store');
      expect(r.headers['x-content-type-options'], kind).toBe('nosniff');
      expect(r.raw.body, kind).toBeUndefined();
    }
  });

  it('never takes a path from the client: extra parameters and odd paths cannot reach another file', async () => {
    const t = makeApp({ extras: true });
    const c = await signInAdmin(t);
    const own = '/sources/0002-census.txt';
    for (const q of ['&path=sources/0001-parish-register.html', '&file=../../data/people.json', '&key=media/abc123.jpg', '&n=1', '&kind=file']) {
      const r = await c.get(`/api/sources/2/copy?kind=text${q}`);
      // URLSearchParams keeps the last `kind`; `kind=file` then names a copy source 2 does not have
      if (q === '&kind=file') {
        expect(r.status).toBe(404);
        continue;
      }
      expect(r.status, q).toBe(302);
      expect(new URL(r.headers.location).pathname, q).toBe(own);
    }
    for (const path of ['/api/sources/2%2F..%2F1/copy?kind=text', '/api/sources/..%2F..%2Fdata/copy?kind=text', '/api/sources/1/copy/extra?kind=text', '/api/sources/1%00/copy?kind=text']) {
      const r = await c.get(path);
      expect(r.status, path).toBe(404);
      expect(r.headers.location, path).toBeUndefined();
    }
  });

  it('ignores a path in the snapshot that is not a plain file under sources/', async () => {
    const t = makeApp({ extras: true });
    const c = await signInAdmin(t);
    // source 2 lists `file: ../data/people.json`; source 5 lists a traversal, an absolute path and a media key
    expect((await c.get('/api/sources/2/copy?kind=file')).body.error).toBe('no_copy');
    for (const kind of ['file', 'text', 'pdf', 'wayback']) expect((await c.get(`/api/sources/5/copy?kind=${kind}`)).body.error, kind).toBe('no_copy');
    const s5 = (await c.get('/api/sources?q=ledger')).body.sources[0];
    expect(s5.n).toBe(5);
    expect(s5.copy).toBeUndefined();
  });
});

describe('core/copies', () => {
  it('accepts only one file directly under sources/', () => {
    for (const ok of ['sources/0001-a.html', 'sources/0030-a.rendered.html', 'sources/a_b-c.1.txt', 'cache/linden-voss/yp-census.txt']) expect(copyPath(ok), ok).toBe(ok);
    for (const bad of ['cache/a.txt', 'cache/linden-voss/a.html', 'cache/../sources/a.txt', 'cache/Voss/a.txt', 'cache/voss/b/a.txt', 'cache/voss/.a.txt']) expect(copyPath(bad), bad).toBeNull();
    for (const bad of ['sources/', 'sources/../x', 'sources/a/b.txt', '/sources/a.txt', 'sources/.hidden', 'sources/a..b.txt', 'data/people.json', 'sources/a b.txt', 'sources/a%2Fb', 'sources\\a.txt', '', null, 7, {}]) {
      expect(copyPath(bad), String(bad)).toBeNull();
    }
    expect(COPY_PATH_RE.test('sources/' + 'a'.repeat(200))).toBe(false);
  });

  it('reads the copy list defensively', () => {
    expect(readCopies(null).size).toBe(0);
    expect(readCopies([{ file: 'sources/a.html' }]).size).toBe(0);
    const m = readCopies(fixtureCopies());
    expect([...m.keys()]).toEqual([1, 2]);
    expect(m.get(2)).toEqual({ text: 'sources/0002-census.txt' });
  });

  it('delivers text, PDFs and images inline and everything else as a download', () => {
    expect(copyDelivery('sources/a.txt')).toEqual({ contentType: 'text/plain; charset=utf-8', disposition: 'inline; filename="a.txt"' });
    expect(copyDelivery('sources/a.json').contentType).toBe('text/plain; charset=utf-8');
    expect(copyDelivery('sources/a.PDF').contentType).toBe('application/pdf');
    expect(copyDelivery('sources/a.jpg').contentType).toBe('image/jpeg');
    for (const f of ['a.html', 'a.rendered.html', 'a.htm', 'a.svg', 'a.xml', 'a.xhtml', 'a', 'a.wayback.html']) {
      const d = copyDelivery('sources/' + f);
      expect(d.contentType, f).toBe('application/octet-stream');
      expect(d.disposition, f).toMatch(/^attachment; filename="/);
    }
    expect(copyDelivery('sources/a"b\r\n.html').disposition).toBe('attachment; filename="a_b__.html"');
  });
});
