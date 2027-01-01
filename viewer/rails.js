// The railway tracks (source/swissrails.py makes rails.bin and says its format): the ballast bed,
// the sleepers and the rails, along each track's line at the height the trains run on; and the
// trams' tracks in the street (rank STREET), only their grooved rails' tops, level with the street.
//
// Made cheap far off by the shaders:
// - the bed is a strip with sloping sides, in a photo of crushed stone (ambientCG Rocks006, CC0)
//   mapped in plan, so that two beds overlapping at a switch show the same stones; its mean is the
//   track area's colour (COVER.Bahn in build/ground.mjs), which the ground and the bridges' decks have under the beds
//   (build/beds.mjs), so from afar the bed is what they show there.
//   The sleepers are painted into it, box-filtered along the track, so that far off they become
//   their share of the colour instead of flickering stripes. Where two beds overlap (a switch), the
//   main line's is drawn over the siding's: each line is moved a little towards the camera by its
//   rank (`railBias`), which changes nothing on the screen but the depth.
// - the rails are their profile, widened to at least RAIL_PX pixels across and blended over
//   what lies below by the square root of their real share of that width, as the thin lines of the
//   street are (Persson's "phone-wire AA"): narrower than a pixel they would break into dashes.
//   Where their height is less than a pixel they are only their top and two slopes
//   down to the foot, which look the same. Farther off they fade to their real share and are left out (FAINT).
// - a street rail is a flat strip blended over whatever lies there (asphalt, paint, grass), its head, groove, lip and
//   joints averaged over each pixel in the shader. The ground under it is drawn simplified, by up to a pixel, and would
//   cover it here and there, more so from afar: so it is tested against the ground as if it lay LIFT m or LIFT_PX
//   pixels higher, whichever is more, while it is drawn where it is. It writes no depth, so nothing vanishes behind it.
// - within NEAR m of the camera the sleepers are also boxes standing 3 cm out of the ballast
//   (instanced), dissolving into the painted ones over the last FADE of that.
//
// The heights: the line is the top of the ballast as the scan sees it (the ground); the bed's top is
// BALLAST over it, as the scan's ground under the tracks is within 6 cm of the line in 95% of
// places; the sleepers 3 cm out of it, a pad of 1 cm and the rail on them: RAIL_TOP in all, which
// transit.py lifts the trains by.
import * as THREE from 'three';
import { warmMaterials, loadBinary, jsonHeader, pixelsPerMetre, plainPicture, DITHER } from './layer.js';
import { slice } from './slice.js';
import { beside, part, switches, tie } from './switches.js';

const BALLAST = 0.06;         // m, the bed's top over the line
const SLEEPER_OUT = 0.03;     // m out of the ballast
const PAD = 0.01;
const RAIL = { height: 0.172, head: 0.072, foot: 0.15, web: 0.017, headDepth: 0.05, footDepth: 0.012 };   // UIC 60
const RAIL_TOP = BALLAST + SLEEPER_OUT + PAD + RAIL.height;
const SPACING = 0.6;          // m from one sleeper to the next (SBB, concrete B 91)
const SLEEPER_WIDTH = 0.26;   // m along the track
const DUTY = SLEEPER_WIDTH / SPACING;
const SLEEPER_DEPTH = 0.2;    // m, of which SLEEPER_OUT shows
// by gauge (mm): the sleepers' length and the bed's top half-width; the sides go down 1 in 1.5
const GAUGE = { 1435: { sleeper: 2.6, bed: 1.65 }, 1000: { sleeper: 1.9, bed: 1.25 } };
const NARROW = 0.3;           // the size of the rails of a park's railway (200 mm), to a full one's
const SIDE = 0.75;            // m out from the bed's top edge to its foot, 0.5 m down
const STONES = 2.5;           // m, the photo of the stones across
// the photo's mean colour (linear), so that the bed's mean is the track area's in the ground
const STONES_MEAN = [0.1704, 0.1592, 0.1523];
const TRACK_AREA = '#817f7b'; // COVER.Bahn in build/ground.mjs
const SLEEPER = '#8d8a84';    // concrete, weathered
const STEEL = '#b7b4ae', RUST = '#5a4232';
const RAIL_PX = 1.2;
const NEAR = 60, FADE = 0.25;  // m within which the sleepers are boxes; the share of it they dissolve over
const MOVE = 6;               // m the camera moves before the boxes are placed again
const MAX_SLEEPERS = 12000;
const CHUNK = 2000;           // m, the squares the beds and rails are drawn by (culled by the camera)
// Rails thinner than a pixel are drawn stronger than their real share, or they would be lost at once. From FAINT[0] times
// widened that is taken back, until at FAINT[1] times (a pixel is 2 m) they have their real share, 3%, and can be left out.
// In aerial photos, too, only the beds show from there.
const FAINT = [4, 35];
const RAIL_GAIN = /* glsl */`
  float railGain(float widened) {
    return mix(sqrt(widened), 1.0, smoothstep(${Math.log2(FAINT[0]).toFixed(3)}, ${Math.log2(FAINT[1]).toFixed(3)}, log2(widened)));
  }`;
