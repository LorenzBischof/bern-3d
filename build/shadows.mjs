// What the buildings keep the sun from, worked out ahead for the viewer, which draws no shadow
// maps of the city every frame: the buildings' heights, from which viewer/sun.js finds the sun's shadows,
// and their shells, for those close to the camera. Into OUT/shadows/, gzipped here, as not every host compresses what it serves.
//
// Only the buildings and shelters cast: no trees, bridges or ground. In the heights a building fills
// what is under its roof, so an arcade is dark to the sun. More that casts costs the viewer nothing but bytes.
//
//   heights.bin.gz  CSUN: {origin, cell, side, floor, span, reach, tiles, casters}, then the roofs' heights in cells of
//                   `cell` m, for each of `tiles` ([east, north] in tiles from `origin`, of `side` cells a side)
//                   its rows from the south, in 16-bit numbers: how many runs of cells with a roof, and
//                   for each run its first cell from the west, its length and its heights. A height's upper 12
//                   bits are over `floor` to `floor + span` m above the sea, the lower 4 how far
//                   below it its shadow reaches, in steps of `reach` m; never 0. The tiles are those a shadow may lie in.
//   contact.bin.gz  how built on each place's surroundings are (contact.mjs).
//   E-N.bin.gz      the shells of the buildings that start in a tile, one of `casters`: {e, n, min, max, foot, pieces},
//                   with its bounds in m from `origin` and the middle height of the buildings' feet. In `pieces`
//                   of at most PIECE triangles, for the viewer to hand to the GPU one a frame: [indices, corners] of each. First
//                   the indices of all, three a triangle, from 0 in each piece, then the corners, in 16-bit numbers of 2 cm: east and north
//                   from the tile's middle, the height over PLANE, and the height down to which its building's shadow reaches.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { writeHead } from './binary.mjs';
import { writeContact } from './contact.mjs';

const FLOOR = 450, SPAN = 450;   // m above the sea: Bern's buildings are between 478 and 687, those on the Gurten up to 866
const STEPS = 4095, REACH = 8;   // the heights' steps (0.11 m), and m a step of a shadow's reach
const SLOPE = 16;   // m the ground may fall below a building's foot for its shadow to still lie on it
const SQUARE = 1000;             // m, the squares of cells of 1 m that the roofs are first drawn in
const CELL = 2, SIDE = 250;      // m, and cells a side of a tile
const PLANE = 540;               // m above the sea, amid the buildings
const PIECE = 4096;              // triangles
const LONG = 1 / Math.tan(2.5 * Math.PI / 180);   // m a shadow is long for a m of height, in the lowest sun with all of the shadows (viewer/sun.js)

// `buildings` as build.mjs has them (x east, y up, z south, from `origin`).
export function writeShadows(out, buildings, origin) {
  const dir = join(out, 'shadows');
  mkdirSync(dir, { recursive: true });
  const squares = roofHeights(buildings);
  writeContact(dir, squares, { origin, square: SQUARE, floor: FLOOR, span: SPAN, steps: STEPS });
  const roofs = roofTiles(squares), size = CELL * SIDE, near = new Set();
  for (const [key, cells] of roofs) {
    const [e, n] = key.split(',').map(Number);
    cells.forEach((height, i) => {
      if (!height) return;
      // no longer than a tile, or it would be missing in the one between
      const x = (i % SIDE) * CELL, y = Math.floor(i / SIDE) * CELL, far = Math.min(((height & 15) * REACH - SLOPE) * LONG, size);
      for (const a of [-far, 0, far]) for (const b of [-far, 0, far]) near.add(`${e + Math.floor((x + a) / size)},${n + Math.floor((y + b) / size)}`);
    });
  }
  const tiles = [...near].map((key) => key.split(',').map(Number)).sort((a, b) => a[1] - b[1] || a[0] - b[0]), numbers = [];
  for (const tile of tiles) {
    const cells = roofs.get(tile.join()) ?? new Uint16Array(SIDE * SIDE);
    for (let y = 0; y < SIDE; y++) {
      const row = cells.subarray(y * SIDE, (y + 1) * SIDE), at = numbers.push(0) - 1;
      for (let x = 0; x < SIDE; x++) if (row[x]) {
        const from = x;
        while (x < SIDE && row[x]) x++;
        numbers[at]++;
        numbers.push(from, x - from, ...row.subarray(from, x));
      }
    }
  }
  const casters = writeCasters(dir, buildings);
  const data = gzipSync(Buffer.concat([writeHead('CSUN', 1, { origin, cell: CELL, side: SIDE, floor: FLOOR, span: SPAN, reach: REACH, tiles, casters }),
    Buffer.from(Uint16Array.from(numbers).buffer)]), { level: 9 });
  writeFileSync(join(dir, 'heights.bin.gz'), data);
  console.log(`${'sun shadows'.padStart(30)}: the roofs in ${roofs.size} of ${tiles.length} tiles, ${(data.length / 2 ** 20).toFixed(1)} MB`);
}

