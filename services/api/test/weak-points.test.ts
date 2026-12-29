/**
 * `list_weak_points` (core/weak.ts): which statements of a page need a source and why, in which order, what was searched
 * for each, and that the change it gives for each really puts a source on that very statement and changes nothing else.
 */
import { describe, expect, it } from 'vitest';
import type { RawData } from '../src/core/types';
import { QUESTIONS } from '../src/core/searches';
import { WOULD_SETTLE } from '../src/core/weak';
import { Client, fixtureRaw, fixtureService, inviteFor, lendRights, makeApp, signInAdmin, signUpRelative } from './fixtures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const REGISTER = 'https://example.org/register/12';
const PAGE = `<!doctype html><html><head><title>Register</title></head><body><h1>Harwell register</h1><p>${'The entries of the year follow, as the clerk wrote them. '.repeat(8)}</p><p>Gus, son of Ned Alder.</p></body></html>`;

function raw(): RawData {
  const base = fixtureRaw();
  const service = { service_id: 's-gus', person_id: 'gus', person_name: 'Gus Alder', conflict: 'Civil War', side: 'Union', unit: 'Signals', rank: 'Corporal', from: '1862', to: '1865', grade: 'confirmed', order: 1, src: [], battles: [] };
  return {
    ...base,
    // (Ned has no source at all; Gus has two that the page cites as a whole)
    people: base.people.map((p) => (p.id === 'gus' ? { ...p, aka: ['Augustus Alder'], lived: 'Harwell, England (1961 census) → Tarrow', buried: { p: 'Dunmere churchyard' }, timeline: [{ d: '1950', t: 'Born in Leeds', s: [5] }, { d: '1966', t: 'Left school', s: [] }] } : p)),
    service: fixtureService(),
    journeys: { journeys: [{ id: 'to-york', title: 'Leeds to York', kind: 'relocation', from: 'Leeds, England', to: 'York, England', depart: '1996', grade: 'probable', people: [{ id: 'gus' }], src: [] }] },
    structured: {
      service: [service],
      milestones: [{ person_id: 'gus', kind: 'office', title: 'Parish clerk', date: '1980', year: 1980, place: 'Harwell, England', detail: { term: '2' }, outcome: 'Served', grade: 'confirmed', src: [] }],
      occupations: [{ person_id: 'gus', title: 'Beekeeper', from: '1970', from_year: 1970, grade: 'confirmed', src: [] }],
      alternate_facts: [{ person_id: 'gus', field: 'birth_date', preferred: '3 May 1950', alternate: '5 May 1950', src: [2] }, { person_id: 'gus', field: 'occupation', alternate: 'Wheelwright', src: [2] }, { person_id: 'gus', field: 'death_place', alternate: 'Dunmere', grade: 'rejected', src: [2] }],
    },
  } as RawData;
}

async function world() {
  const t = makeApp({ raw: raw(), extras: true });
  t.web.files.set(REGISTER, new TextEncoder().encode(PAGE));
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const token = async (c: Client) => (await c.post('/api/me/tokens', { label: 'Helper' })).body.token as string;
  const [member, helper] = [await token(bea), await token(admin)];
  const tool = async (name: string, args: Record<string, unknown> = {}, as = member) => {
    const headers = { accept: 'application/json', authorization: `Bearer ${as}`, 'mcp-protocol-version': '2025-11-25' };
    const { result } = (await new Client(t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { csrf: false, origin: null, cookies: false, headers })).body;
    return { data: result.isError ? undefined : (result.structuredContent as any), text: result.content[0].text as string };
  };
  const weak = async (id = 'gus', as = member) => (await tool('list_weak_points', { id, limit: 40 }, as)).data;
  return { t, admin, bea, member, helper, tool, weak };
}
type Point = { statement: string; says: string; why: { code: string; say: string }[]; fix?: any; [k: string]: any };
const by = (points: Point[], words: string): Point => {
  const p = points.find((x) => x.says.includes(words));
  expect(p, `${words}: ${JSON.stringify(points.map((x) => x.says))}`).toBeDefined();
  return p as Point;
};
const codes = (p: Point) => p.why.map((w) => w.code);
/** All that a page says, but for its sources and what goes with every change. */
const page = async (c: Client, id: string) => {
  const p = (await c.get(`/api/people/${id}/profile`)).body;
  return { name: p.header.name.value, names: p.header.names.map((n: any) => n.full).sort(), born: p.born.value, died: p.died.value, buried: p.buried.value, life: p.life.map((l: any) => [l.type, l.kind, l.title, l.date, l.fromYear, l.toYear, l.place, l.organization, l.outcome, l.detail]).sort(), links: p.connections.map((x: any) => [x.key, x.kind, x.start, x.end]), others: p.facts.filter((f: any) => /^(service|journey):/.test(f.key)).map((f: any) => [f.key, f.value]) };
};

