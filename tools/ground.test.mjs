// build/ground.mjs: a road with a kerb along it, on a square of ground made up for the test.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MeshoptSimplifier } from 'meshoptimizer';
import { ORIGIN } from '../build/grid.mjs';
import { COVER, LINES, PAINT_FAR, SURFACE, checkCrossings, finishGround, groundPart, rgb } from '../build/ground.mjs';

const KINDS = ['Strasse_Weg', 'Trottoir', 'Fussgaengerstreifen'], KERB = 0.12, STEPS = 50, AT = 24;   // 20 m apart; the kerb at the 24th

await MeshoptSimplifier.ready;

// a square of 1 km: the road at 0 m, the pavement KERB higher and not joined to it, as the TIN has it
function square() {
  const raw = [], tris = [], cover = [];
  const strip = (from, to, height, kind) => {
    const first = raw.length / 3, across = to - from + 1;
    for (let j = 0; j <= STEPS; j++) for (let i = from; i <= to; i++) raw.push(i * 20000, j * 20000, height * 1000);
    for (let j = 0; j < STEPS; j++) for (let i = 0; i < across - 1; i++) {
      const a = first + j * across + i;
      tris.push(a, a + 1, a + across + 1, a, a + across + 1, a + across);
      cover.push(kind, kind);
    }
  };
  strip(0, AT, 0, 0);
  strip(AT, STEPS, KERB, 1);
  return finishGround({ raw: Int32Array.from(raw), tris: Uint32Array.from(tris), cover: Uint8Array.from(cover), e0: 0, n0: 0 }, KINDS, []);
}
const all = (g) => [...Array(g.index.length / 3).keys()];
const corners = ({ position }) => new Set(Array.from({ length: position.length / 3 }, (_, v) => position.subarray(3 * v, 3 * v + 3).join()));

test('a coarse square closes its kerbs, and simplifies along them', () => {
  const g = square(), part = groundPart(g, all(g), 0.5), { position, index } = part;
  // away from the square's edges the two sides are at one height between them
  const kerb = [...corners(part)].map((c) => c.split(',').map(Number)).filter(([x, y, z]) => x === AT * 20 && z < -0.1 && z > -999.9 && y > -1);
  assert.ok(kerb.every(([, y]) => Math.abs(y - KERB / 2) < 1e-4), JSON.stringify(kerb));
  assert.ok(index.length / 3 < 0.3 * all(g).length, `${index.length / 3} of ${all(g).length} triangles left`);
  assert.ok(position.every(Number.isFinite));
});

test('the nearest keep the step', () => {
  const g = square(), heights = new Set([...corners(groundPart(g, all(g), 0.03))].map((c) => c.split(',').map(Number)).filter(([x]) => x === AT * 20).map(([, y]) => +y.toFixed(3)));
  assert.ok(heights.has(0) && heights.has(KERB) && !heights.has(KERB / 2));
});

test('a part keeps every corner of its border, and nothing folds over', () => {
  const g = square(), left = all(g).filter((t) => g.middle[2 * t] < 700), part = groundPart(g, left, 0.5), has = corners(part);
  const { position, index } = part;
  for (let j = 0; j <= STEPS; j++) assert.ok(has.has([700, Math.fround(KERB), j ? -20 * j : 0].join()) || has.has([700, Math.fround(KERB), -20 * j].join()), `(700, ${20 * j})`);
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => 3 * index[t + k]);
    const area = (position[b + 2] - position[a + 2]) * (position[c] - position[a]) - (position[b] - position[a]) * (position[c + 2] - position[a + 2]);
    assert.ok(area > -2e-4, `triangle ${t / 3}`);
  }
});

test('a square keeps the stripes of a crossing for the shader until they are its mean colour', () => {
  const xs = [0, 100, 100.5, 101, 101.5, 102, 200], ys = [0, 100, 104, 200];
  const raw = [], tris = [], cover = [];
  for (const y of ys) for (const x of xs) raw.push(Math.round(x * 1000), Math.round(y * 1000), 0);
  for (let j = 0; j + 1 < ys.length; j++) for (let i = 0; i + 1 < xs.length; i++) {
    const a = j * xs.length + i, stripe = j === 1 && (i === 1 || i === 3);
    tris.push(a, a + 1, a + xs.length + 1, a, a + xs.length + 1, a + xs.length);
    cover.push(stripe ? 1 : 0, stripe ? 1 : 0);
  }
  const rect = (x0, x1) => [[[ORIGIN[0] + x0, ORIGIN[1] + 100], [ORIGIN[0] + x1, ORIGIN[1] + 100],
    [ORIGIN[0] + x1, ORIGIN[1] + 104], [ORIGIN[0] + x0, ORIGIN[1] + 104]]];
  const g = finishGround({ raw: Int32Array.from(raw), tris: Uint32Array.from(tris), cover: Uint8Array.from(cover), e0: 0, n0: 0 },
    ['Strasse_Weg', 'Fussgaengerstreifen'], [{ outlines: [rect(100, 100.5), rect(101, 101.5)] }]);
  const fine = groundPart(g, all(g), 0.25), coarse = groundPart(g, all(g), 0.5);
  const alphas = (p) => Array.from({ length: p.colour.length / 4 }, (_, i) => p.colour[4 * i + 3]);
  assert.deepEqual(new Set(alphas(fine)), new Set([1, 123, 245, 255]));
  assert.ok(alphas(coarse).every((a) => a === 255), 'coarse bakes crossing to solid colour');
});

