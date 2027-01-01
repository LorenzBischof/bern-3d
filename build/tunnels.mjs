// The tunnels' mouths for build.mjs: a portal and the first stretch of the tube behind it, with
// the ground taken out of the way. The ground (source/swissground.py) is the scan's: where a road or
// a track goes into a hill, it runs up from the road to the hill's top within a metre or two, a slope
// across the mouth. The tunnels' lines (source/swisstunnels.py) say where the tunnels are and how
// high the road or the track runs in them, and the cadastral survey (source/tunnel_outlines.py)
// where their openings are and how wide. Nothing open says how high those are, nor how wide where
// the survey has none (SIZES).

import { copy, readHead, writeHead } from './binary.mjs';
import { Cells } from './bridges.mjs';
import { PARK } from './rails.mjs';

// The opening's clear width and height in m, and its shape, by what runs in it (swissTLM3D's
// OBJEKTART), guessed: the roads' widths are their class's (a '6m Strasse' is 6 m wide) and a metre
// or two for the kerbs or a walkway, their height the 4.5 m every Swiss road must clear and some room
// (motorways 5.2 m); the tracks' that of a single-track tunnel, the clearance gauge and the contact
// wire (standard gauge: EBV 4, some 6 m; metre gauge: some 5 m). Two tracks side by side share one
// opening (joinMouths).
const SIZES = {
  Autobahn: [11, 5.2, 'arch'], Autostrasse: [10, 5.2, 'arch'],
  Einfahrt: [6, 5.0, 'arch'], Ausfahrt: [6, 5.0, 'arch'], Zufahrt: [9, 5.0, 'arch'],
  '10m Strasse': [12, 5.0, 'box'], '8m Strasse': [10, 5.0, 'box'], '6m Strasse': [8, 4.8, 'box'],
  '4m Strasse': [6, 4.8, 'box'], '3m Strasse': [5, 4.5, 'box'], '2m Weg': [3, 3.0, 'box'], '1m Weg': [2.5, 2.8, 'box'],
  // a park's small railway (parkTunnels): an arched tunnel (photos: traincff.wordpress.com, 2013)
  // and a lower rectangular shed for its sidings beside the north-east mouth
  Parkbahn: [1.2, 1.65, 'arch', { slab: 0.3, wall: 0.3, wing: 0.35, parapet: 0.15, open: 1, small: true }],
  ParkbahnShed: [0.72, 1.15, 'box', { slab: 0.3, wall: 0.3, wing: 0.15, parapet: 0.65, open: 1, small: true, shed: true, coverHeight: 1.65 }],
  Normalspur: [5, 6.0, 'arch'], Schmalspur: [4.4, 5.0, 'arch'], 'Schmalspur mit Normalspur': [5, 6.0, 'arch'],
};
const OPEN = 2.5;          // m: an end of a line with the ground at most this over it is an open end
const DEEP = 6;            // m: or this, beside another mouth (a second track that ends a little further in)
const SHARED = 1.5;        // m: ends of two tunnel lines this close are one place, not an open end
const OPEN_RUN = 5;        // m: along a line, it is in the open over at least this (not a dip in the scan)
const FOOT = 0.3;          // m: the mouth is where the ground first rises this far over the line
const STEEP = 6;           // m: the ground must reach the opening's height this soon after the foot
const LOOK = 100;          // m: how far in from an open end to look for that
const SLAB = 0.5;          // m: the tube's roof
const REACH = 12;          // m: the ground is cut out of the tube at most this far in
const FRONT = 4;           // m: in front of the mouth the ground comes down to the line, eased over this
const AHEAD = 20;          // m: what runs into it is shown from this far in front (OSM's tunnel may start
                           // there), and the ground cut down to it as far as it stands over the line
const TRACK_NEAR = 4;      // m: a track this far beside an opening goes into it (OSM's and TLM's lines apart),
const IN = 15;             // m: if OSM has it in a tunnel within this past the face
const CLEAR = 5;           // m from the hill, where the line is in the open, its height against the scan's
const GRADE = { rail: 0.04, road: 0.12 };   // the steepest a way in front of a mouth rises or falls
const DEPTH = 12;          // m: the tube is drawn this far in, from each mouth, and closed there in black
const VEHICLE = 30;        // m: the longest car of a train, which goes on behind the black end
const STEP = 0.5;          // m between the points a line is sampled at
const RING = 2.5;          // m between the tube's rings
const NEIGHBOUR = 2.5;     // m: two mouths whose openings come this close share one
const PARALLEL = Math.cos(25 * Math.PI / 180);
const OFF = 5;              // m: a line that ends this far into the survey's outline of a cover still comes out of it,
const THROUGH = 2;         // and goes through from this length on;
const WIDEST = 2.6;        // times the width by its class: an outline wider than this has more in it than the opening
const ROOF = 12;           // m: how far in from the outline's edge the ground over it is looked for,
const INSTEAD = 10;        // m from a mouth that the survey has: the one guessed there is the same
const LOWEST = 2;          // m: and the least room under that for an opening
const ALIGNED = Math.cos(10 * Math.PI / 180);   // a track this close to a tube's way is in it (a switch's is some 3–6°)
const WALL = 0.6;          // m: the portal's thickness
const WING = 1.5;          // m: how far the portal reaches past the opening at each side
const PARAPET = 0.4;       // m: how far it stands over the tube's roof
const BESIDE = 0.5;        // m: a surveyed wall this near to one drawn at a mouth is the same wall,
const LIP = 0.2;           // and goes at most this far over it
const BURIED = 1;          // m: how far it reaches under the road
const ARCH_SEGMENTS = 10;
const CONCRETE = [181, 178, 171];
const INSIDE = [128, 126, 121];     // the tube's walls at the mouth, in sRGB
const FLOOR = { road: [149, 149, 147], rail: [129, 127, 123] };   // the ground's street and track colours
const FADE = 4;            // m: the light inside falls to 1/e over this
const DARK = 0.06;         // and never below this
const CELL = 4;            // m: the ground index's cells

// The tunnels of a park's small railway, which swissTLM3D doesn't have, from its tracks (`rails` as
// readRails returns it), as prepareTunnels takes them: each line that is unseen from end to end, carried on
// AWAY m straight into the open where a seen one goes on from it. One that ends in the hill is its shed.
const AWAY = 8;
export function parkTunnels({ meta, tracks }) {
  const lines = tracks.filter((line, l) => meta[2 * l + 1] === PARK && line.length > 1);
  const open = lines.filter((line) => line.some((p) => p[3])).flatMap((line) => [line[0], line[line.length - 1]]);
  const onward = ([p, q]) => {
    if (!open.some((o) => Math.hypot(o[0] - p[0], o[1] - p[1]) < 0.1)) return [];
    const far = AWAY / Math.hypot(p[0] - q[0], p[1] - q[1]);
    return [[p[0] + (p[0] - q[0]) * far, p[1] + (p[1] - q[1]) * far, p[2]]];
  };
  return lines.filter((line) => !line.some((p) => p[3])).map((line) => {
    const head = onward(line), tail = onward(line.slice(-2).reverse());
    return {
      kind: 'rail', class: head.length && tail.length ? 'Parkbahn' : 'ParkbahnShed', name: '',
      line: [...head, ...line, ...tail].map(([e, n, z]) => [e * 10, n * 10, z * 100]),
    };
  });
}

// ---- the ground ---------------------------------------------------------------------------------

// Triangles near the boxes (corners east, north, up in m from ORIGIN), by cells, for heights.
class TriangleIndex {
  constructor(boxes) { this.cells = new Cells(CELL); this.boxes = boxes; }

  near(lo, hi) { return this.boxes.some((b) => lo[0] <= b[2] && hi[0] >= b[0] && lo[1] <= b[3] && hi[1] >= b[1]); }

  add(p) {
    const lo = [Math.min(p[0][0], p[1][0], p[2][0]), Math.min(p[0][1], p[1][1], p[2][1])];
    const hi = [Math.max(p[0][0], p[1][0], p[2][0]), Math.max(p[0][1], p[1][1], p[2][1])];
    if (this.near(lo, hi)) this.cells.addBox(...lo, ...hi, p);
  }

  // The heights of the triangles over or under a point (east, north).
  heights(e, n) {
    const out = [];
    for (const p of this.cells.near(e, n)) {
      const w = barycentric(p, e, n);
      if (w) out.push(w[0] * p[0][2] + w[1] * p[1][2] + w[2] * p[2][2]);
    }
    return out;
  }

  // The highest at a point, or NaN where there is none.
  height(e, n) {
    const h = this.heights(e, n);
    return h.length ? Math.max(...h) : NaN;
  }
}

// The ground's triangles (as build.mjs reads its squares) near the boxes.
function groundIndex(grounds, boxes) {
  const index = new TriangleIndex(boxes);
  for (const { raw, tris, e0, n0 } of grounds) {
    if (!index.near([e0, n0], [e0 + 1000, n0 + 1000])) continue;
    for (let t = 0; t < tris.length / 3; t++) {
      index.add([0, 1, 2].map((k) => { const c = tris[3 * t + k]; return [e0 + raw[3 * c] / 1000, n0 + raw[3 * c + 1] / 1000, raw[3 * c + 2] / 1000]; }));
    }
  }
  return index;
}

// The structures' (bridges', as build.mjs makes them: x east, y up, z south) near the boxes.
function structureIndex(structures, boxes) {
  const index = new TriangleIndex(boxes);
  for (const { position, solid, sheet, min, max } of structures) {
    if (!index.near(min, max)) continue;
    const corner = (c) => [position[3 * c], -position[3 * c + 2], position[3 * c + 1]];
    for (const tris of [solid, sheet]) for (let t = 0; t < tris.length; t += 3) index.add([corner(tris[t]), corner(tris[t + 1]), corner(tris[t + 2])]);
  }
  return index;
}