// The heights in cells of CELL m by tile: a cell has one where at least half of its m² do, their middle one. The
// highest would widen the buildings into the streets and put a tower's height on the roofs round it.
function roofTiles(squares) {
  const tiles = new Map(), per = SQUARE / CELL, found = [];
  for (const [key, heights] of squares) {
    const [e, n] = key.split(',').map((v) => v * per / SIDE);
    for (let y = 0; y < per; y++) for (let x = 0; x < per; x++) {
      found.length = 0;
      for (let b = 0; b < CELL; b++) for (let a = 0; a < CELL; a++) {
        const height = heights[(y * CELL + b) * SQUARE + x * CELL + a];
        if (height) found.push(height);
      }
      if (found.length < CELL * CELL / 2) continue;
      const tile = `${e + Math.floor(x / SIDE)},${n + Math.floor(y / SIDE)}`;
      if (!tiles.has(tile)) tiles.set(tile, new Uint16Array(SIDE * SIDE));
      tiles.get(tile)[(y % SIDE) * SIDE + x % SIDE] = found.sort((p, q) => p - q)[found.length >> 1];
    }
  }
  return tiles;
}

// The highest roof in each m², by square of SQUARE m ('east,north' in squares from the origin).
function roofHeights(buildings) {
  const found = new Map();
  const squareAt = (e, n) => {
    const key = `${e},${n}`;
    if (!found.has(key)) found.set(key, new Uint16Array(SQUARE * SQUARE));
    return found.get(key);
  };
  for (const { position, index } of buildings) {
    let foot = Infinity;
    for (let i = 1; i < position.length; i += 3) foot = Math.min(foot, position[i]);
    for (let t = 0; t < index.length; t += 3) {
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
        const top = az + u * bz + v * cz, height = Math.min(Math.max(Math.round((top - FLOOR) / SPAN * STEPS), 1), STEPS);
        square[at] = Math.max(square[at], 16 * height + Math.min(Math.ceil((top - foot + SLOPE) / REACH), 15));
      }
    }
  }
  return found;
}

// Each building whole in the tile of its first corner, also what of it lies in the next.
function writeCasters(dir, buildings) {
  const groups = new Map(), size = SIDE * CELL;
  for (const { position, index } of buildings) {
    if (!index.length) continue;
    const e = Math.floor(position[0] / size), n = Math.floor(-position[2] / size), key = `${e},${n}`;
    if (!groups.has(key)) groups.set(key, { e, n, corners: [], faces: [], pieces: [], feet: [],
      min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
    const group = groups.get(key), ids = new Map();   // the corners in the piece
    let foot = Infinity;
    for (const v of index) foot = Math.min(foot, position[v * 3 + 1]);
    group.feet.push(foot);
    index.forEach((v, i) => {
      if (i % 3 === 0 && (!group.pieces.length || group.pieces.at(-1)[0] === 3 * PIECE)) {
        group.pieces.push([0, 0]);
        ids.clear();
      }
      const piece = group.pieces.at(-1), at = [position[v * 3], -position[v * 3 + 2], position[v * 3 + 1]];
      const corner = [at[0] - (e + 0.5) * size, at[1] - (n + 0.5) * size, at[2] - PLANE, foot - SLOPE - PLANE].map((m) => Math.round(m * 50));
      const id = corner.join();
      if (!ids.has(id)) {
        if (corner.some((c) => !(Math.abs(c) <= 32767))) throw new Error(`shadows: a building reaches too far from its tile ${key}`);
        ids.set(id, piece[1]++);
        group.corners.push(...corner);
        at.forEach((m, k) => {
          group.min[k] = Math.min(group.min[k], Math.floor(m));
          group.max[k] = Math.max(group.max[k], Math.ceil(m));
        });
      }
      group.faces.push(ids.get(id));
      piece[0]++;
    });
  }
  return [...groups.values()].map(({ e, n, corners, faces, pieces, feet, min, max }) => {
    writeFileSync(join(dir, `${e}-${n}.bin.gz`), gzipSync(Buffer.concat([Buffer.from(Uint16Array.from(faces).buffer),
      Buffer.from(Int16Array.from(corners).buffer)]), { level: 9 }));
    return { e, n, min, max, foot: Math.round(feet.sort((a, b) => a - b)[feet.length >> 1]), pieces };
  });
}
