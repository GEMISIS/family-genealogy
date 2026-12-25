/* npx tsx --test web/src/tree3d.test.ts   (the shape of the Home tree: web/src/tree3d-shape.ts)

   Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { acornSeed, arc, buildTree, layAcorns, chooseRoots, confirmedAncestors, genOf, hitTest, placeBoxes, placeLabels, project, regionMiddle, yawToFront } from './tree3d-shape.ts';
import type { Camera, LinePerson, TreeAncestor, TreeData, TreePlace, V3 } from './tree3d-shape.ts';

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
const data = (ancestors: TreeAncestor[], maxGen = 6, extra: Partial<TreeData> = {}): TreeData => ({ root: { id: 'root-1', name: 'Ada Example', years: '1990 – now' }, ancestors, places: [], maxGen, ...extra });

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

test('buildTree: a missing parent leaves a stub, not a person', () => {
  const m = buildTree(data(pedigree(2, (n) => n === 3))); /* no mother, nor her parents */
  assert.deepEqual(m.nodes.filter((n) => n.kind === 'anc').map((n) => n.ahn).sort((x, y) => x - y), [2, 4, 5]);
  assert.ok(m.limbs.filter((l) => l.kind === 'twig').length > 0);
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

test('confirmedAncestors: proven links to confirmed parents only; the line stops at the first who is not', () => {
  const people: Record<string, LinePerson> = {
    me: { parents: ['dad', 'mum'] },
    dad: { parents: ['gf', 'gm'], sex: 'M', status: 'confirmed' },
    mum: { parents: ['mgf', 'mgm'], sex: 'F', status: 'probable' }, /* not confirmed: neither she nor her parents are drawn */
    gf: { parents: ['ggf'], sex: 'M', status: 'confirmed' },
    gm: { parents: [], sex: 'F', status: 'confirmed', possible: 1 }, /* reached through a possible parent */
    ggf: { parents: [], sex: 'M', status: 'lead' },
    mgf: { parents: [], sex: 'M', status: 'confirmed' }, mgm: { parents: [], sex: 'F', status: 'confirmed' },
  };
  assert.deepEqual(confirmedAncestors('me', (id) => people[id]), [{ id: 'dad', ahn: 2 }, { id: 'gf', ahn: 4 }]);
  /* the mother's number is 2n + 1 whatever order the parents are listed in; someone met twice keeps the smaller number */
  const twice: Record<string, LinePerson> = {
    me: { parents: ['b', 'a'] }, a: { parents: ['x'], sex: 'M', status: 'confirmed' }, b: { parents: ['x'], sex: 'F', status: 'confirmed' }, x: { parents: [], sex: 'F', status: 'confirmed' },
  };
  assert.deepEqual(confirmedAncestors('me', (id) => twice[id]), [{ id: 'a', ahn: 2 }, { id: 'b', ahn: 3 }, { id: 'x', ahn: 5 }]);
  assert.deepEqual(confirmedAncestors('nobody', () => undefined), []);
});

const pl = (key: string, count: number, from = 0): TreePlace => ({ key, name: key, count, from, at: regionMiddle(key) });

test('chooseRoots: the most ancestors first, then spread out over neighbours', () => {
  /* three neighbouring states with many ancestors, and two far countries with a few */
  const places = [pl('US/TN', 40, 1780), pl('US/KY', 30, 1790), pl('US/NC', 28, 1750), pl('DE/NI', 6, 1700), pl('IE', 3, 1820)];
  const two = chooseRoots(places, 2).map((p) => p.key);
  assert.equal(two[0], 'US/TN');
  assert.ok(two[1] === 'DE/NI' || two[1] === 'IE', 'a far country before a neighbouring state: ' + two.join());
  assert.deepEqual(chooseRoots(places, 9).map((p) => p.key).sort(), places.map((p) => p.key).sort(), 'all of them when there is room');
  assert.deepEqual(chooseRoots(places, 3), chooseRoots(places.slice().reverse(), 3), 'deterministic, whatever the order given');
  /* far-off regions with as many ancestors beat near ones */
  assert.ok(chooseRoots([pl('US/VA', 10), pl('US/MD', 10), pl('GB/ENG', 10)], 2).some((p) => p.key === 'GB/ENG'));
  assert.deepEqual(chooseRoots([], 5), []);
  assert.deepEqual(chooseRoots([pl('US/OH', 0)], 5), []);
});

test('regionMiddle and arc: a state, a country, an anchor first, the distance on the globe', () => {
  assert.ok(regionMiddle('US/TN'));
  assert.deepEqual(regionMiddle('DE/XX'), regionMiddle('DE'), 'an unlisted region: its country');
  assert.deepEqual(regionMiddle('DE/NI', { 'DE/NI': [9, 52] }), [9, 52]);
  assert.equal(regionMiddle('ZZ'), undefined);
  const km = (a: string, b: string): number => arc(regionMiddle(a)!, regionMiddle(b)!) * 6371;
  assert.ok(km('US/TN', 'US/KY') < 500 && km('US/TN', 'GB/ENG') > 6000);
});

