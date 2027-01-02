// The city's buildings and ground, streamed as 3D Tiles (build/build.mjs) by NASA-AMMOS's
// 3DTilesRendererJS: each square in the detail its distance needs, to within a pixel
// (ERROR_TARGET), so that switching between a coarse square and its finer ones doesn't show.
// The tiles carry no materials of their own: each tile's buildings and ground are drawn with the
// materials here, which a page can have compiled ahead with the rest of its scene.
//
// The city can be placed in another three.js scene (docs/embedding.md): `hide` lists the EGIDs of
// buildings the scene draws itself, and `frame`, for a scene with axes of its own, takes LV95 (east,
// north, height above the sea, z up) to it. `extend(shader, layer)`, if given, changes the
// materials' shaders further (haze, rain, headlights); the ground's fragment shader has its point in
// the scene as `vCityWorld`, before the earth's curve.
import { DITHER, warmMaterials } from './layer.js';
import { retryFailedTiles } from './retry.js';
import { fetchAgain } from './fetch.js';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { TilesRenderer } from '3d-tiles-renderer';
import { createWater } from './water.js';
import { createTrees } from './trees.js';
import { createRails } from './rails.js';
import { createContact, contactShadow } from './contact.js';
import { daylight } from './sky.js';
import { createLamps, streetLight } from './lamps.js';
import { createSignals } from './signals.js';
import { createMasts } from './masts.js';
import { createParkDoors } from './park-doors.js';
import { bern } from './clock.js';
import { createTreeShadows } from './tree-shadows.js';
import { CLOSE, createSunShadows, sunShadow, withCloseShadows } from './sun.js';
import { drawWindows } from './windows.js';
import { RHYTHM, createSurfaces } from './surfaces.js';

// The scene's origin unless `frame` says otherwise: the Swiss grid's own (LV95 2 600 000 /
// 1 200 000, in Bern), 540 m above the sea; x east, y up, z south.
const FRAME = new THREE.Matrix4().set(1, 0, 0, -2600000, 0, 0, 1, -540, 0, -1, 0, 1200000, 0, 0, 0, 1);

const FAILED = -1;   // 3d-tiles-renderer's, a tile's loadingState: its build for three.js alone doesn't export it
const ERROR_TARGET = 1;   // px
// The first view is loaded to within FIRST_ERROR_TARGET, and then to within ERROR_TARGET, as a
// progressive picture: the near squares a level coarser and the far ones at the 2 km level first
// (build/land.mjs, previewPart): a tenth of the download, and sharper in place after.
const FIRST_ERROR_TARGET = 6;   // px
const REVEAL_MS = 240;    // the first tiles dissolve in, rather than appearing at once
const SLOW_FRAME = 100;   // ms: loading goes on without waiting for a frame slower than this (soon)
const WALL = '#e6e2da';   // the walls a little lighter than the ground, so the outlines read from above
// set by build/page.sh (?v=<version>), so that a deploy's scripts and data files stay together in the cache
const VERSION = '';

// The tiles renderer's queues start their next downloads, parses and tiles at the next animation
// frame, which takes minutes for a view where frames are slow (in software rendering, seconds each).
// So they go on at the next frame or after SLOW_FRAME ms, whichever comes first. What is already
// queued also goes on in a hidden tab, where the timer runs about once a second.
function soon(run) {
  let done = false;
  const go = () => { if (!done) { done = true; run(); } };
  requestAnimationFrame(go);
  setTimeout(go, SLOW_FRAME);
}
// The download queue makes a queue for each server as the first tile from it is asked for (and anew
// once it is idle), and schedules that tile's run at once: so each gets soon() as it is stored.
// `_schedulingCallback` and `originQueues` are 3DTilesRendererJS 0.5.4's own (pinned in
// package.json). The queues for parsing are the library's, shared by every tiles renderer.
class SoonQueues extends Map {
  set(origin, queue) {
    queue._schedulingCallback = soon;
    return super.set(origin, queue);
  }
}
const DOWNLOADS = 6;
function loadSoon(tiles) {
  tiles.parseQueue._schedulingCallback = tiles.processNodeQueue._schedulingCallback = soon;
  // a queue of the city's own, as its order isn't for another tiles renderer in the scene
  const { priorityCallback, constructor: DownloadQueue } = tiles.downloadQueue, queue = new DownloadQueue();
  queue.originQueues = new SoonQueues();
  // A square gives way to its four finer ones only once all of them are in. So the finer ones of the
  // square with the largest error in the view come together, and few at once: with the library's 25,
  // each sorted by itself, the buildings near the camera (the largest files) shared the line with
  // far squares and came last. The others in the order of the library.
  const error = ({ parent }) => parent?.traversal.error ?? Infinity;
  queue.priorityCallback = (a, b) => error(a) - error(b) || priorityCallback(a, b);
  queue.maxJobsPerOrigin = DOWNLOADS;
  tiles.downloadQueue = queue;
}

