/* npx tsx --test web/src/tree-line.test.ts   (what the Tree page asks for, and how the pages of a line are joined) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ancestorsOf, ancestryTiers } from './ancestry.ts';
import { PED_UP, REST, added, between, parentsShown, readLine, shortcutIds, wholeGens, within } from './tree-line.ts';
import type { AncestorsAnswer, LightPerson } from './types.ts';

/* gus at the centre of a whole tree: the person numbered n has the parents 2n and 2n + 1 */
function whole(gens: number): Map<string, LightPerson> {
  const all = new Map<string, LightPerson>(), id = (n: number): string => (n === 1 ? 'gus' : 'n' + n), last = Math.pow(2, gens + 1);
  for (let n = 1; n < last; n++) all.set(id(n), { id: id(n), name: 'Linden ' + n, sex: n % 2 ? 'F' : 'M', parents: 2 * n < last ? [id(2 * n), id(2 * n + 1)] : [], spouses: [], status: 'confirmed' } as unknown as LightPerson);
  return all;
}
/* the server's side of it; `most`: the page the size limit allows, whatever is asked for */
function server(all: Map<string, LightPerson>, most = Infinity) {
  const s = { rev: 7, all, asked: [] as [string | null, number][], before: (_: number): void => {} };
  const ask = async (after: string | null, limit: number): Promise<AncestorsAnswer> => {
    s.asked.push([after, limit]);
    s.before(s.asked.length);
    const of = (id: string): LightPerson | undefined => s.all.get(id), list = ancestorsOf('gus', false, of), from = after ? list.findIndex((a) => a.id === after) + 1 : 0;
    if (after && !from) throw Object.assign(new Error('after'), { status: 400 });
    const page = list.slice(from, from + Math.min(limit, most)), { proven: _p, ...counts } = ancestryTiers('gus', of);
    return { rev: s.rev, as: 'gus', person: 'gus', summary: { ...counts, earliest: 0 }, total: list.length, ancestors: page, people: [], next: from + page.length < list.length ? page[page.length - 1].id : null };
  };
  return { s, ask };
}
const first = { first: 400, enough: () => true };

test('a small line is one request, and nothing is left to fetch', async () => {
  const { s, ask } = server(whole(3)), line = await readLine(ask, first);
  assert.equal(line.next, null);
  assert.deepEqual([line.list.length, line.total, line.summary.ancestors, line.summary.generations], [14, 14, 14, 3]);
  assert.deepEqual(s.asked, [[null, 400]]);
});

test('a long line is read on from where the first page ended, following next and not the limit', async () => {
  const { s, ask } = server(whole(10), 700), a = await readLine(ask, first);
  assert.equal(a.list.length, 400);
  assert.equal(a.summary.ancestors, 2046);
  assert.equal(wholeGens(a), 7, 'the eighth generation is cut in the middle');
  const all = await readLine(ask, { from: a });
  assert.deepEqual(all.list.map((x) => x.ahn), Array.from({ length: 2046 }, (_, i) => i + 2));
  assert.equal(wholeGens(all), 10);
  assert.deepEqual(s.asked.map((x) => x[1]), [400, REST, REST, REST]);
  assert.equal(added(a.list, all.list)?.length, 1646);
});

test('a record that changes in between is read again from the start', async () => {
  const { s, ask } = server(whole(9)), a = await readLine(ask, first);
  s.before = (n) => { if (n === 2) { s.rev = 8; s.all = whole(9); s.all.delete('n3'); } };
  const all = await readLine(ask, { from: a });
  assert.equal(all.rev, 8);
  assert.equal(all.list.length, 511, 'the father’s half alone');
  assert.equal(all.list.length, all.total);
  assert.equal(added(a.list, all.list), null, 'the first people are not those of the drawing any more');
});

test('the last one read having left the record is a change too; any other failure is passed on', async () => {
  const { s, ask } = server(whole(9)), a = await readLine(ask, first);
  s.before = (n) => { if (n === 2) { s.rev = 8; s.all.delete(a.next as string); } };
  assert.equal((await readLine(ask, { from: a })).rev, 8);
  s.before = () => { throw Object.assign(new Error('offline'), { status: 0 }); };
  await assert.rejects(readLine(ask, { from: a }), /offline/);
});

test('a record that never stops changing is given up', async () => {
  const { s, ask } = server(whole(10)), a = await readLine(ask, first);
  s.before = () => { s.rev++; };
  await assert.rejects(readLine(ask, { from: a }), /kept changing/);
});

test('reading stops as soon as there is enough', async () => {
  const { s, ask } = server(whole(10), 100);
  const line = await readLine(ask, { first: 100, enough: (l) => l.list.some((x) => x.id === 'n150') });
  assert.equal(line.list.length, 200);
  assert.equal(s.asked.length, 2);
});

test('the way back up from an ancestor, nearest to the person at the centre first', () => {
  const list = ancestorsOf('gus', false, (id) => whole(4).get(id));
  assert.deepEqual(between(list, 'n22'), ['n2', 'n5', 'n11']);
  assert.deepEqual(between(list, 'n3'), []);
  assert.equal(between(list, 'hal'), null);
});

test('the pedigree’s generations fit in what it asks for', () => {
  const all = whole(6), list = ancestorsOf('gus', false, (id) => all.get(id));
  assert.equal(within(PED_UP), 30);
  assert.ok(list.slice(0, within(PED_UP)).every((a) => a.gen <= PED_UP));
  assert.equal(list[within(PED_UP)].gen, PED_UP + 1);
  /* everyone it looks for is among them: no second request for a tree like this one */
  const got = list.slice(0, within(PED_UP)), ids = new Set(got.map((a) => a.id));
  assert.deepEqual(parentsShown(all.get('gus') as LightPerson, got, false, (id) => all.get(id)).filter((id) => !ids.has(id)), []);
});

test('possible parents are looked for with the leads shown, and always for the person at the top', () => {
  const p = (id: string, parents: string[], leadParents?: string[]): LightPerson => ({ id, parents, leadParents, spouses: [] }) as unknown as LightPerson;
  const all: Record<string, LightPerson> = { gus: p('gus', ['abe'], ['val']), abe: p('abe', [], ['hal']) }, list = [{ id: 'abe', gen: 1, ahn: 2 }];
  assert.deepEqual(parentsShown(all.gus, list, false, (id) => all[id]), ['abe', 'val']);
  assert.deepEqual(parentsShown(all.gus, list, true, (id) => all[id]), ['abe', 'val', 'hal']);
});

test('the people of the shortcuts, each once', () => {
  const base = { id: 'gus', spouses: [{ id: 'bea' }], parents: ['abe', 'ivy'], leadParents: ['ned'] } as unknown as LightPerson;
  assert.deepEqual(shortcutIds(base, ['kit', 'sam'], ['kit', 'mia']), ['bea', 'abe', 'ivy', 'ned', 'kit', 'sam', 'mia']);
  assert.deepEqual(shortcutIds(null, undefined, ['mia']), ['mia']);
});
