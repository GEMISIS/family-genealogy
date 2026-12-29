/**
 * Updating a person through an assistant: reading the page as pieces, sending a set of changes and structured
 * records, what waits and what applies at once, what is refused and how that is said, adding someone new, and
 * what became of it all. The invented test family.
 */
import { describe, expect, it } from 'vitest';
import { TOOLS } from '../src/mcp/tools';
import type { TestApp } from './fixtures';
import { Client, ORIGIN, fixtureRaw, fixtureService, goodSources, inviteFor, lendRights, makeApp, signInAdmin, signUpRelative, asAssistant } from './fixtures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const structured = () => ({
  organizations: [],
  occupations: [{ person_id: 'gus', title: 'Beekeeper', place: 'Leeds, England', from: '1970', from_year: 1970, grade: 'confirmed', src: [2] }],
  milestones: [],
  service: [],
  enslaved: [],
  associations: [],
  alternate_facts: [],
  names: [],
});
const journeys = () => ({
  sources: [],
  journeys: [{ id: 'alder-crossing', title: 'The Alders cross', kind: 'emigration', from: { place: 'Liverpool, England', cc: 'GB', rg: 'ENG' }, to: { place: 'Philadelphia, Pennsylvania', cc: 'US', rg: 'PA' }, depart: '1 Mar 1885', arrive: '20 Mar 1885', means: 'ship', vessel: 'SS Marlow', grade: 'probable', people: [{ id: 'abe' }, { id: 'gus' }], src: [1] }],
});
const raw = () => ({ ...fixtureRaw(), service: fixtureService(), journeys: journeys(), structured: structured() }) as any;

async function world(given = raw()) {
  const t = makeApp({ raw: given, extras: true });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const token = async (c: Client) => (await c.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
  const w = { t, admin, bea, member: await token(bea), helper: await token(admin) };
  return { ...w, switchOn: () => lendRights(admin) };
}
type World = Awaited<ReturnType<typeof world>>;

async function tool(w: { t: TestApp }, token: string, name: string, args: Record<string, unknown> = {}): Promise<{ data: any; isError: boolean; text: string }> {
  const headers = { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' };
  const r = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, args) } }, { csrf: false, origin: null, cookies: false, headers });
  const result = r.body.result;
  expect(result, JSON.stringify(r.body).slice(0, 300)).toBeDefined();
  return result.isError ? { data: undefined, isError: true, text: result.content[0].text } : { data: result.structuredContent, isError: false, text: result.content[0].text };
}

const url = (id: string) => `${ORIGIN}/people/${id}`;
const home = (place: string) => ({ op: 'life-add', item: { type: 'home', place } });
const born = (d: string) => ({ op: 'fields', fields: { born: { d } } });
const send = (changes: unknown[], extra: Record<string, unknown> = {}) => ({ personId: 'gus', summary: 'What the register says', sources: goodSources, changes, ...extra });
const stored = async (w: World) => ({ rows: Number((await w.t.db.query<any>('SELECT count(*) AS n FROM fh.suggestion'))[0].n), sets: Number((await w.t.db.query<any>('SELECT count(*) AS n FROM fh.change_set'))[0].n) });
const page = async (w: World, id = 'gus') => (await w.admin.get(`/api/people/${id}`)).body.person;
const outcomes = (data: any): [number, string][] => data.changes.map((c: any) => [c.change, c.outcome]);