const farOf = (width) => FAINT[1] * width / RAIL_PX;   // m a pixel is large from which rails are left out
const BED_FAR = 2500;         // m beyond which track beds drop out (what is under them is as TRACK_AREA: build/beds.mjs)
const STREET = 2;             // the rank of a track in the street (source/swissrails.py)
// a park's small railway, a funicular's track on ballast with steel sleepers, and one on a steel frame, whose
// rails' tops are the line
const PARK = 3, HILL = 4, FRAME = 5;
const PARK_BED = [0.32, 0.12, 0.08];   // m: the small railway's bed from the middle to its edge, its side, its height
const STEEL_SLEEPER = '#6b4a3a', STEEL_DUTY = 0.6;   // rusty, and narrower than a concrete one (photos)
const STREET_UP = 0.005;      // m, its rails' tops over the line (the street's height there)
// a grooved rail, 60R2 (EN 14811): its running head 56 mm wide, the groove 36 mm, the lip the rest of 113 mm; round it
// a sealed joint, and the asphalt darkened by what the wheels leave (the last two by eye, from aerial photos)
const GROOVED = { head: 0.0558, groove: 0.0363, lip: 0.0207, joint: 0.018, stain: 0.09 };
const GROOVED_OUT = GROOVED.head + GROOVED.joint + GROOVED.stain;   // m from the running edge, away from the track's middle
const GROOVED_IN = GROOVED.groove + GROOVED.lip + GROOVED.joint + GROOVED.stain;   // and towards it
const POLISHED = '#b0b2b3', LIP = '#77736d', GROOVE = '#1d1c1b', JOINT = '#37373a', STAIN = '#383633';
const LIFT = 0.06, LIFT_PX = 2;   // m, px

function parse(buffer) {
  let { head, at } = jsonHeader(buffer, 'CRAL', 'rails');
  const first = new Uint32Array(buffer, at, head.lines + 1);
  at += 4 * (head.lines + 1);
  const meta = new Uint8Array(buffer, at, 2 * head.lines);
  at += 2 * head.lines + (-2 * head.lines & 3);
  const points = new Int32Array(buffer, at, 3 * head.points);
  at += 12 * head.points;
  return { head, first, meta, points, seen: new Uint8Array(buffer, at, head.points) };
}

// the rails across a track, as their middles' distance right of its line, and the bed's sizes
function layout(gauges, gauge) {
  const scale = (g) => (g < 500 ? NARROW : 1), middle = (g) => (g / 1000 + RAIL.head * scale(g)) / 2;
  if (gauge === 0xff) {
    // three rails: the narrow track shares the left rail of the wide one
    const wide = middle(gauges[0]), narrow = middle(gauges[1]);
    return { rails: [-wide, wide, -wide + 2 * narrow], scale: 1, ...GAUGE[gauges[0]] };
  }
  const g = gauges[gauge] ?? 1435;
  return { rails: [-middle(g), middle(g)], scale: scale(g), ...(GAUGE[g] ?? (g < 500 ? { sleeper: 0.45 } : GAUGE[1435])) };
}

// Across the rail, (right, up) from its foot. The steel top has its own
// vertices. The rusted faces share edges since the shader uses flat shading.
const R = RAIL, hw = R.head / 2, fw = R.foot / 2, ww = R.web / 2;
const TOP = [[-hw, R.height], [hw, R.height]];
const PROFILE = [
  ...TOP,
  [-hw, R.height], [hw, R.height],
  [-hw, R.height - R.headDepth], [hw, R.height - R.headDepth],
  [-ww, R.footDepth * 2], [ww, R.footDepth * 2],
  [-fw, 0], [fw, 0],
];
const SIDES = [[4, 2], [3, 5], [6, 4], [5, 7], [8, 6], [7, 9]], TOP_FACE = [[0, 1]];
const SLOPES = [[8, 2], [3, 9]];   // from the top straight to the foot, in the sides' place from afar

// A point's way to the right, coming in along d0 and going on along d1 (unit vectors): mitred at the
// bend, at most twice as far.
function mitre(right, i, d0, d1) {
  let tx = d0[0] + d1[0], ty = d0[1] + d1[1];
  const t = Math.hypot(tx, ty) || 1;
  tx /= t; ty /= t;
  const scale = 1 / Math.max(tx * d1[0] + ty * d1[1], 0.5);
  right[2 * i] = ty * scale;
  right[2 * i + 1] = -tx * scale;
}

// Each line's points as runs of seen segments, with each point's way to the right (mitred at a
// bend, at most twice as far) and the distance along the line.
function runs(data) {
  const { head, first, meta, points, seen } = data;
  const out = [];
  for (let l = 0; l < head.lines; l++) {
    let a = first[l];
    const end = first[l + 1];
    // the distance along the whole line, so that the sleepers keep their spacing through unseen parts
    let along = 0;
    const alongOf = new Float64Array(end - first[l]);
    for (let i = first[l] + 1; i < end; i++) {
      along += Math.hypot(points[3 * i] - points[3 * i - 3], points[3 * i + 1] - points[3 * i - 2]) / 100;
      alongOf[i - first[l]] = along;
    }
    while (a < end - 1) {
      if (!seen[a]) { a++; continue; }
      let b = a;
      while (b < end - 1 && seen[b]) b++;
      // points a..b
      const n = b - a + 1, p = new Float64Array(3 * n), right = new Float32Array(2 * n), dist = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        for (let k = 0; k < 3; k++) p[3 * i + k] = points[3 * (a + i) + k] / 100;
        dist[i] = alongOf[a + i - first[l]];
      }
      const dir = (i) => {
        const dx = p[3 * i + 3] - p[3 * i], dy = p[3 * i + 4] - p[3 * i + 1], d = Math.hypot(dx, dy) || 1;
        return [dx / d, dy / d];
      };
      for (let i = 0; i < n; i++) mitre(right, i, dir(Math.max(i - 1, 0)), dir(Math.min(i, n - 2)));
      out.push({ line: l, gauge: meta[2 * l], rank: meta[2 * l + 1], p, right, dist });
      a = b;
    }
  }
  joinEnds(out);
  return out;
}

