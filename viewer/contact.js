// Contact shadows: less of the sky's light reaches a lane, a courtyard or the foot of a wall. A pixel reads how built on its
// surroundings are from a map that the build has made (build/contact.mjs).
import * as THREE from 'three';
import { jsonHeader, loadGzip, onceNeeded } from './layer.js';

const SIDE = 250, PAD = 1, EDGE = SIDE + 2 * PAD;   // cells of a tile, and round it, as in build/contact.mjs
const RANGES = EDGE / 2;   // rows in the first layer, more than the city has tiles
const CLEAR = 1;      // m that the roofs have to be higher, or a flat roof or a garage's top would shade itself, as the map is coarse
const DEEP = 5;       // m below that for most of the shade
const STRENGTH = 0.9, MOST = 0.6;   // of the sky's light, what it takes where all round is built on, and at most
const OF_SUN = 0.25;  // it takes this much as much of the sun's light
const OUT = 3;        // m in front of a wall that it is looked up, or its own roof would count
const LAYERS_A_FRAME = 3;            // unpacked and given to the GPU in a frame, of some 120
const REVEAL_MS = 250;               // it fades in once, as it is first there
const f = (v) => v.toFixed(3);

const mapOf = (data, side, layers) => Object.assign(new THREE.DataArrayTexture(data, side, side, layers),
  { format: THREE.RGFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, unpackAlignment: 1, needsUpdate: true });
const NONE = mapOf(new Uint8Array(2), 1, 1);
// Shared by every material that contactShadow changes. One texture, a layer for each tile, as the materials use nearly all of the 16 that WebGL
// promises: its first layer says which of them is where, 0 for none, and RANGES rows further north the range of that one's heights.
const look = {
  contactMap: { value: NONE },
  contactFrom: { value: new THREE.Matrix4() },   // the scene to the map: cells east and north, and m above its floor
  contactStep: { value: 1 },                     // m of a step of a tile's range
  contactShare: { value: 0 },                    // how much of it to show; 0 skips it
};

