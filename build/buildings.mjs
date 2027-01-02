// The buildings and what else is in their format (shelters, fountains, furniture, doors), and the
// bridges and other structures, for build.mjs: read from their files and simplified for a tile.
import { readFileSync } from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';
import { GRID, ORIGIN, cornerOf } from './grid.mjs';
import { COVER, rgb } from './ground.mjs';

const ROOF = 1;   // the kind of a roof's triangles
// the part of its normal that is up from which a simplified house's face is its roof's (fromAfar), as a wall the simplifier
// leaves leaning a little isn't. Of 0.05 to 0.5 the one that changed the houses' colour from afar least
const FAR_ROOF = 0.15;

// The buildings in a square's file, each made by `make`: building, or structure.
export function readSquare(path, name, make = building) {
  const [e0, n0] = cornerOf(name);
  const buf = readFileSync(path), view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.subarray(0, 4).toString() !== 'CBLD' || view.getUint32(4, true) !== 1) throw new Error(`${path}: not a buildings file of version 1`);
  const count = view.getUint32(8, true), buildings = [];
  let at = 12;
  for (let b = 0; b < count; b++) {
    const egid = view.getUint32(at, true), roof = [buf[at + 4], buf[at + 5], buf[at + 6]], known = buf[at + 7];
    const nv = view.getUint32(at + 8, true), nt = view.getUint32(at + 12, true);
    at += 16;
    const corners = new Float64Array(3 * nv);
    for (let i = 0; i < nv; i++) {
      corners[3 * i] = e0 + view.getInt32(at, true) / 1000;
      corners[3 * i + 1] = n0 + view.getInt32(at + 4, true) / 1000;
      corners[3 * i + 2] = view.getInt32(at + 8, true) / 1000;
      at += 12;
    }
    const tris = new Uint32Array(buf.buffer.slice(buf.byteOffset + at, buf.byteOffset + at + 12 * nt));
    at += 12 * nt;
    const kinds = buf.subarray(at, at + nt);
    at += nt + (-nt & 3);
    buildings.push(make(egid, known ? roof : null, corners, tris, kinds));
  }
  return buildings;
}

// A building as the GPU takes it: corners split where a roof meets a wall, as they differ in
// colour (x east, y up, z south, in m from ORIGIN), RGBA (the roof's colour, and alpha 0 for the
// viewer's own wall colour) and triangles; with its middle, for the leaf it goes in, and its box.
function building(egid, roof, corners, tris, kinds) {
  const ids = new Map(), position = [], colour = [], index = new Uint32Array(tris.length);
  for (let t = 0; t < tris.length; t++) {
    const kind = kinds[t / 3 | 0];
    const c = tris[t], key = 2 * c + kind;
    if (!ids.has(key)) {
      ids.set(key, ids.size);
      position.push(corners[3 * c], corners[3 * c + 2], -corners[3 * c + 1]);
      colour.push(...(kind === ROOF && roof ? [...roof, 255] : [0, 0, 0, 0]));
    }
    index[t] = ids.get(key);
  }
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < corners.length; i++) {
    min[i % 3] = Math.min(min[i % 3], corners[i]);
    max[i % 3] = Math.max(max[i % 3], corners[i]);
  }
  const middle = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
  return { egid, position: new Float32Array(position), colour: new Uint8Array(colour), index, min, max, middle };
}

// The building as it is drawn in a square with that error: the same, or simplified to within `shape` m,
// or nothing where nothing would be left of it within the error. The shape is kept closer than the error, as
// a face is shaded flat: a roof a little off its slope changes its brightness all over, and a square is also
// seen from nearer than its error allows, while its finer ones load. Within the error alone, 1 to 25% of the
// roofs' pixels changed as the finer squares came in; with SHAPE (build.mjs), less than 0.2%, for 13 to 47% more triangles.
export function simplified(b, error, shape) {
  if (error === 0) return b;
  const within = (e) => MeshoptSimplifier.simplify(b.index, b.position, 3, 0, e, ['ErrorAbsolute', 'Prune'])[0];
  const index = within(error).length ? within(shape) : [];
  return index.length ? { ...b, index } : null;   // glb.mjs drops the corners no longer used
}