function barycentric(p, e, n) {
  const [[x1, y1], [x2, y2], [x3, y3]] = p;
  const d = (y2 - y3) * (x1 - x3) + (x3 - x2) * (y1 - y3);
  if (d === 0) return null;
  const a = ((y2 - y3) * (e - x3) + (x3 - x2) * (n - y3)) / d, b = ((y3 - y1) * (e - x3) + (x1 - x3) * (n - y3)) / d;
  return a >= -1e-9 && b >= -1e-9 && a + b <= 1 + 1e-9 ? [a, b, 1 - a - b] : null;
}

// ---- the lines ----------------------------------------------------------------------------------

// A line sampled every STEP m from one of its ends: [{e, n, z, s}], s the distance along it.
function sample(line) {
  const out = [];
  let s = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const [a, b] = [line[i], line[i + 1]];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(d / STEP));
    for (let k = 0; k < steps; k++) {
      const f = k / steps;
      out.push({ e: a[0] + (b[0] - a[0]) * f, n: a[1] + (b[1] - a[1]) * f, z: a[2] + (b[2] - a[2]) * f, s: s + d * f });
    }
    s += d;
  }
  const last = line[line.length - 1];
  out.push({ e: last[0], n: last[1], z: last[2], s });
  return out;
}

// The point at distance s along samples, and the unit direction there (east, north).
function along(samples, s) {
  let i = 0;
  while (i + 2 < samples.length && samples[i + 1].s < s) i++;
  const a = samples[i], b = samples[i + 1] ?? a;
  const f = b.s > a.s ? Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s))) : 0;
  const len = Math.hypot(b.e - a.e, b.n - a.n) || 1;
  return { e: a.e + (b.e - a.e) * f, n: a.n + (b.n - a.n) * f, z: a.z + (b.z - a.z) * f, d: [(b.e - a.e) / len, (b.n - a.n) / len] };
}

// Is the line in the open, where the ground is `cover` over it? Within OPEN of the ground, over it
// or under it: a line in the air, with nothing under it, isn't.
const inOpen = (cover, tunnel) => Math.abs(cover) <= tunnel.open;

// The mouth where a tunnel's line goes from the open at sample `i` into the hill, going `dir` (1 or
// -1) along its samples (with the ground `cover` over each), or why there is none: its face (where
// the ground over the line reaches the opening's height, so that the hill is over the portal), the
// direction in, the samples from the face on to where the line is in the open again or ends, those
// in front of it back to the open (`approach`, s < 0: what the ground there is cut down to), and
// that underground stretch (`stretch`, the same for the mouth at its other end).
function findMouth(tunnel, samples, cover, i, dir) {
  const order = [];
  for (let k = i; k >= 0 && k < samples.length; k += dir) order.push(k);
  // swissTLM3D's heights as a profile, set at the scan's where the line is in the open, clear of the
  // hill (they can be a metre off it, and the tracks would drop that to the floor before the mouth)
  const clear = [];
  for (let k = i; k >= 0 && k < samples.length && inOpen(cover[k], tunnel); k -= dir) {
    if (Math.abs(samples[k].s - samples[i].s) >= CLEAR) clear.push(cover[k]);
  }
  clear.sort((x, y) => x - y);
  const rise = clear.length >= 3 ? clear[clear.length >> 1] : 0;
  const way = order.map((k) => ({ ...samples[k], z: samples[k].z + rise, s: Math.abs(samples[k].s - samples[i].s) }));
  const coverHeight = tunnel.coverHeight ?? tunnel.height;
  const high = order.findIndex((k, j) => way[j].s <= LOOK && cover[k] - rise >= coverHeight);
  if (high < 0) return { why: `the ground never ${coverHeight} m over it within ${LOOK} m` };
  let foot = high;
  while (foot > 0 && !(cover[order[foot - 1]] - rise < FOOT)) foot--;
  foot = Math.max(0, foot - 1);
  const slope = way[high].s - way[foot].s;
  if (slope > STEEP) return { why: `the ground rises over ${slope.toFixed(0)} m, a cutting` };
  const out = order.findIndex((k, j) => j > high && inOpen(cover[k], tunnel));
  const s0 = way[high].s;
  const inside = way.slice(high, out < 0 ? undefined : out + 1).map((p) => ({ ...p, s: p.s - s0 }));
  if (inside.length < 2) return { why: 'out of the ground again at once' };
  const approach = way.slice(0, high + 1).map((p) => ({ ...p, s: p.s - s0 }));
  const at = along(inside, 0), other = out < 0 ? -1 : order[out];
  return { e: at.e, n: at.n, z: at.z, d: at.d, samples: inside, approach, tunnel, length: inside[inside.length - 1].s,
    stretch: other < 0 ? null : `${Math.min(i, other)}-${Math.max(i, other)}` };
}

// The opening's sides [lo, hi] across the line of mouth `m` (its face `out` m along it) taken out
// round every track that crosses the face going in (OSM has it in a tunnel within IN m) within
// TRACK_NEAR of them, by a single track's room.
function roundTracks(m, out, lo, hi, tracks) {
  const nrm = [-m.d[1], m.d[0]], half = (m.tunnel.single ?? m.tunnel.width) / 2;
  const at = (p) => [(p[0] - m.e) * m.d[0] + (p[1] - m.n) * m.d[1] - out, (p[0] - m.e) * nrm[0] + (p[1] - m.n) * nrm[1]];
  for (const line of tracks) {
    for (let i = 0; i + 1 < line.length; i++) {
      const [a, b] = [line[i], line[i + 1]], [sa, sb] = [at(a)[0], at(b)[0]];
      if (sa * sb > 0 || sa === sb) continue;
      const f = sa / (sa - sb), q = [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * f), l = at(q)[1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (Math.abs((b[0] - a[0]) * m.d[0] + (b[1] - a[1]) * m.d[1]) < ALIGNED * len || Math.abs(q[2] - m.z) > 3) continue;
      if (l < lo - TRACK_NEAR || l > hi + TRACK_NEAR) continue;
      if (!line.some((p) => { const [ps] = at(p); return ps >= 0 && ps <= IN && !p[3]; })) continue;
      lo = Math.min(lo, l - half);
      hi = Math.max(hi, l + half);
    }
  }
  return [lo, hi];
}

// Mouths side by side as one: the opening round all of them and round the tracks that go into it
// (`tracks`, lines of [east, north, height]: OpenStreetMap's are up to 4 m beside swissTLM3D's lines),
// on the first one's line moved to the middle.
function joinMouths(mouths, tracks) {
  const groups = [];
  for (const m of mouths) {
    const near = groups.find((g) => g.some((o) => o.d[0] * m.d[0] + o.d[1] * m.d[1] > PARALLEL
      && Boolean(o.tunnel.shed) === Boolean(m.tunnel.shed)
      && Math.abs((m.e - o.e) * -o.d[1] + (m.n - o.n) * o.d[0]) < (m.tunnel.width + o.tunnel.width) / 2 + (m.tunnel.small ? 0 : NEIGHBOUR)
      && Math.abs((m.e - o.e) * o.d[0] + (m.n - o.n) * o.d[1]) < 10));
    if (near) near.push(m);
    else groups.push([m]);
  }
  return groups.map((group) => {
    const first = group[0], nrm = [-first.d[1], first.d[0]];
    // across the line: the members' sides
    const offsets = group.map((m) => (m.e - first.e) * nrm[0] + (m.n - first.n) * nrm[1]);
    let lo = Math.min(...group.map((m, i) => offsets[i] - m.tunnel.width / 2));
    let hi = Math.max(...group.map((m, i) => offsets[i] + m.tunnel.width / 2));
    // the face: the one furthest out
    const out = Math.min(...group.map((m) => (m.e - first.e) * first.d[0] + (m.n - first.n) * first.d[1]));
    if (first.tunnel.kind === 'rail' && !first.tunnel.small) [lo, hi] = roundTracks(first, out, lo, hi, tracks);
    const mid = (lo + hi) / 2;
    const shift = [nrm[0] * mid + first.d[0] * out, nrm[1] * mid + first.d[1] * out];
    const moved = (list) => list.map((p) => ({ ...p, e: p.e + shift[0], n: p.n + shift[1] }));
    const samples = moved(first.samples);
    const height = Math.max(...group.map((m) => m.tunnel.height));
    const { slab, wall, wing, parapet, small, shed } = first.tunnel;
    return {
      slab, wall, wing, parapet, small, shed,
      e: first.e + shift[0], n: first.n + shift[1], z: first.z, d: first.d, samples, approach: moved(first.approach),
      width: hi - lo, height, shape: group.some((m) => m.tunnel.shape === 'arch') ? 'arch' : 'box', kind: first.tunnel.kind,
      name: group.map((m) => m.tunnel.name).find(Boolean) ?? '', length: Math.min(...group.map((m) => m.length)), members: group,
    };
  });
}

// The sides [lo, hi] of an outline (rings of [east, north]) round the point `at`, along the direction `way`; null outside it.
function spanOf(rings, at, way) {
  const cuts = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const [a, b] = [ring[i], ring[(i + 1) % ring.length]].map(([e, n]) => [e - at[0], n - at[1]])
        .map(([e, n]) => [e * way[0] + n * way[1], n * way[0] - e * way[1]]);
      if (a[1] > 0 !== b[1] > 0) cuts.push(a[0] - a[1] * (b[0] - a[0]) / (b[1] - a[1]));
    }
  }
  const lo = cuts.filter((c) => c <= 0), hi = cuts.filter((c) => c > 0);
  return lo.length % 2 ? [Math.max(...lo), Math.min(...hi)] : null;
}

// The heights of a line's `samples` that has none, in place: the ground's outside the survey's outlines, clear of the hill,
// and straight between in them.
function heightsOf(samples, outlines, ground) {
  const covered = samples.filter((p) => outlines.some((o) => spanOf(o, [p.e, p.n], [1, 0])));
  const known = samples.filter((p) => covered.every((q) => Math.abs(q.s - p.s) >= CLEAR))
    .map((p) => ({ ...p, z: ground.height(p.e, p.n) })).filter((p) => Number.isFinite(p.z));
  for (const p of samples) p.z = known.length ? along(known, p.s).z : NaN;
}

