/**
 * The owner's rule (28 Dec 2026): every change an assistant makes cites a source. That each writing tool says how what
 * it sends is sourced, and is refused without; the kinds of source and what is refused; what the server sees at a cited
 * address; how far a weak source carries; namesakes, contradictions, dry runs and calls sent twice; and what the
 * reviewer is shown. Calls are sent as they stand here (no `asAssistant`). The invented test family.
 */
import { describe, expect, it } from 'vitest';
import { WEAK_SITES, ceilingOf, heldTo, refines, statesSomething, uncitedIn } from '../src/core/cited';
import type { ProfileOp } from '../src/core/profile-changes';
import { CHECKS_PER_CALL, namesLiving, quoteFound } from '../src/core/source-checks';
import { documentDiff } from '../src/core/story-md';
import { GUIDELINES } from '../src/mcp/guidelines';
import { TOOLS } from '../src/mcp/tools';
import { OPS } from '../src/mcp/update';
import { Client, bearerOf, fixtureRaw, fixtureActions, fixtureWalls, inviteFor, lendRights, makeApp, signInAdmin, signUpRelative } from './fixtures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const REGISTER = 'https://example.org/register/12';
const PAGE = `<!doctype html><html><head><title>Register</title></head><body><h1>Harwell register</h1><p>Baptisms solemnised in the parish. ${'The entries of the year follow, as the clerk wrote them. '.repeat(6)}</p><table><tr><td>4 May 1950</td><td>Gus, son of Ned  Alder</td></tr></table><p>He was “the last of the bee-keepers”, they said.</p></body></html>`;
const source = (more: Record<string, unknown> = {}) => ({ title: 'Harwell register', url: REGISTER, says: 'His baptism, with the day he was born', read: 'image', ...more });
const home = (place: string, sources?: unknown) => ({ op: 'life-add', item: { type: 'home', place }, ...(sources === undefined ? {} : { sources }) });
const call = (changes: unknown[], more: Record<string, unknown> = {}) => ({ personId: 'gus', summary: 'What the register says', changes, ...more });

