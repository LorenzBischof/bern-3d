// Things that two sources both draw. swissBUILDINGS3D has some of the city of Bern's structures
// (source/bernstructures.py) as buildings of its own, and the city's model some buildings as part
// of a structure: a canopy as a slab without its supports, rooms in a bridge's abutment as boxes, a
// bridge's end with the houses on it. A building is drawn twice when at least SHARE of the points
// on its triangles, some STEP apart, have a point of a structure's within NEAR: the two sources'
// surfaces lie up to some 0.6 m apart where they draw the same thing (as the shelters,
// source/bernshelters.py), while a building beside, under or on a bridge has up to a quarter of its
// points so near, not most. Which source has it in more detail differs from one to the next (the
// city's canopy has its supports, swissBUILDINGS3D's houses their roofs), so the one with more
// triangles there is kept: the building, or the structure's triangles on it (those with their
// corners and middle within NEAR of the building's surface, but for what it stands on).
const NEAR = 1.2;   // m
const SHARE = 0.5;
const STEP = 0.5;   // m

// Points some STEP apart on the triangles `index` of `position` (x, y, z triples), as a flat array.
function surfacePoints(position, index) {
  const out = [];
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t], index[t + 1], index[t + 2]].map((v) => [position[3 * v], position[3 * v + 1], position[3 * v + 2]]);
    const u = b.map((v, k) => v - a[k]), w = c.map((v, k) => v - a[k]);
    const m = Math.max(2, Math.floor(Math.max(Math.hypot(...u), Math.hypot(...w)) / STEP) + 1);
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < m - i; j++) {
        const s = (i + 1 / 3) / m, r = (j + 1 / 3) / m;
        out.push(a[0] + s * u[0] + r * w[0], a[1] + s * u[1] + r * w[1], a[2] + s * u[2] + r * w[2]);
      }
    }
  }
  return out;
}

// The points in cells of NEAR, so that a point's neighbours within NEAR are in the 27 cells round it, and the
// box they are in. A cell's key is one number, its place in each direction in SIDE steps from the middle.
const SIDE = 2 ** 17;   // cells, 157 km
const key = (i, j, k) => ((i + SIDE / 2) * SIDE + j + SIDE / 2) * SIDE + k + SIDE / 2;
const cellOf = (v) => Math.floor(v / NEAR);
function grid(points) {
  const cells = new Map(), min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let p = 0; p < points.length; p += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], points[p + k]);
      max[k] = Math.max(max[k], points[p + k]);
    }
    const at = key(cellOf(points[p]), cellOf(points[p + 1]), cellOf(points[p + 2])), cell = cells.get(at);
    if (cell) cell.push(points[p], points[p + 1], points[p + 2]);
    else cells.set(at, [points[p], points[p + 1], points[p + 2]]);
  }
  return { cells, min, max };
}

function near({ cells, min, max }, x, y, z) {
  if (x < min[0] - NEAR || x > max[0] + NEAR || y < min[1] - NEAR || y > max[1] + NEAR || z < min[2] - NEAR || z > max[2] + NEAR) return false;
  const i = cellOf(x), j = cellOf(y), k = cellOf(z);
  for (let di = -1; di <= 1; di++) {
    for (let dj = -1; dj <= 1; dj++) {
      for (let dk = -1; dk <= 1; dk++) {
        const cell = cells.get(key(i + di, j + dj, k + dk));
        if (!cell) continue;
        for (let p = 0; p < cell.length; p += 3) {
          if ((cell[p] - x) ** 2 + (cell[p + 1] - y) ** 2 + (cell[p + 2] - z) ** 2 <= NEAR * NEAR) return true;
        }
      }
    }
  }
  return false;
}

const overlap = (a, b) => [0, 1, 2].every((k) => a.min[k] - NEAR <= b.max[k] && b.min[k] - NEAR <= a.max[k]);

// The structure's triangles (of `solid` or `sheet`) with their corners and middle near `cells`,
// but for the deck or ground it stands on: what faces up within FOOT of the building's foot `low`.
const FOOT = 1.0;   // m
function trianglesOn(s, part, cells, low) {
  const out = [], p = s.position, t = s[part];
  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = [t[i], t[i + 1], t[i + 2]];
    const u = [0, 1, 2].map((k) => p[3 * b + k] - p[3 * a + k]), v = [0, 1, 2].map((k) => p[3 * c + k] - p[3 * a + k]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const up = Math.abs(n[1]) > 0.7 * Math.hypot(...n);
    if (up && Math.max(p[3 * a + 1], p[3 * b + 1], p[3 * c + 1]) < low + FOOT) continue;
    const mid = [0, 1, 2].map((k) => (p[3 * a + k] + p[3 * b + k] + p[3 * c + k]) / 3);
    if ([a, b, c].every((v) => near(cells, p[3 * v], p[3 * v + 1], p[3 * v + 2])) && near(cells, ...mid)) out.push(i);
  }
  return out;
}

// Of the buildings (as buildings.mjs's `building` makes them) that a structure (its `structure`) draws
// too, those that have less detail there, as a Set; from the structures, the triangles on the
// others are taken out in place. Returns how many of each.
export function drawnTwice(buildings, structures) {
  const cells = new Map(), worse = new Set();
  let cut = 0;
  for (const b of buildings) {
    const under = structures.filter((s) => overlap(b, s));
    if (!under.length) continue;
    const points = surfacePoints(b.position, b.index);
    let on = 0;
    for (let p = 0; p < points.length; p += 3) {
      if (under.some((s) => {
        if (!cells.has(s)) cells.set(s, grid(surfacePoints(s.position, [...s.solid, ...s.sheet])));
        return near(cells.get(s), points[p], points[p + 1], points[p + 2]);
      })) on++;
    }
    if (on < SHARE * points.length / 3) continue;
    const mine = grid(points);
    const theirs = under.map((s) => ({ s, solid: trianglesOn(s, 'solid', mine, b.min[2]), sheet: trianglesOn(s, 'sheet', mine, b.min[2]) }));
    if (theirs.reduce((n, t) => n + t.solid.length + t.sheet.length, 0) > b.index.length / 3) {
      worse.add(b);
      continue;
    }
    for (const { s, solid, sheet } of theirs) {
      for (const [part, drop] of [['solid', solid], ['sheet', sheet]]) {
        if (!drop.length) continue;
        const gone = new Set(drop), kept = [];
        for (let i = 0; i < s[part].length; i += 3) if (!gone.has(i)) kept.push(s[part][i], s[part][i + 1], s[part][i + 2]);
        s[part] = new Uint32Array(kept);
        cells.delete(s);
        cut += drop.length;
      }
    }
  }
  return { worse, cut };
}
