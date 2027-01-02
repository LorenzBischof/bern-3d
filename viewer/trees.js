// The trees of the city's tree register (source/swisstrees.py) and those the scan found in the
// forests and gardens (source/swissforest.py), drawn with the models grown by
// source/tree_models.mjs: each tree within `far` times its height of the camera as a lean 3D model
// and beyond as an octahedral impostor (Ryan Brucks' method: endpoint-inclusive odd hemi-octahedral
// grid with exact horizon & zenith frames, 3-frame triangulated barycentric blending, per-frame
// virtual-plane projection, 1-tap depth parallax and each leaf's own depth). A model is crisper than its
// impostor, so a tree goes over from one to the other bit by bit with its distance (modelShare), in complementary
// screen-space dither: were it to change within moments, whole groups of trees would whenever the camera moves.
//
// The impostors are drawn by file (a square of 2 km, build/trees.mjs), all kinds in one draw, as the draws are most of
// a pan's JavaScript. They are culled by their bounding sphere and fold away where a 3D model stands in full. The 3D
// models are given to the GPU only for the trees near
// the camera and in view, looked for in a grid of CELL m. Where trees stand dense (a forest) the 3D
// models reach less far, keeping to about BUDGET triangles all round the camera (so turning never
// changes levels). Far off, a square's impostors are thinned out (Cook et al., "Stochastic
// simplification of aggregate detail", 2007): from where a crown is THIN_PX pixel
// wide and its going can't be seen (at two, gaps show in the woods), the trees go in the order of their rank in their square (trees
// come shuffled in their files). Each shrinks to nothing while the camera's distance grows by some 40%
// (THIN_BAND), and the others widen by just as much as keeps the ground covered from above (thinning()).
// Beyond THIN_FOR times as far none go any more. Nearer, every tree is drawn at its own size.
//
// They come in stages, so that the view has trees soon: first those of the files in view within
// FIRST_REACH, all as impostors, from small pictures that come with the models (models.bin); then the
// other files' trees, the full pictures and the 3D models.
import * as THREE from 'three';
import { warmMaterials, loadBinary, jsonHeader, plainPicture, DITHER } from './layer.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

export const MODEL_REACH = 12;    // tree heights within which a tree is drawn as a 3D model: nearer, a phone's screen shows an impostor's blur
const MODEL_FULL = 0.65;   // the share of that reach up to which it is the 3D model alone: from there the impostor takes over
const FAR_EASE_MS = 300;   // how fast the reach follows what BUDGET allows
const GROUND_REACH = 256;  // m round the camera whose trees say how high the ground is there
const CELL = 64;           // m, the grid the trees near the camera are looked for in
const REVEAL_MS = 400;
const BARK = '#857b69';    // the barks' mean colour, where a picture is missing
// the triangles the 3D models round the camera may have (all round, not only in view, so turning
// never changes trees' levels)
const BUDGET = 2400000;
export const PACKED = 500;        // steps a metre in the impostors' sizes
const BINS = 96;           // steps of distance (in tree heights) in which the budget is shared
const THIN_CROWN = 8, THIN_PX = 1, THIN_FOR = 10 / 3, THIN_BAND = 0.5;   // a usual crown in m, and the screen's own pixels
// The trees `far` times as far off as thinning starts: those of a rank below `full` keep their size, from
// there to `none` their area falls to 0, and all are widened to `grow` times the area. It is 1 at the start
// and changes smoothly from there. The impostors' shader has the same.
export function thinning(far) {
  const full = 1 / Math.min(Math.max(far, 1), THIN_FOR) ** 2, none = full / (1 - THIN_BAND);
  const beyond = Math.max(none - 1, 0);   // the part of the band past the last rank
  return { full, none, grow: 1 / (full + ((none - full) ** 2 - beyond ** 2) / (2 * (none - full))) };
}
// How much of a tree `q` of its heights away is its 3D model, which reaches `far` heights; the rest is its impostor.
const modelShare = (q, far) => (q < far ? Math.min((far - q) / ((1 - MODEL_FULL) * far), 1) : 0);
const THIN_WIDEST = Math.sqrt(thinning(THIN_FOR).grow);
// tree heights over which an impostor goes over from per-leaf gl_FragDepth to the depth
// of the tent it is drawn on (hardware Early-Z), bit by bit, so that nothing jumps. A tree counts as at
// most DEPTH_TALL m: else one tall tree keeps the whole chunk on the heavier path.
const DEPTH_FROM = 10, DEPTH_TO = 16, DEPTH_TALL = 20;
// the screen's own pixels a tree is high over which it goes over from three blended views to one. With one it jumps
// to the next view as the camera turns or tilts, so not before that is too small to see.
const SINGLE_FROM = 10, SINGLE_TO = 6;
// m/px over which the lamps' light on the trees goes over to the coarse map alone: 'far' (impostorMaterial) has no other,
// and the trees of a file go over to that all at once, where one of DEPTH_TALL m would even if all are lower
const LAMPS_FAR_PX = [DEPTH_TALL / SINGLE_TO / 2, DEPTH_TALL / SINGLE_TO];
const LEFT_OUT = 0.5;      // a view of less than this share of the main one's weight isn't read, once a tree is small
const LEAN_FROM = 30, LEAN_TO = 15;   // the screen's own pixels a tree is high over which they go
const TENT = 0.8;          // the share of the crown's depth from its middle to its front that the tent bulges
// The screen's own pixels a tree (as DEPTH_TALL m high at most) is high over which it flattens: beyond, two triangles do, as most
// trees are there. Crowns that overlap cover each other differently then, which shows on larger ones.
const TENT_FROM = 16, TENT_TO = 10;
const SPLIT_REACH = 34 * DEPTH_TALL;   // m within which a file is split into its sub-chunks, or as far as its 3D models reach
const TENT_MEAN = 0.4;     // how high the tent is over a round crown on average, of its middle's height
const FRONT = 0.5;         // crown radii in front of the crown's middle at which the flattened tent lies, about where its leaves are seen
const SUB_SIZE = 500;      // m, spatial sub-chunks for close 2 km files (culling, Early-Z order & tight near tier)
const SUB_CACHE = 8;       // max split 2 km files kept in GPU memory (bounded LRU)
const STAGE_WAIT_FIRST = 20000;   // ms a stage waits for its first file
const STAGE_WAIT = 5000;   // ms after that for its others; those later still show as they come
const FIRST_REACH = 2500;  // m from the camera to a file's trees, for them to be among the first
// the impostors' views, as tree_models.mjs made them (models.bin says, and is checked)
export const FRAMES = 9, FRAME = 160;
const KINDS = 6;           // of tree
const RANK_BANDS = 16;     // quadratic rank bands so trees group by kind for GPU L1 cache coherence while keeping far thinning tight

// Alpha-tested leaves thin out and vanish with distance, as the texture's smaller mip levels average
// their alpha below the test's: the alpha is scaled up by the mip level the pixel reads (Ben Golus,
// "Anti-aliased alpha test: the esoteric alpha to coverage", 2017).
export const KEEP_ALPHA = /* glsl */`
  float treeMipAlpha(float a, sampler2D map, vec2 uv) {
    vec2 texel = uv * vec2(textureSize(map, 0));
    vec2 dx = dFdx(texel), dy = dFdy(texel);
    return a * (1.0 + max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy)))) * 0.25);
  }
  // a picture taken with its sRGB colours multiplied by its alpha (texture() below): the colour
  // divided out, then made linear
  vec3 treeColourOf(vec4 c) { return sRGBTransferEOTF(vec4(c.rgb / max(c.a, 1e-4), 1.0)).rgb; }`;

// The tree's own attributes: where its foot stands in the scene, its size (crown's scale, height,
// turn about its trunk; an impostor's packed with its rank, trees-unpack.js), and `treeFade` (0 = impostor, 1 = 3D model; `treeFar` on the impostor).
const INSTANCE = /* glsl */`
  attribute vec3 treeFoot;
  vec3 treeTurnCS(vec3 p, float c, float s) { return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); }
  vec3 treeTurn(vec3 p) { return treeTurnCS(p, cos(treeSize.z), sin(treeSize.z)); }`;

function common(shader, { reveal, thin, extend, shade }, instance, farOnly = false) {
  Object.assign(shader.uniforms, { treeReveal: reveal, treeThin: thin });
  shade(shader, farOnly, LAMPS_FAR_PX);
  shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
    ${instance}`);
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
    uniform float treeReveal;
    ${DITHER}
    ${KEEP_ALPHA}`);
  extend?.(shader, 'trees');
}

