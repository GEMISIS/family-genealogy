/**
 * Pictures and scans an assistant names by their web address: what is stored, who may see it before an
 * administrator has kept it, what is refused and that nothing of a refused call stays. The invented test
 * family; the open web is a map of addresses (memory/web.ts).
 */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { ImageError } from '../src/ports';
import { UPLOADS_PER_DAY } from '../src/core/uploads';
import { inTime } from '../src/core/web-files';
import type { TestApp } from './fixtures';
import { Client, fixtureRaw, fixtureService, goodSources, inviteFor, makeApp, photo, signInAdmin, signUpRelative, uploadFile } from './fixtures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const HIVES = 'https://files.example.org/secret-name/hives.jpg';
const MILL = 'https://files.example.org/mill.png';
const DEED = 'https://files.example.org/deed.pdf';
const PAGE = 'https://example.org/secret-page/hives';
const pdf = Buffer.from('%PDF-1.7\nA deed');
const picture = (more: Record<string, unknown> = {}) => ({ url: HIVES, caption: 'Gus at the hives', page: PAGE, credit: 'Wikimedia Commons, J. Sedge, CC BY-SA 4.0', ...more });
const add = (more: Record<string, unknown> = {}) => ({ op: 'picture-add', ...picture(more) });
const home = { op: 'life-add', item: { type: 'home', place: 'Harwell' } };
const send = (changes: unknown[], more: Record<string, unknown> = {}) => ({ personId: 'gus', summary: 'What the archive has', sources: goodSources, changes, ...more });

