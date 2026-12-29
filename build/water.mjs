// The city's water for build.mjs: the cadastral survey's rivers, ponds and basins taken out of the
// ground and drawn as a surface of their own, flat across, at the height the terrain model gives the
// water, with a bed under it.
//
// The terrain model (swissALTI3D) has the water's surface where the survey has water: its corners
// inside a body of water lie at one height across it, falling only along the river, while those on
// its edge are the banks' and up to a metre higher. So each corner of
// the water takes the height of the nearest corner inside water of the same kind, and never more
// than its own on the edge. Under it lies a bed, with walls down to it from the banks, one depth
// for each kind of water (`BODY`): no open data gives the beds, so these are estimates, as is how
// clear each kind of water is. The viewer draws all water as if 1.5 m deep; the bed hardly shows.
//
// The water flows the way swissTLM3D's line of its watercourse runs (tiles/water/lines.json,
// drawn downstream): each corner of flowing water takes the direction of the nearest line (see `AARE_HALF`), and a
// speed from the Aare's mean discharge at Bern, Schönau (FOEN station 2135, 122 m³/s over
// 1935-2025) over its cross-section, the survey's width times the mean depth (some 1.6 m/s);
// slower towards the banks. The viewer scales it with the month's mean discharge.
//
// Where the water falls, over a weir, a dam, a waterfall or a drop (see `DROP_MIN` below), its
// surface follows the fall's profile across a line, the same along all of it, and it is white from
// the crest and below the foot, fading: the triangles are cut along the lines where the profile
// bends and where the white water starts, so that both run straight along the fall, whatever the
// triangles. Between the falls the water is flat across: the terrain model's water carries the
// banks' heights in places (a quay's strip, finely triangulated) and bumps of a few decimetres, so
// each corner of flowing water but a fall's takes its pool's level at its place along its
// watercourse's line: the median by area of the levels over LEVEL_BIN m of the line, between the
// bins' middles, a pool being the water between falls.
import { readFileSync } from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';

export const WATER_KINDS = ['Gewaesser_fliessendes', 'Gewaesser_stehendes', 'Wasserbecken'];
const AARE = 'CH0000370000';   // the Aare's number in the waters' register (gwl_nr)
const Q_MEAN = 122;            // m³/s, the Aare at Bern, Schönau, mean 1935-2025 (hydrodaten.admin.ch)
// By kind (and the Aare apart): the bed's depth in m (estimated), the speed of a stream other than
// the Aare in m/s (guessed), the colour light keeps going through it and the distance over which
// it keeps that colour's share (sRGB, m; three.js's attenuationColor and attenuationDistance), and
// the bed's colour (sRGB).
// All flowing water looks the same: a tributary's line runs on to the middle of the Aare, so a colour of its
// own would show as wedges there. Green-blue with glacial silt, and opaque, as the shadows on the bed would
// show through.
const FLOWING = { attenuation: '#2f726a', distance: 0.3, bed: '#8a8576' };   // the bed: stones
const BODY = {
  aare: { depth: 1.5, ...FLOWING },
  stream: { depth: 0.3, speed: 0.5, ...FLOWING },
  Gewaesser_stehendes: { depth: 1, attenuation: '#4f6f3f', distance: 0.8, bed: '#5f5a48' },
  Wasserbecken: { depth: 1.5, attenuation: '#8fd0e0', distance: 12, bed: '#a9c9d2' },
};
// each kind's bed, where the ground's own grid is it (land.mjs)
export const BEDS = Object.fromEntries(WATER_KINDS.map((kind) => [kind, (BODY[kind] ?? BODY.stream).bed]));
// The falls: OpenStreetMap's weirs drawn as lines (weirs.json), each along its crest, and its weirs
// and waterfalls drawn as points and the FOEN's drops (ecomorphology.json), each a line across its
// watercourse, square to its nearest line, as wide as the reach's bed (or DROP_WIDTH m where no
// reach within DROP_REACH m has one) and DROP_MARGIN m beyond each bank; a point within SAME m of
// a fall's line is that fall (the FOEN's height kept). The water's level never comes from across a
// fall's line, so that it steps there. Each fall's profile is the terrain model's: the median
// level of the corners inside flowing water at each PROFILE m across the line, within FALL_R m of
// it and along it, made to fall only, from the median level of the pool above (FALL_R / 2 to
// FALL_R m up) to that of the pool below (as far down); its crest where it has fallen by EDGE[0] of
// its height (the pool above wanders by a decimetre or two towards it), its foot where it has all
// but EDGE[1]. A point's is a step as wide as it is high (STEP m at least), its height the data's
// or else the fall between the levels within NEAR_STEP m above and below it (and as wide as those
// levels fall, where that is more): the terrain model doesn't show a stream's drops, and the
// stream falls steeply between them. A fall lower than
// DROP_MIN m is left out (a riffle, no white water). The water is
// white from the crest down, below the foot fading over JUMP times the depth below (a hydraulic
// jump's length, some six times the depth after it), or the height where that is less; on a fall
// it runs at FALL_SPEED m/s down it. A corner belongs to a fall within END m beyond the ends of its
// line, from UP m above its crest to FAR fall's lengths below its foot, where no white water is
// left (exp(-8): 0.03%).
const DROP_MIN = 0.2, DROP_WIDTH = 4, DROP_MARGIN = 3, DROP_REACH = 30, SAME = 15;
const FALL_R = 30, NEAR_STEP = 6, PROFILE = 1, EDGE = [0.2, 0.05], STEP = 0.5, JUMP = 6, FALL_SPEED = 3, END = 5, UP = 60, FAR = 8;
const LEVEL_BIN = 25;   // m along a watercourse's line over which the pool's level is a median
const SIDES = 100;      // m from a fall's line within which the pools above and below it are told apart
const NEAR = 30;    // m: how far a corner looks for one inside water to take its height from
const LINE = 80;    // m: how far a corner of flowing water looks for its watercourse's line
const AARE_HALF = 25;   // m, half the Aare's mean width, taken off the distance to its line, so that its water
                        // doesn't follow a tributary's line that ends in it
