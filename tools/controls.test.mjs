import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createControls } from '../viewer/controls.js';

const W = 800, H = 600;
const event = (type, data) => Object.assign(new Event(type, { cancelable: true }), data);

// The controls over a flat ground at `level`, with the clock in the test's hands
function setup(t, { eye = [0, 400, 600], target = [0, 0, 0], level = 0, wait = 0 } = {}) {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const canvas = Object.assign(new EventTarget(), { clientWidth: W, clientHeight: H,
    getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {} });
  const camera = new THREE.PerspectiveCamera(50, W / H, 5, 60000);
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), -level);
  const groundAt = (ndc) => {
    const { ray } = new THREE.Raycaster();
    camera.updateMatrixWorld();
    ray.origin.setFromMatrixPosition(camera.matrixWorld);
    ray.direction.set(ndc.x, ndc.y, 0.5).unproject(camera).sub(ray.origin).normalize();
    return ray.intersectPlane(ground, new THREE.Vector3());
  };
  // the pick answers after `wait` frames
  let picks = [];
  const controls = createControls(camera, canvas, (ndc, found) => {
    const point = groundAt(ndc);
    if (wait) picks.push({ left: wait, answer: () => found(point) });
    else found(point);
  });
  camera.position.set(...eye);
  controls.target.set(...target);
  controls.update();
  camera.updateMatrixWorld();
  const frame = (ms = 16) => {
    now += ms;
    const due = picks.filter((p) => --p.left <= 0);
    picks = picks.filter((p) => p.left > 0);
    due.forEach((p) => p.answer());
    controls.update();
    camera.updateMatrixWorld();
  };
  // where a point of the scene is on the canvas, and which point of the ground is there
  const seen = (p) => { const q = p.clone().project(camera); return [(q.x + 1) / 2 * W, (1 - q.y) / 2 * H]; };
  const under = ([x, y]) => groundAt({ x: 2 * x / W - 1, y: 1 - 2 * y / H });
  const polar = () => Math.acos(-camera.getWorldDirection(new THREE.Vector3()).y);
  const heading = () => { const d = camera.getWorldDirection(new THREE.Vector3()); return Math.atan2(d.x, -d.z); };
  const send = (type, id, [clientX, clientY], more) => canvas.dispatchEvent(event(type, { pointerId: id, pointerType: 'touch', button: 0, clientX, clientY, ...more }));
  // fingers (or the mouse) along `path(0..1)`, an event for each and then a frame; held still before they lift
  function drag(path, more, { steps = 20, hold = true } = {}) {
    path(0).forEach((p, id) => send('pointerdown', id, p, more));
    for (let i = 1; i <= steps; i++) { path(i / steps).forEach((p, id) => send('pointermove', id, p, more)); frame(); }
    if (hold) for (let i = 0; i < 10; i++) frame();
    path(1).forEach((p, id) => send('pointerup', id, p, more));
  }
  const settle = () => { for (let i = 0; i < 200; i++) frame(); };
  return { camera, controls, canvas, frame, seen, under, polar, heading, send, drag, settle };
}
const near = (a, b, by, what) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= by, `${what}: ${a} is not ${b}`));

test('the point under a finger or the mouse stays there while it drags, on a hill too', (t) => {
  for (const more of [{ pointerType: 'touch' }, { pointerType: 'mouse' }]) {
    for (const level of [0, 250]) {
      const { drag, seen, under, settle, camera } = setup(t, { level });
      const point = under([300, 400]);
      drag((s) => [[300 + 250 * s, 400 - 60 * s]], more);
      near(seen(point), [550, 340], 0.01, 'the point');
      settle();
      near(seen(point), [550, 340], 0.01, 'the point, later');
      assert.ok(Math.abs(camera.position.y - 400) < 1e-6);
      t.mock.restoreAll();
    }
  }
});

test('a drag that is let go in motion glides on a little', (t) => {
  const { drag, seen, under, settle } = setup(t);
  const point = under([300, 400]);
  drag((s) => [[300 + 200 * s, 400]], {}, { hold: false });
  settle();
  const [x] = seen(point);
  assert.ok(x > 530 && x < 700, `${x}`);
});

