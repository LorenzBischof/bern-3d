// The trams and trains, for vehicles.js: their models, and how one car of them is built. A car is a skin over its
// cross-section, painted in rectangles (windows, doors, bands) so that nothing lies on anything else, and closed by a
// cab's front: a surface that lies `lean` behind the foremost point by height, and `bow` more towards the sides as `plan` says.
// Windscreen, lamps and what else is painted on it follow that surface. Under it are the bogies, which carry it round a
// bend (rail-motion.js): a train's show in openings of its skirt, a tram's are behind covers. On it are the roof's equipment and the pantographs.
//
// Where the sizes are from: the trams off the makers' drawings in BERNMOBIL's type sheets (bernmobil.ch/de/fahrzeugpark/trams); BLS's
// trains off its type drawings (bls.ch, Flotte); SBB's lengths, car by car, from its rolling stock register (data.sbb.ch,
// "rollmaterial"), its trains' make-up from "jahresformation". Widths and heights are the published ones. The fronts, the
// colours and what a drawing doesn't show are from photos, not measured.
import * as THREE from 'three';
import { AMBER, BELLOWS, DARK, FOLD, FRAME, GLASS, HEAD, INSIDE, LEAF, LED_WHITE, PART, POLE, SIGN_ASPECT, SLIDE, TAIL,
  bar, box, clip, colorBytes, display, finishBytes, loft, lookup, merged, moving, rect, round, trim, tube } from './solids.js';

const UNDER = '#232527';       // what is under a floor
const LIT = [0, 0, 1], LAMP = [0, 1, 0], PLAIN = [0, 0, 0];
const PANE = '#2e3841';         // a side window's glass, a little lighter than the dark band it is in
const WIRE = 5.5;              // m over the rails, the contact wire's usual height

// Cuts a train into its cars. `joints`: m from its front to the middle of each gap between two cars; every list in `at` (doors, bogies ...)
// also in m from the front, its entries numbers or arrays beginning with one. A car gets those over it, in m from its own middle, forward positive.
// `pivots`: where a car is carried, [front, rear]: the bogies under it, or a joint with a bogie under that.
const mm = (x) => Math.round(x * 1000) / 1000;
function split(total, gap, joints, at) {
  const ends = [0, ...joints, total];
  return ends.slice(1).map((end, i) => {
    const from = ends[i] + (i ? gap / 2 : 0), to = end - (i < joints.length ? gap / 2 : 0), mid = (from + to) / 2;
    const own = Object.fromEntries(Object.entries(at).map(([name, list]) => [name, list
      .filter((e) => { const x = Array.isArray(e) ? e[0] : e; return x > ends[i] - 1e-6 && (x < end - 1e-6 || (name === 'pivots' && x < end + 1e-6)); })
      .map((e) => (Array.isArray(e) ? [mm(mid - e[0]), ...e.slice(1)] : mm(mid - e)))]));
    return { length: mm(to - from), cab: i === 0 ? 'front' : i === joints.length ? 'rear' : null, ...own };
  });
}
// a train whose every gap has a bogie under it: the bogies are the first, those and the last
const jacobs = (total, first, joints) => { const all = [first, ...joints, mm(total - first)]; return { bogies: all, pivots: all }; };
// a train of cars with two bogies each, `inset` m from the car's ends; `ends` the same for the outer end of a car with a cab
function coaches(lengths, inset, end) {
  const joints = [], bogies = [];
  let x = 0;
  lengths.forEach((l, i) => {
    bogies.push(mm(x + (i ? inset : end)), mm(x + l - (i < lengths.length - 1 ? inset : end)));
    x += l;
    if (i < lengths.length - 1) joints.push(mm(x));
  });
  return { total: mm(x), joints, bogies };
}

const RED = '#c4122b', ORANGE = '#e8481c', SILVER = '#c2c6c8', LIME = '#9ccb1b', WHITE = '#eceeee', SBB_RED = '#d5001c', COAL = '#33363a';
const PLAN = [[0, 0], [0.4, 0.06], [0.7, 0.24], [0.88, 0.5], [0.97, 0.78], [1, 1]];     // a front rounded to its corners
const lamp = (y, z, r = 0.075) => ({ lamp: [y, z, r] });
const screen = (p, lit = true) => ({ p, c: GLASS, lit: lit ? LIT : PLAIN });
const third = (z, y = 0.12) => ({ p: [[0, z - 0.05], [y, z - 0.05], [y, z + 0.05], [0, z + 0.05]], c: HEAD, lit: LAMP, front: true });

// A model's cars have (m along the car from its middle, forward positive; heights over the rails): `doors` [x, width, side]
// with side 1 left, -1 right, 0 both; `gear` [x, kind] on the roof, which is a raised pantograph 'up', 'back' (its knee forward) or a lowered one
// 'down'; `boxes` [x, length, height, half width], the roof's equipment. The model says for all of them: `section`, half the
// cross-section from the skirt up to the roof's edge, [half width less than the widest, height]; `rows`, the paint by height, [up to, colour]; `windows`, rows of
// panes { z: [from, to], pane: m, post: m between them, band: colour round them or null, end: m left free at the car's ends, near: m left free beside a door, cab: m left free behind a cab's front, between: only between the outer doors, overDoor: also one pane over each door, m long, outside: only beyond them };
// `door` { z, colour, glass: [z ranges], strip: how far up its colour goes on, surround: the colour round it, rail: whether the one it slides on shows }; `panels` behind each cab, [m behind the front, width, z from, to, 'window' or 'grille'];
// `patches`: the S-Bahn's S, `s` behind the cab or `s-inner` at the other end; `arch`, how high a train's skirt is
// cut out over the bogies; `cover`, over a tram's instead, [half its length, its top, the slot over it]; `under`, how far down the equipment under the floor reaches; `dots`, TPF's; `ribs`, a locomotive's side; a tram's `sign` on its sides, `blinkerAt`, `bellowsTop` and `bellowsColours`; `bogie` { base: wheelbase, r: wheel radius }; and `nose` { lean, bow, plan, rows, back: how far its rows go on along the sides, face, sides, sign, mirror, covered: its coupler }: `face` is painted on the front, its corners
// [y, z] for one half and mirrored; `sides` beside it, [m behind the front, z].
const TRAM = { mode: 'tram', width: 2.3, gap: 0.7, bogie: { base: 1.8, r: 0.3 }, bellowsColours: [BELLOWS, FOLD] };
const TRAMLINK = { ...TRAM, height: 3.31, floor: 0.2, led: LED_WHITE, bogie: { base: 1.76, r: 0.3 }, cover: [1.48, 0.7, 0.07],
  section: [[0.03, 0.2], [0, 0.9], [0, 2.6], [0.04, 2.9], [0.12, 3.12], [0.24, 3.26], [0.42, 3.31]],
  rows: [[1.22, RED], [2.88, FRAME], [3.31, RED]], roof: '#74787b',
  windows: [{ z: [1.26, 2.52], pane: 1.45, post: 0.1, band: FRAME, end: 0.25, near: 0.12 }],
  door: { z: [0.3, 2.56], colour: '#c9cdcf', glass: [[0.42, 1.08], [1.28, 2.42]] }, sign: [2.3, 2.52],
  blinkerAt: 1.75, bellowsTop: 3.28,
  nose: { bow: 1.35, lean: [[0.2, 0.03], [0.4, 0], [0.88, 0.03], [1.22, 0.2], [2.72, 0.8], [3.12, 0.96], [3.31, 1.12]],
    plan: [[0, 0], [0.4, 0.03], [0.64, 0.1], [0.74, 0.22], [1, 1]], rows: [[1.22, RED], [2.88, FRAME], [3.31, RED]],
    face: [
      { p: [[0, 0.86], [0.78, 0.86], [0.84, 1.24], [0, 1.24]], c: '#15171a' },
      screen([[0, 1.26], [0.84, 1.26], [0.84, 2.7], [0, 2.7]]), { p: [[0, 2.72], [0.84, 2.72], [0.84, 3.14], [0, 3.14]], c: '#121417' },
      lamp(0.7, 1.14, 0.055), lamp(0.69, 1.0, 0.045), { blink: [[0.75, 0.92], [0.78, 0.92], [0.81, 1.2], [0.78, 1.2]] },
      screen([[0.9, 1.3], [1.12, 1.3], [1.12, 2.5], [0.9, 2.5]])],
    sides: [], sign: [2.76, 3.1], mirror: 'small' } };
const LINK_JOINTS = [7.37, 14.16, 18.81, 23.69, 28.34, 35.13];
const LINK = { bogies: [5.045, 16.485, 26.015, 37.455], boxes: [[4.6, 2.2, 0.2, 0.75], [9.6, 2.4, 0.24, 0.8], [12.2, 1.6, 0.16, 0.75], [21.2, 2.6, 0.24, 0.8], [30.3, 2.4, 0.24, 0.8], [33, 1.6, 0.16, 0.75], [38, 2.2, 0.2, 0.75]] };
const LINK_DOORS = [[2.5, 0.8], [9.035, 1.36], [12.495, 1.36], [20.475, 1.36], [30.005, 1.36], [40, 0.8]], ONE_WAY_DOOR = [33.465, 1.36];
const doorsOn = (side, list) => list.map(([x, w]) => [x, w, side]);
// a module between two that stand on a bogie hangs in their joints: it has no pivots
const onBogie = (at) => at.flatMap((x) => [mm(x - 0.9), mm(x + 0.9)]);

const COMBINO = { ...TRAM, height: 3.32, floor: 0.27, cover: [1.5, 0.92, 0.025],
  section: [[0.02, 0.27], [0, 0.6], [0, 2.7], [0.05, 2.84], [0.16, 3.1], [0.34, 3.27], [0.55, 3.32]],
  rows: [[1.06, RED], [2.62, FRAME], [2.84, RED], [3.32, '#979b9e']], roof: '#84888b',
  windows: [{ z: [1.1, 2.58], pane: 1.2, post: 0.08, band: FRAME, end: 0.2, near: 0.1 }],
  door: { z: [0.32, 2.6], colour: '#3a3d40', glass: [[0.68, 2.36]] }, sign: [2.32, 2.54], blinkerAt: 2.0, bellowsTop: 3.24, bellowsColours: ['#2b2d2f', '#1b1c1e'] };