// Where a run ends at the point another one goes on from (one OSM way into the next), both ends
// mitred to the bend between them, as within a run, rather than square to each their own.
const STRAIGHT_ON = Math.cos(20 * Math.PI / 180);
function joinEnds(runs) {
  // each end, with the way out of the run there
  const ends = new Map();
  for (const run of runs) {
    const { p, right } = run, n = run.dist.length;
    for (const [i, j] of [[0, 1], [n - 1, n - 2]]) {
      const dx = p[3 * i] - p[3 * j], dy = p[3 * i + 1] - p[3 * j + 1], d = Math.hypot(dx, dy);
      if (d < 1e-6) continue;
      const key = `${Math.round(p[3 * i] * 100)},${Math.round(p[3 * i + 1] * 100)}`;
      if (!ends.has(key)) ends.set(key, []);
      ends.get(key).push({ i, out: [dx / d, dy / d], right });
    }
  }
  for (const list of ends.values()) {
    if (list.length !== 2) continue;   // a switch: left as it is
    const [a, b] = list;
    if (a.out[0] * b.out[0] + a.out[1] * b.out[1] > -STRAIGHT_ON) continue;
    // each end, along its own run's way: from the other run into it, or out of it into the other
    for (const [e, o] of [[a, b], [b, a]]) {
      if (e.i === 0) mitre(e.right, 0, o.out, [-e.out[0], -e.out[1]]);
      else mitre(e.right, e.i, e.out, [-o.out[0], -o.out[1]]);
    }
  }
}

// the bias each line is drawn with: by rank, then a little by line, so that no two lines tie
const biasOf = (run) => (Math.max(2 - run.rank, 0) + ((run.line * 0.6180339887) % 1)) * 3e-5;

// A run's bed in parts: by a switch in short steps, with whose sleepers it has (switches.js).
function bedParts(run) {
  if (!run.ties) return [run];
  const from = run.dist[0], to = run.dist.at(-1), marks = new Set([from, to]);
  for (const t of run.ties) for (let d = Math.max(from, t.from); d < Math.min(to, t.to); d += 1) marks.add(d);
  for (const t of run.ties) { marks.add(Math.max(from, t.from)); marks.add(Math.min(to, t.to)); }
  const at = [...marks].sort((a, b) => a - b), out = [];
  for (let i = 0; i + 1 < at.length; i++) {
    if (at[i + 1] - at[i] < 0.02) continue;
    const middle = (at[i] + at[i + 1]) / 2, t = run.ties.find((t) => middle > t.from && middle < t.to);
    const reach = t?.none && { run: t.over, from: -Infinity, to: Infinity };
    out.push({ ...part(run, at[i], at[i + 1]), over: reach || null, long: !!t && !t.none });
  }
  return out;
}

// A run's rails, each as the parts of it that are there, and how wide each is along it (a blade's point).
function railParts(run, lay) {
  const whole = () => 1;
  if (run.single) return [{ ...run, middle: 0, thin: whole }];
  if (!run.rails) return lay.rails.map((middle) => ({ ...run, middle, thin: whole }));
  return run.rails.flatMap((parts, k) => parts.flatMap(([from, to, t0, t1]) => {
    const thin = (d) => Math.max(0.12, Math.min(1, t0 ? (d - from) / t0 : 1, t1 ? (to - d) / t1 : 1));
    const marks = [from, ...[from + t0, to - t1].filter((d) => d > from + 0.02 && d < to - 0.02).sort((a, b) => a - b), to];
    return marks.slice(1).map((d, i) => ({ ...part(run, marks[i], d), middle: lay.rails[k], thin }));
  }));
}

