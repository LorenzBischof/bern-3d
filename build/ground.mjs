// The ground for build.mjs: a square read from its file, its colours, normals and crossings, and the
// part of it in a tile, simplified, with a skirt.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MeshoptSimplifier } from 'meshoptimizer';
import { ORIGIN, cornerOf } from './grid.mjs';
import { WATER_KINDS } from './water.mjs';

// The colour of each kind of cover (the survey's, as KINDS in source/swissground.py and the
// index's `kinds`), as sRGB: the aerial photo's (source/cover_colours.py, the median of each
// kind's lit pixels over Bern, as the roofs take theirs), but where a kind has too few pixels to
// tell (marked "by hand") or isn't in the survey.
export const COVER = {
  '': '#63754e',   // the land round the city, without a survey: as meadows
  Gebaeude: '#908f8a',   // under a building, seen where swissBUILDINGS3D has none: paved
  Strasse_Weg: '#959593', Flugplatz: '#959593', Trottoir: '#969692', Verkehrsinsel: '#999897',
  Randstein: '#aeaeaa', Treppe: '#a19f99', Stufenkante: '#74726d',   // by hand: kerbs and steps a little lighter, edges darker
  Fussgaengerstreifen: '#e8c23a',   // by hand: the photo's paint (#cdc999, the median of its lit pixels) reads as white
  Markierung_weiss: '#ecebe6', Markierung_blau: '#3c6fc0', Markierung_gelb: '#e8c23a', Markierung_rot: '#b6544e',   // by hand: the paint's colours (SSV art. 79, RAL 3020)
  Bahn: '#817f7b', uebrige_befestigte: '#908f8a',
  Gartenanlage: '#6a7655', uebrige_humusierte: '#6e7959', Acker_Wiese_Weide: '#63754e',
  Reben: '#6a7655', uebrige_Intensivkultur: '#6a7655', Hoch_Flachmoor: '#6e7959', Schilfguertel: '#8c8572',   // by hand: as gardens
  geschlossener_Wald: '#646a50', uebrige_bestockte: '#647250',
  Wasserbecken: '#96a2a9', Gewaesser_stehendes: '#5a6351', Gewaesser_fliessendes: '#5c6650',
  Fels: '#9a968c', Gletscher_Firn: '#eef0f2', Geroell_Sand: '#acaea8', Abbau_Deponie: '#9c9584',   // by hand
  uebrige_vegetationslose: '#9c9584',   // by hand
};
export const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// The square (east and north in km) of a square of ground.
const squareOf = (g) => [Math.round((g.e0 + ORIGIN[0]) / 1000), Math.round((g.n0 + ORIGIN[1]) / 1000)];

// Reads the zebra crossings and the other street markings of a square of ground and of those round
// it, which reach into it, each with its outlines ([[outline, holes...], ...]; a crossing's are its
// stripes).
export function paintedAreas(tilesDir) {
  const files = new Map();
  const of = (name) => {
    if (!files.has(name)) {
      const [crossings, markings] = ['crossings', 'markings'].map((layer) => {
        const path = join(tilesDir, layer, `${name}.json`);
        return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
      });
      files.set(name, { crossings: crossings.map((c) => ({ label: `crossing ${c.osm}`, outlines: c.stripes })),
        markings: markings.map((m, i) => ({ label: `${m.kind} marking ${i} of ${name}`, outlines: [m.polygon] })) });
    }
    return files.get(name);
  };
  return (g) => {
    const [e, n] = squareOf(g), round = [-1, 0, 1].flatMap((de) => [-1, 0, 1].map((dn) => of(`${e + de}-${n + dn}`)));
    return { crossings: round.flatMap((s) => s.crossings), markings: round.flatMap((s) => s.markings) };
  };
}

