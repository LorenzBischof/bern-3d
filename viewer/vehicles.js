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
  dmb: { body: '#c4231d', lower: '#c4231d', door: '#a81c17', roof: '#b4b7b9' },
  park: { body: '#1d1f21', lower: '#1d1f21', door: '#1d1f21', roof: '#1d1f21' },
  gurtenbahn: { body: '#eceeee', lower: '#b9bfc3', door: '#3a3f45', roof: '#40474e' },
  'sbb-red': { body: '#d5001c', lower: '#d5001c', door: '#d5001c', roof: '#7e8183' },
};
const GLASS = '#1d2228', DARK = '#2a2c2e', TYRE = '#1a1a1a', FRAME = '#202326', INSIDE = '#3a3631', POLE = '#4a4d50';
const HEAD = '#f4f1e8', TAIL = '#d01818', AMBER = '#c2700c';
// the colour of a display's text: white LEDs on the Tramlink, yellow ones on the others (photos)
const LED = '#ffcf3a', LED_WHITE = '#eef2ff';
// a display's width to its height, as its text is drawn (transit.js)
export const SIGN_ASPECT = 256 / 48;

// What a vertex is, for the shader (transit.js): door leaves that open out and towards the body's
// front or back, blinkers, displays, the rear lamps that brighten when braking, and a funicular's lamps
// that are lit while it runs and its strips of light while its doors are open,
// and the bands at its doors while it stands: green on the side that opens, red on the other;
// a steam locomotive's wheels, which turn about the axle at (y * 2.55 - 1.275, z * 0.6375), the rods on their
// cranks, and what the rods push to and fro.
export const PART = { slideFore: 1, slideAft: 2, blinkLeft: 3, blinkRight: 4, sign: 5, brake: 6, run: 7, strip: 8, band: 9, wheel: 10, rod: 11, slide: 12 };
// A steam locomotive's driving gear (transit.js turns it): its wheels' radius and the cranks', and how high the axles are
export const GEAR = { wheel: 0.145, crank: 0.055 };
export const LEAF = 0.65;   // m, a door leaf's width

// Each model: `geared`, a steam locomotive's wheels turn; `steam`, if it has a chimney, is that one's place, m behind the train's front and over the rails'
// line, with its cylinders' cocks (`side` m from the middle). mode (tram, bus or rail), width, height (to the roof, without pantograph), floor (the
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
const UPRIGHT = Math.tan(16.7 * Math.PI / 180);
const HILL_CAR = { mode: 'rail', width: 2.46, height: 3.3, floor: 0.45, gap: 0, runLights: true, bodies: [{ length: 13.2, hill: true }] };
const PARK = { mode: 'rail', shape: 'park', width: 0.62, height: 1, floor: 0.16, gap: 0.14 };
const PARK_CARS = { green: '#3f7a35', blue: '#1f86b8', yellow: '#e0c81e', red: '#c02a24', pink: '#c72d72' };
const cars = (...colours) => colours.map((c) => ({ length: 1.7, open: 'car', colour: PARK_CARS[c] }));
const LEVEL_CAR = { mode: 'rail', width: 1.8, height: 2.75, floor: 0.35, gap: 0, doors: 1, roof: 0.15, nose: nose(0.2, 0.05, 0.05), bareRoof: true,
  bodies: [{ length: 4.2, deck: 1, cab: 'both' }] };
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
  // Gurtenbahn (2024): 13.2 m, 2.46 m, 3.3 m; it lies along its slope with its doors and ends upright, 16.7°
  // off square (its fact sheet), so a model for each way From photos: silver below the glass, white tubes along the roof's edges with
  // a lamp in each raised corner and a strip of light along them, the glazed roof sunk between; the doors' places a guess
  // (doors on both sides; `opens`: those that open where the two cars pass, 1 on the left, -1 on the right)
  'gurtenbahn-up-left': { ...HILL_CAR, shape: 'gurtenbahn-up', lean: UPRIGHT, opens: 1 },
  'gurtenbahn-up-right': { ...HILL_CAR, shape: 'gurtenbahn-up', lean: UPRIGHT, opens: -1 },
  'gurtenbahn-down-left': { ...HILL_CAR, shape: 'gurtenbahn-down', lean: -UPRIGHT, opens: 1 },
  'gurtenbahn-down-right': { ...HILL_CAR, shape: 'gurtenbahn-down', lean: -UPRIGHT, opens: -1 },
  // The city's short funicular: a level cabin for 30 on a wedge, its floor 32.3% off its track's slope,
  // so one model with the uphill end in front and one with it behind; the sizes by photos, a guess
  'dmb-up': { ...LEVEL_CAR, level: Math.atan(0.323) },
  'dmb-down': { ...LEVEL_CAR, level: -Math.atan(0.323) },
  // The park railway's trains (200 mm gauge), sizes by photos against the people on them, a guess: a grey
  // electric locomotive its driver sits in, a blue one with the driver on a car behind, and the steam
  // locomotive Molly with her tender and wooden cars
  'park-grey': { ...PARK, bodies: [{ length: 4.2, open: 'grey' }, ...cars('green', 'blue', 'yellow', 'blue', 'red')] },
  'park-blue': { ...PARK, bodies: [{ length: 3.9, open: 'blue' }, { length: 1.5, open: 'driver', colour: '#3d5a50' }, ...cars('green', 'pink', 'yellow', 'red', 'blue')] },
  'park-molly': { ...PARK, steam: { back: 0.45, up: 1.4, cocks: { back: 0.27, up: 0.24, side: 0.3 } }, geared: true, bodies: [{ length: 2.31, open: 'molly' }, { length: 1.81, open: 'tender' }, ...Array.from({ length: 4 }, () => ({ length: 2.75, open: 'wood' }))] },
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