// The beds and the rails of the runs in one chunk. The rails' index has the sides, the tops and the slopes, one after
// the other: near by the first two are drawn, from afar the last two (`near` and `far`, as [start, count]).
function build(list, gauges) {
  const bed = { position: [], track: [], line: [], index: [] };
  const rail = { position: [], widen: [], steel: [], index: [] }, faces = [SIDES, TOP_FACE, SLOPES].map((list) => ({ list, index: [] }));
  const tops = { position: [], widen: [], across: [], index: [] }, grooves = [];
  const addRail = (lay, park, frame, { middle, p, right, dist, thin }) => {
    const start = rail.position.length / 3, n = dist.length;
    for (let k = 0; k < PROFILE.length; k++) {
      const [px, z] = PROFILE[k];
      const h = frame ? z - RAIL.height : park ? PARK_BED[2] + z * lay.scale : BALLAST + SLEEPER_OUT + PAD + z;
      for (let i = 0; i < n; i++) {
        const x = px * lay.scale * thin(dist[i]), r = middle + x;
        rail.position.push(p[3 * i] + right[2 * i] * r, p[3 * i + 1] + right[2 * i + 1] * r, p[3 * i + 2] + h);
        rail.widen.push(right[2 * i], right[2 * i + 1], x);
        rail.steel.push((k < TOP.length ? 1 : 0) + (lay.scale < 1 ? 10 : 0));
      }
    }
    for (const { list, index } of faces) for (const [left, right] of list) {
      for (let i = 0; i < n - 1; i++) {
        const a = start + left * n + i, b = start + right * n + i;
        index.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  };
  for (const run of list) {
    const lay = layout(gauges, run.gauge), bias = biasOf(run);
    const street = run.rank === STREET, park = run.rank === PARK, frame = run.rank === FRAME;
    // the bed: foot, top edge, top edge, foot
    if (!street && !frame && !run.single) {
      const [half, side, top, foot] = park ? [...PARK_BED, -0.1] : [lay.bed, SIDE, BALLAST, BALLAST - 0.5];
      const across = [-half - side, -half, half, half + side], up = [foot, top, top, foot];
      for (const { p, right, dist, over, long } of bedParts(run)) {
        const base = bed.position.length / 3;
        for (let i = 0; i < dist.length; i++) {
          // by a switch the sleepers reach under the track that leaves; under that one they are this one's
          const reach = long ? tie(run, dist[i]) ?? 0 : 0;
          const middle = over && beside(over.run, [p[3 * i], p[3 * i + 1]], over.from, over.to);
          for (let k = 0; k < 4; k++) {
            const x = p[3 * i] + right[2 * i] * across[k], y = p[3 * i + 1] + right[2 * i + 1] * across[k];
            bed.position.push(x, y, p[3 * i + 2] + up[k]);
            const at = over ? beside(over.run, [x, y], over.from, over.to) : { d: dist[i], off: across[k] };
            bed.track.push(at.d, at.off);
            const more = over ? (at.off * middle.off > 0 ? Math.abs(middle.off) : 0) : reach * across[k] > 0 ? Math.abs(reach) : 0;
            bed.line.push((run.rank === HILL ? -1 : 1) * (lay.sleeper / 2 + more), bias);
          }
          if (i) for (let k = 0; k < 3; k++) {
            const a = base + 4 * (i - 1) + k, b = a + 4;
            bed.index.push(a, a + 1, b, b, a + 1, b + 1);
          }
        }
      }
    }
    if (street) {
      // each rail's strip twice, the second for its groove, over all the others' heads: where tracks cross or part,
      // the grooves run through
      for (const { middle, p, right, dist } of railParts(run, lay)) {
        const out = Math.sign(middle), edge = middle - out * RAIL.head / 2;
        for (const groove of [0, 1]) {
          const base = tops.position.length / 3;
          for (let i = 0; i < dist.length; i++) for (const x of [GROOVED_OUT, -GROOVED_IN]) {
            const r = edge + out * x;
            tops.position.push(p[3 * i] + right[2 * i] * r, p[3 * i + 1] + right[2 * i + 1] * r, p[3 * i + 2] + STREET_UP);
            tops.widen.push(right[2 * i] * out, right[2 * i + 1] * out);
            tops.across.push(x, groove);
          }
          for (let i = 0; i + 1 < dist.length; i++) {
            const a = base + 2 * i;
            (groove ? grooves : tops.index).push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
          }
        }
      }
      continue;
    }
    // One strip along the run for each profile vertex.
    for (const partRun of railParts(run, lay)) addRail(lay, park, frame, partRun);
  }
  const [sides, top, slopes] = faces.map((f) => f.index);
  const geometry = (attrs, sizes, indexParts) => {
    const total = indexParts.reduce((s, p) => s + p.length, 0);
    if (!total) return null;
    const g = new THREE.BufferGeometry();
    let posArr;
    for (const [name, size] of sizes) {
      const Arr = name === 'steel' ? Uint8Array : Float32Array;
      const arr = new Arr(attrs[name]);
      if (name === 'position') posArr = arr;
      g.setAttribute(name, new THREE.BufferAttribute(arr, size));
    }
    const IndexArr = posArr.length / 3 > 65535 ? Uint32Array : Uint16Array;
    const idx = new IndexArr(total);
    let at = 0;
    for (const partIdx of indexParts) { idx.set(partIdx, at); at += partIdx.length; }
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    // exact same bounding sphere as BufferGeometry.computeBoundingSphere without per-vertex Vector3 calls
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < posArr.length; i += 3) {
      const x = posArr[i], y = posArr[i + 1], z = posArr[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
    let r2 = 0;
    for (let i = 0; i < posArr.length; i += 3) {
      const dx = posArr[i] - cx, dy = posArr[i + 1] - cy, dz = posArr[i + 2] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2) r2 = d2;
    }
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), Math.sqrt(r2));
    return g;
  };
  return {
    bed: geometry(bed, [['position', 3], ['track', 2], ['line', 2]], [bed.index]),
    rail: geometry(rail, [['position', 3], ['widen', 3], ['steel', 1]], [sides, top, slopes]),
    near: [0, sides.length + top.length],
    far: [sides.length, top.length + slopes.length],
    street: geometry(tops, [['position', 3], ['widen', 2], ['across', 2]], [tops.index, grooves]),
  };
}

