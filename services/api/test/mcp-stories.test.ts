/**
 * Stories: the markdown document, listing and reading it without loss, ideas, new drafts, new
 * versions of a chapter from the assistant tools and the site's editor, what an administrator sees
 * and decides, and what an import fills and leaves alone.
 * The invented test family; nothing a tool sends is published without an administrator.
 */
import { describe, expect, it } from 'vitest';
import type { StoryDraft } from '../src/core/blocks';
import { blocksToStoryMd, onlyRewords, parseStoryMd, storyDiff, storyMdRefs, storyMdText, storyUnchanged, validateStoryMd } from '../src/core/story-md';
import { isLifeSummary } from '../src/core/suggestions';
import { importWorkspace } from '../src/db/importer';
import { HELP } from '../src/mcp/help';
import { INSTRUCTIONS } from '../src/mcp/protocol';
import { STORY_GUIDE } from '../src/mcp/stories';
import { TOOL_BY_NAME } from '../src/mcp/tools';
import type { TestApp } from './fixtures';
import { Client, fixtureCopies, fixtureRaw, fixtureService, fixtureVisit, goodSources, inviteFor, makeApp, reimport, signInAdmin, signUpRelative, asAssistant } from './fixtures';

const journeys = () => ({
  sources: [],
  journeys: [{ id: 'alder-crossing', title: 'The Alders cross', kind: 'emigration', from: { place: 'Liverpool, England' }, to: { place: 'Philadelphia, Pennsylvania' }, people: [{ id: 'abe' }], src: [1] }],
});

const fullRaw = () => ({ ...fixtureRaw(), service: fixtureService(), visit: fixtureVisit(), copies: fixtureCopies(), journeys: journeys() });

interface World {
  t: TestApp;
  admin: Client;
  token: string;
}

async function world(raw = fullRaw()): Promise<World> {
  const t = makeApp({ raw, extras: true, memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const token = (await admin.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
  return { t, admin, token };
}

async function tool(w: World, name: string, args: Record<string, unknown> = {}, token = w.token): Promise<{ data: any; isError: boolean; text: string }> {
  const headers = { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' };
  const r = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, args) } }, { csrf: false, origin: null, cookies: false, headers });
  expect(r.status).toBe(200);
  const result = r.body.result;
  expect(result, JSON.stringify(r.body).slice(0, 300)).toBeDefined();
  return result.isError ? { data: undefined, isError: true, text: result.content[0].text } : { data: result.structuredContent, isError: false, text: result.content[0].text };
}

async function ok(w: World, name: string, args: Record<string, unknown> = {}, token?: string): Promise<any> {
  const r = await tool(w, name, args, token);
  expect(r.isError, r.text).toBe(false);
  return r.data;
}

async function refusal(w: World, name: string, args: Record<string, unknown>, token?: string): Promise<string> {
  const r = await tool(w, name, args, token);
  expect(r.isError, r.text).toBe(true);
  return r.text;
}

