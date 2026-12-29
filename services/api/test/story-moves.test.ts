/**
 * A story's address follows its title, and every address it had keeps working: moved on the site
 * (an administrator's save, a member's change approved), moved by the research (`was` in a chapter
 * file), and everything that names a story by an address it had. The invented test family.
 */
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Story } from '../src/core/types';
import { importWorkspace } from '../src/db/importer';
import { SCHEMA_DIR, migrate, readMigrations } from '../src/db/migrate';
import { PgliteDb } from '../src/db/pglite';
import { currentStorySlug, freeSlug } from '../src/db/story-moves';
import type { TestApp } from './fixtures';
import { Client, fixtureRaw, fixtureVisit, goodSources, inviteFor, makeApp, signInAdmin, signUpRelative, asAssistant } from './fixtures';

const OLD = 'the-alders';
const TEXT = 'The bees came to [Gus](person:gus) first.\n\n::place v1 | Where it ended';

const raw = (story: Partial<Story> = {}, more: Story[] = [], stories = [OLD]) => {
  const all = fixtureRaw();
  return {
    ...all,
    visit: fixtureVisit(),
    stories: [{ ...all.stories[0]!, ...story } as Story, ...more],
    journeys: { sources: [], journeys: [{ id: 'alder-crossing', title: 'The Alders cross', kind: 'emigration', from: { place: 'Liverpool, England' }, to: { place: 'Philadelphia, Pennsylvania' }, people: [{ id: 'abe' }], src: [1], stories }] },
  };
};

interface World {
  t: TestApp;
  admin: Client;
  token: string;
}

async function world(given = raw()): Promise<World> {
  const t = makeApp({ raw: given, extras: true, memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  return { t, admin, token: (await admin.post('/api/me/tokens', { label: 'Agent' })).body.token as string };
}

async function tool(w: World, name: string, args: Record<string, unknown> = {}): Promise<{ data: any; text: string }> {
  const headers = { accept: 'application/json', authorization: `Bearer ${w.token}`, 'mcp-protocol-version': '2025-11-25' };
  const { result } = (await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, args) } }, { csrf: false, origin: null, cookies: false, headers })).body;
  return { data: result.isError ? undefined : result.structuredContent, text: result.content.map((c: { text: string }) => c.text).join('\n') };
}

const story = async (w: World, slug: string) => (await w.admin.get(`/api/stories/${slug}`)).body;

/** An administrator's save of the story at `slug`, whichever of its addresses that is. */
async function save(w: World, slug: string, change: Record<string, unknown>): Promise<string> {
  const { version, markdown } = await story(w, slug);
  const r = await w.admin.send('PUT', `/api/stories/${slug}`, { version, markdown, ...change });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.story.slug;
}

const decide = (w: World, id: string, body: Record<string, unknown> = {}) => w.admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve', ...body });
const run = (w: World, given: ReturnType<typeof raw>, dryRun = false) => importWorkspace(w.t.db, given, { nowMs: w.t.now(), dryRun }).then((r) => { w.t.app.deps.tree.invalidate(); return r; });
const slugs = async (w: World) => ((await w.admin.get('/api/stories')).body as { slug: string }[]).map((s) => s.slug);
const markers = async (w: World) => Object.fromEntries((await w.t.db.query<{ slug: string; moved_to: string }>('SELECT slug, moved_to FROM fh.story WHERE moved_to IS NOT NULL ORDER BY slug')).map((r) => [r.slug, r.moved_to]));
/** Every row that says something of a story, for telling that nothing changed. */
const everything = async (w: World) => {
  const out: Record<string, unknown> = {};
  for (const t of ['story', 'story_person', 'story_place', 'story_journey', 'journey']) out[t] = await w.t.db.query(`SELECT * FROM fh.${t} ORDER BY 1, 2`);
  out.log = (await w.t.db.query('SELECT count(*)::int AS n FROM fh.change_log'))[0];
  return out;
};

