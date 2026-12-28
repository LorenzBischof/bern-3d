// The trees for build.mjs: where each of the city's trees stands, clear of the buildings and off the
// roads, in files of 2 x 2 km for the viewer.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cornerOf } from './grid.mjs';

// Spatial index of building and shelter footprints (exact 2D triangles in LV95 m from ORIGIN) so
// trees near houses never touch or intersect walls/eaves.
function buildObstacleIndex(obstacles) {
  const CELL = 32, PAD = 18;
  const grid = new Map();
  const entries = [];
  for (const b of obstacles) {
    const pos = b.position, idx = b.index;
    const tris = [];
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
      const ax = pos[i0], ay = -pos[i0 + 2];
      const bx = pos[i1], by = -pos[i1 + 2];
      const cx = pos[i2], cy = -pos[i2 + 2];
      // Keep every triangle with non-trivial 2D footprint or edge length (roofs + walls)
      const dx1 = bx - ax, dy1 = by - ay, dx2 = cx - ax, dy2 = cy - ay;
      if (dx1 * dx1 + dy1 * dy1 < 1e-4 && dx2 * dx2 + dy2 * dy2 < 1e-4) continue;
      tris.push(ax, ay, bx, by, cx, cy);
    }
    if (!tris.length) continue;
    const entry = { minX: b.min[0], minY: b.min[1], maxX: b.max[0], maxY: b.max[1], tris: new Float32Array(tris) };
    const id = entries.length;
    entries.push(entry);
    const c0 = Math.floor((entry.minX - PAD) / CELL), c1 = Math.floor((entry.maxX + PAD) / CELL);
    const r0 = Math.floor((entry.minY - PAD) / CELL), r1 = Math.floor((entry.maxY + PAD) / CELL);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const k = `${c},${r}`;
      let list = grid.get(k);
      if (!list) { list = []; grid.set(k, list); }
      list.push(id);
    }
  }
  const segDist = (px, py, ax, ay, bx, by) => {
    const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy;
    const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2)) : 0;
    const nx = ax + t * vx, ny = ay + t * vy;
    const dx = px - nx, dy = py - ny;
    return [dx * dx + dy * dy, dx, dy];
  };
  return (px, py, maxDist) => {
    const list = grid.get(`${Math.floor(px / CELL)},${Math.floor(py / CELL)}`);
    if (!list) return { dist: Infinity, dx: 0, dy: 0 };
    let best2 = maxDist * maxDist, bestDx = 0, bestDy = 0;
    for (let li = 0; li < list.length; li++) {
      const e = entries[list[li]];
      const ex = px < e.minX ? e.minX - px : px > e.maxX ? px - e.maxX : 0;
      const ey = py < e.minY ? e.minY - py : py > e.maxY ? py - e.maxY : 0;
      if (ex * ex + ey * ey >= best2) continue;
      const tris = e.tris;
      for (let t = 0; t < tris.length; t += 6) {
        const ax = tris[t], ay = tris[t + 1], bx = tris[t + 2], by = tris[t + 3], cx = tris[t + 4], cy = tris[t + 5];
        const e0 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
        const e1 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
        const e2 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
        if ((e0 >= 0 && e1 >= 0 && e2 >= 0) || (e0 <= 0 && e1 <= 0 && e2 <= 0)) {
          if (Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) > 1e-4) return { dist: 0, dx: 0, dy: 0 };
        }
        let d = segDist(px, py, ax, ay, bx, by);
        if (d[0] < best2) { best2 = d[0]; bestDx = d[1]; bestDy = d[2]; }
        d = segDist(px, py, bx, by, cx, cy);
        if (d[0] < best2) { best2 = d[0]; bestDx = d[1]; bestDy = d[2]; }
        d = segDist(px, py, cx, cy, ax, ay);
        if (d[0] < best2) { best2 = d[0]; bestDx = d[1]; bestDy = d[2]; }
      }
    }
    if (best2 >= maxDist * maxDist) return { dist: Infinity, dx: 0, dy: 0 };
    const dist = Math.sqrt(best2);
    return { dist, dx: dist > 1e-6 ? bestDx / dist : 0, dy: dist > 1e-6 ? bestDy / dist : 0 };
  };
}

