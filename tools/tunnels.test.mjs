// build/tunnels.mjs: a short underpass is open from one side to the other, and its two mouths leave
// the road in front of each other as it is.
import assert from 'node:assert/strict';
import test from 'node:test';
import { cutFronts, parkTunnels, prepareTunnels } from '../build/tunnels.mjs';
import { parkRailwayOpen } from '../viewer/park-doors.js';

const ROAD = 500, BANK = 503.2, ACROSS = 60;   // m: the road's and the embankment's heights, and how far the ground goes across

// a flat road along x from 0 to 100, through embankments from x = `from` to `to`, their sides steep
// up to a ledge just under the opening's height, so that the hill starts well in front of the face,
// and their tops thinner over the opening than the tube's roof, so that the cut runs right through
function embankments(...banks) {
  const rows = [[0, ROAD], ...banks.flatMap(([from, to]) => [
    [from, ROAD], [from + 0.5, ROAD + 2.6], [from + 2.5, ROAD + 2.9], [from + 3, BANK],
    [to - 3, BANK], [to - 2.5, ROAD + 2.9], [to - 0.5, ROAD + 2.6], [to, ROAD],
  ]), [100, ROAD]], raw = [], tris = [];
  for (const [x, h] of rows) raw.push(x * 1000, 0, h * 1000, x * 1000, ACROSS * 1000, h * 1000);
  for (let i = 0; i + 1 < rows.length; i++) tris.push(2 * i, 2 * i + 2, 2 * i + 3, 2 * i, 2 * i + 3, 2 * i + 1);
  return { raw: Int32Array.from(raw), tris: Uint32Array.from(tris), cover: new Uint8Array(tris.length / 3), e0: 0, n0: 0 };
}

// the ground and the tunnels through it, each a path from x = `from` to `to`
function tunnels(ground, ...paths) {
  const line = (from, to) => [from, to].map((x) => [x * 10, 300, ROAD * 100]);   // dm, and cm up
  return { ground, ...prepareTunnels([ground], paths.map((p) => ({ class: '2m Weg', kind: 'road', name: '', line: line(...p) })), [0, 0], [], []) };
}
const underpass = (from, to) => tunnels(embankments([from, to]), [0, 100]);

const groundTriangles = ({ raw, tris }) => Array.from({ length: tris.length / 3 }, (_, t) =>
  [0, 1, 2].map((k) => [0, 1, 2].map((i) => raw[3 * tris[3 * t + k] + i] / 1000)));
const builtTriangles = ({ position, index }) => Array.from({ length: index.length / 3 }, (_, t) =>
  [0, 1, 2].map((k) => { const v = 3 * index[3 * t + k]; return [position[v], -position[v + 2], position[v + 1]]; }));

// the heights of the triangles at a point
function heights(triangles, x, n) {
  const area = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]), at = [x, n], out = [];
  for (const [a, b, c] of triangles) {
    const whole = area(a, b, c), w = [area(b, c, at), area(c, a, at), area(a, b, at)].map((v) => v / whole);
    if (whole && w.every((v) => v >= 0)) out.push(w[0] * a[2] + w[1] * b[2] + w[2] * c[2]);
  }
  return out;
}

// where the way along x at (`n`, `h`) from x0 to x1 meets the front of a triangle
function blocks(triangles, n, h, x0, x1) {
  const way = Math.sign(x1 - x0), hits = [];
  for (const [a, b, c] of triangles) {
    const area = (p, q, y, z) => (q[1] - p[1]) * (z - p[2]) - (q[2] - p[2]) * (y - p[1]);   // seen along x
    const whole = area(a, b, c[1], c[2]);
    if (whole * way >= 0) continue;   // its back, or edge on
    const [u, v, w] = [area(b, c, n, h), area(c, a, n, h), area(a, b, n, h)].map((x) => x / whole);
    if (u < 0 || v < 0 || w < 0) continue;
    const x = u * a[0] + v * b[0] + w * c[0];
    if (x > Math.min(x0, x1) && x < Math.max(x0, x1)) hits.push(x);
  }
  return hits;
}

for (const length of [10, 16, 24]) {
  test(`the way through an underpass of ${length} m is clear both ways`, () => {
    const { ground, mouths, buildings } = underpass(40, 40 + length);
    assert.equal(mouths.length, 2);
    const triangles = [...groundTriangles(ground), ...buildings.flatMap(builtTriangles)];
    for (const n of [29.1, 30.1, 30.9]) {
      assert.deepEqual(blocks(triangles, n, ROAD + 1.2, 10, 90), []);
      assert.deepEqual(blocks(triangles, n, ROAD + 1.2, 90, 10), []);
    }
  });

  // (to a few cm, which the cut leaves at the hill's foot)
  test(`the road in front of an underpass of ${length} m keeps its height`, () => {
    const { ground, mouths } = underpass(40, 40 + length), triangles = groundTriangles(ground);
    const [west, east] = mouths.map((m) => m.e).sort((a, b) => a - b);
    for (let off = 0.1; off < 25; off += 0.25) {
      for (const [x, n] of [west - off, east + off].flatMap((x) => [[x, 28.7], [x, 30.1], [x, 31.3]])) {
        const h = heights(triangles, x, n);
        assert.ok(h.length && h.every((v) => Math.abs(v - ROAD) < 0.1), `${h} m at ${x}, ${n}`);
      }
    }
  });
}