const COMBINO_1 = { ...COMBINO, led: '#a6e22b',
  nose: { bow: 0.75, plan: [[0, 0], [0.45, 0.1], [0.7, 0.26], [0.86, 0.5], [1, 1]],
    lean: [[0.27, 0.2], [0.6, 0.1], [0.68, 0], [0.8, 0], [0.86, 0.1], [1.25, 0.25], [2.76, 0.78], [3.24, 0.72], [3.32, 0.9]],
    rows: [[0.66, RED], [0.82, '#303234'], [2.84, RED], [3.32, FRAME]],
    face: [
      screen([[0, 1.3], [0.86, 1.2], [0.94, 2.0], [0.94, 2.72], [0, 2.78]]), { p: [[0, 2.8], [0.95, 2.74], [0.93, 3.28], [0, 3.28]], c: '#121417' },
      { p: [[0.5, 0.86], [0.98, 0.88], [1.0, 1.06], [0.72, 1.0]], c: '#17191b' }, lamp(0.68, 0.93, 0.05), lamp(0.83, 0.96, 0.05), { blink: [[0.92, 0.9], [0.99, 0.9], [1.0, 1.03], [0.94, 1.01]] },
      screen([[1.04, 1.25], [1.14, 1.15], [1.14, 2.55], [1.04, 2.55]], false)],
    sides: [screen([[1.55, 1.15], [2.05, 1.05], [2.05, 2.58], [1.75, 2.58]])], sign: [2.86, 3.2], mirror: 'big' } };
const COMBINO_XL = { ...COMBINO, led: '#ffe39a',
  nose: { bow: 0.8, plan: [[0, 0], [0.45, 0.08], [0.72, 0.24], [0.86, 0.46], [1, 1]],
    lean: [[0.27, 0.08], [0.5, 0], [0.8, 0.03], [1.15, 0.13], [2.72, 0.95], [3.2, 1.25], [3.32, 1.45]],
    rows: [[3.32, RED]],
    face: [
      screen([[0, 1.22], [0.72, 1.22], [0.86, 2.68], [0, 2.7]]), { p: [[0, 2.7], [0.86, 2.68], [0.92, 3.22], [0, 3.24]], c: '#121417' },
      { p: [[0.62, 0.78], [0.76, 0.78], [0.8, 1.22], [0.66, 1.22]], c: '#17191b' }, lamp(0.72, 1.08, 0.055), lamp(0.71, 0.96, 0.055), { blink: [[0.65, 0.8], [0.76, 0.8], [0.77, 0.88], [0.66, 0.88]] },
      screen([[1.0, 1.0], [1.13, 0.95], [1.13, 2.58], [1.06, 2.58]], false)],
    sides: [screen([[1.5, 1.0], [2.3, 1.06], [2.3, 2.58], [1.95, 2.58]])], sign: [2.76, 3.1], mirror: 'big' } };
// their joints, doors and bogies: the XL (651 to 671), the longer (751, 752, 760 to 765) and the short (753 to 759) of the first series
const combino = (total, joints, doors, bogies, head) => split(total, 0.7, joints, { doors: doorsOn(-1, doors), bogies, pivots: onBogie(bogies), gear: [[head, 'up']],
  boxes: joints.map((j, i) => [(j + (joints[i + 1] ?? total - 2)) / 2, (joints[i + 1] ?? total - 2) - j - 2, 0.12, 0.7]) });

const RAIL = { mode: 'rail', gap: 0.5, arch: 1.02 };
const roofed = (h, skirt, more = 0) => [[0.06 + more, skirt], [0, skirt + 0.55], [0, h * 0.62], [0.05, h * 0.78], [0.2, h * 0.9], [0.45, h * 0.97], [0.8, h]];

// Stadler's FLIRT of the BLS («MIKA») and TPF, and its double-deck KISS («MUTZ», the IR-Dosto)
const MIKA = { ...RAIL, width: 2.88, height: 4.06, floor: 0.35, gap: 0.55, section: roofed(4.06, 0.35),
  rows: [[3.3, SILVER], [3.4, LIME], [4.06, '#7d8285']], roof: '#74797c',
  windows: [{ z: [1.36, 2.7], pane: 1.2, post: 0.42, band: '#17191b', end: 0.7, near: 0, cab: 6.2 }],
  door: { z: [0.45, 2.95], colour: LIME, glass: [[1.2, 2.7]], surround: '#17191b', rail: true }, panels: [[3.95, 0.62, 2.3, 3.0, 'window']], bogie: { base: 2.7, r: 0.435 },
  nose: { bow: 1.5, plan: PLAN, lean: [[0.35, 0.5], [0.9, 0.1], [1.2, 0], [1.6, 0.12], [2.2, 0.6], [2.8, 1.25], [3.4, 2.1], [3.8, 2.9], [4.06, 3.9]],
    rows: [[0.95, '#4a4e51'], [3.3, SILVER], [3.4, LIME], [4.06, '#7d8285']],
    face: [
      { p: [[0, 1.12], [0.62, 1.12], [1.05, 1.62], [1.1, 1.95], [0, 1.85]], c: LIME },
      screen([[0, 1.95], [1.02, 2.05], [1.12, 2.5], [1.0, 3.3], [0, 3.42]]),
      { p: [[0.72, 1.12], [1.2, 1.3], [1.3, 1.72], [1.12, 1.6]], c: '#1a1c1e' }, lamp(0.93, 1.35, 0.075), lamp(1.1, 1.5, 0.06), third(3.3)],
    sides: [screen([[2.3, 2.1], [3.3, 2.1], [3.3, 2.85], [2.95, 2.85]])] } };
const MIKA_JOINTS = [21.55, 37.1, 52.45, 67.8, 83.35];
const mika = (doors) => split(104.9, 0.55, MIKA_JOINTS, { ...jacobs(104.9, 6.1, MIKA_JOINTS), doors: doors.map((x) => [x, 1.4, 0]), gear: [[50.6, 'up'], [38.8, 'down']],
  boxes: [[12, 7, 0.22, 0.8], [92.9, 7, 0.22, 0.8]] });
const FLIRT_JOINTS = [20.94, 37.04, 53.14];
const FLIRT = { ...MIKA, door: { ...MIKA.door, surround: null }, height: 3.98, section: roofed(3.98, 0.35),
  nose: { bow: 1.2, plan: PLAN, lean: [[0.35, 0.4], [0.9, 0.05], [1.3, 0], [1.9, 0.18], [2.6, 0.7], [3.3, 1.45], [3.7, 2.1], [3.98, 3.0]],
    rows: [[0.75, '#4a4e51'], [3.98, SBB_RED]],
    face: [
      screen([[0, 1.95], [1.0, 1.95], [1.14, 2.4], [1.02, 3.25], [0, 3.38]]),
      { p: [[0.66, 1.2], [1.14, 1.28], [1.2, 1.62], [0.8, 1.5]], c: '#1a1c1e' }, lamp(0.84, 1.36, 0.075), lamp(1.03, 1.43, 0.06), third(3.28)],
    sides: [screen([[1.75, 2.0], [2.8, 2.0], [2.8, 2.8], [2.3, 2.8]])] },
  bodies: split(74.08, 0.55, FLIRT_JOINTS, { ...jacobs(74.08, 5.3, FLIRT_JOINTS), doors: [10.4, 15.9, 26.3, 31.7, 42.38, 47.78, 58.18, 63.68].map((x) => [x, 1.4, 0]), gear: [[35.4, 'up']],
    boxes: [[11.5, 7, 0.22, 0.8], [62.6, 7, 0.22, 0.8]] }) };

const KISS = { ...RAIL, width: 2.8, height: 4.46, floor: 0.3, gap: 0.6, bogie: { base: 2.5, r: 0.46 }, arch: 1.02,
  section: [[0.08, 0.3], [0, 0.9], [0, 3.2], [0.05, 3.55], [0.22, 3.98], [0.42, 4.24], [0.72, 4.42], [0.95, 4.46]],
  // the lower deck's windows lie between the doors, the upper's over them, and at the ends, over the bogies, some between the two
  windows: [{ z: [1.26, 2.0], pane: 1.2, post: 0.42, band: '#17191b', between: true, near: 0.35 }, { z: [3.3, 3.94], pane: 1.2, post: 0.36, band: '#17191b', between: true, near: 0.3, overDoor: 0.68 },
    { z: [2.16, 2.9], pane: 1.2, post: 0.36, band: '#17191b', outside: true }],
  door: { z: [0.4, 2.75], colour: LIME, glass: [[1.3, 2.5]], surround: '#26292b', rail: true }, panels: [[4.5, 1.0, 1.5, 2.87, 'grille']],
  nose: { bow: 1.35, plan: PLAN, lean: [[0.3, 0.3], [0.7, 0.05], [1.2, 0], [1.8, 0.14], [2.4, 0.5], [3.2, 1.2], [3.8, 1.95], [4.24, 2.8], [4.46, 3.7]],
    face: [
      { p: [[0, 0.75], [0.6, 0.75], [0.66, 1.32], [0, 1.32]], c: '#1a1c1e' },
      { p: [[0, 1.42], [0.86, 1.42], [1.12, 1.95], [1.12, 2.12], [0, 2.02]], c: LIME },
      screen([[0, 2.05], [1.1, 2.15], [1.12, 2.6], [0.98, 3.62], [0, 3.76]]),
      { p: [[0.76, 1.32], [1.22, 1.42], [1.26, 1.72], [0.98, 1.6]], c: '#1a1c1e' }, lamp(0.94, 1.45, 0.07), lamp(1.1, 1.53, 0.06), third(3.62)],
    sides: [screen([[2.0, 2.15], [3.1, 2.15], [3.1, 2.95], [2.55, 2.95]])] } };
const MUTZ_JOINTS = [26.4, 51.3, 76.2], MUTZ_BOGIES = [5.35, 23.4, 29.2, 48.6, 54, 73.4, 79.2, 97.25];

const DOSTO_CARS = coaches([25.6, ...Array(6).fill(24.9), 25.6], 2.7, 4.2);
const IR_CARS = coaches([26.3, ...Array(4).fill(24.82), 26.3], 2.75, 5.25);
// two doors to a car, each `inset` m from its ends, further from a cab
const pairs = ({ total, joints }, inset, cab, width = 1.4) => [0, ...joints].flatMap((x, i) => {
  const to = joints[i] ?? total;
  return [[mm(x + (i ? inset : cab)), width, 0], [mm(to - (i < joints.length ? inset : cab)), width, 0]];
});