// A 3D model's material: bark or leaves, lit as the rest of the city.
function modelMaterial(params, leaves, context) {
  const material = new THREE.MeshLambertMaterial(params);
  material.customProgramCacheKey = () => `tree-${leaves ? 'leaves' : 'bark'}`;
  material.onBeforeCompile = (shader) => {
    common(shader, context, `attribute vec3 treeSize;${INSTANCE}`);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float treeFade;\nflat varying float vTreeFade;')
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = treeTurn(normal);')
      .replace('#include <begin_vertex>', `
        vec3 transformed = treeFoot + treeTurn(position * treeSize.xyx);
        vTreeFade = treeFade;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nflat varying float vTreeFade;')
      .replace('void main() {', `void main() {
        if (treeReveal < 1.0 || vTreeFade < 1.0) {
          if (cityDither() >= min(treeReveal, vTreeFade)) discard;
        }`);
    // the leaves' normals point out of the crown (EZ-Tree's rounded normals), on both sides;
    // run mip-scaled alpha test before sRGB unpremultiplication so empty leaf pixels discard early
    if (leaves) shader.fragmentShader = shader.fragmentShader
      .replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''))
      .replace('#include <map_fragment>', `
        vec4 sampledDiffuseColor = texture2D(map, vMapUv);
        diffuseColor.a *= treeMipAlpha(sampledDiffuseColor.a, map, vMapUv);`)
      .replace('#include <alphatest_fragment>', `#include <alphatest_fragment>
        diffuseColor.rgb *= treeColourOf(sampledDiffuseColor);`);
  };
  return material;
}

// Which way an impostor's view `f` looks, and where a point `q` of the quad seen along `v` lies in it (and its step with the depth).
export const VIEW_GLSL = /* glsl */`
  const float LAST = ${(FRAMES - 1).toFixed(1)};
  vec3 treeFrameDir(vec2 f) {
    vec2 uv = f / LAST * 2.0 - 1.0;
    float x = 0.5 * (uv.x + uv.y);
    float z = 0.5 * (uv.x - uv.y);
    return normalize(vec3(x, max(0.0, 1.0 - abs(x) - abs(z)), z));
  }
  vec4 treeFrameProj(vec2 f, vec3 q, vec3 v) {
    vec3 fd = treeFrameDir(f);
    vec3 fr = abs(fd.y) > 0.999 ? vec3(1.0, 0.0, 0.0) : normalize(cross(vec3(0.0, 1.0, 0.0), fd));
    vec3 fu = cross(fd, fr);
    float invDen = 1.0 / max(dot(v, fd), 0.25);
    vec3 p0 = q - v * (dot(q, fd) * invDen);
    vec2 baseUv = vec2(dot(p0, fr), dot(p0, fu)) * 0.5 + 0.5;
    vec2 parUv = vec2(dot(v, fr), dot(v, fu)) * (0.5 * invDen);
    return vec4(baseUv, parUv);
  }`;

// The impostor's material: a single quad projected onto the 3 nearest views of the hemi-octahedron
// via per-frame virtual-plane projection and 1-tap depth parallax (3 texture fetches per view; 2 for
// the single view far off), keeping the tree locked in world space at every angle including zenith.
//
// Its normals are the plain average of the leaves' and bark's in each texel and each smaller mip
// level, not made a unit again: where they spread (a crown seen from afar) the average is shorter
// and lights darker, as the 3D model's leaves turned every way do; made a unit again, far crowns
// come out evenly lit (Toksvig, "Mipmapping normal maps", 2005, reads the shortening the same way).
// The sky's light is linear in the normal, so it averages exactly; the sun's, clamped at 0, comes
// out a little dark, which the kind's shade (tree_models.mjs) makes up for where the 3D model hands
// over.
//
// `mode` is 'near' (3-frame blend + per-leaf gl_FragDepth), 'mid' (the same at the tent's own depth with
// hardware Early-Z, 3-frame blend fading to 1), or 'far' (flat, 1 view, lean farOnly lighting, no treeFar).
//
// `impostors` are the kinds' own measures (models.bin). `atlas` holds the uniforms of the pictures: treeColour, treeNormals
// and treeDepth, a layer a kind, and treeFinest and treeFinestNormal (the depth's too), the
// mip level of a FRAMES * FRAME px picture that they begin at: 1 for the full normals and depth, made at half the colour's size, and more for the small ones.
function impostorMaterial(impostors, atlas, context, mode = 'near') {
  const isNear = mode === 'near', isFar = mode === 'far';
  const material = new THREE.MeshLambertMaterial({ alphaTest: 0.5 });
  material.customProgramCacheKey = () => (isNear ? 'tree-impostor' : `tree-impostor-${mode}`);
  const each = (value) => ({ value: impostors.map(value) });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      ...atlas,
      treeCentres: each(({ centre }) => new THREE.Vector3(...centre)), treeRadii: each(({ radius }) => radius),
      treeHalfExts: each(({ halfExt }) => new THREE.Vector2(...halfExt)), treeShades: each(({ shade = 1 }) => shade),
    });
    common(shader, context, `
      attribute vec4 treePacked;
      #define treeSize (treePacked.xyz * vec3(${(65535 / PACKED).toFixed(5)}, ${(65535 / PACKED).toFixed(5)}, ${(2 * Math.PI).toFixed(6)}))
      #define treeRank treePacked.w
      ${INSTANCE}`, isFar);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float ${isFar ? 'treeKind' : 'treeFar, treeKind'};
        uniform float treeThin;        // m from where they are thinned out
${isFar ? '        uniform float treeFinest, treeFinestNormal;' : ''}
        uniform vec3 treeCentres[${KINDS}];
        uniform float treeRadii[${KINDS}], treeShades[${KINDS}];
        uniform vec2 treeHalfExts[${KINDS}];
        flat varying highp uint vTreeFrames; // packed 4-bit integers: kind, f0.xy (and f1.xy, f2.xy when !far)
        flat varying vec4 vTreeTurnShade;    // treeTurn cos/sin (xy), shade (z), and far mipGain (w)
${isFar ? `
        flat varying vec4 vTreeLod;          // mipLod - treeFinest, pad, nLod - treeFinestNormal, padN
        varying vec2 vTreeUv;` : `
        flat varying vec4 vTreeWF;     // sorted barycentric weights (w.x >= w.y >= w.z) and treeFar (w)
        varying vec4 vTreeP0;          // frame 0: baseUv (xy) and parallax step (zw)
        varying vec2 vTreeFlat;        // the place on the quad, in views, for the mip level: the same whichever view is read
        varying vec4 vTreeP1;          // frame 1: baseUv (xy) and parallax step (zw)
        varying vec4 vTreeP2;          // frame 2: baseUv (xy) and parallax step (zw)`}
${isNear ? `
        varying float vTreeQd;         // the quad's own depth along d, in crown radii
        flat varying vec4 vTreeZ;      // the projection's z terms, the crown radius along d in metres and depthBlend` : ''}
        ${VIEW_GLSL}`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
      .replace('#include <begin_vertex>', `
        int kind = int(treeKind);
        vec3 treeCentre = treeCentres[kind];
        float treeRadius = treeRadii[kind];
        vec2 treeHalfExt = treeHalfExts[kind];
        float co = cos(treeSize.z), si = sin(treeSize.z);
        vTreeTurnShade = vec4(co, si, treeShades[kind], 1.0);
        vTreeFrames = uint(kind);
        vec3 centreBase = treeFoot + treeTurnCS(treeCentre * treeSize.xyx, co, si);
        float baseDist = length(cameraPosition - centreBase);
        // far off, thinned out, as thinning() has it
        float full = 1.0 / clamp(baseDist / treeThin, 1.0, ${THIN_FOR.toFixed(4)});
        full *= full;
        float none = full / ${(1 - THIN_BAND).toFixed(2)}, band = none - full, beyond = max(none - 1.0, 0.0);
        float grow = 1.0 / (full + (band * band - beyond * beyond) / (2.0 * band));
        float widen = sqrt(grow * clamp((none - treeRank) / band, 0.0, 1.0));
        vec3 scale = treeSize.xyx * vec3(widen, min(widen, 1.0), widen);
        vec3 centre = treeFoot + treeTurnCS(treeCentre * scale, co, si), transformed = centre;
        float treeFront = 0.0;   // m towards the camera at which the quad's depth lies
        float treeLit = 0.0;     // and at which a flattened crown is lit: where its tent was on average, not at its middle, nearer the lamps
        // a tree beside the view needs no more work: the files reach far beyond it
        vec4 seenAt = projectionMatrix * (viewMatrix * vec4(centre, 1.0));
        float around = treeRadius * max(scale.x, scale.y) * 1.5 + 7e-8 * baseDist * baseDist;   // and as far as the earth's curve lowers it (CURVE in city.js)
        vec2 slant = vec2(projectionMatrix[0][0], projectionMatrix[1][1]);
        bool inView = all(lessThan(abs(seenAt.xy), seenAt.w + around * sqrt(1.0 + slant * slant)));
        // where the 3D model stands in full, or the tree is thinned out, the quad stays folded away
        if (inView && widen > 0.0${isFar ? '' : ' && treeFar < 1.0'}) {
        vec3 c = cameraPosition - centre;
        // camera vector in unscaled, unrotated model space
        vec3 dRaw = vec3(co * c.x - si * c.z, c.y, si * c.x + co * c.z) / scale;
        float camDist = length(dRaw);
        vec3 d = dRaw / max(camDist, 1e-4);
        d.y = max(d.y, 1e-4);
        d = normalize(d);
        // endpoint-inclusive hemi-octahedral grid lookup (0..LAST)
        vec2 p = d.xz / (abs(d.x) + abs(d.y) + abs(d.z));
        vec2 oct = vec2(p.x + p.y, p.x - p.y);
        vec2 grid = clamp((oct * 0.5 + 0.5) * LAST, 0.0, LAST - 1e-4);
        vec2 cell = floor(grid);
        vec2 t = grid - cell;
        // triangulate along both octahedron ridges (u=v where u*v>=0, u=-v where u*v<0)
        vec2 cUV = (cell + 0.5) / LAST * 2.0 - 1.0;
        vec2 f0, f1, f2;
        vec3 w;
        if (cUV.x * cUV.y >= 0.0) {
          if (t.x >= t.y) {
            f0 = cell; f1 = cell + vec2(1.0, 0.0); f2 = cell + vec2(1.0, 1.0);
            w = vec3(1.0 - t.x, t.x - t.y, t.y);
          } else {
            f0 = cell; f1 = cell + vec2(0.0, 1.0); f2 = cell + vec2(1.0, 1.0);
            w = vec3(1.0 - t.y, t.y - t.x, t.x);
          }
        } else {
          if (t.x + t.y <= 1.0) {
            f0 = cell; f1 = cell + vec2(1.0, 0.0); f2 = cell + vec2(0.0, 1.0);
            w = vec3(1.0 - t.x - t.y, t.x, t.y);
          } else {
            f0 = cell + vec2(1.0, 1.0); f1 = cell + vec2(0.0, 1.0); f2 = cell + vec2(1.0, 0.0);
            w = vec3(t.x + t.y - 1.0, 1.0 - t.x, 1.0 - t.y);
          }
        }
        // far off, the view with the most weight takes over
        vec2 most = w.y >= w.x && w.y >= w.z ? f1 : w.z >= w.x && w.z >= w.y ? f2 : f0;
${isFar ? `
        vTreeFrames = uint(kind) | (uint(most.x + 0.5) << 4u) | (uint(most.y + 0.5) << 8u);
        float farPixels = treeThin * ${(THIN_PX / THIN_CROWN).toFixed(4)} / baseDist;
        float farRawLod = log2(max(${(0.5 * FRAME).toFixed(1)} / max(treeRadius * min(scale.x, scale.y) * farPixels, 1e-4), 1e-2));
        float farMipLod = clamp(farRawLod - 0.5, treeFinest, 4.0);
        float farNLod = min(max(farMipLod, treeFinestNormal), 3.0);
        vTreeLod = vec4(farMipLod - treeFinest, 0.5 * exp2(ceil(farMipLod)) * ${(1 / FRAME).toFixed(7)},
          farNLod - treeFinestNormal, 0.5 * exp2(ceil(farNLod)) * ${(1 / FRAME).toFixed(7)});
        vTreeTurnShade.w = 1.0 + farMipLod * 0.25;` : `
        // treeThin is where THIN_CROWN m are THIN_PX pixels
        float pixels = treeThin * ${(THIN_PX / THIN_CROWN).toFixed(4)} / baseDist;   // a metre there
        float high = treeSize.y * pixels;
        float single = 1.0 - smoothstep(${SINGLE_TO.toFixed(1)}, ${SINGLE_FROM.toFixed(1)}, high);
        float leftOut = ${LEFT_OUT.toFixed(2)} * (1.0 - smoothstep(${LEAN_TO.toFixed(1)}, ${LEAN_FROM.toFixed(1)}, high));
        // views that weigh little beside the main one are left out, which spares reading them, and the others fade in from 0
        if (single > 0.999) {
          f0 = most; f1 = most; f2 = most; w = vec3(1.0, 0.0, 0.0);
        } else {
          w = max(w - mix(leftOut, 1.0, single) * max(w.x, max(w.y, w.z)), 0.0);
          w /= w.x + w.y + w.z;
          // sort descending by weight (w.x >= w.y >= w.z) so view 0 is always heaviest for exact early alpha discard
          if (w.x < w.y) { vec2 tf = f0; f0 = f1; f1 = tf; float tw = w.x; w.x = w.y; w.y = tw; }
          if (w.y < w.z) { vec2 tf = f1; f1 = f2; f2 = tf; float tw = w.y; w.y = w.z; w.z = tw; }
          if (w.x < w.y) { vec2 tf = f0; f0 = f1; f1 = tf; float tw = w.x; w.x = w.y; w.y = tw; }
        }
        float flattened = 1.0 - smoothstep(${TENT_TO.toFixed(1)}, ${TENT_FROM.toFixed(1)}, min(treeSize.y, ${DEPTH_TALL.toFixed(1)}) * pixels);
        vTreeFrames = uint(kind)
          | (uint(f0.x + 0.5) << 4u) | (uint(f0.y + 0.5) << 8u)
          | (uint(f1.x + 0.5) << 12u) | (uint(f1.y + 0.5) << 16u)
          | (uint(f2.x + 0.5) << 20u) | (uint(f2.y + 0.5) << 24u);
        vTreeWF = vec4(w, treeFar);`}
${isNear ? `
        float depthBlend = smoothstep(${DEPTH_FROM.toFixed(1)}, ${DEPTH_TO.toFixed(1)}, baseDist / min(treeSize.y, ${DEPTH_TALL.toFixed(1)}));` : ''}
        // billboard plane perpendicular to d; tight cylindrical half-extents cut empty-sky
        // overdraw by 30-85%, while virtual-plane projection keeps every frame roll-invariant
        vec3 right = abs(d.y) > 0.999 ? vec3(1.0, 0.0, 0.0) : normalize(cross(vec3(0.0, 1.0, 0.0), d));
        vec3 up = cross(d, right);
        float halfW = treeHalfExt.x;
        float halfH = min(1.0, treeHalfExt.x * d.y + treeHalfExt.y * sqrt(max(0.0, 1.0 - d.y * d.y)));
        // a tent of 4 triangles as deep as the crown bulges towards the camera, so that crowns that
        // overlap meet along a line that moves with the view: as flat quads one would cover the other all at once
        float tent = ${TENT.toFixed(2)} / length(vec2(length(d.xz) / treeHalfExt.x, d.y / treeHalfExt.y));
        vec3 q = right * (position.x * halfW) + up * (position.y * halfH)${isFar ? '' : ' + d * (position.z * tent * (1.0 - flattened))'};
${isFar ? `
        // so far off, every corner is seen along d
        vTreeUv = treeFrameProj(most, q, d).xy;` : `
        if (single > 0.999) {
          vTreeP0 = vec4(treeFrameProj(f0, q, d).xy, 0.0, 0.0);
          vTreeP1 = vec4(0.0);
          vTreeP2 = vec4(0.0);
        } else {
          // perspective view ray at this quad corner (falls back smoothly to d at infinity)
          vec3 vRay = normalize(d * max(camDist, 2.0 * treeRadius) - q * treeRadius);
          vTreeP0 = treeFrameProj(f0, q, vRay);
          vTreeP1 = w.y > 0.0 ? treeFrameProj(f1, q, vRay) : vec4(0.0);
          vTreeP2 = w.z > 0.0 ? treeFrameProj(f2, q, vRay) : vec4(0.0);
          // for as long as views are blended: without it they don't lie on each other, and a tree changes as it turns
          float parScale = 1.0 - single;
          vTreeP0.zw *= parScale; vTreeP1.zw *= parScale; vTreeP2.zw *= parScale;
        }`}
        vec3 local = treeCentre + q * treeRadius;
        transformed = treeFoot + treeTurnCS(local * scale, co, si);
${isFar ? '' : `
        vTreeFlat = position.xy * vec2(halfW, halfH) * 0.5;`}
${isNear ? `
        vTreeQd = dot(q, d);
        vTreeZ = vec4(projectionMatrix[2][2], projectionMatrix[3][2], treeRadius * length(d * scale), depthBlend);` : ''}
        treeFront = ${FRONT.toFixed(2)} * treeRadius * length(d * scale)${isFar ? '' : ' * flattened'};
        treeLit = treeFront * tent * ${(TENT_MEAN / FRONT).toFixed(2)};
        }`);
    // tools/tree-changes.html draws them without the city's light, and so without vCityWorld
    shader.vertexShader = shader.vertexShader.replace('#include <logdepthbuf_vertex>', `
        // as the tent flattens, the quad stays where it is, but at the depth of the crown's front, clear of the slope or wall behind
        if (treeFront > 0.0) {
          float treeZ = min(mvPosition.z + treeFront, -1.0);
          gl_Position.z = max((projectionMatrix[2][2] * treeZ + projectionMatrix[3][2]) / -treeZ, -1.0) * gl_Position.w;
        }
        ${shader.vertexShader.includes('vCityWorld') ? 'vCityWorld += normalize(cameraPosition - vCityWorld) * treeLit;' : ''}
        #include <logdepthbuf_vertex>`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2DArray treeColour, treeNormals${isFar ? '' : ', treeDepth'};
        ${isFar ? '' : 'uniform float treeFinest, treeFinestNormal;'}
        flat varying highp uint vTreeFrames;
        flat varying vec4 vTreeTurnShade;
${isFar ? '        flat varying vec4 vTreeLod;\n        varying vec2 vTreeUv;' : `
        flat varying vec4 vTreeWF;
        varying vec4 vTreeP0;
        varying vec2 vTreeFlat;
        varying vec4 vTreeP1;
        varying vec4 vTreeP2;`}
${isNear ? `
        varying float vTreeQd;
        flat varying vec4 vTreeZ;` : ''}
        const float FRAMES = ${FRAMES.toFixed(1)};
        const float INV_FRAMES = ${(1 / FRAMES).toFixed(7)};
        const float INV_FRAME = ${(1 / FRAME).toFixed(7)};
        vec3 treeAtlasPad(vec2 frame, vec2 q, float pad, float kindLayer) {
          vec2 cq = clamp(q, pad, 1.0 - pad);
          return vec3((frame.x + cq.x) * INV_FRAMES, 1.0 - (frame.y + 1.0 - cq.y) * INV_FRAMES, kindLayer);
        }
        vec4 treeSampleColour(vec2 frame, vec2 q, float lod, float pad, float kindLayer) {
          if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) return vec4(0.0);
          return textureLod(treeColour, treeAtlasPad(frame, q, pad, kindLayer), lod${isFar ? '' : ' - treeFinest'});
        }
        vec3 treeTurnNormal(vec3 n) { return vec3(vTreeTurnShade.x * n.x + vTreeTurnShade.y * n.z, n.y, -vTreeTurnShade.y * n.x + vTreeTurnShade.x * n.z); }
        vec3 treeSampleNormal(vec2 frame, vec2 q, float lod, float pad, float kindLayer) {
          return textureLod(treeNormals, treeAtlasPad(frame, q, pad, kindLayer), lod${isFar ? '' : ' - treeFinestNormal'}).rgb * 2.0 - 1.0;
        }`)
      .replace('void main() {', `void main() {
${isFar ? 'if (treeReveal < 1.0 && cityDither() >= treeReveal) discard;' : `
        if (treeReveal < 1.0 || vTreeWF.w > 0.0) {
          float cut = cityDither();
          if (cut >= treeReveal || cut < vTreeWF.w) discard;
        }`}
        float treeKindLayer = float(vTreeFrames & 15u);
        vec2 frame0 = vec2(float((vTreeFrames >> 4u) & 15u), float((vTreeFrames >> 8u) & 15u));
        vec2 uv0 = ${isFar ? 'vTreeUv' : 'vTreeP0.xy'};
${isFar ? `
        vec4 treeAlbedo = treeSampleColour(frame0, uv0, vTreeLod.x, vTreeLod.y, treeKindLayer);
        float treeAlpha = treeAlbedo.a * vTreeTurnShade.w;
        if (treeAlpha < 0.5) discard;
        vec3 treeNormal = treeSampleNormal(frame0, uv0, vTreeLod.z, vTreeLod.w, treeKindLayer);` : `
        // Smooth LOD from un-displaced UV (eliminates parallax derivative blur) and cap at mip 4
        // (1440 / 16 = 90 = 9 x 10 px/tile, exact integer tile boundaries, zero cross-tile bleed).
        vec2 texel0 = vTreeFlat * ${FRAME.toFixed(1)};
        vec2 ddx0 = dFdx(texel0), ddy0 = dFdy(texel0);
        float rawLod = 0.5 * log2(max(max(dot(ddx0, ddx0), dot(ddy0, ddy0)), 1e-4));
        float mipLod = clamp(rawLod - 0.5, treeFinest, 4.0);
        float pad = 0.5 * exp2(ceil(mipLod)) * INV_FRAME;
        float mipGain = 1.0 + mipLod * 0.25;
        vec4 treeAlbedo;
        float treeAlpha;
        vec3 treeNormal;
${isNear ? 'float leafD;' : ''}
        if (vTreeWF.y <= 0.0 && vTreeP0.z == 0.0 && vTreeP0.w == 0.0) {
          // Distant 1-frame fast path: colour first so empty pixels discard in 1 texture fetch
          treeAlbedo = treeSampleColour(frame0, uv0, mipLod, pad, treeKindLayer);
          treeAlpha = treeAlbedo.a * mipGain;
          if (treeAlpha < 0.5) discard;
          float nLod = min(max(mipLod, treeFinestNormal), 3.0);
          float padN = 0.5 * exp2(ceil(nLod)) * INV_FRAME;
          treeNormal = treeSampleNormal(frame0, uv0, nLod, padN, treeKindLayer);
          ${isNear ? 'leafD = vTreeQd;' : ''}
        } else {
          // 3-frame barycentric blend (sorted w.x >= w.y >= w.z) with 1-tap depth parallax;
          // exact upper-bound alpha discard after view 0 & view 1 skips fetches on empty pixels.
          float nLod = min(max(mipLod, treeFinestNormal), 3.0);
          float padN = 0.5 * exp2(ceil(nLod)) * INV_FRAME;
          float d0 = textureLod(treeDepth, treeAtlasPad(frame0, uv0, padN, treeKindLayer), nLod - treeFinestNormal).r * 2.0 - 1.0;
          vec2 q0 = uv0 + d0 * vTreeP0.zw;
          vec4 c0 = treeSampleColour(frame0, q0, mipLod, pad, treeKindLayer);
          float a0 = vTreeWF.x * c0.a;
          if ((a0 + vTreeWF.y + vTreeWF.z) * mipGain < 0.5) discard;
          treeAlbedo = vTreeWF.x * c0;
          ${isNear ? 'leafD = a0 * d0;' : ''}
          float a1 = 0.0, a2 = 0.0;
          vec2 f1 = vec2(0.0), f2 = vec2(0.0), q1 = vTreeP1.xy, q2 = vTreeP2.xy;
          if (vTreeWF.y > 0.0) {
            f1 = vec2(float((vTreeFrames >> 12u) & 15u), float((vTreeFrames >> 16u) & 15u));
            float d1 = textureLod(treeDepth, treeAtlasPad(f1, q1, padN, treeKindLayer), nLod - treeFinestNormal).r * 2.0 - 1.0;
            q1 += d1 * vTreeP1.zw;
            vec4 c1 = treeSampleColour(f1, q1, mipLod, pad, treeKindLayer);
            a1 = vTreeWF.y * c1.a;
            if ((a0 + a1 + vTreeWF.z) * mipGain < 0.5) discard;
            treeAlbedo += vTreeWF.y * c1;
            ${isNear ? 'leafD += a1 * d1;' : ''}
          }
          if (vTreeWF.z > 0.0) {
            f2 = vec2(float((vTreeFrames >> 20u) & 15u), float((vTreeFrames >> 24u) & 15u));
            float d2 = textureLod(treeDepth, treeAtlasPad(f2, q2, padN, treeKindLayer), nLod - treeFinestNormal).r * 2.0 - 1.0;
            q2 += d2 * vTreeP2.zw;
            vec4 c2 = treeSampleColour(f2, q2, mipLod, pad, treeKindLayer);
            a2 = vTreeWF.z * c2.a;
            treeAlbedo += vTreeWF.z * c2;
            ${isNear ? 'leafD += a2 * d2;' : ''}
          }
          treeAlpha = treeAlbedo.a * mipGain;
          if (treeAlpha < 0.5) discard;
          treeNormal = vec3(0.0);
          if (a0 > 0.0) treeNormal += a0 * treeSampleNormal(frame0, q0, nLod, padN, treeKindLayer);
          if (a1 > 0.0) treeNormal += a1 * treeSampleNormal(f1, q1, nLod, padN, treeKindLayer);
          if (a2 > 0.0) treeNormal += a2 * treeSampleNormal(f2, q2, nLod, padN, treeKindLayer);
          treeNormal /= max(treeAlbedo.a, 1e-4);
          ${isNear ? 'leafD = mix(leafD / max(treeAlbedo.a, 1e-4), vTreeQd, vTreeZ.w);' : ''}
        }`}${isNear ? `
        // the leaf's own depth instead of the quad's, so crossing crowns meet leaf by leaf
        float zQuad = -vTreeZ.y / (vTreeZ.x + gl_FragCoord.z * 2.0 - 1.0);
        float zLeaf = zQuad + (leafD - vTreeQd) * vTreeZ.z;
        gl_FragDepth = 0.5 * (vTreeZ.x * zLeaf + vTreeZ.y) / -zLeaf + 0.5;` : ''}`)
      .replace('#include <map_fragment>', `diffuseColor *= vec4(treeColourOf(treeAlbedo) * vTreeTurnShade.z, treeAlpha);`)
      .replace('#include <normal_fragment_begin>', `
        float faceDirection = 1.0;
        vec3 normal = (viewMatrix * vec4(treeTurnNormal(treeNormal), 0.0)).xyz;
        vec3 nonPerturbedNormal = normal;`);
  };
  return material;
}

// models.bin (tree_models.mjs): a uint32 length, a JSON head, then the arrays, compressed by meshopt, and
// the impostors' small pictures
async function loadModels(url) {
  const { head, buffer, at } = jsonHeader(await loadBinary(url, 'auto'));
  if (head.frames !== FRAMES || head.frame !== FRAME) throw new Error(`${url}: impostors of ${head.frames} × ${head.frame} px views, not ${FRAMES} × ${FRAME}`);
  const data = new Uint8Array(buffer, at);
  await MeshoptDecoder.ready;
  const decode = ([offset, bytes, count, stride], Type, mode) => {
    const out = new Uint8Array(count * stride);
    MeshoptDecoder.decodeGltfBuffer(out, count, stride, data.subarray(offset, offset + bytes), mode, 'NONE');
    return new Type(out.buffer);
  };
  // positions and normals each padded to four
  const geometry = (g) => new THREE.BufferGeometry()
    .setAttribute('position', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(decode(g.position, Int16Array, 'ATTRIBUTES'), 4), 3, 0, true))
    .setAttribute('normal', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(decode(g.normal, Int8Array, 'ATTRIBUTES'), 4), 3, 0, true))
    .setAttribute('uv', new THREE.BufferAttribute(decode(g.uv, Float32Array, 'ATTRIBUTES'), 2))
    .setIndex(new THREE.BufferAttribute(decode(g.index, g.index[3] === 2 ? Uint16Array : Uint32Array, 'TRIANGLES'), 1));
  for (const kind of head.kinds) {
    // one model a kind, which its impostor's pictures show
    const { radius, lods: [lod] } = kind.variants[0];
    kind.modelRadius = radius;
    kind.model = { bark: geometry(lod.bark), leaves: geometry(lod.leaves) };
    kind.triangles = (kind.model.bark.index.count + kind.model.leaves.index.count) / 3;
    kind.small = Object.fromEntries(Object.entries(kind.impostor.small).map(([what, [offset, bytes]]) => [what, new Blob([data.subarray(offset, offset + bytes)])]));
    const { array } = kind.model.leaves.attributes.position.data;
    let lowest = Infinity;
    for (let j = 1; j < array.length; j += 4) lowest = Math.min(lowest, array[j]);
    kind.leafMinY = Math.min(Math.max(lowest / 32767, 0.05), 0.6);
  }
  return head;
}

// The trees' files unpacked in a worker (trees-unpack.js). Started from the script's text: a worker's
// script must come from the page's own origin, and a page elsewhere may import these modules.
// Where a worker can't be had, here. Gives unpack(input) and end().
async function createUnpacker() {
  let worker;
  try {
    const script = await fetch(new URL('./trees-unpack.js', import.meta.url));
    if (!script.ok) throw new Error(`trees-unpack.js: ${script.status}`);
    worker = new Worker(URL.createObjectURL(new Blob([await script.text()], { type: 'text/javascript' })), { type: 'module' });
    // it says when it runs: a page's security policy can stop it after the constructor
    await new Promise((ready, fail) => {
      worker.onmessage = ready;
      worker.onerror = (e) => fail(new Error(e.message || 'it did not start'));
    });
  } catch (err) {
    worker?.terminate();
    console.warn(`no worker for the trees (${err.message}): unpacking them on the main thread`);
    const { unpack } = await import('./trees-unpack.js');
    return { unpack, end() {} };
  }
  // it answers in the order it was asked
  const waiting = [];
  let broken = null;
  worker.onmessage = ({ data }) => {
    const { done, fail } = waiting.shift();
    if (data.error) fail(new Error(data.error)); else done(data.out);
  };
  worker.onerror = (e) => {
    broken = new Error(e.message || 'the trees\' worker failed');
    for (const { fail } of waiting.splice(0)) fail(broken);
  };
  return {
    unpack: (input) => new Promise((done, fail) => {
      if (broken) throw broken;
      waiting.push({ done, fail });
      worker.postMessage(input, [input.buffer]);
    }),
    end: () => worker.terminate(),
  };
}

// Whether a file's trees are among the first: in view and within FIRST_REACH.
function filesInView(files, frame, camera) {
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld), box = new THREE.Box3(), p = new THREE.Vector3();
  return files.filter(({ squares }) => {
    box.makeEmpty();
    for (const [east, north, base] of squares) {
      box.expandByPoint(p.set(1000 * east, 1000 * north, base));
      box.expandByPoint(p.set(1000 * east + 1000, 1000 * north + 1000, base + 300));   // with its hills and trees
    }
    box.applyMatrix4(frame);
    return box.distanceToPoint(eye) < FIRST_REACH && frustum.intersectsBox(box);
  });
}

// `url`: trees.json (build/trees.mjs), `modelsUrl`: the folder of the models (tree_models.mjs), `query`
// added to each file's address (the way past an old copy in the browser's cache).
// `after` starts the first trees, `fullAfter` the others, the full pictures and the 3D models; without `camera` all the files are first.
export function createTrees({ url, modelsUrl, query = '', frame, renderer, extend, camera, shade, invalidate, after, fullAfter }) {
  const group = new THREE.Group();
  group.name = 'trees';
  group.matrixAutoUpdate = false;
  // the first trees and the rest dissolve in when they are in, each with its own `reveal`
  const stages = [0, 1].map(() => ({ reveal: { value: 0 }, start: null }));
  // Full pictures to give to the GPU, one a frame, as all at once would hold one up, and what to do once
  // they are on it. The 3D models come after the last of them; if their leaves are missing for good, never.
  // A missing bark is drawn in a plain colour; without all the full impostors, the small ones stay.
  const uploads = [];
  let complete = false;
  // The leaves' and the impostors' colour pictures are taken premultiplied so smaller mip levels
  // don't blend in black; the impostors' normals (xyz in RGB) and depths (grey, one channel on the
  // GPU) are opaque and spread past each view's edge.
  const decode = async (blob, kind) => {
    const file = URL.createObjectURL(blob);
    const image = () => new THREE.ImageLoader().loadAsync(file);
    try {
      // Decode the large atlases off the render path. For ImageBitmap the
      // decoder, rather than WebGL, must flip and premultiply the pixels.
      return await (kind.bitmap && typeof createImageBitmap === 'function'
        ? new THREE.ImageBitmapLoader().setOptions({
          imageOrientation: 'flipY', premultiplyAlpha: kind.multiplied ? 'premultiply' : 'none',
        }).loadAsync(file).catch(image)
        : image());
    } finally { URL.revokeObjectURL(file); }
  };
  const texture = async (blob, kind) => {
    const img = await decode(blob, kind);
    const t = new THREE.Texture(img);
    t.needsUpdate = true;
    t.colorSpace = kind.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (kind.grey) t.format = THREE.RedFormat;
    if (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) {
      // ImageBitmapLoader already flipped and premultiplied pixels off the main thread.
      t.flipY = false;
      t.premultiplyAlpha = false;
    } else {
      t.premultiplyAlpha = Boolean(kind.multiplied);
    }
    t.anisotropy = kind.anisotropy ?? 1;
    return t;
  };
  // null for a picture that is missing for good
  const picture = async (name, kind) => {
    try {
      return await texture(new Blob([await loadBinary(new URL(name + query, modelsUrl).href)]), kind);
    } catch (e) {
      console.warn(`no picture ${name} of the trees: ${e.message ?? 'not an image'}`);
      return null;
    }
  };
  const uploaded = (sends) => {
    invalidate?.();
    return Promise.all(sends.map((send) => new Promise((done) => uploads.push(() => { send(); done(); }))));
  };
  let modelReach = MODEL_REACH;
  const thin = { value: 1 }, pixels = new THREE.Vector2();
  let reach = 1;   // how many times farther than usual trees are drawn with less (setReduced)
  const context = (stage) => ({ reveal: stage.reveal, thin, extend, shade });

  const closeBitmap = (tex) => {
    if (tex?.image && typeof tex.image.close === 'function') {
      tex.image.close();
      tex.image = null;
    }
  };
  const blank = new THREE.Texture(), plain = Array(KINDS).fill({ centre: [0, 0.5, 0], radius: 1, halfExt: [1, 1] });
  const atlas = { treeColour: { value: null }, treeNormals: { value: null }, treeDepth: { value: null }, treeFinest: { value: 0 }, treeFinestNormal: { value: 0 } };
  // The same picture of every kind as the layers of one texture, sent to the GPU one by one: three.js
  // takes a texture with layers only as plain arrays, not as the images these are.
  // Free each decoded ImageBitmap right after copyTextureToTexture (~150 MB across the 18 full atlases);
  // after a lost context they are loaded again, the full ones from the browser's cache. Vertex arrays are kept for that.
  // `contexts` counts the contexts: pictures on their way when one is lost are given up.
  let made = [], contexts = 0, sharpening = false;
  let modelTextures = null;
  const layered = (pictures) => {
    const [first] = pictures, last = pictures.length - 1;
    const texture = new THREE.DataArrayTexture(null, first.image.width, first.image.height, pictures.length);
    for (const key of ['format', 'anisotropy', 'minFilter', 'magFilter', 'generateMipmaps']) texture[key] = first[key];
    texture.source.dataReady = false;
    texture.needsUpdate = true;
    const send = pictures.map((picture, k) => () => {
      if (!made.includes(layers)) return closeBitmap(picture);   // given up
      texture.mipmapsAutoUpdate = k === last;   // once all are there
      // a bitmap was flipped and multiplied when it was decoded
      for (const key of ['flipY', 'premultiplyAlpha']) texture[key] = picture.image instanceof HTMLImageElement && picture[key];
      renderer.copyTextureToTexture(picture, texture, null, new THREE.Vector3(0, 0, k));
      closeBitmap(picture);
    });
    const layers = { texture, send };
    made.push(layers);
    return layers;
  };
  const setAtlas = (layers) => {
    for (const old of made) if (!layers.includes(old)) old.texture.dispose();
    made = layers;
    atlasVersion++;
    castersCache = null;
    [atlas.treeColour.value, atlas.treeNormals.value, atlas.treeDepth.value] = layers.map(({ texture }) => texture);
    [atlas.treeFinest.value, atlas.treeFinestNormal.value] = layers.map(({ texture }) => Math.log2(FRAMES * FRAME / texture.image.width));
    invalidate?.();
  };
  // three.js makes the other textures again after a lost context
  renderer?.domElement?.addEventListener?.('webglcontextrestored', () => {
    const mine = ++contexts, sharp = sharpening;   // not what starts from now on
    if (!shadowKinds) return;   // nothing made yet
    if (modelTextures) modelTextures.sent = modelTextures.sent.then(reloadModelTextures).catch(() => {});
    // all the trees' shadows again: they were drawn without pictures meanwhile
    const shadowsAgain = () => {
      castersVersion++;
      castersCache = null;
      invalidate?.();
    };
    if (sharp) complete = false;
    (async () => {
      await loadSmall(shadowKinds);
      shadowsAgain();
      if (!sharp || mine !== contexts) return;
      await loadImpostors(shadowKinds);
      shadowsAgain();
      await modelTextures?.sent;
    })().catch(() => {}).finally(() => {
      if (!sharp || mine !== contexts) return;
      complete = true;
      invalidate?.();
    });
  });
  // once those of before are sent, as each picture is closed then
  function reloadModelTextures() {
    const { barks, kindBarks, leaves } = modelTextures;
    const reload = (map, clones, file, kind) => Object.entries(map).map(async ([name, tex]) => {
      const fresh = await picture(file(name), kind);
      if (!fresh) return;
      const targets = clones ? clones.filter((c) => c.source === tex.source) : [tex];
      for (const t of targets) {
        t.image = fresh.image;
        t.flipY = fresh.flipY;
        t.premultiplyAlpha = fresh.premultiplyAlpha;
        t.needsUpdate = true;
      }
      await uploaded([...targets.map((t) => () => renderer.initTexture(t)), () => closeBitmap(tex)]);
    });
    return Promise.all([
      ...reload(barks, kindBarks, (n) => `bark-${n}.jpg`, { srgb: true, bitmap: true, anisotropy: 4 }),
      ...reload(leaves, null, (n) => `leaves-${n}.webp`, { multiplied: true, bitmap: true, anisotropy: 4 }),
    ]);
  }
  const retire = warmMaterials(group, [
    modelMaterial({ map: blank }, false, context(stages[0])),
    modelMaterial({ map: blank, alphaTest: 0.5, side: THREE.DoubleSide }, true, context(stages[0])),
    impostorMaterial(plain, atlas, context(stages[0]), 'near'),
    impostorMaterial(plain, atlas, context(stages[0]), 'mid'),
    impostorMaterial(plain, atlas, context(stages[0]), 'far'),
  ]);

  // per kind, the meshes of bark and leaves that share their trees, and their triangle count
  const buckets = [];
  let triangles, foot, size, worldCentre, boundRadius, outerRadius, crownBaseY, kindOf;
  // each tree's inside-camera flag, chunk and sub-chunk
  let insideOf, chunkOf, subOf, subIdxOf, markOf, markGen = 0;
  // the files' grids of the trees near the camera (trees-unpack.js)
  const grids = [];
  // the impostors by 2 km file: merged far mesh + lazy 500 m spatial sub-chunks when close
  const chunks = [];
  let shadowKinds = null, groundNow = 0, castersCache = null, castersVersion = 0, atlasVersion = 0;   // for `casters`
  const splitChunks = [];
  const dirtySubs = [];
  let splitTick = 0;

  // the impostors' tent, its middle towards the camera
  const quad = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0, 0, 0, 1], 3))
    .setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3))
    .setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1, 0.5, 0.5], 2))
    .setIndex([0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]);
  // the tent flattened
  const flatIndex = new THREE.Uint16BufferAttribute([0, 1, 2, 0, 2, 3], 1);
  // `treeFar` of the files not split: no 3D models there, one 0 for all their trees
  const noModels = new THREE.InstancedBufferAttribute(new Uint8Array(1), 1, true, 1e9);

  // Split a close 2 km file into 500 m spatial sub-chunks (grouped by species within each sub-chunk
  // for GPU texture-array L1 coherence) so frustum culling, front-to-back Early-Z order and the
  // heavy gl_FragDepth 'near' tier apply only to the trees actually near the camera.
  // When `maxSubs` is finite (pre-splitting ahead of arrival), build at most that many sub-chunks
  // per frame so crossing into a dense forest never causes a single-frame JS spike on phones.
  function stepSplit(chunk, maxSubs = Infinity) {
    chunk.usedAt = ++splitTick;
    if (chunk.subs) return true;
    let work = chunk.splitting;
    if (!work) {
      const { start, n, box } = chunk;
      const x0 = box.min.x, z0 = box.min.z;
      const sw = Math.max(1, Math.floor((box.max.x - x0) / SUB_SIZE) + 1);
      const sh = Math.max(1, Math.floor((box.max.z - z0) / SUB_SIZE) + 1);
      const cells = sw * sh;
      const cellCounts = new Uint32Array(cells);
      const kindCounts = new Uint32Array(cells * KINDS);
      const cellOf = new Uint16Array(n);
      for (let j = 0; j < n; j++) {
        const i = start + j;
        const cx = Math.min(sw - 1, Math.max(0, Math.floor((foot[3 * i] - x0) / SUB_SIZE)));
        const cz = Math.min(sh - 1, Math.max(0, Math.floor((foot[3 * i + 2] - z0) / SUB_SIZE)));
        const c = cz * sw + cx;
        cellOf[j] = c;
        cellCounts[c]++;
        kindCounts[c * KINDS + kindOf[i]]++;
      }
      const cellToSub = new Int16Array(cells).fill(-1);
      const subStarts = [], subCounts = [], kindOffsets = [];
      let total = 0;
      for (let c = 0; c < cells; c++) {
        const m = cellCounts[c];
        if (!m) continue;
        cellToSub[c] = subCounts.length;
        subStarts.push(total);
        subCounts.push(m);
        const off = new Uint32Array(KINDS);
        for (let k = 1; k < KINDS; k++) off[k] = off[k - 1] + kindCounts[c * KINDS + k - 1];
        kindOffsets.push(off);
        total += m;
      }
      // Group tree indices by (sub-chunk, kind) once so each sub-chunk can be built independently
      const grouped = new Uint32Array(n);
      for (let j = 0; j < n; j++) {
        const sIdx = cellToSub[cellOf[j]], k = kindOf[start + j];
        const dst = kindOffsets[sIdx][k]++;
        grouped[subStarts[sIdx] + dst] = j;
      }
      work = chunk.splitting = { grouped, subStarts, subCounts, built: [], next: 0 };
      if (maxSubs < Infinity) return false;   // bucket pass alone counts as this frame's slice
    }
    const { start, packed, materials } = chunk;
    const { grouped, subStarts, subCounts, built } = work;
    const endSub = Math.min(subCounts.length, work.next + maxSubs);
    for (let sIdx = work.next; sIdx < endSub; sIdx++) {
      const m = subCounts[sIdx], base = subStarts[sIdx];
      const sFoot = new Float32Array(3 * m), sPacked = new Uint16Array(4 * m), sKind = new Uint8Array(m);
      let maxHeight = 0, minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let dst = 0; dst < m; dst++) {
        const j = grouped[base + dst], i = start + j;
        subOf[i] = sIdx;
        subIdxOf[i] = dst;
        const fx = foot[3 * i], fy = foot[3 * i + 1], fz = foot[3 * i + 2], h = size[3 * i + 1];
        sFoot[3 * dst] = fx; sFoot[3 * dst + 1] = fy; sFoot[3 * dst + 2] = fz;
        sPacked[4 * dst] = packed[4 * j]; sPacked[4 * dst + 1] = packed[4 * j + 1];
        sPacked[4 * dst + 2] = packed[4 * j + 2]; sPacked[4 * dst + 3] = packed[4 * j + 3];
        sKind[dst] = kindOf[i];
        if (h > maxHeight) maxHeight = h;
        const reach = Math.max(h, outerRadius[i] * THIN_WIDEST);
        if (fx - reach < minX) minX = fx - reach;
        if (fy < minY) minY = fy;
        if (fz - reach < minZ) minZ = fz - reach;
        if (fx + reach > maxX) maxX = fx + reach;
        if (fy + h > maxY) maxY = fy + h;
        if (fz + reach > maxZ) maxZ = fz + reach;
      }
      const sbox = new THREE.Box3(new THREE.Vector3(minX, minY, minZ), new THREE.Vector3(maxX, maxY, maxZ));
      const g = new THREE.InstancedBufferGeometry();
      g.index = flatIndex;
      for (const name of ['position', 'normal', 'uv']) g.setAttribute(name, quad.attributes[name]);
      g.setAttribute('treeFoot', new THREE.InstancedBufferAttribute(sFoot, 3));
      g.setAttribute('treePacked', new THREE.InstancedBufferAttribute(sPacked, 4, true));
      g.setAttribute('treeKind', new THREE.InstancedBufferAttribute(sKind, 1));
      const far = new THREE.InstancedBufferAttribute(new Uint8Array(m), 1, true).setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('treeFar', far);
      g.instanceCount = m;
      g.boundingSphere = sbox.getBoundingSphere(new THREE.Sphere());
      g.boundingBox = sbox;
      const mesh = new THREE.Mesh(g, materials[1]);
      mesh.name = 'trees: far';
      mesh.userData.outside = true;
      mesh.raycast = () => {};
      mesh.visible = false;
      group.add(mesh);
      built.push({ mesh, far, box: sbox, n: m, maxHeight, depthAlone: DEPTH_TO * Math.min(maxHeight, DEPTH_TALL), first: m, last: -1 });
    }
    work.next = endSub;
    if (work.next < subCounts.length) return false;
    chunk.subs = built;
    chunk.splitting = null;
    splitChunks.push(chunk);
    return true;
  }

  function evictSplits() {
    while (splitChunks.length > SUB_CACHE) {
      let best = -1, oldest = Infinity;
      for (let i = 0; i < splitChunks.length; i++) {
        const c = splitChunks[i];
        if (!c.split && c.usedAt < oldest) { oldest = c.usedAt; best = i; }
      }
      if (best < 0) break;
      const old = splitChunks.splice(best, 1)[0];
      for (const sub of old.subs) {
        const g = sub.mesh.geometry;
        sub.mesh.removeFromParent();
        // Detach shared quad/flat attributes before dispose() so three.js only frees this sub-chunk's own GPU buffers
        g.index = null;
        for (const name of ['position', 'normal', 'uv']) g.deleteAttribute(name);
        g.dispose();
        sub.first = sub.n;
        sub.last = -1;
      }
      subOf.fill(-1, old.start, old.start + old.n);
      old.subs = null;
    }
  }

  // a file's trees as trees-unpack.js gives them, the first of them the city's `first`th
  function add(u, first, materials, stage) {
    foot.set(u.foot, 3 * first); size.set(u.size, 3 * first); worldCentre.set(u.worldCentre, 3 * first);
    boundRadius.set(u.boundRadius, first); outerRadius.set(u.outerRadius, first); crownBaseY.set(u.crownBaseY, first);
    kindOf.set(u.kindOf, first);
    chunkOf.fill(chunks.length, first, first + u.kindOf.length);
    const m = u.kindOf.length, box = new THREE.Box3(new THREE.Vector3(...u.box.min), new THREE.Vector3(...u.box.max));
    grids.push({ ...u.grid, box });
    const tiers = u.tiers.map((tr) => {
      const tbox = new THREE.Box3(new THREE.Vector3(...tr.box.min), new THREE.Vector3(...tr.box.max));
      const g = new THREE.InstancedBufferGeometry();
      g.index = flatIndex;
      for (const name of ['position', 'normal', 'uv']) g.setAttribute(name, quad.attributes[name]);
      // parts of the arrays that are kept anyway
      const from = first + tr.start, to = from + tr.n;
      g.setAttribute('treeFoot', new THREE.InstancedBufferAttribute(foot.subarray(3 * from, 3 * to), 3));
      g.setAttribute('treePacked', new THREE.InstancedBufferAttribute(u.packed.subarray(4 * tr.start, 4 * (tr.start + tr.n)), 4, true));
      g.setAttribute('treeKind', new THREE.InstancedBufferAttribute(kindOf.subarray(from, to), 1));
      g.setAttribute('treeFar', noModels);
      g.instanceCount = tr.n;
      g.boundingSphere = tbox.getBoundingSphere(new THREE.Sphere());
      g.boundingBox = tbox;
      const mesh = new THREE.Mesh(g, materials[2]);
      mesh.name = 'trees: far';
      mesh.userData.outside = true;
      mesh.raycast = () => {};
      mesh.visible = stage.start !== null;   // else once its stage shows
      group.add(mesh);
      return { mesh, box: tbox, n: tr.n, maxHeight: tr.maxHeight, bandEnd: tr.bandEnd };
    });
    chunks.push({ tiers, packed: u.packed, materials, maxHeight: u.grid.maxHeight, start: first, n: m, box, stage, subs: null, splitting: null, split: false, usedAt: 0 });
    castersVersion++;
    castersCache = null;
    stale = true;
    invalidate?.();
  }
  function show(stage) {
    stage.start = performance.now();
    castersVersion++;
    castersCache = null;
    stale = true;
    invalidate?.();
  }

  // the 3D models: their trees are filled in by update()
  function addModels(kinds, barks, leaves) {
    kinds.forEach((kind, k) => {
      const capacity = 256;
      const bucket = { capacity, n: 0, prevN: 0, posDirty: false, fadeDirty: false, prevIds: new Int32Array(capacity).fill(-1),
        box: new THREE.Box3(), sphere: new THREE.Sphere(), meshes: [], attributes: {
        treeFoot: new THREE.InstancedBufferAttribute(new Float32Array(3 * capacity), 3).setUsage(THREE.DynamicDrawUsage),
        treeSize: new THREE.InstancedBufferAttribute(new Float32Array(3 * capacity), 3).setUsage(THREE.DynamicDrawUsage),
        treeFade: new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.DynamicDrawUsage),
      } };
      for (const [part, material] of [
        ['bark', modelMaterial({ map: barks[k] }, false, context(stages[0]))],
        ['leaves', modelMaterial({ map: leaves[kind.leaves], color: new THREE.Color(kind.leafTint), alphaTest: 0.5, side: THREE.DoubleSide }, true, context(stages[0]))],
      ]) {
        const g = new THREE.InstancedBufferGeometry();
        const source = kind.model[part];
        g.index = source.index;
        for (const name of ['position', 'normal', 'uv']) g.setAttribute(name, source.attributes[name]);
        for (const [name, a] of Object.entries(bucket.attributes)) g.setAttribute(name, a);
        g.instanceCount = 0;
        g.boundingSphere = bucket.sphere;
        const mesh = new THREE.Mesh(g, material);
        mesh.name = `trees: ${kind.name}, ${part}`;
        // Draw opaque bark after ground/buildings (0) and before alpha-tested leaves (0.05) and impostors (0.1+)
        mesh.renderOrder = part === 'bark' ? 0.02 : 0.05;
        mesh.visible = false;
        mesh.userData.outside = true;
        mesh.raycast = () => {};
        bucket.meshes.push(mesh);
        group.add(mesh);
      }
      buckets.push(bucket);
    });
    stale = true;
  }

  const ATLASES = [['colour', { multiplied: true, bitmap: true, anisotropy: 4 }], ['normal', { bitmap: true }], ['depth', { grey: true, bitmap: true }]];
  // the small pictures that come with the models, at once
  async function loadSmall(kinds) {
    const small = await Promise.all(ATLASES.map(([what, type]) => Promise.all(kinds.map((kind) => texture(kind.small[what], type)))));
    const layers = small.map(layered);
    for (const { send } of layers) for (const layer of send) layer();
    setAtlas(layers);
  }
  async function loadImpostors(kinds) {
    const mine = contexts;
    const full = await Promise.all(ATLASES.map(([what, type]) => Promise.all(kinds.map((kind) => picture(`impostor-${kind.name}-${what}.webp`, type)))));
    if (mine !== contexts || full.flat().includes(null)) {
      for (const p of full.flat()) closeBitmap(p);
      return;
    }
    const layers = full.map(layered);
    await uploaded(layers.flatMap(({ send }) => send));
    if (mine === contexts && made.includes(layers[0])) setAtlas(layers);
  }
  // the full pictures in place of the small ones, and the 3D models
  async function sharpen(kinds) {
    sharpening = true;
    const named = async (names, kind, file) => Object.fromEntries(await Promise.all([...new Set(names)].map(async (name) => [name, await picture(file(name), kind)])));
    const [barks, leaves] = await Promise.all([
      named(kinds.map((kind) => kind.bark), { srgb: true, bitmap: true, anisotropy: 4 }, (name) => `bark-${name}.jpg`),
      named(kinds.map((kind) => kind.leaves), { multiplied: true, bitmap: true, anisotropy: 4 }, (name) => `leaves-${name}.webp`),
      loadImpostors(kinds),
    ]);
    if (Object.values(leaves).includes(null)) return;
    for (const name in barks) {
      barks[name] ??= Object.assign(new THREE.CanvasTexture(plainPicture(BARK)), { colorSpace: THREE.SRGBColorSpace });
      barks[name].wrapS = barks[name].wrapT = THREE.RepeatWrapping;
    }
    // each kind's bark repeats its own way, sharing the picture: cloned before the upload, as cloning marks the picture as new
    const kindBarks = kinds.map((kind) => {
      const bark = barks[kind.bark].clone();
      bark.repeat.set(1, kind.barkRepeat);
      return bark;
    });
    const sent = uploaded([
      ...kindBarks.map((texture) => () => renderer.initTexture(texture)),
      ...Object.values(leaves).map((texture) => () => { renderer.initTexture(texture); closeBitmap(texture); }),
      () => { for (const texture of Object.values(barks)) closeBitmap(texture); },
    ]);
    modelTextures = { barks, kindBarks, leaves, sent };
    await sent;
    addModels(kinds, kindBarks, leaves);
  }

  async function load(unpacking) {
    const fetchFile = ({ file }, priority) => loadBinary(new URL(file, url).href + query, priority);
    const listing = loadBinary(url + query, 'auto').then((buffer) => {
      const list = JSON.parse(new TextDecoder().decode(buffer));
      if (list.version !== 3) throw new Error(`${url}: trees.json of version ${list.version}, not 3`);
      const inView = camera ? filesInView(list.files, frame, camera) : [];
      for (const file of inView.length ? inView : list.files) {
        file.buffer = fetchFile(file, 'auto');
        file.buffer.catch(() => {});   // for loadStage to report
      }
      return list;
    });
    const [list, models] = await Promise.all([listing, loadModels(new URL('models.bin' + query, modelsUrl).href)]);
    const { files } = list;
    const kinds = list.kinds.map((name) => models.kinds.find((k) => k.name === name)
      ?? (() => { throw new Error(`no model of the trees of kind ${name}`); })());
    shadowKinds = kinds;
    if (kinds.length !== KINDS) throw new Error(`${kinds.length} kinds of tree, not ${KINDS}`);
    triangles = kinds.map((kind) => kind.triangles);
    let count = 0;
    for (const file of files) {
      file.first = count;
      file.count = file.squares.reduce((n, [, , , m]) => n + m, 0);
      count += file.count;
    }
    [foot, size, worldCentre] = [0, 1, 2].map(() => new Float32Array(3 * count));
    [boundRadius, outerRadius, crownBaseY] = [0, 1, 2].map(() => new Float32Array(count));
    kindOf = new Uint8Array(count);
    chunkOf = new Uint16Array(count);
    subOf = new Int8Array(count).fill(-1);
    subIdxOf = new Uint16Array(count);
    insideOf = new Uint8Array(count);
    markOf = new Uint32Array(count);
    const forUnpacking = kinds.map((k) => ({ centre: k.impostor.centre, radius: k.impostor.radius, halfExt: k.impostor.halfExt,
      leafMinY: k.leafMinY, modelRadius: k.modelRadius }));
    await loadSmall(kinds);
    const { unpack } = await unpacking;
    // Shows a stage once its files are in, or after a while without some of them. Gives a promise of them all.
    const loadStage = async (stage, some) => {
      // for each stage a near, mid and far material, with the pictures shared
      const materials = ['near', 'mid', 'far'].map((mode) => impostorMaterial(kinds.map((kind) => kind.impostor), atlas, context(stage), mode));
      const loads = some.map(async (file) => {
        const { squares, first, count } = file, buffer = await (file.buffer ?? fetchFile(file, 'low'));
        add(await unpack({ buffer, squares, count, first, frame: [...frame.elements], cell: CELL, thinWidest: THIN_WIDEST, packed: PACKED, kinds: forUnpacking, bands: RANK_BANDS }),
          first, materials, stage);
      });
      const all = Promise.allSettled(loads);
      const wait = (ms) => new Promise((done) => setTimeout(done, ms));
      await Promise.race([all, wait(STAGE_WAIT_FIRST), Promise.any(loads).then(() => wait(STAGE_WAIT), () => {})]);
      show(stage);
      return { all };
    };
    const now = files.filter((file) => file.buffer), later = files.filter((file) => !file.buffer);
    const near = await loadStage(stages[0], now);
    await fullAfter;
    sharpen(kinds).catch((e) => console.warn(`the trees stay coarse: ${e.message}`))
      .finally(() => { complete = true; invalidate?.(); });
    const rest = await loadStage(stages[1], later);
    // the others show all the same
    for (const { reason } of [...await near.all, ...await rest.all]) if (reason) throw reason;
  }
  const loading = Promise.resolve(after).then(async () => {
    const unpacking = createUnpacker();
    unpacking.catch(() => {});   // for load() to report
    try { await load(unpacking); } finally { (await unpacking).end(); }
  });

  let stale = true, snap = true, active = [], nearBuf = [], closestTreeDist = 0;
  // how far the 3D models reach, in tree heights: now, and as BUDGET allows; m the camera may move before the trees near it are looked for again
  let far = 0, farGoal = 0, slack = 0, lastFill = 0;
  const eye = new THREE.Vector3(), lastEye = new THREE.Vector3(Infinity, Infinity, Infinity), lastInsideEye = new THREE.Vector3(Infinity, Infinity, Infinity);
  const frustum = new THREE.Frustum(), projection = new THREE.Matrix4(), seen = new THREE.Matrix4(), sphere = new THREE.Sphere(), pt = new THREE.Vector3();
  const trisAt = new Float64Array(BINS), orderedGrids = [];

  // Track the span of changed fade bytes in each close 500 m sub-chunk.
  function setFar(i, y) {
    const sIdx = subOf[i];
    if (sIdx < 0) return;
    const subs = chunks[chunkOf[i]].subs;
    if (!subs) return;
    const sub = subs[sIdx], j = subIdxOf[i];
    const bytes = sub.far.array, value = Math.round(y * 255);
    if (bytes[j] === value) return;
    bytes[j] = value;
    if (sub.last < 0) dirtySubs.push(sub);
    if (j < sub.first) sub.first = j;
    if (j > sub.last) sub.last = j;
  }

  function queueFadeUploads() {
    for (const sub of dirtySubs) {
      if (sub.last < 0) continue;
      const { far } = sub;
      // Culled sub-chunks may still have a pending upload from an earlier frame.
      for (const { start, count } of far.updateRanges) {
        sub.first = Math.min(sub.first, start);
        sub.last = Math.max(sub.last, start + count - 1);
      }
      far.clearUpdateRanges();
      far.addUpdateRange(sub.first, sub.last - sub.first + 1);
      far.needsUpdate = true;
      sub.first = sub.n;
      sub.last = -1;
    }
    dirtySubs.length = 0;
  }

  function isInsideTree(i, ex, ey, ez) {
    const fx = foot[3 * i], fy = foot[3 * i + 1], fz = foot[3 * i + 2], h = size[3 * i + 1];
    const hdx = fx - ex, hdz = fz - ez, hd2 = hdx * hdx + hdz * hdz;
    const cBase = crownBaseY[i] - 0.6;
    return (ey >= cBase && ey <= fy + h + 0.8 && hd2 < (outerRadius[i] + 0.8) ** 2)
      || (ey >= fy - 0.5 && ey < cBase && hd2 < 1.0);
  }

  // The trees near the camera when it has moved, and the models of those in view; again on each
  // frame while the models' reach still changes. True while it does.
  function fill(camera) {
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const from = reach * THIN_CROWN / THIN_PX * camera.projectionMatrix.elements[5] * Math.max(renderer.getDrawingBufferSize(pixels).y, 1) / 2;
    if (from !== thin.value) {
      thin.value = from;
      stale = true;
    }
    const moved = stale || !projection.equals(seen);
    const settled = far === farGoal;
    if (!moved && settled) return false;
    eye.setFromMatrixPosition(camera.matrixWorld);
    // Keep 20 cm precision for camera-inside-crown on active nearby trees, while relaxing the
    // full LOD grid scan step so panning over dense forests doesn't rescan every frame.
    const lodStep = () => (modelReach === 0 && closestTreeDist < 25 ? 0.2 : Math.min(Math.max(closestTreeDist * 0.06, 3), 25));
    const posMoved = stale || eye.distanceToSquared(lastEye) > Math.min(slack, lodStep()) ** 2;
    const insideMoved = !posMoved && closestTreeDist < 30 && eye.distanceToSquared(lastInsideEye) > 0.04;
    stale = false;
    seen.copy(projection);
    frustum.setFromProjectionMatrix(projection);
    const now = performance.now();
    if (insideMoved) {
      lastInsideEye.copy(eye);
      const ex = eye.x, ey = eye.y, ez = eye.z;
      for (let a = 0; a < active.length; a++) {
        const i = active[a];
        const dx = worldCentre[3 * i] - ex, dy = worldCentre[3 * i + 1] - ey, dz = worldCentre[3 * i + 2] - ez;
        insideOf[i] = dx * dx + dy * dy + dz * dz < 2500 && isInsideTree(i, ex, ey, ez) ? 1 : 0;
      }
    }
    if (posMoved) {
      lastEye.copy(eye);
      lastInsideEye.copy(eye);
      slack = lodStep();
      // Close 2 km files split into 500 m sub-chunks (for frustum culling, front-to-back Early-Z
      // order and keeping gl_FragDepth 'near' tight); distant files stay 1 merged 'far' draw.
      let minChunkD = Infinity, preSplit = false;
      const heightsAt = (px) => from * THIN_PX / THIN_CROWN / px;   // tree heights from which every tree is so few pixels high
      const singleFrom = heightsAt(SINGLE_TO), flatFrom = heightsAt(TENT_TO);
      const indexAt = (away, highest) => (away > flatFrom * Math.min(highest, DEPTH_TALL) ? flatIndex : quad.index);
      for (let c = 0; c < chunks.length; c++) {
        const chunk = chunks[c];
        const d = Math.max(chunk.box.distanceToPoint(eye), 1);
        if (d < minChunkD) minChunkD = d;
        const splitDist = Math.max(SPLIT_REACH, modelReach * chunk.maxHeight + slack);
        const shown = chunk.stage.start !== null;
        if (d <= splitDist) {
          stepSplit(chunk);
          chunk.split = true;
          for (const tr of chunk.tiers) tr.mesh.visible = false;
          for (let s = 0; s < chunk.subs.length; s++) {
            const sub = chunk.subs[s];
            const sd = Math.max(sub.box.distanceToPoint(eye), 1);
            const mode = sd <= sub.depthAlone ? 0 : sd <= Math.max(singleFrom * Math.max(sub.maxHeight, DEPTH_TALL), modelReach * sub.maxHeight + slack) ? 1 : 2;
            sub.mesh.material = chunk.materials[mode];
            sub.mesh.geometry.index = mode === 2 ? flatIndex : indexAt(sd, sub.maxHeight);
            // Front-to-back in 200 m bands after ground/buildings/3D models so Early-Z culls occluded canopy
            sub.mesh.renderOrder = 0.1 + 0.01 * Math.min(Math.floor(sd / 200), 20);
            sub.mesh.visible = shown;
          }
        } else {
          if (chunk.split) {
            chunk.split = false;
            for (const sub of chunk.subs) sub.mesh.visible = false;
          }
          if (!preSplit && !chunk.subs && (chunk.splitting || d <= splitDist + 650)) {
            stepSplit(chunk, 3);
            preSplit = true;
          }
          for (const tr of chunk.tiers) {
            const td = Math.max(tr.box.distanceToPoint(eye), 1);
            const farMode = td > singleFrom * Math.max(tr.maxHeight, DEPTH_TALL);
            tr.mesh.material = chunk.materials[farMode ? 2 : 1];
            tr.mesh.geometry.index = farMode ? flatIndex : indexAt(td, tr.maxHeight);
            const { none } = thinning(td / from);
            tr.mesh.renderOrder = 0.4 + 0.05 * Math.min(Math.floor(td / 1500), 7);
            const count = none >= 1 ? tr.n : tr.bandEnd[Math.min(RANK_BANDS - 1, Math.floor(Math.sqrt(none) * RANK_BANDS))];
            tr.mesh.geometry.instanceCount = count;
            if (shown) tr.mesh.visible = count > 0;
          }
        }
      }
      evictSplits();
      nearBuf.length = 0;
      markGen++;
      trisAt.fill(0);
      const step = modelReach / BINS;
      const invStep = step > 0 ? 1 / step : 0;
      const ex = eye.x, ey = eye.y, ez = eye.z;
      let minTreeD2 = Infinity;
      let capBin = BINS, capQ = modelReach;
      const tightenCap = () => {
        let s = 0, b = 0;
        for (; b < capBin && (s += trisAt[b]) <= BUDGET; b++);
        if (b < capBin) {
          capBin = b;
          capQ = Math.min(modelReach, Math.max((b + 1) * step, far));   // not nearer than they reach now
        }
      };
      // Visit reachable grids nearest-first in expanding Chebyshev rings so dense forests saturate
      // BUDGET immediately and prune outer rings (10-15x fewer trees scanned).
      orderedGrids.length = 0;
      if (buckets.length) {
        for (let g = 0; g < grids.length; g++) {
          const grid = grids[g];
          const maxReach = Math.max(modelReach * grid.maxHeight + slack, 50);
          const gd = grid.box.distanceToPoint(eye);
          if (gd <= maxReach) orderedGrids.push({ grid, gd });
        }
        orderedGrids.sort((a, b) => a.gd - b.gd);
      }
      for (let og = 0; og < orderedGrids.length; og++) {
        const { grid, gd } = orderedGrids[og];
        const maxReach = Math.max(capQ * grid.maxHeight + slack, 50);
        if (gd > maxReach || ey - grid.maxTopY > maxReach) continue;
        const [x0, z0] = grid.min, w = grid.w, hGrid = grid.h;
        const cc = Math.max(0, Math.min(w - 1, Math.floor((ex - x0) / CELL)));
        const cr = Math.max(0, Math.min(hGrid - 1, Math.floor((ez - z0) / CELL)));
        const maxRing = Math.max(cc, w - 1 - cc, cr, hGrid - 1 - cr);
        const visitCell = (c, r) => {
          const cell = r * w + c;
          const start = grid.start[cell], end = grid.start[cell + 1];
          if (start === end) return;
          const cellReach = Math.max(capQ * grid.tallest[cell] + slack, 50);
          const cxMin = x0 + c * CELL, czMin = z0 + r * CELL;
          const cdx = ex < cxMin ? cxMin - ex : ex > cxMin + CELL ? ex - (cxMin + CELL) : 0;
          const cdz = ez < czMin ? czMin - ez : ez > czMin + CELL ? ez - (czMin + CELL) : 0;
          const cdy = ey > grid.maxTopY ? ey - grid.maxTopY : 0;
          const cellMinD2 = cdx * cdx + cdy * cdy + cdz * cdz;
          if (cellMinD2 > cellReach * cellReach) return;
          const a = 3 * grid.ids[start];
          const adx = worldCentre[a] - ex, ady = worldCentre[a + 1] - ey, adz = worldCentre[a + 2] - ez;
          const limit = grid.radius[cell] + cellReach;
          if (adx * adx + ady * ady + adz * adz > limit * limit) return;
          // Trees inside each cell are sorted by height descending: stop as soon as no shorter tree can reach.
          const cellMinD = cellMinD2 > 2500 ? Math.max(Math.sqrt(cellMinD2) - 4, 0) : 0;
          const minH = cellMinD > slack && capQ > 0 ? (cellMinD - slack) / capQ : 0;
          for (let s = start; s < end; s++) {
            const i = grid.ids[s], h = size[3 * i + 1];
            if (h < minH) break;
            const dx = worldCentre[3 * i] - ex, dy = worldCentre[3 * i + 1] - ey, dz = worldCentre[3 * i + 2] - ez;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < minTreeD2) minTreeD2 = d2;
            const maxD = capQ * h + slack;
            if (d2 >= maxD * maxD && d2 >= 2500) continue;
            const q = Math.sqrt(d2) / h;
            if (q < modelReach) {
              const bin = Math.min(BINS - 1, Math.floor(q * invStep));
              trisAt[bin] += triangles[kindOf[i]];
            }
            insideOf[i] = isInsideTree(i, ex, ey, ez) ? 1 : 0;
            markOf[i] = markGen;
            nearBuf.push(i);
          }
        };
        for (let ring = 0; ring <= maxRing; ring++) {
          if (ring > 1) {
            const ringReach = Math.max(capQ * grid.maxHeight + slack, 50);
            if ((ring - 1) * CELL > ringReach) break;
          }
          if (ring === 0) {
            visitCell(cc, cr);
          } else {
            const c0 = Math.max(0, cc - ring), c1 = Math.min(w - 1, cc + ring);
            const r0 = Math.max(0, cr - ring), r1 = Math.min(hGrid - 1, cr + ring);
            if (cr - ring >= 0) for (let c = c0; c <= c1; c++) visitCell(c, cr - ring);
            if (cr + ring < hGrid) for (let c = c0; c <= c1; c++) visitCell(c, cr + ring);
            const rStart = Math.max(0, cr - ring + 1), rEnd = Math.min(hGrid - 1, cr + ring - 1);
            if (cc - ring >= 0) for (let r = rStart; r <= rEnd; r++) visitCell(cc - ring, r);
            if (cc + ring < w) for (let r = rStart; r <= rEnd; r++) visitCell(cc + ring, r);
          }
          tightenCap();
        }
      }
      // as far as the budget goes, within a bin too, so that it changes smoothly
      let sum = 0, b = 0;
      for (; b < BINS && sum + trisAt[b] <= BUDGET; b++) sum += trisAt[b];
      farGoal = !buckets.length ? 0 : b < BINS ? (b + (BUDGET - sum) / trisAt[b]) * step : modelReach;
      for (const i of active) {
        if (markOf[i] === markGen) continue;
        insideOf[i] = 0;
        setFar(i, 0);
      }
      closestTreeDist = minTreeD2 < Infinity ? Math.sqrt(minTreeD2) : Math.max(minChunkD, 30);
      const tmp = active; active = nearBuf; nearBuf = tmp;
    }
    // the reach follows the budget over some frames; after a rest from now on
    const dt = settled ? 0 : now - lastFill;
    far = snap || Math.abs(far - farGoal) < 0.005 ? farGoal : far + (farGoal - far) * (1 - Math.exp(-dt / FAR_EASE_MS));
    snap = false;
    lastFill = now;
    for (const b of buckets) { b.n = 0; b.posDirty = false; b.fadeDirty = false; b.box.makeEmpty(); }
    for (let a = 0; a < active.length; a++) {
      const i = active[a];
      if (insideOf[i]) {
        setFar(i, 1);
        continue;
      }
      const dx = worldCentre[3 * i] - eye.x, dy = worldCentre[3 * i + 1] - eye.y, dz = worldCentre[3 * i + 2] - eye.z;
      const y = modelShare(Math.sqrt(dx * dx + dy * dy + dz * dz) / size[3 * i + 1], far);
      setFar(i, y);
      if (y <= 0) continue;
      sphere.center.set(worldCentre[3 * i], worldCentre[3 * i + 1], worldCentre[3 * i + 2]);
      sphere.radius = boundRadius[i];
      if (!frustum.intersectsSphere(sphere)) continue;
      push(buckets[kindOf[i]], i, y);
    }
    queueFadeUploads();
    const uploadAttr = (a, count) => {
      a.clearUpdateRanges();
      a.addUpdateRange(0, count * a.itemSize);
      a.needsUpdate = true;
    };
    for (const b of buckets) {
      const vis = b.n > 0;
      const grew = b.n > b.prevN;
      b.prevN = b.n;
      if (vis) b.box.getBoundingSphere(b.sphere);
      for (const m of b.meshes) {
        m.visible = vis;
        m.geometry.instanceCount = b.n;
      }
      if (!vis) continue;
      if (b.posDirty || grew) {
        uploadAttr(b.attributes.treeFoot, b.n);
        uploadAttr(b.attributes.treeSize, b.n);
      }
      if (b.fadeDirty || b.posDirty || grew) {
        uploadAttr(b.attributes.treeFade, b.n);
      }
    }
    return far !== farGoal;
  }
  function push(b, i, y) {
    if (b.n === b.capacity) grow(b);
    const { treeFoot, treeSize, treeFade } = b.attributes;
    if (b.prevIds[b.n] !== i) {
      b.posDirty = true;
      b.prevIds[b.n] = i;
      const dst = 3 * b.n, src = 3 * i;
      treeFoot.array[dst] = foot[src]; treeFoot.array[dst + 1] = foot[src + 1]; treeFoot.array[dst + 2] = foot[src + 2];
      treeSize.array[dst] = size[src]; treeSize.array[dst + 1] = size[src + 1]; treeSize.array[dst + 2] = size[src + 2];
    }
    if (treeFade.array[b.n] !== y) {
      b.fadeDirty = true;
      treeFade.array[b.n] = y;
    }
    const r = boundRadius[i], cx = worldCentre[3 * i], cy = worldCentre[3 * i + 1], cz = worldCentre[3 * i + 2];
    b.box.expandByPoint(pt.set(cx - r, cy - r, cz - r));
    b.box.expandByPoint(pt.set(cx + r, cy + r, cz + r));
    b.n++;
  }
  // twice the room: new attributes for the bucket's meshes, as a buffer's size is fixed once drawn
  function grow(b) {
    b.capacity *= 2;
    const prevIds = new Int32Array(b.capacity).fill(-1);
    prevIds.set(b.prevIds);
    b.prevIds = prevIds;
    b.posDirty = b.fadeDirty = true;
    for (const [name, a] of Object.entries(b.attributes)) {
      const bigger = new THREE.InstancedBufferAttribute(new Float32Array(a.itemSize * b.capacity), a.itemSize).setUsage(THREE.DynamicDrawUsage);
      bigger.array.set(a.array);
      b.attributes[name] = bigger;
      for (const m of b.meshes) m.geometry.setAttribute(name, bigger);
    }
  }

  // the ground round a place, by the feet of the trees about it, the nearer counting more, so that it changes evenly
  function groundAt(x, z) {
    let sum = 0, weights = 0;
    for (const { min, w, h, start, ids } of grids) {
      const from = (at, low) => Math.max(0, Math.floor((at - GROUND_REACH - low) / CELL));
      const to = (at, low, n) => Math.min(n - 1, Math.floor((at + GROUND_REACH - low) / CELL));
      for (let r = from(z, min[1]); r <= to(z, min[1], h); r++) for (let c = from(x, min[0]); c <= to(x, min[0], w); c++) {
        const cell = r * w + c;
        if (start[cell] === start[cell + 1]) continue;
        const dx = min[0] + (c + 0.5) * CELL - x, dz = min[1] + (r + 0.5) * CELL - z;
        const weight = Math.max(0, 1 - (dx * dx + dz * dz) / GROUND_REACH ** 2) ** 2;
        sum += weight * foot[3 * ids[start[cell]] + 1];
        weights += weight;
      }
    }
    if (weights) groundNow = sum / weights;
    return groundNow;
  }

  return {
    group,
    // what tree-shadows.js draws, all trees whatever the view leaves out: each revealed chunk with its
    // 2 km tiers and lazy 500 m sub-chunks, cached until stages, chunks or atlas change; null before stage 0 shows
    get casters() {
      if (stages[0].start === null) return null;
      if (!castersCache) {
        castersCache = {
          chunks: chunks.filter(({ stage }) => stage.start !== null),
          kinds: shadowKinds,
          atlas,
          chunkVersion: castersVersion,
          atlasVersion,
          groundAt,
        };
      }
      return castersCache;
    },
    // all the trees in, though not yet their full pictures
    loaded: loading,
    // the full pictures still to come, or the trees to dissolve in or the 3D models to reach as far as they may
    get loading() { return stages[0].start !== null && !(complete && !stale && far === farGoal && stages.every(({ reveal }) => reveal.value >= 1)); },
    // before a frame is drawn: the models near the camera; true while trees dissolve into the
    // view or the models' reach changes, so that the frames keep coming
    update(camera) {
      retire();
      const upload = uploads.shift();
      upload?.();
      if (stages[0].start === null) return false;
      let busy = fill(camera) || Boolean(upload);
      for (const { reveal, start } of stages) {
        if (start === null || reveal.value >= 1) continue;
        reveal.value = Math.min(1, (performance.now() - start) / REVEAL_MS);
        busy = true;
      }
      return busy;
    },
    // whether distant trees are drawn with less, as usual, or as those nearer (tools/zoom-changes.mjs compares the two)
    setReduced(reduced) {
      reach = reduced ? 1 : 1e6;
      invalidate?.();
    },
    // how far the 3D models reach, in tree heights, at once (for comparing the levels)
    setModelReach(far) {
      modelReach = far;
      stale = snap = true;
      invalidate?.();
    },
  };
}
