// How a tram's and a train's bodies go round a bend.
import assert from 'node:assert/strict';
import test from 'node:test';
import { railPoses } from '../viewer/rail-motion.js';
import { tripPattern } from '../viewer/transit-motion.js';
import { MODELS, vehicle } from '../viewer/vehicles.js';

const way = (points) => tripPattern({ stopFirst: [0, 2], stopHop: [0], hopFirst: [0, points.length],
  points: points.flatMap(([x, y]) => [x * 100, y * 100, 0]), seen: points.map(() => 1), stopTimes: [0, 0, 60, 60] }, 0, 'rail').path;
const trains = Object.keys(MODELS).filter((name) => MODELS[name].bodies[0].pivots);
// straight on, a curve of radius r to the left, and straight on
const curve = (r) => way([[-600, 0], ...Array.from({ length: 91 }, (_, i) => { const t = i * Math.PI / 180; return [r * Math.sin(t), r * (1 - Math.cos(t))]; }), [r, r + 600]]);
const ends = (p, length) => [1, -1].map((s) => [p.x + s * p.fx * length / 2, p.y + s * p.fy * length / 2]);

test('straight on, a train is as long as its model and its bodies in line', () => {
  for (const name of trains) {
    const v = vehicle(`${name} bernmobil 1`, () => 0), poses = railPoses(way([[0, 0], [600, 0]]), 500, v, []);
    poses.forEach((p, j) => {
      assert.ok(Math.abs(p.x - (500 - v.bodies[j].front - v.bodies[j].length / 2)) < 1e-6 && Math.abs(p.y) < 1e-9, `${name}, body ${j}: ${p.x}`);
      assert.ok(Math.abs(p.ahead) < 1e-9 && Math.abs(p.behind) < 1e-9, name);
    });
  }
});

test('round a curve the bodies keep together and to the track', () => {
  for (const name of trains) {
    const tram = MODELS[name].mode === 'tram', r = tram ? 20 : 150, path = curve(r), v = vehicle(`${name} bernmobil 1`, () => 0);
    for (let d = 600; d < 600 + 1.6 * r + v.length; d += 3) {
      const poses = railPoses(path, d, v, []);
      poses.forEach((p, j) => {
        const body = v.bodies[j], [front, rear] = ends(p, body.length);
        if (j) {
          const before = ends(poses[j - 1], v.bodies[j - 1].length)[1];
          assert.ok(Math.abs(Math.hypot(front[0] - before[0], front[1] - before[1]) - v.gap) < 0.2, `${name}: ${Math.hypot(front[0] - before[0], front[1] - before[1])} m between ${j - 1} and ${j}`);
          assert.ok(p.ahead === -poses[j - 1].behind && Math.abs(p.ahead) < (tram ? 0.75 : 0.3), `${name} bends ${p.ahead}`);
        }
        for (const [x, y] of [front, [p.x, p.y], rear]) if (x > 0 && y < r) assert.ok(Math.abs(Math.hypot(x, y - r) - r) < 1.5, `${name}, body ${j} is ${Math.hypot(x, y - r) - r} m off`);
      });
    }
  }
});

test('where the way turns back on the spot no body jumps, and none folds up', () => {
  for (const name of trains) {
    const v = vehicle(`${name} bernmobil 1`, () => 0), path = way([[-600, 0], [0, 0], [0, 0.5], [-600, 0.5]]);
    let before = null;
    for (let d = 500; d < 700 + v.length; d += 0.5) {
      const poses = railPoses(path, d, v, []);
      poses.forEach((p, j) => {
        assert.ok(Math.abs(p.ahead) < 1.6, `${name}: body ${j} bends ${p.ahead} at ${d}`);
        if (before) assert.ok(Math.hypot(p.x - before[j].x, p.y - before[j].y) < 0.6, `${name}: body ${j} jumps ${Math.hypot(p.x - before[j].x, p.y - before[j].y)} m at ${d}`);
      });
      before = poses.map((p) => ({ ...p }));
    }
  }
});

test('two units are only coupled', () => {
  const v = vehicle('nina bls 2', () => 0), poses = railPoses(curve(150), 660, v, []);
  assert.equal(v.bodies.length, 6);
  assert.equal(poses[2].behind, 0);
  assert.ok(poses[1].behind !== 0);
});