// locomotive and coaches: an Re 460, then double-deck IC2000 coaches (26.8 m) or single-deck EW IV (26.4 m), the last with a cab
const COACH = { ...RAIL, gap: 0.4, bogie: { base: 2.5, r: 0.46 }, height: 4.05, width: 2.82, floor: 0.75, arch: 1.06 };
const RE460_NOSE = { bow: 0.42, plan: PLAN, lean: [[0.55, 0.12], [0.9, 0.04], [1.5, 0], [2.25, 0.2], [3.1, 0.72], [3.6, 1.15], [3.98, 1.75]],
  rows: [[1.18, COAL], [3.2, SBB_RED], [3.98, '#8d9194']],
  face: [{ p: [[0, 2.16], [1.5, 2.16], [1.5, 3.02], [1.1, 3.16], [0, 3.18]], c: '#17191b' }, screen([[0, 2.24], [1.14, 2.24], [1.1, 2.98], [1.0, 3.08], [0, 3.1]]),
    { p: [[0.7, 1.42], [1.16, 1.42], [1.16, 1.6], [0.7, 1.6]], c: '#1a1c1e' }, lamp(0.84, 1.51, 0.07), lamp(1.04, 1.51, 0.06), third(3.42)],
  sides: [screen([[0.4, 2.2], [1.6, 2.2], [1.6, 3.0], [0.4, 3.0]])] };
const LOCO = { length: 18.1, cab: 'both', bogies: [5.5, -5.5], pivots: [5.5, -5.5], kind: 'loco', gear: [[-5.2, 'back'], [5.2, 'down']], boxes: [[0, 6, 0.18, 0.9]], doors: [] };
// (a driving trailer's cab looks like the locomotive's)
const KINDS = {
  loco: { width: 3.0, height: 3.98, section: [[0.1, 0.55], [0, 1.1], [0, 2.7], [0.12, 3.2], [0.42, 3.75], [0.7, 3.98]], floor: 0.55, bogie: { base: 2.8, r: 0.55 }, arch: 0.86, under: 0.3,
    rows: [[1.18, COAL], [3.2, SBB_RED], [3.98, '#8d9194']], roof: '#7e8386', windows: [], ribs: [1.5, 2.95, '#a80a1b'], nose: RE460_NOSE },
  double: { width: 2.8, height: 4.6, floor: 0.4, section: [[0.08, 0.4], [0, 0.9], [0, 3.3], [0.08, 3.7], [0.34, 4.2], [0.66, 4.5], [0.95, 4.6]],
    rows: [[1.28, COAL], [2.62, WHITE], [2.72, COAL], [3.42, WHITE], [4.6, '#54585c']], roof: '#74797c',
    windows: [{ z: [1.0, 1.72], pane: 1.45, post: 0.5, band: null, end: 4.4, near: 0.4, between: true, cab: 5 }, { z: [3.1, 3.76], pane: 1.45, post: 0.5, band: null, end: 1.2, cab: 6 }],
    door: { z: [0.5, 2.6], colour: SBB_RED, glass: [[1.2, 2.35]], strip: 4.1 }, nose: { ...RE460_NOSE, rows: [[1.28, COAL], [3.2, SBB_RED], [4.6, '#54585c']],
      lean: [[0.4, 0.12], [0.9, 0.04], [1.5, 0], [2.25, 0.2], [3.1, 0.72], [3.7, 1.3], [4.2, 2.2], [4.6, 3.4]] } },
  single: { under: 0.38, rows: [[1.12, COAL], [1.85, WHITE], [2.95, '#1c2430'], [3.2, WHITE], [4.05, '#7e8386']], roof: '#7e8386',
    section: [[0.05, 0.75], [0, 1.2], [0, 2.9], [0.12, 3.3], [0.45, 3.75], [0.85, 4.0], [1.1, 4.05]],
    windows: [{ z: [1.9, 2.82], pane: 1.5, post: 0.36, band: null, end: 0.5, near: 0.35, cab: 4.2 }], door: { z: [0.85, 2.98], colour: SBB_RED, glass: [[1.9, 2.7]] },
    nose: { ...RE460_NOSE, rows: [[1.12, COAL], [3.2, SBB_RED], [4.05, '#7e8386']], lean: [[0.55, 0.12], [0.9, 0.04], [1.5, 0], [2.25, 0.2], [3.1, 0.72], [3.7, 1.3], [4.05, 2.1]] } },
};
const coach = (kind, length, cab = null) => {
  const own = length - COACH.gap, at = (shifted) => (kind === 'double' || shifted ? 6.65 : own / 2 - 0.95), pivot = mm(length / 2 - 3.9);
  return { length: mm(own), kind, cab, doors: [[mm(at(cab === 'front')), 1.2, 0], [mm(-at(cab === 'rear')), 1.2, 0]], bogies: [pivot, -pivot], pivots: [pivot, -pivot] };
};
const DD = 26.8, SD = 26.4;
// `pushed`: the locomotive is at the back, and the train runs with its driving trailer in front
const hauled = (kinds, pushed = false) => {
  const last = kinds.length - 1, list = kinds.map((k, i) => coach(k, k === 'double' ? DD : SD, i === last ? (pushed ? 'front' : 'rear') : null));
  return { ...COACH, shape: 'hauled', bodies: pushed ? [...list.reverse(), LOCO] : [LOCO, ...list] };
};
const times = (n, kind) => Array(n).fill(kind);
const IR16 = [...times(3, 'double'), ...times(4, 'single')];

const ICE_CARS = coaches([29.1, ...Array(11).fill(28.75), 29.1], 4.62, 4.98);
const ASTORO_CARS = coaches([28.2, ...Array(5).fill(26.2), 28.2], 3.6, 5.2);

const RBS = { ...RAIL, width: 2.65, floor: 0.4, arch: 0.92, bogie: { base: 1.9, r: 0.385 }, roof: '#8d8f90' };
const rbsRows = (h) => [[h * 0.94, ORANGE], [h, '#8d8f90']];
const WORBLA_JOINTS = [16, 30, 44];

