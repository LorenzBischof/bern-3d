// The street lamps (source/streetfurniture.py makes lamps.bin and says its format): a pole and a
// head, plain shapes of usual sizes, whose heads glow at night (`setNight`) and light what is round
// them (`streetLight`, below). Instanced, one mesh of each for each CHUNK of the city, culled by the
// camera, and left out beyond FAR, where a pole is less than a pixel.
import * as THREE from 'three';
import { warmMaterials, loadBinary, loadGzip, fileCount, jsonHeader } from './layer.js';

const POLE = '#77797c', HEAD = '#d9d9d6';
const GLOW = new THREE.Color('#ffd49a');   // the heads at night
const CHUNK = 1000;   // m
const FAR = 2500;     // m from the camera to a chunk's middle

// The light the lamps throw at night, added in the shaders of what they light (`streetLight`), as
// the vehicles' headlights are (transit.js): no three.js lights, nothing to draw. Each
// lamp is a street luminaire with full cut-off: its intensity rises from straight down to a band at
// some 60° (as the usual wide road optics, which even out the ground between poles), then fades out
// to nothing at the horizontal. Under a pole of height h, the ground is as bright at the foot as
// `LAMP_POWER`, a quarter of that at 2h and next to nothing at 4h, beyond which the light is left
// out (`REACH`). A wall takes the share that faces the lamp (less: `WALL`), and the light the street
// below gives back (`BOUNCE`), which fades up the facade, above the lamp's head too. The lamps never
// move, so a grid over the city (CELL m squares) lists once, at load, the lamps that reach each
// square; a fragment looks up its square and adds those. The buildings stop the light: how far each
// lamp's gets is worked out by the build (build/shadows.mjs, which has the format), in a slot of
// one texture for each lamp, and loaded once it gets dark.
const CELL = 16;          // m
const REACH = 4;          // pole heights: how far a lamp's light is drawn
const LAMP_POWER = 1.2;   // irradiance at a pole's foot (directDiffuse; the sun's is some 0.7 by day)
const WALL = 0.35;        // the share a wall takes of what the lamp's optics would give it
const BOUNCE = 0.12;      // the share of the light the street gives back (asphalt and pavement)
const NEAR = 6;           // m², the square of the distance within which 1 / d² is eased
const LAMP_LIGHT = new THREE.Color('#ffd49a');   // as the heads: warm white LED, some 3000 K
const LIST_WIDTH = 4096;
const RETRY_MS = 60000;   // before shadows that failed are asked for again
const SLOTS = 64, SLOT = 48, SHADOW_RANGE = 26;   // as in build/shadows.mjs: slots a row, texels a slot's side, m
const SLOT_STEP = 32;     // m, above any pole: a lamp's slot goes with its pole's height, as slot * SLOT_STEP + height
const f = (v) => v.toFixed(3);   // a float in GLSL

const empty = () => {
  const t = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  return t;
};
// shared by every material that streetLight changes; `lampStrength` 0 (by day, or before the lamps
// are in) skips it all
const lampLook = {
  lampGrid: { value: empty() },     // per square: first entry in lampList * 64 + how many
  lampList: { value: empty() },     // the lamps of each square in turn: head (east, north, up from ORIGIN), pole height and slot
  lampShadows: { value: null },     // how far each lamp's light gets, in slots
  lampFrom: { value: new THREE.Matrix4() },   // the scene to the lamps' frame (LV95 from ORIGIN)
  lampBounds: { value: new THREE.Vector3() },   // the grid's corner (east, north) and 1 / CELL
  lampColour: { value: LAMP_LIGHT.clone().multiplyScalar(LAMP_POWER) },
  lampStrength: { value: 0 },
};

