// Bridge-to-street abutment transitions for build.mjs.
//
// The ground (source/swissground.py: swissSURFACE3D's ground points, and swissALTI3D's bare earth
// where the scan sees none) and the decks of the City of Bern's 3D model (Kunstbauten) are
// surveyed apart: where a street meets a deck they can differ by decimetres (15 to 35 cm against
// swissALTI3D), leaving a vertical step or the ground poking up through the deck, and where the
// scan sees no ground right before a deck, the bare earth there can plunge 1 to 3 m. The decks
// the scan adds where the city's model has none (source/bernstructures.py) are structures too;
// they have no parapets, so a side of one is an open edge where a street runs beside it within
// MAX_RISE.
//
// This module detects each structure's open deck abutment edges (where traffic enters from a
// street, sidewalk, rail or paved surface, excluding railings/parapets, underpasses and high
// canopies), gives the ground an edge along those abutment lines without T-junctions, ramps the
// dipping approach ground smoothly up to the deck height over REACH m, and clamps any ground
// vertices strictly under a deck safely below the deck surface so nothing clips through.
// Ground triangles tucked under a deck near its height are flagged (`g.underDeck`) so the build
// keeps street-side vertex normals flat across the abutment seam, where the street is lit as
// the deck (`g.seam`). The decks are drawn as ground (structurePieces in buildings.mjs), in the colour of what they lead to.

const APPROACH_COVERS = ['Strasse_Weg', 'Trottoir', 'Verkehrsinsel', 'Bahn', 'Bahnsteig', 'uebrige_befestigte', 'Fussgaengerstreifen',
  'Markierung_weiss', 'Markierung_blau', 'Markierung_gelb', 'Markierung_rot'];
const WATER_COVERS = ['Gewaesser_fliessendes', 'Gewaesser_stehendes', 'Wasserbecken'];

const DECK_NY = 0.85;       // |ny|/|n| for horizontal/gently-sloping deck faces
const MIN_AREA = 0.05;      // m²: ignore tiny post tops and sliver triangles
const SEG_STEP = 1.5;       // m: subdivide long deck boundary edges for abutment testing
const REACH = 8.0;          // m: approach blend length outside the abutment
const SIDE_TAPER = 3.0;     // m: lateral fade past the ends of an abutment line
const MAX_DIP = 3.5;        // m: largest bare-earth dip accepted right at the abutment (0.5 m out)
const MAX_RISE = 1.2;       // m: largest ground-over-deck offset accepted at the abutment
const SMALL_STEP = 0.5;     // m: a deck this near the ground beside it is joined to it, whatever lies beyond
const MAX_PLATEAU = 1.2;    // m: approach ground must come within this of deck within REACH
const DECK_CLEAR = 0.04;    // m: keep under-deck ground vertices at least this far below deck top
const ON_EDGE = 0.005;      // m: a deck's corner this near an edge of the ground is on it
const KERB_DOWN = 0.05;     // m: keep Randstein bottom vertices below the lower surface
const CELL = 8;             // m: spatial hash cell size

// Two whole numbers as one, for a Map's key: one is looked up for every corner near a structure,
// where a string cost seconds. Cells and the squares' mm (up to 1,000,000) stay within 2^21.
const pair = (i, j) => i * 2 ** 21 + j;

export class Cells {
  constructor(size = CELL) {
    this.size = size;
    this.map = new Map();
  }
  addBox(minE, minN, maxE, maxN, item) {
    const i0 = Math.floor(minE / this.size), i1 = Math.floor(maxE / this.size);
    const j0 = Math.floor(minN / this.size), j1 = Math.floor(maxN / this.size);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const k = pair(i, j);
        let arr = this.map.get(k);
        if (!arr) { arr = []; this.map.set(k, arr); }
        arr.push(item);
      }
    }
  }
  near(e, n, r = 0) {
    const i0 = Math.floor((e - r) / this.size), i1 = Math.floor((e + r) / this.size);
    const j0 = Math.floor((n - r) / this.size), j1 = Math.floor((n + r) / this.size);
    const out = [], seen = new Set();
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const arr = this.map.get(pair(i, j));
        if (!arr) continue;
        for (const item of arr) {
          if (!seen.has(item)) { seen.add(item); out.push(item); }
        }
      }
    }
    return out;
  }
  // whether `test` holds for anything in the cells of the box
  some(minE, minN, maxE, maxN, test) {
    for (let i = Math.floor(minE / this.size); i <= Math.floor(maxE / this.size); i++) {
      for (let j = Math.floor(minN / this.size); j <= Math.floor(maxN / this.size); j++) {
        if (this.map.get(pair(i, j))?.some(test)) return true;
      }
    }
    return false;
  }
}

const mixed = (from, to, t) => from.map((x, k) => x + t * (to[k] - x));

const smoothstep01 = (t) => {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
};

// Height on a 2D-projected triangle at (e, n), or null if outside.
function triHeightAt(tri, e, n) {
  if (e < tri.minE - 1e-4 || e > tri.maxE + 1e-4 || n < tri.minN - 1e-4 || n > tri.maxN + 1e-4) return null;
  const u0 = tri.e1 - tri.e0, u1 = tri.n1 - tri.n0;
  const v0 = tri.e2 - tri.e0, v1 = tri.n2 - tri.n0;
  const det = u0 * v1 - u1 * v0;
  if (Math.abs(det) < 1e-10) return null;
  const q0 = e - tri.e0, q1 = n - tri.n0;
  const wb = (q0 * v1 - q1 * v0) / det;
  const wc = (u0 * q1 - u1 * q0) / det;
  const wa = 1 - wb - wc;
  if (wa < -1e-4 || wb < -1e-4 || wc < -1e-4) return null;
  return wa * tri.h0 + wb * tri.h1 + wc * tri.h2;
}