async function world(raw: any = fixtureRaw()) {
  const t = makeApp({ raw: { ...raw, actions: fixtureActions(), walls: fixtureWalls() }, extras: true });
  t.web.files.set(REGISTER, new TextEncoder().encode(PAGE));
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const token = async (c: Client) => (await c.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
  const [member, helper] = [await token(bea), await token(admin)];
  const tool = async (name: string, args: Record<string, unknown> = {}, as = member) => {
    const headers = { accept: 'application/json', authorization: `Bearer ${as}`, 'mcp-protocol-version': '2025-11-25' };
    const { result } = (await new Client(t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { csrf: false, origin: null, cookies: false, headers })).body;
    return { data: result.isError ? undefined : (result.structuredContent as any), refused: result.isError ? (result.structuredContent.refused as { code: string; argument?: string; message: string }) : undefined, text: result.content[0].text as string };
  };
  const rows = async () => Number((await t.db.query<any>('SELECT count(*) AS n FROM fh.suggestion'))[0].n);
  return { t, admin, bea, member, helper, tool, rows };
}
type World = Awaited<ReturnType<typeof world>>;
const reviewed = async (w: World, set: string) => (await w.admin.get(`/api/review/sets/${set}`)).body.items as any[];

/** For every tool that sends a finding: a call that is right but for its source. A new one has to be put here. */
const UNSOURCED: Record<string, Record<string, unknown>> = {
  update_person: call([home('Harwell')]),
  add_person: { name: 'Una Voss', relation: { personId: 'gus', relation: 'child' }, sources: [] },
  propose_journey: { journey: { title: 'To York', kind: 'migration', from: 'Leeds', to: 'York', people: [{ id: 'gus' }] }, summary: 'Gus moves to York', sources: [] },
  report_action: { id: 'act-retry-page', answers: ['x'], sources: [] },
  report_recheck: { id: 'abe', result: 'Nothing found', sources: [] },
  propose_story: { title: 'The mill', markdown: 'They sold the mill.', summary: 'They sell the mill', sources: [] },
  update_story: { slug: 'the-alders', summary: 'More', markdown: 'The Alders kept bees.\n\nThey sold the mill.' },
};

describe('no tool sends without a source', () => {
  it('every tool that writes says how what it sends is sourced', () => {
    for (const t of TOOLS.filter((x) => !x.readOnly)) {
      expect(t.sourced, `${t.name}: a new writing tool declares \`sourced\` (mcp/shared.ts)`).toBeDefined();
      if (t.sourced!.by === 'none') expect(t.sourced!.why.length, t.name).toBeGreaterThan(10);
      else expect(Object.keys(UNSOURCED), `${t.name}: say in UNSOURCED how it is called without one`).toContain(t.name);
    }
    for (const t of TOOLS.filter((x) => x.readOnly)) expect(t.sourced, t.name).toBeUndefined();
  });

  it('and is refused without one, by the core, whoever\'s assistant it is; nothing is stored', async () => {
    const w = await world();
    const { version } = (await w.tool('get_story', { slug: 'the-alders' })).data;
    const before = await w.rows();
    for (const lent of [false, true]) {
      if (lent) await lendRights(w.admin);
      for (const [name, args] of Object.entries(UNSOURCED)) {
        const { refused, text } = await w.tool(name, name === 'update_story' ? { ...args, version } : args, lent ? w.helper : w.member);
        expect(refused, `${name}: ${text}`).toMatchObject({ code: 'source_required', argument: expect.any(String) });
      }
    }
    // (the services the tools call say the same to whoever calls them as an assistant)
    const { suggestions, profileEdits } = w.t.app.deps;
    const user = await bearerOf(w.t, w.helper);
    for (const how of [{ via: 'mcp' as const }, { via: 'mcp' as const, asAdmin: true }]) {
      await expect(profileEdits.submit(user, 'gus', { op: home('Harwell') }, how)).rejects.toMatchObject({ code: 'source_required' });
      await expect(profileEdits.submitSet(user, 'gus', { summary: 'A home', sources: [{ kind: 'link', ...source() }], changes: [{ op: home('Harwell') }] }, how)).rejects.toMatchObject({ extra: { errors: [{ code: 'source_required' }] } });
      await expect(profileEdits.addPerson(user, { name: 'Una Voss' }, how)).rejects.toMatchObject({ code: 'source_required' });
    }
    await expect(suggestions.create(user, { kind: 'correction', personId: 'gus', summary: 'His trade' }, { via: 'mcp' })).rejects.toMatchObject({ code: 'source_required' });
    await expect(suggestions.create(user, { kind: 'correction', personId: 'gus', summary: 'His trade', sources: [{ title: 'Register', url: REGISTER }] }, { via: 'mcp' })).rejects.toMatchObject({ code: 'invalid_source' });
    expect(await w.rows()).toBe(before);
  });

  it('every kind of change of a page is one that needs a source or is known not to', () => {
    const needs = (op: string) => statesSomething({ op, fields: { born: { d: '1' } } } as unknown as ProfileOp);
    expect(Object.keys(OPS).filter((op) => !needs(op))).toEqual(['picture-add', 'picture-remove', 'portrait']);
    expect(statesSomething({ op: 'fields', fields: { about: 'I keep bees.' }, was: {} })).toBe(false);
    expect(statesSomething({ op: 'fields', fields: { about: 'I keep bees.', sex: 'F' }, was: {} })).toBe(true);
  });

  it('one source for the whole set is not enough: each piece points at its own; a removal too', async () => {
    const w = await world();
    const shared = [source({ ref: 'register' })];
    const { refused } = await w.tool('update_person', call([home('Harwell', [{ ref: 'register' }]), home('Tarrow'), { op: 'connection-remove', relation: 'partner', otherId: 'ivy', reason: 'Another couple.' }], { sources: shared }));
    expect(refused).toMatchObject({ code: 'invalid_set', argument: 'changes[1]' });
    expect(refused!.message).toMatch(/changes\[1\] \(source_required\): Say in `sources` of this very change[^\n]*\n- changes\[2\] \(source_required\): Say in `sources` which source shows that this is wrong/);
    const { data } = await w.tool('update_person', call([home('Harwell', [{ ref: 'register', says: 'He is of Harwell' }]), { op: 'connection-remove', relation: 'partner', otherId: 'ivy', reason: 'Another couple.', sources: [{ n: 1, says: 'It names no wife' }] }], { sources: shared }));
    expect(data.waiting).toBe(2);
    const items = await reviewed(w, data.set);
    expect(items.map((i) => i.sourceLines[0])).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Harwell register', says: 'He is of Harwell', read: 'image' }), expect.objectContaining({ n: 1, says: 'It names no wife' })]));
  });

  it('people who type on the site are asked for none of it, and cannot claim it', async () => {
    const w = await world();
    const forged = { kind: 'link', url: REGISTER, title: 'Register', says: 'x', read: 'record', check: { address: 'opened', quote: 'found' } };
    const sent = await w.bea.post('/api/people/gus/profile/changes', { op: home('Harwell'), sources: [forged] });
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    const { change } = (await w.t.db.query<any>('SELECT proposed FROM fh.suggestion WHERE id = $1', [sent.body.change.id]))[0].proposed;
    expect(change.sources).toEqual([{ kind: 'link', url: REGISTER, title: 'Register' }]);
    expect(change).not.toHaveProperty('cited');
    const other = await w.bea.post('/api/suggestions', { kind: 'correction', personId: 'gus', summary: 'His trade', sources: [forged] });
    expect((await w.t.db.query<any>('SELECT sources FROM fh.suggestion WHERE id = $1', [other.body.suggestion.id]))[0].sources).toEqual([{ title: 'Register', url: REGISTER }]);
    expect(w.t.web.asked).toEqual([]);
  });
});

describe('what counts as a source', () => {
  it('four kinds, and anything else is refused with what to send', async () => {
    const w = await world();
    const { url: _url, ...bare } = source();
    for (const [sent, why] of [
      ['a register', 'must be a list'], [['a register'], 'a source is an object. A source is one of'], [[{}], 'A source is one of'], [[bare], 'say where it is: "url"'],
      [[source({ citation: 'p. 3' })], 'not both'], [[source({ says: undefined })], 'add "says"'], [[source({ read: undefined })], 'add "read", how you read it: "record"'], [[source({ read: 'heard' })], 'add "read"'],
      [[source({ url: 'ftp://example.org/x' })], 'http(s)'], [[{ n: 999 }], 'Source 999 is not in the record'], [[{ n: 1, title: 'x' }], 'a source of the record has no "title"'],
      [[{ ref: 'deed' }], 'no source of the call has the ref "deed"'], [[{ told: 'x', by: 'Ned' }], 'has no "by"'], [[{ ...bare, file: 'scans[0]' }], 'there is no scans[0]'],
    ] as const) {
      const { refused, text } = await w.tool('update_person', call([home('Harwell', sent)]));
      expect(refused, `${JSON.stringify(sent)}: ${text}`).toMatchObject({ code: 'invalid_source', argument: 'changes[0]' });
      expect(text).toContain(why);
    }
    expect(await w.rows()).toBe(0);
    const { url: _u, ...held } = source({ citation: 'Tarrow County Archive, C/4', read: 'record' });
    for (const [i, ok] of [[source()], [held], [{ n: 1 }], [{ ...bare, file: 'His certificate, which Bea keeps' }], [{ told: 'He lived there when I was small.' }]].entries()) expect((await w.tool('update_person', call([home(`Village ${i}`, ok)]))).text).toContain('"waiting":1');
  });

  it('a scan that comes with a record is its source; one a report names has to be there', async () => {
    const w = await world();
    const { url: _url, ...bare } = source();
    const { refused } = await w.tool('report_action', { id: 'act-retry-page', answers: ['x'], sources: [{ ...bare, file: 'scans[2]' }] });
    expect(refused).toMatchObject({ code: 'invalid_source' });
    const { data, text } = await w.tool('report_action', { id: 'act-retry-page', answers: ['x'], sources: [{ ...bare, file: 'The letter, which Bea has' }] });
    expect(data, text).toMatchObject({ status: 'pending' });
    expect((await w.t.db.query<any>('SELECT sources FROM fh.suggestion WHERE id = $1', [data.id]))[0].sources).toMatchObject([{ citation: "A file of the family member's: The letter, which Bea has", file: true, read: 'image' }]);
  });

  it('what the member knows is recorded as their word, with the day, and shown as that; of someone before their time only as tradition', async () => {
    const w = await world();
    const { data } = await w.tool('update_person', call([home('Harwell', [{ told: 'We visited him there every summer.' }])]));
    const [item] = await reviewed(w, data.set);
    expect(item).toMatchObject({ unverified: true, cited: { ceiling: 'probable' }, sourceLines: [{ title: expect.stringMatching(/^Told by Bea Alder, \d{1,2} \w+ \d{4}$/), citation: 'We visited him there every summer.', told: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) }] });
    await w.admin.post('/api/admin/review/decisions', { decisions: [{ id: item.id, decision: 'keep' }] });
    expect((await w.t.db.query<any>("SELECT title, kind, checked FROM fh.source WHERE number > 100000"))).toEqual([{ title: expect.stringMatching(/^Family statement by Bea Alder/), kind: 'family-statement', checked: 'statement' }]);

    // Abe died in 1930, and Bea was born in 1975
    const abe = (told: Record<string, unknown>) => w.tool('update_person', call([home('Tarrow', [told])], { personId: 'abe' }));
    const { refused } = await abe({ told: 'He lived there.' });
    expect(refused).toMatchObject({ code: 'told_before_their_time' });
    expect(refused!.message).toMatch(/Abe Alder died before the family member was born.*"tradition": true/s);
    const told = await abe({ told: 'He lived there.', tradition: true });
    expect(told.data.warnings).toMatchObject([{ at: 'changes[0]', code: 'weak_source' }]);
    const [line] = await reviewed(w, told.data.set);
    expect(line.sourceLines[0]).toMatchObject({ title: expect.stringMatching(/^Family tradition, told by Bea Alder/), tradition: true });
    await w.admin.post('/api/admin/review/decisions', { decisions: [{ id: line.id, decision: 'keep' }] });
    expect(await w.t.db.query<any>("SELECT grade FROM fh.event WHERE person_id = 'abe' AND place_text = 'Tarrow'")).toEqual([{ grade: 'lead' }]);

    // a journey, a record and a report hold to it as well
    const journey = { journey: { title: 'To York', kind: 'migration', from: 'Leeds', to: 'York', people: [{ id: 'abe' }] }, summary: 'Abe moves to York', sources: [{ told: 'He walked.' }] };
    expect((await w.tool('propose_journey', journey)).refused).toMatchObject({ code: 'told_before_their_time' });
    expect((await w.tool('update_person', call([], { personId: 'abe', records: [{ type: 'occupation', title: 'Wheelwright', sources: [{ told: 'He ground corn.' }] }] }))).refused).toMatchObject({ code: 'told_before_their_time', argument: 'records[0]' });
    const kept = (await w.tool('propose_journey', { ...journey, sources: [{ told: 'He walked.', tradition: true }] })).data;
    await w.admin.post(`/api/admin/suggestions/${kept.id}/decision`, { decision: 'approve' });
    expect(await w.t.db.query<any>("SELECT kind, says, checked FROM fh.source WHERE title LIKE 'Family tradition, told by Bea Alder%'")).toEqual([{ kind: 'family-statement', says: 'He walked.', checked: 'statement' }]);
  });

  it('the same source is one, however it is spelt and wherever it is sent', async () => {
    const w = await world();
    const { data } = await w.tool('update_person', call([home('Harwell', [source({ ref: undefined })]), home('Tarrow', [source({ url: `${REGISTER}#entry-4`, title: 'The register at Harwell' })]), home('Dunmere', [source({ url: 'https://example.org/register/' })])]));
    for (const i of await reviewed(w, data.set)) await w.admin.post('/api/admin/review/decisions', { decisions: [{ id: i.id, decision: 'keep' }] });
    // (the third is source 1 of the record)
    expect(await w.t.db.query<any>('SELECT url, read_as, says FROM fh.source WHERE number > 100000')).toEqual([{ url: REGISTER, read_as: 'image', says: 'His baptism, with the day he was born' }]);
    expect((await w.t.db.query<any>("SELECT source_id, note FROM fh.citation WHERE event_id IN (SELECT id FROM fh.event WHERE person_id = 'gus' AND place_text IN ('Harwell', 'Tarrow', 'Dunmere')) ORDER BY source_id")).map((c) => c.note)).toEqual(Array(3).fill('His baptism, with the day he was born'));
  });
});