test('two underpasses with a short gap between them are both clear', () => {
  const { ground, mouths, buildings } = tunnels(embankments([24, 44], [50, 70]), [0, 46], [48, 100]);
  assert.equal(mouths.length, 4);
  const triangles = [...groundTriangles(ground), ...buildings.flatMap(builtTriangles)];
  assert.deepEqual(blocks(triangles, 30.1, ROAD + 1.2, 10, 90), []);
  assert.deepEqual(blocks(triangles, 30.1, ROAD + 1.2, 90, 10), []);
});

test('a long tunnel is closed in black behind each mouth', () => {
  const { ground, buildings } = underpass(25, 75);
  const triangles = [...groundTriangles(ground), ...buildings.flatMap(builtTriangles)];
  assert.equal(blocks(triangles, 30.1, ROAD + 1.2, 10, 50).length, 1);
  assert.equal(blocks(triangles, 30.1, ROAD + 1.2, 90, 50).length, 1);
});

for (const far of [64, 80]) test(`a park railway's tunnel of ${far - 40} m is open through a low mound, its shed beside it closed`, () => {
  const TOP = 502.4, rows = [[0, ROAD], [40, ROAD], [41, TOP], [far - 1, TOP], [far, ROAD], [100, ROAD]], raw = [], tris = [];
  for (const [x, h] of rows) raw.push(x * 1000, 0, h * 1000, x * 1000, ACROSS * 1000, h * 1000);
  for (let i = 0; i + 1 < rows.length; i++) tris.push(2 * i, 2 * i + 2, 2 * i + 3, 2 * i, 2 * i + 3, 2 * i + 1);
  const ground = { raw: Int32Array.from(raw), tris: Uint32Array.from(tris), cover: new Uint8Array(tris.length / 3), e0: 0, n0: 0 };
  const track = (seen, n, ...xs) => xs.map((x) => [x, n, ROAD, seen]);
  const tracks = [track(1, 30, 0, 40), track(0, 30, 40, far), track(1, 30, far, 100), track(1, 32, 0, 40), track(0, 32, 40, 52)];
  const { mouths, buildings, parkDoors } = prepareTunnels([ground], parkTunnels({ meta: tracks.flatMap(() => [3, 3]), tracks }), [0, 0], [], tracks);
  assert.equal(mouths.length, 3);
  assert.equal(parkDoors.length, 2);
  assert.deepEqual(mouths.map((m) => m.shape), ['arch', 'arch', 'box']);
  const triangles = [...groundTriangles(ground), ...buildings.flatMap(builtTriangles)];
  for (const [n, h] of [[29.6, 1.2], [30.0, 1.5], [30.4, 1.2]]) {
    assert.deepEqual(blocks(triangles, n, ROAD + h, 10, 90), []);
    assert.deepEqual(blocks(triangles, n, ROAD + h, 90, 10), []);
  }
  const [end] = blocks(triangles, 32.1, ROAD + 0.4, 10, 90);
  assert.ok(end > 50 && end < 54, `${end}`);
});

test('a wide joined park railway arch keeps its voussoirs on the opening profile', () => {
  const TOP = 502.4, rows = [[0, ROAD], [40, ROAD], [41, TOP], [63, TOP], [64, ROAD], [100, ROAD]], raw = [], tris = [];
  for (const [x, h] of rows) raw.push(x * 1000, 0, h * 1000, x * 1000, ACROSS * 1000, h * 1000);
  for (let i = 0; i + 1 < rows.length; i++) tris.push(2 * i, 2 * i + 2, 2 * i + 3, 2 * i, 2 * i + 3, 2 * i + 1);
  const ground = { raw: Int32Array.from(raw), tris: Uint32Array.from(tris), cover: new Uint8Array(tris.length / 3), e0: 0, n0: 0 };
  const track = (seen, n, ...xs) => xs.map((x) => [x, n, ROAD, seen]);
  const tracks = [30, 30.5].flatMap((n) => [track(1, n, 0, 40), track(0, n, 40, 64), track(1, n, 64, 100)]);
  const { mouths, buildings } = prepareTunnels([ground], parkTunnels({ meta: tracks.flatMap(() => [3, 3]), tracks }), [0, 0], [], tracks);
  const m = mouths.find((x) => x.d[0] > 0.5);
  assert.ok(m && m.width > m.height * 0.9, `expected wide joined mouth, got width=${m?.width}`);
  const crown = builtTriangles(buildings[mouths.indexOf(m)]).flat()
    .filter(([e, n]) => Math.abs(e - (m.e - m.wall - 0.04)) < 1e-3 && Math.abs(n - m.n) < 1e-3)
    .map(([, , z]) => z - m.z);
  assert.ok(crown.length > 0);
  assert.ok(Math.abs(Math.min(...crown) - m.height) < 1e-3, `inner crown ${Math.min(...crown)} != ${m.height}`);
});

