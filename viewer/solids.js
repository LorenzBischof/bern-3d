// What the vehicles' models (vehicles.js, railcars.js) are made of: solids, tubes, wheels and displays, each a geometry
// with a colour, `lit` and `part` per vertex (vehicles.js says what those are).
import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

// sRGB
export const GLASS = '#1d2228', DARK = '#2a2c2e', TYRE = '#1a1a1a', FRAME = '#202326', INSIDE = '#3a3631', POLE = '#4a4d50';
export const HEAD = '#f4f1e8', TAIL = '#d01818', AMBER = '#c2700c';
export const BELLOWS = '#9a9da0', FOLD = '#6f7275', HUB = '#a9acae', DRL = '#f2f6ff', STRIP = '#6a6c70';
// the colour of a display's text (photos): white LEDs on the Tramlink and the buses since 2022, amber ones on
// BERNMOBIL's buses before, yellow on the others
export const LED = '#ffcf3a', LED_AMBER = '#ffa630', LED_WHITE = '#eef2ff';
// a display's width to its height, as its text is drawn (transit.js), and the part of it the line's number has
export const SIGN_ASPECT = 256 / 48, SIGN_NUMBER = 0.25;

// What a vertex is, for the shader (transit.js): door leaves that open out and towards the body's
// front or back, blinkers, displays, the rear lamps that brighten when braking, and a funicular's lamps
// that are lit while it runs and its strips of light while its doors are open,
// and the bands at its doors while it stands: green on the side that opens, red on the other;
// a steam locomotive's wheels, which turn about the axle at (y * 2.55 - 1.275, z * 0.6375), the rods on their
// cranks, and what the rods push to and fro; a bus's bellows, y how near they are to the hinge (0 at the body, 1 there)
// and z how far that is from the body, m; its front wheels, y where their axle is ((x + 8) / 16). A blinker with y 1 is a headlamp's strip of light, white while its side
// doesn't blink.
export const PART = { slideFore: 1, slideAft: 2, blinkLeft: 3, blinkRight: 4, sign: 5, brake: 6, run: 7, strip: 8, band: 9, wheel: 10, rod: 11, slide: 12, fold: 13, steer: 14 };
export const LEAF = 0.65;   // m, a door leaf's width
export const SLIDE = 0.62;  // m it slides, if there is room

const colourCache = new Map(), scratchColour = new THREE.Color();
export function colorBytes(color) {
  let rgb = colourCache.get(color);
  if (!rgb) {
    scratchColour.set(color);
    rgb = [Math.round(scratchColour.r * 255), Math.round(scratchColour.g * 255), Math.round(scratchColour.b * 255)];
    colourCache.set(color, rgb);
  }
  return rgb;
}

// A geometry from flat lists of positions, colours (0–1), `lit` and `part` per vertex. The material shades by the
// faces themselves, or where it isn't 0 by the normal in `soft` (soften, or railcars.js)
export function finish(pos, col, lit, part) {
  const n = pos.length, g = new THREE.BufferGeometry();
  const c = new Uint8Array(n), l = new Uint8Array(n), p = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    c[i] = Math.round(col[i] * 255);
    l[i] = Math.round(lit[i] * 255);
    p[i] = i % 3 ? Math.round(part[i] * 255) : part[i];
  }
  g.setAttribute('position', new THREE.BufferAttribute(pos instanceof Float32Array ? pos : new Float32Array(pos), 3));
  g.setAttribute('color', new THREE.BufferAttribute(c, 3, true));
  g.setAttribute('lit', new THREE.BufferAttribute(l, 3, true));
  g.setAttribute('part', new THREE.BufferAttribute(p, 3, true));
  g.setAttribute('soft', new THREE.BufferAttribute(new Int8Array(n), 3, true));
  return g;
}