// The ground paints the zebra crossings and the other street markings into its triangles
// (source/swissground.py), their outlines as edges. Where they are not edges of the ground (the TIN
// dropped them, or they were made again and the ground wasn't), the paint falls on whatever
// triangles are there: solid patches of odd shapes, or none. So the build stops at a crossing or a
// marking more than CROSSING_OFF of whose corners in a square aren't corners of its ground, within
// CROSSING_MATCH (both are on a 1 cm grid). `read` is paintedAreas's.
const CROSSING_MATCH = 0.02, CROSSING_OFF = 0.5;
export function checkCrossings(read, grounds) {
  const lacking = [];
  for (const g of grounds) {
    const [e, n] = squareOf(g), corners = new Set();
    for (let c = 0; c < g.raw.length; c += 3) corners.add(`${Math.round(g.raw[c] / 1000 / CROSSING_MATCH)},${Math.round(g.raw[c + 1] / 1000 / CROSSING_MATCH)}`);
    const found = (x, y) => {
      const i = Math.round(x / CROSSING_MATCH), j = Math.round(y / CROSSING_MATCH);
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) if (corners.has(`${i + di},${j + dj}`)) return true;
      return false;
    };
    // but for their corners near the square's edge, where the ground cuts them
    const { crossings, markings } = read(g);
    for (const { label, outlines } of [...crossings, ...markings]) {
      let all = 0, off = 0;
      for (const [x, y] of outlines.flat(2)) {
        const u = x - e * 1000, v = y - n * 1000;
        if (u < 0.5 || u > 999.5 || v < 0.5 || v > 999.5) continue;
        all++;
        if (!found(u, v)) off++;
      }
      if (all && off > CROSSING_OFF * all) lacking.push(`${label} in ${e}-${n}`);
    }
  }
  if (lacking.length) {
    throw new Error(`the outlines of ${lacking.length} crossings and markings aren't edges of the ground (${lacking.slice(0, 5).join(', ')}`
      + `${lacking.length > 5 ? ', …' : ''}): make the ground of those squares again (source/swissground.py E-N E-N) after `
      + "the crossings and markings; if they still aren't, the TIN dropped their outlines (source/ground_tin.py)");
  }
}

// A square of ground from its file: corners in mm from (e0, n0), triangles and cover kind.
export function readGround(path, name) {
  const [e0, n0] = cornerOf(name);
  const buf = readFileSync(path), view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.subarray(0, 4).toString() !== 'CGND' || view.getUint32(4, true) !== 1) throw new Error(`${path}: not a ground file of version 1`);
  const nv = view.getUint32(8, true), nt = view.getUint32(12, true);
  const raw = new Int32Array(buf.buffer.slice(buf.byteOffset + 16, buf.byteOffset + 16 + 12 * nv));
  const tris = new Uint32Array(buf.buffer.slice(buf.byteOffset + 16 + 12 * nv, buf.byteOffset + 16 + 12 * nv + 12 * nt));
  const cover = buf.subarray(16 + 12 * nv + 12 * nt, 16 + 12 * nv + 12 * nt + nt);
  return { raw, tris, cover, e0, n0 };
}