const LIGHT_GLSL = /* glsl */`
  uniform sampler2D lampGrid, lampList, lampShadows;
  uniform mat4 lampFrom;
  uniform vec3 lampBounds, lampColour;
  uniform float lampStrength;
  // the intensity towards c, the cosine from straight down, for the same at the foot: rising to
  // 60°, then fading out to the horizontal
  float lampBeam(float c) {
    float cut = smoothstep(0.05, 0.5, c);
    return (1.0 + 1.4 * (1.0 - smoothstep(0.5, 1.0, c))) * cut * cut;
  }
  // how much of a lamp's light gets to a point, from the point to the lamp: between the four
  // texels round its direction, within 20 cm of what they say
  float lampReaching(vec3 d, int slot) {
    vec2 q = vec2(-d.x - d.y, d.y - d.x) / (abs(d.x) + abs(d.y) + abs(d.z) + 1e-5) * ${f(SLOT / 2 - 1)} + ${f(SLOT / 2 - 0.5)};
    ivec2 t = ivec2(slot % ${SLOTS}, slot / ${SLOTS}) * ${SLOT} + ivec2(floor(q));
    vec4 reach = vec4(texelFetch(lampShadows, t, 0).r, texelFetch(lampShadows, t + ivec2(1, 0), 0).r,
      texelFetch(lampShadows, t + ivec2(0, 1), 0).r, texelFetch(lampShadows, t + ivec2(1), 0).r) * ${f(SHADOW_RANGE)};
    vec4 lit = clamp((reach - min(length(d) - 0.1, ${f(SHADOW_RANGE - 0.01)})) * 5.0 + 1.0, 0.0, 1.0);
    vec2 s = fract(q);
    return mix(mix(lit.x, lit.y, s.x), mix(lit.z, lit.w, s.x), s.y);
  }
  // irradiance at p (in the scene), on a surface facing n
  vec3 streetLampIrradiance(vec3 world, vec3 nWorld) {
    vec3 p = (lampFrom * vec4(world, 1.0)).xyz;
    vec3 n = normalize(mat3(lampFrom) * nWorld);
    ivec2 g = ivec2(floor((p.xy - lampBounds.xy) * lampBounds.z));
    ivec2 size = textureSize(lampGrid, 0);
    if (any(lessThan(g, ivec2(0))) || any(greaterThanEqual(g, size))) return vec3(0.0);
    float cell = texelFetch(lampGrid, g, 0).r;
    int first = int(cell / 64.0), count = int(mod(cell, 64.0));
    float sum = 0.0, bounce = 0.0;
    // what faces up takes none of what the street gives back
    float facing = max(0.0, 1.0 - n.z - 0.25 * max(n.z, 0.0));
    for (int k = 0; k < 64; k++) {
      if (k >= count) break;
      int j = first + k;
      vec4 lamp = texelFetch(lampList, ivec2(j % ${LIST_WIDTH}, j / ${LIST_WIDTH}), 0);
      int slot = int(lamp.w) / ${SLOT_STEP};
      float pole = lamp.w - float(slot * ${SLOT_STEP});
      vec3 d = lamp.xyz - p;
      float h2 = pole * pole, d2 = dot(d, d), inv = inversesqrt(d2 + 1e-4), c = d.z * inv, nd = dot(n, d) * inv;
      // 1 / d², eased within a few metres, where the head is no point (and a wall beside it would
      // burn out): the same at a pole's foot
      if (nd > 0.0 && c > 0.05) {
        // a wall's own shadow is looked up out from the wall, farther the flatter the light falls on it
        float off = min(0.95, 0.12 + 0.055 * d2 * inv * sqrt(max(0.0, 1.0 - nd * nd)));
        sum += lampReaching(d - vec3(off * n.xy, 0.0), slot) * lampBeam(c) * nd * (h2 + ${f(NEAR)}) / (d2 + ${f(NEAR)});
      }
      // the street round p's foot, lit by this lamp, lights what faces it, less with the height
      if (facing > 0.0) {
        float r2 = dot(d.xy, d.xy), cg = pole * inversesqrt(h2 + r2), up = max(p.z - lamp.z + pole, 0.0);
        bounce += lampReaching(vec3(d.xy - (1.0 + 0.18 * min(up, 6.0)) * n.xy, pole), slot)
          * lampBeam(cg) * cg * (h2 + ${f(NEAR)}) / (h2 + r2 + ${f(NEAR)}) * h2 / (h2 + up * up);
      }
    }
    // the optics send little light back towards the houses (a house-side shield): walls take less
    // than the ground; and a share of what the street takes, back (BOUNCE)
    return lampColour * lampStrength * (sum * (${f(WALL)} + ${f(1 - WALL)} * max(n.z, 0.0))
      + bounce * ${f(BOUNCE / 2)} * facing);
  }`;

// Adds the lamps' light to an outdoor MeshLambertMaterial whose fragment shader has its point in
// the scene as vCityWorld (city.js); after outdoorAmbient, so that the sun's share doesn't dim it.
export function streetLight(shader) {
  Object.assign(shader.uniforms, lampLook);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${LIGHT_GLSL}`)
    .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      if (lampStrength > 0.0)
        reflectedLight.directDiffuse += streetLampIrradiance(vCityWorld, (vec4(geometryNormal, 0.0) * viewMatrix).xyz) * diffuseColor.rgb;`);
}

