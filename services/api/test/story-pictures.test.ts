/**
 * New pictures sent with a story, the empty fields of a new version, and the places a chapter's card
 * names after its text is changed on the site. The invented test family.
 */
import { describe, expect, it } from 'vitest';
import type { Client, TestApp } from './fixtures';
import { fixtureRaw, fixtureVisit, goodSources, inviteFor, makeApp, signInAdmin, signUpRelative, uploadFile } from './fixtures';

const words = 'The bees came to [Gus](person:gus) first.';
const sent = { title: 'First bees', summary: 'How the bees came', sources: goodSources };

async function world() {
  const t = makeApp({ raw: { ...fixtureRaw(), visit: fixtureVisit() }, extras: true });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, lee };
}
const rows = (t: TestApp, sql: string, args: unknown[] = []) => t.db.query<Record<string, unknown>>(sql, args);
const media = async (c: Client): Promise<{ id: string; caption?: string; people?: string[] }[]> => (await c.get('/api/media')).body;
const waiting = async (t: TestApp) => (await rows(t, "SELECT id FROM fh.media WHERE review = 'pending'")).map((r) => String(r.id));
const file = (id: string) => `/api/story/pictures/${id}/file`;
const decide = (admin: Client, id: string, body: Record<string, unknown> = { decision: 'approve' }) => admin.post(`/api/admin/suggestions/${id}/decision`, body);

