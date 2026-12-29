/**
 * The sources of a story: marks of the record's sources and of those that come with a draft, what
 * publishing makes of them, and what readers, senders, administrators and assistants are given.
 * The invented test family.
 */
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { blocksToStoryMd, numberKeys, storyDiff, storyMdRefs, storyMdText, validateStoryDraft, validateStoryMd } from '../src/core/story-md';
import { urlKey } from '../src/core/story-sources';
import { importWorkspace } from '../src/db/importer';
import { SCHEMA_DIR, migrate, readMigrations } from '../src/db/migrate';
import { PgliteDb } from '../src/db/pglite';
import { loadChapter, storyVersion } from '../src/db/story-writer';
import { HELP } from '../src/mcp/help';
import { TOOL_BY_NAME } from '../src/mcp/tools';
import type { TestApp } from './fixtures';
import { Client, fixtureRaw, inviteFor, makeApp, reimport, signInAdmin, signUpRelative, asAssistant } from './fixtures';

const DEED = { ref: 'mill-deed', title: 'Deed of the mill', citation: 'Deed book 4, page 12' };
const LETTER = { ref: 'letter', title: 'A letter from Ada Rowan', url: 'https://example.org/letters/7' };
const ALMANAC = { title: 'An almanac', url: 'https://example.org/almanac' };
const WORDS = 'They sold the mill.[^mill-deed] Nobody wrote home.[^letter][^1]\n\nThe mill burned.[^mill-deed]';
const NUMBERED = 'They sold the mill.[^100001] Nobody wrote home.[^100002][^1]\n\nThe mill burned.[^100001]';

const ctx = { hasPerson: () => true, hasMedia: (id: string) => id === 'm-gus', hasVisit: () => true, hasSource: (n: number) => n < 10, hasRef: (key: string) => key === 'mill-deed' || key === 'a' };

interface World {
  t: TestApp;
  admin: Client;
  member: Client;
}
async function world(): Promise<World> {
  const t = makeApp({ raw: fixtureRaw(), extras: true, memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  return { t, admin, member: await signUpRelative(t, await inviteFor(t), 'rel@example.org') };
}
const rows = (w: World, sql: string, args: unknown[] = []) => w.t.db.query<Record<string, any>>(sql, args);
const made = (w: World) => rows(w, 'SELECT number, title, url, says, origin FROM fh.source WHERE number > 100000 ORDER BY number');
const decide = (w: World, id: string, body: Record<string, unknown> = { decision: 'approve' }) => w.admin.post(`/api/admin/suggestions/${id}/decision`, body);
const put = (c: Client, slug: string, body: Record<string, unknown>) => c.send('PUT', `/api/stories/${slug}`, body);

async function assistant(w: World, c = w.member): Promise<(name: string, args: Record<string, unknown>) => Promise<{ data: any; error: string }>> {
  const token = (await c.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
  return async (name, args) => {
    const headers = { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' };
    const { result } = (await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, args) } }, { csrf: false, origin: null, cookies: false, headers })).body;
    return { data: result.structuredContent, error: result.isError ? result.content[0].text : '' };
  };
}

