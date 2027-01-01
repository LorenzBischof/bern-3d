// How built on each place's surroundings are, and how high, for the viewer's contact shadows (viewer/contact.js): less of
// the sky's light reaches the foot of a wall, a lane or a courtyard. It doesn't depend on the sun, so it is worked out here
// once and for all.
//
//   contact.bin.gz  CTCT: {origin, cell, side, pad, floor, step, tiles}, then for each of `tiles` ([east, north, low, span]: where it is, in tiles
//                   from `origin`, of `side` cells of `cell` m a side, those with a roof in reach) two planes of bytes, rows from the south:
//                   the share of what is round the cell that is built on (0 to 255 for 0 to 1), and the mean height of the roofs there (0 to 255 for
//                   the tile's `low` to `low + span`, in `step` m above `floor` m above the sea; 0 without any). Each has `pad` cells
//                   round the tile too, so that reading between cells goes on into the next, and each byte is less its left neighbour, mod 256, as that packs better.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { writeHead } from './binary.mjs';

const CELL = 4, SIDE = 250, PAD = 1;   // m, and cells: the light changes too softly to need finer ones
const EDGE = SIDE + 2 * PAD;
const FINE = 2;                        // m, the cells that the roofs are gathered in first
const PER = CELL / FINE;
const REACH = 11;                      // of them, how far round a place is looked at
const WIDTHS = [2.5, 4.5];             // of them: what is near counts more, by two bells of these widths, the half each (a narrower one shows the cells)
const AREA = PER * EDGE + 2 * REACH;   // of them, a side of what a tile is made from
const STEP = 2;                        // m, of a tile's own range of heights: one for the whole city would be so coarse that its steps show
const SHARES = 63;                     // the steps of the share: finer ones would show as little and weigh half as much again
const LEAST = 0.5 / SHARES;            // with less built on round a place, it counts as none

// The bells, from the middle of a cell, which is between two of the fine ones.
const BELLS = WIDTHS.map((width) => {
  const bell = Array.from({ length: 2 * REACH + PER }, (_, i) => Math.exp(-((i + 0.5 - REACH - PER / 2) ** 2) / (2 * width ** 2)));
  const sum = bell.reduce((a, b) => a + b);
  return bell.map((v) => v / sum);
});

// `squares` are the roofs' heights in each m² by square of `square` m, as roofHeights (shadows.mjs) has them, with `steps` to `span` m.
export function writeContact(dir, squares, { origin, square, floor, span, steps }) {
  const size = CELL * SIDE, reach = PAD * CELL + REACH * FINE, near = new Set();
  for (const key of squares.keys()) {
    const [e, n] = key.split(',').map((v) => v * square);
    for (let y = Math.floor((n - reach) / size); y * size < n + square + reach; y++)
      for (let x = Math.floor((e - reach) / size); x * size < e + square + reach; x++) near.add(`${x},${y}`);
  }
  const tiles = [], planes = [];
  for (const tile of [...near].map((key) => key.split(',').map(Number)).sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
    const cells = gather(squares, square, tile[0] * size - reach, tile[1] * size - reach);
    if (!cells) continue;
    const { low, high, shares, heights } = surroundings(cells), unit = steps / span * STEP;
    if (!high) continue;   // its roofs only just reach into it
    const from = Math.floor(low / unit), range = Math.max(Math.ceil(high / unit) - from, 1);
    tiles.push([...tile, from, range]);
    planes.push(differences(shares), differences(Uint8Array.from(heights, (v) => v && Math.round((v / unit - from) / range * 255))));
  }
  const data = gzipSync(Buffer.concat([writeHead('CTCT', 1, { origin, cell: CELL, side: SIDE, pad: PAD, floor, step: STEP, tiles }), ...planes]), { level: 9 });
  writeFileSync(join(dir, 'contact.bin.gz'), data);
  console.log(`${'contact shadows'.padStart(30)}: ${tiles.length} tiles, ${(data.length / 2 ** 20).toFixed(1)} MB`);
}

// The fine cells from (west, south) on: the share of each that is built on, and the mean height of its roofs times it; null without any.
function gather(squares, square, west, south) {
  const share = new Float32Array(AREA * AREA), height = new Float32Array(AREA * AREA), side = AREA * FINE;
  let any = false;
  for (let n = Math.floor(south / square); n * square < south + side; n++) for (let e = Math.floor(west / square); e * square < west + side; e++) {
    const heights = squares.get(`${e},${n}`), x0 = e * square - west, y0 = n * square - south;
    if (!heights) continue;
    for (let y = Math.max(0, y0); y < Math.min(side, y0 + square); y++) for (let x = Math.max(0, x0); x < Math.min(side, x0 + square); x++) {
      const v = heights[(y - y0) * square + x - x0];
      if (!v) continue;
      const at = Math.floor(y / FINE) * AREA + Math.floor(x / FINE);
      share[at] += 1 / FINE ** 2;
      height[at] += (v >> 4) / FINE ** 2;
      any = true;
    }
  }
  return any ? [share, height] : null;
}

// From a tile's fine cells: the share as it is written, the mean heights, 0 without any, and the lowest and highest of them.
function surroundings(cells) {
  const sums = cells.map(() => new Float32Array(EDGE * EDGE));
  cells.forEach((plane, k) => {
    // across, then up
    for (const bell of BELLS) {
      const across = new Float32Array(EDGE * AREA);
      for (let y = 0; y < AREA; y++) for (let x = 0; x < EDGE; x++) {
        let sum = 0;
        for (let i = 0; i < bell.length; i++) sum += bell[i] * plane[y * AREA + x * PER + i];
        across[y * EDGE + x] = sum;
      }
      for (let y = 0; y < EDGE; y++) for (let x = 0; x < EDGE; x++) {
        let sum = 0;
        for (let i = 0; i < bell.length; i++) sum += bell[i] * across[(y * PER + i) * EDGE + x];
        sums[k][y * EDGE + x] += sum / BELLS.length;
      }
    }
  });
  const [share, height] = sums, shares = new Uint8Array(EDGE * EDGE), heights = new Float32Array(EDGE * EDGE);
  let low = Infinity, high = 0;
  for (let i = 0; i < share.length; i++) if (share[i] >= LEAST) {
    shares[i] = Math.round(share[i] * SHARES) * 255 / SHARES;
    heights[i] = height[i] / share[i];
    low = Math.min(low, heights[i]);
    high = Math.max(high, heights[i]);
  }
  return { low, high, shares, heights };
}

const differences = (plane) => plane.map((v, i) => (i % EDGE ? v - plane[i - 1] : v));