describe('a title changed on the site', () => {
  it('moves the story with everything that hangs off it, in one logged change; the old address leads to it', async () => {
    const w = await world();
    await save(w, OLD, { markdown: TEXT, sources: [{ title: 'A hive book', citation: 'Shelf 2' }] });
    const before = await story(w, OLD);
    expect(before.generalSources).toHaveLength(1);
    expect(await save(w, OLD, { title: 'The Hives of Leeds!' })).toBe('the-hives-of-leeds');

    const now = await story(w, 'the-hives-of-leeds');
    expect(now).toMatchObject({ slug: 'the-hives-of-leeds', title: 'The Hives of Leeds!', order: before.order, people: before.people, markdown: TEXT, generalSources: before.generalSources, hero: 'm-gus' });
    expect(await story(w, OLD)).toEqual(now);
    expect(await slugs(w)).toEqual(['the-hives-of-leeds']);
    expect(JSON.stringify((await w.admin.get('/api/stories')).body)).not.toContain(OLD);
    expect((await w.admin.get('/api/journeys/alder-crossing')).body.chapters).toMatchObject([{ slug: 'the-hives-of-leeds' }]);
    expect((await w.admin.get('/api/people/gus')).body.stories).toMatchObject([{ slug: 'the-hives-of-leeds' }]);
    // the old row is a marker: no text, no links
    expect((await w.t.db.query('SELECT title, body, body_md, general_sources, import_hash, moved_to FROM fh.story WHERE slug = $1', [OLD]))[0]).toEqual({ title: 'The Alders', body: null, body_md: null, general_sources: null, import_hash: null, moved_to: 'the-hives-of-leeds' });
    for (const t of ['story_person', 'story_place', 'story_journey']) {
      expect(await w.t.db.query(`SELECT 1 FROM fh.${t} WHERE story_slug = $1`, [OLD]), t).toEqual([]);
      expect(await w.t.db.query(`SELECT 1 FROM fh.${t} WHERE story_slug = 'the-hives-of-leeds'`), t).not.toEqual([]);
    }
    expect(await w.t.db.query("SELECT action, before->>'slug' AS a, after->>'slug' AS b FROM fh.change_log WHERE table_name = 'story' AND row_id = 'the-hives-of-leeds' ORDER BY id")).toEqual([
      { action: 'move', a: OLD, b: 'the-hives-of-leeds' },
      { action: 'update', a: 'the-hives-of-leeds', b: 'the-hives-of-leeds' },
    ]);
  });

  it('that makes the same address, or none, moves nothing', async () => {
    const w = await world();
    expect(await save(w, OLD, { title: 'The Alders!' })).toBe(OLD);
    expect(await save(w, OLD, { title: '???' })).toBe(OLD);
    expect(await save(w, OLD, { markdown: 'Another text.' })).toBe(OLD);
    expect(await markers(w)).toEqual({});
  });

  it('chains: every address leads straight to the last, and the story may come back to one it had', async () => {
    const w = await world();
    expect(await save(w, OLD, { title: 'Second name' })).toBe('second-name');
    // saved from the address it had
    expect(await save(w, OLD, { title: 'Third name' })).toBe('third-name');
    expect(await markers(w)).toEqual({ [OLD]: 'third-name', 'second-name': 'third-name' });
    for (const s of [OLD, 'second-name', 'third-name']) {
      expect((await story(w, s)).slug).toBe('third-name');
      expect(await currentStorySlug(w.t.db, s)).toBe('third-name');
    }
    expect(await currentStorySlug(w.t.db, 'no-such')).toBeNull();

    expect(await save(w, 'third-name', { title: 'The Alders' })).toBe(OLD);
    expect(await markers(w)).toEqual({ 'second-name': OLD, 'third-name': OLD });
    expect((await story(w, 'second-name')).slug).toBe(OLD);
  });

  it('a former address is never given to another story', async () => {
    const w = await world();
    await save(w, OLD, { title: 'Second name' });
    expect((await w.admin.post('/api/stories', { title: 'The Alders', markdown: 'Another story.' })).body.story.slug).toBe('the-alders-2');
    expect(await save(w, 'the-alders-2', { title: 'Second name' })).toBe('second-name-2');
    expect(await freeSlug(w.t.db, OLD)).toBe('the-alders-3');
    expect((await story(w, OLD)).slug).toBe('second-name');
    expect((await tool(w, 'propose_story', { title: 'New', slug: OLD, markdown: 'Text.', summary: 'New one', sources: goodSources })).text).toContain('"the-alders" is an address it had before');
  });

  it('by a member: the address follows when the change is approved', async () => {
    const w = await world();
    const member = await signUpRelative(w.t, await inviteFor(w.t), 'rel@example.org');
    const { version, markdown } = (await member.get(`/api/stories/${OLD}`)).body;
    const sent = (await member.send('PUT', `/api/stories/${OLD}`, { version, markdown, title: 'The lost swarm', summary: 'A better name' })).body.suggestion;
    expect(await slugs(w)).toEqual([OLD]);
    expect((await decide(w, sent.id)).status).toBe(200);
    expect(await slugs(w)).toEqual(['the-lost-swarm']);
    expect((await member.get(`/api/stories/${OLD}`)).body).toMatchObject({ slug: 'the-lost-swarm', title: 'The lost swarm' });
    expect((await w.admin.get('/api/admin/suggestions?status=approved')).body.suggestions[0].proposed.story).toMatchObject({ slug: 'the-lost-swarm', title: 'The lost swarm' });
  });
});