// Whether a point is where a trunk would stand in a track's way: within CLEAR m of its middle, by its rank
// (source/swissrails.py; 3 a park's small railway), where it is in the open.
// A funicular's (4) is kept clear wider, and the crowns out of its cars' way: it runs through a cutting in the forest.
const CLEAR = 2.0, CLEAR_SMALL = 1.0, CLEAR_HILL = 3.5;   // m, with half a trunk
const CAR = 1.6;   // m from a funicular's middle that no crown reaches
// With `distances`, instead how far a point is from a funicular's track, up to that many m (Infinity beyond).
export function trackIndex(rails, distances = 0) {
  const CELL = 8, cells = new Map();
  rails.tracks.forEach((line, l) => {
    const rank = rails.meta[2 * l + 1], reach = distances ? (rank === 4 ? distances : -1) : rank === 3 ? CLEAR_SMALL : rank === 4 ? CLEAR_HILL : CLEAR;
    if (reach < 0) return;
    for (let i = 0; i + 1 < line.length; i++) {
      const [a, b] = [line[i], line[i + 1]];
      if (!a[3]) continue;
      for (let x = Math.floor((Math.min(a[0], b[0]) - reach) / CELL); x <= Math.floor((Math.max(a[0], b[0]) + reach) / CELL); x++)
        for (let y = Math.floor((Math.min(a[1], b[1]) - reach) / CELL); y <= Math.floor((Math.max(a[1], b[1]) + reach) / CELL); y++) {
          const k = `${x},${y}`;
          if (!cells.has(k)) cells.set(k, []);
          cells.get(k).push([a, b, reach]);
        }
    }
  });
  const near = (x, y) => cells.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? [];
  const distance = (x, y, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / len2)) : 0;
    return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t);
  };
  if (distances) return (x, y) => near(x, y).reduce((d, [a, b]) => Math.min(d, distance(x, y, a, b)), Infinity);
  return (x, y) => near(x, y).some(([a, b, reach]) => distance(x, y, a, b) < reach);
}

