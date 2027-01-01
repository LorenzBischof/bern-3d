// The air over the city: the sky with its clouds and stars, the hills and mountains on the horizon,
// the haze the land fades into, and the light all of it gives outdoors, by where the sun stands and
// whether anything falls. The same everywhere in the city: nothing here depends on a place, only on
// the sun and the camera.
//
// The sky is three.js's physically modelled one (Preetham), with one pass over it for the night,
// stars, clouds and what is below the horizon. It is drawn into a cube map when the sun moves, so
// that a frame costs one lookup a pixel.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { skyColor, smoothstep, daylight } from './sky.js';
import { makeMountainBackdrop, mountainShader } from './mountains.js';

// m from the camera where the land starts to fade into the sky and the hills on the horizon, and
// where it is gone: the hills (mountains.js) are drawn from 24 km on
const HAZE = [2000, 23760];
// and the thin daytime air before that, which gives aerial depth towards the horizon: skipped at night and close up
const AIR = 0.16, AIR_FROM = 300, AIR_LENGTH = 5000;
// The sun's disc is some 10⁵ in the Preetham sky, past a half float's 65504: infinite in the cube on
// some GPUs, which would spread into the haze that reads it. So the sky is capped; the disc still shows white.
const SKY_MAX = 64;

// Low down the sun shines through so much air that it is warm, and below about 8° also weak;
// at midday it stays close to crisp natural daylight (~5400 K).
const SUN_LOW = new THREE.Color(0xff8438), SUN_HIGH = new THREE.Color(0xfff2de);
const OVERCAST_SUN = 0.9;   // the share of the sun gone when overcast

const CLOUD_DAY = new THREE.Color(0.75, 0.78, 0.84), CLOUD_NIGHT = new THREE.Color(0.012, 0.012, 0.015);
const HORIZON_DAY = new THREE.Color(0xcbd9e8), HORIZON_DUSK = new THREE.Color(0xe6b48c), HORIZON_NIGHT = new THREE.Color(0x161f32);

// The light from the sky and the ground (city.setAmbient). The city takes the scene's sun
// SUN_SCALE times over. The sky's light on flat ground is `flat` less what that adds to the sun, and
// SKY_FLOOR of `flat` at least. So flat ground gets `flat` and the sun once on top: at a clear noon some
// 1.3 times `flat` in midwinter and twice in midsummer.
const SKY_DAY = new THREE.Color(0xd2e0ee), GROUND_DAY = new THREE.Color(0x8e8674);
const SUN_SCALE = 2.2, SKY_FLOOR = 0.48, GROUND_SHARE = 0.25;

// A page that shows only the city (main.js) takes these: the sun's strength at its highest, the
// light on flat ground besides the sun's by day and at night (`flat` above), and the exposure, which rises once the
// daylight is mostly gone, like eyes getting used to the dark.
const FLAT_DAY = 0.56, FLAT_NIGHT = 0.008, EXPOSURE_DAY = 2.4, EXPOSURE_NIGHT = 3.15;
export const outdoorExposure = (day) => EXPOSURE_DAY + (EXPOSURE_NIGHT - EXPOSURE_DAY) * (1 - day) ** 2;
export const outdoorFlat = (day) => FLAT_NIGHT + (FLAT_DAY - FLAT_NIGHT) * day;
export const outdoorSun = 1.5;

const luminance = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
// 1 with the sun on the horizon, 0 from 8° above and below it
const duskAt = (deg) => 1 - Math.abs(2 * smoothstep(-8, 8, deg) - 1);

const NOISE = /* glsl */`
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 6; i++) { v += a * noise(p); p = p * 2.03 + 17.0; a *= 0.5; }
    return v;
  }`;