describe('what names a story follows it', () => {
  it('a change that waits lands on the moved story and does not take its new title back', async () => {
    const w = await world();
    const { version } = (await tool(w, 'get_story', { slug: OLD })).data;
    const waiting = (await tool(w, 'update_story', { slug: OLD, version, summary: 'A line', dek: 'Another line.' })).data;
    await save(w, OLD, { title: 'Second name' });

    const listed = (await w.admin.get('/api/admin/suggestions')).body.suggestions[0];
    expect(listed.proposed.story).toMatchObject({ slug: 'second-name', title: 'Second name' });
    expect((await w.admin.get(`/api/review/sets/one:${waiting.id}`)).body.set.target).toMatchObject({ id: 'second-name', url: '/stories/second-name' });
    expect((await w.admin.get(`/api/admin/suggestions/${waiting.id}/story-diff`)).body).toMatchObject({ slug: 'second-name', replaces: true, stale: true, diff: { fields: [{ name: 'dek' }] } });
    // held to its version, as any change is
    expect((await decide(w, waiting.id)).body.error).toBe('changed_since');
    expect((await decide(w, waiting.id, { acceptCurrent: true })).status).toBe(200);
    expect(await story(w, OLD)).toMatchObject({ slug: 'second-name', title: 'Second name', dek: 'Another line.' });
    expect(await slugs(w)).toEqual(['second-name']);
  });

  it('a pitch: what it was written as, and the story it stands beside', async () => {
    const w = await world();
    const pitch = (await tool(w, 'pitch_story', { pitch: 'A swarm left the Rowan hives and nobody saw it go.', why: 'Both families wanted the bees back.', related_story: OLD })).data;
    const draft = (await tool(w, 'propose_story', { title: 'The swarm', markdown: 'They left.[^1]', summary: 'The bees left', sources: goodSources, pitchId: pitch.id })).data;
    expect((await decide(w, draft.id)).status).toBe(200);
    await save(w, 'the-swarm', { title: 'Gone by noon' });
    await save(w, OLD, { title: 'Second name' });
    expect((await tool(w, 'list_story_pitches')).data.yours[0]).toMatchObject({ related_story: 'second-name', story: { slug: 'gone-by-noon' } });
    expect((await w.admin.get('/api/suggestions')).body.suggestions.find((s: { id: string }) => s.id === pitch.id).proposed.pitch).toMatchObject({ relatedStory: 'second-name', writtenAs: 'gone-by-noon' });
  });

  it('the assistants\' tools take a former address and answer with the current one', async () => {
    const w = await world();
    await save(w, OLD, { title: 'Second name' });
    const read = await tool(w, 'get_story', { slug: OLD });
    expect(read.data).toMatchObject({ slug: 'second-name', title: 'Second name' });
    expect(read.data.url).toMatch(/\/stories\/second-name$/);
    const sent = await tool(w, 'update_story', { slug: OLD, version: read.data.version, summary: 'A name', title: 'Third name' });
    expect(sent.data).toMatchObject({ replaces: 'second-name' });
    expect((await decide(w, sent.data.id)).status).toBe(200);
    expect((await tool(w, 'get_story', { slug: OLD })).data.slug).toBe('third-name');
  });

  it('a journey saved with a former address, and the record in memory', async () => {
    const w = await world();
    await save(w, OLD, { title: 'Second name' });
    const snap = await w.t.app.deps.tree.get();
    expect(snap.storyBySlug.get(OLD)).toBe(snap.storyBySlug.get('second-name'));
    expect(snap.storyList).toHaveLength(1);
    expect(await w.t.app.deps.tree.story(OLD)).toMatchObject({ slug: 'second-name', was: [OLD] });
    const made = await w.admin.post('/api/admin/journeys', { journey: { title: 'The bees travel', kind: 'other', from: 'Leeds, England', to: 'York, England', people: [{ id: 'gus' }], stories: [OLD, 'second-name'] } });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    expect(await w.t.db.query("SELECT story_slug FROM fh.story_journey WHERE journey_id <> 'alder-crossing'")).toEqual([{ story_slug: 'second-name' }]);
  });
});