// A house in a square drawn from so far that its chimneys and dormers are less than a pixel: without its parts of up
// to `part` m from their middle that aren't joined to the rest, the rest simplified to within `shape` m; or null where
// nothing would be left of it within the error. Its roofs and walls are simplified as one shape and coloured afterwards, as
// their seam would hold the simplifier back: joining them alone saves a sixth of the triangles.
export function fromAfar(b, error, shape, part) {
  if (!simplified(b, error, error)) return null;
  const p = b.position, same = MeshoptSimplifier.generatePositionRemap(p, 3), joined = b.index.map((v) => same[v]);
  const large = MeshoptSimplifier.simplifyPrune(joined, p, 3, part / MeshoptSimplifier.getScale(p, 3));
  if (!large.length) return null;
  // Sparse: the corners joined to others are still in `p`, and would hold it back as a seam does
  const [index] = MeshoptSimplifier.simplify(large, p, 3, 0, shape, ['ErrorAbsolute', 'Prune', 'Sparse']);
  // the roof's colour, the wall's colour (if decorated), and the corners of its faces as steep as a wall (a spire's)
  let roof = [0, 0, 0, 0], wall = [0, 0, 0, 0];
  const steep = new Set();
  for (let t = 0; t < joined.length; t += 3) {
    const v = b.index[t], corners = joined.subarray(t, t + 3);
    if (b.colour[4 * v + 3] !== 255) {
      if (!wall[0] && !wall[1] && !wall[2] && (b.colour[4 * v] || b.colour[4 * v + 1] || b.colour[4 * v + 2])) {
        wall = [b.colour[4 * v], b.colour[4 * v + 1], b.colour[4 * v + 2], 0];
      }
      continue;
    }
    if (!roof[3]) roof = b.colour.subarray(4 * v, 4 * v + 4);
    if (upward(p, ...corners) <= FAR_ROOF) for (const c of corners) steep.add(c);
  }
  const isRoof = (...corners) => +(upward(p, ...corners) > FAR_ROOF || corners.every((c) => steep.has(c)));
  return cutPieces(p, index, b.egid, Infinity, (t) => isRoof(...index.subarray(3 * t, 3 * t + 3)), [wall, roof]).get('0,0') ?? null;   // in one piece
}

// ---- the bridges and other structures ------------------------------------------------------------

// The city of Bern's structures (source/bernstructures.py) come as the layer has them: thin
// parts as two sheets, one wound each way, flat faces cut into many triangles, the deck's colour
// (its own, or the streets') on whatever faces up, and the longest reaching hundreds of metres beyond the leaf their middle
// is in. So unlike a building, a structure is simplified as a shape, before it is coloured (the
// colour's seams would hold the simplifier back), even in the leaves (to within CLEAN), and cut
// along the squares' borders.
export const CLEAN = 0.01;   // m: ten times finer than the data's own ±10 cm; a railing's post rounds within it
const UP = 0.7;       // a face is the deck's when its normal is within some 45° of straight up
const DECK = rgb(COVER.Strasse_Weg), TRACK = rgb(COVER.Bahn);
const BAR = 0.25;     // m: what faces up and is narrower is a railing's bar or a post's top, in the railing's colour and not the deck's

// A structure as a shape (x east, y up, z south, in m from ORIGIN): its sheets (kept once, drawn
// both ways) apart from the rest, each triangle there once.
export function structure(egid, roof, corners, tris) {
  const position = new Float32Array(corners.length);
  for (let c = 0; c < corners.length / 3; c++) position.set([corners[3 * c], corners[3 * c + 2], -corners[3 * c + 1]], 3 * c);
  // each triangle by its corners from the lowest on, so that one there twice has the same key
  const key = (a, b, c) => (a < b && a < c ? `${a},${b},${c}` : b < c ? `${b},${c},${a}` : `${c},${a},${b}`);
  const seen = new Map();
  for (let t = 0; t < tris.length / 3; t++) {
    const k = key(tris[3 * t], tris[3 * t + 1], tris[3 * t + 2]);
    if (!seen.has(k) && new Set(tris.subarray(3 * t, 3 * t + 3)).size === 3) seen.set(k, t);
  }
  const solid = [], sheet = [];
  for (const [k, t] of seen) {
    const [a, b, c] = k.split(',').map(Number);
    const back = seen.get(key(a, c, b));
    if (back === undefined) solid.push(a, b, c);
    else if (back > t) sheet.push(a, b, c);   // a sheet's other side is drawn from this one
  }
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < corners.length; i++) {
    min[i % 3] = Math.min(min[i % 3], corners[i]);
    max[i % 3] = Math.max(max[i % 3], corners[i]);
  }
  const s = { egid, position, solid: new Uint32Array(solid), sheet: new Uint32Array(sheet), min, max, deck: roof ?? DECK, ownColour: !!roof };
  // its decks' normals, before they are simplified, so that they are the same in every size of square and in the ground at their edges (bridges.mjs)
  s.normals = deckNormals(s);
  return s;
}

