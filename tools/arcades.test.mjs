// How the old town's arcades are built from what was measured of them (build/arcades.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { addWindows } from '../build/facades.mjs';
import { archAt, buildArcades, groundUnderArcades, opensOn, overArcade, readArcades } from '../build/arcades.mjs';

// two houses side by side on a street to the south (north = 0), each 6 m wide, with an arcade 3 m deep; the second's ceiling is
// 0.5 m higher. Two openings in the first, a pillar between them, one in the second
const ORIGIN = [2600000, 1200000];
const lv = (...p) => [p[0] + ORIGIN[0], p[1] + ORIGIN[1], ...p.slice(2)];
const ROWS = [
  { outline: [[lv(0, 0, 'front'), lv(6, 0, 'next'), lv(6, 3, 'wall'), lv(0, 3, 'wall')]], ceiling: 503.6, floor: [500.2, 0, 0],
    openings: [[lv(0, 0), lv(2.5, 0), 503.5, 0.8], [lv(3.5, 0), lv(6, 0), 503.5, 0.8]], hole: [],
    pillars: [[lv(2.5, -0.2), lv(3.5, -0.2), lv(3.5, 0.6), lv(2.5, 0.6)]] },
  { outline: [[lv(6, 0, 'front'), lv(12, 0, 'wall'), lv(12, 3, 'wall'), lv(6, 3, 'next')]], ceiling: 504.1, floor: [500.2, 0, 0],
    openings: [[lv(6, 0), lv(12, 0), 504, 0]], hole: [], pillars: [] },
  { cellar: [lv(1, -1, 500), lv(2, -1, 500), lv(2, 0.5, 501), lv(1, 0.5, 501)], foot: 500 },
];
// a house as a box of walls, x = east, y = height, z = -north
function house(e0, e1) {
  const ring = [[e0, 0], [e1, 0], [e1, 10], [e0, 10]], position = [], index = [];
  ring.forEach(([e, n], i) => {
    const [f, m] = ring[(i + 1) % 4], k = position.length / 3;
    position.push(e, 499, -n, f, 499, -m, f, 512, -m, e, 512, -n);
    index.push(k, k + 1, k + 2, k, k + 2, k + 3);
  });
  return { egid: e0 + 1, position: new Float32Array(position), colour: new Uint8Array(position.length / 3 * 4), index: new Uint32Array(index),
    min: [e0, 0, 499], max: [e1, 10, 512] };
}
const build = () => {
  const arcades = readArcades(ROWS, ORIGIN), buildings = [house(0, 6), house(6, 12)];
  return { arcades, buildings, ...buildArcades(buildings, arcades) };
};
// whether a triangle of the buildings is hit between two points
function blocked(buildings, a, b) {
  const [p, q] = [a, b].map(([e, n, h]) => [e, h, -n]), d = q.map((v, k) => v - p[k]);
  const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  return buildings.some(({ position, index }) => {
    for (let t = 0; t < index.length; t += 3) {
      const [v0, v1, v2] = [0, 1, 2].map((k) => [...position.subarray(3 * index[t + k], 3 * index[t + k] + 3)]);
      const e1 = v1.map((v, k) => v - v0[k]), e2 = v2.map((v, k) => v - v0[k]), h = cross(d, e2), det = dot(e1, h);
      if (Math.abs(det) < 1e-9) continue;
      const s = p.map((v, k) => v - v0[k]), u = dot(s, h) / det, c = cross(s, e1), v = dot(d, c) / det, w = dot(e2, c) / det;
      if (u >= 0 && v >= 0 && u + v <= 1 && w > 0 && w < 1) return true;
    }
    return false;
  });
}

test('one looks in through the openings, and through the arcade from house to house', () => {
  const { buildings, built, doors } = build();
  assert.equal(built.length, 2);
  assert.equal(doors.length, 1);
  assert.equal(blocked(buildings, [1.25, -3, 502], [1.25, 2.5, 502]), false);   // an opening
  assert.equal(blocked(buildings, [1, 2, 502], [11, 2, 502]), false);           // along the arcade, over the party walls
  assert.equal(blocked(buildings, [3, -3, 502], [3, 2.5, 502]), true);          // the pillar
  assert.equal(blocked(buildings, [1.25, -3, 503.8], [1.25, 2.5, 503.8]), true);   // the front over the arch
  assert.equal(blocked(buildings, [1.25, 1, 502], [1.25, 4, 502]), true);       // the back wall
  assert.equal(blocked(buildings, [1.25, 2, 502], [1.25, 2, 499.9]), true);     // the floor
  assert.equal(blocked(buildings, [1.25, 2, 502], [1.25, 2, 505]), true);       // the ceiling
  assert.equal(blocked(buildings, [7, 2, 503.9], [5, 2, 503.9]), true);         // the step to the lower ceiling
  assert.equal(blocked(buildings, [1.5, 0.2, 501.5], [1.5, 0.2, 500.5]), true);   // the cellar's doors
  assert.equal(blocked(buildings, [1.5, -0.6, 500.6], [1.5, -0.6, 500.25]), true);   // which begin at the street...
  assert.equal(blocked(buildings, [1.5, -2, 500.1], [1.5, -0.95, 500.1]), false);
  assert.equal(blocked(buildings, [2.2, -0.5, 500.1], [2.2, 0.3, 500.1]), true);   // ...and the step to the floor beside them
});