// `shape`: models whose cars alike are the same geometry
export const RAIL_MODELS = {
  // Stadler Tramlink for BERNMOBIL: 42.5 m, 2.3 m, 3.62 m with its pantographs down. The two-way (911 to 930), and the one-way (901 to 907), which has
  // doors on the right only
  tramlink: { ...TRAMLINK, shape: 'tramlink', bodies: split(42.5, 0.7, LINK_JOINTS, { ...LINK, pivots: onBogie(LINK.bogies), gear: [[17.05, 'up'], [25.45, 'down']],
    doors: [...doorsOn(-1, LINK_DOORS), ...doorsOn(1, LINK_DOORS.map(([x, w]) => [mm(42.5 - x), w]))] }) },
  'tramlink-1': { ...TRAMLINK, shape: 'tramlink', bodies: split(42.5, 0.7, LINK_JOINTS, { ...LINK, pivots: onBogie(LINK.bogies), gear: [[17.05, 'up']], doors: doorsOn(-1, [...LINK_DOORS, ONE_WAY_DOOR]) }) },
  // Siemens Combino, doors on the right only: XL 41.45 m; of the first series seven modules, 41.29 m, and five, 31.48 m
  combino: { ...COMBINO_XL, bodies: combino(41.45, [6.4, 13.8, 17.84, 23.61, 27.65, 35.05], [[2.08, 0.75], [7.71, 1.3], [10.97, 1.3], [19.965, 1.3], [28.96, 1.3], [32.22, 1.3], [38.935, 0.75]], [4.4, 15.82, 25.63, 37.05], 8.6) },
  'combino-7': { ...COMBINO_1, shape: 'combino-1', bodies: combino(41.29, [6.3, 13.7, 17.75, 23.5, 27.56, 34.9], [[2.74, 0.75], [8.38, 1.3], [11.65, 1.3], [20.63, 1.3], [29.64, 1.3], [32.97, 1.3], [39.2, 0.75]], [4.3, 15.72, 25.53, 37.05], 8.5) },
  'combino-5': { ...COMBINO_1, shape: 'combino-1', bodies: combino(31.48, [6.33, 13.73, 17.78, 25.1], [[2.79, 0.75], [7.97, 1.3], [11.27, 1.3], [19.9, 1.3], [23.13, 1.3], [29.43, 0.75]], [4.3, 15.75, 27.1], 8.5) },

  // RBS, metre gauge, 60 m and 2.65 m: Be 4/10 «Worbla» (3.98 m; four cars, joints a guess), RABe 4/12 «NExT» (3.97 m) and Be 4/12 «Seconda» (3.92 m), both three cars
  // of a length (a guess)
  worbla: { ...RBS, height: 3.72, section: roofed(3.72, 0.4), rows: rbsRows(3.72), windows: [{ z: [1.5, 2.65], pane: 1.35, post: 0.12, band: '#1b1d1f', end: 0.6, near: 0.2, cab: 3.45 }], panels: [[1.95, 0.5, 1.5, 2.65, 'window']],
    door: { z: [0.5, 2.85], colour: '#d9dcdc', glass: [[0.95, 2.6]] }, patches: 's',
    nose: { bow: 0.85, plan: PLAN, lean: [[0.4, 0.1], [0.9, 0], [1.4, 0.02], [2.2, 0.12], [3.0, 0.42], [3.5, 0.85], [3.72, 1.4]], rows: rbsRows(3.72),
      face: [screen([[0, 1.5], [0.95, 1.5], [1.33, 1.72], [1.33, 2.6], [1.08, 2.76], [0, 2.8]]), { p: [[0, 2.92], [0.76, 2.92], [0.84, 3.05], [0.76, 3.2], [0, 3.22]], c: '#121417' },
        { p: [[0, 0.5], [0.52, 0.5], [0.52, 0.98], [0, 1.0]], c: '#17191b' }, { p: [[0.72, 1.12], [1.05, 1.12], [1.05, 1.26], [0.72, 1.26]], c: '#1a1c1e' }, lamp(0.8, 1.19, 0.055), lamp(0.95, 1.19, 0.055), third(3.32, 0.08)],
      sides: [screen([[0.6, 1.72], [1.3, 1.72], [1.55, 2.0], [1.55, 2.35], [1.35, 2.6], [0.6, 2.6]])] } ,
    bodies: split(60, 0.5, WORBLA_JOINTS, { ...jacobs(60, 3.9, WORBLA_JOINTS), doors: [6.3, 11.8, 20.2, 25.8, 34.2, 39.8, 48.2, 53.7].map((x) => [x, 1.3, 0]), gear: [[13, 'up'], [47, 'down']],
      boxes: [[7.5, 5, 0.26, 0.85], [23, 7, 0.26, 0.85], [37, 7, 0.26, 0.85], [52.5, 5, 0.26, 0.85]] }) },
  next: { ...RBS, height: 3.7, section: roofed(3.7, 0.4), rows: rbsRows(3.7), windows: [{ z: [1.5, 2.65], pane: 1.35, post: 0.14, band: '#1b1d1f', end: 0.6, near: 0.2, cab: 3.6 }], panels: [[2.15, 0.5, 1.5, 2.65, 'window']],
    door: { z: [0.5, 2.85], colour: '#d9dcdc', glass: [[0.95, 2.6]] }, patches: 's', bogie: { base: 1.85, r: 0.385 },
    nose: { bow: 0.35, plan: PLAN, lean: [[0.4, 0.05], [0.9, 0], [1.3, 0.06], [2.9, 0.62], [3.45, 0.85], [3.7, 1.1]], rows: rbsRows(3.7),
      face: [{ p: [[0, 1.02], [0.98, 1.02], [1.14, 1.3], [1.14, 2.75], [0.86, 3.36], [0, 3.36]], c: '#101214' }, screen([[0, 1.62], [1.06, 1.62], [1.06, 2.7], [0.98, 2.88], [0, 2.88]]),
        { p: [[0, 0.5], [0.55, 0.5], [0.55, 0.92], [0, 0.92]], c: '#17191b' }, lamp(0.9, 1.26, 0.09), third(3.24, 0.08)],
      sides: [screen([[0.95, 1.55], [1.65, 1.55], [1.65, 2.7], [1.3, 2.7]])] },
    bodies: (({ total, joints, bogies }) => split(total, 0.5, joints, { bogies, pivots: bogies, doors: [7, 14.2, 26.5, 33.5, 45.8, 53].map((x) => [x, 1.4, 0]), gear: [[17.4, 'up'], [42.6, 'down']],
      boxes: [[8, 7, 0.26, 0.85], [30, 12, 0.26, 0.85], [52, 7, 0.26, 0.85]] }))(coaches([20, 20, 20], 2.9, 3.6)) },
  seconda: { ...RBS, height: 3.66, section: roofed(3.66, 0.5), floor: 0.5, rows: [[3.44, ORANGE], [3.66, '#8d8f90']],
    windows: [{ z: [1.75, 2.65], pane: 1.35, post: 0.14, band: '#1b1d1f', end: 0.6, near: 0.3, cab: 3.5 }], panels: [[2.0, 0.5, 1.6, 2.65, 'window']], door: { z: [0.65, 2.85], colour: '#dfe5e2', glass: [[1.0, 1.55], [1.7, 2.6]] }, patches: 's',
    nose: { bow: 0.55, plan: PLAN, lean: [[0.5, 0.12], [0.95, 0.02], [1.35, 0], [1.75, 0.12], [2.85, 0.5], [3.3, 0.72], [3.66, 1.05]], rows: [[3.44, ORANGE], [3.66, '#8d8f90']],
      face: [screen([[0, 1.72], [1.12, 1.72], [1.12, 2.62], [0.98, 2.8], [0, 2.82]]), { p: [[0, 2.96], [0.62, 2.96], [0.62, 3.22], [0, 3.22]], c: '#121417' },
        { p: [[0, 0.55], [0.5, 0.55], [0.5, 0.95], [0, 0.95]], c: '#17191b' }, { p: [[0.66, 1.08], [1.1, 1.08], [1.1, 1.26], [0.66, 1.26]], c: '#1a1c1e' }, lamp(0.78, 1.17, 0.06), lamp(0.97, 1.17, 0.06), third(3.34, 0.08)],
      sides: [screen([[0.8, 1.75], [1.4, 1.75], [1.4, 2.6], [1.1, 2.6]])] },
    bodies: (({ total, joints, bogies }) => split(total, 0.5, joints, { bogies, pivots: bogies, doors: [7.2, 14.4, 26.4, 33.6, 45.6, 52.8].map((x) => [x, 1.4, 0]), gear: [[17.2, 'up'], [42.8, 'down']],
      boxes: [[9, 8, 0.24, 0.8], [30, 10, 0.24, 0.8], [51, 8, 0.24, 0.8]] }))(coaches([20, 20, 20], 2.9, 3.6)) },

  // BLS RABe 528 «MIKA»: 104.9 m, 2.88 m, 4.26 m, six cars; the S-Bahn's with two doors a car, the RegioExpress's with one
  mika: { ...MIKA, bodies: mika([11.1, 16.5, 26.8, 32.1, 42.3, 47.7, 57.2, 62.6, 72.8, 78.1, 88.4, 93.8]), patches: 's-inner' },
  'mika-re': { ...MIKA, bodies: mika([10.6, 29.8, 44.9, 57.5, 75.1, 93.8]) },
  // BLS RABe 515 «MUTZ»: 102.6 m, four double-deck cars; 2.8 m and 4.6 m from Stadler's KISS
  mutz: { ...KISS, rows: [[4.08, SILVER], [4.18, LIME], [4.46, '#54585c']], roof: '#5f6467',
    nose: { ...KISS.nose, rows: [[0.72, '#54585c'], [4.08, SILVER], [4.18, LIME], [4.46, '#7d8285']] },
    bodies: split(102.6, 0.6, MUTZ_JOINTS, { bogies: MUTZ_BOGIES, pivots: MUTZ_BOGIES,
      doors: [9.25, 19.2, 33.2, 44.6, 58, 69.4, 83.4, 93.35].map((x) => [x, 1.6, 0]), gear: [[24.6, 'up'], [78, 'down']], boxes: [[14, 15, 0.12, 0.75], [38.8, 18, 0.12, 0.75], [63.7, 18, 0.12, 0.75], [88.6, 15, 0.12, 0.75]] }) },
  // BLS RABe 525 «NINA»: 47.74 m, three cars, and RABe 535 «Lötschberger»: 62.71 m, four; 3.03 m, 4.315 m. The Lötschberger has two wheelsets close to each joint
  nina: { ...RAIL, width: 3.0, height: 4.05, floor: 0.35, section: roofed(4.05, 0.35), gap: 0.6, bogie: { base: 2.3, r: 0.375 }, arch: 0.95,
    rows: [[3.2, SILVER], [3.62, LIME], [4.05, '#8a8f92']], roof: '#8a8f92', windows: [{ z: [1.55, 2.7], pane: 1.5, post: 0.3, band: '#1b1d1f', end: 0.7, near: 0.2, cab: 3.6 }],
    door: { z: [0.5, 2.95], colour: LIME, glass: [[1.3, 2.7]] },
    nose: { bow: 0.5, plan: PLAN, lean: [[0.35, 0.2], [0.8, 0.02], [1.3, 0], [1.75, 0.1], [2.9, 0.75], [3.4, 1.0], [3.8, 1.35], [4.05, 1.9]], rows: [[0.72, '#5d6265'], [3.2, SILVER], [3.62, LIME], [4.05, '#8a8f92']],
      face: [{ p: [[0, 1.0], [1.3, 1.0], [1.3, 1.72], [0, 1.72]], c: LIME }, screen([[0, 1.76], [1.26, 1.76], [1.26, 2.7], [1.14, 3.12], [0, 3.16]]),
        { p: [[0, 0.7], [0.5, 0.7], [0.5, 1.12], [0, 1.12]], c: '#17191b' }, { p: [[0.8, 1.28], [1.2, 1.28], [1.2, 1.46], [0.8, 1.46]], c: '#1a1c1e' }, lamp(0.9, 1.37, 0.065), lamp(1.09, 1.37, 0.065), third(3.45)],
      sides: [screen([[1.0, 1.85], [1.85, 1.85], [1.85, 2.75], [1.45, 2.75]])] },
    bodies: split(47.74, 0.6, [16.7, 31.04], { ...jacobs(47.74, 3.85, [16.7, 31.04]), doors: [7.73, 23.87, 40.01].map((x) => [x, 1.6, 0]), gear: [[14.6, 'up']], boxes: [[8, 7, 0.24, 0.9], [23.87, 8, 0.24, 0.9], [39.7, 7, 0.24, 0.9]] }) },
  loetschberger: { ...RAIL, width: 3.0, height: 4.05, floor: 0.35, section: roofed(4.05, 0.35), gap: 0.6, bogie: { base: 2.7, r: 0.36 }, arch: 0.95,
    rows: [[0.74, '#8d9194'], [3.22, SILVER], [3.55, LIME], [4.05, '#74797c']], roof: '#74797c', windows: [{ z: [1.45, 2.9], pane: 1.4, post: 0.36, band: '#2a2a2c', end: 0, near: 0.3, cab: 3.65 }],
    door: { z: [0.5, 3.0], colour: LIME, glass: [[1.45, 2.6]] }, panels: [[2.8, 0.32, 1.85, 2.86, 'window']],
    nose: { bow: 0.9, plan: PLAN, lean: [[0.35, 0.3], [0.8, 0.05], [1.3, 0], [1.75, 0.15], [2.9, 0.95], [3.5, 1.45], [3.85, 1.95], [4.05, 2.6]], rows: [[0.72, '#5d6265'], [3.22, SILVER], [3.55, LIME], [4.05, '#74797c']],
      face: [{ p: [[0, 1.05], [0.62, 1.05], [0.86, 1.72], [0, 1.72]], c: LIME }, screen([[0, 1.76], [1.16, 1.76], [1.2, 2.5], [1.02, 3.3], [0, 3.36]]),
        { p: [[0, 0.7], [0.5, 0.7], [0.5, 1.02], [0, 1.02]], c: '#17191b' }, { p: [[0.86, 1.28], [1.24, 1.28], [1.24, 1.62], [0.92, 1.62]], c: '#1a1c1e' }, lamp(1.05, 1.44, 0.085), third(3.5)],
      sides: [screen([[1.5, 1.8], [2.4, 1.8], [2.4, 2.9], [2.0, 2.9]])] },
    bodies: split(62.71, 0.6, [16.9, 31.355, 45.81], { ...jacobs(62.71, 3.95, [16.9, 31.355, 45.81]), doors: [7.85, 24, 38.71, 54.86].map((x) => [x, 1.7, 0]), gear: [[14.9, 'up']],
      boxes: [[8.5, 9, 0.22, 0.9], [24, 11, 0.2, 0.9], [38.6, 11, 0.2, 0.9], [54.2, 9, 0.22, 0.9]] }) },
  // SBB's RABe 522 and TPF's RABe 527, taken as the same: 74.08 m, 2.88 m, 4.15 m, four cars
  flirt: { ...FLIRT, rows: [[0.95, COAL], [3.98, WHITE]], roof: '#9a9d9f', door: { ...FLIRT.door, colour: SBB_RED } },
  'flirt-tpf': { ...FLIRT, rows: [[0.75, '#8c9195'], [3.98, WHITE]], roof: '#a7abad', door: { ...FLIRT.door, colour: '#9aa3a9' }, windows: FLIRT.windows.map((w) => ({ ...w, band: null, near: 0.3, cab: 7.7 })), dots: SBB_RED, nose: { ...FLIRT.nose, back: 7.4 } },

  // SBB RABe 502 «FV-Dosto»: 200.6 m, eight double-deck cars, 2.8 m, 4.59 m
  'fv-dosto': { ...KISS, height: 4.5, section: [[0.08, 0.3], [0, 0.9], [0, 3.2], [0.05, 3.6], [0.22, 4.0], [0.42, 4.28], [0.72, 4.46], [0.95, 4.5]],
    rows: [[1.95, '#26282c'], [4.06, WHITE], [4.5, '#4a4e52']], roof: '#5f6467', door: { z: [0.4, 2.62], colour: SBB_RED, glass: [[1.0, 2.35]] }, panels: [[5.6, 0.36, 2.15, 3.2, 'window']],
    windows: [{ z: [1.05, 1.88], pane: 1.5, post: 0.3, band: null, between: true }, { z: [3.05, 3.78], pane: 1.5, post: 0.3, band: null, end: 1.6, cab: 6.5 }],
    nose: { covered: true, bow: 1.5, plan: PLAN, lean: [[0.3, 0.35], [0.8, 0.08], [1.3, 0], [1.9, 0.2], [2.7, 0.8], [3.6, 1.7], [4.06, 2.4], [4.36, 3.3], [4.5, 4.2]],
      rows: [[0.62, '#26282c'], [4.06, SBB_RED], [4.5, '#4a4e52']],
      face: [{ p: [[0, 0.98], [0.62, 1.0], [0.96, 1.4], [1.12, 2.4], [1.02, 3.72], [0, 3.86]], c: '#17191d' }, { p: [[0, 0.86], [0.66, 0.88], [1.0, 1.28], [1.0, 1.5], [0.6, 1.08], [0, 1.02]], c: '#dfe2e3' },
        screen([[0, 2.0], [0.98, 2.05], [1.04, 2.5], [0.94, 3.5], [0, 3.62]]), lamp(0.8, 1.78, 0.1), lamp(0.92, 1.6, 0.05), third(3.74)],
      sides: [screen([[2.0, 1.1], [3.5, 1.1], [3.5, 3.3], [2.9, 3.3]])] },
    bodies: split(DOSTO_CARS.total, 0.6, DOSTO_CARS.joints, { bogies: DOSTO_CARS.bogies, pivots: DOSTO_CARS.bogies, doors: pairs(DOSTO_CARS, 6.2, 8.6), gear: [[23.4, 'up'], [177.2, 'down']] }) },
  // SBB RABe 512 «IR-Dosto»: 151.88 m, six double-deck cars, 2.8 m, 4.595 m
  'ir-dosto': { ...KISS, rows: [[4.08, WHITE], [4.17, SBB_RED], [4.46, '#4a4e52']], roof: '#5f6467', door: { ...KISS.door, colour: SBB_RED },
    nose: { ...KISS.nose, rows: [[0.72, '#54585c'], [4.08, WHITE], [4.17, SBB_RED], [4.46, '#4a4e52']], face: KISS.nose.face.map((f) => (f.c === LIME ? { ...f, c: SBB_RED } : f)) },
    bodies: split(IR_CARS.total, 0.6, IR_CARS.joints, { bogies: IR_CARS.bogies, pivots: IR_CARS.bogies, doors: pairs(IR_CARS, 7, 9.3, 1.5), gear: [[24.5, 'up'], [127.4, 'down']],
      boxes: IR_CARS.joints.map((j) => [mm(j - 12.4), 14, 0.12, 0.75]) }) },
  // SBB RABe 503 «Astoro»: 187.4 m, seven cars, 2.83 m; its height a guess
  astoro: { ...RAIL, gap: 0.6, width: 2.83, height: 3.95, floor: 0.45, section: [[0.16, 0.45], [0, 1.1], [0.02, 2.2], [0.14, 3.0], [0.36, 3.6], [0.62, 3.88], [0.9, 3.95]], arch: 1.0, bogie: { base: 2.7, r: 0.445 },
    rows: [[0.72, '#43474b'], [3.5, WHITE], [3.95, '#5a5f63']], roof: '#5a5f63', windows: [{ z: [1.9, 2.72], pane: 1.7, post: 0.25, band: '#17191b', end: 1.0, near: 0.3, cab: 7.6 }],
    door: { z: [0.8, 2.95], colour: SBB_RED, glass: [[1.95, 2.7]] },
    nose: { covered: true, bow: 1.75, plan: PLAN, lean: [[0.45, 0.6], [0.8, 0.12], [1.1, 0], [1.45, 0.25], [1.8, 0.95], [2.2, 1.9], [2.7, 2.9], [3.2, 3.9], [3.6, 4.8], [3.95, 6.0]],
      rows: [[0.72, '#43474b'], [3.5, WHITE], [3.95, '#23262a']],
      face: [{ p: [[0, 1.45], [0.62, 1.45], [1.0, 1.65], [1.22, 2.25], [1.2, 3.1], [1.0, 3.55], [0, 3.7]], c: SBB_RED }, { p: [[0, 2.05], [0.62, 2.1], [0.95, 2.5], [0.98, 3.1], [0.84, 3.55], [0, 3.72]], c: '#17191d' },
        screen([[0, 2.35], [0.62, 2.4], [0.8, 2.75], [0.72, 3.3], [0, 3.42]]), { p: [[0.72, 1.42], [1.02, 1.55], [1.1, 1.82], [0.84, 1.72]], c: '#1a1c1e' }, lamp(0.9, 1.62, 0.085)],
      sides: [screen([[4.3, 2.3], [5.3, 2.3], [5.3, 2.75], [4.95, 2.75]])] },
    bodies: split(ASTORO_CARS.total, 0.6, ASTORO_CARS.joints, { bogies: ASTORO_CARS.bogies, pivots: ASTORO_CARS.bogies, doors: pairs(ASTORO_CARS, 1.1, 7.6, 0.9),
      gear: [[78, 'up'], [109, 'down']] }) },
  // DB's ICE 4 of thirteen cars: 374 m, 2.852 m, 4.115 m
  ice4: { ...RAIL, gap: 0.6, width: 2.852, height: 4.02, floor: 0.4, section: [[0.14, 0.4], [0, 1.1], [0, 2.3], [0.1, 3.0], [0.3, 3.55], [0.58, 3.92], [0.9, 4.02]], bogie: { base: 2.6, r: 0.44 },
    rows: [[0.6, '#8f9496'], [1.5, '#edeeec'], [1.66, '#d2232a'], [4.02, '#edeeec']], roof: '#c9ccca', windows: [{ z: [1.86, 2.74], pane: 1.7, post: 0.16, band: '#17191b', end: 2.6, near: 0.3, cab: 8 }],
    door: { z: [0.75, 2.95], colour: '#d5d8d6', glass: [[1.9, 2.7]] },
    nose: { covered: true, bow: 1.6, plan: PLAN, lean: [[0.4, 0.5], [0.8, 0.1], [1.15, 0], [1.6, 0.2], [2.0, 0.7], [2.5, 1.6], [3.1, 2.7], [3.6, 3.9], [4.02, 5.4]], rows: [[0.6, '#8f9496'], [1.5, '#edeeec'], [1.66, '#d2232a'], [4.02, '#edeeec']],
      face: [screen([[0, 2.2], [0.7, 2.25], [1.0, 2.6], [0.98, 3.0], [0.84, 3.4], [0, 3.5]]), { p: [[0.78, 1.52], [1.1, 1.6], [1.18, 1.98], [0.98, 1.86]], c: '#1a1c1e' }, lamp(0.95, 1.68, 0.07), lamp(1.07, 1.8, 0.05), third(3.62)],
      sides: [screen([[3.2, 2.15], [4.4, 2.15], [4.4, 2.75], [3.9, 2.75]])] },
    bodies: split(ICE_CARS.total, 0.6, ICE_CARS.joints, { bogies: ICE_CARS.bogies, pivots: ICE_CARS.bogies, doors: pairs(ICE_CARS, 1.7, 8, 0.95), gear: [[37, 'up'], [337, 'down']] }) },
  // SBB's hauled trains: nine IC2000 coaches (IC 8, IC 81), eight (IC 6, IC 61), nine EW IV, and IR 16's three and four of each. `-r`: pushed
  ic2000: hauled(times(9, 'double')), 'ic2000-r': hauled(times(9, 'double'), true),
  'ic2000-8': hauled(times(8, 'double')), 'ic2000-8r': hauled(times(8, 'double'), true),
  ew4: hauled(times(9, 'single')), 'ew4-r': hauled(times(9, 'single'), true),
  ir16: hauled(IR16), 'ir16-r': hauled(IR16, true),
};