const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };

// A triangle's normal, twice its area long.
function areaNormal(p, a, b, c) {
  const u = [0, 1, 2].map((k) => p[3 * b + k] - p[3 * a + k]), w = [0, 1, 2].map((k) => p[3 * c + k] - p[3 * a + k]);
  return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
}

// The part of a triangle's normal that is up (-1 to 1; 0 for one without an area).
function upward(p, a, b, c) {
  const n = areaNormal(p, a, b, c);
  return n[1] / (Math.hypot(...n) || 1);
}

// The corners of a structure's narrow tops and undersides (BAR): of the triangles there that hang together, their area over their length.
function narrow(p, index) {
  const parent = new Map();
  const root = (i) => {
    while (parent.get(i) !== i) { parent.set(i, parent.get(parent.get(i))); i = parent.get(i); }
    return i;
  };
  for (const i of index) parent.set(i, i);
  for (let t = 0; t < index.length; t += 3) {
    parent.set(root(index[t + 1]), root(index[t]));
    parent.set(root(index[t + 2]), root(index[t]));
  }
  const parts = new Map();
  for (let t = 0; t < index.length; t += 3) {
    const k = root(index[t]);
    if (!parts.has(k)) parts.set(k, { area: 0, box: [Infinity, Infinity, -Infinity, -Infinity] });
    const part = parts.get(k), [a, b, c] = [0, 1, 2].map((j) => [p[3 * index[t + j]], p[3 * index[t + j] + 2]]);
    part.area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
    for (const [x, z] of [a, b, c]) {
      part.box = [Math.min(part.box[0], x), Math.min(part.box[1], z), Math.max(part.box[2], x), Math.max(part.box[3], z)];
    }
  }
  return new Set(index.filter((i) => {
    const { area, box } = parts.get(root(i));
    return area < BAR * Math.hypot(box[2] - box[0], box[3] - box[1]);
  }));
}

// Cuts triangles along the borders of the squares of `size` m (counted from GRID). `triangle(a, b, c)` gives its parts
// as [["i,j", corners], ...], each convex and wound as the triangle; `corner(i)` is where a corner is, of the corners
// `p` or added by a cut, and `normal(i)` its normal, from those of `p`. A cut of an edge is made once, so that all the triangles at it meet there.
function squareCutter(p, size, normals) {
  const added = [], between = [], cuts = new Map(), count = p.length / 3;
  const origin = [ORIGIN[0] - GRID[0], ORIGIN[1] - GRID[1]];
  const corner = (i) => (i < count ? p.subarray(3 * i, 3 * i + 3) : added[i - count]);
  const normal = (i) => (i < count ? normals.slice(3 * i, 3 * i + 3) : between[i - count]);
  // how many squares east (axis 0) or north (1) of GRID a corner is
  const along = (i, axis) => ((axis ? -corner(i)[2] : corner(i)[0]) + origin[axis]) / size;
  const cutAt = (a, b, axis, line) => {
    if (a > b) [a, b] = [b, a];
    const key = `${a},${b},${axis},${line}`;
    if (!cuts.has(key)) {
      const from = along(a, axis), t = (line - from) / (along(b, axis) - from), [u, v] = [corner(a), corner(b)];
      const at = [0, 1, 2].map((k) => u[k] + t * (v[k] - u[k]));
      at[axis ? 2 : 0] = axis ? origin[1] - line * size : line * size - origin[0];
      cuts.set(key, count + added.push(at) - 1);
      if (normals) between.push(unit([0, 1, 2].map((k) => normal(a)[k] + t * (normal(b)[k] - normal(a)[k]))));
    }
    return cuts.get(key);
  };
  // the polygon in strips between the lines across an axis, as [[strip, polygon], ...]
  const strips = (polygon, axis) => {
    const at = polygon.map((i) => along(i, axis)), first = Math.floor(Math.min(...at)), last = Math.ceil(Math.max(...at)) - 1;
    const parts = [];
    for (let line = first + 1; line <= last; line++) {
      const below = [], above = [];
      for (const [k, a] of polygon.entries()) {
        const b = polygon[(k + 1) % polygon.length], x = along(a, axis) - line, y = along(b, axis) - line;
        if (x <= 0) below.push(a);
        if (x >= 0) above.push(a);
        if (x * y < 0) {
          const c = cutAt(a, b, axis, line);
          below.push(c);
          above.push(c);
        }
      }
      parts.push([line - 1, below]);
      polygon = above;
    }
    return [...parts, [Math.max(first, last), polygon]];
  };
  return {
    corner,
    normal,
    triangle: (a, b, c) => strips([a, b, c], 0).flatMap(([i, strip]) => strips(strip, 1).map(([j, part]) => [`${i},${j}`, part])),
  };
}

