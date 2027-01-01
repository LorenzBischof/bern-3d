// The trams, buses and trains of the city, where the timetable has them at the time the viewer
// shows (source/transit.py makes the file and says its format). Each trip runs
// along its way between its stops: it waits at each stop, starts and brakes evenly, and keeps to
// the timetable's times at the stops. Every body of every vehicle follows the way on its own, so
// a tram bends round a curve. All of them are one BatchedMesh, one draw call.
//
// `update(clock)`, before each frame: clock is { date: 'YYYY-MM-DD', seconds after midnight,
// live }. Live, the vehicles move on by themselves, and update says so while any is in view; given
// the picture's height too, in its pixels, only once that shows (STEP).
import * as THREE from 'three';
import { loadBinary, jsonHeader, pixelsPerMetre } from './layer.js';
import { outdoors, outdoorsLit } from './city.js';
import { createSteam } from './steam.js';
import { vehicle, LEAF, PART, GEAR, SIGN_ASPECT, SIGN_NUMBER } from './vehicles.js';
import { tripPattern, tripDuration, successors, distanceAt, phase, pointAt } from './transit-motion.js';
import { busPoses, stopBlinker } from './bus-motion.js';
import { railPoses } from './rail-motion.js';
import { slice } from './slice.js';

const VERSION = '';          // set by build/page.sh, as in city.js
const COARSE = 0.3;          // px a metre is large, from which down a vehicle is its coarse body: narrower than a pixel
const STEP = 0.5;            // px a vehicle or its doors move before a new picture: less can't be seen, so far off
                             // half the frames do, and close by it is still every one
const LAMPS = 4;             // px a metre is large, from which blinkers and brake lights call for one
// Under frame pressure while the camera moves, defer transit simulation ticks up to this interval
// so camera motion stays smooth; during normal frames vehicles advance every frame.
const DEFER_STEP_S = 0.1;
const MAX_INSTANCES = 3000;
// of the models, and their triangles' corners, which tools/vehicles.test.mjs counts: with one that doesn't fit there are no vehicles at all
export const MAX_VERTICES = 240000, MAX_INDICES = 700000;

// 2D world-space light grid (Forward+ in XZ) for vehicle headlights at night: an RGBA8 grid
// holds up to 4 headlight indices per cell, and a 256×2 RGBA32F table holds each light's
// world origin, range, forward direction and strength (8 KB). Skipped completely by day (hlStrength = 0).
const HL_GRID = 256;
const HL_MAX = 255;
const HL_CELL_MIN = 8;       // m minimum cell width (covers >= 2048 m, bounds cells per beam)
const BEAM = {
  bus: { range: 24, power: 1.05 },
  tram: { range: 28, power: 1.15 },
  rail: { range: 40, power: 1.4 },
};

const hlGridData = new Uint8Array(HL_GRID * HL_GRID * 4);
const hlGridTex = new THREE.DataTexture(hlGridData, HL_GRID, HL_GRID, THREE.RGBAFormat, THREE.UnsignedByteType);
hlGridTex.needsUpdate = true;

const hlLightData = new Float32Array((HL_MAX + 1) * 2 * 4);
const hlLightTex = new THREE.DataTexture(hlLightData, HL_MAX + 1, 2, THREE.RGBAFormat, THREE.FloatType);
hlLightTex.needsUpdate = true;

export const headlightLook = {
  hlGrid: { value: hlGridTex },
  hlLights: { value: hlLightTex },
  hlBounds: { value: new THREE.Vector4(0, 0, 0, HL_GRID) },
  hlStrength: { value: 0 },
};

const HEADLIGHT_GLSL = /* glsl */`
  uniform sampler2D hlGrid;
  uniform sampler2D hlLights;
  uniform vec4 hlBounds;
  uniform float hlStrength;
  vec3 evalHeadlight(int idx, vec3 p, vec3 n) {
    vec4 p0 = texelFetch(hlLights, ivec2(idx, 0), 0);
    vec4 p1 = texelFetch(hlLights, ivec2(idx, 1), 0);
    vec3 rel = p - p0.xyz;
    float range = p0.w;
    float along = dot(rel, p1.xyz);
    if (along <= -0.15 || along >= range) return vec3(0.0);
    vec3 perp = rel - p1.xyz * along;
    float dy = perp.y;
    if (dy > 2.2 + along * 0.14 || dy < -3.0 - along * 0.12) return vec3(0.0);
    float latSq = max(dot(perp, perp) - dy * dy, 0.0);
    // Bright driving core + soft feathered spill across the ~0.7 m lamp spacing
    float latEff = max(0.0, sqrt(latSq) - 0.35);
    float halfW = 1.25 + along * 0.44;
    if (latEff >= halfW) return vec3(0.0);
    float u = latEff / halfW;
    float w = 1.0 - u * u;
    float w2 = w * w;
    float horiz = 0.55 * w2 * w2 + 0.45 * w2;
    // Dipped vertical beam: lights the road/tracks and lower walls ahead, cuts off above and below bridges
    float vert = smoothstep(-3.0 - along * 0.12, -1.1 - along * 0.04, dy)
               * (1.0 - smoothstep(0.6 + along * 0.06, 2.2 + along * 0.14, dy));
    float t = along / range;
    float distFade = 1.0 - t * t;
    distFade = distFade * distFade * smoothstep(-0.15, 1.1, along) / (1.0 + 0.065 * along);
    // Slightly lifted normal-angle reference so grazing asphalt stays legible out to 20–35 m
    vec3 toLight = normalize((p0.xyz + vec3(0.0, 1.0, 0.0)) - p);
    float ndl = max(dot(n, toLight), 0.0);
    return vec3(1.0, 0.90, 0.72) * (p1.w * horiz * vert * distFade * ndl);
  }
  vec3 vehicleHeadlightIrradiance(vec3 p, vec3 nRaw) {
    vec2 g = (p.xz - hlBounds.xy) * hlBounds.z;
    if (g.x < 0.0 || g.y < 0.0 || g.x >= hlBounds.w || g.y >= hlBounds.w) return vec3(0.0);
    ivec4 ids = ivec4(texelFetch(hlGrid, ivec2(g), 0) * 255.0 + 0.5);
    if (ids.x == 0) return vec3(0.0);
    vec3 n = normalize(nRaw);
    vec3 sum = evalHeadlight(ids.x - 1, p, n);
    if (ids.y > 0) sum += evalHeadlight(ids.y - 1, p, n);
    if (ids.z > 0) sum += evalHeadlight(ids.z - 1, p, n);
    if (ids.w > 0) sum += evalHeadlight(ids.w - 1, p, n);
    return sum * hlStrength;
  }`;