export function finishBytes(pos, col, lit, part, soft) {
  const n = pos.length, g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos instanceof Float32Array ? pos : new Float32Array(pos), 3));
  g.setAttribute('color', new THREE.BufferAttribute(col instanceof Uint8Array ? col : new Uint8Array(col), 3, true));
  g.setAttribute('lit', new THREE.BufferAttribute(lit instanceof Uint8Array ? lit : new Uint8Array(lit), 3, true));
  g.setAttribute('part', new THREE.BufferAttribute(part instanceof Uint8Array ? part : new Uint8Array(part), 3, true));
  g.setAttribute('soft', new THREE.BufferAttribute(soft ? (soft instanceof Int8Array ? soft : new Int8Array(soft)) : new Int8Array(n), 3, true));
  return g;
}

// A solid between two rings of points [x, y, z] (as many in each, in the same order round),
// with its sides in `side` and its ends in `capA` and `capB`, each if wanted. Each face is turned to
// face away from the middle, so the solid has to be convex. `part` is what moves or shows it (PART),
// or that and two more values for it (a door leaf's share of its width that it slides).
export function loft(geos, rings, { side = null, sideLit = [0, 0, 0], capA = null, capB = null, capLit = [0, 0, 0], part = 0 }) {
  const [A, B] = rings, m = A.length;
  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < m; i++) {
    const pa = A[i], pb = B[i];
    mx += pa[0] + pb[0]; my += pa[1] + pb[1]; mz += pa[2] + pb[2];
  }
  const invM2 = 1 / (m * 2);
  mx *= invM2; my *= invM2; mz *= invM2;

  const maxTris = (side ? 2 * m : 0) + (capA ? Math.max(0, m - 2) : 0) + (capB ? Math.max(0, m - 2) : 0);
  const pos = new Float32Array(maxTris * 9), col = new Uint8Array(maxTris * 9), lit = new Uint8Array(maxTris * 9), prt = new Uint8Array(maxTris * 9);
  const p0 = Array.isArray(part) ? part[0] : part;
  const p1 = Array.isArray(part) ? Math.round((part[1] ?? 0) * 255) : 0;
  const p2 = Array.isArray(part) ? Math.round((part[2] ?? 0) * 255) : 0;
  const sl0 = Math.round(sideLit[0] * 255), sl1 = Math.round(sideLit[1] * 255), sl2 = Math.round(sideLit[2] * 255);
  const cl0 = Math.round(capLit[0] * 255), cl1 = Math.round(capLit[1] * 255), cl2 = Math.round(capLit[2] * 255);
  let at = 0;

  const tri = (p, q, r, rgb, l0, l1, l2) => {
    const ax = p[0], ay = p[1], az = p[2];
    const bax = q[0] - ax, bay = q[1] - ay, baz = q[2] - az;
    const cax = r[0] - ax, cay = r[1] - ay, caz = r[2] - az;
    const nx = bay * caz - baz * cay, ny = baz * cax - bax * caz, nz = bax * cay - bay * cax;
    if (nx * nx + ny * ny + nz * nz < 1e-12) return;
    if (nx * ((ax + q[0] + r[0]) / 3 - mx) + ny * ((ay + q[1] + r[1]) / 3 - my) + nz * ((az + q[2] + r[2]) / 3 - mz) < 0) {
      const t = q; q = r; r = t;
    }
    pos[at] = ax; pos[at + 1] = ay; pos[at + 2] = az;
    pos[at + 3] = q[0]; pos[at + 4] = q[1]; pos[at + 5] = q[2];
    pos[at + 6] = r[0]; pos[at + 7] = r[1]; pos[at + 8] = r[2];
    const r0 = rgb[0], g0 = rgb[1], b0 = rgb[2];
    for (let i = 0; i < 9; i += 3) {
      col[at + i] = r0; col[at + i + 1] = g0; col[at + i + 2] = b0;
      lit[at + i] = l0; lit[at + i + 1] = l1; lit[at + i + 2] = l2;
      prt[at + i] = p0; prt[at + i + 1] = p1; prt[at + i + 2] = p2;
    }
    at += 9;
  };
  if (side) {
    const rgb = colorBytes(side);
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      tri(A[i], A[j], B[j], rgb, sl0, sl1, sl2);
      tri(A[i], B[j], B[i], rgb, sl0, sl1, sl2);
    }
  }
  if (capA) {
    const rgb = colorBytes(capA);
    for (let i = 1; i < m - 1; i++) tri(A[0], A[i], A[i + 1], rgb, cl0, cl1, cl2);
  }
  if (capB) {
    const rgb = colorBytes(capB);
    for (let i = 1; i < m - 1; i++) tri(B[0], B[i], B[i + 1], rgb, cl0, cl1, cl2);
  }
  if (at === pos.length) geos.push(finishBytes(pos, col, lit, prt));
  else geos.push(finishBytes(pos.subarray(0, at), col.subarray(0, at), lit.subarray(0, at), prt.subarray(0, at)));
}