// The grid of what reaches where, from the lamps' rows (east, north, ground, height in cm).
function lightGrid(rows, count) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, reachMax = 0;
  for (let i = 0; i < count; i++) {
    const j = 4 * i, x = rows[j], y = rows[j + 1], h = rows[j + 3];
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    reachMax = Math.max(reachMax, REACH * h);
  }
  x0 -= reachMax; y0 -= reachMax;
  const w = Math.ceil((x1 + reachMax - x0) / CELL), h = Math.ceil((y1 + reachMax - y0) / CELL);
  const cells = new Array(w * h);
  for (let i = 0; i < count; i++) {
    const j = 4 * i, x = rows[j], y = rows[j + 1], pole = rows[j + 3];
    const r = REACH * pole;
    for (let gy = Math.floor((y - r - y0) / CELL); gy <= Math.floor((y + r - y0) / CELL); gy++) {
      for (let gx = Math.floor((x - r - x0) / CELL); gx <= Math.floor((x + r - x0) / CELL); gx++) {
        // the nearest point of the square to the lamp
        const nx = Math.max(x0 + gx * CELL, Math.min(x, x0 + (gx + 1) * CELL));
        const ny = Math.max(y0 + gy * CELL, Math.min(y, y0 + (gy + 1) * CELL));
        if (Math.hypot(nx - x, ny - y) > r) continue;
        (cells[gy * w + gx] ??= []).push(i);
      }
    }
  }
  const entries = cells.reduce((s, c) => s + c.length, 0);
  const grid = new Float32Array(w * h), list = new Float32Array(LIST_WIDTH * Math.ceil(entries / LIST_WIDTH) * 4);
  let at = 0, most = 0;
  cells.forEach((c, k) => {
    // more than 63 can't be told; the nearest would be the ones to keep, but no square comes near
    const n = Math.min(c.length, 63);
    most = Math.max(most, c.length);
    grid[k] = at * 64 + n;
    for (let a = 0; a < n; a++) {
      const i = c[a];
      const j = 4 * i, x = rows[j], y = rows[j + 1], z = rows[j + 2], pole = rows[j + 3];
      const dst = 4 * at++;
      list[dst] = x; list[dst + 1] = y; list[dst + 2] = z + pole; list[dst + 3] = i * SLOT_STEP + pole;
    }
  });
  if (most > 63) console.warn(`lamps: ${most} lamps reach one square, only 63 are lit`);
  const texture = (data, width, height, format) => {
    const t = new THREE.DataTexture(data, width, height, format, THREE.FloatType);
    t.needsUpdate = true;
    return t;
  };
  return { grid: texture(grid, w, h, THREE.RedFormat), list: texture(list, LIST_WIDTH, list.length / 4 / LIST_WIDTH, THREE.RGBAFormat),
    bounds: new THREE.Vector3(x0, y0, 1 / CELL) };
}

function material(name, options, { shade, extend }) {
  const m = new THREE.MeshLambertMaterial(options);
  m.customProgramCacheKey = () => name;
  m.onBeforeCompile = (shader) => {
    // Only the underside of the head emits. Use the box normal before the instance
    // and city transforms, so the housing stays dark in any embedding frame.
    if (options.emissive) {
      shader.vertexShader = 'varying float lens;\n' + shader.vertexShader.replace(
        '#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n lens = max(-normal.z, 0.0);');
      shader.fragmentShader = 'varying float lens;\n' + shader.fragmentShader.replace(
        '#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance *= lens;');
    }
    shade(shader);
    extend?.(shader, 'lamps');
  };
  return m;
}