test('a line of paint has the colour round it, a thin one until the shader has faded it, and a wide one is plain ground', () => {
  const xs = [0, 100, 100.12, 200, 201, 300], ys = [0, 100, 104, 200], raw = [], tris = [], cover = [];
  for (const y of ys) for (const x of xs) raw.push(Math.round(x * 1000), Math.round(y * 1000), 0);
  for (let j = 0; j + 1 < ys.length; j++) for (let i = 0; i + 1 < xs.length; i++) {
    const a = j * xs.length + i, kind = j === 1 && i === 1 ? 1 : j === 1 && i === 3 ? 2 : 0;
    tris.push(a, a + 1, a + xs.length + 1, a, a + xs.length + 1, a + xs.length);
    cover.push(kind, kind);
  }
  const g = finishGround({ raw: Int32Array.from(raw), tris: Uint32Array.from(tris), cover: Uint8Array.from(cover), e0: 0, n0: 0 },
    ['Strasse_Weg', LINES[0], LINES[3]], []);
  for (const error of [0.03, 0.25, 0.5]) {
    const { position, colour } = groundPart(g, all(g), error), line = [], wide = [];
    for (let v = 0; v < colour.length / 4; v++) {
      if (colour[4 * v + 3] === 246) line.push(v);
      else if (colour.subarray(4 * v, 4 * v + 3).join() === rgb(COVER[LINES[3]]).join()) wide.push(v);
    }
    assert.deepEqual(new Set(line.map((v) => `${position[3 * v].toFixed(2)},${-position[3 * v + 2]}`)), new Set(error < PAINT_FAR ? ['100.00,100', '100.12,100', '100.00,104', '100.12,104'] : []), `${error} m`);
    for (const v of line) assert.deepEqual([...colour.subarray(4 * v, 4 * v + 3)], rgb(COVER.Strasse_Weg));
    assert.ok(wide.length >= 4 && wide.every((v) => colour[4 * v + 3] === 255));
  }
});

test('a material has its colour on whatever cover', () => {
  const g = square(), nt = g.index.length / 3, made = ['', 'sett', 'tartan'];
  const surface = Uint8Array.from({ length: nt }, (_, t) => (g.middle[2 * t + 1] < 500 ? 1 : g.middle[2 * t] > 600 ? 2 : 0));
  const cover = g.cover.map((k, t) => (g.middle[2 * t + 1] > 900 ? 2 : k));   // paint that is in no crossing stays
  const h = finishGround({ raw: g.raw, tris: g.tris, cover, surface, e0: 0, n0: 0 }, KINDS, [], made);
  for (let t = 0; t < nt; t++) {
    const want = rgb(surface[t] && cover[t] !== 2 ? SURFACE[made[surface[t]]] : COVER[KINDS[cover[t]]]);
    for (let k = 0; k < 3; k++) assert.deepEqual([...h.colour.subarray(4 * h.index[3 * t + k], 4 * h.index[3 * t + k] + 3)], want);
  }
});

