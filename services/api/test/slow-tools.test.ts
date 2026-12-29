/**
 * No call of an assistant's can keep the server busy: every text of every tool, taken from the list of tools itself, is
 * sent at the longest its schema allows, made to be slow to read, and one character longer. A tool that is added is
 * swept with the rest; `GOOD` only says what else a call needs to get as far as reading its texts.
 */
import { describe, expect, it } from 'vitest';
import type { Property } from '../src/mcp/args';
import { findPerson, normalizeArgs } from '../src/mcp/args';
import { TOOLS } from '../src/mcp/tools';
import type { ToolDefinition } from '../src/mcp/tools';
import { FIELDS, ITEM_KEYS, OPS } from '../src/mcp/update';
import { FACTS, PROPOSABLE_FACTS } from '../src/db/facts';
import { loadChapters } from '../src/db/story-writer';
import { agentSources, fixtureRaw, lendRights, makeApp, signInAdmin } from './fixtures';
import { best, bound } from './quick';
import { slowTexts } from './slow';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Far above what any call needs, and far below the 29 seconds after which the function is stopped. */
const LIMIT_MS = 1500;
type Path = (string | number)[];

/** The texts of a schema: where each stands and how long it may be. An open object's are those the tool reads (`OPEN`). */
function textsOf(p: Property, at: Path = []): { at: Path; max: number | undefined; words: boolean }[] {
  if (p.type === 'string') return [{ at, max: p.maxLength, words: !!p.enum }];
  if (p.type === 'array') return textsOf(p.items ?? {}, [...at, 0]);
  return Object.entries(p.properties ?? {}).flatMap(([k, x]) => textsOf(x, [...at, k]));
}
const openObjects = (p: Property, at: Path = []): { at: Path; max: number | undefined }[] => [
  ...(p.type === 'object' && p.additionalProperties !== false ? [{ at, max: typeof p.additionalProperties === 'object' ? p.additionalProperties.maxLength : undefined }] : []),
  ...(p.items ? openObjects(p.items, [...at, 0]) : []),
  ...Object.entries(p.properties ?? {}).flatMap(([k, x]) => openObjects(x, [...at, k])),
];
/** What an entry of a list needs beside the text that is tried. */
const needed = (p: Property): any => {
  if (p.type === 'object') return Object.fromEntries((p.required ?? []).map((k) => [k, needed(p.properties![k]!)]));
  if (p.type === 'array') return [];
  return p.type === 'string' ? (p.enum?.[0] ?? 'gus') : p.type === 'integer' ? 1 : true;
};
/** The arguments with the entries the text stands in filled up to what they need. */
function filled(schema: Property, base: any, at: Path): any {
  if (at.length < 2) return base;
  const [k, ...rest] = at as [string | number, ...Path];
  const own = typeof k === 'number' ? schema.items! : schema.properties![k]!;
  const inside = filled(own, base?.[k] ?? needed(own), rest);
  return typeof k === 'number' ? [inside] : { ...base, [k]: inside };
}
const put = (into: any, at: Path, v: unknown): any => {
  if (!at.length) return v;
  const [k, ...rest] = at as [string | number, ...Path];
  const next = into?.[k];
  if (typeof k === 'number') return [put(next, rest, v)];
  return { ...(into ?? {}), [k]: put(next, rest, v) };
};

/** What a call needs besides the text that is tried, for the tools that need something that exists. */
const GOOD = (version: string): Record<string, Record<string, unknown>> => ({
  find_relationship: { a: 'gus', b: 'ada' },
  update_person: { personId: 'gus', summary: 'What the register says', sources: agentSources, changes: [{ op: 'fields', fields: { evidence: 'Read there.' }, sources: agentSources }], dry_run: true },
  add_person: { name: 'Una Voss', relation: { personId: 'gus', relation: 'child' }, sources: agentSources },
  propose_story: { title: 'The mill', markdown: 'They sold the mill.', summary: 'They sell the mill', sources: agentSources },
  update_story: { slug: 'the-alders', version, summary: 'Shorter', sources: agentSources },
  pitch_story: { pitch: 'They sell the mill and walk to the sea.', why: 'Nobody knows why they went that winter.' },
  propose_journey: { journey: { title: 'To York', kind: 'migration', from: 'Leeds', to: 'York', people: [{ id: 'gus' }] }, summary: 'Gus moves to York', sources: agentSources },
  take_action: { id: 'act-retry-page' },
  report_action: { id: 'act-retry-page', answers: ['x'], sources: agentSources },
  report_search: { personId: 'gus', where: 'Tarrow register', terms: 'Alder', result: 'nothing' },
  report_recheck: { id: 'abe', result: 'Nothing found', sources: agentSources },
  get_story: { slug: 'the-alders' },
  decide_review: { decisions: [{ id: 'nothing', decision: 'keep' }] },
  link_account: { account: 'nobody', action: 'link', personId: 'lee' },
  set_account_disabled: { account: 'nobody', disabled: true, reason: 'A test' },
  create_invite: { personId: 'gus', expiresDays: 1 },
  revoke_invite: { id: 'nothing' },
  get_journey: { id: 'nothing' },
  get_action: { id: 'act-retry-page' },
  get_review_set: { ref: 'nothing' },
});