// One car's flat faces, collected; `out` is the side a face looks to, and `soft`, if given, says which way the skin does at a point, for its shading
function sheets() {
  const pos = [], col = [], lit = [], part = [], normals = [];
  return {
    face(points, colour, out, light = PLAIN, does = 0, soft = null) {
      const len = points.length;
      if (len < 3) return;
      const rgb = colorBytes(colour);
      const r0 = rgb[0], g0 = rgb[1], b0 = rgb[2];
      const l0 = Math.round(light[0] * 255), l1 = Math.round(light[1] * 255), l2 = Math.round(light[2] * 255);
      const d0 = Array.isArray(does) ? does[0] : does;
      const d1 = Array.isArray(does) ? Math.round((does[1] ?? 0) * 255) : 0;
      const d2 = Array.isArray(does) ? Math.round((does[2] ?? 0) * 255) : 0;
      const ox = out[0], oy = out[1], oz = out[2];
      const p0 = points[0], ax = p0[0], ay = p0[1], az = p0[2];
      const t0 = soft ? soft(p0) : PLAIN;
      const n0x = Math.round(127 * t0[0]), n0y = Math.round(127 * t0[1]), n0z = Math.round(127 * t0[2]);
      let prev = points[1], prevN = soft ? soft(prev) : PLAIN;
      for (let i = 1; i + 1 < len; i++) {
        let q = prev, r = points[i + 1], tq = prevN, tr = soft ? soft(r) : PLAIN;
        prev = r; prevN = tr;
        const bx = q[0] - ax, by = q[1] - ay, bz = q[2] - az;
        const cx = r[0] - ax, cy = r[1] - ay, cz = r[2] - az;
        const nx = by * cz - bz * cy, ny = bz * cx - bx * cz, nz = bx * cy - by * cx;
        if (nx * nx + ny * ny + nz * nz < 1e-12) continue;
        if (nx * ox + ny * oy + nz * oz < 0) { const tp = q; q = r; r = tp; const tn = tq; tq = tr; tr = tn; }
        pos.push(ax, ay, az, q[0], q[1], q[2], r[0], r[1], r[2]);
        normals.push(n0x, n0y, n0z, Math.round(127 * tq[0]), Math.round(127 * tq[1]), Math.round(127 * tq[2]),
          Math.round(127 * tr[0]), Math.round(127 * tr[1]), Math.round(127 * tr[2]));
        col.push(r0, g0, b0, r0, g0, b0, r0, g0, b0);
        lit.push(l0, l1, l2, l0, l1, l2, l0, l1, l2);
        part.push(d0, d1, d2, d0, d1, d2, d0, d1, d2);
      }
    },
    done: () => finishBytes(pos, col, lit, part, normals),
  };
}
const sorted = (list) => [...new Set(list.map(mm))].sort((p, q) => p - q);

