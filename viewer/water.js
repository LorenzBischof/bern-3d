// The city's water (build/water.mjs makes its meshes): a layer blended over the bed the ground draws, as
// opaque as `DEPTH` of its water is seen straight down, tinted and clouded by the water's attenuation, and
// lit by the sun and the sky alone, without shadows. Its ripples are three.js's Water2's normal maps and
// flow technique: two maps carried along by the water's flow, each in two phases half a cycle apart, so that
// the flow goes on without the maps stretching.
//
// It keeps its colour from every angle and height, as in photos from the Aare's banks, where houses and trees
// hide most of the sky a flat view would reflect. So only the ripples reflect:
// those that slope away from the eye are paler, by the sky's light, and the water between them is darker by as
// much, so that the mean stays the plain colour. They fade out with the distance, before the water stands still.
//
// Each corner of the meshes has its attenuation (`color`: sRGB, and the distance over 20 m in
// alpha) and `_water`: its flow in m/s at the Aare's mean discharge (x, z in the tile) and its
// white water (y, build/water.mjs's waterParts: from a fall's crest to its foot -1 to 0, below
// it how many fall's lengths below, as exp(-y) of the white water; FAR above a crest). The flow is
// scaled by the month's mean discharge of the Aare at Bern, Schönau.
//
// White water as games draw foam on rivers and waterfalls: the ripples' maps, carried by the flow the
// same way. Its pattern is thresholded by how white the water is, so that it
// breaks into patches as it fades below a fall; opaque and bright where it is white.
import * as THREE from 'three';

// m³/s, the Aare at Bern, Schönau (FOEN station 2135), monthly means and the mean over 1935-2025
// (hydrodaten.admin.ch)
const Q_MONTH = [63, 61, 69, 108, 178, 219, 212, 188, 131, 88, 76, 68], Q_MEAN = 122;
const RIPPLE = [3.1, 9.7];   // m a repeat of the normal maps, for the small and the larger ripples
const EDDY = 31;             // m a repeat of the smooth and the rough patches
const SHINE = [-0.2, 0.6];   // the slopes away from the eye at which a ripple starts to shine and shines fully
// the mean shine, taken off so that the mean colour stays: 0.16 to 0.22 by angle and speed, measured from the maps
const SHINE_MEAN = 0.18;
const SHINE_COLOUR = [0.70, 0.80, 0.79];   // the sky, as an albedo (sRGB, linear in the shader below)
const SHINE_SHARE = 0.2;     // how much of that colour a fully shining ripple takes on
const WIND = [0.04, 0.03];   // m/s the ripples drift by on still water too
const CYCLE = 2;             // s a flow phase lasts (Water2's flow map cycle)
const SCATTER = 0.6;         // of the attenuation's colour the silt sends back
const FOAM = [0.85, 0.88, 0.86];   // white water's albedo (sRGB, linear in the shader below)
const FOAM_RIPPLE = [1.1, 3.7];     // m a repeat of its pattern, fine and coarse
// m of water over the bed everywhere, the Aare's mean: by the depth of each corner, the shallow
// corners by the banks let the bed through in blotches the shape of the triangles, as they are far apart.
const DEPTH = 1.5;
// m from the camera: the water moves at its speed up to, and stands still from there on, asking for no
// frames, as the steam (steam.js)
const MOVES = [85, 130];
const RIPPLES_FROM = 30;     // m from the camera: the ripples fade from here on, and are gone where the water stands still

// The share of the mean discharge on a date: between the monthly means, by the middle of each month.
function flowShare(ms) {
  const d = new Date(ms), month = d.getMonth() + (d.getDate() - 15) / 30;
  const i = Math.floor(month), f = month - i;
  const q = Q_MONTH[(i + 12) % 12] * (1 - f) + Q_MONTH[(i + 13) % 12] * f;
  return q / Q_MEAN;
}