// A tunnel's mouths where its line goes into or out of the cadastral survey's `outlines` of the covers, as wide as the outline is
// there: [{ k, mouth }], or { k, why } where there is none to draw, `k` the sample there. The heights are the line's, as in
// findMouth, and the opening no higher than the ground over it leaves room for.
function surveyMouths(tunnel, samples, cover, outlines, ground) {
  const last = samples.length - 1, within = samples.map((p) => outlines.find((o) => spanOf(o, [p.e, p.n], [1, 0])));
  const runs = [], found = [];
  for (let k = 0; k <= last; k++) {
    if (!within[k]) continue;
    const run = runs[runs.length - 1];   // an outline may be in parts that touch
    if (run && samples[k].s - samples[run[1]].s <= 1) run[1] = k;
    else runs.push([k, k]);
  }
  for (const run of runs) {
    for (const [k, dir] of [[run[0], 1], [run[1], -1]]) {
      const none = (why) => found.push({ k, why });
      const next = Math.min(last, Math.max(0, k + dir)), p = samples[k], len = Math.hypot(samples[next].e - p.e, samples[next].n - p.n);
      if (!len) continue;
      const d = [(samples[next].e - p.e) / len, (samples[next].n - p.n) / len], nrm = [-d[1], d[0]];
      const span = spanOf(within[k], [p.e, p.n], d);
      if (!span) continue;   // on its edge
      const off = -span[0];   // from here out to the outline's edge
      // it may go on as another line, or end a little way in
      if (off > (k === 0 || k === last ? OFF : 2 * STEP)) continue;
      const at = (s) => [p.e + d[0] * (s - off), p.n + d[1] * (s - off)], long = Math.abs(samples[run[1]].s - samples[run[0]].s) + off;
      if (long < THROUGH) continue;
      const inside = [], approach = [], from = (j, s) => ({ ...samples[j], s, cover: cover[j] });
      for (let j = k; j >= run[0] && j <= run[1]; j += dir) inside.push(from(j, off + Math.abs(samples[j].s - p.s)));
      for (let j = k - dir; j >= 0 && j <= last && !within[j]; j -= dir) approach.unshift(from(j, off - Math.abs(samples[j].s - p.s)));
      // the heights set at the scan's where it is in the open, clear of the hill
      const open = approach.filter((q) => inOpen(q.cover, tunnel)),
        clear = open.filter((q) => q.s <= -CLEAR).map((q) => q.cover).sort((a, b) => a - b);
      const before = ground.height(...at(-CLEAR));
      if (!open.length && !inOpen(before - p.z, tunnel)) { none('not in the open before the survey\'s outline'); continue; }
      const rise = clear.length >= 3 ? clear[clear.length >> 1] : 0;
      const room = Math.max(...inside.filter((q) => q.s <= ROOF).map((q) => q.cover - rise).filter(Number.isFinite), 0) - tunnel.slab;
      if (room < LOWEST) { none(`only ${(room + tunnel.slab).toFixed(1)} m of ground over it in the survey's outline`); continue; }
      // the middle one of its widths over the first few metres, as its front may be oblique; a wider one isn't this opening alone
      const spans = [1, 2, 3, 4, 5].map((s) => spanOf(within[k], at(s), nrm)).filter(Boolean).sort((a, b) => a[1] - a[0] - b[1] + b[0]);
      let [lo, hi] = spans[spans.length >> 1] ?? [-Infinity, Infinity];
      if (hi - lo > WIDEST * tunnel.width) [lo, hi] = [Math.max(lo, -tunnel.width / 2), Math.min(hi, tunnel.width / 2)];
      // the portal's face is at the outline, the mouth behind it
      const mid = (lo + hi) / 2, face = at(0), edge = { e: face[0], n: face[1], z: p.z, s: 0 };
      const moved = [...approach, edge, ...inside.filter((q) => q.s > 1e-6)]
        .map((q) => ({ e: q.e + nrm[0] * mid, n: q.n + nrm[1] * mid, z: q.z + rise, s: q.s - tunnel.wall }));
      const start = { ...along(moved, 0), s: 0 }, way = [...moved.filter((q) => q.s < 0), start], rest = [start, ...moved.filter((q) => q.s > 0)];
      found.push({ k, mouth: { e: start.e, n: start.n, z: start.z, d: start.d, samples: rest, approach: way,
        tunnel: { ...tunnel, single: tunnel.width, width: hi - lo, height: Math.min(tunnel.height, room) },
        length: rest[rest.length - 1].s, stretch: run } });
    }
  }
  return found;
}

// ---- cutting the ground -------------------------------------------------------------------------

// The line's point at s along a mouth: in it, or in front of it (s < 0) on its way there (`m.way`).
const lineAt = (m, s) => along(s >= 0 ? m.samples : m.way, s);

// The way in front of a mouth, every STEP m out to AHEAD: swissTLM3D's line where it has it (from
// the open to the face), past that the scan's ground on the line carried on, but rising or falling
// from the line's end no steeper than a railway or a road can (GRADE): a road may climb away, while
// just in front of a line's end the ground may be the hill's toe already.
function wayOf(m, ground) {
  const a = m.approach, grade = GRADE[m.kind], out = [];
  for (let s = -AHEAD - FRONT; s < 0; s += STEP) {
    if (s >= a[0].s) { out.push({ ...along(a, s), s }); continue; }
    const e = a[0].e + m.d[0] * (s - a[0].s), n = a[0].n + m.d[1] * (s - a[0].s), h = ground.height(e, n);
    const most = grade * (a[0].s - s);
    out.push({ e, n, z: Number.isFinite(h) ? Math.min(a[0].z + most, Math.max(a[0].z - most, h)) : a[0].z, s });
  }
  return [...out, { ...along(a, 0), s: 0 }];
}

// How far in front of a mouth the portal is of another tunnel that starts across from it, a short
// stretch in the open between the two; Infinity where there is none.
function gapOf(m, mouths) {
  const across = mouths.map((o) => {
    const e = o.e - m.e, n = o.n - m.n, gap = -(e * m.d[0] + n * m.d[1]) - m.wall, beside = Math.abs(n * m.d[0] - e * m.d[1]);
    const facing = gap > 0 && m.d[0] * o.d[0] + m.d[1] * o.d[1] < 0 && beside < (m.width + o.width) / 2;
    return facing && Math.abs(o.z - m.z) < m.height ? gap : Infinity;
  });
  return Math.min(...across);
}

// How far in front of a mouth the ground comes down to its way: as far as the ground across the
// opening stands over the way (a cutting, the hill's toe), at most AHEAD, and only across the gap to
// another tunnel's portal: beyond that lies the other's tube, with the hill over it.
function frontOf(m, ground) {
  const hw = m.width / 2, nrm = [-m.d[1], m.d[0]];
  let front = FRONT;
  for (let s = STEP; s <= AHEAD; s += STEP) {
    const p = lineAt(m, -s);
    if ([-hw, 0, hw].some((l) => ground.height(p.e + nrm[0] * l, p.n + nrm[1] * l) > p.z + FOOT)) front = s + FRONT;
  }
  return Math.min(front, AHEAD, m.gap);
}

// How fully what lies s m in front of a mouth (s < 0) is brought down to its way: eased in over the
// last FRONT of the cut.
const ease = (m, s) => Math.min(1, Math.max(0, (s + m.front) / Math.min(FRONT, m.front)));

// The point a share `t` of the way from a to b, {e, n, h, s, l} or [east, north, up, ...].
const between = (a, b, t) => ({ e: a.e + (b.e - a.e) * t, n: a.n + (b.n - a.n) * t, h: a.h + (b.h - a.h) * t, s: a.s + (b.s - a.s) * t, l: a.l + (b.l - a.l) * t });
export const betweenArrays = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);

// Clip a polygon to the side of a line or plane where f(point) >= 0, the new corners on it from `mix`.
export function clip(poly, f, mix = between) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], fa = f(a), fb = f(b);
    if (fa >= 0) out.push(a);
    if ((fa >= 0) !== (fb >= 0)) out.push(mix(a, b, fa / (fa - fb)));
  }
  return out;
}

// How far along the line of mouth `m` the face of mouth `o` is.
function faceAlong(m, o) {
  const off = (p) => Math.hypot(o.e - p.e, o.n - p.n);
  const p = m.samples.reduce((best, q) => (off(q) < off(best) ? q : best)), { d } = along(m.samples, p.s);
  return p.s + (o.e - p.e) * d[0] + (o.n - p.n) * d[1];
}