// What all the materials share: lit as the city's ground, curved with the earth, the haze and
// the rest the caller adds (`extend`, as layer 'ground'), and the bias towards the camera.
function material(name, { shade, extend }, setup) {
  const m = new THREE.MeshLambertMaterial({ flatShading: true });
  m.customProgramCacheKey = () => name;
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nfloat railBias = 0.0;');
    setup(shader);
    shade(shader);
    // after the earth's curve (curveProjection writes this line): moved towards the camera, the same
    // on the screen
    const project = 'gl_Position = projectionMatrix * mvPosition;';
    if (!shader.vertexShader.includes(project)) console.warn(`rails: no '${project}' in ${name}'s shader: no switch priority`);
    shader.vertexShader = shader.vertexShader.replace(project, `mvPosition.xyz *= 1.0 - railBias;\n${project}`);
    extend?.(shader, 'ground');
  };
  return m;
}

// a periodic pulse of `duty` of each period, averaged over `w` periods (a box filter)
const PULSE = /* glsl */`
  float railPulse(float x, float duty, float w) {
    w = max(w, 1e-4);
    float a = x - 0.5 * w, b = x + 0.5 * w;
    float fa = floor(a) * duty + min(fract(a), duty), fb = floor(b) * duty + min(fract(b), duty);
    return clamp((fb - fa) / w, 0.0, 1.0);
  }`;

