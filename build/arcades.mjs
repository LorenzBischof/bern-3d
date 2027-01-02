// The old town's arcades ("Lauben"), the passages through houses and the doors over the old town's cellars' stairs, from what the cadastral survey and the laser scan have of them
// (tiles/arcades.json, source/arcades.py, which says what is measured), built into the buildings that stand over them: the city's
// model closes a house with its front at the arcade's pillars, from the street to the roof, on the very line of the survey. Under each
// house, what stands in the arcade's outline below its ceiling is taken out; in its place come the arches in its front, the
// pillars, the floor, the ceiling and the back wall with the shops, along the outline. A passage is the same, with level lintels
// over its ends and plain walls.
//
// Points here are [east, north, height] in m from ORIGIN; a building has them as x = east, y = height, z = -north.
import { ShapeUtils, Vector2 } from 'three';
import { Cells } from './bridges.mjs';
import { betweenArrays, clip as clipped } from './tunnels.mjs';

const REACH = 0.35;    // m in front of a front that is taken out with it: what stands out from the wall
const EDGE = 0.03;     // m: sides that lie on each other
const SOFFIT = 0.5;    // m, how deep the arches are (a usual size: nothing says it)
const STEPS = 10;      // straight pieces an arch is made of
export const DOWN = 0.5;   // m that walls and pillars reach under the floor
const FOOT = 2.0;      // m, the same at a front, where the street may be lower
const UNDER = 0.05;    // m that the ground is kept under the floor and the cellars' doors
const ALONG = 0.4;     // m from a front that the ground is kept to the street's height...
const BEFORE = 1.2;    // ...this far before it
const CELL = 25;
// What has no windows: alpha 1 of 255, below a half, so the viewer draws it in the walls' colour as the front above it, and
// NO_WINDOWS, so facades.mjs puts none on it; BACK is a back wall, whose shops it does draw. The others have their own colour, as a roof has: the floor is asphalt or stone (the building
// code, Art. 85), the cellars' doors oak ("Praxisblatt Altstadt: Kellerabgänge").
export const NO_WINDOWS = 1, BACK = 2;
const STONE = [0, 0, 0, NO_WINDOWS], SHOPS = [0, 0, 0, BACK], FLOOR = [138, 136, 131, 255], OAK = [122, 96, 68, 255];
// a passage's walls and ceiling, darker than the front, as little daylight gets in there (a guess)
const INSIDE = [122, 118, 111, 255];

export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

// Whether a point [east, north] is in rings (the outer first, then holes).
export function inRings([e, n], rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ea, na] = ring[i], [eb, nb] = ring[j];
      if ((na > n) !== (nb > n) && e < (eb - ea) * (n - na) / (nb - na) + ea) inside = !inside;
    }
  }
  return inside;
}

// The pieces of the segment from a to b that are in rings (or, with `inside` false, that aren't), as [from, to].
function within(a, b, rings, inside = true) {
  const at = [0, 1], d = [b[0] - a[0], b[1] - a[1]];
  for (const ring of rings) {
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length], s = [q[0] - p[0], q[1] - p[1]], det = d[0] * s[1] - d[1] * s[0];
      if (Math.abs(det) < 1e-9) return;
      const t = ((p[0] - a[0]) * s[1] - (p[1] - a[1]) * s[0]) / det, u = ((p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0]) / det;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) at.push(t);
    });
  }
  at.sort((x, y) => x - y);
  return at.slice(1).map((t, i) => [at[i], t]).filter(([s, t]) => (t - s) * Math.hypot(...d) > 0.01 && inRings(lerp(a, b, (s + t) / 2), rings) === inside)
    .map(([s, t]) => [lerp(a, b, s), lerp(a, b, t)]);
}

// How far a point is from the segment from a to b, and where along it (0 to 1) it is nearest.
function toSegment([e, n], a, b) {
  const de = b[0] - a[0], dn = b[1] - a[1], t = Math.min(1, Math.max(0, ((e - a[0]) * de + (n - a[1]) * dn) / (de * de + dn * dn || 1)));
  return [Math.hypot(a[0] + de * t - e, a[1] + dn * t - n), t];
}

// Whether a point is within `reach` of a ring's line.
export const onLine = (p, ring, reach) => ring.some((a, i) => toSegment(p, a, ring[(i + 1) % ring.length])[0] < reach);

