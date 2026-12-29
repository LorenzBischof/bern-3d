// The land round the city for build.mjs, from its coarse heights (tiles/region/), and the city's
// stand-ins on a grid, shown while its tiles load.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MeshoptSimplifier } from 'meshoptimizer';
import { ORIGIN } from './grid.mjs';
import { COVER, compact, rgb, skirt } from './ground.mjs';

// The heights of tiles/region/ as one grid: `at(e, n)` (LV95 m from ORIGIN) between its points.
export function readRegion(dir) {
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.bin')).sort() : [];
  if (!files.length) throw new Error(`no heights in ${dir}, which is in git: restore it`);
  const squares = files.map((f) => {
    const buf = readFileSync(join(dir, f)), view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    if (buf.subarray(0, 4).toString() !== 'CREG' || view.getUint32(4, true) !== 1) throw new Error(`${f}: not a region file of version 1`);
    const [e, n] = f.slice(0, -4).split('-').map(Number);
    return { e, n, side: view.getUint32(8, true), step: view.getUint32(12, true),
      z: new Uint16Array(buf.buffer.slice(buf.byteOffset + 16, buf.byteOffset + 16 + 2 * view.getUint32(8, true) ** 2)) };
  });
  const { step, side } = squares[0], span = (side - 1) * step;
  const e0 = Math.min(...squares.map((q) => q.e)) * 1000, n0 = Math.min(...squares.map((q) => q.n)) * 1000;
  const e1 = Math.max(...squares.map((q) => q.e)) * 1000 + span, n1 = Math.max(...squares.map((q) => q.n)) * 1000 + span;
  const w = (e1 - e0) / step + 1, h = (n1 - n0) / step + 1, z = new Float32Array(w * h).fill(NaN);
  for (const q of squares) {
    const i0 = (q.e * 1000 - e0) / step, j0 = (q.n * 1000 - n0) / step;
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) z[(j0 + j) * w + i0 + i] = q.z[j * side + i] / 10;
  }
  if (z.some(Number.isNaN)) throw new Error('the region\'s squares leave gaps');
  const box = [e0 - ORIGIN[0], n0 - ORIGIN[1], e1 - ORIGIN[0], n1 - ORIGIN[1]];
  return {
    step, box, w, h, z,
    at(e, n) {
      const x = Math.min(Math.max((e - box[0]) / step, 0), w - 1.000001), y = Math.min(Math.max((n - box[1]) / step, 0), h - 1.000001);
      const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, k = j * w + i;
      return (z[k] * (1 - fx) + z[k + 1] * fx) * (1 - fy) + (z[k + w] * (1 - fx) + z[k + w + 1] * fx) * fy;
    },
  };
}

// The stand-in of a square of PREVIEW m whose south-west corner is (e, n), on the city's ground
// (not `taken`): a grid of PREVIEW_CELLS a side (some 16 m) at the ground's heights, each corner in
// the cover's colour averaged over its cell in linear light (4 × 4 samples), as a picture's smaller
// mipmap. Seen for the seconds the squares of 1 km take to load, some 30 MB for the start view. Not
// simplified: the colours would go with the corners. Its error is half a cell (PREVIEW_SHOWN): the
// buildings within PREVIEW_ERROR (at 4 or 8 m their roofs would fold into wedges and spikes), the
// ground's heights within it where the scan's TIN doesn't step more inside a cell, and its colours
// blurred over a cell, two pixels where it is drawn at the viewer's error target of a pixel. So far
// off it is what the viewer draws for good, and close it stands in for the finer squares while
// they load (the viewer starts with a looser error target, city.js). The water is its own surface,
// simplified to within the error, over the grid: on the grid alone, in a colour of its own, its
// banks blurred over a cell, and the colour bled onto the land; under the surface the grid has the
// cover's colour of the water, not the bed's.
export const PREVIEW = 2000;
const PREVIEW_CELLS = 128, PREVIEW_SAMPLES = 4;
export const PREVIEW_SHOWN = PREVIEW / PREVIEW_CELLS / 2, PREVIEW_ERROR = 2;
export function previewPart(region, cover, kinds, e, n, size, taken) {
  const cells = PREVIEW_CELLS, cell = size / cells;
  const lin = (c) => ((c / 255) <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
  const srgb = (l) => Math.round(255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055));
  const colours = Object.fromEntries(Object.entries(COVER).map(([kk, hex]) => [kk, rgb(hex).map(lin)]));
  const position = [], normal = [], colour = [];
  const height = (x, y) => cover(x, y)?.z ?? region.at(x, y);
  const index = gridOf(cells, cell, e, n, taken, (x, y) => {
    position.push(x, height(x, y), -y);
    normal.push(...normalOf(height, x, y, cell / 2));
    const sum = [0, 0, 0];
    const S = PREVIEW_SAMPLES;
    for (let a = 0; a < S; a++) for (let b = 0; b < S; b++) {
      const hit = cover(x + ((a + 0.5) / S - 0.5) * cell, y + ((b + 0.5) / S - 0.5) * cell);
      const col = colours[hit ? kinds[hit.kind] : ''] ?? colours[''];
      for (let q = 0; q < 3; q++) sum[q] += col[q];
    }
    colour.push(...sum.map((v) => srgb(v / (S * S))), 255);
  });
  if (!index) return null;
  const full = { position: new Float32Array(position), normal: new Float32Array(normal), colour: new Uint8Array(colour) };
  return { part: skirt(compact(full, index), () => true, SKIRT_LAND + PREVIEW_ERROR) };
}

