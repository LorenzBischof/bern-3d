// The trams, buses and trains of the city (transit.js), each built from the sizes its maker or
// operator publishes: the length over couplers, width and height, and the car bodies or modules
// with their lengths. Seen from the street and from above, so
// each body is a few solids: layers in the livery and of windows, a roof rounded at its edges, a
// cab end narrowing to a sloping windscreen, doors, lamps, a bus's wheels in their arches and the
// bellows between bodies; on trams and buses glass doors that open, blinkers, displays with the line
// and destination, and a pantograph, trolley poles or mirrors.
//
// A model is a list of bodies, front first, each { length, cab: front|rear|both|null, deck: 0|1|2 },
// with the gap between two bodies (the bellows) taken out of the bodies' own lengths. In the
// geometry x runs forward from the body's middle, y to the left, z up from the top of the rail or
// the road. Besides its colour each vertex has `lit`: (1, 0, 0) on the side windows, which the
// shader in transit.js divides into panes and lights at night, (0, 1, 0) on lamps, which glow in
// their colour, and (0, 0, 1) on windscreens, rear windows, door glass and the inside behind the
// doors, lit warmly at night. And `part`: what the shader moves or shows there by the vehicle's
// state (PART), and on a display where its text goes (y, z: 0 to 1 across and up).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// sRGB
const LIVERY = {
  bernmobil: { body: '#c3122c', lower: '#c3122c', door: '#7c8185', roof: '#b9bcbf' },
  postauto: { body: '#f6c400', lower: '#f6c400', door: '#30343a', roof: '#d8d8d4' },
  rbs: { body: '#e6e7e4', lower: '#e86a10', door: '#e86a10', roof: '#a9acae' },
  white: { body: '#e8e8e4', lower: '#e8e8e4', door: '#40454a', roof: '#b0b2b2' },
  bls: { body: '#d8dcdc', lower: '#7ab51d', door: '#1e5aa8', roof: '#9fa3a5' },
  sbb: { body: '#eceeee', lower: '#eceeee', door: '#d5001c', roof: '#9a9d9f' },
  'sbb-red': { body: '#d5001c', lower: '#d5001c', door: '#d5001c', roof: '#7e8183' },
};
const GLASS = '#1d2228', DARK = '#2a2c2e', TYRE = '#1a1a1a', FRAME = '#202326', INSIDE = '#3a3631', POLE = '#4a4d50';
const HEAD = '#f4f1e8', TAIL = '#d01818', AMBER = '#c2700c';
// the colour of a display's text: white LEDs on the Tramlink, yellow ones on the others (photos)
const LED = '#ffcf3a', LED_WHITE = '#eef2ff';
// a display's width to its height, as its text is drawn (transit.js)
export const SIGN_ASPECT = 256 / 48;

// What a vertex is, for the shader (transit.js): door leaves that open out and towards the body's
// front or back, blinkers, displays, and the rear lamps that brighten when braking.
export const PART = { slideFore: 1, slideAft: 2, blinkLeft: 3, blinkRight: 4, sign: 5, brake: 6 };
export const LEAF = 0.65;   // m, a door leaf's width

// Each model: mode (tram, bus or rail), width, height (to the roof, without pantograph), floor (the
// body's underside above the rail or road), gap (between bodies), roof (the radius of its edges),
// nose (the cab end, see below), axles and doorsAt (a bus's, m from its front) and the bodies. A tram
// or bus has `led` (its displays' text colour) and may have `lampBand` (a dark band round the
// headlights); a body `gear` on its roof (pantograph, poles) and `tail` (a bus's back: rear window,
// lamps, no bellows). Units of a train are coupled with COUPLER between them. The roofs' edges and
// the noses are shapes from photos, within the published length and width, not measured.
const COUPLER = 0.6;
const even = (n, total, gap, deck = 1) => Array.from({ length: n }, (_, i) => ({
  length: total / n - gap * (n - 1) / n, deck, cab: n === 1 ? 'both' : i === 0 ? 'front' : i === n - 1 ? 'rear' : null }));