// The material and its clock, for city.js: `shade(shader)` applies the city's own changes to the
// shader (the sky's light, the earth's curve, which sets `vCityWorld`, and no lamps), `extend` the caller's (the haze).
export function createWater({ shade, extend }) {
  const loader = new THREE.TextureLoader();
  const maps = ['textures/water-normal-1.jpg', 'textures/water-normal-2.jpg'].map((url) => {
    const t = loader.load(new URL(url, import.meta.url).href);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    return t;
  });
  const uniforms = {
    waterNormal0: { value: maps[0] }, waterNormal1: { value: maps[1] },
    waterTime: { value: 0 }, waterFlowShare: { value: 1 },
  };
  const material = new THREE.MeshLambertMaterial({ transparent: true });
  material.customProgramCacheKey = () => 'city-water';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 _water;
        attribute vec4 color;
        varying vec2 vWaterFlow;
        varying vec4 vWaterAttenuation;
        varying vec3 vCityWorld;
        varying float vWaterFoam;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vWaterFlow = (modelMatrix * vec4(_water.x, 0.0, _water.z, 0.0)).xz;
        vWaterFoam = _water.y;   // linear across the fall: the build cuts the triangles at its crest and foot
        vWaterAttenuation = vec4(pow(color.rgb, vec3(2.2)), color.a * 20.0);   // sRGB, near enough`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D waterNormal0, waterNormal1;
        uniform float waterTime, waterFlowShare;
        varying vec2 vWaterFlow;
        varying vec4 vWaterAttenuation;
        varying vec3 vCityWorld;
        varying float vWaterFoam;
        // a normal map's slope (x, z) at p m, carried by the flow: two phases half a cycle apart,
        // each weighted by how far it is from its reset, and each time from another part of the map, or the
        // same ripples would come back every cycle
        vec2 waterSlope(sampler2D map, vec2 p, vec2 flow, float repeat, float jitter) {
          float t = waterTime / ${CYCLE.toFixed(1)} + jitter;
          float a = fract(t), b = fract(t + 0.5);
          // as Water2 reads them: x from red, up from blue, z from green
          vec3 ta = texture2D(map, (p - flow * a * ${CYCLE.toFixed(1)}) / repeat + floor(t) * vec2(0.37, 0.61)).rgb;
          vec3 tb = texture2D(map, (p - flow * b * ${CYCLE.toFixed(1)}) / repeat + 0.5 + floor(t + 0.5) * vec2(0.37, 0.61)).rgb;
          float wa = 1.0 - abs(1.0 - 2.0 * a);
          vec3 n = mix(tb, ta, wa);
          return (n.rg * 2.0 - 1.0) / max(n.b, 0.2);
        }
        // white water's pattern at p, from 0 to about 1: the normal maps' slopes, carried by the flow
        float waterFoamPattern(vec2 p, vec2 flow) {
          float jitter = texture2D(waterNormal1, p / 41.0).g;
          float fine = length(waterSlope(waterNormal0, p, flow, ${FOAM_RIPPLE[0].toFixed(1)}, jitter));
          float coarse = length(waterSlope(waterNormal1, p, flow * 0.9, ${FOAM_RIPPLE[1].toFixed(1)}, jitter + 0.5));
          // this mix of the maps' slopes, both phases blended, is 0.055 to 0.244 (5th to 95th
          // percentile, measured from the maps): spread to about evenly 0 to 1
          return smoothstep(0.055, 0.244, 0.35 * fine + 0.65 * coarse);
        }`)
      // what the water itself sends back: the light the silt scatters (the Aare's glacial flour
      // makes it turquoise and bright, rather than dark as clear water is)
      // and where it is white, the foam: more of it the whiter, in patches as it fades
      .replace('#include <color_fragment>', `
        diffuseColor.rgb = vWaterAttenuation.rgb * ${SCATTER.toFixed(2)};
        vec2 flow = vWaterFlow * waterFlowShare + vec2(${WIND.join(', ')});
        vec3 fromEye = vCityWorld - cameraPosition;
        float away = length(fromEye);
        float ripples = 1.0 - smoothstep(${RIPPLES_FROM.toFixed(1)}, ${MOVES[1].toFixed(1)}, away);
        if (ripples > 0.0) {
          // An offset of the phases from place to place, so the resets don't pulse together. It has to change slowly:
          // neighbours at different phases are carried apart by the flow, which kneads the ripples into swirls.
          float jitter = 0.5 * sin(vCityWorld.x / 37.0) * sin(vCityWorld.z / 31.0);
          vec2 slope = waterSlope(waterNormal0, vCityWorld.xz, flow, ${RIPPLE[0].toFixed(1)}, jitter)
            + waterSlope(waterNormal1, vCityWorld.xz, flow, ${RIPPLE[1].toFixed(1)}, jitter + 0.37);
          slope *= mix(0.5, 1.0, smoothstep(0.0, 1.2, length(flow)));   // rougher the faster the river runs
          // with smooth patches where eddies well up
          float eddy = length(waterSlope(waterNormal1, vCityWorld.xz, flow, ${EDDY.toFixed(1)}, jitter + 0.71));
          slope *= mix(0.35, 1.3, smoothstep(0.03, 0.25, eddy));
          // seen straight down no slope faces away from the eye: a fixed direction is added, or the ripples would vanish
          float shine = smoothstep(${SHINE.map((v) => v.toFixed(2)).join(', ')}, dot(slope, fromEye.xz / away + vec2(0.24, 0.32)));
          vec3 pale = pow(vec3(${SHINE_COLOUR.join(', ')}), vec3(2.2));
          diffuseColor.rgb = max(vec3(0.0), mix(diffuseColor.rgb, pale, (shine - ${SHINE_MEAN.toFixed(2)}) * ${SHINE_SHARE.toFixed(2)} * ripples));
        }
        float waterWhite = 0.0;
        // over the crest clear, white from a fifth of the way down to the foot, fading below it
        float waterFoam = vWaterFoam < 0.0 ? smoothstep(-1.0, -0.8, vWaterFoam) : exp(-vWaterFoam);
        if (waterFoam > 0.15) {
          // white where the pattern is below how white the water is: patches as it fades, and none
          // in its last tail (the pattern's darkest spots would speckle the pool). Where a
          // pixel spans the pattern, its mipmaps average the ripples flat (a pattern of 0, all
          // white), so skip the 5 pattern fetches and use the share directly
          float cover = waterFoam * 1.3 - 0.3;
          float span = length(fwidth(vCityWorld.xz)) / ${FOAM_RIPPLE[0].toFixed(1)};
          float farFoam = smoothstep(0.05, 0.3, span);
          if (farFoam >= 1.0) waterWhite = clamp(cover, 0.0, 1.0);
          else {
            float pattern = waterFoamPattern(vCityWorld.xz, vWaterFlow * waterFlowShare);
            waterWhite = mix(smoothstep(pattern - 0.1, pattern + 0.1, cover), clamp(cover, 0.0, 1.0), farFoam);
          }
          diffuseColor.rgb = mix(diffuseColor.rgb, pow(vec3(${FOAM.join(', ')}), vec3(2.2)), waterWhite);
        }
        // how much of the bed shows: what the light keeps on its way up through the water
        vec3 kept = pow(vWaterAttenuation.rgb, vec3(${DEPTH.toFixed(1)} / vWaterAttenuation.a));
        diffuseColor.a = mix(1.0 - (kept.r + kept.g + kept.b) / 3.0, 1.0, waterWhite);`);
    shade(shader);
    extend?.(shader, 'water');
  };

  // the share of its speed the nearest water drawn since the last frame moves at
  let share = 0, still = false, last = performance.now();
  const box = new THREE.Box3(), eye = new THREE.Vector3();
  const shareOf = (mesh, camera) => {
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const away = box.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld).distanceToPoint(eye.setFromMatrixPosition(camera.matrixWorld));
    return 1 - THREE.MathUtils.smoothstep(away, ...MOVES);
  };

  return {
    material,
    // a mesh of water from a tile; drawn close by in the main view or another camera's, its ripples move
    add(mesh) {
      mesh.onBeforeRender = (renderer, scene, camera) => { share = Math.max(share, shareOf(mesh, camera)); };
    },
    // Before a frame: the clock. True while water was drawn close by in the last frame and moves, so that
    // frames keep coming.
    update() {
      const now = performance.now(), moving = share > 0 && !still;
      if (moving) uniforms.waterTime.value += share * (now - last) / 1000;
      last = now;
      share = 0;
      return moving;
    },
    setDate(ms) { uniforms.waterFlowShare.value = flowShare(ms); },
    // the water held at `seconds` (for pictures to compare), or moving again (null)
    hold(seconds) {
      still = seconds !== null;
      if (still) uniforms.waterTime.value = seconds;
    },
  };
}
