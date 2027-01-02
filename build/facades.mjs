// The windows on the buildings' walls, for the viewer to draw (viewer/windows.js): a grid on each wall of a building
// the federal register (source/facades.py) has storeys for, with its rows and columns, and nothing that isn't on such a
// wall's corners. Nothing here says where a real building has its windows: the register knows how many storeys it
// has, when it was built and what for, and the rest is a guess of the usual kind, made where nobody can see it is
// one. So:
//
// - a home's rows are a storey of its period high, counted down from the eaves to the ground in front of each wall, so
//   that they meet at the building's corners also on a slope. The walls themselves go metres down into the ground, and
//   the register's storeys are often one more or less than there are between ground and eaves; what is
//   left over below the lowest is a raised ground floor's. Where the scan shows the floors of its balconies (balconies.mjs), they are its storeys;
// - another building's rows are the register's storeys, as high as they make the walls over the ground;
// - the columns are spaced as is usual for the building's period, centred on each wall, clear of its corners, or so that
//   one is at the middle of each balcony on it, as a balcony has a door, as far as an even grid can;
// - a wall that a neighbour's stands against has none, as far up as the neighbour reaches (most of the old town's
//   side walls), nor has one too short for a window, nor a building the register has no storeys for (but an
//   office, a school or a hospital, whose height tells them), or that is a garage, a shed, a workshop or a store;
// - a wall whose top steps, as where a tall house and its low wing share a front, is cut at the step, and either
//   side has the rows that fit under its own eaves;
// - a building's fronts face the way its longest free wall does, or the other way, and so are the walls of a house in a row
//   between its neighbours; its ends have fewer windows, if any: rather too few windows than too many;
// - the shops of a building with dwellings and something else in it are on its ground floor, where it faces a street;
// - an arcade that was surveyed is built (arcades.mjs), with the shops on its back wall; it is the ground floor, one of the register's
//   storeys, and the others share what the front has over its ceiling. Beside a passage's opening there are none that it would cut.
//
// Each corner of a wall gets `window`: where it is in its wall's grid, in columns from the first window's left edge
// and in storeys from its lowest row's floor, near the ground in front of it; `facade` and `facade2`, the same over the wall:
// how many columns and rows, how wide and high a window is (in 255ths of a column and of a storey), the first row
// with windows, the style (+8 with shops, +32 times the building's variant, 0 to 7), how high a
// sill is and a number for the wall, from which the viewer picks the lit rooms at night. The corners of the other
// surfaces have zeros there, which draw no windows.
import { BACK, DOWN, NO_WINDOWS, buildArcades, cutOut, groundUnderArcades, opensInWall, overArcade, readArcades } from './arcades.mjs';
import { Cells } from './bridges.mjs';
import { betweenArrays, clip } from './tunnels.mjs';

// A wall here is a plane with its normal n ([x, z], pointing out of the building, as
// tiles/made/buildings winds its walls) and offset d, reaching from u0 to u1 along it.
// The point `u` m along a wall, `off` m out of it, at height y: [x, y, z].
const wallPoint = (w, u, off, y = 0) => {
  const s = w.d + off;
  return [w.n[0] * s - w.n[1] * u, y, w.n[1] * s + w.n[0] * u];
};
// Where a point [x, z] is in a wall's frame: [u along it, off out of it].
const inWall = (w, x, z) => [-w.n[1] * x + w.n[0] * z, w.n[0] * x + w.n[1] * z - w.d];
const alongWall = (w, [x, , z]) => inWall(w, x, z)[0];   // of a point [x, y, z]

const UP = 0.2;            // a triangle is a wall's when its normal is within some 12° of level
const SAME_WAY = 0.9985;   // walls whose normals are within some 3° of each other are of one plane...
const SAME_PLANE = 0.6;    // m ...when they are this close: a front that steps by less is one front, with one row of windows
const JOIN = 0.05;         // m: the parts of a plane this close along it are one wall
const AGAINST = 0.6;       // m: a wall stands against another this close, facing the other way
const COVERED = 0.4;       // of a wall's length, behind another, for it to have no windows as high as that one
const CORNER = 0.7;        // m kept free of windows at either end of a wall
const SHORTEST = 3.5;      // m, a wall's length with windows in it: shorter pieces are jogs and corners, which seldom have any
const SHOP = 2.0;          // m, the same of a wall behind an arcade: none there is without shop windows (building code, Art. 85)
const FIT = 0.3;           // m that a window's storey may reach above the eaves (their line is rarely exact)
const STOREY = [2.6, 4.4]; // m, the height a storey may have; the register's storeys within the walls' height
const USUAL = 3.6;         // m, an office's, school's or hospital's storey where the register doesn't say how many there are
const LOWEST = 2.2;        // m, the lowest storey with windows: a building lower than that has none
const END = [6, 1.6];      // a building's end walls: the shortest with windows (m), and how much wider spaced they are
const AT_WALL = 0.6;       // m from a wall to the balconies on it
const AT_DOOR = 0.3;       // m from a balcony's middle to the middle of its column of windows
const STEP = 1.5;          // m that a wall's top goes up or down at once, for its sides to have rows of their own
const SLIVER = 0.3;        // m, what is narrower doesn't count for how high a wall is
const CEILING = 0.25;      // m from the top storey's ceiling up to the eaves
const SUNK = 0.2;          // of a storey: how far the lowest row's floor may be below the ground in front of a wall

