// The trees' shadows on the ground. Each tree is drawn as the sun sees it, from its impostor's picture of about that side
// (trees.js), so that light falls through between the leaves, and a little through the leaves themselves. The drawing goes along the
// light onto a level plane, into LEVELS square maps round the camera, each RATIO times as wide as the one before: a place reads the
// one whose texels are about as large as the pixel there. They are drawn again only as the camera has moved on or the sun has.
//
// A map holds the share of the light that comes through (red, green, blue: the crowns over a place multiply), and in alpha the
// highest crown's height, as what lies above a tree isn't in its shadow. Only the ground reads them: the crowns are not
// shaded by each other, nor the walls.
import * as THREE from 'three';
import { FRAME, FRAMES, PACKED, VIEW_GLSL } from './trees.js';

const RES = globalThis.matchMedia?.('(pointer: coarse)').matches ? 1024 : 2048;   // a map's texels a side
const LEVELS = 5, RATIO = 4, WIDTH = RES * 0.05;   // and the finest one's width in m
const SNAPS = 16;                     // a map moves on by this share of its width, whole texels, so that its shadows stay as they are
const USED = 0.8;                     // of a map's half width, up to which it is read: less than what a move leaves
const LOW = -100, SPAN = 460;         // m in the scene, the crowns' heights in alpha
const LEAF = [0.10, 0.17, 0.05];      // of the light that a leaf lets through, more of the green
const SMALLEST = 2;                   // texels a tree is wide at least: a smaller one is drawn as wide, and as much lighter
const LOWEST = 0.1;                   // the sine of the sun's altitude that they are drawn for at least (6°): lower, they are too long
const REVEAL_MS = 400;                // they fade in once, as they are first there
const f = (v) => v.toFixed(4);

export const treeShadowUniforms = {
  treeMaps: { value: null },
  treeMapCentres: { value: Array.from({ length: LEVELS }, () => new THREE.Vector2()) },
  treeEye: { value: new THREE.Vector2() },
  treeShear: { value: new THREE.Vector2() },
  treeShare: { value: 0 },
  treeFrom: { value: 0 },   // the finest map that is kept up to date
};

// the share of the sun that the trees let through to a point of the scene
export const TREE_SUN_GLSL = /* glsl */`
  #ifdef TREE_SHADOWS
  uniform highp sampler2DArray treeMaps;
  uniform vec2 treeMapCentres[${LEVELS}], treeEye, treeShear;
  uniform float treeShare, treeFrom;
  vec3 treeSunAt(vec2 at, float height, int level, float width) {
    vec4 s = texture(treeMaps, vec3((at - treeMapCentres[level]) / width + 0.5, float(level)));
    return mix(vec3(1.0), s.rgb, smoothstep(height - 2.0, height, ${f(LOW)} + ${f(SPAN)} * s.a));
  }
  vec3 treeSun(vec3 p) {
    vec2 at = p.xz - p.y * treeShear, dx = dFdx(at), dy = dFdy(at);
    float a = length(dx), b = length(dy), pixel = max(sqrt(a * b), 0.25 * max(a, b));
    if (treeShare <= 0.0) return vec3(1.0);
    vec2 off = abs(at - treeEye);
    // the finest map that reaches so far, going over to the next towards its end
    float reach = log2(max(off.x, off.y) / ${f(USED * WIDTH / 2)}) / ${f(Math.log2(RATIO))}, needed = ceil(reach);
    needed += smoothstep(0.8, 1.0, reach - needed + 1.0);
    if (needed >= ${f(LEVELS)}) return vec3(1.0);
    float level = clamp(max(needed, log2(pixel / ${f(WIDTH / RES)}) / ${f(Math.log2(RATIO))}), treeFrom, ${f(LEVELS - 1)});
    int k = int(level);
    float width = ${f(WIDTH)} * pow(${f(RATIO)}, float(k)), t = level - float(k);
    vec3 light = treeSunAt(at, p.y, k, width);
    if (t > 0.0) light = mix(light, treeSunAt(at, p.y, k + 1, ${f(RATIO)} * width), t);
    return mix(vec3(1.0), light, treeShare * (1.0 - smoothstep(${f(LEVELS - 1)}, ${f(LEVELS)}, needed)));
  }
  #endif`;

