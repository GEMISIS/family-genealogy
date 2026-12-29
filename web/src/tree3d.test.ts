/* npx tsx --test web/src/tree3d.test.ts   (the shape of the Home tree: web/src/tree3d-shape.ts)

   Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SEEN, SETTLE, buildTree, confirmedAncestors, fadeLabels, genOf, hitTest, placeBoxes, placeLabels, project, yawToFront } from './tree3d-shape.ts';
import { planGrove } from './tree3d-grove.ts';
import type { DescIn } from './tree3d-grove.ts';
import type { Camera, LinePerson, TreeAncestor, TreeData, V3 } from './tree3d-shape.ts';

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
const data = (ancestors: TreeAncestor[], maxGen = 6, extra: Partial<TreeData> = {}): TreeData => ({ root: { id: 'root-1', name: 'Ada Example', years: '1990 – now' }, ancestors, maxGen, ...extra });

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
  /* somebody who added themselves named her: she is drawn while she waits for an administrator, in any record; a lead is not */
  const named: Record<string, LinePerson> = { ...people, mum: { ...people.mum, unconfirmed: 'named' }, ggf: { ...people.ggf, unconfirmed: 'named' } };
  assert.deepEqual(confirmedAncestors('me', (id) => named[id]).map((a) => a.id), ['dad', 'mum', 'gf', 'mgf', 'mgm']);
  /* the mother's number is 2n + 1 whatever order the parents are listed in; someone met twice keeps the smaller number */
  const twice: Record<string, LinePerson> = {
    me: { parents: ['b', 'a'] }, a: { parents: ['x'], sex: 'M', status: 'confirmed' }, b: { parents: ['x'], sex: 'F', status: 'confirmed' }, x: { parents: [], sex: 'F', status: 'confirmed' },
  };
  assert.deepEqual(confirmedAncestors('me', (id) => twice[id]), [{ id: 'a', ahn: 2 }, { id: 'b', ahn: 3 }, { id: 'x', ahn: 5 }]);
  assert.deepEqual(confirmedAncestors('nobody', () => undefined), []);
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

/* a family for the grove: f('a', partner?, kids…) */
const f = (id: string, partner: boolean, ...kids: DescIn[]): DescIn => ({ id, name: 'Name ' + id, years: '', born: 1950, partner: partner ? { id: id + '-p', name: 'Partner ' + id, years: '' } : undefined, kids });

test('grove: who is a tree (a partner or children of their own), who an acorn; partners beside them; four levels at most', () => {
  /* a home person with five children: three with partners and children, one with a partner only, one alone */
  const kids = [f('c1', true, f('g1', true, f('gg1', true, f('ggg1', false), f('ggg2', true))), f('g2', false)), f('c2', true, f('g3', false)), f('c3', false, f('g4', false)), f('c4', true), f('c5', false)];
  const g = planGrove(kids, { wide: true, seed: 7, crown: 1.9 });
  const tree = (id: string) => g.trees.find((t) => t.id === id), acorn = (id: string) => g.acorns.find((a) => a.id === id);
  for (const id of ['c1', 'c1-p', 'c2', 'c2-p', 'c3', 'c4', 'c4-p', 'g1', 'g1-p', 'gg1', 'gg1-p']) assert.ok(tree(id), id + ' is a tree');
  assert.equal(tree('c3')!.partner, false, 'children but no partner: a single tree');
  assert.ok(tree('c1-p')!.partner);
  for (const id of ['c5', 'g2', 'g3', 'g4', 'ggg1']) assert.ok(acorn(id), id + ' is an acorn');
  assert.equal(acorn('c5')!.family, -1, 'a child alone lies by the main tree');
  assert.ok(tree('ggg2'), 'the fourth level is a tree too (a partner)');
  assert.ok(tree('c1')!.scale > tree('g1')!.scale && tree('g1')!.scale > tree('gg1')!.scale && tree('gg1')!.scale > tree('ggg2')!.scale, 'each level smaller');
  /* three levels on a phone: the fourth level's family is acorns there */
  const phone = planGrove(kids, { wide: false, seed: 7, crown: 1.9 });
  assert.ok(!phone.trees.some((t) => t.level > 3));
  assert.ok(phone.acorns.some((a) => a.id === 'ggg2'));
  /* the families in order: a family is listed before the families of its children, each knows its parent */
  for (let i = 0; i < g.families.length; i++) for (const j of g.families[i].families) { assert.ok(j > i); assert.equal(g.families[j].parent, i); }
  /* they grow after the main tree, a generation after their parents, their acorns after them */
  for (const fm of g.families) { if (fm.parent >= 0) assert.ok(fm.grow > g.families[fm.parent].grow); assert.ok(fm.grow >= 0.6); }
  for (const a of g.acorns) if (a.family >= 0) assert.ok(a.grow > g.families[a.family].grow);
});

