// The switches of the railway tracks, for rails.js. The map has a switch as a point where one track leaves
// another; two whole tracks drawn there lie on each other. Here is worked out what a switch has instead:
// - blades: where the two tracks' rails are still closer than a rail is wide, the inner one of each pair
//   isn't there yet, and then grows from a point;
// - the frog, where the two inner rails cross: a gap in each for the other's wheels, the wing rails beside
//   its nose, and across from it a check rail inside each outer rail;
// - long sleepers under both tracks, square to the main one, until they are far enough apart for their own.
// A run (rails.js) gets `rails`, for each of its rails the parts of it [from, to, taper at the start and at
// the end] in m along it, `ties`, where its sleepers are longer, or (none) another track's, and the switch's
// `extra` rails as runs of their own.

const WIDTH = 0.072;       // m, a rail's head
const FLANGE = 0.048;      // m between a rail and what is beside it, for the wheels' flanges
const CHECK = 3.6, WING = 1.6, FLARE = 0.05;   // m: a check rail's length, a wing rail's past the frog, how far their ends turn out
const APART = 1.95;        // m from one track's middle to the other's from which each has its own sleepers
const LONGEST = 45;        // m of a track looked along
const STEP = 0.6;          // m between the points the tracks are compared at
const LEAST = 0.02;        // of a turn: less isn't a switch but the same way twice

const lerp = (a, b, t) => a + (b - a) * t;

// the point at d m along a run, with its way to the right (a unit vector)
export function along(run, d) {
  const { p, dist } = run, n = dist.length;
  let lo = 0, hi = n - 2;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (dist[m] <= d) lo = m; else hi = m - 1; }
  const len = dist[lo + 1] - dist[lo] || 1, t = (d - dist[lo]) / len, at = [0, 1, 2].map((k) => lerp(p[3 * lo + k], p[3 * lo + 3 + k], t));
  return { at, right: [(p[3 * lo + 4] - p[3 * lo + 1]) / len, -(p[3 * lo + 3] - p[3 * lo]) / len] };
}

// where a point is seen from a run: m along it (between lo and hi) and to the right of it
export function beside(run, [x, y], lo, hi) {
  const { p, dist } = run;
  let bestD = 0, bestOff = Infinity, bestFar2 = Infinity;
  for (let i = 0, n = dist.length - 1; i < n; i++) {
    const d0 = dist[i], d1 = dist[i + 1];
    if (d1 < lo - 1 || d0 > hi + 1) continue;
    const i3 = 3 * i, ax = p[i3], ay = p[i3 + 1];
    const dx = p[i3 + 3] - ax, dy = p[i3 + 4] - ay, len2 = dx * dx + dy * dy;
    if (len2 < 1e-8) continue;
    let t = ((x - ax) * dx + (y - ay) * dy) / len2;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const ex = x - ax - dx * t, ey = y - ay - dy * t, far2 = ex * ex + ey * ey;
    if (far2 < bestFar2) {
      bestFar2 = far2;
      bestD = d0 + (d1 - d0) * t;
      bestOff = (ex * dy - ey * dx) / Math.sqrt(len2);
    }
  }
  return { d: bestD, off: bestOff, far: Math.sqrt(bestFar2) };
}

