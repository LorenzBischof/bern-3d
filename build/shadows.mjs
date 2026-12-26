// What the buildings keep the light from, worked out ahead for the viewer, which draws no shadow
// maps of the city: how far each street lamp's light gets (viewer/lamps.js) and the buildings'
// heights, from which viewer/sun.js finds the sun's shadows. Into OUT/shadows/, gzipped here, as
// not every host compresses what it serves.
//
// Only the buildings cast: no trees, bridges, shelters or ground. In the heights a building fills
// what is under its roof, so an arcade is dark to the sun.
//
//   lamps.bin.gz    CLSH: {count, columns, slot, range}, then a byte a texel: slots of `slot`
//                   texels, `columns` to a row, one for each lamp in lamps.bin's order. A slot is
//                   the lower half of an octahedron round the lamp's head, with a texel's border:
//                   the distance to the first building that way, 255 for `range` m or more.
//   heights.bin.gz  CSUN: {origin, corner, cell, size, floor, span, squares}, then the highest roof
//                   in each cell, row by row from the south-west: two bytes, the high one first,
//                   over `floor` to `floor + span` m above the sea; 0 without a building.
//   E-N.bin.gz      the same for each m² of a square of 1 km (`squares` has their names)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { writeHead } from './binary.mjs';

const COLUMNS = 64, SLOT = 48, RANGE = 26;   // RANGE: beyond the reach of nearly all lamps (REACH in viewer/lamps.js)
const FLOOR = 450, SPAN = 300;   // m above the sea: Bern's buildings are between 478 and 687
const SQUARE = 1000, CELL = 8;   // m
const LEAST = 12;   // m² of building in a coarse cell, or its corners fill the streets

// `buildings` as build.mjs has them (x east, y up, z south, from `origin`), `lamps` lamps.bin.
export function writeShadows(out, buildings, lamps, origin) {
  const dir = join(out, 'shadows');
  mkdirSync(dir, { recursive: true });
  const write = (name, ...parts) => {
    const data = gzipSync(Buffer.concat(parts));
    writeFileSync(join(dir, `${name}.bin.gz`), data);
    return data.length;
  };
  const mb = (bytes) => `${(bytes / 2 ** 20).toFixed(1)} MB`;
  if (lamps) {
    const { count, near, texels } = lampDistances(buildings, lamps);
    const size = write('lamps', writeHead('CLSH', 1, { count, columns: COLUMNS, slot: SLOT, range: RANGE }), texels);
    console.log(`${'lamp shadows'.padStart(30)}: ${near} of ${count} lamps near a building, ${mb(size)}`);
  }
  const { squares, coarse, corner, size } = roofHeights(buildings, origin);
  let bytes = write('heights', writeHead('CSUN', 1, { origin, corner, cell: CELL, size, floor: FLOOR, span: SPAN, squares: [...squares.keys()] }), highFirst(coarse));
  for (const [name, heights] of squares) bytes += write(name, highFirst(heights));
  console.log(`${'sun shadows'.padStart(30)}: the roofs of ${squares.size} squares, ${mb(bytes)}`);
}

const highFirst = (heights) => Buffer.from(heights.buffer, heights.byteOffset, heights.byteLength).swap16();

function lampDistances(buildings, lamps) {
  if (lamps.subarray(0, 4).toString() !== 'CLMP' || lamps.readUInt32LE(4) !== 1) throw new Error('lamps.bin: not a lamps file of version 1');
  const count = lamps.readUInt32LE(8), rows = Math.ceil(count / COLUMNS), inner = SLOT - 2;
  const texels = Buffer.alloc(COLUMNS * SLOT * rows * SLOT, 255);
  // the direction of each texel of a slot
  const rays = [];
  for (let j = 0; j < inner; j++) for (let i = 0; i < inner; i++) {
    const u = (i + 0.5) / inner - 0.5, v = (j + 0.5) / inner - 0.5, e = u + v, n = u - v, down = Math.abs(e) + Math.abs(n) - 1;
    const l = Math.hypot(e, n, down);
    rays.push([e / l, down / l, -n / l]);
  }
  let near = 0;
  const reach = new Float64Array(rays.length);
  for (let lamp = 0; lamp < count; lamp++) {
    const at = 12 + 16 * lamp, cm = (k) => lamps.readInt32LE(at + 4 * k) / 100;
    const o = [cm(0), cm(2) + cm(3), -cm(1)];
    const triangles = trianglesNear(buildings, o);
    if (!triangles.length) continue;
    near++;
    reach.fill(RANGE);
    for (const t of triangles) for (let r = 0; r < rays.length; r++) reach[r] = Math.min(reach[r], hit(t, rays[r]));
    const x = (lamp % COLUMNS) * SLOT + 1, y = Math.floor(lamp / COLUMNS) * SLOT + 1;
    for (let r = 0; r < rays.length; r++)
      texels[(y + Math.floor(r / inner)) * COLUMNS * SLOT + x + r % inner] = Math.round(reach[r] / RANGE * 255);
  }
  return { count, near, texels };
}

