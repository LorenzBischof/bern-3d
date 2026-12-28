// The trees of the city's tree register (source/swisstrees.py) and those the scan found in the
// forests and gardens (source/swissforest.py), drawn with the models grown by
// source/tree_models.mjs: each tree within `far` times its height of the camera as a lean 3D model
// and beyond as an octahedral impostor (Ryan Brucks' method: endpoint-inclusive odd hemi-octahedral
// grid with exact horizon & zenith frames, 3-frame triangulated barycentric blending, per-frame
// virtual-plane projection, 1-tap depth parallax and each leaf's own depth). A tree crossing the threshold dissolves into
// its new level over FADE_MS with a complementary screen-space dither and HYSTERESIS.
//
// The impostors are drawn by square of CHUNK_KM and kind, culled by their bounding sphere, and fold
// away where a 3D model stands in full; the 3D models are given to the GPU only for the trees near
// the camera and in view, looked for in a grid of CELL m. Where trees stand dense (a forest) the 3D
// models reach less far, keeping to about BUDGET triangles all round the camera (so turning never
// changes levels). Far off, a square's impostors are thinned out (Cook et al., "Stochastic
// simplification of aggregate detail", 2007): beyond THIN_FROM m a tree is drawn while its rank in
// its square (trees come shuffled in trees.bin) is below (THIN_FROM / distance)², dissolving over
// THIN_BAND of that, and kept trees widen to preserve overhead cover up to THIN_WIDEST times.
import * as THREE from 'three';
import { warmMaterials, loadBinary, jsonHeader, plainPicture, DITHER } from './layer.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

export const MODEL_REACH = 12;    // tree heights within which a tree is drawn as a 3D model
const FADE_MS = 250;       // how long a tree takes to dissolve between impostor and 3D model
const HYSTERESIS = 0.1;    // a tree returns to an impostor only this share past the threshold
const CELL = 64;           // m, the grid the trees near the camera are looked for in
const REVEAL_MS = 400;
const BARK = '#857b69';    // the barks' mean colour, where a picture is missing
const PICTURES_WAIT = 60000;   // ms
// the triangles the 3D models round the camera may have, and up to HYSTERESIS further out (all
// round, not only in view, so turning never changes trees' levels)
const BUDGET = 3000000;
const BINS = 96;           // steps of distance (in tree heights) in which the budget is shared
const THIN_FROM = 1500, THIN_BAND = 0.10, THIN_WIDEST = 2.0;
const SINGLE_FRAME_DIST = 60;  // tree heights: beyond this (some 27 px of a phone's screen, 14 of the page) an impostor shows one view
const CHUNK_KM = 2;        // impostor chunk size in km (groups 2x2 km squares per kind)
// the impostors' views, as tree_models.mjs made them (models.bin says, and is checked)
const FRAMES = 9, FRAME = 160;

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
// turn about its trunk), and `treeFade` (0 = impostor, 1 = 3D model; `treeFar` on the impostor).
const INSTANCE = /* glsl */`
  attribute vec3 treeFoot;
  attribute vec3 treeSize;
  vec3 treeTurn(vec3 p) { float c = cos(treeSize.z), s = sin(treeSize.z); return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); }`;

