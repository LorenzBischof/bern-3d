// The street lamps (source/streetfurniture.py makes lamps.bin and says its format): a pole, or a wire
// over the street with a mast where no wall holds it, and a head, plain shapes of usual sizes, whose
// heads glow at night (`setNight`) and light what is round them (`streetLight`, below). Instanced, one
// mesh of each for each CHUNK of the city, culled by the camera, and left out beyond FAR, the poles and
// wires beyond POLE_FAR, where they are a tenth of a pixel.
import * as THREE from 'three';
import { warmMaterials, loadBinary, fileCount } from './layer.js';

const POLE = '#77797c', HEAD = '#d9d9d6';
const GLOW = new THREE.Color('#ffd49a');   // the heads at night
const CHUNK = 1000;   // m
const HEAD_FAR_NIGHT = 2500;   // m (3D) from the camera to a chunk's lamps at night, when glowing heads read as dots
const HEAD_FAR_DAY = 900;      // m (3D) by day, where an unlit 10 cm tall head is ~0.1 px
const POLE_FAR = 650;          // m (3D) beyond which 12 cm poles and 3 cm wires are sub-pixel
const LIGHT_FAR = [1200, 2000]; // m over which streetLampIrradiance blends to the precomputed 2D cell lightmap
const FAR_MAX = 8.0;            // max encoded irradiance in lampFar (sqrt-mapped into Uint8)
const WIRE = 0.25;    // a wire's thickness, of a pole's
const LIGHT_UP_MS = 800;   // the light comes up over this long once the lamps are in, rather than all at once
const SINK = 0.5;     // m a mast reaches into the ground, which can be lower there than under the lamp

// The light the lamps throw at night, added in the shaders of what they light (`streetLight`), as
// the vehicles' headlights are (transit.js): no three.js lights, nothing to draw. Each lamp is a
// street luminaire with full cut-off and road optics: lamps stand 4 to 5 pole heights apart, so it
// sends most of its light along the street, some six times as much at 65 to 70° as straight down
// (the 'batwing'), and less behind it and past the far side, fading out softly. `lampGround` says
// what that gives on flat ground, in pole heights along and across the street: some 40% of the
// foot's 2 heights along, where the next lamp's light adds as much. The intensity in each direction
// follows from it, for walls and slopes. A lamp without a street lights a round place. The light the
// lit street gives back (`BOUNCE`) reaches farther than the light on it and fades up the facades,
// above the lamps' heads too. The lamps never move, so a grid over the city (CELL m squares) lists
// once, at load, the lamps that reach each square; a fragment looks up its square and adds those.
// No building stops the light: the backs of some houses are lit from the street, which shows little and
// would take a map for each lamp to avoid.
const CELL = 16;          // m
const LONG = 5;           // pole heights a lamp's light gets along its street
const WIDE = 4.6;         // and across it, from the middle of what it lights
const ROUND = 4.6;        // and all round, without a street
const LAMP_POWER = 0.8;   // irradiance at a pole's foot (directDiffuse; the sun's is some 0.7 by day)
const WALL = 0.6;         // the share a wall takes of what the lamp's optics would give it
const BOUNCE = 0.3;       // the light the lit street gives back, and the houses to each other: more than asphalt's own share (some 0.1)
const BELOW = 2;          // m under a lamp's foot from where its light fades, to none at twice that
const NEAR = 6;           // m², the square of the distance within which 1 / d² is eased
const LAMP_LIGHT = new THREE.Color('#ffd49a');   // as the heads: warm white LED, some 3000 K
const LIST_WIDTH = 4096;
const f = (v) => v.toFixed(3);   // a float in GLSL