// The first tiles dissolve in.
function dissolveIn(shader, reveal) {
  shader.uniforms.cityReveal = reveal;
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\nuniform float cityReveal;${DITHER}`)
    .replace('void main() {', 'void main() {\nif (cityReveal < 1.0 && cityDither() >= cityReveal) discard;');
}

// One material for every tile: the roof's colour (sRGB) where the corner has one (alpha 1), the
// walls' colour where it doesn't; lit by the sun, the sky and the street lamps (lamps.js), not by the
// lamps of anything placed in the city, as nothing in the city would stop their light.
function buildingsMaterial(reveal, extend) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  material.customProgramCacheKey = () => 'city-buildings';
  material.onBeforeCompile = (shader) => {
    dissolveIn(shader, reveal);
    // first, so that the windows come after the walls' colour
    drawWindows(shader);
    shader.uniforms.cityWall = { value: new THREE.Color(WALL) };
    shader.uniforms.cityPixelAt = pixelAt;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec3 cityWall;
        uniform float cityPixelAt;
        float roofHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float roofNoise(vec2 p) {
          vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
          return mix(mix(roofHash(i), roofHash(i + vec2(1.0, 0.0)), u.x),
                     mix(roofHash(i + vec2(0.0, 1.0)), roofHash(i + vec2(1.0, 1.0)), u.x), u.y);
        }`)
      .replace('#include <color_fragment>', `
        vec3 citySurface = (vColor.a > 0.5 || dot(vColor.rgb, vec3(1.0)) > 0.01)
          ? sRGBTransferEOTF(vec4(vColor.rgb, 1.0)).rgb : cityWall;
        diffuseColor.rgb *= citySurface;`)
      .replace('#include <lights_lambert_fragment>', `
        if (vColor.a > 0.5) {
          float roofPx = distance(vCityWorld, cameraPosition) * cityPixelAt;
          if (roofPx < 0.9) {
            vec3 roofN = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
            float patinaFade = 1.0 - smoothstep(0.25, 0.9, roofPx);
            if (roofN.y > 0.25 && roofN.y < 0.96) {
              // Pitched roofs: tile-row coursing aligned with the slope + gentle weathering patina
              vec2 strike = normalize(vec2(-roofN.z, roofN.x) + vec2(1e-5, 0.0));
              vec3 upSlope = normalize(vec3(-roofN.x * roofN.y, 1.0 - roofN.y * roofN.y, -roofN.z * roofN.y));
              float ru = dot(vCityWorld.xz, strike), rv = dot(vCityWorld, upSlope);
              float rowFade = 1.0 - smoothstep(0.06, 0.24, roofPx);
              float course = (sin(rv * 17.95) * 0.062 + sin(ru * 28.5 + floor(rv * 2.86) * 2.1) * 0.022) * rowFade;
              float patina = (roofNoise(vec2(ru, rv) * 0.26) - 0.5) * 0.14 * patinaFade;
              diffuseColor.rgb *= 1.0 + course + patina;
            } else if (roofN.y >= 0.96) {
              // Flat roofs: subtle gravel/bitumen grain + low-frequency mottling
              float macro = (roofNoise(vCityWorld.xz * 0.22) - 0.5) * 0.13 * patinaFade;
              float fineFade = 1.0 - smoothstep(0.08, 0.30, roofPx);
              float grain = (roofNoise(vCityWorld.xz * 1.45) - 0.5) * 0.075 * fineFade;
              diffuseColor.rgb *= 1.0 + macro + grain;
            }
          }
        }
        #include <lights_lambert_fragment>`);
    outdoorsLit(shader);
    extend?.(shader, 'buildings');
    contactShadow(shader, { buildings: true });   // before lamps & headlights
    // After extend & contactShadow, so these land right after #include <lights_fragment_end> (before street lamps/headlights)
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', `
      #include <lights_fragment_end>
      if (vColor.a > 0.5 && cityN.y > 0.2) {
        // Subtle grazing sky sheen on roofs (stronger when wet in rain)
        vec3 roofV = normalize(cameraPosition - vCityWorld);
        float roofFresnel = pow(1.0 - clamp(dot(cityN, roofV), 0.0, 1.0), 4.0);
        float sheen = mix(0.065, 0.030, smoothstep(0.92, 0.98, cityN.y));
        reflectedLight.indirectDiffuse += citySky * (sheen * roofFresnel * (0.35 + 0.65 * cityN.y));
      } else if (vColor.a > 0.002 && vColor.a <= 0.5) {
        // Crisp roof-overhang shadow right below pitched eaves (encoded in vColor.a by build/facades.mjs)
        float belowEaves = max((127.0 / 255.0 - vColor.a) * (255.0 * 0.25), 0.0);
        float eavesFade = 1.0 - smoothstep(0.25, 0.75, distance(vCityWorld, cameraPosition) * cityPixelAt);
        float eavesBand = exp(-belowEaves / 0.58) * eavesFade;
        reflectedLight.indirectDiffuse *= 1.0 - 0.38 * eavesBand;
        reflectedLight.directDiffuse *= 1.0 - 0.28 * eavesBand;
      }`);
  };
  return material;
}

// The earth's curve, seen from the camera: what is d m off lies d² / 2R lower, less the light's
// bend in the air (k = 0.13, as the horizon's hills have it): 0.3 m at 2 km, 7 m at 10 km. The
// city's tiles are in LV95, which is flat. `vCityWorld` is the point before it.
const CURVE = (1 - 0.13) / (2 * 6371000);
function curveProjection(shader) {
  shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
    vec4 curvedWorld = vec4(transformed, 1.0);
    #ifdef USE_BATCHING
      curvedWorld = batchingMatrix * curvedWorld;
    #endif
    #ifdef USE_INSTANCING
      curvedWorld = instanceMatrix * curvedWorld;
    #endif
    curvedWorld = modelMatrix * curvedWorld;
    vCityWorld = curvedWorld.xyz;
    vec2 curvedAway = curvedWorld.xz - cameraPosition.xz;
    curvedWorld.y -= dot(curvedAway, curvedAway) * ${CURVE.toExponential(6)};
    vec4 mvPosition = viewMatrix * curvedWorld;
    gl_Position = projectionMatrix * mvPosition;`);
}