// The structure simplified to within `error` m and coloured, cut along the borders of the squares of `size` m: [["i,j", piece], ...], a piece as a
// building is (position, colour, index, min, max). Those of its decks and hidden sides have a `normal` and are drawn as the ground is,
// so that a street looks the same on a bridge as before it. Cut, not given whole to one of the
// squares: the triangles, up to hundreds of metres long, differ from one size of square to the next, which would
// leave holes where squares of two sizes meet. Sheets and the rest are simplified each
// on its own, and of each what faces up, what faces down and the sides. Many of the decks are a sheet whose two sides
// are cut into triangles differently, so that it isn't found as one: joined at its edge and without a thickness, it can
// be drawn in to nothing without an error, which made holes in the bridges. A side of its own has an open border, which
// the simplifier holds. A sheet is drawn both ways; where the parts meet they may part by the error, which a square
// is only drawn at when it is less than a pixel (holding their borders kept twice the triangles).
// Under the tracks' `beds` (beds.mjs), if given, the deck has the track area's colour. What is `buried` of its sides (bridges.mjs) looks as the deck.
export function structurePieces(s, error, size, beds, buried = () => false) {
  const p = s.position;
  // what faces up, what faces down and the sides, by the part of the normal that is up
  const facing = (index) => {
    const parts = [[], [], []];
    for (let t = 0; t < index.length; t += 3) {
      const corners = index.slice(t, t + 3), up = upward(p, ...corners);
      parts[up > UP ? 0 : up < -UP ? 1 : 2].push(...corners);
    }
    return parts;
  };
  // the simplifier keeps the corners, by which a bar is known afterwards, tops and undersides apart
  const tops = facing([...s.solid, ...s.sheet, ...s.sheet.toReversed()]);
  const bars = [0, 1].map((way) => narrow(p, tops[way]));
  const shape = (index) => facing(index).flatMap((part) => (part.length
    ? [...MeshoptSimplifier.simplify(new Uint32Array(part), p, 3, 0, error, ['ErrorAbsolute', 'Prune'])[0]] : []));
  const sheet = shape(s.sheet), tris = shape(s.solid);
  for (let t = 0; t < sheet.length; t += 3) tris.push(sheet[t], sheet[t + 1], sheet[t + 2], sheet[t], sheet[t + 2], sheet[t + 1]);
  // what lies flat and is no bar has the deck's colour, from below too
  const top = [], flat = [], rest = [], inner = [], colour = [...s.deck, 255];
  for (let t = 0; t < tris.length; t += 3) {
    const corners = tris.slice(t, t + 3), up = upward(p, ...corners), lies = Math.abs(up) > UP && !bars[up > 0 ? 0 : 1].has(corners[0]);
    if (lies && up > 0) top.push(...corners);
    else if (Math.abs(up) < 1 - UP && buried(corners.map((c) => [p[3 * c], -p[3 * c + 2], p[3 * c + 1]]))) inner.push(...corners);
    else { rest.push(...corners); flat.push(+lies); }
  }
  const laid = beds?.cut({ count: p.length / 3, at: (c) => [p[3 * c], -p[3 * c + 2], p[3 * c + 1]], tris: top, takes: () => true }, error);
  const { added, tris: shown, inBed } = laid ?? { added: [], tris: top, inBed: [] };
  const normals = laid ? new Float32Array([...s.normals, ...addedNormals(p, s.normals, top, laid)]) : s.normals;
  const decks = cutPieces(new Float32Array([...p, ...added.flatMap(([e, n, h]) => [e, h, -n])]), [...shown, ...inner], s.egid, size, (t) => inBed[t] ?? 0, [colour, [...TRACK, 255]], normals);
  return [...decks, ...cutPieces(p, rest, s.egid, size, (t) => flat[t], [[0, 0, 0, 0], colour])];
}