describe('new pictures of a story', () => {
  it("a member's wait with the draft, and are in the gallery with their details once it is approved", async () => {
    const { t, admin, bea, lee } = await world();
    const uploadId = await uploadFile(t, bea);
    const details = { uploadId, caption: 'Gus at the hives', date: 'about 1974', place: { name: 'Harwell, Ohio', cc: 'US', rg: 'OH' }, people: ['gus', 'ned'] };
    const r = await bea.post('/api/stories', { ...sent, markdown: `${words}\n\n![The *first* hive](upload:${uploadId})`, pictures: [details] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const { id, proposed } = r.body.suggestion;
    const picture = proposed.pictures[0];
    expect(picture).toMatchObject({ caption: 'Gus at the hives', date: 'about 1974', place: 'Harwell, Ohio', people: ['gus', 'ned'], w: 48, h: 32 });
    // the reference is the picture's own from the start: nothing stored says `upload:`
    expect(proposed.story.markdown).toBe(`${words}\n\n![The *first* hive](picture:${picture.id})`);
    expect(JSON.stringify(await rows(t, 'SELECT proposed FROM fh.suggestion WHERE id = $1', [id]))).not.toContain('upload:');

    // its sender and the administrators can open it, nobody else, and it is in nobody's gallery
    expect((await bea.get(file(picture.id))).status).toBe(302);
    expect((await admin.get(file(picture.id))).status).toBe(302);
    expect((await lee.get(file(picture.id))).status).toBe(403);
    for (const c of [bea, lee, admin]) expect((await media(c)).some((m) => m.id === picture.id)).toBe(false);
    const diff = (await admin.get(`/api/admin/suggestions/${id}/story-diff`)).body;
    expect(diff.diff.blocks.map((b: { after: string }) => b.after)).toContain(`![The *first* hive](picture:${picture.id})`);

    expect((await decide(admin, id)).status).toBe(200);
    expect((await media(lee)).find((m) => m.id === picture.id)).toMatchObject({ caption: 'Gus at the hives', people: ['gus', 'ned'] });
    expect((await rows(t, 'SELECT taken_date, taken_year, place_text, review FROM fh.media WHERE id = $1', [picture.id]))[0]).toEqual({ taken_date: 'about 1974', taken_year: 1974, place_text: 'Harwell, Ohio', review: 'approved' });
    const story = (await lee.get('/api/stories/first-bees')).body;
    expect(story.markdown).toContain(`(picture:${picture.id})`);
    expect(Object.keys(story.refs.media)).toEqual([picture.id]);
    expect((await rows(t, "SELECT action, suggestion_id FROM fh.change_log WHERE table_name = 'media' AND row_id = $1", [picture.id]))[0]).toEqual({ action: 'create', suggestion_id: id });
  });

  it("an administrator's save puts the pictures and the story up at once, the cover too", async () => {
    const { t, admin, lee } = await world();
    const inText = await uploadFile(t, admin);
    const cover = await uploadFile(t, admin);
    const r = await admin.post('/api/stories', { title: 'First bees', hero: `upload:${cover}`, markdown: `![](upload:${inText})\n\n${words}`, pictures: [{ uploadId: inText, caption: 'The hive' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const { story } = r.body;
    expect(r.body.published).toBe(true);
    expect(story.markdown).not.toContain('upload:');
    expect(Object.keys(story.refs.media).sort()).toEqual([story.hero, /picture:([^)]+)/.exec(story.markdown)?.[1]].sort());
    expect((await media(lee)).filter((m) => Object.keys(story.refs.media).includes(m.id))).toHaveLength(2);
    expect(await waiting(t)).toEqual([]);
  });

  it('refuses what is not the sender\'s, not a picture or not said right, and keeps nothing of it', async () => {
    const { t, admin, bea, lee } = await world();
    const theirs = await uploadFile(t, lee);
    const say = (id: string, extra: Record<string, unknown> = {}) => bea.post('/api/stories', { ...sent, markdown: `${words}\n\n![](upload:${id})`, ...extra });
    for (const id of [theirs, 'nothing']) expect((await say(id)).body.error).toBe('invalid_upload');
    expect((await say(await uploadFile(t, bea, { type: 'application/pdf', name: 'x.pdf' }))).body.error).toBe('invalid_upload');
    const mine = await uploadFile(t, bea);
    expect((await say(mine, { pictures: [{ uploadId: mine, people: ['ghost'] }] })).body.error).toBe('invalid_person');
    expect((await say(mine, { pictures: [{ uploadId: mine, place: '12 Hill Street' }] })).body.error).toBe('street_address');
    // inside other text it is not a picture
    expect((await bea.post('/api/stories', { ...sent, markdown: `${words} ![](upload:${mine})` })).status).toBe(400);
    // refused for another reason: the upload is still there to be sent again
    expect((await say(mine, { summary: '' })).status).toBe(400);
    expect((await say(mine, { sources: [] })).status).toBe(400);
    expect(await waiting(t)).toEqual([]);
    const r = await say(mine);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // another member cannot show a picture that waits with this draft
    const id = r.body.suggestion.proposed.pictures[0].id;
    expect((await lee.post('/api/stories', { ...sent, markdown: `${words}\n\n![](picture:${id})` })).body.error).toBe('invalid_story');
    // nor can a suggestion name pictures by hand
    const forged = await lee.post('/api/suggestions', { ...sent, kind: 'story', story: { title: 'Mine', markdown: words }, proposed: { pictures: [{ id }] } });
    expect(forged.body.suggestion.proposed.pictures).toBeUndefined();
    expect(admin).toBeDefined();
  });

  it('go when the draft is withdrawn, move on when it is changed and sent again, and stay with one turned down', async () => {
    const { t, admin, bea } = await world();
    const send = async (markdown: string) => (await bea.post('/api/stories', { ...sent, markdown })).body.suggestion;
    const first = await send(`${words}\n\n![](upload:${await uploadFile(t, bea)})\n\n![](upload:${await uploadFile(t, bea)})`);
    const [a, b] = first.proposed.pictures.map((p: { id: string }) => p.id);
    // changed: one of the two is still shown; then the first draft is taken back
    const second = await send(`${words} Again.\n\n![](picture:${a})`);
    expect(second.proposed.pictures.map((p: { id: string }) => p.id)).toEqual([a]);
    expect((await bea.post(`/api/suggestions/${first.id}/withdraw`)).status).toBe(200);
    expect(await waiting(t)).toEqual([a]);
    expect(b).not.toBe(a);
    // turned down: still there for the next version
    expect((await decide(admin, second.id, { decision: 'reject', note: 'Say more of the week after.' })).status).toBe(200);
    expect(await waiting(t)).toEqual([a]);
    const third = await send(`${words} More.\n\n![](picture:${a})`);
    // an administrator's own version that leaves the picture out publishes without it, and it goes
    expect((await decide(admin, third.id, { decision: 'approve', story: { title: 'First bees', markdown: words } })).status).toBe(200);
    expect(await waiting(t)).toEqual([]);
    expect(await rows(t, 'SELECT id FROM fh.media WHERE id = $1', [a])).toEqual([]);
    const fourth = await send(`${words}\n\n![](upload:${await uploadFile(t, bea)})`);
    await bea.post(`/api/suggestions/${fourth.id}/withdraw`);
    expect(await waiting(t)).toEqual([]);
  });

  it('of a stale save are dropped, and the story stays as it was', async () => {
    const { t, admin } = await world();
    const { version } = (await admin.post('/api/stories', { title: 'First bees', markdown: words })).body.story;
    await admin.send('PUT', '/api/stories/first-bees', { version, markdown: `${words} Then more.` });
    const upload = await uploadFile(t, admin);
    const r = await admin.send('PUT', '/api/stories/first-bees', { version, markdown: `${words}\n\n![](upload:${upload})` });
    expect([r.status, r.body.error]).toEqual([409, 'changed_since']);
    // the upload was not used up: saving again against what it says now works
    const again = await admin.send('PUT', '/api/stories/first-bees', { version: r.body.currentVersion, markdown: `${words}\n\n![](upload:${upload})` });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await waiting(t)).toEqual([]);
  });
});

describe('the fields beside the text', () => {
  it('are cleared by an empty value and kept when left out, at once and through a draft', async () => {
    const { admin, bea } = await world();
    const full = { title: 'First bees', kicker: 'Alder', dek: 'A line.', hero: 'm-gus', markdown: words };
    const made = (await admin.post('/api/stories', full)).body.story;
    const kept = await admin.send('PUT', '/api/stories/first-bees', { version: made.version, markdown: words });
    expect(kept.body.story).toMatchObject({ kicker: 'Alder', dek: 'A line.', hero: 'm-gus', version: made.version });
    const cleared = (await admin.send('PUT', '/api/stories/first-bees', { version: made.version, markdown: words, kicker: '', hero: '' })).body.story;
    expect([cleared.kicker, cleared.dek, cleared.hero]).toEqual([undefined, 'A line.', undefined]);
    expect(cleared.version).not.toBe(made.version);
    // clearing what is empty already is no change
    expect((await admin.send('PUT', '/api/stories/first-bees', { version: cleared.version, markdown: words, kicker: '' })).body.story.version).toBe(cleared.version);

    const edit = await bea.send('PUT', '/api/stories/first-bees', { version: cleared.version, markdown: words, dek: '', summary: 'The line is not needed' });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    const diff = (await admin.get(`/api/admin/suggestions/${edit.body.suggestion.id}/story-diff`)).body.diff;
    expect(diff.fields).toEqual([{ name: 'dek', before: 'A line.', after: null }]);
    expect((await decide(admin, edit.body.suggestion.id)).status).toBe(200);
    expect((await admin.get('/api/stories/first-bees')).body.dek).toBeUndefined();
  });
});

describe('the places a chapter\'s card names', () => {
  const placesOf = async (c: Client, slug: string) => (await c.get('/api/stories')).body.find((s: { slug: string }) => s.slug === slug)?.places;

  it('are its place cards\' towns, else those of the places to visit its people have', async () => {
    const { admin } = await world();
    const made = (await admin.post('/api/stories', { title: 'First bees', markdown: words })).body.story;
    expect(await placesOf(admin, 'first-bees')).toEqual(['Harwell, Washington State']);
    await admin.send('PUT', '/api/stories/first-bees', { version: made.version, markdown: `${words}\n\n::place v2 | Where it ended` });
    expect(await placesOf(admin, 'first-bees')).toEqual(['Gettysburg, Pennsylvania']);
  });

  it('keep those of an older map while the text still names them', async () => {
    const raw = fixtureRaw();
    const stories = [...(raw.stories ?? []), { slug: 'the-move', order: 9, title: 'The move', body: [{ type: 'text', text: 'They moved twice.' }, { type: 'map', title: 'Where', places: [{ name: 'Harrogate, England', cc: 'GB' }, { name: 'York, England', cc: 'GB' }] }] }];
    const t = makeApp({ raw: { ...raw, stories: stories as never }, extras: true });
    const admin = await signInAdmin(t);
    expect(await placesOf(admin, 'the-move')).toEqual(['Harrogate, England', 'York, England']);
    const { version, markdown } = (await admin.get('/api/stories/the-move')).body;
    const edited = markdown.replace('They moved twice.', 'They moved, and moved again.');
    const next = (await admin.send('PUT', '/api/stories/the-move', { version, markdown: edited })).body.story;
    expect(await placesOf(admin, 'the-move')).toEqual(['Harrogate, England', 'York, England']);
    await admin.send('PUT', '/api/stories/the-move', { version: next.version, markdown: edited.replace(/\n- York, England.*/, '') });
    expect(await placesOf(admin, 'the-move')).toEqual(['Harrogate, England']);
  });
});
