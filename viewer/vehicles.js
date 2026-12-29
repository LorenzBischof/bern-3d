// The trams, buses and trains of the city (transit.js), each built from the sizes its maker or
// operator publishes: the length over couplers, width and height, and the car bodies or modules
// with their lengths. Here are the buses, the funiculars and the park railway; the trams and trains are in railcars.js.
// Seen from the street and from above, so a bus's body is a few solids: layers in the livery and of windows, a roof
// rounded at its edges, a bowed front with its windscreen, lamps, wheels in their arches and the
// bellows between bodies, glass doors that open, blinkers, displays with the line and destination, trolley poles and mirrors.
//
// A model is a list of bodies, front first, each { length, cab: front|rear|both|null },
// with the gap between two bodies (the bellows) taken out of the bodies' own lengths. In the
// geometry x runs forward from the body's middle, y to the left, z up from the top of the rail or
// the road. Besides its colour each vertex has `lit`: (1, 0, 0) on a bus's side windows, which the
// shader in transit.js divides into panes and lights at night, (0, 1, 0) on lamps, which glow in
// their colour, and (0, 0, 1) on windscreens, rear windows, a tram's or train's windows, door glass and the inside behind the
// doors, lit warmly at night. And `part`: what the shader moves or shows there by the vehicle's
// state (PART), and on a display where its text goes (y, z: 0 to 1 across and up).
import * as THREE from 'three';
import { RAIL_MODELS, coarseRailGeometry, railGeometry } from './railcars.js';
import { AMBER, BELLOWS, DARK, DRL, FOLD, FRAME, GLASS, HEAD, HUB, INSIDE, LEAF, LED, LED_AMBER, LED_WHITE, PART, POLE, SIGN_ASPECT, SIGN_NUMBER, SLIDE,
  STRIP, TAIL, TYRE, bar, box, clip, disc, display, indexed, loft, lookup, merged, moving, rect, round, soften, tube } from './solids.js';

export { LEAF, PART, SIGN_ASPECT, SIGN_NUMBER };

// sRGB
const LIVERY = {
  bernmobil: { body: '#c3122c', lower: '#c3122c', door: '#7c8185', roof: '#b9bcbf' },
  postauto: { body: '#f6c400', lower: '#f6c400', door: '#30343a', roof: '#d8d8d4' },
  rbs: { body: '#e6e7e4', lower: '#e86a10', door: '#e86a10', roof: '#a9acae' },
  white: { body: '#e8e8e4', lower: '#e8e8e4', door: '#40454a', roof: '#b0b2b2' },
  park: { body: '#1d1f21', lower: '#1d1f21', door: '#1d1f21', roof: '#1d1f21' },
  gurtenbahn: { body: '#eceeee', lower: '#b9bfc3', door: '#3a3f45', roof: '#40474e' },
};

// A steam locomotive's driving gear (transit.js turns it): its wheels' radius and the cranks', and how high the axles are
export const GEAR = { wheel: 0.145, crank: 0.055 };

