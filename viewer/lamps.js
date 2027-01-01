// The street lamps (source/streetfurniture.py makes lamps.bin and says its format): a pole, with an
// arm where the head is over the street, or a wire over it with a mast where no wall holds it, and a head, plain shapes of usual sizes, whose
// heads glow at night (`setNight`) and light what is round them (`streetLight`, below). Instanced, one
// mesh of each for each CHUNK of the city, culled by the camera. Where a pole is thinner than a pixel it has three sides
// and a head only its top and its lens, and where a pole is lower than a pixel both are left out.
import * as THREE from 'three';
import { warmMaterials, loadBinary, fileCount, pixelsPerMetre, cullDistance } from './layer.js';
import { slice } from './slice.js';

const POLE = '#77797c', HEAD = '#d9d9d6';
const GLOW = new THREE.Color('#ffd49a');   // the heads at night
const CHUNK = 2000;   // m
const THICK = 0.14, HIGH = 10;   // m, a pole
const WIRE = 0.25;    // a wire's thickness, of a pole's
const LIGHT_UP_MS = 800;   // the light comes up over this long once the lamps are in, rather than all at once
const ARM = 0.6;      // an arm's thickness, of a pole's
const SINK = 0.5;     // m a mast reaches into the ground, which can be lower there than under the lamp

// The light the lamps throw at night, added in the shaders of what they light (`streetLight`), as
// the vehicles' headlights are (transit.js): no three.js lights, nothing to draw. Each lamp is a
// street luminaire with full cut-off and road optics: lamps stand 3 to 4 pole heights apart, so it
// sends most of its light along the street, some six times as much at 65 to 70° as straight down
// (the 'batwing'), and less behind it and past the far side, fading out softly. `lampGround` says
// what that gives on flat ground, in pole heights along and across the street: some 35% of the
// foot's 2 heights along, where the next lamp's light adds as much. The intensity in each direction
// follows from it, for walls and slopes. A lamp without a street lights a round place. The light the
// lit street gives back (`BOUNCE`) reaches farther than the light on it and fades up the facades,
// above the lamps' heads too. The lamps never move, so a grid over the city (CELL m squares) lists
// once, at load, the lamps that reach each square; a fragment looks up its square and adds those.
// No building stops the light: the backs of some houses are lit from the street, which shows little and
// would take a map for each lamp to avoid.
const CELL = 16;          // m
const LONG = 4.2;         // pole heights a lamp's light gets along its street
const WIDE = 3.9;         // and across it, from the middle of what it lights
const ROUND = 4.6;        // and all round, without a street
const LAMP_POWER = 0.8;   // irradiance at a pole's foot (directDiffuse; the sun's is some 0.7 by day)
const WALL = 0.6;         // the share a wall takes of what the lamp's optics would give it
const BOUNCE = 0.3;       // the light the lit street gives back, and the houses to each other: more than asphalt's own share (some 0.1)
const BELOW = 2;          // m under a lamp's foot from where its light fades, to none at twice that
const NEAR = 6;           // m², the square of the distance within which 1 / d² is eased
const LAMP_LIGHT = new THREE.Color('#ffd49a');   // as the heads: warm white LED, some 3000 K
const INDEX_WIDTH = 2048;   // RGBA16UI texels per row (4 uint16 lamp indices per texel)
const DATA_WIDTH = 2048;    // RGBA32F texels per row (2 texels per unique lamp, spatially sorted)
const COUNT_PACK = 256;     // packs cell count (0..255) and ceil(maxHeadZ * 10) into one uint32
const FAR_Z_BASE = 500;     // m subtracted from headZ in HalfFloat lampFar for ~0.06 m precision
const FAR_PX = [5.0, 9.5];  // m/px over which streetLampIrradiance blends to the 8 m lampFar field
const f = (v) => v.toFixed(3);   // a float in GLSL

