// The old town's arcades ("Lauben"), built into the buildings that stand over them: both models close a house
// with its front at the arcade's pillars, from the street to the roof. Where OpenStreetMap has a way under arcades
// (covered=arcade) along such a front and the cadastral survey has pillars (Pfeiler) on it, the front's storey over
// the arcade is taken out, with whatever other walls stand in the arcade (the walls between the houses, which the
// arcade passes through); in its place stand the survey's pillars, flat arches between them, a ceiling, and the
// back wall with the shops, where the way under the arcades is in the middle of it. Where the next house's arcade
// doesn't go on, its end is closed; where it goes on higher or deeper, the step between them is.
//
// Measured: where the pillars stand and how they are shaped (the survey), where the arcade runs (OpenStreetMap), the
// ground. A guess: the arcade's height (the building's storey, within ARCADE_HEIGHT), its depth where the way isn't
// mapped in its middle, the arches' rise (RISE of their span) and that every arch is the same.
//
// A wall here is one of facades.mjs's: a plane with its normal n ([x, z], pointing out of the building, as
// tiles/made/buildings winds its walls) and offset d, reaching from u0 to u1 along it.
import { Cells } from './bridges.mjs';

const ARCADE_HEIGHT = [3.0, 4.2];   // m above the ground in front, the arcade's ceiling
const DEPTH = [2.2, 5.0, 3.3];      // m from the front to the back wall: least, most, and where nothing says
const ON_FRONT = 1.2;               // m in front of or behind a wall that a pillar of its arcade stands
const ALONG_WAY = 5;                // m from a wall that a way under arcades runs along it
const SHARE = 0.4;                  // of a wall's length, that a way under arcades runs along
const RISE = 0.18;                  // of an arch's span, its rise
const CROWN = 0.35;                 // m of wall over an arch's top, under the ceiling's level
const SOFFIT = 0.5;                 // m, how deep the arches are
const ALONG = 0.3;                  // m beyond a front's ends that walls across the arcade are taken out
const NEXT = 1.0;                   // m between the ends of two houses' arcades that go on from each other
const CELL = 50;
// The pillars, arches, ceiling and ends: alpha 1 of 255, below a half, so the viewer draws them in the walls' colour
// as the front above them, and NO_WINDOWS, so facades.mjs puts no windows on them.
export const NO_WINDOWS = 1;
const STONE = [0, 0, 0, NO_WINDOWS], WALL = [0, 0, 0, 0];

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// The point `u` m along a wall, `off` m out of it, at height y: [x, y, z].
export const wallPoint = (w, u, off, y = 0) => {
  const s = w.d + off;
  return [w.n[0] * s - w.n[1] * u, y, w.n[1] * s + w.n[0] * u];
};
// Where a point [x, z] is in a wall's frame: [u along it, off out of it].
export const inWall = (w, x, z) => [-w.n[1] * x + w.n[0] * z, w.n[0] * x + w.n[1] * z - w.d];

// The points along the ways under arcades ([[east, north], ...] in m from ORIGIN), a metre apart, as [x, z].
export function arcadeWays(lines) {
  const cells = new Cells(CELL);
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const [e0, n0] = line[i - 1], [e1, n1] = line[i], steps = Math.max(1, Math.ceil(Math.hypot(e1 - e0, n1 - n0)));
      for (let k = 0; k <= steps; k++) {
        const x = e0 + (e1 - e0) * k / steps, z = -(n0 + (n1 - n0) * k / steps);
        cells.addBox(x, z, x, z, [x, z]);
      }
    }
  }
  return cells;
}

// The points of `ways` within `reach` m of a wall's line, beside it, as [u, off] in its frame.
function waysBy(w, ways, reach) {
  const [x0, , z0] = wallPoint(w, w.u0, 0), [x1, , z1] = wallPoint(w, w.u1, 0), r = reach + Math.hypot(x1 - x0, z1 - z0) / 2;
  return ways.near((x0 + x1) / 2, (z0 + z1) / 2, r).map(([x, z]) => inWall(w, x, z))
    .filter(([u, off]) => Math.abs(off) < reach && u > w.u0 && u < w.u1);
}