// `after`, if given, is waited for before the lamps are downloaded; their shadows (`shadowsUrl`)
// also for the night.
export function createLamps({ url, shadowsUrl, frame, query = '', shade, extend, invalidate, after }) {
  const group = new THREE.Group();
  group.name = 'lamps';
  group.matrixAutoUpdate = false;
  const context = { shade, extend };
  const poleMaterial = material('lamps-pole', { color: POLE, flatShading: true }, context);
  const headMaterial = material('lamps-head', { color: HEAD, emissive: GLOW, emissiveIntensity: 0 }, context);
  // z is up here (LV95 and the height above the sea, from ORIGIN)
  const pole = new THREE.CylinderGeometry(0.05, 0.07, 1, 6).rotateX(Math.PI / 2).translate(0, 0, 0.5);
  const head = new THREE.BoxGeometry(0.5, 0.25, 0.12);
  const retire = warmMaterials(group, [poleMaterial, headMaterial], { instanced: true });

  const chunks = [];
  let listed = 0, night = 0;
  // the lamps are lit once both the lists and the shadows are in, or without shadows while they fail:
  // those are then asked for again as setNight is called, RETRY_MS later at the earliest
  let asked = false, retryAt = 0, waiting = false, shadowed = false;
  function light() {
    if (night && listed && !asked && performance.now() >= retryAt) {
      asked = true;
      waiting = !retryAt;
      loadGzip(shadowsUrl + query).then((buffer) => {
        const { head, at } = jsonHeader(buffer, 'CLSH', 'shadows/lamps');
        if (head.count !== listed || head.columns !== SLOTS || head.slot !== SLOT || head.range !== SHADOW_RANGE)
          throw new Error('shadows/lamps.bin: not of these lamps');
        return new Uint8Array(buffer, at);
      }).catch((e) => {
        console.warn(`no lamp shadows: ${e.message}`);
        asked = false;
        retryAt = performance.now() + RETRY_MS;
        return null;
      }).then((shadows) => {
        waiting = false;
        if (!shadows && lampLook.lampShadows.value) return;
        shadowed = Boolean(shadows);
        lampLook.lampShadows.value?.dispose();
        const width = SLOTS * SLOT, height = SLOT * Math.ceil(listed / SLOTS);
        const texels = shadows ?? new Uint8Array(width * height).fill(255);
        lampLook.lampShadows.value = new THREE.DataTexture(texels, width, height, THREE.RedFormat);
        lampLook.lampShadows.value.needsUpdate = true;
        light();
        invalidate?.();
      });
    }
    lampLook.lampStrength.value = lampLook.lampShadows.value ? night : 0;
  }

  const loaded = Promise.resolve(after).then(() => loadBinary(url + query)).then((buffer) => {
    const count = fileCount(buffer, 'CLMP', 'lamps');
    const rows = Float64Array.from(new Int32Array(buffer, 12, 4 * count), (cm) => cm / 100);
    const origin = [2600000, 1200000];   // ORIGIN in source/transit.py
    group.matrix.copy(frame).multiply(new THREE.Matrix4().makeTranslation(origin[0], origin[1], 0));
    lampLook.lampFrom.value.copy(group.matrix).invert();
    const byChunk = new Map();
    for (let i = 0; i < count; i++) {
      const key = `${Math.floor(rows[4 * i] / CHUNK)},${Math.floor(rows[4 * i + 1] / CHUNK)}`;
      if (!byChunk.has(key)) byChunk.set(key, []);
      byChunk.get(key).push(i);
    }
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    for (const [key, list] of byChunk) {
      const poles = new THREE.InstancedMesh(pole, poleMaterial, list.length);
      const heads = new THREE.InstancedMesh(head, headMaterial, list.length);
      list.forEach((i, k) => {
        const j = 4 * i, x = rows[j], y = rows[j + 1], z = rows[j + 2], h = rows[j + 3];
        poles.setMatrixAt(k, m4.compose(p.set(x, y, z), q, s.set(1, 1, h)));
        heads.setMatrixAt(k, m4.compose(p.set(x, y, z + h), q, s.set(1, 1, 1)));
      });
      for (const [mesh, part] of [[poles, 'poles'], [heads, 'heads']]) {
        mesh.name = `lamps: ${part} ${key}`;
        mesh.userData.outside = true;
        mesh.computeBoundingSphere();
        group.add(mesh);
      }
      const [cx, cy] = key.split(',').map(Number);
      chunks.push({ meshes: [poles, heads], middle: new THREE.Vector3((cx + 0.5) * CHUNK, (cy + 0.5) * CHUNK, 0) });
    }
    group.updateMatrixWorld(true);
    const { grid, list, bounds } = lightGrid(rows, count);
    lampLook.lampGrid.value = grid;
    lampLook.lampList.value = list;
    lampLook.lampBounds.value.copy(bounds);
    listed = count;
    light();
    invalidate?.();
  });

  const camLocal = new THREE.Vector3();
  return {
    group,
    loaded,
    // their shadows still to come
    get loading() { return waiting; },
    // whether they are in
    get shadowed() { return shadowed; },
    // before each frame, with the camera's matrices up to date
    update(camera) {
      retire();
      if (!chunks.length) return;
      camLocal.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(lampLook.lampFrom.value);
      for (const c of chunks) {
        const near = Math.hypot(camLocal.x - c.middle.x, camLocal.y - c.middle.y) < FAR;
        for (const m of c.meshes) m.visible = near;
      }
    },
    // how dark it is, 0 by day to 1 at night
    setNight(amount) {
      if (night === amount) {
        if (!asked) light();
        return;
      }
      night = amount;
      headMaterial.emissiveIntensity = 4 * amount;
      light();
      invalidate?.();
    },
  };
}
