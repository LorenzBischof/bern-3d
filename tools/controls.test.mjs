import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createControls } from '../viewer/controls.js';

const W = 800, H = 600;
const event = (type, data) => Object.assign(new Event(type, { cancelable: true }), data);

// The controls over a flat ground at `level`, `tower` high in the upper part of the view, with the clock in the test's hands
function setup(t, { eye = [0, 400, 600], target = [0, 0, 0], level = 0, tower = level, wait = 0 } = {}) {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const canvas = Object.assign(new EventTarget(), { clientWidth: W, clientHeight: H,
    getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {} });
  const camera = new THREE.PerspectiveCamera(50, W / H, 5, 60000);
  const groundAt = (ndc) => {
    const { ray } = new THREE.Raycaster();
    camera.updateMatrixWorld();
    ray.origin.setFromMatrixPosition(camera.matrixWorld);
    ray.direction.set(ndc.x, ndc.y, 0.5).unproject(camera).sub(ray.origin).normalize();
    return ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), ndc.y > 0.4 ? -tower : -level), new THREE.Vector3());
  };
  // the pick reads the frame drawn after it is asked, and answers after `wait` more; 0 answers at once
  let picks = [];
  const controls = createControls(camera, canvas, (ndc, found) => {
    if (wait) picks.push({ left: wait + 1, ndc: ndc.clone(), found });
    else found(groundAt(ndc));
  });
  camera.position.set(...eye);
  controls.target.set(...target);
  controls.update();
  camera.updateMatrixWorld();
  const frame = (ms = 16) => {
    now += ms;
    const due = picks.filter((p) => --p.left <= 0);
    picks = picks.filter((p) => p.left > 0);
    due.forEach((p) => p.found(p.point));
    controls.update();
    camera.updateMatrixWorld();
    picks.forEach((p) => { p.point ??= groundAt(p.ndc); });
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
  const settle = (each = () => {}) => { for (let i = 0; i < 200; i++) { frame(); each(); } };
  return { camera, controls, canvas, frame, seen, under, polar, heading, send, drag, settle };
}
const near = (a, b, by, what) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= by, `${what}: ${a} is not ${b}`));

test('a drag carries the middle of the view along sideways, on a hill too', (t) => {
  for (const more of [{ pointerType: 'touch' }, { pointerType: 'mouse' }]) {
    for (const level of [0, 250]) {
      const { drag, seen, under, settle, camera } = setup(t, { level });
      const point = under([300, 300]);
      drag((s) => [[300 + 250 * s, 300]], more);
      settle();
      near(seen(point), [550, 300], 1, 'the point');
      assert.ok(Math.abs(camera.position.y - 400) < 1e-6);
      t.mock.restoreAll();
    }
  }
});

test('a drag goes as far forwards as back, glide and all, wherever it begins', (t) => {
  const far = [[200, 400], [400, 200], [350, 550], [550, 350]].map(([from, to]) => {
    const { drag, settle, camera } = setup(t), { z } = camera.position;
    drag((s) => [[400, from + (to - from) * s]], {}, { hold: false });
    settle();
    t.mock.restoreAll();
    return Math.abs(camera.position.z - z);
  });
  for (const m of far) assert.ok(Math.abs(m / far[0] - 1) < 0.02, `${far}`);
  // and as the ground in the middle of the view does under the finger, but for the glide
  assert.ok(far[0] > 300, `${far[0]}`);
});

