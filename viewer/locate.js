// The button for where the user is (#locate in index.html): the camera flies there, and then goes along with the position and
// turns with the phone's compass, until the user moves it. The position stays in the browser.
import * as THREE from 'three';

const DISTANCE = 160, POLAR = 0.65;   // m from the place, and rad from straight above it: into the streets, over the roofs
const FLIGHT = 1.6;                   // s
const EASE = 0.25;                    // s in which 1/e of a change of the position or the compass is left to do
const STILL = 1, STEADY = 2 * Math.PI / 180;   // m and rad a change is too small for, or the noise would draw the city without end
const FAR = 300;                      // m from which the camera flies to a better position
const READ_AGAIN = 250;               // ms between two readings of the ground's height
const ROUGH = 200;                    // m: a position no better than this is said to be rough
const SAID = 6000;                    // ms a message stays

const { lerp, damp } = THREE.MathUtils;
const angleTo = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

// WGS84 in degrees to the scene's x and z: swisstopo's approximation, good to a metre
export function toScene(latitude, longitude) {
  const p = (latitude * 3600 - 169028.66) / 10000, l = (longitude * 3600 - 26782.5) / 10000;
  const east = 2600072.37 + 211455.93 * l - 10938.51 * l * p - 0.36 * l * p * p - 44.54 * l ** 3;
  const north = 1200147.07 + 308807.95 * p + 3745.25 * l * l + 76.63 * p * p - 194.56 * l * l * p + 119.79 * p ** 3;
  return { x: east - 2600000, z: 1200000 - north };
}

// Where the phone points, in rad clockwise from north, or null without a compass: where the top of the screen does when it
// lies flat and its back when it is held up, and between the two in between. `turned` is the screen's angle in degrees.
export function heading({ alpha, beta, gamma, absolute, webkitCompassHeading, webkitCompassAccuracy }, turned = 0) {
  const rad = Math.PI / 180;
  if (Number.isFinite(webkitCompassHeading)) return webkitCompassAccuracy < 0 ? null : (webkitCompassHeading + turned) * rad;
  if (!absolute || alpha === null) return null;
  // the screen's way up less its way out
  const to = new THREE.Vector3(Math.sin(turned * rad), Math.cos(turned * rad), -1).applyEuler(new THREE.Euler(beta * rad, gamma * rad, alpha * rad, 'ZXY'));
  return Math.atan2(to.x, to.y);
}

// The smooth way from one view to another, out and in again if they are far apart (van Wijk and Nuij 2003, as in d3's
// interpolateZoom): at t from 0 to 1 the share of the way along the ground, and the distance.
export function flight(way, from, to, t) {
  way = Math.max(way, 1);   // m: on the spot it would be 0 / 0
  const b0 = (to * to - from * from + 4 * way * way) / (4 * from * way);
  const b1 = (to * to - from * from - 4 * way * way) / (4 * to * way);
  const r0 = -Math.asinh(b0), r = THREE.MathUtils.lerp(r0, -Math.asinh(b1), t);
  return { along: from / (2 * way) * (Math.cosh(r0) * Math.tanh(r) - Math.sinh(r0)), distance: from * Math.cosh(r0) / Math.cosh(r) };
}

// Whether the city's own squares, 2 km at most, cover a place, and not only the land round it
function inCity({ root }, { x, z }) {
  const look = ({ boundingVolume: { box }, children = [] }) => Math.abs(x - box[0]) <= box[3] && Math.abs(-z - box[1]) <= box[7]
    && (box[3] < 1500 || children.some(look));
  return look(root);
}

