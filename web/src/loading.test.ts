/* npx tsx --test web/src/loading.test.ts   (the timing rules of the loading indicator: web/src/loading.ts) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { WAIT, deliver, indicatorHtml, track } from './loading-core.ts';
import type { Clock, Painter } from './loading-core.ts';

/* a clock the test moves by hand */
function fakeClock(): Clock & { tick(ms: number): Promise<void> } {
  let now = 0, id = 0;
  const due: { id: number; at: number; fn: () => void }[] = [];
  return {
    now: () => now,
    later: (fn, ms) => { due.push({ id: ++id, at: now + ms, fn }); return id; },
    cancel: (h) => { const i = due.findIndex((d) => d.id === h); if (i >= 0) due.splice(i, 1); },
    async tick(ms) {
      const end = now + ms;
      for (;;) {
        due.sort((a, b) => a.at - b.at);
        const next = due[0];
        if (!next || next.at > end) break;
        due.shift(); now = next.at; next.fn();
        await Promise.resolve();
      }
      now = end;
      for (let i = 0; i < 5; i++) await Promise.resolve();
    },
  };
}
function painter(): Painter & { log: string[] } {
  const log: string[] = [];
  return { log, show: () => { log.push('show'); }, long: () => { log.push('long'); }, hide: () => { log.push('hide'); } };
}
const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

test('an answer within 150 ms shows nothing and is handed on at once', async () => {
  const c = fakeClock(), p = painter(), w = track(p, c);
  await c.tick(100);
  let got = false;
  w.stop().then(() => { got = true; });
  await flush();
  assert.equal(got, true);
  await c.tick(1000);
  assert.deepEqual(p.log, []);
});

test('a cached answer (already resolved) never shows the indicator', async () => {
  const c = fakeClock(), p = painter();
  const out = await deliver(Promise.resolve(7), () => track(p, c).stop());
  assert.equal(out, 7);
  await c.tick(1000);
  assert.deepEqual(p.log, []);
});

test('the indicator shows after 150 ms and stays at least 300 ms', async () => {
  const c = fakeClock(), p = painter(), w = track(p, c);
  await c.tick(149);
  assert.deepEqual(p.log, []);
  await c.tick(1);
  assert.deepEqual(p.log, ['show']);
  await c.tick(50); /* the answer comes 50 ms after it was drawn */
  let got = false;
  w.stop().then(() => { got = true; });
  await c.tick(249);
  assert.equal(got, false, 'still held');
  assert.deepEqual(p.log, ['show']);
  await c.tick(1);
  assert.equal(got, true);
  assert.deepEqual(p.log, ['show', 'hide']);
});

test('an answer after the least time is handed on at once, after the indicator is removed', async () => {
  const c = fakeClock(), p = painter(), w = track(p, c);
  await c.tick(2000);
  const order: string[] = [];
  w.stop().then(() => { order.push('draw:' + p.log.join(',')); });
  await flush();
  assert.deepEqual(order, ['draw:show,hide']);
});

test('after 8 s the words change, once', async () => {
  const c = fakeClock(), p = painter(), w = track(p, c);
  await c.tick(WAIT.long - 1);
  assert.deepEqual(p.log, ['show']);
  await c.tick(1);
  assert.deepEqual(p.log, ['show', 'long']);
  await c.tick(20000);
  assert.deepEqual(p.log, ['show', 'long']);
  await w.stop();
  assert.deepEqual(p.log, ['show', 'long', 'hide']);
});

test('a failure clears the indicator before the error is handed on', async () => {
  const c = fakeClock(), p = painter();
  let fail!: (e: Error) => void;
  const req = new Promise<number>((_, rej) => { fail = rej; });
  const out = deliver(req, track(p, c).stop);
  let seen = '';
  out.then(() => { seen = 'value'; }, (e: Error) => { seen = e.message + ' after ' + p.log.join(','); });
  await c.tick(500);
  fail(new Error('boom'));
  await c.tick(1);
  assert.equal(seen, 'boom after show,hide');
});

test('a fast failure is handed on at once and nothing is drawn', async () => {
  const c = fakeClock(), p = painter();
  const out = deliver(Promise.reject(new Error('no')), track(p, c).stop);
  await assert.rejects(out, /no/);
  await c.tick(1000);
  assert.deepEqual(p.log, []);
});

test('a newer wait on the same box: the old one draws and removes nothing more', async () => {
  const c = fakeClock(), p = painter(), w = track(p, c);
  await c.tick(200);
  w.drop();
  await c.tick(10000);
  await w.stop();
  assert.deepEqual(p.log, ['show']);
});

test('the markup: words in a status region, filled in later; placeholders hidden from screen readers', () => {
  const h = indicatorHtml('Finding the people…', 'rows', 3);
  assert.match(h, /role="status"/);
  assert.match(h, /data-words="Finding the people…"><\/span>/);
  assert.equal((h.match(/class="ld-row"/g) || []).length, 3);
  assert.match(h, /class="ld-skel ld-rows-skel" aria-hidden="true"/);
  assert.doesNotMatch(indicatorHtml('Loading the map…'), /ld-skel/);
  assert.match(indicatorHtml('<b>'), /&lt;b&gt;/);
});

test('a wait that takes over an indicator already up keeps it (no blink) and still holds it 300 ms', async () => {
  const c = fakeClock(), p = painter(), w = track(p, c, WAIT, true);
  assert.equal(w.shown(), true);
  await c.tick(100);
  let got = false;
  w.stop().then(() => { got = true; });
  await c.tick(199);
  assert.equal(got, false);
  await c.tick(1);
  assert.equal(got, true);
  assert.deepEqual(p.log, ['hide'], 'never drawn again, removed once');
});