// Into an outdoor MeshLambertMaterial's shader, after all that adds light to it, as what is replaced last comes first there:
// the sun's and the sky's light is dimmed, not the lamps'. Its fragment shader has vCityWorld and cityN (city.js).
export function contactShadow(shader) {
  Object.assign(shader.uniforms, look);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
      uniform highp sampler2DArray contactMap;
      uniform mat4 contactFrom;
      uniform float contactShare, contactStep;
      // the share of the sky's light that reaches a point of the scene on a surface facing n
      float contactAt(vec3 world, vec3 n) {
        vec3 p = (contactFrom * vec4(world + ${f(OUT)} * vec3(n.x, 0.0, n.z), 1.0)).xyz;
        vec2 tile = floor(p.xy / ${f(SIDE)});
        if (any(lessThan(tile, vec2(0.0))) || any(greaterThanEqual(tile, vec2(${f(RANGES)})))) return 1.0;
        float layer = floor(texelFetch(contactMap, ivec3(tile, 0), 0).r * 255.0 + 0.5);
        if (layer == 0.0) return 1.0;
        vec2 range = texelFetch(contactMap, ivec3(tile + vec2(0.0, ${f(RANGES)}), 0), 0).rg * 255.0 * contactStep;
        vec2 built = textureLod(contactMap, vec3((p.xy - tile * ${f(SIDE)} + ${f(PAD)}) / ${f(EDGE)}, layer), 0.0).rg;
        float below = max(range.x + built.g * range.y - p.z - ${f(CLEAR)}, 0.0) / ${f(DEEP)};
        return 1.0 - min(${f(STRENGTH)} * built.r, ${f(MOST)}) * (1.0 - exp(-below * below));
      }`)
    .replace('#include <lights_fragment_end>', `
      #include <lights_fragment_end>
      if (contactShare > 0.0) {
        float contact = mix(1.0, contactAt(vCityWorld, cityN), contactShare);
        reflectedLight.indirectDiffuse *= contact;
        reflectedLight.directDiffuse *= mix(1.0, contact, ${f(OF_SUN)});
      }`);
}

// The build's file: its head, and `tile(number, layer)`, which unpacks the tile of this number from 0 into a layer of the map.
export function readContact(buffer) {
  const { head, at } = jsonHeader(buffer, 'CTCT', 'shadows/contact'), { tiles, side, pad } = head;
  if (side !== SIDE || pad !== PAD || tiles.length > 255) throw new Error('shadows/contact.bin: another map than contact.js reads');
  const bytes = new Uint8Array(buffer, at), plane = EDGE * EDGE;
  return { head, tile(number, layer) {
    for (let k = 0; k < 2; k++) {
      const from = (2 * number + k) * plane;
      for (let i = 0, v = 0; i < plane; i++) layer[2 * i + k] = v = ((i % EDGE ? v : 0) + bytes[from + i]) & 255;
    }
  } };
}

// `after` is waited for before the map is downloaded, and setDay for the day.
export function createContact({ url, query = '', frame, renderer, invalidate, after }) {
  let day = 0, shownAt = 0;
  let file = null, map = null, next = 0;   // what is being unpacked, into what, and its next layer
  function drop() {
    look.contactShare.value = shownAt = 0;
    look.contactMap.value = NONE;
    map?.dispose();
    map = file = null;
  }
  const download = onceNeeded('contact shadows', () => (
    Promise.resolve(after).then(() => loadGzip(`${url}contact.bin.gz${query}`, 'high')).then((buffer) => {
      const read = readContact(buffer), { tiles, origin, cell, floor, step } = read.head;
      drop();
      if (!tiles.length) return;
      const low = [0, 1].map((k) => Math.min(...tiles.map((tile) => tile[k])));
      map = mapOf(new Uint8Array(2 * EDGE * EDGE * (1 + tiles.length)), EDGE, 1 + tiles.length);
      tiles.forEach(([e, n, ...range], i) => {
        const at = (n - low[1]) * EDGE + e - low[0];
        map.image.data[2 * at] = i + 1;
        map.image.data.set(range, 2 * (at + RANGES * EDGE));
      });
      map.addLayerUpdate(0);
      next = 1;
      file = read;
      look.contactStep.value = step;
      look.contactFrom.value.makeScale(1 / cell, 1 / cell, 1)
        .multiply(new THREE.Matrix4().makeTranslation(-origin[0] - low[0] * SIDE * cell, -origin[1] - low[1] * SIDE * cell, -floor))
        .multiply(frame.clone().invert());
    })), invalidate);
  function unpack() {
    const { depth, data } = map.image, layer = 2 * EDGE * EDGE;
    for (const end = Math.min(next + LAYERS_A_FRAME, depth); next < end; next++) {
      file.tile(next - 1, data.subarray(next * layer, (next + 1) * layer));
      map.addLayerUpdate(next);
    }
    map.needsUpdate = true;
    renderer.initTexture(map);
    if (next < depth) return;
    map.image.data = file = null;   // the GPU has it
    look.contactMap.value = map;
  }
  // a lost context takes the map with it
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    drop();
    download.forget();
    if (day) download.need();
  });
  return {
    get loading() { return day > 0 && (download.waiting || !!file); },
    // how light it is, 0 to 1: at night there is too little of the sky's light for it to show, and no time to spare for it
    setDay(amount) {
      day = amount;
      if (day) download.need();
      invalidate?.();
    },
    // before each frame
    update() {
      if (file) {
        unpack();
        invalidate?.();
      }
      if (!map || file) return;
      shownAt ||= performance.now();
      const share = day * Math.min((performance.now() - shownAt) / REVEAL_MS, 1);
      if (share !== look.contactShare.value) invalidate?.();
      look.contactShare.value = share;
    },
  };
}