export function trianglesOf(rings) {
  const points = rings.flat();
  return ShapeUtils.triangulateShape(rings[0].map(([e, n]) => new Vector2(e, n)), rings.slice(1).map((r) => r.map(([e, n]) => new Vector2(e, n))))
    .map((t) => t.map((i) => points[i]));
}

// The arcades' parts and the cellars' doors of tiles/arcades.json, from ORIGIN: { parts, cellars }. A part gets `rings`, its `sides`
// ({ a, b, kind, out: its normal out of the part, next: the part it goes on in }) and `floor(point)`.
export function readArcades(rows, origin) {
  const local = ([e, n, ...rest]) => [e - origin[0], n - origin[1], ...rest];
  const parts = [], cellars = [], cells = new Cells(CELL);
  for (const row of rows) {
    if (row.cellar) {
      cellars.push({ ring: counterclockwise(row.cellar.map(local)), foot: row.foot });
      continue;
    }
    const rings = row.outline.map((ring) => ring.map(local));
    const [h, east, north] = row.floor, [e0, n0] = rings[0][0];
    const part = { rings, passage: row.passage, ceiling: row.ceiling, pillars: row.pillars.map((ring) => counterclockwise(ring.map(local))), holes: row.hole.map((ring) => counterclockwise(ring.map(local))),
      openings: row.openings.map(([a, b, crown, rise]) => ({ a: local(a), b: local(b), crown, rise })),
      floor: ([e, n]) => h + east * (e - e0) + north * (n - n0), sides: [] };
    for (const ring of rings) {
      ring.forEach(([ea, na, kind], i) => {
        const [eb, nb] = ring[(i + 1) % ring.length], length = Math.hypot(eb - ea, nb - na);
        if (length < 1e-6) return;
        part.sides.push({ a: [ea, na], b: [eb, nb], kind: kind === 'wall' && part.passage ? 'end' : kind, length, out: [(nb - na) / length, (ea - eb) / length] });
      });
    }
    part.box = boxOf(rings[0]);
    cells.addBox(...part.box, part);
    parts.push(part);
  }
  for (const part of parts) {
    for (const side of part.sides) {
      if (side.kind !== 'next') continue;
      const middle = lerp(side.a, side.b, 0.5);
      side.next = cells.near(...middle, EDGE).find((o) => o !== part && o.sides.some((s) => s.kind === 'next' && toSegment(middle, s.a, s.b)[0] < EDGE));
      // the next house's part was left out: closed there
      if (!side.next) side.kind = 'end';
    }
  }
  return { parts, cellars, cells };
}

const clip = (poly, f) => clipped(poly, f, betweenArrays);
const area = (poly) => {
  const sum = [0, 0, 0];
  for (let i = 1; i + 1 < poly.length; i++) cross(sub(poly[i], poly[0]), sub(poly[i + 1], poly[0])).forEach((v, k) => { sum[k] += v / 2; });
  return Math.hypot(...sum);
};

// A convex polygon cut by the half planes f >= 0 of `sides`: { inside, outside }, what is in all of them and the pieces that aren't;
// nothing where none of it is inside. What lies on the line of one is outside: a wall there is the next shape's to cut.
export function cutOut(poly, sides) {
  const outside = [];
  let inside = poly;
  for (const f of sides) {
    if (inside.every((q) => f(q) < 1e-3)) return {};
    const beyond = clip(inside, (q) => -f(q));
    if (beyond.length >= 3 && area(beyond) > 1e-6) outside.push(beyond);
    inside = clip(inside, f);
    if (inside.length < 3 || area(inside) < 1e-6) return {};
  }
  return { inside, outside };
}

const turnOf = (ring) => Math.sign(ring.reduce((s, [e, n], i) => { const [f, m] = ring[(i + 1) % ring.length]; return s + (e - ring[0][0]) * (m - ring[0][1]) - (f - ring[0][0]) * (n - ring[0][1]); }, 0));
const counterclockwise = (ring) => (turnOf(ring) < 0 ? ring.toReversed() : ring);
const boxOf = (ring) => [Math.min(...ring.map((p) => p[0])), Math.min(...ring.map((p) => p[1])), Math.max(...ring.map((p) => p[0])), Math.max(...ring.map((p) => p[1]))];
// How far a point is inside each side of a convex counterclockwise ring, for points as `en` reads their [east, north].
const sidesOf = (ring, en = (q) => q) => ring.map(([e, n], i) => {
  const [f, m] = ring[(i + 1) % ring.length], length = Math.hypot(f - e, m - n) || 1;
  return (q) => { const [x, y] = en(q); return ((f - e) * (y - n) - (m - n) * (x - e)) / length; };
});

