// Close to the camera, project the actual building triangles into a cached
// depth map. Beyond it the build supplies roof heights every 2 m. The GPU
// finds the highest shadow above each cell (its ceiling) by looking towards
// the sun, subtracting the fall of the light from each roof's height.
//
// The grid is in tiles of 500 m, those a shadow may lie in. When the sun has moved, the tiles in view are made again, a
// few a frame, the others once they come into view or the sun is far from where it was for them. The way to the sun is a line of cells, one step along the axis
// it is closer to and by the same rounding everywhere, so that the highest of 256 steps takes three passes (8, 8
// and 4 of them), and a shadow goes on straight from tile to tile. Only the buildings throw shadows, each solid up to
// its roof.
import * as THREE from 'three';
import { jsonHeader, loadGzip } from './layer.js';

const FLOOR = 450, SPAN = 450;        // m above the sea, as in build/shadows.mjs
const STEPS = 4095, REACH = 8;        // its heights' steps, and m a step of how far below its roof a shadow reaches
const CELL = 2, SIDE = 250;           // m, and cells a side of a tile
const ORIGIN = [2600000, 1200000];    // its origin
const FAR = 256;                      // cells towards the sun that are looked at
const WIDEST = 4;                     // cells that the ceilings are averaged over at most, where a pixel is that large
const PAD = WIDEST / 2;               // so many cells round a tile are in its ceilings too, so that it goes on into the next
const EDGE = SIDE + 2 * PAD;          // cells a side of a tile's ceilings
const AREA = EDGE + FAR;              // cells a side of what a tile's ceilings are made from
const TILES_A_FRAME = 4;              // made again in a frame
const OUT = 2;                        // cells out from a wall that its shadow is looked up, past those that its own roof is in
const FAR_OFF = Math.cos(2.5 * Math.PI / 180);   // the sun moved by this much: ten minutes, so that a tile coming into view hardly changes
const DARK = 0.85;                    // of the sun a shadow takes: what is lit around it lightens it
const REVEAL_MS = 250;                // the shadows fade in once, as they are first there
const LOAD_AGAIN_MS = 60000;
const f = (v) => v.toFixed(3);        // a float in GLSL

// whole numbers of 16 bits, a texel each
const NUMBERS = { format: THREE.RedIntegerFormat, type: THREE.UnsignedShortType };
const cellTexture = (data, width, height) => Object.assign(
  new THREE.DataTexture(data, width, height, NUMBERS.format, NUMBERS.type), { needsUpdate: true });
const NONE = Object.assign(new THREE.DataArrayTexture(new Uint16Array(1), 1, 1, 1), { ...NUMBERS, needsUpdate: true });

// Close up, the buildings' triangles are drawn into oblique depth maps. The same shear projects receiver and
// caster along the sunlight to PLANE, so that a level surface keeps its resolution at a low sun. There are two, side
// by side in one texture: a wide one round the camera, and a fine one round what it looks at. As the sun is a disc, a
// shadow's edge is sharp at the foot of a wall and soft far from the roof.
const RES = globalThis.matchMedia?.('(pointer: coarse)').matches ? 1024 : 2048;   // a map's texels a side
const MAPS = [{ width: 512, snap: 64, fade: 130 }, { width: 128, snap: 16, fade: 32 }];   // m; drawn again after `snap`
const SUN_WIDTH = 0.037, SOFTEST = 1;        // radians, four times the disc's, or it would hardly show, and m
const TAPS = 16;                             // reads across a soft edge
const AHEAD = 80;                            // m the fine map goes ahead of the camera at most
const CLOSE = 200, KEEP = 24;                // m to the camera; cache this many nearby chunks
const PLANE = 540;                           // m above sea level, as in the caster files
const MIN_SUN = 0.12;                        // near the horizon the shear reaches too far across hills

export function casterGeometry(buffer, { indices }) {
  const index = new Uint32Array(buffer, 0, indices), corners = new Int16Array(buffer, index.byteLength);
  return new THREE.BufferGeometry().setIndex(new THREE.BufferAttribute(index, 1))
    .setAttribute('position', new THREE.BufferAttribute(corners, 4));
}