function shadowMaterial(kinds, atlas, sun) {
  const each = (value) => ({ value: kinds.map(({ impostor }) => value(impostor)) });
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor,
    blendEquationAlpha: THREE.MaxEquation,
    uniforms: {
      treeColour: atlas.treeColour, treeFinest: atlas.treeFinest, treeShear: treeShadowUniforms.treeShear,
      sun: { value: sun }, centre: { value: null }, width: { value: 1 },
      centres: each(({ centre }) => new THREE.Vector3(...centre)), radii: each(({ radius }) => radius),
      halfExts: each(({ halfExt }) => new THREE.Vector2(...halfExt)),
    },
    vertexShader: /* glsl */`
      precision highp float;
      uniform vec3 sun, centres[${kinds.length}];
      uniform vec2 centre, treeShear, halfExts[${kinds.length}];
      uniform float width, radii[${kinds.length}];
      in vec3 position, treeFoot;
      in vec4 treePacked;
      in float treeKind;
      out vec2 at;
      out float height;
      flat out vec3 view;     // the picture's frame and layer
      flat out vec2 tone;     // its mip level, and how much of its shadow is left
      ${VIEW_GLSL}
      void main() {
        int kind = int(treeKind);
        vec3 size = treePacked.xyz * vec3(${f(65535 / PACKED)}, ${f(65535 / PACKED)}, ${f(2 * Math.PI)});
        vec3 scale = size.xyx, middle = centres[kind];
        float radius = radii[kind], c = cos(size.z), s = sin(size.z);
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        // out of the map: folded away. A tree's shadow is as long on the plane as the light is low
        vec2 to = (treeFoot.xz - treeFoot.y * treeShear - centre) / (0.5 * width);
        float around = max(scale.x, scale.y) * (2.0 + length(treeShear)) / (0.5 * width) + ${f(2 * SMALLEST / RES)};
        if (max(abs(to.x), abs(to.y)) > 1.0 + around) return;
        // to the sun, in the model's own space
        vec3 d = normalize(vec3(c * sun.x - s * sun.z, sun.y, s * sun.x + c * sun.z) / scale);
        // the picture from nearest there (the octahedral grid in trees.js)
        vec2 p = d.xz / (abs(d.x) + d.y + abs(d.z));
        vec2 frame = floor((vec2(p.x + p.y, p.x - p.y) * 0.5 + 0.5) * LAST + 0.5);
        vec3 right = abs(d.y) > 0.999 ? vec3(1.0, 0.0, 0.0) : normalize(cross(vec3(0.0, 1.0, 0.0), d)), up = cross(d, right);
        vec2 ext = halfExts[kind];
        vec2 wide = vec2(ext.x, min(1.0, ext.x * d.y + ext.y * sqrt(max(0.0, 1.0 - d.y * d.y))));
        float texel = width / ${f(RES)}, across = 2.0 * radius * min(scale.x, scale.y) * wide.x;
        float grow = max(1.0, ${f(SMALLEST)} * texel / across);
        vec3 q = right * (position.x * wide.x) + up * (position.y * wide.y);
        at = treeFrameProj(frame, q, d).xy;
        vec3 local = (middle + q * radius * grow) * scale;
        vec3 world = treeFoot + vec3(c * local.x + s * local.z, local.y, -s * local.x + c * local.z);
        height = (world.y - ${f(LOW)}) / ${f(SPAN)};
        view = vec3(frame, treeKind);
        tone = vec2(clamp(log2(${f(FRAME)} * texel / (2.0 * radius * min(scale.x, scale.y))), 0.0, 4.0), 1.0 / (grow * grow));
        gl_Position = vec4((world.xz - world.y * treeShear - centre) / (0.5 * width), 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */`
      precision highp float;
      precision highp sampler2DArray;
      uniform sampler2DArray treeColour;
      uniform float treeFinest;
      in vec2 at;
      in float height;
      flat in vec3 view;
      flat in vec2 tone;
      out vec4 result;
      void main() {
        float pad = 0.5 * exp2(ceil(max(tone.x, treeFinest))) / ${f(FRAME)}, leaves = 0.0;
        if (all(greaterThanEqual(at, vec2(0.0))) && all(lessThanEqual(at, vec2(1.0)))) {
          vec2 uv = clamp(at, pad, 1.0 - pad);
          leaves = textureLod(treeColour, vec3((view.x + uv.x) / ${f(FRAMES)}, 1.0 - (view.y + 1.0 - uv.y) / ${f(FRAMES)}, view.z),
            max(tone.x - treeFinest, 0.0)).a;
        }
        result = vec4(1.0 - leaves * tone.y * (1.0 - vec3(${LEAF.map(f).join()})), height);
      }`,
  });
}

// `casters()` gives the trees (trees.js)
export function createTreeShadows({ casters, renderer, invalidate }) {
  const { treeMaps, treeMapCentres, treeEye, treeShear, treeShare, treeFrom } = treeShadowUniforms;
  const target = new THREE.WebGLArrayRenderTarget(RES, RES, LEVELS, { depthBuffer: false, magFilter: THREE.LinearFilter });
  const scene = new THREE.Scene(), camera = new THREE.Camera();
  const sun = new THREE.Vector3(), before = new THREE.Vector3(), eye = new THREE.Vector3(), next = new THREE.Vector2(), size = new THREE.Vector2();
  const drawn = new Array(LEVELS).fill(null);   // the trees' version that each map was drawn for
  const meshes = new Map(), index = new THREE.Uint16BufferAttribute([0, 1, 2, 0, 2, 3], 1), clear = new Float32Array([1, 1, 1, 0]);
  let material = null, compiled = false, shownAt = 0, loading = false;
  renderer.domElement.addEventListener('webglcontextrestored', () => drawn.fill(null));

  // whether a box's trees throw shadows into a square of the plane
  function reaches({ min, max }, centre, half) {
    const { x: sx, y: sy } = treeShear.value;
    const inside = (low, high, slope, middle) => low - Math.max(min.y * slope, max.y * slope) <= middle + half
      && high - Math.min(min.y * slope, max.y * slope) >= middle - half;
    return inside(min.x, max.x, sx, centre.x) && inside(min.z, max.z, sy, centre.y);
  }
  // the same trees as a mesh of trees.js's, but all of them, whatever the view leaves out
  function meshOf({ mesh: { geometry: { attributes } }, n }) {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex(index);
    for (const name of ['position', 'treeFoot', 'treePacked', 'treeKind']) geometry.setAttribute(name, attributes[name]);
    geometry.instanceCount = n;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    return mesh;
  }
  function draw(level, tiers) {
    const width = WIDTH * RATIO ** level, centre = treeMapCentres.value[level].copy(next);
    material.uniforms.centre.value = centre;
    material.uniforms.width.value = width;
    scene.clear();
    for (const tier of tiers) if (reaches(tier.box, centre, width / 2)) {
      if (!meshes.has(tier)) meshes.set(tier, meshOf(tier));
      scene.add(meshes.get(tier));
    }
    renderer.setRenderTarget(target, level);
    const gl = renderer.getContext();
    renderer.state.buffers.color.setMask(true);
    gl.clearBufferfv(gl.COLOR, 0, clear);
    renderer.render(scene, camera);
  }
  // ahead, as soon as there are trees, or the first frame with their shadows would wait for it
  function compile({ tiers, kinds, atlas }) {
    material = shadowMaterial(kinds, atlas, sun);
    renderer.compileAsync(meshOf(tiers[0]), camera, scene).then(() => { compiled = true; invalidate?.(); });
  }
  return {
    // the direction to the sun in the scene
    setSun(dir) {
      before.copy(sun);
      sun.copy(dir);
      if (sun.y < LOWEST) {
        sun.y = 0;
        sun.setLength(Math.sqrt(1 - LOWEST ** 2)).y = LOWEST;
      }
      if (!sun.equals(before)) drawn.fill(null);
    },
    // whether they are still to come, or to fade in
    get loading() { return loading; },
    // whether they are drawn
    get shown() { return treeShare.value > 0; },
    // before each frame, with the camera's matrices up to date; `sunny`: whether the buildings throw shadows
    update(view, sunny) {
      const trees = sunny || !material ? casters() : null;
      if (trees?.tiers.length && !material) compile(trees);
      if (sunny && trees && compiled) shownAt ||= performance.now();
      treeShare.value = sunny && shownAt ? Math.min((performance.now() - shownAt + 1) / REVEAL_MS, 1) : 0;
      loading = Boolean(sunny && material) && treeShare.value < 1;
      if (loading && compiled) invalidate?.();
      if (!treeShare.value) return;
      eye.setFromMatrixPosition(view.matrixWorld);
      const ground = trees.groundAt(eye.x, eye.z);
      treeShear.value.set(sun.x / sun.y, sun.z / sun.y);
      treeEye.value.set(eye.x, eye.z).addScaledVector(treeShear.value, -ground);
      // From high up no pixel is small enough for the finest maps: half as large as one straight below, for the hills beside
      const pixel = Math.max(eye.y - ground, 0) / (view.projectionMatrix.elements[5] * renderer.getDrawingBufferSize(size).y);
      treeFrom.value = Math.min(Math.max(Math.floor(Math.log2(Math.max(pixel, 1e-3) / (WIDTH / RES)) / Math.log2(RATIO)), 0), LEVELS - 1);
      const screen = renderer.getRenderTarget(), { autoClear } = renderer;
      renderer.autoClear = false;
      for (let level = treeFrom.value; level < LEVELS; level++) {
        const snap = WIDTH * RATIO ** level / SNAPS;
        next.copy(treeEye.value).divideScalar(snap).round().multiplyScalar(snap);
        if (drawn[level] === trees.version && next.equals(treeMapCentres.value[level])) continue;
        draw(level, trees.tiers);
        drawn[level] = trees.version;
      }
      renderer.autoClear = autoClear;
      renderer.setRenderTarget(screen);
      // not before: a texture that was never drawn into keeps all that reads it from being drawn
      treeMaps.value = target.texture;
    },
  };
}
