import assert from 'node:assert/strict';
import test from 'node:test';
import { MeshoptEncoder } from 'meshoptimizer';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { buildingsMesh, glb } from '../build/glb.mjs';

await MeshoptEncoder.ready;

// A tile's first mesh as the viewer loads it, and the numbers of a corner.
async function load({ data }) {
  const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(new Uint8Array(data).buffer, '');
  return scene.children[0];
}
const at = (attribute, v) => Array.from({ length: attribute.itemSize }, (_, k) => attribute.getComponent(v, k));

const slope = (x, z) => [Math.sin(x / 9) / 3, 1, Math.cos(z / 7) / 3];

// uneven ground of n × n fields from (x0, z0), its corners off any grid
function ground(n, x0, z0) {
  const position = [], normal = [], index = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    const x = x0 + 3.1234567 * i, z = z0 + 2.7654321 * j;
    position.push(x, 540 + Math.cos(x / 9) + Math.sin(z / 7), z);
    normal.push(...slope(x, z).map((s, _, all) => s / Math.hypot(...all)));
    if (i < n && j < n) { const a = j * (n + 1) + i; index.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2); }
  }
  return { name: 'ground', position: new Float32Array(position), normal: new Float32Array(normal),
    colour: Uint8Array.from({ length: 4 * position.length / 3 }, (_, k) => (k * 7) % 256), index: new Uint32Array(index), extras: { layer: 'ground' } };
}

// the triangles, each by `corner(v)` of its corners from the lowest on, in an order of their own
const triangles = (index, corner) => Array.from({ length: index.length / 3 }, (_, t) => {
  const three = [0, 1, 2].map((k) => corner(index[3 * t + k])), from = three.indexOf([...three].sort()[0]);
  return [0, 1, 2].map((k) => three[(from + k) % 3]).join(' ');
}).sort();

test('a tile holds the same triangles, rounded to the step', async () => {
  const step = 1 / 256, m = ground(20, -8123.4, 5011.2), { geometry } = await load(glb([m], step));
  const { position, color } = geometry.attributes, near = (x) => Math.round(x / step) * step;
  assert.deepEqual(triangles(geometry.index.array, (v) => [...at(position, v), ...at(color, v).map((c) => Math.round(255 * c))].join()),
    triangles(m.index, (v) => [...Array.from(m.position.subarray(3 * v, 3 * v + 3), near), ...m.colour.subarray(4 * v, 4 * v + 4)].join()));
  // from the accessor's min and max, which the viewer takes as they are
  const said = geometry.boundingBox.clone();
  geometry.computeBoundingBox();
  assert.ok(said.equals(geometry.boundingBox));
});

test('normals stay within 1.3 degrees', async () => {
  const { geometry: { attributes: { position, normal } } } = await load(glb([ground(20, 0, 0)], 1 / 256));
  for (let v = 0; v < normal.count; v++) {
    const n = at(normal, v), was = slope(position.getX(v), position.getZ(v));
    const cos = n.reduce((s, x, k) => s + x * was[k], 0) / Math.hypot(...n) / Math.hypot(...was);
    assert.ok(Math.acos(Math.min(1, cos)) * 180 / Math.PI < 1.3);
  }
});

test('each building keeps its triangles, in its place', async () => {
  const house = (egid, x) => ({ egid, ...ground(4, x, 0) }), empty = { egid: 8, position: [], colour: [], index: [] };
  const { geometry, userData } = await load(glb([buildingsMesh([house(7, 0), empty, house(9, 40), house(11, 80)])], 1 / 256));
  assert.deepEqual(userData.egid, [7, 8, 9, 11]);
  assert.deepEqual(userData.first, [0, 32, 32, 64]);
  for (const [i, x] of [0, 40, 80].entries()) {
    const own = Array.from(geometry.index.array.slice(96 * i, 96 * (i + 1)), (v) => geometry.attributes.position.getX(v));
    assert.ok(own.every((v) => v >= x && v <= x + 13));
  }
});

test('a position too far for its step stops the build', () => {
  assert.throws(() => glb([ground(1, 40000, 0)], 1 / 256), /24 bits/);
});
