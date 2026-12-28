// The buildings and what else is in their format (shelters, fountains, furniture, doors), and the
// bridges and other structures, for build.mjs: read from their files and simplified for a tile.
import { readFileSync } from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';
import { GRID, ORIGIN, cornerOf } from './grid.mjs';
import { COVER, rgb } from './ground.mjs';

const ROOF = 1;   // the kind of a roof's triangles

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

// The building as it is drawn in a square with that error: the same, or simplified, or nothing.
export function simplified(b, error) {
  if (error === 0) return b;
  const [index] = MeshoptSimplifier.simplify(b.index, b.position, 3, 0, error, ['ErrorAbsolute', 'Prune']);
  return index.length ? { ...b, index } : null;   // glb.mjs drops the corners no longer used
}

// ---- the bridges and other structures ------------------------------------------------------------

// The city of Bern's structures (source/bernstructures.py) come as the layer has them: thin
// parts as two sheets, one wound each way, flat faces cut into many triangles, the deck's colour
// on whatever faces up, and the longest reaching hundreds of metres beyond the leaf their middle
// is in. So unlike a building, a structure is simplified as a shape, before it is coloured (the
// colour's seams would hold the simplifier back), even in the leaves (to within CLEAN), and cut
// into the squares its triangles are in, so that no tile's box reaches far beyond its square.
export const CLEAN = 0.01;   // m: ten times finer than the data's own ±10 cm; a railing's post rounds within it
const UP = 0.7;       // a face is the deck's when its normal is within some 45° of straight up
const DECK = rgb(COVER.Strasse_Weg);

// A structure as a shape (x east, y up, z south, in m from ORIGIN): its sheets (kept once, drawn
// both ways) apart from the rest, each triangle there once.
export function structure(egid, _roof, corners, tris) {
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
  return { egid, position, solid: new Uint32Array(solid), sheet: new Uint32Array(sheet), min, max };
}

// The part of a triangle's normal that is up (-1 to 1; 0 for one without an area).
function upward(p, a, b, c) {
  const u = [0, 1, 2].map((k) => p[3 * b + k] - p[3 * a + k]), w = [0, 1, 2].map((k) => p[3 * c + k] - p[3 * a + k]);
  const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  return n[1] / (Math.hypot(...n) || 1);
}

// The structure simplified to within `error` m and coloured, cut into the squares of `size` m
// (counted from GRID) that its triangles' middles are in: {"i,j": piece}, each piece as a
// building is (position, colour, index, min, max). Sheets and the rest are simplified each on its
// own, and of each what faces up, what faces down and the sides. Many of the decks are a sheet whose two sides are
// cut into triangles differently, so that it isn't found as one: joined at its edge and without a thickness, it can be
// drawn in to nothing without an error, which made holes in the bridges. A side of its own has an open border, which the
// simplifier holds. A sheet is drawn both ways; where the parts meet they may part by the error, which a square
// is only drawn at when it is less than a pixel (holding their borders kept twice the triangles).
export function structurePieces(s, error, size) {
  const p = s.position;
  // what faces up, what faces down and the sides, by the part of the normal that is up
  const facing = (index) => {
    const parts = [[], [], []];
    for (let t = 0; t < index.length; t += 3) {
      const corners = index.subarray(t, t + 3), up = upward(p, ...corners);
      parts[up > UP ? 0 : up < -UP ? 1 : 2].push(...corners);
    }
    return parts;
  };
  const shape = (index) => facing(index).flatMap((part) => (part.length
    ? [...MeshoptSimplifier.simplify(new Uint32Array(part), p, 3, 0, error, ['ErrorAbsolute', 'Prune'])[0]] : []));
  const sheet = shape(s.sheet), tris = shape(s.solid);
  for (let t = 0; t < sheet.length; t += 3) tris.push(sheet[t], sheet[t + 1], sheet[t + 2], sheet[t], sheet[t + 2], sheet[t + 1]);
  const pieces = new Map();
  for (let t = 0; t < tris.length; t += 3) {
    const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]];
    const v = (i, k) => p[3 * i + k];
    const up = Math.abs(upward(p, a, b, c)) > UP;
    // the square of the triangle's middle (east, north from the scene's x and z)
    const e = (v(a, 0) + v(b, 0) + v(c, 0)) / 3, north = -(v(a, 2) + v(b, 2) + v(c, 2)) / 3;
    const square = `${Math.floor((e + ORIGIN[0] - GRID[0]) / size)},${Math.floor((north + ORIGIN[1] - GRID[1]) / size)}`;
    if (!pieces.has(square)) pieces.set(square, { egid: s.egid, ids: new Map(), position: [], colour: [], index: [] });
    const piece = pieces.get(square);
    for (const i of [a, b, c]) {
      const id = 2 * i + up;
      if (!piece.ids.has(id)) {
        piece.ids.set(id, piece.ids.size);
        piece.position.push(v(i, 0), v(i, 1), v(i, 2));
        piece.colour.push(...(up ? [...DECK, 255] : [0, 0, 0, 0]));
      }
      piece.index.push(piece.ids.get(id));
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
      index: new Uint32Array(piece.index), min, max });
  }
  return pieces;
}
