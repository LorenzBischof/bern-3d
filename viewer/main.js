import { bern, startTime } from './clock.js';
import './grade.js';
import * as THREE from 'three';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createCity } from './city.js';
import { createControls } from './controls.js';
import { createPick } from './pick.js';
import { createTransit, vehicleHeadlights } from './transit.js';
import { SITE, sunDirection, streetLighting, daylight, skyColor } from './sky.js';
import { setWindowTime } from './windows.js';
import { createAtmosphere, untoneMapAgX, outdoorExposure, outdoorFlat, outdoorSun } from './atmosphere.js';
import { createWeather, falling, PRESETS } from './weather.js';
import { createStill } from './still.js';
import { offerFeedback } from './feedback.js';
import { createHeights } from './heights.js';
import { createLocate } from './locate.js';
import { createRain, rainVeil, rainLook, setRainLook } from './rain.js';

const renderer = new THREE.WebGLRenderer({ antialias: true });   // for the vehicles over a still city (still.js)
renderer.toneMapping = THREE.AgXToneMapping;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const NEAR = 5;   // m, the near plane's distance close by
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, NEAR, 60000);
// from above the Rosengarten, looking over the old town
camera.position.set(1900, 360, -700);
const controls = createControls(camera, renderer.domElement, (ndc, found) => pick.at(ndc, found));
controls.target.set(650, -15, 300);
// or the eye and the point looked at from a link, in the scene's metres (#cam=x,y,z,x,y,z)
const options = new URLSearchParams(location.hash.slice(1));
const cam = options.get('cam')?.split(',').map(Number);
if (cam?.length === 6 && cam.every(Number.isFinite)) {
  camera.position.set(cam[0], cam[1], cam[2]);
  controls.target.set(cam[3], cam[4], cam[5]);
}
controls.update();
// another link pasted into this tab
addEventListener('hashchange', () => location.reload());

const opened = Date.now(), hold = options.has('hold');
const shift = startTime(opened, options.get('time'), options.get('date')) - opened;
const now = () => new Date((hold ? opened : Date.now()) + shift);

// ms between two frames at least on a phone or tablet, which with a screen of 120 Hz would draw twice as
// many as at 60 and be hot, and slower, within minutes (90 Hz stays)
const SHORTEST = matchMedia('(pointer: coarse)').matches ? 10 : 0;
let dirty = false, pending = false, lastFrame = -Infinity, lastDrawMs = 0, tick;
function requestFrame() {
  if (!pending && !document.hidden) {
    pending = true;
    requestAnimationFrame(draw);
  }
}
function invalidate() {
  dirty = true;
  requestFrame();
}

// the sky, the mountains on the horizon and the haze between
const atmosphere = createAtmosphere(renderer);
scene.add(atmosphere.backdrop, atmosphere.mountains);
atmosphere.compile().then(light);
new THREE.TextureLoader().loadAsync('mountain-relief.png').then((relief) => {
  atmosphere.setRelief(relief);
  invalidate();
}).catch(error => console.warn(`No mountain relief: ${error.message}`));

const sun = new THREE.DirectionalLight(0xffffff, 1);
scene.add(sun, sun.target);

// The scene is drawn into `picture`, whose depth tells the rain what stands in front of it,
// and then tone-mapped onto the screen (output), the rain over it.
const picture = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(1, 1) });
const output = new OutputPass();
output.renderToScreen = true;
const rain = createRain(picture.depthTexture);
const pick = createPick(renderer, camera, picture.depthTexture);
rainLook.rainSky.value = atmosphere.sky;
function resize() {
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));   // the browser's zoom changes it
  renderer.setSize(innerWidth, innerHeight);
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  picture.setSize(size.x, size.y);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
resize();

// what falls in Bern at the time shown and the wind, or what a link fixes (#weather=rain, snow
// or none); while anything falls the sky is grey
const weather = createWeather(SITE, light);
const fixed = options.get('weather');
const fixedWeather = Object.hasOwn(PRESETS, fixed ?? '') ? PRESETS[fixed] : null;

// lit by the vehicles' headlights at night, under the veil in rain and snow, and fading into the haze
const extend = (shader, layer) => {
  if (layer !== 'water') vehicleHeadlights(shader);
  rainVeil(shader);
  atmosphere.haze(shader);
};
const city = createCity({ url: new URL('tileset.json', location.href).href, tileset: window.tilesetIn,
  keepGround: false, camera, renderer, invalidate, extend });
