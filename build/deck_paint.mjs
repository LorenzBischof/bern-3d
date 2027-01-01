// The paint on the bridges' decks, for build.mjs: the lane lines of tiles/markings that have a `height` (source/bernmarkings.py).
// A deck has one colour and triangles of its own, simplified anew for each size of square, so unlike the ground's paint this
// isn't cut into them: it lies a little above the deck, cut to what of it faces up at the marking's height, and is drawn as
// ground, whose shader fades the lines as pixels grow.
import { ShapeUtils, Vector2 } from 'three';
import { Cells } from './bridges.mjs';
import { cutPieces, deckTops } from './buildings.mjs';
import { COVER, LINE_ALPHA, LINE_THIN, LINE_WIDTH, LINES, PAINTS, rgb } from './ground.mjs';
import { ORIGIN } from './grid.mjs';
import { betweenArrays, clip } from './tunnels.mjs';

const BELOW = 2, OVER = 4.5;   // m from a marking's height to its deck's: the Felsenau viaduct's model is up to 4.2 m over the laser scan
const HIDDEN = 0.1;  // m under another deck, from which one is hidden: some of the models are hollow
const LIFT = 0.03;   // m above the deck, and as much more as a square's decks are simplified
const CELL = 20;     // m

// How far a point is to the left of the line from a to b, times its length.
const side = (a, b) => ([x, y]) => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
const sides = (triangle) => triangle.map((a, k) => side(a, triangle[(k + 1) % 3]));
const middle = (points) => [0, 1].map((k) => points.reduce((sum, p) => sum + p[k], 0) / points.length);
const areaOf = (ring) => Math.abs(ring.reduce((sum, p, i) => sum + p[0] * ring[(i + 1) % ring.length][1] - p[1] * ring[(i + 1) % ring.length][0], 0)) / 2;

// The markings on decks of the squares' files: [{ look, height, triangles: [[[x, y] * 3]] }], in m from ORIGIN and
// anticlockwise. `look`: which of the colours of paintDecks().
export function deckMarkings(files) {
  return files.flatMap((items) => items.filter((m) => m.height !== undefined).map(({ paint, polygon, height }) => {
    const [outline, ...holes] = polygon.map((ring) => ring.map(([e, n]) => new Vector2(e - ORIGIN[0], n - ORIGIN[1])));
    const length = outline.reduce((s, p, k) => s + p.distanceTo(outline[(k + 1) % outline.length]), 0);
    const width = 2 * Math.abs(ShapeUtils.area(outline)) / length, all = [outline, ...holes].flat();
    return {
      look: 3 * LINES.indexOf(`Markierung_${PAINTS[paint]}`) + (width >= LINE_WIDTH ? 2 : width >= LINE_THIN ? 1 : 0), height,
      triangles: ShapeUtils.triangulateShape(outline, holes).map((t) => {
        const [a, b, c] = t.map((i) => [all[i].x, all[i].y]);
        return side(a, b)(c) > 0 ? [a, b, c] : [a, c, b];
      }),
    };
  }));
}

// A structure's decks: of each triangle, once even where the model repeats it, its corners in plan, its normal and its height at a point.
function topsOf(s) {
  const p = s.position, seen = new Set();
  return deckTops(s).flatMap((corners) => {
    const at = corners.map((i) => [p[3 * i], -p[3 * i + 2]]), h = corners.map((i) => p[3 * i + 1]);
    const [ux, uy] = [at[1][0] - at[0][0], at[1][1] - at[0][1]], [vx, vy] = [at[2][0] - at[0][0], at[2][1] - at[0][1]], area = ux * vy - uy * vx;
    const key = at.map((q, k) => [...q, h[k]].join()).sort().join(';');
    if (area < 1e-6 || seen.has(key)) return [];
    seen.add(key);
    const gx = ((h[1] - h[0]) * vy - (h[2] - h[0]) * uy) / area, gy = ((h[2] - h[0]) * ux - (h[1] - h[0]) * vx) / area, steep = Math.hypot(gx, gy, 1);
    return [{ s, sides: sides(at), at, normal: [-gx / steep, 1 / steep, gy / steep], height: ([x, y]) => h[0] + gx * (x - at[0][0]) + gy * (y - at[0][1]) }];
  });
}

// What of a convex polygon isn't under the triangle `o` of a deck, which is `over(o, point)` it: convex pieces.
function uncovered(piece, o, over) {
  const out = [];
  let rest = piece;
  for (const f of o.sides) {
    const beside = clip(rest, (q) => -f(q), betweenArrays);
    if (areaOf(beside) > 1e-6) out.push(beside);
    rest = clip(rest, f, betweenArrays);
    if (areaOf(rest) < 1e-6) return [piece];
  }
  return over(o, middle(rest)) ? out : [piece];
}

// The markings on the structures' decks: [{ position, normal, index, style, colours }], one for each structure that has any,
// with the `style` of each corner.
export function paintDecks(structures, markings) {
  const cells = new Cells(CELL), found = new Map();
  for (const top of structures.flatMap(topsOf)) {
    const [x, y] = [0, 1].map((k) => top.at.map((q) => q[k]));
    cells.addBox(Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y), top);
  }
  for (const m of markings) {
    const inReach = (h) => h > m.height - BELOW && h < m.height + OVER;
    for (const triangle of m.triangles) {
      const centre = middle(triangle), near = cells.near(...centre, Math.max(...triangle.flatMap((q) => [Math.abs(q[0] - centre[0]), Math.abs(q[1] - centre[1])])));
      for (const top of near) {
        const part = top.sides.reduce((polygon, f) => clip(polygon, f, betweenArrays), triangle);
        if (part.length < 3) continue;
        if (!inReach(top.height(middle(part)))) continue;
        // on the topmost deck of those at its height
        const over = (o, at) => o.height(at) > top.height(at) + HIDDEN && inReach(o.height(at));
        const seen = near.reduce((pieces, o) => pieces.flatMap((piece) => uncovered(piece, o, over)), [part]);
        if (!seen.length) continue;
        // the paint's own colour or, of a line, the deck's, with which line it is in the alpha, as the ground's
        if (!found.has(top.s)) {
          const deck = top.s.deck;
          found.set(top.s, { position: [], normal: [], index: [], style: [],
            colours: LINES.flatMap((kind, k) => [[...deck, LINE_ALPHA + k], [...deck, LINE_ALPHA + k + LINES.length], [...rgb(COVER[kind]), 255]]) });
        }
        const { position, normal, index, style } = found.get(top.s);
        for (const piece of seen) {
          const first = style.length;
          for (const q of piece) { position.push(q[0], top.height(q), -q[1]); normal.push(...top.normal); style.push(m.look); }
          for (let k = 2; k < piece.length; k++) index.push(first, first + k - 1, first + k);
        }
      }
    }
  }
  return [...found.values()];
}

// That paint in the squares of `size` m, whose decks are within `error` m of their shape: {"i,j": [a part of groundMesh(), ...]}.
// `thin`: whether with the lines that the shader fades first.
export function deckPaintPieces(decks, error, size, thin) {
  const squares = new Map();
  for (const { position, normal, index, style, colours } of decks) {
    const lifted = new Float32Array(position.map((v, k) => (k % 3 === 1 ? v + LIFT + error : v)));
    const shown = thin ? index : index.filter((v) => style[v] % 3 !== 0);
    for (const [square, piece] of cutPieces(lifted, shown, 0, size, (t) => style[shown[3 * t]], colours, normal)) {
      if (!squares.has(square)) squares.set(square, []);
      squares.get(square).push(piece);
    }
  }
  return squares;
}
