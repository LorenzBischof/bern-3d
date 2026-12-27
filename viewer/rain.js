// Rain and snow falling through the air, drawn over the finished picture: drops and flakes in a
// box round the point the view turns round, each falling on its own in the vertex shader (nothing
// per drop on the CPU), as games draw rain round a camera that moves about. The box wraps round in
// the world, so a drop stays where it is as the view turns or moves, and each is at its own depth,
// so they part the way things at different distances do. What the picture shows nearer than a
// drop (its depth) hides it, and nothing falls in the box `dry`. Nothing lies on the ground.
import * as THREE from 'three';

// m/s the drops fall at in still air; the share of the wind 10 m up that carries them along
// (lower down, between the houses, it blows less), and at most how many times their fall they
// go sideways (snow drifts gently in a street: more would look like a storm); a streak's length
// and a drop's or flake's width in m (a drop blurred by its fall, a flake of a few crystals); how
// bright it is by day; the box round the point looked at in m, and how many fall in it at most. A streak is
// the way of a drop in about 1/30 s, the blur the eye and a photo see. Drops of light to moderate
// rain (1 to 2 mm) fall at 4 to 6 m/s; at 7 m/s, that of heavy rain, it looks too fast.
const RAIN = { speed: 5, wind: 0.6, drift: 3, length: 0.15, width: 0.0035, light: 0.95,
  box: new THREE.Vector3(20, 14, 20), count: 24000 };
const SNOW = { speed: 0.8, wind: 0.3, drift: 1, length: 0, width: 0.014, light: 1,
  box: new THREE.Vector3(18, 12, 18), count: 12000 };
// m from the eye to the point it looks at up to which the rain is true to size
const NEAR_EYE = 6;
// s after which the fall starts over (a jump once an hour, against the loss of precision)
const PERIOD = 3600;

const VERTEX = /* glsl */`
  attribute vec4 seed;
  uniform vec3 box, velocity, center, moved, dryMin, dryMax;
  uniform float time, len, width, snow, sway, pixel, scale;
  varying vec2 vUv;
  varying float vAlpha, vViewZ;
  void main() {
    vec3 lo = center - 0.5 * box;
    vec3 p = seed.xyz * box + velocity * time * (0.85 + 0.3 * seed.w);
    // flakes sway
    p.xz += snow * sway * vec2(sin(time * (0.8 + 0.6 * seed.w) + seed.w * 40.0), cos(time * (0.7 + 0.5 * seed.w) + seed.w * 23.0));
    p = lo + mod(p - moved, box);
    // a drop narrower than a pixel is drawn a pixel wide, the fainter (but not by all of its share
    // of the pixel: games keep thin rain visible the same way); none right at the eye, and fading
    // towards the sides of the box, where they wrap round
    float dist = distance(p, cameraPosition);
    float w = max(width, pixel * dist);
    // close to the eye out of focus: wider and the fainter for it
    float blur = 1.0 + 2.0 * (1.0 - smoothstep(0.6 * scale, 2.5 * scale, dist));
    w *= blur;
    vec3 off = abs(p - center) / (0.5 * box);
    // each its own strength: a few catch the light, most are faint
    float strength = 0.25 + 0.75 * fract(seed.w * 7.31) * fract(seed.w * 7.31);
    vAlpha = sqrt(width / w) / sqrt(blur) * strength * smoothstep(0.4 * scale, 0.9 * scale, dist)
      * smoothstep(1.0, 0.75, max(off.x, off.z)) * smoothstep(1.0, 0.75, off.y);
    if (all(greaterThan(p, dryMin)) && all(lessThan(p, dryMax))) vAlpha = 0.0;
    // a streak along the fall, turned to the eye, or a flake facing it
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 side = right, along = up;
    float tall = w;
    if (snow < 0.5) {
      along = -normalize(velocity);
      vec3 across = cross(along, cameraPosition - p);
      if (dot(across, across) > 1e-8) side = normalize(across);
      tall = len;
    }
    vUv = position.xy + 0.5;
    vec4 view = viewMatrix * vec4(p + side * position.x * w + along * position.y * tall, 1.0);
    vViewZ = view.z;
    gl_Position = vAlpha > 0.0 ? projectionMatrix * view : vec4(2.0, 2.0, 2.0, 1.0);
  }`;

