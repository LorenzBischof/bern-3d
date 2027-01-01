// Rain and snow falling through the air, drawn over the finished picture: drops and flakes in a
// world-wrapped 3D box positioned ahead of the camera, each falling on its own in the vertex shader
// (zero per-drop CPU work) so panning, rotating and zooming preserve true 3D parallax.
//
// Performance: frustum culling and depth occlusion against the city's depth buffer run once per drop
// in the vertex shader (collapsing occluded/off-screen quads before rasterization, zero fragment
// depth reads or discards), cutting instance count 3x while increasing on-screen rain visibility.
import * as THREE from 'three';

// m/s fall speed, wind carry share, max sideways drift, streak length & width (m), brightness,
// world box size (m at 1x scale), and max particle count.
const RAIN = { speed: 6.5, wind: 0.65, drift: 2.8, length: 0.34, width: 0.0055, light: 0.96,
  box: new THREE.Vector3(18, 13, 18), count: 8000 };
const SNOW = { speed: 0.85, wind: 0.35, drift: 1.0, length: 0, width: 0.016, light: 1.0,
  box: new THREE.Vector3(16, 11, 16), count: 5000 };
const NEAR_EYE = 6;     // m from eye to target up to which drops stay true to size
const PERIOD = 3600;    // s before wrap reset

const VERTEX = /* glsl */`
  #include <packing>
  attribute vec4 seed;
  uniform sampler2D tDepth;
  uniform vec3 box, velocity, center, moved, dryMin, dryMax;
  uniform float time, len, width, snow, sway, pixel, scale, near, far;
  varying vec2 vUv;
  varying float vAlpha;
  void main() {
    vec3 lo = center - 0.5 * box;
    // Slight per-drop speed variation (0.8..1.2x) and smooth drifting squall gusts
    vec3 p = seed.xyz * box + velocity * time * (0.8 + 0.4 * seed.w);
    p.xz += snow * sway * vec2(sin(time * (0.8 + 0.6 * seed.w) + seed.w * 40.0), cos(time * (0.7 + 0.5 * seed.w) + seed.w * 23.0));
    p = lo + mod(p - moved, box);

    // Quick frustum & dry-box rejection before computing quad geometry
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0;
    vUv = position.xy + 0.5;
    if (all(greaterThan(p, dryMin)) && all(lessThan(p, dryMax))) return;

    vec4 centerView = viewMatrix * vec4(p, 1.0);
    if (centerView.z > -near || centerView.z < -far) return;
    vec4 centerClip = projectionMatrix * centerView;
    vec2 ndc = centerClip.xy / centerClip.w;
    if (max(abs(ndc.x), abs(ndc.y)) > 1.08) return;

    // Single per-drop depth test in vertex shader: skip entire quad when behind a building/ground
    vec2 depthUv = ndc * 0.5 + 0.5;
    if (all(greaterThanEqual(depthUv, vec2(0.0))) && all(lessThanEqual(depthUv, vec2(1.0)))) {
      float sceneDepth = texture2D(tDepth, depthUv).x;
      if (sceneDepth < 1.0 && perspectiveDepthToViewZ(sceneDepth, near, far) > centerView.z) return;
    }

    float dist = -centerView.z;
    // Keep thin streaks at least ~1.25 px wide so they read crisply without aliasing
    float minW = 1.25 * pixel * dist;
    float w = max(width, minW);
    // Gentle near-camera defocus without huge overdraw quads
    float blur = 1.0 + 1.1 * (1.0 - smoothstep(0.5 * scale, 1.8 * scale, dist));
    w *= blur;

    vec3 off = abs(p - center) / (0.5 * box);
    float edgeFade = smoothstep(1.0, 0.72, max(off.x, off.z)) * smoothstep(1.0, 0.72, off.y);
    float nearFade = smoothstep(0.35 * scale, 0.85 * scale, dist);
    // Subtle spatial squall variation so rain drifts in natural sheets instead of uniform noise
    float gust = 0.72 + 0.28 * sin(dot(p.xz, vec2(0.025, 0.019)) / max(scale * 0.15, 1.0) + time * 0.45);
    // Keep midground streaks legible alongside foreground streaks instead of fading out to invisible
    float strength = 0.55 + 0.45 * fract(seed.w * 7.31);
    float energy = sqrt(clamp(width / w, 0.42, 1.0)) / sqrt(blur);
    vAlpha = energy * strength * gust * nearFade * edgeFade * (snow > 0.5 ? 0.92 : 0.72);
    if (vAlpha <= 0.01) return;

    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 side = right, along = up;
    float tall = w;
    if (snow < 0.5) {
      along = -normalize(velocity);
      vec3 across = cross(along, cameraPosition - p);
      if (dot(across, across) > 1e-8) side = normalize(across);
      // Slight speed-coupled streak length; clamp minimum screen length so distant drops stay streak-like
      tall = max(len * (0.85 + 0.35 * seed.w), 5.0 * pixel * dist);
    }
    vec4 viewPos = viewMatrix * vec4(p + side * position.x * w + along * position.y * tall, 1.0);
    gl_Position = projectionMatrix * viewPos;
  }`;