// The ground out of the tube behind a mouth: returns the length cut, the ground's triangles
// replaced in place.
function cutGround(m, ground, grounds) {
  const hw = m.width / 2, nrm = [-m.d[1], m.d[0]], front = m.front;
  const roof = (s) => along(m.samples, Math.max(0, s)).z + m.height + m.slab;
  // in as far as the ground is a roof's thickness over the opening, across it; not past the face at
  // the tunnel's other side (a short underpass), where the ground comes down to the road again
  let reach = Math.min(REACH, m.length, ...m.others.map((o) => faceAlong(m, o)));
  for (let s = 1; s < reach; s += STEP) {
    const p = along(m.samples, s);
    const lowest = Math.min(...[-hw, 0, hw].map((l) => ground.height(p.e + nrm[0] * l, p.n + nrm[1] * l)));
    if (lowest >= p.z + m.height + m.slab) { reach = s; break; }
  }
  const local = (e, n) => ({ s: (e - m.e) * m.d[0] + (n - m.n) * m.d[1], l: (e - m.e) * nrm[0] + (n - m.n) * nrm[1] });
  // the half planes of the strip: `front` in front of the mouth, past its far end, beside it
  const sides = [(p) => p.s + front, (p) => reach - p.s, (p) => hw - p.l, (p) => p.l + hw];
  let cut = 0;
  const far = Math.max(reach, front) + hw + 2, lo = [m.e - far, m.n - far], hi = [m.e + far, m.n + far];
  for (const g of grounds) {
    const { raw, tris, cover, surface, e0, n0, underDeck } = g;
    if (e0 > hi[0] || e0 + 1000 < lo[0] || n0 > hi[1] || n0 + 1000 < lo[1]) continue;
    const corner = (c) => { const e = e0 + raw[3 * c] / 1000, n = n0 + raw[3 * c + 1] / 1000; return { e, n, h: raw[3 * c + 2] / 1000, ...local(e, n) }; };
    const touched = new Set();
    for (let t = 0; t < tris.length / 3; t++) {
      const poly = [0, 1, 2].map((k) => corner(tris[3 * t + k]));
      if (poly.every((p) => p.s < -front) || poly.every((p) => p.s > reach) || poly.every((p) => p.l > hw) || poly.every((p) => p.l < -hw)) continue;
      // does the triangle reach into the strip? (clipped to it, something is left inside)
      let inside = poly;
      for (const f of sides) inside = clip(inside, f);
      // (by its middle, as a kerb's upright faces have no area seen from above)
      if (inside.length && sides.every((f) => f(middle(inside)) > 1e-6)) touched.add(t);
    }
    if (!touched.size) continue;
    const position = Array.from(raw), keep = [], from = [];   // the triangles, and which of `tris` each is a part of
    const ids = new Map();
    const key = (x, y, z) => `${x},${y},${z}`;
    // the touched triangles' corners where they stay as they are, so that their neighbours share them
    for (const t of touched) for (let k = 0; k < 3; k++) { const c = tris[3 * t + k]; ids.set(key(raw[3 * c], raw[3 * c + 1], raw[3 * c + 2]), c); }
    const vertex = (p, h) => {
      if (!Number.isFinite(h)) throw new Error(`a ground corner cut to no height at ${p.e.toFixed(1)}/${p.n.toFixed(1)}`);
      const x = Math.round((p.e - e0) * 1000), y = Math.round((p.n - n0) * 1000), z = Math.round(h * 1000);
      const k = key(x, y, z);
      if (!ids.has(k)) { ids.set(k, position.length / 3); position.push(x, y, z); }
      return ids.get(k);
    };
    for (let t = 0; t < tris.length / 3; t++) {
      if (!touched.has(t)) {
        keep.push(tris[3 * t], tris[3 * t + 1], tris[3 * t + 2]);
        from.push(t);
        continue;
      }
      const poly = [0, 1, 2].map((k) => corner(tris[3 * t + k]));
      // the pieces outside the strip, each cut off by one of its sides, and the piece inside
      const pieces = [];
      let rest = poly;
      for (const [k, f] of sides.entries()) {
        const outside = clip(rest, (p) => -f(p));
        if (outside.length >= 3) pieces.push({ poly: outside, side: k });
        rest = clip(rest, f);
      }
      // inside, behind the mouth and in front of it
      const back = clip(rest, (p) => p.s), before = clip(rest, (p) => -p.s);
      if (back.length >= 3) pieces.push({ poly: back, side: 'back' });
      if (before.length >= 3) pieces.push({ poly: before, side: 'front' });
      for (const { poly: piece, side } of pieces) {
        const height = (p) => {
          // behind: up to the roof; in front: down to the line, eased in over the last FRONT
          if (side === 'back') return Math.max(p.h, roof(p.s));
          if (side === 'front') return p.h - Math.max(0, p.h - lineAt(m, p.s).z) * ease(m, p.s);
          return p.h;
        };
        const v = piece.map((p) => vertex(p, height(p)));
        // turned as the triangle was: (the corners are in the same order round it)
        for (let i = 1; i + 1 < v.length; i++) {
          if (v[0] === v[i] || v[i] === v[i + 1] || v[0] === v[i + 1]) continue;
          keep.push(v[0], v[i], v[i + 1]);
          from.push(t);
        }
      }
      cut++;
    }
    g.raw = Int32Array.from(position);
    g.tris = Uint32Array.from(keep);
    g.cover = Uint8Array.from(from, (t) => cover[t]);
    g.surface = surface && Uint8Array.from(from, (t) => surface[t]);
    if (underDeck) g.underDeck = Uint8Array.from(from, (t) => underDeck[t]);
  }
  return { reach, cut };
}

function middle(poly) {
  const m = { s: 0, l: 0 };
  for (const p of poly) { m.s += p.s / poly.length; m.l += p.l / poly.length; }
  return m;
}

// ---- the portal and the tube --------------------------------------------------------------------

// The opening's outline across, from the bottom left round the top to the bottom right: [l, h].
function profile(width, height, shape) {
  const hw = width / 2;
  if (shape === 'box') return [[-hw, 0], [-hw, height], [hw, height], [hw, 0]];
  // walls up to the spring of a half ellipse as wide as the opening, at most a half circle
  const rise = Math.min(hw, height * 0.45), spring = height - rise, out = [[-hw, 0]];
  for (let k = 0; k <= ARCH_SEGMENTS; k++) {
    const a = Math.PI * (1 - k / ARCH_SEGMENTS);
    out.push([hw * Math.cos(a), spring + rise * Math.sin(a)]);
  }
  out.push([hw, 0]);
  return out;
}

// A mesh as build.mjs takes a building's: x east, y up, z south, in m from ORIGIN, sRGB colours.
class Mesh {
  constructor() { this.position = []; this.colour = []; this.index = []; }

  // A triangle facing `toward` (east, north, up), whatever order its corners are in.
  tri(a, b, c, colour, toward) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (Math.hypot(...n) < 1e-9) return;
    const flip = n[0] * toward[0] + n[1] * toward[1] + n[2] * toward[2] < 0;
    for (const [p, col] of flip ? [[a, colour[0]], [c, colour[2]], [b, colour[1]]] : [[a, colour[0]], [b, colour[1]], [c, colour[2]]]) {
      this.index.push(this.position.length / 3);
      this.position.push(p[0], p[2], -p[1]);
      this.colour.push(...col, 255);
    }
  }

  quad(a, b, c, d, colour, toward) {
    const col = Array.isArray(colour[0]) ? colour : [colour, colour, colour, colour];
    this.tri(a, b, c, [col[0], col[1], col[2]], toward);
    this.tri(a, c, d, [col[0], col[2], col[3]], toward);
  }

  building() {
    const position = new Float32Array(this.position), min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < position.length; i += 3) {
      const q = [position[i], -position[i + 2], position[i + 1]];
      for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], q[k]); max[k] = Math.max(max[k], q[k]); }
    }
    return { egid: 0, position, colour: new Uint8Array(this.colour), index: Uint32Array.from(this.index), min, max,
      middle: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2] };
  }
}

const shade = (rgb, f) => rgb.map((c) => Math.round(c * f));

// The wall along the ground cut down in front of a mouth, on one `side` (-1, 1) of the opening up to `end` m along its
// line. Returns its stretches, for cutFronts.
function sideWall(mesh, m, side, end, colour, ground) {
  const nrm = [-m.d[1], m.d[0]], l = side * m.width / 2, stretches = [];
  const at = (s, h) => [m.e + m.d[0] * s + nrm[0] * l, m.n + m.d[1] * s + nrm[1] * l, h];
  for (let s = -Math.min(m.front, m.gap / 2); s < end; s += STEP) {
    const t = Math.min(end, s + STEP);
    const [h0, h1] = [s, t].map((x) => ground.height(...at(x, 0).slice(0, 2)));
    const [z0, z1] = [s, t].map((x) => lineAt(m, x).z - BURIED);
    if (!(Math.max(h0, h1) > lineAt(m, s).z + 0.1)) continue;
    const quad = [at(s, z0), at(t, z1), at(t, h1), at(s, h0)];
    mesh.quad(...quad, colour, [-nrm[0] * side, -nrm[1] * side, 0]);
    mesh.quad(...quad, colour, [nrm[0] * side, nrm[1] * side, 0]);
    stretches.push({ side, s, t, top: Math.max(h0, h1) });
  }
  return stretches;
}

// The portal: a wall across the mouth with the opening in it, its face m.wall in front of the mouth,
// down to the ground in front of it where that is lower than the road (a track coming off a
// bridge); and walls along the ground cut down in front of it (`ground` as it was), in a gap between
// two tunnels up to the middle, where the other's take over.
function portal(mesh, m, ground) {
  const nrm = [-m.d[1], m.d[0]], hw = m.width / 2, outline = profile(m.width, m.height, m.shape);
  const at = (s, l, h) => [m.e + m.d[0] * s + nrm[0] * l, m.n + m.d[1] * s + nrm[1] * l, h];
  const groundAt = (s, l) => ground.height(...at(s, l, 0).slice(0, 2));
  const below = Math.min(m.z, ...[-hw, 0, hw].map((l) => groundAt(-m.wall - 1, l)).filter((h) => !Number.isNaN(h)));
  const bottom = below - BURIED, { top, edge } = m, c = m.shed ? [156, 152, 144] : CONCRETE;
  m.sides = [-1, 1].flatMap((side) => sideWall(mesh, m, side, 0, c, ground));
  for (const [s, toward] of [[-m.wall, [-m.d[0], -m.d[1], 0]], [0, [m.d[0], m.d[1], 0]]]) {
    // beside the opening, and over it: each piece of the outline up to the top
    mesh.quad(at(s, -edge, bottom), at(s, -hw, bottom), at(s, -hw, top), at(s, -edge, top), c, toward);
    mesh.quad(at(s, hw, bottom), at(s, edge, bottom), at(s, edge, top), at(s, hw, top), c, toward);
    for (let i = 1; i + 2 < outline.length; i++) {
      const [l0, h0] = outline[i], [l1, h1] = outline[i + 1];
      mesh.quad(at(s, l0, m.z + h0), at(s, l1, m.z + h1), at(s, l1, top), at(s, l0, top), c, toward);
    }
  }
  // its top and ends, and the opening's reveal
  mesh.quad(at(-m.wall, -edge, top), at(-m.wall, edge, top), at(0, edge, top), at(0, -edge, top), c, [0, 0, 1]);
  for (const side of [-1, 1]) {
    mesh.quad(at(-m.wall, side * edge, bottom), at(0, side * edge, bottom), at(0, side * edge, top), at(-m.wall, side * edge, top), c,
      [nrm[0] * side, nrm[1] * side, 0]);
  }
  for (let i = 0; i + 1 < outline.length; i++) {
    const [l0, h0] = outline[i], [l1, h1] = outline[i + 1];
    // towards the opening's middle
    const mid = [-(l0 + l1) / 2, m.height / 2 - (h0 + h1) / 2];
    const toward = [nrm[0] * mid[0], nrm[1] * mid[0], mid[1]];
    mesh.quad(at(-m.wall, l0, m.z + h0), at(-m.wall, l1, m.z + h1), at(0, l1, m.z + h1), at(0, l0, m.z + h0), shade(c, 0.85), toward);
  }
}