// a cabin turned level (`angle` about y, on a track that climbs or falls) and lifted clear of the wedge
// between it and the track, which this adds
const WEDGE = '#8b9194';
function levelled(geos, model, length) {
  const angle = model.level, half = length / 2, w = model.width / 2 - 0.02, lift = half * Math.abs(Math.sin(angle));
  const m = new THREE.Matrix4().makeRotationY(angle).setPosition(0, 0, lift);
  for (const g of geos) g.applyMatrix4(m);
  const under = (x) => new THREE.Vector3(x, 0, model.floor + 0.02).applyMatrix4(m), rear = under(-half), front = under(half);
  loft(geos, [rect(rear.x, -w, w, 0.15, rear.z), rect(front.x, -w, w, 0.15, front.z)], { side: WEDGE, capA: WEDGE, capB: WEDGE });
}

// a bar or tube with `n` sides between two points, its radius at each
function tube(geos, color, a, b, ra, rb = ra, n = 10, lit = [0, 0, 0]) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A).normalize();
  const u = new THREE.Vector3().crossVectors(d, Math.abs(d.z) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1)).normalize(), v = new THREE.Vector3().crossVectors(d, u);
  const ring = (P, r) => Array.from({ length: n }, (_, i) => { const t = (i + 0.5) * 2 * Math.PI / n; return P.clone().addScaledVector(u, r * Math.cos(t)).addScaledVector(v, r * Math.sin(t)).toArray(); });
  loft(geos, [ring(A, ra), ring(B, rb)], { side: color, sideLit: lit, capA: color, capB: color, capLit: lit });
}

// a wheel's outside, facing left (`side` 1) or right, and its tread
function disc(geos, color, [x, y, z], r, side, n = 8) {
  const ring = (at) => Array.from({ length: n }, (_, i) => { const t = (i + 0.5) * 2 * Math.PI / n; return [x + r * Math.cos(t), at, z + r * Math.sin(t)]; });
  loft(geos, [ring(y - side * 0.03), ring(y)], { side: color, capB: color });
}

// gives a part's vertices what moves them (PART and two more values), by their x and z
function moving(g, part) {
  const at = g.attributes.position, p = g.attributes.part;
  for (let i = 0; i < at.count; i++) { const [kind, y, z] = part(at.getX(i), at.getZ(i)); p.setXYZ(i, kind / 255, y, z); }
}