const CELL = 25;    // m: the spatial hash's cells
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// a map of points in cells of CELL m, for those within a distance
class Cells {
  constructor() { this.cells = new Map(); }
  add(e, n, item) {
    const key = `${Math.floor(e / CELL)},${Math.floor(n / CELL)}`;
    if (!this.cells.has(key)) this.cells.set(key, []);
    this.cells.get(key).push(item);
  }
  *near(e, n, r) {
    const k = Math.ceil(r / CELL), ce = Math.floor(e / CELL), cn = Math.floor(n / CELL);
    for (let i = ce - k; i <= ce + k; i++) for (let j = cn - k; j <= cn + k; j++) yield* this.cells.get(`${i},${j}`) ?? [];
  }
}

// whether the segments p-q and a-b cross
const crosses = (p, q, a, b) => {
  const side = (u, v, w) => Math.sign((v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]));
  return side(p, q, a) * side(p, q, b) < 0 && side(a, b, p) * side(a, b, q) < 0;
};

const segmentDistance = (e, n, a, b) => {
  const de = b[0] - a[0], dn = b[1] - a[1], len2 = de * de + dn * dn || 1;
  const s = Math.max(0, Math.min(1, ((e - a[0]) * de + (n - a[1]) * dn) / len2));
  return Math.hypot(e - a[0] - s * de, n - a[1] - s * dn);
};