// The park railway's stone-arch portals (photos: traincff.wordpress.com, 2013, and gurtenpark.ch
// aerial): both ends have rough-cut stone voussoirs round a semicircular arch; the mouth beside the
// shed has the taller Lötschberg facade (1906–1912) with three dark arched blind windows at the top,
// a stone inscription tablet above them and a stone coping.
const PARK_NE_WALL = [188, 185, 178], PARK_NE_STONE = [[198, 194, 184], [174, 170, 160]];
const PARK_SW_WALL = [150, 146, 138], PARK_SW_STONE = [[168, 164, 154], [144, 140, 132]];
const PARK_COPING = [136, 134, 129], PARK_TABLET = [206, 203, 196], PARK_WINDOW = [34, 36, 38];
const WINDOW_SEGMENTS = 6;

function parkPortal(mesh, m, shed, ground) {
  const nrm = [-m.d[1], m.d[0]], hw = m.width / 2, outline = profile(m.width, m.height, m.shape);
  const at = (s, l, h) => [m.e + m.d[0] * s + nrm[0] * l, m.n + m.d[1] * s + nrm[1] * l, h];
  const groundAt = (s, l) => ground.height(...at(s, l, 0).slice(0, 2));
  const front = -m.wall, out = [-m.d[0], -m.d[1], 0], back = [m.d[0], m.d[1], 0];
  const below = Math.min(m.z, ...[-hw, 0, hw].map((l) => groundAt(front - 1, l)).filter((h) => !Number.isNaN(h)));
  const bottom = below - BURIED, { edge } = m;
  const c = shed ? PARK_NE_WALL : PARK_SW_WALL, stones = shed ? PARK_NE_STONE : PARK_SW_STONE;
  const lowTop = m.z + m.height + m.slab + m.parapet;   // 2.10 m over rail: where the hill meets the portal
  const box = (s0, s1, l0, l1, h0, h1, col) => {
    mesh.quad(at(s0, l0, h0), at(s0, l1, h0), at(s0, l1, h1), at(s0, l0, h1), col, out);
    mesh.quad(at(s1, l0, h0), at(s1, l1, h0), at(s1, l1, h1), at(s1, l0, h1), col, back);
    mesh.quad(at(s0, l0, h1), at(s0, l1, h1), at(s1, l1, h1), at(s1, l0, h1), col, [0, 0, 1]);
    mesh.quad(at(s0, l0, h0), at(s0, l1, h0), at(s1, l1, h0), at(s1, l0, h0), shade(col, 0.8), [0, 0, -1]);
    mesh.quad(at(s0, l0, h0), at(s1, l0, h0), at(s1, l0, h1), at(s0, l0, h1), col, [-nrm[0], -nrm[1], 0]);
    mesh.quad(at(s0, l1, h0), at(s1, l1, h0), at(s1, l1, h1), at(s0, l1, h1), col, [nrm[0], nrm[1], 0]);
  };
  // cut retaining walls in front of the portal face, away from the shed if there is one beside it
  const shedSide = shed ? Math.sign((shed.e - m.e) * nrm[0] + (shed.n - m.n) * nrm[1]) : 0;
  m.sides = [-1, 1].filter((side) => side !== shedSide).flatMap((side) => sideWall(mesh, m, side, front, CONCRETE, ground));
  // lower portal block up to lowTop (the full depth from front to s = 0, embedded in the hill)
  for (const [s, toward] of [[front, out], [0, back]]) {
    mesh.quad(at(s, -edge, bottom), at(s, -hw, bottom), at(s, -hw, lowTop), at(s, -edge, lowTop), c, toward);
    mesh.quad(at(s, hw, bottom), at(s, edge, bottom), at(s, edge, lowTop), at(s, hw, lowTop), c, toward);
    for (let i = 1; i + 2 < outline.length; i++) {
      const [l0, h0] = outline[i], [l1, h1] = outline[i + 1];
      mesh.quad(at(s, l0, m.z + h0), at(s, l1, m.z + h1), at(s, l1, lowTop), at(s, l0, lowTop), c, toward);
    }
  }
  mesh.quad(at(front, -edge, lowTop), at(front, edge, lowTop), at(0, edge, lowTop), at(0, -edge, lowTop), c, [0, 0, 1]);
  for (const side of [-1, 1]) {
    mesh.quad(at(front, side * edge, bottom), at(0, side * edge, bottom), at(0, side * edge, lowTop), at(front, side * edge, lowTop), c,
      [nrm[0] * side, nrm[1] * side, 0]);
  }
  // opening reveal and floor through the portal's depth
  for (let i = 0; i + 1 < outline.length; i++) {
    const [l0, h0] = outline[i], [l1, h1] = outline[i + 1];
    const mid = [-(l0 + l1) / 2, m.height / 2 - (h0 + h1) / 2];
    const toward = [nrm[0] * mid[0], nrm[1] * mid[0], mid[1]];
    mesh.quad(at(front, l0, m.z + h0), at(front, l1, m.z + h1), at(0, l1, m.z + h1), at(0, l0, m.z + h0), shade(c, 0.8), toward);
  }
  mesh.quad(at(front, -hw, m.z), at(front, hw, m.z), at(0, hw, m.z), at(0, -hw, m.z), FLOOR.rail, [0, 0, 1]);
  // dressed stone jamb blocks and radial arch voussoirs projecting proud of the front face
  const rise = Math.min(hw, m.height * 0.45), spring = m.height - rise, proud = 0.04, band = 0.22;
  const courses = 5;
  for (const side of [-1, 1]) {
    for (let k = 0; k < courses; k++) {
      const h0 = m.z + spring * k / courses, h1 = m.z + spring * (k + 1) / courses;
      const l0 = side < 0 ? -hw - band : hw, l1 = side < 0 ? -hw : hw + band;
      box(front - proud, front, l0, l1, h0, h1, stones[(k + (side > 0 ? 1 : 0)) % 2]);
    }
  }
  for (let k = 0; k < ARCH_SEGMENTS; k++) {
    const a0 = Math.PI * (1 - k / ARCH_SEGMENTS), a1 = Math.PI * (1 - (k + 1) / ARCH_SEGMENTS);
    const key = k === (ARCH_SEGMENTS >> 1) - 1 || k === (ARCH_SEGMENTS >> 1);
    const dr = key ? band + 0.05 : band, col = stones[k % 2];
    const p = (s, i, a, d) => at(s, outline[i][0] + d * Math.cos(a), m.z + outline[i][1] + d * Math.sin(a));
    const midA = (a0 + a1) / 2, rad = [nrm[0] * Math.cos(midA), nrm[1] * Math.cos(midA), Math.sin(midA)];
    const t0 = [-nrm[0] * Math.sin(a0), -nrm[1] * Math.sin(a0), Math.cos(a0)];
    const t1 = [nrm[0] * Math.sin(a1), nrm[1] * Math.sin(a1), -Math.cos(a1)];
    mesh.quad(p(front - proud, k + 1, a0, 0), p(front - proud, k + 1, a0, dr), p(front - proud, k + 2, a1, dr), p(front - proud, k + 2, a1, 0), col, out);
    mesh.quad(p(front - proud, k + 1, a0, dr), p(front, k + 1, a0, dr), p(front, k + 2, a1, dr), p(front - proud, k + 2, a1, dr), col, rad);
    mesh.quad(p(front - proud, k + 1, a0, 0), p(front, k + 1, a0, 0), p(front, k + 2, a1, 0), p(front - proud, k + 2, a1, 0), shade(col, 0.8), rad.map((v) => -v));
    mesh.quad(p(front - proud, k + 1, a0, 0), p(front - proud, k + 1, a0, dr), p(front, k + 1, a0, dr), p(front, k + 1, a0, 0), shade(col, 0.9), t0);
    mesh.quad(p(front - proud, k + 2, a1, 0), p(front - proud, k + 2, a1, dr), p(front, k + 2, a1, dr), p(front, k + 2, a1, 0), shade(col, 0.9), t1);
  }
  if (!shed) {
    // SW exit: weathered stone coping cap on top of the low parapet
    box(front - 0.03, 0.03, -edge - 0.03, edge + 0.03, lowTop, lowTop + 0.07, PARK_COPING);
    return;
  }
  // NE Lötschberg facade rising above lowTop to 3.20 m, 0.30 m thick, with three recessed dark
  // arched blind windows (2.13–2.56 m), a pale inscription stone above them and a top coping
  const backWall = front + 0.30, { top } = m, sill = m.z + 2.13, winTop = m.z + 2.56;
  const winW = 0.24, winHw = winW / 2, winSpring = winTop - winHw, recess = 0.04;
  const centres = [-0.52, 0, 0.52];
  // back, sides and lower/upper wall strips of the facade above lowTop
  mesh.quad(at(backWall, -edge, lowTop), at(backWall, edge, lowTop), at(backWall, edge, top), at(backWall, -edge, top), c, back);
  for (const side of [-1, 1]) {
    mesh.quad(at(front, side * edge, lowTop), at(backWall, side * edge, lowTop), at(backWall, side * edge, top), at(front, side * edge, top), c,
      [nrm[0] * side, nrm[1] * side, 0]);
  }
  mesh.quad(at(front, -edge, lowTop), at(front, edge, lowTop), at(front, edge, sill), at(front, -edge, sill), c, out);
  mesh.quad(at(front, -edge, winTop), at(front, edge, winTop), at(front, edge, top), at(front, -edge, top), c, out);
  // solid piers between the three arched windows
  const piers = [[-edge, centres[0] - winHw], [centres[0] + winHw, centres[1] - winHw],
    [centres[1] + winHw, centres[2] - winHw], [centres[2] + winHw, edge]];
  for (const [l0, l1] of piers) mesh.quad(at(front, l0, sill), at(front, l1, sill), at(front, l1, winTop), at(front, l0, winTop), c, out);
  // each recessed black arched window: spandrels in the front wall, dark back panel, shaded reveal
  for (const lc of centres) {
    const arc = Array.from({ length: WINDOW_SEGMENTS + 1 }, (_, k) => {
      const a = Math.PI * (1 - k / WINDOW_SEGMENTS);
      return [lc + winHw * Math.cos(a), winSpring + winHw * Math.sin(a)];
    });
    const winOutline = [[lc - winHw, sill], ...arc, [lc + winHw, sill]];
    // spandrels from the semicircular arch up to winTop
    for (let k = 0; k < WINDOW_SEGMENTS; k++) {
      const [l0, h0] = arc[k], [l1, h1] = arc[k + 1];
      mesh.quad(at(front, l0, h0), at(front, l1, h1), at(front, l1, winTop), at(front, l0, winTop), c, out);
    }
    // dark back panel (rectangular bottom + arch fan)
    mesh.quad(at(front + recess, lc - winHw, sill), at(front + recess, lc + winHw, sill),
      at(front + recess, lc + winHw, winSpring), at(front + recess, lc - winHw, winSpring), PARK_WINDOW, out);
    const mid = at(front + recess, lc, winSpring);
    for (let k = 0; k < WINDOW_SEGMENTS; k++) {
      mesh.tri(mid, at(front + recess, ...arc[k]), at(front + recess, ...arc[k + 1]), [PARK_WINDOW, PARK_WINDOW, PARK_WINDOW], out);
    }
    // reveals round the recess (sill, sides and arch soffit)
    mesh.quad(at(front, lc - winHw, sill), at(front, lc + winHw, sill),
      at(front + recess, lc + winHw, sill), at(front + recess, lc - winHw, sill), shade(c, 0.9), [0, 0, 1]);
    for (let i = 0; i + 1 < winOutline.length; i++) {
      const [l0, h0] = winOutline[i], [l1, h1] = winOutline[i + 1];
      const toward = [nrm[0] * (lc - (l0 + l1) / 2), nrm[1] * (lc - (l0 + l1) / 2), winSpring - (h0 + h1) / 2];
      mesh.quad(at(front, l0, h0), at(front, l1, h1), at(front + recess, l1, h1), at(front + recess, l0, h0), shade(c, 0.72), toward);
    }
  }
  // pale stone inscription tablet above the windows, and top coping cap
  box(front - 0.015, front, -0.52, 0.52, m.z + 2.74, m.z + 3.02, PARK_TABLET);
  box(front - 0.04, backWall + 0.04, -edge - 0.04, edge + 0.04, top, top + 0.08, PARK_COPING);
}