// What is taken out of the walls for a part, as convex shapes in plan, each { ring (counterclockwise), top, along }: its outline, a strip before
// its fronts, for walls that face as they do (`along`; not a passage's beside them), and one on the line to the next house's part, as high as the arcade goes on there.
function roomOf(part) {
  const grown = (a, b, out, back, front) => [[a[0] - out[0] * back, a[1] - out[1] * back], [a[0] + out[0] * front, a[1] + out[1] * front],
    [b[0] + out[0] * front, b[1] + out[1] * front], [b[0] - out[0] * back, b[1] - out[1] * back]];
  return [...trianglesOf(part.rings).map((ring) => ({ ring, top: part.ceiling })),
    ...part.sides.filter((s) => s.kind === 'front').map((s) => ({ ring: grown(s.a, s.b, s.out, EDGE, REACH), top: part.ceiling, along: s.out })),
    ...part.sides.filter((s) => s.kind === 'next').map((s) => ({ ring: grown(s.a, s.b, s.out, EDGE, EDGE), top: Math.min(part.ceiling, s.next.ceiling) }))]
    .map((shape) => ({ ...shape, ring: counterclockwise(shape.ring) }));
}

// Each part's room taken out of the walls of `buildings` (only walls: what stands upright), and its arches, pillars, floor,
// ceiling and back wall, and the cellars' doors, added to the building over it: the one most was taken out of. Changes the buildings' position,
// colour, index and box; returns { changed: a Map with the buildings it changed, built: the parts, doors: the cellars that got them }.
export function buildArcades(buildings, { parts, cellars, cells }) {
  const changed = new Map(), taken = new Map(parts.map((p) => [p, new Map()]));
  for (const part of parts) part.room = roomOf(part);
  for (const b of buildings) {
    // (x east is its e, z south its -n)
    const mine = cells.near((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1]) / 2)
      .filter((a) => a.box[0] < b.max[0] + 1 && a.box[2] > b.min[0] - 1 && a.box[1] < b.max[1] + 1 && a.box[3] > b.min[1] - 1 && a.ceiling > b.min[2]);
    if (!mine.length) continue;
    const polys = [];
    let cut = false;
    for (const poly of polygonsOf(b)) {
      const n = cross(sub(poly[1], poly[0]), sub(poly[2], poly[0])), low = Math.min(poly[0][1], poly[1][1], poly[2][1]);
      let pieces = [poly];
      if (Math.abs(n[1]) < 0.2 * Math.hypot(...n)) {
        for (const a of mine) {
          if (low >= a.ceiling) continue;
          for (const { ring, top, along } of a.room) {
            if (along && Math.abs(n[0] * along[0] - n[2] * along[1]) < 0.7 * Math.hypot(...n)) continue;
            const sides = [(q) => top - q[1], ...sidesOf(ring, (q) => [q[0], -q[2]])];
            pieces = pieces.flatMap((piece) => {
              const { inside, outside } = cutOut(piece, sides);
              if (!inside) return [piece];
              cut = true;
              taken.get(a).set(b, (taken.get(a).get(b) ?? 0) + area(inside));
              return outside;
            });
          }
        }
      }
      polys.push(...pieces);
    }
    if (cut) changed.set(b, polys);
  }
  const built = [];
  for (const part of parts) {
    const over = [...taken.get(part)].sort((a, c) => c[1] - a[1])[0]?.[0];
    if (!over) continue;
    part.over = over;
    part.cellars = [];
    built.push(part);
  }
  const doors = [];
  for (const cellar of cellars) {
    const box = boxOf(cellar.ring), middle = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    const to = (p) => Math.min(...p.sides.filter((s) => s.kind === 'front').map((s) => toSegment(middle, s.a, s.b)[0]));
    // it may lie across the line between two houses' parts
    const beside = cells.near(...middle, 3).filter((p) => p.over && p.box[0] < box[2] + 1 && p.box[2] > box[0] - 1 && p.box[1] < box[3] + 1 && p.box[3] > box[1] - 1);
    if (!beside.length) continue;
    changed.get(beside.reduce((m, p) => (to(p) < to(m) ? p : m)).over).push(...cellarDoors(cellar));
    doors.push(cellar);
    for (const p of beside) p.cellars.push(cellar);
  }
  for (const part of built) changed.get(part.over).push(...partOf(part));
  for (const [b, polys] of changed) {
    if (!polys.length) throw new Error(`building ${b.egid}: nothing left of it but an arcade`);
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
  return { changed, built, doors };
}