async function relative(w: World): Promise<string> {
  const c = await signUpRelative(w.t, await inviteFor(w.t), 'rel@example.org');
  return (await c.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
}

const decide = (w: World, id: string, body: Record<string, unknown> = { decision: 'approve' }) => w.admin.post(`/api/admin/suggestions/${id}/decision`, body);
const diffOf = async (w: World, id: string) => (await w.admin.get(`/api/admin/suggestions/${id}/story-diff`)).body;
const read = (w: World, slug: string) => ok(w, 'get_story', { slug });

/** One of everything the grammar has. */
const EVERYTHING = [
  '# A swarm, and the week after it',
  '## The night of the swarm',
  'When the **hives** emptied, [Gus](person:gus) *ran*.[^1] The [society](https://example.org/bees) wrote of it.[^2]',
  '- one hive\n- another',
  '1. first\n2. second',
  '> Ned, head; Ada, wife\n> — Census return, 1950 [^2]',
  '![Gus with his [hives](person:gus)](picture:m-gus)',
  '::person ned | He kept the ledger',
  '::place v1 | Where it ended',
  '::journey alder-crossing',
  'They came home by dusk.[^5]',
].join('\n\n');

const draftArgs = (over: Record<string, unknown> = {}) => ({ title: 'The swarm', kicker: 'Leeds', dek: 'A summer of bees.', hero: 'm-gus', people: ['gus', 'ned'], markdown: EVERYTHING, summary: 'The bees left and were followed', sources: goodSources, ...over });

async function published(w: World, over: Record<string, unknown> = {}): Promise<string> {
  const made = await ok(w, 'propose_story', draftArgs(over));
  expect((await decide(w, made.id)).status).toBe(200);
  return ((await w.admin.get('/api/admin/suggestions?status=approved')).body.suggestions as { id: string; proposed: { story: { slug: string } } }[]).find((s) => s.id === made.id)!.proposed.story.slug;
}

const PITCH = { pitch: 'A swarm left the Rowan hives and two families spent a week quarrelling over it.', why: 'Both families wanted the bees, and only one could keep them.', people: ['gus', 'ned'] };

describe('the guide', () => {
  it('is the topic `stories`, whole, and every tool that pitches or writes sends an assistant there first', () => {
    expect(HELP.stories!.text).toContain(STORY_GUIDE);
    expect(STORY_GUIDE.split('\n')).toHaveLength(11);
    // (read once, when a story is written, and not by every assistant in every conversation)
    expect(INSTRUCTIONS).toContain('read the topic `stories` before you pitch or write one');
    for (const name of ['pitch_story', 'propose_story', 'update_story']) expect(TOOL_BY_NAME.get(name)!.description, name).toContain('Read get_help {"topic": "stories"} once before');
    for (const name of ['pitch_story', 'propose_story', 'update_story']) expect(TOOL_BY_NAME.get(name)!.description, name).toContain('waits for an administrator');
    expect(TOOL_BY_NAME.get('get_story')!.description).not.toContain('one per branch');
    expect(TOOL_BY_NAME.has('suggest_change')).toBe(false);
  });
});

const ctx = { hasPerson: (id: string) => id !== 'ghost', hasMedia: (id: string) => id === 'm-gus', hasVisit: (id: string) => id === 'v1', hasJourney: (id: string) => id === 'alder-crossing', hasSource: (n: number) => n < 10 };

describe('the story document', () => {
  it('reads every kind of block, and finds what it refers to', () => {
    expect(parseStoryMd(EVERYTHING).map((b) => b.kind)).toEqual(['big', 'heading', 'paragraph', 'list', 'numbered', 'quote', 'picture', 'card', 'card', 'card', 'paragraph']);
    expect(parseStoryMd(EVERYTHING)[5]).toMatchObject({ texts: ['Ned, head; Ada, wife'], attribution: 'Census return, 1950 [^2]', line: 13 });
    expect(storyMdRefs(EVERYTHING)).toMatchObject({ people: ['gus', 'ned'], media: ['m-gus'], visits: ['v1'], journeys: ['alder-crossing'], sources: [1, 2, 5] });
    expect(validateStoryMd(`\r\n${EVERYTHING.replace(/\n/g, '\r\n')}  \r\n\r\n`, ctx).markdown).toBe(EVERYTHING);
    expect(storyMdText('A \\[^1] mark, a [link](person:gus) and *this*.[^2]\n::person ned | Note')).toBe('A [^1] mark, a link and this.\nNote');
    // a card or picture needs no empty line round it; two quotes stay two
    expect(parseStoryMd('Words.\n::person ned\nMore.').map((b) => b.kind)).toEqual(['paragraph', 'card', 'paragraph']);
    expect(parseStoryMd('> a\n>\n> b\n> — who\n\n> c').map((b) => [b.kind, b.texts, b.attribution])).toEqual([['quote', ['a', 'b'], 'who'], ['quote', ['c'], undefined]]);
  });

  it('refuses what is not in the grammar or the record, naming the line', () => {
    for (const [md, why] of [
      ['Words.\n\n![x](picture:m-none)', 'line 3: "m-none" is not a picture'],
      ['Words.\n\n![x](https://example.org/a.jpg)', 'line 3: a picture is written'],
      ['Words ![x](picture:m-gus) in a line.', 'line 1: a picture stands on a line of its own'],
      ['Words.\n::person ghost', 'line 2: "ghost" is not a person'],
      ['Words.\n::place v9', 'line 2: "v9" is not a place to visit'],
      ['Words.\n::journey nowhere', 'line 2: "nowhere" is not a journey'],
      ['Words.\n::map Leeds', 'line 2: a card is written'],
      ['Met [Nobody](person:ghost).', 'line 1: [words](person:ghost)'],
      ['A claim.[^99]', 'line 1: source 99'],
      ['## Only a heading', 'at least one paragraph'],
      [`Long. ${'x'.repeat(60_000)}`, 'at most 60000 characters'],
    ] as const) {
      expect(() => validateStoryMd(md, ctx), md.slice(0, 40)).toThrow(why);
    }
    // angle brackets are words
    expect(validateStoryMd('A <script> is only words.', ctx).refs.words).toBe(5);
  });

  it('is made from typed blocks and from the research\'s older ones without losing anything', () => {
    const md = blocksToStoryMd([
      { type: 'heading', text: 'Hives #' },
      { type: 'text', text: 'Met <b>[[gus|Gus]]</b> &amp; [[ned|his <i>father</i>]] * [1].\n\nThen more.', src: [1, 2] },
      { type: 'text', text: '1872. A year.' },
      { type: 'quote', text: 'Words', source: 'A letter', n: 5 },
      { type: 'figure', media: 'm-gus', caption: 'A <i>caption</i>' },
      { type: 'person', id: 'ned', note: 'Note' },
      { type: 'place', visit: 'v1' },
      { type: 'journey', id: 'alder-crossing' },
      { type: 'timeline', title: 'In short', items: [{ date: '1950', text: 'Born.', src: [1], people: ['gus', 'ada'] }] },
      { type: 'map', title: 'Where', places: [{ name: 'Leeds, England', cc: 'GB', year: 1950, note: 'Home' }] },
      { t: 'people', ids: ['sam'] },
      { t: 'p', html: '::not a card' },
    ]);
    expect(md).toBe(
      [
        '## Hives \\#',
        'Met **[Gus](person:gus)** & [his *father*](person:ned) \\* \\[1\\].',
        'Then more.[^1][^2]',
        '1872\\. A year.',
        '> Words\n> — A letter [^5]',
        '![A *caption*](picture:m-gus)',
        '::person ned | Note',
        '::place v1',
        '::journey alder-crossing',
        '## In short',
        '- **1950** Born.[^1]',
        '::person ada',
        '## Where',
        '- Leeds, England (1950): Home',
        '::person sam',
        '\\::not a card',
      ].join('\n\n'),
    );
    expect(() => validateStoryMd(md, ctx)).not.toThrow();
  });
});

describe('reading a story', () => {
  it('lists the stories with their size and version', async () => {
    const w = await world();
    const { stories } = await ok(w, 'get_story');
    expect(stories).toEqual([expect.objectContaining({ slug: 'the-alders', words: 4, minutes: 1, people: 1, origin: 'research', version: expect.any(String) })]);
  });

  it('gives the document as stored, what its marks point at, and the same to the site', async () => {
    const w = await world();
    const slug = await published(w);
    const story = await read(w, slug);
    expect(story).toMatchObject({
      markdown: EVERYTHING,
      origin: 'site',
      hero: 'm-gus',
      people: [{ id: 'gus' }, { id: 'ned' }],
      pictures: [{ id: 'm-gus', caption: 'Gus with his hives' }],
      places: [{ id: 'v1', title: 'Grave of Gus Alder' }],
      journeys: [{ id: 'alder-crossing', title: 'The Alders cross' }],
      // (the last came with the draft and no sentence marks it)
      sources: [{ n: 1, title: 'Parish register of Leeds' }, { n: 2, title: 'Census return', cite: '[^2]', cited: 2 }, { n: 5, title: 'Café ledger' }, { n: 100001, title: 'Parish register', cited: 0 }],
      generalSources: [100001],
    });
    expect(story.problem).toBeUndefined();
    const page = (await w.admin.get(`/api/stories/${slug}`)).body;
    expect(page).toMatchObject({ format: 3, markdown: EVERYTHING, version: story.version, mentioned: [], refs: { sources: { 5: { n: 5 } } } });
    expect(page.body).toBeUndefined();
    expect((await w.t.db.query("SELECT journey_id FROM fh.story_journey WHERE story_slug = 'the-swarm'"))).toEqual([{ journey_id: 'alder-crossing' }]);
  });
});

describe('a new version of a story', () => {
  it('sends the document read back: unchanged is refused, one edit is accepted and nothing else moves', async () => {
    const w = await world();
    const slug = await published(w);
    const { markdown, version } = await read(w, slug);
    expect(await refusal(w, 'update_story', { slug, version, summary: 'No change', markdown })).toContain('Nothing is changed');

    const made = await ok(w, 'update_story', { slug, version, summary: 'A plainer sentence', edits: [{ old_text: '*ran*.', new_text: 'ran after them.' }] });
    expect(made).toMatchObject({ status: 'pending', kind: 'story', replaces: slug, changes: { added: 0, removed: 0, changed: 1, fields: [] } });
    // nothing changes until an administrator says so
    expect((await read(w, slug)).version).toBe(version);
    expect((await decide(w, made.id)).status).toBe(200);
    const after = await read(w, slug);
    expect(after.version).not.toBe(version);
    expect(after.markdown).toBe(markdown.replace('*ran*.', 'ran after them.'));
    expect(after).toMatchObject({ dek: 'A summer of bees.', kicker: 'Leeds', people: [{ id: 'gus' }, { id: 'ned' }] });
  });

  it('applies edits in turn, each to text that stands once', async () => {
    const w = await world();
    const slug = await published(w);
    const { markdown, version } = await read(w, slug);
    const send = (extra: Record<string, unknown>) => tool(w, 'update_story', { slug, version, summary: 'A change', sources: goodSources, ...extra });
    expect((await send({ edits: [{ old_text: 'not there', new_text: '' }] })).text).toContain('edits[0]: old_text does not occur');
    expect((await send({ edits: [{ old_text: 'by dusk', new_text: 'at dawn' }, { old_text: 'hive', new_text: 'box' }] })).text).toMatch(/edits\[1\]: old_text occurs \d+ times/);
    expect((await send({ edits: [{ old_text: 'by dusk' }] })).text).toContain('edits[0]: "new_text" is required');
    expect((await send({ edits: [{ old_text: 'by dusk', new_text: 'at dawn' }], markdown })).text).toContain('not both');
    const made = await send({ title: 'The swarm comes home', edits: [{ old_text: 'by dusk', new_text: 'by the evening' }, { old_text: 'the evening', new_text: 'nightfall' }] });
    expect(made.isError, made.text).toBe(false);
    expect((await decide(w, made.data.id)).status).toBe(200);
    expect(await read(w, slug)).toMatchObject({ title: 'The swarm comes home', markdown: markdown.replace('by dusk', 'by nightfall') });
  });

  it('wants sources from an assistant for what it adds, not for rewording or taking out', async () => {
    const w = await world();
    const slug = await published(w);
    const { version } = await read(w, slug);
    const send = (extra: Record<string, unknown>) => tool(w, 'update_story', { slug, version, summary: 'A change', ...extra });
    expect((await send({ edits: [{ old_text: 'by dusk.[^5]', new_text: 'by dusk.[^5]\n\nAnd more happened.' }] })).text).toContain('source_required');
    expect((await send({ edits: [{ old_text: 'by dusk.[^5]', new_text: 'by dusk.' }] })).text).toContain('source_required');
    expect((await send({ edits: [{ old_text: '- one hive\n- another', new_text: '- one hive' }] })).text).toContain('source_required');
    expect((await send({ edits: [{ old_text: 'came home by dusk', new_text: 'were home by dusk' }] })).isError).toBe(false);
    expect((await send({ edits: [{ old_text: '::person ned | He kept the ledger\n\n', new_text: '' }] })).isError).toBe(false);
    expect((await send({ title: 'Another name for it' })).isError).toBe(false);
  });

  it('refuses a stale version, an unknown story, and a new draft under a taken address', async () => {
    const w = await world();
    const slug = await published(w);
    const { version } = await read(w, slug);
    expect(await refusal(w, 'update_story', { slug, version: '0000000000000000', summary: 'Old', title: 'Old news' })).toContain('changed_since');
    expect(await refusal(w, 'update_story', { slug: 'no-such-story', version, summary: 'Lost', title: 'Lost' })).toContain('propose_story');
    expect(await refusal(w, 'propose_story', draftArgs({ slug }))).toContain('update_story');
    expect((await w.admin.get('/api/admin/suggestions')).body.suggestions).toEqual([]);
  });

  it('is held to its version when it is decided, unless the administrator has looked', async () => {
    const w = await world();
    const slug = await published(w);
    const { version } = await read(w, slug);
    const first = await ok(w, 'update_story', { slug, version, summary: 'First', title: 'The first name' });
    const second = await ok(w, 'update_story', { slug, version, summary: 'Second', dek: 'Another line.' });
    expect(await diffOf(w, second.id)).toMatchObject({ slug, replaces: true, baseVersion: version, currentVersion: version, stale: false, researchWaiting: false });
    expect((await decide(w, first.id)).status).toBe(200);

    // the second said nothing of the title, so the first's stands, at the address it made
    const review = await diffOf(w, second.id);
    expect(review).toMatchObject({ stale: true, baseVersion: version, slug: 'the-first-name', diff: { fields: [{ name: 'dek', before: 'A summer of bees.', after: 'Another line.' }] } });
    expect(review.currentVersion).not.toBe(version);
    const refused = await decide(w, second.id);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: 'changed_since', currentVersion: review.currentVersion });
    expect((await decide(w, second.id, { decision: 'approve', acceptCurrent: true })).status).toBe(200);
    expect(await read(w, 'the-first-name')).toMatchObject({ title: 'The first name', dek: 'Another line.' });
  });

  it('shows an administrator a new story as all added, and nobody else anything', async () => {
    const w = await world();
    const made = await ok(w, 'propose_story', draftArgs());
    const review = await diffOf(w, made.id);
    expect(review).toMatchObject({ slug: 'the-swarm', replaces: false, baseVersion: null, currentVersion: null, stale: false });
    expect(review.diff.blocks.map((b: { op: string }) => b.op)).toEqual(Array(11).fill('added'));
    expect(review.diff.blocks[0]).toEqual({ op: 'added', after: '# A swarm, and the week after it' });
    expect(review.diff.words.before).toBe(0);
    const other = await signUpRelative(w.t, await inviteFor(w.t), 'rel@example.org');
    expect((await other.get(`/api/admin/suggestions/${made.id}/story-diff`)).status).toBe(403);
    expect((await w.admin.get('/api/admin/suggestions/nothing/story-diff')).status).toBe(404);
  });

  it('never lets a second new story take the address of the first', async () => {
    const w = await world();
    const one = await ok(w, 'propose_story', draftArgs({ slug: 'the-swarm' }));
    const two = await ok(w, 'propose_story', draftArgs({ slug: 'the-swarm', title: 'The other swarm' }));
    expect((await decide(w, one.id)).status).toBe(200);
    expect((await diffOf(w, two.id)).replaces).toBe(false);
    expect((await decide(w, two.id)).status).toBe(200);
    expect((await ok(w, 'get_story')).stories.map((s: { slug: string }) => s.slug)).toEqual(['the-alders', 'the-swarm', 'the-swarm-2']);
  });
});

