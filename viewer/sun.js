// The shadows the buildings throw by day, without drawing the city again from the sun, as a shadow
// map would for every step the sun or the camera takes. The build has the height of the highest
// roof in each square metre round the city and in each 8 m of all of it (build/shadows.mjs). From
// those the GPU works out, for each spot, how high the shadow over it reaches (its ceiling): the
// highest roof towards the sun, less what the sunlight falls on the way. What is below the
// ceiling is in the shade.
//
// The ceilings are on a grid turned to the sun, so that the way to it is along a row, and the
// highest of 512 texels takes three passes of 8 (16 half steps, then every 8th and every 64th
// texel). Two such grids: a fine one of 1 m round where the camera looks, and a coarse one of the
// whole city beyond. They are made again when the sun has moved, the fine one also once the camera
// looks somewhere else. Only the buildings throw shadows, each solid up to its roof.
import * as THREE from 'three';
import { jsonHeader, loadGzip } from './layer.js';

const FLOOR = 450, SPAN = 300;        // m above the sea, as in build/shadows.mjs
const ORIGIN = [2600000, 1200000];    // its origin
const SQUARE = 1000;                  // m, its squares, of 1 m a texel
const FINE = [1024, 1024], COARSE = [2048, 1152];   // texels of the ceilings
const AHEAD = 256;                    // m of the fine grid towards the sun kept for what throws the shadows
const MOVE = 220;                     // m the camera's focus moves before the fine grid follows it
const BLOCK = 2;                      // squares a side whose heights are on the GPU
const EDGE = 350;                     // m from the block's edge at which another is loaded
const KEEP = 16;                      // squares kept in memory once loaded, the BLOCK's on the GPU too
const GROUND = 540;                   // m above the sea, about, to find where the camera looks
const FAST = 300;                     // m/s of the focus, from which the coarse shadows have to do
const HIGH = [2000, 3000];            // m of the eye over the ground between which the fine ones fade out:
                                      // from there they are a small patch of what is in view
const RETRY_MS = 10000, LOAD_AGAIN_MS = 60000;
const f = (v) => v.toFixed(3);        // a float in GLSL

const heightTexture = (data, width, height) => {
  const t = new THREE.DataTexture(data, width, height, THREE.RGFormat, THREE.UnsignedByteType);
  t.needsUpdate = true;
  return t;
};
const EMPTY = heightTexture(new Uint8Array(2), 1, 1);

// shared by every material that sunShadow changes; `sunShade` 0 (at night, or before the heights
// are in) skips it all
const sunLook = {
  sunFine: { value: EMPTY },
  sunCoarse: { value: EMPTY },
  sunFrom: { value: new THREE.Matrix4() },         // the scene to LV95 from ORIGIN
  sunTowards: { value: new THREE.Vector3() },      // to the sun, there
  sunFineMiddle: { value: new THREE.Vector2() },
  sunCoarseMiddle: { value: new THREE.Vector2() },
  sunCoarseStep: { value: new THREE.Vector2(1, 1) },   // m a texel, along and across the sun
  sunFineIn: { value: 0 },
  sunShade: { value: 0 },
};

// a height in two bytes
const HEIGHT_GLSL = /* glsl */`
  float sunHeight(vec2 bytes) {
    float v = dot(floor(bytes * 255.0 + 0.5), vec2(256.0, 1.0));
    return v < 0.5 ? -1e6 : ${f(FLOOR)} + v * ${(SPAN / 65535).toExponential(8)};
  }`;

