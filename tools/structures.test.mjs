import assert from 'node:assert/strict';
import test from 'node:test';
import { MeshoptSimplifier } from 'meshoptimizer';
import { barrierPieces, cleanBarrier, fromAfar, simplified, simplifiedBarrier, structure, structurePieces, withinSurfaceBound } from '../build/buildings.mjs';
import { GRID, ORIGIN } from '../build/grid.mjs';
import { deckMarkings, deckPaintPieces, paintDecks } from '../build/deck_paint.mjs';
import { COVER, LINES, LINE_ALPHA, rgb } from '../build/ground.mjs';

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

// `b` with a box of 1 m by 1 m by 2 m on its roof, a chimney not joined to it, and the roof's corners apart from the walls'
function withChimney(b) {
  const box = [];
  for (const y of [6.5, 8.5]) for (const [x, z] of [[4, -3], [5, -3], [5, -4], [4, -4]]) box.push(x, y, z);
  const sides = [0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7, 4, 5, 6, 4, 6, 7].map((v) => v + 10);
  const single = [...b.position, ...box], index = [...b.index, ...sides], n = single.length / 3;
  const roof = [...Array(n).fill([0, 0, 0, 0]), ...Array(n).fill([150, 60, 40, 255])].flat();
  // the gabled roof's four triangles take the coloured corners
  return { position: new Float32Array([...single, ...single]), colour: new Uint8Array(roof),
    index: new Uint32Array(index.map((v, i) => (i >= 30 && i < 42 ? v + n : v))), egid: 7 };
}

test('from afar a house loses its chimney, and keeps its roof and its colours', () => {
  const far = fromAfar(withChimney(house(3)), 2, 0.5, 2), heights = far.position.filter((_, i) => i % 3 === 1);
  assert.equal(far.egid, 7);
  assert.equal(Math.max(...heights), 9);
  assert.equal(far.index.length / 3, 14);   // the walls' 10 with the gables, the roof's 4
  for (let t = 0; t < far.index.length; t += 3) {
    const corners = [...far.index.subarray(t, t + 3)], of = (v, k) => far.position[3 * v + k];
    const [a, b, c] = corners, plan = (of(b, 2) - of(a, 2)) * (of(c, 0) - of(a, 0)) - (of(b, 0) - of(a, 0)) * (of(c, 2) - of(a, 2));
    for (const v of corners) assert.deepEqual([...far.colour.subarray(4 * v, 4 * v + 4)], plan > 1e-6 ? [150, 60, 40, 255] : [0, 0, 0, 0]);
  }
});

test('a house smaller than the parts left out is none from afar', () => {
  const b = withChimney(house(3));
  assert.equal(fromAfar({ ...b, position: b.position.map((x) => x / 10) }, 0.1, 0.05, 2), null);
});

test('from afar the seam between a roof and its walls keeps no corners that the shape can do without', () => {
  // a box of 10 m whose top's edges have a corner every metre, of the roof's colour and of the walls'
  const position = [], colour = [], index = [], n = 40;
  const around = (k) => { const s = (k % n) / 10, side = Math.floor(s), t = 10 * (s - side); return [[t, 0], [10, -t], [10 - t, -10], [0, t - 10]][side]; };
  const corner = (x, y, z, c) => { position.push(x, y, z); colour.push(...c); return position.length / 3 - 1; };
  const ring = (y, c) => Array.from({ length: n }, (_, k) => { const [x, z] = around(k); return corner(x, y, z, c); });
  const wall = [0, 0, 0, 0], foot = ring(0, wall), eave = ring(6, wall), edge = ring(6, [150, 60, 40, 255]), top = corner(5, 6, -5, [150, 60, 40, 255]);
  for (let k = 0; k < n; k++) {
    const l = (k + 1) % n;
    index.push(foot[k], foot[l], eave[l], foot[k], eave[l], eave[k], edge[k], edge[l], top);
  }
  const box = { position: new Float32Array(position), colour: new Uint8Array(colour), index: new Uint32Array(index) };
  const far = fromAfar(box, 2, 0.5, 2).index.length / 3;
  assert.ok(far <= 14, `${far} triangles of ${index.length / 3} for a box`);
});

