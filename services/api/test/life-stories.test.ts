/**
 * The life story in the story format: pictures, cards, people and source marks in `narrative`, the sources
 * and the pictures that come with a change of it, who keeps them, what readers, reviewers and assistants
 * are given, and what the import leaves alone. The invented test family.
 */
import { describe, expect, it } from 'vitest';
import type { TestApp } from './fixtures';
import { Client, fixtureRaw, fixtureVisit, inviteFor, lendRights, makeApp, reimport, sentToWait, signInAdmin, signUpRelative, uploadFile, asAssistant } from './fixtures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const DEED = { ref: 'mill-deed', kind: 'citation', title: 'Deed of the mill', citation: 'Deed book 4, page 12' };
const LETTER = { ref: 'letter', kind: 'link', title: 'A letter from Ada Rowan', url: 'https://example.org/letters/7' };
const self = [{ kind: 'self' }];
const GUS = '# A beekeeper.\n\nGus kept **bees**.';
const BEA = '# Keeps the family papers.\n\nBea still keeps **bees**.';
const FULL = [
  '# A *keeper*.[^1]', 'With [Ned](person:ned) he sold the mill.[^2]', '![The hive[^1]](picture:m-gus)', '::person ned | his son', '::place v1', '> Never again.\n> — Ada Rowan, 1901 [^2]',
].join('\n\n');

async function world() {
  const t = makeApp({ raw: { ...fixtureRaw(), visit: fixtureVisit() }, extras: true, memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, lee };
}
const rows = (t: TestApp, sql: string, args: unknown[] = []) => t.db.query<Record<string, any>>(sql, args);
const write = (c: Client, id: string, narrative: string | null, was: string | null, more: Record<string, unknown> = {}) =>
  c.post(`/api/people/${id}/profile/changes`, { op: { op: 'fields', fields: { narrative }, was: { narrative: was } }, sources: [], ...more });
const page = async (c: Client, id: string) => (await c.get(`/api/people/${id}`)).body;
const profile = async (c: Client, id: string) => (await c.get(`/api/people/${id}/profile`)).body;
const decide = (admin: Client, id: string, body: Record<string, unknown> = { decision: 'approve' }) => admin.post(`/api/admin/suggestions/${id}/decision`, body);
const made = (t: TestApp) => rows(t, 'SELECT number, title, url, says FROM fh.source WHERE number > 100000 ORDER BY number');
const cited = async (t: TestApp, id: string) => (await rows(t, "SELECT source_id FROM fh.citation WHERE person_id = $1 AND field = 'narrative' ORDER BY position", [id])).map((r) => Number(r.source_id.slice(1)));
const waiting = async (t: TestApp) => (await rows(t, "SELECT id FROM fh.media WHERE review = 'pending'")).map((r) => String(r.id));
const gallery = async (c: Client): Promise<any[]> => (await c.get('/api/media')).body;

async function assistant(t: TestApp, c: Client) {
  const token = (await c.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
  return async (name: string, args: Record<string, unknown>): Promise<{ data: any; error: string }> => {
    const headers = { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' };
    const { result } = (await new Client(t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, args) } }, { csrf: false, origin: null, cookies: false, headers })).body;
    return { data: result.structuredContent, error: result.isError ? result.content[0].text : '' };
  };
}