// The zebra crossings' stripes as the viewer's shader paints them (viewer/city.js), so that a crossing
// fades evenly into its mean colour from afar, as a texture's smaller mipmap levels do, the same in
// every square, rather than break into dots as triangles of paint do once a pixel is wider than a
// stripe. The triangles of a crossing, those of paint within one of its stripes and those of road
// within the gap between two (to TOLERANCE), carry the road's colour and, in the colour's alpha,
// where they are in the stripes' rhythm: 0 at a stripe's start, 0.5 at its end, 1 at the next one's
// start, linear in between (`PAINT_ALPHA`: 1 to 253; 255 is the rest of the ground, 0 a water's
// bed). What of a stripe lies in no such triangle (a square's edge cuts it) stays painted.
export const PAINTED = 'Fussgaengerstreifen';
const PAINT_ALPHA = [1, 253], UNDER = new Set(['Strasse_Weg', 'uebrige_befestigte']);
function crossingPhases(g, kinds, crossings) {
  const { raw, tris, cover } = g, nt = tris.length / 3, TOLERANCE = 0.03, CELL = 10;
  const e = g.e0 + ORIGIN[0], n = g.n0 + ORIGIN[1];
  // each crossing in the square's metres: the line across its stripes (`across`) and along them, and
  // each stripe's span across [start, end] and along [from, to], in the order across; by cells of CELL m
  const cells = new Map();
  crossings.forEach(({ outlines: stripes }) => {
    // along the stripes: their longest edge (a stripe cut by a kerb has short ones of every direction)
    let along = [0, 0], len = 0;
    for (const [ring] of stripes) {
      for (let k = 0; k < ring.length; k++) {
        const [ax, ay] = ring[k], [bx, by] = ring[(k + 1) % ring.length], l = Math.hypot(bx - ax, by - ay);
        if (l > len) { len = l; along = [(bx - ax) / l, (by - ay) / l]; }
      }
    }
    const across = [-along[1], along[0]], box = [Infinity, Infinity, -Infinity, -Infinity];
    const spans = stripes.map(([r]) => {
      const pts = r.map(([x, y]) => [x - e, y - n]);
      for (const [x, y] of pts) { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); }
      const p = pts.map(([x, y]) => x * across[0] + y * across[1]), q = pts.map(([x, y]) => x * along[0] + y * along[1]);
      return [Math.min(...p), Math.max(...p), Math.min(...q), Math.max(...q)];
    }).sort((a, b) => a[0] - b[0]);
    const crossing = { across, along, spans };
    for (let i = Math.floor(box[0] / CELL); i <= Math.floor(box[2] / CELL); i++) {
      for (let j = Math.floor(box[1] / CELL); j <= Math.floor(box[3] / CELL); j++) {
        if (!cells.has(`${i},${j}`)) cells.set(`${i},${j}`, []);
        cells.get(`${i},${j}`).push(crossing);
      }
    }
  });
  const painted = kinds.indexOf(PAINTED), under = new Set([...UNDER].map((k) => kinds.indexOf(k)));
  const phase = new Float32Array(3 * nt).fill(NaN);
  const within = (v, lo, hi) => v.every((x) => x >= lo - TOLERANCE && x <= hi + TOLERANCE);
  for (let t = 0; t < nt; t++) {
    const paint = cover[t] === painted;
    if (!paint && !under.has(cover[t])) continue;
    const xy = [0, 1, 2].map((k) => [raw[3 * tris[3 * t + k]] / 1000, raw[3 * tris[3 * t + k] + 1] / 1000]);
    const mx = (xy[0][0] + xy[1][0] + xy[2][0]) / 3, my = (xy[0][1] + xy[1][1] + xy[2][1]) / 3;
    find: for (const { across, along, spans } of cells.get(`${Math.floor(mx / CELL)},${Math.floor(my / CELL)}`) ?? []) {
      const p = xy.map(([x, y]) => x * across[0] + y * across[1]), q = xy.map(([x, y]) => x * along[0] + y * along[1]);
      for (let k = 0; k < spans.length; k++) {
        // a stripe from its start to its end (0 to 0.5), or the road from its end to the next one's start (0.5 to 1)
        const next = spans[k + 1];
        const [from, to, s0, qlo, qhi] = paint ? [spans[k][0], spans[k][1], 0, spans[k][2], spans[k][3]]
          : next ? [spans[k][1], next[0], 0.5, Math.max(spans[k][2], next[2]), Math.min(spans[k][3], next[3])] : [];
        if (from === undefined || to - from < 0.05 || !within(p, from, to) || !within(q, qlo, qhi)) continue;
        for (let i = 0; i < 3; i++) phase[3 * t + i] = s0 + 0.5 * Math.min(1, Math.max(0, (p[i] - from) / (to - from)));
        break find;
      }
    }
  }
  return phase;
}