// The styles' windows: width, height and sill in m, the columns' usual spacing, and a home's storey: what fits best the floors
// of some 500 houses' balconies in the laser scan (tiles/balconies.json), few of them from before 1919. The register's period (GBAUP,
// 8011 before 1919, then on), and for what isn't a home, its class (GKLAS).
const STYLES = [
  { w: 1.05, h: 1.75, sill: 0.85, spacing: 2.6, storey: 2.9 },   // old, before 1919: tall, narrow, a cross in them
  { w: 1.15, h: 1.5, sill: 0.9, spacing: 2.9, storey: 2.85 },     // between the wars
  { w: 1.6, h: 1.4, sill: 0.9, spacing: 3.2, storey: 2.7 },      // post-war, 1946 to 1980: wide
  { w: 1.4, h: 1.5, sill: 0.85, spacing: 3.0, storey: 2.7 },     // late, 1981 to 2000
  { w: 1.8, h: 2.1, sill: 0.45, spacing: 3.0, storey: 2.8 },     // new, since 2001: large panes, down low
  { w: 2.2, h: 1.6, sill: 0.9, spacing: 2.7 },      // offices, schools, hospitals: bands of them
];
const styleOf = (period, cls) => (OFFICE.has(cls) ? 5 : period === 8011 ? 0 : period === 8012 ? 1
  : period >= 8013 && period <= 8015 ? 2 : period >= 8016 && period <= 8019 ? 3 : period >= 8020 ? 4 : 1);
const OFFICE = new Set([1220, 1230, 1263, 1264]);   // offices, shops, schools, hospitals: hotels and museums keep their period's look
// the classes with no windows to guess: garages, industry, stores, stations, farm buildings, sheds, monuments
const BLIND = new Set([1241, 1242, 1251, 1252, 1271, 1272, 1273, 1274, 1275, 1276, 1277, 1278]);
// homes, by themselves or with something else beside them (GKAT)
const HOMES = new Set([1020, 1030]);
// offices, schools and hospitals: with more than one storey, rooms on all of their height (OFFICE without the shops, which may be halls)
const ROOMS = new Set([1220, 1263, 1264]);
// a home with something else in it: shops on its ground floor (GKAT)
const SHOPS = new Set([1030, 1040]);