// The cab end: over its last `length` m the body narrows by `inset` each side, and above the
// windscreen's foot the front leans back by up to `back` at the roof.
const nose = (length, inset, back) => ({ length, inset, back });
export const MODELS = {
  // Stadler Tramlink for BERNMOBIL: 42.5 m, 2.3 m, 3.62 m, seven modules read off the maker's
  // drawing (bogies under the first, third, fifth and seventh)
  // (its pantograph on the middle one, a guess)
  tramlink: { mode: 'tram', width: 2.3, height: 3.62, floor: 0.32, gap: 0.4, doors: 6, roof: 0.3, nose: nose(1.4, 0.3, 0.45),
    lampBand: true, led: LED_WHITE,
    bodies: [7.47, 6.87, 4.69, 4.95, 4.73, 6.83, 6.96].map((length, i) => ({
      length: length - 0.4 * (i === 0 || i === 6 ? 0.5 : 1), deck: 1, cab: i === 0 ? 'front' : i === 6 ? 'rear' : null,
      ...(i === 3 && { gear: 'pantograph' }) })) },
  // Siemens Combino, seven modules: 42.9 m, 2.3 m, 3.7 m (BVB's sheet for its own; Bern's are of
  // the same build; the modules' lengths are a guess)
  combino: { mode: 'tram', width: 2.3, height: 3.7, floor: 0.3, gap: 0.4, doors: 6, roof: 0.3, nose: nose(1.1, 0.25, 0.35),
    led: LED,
    bodies: [6.6, 7.6, 3.4, 7.6, 3.4, 7.6, 6.6].map((length, i) => ({
      length: length - 0.4 * (i === 0 || i === 6 ? 0.5 : 1), deck: 1, cab: i === 0 ? 'front' : i === 6 ? 'rear' : null,
      ...(i === 3 && { gear: 'pantograph' }) })) },
  // Hess lighTram 25 DC: about 24.7 m, 2.55 m, 3.5 m, three bodies (their lengths, the axles and the
  // doors a guess), the trolley poles on the middle body (photos)
  lightram: { mode: 'bus', width: 2.55, height: 3.5, floor: 0.32, gap: 0.6, doors: 5, roof: 0.25, nose: nose(0.4, 0.08, 0.12),
    led: LED,
    axles: [2.7, 8.0, 15.0, 21.5], doorsAt: [1.1, 5.4, 11.8, 16.5, 19.6], bodies: [
      { length: 9.6, cab: 'front', deck: 1 }, { length: 7.1, cab: null, deck: 1, gear: 'poles' }, { length: 6.8, cab: null, deck: 1, tail: true }] },
  // Mercedes-Benz Citaro G: 18.125 m, 2.55 m, 3.15 m (RBS's sheet); two bodies, and the axles from
  // the usual overhang and wheelbases, the doors from photos (a guess)
  'citaro-g': { mode: 'bus', width: 2.55, height: 3.15, floor: 0.32, gap: 0.6, doors: 4, roof: 0.25, nose: nose(0.4, 0.08, 0.12),
    led: LED,
    axles: [2.8, 8.8, 14.8], doorsAt: [1.2, 5.8, 12.6, 16.6], bodies: [
      { length: 10.9, cab: 'front', deck: 1 }, { length: 6.6, cab: null, deck: 1, tail: true }] },
  // RBS Be 4/10 «Worbla»: 60 m, 2.65 m, 3.98 m, four bodies
  worbla: { mode: 'rail', width: 2.65, height: 3.98, floor: 0.6, gap: 0.5, doors: 2, roof: 0.4, nose: nose(2.0, 0.35, 0.9), bodies: even(4, 60, 0.5) },
  // BLS RABe 515 «MUTZ»: 102.6 m, four double-deck cars; 2.8 m and 4.6 m from Stadler's KISS (a guess)
  mutz: { mode: 'rail', width: 2.8, height: 4.6, floor: 0.4, gap: 0.6, doors: 2, roof: 0.5, nose: nose(2.6, 0.45, 1.4), bodies: even(4, 102.6, 0.6, 2) },
  // BLS RABe 528 «MIKA»: 104.9 m, 2.88 m, 4.26 m, six cars
  mika: { mode: 'rail', width: 2.88, height: 4.26, floor: 0.6, gap: 0.6, doors: 2, roof: 0.45, nose: nose(2.4, 0.4, 1.2), bodies: even(6, 104.9, 0.6) },
  // BLS RABe 525 «NINA»: 47.74 m (three cars), 3.03 m, 4.315 m
  nina: { mode: 'rail', width: 3.03, height: 4.315, floor: 0.4, gap: 0.6, doors: 2, roof: 0.45, nose: nose(2.2, 0.45, 1.0), bodies: even(3, 47.74, 0.6) },
  // SBB RABe 502 «FV-Dosto»: 200.6 m, eight double-deck cars, 2.8 m, 4.59 m
  'fv-dosto': { mode: 'rail', width: 2.8, height: 4.59, floor: 0.4, gap: 0.6, doors: 2, roof: 0.5, nose: nose(3.0, 0.45, 1.6), bodies: even(8, 200.6, 0.6, 2) },
  // SBB IC2000: an Re 460 (18.5 m, 3.0 m, 4.3 m) and ten double-deck coaches of 26.8 m (a guess),
  // the last a driving trailer
  ic2000: { mode: 'rail', width: 2.8, height: 4.75, floor: 0.4, gap: 0.6, doors: 2, roof: 0.5, nose: nose(1.0, 0.2, 0.4), bodies: [
    { length: 18.5, cab: 'both', deck: 0, livery: 'sbb-red', width: 3.0, height: 4.3, nose: nose(1.6, 0.4, 1.0) },
    ...Array.from({ length: 10 }, (_, i) => ({ length: 26.8 - 0.6, deck: 2, cab: i === 9 ? 'rear' : null }))] },
};