const empty = () => {
  const t = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  return t;
};
const emptyGrid = () => {
  const t = new THREE.DataTexture(new Uint32Array(2), 1, 1, THREE.RGIntegerFormat, THREE.UnsignedIntType);
  t.needsUpdate = true;
  return t;
};
const emptyIndex = () => {
  const t = new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAIntegerFormat, THREE.UnsignedShortType);
  t.needsUpdate = true;
  return t;
};
const emptyFar = () => {
  const t = new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
};
// shared by every material that streetLight changes; `lampStrength` 0 (by day, or before the lamps
// are in) skips it all
const lampLook = {
  // per cell (RG32UI): .r = first texel in lampIndex (4 lamps per texel), .g = count | (ceil(maxHeadZ * 10) << 8)
  lampGrid: { value: emptyGrid() },
  lampIndex: { value: emptyIndex() },
  // unique lamps, two RGBA32F texels each (0.5 MB total): head (east, north, up from ORIGIN), pole height;
  // direction to street (east, north), how far its middle is in pole heights, and share (negative without street)
  lampData: { value: empty() },
  // height-aware distant irradiance per cell: (groundDirect, groundBounce, headZ - FAR_Z_BASE, pole)
  lampFar: { value: emptyFar() },
  lampFrom: { value: new THREE.Matrix4() },   // the scene to the lamps' frame (LV95 from ORIGIN)
  lampBounds: { value: new THREE.Vector3() },   // the grid's corner (east, north) and 1 / CELL
  lampColour: { value: LAMP_LIGHT.clone().multiplyScalar(LAMP_POWER) },
  lampStrength: { value: 0 },
  lampPixels: { value: 1000 },
};

const FAR_LIGHT_GLSL = /* glsl */`
  uniform sampler2D lampFar;
  uniform mat4 lampFrom;
  uniform vec3 lampBounds, lampColour;
  uniform float lampStrength;
  // height-aware cell approximation for distant pixels and far tree impostors
  float lampFarLight(vec2 gridPos, vec2 invSize, vec3 p, vec3 n, float facing, float wallFactor) {
    vec4 farVal = texture(lampFar, gridPos * invSize);
    if (farVal.r <= 0.0 && farVal.g <= 0.0) return 0.0;
    float headZ = farVal.b + ${f(FAR_Z_BASE)}, pole = max(farVal.a, 1.0), footZ = headZ - pole;
    float belowFade = 1.0 - smoothstep(${f(BELOW)}, ${f(2 * BELOW)}, footZ - p.z);
    if (belowFade <= 0.0) return 0.0;
    float heightFade = 1.0 - smoothstep(footZ + pole * 0.15, footZ + pole * 0.65, p.z);
    float sideScale = mix(0.25, 1.0, smoothstep(0.2, 0.7, max(n.z, 0.0)));
    float direct = farVal.r * belowFade * heightFade * sideScale * wallFactor;
    float up = max(p.z - footZ, 0.0);
    float bounce = farVal.g * belowFade * (pole * pole) / (pole * pole + up * up) * ${f(BOUNCE / 2)} * facing;
    return direct + bounce;
  }`;

const LIGHT_FAR_ONLY_GLSL = /* glsl */`
  ${FAR_LIGHT_GLSL}
  vec3 streetLampIrradiance(vec3 world, vec3 nWorld) {
    vec3 p = (lampFrom * vec4(world, 1.0)).xyz;
    vec2 gridPos = (p.xy - lampBounds.xy) * lampBounds.z;
    ivec2 size = textureSize(lampFar, 0) >> 1;
    if (any(lessThan(gridPos, vec2(0.0))) || any(greaterThanEqual(gridPos, vec2(size)))) return vec3(0.0);
    vec3 n = normalize(mat3(lampFrom) * nWorld);
    float facing = max(0.0, 1.0 - n.z - 0.25 * max(n.z, 0.0));
    float wallFactor = ${f(WALL)} + ${f(1 - WALL)} * max(n.z, 0.0);
    return lampColour * lampStrength * lampFarLight(gridPos, 1.0 / vec2(size), p, n, facing, wallFactor);
  }`;

