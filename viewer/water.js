// The city's water (build/water.mjs makes its meshes), drawn as games draw rivers: a layer
// blended over the bed the ground draws, the more opaque the more water the eye looks through
// (`DEPTH` along the refracted ray), tinted and clouded by the water's attenuation;
// the sky reflected over it by Fresnel, and the sun's glint from the sun's light. The ripples
// are three.js's Water2's normal maps and its flow technique: two maps carried along by the
// water's flow, each in two phases half a cycle apart, so that the flow goes on without the maps
// stretching. No pass of its own: nothing under the water is drawn again, and the city isn't
// mirrored in it.
//
// Each corner of the meshes has its attenuation (`color`: sRGB, and the distance over 20 m in
// alpha) and `_water`: its flow in m/s at the Aare's mean discharge (x, z in the tile) and its
// white water (y, build/water.mjs's waterParts: from a fall's crest to its foot -1 to 0, below
// it how many fall's lengths below, as exp(-y) of the white water; FAR above a crest). The flow is
// scaled by the month's mean discharge of the Aare at Bern, Schönau.
//
// White water as games draw foam on rivers and waterfalls: a foam texture carried by the flow (the
// same two phases as the ripples), its pattern thresholded by how white the water is, so that it
// breaks into patches as it fades below a fall; opaque, rough and bright where it is white.
import * as THREE from 'three';

// m³/s, the Aare at Bern, Schönau (FOEN station 2135), monthly means and the mean over 1935-2025
// (hydrodaten.admin.ch)
const Q_MONTH = [63, 61, 69, 108, 178, 219, 212, 188, 131, 88, 76, 68], Q_MEAN = 122;
const RIPPLE = [2.3, 9.1];   // m a repeat of each normal map, for the small and the larger ripples
const CYCLE = 2;             // s a flow phase lasts (Water2's flow map cycle)
const WIND = [[0.05, 0.02], [-0.03, 0.06]];   // m/s each map drifts by on still water too
const IOR = 1.333;
const ROUGH = [0.04, 0.3];   // still water, and flowing at 1.5 m/s or more
const SCATTER = 0.6;         // of the attenuation's colour the silt sends back
const FOAM = [0.85, 0.88, 0.86];   // white water's albedo (sRGB, linear in the shader below)
const FOAM_RIPPLE = [1.1, 3.7];     // m a repeat of its pattern, fine and coarse
// the sky reflected at half strength: at full strength the river looks far too reflective; ripples finer
// than the normal maps break up the reflection of real moving water
const REFLECTION = 0.5;
// m of water over the bed everywhere, the Aare's mean: by the depth of each corner, the shallow
// corners by the banks and on the gravel bars let the bed through in blotches the shape of the
// triangles, as they are far apart. It makes the Aare nearly opaque and a
// pool, far clearer, show its floor.
const DEPTH = 1.5;
// m from the camera: it moves at its speed up to, and stands still from there on, asking for no frames, as the
// steam (steam.js). From some 300 m next to no pixel of a phone changes as it moves.
const MOVES = [85, 130];

// The share of the mean discharge on a date: between the monthly means, by the middle of each month.
function flowShare(ms) {
  const d = new Date(ms), month = d.getMonth() + (d.getDate() - 15) / 30;
  const i = Math.floor(month), f = month - i;
  const q = Q_MONTH[(i + 12) % 12] * (1 - f) + Q_MONTH[(i + 13) % 12] * f;
  return q / Q_MEAN;
}