// the survey's outline of a cover over the road from x0 to x1 and n0 to n1, in cm
const cover = (x0, x1, n0, n1) => [[[x0, n0], [x1, n0], [x1, n1], [x0, n1]].map((p) => p.map((v) => v * 100))];
const surveyedUnder = (line, surveyed) => prepareTunnels([embankments([40, 60])], line ? [{ class: '2m Weg', kind: 'road', name: '',
  line: [[0, 300, ROAD * 100], [1000, 300, ROAD * 100]] }] : [], [0, 0], [], [], { lines: [], ...surveyed });

test('the openings are where the survey has them, as wide as there, and no others', () => {
  for (const [line, lines] of [[true, []], [false, [{ class: '2m Weg', kind: 'road', name: '', line: [[2000, 3000], [8000, 3000]] }]]]) {
    const { mouths, fitted } = surveyedUnder(line, { outlines: [cover(41, 58, 28, 33)], lines });
    assert.equal(fitted, 2);
    assert.equal(mouths.length, 2);
    for (const m of mouths) {
      assert.ok(Math.abs(m.width - 5) < 0.01 && Math.abs(m.n - 30.5) < 0.01, `${m.width} m wide at ${m.n}`);
      assert.ok(Math.abs(m.e - m.d[0] * m.wall - (m.d[0] > 0 ? 41 : 58)) < 0.01, `the portal's face at ${m.e - m.d[0] * m.wall}`);
      assert.ok(m.height <= BANK - ROAD && Math.abs(m.z - ROAD) < 0.1);
    }
  }
});

test('an outline much wider than the road keeps the width of its class, and one without ground over it has no opening', () => {
  assert.deepEqual(surveyedUnder(true, { outlines: [cover(41, 58, 15, 45)] }).mouths.map((m) => m.width), [3, 3]);
  const open = surveyedUnder(true, { outlines: [cover(10, 20, 28, 33)] });
  assert.equal(open.fitted, 0);
  assert.equal(open.mouths.length, 2);   // the embankment's, which the survey doesn't have
});

// a wall across the road from n = `from` to `to`, its foot and top at z0 and z1, as build.mjs has the barriers
function wallAcross(x, from, to, z0, z1) {
  return { position: Float32Array.of(x, z0, -from, x, z0, -to, x, z1, -to, x, z1, -from), index: Uint32Array.of(0, 2, 1, 0, 3, 2),
    colour: new Uint8Array(16).fill(255), min: [x, from, z0], max: [x, to, z1] };
}

test('a wall surveyed across a mouth is open there, and stays beside it, above it and away from it', () => {
  const built = underpass(25, 75), west = built.mouths.find((m) => m.d[0] > 0);
  const wall = wallAcross(west.e - west.wall - 0.2, 20, 40, ROAD - 0.1, west.top + 1), away = wallAcross(10, 20, 40, ROAD - 0.1, ROAD + 2);
  const before = away.index.length;
  assert.ok(cutFronts([wall, away], built) > 0);
  assert.equal(away.index.length, before);
  const left = builtTriangles(wall);
  for (const h of [0.2, 1.2, west.top - ROAD + 0.1]) assert.deepEqual(blocks(left, 30.1, ROAD + h, 10, 90), []);
  assert.equal(blocks(left, 30.1, west.top + 0.5, 10, 90).length, 1);
  for (const n of [30 - west.edge - 0.1, 30 + west.edge + 0.1]) assert.equal(blocks(left, n, ROAD + 1.2, 10, 90).length, 1);
});

test('park railway tunnel doors follow weekday and weekend opening hours', () => {
  // 2026-07-01 is a Wednesday (13:30–16:00), 2026-07-04 is a Saturday (10:30–16:00)
  assert.equal(parkRailwayOpen('2026-07-01', 12 * 3600), false);
  assert.equal(parkRailwayOpen('2026-07-01', 13.5 * 3600 - 1), false);
  assert.equal(parkRailwayOpen('2026-07-01', 13.5 * 3600), true);
  assert.equal(parkRailwayOpen('2026-07-01', 15.9 * 3600), true);
  assert.equal(parkRailwayOpen('2026-07-01', 16 * 3600), false);
  assert.equal(parkRailwayOpen('2026-07-04', 10.5 * 3600 - 1), false);
  assert.equal(parkRailwayOpen('2026-07-04', 10.5 * 3600), true);
  assert.equal(parkRailwayOpen('2026-07-04', 12 * 3600), true);
  assert.equal(parkRailwayOpen('2026-07-04', 16 * 3600), false);
});