describe('a life story is written as a story is', () => {
  it('takes every kind of block and mark; the old form of it is clean words, and the page says what it points at', async () => {
    const { t, admin, bea } = await world();
    const r = await write(admin, 'gus', FULL, GUS);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = await page(bea, 'gus');
    expect(p.person).toMatchObject({ narrative: FULL, summary: 'A keeper.', bio: ['With Ned he sold the mill.', '“Never again.” — Ada Rowan, 1901'] });
    expect(p.lifeStory.sources.map((s: any) => s.n)).toEqual([1, 2]);
    expect(p.lifeStory.sources[0]).toMatchObject({ n: 1, title: 'Parish register of Leeds' });
    expect(Object.fromEntries(Object.entries(p.lifeStory.refs).map(([k, v]) => [k, Object.keys(v as object)]))).toEqual({ people: ['ned'], media: ['m-gus'], visits: ['v1'], journeys: [], sources: ['1', '2'] });
    expect((await profile(admin, 'gus')).lifeStory).toEqual(p.lifeStory);
    // what it marks is what the person's page cites for it, though nothing was listed beside it
    expect(await cited(t, 'gus')).toEqual([1, 2]);
    expect(p.fieldSources.narrative).toEqual([1, 2]);
    // nothing written: nothing to draw
    expect(await page(bea, 'lee')).not.toHaveProperty('lifeStory');
    expect(await profile(admin, 'lee')).not.toHaveProperty('lifeStory');
    // lists and search show none of it
    for (const path of ['/api/index', '/api/search?q=gus']) expect(JSON.stringify((await bea.get(path)).body)).not.toMatch(/picture:|sold the mill/);
  });

  it('is refused as a story is, naming the line, the mark or the source', async () => {
    const { t, admin } = await world();
    for (const [text, sources, code, why] of [
      ['One.\n\nTwo.[^deed]', [], 'invalid_change', 'line 3: the mark [^deed] has no source'],
      ['One.[^99]', [], 'invalid_change', 'line 1: source 99 is not in the record'],
      ['![x](picture:nope)', [], 'invalid_change', 'line 1: "nope" is not a picture in the record'],
      ['One.\n::person nobody', [], 'invalid_change', 'line 2: "nobody" is not a person'],
      ['[Gus](person:nobody)', [], 'invalid_change', 'does not name a person'],
      ['::house v1', [], 'invalid_change', 'a card is written'],
      ['Look ![x](picture:m-gus)', [], 'invalid_change', 'a picture stands on a line of its own'],
      ['One.[^mill-deed]\n\n[^mill-deed]: Deed', [DEED], 'invalid_change', 'not written out in the text'],
      ['One.', [DEED, DEED], 'invalid_source', 'sources[1]: the ref "mill-deed" is given to another source too'],
      ['One.', [{ ...DEED, ref: 'Mill' }], 'invalid_source', 'sources[0]: the ref "Mill" is not valid'],
      ['One.', [{ kind: 'existing', n: 1, ref: 'one' }], 'invalid_source', 'marked by its number, [^1]'],
      ['One.', [{ kind: 'self', ref: 'me' }], 'invalid_source', 'has no ref'],
    ] as const) {
      const r = await write(admin, 'gus', text, GUS, { sources });
      expect([r.status, r.body.error], text).toEqual([400, code]);
      expect(r.body.message, text).toContain(why);
    }
    expect((await page(admin, 'gus')).person.narrative).toBe(GUS);
    expect(await made(t)).toEqual([]);
  });
});