// Whether a way under arcades runs along a wall, in front of it or behind (the map may have the wall at the
// arcade's front or its back), over at least SHARE of its length.
export function overArcade(w, ways) {
  return new Set(waysBy(w, ways, ALONG_WAY).map(([u]) => Math.floor(u))).size > SHARE * (w.u1 - w.u0);
}

// How deep the arcade behind a wall is: twice how far the way under it runs behind the wall (mapped in its
// middle), or the usual depth where none does.
function arcadeDepth(w, ways) {
  const behind = waysBy(w, ways, DEPTH[1] + 1).map(([, off]) => -off).filter((d) => d > 0.5).sort((a, c) => a - c);
  const depth = behind.length >= 3 ? 2 * behind[behind.length >> 1] : DEPTH[2];
  return Math.min(DEPTH[1], Math.max(DEPTH[0], depth));
}

// The arcades along the walls of `shapes` ([{ b, walls }]): each wall that a way under arcades (`ways`, from
// arcadeWays) runs along and that has pillars on it, as { b, w, depth, floor, top, pillars: [{ u0, u1, ring, draw }] }.
// A pillar on two houses' line is drawn with the first. `pillars` are the survey's outlines, [[x, z], ...] as the
// buildings have them; `groundAt(x, z)` the ground; `storeyOf(b, walls)` a building's storey in m, or NaN.
export function findArcades(shapes, ways, pillars, groundAt, storeyOf) {
  const cells = new Cells(CELL);
  for (const ring of pillars) {
    const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length, cz = ring.reduce((s, p) => s + p[1], 0) / ring.length;
    cells.addBox(cx, cz, cx, cz, { ring, cx, cz });
  }
  const found = [], drawn = new Set();
  for (const { b, walls } of shapes) {
    for (const w of walls) {
      if (w.u1 - w.u0 < 2 || !overArcade(w, ways)) continue;
      const [x0, , z0] = wallPoint(w, w.u0, 0), [x1, , z1] = wallPoint(w, w.u1, 0);
      const on = [];
      for (const p of cells.near((x0 + x1) / 2, (z0 + z1) / 2, ON_FRONT + Math.hypot(x1 - x0, z1 - z0) / 2)) {
        const [u, off] = inWall(w, p.cx, p.cz);
        if (Math.abs(off) > ON_FRONT || u < w.u0 - 0.2 || u > w.u1 + 0.2) continue;
        const us = p.ring.map(([x, z]) => inWall(w, x, z)[0]);
        on.push({ u0: Math.max(w.u0, Math.min(...us)), u1: Math.min(w.u1, Math.max(...us)), ring: p.ring, p });
      }
      if (!on.length) continue;
      on.sort((a, c) => a.u0 - c.u0);
      // the ground in front of the front at either end, and the ceiling over the higher one
      const before = (u) => { const [x, , z] = wallPoint(w, u, 1.0); return groundAt(x, z); };
      const g0 = before(w.u0 + 0.3), g1 = before(w.u1 - 0.3);
      if (!Number.isFinite(g0) || !Number.isFinite(g1)) continue;
      const storey = storeyOf(b, walls), high = Math.min(ARCADE_HEIGHT[1], Math.max(ARCADE_HEIGHT[0], Number.isFinite(storey) ? storey : 3.6));
      const top = Math.max(g0, g1) + high;
      if (w.bottom > top) continue;   // a dormer's front, or the edge of a roof, over it
      for (const o of on) {
        o.draw = !drawn.has(o.p);
        drawn.add(o.p);
      }
      found.push({ b, w, depth: arcadeDepth(w, ways), floor: [g0, g1], top, pillars: on });
    }
  }
  return found;
}

// The part of a polygon of corners ([x, y, z, ...colour]) where f >= 0.
function clip(poly, f) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], fa = f(a), fb = f(b);
    if (fa >= 0) out.push(a);
    if ((fa >= 0) !== (fb >= 0)) {
      const t = fa / (fa - fb);
      out.push(a.map((v, k) => (k < 3 ? v + (b[k] - v) * t : v)));
    }
  }
  return out;
}