// For each square of ground (ground.mjs's readGround, with `raw`, `tris`, `cover`, `e0`, `n0`):
// `g.water`, by corner of the file, its level, bed depth, flow (east, north in m/s), body and fall; and
// `g.waterEdges`, the edges that only one triangle of water has, by key.
export function prepareWater(squares, kinds, linesPath, ecologyPath, weirsPath) {
  const kindOf = new Map(WATER_KINDS.map((k) => [kinds.indexOf(k), k]));
  const lines = Object.values(linesPath ? JSON.parse(readFileSync(linesPath, 'utf8')) : {})
    .map((l) => ({ aare: l.gwl === AARE, line: l.line.map(([e, n]) => [e / 10, n / 10]) }));
  const ecology = ecologyPath ? JSON.parse(readFileSync(ecologyPath, 'utf8')) : { reaches: {}, drops: {} };
  const weirs = weirsPath ? JSON.parse(readFileSync(weirsPath, 'utf8')) : {};
  const segments = new Cells();
  lines.forEach((l, number) => {
    let start = 0;
    for (let i = 1; i < l.line.length; i++) {
      const a = l.line[i - 1], b = l.line[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      // in each cell along the segment, so that `near` finds it from either end; `start`, how far
      // along its line it starts
      const steps = Math.ceil(len / CELL), segment = { a, b, aare: l.aare, line: number, start };
      for (let s = 0; s <= steps; s++) segments.add(a[0] + (b[0] - a[0]) * s / steps, a[1] + (b[1] - a[1]) * s / steps, segment);
      start += len;
    }
  });
  const nearestSegment = (e, n, half = 0) => {
    let best = LINE, along = null;
    for (const s of segments.near(e, n, LINE)) {
      const away = segmentDistance(e, n, s.a, s.b), dist = away - (s.aare ? half : 0);
      if (away < LINE && dist < best) { best = dist; along = s; }
    }
    return along;
  };
  const falls = makeFalls(weirs, ecology, nearestSegment);
  const fallCells = new Cells();
  for (const f of falls) {
    for (let i = 1; i < f.line.length; i++) {
      const a = f.line[i - 1], b = f.line[i], steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (CELL / 2));
      for (let k = 0; k <= steps; k++) fallCells.add(a[0] + (b[0] - a[0]) * k / steps, a[1] + (b[1] - a[1]) * k / steps, f);
    }
  }
  const fallsNear = (e, n, r) => new Set(fallCells.near(e, n, r));
  // whether the way from one corner to another crosses a fall's line
  const acrossDrop = (c, o) => {
    for (const f of fallsNear(c.e, c.n, NEAR + CELL)) {
      for (let i = 1; i < f.line.length; i++) if (crosses([c.e, c.n], [o.e, o.n], f.line[i - 1], f.line[i])) return true;
    }
    return false;
  };
  const inside = new Cells(), edge = new Cells();
  for (const g of squares) {
    const at = (c) => [g.e0 + g.raw[3 * c] / 1000, g.n0 + g.raw[3 * c + 1] / 1000, g.raw[3 * c + 2] / 1000];
    const kind = new Int16Array(g.raw.length / 3).fill(-1), land = new Uint8Array(g.raw.length / 3);
    const count = new Map();
    for (let t = 0; t < g.cover.length; t++) {
      const k = kindOf.get(g.cover[t]);
      for (let i = 0; i < 3; i++) {
        const c = g.tris[3 * t + i];
        if (k === undefined) land[c] = 1;
        else if (kind[c] === -1) kind[c] = g.cover[t];
        else if (kind[c] !== g.cover[t]) land[c] = 1;   // between two kinds of water: an edge of both
      }
      if (k === undefined) continue;
      for (let i = 0; i < 3; i++) {
        const a = g.tris[3 * t + i], b = g.tris[3 * t + (i + 1) % 3], key = a < b ? a * 2 ** 26 + b : b * 2 ** 26 + a;
        count.set(key, (count.get(key) ?? 0) + 1);
      }
    }
    g.waterEdges = new Set([...count].filter(([, n]) => n === 1).map(([key]) => key));
    g.water = new Map();
    for (let c = 0; c < kind.length; c++) {
      if (kind[c] === -1) continue;
      const [e, n, h] = at(c), corner = { e, n, h, kind: kind[c], edge: !!land[c] };
      g.water.set(c, corner);
      (corner.edge ? edge : inside).add(e, n, corner);
    }
  }
  // which line each corner of flowing water follows, and the Aare's width: its water's area over
  // the length of its line that has water round it
  const flowing = kinds.indexOf('Gewaesser_fliessendes');
  let aareArea = 0;
  const aareSegments = new Set();
  for (const g of squares) {
    for (const corner of g.water.values()) {
      if (corner.kind !== flowing) continue;
      // the level goes by the nearest line itself (flatten): a stream falls to the Aare's up to its mouth
      corner.nearest = nearestSegment(corner.e, corner.n);
      corner.segment = nearestSegment(corner.e, corner.n, AARE_HALF);
      if (corner.segment?.aare) aareSegments.add(corner.segment);
    }
    for (let t = 0; t < g.cover.length; t++) {
      if (g.cover[t] !== flowing) continue;
      const [a, b, c] = [0, 1, 2].map((i) => g.water.get(g.tris[3 * t + i]));
      if (![a, b, c].some((x) => x.segment?.aare)) continue;
      aareArea += Math.abs((b.e - a.e) * (c.n - a.n) - (c.e - a.e) * (b.n - a.n)) / 2;
    }
  }
  const aareLength = [...aareSegments].reduce((sum, { a, b }) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
  const aareWidth = aareLength ? aareArea / aareLength : 0;
  const aareSpeed = aareWidth ? Q_MEAN / (aareWidth * BODY.aare.depth) : 0;
  for (const g of squares) {
    for (const corner of g.water.values()) {
      // the level: of the nearest corner inside water of its kind, or the lowest of its kind
      // round it where there is none (a pool or a stream too narrow to have one), never above the bank
      let best = NEAR, level = null, lowest = Infinity;
      for (const o of inside.near(corner.e, corner.n, NEAR)) {
        if (o.kind !== corner.kind) continue;
        const d = Math.hypot(o.e - corner.e, o.n - corner.n);
        if (d <= best && !acrossDrop(corner, o)) { best = d; level = o.h; }
      }
      if (level === null) {
        for (const o of edge.near(corner.e, corner.n, NEAR)) {
          if (o.kind === corner.kind && Math.hypot(o.e - corner.e, o.n - corner.n) <= NEAR && !acrossDrop(corner, o)) lowest = Math.min(lowest, o.h);
        }
        level = Math.min(lowest, corner.h) - 0.05;
      }
      corner.level = corner.edge ? Math.min(level, corner.h) : level;
      const body = corner.kind !== flowing ? BODY[kinds[corner.kind]] : corner.segment?.aare ? BODY.aare : BODY.stream;
      corner.body = body;
      corner.flow = [0, 0];
      corner.depth = body.depth;
      if (corner.kind !== flowing || !corner.segment) continue;
      // how far in from the nearest bank, as a share of a quarter of the width
      const width = body === BODY.aare ? aareWidth : 3;
      let bank = width / 4;
      if (!corner.edge) for (const o of edge.near(corner.e, corner.n, bank)) bank = Math.min(bank, Math.hypot(o.e - corner.e, o.n - corner.n));
      else bank = 0;
      // slower towards the banks, as the square root of that share
      const { a, b } = corner.segment, len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const speed = (body === BODY.aare ? aareSpeed : body.speed) * Math.sqrt(bank / (width / 4));
      corner.flow = [(b[0] - a[0]) / len * speed, (b[1] - a[1]) / len * speed];
    }
  }
  const kept = fallProfiles(squares, flowing, falls, fallsNear);
  flatten(squares, flowing, acrossDrop, kept, fallsNear);
  // only what waterParts reads: a square is a part of its tiles' keys (reuse.mjs), and the rest
  // numbers the watercourses and the falls, so that one more anywhere would make them all again
  for (const g of squares) {
    for (const [c, { e, n, h, edge: bank, level, depth, flow, body, fall }] of g.water) {
      g.water.set(c, { e, n, h, edge: bank, level, depth, flow, body, fall: fall && { f: fall.f, s: fall.s, dir: fall.dir } });
    }
  }
  return { aareWidth, aareSpeed, falls: kept.length };
}

// The falls (see `DROP_MIN`), each with its `line` of [e, n], its `height` where the data gives one
// and `aare`, whether it is on the Aare; a point's knows which way the water falls (`downstream`).
function makeFalls(weirs, ecology, nearestSegment) {
  const falls = [];
  for (const w of Object.values(weirs)) {
    if (w.line.length < 2) continue;
    const line = w.line.map(([e, n]) => [e / 10, n / 10]);
    const middle = line[Math.floor(line.length / 2)];
    falls.push({ line, height: w.height, aare: !!nearestSegment(...middle)?.aare });
  }
  const reaches = new Cells();
  for (const r of Object.values(ecology.reaches)) {
    if (!r.width) continue;
    for (const [e, n] of r.line) reaches.add(e / 10, n / 10, { e: e / 10, n: n / 10, width: r.width });
  }
  const points = [...Object.values(ecology.drops).map((d) => ({ at: d.at, height: d.height })),
    ...Object.values(weirs).filter((w) => w.line.length === 1).map((w) => ({ at: w.line[0], height: w.height }))];
  for (const d of points) {
    const [e, n] = [d.at[0] / 10, d.at[1] / 10];
    const same = falls.find((f) => f.line.some((a, i) => i > 0 && segmentDistance(e, n, f.line[i - 1], a) < SAME));
    if (same) { if (d.height && !same.height) same.height = d.height; continue; }
    if (d.height !== null && d.height < DROP_MIN) continue;
    const along = nearestSegment(e, n);
    if (!along) continue;
    let width = DROP_WIDTH, near = DROP_REACH;
    for (const r of reaches.near(e, n, DROP_REACH)) {
      const dist = Math.hypot(r.e - e, r.n - n);
      if (dist < near) { near = dist; width = r.width; }
    }
    const de = along.b[0] - along.a[0], dn = along.b[1] - along.a[1], len = Math.hypot(de, dn) || 1, half = width / 2 + DROP_MARGIN;
    // from the right bank to the left, looking downstream, so that its right side is downstream
    falls.push({ line: [[e + dn / len * half, n - de / len * half], [e - dn / len * half, n + de / len * half]],
      height: d.height, aare: along.aare, downstream: true });
  }
  return falls;
}

// Where a point lies from a fall: `s`, m across its line, positive on the side the water falls to
// (with f.sign), `dir`, that way as [e, n], and `dist`, m from the line; null beyond `end` m past
// the line's ends.
function across(f, e, n, end = END) {
  let best = Infinity, out = null;
  for (let i = 1; i < f.line.length; i++) {
    const a = f.line[i - 1], b = f.line[i], de = b[0] - a[0], dn = b[1] - a[1], len = Math.hypot(de, dn) || 1;
    const t = ((e - a[0]) * de + (n - a[1]) * dn) / (len * len), tc = Math.max(0, Math.min(1, t));
    const dist = Math.hypot(e - a[0] - tc * de, n - a[1] - tc * dn);
    if (dist >= best) continue;
    best = dist;
    const past = (i === 1 && t < 0 ? -t : i === f.line.length - 1 && t > 1 ? t - 1 : 0) * len;
    const sign = f.sign ?? 1;
    out = past > end ? null : { s: sign * ((e - a[0]) * dn - (n - a[1]) * de) / len, dir: [sign * dn / len, -sign * de / len], dist };
  }
  return out;
}

// Each fall's profile (see `DROP_MIN`), of those there are (returned): `above` and `below`, the pools' levels, `crest` and `foot`,
// m across its line, `levels`, the level every PROFILE m from crest to foot, and `length`, how far
// below the foot the white water fades by e. Then each corner of flowing water's fall (`fall`, with
// `s` and `dir` from `across`), and on a fall from crest to foot, its level (its flow there is
// waterParts's, once the edges are cut, as each point's is mixed with the river's).
function fallProfiles(squares, flowing, falls, fallsNear) {
  const median = (v) => { v.sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
  const samples = new Map(falls.map((f) => [f, []]));
  for (const g of squares) {
    for (const c of g.water.values()) {
      if (c.kind !== flowing) continue;
      for (const f of fallsNear(c.e, c.n, FALL_R + CELL)) {
        // a line's from the corners inside the water (those on its edge have the banks' strips),
        // a stream's from all (a narrow one has none inside)
        if (c.edge && !f.downstream) continue;
        const at = across(f, c.e, c.n);
        if (at && Math.abs(at.s) <= FALL_R) samples.get(f).push([at.s, c.level]);
      }
    }
  }
  const kept = [];
  for (const f of falls) {
    const v = samples.get(f);
    const pool = (lo, hi) => median(v.filter(([s]) => s >= lo && s <= hi).map(([, l]) => l));
    let crest, foot, above, below, height;
    if (f.downstream) {
      // a point: a step, at its height where the data gives one, between the levels just above and
      // below it (a stream falls steeply between its drops, too)
      above = pool(-NEAR_STEP, 0); below = pool(0, NEAR_STEP);
      if (above === null || below === null) continue;
      below = Math.min(below, above);
      height = f.height ?? above - below;
      if (height < DROP_MIN) continue;
      const w = Math.max(STEP, height, above - below);
      crest = -w / 2; foot = w / 2;
      f.levels = [above, below];
    } else {
      above = pool(-FALL_R, -FALL_R / 2); below = pool(FALL_R / 2, FALL_R);
      if (above === null || below === null) continue;
      // which way it falls, by the levels
      if (above < below) {
        [above, below] = [below, above];
        f.sign = -1;
        for (const x of v) x[0] = -x[0];
      }
      height = above - below;
      if (height < DROP_MIN) continue;
      // the median every PROFILE m, falling only, from above to below
      const bins = new Map();
      for (const [s, l] of v) {
        const k = Math.round(s / PROFILE);
        if (!bins.has(k)) bins.set(k, []);
        bins.get(k).push(l);
      }
      const profile = [];
      let level = above;
      for (let k = Math.round(-FALL_R / PROFILE); k <= Math.round(FALL_R / PROFILE); k++) {
        const m = bins.has(k) ? median(bins.get(k)) : level;
        level = Math.max(below, Math.min(level, m));
        profile.push([k * PROFILE, level]);
      }
      // (its end where the water dips there already, or stays high)
      crest = profile.findLast(([, l]) => l >= above - height * EDGE[0])?.[0] ?? -FALL_R;
      foot = Math.max(crest + PROFILE, profile.find(([, l]) => l <= below + height * EDGE[1])?.[0] ?? FALL_R);
      f.levels = profile.filter(([s]) => s >= crest && s <= foot).map(([, l]) => l);
    }
    Object.assign(f, { above, below, crest, foot, height, length: JUMP * Math.min(height, f.aare ? BODY.aare.depth : BODY.stream.depth) });
    kept.push(f);
  }
  const keptSet = new Set(kept);
  // a corner's fall: the one whose white water it is in, else the nearest one below it
  const fallOf = (e, n) => {
    let best = Infinity, out = null;
    for (const f of fallsNear(e, n, UP + CELL)) {
      if (!keptSet.has(f)) continue;
      const at = across(f, e, n);
      if (!at || at.s < f.crest - UP || at.s > f.foot + FAR * f.length) continue;
      const score = at.s < f.crest ? 1e6 + f.crest - at.s : Math.max(0, at.s - f.foot);
      if (score < best) { best = score; out = { f, ...at }; }
    }
    return out;
  };
  for (const g of squares) {
    for (const c of g.water.values()) {
      if (c.kind !== flowing) continue;
      c.fall = fallOf(c.e, c.n);
      if (!c.fall || c.fall.s < c.fall.f.crest || c.fall.s > c.fall.f.foot) continue;
      c.onFall = true;
      c.level = fallLevel(c.fall.f, c.fall.s);
    }
  }
  return kept;
}

// A fall's level `s` m across it, from its crest to its foot.
function fallLevel(f, s) {
  const x = (s - f.crest) / (f.foot - f.crest) * (f.levels.length - 1), i = Math.min(f.levels.length - 2, Math.floor(x));
  return f.levels[i] + (f.levels[i + 1] - f.levels[i]) * (x - i);
}

// The flow there: the river's (`flow`) at the crest and the foot, down the fall (`dir`) half way.
function fallFlow(f, s, flow, dir) {
  const k = Math.sin(Math.PI * Math.min(1, Math.max(0, (s - f.crest) / (f.foot - f.crest))));
  return [flow[0] * (1 - k) + dir[0] * FALL_SPEED * k, flow[1] * (1 - k) + dir[1] * FALL_SPEED * k];
}

// The flowing water flat across between its falls (see the top): its pools, as the corners joined by
// the edges of triangles of flowing water that don't cross a fall (and those at the same place in
// two squares), and within SIDES m of a fall, the water above it apart from that below: by the side
// of its line, and past its ends, where the water may get round, by the level, half way down (and
// the water there that is on its way down, by more than EDGE[0] of the fall from either pool,
// keeps its own level: a fall the line doesn't reach, such as a weir's gates at its end). In each,
// the median level by area every LEVEL_BIN m along each watercourse's line, and each corner's
// level between the bins' middles at its place along its line.
function flatten(squares, flowing, acrossDrop, falls, fallsNear) {
  const number = new Map(falls.map((f, i) => [f, i]));
  // which side of each fall near it a corner is on, or null where it keeps its level
  const sides = (c) => {
    let out = '';
    for (const f of [...fallsNear(c.e, c.n, SIDES + CELL)].filter((f) => number.has(f)).sort((a, b) => number.get(a) - number.get(b))) {
      const at = across(f, c.e, c.n, Infinity);
      if (at.dist > SIDES) continue;
      const inLine = across(f, c.e, c.n) !== null, margin = EDGE[0] * (f.above - f.below);
      if (!inLine && c.level < f.above - margin && c.level > f.below + margin) return null;
      out += `${number.get(f)}${(inLine ? at.s < f.crest : c.level > (f.above + f.below) / 2) ? 'u' : 'd'}`;
    }
    return out;
  };
  const parent = new Map();
  const find = (c) => { while (parent.get(c) !== c) { parent.set(c, parent.get(parent.get(c))); c = parent.get(c); } return c; };
  const join = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const at = new Map();
  for (const g of squares) {
    for (const c of g.water.values()) {
      if (c.kind !== flowing || c.onFall) continue;
      c.side = sides(c);
      if (c.side === null) continue;
      parent.set(c, c);
      // the same corner in the square next to it
      const key = `${Math.round(c.e * 100)},${Math.round(c.n * 100)}`;
      if (at.has(key)) join(c, at.get(key));
      else at.set(key, c);
    }
  }
  // each corner's share of the area round it, a third of each of its triangles'
  const area = new Map();
  for (const g of squares) {
    for (let t = 0; t < g.cover.length; t++) {
      if (g.cover[t] !== flowing) continue;
      const cs = [0, 1, 2].map((i) => g.water.get(g.tris[3 * t + i]));
      for (let i = 0; i < 3; i++) {
        const a = cs[i], b = cs[(i + 1) % 3];
        if (parent.has(a) && parent.has(b) && a.side === b.side && !acrossDrop(a, b)) join(a, b);
      }
      const [a, b, c] = cs, third = Math.abs((b.e - a.e) * (c.n - a.n) - (c.e - a.e) * (b.n - a.n)) / 6;
      for (const x of cs) area.set(x, (area.get(x) ?? 0) + third);
    }
  }
  // where each corner lies along its line, in bins
  const place = (c) => {
    const { a, b, start, line } = c.nearest, de = b[0] - a[0], dn = b[1] - a[1], len = Math.hypot(de, dn) || 1;
    const t = Math.max(0, Math.min(1, ((c.e - a[0]) * de + (c.n - a[1]) * dn) / (len * len)));
    return [line, (start + t * len) / LEVEL_BIN];
  };
  const bins = new Map();
  for (const c of parent.keys()) {
    if (!c.segment) continue;
    const [line, x] = place(c), key = `${find(c).e},${find(c).n},${line},${Math.floor(x)}`;
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push([c.level, area.get(c) ?? 0]);
  }
  const median = new Map();
  for (const [key, v] of bins) {
    v.sort((a, b) => a[0] - b[0]);
    const half = v.reduce((sum, x) => sum + x[1], 0) / 2;
    let sum = 0, k = 0;
    while (k < v.length - 1 && sum + v[k][1] < half) sum += v[k++][1];
    median.set(key, v[k][0]);
  }
  for (const c of parent.keys()) {
    if (!c.segment) continue;
    const [line, x] = place(c), u = x - 0.5, i = Math.floor(u), root = find(c);
    const m0 = median.get(`${root.e},${root.n},${line},${i}`), m1 = median.get(`${root.e},${root.n},${line},${i + 1}`);
    c.level = m0 === undefined ? m1 ?? c.level : m1 === undefined ? m0 : m0 + (m1 - m0) * (u - i);
  }
}

// The water of a square in a tile (`list`, its triangles by number): its surface, for the viewer's
// water material, and its bed with the walls up to the banks, a part of the ground; the surface
// simplified to within `error` m but for its border, then cut along each fall's lines (see the
// top), and the bed under the same triangles. glTF's axes: x east, y up, z south.
export function waterParts(g, list, error) {
  const ids = new Map(), corners = [];
  let index = new Uint32Array(3 * list.length);
  list.forEach((t, i) => {
    for (let k = 0; k < 3; k++) {
      const c = g.tris[3 * t + k];
      if (!ids.has(c)) { ids.set(c, ids.size); corners.push(c); }
      index[3 * i + k] = ids.get(c);
    }
  });
  const position = new Float32Array(3 * corners.length);
  corners.forEach((c, i) => { const w = g.water.get(c); position.set([w.e, w.level, -w.n], 3 * i); });
  if (error > 0) [index] = MeshoptSimplifier.simplify(index, position, 3, 0, error, ['ErrorAbsolute', 'LockBorder', 'Sparse']);
  // the points: the corners, and those the cuts add on edges, with `on`, the corners of the
  // simplified mesh's edge a point lies on (for the walls)
  const points = corners.map((c) => {
    const w = g.water.get(c);
    return { ...w, flow: [...w.flow], corner: c, on: null, fall: w.fall?.f, s: w.fall?.s, dir: w.fall?.dir };
  });
  const edgeOf = (a, b) => {
    if (a.corner !== null && b.corner !== null) return [a.corner, b.corner];
    if (a.on && (b.on === a.on || a.on.includes(b.corner))) return a.on;
    if (b.on && b.on.includes(a.corner)) return b.on;
    return null;
  };
  // the point where an edge crosses s = x of its fall, once for both its triangles (and the same in
  // the square next to it: from the edge's ends in the same order)
  const made = new Map();
  const between = (i, j, x) => {
    const key = `${Math.min(i, j)},${Math.max(i, j)},${x}`;
    if (made.has(key)) return made.get(key);
    let [a, b] = [points[i], points[j]];
    if (a.e > b.e || (a.e === b.e && a.n > b.n)) [a, b] = [b, a];
    const t = (x - a.s) / (b.s - a.s), mix = (p, q) => p + (q - p) * t;
    points.push({ e: mix(a.e, b.e), n: mix(a.n, b.n), h: mix(a.h, b.h), level: mix(a.level, b.level), depth: mix(a.depth, b.depth),
      flow: [mix(a.flow[0], b.flow[0]), mix(a.flow[1], b.flow[1])], body: t < 0.5 ? a.body : b.body, edge: a.edge && b.edge,
      corner: null, on: edgeOf(a, b), fall: a.fall, s: x, dir: a.dir });
    made.set(key, points.length - 1);
    return points.length - 1;
  };
  let tris = [];
  for (let t = 0; t < index.length; t += 3) tris.push([index[t], index[t + 1], index[t + 2]]);
  // where the profile bends, and the crest and foot; on coarse tiles (error >= 1 m) only crest and foot
  const falls = new Set(points.map((p) => p.fall).filter(Boolean));
  for (const f of falls) {
    const step = (f.foot - f.crest) / (f.levels.length - 1);
    const cutsAt = error >= 1 && f.levels.length > 2 ? [0, f.levels.length - 1] : Array.from({ length: f.levels.length }, (_, k) => k);
    for (const k of cutsAt) {
      const x = f.crest + k * step, out = [];
      // an edge is cut where both its ends are on the fall, either side of x: by the edge alone, so
      // that the triangles either side of it (in this square or the next) cut it alike
      const cuts = (i, j) => points[i].fall === f && points[j].fall === f && Math.sign(points[i].s - x) * Math.sign(points[j].s - x) < 0;
      for (const tri of tris) {
        const cut = [0, 1, 2].map((k) => cuts(tri[k], tri[(k + 1) % 3]));
        const n = cut.filter(Boolean).length;
        if (!n) { out.push(tri); continue; }
        if (n === 1) {
          // across the cut edge from the corner opposite it (on the line, or off the fall)
          const k = cut.indexOf(true), [a, b, c] = [0, 1, 2].map((i) => tri[(k + i) % 3]), m = between(a, b, x);
          out.push([a, m, c], [m, b, c]);
        } else {
          // the corner the two cut edges share is alone on its side
          const k = cut.indexOf(false), [b, c, a] = [0, 1, 2].map((i) => tri[(k + i) % 3]);
          const m = between(a, b, x), o = between(a, c, x);
          out.push([a, m, o], [m, b, c], [m, c, o]);
        }
      }
      tris = out;
    }
  }
  // on a fall, its level and flow; the white water (the viewer's `_water.y`): above a crest FAR,
  // from crest to foot -1 to 0, below it how many fall's lengths below; and a crest's points twice,
  // FAR for the triangles above it, so that it starts at the crest
  const whiteOf = (p) => {
    const f = p.fall;
    if (!f || p.s < f.crest) return FAR;
    if (p.s <= f.foot) return -1 + (p.s - f.crest) / (f.foot - f.crest);
    return Math.min(FAR, (p.s - f.foot) / f.length);
  };
  for (const p of points) {
    if (!p.fall || p.s < p.fall.crest || p.s > p.fall.foot) continue;
    p.level = fallLevel(p.fall, p.s);
    p.flow = fallFlow(p.fall, p.s, p.flow, p.dir);
  }
  const out = new Map(), used = [];
  const id = (i, above) => {
    const p = points[i], key = above && p.fall && Math.abs(p.s - p.fall.crest) < 1e-6 ? -1 - i : i;
    if (!out.has(key)) { out.set(key, used.length); used.push([p, key < 0 ? FAR : whiteOf(p)]); }
    return out.get(key);
  };
  const surface = { position: [], normal: [], colour: [], water: [], index: [] };
  const bed = { position: [], normal: [], colour: [], index: [] };
  for (const tri of tris) {
    const ps = tri.map((i) => points[i]), f = ps[0].fall;
    const above = f && ps.every((p) => p.fall === f && p.s <= f.crest + 1e-6);
    for (const i of tri) { const v = id(i, above); surface.index.push(v); bed.index.push(v); }
  }
  for (const [w, white] of used) {
    surface.position.push(w.e, w.level, -w.n);
    surface.normal.push(0, 1, 0);
    surface.colour.push(...rgb(w.body.attenuation), Math.round(Math.min(1, w.body.distance / 20) * 255));
    surface.water.push(w.flow[0], white, -w.flow[1]);
    bed.position.push(w.e, w.level - w.depth, -w.n);
    bed.normal.push(0, 1, 0);
    // alpha 0 marks the bed (the walls have 255); the viewer draws both in their plain colour (city.js)
    bed.colour.push(...rgb(w.body.bed), 0);
  }
  // the walls: under each edge of the survey's water that only one triangle of water has, between
  // two corners on the bank (not along the square's edge through the water, where the water's
  // flat level may lie below the terrain model's), from the bank down to the bed, facing the water
  for (const tri of tris) {
    for (let k = 0; k < 3; k++) {
      const wa = points[tri[k]], wb = points[tri[(k + 1) % 3]], wc = points[tri[(k + 2) % 3]], on = edgeOf(wa, wb);
      if (!on || !wa.edge || !wb.edge) continue;
      const [a, b] = on, key = a < b ? a * 2 ** 26 + b : b * 2 ** 26 + a;
      if (!g.waterEdges.has(key)) continue;
      // the triangles run counter-clockwise seen from above, so the water lies left of a -> b
      // but check against the third corner rather than trust it
      const de = wb.e - wa.e, dn = wb.n - wa.n, len = Math.hypot(de, dn) || 1;
      const side = (wc.e - wa.e) * -dn + (wc.n - wa.n) * de >= 0 ? 1 : -1;
      const inward = [-side * dn / len, 0, -side * de / len];   // towards the water, in glTF's axes (z south)
      const base = bed.position.length / 3;
      for (const [w, y] of [[wa, wa.h], [wb, wb.h], [wb, wb.level - wb.depth], [wa, wa.level - wa.depth]]) {
        bed.position.push(w.e, y, -w.n);
        bed.normal.push(...inward);
        bed.colour.push(...rgb(w.body.bed), 255);
      }
      // a top, b top, b bottom faces left of a -> b
      if (side > 0) bed.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
      else bed.index.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
  }
  return {
    surface: { position: new Float32Array(surface.position), normal: new Float32Array(surface.normal),
      colour: new Uint8Array(surface.colour), water: new Float32Array(surface.water), index: new Uint32Array(surface.index) },
    bed: { position: new Float32Array(bed.position), normal: new Float32Array(bed.normal),
      colour: new Uint8Array(bed.colour), index: new Uint32Array(bed.index) },
  };
}