// A square of ground as the GPU takes it: a corner for each corner of the file and cover it is a
// corner of (x east, y up, z south in m from ORIGIN), its normal (the triangles round the corner,
// weighted by their area, across colours but not across a kerb's edge or a bridge abutment seam)
// and colour (sRGB), and the triangles; with the middle of each triangle, for the leaf it goes in.
export function finishGround(g, kinds, crossings) {
  const { raw, tris, cover, e0, n0, underDeck } = g;
  const phase = crossingPhases(g, kinds, crossings), road = rgb(COVER.Strasse_Weg);
  const nv = raw.length / 3, nt = tris.length / 3;
  const kerb = kinds.indexOf('Randstein');
  const at = (c) => [e0 + raw[3 * c] / 1000, raw[3 * c + 2] / 1000, -(n0 + raw[3 * c + 1] / 1000)];
  const sideOf = (t) => (cover[t] === kerb ? 1 : underDeck?.[t] ? 2 : 0);
  // normals by corner, kerbs and under-bridge slopes apart
  const normals = new Float64Array(9 * nv);
  for (let t = 0; t < nt; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => at(tris[3 * t + k]));
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const side = 3 * sideOf(t);
    for (let k = 0; k < 3; k++) for (let i = 0; i < 3; i++) normals[9 * tris[3 * t + k] + side + i] += nrm[i];
  }
  const ids = new Map(), position = [], normal = [], colour = [], sides = [];
  const index = new Uint32Array(3 * nt), middle = new Float64Array(2 * nt);
  const colours = kinds.map((k) => rgb(COVER[k] ?? COVER['']));
  const crossing = new Uint8Array(nt);
  for (let t = 0; t < nt; t++) {
    let me = 0, mn = 0;
    const side = sideOf(t), tag = side * 256 + cover[t];
    crossing[t] = Number.isNaN(phase[3 * t]) ? 0 : 1;
    for (let k = 0; k < 3; k++) {
      const c = tris[3 * t + k];
      // a crossing's corners apart from the ground round it, and by where they are in its rhythm
      const alpha = crossing[t] ? Math.round(PAINT_ALPHA[0] + phase[3 * t + k] * (PAINT_ALPHA[1] - PAINT_ALPHA[0])) : 255;
      const key = (c * 768 + tag) * 256 + alpha;
      me += raw[3 * c] / 3000;
      mn += raw[3 * c + 1] / 3000;
      if (!ids.has(key)) {
        ids.set(key, ids.size);
        position.push(...at(c));
        const o = 9 * c + 3 * side, len = Math.hypot(normals[o], normals[o + 1], normals[o + 2]) || 1;
        normal.push(normals[o] / len, normals[o + 1] / len, normals[o + 2] / len);
        const own = crossing[t] ? road : colours[cover[t]];
        colour.push(own[0], own[1], own[2], alpha);
        sides.push(side);
      }
      index[3 * t + k] = ids.get(key);
    }
    middle[2 * t] = e0 + me;
    middle[2 * t + 1] = n0 + mn;
  }
  Object.assign(g, { position: new Float32Array(position), normal: new Float32Array(normal), colour: new Uint8Array(colour), index, middle,
    side: new Uint8Array(sides), ...patches(raw, tris, cover, new Set(WATER_KINDS.map((k) => kinds.indexOf(k)))), crossing });
  return g;
}

