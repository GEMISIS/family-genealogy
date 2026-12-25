/**
 * "Where the trail stops" through the router on the in-memory implementations: the list with its
 * filters, one wall's file, and the report of a re-check (an ordinary suggestion carrying `wallId`).
 */
import { describe, expect, it } from 'vitest';
import { BRANCH_CLOSED_MESSAGE } from '../src/core/research';
import type { TestApp } from './fixtures';
import { Client, fixtureActions, fixtureRaw, makeApp, signInAdmin, signUpRelative, uploadFile } from './fixtures';

async function world(extras = true): Promise<{ t: TestApp; admin: Client; cora: Client; dan: Client }> {
  const raw = fixtureRaw();
  const actions = fixtureActions();
  // one action about abe, so walls and actions can point at each other
  actions.actions.push({ ...actions.actions[1], id: 'act-abe-court', title: 'Read the court minutes', settles: [{ id: 'abe', name: 'Abe Alder' }] });
  raw.actions = actions;
  const t = makeApp({ raw, extras });
  const admin = await signInAdmin(t);
  const code = (await admin.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 })).body.invite.code as string;
  return { t, admin, cora: await signUpRelative(t, code, 'cora@family.test', 'Cora', 'Alder'), dan: await signUpRelative(t, code, 'dan@family.test', 'Dan', 'Alder') };
}
const recheck = (extra: Record<string, unknown> = {}) => ({ item: 1, outcome: 'nothing', result: 'Still nothing: no Alder baptism between 1855 and 1865 in the index as it stands today.', sources: [{ title: 'Register index, searched 1 June 2026', url: 'https://example.org/index' }], ...extra });

describe('GET /api/walls', () => {
  it('needs a session', async () => {
    const { t } = await world();
    const anon = new Client(t.app);
    expect((await anon.get('/api/walls')).status).toBe(401);
    expect((await anon.get('/api/walls/abe')).status).toBe(401);
    expect((await anon.post('/api/walls/abe/recheck', recheck())).status).toBe(401);
  });

  it('lists one brief entry per person still in the record, with counts recounted', async () => {
    const { cora } = await world();
    const r = await cora.get('/api/walls');
    expect(r.status).toBe(200);
    expect(r.body.walls.map((w: { id: string }) => w.id)).toEqual(['abe', 'hal', 'mia']);
    expect(r.body.total).toBe(3);
    expect(r.body.counts).toEqual({ total: 3, open: 2, stale: 1, verdict: { 'open-good': 1, 'open-offline': 1, 'cold-silent': 1, 'cold-lost': 0, unplaced: 0 }, branch: { alder: 1, fenn: 1, brezina: 1 } });
    expect(r.body.walls[0]).toEqual({ id: 'abe', name: 'Abe Alder', years: '1860 – 1930', rel: '', status: 'confirmed', group: 'alder', gen: 5, area: 'Pennsylvania', place: 'Millbrook, Tarrow Co., Pennsylvania', verdict: 'open-good', last_checked: '2026-03-02', stale: 1, searched: 2, nothing: 1, recheck: 2 });
    expect(r.body.walls[2].verdict).toBe('open-offline'); // an unknown verdict in the file is not passed on
    expect(JSON.stringify(r.body)).not.toContain('What is known');
  });

  it('filters by verdict, branch, open only, not checked for six months, and words', async () => {
    const { cora } = await world();
    const ids = async (q: string) => (await cora.get('/api/walls' + q)).body.walls.map((w: { id: string }) => w.id);
    expect(await ids('?verdict=cold-silent')).toEqual(['hal']);
    expect(await ids('?branch=alder')).toEqual(['abe']);
    expect(await ids('?open=1')).toEqual(['abe', 'mia']);
    expect(await ids('?stale=1')).toEqual(['abe']);
    expect(await ids('?q=york')).toEqual(['hal']);
    expect(await ids('?q=alder%20millbrook')).toEqual(['abe']);
    expect(await ids('?limit=1&offset=1')).toEqual(['hal']);
    expect((await cora.get('/api/walls?open=1')).body.counts.total).toBe(3); // counts describe every wall
    expect((await cora.get('/api/walls?verdict=warm')).status).toBe(400);
    expect((await cora.get('/api/walls?branch=..%2Fx')).status).toBe(400);
  });

  it('answers with an empty list on a data build without the files', async () => {
    const { cora } = await world(false);
    const r = await cora.get('/api/walls');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ total: 0, walls: [], counts: { total: 0, open: 0 } });
    expect((await cora.get('/api/walls/abe')).status).toBe(404);
    expect((await cora.get('/api/people/abe')).body.wall).toBeNull();
  });
});