// The normals of the corners of a structure's decks: of all that meets at a place, by area. Up for the other corners.
export function deckNormals(s) {
  const p = s.position, tops = deckTops(s).flat(), out = new Float32Array(p.length).map((_, k) => +(k % 3 === 1)), sums = new Map(), key = (v) => `${p[3 * v]},${p[3 * v + 1]},${p[3 * v + 2]}`;
  for (let t = 0; t < tops.length; t += 3) {
    const corners = tops.slice(t, t + 3), n = areaNormal(p, ...corners);
    for (const v of corners) {
      const k = key(v), sum = sums.get(k) ?? sums.set(k, [0, 0, 0]).get(k);
      for (let i = 0; i < 3; i++) sum[i] += n[i];
    }
  }
  for (const v of new Set(tops)) out.set(unit(sums.get(key(v))), 3 * v);
  return out;
}

// The normals of the corners that a cut (beds.mjs) added within the triangles `tris`, from those of each triangle's corners.
function addedNormals(p, normals, tris, { added, tris: parts, from }) {
  const out = new Float32Array(3 * added.length), count = p.length / 3;
  parts.forEach((v, i) => {
    if (v < count || out[3 * (v - count) + 1]) return;
    const corners = tris.slice(3 * from[Math.floor(i / 3)], 3 * from[Math.floor(i / 3)] + 3), [e, n] = added[v - count];
    const [a, b, c] = corners.map((k) => [p[3 * k], -p[3 * k + 2]]);
    const area = (q, r, s) => (r[0] - q[0]) * (s[1] - q[1]) - (r[1] - q[1]) * (s[0] - q[0]), whole = area(a, b, c);
    const share = [area([e, n], b, c) / whole, area(a, [e, n], c) / whole, area(a, b, [e, n]) / whole];
    out.set(unit([0, 1, 2].map((k) => corners.reduce((sum, corner, j) => sum + share[j] * normals[3 * corner + k], 0))), 3 * (v - count));
  });
  return out;
}

// The triangles of a structure's decks: what faces up and is no bar.
export function deckTops(s) {
  const p = s.position, tops = [], sides = [...s.solid, ...s.sheet, ...s.sheet.toReversed()];
  for (let t = 0; t < sides.length; t += 3) if (upward(p, ...sides.slice(t, t + 3)) > UP) tops.push(...sides.slice(t, t + 3));
  const bars = narrow(p, tops), decks = [];
  for (let t = 0; t < tops.length; t += 3) if (!bars.has(tops[t])) decks.push(tops.slice(t, t + 3));
  return decks;
}

// Barriers use one colour per object. Keep the resolved geometry and cut its triangles at
// tile boundaries, so a long fence has local culling bounds and is visible in partial builds.
export function barrierPieces(barrier, size) {
  return cutPieces(barrier.position, barrier.index, barrier.egid, size, () => 0, [barrier.colour.subarray(0, 4)]);
}

// ---- bounded simplification (barriers) -----------------------------------------------------------

// Squared distance from point (px, py, pz) to triangle (a, b, c) (Ericson, Real-Time Collision Detection).
function pointTriangleDistSq(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return (px - ax - v * abx) ** 2 + (py - ay - v * aby) ** 2 + (pz - az - v * abz) ** 2;
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return (px - ax - w * acx) ** 2 + (py - ay - w * acy) ** 2 + (pz - az - w * acz) ** 2;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + d5 - d6);
    return (px - bx - w * (cx - bx)) ** 2 + (py - by - w * (cy - by)) ** 2 + (pz - bz - w * (cz - bz)) ** 2;
  }
  const denom = 1 / (va + vb + vc), v = vb * denom, w = vc * denom;
  return (px - ax - abx * v - acx * w) ** 2 + (py - ay - aby * v - acy * w) ** 2 + (pz - az - abz * v - acz * w) ** 2;
}