// `heightAt(x, z, found)` is heights.js's. update() moves the camera and comes before the controls', each frame; offer() shows the button.
export function createLocate({ camera, controls, city, heightAt, invalidate }) {
  const button = document.getElementById('locate'), said = document.getElementById('locate-said');
  let state = 'off', watch = null, quiet;
  let wanted = null;      // where the camera is to look, and from where: { x, y, z, yaw }
  let goal = null;        // the same, on its way there
  let flying = null;      // { from: the view it began at, done: s }
  let rough = false;      // whether the last position was, as said once
  let compass = null, last = 0, stale = false, reading = false, readAt = 0;

  function show(next, text = '') {
    state = button.dataset.state = next;
    button.setAttribute('aria-pressed', String(next === 'searching' || next === 'locked'));
    said.textContent = text;
    clearTimeout(quiet);
    if (text) quiet = setTimeout(() => { said.textContent = ''; }, SAID);
  }
  function stop(next = 'off', text) {
    if (watch !== null) navigator.geolocation.clearWatch(watch);
    for (const type of ['deviceorientation', 'deviceorientationabsolute']) removeEventListener(type, turn);
    watch = wanted = goal = flying = compass = null;
    show(next, text);
  }

  function turn(e) {
    const now = heading(e, screen.orientation?.angle ?? globalThis.orientation ?? 0);
    if (now === null || (compass !== null && Math.abs(angleTo(compass, now)) < STEADY)) return;
    compass = now;
    if (!wanted) return;
    wanted.yaw = now;
    invalidate();
  }
  function viewNow() {
    const { radius, phi, theta } = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    return { ...controls.target, distance: radius, yaw: -theta, polar: phi };
  }
  function located({ coords: { latitude, longitude, accuracy } }) {
    if (watch === null) return;   // stopped meanwhile
    const at = toScene(latitude, longitude);
    if (!inCity(city.tiles, at)) { stop('off', 'You are outside the map of Bern.'); return; }
    const away = wanted ? Math.hypot(at.x - wanted.x, at.z - wanted.z) : Infinity;
    const was = rough;
    rough = accuracy > ROUGH;
    if (state !== 'locked' || rough !== was) show('locked', rough ? `Your location is only known to about ${(accuracy / 1000).toFixed(1)} km.` : '');
    if (away < STILL) return;
    if (away > FAR) {
      const from = viewNow();
      controls.rest();
      wanted = { ...at, y: from.y, yaw: compass ?? from.yaw };
      goal = { ...wanted };
      flying = { from, done: matchMedia('(prefers-reduced-motion: reduce)').matches ? FLIGHT : 0 };
    } else Object.assign(wanted, at);
    stale = true;
    invalidate();
  }
  function failed({ code }) {
    if (watch === null) return;
    if (code === 1) stop('blocked', 'Location is blocked. Allow it for this page in the browser.');
    else if (!wanted) stop('off', 'Your location could not be found.');
    else if (code === 2) show('searching');   // lost: it may come back
  }

  button.onclick = () => {
    if (watch !== null) { stop(); return; }
    show('searching');
    for (const type of ['deviceorientation', 'deviceorientationabsolute']) addEventListener(type, turn);
    // an iPhone asks for the compass too, and only in a click; without it the view keeps its direction
    globalThis.DeviceOrientationEvent?.requestPermission?.().catch(() => {});
    watch = navigator.geolocation.watchPosition(located, failed, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
  };
  controls.addEventListener('manual', () => { if (watch !== null) stop(); });
  // the browser's settings, where it tells of them
  navigator.permissions?.query({ name: 'geolocation' }).then((permission) => {
    permission.onchange = () => {
      if (permission.state !== 'denied') {
        if (state === 'blocked') show('off');
      } else if (watch !== null) failed({ code: 1 });
      else if (state !== 'blocked') show('blocked');
    };
    permission.onchange();
  }).catch(() => {});

  // the tiles on the way are coarser, so the height is read until all are in
  function readHeight(now) {
    if (flying || city.loading) stale = true;
    if (!stale || reading) return;
    if (now - readAt < READ_AGAIN) { invalidate(); return; }
    stale = false;
    reading = true;
    readAt = now;
    const of = wanted, { x, z } = of;
    heightAt(x, z, (y) => {
      reading = false;
      if (y === null || wanted !== of || of.x !== x || of.z !== z || Math.abs(y - of.y) < 0.1) return;
      of.y = y;
      invalidate();
    });
  }

  return {
    offer() { button.hidden = !navigator.geolocation; },
    update() {
      if (!wanted) return;
      const now = performance.now(), dt = Math.min(now - last, 100) / 1000;
      last = now;
      readHeight(now);
      const turnBy = angleTo(goal.yaw, wanted.yaw);
      const off = Math.hypot(wanted.x - goal.x, wanted.y - goal.y, wanted.z - goal.z) + DISTANCE * Math.abs(turnBy);
      if (!flying && !off) return;
      if (off < 0.05) Object.assign(goal, wanted);
      else {
        for (const axis of ['x', 'y', 'z']) goal[axis] = damp(goal[axis], wanted[axis], 1 / EASE, dt);
        goal.yaw = damp(goal.yaw, goal.yaw + turnBy, 1 / EASE, dt);
      }
      let view = { ...goal, distance: DISTANCE, polar: POLAR };
      if (flying) {
        const { from } = flying;
        flying.done += dt;
        const t = THREE.MathUtils.smootherstep(flying.done, 0, FLIGHT);
        const { along, distance } = flight(Math.hypot(goal.x - from.x, goal.z - from.z), from.distance, DISTANCE, t);
        view = { x: lerp(from.x, goal.x, along), y: lerp(from.y, goal.y, t), z: lerp(from.z, goal.z, along), distance,
          yaw: from.yaw + angleTo(from.yaw, goal.yaw) * t, polar: lerp(from.polar, POLAR, t) };
        if (flying.done >= FLIGHT) flying = null;
      }
      const { x, y, z, yaw, polar, distance } = view;
      controls.target.set(x, y, z);
      camera.position.setFromSphericalCoords(distance, polar, -yaw).add(controls.target);
      camera.lookAt(controls.target);   // for a finger resting on the map, whose drag goes on from where the camera looks
      invalidate();
    },
  };
}