describe('source marks in the text', () => {
  it('are read as numbers of the record and as keys of what comes with the draft', () => {
    expect(storyMdRefs('One.[^2][^a] Two.[^2]\n\n> Words[^mill-deed]\n> — Who [^5]\n\n![At *home*.[^a]](picture:m-gus)')).toMatchObject({ sources: [2, 5], keys: ['a', 'mill-deed'], cited: { 2: 2, 5: 1 } });
    expect(storyMdText('Sold.[^mill-deed] A \\[^letter] in words.')).toBe('Sold. A [^letter] in words.');
    expect(validateStoryMd('Sold.[^mill-deed] A \\[^nobody] in words.', ctx).refs.keys).toEqual(['mill-deed']);
    // a card's note is plain text
    expect(storyMdRefs('::person ned | He sold it.[^a]').keys).toEqual([]);
  });

  it('are refused, naming the line and the mark, when they point at nothing', () => {
    for (const [md, why] of [
      ['Words.\n\nSold.[^deed]', 'line 3: the mark [^deed] has no source. Add one with the ref "deed" to sources'],
      ['Sold.[^99]', 'line 1: source 99 is not in the record'],
      ['Sold.[^Mill Deed]', 'line 1: [^Mill Deed] is not a source mark'],
      [`Sold.[^${'a'.repeat(33)}]`, 'is not a source mark'],
      ['Sold.[^a]\n\n[^a]: Deed book 4, page 12', 'line 3: a source is not written out in the text'],
    ] as const) expect(() => validateStoryMd(md, ctx), md).toThrow(why);
    // a published text takes no key at all
    expect(() => validateStoryMd('Sold.[^a]', { ...ctx, hasRef: undefined })).toThrow('[^a] has no source');
    expect(() => validateStoryDraft({ title: 'The mill', markdown: 'Sold.', generalSources: [1, 99] }, ctx)).toThrow('generalSources: source 99');
  });

  it('are numbered when the story is published: every key, and nothing that only looks like one', () => {
    const numbers = new Map([['a', 12], ['b', 12], ['c', 7]]);
    expect(numberKeys('One.[^a][^b] Two.[^c][^12] \\[^a] and [^12][^a].\n\n::person ned | As told[^a]\n\n![A cap[^c]](picture:m-gus)', numbers)).toBe('One.[^12] Two.[^7][^12] \\[^a] and [^12].\n\n::person ned | As told[^a]\n\n![A cap[^7]](picture:m-gus)');
  });

  it('come out of the research\'s blocks, written in the text or given as `src`', () => {
    expect(
      blocksToStoryMd([
        { t: 'p', html: '<b>Sold</b> in May.[^7] [[gus|Gus]] left <i>[^2]</i>[1].', src: [7, 8] },
        { t: 'p', text: 'Plain.', src: [3] },
        { t: 'q', text: 'We are ruined.', cite: 'Ada Rowan, a letter [^4]', src: [4, 5] },
        { t: 'fig', media: 'm-gus', caption: 'The mill[^6]', src: [6, 9] },
        { t: 'fig', media: 'm-gus', src: [2] },
        { type: 'timeline', items: [{ date: '1850', text: 'Sold.[^1]', src: [1, 2] }] },
        { type: 'text', text: 'A [^key] is words, and so is \\[^12].' },
      ]),
    ).toBe(
      [
        '**Sold** in May.[^7] [Gus](person:gus) left [^2]\\[1\\].[^8]',
        'Plain.[^3]',
        '> We are ruined.[^5]\n> — Ada Rowan, a letter [^4]',
        '![The mill[^6][^9]](picture:m-gus)',
        '![[^2]](picture:m-gus)',
        '- **1850** Sold.[^1][^2]',
        'A \\[^key\\] is words, and so is \\[^12\\].',
      ].join('\n\n'),
    );
  });
});