// The triangles within RANGE of a lamp's head `o` and not all above it, ready for `hit`: from o,
// a corner a, the edges p and q from it, and a × p, which is the same for all rays.
function trianglesNear(buildings, o) {
  const list = [];
  for (const { position, index, min, max } of buildings) {
    if (min[2] > o[1] || max[2] < o[1] - RANGE
      || Math.hypot(Math.max(min[0] - o[0], 0, o[0] - max[0]), Math.max(min[1] + o[2], 0, -o[2] - max[1])) > RANGE) continue;
    for (let t = 0; t < index.length; t += 3) {
      const c = [0, 1, 2].map((k) => [0, 1, 2].map((d) => position[3 * index[t + k] + d] - o[d]));
      const lo = [0, 1, 2].map((d) => Math.min(c[0][d], c[1][d], c[2][d])), hi = [0, 1, 2].map((d) => Math.max(c[0][d], c[1][d], c[2][d]));
      if (lo[1] > 0 || Math.hypot(...lo.map((l, d) => Math.max(l, 0, -hi[d]))) > RANGE) continue;
      const a = c[0], p = c[1].map((v, d) => v - a[d]), q = c[2].map((v, d) => v - a[d]);
      // Möller and Trumbore's, with a from the lamp: s = -a, and s × p
      const s = [a[2] * p[1] - a[1] * p[2], a[0] * p[2] - a[2] * p[0], a[1] * p[0] - a[0] * p[1]];
      list.push(Float64Array.of(...a, ...p, ...q, ...s, q[0] * s[0] + q[1] * s[1] + q[2] * s[2]));
    }
  }
  return list;
}

function hit(t, d) {
  const hx = d[1] * t[8] - d[2] * t[7], hy = d[2] * t[6] - d[0] * t[8], hz = d[0] * t[7] - d[1] * t[6];
  const det = t[3] * hx + t[4] * hy + t[5] * hz;
  if (Math.abs(det) < 1e-12) return Infinity;
  const u = -(t[0] * hx + t[1] * hy + t[2] * hz) / det;
  if (u < 0 || u > 1) return Infinity;
  const v = (d[0] * t[9] + d[1] * t[10] + d[2] * t[11]) / det;
  if (v < 0 || u + v > 1) return Infinity;
  const far = t[12] / det;
  return far > 0 ? far : Infinity;
}

function roofHeights(buildings, origin) {
  const found = new Map();
  const squareAt = (e, n) => {
    const name = `${e + origin[0] / SQUARE}-${n + origin[1] / SQUARE}`;
    if (!found.has(name)) found.set(name, new Uint16Array(SQUARE * SQUARE));
    return found.get(name);
  };
  for (const { position, index } of buildings) for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [3 * index[t], 3 * index[t + 1], 3 * index[t + 2]];
    const ax = position[a], ay = -position[a + 2], bx = position[b] - ax, by = -position[b + 2] - ay, cx = position[c] - ax, cy = -position[c + 2] - ay;
    const det = bx * cy - cx * by;
    if (Math.abs(det) < 1e-3) continue;   // a wall
    const az = position[a + 1], bz = position[b + 1] - az, cz = position[c + 1] - az;
    const x1 = Math.floor(ax + Math.max(0, bx, cx)), y1 = Math.floor(ay + Math.max(0, by, cy));
    for (let y = Math.floor(ay + Math.min(0, by, cy)); y <= y1; y++) for (let x = Math.floor(ax + Math.min(0, bx, cx)); x <= x1; x++) {
      const px = x + 0.5 - ax, py = y + 0.5 - ay, u = (px * cy - cx * py) / det, v = (bx * py - px * by) / det;
      if (u < -1e-7 || v < -1e-7 || u + v > 1 + 1e-7) continue;
      const e = Math.floor(x / SQUARE), n = Math.floor(y / SQUARE), square = squareAt(e, n);
      const at = (y - n * SQUARE) * SQUARE + x - e * SQUARE;
      const height = Math.round((az + u * bz + v * cz - FLOOR) / SPAN * 65535);
      square[at] = Math.max(square[at], Math.min(Math.max(height, 1), 65535));
    }
  }
  // without buildings (--area of a square that has none) one cell of no height, which viewer/sun.js takes
  if (!found.size) return { squares: found, coarse: new Uint16Array(1), corner: [0, 0], size: [1, 1] };
  const squares = new Map([...found].sort(([a], [b]) => (a < b ? -1 : 1)));
  const km = [...squares.keys()].map((name) => name.split('-').map(Number));
  const [e0, n0, e1, n1] = [Math.min, Math.max].flatMap((most) => [0, 1].map((k) => most(...km.map((s) => s[k]))));
  const per = SQUARE / CELL, size = [(e1 - e0 + 1) * per, (n1 - n0 + 1) * per];
  const coarse = new Uint16Array(size[0] * size[1]), covered = new Uint8Array(coarse.length);
  [...squares.values()].forEach((heights, k) => {
    const x0 = (km[k][0] - e0) * per, y0 = (km[k][1] - n0) * per;
    for (let i = 0; i < heights.length; i++) if (heights[i]) {
      const at = (y0 + Math.floor(i / SQUARE / CELL)) * size[0] + x0 + Math.floor(i % SQUARE / CELL);
      covered[at]++;
      coarse[at] = Math.max(coarse[at], heights[i]);
    }
  });
  for (let i = 0; i < coarse.length; i++) if (covered[i] < LEAST) coarse[i] = 0;
  return { squares, coarse, corner: [e0 * SQUARE - origin[0], n0 * SQUARE - origin[1]], size };
}
