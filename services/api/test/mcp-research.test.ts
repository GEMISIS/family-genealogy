/**
 * What an assistant needs to research one person and to find something interesting: the life story and the
 * family with how marriages ended, the gaps, the records behind a page, the search filters, the highlights,
 * several research scopes at once, and arguments as clients really send them. The invented test family.
 */
import { describe, expect, it } from 'vitest';
import { TOOL_BY_NAME } from '../src/mcp/tools';
import type { TestApp } from './fixtures';
import { Client, ORIGIN, fixtureActions, fixtureCopies, fixtureRaw, fixtureService, fixtureVisit, fixtureWalls, inviteFor, makeApp, signInAdmin, signUpRelative, asAssistant } from './fixtures';

const structured = () => ({
  organizations: [],
  occupations: [{ person_id: 'gus', title: 'Beekeeper', place: 'Leeds, England', from: '1970', from_year: 1970, grade: 'confirmed', src: [2] }],
  milestones: [
    { person_id: 'sam', kind: 'office', title: 'Parish clerk', date: '1920', year: 1920, grade: 'confirmed', src: [1] },
    { person_id: 'zed', kind: 'legal', title: 'Sued over a boundary', date: '1870', year: 1870, grade: 'lead', src: [2] },
    { person_id: 'gus', kind: 'census', title: 'Counted at Leeds', date: '1981', year: 1981, grade: 'confirmed', src: [2] },
  ],
  service: [],
  enslaved: [{ name_as_written: 'Hannah', held_by_person_id: 'abe', record: 'Inventory, 1860', record_date: '1860', record_year: 1860, place: 'Tarrow County, Virginia', src: [1] }],
  associations: [{ person_id: 'gus', other_name: 'Cy Quill', kind: 'witness', date: '1975', year: 1975, src: [1] }],
  alternate_facts: [{ person_id: 'gus', field: 'birth_place', preferred: '', alternate: 'York, England', note: 'By the 1971 register.', src: [2] }],
  names: [{ person_id: 'gus', kind: 'nickname', full: 'Gussie Alder', given: 'Gussie', surname: 'Alder', src: [1] }],
});

const journeys = () => ({
  sources: [],
  journeys: [
    { id: 'alder-crossing', title: 'The Alders cross', kind: 'emigration', from: { place: 'Liverpool, England', cc: 'GB', rg: 'ENG' }, to: { place: 'Philadelphia, Pennsylvania', cc: 'US', rg: 'PA' }, depart: '1 Mar 1885', arrive: '20 Mar 1885', means: 'ship', vessel: 'SS Marlow', grade: 'probable', people: [{ id: 'abe' }, { id: 'val' }], src: [1] },
  ],
});

const fullRaw = () => ({ ...fixtureRaw(), service: fixtureService(), visit: fixtureVisit(), copies: fixtureCopies(), actions: fixtureActions(), walls: fixtureWalls(), journeys: journeys(), structured: structured() });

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

async function tool(w: World, name: string, args: Record<string, unknown> = {}, token = w.token): Promise<{ data: any; isError: boolean; text: string }> {
  const headers = { accept: 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2025-11-25' };
  const r = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: asAssistant(name, args) } }, { csrf: false, origin: null, cookies: false, headers });
  expect(r.status).toBe(200);
  const result = r.body.result;
  expect(result, JSON.stringify(r.body).slice(0, 300)).toBeDefined();
  return result.isError ? { data: undefined, isError: true, text: result.content[0].text } : { data: result.structuredContent, isError: false, text: result.content[0].text };
}

const url = (id: string) => `${ORIGIN}/people/${id}`;
const ids = (list: { id: string }[]) => list.map((p) => p.id);
const gapsOf = (data: any): string[] => data.gaps.map((g: { gap: string }) => g.gap);

async function touch(w: World): Promise<void> {
  await w.t.db.execute('UPDATE fh.tree_version SET version = version + 1 WHERE id = 1');
  w.t.app.deps.tree.invalidate();
}