const empty = () => {
  const t = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  return t;
};
const emptyFar = () => {
  const t = new THREE.DataTexture(new Uint8Array(2), 1, 1, THREE.RGFormat, THREE.UnsignedByteType);
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
};
// shared by every material that streetLight changes; `lampStrength` 0 (by day, or before the lamps
// are in) skips it all
const lampLook = {
  lampGrid: { value: empty() },     // per square: first entry in lampList, how many
  // the lamps of each square in turn, two texels each: head (east, north, up from ORIGIN), pole height;
  // the direction to the street (east, north), how far its middle is, in pole heights, and the lamp's
  // share of LAMP_POWER, negative without a street
  lampList: { value: empty() },
  lampFar: { value: emptyFar() },   // precomputed 2D cell-averaged (direct, bounce) irradiance for distant views
  lampFrom: { value: new THREE.Matrix4() },   // the scene to the lamps' frame (LV95 from ORIGIN)
  lampBounds: { value: new THREE.Vector3() },   // the grid's corner (east, north) and 1 / CELL
  lampColour: { value: LAMP_LIGHT.clone().multiplyScalar(LAMP_POWER) },
  lampStrength: { value: 0 },
};

const LIGHT_GLSL = /* glsl */`
  uniform sampler2D lampGrid, lampList, lampFar;
  uniform mat4 lampFrom;
  uniform vec3 lampBounds, lampColour;
  uniform float lampStrength;
  // the light on flat ground at q, in pole heights from the foot, for some 1 at the foot; the
  // street as in lampList
  float lampGround(vec2 q, vec4 street) {
    vec2 at = vec2(dot(q, vec2(-street.y, street.x)), dot(q, street.xy) - street.z);
    bool everywhere = street.w < 0.0;
    // the shape, and its faint end taken to 0 at the edge of what is listed (LONG, WIDE, ROUND)
    vec2 core = at / (everywhere ? vec2(2.2) : vec2(3.4, 1.8)), end = at / (everywhere ? vec2(${f(ROUND)}) : vec2(${f(LONG)}, ${f(WIDE)}));
    float fade = max(0.0, 1.0 - dot(end, end)) / (1.0 + dot(core, core));
    return fade * fade;
  }
  // irradiance at p (in the scene), on a surface facing n
  vec3 streetLampIrradiance(vec3 world, vec3 nWorld) {
    vec3 p = (lampFrom * vec4(world, 1.0)).xyz;
    vec3 n = normalize(mat3(lampFrom) * nWorld);
    vec2 gridPos = (p.xy - lampBounds.xy) * lampBounds.z;
    ivec2 size = textureSize(lampGrid, 0);
    if (any(lessThan(gridPos, vec2(0.0))) || any(greaterThanEqual(gridPos, vec2(size)))) return vec3(0.0);
    // what faces up takes none of what the street gives back
    float facing = max(0.0, 1.0 - n.z - 0.25 * max(n.z, 0.0));
    float wallFactor = ${f(WALL)} + ${f(1 - WALL)} * max(n.z, 0.0);
    float farT = smoothstep(${f(LIGHT_FAR[0])}, ${f(LIGHT_FAR[1])}, length(world - cameraPosition));
    vec3 farLight = vec3(0.0);
    if (farT > 0.0) {
      vec2 fv = texture2D(lampFar, gridPos / vec2(size)).rg;
      fv = fv * fv * ${f(FAR_MAX)};
      farLight = lampColour * lampStrength * (fv.x * wallFactor + fv.y * ${f(BOUNCE / 2)} * facing);
      if (farT >= 1.0) return farLight;
    }
    ivec2 cell = ivec2(texelFetch(lampGrid, ivec2(floor(gridPos)), 0).rg);
    int first = cell.x, count = cell.y;
    float sum = 0.0, bounce = 0.0;
    for (int k = 0; k < count; k++) {
      int j = 2 * (first + k);
      vec4 lamp = texelFetch(lampList, ivec2(j % ${LIST_WIDTH}, j / ${LIST_WIDTH}), 0);
      vec4 street = texelFetch(lampList, ivec2(j % ${LIST_WIDTH} + 1, j / ${LIST_WIDTH}), 0);
      float pole = lamp.w, share = abs(street.w);
      vec3 d = lamp.xyz - p;
      // what lies well below its foot is under the bridge it stands on, or behind the edge of a wall
      share *= 1.0 - smoothstep(${f(BELOW)}, ${f(2 * BELOW)}, d.z - pole);
      if (share <= 0.0) continue;
      float h2 = pole * pole, d2 = dot(d, d), inv = inversesqrt(d2 + 1e-4), c = d.z * inv, nd = dot(n, d) * inv;
      // 1 / d², eased within a few metres, where the head is no point (and a wall beside it would
      // burn out): the same at a pole's foot
      float lit = c > 0.05 ? lampGround(-d.xy / d.z, street) : 0.0;
      if (nd > 0.0 && lit > 0.0) {
        sum += share * lit / (c * c * c) * nd * (h2 + ${f(NEAR)}) / (d2 + ${f(NEAR)});
      }
      // the street round p's foot, lit by this lamp, lights what faces it, less with the height
      lit = facing > 0.0 ? lampGround(-d.xy / pole, street) : 0.0;
      if (lit > 0.0) {
        float up = max(p.z - lamp.z + pole, 0.0);
        bounce += share * sqrt(lit) * h2 / (h2 + up * up);
      }
    }
    // walls take less than the ground, and a share of what the street takes, back (BOUNCE)
    vec3 nearLight = lampColour * lampStrength * (sum * wallFactor + bounce * ${f(BOUNCE / 2)} * facing);
    return mix(nearLight, farLight, farT);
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

// The lamps' rows in lamps.bin: east, north, foot, height, the direction to the street and how far
// it is, how far a wire goes that way and the other (negative to a mast, 0 without one), in m but for
// the direction, here in radians or NaN; and its share of LAMP_POWER
const COLUMNS = 9;
const lampRow = (rows, i) => {
  const [x, y, z, pole, facing, off, ahead, behind, share] = rows.subarray(COLUMNS * i, COLUMNS * (i + 1));
  return { x, y, z, pole, facing, off, ahead, behind, share };
};

// The grid of what reaches where, from the lamps' rows.
function lightGrid(rows, count) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  // each lamp's street, and the box its light stays in: the middle, half the length and half the width
  const lamps = Array.from({ length: count }, (_, i) => {
    const { x, y, z, pole, facing, off, share } = lampRow(rows, i), street = !Number.isNaN(facing);
    const cos = street ? Math.cos(facing) : 1, sin = street ? Math.sin(facing) : 0;
    const middle = street ? Math.min(off / pole, 1) : 0;
    const box = { x: x + cos * middle * pole, y: y + sin * middle * pole, long: (street ? LONG : ROUND) * pole, wide: (street ? WIDE : ROUND) * pole };
    const r = Math.hypot(box.long, box.wide);
    x0 = Math.min(x0, box.x - r); y0 = Math.min(y0, box.y - r); x1 = Math.max(x1, box.x + r); y1 = Math.max(y1, box.y + r);
    return { x, y, z, pole, cos, sin, middle, share: street ? share : -share, box, r };
  });
  const w = Math.ceil((x1 - x0) / CELL) + 1, h = Math.ceil((y1 - y0) / CELL) + 1;
  const cells = new Array(w * h);
  lamps.forEach(({ cos, sin, box, r }, i) => {
    const spread = CELL / 2 * (Math.abs(cos) + Math.abs(sin));   // half a square, seen along the box's sides
    for (let gy = Math.floor((box.y - r - y0) / CELL); gy <= Math.floor((box.y + r - y0) / CELL); gy++) {
      for (let gx = Math.floor((box.x - r - x0) / CELL); gx <= Math.floor((box.x + r - x0) / CELL); gx++) {
        const dx = x0 + (gx + 0.5) * CELL - box.x, dy = y0 + (gy + 0.5) * CELL - box.y;
        const outside = Math.abs(dy * cos - dx * sin) > box.long + spread || Math.abs(dx * cos + dy * sin) > box.wide + spread;
        if (!outside) (cells[gy * w + gx] ??= []).push(i);
      }
    }
  });
  const entries = cells.reduce((s, c) => s + c.length, 0);
  const grid = new Float32Array(2 * w * h), list = new Float32Array(LIST_WIDTH * Math.ceil(2 * entries / LIST_WIDTH) * 4);
  const far = new Uint8Array(2 * w * h);
  const lampGroundJs = (qx, qy, cos, sin, middle, everywhere) => {
    const ax = -sin * qx + cos * qy, ay = cos * qx + sin * qy - middle;
    const cx = ax / (everywhere ? 2.2 : 3.4), cy = ay / (everywhere ? 2.2 : 1.8);
    const ex = ax / (everywhere ? ROUND : LONG), ey = ay / (everywhere ? ROUND : WIDE);
    const fade = Math.max(0, 1 - (ex * ex + ey * ey)) / (1 + cx * cx + cy * cy);
    return fade * fade;
  };
  let at = 0;
  cells.forEach((c, k) => {
    grid.set([at, c.length], 2 * k);
    const gx = k % w, gy = Math.floor(k / w);
    let sum = 0, bounce = 0;
    for (const i of c) {
      const { x, y, z, pole, cos, sin, middle, share } = lamps[i];
      list.set([x, y, z + pole, pole, cos, sin, middle, share], 8 * at++);
      const absShare = Math.abs(share), everywhere = share < 0, h2 = pole * pole;
      for (let sy = 0.25; sy < 1; sy += 0.5) for (let sx = 0.25; sx < 1; sx += 0.5) {
        const px = x0 + (gx + sx) * CELL, py = y0 + (gy + sy) * CELL;
        const dx = px - x, dy = py - y;
        const lit = lampGroundJs(dx / pole, dy / pole, cos, sin, middle, everywhere);
        if (lit > 0) {
          const d2 = dx * dx + dy * dy + h2;
          sum += absShare * lit * (d2 / h2) * (h2 + NEAR) / (d2 + NEAR);
          bounce += absShare * Math.sqrt(lit);
        }
      }
    }
    const encode = (v) => Math.min(255, Math.round(Math.sqrt(Math.max(0, v) / FAR_MAX) * 255));
    far[2 * k] = encode(sum * 0.25);
    far[2 * k + 1] = encode(bounce * 0.25);
  });
  const texture = (data, width, height, format, type = THREE.FloatType) => {
    const t = new THREE.DataTexture(data, width, height, format, type);
    t.needsUpdate = true;
    return t;
  };
  const farTex = texture(far, w, h, THREE.RGFormat, THREE.UnsignedByteType);
  farTex.minFilter = farTex.magFilter = THREE.LinearFilter;
  return { grid: texture(grid, w, h, THREE.RGFormat), list: texture(list, LIST_WIDTH, list.length / 4 / LIST_WIDTH, THREE.RGBAFormat),
    far: farTex, bounds: new THREE.Vector3(x0, y0, 1 / CELL) };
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

// `after`, if given, is waited for before the lamps are downloaded.
export function createLamps({ url, frame, query = '', shade, extend, invalidate, after }) {
  const group = new THREE.Group();
  group.name = 'lamps';
  group.matrixAutoUpdate = false;
  const context = { shade, extend };
  const poleMaterial = material('lamps-pole', { color: POLE, flatShading: true }, context);
  const headMaterial = material('lamps-head', { color: HEAD, emissive: GLOW, emissiveIntensity: 0 }, context);
  // z is up here (LV95 and the height above the sea, from ORIGIN)
  const pole = new THREE.CylinderGeometry(0.05, 0.07, 1, 6, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
  const head = new THREE.BoxGeometry(0.6, 0.25, 0.1).translate(0.22, 0, 0);
  const retire = warmMaterials(group, [poleMaterial, headMaterial], { instanced: true });

  const chunks = [];
  let since = null, up = 0, night = 0;   // when the lamps came in, and how far their light has come up
  const light = () => {
    lampLook.lampStrength.value = up * night;
    headMaterial.emissiveIntensity = 4 * up * night;
  };

  const loaded = Promise.resolve(after).then(() => loadBinary(url + query, 'auto')).then((buffer) => {
    const count = fileCount(buffer, 'CLMP', 'lamps', 3);
    const rows = Float64Array.from(new Int32Array(buffer, 12, COLUMNS * count), (v, k) =>
      k % COLUMNS !== 4 ? v / 100 : v < 0 ? NaN : THREE.MathUtils.degToRad(v / 100));
    const origin = [2600000, 1200000];   // ORIGIN in source/transit.py
    group.matrix.copy(frame).multiply(new THREE.Matrix4().makeTranslation(origin[0], origin[1], 0));
    lampLook.lampFrom.value.copy(group.matrix).invert();
    const byChunk = new Map();
    for (let i = 0; i < count; i++) {
      const key = `${Math.floor(rows[COLUMNS * i] / CHUNK)},${Math.floor(rows[COLUMNS * i + 1] / CHUNK)}`;
      if (!byChunk.has(key)) byChunk.set(key, []);
      byChunk.get(key).push(i);
    }
    const along = new THREE.Quaternion(), m4 = new THREE.Matrix4(), up = new THREE.Vector3(0, 0, 1), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    for (const [key, list] of byChunk) {
      const stands = [];   // the poles, wires and masts
      const heads = new THREE.InstancedMesh(head, headMaterial, list.length);
      list.forEach((i, k) => {
        const { x, y, z, pole: h, facing, ahead, behind } = lampRow(rows, i);
        q.setFromAxisAngle(up, facing || 0);   // the head reaches out over the street
        if (!ahead) stands.push(new THREE.Matrix4().compose(p.set(x, y, z), q, s.set(1, 1, h)));
        else {
          const cos = Math.cos(facing), sin = Math.sin(facing), from = -Math.abs(behind);
          along.setFromUnitVectors(up, s.set(cos, sin, 0));
          stands.push(new THREE.Matrix4().compose(p.set(x + cos * from, y + sin * from, z + h + 0.05), along, s.set(WIRE, WIRE, Math.abs(ahead) - from)));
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
        mesh.computeBoundingSphere();
        group.add(mesh);
      }
      const sphere = heads.boundingSphere.clone();
      if (poles.boundingSphere) sphere.union(poles.boundingSphere);
      chunks.push({ poles, heads, sphere });
    }
    group.updateMatrixWorld(true);
    const { grid, list, far, bounds } = lightGrid(rows, count);
    lampLook.lampGrid.value = grid;
    lampLook.lampList.value = list;
    lampLook.lampFar.value = far;
    lampLook.lampBounds.value.copy(bounds);
    since = performance.now();
    invalidate?.();
  });

  const camLocal = new THREE.Vector3();
  return {
    group,
    loaded,
    // the light still to come up
    get loading() { return since !== null && up < 1 && night > 0; },
    get lit() { return lampLook.lampStrength.value > 0; },
    // before each frame, with the camera's matrices up to date; true while the light comes up
    update(camera) {
      retire();
      if (since === null) return false;
      camLocal.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(lampLook.lampFrom.value);
      const headFar = night > 0 ? HEAD_FAR_NIGHT : HEAD_FAR_DAY;
      for (const c of chunks) {
        const away = c.sphere.distanceToPoint(camLocal);
        c.poles.visible = away < POLE_FAR;
        c.heads.visible = away < headFar;
      }
      if (up === 1) return false;
      up = Math.min(1, (performance.now() - since) / LIGHT_UP_MS);
      light();
      return night > 0;
    },
    // how dark it is, 0 by day to 1 at night
    setNight(amount) {
      if (night === amount) return;
      night = amount;
      light();
      invalidate?.();
    },
  };
}