// `chunks` are the head's casters
function closeShadows(renderer, url, query, invalidate, chunks) {
  const { roofDepth, roofEnds, roofCentres, roofShear, roofEye, roofViews, roofShare } = sunLook;
  const camera = new THREE.Camera(), scene = new THREE.Scene();
  scene.background = new THREE.Color(0);   // the end of no shadow
  const depthTexture = new THREE.DepthTexture(2 * RES, RES, THREE.UnsignedShortType);
  depthTexture.minFilter = depthTexture.magFilter = THREE.LinearFilter;
  depthTexture.compareFunction = THREE.LessEqualCompare;
  const target = new THREE.WebGLRenderTarget(2 * RES, RES, { format: THREE.RGFormat, depthTexture,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  target.scissorTest = true;
  const material = new THREE.RawShaderMaterial({
    uniforms: { centre: { value: null }, width: { value: 0 }, roofShear }, side: THREE.DoubleSide, blending: THREE.NoBlending, toneMapped: false,
    vertexShader: /* glsl */`
      precision highp float;
      uniform mat4 modelMatrix;
      uniform vec2 centre, roofShear;
      uniform float width;
      attribute vec4 position;
      varying vec2 span;
      void main() {
        vec3 p = position.xyz * 0.02 + modelMatrix[3].xyz;
        vec2 xy = p.xy - (p.z - ${f(PLANE)}) * roofShear;
        span = (vec2(position.w * 0.02 + ${f(PLANE)}, p.z) - ${f(FLOOR)}) / ${f(SPAN)};
        gl_Position = vec4((xy - centre) / (0.5 * width), 1.0 - 2.0 * (p.z - ${f(FLOOR)}) / ${f(SPAN)}, 1.0);
      }`,
    fragmentShader: 'precision highp float; varying vec2 span; void main() { gl_FragColor = vec4(span, 0.0, 1.0); }',
  });
  // while the first buildings load, or their first frame would wait for it
  scene.add(new THREE.Mesh(new THREE.BufferGeometry(), material));
  renderer.compile(scene, camera);
  scene.clear();
  const sun = new THREE.Vector3(), centre = new THREE.Vector2(), shear = new THREE.Vector2(), ahead = new THREE.Vector3();
  const at = new THREE.Vector2(), looked = new THREE.Vector2();   // what the maps are to be round
  let altitude, active = [], dirty = false, started = 0, retryAt = Infinity;
  function reset() {
    sun.set(0, 0, 0);
    roofShare.value = started = 0;
    dirty = false;
  }
  // The buildings' feet around a point, the nearer chunks counting more, so that it changes evenly.
  function groundAt({ x, y }) {
    let sum = 0, weights = 0;
    for (const { e, n, foot } of chunks) {
      const weight = 1 / (1e4 + ((e + 0.5) * CELL * SIDE - x) ** 2 + ((n + 0.5) * CELL * SIDE - y) ** 2) ** 2;
      sum += foot * weight;
      weights += weight;
    }
    return sum / weights;
  }
  // whether a chunk's shadows reach a map of this width round a point
  const reaches = ({ min, max }, at, width) => [0, 1].every((i) => {
    const slope = shear.getComponent(i), a = (min[2] - PLANE) * slope, b = (max[2] - PLANE) * slope;
    return min[i] - Math.max(a, b) <= at.getComponent(i) + width / 2 && max[i] - Math.min(a, b) >= at.getComponent(i) - width / 2;
  });
  function select() {
    const eye = roofEye.value;
    retryAt = Infinity;
    // A building well above or below the view can project kilometres
    // away at low sun. Leave long shadows to the height grid.
    active = chunks.filter((c) => c.min[2] < eye.z + CLOSE && c.max[2] > eye.z - CLOSE - MAPS[0].snap && reaches(c, centre, MAPS[0].width));
    for (const chunk of active) {
      chunk.used = performance.now();
      if (chunk.mesh || chunk.loading) continue;
      if (chunk.retryAt > performance.now()) {
        retryAt = Math.min(retryAt, chunk.retryAt);
        continue;
      }
      chunk.loading = true;
      loadGzip(`${url}${chunk.e}-${chunk.n}.bin.gz${query}`, 'low').then((buffer) => {
        chunk.mesh = new THREE.Mesh(casterGeometry(buffer, chunk), material);
        chunk.mesh.position.set((chunk.e + 0.5) * CELL * SIDE, (chunk.n + 0.5) * CELL * SIDE, PLANE);
        chunk.mesh.frustumCulled = false;
        chunk.retryAt = 0;
      }).catch((e) => {
        console.warn(`no close shadows: ${e.message}`);
        chunk.retryAt = performance.now() + LOAD_AGAIN_MS;
        retryAt = Math.min(retryAt, chunk.retryAt);
      }).finally(() => {
        chunk.loading = false;
        invalidate?.();
      });
    }
    dirty = true;
  }
  function drawMap(k, at) {
    const { width, snap } = MAPS[k];
    roofCentres.value[k].copy(at).divideScalar(snap).round().multiplyScalar(snap);
    material.uniforms.centre.value = roofCentres.value[k];
    material.uniforms.width.value = width;
    scene.clear();
    scene.add(...active.filter((c) => reaches(c, roofCentres.value[k], width)).map((c) => c.mesh));
    target.viewport.set(k * RES, 0, RES, RES);
    target.scissor.copy(target.viewport);
    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(previous);
  }
  function draw() {
    const cached = chunks.filter((c) => c.mesh && !active.includes(c)).sort((a, b) => b.used - a.used);
    for (const c of cached.slice(Math.max(0, KEEP - active.length))) {
      c.mesh.geometry.dispose();
      c.mesh = null;
    }
    // one that is missing would leave a hole: the grid has them all
    if (!active.length || active.some((c) => !c.mesh)) {
      roofShare.value = started = 0;
      return;
    }
    roofShear.value.copy(shear);
    drawMap(0, centre);
    drawMap(1, looked);
    // not before: a texture that was never drawn into keeps all that reads it from being drawn
    roofDepth.value = depthTexture;
    roofEnds.value = target.texture;
    if (!roofShare.value) started = performance.now();
  }
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    reset();
    roofDepth.value = roofEnds.value = null;
  });
  return {
    // not for one that is asked for again
    get loading() { return started > 0 || active.some((c) => c.loading && !c.retryAt); },
    // `view` is the camera, `from` takes the scene to LV95 from ORIGIN
    update(view, from, towards) {
      if (towards.z < MIN_SUN) { reset(); return; }
      const eye = roofEye.value.setFromMatrixPosition(view.matrixWorld).applyMatrix4(from);
      const movedSun = !sun.equals(towards);
      // the map there is stays until the one for this sun is drawn
      if (movedSun) {
        sun.copy(towards);
        shear.set(towards.x / towards.z, towards.y / towards.z);
      }
      // where the ground below the camera lies in the map
      const ground = Math.min(Math.max(groundAt(eye), eye.z - CLOSE), eye.z) - PLANE;
      at.set(eye.x - ground * shear.x, eye.y - ground * shear.y);
      // and where what it looks at does, on that ground
      ahead.setFromMatrixColumn(view.matrixWorld, 2).negate().transformDirection(from);
      const far = Math.min((eye.z - PLANE - ground) / Math.max(-ahead.z, 1e-3), AHEAD / Math.max(Math.hypot(ahead.x, ahead.y), 1e-3));
      looked.copy(at).addScaledVector(ahead, far);
      // Travelling along the light can change altitude without moving the projection.
      if (movedSun || performance.now() >= retryAt
        || Math.max(Math.abs(centre.x - at.x), Math.abs(centre.y - at.y), Math.abs(altitude - eye.z)) > MAPS[0].snap) {
        altitude = eye.z;
        centre.copy(at).divideScalar(MAPS[0].snap).round().multiplyScalar(MAPS[0].snap);
        select();
      }
      if (dirty && !active.some((c) => c.loading)) {
        dirty = false;
        draw();
        invalidate?.();
      } else if (!dirty && roofShare.value && roofCentres.value[1].distanceTo(looked) > MAPS[1].snap) drawMap(1, looked);
      // the maps drawn may still be for the sun before
      [at, looked].forEach((point, k) => roofViews.value[k].copy(point).addScaledVector(shear, ground).addScaledVector(roofShear.value, -ground));
      if (started) {
        roofShare.value = Math.min(1, (performance.now() - started) / REVEAL_MS);
        if (roofShare.value === 1) started = 0;
        invalidate?.();
      }
    },
  };
}

