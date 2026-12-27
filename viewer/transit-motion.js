const DWELL = { bus: 15, tram: 20, rail: 30 };      // s at a stop the timetable gives one time for
const ACCEL = { bus: 1.0, tram: 1.0, rail: 0.6 };   // m/s², starting and braking
const FAST = { bus: 14, tram: 14, rail: 30 };       // m/s: before a hop gets faster, the stands round it get shorter
const SHORT_DWELL = 5;    // s, the shortest they get
// The timetable gives whole minutes. The s into its minute that a trip leaves its first stop, and
// reaches its last one, and how early and how late instead where its hops would be too fast.
const LEAVE = 40, EARLY = 5;
const REACH = 20, LATE = 55;
const SAME_PLACE = 5;     // m from where a trip ends to where the next one starts, if one vehicle can run both
const BEYOND = 150;       // m of way kept before the first stop and after the last, where half a train stands
const SEGMENT_STEP = 32;  // metres between entries in the route index

// How long a pattern's trips are shown, in s from the trip's start: at their last stop, their doors
// open, until its minute is over.
export function tripDuration(t, p) {
  return t.stopTimes[2 * (t.stopFirst[p + 1] - 1)] + 60;
}

// Which of the trips in `list` go on as another one, as a Map: one of the same line that starts at
// their last stop in the minute they are due there. The two would stand in one place.
export function successors(t, list) {
  const at = (i) => [t.points[3 * i] / 100, t.points[3 * i + 1] / 100];
  const line = (i) => t.patMeta[2 * t.trips[4 * i]];
  const starts = new Map(), next = new Map();
  for (const i of list) {
    const s = t.trips[4 * i + 2];
    if (!starts.has(s)) starts.set(s, []);
    starts.get(s).push(i);
  }
  for (const i of list) {
    const last = t.stopFirst[t.trips[4 * i] + 1] - 1, end = t.hopFirst[t.stopHop[last - 1] + 1] - 1;
    if (!t.seen[end]) continue;
    const [x, y] = at(end);
    const j = starts.get(t.trips[4 * i + 2] + t.stopTimes[2 * last])?.find((j) => {
      const [x1, y1] = at(t.hopFirst[t.stopHop[t.stopFirst[t.trips[4 * j]]]]);
      return j !== i && line(j) === line(i) && Math.hypot(x1 - x, y1 - y) < SAME_PLACE;
    });
    if (j !== undefined) next.set(i, j);
  }
  return next;
}

// The route and its timing are shared by all trips of one timetable pattern.
export function tripPattern(data, p, mode) {
  const path = patternPath(data, p);
  return { path, hops: schedule(data, p, path, mode) };
}

// a hop's last point (end 1) or its first (-1), and which way the hop runs there, over a metre or more
const endOf = (t, h, end) => (end > 0 ? t.hopFirst[h + 1] - 1 : t.hopFirst[h]);
const apart = (t, i, j) => [(t.points[3 * j] - t.points[3 * i]) / 100, (t.points[3 * j + 1] - t.points[3 * i + 1]) / 100];
function heading(t, h, end) {
  const i = endOf(t, h, end), stop = endOf(t, h, -end);
  let j = i, d = [0, 0];
  while (j !== stop && Math.hypot(...d) < 1) d = apart(t, j -= end, i);
  return d.map((x) => end * x / (Math.hypot(...d) || 1));
}

// The points of the way past hop h's last point (end 1), or back from its first (-1), up to BEYOND m:
// along the longest hop that goes on from there without a turn. None without one, or out of sight.
function beyond(t, h, end) {
  const at = endOf(t, h, end), [x, y] = heading(t, h, end);
  let best = [], length = 0;
  for (let k = 0; t.seen[at] && k + 1 < t.hopFirst.length; k++) {
    let i = endOf(t, k, -end), d = 0;
    if (Math.abs(t.points[3 * i] - t.points[3 * at]) > 50 || Math.abs(t.points[3 * i + 1] - t.points[3 * at + 1]) > 50) continue;   // cm
    const [x1, y1] = heading(t, k, -end);
    if (x * x1 + y * y1 < 0.7) continue;
    const list = [];
    while (i !== endOf(t, k, end) && d < BEYOND) { d += Math.hypot(...apart(t, i, i += end)); list.push(i); }
    if (d > length) [best, length] = [list, d];
  }
  return best;
}