test('buildTree: each place is a root below the ground; older origins reach deeper; none: plain roots', () => {
  const m = buildTree(data(pedigree(2), 6, { places: [pl('US/TN', 20, 1640), pl('GB/ENG', 4, 1600), pl('US/OH', 2, 1850)] }));
  const roots = m.nodes.filter((n) => n.kind === 'place');
  assert.deepEqual(roots.map((n) => n.name).sort(), ['GB/ENG', 'US/OH', 'US/TN']);
  for (const n of roots) assert.ok(n.pos[1] < 0);
  const depth = (k: string): number => -roots.find((n) => n.name === k)!.pos[1];
  assert.ok(depth('GB/ENG') > depth('US/OH'));
  assert.equal(roots.find((n) => n.name === 'US/TN')!.count, 20);
  assert.equal(roots.find((n) => n.name === 'US/TN')!.from, 1640);
  assert.ok(m.bounds.ymin < -0.5 && m.bounds.ymax > 1 && m.bounds.rxz > 1);
  assert.equal(buildTree(data(pedigree(2))).nodes.filter((n) => n.kind === 'place').length, 0);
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

test('acorns: on the lawn in front of the tree, clear of the trunk and of each other; grandchildren beside their parent', () => {
  const m = buildTree(data(pedigree(2), 6, { descendants: [
    { id: 'k1', name: 'Kid One', years: '', gen: -1 }, { id: 'k2', name: 'Kid Two', years: '', gen: -1 }, { id: 'k3', name: 'Kid Three', years: '', gen: -1 },
    { id: 'g1', name: 'Grand One', years: '', gen: -2, via: 'k1' }, { id: 'g2', name: 'Grand Two', years: '', gen: -2, via: 'k1' }, { id: 'g3', name: 'Grand Three', years: '', gen: -2, via: 'nobody' },
  ] }));
  const acorns = m.nodes.filter((n) => n.kind === 'acorn');
  assert.deepEqual(acorns.map((n) => n.id), ['k1', 'k2', 'k3', 'g1', 'g2'], 'a grandchild without a drawn parent is left out');
  assert.equal(acorns.find((n) => n.id === 'g1')!.via, 'k1');
  assert.equal(buildTree(data(pedigree(2))).nodes.filter((n) => n.kind === 'acorn').length, 0, 'no descendants: no acorns');
  const flat = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[2] - b[2]);
  const kids = [{ id: 'k1' }, { id: 'k2' }, { id: 'k3' }, { id: 'k4' }, { id: 'k5' }, { id: 'k6' }];
  const grand = [{ id: 'g1', via: 'k1' }, { id: 'g2', via: 'k1' }, { id: 'g3', via: 'k1' }, { id: 'g4', via: 'k4' }];
  for (const wide of [true, false]) for (const n of [1, 2, 3, 6]) {
    const ks = kids.slice(0, n), gs = grand.filter((g) => ks.some((k) => k.id === g.via)), lawn = layAcorns(ks, gs, wide, acornSeed('root-1'));
    assert.deepEqual(lawn, layAcorns(ks, gs, wide, acornSeed('root-1')), 'deterministic');
    const pts = [...lawn.entries()];
    assert.equal(pts.length, ks.length + gs.length);
    for (const [id, p] of pts) {
      assert.ok(Math.abs(p[1]) < 0.05, id + ' on the ground');
      assert.ok(p[2] < 0, id + ' in front of the trunk');
      assert.ok(Math.hypot(p[0], p[2]) > 0.85, id + ' well clear of the trunk');
    }
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) assert.ok(flat(pts[i][1], pts[j][1]) > 0.2, pts[i][0] + ' and ' + pts[j][0] + ' apart (' + (wide ? 'wide' : 'narrow') + ', ' + n + ')');
    for (const g of gs) assert.ok(flat(lawn.get(g.id)!, lawn.get(g.via)!) < 0.5, g.id + ' beside its parent');
  }
});

test('placeBoxes: a label takes the first clear place offered; nothing above the top kept for the caption', () => {
  const a = { x: 10, y: 50, w: 40, h: 20 }, b1 = { x: 20, y: 55, w: 40, h: 20 }, b2 = { x: 100, y: 55, w: 40, h: 20 };
  assert.deepEqual(placeBoxes([[a], [b1, b2]], 400, 300, 9), [[0, 0], [1, 1]]);
  assert.deepEqual(placeBoxes([[a]], 400, 300, 9, 60), [], 'under the caption');
});