// shared by every material that sunShadow changes; `sunShade` 0 (at night, or before the shadows
// are there) skips it all
const sunLook = {
  // the close maps, in LV95 from ORIGIN, projected to PLANE
  roofDepth: { value: null },
  roofEnds: { value: null },                       // how far down a shadow reaches there, and its roof's height
  roofCentres: { value: [new THREE.Vector2(), new THREE.Vector2()] },
  roofShear: { value: new THREE.Vector2() },
  roofEye: { value: new THREE.Vector3() },
  roofViews: { value: [new THREE.Vector2(), new THREE.Vector2()] },   // the ground below the camera, and where it looks
  roofShare: { value: 0 },
  sunCeilings: { value: NONE },                    // the tiles' ceilings, four to a layer
  sunTiles: { value: cellTexture(new Uint16Array(1), 1, 1) },   // which of them is where: from 1, 0 for none
  sunCorner: { value: new THREE.Vector2() },       // the south-west one, in tiles from ORIGIN
  sunFrom: { value: new THREE.Matrix4() },         // the scene to LV95 from ORIGIN
  sunTowards: { value: new THREE.Vector3() },      // to the sun, there
  sunStep: { value: 0 },              // m the sunlight falls in a sweep step
  sunSlope: { value: 0 },             // minor axis per major axis, signed
  sunRise: { value: 0 },                           // m it rises in a m on the level
  sunFall: { value: new THREE.Vector2() },         // and in a m east and north
  sunShade: { value: 0 },
};