function buildBVH(p, idx) {
  const nt = idx.length / 3, order = new Uint32Array(nt);
  const loX = new Float32Array(nt), loY = new Float32Array(nt), loZ = new Float32Array(nt);
  const hiX = new Float32Array(nt), hiY = new Float32Array(nt), hiZ = new Float32Array(nt);
  const cX = new Float32Array(nt), cY = new Float32Array(nt), cZ = new Float32Array(nt);
  for (let t = 0; t < nt; t++) {
    order[t] = t;
    const a = 3 * idx[3 * t], b = 3 * idx[3 * t + 1], c = 3 * idx[3 * t + 2];
    loX[t] = Math.min(p[a], p[b], p[c]); hiX[t] = Math.max(p[a], p[b], p[c]); cX[t] = 0.5 * (loX[t] + hiX[t]);
    loY[t] = Math.min(p[a + 1], p[b + 1], p[c + 1]); hiY[t] = Math.max(p[a + 1], p[b + 1], p[c + 1]); cY[t] = 0.5 * (loY[t] + hiY[t]);
    loZ[t] = Math.min(p[a + 2], p[b + 2], p[c + 2]); hiZ[t] = Math.max(p[a + 2], p[b + 2], p[c + 2]); cZ[t] = 0.5 * (loZ[t] + hiZ[t]);
  }
  const nodes = [];
  const make = (start, end) => {
    const id = nodes.length;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = start; i < end; i++) {
      const t = order[i];
      if (loX[t] < x0) x0 = loX[t]; if (hiX[t] > x1) x1 = hiX[t];
      if (loY[t] < y0) y0 = loY[t]; if (hiY[t] > y1) y1 = hiY[t];
      if (loZ[t] < z0) z0 = loZ[t]; if (hiZ[t] > z1) z1 = hiZ[t];
    }
    if (end - start <= 8) { nodes.push({ x0, y0, z0, x1, y1, z1, start, end, left: -1, right: -1 }); return id; }
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const midArr = dx >= dy && dx >= dz ? cX : dy >= dz ? cY : cZ;
    const split = dx >= dy && dx >= dz ? 0.5 * (x0 + x1) : dy >= dz ? 0.5 * (y0 + y1) : 0.5 * (z0 + z1);
    let i = start, j = end - 1;
    while (i <= j) {
      if (midArr[order[i]] < split) i++;
      else { const tmp = order[i]; order[i] = order[j]; order[j] = tmp; j--; }
    }
    const mid = i === start || i === end ? (start + end) >> 1 : i;
    const node = { x0, y0, z0, x1, y1, z1, start: 0, end: 0, left: -1, right: -1 };
    nodes.push(node);
    node.left = make(start, mid);
    node.right = make(mid, end);
    return id;
  };
  if (nt > 0) make(0, nt);
  return { nodes, order, p, idx };
}

function boxDistSq(px, py, pz, n) {
  let d = 0;
  if (px < n.x0) d += (n.x0 - px) ** 2; else if (px > n.x1) d += (px - n.x1) ** 2;
  if (py < n.y0) d += (n.y0 - py) ** 2; else if (py > n.y1) d += (py - n.y1) ** 2;
  if (pz < n.z0) d += (n.z0 - pz) ** 2; else if (pz > n.z1) d += (pz - n.z1) ** 2;
  return d;
}

function withinDistSq(px, py, pz, bvh, limitSq) {
  const { nodes, order, p, idx } = bvh;
  const stack = [0];
  while (stack.length) {
    const n = nodes[stack.pop()];
    if (boxDistSq(px, py, pz, n) > limitSq) continue;
    if (n.left === -1) {
      for (let i = n.start; i < n.end; i++) {
        const t = order[i], a = 3 * idx[3 * t], b = 3 * idx[3 * t + 1], c = 3 * idx[3 * t + 2];
        if (pointTriangleDistSq(px, py, pz, p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2]) <= limitSq) return true;
      }
    } else {
      const dl = boxDistSq(px, py, pz, nodes[n.left]), dr = boxDistSq(px, py, pz, nodes[n.right]);
      if (dl < dr) {
        if (dr <= limitSq) stack.push(n.right);
        if (dl <= limitSq) stack.push(n.left);
      } else {
        if (dl <= limitSq) stack.push(n.left);
        if (dr <= limitSq) stack.push(n.right);
      }
    }
  }
  return false;
}