// One body of a park railway's train: a locomotive, what its driver sits on, or an open car with a bench.
const BLACK = '#191b1c', IRON = '#2b2d2f', BRASS = '#b08d3c', MOLLY = '#123a29', PLANKS = '#563524';
function openGeometry(model, body) {
  const geos = [], half = body.length / 2 - model.gap / 2, f = model.floor, kind = body.open;
  const both = (make) => [-1, 1].forEach(make);
  const wheels = (xs, r, color = IRON) => { for (const x of xs) both((s) => disc(geos, color, [x, s * 0.13, r], r, s)); };
  // an open box on a frame: its walls, floor and a bench along its middle
  const tub = (w, z0, z1, colour, posts) => {
    both((s) => box(geos, colour, -half, half, s * (w - 0.03), s * w, z0, z1));
    both((e) => box(geos, colour, e * (half - 0.03), e * half, -w, w, z0, z1));
    box(geos, IRON, -half, half, -w + 0.006, w - 0.006, z0 - 0.05, z0 + 0.01);
    for (let i = 0; i <= posts; i++) both((s) => box(geos, IRON, -half + (2 * half - 0.04) * i / posts, -half + (2 * half - 0.04) * i / posts + 0.04, s * w, s * (w + 0.012), z0 - 0.02, z1));
  };
  box(geos, IRON, -half - model.gap / 2, half + model.gap / 2, -0.04, 0.04, f, f + 0.05);   // the coupling
  if (kind === 'car') {
    tub(0.27, f + 0.08, f + 0.28, body.colour, 3);
    box(geos, '#5c3a2a', -half + 0.1, half - 0.1, -0.15, 0.15, f + 0.1, f + 0.3);
    wheels([-half + 0.25, -half + 0.5, half - 0.5, half - 0.25], 0.08);
  } else if (kind === 'wood') {
    tub(0.31, f + 0.12, f + 0.45, PLANKS, 4);
    box(geos, IRON, -half + 0.55, half - 0.55, -0.25, 0.25, f, f + 0.12);
    box(geos, '#5c3a2a', -half + 0.1, half - 0.1, -0.16, 0.16, f + 0.14, f + 0.42);
    wheels([-half + 0.25, -half + 0.52, half - 0.52, half - 0.25], 0.09);
  } else if (kind === 'driver') {
    // walls behind the driver, who sits before them
    const seat = half * 0.7, top = 0.82;
    box(geos, body.colour, -half, half - seat, -0.3, 0.3, f + 0.08, top);
    box(geos, IRON, -half + 0.05, half - seat - 0.05, -0.25, 0.25, top, top + 0.015);
    box(geos, IRON, -half, half, -0.28, 0.28, f, f + 0.08);
    box(geos, '#5c3a2a', half - seat, half - 0.12, -0.2, 0.2, f + 0.08, 0.52);
    box(geos, body.colour, half - 0.12, half, -0.3, 0.3, f + 0.08, top + 0.05);
    wheels([-half + 0.3, -half + 0.58, half - 0.58, half - 0.3], 0.1);
  } else if (kind === 'tender') {
    // Molly's tender: one long box on its frame, open to the front, where the driver sits
    const x = half - 0.16;
    both((s) => box(geos, MOLLY, -half, x, s * 0.28, s * 0.3, 0.335, 0.807));
    box(geos, MOLLY, -half, -half + 0.02, -0.28, 0.28, 0.335, 0.807);
    box(geos, BLACK, -half + 0.02, x - 0.3, -0.28, 0.28, 0.335, 0.74);
    box(geos, '#5c3a2a', x - 0.3, half - 0.02, -0.2, 0.2, 0.44, 0.5);
    box(geos, BLACK, -half, x, -0.24, 0.24, 0.14, 0.335);
    for (const c of [-half + 0.21, -half + 1.05]) {
      both((s) => box(geos, IRON, c - 0.15, c + 0.15, s * 0.2, s * 0.26, 0.1, 0.19));
      wheels([c - 0.1, c + 0.1], 0.09);
    }
  } else if (kind === 'molly') {
    // each size is from a photo square to her side: m from the back of her cab, and over the rails
    const X = (x) => x - half, b = (c, xa, xb, ya, yb, za, zb) => box(geos, c, X(xa), X(xb), ya, yb, za, zb);
    const R = GEAR.wheel, C = GEAR.crank, SILVER = '#b4b9bc', AXLES = [0.8, 1.16, 1.52].map((x) => (Math.round(X(x) * 100 - 0.5) + 0.5) / 100);   // where a byte of `part` holds them exactly
    // her frame from end to end between the wheels, the firebox and ash pan under the boiler's back, and what
    // carries the boiler: one body, on which the boiler lies
    b(BLACK, 0.04, 2.0, -0.095, 0.095, 0.11, 0.44);
    b(BLACK, 0.04, 0.6, -0.22, 0.22, 0.13, 0.34);
    b(BLACK, 0.44, 0.98, -0.12, 0.12, 0.3, 0.72);
    b(BLACK, 0.98, 1.95, -0.14, 0.14, 0.42, 0.66);
    b(BLACK, 1.05, 1.76, -0.19, 0.19, 0.31, 0.44);
    b(BLACK, 1.74, 1.98, -0.15, 0.15, 0.11, 0.44);
    b(BLACK, 1.98, 2.01, -0.31, 0.31, 0.13, 0.36);           // the buffer beam
    b(IRON, 2.01, 2.13, -0.03, 0.03, 0.165, 0.22);
    b(IRON, 2.13, 2.17, -0.07, 0.07, 0.15, 0.235);
    tube(geos, IRON, [X(0.42), 0, 0.74], [X(0.45), 0, 0.74], 0.19, 0.19, 14);   // the boiler's back in the cab, its fire door and gauges
    b(BLACK, 0.41, 0.42, -0.08, 0.08, 0.6, 0.7);
    for (const y of [-0.09, 0.09]) tube(geos, BRASS, [X(0.4), y, 0.84], [X(0.42), y, 0.84], 0.03, 0.03, 8);
    both((s) => {
      const y0 = s * 0.28, y1 = s * 0.31;
      // the cab's side: open to the floor between a post and the panel its front is on
      b(MOLLY, 0, 0.1, y0, y1, 0.33, 1.15);
      b(MOLLY, 0.1, 0.475, y0, y1, 1.095, 1.15);
      b(MOLLY, 0.475, 0.66, y0, y1, 0.79, 1.15);
      // the tank along the boiler, cut out over the wheels
      b(MOLLY, 0.366, 0.662, s * 0.17, y1, 0.33, 0.483);
      b(MOLLY, 0.366, 1.138, s * 0.17, y1, 0.483, 0.796);
      const corner = [[0.662, 0.483], ...[0, 1, 2, 3, 4].map((k) => { const a = k * Math.PI / 8; return [0.85 - 0.188 * Math.cos(a), 0.33 + 0.153 * Math.sin(a)]; })];
      for (let k = 1; k + 1 < corner.length; k++) {
        const three = (y) => [corner[0], corner[k], corner[k + 1]].map(([x, z]) => [X(x), y, z]);
        loft(geos, [three(s * 0.17), three(y1)], { side: MOLLY, capA: MOLLY, capB: MOLLY });
      }
      b('#a8261c', 0.445, 0.587, y1, y1 + s * 0.004, 0.415, 0.47);
      b('#c9ccca', 0.66, 0.8, y1, y1 + s * 0.004, 0.65, 0.678);   // her name, from afar
      tube(geos, '#a8261c', [X(0.577), y1, 0.935], [X(0.577), y1 + s * 0.004, 0.935], 0.028, 0.028, 8);
      // the wheels: a light tyre, spokes, and the balance weight across from the crank
      for (const x of AXLES) {
        const axle = [PART.wheel, (x + 1.275) / 2.55, (R + PARK_RAIL) / 0.6375], start = geos.length;
        const N = 16, point = (i, r, at) => { const a = i * 2 * Math.PI / N; return [x + r * Math.cos(a), at, R + r * Math.sin(a)]; };
        for (let i = 0; i < N; i++) {
          const piece = (at) => [point(i, R, at), point(i + 1, R, at), point(i + 1, R - 0.022, at), point(i, R - 0.022, at)];
          loft(geos, [piece(s * 0.125), piece(s * 0.158)], { side: SILVER, capB: SILVER });
        }
        for (let i = 0; i < 9; i++) {
          const a = i * 2 * Math.PI / 9;
          bar(geos, '#2c5a44', [x, s * 0.143, R], [x + (R - 0.02) * Math.cos(a), s * 0.143, R + (R - 0.02) * Math.sin(a)], 0.017);
        }
        loft(geos, [s * 0.128, s * 0.15].map((at) => [2.2, 2.7, 3.14, 3.58, 4.08].map((a) => [x + (R - 0.02) * Math.cos(a), at, R + (R - 0.02) * Math.sin(a)])), { side: '#2c5a44', capA: '#2c5a44', capB: '#2c5a44' });
        tube(geos, SILVER, [x, s * 0.13, R], [x, s * 0.165, R], 0.03, 0.03, 10);
        tube(geos, SILVER, [x + C, s * 0.13, R], [x + C, s * 0.2, R], 0.014, 0.014, 8);
        for (const g of geos.slice(start)) moving(g, () => axle);
      }
      // the cylinder, level with the axles; its piston pushes a block to and fro between two bars, a rod from that
      // turns the middle wheel, and another takes the other two along
      tube(geos, BLACK, [X(1.75), s * 0.22, R], [X(1.98), s * 0.22, R], 0.075, 0.075, 14);
      for (const x of [1.74, 1.965]) tube(geos, SILVER, [X(x), s * 0.22, R], [X(x + 0.015), s * 0.22, R], 0.08, 0.08, 14);
      b(BLACK, 1.77, 1.96, s * 0.15, s * 0.28, 0.2, 0.36);
      for (const z of [R - 0.045, R + 0.045]) b(IRON, 1.5, 1.745, s * 0.19, s * 0.21, z - 0.007, z + 0.007);
      const push = X(1.61), circles = () => [PART.rod, 0, 0], slides = () => [PART.slide, 1, 0];
      const rod = (moves, make) => { const start = geos.length; make(); for (const g of geos.slice(start)) moving(g, moves); };
      rod(circles, () => {
        bar(geos, SILVER, [AXLES[0] + C, s * 0.175, R], [AXLES[2] + C, s * 0.175, R], 0.024);
        for (const x of AXLES) tube(geos, SILVER, [x + C, s * 0.163, R], [x + C, s * 0.187, R], 0.024, 0.024, 8);
        tube(geos, SILVER, [AXLES[1] + C, s * 0.187, R], [AXLES[1] + C, s * 0.212, R], 0.026, 0.026, 8);
      });
      rod((x) => (x > (AXLES[1] + C + push) / 2 ? slides() : circles()), () => bar(geos, SILVER, [AXLES[1] + C, s * 0.2, R], [push, s * 0.2, R], 0.022));
      rod(slides, () => {
        b(SILVER, 1.58, 1.64, s * 0.18, s * 0.215, R - 0.036, R + 0.036);
        bar(geos, SILVER, [push, s * 0.2, R], [push + 0.2, s * 0.2, R], 0.018);
      });
      b(BRASS, 1.47, 1.49, s * 0.17, s * 0.185, 0.48, 0.7);
      tube(geos, BRASS, [X(1.44), s * 0.18, 0.69], [X(1.53), s * 0.18, 0.69], 0.022, 0.022, 6);
      // the oval windows of the cab's front
      const oval = (x, r) => Array.from({ length: 12 }, (_, i) => { const a = i * Math.PI / 6; return [X(x), s * 0.19 + r * 0.052 * Math.cos(a), 0.95 + r * 0.088 * Math.sin(a)]; });
      loft(geos, [oval(0.655, 1), oval(0.666, 1)], { side: BLACK, capB: GLASS });
    });
    b(MOLLY, 0.64, 0.66, -0.28, 0.28, 0.45, 1.15);
    b(BLACK, 0.0, 0.64, -0.3, 0.3, 0.3, 0.345);
    // the roof, a low arch
    const arch = [[-0.34, 1.13], [-0.34, 1.15], [-0.2, 1.185], [0, 1.2], [0.2, 1.185], [0.34, 1.15], [0.34, 1.13]];
    loft(geos, [0.02, 0.685].map((x) => arch.map(([y, z]) => [X(x), y, z])), { side: '#2a3a33', capA: MOLLY, capB: MOLLY });
    tube(geos, BRASS, [X(0.5), 0, 1.19], [X(0.5), 0, 1.31], 0.028);
    // the boiler, its bands and door, and what stands on it
    tube(geos, BLACK, [X(0.66), 0, 0.7], [X(1.93), 0, 0.7], 0.167, 0.167, 16);
    for (const x of [1.14, 1.55, 1.9]) tube(geos, IRON, [X(x), 0, 0.7], [X(x + 0.015), 0, 0.7], 0.171, 0.171, 16);
    tube(geos, IRON, [X(1.93), 0, 0.7], [X(1.955), 0, 0.7], 0.14, 0.11, 16);
    b(BLACK, 1.06, 1.217, -0.09, 0.09, 0.84, 0.987);
    tube(geos, BLACK, [X(1.457), 0, 0.84], [X(1.457), 0, 1.06], 0.104, 0.104, 14);
    tube(geos, BLACK, [X(1.457), 0, 1.06], [X(1.457), 0, 1.085], 0.104, 0.08, 14);
    tube(geos, BLACK, [X(1.79), 0, 0.85], [X(1.79), 0, 1.255], 0.046, 0.054, 12);
    tube(geos, BLACK, [X(1.79), 0, 1.255], [X(1.79), 0, 1.272], 0.062, 0.062, 12);
    both((s) => tube(geos, BRASS, [X(0.74), s * 0.035, 0.86], [X(0.74), s * 0.035, 0.915], 0.012, 0.012, 6));
    b(IRON, 1.9, 1.95, -0.012, 0.012, 0.85, 0.93);
    tube(geos, IRON, [X(1.915), 0, 0.965], [X(1.97), 0, 0.965], 0.052, 0.06, 12);
    tube(geos, HEAD, [X(1.97), 0, 0.965], [X(1.978), 0, 0.965], 0.05, 0.05, 12, [0, 1, 0]);
  } else {
    // an electric one: a body narrowed at both ends, as the full-size ones
    const look = {
      grey: { w: 0.37, top: 1.0, side: '#4b4d4f', end: '#4b4d4f', roof: '#c6cacc', nose: 0.42 },
      blue: { w: 0.32, top: 0.88, side: '#16181a', end: '#23457f', roof: '#7f868b', nose: 0.36 },
    }[kind];
    const { w, top, nose } = look, z0 = 0.2, belt = z0 + (top - z0) * 0.55, x1 = half - nose;
    const ring = (x, y, za, zb, lean = 0) => [[x, -y, za], [x, y, za], [x - lean, y, zb], [x - lean, -y, zb]];
    box(geos, IRON, -half + 0.1, half - 0.1, -w + 0.08, w - 0.08, 0.1, z0);
    box(geos, look.side, -x1, x1, -w, w, z0, top - 0.12);
    loft(geos, [[[-x1, -w, top - 0.12], [-x1, w, top - 0.12], [-x1, w - 0.1, top], [-x1, -w + 0.1, top]], [[x1, -w, top - 0.12], [x1, w, top - 0.12], [x1, w - 0.1, top], [x1, -w + 0.1, top]]], { side: look.roof, capA: look.roof, capB: look.roof });
    both((e) => {
      const at = (r) => r.map(([x, y, z]) => [e * x, y, z]);
      loft(geos, [at(ring(x1, w, z0, belt)), at(ring(half, w * 0.82, z0, belt, 0.02))], { side: look.end, capB: look.end });
      const lean = nose * 0.55;
      loft(geos, [at(ring(x1, w, belt, top - 0.12)), at(ring(half - 0.02, w * 0.82, belt, top - 0.12, lean))], { side: look.end, capB: GLASS, capLit: [0, 0, 1] });
      loft(geos, [at([[x1, -w, top - 0.12], [x1, w, top - 0.12], [x1, w - 0.1, top], [x1, -w + 0.1, top]]), at([[half - 0.02 - lean, -w * 0.82, top - 0.12], [half - 0.02 - lean, w * 0.82, top - 0.12], [half - 0.1 - lean, w * 0.7, top - 0.03], [half - 0.1 - lean, -w * 0.7, top - 0.03]])], { side: look.roof, capB: look.roof });
      both((s) => {
        box(geos, e > 0 ? HEAD : TAIL, e * half, e * (half + 0.012), s * (w * 0.8 - 0.14), s * (w * 0.8 - 0.05), z0 + 0.1, z0 + 0.16, [0, 1, 0]);
        box(geos, GLASS, e * (x1 - 0.32), e * (x1 - 0.08), s * w, s * (w + 0.006), belt + 0.02, top - 0.16, [0, 0, 1]);
      });
    });
    both((s) => box(geos, '#e7e9ea', -0.3, 0.3, s * w, s * (w + 0.005), belt - 0.02, belt + 0.05));   // its lettering, from afar
    if (kind === 'blue') both((s) => box(geos, '#d6d9da', -x1, x1, s * w, s * (w + 0.005), z0 + 0.05, z0 + 0.075));
    if (kind === 'grey') box(geos, BLACK, 0.35, 1.05, -w + 0.12, w - 0.12, top - 0.02, top + 0.004);   // where its driver sits
    // the pantograph, half raised
    const p = kind === 'grey' ? -1.2 : -0.5;
    both((s) => { bar(geos, POLE, [p + 0.3, s * 0.12, top], [p - 0.1, s * 0.05, top + 0.18], 0.015); });
    bar(geos, POLE, [p - 0.1, 0, top + 0.18], [p + 0.25, 0, top + 0.34], 0.015);
    box(geos, POLE, p + 0.22, p + 0.28, -0.2, 0.2, top + 0.34, top + 0.36);
    wheels([-x1 + 0.2, -x1 + 0.55, x1 - 0.55, x1 - 0.2], 0.11);
  }
  for (const g of geos) g.translate(0, 0, PARK_RAIL);
  return merged(geos);
}
const PARK_RAIL = 0.13;   // m from its track's line to its rails' top (viewer/rails.js)