// Each model: `geared`, a steam locomotive's wheels turn; `steam`, if it has a chimney, is that one's place, m behind the train's front and over the rails'
// line, with its cylinders' cocks (`side` m from the middle). mode (tram, bus or rail), width, height (to the roof, without pantograph), floor (the
// body's underside above the rail or road), gap (between bodies), roof (a bus's: the radius of its edges),
// nose (a bus's front, see below), axles and doorsAt (a bus's, m from its front), `led` (its displays' text colour) and the bodies; a
// body `gear` on its roof (poles) and `tail` (its back: rear window,
// lamps, no bellows). A bus also has `band` (its side windows, from and to, m above the road), `screenTop` (its
// windscreen's top, the display just under it), `foot` (where that begins, if below the side windows), `pillar` (the corner beside it in
// the body's colour, not glass), `face` (what its front has, see busLamps), `plates` (whether it has number
// plates: the older trolleybuses have none), `sideLamps`
// (the amber lamps low along its sides, m from its front, which flash with the blinkers) and `repeaters` (the
// blinkers higher up), and `frontLeaf` if its front door is a single leaf, half its width. Units of a train are coupled with COUPLER between them. The roofs' edges and
// the noses are shapes from photos, within the published length and width, not measured.
const COUPLER = 0.6;
// A bus's front is bowed, at the corners `bow` m behind its middle, and `lean` is its outline from the side: [height,
// how far back from its foremost point], straight between them and upright below the first
const bowed = (bow, lean) => ({ length: bow + lean.at(-1)[1] + 0.05, bow, lean });
const UPRIGHT = Math.tan(16.7 * Math.PI / 180);
const HILL_CAR = { mode: 'rail', width: 2.46, height: 3.3, floor: 0.45, runLights: true, bodies: [{ length: 13.2, hill: true }] };
const PARK = { mode: 'rail', shape: 'park', width: 0.62, height: 1, floor: 0.16, gap: 0.14 };
const PARK_CARS = { green: '#3f7a35', blue: '#1f86b8', yellow: '#e0c81e', red: '#c02a24', pink: '#c72d72' };
const cars = (...colours) => colours.map((c) => ({ length: 1.7, open: 'car', colour: PARK_CARS[c] }));
const LEVEL_CAR = { mode: 'rail', width: 1.8, height: 2.75, floor: 0.35, section: [[0, 0.35], [0, 2.6], [0.05, 2.7], [0.15, 2.75]],
  rows: [[2.6, '#c4231d'], [2.75, '#b4b7b9']], roof: '#b4b7b9', windows: [{ z: [1.2, 2.4], pane: 1.1, post: 0.16, band: null, near: 0.1, cab: 0.35 }],
  door: { z: [0.4, 2.5], colour: '#a81c17', glass: [[1.2, 2.35]] },
  nose: { bow: 0.05, plan: [[0, 0], [1, 1]], lean: [[0.35, 0], [1.2, 0], [2.75, 0.05]], rows: [[2.6, '#c4231d'], [2.75, '#b4b7b9']], sides: [],
    face: [{ p: [[0, 1.2], [0.82, 1.2], [0.82, 2.45], [0, 2.45]], c: GLASS, lit: [0, 0, 1] }, { lamp: [0.5, 0.74, 0.09] }, { p: [[0, 2.5], [0.12, 2.5], [0.12, 2.58], [0, 2.58]], c: HEAD, lit: [0, 1, 0], front: true }] },
  bodies: [{ length: 4.2, cab: 'both', doors: [[0, 1.3, 0]] }] };
// what the buses of a maker share (see MODELS); `painted`: the roof in the body's colour, as the aerial photos show them
const BUS = { mode: 'bus', width: 2.55, floor: 0.32, roof: 0.25, nose: bowed(0.24, [[1.0, 0], [2.82, 0.3], [3.1, 0.5]]), pillar: true, frontLeaf: 0.6, plates: true };
const HESS = { ...BUS, height: 3.2, nose: bowed(0.36, [[0.9, 0], [2.54, 0.5], [2.79, 0.63], [2.95, 0.76], [3.2, 1.3]]), foot: 0.97, pillar: false, frontLeaf: 0.48, plates: false, band: [1.1, 2.36], screenTop: 2.72, face: 'hess', painted: true, led: LED_AMBER };
const HESS_FRONT = { length: 9.64, cab: 'front' }, HESS_REAR = { length: 7.48, tail: true };
const HESS_19 = { gap: 1.62, axles: [2.791, 8.636, 15.331], doorsAt: [1.34, 5.54, 12.98, 16.9],
  sideLamps: [2.12, 4.42, 6.96, 9.46, 11.85, 14.4, 16.02, 18.1], repeaters: [2.12, 11.55] };