// Extract top-surface horizontal deck triangles and vertical barrier faces of one structure.
function analyzeStructure(s) {
  const p = s.position;
  const horiz = [];
  const walls = new Cells(4);
  const addTris = (idx) => {
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      // glTF (x=e, y=h, z=-n) -> LV95-relative (e, n, h)
      const e0 = p[3 * a], h0 = p[3 * a + 1], n0 = -p[3 * a + 2];
      const e1 = p[3 * b], h1 = p[3 * b + 1], n1 = -p[3 * b + 2];
      const e2 = p[3 * c], h2 = p[3 * c + 1], n2 = -p[3 * c + 2];
      const ue = e1 - e0, un = n1 - n0, uh = h1 - h0;
      const ve = e2 - e0, vn = n2 - n0, vh = h2 - h0;
      const nx = un * vh - uh * vn, ny = uh * ve - ue * vh, nz = ue * vn - un * ve;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-8) continue;
      const minE = Math.min(e0, e1, e2), maxE = Math.max(e0, e1, e2);
      const minN = Math.min(n0, n1, n2), maxN = Math.max(n0, n1, n2);
      const minH = Math.min(h0, h1, h2), maxH = Math.max(h0, h1, h2);
      const area2d = 0.5 * Math.abs(nz);
      if (Math.abs(nz) > DECK_NY * len && area2d > MIN_AREA) {
        const normals = [a, b, c].map((v) => [s.normals[3 * v], -s.normals[3 * v + 2], s.normals[3 * v + 1]]);
        horiz.push({ e0, n0, h0, e1, n1, h1, e2, n2, h2, minE, maxE, minN, maxN, minH, maxH, normals });
      } else if (Math.abs(nz) < 0.5 * len && maxH - minH > 0.25) {
        // Vertical wall / parapet / railing face for rejecting non-entrance side edges
        const hlen = Math.hypot(nx, ny) || 1;
        walls.addBox(minE, minN, maxE, maxN, { minE, maxE, minN, maxN, minH, maxH, nx: nx / hlen, ny: ny / hlen });
      }
    }
  };
  addTris(s.solid);
  addTris(s.sheet);
  if (!horiz.length) return null;

  // Keep only top-surface deck faces (discard undersides and footings covered by a higher face)
  const allGrid = new Cells(8);
  for (const tri of horiz) allGrid.addBox(tri.minE, tri.minN, tri.maxE, tri.maxN, tri);
  const top = [];
  for (const tri of horiz) {
    const ce = (tri.e0 + tri.e1 + tri.e2) / 3;
    const cn = (tri.n0 + tri.n1 + tri.n2) / 3;
    const ch = (tri.h0 + tri.h1 + tri.h2) / 3;
    let covered = false;
    for (const o of allGrid.near(ce, cn, 0)) {
      if (o === tri || o.maxH <= ch + 0.05) continue;
      const zh = triHeightAt(o, ce, cn);
      if (zh !== null && zh > ch + 0.05) { covered = true; break; }
    }
    if (!covered) top.push(tri);
  }
  const topGrid = new Cells(8);
  for (const tri of top) topGrid.addBox(tri.minE, tri.minN, tri.maxE, tri.maxN, tri);
  return { top, topGrid, walls };
}

// Highest deck height at (e, n) from a Cells grid of triangles, within [minZ, maxZ].
function deckZAt(grid, e, n, minZ = -Infinity, maxZ = Infinity) {
  let best = null;
  for (const tri of grid.near(e, n, 0)) {
    if (tri.maxH < minZ || tri.minH > maxZ) continue;
    const z = triHeightAt(tri, e, n);
    if (z !== null && z >= minZ && z <= maxZ && (best === null || z > best)) best = z;
  }
  return best;
}

// 2D segment intersection: returns alpha along (a -> b) if segments properly cross (0.01 < alpha < 0.99).
function segmentCross(ae, an, be, bn, ce, cn, de, dn) {
  const r0 = be - ae, r1 = bn - an;
  const s0 = de - ce, s1 = dn - cn;
  const denom = r0 * s1 - r1 * s0;
  if (Math.abs(denom) < 1e-10) return null;
  const q0 = ce - ae, q1 = cn - an;
  const alpha = (q0 * s1 - q1 * s0) / denom;
  const beta = (q0 * r1 - q1 * r0) / denom;
  if (alpha <= 0.01 || alpha >= 0.99 || beta < -1e-4 || beta > 1 + 1e-4) return null;
  return { alpha, beta: Math.max(0, Math.min(1, beta)) };
}

// Where on the edge (a -> b) an end of an abutment segment is, as segmentCross tells it, or null.
function endOnEdge(ae, an, be, bn, seg) {
  const de = be - ae, dn = bn - an, length2 = de * de + dn * dn;
  for (const [e, n, beta] of [[seg.e0, seg.n0, 0], [seg.e1, seg.n1, 1]]) {
    const alpha = ((e - ae) * de + (n - an) * dn) / length2, margin = 2 * ON_EDGE / Math.sqrt(length2);
    if (alpha > margin && alpha < 1 - margin && Math.hypot(ae + alpha * de - e, an + alpha * dn - n) <= ON_EDGE) return { alpha, beta };
  }
  return null;
}