function triangleArea(p, a, b, c) {
  const ux = p[3 * b] - p[3 * a], uy = p[3 * b + 1] - p[3 * a + 1], uz = p[3 * b + 2] - p[3 * a + 2];
  const vx = p[3 * c] - p[3 * a], vy = p[3 * c + 1] - p[3 * a + 1], vz = p[3 * c + 2] - p[3 * a + 2];
  return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}

const triKey = (a, b, c) => (a < b && a < c ? `${a},${b},${c}` : b < c ? `${b},${c},${a}` : `${c},${a},${b}`);

// Checks that `simpIdx` stays within `maxError` m of `origIdx` at the corners, edge midpoints and
// centroid of every changed triangle (both ways) and changes total area by at most `maxAreaFrac`.
// meshoptimizer's quadric error isn't a strict bound on open-bottom walls or long thin fence rails:
// without this check, 1 cm cleanup tears walls by metres and loses tens of m² of fence rails.
export function withinSurfaceBound(p, origIdx, simpIdx, maxError, maxAreaFrac) {
  if (!simpIdx.length) return false;
  let areaOrig = 0, areaSimp = 0;
  const origSet = new Set();
  for (let t = 0; t < origIdx.length; t += 3) {
    origSet.add(triKey(origIdx[t], origIdx[t + 1], origIdx[t + 2]));
    areaOrig += triangleArea(p, origIdx[t], origIdx[t + 1], origIdx[t + 2]);
  }
  const changedSimp = [], simpSet = new Set();
  for (let t = 0; t < simpIdx.length; t += 3) {
    const a = simpIdx[t], b = simpIdx[t + 1], c = simpIdx[t + 2], k = triKey(a, b, c);
    simpSet.add(k);
    areaSimp += triangleArea(p, a, b, c);
    if (!origSet.has(k)) changedSimp.push(a, b, c);
  }
  if (areaOrig > 0 && Math.abs(areaOrig - areaSimp) > maxAreaFrac * areaOrig) return false;
  const changedOrig = [];
  for (let t = 0; t < origIdx.length; t += 3) {
    const a = origIdx[t], b = origIdx[t + 1], c = origIdx[t + 2];
    if (!simpSet.has(triKey(a, b, c))) changedOrig.push(a, b, c);
  }
  const limitSq = maxError * maxError;
  const covered = (tris, target) => {
    if (!tris.length) return true;
    const bvh = buildBVH(p, target);
    for (let t = 0; t < tris.length; t += 3) {
      const a = 3 * tris[t], b = 3 * tris[t + 1], c = 3 * tris[t + 2];
      const pts = [
        [p[a], p[a + 1], p[a + 2]], [p[b], p[b + 1], p[b + 2]], [p[c], p[c + 1], p[c + 2]],
        [0.5 * (p[a] + p[b]), 0.5 * (p[a + 1] + p[b + 1]), 0.5 * (p[a + 2] + p[b + 2])],
        [0.5 * (p[b] + p[c]), 0.5 * (p[b + 1] + p[c + 1]), 0.5 * (p[b + 2] + p[c + 2])],
        [0.5 * (p[c] + p[a]), 0.5 * (p[c + 1] + p[a + 1]), 0.5 * (p[c + 2] + p[a + 2])],
        [(p[a] + p[b] + p[c]) / 3, (p[a + 1] + p[b + 1] + p[c + 1]) / 3, (p[a + 2] + p[b + 2] + p[c + 2]) / 3],
      ];
      for (const [x, y, z] of pts) if (!withinDistSq(x, y, z, bvh, limitSq)) return false;
    }
    return true;
  };
  return covered(changedSimp, origIdx) && covered(changedOrig, simpIdx);
}

const EMPTY_ATTRS = new Float32Array(0);
// Locks vertices lying on a `size` m tile grid line so pieces cut at a leaf border stay joined.
function gridBorderLock(p, size) {
  const ox = ORIGIN[0] - GRID[0], oz = ORIGIN[1] - GRID[1];
  const onLine = (v) => { const r = ((v % size) + size) % size; return r < 2e-3 || size - r < 2e-3; };
  const lock = new Uint8Array(p.length / 3);
  for (let i = 0; i < lock.length; i++) if (onLine(p[3 * i] + ox) || onLine(-p[3 * i + 2] + oz)) lock[i] = 1;
  return lock;
}