describe('get_person for research', () => {
  it('gives the name in parts, the story once, and says what is behind the page', async () => {
    const w = await world();
    const { data } = await tool(w, 'get_person', { id: 'gus' });
    expect(data.person.names).toMatchObject({ given: 'Gus', surname: 'Alder', surnameAtBirth: 'Alder', otherNames: [{ name: 'Gussie Alder', kind: 'nickname', src: [1] }] });
    expect(data.story).toContain('Gus kept');
    expect(JSON.stringify(data).split('Gus kept').length).toBe(2);
    expect(data.moreOnRecord).toMatchObject({ work: 1, milestones: 1, names: 1, disputed: 1, ties: 1, next: 'get_person_records {"id":"gus"}' });
  });

  it('says how a marriage ended, and marks a former husband or wife', async () => {
    const w = await world();
    await w.t.db.execute("UPDATE fh.partnership SET end_reason = 'divorce', end_date = '1975', end_year = 1975 WHERE (person_a_id = 'ivy' AND person_b_id = 'rex') OR (person_a_id = 'rex' AND person_b_id = 'ivy')");
    await touch(w);
    const ivy = (await tool(w, 'get_person', { id: 'ivy' })).data;
    // in the page's order
    expect(ivy.family.spouses).toEqual([
      expect.objectContaining({ id: 'rex', ended: { how: 'divorce', date: '1975', year: 1975 }, label: 'Former husband · divorced 1975' }),
      expect.objectContaining({ id: 'gus', ended: expect.objectContaining({ how: 'death', whoDied: 'Gus Alder' }) }),
    ]);
  });

  it('lists what is missing, unsourced, disputed or waiting for another look', async () => {
    const w = await world();
    const abe = (await tool(w, 'get_person', { id: 'abe' })).data;
    expect(gapsOf(abe)).toEqual(expect.arrayContaining(['parents', 'possible-parent', 'end-of-line', 'recheck', 'no-sources', 'burial']));
    expect(abe.gaps.find((g: { gap: string }) => g.gap === 'end-of-line')).toMatchObject({ next: 'get_wall {"id":"abe"}' });
    const gus = (await tool(w, 'get_person', { id: 'gus' })).data;
    expect(gus.gaps.find((g: { gap: string }) => g.gap === 'records-disagree').say).toBe('Records disagree about the birthplace: the record keeps "Leeds, England", another source says "York, England" [2].');
    expect(gapsOf(gus)).toEqual(expect.arrayContaining(['help-wanted', 'unread-sources']));
    // the living are not missing a death
    const kit = (await tool(w, 'get_person', { id: 'kit' })).data;
    expect(gapsOf(kit)).not.toContain('death-date');
    expect(gapsOf(kit)).not.toContain('burial');
  });

  it('keeps a very long profile to size, and gives all of it with full', async () => {
    const raw = fullRaw();
    const gus = raw.people.find((p) => p.id === 'gus')!;
    const long = 'Gus walked the orchard rows again. '.repeat(120);
    gus.bio = Array.from({ length: 8 }, () => long.slice(0, 3000));
    for (let n = 100; n < 160; n++) raw.sources.push({ n, title: `Register leaf ${n}`, says: 'A long account of what the leaf says. '.repeat(8), url: `https://example.org/${n}`, kind: 'church', checked: 'opened', from: 'test' });
    gus.src = [1, ...raw.sources.filter((s) => s.n >= 100).map((s) => s.n)];
    const w = await world(raw);
    const short = await tool(w, 'get_person', { id: 'gus' });
    expect(short.text.length).toBeLessThanOrEqual(30_300);
    expect(short.data.note).toContain('full');
    expect(short.data.sources.length).toBeGreaterThan(60);
    expect(short.data.sources.at(-1)).not.toHaveProperty('says');
    expect(short.data.storyShortened.of).toBeGreaterThan(short.data.storyShortened.shown);
    const all = await tool(w, 'get_person', { id: 'gus', full: true });
    expect(all.data).not.toHaveProperty('note');
    expect(all.data.sources.at(-1).says).toContain('A long account');
    expect(all.data.story.length).toBe(short.data.storyShortened.of);
  });
});