// A building's triangles as polygons of corners [x, y, z, r, g, b, a].
function* polygonsOf(b) {
  const p = b.position, c = b.colour;
  for (let t = 0; t < b.index.length; t += 3) {
    yield [0, 1, 2].map((k) => { const i = b.index[t + k]; return [p[3 * i], p[3 * i + 1], p[3 * i + 2], c[4 * i], c[4 * i + 1], c[4 * i + 2], c[4 * i + 3]]; });
  }
}

// Collects polygons given as corners [east, north, height], each wound to face `facing`, as a building's corners.
function faces() {
  const out = [];
  return { out, face(corners, facing, colour) {
    const n = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
    out.push((dot(n, facing) < 0 ? corners.toReversed() : corners).map(([e, m, h]) => [e, h, -m, ...colour]));
  } };
}
const at = ([e, n], h) => [e, n, h];

// Where a front's side is open: where along it (0 to 1) its openings begin and end, [[t0, t1, opening], ...].
export function opensOn(side, openings) {
  const found = [];
  for (const o of openings) {
    const [da, ta] = toSegment(o.a, side.a, side.b), [db, tb] = toSegment(o.b, side.a, side.b), middle = lerp(side.a, side.b, 0.5);
    // the side is on the opening's line, though it may be only a part of it
    if (Math.min(da, db, toSegment(middle, o.a, o.b)[0], toSegment(lerp(o.a, o.b, 0.5), side.a, side.b)[0]) > 0.3) continue;
    if (Math.abs((o.b[0] - o.a[0]) * side.out[0] + (o.b[1] - o.a[1]) * side.out[1]) > 0.3 * Math.hypot(o.b[0] - o.a[0], o.b[1] - o.a[1])) continue;
    if (Math.abs(tb - ta) * side.length > 0.02) found.push([Math.min(ta, tb), Math.max(ta, tb), o]);
  }
  return found.sort((a, c) => a[0] - c[0]);
}

// How high an opening is at a point of its front: under half an ellipse.
export function archAt(o, point) {
  const x = 2 * toSegment(point, o.a, o.b)[1] - 1;
  return o.crown - o.rise * (1 - Math.sqrt(Math.max(0, 1 - x * x)));
}

// A part's arches, pillars, floor, ceiling, back wall and ends.
function partOf(part) {
  const { out, face } = faces(), top = part.ceiling, up = [0, 0, 1], down = [0, 0, -1], stone = part.passage ? INSIDE : STONE;
  const wall = (a, b, low, high, facing, colour) => face([at(a, low(a)), at(b, low(b)), at(b, high), at(a, high)], [...facing, 0], colour);
  const under = (p) => part.floor(p) - DOWN, foot = (p) => part.floor(p) - FOOT;
  for (const t of trianglesOf(part.rings)) for (const facing of [down, up]) face(t.map((p) => at(p, top)), facing, stone);   // (from above, where no roof is over it)
  // the floor: without what of it lies on open stairs or a cellar's doors, which begin below it
  const gaps = [...part.holes, ...part.cellars.map((c) => c.ring)];
  for (const t of trianglesOf(part.rings)) {
    let pieces = [t];
    for (const hole of gaps) for (const h of trianglesOf([hole])) pieces = pieces.flatMap((p) => without(p, h));
    for (const p of pieces) face(p.map((q) => at(q, part.floor(q))), up, FLOOR);
  }
  // the floor's edge round them
  for (const gap of gaps) {
    gap.forEach((p, i) => {
      const q = gap[(i + 1) % gap.length];
      for (const [a, b] of within(p, q, part.rings)) {
        face([at(a, under(a)), at(b, under(b)), at(b, part.floor(b)), at(a, part.floor(a))], [p[1] - q[1], q[0] - p[0], 0], STONE);
      }
    });
  }
  for (const side of part.sides) {
    const { a, b, out: outward, kind, next } = side, inward = outward.map((v) => -v);
    if (kind === 'wall') wall(a, b, under, top, inward, SHOPS);
    else if (kind === 'end') wall(a, b, under, top, inward, stone);
    else if (kind === 'next') {
      if (top > next.ceiling + 0.01) wall(a, b, () => next.ceiling, top, inward, stone);
      wall(a, b, under, Math.max(part.floor(a), part.floor(b)), outward, STONE);   // the step down to a lower floor
    } else {
      // the step from the street, but where a cellar's doors come through
      for (const [p, q] of within(a, b, gaps, false)) {
        face([at(p, foot(p)), at(q, foot(q)), at(q, part.floor(q)), at(p, part.floor(p))], [...outward, 0], STONE);
      }
      let from = 0;
      const solid = (t0, t1) => {
        if ((t1 - t0) * side.length < 0.01) return;
        for (const facing of [outward, inward]) wall(lerp(a, b, t0), lerp(a, b, t1), foot, top, facing, STONE);
      };
      const deep = ([e, n]) => [e - outward[0] * SOFFIT, n - outward[1] * SOFFIT];
      for (const [t0, t1, o] of opensOn(side, part.openings)) {
        solid(from, t0);
        for (let k = 0; k < STEPS; k++) {
          const p = lerp(a, b, t0 + (t1 - t0) * k / STEPS), q = lerp(a, b, t0 + (t1 - t0) * (k + 1) / STEPS), hp = archAt(o, p), hq = archAt(o, q);
          face([at(p, hp), at(q, hq), at(q, top), at(p, top)], [...outward, 0], STONE);
          face([at(deep(p), hp), at(deep(q), hq), at(deep(q), top), at(deep(p), top)], [...inward, 0], STONE);
          face([at(p, hp), at(q, hq), at(deep(q), hq), at(deep(p), hp)], down, STONE);
        }
        from = Math.max(from, t1);
      }
      solid(from, 1);
    }
  }
  for (const ring of part.pillars) box(face, ring.map((p) => at(p, top)), Math.min(...ring.map(foot)), STONE);
  return out;
}