// Lit by the sun and the sky alone, and curved with the earth.
export function outdoors(shader) {
  noPointLights(shader);
  outdoorAmbient(shader);
  sunShadow(shader);
  const common = '#include <common>\nvarying vec3 vCityWorld;';
  shader.vertexShader = shader.vertexShader.replace('#include <common>', common);
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', common);
  curveProjection(shader);
}

// Lit by the street lamps too, at night.
export function outdoorsLit(shader, farOnly = false) {
  outdoors(shader);
  streetLight(shader, farOnly);
}

// Lit by the sun and the sky alone, as the buildings.
function noPointLights(shader) {
  shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_begin>',
    THREE.ShaderChunk.lights_fragment_begin.replace('#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )', '#if 0'));
}

// The sky's and the ground's light and the sun's share of it, for the city and what moves in it
// (transit.js); setAmbient sets them.
const cityAmbient = {
  citySky: { value: new THREE.Color(0.57, 0.65, 0.76) },
  cityGround: { value: new THREE.Color(0.18, 0.17, 0.15) },
  citySun: { value: 1 },
};

// Outdoor sky/ground hemisphere in place of an environment map: symmetric around the horizon, so that
// north slopes aren't lit brighter than sunlit south ones.
function outdoorAmbient(shader) {
  Object.assign(shader.uniforms, cityAmbient);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform vec3 citySky, cityGround;\nuniform float citySun;')
    .replace('#include <lights_fragment_maps>', `
      // not made a unit again: a tree impostor's normal is shorter where its leaves spread (trees.js)
      vec3 cityN = ( vec4( geometryNormal, 0.0 ) * viewMatrix ).xyz;
      #if defined( RE_IndirectDiffuse )
        iblIrradiance += mix( cityGround, citySky, 0.5 + 0.5 * cityN.y ) * PI;
      #endif`)
    .replace('#include <lights_fragment_end>', `
      reflectedLight.directDiffuse *= citySun;
      #include <lights_fragment_end>`);
}