// The night's cover, stars, clouds and what is below the horizon, over the Preetham sky.
function overlay(uniforms) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 nightColor, cloudAmbient, cloudSun, sunDir, groundColor, horizonColor;
      uniform float nightAmount, starsAmount, overcast;
      varying vec3 vDir;
      ${NOISE}
      vec4 over(vec4 dst, vec3 srcRgb, float srcA) {
        float outA = srcA + dst.a * (1.0 - srcA);
        vec3 outRgb = outA > 1e-6 ? (srcRgb * srcA + dst.rgb * dst.a * (1.0 - srcA)) / outA : vec3(0.0);
        return vec4(outRgb, outA);
      }
      void main() {
        vec3 d = normalize(vDir);
        vec4 c = vec4(nightColor, nightAmount);
        if (starsAmount > 0.0 && d.y >= 0.0) {
          vec3 cell = floor(d * 400.0);
          float h = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          float star = step(0.9975, h) * (0.3 + 3.0 * fract(h * 1000.0));
          c = over(c, vec3(star * 0.05), starsAmount * min(star, 1.0));
        }
        if (d.y > 0.0) {
          vec2 p = d.xz / (d.y + 0.12) * 1.6;
          float n = fbm(p + vec2(3.7, 1.3));
          float cover = smoothstep(0.48, 0.72, n), thick = smoothstep(0.55, 0.9, n);
          float glow = pow(max(dot(d, sunDir), 0.0), 6.0);
          vec3 cl = cloudAmbient * (1.0 - 0.45 * thick) + cloudSun * ((0.55 - 0.3 * thick) + 1.5 * glow * (1.0 - thick));
          // overcast: one grey cover, a little darker where the clouds are thicker
          cl = mix(cl, cloudAmbient * (0.72 - 0.2 * thick), overcast);
          c = over(c, cl, mix(cover * smoothstep(0.0, 0.15, d.y), 1.0, overcast));
        }
        // a soft mist round the horizon, and further down the ground's plain colour
        float below = 1.0 - smoothstep(-0.02, 0.06, d.y);
        float mist = smoothstep(-0.22, 0.0, d.y);
        vec3 ground = mix(groundColor, horizonColor, mist * 0.55);
        c = over(c, ground, below);
        gl_FragColor = c;
      }`,
    side: THREE.BackSide, transparent: true, depthTest: false, depthWrite: false,
  }));
  mesh.renderOrder = 1;
  return mesh;
}

// `northAngle` is where north is in the scene, as for sunDirection (sky.js). `type` is the cube's
// texture type, for a GPU that can't draw half floats.
export function createAtmosphere(renderer, { northAngle = 0, type = THREE.HalfFloatType } = {}) {
  const cube = new THREE.WebGLCubeRenderTarget(512, { type });
  const camera = new THREE.CubeCamera(0.1, 10, cube);
  const sunDir = new THREE.Vector3(0, 1, 0), sunColour = new THREE.Color();
  let deg = 90, day = 1, overcast = 0, compiled = false;
  const north = northAngle * Math.PI / 180;

  const sky = {
    nightColor: { value: new THREE.Color(0.004, 0.006, 0.014) },
    nightAmount: { value: 0 }, overcast: { value: 0 }, starsAmount: { value: 0 },
    cloudAmbient: { value: new THREE.Color() }, cloudSun: { value: new THREE.Color() },
    sunDir: { value: sunDir }, groundColor: { value: new THREE.Color() }, horizonColor: { value: new THREE.Color() },
  };
  const hills = {
    mountainRelief: { value: null }, mountainsVisible: { value: false },
    sunDir: sky.sunDir, nightAmount: sky.nightAmount, horizonColor: sky.horizonColor,
    airAmount: { value: 1 },
    // east and north in the scene, as (x, z)
    hillEast: { value: new THREE.Vector2(Math.cos(north), Math.sin(north)) },
    hillNorth: { value: new THREE.Vector2(Math.sin(north), -Math.cos(north)) },
  };
  // what falls hides them
  const showHills = () => { hills.mountainsVisible.value = !!hills.mountainRelief.value && !overcast; };

  const scene = new THREE.Scene(), model = new Sky();
  model.material.uniforms.cloudCoverage.value = 0;   // three.js's own clouds: overlay() draws the sky's
  model.material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('gl_FragColor = vec4( texColor, 1.0 );',
      `gl_FragColor = vec4( min( texColor, vec3( ${SKY_MAX.toFixed(1)} ) ), 1.0 );`);
  };
  scene.add(model, overlay(sky));

  const skyBackdrop = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.ShaderMaterial({
    uniforms: { skyCube: { value: cube.texture } },
    vertexShader: /* glsl */`
      varying vec3 direction;
      void main() {
        direction = position;
        vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position = clip.xyww;
      }`,
    fragmentShader: /* glsl */`
      uniform samplerCube skyCube;
      varying vec3 direction;
      void main() {
        gl_FragColor = textureCube(skyCube, direction);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide, depthTest: true, depthFunc: THREE.LessEqualDepth, depthWrite: false,
  }));
  skyBackdrop.name = 'skybox';
  skyBackdrop.frustumCulled = false;
  skyBackdrop.renderOrder = 100;   // last opaque mesh, so Early-Z skips pixels covered by the city
  skyBackdrop.raycast = () => {};
  skyBackdrop.visible = false;

  const grey = new THREE.Color(), ambientSky = new THREE.Color(), ambientGround = new THREE.Color();
  return {
    // the sky's cube: for scene.background (embedding) and the rain's veil (rainLook.rainSky)
    sky: cube.texture,
    // Early-Z skybox mesh: drawn after opaque city/trees so covered pixels skip skybox shading
    backdrop: skyBackdrop,
    // the hills and mountains on the horizon, to be added to the scene
    mountains: makeMountainBackdrop(hills),

    // Where the sun stands: the direction to it in the scene and its altitude in degrees; and
    // whether the sky is overcast, 0 or 1. The other calls go by it.
    set(dir, altitude, cover = 0) {
      sunDir.copy(dir);
      deg = altitude;
      day = daylight(deg);
      overcast = cover;
      sunColour.lerpColors(SUN_LOW, SUN_HIGH, smoothstep(0, 30, deg));
      // clear-day aerial perspective only: skip at night and when rainVeil already adds precipitation mist
      hills.airAmount.value = day * (1 - overcast);
      showHills();
    },
    // The sun as a light: its colour, and its strength as a share of the strongest.
    get sunColour() { return sunColour; },
    get sunShare() { return smoothstep(-0.833, 8, deg) * (1 - OVERCAST_SUN * overcast); },

    // The shaders, compiled where the driver can do it alongside; draw() does nothing before.
    async compile() {
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(cube);
      const done = renderer.compileAsync(scene, camera);
      renderer.setRenderTarget(before);
      await done;
      compiled = true;
    },

    // The sky into its cube, for the picture's `exposure` (AgX tone mapping): false before compile().
    draw(exposure) {
      model.material.uniforms.sunPosition.value.copy(sunDir);
      sky.nightAmount.value = 1 - smoothstep(-12, -3, deg);
      sky.starsAmount.value = 1 - smoothstep(-10, -4, deg);
      sky.cloudAmbient.value.lerpColors(CLOUD_NIGHT, CLOUD_DAY, day);
      // the sun lights the clouds warm and low down, and from below the horizon in the afterglow
      sky.cloudSun.value.copy(sunColour).multiplyScalar(1.4 * smoothstep(-6, 4, deg));
      untoneMapAgX(sky.groundColor.value.set(skyColor(deg)), exposure);
      const h = sky.horizonColor.value;
      h.copy(HORIZON_NIGHT).lerp(HORIZON_DAY, day).lerp(HORIZON_DUSK, 0.55 * duskAt(deg) * (1 - overcast));
      // overcast, the haze on the horizon is grey and duller
      h.lerp(grey.setScalar(0.8 * luminance(h)), 0.85 * overcast);
      sky.overcast.value = overcast;
      untoneMapAgX(h, exposure);   // the thin air is of this colour too, before there is a sky
      if (!compiled) return false;
      camera.update(renderer, scene);
      skyBackdrop.visible = true;
      return true;
    },

    // The mountains' panorama (mountain-relief.png), from its texture.
    setRelief(texture) {
      texture.flipY = false;
      texture.wrapS = THREE.RepeatWrapping;
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
      hills.mountainRelief.value = texture;
      showHills();
    },

    // The light outdoors for city.setAmbient, with the sun at `strength` and `flat` the light on
    // flat ground besides it (outdoorFlat).
    light(city, strength, flat) {
      ambientSky.copy(HORIZON_NIGHT).lerp(SKY_DAY, day).lerp(HORIZON_DUSK, 0.5 * duskAt(deg) * (1 - overcast));
      const y = luminance(ambientSky);
      if (y > 1e-6) ambientSky.multiplyScalar(1 / y);
      ambientSky.lerp(grey.setScalar(1), 0.85 * overcast);
      const fromSun = strength * luminance(sunColour) * Math.max(sunDir.y, 0) / Math.PI;
      const fromSky = Math.max(SKY_FLOOR * flat, flat - (SUN_SCALE - 1) * fromSun);
      ambientSky.multiplyScalar(fromSky);
      ambientGround.copy(HORIZON_NIGHT).lerp(GROUND_DAY, day);
      const g = luminance(ambientGround);
      if (g > 1e-6) ambientGround.multiplyScalar(fromSky * GROUND_SHARE / g);
      city.setAmbient(ambientSky, ambientGround, SUN_SCALE);
    },

    // For the city's `extend` (city.js), last: the land fades into the sky and the hills that are
    // drawn behind it, so that its far edge doesn't show.
    haze(shader) {
      Object.assign(shader.uniforms, hills, { hazeSky: { value: cube.texture } });
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform samplerCube hazeSky;
          uniform float airAmount;
          ${mountainShader}`)
        .replace('#include <opaque_fragment>', `
          float haze = smoothstep(${HAZE[0].toFixed(1)}, ${HAZE[1].toFixed(1)}, length(vCityWorld.xz - cameraPosition.xz));
          // daytime aerial perspective towards the horizon only: skipped at night, close up, and looking straight down
          if (airAmount > 0.0) {
            float airLong = distance(vCityWorld, cameraPosition);
            if (airLong > ${AIR_FROM.toFixed(1)}) {
              float level = 1.0 - abs(vCityWorld.y - cameraPosition.y) / airLong;
              float air = airAmount * ${AIR.toFixed(2)} * (1.0 - exp(-(airLong - ${AIR_FROM.toFixed(1)}) / ${AIR_LENGTH.toFixed(1)})) * level * level;
              outgoingLight = mix(outgoingLight, horizonColor, air);
            }
          }
          if (haze > 0.0) {
            vec3 direction = normalize(vCityWorld - cameraPosition);
            vec4 mountains = mountainColour(direction);
            vec3 background = mix(textureCube(hazeSky, direction).rgb, mountains.rgb, mountains.a);
            outgoingLight = mix(outgoingLight, background, haze);
          }
          #include <opaque_fragment>`);
    },
  };
}