// A geometry from flat lists of positions, colours (0–1), `lit` and `part` per vertex; the material
// is flat-shaded and needs no normals.
function finish(pos, col, lit, part) {
  const g = new THREE.BufferGeometry();
  const bytes = (list, scale) => Uint8Array.from(list, (x) => Math.round(x * scale));
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(bytes(col, 255), 3, true));
  g.setAttribute('lit', new THREE.BufferAttribute(bytes(lit, 255), 3, true));
  g.setAttribute('part', new THREE.BufferAttribute(Uint8Array.from(part, (x, i) => (i % 3 ? Math.round(x * 255) : x)), 3, true));
  return g;
}

// A solid between two rings of points [x, y, z] (as many in each, in the same order round),
// with its sides in `side` and its ends, if wanted, in `capA` and `capB`. Each face is turned to
// face away from the middle, so the solid has to be convex. `part` is what moves or shows it (PART),
// or that and two more values for it (a door leaf's share of its width that it slides).
function loft(geos, rings, { side, sideLit = [0, 0, 0], capA = null, capB = null, capLit = [0, 0, 0], part = 0 }) {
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
  for (let i = 0; i < m; i++) {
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

const rect = (x, y0, y1, z0, z1) => [[x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1]];
// a box between two x, two y and two z, each pair in either order
const box = (geos, color, xa, xb, ya, yb, za, zb, lit = [0, 0, 0], part = 0) => {
  const [x0, x1] = [Math.min(xa, xb), Math.max(xa, xb)], [y0, y1] = [Math.min(ya, yb), Math.max(ya, yb)], [z0, z1] = [Math.min(za, zb), Math.max(za, zb)];
  if (x1 - x0 < 1e-3 || y1 - y0 < 1e-3 || z1 - z0 < 1e-3) return;
  loft(geos, [rect(x0, y0, y1, z0, z1), rect(x1, y0, y1, z0, z1)], { side: color, sideLit: lit, capA: color, capB: color, capLit: lit, part });
};
// a bar of square section t from point a to point b
function bar(geos, color, a, b, t) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A).normalize();
  const u = new THREE.Vector3().crossVectors(d, Math.abs(d.z) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1)).normalize().multiplyScalar(t / 2);
  const v = new THREE.Vector3().crossVectors(d, u).normalize().multiplyScalar(t / 2);
  const ring = (P) => [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([i, j]) => P.clone().addScaledVector(u, i).addScaledVector(v, j).toArray());
  loft(geos, [ring(A), ring(B)], { side: color, capA: color, capB: color });
}
// A display (PART.sign): a quad from four corners counter-clockwise seen from outside, starting at
// the bottom left of its text.
function display(geos, color, corners) {
  const uv = [[0, 0], [1, 0], [1, 1], [0, 1]], pos = [], col = [], lit = [], part = [];
  const k = new THREE.Color(color);
  for (const i of [0, 1, 2, 0, 2, 3]) {
    pos.push(...corners[i]);
    col.push(k.r, k.g, k.b);
    lit.push(0, 0, 0);
    part.push(PART.sign, ...uv[i]);
  }
  geos.push(finish(pos, col, lit, part));
}