const lightGlsl = (farPx) => /* glsl */`
  ${FAR_LIGHT_GLSL}
  uniform highp usampler2D lampGrid, lampIndex;
  uniform sampler2D lampData;
  uniform float lampPixels;
  // fade in [0, 1] at rotated street coordinates at; direct light is fade², bounce is fade
  float lampFade(vec2 at, bool everywhere) {
    vec2 end = at / (everywhere ? vec2(${f(ROUND)}) : vec2(${f(LONG)}, ${f(WIDE)}));
    float e2 = dot(end, end);
    if (e2 >= 1.0) return 0.0;
    vec2 core = at / (everywhere ? vec2(2.2) : vec2(3.4, 1.8));
    return (1.0 - e2) / (1.0 + dot(core, core));
  }
  // Direct lamp light from the cell's headZ-sorted lamp list (breaks once lamp.z <= p.z).
  float lampDirectLoop(int firstTexel, int count, vec3 p, vec3 n) {
    float sum = 0.0;
    uvec4 quad = uvec4(0u);
    for (int k = 0; k < count; k++) {
      int lane = k & 3;
      if (lane == 0) {
        int t = firstTexel + (k >> 2);
        quad = texelFetch(lampIndex, ivec2(t & ${INDEX_WIDTH - 1}, t >> 11), 0);
      }
      int id = int(lane == 0 ? quad.x : lane == 1 ? quad.y : lane == 2 ? quad.z : quad.w);
      int j = id << 1;
      ivec2 tc = ivec2(j & ${DATA_WIDTH - 1}, j >> 11);
      vec4 lamp = texelFetch(lampData, tc, 0);
      vec4 street = texelFetch(lampData, ivec2(tc.x + 1, tc.y), 0);
      vec3 d = lamp.xyz - p;
      if (d.z <= 0.0) break;
      float nd = dot(n, d);
      if (nd <= 0.0) continue;
      float pole = lamp.w, d2 = dot(d, d), d2e = d2 + 1e-4;
      if (d.z * d.z <= 0.0025 * d2e) continue;
      float share = abs(street.w) * (1.0 - smoothstep(${f(BELOW)}, ${f(2 * BELOW)}, d.z - pole));
      if (share <= 0.0) continue;
      vec2 rot = vec2(d.x * street.y - d.y * street.x, -(d.x * street.x + d.y * street.y));
      float f1 = lampFade(rot / d.z - vec2(0.0, street.z), street.w < 0.0);
      if (f1 > 0.0) {
        float h2 = pole * pole;
        sum += share * (f1 * f1) * nd * d2e / (d.z * d.z * d.z) * (h2 + ${f(NEAR)}) / (d2 + ${f(NEAR)});
      }
    }
    return sum;
  }
  // irradiance at p (in the scene), on a surface facing n
  vec3 streetLampIrradiance(vec3 world, vec3 nWorld) {
    vec3 p = (lampFrom * vec4(world, 1.0)).xyz;
    vec2 gridPos = (p.xy - lampBounds.xy) * lampBounds.z;
    ivec2 size = textureSize(lampGrid, 0);
    if (any(lessThan(gridPos, vec2(0.0))) || any(greaterThanEqual(gridPos, vec2(size)))) return vec3(0.0);
    vec3 n = normalize(mat3(lampFrom) * nWorld);
    // what faces up takes none of what the street gives back
    float facing = max(0.0, 1.0 - n.z - 0.25 * max(n.z, 0.0));
    float wallFactor = ${f(WALL)} + ${f(1 - WALL)} * max(n.z, 0.0);
    float meterPerPx = length(world - cameraPosition) / lampPixels;
    float farT = smoothstep(${f(farPx[0])}, ${f(farPx[1])}, meterPerPx);
    vec2 invSize = 1.0 / vec2(size);
    if (farT >= 1.0) {
      return lampColour * lampStrength * lampFarLight(gridPos, invSize, p, n, facing, wallFactor);
    }
    uvec2 cell = texelFetch(lampGrid, ivec2(gridPos), 0).rg;
    int count = int(cell.y & ${COUNT_PACK - 1}u);
    float maxHeadZ = float(cell.y >> 8u) * 0.1;
    float nearLight = 0.0;
    if (count > 0) {
      if (p.z < maxHeadZ) nearLight = lampDirectLoop(int(cell.x), count, p, n) * wallFactor;
      // Smooth street bounce from 8 m bilinear lampFar (continuous across maxHeadZ, O(1) on roofs & walls)
      if (facing > 0.0) {
        vec4 farVal = texture(lampFar, gridPos * invSize);
        if (farVal.g > 0.0) {
          float pole = max(farVal.a, 1.0), footZ = farVal.b + ${f(FAR_Z_BASE)} - pole;
          float belowFade = 1.0 - smoothstep(${f(BELOW)}, ${f(2 * BELOW)}, footZ - p.z);
          float up = max(p.z - footZ, 0.0);
          nearLight += farVal.g * belowFade * (pole * pole) / (pole * pole + up * up) * ${f(BOUNCE / 2)} * facing;
        }
      }
    }
    if (farT > 0.0) {
      float farLight = lampFarLight(gridPos, invSize, p, n, facing, wallFactor);
      nearLight = mix(nearLight, farLight, farT);
    }
    return lampColour * lampStrength * nearLight;
  }`;

