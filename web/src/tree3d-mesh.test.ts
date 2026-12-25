/* npx tsx --test web/src/tree3d-mesh.test.ts   (the 3D geometry of the Home tree: web/src/tree3d-mesh.ts)

   Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { GROVE_STRIDE, INST_STRIDE, TUBE_STRIDE, acornMesh, buildGrove, buildMesh, cameraMatrix, groundMesh, leafMesh, limbTimes, sidesFor, sphereMesh } from './tree3d-mesh.ts';
import { buildTree, project } from './tree3d-shape.ts';
import type { Camera, TreeAncestor, TreeData } from './tree3d-shape.ts';

function pedigree(gens: number): TreeAncestor[] {
  const out: TreeAncestor[] = [];
  for (let n = 2; n < Math.pow(2, gens + 1); n++) out.push({ id: 'a' + n, name: 'Ancestor ' + n, years: '', ahn: n });
  return out;
}
/* a tree that goes on past what is drawn, so its tips carry leaves */
const data = (gens: number, maxGen = 5): TreeData => ({ root: { id: 'root-1', name: 'Ada Example', years: '' }, ancestors: pedigree(gens), maxGen,
  family: [{ id: 'k1', name: 'Kid One', years: '', partner: { id: 'k1p', name: 'Kid Partner', years: '' }, kids: [{ id: 'g1', name: 'Grand One', years: '', kids: [] }] }] });

test('tubes: a ring per sample, more sides on thick limbs, every index in range, normals of unit length', () => {
  const model = buildTree(data(7)), m = buildMesh(model);
  assert.equal(m.tube.length, m.tubeVerts * TUBE_STRIDE);
  let expectRings = 0;
  for (const l of model.limbs) expectRings += (l.pts.length / 4) * (sidesFor(l.pts[3]) + 1);
  assert.ok(m.tubeVerts > expectRings, 'rings, and spheres at the joints besides');
  assert.equal(m.tubeIndex.length % 3, 0);
  for (let i = 0; i < m.tubeIndex.length; i++) assert.ok(m.tubeIndex[i] < m.tubeVerts);
  for (let v = 0; v < m.tubeVerts; v += 97) {
    const o = v * TUBE_STRIDE, n = Math.hypot(m.tube[o + 3], m.tube[o + 4], m.tube[o + 5]);
    assert.ok(Math.abs(n - 1) < 1e-3, 'unit normal at ' + v);
    /* a vertex lies its ring's radius from its centre, never further than the trunk is thick (and a bit) */
    assert.ok(Math.hypot(m.tube[o] - m.tube[o + 6], m.tube[o + 1] - m.tube[o + 7], m.tube[o + 2] - m.tube[o + 8]) < 0.35);
  }
  assert.ok(sidesFor(0.08) > sidesFor(0.02) && sidesFor(0.02) > sidesFor(0.004));
});

test('growth: limbs grow outward from the trunk, a parent after the limb it springs from; roots alongside; all within 0..1', () => {
  const model = buildTree(data(6)), t = limbTimes(model);
  for (let i = 0; i < model.limbs.length; i++) { assert.ok(t[i * 2] >= 0 && t[i * 2 + 1] <= 1 && t[i * 2] <= t[i * 2 + 1], 'limb ' + i); }
  const trunk = model.limbs.findIndex((l) => l.kind === 'trunk');
  assert.equal(t[trunk * 2], 0, 'the trunk starts the growth');
  const m = buildMesh(model), at = (ahn: number): number => m.nodeGrow[model.nodes.findIndex((n) => n.ahn === ahn && n.kind === 'anc')];
  assert.ok(at(2) < at(4) && at(4) < at(8) && at(8) < at(16), 'father, grandfather, great-grandfather in turn');
  assert.ok(at(3) < at(6) && at(6) < at(13));
  /* the grove after the main tree: the child's tree, then the grandchild's acorn */
  const sq = buildMesh(model, { squeeze: 0.66 }), node = (id: string): number => sq.nodeGrow[model.nodes.findIndex((n) => n.id === id)];
  assert.ok(node('k1') > 0.6 && node('g1') > node('k1'), 'the families grow after the main tree');
  assert.ok(Math.max(...Array.from(sq.nodeGrow).filter((_, i) => model.nodes[i].kind === 'anc')) < 0.6, 'the main tree squeezed into the first part');
  /* along one limb, the growth time rises from foot to tip */
  const o = (v: number): number => m.tube[v * TUBE_STRIDE + 9];
  let rising = 0, falling = 0;
  for (let v = 1; v < m.tubeVerts; v++) { if (o(v) > o(v - 1) + 1e-6) rising++; else if (o(v) < o(v - 1) - 0.2) falling++; }
  assert.ok(rising > falling * 3);
});