test('from afar a spire as steep as a wall keeps the roof\'s colour', () => {
  // 60 m high, on walls of 6 m by 6 m and 30 m high
  const position = [], colour = [], index = [], roof = [80, 90, 85, 255], plan = [[0, 0], [6, 0], [6, -6], [0, -6]];
  for (const [y, c] of [[0, [0, 0, 0, 0]], [30, [0, 0, 0, 0]], [30, roof]]) for (const [x, z] of plan) { position.push(x, y, z); colour.push(...c); }
  position.push(3, 90, -3);
  colour.push(...roof);
  for (let k = 0; k < 4; k++) { const l = (k + 1) % 4; index.push(k, l, 4 + l, k, 4 + l, 4 + k, 8 + k, 8 + l, 12); }
  const far = fromAfar({ position: new Float32Array(position), colour: new Uint8Array(colour), index: new Uint32Array(index) }, 2, 0.5, 2);
  let faces = 0;
  for (let t = 0; t < far.index.length; t += 3) {
    const corners = [...far.index.subarray(t, t + 3)], spire = corners.some((v) => far.position[3 * v + 1] > 80);
    faces += spire;
    for (const v of corners) assert.deepEqual([...far.colour.subarray(4 * v, 4 * v + 4)], spire ? roof : [0, 0, 0, 0]);
  }
  assert.equal(faces, 4);
});

test('a line on a deck is painted on it at its height, cut to it, and not on one above', () => {
  const at = (x, y) => [x + ORIGIN[0], y + ORIGIN[1]];
  const flat = (z) => structure(0, null, new Float64Array([0, 0, z, 20, 0, z + 1, 20, 10, z + 1, 0, 10, z]), new Uint32Array([0, 1, 2, 0, 2, 3]));
  const line = (width) => ({ kind: 'lane', paint: 'white', height: 10.5, polygon: [[at(-5, 5), at(30, 5), at(30, 5 + width), at(-5, 5 + width)]] });
  const pieces = (width, thin) => {
    const found = [...deckPaintPieces(paintDecks([flat(10), flat(17)], deckMarkings([[line(width), { ...line(width), height: undefined }]])), 0.05, 1000, thin).values()].flat();
    let area = 0;
    for (const { position: p, normal, colour, index } of found) {
      for (let v = 0; v < p.length; v += 3) {
        assert.ok(Math.abs(p[v + 1] - (10 + p[v] / 20 + 0.08)) < 1e-3, 'just over the lower deck');
        assert.ok(normal[v + 1] > 0.99 && normal[v] < 0);
      }
      for (let t = 0; t < index.length; t += 3) {
        const [a, b, c] = [index[t], index[t + 1], index[t + 2]];
        const up = (p[3 * b + 2] - p[3 * a + 2]) * (p[3 * c] - p[3 * a]) - (p[3 * b] - p[3 * a]) * (p[3 * c + 2] - p[3 * a + 2]);
        assert.ok(up >= 0, 'faces up');
        area += up / 2;
      }
      assert.equal(colour.length / 4, p.length / 3);
    }
    return { area, colour: found[0] && [...found[0].colour.slice(0, 4)] };
  };
  const wide = pieces(0.25, false);
  assert.ok(Math.abs(wide.area - 20 * 0.25) < 1e-3, `${wide.area} m²`);
  assert.deepEqual(wide.colour, [...rgb(COVER.Strasse_Weg), LINE_ALPHA + LINES.length]);
  assert.deepEqual(pieces(1, false).colour, [...rgb(COVER.Markierung_weiss), 255]);
  assert.deepEqual(pieces(0.12, true).colour, [...rgb(COVER.Strasse_Weg), LINE_ALPHA]);
  assert.equal(pieces(0.12, false).area, 0, 'the thin ones not from afar');
});