// Adds the lamps' light to an outdoor MeshLambertMaterial whose fragment shader has its point in
// the scene as vCityWorld (city.js); after outdoorAmbient, so that the sun's share doesn't dim it.
// `farOnly` uses only the O(1) height-aware lampFar lookup (for distant tree impostors); `farPx` is over which
// m/px the others go over to it.
export function streetLight(shader, farOnly = false, farPx = FAR_PX) {
  Object.assign(shader.uniforms, lampLook);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${farOnly ? LIGHT_FAR_ONLY_GLSL : lightGlsl(farPx)}`)
    .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      if (lampStrength > 0.0)
        reflectedLight.directDiffuse += streetLampIrradiance(vCityWorld, cityN) * diffuseColor.rgb;`);
}

// The lamps' rows in lamps.bin: east, north, foot, height, the direction to the street and how far
// it is, how far a wire goes that way and the other (negative to a mast, 0 without one; 0 that way only: an arm), in m but for
// the direction, here in radians or NaN; and its share of LAMP_POWER
const COLUMNS = 9;
const lampRow = (rows, i) => {
  const [x, y, z, pole, facing, off, ahead, behind, share] = rows.subarray(COLUMNS * i, COLUMNS * (i + 1));
  return { x, y, z, pole, facing, off, ahead, behind, share };
};

const smoothstep = (e0, e1, x) => { const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1); return t * t * (3 - 2 * t); };
function lampFadeJs(atx, aty, everywhere) {
  const ex = atx / (everywhere ? ROUND : LONG), ey = aty / (everywhere ? ROUND : WIDE);
  const e2 = ex * ex + ey * ey;
  if (e2 >= 1) return 0;
  const cx = atx / (everywhere ? 2.2 : 3.4), cy = aty / (everywhere ? 2.2 : 1.8);
  return (1 - e2) / (1 + cx * cx + cy * cy);
}