// The walls' planes of a building: [{ n: [x, z] its normal, out of the building as the buildings' files wind their
// walls, d, triangles, ... }], the triangles' corners as the building has them (x east, y up, z south, in m from
// ORIGIN).
function planesOf(b) {
  const p = b.position, planes = [];
  for (let t = 0; t < b.index.length; t += 3) {
    const [a, c, e] = [b.index[t], b.index[t + 1], b.index[t + 2]];
    const u = [p[3 * c] - p[3 * a], p[3 * c + 1] - p[3 * a + 1], p[3 * c + 2] - p[3 * a + 2]];
    const v = [p[3 * e] - p[3 * a], p[3 * e + 1] - p[3 * a + 1], p[3 * e + 2] - p[3 * a + 2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(...n);
    if (len < 1e-6 || Math.abs(n[1]) > UP * len || b.colour[4 * a + 3] === NO_WINDOWS) continue;   // not a wall, or an arcade's
    const flat = Math.hypot(n[0], n[2]), nx = n[0] / flat, nz = n[2] / flat, d = nx * p[3 * a] + nz * p[3 * a + 2];
    // one plane's when its corners are on it (measured with its normal: the offsets of two normals that differ a
    // little differ by a lot far from ORIGIN)
    const on = (q) => [a, c, e].every((i) => Math.abs(q.n[0] * p[3 * i] + q.n[1] * p[3 * i + 2] - q.d) < SAME_PLANE);
    // (an arcade's back wall by itself, though the house's own goes on over it)
    const back = b.colour[4 * a + 3] === BACK;
    let plane = planes.find((q) => q.back === back && q.n[0] * nx + q.n[1] * nz > SAME_WAY && on(q));
    if (!plane) planes.push(plane = { n: [nx, nz], d, back, triangles: [] });
    plane.triangles.push(t);
  }
  return planes;
}

// A plane's walls: its triangles in runs along it that touch, each with where it reaches along the plane (u, from
// the tangent (-nz, nx)) and up, and how high it is at either end (the eaves, for a gable's wall too).
function wallsOf(b, plane) {
  const p = b.position, [nx, nz] = plane.n, along = (i) => -nz * p[3 * i] + nx * p[3 * i + 2];
  const spans = plane.triangles.map((t) => {
    const c = [b.index[t], b.index[t + 1], b.index[t + 2]], u = c.map(along);
    return { triangles: [t], corners: c, u0: Math.min(...u), u1: Math.max(...u) };
  }).sort((a, c) => a.u0 - c.u0);
  const walls = [];
  for (const s of spans) {
    const last = walls.at(-1);
    if (last && s.u0 <= last.u1 + JOIN) {
      last.triangles.push(...s.triangles);
      last.corners.push(...s.corners);
      last.u1 = Math.max(last.u1, s.u1);
    } else walls.push({ ...s, corners: [...s.corners] });
  }
  return walls.flatMap((run) => {
    const w = { ...run, n: plane.n, d: plane.d, back: plane.back };
    const corners = w.corners.map((i) => [along(i), p[3 * i + 1]]);
    w.bottom = Math.min(...corners.map((c) => c[1]));
    // `run`: the whole wall that a section is of
    return sectionsOf(w, corners).map((section) => ({ ...w, ...section, run: w }));
  });
}

// A wall's sections, from step to step of its top: [{ u0, u1, bottom, eaves }], the eaves as high as the lower of
// a section's two ends (a gable's too). `corners` are its triangles', as [u, height]. What is too short for windows
// and stands higher than what is beside it (a dormer, a chimney) goes with that.
function sectionsOf({ u0, u1 }, corners) {
  const at = [u0];
  for (const [u] of corners.toSorted((a, c) => a[0] - c[0])) if (u > at.at(-1) + 0.01) at.push(u);
  if (at.length > 1) at[at.length - 1] = u1;
  // between each two corners along the wall: how high its top is at either end, and its bottom
  const pieces = at.slice(1).map((end, i) => ({ u0: at[i], u1: end, left: -Infinity, right: -Infinity, bottom: Infinity }));
  for (let t = 0; t < corners.length; t += 3) {
    const c = corners.slice(t, t + 3).sort((a, e) => a[0] - e[0]);
    for (const piece of pieces) {
      const middle = (piece.u0 + piece.u1) / 2;
      if (c[0][0] >= middle || c[2][0] <= middle) continue;
      // the triangle's two sides over the piece: the one between its ends, and the one by its middle corner
      const sides = [[c[0], c[2]], middle < c[1][0] ? [c[0], c[1]] : [c[1], c[2]]];
      const [l, r] = [piece.u0, piece.u1].map((u) => sides.map(([a, e]) => a[1] + (e[1] - a[1]) * Math.min(1, Math.max(0, (u - a[0]) / (e[0] - a[0])))));
      piece.left = Math.max(piece.left, ...l);
      piece.right = Math.max(piece.right, ...r);
      piece.bottom = Math.min(piece.bottom, ...l, ...r);
    }
  }
  const sections = pieces.filter((s) => s.left > -Infinity);
  const join = (i) => {   // a section and the next
    const [a, c] = sections.slice(i, i + 2);
    sections.splice(i, 2, { u0: a.u0, u1: c.u1, left: a.left, right: c.right, bottom: Math.min(a.bottom, c.bottom) });
  };
  const joinLevel = () => {
    for (let i = sections.length - 2; i >= 0; i--) if (Math.abs(sections[i].right - sections[i + 1].left) < STEP) join(i);
  };
  // slivers are as high as what is beside them
  for (let i = 0; i < sections.length && sections.length > 1;) {
    const s = sections[i];
    if (s.u1 - s.u0 >= SLIVER) { i++; continue; }
    const before = sections[i - 1]?.right ?? -Infinity, after = sections[i + 1]?.left ?? -Infinity;
    if (before >= after) { s.right = before; join(i - 1); } else { s.left = after; join(i); }
  }
  joinLevel();
  // the short ones, from the highest down, as high as the higher of the sections beside them that they stand over
  const eaves = (s) => Math.min(s.left, s.right);
  for (;;) {
    const over = sections.flatMap((s, i) => {
      if (s.u1 - s.u0 >= SHORTEST) return [];
      const lower = [sections[i - 1]?.right, sections[i + 1]?.left].filter((h) => h <= Math.max(s.left, s.right));
      return lower.length ? [{ s, to: Math.max(...lower) }] : [];
    });
    if (!over.length) break;
    const { s, to } = over.reduce((m, o) => (eaves(o.s) > eaves(m.s) ? o : m));
    s.left = s.right = to;
    joinLevel();
  }
  // one that is lower stays without windows, or takes those over its eaves from the one beside it, whichever is less
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i], width = s.u1 - s.u0, to = eaves(s);
    if (width >= SHORTEST) continue;
    const loss = (o) => (o ? (o.u1 - o.u0) * (eaves(o) - to) : Infinity);
    const o = loss(sections[i - 1]) < loss(sections[i + 1]) ? sections[i - 1] : sections[i + 1];
    if (loss(o) >= width * (to - s.bottom)) continue;
    o.left = o.right = s.left = s.right = Math.min(to, eaves(o));
    joinLevel();
    i = -1;   // from the start, with fewer of them
  }
  return sections.map((s) => ({ u0: s.u0, u1: s.u1, bottom: s.bottom, eaves: eaves(s) }));
}

