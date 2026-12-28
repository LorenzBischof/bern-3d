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
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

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
const BELLOWS = '#9a9da0', FOLD = '#6f7275', HUB = '#a9acae', DRL = '#f2f6ff', STRIP = '#6a6c70';
// the colour of a display's text (photos): white LEDs on the Tramlink and the buses since 2022, amber ones on
// BERNMOBIL's buses before, yellow on the others
const LED = '#ffcf3a', LED_AMBER = '#ffa630', LED_WHITE = '#eef2ff';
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
// A steam locomotive's driving gear (transit.js turns it): its wheels' radius and the cranks', and how high the axles are
export const GEAR = { wheel: 0.145, crank: 0.055 };
export const LEAF = 0.65;   // m, a door leaf's width

// Each model: `geared`, a steam locomotive's wheels turn; `steam`, if it has a chimney, is that one's place, m behind the train's front and over the rails'
// line, with its cylinders' cocks (`side` m from the middle). mode (tram, bus or rail), width, height (to the roof, without pantograph), floor (the
// body's underside above the rail or road), gap (between bodies), roof (the radius of its edges),
// nose (the cab end, see below), axles and doorsAt (a bus's, m from its front) and the bodies. A tram
// or bus has `led` (its displays' text colour) and may have `lampBand` (a dark band round the
// headlights); a body `gear` on its roof (pantograph, poles) and `tail` (a bus's back: rear window,
// lamps, no bellows). A bus also has `band` (its side windows, from and to, m above the road), `screenTop` (its
// windscreen's top, the display just under it), `foot` (where that begins, if below the side windows), `pillar` (the corner beside it in
// the body's colour, not glass), `face` (what its front has, see busLamps), `plates` (whether it has number
// plates: the older trolleybuses have none), `sideLamps`
// (the amber lamps low along its sides, m from its front, which flash with the blinkers) and `repeaters` (the
// blinkers higher up), and `frontLeaf` if its front door is a single leaf, half its width. Units of a train are coupled with COUPLER between them. The roofs' edges and
// the noses are shapes from photos, within the published length and width, not measured.
const COUPLER = 0.6;
const even = (n, total, gap, deck = 1) => Array.from({ length: n }, (_, i) => ({
  length: total / n - gap * (n - 1) / n, deck, cab: n === 1 ? 'both' : i === 0 ? 'front' : i === n - 1 ? 'rear' : null }));
// The cab end: over its last `length` m the body narrows by `inset` each side, and above the
// windscreen's foot the front leans back by up to `back` at the roof.
const nose = (length, inset, back) => ({ length, inset, back });
// A bus's front is bowed, at the corners `bow` m behind its middle, and `lean` is its outline from the side: [height,
// how far back from its foremost point], straight between them and upright below the first
const bowed = (bow, lean) => ({ length: bow + lean.at(-1)[1] + 0.05, bow, lean });
const UPRIGHT = Math.tan(16.7 * Math.PI / 180);
const HILL_CAR = { mode: 'rail', width: 2.46, height: 3.3, floor: 0.45, gap: 0, runLights: true, bodies: [{ length: 13.2, hill: true }] };
const PARK = { mode: 'rail', shape: 'park', width: 0.62, height: 1, floor: 0.16, gap: 0.14 };
const PARK_CARS = { green: '#3f7a35', blue: '#1f86b8', yellow: '#e0c81e', red: '#c02a24', pink: '#c72d72' };
const cars = (...colours) => colours.map((c) => ({ length: 1.7, open: 'car', colour: PARK_CARS[c] }));
const LEVEL_CAR = { mode: 'rail', width: 1.8, height: 2.75, floor: 0.35, gap: 0, doors: 1, roof: 0.15, nose: nose(0.2, 0.05, 0.05), bareRoof: true,
  bodies: [{ length: 4.2, deck: 1, cab: 'both' }] };
// what the buses of a maker share (see MODELS); `painted`: the roof in the body's colour, as the aerial photos show them
const BUS = { mode: 'bus', width: 2.55, floor: 0.32, roof: 0.25, nose: bowed(0.24, [[1.0, 0], [2.82, 0.3], [3.1, 0.5]]), pillar: true, frontLeaf: 0.6, plates: true };
const HESS = { ...BUS, height: 3.2, nose: bowed(0.36, [[0.9, 0], [2.54, 0.5], [2.79, 0.63], [2.95, 0.76], [3.2, 1.3]]), foot: 0.97, pillar: false, frontLeaf: 0.48, plates: false, band: [1.1, 2.36], screenTop: 2.72, face: 'hess', painted: true, led: LED_AMBER };
const HESS_FRONT = { length: 9.64, cab: 'front', deck: 1 }, HESS_REAR = { length: 7.48, deck: 1, tail: true };
const HESS_19 = { gap: 1.62, axles: [2.791, 8.636, 15.331], doorsAt: [1.34, 5.54, 12.98, 16.9],
  sideLamps: [2.12, 4.42, 6.96, 9.46, 11.85, 14.4, 16.02, 18.1], repeaters: [2.12, 11.55] };
const LIGHTRAM = { gap: 1.62, axles: [2.791, 8.636, 15.334, 22.044], doorsAt: [1.38, 5.56, 12.24, 20.41, 23.65],
  sideLamps: [2.12, 4.4, 7.0, 9.45, 11.45, 14.4, 16.85, 18.9, 21.25, 22.82, 24.45], repeaters: [2.12, 11.45, 19.05], bodies: [
    HESS_FRONT, { length: 5.79, deck: 1 }, { length: 6.05, deck: 1, tail: true, gear: 'poles' }] };