describe('GET /api/walls/{personId}', () => {
  it('gives the whole file, the actions that name the same person, and no reports yet', async () => {
    const { cora } = await world();
    const r = await cora.get('/api/walls/abe');
    expect(r.status).toBe(200);
    expect(r.body.wall).toMatchObject({ id: 'abe', name: 'Abe Alder', known: 'What is known of abe.', verdict: 'open-good', via: [{ id: 'sam', name: 'Sam Alder' }] });
    expect(r.body.wall.searched.map((s: { result: string }) => s.result)).toEqual(['nothing', 'found']);
    expect(r.body.wall.candidates).toEqual([{ name: 'Zeb Alder of Millbrook', why: 'same surname, a generation older', grade: 'lead' }]);
    expect(r.body.actions.map((a: { id: string }) => a.id)).toEqual(['act-abe-court']);
    expect(r.body.reports).toEqual([]);
    for (const id of ['gus', 'gone', 'nobody', '..']) expect((await cora.get(`/api/walls/${id}`)).status, id).toBe(404);
  });

  it('is linked from the profile and from the actions that name the person', async () => {
    const { cora } = await world();
    const p = await cora.get('/api/people/abe');
    expect(p.body.wall).toMatchObject({ id: 'abe', verdict: 'open-good', searched: 2, nothing: 1, recheck: 2, verdict_why: 'Unread records exist.' });
    expect(p.body.wall.not_yet).toHaveLength(1);
    expect(p.body.wall.known).toBeUndefined();
    expect((await cora.get('/api/people/gus')).body.wall).toBeNull();
    expect((await cora.get('/api/actions/act-abe-court')).body.walls).toEqual([{ id: 'abe', name: 'Abe Alder', verdict: 'open-good' }]);
    expect((await cora.get('/api/actions/act-order-cert')).body.walls).toEqual([]);
  });
});

describe('POST /api/walls/{personId}/recheck', () => {
  it('files a pending suggestion carrying the wall, and "still nothing" is a welcome answer', async () => {
    const { cora, admin } = await world();
    const r = await cora.post('/api/walls/abe/recheck', recheck());
    expect(r.status).toBe(200);
    expect(r.body.suggestion).toMatchObject({
      status: 'pending', personId: 'abe', personName: 'Abe Alder', kind: 'other', via: 'web', wallId: 'abe', summary: 'Re-check of Abe Alder: still nothing',
      recheck: { what: 'Search the register index again', url: 'https://example.org/index', outcome: 'nothing', result: 'Still nothing: no Alder baptism between 1855 and 1865 in the index as it stands today.' },
    });
    expect(r.body.suggestion.details).toContain('Re-check: Search the register index again (https://example.org/index)');
    const queue = (await admin.get('/api/admin/suggestions?status=pending')).body.suggestions;
    expect(queue).toHaveLength(1);
    expect(queue[0].wallId).toBe('abe');
    const found = await cora.post('/api/walls/abe/recheck', recheck({ item: undefined, outcome: 'found', result: 'A newly indexed baptism names the father as Zeb.', details: 'Page 12 of the new scans.' }));
    expect(found.body.suggestion).toMatchObject({ kind: 'addition', summary: 'Re-check of Abe Alder: something found' });
    expect(found.body.suggestion.recheck.what).toBeUndefined();
  });

  it('needs sources, a result, and a real re-check item', async () => {
    const { cora } = await world();
    for (const sources of [undefined, [], [{ title: 'No link' }]]) {
      const r = await cora.post('/api/walls/abe/recheck', recheck({ sources }));
      expect(r.status).toBe(400);
      expect(r.body.error).toBe('invalid_suggestion');
    }
    for (const bad of [{ result: '' }, { result: 'x' }, { outcome: 'maybe' }, { item: 3 }, { item: 0 }, { item: '1' }, { item: 1.5 }, { details: 'x'.repeat(6001) }]) {
      const r = await cora.post('/api/walls/abe/recheck', recheck(bad));
      expect(r.status, JSON.stringify(bad).slice(0, 40)).toBe(400);
      expect(r.body.error).toBe('invalid_recheck');
    }
    expect((await cora.post('/api/walls/gus/recheck', recheck())).status).toBe(404);
    expect((await cora.post('/api/walls/abe/recheck', recheck(), { csrf: false })).status).toBe(403);
    expect((await cora.get('/api/walls/abe')).body.reports).toEqual([]);
  });

  it('goes through the research-scope gate, for admins too', async () => {
    const { cora, admin } = await world();
    for (const c of [cora, admin]) {
      const r = await c.post('/api/walls/hal/recheck', recheck());
      expect(r.status).toBe(403);
      expect(r.body).toEqual({ error: 'branch_closed', message: BRANCH_CLOSED_MESSAGE });
    }
    expect((await admin.get('/api/admin/suggestions?status=pending')).body.suggestions).toHaveLength(0);
  });

  it('takes attachments, and shows the report to its author and admins, then to everyone once approved', async () => {
    const { t, cora, dan, admin } = await world();
    const file = await uploadFile(t, cora, { name: 'index page.png', type: 'image/png', size: 3000 });
    const sid = (await cora.post('/api/walls/abe/recheck', recheck({ attachments: [file] }))).body.suggestion.id as string;
    expect((await cora.get('/api/walls/abe')).body.reports.map((x: { id: string; mine: boolean }) => [x.id, x.mine])).toEqual([[sid, true]]);
    expect((await dan.get('/api/walls/abe')).body.reports).toEqual([]);
    expect((await admin.get('/api/walls/abe')).body.reports[0]).toMatchObject({ by: 'Cora Alder', attachments: [{ id: file, name: 'index page.png' }] });
    await admin.post(`/api/admin/suggestions/${sid}/decision`, { decision: 'approve' });
    const seen = (await dan.get('/api/walls/abe')).body.reports;
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ status: 'approved', by: 'Cora Alder', mine: false, recheck: { outcome: 'nothing' } });
    expect(JSON.stringify(seen)).not.toContain('@family.test');
  });
});