export const rect = (x, y0, y1, z0, z1) => [[x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1]];
// a box between two x, two y and two z, each pair in either order
export const box = (geos, color, xa, xb, ya, yb, za, zb, lit = [0, 0, 0], part = 0) => {
  const [x0, x1] = [Math.min(xa, xb), Math.max(xa, xb)], [y0, y1] = [Math.min(ya, yb), Math.max(ya, yb)], [z0, z1] = [Math.min(za, zb), Math.max(za, zb)];
  if (x1 - x0 < 1e-3 || y1 - y0 < 1e-3 || z1 - z0 < 1e-3) return;
  loft(geos, [rect(x0, y0, y1, z0, z1), rect(x1, y0, y1, z0, z1)], { side: color, sideLit: lit, capA: color, capB: color, capLit: lit, part });
};
// from a table of [x, value] in rising x the value at x, straight between them and as at its ends beyond
export function lookup(table, x) {
  const len = table.length;
  for (let i = 0; i < len; i++) {
    if (table[i][0] >= x) {
      if (i === 0) return table[0][1];
      const prev = table[i - 1], cur = table[i];
      return prev[1] + (cur[1] - prev[1]) * (x - prev[0]) / (cur[0] - prev[0]);
    }
  }
  return table[len - 1][1];
}
export const round = (y, z, r, n = 14) => Array.from({ length: n }, (_, i) => { const t = (i + 0.5) * 2 * Math.PI / n; return [y + r * Math.cos(t), z + r * Math.sin(t)]; });
// a bar of square section t from point a to point b
export function bar(geos, color, a, b, t) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A).normalize();
  const u = new THREE.Vector3().crossVectors(d, Math.abs(d.z) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1)).normalize().multiplyScalar(t / 2);
  const v = new THREE.Vector3().crossVectors(d, u).normalize().multiplyScalar(t / 2);
  const ring = (P) => [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([i, j]) => P.clone().addScaledVector(u, i).addScaledVector(v, j).toArray());
  loft(geos, [ring(A), ring(B)], { side: color, capA: color, capB: color });
}
// A display (PART.sign): a quad from four corners counter-clockwise seen from outside, starting at
// the bottom left of its text; it shows the text from u0 to u1 of its width.
export function display(geos, color, corners, u0 = 0, u1 = 1) {
  const uv = [[u0, 0], [u1, 0], [u1, 1], [u0, 1]], pos = [], col = [], lit = [], part = [];
  const k = new THREE.Color(color);
  for (const i of [0, 1, 2, 0, 2, 3]) {
    pos.push(...corners[i]);
    col.push(k.r, k.g, k.b);
    lit.push(0, 0, 0);
    part.push(PART.sign, ...uv[i]);
  }
  geos.push(finish(pos, col, lit, part));
}

// a bar or tube with `n` sides between two points, its radius at each
export function tube(geos, color, a, b, ra, rb = ra, n = 10, lit = [0, 0, 0]) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A).normalize();
  const u = new THREE.Vector3().crossVectors(d, Math.abs(d.z) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1)).normalize(), v = new THREE.Vector3().crossVectors(d, u);
  const ring = (P, r) => Array.from({ length: n }, (_, i) => { const t = (i + 0.5) * 2 * Math.PI / n; return P.clone().addScaledVector(u, r * Math.cos(t)).addScaledVector(v, r * Math.sin(t)).toArray(); });
  loft(geos, [ring(A, ra), ring(B, rb)], { side: color, sideLit: lit, capA: color, capB: color, capLit: lit });
}

