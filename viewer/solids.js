// What the vehicles' models (vehicles.js, railcars.js) are made of: solids, tubes, wheels and displays, each a geometry
// with a colour, `lit` and `part` per vertex (vehicles.js says what those are).
import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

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

// A geometry from flat lists of positions, colours (0–1), `lit` and `part` per vertex. The material shades by the
// faces themselves, or where it isn't 0 by the normal in `soft` (soften, or railcars.js)
export function finish(pos, col, lit, part) {
  const g = new THREE.BufferGeometry();
  const bytes = (list, scale) => Uint8Array.from(list, (x) => Math.round(x * scale));
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(bytes(col, 255), 3, true));
  g.setAttribute('lit', new THREE.BufferAttribute(bytes(lit, 255), 3, true));
  g.setAttribute('part', new THREE.BufferAttribute(Uint8Array.from(part, (x, i) => (i % 3 ? Math.round(x * 255) : x)), 3, true));
  g.setAttribute('soft', new THREE.BufferAttribute(new Int8Array(pos.length), 3, true));
  return g;
}

// A solid between two rings of points [x, y, z] (as many in each, in the same order round),
// with its sides in `side` and its ends in `capA` and `capB`, each if wanted. Each face is turned to
// face away from the middle, so the solid has to be convex. `part` is what moves or shows it (PART),
// or that and two more values for it (a door leaf's share of its width that it slides).
export function loft(geos, rings, { side = null, sideLit = [0, 0, 0], capA = null, capB = null, capLit = [0, 0, 0], part = 0 }) {
  const pos = [], col = [], lit = [];
  const mid = new THREE.Vector3();
  for (const r of rings) for (const p of r) mid.add(new THREE.Vector3(...p));
  mid.divideScalar(rings[0].length * 2);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), e = new THREE.Vector3();
  const tri = (p, q, r, color, l) => {
    a.set(...p); b.set(...q); c.set(...r);
    n.subVectors(b, a).cross(e.subVectors(c, a));
    if (n.lengthSq() < 1e-12) return;
    if (n.dot(e.copy(a).add(b).add(c).divideScalar(3).sub(mid)) < 0) [q, r] = [r, q];
    pos.push(...p, ...q, ...r);
    const k = new THREE.Color(color);
    for (let i = 0; i < 3; i++) { col.push(k.r, k.g, k.b); lit.push(...l); }
  };
  const [A, B] = rings, m = A.length;
  for (let i = 0; side && i < m; i++) {
    const j = (i + 1) % m;
    tri(A[i], A[j], B[j], side, sideLit);
    tri(A[i], B[j], B[i], side, sideLit);
  }
  for (const [ring, color] of [[A, capA], [B, capB]]) {
    if (color) for (let i = 1; i < m - 1; i++) tri(ring[0], ring[i], ring[i + 1], color, capLit);
  }
  const p = [part].flat();
  geos.push(finish(pos, col, lit, Array.from({ length: pos.length }, (_, i) => p[i % 3] ?? 0)));
}

export const rect = (x, y0, y1, z0, z1) => [[x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1]];
// a box between two x, two y and two z, each pair in either order
export const box = (geos, color, xa, xb, ya, yb, za, zb, lit = [0, 0, 0], part = 0) => {
  const [x0, x1] = [Math.min(xa, xb), Math.max(xa, xb)], [y0, y1] = [Math.min(ya, yb), Math.max(ya, yb)], [z0, z1] = [Math.min(za, zb), Math.max(za, zb)];
  if (x1 - x0 < 1e-3 || y1 - y0 < 1e-3 || z1 - z0 < 1e-3) return;
  loft(geos, [rect(x0, y0, y1, z0, z1), rect(x1, y0, y1, z0, z1)], { side: color, sideLit: lit, capA: color, capB: color, capLit: lit, part });
};
// from a table of [x, value] in rising x the value at x, straight between them and as at its ends beyond
export const lookup = (table, x) => {
  const i = table.findIndex(([at]) => at >= x);
  if (i === 0) return table[0][1];
  if (i < 0) return table.at(-1)[1];
  const [[x0, v0], [x1, v1]] = [table[i - 1], table[i]];
  return v0 + (v1 - v0) * (x - x0) / (x1 - x0);
};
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
  const g = mergeGeometries(geos);
  geos.forEach((x) => x.dispose());
  g.computeBoundingSphere();
  return g;
}

// The geometry with each vertex once that is the same in everything, and an index of them: well under half as many.
// As three's mergeVertices does, in about a third of its time
export function indexed(g) {
  const { position, color, lit, part, soft } = g.attributes, n = position.count, bytes = [color, lit, part, soft].map((a) => new Uint8Array(a.array.buffer));
  const index = new Uint32Array(n), kept = new Uint32Array(n);
  // three words of the position (with no -0) and three of the other twelve bytes, vertex by vertex
  const at = new Uint32Array(position.array.map((x) => x + 0).buffer), rest = new Uint8Array(12 * n);
  bytes.forEach((b, k) => { for (let i = 0; i < n; i++) for (let j = 0; j < 3; j++) rest[12 * i + 3 * k + j] = b[3 * i + j]; });
  const more = new Uint32Array(rest.buffer);
  const size = 2 ** Math.ceil(Math.log2(2 * n)), slots = new Int32Array(size).fill(-1);
  let count = 0;
  for (let i = 0; i < n; i++) {
    let h = 0;
    for (let j = 0; j < 3; j++) h = Math.imul(Math.imul(h ^ at[3 * i + j], 0x9e3779b1) ^ more[3 * i + j], 0x85ebca6b) ^ (h >>> 13);
    for (let s = (h ^ (h >>> 15)) & (size - 1); ; s = (s + 1) & (size - 1)) {
      const k = slots[s];
      if (k < 0) { slots[s] = count; kept[count] = i; index[i] = count++; break; }
      const o = kept[k];
      if (at[3 * o] === at[3 * i] && at[3 * o + 1] === at[3 * i + 1] && at[3 * o + 2] === at[3 * i + 2]
        && more[3 * o] === more[3 * i] && more[3 * o + 1] === more[3 * i + 1] && more[3 * o + 2] === more[3 * i + 2]) { index[i] = k; break; }
    }
  }
  const out = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(g.attributes)) {
    const array = new a.array.constructor(3 * count);
    for (let i = 0; i < count; i++) for (let j = 0; j < 3; j++) array[3 * i + j] = a.array[3 * kept[i] + j];
    out.setAttribute(name, new THREE.BufferAttribute(array, 3, a.normalized));
  }
  out.setIndex(new THREE.BufferAttribute(index, 1));
  out.boundingSphere = g.boundingSphere;
  g.dispose();
  return out;
}

// the part of a convex outline where `over`, linear in its points, isn't negative
export const trim = (points, over) => points.flatMap((p, k) => {
  const q = points[(k + 1) % points.length], a = over(p), b = over(q);
  return [...(a >= -1e-9 ? [p] : []), ...(a * b < -1e-12 ? [p.map((v, n) => v + (q[n] - v) * a / (a - b))] : [])];
});
export const clip = (points, k, from, to) => trim(trim(points, (p) => p[k] - from), (p) => to - p[k]);
