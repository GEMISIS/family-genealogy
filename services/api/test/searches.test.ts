/**
 * "Searched before" (core/searches.ts, mcp/searches.ts): a search that found nothing, reported by an assistant or by hand,
 * kept at once and once; what is refused; whose it is to take out; that the file of an end of line and the site's own
 * log agree; what becomes of it with the person, the account and a merge; and the site before migration 022.
 */
import { describe, expect, it } from 'vitest';
import { SEARCHES_PER_DAY, searchKey, trailOf } from '../src/core/searches';
import { exportAll } from '../src/db/export';
import type { Wall } from '../src/core/types';
import { Client, inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const INDEX = { personId: 'gus', where: 'Tarrow County marriage index', url: 'https://example.org/marriages?name=Alder', terms: 'Gus Alder, Alden, 1968 to 1975, Tarrow', result: 'nothing' };

async function world() {
  const t = makeApp({ extras: true });
  const admin = await signInAdmin(t);
  const [bea, lee] = [await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder'), await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder')];
  const token = async (c: Client) => (await c.post('/api/me/tokens', { label: 'Helper' })).body.token as string;
  const [hers, his] = [await token(bea), await token(lee)];
  const tool = async (name: string, args: Record<string, unknown> = {}, as = hers) => {
    const headers = { accept: 'application/json', authorization: `Bearer ${as}`, 'mcp-protocol-version': '2025-11-25' };
    const { result } = (await new Client(t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { csrf: false, origin: null, cookies: false, headers })).body;
    return { data: result.isError ? undefined : (result.structuredContent as any), refused: result.isError ? (result.structuredContent.refused as { code: string; message: string }) : undefined };
  };
  const rows = async () => t.db.query<any>('SELECT * FROM fh.record_search ORDER BY created_at, id');
  return { t, admin, bea, lee, hers, his, tool, rows };
}
type World = Awaited<ReturnType<typeof world>>;
const DAY = 86_400_000;
const today = (w: World) => new Date(w.t.now()).toISOString().slice(0, 10);