describe('get_person_for_update', () => {
  it('gives the pieces with ids, values, sources and what a change does for this caller', async () => {
    const w = await world();
    const { data, text } = await tool(w, w.member, 'get_person_for_update', { id: 'gus' });
    expect(text.length).toBeLessThan(15_000);
    expect(data).toMatchObject({
      person: { id: 'gus', name: 'Gus Alder', url: url('gus') },
      canUpdate: true,
      actingAs: 'family member',
      whatHappens: { change: 'waits for an administrator', add: 'waits for an administrator', remove: 'waits for an administrator' },
      fields: { born: { value: { d: '3 May 1950', p: 'Leeds, England' }, uncited: true } },
      narrative: { value: expect.stringContaining('Gus kept **bees**') },
      journeys: [{ id: 'alder-crossing', vessel: 'SS Marlow', src: [1] }],
      pictures: [{ mediaId: 'm-gus' }],
      sources: { 2: 'Census return' },
    });
    expect(data.empty).toEqual(expect.arrayContaining(['buried', 'evidence']));
    // an administrator's judgement is not offered to a member, nor somebody else's own words
    expect(data.empty).not.toContain('about');
    expect(data.fields).not.toHaveProperty('status');
    const work = data.life.find((l: any) => l.type === 'work');
    expect(work).toMatchObject({ id: expect.stringMatching(/^occ-/), title: 'Beekeeper', date: '1970', src: [2] });
    expect(data.family.find((f: any) => f.otherId === 'ivy')).toMatchObject({ relation: 'partner', name: 'Ivy Alder', kind: 'marriage' });
    expect(data).not.toHaveProperty('waitingChanges');
    expect((await tool(w, w.member, 'get_person', { id: 'gus' })).data.research.next).toContain('get_person_for_update');
  });

  it('shows what is waiting, a closed branch, and what an administrator\'s assistant would do', async () => {
    const w = await world();
    await tool(w, w.member, 'update_person', send([born('4 May 1950')]));
    const mine = (await tool(w, w.member, 'get_person_for_update', { id: 'gus' })).data;
    expect(mine.waitingChanges).toEqual([expect.objectContaining({ change: 'Born: 4 May 1950', from: 'you (this family member)', waitsFor: 'an administrator', set: expect.stringMatching(/^set-/) })]);
    expect(mine.fields.born.waiting).toEqual([mine.waitingChanges[0].id]);
    // someone else's waiting change is not a member's to know of
    expect((await tool(w, w.helper, 'get_person_for_update', { id: 'gus' })).data).not.toHaveProperty('waitingChanges');
    const hal = (await tool(w, w.member, 'get_person_for_update', { id: 'hal' })).data;
    expect(hal).toMatchObject({ canUpdate: false, why: expect.stringContaining('No one in this branch') });
    await w.switchOn();
    const admin = (await tool(w, w.helper, 'get_person_for_update', { id: 'gus' })).data;
    expect(admin).toMatchObject({ actingAs: 'administrator', whatHappens: { change: 'applied at once', add: 'applied at once', remove: 'waits for an administrator on the site' }, fields: { status: expect.anything() } });
    expect(admin.waitingChanges).toEqual([expect.objectContaining({ from: 'Bea Alder' })]);
  });

  it('keeps a long page to size, never passes off a shortened story as the story, and gives parts in full', async () => {
    const given = raw();
    const gus = given.people.find((p: any) => p.id === 'gus');
    gus.bio = Array.from({ length: 6 }, (_x, i) => `Paragraph ${i}. ${'Gus walked the orchard rows again. '.repeat(60)}`);
    gus.timeline = Array.from({ length: 120 }, (_x, i) => ({ d: String(1950 + (i % 60)), t: `Line ${i} of a long life, with some words to it, and then some more words to fill it`, s: [1] }));
    const w = await world(given);
    const { data, text } = await tool(w, w.member, 'get_person_for_update', { id: 'gus' });
    expect(text.length).toBeLessThan(15_500);
    expect(data.note).toContain('shortened');
    expect(data.narrative).not.toHaveProperty('value');
    expect(data.narrative.characters).toBeGreaterThan(12_000);
    const story = (await tool(w, w.member, 'get_person_for_update', { id: 'gus', sections: ['story'], full: true })).data;
    expect(story.narrative.value).toHaveLength(data.narrative.characters);
    expect(story).not.toHaveProperty('life');
    expect((await tool(w, w.member, 'get_person_for_update', { id: 'gus', sections: ['life'], full: true })).data.life.length).toBeGreaterThanOrEqual(120);
    expect((await tool(w, w.member, 'get_person_for_update', { id: 'gus', sections: ['secrets'] })).text).toContain('"sections" must be a list from: fields');
  });
});

