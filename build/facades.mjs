// The windows on the buildings' walls, for the viewer to draw (viewer/windows.js): a grid on each wall of a building
// the federal register (source/facades.py) has storeys for, with its rows and columns, and nothing that isn't on such a
// wall's corners. Nothing here says where a real building has its windows: the register knows how many storeys it
// has, when it was built and what for, and the rest is a guess of the usual kind, made where nobody can see it is
// one. So:
//
// - the rows are the register's storeys, those that fit under the eaves, as high as the walls make them, the same
//   on every wall of a building, so that they meet at its corners, but for a wall that stands higher than the
//   building's foot (the street's side of a house on a slope), whose rows start from the ground in front of it;
// - the columns are spaced as is usual for the building's period, centred on each wall, clear of its corners;
// - a wall that a neighbour's stands against has none, as far up as the neighbour reaches (most of the old town's
//   side walls), nor has one too short for a window, nor a building the register has no storeys for, or that is a
//   garage, a shed, a workshop or a store;
// - a building's fronts face the way its longest wall does, or the other way; its ends have fewer windows, if any:
//   rather too few windows than too many;
// - the shops of a building with dwellings and something else in it are on its ground floor, where it faces a street;
// - an arcade that was surveyed is built (arcades.mjs), with the shops on its back wall; it is the ground floor, one of the register's
//   storeys, and the others share what the front has over its ceiling.
//
// Each corner of a wall gets `window`: where it is in its wall's grid, in columns from the first window's left edge
// and in storeys from the wall's foot or the ground in front of it; `facade` and `facade2`, the same over the wall:
// how many columns and rows, how wide and high a window is (in 255ths of a column and of a storey), the first row
// with windows, the style (+8 with shops, +32 times the building's variant, 0 to 7), how high a
// sill is and a number for the wall, from which the viewer picks the lit rooms at night. The corners of the other
// surfaces have zeros there, which draw no windows.
import { BACK, DOWN, NO_WINDOWS, buildArcades, groundUnderArcades, overArcade, readArcades } from './arcades.mjs';
import { Cells } from './bridges.mjs';

// A wall here is a plane with its normal n ([x, z], pointing out of the building, as
// tiles/made/buildings winds its walls) and offset d, reaching from u0 to u1 along it.
// The point `u` m along a wall, `off` m out of it, at height y: [x, y, z].
const wallPoint = (w, u, off, y = 0) => {
  const s = w.d + off;
  return [w.n[0] * s - w.n[1] * u, y, w.n[1] * s + w.n[0] * u];
};
// Where a point [x, z] is in a wall's frame: [u along it, off out of it].
const inWall = (w, x, z) => [-w.n[1] * x + w.n[0] * z, w.n[0] * x + w.n[1] * z - w.d];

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
const LOWEST = 2.2;        // m, the lowest storey with windows: a building lower than that has none
const END = [6, 1.6];      // a building's end walls: the shortest with windows (m), and how much wider spaced they are
const LOWER = 1.5;         // m the ground in front of a wall is above the building's foot for its rows to count from there

// The styles' windows: width, height and sill in m, and the columns' usual spacing. The register's period (GBAUP,
// 8011 before 1919, then on), and for what isn't a home, its class (GKLAS).
const STYLES = [
  { w: 1.05, h: 1.75, sill: 0.85, spacing: 2.6 },   // old, before 1919: tall, narrow, a cross in them
  { w: 1.15, h: 1.5, sill: 0.9, spacing: 2.9 },     // between the wars
  { w: 1.6, h: 1.4, sill: 0.9, spacing: 3.2 },      // post-war, 1946 to 1980: wide
  { w: 1.4, h: 1.5, sill: 0.85, spacing: 3.0 },     // late, 1981 to 2000
  { w: 1.8, h: 2.1, sill: 0.45, spacing: 3.0 },     // new, since 2001: large panes, down low
  { w: 2.2, h: 1.6, sill: 0.9, spacing: 2.7 },      // offices, schools, hospitals: bands of them
];
const styleOf = (period, cls) => (OFFICE.has(cls) ? 5 : period === 8011 ? 0 : period === 8012 ? 1
  : period >= 8013 && period <= 8015 ? 2 : period >= 8016 && period <= 8019 ? 3 : period >= 8020 ? 4 : 1);
const OFFICE = new Set([1220, 1230, 1263, 1264]);   // offices, shops, schools, hospitals: hotels and museums keep their period's look
// the classes with no windows to guess: garages, industry, stores, stations, farm buildings, sheds, monuments
const BLIND = new Set([1241, 1242, 1251, 1252, 1271, 1272, 1273, 1274, 1275, 1276, 1277, 1278]);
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
  for (const w of walls) {
    let bottom = Infinity, top = -Infinity, left = -Infinity, right = -Infinity;
    for (const i of w.corners) {
      const y = p[3 * i + 1], u = along(i);
      bottom = Math.min(bottom, y);
      top = Math.max(top, y);
      if (u < w.u0 + 0.3) left = Math.max(left, y);
      if (u > w.u1 - 0.3) right = Math.max(right, y);
    }
    Object.assign(w, { n: plane.n, d: plane.d, back: plane.back, bottom, top, eaves: Math.min(left, right), along });
  }
  return walls;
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

