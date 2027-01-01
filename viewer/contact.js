// Close-range sky occlusion (contact shadows) from the already-loaded 2 m roof heights (heights.bin.gz):
// less of the sky's diffuse light reaches narrow lanes, courtyards and the foot of walls.
// Computed once per 128 m camera snap in a single 512x512 GPU pass (~1 MB VRAM, 0 extra downloads),
// using 8-direction short-range horizon angles and building foot heights so uphill buildings don't
// darken valley floors and roofs never shade themselves. Never dims direct sunlight.
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const ORIGIN = [2600000, 1200000];
const FLOOR = 450, SPAN = 450, STEPS = 4095, REACH = 8, SLOPE = 16;   // as in build/shadows.mjs
const CELL = 2;             // m per texel of heights.bin.gz
const RES = 512;            // texels per side (1024 m x 1024 m around camera/target; 1 MB RGBA8)
const WIDTH = RES * CELL;   // 1024 m
const SNAP = 128;           // m camera movement before redrawing the 2D AO map
const PAD = 7;              // cells margin for 14 m neighbor reach
const AREA = RES + 2 * PAD;
const AHEAD = 420;          // m max ahead of camera to center the map
const STRENGTH = 0.50;      // max sky-light occlusion in tight courtyards/lanes (indirectDiffuse only)
const MOST = 0.42;
const CLEAR_GROUND = 0.6;   // m height margin above surface before a roof occludes
const OUT_WALL = 2.4;       // m in front of a vertical wall (past its own 2 m roof cell)
const SELF_WALL = 0.36;     // fraction of the 8-way compass occupied by the wall's own building behind it
const ALT_FADE = [700, 1100];   // m camera height above ground over which AO fades out (0 fetches in high-altitude views)
const REVEAL_MS = 250;
const f = (v) => v.toFixed(3);

const NONE = Object.assign(new THREE.DataTexture(new Uint8Array(4), 1, 1),
  { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, needsUpdate: true });

// Shared by ground and building wall shaders (reuses sunFrom from sun.js — zero extra mat4 uniform).
const look = {
  contactMap: { value: NONE },
  contactCentre: { value: new THREE.Vector2() },   // map center in LV95 m from ORIGIN
  contactShare: { value: 0 },                      // 0 at night, high altitude, or before ready -> skips fetch
};

// Into an outdoor MeshLambertMaterial's shader (after outdoorsLit & extend, so lamps/headlights stay unaffected).
// `buildings`: roofs (vColor.a > 0.5) skip the texture fetch completely; walls sample OUT_WALL m in front of the face.
export function contactShadow(shader, { buildings = false } = {}) {
  Object.assign(shader.uniforms, look);
  shader.fragmentShader = shader.fragmentShader
    .replace('void main() {', `
      uniform sampler2D contactMap;
      uniform vec2 contactCentre;
      uniform float contactShare;
      // Sky-light visibility [1 - MOST, 1] at a world point; 1 single bilinear fetch from the 1 MB 2D map.
      float contactAt(vec3 world, vec3 n) {
        vec3 p = (sunFrom * vec4(world${buildings ? ` + ${f(OUT_WALL)} * vec3(n.x, 0.0, n.z)` : ''}, 1.0)).xyz;
        vec2 uv = (p.xy - contactCentre) / ${f(WIDTH)} + 0.5;
        vec2 edge = abs(uv - 0.5);
        float inMap = 1.0 - smoothstep(0.41, 0.49, max(edge.x, edge.y));
        if (inMap <= 0.0) return 1.0;
        vec4 c = textureLod(contactMap, uv, 0.0);
        if (c.r <= 0.004) return 1.0;
        float occ = ${buildings ? `max(c.r - ${f(SELF_WALL)}, 0.0) / ${f(1 - SELF_WALL)}` : 'c.r'};
        if (occ <= 0.004) return 1.0;
        float hNear = ${f(FLOOR)} + c.g * ${f(SPAN)};
        float zFloor = ${f(FLOOR)} + c.a * ${f(SPAN)};
        float dEff = max(1.0 + c.b * 15.0, 2.5);
        float h = max(hNear - p.z - ${f(CLEAR_GROUND)}, 0.0);
        // Ignore buildings sitting on an upper plateau/cliff well above this point
        float terrainOk = smoothstep(zFloor - 10.0, zFloor - 1.0, p.z);
        // Physical cosine-weighted horizon occlusion h^2 / (h^2 + d^2)
        float horizon = (h * h) / (h * h + dEff * dEff);
        return 1.0 - min(${f(STRENGTH)} * occ * horizon * terrainOk, ${f(MOST)}) * inMap;
      }
      void main() {`)
    .replace('#include <lights_fragment_end>', `
      #include <lights_fragment_end>
      if (contactShare > 0.0${buildings ? ' && vColor.a <= 0.5' : ''}) {
        float contact = mix(1.0, contactAt(vCityWorld, cityN), contactShare);
        reflectedLight.indirectDiffuse *= contact;
      }`);
}