// a ceiling's height in 16 bits, 0 for none
const HEIGHT_GLSL = /* glsl */`
  float sunHeight(highp uint v) { return v == 0u ? -1e6 : ${f(FLOOR)} + float(v) * ${(SPAN / 65535).toExponential(8)}; }`;

const texelOf = ({ width }) => width / RES;
const weightOf = ({ width, snap, fade }) => [fade, width / 2 - snap - 1, snap].map(f).join();
const SHADOW_GLSL = /* glsl */`
  uniform highp sampler2DShadow roofDepth;
  uniform sampler2D roofEnds;
  uniform vec2 roofCentres[2], roofViews[2], roofShear;
  uniform vec3 roofEye;
  uniform float roofShare;
  uniform highp usampler2DArray sunCeilings;
  uniform highp usampler2D sunTiles;
  uniform mat4 sunFrom;
  uniform vec3 sunTowards;
  uniform vec2 sunCorner, sunFall;
  uniform float sunRise, sunShade, sunSlope, sunStep;
  ${HEIGHT_GLSL}
  // from the grid, at a point in LV95 from ORIGIN
  float distantSun(vec3 p, vec3 n, vec2 wide) {
    vec2 off = ${f(OUT * CELL)} * normalize(n).xy, at = (p.xy + off) / ${f(CELL)} - 0.5;
    float spread = clamp(floor(max(wide.x, wide.y)), 1.0, ${f(WIDEST)});
    vec2 tile = floor((at + (spread == 1.0 ? 0.5 : 0.0)) / ${f(SIDE)});
    ivec2 k = ivec2(tile - sunCorner);
    if (any(lessThan(k, ivec2(0))) || any(greaterThanEqual(k, textureSize(sunTiles, 0)))) return 1.0;
    int number = int(texelFetch(sunTiles, k, 0).r) - 1;
    if (number < 0) return 1.0;
    ivec2 corner = ivec2(number & 1, (number >> 1) & 1) * ${EDGE} + ${PAD};
    int layer = number >> 2;
    ivec2 base = corner - ivec2(tile * ${f(SIDE)});
    ivec2 a, b, stepAcross;
    vec2 t;
    if (spread == 1.0) {
      // Interpolate along the same rays as the sweep. Each column stores a ray
      // in the row nearest its true position. Undo that rounding before blending
      // so a straight shadow doesn't jog sideways whenever the row changes.
      bool east = abs(sunTowards.x) >= abs(sunTowards.y);
      vec2 xy = east ? at : at.yx;
      vec2 ray = vec2(xy.x, xy.y - xy.x * sunSlope);
      t = fract(ray);
      vec2 columns = floor(ray.x) + vec2(0, 1);
      vec2 rows = floor(ray.y) + floor(columns * sunSlope + 0.5);
      ivec2 left = ivec2(columns.x, rows.x), right = ivec2(columns.y, rows.y);
      a = base + (east ? left : left.yx);
      b = base + (east ? right : right.yx);
      stepAcross = east ? ivec2(0, 1) : ivec2(1, 0);
    } else {
      // Four samples spread over a distant pixel.
      ivec2 i = base + ivec2(floor(at));
      a = i - int(floor(0.5 * spread));
      b = a + ivec2(spread, 0);
      stepAcross = ivec2(0, spread);
    }
    // the ceilings there are higher or lower than at the wall by what the sunlight falls on the way out from it
    float z = p.z + dot(off, sunFall) + 0.25 + ${f(0.12 * CELL)} * sunRise, soft = 0.22 + ${f(0.22 * Math.sqrt(CELL))} * sunRise;
    vec4 c = vec4(sunHeight(texelFetch(sunCeilings, ivec3(a, layer), 0).r), sunHeight(texelFetch(sunCeilings, ivec3(b, layer), 0).r),
      sunHeight(texelFetch(sunCeilings, ivec3(a + stepAcross, layer), 0).r), sunHeight(texelFetch(sunCeilings, ivec3(b + stepAcross, layer), 0).r));
    if (spread > 1.0) return dot(smoothstep(c - soft, c + soft, vec4(z)), vec4(0.25));
    // Keep the slope of a roof until after interpolation. Limit the influence
    // of a missing or much lower neighbour at the silhouette.
    float limit = soft + sunStep;
    vec4 d = clamp(z - c, -limit, limit);
    float gap = mix(mix(d.x, d.y, t.x), mix(d.z, d.w, t.x), t.y);
    return smoothstep(-soft, soft, gap);
  }
  // m to stay clear of the surface itself
  float roofOff(float texel) { return 0.06 + 0.7 * texel; }
  float roofRead(int map, float texel, vec2 to, float z) {
    return textureLod(roofDepth, vec3((to / texel / ${f(RES)} + 0.5 + vec2(map, 0)) * vec2(0.5, 1.0), 1.0 - (z - ${f(FLOOR)}) / ${f(SPAN)}), 0.0);
  }
  // The share of a map's texels round a point that let the sun through, over an edge soft m wide. The reads follow the
  // lit surface, or a wall or a steep roof would shade itself.
  float roofSun(vec3 p, vec3 n, int map, float texel, float soft) {
    vec3 receiver = p + roofOff(texel) * n;
    vec2 xy = receiver.xy - (receiver.z - ${f(PLANE)}) * roofShear - roofCentres[map];
    vec2 rise = -n.xy / max(dot(n, vec3(roofShear, 1.0)), 0.05);
    float z = receiver.z + 0.04 - dot(rise, xy);
    if (soft > 3.0 * texel) {
      float lit = 0.0;
      for (int k = 0; k < ${TAPS}; k++) {   // evenly over a disc
        float angle = float(k) * 2.39996;
        vec2 to = xy + 0.5 * soft * sqrt((float(k) + 0.5) / ${f(TAPS)}) * vec2(cos(angle), sin(angle));
        lit += roofRead(map, texel, to, z + dot(rise, to));
      }
      return lit / ${f(TAPS)};
    }
    // Four reads make a tent three texels wide. One alone leaves the texels' steps on an edge.
    vec2 at = xy / texel + 0.5, base = floor(at), t = at - base;
    vec2 w0 = 3.0 - 2.0 * t, w1 = 1.0 + 2.0 * t;
    vec2 a = (base + (2.0 - t) / w0 - 1.5) * texel, b = (base + t / w1 + 0.5) * texel;
    vec2 c = vec2(b.x, a.y), d = vec2(a.x, b.y);
    return (w0.x * w0.y * roofRead(map, texel, a, z + dot(rise, a)) + w1.x * w0.y * roofRead(map, texel, c, z + dot(rise, c))
      + w0.x * w1.y * roofRead(map, texel, d, z + dot(rise, d)) + w1.x * w1.y * roofRead(map, texel, b, z + dot(rise, b))) / 16.0;
  }
  // how much a map counts at a place in it: it ends short of its edge, and evenly round the view
  float roofWeight(vec2 xy, int map, float fade, float end, float snap) {
    vec2 edge = max(abs(xy - roofViews[map]), abs(xy - roofCentres[map]) - snap);
    return 1.0 - smoothstep(fade, end, max(edge.x, edge.y));
  }
  // the share of the sun that reaches a point of the scene on a surface facing n
  float sunReaching(vec3 world, vec3 nWorld) {
    vec3 n = normalize(mat3(sunFrom) * nWorld), p = (sunFrom * vec4(world, 1.0)).xyz;
    vec2 wide = fwidth(p.xy) / ${f(CELL)};
    if (dot(n, sunTowards) <= 0.0) return 1.0;   // turned away, dark anyway
    vec2 xy = p.xy - (p.z - ${f(PLANE)}) * roofShear;
    float weight = roofShare * (1.0 - smoothstep(130.0, ${f(CLOSE)}, distance(p, roofEye)));
    if (weight > 0.0) weight *= roofWeight(xy, 0, ${weightOf(MAPS[0])});
    if (weight <= 0.0) return distantSun(p, n, wide);
    // the roofs round here towards the sun: how far down their shadow reaches, and their height
    // Looked for as far out as the filters read, which start from a little off the surface.
    float texel = ${f(texelOf(MAPS[0]))}, off = roofOff(texel);
    float reach = max(${f(SOFTEST / 2)}, 1.5 * texel) + (off - roofOff(${texelOf(MAPS[1])})) * length(roofShear);
    vec2 middle = xy + off * (n.xy - n.z * roofShear) - roofCentres[0], sum = vec2(0.0);
    float lowest = 1e6;
    bool ended = false;
    for (int k = 0; k < 9; k++) {
      vec2 to = middle + (vec2(k % 3, k / 3) - 1.0) * reach;
      vec2 roof = ${f(FLOOR)} + ${f(SPAN)} * texelFetch(roofEnds, ivec2(to / texel + ${f(RES / 2)}), 0).rg;
      if (roof.y < p.z - 1.0) continue;
      ended = ended || p.z < roof.x;
      sum += vec2(roof.y, 1.0);
      lowest = min(lowest, roof.y);
    }
    float lit = 1.0;
    // The hills throw no shadow, so a roof's ends some way below it. It may hide a lower one here: the grid has both.
    if (ended) lit = distantSun(p, n, wide);
    else if (sum.y == 9.0 && lowest > p.z + 2.0) lit = 0.0;   // well within a shadow
    else if (sum.y > 0.0) {
      float soft = min(max(sum.x / sum.y - p.z, 0.0) / sunTowards.z * ${SUN_WIDTH}, ${f(SOFTEST)});
      float fine = roofWeight(xy, 1, ${weightOf(MAPS[1])});
      if (fine < 1.0) lit = roofSun(p, n, 0, texel, soft);
      if (fine > 0.0) lit = mix(lit, roofSun(p, n, 1, ${texelOf(MAPS[1])}, soft), fine);
    }
    if (weight >= 1.0) return lit;
    return mix(distantSun(p, n, wide), lit, weight);
  }`;

