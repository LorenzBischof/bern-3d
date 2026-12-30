// build/land.mjs: a river between steep banks in the city's stand-ins, on ground made up for the test.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MeshoptSimplifier } from 'meshoptimizer';
import { COVER, PAINTED, SURFACE, rgb } from '../build/ground.mjs';
import { OVERVIEW, PREVIEW, lowestWater, previewPart } from '../build/land.mjs';

await MeshoptSimplifier.ready;

const KINDS = ['Gewaesser_fliessendes', 'Acker_Wiese_Weide'];
// the river runs diagonally, 60 m wide, falling 2 per mille, between banks of 45 degrees
const across = (x, y) => (y - x) / Math.SQRT2, WIDE = 30;
const level = (x, y) => 500 - 0.002 * (x + y) / Math.SQRT2;
const wet = (x, y) => Math.abs(across(x, y)) < WIDE;
const cover = (x, y) => ({ kind: wet(x, y) ? 0 : 1, z: level(x, y) + Math.min(40, Math.max(0, Math.abs(across(x, y)) - WIDE)) });

// its surface in a square from (0, 0), as strips of triangles along it (glTF's axes)
function river(size) {
  const position = [], index = [], corner = (along, side) => {
    const x = (along - side) / Math.SQRT2, y = (along + side) / Math.SQRT2;
    position.push(x, level(x, y), -y);
  };
  for (let along = 100; along <= size * Math.SQRT2 - 100; along += 50) { corner(along, -WIDE); corner(along, WIDE); }
  for (let v = 0; v + 3 < position.length / 3; v += 2) index.push(v, v + 2, v + 3, v, v + 3, v + 1);
  return { position, index };
}

// the height of a part at a point, the highest of its triangles there
function heightAt({ position: p, index }, x, y) {
  let top = -Infinity;
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => { const v = 3 * index[t + k]; return [p[v], -p[v + 2], p[v + 1]]; });
    const d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (!d) continue;
    const u = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / d, v = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / d;
    if (u >= 0 && v >= 0 && u + v <= 1) top = Math.max(top, a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]));
  }
  return top;
}

for (const size of [PREVIEW, OVERVIEW]) {
  test(`the ground of a ${size} m square stays under its water`, () => {
    const { part } = previewPart({ at: () => 0 }, cover, { kinds: KINDS }, 0, 0, size, () => false, [river(size)]);
    for (let along = 200; along < size * Math.SQRT2 - 200; along += 37) {
      for (const side of [-0.98 * WIDE, -15, 0, 15, 0.98 * WIDE]) {
        const x = (along - side) / Math.SQRT2, y = (along + side) / Math.SQRT2, ground = heightAt(part, x, y);
        assert.ok(ground < level(x, y) - 1, `${(ground - level(x, y)).toFixed(2)} m over the water at ${x.toFixed()}, ${y.toFixed()}`);
      }
    }
    // and the land away from it stays
    const x = size / 2 - 200, y = size / 2 + 200;
    assert.ok(Math.abs(heightAt(part, x, y) - cover(x, y).z) < 6);
  });
}

test('only the corners of cells with water in them are lowered', () => {
  // a triangle in the cell (1, 1) of 4 by 4, of 10 m
  const water = { position: [11, 5, -11, 19, 5, -11, 11, 4, -19], index: [0, 1, 2] };
  const low = lowestWater([water], 4, 10, 0, 0);
  assert.deepEqual([...low.keys()].filter((v) => low[v] < Infinity), [6, 7, 11, 12]);
  assert.equal(low[6], 4);
});

test('a stand-in has the material of the ground, but the paint of a crossing on it', () => {
  const colourOn = (kind) => [...previewPart({ at: () => 0 }, () => ({ kind, surface: 1, z: 0 }), { kinds: ['Strasse_Weg', PAINTED], materials: ['', 'sett'] },
    0, 0, PREVIEW, () => false, []).part.colour.subarray(0, 3)];
  assert.deepEqual(colourOn(0), rgb(SURFACE.sett));
  assert.deepEqual(colourOn(1), rgb(COVER[PAINTED]));
});