// The patches of cover: each triangle's patch (`patch`, a triangle of it), the triangles of one
// cover joined by their edges; how wide each is in m, twice its area over its outline (a stripe of
// 50 cm by 4 m: 44 cm); and the wider patch next to each (`around`, or -1), the one it shares the
// most outline with: the road round a line of paint, the steps round a step's edge; never water,
// which isn't drawn as ground (`water`, its kinds).
function patches(raw, tris, cover, water) {
  const nt = tris.length / 3, nv = raw.length / 3;
  const parent = Uint32Array.from({ length: nt }, (_, t) => t);
  const root = (t) => { while (parent[t] !== t) t = parent[t] = parent[parent[t]]; return t; };
  const edges = new Map(), between = [];
  const x = (c) => raw[3 * c] / 1000, y = (c) => raw[3 * c + 1] / 1000;
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 3; k++) {
      const a = tris[3 * t + k], b = tris[3 * t + (k + 1) % 3], key = Math.min(a, b) * nv + Math.max(a, b);
      const other = edges.get(key);
      if (other === undefined) edges.set(key, t);
      else {
        edges.delete(key);
        if (cover[other] === cover[t]) parent[root(other)] = root(t);
        else between.push(t, other, Math.hypot(x(b) - x(a), y(b) - y(a)));   // on both outlines
      }
    }
  }
  const area = new Float64Array(nt), outline = new Float64Array(nt);
  for (let t = 0; t < nt; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => tris[3 * t + k]);
    area[root(t)] += Math.abs((x(b) - x(a)) * (y(c) - y(a)) - (y(b) - y(a)) * (x(c) - x(a))) / 2;
  }
  // the outline: the edges between covers, and those of the square's border (one triangle's)
  for (const [key, t] of edges) {
    const a = Math.floor(key / nv), b = key % nv;
    outline[root(t)] += Math.hypot(x(b) - x(a), y(b) - y(a));
  }
  for (let i = 0; i < between.length; i += 3) {
    outline[root(between[i])] += between[i + 2];
    outline[root(between[i + 1])] += between[i + 2];
  }
  const patch = Uint32Array.from({ length: nt }, (_, t) => root(t));
  const width = Float32Array.from({ length: nt }, (_, t) => (outline[patch[t]] > 0 ? 2 * area[patch[t]] / outline[patch[t]] : Infinity));
  const shared = new Map();   // patch -> neighbour patch -> length
  for (let i = 0; i < between.length; i += 3) {
    const p = patch[between[i]], q = patch[between[i + 1]];
    for (const [a, b] of [[p, q], [q, p]]) {
      if (!(width[b] > width[a]) || water.has(cover[b])) continue;
      if (!shared.has(a)) shared.set(a, new Map());
      shared.get(a).set(b, (shared.get(a).get(b) ?? 0) + between[i + 2]);
    }
  }
  const around = new Int32Array(nt).fill(-1);
  for (const [a, next] of shared) around[a] = [...next].reduce((m, e) => (e[1] > m[1] ? e : m))[0];
  return { patch, width, around };
}

// The part of a square's ground in a tile: its triangles (`list`, by number), on corners of their
// own, simplified to within `error` m but for the tile's border, which stays as it is in full
// detail, so that it meets its neighbours whatever their detail. Below it, along the edges of the
// squares of 1 km, a skirt of SKIRT m: two squares are triangulated each on its own, so their
// corners along the edge between them differ, and the skirt fills the cracks between them, and
// those to the land round the city, which is coarser.
// The colours' edges are seams (corners of their own), which meshoptimizer keeps as lines and moves
// only along, within the error. The normals count too, so that the shading doesn't change: weighed
// against the positions scaled down to the part's size, so 1 held them all but fixed (74% of the
// leaves' triangles kept), and 0.1 let coarse squares shade differently.
export const SKIRT = 3;
const NORMAL_WEIGHT = 0.3;
export function groundPart(g, list, error) {
  let index = new Uint32Array(3 * list.length);
  list.forEach((t, i) => index.set(g.index.subarray(3 * t, 3 * t + 3), 3 * i));
  let mesh = g;
  if (error > 0) {
    mesh = thinAway(g, list, index, error) ?? g;
    if (mesh !== g) index = mesh.index;
    const w = NORMAL_WEIGHT, lock = new Uint8Array(mesh.colour.length / 4);
    // a crossing's corners stay: its rhythm is in them (crossingPhases)
    for (let v = 0; v < lock.length; v++) lock[v] = mesh.colour[4 * v + 3] >= PAINT_ALPHA[0] && mesh.colour[4 * v + 3] <= PAINT_ALPHA[1] ? 1 : 0;
    [index] = MeshoptSimplifier.simplifyWithAttributes(index, mesh.position, 3, mesh.normal, 3,
      [w, w, w], lock, 0, error, ['ErrorAbsolute', 'LockBorder', 'Sparse']);
  }
  const part = compact(mesh, index);
  // the skirt: under each edge on the line between two squares that only one triangle has
  const onGrid = (v) => Math.abs(v - Math.round(v / 1000) * 1000) < 0.002;
  return skirt(part, (p, a, b) => [0, 2].some((i) => onGrid(p[3 * a + i]) && onGrid(p[3 * b + i])
    && Math.round(p[3 * a + i] / 1000) === Math.round(p[3 * b + i] / 1000)), SKIRT);
}