test('grove: the cap keeps the larger families, then the elder, and counts the rest; deterministic', () => {
  const kids = Array.from({ length: 11 }, (_, i) => ({ ...f('k' + i, true, ...Array.from({ length: i % 4 }, (_, j) => f('k' + i + 'g' + j, false))), born: 1940 + i }));
  const g = planGrove(kids, { wide: true, seed: 3, crown: 1.9, firstCap: 8 });
  assert.equal(g.families.filter((x) => x.level === 1).length, 8);
  assert.equal(g.more, 3);
  const drawn = new Set(g.families.map((x) => x.person.id));
  /* the three left out are among the smallest (no children) and, among those, the youngest */
  for (const id of ['k8', 'k4', 'k0']) assert.ok(!drawn.has(id) || ['k3', 'k7'].includes(id), id);
  assert.ok(drawn.has('k3') && drawn.has('k7') && drawn.has('k1'));
  assert.deepEqual(planGrove(kids, { wide: true, seed: 3, crown: 1.9, firstCap: 8 }), g, 'the same grove every time');
  /* the tree cap: a family that would pass it stays acorns */
  const tight = planGrove(kids, { wide: true, seed: 3, crown: 1.9, firstCap: 8, treeCap: 6 });
  assert.ok(tight.trees.length <= 6);
});

test('grove: nothing overlaps, nothing stands on the trunk, the front of the trunk stays clear, the lawn holds it all', () => {
  const kids = [f('c1', true, f('g1', true, f('gg1', true, f('ggg1', false))), f('g2', true), f('g3', false)), f('c2', true, f('g4', true), f('g5', false), f('g6', false)), f('c3', false, f('g7', false)), f('c4', true), f('c5', false), f('c6', false)];
  for (const wide of [true, false]) {
    const g = planGrove(kids, { wide, seed: 11, crown: 1.9 });
    const items = g.trees.map((t) => ({ id: t.id, p: t.pos, r: t.crown * 0.92, fam: t.family, tree: true })).concat(g.acorns.map((a) => ({ id: a.id, p: a.pos, r: a.size * 0.55 + 0.03, fam: -9, tree: false })));
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      const A = items[i], B = items[j], pair = A.tree && B.tree && A.fam === B.fam, d = Math.hypot(A.p[0] - B.p[0], A.p[2] - B.p[2]);
      assert.ok(d >= (A.r + B.r) * (pair ? 0.82 : 1) - 0.02, `${A.id} and ${B.id} too close (${wide ? 'wide' : 'phone'}): ${d.toFixed(3)}`);
    }
    for (const t of items) { assert.ok(Math.hypot(t.p[0], t.p[2]) > 0.6, t.id + ' clear of the trunk'); assert.ok(Math.hypot(t.p[0], t.p[2]) + t.r <= g.reach + 1e-6, t.id + ' on the lawn'); }
    /* the first level stands to the sides and front, not straight in front of the trunk's name */
    for (const t of g.trees.filter((x) => x.level === 1)) assert.ok(Math.abs(Math.atan2(t.pos[0], -t.pos[2])) > 0.3, t.id + ' leaves the front of the trunk clear');
  }
  const model = buildTree(data(pedigree(3), 6, { family: kids }));
  assert.ok(model.grove && model.lawn >= model.grove.reach, 'the lawn grows to hold the grove');
  assert.ok(model.nodes.some((n) => n.kind === 'grove') && model.nodes.some((n) => n.kind === 'acorn'));
  const none = buildTree(data(pedigree(3)));
  assert.equal(none.grove, null); assert.ok(!none.nodes.some((n) => n.kind === 'grove' || n.kind === 'acorn'));
  /* only childless children: acorns only, by the main tree */
  const acornsOnly = buildTree(data(pedigree(3), 6, { family: [f('a', false), f('b', false)] }));
  assert.ok(acornsOnly.grove && acornsOnly.grove.trees.length === 0 && acornsOnly.grove.acorns.every((a) => a.family === -1));
});

test('placeBoxes: a label takes the first clear place offered; nothing above the top kept for the caption', () => {
  const a = { x: 10, y: 50, w: 40, h: 20 }, b1 = { x: 20, y: 55, w: 40, h: 20 }, b2 = { x: 100, y: 55, w: 40, h: 20 };
  assert.deepEqual(placeBoxes([[a], [b1, b2]], 400, 300, 9), [[0, 0], [1, 1]]);
  assert.deepEqual(placeBoxes([[a]], 400, 300, 9, 60), [], 'under the caption');
});


