/**
 * `list_under_researched`: who to research next. The invented test family.
 */
import { describe, expect, it } from 'vitest';
import { TOOL_BY_NAME } from '../src/mcp/tools';
import type { TestApp } from './fixtures';
import { Client, fixtureActions, fixtureRaw, fixtureWalls, inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

const fullRaw = () => ({ ...fixtureRaw(), actions: fixtureActions(), walls: fixtureWalls() });

interface World {
  t: TestApp;
  token: string;
}

async function world(raw = fullRaw()): Promise<World> {
  const t = makeApp({ raw, extras: true });
  const admin = await signInAdmin(t);
  const token = (await admin.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
  return { t, token };
}

async function tool(w: World, args: Record<string, unknown> = {}, token = w.token): Promise<{ data: any; isError: boolean; text: string }> {
  const headers = { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' };
  const r = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_under_researched', arguments: args } }, { csrf: false, origin: null, cookies: false, headers });
  expect(r.status).toBe(200);
  const result = r.body.result;
  expect(result, JSON.stringify(r.body).slice(0, 300)).toBeDefined();
  return result.isError ? { data: undefined, isError: true, text: result.content[0].text } : { data: result.structuredContent, isError: false, text: result.content[0].text };
}

const ids = (data: any): string[] => data.people.map((p: { id: string }) => p.id);
const row = (data: any, id: string) => data.people.find((p: { id: string }) => p.id === id);
const codes = (r: any): string[] => [...r.reasons.map((x: { code: string }) => x.code), ...(r.alsoMissing ?? [])];
/** The whole record, measured from the child at its root. (The test admin is linked to Mia.) */
const all = { of: 'kit', relation: 'all', limit: 50 };

describe('list_under_researched', () => {
  it('ranks a thin direct ancestor above a documented one and a relative with the same gaps', async () => {
    const raw = fullRaw();
    // a brother of Abe's child with the same things missing as Ada (a direct ancestor)
    raw.people.find((p) => p.id === 'ike')!.born = { d: '1895' };
    raw.people.find((p) => p.id === 'sam')!.born = { d: '1890' };
    const w = await world(raw);
    const { data } = await tool(w, all);
    const order = ids(data);
    expect(order.indexOf('ada')).toBeLessThan(order.indexOf('gus'));
    expect(order.indexOf('sam')).toBeLessThan(order.indexOf('ike'));
    expect(row(data, 'sam').scoreParts.relation).toBe(1);
    expect(row(data, 'ike').scoreParts.relation).toBe(0.6);
    const scores = data.people.map((p: { score: number }) => p.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(ids((await tool(w, all)).data)).toEqual(order);
    expect(data.how).toContain('survival');
    expect(data.summary.parents).toBeGreaterThan(0);
  });

  it('says why, what is known and what to call next', async () => {
    const w = await world();
    const { data } = await tool(w, all);
    const abe = row(data, 'abe');
    expect(codes(abe)).toEqual(expect.arrayContaining(['parents', 'possible-parent', 'no-sources', 'no-story']));
    expect(abe.reasons.find((r: { code: string }) => r.code === 'parents').text).toContain('open-good');
    expect(abe.next).toEqual(expect.arrayContaining(['get_person abe', 'get_wall abe']));
    expect(abe.known).toBe('sources 0, story no, parents 0/2, searched before: 2 searches, last 2026-03-02');
    expect(row(data, 'sam').next).toContain('get_action act-read-register');
    const gus = row(data, 'gus');
    expect(codes(gus)).not.toContain('no-sources');
    expect(codes(gus)).not.toContain('no-story');
    expect(codes(gus)).not.toContain('parents');
  });

  it('lowers a line searched hard, and very old lines', async () => {
    const open = (await tool(await world(), all)).data;
    const raw = fullRaw();
    for (const x of raw.walls!.walls) if (x.id === 'abe') x.verdict = 'cold-lost';
    const cold = (await tool(await world(raw), all)).data;
    expect(row(cold, 'abe').score).toBeLessThan(row(open, 'abe').score);

    const medieval = fullRaw();
    medieval.people.find((p) => p.id === 'eve')!.born = { d: '1350' };
    const old = (await tool(await world(medieval), all)).data;
    expect(row(old, 'eve').scoreParts.survival).toBe(0.1);
  });

  it('counts work on record and disputed facts', async () => {
    const structured = {
      organizations: [],
      occupations: [{ person_id: 'sam', title: 'Beekeeper', from: '1910', from_year: 1910, grade: 'confirmed', src: [1] }],
      milestones: [],
      service: [],
      enslaved: [],
      associations: [],
      names: [],
      alternate_facts: [{ person_id: 'sam', field: 'birth_place', preferred: '', alternate: 'York, England', note: 'Another register.', src: [2] }],
    };
    const { data } = await tool(await world({ ...fullRaw(), structured }), all);
    const sam = row(data, 'sam');
    expect(codes(sam)).toContain('records-disagree');
    expect(codes(sam)).not.toContain('no-records');
    expect(sam.known).toContain('has records');
    expect(codes(row(data, 'eve'))).toContain('no-records');
  });

  it('ranks within one person\'s ancestors, direct only unless asked', async () => {
    const w = await world();
    const direct = (await tool(w, { of: 'ned', limit: 50 })).data;
    // zed is only a possible father of abe: a lead is not a direct ancestor
    expect(ids(direct).sort()).toEqual(['abe', 'eve', 'sam']);
    expect(row(direct, 'abe').relation).toBe('grandfather');
    expect(direct.anchor).toEqual({ id: 'ned', name: 'Ned Alder', relation: 'ancestors', directOnly: true });

    const wide = (await tool(w, { of: 'ned', direct_only: false, limit: 50 })).data;
    expect(ids(wide)).toEqual(expect.arrayContaining(['ike', 'val']));

    const below = (await tool(w, { of: 'ned', relation: 'descendants', include_living: true, limit: 50 })).data;
    expect(ids(below)).toContain('gus');
    expect(ids(below)).not.toContain('sam');
  });

  it('filters by branch, surname, years, place and what is missing', async () => {
    const w = await world();
    const base = { ...all, in_scope_only: false };
    expect(ids((await tool(w, { ...base, branch: 'brezina' })).data)).toEqual(['jan']);
    expect((await tool(w, { ...base, branch: 'nowhere' })).isError).toBe(true);
    expect(ids((await tool(w, { ...base, surname: 'fenn' })).data)).toEqual(['hal']);
    expect(ids((await tool(w, { ...base, born_after: 1885, born_before: 1893 })).data).sort()).toEqual(['eve', 'sam']);
    expect(ids((await tool(w, { ...base, place: 'pennsylvania' })).data)).toEqual(['abe']);
    const missing = (await tool(w, { ...base, missing: ['parents', 'birth_place'] })).data;
    expect(missing.total).toBeGreaterThan(0);
    for (const p of missing.people) expect(codes(p)).toEqual(expect.arrayContaining(['parents', 'birth-place']));
    expect((await tool(w, { missing: ['shoe-size'] })).isError).toBe(true);
  });

  it('keeps to research scope unless asked, and leaves the living out', async () => {
    const w = await world();
    const open = (await tool(w, all)).data;
    expect(ids(open)).not.toContain('hal');
    // not attached to the living family: in nobody's branch, so in scope
    expect(row(open, 'nil').inScope).toBe(true);
    expect(open.people.every((p: { inScope: boolean }) => p.inScope)).toBe(true);
    const everyone = (await tool(w, { in_scope_only: false, ...all })).data;
    expect(row(everyone, 'hal').inScope).toBe(false);
    for (const id of ['kit', 'tom', 'mia', 'lee', 'bea']) expect(ids(everyone)).not.toContain(id);
    const living = (await tool(w, { include_living: true, ...all })).data;
    expect(ids(living)).toContain('tom');
    expect(codes(row(living, 'tom'))).not.toContain('death-date');
  });

  it('measures from the caller\'s own person when linked, else the whole record with a note', async () => {
    const w = await world();
    const relative = await signUpRelative(w.t, await inviteFor(w.t, 'gus'), 'gus@family.test');
    const token = (await relative.post('/api/me/tokens', { label: 'Mine' })).body.token as string;
    const mine = (await tool(w, { limit: 50 }, token)).data;
    expect(mine.anchor).toMatchObject({ id: 'gus', directOnly: false });
    expect(row(mine, 'ada').relation).toBe('mother');
    expect(ids(mine)).not.toContain('gus');

    // such an account is given no family data over MCP today, so the tool is asked directly
    const user = { sub: 'x', email: 'x@family.test', givenName: 'X', familyName: 'Y', birthSurname: '', personId: null, linkStatus: 'none' as const, isAdmin: false, assistantAdmin: false, researchConsent: false, researchConsentAt: null };
    const data = (await TOOL_BY_NAME.get('list_under_researched')!.run({ limit: 50 }, { deps: w.t.app.deps, user })) as any;
    expect(data).not.toHaveProperty('anchor');
    expect(data.argumentNotes.join(' ')).toContain('whole record');
    expect(row(data, 'ada').scoreParts.relation).toBe(1);
  });

  it('reads arguments as they are really sent', async () => {
    const w = await world();
    const { data } = await tool(w, { of: 'Ned Alder', max_results: '2', direct_only: 'true', born_after: '1800', missing: 'sources' });
    expect(data.returned).toBeLessThanOrEqual(2);
    expect(data.anchor.id).toBe('ned');
    expect(data.argumentNotes.join(' ')).toContain('max_results');
    expect((await tool(w, { within: 'ned' })).data.anchor.id).toBe('ned');
    expect((await tool(w, { shoe: 1 })).isError).toBe(true);
    expect((await tool(w, { relation: 'sideways' })).isError).toBe(true);
    expect((await tool(w, { of: 'nobody-at-all' })).isError).toBe(true);
  });

  it('pages', async () => {
    const w = await world();
    const whole = (await tool(w, all)).data;
    const first = (await tool(w, { ...all, limit: 3 })).data;
    const second = (await tool(w, { ...all, limit: 3, offset: 3 })).data;
    expect(first.truncated).toBe(true);
    expect(first.total).toBe(whole.total);
    expect([...ids(first), ...ids(second)]).toEqual(ids(whole).slice(0, 6));
  });

  it('stays small and quick for a large family', async () => {
    const raw = fullRaw();
    const template = raw.people.find((p) => p.id === 'nil')!;
    let child = 'abe';
    for (let n = 0; n < 2000; n++) {
      const id = `rowan-linden-voss-${n}`;
      raw.people.push({ ...template, id, name: `Rowan Linden Voss ${n}`, status: 'probable', gen: 6 + (n % 40), parents: [], spouses: [], born: { d: `about ${1700 + (n % 200)}` } });
      if (n % 3 === 0) {
        const at = raw.people.find((p) => p.id === child)!;
        at.parents = [...at.parents, id].slice(0, 2);
        child = id;
      }
    }
    const w = await world(raw);
    const ask = { of: 'kit', relation: 'all' };
    await tool(w, ask); // loads the snapshot
    const started = Date.now();
    const r = await tool(w, ask);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(r.data.total).toBeGreaterThan(500);
    expect(r.data.returned).toBe(20);
    expect(JSON.stringify(r.data).length).toBeLessThan(15_000);
  }, 60_000);
});