const IRIZAR = { ...BUS, height: 3.3, nose: bowed(0.32, [[1.3, 0], [2.56, 0.1], [2.86, 0.14], [3.05, 0.22], [3.3, 0.6]]), foot: 1.2, frontLeaf: 0.48, band: [1.31, 2.8], screenTop: 2.8, face: 'strip', bareRoof: true, painted: true,
  smallMirrors: true, led: LED_WHITE };
const VOLVO = { ...BUS, height: 3.25, nose: bowed(0.3, [[0.65, 0], [2.67, 0.11], [2.83, 0.22], [3.0, 0.4], [3.25, 0.95]]), foot: 1.2, band: [1.33, 2.6], screenTop: 2.77, face: 'volvo', bumper: true, painted: true, bareRoof: true, smallMirrors: true, led: LED_WHITE };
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
  // The buses: sizes, axles, doors and bellows read off the makers' drawings in BERNMOBIL's type sheets
  // (bernmobil.ch/de/fahrzeugpark/busse), the lamps along the sides too where they show them, else off photos.
  // Hess lighTram 25 DC, double-articulated trolleybus: the first series (41-54) and the second (61-73)
  lightram: { ...HESS, ...LIGHTRAM },
  'lightram-2': { ...HESS, ...LIGHTRAM, plates: true, height: 3.4, nose: bowed(0.36, [[0.75, 0], [1.2, 0.09], [2.76, 0.62], [2.95, 0.75], [3.15, 0.97], [3.4, 1.55]]),
    bareRoof: true, face: 'hess-2', led: LED_WHITE, smallMirrors: true },
  // Hess SwissTrolley 19 DC (21-28, 31-36), and lighTram 19 OPP (201-205), the same with batteries for its poles
  swisstrolley: { ...HESS, ...HESS_19, bodies: [HESS_FRONT, { ...HESS_REAR, gear: 'poles' }] },
  'lightram-19': { ...HESS, ...HESS_19, plates: true, smallMirrors: true, bodies: [HESS_FRONT, HESS_REAR] },
  // Irizar ie bus: 18.73 m (241-254) and 12.16 m (101-119)
  'irizar-18': { ...IRIZAR, gap: 1.62, axles: [2.805, 8.786, 15.327], doorsAt: [1.05, 7.17, 13.72, 16.87],
    sideLamps: [3.6, 5.2, 6.14, 8.08, 9.48, 11.6, 12.85, 14.6, 16.03, 18.1], repeaters: [2.05], bodies: [
      { length: 9.74, cab: 'front', deck: 1 }, { length: 7.37, deck: 1, tail: true }] },
  'irizar-12': { ...IRIZAR, axles: [2.805, 8.76], doorsAt: [1.05, 5.61, 10.27],
    sideLamps: [3.6, 4.8, 6.55, 8.08, 9.45, 11.3], repeaters: [2.05], bodies: [{ length: 12.16, cab: 'front', deck: 1, tail: true }] },
  // Volvo 7900 Hybrid: 18.74 m of 2022 (211-239), which stands for the series of 2016 (871-891, amber displays) too,
  // and 12.13 m (181-187; its display a guess, by the year)
  'volvo-18': { ...VOLVO, gap: 1.61, axles: [2.704, 8.649, 15.254], doorsAt: [1.11, 7.03, 12.92, 16.8],
    sideLamps: [1.9, 4.49, 7.45, 9.65, 11.61, 13.9, 16.0, 18.4], repeaters: [1.9], bodies: [
      { length: 9.71, cab: 'front', deck: 1 }, { length: 7.42, deck: 1, tail: true }] },
  'volvo-12': { ...VOLVO, axles: [2.704, 8.649], doorsAt: [1.11, 5.44, 10.2],
    sideLamps: [1.9, 4.49, 6.4, 7.8, 9.4, 11.9], repeaters: [1.9], bodies: [{ length: 12.13, cab: 'front', deck: 1, tail: true }] },
  // Mercedes-Benz Citaro K: 10.63 m (431-437, 441-448)
  'citaro-k': { ...BUS, height: 3.1, band: [1.15, 2.73], screenTop: 2.82, face: 'block', bumper: true, painted: true, led: LED_AMBER,
    frontLeaf: 0.46, axles: [2.805, 7.203], doorsAt: [1.0, 5.58, 8.8], sideLamps: [2.1, 4.65, 6.5, 7.9, 10.0], repeaters: [2.05],
    bodies: [{ length: 10.63, cab: 'front', deck: 1, tail: true }] },
  // Mercedes-Benz Citaro G: 18.135 m, by BERNMOBIL's sheet for its own of 2009; PostAuto's and RBS's are taken as the same
  'citaro-g': { ...BUS, height: 3.1, band: [1.25, 2.73], screenTop: 2.82, face: 'block', bumper: true, led: LED,
    gap: 1.59, axles: [2.7, 8.62, 14.65], doorsAt: [1.1, 7.0, 13.0, 16.3],
    sideLamps: [2.0, 5.0, 7.9, 9.4, 11.5, 13.95, 15.4, 17.8], repeaters: [2.0], bodies: [
      { length: 9.66, cab: 'front', deck: 1 }, { length: 6.885, deck: 1, tail: true }] },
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