// The tube from the mouth in to `depth`, its rings every RING m, its roof under the ground past
// `reach`; closed where it stops short of the other mouth's.
function tube(mesh, m, depth, reach, closed, ground) {
  const outline = profile(m.width, m.height, m.shape), floor = FLOOR[m.kind];
  const rings = [];
  for (let s = 0; ; s = Math.min(depth, s + RING)) {
    const p = along(m.samples, s), nrm = [-p.d[1], p.d[0]];
    // the roof kept under the ground, where there is ground (none under some buildings)
    let squash = 1;
    if (s > reach) {
      const lowest = Math.min(...outline.map(([l]) => ground.height(p.e + nrm[0] * l, p.n + nrm[1] * l)).filter(Number.isFinite));
      if (lowest - 0.15 < p.z + m.height) squash = Math.max(0.3, (lowest - 0.15 - p.z) / m.height);
    }
    const light = Math.max(DARK, Math.exp(-s / FADE));
    rings.push({ s, p, nrm, light, points: outline.map(([l, h]) => [p.e + nrm[0] * l, p.n + nrm[1] * l, p.z + h * squash]),
      floor: [-1, 1].map((side) => [p.e + nrm[0] * side * m.width / 2, p.n + nrm[1] * side * m.width / 2, p.z]) });
    if (s >= depth) break;
  }
  for (let r = 0; r + 1 < rings.length; r++) {
    const [a, b] = [rings[r], rings[r + 1]];
    const ca = shade(INSIDE, a.light), cb = shade(INSIDE, b.light);
    for (let i = 0; i + 1 < outline.length; i++) {
      // facing the tube's middle line
      const mid = [(a.points[i][0] + a.points[i + 1][0]) / 2, (a.points[i][1] + a.points[i + 1][1]) / 2, (a.points[i][2] + a.points[i + 1][2]) / 2];
      const toward = [a.p.e - mid[0], a.p.n - mid[1], a.p.z + m.height / 2 - mid[2]];
      mesh.quad(a.points[i], a.points[i + 1], b.points[i + 1], b.points[i], [ca, ca, cb, cb], toward);
      // and its outside, seen where the ground over it is thinner than the tube is high
      mesh.quad(a.points[i], a.points[i + 1], b.points[i + 1], b.points[i], CONCRETE, toward.map((v) => -v));
    }
    const fa = shade(floor, a.light), fb = shade(floor, b.light);
    mesh.quad(a.floor[0], a.floor[1], b.floor[1], b.floor[0], [fa, fa, fb, fb], [0, 0, 1]);
  }
  // where the ground was cut: walls beside it from under the road up to the lifted ground, and in a
  // closed tube across its far end (an open one leads on into the other mouth's)
  const lift = (q, h) => [q[0], q[1], h];
  for (let r = 0; r + 1 < rings.length && rings[r].s < reach; r++) {
    const [a, b] = [rings[r], rings[r + 1]];
    for (const [i, side] of [[0, -1], [1, 1]]) {
      const toward = [a.nrm[0] * side, a.nrm[1] * side, 0];
      mesh.quad(lift(a.floor[i], a.p.z - BURIED), lift(a.floor[i], a.p.z + m.height + m.slab),
        lift(b.floor[i], b.p.z + m.height + m.slab), lift(b.floor[i], b.p.z - BURIED), CONCRETE, toward);
    }
  }
  if (closed) {
    const end = along(m.samples, Math.min(reach, depth)), across = [-end.d[1] * m.width / 2, end.d[0] * m.width / 2];
    const corner = (side, h) => [end.e + across[0] * side, end.n + across[1] * side, h];
    mesh.quad(corner(-1, end.z), corner(1, end.z), corner(1, end.z + m.height + m.slab), corner(-1, end.z + m.height + m.slab), CONCRETE,
      [end.d[0], end.d[1], 0]);
    const last = rings[rings.length - 1], toward = [-last.p.d[0], -last.p.d[1], 0], black = [0, 0, 0];
    const centre = [last.p.e, last.p.n, last.p.z + m.height / 3];
    for (let i = 0; i + 1 < last.points.length; i++) mesh.tri(centre, last.points[i], last.points[i + 1], [black, black, black], toward);
    mesh.tri(centre, last.points[last.points.length - 1], last.points[0], [black, black, black], toward);
  }
}

// ---- all of it ----------------------------------------------------------------------------------