describe('get_person_records', () => {
  it('reads work, milestones, names, disputed facts, ties, links and their sources', async () => {
    const w = await world();
    const { data } = await tool(w, 'get_person_records', { id: 'gus' });
    expect(data.person).toEqual({ id: 'gus', name: 'Gus Alder', url: url('gus') });
    expect(data.work).toEqual([expect.objectContaining({ title: 'Beekeeper', from: '1970', src: [2] })]);
    expect(data.milestones).toEqual([expect.objectContaining({ kind: 'census', title: 'Counted at Leeds' })]);
    expect(data.names).toEqual([expect.objectContaining({ name: 'Gussie Alder', kind: 'nickname', src: [1] })]);
    expect(data.disputed).toEqual([{ field: 'birth_place', recordKeeps: 'Leeds, England', anotherSourceSays: 'York, England', why: 'By the 1971 register.', grade: expect.any(String), src: [2] }]);
    expect(data.ties).toEqual([expect.objectContaining({ say: "Cy Quill was this person's witness.", other: { name: 'Cy Quill', noProfile: true } })]);
    expect(data.links.parents.map((l: { id: string }) => l.id)).toEqual(['ned', 'ada']);
    expect(data.sources.map((s: { n: number }) => s.n)).toEqual(expect.arrayContaining([1, 2]));
  });

  it('gives only the sections asked for, and the records of the enslaved', async () => {
    const w = await world();
    const { data } = await tool(w, 'get_person_records', { id: 'abe', sections: ['enslaved'] });
    expect(Object.keys(data)).toEqual(['person', 'enslaved', 'sources']);
    expect(data.enslaved).toEqual([expect.objectContaining({ role: 'held by this person', name: 'Hannah', record: 'Inventory, 1860' })]);
    expect((await tool(w, 'get_person_records', { id: 'abe', sections: 'journeys' })).data.journeys).toEqual([expect.objectContaining({ id: 'alder-crossing', vessel: 'SS Marlow', grade: 'probable' })]);
    const bad = await tool(w, 'get_person_records', { id: 'abe', sections: ['secrets'] });
    expect(bad.text).toContain('"sections" must be a list from: work');
  });

  it('leaves out what an administrator hid, and another relative\'s entry still waiting for approval', async () => {
    const w = await world();
    const admin = (await w.t.db.query<{ id: string }>("SELECT id FROM fh.account WHERE role = 'admin'"))[0]!.id;
    await w.t.db.execute("UPDATE fh.occupation SET hidden_at = now() WHERE person_id = 'gus'");
    await w.t.db.execute("UPDATE fh.source SET hidden_at = now() WHERE number = 2");
    await w.t.db.execute("INSERT INTO fh.event (id, person_id, kind, text, origin, review, contributed_by, position) VALUES ('ev-waiting', 'gus', 'other', 'Something not yet approved', 'self', 'pending', 'someone-else', 99)");
    await w.t.db.execute("INSERT INTO fh.event (id, person_id, kind, text, origin, review, contributed_by, position) VALUES ('ev-mine', 'gus', 'other', 'My own waiting entry', 'self', 'pending', $1, 100)", [admin]);
    await touch(w);
    for (const name of ['get_person', 'get_person_records']) {
      const { text } = await tool(w, name, { id: 'gus' });
      expect(text, name).not.toContain('Beekeeper');
      expect(text, name).not.toContain('Census return');
      expect(text, name).not.toContain('Something not yet approved');
    }
    const records = (await tool(w, 'get_person_records', { id: 'gus' })).data;
    expect(records.events).toEqual(expect.arrayContaining([expect.objectContaining({ text: 'My own waiting entry', waitingForApproval: true })]));
  });
});

describe('search_people filters', () => {
  it('finds by surname, place, years, war, journeys, story and pictures', async () => {
    const w = await world();
    const find = async (args: Record<string, unknown>) => ids((await tool(w, 'search_people', { limit: 50, ...args })).data.people).sort();
    expect(await find({ surname: 'marsh' })).toEqual(['otto', 'rex']);
    expect(await find({ place: 'brno' })).toEqual(['jan']);
    expect(await find({ bornFrom: 1950, bornTo: 1955 })).toEqual(['gus', 'ivy', 'ray']);
    expect(await find({ diedFrom: 2015, diedTo: 2018 })).toEqual(['gus', 'ray']);
    expect(await find({ travelled: true })).toEqual(['abe', 'val']);
    expect(await find({ hasPictures: true })).toEqual(['gus']);
    expect(await find({ hasStory: true })).toEqual(['bea', 'gus', 'kit']);
    expect(await find({ war: 'civil-war' })).toEqual(['sam', 'zed']);
    expect(await find({ war: 'any', within: 'gus', relation: 'ancestors' })).toEqual(['sam']);
    const lead = (await tool(w, 'search_people', { war: 'Civil War', surname: 'alder' })).data;
    expect(lead.people.find((p: { id: string }) => p.id === 'zed').service).toEqual([{ war: 'Civil War', grade: 'lead' }]);
  });

  it('reads a year in the words as a year, when nothing matched them as written', async () => {
    const w = await world();
    for (const query of ['gus alder 1950', 'gus-alder-1950']) {
      const { data } = await tool(w, 'search_people', { query });
      expect(ids(data.people), query).toEqual(['gus']);
      expect(data.note).toContain('born or died in 1950');
    }
    expect((await tool(w, 'search_people', { query: 'gus alder 1801' })).data.total).toBe(0);
  });
});