// The ground at points [x, z] (as the buildings have them), from the squares of ground (build.mjs, readGround):
// `height(x, z)`, NaN where there is none, and `cover(x, z)`, the number of its kind of land cover, or -1. Its
// triangles in a grid of GROUND_CELL m.
const GROUND_CELL = 8, SQUARE = 1000;
function groundHeights(grounds) {
  // for each square of ground, its triangles by cell: where each cell's start in `tris` (as offsets), compact, as
  // the city's ground has millions of triangles
  const squares = new Map(), side = SQUARE / GROUND_CELL;
  for (const g of grounds) {
    const { raw, tris, e0, n0 } = g, count = new Uint32Array(side * side + 1);
    const cellsOf = (t, visit) => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let k = 0; k < 3; k++) {
        const i = tris[t + k], x = raw[3 * i] / 1000, y = raw[3 * i + 1] / 1000;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      const c = (v) => Math.min(side - 1, Math.max(0, Math.floor(v / GROUND_CELL)));
      for (let i = c(x0); i <= c(x1); i++) for (let j = c(y0); j <= c(y1); j++) visit(i * side + j);
    };
    for (let t = 0; t < tris.length; t += 3) cellsOf(t, (k) => count[k + 1]++);
    for (let k = 0; k < side * side; k++) count[k + 1] += count[k];
    const at = count.slice(), list = new Uint32Array(count[side * side]);
    for (let t = 0; t < tris.length; t += 3) cellsOf(t, (k) => { list[at[k]++] = t; });
    squares.set(`${e0},${n0}`, { g, start: count, list });
  }
  // the triangle under (px, pz): its height and kind of cover there
  const find = (px, pz) => {
    const e = px, n = -pz, e0 = Math.floor(e / SQUARE) * SQUARE, n0 = Math.floor(n / SQUARE) * SQUARE;
    const square = squares.get(`${e0},${n0}`);
    if (!square) return [NaN, -1];
    const { g: { raw, tris, cover }, start, list } = square;
    const k = Math.floor((e - e0) / GROUND_CELL) * side + Math.floor((n - n0) / GROUND_CELL);
    for (let q = start[k]; q < start[k + 1]; q++) {
      const t = list[q], c = [tris[t], tris[t + 1], tris[t + 2]];
      const xs = c.map((i) => raw[3 * i] / 1000 + e0), ys = c.map((i) => raw[3 * i + 1] / 1000 + n0);
      const d = (xs[1] - xs[0]) * (ys[2] - ys[0]) - (xs[2] - xs[0]) * (ys[1] - ys[0]);
      if (Math.abs(d) < 1e-9) continue;
      const a = ((xs[1] - e) * (ys[2] - n) - (xs[2] - e) * (ys[1] - n)) / d;
      const b = ((xs[2] - e) * (ys[0] - n) - (xs[0] - e) * (ys[2] - n)) / d;
      if (a >= -1e-6 && b >= -1e-6 && a + b <= 1 + 1e-6) {
        const h = c.map((i) => raw[3 * i + 2] / 1000);
        return [a * h[0] + b * h[1] + (1 - a - b) * h[2], cover[t / 3]];
      }
    }
    return [NaN, -1];
  };
  return { height: (px, pz) => find(px, pz)[0], cover: (px, pz) => find(px, pz)[1] };
}

// Whether a wall faces a street: the share of the ground STREET_OUT m in front of it, every metre along it, that is
// street, pavement and what is painted or set in them (`street`: the numbers of those kinds), at least STREET_SHARE.
const STREET_OUT = 2, STREET_SHARE = 0.4;
const STREETS = ['Strasse_Weg', 'Trottoir', 'Verkehrsinsel', 'Randstein', 'Fussgaengerstreifen', 'Markierung_weiss',
  'Markierung_blau', 'Markierung_gelb'];
function facesStreet(w, cover, street) {
  const found = before(w, STREET_OUT, cover);
  return found.length > 0 && found.filter((k) => street.has(k)).length >= STREET_SHARE * found.length;
}

// What `f(x, z)` says `off` m in front of a wall, every metre along it.
function before(w, off, f) {
  const found = [];
  for (let u = w.u0 + 0.5; u < w.u1; u += 1) {
    const [x, , z] = wallPoint(w, u, off);
    found.push(f(x, z));
  }
  return found;
}

// The ground in front of a wall: the median of its height a metre out from it, or undefined where there is none.
function groundBefore(w, height) {
  const found = before(w, 1.0, height).filter(Number.isFinite).sort((a, c) => a - c);
  return found[found.length >> 1];
}

// How many of `storeys` have room in a height.
const rowsIn = (height, storeys) => Math.max(1, Math.min(storeys, Math.floor(height / STOREY[0] + 0.25)));

// A building's storeys: a storey's height, where the top one's ceiling is (`top`) and up to where there are windows (`upTo`), by the
// ground in front of it and its balconies (`stacks`). Null for one the register has no storeys for (but offices, schools
// and hospitals), or that is of a class with no windows to guess, or a hall.
function layout(entry, own, ground, stacks) {
  if (!entry || !own.length) return null;
  const [storeys, period, category, cls] = entry;
  const unknown = !storeys && ROOMS.has(cls);   // the register needs storeys of homes only
  if ((!storeys && !unknown) || BLIND.has(cls)) return null;
  const foot = Math.min(...own.map((w) => w.bottom)), up = own.filter((w) => w.bottom < foot + STOREY[1]);
  // the height from there to the eaves of most of its walls (not a dormer's or a chimney's), by `share` of each
  const heightBy = (share) => {
    const byEaves = up.toSorted((a, c) => a.eaves - c.eaves), half = up.reduce((s, w) => s + share(w), 0) / 2;
    let sum = 0;
    return byEaves.find((w) => (sum += share(w)) >= half).eaves - foot;
  };
  // the register's storeys, but no more than fit at the lowest height a storey has (the rest are in the roof)
  const shape = (height, rows = rowsIn(height, storeys)) => ({ height, rows, storey: height / rows });
  // most of the walls' area, as the register counts the storeys of the house, not of its low wing
  const height = heightBy((w) => (w.u1 - w.u0) * (w.eaves - w.bottom));
  let found = unknown ? shape(height, Math.max(1, Math.round(height / USUAL))) : shape(height);
  if (!unknown && found.storey > 2 * STOREY[0]) {
    // room for two storeys in each of the register's: a home, or an office, has floors there that it doesn't count (a cellar's on a
    // slope), at least so many; of anything else the high part is a hall, and the storeys are those of the rest
    found = HOMES.has(category) || (storeys > 1 && ROOMS.has(cls)) ? shape(height, Math.ceil(height / STOREY[1])) : shape(heightBy((w) => w.u1 - w.u0));
  }
  // a hall, a church: not storeys of rooms; and what is lower than a storey isn't a house
  if (found.storey > STOREY[1] * 1.5 || found.storey < LOWEST) return null;
  // that was by the whole walls, which tells the halls; the storeys are those over the ground
  const eaves = foot + found.height, top = eaves - CEILING, room = Math.max(top - (ground ?? foot), LOWEST);
  const shaped = (storey, more) => ({ foot, top, storey, storeys: Math.max(storeys, found.rows), upTo: Infinity, ...more });
  if (!HOMES.has(category)) {
    let rows = unknown ? Math.max(1, Math.round(room / USUAL)) : rowsIn(room, storeys);
    if (storeys > 1 && ROOMS.has(cls) && room / rows > 2 * STOREY[0]) rows = Math.ceil(room / STOREY[1]);   // (as above)
    return shaped(room / rows, { upTo: eaves });
  }
  const usual = STYLES[styleOf(period)].storey;
  // with shops, a whole number of storeys down to the street, for their fronts to stand on it
  if (SHOPS.has(category)) return shaped(room / Math.max(1, Math.round(room / usual)));
  const { floors } = stacks.reduce((m, s) => (s.floors.length > m.floors.length ? s : m), { floors: [] });
  if (floors.length) {
    const storey = floors.length > 1 ? (floors.at(-1) - floors[0]) / (floors.length - 1) : usual;
    return shaped(storey, { top: floors.at(-1) + storey });
  }
  return shaped(usual);
}