// The ground in front of a wall: the median of its height a metre out from it, or NaN where there is none.
function groundBefore(w, height) {
  const found = before(w, 1.0, height).filter(Number.isFinite).sort((a, c) => a - c);
  return found.length ? found[found.length >> 1] : NaN;
}

// How many of `storeys` have room in a height.
const rowsIn = (height, storeys) => Math.max(1, Math.min(storeys, Math.floor(height / STOREY[0] + 0.25)));

// A building's storeys as its walls have room for them: its foot, the rows of windows and a storey's height; null
// for one the register has no storeys for, or that is of a class with no windows to guess, or a hall.
function layout(entry, own) {
  if (!entry || !own.length) return null;
  const [storeys, , , cls] = entry;
  if (!storeys || BLIND.has(cls)) return null;
  // the building's foot, and the eaves of most of the length of its walls from there up (not a dormer's or a chimney's)
  const foot = Math.min(...own.map((w) => w.bottom));
  const up = own.filter((w) => w.bottom < foot + STOREY[1]);
  const byLength = up.toSorted((a, c) => a.eaves - c.eaves), total = up.reduce((s, w) => s + w.u1 - w.u0, 0);
  let run = 0, eaves = byLength.at(-1).eaves;
  for (const w of byLength) if ((run += w.u1 - w.u0) >= total / 2) { eaves = w.eaves; break; }
  const height = eaves - foot;
  // the register's storeys, but no more than fit at the lowest height a storey has (the rest are in the roof)
  const rows = rowsIn(height, storeys);
  const storey = height / rows;
  // a hall, a church: not storeys of rooms; and what is lower than a storey isn't a house
  return storey > STOREY[1] * 1.5 || storey < LOWEST ? null : { foot, rows, storey, storeys };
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

// How high another wall that faces the other way stands in front of `w` over at least COVERED of its length (to its
// eaves: a gable above them is narrow): the highest of those, or -Infinity.
function coveredTo(w, cells) {
  const [x0, z0, x1, z1] = w.ends, length = w.u1 - w.u0;
  let height = -Infinity;
  for (const o of cells.near((x0 + x1) / 2, (z0 + z1) / 2, AGAINST + length / 2)) {
    if (o === w || o.n[0] * w.n[0] + o.n[1] * w.n[1] > -SAME_WAY) continue;
    // the other's ends on this wall's line: how far in front of it, and where along it
    const [a, offA] = inWall(w, o.ends[0], o.ends[1]), [c, offC] = inWall(w, o.ends[2], o.ends[3]);
    if (Math.abs(offA) > AGAINST || Math.abs(offC) > AGAINST) continue;
    const overlap = Math.min(w.u1, Math.max(a, c)) - Math.max(w.u0, Math.min(a, c));
    if (overlap > COVERED * length) height = Math.max(height, o.eaves);
  }
  return height;
}

// The buildings with windows on their walls: each that `register` ({EGID: [storeys, period, category, class]}) has
// storeys for gets `window`, `facade` and `facade2` on its corners, which are split where walls meet, as they are
// at different places in their grids. `grounds` are the squares of ground (readGround), for the ground's height
// and cover in front of each wall, `kinds` the names of the covers' numbers. `arcades` are those to build (arcades.mjs, readArcades).
// Returns how many buildings and walls got windows, of the arcades the parts built, how many cellars' doors, and how many corners of the ground were lowered (`lowered`) and triangles of it cut (`cut`) under them.
export function addWindows(buildings, register, { grounds = [], kinds = [], arcades = readArcades([], [0, 0]) } = {}) {
  const { height: groundAt, cover } = groundHeights(grounds);
  const street = new Set(STREETS.map((k) => kinds.indexOf(k)).filter((i) => i >= 0));
  const wallsOfBuilding = (b) => {
    const walls = planesOf(b).flatMap((plane) => wallsOf(b, plane));
    // the wall's ends, x and z, on its plane
    for (const w of walls) w.ends = [w.u0, w.u1].flatMap((u) => { const [x, , z] = wallPoint(w, u, 0); return [x, z]; });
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
    const entry = register.get(b.egid), shape = layout(entry, whole);
    if (!shape) continue;
    const { foot } = shape, [, period, category, cls] = entry;
    const style = styleOf(period, cls), look = STYLES[style], shops = SHOPS.has(category);
    // its fronts: the walls that face the same way as its longest, or the other way; the others are its ends,
    // which have fewer windows, if any (rather too few windows than too many); but one over an arcade is a front, however narrow the house
    const main = own.reduce((m, w) => (w.u1 - w.u0 > m.u1 - m.u0 ? w : m));
    // a number for the building, the same in every build: its frames' colour and how its rooms span the windows
    const seed = Math.imul(b.egid, 2654435761) >>> 0, variant = seed >>> 29;
    const windows = [];
    for (const [k, w] of own.entries()) {
      const length = w.u1 - w.u0;
      // the wall's rows from the ground in front of it, where that is higher up than the building's foot (on a
      // slope, the street's side of a house whose back goes down a storey or more, whose walls go down into the
      // ground to its foot): its ground floor is the street's
      const ground = groundBefore(w, groundAt);
      // over an arcade they begin at its ceiling: it is one of the register's storeys, and the others share the height that is left. The
      // shops' fronts under one are one storey, from its floor to its ceiling
      const { back } = w, ceiling = back ? null : overArcade(w, arcades), over = ceiling !== null;
      const base = back ? w.bottom + DOWN : over ? ceiling : Math.max(w.bottom, Number.isFinite(ground) && ground - foot > LOWER ? ground : foot);
      const height = w.eaves - base, rows = back ? 1 : over ? rowsIn(height, shape.storeys - 1) : shape.rows;
      const storey = back ? height : over ? Math.min(STOREY[1], height / rows) : shape.storey;
      if (length < (back ? SHOP : SHORTEST) || height < LOWEST || height < storey * 0.8) continue;
      const front = over || Math.abs(w.n[0] * main.n[0] + w.n[1] * main.n[1]) > 0.8;
      if (!front && !back && length < END[0]) continue;
      // whether the wall comes down to the ground in front of it (not one over an arcade)
      const reaches = !over && w.bottom - (Number.isFinite(ground) ? ground : foot) < 1.0;
      const usable = length - 2 * CORNER;
      let columns = Math.max(1, Math.round(usable / (look.spacing * (front ? 1 : END[1]))));
      // an old house's front on a street with arcades: two to four axes for the usual narrow house (Bauinventar)
      if (style === 0 && over) columns = Math.max(columns, Math.min(4, Math.round((length - 0.45) / 2.25)));
      columns = Math.min(columns, 255);   // as a byte
      const column = usable / columns;
      const top = Math.min(rows, Math.floor((w.eaves - base + FIT) / storey), 255);
      const covered = back ? -Infinity : coveredTo(w, grid), first = covered > -Infinity ? Math.max(0, Math.ceil((covered - base) / storey - 0.1)) : 0;
      if (first >= top) continue;
      const width = Math.min(look.w, 0.8 * column), high = Math.min(look.h, 0.7 * storey), sill = Math.min(look.sill, storey - high - 0.25);
      // shops on the ground floor where the building has some, on a side that faces a street (or in an arcade)
      const shop = reaches && (back || (shops && facesStreet(w, cover, street)));
      windows.push({ w, base, storey, columns, column, top, first,
        facade: [columns, top, Math.round(255 * width / column), Math.round(255 * high / storey)],
        facade2: [first, style + (shop ? 8 : 0) + 32 * variant, Math.round(255 * Math.max(sill, 0) / storey),
          ((seed >>> 8) + 37 * k) & 255] });
      walls++;
    }
    if (!windows.length) continue;
    windowed++;
    // the corners again, those of each wall with windows its own
    const p = b.position, colour = b.colour, wallOf = new Map();
    for (const x of windows) for (const t of x.w.triangles) wallOf.set(t, x);
    const ids = new Map(), position = [], colours = [], window = [], facade = [], facade2 = [];
    const index = new Uint32Array(b.index.length);
    for (let t = 0; t < b.index.length; t += 3) {
      const x = wallOf.get(t);
      for (let k = 0; k < 3; k++) {
        const c = b.index[t + k], key = x ? `${c},${x.w.ends.join()}` : `${c}`;
        if (!ids.has(key)) {
          ids.set(key, ids.size);
          position.push(p[3 * c], p[3 * c + 1], p[3 * c + 2]);
          colours.push(colour[4 * c], colour[4 * c + 1], colour[4 * c + 2], colour[4 * c + 3]);
          if (x) {
            window.push((x.w.along(c) - x.w.u0 - CORNER) / x.column, (p[3 * c + 1] - x.base) / x.storey);
            facade.push(...x.facade);
            facade2.push(...x.facade2);
          } else {
            window.push(0, 0);
            facade.push(0, 0, 0, 0);
            facade2.push(0, 0, 0, 0);
          }
        }
        index[t + k] = ids.get(key);
      }
    }
    // `plain`: the building as it was, for what is drawn from too far for its windows (the preview's squares)
    Object.assign(b, { plain: { position: b.position, colour: b.colour, index: b.index },
      position: new Float32Array(position), colour: new Uint8Array(colours), index,
      window: new Float32Array(window), facade: new Uint8Array(facade), facade2: new Uint8Array(facade2) });
  }
  const ground = groundUnderArcades(grounds, built, cellars, groundAt, kinds.indexOf('Gebaeude'));
  return { buildings: windowed, walls, arcades: built.length, cellars: cellars.length, ...ground };
}