const LIGHTRAM = { gap: 1.62, axles: [2.791, 8.636, 15.334, 22.044], doorsAt: [1.38, 5.56, 12.24, 20.41, 23.65],
  sideLamps: [2.12, 4.4, 7.0, 9.45, 11.45, 14.4, 16.85, 18.9, 21.25, 22.82, 24.45], repeaters: [2.12, 11.45, 19.05], bodies: [
    HESS_FRONT, { length: 5.79 }, { length: 6.05, tail: true, gear: 'poles' }] };
const IRIZAR = { ...BUS, height: 3.3, nose: bowed(0.32, [[1.3, 0], [2.56, 0.1], [2.86, 0.14], [3.05, 0.22], [3.3, 0.6]]), foot: 1.2, frontLeaf: 0.48, band: [1.31, 2.8], screenTop: 2.8, face: 'strip', bareRoof: true, painted: true,
  smallMirrors: true, led: LED_WHITE };
const VOLVO = { ...BUS, height: 3.25, nose: bowed(0.3, [[0.65, 0], [2.67, 0.11], [2.83, 0.22], [3.0, 0.4], [3.25, 0.95]]), foot: 1.2, band: [1.33, 2.6], screenTop: 2.77, face: 'volvo', bumper: true, painted: true, bareRoof: true, smallMirrors: true, led: LED_WHITE };
export const MODELS = {
  ...RAIL_MODELS,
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
      { length: 9.74, cab: 'front' }, { length: 7.37, tail: true }] },
  'irizar-12': { ...IRIZAR, axles: [2.805, 8.76], doorsAt: [1.05, 5.61, 10.27],
    sideLamps: [3.6, 4.8, 6.55, 8.08, 9.45, 11.3], repeaters: [2.05], bodies: [{ length: 12.16, cab: 'front', tail: true }] },
  // Volvo 7900 Hybrid: 18.74 m of 2022 (211-239), which stands for the series of 2016 (871-891, amber displays) too,
  // and 12.13 m (181-187; its display a guess, by the year)
  'volvo-18': { ...VOLVO, gap: 1.61, axles: [2.704, 8.649, 15.254], doorsAt: [1.11, 7.03, 12.92, 16.8],
    sideLamps: [1.9, 4.49, 7.45, 9.65, 11.61, 13.9, 16.0, 18.4], repeaters: [1.9], bodies: [
      { length: 9.71, cab: 'front' }, { length: 7.42, tail: true }] },
  'volvo-12': { ...VOLVO, axles: [2.704, 8.649], doorsAt: [1.11, 5.44, 10.2],
    sideLamps: [1.9, 4.49, 6.4, 7.8, 9.4, 11.9], repeaters: [1.9], bodies: [{ length: 12.13, cab: 'front', tail: true }] },
  // Mercedes-Benz Citaro K: 10.63 m (431-437, 441-448)
  'citaro-k': { ...BUS, height: 3.1, band: [1.15, 2.73], screenTop: 2.82, face: 'block', bumper: true, painted: true, led: LED_AMBER,
    frontLeaf: 0.46, axles: [2.805, 7.203], doorsAt: [1.0, 5.58, 8.8], sideLamps: [2.1, 4.65, 6.5, 7.9, 10.0], repeaters: [2.05],
    bodies: [{ length: 10.63, cab: 'front', tail: true }] },
  // Mercedes-Benz Citaro G: 18.135 m, by BERNMOBIL's sheet for its own of 2009; PostAuto's and RBS's are taken as the same
  'citaro-g': { ...BUS, height: 3.1, band: [1.25, 2.73], screenTop: 2.82, face: 'block', bumper: true, led: LED,
    gap: 1.59, axles: [2.7, 8.62, 14.65], doorsAt: [1.1, 7.0, 13.0, 16.3],
    sideLamps: [2.0, 5.0, 7.9, 9.4, 11.5, 13.95, 15.4, 17.8], repeaters: [2.0], bodies: [
      { length: 9.66, cab: 'front' }, { length: 6.885, tail: true }] },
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
};