// Puts the ends of the abutment segments into the triangles of ground square `g` that they are in, so that splitting the edges
// that cross the segments (splitGroundAlongAbutments) leaves the ground an edge along all of the deck's, its corners too. What is
// within ON_EDGE of a triangle's side is left to that. Returns {corner: { zDeck, normal }}, the deck's there.
function cornersInGround(g, segments, waterKinds) {
  const corners = new Cells(4), targets = new Map(), seen = new Set();
  for (const s of segments) {
    for (const [e, n, zDeck, normal] of [[s.e0, s.n0, s.z0, s.normals[0]], [s.e1, s.n1, s.z1, s.normals[1]]]) {
      const x = Math.round((e - g.e0) * 1000), y = Math.round((n - g.n0) * 1000), key = pair(x, y);
      if (x <= 0 || y <= 0 || x >= 1e6 || y >= 1e6 || seen.has(key)) continue;
      seen.add(key);
      corners.addBox(x / 1000, y / 1000, x / 1000, y / 1000, { x, y, zDeck, normal });
    }
  }
  if (!seen.size) return targets;
  const raw = Array.from(g.raw), tris = [], from = [];
  const add = (a, b, c, t, points) => {
    const [ax, ay, bx, by, cx, cy] = [a, b, c].flatMap((v) => [raw[3 * v], raw[3 * v + 1]]), area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const inside = points.filter(({ x, y }) => [[ax, ay, bx, by], [bx, by, cx, cy], [cx, cy, ax, ay]].every(([px, py, qx, qy]) =>
      ((qx - px) * (y - py) - (qy - py) * (x - px)) * Math.sign(area) > 1000 * ON_EDGE * Math.hypot(qx - px, qy - py)));
    if (!inside.length) { tris.push(a, b, c); from.push(t); return; }
    const [target, ...rest] = inside, { x, y } = target, v = raw.length / 3;
    const u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / area, w = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / area;
    const h = raw[3 * a + 2] + u * (raw[3 * b + 2] - raw[3 * a + 2]) + w * (raw[3 * c + 2] - raw[3 * a + 2]);
    if (h / 1000 < target.zDeck - MAX_DIP || h / 1000 > target.zDeck + MAX_RISE) { add(a, b, c, t, rest); return; }
    raw.push(x, y, Math.round(h));
    targets.set(v, target);
    for (const [p, q] of [[a, b], [b, c], [c, a]]) add(p, q, v, t, rest);
  };
  for (let t = 0; t < g.cover.length; t++) {
    const a = g.tris[3 * t], b = g.tris[3 * t + 1], c = g.tris[3 * t + 2];
    const west = Math.min(raw[3 * a], raw[3 * b], raw[3 * c]) / 1000, east = Math.max(raw[3 * a], raw[3 * b], raw[3 * c]) / 1000;
    const south = Math.min(raw[3 * a + 1], raw[3 * b + 1], raw[3 * c + 1]) / 1000, north = Math.max(raw[3 * a + 1], raw[3 * b + 1], raw[3 * c + 1]) / 1000;
    const hit = !waterKinds.has(g.cover[t]) && corners.some(west, south, east, north, () => true);
    add(a, b, c, t, hit ? corners.near((west + east) / 2, (south + north) / 2, Math.max(east - west, north - south) / 2) : []);
  }
  Object.assign(g, { raw: new Int32Array(raw), tris: new Uint32Array(tris), cover: Uint8Array.from(from, (t) => g.cover[t]),
    surface: g.surface && Uint8Array.from(from, (t) => g.surface[t]) });
  return targets;
}