// The material and its clock, for city.js: `shade(shader)` applies the city's own changes to the
// shader (the earth's curve, which sets `vCityWorld`, and no lamps), `extend` the caller's (the haze).
export function createWater({ sky, shade, extend }) {
  const loader = new THREE.TextureLoader();
  const maps = ['textures/water-normal-1.jpg', 'textures/water-normal-2.jpg'].map((url) => {
    const t = loader.load(new URL(url, import.meta.url).href);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    return t;
  });
  const uniforms = {
    waterNormal0: { value: maps[0] }, waterNormal1: { value: maps[1] },
    waterTime: { value: 0 }, waterFlowShare: { value: 1 },
  };
  // physical for water's own index of refraction (2% reflected head on, against standard's 4%),
  // without transmission, which would draw the scene once more
  const material = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, roughness: ROUGH[0], metalness: 0, ior: IOR, envMap: sky, envMapIntensity: REFLECTION, transparent: true,
  });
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
        // each weighted by how far it is from its reset, and drifting with the wind
        vec2 waterSlope(sampler2D map, vec2 p, vec2 flow, float repeat, vec2 wind, float jitter) {
          float t = waterTime / ${CYCLE.toFixed(1)} + jitter;
          float a = fract(t), b = fract(t + 0.5);
          vec2 drift = wind * waterTime;
          // as Water2 reads them: x from red, up from blue, z from green
          vec3 ta = texture2D(map, (p - flow * a * ${CYCLE.toFixed(1)} - drift) / repeat).rgb;
          vec3 tb = texture2D(map, (p - flow * b * ${CYCLE.toFixed(1)} - drift) / repeat + 0.5).rgb;
          float wa = 1.0 - abs(1.0 - 2.0 * a);
          vec3 n = mix(tb, ta, wa);
          return (n.rg * 2.0 - 1.0) / max(n.b, 0.2);
        }
        // white water's pattern at p, from 0 to about 1: the normal maps' slopes, carried by the flow
        float waterFoamPattern(vec2 p, vec2 flow) {
          float jitter = texture2D(waterNormal1, p / 41.0).g;
          float fine = length(waterSlope(waterNormal0, p, flow, ${FOAM_RIPPLE[0].toFixed(1)}, vec2(0.0), jitter));
          float coarse = length(waterSlope(waterNormal1, p, flow * 0.9, ${FOAM_RIPPLE[1].toFixed(1)}, vec2(0.0), jitter + 0.5));
          // this mix of the maps' slopes, both phases blended, is 0.055 to 0.244 (5th to 95th
          // percentile, measured from the maps): spread to about evenly 0 to 1
          return smoothstep(0.055, 0.244, 0.35 * fine + 0.65 * coarse);
        }`)
      // what the water itself sends back: the light the silt scatters (the Aare's glacial flour
      // makes it turquoise and bright, rather than dark as clear water is)
      // and where it is white, the foam: more of it the whiter, in patches as it fades
      .replace('#include <color_fragment>', `
        diffuseColor.rgb = vWaterAttenuation.rgb * ${SCATTER.toFixed(2)};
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
        }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        float waterDist = length(cameraPosition - vCityWorld);
        float rippleFade = 1.0 - smoothstep(900.0, 1500.0, waterDist);
        vec3 waterN = vec3(0.0, 1.0, 0.0);
        if (rippleFade > 0.0) {
          vec2 waterFlow = vWaterFlow * waterFlowShare;
          float waterSpeed = length(waterFlow);
          // a slowly changing offset of the phases from place to place, so the resets don't pulse together
          float waterJitter = texture2D(waterNormal1, vCityWorld.xz / 53.0).r;
          vec2 slope = waterSlope(waterNormal0, vCityWorld.xz, waterFlow, ${RIPPLE[0].toFixed(1)}, vec2(${WIND[0].join(', ')}), waterJitter)
            + 0.7 * waterSlope(waterNormal1, vCityWorld.xz, waterFlow * 0.8, ${RIPPLE[1].toFixed(1)}, vec2(${WIND[1].join(', ')}), waterJitter + 0.37);
          // flowing water is rougher; still water calmer
          slope *= (0.07 + 0.05 * min(waterSpeed, 2.0)) * rippleFade;
          waterN = normalize(vec3(slope.x, 1.0, slope.y));
        }
        normal = normalize((viewMatrix * vec4(waterN, 0.0)).xyz);`)
      // ripples finer than a pixel blur what moving water reflects: rougher the faster it flows
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(${ROUGH[0].toFixed(2)}, ${ROUGH[1].toFixed(2)}, smoothstep(0.0, 1.5, length(vWaterFlow * waterFlowShare)));
        roughnessFactor = mix(roughnessFactor, 0.8, waterWhite);`)
      // How much of the bed shows: what the light keeps on its way through the water along the
      // refracted ray, per channel by the attenuation, and of that what isn't reflected (Schlick).
      // What the water sends back is over the bed by alpha, as a colour not multiplied by it, so
      // that the haze and the rain's veil (extend) mix into it as into the ground under it. three.js
      // takes the reflected share off the diffuse light already.
      .replace('#include <opaque_fragment>', `{
          float cosIn = clamp(dot(normalize(cameraPosition - vCityWorld), waterN), 0.0, 1.0);
          float cosOut = sqrt(1.0 - (1.0 - cosIn * cosIn) / ${(IOR ** 2).toFixed(4)});
          float way = ${DEPTH.toFixed(1)} / max(cosOut, 0.1);
          vec3 kept = exp(log(max(vWaterAttenuation.rgb, vec3(1e-3))) / max(vWaterAttenuation.a, 1e-3) * way);
          float body = mix(1.0 - (kept.r + kept.g + kept.b) / 3.0, 1.0, waterWhite);
          float fresnel = ${(((IOR - 1) / (IOR + 1)) ** 2).toFixed(4)} + ${(1 - ((IOR - 1) / (IOR + 1)) ** 2).toFixed(4)} * pow(1.0 - cosIn, 5.0);
          diffuseColor.a = 1.0 - (1.0 - body) * (1.0 - fresnel);
          outgoingLight = (totalDiffuse * body + totalSpecular) / diffuseColor.a;
        }
        #include <opaque_fragment>`);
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