export function railGeometry(base, body) {
  const model = { ...base, ...KINDS[body.kind] };
  const { height: h, section, windows, arch, nose, floor: f } = model, w = model.width / 2, half = body.length / 2;
  const geos = [], skin = sheets(), city = model.mode === 'tram';
  const wide = section.map(([inset, z]) => [z, w - inset]), Y = (z) => lookup(wide, z);
  const cabs = [['front', 1], ['rear', -1]].filter(([end]) => body.cab === end || body.cab === 'both').map(([, s]) => s);
  // a cab's surface at y, z, and the x its sides reach to
  const lean = (z) => lookup(nose.lean, z);
  const X = (y, z) => half - lean(z) - nose.bow * lookup(nose.plan, Math.abs(y) / w);
  const edge = (s, z) => (cabs.includes(s) ? X(Y(z), z) : half);

  const unit = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
  const sideways = ([, y, z]) => unit(0, Math.sign(y), -(Y(z + 0.02) - Y(z - 0.02)) / 0.04);

  // what is painted on the sides, later over earlier: [x from, to, z from, to, colour, lit, side or 0 for both]
  const rects = [];
  const { doors } = body;
  // the front's colours on the sides: as far back as `back`, or only its dark lower edge, as far as the bogie
  if (!city && body.bogies) for (const s of cabs) {
    const to = nose.back ? half - nose.back : Math.max(...body.bogies.map((x) => s * x));
    nose.rows.forEach(([top, colour], i) => { if (nose.back || (i === 0 && top < 1.3)) rects.push([Math.min(s * to, s * half), Math.max(s * to, s * half), nose.rows[i - 1]?.[0] ?? f, top, colour, PLAIN, 0]); });
  }
  if (model.ribs) {
    const [low, high, colour] = model.ribs;
    for (let z = low; z < high; z += 0.18) rects.push([-5.6, 5.4, z, z + 0.07, colour, PLAIN, 0]);
  }
  // a door's colour going on up to the roof
  if (model.door?.strip) for (const [x, width] of doors) rects.push([x - width / 2, x + width / 2, model.door.z[1], model.door.strip, model.door.colour, PLAIN, 0]);
  for (const row of windows) {
    const { z: [z0, z1], pane, band, near = 0.2 } = row;
    for (const side of [1, -1]) {
      const own = doors.filter((d) => !d[2] || d[2] === side).map(([x, width]) => [x - width / 2 - near, x + width / 2 + near]).sort((p, q) => p[0] - q[0]);
      const over = z0 > (model.door.strip ?? model.door.z[1]);   // an upper deck's, past the doors under it
      const end = row.end ?? 0.7, from = cabs.includes(-1) ? -half + (row.cab ?? nose.bow + lean(z1) + 0.3) : -half + end, to = cabs.includes(1) ? half - (row.cab ?? nose.bow + lean(z1) + 0.3) : half - end;
      let gaps;
      if (row.between) gaps = [[own[0][1], own.at(-1)[0]], ...(row.overDoor ? doors.map(([x]) => [x - row.overDoor / 2, x + row.overDoor / 2]) : [])];
      // of a car with a cab one pane beyond each door, of the others some at each end
      else if (row.outside) gaps = [[-1, own[0][0]], [1, own.at(-1)[1]]].map(([s, x]) => (cabs.length ? [x + s * 1.2, x + s * 2.1] : [s * (half - 3.5), s * (half - 0.55)]).sort((p, q) => p - q));
      else if (over) gaps = [[from, to]];
      else gaps = [from, ...own.flat(), to].reduce((l, x, i, all) => (i % 2 ? l : [...l, [x, all[i + 1]]]), []);
      for (const [a, b] of gaps) {
        if (b - a < 0.45) continue;
        const post = b - a < 1 ? 0.07 : row.post;    // a single small pane has only its frame round it
        if (band) rects.push([a, b, z0 - 0.04, z1 + 0.04, band, PLAIN, side]);
        const n = Math.max(1, Math.round((b - a - post) / (pane + post))), step = (b - a - (band ? post : -post)) / n;
        for (let i = 0; i < n; i++) { const x = a + (band ? post : 0) + i * step; rects.push([x, x + step - post, z0, z1, PANE, LIT, side]); }
      }
    }
  }
  for (const s of cabs) for (const [back, width, z0, z1, kind] of model.panels ?? []) {
    const x = s * (half - back), a = x - width / 2, b = x + width / 2;
    rects.push([a, b, z0, z1, '#17191b', PLAIN, 0]);
    if (kind === 'window') rects.push([a + 0.06, b - 0.06, z0 + 0.06, z1 - 0.06, PANE, LIT, 0]);
    else for (let i = 0; i < 5; i++) rects.push([a + width * (i + 0.35) / 5, a + width * (i + 0.65) / 5, z0 + 0.06, z1 - 0.06, '#6f7477', PLAIN, 0]);
  }
  // the S of Bern's S-Bahn on the cars with a cab: a yellow letter on a blue field
  if (model.patches) for (const s of cabs) {
    const x = s * (model.patches === 's' ? half - windows[0].cab + 0.55 : 0.5 - half), z0 = windows[0].z[0], z1 = windows[0].z[1];
    rects.push([x - 0.42, x + 0.42, z0, z1, '#1f3a8a', PLAIN, 0]);
    // the letter in five bars; each side has it the right way round
    const step = (z1 - z0 - 0.3) / 5;
    for (const side of [1, -1]) for (const [from, to, row] of [[-0.2, 0.2, 0], [0.08, 0.2, 1], [-0.2, 0.2, 2], [-0.2, -0.08, 3], [-0.2, 0.2, 4]]) {
      const [a, b] = side > 0 ? [x - to, x - from] : [x + from, x + to];
      rects.push([a, b, z0 + 0.15 + row * step, z0 + 0.15 + (row + 1) * step, '#f0c814', PLAIN, side]);
    }
  }
  if (model.dots) for (let x = -half + 0.8; x < half - 0.8; x += 0.9) if (!cabs.some((s) => s * x > half - nose.back - 0.2) && !doors.some((d) => Math.abs(d[0] - x) < 1)) rects.push([x - 0.12, x + 0.12, 1, 1.24, model.dots, PLAIN, 0]);
  const { bogies = [], pivots = [] } = body, reach = (z) => model.bogie.base / 2 + model.bogie.r + 0.12 + 0.25 * (arch - z) / (arch - f);
  // where a train's skirt is cut out, wider towards its lower edge: over its pivots, which include a bogie under a joint that only the next car lists
  const holes = city ? [] : sorted(pivots);
  if (city) for (const x of bogies) {
    const [long, top, slot] = model.cover;
    rects.push([x - long, x + long, top, top + slot, DARK, PLAIN, 0]);
    for (const e of [-long, long - 0.025]) rects.push([x + e, x + e + 0.025, f, top, DARK, PLAIN, 0]);
  }
  const opens = [];
  for (const [x, width, sides] of doors) for (const side of sides ? [sides] : [1, -1]) {
    const { z: [z0, z1], colour, glass, surround, rail } = model.door, a = x - width / 2, b = x + width / 2;
    if (surround) rects.push([a - 0.1, b + 0.1, z0 - 0.06, z1 + 0.05, surround, PLAIN, side]);
    if (rail) rects.push([a - 0.6, b + 0.6, z1 + 0.13, z1 + 0.18, '#3a3d40', PLAIN, side]);
    if (city && side < 0) { opens.push([x, width]); rects.push([a, b, z0, z1, INSIDE, LIT, side]); continue; }
    rects.push([a, b, z0, z1, colour, PLAIN, side]);
    const leaves = width > 1.25 ? [[a, x], [x, b]] : [[a, b]];
    for (const [p, q] of leaves) for (const [g0, g1] of glass) rects.push([p + 0.12, q - 0.12, g0, g1, GLASS, LIT, side]);
    if (width > 1.25) rects.push([x - 0.012, x + 0.012, z0, z1, DARK, PLAIN, side]);
  }
  // the sides, row by row between the heights where anything changes, each cut where its paint does
  const levels = sorted([...section.map(([, z]) => z), ...model.rows.map(([z]) => z), ...(cabs.length ? nose.lean.map(([z]) => z) : []), ...rects.flatMap((r) => [r[2], r[3]]), ...(holes.length ? [arch] : [])]).filter((z) => z >= f - 1e-6 && z <= h + 1e-6);
  const rowColour = (rows, z) => rows.find(([top]) => z < top)[1];
  for (let i = 0; i + 1 < levels.length; i++) {
    const [z0, z1] = [levels[i], levels[i + 1]], mid = (z0 + z1) / 2, plain = rowColour(model.rows, mid);
    for (const side of [1, -1]) {
      const here = rects.filter((r) => r[2] < mid && r[3] > mid && (!r[6] || r[6] === side));
      const cuts = [-half, ...sorted(here.flatMap((r) => [r[0], r[1]])).filter((x) => Math.abs(x) < half - 1e-3), half];
      let from = cuts[0], last = null;
      const flush = (to) => {
        if (to - from < 1e-4) return;
        // cut off where a cab's front begins, which leans, and at the openings over the bogies
        let pieces = [[[from, z0], [to, z0], [to, z1], [from, z1]]];
        for (const s of cabs) {
          const e0 = edge(s, z0), e1 = edge(s, z1), over = (p) => e0 + (e1 - e0) * (p[1] - z0) / (z1 - z0) - s * p[0];
          pieces = pieces.map((points) => trim(points, over));
        }
        if (mid < arch) for (const x of holes) pieces = pieces.flatMap((points) => [trim(points, (p) => x - reach(p[1]) - p[0]), trim(points, (p) => p[0] - x - reach(p[1]))]);
        for (const points of pieces) if (points.length > 2) skin.face(points.map(([x, z]) => [x, side * Y(z), z]), last?.[4] ?? plain, [0, side, 0.01], last?.[5], 0, sideways);
      };
      for (let k = 0; k + 1 < cuts.length; k++) {
        const x = (cuts[k] + cuts[k + 1]) / 2, top = here.findLast((r) => r[0] < x && r[1] > x) ?? null;
        if (k && top !== last) { flush(cuts[k]); from = cuts[k]; }
        last = top;
      }
      flush(half);
    }
  }
  // the ends without a cab, the roof's flat middle and the underside
  const foot = (s) => (holes.some((x) => Math.abs(x - s * half) < reach(arch)) ? arch : f);    // how far down an end goes
  for (const s of [1, -1]) if (!cabs.includes(s)) {
    const low = foot(s), up = [[low, Y(low)], ...wide.filter(([z]) => z > low + 1e-6)];
    skin.face([...up.map(([z, y]) => [s * half, y, z]), ...up.map(([z, y]) => [s * half, -y, z]).reverse()], DARK, [s, 0, 0]);
  }
  const across = cabs.length ? sorted(nose.plan.flatMap(([s]) => [s * w, -s * w])) : [-w, w], upTo = (y, z) => Math.max(-Y(z), Math.min(Y(z), y));
  for (let i = 0; i + 1 < across.length; i++) {
    const [a, b] = [upTo(across[i], h), upTo(across[i + 1], h)], x = (s, y) => (cabs.includes(s) ? s * X(y, h) : s * half);
    skin.face([[x(-1, a), a, h], [x(1, a), a, h], [x(1, b), b, h], [x(-1, b), b, h]], model.roof, [0, 0, 1]);
  }
  const ends = [-1, 1].map((s) => s * (cabs.includes(s) ? X(w, f) : half)), below = [ends[0], ...holes.flatMap((x) => [x - reach(f), x + reach(f)]), ends[1]];
  for (let i = 0; i < below.length; i += 2) {
    const [a, b] = [below[i], below[i + 1]];
    if (b > a) skin.face([[a, -Y(f), f], [b, -Y(f), f], [b, Y(f), f], [a, Y(f), f]], DARK, [0, 0, -1]);
  }

  for (const s of cabs) {
    // the front, in the rows and columns where it bends
    const zs = sorted([...nose.lean, ...nose.rows, ...wide].map(([z]) => z)).filter((z) => z >= f - 1e-6 && z <= h + 1e-6);
    const E = 0.02, slope = (y, z) => unit(1, -(X(y + E, z) - X(y - E, z)) / (2 * E), -(X(y, z + E) - X(y, z - E)) / (2 * E));
    const at = (y, z, out = 0) => {
      if (!out) return [s * X(y, z), y, z];
      const n = slope(y, z);
      return [s * (X(y, z) + out * n[0]), y + out * n[1], z + out * n[2]];
    };
    const forward = ([, y, z]) => { const n = slope(y, z); return [s * n[0], n[1], n[2]]; };
    const faceOut = (y) => [s, 0.4 * Math.sign(y), 0.4];
    for (let i = 0; i + 1 < zs.length; i++) {
      const [z0, z1] = [zs[i], zs[i + 1]], colour = rowColour(nose.rows, (z0 + z1) / 2);
      for (let k = 0; k + 1 < across.length; k++) {
        const [a, b] = [across[k], across[k + 1]];
        skin.face([at(upTo(a, z0), z0), at(upTo(b, z0), z0), at(upTo(b, z1), z1), at(upTo(a, z1), z1)], colour, faceOut(a + b), PLAIN, 0, forward);
      }
    }
    // what is painted on it, each a little over the one before, cut where the front bends
    let lift = 0.012;
    const onFront = (points, colour, lit, part, over = lift) => {
      const ys = sorted(nose.plan.map(([share]) => share * w));
      for (let i = 0; i + 1 < zs.length; i++) for (let k = 0; k + 1 < ys.length; k++) {
        const piece = clip(clip(points, 1, zs[i], zs[i + 1]), 0, ys[k], ys[k + 1]);
        if (piece.length < 3) continue;
        for (const side of [1, -1]) skin.face(piece.map(([y, z]) => at(side * Math.min(y, Y(z) - 0.004), z, over)), colour, faceOut(side), lit, typeof part === 'function' ? part(side) : part, forward);
      }
    };
    for (const item of nose.face) {
      if (item.front && s < 0) continue;
      if (item.lamp) onFront(round(...item.lamp, 10), s > 0 ? HEAD : TAIL, LAMP, s < 0 && city ? PART.brake : 0, lift += 0.004);
      else if (item.blink) onFront(item.blink, AMBER, PLAIN, (side) => (side > 0 ? PART.blinkLeft : PART.blinkRight), lift += 0.004);
      else { onFront(item.p, item.c, item.lit ?? PLAIN, 0); lift += 0.004; }
    }
    for (const { p, c } of nose.sides) for (const side of [1, -1]) for (let i = 0; i + 1 < zs.length; i++) {
      const piece = clip(p.map(([d, z]) => [half - d, z]), 1, zs[i], zs[i + 1]);
      if (piece.length > 2) skin.face(piece.map(([x, z]) => [s * Math.min(x, X(Y(z), z)), side * (Y(z) + 0.012), z]), c, [0, side, 0], LIT, 0, sideways);
    }
    // the destination over the windscreen, following its bend
    if (nose.sign) {
      const [z0, z1] = nose.sign, L = Math.min((z1 - z0) * SIGN_ASPECT / 2, 0.72), ys = sorted([-L, L, 0, ...nose.plan.flatMap(([share]) => [share * w, -share * w]).filter((y) => Math.abs(y) < L)]);
      for (let k = 0; k + 1 < ys.length; k++) {
        const [a, b] = [ys[k], ys[k + 1]];
        display(geos, model.led, [at(s * a, z0, 0.05), at(s * b, z0, 0.05), at(s * b, z1, 0.05), at(s * a, z1, 0.05)], (a + L) / (2 * L), (b + L) / (2 * L));
      }
    }
    if (nose.mirror) for (const side of [1, -1]) {
      const z = 2.7, x = X(Y(z), z);
      if (nose.mirror === 'small') box(geos, DARK, s * (x - 0.1), s * (x + 0.12), side * (w - 0.02), side * (w + 0.16), z - 0.02, z + 0.1);
      else if (s > 0) {
        bar(geos, DARK, [x - 0.1, side * (w - 0.03), z + 0.12], [x + 0.34, side * (w + 0.12), z], 0.06);
        box(geos, DARK, x + 0.28, x + 0.4, side * (w + 0.02), side * (w + 0.22), z - 0.55, z);
      }
    }
    if (!city) {
      if (bogies.length && !nose.covered) box(geos, DARK, s * (half - lean(1) - 0.3), s * (half + 0.16), -0.16, 0.16, 0.86, 1.14);      // the coupler
      if (body.kind) buffers(geos, s, half);
    }
  }

  // a tram's doors on the right: glass leaves that slide apart, each as far as there is room
  const edges = opens.map(([x, width]) => [x - width / 2, x + width / 2]);
  opens.forEach(([x, width]) => {
    const { z: [z0, z1], colour, glass } = model.door, a = x - width / 2, b = x + width / 2, y = -w;
    const room = (to, dir) => Math.min(SLIDE, ...edges.filter(([p, q]) => (dir > 0 ? p > x : q < x)).map(([p, q]) => (dir > 0 ? p - to : to - q) / 2),
      edge(dir, z1) - dir * to);
    const leaves = width > 1.25 ? [[a, x, PART.slideAft, room(a, -1)], [x, b, PART.slideFore, room(b, 1)]] : [room(a, -1) > room(b, 1) ? [a, b, PART.slideAft, room(a, -1)] : [a, b, PART.slideFore, room(b, 1)]];
    for (const [p, q, kind, far] of leaves) {
      const part = [kind, Math.min(1, Math.max(0, far) / LEAF), 0];
      box(geos, colour, p + 0.01, q - 0.01, y - 0.03, y - 0.004, z0, z1, PLAIN, part);
      for (const [g0, g1] of glass) box(geos, GLASS, p + 0.09, q - 0.09, y - 0.04, y - 0.03, g0, g1, LIT, part);
    }
  });
  if (city) {
    // the line and destination at the top of a window on each side of the cars on a bogie, and blinkers beside the bellows
    if (bogies.length) {
      const [z0, z1] = model.sign, L = Math.min(1.1, (z1 - z0) * SIGN_ASPECT) / 2, xc = bogies[0] - (cabs[0] ?? 0) * 0.3;
      for (const side of [1, -1]) { const y = side * (w + 0.012); display(geos, model.led, [[xc + side * L, y, z0], [xc - side * L, y, z0], [xc - side * L, y, z1], [xc + side * L, y, z1]]); }
    }
    if (cabs.length) for (const side of [1, -1]) box(geos, AMBER, -cabs[0] * (half - 0.2), -cabs[0] * (half - 0.13), side * (w - 0.02), side * (w + 0.015), model.blinkerAt, model.blinkerAt + 0.22, PLAIN, side > 0 ? PART.blinkLeft : PART.blinkRight);
  }

  // the bellows or gangway to the next car, half the gap from each side, which bend about the joint between the two (transit.js)
  for (const s of [1, -1]) {
    if (cabs.includes(s)) continue;
    const folds = city ? 3 : 1, step = model.gap / 2 / folds, high = model.bellowsTop ?? h - 0.35;
    for (let i = 0; i < folds; i++) {
      const inset = city ? (i % 2 ? 0.08 : 0.03) : 0.3, W = w - inset, T = high - (i % 2 ? 0.05 : 0), a = s * (half + i * step);
      const low = foot(s) + 0.08, ring = (x) => [[-W, low], [W, low], [W, T - 0.35], [W - 0.12, T - 0.1], [W - 0.4, T], [0.4 - W, T], [0.12 - W, T - 0.1], [-W, T - 0.35]].map(([y, z]) => [x, y, z]);
      const colour = city ? model.bellowsColours[i % 2] : '#26282a';
      loft(geos, [ring(a), ring(a + s * step)], { side: colour, ...(i % 2 === 0 && city && { capA: i ? colour : null, capB: colour }) });
      moving(geos.at(-1), (x) => [PART.fold, Math.min(1, Math.abs(x - s * half) / (model.gap / 2)), model.gap / 2]);
    }
  }
  // the bogies
  for (const x of bogies) {
    const { base: span, r } = model.bogie, y = city ? 0.62 : model.width > 2.7 ? 0.85 : 0.64;    // a wheel's outside: standard gauge, or a metre
    for (const side of [1, -1]) for (const e of [1, -1]) wheel(skin, x + e * span / 2, side * y, r, side);
    if (city) box(geos, UNDER, x - 0.55, x + 0.55, -y, y, 0.06, f);    // the track brakes between the wheels
    else {
      box(geos, '#151617', x - span / 2 - r, x + span / 2 + r, 0.16 - y, y - 0.16, r * 0.6, arch);
      for (const side of [1, -1]) frame(geos, x, side, side * (y + 0.05), model.bogie, arch);
    }
  }
  // an opening's slanting ends, and its top
  for (const x of holes) {
    const [a, b] = [Math.max(-half, x - reach(arch)), Math.min(half, x + reach(arch))], y = Y(arch) - 0.01;
    skin.face([[a, -y, arch], [b, -y, arch], [b, y, arch], [a, y, arch]], '#151617', [0, 0, -1]);
    for (const e of [1, -1]) {
      const top = x + e * reach(arch), low = x + e * reach(f);
      if (Math.abs(low) < half) skin.face([[top, -y, arch], [top, y, arch], [low, Y(f) - 0.01, f], [low, 0.01 - Y(f), f]], '#1f2022', [-e, 0, 0]);
    }
  }
  // equipment under the floor, between the bogies
  if (model.under) {
    const long = Math.min(...bogies.map(Math.abs)) - reach(f) - 0.15, n = Math.max(1, Math.round(long / 1.7));
    for (let i = 0; i < n; i++) box(geos, i % 2 ? '#2b2d2f' : UNDER, long * (2 * i / n - 1) + 0.08, long * (2 * (i + 1) / n - 1) - 0.08, 0.14 - w, w - 0.14, model.under + (i % 2 ? 0.1 : 0), f);
  }
  geos.push(skin.done());
  // the roof: equipment in boxes, and the pantographs
  for (const [x, length, high, wideness] of body.boxes ?? []) box(geos, '#6d7174', Math.max(-half + 0.2, x - length / 2), Math.min(half - 0.2, x + length / 2), -wideness, wideness, h - 0.02, h + high);
  for (const [x, kind] of body.gear ?? []) pantograph(geos, x, kind, h);
  return merged(geos);
}