describe('the site\'s editor', () => {
  const words = 'The bees came to [Gus](person:gus) first.';

  it('publishes an administrator\'s story and new version at once, with the change logged', async () => {
    const w = await world();
    const made = await w.admin.post('/api/stories', { title: 'First bees', markdown: words });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).toMatchObject({ published: true, story: { slug: 'first-bees', format: 3, markdown: words, people: [] , mentioned: ['gus'] } });
    expect((await w.admin.post('/api/stories', { title: 'First bees', markdown: words })).body.story.slug).toBe('first-bees-2');

    const { version } = made.body.story;
    const next = await w.admin.send('PUT', '/api/stories/first-bees', { version, markdown: `${words}\n\nThey stayed.`, dek: 'A line.' });
    expect(next.status, JSON.stringify(next.body)).toBe(200);
    expect(next.body).toMatchObject({ published: true, story: { markdown: `${words}\n\nThey stayed.`, dek: 'A line.' } });
    expect((await ok(w, 'get_story', { slug: 'first-bees' })).version).toBe(next.body.story.version);
    // the same again changes nothing
    expect((await w.admin.send('PUT', '/api/stories/first-bees', { version: next.body.story.version, markdown: `${words}\n\nThey stayed.` })).body.story.version).toBe(next.body.story.version);

    const stale = await w.admin.send('PUT', '/api/stories/first-bees', { version, markdown: words });
    expect([stale.status, stale.body.error, stale.body.currentVersion]).toEqual([409, 'changed_since', next.body.story.version]);
    expect((await w.admin.send('PUT', '/api/stories/first-bees', { markdown: words })).status).toBe(400);
    expect((await w.admin.send('PUT', '/api/stories/no-such', { version, markdown: words })).status).toBe(404);
    expect((await w.admin.post('/api/stories', { title: 'Bad', markdown: '::person ghost' })).body.error).toBe('invalid_story');

    const sub = (await w.t.db.query<{ updated_by: string; contributed_by: string; body: unknown }>("SELECT updated_by, contributed_by, body FROM fh.story WHERE slug = 'first-bees'"))[0]!;
    expect(sub.updated_by).toBe(sub.contributed_by);
    expect(sub.body).toBeNull();
    const logged = await w.t.db.query("SELECT action, account_id FROM fh.change_log WHERE table_name = 'story' AND row_id = 'first-bees' ORDER BY id");
    expect(logged).toEqual([{ action: 'create', account_id: sub.contributed_by }, { action: 'update', account_id: sub.contributed_by }]);
    expect((await w.admin.get('/api/admin/suggestions?status=approved')).body.suggestions).toEqual([]);
  });

  it('keeps a member\'s for an administrator: sources for a new story, a summary for a new version', async () => {
    const w = await world();
    const member = await signUpRelative(w.t, await inviteFor(w.t), 'rel@example.org');
    expect((await member.post('/api/stories', { title: 'Mine', markdown: words, summary: 'My story' })).status).toBe(400);
    const sent = await member.post('/api/stories', { title: 'Mine', markdown: words, summary: 'My story', sources: goodSources });
    expect(sent.body).toMatchObject({ published: false, suggestion: { kind: 'story', status: 'pending', proposed: { story: { markdown: words }, newStory: true } } });
    expect((await member.get('/api/stories/mine')).status).toBe(404);

    const { version } = (await member.get('/api/stories/the-alders')).body;
    expect((await member.send('PUT', '/api/stories/the-alders', { version, markdown: words })).status).toBe(400);
    const edit = await member.send('PUT', '/api/stories/the-alders', { version, markdown: words, summary: 'Told better' });
    expect(edit.body, JSON.stringify(edit.body)).toMatchObject({ published: false, suggestion: { status: 'pending', proposed: { base: version, story: { slug: 'the-alders', markdown: words } } } });
    expect((await member.get('/api/stories/the-alders')).body.version).toBe(version);
    expect((await member.send('PUT', '/api/stories/the-alders', { version: 'old', markdown: words, summary: 'Late' })).status).toBe(409);
    expect((await decide(w, edit.body.suggestion.id)).status).toBe(200);
    expect((await member.get('/api/stories/the-alders')).body.markdown).toBe(words);
  });
});