// What of stone stands up from `low` to a ring's corners, with a lid of its own colour.
function box(face, ring, low, lid) {
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-3) face([at(p, low), at(q, low), q, p], [q[1] - p[1], p[0] - q[0], 0], STONE);
  });
  for (const t of trianglesOf([ring])) face(t, [0, 0, 1], lid);
}

// The two doors that slope over a cellar's stair, between stone cheeks.
function cellarDoors({ ring, foot }) {
  const { out, face } = faces();
  box(face, ring, foot - DOWN, OAK);
  return out;
}

// A convex polygon in plan without what of it is in a triangle, as convex polygons.
const without = (poly, triangle) => cutOut(poly.map(([e, n]) => [e, n, 0]), sidesOf(counterclockwise(triangle))).outside ?? [poly];

// Keeps the ground (build/ground.mjs, readGround) under the arcades' floors and the cellars' doors that were built, but where the survey's open
// stairs are, and along the fronts as low as the street BEFORE m from them: its heights are a metre apart, so it climbs to the floor
// there without a step. `groundAt(x, z)` is its height. Under the houses its triangles are long and reach through an arcade
// without a corner in it: those of the cover `building` are cut at its outline. Returns how many corners it lowered and how many triangles it cut.
export function groundUnderArcades(grounds, parts, cellars, groundAt, building) {
  const streetAt = (p, part) => {
    const s = part.sides.filter((o) => o.kind === 'front').map((o) => [toSegment(p, o.a, o.b)[0], o]).sort((a, b) => a[0] - b[0])[0];
    if (!s || s[0] > ALONG) return Infinity;
    const h = groundAt(p[0] + s[1].out[0] * BEFORE, -(p[1] + s[1].out[1] * BEFORE));
    return Number.isFinite(h) ? h : Infinity;
  };
  const cells = new Cells(CELL);
  for (const part of parts) cells.addBox(part.box[0] - ALONG, part.box[1] - ALONG, part.box[2] + ALONG, part.box[3] + ALONG, (p) => (part.holes.some((h) => inRings(p, [h]) || onLine(p, h, EDGE)) ? Infinity
    
    : part.rings.some((r) => onLine(p, r, EDGE)) ? Math.min(part.floor(p), streetAt(p, part)) : inRings(p, part.rings) ? part.floor(p) - UNDER : streetAt(p, part)));
  for (const { ring, foot } of cellars) cells.addBox(...boxOf(ring), (p) => (inRings(p, [ring]) || onLine(p, ring, EDGE) ? foot - UNDER : Infinity));
  const lower = [];
  for (const { raw, e0, n0 } of grounds) {
    for (let c = 0; c < raw.length; c += 3) {
      const p = [e0 + raw[c] / 1000, n0 + raw[c + 1] / 1000], tests = cells.near(...p);
      if (!tests.length) continue;
      const top = Math.round(1000 * Math.min(...tests.map((f) => f(p))));
      if (raw[c + 2] > top) lower.push([raw, c + 2, top]);
    }
  }
  // only now, as each is measured against the ground as it was
  for (const [raw, c, top] of lower) raw[c] = top;
  const rooms = new Cells(CELL);
  let cut = 0;
  for (const part of parts) rooms.addBox(...part.box, trianglesOf(part.rings).map((t) => sidesOf(counterclockwise(t))));
  for (const g of grounds) {
    const { e0, n0, cover } = g, raw = Array.from(g.raw), tris = [], from = [];   // the triangles, and which each is a part of
    const before = cut;
    for (let t = 0; t < cover.length; t++) {
      const ids = [...g.tris.subarray(3 * t, 3 * t + 3)];
      let pieces = null;
      if (cover[t] === building) {
        const corners = ids.map((c) => [e0 + raw[3 * c] / 1000, n0 + raw[3 * c + 1] / 1000, raw[3 * c + 2] / 1000]), [w, s, e, n] = boxOf(corners);
        const near = rooms.near((w + e) / 2, (s + n) / 2, Math.max(e - w, n - s) / 2).flat();
        const rest = near.reduce((left, sides) => left.flatMap((piece) => cutOut(piece, sides).outside ?? [piece]), [corners]);
        if (rest.length !== 1 || rest[0] !== corners) pieces = rest;
      }
      if (!pieces) { tris.push(...ids); from.push(t); continue; }
      cut++;
      for (const piece of pieces) {
        const first = raw.length / 3;
        for (const [e, n, h] of piece) raw.push(Math.round((e - e0) * 1000), Math.round((n - n0) * 1000), Math.round(h * 1000));
        for (let i = 1; i + 1 < piece.length; i++) { tris.push(first, first + i, first + i + 1); from.push(t); }
      }
    }
    if (cut === before) continue;
    Object.assign(g, { raw: Int32Array.from(raw), tris: Uint32Array.from(tris), cover: Uint8Array.from(from, (t) => cover[t]), surface: Uint8Array.from(from, (t) => g.surface[t]),
      ...(g.underDeck && { underDeck: Uint8Array.from(from, (t) => g.underDeck[t]) }) });
  }
  return { lowered: lower.length, cut };
}

