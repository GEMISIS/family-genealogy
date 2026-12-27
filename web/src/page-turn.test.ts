/* npx tsx --test web/src/page-turn.test.ts   (a page that waited is drawn only while it is the page being opened) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { drawWhen } from './page-turn.ts';

/* a stand-in for the router: every page opened takes the next number, and only the last is current */
function router() {
  let seq = 0;
  const drawn: string[] = [];
  return { drawn, open: (name: string, coming: Promise<unknown> | null) => { const n = ++seq; return drawWhen(coming, () => n === seq, (waited) => { drawn.push(name + (waited ? ' after a wait' : '')); }, () => { drawn.push(name + ' failed'); }); } };
}
function later(): { p: Promise<void>; here(): void; lost(): void } {
  let here = (): void => {}, lost = (): void => {};
  const p = new Promise<void>((yes, no) => { here = yes; lost = () => { no(new Error('lost')); }; });
  return { p, here, lost };
}

test('a page that waits for nothing is drawn at once', () => {
  const r = router();
  assert.equal(r.open('home', null), null);
  assert.deepEqual(r.drawn, ['home']);
});

test('a slow load never draws over a page opened since', async () => {
  const r = router(), slow = later(), quick = later();
  const a = r.open('tree', slow.p), b = r.open('photos', quick.p);
  quick.here(); await b;
  slow.here(); await a;
  assert.deepEqual(r.drawn, ['photos after a wait']);
  /* nor over one that had nothing to wait for */
  const again = later(), c = r.open('tree', again.p);
  r.open('account', null);
  again.here(); await c;
  assert.deepEqual(r.drawn, ['photos after a wait', 'account']);
});

test('a failure is the page’s own to show, and only while it is the page', async () => {
  const r = router(), one = later(), two = later();
  const a = r.open('tree', one.p);
  one.lost(); await a;
  assert.deepEqual(r.drawn, ['tree failed']);
  const b = r.open('people', two.p);
  r.open('account', null);
  two.lost(); await b;
  assert.deepEqual(r.drawn, ['tree failed', 'account']);
});