describe('story pitches', () => {
  it('takes an idea with no source, and refuses unknown people and life summaries', async () => {
    const w = await world();
    const made = await ok(w, 'pitch_story', { ...PITCH, draws_on: ['source 1'], opening: 'The empty hive.', related_story: 'the-alders' });
    expect(made).toMatchObject({ status: 'pending', kind: 'story-pitch' });
    expect((await w.admin.get('/api/admin/suggestions')).body.suggestions).toMatchObject([
      { id: made.id, kind: 'story-pitch', summary: PITCH.pitch, details: PITCH.why, sources: [], proposed: { pitch: { ...PITCH, drawsOn: ['source 1'], opening: 'The empty hive.', relatedStory: 'the-alders' } } },
    ]);
    expect(await refusal(w, 'pitch_story', { ...PITCH, people: ['ghost'] })).toContain('unknown_person');
    expect(await refusal(w, 'pitch_story', { ...PITCH, related_story: 'nowhere' })).toContain('unknown_story');
    expect(await refusal(w, 'pitch_story', { ...PITCH, pitch: 'The life of Ada Rowan.'.padEnd(10) })).toContain('life summary');
    expect(isLifeSummary('The life and times of Ada Rowan (1850-1920)')).toBe(true);
    expect(isLifeSummary('The life of Ada Rowan changed the night the mill burned.')).toBe(false);
    expect(isLifeSummary(PITCH.pitch)).toBe(false);
  });

  it('once accepted is offered to everyone until a draft written from it is published', async () => {
    const w = await world();
    const other = await relative(w);
    const wanted = await ok(w, 'pitch_story', PITCH);
    const unwanted = await ok(w, 'pitch_story', { ...PITCH, pitch: 'A ledger went missing and the clerk was blamed for it.' });
    expect((await ok(w, 'list_story_pitches', {}, other))).toMatchObject({ yours: [], unwritten: [] });
    expect(await refusal(w, 'propose_story', draftArgs({ pitchId: wanted.id }), other)).toContain('unknown_pitch');

    expect((await decide(w, wanted.id)).status).toBe(200);
    expect((await decide(w, unwanted.id, { decision: 'reject', note: 'Told already.' })).status).toBe(200);
    const mine = await ok(w, 'list_story_pitches');
    expect(mine.yours.map((p: { state: string; note?: string }) => [p.state, p.note])).toEqual(expect.arrayContaining([['accepted', undefined], ['declined', 'Told already.']]));
    const theirs = await ok(w, 'list_story_pitches', {}, other);
    expect(theirs.unwritten).toMatchObject([{ id: wanted.id, pitch: PITCH.pitch, why: PITCH.why, people: [{ id: 'gus' }, { id: 'ned' }], pitchedBy: 'Mia Březina' }]);
    // approving the idea changed nothing in the record
    expect((await ok(w, 'get_story')).stories).toHaveLength(1);

    const draft = await ok(w, 'propose_story', draftArgs({ pitchId: wanted.id }), other);
    expect(draft.pitchId).toBe(wanted.id);
    expect((await decide(w, draft.id)).status).toBe(200);
    expect((await ok(w, 'list_story_pitches', {}, other)).unwritten).toEqual([]);
    expect((await ok(w, 'list_story_pitches')).yours.find((p: { id: string }) => p.id === wanted.id)).toMatchObject({ state: 'written', story: { slug: 'the-swarm' } });
    expect(await refusal(w, 'propose_story', draftArgs({ title: 'Again', pitchId: wanted.id }))).toContain('pitch_written');
  });

  it('a waiting idea of one\'s own, once written and published, is accepted with it', async () => {
    const w = await world();
    const pitch = await ok(w, 'pitch_story', PITCH);
    const draft = await ok(w, 'propose_story', draftArgs({ pitchId: pitch.id }));
    expect((await decide(w, draft.id)).status).toBe(200);
    expect((await w.admin.get('/api/admin/suggestions')).body.suggestions).toEqual([]);
    expect((await ok(w, 'list_story_pitches')).yours).toMatchObject([{ id: pitch.id, state: 'written' }]);
  });
});