const CELLS = 64, SKIRT_LAND = 4;
// how far the land may be off its grid, by the square's size: 2 m at 4 km
const LAND_ERROR = 0.0005;
// the smallest square of the land, from every point of the data: seen from the city's edge, from a
// kilometre or two, where its 2 m are a pixel or two
export const LAND_LEAF = 4000;

// The land in a square of `size` m whose south-west corner is (e, n) (LV95 m from ORIGIN): a grid
// of CELLS cells a side (as the data's points in the smallest), triangles across each cell, but
// for the cells on the city's own ground (`taken(e, n)`, by the square of 1 km a cell's middle is in;
// a cell is never larger than that), and a skirt round what is left, as the land's squares in
// another detail meet it with other corners, and the city's ground with its own: SKIRT_LAND m, and
// the error more. Its error: the most a point of the data is off the grid, and what the
// simplification may take more.
export function landPart(region, e, n, size, taken) {
  const cells = size <= LAND_LEAF ? size / region.step : CELLS, cell = size / cells, k = cells + 1;
  const heights = new Float64Array(k * k);
  for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) heights[j * k + i] = region.at(e + i * cell, n + j * cell);
  // how far the data is off the triangles: (i, j) to (i+1, j+1) is each cell's diagonal
  let error = 0;
  const per = cell / region.step;
  if (per > 1) {
    for (let y = n; y <= n + size; y += region.step) {
      for (let x = e; x <= e + size; x += region.step) {
        const fx = Math.min((x - e) / cell, cells - 1e-9), fy = Math.min((y - n) / cell, cells - 1e-9);
        const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, c = j * k + i;
        const surface = u >= v ? heights[c] + u * (heights[c + 1] - heights[c]) + v * (heights[c + k + 1] - heights[c + 1])
          : heights[c] + v * (heights[c + k] - heights[c]) + u * (heights[c + k + 1] - heights[c + k]);
        error = Math.max(error, Math.abs(region.at(x, y) - surface));
      }
    }
  }
  const position = [], normal = [];
  const index = gridOf(cells, cell, e, n, taken, (x, y) => {
    position.push(x, region.at(x, y), -y);
    normal.push(...normalOf(region.at, x, y, region.step));
  });
  if (!index) return null;
  const colour = new Uint8Array(4 * (position.length / 3));
  const ground = [...rgb(COVER['']), 255];
  for (let v = 0; v < colour.length; v += 4) colour.set(ground, v);
  // flat land takes few triangles: simplified to within LAND_ERROR of the size, but for the edges
  const full = { position: new Float32Array(position), normal: new Float32Array(normal), colour };
  const [kept] = MeshoptSimplifier.simplify(index, full.position, 3, 0, LAND_ERROR * size, ['ErrorAbsolute', 'LockBorder']);
  error += LAND_ERROR * size;
  return { part: skirt(compact(full, kept), () => true, SKIRT_LAND + error), error };
}

// A grid of `cells` cells a side of `cell` m from its south-west corner (e, n), as triangles: two for
// each cell whose middle isn't `taken`, counter-clockwise seen from above. `corner(x, y)` is called
// for each corner they use, in the order of their numbers. Null when every cell is taken.
function gridOf(cells, cell, e, n, taken, corner) {
  const index = [], ids = new Map();
  const id = (i, j) => {
    const key = j * (cells + 1) + i;
    if (!ids.has(key)) {
      ids.set(key, ids.size);
      corner(e + i * cell, n + j * cell);
    }
    return ids.get(key);
  };
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    if (taken(e + (i + 0.5) * cell, n + (j + 0.5) * cell)) continue;
    const a = id(i, j), b = id(i + 1, j), c = id(i + 1, j + 1), d = id(i, j + 1);
    index.push(a, b, c, a, c, d);
  }
  return index.length ? new Uint32Array(index) : null;
}

// The normal of the surface `height(x, y)` at a point (glTF's axes), from its slope over d m each way.
function normalOf(height, x, y, d) {
  const gx = (height(x + d, y) - height(x - d, y)) / (2 * d), gy = (height(x, y + d) - height(x, y - d)) / (2 * d);
  const len = Math.hypot(gx, gy, 1);
  return [-gx / len, 1 / len, gy / len];
}

// The box round a part's corners (glTF's axes) in LV95's, kept with a tile in the cache, as the part
// isn't made again from it.
export function partBox(part) {
  const p = part.position, box = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  for (let v = 0; v < p.length; v += 3) {
    for (const [k, x] of [p[v], -p[v + 2], p[v + 1]].entries()) {
      box[0][k] = Math.min(box[0][k], x);
      box[1][k] = Math.max(box[1][k], x);
    }
  }
  return box;
}
