/* npx tsx --test web/src/tree3d.test.ts   (the shape of the Home tree: web/src/tree3d-shape.ts)

   Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTree, genOf, hitTest, placeLabels, project, yawToFront } from './tree3d-shape.ts';
import type { Camera, TreeAncestor, TreeData, V3 } from './tree3d-shape.ts';

/** a full pedigree of `gens` generations above the root (Ahnentafel 2 … 2^(gens+1) - 1) */
function pedigree(gens: number, skip: (ahn: number) => boolean = () => false): TreeAncestor[] {
  const out: TreeAncestor[] = [];
  for (let n = 2; n < Math.pow(2, gens + 1); n++) {
    let k = n, gone = false;
    while (k >= 2) { if (skip(k)) { gone = true; break; } k = Math.floor(k / 2); }
    if (!gone) out.push({ id: 'a' + n, name: 'Ancestor ' + n, years: '', ahn: n });
  }
  return out;
}
const data = (ancestors: TreeAncestor[], maxGen = 6, extra: Partial<TreeData> = {}): TreeData => ({ root: { id: 'root-1', name: 'Ada Example', years: '1990 – now' }, ancestors, descendants: [], maxGen, ...extra });

test('genOf: the generation of an Ahnentafel number, past 32 bits too', () => {
  assert.equal(genOf(1), 0);
  assert.equal(genOf(2), 1);
  assert.equal(genOf(3), 1);
  assert.equal(genOf(7), 2);
  assert.equal(genOf(8), 3);
  assert.equal(genOf(Math.pow(2, 40)), 40);
  assert.equal(genOf(Math.pow(2, 41) - 1), 40);
});

test('buildTree: a node for the trunk and for every ancestor drawn, by generation, with sides', () => {
  const m = buildTree(data(pedigree(3)));
  assert.equal(m.gens, 3);
  assert.equal(m.nodes.filter((n) => n.kind === 'self').length, 1);
  const anc = m.nodes.filter((n) => n.kind === 'anc');
  assert.equal(anc.length, 2 + 4 + 8);
  for (const n of anc) assert.equal(n.gen, genOf(n.ahn));
  /* the father's line is side 0, the mother's side 1 */
  for (const n of anc) assert.equal(n.side, Math.floor(n.ahn / Math.pow(2, n.gen - 1)) === 2 ? 0 : 1, 'ahn ' + n.ahn);
  /* each person sits farther out than their child, and above the ground */
  const at = new Map(m.nodes.map((n) => [n.ahn, n.pos] as [number, V3]));
  for (const n of anc) {
    const child = at.get(Math.floor(n.ahn / 2))!, r = (p: V3): number => Math.hypot(p[0], p[1] - 0.62, p[2]);
    assert.ok(r(n.pos) > r(child) - 1e-9 || n.gen === 1, 'ahn ' + n.ahn + ' is beyond its child');
    assert.ok(n.pos[1] > 0, 'ahn ' + n.ahn + ' above the ground');
  }
});

test('buildTree: deterministic for a person, different for another', () => {
  const a = buildTree(data(pedigree(4))), b = buildTree(data(pedigree(4)));
  assert.deepEqual(a, b);
  const c = buildTree(data(pedigree(4), 6, { root: { id: 'root-2', name: 'Bo Example', years: '' } }));
  assert.notDeepEqual(a.nodes.map((n) => n.pos), c.nodes.map((n) => n.pos));
});

test('buildTree: past maxGen only counted, as leaves on the tip they go on from', () => {
  const m = buildTree(data(pedigree(7), 5));
  assert.equal(m.gens, 5);
  assert.ok(m.nodes.every((n) => n.gen <= 5));
  const tips = m.nodes.filter((n) => n.gen === 5);
  assert.equal(tips.length, 32);
  /* each generation-5 tip has 2 + 4 ancestors beyond it (generations 6 and 7) */
  for (const t of tips) assert.equal(t.more, 6);
  assert.equal(m.nodes.filter((n) => n.gen < 5).reduce((s, n) => s + n.more, 0), 0);
  assert.ok(m.leaves.length >= tips.length * 5, 'a cluster of leaves on every tip that goes on');
  /* a line that ends inside the drawing has no leaves: a record that stops at 3 generations is bare */
  assert.equal(buildTree(data(pedigree(3), 5)).leaves.length, 0);
});

test('buildTree: a missing parent leaves a stub, not a person; leads are marked', () => {
  const anc = pedigree(2, (n) => n === 3); /* no mother, nor her parents */
  anc.push({ id: 'lead-6', name: 'Maybe Example', years: '', ahn: 5, lead: true });
  const m = buildTree(data(anc.filter((a) => a.ahn !== 5).concat(anc.filter((a) => a.id === 'lead-6'))));
  assert.deepEqual(m.nodes.filter((n) => n.kind === 'anc').map((n) => n.ahn).sort((x, y) => x - y), [2, 4, 5]);
  assert.equal(m.nodes.find((n) => n.ahn === 5)!.lead, true);
  assert.equal(m.nodes.find((n) => n.ahn === 4)!.lead, false);
  assert.ok(m.limbs.some((l) => l.lead), 'the lead’s limb is drawn as a lead');
});

