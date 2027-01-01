// Which walls get windows, and how many rows of them (build/facades.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { addWindows } from '../build/facades.mjs';

// a building of walls with these outlines, each [[along, height], ...] counterclockwise as seen from outside, on a front to the
// south (z = 0, x = along), cut into triangles from its first corner; with a back wall of the same outline 10 m behind it
function building(egid, ...outlines) {
  const position = [], index = [];
  for (const outline of outlines) {
    for (const [z, ring] of [[0, outline], [-10, [outline[0], ...outline.slice(1).toReversed()]]]) {
      const k = position.length / 3;
      for (const [x, y] of ring) position.push(x, y, z);
      for (let i = 2; i < ring.length; i++) index.push(k, k + i - 1, k + i);
    }
  }
  return { egid, position: new Float32Array(position), colour: new Uint8Array(position.length / 3 * 4).fill(200), index: new Uint32Array(index),
    min: [-100, -100, -100], max: [100, 100, 100] };
}
const box = (x0, x1, y0, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const windows = (b, entry) => { addWindows([b], new Map([[b.egid, entry]])); return b; };
// the front's rows of windows at a place along it: [first, top] of the triangle there, or null where it has none
function rowsAt(b, x, y) {
  const p = b.position;
  for (let t = 0; t < b.index.length; t += 3) {
    const c = [...b.index.subarray(t, t + 3)];
    if (c.some((i) => p[3 * i + 2] !== 0)) continue;
    const side = (i, j) => (p[3 * j] - p[3 * i]) * (y - p[3 * i + 1]) - (p[3 * j + 1] - p[3 * i + 1]) * (x - p[3 * i]);
    if ([0, 1, 2].every((k) => side(c[k], c[(k + 1) % 3]) >= 0)) return b.facade?.[4 * c[0]] ? [b.facade2[4 * c[0]], b.facade[4 * c[0] + 1]] : null;
  }
  return undefined;
}
const area = ({ position: p, index }) => {
  let sum = 0;
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = index.subarray(t, t + 3);
    sum += Math.abs((p[3 * b] - p[3 * a]) * (p[3 * c + 1] - p[3 * a + 1]) - (p[3 * c] - p[3 * a]) * (p[3 * b + 1] - p[3 * a + 1])) / 2;
  }
  return sum;
};
const HOME = [3, 8011, 1020, 1122];

test('a tall house and its low wing in one wall each have their own rows', () => {
  // one outline with a step in its top, whose triangles go across the step
  const b = windows(building(1, [[5, 3], [0, 3], [0, 0], [25, 0], [25, 9], [5, 9]]), HOME);
  assert.deepEqual(rowsAt(b, 15, 4.5), [0, 3]);
  assert.deepEqual(rowsAt(b, 2, 1.5), [0, 1]);
  assert.ok(Math.abs(area(b) - area(b.plain)) < 1e-3);
  assert.ok(b.colour.every((c) => c === 200));
});

test('a dormer or a chimney in the wall does not cut it', () => {
  const b = windows(building(1, box(0, 20, 0, 9), box(8, 10, 9, 11.5)), HOME);
  assert.deepEqual(rowsAt(b, 3, 5), [0, 3]);
  assert.equal(new Set(b.facade.filter((_, i) => i % 4 === 0)).size, 1);   // one grid along the wall
});

test('a gable has the rows under its eaves', () => {
  const b = windows(building(1, [[0, 0], [12, 0], [12, 6], [6, 11], [0, 6]]), [2, 8011, 1020, 1110]);
  assert.deepEqual(rowsAt(b, 6, 3), [0, 2]);
});

test('the storeys are those of the tower, though its low wing is longer', () => {
  const b = windows(building(1, box(0, 20, 0, 60), box(20, 60, 0, 6)), [20, 8014, 1020, 1122]);
  assert.deepEqual(rowsAt(b, 10, 40), [0, 20]);
  assert.deepEqual(rowsAt(b, 40, 3), [0, 2]);
});

test('a home with more wall than its storeys fill has more rows, a hall no windows', () => {
  assert.deepEqual(rowsAt(windows(building(1, box(0, 12, 0, 6)), [1, 8014, 1020, 1110]), 6, 3.1), [0, 2]);
  assert.equal(rowsAt(windows(building(1, box(0, 12, 0, 8)), [1, 8014, 1060, 1265]), 6, 3.1), null);
});

test('low strips beside a gable in the middle keep their windows, in one grid with it', () => {
  const b = windows(building(1, box(3, 11.7, 0, 11.7), box(0, 3, 0, 9), box(11.7, 14.7, 0, 9)), HOME);
  for (const x of [1, 7, 14]) assert.deepEqual(rowsAt(b, x, 4.3), [0, 3]);
  assert.equal(new Set(b.facade.filter((_, i) => i % 4 === 0)).size, 1);
});

test('the rows of a part over a passage meet those beside it', () => {
  // 9 m high with three storeys, and beside it from 4 m up: its first whole row is the third
  const b = windows(building(1, box(0, 10, 0, 9), box(10, 16, 4, 15)), HOME), p = b.position;
  assert.equal(rowsAt(b, 13, 8)[0], 2);
  for (let i = 0; i < p.length / 3; i++) {
    if (p[3 * i + 2] === 0 && b.facade[4 * i]) assert.ok(Math.abs(b.window[2 * i + 1] * 3 - p[3 * i + 1]) < 1e-3);
  }
});

test('an office the register has no storeys for has those its height tells, another building none', () => {
  assert.deepEqual(rowsAt(windows(building(1, box(0, 12, 0, 15)), [0, 8014, 1060, 1220]), 6, 7.1), [0, 4]);
  assert.deepEqual(rowsAt(windows(building(1, box(0, 12, 0, 7)), [0, 8014, 1060, 1220]), 6, 3.4), [0, 2]);
  assert.equal(rowsAt(windows(building(1, box(0, 12, 0, 15)), [0, 8014, 1060, 1251]), 6, 7.1), null);
});

test('walls receive period wall colour and pitched-eaves distance in alpha', () => {
  // 10 m tall front wall (a = 0) topped by a pitched roof sloping from y = 10 at z = 0 up to y = 14 at z = -5
  const pos = new Float32Array([
    0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0,   // wall corners (0..3)
    0, 10, 0, 10, 10, 0, 10, 14, -5, 0, 14, -5,   // pitched roof corners (4..7)
  ]);
  const col = new Uint8Array([
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    180, 120, 100, 255, 180, 120, 100, 255, 180, 120, 100, 255, 180, 120, 100, 255,
  ]);
  const idx = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  const b = { egid: 42, position: pos, colour: col, index: idx, min: [0, 0, -5], max: [10, 14, 0], middle: [5, 2.5] };
  addWindows([b], new Map([[42, HOME]]));
  for (let v = 0; v < b.position.length / 3; v++) {
    const a = b.colour[4 * v + 3], y = b.position[3 * v + 1];
    if (a >= 128) {
      assert.deepEqual([...b.colour.subarray(4 * v, 4 * v + 4)], [180, 120, 100, 255]);
    } else {
      assert.ok(b.colour[4 * v] > 180 && b.colour[4 * v + 1] > 180, 'wall vertex has Bernese plaster RGB');
      const expectedAlpha = 127 - Math.round((10 - y) * 4);
      assert.equal(a, expectedAlpha, `eaves alpha at y=${y}`);
    }
  }
});