// Each arcade's room taken out of the walls of `buildings` (only walls: what stands upright), and its pillars,
// arches, ceiling, back wall and ends added to the building over it. Changes the buildings' position, colour,
// index and box; returns the buildings it changed.
export function buildArcades(buildings, arcades, groundAt) {
  const cells = new Cells(CELL);
  for (const a of arcades) {
    const [x0, , z0] = wallPoint(a.w, a.w.u0, 0), [x1, , z1] = wallPoint(a.w, a.w.u1, 0), r = a.depth + ALONG + 1;
    cells.addBox(Math.min(x0, x1) - r, Math.min(z0, z1) - r, Math.max(x0, x1) + r, Math.max(z0, z1) + r, a);
  }
  const changed = new Map();
  for (const b of buildings) {
    // the arcades over the building's box (x east is its e, z south its -n)
    const mine = cells.near((b.min[0] + b.max[0]) / 2, -(b.min[1] + b.max[1]) / 2, Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1]) / 2);
    if (!mine.length) continue;
    const p = b.position, c = b.colour, polys = [];
    let cut = false;
    const corner = (i) => [p[3 * i], p[3 * i + 1], p[3 * i + 2], c[4 * i], c[4 * i + 1], c[4 * i + 2], c[4 * i + 3]];
    for (let t = 0; t < b.index.length; t += 3) {
      let parts = [[0, 1, 2].map((k) => corner(b.index[t + k]))];
      const n = cross(sub(parts[0][1], parts[0][0]), sub(parts[0][2], parts[0][0])), len = Math.hypot(...n);
      if (len > 1e-9 && Math.abs(n[1]) < 0.2 * len) {
        for (const a of mine) {
          // the arcade's room, in its front's frame: along it, out of it (to the street), and below its ceiling.
          // A wall across the arcade is taken out a little beyond the front's ends; the front itself not
          const across = Math.abs(n[0] * a.w.n[0] + n[2] * a.w.n[1]) < 0.7 * len, tol = across ? ALONG : 0.02;
          const u = (q) => inWall(a.w, q[0], q[2])[0], off = (q) => inWall(a.w, q[0], q[2])[1];
          const sides = [(q) => u(q) - (a.w.u0 - tol), (q) => a.w.u1 + tol - u(q), (q) => off(q) + a.depth, (q) => 0.4 - off(q), (q) => a.top - q[1]];
          parts = parts.flatMap((poly) => {
            const outside = [];
            let rest = poly;
            for (const f of sides) {
              const piece = clip(rest, (q) => -f(q));
              if (piece.length >= 3) outside.push(piece);
              rest = clip(rest, f);
              if (rest.length < 3) return [poly];
            }
            cut = true;
            return outside;
          });
        }
      }
      polys.push(...parts);
    }
    if (cut) changed.set(b, polys);
  }
  for (const a of arcades) {
    if (!changed.has(a.b)) changed.set(a.b, [...polygonsOf(a.b)]);
    changed.get(a.b).push(...arcadeParts(a, arcades, groundAt));
  }
  for (const [b, polys] of changed) {
    const position = [], colour = [], index = [], ids = new Map();
    for (const poly of polys) {
      const id = poly.map((q) => {
        const key = q.map((v, k) => (k < 3 ? v.toFixed(4) : v)).join();
        if (!ids.has(key)) {
          ids.set(key, ids.size);
          position.push(q[0], q[1], q[2]);
          colour.push(q[3], q[4], q[5], q[6]);
        }
        return ids.get(key);
      });
      for (let i = 1; i + 1 < id.length; i++) if (id[0] !== id[i] && id[i] !== id[i + 1] && id[0] !== id[i + 1]) index.push(id[0], id[i], id[i + 1]);
    }
    // its box again (east, north, height), as the pillars reach out of the front and the back wall into the ground
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < position.length; i += 3) {
      const q = [position[i], -position[i + 2], position[i + 1]];
      for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], q[k]); max[k] = Math.max(max[k], q[k]); }
    }
    Object.assign(b, { position: new Float32Array(position), colour: new Uint8Array(colour), index: new Uint32Array(index), min, max });
  }
  return new Set(changed.keys());
}

