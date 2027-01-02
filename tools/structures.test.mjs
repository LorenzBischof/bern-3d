import assert from 'node:assert/strict';
import test from 'node:test';
import { MeshoptSimplifier } from 'meshoptimizer';
import { barrierPieces, cleanBarrier, fromAfar, simplified, simplifiedBarrier, structure, structurePieces, withinSurfaceBound } from '../build/buildings.mjs';
import { GRID, ORIGIN } from '../build/grid.mjs';
import { colourDecks, prepareBridges } from '../build/bridges.mjs';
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

// its decks' pieces
const decksOf = (...args) => new Map(structurePieces(...args).filter(([, piece]) => piece.normal));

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
    const [piece] = decksOf(s, 0.01, 1000).values();
    return [...piece.colour.slice(0, 4)];
  };
  assert.deepEqual(top([156, 146, 134]), [156, 146, 134, 255]);
  assert.deepEqual(top(null), [...rgb(COVER.Strasse_Weg), 255]);
});

test('simplifying a deck leaves no holes in it', () => {
  const whole = 2 * 60 * 12;
  for (const error of [0.01, 0.25, 0.5]) {
    const area = topArea(decksOf(deck(60), error, 1000));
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
  const fine = decksOf(long, 0.01, 250);
  for (const [size, error] of [[500, 0.25], [1000, 0.5]]) {
    const coarse = decksOf(long, error, size), per = size / 250;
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
  for (const [, { position, colour }] of structurePieces(s, 0.01, 1000)) {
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

// A deck from (400, 500) to (420, 506) at `height` m as a slab, and a street that ends under it in a square of ground at 10 m, of two
// triangles so large that no corner of theirs is near the deck.
const KINDS = ['Strasse_Weg', 'Bahn'];
const slab = (height, [w, s, e, n] = [400, 500, 420, 506], first = 0) => ({
  corners: [[w, s], [e, s], [e, n], [w, n]].flatMap(([x, y]) => [x, y, height]), tris: [0, 1, 2, 0, 2, 3].map((v) => v + first) });
const field = (cover = 0) => ({ e0: 0, n0: 0, raw: Int32Array.from([0, 0, 10000, 1000000, 0, 10000, 1000000, 1000000, 10000, 0, 1000000, 10000]),
  tris: Uint32Array.from([0, 1, 2, 0, 2, 3]), cover: Uint8Array.of(cover, cover), surface: Uint8Array.of(0, 0) });
const made = (...slabs) => structure(0, null, new Float64Array(slabs.flatMap((s) => s.corners)), new Uint32Array(slabs.flatMap((s) => s.tris)));
function heightAt(g, x, y) {
  for (let t = 0; t < g.tris.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((i) => g.raw[3 * g.tris[t + k] + i] / 1000));
    const area = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]), whole = area(a, b, c);
    const [u, v, w] = [area([x, y], b, c), area(a, [x, y], c), area(a, b, [x, y])].map((s) => s / whole);
    if (Math.min(u, v, w) >= -1e-9) return u * a[2] + v * b[2] + w * c[2];
  }
  return null;
}

test('the ground meets a deck along all of its edge, its corners too', () => {
  const g = field();
  prepareBridges([g], [made(slab(10.3))], KINDS);
  for (const [x, y] of [[399.99, 500.01], [399.99, 503], [399.99, 505.99], [410, 506.01], [420.01, 505.99]]) {
    assert.ok(Math.abs(heightAt(g, x, y) - 10.3) < 0.03, `${heightAt(g, x, y)} m at ${x}, ${y}`);
  }
  let area = 0;
  for (let t = 0; t < g.tris.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [0, 1].map((i) => g.raw[3 * g.tris[t + k] + i] / 1000));
    const part = ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    assert.ok(part > -1e-3, 'a triangle is turned over');
    area += part;
  }
  assert.ok(Math.abs(area - 1e6) < 1, `${area} m²`);
});

test('at a joint the ground has the normals of the deck, where that bends too', () => {
  // a deck of two slopes, whose middle corners have a normal between the two
  const corners = [[400, 500, 10.3], [410, 500, 10.3], [420, 500, 11.3], [420, 506, 11.3], [410, 506, 10.3], [400, 506, 10.3]].flat();
  const s = structure(0, null, new Float64Array(corners), new Uint32Array([0, 1, 4, 0, 4, 5, 1, 2, 3, 1, 3, 4])), g = field();
  prepareBridges([g], [s], KINDS);
  const near = [...g.seam].filter(([v]) => g.raw[3 * v] === 410000 && [500000, 506000].includes(g.raw[3 * v + 1]));
  assert.equal(near.length, 2);
  const at = (c) => [s.normals[3 * c], -s.normals[3 * c + 2], s.normals[3 * c + 1]];
  for (const [v, normal] of near) normal.forEach((x, k) => assert.ok(Math.abs(x - at(g.raw[3 * v + 1] === 500000 ? 1 : 4)[k]) < 1e-6));
  assert.ok(at(1)[0] < -0.02 && at(1)[0] > -0.09, `${at(1)}`);
});

test("the edge of a slab under another isn't what the ground is joined to", () => {
  const g = field();
  const { segments } = prepareBridges([g], [made(slab(10.1), slab(10.3, [400, 500, 420, 502], 4))], KINDS);
  assert.ok(Math.abs(heightAt(g, 399.99, 501) - 10.3) < 0.03);
  assert.ok(!segments.some((s) => s.z0 < 10.2 && Math.min(s.n0, s.n1) < 501.9 && Math.abs(s.e0 - 400) < 0.01));
});

test('a deck has the colour of what it leads on to, unless its own is known', () => {
  const s = made(slab(10.3)), known = structure(0, [1, 2, 3], new Float64Array(slab(10.3).corners), new Uint32Array(slab(10.3).tris));
  for (const [deck, colour] of [[s, rgb(COVER.Bahn)], [known, [1, 2, 3]]]) {
    const { segments } = prepareBridges([field(1)], [deck], KINDS);
    colourDecks(segments, (cover) => rgb(COVER[KINDS[cover]]));
    assert.deepEqual([...deck.deck], colour);
  }
});

test("the sides of a deck that the ground or another slab hides look as the deck, others and what stands under it as walls", () => {
  const box = (w, e, first, [low, high] = [10, 10.3]) => ({ corners: [low, high].flatMap((h) => [[w, 500], [e, 500], [e, 506], [w, 506]].flatMap(([x, y]) => [x, y, h])),
    tris: [[4, 5, 6], [4, 6, 7], [0, 2, 1], [0, 3, 2], ...[0, 1, 2, 3].flatMap((k) => [[k, (k + 1) % 4, (k + 1) % 4 + 4], [k, (k + 1) % 4 + 4, k + 4]])].flat().map((v) => v + first) });
  const s = made(box(400, 410, 0), box(410, 420, 8),   // two slabs end to end
    box(404, 406, 16, [0, 10]), box(414, 416, 24, [0, 10.3]),   // a pier under one, and a pier as high as the other
    box(400, 400.05, 32, [0, 10.3]));   // a thin wall at the street, in the earth on that side
  // the street is to the west alone
  const g = { ...field(), raw: Int32Array.from([0, 0, 10000, 400000, 0, 10000, 400000, 1000000, 10000, 0, 1000000, 10000]) };
  const pieces = structurePieces(s, 0.01, 1000, null, prepareBridges([g], [s], KINDS).buried.get(s));
  const at = (ground) => [...new Set(pieces.filter(([, { normal }]) => !normal !== ground).flatMap(([, { position: p, index }]) => Array.from({ length: index.length / 3 }, (_, t) => {
    const x = [0, 1, 2].map((k) => p[3 * index[3 * t + k]]);
    return Math.max(...x) - Math.min(...x) < 0.01 ? Math.round(x[0]) : null;
  })))].filter((x) => x !== null).sort();
  assert.deepEqual([at(true), at(false)], [[400, 410], [400, 404, 406, 414, 416, 420]]);
});

test('without structures the ground stays as it is', () => {
  const g = field();
  prepareBridges([g], [], KINDS);
  assert.deepEqual([g.raw, g.tris], [field().raw, field().tris]);
});

test('a side that another slab touches at a corner alone stays a wall', () => {
  const half = [[400, 500, 10.3], [400, 500, 10], [420, 500, 10]];   // of the side to the south
  for (const [east, hidden] of [[401, false], [420, true]]) {
    const s = made(slab(10.3), slab(10.3, [400, 494, east, 500], 4));
    assert.equal(prepareBridges([], [s], KINDS).buried.get(s)(half), hidden);
  }
});