// The ground as a coarse square shows it. A coarse square is drawn where a pixel is `error` m or
// more, out to any distance, and the ground's colours are triangles of their own, which the screen
// samples once a pixel: a line of paint or a step's edge would be dots and broken lines from
// afar. So what is thin for the square (a patch narrower than twice its error) takes the colour of
// the wider patch round it (`around` in patches), or of that one's while it is thin too, as a
// texture's smaller mipmap levels average a thin line away into what is round it. The crossings stay: the viewer paints their stripes
// (crossingPhases). Returns the mesh with those triangles on corners of their own (position,
// normal, colour, index), or null when nothing is thin.
function thinAway(g, list, index, error) {
  // the patch whose colour a thin one takes: the first wide one round it, or the last one there is
  const target = (p) => {
    let q = g.around[p];
    while (q >= 0 && g.width[q] < 2 * error && g.around[q] >= 0) q = g.around[q];
    return q;
  };
  const ids = new Map(), position = [], normal = [], colour = [], out = index.slice();
  let next = g.position.length / 3;
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (g.width[t] >= 2 * error || g.crossing[t]) continue;
    const q = target(g.patch[t]);
    if (q < 0) continue;
    for (let k = 0; k < 3; k++) {
      const v = index[3 * i + k], key = `${g.tris[3 * t + k]},${g.side[v]},${q}`;
      if (!ids.has(key)) {
        ids.set(key, next++);
        position.push(g.position[3 * v], g.position[3 * v + 1], g.position[3 * v + 2]);
        normal.push(g.normal[3 * v], g.normal[3 * v + 1], g.normal[3 * v + 2]);
        colour.push(...g.colour.subarray(4 * g.index[3 * q], 4 * g.index[3 * q] + 3), 255);
      }
      out[3 * i + k] = ids.get(key);
    }
  }
  if (!ids.size) return null;
  return { position: joined(Float32Array, g.position, position), normal: joined(Float32Array, g.normal, normal), colour: joined(Uint8Array, g.colour, colour), index: out };
}

// a typed array `A` of `own` and then `more`
function joined(A, own, more) {
  const all = new A(own.length + more.length);
  all.set(own);
  all.set(more, own.length);
  return all;
}

// A part with a skirt `depth` m deep under each of its edges that only one triangle has and that
// `where(position, a, b)` takes, facing away from that triangle.
export function skirt({ position, normal, colour, index }, where, depth) {
  // each edge: where in `index` its first triangle has it, or -1 when two have it
  const edges = new Map();
  for (let t = 0; t < index.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = index[t + k], b = index[t + (k + 1) % 3], key = a < b ? a * 2 ** 26 + b : b * 2 ** 26 + a;
      edges.set(key, edges.has(key) ? -1 : t + k);
    }
  }
  // what the skirt adds, after the part's own: one corner under each corner of the edges, shared
  // by the two edges that meet there
  const corners = position.length / 3, p = [], nr = [], c = [], out = [];
  const below = new Map();
  for (const i of edges.values()) {
    if (i < 0) continue;
    const a = index[i], b = index[i - i % 3 + (i % 3 + 1) % 3];
    if (!where(position, a, b)) continue;
    const low = [a, b].map((v) => {
      if (below.has(v)) return below.get(v);
      p.push(position[3 * v], position[3 * v + 1] - depth, position[3 * v + 2]);
      nr.push(normal[3 * v], normal[3 * v + 1], normal[3 * v + 2]);
      c.push(colour[4 * v], colour[4 * v + 1], colour[4 * v + 2], colour[4 * v + 3]);
      below.set(v, corners + p.length / 3 - 1);
      return corners + p.length / 3 - 1;
    });
    // a -> b runs counter-clockwise round the triangle
    out.push(low[0], low[1], b, low[0], b, a);
  }
  return { position: joined(Float32Array, position, p), normal: joined(Float32Array, normal, nr), colour: joined(Uint8Array, colour, c),
    index: joined(Uint32Array, index, out) };
}