test('an arch is highest in its middle and springs at its ends', () => {
  const { arcades: { parts: [part] } } = build(), [o] = part.openings;
  assert.equal(archAt(o, [1.25, 0]), 503.5);
  assert.ok(Math.abs(archAt(o, [0, 0]) - 502.7) < 1e-6);
  assert.equal(opensOn(part.sides[0], part.openings).length, 2);
});

test('the front over an arcade is told from the others', () => {
  const { arcades } = build();
  const wall = (n, z) => ({ ends: [0, z, 6, z], n });
  assert.equal(overArcade(wall([0, 1], 0), arcades), 503.6);
  assert.equal(overArcade(wall([0, 1], 0.5), arcades), 503.6);    // the city's model, a little off the survey
  assert.equal(overArcade(wall([0, -1], 0), arcades), null);      // facing away
  assert.equal(overArcade(wall([0, -1], -10), arcades), null);
});

test('the ground stays under the floor, and at a front as low as the street', () => {
  const { built, doors } = build();
  // a triangle of a building (cover 1) across the arcade, with no corner in it, and one of the street
  const ground = { e0: 0, n0: 0, raw: Int32Array.from([3000, 2000, 500400, 3000, 0, 500100, 8000, 9000, 500400, -1000, 9000, 500400, 0, -4000, 500000, 6000, -4000, 500000]),
    tris: Uint32Array.from([1, 2, 3, 1, 5, 4]), cover: Uint8Array.from([1, 2]), surface: Uint8Array.from([0, 7]) };
  assert.deepEqual(groundUnderArcades([ground], built, doors, () => 500, 1), { lowered: 2, cut: 1 });
  assert.deepEqual([...ground.raw.subarray(0, 9)], [3000, 2000, 500150, 3000, 0, 500000, 8000, 9000, 500400]);
  // the street's as it was, of the other nothing left in the arcade
  assert.deepEqual([[...ground.tris.subarray(-3)], ground.cover.at(-1), ground.surface.at(-1)], [[1, 5, 4], 2, 7]);
  assert.ok(ground.cover.length > 2);
  for (let t = 0; t + 1 < ground.cover.length; t++) {
    const [e, n] = [0, 1].map((k) => [0, 1, 2].reduce((s, i) => s + ground.raw[3 * ground.tris[3 * t + i] + k] / 3000, 0));
    assert.ok(n < 0.01 || n > 2.99 || e < 0 || e > 12, `${e}/${n}`);
  }
});

test('the back wall has shops, though the house has a wall of its own in its plane', () => {
  // the first house again, its back at the arcade's back wall from the ceiling up
  const b = house(0, 6);
  for (let i = 2; i < b.position.length; i += 3) if (b.position[i] === -10) b.position[i] = -3;
  const register = new Map([[1, [4, 8012, 1040, 1122]]]);
  addWindows([b, house(6, 12)], register, { arcades: readArcades(ROWS, ORIGIN) });
  const shops = [...Array(b.window.length / 2).keys()].filter((i) => b.facade[4 * i] && Math.abs(b.position[3 * i + 2] + 3) < 0.01 && (b.facade2[4 * i + 1] & 8));
  assert.ok(shops.length);
  assert.ok(shops.every((i) => b.position[3 * i + 1] <= 503.61));
});

test('a passage is open at both ends, with plain walls and no windows that it would cut', () => {
  // 3 m wide, through a house 12 m long and 10 m deep
  const passage = { outline: [[lv(4, 0, 'front'), lv(7, 0, 'wall'), lv(7, 10, 'front'), lv(4, 10, 'wall')]], ceiling: 503, floor: [500, 0, 0],
    openings: [[lv(4, 0), lv(7, 0), 502.9, 0], [lv(4, 10), lv(7, 10), 502.9, 0]], hole: [], pillars: [], passage: true };
  const b = house(0, 12);
  addWindows([b], new Map([[1, [4, 8012, 1040, 1122]]]), { arcades: readArcades([passage], ORIGIN) });
  assert.equal(blocked([b], [5.5, -3, 501.5], [5.5, 13, 501.5]), false);
  assert.equal(blocked([b], [5.5, 5, 501.5], [2, 5, 501.5]), true);
  assert.equal(blocked([b], [5.5, 5, 501.5], [5.5, 5, 505]), true);
  assert.equal(blocked([b], [1, -3, 501.5], [1, 13, 501.5]), true);
  // the front's windows: whole ones only on the ground floor, and above the passage too
  const at = (e, h) => {
    for (let t = 0; t < b.index.length; t += 3) {
      const c = [0, 1, 2].map((k) => b.index[t + k]), p = c.map((i) => [...b.position.subarray(3 * i, 3 * i + 3)]);
      if (p.some((q) => Math.abs(q[2]) > 1e-3)) continue;
      const side = (i) => { const [u, v] = [p[i], p[(i + 1) % 3]]; return (v[0] - u[0]) * (h - u[1]) - (v[1] - u[1]) * (e - u[0]); };
      const s = [0, 1, 2].map(side);
      if (s.every((v) => v >= 0) || s.every((v) => v <= 0)) return b.facade[4 * c[0]];
    }
    return null;
  };
  assert.equal(at(5.5, 501.5), null);
  assert.equal(at(3.9, 501.5), 0);
  assert.ok(at(1, 501.5) > 0);
  assert.ok(at(5.5, 508) > 0);
});