// One material for the ground of every tile: each corner's colour (sRGB, the cover's), shaded
// smooth by the normals the build made (a riverbed or a basin's floor too, in its plain colour:
// the water over it shows little of it). The first tiles dissolve in
// with the buildings. With a `map` (a photo-scanned sculpture's, build/sculptures.mjs), its colour times the
// corners' (white there). The zebra crossings' stripes are painted here, from where a corner is in
// their rhythm (build/ground.mjs, crossingPhases, in the colour's alpha): the paint's share of each
// pixel, so that from afar a crossing fades evenly into its mean colour instead of into dots.
// The lines of the other markings too (LINES there), so that every square of the city shows them the same: the thin and the wider ones fade
// away while a pixel grows over LINES_GO, as beyond they would be dots, and a crossing's stripes into their mean over STRIPES_GO. By 0.5 m,
// where the squares without them take over (PAINT_FAR there), nothing is left to see go. The pixels are the page's
// and by the distance, as those the squares are chosen by, not the screen's own. The grain of grass, gravel and asphalt
// (surfaces.js) goes over all but a sculpture.
const PAINT = '#e8c23a';   // COVER.Fussgaengerstreifen in build/ground.mjs
const LINE_PAINTS = ['#ecebe6', '#3c6fc0', PAINT, '#b6544e'];   // the COVER of LINES there, in its order
const LINES_GO = [[0.25, 0.5], [0.5, 2]], STRIPES_GO = [0.3, 0.5];   // m
const go = ([from, to]) => `smoothstep(${from.toFixed(2)}, ${to.toFixed(2)}, cityPixel)`;
const pixelAt = { value: 0 };   // the size of a pixel 1 m away, in m
function groundMaterial(reveal, extend, surfaces, map = null) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, map });
  material.defines = { TREE_SHADOWS: '' };   // the trees' lie on it (tree-shadows.js)
  material.customProgramCacheKey = () => 'city-ground';
  material.onBeforeCompile = (shader) => {
    dissolveIn(shader, reveal);
    shader.uniforms.cityPaint = { value: new THREE.Color(PAINT) };
    shader.uniforms.cityPixelAt = pixelAt;
    shader.uniforms.cityLines = { value: LINE_PAINTS.map((c) => new THREE.Color(c)) };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec3 cityPaint, cityLines[4];
        uniform float cityPixelAt;
        ${map ? '' : surfaces.declare(shader)}
        // the paint's share of [0, x] in the rhythm: a stripe on [0, 0.5) of each period
        float cityStripes(float x) { return floor(x) * 0.5 + min(fract(x), 0.5); }`)
      .replace('#include <color_fragment>', `
        vec3 cityCover = sRGBTransferEOTF(vec4(vColor.rgb, 1.0)).rgb;
        float cityRhythm = vColor.a * 255.0;
        bool cityStriped = cityRhythm > 0.5 && cityRhythm < ${RHYTHM}.5;   // between the two is the ground's grain
        if (cityStriped || (cityRhythm > 245.5 && cityRhythm < 253.5)) {
          float cityPixel = distance(vCityWorld, cameraPosition) * cityPixelAt;
          if (!cityStriped) {
            int line = int(cityRhythm - 245.5);
            cityCover = mix(cityLines[line & 3], cityCover, line < 4 ? ${go(LINES_GO[0])} : ${go(LINES_GO[1])});
          } else {
            float s = (cityRhythm - 1.0) / ${RHYTHM - 1}.0, w = max(fwidth(s), 1e-3);
            float share = (cityStripes(s + 0.5 * w) - cityStripes(s - 0.5 * w)) / w;
            cityCover = mix(cityCover, cityPaint, mix(share, 0.5, ${go(STRIPES_GO)}));
          }
        }
        ${map ? '' : surfaces.colour}
        diffuseColor.rgb *= cityCover;`);
    outdoorsLit(shader);
    extend?.(shader, 'ground');
    contactShadow(shader, { buildings: false });   // last, so that it goes before the lamps' and the headlights' light
  };
  return material;
}

// The triangles of the buildings not hidden, from the mesh's `egid` and `first` (its extras).
function leaveOut(mesh, hide) {
  const { egid, first } = mesh.userData;
  if (!egid.some((id) => hide.has(id))) return;
  const index = mesh.geometry.index.array, keep = [];
  for (let b = 0; b < egid.length; b++) {
    if (hide.has(egid[b])) continue;
    keep.push(index.subarray(3 * first[b], 3 * (first[b + 1] ?? index.length / 3)));
  }
  const out = new index.constructor(keep.reduce((s, k) => s + k.length, 0));
  let at = 0;
  for (const k of keep) { out.set(k, at); at += k.length; }
  mesh.geometry.setIndex(new THREE.BufferAttribute(out, 1));
}

// Frees a tile's arrays once the GPU has them, as nothing here reads them again: kept, every tile
// drawn is in memory twice. When `keepGround` is true (default, for embedded raycasting in
// docs/embedding.md), ground positions and indices stay in CPU memory while colours and normals
// are freed; standalone pages using depth picking (`pick.js`) pass `keepGround: false` to free all.
function freeOnceSent(mesh, layer, keepGround) {
  // tools/budget.mjs still counts them
  const free = function () { this.byteLength = this.array.byteLength; this.array = null; };
  const { attributes, index } = mesh.geometry;
  if (layer === 'ground' && keepGround) {
    attributes.color?.onUpload(free);
    attributes.normal?.onUpload(free);
    return;
  }
  mesh.raycast = () => {};
  for (const a of [index, ...Object.values(attributes)]) if (a) (a.isInterleavedBufferAttribute ? a.data : a).onUpload(free);
}

// build.mjs gives every tile an axis-aligned box in the city grid. The standard
// renderer tests all eight corners against each plane in both directions to
// handle arbitrary rotations. For these boxes three.js needs only the extreme
// corner per plane, and the reverse test is the frustum's extent on each axis.
class CityTiles extends TilesRenderer {
  viewBox = new THREE.Box3();

  prepareForTraversal() {
    super.prepareForTraversal();
    if (this.cameraInfo.length === 1) this.viewBox.setFromPoints(this.cameraInfo[0].frustum.points);
  }

  // The tiles renderer takes a tile that failed for downloaded and hides its parent, which leaves a
  // hole. A parent whose failed child would be drawn has no error, so it is drawn itself, until the
  // child is in after all (retry.js).
  calculateTileViewError(tile, target) {
    this.ownViewError(tile, target);
    if (!tile.content) return;   // nothing to draw in the child's place
    for (const child of tile.children) {
      if (child.internal?.loadingState !== FAILED) continue;
      this.markTileUsed(child);   // or a full cache would drop it, and it would be asked for at once
      const missing = {};
      this.calculateTileViewError(child, missing);
      if (missing.inView && (missing.error <= this.errorTarget || !child.children.length)) target.error = 0;
    }
  }

  ownViewError(tile, target) {
    // The viewer has one perspective camera. Any other setup takes the general path.
    if (this.cameraInfo.length !== 1 || this.cameraInfo[0].isOrthographic) return super.calculateTileViewError(tile, target);
    const { frustum, position, sseDenominator } = this.cameraInfo[0];
    const data = tile.engineData;
    if (!data.cityBox) {
      data.cityBox = new THREE.Box3();
      data.boundingVolume.getAABB(data.cityBox);
    }
    const box = data.cityBox;
    const distance = box.distanceToPoint(position);
    target.inView = this.viewBox.intersectsBox(box) && frustum.intersectsBox(box);
    target.distanceFromCamera = distance;
    target.error = distance === 0 ? Infinity : tile.geometricError / (distance * sseDenominator);
  }
}

// Once the first tiles have dissolved in, the trees in view, the sun's shadows and (at night) the street
// lighting are asked for alongside the preview's other tiles. Full trees wait for the preview (firstView),
// while secondary details (tracks, signals, 3D lamp poles/heads, and transit vehicles) wait until the initial
// view's sharp ground & houses tiles are in (sharpView, capped at SHARP_VIEW_WAIT after firstView).
const FIRST_VIEW_WAIT = 20000;   // ms
const SHARP_VIEW_WAIT = 4000;    // ms after firstView
export function createCity({ url, tileset, frame = FRAME, hide = new Set(), keepGround = true, camera, renderer, invalidate, extend }) {
  let viewIn, sharpIn;
  const firstView = new Promise((done) => { viewIn = done; });
  setTimeout(viewIn, FIRST_VIEW_WAIT);
  const sharpView = new Promise((done) => { sharpIn = done; });
  firstView.then(() => setTimeout(sharpIn, SHARP_VIEW_WAIT));
  let firstTilesIn;
  const firstTiles = new Promise((done) => { firstTilesIn = done; });
  firstView.then(firstTilesIn);   // the same timeout if no tiles arrive
  const reveal = { value: 0 };
  // the water, as the rest of the city lit by the sun and the sky alone, and curved with the earth;
  // the haze as on the ground (its layer 'water')
  const water = createWater({ shade: (shader) => {
    noPointLights(shader);
    outdoorAmbient(shader);
    curveProjection(shader);
  }, extend });
  // the trees of the tree register, lit and curved as the rest (trees.js)
  const base = new URL(url, location.href);
  const trees = createTrees({ url: new URL('trees.json', base).href, modelsUrl: new URL('trees/', base).href, query: VERSION || base.search,
    frame, camera, renderer, extend, invalidate, shade: outdoorsLit, after: firstTiles, fullAfter: firstView });
  trees.loaded.catch((e) => console.warn(`no trees: ${e.message}`));
  // the railway tracks, lit and curved as the ground (rails.js)
  const rails = createRails({ url: new URL('rails.bin', base).href, query: VERSION || base.search, frame, extend, invalidate,
    shade: outdoorsLit, after: sharpView });
  rails.loaded.catch((e) => console.warn(`no rails: ${e.message}`));
  // the street lamps: night street lighting comes at firstTiles, 3D poles/heads wait for sharpView
  const lamps = createLamps({ url: new URL('lamps.bin', base).href, query: VERSION || base.search, frame, extend, invalidate,
    shade: outdoors, after: firstTiles, detailAfter: sharpView });
  lamps.loaded.catch((e) => console.warn(`no lamps: ${e.message}`));
  // the traffic signals, lit and curved as the rest (signals.js)
  const signals = createSignals({ url: new URL('signals.bin', base).href, query: VERSION || base.search, frame, extend, invalidate,
    shade: outdoorsLit, after: sharpView });
  signals.loaded.catch((e) => console.warn(`no signals: ${e.message}`));
  // power lines, masts, railway signals and buffer stops, lit and curved as the rest (masts.js)
  const masts = createMasts({ url: new URL('masts.bin.gz', base).href, query: VERSION || base.search, frame, extend, invalidate,
    shade: outdoors, after: sharpView });
  masts.loaded.catch((e) => console.warn(`no masts: ${e.message}`));
  // the buildings' shadows by day (sun.js)
  const sunShadows = createSunShadows({ url: new URL('shadows/', base).href, query: VERSION || base.search, frame, renderer,
    invalidate, after: firstTiles, compile: compileClose });
  // and close-range 2 m horizon sky-occlusion from heights.bin.gz (contact.js)
  const contact = createContact({ frame, renderer, invalidate, sunShadows });
  const treeShadows = createTreeShadows({ casters: () => trees.casters, renderer, invalidate });
  const surfaces = createSurfaces({ after: firstTiles, invalidate });
  const materials = { buildings: buildingsMaterial(reveal, extend), ground: groundMaterial(reveal, extend, surfaces), water: water.material };
  // the materials for what is close to the camera, by those for the rest, and back
  const closeOf = new Map([materials.buildings, materials.ground, ...rails.lit].map((m) => [m, withCloseShadows(m)]));
  const farOf = new Map([...closeOf].map(([far, close]) => [close, far]));
  const parkDoors = createParkDoors({ frame, material: materials.buildings });
  parkDoors.setTime(bern(new Date()));
  // a sculpture's texture comes with its tile, and its material goes with it
  const textured = (map) => {
    map.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    return groundMaterial(reveal, extend, surfaces, map);
  };
  const ground = new Set();
  const tiles = new CityTiles(url);
  tiles.errorTarget = FIRST_ERROR_TARGET;
  // the tiles' buffers are compressed (KHR_meshopt_compression) and decoded off the main thread
  MeshoptDecoder.useWorkers(2);
  tiles.manager.addHandler(/\.glb$/, new GLTFLoader(tiles.manager).setMeshoptDecoder(MeshoptDecoder));
  // a coarser square stays while the finer ones load, so that nothing is ever missing
  tiles.loadAncestors = true;
  // three.js's own frustum test for each tile, besides the tiles renderer's for the main camera:
  // a scene placed in the city may draw it from cameras of its own (a reflection, say), which
  // otherwise drew every tile the main view has. Tiles out of the main view aren't in the scene at
  // all, so such a camera doesn't show them.
  tiles.autoDisableRendererCulling = false;
  tiles.setCamera(camera);
  tiles.group.name = 'city';
  tiles.group.matrixAutoUpdate = false;
  tiles.group.matrix.copy(frame);
  let revealStart = null;
  tiles.addEventListener('load-model', ({ scene, tile }) => {
    tile.engineData.metadata = null;   // the glTF's parser, which would keep the file and its arrays
    scene.traverse((o) => {
      if (!o.isMesh) return;
      const layer = o.userData.layer ?? 'buildings';
      o.name = `city: ${layer}`;
      if (layer === 'sculptures') {
        const { map } = o.material;
        o.material.dispose();
        o.material = textured(map);
      } else o.material = materials[layer];
      o.userData.outside = true;
      if (layer === 'buildings') leaveOut(o, hide);
      else if (layer === 'water') water.add(o);
      else if (layer === 'ground') ground.add(o);
      freeOnceSent(o, layer, keepGround);
    });
    revealStart ??= performance.now();
    stale = true;
    invalidate();
  });
  tiles.addEventListener('dispose-model', ({ scene }) => scene.traverse((o) => {
    ground.delete(o);
    if (o.isMesh && o.userData.layer === 'sculptures') o.material.dispose();
  }));
  tiles.addEventListener('load-tileset', () => {
    parkDoors.load(tiles.root?.extras?.parkDoors);
    invalidate();
  });
  tiles.addEventListener('needs-update', () => { stale = true; invalidate(); });

  // A tile refused or dropped in passing is asked for again (fetch.js) while the tiles renderer has
  // it as loading, so its coarser square stays in place, and 'load-retry' is dispatched. The library takes a tile's bytes as well as
  // its response, so a connection that drops halfway counts too.
  tiles.fetchData = async (tileUrl, options) => {
    if (tileset && tileUrl === url) {
      const early = tileset;
      tileset = null;
      const response = await early.catch(() => null);
      if (response?.ok) return response;
    }
    return fetchAgain(tileUrl, options, (response) => (response.ok && /\.glb(\?|$)/.test(tileUrl) ? response.arrayBuffer() : response),
      () => tiles.dispatchEvent({ type: 'load-retry', url: tileUrl }));
  };
  // a lost context takes the tiles with it: they are loaded again, from the browser's cache
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    for (const tile of [...tiles.lruCache.itemSet.keys()]) if (tile.engineData.scene) tiles.lruCache.remove(tile);
    stale = true;
    invalidate();
  });
  const failed = retryFailedTiles(tiles, () => { stale = true; invalidate(); });
  loadSoon(tiles);

  // The tiles are looked for again only when the view has changed or the tiles renderer asks (it
  // does when the tileset, a tile or a tile's children are in): walking the tree for every frame the
  // vehicles or the water alone draw takes a third of a phone's main thread.
  let stale = true;
  // the tileset or tiles for the view as it is still to load or dissolve in (loadProgress is 1
  // before the tileset itself has come)
  const tilesLoading = () => !tiles.root || tiles.loadProgress < 1 || (revealStart !== null && reveal.value < 1);
  let extrasIn = false, sharpened = false, sharpQueued = false, sharpDone = false, sharpEnough = false;
  sharpView.then(() => { sharpEnough = true; invalidate(); });
  Promise.allSettled([trees.loaded, rails.loaded, lamps.loaded, signals.loaded, masts.loaded]).then(() => { extrasIn = true; invalidate(); });
  const seen = new THREE.Matrix4(), seenProjection = new THREE.Matrix4(), size = new THREE.Vector2(), seenSize = new THREE.Vector2();
  const viewChanged = () => {
    renderer.getDrawingBufferSize(size);
    if (seen.equals(camera.matrixWorld) && seenProjection.equals(camera.projectionMatrix) && seenSize.equals(size)) return false;
    seen.copy(camera.matrixWorld);
    seenProjection.copy(camera.projectionMatrix);
    seenSize.copy(size);
    pixelAt.value = 2 / (camera.projectionMatrix.elements[5] * size.y) * renderer.getPixelRatio();
    return true;
  };
  // a mesh with each material, for a page that calls renderer.compileAsync on its scene before the
  // first tile comes (main.js doesn't); hidden, as three.js compiles what is hidden too and doesn't
  // draw it, and kept: the page may compile after the first updates. The buildings' without normals,
  // as their tiles (flat shading): three.js compiles another program with them.
  const warmGeometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3))
    .setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(9), 3))
    .setAttribute('color', new THREE.Uint8BufferAttribute(new Uint8Array(12), 4, true));
  const warmBuildings = warmGeometry.clone().deleteAttribute('normal');
  const warmPlain = new THREE.BufferGeometry().setAttribute('position', warmGeometry.attributes.position);   // the rails'
  const warmMap = Object.assign(new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1), { colorSpace: THREE.SRGBColorSpace, needsUpdate: true });
  const warmTextured = warmGeometry.clone().setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(6), 2));
  const warmSculpture = textured(warmMap);
  const warm = [...Object.entries(materials), ['sculptures', warmSculpture]].map(([layer, m]) =>
    Object.assign(new THREE.Mesh(layer === 'buildings' ? warmBuildings : layer === 'sculptures' ? warmTextured : warmGeometry, m), { visible: false }));
  tiles.group.add(...warm);
  // Compiles the close ones alongside, for the target the caller draws the city into, which only a draw shows. It resolves
  // once they can be drawn with; until then all is drawn with the others.
  async function compileClose() {
    const probe = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([], 3)), materials.ground);
    probe.frustumCulled = false;
    const [scene, target] = await new Promise((seen) => {
      probe.onBeforeRender = (r, drawn) => seen([drawn, r.getRenderTarget()]);
      tiles.group.add(probe);
      invalidate();
    });
    probe.removeFromParent();
    const meshes = [...closeOf.values()].map((m) => new THREE.Mesh(m.vertexColors ? (m.flatShading ? warmBuildings : warmGeometry) : warmPlain, m));
    // one at a time, as the page may wait for each for a moment
    for (const mesh of meshes) {
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      const done = renderer.compileAsync(mesh, camera, scene);
      renderer.setRenderTarget(before);
      await done;
      await new Promise((next) => setTimeout(next, 100));
    }
  }
  let lastClose = null, lastNear = false, materialsDirty = true;
  rails.loaded.then(() => { materialsDirty = true; }).catch(() => {});
  // What is within CLOSE of the camera takes its close material while there are such shadows, or its other one again: at that
  // distance both look the same. Returns whether anything is close, or soon will be.
  const eye = new THREE.Vector3(), railBox = new THREE.Box3();
  function chooseMaterials(force) {
    const shown = sunShadows.close;
    if (!force && !materialsDirty && shown === lastClose) return lastNear;
    materialsDirty = false;
    lastClose = shown;
    let near = false;
    const choose = (mesh, distance) => {
      if (distance < CLOSE + 64) near = true;
      const close = shown && distance < CLOSE;
      const other = (close ? closeOf : farOf).get(mesh.material);
      if (other) mesh.material = other;
    };
    for (const { engineData: { scene }, traversal } of tiles.visibleTiles) {
      for (const o of scene?.children ?? []) if (o.isMesh) choose(o, traversal.distanceFromCamera);
    }
    if (near) {
      eye.setFromMatrixPosition(camera.matrixWorld);
      for (const o of rails.group.children) {
        const box = o.geometry.boundingBox;
        if (box) choose(o, railBox.copy(box).applyMatrix4(o.matrixWorld).distanceToPoint(eye));
      }
    }
    lastNear = near;
    return near;
  }
  // Compile the textured sculpture shader on the first frame and keep its material alive so
  // panning into the old town never stalls on gl.linkProgram (even after tile eviction).
  const retireSculpture = warmMaterials(tiles.group, [warmSculpture]);
  // the trees are placed in the scene, worked out in double precision (trees.js), not in the
  // tiles' frame, which this holder takes off again
  const treesHolder = new THREE.Group();
  treesHolder.matrixAutoUpdate = false;
  treesHolder.matrix.copy(frame).invert();
  treesHolder.add(trees.group, rails.group, lamps.group, signals.group, masts.group, parkDoors.group);
  tiles.group.add(treesHolder);
  return {
    group: tiles.group,
    // LV95 to the scene, for what else is placed in it (transit.js)
    frame,
    // Before a frame is drawn, with the camera's matrices up to date: which squares to draw and
    // load. True while the first tiles dissolve in, so that the frames keep coming.
    update() {
      retireSculpture();
      const moved = viewChanged();
      const tilesUpdated = moved || stale;
      if (tilesUpdated) {
        stale = false;
        tiles.setResolutionFromRenderer(camera, renderer);
        tiles.update();
        if (sharpened) sharpQueued = true;
      }
      // the first view in, or but for tiles that failed: everything else may come, and the view sharpens
      if (!sharpened && !tilesLoading() && (tiles.visibleTiles.size || !failed.pending)) {
        sharpened = true;
        viewIn();
        // Keep initial preview parsing fast, then match MeshoptDecoder's 2 workers so panning doesn't burst 5 GLBs onto one frame.
        tiles.parseQueue.maxJobs = 2;
        tiles.errorTarget = ERROR_TARGET;
        stale = true;
        invalidate();
      } else if (sharpened && sharpQueued && !sharpDone && !tilesLoading()) {
        sharpDone = true;
        sharpIn();
      }
      this.waterMoving = water.update();
      const height = size.y;   // from viewChanged()
      rails.update(camera, height, moved);
      const lightingUp = lamps.update(camera, height, moved);
      signals.update(camera, height, moved);
      masts.update(camera, height, moved);
      parkDoors.update(camera, moved);
      // not while the view comes in: its first squares are so large that the camera is in them
      sunShadows.update(camera, chooseMaterials(tilesUpdated) && sharpEnough, !this.loading);
      const grainRevealing = surfaces.update();
      const extrasRevealing = trees.update(camera) || lightingUp || grainRevealing;
      contact.update(camera);
      treeShadows.update(camera, sunShadows.shown);   // by the same rules: none at night, in rain or in snow
      if (revealStart === null || reveal.value >= 1) return extrasRevealing;
      reveal.value = Math.min(1, (performance.now() - revealStart) / REVEAL_MS);
      if (reveal.value >= 1) firstTilesIn();
      return true;
    },
    // the tileset, tiles for the view as it is, the trees, the tracks, the shadows or the lamps'
    // light still to load or come up; not what has failed for good
    get loading() { return tilesLoading() || failed.pending || !sharpened || !extrasIn || trees.loading || lamps.loading || sunShadows.loading || contact.loading || treeShadows.loading || surfaces.loading; },
    // when the first view's tiles are in (or FIRST_VIEW_WAIT has passed)
    firstView,
    // when the initial view's sharp ground & houses tiles are in (or SHARP_VIEW_WAIT after firstView)
    sharpView,
    tiles,
    water,
    trees,
    rails,
    lamps,
    // their lights follow the time of day (setTime) and glow at night (setNight)
    signals,
    masts,
    parkDoors,
    sunShadows,
    treeShadows,
    surfaces,
    // whether the water was drawn in the last frame and moves, so that another frame should follow;
    // a frame for it alone doesn't keep the view from counting as settled
    waterMoving: false,
    // The ground's meshes drawn now, for picking a point on the ground. A tile out of view stays
    // loaded with its scene taken out of tiles.group, so its meshes still have a parent; their
    // matrixWorld then lacks the frame, which puts them hundreds of metres off.
    get ground() {
      const drawn = (o) => { for (; o; o = o.parent) if (o === tiles.group) return true; else if (!o.visible) return false; return false; };
      return [...ground].filter(drawn);
    },
    // where the sun is: the direction to it in the scene and its altitude in degrees; without this
    // the buildings throw no shadows by day. `day` is how light it is, 0 to 1, where the altitude doesn't say: under a
    // grey sky, without shadows, `deg` is 0
    setSun(dir, deg, day = daylight(deg)) {
      sunShadows.setSun(dir, deg);
      contact.setDay(day);
      treeShadows.setSun(dir);
    },
    setAmbient(skyColor, groundColor, sunScale = 1) {
      cityAmbient.citySky.value.copy(skyColor);
      cityAmbient.cityGround.value.copy(groundColor);
      cityAmbient.citySun.value = sunScale;
    },
  };
}