describe('update_person', () => {
  it('a member\'s set waits, whole, and nothing on the page has changed', async () => {
    const w = await world();
    const before = await page(w);
    const work = (await tool(w, w.member, 'get_person_for_update', { id: 'gus', sections: ['life'] })).data.life.find((l: any) => l.type === 'work');
    const { data } = await tool(w, w.member, 'update_person', send([
      { op: 'fields', fields: { born: { d: '4 May 1950' }, buried: { p: 'York, England' } } },
      { op: 'life-edit', id: work.id, item: { end: '1999' }, note: 'The last licence' },
      { op: 'connection-remove', relation: 'partner', otherId: 'ivy', reason: 'Another couple.' },
      { op: 'journey-edit', id: 'alder-crossing', journey: { vessel: 'SS Rowan' } },
      { op: 'connection-add', relation: 'child', kind: 'birth', other: { newPerson: { name: 'Juno Alder', born: '1981' } } },
      { op: 'name-add', name: { kind: 'nickname', full: 'Gussie Alder' } },
      { op: 'picture-edit', mediaId: 'm-gus', picture: { date: 'about 1990' } },
    ]));
    expect(data).toMatchObject({ set: expect.stringMatching(/^set-/), person: { id: 'gus' }, applied: 0, waiting: 8, reviewAt: url('gus') });
    expect(data).not.toHaveProperty('actingAs');
    expect(data.message).toContain('Nothing on the page has changed yet');
    expect(outcomes(data)).toEqual([0, 0, 1, 2, 3, 4, 5, 6].map((i) => [i, 'waits for an administrator']));
    expect(await page(w)).toEqual(before);
    // an administrator reviews it on the site as one set; an edit sent with one key keeps the rest of the line
    const review = (await w.admin.get(`/api/review/sets/${data.set}`)).body;
    expect(review.set).toMatchObject({ summary: 'What the register says', via: 'mcp', counts: { waiting: 8 } });
    const line = review.items.find((i: any) => i.key === `life:${work.id}`);
    expect(line.after).toMatchObject({ title: 'Beekeeper', date: '1970', place: 'Leeds, England', end: '1999' });
    expect(line.sourceLines).toMatchObject(goodSources);
  });

  it('asks the person themselves where the site would', async () => {
    const w = await world();
    const lee = await signUpRelative(w.t, await inviteFor(w.t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
    await lee.patch('/api/me', { researchConsent: true });
    const { data } = await tool(w, w.member, 'update_person', send([home('Harwell')], { personId: 'lee' }));
    expect(outcomes(data)).toEqual([[0, 'waits for the person it is about']]);
    expect((await lee.get('/api/me/approvals')).body.waiting).toHaveLength(1);
  });

  it('a dry run says what would happen and writes nothing', async () => {
    const w = await world();
    const before = await stored(w);
    const body = send([born('4 May 1950'), { op: 'connection-remove', relation: 'partner', otherId: 'ivy', reason: 'Another couple.' }], { records: [{ type: 'milestone', kind: 'office', title: 'Parish clerk' }], dry_run: true });
    const member = (await tool(w, w.member, 'update_person', body)).data;
    expect(member).toMatchObject({ dryRun: true, applied: 0, waiting: 3, changes: [{ what: 'Born: 4 May 1950', outcome: 'waits for an administrator' }, { outcome: 'waits for an administrator' }] });
    expect(member).not.toHaveProperty('set');
    expect(JSON.stringify(member)).not.toContain('"id":""');
    await w.switchOn();
    const page0 = await page(w);
    const admin = (await tool(w, w.helper, 'update_person', body)).data;
    expect(admin).toMatchObject({ dryRun: true, applied: 2, waiting: 1, records: [{ outcome: 'applied at once' }] });
    expect(admin.changes[1].outcome).toContain('takes something out of the record');
    expect(await stored(w)).toEqual(before);
    expect(await page(w)).toEqual(page0);
    // nor does it use up the day's sets
    for (let i = 0; i < 31; i++) await tool(w, w.member, 'update_person', body);
    expect((await tool(w, w.member, 'update_person', { ...body, dry_run: false })).isError).toBe(false);
    // what would be refused is refused
    expect((await tool(w, w.member, 'update_person', send([{ op: 'fields', fields: { living: false } }], { dry_run: true }))).text).toContain('nothing_changes');
  });

  it('refuses all of it when anything is wrong, with every fault by its place and how to put it right', async () => {
    const w = await world();
    const before = await stored(w);
    const { isError, text } = await tool(w, w.member, 'update_person', send([
      { op: 'fields', fields: { shoeSize: 9 } },
      home('Harwell'),
      { op: 'fields', fields: { living: false } },
      { op: 'picture-add', uploadId: 'x' },
      { op: 'paragraph-add', text: 'x' },
      { op: 'life-add', item: { type: 'home', from: 1900 } },
      { op: 'life-edit', id: 'no-such-line', item: { type: 'work', title: 'Wheelwright' } },
      { op: 'connection-remove', relation: 'partner', otherId: 'ivy' },
      { op: 'connection-add', relation: 'child', other: { newPerson: { name: 'Bea Alder' } } },
      { op: 'fields', fields: { status: 'confirmed' } },
      { op: 'life-add', item: { type: 'work', title: 'Wheelwright' }, sources: [{ n: 999 }] },
      { op: 'teleport' },
    ], { records: [{ type: 'milestone', kind: 'office', title: 'Clerk', person: 'sam' }, { type: 'service', conflict: 'the-hill' }, { type: 'occupation', titel: 'Wheelwright' }, { type: 'occupation', id: 'occ-1', title: 'Wheelwright' }] }));
    expect(isError).toBe(true);
    expect(text).toContain('Refused (invalid_set): nothing was sent, because 15 entries');
    const line = (at: string) => text.split('\n').find((l) => l.startsWith(`- ${at} `)) ?? '';
    expect(line('changes[0]')).toContain('"shoeSize" is not a field of the page');
    expect(line('changes[1]')).toBe('');
    expect(line('changes[2]')).toMatch(/nothing_changes.*Fix: Leave this change out/);
    expect(line('changes[3]')).toContain('"picture-add" has no "uploadId". It takes: url, caption, page, credit');
    expect(line('changes[4]')).toContain('narrative');
    expect(line('changes[5]')).toContain('a home has no "from"');
    expect(line('changes[6]')).toMatch(/not_found.*get_person_for_update/);
    expect(line('changes[7]')).toMatch(/reason_required.*Add `reason`/);
    expect(line('changes[8]')).toMatch(/namesake_exists.*bea \(Bea Alder/);
    expect(line('changes[9]')).toContain('administrator\'s judgement');
    expect(line('changes[10]')).toContain('invalid_source');
    expect(line('changes[11]')).toContain('"op" must be one of');
    expect(line('records[0]')).toContain('not about gus');
    expect(line('records[1]')).toContain('civil-war (Civil War)');
    expect(line('records[2]')).toContain('has no "titel"');
    expect(line('records[3]')).toContain('has no "id"');
    expect(await stored(w)).toEqual(before);
    // the same part of the page twice, and once more while the first waits
    await tool(w, w.member, 'update_person', send([born('4 May 1950')]));
    expect((await tool(w, w.member, 'update_person', send([born('6 May 1950')]))).text).toMatch(/changes\[0\] \(already_pending\).*withdraw/);
    expect((await tool(w, w.member, 'update_person', send([{ op: 'fields', fields: { evidence: 'a' } }, { op: 'fields', fields: { evidence: 'b' } }]))).text).toContain('changes[1] (duplicate_in_set)');
  });

  it('always needs sources, a summary, a person of the record in research scope, and something to do', async () => {
    const w = await world();
    const cases: [Record<string, unknown>, string][] = [
      [{ sources: undefined }, 'source_required'],
      [{ sources: [] }, 'source_required'],
      [{ sources: [{ title: 'Only a title' }] }, 'invalid_source'],
      [{ sources: [{ title: 'Both', url: 'https://example.org/a', citation: 'p. 3' }] }, 'not both'],
      [{ sources: [{ title: 'A link', url: 'ftp://example.org/x' }] }, 'invalid_source'],
      [{ sources: [{ kind: 'self' }] }, 'A source is one of'],
      [{ summary: 'x' }, '"summary" is required'],
      [{ personId: 'Gus Alder' }, 'gus'],
      [{ personId: 'hal' }, 'branch_closed'],
      [{ changes: [] }, 'Send `changes`'],
      [{ changes: undefined, records: [{ type: 'milestone', kind: 'office', title: 'Clerk' }], personId: 'hal' }, 'branch_closed'],
      [{ changes: Array.from({ length: 41 }, () => home('Harwell')) }, 'at most 40'],
    ];
    for (const [extra, says] of cases) {
      const r = await tool(w, w.member, 'update_person', send([home('Harwell')], extra));
      expect(r.isError, says).toBe(true);
      expect(r.text).toContain(says);
    }
    await w.switchOn();
    expect((await tool(w, w.helper, 'update_person', send([home('Harwell')], { personId: 'hal' }))).text).toContain('branch_closed');
    expect(await stored(w)).toEqual({ rows: 0, sets: 0 });
  });

  it('takes changes about someone not attached to the living family, unless they are living', async () => {
    // nil has no parent, child or partner on record, and nobody has consented to anything
    const w = await world();
    expect((await tool(w, w.member, 'get_research_scope', { personId: 'nil' })).data).toMatchObject({ open: true, reason: 'unattached', explanation: expect.stringContaining('not attached to the living family') });
    expect((await tool(w, w.member, 'get_person_for_update', { id: 'nil' })).data.canUpdate).toBe(true);
    expect((await tool(w, w.member, 'update_person', send([home('Harwell')], { personId: 'nil' }))).data).toMatchObject({ applied: 0, waiting: 1 });
    const living = raw();
    living.people.find((p: any) => p.id === 'nil').living = 1;
    const shut = await world(living);
    expect((await tool(shut, shut.member, 'update_person', send([home('Harwell')], { personId: 'nil' }))).text).toContain('branch_closed');
    expect(await stored(shut)).toEqual({ rows: 0, sets: 0 });
  });

  it('let act as one, an administrator\'s assistant adds and changes at once; whatever takes something out waits', async () => {
    const w = await world();
    await w.switchOn();
    const { data } = await tool(w, w.helper, 'update_person', send([
      { op: 'fields', fields: { born: { d: '4 May 1950' }, died: { p: null }, evidence: 'Named in the register.' } },
      home('Harwell'),
      { op: 'connection-remove', relation: 'partner', otherId: 'ivy', reason: 'Another couple.' },
      { op: 'journey-edit', id: 'alder-crossing', journey: { vessel: null } },
    ]));
    expect(data).toMatchObject({ actingAs: 'administrator', applied: 3, waiting: 3 });
    const held = 'waits for an administrator on the site, because it takes something out of the record';
    expect(outcomes(data)).toEqual([[0, 'applied at once'], [0, held], [0, 'applied at once'], [1, 'applied at once'], [2, held], [3, held]]);
    expect(data.message).toContain('A removal or a picture is never applied through an assistant');
    const now = await page(w);
    expect(now).toMatchObject({ born: { d: '4 May 1950' }, died: { p: 'York, England' }, evidence: 'Named in the register.' });
    expect(now.spouses).toEqual([expect.objectContaining({ id: 'ivy' })]);
    expect((await tool(w, w.member, 'get_journey', { id: 'alder-crossing' })).data.vessel).toBe('SS Marlow');
    // and off again, the same account's assistant is an ordinary member
    await lendRights(w.admin, false);
    expect((await tool(w, w.helper, 'update_person', send([home('Tarrow')]))).data).toMatchObject({ applied: 0, waiting: 1 });
  });

  it('an edit that empties part of an entry counts as taking something out; one that only changes it does not', async () => {
    const w = await world();
    await w.switchOn();
    const life = async () => (await tool(w, w.helper, 'get_person_for_update', { id: 'gus', sections: ['life'] })).data.life.find((l: any) => l.type === 'work');
    const work = await life();
    const cut = (await tool(w, w.helper, 'update_person', send([{ op: 'life-edit', id: work.id, item: { place: null } }]))).data;
    expect(cut).toMatchObject({ applied: 0, waiting: 1 });
    expect(await life()).toMatchObject({ place: 'Leeds, England' });
    await w.admin.post(`/api/admin/suggestions/${cut.changes[0].id}/decision`, { decision: 'reject' });
    expect((await tool(w, w.helper, 'update_person', send([{ op: 'life-edit', id: work.id, item: { place: 'York, England' } }]))).data).toMatchObject({ applied: 1, waiting: 0 });
    expect(await life()).toMatchObject({ title: 'Beekeeper', date: '1970', place: 'York, England' });
    // grading someone as rejected takes them out of the family as surely
    expect((await tool(w, w.helper, 'update_person', send([{ op: 'fields', fields: { status: 'rejected' } }]))).data).toMatchObject({ applied: 0, waiting: 1 });
    // and so does being less sure of them; being surer takes nothing away
    expect((await tool(w, w.helper, 'update_person', send([{ op: 'fields', fields: { status: 'probable' } }], { personId: 'sam' }))).data).toMatchObject({ applied: 0, waiting: 1 });
    expect((await tool(w, w.helper, 'update_person', send([{ op: 'fields', fields: { status: 'probable' } }], { personId: 'zed' }))).data).toMatchObject({ applied: 1 });
  });
});

describe('records in the set', () => {
  const clerk = { type: 'milestone', kind: 'office', title: 'Parish clerk', date: '1980', end: '1985' };

  it('join the changes in one set, or make one of their own, and wait with them', async () => {
    const w = await world();
    const both = (await tool(w, w.member, 'update_person', send([born('4 May 1950')], { records: [clerk, { type: 'occupation', title: 'Wheelwright', sources: [{ n: 1 }] }] }))).data;
    expect(both).toMatchObject({ applied: 0, waiting: 3, records: [{ record: 0, what: 'A milestone: Parish clerk' }, { record: 1, what: 'Work: Wheelwright' }] });
    const rows = await w.t.db.query<any>('SELECT kind, batch_id, via, person_id, sources, proposed FROM fh.suggestion ORDER BY batch_seq');
    expect(rows.map((r) => [r.kind, r.batch_id, r.via, r.person_id])).toEqual([['profile', both.set, 'mcp', 'gus'], ['fact', both.set, 'mcp', 'gus'], ['fact', both.set, 'mcp', 'gus']]);
    expect(rows[1].proposed.fact).toMatchObject({ type: 'milestone', person: 'gus' });
    expect(rows[2]).toMatchObject({ sources: [{ title: 'Parish register of Leeds', url: 'https://example.org/register' }], proposed: { fact: { src: [1] } } });
    const alone = (await tool(w, w.member, 'update_person', { personId: 'sam', summary: 'His office', sources: goodSources, records: [clerk] })).data;
    expect(alone).toMatchObject({ set: expect.stringMatching(/^set-/), waiting: 1 });
    // an administrator keeps the whole set on the site
    await w.admin.post('/api/admin/review/decisions', { rest: { setId: alone.set, reading: (await w.admin.get(`/api/review/sets/${alone.set}`)).body.reading, decision: 'keep' } });
    expect((await w.admin.get('/api/people/sam/life')).body.entries.find((e: any) => e.type === 'milestone')).toMatchObject({ kind: 'office', year: 1980, endYear: 1985, text: 'Parish clerk' });
    expect((await tool(w, w.member, 'get_person_records', { id: 'sam', sections: ['milestones'] })).data.milestones).toHaveLength(1);
  });

  it('are kept at once for an administrator\'s assistant, and one written citation stays one source', async () => {
    const w = await world();
    await w.switchOn();
    const { data } = await tool(w, w.helper, 'update_person', send([born('4 May 1950')], { sources: [{ title: 'Leeds register', citation: 'Volume 4, page 12' }], records: [clerk] }));
    expect(data).toMatchObject({ applied: 2, waiting: 0, records: [{ outcome: 'applied at once' }] });
    expect(await w.t.db.query("SELECT 1 FROM fh.source WHERE title = 'Leeds register'")).toHaveLength(1);
    expect((await tool(w, w.helper, 'get_person_records', { id: 'gus', sections: ['milestones'] })).data.milestones).toEqual([expect.objectContaining({ title: 'Parish clerk', src: [expect.any(Number)] })]);
  });

  it('a journey may join a set of the sender\'s own', async () => {
    const w = await world();
    const { set } = (await tool(w, w.member, 'update_person', send([home('Harwell')]))).data;
    const journey = { journey: { title: 'Gus moves to York', kind: 'relocation', from: 'Leeds, England', to: 'York, England', people: [{ id: 'gus' }] }, summary: 'Gus moved to York', sources: goodSources };
    expect((await tool(w, w.member, 'propose_journey', { ...journey, set_id: set })).data).toMatchObject({ set, status: 'pending' });
    expect((await tool(w, w.helper, 'propose_journey', { ...journey, set_id: set })).text).toContain('unknown_set');
  });
});

describe('add_person', () => {
  const juno = { name: 'Juno Alder', born: '1981', sex: 'F', relation: { personId: 'gus', relation: 'child' }, sources: goodSources };

  it('waits for an administrator; made at once for an administrator\'s assistant', async () => {
    const w = await world();
    const waiting = (await tool(w, w.member, 'add_person', juno)).data;
    expect(waiting).toMatchObject({ added: false, relatedTo: { id: 'gus' }, outcome: 'waits for an administrator', reviewAt: url('gus') });
    expect((await tool(w, w.member, 'search_people', { query: 'juno' })).data.total).toBe(0);
    await w.switchOn();
    const made = (await tool(w, w.helper, 'add_person', { ...juno, name: 'Clara Alder' })).data;
    expect(made).toMatchObject({ added: true, outcome: 'applied at once', person: { name: 'Clara Alder' } });
    expect((await tool(w, w.helper, 'find_relationship', { a: made.person.id, b: 'gus' })).data.label).toBe('daughter');
  });

  it('shows who of that name is on record instead of making a second one', async () => {
    const w = await world();
    const bea = { ...juno, name: 'Bea Alder' };
    for (const on of [false, true]) {
      if (on) await w.switchOn();
      const { data } = await tool(w, w.helper, 'add_person', bea);
      expect(data).toMatchObject({ added: false, sent: false, candidates: [{ id: 'bea', name: 'Bea Alder', url: url('bea'), born: { d: '12 Mar 1975' } }] });
      expect(data.next).toContain('notTheSameAs');
    }
    expect((await stored(w)).rows).toBe(0);
    expect((await tool(w, w.member, 'add_person', { ...bea, notTheSameAs: ['bea'] })).data).toMatchObject({ added: false, id: expect.any(String) });
  });

  it('needs a source, a relation to someone on record, and research scope', async () => {
    const w = await world();
    expect((await tool(w, w.member, 'add_person', { ...juno, sources: undefined })).text).toContain('source_required');
    expect((await tool(w, w.member, 'add_person', { ...juno, relation: undefined })).text).toContain('"relation" is required');
    expect((await tool(w, w.member, 'add_person', { ...juno, relation: { personId: 'nobody', relation: 'child' } })).text).toContain('No person with the id');
    expect((await tool(w, w.member, 'add_person', { ...juno, relation: { personId: 'hal', relation: 'child' } })).text).toContain('branch_closed');
    expect((await stored(w)).rows).toBe(0);
  });
});

describe('what became of it', () => {
  it('list_my_suggestions shows sets with every piece, beside what was sent alone', async () => {
    const w = await world();
    const { set } = (await tool(w, w.member, 'update_person', send([born('4 May 1950'), home('Harwell'), { op: 'fields', fields: { evidence: 'In the register.' } }]))).data;
    await tool(w, w.member, 'add_person', { name: 'Juno Alder', relation: { personId: 'gus', relation: 'child' }, sources: goodSources });
    const items = (await w.admin.get(`/api/review/sets/${set}`)).body.items;
    const id = (key: string) => items.find((i: any) => i.key === key)?.id;
    await w.admin.post('/api/admin/review/decisions', { decisions: [{ id: id('field:born'), decision: 'keep' }, { id: id('field:evidence'), decision: 'decline', note: 'It is for another Gus.' }] });
    const { data } = await tool(w, w.member, 'list_my_suggestions');
    expect(data).toMatchObject({ total: 1, setsTotal: 1, suggestions: [{ status: 'pending', summary: expect.stringContaining('Juno Alder') }] });
    expect(data.sets).toEqual([expect.objectContaining({ set, summary: 'What the register says', target: { id: 'gus', name: 'Gus Alder', url: url('gus') }, applied: 1, waiting: 1, declined: 1 })]);
    expect(data.sets[0].pieces).toEqual([
      expect.objectContaining({ what: 'Born: 4 May 1950', outcome: 'applied' }),
      expect.objectContaining({ what: 'Added a home: Harwell', outcome: 'waiting' }),
      expect.objectContaining({ outcome: 'declined', note: 'It is for another Gus.' }),
    ]);
  });

  it('the free-text tools are gone, and nothing points at them', async () => {
    const names = TOOLS.map((t) => t.name);
    for (const gone of ['suggest_change', 'propose_fact']) {
      expect(names).not.toContain(gone);
      for (const t of TOOLS) expect(t.description, t.name).not.toContain(gone);
    }
    const w = await world();
    const r = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'suggest_change', arguments: {} } }, { csrf: false, origin: null, cookies: false, headers: { accept: 'application/json', authorization: `Bearer ${w.member}`, 'mcp-protocol-version': '2025-11-25' } });
    expect(r.body.error.message).toBe('Unknown tool: suggest_change');
  });

  it('logs no words, names or ids of what was sent', async () => {
    const w = await world();
    await w.switchOn();
    await tool(w, w.helper, 'update_person', send([home('Harwell')], { summary: 'A confidential summary' }));
    const lines = JSON.stringify(w.t.log);
    for (const secret of ['Harwell', 'confidential', 'example.org']) expect(lines).not.toContain(secret);
  });
});