// Conforming edge split of ground square `g` along abutment segments (zero T-junctions).
function splitGroundAlongAbutments(g, segGrid, waterKinds) {
  let raw = g.raw, tris = g.tris, cover = g.cover, surface = g.surface;
  // the triangles with an edge near a segment; the others, nearly all, stay as they are
  let active = new Uint8Array(cover.length);
  for (let t = 0; t < active.length; t++) {
    const a = 3 * tris[3 * t], b = 3 * tris[3 * t + 1], c = 3 * tris[3 * t + 2];
    const west = Math.min(raw[a], raw[b], raw[c]), east = Math.max(raw[a], raw[b], raw[c]), south = Math.min(raw[a + 1], raw[b + 1], raw[c + 1]), north = Math.max(raw[a + 1], raw[b + 1], raw[c + 1]);
    active[t] = +segGrid.some(g.e0 + west / 1000 - 0.1, g.n0 + south / 1000 - 0.1, g.e0 + east / 1000 + 0.1, g.n0 + north / 1000 + 0.1, () => true);
  }
  if (!active.includes(1)) return new Map();
  const seamTargets = new Map(); // vertex index -> { zDeck, normal }, the deck's height (m) and normal there

  // once an edge a pass: most are crossed once, the long ones with the deck's corners on them more often
  for (let pass = 0; pass < 6; pass++) {
    const nt = tris.length / 3;
    const edgeSplit2d = new Map(); // canonical 2D edge key -> { alpha, eMm, nMm, zDeck, normal }
    // the split edges' ends, each place as one number: getMid makes the key only of an edge with
    // both ends among them (two places that came out the same number only cost that key)
    const ends = new Set(), xy = (v) => pair(raw[3 * v], raw[3 * v + 1]);
    const edgeKey2d = (a, b) => {
      const ae = raw[3 * a], an = raw[3 * a + 1], be = raw[3 * b], bn = raw[3 * b + 1];
      return ae < be || (ae === be && an < bn) ? `${ae},${an}|${be},${bn}` : `${be},${bn}|${ae},${an}`;
    };

    // 1. Find all 2D edges crossing an abutment segment near deck height
    for (let t = 0; t < nt; t++) {
      if (!active[t] || waterKinds.has(cover[t])) continue;
      for (let k = 0; k < 3; k++) {
        const a = tris[3 * t + k], b = tris[3 * t + (k + 1) % 3];
        const aeMm = raw[3 * a], anMm = raw[3 * a + 1];
        const beMm = raw[3 * b], bnMm = raw[3 * b + 1];
        if (aeMm === beMm && anMm === bnMm) continue; // vertical kerb edge
        // Canonical order (p -> q)
        const flip = aeMm > beMm || (aeMm === beMm && anMm > bnMm);
        const p = flip ? b : a, q = flip ? a : b;
        const pe = g.e0 + raw[3 * p] / 1000, pn = g.n0 + raw[3 * p + 1] / 1000, pz = raw[3 * p + 2] / 1000;
        const qe = g.e0 + raw[3 * q] / 1000, qn = g.n0 + raw[3 * q + 1] / 1000, qz = raw[3 * q + 2] / 1000;
        const me = 0.5 * (pe + qe), mn = 0.5 * (pn + qn), r = 0.5 * Math.hypot(qe - pe, qn - pn) + 0.1;
        // most edges are far from any abutment: the key only for those that aren't
        const near = segGrid.near(me, mn, r);
        if (!near.length) continue;
        const ek = edgeKey2d(a, b);
        if (edgeSplit2d.has(ek)) continue;
        const minZ = Math.min(pz, qz), maxZ = Math.max(pz, qz);
        let best = null;
        for (const seg of near) {
          const zSeg = 0.5 * (seg.z0 + seg.z1);
          if (maxZ < zSeg - MAX_DIP - 1.5 || minZ > zSeg + MAX_RISE + 1.0) continue;
          const hit = segmentCross(pe, pn, qe, qn, seg.e0, seg.n0, seg.e1, seg.n1) ?? endOnEdge(pe, pn, qe, qn, seg);
          if (!hit) continue;
          const distMid = Math.abs(hit.alpha - 0.5);
          if (!best || distMid < best.distMid) {
            best = {
              alpha: hit.alpha,
              distMid,
              eMm: Math.round(raw[3 * p] + hit.alpha * (raw[3 * q] - raw[3 * p])),
              nMm: Math.round(raw[3 * p + 1] + hit.alpha * (raw[3 * q + 1] - raw[3 * p + 1])),
              zDeck: seg.z0 + hit.beta * (seg.z1 - seg.z0), normal: mixed(...seg.normals, hit.beta),
            };
          }
        }
        if (best) {
          edgeSplit2d.set(ek, best);
          ends.add(xy(p));
          ends.add(xy(q));
        }
      }
    }
    if (!edgeSplit2d.size) break;

    // 2. Create midpoint vertices per unique 3D edge (a, b) whose 2D projection splits
    const newRaw = Array.from(raw);
    const edgeVert3d = new Map();
    const getMid = (a, b) => {
      if (!ends.has(xy(a)) || !ends.has(xy(b))) return -1;
      const ek2 = edgeKey2d(a, b);
      const info = edgeSplit2d.get(ek2);
      if (!info) return -1;
      const k3 = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (edgeVert3d.has(k3)) return edgeVert3d.get(k3);
      const aeMm = raw[3 * a], anMm = raw[3 * a + 1], beMm = raw[3 * b], bnMm = raw[3 * b + 1];
      const flip = aeMm > beMm || (aeMm === beMm && anMm > bnMm);
      const p = flip ? b : a, q = flip ? a : b;
      const zMm = Math.round(raw[3 * p + 2] + info.alpha * (raw[3 * q + 2] - raw[3 * p + 2]));
      const nv = newRaw.length / 3;
      newRaw.push(info.eMm, info.nMm, zMm);
      edgeVert3d.set(k3, nv);
      seamTargets.set(nv, info);
      return nv;
    };

    // 3. Conformingly split every triangle with 1, 2, or 3 split edges
    const newTris = [], from = [];   // the triangles, and which of `tris` each is a part of
    for (let t = 0; t < nt; t++) {
      const v0 = tris[3 * t], v1 = tris[3 * t + 1], v2 = tris[3 * t + 2];
      if (!active[t]) { newTris.push(v0, v1, v2); from.push(t); continue; }
      const m01 = getMid(v0, v1), m12 = getMid(v1, v2), m20 = getMid(v2, v0);
      const count = (m01 >= 0) + (m12 >= 0) + (m20 >= 0);
      if (count === 0) {
        active[t] = 0;   // nor will any be later
        newTris.push(v0, v1, v2);
        from.push(t);
      } else if (count === 1) {
        if (m01 >= 0) { newTris.push(v0, m01, v2, m01, v1, v2); from.push(t, t); }
        else if (m12 >= 0) { newTris.push(v0, v1, m12, v0, m12, v2); from.push(t, t); }
        else { newTris.push(v0, v1, m20, m20, v1, v2); from.push(t, t); }
      } else if (count === 2) {
        // Rotate so the two split edges are (a, b) and (b, c) with midpoints mab, mbc
        let a, b, c, mab, mbc;
        if (m01 >= 0 && m12 >= 0) { a = v0; b = v1; c = v2; mab = m01; mbc = m12; }
        else if (m12 >= 0 && m20 >= 0) { a = v1; b = v2; c = v0; mab = m12; mbc = m20; }
        else { a = v2; b = v0; c = v1; mab = m20; mbc = m01; }
        newTris.push(mab, b, mbc);
        from.push(t);
        // Split quad (a, mab, mbc, c) along shorter 2D diagonal
        const d1 = Math.hypot(newRaw[3 * a] - newRaw[3 * mbc], newRaw[3 * a + 1] - newRaw[3 * mbc + 1]);
        const d2 = Math.hypot(newRaw[3 * mab] - newRaw[3 * c], newRaw[3 * mab + 1] - newRaw[3 * c + 1]);
        if (d1 <= d2) newTris.push(a, mab, mbc, a, mbc, c);
        else newTris.push(a, mab, c, mab, mbc, c);
        from.push(t, t);
      } else {
        newTris.push(v0, m01, m20, m01, v1, m12, m20, m12, v2, m01, m12, m20);
        from.push(t, t, t, t);
      }
    }
    raw = new Int32Array(newRaw);
    tris = new Uint32Array(newTris);
    cover = Uint8Array.from(from, (t) => cover[t]);
    surface = surface && Uint8Array.from(from, (t) => surface[t]);
    active = Uint8Array.from(from, (t) => active[t]);
  }

  g.raw = raw;
  g.tris = tris;
  g.cover = cover;
  g.surface = surface;
  return seamTargets;
}