describe('what is seen at the address', () => {
  it('finds a quotation whatever its spaces, case and quotation marks, across cells and over what it leaves out', () => {
    const text = 'Baptisms\n\n4 May 1950 | Gus, son of Ned Alder\n\nHe was “the last of the bee-keepers”, they said.';
    for (const q of ['gus, son of  NED alder', '4 May 1950 Gus, son', '"the last of the bee–keepers"', "“Baptisms … Ned Alder”", 'He was "the last […] they said']) expect(quoteFound(text, q), q).toBe(true);
    for (const q of ['Gus, son of Tom Alder', 'Ned Alder … Baptisms', '…', '']) expect(quoteFound(text, q), q).toBe(false);
  });

  it('a wrong quotation warns the assistant and the reviewer, and refuses nothing', async () => {
    const w = await world();
    const { data } = await w.tool('update_person', call([home('Harwell', [source({ quote: 'Gus, son of Tom Alder' })]), home('Tarrow', [source({ quote: 'gus, son of ned alder' })]), home('Dunmere', [source({ url: 'https://example.org/closed', title: 'Closed' })])]));
    expect(data.waiting).toBe(3);
    expect(data.warnings.map((x: any) => [x.at, x.code])).toEqual([['changes[0]', 'quote_not_found'], ['changes[2]', 'address_not_checked']]);
    expect(data.warnings[0].message).toContain('Compare it word for word');
    const checks = Object.fromEntries((await reviewed(w, data.set)).map((i) => [i.after.place, i.sourceLines[0].check]));
    expect(checks).toEqual({ Harwell: { address: 'opened', quote: 'not-found' }, Tarrow: { address: 'opened', quote: 'found' }, Dunmere: { address: 'not-checked', why: 'not-found' } });
    // one page is asked for once, and the change log has the site alone
    expect([...w.t.web.asked].sort()).toEqual(['https://example.org/closed', REGISTER]);
    const notes = await w.t.db.query<any>("SELECT row_id, detail FROM fh.change_log WHERE action = 'web-file-fetched' ORDER BY at, id");
    expect(notes.map((n) => [n.row_id, n.detail.outcome]).sort()).toEqual([['example.org', 'fetch_status'], ['example.org', 'fetched']]);
  });

  it('a dry run, the call after it and a retry ask once; past the allowance nothing is asked and the source stands', async () => {
    const w = await world();
    const body = call([home('Harwell', [source({ quote: 'Gus, son of Ned' })])]);
    await w.tool('update_person', { ...body, dry_run: true });
    await w.tool('update_person', body);
    expect(w.t.web.asked).toEqual([REGISTER]);
    const many = (from: number, n: number) => call(Array.from({ length: n }, (_x, i) => home(`Village ${from + i}`, [source({ url: `https://example.org/p/${from + i}` })])));
    const { data } = await w.tool('update_person', many(0, CHECKS_PER_CALL + 1));
    expect(data.warnings.filter((x: any) => x.message.includes('allowance'))).toHaveLength(1);
    for (let i = 1; i < 4; i++) await w.tool('update_person', many(i * 100, CHECKS_PER_CALL));
    expect(w.t.web.asked).toHaveLength(30);
  });

  it('does not ask for an address that names somebody living', async () => {
    const w = await world();
    const snap = await w.t.app.deps.tree.get();
    for (const u of ['https://example.org/people/tom-alder', 'https://example.org/find?q=Alder%2C%20Tom', 'https://example.org/?n=Ana+B%C5%99ezina']) expect(namesLiving(snap, u), u).toBe(true);
    for (const u of [REGISTER, 'https://example.org/people/gus-alder', 'https://example.org/alder']) expect(namesLiving(snap, u), u).toBe(false);
    const { data } = await w.tool('update_person', call([home('Harwell', [source({ url: 'https://example.org/people/tom-alder' })])]));
    expect(data.warnings).toMatchObject([{ code: 'address_not_checked', message: expect.stringContaining('names somebody living') }]);
    expect(w.t.web.asked).toEqual([]);
  });
});

