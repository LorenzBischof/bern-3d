// The ground under the railway tracks, for build.mjs: kept under their ballast beds, and under the rails in the street. The tracks'
// heights are the scan's ground along their lines (source/swissrails.py), and the beds' tops stand
// BALLAST over them (viewer/rails.js), but across a bed the ground is up to 20 cm higher in places,
// and shows through it. Ground more than OVER over a track is something else (a platform, 0.55 m, a
// cover, the hill over a tunnel) and stays.

import { copy, readHead } from './binary.mjs';

const BALLAST = 0.06;          // m, the bed's top over the line (BALLAST in viewer/rails.js)
const BED = { 1435: 1.65, 1000: 1.25 };   // m, the bed's top half-width by gauge (GAUGE there)
const SIDE = 0.75;             // m: its sides go this far out (a triangle from beyond them reaches over it)
const UNDER = 0.02;            // m: the ground kept this far under the bed
const OVER = 0.3;              // m
const CELL = 4;
const HILL = 4;                 // a funicular's track on ballast
const FRAME = 5;                // rails on a steel frame over the ground
export const PARK = 3;
const PARK_BED = [0.32, 0.12, 0.08];   // a park's small railway: its bed's half-width, side and height
const PARK_OVER = 1.5;          // m: as OVER, for it: it runs through a cutting in front of its tunnel's mound
const STREET = 2;               // the rank of a track in the street (source/swissrails.py)
// m from its middle: a tram's rails lie in the street, which is no higher from one rail to the other than their line
const STREET_REACH = 1;

// rails.bin (source/swissrails.py says its format) as its parts, and each line as [east, north,
// height in m, seen] (`tracks`).
export function readRails(buffer, origin) {
  const { head, at } = readHead(buffer, 'CRAL', 1, origin);
  const metaAt = at + 4 * (head.lines + 1), pointsAt = metaAt + 2 * head.lines + (-2 * head.lines & 3);
  const first = copy(Uint32Array, buffer, at, head.lines + 1), points = copy(Int32Array, buffer, pointsAt, 3 * head.points);
  const seen = buffer.subarray(pointsAt + 12 * head.points, pointsAt + 13 * head.points), tracks = [];
  for (let l = 0; l < head.lines; l++) {
    const line = [];
    for (let i = first[l]; i < first[l + 1]; i++) line.push([points[3 * i] / 100, points[3 * i + 1] / 100, points[3 * i + 2] / 100, seen[i]]);
    tracks.push(line);
  }
  return { head, first, meta: buffer.subarray(metaAt, pointsAt), points, seen, tracks };
}

// The bed of a track of that gauge and rank in m, as viewer/rails.js draws it: its top's half-width, how far its sides go out,
// and its top and foot over the line; or null for one without.
export function bedOf(gauge, rank) {
  if (rank === STREET || rank === FRAME) return null;
  if (rank === PARK) return { half: PARK_BED[0], side: PARK_BED[1], top: PARK_BED[2], foot: -0.1 };
  return { half: BED[gauge] ?? BED[1435], side: SIDE, top: BALLAST, foot: BALLAST - 0.5 };
}

// For a corner at (east, north, height) in a seen track's bed (`rails` as readRails returns it), the height that
// keeps it under the bed, or Infinity where it isn't in one. `ranks`, if given, takes only tracks of those.
function underBeds(rails, ranks) {
  const { head, first, meta, tracks, seen } = rails;
  // each seen stretch, by the cells it reaches
  const cells = new Map();
  for (let l = 0; l < head.lines; l++) {
    const rank = meta[2 * l + 1];
    if (rank === FRAME || (ranks && !ranks.includes(rank))) continue;
    const street = rank === STREET, half = bedOf(head.gauges[meta[2 * l]], rank)?.half;
    for (let i = first[l]; i + 1 < first[l + 1]; i++) {
      if (!seen[i]) continue;
      const a = tracks[l][i - first[l]], b = tracks[l][i + 1 - first[l]], reach = street ? STREET_REACH : half + SIDE;
      const stretch = { a, b, reach, over: rank === PARK ? PARK_OVER : OVER, up: street ? 0 : BALLAST - UNDER };
      for (let x = Math.floor((Math.min(a[0], b[0]) - reach) / CELL); x <= Math.floor((Math.max(a[0], b[0]) + reach) / CELL); x++) {
        for (let y = Math.floor((Math.min(a[1], b[1]) - reach) / CELL); y <= Math.floor((Math.max(a[1], b[1]) + reach) / CELL); y++) {
          const k = `${x},${y}`;
          if (!cells.has(k)) cells.set(k, []);
          cells.get(k).push(stretch);
        }
      }
    }
  }
  return (e, n, h) => {
    let top = Infinity;
    for (const { a, b, reach, over, up } of cells.get(`${Math.floor(e / CELL)},${Math.floor(n / CELL)}`) ?? []) {
      const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.min(1, Math.max(0, ((e - a[0]) * dx + (n - a[1]) * dy) / len2)) : 0;
      const off = Math.hypot(e - a[0] - dx * t, n - a[1] - dy * t);
      if (off > reach) continue;
      const line = a[2] + (b[2] - a[2]) * t;
      if (h > line + over) continue;
      top = Math.min(top, line + up);
    }
    return top;
  };
}

// Lower the ground's corners (as build.mjs reads its squares, in place) that stand in a seen track's
// bed; returns how many.
export function bedsOverGround(grounds, rails) {
  const under = underBeds(rails);
  let lowered = 0;
  for (const g of grounds) {
    const { raw } = g;
    for (let c = 0; c < raw.length / 3; c++) {
      const h = raw[3 * c + 2] / 1000, top = under(g.e0 + raw[3 * c] / 1000, g.n0 + raw[3 * c + 1] / 1000, h);
      if (h > top) { raw[3 * c + 2] = Math.round(top * 1000); lowered++; }
    }
  }
  return lowered;
}

// The same for the decks a funicular runs on (structures as buildings.mjs reads them, x east, y up, z south),
// which the scan has as high as what lies on them.
export function bedsOverDecks(structures, rails) {
  const under = underBeds(rails, [HILL]);
  let lowered = 0;
  for (const { position } of structures) {
    for (let c = 0; c < position.length; c += 3) {
      const top = under(position[c], -position[c + 2], position[c + 1]);
      if (position[c + 1] > top) { position[c + 1] = top; lowered++; }
    }
  }
  return lowered;
}