test('a drag goes at one speed in all directions, wherever it begins, however tilted the view and past the anchor too', (t) => {
  for (const [height, back] of [[400, 1], [400, 1200], [400, 4000], [30, 52]]) {
    const speeds = [[8, 0], [0, 8], [0, -8], [6, 6], [-6, 6]].flatMap(([dx, dy]) => [250, 450, 590].flatMap((y) => {
      const { send, frame, camera } = setup(t, { eye: [0, height, back] }), at = [400, y], steps = [];
      send('pointerdown', 0, at);
      for (let i = 0; i < 60; i++) {
        const was = camera.position.clone();
        send('pointermove', 0, [at[0] += dx, at[1] += dy]);
        frame();
        steps.push(camera.position.distanceTo(was) / Math.hypot(dx, dy));
      }
      t.mock.restoreAll();
      return steps.slice(20);   // once it has caught up
    }));
    assert.ok(Math.min(...speeds) > 0.99 * Math.max(...speeds), `${height}, ${back}: ${Math.min(...speeds)} to ${Math.max(...speeds)}`);
  }
});

test('a drag goes as fast whatever is grabbed and wherever the point looked at is', (t) => {
  // the camera 300 m over the ground, looking in the same direction, at a point on the ground, under it and over it
  const far = [[0, 0, 400], [0, 320, 168], [0, 320, 100], [250, 250, 400], [-100, -100, 400]].map(([level, tower, y]) => {
    const { drag, camera } = setup(t, { eye: [0, 300 + level, 0], target: [0, 0, -5 * (300 + level)], level, tower, wait: 2 });
    drag(() => [[300, y]]);   // until the heights are read
    drag((s) => [[300 + 200 * s, y]]);
    t.mock.restoreAll();
    return -camera.position.x;
  });
  for (const m of far) assert.ok(m > 300 && Math.abs(m / far[0] - 1) < 0.02, `${far}`);
});

test('fingers seen at uneven times move the camera evenly', (t) => {
  const { send, frame, camera } = setup(t), steps = [];
  send('pointerdown', 0, [200, 400]);
  let was = camera.position.x;
  for (let i = 1; i <= 30; i++) {
    if (i % 3) send('pointermove', 0, [200 + 10 * (i + (i % 3 === 2 ? 0.5 : 0)), 400]);   // every third frame has none
    frame();
    steps.push(was - camera.position.x);
    was = camera.position.x;
  }
  const late = steps.slice(12), mean = late.reduce((a, b) => a + b) / late.length;
  assert.ok(Math.min(...late) > 0.5 * mean && Math.max(...late) < 1.5 * mean, `${late}`);
});

test('a drag that is let go in motion glides on a little', (t) => {
  const { drag, seen, under, settle } = setup(t);
  const point = under([300, 400]);
  drag((s) => [[300 + 200 * s, 400]], {}, { hold: false });
  settle();
  const [x] = seen(point);
  assert.ok(x > 530 && x < 700, `${x}`);
});

test('two unsteady fingers slid together turn and tilt about the point between them, and nothing else', (t) => {
  for (const [dx, dy] of [[150, 0], [0, -60], [0, 60], [-100, 100]]) for (const across of [[150, -20], [30, 160]]) {
    const { drag, camera, heading, polar, seen, under } = setup(t), h = heading(), p = polar();
    const middle = [300 + across[0] / 2, 350 + across[1] / 2], point = under(middle), d = camera.position.distanceTo(point);
    let i = 0;
    const shake = () => [1, -1.5, 0.5, 1.5, -1][i++ % 5];
    drag((s) => [[300 + dx * s + shake(), 350 + dy * s + shake()], [300 + across[0] + dx * s + shake(), 350 + across[1] + dy * s + shake()]]);
    near(seen(point), middle, 2, 'the point');   // it began on a shake
    assert.ok(Math.abs(camera.position.distanceTo(point) / d - 1) < 0.03);
    const turned = (heading() - h) / (2 * Math.PI / H), tilted = (p - polar()) / (2 * Math.PI / H);   // px
    near([turned, tilted], [dx, dy], 20, 'turned and tilted');
    t.mock.restoreAll();
  }
});

