import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createControls } from '../viewer/controls.js';
import { createLocate, flight, heading, toScene } from '../viewer/locate.js';

const close = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} is not ${b}`);
const deg = (rad) => ((rad * 180 / Math.PI) % 360 + 360) % 360;
const BUNDESHAUS = { latitude: 46.94659, longitude: 7.44416 };

test('a position comes to its place in the scene', () => {
  const origin = toScene(46.951082877, 7.438632495);   // the old observatory, the grid's origin
  close(origin.x, 0, 1, 'x');
  close(origin.z, 0, 1, 'z');
  // a second of latitude is 30.9 m, one of longitude 21.1 m here
  const beside = toScene(46.951082877 + 10 / 3600, 7.438632495 + 10 / 3600);
  close(beside.x, 211.5, 1, 'east');
  close(beside.z, -308.8, 1, 'north');
});

test('the heading holds flat, held up and with the screen turned', () => {
  const at = (alpha, beta, gamma, turned) => deg(heading({ alpha, beta, gamma, absolute: true }, turned));
  for (const beta of [0, 45, 89, 91, 120]) close(at(270, beta, 0), 90, 0.01, `east, tilted by ${beta}`);
  close(at(0, 0, 0, 90), 90, 0.01, 'flat, the screen turned');
  // held up in landscape, its right side up: the back looks where the rotation's -z does
  close(at(0, 0, -90, 90), 90, 0.01, 'held up, the screen turned');
  close(deg(heading({ webkitCompassHeading: 350, webkitCompassAccuracy: 10 }, 90)), 80, 0.01, "an iPhone's");
  assert.equal(heading({ webkitCompassHeading: 0, webkitCompassAccuracy: -1 }), null);
  assert.equal(heading({ alpha: 10, beta: 0, gamma: 0, absolute: false }), null);
  assert.equal(heading({ alpha: null, beta: null, gamma: null, absolute: true }), null);
});

test('a flight goes from view to view, and out on a long way', () => {
  for (const [way, from, to] of [[0, 1700, 160], [1e-6, 160, 160], [900, 1700, 160], [5000, 160, 160]]) {
    const fly = (t) => flight(way, from, to, t);
    close(fly(0).along, 0, 1e-6, 'along at first');
    close(fly(1).along, 1, 1e-6, 'along at last');
    close(fly(0).distance, from, 1e-3, 'the distance at first');
    close(fly(1).distance, to, 1e-3, 'the distance at last');
  }
  assert.ok(flight(5000, 160, 160, 0.5).distance > 1500);
});

// The button on a page whose position, compass, permission and clock are played here
function setup(t, { permission = 'granted', real = false, heightAt = (x, z, found) => found(12) } = {}) {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const attributes = {}, button = { dataset: {}, hidden: true, setAttribute: (name, value) => { attributes[name] = value; } }, said = {};
  const window = new EventTarget(), watches = new Map(), asked = { state: permission };
  const globals = {
    document: { getElementById: (id) => (id === 'locate' ? button : said) }, screen: {}, matchMedia: () => ({ matches: false }),
    addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window),
    navigator: { permissions: { query: async () => asked }, geolocation: {
      watchPosition(found, failed) { watches.set(watches.size + 1, { found, failed }); return watches.size; },
      clearWatch(id) { watches.get(id).cleared = true; },
    } },
  };
  for (const [name, value] of Object.entries(globals)) {
    const was = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => (was ? Object.defineProperty(globalThis, name, was) : delete globalThis[name]));
  }
  const camera = new THREE.PerspectiveCamera(50, 4 / 3, 5, 60000);
  const canvas = Object.assign(new EventTarget(), { clientWidth: 800, clientHeight: 600, getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {} });
  const controls = real ? createControls(camera, canvas, (ndc, found) => found(null))
    : Object.assign(new THREE.EventDispatcher(), { target: new THREE.Vector3(), rest() {}, update() {} });
  controls.target.set(650, -15, 300);
  camera.position.set(1900, 360, -700);
  controls.update();
  const square = (half, children) => ({ boundingVolume: { box: [0, 0, 0, half, 0, 0, 0, half, 0, 0, 0, 100] }, children });
  const city = { loading: false, tiles: { root: square(64000, [square(2000), square(2000, [square(1000)])]) } };
  const locate = createLocate({ camera, controls, city, heightAt, invalidate() {} });
  locate.offer();
  const fly = (s) => { for (let i = 0; i < s * 60; i++) { now += 1000 / 60; locate.update(); controls.update(); camera.updateMatrixWorld(); } };
  const point = (alpha) => window.dispatchEvent(Object.assign(new Event('deviceorientationabsolute'), { absolute: true, alpha, beta: 0, gamma: 0 }));
  const looks = () => deg(Math.atan2(controls.target.x - camera.position.x, camera.position.z - controls.target.z));
  const at = (coords) => [...watches.values()].at(-1).found({ coords });
  return { canvas, attributes, asked, button, said, watches, camera, controls, fly, point, looks, at, state: () => button.dataset.state };
}

test('the camera flies to the position, turns with the compass and lets go once the user moves it', (t) => {
  const { attributes, button, watches, camera, controls, fly, point, looks, at, state } = setup(t);
  assert.equal(button.hidden, false);
  button.onclick();
  assert.equal(state(), 'searching');
  fly(1);
  assert.deepEqual(camera.position.toArray(), [1900, 360, -700]);
  point(270);
  at(BUNDESHAUS);
  assert.equal(state(), 'locked');
  assert.equal(attributes['aria-pressed'], 'true');
  fly(4);
  const { x, z } = toScene(BUNDESHAUS.latitude, BUNDESHAUS.longitude);
  close(controls.target.distanceTo(new THREE.Vector3(x, 12, z)), 0, 0.01, 'the place');
  close(camera.position.distanceTo(controls.target), 160, 0.01, 'the distance');
  close(looks(), 90, 0.01, 'the direction');
  point(180);
  fly(3);
  close(looks(), 180, 0.1, 'the direction after turning');
  at({ ...BUNDESHAUS, latitude: BUNDESHAUS.latitude + 1 / 3600 });
  fly(3);
  close(controls.target.z, z - 30.9, 0.2, 'the place after walking');
  controls.dispatchEvent({ type: 'manual' });
  assert.equal(state(), 'off');
  assert.ok(watches.get(1).cleared);
  const left = camera.position.toArray();
  point(0);
  at(BUNDESHAUS);
  fly(1);
  assert.deepEqual(camera.position.toArray(), left);
});

test('a finger resting on the map does not turn the view away, and moving it lets go', (t) => {
  const { canvas, button, controls, fly, point, looks, at, state } = setup(t, { real: true });
  const finger = (type, clientX) => canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { pointerId: 0, pointerType: 'touch', button: 0, clientX, clientY: 300 }));
  button.onclick();
  point(270);
  at(BUNDESHAUS);
  fly(0.5);
  finger('pointerdown', 400);
  fly(4);
  point(180);
  fly(3);
  close(looks(), 180, 0.1, 'the direction');
  const { x, z } = toScene(BUNDESHAUS.latitude, BUNDESHAUS.longitude);
  close(controls.target.distanceTo(new THREE.Vector3(x, 12, z)), 0, 0.1, 'the place');
  assert.equal(state(), 'locked');
  finger('pointermove', 420);
  assert.equal(state(), 'off');
});

test('the height of a place left meanwhile is not taken', (t) => {
  const reads = [];
  const { button, controls, fly, at } = setup(t, { heightAt: (x, z, found) => reads.push(found) });
  button.onclick();
  at(BUNDESHAUS);
  fly(3);
  at({ ...BUNDESHAUS, latitude: BUNDESHAUS.latitude + 1 / 3600 });
  reads.shift()(80);
  fly(3);
  close(controls.target.y, -15, 0.01, 'the height before');
  reads.shift()(0);
  fly(3);
  close(controls.target.y, 0, 0.01, 'the height there');
});

test('a position that gets rough is said to be, once', (t) => {
  const { button, said, at, state } = setup(t);
  button.onclick();
  at({ ...BUNDESHAUS, accuracy: 10 });
  assert.equal(said.textContent, '');
  at({ ...BUNDESHAUS, accuracy: 2000 });
  assert.match(said.textContent, /2.0 km/);
  assert.equal(state(), 'locked');
  t.mock.timers.tick(6000);
  at({ ...BUNDESHAUS, accuracy: 2000 });
  assert.equal(said.textContent, '');
});

test('a position that is lost is searched again', (t) => {
  const { button, said, watches, at, state } = setup(t);
  button.onclick();
  at({ ...BUNDESHAUS, accuracy: 2000 });
  assert.match(said.textContent, /2.0 km/);
  watches.get(1).failed({ code: 2 });
  assert.equal(state(), 'searching');
  at(BUNDESHAUS);
  assert.equal(state(), 'locked');
});

test('it says why there is no position', async (t) => {
  const { asked, button, said, watches, at, state } = setup(t, { permission: 'denied' });
  await new Promise(setImmediate);
  assert.equal(state(), 'blocked');
  asked.state = 'prompt';
  asked.onchange();
  assert.equal(state(), 'off');
  button.onclick();
  watches.get(1).failed({ code: 1 });
  assert.equal(state(), 'blocked');
  assert.match(said.textContent, /blocked/);
  button.onclick();
  watches.get(2).failed({ code: 3 });
  assert.equal(state(), 'off');
  assert.match(said.textContent, /not be found/);
  button.onclick();
  at({ latitude: 47.37, longitude: 8.54 });   // Zürich
  assert.equal(state(), 'off');
  assert.match(said.textContent, /outside/);
});
