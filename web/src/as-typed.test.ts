/* npx tsx --test web/src/as-typed.test.ts   (a question asked while somebody types: web/src/as-typed.ts) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { asTyped } from './as-typed.ts';

/* a clock moved by hand, and a server whose answers come when the test says */
function bench() {
  let at = 0, n = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  const clock = { now: () => at, later: (fn: () => void, ms: number) => { due.set(++n, { at: at + ms, fn }); return n; }, cancel: (h: unknown) => { due.delete(h as number); } };
  const pass = (ms: number): void => { at += ms; [...due].filter(([, d]) => d.at <= at).forEach(([k, d]) => { due.delete(k); d.fn(); }); };
  const sent: { q: string; yes: (r: string) => void; no: () => void }[] = [], shown: string[] = [];
  const typed = asTyped<string, string>({ pause: 150, clock, key: (q) => q.trim(), show: (r) => { shown.push(r); }, ask: (q) => new Promise((yes, no) => { sent.push({ q, yes, no: () => { no(new Error('no')); } }); }) });
  return { typed, sent, shown, pass, soon: () => new Promise((r) => { setImmediate(r); }) };
}

test('asked once the typing pauses, not for each key', async () => {
  const { typed, sent, shown, pass, soon } = bench();
  for (const q of ['J', 'Jo', 'Joh', 'John']) { typed.typed(q); pass(100); }
  assert.equal(sent.length, 0);
  pass(50);
  assert.deepEqual(sent.map((s) => s.q), ['John']);
  sent[0].yes('the Johns'); await soon();
  assert.deepEqual(shown, ['the Johns']);
  /* the same again (a space at the end, the field left): it is up already, and stays as it is */
  typed.typed('John '); pass(1000);
  assert.equal(sent.length, 1);
  assert.deepEqual(shown, ['the Johns']);
  /* something else and back again before that was asked: shown again, at once */
  typed.typed('Joan'); typed.typed('John'); pass(1000);
  assert.equal(sent.length, 1);
  assert.deepEqual(shown, ['the Johns', 'the Johns']);
});

test('a slow answer to "Jo" never takes the place of the list for "John", whichever comes first', async () => {
  for (const order of [[0, 1], [1, 0]]) {
    const { typed, sent, shown, pass, soon } = bench();
    typed.typed('Jo'); pass(150);
    typed.typed('John'); pass(150);
    for (const i of order) { sent[i].yes(sent[i].q); await soon(); }
    assert.deepEqual(shown, ['John']);
    assert.equal(typed.answer('Jo'), undefined);
    assert.equal(typed.answer('John'), 'John');
  }
  /* nor while "John" has been typed and not asked yet */
  const { typed, sent, shown, pass, soon } = bench();
  typed.typed('Jo'); pass(150); typed.typed('John');
  sent[0].yes('Jo'); await soon();
  assert.deepEqual(shown, []);
});

test('whoever acts on it waits for the answer to exactly this', async () => {
  const { typed, sent, shown, pass, soon } = bench();
  typed.typed('Jo'); pass(150);
  typed.typed('John');
  /* pressed before the pause was over: asked now, once */
  assert.equal(typed.answer('John'), undefined);
  let got = '';
  const p = typed.settled('John').then((r) => { got = r; });
  pass(1000);
  assert.deepEqual(sent.map((s) => s.q), ['Jo', 'John']);
  sent[0].yes('Jo'); await soon();
  assert.equal(got, '');
  sent[1].yes('John'); await p;
  assert.equal(got, 'John');
  assert.deepEqual(shown, ['John']);
  /* here already: nothing more is asked */
  assert.equal(await typed.settled('John'), 'John');
  /* on its way already: joined */
  typed.typed('Joan'); pass(150);
  const q = typed.settled('Joan');
  assert.equal(sent.length, 3);
  sent[2].yes('Joan');
  assert.equal(await q, 'Joan');
});

test('a question that failed was not answered: it is asked again', async () => {
  const { typed, sent, shown, pass, soon } = bench();
  typed.typed('John'); pass(150);
  sent[0].no(); await soon();
  assert.equal(typed.answer('John'), undefined);
  const p = typed.settled('John');
  sent[1].no();
  await assert.rejects(p);
  const again = typed.settled('John');
  sent[2].yes('John');
  assert.equal(await again, 'John');
  assert.deepEqual(shown, ['John']);
});

test('nothing is shown or remembered of a form that was closed', async () => {
  const { typed, sent, shown, pass, soon } = bench();
  typed.typed('John'); pass(150); typed.drop();
  sent[0].yes('John'); await soon();
  assert.deepEqual([shown, typed.answer('John')], [[], undefined]);
  typed.typed('Joan'); typed.drop(); pass(500);
  assert.equal(sent.length, 1);
});