describe('how much a source carries', () => {
  it('a tree or a tradition is a lead, an index or an encyclopaedia probable; the best of several counts', async () => {
    const w = await world();
    const link = (url: string, read = 'record') => ({ kind: 'link' as const, title: 'x', url, says: 'x', read: read as 'record' });
    const at = (...refs: Parameters<typeof ceilingOf>[1]) => ceilingOf(w.t.db, refs);
    for (const u of ['https://www.geni.com/people/x/1', 'https://www.wikitree.com/wiki/Alder-1', 'https://www.familysearch.org/tree/person/details/X', 'https://www.familysearch.org/en/tree/person/X', 'https://www.ancestry.com/family-tree/person/1', 'https://www.ancestry.co.uk/genealogy/records/x']) expect(await at(link(u)), u).toBe('lead');
    for (const u of ['https://en.wikipedia.org/wiki/Harwell', 'https://www.britannica.com/place/x']) expect(await at(link(u)), u).toBe('probable');
    // (the records on those sites are records)
    for (const u of [REGISTER, 'https://www.familysearch.org/ark:/61903/1:1:X', 'https://www.ancestry.com/discoveryui-content/view/1:1', 'https://notgeni.com/x']) expect(await at(link(u)), u).toBeNull();
    expect(await at(link(REGISTER, 'index'))).toBe('probable');
    expect(await at({ kind: 'self', note: 'x', tradition: true }, link('https://en.wikipedia.org/wiki/x'))).toBe('probable');
    expect(await at({ kind: 'self', note: 'x' }, { kind: 'existing', n: 1 })).toBeNull();
    expect([heldTo('confirmed', 'probable'), heldTo('probable', 'lead'), heldTo('lead', 'probable'), heldTo('confirmed', null), heldTo(undefined, 'lead')]).toEqual(['probable', 'lead', 'lead', 'confirmed', undefined]);
    for (const s of WEAK_SITES) expect(s.what).toBeTruthy();
  });

  it('a record said to be confirmed on an index alone is taken as probable, and said so', async () => {
    const w = await world();
    const office = { type: 'milestone', kind: 'office', title: 'Parish clerk', date: '1970', grade: 'confirmed' };
    const { data } = await w.tool('update_person', call([], { records: [{ ...office, sources: [source({ read: 'index' })] }, { ...office, title: 'Reeve', sources: [source()] }] }));
    expect(data.warnings).toMatchObject([{ at: 'records[0]', code: 'weak_source', message: expect.stringContaining('“probable” at the most') }]);
    const stored = await w.t.db.query<any>("SELECT proposed FROM fh.suggestion WHERE kind = 'fact' ORDER BY batch_seq");
    expect(stored.map((r) => [r.proposed.fact.grade, r.proposed.cited])).toEqual([['probable', { ceiling: 'probable' }], ['confirmed', undefined]]);
  });
});

