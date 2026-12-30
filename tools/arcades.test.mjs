// Where the old town's arcades are built (build/arcades.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { arcadeWays, findArcades } from '../build/arcades.mjs';

// a wall 10 m long facing south (z), from `bottom` up, and a pillar in the middle of its line
const wall = (bottom) => ({ n: [0, 1], d: 0, u0: -10, u1: 0, bottom, top: bottom + 8, eaves: bottom + 8 });
const pillar = [[4.7, -0.3], [5.3, -0.3], [5.3, 0.3], [4.7, 0.3], [4.7, -0.3]];
const find = (...bottoms) => findArcades([{ b: {}, walls: bottoms.map(wall) }], arcadeWays([[[0, 1.5], [10, 1.5]]]), [pillar], () => 500, () => 3.5);

test('an arcade is built into a front that comes down to it, not into a dormer over it', () => {
  assert.equal(find(498).length, 1);
  assert.equal(find(512).length, 0);
});

test('a pillar is drawn with the arcade, though a dormer over it comes first', () => {
  const found = find(512, 498);
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].pillars.map((p) => p.draw), [true]);
});
