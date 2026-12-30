// The shadows the buildings throw by day, without drawing the city again from the sun, as a shadow
// map would for every step the sun or the camera takes. The build has the height of the roofs in cells of
// 2 m, for all of the city (build/shadows.mjs). From those the GPU works out, for each cell, how high the shadow over
// it reaches (its ceiling): the highest roof towards the sun, less what the sunlight falls on the way, while that is
// no more than its building's own height and a little. What is below the ceiling is in the shade.
//
// There is one grid of ceilings, which stays where it is and has the same cells everywhere, so that neither moving nor
// zooming changes a shadow. Sharper ones round the camera and coarser ones beyond gave whole walls and roofs another
// colour as the one took over from the other: with cells of 4 m from 1.5 km on still 6% of the walls' pixels.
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
const REVEAL_MS = 250;                // the shadows fade in once, as they are first there
const LOAD_AGAIN_MS = 60000;
const f = (v) => v.toFixed(3);        // a float in GLSL

// whole numbers of 16 bits, a texel each
const NUMBERS = { format: THREE.RedIntegerFormat, type: THREE.UnsignedShortType };
const cellTexture = (data, width, height) => Object.assign(
  new THREE.DataTexture(data, width, height, NUMBERS.format, NUMBERS.type), { needsUpdate: true });
const NONE = Object.assign(new THREE.DataArrayTexture(new Uint16Array(1), 1, 1, 1), { ...NUMBERS, needsUpdate: true });

// shared by every material that sunShadow changes; `sunShade` 0 (at night, or before the shadows
// are there) skips it all
const sunLook = {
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

const SHADOW_GLSL = /* glsl */`
  uniform highp usampler2DArray sunCeilings;
  uniform highp usampler2D sunTiles;
  uniform mat4 sunFrom;
  uniform vec3 sunTowards;
  uniform vec2 sunCorner, sunFall;
  uniform float sunRise, sunShade, sunSlope, sunStep;
  ${HEIGHT_GLSL}
  // the share of the sun that reaches a point of the scene on a surface facing n
  float sunReaching(vec3 world, vec3 nWorld) {
    vec3 n = mat3(sunFrom) * nWorld, p = (sunFrom * vec4(world, 1.0)).xyz;
    vec2 wide = fwidth(p.xy) / ${f(CELL)};
    if (dot(n, sunTowards) <= 0.0) return 1.0;   // turned away, dark anyway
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
  }`;

// Takes the sun from an outdoor MeshLambertMaterial where it is in the buildings' shadow; before
// anything else that shines is added to directDiffuse. Its fragment shader has vCityWorld (city.js).
export function sunShadow(shader) {
  Object.assign(shader.uniforms, sunLook);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${SHADOW_GLSL}`)
    .replace('#include <lights_fragment_end>', `
      if (sunShade > 0.0)
        reflectedLight.directDiffuse *= mix(1.0, sunReaching(vCityWorld, cityN), sunShade);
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
    uniform float slope, fall;            // m the sunlight falls in a step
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
    get loading() { return share > 0 && (waiting || making); },
    // whether they are drawn
    get shown() { return sunLook.sunShade.value > 0; },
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
        sunLook.sunStep.value = towards.z / Math.max(Math.abs(towards.x), Math.abs(towards.y)) * CELL;
        sunLook.sunSlope.value = Math.abs(towards.x) >= Math.abs(towards.y) ? towards.y / towards.x : towards.x / towards.y;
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