describe('an administrator\'s story with new sources', () => {
  it('makes them sources of the record, numbers their marks and keeps the rest for the story as a whole', async () => {
    const w = await world();
    const r = await w.admin.post('/api/stories', { title: 'The mill', markdown: WORDS, sources: [DEED, LETTER, ALMANAC] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.story).toMatchObject({ markdown: NUMBERED, generalSources: [100003] });
    expect(r.body.story.sources.map((s: { n: number; title: string }) => [s.n, s.title])).toEqual([[100001, DEED.title], [100002, LETTER.title], [1, 'Parish register of Leeds'], [100003, ALMANAC.title]]);
    expect((await w.member.get('/api/stories/the-mill')).body.sources[0]).toMatchObject({ n: 100001, says: DEED.citation, from: 'site' });
    expect(await made(w)).toEqual([
      { number: 100001, title: DEED.title, url: '', says: DEED.citation, origin: 'site' },
      { number: 100002, title: LETTER.title, url: LETTER.url, says: null, origin: 'site' },
      { number: 100003, title: ALMANAC.title, url: ALMANAC.url, says: null, origin: 'site' },
    ]);
    const { updated_by: author } = (await rows(w, "SELECT updated_by FROM fh.story WHERE slug = 'the-mill'"))[0]!;
    expect(await rows(w, "SELECT row_id, action, account_id, detail FROM fh.change_log WHERE table_name = 'source' AND action = 'create' ORDER BY id")).toEqual(['s100001', 's100002', 's100003'].map((row_id) => ({ row_id, action: 'create', account_id: author, detail: { story: 'the-mill', author } })));
  });

  it('uses the record\'s source when it has it: the same address, or the same title and citation', async () => {
    expect(urlKey('https://Example.org/register/#page=2')).toBe(urlKey('https://example.org/register'));
    expect(urlKey('https://example.org/register?p=1')).not.toBe(urlKey('https://example.org/register'));
    const w = await world();
    const r = await w.admin.post('/api/stories', {
      title: 'Bees',
      markdown: 'Swarmed.[^a][^1] Counted.[^b] Kept.[^c]',
      sources: [{ ref: 'a', title: 'Another name', url: 'https://example.org/register/#top' }, { ref: 'b', title: ' census  RETURN', citation: 'household of Ned Alder' }, { ref: 'c', title: 'Census return', url: 'https://example.org/other-census' }, { title: 'The ledger', url: 'https://example.org/ledger/' }],
    });
    expect(r.body.story).toMatchObject({ markdown: 'Swarmed.[^1] Counted.[^2] Kept.[^100001]', generalSources: [5] });
    expect((await made(w)).map((s) => s.title)).toEqual(['Census return']);
  });

  it('adds nothing when the same is saved again, and `generalSources` sets the list', async () => {
    const w = await world();
    const first = (await w.admin.post('/api/stories', { title: 'The mill', markdown: WORDS, sources: [DEED, LETTER, ALMANAC] })).body.story;
    const updates = () => rows(w, "SELECT id FROM fh.change_log WHERE table_name = 'story' AND row_id = 'the-mill' AND action = 'update'");
    // with its keys still in the text, as an editor that was left open sends it
    const again = await put(w.admin, 'the-mill', { version: first.version, markdown: WORDS, sources: [DEED, LETTER, ALMANAC] });
    expect(again.body.story).toMatchObject({ version: first.version, markdown: NUMBERED, generalSources: [100003] });
    expect(await updates()).toEqual([]);

    const more = (await put(w.admin, 'the-mill', { version: first.version, markdown: `${NUMBERED}\n\nIt was rebuilt.[^2][^3]`.replace('[^3]', '[^deed]'), sources: [{ ...DEED, ref: 'deed' }] })).body.story;
    expect(more.markdown).toBe(`${NUMBERED}\n\nIt was rebuilt.[^2][^100001]`);
    expect(more.generalSources).toEqual([100003]);
    expect(await made(w)).toHaveLength(3);

    // a source the text comes to mark is no longer one of the story as a whole
    const marked = (await put(w.admin, 'the-mill', { version: more.version, markdown: `${more.markdown}[^100003]` })).body.story;
    expect(marked.generalSources).toEqual([]);
    expect((await rows(w, "SELECT general_sources FROM fh.story WHERE slug = 'the-mill'"))[0]!.general_sources).toBeNull();
    const set = (await put(w.admin, 'the-mill', { version: marked.version, markdown: marked.markdown, generalSources: [5, 1] })).body.story;
    expect(set.generalSources).toEqual([5]);
    expect(set.version).not.toBe(marked.version);
    const none = (await put(w.admin, 'the-mill', { version: set.version, markdown: set.markdown, generalSources: [] })).body.story;
    expect([none.generalSources, none.version]).toEqual([[], marked.version]);
  });

  it('refuses a source or a mark that is wrong, saying which, and writes nothing', async () => {
    const w = await world();
    for (const [body, code, message] of [
      [{ markdown: 'Sold.[^deed]', sources: [DEED] }, 'invalid_story', 'line 1: the mark [^deed] has no source'],
      [{ markdown: 'Sold.[^99]' }, 'invalid_story', 'line 1: source 99'],
      [{ markdown: 'Sold.', sources: [DEED, { ...LETTER, ref: 'mill-deed' }] }, 'invalid_source', 'sources[1]: the ref "mill-deed" is given to another source too'],
      [{ markdown: 'Sold.', sources: [{ ...DEED, ref: 'Mill Deed' }] }, 'invalid_source', 'sources[0]: the ref "Mill Deed" is not valid'],
      [{ markdown: 'Sold.', sources: [{ ...DEED, ref: '12' }] }, 'invalid_source', 'sources[0]: the ref "12" is not valid'],
      [{ markdown: 'Sold.[^a]', sources: [{ ref: 'a' }] }, 'invalid_source', 'sources[0]: Each source needs a title'],
      [{ markdown: 'Sold.', sources: [{ title: 'A page', url: 'ftp://example.org' }] }, 'invalid_source', 'sources[0]: Source links must be http(s)'],
      [{ markdown: 'Sold.', sources: 'a deed' }, 'invalid_source', 'sources must be a list'],
      [{ markdown: 'Sold.', generalSources: [99] }, 'invalid_story', 'generalSources: source 99'],
    ] as const) {
      for (const c of [w.admin, w.member]) {
        const r = await c.post('/api/stories', { title: 'The mill', summary: 'How it was sold', ...body });
        expect([r.status, r.body.error], message).toEqual([400, code]);
        expect(r.body.message).toContain(message);
      }
    }
    expect(await made(w)).toEqual([]);
    expect(await rows(w, 'SELECT id FROM fh.suggestion')).toEqual([]);
  });
});

describe('a member\'s story with new sources', () => {
  const send = async (w: World) => (await w.member.post('/api/stories', { title: 'The mill', summary: 'How it was sold', markdown: WORDS, sources: [DEED, LETTER, ALMANAC] })).body.suggestion;

  it('waits as it was sent, and its sender and an administrator can read its marks', async () => {
    const w = await world();
    const sent = await send(w);
    const newSources = [DEED, LETTER, ALMANAC];
    expect(sent).toMatchObject({ status: 'pending', proposed: { story: { markdown: WORDS } }, newSources });
    expect((await w.member.get('/api/suggestions')).body.suggestions[0]).toMatchObject({ newSources, sources: newSources });
    expect((await w.admin.get('/api/admin/suggestions')).body.suggestions[0].newSources).toEqual(newSources);
    const review = (await w.admin.get(`/api/admin/suggestions/${sent.id}/story-diff`)).body;
    expect(review.newSources).toEqual(newSources);
    expect(review.diff.blocks[0].after).toContain('[^mill-deed]');
    expect(await made(w)).toEqual([]);
  });

  it('is published with them when it is approved, once', async () => {
    const w = await world();
    const { id } = await send(w);
    const decided = (await decide(w, id)).body.suggestion;
    expect(decided.newSources).toBeUndefined();
    expect(decided.proposed.story).toMatchObject({ slug: 'the-mill', markdown: NUMBERED, generalSources: [100003] });
    expect((await w.member.get('/api/stories/the-mill')).body).toMatchObject({ markdown: NUMBERED, generalSources: [100003] });
    expect(await made(w)).toHaveLength(3);
    const author = (await rows(w, 'SELECT author_id FROM fh.suggestion WHERE id = $1', [id]))[0]!.author_id;
    expect((await rows(w, "SELECT suggestion_id, detail FROM fh.change_log WHERE table_name = 'source' AND action = 'create'"))[0]).toEqual({ suggestion_id: id, detail: { story: 'the-mill', author } });
    // another story resting on the same: the same sources
    const second = (await w.member.post('/api/stories', { title: 'The mill again', summary: 'More of it', markdown: 'Sold.[^mill-deed]', sources: [DEED] })).body.suggestion;
    expect((await decide(w, second.id)).status).toBe(200);
    expect((await w.member.get('/api/stories/the-mill-again')).body.markdown).toBe('Sold.[^100001]');
    expect(await made(w)).toHaveLength(3);
  });

  it('leaves nothing behind when it is declined, and an administrator\'s edited text may use its marks', async () => {
    const w = await world();
    const { id } = await send(w);
    expect((await decide(w, id, { decision: 'reject', note: 'Not yet' })).body.suggestion).toMatchObject({ status: 'rejected', newSources: [DEED, LETTER, ALMANAC] });
    expect(await made(w)).toEqual([]);

    const next = await send(w);
    const bad = await decide(w, next.id, { decision: 'approve', story: { title: 'The mill', markdown: 'Sold.[^nothing]' } });
    expect([bad.status, bad.body.error]).toEqual([400, 'invalid_story']);
    expect((await decide(w, next.id, { decision: 'approve', story: { title: 'The mill', markdown: 'Sold, all of it.[^mill-deed]' } })).status).toBe(200);
    expect((await w.member.get('/api/stories/the-mill')).body).toMatchObject({ markdown: 'Sold, all of it.[^100001]', generalSources: [100002, 100003] });
  });

  it('may add a source alone to a story, but not one the story rests on already', async () => {
    const w = await world();
    const { version, markdown } = (await w.member.get('/api/stories/the-alders')).body;
    const sent = await put(w.member, 'the-alders', { version, markdown, summary: 'A source for it', sources: [ALMANAC] });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect((await decide(w, sent.body.suggestion.id)).status).toBe(200);
    const now = (await w.member.get('/api/stories/the-alders')).body;
    expect(now).toMatchObject({ markdown, generalSources: [100001] });
    expect((await put(w.member, 'the-alders', { version: now.version, markdown, summary: 'Again', sources: [ALMANAC] })).body.message).toContain('Nothing is changed');
    const less = await put(w.member, 'the-alders', { version: now.version, markdown, summary: 'Not from there', generalSources: [] });
    expect((await w.admin.get(`/api/admin/suggestions/${less.body.suggestion.id}/story-diff`)).body.diff.fields).toEqual([{ name: 'generalSources', before: [100001], after: null }]);
    expect((await decide(w, less.body.suggestion.id)).status).toBe(200);
    expect((await w.member.get('/api/stories/the-alders')).body).toMatchObject({ generalSources: [], version });
  });
});

describe('the assistants\' tools', () => {
  it('say how marks are written once, for the tools that write', () => {
    for (const phrase of ['`[^12]` is source number 12 of the record', '[^mill-deed]', '"ref": "mill-deed"']) {
      // (in what they read before they write, and not in the descriptions, which every assistant is given)
      expect(HELP.stories!.text, phrase).toContain(phrase);
      for (const name of ['propose_story', 'update_story']) expect(TOOL_BY_NAME.get(name)!.description).toContain('get_help {"topic": "stories"}');
    }
  });

  it('propose with keys, read the marks back, and add another with an edit', async () => {
    const w = await world();
    const tool = await assistant(w);
    const story = { title: 'The mill', summary: 'How it was sold', markdown: WORDS };
    expect((await tool('propose_story', { ...story, sources: [DEED] })).error).toMatch(/Refused \(invalid_story\): line 1: the mark \[\^letter\] has no source.*Nothing was submitted/);
    expect((await tool('propose_story', { ...story, sources: [DEED, { ...LETTER, ref: 'Letter' }] })).error).toContain('Refused (invalid_source): sources[1]: the ref "Letter" is not valid');
    const { data } = await tool('propose_story', { ...story, sources: [DEED, LETTER, ALMANAC] });
    expect((await decide(w, data.id)).status).toBe(200);

    const read = (await tool('get_story', { slug: 'the-mill' })).data;
    expect(read.problem).toBeUndefined();
    expect(read.sources).toEqual([
      { n: 100001, cite: '[^100001]', title: DEED.title, says: DEED.citation, cited: 2 },
      { n: 100002, cite: '[^100002]', title: LETTER.title, url: LETTER.url, says: 'It says so.', cited: 1 },
      { n: 1, cite: '[^1]', title: 'Parish register of Leeds', url: 'https://example.org/register', says: 'Baptism of Gus Alder', cited: 1 },
      { n: 100003, cite: '[^100003]', title: ALMANAC.title, url: ALMANAC.url, says: 'It says so.', cited: 0 },
    ]);
    expect(read.generalSources).toEqual([100003]);

    const edits = [{ old_text: 'The mill burned.[^100001]', new_text: 'The mill burned.[^100001][^paper]' }];
    const base = { slug: 'the-mill', version: read.version, summary: 'A newspaper for the fire' };
    expect((await tool('update_story', { ...base, edits })).error).toContain('Nothing was submitted');
    const update = await tool('update_story', { ...base, edits, sources: [{ ref: 'paper', title: 'Leeds Gazette', citation: '4 May 1851, page 2' }] });
    expect(update.error).toBe('');
    expect((await decide(w, update.data.id)).status).toBe(200);
    expect((await tool('get_story', { slug: 'the-mill' })).data).toMatchObject({ markdown: NUMBERED.replace('burned.[^100001]', 'burned.[^100001][^100004]'), generalSources: [100003] });
  });

  it('may send sources alone, for the story as a whole', async () => {
    const w = await world();
    const tool = await assistant(w);
    const { version } = (await tool('get_story', { slug: 'the-alders' })).data;
    expect((await tool('update_story', { slug: 'the-alders', version, summary: 'Nothing' })).error).toContain('`sources`');
    const sent = await tool('update_story', { slug: 'the-alders', version, summary: 'An almanac', sources: [ALMANAC] });
    expect(sent.data.changes).toMatchObject({ added: 0, changed: 0, removed: 0 });
    expect((await decide(w, sent.data.id)).status).toBe(200);
    expect((await tool('get_story', { slug: 'the-alders' })).data.generalSources).toEqual([100001]);
  });
});

describe('what stands beside it', () => {
  it('leaves the version of a story without general sources as it was', async () => {
    const w = await world();
    const c = (await loadChapter(w.t.db, 'the-alders'))!;
    expect(c.version).toBe(storyVersion({ title: c.title, dek: c.dek, kicker: c.kicker, hero: c.hero, people: c.people!, markdown: c.markdown, generalSources: [] }));
    // worked out before general sources were stored
    expect(storyVersion({ title: 'The mill', people: ['gus'], markdown: 'Sold.' })).toBe('5927013fe5a9a887');
    expect(storyDiff(c, { title: c.title, markdown: c.markdown }).fields).toEqual([]);
  });

  it('an import brings the research\'s marks, says which point at nothing, and leaves general sources alone', async () => {
    const w = await world();
    const raw = (html: string) => {
      const r = fixtureRaw();
      r.stories[0]!.body = [{ t: 'p', html, src: [2] }];
      return r;
    };
    await reimport(w.t, raw('Once there were bees.[^1]'));
    const { version, ...story } = (await w.member.get('/api/stories/the-alders')).body;
    expect(story).toMatchObject({ markdown: 'Once there were bees.[^1][^2]', generalSources: [], sources: [{ n: 1 }, { n: 2 }] });
    expect((await importWorkspace(w.t.db, raw('Bees.[^77]'), { nowMs: w.t.now(), dryRun: true })).skipped).toContain('chapter the-alders: marks 1 source number(s) the record does not have');

    expect((await put(w.admin, 'the-alders', { version, markdown: story.markdown, generalSources: [5] })).body.story.generalSources).toEqual([5]);
    await reimport(w.t, raw('Later there were more.[^1]'));
    expect((await w.member.get('/api/stories/the-alders')).body).toMatchObject({ markdown: story.markdown, generalSources: [5] });
    // nor when the import does write the row
    await w.t.db.execute("UPDATE fh.story SET contributed_by = NULL, site_edited_at = NULL WHERE slug = 'the-alders'");
    await reimport(w.t, raw('And then none.[^1]'));
    expect((await w.member.get('/api/stories/the-alders')).body).toMatchObject({ markdown: 'And then none.[^1][^2]', generalSources: [5] });
  });

  it('a source a story rests on is not taken back', async () => {
    const w = await world();
    const { version } = (await w.admin.post('/api/stories', { title: 'The mill', markdown: 'Sold.[^mill-deed]', sources: [DEED, ALMANAC] })).body.story;
    const entries = await rows(w, "SELECT id, row_id FROM fh.change_log WHERE table_name = 'source' AND action = 'create' ORDER BY id");
    for (const e of entries) {
      const r = await w.admin.post(`/api/admin/changes/${e.id}/undo`, { reason: 'A mistake', force: true });
      expect([r.status, r.body.error], JSON.stringify(r.body)).toEqual([409, 'in_use']);
      expect(r.body.message).toContain('The mill');
    }
    await put(w.admin, 'the-mill', { version, markdown: 'Sold.', generalSources: [] });
    expect((await w.admin.post(`/api/admin/changes/${entries[0]!.id}/undo`, { reason: 'A mistake' })).status).toBe(200);
  });

  it('migration 014 applies on top of a database at 013 that holds stories, and changes no row', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fh-mig-'));
    try {
      for (const f of readdirSync(SCHEMA_DIR)) if (/^0(0\d|1[0-3])_.*\.sql$/.test(f)) copyFileSync(join(SCHEMA_DIR, f), join(dir, f));
      const db = new PgliteDb();
      expect((await migrate(db, { dir })).applied).toHaveLength(13);
      await db.execute("INSERT INTO fh.story (slug, title, body_md) VALUES ('the-mill', 'The mill', 'Sold.[^1]')");
      const before = await db.query('SELECT * FROM fh.story');
      expect((await migrate(db)).applied[0]).toBe('014_story_sources');
      expect(await db.query('SELECT * FROM fh.story')).toEqual(before.map((r) => ({ ...r, general_sources: null, moved_to: null })));
      expect((await migrate(db)).applied).toEqual([]);
      // one statement, that can be sent again
      expect(readMigrations().find((m) => m.version === '014')!.statements).toEqual(['ALTER TABLE fh.story ADD COLUMN IF NOT EXISTS general_sources jsonb']);
      await db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