// A geometry from flat lists of positions, colours (0–1), `lit` and `part` per vertex. The material shades by the
// faces themselves, or where it isn't 0 by the normal in `soft` (soften)
function finish(pos, col, lit, part) {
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
function loft(geos, rings, { side = null, sideLit = [0, 0, 0], capA = null, capB = null, capLit = [0, 0, 0], part = 0 }) {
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

const rect = (x, y0, y1, z0, z1) => [[x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1]];
// a box between two x, two y and two z, each pair in either order
const box = (geos, color, xa, xb, ya, yb, za, zb, lit = [0, 0, 0], part = 0) => {
  const [x0, x1] = [Math.min(xa, xb), Math.max(xa, xb)], [y0, y1] = [Math.min(ya, yb), Math.max(ya, yb)], [z0, z1] = [Math.min(za, zb), Math.max(za, zb)];
  if (x1 - x0 < 1e-3 || y1 - y0 < 1e-3 || z1 - z0 < 1e-3) return;
  loft(geos, [rect(x0, y0, y1, z0, z1), rect(x1, y0, y1, z0, z1)], { side: color, sideLit: lit, capA: color, capB: color, capLit: lit, part });
};
// A bus's front in plan: how far its corners go back at these shares of its half width, as shares of its bow
const BOW = [[0, 0], [0.3, 0.02], [0.6, 0.12], [0.82, 0.31], [0.95, 0.57], [1, 1]];
const TAIL_BOW = 0.16;   // m, of a bus's back
// from a table of [x, value] in rising x the value at x, straight between them and as at its ends beyond
const lookup = (table, x) => {
  const i = table.findIndex(([at]) => at >= x);
  if (i === 0) return table[0][1];
  if (i < 0) return table.at(-1)[1];
  const [[x0, v0], [x1, v1]] = [table[i - 1], table[i]];
  return v0 + (v1 - v0) * (x - x0) / (x1 - x0);
};
const bowAt = (share) => lookup(BOW, share);
// where such a front `w` to each side bends, across it, up to `most` from its middle and there
const bends = (w, most = w) => {
  const ys = BOW.slice(1).map(([y]) => y * w).filter((y) => y < most - 1e-6);
  return [-most, ...ys.map((y) => -y).reverse(), ...ys, most];
};
// the part of a convex shape of [y, z] between two y
function between(corners, y0, y1) {
  for (const [at, s] of [[y0, 1], [y1, -1]]) {
    corners = corners.flatMap((p, i) => {
      const q = corners[(i + 1) % corners.length], a = s * (p[0] - at), b = s * (q[0] - at);
      return [...(a >= 0 ? [p] : []), ...(a * b < 0 ? [[at, p[1] + (q[1] - p[1]) * a / (a - b)]] : [])];
    });
  }
  return corners;
}
// A flat shape (convex, corners [y, z]) on a bus's front or back, `out` m in front of it: `end` is { s: which way it
// faces along x, x: its middle, w: half its width, bow, recede(z) }, and the shape is cut where the front bends
function plate(geos, color, { s, x, w, bow, recede }, out, corners, lit = [0, 0, 0], part = 0) {
  const cuts = bow ? bends(w) : [-w, w];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const piece = between(corners, cuts[i], cuts[i + 1]);
    if (piece.length < 3 || Math.max(...piece.map(([y]) => y)) - Math.min(...piece.map(([y]) => y)) < 1e-4) continue;
    const ring = (d) => piece.map(([y, z]) => [x + s * (d - bow * bowAt(Math.abs(y) / w) - recede(z)), y, z]);
    loft(geos, [ring(-0.1), ring(out)], { capB: color, capLit: lit, part });
  }
}
const round = (y, z, r, n = 14) => Array.from({ length: n }, (_, i) => { const t = (i + 0.5) * 2 * Math.PI / n; return [y + r * Math.cos(t), z + r * Math.sin(t)]; });
// a bar of square section t from point a to point b
function bar(geos, color, a, b, t) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A).normalize();
  const u = new THREE.Vector3().crossVectors(d, Math.abs(d.z) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1)).normalize().multiplyScalar(t / 2);
  const v = new THREE.Vector3().crossVectors(d, u).normalize().multiplyScalar(t / 2);
  const ring = (P) => [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([i, j]) => P.clone().addScaledVector(u, i).addScaledVector(v, j).toArray());
  loft(geos, [ring(A), ring(B)], { side: color, capA: color, capB: color });
}
// A display (PART.sign): a quad from four corners counter-clockwise seen from outside, starting at
// the bottom left of its text; it shows the text from u0 to u1 of its width.
function display(geos, color, corners, u0 = 0, u1 = 1) {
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

// What is on a bus's front or back (`end`, see plate): at the back four round lamps above each other on each side, the
// third the blinker; at the front its headlamps by the model's `face`, and the number plate. The shapes are from photos.
const PLATE = '#d9dbd8', LENS = '#aeb3b8';
function busLamps(geos, model, end, front, colour) {
  const W = end.w - 0.03, { face } = model;
  // a shape across the middle, y0 to each side at its foot z0 and y1 at its top z1
  const across = (color, out, z0, y0, z1, y1) => plate(geos, color, end, out, [[-y0, z0], [y0, z0], [y1, z1], [-y1, z1]]);
  if (front) {
    if (face === 'volvo') {
      // the grille: the body's colour in a black frame
      across(DARK, 0.012, 0.86, 0.5, 1.1, 0.74);
      across(colour, 0.02, 0.9, 0.49, 1.06, 0.67);
    } else if (face === 'strip') across(DARK, 0.015, 0.7, 0.13, 0.8, 0.12);
  }
  // Swiss plates: 30 by 8 cm in front, 50 by 11 at the back
  if (model.plates) front ? across(PLATE, 0.045, 0.42, 0.15, 0.5, 0.15) : across(PLATE, 0.045, 0.56, 0.25, 0.67, 0.25);
  for (const side of [-1, 1]) {
    const at = (corners) => corners.map(([y, z]) => [side * y, z]);
    const blink = side > 0 ? PART.blinkLeft : PART.blinkRight;
    const lamp = (y, z, r, color = HEAD, part = 0) => plate(geos, color, end, 0.02, at(round(y, z, r)), part === blink ? [0, 0, 0] : [0, 1, 0], part);
    if (!front) {
      for (let i = 0; i < 4; i++) lamp(W - 0.12, model.band[0] - 0.12 - 0.14 * i, 0.06, i === 2 ? AMBER : TAIL, i === 2 ? blink : PART.brake);
    } else if (face === 'strip') {
      // an Irizar's dark almond, with a strip of light along its outer and lower edge that is its blinker, a chrome
      // one along its upper edge, and a fog lamp below
      plate(geos, FRAME, end, 0.01, at([[W - 0.005, 0.64], [W - 0.005, 0.93], [W - 0.68, 0.65], [W - 0.67, 0.61]]));
      plate(geos, LENS, end, 0.015, at([[W - 0.005, 0.905], [W - 0.005, 0.93], [W - 0.68, 0.65], [W - 0.66, 0.64]]));
      plate(geos, STRIP, end, 0.02, at([[W, 0.665], [W, 0.89], [W - 0.04, 0.875], [W - 0.04, 0.665]]), [0, 0, 0], [blink, 1, 0]);
      plate(geos, STRIP, end, 0.02, at([[W, 0.625], [W, 0.665], [W - 0.62, 0.635], [W - 0.67, 0.6]]), [0, 0, 0], [blink, 1, 0]);
      lamp(W - 0.17, 0.765, 0.055);
      lamp(W - 0.34, 0.722, 0.045);
      plate(geos, LENS, end, 0.02, at(round(W - 0.2, 0.46, 0.045)));
    } else if (face === 'volvo') {
      // the bumper rises to the corners, with a row of daytime lights along it
      plate(geos, DARK, end, 0.03, at([[end.w, 0.57], [end.w, 0.8], [end.w - 0.5, 0.57]]));
      lamp(W - 0.06, 1.0, 0.042, AMBER, blink);
      lamp(W - 0.13, 0.91, 0.062);
      lamp(W - 0.27, 0.81, 0.062);
      plate(geos, DRL, end, 0.035, at([[W - 0.14, 0.76], [W - 0.14, 0.785], [W - 0.45, 0.64], [W - 0.45, 0.615]]), [0, 1, 0]);
      plate(geos, LENS, end, 0.04, at(round(W - 0.2, 0.44, 0.04)));
    } else if (face === 'hess') {
      lamp(W - 0.06, 0.98, 0.042, AMBER, blink);
      lamp(W - 0.13, 0.86, 0.065);
      lamp(W - 0.24, 0.72, 0.065);
      plate(geos, DRL, end, 0.02, at([[W - 0.16, 0.48], [W - 0.16, 0.53], [W - 0.42, 0.53], [W - 0.42, 0.48]]), [0, 1, 0]);
    } else if (face === 'hess-2') {
      // the blinker a ring round the upper lamp (a guess)
      plate(geos, AMBER, end, 0.012, at(round(W - 0.13, 0.87, 0.066)), [0, 0, 0], blink);
      lamp(W - 0.13, 0.87, 0.045);
      lamp(W - 0.24, 0.68, 0.045);
    } else {
      plate(geos, HEAD, end, 0.02, at([[W - 0.5, 0.62], [W - 0.2, 0.62], [W - 0.2, 0.8], [W - 0.5, 0.76]]), [0, 1, 0]);
      plate(geos, AMBER, end, 0.02, at([[W - 0.18, 0.62], [W - 0.03, 0.62], [W - 0.03, 0.82], [W - 0.18, 0.8]]), [0, 0, 0], blink);
    }
  }
}

// Rounds a bus's shading over the edges of less than 40° (its front, roof and corners), but for what the shader turns,
// its bellows and front wheels
function soften(g) {
  const normal = toCreasedNormals(g, 40 * Math.PI / 180).attributes.normal, { part, soft } = g.attributes;
  for (let i = 0; i < soft.count; i++) {
    if (![PART.fold, PART.steer].includes(Math.round(part.getX(i) * 255))) soft.setXYZ(i, normal.getX(i), normal.getY(i), normal.getZ(i));
  }
  g.deleteAttribute('normal');    // a batch's geometries all have the same attributes
}

function merged(geos) {
  const g = mergeGeometries(geos);
  geos.forEach((x) => x.dispose());
  g.computeBoundingSphere();
  return g;
}

// One body as a geometry, its length along x. `axles` are those under this body, and `doorsAt` its
// doors if the model places them, both as x; `lamps` its amber lamps along the sides, as [x, z].
function bodyGeometry(model, body, liveryName, axles, doorsAt, lamps) {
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
  const bands = body.deck === 2 ? [[f + 0.7, f + 1.7], [f + 2.45, Math.min(f + 3.4, top - 0.25)]] : body.deck === 0 ? [] : [model.band ?? [f + 0.85, f + 2.05]];
  const foot = model.foot ?? (body.deck === 2 ? f + 1.7 : body.deck === 0 ? f + 1.8 : bands[0][0]);
  const bus = axles.length > 0;
  const screenTop = body.deck === 0 ? foot + 1.1 : model.screenTop ?? h;
  // the lit cab windscreen stops below the dark header with the destination's display
  const litScreenTop = body.deck === 0 ? screenTop : body.deck === 2 ? bands[1][1] : bus ? screenTop - 0.43 : top - 0.36;
  const layers = [];
  let z = f;
  // a locomotive's windscreen is a band at its ends only
  if (body.deck === 0) { layers.push([f, foot, l.lower, false], [foot, screenTop, l.body, false]); z = screenTop; }
  for (const [b0, b1] of bands) {
    layers.push([z, b0, z === f ? l.lower : l.body, false]);
    // a bus's windows reach up beside the display, whose own part of the windscreen isn't lit
    if (bus && litScreenTop < b1) layers.push([b0, litScreenTop, band, true], [litScreenTop, b1, band, true]);
    else layers.push([b0, b1, band, true]);
    z = b1;
  }
  if (bus) {
    // between the windows and the roof, the body's colour, split where the windscreen ends
    for (const at of [screenTop, top]) if (at > z + 0.01) { layers.push([z, at, l.body, false]); z = at; }
  } else if (body.deck === 1 && litScreenTop > z + 0.02 && litScreenTop < top - 0.02) {
    layers.push([z, litScreenTop, l.body, false], [litScreenTop, top, l.body, false]);
  } else {
    layers.push([z, top, z === f ? l.lower : l.body, false]);
  }
  const fronts = [['front', 1], ['rear', -1]].filter(([end]) => body.cab === end || body.cab === 'both');
  // how far the front leans back at height z, at the nose's tip
  const back = (z) => (n.lean ? lookup(n.lean, z) : n.back * Math.min(1, Math.max(0, (z - foot) / (h - foot))));
  // a bus's front bends between its layers, and its windscreen begins at one
  const cut = bus && fronts.length ? [...n.lean.map(([at]) => at), foot] : [];
  for (const at of cut) {
    const i = layers.findIndex(([z0, z1]) => z0 < at - 0.01 && z1 > at + 0.01);
    if (i >= 0) layers.splice(i, 1, [layers[i][0], at, ...layers[i].slice(2)], [at, ...layers[i].slice(1)]);
  }
  const x0 = fronts.some(([, s]) => s < 0) ? -half + n.length : body.tail ? TAIL_BOW - half : -half, x1 = fronts.some(([, s]) => s > 0) ? half - n.length : half;
  // a cross-section of the body at x, y scaled to the width `wy`, receding at the nose by `recede(z)`
  const section = (profile, x, wy, recede = () => 0) => profile.map(([y, z]) => [x - recede(z), y * wy / w, z]);
  // the roof: its edges quarter circles, from the right side's top over to the left's
  const arc = (i) => { const a = Math.PI / 2 * i / 4; return [w - r + r * Math.cos(a), top + r * Math.sin(a)]; };
  const roofProfile = [0, 1, 2, 3, 4].map(arc).concat([4, 3, 2, 1, 0].map((i) => { const [y, z] = arc(i); return [-y, z]; }));
  const solids = [...layers.map(([z0, z1, color, windows]) => ({
    profile: [[-w, z0], [w, z0], [w, z1], [-w, z1]], color, windows,
    screen: z0 >= foot - 1e-6 && z1 <= screenTop + 1e-6,
    litScreen: z0 >= foot - 1e-6 && z1 <= litScreenTop + 1e-6 })),
  { profile: roofProfile, color: model.painted ? l.body : l.roof, windows: false, screen: false, litScreen: false }];
  // the arches over a bus's wheels: what is lower than their tops is cut along them, in slices,
  // which end wherever an arch crosses from one layer into the next (`turns`, angles from its back to its front)
  const ARCH = 0.58, HUB_Z = 0.52;
  const crossed = solids.map(({ profile }) => (profile[0][1] - HUB_Z) / ARCH).filter((up) => up > 0.01 && up < 0.99).map(Math.asin);
  const turns = [...[8, 7, 6, 5, 4, 3, 2, 1, 0].map((i) => i * Math.PI / 8), ...crossed, ...crossed.map((t) => Math.PI - t)].sort((p, q) => q - p);
  for (const s of solids) {
    const sideLit = s.windows ? [1, 0, 0] : [0, 0, 0];
    // [from, to, its cross-section at each, whether it ends at an arch]
    let spans = [[x0, x1, s.profile, s.profile]];
    const [z0, z1] = [s.profile[0][1], s.profile[2][1]];
    if (bus && z0 < HUB_Z + ARCH && s !== solids.at(-1)) {
      spans = [];
      let from = x0;
      const over = (t) => Math.min(z1, Math.max(z0, HUB_Z + ARCH * Math.sin(t)));
      const lifted = (up) => s.profile.map(([y, z]) => [y, z === z0 ? up : z]);
      for (const ax of [...axles].sort((p, q) => p - q)) {
        for (let i = 0; i + 1 < turns.length; i++) {
          const [a, b] = [turns[i], turns[i + 1]].map((t) => ax + ARCH * Math.cos(t)), [up0, up1] = [turns[i], turns[i + 1]].map(over);
          if (Math.max(up0, up1) < z0 + 1e-3) continue;    // the arch is below this layer here
          if (a - from > 1e-3) spans.push([from, a, s.profile, s.profile, true]);
          if (Math.min(up0, up1) < z1 - 1e-3) spans.push([a, b, lifted(up0), lifted(up1)]);
          from = b;
        }
      }
      spans.push([from, x1, s.profile, s.profile, true]);
    }
    for (const [a, b, p0, p1, wall] of spans) {
      if (b - a < 1e-3) continue;
      const end = (x) => (wall || Math.abs(x - half) < 1e-6 || Math.abs(x + half) < 1e-6 ? s.color : null);
      loft(geos, [section(p0, a, w), section(p1, b, w)], { side: s.color, sideLit, capA: end(a), capB: end(b) });
    }
    // a bus's back, round at its corners; the window band ends in the rear window
    if (body.tail) {
      const at = ([share, d]) => section(s.profile, TAIL_BOW * d - half, w * share);
      for (let i = BOW.length - 1; i > 1; i--) {
        const glass = s.windows && i < BOW.length - 1, skin = glass ? GLASS : s.windows ? l.body : s.color, skinLit = glass ? [0, 0, 1] : [0, 0, 0];
        loft(geos, [at(BOW[i]), at(BOW[i - 1])], { side: skin, sideLit: skinLit, ...(i === 2 && { capB: skin, capLit: skinLit }) });
      }
    }
    // the nose: two steps, narrowing faster towards the tip, its end the windscreen above the foot
    for (const [, sign] of fronts) {
      if (bus) {
        // a bus's: the side on to the corner, then round the bow, all of that the windscreen above the foot
        const at = ([share, d]) => section(s.profile, half - n.bow * d, w * share, back), corner = BOW.length - 1;
        loft(geos, [section(s.profile, half - n.length, w), at(BOW[corner])], { side: s.color, sideLit });
        const skin = s.screen ? GLASS : s.color, skinLit = s.litScreen ? [0, 0, 1] : [0, 0, 0];
        for (let i = corner; i > 1; i--) loft(geos, [at(BOW[i]), at(BOW[i - 1])], { ...(i === corner && model.pillar ? { side: s.windows ? l.body : s.color } : { side: skin, sideLit: skinLit }), ...(i === 2 && { capB: skin, capLit: skinLit }) });
        continue;
      }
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
      // a bus's first door is in its nose: as far as that goes at the door's top, where it leans back
      const end = bus && fronts.length ? half - n.bow - back(doorTop) : x1;
      const fore = Math.min(SLIDE, (i + 1 < at.length ? (at[i + 1] - x) / 2 : end - 0.05 - x) - LEAF);
      const aft = Math.min(SLIDE, (i > 0 ? (x - at[i - 1]) / 2 : x - x0 - 0.05) - LEAF);
      // a bus has its doors on the right only
      for (const side of bus ? [-1] : [-1, 1]) {
        const y = side * w;
        if (!city) {
          box(geos, l.door, x - LEAF, x + LEAF, y - 0.03, y + 0.03, doorFoot, doorTop);
          continue;
        }
        const opens = side < 0;
        // a single leaf slides back
        const single = bus && fronts.length && i === at.length - 1 && model.frontLeaf, reach = single || LEAF;
        const leaves = single ? [[x - reach, x + reach, PART.slideAft, SLIDE]] : [[x - LEAF, x, PART.slideAft, aft], [x, x + LEAF, PART.slideFore, fore]];
        if (opens) box(geos, INSIDE, x - reach + 0.01, x + reach - 0.01, -w - 0.006, -w - 0.002, doorFoot, doorTop, [0, 0, 1]);
        for (const [xa, xb, kind, room] of leaves) {
          const p = opens ? [kind, Math.max(0, room) / LEAF, 0] : 0, frame = single ? DARK : l.door;    // a bus's first door is dark
          box(geos, frame, xa, xb, y - 0.03, y + 0.03, doorFoot, doorTop, [0, 0, 0], p);
          box(geos, GLASS, xa + 0.07, xb - 0.07, y + side * 0.03, y + side * 0.045, doorFoot + 0.3, doorTop - 0.1, [0, 0, 1], p);
        }
      }
    });
  }
  // the ends: a cab's (narrowed, its front leaning back) or a bus's flat back
  const ends = fronts.map(([end, s]) => ({ s, front: end === 'front', tipW: bus ? w : w - n.inset, recede: back }));
  if (body.tail) ends.push({ s: -1, front: false, tipW: w, recede: () => 0, tail: true });
  for (const e of ends) {
    const { s, tipW } = e, x = s * half;
    // at the tip, at height z, moved out by `out`
    const tip = (z, out = 0) => s * (half - e.recede(z) + out);
    const lampZ = Math.max(f + 0.3, 0.55), lampH = 0.18;
    const face = { s, x, w, bow: e.tail ? TAIL_BOW : n.bow, recede: e.recede };
    if (bus) busLamps(geos, model, face, e.front, l.body);
    // white lamps at the vehicle's front, red at its back, those brighter when it brakes
    else for (const side of [-1, 1]) {
      box(geos, e.front ? HEAD : TAIL, x, x + s * 0.03, side > 0 ? tipW - 0.5 : -tipW + 0.2, side > 0 ? tipW - 0.2 : -tipW + 0.5,
        lampZ, lampZ + lampH, [0, 1, 0], e.front || !city ? 0 : PART.brake);
    }
    if (city) {
      // a tram's blinkers at the corners, outside the lamps
      if (!bus) for (const side of [-1, 1]) {
        box(geos, AMBER, x, x + s * 0.03, side > 0 ? tipW - 0.17 : -tipW + 0.03, side > 0 ? tipW - 0.03 : -tipW + 0.17,
          lampZ + lampH - 0.14, lampZ + lampH, [0, 0, 0], side > 0 ? PART.blinkLeft : PART.blinkRight);
      }
      // a dark band round the lamps (the Tramlink), a bus's bumper
      if (model.lampBand) box(geos, DARK, x, x + s * 0.015, -tipW + 0.01, tipW - 0.01, lampZ - 0.08, lampZ + 0.26);
      if (model.bumper) plate(geos, DARK, face, 0.03, [[-w, 0.32], [w, 0.32], [w, 0.57], [-w, 0.57]]);
      // the destination's display over the windscreen, or at the top of a bus's back; its text
      // left to right seen from outside (+y on the front, -y on the back), no wider than its text
      const edge = !bus ? top : e.tail ? bands[0][1] : screenTop;
      const z0 = e.tail ? edge - 0.34 : litScreenTop + 0.04, z1 = edge - (e.tail ? 0.06 : 0.03);
      if (bus && e.tail) {
        // the line's number alone
        const Y = (z1 - z0) * SIGN_ASPECT * SIGN_NUMBER / 2;
        display(geos, model.led, [[x - 0.02, Y, z0], [x - 0.02, -Y, z0], [x - 0.02, -Y, z1], [x - 0.02, Y, z1]], 0, SIGN_NUMBER);
        continue;
      }
      const Y = Math.min(tipW - 0.1, (z1 - z0) * SIGN_ASPECT / 2);
      // on a bowed front in pieces, as it bends, and clear of where the windscreen bends between its foot and its top
      const clear = bus ? Math.max(0, ...n.lean.filter(([z]) => z > z0 && z < z1).map(([z, b]) => back(z0) + (back(z1) - back(z0)) * (z - z0) / (z1 - z0) - b)) : 0;
      const cuts = bus ? bends(w, Y) : [-Y, Y];
      for (let i = 0; i + 1 < cuts.length; i++) {
        const [a, b] = [cuts[i], cuts[i + 1]].map((y) => ({ y: s * y, u: (y + Y) / (2 * Y), out: bus ? 0.04 + clear - n.bow * bowAt(Math.abs(y) / w) : 0.02 }));
        display(geos, model.led, [[tip(z0, a.out), a.y, z0], [tip(z0, b.out), b.y, z0], [tip(z1, b.out), b.y, z1], [tip(z1, a.out), a.y, z1]], a.u, b.u);
      }
    } else if (e.front) {
      // the Swiss third headlight, at the top of a train's windscreen
      const zs = Math.min(litScreenTop + 0.06, top - 0.24);
      box(geos, HEAD, tip(zs + 0.14), tip(zs + 0.14, 0.03), -0.14, 0.14, zs, zs + 0.16, [0, 1, 0]);
    }
  }
  if (city && (fronts.length || bus)) {
    // a display on each side of a cab's body (a bus's on the right only, on each body with room), at the top of the window band: in the gap between
    // the open doors nearest the cab end that is long enough for it, else narrower in the longest
    const zt = bands[0][1] - 0.03, zb = zt - 0.27;
    const stops = [x0 + 0.1, ...at.flatMap((d) => [d - LEAF - SLIDE, d + LEAF + SLIDE]), x1 - 0.1];
    const gaps = [];
    for (let i = 0; i + 1 < stops.length; i += 2) if (stops[i + 1] - stops[i] >= 1) gaps.push([stops[i], stops[i + 1]]);
    const s = fronts[0]?.[1] ?? 1, full = (zt - zb) * SIGN_ASPECT + 0.1;
    const roomy = gaps.filter(([a, b]) => b - a >= full);
    const gap = roomy.length ? roomy.at(s > 0 ? -1 : 0) : gaps.sort(([a, b], [c, d]) => (d - c) - (b - a))[0];
    if (gap) {
      const L = Math.min(full, gap[1] - gap[0]) - 0.1, xc = s > 0 ? gap[1] - L / 2 - 0.05 : gap[0] + L / 2 + 0.05;
      for (const side of bus ? [-1] : [-1, 1]) {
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
    if (!bus) {
      box(geos, DARK, x, x + sign * model.gap / 2, -w + 0.12, w - 0.12, f + 0.1, top - 0.05);
      continue;
    }
    // a bus's are light grey and nearly as wide and high as its body, in folds
    const folds = 5, step = model.gap / 2 / folds;
    for (let i = 0; i < folds; i++) {
      const a = x + sign * i * step, inset = i % 2 ? 0.07 : 0.03;
      // under the roof's round edges
      const W = w - inset, T = h - inset, ring = (at) => [[-W, f + 0.05], [W, f + 0.05], [W, T - r], [W - 0.3 * r, T - 0.3 * r], [W - r, T], [r - W, T], [0.3 * r - W, T - 0.3 * r], [-W, T - r]].map(([y, z]) => [at, y, z]);
      const color = i % 2 ? FOLD : BELLOWS;
      loft(geos, [ring(a), ring(a + sign * step)], { side: color, capA: color, capB: color });
      moving(geos.at(-1), (at) => [PART.fold, Math.abs(at - x) / (model.gap / 2), model.gap / 2]);
    }
  }
  // a bus's amber lamps along both sides, but not on its doors: they glow a little, and flash with the blinkers
  for (const [lx, lz] of lamps) for (const side of [-1, 1]) {
    if (side < 0 && at.some((d) => Math.abs(d - lx) < LEAF + 0.07)) continue;
    const ring = (y) => [[lx - 0.06, y, lz], [lx + 0.06, y, lz], [lx + 0.06, y, lz + 0.06], [lx - 0.06, y, lz + 0.06]];
    loft(geos, [ring(0), ring(side * (w + 0.015))], { capB: AMBER, capLit: [0, 0.3, 0], part: side > 0 ? PART.blinkLeft : PART.blinkRight });
  }
  // under a tram or train, its running gear behind a skirt set in a little; a bus's wheels
  if (!axles.length) box(geos, DARK, -half + 0.3, half - 0.3, -w + 0.12, w - 0.12, Math.max(0.05, f - 0.25), f);
  for (const a of axles) {
    const first = geos.length;
    const x = a, R = 0.52, rim = (y) => round(x, R, R, 18).map(([a, b]) => [a, y, b]);
    for (const side of [-1, 1]) loft(geos, [rim(side * (w - 0.05)), rim(side * (w - 0.35))], { side: TYRE, capA: TYRE });
    for (const side of [-1, 1]) loft(geos, [0, w - 0.035].map((y) => round(x, R, 0.27).map(([a, b]) => [a, side * y, b])), { capB: HUB });
    if (fronts.length && a === Math.max(...axles)) for (const g of geos.slice(first)) moving(g, () => [PART.steer, (a + 8) / 16, 0]);
  }
  // a bus's mirrors, on arms from the front's top corners forward and down
  if (bus && fronts.some(([end]) => end === 'front')) {
    for (const side of [-1, 1]) {
      // newer ones have small ones, or cameras, beside the windscreen's top
      if (model.smallMirrors) {
        box(geos, model.face === 'hess-2' ? l.body : DARK, half - n.bow - back(screenTop) - 0.05, half - n.bow - back(screenTop) + 0.2, side * (w - 0.05), side * (w + 0.18), screenTop - 0.2, screenTop - 0.05);
        continue;
      }
      // hanging just in front of the windscreen, on an arm from its top corner
      const at = half - back(2.3) + 0.2;
      bar(geos, DARK, [half - n.bow - back(screenTop), side * (w - 0.06), screenTop - 0.05], [at, side * (w + 0.1), 2.52], 0.06);
      box(geos, DARK, at - 0.06, at + 0.06, side * (w + 0.01), side * (w + 0.23), 2.0, 2.55);
    }
  }
  // equipment on the roof of the middle of a tram or bus, the pantograph's base on a train
  const roof = h + 0.3;
  if (bus) {
    // on a bus towards its back, but where the poles are
    if (!model.bareRoof && body.gear !== 'poles') box(geos, l.roof, 0.3 - half, Math.min(4 - half, half - 0.3), -w + 0.5, w - 0.5, h - 0.02, h + 0.25);
  } else if (body.deck !== 0 && !model.bareRoof) box(geos, l.roof, -Math.min(half, 2) + 0.2, Math.min(half, 2) - 0.2, -w + 0.4, w - 0.4, h - 0.02, roof);
  // a tram's pantograph, raised (its head at about 5.5 m, the contact wire's usual height); a
  // trolleybus's two poles back up to the two wires 0.6 m apart
  if (body.gear === 'pantograph') {
    box(geos, POLE, -0.5, 0.5, -0.45, 0.45, roof, roof + 0.1);
    for (const y of [-0.2, 0.2]) bar(geos, POLE, [0.55, y, roof + 0.08], [-0.55, 0, roof + 0.85], 0.06);
    bar(geos, POLE, [-0.55, 0, roof + 0.85], [0.45, 0, 5.45], 0.05);
    box(geos, POLE, 0.38, 0.52, -0.85, 0.85, 5.45, 5.52);
  } else if (body.gear === 'poles') {
    const x = half - 0.5;
    box(geos, POLE, x - 0.4, x + 0.4, -0.55, 0.55, h - 0.02, h + 0.2);
    for (const y of [-0.3, 0.3]) bar(geos, POLE, [x, y, h + 0.18], [x - 5.6, y, 5.6], 0.07);
  }
  if (model.level) levelled(geos, model, body.length);
  const g = merged(geos);
  if (bus) soften(g);
  return g;
}

// 'model livery units' → { mode, length, gap, lampZ, bodies: [{ id, length, front, axles }] }: the bodies of every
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
      const lamps = [...(here(model.sideLamps) ?? []).map((x) => [x, 0.44]), ...(here(model.repeaters) ?? []).map((x) => [x, 1.0])];
      const key = `${model.shape ?? name}/${livery}/${JSON.stringify(b)}/${axles}/${doorsAt}`;
      const id = addGeometry(key, () => bodyGeometry(model, b, livery, axles, doorsAt, lamps));
      bodies.push({ id, length: b.length, front: at, axles: model.axles?.filter((a) => a > front && a < front + b.length) });
      const step = b.length + (i < model.bodies.length - 1 ? model.gap : 0);
      at += step;
      front += step;
    });
    at += COUPLER;
  }
  return { mode: model.mode, gap: model.gap ?? 0, runLights: !!model.runLights, opens: model.opens, steam: model.steam, geared: !!model.geared, length: at - COUPLER, lampZ: Math.max(model.floor + 0.3, 0.55) + 0.09, bodies };
}