// Adds vehicle headlight illumination to any outdoor MeshLambertMaterial that provides a world-space
// position varying `worldVar` (before earth curvature; a viewer that embeds the city can name its
// own). Zero cost by day (hlStrength == 0).
export function vehicleHeadlights(shader, worldVar = 'vCityWorld') {
  Object.assign(shader.uniforms, headlightLook);
  const normalExpr = worldVar === 'vCityWorld' && shader.fragmentShader.includes('vec3 cityN =')
    ? 'cityN' : '(vec4(geometryNormal, 0.0) * viewMatrix).xyz';
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${HEADLIGHT_GLSL}`)
    .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      if (hlStrength > 0.0) {
        reflectedLight.directDiffuse += vehicleHeadlightIrradiance(${worldVar}, ${normalExpr}) * diffuseColor.rgb;
      }`);
}

function parse(buffer) {
  let { head, at } = jsonHeader(buffer, 'CTRN', 'transit');
  const take = (Type, n) => { const a = new Type(buffer, at, n); at += n * Type.BYTES_PER_ELEMENT; return a; };
  const words = Math.ceil(head.days / 32);
  const t = {
    head,
    calendars: take(Uint32Array, head.calendars * words), words,
    hopFirst: take(Uint32Array, head.hops + 1),
    points: take(Int32Array, head.points * 3),
  };
  t.seen = new Uint8Array(buffer, at, head.points);
  at += head.points + (-head.points & 3);
  t.stopFirst = take(Uint32Array, head.patterns + 1);
  t.stopHop = take(Uint32Array, head.stops);
  t.stopTimes = take(Int32Array, head.stops * 2);
  t.patMeta = take(Uint16Array, head.patterns * 2);
  t.trips = take(Int32Array, head.trips * 4);
  return t;
}

// The vehicles' material: lit by the sun, the sky and the street lamps as the city is (`outdoorsLit`), bent down
// with the earth's curve (`curveProjection` in city.js), and extended with the city's rain veil and
// haze (`extend`).
// The side windows (`lit`.x, vehicles.js) are glass in panes PANE m long between pillars in the
// band's colour, lit from inside at night; lamps (`lit`.y) glow in their colour, by day a little;
// cab windscreens (`lit`.z) glow warmly at night without side pillars.
//
// Each instance's state is two texels of `vehicleState` (as the batch's own matrices). The second is for a bus's
// body: how far the ones ahead and behind are turned against it, and its front wheels (busPoses). The first: x how far its
// doors are open (0 to 1), y its blinkers (1 left, 2 right), z whether it brakes, w the row of
// its destination in `signs` + 1 (0: none). A Gurtenbahn's car: how far its doors on the right are open, and
// on the left, and whether it runs. A steam locomotive's: w the m it has run, which turn its wheels. The vertices' `part` (vehicles.js) say what follows it:
// the door leaves that open (a tram's or bus's on the right) move out by 7 cm, then apart by their share (part.y) of LEAF; blinkers
// flash with `blink`,
// the rear lamps brighten while it brakes, and the displays show their row of `signs`.
const PANE = 1.4, PILLAR = 0.16;
const GLASS = new THREE.Color('#1d2228'), INSIDE = new THREE.Color('#ffe8c8').multiplyScalar(0.22);
const STATE_WIDTH = 64;
const SIGN_COLS = 8, SIGN_H = 48, SIGN_W = SIGN_H * SIGN_ASPECT;
function material(look, extend) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  m.defines = { TREE_SHADOWS: '' };
  m.customProgramCacheKey = () => (extend ? 'transit-city' : 'transit');
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { glass: { value: GLASS }, inside: { value: INSIDE } }, look);
    // lit by the sky and the street lamps as the buildings are, not by the sun alone, or their shaded sides are black
    outdoorsLit(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float night, blink;
        uniform vec3 glass, inside;
        uniform sampler2D signs;
        varying vec3 vLit;
        varying float vAlong;
        varying vec3 vPart;
        flat varying vec4 vState;   // interpolated, a 2 can come out as a little less
        varying float vKind;
        varying vec3 vSoft;`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        if (dot(vSoft, vSoft) > 0.2) normal = normalize(vSoft);`)
      // the pillars a pane apart, faded to their share of the band where they are under a pixel;
      // a display black but for its text, in the LEDs' colour (the vertices')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float along = vAlong / ${PANE.toFixed(2)}, blur = 2.0 * fwidth(along);
        float edge = 1.0 - abs(fract(along) - 0.5) * 2.0;
        float pane = mix(smoothstep(${(PILLAR / PANE).toFixed(3)} - blur, ${(PILLAR / PANE).toFixed(3)} + blur, edge),
          ${(1 - PILLAR / PANE).toFixed(3)}, smoothstep(0.15, 0.4, blur)) * vLit.x;
        diffuseColor.rgb = mix(diffuseColor.rgb, glass, pane);
        float kind = floor(vKind + 0.5), row = max(vState.w - 1.0, 0.0);
        vec2 cell = vec2(mod(row, ${SIGN_COLS}.0), floor(row / ${SIGN_COLS}.0));
        vec2 signUv = vec2((cell.x + 0.02 + 0.96 * vPart.y) / ${SIGN_COLS}.0,
          (cell.y + 0.96 - 0.92 * vPart.z) * ${SIGN_H}.0 / float(textureSize(signs, 0).y));
        float isSign = kind == ${PART.sign}.0 ? 1.0 : 0.0;
        vec3 led = diffuseColor.rgb * texture(signs, signUv).r * step(0.5, vState.w);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012) + 0.15 * led, isSign);
        if (kind == ${PART.run}.0) diffuseColor.rgb *= mix(0.12, 1.0, vState.z);   // a lamp that is out is dark glass`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        bool isLeft = kind == ${PART.blinkLeft}.0, isRight = kind == ${PART.blinkRight}.0;
        float turning = isLeft ? mod(vState.y, 2.0) : isRight ? floor(vState.y / 2.0) : 0.0, flash = blink * turning;
        // a headlamp's strip of light, white unless its side blinks
        float strip = (isLeft || isRight) && vPart.y > 0.5 ? 1.0 - turning : 0.0;
        // a funicular's bands: green on the side whose doors open, red on the other; those on the shut
        // leaves (vPart.z) only there
        float ownDoors = vPart.y > 0.5 ? vState.y : vState.x, otherDoors = vPart.y > 0.5 ? vState.x : vState.y;
        vec3 bands = vPart.z > 0.5 ? vec3(1.0, 0.05, 0.03) * smoothstep(0.0, 0.2, otherDoors) * step(ownDoors, 0.0)
          : vec3(0.05, 1.0, 0.2) * smoothstep(0.0, 0.2, ownDoors);
        totalEmissiveRadiance += (pane + vLit.z) * night * inside + vLit.y * diffuseColor.rgb * (0.4 + 2.6 * night)
          + isSign * led * (0.8 + 1.2 * night) + strip * vec3(0.95, 0.97, 1.0) * (0.9 + 1.4 * night) + flash * vec3(1.0, 0.34, 0.02) * (1.3 + 1.4 * night)
          + (kind == ${PART.brake}.0 ? vState.z : 0.0) * diffuseColor.rgb * (1.6 + 1.0 * night)
          + (kind == ${PART.run}.0 ? vState.z : 0.0) * diffuseColor.rgb * (1.4 + 1.6 * night)
          + (kind == ${PART.strip}.0 ? max(vState.x, vState.y) : 0.0) * vec3(1.0, 0.97, 0.9) * (1.2 + 0.8 * night)
          + (kind == ${PART.band}.0 ? bands : vec3(0.0)) * (1.2 + 0.4 * night);`);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 lit;
        attribute vec3 part;
        uniform highp sampler2D vehicleState;
        varying vec3 vLit;
        varying float vAlong;
        varying vec3 vPart;
        flat varying vec4 vState;   // interpolated, a 2 can come out as a little less
        attribute vec3 soft;
        varying vec3 vSoft;
        varying float vKind;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vSoft = normalMatrix * mat3(getBatchingMatrix(getIndirectIndex(gl_DrawID))) * soft;
        vLit = lit;
        vAlong = position.x;
        vPart = part;
        int stateId = 2 * int(getIndirectIndex(gl_DrawID)), stateWidth = textureSize(vehicleState, 0).x;
        vState = texelFetch(vehicleState, ivec2(stateId % stateWidth, stateId / stateWidth), 0);
        vKind = part.x * 255.0;
        float kind = floor(vKind + 0.5);
        if (kind == ${PART.fold}.0 || kind == ${PART.steer}.0) {
          // about the hinge, more the nearer to it, so that both halves of the bellows meet in the middle of the
          // bend: shorter on its inside, longer on its outside. The front wheels each about its own middle
          vec4 bend = texelFetch(vehicleState, ivec2(stateId % stateWidth + 1, stateId / stateWidth), 0);
          bool folds = kind == ${PART.fold}.0;
          vec2 about = folds ? vec2(position.x + sign(position.x) * (1.0 - part.y) * part.z, 0.0) : vec2(part.y * 16.0 - 8.0, sign(position.y) * 1.08);
          float turn = folds ? 0.5 * part.y * (position.x > 0.0 ? bend.x : bend.y) : bend.z;
          vec2 from = transformed.xy - about;
          transformed.xy = about + vec2(from.x * cos(turn) - from.y * sin(turn), from.x * sin(turn) + from.y * cos(turn));
        } else if (kind >= ${PART.wheel}.0) {
          // how far its train has run turns the wheels, the right side's cranks a quarter behind the left's
          float turned = -mod(vState.w, ${(2 * Math.PI * GEAR.wheel).toFixed(6)}) / ${GEAR.wheel.toFixed(3)} + (position.y > 0.0 ? 0.0 : 1.570796);
          vec2 crank = vec2(cos(turned), sin(turned));
          if (kind == ${PART.wheel}.0) {
            vec2 axle = vec2(part.y * 2.55 - 1.275, part.z * 0.6375), spoke = transformed.xz - axle;
            transformed.xz = axle + vec2(crank.x * spoke.x - crank.y * spoke.y, crank.y * spoke.x + crank.x * spoke.y);
          } else {
            vec2 along = ${GEAR.crank.toFixed(3)} * (crank - vec2(1.0, 0.0));
            transformed.xz += kind == ${PART.rod}.0 ? along : vec2(along.x * part.y, 0.0);
          }
        }
        if (kind == ${PART.slideFore}.0 || kind == ${PART.slideAft}.0) {
          float doorsOpen = position.y > 0.0 ? vState.y : vState.x;   // on the left only a funicular's
          transformed.y += sign(position.y) * 0.07 * smoothstep(0.0, 0.3, doorsOpen);
          transformed.x += (kind == ${PART.slideFore}.0 ? 1.0 : -1.0) * part.y * ${LEAF} * smoothstep(0.25, 1.0, doorsOpen);
        }`);
    extend?.(shader, 'transit');
  };
  return m;
}