// a wheel, its outside at y: the tread, the bright rim and the darker disc within, a little deeper
function wheel(skin, x, y, r, side) {
  const n = 14;
  const at = (i, R, Y) => { const t = (i + 0.5) * 2 * Math.PI / n; return [x + R * Math.cos(t), Y, r + R * Math.sin(t)]; };
  for (let i = 0; i < n; i++) {
    const p = at(i, r, y), q = at(i + 1, r, y);
    skin.face([p, q, at(i + 1, r, y - side * 0.13), at(i, r, y - side * 0.13)], '#7d8083', [p[0] + q[0] - 2 * x, 0, p[2] + q[2] - 2 * r]);
    skin.face([p, q, at(i + 1, r * 0.84, y - side * 0.015), at(i, r * 0.84, y - side * 0.015)], '#6d7073', [0, side, 0]);
  }
  skin.face(Array.from({ length: n }, (_, i) => at(i, r * 0.84, y - side * 0.015)), '#3d3f41', [0, side, 0]);
}

// One side of a train's bogie, outside its wheels: the frame, high over the axles and low between them, with the axle boxes, the air spring
// the car lies on and two dampers
function frame(geos, x, side, y, { base, r }, arch) {
  const along = [[base / 2 + 0.3, 0.12, 0.2], [base / 2, 0.14, 0.3], [base / 4 + 0.05, -0.1, 0.12]];
  const rings = [...along, ...along.map(([d, ...z]) => [-d, ...z]).reverse()].map(([d, z0, z1]) => rect(x + d, Math.min(y, y + side * 0.14), Math.max(y, y + side * 0.14), r + z0, r + z1));
  for (let i = 0; i + 1 < rings.length; i++) loft(geos, [rings[i], rings[i + 1]], { side: '#3a3d40', capA: i ? null : '#3a3d40', capB: i + 2 < rings.length ? null : '#3a3d40' });
  for (const e of [1, -1]) {
    tube(geos, '#55585b', [x + e * base / 2, y, r], [x + e * base / 2, y + side * 0.2, r], 0.15, 0.13, 6);
    bar(geos, '#6d7073', [x + e * (base / 4 + 0.02), y + side * 0.17, r], [x + e * (base / 4 - 0.12), y + side * 0.17, arch], 0.06);
  }
  tube(geos, '#26282a', [x, y + side * 0.07, r + 0.1], [x, y + side * 0.07, arch], 0.22, 0.22, 6);
}