test('two unsteady fingers moved together neither zoom nor turn', (t) => {
  const { drag, camera, heading, polar } = setup(t);
  const { y } = camera.position, h = heading(), p = polar();
  let i = 0;
  const shake = () => [1.5, -2, 0.5, 2, -1][i++ % 5];
  drag((s) => [[250 + 200 * s + shake(), 400 + shake()], [400 + 200 * s + shake(), 380 + shake()]]);
  assert.ok(Math.abs(camera.position.x) > 100);
  near([camera.position.y, heading(), polar()], [y, h, p], 1e-6, 'height, heading and tilt');
});

test('a pinch zooms and a twist turns about the middle of the fingers', (t) => {
  const { drag, camera, seen, under, heading } = setup(t);
  const point = under([500, 350]), d = camera.position.distanceTo(point);
  drag((s) => [[450 - 100 * s, 350], [550 + 100 * s, 350]]);
  near(seen(point), [500, 350], 0.01, 'the middle');
  const nearer = d / camera.position.distanceTo(point);
  assert.ok(nearer > 2.6 && nearer < 3.01, `${nearer}`);   // 3 times apart, less the threshold
  const h = heading(), a = (s) => s * Math.PI / 2;
  drag((s) => [[500 - 100 * Math.cos(a(s)), 350 - 100 * Math.sin(a(s))], [500 + 100 * Math.cos(a(s)), 350 + 100 * Math.sin(a(s))]]);
  near(seen(point), [500, 350], 0.01, 'the middle');
  // the city turns with them, clockwise: the view's heading the other way
  const turned = heading() - h;
  assert.ok(turned < -1.2 && turned > -Math.PI / 2, `${turned}`);
});

test('two fingers side by side moved up tilt towards the horizon, not past the limit', (t) => {
  const { drag, polar, heading, under, seen } = setup(t);
  const p = polar(), h = heading(), point = under([400, 400]);
  const up = (px) => (s) => [[330, 400 - px * s], [470, 400 - px * s]];
  drag(up(40));
  assert.ok(polar() > p + 0.2);
  assert.ok(Math.abs(heading() - h) < 1e-6);
  near(seen(point), [400, 400], 0.01, 'the point under them');
  drag(up(390));
  assert.ok(Math.abs(polar() - Math.PI * 0.48) < 1e-4);
});

test('the right button, or Ctrl and the left, turns about what is under the cursor', (t) => {
  for (const more of [{ button: 2 }, { ctrlKey: true }, { shiftKey: true }]) {
    const { drag, seen, under, heading, camera } = setup(t);
    const point = under([200, 450]), h = heading(), d = camera.position.distanceTo(point);
    drag((s) => [[200 + 150 * s, 450 + 20 * s]], { pointerType: 'mouse', ...more });
    near(seen(point), [200, 450], 0.01, 'the point');
    assert.ok(Math.abs(heading() - h) > 1);
    assert.ok(Math.abs(camera.position.distanceTo(point) - d) < 1e-6);
    t.mock.restoreAll();
  }
});

test('the wheel, a touchpad pinch and a double tap zoom to the cursor, within the limits', (t) => {
  const { canvas, camera, seen, under, settle } = setup(t);
  const at = { clientX: 650, clientY: 420 }, point = under([650, 420]);
  const distance = () => camera.position.distanceTo(point);
  const wheel = (deltaY, more) => { const e = event('wheel', { ...at, deltaY, deltaMode: 0, ...more }); canvas.dispatchEvent(e); assert.ok(e.defaultPrevented); settle(); };
  let d = distance();
  const step = (from, to) => { const by = d / distance(); assert.ok(by > from && by < to, `${by}`); near(seen(point), [650, 420], 0.05, 'the point'); d = distance(); };
  wheel(-100); step(1.2, 1.4);
  wheel(-3, { deltaMode: 1 }); step(1.2, 1.5);
  wheel(-10, { ctrlKey: true }); step(1.05, 1.2);
  wheel(100); step(0.7, 0.85);
  canvas.dispatchEvent(event('dblclick', at)); settle(); step(1.99, 2.01);
  for (let i = 0; i < 30; i++) wheel(-400);
  assert.ok(Math.abs(distance() - 20) < 0.1);
  for (let i = 0; i < 30; i++) wheel(400);
  assert.ok(Math.abs(distance() - 30000) < 10);
});

