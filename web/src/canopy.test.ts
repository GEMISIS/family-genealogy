/* npx tsx --test web/src/canopy.test.ts   (the fan chart completed under a reader: nothing they hold on to is let go).
   The canvas and the window are stand-ins: no page here, and nothing is looked at but where things are. */
import test from 'node:test';
import assert from 'node:assert/strict';

interface Person { id: string; ahn: number; name: string; years: string; status: string }
interface Spot { x: number; y: number; along: number; across: number }
interface Chart {
  setData(p: Person[], gens?: number): void; fill(p: Person[]): Promise<void>; select(id: string | null): void; mark(id: string | null): void;
  zoomTo(id: string): void; zoomBy(f: number): void; view(): { k: number; fit: number; explore: boolean; moving: boolean }; spot(id: string): Spot | null; stats(): { people: number; generations: number }; destroy(): void;
}
type Listener = (e: Record<string, unknown>) => void;

const g = globalThis as Record<string, unknown>;
const hears = () => { const on: Record<string, Listener[]> = {}; return { addEventListener: (k: string, f: Listener) => { (on[k] ||= []).push(f); }, removeEventListener: () => {}, tell: (k: string, e: Record<string, unknown>) => { (on[k] || []).forEach((f) => { f(e); }); } }; };
let frames: ((t: number) => void)[] = [];
g.window = { ...hears(), devicePixelRatio: 1, setTimeout };
g.document = { ...hears(), hidden: false, documentElement: {}, activeElement: null };
g.getComputedStyle = () => ({ getPropertyValue: () => '' });
g.requestAnimationFrame = (f: (t: number) => void) => frames.push(f);
g.cancelAnimationFrame = () => { frames = []; };

async function chart(): Promise<{ c: Chart; canvas: ReturnType<typeof hears> }> {
  const pen = new Proxy({} as Record<string, unknown>, { get: (t, k) => (k === 'measureText' ? (s: string) => ({ width: s.length * 6 }) : k in t ? t[k as string] : () => {}), set: (t, k, x) => { t[k as string] = x; return true; } });
  const canvas = Object.assign(hears(), { getContext: () => pen, isConnected: true, width: 0, height: 0, classList: { add() {}, remove() {}, toggle() {} }, getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {}, releasePointerCapture() {} });
  const stage = Object.assign(hears(), { clientWidth: 1000, clientHeight: 600, contains: () => false });
  const { create } = await import(new URL('./canopy.ts', import.meta.url).href) as { create(o: unknown): Chart };
  return { c: create({ stage, canvas, reduced: () => true }), canvas };
}
/* the mother's half is much the deeper one, so completing the chart takes room from the father's */
const person = (ahn: number): Person => ({ id: 'n' + ahn, ahn, name: 'Alder Voss ' + ahn, years: '', status: 'confirmed' });
const all: Person[] = [];
for (let n = 1; n < 1024; n++) if (n < 32 || (n >> (Math.floor(Math.log2(n)) - 1)) === 3) all.push(person(n));
const some = all.slice(0, 40);
const tick = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
/* choosing or marking somebody asks for a frame only when it is a change */
const changes = (f: () => void): boolean => { while (frames.length) frames.splice(0).forEach((x) => { x(performance.now()); }); f(); return frames.length > 0; };
const near = (a: Spot | null, b: Spot | null, say: string, within = 0.01): void => { assert.ok(a && b && Math.hypot(a.x - b.x, a.y - b.y) < within, say + ': ' + JSON.stringify([a, b])); };

test('the chosen person stays chosen, at the same scale and in the same place', async () => {
  const { c } = await chart();
  c.setData(some, 9);
  c.zoomTo('n9'); c.select('n9');
  const was = c.spot('n9'), k = c.view().k;
  assert.ok(c.view().explore);
  await c.fill(all);
  assert.equal(c.stats().people, all.length);
  assert.equal(c.view().k, k);
  near(c.spot('n9'), was, 'the wedge moved');
  assert.equal(changes(() => { c.select('n9'); }), false, 'they are not chosen any more');
  assert.ok(Math.abs((c.spot('n9') as Spot).along - (was as Spot).along) > 1, 'the wedge did get another share of the angle');
  c.destroy();
});

test('without a choice, the person the keyboard is on is what stays put; else the middle of the stage', async () => {
  const { c } = await chart();
  c.setData(some, 9); c.zoomTo('n12'); c.mark('n12');
  const was = c.spot('n12');
  await c.fill(all);
  near(c.spot('n12'), was, 'the marked wedge moved');
  assert.equal(changes(() => { c.mark('n12'); }), false, 'they are not marked any more');
  c.setData(some, 9); c.zoomTo('n20'); c.mark(null);
  const mid = c.spot('n20');
  await c.fill(all);
  near(c.spot('n20'), mid, 'the wedge in the middle moved', 1);
  c.destroy();
});

test('a chart seen whole is still seen whole, and is as if it had been drawn so at once', async () => {
  const { c } = await chart();
  c.setData(some, 9);
  assert.equal(c.stats().generations, 9, 'the rings to come are there from the start');
  c.select('n5');
  await c.fill(all);
  assert.equal(c.view().explore, false);
  const at = c.spot('n50'), k = c.view().k;
  c.setData(all);
  near(c.spot('n50'), at, 'another layout');
  assert.equal(c.view().k, k);
  c.destroy();
});

test('nothing is laid out again under a finger: it waits until the finger is lifted', async () => {
  const { c, canvas } = await chart();
  c.setData(some, 9); c.zoomTo('n9');
  canvas.tell('pointerdown', { pointerId: 1, pointerType: 'touch', button: 0, clientX: 300, clientY: 200 });
  let done = false;
  const filled = c.fill(all).then(() => { done = true; });
  await tick(250);
  assert.equal(done, false);
  assert.equal(c.stats().people, some.length);
  canvas.tell('pointermove', { pointerId: 1, pointerType: 'touch', clientX: 340, clientY: 230 });
  canvas.tell('pointerup', { pointerId: 1, pointerType: 'touch', clientX: 340, clientY: 230, timeStamp: performance.now() });
  await filled;
  assert.equal(c.stats().people, all.length);
  c.destroy();
});

test('a chart taken away does not keep anyone waiting', async () => {
  const { c, canvas } = await chart();
  c.setData(some, 9);
  canvas.tell('pointerdown', { pointerId: 1, pointerType: 'touch', button: 0, clientX: 300, clientY: 200 });
  const filled = c.fill(all);
  c.destroy();
  await filled;
  await c.fill(all);
});