// a locomotive's or coach's buffers beside its coupler
function buffers(geos, s, half) {
  for (const side of [1, -1]) {
    box(geos, DARK, s * (half - 0.35), s * (half + 0.2), side * 0.87 - 0.05, side * 0.87 + 0.05, 0.99, 1.09);
    box(geos, DARK, s * (half + 0.18), s * (half + 0.24), side * 0.87 - 0.24, side * 0.87 + 0.24, 0.87, 1.2);
  }
}

// A single-arm pantograph over x: raised to the wire with its knee behind ('up') or in front ('back') of it, or folded ('down')
function pantograph(geos, x, kind, h) {
  const s = kind === 'back' ? -1 : 1, foot = h + 0.16;
  box(geos, POLE, x - 0.7, x + 0.7, -0.45, 0.45, foot - 0.1, foot);
  for (const y of [-0.4, 0.4]) for (const e of [-0.6, 0.6]) box(geos, '#7a4a3a', x + e - 0.05, x + e + 0.05, y - 0.05, y + 0.05, h - 0.02, foot - 0.08);
  if (kind === 'down') {
    bar(geos, POLE, [x + 0.6, 0, foot + 0.05], [x - 0.8, 0, foot + 0.12], 0.08);
    for (const e of [-0.12, 0.12]) box(geos, POLE, x + 0.6 + e, x + 0.65 + e, -0.8, 0.8, foot + 0.14, foot + 0.18);
    return;
  }
  const knee = foot + (WIRE - foot) * 0.46, far = Math.min(1.35, 0.55 + 0.6 * (WIRE - foot));
  bar(geos, POLE, [x + s * 0.5, 0, foot], [x - s * far, 0, knee], 0.09);
  for (const y of [-1, 1]) bar(geos, POLE, [x - s * far, 0, knee], [x + s * 0.15, y * 0.32, WIRE - 0.06], 0.045);
  for (const e of [-0.16, 0.16]) {
    box(geos, '#2b2c2d', x + s * 0.15 + e - 0.025, x + s * 0.15 + e + 0.025, -0.55, 0.55, WIRE - 0.04, WIRE);
    for (const y of [-1, 1]) bar(geos, POLE, [x + s * 0.15 + e, y * 0.55, WIRE - 0.02], [x + s * 0.15 + e, y * 0.82, WIRE - 0.2], 0.035);
  }
}

// A coarse car body for when the tram or train is far off (transit.js): stacked boxes from the
// model's paint rows and window bands (lit at night), roof plate, flat bellows and end lamps.
export function coarseRailGeometry(base, body) {
  const model = { ...base, ...KINDS[body.kind] };
  const w = model.width / 2, h = model.height, f = model.floor, half = body.length / 2;
  const geos = [];
  const cabFront = body.cab === 'front' || body.cab === 'both', cabRear = body.cab === 'rear' || body.cab === 'both';
  const colorAt = (rows, z) => (rows.find(([top]) => z <= top) ?? rows.at(-1))[1];
  const bands = (model.windows ?? []).filter((r) => !r.outside).map((r) => r.z).sort((a, b) => a[0] - b[0]);
  const cuts = new Set([f, h]);
  for (const [z0, z1] of bands) { cuts.add(z0); cuts.add(z1); }
  for (const [top] of model.rows) if (top > f + 0.05 && top < h - 0.05) cuts.add(top);
  const zs = [...cuts].sort((a, b) => a - b);
  for (let i = 0; i + 1 < zs.length; i++) {
    const z0 = zs[i], z1 = zs[i + 1];
    if (z1 - z0 < 0.02) continue;
    const mid = (z0 + z1) / 2, win = (model.windows ?? []).find((r) => !r.outside && mid >= r.z[0] && mid <= r.z[1]);
    if (win) {
      const bandCol = win.band ?? colorAt(model.rows, mid);
      loft(geos, [rect(-half, -w, w, z0, z1), rect(half, -w, w, z0, z1)], {
        side: bandCol, sideLit: [1, 0, 0],
        capA: cabRear ? GLASS : bandCol, capB: cabFront ? GLASS : bandCol,
        capLit: cabFront || cabRear ? LIT : PLAIN,
      });
    } else {
      const col = colorAt(model.rows, mid);
      const capA = cabRear && model.nose?.rows ? colorAt(model.nose.rows, mid) : col;
      const capB = cabFront && model.nose?.rows ? colorAt(model.nose.rows, mid) : col;
      loft(geos, [rect(-half, -w, w, z0, z1), rect(half, -w, w, z0, z1)], { side: col, capA, capB });
    }
  }
  box(geos, model.roof, -half, half, -w + 0.08, w - 0.08, h - 0.04, h + 0.02);
  const gap = model.gap ?? 0, bellows = model.bellowsColours?.[0] ?? DARK;
  if (gap > 0) for (const sign of [1, -1]) {
    if (sign > 0 ? cabFront : cabRear) continue;
    box(geos, bellows, sign * half, sign * (half + gap / 2), -w + 0.1, w - 0.1, f + 0.1, h - 0.15);
  }
  const lampZ = Math.max(f + 0.3, 0.9);
  if (cabFront) box(geos, HEAD, half, half + 0.04, -w + 0.25, w - 0.25, lampZ, lampZ + 0.18, LAMP);
  if (cabRear) box(geos, TAIL, -half - 0.04, -half, -w + 0.25, w - 0.25, lampZ, lampZ + 0.18, LAMP);
  return merged(geos);
}