describe('storyDiff', () => {
  const of = (markdown: string): StoryDraft => ({ title: 'T', markdown });
  const ops = (a: string, b: string) => storyDiff(of(a), of(b)).blocks.map((x) => `${x.op}:${x.after ?? x.before}`);

  it('finds what was added, removed and changed', () => {
    expect(ops('a\n\nb', 'a\n\nx\n\n## c\n\nb')).toEqual(['same:a', 'added:x', 'added:## c', 'same:b']);
    expect(ops('a\n\n## h\n\nb', 'a\n\nb')).toEqual(['same:a', 'removed:## h', 'same:b']);
    expect(ops('a\n\nb\n\nc', 'a\n\nB\n\nc')).toEqual(['same:a', 'changed:B', 'same:c']);
    expect(ops('a\n\n- one', 'a\n\n- one\n- two')).toEqual(['same:a', 'changed:- one\n- two']);
    // of different kinds next to each other: not one changed block
    expect(ops('a\n\n## h', 'a\n\nnew')).toEqual(['same:a', 'removed:## h', 'added:new']);
  });

  it('shows a moved block as taken out and put in', () => {
    const d = storyDiff(of('## one\n\na\n\nb'), of('a\n\nb\n\n## one'));
    expect(d.blocks.map((x) => x.op)).toEqual(['removed', 'same', 'same', 'added']);
    expect(onlyRewords(d)).toBe(true);
  });

  it('counts words and reports fields; what a draft leaves out is no change', () => {
    const before: StoryDraft = { title: 'Old', dek: 'Line', people: ['gus'], markdown: 'one two' };
    expect(storyUnchanged(storyDiff(before, { title: 'Old', markdown: 'one two' }))).toBe(true);
    const d = storyDiff(before, { title: 'New', people: ['gus', 'ned'], markdown: 'one two three' });
    expect(d.fields).toEqual([{ name: 'title', before: 'Old', after: 'New' }, { name: 'people', before: ['gus'], after: ['gus', 'ned'] }]);
    expect(d.words).toEqual({ before: 2, after: 3 });
    expect(storyDiff(null, before).blocks).toEqual([{ op: 'added', after: 'one two' }]);
  });
});