describe('report_search', () => {
  it('is kept at once, without review, and whoever reads the person next meets it', async () => {
    const w = await world();
    const { data } = await w.tool('report_search', { ...INDEX, coverage: 'every result', questions: ['marriage'], note: 'The years 1971 and 1972 are missing.' });
    expect(data).toMatchObject({ recorded: true, alreadyOnRecord: false, person: { id: 'gus' }, search: { where: INDEX.where, terms: INDEX.terms, result: 'nothing', date: today(w), thorough: 'every result', for: ['marriage'], by: 'you, through an assistant' } });
    // for another member's assistant
    const { searchedBefore } = (await w.tool('get_person', { id: 'gus' }, w.his)).data;
    expect(searchedBefore).toMatchObject({ searches: 1, last: today(w), places: [{ where: INDEX.where, url: INDEX.url, searches: [{ terms: INDEX.terms, result: 'nothing', thorough: 'every result', note: 'The years 1971 and 1972 are missing.', by: 'Bea Alder, through an assistant' }] }] });
    expect(searchedBefore.note).toContain('Do not make these searches again');
    // nothing waits, nothing was asked for at the address, and the log has no word of it
    expect((await w.admin.get('/api/admin/suggestions')).body.suggestions).toEqual([]);
    expect(w.t.web.asked).toEqual([]);
    const lines = JSON.stringify(w.t.log);
    expect(lines).toContain('search_reported');
    for (const word of ['Alden', 'marriages', 'Tarrow']) expect(lines).not.toContain(word);
    // it is in the change log, with whose it is and the assistant's name
    expect((await w.admin.get('/api/admin/changes?table=record_search')).body.changes[0]).toMatchObject({ action: 'create', member: true, assistant: 'Helper', after: { person_id: 'gus', terms: INDEX.terms } });
    // the list of whom to research says so in a line
    const { people } = (await w.tool('list_under_researched', { of: 'kit', limit: 50 })).data;
    expect(people.find((p: { id: string }) => p.id === 'gus').known).toContain(`searched before: 1 search, last ${today(w)}`);
  });

  it('the same place and terms again, however they are written and whoever looks, is the same search: counted, not added', async () => {
    const w = await world();
    const first = (await w.tool('report_search', { ...INDEX, date: '2026-01-05', questions: ['marriage'] })).data;
    w.t.advance(DAY);
    const again = (await w.tool('report_search', { ...INDEX, url: undefined, where: 'tarrow county  Marriage Index', terms: 'ALDER Gus; tarrow (1968 to 1975), Aldén', result: 'nothing new', questions: ['death'] }, w.his)).data;
    expect(again).toMatchObject({ id: first.id, alreadyOnRecord: true, before: { times: 1, last: '2026-01-05' }, search: { times: 2, date: today(w), result: 'nothing new', for: ['marriage', 'death'] } });
    expect(again.message).toContain('on record already (last on 2026-01-05): it now counts 2 times');
    expect(await w.rows()).toHaveLength(1);
    // the address it had is kept
    expect((await w.tool('get_person', { id: 'gus' })).data.searchedBefore.places).toMatchObject([{ url: INDEX.url, searches: [{ times: 2, by: 'Lee Alder, through an assistant' }] }]);
    // other terms, and another person, are other searches
    await w.tool('report_search', { ...INDEX, terms: 'Alder, 1980 to 1990' });
    await w.tool('report_search', { ...INDEX, personId: 'ned' });
    expect(await w.rows()).toHaveLength(3);
  });

  it('two reports of a new search at the same moment are one', async () => {
    const w = await world();
    const sent = await Promise.all([1, 2, 3].map(() => w.bea.post('/api/people/ned/searches', { where: 'Dunmere burials', terms: 'Alder', result: 'nothing' })));
    expect(sent.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await w.rows()).toMatchObject([{ times: 3 }]);
  });

  it('something that WAS found is refused, with where to send it, and so is what is no search; nothing is kept', async () => {
    const w = await world();
    for (const result of ['found', 'partial']) {
      const { refused } = await w.tool('report_search', { ...INDEX, result });
      expect(refused).toMatchObject({ code: 'found_something' });
      expect(refused!.message).toMatch(/send it with update_person.*as its source\. Nothing was submitted\./);
    }
    for (const [more, why] of [
      [{ result: 'blocked' }, /could not be made/], [{ terms: ' ' }, /terms/], [{ where: '…' }, /where/], [{ url: 'ftp://example.org' }, /url/], [{ date: '2026-02-30' }, /date/], [{ date: '2099-01-01' }, /not in the future/],
      [{ coverage: 'most of it' }, /one of: first page/], [{ questions: ['shoes'] }, /questions/], [{ note: '<b>x</b>' }, /note/], [{ found: 'His baptism' }, /Unknown argument "found"/],
    ] as const) expect((await w.tool('report_search', { ...INDEX, ...more })).refused?.message, JSON.stringify(more)).toMatch(why);
    expect(await w.rows()).toEqual([]);
  });

  it('goes only where research is open, by the hand of a confirmed member anywhere, and never about somebody hidden', async () => {
    const w = await world();
    expect((await w.tool('report_search', { ...INDEX, personId: 'hal' })).refused).toMatchObject({ code: 'branch_closed' });
    const { personId: _p, ...byHand } = INDEX;
    expect((await w.lee.post('/api/people/hal/searches', byHand)).status).toBe(200);
    expect((await w.tool('report_search', { ...INDEX, personId: 'nobody' })).refused).toMatchObject({ code: 'unknown_person' });
    await w.tool('report_search', { ...INDEX, personId: 'ned' });
    await w.admin.post('/api/admin/hide', { kind: 'person', id: 'ned', reason: 'Private' });
    expect((await w.tool('report_search', { ...INDEX, personId: 'ned' })).refused).toMatchObject({ code: 'unknown_person' });
    expect((await w.bea.get('/api/people/ned/searches')).status).toBe(404);
    expect((await w.bea.post('/api/people/ned/searches', byHand)).status).toBe(404);
    // a search for somebody else that names him is told to nobody meanwhile, nor counted
    await w.lee.post('/api/people/gus/searches', { ...byHand, terms: 'Alder, son of Ned Alder' });
    expect((await w.bea.get('/api/people/gus/searches')).body.searches).toEqual([]);
    await w.admin.post('/api/admin/unhide', { kind: 'person', id: 'ned' });
    expect((await w.bea.get('/api/people/gus/searches')).body.searches).toHaveLength(1);
  });

  it('has an allowance of its own for a day', async () => {
    const w = await world();
    const { personId: _p, ...byHand } = INDEX;
    for (let i = 0; i < SEARCHES_PER_DAY; i++) await w.t.app.deps.searches.report((await w.t.app.deps.bearerUser({ method: 'POST', path: '/mcp', query: {}, headers: { authorization: `Bearer ${w.hers}` }, cookies: {} } as never))!, 'gus', byHand, { via: 'mcp' });
    expect((await w.tool('report_search', INDEX)).refused).toMatchObject({ code: 'too_many_searches', message: expect.stringContaining('00:00 UTC') });
    expect((await w.tool('report_search', INDEX, w.his)).data.search.times).toBe(SEARCHES_PER_DAY + 1);
    // it uses up nothing of what findings have
    expect((await w.bea.post('/api/people/gus/profile/changes', { op: { op: 'life-add', item: { type: 'home', place: 'Harwell' } }, sources: [{ kind: 'self' }] })).status).toBe(200);
  });
});

