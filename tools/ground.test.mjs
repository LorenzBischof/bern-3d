// build/ground.mjs: a road with a kerb along it, on a square of ground made up for the test.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MeshoptSimplifier } from 'meshoptimizer';
import { finishGround, groundPart } from '../build/ground.mjs';

const KINDS = ['Strasse_Weg', 'Trottoir'], KERB = 0.12, STEPS = 50, AT = 24;   // 20 m apart; the kerb at the 24th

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