// What a passage takes out of a building's wall (facades.mjs): [[from, to, its ceiling], ...], the first two along the wall, in m from
// its first end.
export function opensInWall({ ends, n }, { cells }) {
  const a = [ends[0], -ends[1]], b = [ends[2], -ends[3]], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return cells.near(...lerp(a, b, 0.5), length / 2 + 1).filter((part) => part.over && part.passage).flatMap((part) => part.sides
    .filter((s) => s.kind === 'front' && n[0] * s.out[0] - n[1] * s.out[1] > 0.95
      && Math.abs((s.a[0] - a[0]) * n[0] - (s.a[1] - a[1]) * n[1]) < 0.65)
    .map((s) => [...[s.a, s.b].map((p) => toSegment(p, a, b)[1] * length).sort((x, y) => x - y), part.ceiling])
    .filter(([from, to]) => to - from > 0.02));
}

// The ceiling of the arcade that a building's wall (facades.mjs) stands over, along most of its length, or null.
export function overArcade({ ends, n }, { cells }) {
  const a = [ends[0], -ends[1]], b = [ends[2], -ends[3]], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  let over = 0, ceiling = -Infinity;
  for (const part of cells.near(...lerp(a, b, 0.5), length / 2 + 1)) {
    for (const s of part.over ? part.sides : []) {
      if (s.kind !== 'front' || n[0] * s.out[0] - n[1] * s.out[1] < 0.95) continue;
      // on the wall's line (its pieces are up to SAME_PLANE off it), and how much of it (the wall may be shorter than the side)
      if ([s.a, s.b].some((p) => Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) > 0.65 * length)) continue;
      const share = Math.abs(toSegment(s.b, a, b)[1] - toSegment(s.a, a, b)[1]);
      over += share;
      if (share > 0.02) ceiling = Math.max(ceiling, part.ceiling);
    }
  }
  return over > 0.5 ? ceiling : null;
}