// A run from points: [east, north, height], as rails.js makes them.
export function runOf(points) {
  const n = points.length, p = new Float64Array(points.flat()), right = new Float32Array(2 * n), dist = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = points[Math.max(i - 1, 0)], b = points[Math.min(i + 1, n - 1)], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    right[2 * i] = (b[1] - a[1]) / len;
    right[2 * i + 1] = -(b[0] - a[0]) / len;
    if (i) dist[i] = dist[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return { p, right, dist };
}

// The part of a run from a to b m along it, its ends' ways to the right interpolated.
export function part(run, a, b) {
  const { p, right, dist } = run, points = [], sides = [], at = [];
  const add = (d) => {
    let i = 0;
    while (i < dist.length - 2 && dist[i + 1] <= d) i++;
    const t = (d - dist[i]) / (dist[i + 1] - dist[i] || 1);
    for (let k = 0; k < 3; k++) points.push(lerp(p[3 * i + k], p[3 * i + 3 + k], t));
    for (let k = 0; k < 2; k++) sides.push(lerp(right[2 * i + k], right[2 * i + 2 + k], t));
    at.push(d);
  };
  add(a);
  for (let i = 0; i < dist.length; i++) if (dist[i] > a + 0.01 && dist[i] < b - 0.01) {
    points.push(p[3 * i], p[3 * i + 1], p[3 * i + 2]); sides.push(right[2 * i], right[2 * i + 1]); at.push(dist[i]);
  }
  add(b);
  return { ...run, p: Float64Array.from(points), right: Float32Array.from(sides), dist: Float64Array.from(at) };
}

// The two tracks that part at each point where three meet, the main one first.
function partings(runs, takes) {
  const nodes = new Map();
  for (const run of runs) {
    if (!takes(run)) continue;
    const n = run.dist.length;
    for (const i of [0, n - 1]) {
      const key = `${Math.round(run.p[3 * i] * 50)},${Math.round(run.p[3 * i + 1] * 50)}`;
      if (!nodes.has(key)) nodes.set(key, []);
      const from = run.dist[i], way = i ? -1 : 1, reach = Math.min(LONGEST, run.dist[n - 1] - run.dist[0]);
      const a = along(run, from).at, b = along(run, from + way * Math.min(4, reach)).at, len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      nodes.get(key).push({ run, from, way, reach, out: [(b[0] - a[0]) / len, (b[1] - a[1]) / len] });
    }
  }
  const found = [];
  for (const ends of nodes.values()) {
    if (ends.length !== 3) continue;
    const dot = (a, b) => a.out[0] * b.out[0] + a.out[1] * b.out[1];
    // the two that go the same way part; the third is the track they come from
    const [a, b, stem] = [[0, 1, 2], [0, 2, 1], [1, 2, 0]].map((o) => o.map((k) => ends[k])).sort((p, q) => dot(q[0], q[1]) - dot(p[0], p[1]))[0];
    if (dot(a, b) < 0.7 || dot(a, stem) > -0.7 || dot(b, stem) > -0.7 || a.run.gauge !== b.run.gauge) continue;
    const main = a.run.rank !== b.run.rank ? a.run.rank < b.run.rank : dot(a, stem) <= dot(b, stem);
    found.push(main ? [a, b] : [b, a]);
  }
  return found;
}

// Works the switches into the runs; `layout` gives a run's rails (rails.js), `takes` whether a run has any.
export function switches(runs, layout, takes) {
  const extra = [];
  for (const [main, side] of partings(runs, takes)) {
    const { rails: [, g], scale } = layout(main.run), M = main.run, B = side.run;
    // how far the side track is from the main one, at steps along it
    const lo = Math.min(main.from, main.from + main.way * main.reach), hi = Math.max(main.from, main.from + main.way * main.reach);
    const steps = [];
    for (let s = 0; s <= side.reach; s += STEP * Math.max(scale, 0.4)) {
      const d = side.from + side.way * s, { d: m, off, far } = beside(M, along(B, d).at, lo, hi);
      if (steps.length && far > Math.abs(off) + 0.3) break;   // past the main track's end
      steps.push({ s, d, m, off: off * main.way });
      if (Math.abs(off) > 2.6 * g + 1) break;
    }
    const last = steps.at(-1), hand = Math.sign(last?.off);
    if (!last || Math.abs(last.off) < LEAST || steps.length < 4) continue;
    // m along each track where they are that far apart
    const where = (off) => {
      const i = steps.findIndex((x) => x.off * hand >= off);
      if (i < 0) return null;
      if (i === 0) return { s: 0, d: steps[0].d, m: main.from };
      const [a, b] = [steps[i - 1], steps[i]], t = (off - a.off * hand) / (b.off * hand - a.off * hand || 1);
      return { s: lerp(a.s, b.s, t), d: lerp(a.d, b.d, t), m: lerp(a.m, b.m, t) };
    };
    // a track's rail on that side of it, looking away from the switch (rails: left, right as the run goes)
    const railOf = ({ way }, handed) => (handed * way > 0 ? 1 : 0);
    const cut = (end, handed, from, to, taper = 0) => {
      ((end.run.cuts ??= [[], []])[railOf(end, handed)]).push([Math.min(from, to), Math.max(from, to), end.way * taper]);
    };
    // the blades: the main track's rail on the side the other goes off to, and the other's far one
    const point = where(0.35 * WIDTH * scale), full = where(1.25 * WIDTH * scale);
    if (!point || !full) continue;
    cut(main, hand, main.from, point.m, Math.abs(full.m - point.m));
    cut(side, -hand, side.from, point.d, Math.abs(full.d - point.d));
    // the frog, where those two cross
    const gap = (FLANGE + WIDTH) * scale, throat = where(2 * g - gap), nose = where(2 * g + 0.35 * WIDTH * scale), thick = where(2 * g + 1.1 * WIDTH * scale);
    if (throat && nose && thick) {
      cut(main, hand, throat.m, nose.m, Math.abs(thick.m - nose.m));
      cut(side, -hand, throat.d, nose.d, Math.abs(thick.d - nose.d));
      // a rail beside a track's: `at` m to its right looking away from the switch, turned out by FLARE at its ends
      const beam = (end, from, length, at, flareStart, flareEnd) => {
        const points = [], n = 8;
        for (let i = 0; i <= n; i++) {
          const d = from + end.way * length * i / n, lo2 = Math.min(end.from, end.from + end.way * end.reach), hi2 = Math.max(end.from, end.from + end.way * end.reach);
          const q = along(end.run, Math.min(hi2, Math.max(lo2, d)));
          const flare = (i === 0 ? flareStart : i === n ? flareEnd : 0) * FLARE * scale, x = (at + flare) * end.way;
          points.push([q.at[0] + q.right[0] * x, q.at[1] + q.right[1] * x, q.at[2]]);
        }
        extra.push({ ...runOf(points), gauge: end.run.gauge, rank: end.run.rank, line: end.run.line, single: true });
      };
      // the wings: each inner rail goes on beside the other track's past the nose
      const wing = WING * Math.max(scale, 0.4), check = CHECK * Math.max(scale, 0.4);
      beam(side, throat.d, Math.abs(nose.d - throat.d) + wing, -hand * (g - gap), 0, hand);
      beam(main, throat.m, Math.abs(nose.m - throat.m) + wing, hand * (g - gap), 0, -hand);
      // the check rails, inside the two outer rails across from the nose
      beam(main, nose.m - main.way * check * 0.55, check, -hand * (g - gap), hand, hand);
      beam(side, nose.d - side.way * check * 0.55, check, hand * (g - gap), -hand, -hand);
    }
    // the sleepers
    const apart = where(APART * (scale < 1 ? 0.24 : g / 0.753)) ?? last;
    const reach = steps.filter((x) => x.s <= apart.s + 1e-6).map((x) => [x.m, x.off * main.way]);
    (M.ties ??= []).push({ from: Math.min(main.from, apart.m), to: Math.max(main.from, apart.m), reach: reach.sort((p, q) => p[0] - q[0]) });
    (B.ties ??= []).push({ from: Math.min(side.from, apart.d), to: Math.max(side.from, apart.d), none: true, over: M });
  }
  // what is left of each rail
  for (const run of runs) {
    if (!run.cuts) continue;
    const a = run.dist[0], b = run.dist.at(-1);
    run.rails = run.cuts.map((cuts) => {
      const parts = [];
      let from = a, taper = 0;
      for (const [lo, hi, t] of cuts.sort((p, q) => p[0] - q[0])) {
        if (lo - from > 0.05) parts.push([from, lo, taper, t < 0 ? -t : 0]);
        if (hi > from) { from = hi; taper = t > 0 ? t : 0; }
      }
      if (b - from > 0.05) parts.push([from, b, taper, 0]);
      return parts;
    });
  }
  return extra;
}

// How much further a run's sleeper at d m reaches towards a track that leaves it (to the right > 0), or null
// where the sleepers are the other track's.
export function tie(run, d) {
  for (const t of run.ties ?? []) {
    if (d < t.from - 1e-6 || d > t.to + 1e-6) continue;
    if (t.none) return null;
    const i = t.reach.findIndex(([m]) => m >= d);
    if (i <= 0) return t.reach[Math.max(i, 0)][1];
    const [[m0, o0], [m1, o1]] = [t.reach[i - 1], t.reach[i]];
    return lerp(o0, o1, (d - m0) / (m1 - m0 || 1));
  }
  return 0;
}