test('placeBoxes: where two ancestors’ names would cross, the nearer generation is named and the further one waits', () => {
  const at = (x: number, y = 50) => [{ x, y, w: 100, h: 30 }];
  /* the further back is wanted first (it is nearer the viewer), and gives way all the same */
  assert.deepEqual(placeBoxes([at(10), at(60)], 400, 300, 9, 2, [4, 2]), [[1, 0]]);
  assert.deepEqual(placeBoxes([at(10), at(60)], 400, 300, 9, 2, [2, 4]), [[0, 0]]);
  assert.deepEqual(placeBoxes([at(10), at(60)], 400, 300, 9, 2, [3, 3]), [[0, 0]], 'of one generation, the one wanted more');
  /* it takes the room of all in its way only when every one of them is further back */
  assert.deepEqual(placeBoxes([at(10), at(200), at(105)], 400, 300, 9, 2, [5, 1, 3]), [[0, 0], [1, 0]]);
  assert.deepEqual(placeBoxes([at(10), at(200), at(105)], 400, 300, 9, 2, [5, 4, 3]), [[2, 0]]);
  /* the count of names is still kept: one past it comes in only in another's room */
  assert.deepEqual(placeBoxes([at(10), at(200), at(60)], 400, 300, 1, 2, [4, 4, 2]), [[2, 0]]);
  assert.deepEqual(placeBoxes([at(10), at(200)], 400, 300, 1, 2, [4, 2]), [[0, 0]]);
});

test('fadeLabels: no two names that are seen ever lie over one another, and a newcomer waits for its room', () => {
  const boxes = [{ x: 0, y: 0, w: 100, h: 30 }, { x: 50, y: 10, w: 100, h: 30 }], alpha = new Float32Array([1, 0]), wait = new Float32Array(2);
  const over = () => alpha[0] >= SEEN && alpha[1] >= SEEN;
  /* the second is wanted where the first stands: the first goes, quickly, and only then does the second come */
  let frames = 0, gone = 0, last = 1;
  while (fadeLabels(alpha, wait, new Set([1]), (i) => boxes[i], 16) && frames < 500) {
    frames++;
    assert.ok(!over(), `both seen at frame ${frames}`);
    assert.ok(alpha[0] <= last, 'it does not come back');
    last = alpha[0];
    if (!gone && alpha[0] < SEEN) gone = frames;
  }
  assert.deepEqual([alpha[0], alpha[1]], [0, 1]);
  assert.ok(gone > 1 && gone < 20, `gone after ${gone} frames: a fade, not a long wait`);
});

test('fadeLabels: a name that leaves and would cross one already there is not drawn over it', () => {
  const boxes = [{ x: 0, y: 0, w: 100, h: 30 }, { x: 60, y: 0, w: 100, h: 30 }], alpha = new Float32Array([1, 1]);
  const wait = new Float32Array(2);
  fadeLabels(alpha, wait, new Set([0]), (i) => boxes[i], 16);
  assert.deepEqual([alpha[0], alpha[1]], [1, 0]);
  /* clear of the others it fades as it did, and a single drawing (no time passed) is at once as it should be */
  const apart = new Float32Array([1, 1]);
  fadeLabels(apart, wait, new Set([0]), (i) => ({ x: i * 200, y: 0, w: 100, h: 30 }), 16);
  assert.ok(apart[1] > 0.8 && apart[1] < 1);
  fadeLabels(apart, wait, new Set([1]), (i) => ({ x: i * 200, y: 0, w: 100, h: 30 }), 0);
  assert.deepEqual([apart[0], apart[1]], [0, 1]);
});

test('fadeLabels: a name wanted only for a moment never shows', () => {
  const box = () => ({ x: 0, y: 0, w: 100, h: 30 }), alpha = new Float32Array(1), wait = new Float32Array(1);
  /* wanted for a little less than it takes, then not, over and over */
  for (let round = 0; round < 3; round++) {
    for (let ms = 32; ms < SETTLE; ms += 32) fadeLabels(alpha, wait, new Set([0]), box, 32);
    assert.equal(alpha[0], 0);
    fadeLabels(alpha, wait, new Set(), box, 32);
  }
  let ms = 0;
  while (alpha[0] < SEEN) { fadeLabels(alpha, wait, new Set([0]), box, 32); ms += 32; }
  assert.ok(ms >= SETTLE && ms < SETTLE + 64, `shown after ${ms} ms`);
});