test('leaves: clusters on the tips that go on, capped, deterministic; buds at each ancestor', () => {
  const model = buildTree(data(7)), a = buildMesh(model, { leafCap: 500, leafDensity: 4 }), b = buildMesh(model, { leafCap: 500, leafDensity: 4 });
  assert.ok(a.leafCount > 0 && a.leafCount <= 500);
  assert.deepEqual(Array.from(a.leaves.subarray(0, 60)), Array.from(b.leaves.subarray(0, 60)), 'the same tree at every visit');
  assert.equal(a.leaves.length, Math.min(500, model.leaves.length * 4) * INST_STRIDE);
  for (let k = 0; k < a.leafCount; k++) {
    const o = k * INST_STRIDE, g = a.leaves[o + 13], c = a.leaves[o + 12];
    assert.ok(g > 0.75 && g < 1, 'leaves unfurl last');
    assert.ok(c >= 0 && c < 6 && Number.isInteger(c));
    assert.ok(Math.abs(Math.hypot(a.leaves[o + 9], a.leaves[o + 10], a.leaves[o + 11]) - 1) < 1e-3, 'unit leaf normal');
  }
  assert.equal(a.budCount, model.nodes.filter((n) => n.kind === 'anc').length);
  const bare = buildMesh(buildTree(data(3, 6)));
  assert.equal(bare.leafCount, 0, 'a record that stops inside the drawing has no leaves');
  assert.ok(a.ms >= 0);
});

test('the camera matrix puts every point where the 2D projection does (labels and picking line up with the picture)', () => {
  const cam: Camera = { yaw: 0.7, pitch: 0.2, dist: 6, f: 420, cx: 520, cy: 330, y0: 0.5 }, W = 1100, H = 640, M = new Float32Array(16);
  for (const yaw of [0, cam.yaw]) {
    cameraMatrix(cam, yaw, W, H, 0.5, 20, M);
    for (const p of [[0, 0, 0], [1, 1.5, -0.6], [-1.2, -0.4, 0.9], [0.3, 2.1, 1.4]] as [number, number, number][]) {
      const x = M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12], y = M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13], z = M[2] * p[0] + M[6] * p[1] + M[10] * p[2] + M[14], w = M[3] * p[0] + M[7] * p[1] + M[11] * p[2] + M[15];
      const sx = ((x / w) + 1) / 2 * W, sy = (1 - (y / w)) / 2 * H, q = project(p, { ...cam, yaw });
      assert.ok(Math.abs(sx - q.x) < 1e-3 && Math.abs(sy - q.y) < 1e-3, `(${p}) at yaw ${yaw}: ${sx},${sy} vs ${q.x},${q.y}`);
      assert.ok(Math.abs(w - q.z) < 1e-6 && z / w > -1 && z / w < 1, 'depth in range');
    }
  }
});

test('small meshes: sphere, leaf, acorn and lawn are well formed', () => {
  const s = sphereMesh(6, 8);
  assert.equal(s.v.length, 7 * 9 * 6); for (const i of s.i) assert.ok(i < s.v.length / 6);
  const l = leafMesh(); for (const i of l.i) assert.ok(i < l.v.length / 2);
  for (let k = 0; k < l.v.length; k += 2) assert.ok(Math.abs(l.v[k]) <= 1 && Math.abs(l.v[k + 1]) <= 1);
  const a = acornMesh(); let top = 0, bottom = 1;
  for (let k = 0; k < a.v.length; k += 7) { top = Math.max(top, a.v[k + 1]); bottom = Math.min(bottom, a.v[k + 1]); assert.ok(a.v[k + 6] === 0 || a.v[k + 6] === 1); }
  assert.ok(bottom > -0.1 && top < 1.1 && top > 0.9, 'an acorn about 1 tall, foot at 0');
  for (const i of a.i) assert.ok(i < a.v.length / 7);
  const g = groundMesh(2, 7);
  for (let k = 0; k < g.v.length; k += 6) assert.ok(Math.hypot(g.v[k], g.v[k + 2]) <= 2 + 1e-6 && Math.abs(g.v[k + 1]) < 0.05);
  assert.equal(g.blades.length % 12, 0);
  assert.deepEqual(Array.from(groundMesh(2, 7).blades.subarray(0, 24)), Array.from(g.blades.subarray(0, 24)), 'deterministic');
});

test('grove mesh: templates with leaves baked in, an instance per small tree grouped by template, all indexes in range', () => {
  const model = buildTree(data(5)), g = buildGrove(model)!;
  assert.ok(g, 'a child with a partner makes a grove');
  assert.equal(g.inst.length, model.grove!.trees.length * GROVE_STRIDE);
  assert.equal(g.groups.reduce((s, x) => s + x.count, 0), model.grove!.trees.length);
  for (let i = 0; i < g.tubeIndex.length; i++) assert.ok(g.tubeIndex[i] < g.verts);
  let leaves = 0;
  for (let v = 0; v < g.verts; v++) if (g.tube[v * TUBE_STRIDE + 12] >= 2) leaves++;
  assert.ok(leaves > 100, 'leaves baked into the templates');
  for (let k = 0; k < model.grove!.trees.length; k++) {
    const o = k * GROVE_STRIDE, node = model.nodes[g.inst[o + 8]];
    assert.ok(node && node.kind === 'grove', 'each instance names its tree');
    assert.ok(g.inst[o + 3] > 0 && g.inst[o + 3] < 0.4 && g.inst[o + 4] > 0.3 && g.inst[o + 4] < 1, 'small, and narrowed');
  }
  assert.equal(buildGrove(buildTree({ ...data(4), family: [] })), null);
  assert.ok(g.ms >= 0);
});