test('a drag at the horizon does not shoot off', (t) => {
  const { drag, camera } = setup(t, { eye: [0, 100, 0], target: [0, 60, -600] });
  drag((s) => [[400, 262 - 100 * s]], {}, { hold: false });
  assert.ok(camera.position.toArray().every(Number.isFinite));
  assert.equal(Math.round(camera.position.y), 100);
  assert.ok(Math.abs(camera.position.z) < 6000, `${camera.position.z}`);
});

test('scripts and links still move the camera through three.js', (t) => {
  const { controls, camera, settle } = setup(t);
  camera.position.set(100, 200, 300);
  controls.target.set(50, 0, 0);
  controls.update();
  near(camera.position.toArray(), [100, 200, 300], 1e-6, 'the eye');
  controls.rotateLeft(0.5);
  settle();
  near(controls.target.toArray(), [50, 0, 0], 1e-6, 'the point looked at');
  assert.ok(Math.abs(camera.position.x - 100) > 50);
});

test('a flick goes as far when the pick takes longer than it', (t) => {
  const moved = [0, 1, 3, 6, 12].map((wait) => {
    const { drag, settle, camera } = setup(t, { wait });
    drag((s) => [[300 + 150 * s, 400]], {}, { steps: 5, hold: false });
    settle();
    t.mock.restoreAll();
    return camera.position.x;
  });
  assert.ok(moved[0] < -150);
  for (const x of moved) assert.ok(Math.abs(x / moved[0] - 1) < 0.02, `${moved}`);
});

test('a drag between two frames counts', (t) => {
  const { send, seen, under, settle, frame } = setup(t), point = under([300, 400]);
  send('pointerdown', 0, [300, 400]);
  send('pointermove', 0, [400, 400]);
  send('pointercancel', 0, [400, 400]);   // and what the system takes over doesn't glide
  frame();
  settle();
  near(seen(point), [400, 400], 0.01, 'the point');
});

test('a pinch glides on alike however its fingers lift', (t) => {
  const heights = [0, 1, 3, 5].map((gap) => {
    const { send, frame, settle, camera } = setup(t, { wait: 2 });
    const at = (s, id) => [400 + (id ? 1 : -1) * (50 + 60 * s), 350];
    [0, 1].forEach((id) => send('pointerdown', id, at(0, id)));
    for (let i = 1; i <= 15; i++) { [0, 1].forEach((id) => send('pointermove', id, at(i / 15, id))); frame(); }
    send('pointerup', 0, at(1, 0));
    for (let i = 0; i < gap; i++) frame();
    send('pointerup', 1, at(1, 1));
    settle();
    t.mock.restoreAll();
    return camera.position.y;
  });
  for (const y of heights) assert.ok(Math.abs(y - heights[0]) < 0.5, `${heights}`);
});

test('the finger left of two drags on', (t) => {
  const { send, frame, camera } = setup(t);
  send('pointerdown', 0, [300, 350]);
  send('pointerdown', 1, [500, 350]);
  frame();
  send('pointerup', 0, [300, 350]);
  const { x } = camera.position;
  for (let i = 1; i <= 10; i++) { send('pointermove', 1, [500 + 10 * i, 350]); frame(); }
  assert.ok(camera.position.x < x - 50);
});

test('zooming out and tilting never take the camera into the ground', (t) => {
  const low = { eye: [0, 100, 0], target: [0, 50, -600] };
  for (const y of [5, 100, 250]) {
    const { canvas, camera, settle } = setup(t, low);
    for (let i = 0; i < 10; i++) { canvas.dispatchEvent(event('wheel', { clientX: 400, clientY: y, deltaY: 200, deltaMode: 0 })); settle(); }
    assert.ok(camera.position.y >= 100 - 1e-6, `${camera.position.y}`);
    t.mock.restoreAll();
  }
  for (const y of [100, 200, 300, 500]) {
    for (const x of [50, 400]) {
      const { drag, camera } = setup(t, { eye: [0, 400, 0], target: [0, 0, -900] });
      drag((s) => [[x, y - 300 * s]], { pointerType: 'mouse', button: 2 });
      assert.ok(camera.position.y > 0, `${camera.position.y} from ${x}, ${y}`);
      t.mock.restoreAll();
    }
  }
});