// The part from `from` to `to` (shares of an edge of `len` m) in equal pieces of up to `step` m, as [from, to].
function spans(from, to, len, step) {
  const count = Math.max(1, Math.ceil((to - from) * len / step - 1e-6));
  return Array.from({ length: count }, (_, k) => [from + (to - from) * k / count, from + (to - from) * (k + 1) / count]);
}

// A piece of an edge without what is `under` something: all of it, none, or what is left of it in pieces of FINE_STEP.
const FINE_STEP = 0.2;   // m
function uncovered(span, len, under) {
  const isUnder = ([from, to]) => [0.02, 0.5, 0.98].some((t) => under(from + t * (to - from)));
  return isUnder(span) ? spans(...span, len, FINE_STEP).filter((part) => !isUnder(part)) : [span];
}

// Adjust all ground squares in place against the structures' decks. Returns the `segments` that they are joined at, which of
// each structure's sides are `buried` (structurePieces), and counts.
export function prepareBridges(grounds, structures, kinds) {
  const approachKinds = new Set(APPROACH_COVERS.map((k) => kinds.indexOf(k)).filter((i) => i >= 0));
  const waterKinds = new Set(WATER_COVERS.map((k) => kinds.indexOf(k)).filter((i) => i >= 0));
  const kerbKind = kinds.indexOf('Randstein');

  // 1. Analyze every structure's deck top & vertical walls
  const analyzed = [];
  const allDecks = new Cells(10);
  // each structure's box with its REACH round it, by cells, as it is asked for every corner and
  // triangle of the ground near a structure; as large as a short deck
  const boxCells = new Cells(32);
  for (const s of structures) {
    const info = analyzeStructure(s);
    if (!info) continue;
    info.structure = s;
    analyzed.push(info);
    const box = { minE: s.min[0] - REACH - 4, maxE: s.max[0] + REACH + 4, minN: s.min[1] - REACH - 4, maxN: s.max[1] + REACH + 4 };
    boxCells.addBox(box.minE, box.minN, box.maxE, box.maxN, box);
    for (const tri of info.top) allDecks.addBox(tri.minE, tri.minN, tri.maxE, tri.maxN, tri);
  }
  const nearAnyStructure = (minE, minN, maxE, maxN) =>
    boxCells.some(minE, minN, maxE, maxN, (b) => maxE >= b.minE && minE <= b.maxE && maxN >= b.minN && minN <= b.maxN);

  // 2. Index original ground triangles near any structure (for probing approach elevation & cover)
  const gndGrid = new Cells(10);
  for (const g of grounds) {
    if (!nearAnyStructure(g.e0, g.n0, g.e0 + 1000, g.n0 + 1000)) continue;
    const { raw, tris, cover, surface, e0, n0 } = g;
    const nt = tris.length / 3;
    for (let t = 0; t < nt; t++) {
      if (cover[t] === kerbKind) continue;
      const a = tris[3 * t], b = tris[3 * t + 1], c = tris[3 * t + 2];
      const ae = e0 + raw[3 * a] / 1000, an = n0 + raw[3 * a + 1] / 1000, ah = raw[3 * a + 2] / 1000;
      const be = e0 + raw[3 * b] / 1000, bn = n0 + raw[3 * b + 1] / 1000, bh = raw[3 * b + 2] / 1000;
      const ce = e0 + raw[3 * c] / 1000, cn = n0 + raw[3 * c + 1] / 1000, ch = raw[3 * c + 2] / 1000;
      const area2d = 0.5 * Math.abs((be - ae) * (cn - an) - (ce - ae) * (bn - an));
      if (area2d < 1e-4) continue;
      const minE = Math.min(ae, be, ce), maxE = Math.max(ae, be, ce);
      const minN = Math.min(an, bn, cn), maxN = Math.max(an, bn, cn);
      if (!nearAnyStructure(minE, minN, maxE, maxN)) continue;
      gndGrid.addBox(minE, minN, maxE, maxN, {
        e0: ae, n0: an, h0: ah, e1: be, n1: bn, h1: bh, e2: ce, n2: cn, h2: ch,
        minE, maxE, minN, maxN, cover: cover[t], surface: surface?.[t] ?? 0,
      });
    }
  }

  const groundAt = (e, n) => {
    let best = null;
    for (const tri of gndGrid.near(e, n, 0)) {
      const z = triHeightAt(tri, e, n);
      if (z !== null && (!best || z > best.z)) best = { z, cover: tri.cover, surface: tri.surface };
    }
    return best;
  };

  // 3. Detect open abutment segments for every structure
  const segments = [];
  for (const { structure, top, topGrid, walls } of analyzed) {
    for (const tri of top) {
      const verts = [[tri.e0, tri.n0, tri.h0], [tri.e1, tri.n1, tri.h1], [tri.e2, tri.n2, tri.h2]];
      for (let k = 0; k < 3; k++) {
        const a = verts[k], b = verts[(k + 1) % 3];
        const de = b[0] - a[0], dn = b[1] - a[1], len = Math.hypot(de, dn);
        if (len < 0.05) continue;
        const n1e = dn / len, n1n = -de / len;
        const pointAt = (t) => [a[0] + t * de, a[1] + t * dn, a[2] + t * (b[2] - a[2])];
        // on which side of it the deck is, 1 or -1, or 0 for both or none
        const deckSide = ([from, to]) => {
          const [e, n, z] = pointAt((from + to) / 2);
          const [one, two] = [0.25, -0.25].map((off) => deckZAt(topGrid, e + off * n1e, n + off * n1n, z - 1.5, z + 1.5) !== null);
          return one === two ? 0 : one ? 1 : -1;
        };
        // what lies under another part of the deck, as a street under the sidewalk's slab, is no edge
        const under = (t) => {
          const [e, n, z] = pointAt(t);
          return [0.1, -0.1].some((off) => deckZAt(topGrid, e + off * n1e, n + off * n1n, z + 0.05, z + 1.0) !== null);
        };
        for (const span of spans(0, 1, len, SEG_STEP).filter(deckSide).flatMap((part) => uncovered(part, len, under))) {
          const side = deckSide(span);
          if (!side) continue;
          const [e0, n0, z0] = pointAt(span[0]), [e1, n1, z1] = pointAt(span[1]);
          const me = 0.5 * (e0 + e1), mn = 0.5 * (n0 + n1), mz = 0.5 * (z0 + z1), outE = -side * n1e, outN = -side * n1n;

          // Reject raised parapets/railings/towers whose interior is a lower deck
          const inDeck = deckZAt(topGrid, me - 1.2 * outE, mn - 1.2 * outN, -Infinity, mz + 0.5);
          if (inDeck !== null && inDeck < mz - 0.6) continue;

          // Reject side edges blocked by a parapet wall / railing facing outE/outN
          let walled = false;
          for (const w of walls.near(me, mn, 0.35)) {
            if (w.maxH <= mz + 0.45 || w.minH > mz + 0.8) continue;
            if (me < w.minE - 0.35 || me > w.maxE + 0.35 || mn < w.minN - 0.35 || mn > w.maxN + 0.35) continue;
            if (Math.abs(w.nx * outE + w.ny * outN) > 0.5) { walled = true; break; }
          }
          if (walled) continue;

          // Probe ground just outside the edge (0.5 m)
          const g0 = groundAt(me + 0.5 * outE, mn + 0.5 * outN);
          if (!g0 || !approachKinds.has(g0.cover)) continue;
          const dz0 = mz - g0.z;
          if (dz0 > MAX_DIP || dz0 < -MAX_RISE) continue;

          // Probe undisturbed approach height out to REACH
          let okPlateau = false, zFar = g0.z, reach = REACH;
          for (const d of [2, 4, 6, 8]) {
            const gp = groundAt(me + d * outE, mn + d * outN);
            if (!gp || !approachKinds.has(gp.cover)) continue;
            if (Math.abs(mz - gp.z) <= MAX_PLATEAU) {
              okPlateau = true;
              zFar = gp.z;
              reach = Math.max(4, d);
            }
          }
          if (!okPlateau) {
            if (Math.abs(dz0) > SMALL_STEP) continue;
            reach = 2;
          }
          // Prefer the farthest valid approach sample at REACH for smooth slope matching
          const gEnd = groundAt(me + REACH * outE, mn + REACH * outN);
          if (gEnd && approachKinds.has(gEnd.cover) && Math.abs(mz - gEnd.z) <= MAX_PLATEAU + 1.0) {
            zFar = gEnd.z;
            reach = REACH;
          }
          segments.push({ structure, e0, n0, z0, e1, n1, z1, outE, outN, zFar, reach, normals: span.map((t) => mixed(tri.normals[k], tri.normals[(k + 1) % 3], t)), cover: g0.cover, surface: g0.surface });
        }
      }
    }
  }

  const segGrid = new Cells(8);
  for (const seg of segments) {
    segGrid.addBox(Math.min(seg.e0, seg.e1), Math.min(seg.n0, seg.n1),
      Math.max(seg.e0, seg.e1), Math.max(seg.n0, seg.n1), seg);
  }

  // 4. Split crossing ground triangles, blend approach heights, clamp inside-deck clipping
  let splitTris = 0, adjustedVerts = 0, clampedVerts = 0;
  for (const g of grounds) {
    if (!nearAnyStructure(g.e0, g.n0, g.e0 + 1000, g.n0 + 1000)) continue;
    const ntBefore = g.tris.length / 3;
    const seamTargets = new Map([...cornersInGround(g, segments, waterKinds), ...splitGroundAlongAbutments(g, segGrid, waterKinds)]);
    splitTris += g.tris.length / 3 - ntBefore;

    const { raw, tris, cover, e0, n0 } = g;
    const nv = raw.length / 3, nt = tris.length / 3;
    const isWater = new Uint8Array(nv);
    const isApproach = new Uint8Array(nv);
    const hasNonKerb = new Uint8Array(nv);
    const hasKerb = new Uint8Array(nv);
    for (let t = 0; t < nt; t++) {
      const cov = cover[t];
      const w = waterKinds.has(cov), ap = approachKinds.has(cov) || cov === kerbKind, kb = cov === kerbKind;
      for (let k = 0; k < 3; k++) {
        const v = tris[3 * t + k];
        if (w) isWater[v] = 1;
        if (ap) isApproach[v] = 1;
        if (kb) hasKerb[v] = 1;
        else hasNonKerb[v] = 1;
      }
    }

    // Track co-located 2D vertices near structures (for updating Randstein kerb high & low heights)
    const origZ = new Int32Array(nv);
    for (let v = 0; v < nv; v++) origZ[v] = raw[3 * v + 2];
    const coloc = new Map();
    const modified = new Uint8Array(nv);
    const seam = new Map();   // the corners on a deck's edge: its normal there
    const addColoc = (v) => {
      const k = `${raw[3 * v]},${raw[3 * v + 1]}`;
      let arr = coloc.get(k);
      if (!arr) { arr = []; coloc.set(k, arr); }
      arr.push(v);
    };

    for (let v = 0; v < nv; v++) {
      const ve = e0 + raw[3 * v] / 1000, vn = n0 + raw[3 * v + 1] / 1000, vz = raw[3 * v + 2] / 1000;
      if (!nearAnyStructure(ve, vn, ve, vn)) continue;
      // water stays as it is, but a kerb's bottom goes with it (a quay wall's foot)
      addColoc(v);
      if (isWater[v]) {
        // the edge of a quay is the water's corner too: not through a deck
        const deck = isApproach[v] ? deckZAt(allDecks, ve, vn, vz - MAX_RISE, vz + DECK_CLEAR) : null;
        if (deck !== null) {
          raw[3 * v + 2] = Math.round((deck - DECK_CLEAR) * 1000);
          modified[v] = 1;
          clampedVerts++;
        }
        continue;
      }
      const kerbOnly = hasKerb[v] && !hasNonKerb[v];
      if (kerbOnly) continue;

      // Exact seam vertex created by edge split: snap directly to deck height
      if (seamTargets.has(v)) {
        const { zDeck, normal } = seamTargets.get(v);
        raw[3 * v + 2] = Math.round(zDeck * 1000);
        seam.set(v, normal);
        modified[v] = 1;
        adjustedVerts++;
        continue;
      }

      // Nearest open abutment segment in the approach corridor
      let nearSeg = null, bestScore = Infinity;
      for (const seg of segGrid.near(ve, vn, REACH + SIDE_TAPER)) {
        const se = seg.e1 - seg.e0, sn = seg.n1 - seg.n0;
        const len2 = se * se + sn * sn || 1;
        const len = Math.sqrt(len2);
        const sRaw = ((ve - seg.e0) * se + (vn - seg.n0) * sn) / len2;
        const sClamp = Math.max(0, Math.min(1, sRaw));
        const qe = seg.e0 + sClamp * se, qn = seg.n0 + sClamp * sn;
        const qz = seg.z0 + sClamp * (seg.z1 - seg.z0);
        const dFwd = (ve - qe) * seg.outE + (vn - qn) * seg.outN;
        const dSide = sRaw < 0 ? -sRaw * len : sRaw > 1 ? (sRaw - 1) * len : 0;
        if (dSide > SIDE_TAPER || dFwd < -0.15 || dFwd > seg.reach) continue;
        if (qz - vz > MAX_DIP + 1.0 || vz - qz > MAX_RISE + 0.5) continue;
        const dist = Math.hypot(ve - qe, vn - qn);
        if (dist < bestScore) {
          bestScore = dist;
          nearSeg = { seg, qz, dFwd: Math.max(0, dFwd), dSide, dist, share: sClamp };
        }
      }

      // Check if vertex lies under or over a bridge's deck (from MAX_DIP + 0.5 m below it to
      // MAX_RISE + 0.5 m above).
      // Inside-deck clamping always takes precedence over outside-approach blending so skewed or
      // L-shaped abutments can never lift an under-deck vertex above the roadway.
      const zDeckInside = deckZAt(allDecks, ve, vn, vz - MAX_RISE - 0.5, vz + MAX_DIP + 0.5);
      if (zDeckInside !== null) {
        if (nearSeg && nearSeg.dist < 0.05) {
          raw[3 * v + 2] = Math.round(zDeckInside * 1000);
          seam.set(v, mixed(...nearSeg.seg.normals, nearSeg.share));
          modified[v] = 1;
          adjustedVerts++;
        } else if (vz > zDeckInside - DECK_CLEAR) {
          raw[3 * v + 2] = Math.round((zDeckInside - DECK_CLEAR) * 1000);
          modified[v] = 1;
          clampedVerts++;
        }
        continue;
      }

      // Outside abutment in the approach corridor: smoothly blend to deck height
      if (nearSeg && isApproach[v]) {
        const { seg, qz, dFwd, dSide } = nearSeg;
        const u = Math.max(0, Math.min(1, dFwd / seg.reach));
        const zRamp = (1 - u) * qz + u * seg.zFar;
        const wBase = 1 - smoothstep01(u);
        const wFill = u <= 0.5 ? 1 : 1 - smoothstep01((u - 0.5) / 0.5);
        // Fill bare-earth craters fully across u in [0, 0.5], while gently tapering normal offsets
        const crater = Math.max(0, Math.min(1, (zRamp - vz - 0.08) / 0.20));
        const wLat = 1 - smoothstep01(dSide / SIDE_TAPER);
        const w = (wBase + crater * (wFill - wBase)) * wLat;
        if (w > 1e-4) {
          const zNew = vz + w * (zRamp - vz);
          raw[3 * v + 2] = Math.round(zNew * 1000);
          if (nearSeg.dist < 0.05) seam.set(v, mixed(...seg.normals, nearSeg.share));
          modified[v] = 1;
          adjustedVerts++;
        }
      }
    }

    // Update Randstein kerb vertices (both high = max(g, w) and low = min(g, w) - KERB_DOWN)
    // to move in lockstep with their co-located street, sidewalk and water surfaces.
    const kerbDownMm = Math.round(KERB_DOWN * 1000);
    for (const verts of coloc.values()) {
      let anyMod = false, origMin = Infinity, newMin = Infinity, newMax = -Infinity;
      for (const v of verts) {
        if (hasNonKerb[v]) {
          if (modified[v]) anyMod = true;
          origMin = Math.min(origMin, origZ[v]);
          newMin = Math.min(newMin, raw[3 * v + 2]);
          newMax = Math.max(newMax, raw[3 * v + 2]);
        }
      }
      if (!anyMod || !Number.isFinite(newMin)) continue;
      for (const v of verts) {
        if (hasKerb[v] && !hasNonKerb[v]) {
          raw[3 * v + 2] = origZ[v] < origMin - 10 ? newMin - kerbDownMm : newMax;
        }
      }
    }

    // Flag under-deck triangles so buildGround keeps street-side vertex normals flat across the seam
    const underDeck = new Uint8Array(nt);
    for (let t = 0; t < nt; t++) {
      if (waterKinds.has(cover[t]) || cover[t] === kerbKind) continue;
      const a = tris[3 * t], b = tris[3 * t + 1], c = tris[3 * t + 2];
      const ce = e0 + (raw[3 * a] + raw[3 * b] + raw[3 * c]) / 3000;
      const cn = n0 + (raw[3 * a + 1] + raw[3 * b + 1] + raw[3 * c + 1]) / 3000;
      const ch = (raw[3 * a + 2] + raw[3 * b + 2] + raw[3 * c + 2]) / 3000;
      if (!nearAnyStructure(ce, cn, ce, cn)) continue;
      const zd = deckZAt(allDecks, ce, cn, ch - 0.5, ch + MAX_DIP + 2.0);
      if (zd !== null) underDeck[t] = 1;
    }
    Object.assign(g, { underDeck, seam });
  }

  const buried = new Map(analyzed.map(({ structure, topGrid }) => [structure, buriedSides(structure, topGrid, segGrid)]));
  return { segments, buried, splitTris, adjustedVerts, clampedVerts };
}