// The grid of what reaches where, the compact L2-resident lamp table, and the height-aware
// distant lightmap, built in slices so the main thread never stalls.
async function lightGrid(rows, count) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const dataRows = Math.max(1, Math.ceil(2 * count / DATA_WIDTH));
  const data = new Float32Array(DATA_WIDTH * dataRows * 4);
  const lamps = new Array(count);
  for (let i = 0; i < count; i++) {
    const { x, y, z, pole, facing, off, share } = lampRow(rows, i), street = !Number.isNaN(facing);
    const cos = street ? Math.cos(facing) : 1, sin = street ? Math.sin(facing) : 0;
    const middle = street ? Math.min(off / pole, 1) : 0;
    const bx = x + cos * middle * pole, by = y + sin * middle * pole;
    const long = (street ? LONG : ROUND) * pole, wide = (street ? WIDE : ROUND) * pole;
    const r = Math.hypot(long, wide), s = street ? share : -share;
    x0 = Math.min(x0, bx - r); y0 = Math.min(y0, by - r); x1 = Math.max(x1, bx + r); y1 = Math.max(y1, by + r);
    const headZ = z + pole;
    lamps[i] = { x, y, z, headZ, pole, cos, sin, middle, share: s, bx, by, long, wide, r,
      tile: Math.floor(x / 64) * 4096 + Math.floor(y / 64) };
  }
  // Spatially sort lamps so every cell's lampData fetches land in 1-2 GPU cache lines
  lamps.sort((a, b) => a.tile - b.tile || b.headZ - a.headZ);
  for (let i = 0; i < count; i++) {
    const l = lamps[i];
    data.set([l.x, l.y, l.headZ, l.pole, l.cos, l.sin, l.middle, l.share], 8 * i);
  }
  await slice();
  const w = Math.ceil((x1 - x0) / CELL) + 1, h = Math.ceil((y1 - y0) / CELL) + 1;
  const cells = new Array(w * h), invCell = 1 / CELL;
  for (let i = 0; i < count; i++) {
    if ((i & 511) === 0) await slice();
    const { cos, sin, bx, by, long, wide, r } = lamps[i];
    const spread = CELL * 0.5 * (Math.abs(cos) + Math.abs(sin));
    const gy0 = Math.floor((by - r - y0) * invCell), gy1 = Math.floor((by + r - y0) * invCell);
    const gx0 = Math.floor((bx - r - x0) * invCell), gx1 = Math.floor((bx + r - x0) * invCell);
    for (let gy = gy0; gy <= gy1; gy++) {
      const dy = y0 + (gy + 0.5) * CELL - by;
      for (let gx = gx0; gx <= gx1; gx++) {
        const dx = x0 + (gx + 0.5) * CELL - bx;
        const u = Math.abs(dy * cos - dx * sin), v = Math.abs(dx * cos + dy * sin);
        // the whole box, not only the ellipse in it: below a lamp's foot its light reaches farther
        if (u > long + spread || v > wide + spread) continue;
        (cells[gy * w + gx] ??= []).push(i);
      }
    }
  }
  await slice();
  let texels = 0;
  for (let k = 0; k < cells.length; k++) {
    const c = cells[k];
    if (c) texels += (Math.min(c.length, COUNT_PACK - 1) + 3) >> 2;
  }
  const indexRows = Math.max(1, Math.ceil(texels / INDEX_WIDTH));
  const grid = new Uint32Array(2 * w * h), index = new Uint16Array(INDEX_WIDTH * indexRows * 4);
  const fw = w * 2, fh = h * 2;
  const far = new Uint16Array(4 * fw * fh), toHalf = THREE.DataUtils.toHalfFloat;
  const farH = new Float32Array(fw * fh), farP = new Float32Array(fw * fh);
  let atTexel = 0;
  for (let k = 0; k < cells.length; k++) {
    if ((k & 4095) === 0) await slice();
    const c = cells[k];
    if (!c) continue;
    // Sort each cell's lamps by headZ descending so the direct loop breaks once lamp.z <= p.z
    if (c.length > 1) c.sort((a, b) => lamps[b].headZ - lamps[a].headZ);
    const n = Math.min(c.length, COUNT_PACK - 1);
    const maxHeadZ = lamps[c[0]].headZ;
    let baseZ = 0, baseW = 0;
    const gx = k % w, gy = (k - gx) / w;
    const cx = x0 + (gx + 0.5) * CELL, cy = y0 + (gy + 0.5) * CELL;
    const startTexel = atTexel;
    for (let m = 0; m < n; m++) {
      const id = c[m], l = lamps[id];
      index[startTexel * 4 + m] = id;
      const dx = l.x - cx, dy = l.y - cy;
      const rotX = dx * l.sin - dy * l.cos, rotY = -(dx * l.cos + dy * l.sin);
      const f2 = lampFadeJs(rotX / l.pole, rotY / l.pole - l.middle, l.share < 0);
      const wt = Math.abs(l.share) * (f2 + 1e-3);
      baseZ += l.z * wt; baseW += wt;
    }
    atTexel += (n + 3) >> 2;
    grid[2 * k] = startTexel;
    grid[2 * k + 1] = n | (Math.max(0, Math.ceil(maxHeadZ * 10)) << 8);

    // 8 m height-aware lightmap (the 2×2 sub-cells of each 16 m cell, stored directly instead of averaged)
    baseZ /= baseW;
    for (let sy = 0; sy < 2; sy++) for (let sx = 0; sx < 2; sx++) {
      const px = x0 + (gx + 0.25 + 0.5 * sx) * CELL, py = y0 + (gy + 0.25 + 0.5 * sy) * CELL;
      // Pick the dominant upper deck at this 8 m texel so bridge deck lamps and river-bank lamps
      // never average into a fake mid-air elevation under arches.
      let topZ = -Infinity, sumD = 0, sumB = 0, sumW = 0, sumHead = 0, sumPole = 0;
      for (let m = 0; m < n; m++) {
        const l = lamps[c[m]];
        const dx = l.x - px, dy = l.y - py;
        const rotX = dx * l.sin - dy * l.cos, rotY = -(dx * l.cos + dy * l.sin);
        if (Math.abs(l.share) * lampFadeJs(rotX / l.pole, rotY / l.pole - l.middle, l.share < 0) > 0.08 && l.z > topZ) topZ = l.z;
      }
      const refZ = topZ > -Infinity ? topZ : baseZ;
      for (let m = 0; m < n; m++) {
        const l = lamps[c[m]], everywhere = l.share < 0;
        const dx = l.x - px, dy = l.y - py, dz = l.headZ - baseZ;
        const h2 = l.pole * l.pole, d2 = dx * dx + dy * dy + dz * dz, d2e = d2 + 1e-4;
        const rotX = dx * l.sin - dy * l.cos, rotY = -(dx * l.cos + dy * l.sin);
        const share = Math.abs(l.share) * (1 - smoothstep(BELOW, 2 * BELOW, dz - l.pole));
        if (share > 0 && dz > 0 && dz * dz > 0.0025 * d2e) {
          const f1 = lampFadeJs(rotX / dz, rotY / dz - l.middle, everywhere);
          if (f1 > 0) {
            sumD += share * (f1 * f1) * d2e / (dz * dz) * (h2 + NEAR) / (d2 + NEAR);
          }
        }
        const f2 = lampFadeJs(rotX / l.pole, rotY / l.pole - l.middle, everywhere);
        if (f2 > 0) {
          const bShare = Math.abs(l.share) * (1 - smoothstep(BELOW, 2 * BELOW, l.z - refZ));
          if (bShare > 0) {
            const up = Math.max(refZ - l.z, 0);
            const bTerm = bShare * f2 * h2 / (h2 + up * up);
            sumB += bTerm;
            if (Math.abs(refZ - l.z) <= 6) { sumHead += l.headZ * bTerm; sumPole += l.pole * bTerm; sumW += bTerm; }
          }
        }
      }
      const fk = (gy * 2 + sy) * fw + gx * 2 + sx;
      far[4 * fk] = toHalf(Math.min(sumD, 65000));
      far[4 * fk + 1] = toHalf(Math.min(sumB, 65000));
      farH[fk] = sumW > 0 ? sumHead / sumW : baseZ + 6;
      farP[fk] = sumW > 0 ? sumPole / sumW : 6;
    }
  }
  await slice();
  // Dilate headZ/pole by 1 texel into empty boundary texels so hardware bilinear filtering never blends headZ with 0
  for (let gy = 0; gy < fh; gy++) {
    if ((gy & 63) === 0) await slice();
    for (let gx = 0; gx < fw; gx++) {
      const k = gy * fw + gx;
      let hz = farH[k], pl = farP[k];
      if (!pl) {
        let sh = 0, sp = 0, sn = 0;
        for (let oy = -1; oy <= 1; oy++) {
          const ny = gy + oy;
          if (ny < 0 || ny >= fh) continue;
          for (let ox = -1; ox <= 1; ox++) {
            const nx = gx + ox;
            if (nx < 0 || nx >= fw) continue;
            const nk = ny * fw + nx;
            if (farP[nk]) { sh += farH[nk]; sp += farP[nk]; sn++; }
          }
        }
        if (sn) { hz = sh / sn; pl = sp / sn; }
      }
      far[4 * k + 2] = toHalf(pl ? hz - FAR_Z_BASE : 0);
      far[4 * k + 3] = toHalf(pl);
    }
  }
  const texture = (arr, width, height, format, type = THREE.FloatType) => {
    const t = new THREE.DataTexture(arr, width, height, format, type);
    t.needsUpdate = true;
    return t;
  };
  const farTex = texture(far, fw, fh, THREE.RGBAFormat, THREE.HalfFloatType);
  farTex.minFilter = farTex.magFilter = THREE.LinearFilter;
  return {
    grid: texture(grid, w, h, THREE.RGIntegerFormat, THREE.UnsignedIntType),
    index: texture(index, INDEX_WIDTH, indexRows, THREE.RGBAIntegerFormat, THREE.UnsignedShortType),
    data: texture(data, DATA_WIDTH, dataRows, THREE.RGBAFormat, THREE.FloatType),
    far: farTex,
    bounds: new THREE.Vector3(x0, y0, invCell),
  };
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

