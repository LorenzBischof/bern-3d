import assert from 'node:assert/strict';
import test from 'node:test';
import { MeshoptSimplifier } from 'meshoptimizer';
import { simplified, structure, structurePieces } from '../build/buildings.mjs';
import { GRID, ORIGIN } from '../build/grid.mjs';
import { COVER, rgb } from '../build/ground.mjs';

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

test('a deck has its own colour, or else the streets\'', () => {
  const top = (roof) => {
    const s = structure(0, roof, new Float64Array([0, 0, 5, 9, 0, 5, 9, 9, 5]), new Uint32Array([0, 1, 2]));
    const [piece] = structurePieces(s, 0.01, 1000).values();
    return [...piece.colour.slice(0, 4)];
  };
  assert.deepEqual(top([156, 146, 134]), [156, 146, 134, 255]);
  assert.deepEqual(top(null), [...rgb(COVER.Strasse_Weg), 255]);
});

test('simplifying a deck leaves no holes in it', () => {
  const whole = 2 * 60 * 12;
  for (const error of [0.01, 0.25, 0.5]) {
    const area = topArea(structurePieces(deck(60), error, 1000));
    assert.ok(Math.abs(area - whole) < 0.03 * whole, `${area.toFixed(0)} of ${whole} m² at an error of ${error} m`);
  }
});

test('a square has all of the deck inside it and nothing beyond, whatever its size', () => {
  // 1200 m long and 12 m wide, turned so that it crosses the squares' borders both ways
  const n = 60, turn = ([x, y]) => [0.8 * x - 0.6 * y - 333, 0.6 * x + 0.8 * y - 277];
  const corners = [], tris = [];
  for (let i = 0; i <= n; i++) for (const y of [0, 12]) corners.push(...turn([20 * i, y]), 10 + 0.1 * i);
  for (let i = 0; i < n; i++) tris.push(2 * i, 2 * i + 2, 2 * i + 3, 2 * i, 2 * i + 3, 2 * i + 1);
  const long = structure(0, null, new Float64Array(corners), new Uint32Array(tris));
  const fine = structurePieces(long, 0.01, 250);
  for (const [size, error] of [[500, 0.25], [1000, 0.5]]) {
    const coarse = structurePieces(long, error, size), per = size / 250;
    for (const [square, piece] of coarse) {
      const [i, j] = square.split(',').map(Number);
      const low = [i * size + GRID[0] - ORIGIN[0], j * size + GRID[1] - ORIGIN[1]];
      for (const k of [0, 1]) assert.ok(piece.min[k] >= low[k] - 1e-3 && piece.max[k] <= low[k] + size + 1e-3, `${square} of ${size} m reaches beyond its square`);
      const within = new Map([...fine].filter(([key]) => key.split(',').every((v, k) => Math.floor(v / per) === [i, j][k])));
      assert.ok(Math.abs(topArea(new Map([[square, piece]])) - topArea(within)) < 1, `${square} of ${size} m has another area than its squares of 250 m`);
    }
    assert.ok(Math.abs(topArea(coarse) - 1200 * 12) < 10);
  }
});

// A house of 10 m by 8 m with a gabled roof of `rise` m on walls of 6 m.
function house(rise) {
  const position = new Float32Array([0, 0, 0, 10, 0, 0, 10, 0, -8, 0, 0, -8, 0, 6, 0, 10, 6, 0, 10, 6, -8, 0, 6, -8, 0, 6 + rise, -4, 10, 6 + rise, -4]);
  const index = new Uint32Array([0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7, 5, 6, 9, 7, 4, 8, 4, 5, 9, 4, 9, 8, 6, 7, 8, 6, 8, 9]);
  return { position, index };
}
// how many of the roof's ridge's two ends are left
const ridge = ({ index }) => [8, 9].filter((v) => index.includes(v)).length;

test('a building keeps the shape of its roof in a square whose error would flatten it', () => {
  const b = house(1.5);
  assert.ok(ridge(simplified(b, 2, 2)) < 2, 'the error alone flattens this roof');
  assert.equal(ridge(simplified(b, 2, 0.25)), 2);
});

test('a building smaller than the error is left out, however close its shape is to be kept', () => {
  const b = house(1.5);
  assert.equal(simplified({ ...b, position: b.position.map((x) => x / 50) }, 2, 0.05), null);
});

test("a railing's bar has the railing's colour from above, not the deck's", () => {
  // a deck 30 m long and 10 wide, and over it a bar 10 cm wide, both facing up
  const corners = [0, 0, 5, 30, 0, 5, 30, 10, 5, 0, 10, 5, 0, 1, 6, 30, 1, 6, 30, 1.1, 6, 0, 1.1, 6];
  const s = structure(0, [156, 146, 134], new Float64Array(corners), new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]));
  const colours = new Map();
  for (const { position, colour } of structurePieces(s, 0.01, 1000).values()) {
    for (let i = 0; i < position.length / 3; i++) colours.set(position[3 * i + 1], [...colour.slice(4 * i, 4 * i + 4)]);
  }
  assert.deepEqual([colours.get(5), colours.get(6)], [[156, 146, 134, 255], [0, 0, 0, 0]]);
});