// Every wall of every building, by where it is, for the walls that stand against each other.
const CELL = 50;
function wallGrid(all) {
  const cells = new Cells(CELL);
  for (const w of all) {
    const [x0, z0, x1, z1] = w.ends;
    cells.addBox(Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1), w);
  }
  return cells;
}

// How high other walls that face the other way stand in front of `w` over at least COVERED of its length (to their
// eaves: a gable above them is narrow), or -Infinity. `foreign`: only another building's, not its own chimney's other side.
function coveredTo(w, cells, foreign = false) {
  const [x0, z0, x1, z1] = w.ends, length = w.u1 - w.u0, others = [];
  for (const o of cells.near((x0 + x1) / 2, (z0 + z1) / 2, AGAINST + length / 2)) {
    if (o === w || (foreign && o.egid === w.egid) || o.bottom >= w.eaves || o.n[0] * w.n[0] + o.n[1] * w.n[1] > -SAME_WAY) continue;
    // the other's ends on this wall's line: how far in front of it, and where along it
    const [a, offA] = inWall(w, o.ends[0], o.ends[1]), [c, offC] = inWall(w, o.ends[2], o.ends[3]);
    if (Math.abs(offA) > AGAINST || Math.abs(offC) > AGAINST) continue;
    const from = Math.max(w.u0, Math.min(a, c)), to = Math.min(w.u1, Math.max(a, c));
    if (to > from) others.push({ from, to, eaves: o.eaves });
  }
  // the highest first, until they cover enough of it together
  others.sort((a, c) => c.eaves - a.eaves);
  for (let i = 0; i < others.length; i++) {
    let covered = 0, end = -Infinity;
    for (const { from, to } of others.slice(0, i + 1).sort((a, c) => a.from - c.from)) {
      covered += Math.max(0, to - Math.max(from, end));
      end = Math.max(end, to);
    }
    if (covered > COVERED * length) return others[i].eaves;
  }
  return -Infinity;
}

// Where the middles of the balconies on a wall are along it, from its start.
const balconiesOn = (w, stacks) => stacks.flatMap(({ outline }) => {
  const at = outline.map(([x, z]) => inWall(w, x, z)), us = at.map(([u]) => u), nearest = Math.min(...at.map(([, off]) => Math.abs(off)));
  const from = Math.max(w.u0, Math.min(...us)), to = Math.min(w.u1, Math.max(...us));
  return nearest < AT_WALL && Math.max(...at.map(([, off]) => off)) > AT_WALL && to - from > 1 ? [(from + to) / 2 - w.u0] : [];
});

// The columns of a wall with `usable` m between its corners' margins, `count` of them but for its balconies: where the first
// starts, how many and how wide they are, in an even grid with a column at the middle of as many balconies as it can.
function columnsOf(usable, count, balconies) {
  const even = usable / count;
  // a balcony without a column costs more than anything else
  const MISSED = 100;
  let best = { start: CORNER, columns: count, column: even, cost: MISSED * balconies.length };
  if (!balconies.length) return best;
  for (let column = 0.75 * even; column <= 1.3 * even; column += 0.02) {
    for (let start = 0; start < column && start + column <= usable; start += 0.05) {
      const columns = Math.floor((usable - start) / column), bare = usable - columns * column;
      let cost = 0.3 * Math.abs(column - even) + 0.3 * bare;
      for (const u of balconies) {
        const k = (u - CORNER - start) / column - 0.5, off = Math.abs(k - Math.min(Math.max(Math.round(k), 0), columns - 1)) * column;
        cost += off > AT_DOOR ? MISSED : off;
      }
      if (cost < best.cost) best = { start: CORNER + start, columns, column, cost };
    }
  }
  return best;
}