// Takes the sun from an outdoor MeshLambertMaterial where it is in the buildings' shadow; before
// anything else that shines is added to directDiffuse. Its fragment shader has vCityWorld (city.js).
export function sunShadow(shader) {
  Object.assign(shader.uniforms, sunLook);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${SHADOW_GLSL}`)
    .replace('#include <lights_fragment_end>', `
      if (sunShade > 0.0)
        reflectedLight.directDiffuse *= mix(1.0, sunReaching(vCityWorld, cityN), ${f(DARK)} * sunShade);
      #include <lights_fragment_end>`);
}

// The build's file: its head, and `heights(cells, width, height, x0, y0)`, which fills `cells` with the heights of the
// cells from (x0, y0) on, counted from ORIGIN, row by row from the south-west, 0 where there is no roof.
export function readHeights(buffer) {
  const { head, at } = jsonHeader(buffer, 'CSUN', 'shadows/heights');
  if (head.floor !== FLOOR || head.span !== SPAN || head.reach !== REACH || head.cell !== CELL || head.side !== SIDE
    || head.origin.join() !== ORIGIN.join())
    throw new Error('shadows/heights.bin: other heights than sun.js reads');
  const numbers = new Uint16Array(buffer, at), rows = new Map();
  let k = 0;
  for (const tile of head.tiles) {
    const starts = new Uint32Array(SIDE);
    for (let y = 0; y < SIDE; y++) {
      starts[y] = k;
      for (let runs = numbers[k++]; runs; runs--) k += 2 + numbers[k + 1];
    }
    rows.set(tile.join(), starts);
  }
  return { head, heights(cells, width, height, x0, y0) {
    cells.fill(0);
    for (let n = Math.floor(y0 / SIDE); n * SIDE < y0 + height; n++) for (let e = Math.floor(x0 / SIDE); e * SIDE < x0 + width; e++) {
      const starts = rows.get(`${e},${n}`), left = e * SIDE - x0;
      if (!starts) continue;
      for (let y = Math.max(0, y0 - n * SIDE); y < SIDE && n * SIDE + y < y0 + height; y++) {
        const row = (n * SIDE + y - y0) * width;
        let k = starts[y];
        for (let runs = numbers[k++]; runs; runs--) {
          const from = left + numbers[k++], length = numbers[k++], end = Math.min(length, width - from);
          for (let i = Math.max(0, -from); i < end; i++) cells[row + from + i] = numbers[k + i];
          k += length;
        }
      }
    }
  } };
}