// GPU pass: 8-direction short-range horizon summary per 2 m cell from heights.bin.gz.
// R = proximity-weighted blocked azimuth fraction (tight 2..12 m),
// G = surrounding roof top elevation (valid out to 14 m so bilinear filtering never blends with 0),
// B = effective distance to surrounding walls (1..16 m),
// A = lowest valid building foot elevation (prevents uphill cliff bleed into valleys).
function bakeMaterial() {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
    uniforms: { roofs: { value: null } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */`
      precision highp float;
      uniform highp usampler2D roofs;
      out vec4 result;
      void main() {
        ivec2 p = ivec2(gl_FragCoord.xy) + ${PAD};
        const ivec2 DIRS[8] = ivec2[8](
          ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1),
          ivec2(1, 1), ivec2(-1, 1), ivec2(1, -1), ivec2(-1, -1)
        );
        const int RAD[5] = int[5](1, 2, 3, 5, 7);
        float occ = 0.0, sumW = 0.0, sumTop = 0.0, sumDist = 0.0, sumFoot = 0.0;
        for (int k = 0; k < 8; k++) {
          ivec2 dir = DIRS[k];
          float stepM = k < 4 ? ${f(CELL)} : ${f(CELL * Math.SQRT2)};
          for (int i = 0; i < 5; i++) {
            int r = RAD[i];
            highp uint v = texelFetch(roofs, p + dir * r, 0).r;
            if (v == 0u) continue;
            float distM = float(r) * stepM;
            float top = ${f(FLOOR)} + float(v >> 4) * ${(SPAN / STEPS).toExponential(8)};
            float reach = float(v & 15u) * ${f(REACH)};
            float foot = top - max(reach - ${f(SLOPE)}, 4.0);
            // Tight contact radius (full right against walls, smoothly gone by 10 m)
            float nearW = 1.0 - smoothstep(2.0, 10.0, distM);
            occ += nearW;
            // Height/foot averages extend slightly further (out to ~15 m) so bilinear edges never blend toward 0
            float hw = 1.0 / (distM + 1.0);
            sumW += hw;
            sumTop += hw * top;
            sumDist += hw * distM;
            sumFoot += hw * foot;
            break;   // nearest building along this azimuth blocks the horizon behind it
          }
        }
        if (sumW <= 0.0) {
          result = vec4(0.0);
        } else {
          float avgTop = sumTop / sumW;
          float avgDist = sumDist / sumW;
          float avgFoot = sumFoot / sumW;
          result = vec4(
            clamp(occ / 8.0, 0.0, 1.0),
            clamp((avgTop - ${f(FLOOR)}) / ${f(SPAN)}, 0.0, 1.0),
            clamp((avgDist - 1.0) / 15.0, 0.0, 1.0),
            clamp((avgFoot - ${f(FLOOR)}) / ${f(SPAN)}, 0.0, 1.0)
          );
        }
      }`,
  });
}

