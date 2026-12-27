/* npx tsx --test web/src/people-core.test.ts   (the people the browser holds: web/src/people-core.ts)

   Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { heldNames } from './nav-core.ts';
import { PEOPLE_KEPT, people } from './people-core.ts';
import type { Everyone, Teaching } from './people-core.ts';
import type { LightPerson, PersonView } from './types.ts';

/* The record as a stand-in server has it: `rev` goes up with each write, and what someone is to whoever looks is
   written "<as>'s <id>". `log` keeps each request. */
function server(ids: string[]) {
  const s = {
    rev: 1, ids, log: [] as { words: string[]; as: string | null }[], hold: null as Promise<void> | null,
    view: (id: string, as: string): PersonView => ({ id, name: id + ' ' + s.rev, bp: '', slug: id + '-rowan', parents: [], spouses: [], children: id === 'gus' ? ['abe', 'bea'] : [], rel: id === as ? '' : as + '’s ' + id, side: 'p', ...(id === 'abe' ? { ahn: 4, gen: 2, leadChildren: ['sam'], stepChildren: ['mia'] } : {}) }),
    answer(words: string[], as: string | null): Teaching {
      const eye = as || 'kit', found = Object.fromEntries(words.flatMap((w) => { const id = w.replace(/-rowan$/, ''); return s.ids.includes(id) ? [[w, id]] : []; }));
      return { rev: s.rev, as: eye, people: [...new Set(Object.values(found))].map((id) => s.view(id, eye)), found, missing: words.filter((w) => !(w in found)) };
    },
    all: async (): Promise<Everyone> => { const now = { people: s.ids.map((id): LightPerson => ({ id, name: id + ' ' + s.rev, q: id, bp: '', nsrc: 3, side: 'm', gen: 0, rel: 'root', parents: id === 'abe' ? ['gus'] : [], spouses: [] })), media: [], rev: s.rev }; if (s.hold) await s.hold; return now; },
  };
  const names = heldNames();
  const c = people(async (words, as) => { s.log.push({ words, as }); const a = s.answer(words, as); if (s.hold) await s.hold; return a; }, names, () => { });
  const meta = (): Teaching => ({ rev: s.rev, as: 'kit', you: s.view('kit', 'kit'), roots: [s.view('kit', 'kit')] });
  return { s, c, names, meta };
}
const FEW = ['kit', 'gus', 'abe', 'bea', 'hal', 'val', 'tom', 'ivy', 'ned', 'sam', 'mia'];

test('people asked for in one breath go out together, each once, and are held when the wait is over', async () => {
  const { s, c } = server(FEW);
  await Promise.all([c.need(['gus', 'abe']), c.need(['abe', 'hal']), c.need(['gus'])]);
  assert.deepEqual(s.log, [{ words: ['gus', 'abe', 'hal'], as: null }]);
  assert.equal(c.P.gus.name, 'gus 1');
  assert.deepEqual(c.KIDS.gus, ['abe', 'bea']);
  assert.deepEqual([c.leadKids('abe'), c.stepKids('abe'), c.leadKids('gus')], [['sam'], ['mia'], []]);
  /* held: nothing more is asked, not even with a word of an address */
  assert.equal(c.ready(['gus', 'abe-rowan']), true);
  await c.need(['gus', 'abe-rowan']);
  assert.equal(s.log.length, 1);
});

test('someone already on their way is not asked for again', async () => {
  const { s, c } = server(FEW);
  let go = (): void => { };
  s.hold = new Promise<void>((r) => { go = r; });
  const one = c.need(['gus']);
  await Promise.resolve(); await Promise.resolve();
  const two = c.need(['gus', 'hal']);
  go();
  await Promise.all([one, two]);
  assert.deepEqual(s.log.map((x) => x.words), [['gus'], ['hal']]);
  assert.ok(c.P.gus && c.P.hal);
});

test('at most a hundred words a request, four requests at once, and never too long an address', async () => {
  const many = Array.from({ length: 950 }, (_, i) => 'person-' + i), { s, c } = server(many);
  await c.need(many);
  assert.deepEqual(s.log.map((x) => x.words.length), [100, 100, 100, 100, 100, 100, 100, 100, 100, 50]);
  assert.equal(Object.keys(c.P).length, 950);
  const long = Array.from({ length: 100 }, (_, i) => 'x'.repeat(76) + '-' + (100 + i)), b = server(long);
  await b.c.need(long);
  assert.ok(b.s.log.length > 1 && b.s.log.every((x) => x.words.join(',').length <= 4000));
  assert.equal(Object.keys(b.c.P).length, 100);
});