// The Gurtenbahn's car: square first, then leant by model.lean so that it stands upright on its slope.
function hillGeometry(model, body, livery) {
  const geos = [], l = LIVERY[livery], w = model.width / 2, f = model.floor, sill = f + 0.85, head = 2.72, tube = 3.1;
  const lean = Math.abs(model.lean), half = (body.length - lean * (model.height - f)) / 2;
  box(geos, l.lower, -half, half, -w + 0.05, w - 0.05, f, sill);
  box(geos, GLASS, -half + 0.12, half - 0.12, -w + 0.05, w - 0.05, sill, head, [0, 0, 1]);
  box(geos, l.roof, -half + 0.1, half - 0.1, -w + 0.3, w - 0.3, head, head + 0.16);
  box(geos, DARK, -half + 0.6, half - 0.6, -w + 0.3, w - 0.3, f - 0.3, f);
  for (const side of [-1, 1]) {
    const y0 = side * (w - 0.32), y1 = side * w;
    box(geos, l.body, -half, half, y0, y1, head, tube);
    box(geos, '#c4c8ca', -half + 0.05, half - 0.05, y1, y1 + side * 0.008, head + 0.01, head + 0.08, [0, 0, 0], PART.strip);   // just over the doors
    for (const end of [-1, 1]) {
      // the end's white frame, the corner raised over the roof, and its lamp
      box(geos, l.body, end * (half - 0.14), end * half, side * (w - 0.1), side * (w - 0.02), sill, head);
      box(geos, l.body, end * (half - 0.45), end * half, y0, y1, tube, model.height);
      box(geos, end > 0 ? HEAD : TAIL, end * half, end * (half + 0.02), side * (w - 0.24), side * (w - 0.08), tube - 0.02, tube + 0.14, [0, 0, 0], PART.run);
      box(geos, DARK, end * half, end * (half + 0.06), side * (w - 0.55), side * (w - 0.35), f + 0.12, f + 0.32);
    }
    // the doors: two leaves in white and glass between black gaps, opening on either side
    for (let i = 0; i < HILL_DOORS; i++) {
      const x = (i - (HILL_DOORS - 1) / 2) * 2 * (half - 0.35) / HILL_DOORS, y = side * (w - 0.05), band = [PART.band, side > 0 ? 1 : 0, 0];
      box(geos, INSIDE, x - LEAF, x + LEAF, y, y + side * 0.004, f + 0.05, head, [0, 0, 1]);
      // the bands, inside where the leaves uncover them, and seen through the glass of the shut ones
      for (const edge of [-1, 1]) {
        box(geos, DARK, x + edge * 0.42, x + edge * 0.48, y, y + side * 0.008, f + 0.05, head, [0, 0, 0], band);
        box(geos, DARK, x + edge * 0.42, x + edge * 0.48, y + side * 0.04, y + side * 0.043, sill, head, [0, 0, 0], [...band.slice(0, 2), 1]);
      }
      for (const edge of [-1, 1]) box(geos, TYRE, x + edge * LEAF, x + edge * (LEAF + 0.09), y, y + side * 0.03, f + 0.02, head);
      for (const [xa, xb, kind] of [[x - LEAF, x - 0.01, PART.slideAft], [x + 0.01, x + LEAF, PART.slideFore]]) {
        const p = [kind, 0.8, 0];
        box(geos, l.lower, xa, xb, y + side * 0.01, y + side * 0.04, f + 0.02, sill, [0, 0, 0], p);
        box(geos, GLASS, xa, xb, y + side * 0.01, y + side * 0.04, sill, head, [0, 0, 1], p);
      }
    }
  }
  for (const end of [-1, 1]) {
    box(geos, GLASS, end * half, end * (half + 0.012), -w + 0.12, w - 0.12, sill - 0.05, head - 0.02, [0, 0, 1]);
    box(geos, l.body, end * (half - 0.14), end * half, -w + 0.05, w - 0.05, head - 0.02, head + 0.2);
    box(geos, '#d32a20', end * half, end * (half + 0.01), -0.35, 0.05, f + 0.42, f + 0.56);
  }
  const m = new THREE.Matrix4().set(1, 0, model.lean, -model.lean * (model.height + f) / 2, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  for (const g of geos) g.applyMatrix4(m);
  return merged(geos);
}
const HILL_DOORS = 5;

function merged(geos) {
  const g = mergeGeometries(geos);
  geos.forEach((x) => x.dispose());
  g.computeBoundingSphere();
  return g;
}

// One body as a geometry, its length along x. `axles` are those under this body, and `doorsAt` its
// doors if the model places them, both as x.
function bodyGeometry(model, body, liveryName, axles, doorsAt) {
  if (body.open) return openGeometry(model, body);
  if (body.hill) return hillGeometry(model, body, liveryName);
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
  if (body.deck !== 0 && !model.bareRoof) box(geos, l.roof, -Math.min(half, 2) + 0.2, Math.min(half, 2) - 0.2, -w + 0.4, w - 0.4, h - 0.02, roof);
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
  if (model.level) levelled(geos, model, body.length);
  return merged(geos);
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
      const key = `${model.shape ?? name}/${livery}/${JSON.stringify(b)}/${axles}/${doorsAt}`;
      const id = addGeometry(key, () => bodyGeometry(model, b, livery, axles, doorsAt));
      bodies.push({ id, length: b.length, front: at });
      const step = b.length + (i < model.bodies.length - 1 ? model.gap : 0);
      at += step;
      front += step;
    });
    at += COUPLER;
  }
  return { mode: model.mode, runLights: !!model.runLights, opens: model.opens, steam: model.steam, geared: !!model.geared, length: at - COUPLER, lampZ: Math.max(model.floor + 0.3, 0.55) + 0.09, bodies };
}
