import assert from 'node:assert/strict';
import test from 'node:test';
import { tripPattern, tripDuration, successors, distanceAt, phase, pointAt } from '../viewer/transit-motion.js';

// Two equal 100 m legs, with no explicit dwell at the middle stop.
const data = {
  stopFirst: [0, 3], stopHop: [0, 1], hopFirst: [0, 2, 4],
  points: [0, 0, 0, 10000, 0, 0, 10000, 0, 0, 10000, 10000, 0],
  seen: [1, 1, 1, 0], stopTimes: [0, 0, 60, 60, 120, 120],
};

test('a shared stop joins the two legs and the second leg is hidden', () => {
  const { path } = tripPattern(data, 0, 'tram');
  assert.deepEqual(path.stops, [0, 100, 200]);
  const out = { set(...xyz) { this.xyz = xyz; } };
  assert.ok(pointAt(path, 75, out));
  assert.deepEqual(out.xyz, [75, 0, 0]);
  assert.ok(!pointAt(path, 125, out));
  assert.deepEqual(out.xyz, [100, 25, 0]);
});

for (const [mode, dwell] of [['bus', 15], ['tram', 20], ['rail', 30]]) {
  test(`${mode} brakes, waits at the stop and leaves on time`, () => {
    const { hops } = tripPattern(data, 0, mode);
    const arrival = 90 - dwell / 2;
    assert.equal(distanceAt(hops, 39), 0);
    assert.equal(phase(hops, arrival - 1).braking, true);
    assert.deepEqual(phase(hops, arrival), { stand: true, since: 0, until: dwell, braking: false });
    assert.equal(distanceAt(hops, 90), 100);
    assert.equal(phase(hops, arrival + dwell).stand, false);
    assert.equal(distanceAt(hops, 150), 200);
  });
}

test('the first and last second of a tram hop follow the same cosine ramp', () => {
  const { hops } = tripPattern(data, 0, 'tram');
  const firstSecond = 0.2865288805306264;
  assert.ok(Math.abs(distanceAt(hops, 41) - firstSecond) < 1e-10);
  assert.ok(Math.abs(distanceAt(hops, 79) - (100 - firstSecond)) < 1e-10);
});

test('a vehicle reaches its last stop and stands there before its trip ends', () => {
  const { hops } = tripPattern(data, 0, 'tram');
  const end = tripDuration(data, 0), arrival = hops.at(-1).t1;
  assert.equal(end - arrival, 40);
  assert.equal(distanceAt(hops, arrival), 200);
  assert.deepEqual(phase(hops, end - 5), { stand: true, since: 35, until: Infinity, braking: false });
});

test('a trip within one minute drives at a possible speed', () => {
  for (const middle of [[], [0, 0]]) {
    const stops = 2 + middle.length / 2;
    const short = { ...data, stopFirst: [0, stops], stopTimes: [0, 0, ...middle, 0, 0] };
    const { path, hops } = tripPattern(short, 0, 'bus');
    assert.ok(hops[0].t0 >= 0);
    assert.ok(hops.at(-1).t1 < tripDuration(short, 0));
    for (let s = 1; s <= 60; s++) assert.ok(distanceAt(hops, s) - distanceAt(hops, s - 1) < 10);
    assert.equal(distanceAt(hops, 60), path.dist.at(-1));
  }
});

// Stops 300 m apart along a line, all with one time each, the minutes they are due in as given.
const line = (minutes) => ({
  stopFirst: [0, minutes.length], stopHop: minutes.map((_, k) => k), hopFirst: minutes.map((_, k) => 2 * k),
  points: minutes.slice(1).flatMap((_, k) => [30000 * k, 0, 0, 30000 * (k + 1), 0, 0]),
  seen: minutes.slice(1).flatMap(() => [1, 1]), stopTimes: minutes.flatMap((m) => [60 * m, 60 * m]),
});

test('several stops in one minute are driven at a possible speed, each left in its minute', () => {
  for (const minutes of [[0, 1, 1, 2], [0, 0, 1, 2, 2, 3], [0, 2, 2, 4]]) {
    const { hops } = tripPattern(line(minutes), 0, 'bus');
    hops.forEach(({ t0, t1, v, a }, k) => {
      assert.ok(v <= 14.1 && a <= 1, `${minutes}: ${v} m/s, ${a} m/s²`);
      assert.ok(t0 >= 60 * minutes[k] && t0 < 60 * minutes[k] + 60, `${minutes}: leaves stop ${k} at ${t0} s`);
      if (k) assert.ok(t0 - hops[k - 1].t1 >= 5, `${minutes}: stands ${t0 - hops[k - 1].t1} s at stop ${k}`);
    });
    assert.ok(hops.at(-1).t1 >= 60 * minutes.at(-1) && hops.at(-1).t1 < 60 * minutes.at(-1) + 60);
  }
});