// First tolerance in `steps` whose simplified mesh passes `withinSurfaceBound`, or null.
function boundedSimplify(b, steps, maxError, maxAreaFrac, simplify) {
  for (const step of steps) {
    const index = simplify(step);
    if (index.length < b.index.length && withinSurfaceBound(b.position, b.index, index, maxError, maxAreaFrac)) {
      return { ...b, index };
    }
  }
  return null;
}

// Cleans a 250 m barrier piece to within CLEAN, keeping it as-is when every step exceeds the bound.
export function cleanBarrier(b, size) {
  const lock = gridBorderLock(b.position, size);
  const simplify = (e) => MeshoptSimplifier.simplifyWithAttributes(b.index, b.position, 3, EMPTY_ATTRS, 0, [], lock, 0, e, ['ErrorAbsolute'])[0];
  return boundedSimplify(b, [CLEAN, CLEAN / 2, CLEAN / 5], CLEAN, 0.01, simplify) ?? b;
}

// A barrier in a 500 m or 1 km square: barriers have no sloped roofs whose brightness shifts, so
// they try tolerances up to `error` while staying within `error` m and 5% area, locking vertices on
// `size` m leaf borders so adjacent pieces stay joined; otherwise falls back to `shape` (unbounded,
// as other objects do).
export function simplifiedBarrier(b, error, shape, size) {
  if (!simplified(b, error, error)) return null;
  const lock = gridBorderLock(b.position, size);
  const run = (e, ...flags) => MeshoptSimplifier.simplifyWithAttributes(b.index, b.position, 3, EMPTY_ATTRS, 0, [], lock, 0, e, ['ErrorAbsolute', ...flags])[0];
  // 'Prune' takes out small parts with their locked corners too, and their other halves across the border would end there
  const border = [...new Set(b.index)].filter((v) => lock[v]);
  const within = (e) => {
    const index = run(e, 'Prune'), kept = new Set(index);
    return border.every((v) => kept.has(v)) ? index : run(e);
  };
  const steps = [error, 0.25, 0.15, 0.1].filter((e, i) => !i || e < error);
  const found = boundedSimplify(b, steps, error, 0.05, within);
  if (found) return found;
  const fallback = within(shape);
  return fallback.length ? { ...b, index: fallback } : null;
}

// Triangles cut along the borders of the squares of `size` m, each in the one of `colours` whose number styleOf(its place in `tris`)
// gives: {"i,j": piece}. With `normals` of the corners `p`, the pieces have theirs.
export function cutPieces(p, tris, egid, size, styleOf, colours, normals = null) {
  const pieces = new Map(), cut = squareCutter(p, size, normals);
  for (let t = 0; t < tris.length; t += 3) {
    const style = styleOf(t / 3);
    for (const [square, corners] of cut.triangle(tris[t], tris[t + 1], tris[t + 2])) {
      if (!pieces.has(square)) pieces.set(square, { egid, ids: new Map(), position: [], normal: [], colour: [], index: [] });
      const piece = pieces.get(square);
      const ids = corners.map((i) => {
        const id = colours.length * i + style;
        if (!piece.ids.has(id)) {
          piece.ids.set(id, piece.ids.size);
          piece.position.push(...cut.corner(i));
          piece.colour.push(...colours[style]);
          if (normals) piece.normal.push(...cut.normal(i));
        }
        return piece.ids.get(id);
      });
      for (let k = 2; k < ids.length; k++) piece.index.push(ids[0], ids[k - 1], ids[k]);
    }
  }
  for (const [square, piece] of pieces) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < piece.position.length; i += 3) {
      // back to east, north, height, as a building's box is
      const q = [piece.position[i], -piece.position[i + 2], piece.position[i + 1]];
      for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], q[k]); max[k] = Math.max(max[k], q[k]); }
    }
    pieces.set(square, { egid: piece.egid, position: new Float32Array(piece.position), colour: new Uint8Array(piece.colour),
      index: new Uint32Array(piece.index), min, max, ...(normals && { normal: new Float32Array(piece.normal) }) });
  }
  return pieces;
}