// The tunnels of `tunnels` (tiles/tunnels.json, parsed) at the city's ground `grounds`: cuts the
// ground in place (before finishGround) and returns the `mouths`, their portals and tubes as
// `buildings`, how many of the lines' mouths are where the survey has them (`fitted`; `surveyed`: tiles/tunnel-outlines.json,
// parsed), the ends without a mouth and why (`skipped`), and how many triangles were `cut`.
export function prepareTunnels(grounds, tunnels, origin, structures, tracks, surveyed = { outlines: [], lines: [] }) {
  const skipped = [], lines = [];
  const metres = (ring) => ring.map(([e, n]) => [e / 100, n / 100]);
  const outlines = surveyed.outlines.map((rings) => rings.map(metres));
  const add = (t, line) => {
    if (!SIZES[t.class]) { skipped.push(`${t.name || t.class}: no size for ${t.class}`); return; }
    const [width, height, shape, own] = SIZES[t.class];
    lines.push({ ...t, slab: SLAB, wall: WALL, wing: WING, parapet: PARAPET, open: OPEN, ...own, width, height, shape, line });
  };
  for (const t of tunnels) add(t, t.line.map(([e, n, z]) => [e / 10, n / 10, z / 100]));
  for (const t of surveyed.lines) add({ ...t, flat: true }, metres(t.line));
  const boxes = lines.map((t) => {
    const es = t.line.map((p) => p[0]), ns = t.line.map((p) => p[1]);
    return [Math.min(...es) - REACH - 20, Math.min(...ns) - REACH - 20, Math.max(...es) + REACH + 20, Math.max(...ns) + REACH + 20];
  });
  const ground = groundIndex(grounds, boxes), decks = structureIndex(structures, boxes);
  const ends = lines.flatMap((t) => [t.line[0], t.line[t.line.length - 1]].map((p) => ({ t, p })));
  const shared = (t, p) => !t.small && ends.some((o) => o.t !== t && Math.hypot(o.p[0] - p[0], o.p[1] - p[1]) < SHARED);
  // wherever a line goes from the open into the hill, at an end or along it (a tunnel that comes out
  // for a stretch, under a bridge or between two hills); not at an end that is another line's
  const found = [], deep = [];
  const nameOf = (t, p) => `${t.name || t.class} at ${Math.round(p.e + origin[0])}/${Math.round(p.n + origin[1])}`;
  for (const t of lines) {
    if (t.small) continue;   // as in the photos
    const samples = sample(t.line), close = outlines.filter((rings) => [0, 1].every((i) => {
      const line = t.line.map((p) => p[i]), ring = rings[0].map((p) => p[i]);
      return Math.min(...line) <= Math.max(...ring) && Math.max(...line) >= Math.min(...ring);
    }));
    if (t.flat) heightsOf(samples, close, ground);
    const own = surveyMouths(t, samples, samples.map((p) => ground.height(p.e, p.n) - p.z), close, ground);
    for (const { k, mouth, why } of own) {
      if (why) skipped.push(`${nameOf(t, samples[k])}: ${why}`);
      else found.push(mouth);
    }
  }
  const fitted = found.length, known = [...found];
  // but not the one at the other end of a short tunnel, which goes the other way
  const isKnown = (m) => known.some((o) => Math.hypot(m.e - o.e, m.n - o.n) < INSTEAD && m.d[0] * o.d[0] + m.d[1] * o.d[1] > -0.5);
  for (const t of lines) {
    if (t.flat) continue;
    const samples = sample(t.line), cover = samples.map((p) => ground.height(p.e, p.n) - p.z), last = samples.length - 1;
    const where = (k) => nameOf(t, samples[k]);
    const take = (k, dir) => {
      const m = findMouth(t, samples, cover, k, dir);
      if (!m.why && !t.small && isKnown(m)) return;
      // under a bridge the scan has (an underpass): its deck is over the opening
      const bridged = !m.why && m.samples.some((p) => p.s <= DEPTH && decks.heights(p.e, p.n).some((h) => h > p.z + 1 && h < p.z + t.height + 3));
      if (m.why || bridged) skipped.push(`${where(k)}: ${m.why ?? 'under a bridge'}`);
      else found.push(m);
    };
    for (const [k, dir] of [[0, 1], [last, -1]]) {
      if (shared(t, t.line[k ? t.line.length - 1 : 0])) continue;
      if (!t.small && cover[k] > OPEN && cover[k] <= DEEP) deep.push({ t, p: { ...samples[k], cover: cover[k] }, k, dir, take, where });
      else if (!inOpen(cover[k], t)) skipped.push(`${where(k)}: ${Number.isNaN(cover[k]) ? 'outside the ground' : `${Math.abs(cover[k]).toFixed(1)} m ${cover[k] > 0 ? 'under the ground' : 'over the ground, in the air'}`}`);
    }
    for (let k = 0; k <= last; k++) {
      if (!inOpen(cover[k], t)) continue;
      // the open stretch's own ends, into the hill, unless it reaches an end that is another line's
      const runFrom = (dir) => { let j = k; while (j - dir >= 0 && j - dir <= last && inOpen(cover[j - dir], t)) j -= dir; return j; };
      for (const dir of [1, -1]) {
        if (k + dir < 0 || k + dir > last || inOpen(cover[k + dir], t)) continue;
        const start = runFrom(dir), atEnd = start === 0 || start === last;
        if (atEnd ? shared(t, t.line[start ? t.line.length - 1 : 0]) : Math.abs(samples[k].s - samples[start].s) < OPEN_RUN) continue;
        take(k, dir);
      }
    }
  }
  // an end beside a mouth, deeper in than OPEN (a second track that ends a little further in), is one too
  for (const { t, p, k, dir, take, where } of deep) {
    if (found.some((o) => o.tunnel !== t && Math.hypot(o.e - p.e, o.n - p.n) < (o.tunnel.width + t.width) / 2 + NEIGHBOUR + 10)) take(k, dir);
    else skipped.push(`${where(k)}: ${p.cover.toFixed(1)} m under the ground`);
  }
  const mouths = joinMouths(found, tracks);
  const buildings = [];
  let cut = 0;
  for (const m of mouths) {
    // the mouths at the other end of the same stretch under the hill, if any
    m.others = mouths.filter((o) => o !== m && o.members.some((x) => m.members.some((y) => x.tunnel.line === y.tunnel.line && x.stretch && x.stretch === y.stretch)));
    // cut first, then measure the roof's room from the ground as it is now
    m.way = wayOf(m, ground);
    m.gap = gapOf(m, mouths);
    m.front = frontOf(m, ground);
    const c = cutGround(m, ground, grounds);
    cut += c.cut;
    m.reach = c.reach;
  }
  const after = groundIndex(grounds, boxes);
  const parkDoors = [];
  for (const m of mouths) {
    // the mouth at the other end, if any, takes the other half
    const both = m.others.length > 0;
    const depth = both && m.small ? m.length / 2 : Math.min(DEPTH, both ? m.length / 2 : m.length);   // a small one is seen through
    const mesh = new Mesh();
    // how high the portal stands and how far it reaches to each side
    m.top = m.z + m.height + m.slab + m.parapet;
    m.edge = m.width / 2 + m.wing;
    if (m.small && !m.shed) {
      // the mouth beside the shed stands proud of the shed's wall, as its Lötschberg portal does
      const shed = mouths.find((o) => o.shed && o.d[0] * m.d[0] + o.d[1] * m.d[1] > PARALLEL && Math.hypot(o.e - m.e, o.n - m.n) < 5) ?? null;
      if (shed) {
        const shedFace = (shed.e - m.e) * m.d[0] + (shed.n - m.n) * m.d[1] - shed.wall;
        m.wall = Math.max(m.wall, Math.min(m.front - 0.5, -shedFace + 0.12));
        m.top = m.z + 3.20;
        m.edge = m.width / 2 + 0.40;
      }
      parkPortal(mesh, m, shed, ground);
      parkDoors.push({
        e: +(m.e - m.d[0] * m.wall).toFixed(3),
        n: +(m.n - m.d[1] * m.wall).toFixed(3),
        z: +m.z.toFixed(3),
        d: m.d.map((v) => +v.toFixed(6)),
        w: m.width,
        h: m.height,
      });
    } else portal(mesh, m, ground);
    tube(mesh, m, depth, m.reach, depth < m.length / 2 || !both, after);
    buildings.push(mesh.building());
    m.depth = depth;
  }
  return { buildings, mouths, fitted, skipped, cut, origin, parkDoors };
}

// ---- what else stands in the tubes --------------------------------------------------------------

// Cut the buildings (as build.mjs makes them: x east, y up, z south, sRGBA colours) out of the
// tubes, in place: the scan's buildings over a tunnel reach down to the hill as it was, into the
// tube. What lies in a tube, up to its roof, is taken away, in pieces RING m long along it.
export function cutSolids(buildings, tunnels) {
  return cutOut(buildings, tunnels.mouths.flatMap((m) => {
    const out = [];
    for (let s = 0; s < m.depth; s += RING) {
      const a = along(m.samples, s), b = along(m.samples, Math.min(m.depth, s + RING));
      const len = Math.hypot(b.e - a.e, b.n - a.n);
      if (len < 1e-6) continue;
      const d = [(b.e - a.e) / len, (b.n - a.n) / len], hw = m.width / 2, reach = hw + len;
      const roof = (t) => a.z + (b.z - a.z) * t + m.height + m.slab;
      const local = (p) => [(p[0] - a.e) * d[0] + (p[1] - a.n) * d[1], (p[0] - a.e) * -d[1] + (p[1] - a.n) * d[0]];
      out.push({ box: [a.e - reach, a.n - reach, a.e + reach, a.n + reach, Math.max(roof(0), roof(1))],
        sides: [(p) => local(p)[0], (p) => len - local(p)[0], (p) => hw - local(p)[1], (p) => hw + local(p)[1],
          (p) => roof(local(p)[0] / len) - p[2]] });
    }
    return out;
  }));
}

// The walls, fences and hedges (source/barriers.py) give way, in place, to what is drawn at a mouth: the way in front of it, as
// far out as the ground is cut, its portal and the walls beside that way. The survey's outline of a wall goes on across
// an opening in it. What is higher stays: a railing on top, or the rest of a high wall.
export function cutFronts(barriers, tunnels) {
  return cutOut(barriers, tunnels.mouths.flatMap((m) => {
    const local = (p) => [(p[0] - m.e) * m.d[0] + (p[1] - m.n) * m.d[1], (p[0] - m.e) * -m.d[1] + (p[1] - m.n) * m.d[0]];
    const low = Math.min(m.z, lineAt(m, -m.front).z) - BURIED, hw = m.width / 2;
    // from s0 to s1 along the mouth's line and from l0 to l1 across it
    const piece = (s0, s1, l0, l1, top) => {
      const reach = Math.hypot(Math.max(-s0, s1), Math.max(-l0, l1));
      return { box: [m.e - reach, m.n - reach, m.e + reach, m.n + reach, top],
        sides: [(p) => local(p)[0] - s0, (p) => s1 - local(p)[0], (p) => local(p)[1] - l0, (p) => l1 - local(p)[1],
          (p) => top - p[2], (p) => p[2] - low] };
    };
    return [piece(-m.front, 0, -hw, hw, m.top + LIP), piece(-m.wall - BESIDE, BESIDE, -m.edge, m.edge, m.top + LIP),
      ...m.sides.map(({ side, s, t, top }) => piece(s, t, side < 0 ? -hw - BESIDE : hw, side < 0 ? -hw : hw + BESIDE, top + LIP))];
  }));
}