// a pattern's way as one line, with what is beyond its first and last stop: its points (m from the
// origin), the distance to each, whether each stretch is to be seen, and the distance to each of
// its stops
function patternPath(t, p) {
  const s0 = t.stopFirst[p], s1 = t.stopFirst[p + 1];
  const at = beyond(t, t.stopHop[s0], -1).reverse(), stops = [at.length];
  for (let s = s0; s < s1 - 1; s++) {
    const h = t.stopHop[s];
    for (let i = t.hopFirst[h] + (s > s0 ? 1 : 0); i < t.hopFirst[h + 1]; i++) at.push(i);
    stops.push(at.length - 1);
  }
  at.push(...beyond(t, t.stopHop[s1 - 2], 1));
  const n = at.length, xyz = new Float64Array(3 * n), seen = new Uint8Array(n), dist = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) xyz[3 * i + k] = t.points[3 * at[i] + k] / 100;
    seen[i] = t.seen[at[i]];
    if (i) dist[i] = dist[i - 1] + Math.hypot(xyz[3 * i] - xyz[3 * i - 3], xyz[3 * i + 1] - xyz[3 * i - 2], xyz[3 * i + 2] - xyz[3 * i - 1]);
  }
  // Each frame looks up the centre of every vehicle and both ends of each visible
  // body. Start at the segment crossing the preceding index mark on this route.
  const segment = new (n <= 65536 ? Uint16Array : Uint32Array)(Math.ceil(dist[n - 1] / SEGMENT_STEP));
  for (let k = 0, i = 0; k < segment.length; k++) {
    while (dist[i + 1] <= k * SEGMENT_STEP) i++;
    segment[k] = i;
  }
  return { segment, xyz, seen, dist, stops: stops.map((i) => dist[i]) };
}

// the least time from stop to stop over L m at up to v m/s
const hopTime = (L, v, a) => (L * a > v * v ? L / v + v / a : 2 * Math.sqrt(L / a));

// When each hop of a pattern moves (t0 to t1 in s from the trip's start, from d0 to d1 m).
// The timetable gives whole minutes: a vehicle due at 8:01 leaves some time in that minute. Within
// each stop's minute, the times that make the speed most even: each stop is moved, a few dozen
// rounds, to where its neighbours put it by the time both hops take at one speed, with the starting,
// the braking and the stand. Two hops of one minute and two then take a minute and a half each,
// rather than one rushed and one crawled. Where a hop is still too fast, the stands before and
// after it are shortened, and the trip leaves its first stop earlier in the minute or reaches its
// last later.
function schedule(t, p, path, mode) {
  const s0 = t.stopFirst[p], n = t.stopFirst[p + 1] - s0, D = path.stops, a = ACCEL[mode];
  // each stop's departure (the last one's arrival) within its minute, from `low`, and how long the
  // vehicle has stood there by then: the wait the timetable gives, else DWELL
  const low = [], stand = [], least = [];
  for (let k = 0; k < n; k++) {
    const arr = t.stopTimes[2 * (s0 + k)], dep = t.stopTimes[2 * (s0 + k) + 1], end = k === 0 || k === n - 1;
    low.push(k === n - 1 ? arr : dep);
    stand.push(end ? 0 : dep - arr || DWELL[mode]);
    least.push(end ? 0 : dep - arr || SHORT_DWELL);
  }
  const tau = low.map((x, k) => x + (k === 0 ? LEAVE : k === n - 1 ? REACH : 30));
  const time = (k) => tau[k + 1] - stand[k + 1] - tau[k];   // of hop k
  const ROUNDS = 40;
  for (let round = 0; round < ROUNDS; round++) {
    for (let k = 1; k < n - 1; k++) {
      const before = D[k] - D[k - 1], after = D[k + 1] - D[k], both = time(k - 1) + time(k);
      if (before + after <= 0) continue;
      // the one speed at which the two hops take `both` (the nearest to it if they can't)
      const v = Math.max(both - Math.sqrt(Math.max(both * both - 8 * (before + after) / a, 0)), 1) * a / 4;
      const first = hopTime(before, v, a), second = hopTime(after, v, a);
      const at = tau[k - 1] + both * first / (first + second) + stand[k];
      tau[k] = Math.min(Math.max(at, low[k]), low[k] + 59);
    }
    if (round < ROUNDS / 4) continue;
    for (let k = 0; k < n - 1; k++) {
      if (time(k) >= hopTime(D[k + 1] - D[k], FAST[mode], a)) continue;
      for (const i of [k, k + 1]) stand[i] = Math.max(stand[i] - 1, least[i]);
      if (k === 0) tau[0] = Math.max(tau[0] - 2, low[0] + EARLY);
      if (k === n - 2) tau[n - 1] = Math.min(tau[n - 1] + 2, low[n - 1] + LATE);
    }
  }
  const hops = [];
  for (let k = 0; k < n - 1; k++) {
    const t0 = tau[k], dt = Math.max(time(k), 1), L = D[k + 1] - D[k];
    // cruising speed so that starting and braking at a and cruising cover L in dt
    const disc = a * a * dt * dt - 4 * a * L;
    const v = disc > 0 ? (a * dt - Math.sqrt(disc)) / 2 : 2 * L / dt;
    hops.push({ t0, t1: t0 + dt, d0: D[k], d1: D[k + 1], v, a: disc > 0 ? a : v / (dt / 2) });
  }
  return hops;
}

