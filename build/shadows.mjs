// What the buildings keep the sun from, worked out ahead for the viewer, which draws no shadow
// maps of the city: the buildings' heights, from which viewer/sun.js finds the sun's shadows. Into
// OUT/shadows/, gzipped here, as not every host compresses what it serves.
//
// Only the buildings cast: no trees, bridges, shelters or ground. In the heights a building fills
// what is under its roof, so an arcade is dark to the sun.
//
//   heights.bin.gz  CSUN: {origin, corner, cell, size, floor, span, squares}, then the highest roof
//                   in each cell, row by row from the south-west: two bytes, the high one first,
//                   over `floor` to `floor + span` m above the sea; 0 without a building.
//   E-N.bin.gz      the same for each m² of a square of 1 km (`squares` has their names)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { writeHead } from './binary.mjs';

const FLOOR = 450, SPAN = 300;   // m above the sea: Bern's buildings are between 478 and 687
const SQUARE = 1000, CELL = 8;   // m
const LEAST = 12;   // m² of building in a coarse cell, or its corners fill the streets

// `buildings` as build.mjs has them (x east, y up, z south, from `origin`).
export function writeShadows(out, buildings, origin) {
  const dir = join(out, 'shadows');
  mkdirSync(dir, { recursive: true });
  const write = (name, ...parts) => {
    const data = gzipSync(Buffer.concat(parts));
    writeFileSync(join(dir, `${name}.bin.gz`), data);
    return data.length;
  };
  const mb = (bytes) => `${(bytes / 2 ** 20).toFixed(1)} MB`;
  const { squares, coarse, corner, size } = roofHeights(buildings, origin);
  let bytes = write('heights', writeHead('CSUN', 1, { origin, corner, cell: CELL, size, floor: FLOOR, span: SPAN, squares: [...squares.keys()] }), highFirst(coarse));
  for (const [name, heights] of squares) bytes += write(name, highFirst(heights));
  console.log(`${'sun shadows'.padStart(30)}: the roofs of ${squares.size} squares, ${mb(bytes)}`);
}

const highFirst = (heights) => Buffer.from(heights.buffer, heights.byteOffset, heights.byteLength).swap16();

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