test('a slug is a way to a person: it resolves to the id, and the id to the slug', async () => {
  const { s, c, names } = server(FEW);
  assert.equal(names.id('gus-rowan'), 'gus-rowan');
  await c.need(['gus-rowan']);
  assert.deepEqual(s.log[0].words, ['gus-rowan']);
  assert.equal(names.id('gus-rowan'), 'gus');
  assert.equal(names.slug('gus'), 'gus-rowan');
});

test('absent only when the server said so, and only until the record changes', async () => {
  const { s, c } = server(FEW);
  assert.equal(c.absent('nobody'), false);
  assert.equal(c.absent('gus'), false, 'not asked for is not absent');
  await c.need(['nobody', 'gus', 'no one, really']);
  assert.deepEqual(s.log[0].words, ['nobody', 'gus'], 'a word with a comma could only be taken apart');
  assert.deepEqual(['nobody', 'gus', 'hal', 'no one, really'].map(c.absent), [true, false, false, true]);
  assert.equal(c.ready(['nobody']), true);
  s.ids = [...FEW, 'nobody']; s.rev = 2; c.stale();
  await c.need(['nobody']);
  assert.equal(c.absent('nobody'), false);
  assert.equal(c.P.nobody.name, 'nobody 2');
});

test('a newer record: what is held still shows, and is asked for again at the next need', async () => {
  const { s, c } = server(FEW);
  await c.need(['gus', 'hal']);
  s.rev = 2;
  c.learn({ rev: 2, as: 'kit', people: [s.view('hal', 'kit')] });
  assert.equal(c.P.gus.name, 'gus 1');
  assert.equal(c.seen('gus', 'kit')?.rel, 'kit’s gus');
  assert.equal(c.ready(['hal']), true);
  assert.equal(c.ready(['gus']), false);
  await c.need(['gus', 'hal']);
  assert.deepEqual(s.log.map((x) => x.words), [['gus', 'hal'], ['gus']]);
  assert.equal(c.P.gus.name, 'gus 2');
  /* an answer read from an older record teaches nothing about someone held from a newer one */
  s.rev = 1;
  c.learn({ rev: 1, as: 'kit', people: [s.view('gus', 'kit')] });
  assert.equal(c.P.gus.name, 'gus 2');
});

test('someone taken out of the record goes when they are asked for again', async () => {
  const { s, c, names } = server(FEW);
  await c.need(['gus']);
  s.ids = FEW.filter((x) => x !== 'gus'); s.rev = 2; c.stale();
  assert.ok(c.P.gus, 'not before');
  await c.need(['gus']);
  assert.equal(c.P.gus, undefined);
  assert.equal(c.absent('gus'), true);
  assert.equal(names.id('gus-rowan'), 'gus-rowan');
});

test('what someone is to whoever looks is kept by whoever looks, never on the person', async () => {
  const { s, c, meta } = server(FEW);
  c.learn(meta());
  await c.need(['abe']);
  await c.need(['abe'], 'hal');
  assert.deepEqual(s.log, [{ words: ['abe'], as: null }, { words: ['abe'], as: 'hal' }]);
  assert.equal(c.seen('abe', 'kit')?.rel, 'kit’s abe');
  assert.equal(c.seen('abe', 'hal')?.rel, 'hal’s abe');
  assert.equal(c.seen('abe', 'val'), undefined);
  assert.deepEqual(['rel', 'side', 'gen', 'ahn', 'slug', 'children'].filter((k) => (c.P.abe as unknown as Record<string, unknown>)[k] !== undefined), []);
  /* the member's own view by its name is the usual one */
  assert.equal(c.ready(['abe'], 'kit'), true);
  /* ties are kept the same way */
  c.learn({ rev: 1, as: 'kit', cast: [s.view('abe', 'kit')], tie: null });
  assert.equal(c.tie('abe', 'kit'), null);
  assert.equal(c.tie('abe', 'hal'), undefined);
});