// What a display shows of a headsign: the place without the city's own name but for its station, and another
// station short, as Bern's trams and buses show it ("Bern, Bahnhof" is "Bern Bahnhof", "Bern Wankdorf, Bahnhof"
// "Wankdorf Bhf"; photos).
const destination = (s) => s.replace(/\s*\((Tram|Bus)\)$/, '').replace(/^Bern,(?!\s*Bahnhof$)\s*/, '').replace(/^Bern (?=[^,]+,)/, '')
  .replace(/,\s*/g, ' ').replace(/(?<!^Bern) Bahnhof$/, ' Bhf');

// The displays' texts, line and destination, each in a cell SIGN_W × SIGN_H of one texture (the
// text's brightness, one byte a pixel), drawn once when the timetable comes. `texts` is a list of
// [line, headsign].
function signAtlas(texts) {
  const W = SIGN_COLS * SIGN_W, H = Math.max(1, Math.ceil(texts.length / SIGN_COLS)) * SIGN_H;
  const ctx = new OffscreenCanvas(W, H).getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'middle';
  texts.forEach(([line, headsign], i) => {
    const x = (i % SIGN_COLS) * SIGN_W, y = Math.floor(i / SIGN_COLS) * SIGN_H, to = destination(headsign);
    // the number in the middle of a column of its own, the destination after it, each narrowed to fit
    for (const [text, font, from, room, middle] of [[line, `bold ${SIGN_H * 0.62}px sans-serif`, 8, SIGN_NUMBER * SIGN_W - 8, true],
      [to, `${SIGN_H * 0.56}px sans-serif`, SIGN_NUMBER * SIGN_W + 10, (1 - SIGN_NUMBER) * SIGN_W - 16]]) {
      ctx.font = font;
      const width = ctx.measureText(text).width, k = Math.min(1, room / width);
      ctx.setTransform(k, 0, 0, 1, x + from + (middle ? (room - k * width) / 2 : 0), y + SIGN_H / 2 + 1);
      ctx.fillText(text, 0, 0);
    }
  });
  // the text's coverage, as its alpha on a transparent canvas
  const rgba = ctx.getImageData(0, 0, W, H).data, data = new Uint8Array(W * H);
  for (let i = 0; i < data.length; i++) data[i] = rgba[4 * i + 3];
  const tex = new THREE.DataTexture(data, W, H, THREE.RedFormat, THREE.UnsignedByteType);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// The vehicles of `city` (createCity), to be added to the same scene. Its first view is waited for
// before the timetable is downloaded (1.5 MB, which would hold up the city's squares on a slow line)
// and the vehicles are built.
export function createTransit({ url, city, camera, extend }) {
  const group = new THREE.Group();
  group.name = 'transit';
  group.matrixAutoUpdate = false;
  const stateData = new Float32Array(STATE_WIDTH * Math.ceil(2 * MAX_INSTANCES / STATE_WIDTH) * 4);
  const stateTexture = new THREE.DataTexture(stateData, STATE_WIDTH, stateData.length / 4 / STATE_WIDTH, THREE.RGBAFormat, THREE.FloatType);
  stateTexture.needsUpdate = true;
  const look = { night: { value: 0 }, vehicleState: { value: stateTexture }, signs: { value: null }, blink: { value: 0 } };
  const night = look.night;
  const mesh = new THREE.BatchedMesh(MAX_INSTANCES, MAX_VERTICES, MAX_INDICES, material(look, extend));
  mesh.name = 'transit: vehicles';
  mesh.userData.outside = true;
  mesh.sortObjects = false;
  // each body is culled on its own (perObjectFrustumCulled); the batch's sphere isn't kept up to date
  mesh.frustumCulled = false;
  group.add(mesh);
  const steam = createSteam({ group, shade: outdoors, extend });
  const geometries = new Map();
  const addGeometry = (key, make) => {
    if (!geometries.has(key)) {
      const g = make();
      geometries.set(key, mesh.addGeometry(g));
      g.dispose();
    }
    return geometries.get(key);
  };

  // `ready` once the vehicles are built too, which takes a while in slices (slice.js)
  let data = null, ready = false, first = 0, maxDuration = 0, maxTripEnd = 0, tripEnd = null, failed = null;
  let types = [], patterns = [], free = [], signRow = null;
  const inverse = new THREE.Matrix4();
  // after the sharp ground & houses tiles, which show more of the city for the same bytes
  const loading = (city.sharpView ?? city.firstView).then(() => loadBinary(url.includes('?') ? url : url + VERSION)).then(async (buffer) => {
    data = parse(buffer);
    const [y, m, d] = data.head.first.split('-').map(Number);
    first = Date.UTC(y, m - 1, d) / 864e5;
    group.matrix.copy(city.frame).multiply(new THREE.Matrix4().makeTranslation(data.head.origin[0], data.head.origin[1], 0));
    group.updateMatrixWorld(true);
    inverse.copy(group.matrixWorld).invert();
    const pats = data.head.patterns;
    const duration = new Int32Array(pats);
    for (let p = 0; p < pats; p++) duration[p] = tripDuration(data, p);
    tripEnd = new Int32Array(data.head.trips);
    for (let i = 0; i < data.head.trips; i++) {
      const end = data.trips[4 * i + 2] + duration[data.trips[4 * i]];
      tripEnd[i] = end;
      if (end - data.trips[4 * i + 2] > maxDuration) maxDuration = end - data.trips[4 * i + 2];
      if (end > maxTripEnd) maxTripEnd = end;
    }
    // Collect every unique body geometry first (cheap), then build and upload one body at a time
    // with slice() so no multi-car train ever stalls a frame on the main thread.
    const pending = [], pendingByKey = new Map();
    const deferGeometry = (key, make) => {
      if (!pendingByKey.has(key)) {
        pendingByKey.set(key, pending.length);
        pending.push({ key, make, id: -1 });
      }
      return pendingByKey.get(key);
    };
    types = [];
    for (const name of data.head.types) {
      const v = vehicle(name, deferGeometry);
      const beam = BEAM[v.mode];
      // a train stands in the middle of its platform, a tram or bus with its front past the stop
      types.push({ ...v, ahead: v.mode === 'rail' ? v.length / 2 : 4, radius: v.length / 2 + 5,
        beamRange: beam.range, beamPower: beam.power });
    }
    for (const item of pending) {
      await slice();
      item.id = addGeometry(item.key, item.make);
    }
    for (const v of types) {
      for (const b of v.bodies) {
        b.id = pending[b.id].id;
        b.coarseId = pending[b.coarseId].id;
      }
    }
    await slice();
    // the displays' texts: each line and headsign that a tram or bus shows
    signRow = new Uint16Array(pats);
    const texts = new Map();
    for (let i = 0; i < data.head.trips; i++) {
      const p = data.trips[4 * i];
      if (signRow[p] || types[data.trips[4 * i + 3]].mode === 'rail') continue;
      const line = data.head.lines[data.patMeta[2 * p]], to = data.head.headsigns[data.patMeta[2 * p + 1]], key = `${line}\n${to}`;
      if (!texts.has(key)) texts.set(key, { row: texts.size + 1, text: [line, to] });
      signRow[p] = texts.get(key).row;
    }
    await slice();
    look.signs.value = signAtlas([...texts.values()].map((t) => t.text));
    patterns = new Array(pats);
    free = Array.from({ length: geometries.size }, () => []);
    ready = true;
  }).catch((err) => { failed = err; console.warn(`no transit: ${err.message}`); });

  // a date outside the timetable's year takes the same weekday in it
  const wrapDay = (d) => {
    const n = data.head.days;
    if (d < 0) d += Math.ceil(-d / 7) * 7;
    if (d >= n) d -= Math.ceil((d - n + 1) / 7) * 7;
    return d;
  };
  const runs = (trip, day) => {
    const c = data.trips[4 * trip + 1];
    return (data.calendars[c * data.words + (day >> 5)] >>> (day & 31)) & 1;
  };
  // the trips of a day, by when they start (the file has them so), and which of them go on as another
  // one (`next`) or took over from one (`previous`), made once a day
  const days = new Map();
  const tripsOn = (day) => {
    if (!days.has(day)) {
      const list = [];
      for (let i = 0; i < data.head.trips; i++) if (runs(i, day)) list.push(i);
      if (days.size > 3) days.delete(days.keys().next().value);
      const next = successors(data, list), previous = new Map([...next].map(([i, j]) => [j, i]));
      days.set(day, { list, next, previous });
    }
    return days.get(day);
  };
  // the first of a day's trips that starts at s or later
  const firstFrom = (list, s) => {
    let lo = 0, hi = list.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (data.trips[4 * list[m] + 2] < s) lo = m + 1; else hi = m; }
    return lo;
  };

  const patternOf = (i) => patterns[data.trips[4 * i]] ??= tripPattern(data, data.trips[4 * i], types[data.trips[4 * i + 3]].mode);
  // When trip j takes over trip i's vehicle at their stop (`successors`), halfway between i's arrival
  // and j's departure; NaN if j leaves before i is there, and both are shown.
  const takeover = (i, j) => {
    const reach = data.trips[4 * i + 2] + patternOf(i).hops.at(-1).t1, leave = data.trips[4 * j + 2] + patternOf(j).hops[0].t0;
    return reach <= leave ? (reach + leave) / 2 : NaN;
  };

  const pf = new THREE.Vector3(), pr = new THREE.Vector3(), fwd = new THREE.Vector3(), left = new THREE.Vector3();
  const upv = new THREE.Vector3(), centre = new THREE.Vector3(), hlPos = new THREE.Vector3(), hlDir = new THREE.Vector3();
  const sphere = new THREE.Sphere(), matrix = new THREE.Matrix4(), frustum = new THREE.Frustum();
  const projScreen = new THREE.Matrix4(), lastProjScreen = new THREE.Matrix4();
  const UP = new THREE.Vector3(0, 0, 1);
  const camLocal = new THREE.Vector3();
  const place = (geometryId) => {
    const recycled = free[geometryId];
    if (recycled.length) {
      const id = recycled.pop();
      mesh.setVisibleAt(id, true);
      return id;
    }
    if (mesh.instanceCount >= MAX_INSTANCES) return null;
    return mesh.addInstance(geometryId);
  };
  const release = (a) => {
    for (let j = 0; j < a.count; j++) {
      mesh.setVisibleAt(a.ids[j], false);
      free[a.geomIds[j]].push(a.ids[j]);
    }
    a.count = 0;
    a.placed = false;
    a.visible = false;
    a.placedFront = NaN;
  };

  // Persistent per-trip entries kept across frames so vehicles update their BatchedMesh instances
  // in place (and standing/sub-pixel vehicles skip pose work) instead of rebuilding every tick.
  // Trip membership (start/end/takeover) is cached per second so sub-second frames skip the full day scan.
  const active = [], byTrip = new Map(), freeEntries = [];
  let activeCount = 0, tripStamp = 0;
  let memberDay = -1, memberSec = -1;
  const memberTrips = [], memberOffsets = [];
  const collectMembers = (onDay, s, offset) => {
    const { list, next, previous } = tripsOn(onDay), end = firstFrom(list, s + 2), trips = data.trips;
    for (let k = firstFrom(list, s - maxDuration); k < end; k++) {
      const i = list[k];
      if (tripEnd[i] <= s) continue;
      if (next.has(i) && s >= takeover(i, next.get(i))) continue;
      if (previous.has(i) && s + 1 < takeover(previous.get(i), i)) continue;
      memberTrips.push(i);
      memberOffsets.push(offset);
    }
  };
  const collectAt = (day, prevDay, sec) => {
    const secInt = Math.floor(sec);
    if (day !== memberDay || secInt !== memberSec) {
      memberDay = day;
      memberSec = secInt;
      memberTrips.length = 0;
      memberOffsets.length = 0;
      collectMembers(day, secInt, 0);
      if (secInt + 86400 <= maxTripEnd) collectMembers(prevDay, secInt + 86400, 86400);
    }
    const trips = data.trips;
    const dayMeta = tripsOn(day), prevMeta = secInt + 86400 <= maxTripEnd ? tripsOn(prevDay) : null;
    tripStamp++;
    activeCount = 0;
    for (let m = 0; m < memberTrips.length; m++) {
      const i = memberTrips[m], off = memberOffsets[m], s = sec + off;
      if (trips[4 * i + 2] >= s + 1 || tripEnd[i] <= s) continue;
      const { next, previous } = off ? prevMeta : dayMeta;
      if (next.has(i) && s >= takeover(i, next.get(i))) continue;
      if (previous.has(i) && s < takeover(previous.get(i), i)) continue;
      let a = byTrip.get(i);
      if (!a) {
        const p = trips[4 * i], v = types[trips[4 * i + 3]], { path, hops } = patternOf(i);
        a = freeEntries.pop() ?? { trip: 0, p: 0, v: null, path: null, hops: null, tau: 0, front: NaN, cx: 0, cy: 0, cz: 0,
          placed: false, visible: false, coarse: false, ids: [], geomIds: [], count: 0, doors: 0, lamps: 0,
          hlOk: false, hlOx: 0, hlOy: 0, hlOz: 0, hlFx: 0, hlFy: 0, hlFz: 0,
          stamp: 0, placedFront: NaN, s0: NaN, s1: NaN, s2: NaN, s3: NaN };
        a.trip = i; a.p = p; a.v = v; a.path = path; a.hops = hops;
        a.front = NaN; a.placed = false; a.visible = false; a.coarse = false; a.count = 0; a.hlOk = false; a.placedFront = NaN;
        byTrip.set(i, a);
      }
      a.stamp = tripStamp;
      const tau = s - trips[4 * i + 2], front = distanceAt(a.hops, tau) + a.v.ahead;
      a.tau = tau;
      if (front !== a.front) {
        a.front = front;
        pointAt(a.path, front - a.v.length / 2, centre);
        a.cx = centre.x; a.cy = centre.y; a.cz = centre.z;
      }
      active[activeCount++] = a;
    }
    let reaped = false;
    for (const [trip, a] of byTrip) {
      if (a.stamp === tripStamp) continue;
      if (a.placed) { release(a); reaped = true; }
      byTrip.delete(trip);
      freeEntries.push(a);
    }
    return reaped;
  };
  // A tram's or bus's doors, blinkers and brake lights by what it does (`phase`): the doors open
  // from 1.5 s after it stops, over 2.5 s, and are shut 2 s before it leaves; it blinks
  // towards a turn, or a bus as it pulls in and out at a stop (stopBlinker): where the way
  // 24 to 30 m ahead of its front turns more than TURN from the last 6 m.
  const TURN = Math.cos(35 * Math.PI / 180);
  const ta = new THREE.Vector3(), tb = new THREE.Vector3();
  const heading = (path, d0, d1, out) => { pointAt(path, d0, ta); pointAt(path, d1, tb); return out.set(tb.x - ta.x, tb.y - ta.y, 0).normalize(); };
  const fwdNow = new THREE.Vector3(), fwdAhead = new THREE.Vector3();
  const stateOf = (a, out) => {
    out[0] = out[1] = out[2] = 0;
    out[3] = signRow[a.p];
    if (a.v.geared) out[3] = distanceAt(a.hops, a.tau);
    if (a.v.mode === 'rail' && !a.v.runLights) return out;
    const now = phase(a.hops, a.tau);
    if (now.stand) out[0] = THREE.MathUtils.clamp(Math.min(now.since - 1.5, now.until - 2) / 2.5, 0, 1);
    if (a.v.runLights) {
      // The Gurtenbahn: its lamps are lit while it runs. At an end it lets people out on the left, then in on
      // the other side, which is the left of the way it leaves; where the cars pass, towards the platform
      const side = now.since === Infinity || now.until === Infinity ? 1 : a.v.opens;
      if (side > 0) { out[1] = out[0]; out[0] = 0; }
      out[2] = now.stand ? 0 : 1;
      out[3] = 0;
      return out;
    }
    out[2] = now.stand || now.braking ? 1 : 0;
    if (!now.stand || now.until < 4) {
      heading(a.path, a.front - 6, a.front, fwdNow);
      heading(a.path, a.front + 24, a.front + 30, fwdAhead);
      if (fwdNow.dot(fwdAhead) < TURN) out[1] = fwdNow.x * fwdAhead.y - fwdNow.y * fwdAhead.x > 0 ? 1 : 2;
    }
    if (!out[1] && a.v.mode === 'bus') out[1] = stopBlinker(now);
    return out;
  };
  // where a steam locomotive's chimney and cylinders are and were, for steam.js (one train at a time: there is one)
  const steamMiddle = new THREE.Vector3(), steamAhead = new THREE.Vector3();
  const steamOf = ({ path, hops, tau, v, cx, cy, cz }) => ({
    now: tau, middle: steamMiddle.set(cx, cy, cz),
    speed: (s) => (distanceAt(hops, s + 0.1) - distanceAt(hops, s - 0.1)) / 0.2,
    turned: (s) => distanceAt(hops, s) / (2 * Math.PI * GEAR.wheel),
    leftSince(s) { const { stand, since } = phase(hops, s); return stand ? Infinity : since; },
    // in a tunnel the steam stays under its roof, unseen
    chimney(s, out) {
      const d = distanceAt(hops, s) + v.ahead - v.steam.back;
      const seen = pointAt(path, d, out) === 1;
      out.z += v.steam.up;
      return seen;
    },
    // a cylinder's front end, on the left (side 1) or the right (-1), and the way out of it to that side
    cylinder(s, side, out, away) {
      const { back, up, side: beside } = v.steam.cocks, d = distanceAt(hops, s) + v.ahead - back;
      const seen = pointAt(path, d, out) === 1;
      pointAt(path, d + 0.5, steamAhead);
      steamAhead.sub(out).setZ(0).normalize();
      away.set(-steamAhead.y * side, steamAhead.x * side, 0);
      out.addScaledVector(away, beside);
      out.z += up;
      away.addScaledVector(steamAhead, 0.35);
      return seen;
    },
  });
  const state = [0, 0, 0, 0], bodyPoses = [];
  const computeState = (a, coarse) => {
    if (coarse) {
      state[0] = state[1] = state[2] = state[3] = 0;
      if (a.v.runLights) state[2] = phase(a.hops, a.tau).stand ? 0 : 1;
      a.doors = 0;
      a.lamps = 0;
    } else {
      stateOf(a, state);
      a.doors = Math.max(state[0], a.v.runLights ? state[1] : 0);
      a.lamps = 4 * state[2] + (look.blink.value ? state[1] : 0);
    }
  };
  const placeEntry = (a, coarse) => {
    const { v, path, front, ids, geomIds } = a;
    computeState(a, coarse);
    let count = 0;
    a.hlOk = false;
    const poses = coarse ? null : v.mode === 'bus' ? busPoses(path, front, v, bodyPoses) : v.bodies[0].pivots ? railPoses(path, front, v, bodyPoses) : null;
    for (let j = 0; j < v.bodies.length; j++) {
      const b = v.bodies[j];
      if (poses) {
        const p = poses[j];
        if (!p.seen) continue;
        fwd.set(p.fx, p.fy, p.fz);
        centre.set(p.x, p.y, p.z);
        pf.copy(centre).addScaledVector(fwd, b.length / 2);
      } else {
        const seenF = pointAt(path, front - b.front, pf), seenR = pointAt(path, front - b.front - b.length, pr);
        if (!seenF || !seenR) continue;
        fwd.subVectors(pf, pr);
        centre.addVectors(pf, pr).multiplyScalar(0.5);
      }
      if (fwd.lengthSq() < 1e-6) continue;
      fwd.normalize();
      left.crossVectors(UP, fwd).normalize();
      upv.crossVectors(fwd, left);
      matrix.makeBasis(fwd, left, upv).setPosition(centre);
      const geomId = coarse ? b.coarseId : b.id;
      const id = place(geomId);
      if (id === null) continue;
      mesh.setMatrixAt(id, matrix);
      stateData.set(state, 8 * id);
      if (poses) { stateData[8 * id + 4] = poses[j].ahead; stateData[8 * id + 5] = poses[j].behind; stateData[8 * id + 6] = poses[j].steer; }
      ids[count] = id;
      geomIds[count++] = geomId;
      if (j === 0) {
        hlPos.copy(pf).addScaledVector(upv, v.lampZ).applyMatrix4(group.matrixWorld);
        hlDir.copy(fwd).transformDirection(group.matrixWorld);
        a.hlOx = hlPos.x; a.hlOy = hlPos.y; a.hlOz = hlPos.z;
        a.hlFx = hlDir.x; a.hlFy = hlDir.y; a.hlFz = hlDir.z;
        a.hlOk = !v.runLights || state[2] > 0;
      }
    }
    a.count = count;
    a.placed = true;
    a.visible = true;
    a.coarse = coarse;
    a.placedFront = front;
    a.s0 = state[0]; a.s1 = state[1]; a.s2 = state[2]; a.s3 = state[3];
  };
  // Update an already-placed vehicle's BatchedMesh instances in place without releasing/re-pooling.
  // Falls back to release + placeEntry only when a body enters or exits a tunnel.
  const updateEntryInPlace = (a) => {
    const { v, path, front, ids, coarse } = a;
    if (a.count !== v.bodies.length) { release(a); placeEntry(a, coarse); return; }
    computeState(a, coarse);
    const poses = coarse ? null : v.mode === 'bus' ? busPoses(path, front, v, bodyPoses) : v.bodies[0].pivots ? railPoses(path, front, v, bodyPoses) : null;
    for (let j = 0; j < v.bodies.length; j++) {
      const b = v.bodies[j];
      if (poses) {
        const p = poses[j];
        if (!p.seen) { release(a); placeEntry(a, coarse); return; }
        fwd.set(p.fx, p.fy, p.fz);
        centre.set(p.x, p.y, p.z);
        pf.copy(centre).addScaledVector(fwd, b.length / 2);
      } else {
        const seenF = pointAt(path, front - b.front, pf), seenR = pointAt(path, front - b.front - b.length, pr);
        if (!seenF || !seenR) { release(a); placeEntry(a, coarse); return; }
        fwd.subVectors(pf, pr);
        centre.addVectors(pf, pr).multiplyScalar(0.5);
      }
      if (fwd.lengthSq() < 1e-6) { release(a); placeEntry(a, coarse); return; }
      fwd.normalize();
      left.crossVectors(UP, fwd).normalize();
      upv.crossVectors(fwd, left);
      matrix.makeBasis(fwd, left, upv).setPosition(centre);
      const id = ids[j];
      mesh.setMatrixAt(id, matrix);
      stateData.set(state, 8 * id);
      if (poses) { stateData[8 * id + 4] = poses[j].ahead; stateData[8 * id + 5] = poses[j].behind; stateData[8 * id + 6] = poses[j].steer; }
      if (j === 0) {
        hlPos.copy(pf).addScaledVector(upv, v.lampZ).applyMatrix4(group.matrixWorld);
        hlDir.copy(fwd).transformDirection(group.matrixWorld);
        a.hlOx = hlPos.x; a.hlOy = hlPos.y; a.hlOz = hlPos.z;
        a.hlFx = hlDir.x; a.hlFy = hlDir.y; a.hlFz = hlDir.z;
        a.hlOk = !v.runLights || state[2] > 0;
      }
    }
    a.placedFront = front;
    a.s0 = state[0]; a.s1 = state[1]; a.s2 = state[2]; a.s3 = state[3];
  };
  // For standing or sub-pixel vehicles, refresh only doors/blinkers/brake lights in stateData.
  const updateStateOnly = (a) => {
    computeState(a, a.coarse);
    if (state[0] === a.s0 && state[1] === a.s1 && state[2] === a.s2 && state[3] === a.s3) return false;
    for (let j = 0; j < a.count; j++) stateData.set(state, 8 * a.ids[j]);
    a.s0 = state[0]; a.s1 = state[1]; a.s2 = state[2]; a.s3 = state[3];
    if (a.v.runLights) a.hlOk = state[2] > 0;
    return true;
  };

  // Scratch list of visible headlights for binning into the XZ grid (zero per-frame allocations)
  const hlItems = [], hlTouched = new Uint32Array(HL_GRID * HL_GRID);
  let hlCount = 0, hlTouchedCount = 0, lightsDirty = false;
  const rebuildHeadlights = () => {
    lightsDirty = false;
    if (night.value <= 0) {
      hlCount = 0;
      headlightLook.hlStrength.value = 0;
      return;
    }
    let count = 0, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < activeCount && count < HL_MAX; k++) {
      const a = active[k];
      if (!a.visible || !a.hlOk) continue;
      const ox = a.hlOx, oy = a.hlOy, oz = a.hlOz;
      const fx = a.hlFx, fy = a.hlFy, fz = a.hlFz;
      const range = a.v.beamRange, power = a.v.beamPower;
      const hLen = Math.hypot(fx, fz) || 1, hx = fx / hLen, hz = fz / hLen;
      const rx = -hz, rz = hx;
      const farW = 1.6 + range * 0.44;
      const bx0 = ox - fx * 0.2, bz0 = oz - fz * 0.2;
      const fx0 = ox + fx * range, fz0 = oz + fz * range;
      const bMinX = Math.min(bx0 - rx * 1.65, bx0 + rx * 1.65, fx0 - rx * farW, fx0 + rx * farW);
      const bMaxX = Math.max(bx0 - rx * 1.65, bx0 + rx * 1.65, fx0 - rx * farW, fx0 + rx * farW);
      const bMinZ = Math.min(bz0 - rz * 1.65, bz0 + rz * 1.65, fz0 - rz * farW, fz0 + rz * farW);
      const bMaxZ = Math.max(bz0 - rz * 1.65, bz0 + rz * 1.65, fz0 - rz * farW, fz0 + rz * farW);
      if (bMinX < minX) minX = bMinX;
      if (bMaxX > maxX) maxX = bMaxX;
      if (bMinZ < minZ) minZ = bMinZ;
      if (bMaxZ > maxZ) maxZ = bMaxZ;
      let it = hlItems[count];
      if (!it) hlItems[count] = it = {};
      it.ox = ox; it.oy = oy; it.oz = oz; it.range = range;
      it.fx = fx; it.fy = fy; it.fz = fz; it.power = power;
      it.hx = hx; it.hz = hz; it.rx = rx; it.rz = rz;
      it.bMinX = bMinX; it.bMaxX = bMaxX; it.bMinZ = bMinZ; it.bMaxZ = bMaxZ;
      count++;
    }
    hlCount = count;
    if (count === 0) {
      headlightLook.hlStrength.value = 0;
      return;
    }
    const span = Math.max(maxX - minX, maxZ - minZ, HL_GRID * HL_CELL_MIN);
    const cellSize = span / HL_GRID, invCell = 1 / cellSize, pad = 0.72 * cellSize;
    const origX = (minX + maxX - span) * 0.5, origZ = (minZ + maxZ - span) * 0.5;
    headlightLook.hlBounds.value.set(origX, origZ, invCell, HL_GRID);
    // Clear only the cells touched on the previous frame instead of zeroing all 256 KB
    for (let i = 0; i < hlTouchedCount; i++) {
      const base = hlTouched[i];
      hlGridData[base] = hlGridData[base + 1] = hlGridData[base + 2] = hlGridData[base + 3] = 0;
    }
    hlTouchedCount = 0;
    const row1 = (HL_MAX + 1) * 4;
    for (let k = 0; k < count; k++) {
      const it = hlItems[k], o0 = k * 4, o1 = row1 + o0;
      hlLightData[o0] = it.ox; hlLightData[o0 + 1] = it.oy; hlLightData[o0 + 2] = it.oz; hlLightData[o0 + 3] = it.range;
      hlLightData[o1] = it.fx; hlLightData[o1 + 1] = it.fy; hlLightData[o1 + 2] = it.fz; hlLightData[o1 + 3] = it.power;
      const ix0 = Math.max(0, Math.floor((it.bMinX - origX) * invCell));
      const ix1 = Math.min(HL_GRID - 1, Math.floor((it.bMaxX - origX) * invCell));
      const iz0 = Math.max(0, Math.floor((it.bMinZ - origZ) * invCell));
      const iz1 = Math.min(HL_GRID - 1, Math.floor((it.bMaxZ - origZ) * invCell));
      const id = k + 1;
      for (let iz = iz0; iz <= iz1; iz++) {
        const cz = origZ + (iz + 0.5) * cellSize - it.oz;
        for (let ix = ix0; ix <= ix1; ix++) {
          const cx = origX + (ix + 0.5) * cellSize - it.ox;
          const along = cx * it.hx + cz * it.hz;
          if (along < -0.2 - pad || along > it.range + pad) continue;
          const lat = Math.abs(cx * it.rx + cz * it.rz);
          if (lat > 1.6 + Math.max(0, along) * 0.44 + pad) continue;
          const base = (iz * HL_GRID + ix) * 4;
          if (hlGridData[base] === 0) { hlGridData[base] = id; hlTouched[hlTouchedCount++] = base; }
          else if (hlGridData[base + 1] === 0) hlGridData[base + 1] = id;
          else if (hlGridData[base + 2] === 0) hlGridData[base + 2] = id;
          else if (hlGridData[base + 3] === 0) hlGridData[base + 3] = id;
        }
      }
    }
    hlGridTex.needsUpdate = true;
    hlLightTex.needsUpdate = true;
    headlightLook.hlStrength.value = night.value;
  };

  // Whether what is in view looks other than when this last said so: its trips' places on their ways,
  // doors and lamps then (NaN: not in view).
  let drawn = null, drawnCount = 0;
  const looksOther = (scale, inView) => {
    drawn ??= new Float64Array(3 * data.trips.length / 4).fill(NaN);
    let other = inView !== drawnCount || steam.shown;
    for (let k = 0; k < activeCount && !other; k++) {
      const a = active[k], at = 3 * a.trip;
      if (!a.visible) continue;
      const px = scale / Math.max(Math.hypot(a.cx - camLocal.x, a.cy - camLocal.y, a.cz - camLocal.z) - a.v.length / 2, 1);
      other = !(Math.abs(a.front - drawn[at]) * px < STEP && Math.abs(a.doors - drawn[at + 1]) * px < STEP)
        || (px > LAMPS && a.lamps !== drawn[at + 2]);
    }
    if (!other) return false;
    drawnCount = inView;
    for (let k = 0; k < activeCount; k++) {
      const a = active[k], at = 3 * a.trip;
      drawn[at] = a.visible ? a.front : NaN;
      drawn[at + 1] = a.doors;
      drawn[at + 2] = a.lamps;
    }
    return true;
  };

  let shown = 0, cachedDate = null, cachedDay = -1, cachedPrevDay = -1, lastDay = -1, lastSeconds = NaN, lastScale = 0;
  return {
    group,
    get loading() { return !ready && !failed; },
    get shown() { return shown; },
    // whether the vehicles change nothing but themselves: no headlights on the ground, and no steam to blend
    get apart() { return !(headlightLook.hlStrength.value > 0) && !steam.shown; },
    // how dark it is, 0 by day to 1 at night: the windows and headlights light up
    setNight(amount) {
      if ((night.value > 0) !== (amount > 0)) lightsDirty = true;
      night.value = amount;
      headlightLook.hlStrength.value = hlCount > 0 ? amount : 0;
    },
    // for debugging: what runs now, with the middle of each in the scene, which way it
    // heads, how far its doors are open, its blinkers and brake lights
    vehicles() {
      const out = [];
      for (let k = 0; k < activeCount; k++) {
        const a = active[k];
        const type = data.head.types[data.trips[4 * a.trip + 3]];
        const at = centre.set(a.cx, a.cy, a.cz).applyMatrix4(group.matrixWorld);
        const [doors, blink, brake] = stateOf(a, [0, 0, 0, 0]);
        heading(a.path, a.front - 10, a.front, fwdNow).transformDirection(group.matrixWorld);
        out.push({ trip: a.trip, type, line: data.head.lines[data.patMeta[2 * a.p]], to: data.head.headsigns[data.patMeta[2 * a.p + 1]],
          at: at.toArray().map((x) => Math.round(x * 10) / 10), heading: fwdNow.toArray().map((x) => Math.round(x * 100) / 100),
          doors: Math.round(doors * 100) / 100, blink: ['', 'left', 'right'][blink], brake: !!brake });
      }
      return out;
    },
    loaded: loading,
    update(clock, height, defer = false) {
      if (!ready) return false;
      if (group.matrixWorldNeedsUpdate) {
        group.updateMatrixWorld();
        inverse.copy(group.matrixWorld).invert();
      }
      if (clock.date !== cachedDate) {
        cachedDate = clock.date;
        const [y, m, d] = clock.date.split('-').map(Number);
        cachedDay = wrapDay(Date.UTC(y, m - 1, d) / 864e5 - first);
        cachedPrevDay = wrapDay(cachedDay - 1);
      }
      projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(group.matrixWorld);
      // without the picture's height, one large enough that nothing shows
      const scale = pixelsPerMetre(camera, height ?? 4320);
      let viewChanged = scale !== lastScale;
      if (!viewChanged) {
        const a = projScreen.elements, b = lastProjScreen.elements;
        for (let k = 0; k < 16; k++) if (a[k] !== b[k]) { viewChanged = true; break; }
      }
      const rawTimeChanged = cachedDay !== lastDay || clock.seconds !== lastSeconds;
      // Advance transit every frame by default so buses/trams stay smooth while panning or zoomed in;
      // only defer sub-DEFER_STEP_S ticks when the caller reports frame pressure during camera motion.
      const timeChanged = rawTimeChanged && (!defer || !clock.live || !viewChanged || Number.isNaN(lastSeconds)
        || cachedDay !== lastDay || Math.abs(clock.seconds - lastSeconds) >= DEFER_STEP_S);
      if (!timeChanged && !viewChanged && !lightsDirty) return clock.live && shown > 0 && !height;
      if (viewChanged) {
        lastScale = scale;
        lastProjScreen.copy(projScreen);
        camLocal.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(inverse);
        frustum.setFromProjectionMatrix(projScreen);
      }
      let visChanged = false;
      if (timeChanged) {
        lastDay = cachedDay;
        lastSeconds = clock.seconds;
        // blinkers at 1.5 Hz, by the clock: a time held holds them too
        look.blink.value = (clock.seconds * 1.5) % 1 < 0.5 ? 1 : 0;
        // trips of the day running now, and of the day before running past midnight
        visChanged = collectAt(cachedDay, cachedPrevDay, clock.seconds);
      }
      let inView = 0, steaming = null;
      const cx = camLocal.x, cy = camLocal.y, cz = camLocal.z, beamPad = night.value > 0 ? 1 : 0;
      for (let k = 0; k < activeCount; k++) {
        const a = active[k], v = a.v, maxD = v.length * scale;   // where it is a pixel long
        const dx = a.cx - cx, dy = a.cy - cy, dz = a.cz - cz, dist2 = dx * dx + dy * dy + dz * dz;
        const want = dist2 <= maxD * maxD
          && (sphere.center.set(a.cx, a.cy, a.cz), sphere.radius = v.radius + beamPad * v.beamRange, frustum.intersectsSphere(sphere));
        if (want) {
          const dist = Math.sqrt(dist2) - v.length / 2;
          const wantCoarse = dist > scale / COARSE;
          if (!a.placed) { placeEntry(a, wantCoarse); visChanged = true; }
          else if (a.coarse !== wantCoarse) { release(a); placeEntry(a, wantCoarse); visChanged = true; }
          else {
            let reentered = false;
            if (!a.visible) {
              for (let j = 0; j < a.count; j++) mesh.setVisibleAt(a.ids[j], true);
              a.visible = true;
              visChanged = true;
              reentered = true;
            }
            if (timeChanged || reentered) {
              const px = scale / Math.max(dist, 1);
              if (Math.abs(a.front - a.placedFront) * px >= 0.25) { updateEntryInPlace(a); visChanged = true; }
              else if (!a.coarse || v.runLights) { if (updateStateOnly(a)) visChanged = true; }
            }
          }
          inView += a.count;
          if (v.steam) steaming = a;
        } else if (a.visible) {
          for (let j = 0; j < a.count; j++) mesh.setVisibleAt(a.ids[j], false);
          a.visible = false;
          visChanged = true;
        }
      }
      if (visChanged) stateTexture.needsUpdate = true;
      steam.update(steaming && steamOf(steaming), camLocal);
      mesh.visible = inView > 0;
      shown = inView;
      const moved = clock.live && (timeChanged ? (height ? looksOther(scale, inView) : inView > 0) : inView > 0);
      if (visChanged || lightsDirty || (timeChanged && (!clock.live || !height || moved))) rebuildHeadlights();
      return moved;
    },
  };
}