// One body as a geometry, its length along x. `axles` are those under this body, and `doorsAt` its
// doors if the model places them, both as x.
function bodyGeometry(model, body, liveryName, axles, doorsAt) {
  const l = LIVERY[body.livery ?? liveryName], geos = [];
  const w = (body.width ?? model.width) / 2, h = body.height ?? model.height, f = model.floor, half = body.length / 2;
  const r = model.roof, top = h - r, n = body.nose ?? model.nose;
  // a tram or bus: destination displays, doors that open, blinkers and brake lights, and its side
  // glazing flush, dark frames between the panes rather than the body's colour
  const city = model.mode !== 'rail';
  const band = city ? FRAME : l.body;
  // the layers from the floor up: [bottom, top, colour, windows]; the windscreen from its foot (the
  // cab's floor on a double-decker, a locomotive's high cab) up
  const bands = body.deck === 2 ? [[f + 0.7, f + 1.7], [f + 2.45, Math.min(f + 3.4, top - 0.25)]] : body.deck === 0 ? [] : [[f + 0.85, f + 2.05]];
  const foot = body.deck === 2 ? f + 1.7 : body.deck === 0 ? f + 1.8 : bands[0][0];
  const screenTop = body.deck === 0 ? foot + 1.1 : h;
  // the lit cab windscreen stops below the dark header with the destination's display
  const litScreenTop = body.deck === 0 ? screenTop : body.deck === 2 ? bands[1][1] : top - 0.36;
  const layers = [];
  let z = f;
  // a locomotive's windscreen is a band at its ends only
  if (body.deck === 0) { layers.push([f, foot, l.lower, false], [foot, screenTop, l.body, false]); z = screenTop; }
  for (const [b0, b1] of bands) {
    layers.push([z, b0, z === f ? l.lower : l.body, false], [b0, b1, band, true]);
    z = b1;
  }
  if (body.deck === 1 && litScreenTop > z + 0.02 && litScreenTop < top - 0.02) {
    layers.push([z, litScreenTop, l.body, false], [litScreenTop, top, l.body, false]);
  } else {
    layers.push([z, top, z === f ? l.lower : l.body, false]);
  }
  // how far the front leans back at height z, at the nose's tip
  const back = (z) => n.back * Math.min(1, Math.max(0, (z - foot) / (h - foot)));
  const fronts = [['front', 1], ['rear', -1]].filter(([end]) => body.cab === end || body.cab === 'both');
  const x0 = fronts.some(([, s]) => s < 0) ? -half + n.length : -half, x1 = fronts.some(([, s]) => s > 0) ? half - n.length : half;
  // a cross-section of the body at x, y scaled to the width `wy`, receding at the nose by `recede(z)`
  const section = (profile, x, wy, recede = () => 0) => profile.map(([y, z]) => [x - recede(z), y * wy / w, z]);
  // the roof: its edges quarter circles, from the right side's top over to the left's
  const arc = (i) => { const a = Math.PI / 2 * i / 4; return [w - r + r * Math.cos(a), top + r * Math.sin(a)]; };
  const roofProfile = [0, 1, 2, 3, 4].map(arc).concat([4, 3, 2, 1, 0].map((i) => { const [y, z] = arc(i); return [-y, z]; }));
  const solids = [...layers.map(([z0, z1, color, windows]) => ({
    profile: [[-w, z0], [w, z0], [w, z1], [-w, z1]], color, windows,
    screen: z0 >= foot - 1e-6 && z1 <= screenTop + 1e-6,
    litScreen: z0 >= foot - 1e-6 && z1 <= litScreenTop + 1e-6 })),
  { profile: roofProfile, color: l.roof, windows: false, screen: false, litScreen: false }];
  // the arches over a bus's wheels: the lowest layer, split along its length, is lifted over each
  const ARCH = 0.62, ARCH_TOP = 1.05;
  for (const s of solids) {
    const sideLit = s.windows ? [1, 0, 0] : [0, 0, 0];
    let spans = [[x0, x1, s.profile]];
    if (s === solids[0] && axles.length) {
      spans = [];
      let from = x0;
      for (const ax of [...axles].sort((p, q) => p - q)) {
        spans.push([from, ax - ARCH, s.profile], [ax - ARCH, ax + ARCH, s.profile.map(([y, z]) => [y, z === f ? ARCH_TOP : z])]);
        from = ax + ARCH;
      }
      spans.push([from, x1, s.profile]);
    }
    for (const [a, b, profile] of spans) {
      if (b - a < 1e-3) continue;
      const end = (x) => (Math.abs(x - half) < 1e-6 || Math.abs(x + half) < 1e-6 || axles.length ? s.color : null);
      // a bus's back: the window band ends in the rear window
      const rearWindow = body.tail && s.windows && Math.abs(a + half) < 1e-6;
      loft(geos, [section(profile, a, w), section(profile, b, w)], { side: s.color, sideLit,
        capA: rearWindow ? GLASS : end(a), capB: end(b), capLit: rearWindow ? [0, 0, 1] : [0, 0, 0] });
    }
    // the nose: two steps, narrowing faster towards the tip, its end the windscreen above the foot
    for (const [, sign] of fronts) {
      const start = sign * (half - n.length);
      const ring = (t) => section(s.profile, start + sign * t * n.length, w - n.inset * t * t,
        (z) => sign * t * back(z));
      loft(geos, [ring(0), ring(0.5)], { side: s.color, sideLit });
      loft(geos, [ring(0.5), ring(1)], { side: s.color, sideLit, capB: s.screen ? GLASS : s.color, capLit: s.litScreen ? [0, 0, 1] : [0, 0, 0] });
    }
  }
  // doors on each side, where the model has them, else evenly along the body, from the floor to
  // above the window band. A tram's or bus's are glass in a frame, two leaves; those on the right
  // (-y) open at a stop, out and apart (PART.slideFore, slideAft), over the dark of the inside, each
  // as far as there is room: up to SLIDE, and not past the body's end or into the next door's leaf.
  const doorTop = Math.min(f + 2.15, top - 0.1), doorFoot = f + 0.05, SLIDE = 0.62;
  let at = [];
  if (body.deck !== 0) {
    const count = Math.max(1, Math.round(model.doors * body.length / model.bodies.reduce((s, b) => s + b.length, 0)));
    at = (doorsAt ?? Array.from({ length: count }, (_, i) => x0 + (x1 - x0) * (i + 0.5) / count)).sort((p, q) => p - q);
    at.forEach((x, i) => {
      const fore = Math.min(SLIDE, (i + 1 < at.length ? (at[i + 1] - x) / 2 : x1 - 0.05 - x) - LEAF);
      const aft = Math.min(SLIDE, (i > 0 ? (x - at[i - 1]) / 2 : x - x0 - 0.05) - LEAF);
      for (const side of [-1, 1]) {
        const y = side * w;
        if (!city) {
          box(geos, l.door, x - LEAF, x + LEAF, y - 0.03, y + 0.03, doorFoot, doorTop);
          continue;
        }
        const opens = side < 0;
        if (opens) box(geos, INSIDE, x - LEAF + 0.01, x + LEAF - 0.01, -w - 0.006, -w - 0.002, doorFoot, doorTop, [0, 0, 1]);
        for (const [xa, xb, kind, room] of [[x - LEAF, x, PART.slideAft, aft], [x, x + LEAF, PART.slideFore, fore]]) {
          const p = opens ? [kind, Math.max(0, room) / LEAF, 0] : 0;
          box(geos, l.door, xa, xb, y - 0.03, y + 0.03, doorFoot, doorTop, [0, 0, 0], p);
          box(geos, GLASS, xa + 0.07, xb - 0.07, y + side * 0.03, y + side * 0.045, doorFoot + 0.3, doorTop - 0.1, [0, 0, 1], p);
        }
      }
    });
  }
  // the ends: a cab's (narrowed, its front leaning back) or a bus's flat back
  const ends = fronts.map(([end, s]) => ({ s, front: end === 'front', tipW: w - n.inset, recede: back }));
  if (body.tail) ends.push({ s: -1, front: false, tipW: w, recede: () => 0, tail: true });
  for (const e of ends) {
    const { s, tipW } = e, x = s * half;
    // at the tip, at height z, moved out by `out`
    const tip = (z, out = 0) => s * (half - e.recede(z) + out);
    const lampZ = Math.max(f + 0.3, 0.55), lampH = e.tail ? 0.4 : 0.18;
    // white lamps at the vehicle's front, red at its back, those brighter when it brakes
    for (const side of [-1, 1]) {
      box(geos, e.front ? HEAD : TAIL, x, x + s * 0.03, side > 0 ? tipW - 0.5 : -tipW + 0.2, side > 0 ? tipW - 0.2 : -tipW + 0.5,
        lampZ, lampZ + lampH, [0, 1, 0], e.front || !city ? 0 : PART.brake);
    }
    if (city) {
      // blinkers at the corners, outside the lamps
      for (const side of [-1, 1]) {
        box(geos, AMBER, x, x + s * 0.03, side > 0 ? tipW - 0.17 : -tipW + 0.03, side > 0 ? tipW - 0.03 : -tipW + 0.17,
          lampZ + lampH - 0.14, lampZ + lampH, [0, 0, 0], side > 0 ? PART.blinkLeft : PART.blinkRight);
      }
      // a dark band round the lamps (the Tramlink), a bus's bumper
      if (model.lampBand) box(geos, DARK, x, x + s * 0.015, -tipW + 0.01, tipW - 0.01, lampZ - 0.08, lampZ + 0.26);
      if (axles.length) box(geos, DARK, x, x + s * 0.05, -tipW, tipW, 0.32, lampZ - 0.02);
      // the destination's display over the windscreen, or at the top of a bus's back; its text
      // left to right seen from outside (+y on the front, -y on the back), no wider than its text
      const z0 = e.tail ? top - 0.34 : litScreenTop + 0.04, z1 = e.tail ? top - 0.06 : top - 0.03;
      const Y = Math.min(tipW - (e.tail ? 0.35 : 0.1), (z1 - z0) * SIGN_ASPECT / 2);
      display(geos, model.led, [[tip(z0, 0.02), -s * Y, z0], [tip(z0, 0.02), s * Y, z0], [tip(z1, 0.02), s * Y, z1], [tip(z1, 0.02), -s * Y, z1]]);
    } else if (e.front) {
      // the Swiss third headlight, at the top of a train's windscreen
      const zs = Math.min(litScreenTop + 0.06, top - 0.24);
      box(geos, HEAD, tip(zs + 0.14), tip(zs + 0.14, 0.03), -0.14, 0.14, zs, zs + 0.16, [0, 1, 0]);
    }
  }
  if (city && fronts.length) {
    // a display on each side of a cab's body, at the top of the window band: in the gap between
    // the open doors nearest the cab end that is long enough for it, else narrower in the longest
    const zt = bands[0][1] - 0.03, zb = zt - 0.27;
    const stops = [x0 + 0.1, ...at.flatMap((d) => [d - LEAF - SLIDE, d + LEAF + SLIDE]), x1 - 0.1];
    const gaps = [];
    for (let i = 0; i + 1 < stops.length; i += 2) if (stops[i + 1] - stops[i] >= 1) gaps.push([stops[i], stops[i + 1]]);
    const s = fronts[0][1], full = (zt - zb) * SIGN_ASPECT + 0.1;
    const roomy = gaps.filter(([a, b]) => b - a >= full);
    const gap = roomy.length ? roomy.at(s > 0 ? -1 : 0) : gaps.sort(([a, b], [c, d]) => (d - c) - (b - a))[0];
    if (gap) {
      const L = Math.min(full, gap[1] - gap[0]) - 0.1, xc = s > 0 ? gap[1] - L / 2 - 0.05 : gap[0] + L / 2 + 0.05;
      for (const side of [-1, 1]) {
        // seen from outside the text runs towards -x on the left side (+y), towards +x on the right
        const y = side * (w + 0.02), a = xc + side * L / 2, b = xc - side * L / 2;
        display(geos, model.led, [[a, y, zb], [b, y, zb], [b, y, zt], [a, y, zt]]);
      }
    }
  }
  // the bellows to the next body, half its gap from each side
  for (const sign of [1, -1]) {
    if (fronts.some(([, s]) => s === sign) || (body.tail && sign < 0)) continue;
    const x = sign * half;
    box(geos, DARK, x, x + sign * model.gap / 2, -w + 0.12, w - 0.12, f + 0.1, top - 0.05);
  }
  // under a tram or train, its running gear behind a skirt set in a little; a bus's wheels
  if (!axles.length) box(geos, DARK, -half + 0.3, half - 0.3, -w + 0.12, w - 0.12, Math.max(0.05, f - 0.25), f);
  for (const a of axles) {
    const x = a, R = 0.52, oct = (y) => Array.from({ length: 8 }, (_, i) => [x + R * Math.cos(i * Math.PI / 4 + Math.PI / 8), y, R + R * Math.sin(i * Math.PI / 4 + Math.PI / 8)]);
    for (const side of [-1, 1]) loft(geos, [oct(side * (w - 0.05)), oct(side * (w - 0.35))], { side: TYRE, capA: TYRE, capB: TYRE });
  }
  // a bus's mirrors, on arms from the front's top corners forward and down
  if (city && axles.length && fronts.some(([end]) => end === 'front')) {
    for (const side of [-1, 1]) {
      bar(geos, DARK, [half - 0.1, side * (w - 0.15), top - 0.05], [half + 0.2, side * (w + 0.12), 2.3], 0.05);
      box(geos, DARK, half + 0.12, half + 0.26, side * (w + 0.04), side * (w + 0.26), 1.85, 2.3);
    }
  }
  // equipment on the roof of the middle of a tram or bus, the pantograph's base on a train
  const roof = h + 0.3;
  if (body.deck !== 0) box(geos, l.roof, -Math.min(half, 2) + 0.2, Math.min(half, 2) - 0.2, -w + 0.4, w - 0.4, h - 0.02, roof);
  // a tram's pantograph, raised (its head at about 5.5 m, the contact wire's usual height); a
  // trolleybus's two poles back up to the two wires 0.6 m apart
  if (body.gear === 'pantograph') {
    box(geos, POLE, -0.5, 0.5, -0.45, 0.45, roof, roof + 0.1);
    for (const y of [-0.2, 0.2]) bar(geos, POLE, [0.55, y, roof + 0.08], [-0.55, 0, roof + 0.85], 0.06);
    bar(geos, POLE, [-0.55, 0, roof + 0.85], [0.45, 0, 5.45], 0.05);
    box(geos, POLE, 0.38, 0.52, -0.85, 0.85, 5.45, 5.52);
  } else if (body.gear === 'poles') {
    const x = half - 1.2;
    box(geos, POLE, x - 0.4, x + 0.4, -0.55, 0.55, roof, roof + 0.12);
    for (const y of [-0.3, 0.3]) bar(geos, POLE, [x, y, roof + 0.1], [x - 5.6, y, 5.6], 0.07);
  }
  const g = mergeGeometries(geos);
  geos.forEach((x) => x.dispose());
  g.computeBoundingSphere();
  return g;
}