// a wheel's outside, facing left (`side` 1) or right, and its tread
export function disc(geos, color, [x, y, z], r, side, n = 8) {
  const ring = (at) => Array.from({ length: n }, (_, i) => { const t = (i + 0.5) * 2 * Math.PI / n; return [x + r * Math.cos(t), at, z + r * Math.sin(t)]; });
  loft(geos, [ring(y - side * 0.03), ring(y)], { side: color, capB: color });
}

// gives a part's vertices what moves them (PART and two more values), by their x and z
export function moving(g, part) {
  const at = g.attributes.position, p = g.attributes.part;
  for (let i = 0; i < at.count; i++) { const [kind, y, z] = part(at.getX(i), at.getZ(i)); p.setXYZ(i, kind / 255, y, z); }
}

// Rounds a bus's shading over the edges of less than 40° (its front, roof and corners), but for what the shader turns,
// its bellows and front wheels
export function soften(g) {
  const normal = toCreasedNormals(g, 40 * Math.PI / 180).attributes.normal, { part, soft } = g.attributes;
  for (let i = 0; i < soft.count; i++) {
    if (![PART.fold, PART.steer].includes(Math.round(part.getX(i) * 255))) soft.setXYZ(i, normal.getX(i), normal.getY(i), normal.getZ(i));
  }
  g.deleteAttribute('normal');    // a batch's geometries all have the same attributes
}

export function merged(geos) {
  let total = 0;
  for (let i = 0; i < geos.length; i++) total += geos[i].attributes.position.array.length;
  const pos = new Float32Array(total), col = new Uint8Array(total), lit = new Uint8Array(total), prt = new Uint8Array(total), soft = new Int8Array(total);
  let at = 0;
  for (let i = 0; i < geos.length; i++) {
    const a = geos[i].attributes, n = a.position.array.length;
    pos.set(a.position.array, at);
    col.set(a.color.array, at);
    lit.set(a.lit.array, at);
    prt.set(a.part.array, at);
    soft.set(a.soft.array, at);
    at += n;
    geos[i].dispose();
  }
  const g = finishBytes(pos, col, lit, prt, soft);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < total; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
  let r2 = 0;
  for (let i = 0; i < total; i += 3) {
    const dx = pos[i] - cx, dy = pos[i + 1] - cy, dz = pos[i + 2] - cz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > r2) r2 = d2;
  }
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), Math.sqrt(r2));
  return g;
}

