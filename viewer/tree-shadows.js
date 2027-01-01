// Cascaded oblique sun shadows for trees (and future small-object casters registered via `addCaster`).
// Each tree is drawn as the sun sees it, from its impostor's nearest view (trees.js), so that light
// falls through between the leaves, and a little through the leaves themselves. Projection goes along
// the sunlight onto a horizontal plane into LEVELS maps: LEVELS - 1 nested moving maps round the camera
// (each RATIO times wider than the one before) plus one fixed city-wide map covering all loaded casters.
//
// Each map stores RGB transmittance (multiplicative blend: overlapping crowns multiply) and in alpha
// the highest caster's height within that map's tight per-level elevation span (MaxEquation), so ground,
// walls, roofs, rails and vehicles all receive 3D height-tested shadows without false shadows above a caster.
import * as THREE from 'three';
import { FRAME, FRAMES, PACKED, VIEW_GLSL } from './trees.js';

const COARSE = Boolean(globalThis.matchMedia?.('(pointer: coarse)').matches);
const RES = COARSE ? 768 : 1024;      // texels a side per cascade (16.8 MB desktop, 9.4 MB phone)
const LEVELS = 4, MOVING = LEVELS - 1;
const WIDTH = 112, RATIO = 5;         // moving cascades: 112 m, 560 m, 2800 m; top level is fixed city-wide
const USED = 0.72;                    // usable share of each moving map's half-width
const MARGIN = 0.11;                  // fraction of width the eye moves before redrawing (with 0.03*width slack before USED)
const URGENT = 0.14;                  // fraction of width past which a moving map redraws immediately (teleports/fast jumps)
const LOW = -100, SPAN = 460;         // fallback scene elevation range in m when a level has no casters
const LEAF = [0.10, 0.17, 0.05];      // share of light a leaf lets through (slightly greener)
const SMALLEST = 2;                   // minimum drawn tree width in texels; smaller ones widen and thin to preserve cover
const LOWEST = 0.1;                   // minimum sun altitude sine (~6°): lower shadows stretch too far
const SUN_STEP = 0.9999995;           // cos(0.06°), matching sun.js: ignore negligible sun changes
const REVEAL_MS = 400;                // one-time fade-in once shadows are first ready
// On the fixed city-wide level (tens of metres per texel, sub-pixel trees), keep a quadratic rank band
// (Cook et al. stochastic thinning, matching trees.js's RANK_BANDS = 16) and conserve optical depth.
const FAR_BAND = 7, FAR_KEEP = ((FAR_BAND + 1) / 16) ** 2;   // 25% of trees on the city-wide map
const f = (v) => v.toFixed(4);

export const treeShadowUniforms = {
  treeMaps: { value: null },
  // per level: (centre.x, centre.y, 1 / width, 0)
  treeMapBox: { value: Array.from({ length: LEVELS }, () => new THREE.Vector4(0, 0, 1, 0)) },
  // per level: (heightLow, heightSpan)
  treeHeight: { value: Array.from({ length: LEVELS }, () => new THREE.Vector2(LOW, SPAN)) },
  treeEye: { value: new THREE.Vector2() },
  treeShear: { value: new THREE.Vector2() },
  treeShare: { value: 0 },
  treeFrom: { value: 0 },   // finest map currently kept up to date
  treePixelAt: { value: 0 },   // drawing-buffer pixel size 1 m from the camera, in m
};

// Share of the sun that trees (and other small-object casters) let through to a scene point.
// Uses distance-based pixel footprint (no dFdx/dFdy) so callers can skip it behind non-uniform
// branches (back-facing or already in building shadow) without holding extra registers live.
export const TREE_SUN_GLSL = /* glsl */`
  #ifdef TREE_SHADOWS
  uniform highp sampler2DArray treeMaps;
  uniform vec4 treeMapBox[${LEVELS}];
  uniform vec2 treeHeight[${LEVELS}], treeEye, treeShear;
  uniform float treeShare, treeFrom, treePixelAt;
  vec3 treeSunAt(vec2 at, float height, int level) {
    vec4 box = treeMapBox[level];
    vec2 uv = (at - box.xy) * box.z + 0.5;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec3(1.0);
    vec4 s = texture(treeMaps, vec3(uv, float(level)));
    vec2 hr = treeHeight[level];
    return mix(vec3(1.0), s.rgb, smoothstep(height - 0.8, height + 0.4, hr.x + hr.y * s.a));
  }
  vec3 treeSun(vec3 p) {
    vec2 at = p.xz - p.y * treeShear;
    float pixel = distance(p, cameraPosition) * treePixelAt;
    vec2 off = abs(at - treeEye);
    // Finest moving map that reaches this point, blending over to the next near its edge (and into the fixed city-wide map)
    float reach = log2(max(max(off.x, off.y), 1e-4) / ${f(USED * WIDTH / 2)}) / ${f(Math.log2(RATIO))};
    float needed = ceil(reach);
    needed += smoothstep(0.78, 1.0, reach - needed + 1.0);
    float pixRaw = log2(max(pixel, 1e-4) / ${f(WIDTH / RES)}) / ${f(Math.log2(RATIO))};
    // Only blend across cascades in the upper 45% of each level's pixel-size range so most pixels take one fetch
    float pixLevel = floor(pixRaw) + smoothstep(0.55, 1.0, fract(pixRaw));
    float level = clamp(max(needed, pixLevel), treeFrom, ${f(LEVELS - 1)});
    int k = int(level);
    float t = level - float(k);
    vec3 light = treeSunAt(at, p.y, k);
    if (t > 0.0) light = mix(light, treeSunAt(at, p.y, k + 1), t);
    return mix(vec3(1.0), light, treeShare);
  }
  #endif`;