// A bus's front in plan: how far its corners go back at these shares of its half width, as shares of its bow
const BOW = [[0, 0], [0.3, 0.02], [0.6, 0.12], [0.82, 0.31], [0.95, 0.57], [1, 1]];
const TAIL_BOW = 0.16;   // m, of a bus's back
const bowAt = (share) => lookup(BOW, share);
// where such a front `w` to each side bends, across it, up to `most` from its middle and there
const bends = (w, most = w) => {
  const ys = BOW.slice(1).map(([y]) => y * w).filter((y) => y < most - 1e-6);
  return [-most, ...ys.map((y) => -y).reverse(), ...ys, most];
};
// A flat shape (convex, corners [y, z]) on a bus's front or back, `out` m in front of it: `end` is { s: which way it
// faces along x, x: its middle, w: half its width, bow, recede(z) }, and the shape is cut where the front bends
function plate(geos, color, { s, x, w, bow, recede }, out, corners, lit = [0, 0, 0], part = 0) {
  const cuts = bow ? bends(w) : [-w, w];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const piece = clip(corners, 0, cuts[i], cuts[i + 1]);
    if (piece.length < 3 || Math.max(...piece.map(([y]) => y)) - Math.min(...piece.map(([y]) => y)) < 1e-4) continue;
    const ring = (d) => piece.map(([y, z]) => [x + s * (d - bow * bowAt(Math.abs(y) / w) - recede(z)), y, z]);
    loft(geos, [ring(-0.1), ring(out)], { capB: color, capLit: lit, part });
  }
}
// a cabin turned level (`angle` about y, on a track that climbs or falls) and lifted clear of the wedge
// between it and the track, which this adds
const WEDGE = '#8b9194';
function levelled(geos, model, length) {
  const angle = model.level, half = length / 2, w = model.width / 2 - 0.02, lift = half * Math.abs(Math.sin(angle));
  const m = new THREE.Matrix4().makeRotationY(angle).setPosition(0, 0, lift);
  // its shading's normals too, which applyMatrix4 doesn't know
  const n = new THREE.Vector3();
  for (const { attributes: { soft } } of geos.map((g) => g.applyMatrix4(m))) {
    for (let i = 0; i < soft.count; i++) { n.fromBufferAttribute(soft, i).transformDirection(m); soft.setXYZ(i, n.x, n.y, n.z); }
  }
  const under = (x) => new THREE.Vector3(x, 0, model.floor + 0.02).applyMatrix4(m), rear = under(-half), front = under(half);
  loft(geos, [rect(rear.x, -w, w, 0.15, rear.z), rect(front.x, -w, w, 0.15, front.z)], { side: WEDGE, capA: WEDGE, capB: WEDGE });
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

// A tram's or train's car (railcars.js), or the short funicular's, turned level on its track
function railCar(model, body) {
  const g = railGeometry(model, body);
  if (!model.level) return g;
  const geos = [g];
  levelled(geos, model, body.length);
  return merged(geos);
}

// One body as a geometry, its length along x. `axles` are those under this body, and `doorsAt` its
// doors if the model places them, both as x; `lamps` its amber lamps along the sides, as [x, z].
function bodyGeometry(model, body, liveryName, axles, doorsAt, lamps) {
  if (body.open) return openGeometry(model, body);
  if (body.hill) return hillGeometry(model, body, liveryName);
  if (model.section || body.kind) return railCar(model, body);
  const l = LIVERY[liveryName], geos = [];
  const w = model.width / 2, h = model.height, f = model.floor, half = body.length / 2;
  const r = model.roof, top = h - r, n = model.nose;
  // the layers from the floor up: [bottom, top, colour, windows]; the windscreen from its foot up
  const [b0, b1] = model.band, foot = model.foot ?? b0, screenTop = model.screenTop;
  // the lit windscreen stops below the dark header with the destination's display
  const litScreenTop = screenTop - 0.43;
  // the windows reach up beside the display, whose own part of the windscreen isn't lit
  const layers = [[f, b0, l.lower, false], ...(litScreenTop < b1 ? [[b0, litScreenTop, FRAME, true], [litScreenTop, b1, FRAME, true]] : [[b0, b1, FRAME, true]])];
  let z = b1;
  // between the windows and the roof, the body's colour, split where the windscreen ends
  for (const at of [screenTop, top]) if (at > z + 0.01) { layers.push([z, at, l.body, false]); z = at; }
  const cab = body.cab === 'front';
  // how far the front leans back at height z, at the nose's tip
  const back = (z) => lookup(n.lean, z);
  // the front bends between its layers, and its windscreen begins at one
  const cut = cab ? [...n.lean.map(([at]) => at), foot] : [];
  for (const at of cut) {
    const i = layers.findIndex(([z0, z1]) => z0 < at - 0.01 && z1 > at + 0.01);
    if (i >= 0) layers.splice(i, 1, [layers[i][0], at, ...layers[i].slice(2)], [at, ...layers[i].slice(1)]);
  }
  const x0 = body.tail ? TAIL_BOW - half : -half, x1 = cab ? half - n.length : half;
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
    if (z0 < HUB_Z + ARCH && s !== solids.at(-1)) {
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
    // its front: the side on to the corner, then round the bow, all of that the windscreen above the foot
    if (cab) {
      const at = ([share, d]) => section(s.profile, half - n.bow * d, w * share, back), corner = BOW.length - 1;
      loft(geos, [section(s.profile, half - n.length, w), at(BOW[corner])], { side: s.color, sideLit });
      const skin = s.screen ? GLASS : s.color, skinLit = s.litScreen ? [0, 0, 1] : [0, 0, 0];
      for (let i = corner; i > 1; i--) loft(geos, [at(BOW[i]), at(BOW[i - 1])], { ...(i === corner && model.pillar ? { side: s.windows ? l.body : s.color } : { side: skin, sideLit: skinLit }), ...(i === 2 && { capB: skin, capLit: skinLit }) });
    }
  }
  // The doors, on the right (-y), from the floor to above the window band: glass in a frame, two leaves, which open at a
  // stop, out and apart (PART.slideFore, slideAft), over the dark of the inside, each as far as there is room: up to
  // SLIDE, and not past the body's end or into the next door's leaf.
  const doorTop = Math.min(f + 2.15, top - 0.1), doorFoot = f + 0.05;
  const at = [...doorsAt].sort((p, q) => p - q);
  at.forEach((x, i) => {
    // the first door is in the nose: as far as that goes at the door's top, where it leans back
    const end = cab ? half - n.bow - back(doorTop) : x1;
    const fore = Math.min(SLIDE, (i + 1 < at.length ? (at[i + 1] - x) / 2 : end - 0.05 - x) - LEAF);
    const aft = Math.min(SLIDE, (i > 0 ? (x - at[i - 1]) / 2 : x - x0 - 0.05) - LEAF);
    // a single leaf slides back
    const single = cab && i === at.length - 1 && model.frontLeaf, reach = single || LEAF;
    const leaves = single ? [[x - reach, x + reach, PART.slideAft, SLIDE]] : [[x - LEAF, x, PART.slideAft, aft], [x, x + LEAF, PART.slideFore, fore]];
    box(geos, INSIDE, x - reach + 0.01, x + reach - 0.01, -w - 0.006, -w - 0.002, doorFoot, doorTop, [0, 0, 1]);
    for (const [xa, xb, kind, room] of leaves) {
      const p = [kind, Math.max(0, room) / LEAF, 0], frame = single ? DARK : l.door;    // the first door is dark
      box(geos, frame, xa, xb, -w - 0.03, -w + 0.03, doorFoot, doorTop, [0, 0, 0], p);
      box(geos, GLASS, xa + 0.07, xb - 0.07, -w - 0.03, -w - 0.045, doorFoot + 0.3, doorTop - 0.1, [0, 0, 1], p);
    }
  });
  // the ends: a cab's front, leaning back, or a flat back
  const ends = cab ? [{ s: 1, front: true, recede: back }] : [];
  if (body.tail) ends.push({ s: -1, front: false, recede: () => 0 });
  for (const e of ends) {
    const { s } = e, x = s * half;
    // at the tip, at height z, moved out by `out`
    const tip = (z, out = 0) => s * (half - e.recede(z) + out);
    const face = { s, x, w, bow: e.front ? n.bow : TAIL_BOW, recede: e.recede };
    busLamps(geos, model, face, e.front, l.body);
    if (model.bumper) plate(geos, DARK, face, 0.03, [[-w, 0.32], [w, 0.32], [w, 0.57], [-w, 0.57]]);
    // the destination's display over the windscreen, or the line's number alone at the top of the back; the text
    // left to right seen from outside (+y on the front, -y on the back), no wider than its text
    const edge = e.front ? screenTop : b1, z0 = e.front ? litScreenTop + 0.04 : edge - 0.34, z1 = edge - (e.front ? 0.03 : 0.06);
    if (!e.front) {
      const Y = (z1 - z0) * SIGN_ASPECT * SIGN_NUMBER / 2;
      display(geos, model.led, [[x - 0.02, Y, z0], [x - 0.02, -Y, z0], [x - 0.02, -Y, z1], [x - 0.02, Y, z1]], 0, SIGN_NUMBER);
      continue;
    }
    const Y = Math.min(w - 0.1, (z1 - z0) * SIGN_ASPECT / 2);
    // in pieces, as the front bends, and clear of where the windscreen bends between its foot and its top
    const clear = Math.max(0, ...n.lean.filter(([z]) => z > z0 && z < z1).map(([z, b]) => back(z0) + (back(z1) - back(z0)) * (z - z0) / (z1 - z0) - b));
    const cuts = bends(w, Y);
    for (let i = 0; i + 1 < cuts.length; i++) {
      const [a, b] = [cuts[i], cuts[i + 1]].map((y) => ({ y: s * y, u: (y + Y) / (2 * Y), out: 0.04 + clear - n.bow * bowAt(Math.abs(y) / w) }));
      display(geos, model.led, [[tip(z0, a.out), a.y, z0], [tip(z0, b.out), b.y, z0], [tip(z1, b.out), b.y, z1], [tip(z1, a.out), a.y, z1]], a.u, b.u);
    }
  }
  // a display on the right of each body with room, at the top of the window band: in the gap between the open doors
  // nearest the front that is long enough for it, else narrower in the longest
  const zt = b1 - 0.03, zb = zt - 0.27;
  const stops = [x0 + 0.1, ...at.flatMap((d) => [d - LEAF - SLIDE, d + LEAF + SLIDE]), x1 - 0.1];
  const gaps = [];
  for (let i = 0; i + 1 < stops.length; i += 2) if (stops[i + 1] - stops[i] >= 1) gaps.push([stops[i], stops[i + 1]]);
  const full = (zt - zb) * SIGN_ASPECT + 0.1;
  const gap = gaps.filter(([a, b]) => b - a >= full).at(-1) ?? gaps.sort(([a, b], [c, d]) => (d - c) - (b - a))[0];
  if (gap) {
    const L = Math.min(full, gap[1] - gap[0]) - 0.1, a = gap[1] - 0.05 - L, b = gap[1] - 0.05, y = -w - 0.02;
    display(geos, model.led, [[a, y, zb], [b, y, zb], [b, y, zt], [a, y, zt]]);
  }
  // the bellows to the next body, half its gap from each side
  for (const sign of [1, -1]) {
    if (sign > 0 ? cab : body.tail) continue;
    const x = sign * half;
    // light grey and nearly as wide and high as its body, in folds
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
  // the wheels
  for (const a of axles) {
    const first = geos.length;
    const x = a, R = 0.52, rim = (y) => round(x, R, R, 18).map(([a, b]) => [a, y, b]);
    for (const side of [-1, 1]) loft(geos, [rim(side * (w - 0.05)), rim(side * (w - 0.35))], { side: TYRE, capA: TYRE });
    for (const side of [-1, 1]) loft(geos, [0, w - 0.035].map((y) => round(x, R, 0.27).map(([a, b]) => [a, side * y, b])), { capB: HUB });
    if (cab && a === Math.max(...axles)) for (const g of geos.slice(first)) moving(g, () => [PART.steer, (a + 8) / 16, 0]);
  }
  // a bus's mirrors, on arms from the front's top corners forward and down
  if (cab) {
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
  // equipment on the roof towards the back, but where the poles are: a trolleybus's two back up to the two wires 0.6 m apart
  if (!model.bareRoof && body.gear !== 'poles') box(geos, l.roof, 0.3 - half, Math.min(4 - half, half - 0.3), -w + 0.5, w - 0.5, h - 0.02, h + 0.25);
  if (body.gear === 'poles') {
    const x = half - 0.5;
    box(geos, POLE, x - 0.4, x + 0.4, -0.55, 0.55, h - 0.02, h + 0.2);
    for (const y of [-0.3, 0.3]) bar(geos, POLE, [x, y, h + 0.18], [x - 5.6, y, 5.6], 0.07);
  }
  const g = merged(geos);
  soften(g);
  return g;
}

// A coarse body for when the vehicle is far off (transit.js): plain stacked boxes for the livery,
// windows (lit at night), roof, flat bellows and end lamps, with no curved noses, wheels, arches,
// doors, mirrors, displays or roof gear.
function coarseBodyGeometry(model, body, liveryName) {
  if (model.rows || body.kind) {
    const g = coarseRailGeometry(model, body);
    if (model.level) {
      const geos = [g];
      levelled(geos, model, body.length);
      return merged(geos);
    }
    return g;
  }
  const geos = [], l = LIVERY[body.livery ?? liveryName];
  if (body.open) {
    const half = body.length / 2 - model.gap / 2, f = model.floor, w = model.width / 2, kind = body.open;
    const colour = kind === 'molly' || kind === 'tender' ? MOLLY : kind === 'wood' ? PLANKS
      : kind === 'grey' ? '#4b4d4f' : kind === 'blue' ? '#23457f' : body.colour;
    box(geos, colour, -half, half, -w, w, f, kind === 'molly' ? 1.15 : kind === 'grey' || kind === 'blue' ? 0.95 : f + 0.35);
    for (const g of geos) g.translate(0, 0, PARK_RAIL);
    return merged(geos);
  }
  if (body.hill) {
    const w = model.width / 2, f = model.floor, sill = f + 0.85, head = 2.72, tube = 3.1;
    const half = (body.length - Math.abs(model.lean) * (model.height - f)) / 2;
    box(geos, l.lower, -half, half, -w + 0.05, w - 0.05, f, sill);
    box(geos, GLASS, -half, half, -w + 0.05, w - 0.05, sill, head, [0, 0, 1]);
    box(geos, l.body, -half, half, -w, w, head, tube);
    const m = new THREE.Matrix4().set(1, 0, model.lean, -model.lean * (model.height + f) / 2, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
    for (const g of geos) g.applyMatrix4(m);
    return merged(geos);
  }
  const w = (body.width ?? model.width) / 2, h = body.height ?? model.height, f = model.floor, half = body.length / 2;
  const r = model.roof ?? 0.25, top = h - r, band = FRAME;
  const [b0, b1] = model.band ?? [f + 0.85, f + 2.05];
  const cabFront = body.cab === 'front' || body.cab === 'both', cabRear = body.cab === 'rear' || body.cab === 'both';
  box(geos, l.lower, -half, half, -w, w, f, b0);
  loft(geos, [rect(-half, -w, w, b0, b1), rect(half, -w, w, b0, b1)], {
    side: band, sideLit: [1, 0, 0],
    capA: cabRear || body.tail ? GLASS : band, capB: cabFront ? GLASS : band,
    capLit: cabFront || cabRear || body.tail ? [0, 0, 1] : [0, 0, 0],
  });
  const roofColour = model.painted ? l.body : l.roof;
  let z = b1;
  if (z < top - 0.01 && !model.painted) {
    box(geos, l.body, -half, half, -w, w, z, top);
    z = top;
  }
  box(geos, roofColour, -half, half, -w, w, z, h);
  for (const sign of [1, -1]) {
    if ((sign > 0 ? cabFront : cabRear) || (body.tail && sign < 0)) continue;
    box(geos, BELLOWS, sign * half, sign * (half + model.gap / 2), -w + 0.1, w - 0.1, f + 0.1, top - 0.05);
  }
  const lampZ = Math.max(f + 0.3, 0.55);
  if (cabFront) box(geos, HEAD, half, half + 0.04, -w + 0.2, w - 0.2, lampZ, lampZ + 0.18, [0, 1, 0]);
  if (cabRear || body.tail) box(geos, TAIL, -half - 0.04, -half, -w + 0.2, w - 0.2, lampZ, lampZ + 0.18, [0, 1, 0]);
  return merged(geos);
}

// 'model livery units' → { mode, width, length, gap, lampZ, bodies: [{ id, coarseId, length, front, axles, pivots, unit }] }: the bodies of every
// unit, each with what `addGeometry(key, make)` gives for its geometry and the distance from the
// vehicle's front to its own; where a tram's or train's is carried (railcars.js), if it is. Bodies alike have the same key.
export function vehicle(type, addGeometry) {
  const [name, livery, units] = type.split(' ');
  const model = MODELS[name];
  if (!model || !(LIVERY[livery] || model.mode === 'rail')) throw new Error(`unknown vehicle ${type}`);
  const bodies = [];
  let at = 0;
  for (let u = 0; u < Number(units); u++) {
    let front = 0;
    model.bodies.forEach((b, i) => {
      const here = (list) => list?.filter((a) => a > front && a < front + b.length).map((a) => b.length / 2 - (a - front));
      const axles = here(model.axles) ?? [], doorsAt = here(model.doorsAt);
      const lamps = [...(here(model.sideLamps) ?? []).map((x) => [x, 0.44]), ...(here(model.repeaters) ?? []).map((x) => [x, 1.0])];
      const key = `${model.shape ?? name}/${livery}/${JSON.stringify(b)}/${axles}/${doorsAt}`;
      const id = addGeometry(key, () => indexed(bodyGeometry(model, b, livery, axles, doorsAt, lamps)));
      const coarseKey = `coarse/${model.shape ?? name}/${model.rows ? '' : livery}/${b.kind ?? ''}/${b.length}/${b.cab ?? ''}/${b.tail ? 1 : 0}/${b.open ?? ''}/${b.hill ? 1 : 0}/${b.colour ?? ''}/${b.livery ?? ''}/${model.level ?? 0}`;
      const coarseId = addGeometry(coarseKey, () => indexed(coarseBodyGeometry(model, b, livery)));
      bodies.push({ id, coarseId, length: b.length, front: at, axles: model.axles?.filter((a) => a > front && a < front + b.length), pivots: b.pivots, unit: u });
      const step = b.length + (i < model.bodies.length - 1 ? model.gap : 0);
      at += step;
      front += step;
    });
    at += COUPLER;
  }
  return { mode: model.mode, width: model.width, gap: model.gap ?? 0, runLights: !!model.runLights, opens: model.opens, steam: model.steam, geared: !!model.geared, length: at - COUPLER, lampZ: Math.max(model.floor + 0.3, 0.55) + 0.09, bodies };
}