const FRAGMENT = /* glsl */`
  uniform vec3 color;
  uniform float fade, snow;
  varying vec2 vUv;
  varying float vAlpha;
  void main() {
    float a;
    if (snow > 0.5) {
      a = smoothstep(0.5, 0.24, length(vUv - 0.5));
    } else {
      // Crisp streak core with a natural tapered tail (brighter/denser near falling tip, soft upper trail)
      float across = smoothstep(0.5, 0.12, abs(vUv.x - 0.5));
      float along = smoothstep(0.0, 0.22, vUv.y) * smoothstep(1.0, 0.25, vUv.y);
      a = across * along;
    }
    gl_FragColor = vec4(color, a * fade * vAlpha);
  }`;

// how strong the fall is, up to 1 for heavy rain (8 mm/h) or snow (3 cm/h)
const strengthOf = (what, amount) => Math.min(1, Math.sqrt(amount / (what === 'snow' ? 3 : 8)));

// `dry` is a box in the scene in which nothing falls, for the inside of a model placed in the city; it
// may be set later. Without one (its min above its max) it falls everywhere.
export function createRain(depthTexture, { dry = new THREE.Box3(new THREE.Vector3(1, 1, 1), new THREE.Vector3()) } = {}) {
  const quad = new THREE.PlaneGeometry(1, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.getAttribute('position'));
  const most = Math.max(RAIN.count, SNOW.count), seeds = new Float32Array(4 * most);
  for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
  geometry.setAttribute('seed', new THREE.InstancedBufferAttribute(seeds, 4));
  geometry.instanceCount = 0;

  const uniforms = {
    tDepth: { value: depthTexture }, dryMin: { value: dry.min }, dryMax: { value: dry.max },
    box: { value: new THREE.Vector3() }, velocity: { value: new THREE.Vector3() },
    center: { value: new THREE.Vector3() }, moved: { value: new THREE.Vector3() },
    color: { value: new THREE.Color() },
    near: { value: 0.1 }, far: { value: 1000 }, time: { value: 0 }, scale: { value: 1 },
    len: { value: 0 }, width: { value: 0 }, snow: { value: 0 }, sway: { value: 0 }, fade: { value: 1 }, pixel: { value: 0.001 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT,
    transparent: true, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  const moved = new THREE.Vector3(), last = new THREE.Vector3(), boxCenter = new THREE.Vector3();
  const fall = new THREE.Vector3(), eye = new THREE.Vector3(), forward = new THREE.Vector3(), size = new THREE.Vector2();
  let kind = null, compiled = false, hasLast = false;

  return {
    set(what, amount, wind, brightness) {
      kind = what === 'snow' ? SNOW : what === 'rain' ? RAIN : null;
      if (!kind) { hasLast = false; return; }
      geometry.instanceCount = Math.round(kind.count * Math.max(0.12, strengthOf(what, amount)));
      const carried = Math.min(wind.length() * kind.wind, kind.drift * kind.speed);
      fall.copy(wind).setLength(carried).setY(-kind.speed);
      uniforms.snow.value = kind === SNOW ? 1 : 0;
      // Cool silver-white in daylight, legible silver-grey at night catching ambient city glow
      const l = 0.42 + (kind.light - 0.42) * brightness;
      uniforms.color.value.setRGB(l * 0.96, l * 0.98, l);
    },
    get falling() { return kind === SNOW ? 'snow' : kind === RAIN ? 'rain' : null; },
    visible() { return compiled && kind !== null; },
    draw(renderer, camera, now, target, fade = 1) {
      eye.setFromMatrixPosition(camera.matrixWorld);
      const scale = Math.max(1, eye.distanceTo(target) / NEAR_EYE);
      // Place the 3D wrapping volume ahead of the camera so drops fill the view frustum instead of wasting 75% behind it,
      // while still tracking world-space motion (`moved`) so panning and rotating keep true 3D parallax.
      forward.setFromMatrixColumn(camera.matrixWorld, 2).negate();
      boxCenter.copy(eye).addScaledVector(forward, 0.38 * kind.box.x * scale);
      if (!hasLast) { last.copy(boxCenter); hasLast = true; }
      moved.add(last.subVectors(boxCenter, last).divideScalar(scale));
      last.copy(boxCenter);
      uniforms.moved.value.copy(moved).multiplyScalar(scale);
      uniforms.center.value.copy(boxCenter);
      uniforms.box.value.copy(kind.box).multiplyScalar(scale);
      uniforms.velocity.value.copy(fall).multiplyScalar(scale);
      uniforms.scale.value = scale;
      uniforms.len.value = kind.length * scale;
      uniforms.width.value = kind.width * scale;
      uniforms.sway.value = 0.05 * scale;
      uniforms.fade.value = fade;
      uniforms.time.value = (now / 1000) % PERIOD;
      uniforms.near.value = camera.near;
      uniforms.far.value = camera.far;
      renderer.getDrawingBufferSize(size);
      uniforms.pixel.value = 2 / (camera.projectionMatrix.elements[5] * size.y);
      const autoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(mesh, camera);
      renderer.autoClear = autoClear;
    },
    compile(renderer, camera) {
      const target = renderer.getRenderTarget();
      renderer.setRenderTarget(null);
      const done = renderer.compileAsync(mesh, camera).then(() => { compiled = true; });
      renderer.setRenderTarget(target);
      return done;
    },
  };
}

// Precipitation mist veil over the city (city.js `extend`, before atmosphere.haze): uses horizonColor
// (already bound by atmosphere.haze) rather than sampling a cubemap per fragment across the entire city.
export const rainLook = { rainVeil: { value: 0 }, rainRange: { value: 3800 }, rainSky: { value: null } };
export function setRainLook(what, amount) {
  rainLook.rainVeil.value = what ? (what === 'snow' ? 0.45 + 0.45 * strengthOf(what, amount) : 0.30 + 0.34 * strengthOf(what, amount)) : 0;
  rainLook.rainRange.value = what === 'snow' ? 1400 : 4000;
}
export function rainVeil(shader) {
  Object.assign(shader.uniforms, rainLook);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
      #define RAIN_VEIL
      uniform float rainVeil, rainRange;`)
    .replace('#include <opaque_fragment>', `
      if (rainVeil > 0.0) {
        float rainDist = distance(vCityWorld, cameraPosition);
        outgoingLight = mix(outgoingLight, horizonColor, rainVeil * (1.0 - exp(-rainDist / rainRange)));
      }
      #include <opaque_fragment>`);
}