// 'model livery units' → { mode, length, lampZ, bodies: [{ id, length, front }] }: the bodies of every
// unit, each with what `addGeometry(key, make)` gives for its geometry and the distance from the
// vehicle's front to its own. Bodies alike have the same key.
export function vehicle(type, addGeometry) {
  const [name, livery, units] = type.split(' ');
  const model = MODELS[name];
  if (!model || !LIVERY[livery]) throw new Error(`unknown vehicle ${type}`);
  const bodies = [];
  let at = 0;
  for (let u = 0; u < Number(units); u++) {
    let front = 0;
    model.bodies.forEach((b, i) => {
      const here = (list) => list?.filter((a) => a > front && a < front + b.length).map((a) => b.length / 2 - (a - front));
      const axles = here(model.axles) ?? [], doorsAt = here(model.doorsAt);
      const key = `${name}/${livery}/${JSON.stringify(b)}/${axles}/${doorsAt}`;
      const id = addGeometry(key, () => bodyGeometry(model, b, livery, axles, doorsAt));
      bodies.push({ id, length: b.length, front: at });
      const step = b.length + (i < model.bodies.length - 1 ? model.gap : 0);
      at += step;
      front += step;
    });
    at += COUPLER;
  }
  return { mode: model.mode, length: at - COUPLER, lampZ: Math.max(model.floor + 0.3, 0.55) + 0.09, bodies };
}