scene.add(city.group);
if (options.get('surfaces') === 'off') city.surfaces.show(false);
// A link without vehicles needs neither the timetable nor the vehicle models.
const transit = options.get('transit') === 'off' ? null : createTransit({
  url: new URL('transit.bin', location.href).href, city, camera, extend,
});
if (transit) {
  scene.add(transit.group);
  transit.loaded.then(invalidate);
}
// the city's picture without the vehicles, for the frames in which only they move; whether `picture` is that
const still = transit && createStill({ renderer, scene, camera, picture, group: transit.group, light: sun });
let bare = false;
transit?.loaded.then(() => still.compile()).then(invalidate);

const windTo = new THREE.Vector3();
// The buildings' shadows stay as they are while the page is open, until the sun is this far from where it was for them:
// about 40 minutes. Made again more often, they would move and cost the GPU for a change hardly seen.
const SHADOWS_AGAIN = 10 * Math.PI / 180;
let shadowSun = null;
let lightPending = false;
function light() {
  lightPending = document.hidden;
  if (lightPending) return;
  const ms = now().getTime();
  const { dir: d, deg } = sunDirection(ms, SITE);
  const dir = new THREE.Vector3(...d), day = daylight(deg);
  // rain or snow: the wind blows from windDir, degrees clockwise from north (-z)
  const w = fixedWeather ?? weather.at(ms), [what, amount] = w ? falling(w) : [null, 0];
  setRainLook(what, amount);
  // Open-Meteo is named while its rain or snow falls, not a link's fixed weather
  document.getElementById('weather-credit').hidden = !what || Boolean(fixedWeather);
  if (what) {
    const bearing = (w.windDir + 180) * Math.PI / 180;
    windTo.set(Math.sin(bearing), 0, -Math.cos(bearing)).multiplyScalar(w.wind / 3.6);
  }
  rain.set(what, amount, windTo, day);
  atmosphere.set(dir, deg, what ? 1 : 0);
  renderer.toneMappingExposure = outdoorExposure(day);
  sun.position.copy(dir).multiplyScalar(1000);
  sun.color.copy(atmosphere.sunColour);
  sun.intensity = outdoorSun * atmosphere.sunShare;
  atmosphere.light(city, sun.intensity, outdoorFlat(day));
  // a plain colour until the sky's shaders are ready
  renderer.setClearColor(untoneMapAgX(new THREE.Color(skyColor(deg)), renderer.toneMappingExposure));
  atmosphere.draw(renderer.toneMappingExposure);
  transit?.setNight(1 - day);
  city.lamps.setNight(streetLighting(deg));
  city.signals.setNight(1 - day);
  setWindowTime(bern(new Date(ms)).seconds / 3600, streetLighting(deg));
  // while anything falls the sun is too weak for its shadows to be seen: they are left out, as at night
  if (what || deg <= 0) shadowSun = null;
  else if (!shadowSun || shadowSun.angleTo(dir) > SHADOWS_AGAIN) shadowSun = dir;
  city.setSun(shadowSun ?? dir, what ? 0 : deg, day);
  city.water.setDate(ms);
  invalidate();
}
light();
setInterval(light, 60000);
// a lost context takes the sky's cube with it
renderer.domElement.addEventListener('webglcontextrestored', light);

const clock = () => ({ ...bern(now()), live: !hold });

controls.addEventListener('change', invalidate);
addEventListener('resize', () => { resize(); invalidate(); });
rain.compile(renderer, camera).then(invalidate);

// for looking into from the browser's console or a test (tools/shots.mjs waits for loading)
window.bern3d = { renderer, camera, controls, city, transit, rain, invalidate, get loading() { return city.loading; } };

const status = document.getElementById('status');
const share = document.getElementById('share');
let resetCopied, firstShown = false;
// a tick in the button, and the words for a screen reader
function showCopied(copied) {
  share.classList.toggle('copied', copied);
  document.getElementById('copied').textContent = copied ? 'View link copied' : '';
}
// a link to what is shown now, its weather included: the date and time bring it back, or the option that fixed it
function viewLink() {
  const link = new URL(location.href);
  link.search = '';
  const position = [...camera.position.toArray(), ...controls.target.toArray()];
  // the time shown, which has gone on since the link that opened the map
  const { date, seconds } = bern(now());
  const params = new URLSearchParams({ date, time: new Date(seconds * 1000).toISOString().slice(11, 19) });
  for (const key of ['hold', 'weather', 'transit', 'surfaces']) {
    if (options.has(key)) params.set(key, options.get(key));
  }
  link.hash = `cam=${position.map(n => n.toFixed(2)).join(',')}&${params}`;
  return link;
}
share.onclick = async () => {
  const link = viewLink();
  try {
    await navigator.clipboard.writeText(link.href);
    showCopied(true);
    clearTimeout(resetCopied);
    resetCopied = setTimeout(showCopied, 2000, false);
  } catch {
    prompt('Copy this view link', link.href);
  }
};
const locate = createLocate({ camera, controls, city, heightAt: createHeights(renderer, city), invalidate });
for (const trouble of ['load-retry', 'load-error']) {
  city.tiles.addEventListener(trouble, () => {
    if (!firstShown) status.textContent = 'Could not load the map. Retrying…';
  });
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (lightPending) light();
  invalidate();
});

