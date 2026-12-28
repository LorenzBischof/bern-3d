// How a bus's bodies go round a bend, and its blinker at a stop.
import assert from 'node:assert/strict';
import test from 'node:test';
import { busPoses, MAX_BEND, stopBlinker } from '../viewer/bus-motion.js';
import { tripPattern } from '../viewer/transit-motion.js';
import { MODELS, vehicle } from '../viewer/vehicles.js';

const way = (points) => tripPattern({ stopFirst: [0, 2], stopHop: [0], hopFirst: [0, points.length],
  points: points.flatMap(([x, y]) => [x * 100, y * 100, 0]), seen: points.map(() => 1), stopTimes: [0, 0, 60, 60] }, 0, 'bus').path;
const buses = Object.keys(MODELS).filter((name) => MODELS[name].mode === 'bus');
const joints = (v, poses) => poses.slice(1, v.bodies.length).map((p, j) => {
  const q = poses[j], back = v.bodies[j].length / 2 + v.gap / 2, on = v.bodies[j + 1].length / 2 + v.gap / 2;
  return Math.hypot(q.x - q.fx * back - p.x - p.fx * on, q.y - q.fy * back - p.y - p.fy * on);
});

test('straight on, a bus is as long as its model and its bodies in line', () => {
  for (const name of buses) {
    const v = vehicle(`${name} bernmobil 1`, () => 0), poses = busPoses(way([[0, 0], [100, 0]]), 60, v, []);
    poses.forEach((p, j) => {
      assert.ok(Math.abs(p.x - (60 - v.bodies[j].front - v.bodies[j].length / 2)) < 1e-6, name);
      for (const angle of [p.ahead, p.behind, p.steer]) assert.ok(Math.abs(angle) < 1e-9, name);
    });
  }
});

test('round a corner the bodies stay joined, bend no more than they can and swing back', () => {
  for (const name of buses) {
    const v = vehicle(`${name} bernmobil 1`, () => 0), path = way([[0, 0], [60, 0], [60, 60]]);
    let most = 0;
    for (let d = 30; d < 115; d += 0.5) {
      const poses = busPoses(path, d, v, []);
      for (const gap of joints(v, poses)) assert.ok(gap < 1e-6, `${name}: ${gap} m apart at ${d}`);
      poses.forEach((p, j) => {
        assert.ok(Math.abs(p.ahead) <= MAX_BEND + 1e-9, name);
        if (j) { assert.ok(p.ahead === -poses[j - 1].behind); most = Math.max(most, p.ahead); }
      });
    }
    if (v.bodies.length > 1) assert.ok(most > 0.3, `${name} hardly bends: ${most}`);
    assert.ok(Math.abs(busPoses(path, 115, v, []).at(-1).ahead) < 0.02, name);
  }
});

test('where the way turns back on the spot no body jumps', () => {
  for (const name of buses) {
    const v = vehicle(`${name} bernmobil 1`, () => 0), path = way([[0, 0], [60, 0], [60, 3], [0, 3]]);
    let before = null;
    for (let d = 30; d < 110; d += 0.1) {
      const poses = busPoses(path, d, v, []);
      if (before) poses.forEach((p, j) => assert.ok(Math.hypot(p.x - before[j].x, p.y - before[j].y) < 1, `${name}: body ${j} at ${d}`));
      before = poses;
    }
  }
});

test('a bus blinks right as it pulls in and left as it pulls out', () => {
  const at = (stand, since, until) => stopBlinker({ stand, since, until });
  assert.deepEqual([at(false, 60, 8), at(false, 60, 3), at(true, 0.5, 20), at(true, 8, 12), at(true, 17, 3), at(false, 2, 60), at(false, 6, 60)], [0, 2, 2, 0, 1, 1, 0]);
  assert.equal(at(true, 30, Infinity), 0);   // at its last stop
});