const SHADOW_GLSL = /* glsl */`
  uniform sampler2D sunFine, sunCoarse;
  uniform mat4 sunFrom;
  uniform vec3 sunTowards;
  uniform vec2 sunFineMiddle, sunCoarseMiddle, sunCoarseStep;
  uniform float sunFineIn, sunShade;
  ${HEIGHT_GLSL}
  // the share of the sun at height z, between the four ceilings round p, within \`soft\` m of each
  float sunOver(sampler2D ceilings, vec2 p, float z, float soft) {
    ivec2 i = clamp(ivec2(floor(p - 0.5)), ivec2(0), textureSize(ceilings, 0) - 2);
    vec2 t = clamp(p - 0.5 - vec2(i), 0.0, 1.0);
    vec4 c = vec4(sunHeight(texelFetch(ceilings, i, 0).rg), sunHeight(texelFetch(ceilings, i + ivec2(1, 0), 0).rg),
      sunHeight(texelFetch(ceilings, i + ivec2(0, 1), 0).rg), sunHeight(texelFetch(ceilings, i + ivec2(1), 0).rg));
    vec4 over = smoothstep(c - soft, c + soft, vec4(z));
    return mix(mix(over.x, over.y, t.x), mix(over.z, over.w, t.x), t.y);
  }
  // the share of the sun that reaches a point of the scene on a surface facing n
  float sunReaching(vec3 world, vec3 nWorld) {
    vec3 n = normalize(mat3(sunFrom) * nWorld);
    if (dot(n, sunTowards) <= 0.0) return 1.0;   // turned away, dark anyway
    vec3 p = (sunFrom * vec4(world, 1.0)).xyz;
    float along = length(sunTowards.xy), rise = sunTowards.z / along;
    vec2 to = sunTowards.xy / along, across = vec2(-to.y, to.x);
    // looked up out from a wall, as far as its own roof can be in the four texels round the point
    // (√2 to a texel's middle, √½ to its corner): any nearer, sun along the wall left it in stripes
    vec2 d = p.xy + 2.2 * n.xy - sunFineMiddle;
    vec2 at = vec2(dot(d, to), dot(d, across)) + ${f(FINE[0] / 2)};
    vec2 inside = min(at - 8.0, vec2(${f(FINE[0] - AHEAD - 8)}, ${f(FINE[1] - 8)}) - at);
    float fine = smoothstep(0.0, 32.0, min(inside.x, inside.y)) * sunFineIn;
    float near = fine > 0.0 ? sunOver(sunFine, at, p.z + 0.25 + 0.15 * rise, 0.22 + 0.35 * rise) : 1.0;
    if (fine >= 1.0) return near;
    float texel = max(sunCoarseStep.x, sunCoarseStep.y);
    d = p.xy + 1.25 * texel * n.xy - sunCoarseMiddle;
    at = vec2(dot(d, to), dot(d, across)) / sunCoarseStep + vec2(${f(COARSE[0] / 2)}, ${f(COARSE[1] / 2)});
    float far = any(lessThan(at, vec2(1.0))) || any(greaterThan(at, vec2(${f(COARSE[0] - 2)}, ${f(COARSE[1] - 2)}))) ? 1.0
      : sunOver(sunCoarse, at, p.z + 0.35 + 0.2 * texel * rise, 0.4 + 0.35 * texel * rise);
    return mix(far, near, fine);
  }`;

// Takes the sun from an outdoor MeshLambertMaterial where it is in the buildings' shadow; before
// anything else that shines is added to directDiffuse. Its fragment shader has vCityWorld (city.js).
export function sunShadow(shader) {
  Object.assign(shader.uniforms, sunLook);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${SHADOW_GLSL}`)
    .replace('#include <lights_fragment_end>', `
      if (sunShade > 0.0)
        reflectedLight.directDiffuse *= mix(1.0, sunReaching(vCityWorld, (vec4(geometryNormal, 0.0) * viewMatrix).xyz), sunShade);
      #include <lights_fragment_end>`);
}

const pass = (uniforms, body) => new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false, uniforms,
  vertexShader: 'void main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }',
  fragmentShader: /* glsl */`
    out vec4 result;
    uniform float fall;   // m the sunlight falls in a texel
    ${HEIGHT_GLSL}
    ${body}
    void main() {
      float v = floor(clamp((highest() - ${f(FLOOR)}) / ${f(SPAN)}, 0.0, 1.0) * 65535.0 + 0.5);
      result = vec4(vec2(floor(v / 256.0), mod(v, 256.0)) / 255.0, 0.0, 1.0);
    }`,
});