// The corners of `part` that `index` uses, in the order it first uses them, and `index` on them.
export function compact(part, index) {
  const remap = new Map(), position = [], normal = [], colour = [], out = new Uint32Array(index.length);
  for (let i = 0; i < index.length; i++) {
    const v = index[i];
    if (!remap.has(v)) {
      remap.set(v, remap.size);
      position.push(part.position[3 * v], part.position[3 * v + 1], part.position[3 * v + 2]);
      normal.push(part.normal[3 * v], part.normal[3 * v + 1], part.normal[3 * v + 2]);
      colour.push(part.colour[4 * v], part.colour[4 * v + 1], part.colour[4 * v + 2], part.colour[4 * v + 3]);
    }
    out[i] = remap.get(v);
  }
  return { position: new Float32Array(position), normal: new Float32Array(normal), colour: new Uint8Array(colour), index: out };
}

// The ground's cover and height at a point (m from ORIGIN, x east, y north): its kind's number in
// `kinds` and the height, or null off the city's squares; by cells of 10 m in each square. From
// the `files` ([path, name]) as they are, without what the bridges and tunnels do to the ground.
export function coverIndex(files) {
  const squares = new Map();
  for (const [path, name] of files) {
    const g = readGround(path, name), { raw, tris } = g;
    const cells = new Map();
    for (let t = 0; t < tris.length / 3; t++) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let k = 0; k < 3; k++) {
        const c = tris[3 * t + k];
        x0 = Math.min(x0, raw[3 * c]); x1 = Math.max(x1, raw[3 * c]);
        y0 = Math.min(y0, raw[3 * c + 1]); y1 = Math.max(y1, raw[3 * c + 1]);
      }
      for (let i = Math.floor(x0 / 1e4); i <= Math.floor(x1 / 1e4); i++) for (let j = Math.floor(y0 / 1e4); j <= Math.floor(y1 / 1e4); j++) {
        const key = i * 1000 + j;
        (cells.get(key) ?? cells.set(key, []).get(key)).push(t);
      }
    }
    squares.set(name, { g, cells });
  }
  return (x, y) => {
    const name = `${Math.floor((x + ORIGIN[0]) / 1000)}-${Math.floor((y + ORIGIN[1]) / 1000)}`;
    const s = squares.get(name);
    if (!s) return null;
    const { raw, tris, cover, e0, n0 } = s.g, lx = (x - e0) * 1000, ly = (y - n0) * 1000;
    for (const t of s.cells.get(Math.floor(lx / 1e4) * 1000 + Math.floor(ly / 1e4)) ?? []) {
      const a = 3 * tris[3 * t], b = 3 * tris[3 * t + 1], c = 3 * tris[3 * t + 2];
      const d = (raw[b + 1] - raw[c + 1]) * (raw[a] - raw[c]) + (raw[c] - raw[b]) * (raw[a + 1] - raw[c + 1]);
      if (!d) continue;
      const wa = ((raw[b + 1] - raw[c + 1]) * (lx - raw[c]) + (raw[c] - raw[b]) * (ly - raw[c + 1])) / d;
      const wb = ((raw[c + 1] - raw[a + 1]) * (lx - raw[c]) + (raw[a] - raw[c]) * (ly - raw[c + 1])) / d;
      const wc = 1 - wa - wb;
      if (wa < 0 || wb < 0 || wc < 0) continue;
      return { kind: cover[t], z: (wa * raw[a + 2] + wb * raw[b + 2] + wc * raw[c + 2]) / 1000 };
    }
    return null;
  };
}