describe('list_highlights', () => {
  it('returns a mix of computed threads, each with why, people and what to call next', async () => {
    const w = await world();
    const { data } = await tool(w, 'list_highlights');
    expect(data.highlights.length).toBeGreaterThan(5);
    for (const h of data.highlights) {
      expect(typeof h.why).toBe('string');
      expect(TOOL_BY_NAME.has(h.next.tool), h.next.tool).toBe(true);
    }
    expect(data.kinds).toMatchObject({ emigration: 1, soldiers: 2, office: 1, court: 1, 'open-trail': 1 });
    // every "next" call works
    for (const h of data.highlights) expect((await tool(w, h.next.tool, h.next.arguments)).isError, `${h.kind} ${JSON.stringify(h.next)}`).toBe(false);
  });

  it('says when a thread rests on a lead or a probable record', async () => {
    const w = await world();
    const crossing = (await tool(w, 'list_highlights', { kind: 'emigration' })).data.highlights[0];
    expect(crossing.why).toBe('Abe Alder and Val Alder travelled from Liverpool, England to Philadelphia, Pennsylvania in 1885, aboard the SS Marlow. The record has this as probable, not proven.');
    expect(ids(crossing.people)).toEqual(['abe', 'val']);
    const court = (await tool(w, 'list_highlights', { kind: 'court' })).data.highlights[0];
    expect(court.why).toContain('The record has this only as a lead.');
    expect(court.people[0]).toMatchObject({ id: 'zed', status: 'lead' });
  });

  it('keeps to one person and their ancestors with within, and pages one kind', async () => {
    const w = await world();
    const mine = (await tool(w, 'list_highlights', { kind: 'office', within: 'kit' })).data;
    expect(mine).toMatchObject({ about: 'Kit Alder and their ancestors', total: 1 });
    expect((await tool(w, 'list_highlights', { kind: 'office', within: 'fay' })).data.total).toBe(0);
    const one = (await tool(w, 'list_highlights', { kind: 'soldiers', limit: 1 })).data;
    expect(one).toMatchObject({ total: 2, returned: 1, truncated: true });
    expect((await tool(w, 'list_highlights', { kind: 'gossip' })).text).toContain('"kind" must be one of: emigration');
  });
});

describe('get_research_scope for several people', () => {
  it('answers for each, keeps going past a wrong id, and keeps the single form', async () => {
    const w = await world();
    const { data } = await tool(w, 'get_research_scope', { personIds: ['gus', 'hal', 'nobody'] });
    expect(data.results).toEqual([
      { person: { id: 'gus', name: 'Gus Alder', url: url('gus') }, open: true, reason: 'direct-line' },
      { person: { id: 'hal', name: 'Hal Fenn', url: url('hal') }, open: false, reason: 'closed' },
      { sent: 'nobody', error: expect.stringContaining('No person with the id "nobody"') },
    ]);
    expect(Object.keys(data.explanations).sort()).toEqual(['closed', 'direct-line']);
    expect((await tool(w, 'get_research_scope', { personId: 'gus' })).data).toMatchObject({ open: true, reason: 'direct-line', explanation: expect.any(String) });
    expect((await tool(w, 'get_research_scope', {})).isError).toBe(true);
  });
});