test('3D stairs keep flat tread and vertical riser normals in leaf tiles and weld cleanly in coarse tiles', () => {
  const kinds = ['Strasse_Weg', 'Treppe', 'Stufenkante', 'Randstein'];
  const raw = [], tris = [], cover = [];
  const N = 10, tread = 300, riser = 170, width = 2000;   // mm
  const addQuad = (p0, p1, p2, p3, k) => {
    const base = raw.length / 3;
    raw.push(...p0, ...p1, ...p2, ...p3);
    tris.push(base, base + 1, base + 2, base, base + 2, base + 3);
    cover.push(k, k);
  };
  for (let i = 0; i < N; i++) {
    const x0 = 10000 + i * tread, x1 = x0 + tread, z = i * riser;
    // horizontal tread facing up
    addQuad([x0, 10000, z], [x1, 10000, z], [x1, 10000 + width, z], [x0, 10000 + width, z], 1);
    if (i + 1 < N) {
      // vertical riser facing west (-x) toward lower tread
      const zHi = (i + 1) * riser;
      addQuad([x1, 10000 + width, z], [x1, 10000, z], [x1, 10000, zHi], [x1, 10000 + width, zHi], 2);
    }
  }
  const g = finishGround({ raw: Int32Array.from(raw), tris: Uint32Array.from(tris), cover: Uint8Array.from(cover), e0: 0, n0: 0 }, kinds, []);
  // In the leaf (error 0.03), all N tread heights and vertical risers are preserved with crisp normals
  const leaf = groundPart(g, all(g), 0.03);
  const ys = new Set();
  let upNormals = 0, horizNormals = 0;
  for (let v = 0; v < leaf.position.length / 3; v++) {
    ys.add(Math.round(leaf.position[3 * v + 1] * 1000));
    const ny = leaf.normal[3 * v + 1];
    if (ny > 0.99) upNormals++;
    if (Math.abs(ny) < 0.01) horizNormals++;
  }
  assert.equal(ys.size, N, `expected ${N} distinct step heights, got ${ys.size}`);
  assert.ok(upNormals > 0 && horizNormals > 0, `expected separate flat tread (${upNormals}) and vertical riser (${horizNormals}) normals`);
  // In a coarse square (error 0.5), risers (17 cm <= 20 cm STEP) weld and drop
  const coarse = groundPart(g, all(g), 0.5);
  assert.ok(coarse.index.length / 3 < leaf.index.length / 3 * 0.6,
    `coarse stair kept ${coarse.index.length / 3} of ${leaf.index.length / 3} triangles`);
});

test('a marking that the ground lacks stops the build, but not one that is joined to another of its paint', () => {
  const e0 = 0, n0 = 0, at = ([x, y]) => [x + ORIGIN[0], y + ORIGIN[1]], box = (x0, x1, y0, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const mark = (ring, paint = 'white') => ({ label: 'mark', paint, outlines: [[ring.map(at)]] });
  // the ground has the outline round two lines side by side, the shorter of which has none of its corners there
  const ground = { e0, n0, raw: Int32Array.from(box(10, 50, 10, 10.5).flatMap(([x, y]) => [x * 1000, y * 1000, 0])), tris: Uint32Array.of(0, 1, 2, 0, 2, 3), cover: Uint8Array.of(0, 0) };
  const check = (...markings) => () => checkCrossings(() => ({ crossings: [], markings }), [ground], ['Markierung_weiss']);
  const long = mark(box(10, 50, 10, 10.5)), inner = box(20, 30, 10.1, 10.5);
  assert.doesNotThrow(check(long, mark(inner)));
  assert.throws(check(long, mark(inner, 'yellow')), /1 crossings and markings/);
  assert.throws(check(long, mark(box(20, 30, 20, 20.2))), /1 crossings and markings/);
  // two that the ground lacks don't vouch for each other
  assert.throws(check(long, mark(box(20, 30, 20, 20.2)), mark(box(30, 40, 20, 20.2))), /2 crossings and markings/);
  // the middles of both are in the next square
  assert.throws(check(mark(box(980, 1200, 20, 20.5)), mark(box(990, 1100, 20, 20.5))), /2 crossings and markings/);
});

test('a sliver folded from the start does not keep the whole square from being simplified', () => {
  // a flat street of 20 by 20 fields of 1 m, and beside it a kerb's face that a cut left folded by 4 cm² seen from above
  const raw = [], tris = [], n = 20;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) raw.push(100000 + 1000 * i, 100000 + 1000 * j, 0);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const a = i * (n + 1) + j, b = a + n + 1;
    tris.push(a, b, b + 1, a, b + 1, a + 1);
  }
  const first = raw.length / 3;
  raw.push(130000, 100000, 0, 130000, 101000, 150, 130001, 100200, 500);
  tris.push(first, first + 1, first + 2);
  const g = finishGround({ raw: Int32Array.from(raw), tris: Uint32Array.from(tris), cover: Uint8Array.from({ length: tris.length / 3 }, () => 0), e0: 0, n0: 0 }, KINDS, []);
  const all = Array.from({ length: tris.length / 3 }, (_, t) => t), { index } = groundPart(g, all, 0.25);
  assert.ok(index.length < tris.length / 2, `${index.length / 3} of ${tris.length / 3} triangles left`);
});