/** The texts inside a change, a record, a journey and a marriage, which their tools read by hand. */
/** Each with the source and the reason it has to have, so that it is read to its end. */
const cited = (list: [Path, unknown][]): [Path, unknown][] => list.map(([at, own]) => [at, { sources: agentSources, note: 'It is nearer.', ...(own as object) }]);
const OPEN: Record<string, (max: number) => [Path, unknown][]> = {
  changes: () => cited([
    ...FIELDS.flatMap((f): [Path, unknown][] => (['born', 'died'].includes(f) ? [[['d'], 0], [['p'], 0]] as [Path, unknown][] : [[[], 0]] as [Path, unknown][]).map(([more]) => [['fields', f, ...more], { op: 'fields' }])),
    ...Object.entries(OPS).flatMap(([op, keys]) => keys.map((k): [Path, unknown] => [[k], { op }])),
    ...Object.entries(ITEM_KEYS).flatMap(([type, keys]) => keys.map((k): [Path, unknown] => [['item', k], { op: 'life-add', item: { type, title: 'Work', place: 'Leeds' } }])),
    [['note'], { op: 'fields', fields: { evidence: 'Read there.' } }],
    [['name', 'full'], { op: 'name-add', name: { kind: 'married' } }],
    [['other', 'personId'], { op: 'connection-add', relation: 'child' }],
    ...['name', 'born', 'died'].map((k): [Path, unknown] => [['other', 'newPerson', k], { op: 'connection-add', relation: 'child', other: { newPerson: { name: 'Una Voss' } } }]),
    ...['title', 'from', 'to', 'depart', 'arrive', 'means', 'vessel', 'route', 'summary'].map((k): [Path, unknown] => [['journey', k], { op: 'journey-edit', id: 'j1' }]),
    [['sources', 0, 'url'], { op: 'fields', fields: { evidence: 'Read there.' }, sources: [{ title: 'A page', says: 'It says so.', read: 'image' }] }],
    [['sources', 0, 'citation'], { op: 'fields', fields: { evidence: 'Read there.' }, sources: [{ title: 'A book' }] }],
    [['sources', 0, 'quote'], { op: 'fields', fields: { evidence: 'Read there.' }, sources: agentSources }],
  ]),
  records: () => cited([...PROPOSABLE_FACTS.flatMap((type) => FACTS[type].cols.map((c): [Path, unknown] => [[c.f], { type, title: 'Smith', full: 'Una Voss' }])), ...['summary', 'details'].map((k): [Path, unknown] => [[k], { type: 'occupation', title: 'Smith' }])]),
  journey: () => [...['title', 'kind', 'from', 'to', 'depart', 'arrive', 'means', 'vessel', 'route', 'summary', 'evidence', 'grade'].map((k): [Path, unknown] => [[k], { title: 'To York', kind: 'migration', from: 'Leeds', to: 'York', people: [{ id: 'gus' }] }]), [['people', 0, 'age'], { title: 'To York', people: [{ id: 'gus' }] }], [['stops', 0, 'place'], { title: 'To York', people: [{ id: 'gus' }] }]],
  start: () => [[['d'], {}], [['p'], {}]],
  end: () => [[['d'], {}], [['reason'], {}]],
};