describe('arguments as clients send them', () => {
  it('reads numbers and booleans sent as text, empty values, other words for a key and paging keys', async () => {
    const w = await world();
    const some = (await tool(w, 'search_people', { query: 'alder', max_results: '3', within: '', relation: 'null', cursor: 'abc' })).data;
    expect(some.returned).toBe(3);
    expect(some.argumentNotes).toEqual(['Read "max_results" as "limit".', 'Ignored "cursor": this tool does not use it.']);
    expect((await tool(w, 'search_people', { name: 'alder', limit: '2', page: 2 })).data).toMatchObject({ offset: 2, returned: 2 });
    expect((await tool(w, 'get_ancestors', { personId: 'gus', generations: '2' })).data.generations).toBe(2);
    expect((await tool(w, 'get_person', { id: 'gus', page: 1 })).isError).toBe(false);
    expect((await tool(w, 'list_walls', { openOnly: 'true' })).isError).toBe(false);
    expect((await tool(w, 'birthplaces', { from: '1900', scope: 'ALL' })).data).toMatchObject({ from: 1900, scope: 'all' });
    expect((await tool(w, 'get_research_scope', { id: 'gus' })).data.open).toBe(true);
    expect((await tool(w, 'get_research_scope', { personId: ['gus', 'hal'] })).data.results).toHaveLength(2);
    expect((await tool(w, 'get_research_scope', { personIds: 'gus, hal' })).data.results).toHaveLength(2);
    expect((await tool(w, 'get_story', { name: 'The Alders' })).data.slug).toBe('the-alders');
    expect((await tool(w, 'list_highlights', { personId: 'kit', type: 'office' })).data).toMatchObject({ total: 1, kind: 'office' });
    expect((await tool(w, 'list_service', { war: 'Civil War' })).data.total).toBe(2);
    expect((await tool(w, 'search_sources', { numbers: ['1'] })).data.sources.map((s: { n: number }) => s.n)).toEqual([1]);
  });

  it('finds a person named by their page address or full name, and says so', async () => {
    const w = await world();
    for (const id of [url('gus'), '/people/gus-alder-1950', 'gus-alder-1950', 'Gus Alder']) {
      const { data } = await tool(w, 'get_person', { id });
      expect(data.person.id, id).toBe('gus');
      expect(data.argumentNotes[0]).toContain('as the person id "gus"');
    }
    expect((await tool(w, 'find_relationship', { a: 'Gus Alder', b: 'Kit Alder' })).data.label).toBe('grandfather');
  });

  it('says what to send when a name names nobody or more than one', async () => {
    const raw = fullRaw();
    raw.people.push({ id: 'gus-2', name: 'Gus Alder', parents: [], spouses: [], src: [], gen: null, years: '1700 – 1760' });
    const w = await world(raw);
    const two = await tool(w, 'get_person', { id: 'Gus Alder' });
    expect(two.text).toContain('More than one person is called "Gus Alder"');
    expect(two.text).toContain('gus-2 (Gus Alder, 1700 – 1760)');
    const none = await tool(w, 'get_person', { id: 'gus-alder-1234' });
    expect(none.text).toContain('{"id": "given-surname-1850"}');
    expect(none.text).toContain('gus (Gus Alder');
  });

  it('never silently drops a filter, and the tools that write stay strict', async () => {
    const w = await world();
    expect((await tool(w, 'list_journeys', { kind: 'teleport' })).isError).toBe(true);
    expect((await tool(w, 'list_journeys', { fromCountry: 'England' })).text).toContain('two-letter');
    expect((await tool(w, 'list_journeys', { yearFrom: '1990' })).data.total).toBe(0);
    expect((await tool(w, 'search_people', { query: 'alder', religion: 'quaker' })).text).toContain('Send it again without "religion"');
    const src = [{ title: 'Register', url: 'https://example.org/r' }];
    const body = { personId: 'gus', summary: 'A change', sources: src, changes: [{ op: 'life-add', item: { type: 'home', place: 'Harwell' } }] };
    expect((await tool(w, 'update_person', { ...body, personId: 'Gus Alder' })).isError).toBe(true);
    expect((await tool(w, 'update_person', { ...body, page: 1 })).text).toContain('Unknown argument "page"');
  });

  it('is the same for any relative, with nothing only an administrator sees', async () => {
    const w = await world();
    const lee = await signUpRelative(w.t, await inviteFor(w.t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
    const token = (await lee.post('/api/me/tokens', { label: 'a' })).body.token as string;
    // all but what Gus is to each of them
    const record = (data: any) => {
      if (data.person) for (const k of ['rel', 'gen', 'side']) delete data.person[k];
      return data;
    };
    for (const name of ['get_person', 'get_person_records']) {
      expect(record((await tool(w, name, { id: 'gus' }, token)).data), name).toEqual(record((await tool(w, name, { id: 'gus' })).data));
    }
  });
});