describe('with the file of an end of line', () => {
  it('a search is in both answers whichever has it, and once where both do', async () => {
    const w = await world();
    const before = (await w.tool('get_wall', { id: 'abe' })).data;
    expect(before.searched).toHaveLength(2);
    expect((await w.tool('get_person', { id: 'abe' })).data.searchedBefore).toMatchObject({ searches: 2, places: expect.arrayContaining([expect.objectContaining({ where: 'Register index', searches: [expect.objectContaining({ result: 'nothing', by: 'the end-of-line file' })] })]) });
    // one the file has, and one it does not
    const again = (await w.tool('report_search', { personId: 'abe', where: 'Register index', terms: 'Alder 1855-1865', result: 'nothing' })).data;
    expect(again).toMatchObject({ alreadyOnRecord: true, before: { times: 1, last: '2026-03-01' }, search: { times: 2 } });
    expect(again.endOfLine).toContain('report_recheck');
    w.t.advance(1000);
    await w.tool('report_search', { personId: 'abe', where: 'Dunmere wills', terms: 'Alder, 1860 to 1900', result: 'nothing' });
    const wall = (await w.tool('get_wall', { id: 'abe' })).data;
    expect(wall.searched.slice(0, 2)).toEqual(before.searched);
    expect(wall.searched.slice(2)).toMatchObject([{ where: 'Register index', how: 'Alder 1855-1865', result: 'nothing', inFileToo: true }, { where: 'Dunmere wills', by: 'you, through an assistant' }]);
    const { data } = await w.tool('get_person', { id: 'abe' });
    expect(data.searchedBefore.searches).toBe(3);
    expect(data.gaps.find((g: { gap: string }) => g.gap === 'end-of-line').say).toContain('3 searches logged');
    const line = (await w.tool('list_walls')).data.walls.find((x: { id: string }) => x.id === 'abe');
    expect(line).toMatchObject({ searches: 3, foundNothing: 2, lastSearched: today(w) });
    // the site's own pages say the same
    expect((await w.bea.get('/api/walls')).body.walls.find((x: { id: string }) => x.id === 'abe')).toMatchObject({ searched: 3, nothing: 2 });
    expect((await w.bea.get('/api/walls/abe')).body.searches).toHaveLength(2);
    expect((await w.bea.get('/api/people/abe')).body).toMatchObject({ wall: { searched: 3 }, searches: { ready: true } });
  });

  it('a re-check on its way into the file is told as one that waits, to its sender, and not twice once it is in', async () => {
    const w = await world();
    await w.tool('report_recheck', { id: 'abe', item: 2, result: 'Still nothing: no Alder.', sources: [{ title: 'Newspaper archive', url: 'https://example.org/papers', says: 'No Alder', read: 'index' }] });
    const mine = (await w.tool('get_person', { id: 'abe' })).data.searchedBefore;
    expect(mine.places[0]).toMatchObject({ where: 'Newspaper archive', searches: [{ result: 'nothing', waitingForReview: true }] });
    expect((await w.tool('get_person', { id: 'abe' }, w.his)).data.searchedBefore.searches).toBe(2);
    const report: any = { recheck: { what: 'Newspaper archive', outcome: 'nothing', result: 'x' }, status: 'approved', created: '2026-03-01T10:00:00Z', decidedAt: '2026-03-01T11:00:00Z', sources: [], by: 'Lee Alder', mine: false };
    const wall = { id: 'abe', searched: [], verdict: 'open-good', last_checked: '2026-02-01' } as unknown as Wall;
    expect(trailOf([], wall, [report])).toMatchObject([{ from: 'recheck', by: 'Lee Alder' }]);
    expect(trailOf([], { ...wall, last_checked: '2026-03-02' } as Wall, [report])).toEqual([]);
  });

  it('the key of a search is its place and its terms, in any order and spelling, and tells nothing', () => {
    expect(searchKey('Family Search', 'Ada Rowan 1850')).toBe(searchKey('FamilySearch', '1850: rowan, ADA'));
    expect(searchKey('Family Search', 'Ada Rowan 1850')).not.toBe(searchKey('Family Search', 'Ada Rowan 1851'));
    expect(searchKey('Family Search', 'Ada Rowan 1850')).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('taking one out', () => {
  it('a member their own reports, an administrator all of it; what the change log kept of it goes', async () => {
    const w = await world();
    const { data: { id } } = await w.tool('report_search', INDEX);
    await w.tool('report_search', INDEX, w.his);
    expect((await w.bea.get('/api/people/gus/searches')).body.searches[0]).toMatchObject({ id, times: 2, mine: true, removable: true });
    // hers alone: his stays
    expect((await w.bea.del(`/api/searches/${id}`)).body).toEqual({ removed: 'mine' });
    expect((await w.bea.del(`/api/searches/${id}`)).status).toBe(403);
    expect((await w.bea.get('/api/people/gus/searches')).body.searches[0]).toMatchObject({ times: 1, by: 'Lee Alder' });
    expect((await w.admin.get('/api/people/gus/searches')).body.searches[0]).toMatchObject({ removable: true });
    expect((await w.admin.del(`/api/searches/${id}`)).body).toEqual({ removed: 'all' });
    expect(await w.rows()).toEqual([]);
    expect(JSON.stringify(await w.t.db.query('SELECT * FROM fh.change_log'))).not.toContain('Alden');
    expect((await w.admin.get('/api/admin/changes?table=record_search')).body.changes[0]).toMatchObject({ action: 'delete', before: null, after: null });
    expect((await w.admin.del(`/api/searches/${id}`)).status).toBe(404);
  });

  it('goes with the person, everywhere it names them; stays when the account goes, as nobody’s; follows a merge', async () => {
    const w = await world();
    const { personId: _p, ...byHand } = INDEX;
    await w.lee.post('/api/people/nil/searches', byHand);
    await w.lee.post('/api/people/gus/searches', { ...byHand, terms: 'Alder, with Nil Stone' });
    await w.lee.post('/api/people/gus/searches', byHand);
    // the account goes first: what it reported stays, and says no more who that was
    const sub = (await w.lee.get('/api/me')).body.user.sub;
    expect((await w.admin.post('/api/admin/remove', { kind: 'account', id: sub, reason: 'Asked for it' })).status).toBe(200);
    expect((await w.bea.get('/api/people/gus/searches')).body.searches).toMatchObject([{ by: 'A member' }, { by: 'A member' }]);
    expect((await w.admin.post('/api/admin/remove', { kind: 'person', id: 'nil', reason: 'Another family' })).status).toBe(200);
    expect(await w.rows()).toMatchObject([{ person_id: 'gus', terms: INDEX.terms }]);
    // a merge: the same search of both is one, counted together
    await w.bea.post('/api/people/ray/searches', { ...byHand, date: '2026-01-05' });
    await w.bea.post('/api/people/ray/searches', { ...byHand, terms: 'Ray Alder' });
    const merged = await w.admin.post('/api/admin/people/ray/merge', { into: 'gus', reason: 'One man' });
    expect(merged.status, JSON.stringify(merged.body)).toBe(200);
    const rows = await w.rows();
    expect(rows.map((r) => [r.person_id, r.terms, Number(r.times)]).sort()).toEqual([['gus', INDEX.terms, 2], ['gus', 'Ray Alder', 1]]);
  });
});

describe('before migration 022 is applied', () => {
  it('reads say nothing was searched, a report is told that the site is being updated, and everything else works', async () => {
    const w = await world();
    await w.t.db.query('DROP TABLE fh.record_search');
    await w.t.db.execute("DELETE FROM fh.schema_migration WHERE version IN ('022', '023')");
    expect((await w.tool('report_search', INDEX)).refused).toMatchObject({ code: 'being_updated', message: expect.stringContaining('being updated') });
    const { personId: _p, ...byHand } = INDEX;
    expect((await w.bea.post('/api/people/gus/searches', byHand)).status).toBe(503);
    expect((await w.bea.get('/api/people/gus/searches')).body).toEqual({ ready: false, searches: [] });
    expect((await w.tool('get_person', { id: 'gus' })).data.searchedBefore).toBeUndefined();
    // the file of an end of line is read as before
    expect((await w.tool('get_person', { id: 'abe' })).data.searchedBefore.searches).toBe(2);
    expect((await w.tool('list_walls')).data.walls[0].searches).toBe(2);
    expect((await w.tool('list_weak_points', { id: 'gus' })).data.total).toBeGreaterThan(0);
    expect((await w.bea.del('/api/searches/rs-1')).status).toBe(404);
    // people are removed, merged and hidden, and the record is exported
    expect((await w.admin.post('/api/admin/people/ray/merge', { into: 'gus', reason: 'One man' })).status).toBe(200);
    expect((await w.admin.post('/api/admin/hide', { kind: 'field', id: 'gus', field: 'born', reason: 'x' })).status).toBe(200);
    expect((await w.admin.post('/api/admin/remove', { kind: 'field', id: 'gus', field: 'born', reason: 'x' })).status).toBe(200);
    expect((await w.admin.post('/api/admin/remove', { kind: 'person', id: 'nil', reason: 'x' })).status).toBe(200);
    const done = await exportAll(w.t.db, async () => undefined, { prefix: '', date: '2026-12-28', startedAt: '2026-12-28T00:00:00Z' });
    expect(done.tables).not.toHaveProperty('record_search');
  });

  it('and is in the export afterwards', async () => {
    const w = await world();
    await w.tool('report_search', INDEX);
    const files: Record<string, string> = {};
    await exportAll(w.t.db, async (key, body) => void (files[key] = body), { prefix: '', date: '2026-12-28', startedAt: '2026-12-28T00:00:00Z' });
    expect(Object.entries(files).find(([k]) => k.endsWith('record_search.ndjson'))?.[1]).toContain('Alden');
  });
});