test('a line on a hollow deck that lies over its scanned height is on its top alone', () => {
  const at = (x, y) => [x + ORIGIN[0], y + ORIGIN[1]], index = [0, 1, 2, 0, 2, 3];
  const layer = (z) => [0, 0, z, 20, 0, z, 20, 10, z, 0, 10, z];
  // with its top once and twice, as the model has some
  const hollow = (top) => structure(0, null, new Float64Array([...layer(10.3), ...layer(12.5)]), new Uint32Array([...index, ...top.map((v) => v + 4)]));
  const line = { kind: 'lane', paint: 'white', height: 10, polygon: [[at(2, 5), at(18, 5), at(18, 5.25), at(2, 5.25)]] };
  const [[{ position, style }], [twice]] = [index, [...index, ...index]].map((top) => paintDecks([hollow(top)], deckMarkings([[line]])));
  assert.ok(style.length);
  assert.equal(twice.style.length, style.length);
  for (let v = 1; v < position.length; v += 3) assert.ok(Math.abs(position[v] - 12.5) < 1e-3);
  // where the upper one ends the lower one has it
  const short = structure(0, null, new Float64Array([...layer(10), 0, 0, 12, 15, 0, 12, 15, 10, 12, 0, 10, 12]), new Uint32Array([...index, ...index.map((v) => v + 4)]));
  const [both] = paintDecks([short], deckMarkings([[line]])), lengths = { 10: 0, 12: 0 };
  for (let t = 0; t < both.index.length; t += 3) {
    const [a, b, c] = both.index.slice(t, t + 3).map((i) => both.position.slice(3 * i, 3 * i + 3));
    lengths[Math.round(a[1])] += Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0])) / 2 / 0.25;
  }
  assert.ok(Math.abs(lengths[10] - 3) < 1e-3 && Math.abs(lengths[12] - 13) < 1e-3, JSON.stringify(lengths));
});

// An open-bottom wall `n` segments of 2 m long, `thick` m wide and `height` m high, starting at `x0`
// along `z(i)` (default straight at -10).
function segmentedWall(n, { x0 = 10, thick = 0.25, height = 1, z = () => -10 } = {}) {
  const position = [], index = [];
  const ring = (y) => {
    const start = position.length / 3;
    for (let i = 0; i <= n; i++) position.push(x0 + 2 * i, y, z(i));
    for (let i = n; i >= 0; i--) position.push(x0 + 2 * i, y, z(i) - thick);
    return start;
  };
  const lo = ring(0), hi = ring(height), m = 2 * (n + 1);
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    index.push(lo + i, lo + j, hi + j, lo + i, hi + j, hi + i);
  }
  for (let i = 0; i < n; i++) {
    const a = hi + i, b = hi + i + 1, c = hi + m - 2 - i, d = hi + m - 1 - i;
    index.push(a, b, c, a, c, d);
  }
  return { egid: 0, position: new Float32Array(position), colour: new Uint8Array(4 * (position.length / 3)).fill(140), index: new Uint32Array(index) };
}

test('cleanBarrier removes redundant collinear segments while staying within 1 cm and keeping tile-border vertices', () => {
  const border = 250;
  const pieces = [...barrierPieces(segmentedWall(20, { x0: border - 20 }), 250).values()];
  assert.equal(pieces.length, 2);
  for (const piece of pieces) {
    const cleaned = cleanBarrier(piece, 250);
    assert.ok(cleaned.index.length < piece.index.length / 2, `${cleaned.index.length / 3} of ${piece.index.length / 3} tris`);
    assert.ok(withinSurfaceBound(piece.position, piece.index, cleaned.index, 0.01, 0.01));
    const kept = new Set(cleaned.index);
    for (let i = 0; i < piece.position.length / 3; i++) {
      if (Math.abs(piece.position[3 * i] - border) < 1e-3) assert.ok(kept.has(i), 'border vertex was collapsed');
    }
  }
});

test('withinSurfaceBound rejects a shortened end and a triangle bridging across space', () => {
  const wall = segmentedWall(5, { x0: 0 });
  const shorter = wall.index.filter((_, i) => {
    const t = i - (i % 3);
    return [0, 1, 2].every((k) => wall.position[3 * wall.index[t + k]] <= 8.01);
  });
  assert.equal(withinSurfaceBound(wall.position, wall.index, shorter, 0.01, 0.5), false);
  // a bent wall with a triangle bridging across the corner (1 m off the surface)
  const bent = segmentedWall(4, { x0: 0, z: (i) => -10 - (i > 2 ? 2 * (i - 2) : 0) });
  const bridged = Uint32Array.from([...bent.index, 0, 4, 14]);
  assert.equal(withinSurfaceBound(bent.position, bent.index, bridged, 0.05, 0.5), false);
});