function bedMaterial(stones, context) {
  const mean = new THREE.Color(TRACK_AREA);
  const scale = new THREE.Vector3(mean.r / STONES_MEAN[0], mean.g / STONES_MEAN[1], mean.b / STONES_MEAN[2]);
  return material('rails-bed', context, (shader) => {
    Object.assign(shader.uniforms, { railStones: { value: stones }, railScale: { value: scale }, railSleeper: { value: new THREE.Color(SLEEPER) },
      railRust: { value: new THREE.Color(RUST) }, railSteelSleeper: { value: new THREE.Color(STEEL_SLEEPER) } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec2 track, line;
        varying vec2 vRailPlan, vRailTrack;
        varying float vRailHalf, vRailHill;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRailPlan = position.xy / ${STONES.toFixed(2)};
        vRailTrack = track;
        vRailHalf = abs(line.x);
        vRailHill = line.x < 0.0 ? 1.0 : 0.0;
        railBias = line.y;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D railStones;
        uniform vec3 railScale, railSleeper, railRust;
        varying vec2 vRailPlan, vRailTrack;
        varying float vRailHalf, vRailHill;
        uniform vec3 railSteelSleeper;
        ${PULSE}`)
      .replace('#include <color_fragment>', `
        vec3 stones = texture2D(railStones, vRailPlan).rgb * railScale;
        // the sleepers: SLEEPER_WIDTH of each SPACING along, the sleeper's length across
        float along = vRailTrack.x / ${SPACING.toFixed(2)};
        float duty = ${DUTY.toFixed(4)} * mix(1.0, ${STEEL_DUTY.toFixed(2)}, vRailHill);
        float sleeper = railPulse(along - 0.5 * (${DUTY.toFixed(4)} - duty), duty, fwidth(along));
        float aa = max(fwidth(vRailTrack.y), 0.01);
        sleeper *= 1.0 - smoothstep(vRailHalf - aa, vRailHalf + aa, abs(vRailTrack.y));
        // brake dust and rust between the sleepers, darkest along the rails
        float rails = 1.0 - smoothstep(vRailHalf - 0.6, vRailHalf, abs(vRailTrack.y));
        stones = mix(stones, stones * railRust / 0.12, 0.35 * rails);
        diffuseColor.rgb = mix(stones, mix(railSleeper, railSteelSleeper, vRailHill), sleeper);`);
  });
}

function railMaterial(context, viewport) {
  const m = material('rails-rail', context, (shader) => {
    Object.assign(shader.uniforms, { railSteel: { value: new THREE.Color(STEEL) }, railRustColour: { value: new THREE.Color(RUST) },
      railViewport: viewport });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 widen;
        attribute float steel;
        uniform float railViewport;
        varying float vRailSteel, vRailShare;${RAIL_GAIN}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        // a pixel's size here, and the rail widened to RAIL_PX of them across
        float railPixel = 2.0 * max(-(modelViewMatrix * vec4(position, 1.0)).z, 1e-3) / (projectionMatrix[1][1] * railViewport);
        float railNarrow = steel > 9.5 ? ${NARROW.toFixed(2)} : 1.0;   // a small railway's
        float railWiden = max(1.0, ${RAIL_PX.toFixed(2)} * railPixel / (${RAIL.head.toFixed(3)} * railNarrow));
        transformed.xy += widen.xy * widen.z * (railWiden - 1.0);
        vRailShare = railGain(railWiden) / railWiden;
        vRailSteel = mod(steel, 10.0);
        railBias = 1e-4;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec3 railSteel, railRustColour;
        varying float vRailSteel, vRailShare;`)
      .replace('#include <color_fragment>', `
        // 0 rust, 1 steel, blended over what lies below: not ballast everywhere, as on a bridge without its bed far off
        diffuseColor = vec4(mix(railRustColour, railSteel, vRailSteel), vRailShare);`);
  });
  m.transparent = true;
  m.forceSinglePass = true;
  m.side = THREE.DoubleSide;   // the profile's faces aren't wound alike
  return m;
}

// The rails in the street: `across` is m from the running edge, > 0 over the head and < 0 over the groove, and
// whether the strip is the groove's.
function streetMaterial(context, viewport) {
  const f = (x) => x.toFixed(4), G = GROOVED, inner = G.groove + G.lip;
  const m = material('rails-street', context, (shader) => {
    const colours = { railPolished: POLISHED, railLip: LIP, railGroove: GROOVE, railJoint: JOINT, railStain: STAIN };
    for (const [name, colour] of Object.entries(colours)) shader.uniforms[name] = { value: new THREE.Color(colour) };
    shader.uniforms.railViewport = viewport;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec2 widen, across;
        uniform float railViewport;
        varying float vRailAcross, vRailGroove, vRailGain;
        varying vec3 vRailUp;${RAIL_GAIN}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 railEye = (modelViewMatrix * vec4(position, 1.0)).xyz;
        float railPixel = 2.0 * max(-railEye.z, 1e-3) / (projectionMatrix[1][1] * railViewport);
        // at least RAIL_PX pixels of the rail's own width, and stronger by railGain
        float railWiden = max(1.0, ${RAIL_PX.toFixed(2)} * railPixel / ${f(G.head + inner)});
        transformed.xy += widen * across.x * (railWiden - 1.0);
        vRailAcross = across.x * railWiden;
        vRailGroove = across.y;
        vRailGain = railGain(railWiden);
        vRailUp = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));
        float railRise = max(dot(vRailUp, normalize(-railEye)), 0.06);
        railBias = min(max(${LIFT.toFixed(2)}, ${LIFT_PX.toFixed(1)} * railPixel) / (railRise * length(railEye)), 0.1);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec3 railPolished, railLip, railGroove, railJoint, railStain;
        varying float vRailAcross, vRailGroove, vRailGain;
        varying vec3 vRailUp;
        // the share of a pixel w m wide that lies from a to b
        float railCover(float a, float b, float w) {
          return clamp((min(b, vRailAcross + 0.5 * w) - max(a, vRailAcross - 0.5 * w)) / w, 0.0, 1.0);
        }`)
      .replace('#include <color_fragment>', `
        float railW = max(fwidth(vRailAcross), 1e-4);
        vec4 railSum = vec4(0.0);
        if (vRailGroove > 0.5) {
          railSum = vec4(railGroove, 1.0) * railCover(${f(-G.groove)}, 0.0, railW);
        } else {
          // the wheels polish the head, most along its middle, and more light comes off it seen flat
          float railFlat = pow(1.0 - abs(dot(normalize(vViewPosition), vRailUp)), 3.0);
          float railWorn = 1.0 - 0.35 * smoothstep(0.3, 1.0, abs(vRailAcross / ${f(G.head / 2)} - 1.0)) * step(railW, ${f(G.head)});
          railSum += vec4(railPolished * railWorn * (1.0 + 0.5 * railFlat), 1.0) * railCover(0.0, ${f(G.head)}, railW);
          railSum += vec4(railLip, 1.0) * railCover(${f(-inner)}, ${f(-G.groove)}, railW);
          railSum += vec4(railJoint, 1.0) * 0.95 * (railCover(${f(G.head)}, ${f(G.head + G.joint)}, railW) + railCover(${f(-inner - G.joint)}, ${f(-inner)}, railW));
          float railAway = max(vRailAcross - ${f(G.head + G.joint)}, ${f(-inner - G.joint)} - vRailAcross) / ${f(G.stain)};
          railSum += vec4(railStain, 1.0) * 0.5 * (1.0 - clamp(railAway, 0.0, 1.0)) * (railCover(${f(G.head + G.joint)}, ${f(GROOVED_OUT)}, railW)
            + railCover(${f(-GROOVED_IN)}, ${f(-inner - G.joint)}, railW));
        }
        diffuseColor = vec4(railSum.rgb / max(railSum.a, 1e-4), min(railSum.a * vRailGain, 1.0));`);
  });
  m.transparent = true;
  m.depthWrite = false;
  m.side = THREE.DoubleSide;
  m.forceSinglePass = true;   // or the heads of one rail would cover the grooves of the other
  return m;
}

function sleeperMaterial(context, near) {
  const m = material('rails-sleepers', context, (shader) => {
    Object.assign(shader.uniforms, { railNear: near });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vRailFar;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRailFar = length((modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float railNear;\nvarying float vRailFar;${DITHER}`)
      .replace('void main() {', `void main() {
        float railKeep = 1.0 - smoothstep(railNear * ${(1 - FADE).toFixed(2)}, railNear, vRailFar);
        if (railKeep < 1.0 && cityDither() >= railKeep) discard;`);
  });
  return m;
}