function common(shader, { reveal, extend, shade }) {
  Object.assign(shader.uniforms, { treeReveal: reveal });
  shade(shader);
  shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
    ${INSTANCE}`);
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
    common(shader, context);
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
    // the leaves' normals point out of the crown (EZ-Tree's rounded normals), on both sides
    if (leaves) shader.fragmentShader = shader.fragmentShader
      .replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''))
      .replace('#include <map_fragment>', `
        vec4 sampledDiffuseColor = texture2D(map, vMapUv);
        diffuseColor *= vec4(treeColourOf(sampledDiffuseColor), sampledDiffuseColor.a);`)
      .replace('#include <alphatest_fragment>', 'diffuseColor.a = treeMipAlpha(diffuseColor.a, map, vMapUv);\n#include <alphatest_fragment>');
  };
  return material;
}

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
// `far` is the same for a square whose trees are all beyond SINGLE_FRAME_DIST: only the one view, and no depth of
// its own for each pixel. It would be the quad's there, but writing it keeps the GPU from leaving out what is hidden
// before it is shaded.
function impostorMaterial({ centre, radius, halfExt = [1, 1], shade = 1 }, colour, normals, depth, context, far = false) {
  const material = new THREE.MeshLambertMaterial({ alphaTest: 0.5 });
  material.customProgramCacheKey = () => `tree-impostor${far ? '-far' : ''}`;
  const LAST = FRAMES - 1;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      treeColour: { value: colour }, treeNormals: { value: normals }, treeDepth: { value: depth },
      treeCentre: { value: new THREE.Vector3(...centre) }, treeRadius: { value: radius },
      treeHalfExt: { value: new THREE.Vector2(...halfExt) }, treeShade: { value: shade },
    });
    common(shader, context);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float treeFar;
        attribute float treeRank;
        uniform vec3 treeCentre;
        uniform float treeRadius;
        uniform vec2 treeHalfExt;
        flat varying vec4 vTreeF01;    // frame 0 (xy) and frame 1 (zw) indices
        flat varying vec4 vTreeF2T;    // frame 2 (xy) and treeTurn cos/sin (zw)
        varying float vTreeQd;         // the quad's own depth along d, in crown radii
        flat varying vec3 vTreeZ;      // the projection's z terms and the crown radius in metres
        flat varying vec4 vTreeWF;     // barycentric weights (xyz) and fade/thin tag (w: >0 treeFar, <0 -treeThin, 0 steady)
        varying vec4 vTreeP0;          // frame 0: baseUv (xy) and parallax step (zw)
        varying vec4 vTreeP1;          // frame 1: baseUv (xy) and parallax step (zw)
        varying vec4 vTreeP2;          // frame 2: baseUv (xy) and parallax step (zw)
        const float LAST = ${LAST.toFixed(1)};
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
        }`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
      .replace('#include <begin_vertex>', `
        vec3 centreBase = treeFoot + treeTurn(treeCentre * treeSize.xyx);
        float baseDist = length(cameraPosition - centreBase);
        // far off, thinned out: kept trees widen to preserve overhead cover
        float keep = min(1.0, pow(${THIN_FROM.toFixed(1)} / max(baseDist, 1.0), 2.0));
        float thin = keep >= 1.0 ? 1.0 : clamp((keep - treeRank) / (${THIN_BAND.toFixed(2)} * keep), 0.0, 1.0);
        float widen = min(inversesqrt(keep), ${THIN_WIDEST.toFixed(1)});
        vec3 scale = treeSize.xyx * vec3(widen, 1.0, widen);
        vec3 centre = treeFoot + treeTurn(treeCentre * scale), transformed = centre;
        // where the 3D model stands in full, or the tree is thinned out, the quad stays folded away
        if (treeFar < 1.0 && thin > 0.0) {
        float co = cos(treeSize.z), si = sin(treeSize.z);
        vec3 c = cameraPosition - centre;
        // camera vector in unscaled, unrotated model space
        vec3 dRaw = vec3(co * c.x - si * c.z, c.y, si * c.x + co * c.z) / scale;
        float camDist = length(dRaw);
        vec3 d = dRaw / max(camDist, 1e-4);
        d.y = max(d.y, 0.0);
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
        // Beyond SINGLE_FRAME_DIST tree heights, use the single nearest frame
        // (1 texture fetch where it is empty and 2 where solid, in place of 9)
        if (${far ? 'true' : `baseDist > ${SINGLE_FRAME_DIST.toFixed(1)} * treeSize.y`}) {
          if (w.y >= w.x && w.y >= w.z) f0 = f1;
          else if (w.z >= w.x && w.z >= w.y) f0 = f2;
          w = vec3(1.0, 0.0, 0.0);
        }
        vTreeF01 = vec4(f0, f1);
        vTreeF2T = vec4(f2, co, si);
        // treeFar (>0, near camera) and thin (<1, >THIN_FROM) never overlap: pack into one scalar
        float fadeTag = treeFar > 0.0 ? treeFar : (thin < 1.0 ? -max(thin, 1e-4) : 0.0);
        vTreeWF = vec4(w, fadeTag);
        // billboard plane perpendicular to d; tight cylindrical half-extents cut empty-sky
        // overdraw by 30-85%, while virtual-plane projection keeps every frame roll-invariant
        vec3 right = abs(d.y) > 0.999 ? vec3(1.0, 0.0, 0.0) : normalize(cross(vec3(0.0, 1.0, 0.0), d));
        vec3 up = cross(d, right);
        float halfW = treeHalfExt.x;
        float halfH = min(1.0, treeHalfExt.x * d.y + treeHalfExt.y * sqrt(max(0.0, 1.0 - d.y * d.y)));
        // Convex 4-triangle tent: centre vertex sits forward toward the camera (+0.65*min(halfW, halfH)
        // along d); each pixel's depth then comes from the leaf it shows (gl_FragDepth below)
        vec3 q = right * (position.x * halfW) + up * (position.y * halfH) + d * (position.z * min(halfW, halfH) * 0.65);
        // perspective view ray at this quad corner (falls back smoothly to d at infinity)
        vec3 vRay = normalize(d * max(camDist, 2.0 * treeRadius) - q * treeRadius);
        vTreeP0 = treeFrameProj(f0, q, vRay);
        vTreeP1 = w.y > 0.005 ? treeFrameProj(f1, q, vRay) : vec4(0.0);
        vTreeP2 = w.z > 0.005 ? treeFrameProj(f2, q, vRay) : vec4(0.0);
        vec3 local = treeCentre + q * treeRadius;
        transformed = treeFoot + treeTurn(local * scale);
        vTreeQd = dot(q, d);
        vTreeZ = vec3(projectionMatrix[2][2], projectionMatrix[3][2], treeRadius * scale.x);
        }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D treeColour, treeNormals, treeDepth;
        uniform float treeShade;
        flat varying vec4 vTreeF01;
        flat varying vec4 vTreeF2T;
        flat varying vec4 vTreeWF;
        varying float vTreeQd;
        flat varying vec3 vTreeZ;
        varying vec4 vTreeP0;
        varying vec4 vTreeP1;
        varying vec4 vTreeP2;
        const float FRAMES = ${FRAMES.toFixed(1)};
        const float INV_FRAMES = ${(1 / FRAMES).toFixed(7)};
        const float INV_FRAME = ${(1 / FRAME).toFixed(7)};
        vec2 treeAtlasPad(vec2 frame, vec2 q, float pad) {
          vec2 cq = clamp(q, pad, 1.0 - pad);
          return vec2((frame.x + cq.x) * INV_FRAMES, 1.0 - (frame.y + 1.0 - cq.y) * INV_FRAMES);
        }
        vec4 treeSampleColour(vec2 frame, vec2 q, float lod, float pad) {
          if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) return vec4(0.0);
          return textureLod(treeColour, treeAtlasPad(frame, q, pad), lod);
        }
        vec3 treeTurnNormal(vec3 n) { return vec3(vTreeF2T.z * n.x + vTreeF2T.w * n.z, n.y, -vTreeF2T.w * n.x + vTreeF2T.z * n.z); }
        vec3 treeSampleNormal(vec2 frame, vec2 q, float lod, float pad) {
          return textureLod(treeNormals, treeAtlasPad(frame, q, pad), lod).rgb * 2.0 - 1.0;
        }`)
      .replace('void main() {', `void main() {
        if (treeReveal < 1.0 || vTreeWF.w != 0.0) {
          float cut = cityDither();
          if (cut >= treeReveal) discard;
          if (vTreeWF.w > 0.0 && cut < vTreeWF.w) discard;
          if (vTreeWF.w < 0.0 && cut >= -vTreeWF.w) discard;
        }
        // Smooth LOD from un-displaced UV (eliminates parallax derivative blur) and cap at mip 4
        // (1440 / 16 = 90 = 9 x 10 px/tile, exact integer tile boundaries, zero cross-tile bleed).
        vec2 texel0 = vTreeP0.xy * ${FRAME.toFixed(1)};
        vec2 ddx0 = dFdx(texel0), ddy0 = dFdy(texel0);
        float rawLod = 0.5 * log2(max(max(dot(ddx0, ddx0), dot(ddy0, ddy0)), 1e-4));
        float mipLod = clamp(rawLod - 0.5, 0.0, 4.0);
        float pad = 0.5 * exp2(ceil(mipLod)) * INV_FRAME;
        float mipGain = 1.0 + mipLod * 0.25;
        vec4 treeAlbedo;
        float treeAlpha;
        vec3 treeNormal;
        float leafD;
        ${far ? '' : 'if (vTreeWF.y <= 0.005 && vTreeWF.z <= 0.005) '}{
          // Distant 1-frame fast path: colour first so empty pixels discard in 1 texture fetch
          treeAlbedo = treeSampleColour(vTreeF01.xy, vTreeP0.xy, mipLod, pad);
          treeAlpha = treeAlbedo.a * mipGain;
          if (treeAlpha < 0.5) discard;
          float nLod = min(mipLod, 3.0);
          float padN = 0.5 * exp2(ceil(nLod)) * INV_FRAME;
          treeNormal = treeSampleNormal(vTreeF01.xy, vTreeP0.xy, nLod, padN);
          leafD = vTreeQd;
        }${far ? '' : ` else {
          // Mid-range 3-frame barycentric blend with 1-tap depth parallax: each view's depth moves
          // the point its colour is read at (its normal, read there too, streaked close up)
          float nLod = min(mipLod, 3.0);
          float padN = 0.5 * exp2(ceil(nLod)) * INV_FRAME;
          float d0 = textureLod(treeDepth, treeAtlasPad(vTreeF01.xy, vTreeP0.xy, padN), nLod).r;
          vec2 q0 = vTreeP0.xy + (d0 * 2.0 - 1.0) * vTreeP0.zw;
          vec4 c0 = treeSampleColour(vTreeF01.xy, q0, mipLod, pad);
          float w0 = vTreeWF.x;
          treeAlbedo = w0 * c0;
          leafD = w0 * c0.a * (d0 * 2.0 - 1.0);
          treeNormal = (w0 * c0.a) * treeSampleNormal(vTreeF01.xy, vTreeP0.xy, nLod, padN);
          if (vTreeWF.y > 0.005) {
            float d1 = textureLod(treeDepth, treeAtlasPad(vTreeF01.zw, vTreeP1.xy, padN), nLod).r;
            vec2 q1 = vTreeP1.xy + (d1 * 2.0 - 1.0) * vTreeP1.zw;
            vec4 c1 = treeSampleColour(vTreeF01.zw, q1, mipLod, pad);
            treeAlbedo += vTreeWF.y * c1;
            leafD += vTreeWF.y * c1.a * (d1 * 2.0 - 1.0);
            treeNormal += (vTreeWF.y * c1.a) * treeSampleNormal(vTreeF01.zw, vTreeP1.xy, nLod, padN);
          }
          if (vTreeWF.z > 0.005) {
            float d2 = textureLod(treeDepth, treeAtlasPad(vTreeF2T.xy, vTreeP2.xy, padN), nLod).r;
            vec2 q2 = vTreeP2.xy + (d2 * 2.0 - 1.0) * vTreeP2.zw;
            vec4 c2 = treeSampleColour(vTreeF2T.xy, q2, mipLod, pad);
            treeAlbedo += vTreeWF.z * c2;
            leafD += vTreeWF.z * c2.a * (d2 * 2.0 - 1.0);
            treeNormal += (vTreeWF.z * c2.a) * treeSampleNormal(vTreeF2T.xy, vTreeP2.xy, nLod, padN);
          }
          treeNormal /= max(treeAlbedo.a, 1e-4);
          leafD /= max(treeAlbedo.a, 1e-4);
          treeAlpha = treeAlbedo.a * mipGain;
          if (treeAlpha < 0.5) discard;
        }
        // the leaf's own depth instead of the quad's, so crossing crowns meet leaf by leaf
        float zQuad = -vTreeZ.y / (vTreeZ.x + gl_FragCoord.z * 2.0 - 1.0);
        float zLeaf = zQuad + (leafD - vTreeQd) * vTreeZ.z;
        gl_FragDepth = 0.5 * (vTreeZ.x * zLeaf + vTreeZ.y) / -zLeaf + 0.5;`}`)
      .replace('#include <map_fragment>', `diffuseColor *= vec4(treeColourOf(treeAlbedo) * treeShade, treeAlpha);`)
      .replace('#include <normal_fragment_begin>', `
        float faceDirection = 1.0;
        vec3 normal = (viewMatrix * vec4(treeTurnNormal(treeNormal), 0.0)).xyz;
        vec3 nonPerturbedNormal = normal;`);
  };
  return material;
}