// Each pass takes, for a cell, the highest of the ceilings before it at `count` steps of `stride` cells towards the sun.
// The first takes the build's heights. Between the passes a ceiling's height is in the upper 16 bits, and in the lower how
// many 256ths of a m its shadow may still fall. The last leaves the height alone.
const sweepMaterial = () => new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
  uniforms: { before: { value: null }, area: { value: new THREE.Vector2() }, from: { value: new THREE.Vector2() }, to: { value: new THREE.Vector2() },
    slope: sunLook.sunSlope, fall: sunLook.sunStep, stride: { value: 1 }, count: { value: 8 }, first: { value: true }, last: { value: false } },
  vertexShader: 'void main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }',
  fragmentShader: /* glsl */`
    out highp uint result;
    uniform highp usampler2D before;
    uniform vec2 area, from, to;   // the cell from ORIGIN that \`before\` starts at, the pixel's in it, and the way to the sun
    uniform float slope, fall;   // the way's minor axis per major one, and m the sunlight falls in a step
    uniform int stride, count;
    uniform bool first, last;
    ${HEIGHT_GLSL}
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy + from);
      bool east = abs(to.x) >= abs(to.y);
      vec2 way = east ? to : to.yx;
      int turn = way.x > 0.0 ? 1 : -1, u = (east ? p.x + int(area.x) : p.y + int(area.y));
      float here = floor(float(u) * slope + 0.5);
      // The highest and how far it may still fall. A shadow ends where it has fallen past its building's reach: the hills throw none, so one from a
      // house on the Gurten would lie on the valley with nothing to be seen that throws it. The reach goes with the
      // highest, so a lower house's shadow behind a hillside one's may be cut short.
      vec2 best = vec2(-1e6, 0.0);
      for (int k = 0; k < count; k++) {
        int d = k * stride;
        ivec2 q = ivec2(turn * d, int(floor(float(u + turn * d) * slope + 0.5) - here));
        highp uint v = texelFetch(before, p + (east ? q : q.yx), 0).r;
        if (v == 0u) continue;
        vec2 found = first ? vec2(${f(FLOOR)} + float(v >> 4) * ${(SPAN / STEPS).toExponential(8)}, float(v & 15u) * ${f(REACH)})
          : vec2(sunHeight(v >> 16), float(v & 65535u) / 256.0);
        found -= float(d) * fall;
        if (found.x > best.x && found.y >= 0.0) best = found;
      }
      highp uint v = uint(clamp((best.x - ${f(FLOOR)}) / ${f(SPAN)}, 0.0, 1.0) * 65535.0 + 0.5);
      result = v == 0u || last ? v : v << 16 | uint(best.y * 256.0);
    }`,
});