describe('a chapter file with another slug, that says where it was', () => {
  const moved = (over: Partial<Story> = {}, named = [OLD]) => raw({ slug: 'the-new-name', title: 'The new name', was: [OLD], ...over }, [], named);

  it('moves the story, once; a dry run says so and writes nothing', async () => {
    const w = await world();
    const stored = await everything(w);
    expect((await run(w, moved(), true)).stories).toEqual({ created: 0, updated: 1, unchanged: 0, total: 1, removed: 0, moved: 1 });
    expect(await everything(w)).toEqual(stored);

    const report = await run(w, moved());
    expect(report.stories).toEqual({ created: 0, updated: 1, unchanged: 0, total: 1, removed: 0, moved: 1 });
    expect(await slugs(w)).toEqual(['the-new-name']);
    expect(await story(w, OLD)).toMatchObject({ slug: 'the-new-name', title: 'The new name', people: ['gus'] });
    expect((await w.admin.get('/api/journeys/alder-crossing')).body.chapters).toMatchObject([{ slug: 'the-new-name' }]);

    const after = await everything(w);
    const again = await run(w, moved());
    expect(again.stories).toEqual({ created: 0, updated: 0, unchanged: 1, total: 1, removed: 0, moved: 0 });
    expect(again.applied).toBeNull();
    expect(await everything(w)).toEqual(after);
  });

  it('takes the site\'s text along; the research\'s waits beside it only when it says something new', async () => {
    for (const [over, waits] of [[{ title: 'The Alders' }, null], [{ body: [{ t: 'p', text: 'New from the research.' }] }, 'New from the research.']] as const) {
      const w = await world();
      await save(w, OLD, { markdown: 'Told on the site.', dek: 'By hand.' });
      const report = await run(w, moved(over as Partial<Story>));
      expect(report.stories).toMatchObject({ created: 0, updated: 0, removed: 0, moved: 1 });
      expect(await story(w, OLD)).toMatchObject({ slug: 'the-new-name', markdown: 'Told on the site.', dek: 'By hand.' });
      expect(await w.t.db.query("SELECT body_md_research AS waits, contributed_by IS NOT NULL AS site FROM fh.story WHERE slug = 'the-new-name'")).toEqual([{ waits, site: true }]);
      const after = await everything(w);
      expect((await run(w, moved(over as Partial<Story>))).stories).toMatchObject({ moved: 0, unchanged: 1 });
      expect(await everything(w)).toEqual(after);
    }
  });

  it('a change that waited across the move is approved as it was sent', async () => {
    const w = await world();
    const { version } = (await tool(w, 'get_story', { slug: OLD })).data;
    const waiting = (await tool(w, 'update_story', { slug: OLD, version, summary: 'A line', dek: 'Another line.' })).data;
    // only the address changed, so the version it was written against still stands
    await run(w, moved({ title: 'The Alders' }));
    expect((await decide(w, waiting.id)).status).toBe(200);
    expect(await story(w, OLD)).toMatchObject({ slug: 'the-new-name', dek: 'Another line.' });
  });

  it('an address changed on the site stands, whatever slug the file has, until `was` names it', async () => {
    const w = await world();
    await save(w, OLD, { title: 'Named on the site' });
    const same = await run(w, raw());
    expect(same.stories).toMatchObject({ created: 0, updated: 0, unchanged: 1, moved: 0, removed: 0 });
    expect(same.siteKept.chapters).toBe(0);

    const report = await run(w, moved());
    expect(report.stories).toMatchObject({ created: 0, moved: 0 });
    expect(report.skipped.join('\n')).toContain('stays named-on-the-site');
    expect(await slugs(w)).toEqual(['named-on-the-site']);
    // what the research calls it leads there too
    expect(await markers(w)).toEqual({ [OLD]: 'named-on-the-site', 'the-new-name': 'named-on-the-site' });
    const after = await everything(w);
    await run(w, moved());
    expect(await everything(w)).toEqual(after);

    expect((await run(w, moved({ was: [OLD, 'named-on-the-site'] }))).stories.moved).toBe(1);
    expect(await markers(w)).toEqual({ [OLD]: 'the-new-name', 'named-on-the-site': 'the-new-name' });
    expect((await story(w, OLD)).title).toBe('Named on the site');
  });

  it('moves again from where the research left it, and back', async () => {
    const w = await world();
    await run(w, moved());
    expect((await run(w, raw({ slug: 'a-third', was: [OLD, 'the-new-name'] }, [], []))).stories.moved).toBe(1);
    expect(await markers(w)).toEqual({ [OLD]: 'a-third', 'the-new-name': 'a-third' });
    expect((await run(w, raw())).stories.moved).toBe(1);
    expect(await markers(w)).toEqual({ 'a-third': OLD, 'the-new-name': OLD });
    expect(await slugs(w)).toEqual([OLD]);
  });

  it('put right after an import that took it for a new chapter, and in a new database', async () => {
    const w = await world();
    // without `was` the old one is hidden and another made
    expect((await run(w, moved({ was: undefined }))).stories).toMatchObject({ created: 1, removed: 1, moved: 0 });
    expect((await w.admin.get(`/api/stories/${OLD}`)).status).toBe(404);
    await run(w, moved());
    expect((await story(w, OLD)).slug).toBe('the-new-name');
    expect(await slugs(w)).toEqual(['the-new-name']);

    const fresh = await world(moved());
    expect((await story(fresh, OLD)).slug).toBe('the-new-name');
  });

  it('never gives a former address to another chapter, nor writes over a story of the site', async () => {
    const w = await world();
    await run(w, moved());
    const other: Story = { slug: OLD, order: 2, title: 'Other Alders', people: [], body: [{ t: 'p', text: 'Another chapter.' }] };
    const report = await run(w, raw({ slug: 'the-new-name', title: 'The new name' }, [other], []));
    expect(report.skipped.join('\n')).toContain('another chapter cannot have it');
    expect(await slugs(w)).toEqual(['the-new-name']);
    expect((await story(w, OLD)).slug).toBe('the-new-name');

    const mine = (await w.admin.post('/api/stories', { title: 'Mine', markdown: 'By hand.' })).body.story.slug;
    const claims = await run(w, moved({ was: [OLD, mine] }));
    expect(claims.skipped.join('\n')).toContain('"was" names mine');
    expect(await story(w, mine)).toMatchObject({ slug: 'mine', markdown: 'By hand.' });
  });
});

describe('migration 016', () => {
  it('applies on top of what is there and changes no row', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fh-mig-'));
    try {
      for (const f of readdirSync(SCHEMA_DIR)) if (/^\d{3}_.*\.sql$/.test(f) && f < '016') copyFileSync(join(SCHEMA_DIR, f), join(dir, f));
      const db = new PgliteDb();
      await migrate(db, { dir });
      await db.execute("INSERT INTO fh.story (slug, title, body_md) VALUES ('the-mill', 'The mill', 'Sold.')");
      const before = await db.query('SELECT * FROM fh.story');
      copyFileSync(join(SCHEMA_DIR, '016_story_moves.sql'), join(dir, '016_story_moves.sql'));
      expect((await migrate(db, { dir })).applied).toEqual(['016_story_moves']);
      expect(await db.query('SELECT * FROM fh.story')).toEqual(before.map((r) => ({ ...r, moved_to: null })));
      expect((await migrate(db, { dir })).applied).toEqual([]);
      expect(readMigrations().find((m) => m.version === '016')!.statements).toEqual(['ALTER TABLE fh.story ADD COLUMN IF NOT EXISTS moved_to text']);
      await db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