// a file of tree_models.mjs or build.mjs: a uint32 length, a JSON head, then the data
async function load(url) {
  return jsonHeader(await loadBinary(url));
}

// models.bin (tree_models.mjs): each array compressed by meshopt
async function loadModels(url) {
  const { head, buffer, at } = await load(url);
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
    const { array } = kind.model.leaves.attributes.position.data;
    let lowest = Infinity;
    for (let j = 1; j < array.length; j += 4) lowest = Math.min(lowest, array[j]);
    kind.leafMinY = Math.min(Math.max(lowest / 32767, 0.05), 0.6);
  }
  return head;
}

// how many of the sorted `rank` are below `keep`
function ranksBelow(rank, keep) {
  let lo = 0, hi = rank.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rank[mid] < keep) lo = mid + 1; else hi = mid;
  }
  return lo;
}

// trees.bin unpacked in a worker (trees-unpack.js). Started from the script's text: a worker's
// script must come from the page's own origin, and a page elsewhere may import these modules.
// Where a worker can't be had, here.
async function unpackTrees(trees, frame, kinds, script) {
  const input = { buffer: trees.buffer, at: trees.at, squares: trees.head.squares, count: trees.head.count,
    frame: [...frame.elements], cell: CELL, chunkKm: CHUNK_KM, thinWidest: THIN_WIDEST,
    kinds: kinds.map((k) => ({ centre: k.impostor.centre, radius: k.impostor.radius, halfExt: k.impostor.halfExt,
      leafMinY: k.leafMinY, modelRadius: k.modelRadius })) };
  let worker = null;
  try {
    const text = await script;
    if (!text) throw new Error('could not load trees-unpack.js');
    worker = new Worker(URL.createObjectURL(new Blob([text], { type: 'text/javascript' })), { type: 'module' });
  } catch (err) {
    console.warn(`no worker for the trees (${err.message}): unpacking them on the main thread`);
    return (await import('./trees-unpack.js')).unpack(input);
  }
  try {
    return await new Promise((done, fail) => {
      worker.onmessage = ({ data }) => (data.error ? fail(new Error(data.error)) : done(data.out));
      worker.onerror = (e) => fail(new Error(e.message || 'the trees\' worker failed'));
      worker.postMessage(input, [input.buffer]);
    });
  } finally {
    worker.terminate();
  }
}