test('everyone is read once for all who ask, and then nobody has to be asked for', async () => {
  const { s, c, names } = server(FEW);
  let reads = 0;
  const load = (): Promise<Everyone> => { reads++; return s.all(); };
  assert.equal(c.whole(), '');
  await Promise.all([c.everyone(load), c.everyone(load)]);
  await c.everyone(load);
  assert.equal(reads, 1);
  assert.equal(c.whole(), 'fresh');
  assert.equal(c.index.length, FEW.length);
  assert.deepEqual(c.KIDS.gus, ['abe']);
  assert.equal(names.slug('gus'), 'gus-1', 'the slugs the index gives');
  await c.need(['gus', 'nobody']);
  assert.equal(s.log.length, 0);
  assert.equal(c.absent('nobody'), true);
});

test('everyone, and a newer record: behind when only seen, stale when a page says so; both are read again', async () => {
  const { s, c } = server(FEW);
  await c.everyone(s.all);
  s.rev = 2;
  c.learn({ rev: 2, as: 'kit', people: [s.view('gus', 'kit')] });
  assert.equal(c.whole(), 'behind');
  /* the entry keeps what only the index knows */
  assert.deepEqual([c.P.gus.name, c.P.gus.q, c.P.gus.side], ['gus 2', 'gus', 'm']);
  assert.equal(c.seen('gus', 'kit')?.rel, 'kit’s gus');
  assert.equal(c.absent('nobody'), false, 'may have been added since');
  await c.everyone(s.all);
  assert.equal(c.whole(), 'fresh');
  assert.equal(c.seen('gus', 'kit'), undefined, 'the index says it as well, and for everyone');
  c.stale();
  assert.equal(c.whole(), 'stale');
  assert.equal(c.P.hal.name, 'hal 2');
});

test('a reading begun before the record changed is not taken for one begun after', async () => {
  const { s, c } = server(FEW);
  let go = (): void => { };
  s.hold = new Promise<void>((r) => { go = r; });
  const before = c.everyone(s.all);
  c.stale(); s.rev = 2;
  const after = c.everyone(s.all);
  go();
  await Promise.all([before, after]);
  assert.equal(c.whole(), 'fresh');
  assert.equal(c.P.gus.name, 'gus 2');
});

test('a failure is told to whoever asked, and the next one asks again', async () => {
  let down = true;
  const names = heldNames(), { s } = server(FEW);
  const c = people(async (words, as) => { if (down) throw new Error('not reachable'); return s.answer(words, as); }, names, () => { });
  await assert.rejects(c.need(['gus']), /not reachable/);
  await assert.rejects(c.everyone(async () => { throw new Error('not reachable'); }), /not reachable/);
  down = false;
  await c.need(['gus']);
  await c.everyone(s.all);
  assert.ok(c.P.gus);
});

test('past five thousand, opening another page lets go of whoever the page being left did not ask for', async () => {
  const many = Array.from({ length: PEOPLE_KEPT + 50 }, (_, i) => 'person-' + i), { s, c, meta, names } = server(['kit', ...many]);
  c.learn(meta());
  await c.need(many.slice(0, 4000));
  c.turn();
  assert.equal(Object.keys(c.P).length, 4001, 'not before there are too many');
  await c.need(many.slice(3900));
  assert.equal(Object.keys(c.P).length, PEOPLE_KEPT + 51, 'nor under the page that is drawing');
  c.turn();
  assert.equal(c.P['person-0'], undefined);
  assert.equal(c.seen('person-0', 'kit'), undefined);
  assert.equal(names.id('person-0-rowan'), 'person-0-rowan');
  assert.ok(c.P['person-3950'], 'asked for by the page being left, though it was held');
  assert.ok(c.P.kit, 'the member and the roots stay');
  assert.equal(c.ready(['person-0']), false);
  await c.need(['person-0']);
  assert.ok(c.P['person-0']);
  assert.ok(s.log.length > 0);
});

test('signed out: nothing is kept, and an answer still on its way is not learnt', async () => {
  const { s, c, meta } = server(FEW);
  c.learn(meta());
  let go = (): void => { };
  s.hold = new Promise<void>((r) => { go = r; });
  const asked = c.need(['gus']), all = c.everyone(s.all);
  await Promise.resolve(); await Promise.resolve();
  c.forget();
  go();
  await Promise.all([asked, all]);
  assert.deepEqual([Object.keys(c.P), c.index, c.whole(), c.rev()], [[], [], '', 0]);
});
