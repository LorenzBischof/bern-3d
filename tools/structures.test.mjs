import assert from 'node:assert/strict';
import test from 'node:test';
import { MeshoptSimplifier } from 'meshoptimizer';
import { structure, structurePieces } from '../build/buildings.mjs';

await MeshoptSimplifier.ready;

// A deck of `n` fields side by side, 2 m long and 12 m wide, without a thickness, as many of the city's model are: the
// two sides share their corners, and are cut along different diagonals.
function deck(n) {
  const corners = [], tris = [];
  for (let i = 0; i <= n; i++) for (const y of [0, 12]) corners.push(2 * i, y + 8 * Math.sin(i / n * Math.PI), 10 + 0.02 * i);
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1];
    tris.push(a, b, c, a, c, d);
    tris.push(a, d, b, b, d, c);
  }
  return structure(0, null, new Float64Array(corners), new Uint32Array(tris));
}

function topArea(pieces) {
  let area = 0;
  for (const { position: p, index } of pieces.values()) {
    for (let t = 0; t < index.length; t += 3) {
      const [a, b, c] = [index[t], index[t + 1], index[t + 2]];
      const up = (p[3 * b + 2] - p[3 * a + 2]) * (p[3 * c] - p[3 * a]) - (p[3 * b] - p[3 * a]) * (p[3 * c + 2] - p[3 * a + 2]);
      if (up > 0) area += up / 2;
    }
  }
  return area;
}

test('simplifying a deck leaves no holes in it', () => {
  const whole = 2 * 60 * 12;
  for (const error of [0.01, 0.25, 0.5]) {
    const area = topArea(structurePieces(deck(60), error, 1000));
    assert.ok(Math.abs(area - whole) < 0.03 * whole, `${area.toFixed(0)} of ${whole} m² at an error of ${error} m`);
  }
});