describe('list_weak_points', () => {
  it('names each statement, why it is weak, and what would settle it, who they are and whose child first', async () => {
    const w = await world();
    const { points, total, counts, sources, wouldSettle } = await w.weak();
    expect(total).toBe(points.length);
    // a rival nobody has settled; one that was turned down is settled
    expect(by(points, 'Born 3 May 1950')).toMatchObject({ statement: 'birth', why: [{ code: 'records-disagree' }, { code: 'not-named' }], rivals: [{ says: '5 May 1950', src: [2] }], maybeIn: [1, 2] });
    expect(wouldSettle).toMatchObject({ birth: WOULD_SETTLE.birth, service: WOULD_SETTLE.service });
    expect(codes(by(points, 'Died 2015'))).toEqual(['not-named']);
    expect(points.find((p: Point) => p.statement === 'other')).toMatchObject({ rivals: [{ says: 'Wheelwright' }] });
    // what the page's own sources may say is told from what has none at all
    expect(by((await w.weak('ned')).points, 'Born about 1920')).toMatchObject({ why: [{ code: 'no-source', say: 'No source.' }] });
    expect(by(points, 'Father: Ned Alder')).toMatchObject({ statement: 'parents', why: [{ code: 'not-named' }] });
    for (const said of ['Lived in Harwell, England', 'Left school', 'Parish clerk', 'Beekeeper', 'Signals', 'Leeds, England to York', 'Augustus Alder']) expect(by(points, said).src, said).toBeUndefined();
    // a line with a source of its own is not here
    expect(points.some((p: Point) => p.says.includes('Born in Leeds'))).toBe(false);
    expect(counts['records-disagree']).toBe(2);
    expect(sources['1']).toBe('Parish register of Leeds');
    // who they are and whose child, the dates, then the rest; of one kind, the weakest first
    const order = [...QUESTIONS, 'other'], said = points.map((p: Point) => p.statement);
    expect(said).toEqual([...said].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
    expect(said.slice(0, 5)).toEqual(['name', 'name', 'parents', 'parents', 'birth']);
    const children = points.filter((p: Point) => p.statement === 'children').map((p: Point) => codes(p)[0]);
    expect(children).toEqual(['no-source', 'not-named']);
  });

  it('is short: the most important, with how many more there are and the call for them', async () => {
    const w = await world();
    const { data } = await w.tool('list_weak_points', { id: 'Gus Alder', limit: 3 });
    expect(data).toMatchObject({ returned: 3, more: data.total - 3, next: 'list_weak_points {"id":"gus","offset":3}' });
    expect((await w.tool('list_weak_points', { id: 'gus', limit: 40, offset: 3 })).data.points).toHaveLength(data.total - 3);
    expect(JSON.stringify((await w.tool('list_weak_points', { id: 'gus' })).data).length).toBeLessThan(12_000);
  });

  it('the change it gives puts the source on that statement, for every kind of statement, and changes nothing else', async () => {
    const w = await world();
    await lendRights(w.admin);
    const before = await page(w.bea, 'gus');
    const found = { ref: 'found', title: 'Harwell register', url: REGISTER, says: 'It says so', read: 'image' };
    const kinds = new Set<string>();
    const said: string[] = [];
    // his daughter's branch is closed: her link is told, and no change of it is offered
    expect(by((await w.weak()).points, 'Daughter: Bea Alder').fix).toBeDefined();
    expect(by((await w.weak('gus', w.helper)).points, 'Daughter: Bea Alder')).toMatchObject({ cannotFix: expect.stringContaining('branch of Bea Alder') });
    for (;;) {
      const { points, howToFix } = await w.weak('gus', w.helper);
      const p = points.find((x: Point) => x.fix && !codes(x).includes('records-disagree')) as Point | undefined;
      if (!p) break;
      expect(howToFix.arguments.personId).toBe('gus');
      kinds.add(p.fix.op);
      w.t.advance(1000);
      // first as a member's: it is a source and no other change, and waits like any finding
      const asked = await w.tool('update_person', { ...howToFix.arguments, sources: [found], changes: [p.fix], dry_run: true });
      expect(asked.data, `${p.says}: ${asked.text}`).toMatchObject({ waiting: 1 });
      const sent = await w.tool('update_person', { ...howToFix.arguments, sources: [found], changes: [p.fix] }, w.helper);
      expect(sent.data, `${p.says}: ${sent.text}`).toMatchObject({ applied: 1, waiting: 0 });
      said.push(sent.data.changes[0].what);
      const left = (await w.weak('gus', w.helper)).points as Point[];
      expect(left.some((x) => x.says === p.says && x.statement === p.statement), `${p.says} has its source now`).toBe(false);
      // (nor does it send away what stood there)
      expect(await page(w.bea, 'gus'), p.says).toEqual(before);
    }
    // (whoever reviews one reads that it is a source)
    expect(said.filter((x) => !x.startsWith('A source for what stands. '))).toEqual(['Added a name (alias): Augustus Alder']);
    expect(said).toEqual(expect.arrayContaining(['A source for what stands. The link to Ned Alder: birth', 'A source for what stands. The journey Leeds, England → York, England']));
    expect([...kinds].sort()).toEqual(['connection-edit', 'fields', 'journey-edit', 'life-edit', 'name-add', 'service-edit']);
    // what only a rival speaks against stays until somebody settles it; its own source is there by the same change
    const { points } = await w.weak('gus', w.helper);
    expect(points.map((p: Point) => p.statement)).toEqual(['birth', 'children', 'other']);
    const birth = await w.tool('update_person', { personId: 'gus', summary: 'His baptism', sources: [found], changes: [points[0].fix] }, w.helper);
    expect(birth.data).toMatchObject({ applied: 1 });
    expect((await w.weak('gus', w.helper)).points[0]).toMatchObject({ statement: 'birth', why: [{ code: 'records-disagree' }] });
    // the same source once more is nothing new
    const twice = await w.tool('update_person', { personId: 'gus', summary: 'His baptism', sources: [found], changes: [points[0].fix] }, w.helper);
    expect(twice.text).toContain('nothing_changes');
    // the reviewer reads that it is a source, and the change log has it
    expect(birth.data.changes[0].what).toBe('A source for what stands. Born: 3 May 1950, Leeds, England');
    expect((await w.admin.get('/api/admin/changes?table=citation')).body.changes[0]).toMatchObject({ action: 'create', assistant: 'Helper' });
  });

  it('what rests on a weak source alone is weak, by the one list there is, and a quotation that was not on its page', async () => {
    const w = await world();
    await lendRights(w.admin);
    const cite = async (fix: any, source: Record<string, unknown>) => {
      w.t.advance(1000);
      const r = await w.tool('update_person', { personId: 'gus', summary: 'What it says', changes: [{ ...fix, sources: [source] }] }, w.helper);
      expect(r.data, r.text).toMatchObject({ applied: 1 });
    };
    const at = async (words: string) => by((await w.weak('gus', w.helper)).points, words);
    await cite((await at('Died 2015')).fix, { title: 'A tree', url: 'https://www.geni.com/people/x/1', says: 'He died', read: 'record' });
    expect(await at('Died 2015')).toMatchObject({ why: [{ code: 'weak-source', say: 'Rests only on an online family tree.' }], src: [expect.any(Number)] });
    await cite((await at('Buried')).fix, { title: 'An index', citation: 'Dunmere index, page 3', says: 'His grave', read: 'index' });
    expect((await at('Buried')).why).toEqual([{ code: 'weak-source', say: 'Rests only on an index entry, not the record itself.' }]);
    await cite((await at('Beekeeper')).fix, { told: 'He kept bees until 1998.' });
    expect((await at('Beekeeper')).why[0].say).toBe('Rests only on a family member\'s word.');
    await cite((await at('Left school')).fix, { title: 'Harwell register', url: REGISTER, says: 'He left', read: 'image', quote: 'He left the school at Tarrow' });
    expect(await at('Left school')).toMatchObject({ why: [{ code: 'quote-not-found', say: 'The words quoted from “Harwell register” were not on its page.' }] });
    // a record beside the weak one is enough
    await cite((await at('Died 2015')).fix, { n: 1, says: 'His burial' });
    expect((await w.weak('gus', w.helper)).points.some((p: Point) => p.says.startsWith('Died'))).toBe(false);
  });

  it('says what was searched for a statement, that a change of it waits, and where nothing can be sent', async () => {
    const w = await world();
    await w.tool('report_search', { personId: 'gus', where: 'Harwell register index', terms: 'Alder, 1949 to 1951', result: 'nothing', questions: ['birth', 'parents'] });
    const { points, searchedBefore } = await w.weak();
    expect(searchedBefore).toMatch(/^1 search, last \d{4}-\d\d-\d\d: get_person has them$/);
    expect(by(points, 'Born 3 May 1950').searchedFor).toMatchObject({ where: ['Harwell register index'], count: expect.stringContaining('1 search') });
    expect(by(points, 'Died 2015').searchedFor).toBeUndefined();
    const death = by(points, 'Died 2015');
    await w.tool('update_person', { personId: 'gus', summary: 'His death', changes: [{ ...death.fix, sources: [{ n: 1, says: 'It names him' }] }] });
    expect(by((await w.weak()).points, 'Died 2015')).toMatchObject({ changeWaiting: true });
    expect(by((await w.weak()).points, 'Died 2015').fix).toBeUndefined();
    // a closed branch: what is weak is told, and that nothing may be sent
    const closed = await w.weak('hal');
    expect(closed.cannotUpdate).toContain('No one in this branch');
    expect(closed.howToFix).toBeUndefined();
    for (const p of closed.points) expect(p.fix).toBeUndefined();
    expect((await w.tool('list_weak_points', { id: 'nobody' })).data).toBeUndefined();
  });

  it('tells nothing of a hidden field, nor of somebody hidden', async () => {
    const w = await world();
    for (const field of ['born', 'aka', 'parents']) await w.admin.post('/api/admin/hide', { kind: 'field', id: 'gus', field, reason: 'x' });
    const { points } = await w.weak();
    expect(points.some((p: Point) => ['birth', 'parents'].includes(p.statement) || p.says.includes('Augustus'))).toBe(false);
    expect(JSON.stringify(points)).not.toMatch(/1950|Ned|Augustus|1991/);
    await w.admin.post('/api/admin/hide', { kind: 'person', id: 'gus', reason: 'x' });
    expect((await w.tool('list_weak_points', { id: 'gus' })).text).toContain('No person with');
    expect(JSON.stringify(await w.weak('ivy'))).not.toContain('Gus');
  });

  it('list_under_researched points to it', async () => {
    const w = await world();
    const { people } = (await w.tool('list_under_researched', { of: 'kit', limit: 50 })).data;
    expect(people.find((p: { id: string }) => p.id === 'gus').next).toContain('list_weak_points gus');
  });
});