// The near plane goes out with the camera: at 5 m the depth buffer's steps are 1 m at 9 km, and a river's bed came
// through its water in specks that changed with every move. A quarter of the way to the nearest tile drawn is clear
// of everything in the view's corners too, less TALL m for the trees and vehicles, which stand out of the tiles'
// boxes; and rain, which falls round the camera, shows only from a 15th of the way to the point looked at (rain.js).
const TALL = 50;
function clearNear() {
  let away = Infinity;
  for (const tile of city.tiles.visibleTiles) away = Math.min(away, tile.traversal.distanceFromCamera);
  let near = away < Infinity ? (away - TALL) / 4 : NEAR;
  if (rain.falling) near = Math.min(near, camera.position.distanceTo(controls.target) / 21);
  near = Math.max(NEAR, near);
  if (near === camera.near) return;
  camera.near = near;
  camera.updateProjectionMatrix();
}

function draw(time) {
  pending = false;
  if (document.hidden) return;
  if (time - lastFrame < SHORTEST) {
    requestFrame();
    return;
  }
  const frameStart = performance.now();
  const frameGap = time - lastFrame;
  lastFrame = time;
  locate.update();
  controls.update();
  camera.updateMatrixWorld();
  const revealing = city.update();
  clearNear();
  // Defer transit simulation ticks only when the camera is moving and frames are actually slipping
  // past a 60 Hz budget, so buses and trams glide smoothly during normal panning/orbiting.
  const spent = performance.now() - frameStart;
  const deferTransit = dirty && (spent > 12 || lastDrawMs > 18 || (frameGap > 42 && frameGap < 250));
  const at = clock(), moving = transit?.update(at, renderer.domElement.height, deferTransit);
  const signalSwitched = city.signals.setTime(at.seconds), doorSwitched = city.parkDoors.setTime(at), switched = signalSwitched || doorSwitched;
  // while only the rain and the vehicles move, the last picture again with them over it
  const over = !(dirty || revealing || city.waterMoving || pick.pending) && still?.ready && transit.apart;
  const changed = !over && (dirty || revealing || moving || switched || city.waterMoving || pick.pending), raining = rain.visible();
  // A draw can expose moving water. Check again next frame. Live traffic
  // can enter the view even when no vehicle is currently visible.
  if (changed || moving || raining || city.loading || transit?.loading || (transit && !hold)) requestFrame();
  // without it, the traffic signals in view need only a look each second
  else if (!hold && city.signals.inView) {
    clearTimeout(tick);
    tick = setTimeout(requestFrame, 1000 - now().getMilliseconds());
  }
  if (!firstShown && city.tiles.visibleTiles.size) {
    firstShown = true;
    status.textContent = 'Loading Bern…';
    pick.at(new THREE.Vector2(), () => {});   // compiles its shader before the first touch
    share.hidden = false;
    locate.offer();
    // agents look into feedback: rain, snow and grey skies would only hide what it is about
    offerFeedback(() => {
      const view = new URLSearchParams(viewLink().hash.slice(1));
      view.set('weather', 'none');
      return view.toString();
    });
  }
  if (!status.hidden && firstShown && city.tiles.root && !city.loading && !transit?.loading) {
    status.hidden = true;
    // a build of a few squares (docs/local-preview.md)
    document.getElementById('preview').hidden = !city.tiles.root.extras?.area;
  }
  if (!(changed || moving || switched || raining)) {
    lastDrawMs = 0;
    return;
  }
  dirty = false;
  if (changed) {
    // Only precipitation and picking sample the resolved depth. Keep MSAA for colour.
    picture.resolveDepthBuffer = raining || pick.pending;
    renderer.setRenderTarget(picture);
    renderer.render(scene, camera);
    if (pick.pending) pick.read();
    bare = false;
  } else if (over && (switched || (moving && !bare))) {
    still.take();
    bare = true;
  }
  output.render(renderer, null, picture);
  if (bare) still.over();
  if (raining) rain.draw(renderer, camera, performance.now(), controls.target);
  lastDrawMs = performance.now() - frameStart;
}
