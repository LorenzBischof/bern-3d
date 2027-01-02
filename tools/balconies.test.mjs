// The balconies' floors and railings from their outlines (build/balconies.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readBalconies } from '../build/balconies.mjs';

// 4 m along a house to the north (its side at n = 2 isn't open), 2 m deep, counterclockwise
const OUTLINE = [[2600000, 1200000, 1], [2600004, 1200000, 1], [2600004, 1200002, 0], [2600000, 1200002, 1]];
const read = (more) => readBalconies([{ egid: 7, outline: [OUTLINE], floors: [503, 506], ...more }], [2600000, 1200000])[0];
// the triangles with their corners [east, north, height] and normals
const faces = ({ position, index }) => Array.from({ length: index.length / 3 }, (_, t) => {
  const c = [0, 1, 2].map((k) => { const i = 3 * index[3 * t + k]; return [position[i], -position[i + 2], position[i + 1]]; });
  const [u, v] = [1, 2].map((k) => c[k].map((x, i) => x - c[0][i]));
  return { c, n: [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] };
});

test('a balcony has its floors where they were measured, and railings along its open sides', () => {
  const b = read();
  assert.deepEqual([b.egid, b.middle, b.min[2].toFixed(2), b.max[2]], [7, [2, 1], '502.80', 507]);
  const found = faces(b), up = (h) => found.filter(({ c, n }) => n[2] > 0 && c.every((p) => Math.abs(p[2] - h) < 1e-3));
  for (const h of [503, 506]) assert.equal(up(h).reduce((s, f) => s + f.n[2] / 2, 0).toFixed(3), '8.000');
  // the railing in front faces the street, and its back the house; none at the house
  const upright = found.filter(({ n }) => Math.abs(n[2]) < 1e-6);
  assert.ok(upright.some(({ c, n }) => n[1] < 0 && c.every((p) => p[1] === 0)));
  assert.ok(upright.some(({ c, n }) => n[1] > 0 && c.every((p) => Math.abs(p[1] - 0.1) < 1e-3)));
  assert.ok(!upright.some(({ c }) => c.every((p) => p[1] === 2)));
});

test('a roof over them has no railing', () => {
  assert.equal(read({ roof: true }).max[2], 506);
});

test('a hole in an outline stays open, with a railing round it', () => {
  const hole = [[2600001, 1200000.5, 1], [2600001, 1200001.5, 1], [2600002, 1200001.5, 1], [2600002, 1200000.5, 1]];   // clockwise
  const found = faces(read({ outline: [OUTLINE, hole], floors: [503] }));
  assert.equal(found.filter(({ c, n }) => n[2] > 0 && c.every((p) => p[2] === 503)).reduce((s, f) => s + f.n[2] / 2, 0).toFixed(3), '7.000');
  assert.ok(found.some(({ c, n }) => n[0] > 0 && c.every((p) => p[0] === 1)));   // its west side faces into it
});