function shadowMaterial(kinds, atlas, shared) {
  const each = (value) => ({ value: kinds.map(({ impostor }) => value(impostor)) });
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor,
    blendEquationAlpha: THREE.MaxEquation,
    uniforms: {
      treeColour: atlas.treeColour, treeFinest: atlas.treeFinest,
      ...shared,
      thinKeep: { value: 1 },
      centres: each(({ centre }) => new THREE.Vector3(...centre)), radii: each(({ radius }) => radius),
      halfExts: each(({ halfExt }) => new THREE.Vector2(...halfExt)),
    },
    vertexShader: /* glsl */`
      precision highp float;
      uniform vec3 sun, centres[${kinds.length}];
      uniform vec2 centre, treeShear, heightRange, halfExts[${kinds.length}];
      uniform float width, thinKeep, radii[${kinds.length}];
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
        float grow = max(1.0, max(${f(SMALLEST)} * texel / across, inversesqrt(thinKeep)));
        vec3 q = right * (position.x * wide.x) + up * (position.y * wide.y);
        at = treeFrameProj(frame, q, d).xy;
        vec3 local = (middle + q * radius * grow) * scale;
        vec3 world = treeFoot + vec3(c * local.x + s * local.z, local.y, -s * local.x + c * local.z);
        // Keep the tree's physical height un-inflated by grow so coarse cascades never cast shadows onto higher bridges or roofs
        float realY = treeFoot.y + (middle.y + q.y * radius) * scale.y;
        height = clamp((realY - heightRange.x) / heightRange.y, 0.0, 1.0);
        view = vec3(frame, treeKind);
        tone = vec2(clamp(log2(${f(FRAME)} * texel / (2.0 * radius * min(scale.x, scale.y))), 0.0, 4.0),
          min(1.0, 1.0 / (grow * grow * thinKeep)));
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

// `casters()` gives the trees (trees.js). Future small-object shadow layers can register via `addCaster()`.
export function createTreeShadows({ casters, renderer, invalidate }) {
  const { treeMaps, treeMapBox, treeHeight, treeEye, treeShear, treeShare, treeFrom, treePixelAt } = treeShadowUniforms;
  const scene = new THREE.Scene(), camera = new THREE.Camera();
  const sun = new THREE.Vector3(), before = new THREE.Vector3(), eye = new THREE.Vector3();
  const nextCentre = new THREE.Vector2(), size = new THREE.Vector2();
  const seenWorld = new THREE.Matrix4(), seenProj = new THREE.Matrix4(), seenSize = new THREE.Vector2();
  const frustum = new THREE.Frustum(), viewProj = new THREE.Matrix4(), levelBox = new THREE.Box3();
  // Shared uniforms passed to all shadow-casting materials (trees and any future small-object casters)
  const castUniforms = {
    sun: { value: sun },
    centre: { value: new THREE.Vector2() },
    width: { value: 1 },
    treeShear,
    heightRange: { value: new THREE.Vector2(LOW, SPAN) },
  };
  const extraCasters = [];
  const drawnChunk = new Array(LEVELS).fill(-1);
  const drawnAtlas = new Array(LEVELS).fill(-1);
  const drawnExtra = new Array(LEVELS).fill('');
  const drawnSun = new Array(LEVELS).fill(-1);
  // Wrapper meshes keyed by tier/sub object; sub-chunk wrappers are disposed when trees.js evicts their sub-chunk
  const tierMeshes = new Map(), subMeshes = new Map();
  const index = new THREE.Uint16BufferAttribute([0, 1, 2, 0, 2, 3], 1), clear = new Float32Array([1, 1, 1, 0]);
  let target = null, material = null, compiled = false, shownAt = 0, loading = false, sunVersion = 0;
  let lastSunny = false, pendingRedraw = false;

  const invalidateAll = () => {
    drawnChunk.fill(-1);
    drawnAtlas.fill(-1);
    drawnExtra.fill('');
    drawnSun.fill(-1);
    seenWorld.elements[0] = NaN;
  };
  renderer.domElement.addEventListener('webglcontextrestored', invalidateAll);

  // Whether an axis-aligned world box throws shadows into a square of the projected plane
  function reaches({ min, max }, centre, half) {
    const { x: sx, y: sy } = treeShear.value;
    const inside = (low, high, slope, middle) => low - Math.max(min.y * slope, max.y * slope) <= middle + half
      && high - Math.min(min.y * slope, max.y * slope) >= middle - half;
    return inside(min.x, max.x, sx, centre.x) && inside(min.z, max.z, sy, centre.y);
  }
  // Wrapper sharing a tier's or 500 m sub-chunk's already-uploaded GPU attributes (zero duplicate memory)
  function meshOf({ mesh: { geometry: { attributes } }, n }) {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex(index);
    for (const name of ['position', 'treeFoot', 'treePacked', 'treeKind']) geometry.setAttribute(name, attributes[name]);
    geometry.instanceCount = n;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    return mesh;
  }
  function disposeWrapper(mesh) {
    const g = mesh.geometry;
    g.index = null;
    for (const name of ['position', 'treeFoot', 'treePacked', 'treeKind']) g.deleteAttribute(name);
    g.dispose();
  }
  function pruneEvictedSubs() {
    for (const [sub, mesh] of subMeshes) {
      if (sub.mesh.parent) continue;
      disposeWrapper(mesh);
      subMeshes.delete(sub);
    }
  }
  function extraVersion() {
    if (!extraCasters.length) return '';
    return extraCasters.map((c) => c.version?.() ?? 0).join(',');
  }
  function cityBounds(chunks) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const { x: sx, y: sy } = treeShear.value;
    const expand = ({ min, max }) => {
      const lx = min.x - Math.max(min.y * sx, max.y * sx);
      const hx = max.x - Math.min(min.y * sx, max.y * sx);
      const lz = min.z - Math.max(min.y * sy, max.y * sy);
      const hz = max.z - Math.min(min.y * sy, max.y * sy);
      if (lx < minX) minX = lx;
      if (hx > maxX) maxX = hx;
      if (lz < minZ) minZ = lz;
      if (hz > maxZ) maxZ = hz;
    };
    for (const { box } of chunks) expand(box);
    for (const caster of extraCasters) {
      const b = caster.bounds?.();
      if (b) expand(b);
    }
    if (!Number.isFinite(minX)) return { cx: 0, cz: 0, width: WIDTH * RATIO ** (LEVELS - 1) };
    const pad = 200;
    const width = Math.max(maxX - minX, maxZ - minZ, WIDTH * RATIO ** (MOVING - 1) * 2) + pad;
    return { cx: 0.5 * (minX + maxX), cz: 0.5 * (minZ + maxZ), width };
  }
  function draw(level, chunks, cx, cz, width) {
    target ??= new THREE.WebGLArrayRenderTarget(RES, RES, LEVELS, { depthBuffer: false, magFilter: THREE.LinearFilter });
    pruneEvictedSubs();
    const isFar = level === LEVELS - 1;
    const half = width * 0.5;
    nextCentre.set(cx, cz);
    scene.clear();
    let minY = Infinity, maxY = -Infinity;
    const trackY = ({ min, max }) => {
      if (min.y < minY) minY = min.y;
      if (max.y > maxY) maxY = max.y;
    };
    material.uniforms.thinKeep.value = isFar ? FAR_KEEP : 1;
    for (const chunk of chunks) {
      if (!reaches(chunk.box, nextCentre, half)) continue;
      if (!isFar && chunk.subs) {
        for (const sub of chunk.subs) {
          if (!reaches(sub.box, nextCentre, half)) continue;
          let mesh = subMeshes.get(sub);
          if (!mesh) { mesh = meshOf(sub); subMeshes.set(sub, mesh); }
          mesh.geometry.instanceCount = sub.n;
          scene.add(mesh);
          trackY(sub.box);
        }
      } else {
        for (const tier of chunk.tiers) {
          if (!reaches(tier.box, nextCentre, half)) continue;
          let mesh = tierMeshes.get(tier);
          if (!mesh) { mesh = meshOf(tier); tierMeshes.set(tier, mesh); }
          mesh.geometry.instanceCount = isFar ? tier.bandEnd[FAR_BAND] : tier.n;
          if (mesh.geometry.instanceCount > 0) {
            scene.add(mesh);
            trackY(tier.box);
          }
        }
      }
    }
    for (const caster of extraCasters) {
      caster.collect?.({ scene, level, centre: nextCentre, width, texel: width / RES, reaches, trackY });
    }
    const low = Number.isFinite(minY) ? minY - 2 : LOW;
    const span = Number.isFinite(minY) ? Math.max(maxY - minY + 4, 16) : SPAN;
    treeMapBox.value[level].set(cx, cz, 1 / width, width / RES);
    treeHeight.value[level].set(low, span);
    castUniforms.centre.value.set(cx, cz);
    castUniforms.width.value = width;
    castUniforms.heightRange.value.set(low, span);
    renderer.setRenderTarget(target, level);
    const gl = renderer.getContext();
    renderer.state.buffers.color.setMask(true);
    gl.clearBufferfv(gl.COLOR, 0, clear);
    renderer.render(scene, camera);
  }
  // Ahead, once the first trees are in and daylight needs shadows
  function compile({ chunks, kinds, atlas }) {
    material = shadowMaterial(kinds, atlas, castUniforms);
    const tier = chunks[0].tiers[0];
    const mesh = meshOf(tier);
    tierMeshes.set(tier, mesh);
    renderer.compileAsync(mesh, camera, scene).then(() => { compiled = true; invalidate?.(); });
  }
  return {
    // Shared shadow-map uniforms for future small-object casters (centre, width, treeShear, heightRange, sun)
    uniforms: castUniforms,
    // Register an additional shadow caster ({ version(), bounds(), collect({ scene, level, centre, width, texel, reaches, trackY }) })
    addCaster(caster) {
      extraCasters.push(caster);
      invalidateAll();
      invalidate?.();
    },
    // the direction to the sun in the scene
    setSun(dir) {
      before.copy(sun);
      sun.copy(dir);
      if (sun.y < LOWEST) {
        sun.y = 0;
        sun.setLength(Math.sqrt(1 - LOWEST ** 2)).y = LOWEST;
      }
      if (before.lengthSq() === 0 || sun.dot(before) < SUN_STEP) {
        sunVersion++;
        seenWorld.elements[0] = NaN;
      }
    },
    // whether they are still to come, or to fade in
    get loading() { return loading; },
    // whether they are drawn
    get shown() { return treeShare.value > 0; },
    // before each frame, with the camera's matrices up to date; `sunny`: whether the buildings throw shadows
    update(view, sunny) {
      if (!sunny) {
        treeShare.value = 0;
        loading = false;
        lastSunny = false;
        return;
      }
      const trees = casters();
      if (trees?.chunks.length && !material) compile(trees);
      if (trees && compiled) shownAt ||= performance.now();
      treeShare.value = shownAt ? Math.min((performance.now() - shownAt + 1) / REVEAL_MS, 1) : 0;
      const revealing = Boolean(material) && treeShare.value < 1;
      if (!treeShare.value || !trees?.chunks.length) {
        loading = Boolean(material);
        if (loading && compiled) invalidate?.();
        return;
      }
      renderer.getDrawingBufferSize(size);
      const eVer = extraVersion();
      const cameraSame = lastSunny && seenWorld.equals(view.matrixWorld) && seenProj.equals(view.projectionMatrix) && seenSize.equals(size);
      const dataSame = drawnChunk[LEVELS - 1] === trees.chunkVersion
        && (treeFrom.value >= 2 || drawnAtlas[treeFrom.value] === trees.atlasVersion)
        && drawnExtra[LEVELS - 1] === eVer
        && drawnSun[LEVELS - 1] === sunVersion;
      if (cameraSame && dataSame && !pendingRedraw) {
        loading = revealing;
        if (revealing) invalidate?.();
        return;
      }
      lastSunny = true;
      seenWorld.copy(view.matrixWorld);
      seenProj.copy(view.projectionMatrix);
      seenSize.copy(size);
      eye.setFromMatrixPosition(view.matrixWorld);
      const ground = trees.groundAt(eye.x, eye.z);
      treeShear.value.set(sun.x / sun.y, sun.z / sun.y);
      treeEye.value.set(eye.x, eye.z).addScaledVector(treeShear.value, -ground);
      const pixelAt = 2 / (view.projectionMatrix.elements[5] * Math.max(size.y, 1));
      treePixelAt.value = pixelAt;
      // From high up no pixel is small enough for the finest maps: 0.75x of straight-down pixel size for nearby slopes
      const pixel = 0.75 * Math.max(eye.y - ground, 0) * pixelAt;
      let from = Math.min(Math.max(Math.floor(Math.log2(Math.max(pixel, 1e-3) / (WIDTH / RES)) / Math.log2(RATIO)), 0), LEVELS - 1);
      // Also skip finest moving cascades whose 3D receiver volume lies entirely outside the camera frustum
      // (e.g. looking forward from 200+ m up, where the narrow L0 square below the camera is behind the bottom edge).
      if (from < MOVING) {
        frustum.setFromProjectionMatrix(viewProj.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse));
        const { x: sx, y: sy } = treeShear.value;
        while (from < MOVING) {
          const half = 0.5 * USED * WIDTH * RATIO ** from;
          let minY = Infinity, maxY = -Infinity;
          for (const chunk of trees.chunks) {
            if (!reaches(chunk.box, treeEye.value, half)) continue;
            if (chunk.box.min.y < minY) minY = chunk.box.min.y;
            if (chunk.box.max.y > maxY) maxY = chunk.box.max.y;
          }
          for (const caster of extraCasters) {
            const b = caster.bounds?.();
            if (!b || !reaches(b, treeEye.value, half)) continue;
            if (b.min.y < minY) minY = b.min.y;
            if (b.max.y > maxY) maxY = b.max.y;
          }
          if (!Number.isFinite(minY)) { from++; continue; }
          const y0 = minY - 60, y1 = maxY + 2;
          levelBox.min.set(
            treeEye.value.x - half + Math.min(y0 * sx, y1 * sx),
            y0,
            treeEye.value.y - half + Math.min(y0 * sy, y1 * sy),
          );
          levelBox.max.set(
            treeEye.value.x + half + Math.max(y0 * sx, y1 * sx),
            y1,
            treeEye.value.y + half + Math.max(y0 * sy, y1 * sy),
          );
          if (frustum.intersectsBox(levelBox)) break;
          from++;
        }
      }
      treeFrom.value = from;

      // Classify dirty levels: urgent (first draw, teleport/out of margin, sun/chunk change) vs deferred pan snap (1/frame)
      const urgent = [], deferred = [];
      for (let level = treeFrom.value; level < LEVELS; level++) {
        const isFar = level === LEVELS - 1;
        const staleData = drawnChunk[level] !== trees.chunkVersion || drawnSun[level] !== sunVersion || drawnExtra[level] !== eVer;
        const staleAtlas = level < 2 && drawnAtlas[level] !== trees.atlasVersion;
        if (isFar) {
          if (staleData) urgent.push({ level, far: true });
          continue;
        }
        const width = WIDTH * RATIO ** level;
        const box = treeMapBox.value[level];
        const dist = drawnChunk[level] < 0 ? Infinity : Math.max(Math.abs(treeEye.value.x - box.x), Math.abs(treeEye.value.y - box.y));
        const uninitialized = drawnChunk[level] < 0;
        if (uninitialized || dist > width * URGENT) {
          urgent.push({ level, width });
        } else if (staleData || staleAtlas || dist > width * MARGIN) {
          deferred.push({ level, width, stale: staleData || staleAtlas, priority: dist / width + (staleData ? 1 : 0) });
        }
      }
      const toDraw = [...urgent];
      if (!toDraw.length && deferred.length) {
        deferred.sort((a, b) => b.priority - a.priority);
        toDraw.push(deferred.shift());
      }
      pendingRedraw = deferred.length > 0;
      const stalePending = deferred.some((d) => d.stale);
      if (toDraw.length) {
        const screen = renderer.getRenderTarget(), { autoClear } = renderer;
        renderer.autoClear = false;
        for (const item of toDraw) {
          const { level } = item;
          if (item.far) {
            const { cx, cz, width } = cityBounds(trees.chunks);
            draw(level, trees.chunks, cx, cz, width);
          } else {
            const texel = item.width / RES;
            const cx = Math.round(treeEye.value.x / texel) * texel;
            const cz = Math.round(treeEye.value.y / texel) * texel;
            draw(level, trees.chunks, cx, cz, item.width);
          }
          drawnChunk[level] = trees.chunkVersion;
          drawnAtlas[level] = trees.atlasVersion;
          drawnExtra[level] = eVer;
          drawnSun[level] = sunVersion;
        }
        renderer.autoClear = autoClear;
        renderer.setRenderTarget(screen);
        // not before: a texture that was never drawn into keeps all that reads it from being drawn
        treeMaps.value = target.texture;
      }
      loading = revealing || stalePending;
      if (loading || pendingRedraw) invalidate?.();
    },
  };
}