describe('what the record has already', () => {
  const cited = async () => {
    const w = await world();
    await w.bea.post('/api/people/gus/profile/changes', { op: { op: 'fields', fields: { born: { d: '4 May 1950' } }, was: { born: { d: '3 May 1950' } } }, sources: [{ kind: 'existing', n: 2 }] });
    const id = (await w.t.db.query<any>('SELECT id FROM fh.suggestion'))[0].id;
    expect((await w.admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve' })).status).toBe(200);
    return w;
  };
  it('a statement with a source is only replaced with a reason, and stays beside the new one', async () => {
    const w = await cited();
    const born = (d: string, more = {}) => call([{ op: 'fields', fields: { born: { d } }, sources: [source()], ...more }]);
    const { refused } = await w.tool('update_person', born('9 Jun 1951'));
    expect(refused).toMatchObject({ code: 'why_needed', argument: 'changes[0]' });
    expect(refused!.message).toMatch(/Born \(date\): the record has “4 May 1950”, on source 2 \(Census return\)\. Say in `note`/);
    // (more exact is not another date)
    expect(refines('about 1850', '3 May 1850') && refines('Leeds', 'Leeds, England') && !refines('1850', '1851')).toBe(true);
    const { data } = await w.tool('update_person', born('9 Jun 1951', { note: 'The register is of the day itself.' }));
    expect(data.warnings).toMatchObject([{ code: 'replaces_sourced', message: expect.stringContaining('kept beside the new one as a rival') }]);
    const [item] = await reviewed(w, data.set);
    expect(item.cited.replaces).toEqual([{ what: 'Born (date)', has: '4 May 1950', sources: [2], rival: true }]);
    await w.admin.post('/api/admin/review/decisions', { decisions: [{ id: item.id, decision: 'keep' }] });
    expect(await w.t.db.query<any>("SELECT field, value_text, preferred_text, source_id FROM fh.alternate_fact WHERE subject_id = 'gus'")).toEqual([{ field: 'birth_date', value_text: '4 May 1950', preferred_text: '9 Jun 1951', source_id: 's2' }]);
  });

  it('somebody of the same name has to be looked at, by id, before another is added; a year far off is no obstacle', async () => {
    const w = await world();
    const bea = (more: Record<string, unknown> = {}) => ({ name: 'Bea Alder', born: '1978', relation: { personId: 'gus', relation: 'child' }, sources: [source()], ...more });
    const { data } = await w.tool('add_person', bea());
    expect(data).toMatchObject({ added: false, sent: false, code: 'namesake_exists', candidates: [{ id: 'bea', name: 'Bea Alder', born: { d: expect.stringContaining('1975') } }] });
    expect((await w.tool('add_person', bea({ allowDuplicate: true }))).refused).toMatchObject({ code: 'invalid_argument' });
    expect((await w.tool('add_person', bea({ notTheSameAs: ['ned'] }))).data.sent).toBe(false);
    expect((await w.tool('add_person', bea({ notTheSameAs: ['bea'] }))).data).toMatchObject({ added: false, id: expect.any(String) });
    expect((await w.tool('add_person', bea({ born: '1830', name: 'Eve Alder', relation: { personId: 'abe', relation: 'sibling' }, dry_run: true }))).text).not.toContain('unusual_dates');
    const kin = { op: 'connection-add', relation: 'child', kind: 'birth', other: { newPerson: { name: 'Bea Alder' } }, sources: [source()] };
    expect((await w.tool('update_person', call([kin]))).refused).toMatchObject({ code: 'namesake_exists' });
    expect((await w.tool('update_person', call([{ ...kin, notTheSameAs: ['bea'] }]))).data).toMatchObject({ waiting: 1 });
  });

  it('what was declined is said with the reviewer\'s reason, in the list and when the same is sent again', async () => {
    const w = await world();
    const { data } = await w.tool('update_person', call([home('Harwell', [source()])]));
    await w.admin.post('/api/admin/review/decisions', { decisions: [{ id: data.changes[0].id, decision: 'decline', note: 'That is another Gus.' }] });
    expect((await w.tool('list_my_suggestions')).data.sets[0].pieces).toEqual([expect.objectContaining({ outcome: 'declined', note: 'That is another Gus.' })]);
    const again = await w.tool('update_person', call([home('Harwell', [source()])], { dry_run: true }));
    expect(again.data.warnings).toMatchObject([{ at: 'changes[0]', code: 'declined_before', message: expect.stringContaining('That is another Gus.') }]);
  });
});

describe('texts', () => {
  it('an addition without any mark is refused; a passage without one is named', async () => {
    const w = await world();
    const story = (markdown: string) => ({ title: 'The mill', summary: 'It is sold', markdown, sources: [source({ ref: 'reg' })] });
    expect((await w.tool('propose_story', story('They sold the mill.'))).refused).toMatchObject({ code: 'source_required' });
    const { data } = await w.tool('propose_story', story('They sold the mill.[^reg]\n\nIt burned in the spring.'));
    expect(data.warnings.map((x: any) => x.code)).toEqual(['uncited_passage']);
    expect(data.warnings[0].message).toContain('“It burned in the spring.…”');
    expect((await w.tool('update_person', call([{ op: 'fields', fields: { narrative: 'He kept bees.' }, sources: [source()] }]))).refused).toMatchObject({ code: 'source_required' });
    expect((await w.tool('update_person', call([{ op: 'fields', fields: { narrative: 'He kept bees.[^2]' }, note: 'Shorter', sources: [{ n: 2 }] }]))).data).toMatchObject({ waiting: 1 });
    const bare = (a: string, b: string) => uncitedIn(documentDiff(a, b).blocks);
    expect(bare('One.[^1]\n\nTwo.', 'One, again.[^1]\n\nTwo.\n\n## Three')).toEqual({ added: 0, bare: [] });
    expect(bare('One.[^1]', 'One.[^1]\n\nTwo.')).toEqual({ added: 1, bare: ['Two.'] });
  });
});

describe('dry runs and calls sent twice', () => {
  it('every tool that sends a finding can be tried first: the same answer, nothing stored, no allowance used', async () => {
    const w = await world();
    const { version } = (await w.tool('get_story', { slug: 'the-alders' })).data;
    const given: Record<string, Record<string, unknown>> = {
      ...Object.fromEntries(Object.entries(UNSOURCED).map(([k, a]) => [k, { ...a, sources: [source({ ref: undefined })] }])),
      update_person: call([home('Harwell', [source()])]),
      propose_story: { ...UNSOURCED.propose_story, markdown: 'They sold the mill.[^reg]', sources: [source({ ref: 'reg' })] },
      update_story: { ...UNSOURCED.update_story, version, markdown: 'The Alders kept bees.\n\nThey sold the mill.[^reg]', sources: [source({ ref: 'reg' })] },
    };
    for (const [name, args] of Object.entries(given)) {
      for (let i = 0; i < 25; i++) if (i === 0 || name === 'add_person') expect((await w.tool(name, { ...args, dry_run: true })).data, name).toMatchObject({ dryRun: true, message: expect.stringContaining('Nothing was sent') });
      expect(await w.rows(), name).toBe(0);
    }
    expect((await w.tool('get_action', { id: 'act-retry-page' })).data.status).toBe('open');
    for (const [name, args] of Object.entries(given)) expect((await w.tool(name, args)).refused, name).toBeUndefined();
    expect(await w.rows()).toBe(Object.keys(given).length);
  });

  it('a call sent twice with one request_id is one change; a refused one may be corrected under the same', async () => {
    const w = await world();
    const body = call([home('Harwell', [source()])], { request_id: 'homes-1' });
    expect((await w.tool('update_person', { ...body, changes: [home('Harwell')] })).refused).toMatchObject({ code: 'source_required' });
    const first = (await w.tool('update_person', body)).data;
    const again = (await w.tool('update_person', body)).data;
    expect(again).toMatchObject({ alreadySent: true, set: first.set });
    expect(await w.rows()).toBe(1);
    expect((await w.tool('update_person', { ...body, summary: 'Something else' })).refused).toMatchObject({ code: 'request_id_used', argument: 'request_id' });
    // nothing of what was written is kept with it
    const [sk] = (await w.t.kv.query(`ONCE#${(await bearerOf(w.t, w.member)).sub}`)) as any[];
    expect(JSON.stringify(sk)).not.toMatch(/Harwell|homes-1|register/);
    w.t.advance(25 * 3_600_000);
    expect((await w.tool('update_person', { ...body, changes: [home('Tarrow', [source()])] })).data).not.toHaveProperty('alreadySent');
  });

  it('one that broke off is not repeated by itself', async () => {
    const w = await world();
    const { create } = w.t.app.deps.suggestions;
    w.t.app.deps.suggestions.create = () => Promise.reject(new Error('gone'));
    const pitch = { pitch: 'The bees left on the day the mill was sold.', why: 'Two families quarrel over a swarm.', request_id: 'p' };
    await expect(w.tool('pitch_story', pitch)).rejects.toThrow();
    w.t.app.deps.suggestions.create = create;
    expect((await w.tool('pitch_story', pitch)).refused).toMatchObject({ code: 'in_progress' });
    w.t.advance(61_000);
    expect((await w.tool('pitch_story', pitch)).refused).toMatchObject({ code: 'outcome_unknown', message: expect.stringContaining('list_my_suggestions') });
  });

  it('a limit says which, how much, and when there is room again', async () => {
    const w = await world();
    for (let i = 0; i < 10; i++) await w.tool('update_person', call([home(`Village ${i}`, [{ n: 1 }])]));
    expect((await w.tool('update_person', call([home('Tarrow', [{ n: 1 }])]))).refused).toMatchObject({ code: 'too_many_sets', message: expect.stringMatching(/The limit: 30 sets a day, 10 of them waiting at once\. There is room again when/) });
    let last;
    for (let i = 0; i < 21; i++) last = await w.tool('add_person', { name: `Una Voss ${'abcdefghijklmnopqrstuvwxyz'[i]}`, relation: { personId: 'gus', relation: 'child' }, sources: [{ n: 1 }] });
    expect(last!.refused?.code).toMatch(/^too_many/);
  });
});

describe('the house rules', () => {
  it('are short, and say what the owner wants of a source, a place and a living person', async () => {
    const w = await world();
    const { data } = await w.tool('get_guidelines');
    expect(data).toEqual(GUIDELINES);
    const words = Object.values(GUIDELINES).flat().join(' ');
    expect(words.split(/\s+/).length).toBeLessThan(500);
    for (const phrase of ['"told"', '"Washington, D.C."', 'never fill it in yourself', '00:00 UTC', 'dry_run', 'request_id']) expect(words).toContain(phrase);
  });
});