// A building's triangles as polygons of corners [x, y, z, r, g, b, a].
function* polygonsOf(b) {
  const p = b.position, c = b.colour;
  for (let t = 0; t < b.index.length; t += 3) {
    yield [0, 1, 2].map((k) => { const i = b.index[t + k]; return [p[3 * i], p[3 * i + 1], p[3 * i + 2], c[4 * i], c[4 * i + 1], c[4 * i + 2], c[4 * i + 3]]; });
  }
}

// The arcade whose front goes on from this one's end (`end`: -1 at u0, 1 at u1), or null.
function nextArcade(a, arcades, end) {
  const u = end < 0 ? a.w.u0 : a.w.u1;
  return arcades.find((o) => {
    if (o === a || o.w.n[0] * a.w.n[0] + o.w.n[1] * a.w.n[1] < 0.99) return false;
    const [ou0, off0] = inWall(a.w, ...pick(wallPoint(o.w, o.w.u0, 0))), [ou1, off1] = inWall(a.w, ...pick(wallPoint(o.w, o.w.u1, 0)));
    return Math.abs(off0) < NEXT && Math.abs(off1) < NEXT && Math.abs((end < 0 ? Math.max(ou0, ou1) : Math.min(ou0, ou1)) - u) < NEXT;
  }) ?? null;
}
const pick = ([x, , z]) => [x, z];