describe('what an assistant sends', () => {
  it('every text a tool takes has a longest length in its schema, and so has every text of an open object', () => {
    for (const t of TOOLS) {
      for (const x of textsOf(t.inputSchema as Property)) if (!x.words) expect(x.max, `${t.name} ${x.at.join('.')}`).toBeGreaterThan(0);
      for (const x of openObjects(t.inputSchema as Property)) {
        expect(x.max, `${t.name} ${x.at.join('.')}`).toBeGreaterThan(0);
        expect(Object.keys(OPEN), `say in OPEN what ${t.name} reads in it`).toContain(String(x.at.filter((k) => typeof k === 'string').at(-1)));
      }
      for (const [k, p] of Object.entries((t.inputSchema as Property).properties ?? {})) if (p.type === 'array') expect(p.maxItems, `${t.name} ${k}`).toBeGreaterThan(0);
    }
  });

  it('nothing it can send takes long to read, whichever tool and whichever text', async () => {
    const t = makeApp({ raw: fixtureRaw(), extras: true });
    const admin = await signInAdmin(t);
    const token = (await admin.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
    await lendRights(admin);
    const user = (await t.app.deps.bearerUser({ headers: { authorization: `Bearer ${token}` } } as never))!;
    const good = GOOD((await loadChapters(t.db)).find((c) => c.slug === 'the-alders')!.version);
    const slow: string[] = [];
    const call = async (tool: ToolDefinition, args: Record<string, unknown>, what: string): Promise<string> => {
      const run = () => tool.run(args, { deps: t.app.deps, user }).then(() => '', (e: Error) => (e.name === 'ToolError' ? e.message : Promise.reject(Object.assign(e, { message: `${what}: ${e.message}` }))));
      const from = performance.now();
      const said = await run();
      // (one that took long is asked again, against how busy the machine is: something else may have had the processor)
      if (performance.now() - from > LIMIT_MS) {
        const limit = bound(LIMIT_MS);
        const ms = await best(limit, run);
        if (ms > limit) slow.push(`${what}: ${Math.round(ms)} ms`);
      }
      // (what was taken does not stand in the way of the next)
      if (!tool.readOnly && !said) for (const table of ['suggestion_source', 'suggestion', 'change_set', 'record_search']) await t.db.execute(`DELETE FROM fh.${table}`).catch(() => 0);
      return said;
    };
    let tried = 0;
    for (const tool of TOOLS) {
      const schema = tool.inputSchema as Property;
      const base = good[tool.name] ?? (schema.properties?.id ? { id: 'gus' } : {});
      const all = [
        ...textsOf(schema).filter((x) => !x.words).map((x) => ({ at: x.at, max: x.max!, base: filled(schema, base, x.at) })),
        ...openObjects(schema).flatMap((o) => OPEN[String(o.at.filter((k) => typeof k === 'string').at(-1))]!(o.max!).map(([more, own]) => ({ at: [...o.at, ...more], max: o.max!, base: put(base, o.at, own) }))),
      ];
      for (const { at, max, base: around } of all) {
        const what = `${tool.name} ${at.join('.')}`;
        for (const text of slowTexts(max)) {
          await call(tool, put(around, at, text), `${what} ${JSON.stringify(text.slice(0, 12))}`);
          tried++;
        }
        expect(await call(tool, put(around, at, 'x'.repeat(max + 1)), `${what}, one too long`), what).toContain('too long');
      }
    }
    expect(slow).toEqual([]);
    expect(tried).toBeGreaterThan(1000);
  }, 600_000);

  it('what reads a name and an empty value is quick by itself too, however long the text', async () => {
    const t = makeApp({ raw: fixtureRaw() });
    const snap = await t.app.deps.tree.get();
    for (const text of slowTexts(100_000)) {
      const limit = bound(LIMIT_MS);
      const ms = await best(limit, () => {
        findPerson(snap, text);
        normalizeArgs({ id: text, full: text }, TOOLS.find((x) => x.name === 'get_person')!);
      });
      expect(ms, JSON.stringify(text.slice(0, 10))).toBeLessThan(limit);
    }
  });

  it('a call is refused in words that say what fits, before the tool runs', async () => {
    const t = makeApp({ raw: fixtureRaw(), extras: true });
    const admin = await signInAdmin(t);
    const token = (await admin.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
    const user = (await t.app.deps.bearerUser({ headers: { authorization: `Bearer ${token}` } } as never))!;
    const say = (name: string, args: Record<string, unknown>): Promise<string> => TOOLS.find((x) => x.name === name)!.run(args, { deps: t.app.deps, user }).then((r) => JSON.stringify(r), (e: Error) => e.message);
    const deep = JSON.parse(`${'['.repeat(400)}${']'.repeat(400)}`);
    for (const [name, args, says] of [
      ['get_person', {}, '"id" is required'],
      ['get_person', { id: ['gus'] }, '"id" must be a string'],
      ['get_person', { id: '(1'.repeat(2000) }, '"id" is too long (at most 200 characters)'],
      ['get_research_scope', { personIds: Array.from({ length: 51 }, () => 'gus') }, 'a list of at most 50'],
      ['get_ancestors', { id: 'gus', generations: 2.5 }, 'whole number'],
      ['update_person', { personId: 'gus', summary: 'A change', sources: [{ title: 'A', page: 3 }], changes: [] }, 'has an unknown field "page"'],
      ['update_person', { personId: 'gus', summary: 'A change', sources: agentSources, changes: [{ op: 'fields', fields: deep }] }, 'holds more in one another'],
      ['update_person', { personId: 'gus', summary: 'A change', sources: agentSources, changes: [{ op: 'picture-add', people: Array.from({ length: 201 }, (_, i) => `p${i}`) }] }, 'a list of at most 200'],
      ['report_recheck', { id: 'abe', item: 51, result: 'Nothing', sources: agentSources }, '"item" must be from 1 to 50'],
    ] as const) expect(await say(name, args), `${name} ${says}`).toContain(says);
    // a read tool gives all it has for a number past the most it gives, and reads what it always read
    expect(JSON.parse(await say('search_people', { query: 'alder', limit: 5000 })).returned).toBeGreaterThan(3);
    expect(JSON.parse(await say('get_person', { id: 'Gus Alder (1950 – 2020)' })).person.id).toBe('gus');
  });
});