test('buildTree: few ancestors still grow a crown; none at all still stands', () => {
  const parents = buildTree(data(pedigree(1)));
  assert.equal(parents.nodes.filter((n) => n.kind === 'anc').length, 2);
  assert.ok(parents.limbs.filter((l) => l.kind === 'twig').length >= 10, 'bare twigs fill the crown');
  assert.ok(parents.limbs.filter((l) => l.kind === 'root').length >= 6, 'plain roots hold it up');
  const none = buildTree(data([]));
  assert.equal(none.gens, 0);
  assert.equal(none.nodes.length, 1);
  assert.ok(none.limbs.some((l) => l.kind === 'trunk') && none.limbs.some((l) => l.kind === 'twig'));
  /* thickness: a limb never starts thicker than the trunk, and the trunk tapers */
  for (const m of [parents, buildTree(data(pedigree(6)))]) {
    const trunk = m.limbs.find((l) => l.kind === 'trunk')!;
    assert.ok(trunk.pts[3] > trunk.pts[trunk.pts.length - 1]);
    for (const l of m.limbs) if (l.kind !== 'trunk') assert.ok(l.pts[3] <= trunk.pts[trunk.pts.length - 1] + 1e-9);
  }
});

test('buildTree: children and grandchildren are roots, below the ground', () => {
  const m = buildTree(data(pedigree(2), 6, { descendants: [
    { id: 'k1', name: 'Kid One', years: '', gen: -1 }, { id: 'k2', name: 'Kid Two', years: '', gen: -1 },
    { id: 'g1', name: 'Grand One', years: '', gen: -2, via: 'k1' }, { id: 'g2', name: 'Grand Two', years: '', gen: -2, via: 'nobody' },
  ] }));
  const desc = m.nodes.filter((n) => n.kind === 'desc');
  assert.deepEqual(desc.map((n) => n.id), ['k1', 'g1', 'k2']); /* a grandchild without a drawn parent is left out */
  for (const n of desc) assert.ok(n.pos[1] < 0);
  assert.ok(m.nodes.find((n) => n.id === 'g1')!.pos[1] < m.nodes.find((n) => n.id === 'k1')!.pos[1]);
  assert.ok(m.bounds.ymin < -0.5 && m.bounds.ymax > 1 && m.bounds.rxz > 1);
});

const cam = (over: Partial<Camera> = {}): Camera => ({ yaw: 0, pitch: 0, dist: 5, f: 500, cx: 200, cy: 150, y0: 0, ...over });

test('project: centre, perspective and the turn', () => {
  const c = project([0, 0, 0], cam());
  assert.deepEqual([c.x, c.y, c.z, c.s], [200, 150, 5, 100]);
  /* up is up on screen; nearer is larger */
  assert.ok(project([0, 1, 0], cam()).y < 150);
  const near = project([1, 0, -1], cam()), far = project([1, 0, 1], cam());
  assert.ok(near.s > far.s && near.z < far.z && near.x - 200 > far.x - 200);
  /* a quarter turn brings +x to the front */
  const turned = project([1, 0, 0], cam({ yaw: yawToFront([1, 0, 0]) }));
  assert.ok(Math.abs(turned.x - 200) < 1e-9 && Math.abs(turned.z - 4) < 1e-9);
  /* looking down: the far side rises on screen */
  assert.ok(project([0, 0, 1], cam({ pitch: 0.3 })).y < project([0, 0, -1], cam({ pitch: 0.3 })).y);
});

test('yawToFront: any point of the crown, brought to face the camera', () => {
  for (const p of [[1, 0.5, 0], [0, 1, 1], [-1, 0, -1], [0.3, 2, -0.8]] as V3[]) {
    const q = project(p, cam({ yaw: yawToFront(p) })), r = Math.hypot(p[0], p[2]);
    assert.ok(Math.abs(q.x - 200) < 1e-6, 'centred');
    assert.ok(Math.abs(q.z - (5 - r)) < 1e-6, 'nearest');
  }
});

test('hitTest: nearest within reach, the one in front on a tie, none when far', () => {
  const marks = [{ x: 10, y: 10, r: 4, z: 5 }, { x: 14, y: 10, r: 4, z: 3 }, { x: 100, y: 100, r: 4, z: 5 }];
  assert.equal(hitTest(marks, 10, 10, 6), 0);
  assert.equal(hitTest(marks, 12, 10, 6), 1, 'equally near: the nearer to the eye');
  assert.equal(hitTest(marks, 103, 101, 6), 2);
  assert.equal(hitTest(marks, 60, 60, 6), -1);
  assert.equal(hitTest([], 0, 0, 6), -1);
});

test('placeLabels: in order, inside, never overlapping, at most max', () => {
  const boxes = [{ x: 10, y: 10, w: 50, h: 20 }, { x: 30, y: 15, w: 50, h: 20 }, { x: 10, y: 40, w: 50, h: 20 }, { x: 390, y: 10, w: 50, h: 20 }, { x: 100, y: 100, w: 20, h: 10 }];
  assert.deepEqual(placeLabels(boxes, 400, 300, 10), [0, 2, 4]);
  assert.deepEqual(placeLabels(boxes, 400, 300, 2), [0, 2]);
});