// The geometry with each vertex once that is the same in everything, and an index of them: well under half as many.
// As three's mergeVertices does, in about a third of its time
export function indexed(g) {
  const { position, color, lit, part, soft } = g.attributes, n = position.count;
  const pArr = position.array, cArr = color.array, lArr = lit.array, prArr = part.array;
  const sArr = new Uint8Array(soft.array.buffer, soft.array.byteOffset, soft.array.byteLength);
  const index = new Uint32Array(n), kept = new Uint32Array(n);
  // three words of the position (with no -0) and three of the other twelve bytes, vertex by vertex
  const pClean = new Float32Array(3 * n);
  for (let i = 0; i < 3 * n; i++) { const v = pArr[i]; pClean[i] = v === 0 ? 0 : v; }
  const at = new Uint32Array(pClean.buffer), rest = new Uint8Array(12 * n);
  for (let i = 0; i < n; i++) {
    const i3 = 3 * i, i12 = 12 * i;
    rest[i12] = cArr[i3]; rest[i12 + 1] = cArr[i3 + 1]; rest[i12 + 2] = cArr[i3 + 2];
    rest[i12 + 3] = lArr[i3]; rest[i12 + 4] = lArr[i3 + 1]; rest[i12 + 5] = lArr[i3 + 2];
    rest[i12 + 6] = prArr[i3]; rest[i12 + 7] = prArr[i3 + 1]; rest[i12 + 8] = prArr[i3 + 2];
    rest[i12 + 9] = sArr[i3]; rest[i12 + 10] = sArr[i3 + 1]; rest[i12 + 11] = sArr[i3 + 2];
  }
  const more = new Uint32Array(rest.buffer);
  const size = 2 ** Math.ceil(Math.log2(Math.max(2 * n, 2))), mask = size - 1, slots = new Int32Array(size).fill(-1);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const i3 = 3 * i;
    const a0 = at[i3], a1 = at[i3 + 1], a2 = at[i3 + 2];
    const m0 = more[i3], m1 = more[i3 + 1], m2 = more[i3 + 2];
    let h = Math.imul(Math.imul(a0, 0x9e3779b1) ^ m0, 0x85ebca6b);
    h = Math.imul(Math.imul((h ^ (h >>> 13)) ^ a1, 0x9e3779b1) ^ m1, 0x85ebca6b);
    h = Math.imul(Math.imul((h ^ (h >>> 13)) ^ a2, 0x9e3779b1) ^ m2, 0x85ebca6b);
    h ^= h >>> 13;
    for (let s = (h ^ (h >>> 15)) & mask; ; s = (s + 1) & mask) {
      const k = slots[s];
      if (k < 0) { slots[s] = count; kept[count] = i; index[i] = count++; break; }
      const o3 = 3 * kept[k];
      if (at[o3] === a0 && at[o3 + 1] === a1 && at[o3 + 2] === a2
        && more[o3] === m0 && more[o3 + 1] === m1 && more[o3 + 2] === m2) { index[i] = k; break; }
    }
  }
  const outPos = new Float32Array(3 * count), outCol = new Uint8Array(3 * count), outLit = new Uint8Array(3 * count);
  const outPrt = new Uint8Array(3 * count), outSoft = new Int8Array(3 * count), sIn = soft.array;
  for (let i = 0; i < count; i++) {
    const s3 = 3 * kept[i], d3 = 3 * i;
    outPos[d3] = pArr[s3]; outPos[d3 + 1] = pArr[s3 + 1]; outPos[d3 + 2] = pArr[s3 + 2];
    outCol[d3] = cArr[s3]; outCol[d3 + 1] = cArr[s3 + 1]; outCol[d3 + 2] = cArr[s3 + 2];
    outLit[d3] = lArr[s3]; outLit[d3 + 1] = lArr[s3 + 1]; outLit[d3 + 2] = lArr[s3 + 2];
    outPrt[d3] = prArr[s3]; outPrt[d3 + 1] = prArr[s3 + 1]; outPrt[d3 + 2] = prArr[s3 + 2];
    outSoft[d3] = sIn[s3]; outSoft[d3 + 1] = sIn[s3 + 1]; outSoft[d3 + 2] = sIn[s3 + 2];
  }
  const out = finishBytes(outPos, outCol, outLit, outPrt, outSoft);
  out.setIndex(new THREE.BufferAttribute(index, 1));
  out.boundingSphere = g.boundingSphere;
  g.dispose();
  return out;
}

// the part of a convex outline where `over`, linear in its points, isn't negative
export function trim(points, over) {
  const n = points.length, out = [];
  for (let k = 0; k < n; k++) {
    const p = points[k], q = points[(k + 1) % n], a = over(p), b = over(q);
    if (a >= -1e-9) out.push(p);
    if (a * b < -1e-12) {
      const t = a / (a - b);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}
export function clip(points, k, from, to) {
  const n1 = points.length, mid = [];
  for (let i = 0; i < n1; i++) {
    const p = points[i], q = points[(i + 1) % n1], a = p[k] - from, b = q[k] - from;
    if (a >= -1e-9) mid.push(p);
    if (a * b < -1e-12) {
      const t = a / (a - b);
      mid.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  const n2 = mid.length, out = [];
  for (let i = 0; i < n2; i++) {
    const p = mid[i], q = mid[(i + 1) % n2], a = to - p[k], b = to - q[k];
    if (a >= -1e-9) out.push(p);
    if (a * b < -1e-12) {
      const t = a / (a - b);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}