// The arcade's pillars, arches, ceiling, back wall and ends, as polygons of corners [x, y, z, r, g, b, a], each
// wound to face the way it is seen from.
function arcadeParts(a, arcades, groundAt) {
  const w = a.w, at = (u, off, y) => wallPoint(w, u, off, y), out = [];
  const outward = [w.n[0], 0, w.n[1]], inward = outward.map((v) => -v), tangent = [-w.n[1], 0, w.n[0]];
  // a polygon facing `facing`: wound so that its normal points there
  const face = (corners, facing, colour) => {
    const n = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
    out.push((dot(n, facing) < 0 ? [...corners].reverse() : corners).map((q) => [...q, ...colour]));
  };
  const { u0, u1 } = w, low = Math.min(...a.floor) - 0.5;
  // the back wall, the shops' fronts, and the ceiling
  face([at(u0, -a.depth, low), at(u1, -a.depth, low), at(u1, -a.depth, a.top), at(u0, -a.depth, a.top)], outward, WALL);
  face([at(u0, 0, a.top), at(u1, 0, a.top), at(u1, -a.depth, a.top), at(u0, -a.depth, a.top)], [0, -1, 0], STONE);
  // its ends: closed where the next house's arcade doesn't go on; where it goes on, the step to a higher ceiling or
  // a deeper back wall is closed by the higher or deeper one
  for (const end of [-1, 1]) {
    const u = end < 0 ? u0 : u1, next = nextArcade(a, arcades, end), toNext = tangent.map((v) => v * end);
    if (!next) face([at(u, -a.depth, low), at(u, 0, low), at(u, 0, a.top), at(u, -a.depth, a.top)], toNext.map((v) => -v), STONE);
    else {
      if (a.top > next.top + 0.01) face([at(u, -a.depth, next.top), at(u, 0, next.top), at(u, 0, a.top), at(u, -a.depth, a.top)], toNext, STONE);
      if (a.depth > next.depth + 0.01) face([at(u, -a.depth, low), at(u, -next.depth, low), at(u, -next.depth, a.top), at(u, -a.depth, a.top)], toNext, STONE);
    }
  }
  // the pillars: the survey's outlines, from the ground to the ceiling
  for (const { ring, draw } of a.pillars) {
    if (!draw) continue;
    const pts = ring.at(-1)[0] === ring[0][0] && ring.at(-1)[1] === ring[0][1] ? ring.slice(0, -1) : ring;
    const cx = pts.reduce((s, q) => s + q[0], 0) / pts.length, cz = pts.reduce((s, q) => s + q[1], 0) / pts.length;
    const g = groundAt(cx, cz), base = (Number.isFinite(g) ? g : Math.min(...a.floor)) - 0.3;
    for (let i = 0; i < pts.length; i++) {
      const [x0, z0] = pts[i], [x1, z1] = pts[(i + 1) % pts.length];
      const facing = [z1 - z0, 0, -(x1 - x0)];
      if (facing[0] * ((x0 + x1) / 2 - cx) + facing[2] * ((z0 + z1) / 2 - cz) < 0) { facing[0] = -facing[0]; facing[2] = -facing[2]; }
      face([[x0, base, z0], [x1, base, z1], [x1, a.top, z1], [x0, a.top, z0]], facing, STONE);
    }
  }
  // the arches, between one pillar and the next (or a wall's end where no pillar stands there); pillars that touch,
  // or nearly, have none between them
  const supports = a.pillars.map((p) => [p.u0, p.u1]);
  if (supports[0][0] - u0 > 0.8) supports.unshift([u0, u0]);
  if (u1 - supports.at(-1)[1] > 0.8) supports.push([u1, u1]);
  const N = 10;
  for (let i = 0; i + 1 < supports.length; i++) {
    const s0 = supports[i][1], span = supports[i + 1][0] - s0;
    if (span < 0.4) continue;
    const rise = Math.min(0.9, Math.max(0.2, RISE * span)), spring = a.top - CROWN - rise;
    const arch = (k) => [s0 + span * k / N, spring + rise * (1 - (2 * k / N - 1) ** 2)];
    for (let k = 0; k < N; k++) {
      const [ua, ya] = arch(k), [ub, yb] = arch(k + 1);
      const front = [at(ua, 0, ya), at(ub, 0, yb), at(ub, 0, a.top), at(ua, 0, a.top)];
      face(front, outward, STONE);
      face(front, inward, STONE);
      // the arch's underside, as deep as SOFFIT, and its back
      face([at(ua, 0, ya), at(ub, 0, yb), at(ub, -SOFFIT, yb), at(ua, -SOFFIT, ya)], [0, -1, 0], STONE);
      face([at(ua, -SOFFIT, ya), at(ub, -SOFFIT, yb), at(ub, -SOFFIT, a.top), at(ua, -SOFFIT, a.top)], inward, STONE);
    }
  }
  return out;
}

// The doors (source/swissdoors.py, in the buildings' format) that stood on a front that an arcade was built behind,
// moved to its back wall, where the shops' and houses' doors are. Returns how many were moved.
export function doorsToArcades(doors, arcades) {
  const cells = new Cells(CELL);
  for (const a of arcades) {
    const [x0, , z0] = wallPoint(a.w, a.w.u0, 0), [x1, , z1] = wallPoint(a.w, a.w.u1, 0);
    cells.addBox(Math.min(x0, x1) - 1, Math.min(z0, z1) - 1, Math.max(x0, x1) + 1, Math.max(z0, z1) + 1, a);
  }
  let moved = 0;
  for (const door of doors) {
    const x = (door.min[0] + door.max[0]) / 2, z = -(door.min[1] + door.max[1]) / 2;
    const a = cells.near(x, z).find((o) => {
      const [u, off] = inWall(o.w, x, z);
      return u > o.w.u0 && u < o.w.u1 && off > -0.5 && off < 1.0;
    });
    if (!a) continue;
    const dx = -a.w.n[0] * a.depth, dz = -a.w.n[1] * a.depth, position = Float32Array.from(door.position);
    for (let i = 0; i < position.length; i += 3) { position[i] += dx; position[i + 2] += dz; }
    Object.assign(door, { position, min: [door.min[0] + dx, door.min[1] - dz, door.min[2]], max: [door.max[0] + dx, door.max[1] - dz, door.max[2]] });
    moved++;
  }
  return moved;
}