// `after`, if given, is waited for before night street lighting downloads lamps.bin;
// `detailAfter` is waited for before building 3D pole/head meshes (and before downloading by day).
export function createLamps({ url, frame, query = '', shade, extend, invalidate, after, detailAfter = after }) {
  const group = new THREE.Group();
  group.name = 'lamps';
  group.matrixAutoUpdate = false;
  const context = { shade, extend };
  const poleMaterial = material('lamps-pole', { color: POLE, flatShading: true }, context);
  const headMaterial = material('lamps-head', { color: HEAD, emissive: GLOW, emissiveIntensity: 0 }, context);
  // z is up here (LV95 and the height above the sea, from ORIGIN)
  const pole = new THREE.CylinderGeometry(0.05, 0.07, 1, 6, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
  const head = new THREE.BoxGeometry(0.6, 0.25, 0.1).translate(0.22, 0, 0);
  // from afar, the pole's three sides as wide together as its six; the head's faces to the sides are 10 cm high
  const farPole = new THREE.CylinderGeometry(0.058, 0.081, 1, 3, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
  const farHead = head.clone();
  farHead.setDrawRange(24, 12);   // a box's last two faces are those to z
  const retire = warmMaterials(group, [poleMaterial, headMaterial], { instanced: true });

  const chunks = [];
  let meshesReady = false, meshesDirty = true, failed = false, rows = null, lampCount = 0;
  let gridPromise = null, gridReady = false, since = null, up = 0, night = 0;
  const light = () => {
    const strength = (gridReady ? up : 0) * night;
    lampLook.lampStrength.value = strength;
    headMaterial.emissiveIntensity = 4 * strength;
  };
  const ensureGrid = () => {
    if (gridPromise || !rows) return;
    const r = rows, n = lampCount;
    rows = null;
    gridPromise = lightGrid(r, n).then(({ grid, index, data, far, bounds }) => {
      lampLook.lampGrid.value = grid;
      lampLook.lampIndex.value = index;
      lampLook.lampData.value = data;
      lampLook.lampFar.value = far;
      lampLook.lampBounds.value.copy(bounds);
      gridReady = true;
      since = performance.now();
      invalidate?.();
    }).catch((err) => {
      failed = true;
      console.warn(`no lamp grid: ${err.message}`);
      invalidate?.();
    });
  };

  let wakeNight;
  const nightNeeded = new Promise((done) => { wakeNight = done; });
  const loaded = Promise.race([
    Promise.resolve(detailAfter),
    Promise.resolve(after).then(() => nightNeeded),
  ]).then(() => loadBinary(url + query, night > 0 ? 'auto' : 'low')).then(async (buffer) => {
    const count = fileCount(buffer, 'CLMP', 'lamps', 4);
    const parsed = Float64Array.from(new Int32Array(buffer, 12, COLUMNS * count), (v, k) =>
      k % COLUMNS !== 4 ? v / 100 : v < 0 ? NaN : THREE.MathUtils.degToRad(v / 100));
    const origin = [2600000, 1200000];   // ORIGIN in source/transit.py
    group.matrix.copy(frame).multiply(new THREE.Matrix4().makeTranslation(origin[0], origin[1], 0));
    lampLook.lampFrom.value.copy(group.matrix).invert();
    rows = parsed;
    lampCount = count;
    // At night, build the street-lighting grid immediately ahead of the 3D pole/head details.
    if (night > 0) ensureGrid();
    await detailAfter;
    const byChunk = new Map();
    for (let i = 0; i < count; i++) {
      const key = `${Math.floor(parsed[COLUMNS * i] / CHUNK)},${Math.floor(parsed[COLUMNS * i + 1] / CHUNK)}`;
      if (!byChunk.has(key)) byChunk.set(key, []);
      byChunk.get(key).push(i);
    }
    const along = new THREE.Quaternion(), m4 = new THREE.Matrix4(), upVec = new THREE.Vector3(0, 0, 1), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    for (const [key, list] of byChunk) {
      await slice();
      const stands = [];   // the poles, wires and masts
      const heads = new THREE.InstancedMesh(head, headMaterial, list.length);
      list.forEach((i, k) => {
        const { x, y, z, pole: h, facing, ahead, behind } = lampRow(parsed, i);
        q.setFromAxisAngle(upVec, facing || 0);   // the head reaches out over the street
        if (!ahead && !behind) stands.push(new THREE.Matrix4().compose(p.set(x, y, z), q, s.set(1, 1, h)));
        else {
          const cos = Math.cos(facing), sin = Math.sin(facing), from = -Math.abs(behind), thick = ahead ? WIRE : ARM;
          along.setFromUnitVectors(upVec, s.set(cos, sin, 0));
          stands.push(new THREE.Matrix4().compose(p.set(x + cos * from, y + sin * from, z + h + 0.05), along, s.set(thick, thick, Math.abs(ahead) - from)));
          for (const off of [ahead < 0 && -ahead, behind < 0 && behind]) if (off) {
            stands.push(new THREE.Matrix4().compose(p.set(x + cos * off, y + sin * off, z - SINK), q, s.set(1, 1, h + SINK + 0.1)));
          }
        }
        heads.setMatrixAt(k, m4.compose(p.set(x, y, z + h), q, s.set(1, 1, 1)));
      });
      const poles = new THREE.InstancedMesh(pole, poleMaterial, stands.length);
      stands.forEach((stand, k) => poles.setMatrixAt(k, stand));
      for (const [mesh, part] of [[poles, 'poles'], [heads, 'heads']]) {
        mesh.name = `lamps: ${part} ${key}`;
        mesh.userData.outside = true;
        mesh.computeBoundingBox();
        mesh.computeBoundingSphere();
        group.add(mesh);
      }
      const box = heads.boundingBox.clone();
      if (poles.boundingBox) box.union(poles.boundingBox);
      chunks.push({ poles, heads, box });
    }
    group.updateMatrixWorld(true);
    meshesReady = true;
    meshesDirty = true;
    invalidate?.();
  }).catch((err) => { failed = true; throw err; });

  const camLocal = new THREE.Vector3();
  return {
    group,
    loaded,
    // the light grid still building or the light still coming up at night
    get loading() { return !failed && night > 0 && (!gridReady || up < 1); },
    get lit() { return lampLook.lampStrength.value > 0; },
    // before each frame, with the camera's matrices up to date; true while the light comes up
    update(camera, height, moved = true) {
      retire();
      if (moved || meshesDirty) {
        const pixels = pixelsPerMetre(camera, height);
        lampLook.lampPixels.value = pixels;
        if (meshesReady) {
          meshesDirty = false;
          camLocal.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(lampLook.lampFrom.value);
          const poleFar = cullDistance(pixels, THICK, HIGH);
          // Glowing lamp heads stay visible farther at night against dark streets than grey poles by day.
          const headFar = night > 0 ? poleFar * 2.5 : poleFar;
          for (const c of chunks) {
            const away = c.box.distanceToPoint(camLocal);
            c.poles.visible = away < poleFar;
            c.heads.visible = away < headFar;
            const near = away < THICK * pixels;
            c.poles.geometry = near ? pole : farPole;
            c.heads.geometry = near ? head : farHead;
          }
        }
      }
      if (!gridReady || up === 1) return false;
      up = Math.min(1, (performance.now() - since) / LIGHT_UP_MS);
      light();
      return night > 0;
    },
    // how dark it is, 0 by day to 1 at night
    setNight(amount) {
      if (night === amount) return;
      if ((night > 0) !== (amount > 0)) meshesDirty = true;
      night = amount;
      if (night > 0) {
        wakeNight();
        if (rows) ensureGrid();
      }
      light();
      invalidate?.();
    },
  };
}