// `url`: trees.bin (build/trees.mjs), `modelsUrl`: the folder of the models (tree_models.mjs), `query`
// added to each file's address (the way past an old copy in the browser's cache).
// Start low-priority data requests after the first tiles. Pictures and drawing wait for showAfter.
export function createTrees({ url, modelsUrl, query = '', frame, renderer, extend, shade, invalidate, after, showAfter }) {
  const group = new THREE.Group();
  group.name = 'trees';
  group.matrixAutoUpdate = false;
  const reveal = { value: 0 };
  // The trees show once their pictures are in and on the GPU, as without them they would be missing
  // or black, or after PICTURES_WAIT without those still to come. Where one is missing for good, a
  // bark is drawn in a plain colour and a kind without its leaves or impostors is left out.
  let built = false, picturesIn = false, revealStart = null;
  const pictures = [], uploads = [];
  // The leaves' and the impostors' colour pictures are taken premultiplied so smaller mip levels
  // don't blend in black; the impostors' normals (xyz in RGB) and depths (grey, one channel on the
  // GPU) are opaque and spread past each view's edge.
  const texture = (name, kind, { onLoad, onMissing }) => {
    const t = new THREE.Texture();
    const picture = async () => {
      const file = URL.createObjectURL(new Blob([await loadBinary(new URL(name + query, modelsUrl).href)]));
      const image = () => new THREE.ImageLoader().loadAsync(file);
      try {
        // Decode the large atlases off the render path. For ImageBitmap the
        // decoder, rather than WebGL, must flip and premultiply the pixels.
        return await (name.startsWith('impostor-') && typeof createImageBitmap === 'function'
          ? new THREE.ImageBitmapLoader().setOptions({
            imageOrientation: 'flipY', premultiplyAlpha: kind === 'multiplied' ? 'premultiply' : 'none',
          }).loadAsync(file).catch(image)
          : image());
      } finally { URL.revokeObjectURL(file); }
    };
    pictures.push(picture().catch((e) => {
      console.warn(`no picture ${name} of the trees: ${e.message ?? 'not an image'}`);
      return onMissing();
    }).then((image) => {
      if (!image) return;
      t.image = image;
      t.needsUpdate = true;
      onLoad?.();
      if (revealStart === null) uploads.push(t);
      invalidate?.();
    }));
    t.colorSpace = kind === 'colour' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (kind === 'grey') t.format = THREE.RedFormat;
    t.premultiplyAlpha = kind === 'multiplied';
    t.anisotropy = kind === 'raw' || kind === 'grey' ? 1 : 4;
    return t;
  };
  let modelReach = MODEL_REACH;
  const context = { reveal, extend, shade };

  const blank = new THREE.Texture();
  const retire = warmMaterials(group, [
    modelMaterial({ map: blank }, false, context),
    modelMaterial({ map: blank, alphaTest: 0.5, side: THREE.DoubleSide }, true, context),
    impostorMaterial({ centre: [0, 0.5, 0], radius: 1 }, blank, blank, blank, context),
    impostorMaterial({ centre: [0, 0.5, 0], radius: 1 }, blank, blank, blank, context, true),
  ]);

  // per kind, the meshes of bark and leaves that share their trees, and their triangle count
  const buckets = [];
  let triangles, count = 0, foot, size, worldCentre, boundRadius, outerRadius, crownBaseY, kindOf, grid, gridMin, gridW, gridH, maxHeight = 0, maxTopY = -Infinity;
  // each tree's level (0 = 3D model, 1 = impostor), fade state, inside-camera flag, and its impostor chunk & index
  let levelOf, fromOf, sinceOf, insideOf, chunkOf, impostorOf, markOf, markGen = 0;
  // the impostors by CHUNK_KM square and kind: mesh, treeFar attribute, tree count, bounding sphere
  const chunks = [];
  const dirtyChunks = [];

  const loading = Promise.resolve(after).then(async () => {
    // Start the worker script with the data, so it costs no extra round trip afterwards.
    const script = fetch(new URL('./trees-unpack.js', import.meta.url))
      .then((r) => r.ok ? r.text() : null).catch(() => null);
    const [trees, models] = await Promise.all([load(url + query), loadModels(new URL('models.bin' + query, modelsUrl).href)]);
    // trees.bin (build/trees.mjs): by square, 12 bytes a tree: uint16 east and north in dm from the
    // square's corner, the ground in cm above its base, the height in cm; uint8 crown's radius in
    // dm, kind, variant (here only its turn), register
    if (trees.head.version !== 2) throw new Error(`${url}: trees.bin of version ${trees.head.version}, not 2`);
    count = trees.head.count;
    const kinds = trees.head.kinds.map((name) => models.kinds.find((k) => k.name === name)
      ?? (() => { throw new Error(`no model of the trees of kind ${name}`); })());
    triangles = kinds.map((kind) => kind.triangles);
    // Unpack in parallel with the preview. Its tiles get priority over the pictures.
    const materialsOf = new Map(kinds.map((kind) => [kind, []])), leftOut = new Set();
    const leaveOut = (kind) => {
      leftOut.add(kind);
      for (const m of materialsOf.get(kind)) m.visible = false;
    };
    const atlases = () => kinds.map((kind) => {
      const atlas = (what, type) => texture(`impostor-${kind.name}-${what}.webp`, type, { onMissing: () => leaveOut(kind) });
      const pictures = [atlas('colour', 'multiplied'), atlas('normal', 'raw'), atlas('depth', 'grey')];
      return [false, true].map((far) => impostorMaterial(kind.impostor, ...pictures, context, far));
    });
    const [u, materials] = await Promise.all([
      unpackTrees(trees, frame, kinds, script),
      Promise.resolve(showAfter).then(atlases),
    ]);
    ({ foot, size, worldCentre, boundRadius, outerRadius, crownBaseY, kindOf, chunkOf, impostorOf,
      gridMin, gridW, gridH, maxHeight, maxTopY } = u);
    grid = { start: u.start, ids: u.ids, radius: u.radius, tallest: u.tallest, nearby: new Uint8Array(gridW * gridH) };
    levelOf = new Uint8Array(count).fill(1);
    fromOf = new Float32Array(count);
    sinceOf = new Float64Array(count).fill(-Infinity);
    insideOf = new Uint8Array(count);
    markOf = new Uint32Array(count);

    // the impostors: one 4-triangle convex tent for every tree (centre pushed forward toward the
    // camera; the depth of each pixel is the leaf's, so crossing crowns meet leaf by leaf),
    // a frustum-culled mesh per CHUNK_KM square and kind, sorted by rank; normalized Uint8 treeFar
    const quad = new THREE.BufferGeometry()
      .setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0, 0, 0, 1], 3))
      .setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3))
      .setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1, 0.5, 0.5], 2))
      .setIndex([0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]);
    for (const c of u.chunks) {
      const k = c.kind, m = c.rank.length;
      const box = new THREE.Box3(new THREE.Vector3(...c.min), new THREE.Vector3(...c.max));
      const g = new THREE.InstancedBufferGeometry();
      g.index = quad.index;
      for (const name of ['position', 'normal', 'uv']) g.setAttribute(name, quad.attributes[name]);
      g.setAttribute('treeFoot', new THREE.InstancedBufferAttribute(c.foot, 3));
      g.setAttribute('treeSize', new THREE.InstancedBufferAttribute(c.size, 3));
      g.setAttribute('treeRank', new THREE.InstancedBufferAttribute(c.rank, 1));
      const far = new THREE.InstancedBufferAttribute(new Uint8Array(m), 1, true).setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('treeFar', far);
      g.instanceCount = m;
      g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
      g.boundingBox = box;
      const mesh = new THREE.Mesh(g, materials[k][0]);
      mesh.name = `trees: ${kinds[k].name}, far`;
      mesh.userData.outside = true;
      mesh.raycast = () => {};
      mesh.visible = false;   // until the trees show
      group.add(mesh);
      let tallest = 0;
      for (let i = 1; i < c.size.length; i += 3) tallest = Math.max(tallest, c.size[i]);
      chunks.push({ mesh, far, materials: materials[k], alone: SINGLE_FRAME_DIST * tallest, rank: c.rank, n: m, sphere: g.boundingSphere, first: m, last: -1 });
    }

    // the 3D models: their trees are filled in by update()
    const barks = {}, barkClones = {}, leaves = {};
    for (const kind of kinds) {
      const barkMap = barks[kind.bark] ??= Object.assign(texture(`bark-${kind.bark}.jpg`, 'colour', {
        onLoad: () => { for (const c of barkClones[kind.bark]) c.needsUpdate = true; },
        onMissing: () => plainPicture(BARK),
      }), { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
      const bark = barkMap.clone();
      bark.repeat.set(1, kind.barkRepeat);
      bark.version = 0;   // nothing to draw until the picture is in
      (barkClones[kind.bark] ??= []).push(bark);
      const leafMap = leaves[kind.leaves] ??= texture(`leaves-${kind.leaves}.webp`, 'multiplied', {
        onMissing: () => kinds.filter((other) => other.leaves === kind.leaves).forEach(leaveOut),
      });
      const capacity = 256;
      const bucket = { capacity, n: 0, prevN: 0, dirty: false, prevIds: new Int32Array(capacity).fill(-1),
        box: new THREE.Box3(), sphere: new THREE.Sphere(), meshes: [], attributes: {
        treeFoot: new THREE.InstancedBufferAttribute(new Float32Array(3 * capacity), 3).setUsage(THREE.DynamicDrawUsage),
        treeSize: new THREE.InstancedBufferAttribute(new Float32Array(3 * capacity), 3).setUsage(THREE.DynamicDrawUsage),
        treeFade: new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.DynamicDrawUsage),
      } };
      for (const [part, material] of [
        ['bark', modelMaterial({ map: bark }, false, context)],
        ['leaves', modelMaterial({ map: leafMap, color: new THREE.Color(kind.leafTint), alphaTest: 0.5, side: THREE.DoubleSide }, true, context)],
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
        mesh.visible = false;
        mesh.userData.outside = true;
        mesh.raycast = () => {};
        bucket.meshes.push(mesh);
        materialsOf.get(kind).push(material);
        group.add(mesh);
      }
      buckets.push(bucket);
    }
    kinds.forEach((kind, k) => materialsOf.get(kind).push(...materials[k]));
    leftOut.forEach(leaveOut);
    built = true;
    Promise.race([Promise.all(pictures), new Promise((done) => setTimeout(done, PICTURES_WAIT))]).then(() => {
      picturesIn = true;
      invalidate?.();
    });
    invalidate?.();
  });

  let stale = true, snap = true, fading = false, active = [], nearBuf = [];
  const eye = new THREE.Vector3(), lastEye = new THREE.Vector3(Infinity, Infinity, Infinity);
  const frustum = new THREE.Frustum(), projection = new THREE.Matrix4(), seen = new THREE.Matrix4(), sphere = new THREE.Sphere(), pt = new THREE.Vector3();
  const candidates = [], trisAt = new Float64Array(BINS);

  // fade in [0, 1] of tree i at `now` (0 = impostor, 1 = 3D model)
  function fadeOf(i, now) {
    const target = levelOf[i] === 0 ? 1 : 0;
    const t = Math.min((now - sinceOf[i]) / FADE_MS, 1);
    return fromOf[i] + (target - fromOf[i]) * t;
  }

  // Track the span of changed fade bytes in each impostor chunk.
  function setFar(i, y) {
    const chunk = chunks[chunkOf[i]], j = impostorOf[i];
    const bytes = chunk.far.array, value = Math.round(y * 255);
    if (bytes[j] === value) return;
    bytes[j] = value;
    if (chunk.last < 0) dirtyChunks.push(chunk);
    if (j < chunk.first) chunk.first = j;
    if (j > chunk.last) chunk.last = j;
  }

  function queueFadeUploads() {
    for (const chunk of dirtyChunks) {
      const { far } = chunk;
      // Culled chunks may still have a pending upload from an earlier frame.
      for (const { start, count } of far.updateRanges) {
        chunk.first = Math.min(chunk.first, start);
        chunk.last = Math.max(chunk.last, start + count - 1);
      }
      far.clearUpdateRanges();
      far.addUpdateRange(chunk.first, chunk.last - chunk.first + 1);
      far.needsUpdate = true;
      chunk.first = chunk.n;
      chunk.last = -1;
    }
    dirtyChunks.length = 0;
  }

  // The levels of the trees near the camera when the view has changed, and the models of those in
  // view, again on each frame while any of them dissolves. True while one does.
  function fill(camera) {
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const moved = stale || !projection.equals(seen);
    if (!moved && !fading) return false;
    eye.setFromMatrixPosition(camera.matrixWorld);
    const posMoved = stale || eye.distanceToSquared(lastEye) > 0.04;
    stale = false;
    seen.copy(projection);
    frustum.setFromProjectionMatrix(projection);
    const now = performance.now();
    if (posMoved) {
      lastEye.copy(eye);
      // far squares draw only the trees their thinning keeps
      for (let c = 0; c < chunks.length; c++) {
        const chunk = chunks[c];
        const d = Math.max(eye.distanceTo(chunk.sphere.center) - chunk.sphere.radius, 1);
        const keep = d <= THIN_FROM ? 1 : (THIN_FROM / d) ** 2;
        chunk.mesh.material = chunk.materials[d > chunk.alone ? 1 : 0];
        chunk.mesh.geometry.instanceCount = keep === 1 ? chunk.n : ranksBelow(chunk.rank, keep);
      }
      nearBuf.length = 0;
      markGen++;
      const farDist = modelReach, farHyst = farDist * (1 + HYSTERESIS);
      const reach = farHyst * maxHeight;
      candidates.length = 0;
      trisAt.fill(0);
      const step = farHyst / BINS;
      const invStep = 1 / step;
      const ex = eye.x, ey = eye.y, ez = eye.z;
      if (ey - maxTopY <= reach) {
        const c0 = Math.max(0, Math.floor((ex - reach - gridMin[0]) / CELL)), c1 = Math.min(gridW - 1, Math.floor((ex + reach - gridMin[0]) / CELL));
        const r0 = Math.max(0, Math.floor((ez - reach - gridMin[1]) / CELL)), r1 = Math.min(gridH - 1, Math.floor((ez + reach - gridMin[1]) / CELL));
        for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
          const cell = r * gridW + c;
          const start = grid.start[cell], end = grid.start[cell + 1];
          if (start === end) continue;
          // Reject a whole cell only if even its tallest tree is out of reach.
          // Revisit previous candidates until the last model has faded out.
          if (!grid.nearby[cell]) {
            const a = 3 * grid.ids[start];
            const dx = worldCentre[a] - ex, dy = worldCentre[a + 1] - ey, dz = worldCentre[a + 2] - ez;
            const limit = grid.radius[cell] + farHyst * grid.tallest[cell];
            if (dx * dx + dy * dy + dz * dz > limit * limit) continue;
          }
          const before = candidates.length;
          for (let s = start; s < end; s++) {
            const i = grid.ids[s], h = size[3 * i + 1];
            const dx = worldCentre[3 * i] - ex, dy = worldCentre[3 * i + 1] - ey, dz = worldCentre[3 * i + 2] - ez;
            const d2 = dx * dx + dy * dy + dz * dz;
            const maxD = farHyst * h;
            if (d2 >= maxD * maxD && levelOf[i] === 1 && sinceOf[i] <= now - FADE_MS && !insideOf[i]) continue;
            const q = Math.sqrt(d2) / h;
            const bin = Math.min(BINS - 1, Math.floor(q * invStep));
            trisAt[bin] += triangles[kindOf[i]];
            candidates.push(i, q);
          }
          grid.nearby[cell] = candidates.length !== before;
        }
      }
      let sum = 0, b = 0;
      for (; b < BINS && (sum += trisAt[b]) <= BUDGET; b++);
      const far0 = Math.min(farDist, b * step);
      const far0Hyst = far0 * (1 + HYSTERESIS);
      for (let c = 0; c < candidates.length; c += 2) {
        const i = candidates[c], q = candidates[c + 1], level = levelOf[i];
        const fx = foot[3 * i], fy = foot[3 * i + 1], fz = foot[3 * i + 2], h = size[3 * i + 1];
        const hdx = fx - ex, hdz = fz - ez, hd2 = hdx * hdx + hdz * hdz;
        const cBase = crownBaseY[i] - 0.6;
        const inside = (ey >= cBase && ey <= fy + h + 0.8 && hd2 < (outerRadius[i] + 0.8) ** 2)
          || (ey >= fy - 0.5 && ey < cBase && hd2 < 1.0);
        insideOf[i] = inside ? 1 : 0;
        const want = q < (level === 0 ? far0Hyst : far0) ? 0 : 1;
        if (want !== level) {
          fromOf[i] = snap ? (want === 0 ? 1 : 0) : fadeOf(i, now);
          levelOf[i] = want;
          sinceOf[i] = snap ? -Infinity : now;
        }
        if (inside || want === 0 || sinceOf[i] > now - FADE_MS) {
          nearBuf.push(i);
          markOf[i] = markGen;
        }
      }
      // what is no longer near is an impostor
      for (let a = 0; a < active.length; a++) {
        const i = active[a];
        if (markOf[i] !== markGen) {
          levelOf[i] = 1;
          sinceOf[i] = -Infinity;
          fromOf[i] = 0;
          insideOf[i] = 0;
          setFar(i, 0);
        }
      }
      const tmp = active; active = nearBuf; nearBuf = tmp;
      snap = false;
    }
    for (const b of buckets) { b.n = 0; b.dirty = false; b.box.makeEmpty(); }
    fading = false;
    for (let a = 0; a < active.length; a++) {
      const i = active[a];
      if (insideOf[i]) {
        setFar(i, 1);
        continue;
      }
      const y = fadeOf(i, now);
      if (now - sinceOf[i] < FADE_MS) fading = true;
      setFar(i, y);
      if (y <= 0) continue;
      sphere.center.set(worldCentre[3 * i], worldCentre[3 * i + 1], worldCentre[3 * i + 2]);
      sphere.radius = boundRadius[i];
      if (!frustum.intersectsSphere(sphere)) continue;
      push(buckets[kindOf[i]], i, y);
    }
    queueFadeUploads();
    for (const b of buckets) {
      const vis = b.n > 0;
      const changedCount = b.n !== b.prevN;
      b.prevN = b.n;
      if (vis) b.box.getBoundingSphere(b.sphere);
      for (const m of b.meshes) {
        m.visible = vis;
        m.geometry.instanceCount = b.n;
      }
      if (!vis || (!b.dirty && !changedCount)) continue;
      for (const a of Object.values(b.attributes)) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, b.n * a.itemSize);
        a.needsUpdate = true;
      }
    }
    return fading;
  }
  function push(b, i, y) {
    if (b.n === b.capacity) grow(b);
    const { treeFoot, treeSize, treeFade } = b.attributes;
    if (b.prevIds[b.n] !== i || treeFade.array[b.n] !== y) {
      b.dirty = true;
      b.prevIds[b.n] = i;
      const dst = 3 * b.n, src = 3 * i;
      treeFoot.array[dst] = foot[src]; treeFoot.array[dst + 1] = foot[src + 1]; treeFoot.array[dst + 2] = foot[src + 2];
      treeSize.array[dst] = size[src]; treeSize.array[dst + 1] = size[src + 1]; treeSize.array[dst + 2] = size[src + 2];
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
    b.dirty = true;
    for (const [name, a] of Object.entries(b.attributes)) {
      const bigger = new THREE.InstancedBufferAttribute(new Float32Array(a.itemSize * b.capacity), a.itemSize).setUsage(THREE.DynamicDrawUsage);
      bigger.array.set(a.array);
      b.attributes[name] = bigger;
      for (const m of b.meshes) m.geometry.setAttribute(name, bigger);
    }
  }

  return {
    group,
    loaded: loading,
    // the trees' pictures loaded too
    get textures() { return loading.then(() => Promise.all(pictures)); },
    // built, but their pictures still to come or the trees to dissolve in
    get loading() { return built && reveal.value < 1; },
    // before a frame is drawn: the models near the camera; true while trees dissolve, into the
    // view or into another level, so that the frames keep coming
    update(camera) {
      retire();
      if (revealStart === null) {
        // a picture a frame, as all at once would hold one up
        if (uploads.length) {
          renderer.initTexture(uploads.shift());
          return true;
        }
        if (!built || !picturesIn) return false;
        revealStart = performance.now();
        for (const { mesh } of chunks) mesh.visible = true;
      }
      const fading = fill(camera);
      if (reveal.value >= 1) return fading;
      reveal.value = Math.min(1, (performance.now() - revealStart) / REVEAL_MS);
      return true;
    },
    // how far the 3D models reach, in tree heights; the trees go to their levels at
    // once (for comparing the levels)
    setModelReach(far) {
      modelReach = far;
      stale = snap = true;
    },
  };
}