// `after` is waited for before the heights are downloaded, and `setSun` for the sun to be up. They are asked for before
// more tiles: shadows that come long after the houses change the colour of whole walls and roofs.
export function createSunShadows({ url, query = '', frame, renderer, invalidate, after }) {
  const from = sunLook.sunFrom.value.makeTranslation(-ORIGIN[0], -ORIGIN[1], 0).multiply(frame.clone().invert());
  const towards = sunLook.sunTowards.value;   // to the sun, in LV95
  const targets = { ...NUMBERS, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false };
  const material = sweepMaterial(), camera = new THREE.Camera();
  const screen = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3)), material);
  screen.frustumCulled = false;

  let share = 0;        // how much of the shadows to show, 0 with the sun down
  let close = null;     // the depth map
  let tiles = null;     // [{ e, n, number, box in the scene, sun: where it was when its ceilings were made }]
  let heights, cells, roofs, between, ceilings;
  // heights that failed are asked for again as setSun is called, LOAD_AGAIN_MS later at the earliest,
  // without the view counting as loading
  let asked = false, retryAt = 0, waiting = false;
  function load() {
    asked = true;
    waiting = !retryAt;
    Promise.resolve(after).then(() => loadGzip(`${url}heights.bin.gz${query}`, 'high')).then((buffer) => {
      const file = readHeights(buffer), found = file.head.tiles;
      if (!found.length) return;
      close = closeShadows(renderer, url, query, invalidate, file.head.casters);
      heights = file.heights;
      cells = new Uint16Array(AREA * AREA);
      roofs = cellTexture(cells, AREA, AREA);
      between = [0, 1].map(() => new THREE.WebGLRenderTarget(AREA, AREA, { ...targets, type: THREE.UnsignedIntType }));
      ceilings = new THREE.WebGLArrayRenderTarget(2 * EDGE, 2 * EDGE, Math.ceil(found.length / 4), targets);
      const [low, high] = [Math.min, Math.max].map((most) => [0, 1].map((k) => most(...found.map((tile) => tile[k]))));
      const width = high[0] - low[0] + 1, numbers = new Uint16Array(width * (high[1] - low[1] + 1));
      tiles = found.map(([e, n], number) => {
        numbers[(n - low[1]) * width + e - low[0]] = number + 1;
        const west = ORIGIN[0] + e * SIDE * CELL, south = ORIGIN[1] + n * SIDE * CELL, size = SIDE * CELL;
        const box = new THREE.Box3(new THREE.Vector3(west, south, FLOOR), new THREE.Vector3(west + size, south + size, FLOOR + SPAN)).applyMatrix4(frame);
        return { e, n, number, box, sun: null };
      });
      sunLook.sunTiles.value = cellTexture(numbers, width, high[1] - low[1] + 1);
      sunLook.sunCorner.value.set(...low);
      sunLook.sunCeilings.value = ceilings.texture;
    }).catch((e) => {
      console.warn(`no sun shadows: ${e.message}`);
      asked = false;
      retryAt = performance.now() + LOAD_AGAIN_MS;
    }).finally(() => {
      waiting = false;
      invalidate?.();
    });
  }

  // a tile's ceilings
  function sweep(tile) {
    const u = material.uniforms;
    // what they are made from reaches from it towards the sun
    const west = towards.x < 0 ? FAR : 0, south = towards.y < 0 ? FAR : 0;
    u.area.value.set(tile.e * SIDE - PAD - west, tile.n * SIDE - PAD - south);
    heights(cells, AREA, AREA, u.area.value.x, u.area.value.y);
    roofs.needsUpdate = true;
    u.to.value.copy(towards);
    const draw = (before, stride, count, into, layer) => {
      u.before.value = before;
      u.stride.value = stride;
      u.count.value = count;
      u.first.value = before === roofs;
      u.last.value = into === ceilings;
      renderer.setRenderTarget(into, layer);
      renderer.render(screen, camera);
    };
    u.from.value.set(0, 0);
    draw(roofs, 1, 8, between[0]);
    draw(between[0].texture, 8, 8, between[1]);
    const x = (tile.number & 1) * EDGE, y = ((tile.number >> 1) & 1) * EDGE;
    u.from.value.set(west - x, south - y);
    ceilings.viewport.set(x, y, EDGE, EDGE);
    draw(between[1].texture, 64, FAR / 64, ceilings, tile.number >> 2);
    tile.sun = towards.clone();
  }

  const frustum = new THREE.Frustum(), seen = new THREE.Matrix4(), eye = new THREE.Vector3(), sunNow = new THREE.Vector3();
  let making = false, shownAt = 0;   // whether there are tiles still to be made, and when they were first shown
  // how close to where it is the sun was for a tile, as a cosine
  const fit = (tile) => (tile.sun ? tile.sun.dot(towards) : -1);
  // a lost context takes the ceilings with it (three.js makes the rest again)
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    for (const tile of tiles ?? []) tile.sun = null;
    making = !!tiles;
    invalidate?.();
  });
  return {
    // the heights or the shadows of the view still to come
    get loading() { return share > 0 && (waiting || making || close?.loading); },
    // whether they are drawn
    get shown() { return sunLook.sunShade.value > 0; },
    // whether those close by are drawn from the buildings themselves
    get close() { return sunLook.roofShare.value > 0; },
    // the direction to the sun in the scene, and its altitude in degrees
    setSun(dir, deg) {
      sunNow.copy(dir).transformDirection(from);
      // close to the horizon, where the shadows are longer than FAR, they fade out;
      // straight overhead there are none
      const t = Math.min(Math.max((deg - 0.2) / 2.3, 0), 1);
      share = Math.hypot(sunNow.x, sunNow.y) > 1e-3 ? t * t * (3 - 2 * t) : 0;
      if (!share) sunLook.sunShade.value = 0;
      else if (sunNow.dot(towards) < 0.9999995) {   // 0.06°
        towards.copy(sunNow);
        const along = Math.hypot(towards.x, towards.y);
        const [major, minor] = Math.abs(towards.x) >= Math.abs(towards.y) ? [towards.x, towards.y] : [towards.y, towards.x];
        sunLook.sunStep.value = towards.z / Math.abs(major) * CELL;
        sunLook.sunSlope.value = minor / major;
        sunLook.sunRise.value = towards.z / along;
        sunLook.sunFall.value.copy(towards).multiplyScalar(towards.z / along ** 2);
        making = !!tiles;
      }
      if (share && !asked && performance.now() >= retryAt) load();
      invalidate?.();
    },
    // before each frame, with the camera's matrices up to date
    update(camera) {
      if (!share || !tiles) return;
      close.update(camera, from, towards);
      const old = tiles.filter((tile) => !tile.sun?.equals(towards));
      if (old.length) {
        frustum.setFromProjectionMatrix(seen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        eye.setFromMatrixPosition(camera.matrixWorld);
        const inView = old.filter((tile) => frustum.intersectsBox(tile.box));
        // those in view, the farthest off first and of the same the nearest; then the others that are far off or were never
        // made, so that they are there when the view gets to them
        const next = inView.length ? inView.sort((a, b) => fit(a) - fit(b) || a.box.distanceToPoint(eye) - b.box.distanceToPoint(eye))
          : old.filter((tile) => fit(tile) < FAR_OFF);
        const target = renderer.getRenderTarget(), { autoClear } = renderer;
        renderer.autoClear = false;
        for (const tile of next.slice(0, TILES_A_FRAME)) sweep(tile);
        renderer.setRenderTarget(target);
        renderer.autoClear = autoClear;
        making = next.length > TILES_A_FRAME || old.some((tile) => fit(tile) < FAR_OFF);
        // no redraw is asked for until all in view are there
        if (inView.length && inView.length <= TILES_A_FRAME) invalidate?.();
        if (!shownAt && inView.some((tile) => !tile.sun)) return;
      } else making = false;
      shownAt ||= performance.now();
      const shade = share * Math.min((performance.now() - shownAt) / REVEAL_MS, 1);
      if (shade !== sunLook.sunShade.value) invalidate?.();
      sunLook.sunShade.value = shade;
    },
  };
}