const FRAGMENT = /* glsl */`
  #include <packing>
  uniform sampler2D tDepth;
  uniform vec2 resolution;
  uniform vec3 color;
  uniform float near, far, fade, snow;
  varying vec2 vUv;
  varying float vAlpha, vViewZ;
  void main() {
    // behind what the picture shows
    float depth = texture2D(tDepth, gl_FragCoord.xy / resolution).x;
    if (depth < 1.0 && perspectiveDepthToViewZ(depth, near, far) > vViewZ) discard;
    // a round flake, or a streak fading at both ends
    float a = snow > 0.5 ? smoothstep(0.5, 0.3, length(vUv - 0.5))
      : (1.0 - abs(2.0 * vUv.x - 1.0)) * sin(3.14159265 * vUv.y);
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
    tDepth: { value: depthTexture }, dryMin: { value: dry.min }, dryMax: { value: dry.max }, resolution: { value: new THREE.Vector2(1, 1) },
    box: { value: new THREE.Vector3() }, velocity: { value: new THREE.Vector3() }, center: { value: new THREE.Vector3() }, moved: { value: new THREE.Vector3() },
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
  // how far the box has moved, in the size of the drops at the time: they stay where they are as it
  // moves, and round its middle as it grows
  const moved = new THREE.Vector3(), last = new THREE.Vector3();
  let kind = null, compiled = false;
  const fall = new THREE.Vector3(), eye = new THREE.Vector3(), size = new THREE.Vector2();

  return {
    // What falls: 'rain' or 'snow' at `amount` (mm/h of rain, cm/h of snow), or null; the wind
    // where it blows to in the scene, in m/s; brightness 0..1 of the drops in the light there is.
    set(what, amount, wind, brightness) {
      kind = what === 'snow' ? SNOW : what === 'rain' ? RAIN : null;
      if (!kind) return;
      // drizzle is a few drops
      geometry.instanceCount = Math.round(kind.count * Math.max(0.06, strengthOf(what, amount)));
      const carried = Math.min(wind.length() * kind.wind, kind.drift * kind.speed);
      fall.copy(wind).setLength(carried).setY(-kind.speed);
      uniforms.snow.value = kind === SNOW ? 1 : 0;
      // nearly white by day: shows against dark walls, little against the sky
      uniforms.color.value.setScalar(0.12 + (kind.light - 0.12) * brightness);
    },
    get falling() { return kind === SNOW ? 'snow' : kind === RAIN ? 'rain' : null; },
    // Whether anything falls, once compiled.
    visible() { return compiled && kind !== null; },
    // Over the picture on the screen, at now ms. The box goes with `center`: the point the view
    // turns round (in walking, the eye). From further off than NEAR_EYE, the box and the drops are
    // as much larger as the eye is further, so that the rain looks the same on the screen as from
    // close by and stays visible, as games seen from above draw it; close up it is true to size.
    // The streaks and the fall grow with it too, so that the rain looks and moves the same at
    // every distance, as from NEAR_EYE.
    // `fade` 0..1 takes it out gradually.
    draw(renderer, camera, now, center, fade = 1) {
      const scale = Math.max(1, eye.setFromMatrixPosition(camera.matrixWorld).distanceTo(center) / NEAR_EYE);
      uniforms.scale.value = scale;
      moved.add(last.subVectors(center, last).divideScalar(scale));
      last.copy(center);
      uniforms.moved.value.copy(moved).multiplyScalar(scale);
      uniforms.center.value.copy(center);
      uniforms.box.value.copy(kind.box).multiplyScalar(scale);
      uniforms.velocity.value.copy(fall).multiplyScalar(scale);
      uniforms.len.value = kind.length * scale;
      uniforms.width.value = kind.width * scale;
      uniforms.sway.value = 0.05 * scale;
      uniforms.fade.value = fade;
      uniforms.time.value = (now / 1000) % PERIOD;
      uniforms.near.value = camera.near;
      uniforms.far.value = camera.far;
      renderer.getDrawingBufferSize(size);
      uniforms.resolution.value.copy(size);
      uniforms.pixel.value = 2 / (camera.projectionMatrix.elements[5] * size.y);
      const autoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(mesh, camera);
      renderer.autoClear = autoClear;
    },
    // Its shaders, compiled where the driver can do it alongside, for the screen they are drawn
    // on; nothing falls before.
    compile(renderer, camera) {
      const target = renderer.getRenderTarget();
      renderer.setRenderTarget(null);
      const done = renderer.compileAsync(mesh, camera).then(() => { compiled = true; });
      renderer.setRenderTarget(target);
      return done;
    },
  };
}

// The city in the rain (its `extend`, city.js), before the haze: the ground and the roofs wet,
// darker and reflecting the sky, the more the flatter they lie and the lower they are seen (wet
// asphalt shines at a glance, not from above); and a veil of rain over the distance, into the sky
// at the horizon: 1 - exp(-d / range) of it, `veil` of that. A few lines in materials there
// anyway, no pass of their own. `rainLook.rainSky` is the sky's cube map. Water (`wets` false) gets
// only the veil: it is wet already. Leaves (`shines` false) get darker but reflect nothing: their normals are
// the crown's, which at its edge point away from the eye, and there they mirrored the sky in full, white.
export const rainLook = { rainWet: { value: 0 }, rainVeil: { value: 0 }, rainRange: { value: 3000 }, rainSky: { value: null } };
// How wet the city is and how thick the veil, for what falls ('rain', 'snow' or null) at `amount`
// (as in set()): denser in snow.
export function setRainLook(what, amount) {
  const strength = what ? strengthOf(what, amount) : 0;
  rainLook.rainWet.value = what === 'rain' ? 0.5 + 0.5 * strength : 0;
  rainLook.rainVeil.value = what ? 0.5 + 0.5 * strength : 0;
  rainLook.rainRange.value = what === 'snow' ? 1200 : 3000;
}
export function wetCity(shader, { wets = true, shines = true } = {}) {
  Object.assign(shader.uniforms, rainLook);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
      uniform samplerCube rainSky;
      uniform float rainWet, rainVeil, rainRange;`)
    .replace('#include <opaque_fragment>', `
      if (rainWet + rainVeil > 0.0) {
        vec3 toPoint = (vec4(-vViewPosition, 0.0) * viewMatrix).xyz;
        vec3 view = normalize(toPoint);
        vec3 up = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
        float wet = ${wets ? 'rainWet' : '0.0'} * smoothstep(0.5, 0.9, up.y);
        if (wet > 0.0) {
          outgoingLight *= 1.0 - 0.5 * wet;
          ${shines ? `float fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(-view, up), 0.0), 5.0);
          outgoingLight += wet * 0.4 * fresnel * textureCube(rainSky, reflect(view, up)).rgb;` : ''}
        }
        vec3 level = normalize(vec3(view.x, max(view.y, 0.02), view.z));
        outgoingLight = mix(outgoingLight, textureCube(rainSky, level).rgb, rainVeil * (1.0 - exp(-length(toPoint) / rainRange)));
      }
      #include <opaque_fragment>`);
}