// The exact inverse of three.js's own AgXToneMapping (tonemapping_pars_fragment.glsl.js, r187), in place on
// a linear sRGB colour: what to draw so that the colour comes out of the tone mapping as it is.
// The page's grade (grade.js) comes on top, for these colours as for all others.
const AGX_MIN_EV = -12.47393, AGX_MAX_EV = 4.026069;
const SRGB_TO_REC2020 = new THREE.Matrix3().fromArray([
  0.6274, 0.0691, 0.0164,
  0.3293, 0.9195, 0.0880,
  0.0433, 0.0113, 0.8956,
]);
const REC2020_TO_SRGB = SRGB_TO_REC2020.clone().invert();
const AGX_INSET_INV = new THREE.Matrix3().fromArray([
  0.856627153315983, 0.137318972929847, 0.11189821299995,
  0.0951212405381588, 0.761241990602591, 0.0767994186031903,
  0.0482516061458583, 0.101439036467562, 0.811302368396859,
]).invert();
const AGX_OUTSET_INV = new THREE.Matrix3().fromArray([
  1.1271005818144368, -0.1413297634984383, -0.14132976349843826,
  -0.11060664309660323, 1.157823702216272, -0.11060664309660294,
  -0.016493938717834573, -0.016493938717834257, 1.2519364065950405,
]).invert();
const v3 = new THREE.Vector3();
function agxCurve(x) {
  const x2 = x * x, x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
function invAgxCurve(y) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) * 0.5;
    if (agxCurve(mid) < y) lo = mid; else hi = mid;
  }
  return (lo + hi) * 0.5;
}
export function untoneMapAgX(c, exposure) {
  const gamma = (v) => Math.max(v, 1e-7) ** (1 / 2.2);
  const ev = (v) => 2 ** (AGX_MIN_EV + invAgxCurve(THREE.MathUtils.clamp(v, 0, 1)) * (AGX_MAX_EV - AGX_MIN_EV));
  v3.set(c.r, c.g, c.b).applyMatrix3(SRGB_TO_REC2020);
  v3.set(gamma(v3.x), gamma(v3.y), gamma(v3.z)).applyMatrix3(AGX_OUTSET_INV);
  v3.set(ev(v3.x), ev(v3.y), ev(v3.z)).applyMatrix3(AGX_INSET_INV).applyMatrix3(REC2020_TO_SRGB);
  const scale = 1 / Math.max(exposure, 1e-4);
  return c.setRGB(Math.max(v3.x, 0) * scale, Math.max(v3.y, 0) * scale, Math.max(v3.z, 0) * scale);
}