// What a vehicle does at s s into its trip: stands at a stop (`since` it stopped, `until` it
// leaves; Infinity before its first stop's time and at its last) or drives (since it left, until
// it arrives, and whether it brakes).
export function phase(hops, s) {
  if (!hops.length) return { stand: true, since: Infinity, until: Infinity, braking: false };
  const k = hopAt(hops, s), h = hops[k];
  if (s < h.t0) return { stand: true, since: Infinity, until: h.t0 - s, braking: false };
  if (s >= h.t1) return { stand: true, since: s - h.t1, until: k + 1 < hops.length ? hops[k + 1].t0 - s : Infinity, braking: false };
  return { stand: false, since: s - h.t0, until: h.t1 - s, braking: h.t1 - s < h.v / h.a };
}

// the last hop that starts at s or before, else the first
function hopAt(hops, s) {
  let lo = 0, hi = hops.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (hops[m].t0 <= s) lo = m; else hi = m - 1; }
  return lo;
}

export function distanceAt(hops, s) {
  if (!hops.length) return 0;
  const h = hops[hopAt(hops, s)];
  if (s <= h.t0) return h.d0;
  if (s >= h.t1) return h.d1;
  // Starting and braking take ta = v / a each, the speed rising (falling) along half a cosine
  // rather than a straight line: the same time and distance as at a steady a, but the push eased
  // in and out as a driver does (no jolt at the start of braking or at the stop), at most π/2 a.
  const tau = s - h.t0, ta = h.v / h.a, dt = h.t1 - h.t0;
  const ramp = (t) => 0.5 * h.v * (t - ta / Math.PI * Math.sin(Math.PI * t / ta));
  let d;
  if (tau < ta) d = ramp(tau);
  else if (tau > dt - ta) d = (h.d1 - h.d0) - ramp(dt - tau);
  else d = 0.5 * h.v * ta + h.v * (tau - ta);
  return h.d0 + Math.min(Math.max(d, 0), h.d1 - h.d0);
}

// the point at distance d along a path, beyond its ends straight on; and whether it is seen, there as
// the end is: 0, 1, or 2 in a tunnel's tube (build/tunnels.mjs)
export function pointAt(path, d, out) {
  const { xyz, dist } = path, n = dist.length;
  let i;
  if (n < 2) { out.set(xyz[0], xyz[1], xyz[2]); return path.seen[0]; }
  if (d <= 0) i = 0;
  else if (d >= dist[n - 1]) i = n - 2;
  else {
    i = path.segment[Math.floor(d / SEGMENT_STEP)];
    while (dist[i + 1] <= d) i++;
  }
  const len = dist[i + 1] - dist[i] || 1, f = (d - dist[i]) / len;
  out.set(xyz[3 * i] + (xyz[3 * i + 3] - xyz[3 * i]) * f, xyz[3 * i + 1] + (xyz[3 * i + 4] - xyz[3 * i + 1]) * f,
    xyz[3 * i + 2] + (xyz[3 * i + 5] - xyz[3 * i + 2]) * f);
  return path.seen[i + 1] && path.seen[i];
}