export function createContact({ frame, renderer, invalidate, sunShadows }) {
  const from = new THREE.Matrix4().makeTranslation(-ORIGIN[0], -ORIGIN[1], 0).multiply(frame.clone().invert());
  const cells = new Uint16Array(AREA * AREA);
  const roofs = Object.assign(new THREE.DataTexture(cells, AREA, AREA, THREE.RedIntegerFormat, THREE.UnsignedShortType),
    { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, needsUpdate: true });
  const target = new THREE.WebGLRenderTarget(RES, RES, {
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
  });
  const quad = new FullScreenQuad(bakeMaterial());
  quad.material.uniforms.roofs.value = roofs;

  // Pre-compile bake pass so first daytime snap never stalls
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  quad.render(renderer);
  renderer.setRenderTarget(prev);

  let day = 0, active = false, heights = null, dirty = false, ready = false, shownAt = 0;
  const centre = new THREE.Vector2(Infinity, Infinity);
  const eye = new THREE.Vector3(), ahead = new THREE.Vector3(), want = new THREE.Vector2();

  const onHeights = (fn) => {
    heights = fn;
    centre.set(Infinity, Infinity);
    dirty = true;
    invalidate?.();
  };

  function bake(cx, cy) {
    const x0 = Math.round(cx / CELL) - RES / 2 - PAD;
    const y0 = Math.round(cy / CELL) - RES / 2 - PAD;
    heights(cells, AREA, AREA, x0, y0);
    roofs.needsUpdate = true;
    const previous = renderer.getRenderTarget(), { autoClear } = renderer;
    renderer.autoClear = false;
    renderer.setRenderTarget(target);
    quad.render(renderer);
    renderer.autoClear = autoClear;
    renderer.setRenderTarget(previous);
    look.contactCentre.value.set(cx, cy);
    look.contactMap.value = target.texture;
    ready = true;
    dirty = false;
  }

  renderer.domElement.addEventListener('webglcontextrestored', () => {
    ready = false;
    shownAt = 0;
    look.contactShare.value = 0;
    look.contactMap.value = NONE;
    centre.set(Infinity, Infinity);
    if (day > 0) sunShadows.needHeights(onHeights);
  });

  return {
    get loading() { return day > 0 && active && (sunShadows.heightsWaiting || (heights && !ready)); },
    setDay(amount) {
      day = amount;
      if (day > 0) sunShadows.needHeights(onHeights);
      else look.contactShare.value = 0;
      invalidate?.();
    },
    update(camera) {
      if (day <= 0) {
        active = false;
        look.contactShare.value = 0;
        return;
      }
      // Smoothly disable contact AO from high altitude (above.png at 4 km -> 0 texture fetches)
      eye.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(from);
      const alt = Math.max(eye.z - 540, 0);
      const altFade = 1 - Math.min(Math.max((alt - ALT_FADE[0]) / (ALT_FADE[1] - ALT_FADE[0]), 0), 1);
      const smoothAlt = altFade * altFade * (3 - 2 * altFade);
      active = smoothAlt > 0;
      if (!active || !heights) {
        look.contactShare.value = 0;
        return;
      }
      // Center map around the ground point ahead of the camera, snapped to SNAP m
      ahead.setFromMatrixColumn(camera.matrixWorld, 2).negate().transformDirection(from);
      const reach = Math.min(alt / Math.max(-ahead.z, 0.15), AHEAD);
      want.set(eye.x + ahead.x * reach, eye.y + ahead.y * reach).divideScalar(SNAP).round().multiplyScalar(SNAP);
      if (dirty || !centre.equals(want)) {
        centre.copy(want);
        bake(centre.x, centre.y);
      }
      shownAt ||= performance.now();
      const share = day * smoothAlt * Math.min((performance.now() - shownAt) / REVEAL_MS, 1);
      if (share !== look.contactShare.value) invalidate?.();
      look.contactShare.value = share;
    },
  };
}