// `after` is waited for before the heights are downloaded, and `setSun` for the sun to be up.
export function createSunShadows({ url, query = '', frame, renderer, invalidate, after }) {
  const from = sunLook.sunFrom.value.makeTranslation(-ORIGIN[0], -ORIGIN[1], 0).multiply(frame.clone().invert());
  // the first pass: from the heights, 16 half steps towards the sun, the block's where it has them
  const first = pass({
    fall: { value: 0 }, block: { value: Array(BLOCK * BLOCK).fill(EMPTY) }, city: { value: EMPTY }, blockCorner: { value: new THREE.Vector2() },
    cityCorner: { value: new THREE.Vector2() }, cell: { value: 1 }, useBlock: { value: false },
    middle: { value: new THREE.Vector2() }, size: { value: new THREE.Vector2() }, texel: { value: new THREE.Vector2() },
    to: { value: new THREE.Vector2() },
  }, /* glsl */`
    uniform sampler2D block[${BLOCK * BLOCK}], city;
    uniform vec2 blockCorner, cityCorner, middle, size, texel, to;
    uniform float cell;
    uniform bool useBlock;
    float roof(vec2 p) {
      ivec2 i = ivec2(floor(p - blockCorner));
      if (useBlock && all(greaterThanEqual(i, ivec2(0))) && all(lessThan(i, ivec2(${BLOCK * SQUARE})))) {
        ivec2 square = i / ${SQUARE}, t = i % ${SQUARE};
        // a square without buildings is EMPTY, a texel of no height
        ${[...Array(BLOCK * BLOCK).keys()].map((k) => `if (square == ivec2(${k % BLOCK}, ${Math.floor(k / BLOCK)}))
          return all(lessThan(t, textureSize(block[${k}], 0))) ? sunHeight(texelFetch(block[${k}], t, 0).rg) : -1e6;`).join('\n        ')}
      }
      i = ivec2(floor((p - cityCorner) / cell));
      return all(greaterThanEqual(i, ivec2(0))) && all(lessThan(i, textureSize(city, 0))) ? sunHeight(texelFetch(city, i, 0).rg) : -1e6;
    }
    float highest() {
      vec2 d = (gl_FragCoord.xy - 0.5 * size) * texel, p = middle + d.x * to + d.y * vec2(-to.y, to.x);
      float h = -1e6;
      for (float k = 0.5; k <= 8.0; k += 0.5) h = max(h, roof(p + k * texel.x * to) - k * fall);
      return h;
    }`);
  const next = pass({ fall: { value: 0 }, before: { value: null }, stride: { value: 8 } }, /* glsl */`
    uniform sampler2D before;
    uniform int stride;
    float highest() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      float h = -1e6;
      for (int k = 0; k < 8 && p.x < textureSize(before, 0).x; k++, p.x += stride)
        h = max(h, sunHeight(texelFetch(before, p, 0).rg) - float(k * stride) * fall);
      return h;
    }`);
  const screen = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3)), first);
  screen.frustumCulled = false;
  const camera = new THREE.Camera();

  // one of the two grids: its ceilings, and a second target the passes go through
  const grid = (size) => {
    const [ceilings, between] = [0, 1].map(() => new THREE.WebGLRenderTarget(...size, { format: THREE.RGFormat,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false }));
    return { size, ceilings, between, dirty: true };
  };
  let fine = null, coarse = null;
  function sweep({ size, ceilings, between }, middle, texel, useBlock) {
    const u = first.uniforms, target = renderer.getRenderTarget();
    const along = Math.hypot(towards.x, towards.y);
    u.fall.value = next.uniforms.fall.value = towards.z / along * texel.x;
    u.to.value.set(towards.x, towards.y).divideScalar(along);
    u.size.value.set(...size);
    u.middle.value.copy(middle);
    u.texel.value.copy(texel);
    u.useBlock.value = useBlock;
    const draw = (material, into) => {
      screen.material = material;
      renderer.setRenderTarget(into);
      renderer.render(screen, camera);
    };
    draw(first, ceilings);
    next.uniforms.before.value = ceilings.texture;
    next.uniforms.stride.value = 8;
    draw(next, between);
    next.uniforms.before.value = between.texture;
    next.uniforms.stride.value = 64;
    draw(next, ceilings);
    renderer.setRenderTarget(target);
  }

  const towards = sunLook.sunTowards.value;   // to the sun, in LV95
  let share = 0;        // how much of the shadows to show, 0 with the sun down
  // heights that failed are asked for again as setSun is called, LOAD_AGAIN_MS later at the earliest,
  // without the view counting as loading
  let head = null, asked = false, retryAt = 0, waiting = false;
  function load() {
    asked = true;
    waiting = !retryAt;
    Promise.resolve(after).then(() => loadGzip(`${url}heights.bin.gz${query}`)).then((buffer) => {
      const file = jsonHeader(buffer, 'CSUN', 'shadows/heights');
      if (file.head.floor !== FLOOR || file.head.span !== SPAN) throw new Error('shadows/heights.bin: other heights than sun.js reads');
      first.uniforms.city.value = heightTexture(new Uint8Array(buffer, file.at), ...file.head.size);
      first.uniforms.cityCorner.value.set(...file.head.corner);
      first.uniforms.cell.value = file.head.cell;
      fine = grid(FINE);
      coarse = grid(COARSE);
      head = file.head;
      // `waiting` goes on until the first block is in
    }).catch((e) => {
      console.warn(`no sun shadows: ${e.message}`);
      waiting = asked = false;
      retryAt = performance.now() + LOAD_AGAIN_MS;
    }).finally(() => invalidate?.());
  }

  // the heights of the BLOCK × BLOCK squares round the focus, a texture each. They go to the GPU one
  // a frame, as all at once held a frame up for 75 ms, and the block is changed once they are there.
  const squares = new Map();   // the last used last
  let blockAt = null, blockWanted = '', coming = null;
  async function square(name) {
    if (!head.squares.includes(name)) return EMPTY;
    const texture = squares.get(name) ?? heightTexture(new Uint8Array(await loadGzip(`${url}${name}.bin.gz${query}`)), SQUARE, SQUARE);
    squares.delete(name);
    squares.set(name, texture);
    return texture;
  }
  async function loadBlock(e, n) {
    const wanted = `${e},${n}`;
    if (wanted === blockWanted) return;
    blockWanted = wanted;
    waiting = true;
    try {
      const textures = await Promise.all([...Array(BLOCK * BLOCK).keys()].map((k) => square(`${e + k % BLOCK}-${n + Math.floor(k / BLOCK)}`)));
      if (wanted === blockWanted) coming = { wanted, textures, sent: 0, corner: [e * SQUARE - ORIGIN[0], n * SQUARE - ORIGIN[1]] };
    } catch (error) {
      if (wanted !== blockWanted) return;
      console.warn(`sun shadows: ${error.message}`);
      waiting = false;
      // the coarse ones meanwhile
      setTimeout(() => { if (wanted === blockWanted) { blockWanted = ''; invalidate?.(); } }, RETRY_MS);
    }
    invalidate?.();
  }
  function sendBlock() {
    if (coming.sent < coming.textures.length) {
      renderer.initTexture(coming.textures[coming.sent++]);
      invalidate?.();
      return;
    }
    const { wanted, textures, corner } = coming, block = first.uniforms.block;
    for (const t of block.value) if (t !== EMPTY && !textures.includes(t)) t.dispose();   // off the GPU
    block.value = textures;
    blockAt = first.uniforms.blockCorner.value.set(...corner);
    for (const [name, t] of squares) {
      if (squares.size <= KEEP) break;
      if (textures.includes(t)) continue;
      t.dispose();
      squares.delete(name);
    }
    fine.dirty = true;
    coming = null;
    if (wanted === blockWanted) waiting = false;   // else the next is on its way
  }

  // where the camera looks at the ground, but no farther off than its height tells: from near the
  // ground what is close by matters, however far the view goes
  const eye = new THREE.Vector3(), look = new THREE.Vector3(), looksAt = new THREE.Vector2(), focus = new THREE.Vector2(Infinity, 0);
  let followed = 0, seen = 1;   // when follow last ran, and how much of the fine shadows to show
  function follow(camera) {
    eye.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(from);
    camera.getWorldDirection(look).transformDirection(from);
    const height = Math.max(eye.z - GROUND, 20);
    const far = Math.min(look.z < 0 ? height / -look.z : Infinity, 4 * height + 300);
    const now = performance.now(), wasX = looksAt.x, wasY = looksAt.y;
    looksAt.set(eye.x + look.x * far, eye.y + look.y * far);
    const speed = Math.hypot(looksAt.x - wasX, looksAt.y - wasY) / Math.max(now - followed, 1) * 1000;
    followed = now;
    seen = 1 - Math.min(Math.max((height - HIGH[0]) / (HIGH[1] - HIGH[0]), 0), 1);
    // the squares and the fine grid would be behind before they are drawn, and the uploads hold up
    // the frames: once it is slower
    if (blockAt && speed > FAST) { invalidate?.(); return; }
    if (!seen) { waiting = false; return; }
    const off = blockAt ? Math.max(Math.abs(looksAt.x - blockAt.x - BLOCK * SQUARE / 2), Math.abs(looksAt.y - blockAt.y - BLOCK * SQUARE / 2)) : Infinity;
    if (off > BLOCK * SQUARE / 2 - EDGE)
      loadBlock(...[looksAt.x + ORIGIN[0], looksAt.y + ORIGIN[1]].map((v) => Math.round(v / SQUARE) - BLOCK / 2));
    if (!(focus.distanceTo(looksAt) < MOVE)) {
      focus.copy(looksAt);
      fine.dirty = true;
    }
  }

  const middle = new THREE.Vector2(), texel = new THREE.Vector2(1, 1), sunNow = new THREE.Vector3();
  return {
    // the heights for the view still to come
    get loading() { return waiting && share > 0; },
    // whether they are drawn, in full detail where the camera looks
    get shown() { return sunLook.sunShade.value > 0 && sunLook.sunFineIn.value > 0; },
    // the direction to the sun in the scene, and its altitude in degrees
    setSun(dir, deg) {
      sunNow.copy(dir).transformDirection(from);
      // close to the horizon, where the shadows are longer than the grids reach, they fade out;
      // straight overhead there are none
      const t = Math.min(Math.max((deg - 0.2) / 2.3, 0), 1);
      share = Math.hypot(sunNow.x, sunNow.y) > 1e-3 ? t * t * (3 - 2 * t) : 0;
      if (!share) sunLook.sunShade.value = 0;
      else if (sunNow.dot(towards) < 0.9999995) {   // 0.06°
        towards.copy(sunNow);
        if (coarse) fine.dirty = coarse.dirty = true;
      }
      if (share && !asked && performance.now() >= retryAt) load();
      invalidate?.();
    },
    // before each frame, with the camera's matrices up to date
    update(camera) {
      if (!share || !head) return;
      follow(camera);
      if (coming) sendBlock();
      if (coarse.dirty) {
        const { corner, size, cell } = head, half = size.map((s) => s * cell / 2), along = Math.hypot(towards.x, towards.y);
        const x = Math.abs(towards.x / along), y = Math.abs(towards.y / along);
        middle.set(corner[0] + half[0], corner[1] + half[1]);
        // the whole city, turned
        texel.set(2 * (half[0] * x + half[1] * y + 128) / COARSE[0], 2 * (half[0] * y + half[1] * x + 128) / COARSE[1]);
        sweep(coarse, middle, texel, false);
        sunLook.sunCoarse.value = coarse.ceilings.texture;
        sunLook.sunCoarseMiddle.value.copy(middle);
        sunLook.sunCoarseStep.value.copy(texel);
        coarse.dirty = false;
      }
      if (fine.dirty && blockAt && seen) {
        const along = Math.hypot(towards.x, towards.y);
        middle.set(focus.x + towards.x / along * AHEAD / 2, focus.y + towards.y / along * AHEAD / 2);
        sweep(fine, middle, texel.set(1, 1), true);
        sunLook.sunFine.value = fine.ceilings.texture;
        sunLook.sunFineMiddle.value.copy(middle);
        fine.dirty = false;
      }
      sunLook.sunFineIn.value = blockAt ? seen : 0;
      sunLook.sunShade.value = share;
    },
  };
}