// Subtle, historically grounded Bernese wall colours (sRGB) by building period/style:
// pre-1919 Molasse sandstone & warm historic plaster, 1919-1980 Swiss residential plaster,
// post-1980 / institutional light plaster & concrete, and a neutral fallback.
const WALL_PALETTES = {
  old: [[222, 216, 203], [228, 221, 208], [216, 210, 198], [230, 223, 210], [214, 207, 194], [225, 215, 198], [229, 224, 213], [218, 213, 202]],
  mid: [[231, 227, 218], [224, 220, 210], [234, 229, 219], [218, 214, 205], [232, 223, 209], [222, 219, 211], [228, 224, 214], [216, 213, 204]],
  modern: [[230, 230, 227], [222, 223, 224], [236, 235, 232], [216, 218, 219], [227, 225, 220], [232, 231, 228], [213, 215, 216], [225, 226, 224]],
  other: [[227, 223, 215], [222, 218, 209], [230, 226, 218], [218, 215, 207]],
};

export function wallRgbOf(b, entry) {
  const key = b.egid || ((Math.round((b.middle?.[0] ?? 0) * 10) * 73856093) ^ (Math.round((b.middle?.[1] ?? 0) * 10) * 19349663));
  const seed = Math.imul(key, 2654435761) >>> 0;
  let palette = WALL_PALETTES.other;
  if (entry) {
    const [, period, , cls] = entry;
    palette = OFFICE.has(cls) || period >= 8016 ? WALL_PALETTES.modern : period === 8011 ? WALL_PALETTES.old : WALL_PALETTES.mid;
  }
  return palette[seed % palette.length];
}

// Colours each house's wall vertices (a < 128) with its subtle Bernese plaster/sandstone tone in RGB
// (kept on `plain` too so coarse preview tiles match), and encodes vertical distance below pitched
// eaves in alpha (127 = 0 m at eaves, 1 = 31.5 m below, 0.25 m steps; 0 = flat roof / no eaves).
function decorateBuilding(b, entry) {
  const rgb = wallRgbOf(b, entry);
  // Collect pitched roof corners and edges (0.15 < normal.y < 0.96) for exact vertical distance below eaves/verges.
  const pitchedEaves = new Map(), pitchedEdges = [];
  const p = b.position, index = b.index, colour = b.colour;
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t], c = index[t + 1], e = index[t + 2];
    if (colour[4 * a + 3] < 128) continue;
    const ux = p[3 * c] - p[3 * a], uy = p[3 * c + 1] - p[3 * a + 1], uz = p[3 * c + 2] - p[3 * a + 2];
    const vx = p[3 * e] - p[3 * a], vy = p[3 * e + 1] - p[3 * a + 1], vz = p[3 * e + 2] - p[3 * a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-6) continue;
    const up = ny / len;
    if (up <= 0.15 || up >= 0.96) continue;
    const tri = [a, c, e];
    for (let j = 0; j < 3; j++) {
      const i = tri[j], next = tri[(j + 1) % 3];
      const x = p[3 * i], y = p[3 * i + 1], z = p[3 * i + 2];
      const k = `${Math.round(x * 20)},${Math.round(z * 20)}`;
      const prev = pitchedEaves.get(k);
      if (prev === undefined || y < prev) pitchedEaves.set(k, y);
      pitchedEdges.push([x, y, z, p[3 * next], p[3 * next + 1], p[3 * next + 2]]);
    }
  }

  const eavesAbove = (x, y, z) => {
    const k = `${Math.round(x * 20)},${Math.round(z * 20)}`;
    const exact = pitchedEaves.get(k);
    if (exact !== undefined) return exact;
    // Clipped/arcade wall vertex: find lowest pitched roof edge passing within 8 cm in (x, z)
    let best = Infinity;
    for (const [ax, ay, az, bx, by, bz] of pitchedEdges) {
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
      if (l2 < 1e-6) continue;
      const t = Math.min(Math.max(((x - ax) * dx + (z - az) * dz) / l2, 0), 1);
      const ex = ax + t * dx - x, ez = az + t * dz - z;
      if (ex * ex + ez * ez > 0.0064) continue;
      const ey = ay + t * (by - ay);
      if (ey >= y - 0.15 && ey < best) best = ey;
    }
    return best < Infinity ? best : undefined;
  };

  const paintMesh = (pos, col, useEaves) => {
    const n = pos.length / 3;
    for (let v = 0; v < n; v++) {
      if (col[4 * v + 3] >= 128) continue;   // roof / floor / door keeps its colour
      col[4 * v] = rgb[0];
      col[4 * v + 1] = rgb[1];
      col[4 * v + 2] = rgb[2];
      if (!useEaves || !pitchedEaves.size) {
        col[4 * v + 3] = 0;
        continue;
      }
      const x = pos[3 * v], y = pos[3 * v + 1], z = pos[3 * v + 2];
      const eavesY = eavesAbove(x, y, z);
      if (eavesY !== undefined && eavesY >= y - 0.15) {
        const d = Math.min(Math.max(eavesY - y, 0), 31.5);
        col[4 * v + 3] = 127 - Math.round(d * 4);
      } else {
        col[4 * v + 3] = 0;
      }
    }
  };
  paintMesh(b.position, b.colour, true);
  if (b.plain) paintMesh(b.plain.position, b.plain.colour, false);
}

// The longest of the whole walls that some are sections of.
const longest = (walls) => walls.map((w) => w.run).reduce((m, w) => (w.u1 - w.u0 > m.u1 - m.u0 ? w : m));