test('simplifiedBarrier simplifies gently curved walls further than 5 cm while staying within the surface bound', () => {
  const wall = segmentedWall(20, { thick: 0.5, height: 1.5, z: (i) => -10 + 0.1 * Math.sin(i / 20 * Math.PI * 2) });
  const at5 = simplified(wall, 0.25, 0.05);
  const at25 = simplifiedBarrier(wall, 0.25, 0.05, 250);
  assert.ok(at25 && at25.index.length < at5.index.length, `${at25?.index.length / 3} vs ${at5.index.length / 3} tris`);
  assert.ok(withinSurfaceBound(wall.position, wall.index, at25.index, 0.25, 0.05));
});

test('simplifiedBarrier keeps 250 m border vertices joined across pieces in 500 m and 1 km squares', () => {
  const border = 250;
  const wall = segmentedWall(20, { x0: border - 20, thick: 0.5, height: 1.5, z: (i) => -10 + 0.1 * Math.sin(i / 20 * Math.PI * 2) });
  const pieces = [...barrierPieces(wall, 250).values()];
  assert.equal(pieces.length, 2);
  for (const error of [0.25, 0.5]) {
    const borderPoints = pieces.map((piece) => {
      const out = simplifiedBarrier(piece, error, 0.05, 250);
      assert.ok(out);
      const kept = new Set(out.index);
      const pts = [];
      for (let i = 0; i < piece.position.length / 3; i++) {
        if (Math.abs(piece.position[3 * i] - border) < 1e-3) {
          assert.ok(kept.has(i), `border vertex lost at error ${error}`);
          pts.push(`${piece.position[3 * i].toFixed(3)},${piece.position[3 * i + 1].toFixed(3)},${piece.position[3 * i + 2].toFixed(3)}`);
        }
      }
      return pts.sort();
    });
    assert.deepEqual(borderPoints[0], borderPoints[1]);
  }
});

test('simplifiedBarrier keeps a short end of a rail at a 250 m border beside a wall', () => {
  const wall = segmentedWall(20, { x0: 230, thick: 0.5, height: 1.5 }), rail = segmentedWall(1, { x0: 249.9, thick: 0.08, height: 0.08, z: () => -9.87 });
  const both = { ...wall, position: new Float32Array([...wall.position, ...rail.position]), colour: new Uint8Array([...wall.colour, ...rail.colour]),
    index: new Uint32Array([...wall.index, ...rail.index.map((v) => v + wall.position.length / 3)]) };
  for (const error of [0.25, 0.5]) for (const piece of barrierPieces(both, 250).values()) {
    const kept = new Set(simplifiedBarrier(piece, error, 0.05, 250).index);
    for (const v of new Set(piece.index)) if (Math.abs(piece.position[3 * v] - 250) < 1e-3) assert.ok(kept.has(v), `border vertex lost at error ${error}`);
  }
});

test('simplifiedBarrier drops tiny barriers and falls back to shape when looser steps exceed the bound', () => {
  const tiny = segmentedWall(1, { x0: 10, thick: 0.05, height: 0.05 });
  assert.equal(simplifiedBarrier(tiny, 0.25, 0.05, 250), null);
  // a thin zigzag wall collapses past 5% area at 10..25 cm and falls back to 5 cm
  const zigzag = segmentedWall(6, { x0: 10, thick: 0.08, height: 0.5, z: (i) => -10 + (i % 2 ? 0.25 : 0) });
  const at10 = simplified(zigzag, 0.25, 0.1);
  assert.ok(at10.index.length < zigzag.index.length && !withinSurfaceBound(zigzag.position, zigzag.index, at10.index, 0.25, 0.05));
  assert.deepEqual(simplifiedBarrier(zigzag, 0.25, 0.05, 250).index, simplified(zigzag, 0.25, 0.05).index);
});