test('a pinch zooms and a twist turns about the middle of the fingers', (t) => {
  const { drag, camera, seen, under, heading } = setup(t);
  const point = under([500, 350]), d = camera.position.distanceTo(point);
  drag((s) => [[450 - 100 * s, 350], [550 + 100 * s, 350]]);
  near(seen(point), [500, 350], 0.01, 'the middle');
  const nearer = d / camera.position.distanceTo(point);
  assert.ok(nearer > 2.6 && nearer < 3.01, `${nearer}`);   // 3 times apart
  const h = heading(), a = (s) => s * Math.PI / 2;
  drag((s) => [[500 - 100 * Math.cos(a(s)), 350 - 100 * Math.sin(a(s))], [500 + 100 * Math.cos(a(s)), 350 + 100 * Math.sin(a(s))]]);
  near(seen(point), [500, 350], 0.01, 'the middle');
  // the city turns with them, clockwise: the view's heading the other way
  const turned = heading() - h;
  assert.ok(turned < -1.2 && turned > -Math.PI / 2 - 1e-6, `${turned}`);
});

test('two fingers slid up tilt towards the horizon, not past the limit', (t) => {
  const { drag, polar, heading, under, seen } = setup(t);
  const p = polar(), h = heading(), point = under([400, 400]);
  const up = (px) => (s) => [[330, 400 - px * s], [470, 400 - px * s]];
  drag(up(40));
  assert.ok(polar() > p + 0.15);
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
  const { send, seen, under, settle, frame } = setup(t), point = under([300, 300]);
  send('pointerdown', 0, [300, 300]);
  send('pointermove', 0, [400, 300]);
  send('pointercancel', 0, [400, 300]);   // and what the system takes over doesn't glide
  frame();
  settle();
  near(seen(point), [400, 300], 2, 'the point');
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

test('a wheel that turns on while the cursor moves zooms to where it is, before the pick answers too', (t) => {
  const { canvas, frame, settle, seen, under } = setup(t, { wait: 3 });
  const wheel = (clientX) => canvas.dispatchEvent(event('wheel', { clientX, clientY: 420, deltaY: -200, deltaMode: 0 }));
  wheel(200);
  for (let i = 0; i < 5; i++) frame();
  const point = under([650, 420]);
  wheel(650);
  settle();
  near(seen(point), [650, 420], 5, 'the point');
});

test('a cancelled finger stops the glide that the other one left', (t) => {
  const { send, frame, settle, camera } = setup(t);
  const at = (s, id) => [400 + (id ? 1 : -1) * (50 + 60 * s), 350];
  [0, 1].forEach((id) => send('pointerdown', id, at(0, id)));
  for (let i = 1; i <= 15; i++) { [0, 1].forEach((id) => send('pointermove', id, at(i / 15, id))); frame(); }
  send('pointerup', 0, at(1, 0));
  frame();
  const { y } = camera.position;
  send('pointercancel', 1, at(1, 1));
  settle();
  assert.ok(Math.abs(camera.position.y - y) < 1e-6);
});

test('a twist and a pinch about a still thumb turn and zoom as much, without tilting', (t) => {
  for (const pivot of [0, 0.5]) for (const start of [0, 1.2, 2.5]) {
    const { drag, heading, polar } = setup(t), h = heading(), p = polar();
    drag((s) => {
      const a = start + s * Math.PI / 9, x = Math.cos(a) * 200, y = Math.sin(a) * 200;   // 20 degrees
      return [[400 - pivot * x, 350 - pivot * y], [400 + (1 - pivot) * x, 350 + (1 - pivot) * y]];
    });
    near([(h - heading()) * 180 / Math.PI, polar()], [20, p], 0.5, 'turned and tilted');
    assert.ok(Math.abs(polar() - p) < 1e-6);
    t.mock.restoreAll();
  }
  const { drag, heading, polar, camera, under } = setup(t), h = heading(), p = polar(), point = under([400, 350]), d = camera.position.distanceTo(point);
  drag((s) => [[400, 400], [400, 300 - 100 * s]]);
  near([heading(), polar()], [h, p], 1e-6, 'heading and tilt');
  assert.ok(Math.abs(d / camera.position.distanceTo(point) - 2) < 0.05);
});

test('slow fingers tilt too, though they never move in the same frame', (t) => {
  const { send, frame, polar } = setup(t), p = polar();
  [[330, 400], [470, 400]].forEach((at, id) => send('pointerdown', id, at));
  for (let i = 1; i <= 40; i++) {
    send('pointermove', i % 2, [i % 2 ? 470 : 330, 400 - Math.ceil(i / 2)]);
    frame();
  }
  const px = (polar() - p) / (2 * Math.PI / H);
  assert.ok(px > 17 && px < 20.01, `${px}`);
});

test('the camera moves with the first movement after a frame, whenever the pick answers', (t) => {
  const { send, frame, camera } = setup(t, { wait: 8 }), { x } = camera.position;
  send('pointerdown', 0, [300, 400]);
  frame();
  send('pointermove', 0, [340, 400]);
  frame();
  assert.ok(camera.position.x < x - 10);
});

test('two fingers go from a slide to a pinch, a twist and a slide without lifting', (t) => {
  for (const wait of [0, 3]) {
    const { send, frame, camera, heading, polar } = setup(t, { wait });
    let x = 400, y = 400, r = 70, a = 0;
    const fingers = () => [[x - r * Math.cos(a), y - r * Math.sin(a)], [x + r * Math.cos(a), y + r * Math.sin(a)]];
    fingers().forEach((p, id) => send('pointerdown', id, p));
    const go = (change) => {
      const was = { h: heading(), p: polar(), y: camera.position.y };
      for (let i = 0; i < 20; i++) { change(); fingers().forEach((p, id) => send('pointermove', id, p)); frame(); }
      return { turned: heading() - was.h, tilted: polar() - was.p, higher: camera.position.y / was.y };
    };
    const up = go(() => { y -= 3; });
    assert.ok(up.tilted > 0.4 && Math.abs(up.turned) < 1e-6, `${wait} ${JSON.stringify(up)}`);
    const pinch = go(() => { r += 4; });
    assert.ok(pinch.higher < 0.6 && Math.abs(pinch.tilted) < 1e-6 && Math.abs(pinch.turned) < 1e-6, JSON.stringify(pinch));
    const twist = go(() => { a += 0.05; });
    assert.ok(twist.turned < -0.7 && Math.abs(twist.tilted) < 1e-6, JSON.stringify(twist));
    const down = go(() => { y += 3; });
    assert.ok(down.tilted < -0.35, JSON.stringify(down));
    const aside = go(() => { x -= 5; });
    assert.ok(aside.turned < -0.6, JSON.stringify(aside));
    t.mock.restoreAll();
  }
});

test('a pinch that sways a little only zooms, and one that turns as well does both', (t) => {
  for (const [angle, aside, turns] of [[0.12, 12, false], [-0.12, -12, false], [0.6, 0, true]]) {
    const { drag, camera, heading, polar } = setup(t), h = heading(), p = polar(), { y } = camera.position;
    drag((s) => {
      const r = 80 * 1.8 ** s, a = 0.7 + angle * s, m = [400 + aside * s, 350 + aside * s];
      return [[m[0] - r * Math.cos(a), m[1] - r * Math.sin(a)], [m[0] + r * Math.cos(a), m[1] + r * Math.sin(a)]];
    });
    assert.ok(camera.position.y < y / 1.65, `${y / camera.position.y}`);
    assert.ok(Math.abs(polar() - p) < 0.01);
    const turned = Math.abs(heading() - h);
    assert.ok(turns ? turned > 0.4 : turned < 0.01, `${turned}`);
    t.mock.restoreAll();
  }
});

test('a wrong guess of where the ground is neither jumps nor takes the camera into it', (t) => {
  for (const wait of [1, 3, 6]) for (const level of [300, 370, -200]) {
    const { send, frame, camera } = setup(t, { wait, level }), at = (s) => [[360 - 100 * s, 420], [440 + 100 * s, 420]];
    at(0).forEach((p, id) => send('pointerdown', id, p));
    let was = camera.position.clone(), most = 0;
    for (let i = 1; i <= 30; i++) {
      at(Math.min(1, i / 20)).forEach((p, id) => send('pointermove', id, p));
      frame();
      most = Math.max(most, camera.position.distanceTo(was) / (was.y - level));
      was = camera.position.clone();
    }
    assert.ok(camera.position.y > level, `${camera.position.y} over ${level}`);
    assert.ok(most < 0.3, `${most} of the height in a frame`);
    t.mock.restoreAll();
  }
});

test('two fingers on the same spot do no harm', (t) => {
  const { drag, camera, controls, settle, frame } = setup(t);
  drag((s) => { const r = Math.abs(s - 0.5) * 100; return [[400 - r, 350], [400 + r, 350]]; }, {}, { hold: false });
  settle();
  assert.ok([...camera.position.toArray(), ...controls.target.toArray()].every(Number.isFinite));
  let asked = 0;
  controls.addEventListener('change', () => asked++);
  frame();
  assert.equal(asked, 0);
});

test('a notch and a double click zoom as much however late the pick answers', (t) => {
  for (const wait of [0, 1, 3, 6]) for (const ms of [16, 33]) for (const level of [0, 300]) {
    const { canvas, camera, under, frame } = setup(t, { wait, level }), at = { clientX: 400, clientY: 350 }, point = under([400, 350]);
    for (const [type, more, zoom] of [['wheel', { deltaY: 200, deltaMode: 0 }, -0.5], ['wheel', { deltaY: -100, deltaMode: 0 }, 0.25], ['dblclick', {}, Math.LN2]]) {
      const d = camera.position.distanceTo(point);
      canvas.dispatchEvent(event(type, { ...at, ...more }));
      for (let i = 0; i < 100; i++) frame(ms);
      assert.ok(Math.abs(Math.log(d / camera.position.distanceTo(point)) - zoom) < 0.005, `${type} ${wait} ${ms}`);
    }
    t.mock.restoreAll();
  }
});

test('a tilt over a hill that the guess knows nothing of stays above it', (t) => {
  for (const wait of [1, 3]) for (const level of [300, 350]) {
    const { drag, camera } = setup(t, { wait, level });
    drag((s) => [[330, 400 - 200 * s], [470, 400 - 200 * s]]);
    assert.ok(camera.position.y > level, `${camera.position.y} over ${level}`);
    t.mock.restoreAll();
  }
});

test('a pinch let go before the pick answers zooms as far, not into the hill', (t) => {
  const heights = [0, 1, 3, 6].map((wait) => {
    const { drag, settle, camera } = setup(t, { wait, level: 370 });
    drag((s) => [[360 - 60 * s, 420], [440 + 60 * s, 420]], {}, { steps: 2, hold: false });
    let lowest = Infinity;
    settle(() => { lowest = Math.min(lowest, camera.position.y); });
    assert.ok(lowest > 370, `${lowest} after ${wait}`);
    t.mock.restoreAll();
    return camera.position.y;
  });
  for (const y of heights) assert.ok(Math.abs(y - heights[0]) < 2, `${heights}`);
});

test('only moving the camera counts as manual, not a touch', (t) => {
  const { controls, canvas, send } = setup(t);
  let manual = 0;
  controls.addEventListener('manual', () => manual++);
  send('pointerdown', 0, [400, 300]);
  send('pointermove', 0, [402, 301]);
  send('pointerup', 0, [402, 301]);
  assert.equal(manual, 0);
  send('pointerdown', 0, [400, 300]);
  for (let x = 401; x < 410; x++) send('pointermove', 0, [x, 300]);
  assert.ok(manual > 0);
  manual = 0;
  canvas.dispatchEvent(event('wheel', { clientX: 400, clientY: 300, deltaY: 100, deltaMode: 0 }));
  assert.equal(manual, 1);
});