// `after`, if given, is waited for before the tracks are downloaded and built (a second of a phone's
// main thread).
export function createRails({ url, frame, query = '', shade, extend, invalidate, after }) {
  const group = new THREE.Group();
  group.name = 'rails';
  group.matrixAutoUpdate = false;
  const viewport = { value: 1000 }, near = { value: NEAR };
  // the stones before anything is drawn with them, which would be black until they came, or their
  // mean colour if they fail
  const stonesLoaded = Promise.resolve(after)
    .then(() => new THREE.ImageLoader().loadAsync(new URL('textures/rails-ballast.jpg', import.meta.url).href))
    .catch(() => {
      console.warn('no picture of the ballast: drawn in a plain colour');
      return plainPicture(new THREE.Color(...STONES_MEAN).getStyle());
    });
  const stones = new THREE.Texture();
  stones.colorSpace = THREE.SRGBColorSpace;
  stones.wrapS = stones.wrapT = THREE.RepeatWrapping;
  stones.anisotropy = 8;
  const context = { shade, extend };
  const materials = { bed: bedMaterial(stones, context), rail: railMaterial(context, viewport), street: streetMaterial(context, viewport), sleeper: sleeperMaterial(context, near) };

  // the boxes, placed again as the camera moves
  const box = new THREE.BoxGeometry(1, SLEEPER_WIDTH, SLEEPER_DEPTH);
  box.translate(0, 0, BALLAST + SLEEPER_OUT - SLEEPER_DEPTH / 2);
  const sleepers = new THREE.InstancedMesh(box, materials.sleeper, MAX_SLEEPERS);
  sleepers.name = 'rails: sleepers';
  const concrete = new THREE.Color(SLEEPER), steelSleeper = new THREE.Color(STEEL_SLEEPER);
  sleepers.setColorAt(0, concrete);   // before its shader is compiled
  sleepers.count = 0;
  sleepers.visible = false;
  sleepers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  sleepers.frustumCulled = false;
  sleepers.userData.outside = true;
  group.add(sleepers);

  const retire = warmMaterials(group, [materials.bed, materials.rail, materials.street]);

  let cells = null, gauges = null, dirty = true;   // cells once the tracks are drawn
  const chunkMeshes = [];
  const loaded = Promise.all([Promise.resolve(after).then(() => loadBinary(url + query)), stonesLoaded]).then(async ([buffer, picture]) => {
    stones.image = picture;
    stones.needsUpdate = true;
    const data = parse(buffer), segments = new Map();
    gauges = data.head.gauges;
    if (Math.abs(data.head.railTop - RAIL_TOP) > 1e-3)
      console.warn(`rails.bin lifts the trains by ${data.head.railTop} m, rails.js builds the rails to ${RAIL_TOP.toFixed(3)} m`);
    group.matrix.copy(frame).multiply(new THREE.Matrix4().makeTranslation(data.head.origin[0], data.head.origin[1], 0));
    inverse.copy(group.matrix).invert();
    const all = runs(data);
    await slice();
    // the switches, but for the trams' in the street, whose grooves run through each other, and dual-gauge ones
    const taken = (run) => run.rank !== STREET && run.rank !== FRAME && run.gauge !== 0xff;
    const single = switches(all, (run) => layout(gauges, run.gauge), taken);
    await slice();
    // by chunk, of each run's first point, and the runs' segments in a grid for the sleepers
    const chunks = new Map();
    const combined = [...all, ...single];
    for (let r = 0; r < combined.length; r++) {
      if ((r & 63) === 0) await slice();
      const run = combined[r];
      const key = `${Math.floor(run.p[0] / CHUNK)},${Math.floor(run.p[1] / CHUNK)}`;
      if (!chunks.has(key)) chunks.set(key, []);
      chunks.get(key).push(run);
      if (run.single) continue;
      for (let i = 0; i + 1 < run.dist.length; i++) {
        const segment = { run, i };
        const x0 = Math.min(run.p[3 * i], run.p[3 * i + 3]), x1 = Math.max(run.p[3 * i], run.p[3 * i + 3]);
        const y0 = Math.min(run.p[3 * i + 1], run.p[3 * i + 4]), y1 = Math.max(run.p[3 * i + 1], run.p[3 * i + 4]);
        for (let cx = Math.floor(x0 / NEAR); cx <= Math.floor(x1 / NEAR); cx++)
          for (let cy = Math.floor(y0 / NEAR); cy <= Math.floor(y1 / NEAR); cy++) {
            const k = `${cx},${cy}`;
            if (!segments.has(k)) segments.set(k, []);
            segments.get(k).push(segment);
          }
      }
    }
    // a chunk at a time, letting frames through (slice.js), and drawn once all are built
    const meshes = [];
    for (const [key, list] of chunks) {
      await slice();
      const { bed, rail, near, far, street } = build(list, gauges);
      const make = (geometry, m, part) => {
        if (!geometry) return null;
        const mesh = new THREE.Mesh(geometry, m);
        mesh.name = `rails: ${part} ${key}`;
        mesh.userData.outside = true;
        meshes.push(mesh);
        return mesh;
      };
      const bedMesh = make(bed, materials.bed, 'bed');
      const railMesh = make(rail, materials.rail, 'rails');
      const streetMesh = make(street, materials.street, 'street');
      const box = new THREE.Box3();
      const own = [bedMesh, railMesh, streetMesh].filter(Boolean);
      own.forEach((m, i) => {
        m.geometry.computeBoundingBox();
        if (i) box.union(m.geometry.boundingBox); else box.copy(m.geometry.boundingBox);
      });
      chunkMeshes.push({ bed: bedMesh, rail: railMesh, near, far, street: streetMesh, box });
    }
    group.add(...meshes);
    group.updateMatrixWorld(true);
    cells = segments;
    dirty = true;
    invalidate?.();
  });

  // the sleepers within NEAR of the camera, as boxes
  const inverse = new THREE.Matrix4(), camLocal = new THREE.Vector3(), placedAt = new THREE.Vector3(Infinity, 0, 0);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), t = new THREE.Vector3(), zAxis = new THREE.Vector3(0, 0, 1);
  function place() {
    const found = [];
    const cx = Math.floor(camLocal.x / NEAR), cy = Math.floor(camLocal.y / NEAR), seen = new Set();
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const segment of cells.get(`${cx + dx},${cy + dy}`) ?? []) {
        if (seen.has(segment)) continue;
        seen.add(segment);
        const { run, i } = segment;
        if (run.rank === STREET || run.rank === PARK || run.rank === FRAME) continue;
        const { p, dist } = run, lay = layout(gauges, run.gauge);
        const ax = p[3 * i], ay = p[3 * i + 1], bx = p[3 * i + 3], by = p[3 * i + 4];
        const len = dist[i + 1] - dist[i];
        if (len < 1e-3) continue;
        // the part of the segment within NEAR of the camera, in plan
        const ux = (bx - ax) / len, uy = (by - ay) / len;
        const along = (camLocal.x - ax) * ux + (camLocal.y - ay) * uy;
        const off = Math.abs((camLocal.x - ax) * uy - (camLocal.y - ay) * ux);
        if (off > NEAR || Math.abs(camLocal.z - (p[3 * i + 2] + p[3 * i + 5]) / 2) > NEAR) continue;
        const half = Math.sqrt(NEAR * NEAR - off * off);
        const from = Math.max(0, along - half), to = Math.min(len, along + half);
        // the sleepers' middles, as the bed paints them: (k + DUTY / 2) * SPACING along the line
        for (let k = Math.ceil((dist[i] + from) / SPACING - DUTY / 2); (k + DUTY / 2) * SPACING <= dist[i] + to; k++) {
          const d = (k + DUTY / 2) * SPACING - dist[i], f = d / len;
          const x = ax + (bx - ax) * f, y = ay + (by - ay) * f, z = p[3 * i + 2] + (p[3 * i + 5] - p[3 * i + 2]) * f;
          const reach = tie(run, dist[i] + d);
          if (reach === null) continue;   // another track's sleepers, by a switch
          found.push([(x - camLocal.x) ** 2 + (y - camLocal.y) ** 2, x + uy * reach / 2, y - ux * reach / 2, z, Math.atan2(uy, ux) + Math.PI / 2,
            lay.sleeper + Math.abs(reach), run.rank === HILL]);
        }
      }
    }
    if (found.length > MAX_SLEEPERS) found.sort((a, b) => a[0] - b[0]).length = MAX_SLEEPERS;
    found.forEach(([, x, y, z, turn, length, hill], n) => {
      sleepers.setColorAt(n, hill ? steelSleeper : concrete);
      sleepers.setMatrixAt(n, m4.compose(t.set(x, y, z), q.setFromAxisAngle(zAxis, turn), s.set(length, hill ? STEEL_DUTY : 1, 1)));
    });
    sleepers.count = found.length;
    sleepers.visible = found.length > 0;
    if (found.length) {
      sleepers.instanceMatrix.clearUpdateRanges();
      sleepers.instanceMatrix.addUpdateRange(0, 16 * found.length);
      sleepers.instanceMatrix.needsUpdate = true;
      sleepers.instanceColor.needsUpdate = true;
    }
    sleepers.boundingSphere = null;   // for raycasts, made again from where they are now
  }

  return {
    group,
    loaded,
    // the materials of what lies on the ground
    lit: [materials.bed, materials.rail, materials.street],
    // before each frame, with the camera's matrices up to date
    update(camera, height, moved = true) {
      retire();
      if (!cells || (!moved && !dirty)) return;
      dirty = false;
      viewport.value = height;
      camLocal.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(inverse);
      const pixels = pixelsPerMetre(camera, height), detail = RAIL.height * pixels;
      for (const c of chunkMeshes) {
        const d = c.box.distanceToPoint(camLocal);
        if (c.bed) c.bed.visible = d < BED_FAR;
        if (c.rail) {
          c.rail.visible = d < farOf(RAIL.head) * pixels;
          c.rail.geometry.setDrawRange(...(d < detail ? c.near : c.far));
        }
        if (c.street) c.street.visible = d < farOf(GROOVED.head + GROOVED.groove + GROOVED.lip) * pixels;
      }
      if (camLocal.distanceTo(placedAt) > MOVE) {
        placedAt.copy(camLocal);
        place();
      }
    },
  };
}