// Cut `pieces` of space out of the buildings, in place: each the inside of its `sides`, in a `box` [west, south, east,
// north, top]. Returns how many triangles were cut.
function cutOut(buildings, pieces) {
  let cut = 0;
  for (const g of buildings) {
    const near = pieces.filter(({ box }) => g.min[0] <= box[2] && g.max[0] >= box[0] && g.min[1] <= box[3] && g.max[1] >= box[1] && g.min[2] <= box[4]);
    if (!near.length) continue;
    const { position, colour, index } = g, keep = [], added = [];
    const corner = (i) => [position[3 * i], -position[3 * i + 2], position[3 * i + 1], ...colour.subarray(4 * i, 4 * i + 4)];
    for (let t = 0; t < index.length / 3; t++) {
      const tri = [0, 1, 2].map((k) => corner(index[3 * t + k]));
      const touching = near.filter(({ box }) => !tri.every((p) => p[0] < box[0]) && !tri.every((p) => p[0] > box[2])
        && !tri.every((p) => p[1] < box[1]) && !tri.every((p) => p[1] > box[3]) && !tri.every((p) => p[2] > box[4]));
      // the parts outside each piece in turn, each cut off by one of its sides; the rest is in it
      let parts = [tri];
      for (const { sides } of touching) {
        parts = parts.flatMap((poly) => {
          const outside = [];
          let rest = poly;
          for (const f of sides) {
            const piece = clip(rest, (p) => -f(p), betweenArrays);
            if (piece.length >= 3) outside.push(piece);
            rest = clip(rest, f, betweenArrays);
          }
          return rest.length >= 3 ? outside : [poly];
        });
      }
      if (parts.length === 1 && parts[0] === tri) { keep.push(index[3 * t], index[3 * t + 1], index[3 * t + 2]); continue; }
      cut++;
      for (const poly of parts) for (let i = 1; i + 1 < poly.length; i++) added.push(poly[0], poly[i], poly[i + 1]);
    }
    if (keep.length === index.length) continue;
    const base = position.length / 3;
    g.position = Float32Array.from([...position, ...added.flatMap((p) => [p[0], p[2], -p[1]])]);
    g.colour = Uint8Array.from([...colour, ...added.flatMap((p) => p.slice(3).map(Math.round))]);
    g.index = Uint32Array.from([...keep, ...added.map((_, i) => base + i)]);
  }
  return cut;
}

// ---- what runs through the tubes ----------------------------------------------------------------

// Lines of points (`first`: each line's first point and one more, the end; `points`: each one's east,
// north and height in cm from the city's origin; `seen`: whether the stretch from it is) shown where
// they lie in a tube, from AHEAD in front of its mouth to `past` m past its black end (which hides
// them), marked 2 inside a tube and 1 in front of it (the viewer's steam goes by that): on its floor, the
// track's or the road's height in swissTLM3D (OpenStreetMap's is a straight line from one end of the tunnel to the other), `lift(mouth)` over it; in front of the mouth on the
// line as the ground is cut down to it. `tunnels` is what prepareTunnels returned, `kinds` the tubes'
// that are taken.
function throughTubes({ first, points, seen }, tunnels, kinds, lift, past) {
  const tubes = tunnels.mouths.filter((m) => kinds.includes(m.kind)).map((m) => {
    const reach = Math.max(AHEAD, m.depth + past + RING) + m.width;
    return { m, box: [m.e - reach, m.n - reach, m.e + reach, m.n + reach] };
  });
  // a point going `dir` in a tube, `hidden` in the file: its height there and whether it is seen
  // (null: as in the file, just past where it is shown), or null
  const inTube = (e, n, zOn, dir, hidden) => {
    for (const { m, box } of tubes) {
      if (e < box[0] || e > box[2] || n < box[1] || n > box[3]) continue;
      const z = zOn - lift(m);
      // along the tube's line, to the nearest of its samples (straight on in front of the mouth)
      let best = { s: (e - m.e) * m.d[0] + (n - m.n) * m.d[1], l: Math.abs((e - m.e) * -m.d[1] + (n - m.n) * m.d[0]), z: m.z };
      if (best.s >= 0) {
        let nearest = Infinity;
        for (const p of m.samples) {
          if (p.s > m.depth + past + RING + STEP) break;
          const d = (e - p.e) ** 2 + (n - p.n) ** 2;
          if (d < nearest) { nearest = d; best = { s: p.s, l: Math.sqrt(d), z: p.z }; }
        }
      }
      // (OpenStreetMap's track and swissTLM3D's line are up to 1.5 m apart: one that pokes through the
      // wall is hidden behind it)
      if (best.s < -AHEAD || best.s > m.depth + past + RING || best.l > m.width / 2 + (m.small ? 0.2 : 1)) continue;
      // going its way there
      const way = best.s > 0 ? along(m.samples, best.s).d : m.d;
      if (Math.abs(dir[0] * way[0] + dir[1] * way[1]) < ALIGNED) continue;
      // in it, rather than over it (a track on the hill) or under it (a deeper tunnel). Where its
      // tunnel starts, OpenStreetMap's height is some metres off, the hill's: a track hidden there, or
      // at the mouth; one seen further in is on the ground over the tube
      const over = hidden || best.s < FRONT ? m.height + 1.5 : 1.5;
      if (z < best.z - 3 || z > best.z + over) continue;
      // in front, down on its way as the ground is cut down to it
      if (best.s < 0) return { z: zOn + Math.min(0, lineAt(m, best.s).z + lift(m) - zOn) * ease(m, best.s), seen: 1 };
      // past where it is shown: hidden, but the last stretch drawn goes on along the floor to it
      return { z: best.z + lift(m), seen: best.s > m.depth + past ? null : 2 };
    }
    return null;
  };
  const outFirst = [0], outPoints = [], outSeen = [];
  let shown = 0;
  for (let l = 0; l + 1 < first.length; l++) {
    let dir = [1, 0];   // of the last stretch with a length
    for (let i = first[l]; i < first[l + 1]; i++) {
      const p = [points[3 * i] / 100, points[3 * i + 1] / 100, points[3 * i + 2] / 100];
      const last = i + 1 === first[l + 1];
      const q = last ? p : [points[3 * i + 3] / 100, points[3 * i + 4] / 100, points[3 * i + 5] / 100];
      const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (length > 1e-6) dir = [(q[0] - p[0]) / length, (q[1] - p[1]) / length];
      const hidden = !seen[i];
      const near = tubes.some(({ box }) => Math.max(p[0], q[0]) >= box[0] && Math.min(p[0], q[0]) <= box[2]
        && Math.max(p[1], q[1]) >= box[1] && Math.min(p[1], q[1]) <= box[3]);
      if (!near) {
        outPoints.push(points[3 * i], points[3 * i + 1], points[3 * i + 2]);
        outSeen.push(seen[i]);
        continue;
      }
      // every RING m along it, so that the floor is followed; the heights in between
      // from its ends' as they are in a tube, not from the hill's top
      const steps = last ? 1 : Math.max(1, Math.ceil(length / RING));
      const [zp, zq] = [p, q].map((x) => inTube(x[0], x[1], x[2], dir, hidden)?.z ?? x[2]);
      const dense = [];
      for (let k = 0; k < steps; k++) {
        const f = k / steps, e = p[0] + (q[0] - p[0]) * f, n = p[1] + (q[1] - p[1]) * f, z = zp + (zq - zp) * f;
        dense.push({ e, n, z, t: inTube(e, n, z, dir, hidden) });
      }
      // of the points in between, those in a tube or next to one
      dense.forEach(({ e, n, z, t }, k) => {
        if (k && !t && !dense[k - 1].t && !(dense[k + 1]?.t ?? inTube(...q, dir, hidden))) return;
        if (t?.seen && hidden) shown++;
        outPoints.push(Math.round(e * 100), Math.round(n * 100), Math.round((t?.z ?? z) * 100));
        outSeen.push(t?.seen ?? seen[i]);
      });
    }
    outFirst.push(outPoints.length / 3);
  }
  return { first: Uint32Array.from(outFirst), points: Int32Array.from(outPoints), seen: Uint8Array.from(outSeen), shown };
}

const pad = (n) => Buffer.alloc(-n & 3);

// rails.bin (as build/rails.mjs reads it) with the tracks in the rail tunnels' tubes, up to their
// black ends.
export function railsInTubes(rails, tunnels) {
  const { head, first, meta, points, seen } = rails;
  const r = throughTubes({ first, points, seen }, tunnels, ['rail'], () => 0, 0);
  const data = Buffer.concat([writeHead('CRAL', 1, { ...head, points: r.seen.length }), Buffer.from(r.first.buffer), meta,
    Buffer.from(r.points.buffer), Buffer.from(r.seen)]);
  return { data, shown: r.shown };
}

// transit.bin (source/transit.py) with the vehicles' ways into the tubes, the trains on their rails
// (`railTop` over the floor), on VEHICLE m past the black end, so that it hides each car going in.
export function transitInTubes(buffer, tunnels, railTop) {
  const { head, at } = readHead(buffer, 'CTRN', 1, tunnels.origin);
  const firstAt = at + 4 * head.calendars * Math.ceil(head.days / 32), pointsAt = firstAt + 4 * (head.hops + 1);
  const seenAt = pointsAt + 12 * head.points, restAt = seenAt + head.points + (-head.points & 3);
  const lines = { first: copy(Uint32Array, buffer, firstAt, head.hops + 1), points: copy(Int32Array, buffer, pointsAt, 3 * head.points),
    seen: buffer.subarray(seenAt, seenAt + head.points) };
  const r = throughTubes(lines, tunnels, ['rail', 'road'], (m) => (m.kind === 'rail' && !m.small ? railTop : 0), VEHICLE);
  const data = Buffer.concat([writeHead('CTRN', 1, { ...head, points: r.seen.length }), buffer.subarray(at, firstAt), Buffer.from(r.first.buffer),
    Buffer.from(r.points.buffer), Buffer.from(r.seen), pad(r.seen.length), buffer.subarray(restAt)]);
  return { data, shown: r.shown };
}
