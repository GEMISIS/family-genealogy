/**
 * The administrators' side of the record: people, links, sources and their files, citations,
 * hiding and removing for good (every stored version of a file included), the change log and undo.
 */
import { describe, expect, it } from 'vitest';
import type { TestApp } from './fixtures';
import { Client, goodSources, inviteFor, makeApp, signInAdmin, signUpRelative, uploadFile } from './fixtures';

async function world(extras = true) {
  const t = makeApp({ extras, memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const member = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  return { t, admin, member };
}
const count = async (t: TestApp, sql: string, params: unknown[] = []) => Number((await t.db.query<{ n: number }>(`SELECT count(*) AS n FROM ${sql}`, params))[0].n);

describe('admin routes are for administrators only', () => {
  it('refuses a member and an anonymous caller on every one of them', async () => {
    const { t, member } = await world();
    const calls: [string, string, unknown?][] = [
      ['GET', '/api/admin/people?q=gus'], ['GET', '/api/admin/people/gus'], ['POST', '/api/admin/people', { person: { name: 'New Person' } }], ['PATCH', '/api/admin/people/gus', { fields: { years: 'x' } }],
      ['POST', '/api/admin/people/nil/merge', { into: 'gus', reason: 'same' }], ['GET', '/api/admin/links/unsourced'], ['POST', '/api/admin/links', { childId: 'nil', parentId: 'hal' }],
      ['PATCH', '/api/admin/links/gus/ned', { grade: 'rejected' }], ['DELETE', '/api/admin/links/gus/ned'], ['POST', '/api/admin/partnerships', { a: 'nil', b: 'bea' }], ['DELETE', '/api/admin/partnerships/gus~ivy'],
      ['POST', '/api/admin/sources', { title: 'A source', url: 'https://example.org/x' }], ['PATCH', '/api/admin/sources/1', { title: 'Changed' }], ['POST', '/api/admin/sources/1/files', { uploadId: 'u1' }],
      ['POST', '/api/admin/citations', { source: 1, childId: 'gus', parentId: 'ned' }], ['DELETE', '/api/admin/citations/x'], ['GET', '/api/admin/hidden'],
      ['POST', '/api/admin/hide', { kind: 'person', id: 'nil', reason: 'r' }], ['POST', '/api/admin/unhide', { kind: 'person', id: 'nil' }], ['POST', '/api/admin/remove', { kind: 'person', id: 'nil', reason: 'r' }],
      ['GET', '/api/admin/changes'], ['POST', '/api/admin/changes/x/undo'], ['GET', '/api/admin/users/unlinked'], ['GET', '/api/admin/identity'], ['GET', '/api/admin/contributions'], ['GET', '/api/admin/notices'],
    ];
    const before = [await count(t, 'fh.person'), await count(t, 'fh.parent_link'), await count(t, 'fh.change_log')];
    for (const [method, path, body] of calls) {
      expect((await member.send(method, path, body)).status, `${method} ${path}`).toBe(403);
      expect((await new Client(t.app).send(method, path, body)).status, `${method} ${path}`).toBe(401);
    }
    expect([await count(t, 'fh.person'), await count(t, 'fh.parent_link'), await count(t, 'fh.change_log')]).toEqual(before);
    expect((await member.get('/api/people/nil')).status).toBe(200);
  });
});

describe('people', () => {
  it('creates and edits a person as real rows, with a change-log entry each, through the same gate as a suggestion\'s patch', async () => {
    const { t, admin, member } = await world();
    const adminSub = (await admin.get('/api/me')).body.user.sub;
    const made = (await admin.post('/api/admin/people', { person: { name: 'Odo Alder', sex: 'M', parents: ['ned', 'ada'], born: { d: '1953', p: 'Leeds, England' }, src: [1] } })).body.person;
    expect(made).toMatchObject({ id: 'odo-alder', name: 'Odo Alder', parents: ['ned', 'ada'], src: [1] });
    expect((await member.get('/api/people/odo-alder')).body.person).toMatchObject({ name: 'Odo Alder', born: { d: '1953', p: 'Leeds, England' } });
    expect((await member.get('/api/search?q=odo')).body.total).toBe(1);
    expect(await count(t, "fh.parent_link WHERE child_id = 'odo-alder'")).toBe(2);
    // a second person of the same name gets an id of their own
    expect((await admin.post('/api/admin/people', { person: { name: 'Odo Alder' } })).body.person.id).toMatch(/^odo-alder-[0-9a-f]{4}$/);
    for (const person of [{}, { name: '' }, { name: 'X', parents: ['nobody'] }, { name: 'X', photo: 'p/x.jpg' }, { name: 'X', id: 'gus' }, { name: 'X', nonsense: 1 }]) {
      expect((await admin.post('/api/admin/people', { person })).status, JSON.stringify(person)).toBe(400);
    }
    const edited = (await admin.patch('/api/admin/people/odo-alder', { fields: { years: '1953 – 2010', died: { d: '2010' }, src: [1, 2] }, names: { birthSurname: 'Alder', given: 'Odo' }, reason: 'Found the burial' })).body.person;
    expect(edited).toMatchObject({ years: '1953 – 2010', died: { d: '2010' }, src: [1, 2] });
    expect((await admin.patch('/api/admin/people/odo-alder', { fields: { parents: ['kit'] } })).status).toBe(200); // kit is no descendant of odo
    expect((await admin.patch('/api/admin/people/ned', { fields: { parents: ['gus'] } })).status).toBe(400); // a descendant cannot become a parent
    expect((await admin.patch('/api/admin/people/nobody', { fields: { years: 'x' } })).status).toBe(404);
    const detail = (await admin.get('/api/admin/people/odo-alder')).body;
    expect(detail).toMatchObject({ names: { given: 'Odo', surname: 'Alder', birthSurname: 'Alder' }, hidden: false, account: null });
    const log = (await admin.get('/api/admin/changes?table=person&row=odo-alder')).body.changes;
    expect(log.map((c: { action: string }) => c.action)).toEqual(['update', 'update', 'create']);
    expect(log[1]).toMatchObject({ by: adminSub, reason: 'Found the burial', before: expect.objectContaining({ src: [1] }), after: expect.objectContaining({ src: [1, 2] }) });
  });

  it('merges two rows that are the same person: links, events, citations and pictures move, the other row goes', async () => {
    const { t, admin, member } = await world();
    // a duplicate of gus, with a child, a spouse, a source and a timeline line of its own
    await admin.post('/api/admin/people', { person: { id: 'gus-2', name: 'Augustus Alder', sex: 'M', parents: ['ned'], spouses: [{ id: 'ivy', m: '1974' }, { id: 'nil' }], src: [2, 5], died: { d: '2015', p: 'York, England' }, lived: 'Harrogate', timeline: [{ d: '1971', t: 'Apprenticed', s: [5] }] } });
    await admin.post('/api/admin/people', { person: { id: 'dup-child', name: 'Dee Alder', parents: ['gus-2'] } });
    expect((await admin.post('/api/admin/people/gus-2/merge', { into: 'gus' })).body.error).toBe('reason_required');
    expect((await admin.post('/api/admin/people/gus-2/merge', { into: 'gus-2', reason: 'x' })).status).toBe(400);
    const merged = (await admin.post('/api/admin/people/gus-2/merge', { into: 'gus', reason: 'The same man in two branches' })).body.merged;
    expect(merged).toMatchObject({ into: 'gus', removed: 'gus-2' });
    expect((await member.get('/api/people/gus-2')).status).toBe(404);
    const gus = (await member.get('/api/people/gus')).body.person;
    expect(gus.name).toBe('Gus Alder');
    expect(gus.aka).toContain('Augustus Alder');
    expect(gus.parents).toEqual(['ned', 'ada']); // the link both had is there once
    expect(gus.spouses.map((s: { id: string }) => s.id).sort()).toEqual(['ivy', 'nil']);
    expect(gus.src).toEqual([1, 2, 5]);
    expect(gus.lived).toBe('Harrogate'); // what the kept row lacked
    expect(gus.died).toEqual({ d: '2015', p: 'York, England' }); // what it had stays
    expect(gus.timeline.map((x: { t: string }) => x.t)).toEqual(['Born in Leeds', 'Apprenticed']);
    expect((await member.get('/api/people/dup-child')).body.person.parents).toEqual(['gus']);
    expect(await count(t, "fh.parent_link WHERE child_id = 'gus-2' OR parent_id = 'gus-2'")).toBe(0);
    expect(await count(t, "fh.partnership WHERE person_a_id = 'gus-2' OR person_b_id = 'gus-2'")).toBe(0);
    const log = (await admin.get('/api/admin/changes?table=person&row=gus')).body.changes[0];
    expect(log).toMatchObject({ action: 'merge', reason: 'The same man in two branches', canUndo: false });
    expect((await admin.post(`/api/admin/changes/${log.id}/undo`)).body.error).toBe('not_undoable');
    // two rows that both have an account are not merged
    expect((await admin.post('/api/admin/people/mia/merge', { into: 'bea', reason: 'x' })).body.error).toBe('both_have_accounts');
  });
});

describe('parent links and partnerships', () => {
  it('creates a link, changes its kind and grade, and removes it; a rejected link is out of the tree', async () => {
    const { admin, member } = await world();
    const link = (await admin.post('/api/admin/links', { childId: 'nil', parentId: 'hal', kind: 'birth', grade: 'probable', evidence: 'Named in the will' })).body.link;
    expect(link).toMatchObject({ childId: 'nil', parentId: 'hal', kind: 'birth', grade: 'probable', possible: false, evidence: 'Named in the will' });
    expect((await member.get('/api/people/nil')).body.person.parents).toEqual(['hal']);
    expect((await admin.post('/api/admin/links', { childId: 'nil', parentId: 'hal' })).status).toBe(409);
    expect((await admin.post('/api/admin/links', { childId: 'nil', parentId: 'nil' })).status).toBe(400);
    expect((await admin.post('/api/admin/links', { childId: 'ned', parentId: 'kit' })).status).toBe(400); // a descendant
    expect((await admin.post('/api/admin/links', { childId: 'nil', parentId: 'nobody' })).body.error).toBe('invalid_person');
    expect((await admin.patch('/api/admin/links/nil/hal', { grade: 'certain' })).status).toBe(400);
    // only a lead now: kept beside the child as a possible parent, not drawn as an ancestor
    await admin.patch('/api/admin/links/nil/hal', { possible: true, grade: 'lead' });
    expect((await member.get('/api/people/nil')).body.person).toMatchObject({ parents: [], leadParents: ['hal'] });
    await admin.patch('/api/admin/links/nil/hal', { kind: 'adoptive', possible: false, grade: 'confirmed' });
    expect((await member.get('/api/people/nil')).body.person).toMatchObject({ parents: [], adoptive: ['hal'] });
    await admin.patch('/api/admin/links/nil/hal', { kind: 'birth', grade: 'rejected' });
    expect((await member.get('/api/people/nil')).body.person.parents).toEqual([]);
    expect((await admin.get('/api/admin/people/nil')).body.parentLinks).toEqual([expect.objectContaining({ parentId: 'hal', grade: 'rejected' })]);
    expect((await admin.del('/api/admin/links/nil/hal')).status).toBe(200);
    expect((await admin.del('/api/admin/links/nil/hal')).status).toBe(404);
    expect((await admin.get('/api/admin/changes?table=parent_link&row=nil%7Chal')).body.changes.map((c: { action: string }) => c.action)).toEqual(['delete', 'update', 'update', 'update', 'create']);
  });

  it('records a partnership with its dates and how it ended', async () => {
    const { admin, member } = await world();
    const made = (await admin.post('/api/admin/partnerships', { a: 'nil', b: 'hal', startDate: '12 June 1930', startPlace: 'Harwell', endReason: 'death', grade: 'probable' })).body.partnership;
    expect(made).toMatchObject({ id: 'hal~nil', a: 'hal', b: 'nil', startDate: '12 June 1930', startYear: 1930, startPlace: 'Harwell', endReason: 'death', grade: 'probable' });
    expect((await member.get('/api/people/nil')).body.person.spouses).toEqual([{ id: 'hal' }]);
    expect((await admin.post('/api/admin/partnerships', { a: 'hal', b: 'nil' })).status).toBe(409);
    expect((await admin.patch('/api/admin/partnerships/hal~nil', { grade: 'confirmed', endDate: '1960' })).body.partnership).toMatchObject({ grade: 'confirmed', endDate: '1960' });
    expect((await admin.del('/api/admin/partnerships/hal~nil')).status).toBe(200);
    expect((await member.get('/api/people/nil')).body.person.spouses).toEqual([]);
  });

  it('gives the report of unsourced links a page at a time, of both lists or of one', async () => {
    const { admin } = await world();
    const all = (await admin.get('/api/admin/links/unsourced')).body;
    expect(all.parentLinks.length).toBeGreaterThan(5);
    const pages = [];
    for (let offset = 0; offset < all.parentLinks.length; offset += 4) pages.push((await admin.get(`/api/admin/links/unsourced?limit=4&offset=${offset}`)).body);
    expect(pages.flatMap((p) => p.parentLinks)).toEqual(all.parentLinks);
    expect(pages.flatMap((p) => p.partnerships)).toEqual(all.partnerships);
    for (const p of pages) expect(p.totals).toEqual(all.totals);
    const one = (await admin.get('/api/admin/links/unsourced?list=partnerships&limit=2&offset=1')).body;
    expect([one.parentLinks, one.partnerships, one.totals]).toEqual([[], all.partnerships.slice(1, 3), all.totals]);
    expect((await admin.get('/api/admin/links/unsourced?limit=5000')).body.parentLinks.length).toBe(Math.min(200, all.parentLinks.length));
    expect((await admin.get('/api/admin/links/unsourced?list=people')).status).toBe(400);
  });

  it('reports the links nothing is cited for, and a citation on a link takes it off the report', async () => {
    const { admin, member } = await world();
    const before = (await admin.get('/api/admin/links/unsourced')).body;
    expect(before.totals.unsourcedParentLinks).toBe(before.totals.parentLinks); // the import cites people, not links
    expect(before.parentLinks).toContainEqual({ childId: 'gus', childName: 'Gus Alder', parentId: 'ned', parentName: 'Ned Alder', kind: 'birth', grade: 'confirmed', possible: false });
    expect(before.partnerships.some((p: { id: string }) => p.id === 'gus~ivy')).toBe(true);
    // members see, beside each link, the sources for it. Nothing is cited on a link yet, so each shows the
    // sources both people's entries cite, else (a parent link) those of the child's entry, and says which
    const src = async (id: string): Promise<number[]> => ((await member.get(`/api/people/${id}`)).body.person?.src ?? []) as number[];
    const fallback = async (child: string, other: string, partner = false) => {
      const [a, b] = [await src(child), await src(other)];
      const both = a.filter((x) => b.includes(x));
      if (both.length) return { sources: both, basis: 'both' };
      return !partner && a.length ? { sources: a, basis: 'child' } : { sources: [], basis: 'none' };
    };
    const links = (await member.get('/api/people/gus/links')).body;
    expect(links.parents).toEqual([expect.objectContaining({ id: 'ned', name: 'Ned Alder', kind: 'birth', grade: 'confirmed', ...(await fallback('gus', 'ned')) }), expect.objectContaining({ id: 'ada', ...(await fallback('gus', 'ada')) })]);
    expect(links.partners).toEqual([expect.objectContaining({ id: 'ivy', partnershipId: 'gus~ivy', ...(await fallback('gus', 'ivy', true)) })]);
    expect((await src('gus')).length).toBeGreaterThan(0); // so the fallback above is not vacuous
    expect(links.children.map((c: { id: string }) => c.id).sort()).toEqual(['bea', 'tom']);

    const cited = (await admin.post('/api/admin/citations', { source: 1, childId: 'gus', parentId: 'ned', note: 'Named as his father' })).body.citation;
    await admin.post('/api/admin/citations', { source: 2, partnershipId: 'gus~ivy' });
    for (const body of [{ source: 1 }, { source: 1, childId: 'gus' }, { source: 1, personId: 'gus', partnershipId: 'gus~ivy' }, { source: 'one', personId: 'gus' }]) expect((await admin.post('/api/admin/citations', body)).status, JSON.stringify(body)).toBe(400);
    expect((await admin.post('/api/admin/citations', { source: 999, personId: 'gus' })).status).toBe(404);
    expect((await admin.post('/api/admin/citations', { source: 1, childId: 'gus', parentId: 'nil' })).status).toBe(409); // no such link
    const after = (await admin.get('/api/admin/links/unsourced')).body;
    expect(after.totals.unsourcedParentLinks).toBe(before.totals.unsourcedParentLinks - 1);
    expect(after.totals.unsourcedPartnerships).toBe(before.totals.unsourcedPartnerships - 1);
    expect(after.parentLinks.some((l: { childId: string; parentId: string }) => l.childId === 'gus' && l.parentId === 'ned')).toBe(false);
    const now = (await member.get('/api/people/gus/links')).body;
    // a citation on the link itself takes the place of the fallback
    expect(now.parents[0]).toMatchObject({ sources: [1], basis: 'link' });
    expect(now.partners[0]).toMatchObject({ sources: [2], basis: 'link' });
    expect((await member.get('/api/people/ned/links')).body.children.find((c: { id: string }) => c.id === 'gus').sources).toEqual([1]);
    expect((await admin.del(`/api/admin/citations/${cited.id}`)).status).toBe(200);
    expect((await member.get('/api/people/gus/links')).body.parents[0]).toMatchObject(await fallback('gus', 'ned'));
  });
});

describe('sources and their files', () => {
  it('an approved scan becomes a file of a source, in page order, and any signed-in member downloads it as an attachment', async () => {
    const { t, admin, member } = await world();
    const src = (await admin.post('/api/admin/sources', { title: 'Parish register, Harwell', url: 'https://example.org/register', kind: 'church', heldBy: 'County record office', reference: 'Vol. 3, p. 12' })).body.source;
    expect(src).toMatchObject({ title: 'Parish register, Harwell', kind: 'church' });
    expect((await admin.patch(`/api/admin/sources/${src.n}`, { says: 'Baptism of Hal Fenn' })).body.source.says).toBe('Baptism of Hal Fenn');
    expect((await admin.post('/api/admin/sources', { url: 'https://example.org' })).status).toBe(400);
    // a member sends two pages with a suggestion; until it is approved they are not source files
    const pages = [await uploadFile(t, member, { name: 'page 2.jpg', size: 4000 }), await uploadFile(t, member, { name: 'page 1.pdf', type: 'application/pdf', size: 9000 })];
    const sid = (await member.post('/api/suggestions', { personId: 'gus', kind: 'addition', summary: 'The register pages', details: 'Two pages', sources: goodSources, attachments: pages })).body.suggestion.id;
    expect((await admin.post(`/api/admin/sources/${src.n}/files`, { uploadId: pages[0] })).body.error).toBe('not_approved');
    await admin.post(`/api/admin/suggestions/${sid}/decision`, { decision: 'approve' });
    const second = (await admin.post(`/api/admin/sources/${src.n}/files`, { uploadId: pages[0] })).body.file;
    const first = (await admin.post(`/api/admin/sources/${src.n}/files`, { uploadId: pages[1], page: 1 })).body.file;
    // the picture's clean copy (rewritten without its metadata when the suggestion was sent) is what becomes the scan
    expect(second).toMatchObject({ role: 'scan', page: 1, name: 'page 2.jpg', type: 'image/jpeg', bytes: t.blobs.files.get(`uploads/attached/${pages[0]}.jpg`)?.size });
    await admin.patch(`/api/admin/source-files/${second.id}`, { page: 2 });
    expect((await admin.post('/api/admin/sources/999/files', { uploadId: pages[0] })).status).toBe(404);
    // in page order, for any signed-in member; the storage key never leaves
    const listed = (await member.get(`/api/sources/${src.n}/files`)).body;
    expect(listed.files.map((f: { id: string; page: number; name: string }) => [f.id, f.page, f.name])).toEqual([[first.id, 1, 'page 1.pdf'], [second.id, 2, 'page 2.jpg']]);
    expect(JSON.stringify(listed)).not.toMatch(/sources\/scan-|s3|uploads\//);
    const download = await member.get(`/api/sources/${src.n}/files/${second.id}`);
    expect(download.status).toBe(302);
    const url = new URL(download.headers.location);
    expect(url.host).toBe('archive.invalid');
    expect(url.searchParams.get('response-content-disposition')).toBe('attachment; filename="page 2.jpg"');
    expect(url.searchParams.get('X-Expires')).toBe('300');
    expect((await member.get(`/api/sources/${src.n}/files/nope`)).status).toBe(404);
    expect((await new Client(t.app).get(`/api/sources/${src.n}/files/${second.id}`)).status).toBe(401);
    // the saved copies of an imported source are files too
    expect((await member.get('/api/sources/1/files')).body.files.map((f: { role: string }) => f.role).sort()).toEqual(['archive-capture', 'page-text', 'printed-pdf', 'saved-page']);
  });

  it('signs a link only for a key that is a saved copy, a scan or a page the site fetched, whatever a row holds', async () => {
    const { t, member } = await world();
    const add = (id: string, key: string) => t.db.execute("INSERT INTO fh.source_file (id, source_id, bucket, s3_key, role, page_number) VALUES ($1, 's1', 'archive', $2, 'scan', 9)", [id, key]);
    const kept = ['sources/scan-s1-f1abc.jpg', 'web/records.example-abababababababab.html', 'cache/rowan-thorne/register.txt'];
    const not = ['exports/all.json', 'sources/../exports/all.json', '../x.jpg', 'sources/a/b.jpg', 'uploads/quarantine/u1.jpg', 'web/other.html'];
    for (const [i, key] of [...kept, ...not].entries()) await add(`k${i}`, key);
    await t.db.execute('UPDATE fh.tree_version SET version = version + 1', []);
    t.advance(60_000);
    const statuses = [];
    for (const i of [...kept, ...not].keys()) statuses.push((await member.get(`/api/sources/1/files/k${i}`)).status);
    expect(statuses).toEqual([...kept.map(() => 302), ...not.map(() => 404)]);
  });

  it('files the scans of an approved record under the one source the proposal sent, in the order they were attached', async () => {
    const { t, admin, member } = await world();
    const fact = { type: 'occupation', person: 'gus', title: 'Beekeeper', from: '1978' };
    const sent = { title: 'Trade directory, 1979', url: 'https://example.org/directory-1979' };
    const pages = [await uploadFile(t, member, { name: 'entry.jpg' }), await uploadFile(t, member, { name: 'title page.pdf', type: 'application/pdf', size: 9000 })];
    const sid = (await member.post('/api/suggestions', { kind: 'fact', personId: 'gus', summary: 'Gus kept bees', sources: [sent], fact, attachments: pages })).body.suggestion.id;
    expect((await admin.post(`/api/admin/suggestions/${sid}/decision`, { decision: 'approve' })).status).toBe(200);
    const n = Number((await t.db.query<{ number: number }>('SELECT number FROM fh.source WHERE url = $1', [sent.url]))[0].number);
    // the record cites it, and the scans are its files: the picture as its clean copy, the PDF as sent
    expect((await member.get('/api/people/gus/life')).body.entries.find((e: { type: string }) => e.type === 'occupation')).toBeTruthy();
    const files = (await member.get(`/api/sources/${n}/files`)).body.files as { page: number; name: string; role: string; type: string; bytes: number }[];
    expect(files.map((f) => [f.page, f.name, f.role, f.type])).toEqual([[1, 'entry.jpg', 'scan', 'image/jpeg'], [2, 'title page.pdf', 'scan', 'application/pdf']]);
    expect(files[0].bytes).toBe(t.blobs.files.get(`uploads/attached/${pages[0]}.jpg`)?.size);
    expect(await count(t, "fh.change_log WHERE table_name = 'source_file' AND action = 'create'")).toBe(2);
    expect(t.log.find((l) => l.event === 'suggestion_decided' && l.fields?.id === sid)?.fields).toMatchObject({ filed: 2, source: n });
  });

  it('leaves the scans of an approved record that sent several sources for an administrator to file, and files nothing of a rejected one', async () => {
    const { t, admin, member } = await world();
    const fact = { type: 'occupation', person: 'gus', title: 'Beekeeper', from: '1978' };
    const two = [{ title: 'Trade directory, 1979', url: 'https://example.org/directory-1979' }, { title: 'A letter', citation: 'Family papers, box 2.' }];
    const page = await uploadFile(t, member, { name: 'entry.jpg' });
    const sid = (await member.post('/api/suggestions', { kind: 'fact', personId: 'gus', summary: 'Gus kept bees', sources: two, fact, attachments: [page] })).body.suggestion.id;
    const files = async () => count(t, 'fh.source_file WHERE added_by IS DISTINCT FROM $1', ['import']);
    const before = await files();
    expect((await admin.post(`/api/admin/suggestions/${sid}/decision`, { decision: 'approve' })).status).toBe(200);
    expect(await files()).toBe(before);
    expect(t.log.some((l) => l.event === 'suggestion_scans_left_for_admin' && l.fields?.id === sid)).toBe(true);
    // the administrator files it by hand, as before
    const n = Number((await t.db.query<{ number: number }>('SELECT number FROM fh.source WHERE url = $1', [two[0].url]))[0].number);
    expect((await admin.post(`/api/admin/sources/${n}/files`, { uploadId: page })).body.file).toMatchObject({ page: 1, role: 'scan' });
    // rejected: nothing is filed
    const other = await uploadFile(t, member, { name: 'other.jpg' });
    const rid = (await member.post('/api/suggestions', { kind: 'fact', personId: 'gus', summary: 'Gus kept bees again', sources: [two[0]], fact, attachments: [other] })).body.suggestion.id;
    expect((await admin.post(`/api/admin/suggestions/${rid}/decision`, { decision: 'reject' })).status).toBe(200);
    expect(await files()).toBe(before + 1);
  });
});

describe('hide (instant, reversible) and remove for good', () => {
  it('a hidden person leaves every answer for everyone but administrators, and comes back unhidden', async () => {
    const { t, admin, member } = await world();
    expect((await admin.post('/api/admin/hide', { kind: 'person', id: 'gus' })).body.error).toBe('reason_required');
    const etag = (await member.get('/api/index')).body.etag;
    expect((await admin.post('/api/admin/hide', { kind: 'person', id: 'gus', reason: 'Asked by the family' })).body).toEqual({ kind: 'person', id: 'gus', hidden: true });
    // instant, and everywhere: the profile, lists, search, the tree, other people's links, sources' cited-by, pictures, MCP
    expect((await member.get('/api/people/gus')).status).toBe(404);
    expect((await member.get('/api/people/gus/life')).status).toBe(404);
    const index = (await member.get('/api/index')).body;
    expect(index.etag).not.toBe(etag);
    expect(index.people.some((p: { id: string }) => p.id === 'gus')).toBe(false);
    expect((await member.get('/api/search?q=gus')).body.total).toBe(0);
    expect((await member.get('/api/people/tom')).body.person.parents).toEqual(['ivy']);
    expect((await member.get('/api/people/ivy')).body.person.spouses.map((s: { id: string }) => s.id)).toEqual(['rex']);
    expect((await member.get('/api/tree?root=kit&up=4')).body.people.some((p: { id: string }) => p.id === 'gus')).toBe(false);
    expect((await member.get('/api/sources?limit=200')).body.sources.every((x: { citedBy: { id: string }[] }) => x.citedBy.every((p) => p.id !== 'gus'))).toBe(true);
    expect((await member.get('/api/media')).body.every((m: { people: string[] }) => !m.people.includes('gus'))).toBe(true);
    expect((await member.get('/api/meta')).body.people).toBe(index.people.length);
    const token = (await member.post('/api/me/tokens', { label: 'agent' })).body.token as string;
    const mcp = await new Client(t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_person', arguments: { id: 'gus' } } }, { headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'mcp-protocol-version': '2025-06-18' }, csrf: false, origin: null });
    expect(JSON.stringify(mcp.body)).not.toContain('Gus Alder');
    // for administrators it is still there to see and to bring back
    expect((await admin.get('/api/admin/people/gus')).body).toMatchObject({ hidden: true, person: { name: 'Gus Alder' } });
    expect((await admin.get('/api/admin/hidden')).body.people).toEqual([expect.objectContaining({ id: 'gus', name: 'Gus Alder' })]);
    expect((await member.get('/api/admin/hidden')).status).toBe(403);
    expect((await admin.post('/api/admin/unhide', { kind: 'person', id: 'gus' })).body.hidden).toBe(false);
    expect((await member.get('/api/people/gus')).body.person.name).toBe('Gus Alder');
    expect((await member.get('/api/people/tom')).body.person.parents).toEqual(['gus', 'ivy']);
    // the audit trail has who, when and why, and nothing of the content
    const audit = (await admin.get('/api/admin/audit')).body.entries.filter((e: { action: string }) => e.action === 'hidden' || e.action === 'unhidden');
    expect(audit.map((e: { action: string; target: string; reason: string }) => [e.action, e.target, e.reason])).toEqual([['unhidden', 'gus', ''], ['hidden', 'gus', 'Asked by the family']]);
    expect(JSON.stringify(audit)).not.toContain('Gus Alder');
  });

  it('hides one field, a picture and a source file, each reversibly', async () => {
    const { admin, member } = await world();
    await admin.post('/api/admin/hide', { kind: 'field', id: 'gus', field: 'born', reason: 'Disputed' });
    await admin.post('/api/admin/hide', { kind: 'field', id: 'gus', field: 'bio', reason: 'Disputed' });
    const gus = (await member.get('/api/people/gus')).body.person;
    expect(gus.born).toBeUndefined();
    expect(gus.bio).toBeUndefined();
    expect(gus.summary).toBe('A beekeeper.');
    expect((await member.get('/api/index')).body.people.find((p: { id: string }) => p.id === 'gus').bp).toBe('');
    expect((await member.get('/api/people/gus/life')).body.entries.some((e: { kind: string; origin: string }) => e.kind === 'birth' && e.origin === 'record')).toBe(false);
    expect((await admin.post('/api/admin/hide', { kind: 'field', id: 'gus', field: 'nonsense', reason: 'x' })).status).toBe(400);
    expect((await admin.get('/api/admin/hidden')).body.fields.map((f: { field: string }) => f.field).sort()).toEqual(['bio', 'born']);
    await admin.post('/api/admin/unhide', { kind: 'field', id: 'gus', field: 'born' });
    expect((await member.get('/api/people/gus')).body.person.born.p).toBe('Leeds, England');

    await admin.post('/api/admin/hide', { kind: 'media', id: 'm-gus', reason: 'Not him' });
    expect((await member.get('/api/media')).body.some((m: { id: string }) => m.id === 'm-gus')).toBe(false);
    expect((await member.get('/api/people/gus')).body.media).toEqual([]);
    expect((await member.get('/api/media/file/a0b1c2.jpg')).status).toBe(404);
    await admin.post('/api/admin/unhide', { kind: 'media', id: 'm-gus' });
    expect((await member.get('/api/media/file/a0b1c2.jpg')).status).toBe(302);

    const file = (await member.get('/api/sources/1/files')).body.files[0];
    const kinds = (await member.get('/api/sources?limit=200')).body.sources.find((s: { n: number }) => s.n === 1).copy;
    await admin.post('/api/admin/hide', { kind: 'source-file', id: file.id, reason: 'Wrong page' });
    expect((await member.get('/api/sources/1/files')).body.files.some((f: { id: string }) => f.id === file.id)).toBe(false);
    expect((await member.get(`/api/sources/1/files/${file.id}`)).status).toBe(404);
    expect((await member.get('/api/sources?limit=200')).body.sources.find((s: { n: number }) => s.n === 1).copy.length).toBe(kinds.length - 1);
    await admin.post('/api/admin/unhide', { kind: 'source-file', id: file.id });
    expect((await member.get('/api/sources/1/files')).body.files.length).toBe(4);
  });

  it('hides an upload and a suggestion from everyone but administrators', async () => {
    const { t, admin, member } = await world();
    const upload = await uploadFile(t, member);
    const sid = (await member.post('/api/suggestions', { personId: 'gus', kind: 'addition', summary: 'A scan', details: 'x', sources: goodSources, attachments: [upload] })).body.suggestion.id;
    await admin.post('/api/admin/hide', { kind: 'upload', id: upload, reason: 'Not family' });
    expect((await member.get(`/api/uploads/${upload}/file`)).status).toBe(404);
    expect((await admin.get(`/api/uploads/${upload}/file`)).status).toBe(302);
    await admin.post('/api/admin/unhide', { kind: 'upload', id: upload });
    expect((await member.get(`/api/uploads/${upload}/file`)).status).toBe(302);
    await admin.post('/api/admin/hide', { kind: 'suggestion', id: sid, reason: 'Abusive' });
    expect((await member.get('/api/suggestions')).body.suggestions).toEqual([]);
    expect((await admin.get('/api/admin/suggestions')).body.suggestions[0]).toMatchObject({ id: sid, hidden: true });
    await admin.post('/api/admin/unhide', { kind: 'suggestion', id: sid });
    expect((await member.get('/api/suggestions')).body.suggestions).toHaveLength(1);
  });

  it('removes a picture for good: the rows, and EVERY stored version of its files; the audit keeps who, when and why only', async () => {
    const { t, admin, member } = await world();
    // the bucket is versioned: the picture and its portrait crop were each uploaded more than once, and one was "deleted" the plain way
    for (let i = 0; i < 3; i++) t.blobs.putObject('media/abc123.jpg', 5000 + i, 'image/jpeg');
    t.blobs.putObject('media/a0b1c2.jpg', 900, 'image/jpeg');
    t.blobs.softDelete('media/a0b1c2.jpg');
    expect((await admin.post('/api/admin/remove', { kind: 'media', id: 'm-gus' })).body.error).toBe('reason_required');
    const removed = (await admin.post('/api/admin/remove', { kind: 'media', id: 'm-gus', reason: 'Published by mistake' })).body.removed;
    expect(removed).toMatchObject({ kind: 'media', id: 'm-gus', versions: 5 });
    // version deletion was asked for each key, and every version and delete marker went
    expect(t.blobs.removals).toEqual([{ key: 'media/abc123.jpg', versions: 3 }, { key: 'media/a0b1c2.jpg', versions: 2 }]);
    expect(t.blobs.versions.has('media/abc123.jpg') || t.blobs.versions.has('media/a0b1c2.jpg')).toBe(false);
    expect(await count(t, "fh.media WHERE id = 'm-gus'")).toBe(0);
    expect(await count(t, "fh.media_person WHERE media_id = 'm-gus'")).toBe(0);
    for (const name of ['abc123.jpg', 'a0b1c2.jpg']) expect((await member.get(`/api/media/file/${name}`)).status).toBe(404); // nothing can be signed for a key that is gone
    expect((await member.get('/api/people/gus')).body.person.photo).toBeUndefined();
    const audit = (await admin.get('/api/admin/audit')).body.entries.find((e: { action: string }) => e.action === 'removed');
    expect(audit).toMatchObject({ kind: 'media', target: 'm-gus', reason: 'Published by mistake', detail: { versions: 5 } });
    expect(JSON.stringify(audit)).not.toMatch(/abc123|a0b1c2|hives|caption/i);
    expect((await admin.post('/api/admin/remove', { kind: 'media', id: 'm-gus', reason: 'again' })).status).toBe(404);
  });

  it('removes a source file for good, in every version, from the bucket it is in', async () => {
    const { t, admin, member } = await world();
    const files = (await member.get('/api/sources/1/files')).body.files;
    const row = (await t.db.query<{ s3_key: string }>('SELECT s3_key FROM fh.source_file WHERE id = $1', [files[0].id]))[0];
    t.archive.putObject(row.s3_key, 100);
    t.archive.putObject(row.s3_key, 120);
    const removed = (await admin.post('/api/admin/remove', { kind: 'source-file', id: files[0].id, reason: 'Private letter' })).body.removed;
    expect(removed.versions).toBe(2);
    expect(t.archive.removals).toEqual([{ key: row.s3_key, versions: 2 }]);
    expect(t.blobs.removals).toEqual([]);
    expect((await member.get('/api/sources/1/files')).body.files.map((f: { id: string }) => f.id)).toEqual(files.slice(1).map((f: { id: string }) => f.id));
    const kind = ({ 'page-text': 'text', 'saved-page': 'file', 'printed-pdf': 'pdf', 'archive-capture': 'wayback' } as Record<string, string>)[files[0].role];
    expect((await member.get(`/api/sources/1/copy?kind=${kind}`)).status).toBe(404);
  });

  it('removes one field for good: gone from the row and from what the change log kept of it', async () => {
    const { t, admin, member } = await world();
    await admin.patch('/api/admin/people/gus', { fields: { summary: 'A beekeeper and, privately, a poet.' } });
    expect((await admin.get('/api/admin/changes?table=person&row=gus')).body.changes[0].after.summary).toContain('poet');
    await admin.post('/api/admin/remove', { kind: 'field', id: 'gus', field: 'summary', reason: 'Private' });
    expect((await member.get('/api/people/gus')).body.person.summary).toBeUndefined();
    expect((await t.db.query<{ summary: unknown }>("SELECT summary FROM fh.person WHERE id = 'gus'"))[0].summary).toBeNull();
    const log = JSON.stringify(await t.db.query("SELECT before, after FROM fh.change_log WHERE row_id = 'gus'"));
    expect(log).not.toMatch(/poet|beekeeper/);
    expect(log).toContain('Gus Alder'); // the rest of the record's history is still there
    expect((await member.get('/api/people/gus')).body.person.bio).toEqual(['Gus kept <b>bees</b>.']);
  });

  it('removes a person\'s details for good: every row about them, and what the change log kept', async () => {
    const { t, admin, member } = await world();
    await admin.patch('/api/admin/people/nil', { fields: { summary: 'Something private about Nil.' } });
    await admin.post('/api/admin/links', { childId: 'nil', parentId: 'hal' });
    await admin.post('/api/admin/citations', { source: 1, childId: 'nil', parentId: 'hal' });
    // someone with an account is not removed from under it
    expect((await admin.post('/api/admin/remove', { kind: 'person', id: 'bea', reason: 'x' })).body.error).toBe('has_account');
    const removed = (await admin.post('/api/admin/remove', { kind: 'person', id: 'nil', reason: 'Not family after all' })).body.removed;
    expect(removed).toMatchObject({ kind: 'person', id: 'nil', detail: { links: 1, citations: 1 } });
    expect((await member.get('/api/people/nil')).status).toBe(404);
    for (const table of ['person WHERE id', 'parent_link WHERE child_id', 'event WHERE person_id', 'citation WHERE person_id', 'citation WHERE child_id']) expect(await count(t, `fh.${table} = 'nil'`), table).toBe(0);
    // the log entries about the person keep who and when, not the content
    const kept = await t.db.query<{ action: string; before: unknown; after: unknown }>("SELECT action, before, after FROM fh.change_log WHERE table_name = 'person' AND row_id = 'nil'");
    expect(kept.length).toBeGreaterThan(1);
    expect(kept.every((e) => e.before === null && e.after === null)).toBe(true);
    expect(JSON.stringify(await t.db.query('SELECT * FROM fh.change_log'))).not.toMatch(/Nil Stone|Something private/);
    expect((await admin.get('/api/admin/audit')).body.entries.find((e: { action: string; kind: string }) => e.action === 'removed' && e.kind === 'person')).toMatchObject({ target: 'nil', reason: 'Not family after all' });
    expect((await admin.get('/api/admin/changes?table=person&row=nil')).body.changes.every((c: { canUndo: boolean }) => c.canUndo === false)).toBe(true);
  });

  it('removes an account for good: sessions and agent tokens end, the identity is deleted, the person row stays', async () => {
    const { t, admin, member } = await world();
    const sub = (await member.get('/api/me')).body.user.sub as string;
    const adminSub = (await admin.get('/api/me')).body.user.sub as string;
    await member.post('/api/me/tokens', { label: 'agent' });
    expect((await admin.post(`/api/admin/users/${adminSub}/remove`, { reason: 'x' })).body.error).toBe('cannot_change_self');
    expect((await admin.post(`/api/admin/users/${sub}/remove`, {})).body.error).toBe('reason_required');
    expect((await admin.post(`/api/admin/users/${sub}/remove`, { reason: 'Left the family site' })).status).toBe(200);
    expect((await member.get('/api/me')).status).toBe(401);
    expect(await t.auth.getUser(sub)).toBeNull();
    expect(await count(t, 'fh.account WHERE id = $1', [sub])).toBe(0);
    expect(await t.app.deps.tokens.listPersonalTokens(sub)).toEqual([]);
    expect((await admin.get('/api/people/bea')).body.person.name).toBe('Bea Alder');
    expect((await admin.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 })).status).toBe(200); // she can be invited again
  });
});

describe('the change log and undo', () => {
  it('an approved suggestion is real rows with a log entry, and undo puts the record back', async () => {
    const { t, admin, member } = await world();
    const sid = (await member.post('/api/suggestions', { personId: 'gus', kind: 'correction', summary: 'His birthplace', details: 'x', sources: goodSources })).body.suggestion.id;
    const version = Number((await t.db.query<{ version: number }>('SELECT version FROM fh.tree_version'))[0].version);
    await admin.post(`/api/admin/suggestions/${sid}/decision`, {
      decision: 'approve',
      patch: [
        { op: 'set', personId: 'gus', fields: { born: { p: 'Brno' }, spouses: [{ id: 'ivy', m: '1974, Leeds' }] } },
        { op: 'addSource', source: { title: 'Burial register', citation: 'Vol. 3, p. 12' }, personIds: ['gus', 'hal'] },
        { op: 'addPerson', person: { id: 'new-kid', name: 'New Kid', parents: ['gus', 'ivy'] } },
      ],
    });
    // one transaction: the tree version moved once
    expect(Number((await t.db.query<{ version: number }>('SELECT version FROM fh.tree_version'))[0].version)).toBe(version + 1);
    const n = (await member.get('/api/sources?q=burial')).body.sources[0].n as number;
    expect((await member.get('/api/people/gus')).body.person).toMatchObject({ born: { d: '3 May 1950', p: 'Brno' }, spouses: [{ id: 'ivy', m: '1974, Leeds' }], src: [1, 2, n], overlay: true });
    expect((await member.get('/api/people/ivy')).body.person.spouses[0]).toEqual({ id: 'gus' }); // her own wording of it is hers
    expect((await member.get('/api/people/new-kid')).body.person.parents).toEqual(['gus', 'ivy']);
    const log = (await admin.get('/api/admin/changes?limit=10')).body.changes.filter((c: { suggestionId: string }) => c.suggestionId === sid);
    expect(log.map((c: { table: string; rowId: string; action: string }) => [c.table, c.rowId, c.action]).sort()).toEqual([['person', 'gus', 'update'], ['person', 'hal', 'update'], ['person', 'new-kid', 'create'], ['source', `s${n}`, 'create']]);

    // undo the change to gus: the record is as it was, and the undo is itself in the log
    const entry = log.find((c: { rowId: string }) => c.rowId === 'gus');
    expect((await member.post(`/api/admin/changes/${entry.id}/undo`)).status).toBe(403);
    expect((await admin.post(`/api/admin/changes/${entry.id}/undo`)).body).toEqual({ undone: entry.id, table: 'person', rowId: 'gus' });
    const gus = (await member.get('/api/people/gus')).body.person;
    expect(gus).toMatchObject({ born: { d: '3 May 1950', p: 'Leeds, England', cc: 'GB' }, src: [1, 2] });
    expect(gus.spouses).toEqual([{ id: 'ivy' }]);
    expect((await admin.post(`/api/admin/changes/${entry.id}/undo`)).body.error).toBe('already_undone');
    const after = (await admin.get('/api/admin/changes?table=person&row=gus')).body.changes;
    expect(after[0]).toMatchObject({ action: 'undo', undoes: entry.id, canUndo: false });
    expect(after[1]).toMatchObject({ id: entry.id, canUndo: false });
    expect(after[1].undoneAt).toBeTruthy();
    // undoing the creation of a person removes the person
    const created = log.find((c: { rowId: string }) => c.rowId === 'new-kid');
    expect((await admin.post(`/api/admin/changes/${created.id}/undo`)).status).toBe(200);
    expect((await member.get('/api/people/new-kid')).status).toBe(404);
    // a source that is cited by now is not taken away without saying so
    const source = log.find((c: { table: string }) => c.table === 'source');
    expect((await admin.post(`/api/admin/changes/${source.id}/undo`)).body.error).toBe('changed_since');
    expect((await admin.post(`/api/admin/changes/${source.id}/undo`, { force: true })).status).toBe(200);
    expect((await member.get('/api/sources?q=burial')).body.total).toBe(0);
    expect((await member.get('/api/people/hal')).body.person.src).toEqual([]);
  });

  it('refuses to undo over a later change unless told to, and undoes link edits', async () => {
    const { admin, member } = await world();
    await admin.patch('/api/admin/people/nil', { fields: { years: 'first' } });
    await admin.patch('/api/admin/people/nil', { fields: { years: 'second' } });
    const [second, first] = (await admin.get('/api/admin/changes?table=person&row=nil')).body.changes;
    expect((await admin.post(`/api/admin/changes/${first.id}/undo`)).body.error).toBe('changed_since');
    expect((await member.get('/api/people/nil')).body.person.years).toBe('second');
    expect((await admin.post(`/api/admin/changes/${second.id}/undo`)).status).toBe(200);
    expect((await member.get('/api/people/nil')).body.person.years).toBe('first');
    expect((await admin.post(`/api/admin/changes/${first.id}/undo`)).status).toBe(200);
    expect((await member.get('/api/people/nil')).body.person.years).toBe('1900 – 1980');
    expect((await admin.post('/api/admin/changes/nope/undo')).status).toBe(404);

    await admin.patch('/api/admin/links/gus/ned', { grade: 'probable' });
    const edit = (await admin.get('/api/admin/changes?table=parent_link')).body.changes[0];
    expect(edit).toMatchObject({ action: 'update', before: expect.objectContaining({ grade: 'confirmed' }), after: expect.objectContaining({ grade: 'probable' }) });
    await admin.post(`/api/admin/changes/${edit.id}/undo`);
    expect((await admin.get('/api/admin/people/gus')).body.parentLinks.find((l: { parentId: string }) => l.parentId === 'ned').grade).toBe('confirmed');
    await admin.del('/api/admin/links/gus/ned');
    expect((await member.get('/api/people/gus')).body.person.parents).toEqual(['ada']);
    const gone = (await admin.get('/api/admin/changes?table=parent_link')).body.changes[0];
    await admin.post(`/api/admin/changes/${gone.id}/undo`);
    expect((await member.get('/api/people/gus')).body.person.parents).toEqual(['ned', 'ada']);
  });
});

describe('a life over time', () => {
  it('gives events, homes and pictures in year order with their places, and the undated apart', async () => {
    const { t, admin, member } = await world();
    await t.db.execute("UPDATE fh.place SET latitude = 53.8, longitude = -1.55 WHERE name = 'Leeds, England'");
    await t.db.execute("UPDATE fh.media SET taken_year = 1972, taken_date = 'summer 1972' WHERE id = 'm-gus'");
    await admin.patch('/api/admin/people/gus', { fields: { lived: 'Leeds → York', buried: { p: 'York Cemetery' }, timeline: [{ d: '1950', t: 'Born in Leeds', s: [5] }, { d: '1971', t: 'Married Ivy Marsh', s: [1] }, { d: '', t: 'Kept bees', s: [] }] } });
    const life = (await member.get('/api/people/gus/life')).body;
    expect(life.person).toEqual({ id: 'gus', name: 'Gus Alder', years: '1950 – 2015' });
    expect(life.entries.map((e: { kind: string; year: number }) => [e.kind, e.year])).toEqual([['birth', 1950], ['marriage', 1971], ['picture', 1972], ['death', 2015], ['burial', 2015]]);
    // the record's own birth and the research's line for it are one entry: the record's date and place, the research's words and sources
    expect(life.entries[0]).toMatchObject({ type: 'fact', kind: 'birth', text: 'Born in Leeds', sources: [5], date: '3 May 1950', placeText: 'Leeds, England', origin: 'record', place: { name: 'Leeds, England', country: 'GB', region: 'ENG', latitude: 53.8, longitude: -1.55 } });
    expect(life.entries[1]).toMatchObject({ text: 'Married Ivy Marsh', sources: [1], origin: 'research' });
    expect(life.entries[2]).toMatchObject({ kind: 'picture', date: 'summer 1972', text: 'Gus with his hives', origin: 'research', media: { id: 'm-gus', url: '/api/media/file/abc123.jpg' } });
    // no coordinates were invented for the places nobody has located
    expect(life.entries[3].place).toMatchObject({ name: 'York, England', country: 'GB', latitude: null, longitude: null });
    // undated things are a group of their own, never placed at a guessed year
    expect(life.undated.map((e: { kind: string; text: string; placeText: string }) => [e.kind, e.text || e.placeText])).toEqual([['residence', 'Leeds'], ['residence', 'York'], ['other', 'Kept bees']]);
    expect(life.places.map((p: { name: string }) => p.name).sort()).toEqual(['Leeds', 'Leeds, England', 'York', 'York Cemetery', 'York, England']);
    expect((await member.get('/api/people/nobody/life')).status).toBe(404);
    expect((await new Client(t.app).get('/api/people/gus/life')).status).toBe(401);
  });
});