describe('the import and a chapter changed on the site', () => {
  const later = (text: string) => {
    const raw = fullRaw();
    raw.stories[0].body = [{ t: 'p', text }];
    return raw;
  };
  const row = async (w: World) => (await w.t.db.query<{ body_md: string; body_md_research: string | null }>("SELECT body_md, body_md_research FROM fh.story WHERE slug = 'the-alders'"))[0]!;

  async function edited(): Promise<World> {
    const w = await world();
    const { version } = await read(w, 'the-alders');
    const made = await ok(w, 'update_story', { slug: 'the-alders', version, summary: 'A better opening', markdown: 'The bees came first.[^1]', sources: [{ n: 1 }] });
    expect((await decide(w, made.id)).status).toBe(200);
    expect(await read(w, 'the-alders')).toMatchObject({ origin: 'research', editedOnSite: true });
    return w;
  }

  it('keeps the site\'s text and puts the research\'s beside it', async () => {
    const w = await edited();
    const changed = later('The research has more to say.');
    const dry = await importWorkspace(w.t.db, changed, { nowMs: w.t.now(), dryRun: true });
    expect(dry.siteKept.chapters).toBe(1);
    expect((await row(w)).body_md_research).toBeNull();

    await reimport(w.t, changed);
    expect(await row(w)).toEqual({ body_md: 'The bees came first.[^1]', body_md_research: 'The research has more to say.' });
    const { version } = await read(w, 'the-alders');
    const next = await ok(w, 'update_story', { slug: 'the-alders', version, summary: 'A title', title: 'The Alders again' });
    expect((await diffOf(w, next.id)).researchWaiting).toBe(true);

    // run again: nothing more; and when the research says what the site says, nothing is waiting
    expect((await importWorkspace(w.t.db, changed, { nowMs: w.t.now() })).siteKept.chapters).toBe(0);
    await reimport(w.t, later('The bees came first.[^1]'));
    expect((await row(w)).body_md_research).toBeNull();
  });

  it('writes the document of a chapter nobody touched, and fills an empty one without moving its version', async () => {
    const w = await world();
    expect((await row(w)).body_md).toBe('Once there were bees.');
    const { version } = await read(w, 'the-alders');
    await w.t.db.execute('UPDATE fh.story SET body_md = NULL');
    // composed from the blocks until it is filled
    expect(await read(w, 'the-alders')).toMatchObject({ markdown: 'Once there were bees.', version });
    expect((await importWorkspace(w.t.db, fullRaw(), { nowMs: w.t.now(), dryRun: true })).storiesFilled).toBe(1);
    expect((await importWorkspace(w.t.db, fullRaw(), { nowMs: w.t.now() })).storiesFilled).toBe(1);
    expect((await importWorkspace(w.t.db, fullRaw(), { nowMs: w.t.now() })).storiesFilled).toBe(0);
    expect((await read(w, 'the-alders')).version).toBe(version);

    const report = await importWorkspace(w.t.db, later('New from the research.'), { nowMs: w.t.now() });
    expect(report).toMatchObject({ stories: { updated: 1 }, siteKept: { chapters: 0 }, storiesFilled: 0 });
    expect((await row(w)).body_md).toBe('New from the research.');
  });

  it('takes a chapter the research no longer has off the site, keeps one changed on the site, and shows a chapter again when it is back', async () => {
    const hidden = async (w: World, slug: string) => (await w.t.db.query<{ hidden_at: unknown; hidden_by: string | null }>('SELECT hidden_at, hidden_by FROM fh.story WHERE slug = $1', [slug]))[0]!;
    const withHive = () => {
      const raw = fullRaw();
      raw.stories.push({ ...raw.stories[0], slug: 'the-hive', order: 2, title: 'The Hive' });
      return raw;
    };
    const onlyHive = () => {
      const raw = withHive();
      raw.stories.shift();
      return raw;
    };
    const w = await world();
    expect((await importWorkspace(w.t.db, withHive(), { nowMs: w.t.now() })).stories).toMatchObject({ created: 1, removed: 0 });

    // the research drops the second chapter: a dry run says so and writes nothing
    expect((await importWorkspace(w.t.db, fullRaw(), { nowMs: w.t.now(), dryRun: true })).stories.removed).toBe(1);
    expect((await hidden(w, 'the-hive')).hidden_at).toBeNull();
    expect((await importWorkspace(w.t.db, fullRaw(), { nowMs: w.t.now() })).stories.removed).toBe(1);
    expect(await hidden(w, 'the-hive')).toMatchObject({ hidden_by: 'import' });
    expect((await hidden(w, 'the-hive')).hidden_at).not.toBeNull();
    expect((await tool(w, 'get_story', { slug: 'the-hive' })).isError).toBe(true);
    expect((await importWorkspace(w.t.db, fullRaw(), { nowMs: w.t.now() })).stories.removed).toBe(0);

    // a workspace with no chapter at all retires nothing
    expect((await importWorkspace(w.t.db, { ...fullRaw(), stories: [] }, { nowMs: w.t.now() })).stories.removed).toBe(0);
    expect((await hidden(w, 'the-alders')).hidden_at).toBeNull();

    // the chapter is in the workspace again: it is shown again
    await importWorkspace(w.t.db, withHive(), { nowMs: w.t.now() });
    expect(await hidden(w, 'the-hive')).toEqual({ hidden_at: null, hidden_by: null });
    expect(await read(w, 'the-hive')).toMatchObject({ title: 'The Hive' });

    // one that was changed on the site stays when the research drops it
    const { version } = await read(w, 'the-alders');
    const made = await ok(w, 'update_story', { slug: 'the-alders', version, summary: 'A better opening', markdown: 'The bees came first.[^1]', sources: [{ n: 1 }] });
    expect((await decide(w, made.id)).status).toBe(200);
    const report = await importWorkspace(w.t.db, onlyHive(), { nowMs: w.t.now() });
    expect(report.stories.removed).toBe(0);
    expect(report.skipped.some((x) => x.includes('the-alders') && x.includes('changed on the site'))).toBe(true);
    expect((await hidden(w, 'the-alders')).hidden_at).toBeNull();
  });
});