async function world() {
  const t = makeApp({ raw: { ...fixtureRaw(), service: fixtureService() } as any, extras: true });
  t.web.files.set(HIVES, await photo({ width: 60, height: 40 }));
  t.web.files.set(MILL, await photo({ type: 'image/png' }));
  t.web.files.set(DEED, pdf);
  t.web.files.set('https://files.example.org/page', { bytes: Buffer.from('<!doctype html><title>x</title>'), contentType: 'image/jpeg' });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  const token = async (c: Client) => (await c.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
  const w = { t, admin, bea, lee, member: await token(bea), helper: await token(admin) };
  return { ...w, switchOn: async () => expect((await admin.patch('/api/me', { assistantAdmin: true })).status).toBe(200) };
}
type World = Awaited<ReturnType<typeof world>>;

async function tool(w: { t: TestApp }, token: string, name: string, args: Record<string, unknown> = {}): Promise<{ data: any; error: string }> {
  const headers = { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' };
  const r = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { csrf: false, origin: null, cookies: false, headers });
  const result = r.body.result;
  expect(result, JSON.stringify(r.body).slice(0, 300)).toBeDefined();
  return result.isError ? { data: undefined, error: result.content[0].text } : { data: result.structuredContent, error: '' };
}
const rows = (w: World, sql: string, args: unknown[] = []) => w.t.db.query<any>(sql, args);
/** All that a call may leave behind. */
const left = async (w: World) => ({
  suggestions: Number((await rows(w, 'SELECT count(*) AS n FROM fh.suggestion'))[0].n),
  sets: Number((await rows(w, 'SELECT count(*) AS n FROM fh.change_set'))[0].n),
  uploads: Number((await rows(w, 'SELECT count(*) AS n FROM fh.attachment'))[0].n),
  pending: Number((await rows(w, "SELECT count(*) AS n FROM fh.media WHERE review = 'pending'"))[0].n),
  files: [...w.t.blobs.files.keys()].filter((k) => /^(uploads|media)\//.test(k)).sort(),
});
const review = async (w: World, set: string) => (await w.admin.get(`/api/review/sets/${set}`)).body.items as any[];
const keep = (w: World, id: string) => w.admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve' });
const gallery = async (c: Client) => (await c.get('/api/media')).body as any[];

describe('a picture for a page', () => {
  it('waits for an administrator, seen by its sender and administrators only, and joins the gallery with where it came from', async () => {
    const w = await world();
    const { data, error } = await tool(w, w.member, 'update_person', send([add({ date: 'about 1974', place: 'Harwell', people: ['ned', 'gus'] }), home]));
    expect(error).toBe('');
    expect(data).toMatchObject({ applied: 0, waiting: 2, changes: [{ change: 0, what: 'Add a picture: Gus at the hives', outcome: 'waits for an administrator' }, { change: 1 }] });
    expect(w.t.web.asked).toEqual([HIVES]);

    // the quarantined original is gone, and with it the upload; what is stored has no metadata
    const [m] = await rows(w, "SELECT * FROM fh.media WHERE review = 'pending'");
    expect(m).toMatchObject({ caption: 'Gus at the hives', credit: 'Wikimedia Commons, J. Sedge, CC BY-SA 4.0', page_url: PAGE, taken_date: 'about 1974', place_text: 'Harwell', origin: 'self', width: 60, height: 40 });
    expect((await left(w)).files).toEqual([m.s3_key, m.avatar_s3_key].sort());
    expect((await left(w)).uploads).toBe(0);
    expect((await sharp(await w.t.blobs.getBytes(m.s3_key)).metadata()).exif).toBeUndefined();
    const file = `/api/story/pictures/${m.id}/file`;
    expect([(await w.bea.get(file)).status, (await w.admin.get(file)).status, (await w.lee.get(file)).status]).toEqual([302, 302, 403]);
    for (const c of [w.bea, w.lee, w.admin]) expect((await gallery(c)).some((x) => x.id === m.id)).toBe(false);

    // the reviewer has the picture itself, what is said of it, and the page and the credit to judge it by
    const item = (await review(w, data.set)).find((i) => i.key === `picture:${m.id}`);
    expect(item).toMatchObject({ via: 'mcp', by: { name: expect.stringContaining('Bea') }, before: null, after: { url: file, w: 60, h: 40, caption: 'Gus at the hives', date: 'about 1974', place: 'Harwell', credit: 'Wikimedia Commons, J. Sedge, CC BY-SA 4.0', page: PAGE, people: [{ id: 'ned', name: expect.any(String) }] } });

    expect((await keep(w, item.id)).status).toBe(200);
    expect((await gallery(w.lee)).find((x) => x.id === m.id)).toMatchObject({ caption: 'Gus at the hives', people: ['gus', 'ned'], credit: 'Wikimedia Commons, J. Sedge, CC BY-SA 4.0', page_url: PAGE });
    // who sent it, how, and who kept it
    expect((await rows(w, 'SELECT via, author_name, decided_via, decided_by FROM fh.suggestion WHERE id = $1', [item.id]))[0]).toMatchObject({ via: 'mcp', author_name: 'Bea Alder', decided_via: 'web', decided_by: expect.any(String) });
    expect((await rows(w, "SELECT suggestion_id FROM fh.change_log WHERE table_name = 'media' AND row_id = $1", [m.id]))[0].suggestion_id).toBe(item.id);
  });

  it("an administrator's assistant cannot put one up either, nor keep it; turned down, its files go", async () => {
    const w = await world();
    await w.switchOn();
    const form = (await tool(w, w.helper, 'get_person_for_update', { id: 'gus' })).data;
    expect(form.whatHappens).toMatchObject({ add: 'applied at once', addPicture: expect.stringMatching(/^waits for an administrator on the site;/) });
    const { data } = await tool(w, w.helper, 'update_person', send([add(), home]));
    expect(data).toMatchObject({ applied: 1, waiting: 1, changes: [{ outcome: 'waits for an administrator on the site' }, { outcome: 'applied at once' }] });
    const id = data.changes[0].id;
    expect((await tool(w, w.helper, 'decide_review', { decisions: [{ id, decision: 'keep' }] })).data.results[0].outcome).toBe('needs a person');
    expect((await gallery(w.lee)).some((x) => x.caption === 'Gus at the hives')).toBe(false);
    expect((await w.admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'reject', note: 'Not Gus' })).status).toBe(200);
    expect(await left(w)).toMatchObject({ pending: 0, files: [] });
  });

  it('says what is missing or wrong, all at once, before anything is fetched', async () => {
    const w = await world();
    const before = await left(w);
    const { error } = await tool(w, w.member, 'update_person', send([
      add({ url: undefined }), add({ url: 'http://files.example.org/a.jpg' }), add({ url: 'https://169.254.169.254/latest/meta-data/' }), add({ url: 'https://sam:pw@files.example.org/a.jpg' }),
      add({ page: undefined }), add({ credit: ' ' }), add({ caption: undefined }), add({ place: '12 Hill Street' }), add({ people: ['ghost'] }), add({ people: ['hal'] }), add({ asPortrait: true }),
      { ...home, pictures: [picture({ ref: 'x' })] },
    ], { records: [{ type: 'occupation', title: 'Beekeeper', scans: [{ url: DEED }] }] }));
    const line = (at: string) => error.split('\n').find((l) => l.startsWith(`- ${at} `)) ?? '';
    for (const [i, words] of ['"url" is required', 'has to be a whole https address', 'not on the public internet', 'without a user name or password', '"page" is required', '"credit" is required', '"caption" is required', 'not a street address', 'not in the tree', 'branch_closed', 'profile picture is chosen by', 'picture-add'].entries()) expect(line(`changes[${i}]`), String(i)).toContain(words);
    expect(line('records[0]')).toContain('"description" is required');
    expect(w.t.web.asked).toEqual([]);
    expect(await left(w)).toEqual(before);
  });

  it('a dry run looks at the words and fetches nothing', async () => {
    const w = await world();
    const { data } = await tool(w, w.member, 'update_person', send([add({ url: 'https://files.example.org/not-there.jpg' })], { dry_run: true, records: [{ type: 'occupation', title: 'Beekeeper', scans: [{ url: DEED, description: 'The deed' }] }] }));
    expect(data).toMatchObject({ dryRun: true, waiting: 2, changes: [{ outcome: 'waits for an administrator' }] });
    expect(w.t.web.asked).toEqual([]);
    expect(await left(w)).toMatchObject({ suggestions: 0, uploads: 0, files: [] });
  });

  it('is all or nothing: what an address did not give is said, and the rest of the call is not sent', async () => {
    const w = await world();
    const files = w.t.web.files;
    files.set('https://files.example.org/slow.jpg', 'timeout');
    files.set('https://files.example.org/huge.jpg', new Uint8Array(15 * 1024 * 1024 + 1));
    files.set('https://files.example.org/drawing', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    files.set('https://files.example.org/broken.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
    const before = await left(w);
    const said = async (url: string) => (await tool(w, w.member, 'update_person', send([home, add(), add({ url })]))).error;
    for (const [url, words] of [
      ['https://files.example.org/page', 'the address answered with a web page, not a picture: give the address of the image file itself'],
      ['https://files.example.org/drawing', 'SVG'], [DEED, 'send the PDF as a scan'], ['https://files.example.org/none.jpg', 'HTTP 404'], ['https://files.example.org/slow.jpg', 'within 8 seconds'],
      ['https://files.example.org/huge.jpg', 'larger than 15 MB'], ['https://files.example.org/broken.jpg', 'could not be read as a picture'],
    ] as const) {
      const error = await said(url);
      expect(error, url).toContain('nothing was sent');
      expect(error, url).toContain('- changes[2] (');
      expect(error, url).toContain(words);
      expect(await left(w), url).toEqual(before);
    }
  });

  it('at most four files a call, and they count with the uploads of the day', async () => {
    const w = await world();
    expect((await tool(w, w.member, 'update_person', send(Array.from({ length: 5 }, () => add())))).error).toContain('at most 4 files');
    expect(w.t.web.asked).toEqual([]);
    for (let i = 0; i < UPLOADS_PER_DAY - 1; i++) expect((await w.bea.post('/api/uploads', { name: 'a.jpg', type: 'image/jpeg', size: 10 })).status).toBe(200);
    expect((await tool(w, w.member, 'update_person', send([add()]))).error).toBe('');
    expect((await tool(w, w.member, 'update_person', send([add({ caption: 'Once more' })]))).error).toContain('too_many_uploads');
    expect(w.t.web.asked).toHaveLength(1);
    expect((await w.bea.post('/api/uploads', { name: 'a.jpg', type: 'image/jpeg', size: 10 })).status).toBe(429);
  });

  it('the log has names and numbers, never an address or a word of what was sent', async () => {
    const w = await world();
    await tool(w, w.member, 'update_person', send([add()], { records: [{ type: 'occupation', title: 'Beekeeper', scans: [{ url: DEED, description: 'Secret deed' }] }] }));
    await tool(w, w.member, 'update_person', send([add({ url: 'https://files.example.org/page' })]));
    const log = JSON.stringify(w.t.log);
    expect(log).toContain('"event":"web_file_fetched"');
    expect(log).toContain('"code":"wrong_file_type"');
    for (const word of ['example.org', 'secret', 'Secret', 'hives', 'Sedge', 'deed']) expect(log, word).not.toContain(word);
  });
});

describe('a scan with a finding', () => {
  it('goes with a record as an attached file does, and becomes pages of its source once it is kept', async () => {
    const w = await world();
    const scans = [{ url: MILL, description: 'Deed book 4, p. 12: the mill' }, { url: DEED, description: 'Déed, whole' }];
    const { data, error } = await tool(w, w.member, 'update_person', { personId: 'gus', summary: 'The deed book', sources: goodSources, records: [{ type: 'occupation', title: 'Beekeeper', scans }] });
    expect(error).toBe('');
    expect(data).toMatchObject({ waiting: 1, records: [{ record: 0, outcome: 'waits for an administrator' }] });
    const id = data.records[0].id;
    const shown = ((await w.admin.get('/api/admin/suggestions?status=pending')).body.suggestions as any[]).find((s) => s.id === id);
    expect(shown.attachments).toEqual([expect.objectContaining({ name: 'Deed book 4 p 12 the mill.png', type: 'image/png' }), expect.objectContaining({ name: 'Deed whole.pdf', type: 'application/pdf', size: pdf.length })]);
    // out of quarantine and without its metadata, as any attached picture
    const kept = await rows(w, 'SELECT id, s3_key, status FROM fh.attachment ORDER BY position');
    expect(kept.map((a) => [a.s3_key.slice(0, 17), a.status])).toEqual([['uploads/attached/', 'attached'], ['uploads/attached/', 'attached']]);
    expect((await sharp(await w.t.blobs.getBytes(kept[0].s3_key)).metadata()).exif).toBeUndefined();
    expect((await w.lee.get(`/api/uploads/${kept[0].id}/file`)).status).toBe(403);
    expect((await w.admin.get(`/api/uploads/${kept[0].id}/file`)).status).toBe(302);

    expect((await keep(w, id)).status).toBe(200);
    expect((await rows(w, "SELECT role, page_number, content_type FROM fh.source_file WHERE role = 'scan' ORDER BY page_number"))).toEqual([{ role: 'scan', page_number: 1, content_type: 'image/png' }, { role: 'scan', page_number: 2, content_type: 'application/pdf' }]);
  });

  it("holds back an administrator's own record, which would otherwise apply at once", async () => {
    const w = await world();
    await w.switchOn();
    const records = [{ type: 'occupation', title: 'Beekeeper' }, { type: 'occupation', title: 'Thatcher', scans: [{ url: DEED, description: 'The deed' }] }];
    const call = { personId: 'gus', summary: 'The deed book', sources: goodSources, records };
    expect((await tool(w, w.helper, 'update_person', { ...call, dry_run: true })).data).toMatchObject({ applied: 1, waiting: 1 });
    const { data } = await tool(w, w.helper, 'update_person', call);
    expect(data).toMatchObject({ applied: 1, waiting: 1, records: [{ outcome: 'applied at once' }, { outcome: 'waits for an administrator on the site, because a scan came with it' }] });
    expect((await tool(w, w.helper, 'decide_review', { decisions: [{ id: data.records[1].id, decision: 'keep' }] })).data.results[0].outcome).toBe('needs a person');
  });

  it('goes with a report, a re-check and a journey, and is fetched only when those can be taken', async () => {
    const w = await world();
    const scans = [{ url: DEED, description: 'The certificate' }];
    const action = (await tool(w, w.member, 'list_actions')).data.actions[0].id;
    const own = await uploadFile(w.t, w.bea);
    const report = { id: action, details: 'It came by post', sources: goodSources, scans, attachments: [own] };
    // refused for another reason: nothing is asked of the web
    expect((await tool(w, w.member, 'report_action', { ...report, sources: [] })).error).toContain('Refused');
    expect((await tool(w, w.member, 'report_recheck', { id: 'nobody', result: 'Nothing', sources: goodSources, scans })).error).toContain('Refused');
    expect(w.t.web.asked).toEqual([]);
    expect((await tool(w, w.member, 'report_action', report)).data).toMatchObject({ status: 'pending', attachments: 2 });
    const wall = (await tool(w, w.member, 'list_walls')).data.walls.map((x: any) => x.id);
    let sent: any;
    for (const id of wall) sent ??= (await tool(w, w.member, 'report_recheck', { id, result: 'The register says so', outcome: 'found', sources: goodSources, scans })).data;
    expect(sent).toMatchObject({ status: 'pending', scans: 1 });
    const journey = { title: 'To Harwell', kind: 'relocation', from: { place: 'Leeds, England' }, to: { place: 'Harwell, Ohio' }, people: [{ id: 'gus' }] };
    expect((await tool(w, w.member, 'propose_journey', { journey, summary: 'Gus moved', sources: goodSources, scans })).data).toMatchObject({ status: 'pending', scans: 1 });
    // an address that gives a page: the report is not sent, and it can be sent again
    const before = await left(w);
    const bad = await tool(w, w.member, 'propose_journey', { journey, summary: 'Gus moved again', sources: goodSources, scans: [...scans, { url: 'https://files.example.org/page', description: 'A page' }] });
    expect(bad.error).toContain('scans[1]: the address answered with a web page, not a scan');
    expect(await left(w)).toEqual(before);
  });
});

describe('a new picture in a text', () => {
  const words = 'The bees came to [Gus](person:gus) first.';
  const shown = `${words}\n\n![The *first* hive](upload:hives)`;

  it('of the life story waits with it, an administrator\'s too', async () => {
    const w = await world();
    await w.switchOn();
    const change = { op: 'fields', fields: { narrative: shown }, pictures: [picture({ ref: 'hives' })] };
    for (const token of [w.member, w.helper]) {
      expect((await tool(w, token, 'update_person', send([change], { dry_run: true }))).data).toMatchObject({ applied: 0, waiting: 1 });
      const { data, error } = await tool(w, token, 'update_person', send([change]));
      expect(error).toBe('');
      expect(data).toMatchObject({ applied: 0, waiting: 1 });
      const [item] = await review(w, data.set);
      const id = item.lifeStory.newPictures[0].id;
      expect(item.after.narrative).toBe(`${words}\n\n![The *first* hive](picture:${id})`);
      expect(item.lifeStory.newPictures).toEqual([expect.objectContaining({ url: `/api/story/pictures/${id}/file`, page: PAGE, credit: 'Wikimedia Commons, J. Sedge, CC BY-SA 4.0', people: ['gus'], w: 60, h: 40 })]);
      expect((await w.admin.get(item.lifeStory.newPictures[0].url)).status).toBe(302);
      expect((await w.lee.get(item.lifeStory.newPictures[0].url)).status).toBe(403);
      if (token === w.helper) {
        expect((await keep(w, item.id)).status).toBe(200);
        expect((await gallery(w.lee)).find((x) => x.id === id)).toMatchObject({ page_url: PAGE });
      } else expect((await w.bea.del(`/api/suggestions/${item.id}`)).status).toBeLessThan(500);
    }
    expect((await left(w)).uploads).toBe(0);
  });

  it('of a story waits with the draft, the cover too, and goes up with it', async () => {
    const w = await world();
    const story = { title: 'First bees', summary: 'How the bees came', sources: goodSources, markdown: shown, hero: 'upload:mill', pictures: [picture({ ref: 'hives', people: ['gus'] }), picture({ ref: 'mill', url: MILL, caption: 'The mill' })] };
    const { data, error } = await tool(w, w.member, 'propose_story', story);
    expect(error).toBe('');
    expect(data).toMatchObject({ status: 'pending', newPictures: 2 });
    const [{ proposed }] = await rows(w, 'SELECT proposed FROM fh.suggestion WHERE id = $1', [data.id]);
    expect(JSON.stringify(proposed)).not.toContain('upload:');
    expect(proposed.pictures.map((p: any) => [p.caption, p.page, p.people])).toEqual([['Gus at the hives', PAGE, ['gus']], ['The mill', PAGE, undefined]]);
    expect(await left(w)).toMatchObject({ uploads: 0, pending: 2 });
    expect((await keep(w, data.id)).status).toBe(200);
    expect(await left(w)).toMatchObject({ pending: 0 });
    const now = (await tool(w, w.member, 'get_story', { slug: 'first-bees' })).data;
    const next = await tool(w, w.member, 'update_story', { slug: 'first-bees', version: now.version, summary: 'The mill as well', sources: goodSources, edits: [{ old_text: words, new_text: `${words}\n\n![The mill](upload:mill)` }], pictures: [picture({ ref: 'mill', url: MILL, caption: 'The mill' })] });
    expect(next.error).toBe('');
    expect(next.data).toMatchObject({ newPictures: 1, changes: { added: 1 } });
  });

  it('is refused with nothing fetched when the text and the list do not go together, and nothing stays when the web does not give it', async () => {
    const w = await world();
    const before = await left(w);
    const story = (more: Record<string, unknown>) => tool(w, w.member, 'propose_story', { title: 'First bees', summary: 'How the bees came', sources: goodSources, markdown: shown, pictures: [picture({ ref: 'hives' })], ...more });
    for (const [more, why] of [
      [{ pictures: undefined }, 'the text shows "upload:hives", which is not in `pictures`'], [{ markdown: words }, 'the text does not show it'], [{ pictures: [picture({ ref: 'hives' }), picture({ ref: 'hives' })] }, 'given to another picture'],
      [{ pictures: [picture({ ref: 'hives', credit: undefined })] }, 'pictures[0]: "credit" is required'], [{ pictures: [picture()] }, '"ref" is required'], [{ markdown: `${words} ![x](upload:hives)` }, 'line 1'], [{ sources: [] }, 'at least one source'], [{ pictures: [picture({ ref: 'hives', people: ['hal'] })] }, 'branch_closed'],
    ] as const) expect((await story(more)).error, why).toContain(why);
    expect(w.t.web.asked).toEqual([]);
    expect((await story({ pictures: [picture({ ref: 'hives', url: 'https://files.example.org/page' })] })).error).toContain('pictures[0]: the address answered with a web page');
    expect(await left(w)).toEqual(before);
  });
});

describe('the time a picture may take', () => {
  it('ends with the call: a picture that is not ready by then is too large', async () => {
    const slow = { process: () => new Promise<never>(() => undefined), strip: async () => ({ width: 1, height: 1, bytes: 1 }), preview: async () => new Uint8Array() };
    const images = inTime(slow, Date.now() + 30);
    await expect(images.process({ sourceKey: '', imageKey: '', avatarKey: '' })).rejects.toThrow(ImageError);
    await expect(inTime(slow, Date.now() + 1000).strip({ kind: 'strip', sourceKey: '', targetKey: '', contentType: '' })).resolves.toMatchObject({ bytes: 1 });
  });
});