test('stands are shortened only where a hop is too fast', () => {
  const stands = (minutes) => { const { hops } = tripPattern(line(minutes), 0, 'bus'); return hops.slice(1).map((h, k) => h.t0 - hops[k].t1); };
  for (const s of stands([0, 1, 2, 3])) assert.ok(Math.abs(s - 15) < 1e-9);
  assert.ok(Math.min(...stands([0, 1, 1, 1, 2])) < 14);
});

test('a trip goes on as the next of its line only from the same place in the same minute', () => {
  // out along the first leg of `data` and back from its end; a third pattern starts elsewhere
  const t = {
    stopFirst: [0, 2, 4, 6], stopHop: [0, -1, 1, -1, 2, -1], hopFirst: [0, 2, 4, 6],
    points: [0, 0, 0, 10000, 0, 0, 10000, 100, 0, 0, 0, 0, 10000, 2000, 0, 0, 0, 0], seen: [1, 1, 1, 1, 1, 1],
    stopTimes: [0, 0, 60, 60, 0, 0, 60, 60, 0, 0, 60, 60], patMeta: [7, 0, 7, 0, 7, 0],
    trips: [0, 0, 0, 0, 2, 0, 60, 0, 1, 0, 60, 0, 1, 0, 120, 0],
  };
  assert.deepEqual([...successors(t, [0, 1, 2, 3])], [[0, 2]]);
  assert.equal(successors(t, [0, 1, 3]).size, 0);
  assert.equal(successors({ ...t, patMeta: [7, 0, 8, 0, 7, 0] }, [0, 1, 2, 3]).size, 0);
});

test('at its first and last stop a vehicle stands on the way that leads there and goes on', () => {
  // hop 1 runs along x from 100 to 200 m; hop 0 leads there from the south, bending into it, hop 2
  // turns back at its end and hop 3 goes on
  const t = {
    stopFirst: [0, 2], stopHop: [1, -1], hopFirst: [0, 3, 5, 7, 9], stopTimes: [0, 0, 60, 60],
    points: [9000, -5000, 0, 9000, 0, 0, 10000, 0, 0, 10000, 0, 0, 20000, 0, 0, 20000, 0, 0, 10000, 0, 0, 20000, 0, 0, 30000, 1000, 0],
    seen: [1, 1, 1, 1, 1, 1, 1, 1, 1],
  };
  const { path, hops } = tripPattern(t, 0, 'bus');
  const at = (d) => { const out = { set(...xyz) { this.xyz = xyz.map((x) => Math.round(x * 100) / 100); } }; return [pointAt(path, d, out), out.xyz]; };
  const first = distanceAt(hops, 0), last = distanceAt(hops, 1000);
  assert.equal(last - first, 100);
  assert.deepEqual(at(first), [true, [100, 0, 0]]);
  assert.deepEqual(at(first - 20), [true, [90, -10, 0]]);
  assert.deepEqual(at(last), [true, [200, 0, 0]]);
  assert.deepEqual(at(last + Math.hypot(100, 10)), [true, [300, 10, 0]]);
});

test('route lookup skips repeated points and keeps the correct side of a visibility boundary', () => {
  const { path } = tripPattern({
    stopFirst: [0, 2], stopHop: [0], hopFirst: [0, 6],
    points: [0, 0, 0, 500, 0, 0, 3200, 0, 0, 3200, 0, 0, 3200, 200, 0, 3200, 3200, 0],
    seen: [1, 1, 1, 1, 0, 1], stopTimes: [0, 0, 60, 60],
  }, 0, 'bus');
  const out = { set(...xyz) { this.xyz = xyz; } };
  for (const [d, visible, xyz] of [
    [31, true, [31, 0, 0]], [32, false, [32, 0, 0]], [35, false, [32, 3, 0]],
    [64, false, [32, 32, 0]], [66, false, [32, 34, 0]], [-1, true, [-1, 0, 0]],
  ]) {
    assert.equal(pointAt(path, d, out), visible);
    assert.deepEqual(out.xyz, xyz);
  }
});