// The buildings with windows on their walls: each that `register` ({EGID: [storeys, period, category, class]}) has
// storeys for gets `window`, `facade` and `facade2` on its corners, which are split where walls meet, as they are
// at different places in their grids. `grounds` are the squares of ground (readGround), for the ground's height
// and cover in front of each wall, `kinds` the names of the covers' numbers. `arcades` are those to build (arcades.mjs, readArcades), `balconies` each
// building's (balconies.mjs, balconiesOf).
// Returns how many buildings and walls got windows, of the arcades the parts built, how many cellars' doors, and how many corners of the ground were lowered (`lowered`) and triangles of it cut (`cut`) under them.
export function addWindows(buildings, register, { grounds = [], kinds = [], arcades = readArcades([], [0, 0]), balconies = new Map() } = {}) {
  const { height: groundAt, cover } = groundHeights(grounds);
  const street = new Set(STREETS.map((k) => kinds.indexOf(k)).filter((i) => i >= 0));
  const wallsOfBuilding = (b) => {
    const walls = planesOf(b).flatMap((plane) => wallsOf(b, plane));
    // the wall's ends, x and z, on its plane
    for (const w of walls) Object.assign(w, { egid: b.egid, ends: [w.u0, w.u1].flatMap((u) => { const [x, , z] = wallPoint(w, u, 0); return [x, z]; }) });
    return walls;
  };
  const shapes = buildings.map((b) => ({ b, walls: wallsOfBuilding(b) }));
  // the arcades, and then the buildings' walls as they are after
  const { changed, built, doors: cellars } = buildArcades(buildings, arcades);
  for (const s of shapes) if (changed.has(s.b)) s.after = wallsOfBuilding(s.b);
  const grid = wallGrid(shapes.flatMap((s) => s.after ?? s.walls));
  let windowed = 0, walls = 0;
  for (const { b, walls: whole, after: own = whole } of shapes) {
    // its storeys by its walls as they were, down to the ground
    const stacks = balconies.get(b.egid) ?? [];
    const entry = register.get(b.egid), onStreet = SHOPS.has(entry?.[2]) ? whole.filter((w) => facesStreet(w, cover, street)) : [];
    const shape = layout(entry, whole, whole.length ? groundBefore(longest(onStreet.length ? onStreet : whole), groundAt) : undefined, stacks);
    if (!shape) continue;
    const { foot } = shape, [, period, category, cls] = entry;
    const style = styleOf(period, cls), look = STYLES[style], shops = SHOPS.has(category);
    // its fronts: the walls that face the same way as its longest, or the other way; the others are its ends,
    // which have fewer windows, if any (rather too few windows than too many); but one over an arcade is a front, however narrow the house
    for (const w of own) w.covered = coveredTo(w, grid);
    const party = own.filter((w) => w.u1 - w.u0 > SHORTEST && coveredTo(w, grid, true) > w.eaves - LOWEST);
    const along = (a, c) => Math.abs(a.n[0] * c.n[0] + a.n[1] * c.n[1]), free = own.filter((w) => !party.includes(w));
    const main = longest(free.length ? free : own), side = party.length ? longest(party) : null;
    const isFront = (w) => along(w, main) > 0.8 || (side && along(w, side) < 0.6);
    // a number for the building, the same in every build: its frames' colour and how its rooms span the windows
    const seed = Math.imul(b.egid, 2654435761) >>> 0, variant = seed >>> 29;
    const windows = [];
    for (const [k, w] of own.entries()) {
      const length = w.u1 - w.u0;
      // the wall's lowest row is the first with its floor about on the ground in front of it, or above
      // (of the whole wall, so that the rows of its sections meet)
      const ground = (w.run.ground ??= groundBefore(w.run, groundAt) ?? foot);
      // over an arcade they begin at its ceiling: it is one of the register's storeys, and the others share the height that is left. The
      // shops' fronts under one are one storey, from its floor to its ceiling
      const { back } = w, ceiling = back ? null : overArcade(w, arcades), over = ceiling !== null;
      const lowest = Math.max(w.run.bottom, ground);
      let base = back ? w.run.bottom + DOWN : over ? ceiling : shape.top - Math.floor((shape.top - lowest) / shape.storey + SUNK) * shape.storey;
      // (a low wall that none of them fits on, one of its own)
      const low = !back && !over && w.eaves - base + FIT < shape.storey;
      if (low) base = lowest;
      const height = w.eaves - base, rows = back ? 1 : over ? rowsIn(height, shape.storeys - 1) : Math.floor((shape.upTo - base + FIT) / shape.storey);
      const storey = back ? height : over ? Math.min(STOREY[1], height / rows) : low ? Math.min(shape.storey, height) : shape.storey;
      if (length < (back ? SHOP : SHORTEST) || height < LOWEST || height < storey * 0.8) continue;
      const doors = back || over ? [] : balconiesOn(w, stacks), front = over || doors.length > 0 || isFront(w);
      if (!front && !back && w.run.u1 - w.run.u0 < END[0]) continue;
      // whether the wall comes down to the ground in front of it (not one over an arcade)
      const reaches = !over && w.bottom - ground < 1.0;
      const usable = length - 2 * CORNER;
      let count = Math.max(1, Math.round(usable / (look.spacing * (front ? 1 : END[1]))));
      // an old house's front on a street with arcades: two to four axes for the usual narrow house (Bauinventar)
      if (style === 0 && over) count = Math.max(count, Math.min(4, Math.round((length - 0.45) / 2.25)));
      const { start, columns, column } = columnsOf(usable, Math.min(count, 190), doors);   // (a byte, with up to a third more at balconies)
      const top = Math.min(rows, Math.floor((w.eaves - base + FIT) / storey), 255);
      // (a section that starts higher up than its wall does, from there)
      const from = Math.max(back ? -Infinity : w.covered, w.bottom > w.run.bottom + SLIVER ? w.bottom : -Infinity);
      const first = Math.max(0, Math.ceil((from - base) / storey - 0.1));
      if (first >= top) continue;
      const width = Math.min(look.w, 0.8 * column), high = Math.min(look.h, 0.7 * storey), sill = Math.min(look.sill, storey - high - 0.25);
      // shops on the ground floor where the building has some, on a side that faces a street and where it is level with it (or in an arcade)
      const shop = reaches && (back || (shops && base - ground < 0.8 && facesStreet(w, cover, street)));
      // the columns and storeys that a passage's opening reaches into
      const cut = (back || over ? [] : opensInWall(w, arcades)).map(([from, to, ceiling]) => [Math.floor((from - start) / column),
        Math.ceil((to - start) / column), Math.ceil((ceiling - base) / storey - 0.1)]).filter(([, , rows]) => rows > first);
      windows.push({ w, base, storey, start, columns, column, top, first, cut,
        facade: [columns, top, Math.round(255 * width / column), Math.round(255 * high / storey)],
        facade2: [first, style + (shop ? 8 : 0) + 32 * variant, Math.round(255 * Math.max(sill, 0) / storey),
          ((seed >>> 8) + 37 * k) & 255] });
      walls++;
    }
    if (!windows.length) continue;
    windowed++;
    // the corners again, those of each wall with windows its own
    const p = b.position, colour = b.colour, sections = new Map(), windowsOf = new Map(windows.map((x) => [x.w, x]));
    for (const w of own) for (const t of w.triangles) sections.set(t, [...(sections.get(t) ?? []), w]);
    const ids = new Map(), position = [], colours = [], window = [], facade = [], facade2 = [], index = [];
    // the number of a corner [x, y, z, r, g, b, a] of a wall with windows (or not, x undefined), `name` telling it from others
    const corner = (c, name, x) => {
      const key = x ? `${name},${x.w.ends.join()}` : name;
      if (!ids.has(key)) {
        ids.set(key, ids.size);
        position.push(c[0], c[1], c[2]);
        colours.push(...c.slice(3).map(Math.round));
        if (x) {
          window.push((alongWall(x.w, c) - x.w.u0 - x.start) / x.column, (c[1] - x.base) / x.storey);
          facade.push(...x.facade);
          facade2.push(...x.facade2);
        } else {
          window.push(0, 0);
          facade.push(0, 0, 0, 0);
          facade2.push(0, 0, 0, 0);
        }
      }
      return ids.get(key);
    };
    const cornerOf = (c) => [...p.subarray(3 * c, 3 * c + 3), ...colour.subarray(4 * c, 4 * c + 4)];
    const add = (piece, x) => {
      const ring = piece.map((c) => corner(c, c.map(Math.fround).join(), x));
      for (let k = 2; k < ring.length; k++) {
        if (ring[0] !== ring[k - 1] && ring[k - 1] !== ring[k] && ring[k] !== ring[0]) index.push(ring[0], ring[k - 1], ring[k]);
      }
    };
    // a piece of a wall, without windows where a passage cuts them
    const addWall = (piece, x) => {
      let pieces = [piece];
      for (const [from, to, rows] of x?.cut ?? []) {
        const along = (c) => (alongWall(x.w, c) - x.w.u0 - x.start) / x.column, sides = [(c) => along(c) - from, (c) => to - along(c), (c) => rows - (c[1] - x.base) / x.storey];
        pieces = pieces.flatMap((q) => {
          const { inside, outside } = cutOut(q, sides);
          if (inside) add(inside);
          return inside ? outside : [q];
        });
      }
      for (const q of pieces) add(q, x);
    };
    for (let t = 0; t < b.index.length; t += 3) {
      const corners = [...b.index.subarray(t, t + 3)];
      let at = sections.get(t) ?? [];
      if (at.length > 1) {   // of its wall's sections, those it reaches into
        const u = corners.map((c) => alongWall(at[0], cornerOf(c)));
        at = at.filter((w) => Math.min(...u) < w.u1 - 0.001 && Math.max(...u) > w.u0 + 0.001);
      }
      if (at.length < 2 || !at.some((w) => windowsOf.has(w))) {
        const x = windowsOf.get(at[0]);
        if (x?.cut.length) addWall(corners.map(cornerOf), x);
        else for (const c of corners) index.push(corner(cornerOf(c), `${c}`, x));
        continue;
      }
      // a triangle over more than one section is cut between them
      for (const [i, w] of at.entries()) {
        let piece = corners.map(cornerOf);
        if (i > 0) piece = clip(piece, (c) => alongWall(w, c) - w.u0, betweenArrays);
        if (i < at.length - 1) piece = clip(piece, (c) => at[i + 1].u0 - alongWall(w, c), betweenArrays);
        addWall(piece, windowsOf.get(w));
      }
    }
    // `plain`: the building as it was, for what is drawn from too far for its windows (the preview's squares)
    Object.assign(b, { plain: { position: b.position, colour: b.colour, index: b.index },
      position: new Float32Array(position), colour: new Uint8Array(colours), index: new Uint32Array(index),
      window: new Float32Array(window), facade: new Uint8Array(facade), facade2: new Uint8Array(facade2) });
  }
  for (const { b } of shapes) {
    decorateBuilding(b, register.get(b.egid));
  }
  const ground = groundUnderArcades(grounds, built, cellars, groundAt, kinds.indexOf('Gebaeude'));
  return { buildings: windowed, walls, arcades: built.length, cellars: cellars.length, ...ground };
}