// Gives each structure whose deck's own colour isn't known that of the ground it leads on to, `colourOf(cover, surface)` of the
// most of its abutment: a railway's or a path's bridge isn't the streets' grey.
export function colourDecks(segments, colourOf) {
  const found = new Map();
  for (const { structure, cover, surface, e0, n0, e1, n1 } of segments) {
    if (structure.ownColour) continue;
    const colour = colourOf(cover, surface).join(), shares = found.get(structure) ?? found.set(structure, new Map()).get(structure);
    shares.set(colour, (shares.get(colour) ?? 0) + Math.hypot(e1 - e0, n1 - n0));
  }
  for (const [s, shares] of found) s.deck = [...shares].reduce((a, b) => (b[1] > a[1] ? b : a))[0].split(',').map(Number);
  return found.size;
}

// Whether a side of a structure, a triangle of corners [east, north, height], is hidden all along its top: where the deck goes on behind it, as between
// two slabs, or it faces the ground that is joined to it (`segments`). Cracks a pixel wide show it nevertheless, as pale as a wall, if it doesn't look like the deck.
// Not what stands under a deck, as a pier, nor a wall that only ends level with it.
const BURIED = 0.1;   // m beside it
const STEP_UP = 0.6;  // m that the deck is higher on one side at most, as a sidewalk
const SLAB = 1.5;     // m that a slab is thick at most
function buriedSides(structure, topGrid, segGrid) {
  return (corners) => {
    const [p, q, r] = corners;
    const across = [(q[1] - p[1]) * (r[2] - p[2]) - (q[2] - p[2]) * (r[1] - p[1]), (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2])];
    const length = Math.hypot(...across);
    if (length < 1e-9) return false;
    const [x, y] = across.map((v) => v / length);
    const [a, b, c] = [...corners].sort((v, w) => w[2] - v[2]);
    // along its top; where its highest corner is alone, along that of the rectangle it is half of
    const [below, beyond] = [b, c].sort((v, w) => Math.hypot(v[0] - a[0], v[1] - a[1]) - Math.hypot(w[0] - a[0], w[1] - a[1]));
    const end = a[2] - b[2] < BURIED ? b : [beyond[0], beyond[1], beyond[2] + a[2] - below[2]];
    return [0.1, 0.5, 0.9].map((t) => mixed(a, end, t)).every(([e, n, z]) => {
      const [one, two] = [BURIED, -BURIED].map((off) => deckZAt(topGrid, e + off * x, n + off * y, z - BURIED, z + STEP_UP));
      if (a[2] - c[2] < SLAB && one !== null && two !== null && Math.min(one, two) < z + BURIED) return true;
      return segGrid.near(e, n, BURIED).some((j) => {
        if (j.structure !== structure) return false;
        const de = j.e1 - j.e0, dn = j.n1 - j.n0, l = Math.hypot(de, dn), t = ((e - j.e0) * de + (n - j.n0) * dn) / l;
        return x * j.outE + y * j.outN > 0.99 && Math.abs((e - j.e0) * dn - (n - j.n0) * de) < BURIED * l && t > -BURIED && t < l + BURIED && Math.abs(j.z0 - z) < 0.5;
      });
    });
  };
}