describe('the sources and pictures that come with it', () => {
  it("an administrator's are in the record at once, in one change; sent again they add nothing", async () => {
    const { t, admin, lee } = await world();
    const uploadId = await uploadFile(t, admin);
    const text = `${GUS} He sold the mill.[^mill-deed]\n\n![The mill](upload:${uploadId})\n\nNobody wrote.[^letter]`;
    const r = await write(admin, 'gus', text, GUS, { sources: [DEED, LETTER], pictures: [{ uploadId, caption: 'The mill, sold', date: 'about 1900' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const now = r.body.profile.texts.narrative.value as string;
    const id = /picture:([^)]+)/.exec(now)![1]!;
    expect(now).toBe(text.replace('[^mill-deed]', '[^100001]').replace('[^letter]', '[^100002]').replace(`upload:${uploadId}`, `picture:${id}`));
    expect(await made(t)).toMatchObject([{ number: 100001, title: DEED.title, says: DEED.citation }, { number: 100002, url: LETTER.url }]);
    expect(await waiting(t)).toEqual([]);
    // the picture is in the gallery, of the person whose page it is
    expect((await gallery(lee)).find((m) => m.id === id)).toMatchObject({ caption: 'The mill, sold', people: ['gus'] });
    const p = await page(lee, 'gus');
    expect(p.lifeStory.sources.map((s: any) => s.n)).toEqual([100001, 100002]);
    expect(Object.keys(p.lifeStory.refs.media)).toEqual([id]);
    expect(p.sources.map((s: any) => s.n)).toEqual(expect.arrayContaining([100001, 100002]));
    const log = await rows(t, 'SELECT DISTINCT table_name FROM fh.change_log WHERE suggestion_id = $1 ORDER BY table_name', [r.body.change.id]);
    expect(log.map((x) => x.table_name)).toEqual(['media', 'person', 'source']);

    // written again, by the same sources under other names and spellings
    const again = await write(admin, 'gus', `${now}\n\nMore.[^a][^b]`, now, { sources: [{ ref: 'a', title: 'deed of the  MILL', citation: DEED.citation }, { ref: 'b', title: 'Letter', url: `${LETTER.url}/#top` }] });
    expect(again.body.profile.texts.narrative.value).toBe(`${now}\n\nMore.[^100001][^100002]`);
    expect(await made(t)).toHaveLength(2);
    expect((await gallery(lee)).filter((m) => m.id === id)).toHaveLength(1);

    // a source the text rests on is not taken away from under it; taking the picture's line out leaves the picture
    const entry = (await rows(t, "SELECT id FROM fh.change_log WHERE table_name = 'source' AND row_id = 's100001' AND action = 'create'"))[0]!;
    expect((await admin.post(`/api/admin/changes/${entry.id}/undo`, { force: true })).body.error).toBe('in_use');
    const last = again.body.profile.texts.narrative.value;
    const bare = await write(admin, 'gus', 'Gus kept bees.[^100002]', last);
    expect(bare.body.change.removal).toBe(false);
    expect((await gallery(lee)).some((m) => m.id === id)).toBe(true);
    expect(await cited(t, 'gus')).toEqual([100002]);
    expect(await made(t)).toHaveLength(2);
  });

  it('a sentence with its own source leaves what the rest of the text rests on; a source for the whole replaces it', async () => {
    const { t, admin } = await world();
    await write(admin, 'gus', 'Gus kept bees.', GUS, { sources: [{ kind: 'existing', n: 2 }] });
    expect(await cited(t, 'gus')).toEqual([2]);
    await write(admin, 'gus', 'Gus kept bees. He sold.[^mill-deed]', 'Gus kept bees.', { sources: [DEED] });
    expect(await cited(t, 'gus')).toEqual([100001, 2]);
    await write(admin, 'gus', 'Gus kept bees. He sold.[^100001] So.', 'Gus kept bees. He sold.[^100001]', { sources: [{ kind: 'existing', n: 1 }] });
    expect(await cited(t, 'gus')).toEqual([100001, 1]);
  });

  it("a member's own page: the marks go by the rule for the text, and the sources are made once, when it is kept", async () => {
    const { t, admin, bea, lee } = await world();
    // an empty one is new information: at once, and a source given in the text says how they know
    const first = await write(lee, 'lee', 'I moved.[^letter]', null, { sources: [LETTER] });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.profile.texts.narrative).toMatchObject({ value: 'I moved.[^100001]', sources: [100001] });
    // so does marking one the record has, where the text before did not
    expect((await write(lee, 'lee', 'I moved.[^100001] Twice.', 'I moved.[^100001]')).body.error).toBe('source_required');

    const next = `${BEA}\n\nShe sold the mill.[^mill-deed] She wrote.[^letter][^2]`;
    const r = await write(bea, 'bea', next, BEA, { sources: [DEED, LETTER] });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    expect(await made(t)).toHaveLength(1);
    // it waits as it was sent, and says what comes with it
    expect(r.body.change.op.fields.narrative).toBe(next);
    const { lifeStory } = (await profile(bea, 'bea')).review[0];
    expect(lifeStory.newSources).toEqual([{ ref: 'mill-deed', title: DEED.title, citation: DEED.citation }, { ref: 'letter', title: LETTER.title, url: LETTER.url }]);
    expect(lifeStory).toMatchObject({ newPictures: [], sources: { added: [2], removed: [] }, pictures: { added: [], removed: [] }, words: { before: 8 } });
    expect(lifeStory.blocks.map((b: any) => b.op)).toEqual(['same', 'same', 'added']);
    expect(Object.keys(lifeStory.refs.sources)).toEqual(['2']);
    expect((await decide(admin, r.body.change.id)).status).toBe(200);
    expect((await page(admin, 'bea')).person.narrative).toBe(`${BEA}\n\nShe sold the mill.[^100002] She wrote.[^100001][^2]`);
    expect(await cited(t, 'bea')).toEqual([100002, 100001, 2]);
    expect(await made(t)).toHaveLength(2);
    // the page's history has the text as it was kept
    const past = (await bea.get('/api/people/bea/profile/history')).body.changes[0];
    expect(past.after.narrative).toContain('[^100002]');
    expect(past.lifeStory).toMatchObject({ newSources: [], sources: { added: [100002, 100001, 2] } });
  });

  it("a member's new picture waits for an administrator with the text, as one piece; kept, both are there", async () => {
    const { t, admin, bea, lee } = await world();
    const uploadId = await uploadFile(t, lee);
    // (the text alone would show at once: the page has none)
    const r = await write(lee, 'lee', `I kept a hive.[^letter]\n\n![My *hive*](upload:${uploadId})`, null, { sources: [LETTER], pictures: [{ uploadId, place: 'Harwell' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    const [id] = await waiting(t);
    expect(r.body.change).toMatchObject({ needs: 'admin', op: { fields: { narrative: `I kept a hive.[^letter]\n\n![My *hive*](picture:${id})` } }, pictures: [{ id, place: 'Harwell', people: ['lee'] }] });
    expect((await page(lee, 'lee')).person.narrative).toBeUndefined();
    expect((await gallery(admin)).some((m) => m.id === id)).toBe(false);
    const url = `/api/story/pictures/${id}/file`;
    const item = (await admin.get(`/api/review/sets/page:lee`)).body.items[0];
    expect(item).toMatchObject({ key: 'field:narrative', removal: false, critical: true, lifeStory: { newPictures: [{ id, url, people: ['lee'], w: 48, h: 32 }], newSources: [{ ref: 'letter' }], pictures: { added: [id] } } });
    expect((await admin.get(url)).status).toBe(302);
    expect((await bea.get(url)).status).toBe(403);
    expect((await decide(admin, r.body.change.id)).status).toBe(200);
    expect((await page(bea, 'lee')).person).toMatchObject({ narrative: `I kept a hive.[^100001]\n\n![My *hive*](picture:${id})`, bio: ['I kept a hive.'] });
    expect((await gallery(bea)).find((m) => m.id === id)).toMatchObject({ people: ['lee'] });
    expect(await waiting(t)).toEqual([]);
  });

  it('declined or taken back, nothing of it stays; refused, the upload can be sent again', async () => {
    const { t, admin, lee } = await world();
    const send = async (upload: string, more: Record<string, unknown> = {}, text = 'I kept a hive.[^letter]') => write(lee, 'lee', `${text}\n\n![](upload:${upload})`, null, { sources: [LETTER], ...more });
    for (const end of [(id: string) => decide(admin, id, { decision: 'reject' }), (id: string) => lee.post(`/api/suggestions/${id}/withdraw`, {})]) {
      const r = await send(await uploadFile(t, lee));
      expect(await waiting(t)).toHaveLength(1);
      expect((await end(r.body.change.id)).status).toBe(200);
      expect([await waiting(t), await made(t), (await page(lee, 'lee')).person.narrative]).toEqual([[], [], undefined]);
    }
    const mine = await uploadFile(t, lee);
    expect((await send(mine, { sources: [] })).body.error).toBe('invalid_change');
    expect((await send(mine, {}, 'x ::')).status).toBe(202);
    // one waits already: nothing of the second is kept
    expect((await send(await uploadFile(t, lee))).body.error).toBe('already_pending');
    expect(await waiting(t)).toHaveLength(1);
    expect((await send(await uploadFile(t, admin))).body.error).toBe('invalid_upload');
    expect((await send(mine, { pictures: 'x' })).body.error).toBe('invalid_change');
    expect((await lee.post('/api/people/lee/profile/changes', { op: { op: 'fields', fields: { sex: 'F' }, was: { sex: 'U' } }, sources: self, pictures: [{ uploadId: mine }] })).body.message).toContain('pictures go with');
  });

  it("someone else's page: the person agrees to the words, and only an administrator lets the picture in", async () => {
    const { t, admin, bea, lee } = await world();
    const uploadId = await uploadFile(t, lee);
    const r = await write(lee, 'bea', `${BEA}\n\n![](upload:${uploadId})`, BEA, { sources: [LETTER], pictures: [{ uploadId, people: ['bea', 'gus'] }] });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    const [id] = await waiting(t);
    const asked = (await bea.get('/api/me/approvals')).body.waiting[0];
    // a picture nobody has looked at is not opened by the person asked
    expect(asked.lifeStory.newPictures).toMatchObject([{ id, url: null, people: ['bea', 'gus'] }]);
    expect((await bea.post(`/api/me/approvals/${r.body.change.id}`, { decision: 'approve' })).body.change).toMatchObject({ needs: 'admin', state: 'waiting' });
    expect(await waiting(t)).toEqual([id]);
    expect((await decide(admin, r.body.change.id)).status).toBe(200);
    expect((await page(lee, 'bea')).lifeStory.refs.media).toHaveProperty(id!);
    expect((await gallery(lee)).find((m) => m.id === id)?.people).toEqual(['bea', 'gus']);

    // sent with a report of a death, which is another matter: the picture stays with the text
    const next = (await page(lee, 'bea')).person.narrative as string;
    const both = await lee.post('/api/people/bea/profile/changes', { op: { op: 'fields', fields: { narrative: `${next}\n\n![](upload:${await uploadFile(t, lee)})`, died: { d: '2020' } }, was: { narrative: next, died: {} } }, sources: [LETTER] });
    expect(both.status, JSON.stringify(both.body)).toBe(202);
    const [text, report] = [both.body.change, both.body.waiting[0]];
    expect([Object.keys(text.op.fields), text.pictures.map((p: any) => p.id)]).toEqual([['narrative'], await waiting(t)]);
    expect(report).not.toHaveProperty('pictures');
  });
});

describe('through an assistant', () => {
  it('reads the marks and their sources, and sends a text with `ref` and pictures by id', async () => {
    const { t, admin, lee } = await world();
    await write(admin, 'gus', FULL, GUS);
    const call = await assistant(t, lee);
    const read = (await call('get_person', { id: 'gus' })).data;
    expect(read.story).toBe(FULL);
    expect(read.sources.find((s: any) => s.n === 2).cite).toBe('[^2]');
    const form = (await call('get_person_for_update', { id: 'gus', sections: ['story'], full: true })).data;
    expect(form.narrative).toMatchObject({ value: FULL, sources: [{ n: 1, cite: '[^1]' }, { n: 2, cite: '[^2]' }] });
    expect(form.narrative).not.toHaveProperty('problem');

    const next = `${FULL}\n\nNobody wrote.[^letter]`;
    const send = (narrative: string, more: Record<string, unknown> = {}) => call('update_person', { personId: 'gus', summary: 'A letter was found', sources: [{ ref: 'letter', title: LETTER.title, url: LETTER.url }], changes: [{ op: 'fields', fields: { narrative } }], ...more });
    const r = await send(next);
    expect(r.error).toBe('');
    expect(r.data).toMatchObject({ waiting: 1, applied: 0 });
    expect(await made(t)).toEqual([]);
    expect((await decide(admin, r.data.changes[0].id)).status).toBe(200);
    expect((await page(admin, 'gus')).person.narrative).toBe(`${FULL}\n\nNobody wrote.[^100001]`);

    for (const [text, why] of [['Sold.[^deed]', 'changes[0] (invalid_change): line 1: the mark [^deed] has no source'], ['![x](upload:abc)', '"upload:abc", which is not in `pictures`'], ['![x](picture:nope)', '"nope" is not a picture']] as const) expect((await send(text)).error, text).toContain(why);
    expect((await send('One.', { sources: [{ ref: 'x', n: 1 }] })).error).toContain('sources[0]: a source of the record has no "ref"');
    expect((await send('One.', { changes: [{ op: 'fields', fields: { narrative: 'One.' }, pictures: [{ ref: 'mill', url: 'https://files.example.org/mill.jpg', caption: 'The mill', page: 'https://example.org/mill', credit: 'Public domain' }] }] })).error).toContain('pictures[0]: the text does not show it');
  });

  it("an administrator's keeps words, marks and lines taken out, never a removal of it all nor a change with a new picture", async () => {
    const { t, admin } = await world();
    await write(admin, 'gus', FULL, GUS);
    const call = await assistant(t, admin);
    await lendRights(admin);
    const send = (narrative: string | null) => call('update_person', { personId: 'gus', summary: 'Tidied the text', sources: [{ title: LETTER.title, url: LETTER.url }], changes: [{ op: 'fields', fields: { narrative } }] });
    const r = await send('With Ned he sold the mill.[^2]');
    expect(r.data.changes[0].outcome).toBe('applied at once');
    expect((await gallery(admin)).some((m) => m.id === 'm-gus')).toBe(true);
    expect((await send(null)).data.waiting).toBe(1);

    const plain = (await admin.post('/api/me/tokens', { label: 'Without the right' })).body.token as string;
    const id = await sentToWait(t, plain, 'abe', { op: 'fields', fields: { narrative: `A hive.[^1]\n\n![](upload:${await uploadFile(t, admin)})` }, was: { narrative: null } });
    const kept = await call('decide_review', { decisions: [{ id, decision: 'keep' }] });
    expect(JSON.stringify(kept)).toContain('needs a person');
    expect(await waiting(t)).toHaveLength(1);
  });
});

describe('the import and what is served', () => {
  it('leaves a text written on the site as it is, marks, pictures and cards, and its sources too', async () => {
    const { t, admin } = await world();
    const text = `${FULL}\n\nSold.[^mill-deed]`;
    await write(admin, 'gus', text, GUS, { sources: [DEED] });
    const kept = text.replace('mill-deed', '100001');
    const raw = { ...fixtureRaw(), visit: fixtureVisit() };
    await reimport(t, raw);
    await reimport(t, { ...raw, people: raw.people.map((p) => (p.id === 'gus' ? { ...p, bio: ['Research says [^12] and\n::person more.'] } : p.id === 'bea' ? { ...p, bio: ['Seen in [^1] 1901.', '::person gus'] } : p)) });
    expect((await page(admin, 'gus')).person.narrative).toBe(kept);
    expect(await cited(t, 'gus')).toEqual([1, 2, 100001]);
    // the research's own words are words, whatever they look like
    const bea = await page(admin, 'bea');
    expect(bea.person.narrative).toBe('# Keeps the family papers.\n\nSeen in \\[^1\\] 1901.\n\n\\::person gus');
    expect(bea.lifeStory).toEqual({ refs: { people: {}, media: {}, visits: {}, journeys: {}, sources: {} }, sources: [] });
    // the snapshot serves the document as it is stored, and the old writers of the text keep what they do not see
    expect((await t.app.deps.tree.person('gus'))?.person).toMatchObject({ narrative: kept, summary: 'A keeper.' });
    const bio = (await page(admin, 'gus')).person.bio as string[];
    const r = await admin.post('/api/people/gus/profile/changes', { op: { op: 'paragraph-edit', index: 0, text: 'With Ned he lost the mill.', was: bio[0] } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await page(admin, 'gus')).person.narrative).toBe(kept.replace('With [Ned](person:ned) he sold the mill.', 'With Ned he lost the mill.'));
  });
});