// The trees of the register (source/swisstrees.py) and the others the scan found
// (source/swissforest.py), in a file for each GROUP x GROUP km, trees/E-N.bin, so that the viewer
// (viewer/trees.js) can draw those in view before the rest are in: 12 bytes a tree, uint16 east
// and north in dm from its 1 km square's south-west corner, the ground in cm above the square's base,
// the height in cm; uint8 the crown's radius in dm, kind, variant, and 1 for a register tree. Within
// a square the trees are shuffled, the same at each build: the viewer thins far squares out by
// drawing only their first trees. trees.json lists the kinds and the files, each with its
// squares in order as [east, north in km, the ground's base in m, trees]. Their models
// (source/tree_models.mjs) as they are, in trees/ too.
//
// `files(layer)` lists a layer's squares as [path, name], `obstacles` are the buildings and
// shelters that no tree may touch, and `cover` says what the ground is at a point (coverIndex).
//
// `rails` are the tracks (readRails): no trunk may stand on one or in the way of what runs on it.
const GROUP = 2;   // km
export function writeTrees(tilesDir, out, index, files, obstacles, cover, rails) {
  const models = join(tilesDir, 'tree-models');
  const layers = [['trees', 1], ['forest', 0]].filter(([layer]) => existsSync(join(tilesDir, layer)) && index[layer]);
  if (!existsSync(models) || !layers.some(([layer]) => layer === 'trees')) {
    console.warn(`no ${join(tilesDir, 'trees')}, ${models} or trees in the index: no trees (source/swisstrees.py and source/tree_models.mjs make them)`);
    return;
  }
  if (!layers.some(([layer]) => layer === 'forest')) console.warn(`no ${join(tilesDir, 'forest')}: only the register's trees (source/swissforest.py makes the others)`);
  const kinds = index.trees.kinds;
  for (const [layer] of layers) if (JSON.stringify(index[layer].kinds) !== JSON.stringify(kinds)) throw new Error(`${layer}: other kinds than the register's`);
  // Model crown radii (90th percentile) and true outer horizontal reach from models.bin
  const mBuf = readFileSync(join(models, 'models.bin'));
  const mHead = JSON.parse(mBuf.subarray(4, 4 + mBuf.readUInt32LE(0)).toString());
  const modelRadius = kinds.map((name) => mHead.kinds.find((k) => k.name === name).variants[0].radius);
  const outerReach = kinds.map((name) => {
    const k = mHead.kinds.find((k) => k.name === name);
    return k.impostor.halfExt[0] * k.impostor.radius;
  });
  const nearestObstacle = buildObstacleIndex(obstacles);
  const CLEARANCE = 0.7;      // m gap between outermost tree leaves and nearest building wall/eave
  const FOREST_MIN_DIST = 1.5; // m: drop LiDAR-detected trees whose trunk is inside or <1.5 m from a building
  const REG_MIN_DIST = 2.2;    // m: nudge register trees (photo-traced to ±1-2 m) away from walls
  const MAX_NUDGE = 1.5;       // m: maximum nudge for a register tree near a wall
  const onTrack = trackIndex(rails), toHillTrack = trackIndex(rails, 12);
  // the nearest spot under the crown clear of the tracks, for a tree of the register (a scanned one: standing())
  const besideTrack = (x, y, r) => {
    if (!onTrack(x, y)) return { moved: false };
    for (let d = STEP; d <= r; d += STEP) for (let a = 0; a < 16; a++) {
      const px = x + d * Math.cos(a * Math.PI / 8), py = y + d * Math.sin(a * Math.PI / 8), at = cover(px, py);
      if (at && !onTrack(px, py)) return { moved: true, x: px, y: py, z: at.z };
    }
    return null;
  };
  // where a trunk may stand: under the crown, on cover that isn't BARE, with STEP m of it round
  const standing = (x, y, r) => {
    const here = cover(x, y);
    if (!onTrack(x, y) && (!here || !BARE.has(here.kind))) return { moved: false };
    for (let d = STEP; d <= r; d += STEP) for (let a = 0; a < 16; a++) {
      const dx = Math.cos(a * Math.PI / 8), dy = Math.sin(a * Math.PI / 8);
      const at = cover(x + d * dx, y + d * dy), beyond = cover(x + (d + STEP) * dx, y + (d + STEP) * dy);
      if (at && !BARE.has(at.kind) && beyond && !BARE.has(beyond.kind) && !onTrack(x + d * dx, y + d * dy)) return { moved: true, x: x + d * dx, y: y + d * dy, z: at.z };
    }
    return null;
  };
  const BARE = new Set(['Strasse_Weg', 'Bahn', 'Flugplatz', 'Gebaeude', 'Wasserbecken', 'Gewaesser_stehendes',
    'Gewaesser_fliessendes', 'Treppe', 'Fussgaengerstreifen'].map((k) => index.ground.kinds.indexOf(k)));
  const STEP = 0.5;
  const bySquare = new Map();
  let dropped = 0, nudged = 0, trimmed = 0, offRoad = 0, offGround = 0;
  for (const [layer, register] of layers) for (const [path, name] of files(layer)) {
    const [e0, n0] = cornerOf(name), b = readFileSync(path);
    const list = bySquare.get(name) ?? bySquare.set(name, []).get(name);
    for (let at = 0; at < b.length; at += 16) {
      let ed = b.readUInt16LE(at), nd = b.readUInt16LE(at + 2);
      let ground = b.readFloatLE(at + 4);
      let h = b.readUInt16LE(at + 8) / 100;
      let r = b.readUInt16LE(at + 10) / 100;
      const k = b[at + 12], v = b[at + 13];
      const mr = modelRadius[k], or = outerReach[k];
      // Apply the open-space minimum crown proportion first so trees away from houses keep full crowns
      r = Math.max(r, 0.7 * h * mr);
      let across = Math.min(r / mr, 1.4 * h);
      let outer = across * or;
      let px = e0 + ed / 10, py = n0 + nd / 10;
      // the scan finds a crown's top, not its trunk: where that is on a road, track, building or
      // water, the crown leans over it from beside, so the trunk goes to the nearest spot under the
      // crown where a tree can stand, or the tree is left out
      {
        const at = register ? besideTrack(px, py, r) : standing(px, py, r);
        if (!at) { offGround++; continue; }
        if (at.moved) {
          ed = Math.round((at.x - e0) * 10); nd = Math.round((at.y - n0) * 10);
          if (ed < 0 || ed > 9999 || nd < 0 || nd > 9999) { offGround++; continue; }
          px = e0 + ed / 10; py = n0 + nd / 10; ground = at.z; offRoad++;
        }
      }
      let obs = nearestObstacle(px, py, Math.max(outer + CLEARANCE + 0.5, REG_MIN_DIST + 0.5));
      if (!register) {
        if (obs.dist < FOREST_MIN_DIST) { dropped++; continue; }
      } else if (obs.dist === 0) {
        dropped++; continue;
      } else if (obs.dist < REG_MIN_DIST) {
        const shift = Math.min(MAX_NUDGE, REG_MIN_DIST - obs.dist);
        const ned = Math.max(0, Math.min(9999, Math.round(ed + obs.dx * shift * 10)));
        const nnd = Math.max(0, Math.min(9999, Math.round(nd + obs.dy * shift * 10)));
        const npx = e0 + ned / 10, npy = n0 + nnd / 10;
        const nobs = nearestObstacle(npx, npy, Math.max(outer + CLEARANCE + 0.5, REG_MIN_DIST + 0.5));
        if (nobs.dist > obs.dist) { ed = ned; nd = nnd; px = npx; py = npy; obs = nobs; nudged++; }
      }
      const avail = obs.dist - CLEARANCE;
      if (outer > avail) {
        if (!register && avail < 0.7) { dropped++; continue; }
        const maxAcross = Math.max(0.4, avail / or);
        // Floor to 0.1 m so uint8 dm quantization never rounds back into the wall
        const maxR = Math.floor(maxAcross * mr * 10) / 10;
        r = Math.max(0.3, Math.min(r, maxR));
        const effAcross = r / mr;
        if (effAcross < 0.45 * h) h = Math.max(3.5, effAcross / 0.45);
        trimmed++;
      }
      const room = toHillTrack(px, py) - CAR;
      if (r / mr * or > room) {
        r = Math.max(0.3, room / or * mr);
        h = Math.min(h, Math.max(3.5, r / mr / 0.25));   // no taller than a slender one of that crown
      }
      list.push({ ed, nd, ground, hCm: Math.round(h * 100), rDm: Math.min(255, Math.floor(r * 10 + 1e-6)), k, v, register });
    }
  }
  // a number from a tree's place, for its rank in the square
  const mix = (x) => { x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); return (x ^ (x >>> 16)) >>> 0; };
  const names = [...bySquare.keys()].sort().filter((n) => bySquare.get(n).length > 0), groups = new Map();
  const count = names.reduce((n, name) => n + bySquare.get(name).length, 0);
  mkdirSync(join(out, 'trees'), { recursive: true });
  for (const name of names) {
    const trees = bySquare.get(name);
    for (const t of trees) t.rank = mix(t.ed * 65536 + t.nd + t.register);
    trees.sort((p, q) => p.rank - q.rank);
    const base = Math.floor(Math.min(...trees.map((t) => t.ground)));
    const [east, north] = name.split('-').map(Number), corner = [east, north].map((km) => GROUP * Math.floor(km / GROUP)).join('-');
    const group = groups.get(corner) ?? groups.set(corner, { squares: [], records: [] }).get(corner);
    const records = Buffer.alloc(12 * trees.length);
    group.squares.push([east, north, base, trees.length]);
    group.records.push(records);
    for (const [i, t] of trees.entries()) {
      const o = 12 * i, ground = Math.round((t.ground - base) * 100);
      if (ground > 65535) throw new Error(`${name}: the ground ranges over more than 655 m`);
      records.writeUInt16LE(t.ed, o);
      records.writeUInt16LE(t.nd, o + 2);
      records.writeUInt16LE(ground, o + 4);
      records.writeUInt16LE(t.hCm, o + 6);
      records[o + 8] = t.rDm;
      records[o + 9] = t.k;
      records[o + 10] = t.v;
      records[o + 11] = t.register;
    }
  }
  const list = [...groups].map(([corner, { squares, records }]) => {
    const file = `trees/${corner}.bin`;
    writeFileSync(join(out, file), Buffer.concat(records));
    return { file, squares };
  });
  writeFileSync(join(out, 'trees.json'), JSON.stringify({ version: 3, kinds, files: list }));
  for (const f of readdirSync(models)) copyFileSync(join(models, f), join(out, 'trees', f));
  console.log(`${'trees'.padStart(30)}: ${count} trees (${dropped} dropped, ${nudged} nudged, ${trimmed} trimmed for building clearance; `
    + `of the scan's, ${offRoad} moved off a road, building or water and ${offGround} left out with nowhere to stand under the crown), ${(12 * count / 2 ** 20).toFixed(1)} MB`);
}
