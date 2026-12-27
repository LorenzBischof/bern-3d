// The controls, as in Google Maps, Apple Maps and MapLibre (README.md lists the gestures). Every
// gesture works on the point of the city under the fingers or the cursor when it began, its anchor:
// dragging carries it along, and zooming, turning and tilting leave it where it is on the screen.
// three.js's MapControls takes each finger's events on their own, between which the distance of two
// fingers moved together goes up and down: that shook the zoom. Here the fingers are read once a frame.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// MapLibre's thresholds, below which two fingers don't zoom or turn: they are never quite steady
const ZOOM_FROM = 0.1 * Math.LN2;   // of the logarithm of their distance
const TWIST_FROM = 25;              // px along the circle they are on
const TILT_FROM = 6;                // px both have moved before it is clear whether they tilt
const LEFT_FROM = 10;               // px the finger left of two moves before it drags: they never lift at once
const GLIDE = 0.2;                  // s in which the glide after a gesture slows down to 1/e
const GLIDE_OF = 100;               // ms at a gesture's end whose speed its glide goes on with
const WHEEL_EASE = 0.06;            // s in which 1/e of the wheel's zoom is left to do
const GRAZING = 0.2;                // the sine of a ray's angle to the ground below which a drag no longer keeps up with it

// `pick(ndc, found)` calls found with the point of the scene drawn at ndc (pick.js), or null, at once or
// some frames later; until then the camera waits. It moves in update(), called before each frame;
// 'change' says that one is needed.
export function createControls(camera, canvas, pick) {
  // For the camera's limits, the point looked at and what moves it from a script. Its own handlers
  // stay unconnected: it gets no element.
  const controls = new OrbitControls(camera);
  controls.minPolarAngle = 0.01;   // straight down a direction is lost
  controls.maxPolarAngle = Math.PI * 0.48;
  controls.minDistance = 20;
  controls.maxDistance = 30000;
  controls.enableDamping = true;

  const changed = () => controls.dispatchEvent({ type: 'change' });
  const raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2();
  const ndcAt = ({ x, y }) => ndc.set(2 * x / canvas.clientWidth - 1, 1 - 2 * y / canvas.clientHeight);
  function rayAt(at) {
    raycaster.setFromCamera(ndcAt(at), camera);
    return raycaster.ray.direction;
  }
  function findAnchor(at, found) {
    pick(ndcAt(at), (point) => {
      found(point ?? controls.target.clone());   // in the sky, the point looked at
      changed();
    });
    changed();
  }

  const UP = new THREE.Vector3(0, 1, 0);
  const forward = new THREE.Vector3(), right = new THREE.Vector3(), ahead = new THREE.Vector3(), offset = new THREE.Vector3();
  const from = new THREE.Vector3(), to = new THREE.Vector3(), tilt = new THREE.Quaternion(), turn = new THREE.Quaternion();
  const axes = () => {
    camera.updateMatrixWorld();
    camera.getWorldDirection(forward);
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    ahead.crossVectors(UP, right);
  };

  // Move the camera: `zoom` (the logarithm of how much nearer), `yaw` and `pitch` (rad, up to the
  // horizon) about the anchor, then along the ground from `at` by x and y (px)
  function move(anchor, at, { x = 0, y = 0, zoom = 0, yaw = 0, pitch = 0 }) {
    const { minDistance, maxDistance, minPolarAngle, maxPolarAngle } = controls, { clamp } = THREE.MathUtils;
    let far = camera.position.distanceTo(controls.target);
    axes();
    offset.subVectors(camera.position, anchor);
    if (zoom) {
      const d = offset.length(), { y: height } = offset;
      offset.multiplyScalar(zoom > 0 ? Math.min(1, Math.max(Math.exp(-zoom), minDistance / d)) : Math.max(1, Math.min(Math.exp(-zoom), maxDistance / d)));
      far *= offset.length() / d;
      if (zoom < 0) offset.y = Math.max(offset.y, height);   // away from something higher up, not into the ground
    }
    if (yaw || pitch) {
      // neither the view nor the way up from the anchor to the camera past the limit, which would
      // take the camera into the ground
      const polar = Math.acos(clamp(-forward.y, -1, 1)), round = Math.atan2(-offset.dot(ahead), offset.y);
      const most = Math.max(0, maxPolarAngle - Math.max(polar, round));
      tilt.setFromAxisAngle(right, clamp(pitch, Math.min(0, minPolarAngle - polar), most));
      turn.setFromAxisAngle(UP, yaw).multiply(tilt);
      offset.applyQuaternion(turn);
      camera.quaternion.premultiply(turn);
    }
    camera.position.addVectors(anchor, offset);
    axes();
    if (x || y) {
      from.copy(rayAt(at));
      to.copy(rayAt({ x: at.x + x, y: at.y + y }));
      const slope = -Math.max(from.y, to.y);
      if (slope > GRAZING && offset.y > 0) {   // from the one ray's point on the level of the anchor to the other's
        camera.position.addScaledVector(from, offset.y / -from.y).addScaledVector(to, offset.y / to.y);
      } else {   // towards the horizon a pixel is kilometres long there: no longer than at GRAZING, or than it is wide
        const px = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / canvas.clientHeight, wide = offset.length();
        camera.position.addScaledVector(right, -x * wide * px).addScaledVector(ahead, y * px * Math.max(wide, offset.y / GRAZING ** 2));
      }
    }
    // as far ahead as before but for the zoom: the rain is scaled by it, and would jump
    controls.target.copy(camera.position).addScaledVector(forward, clamp(far, minDistance, maxDistance));
  }

  const pointers = new Map();   // by id, the canvas's px of the mouse or each finger that is down
  // the drag going on: { anchor, turning, start: the fingers as they began, was: as last followed,
  // trail: as they were in the last GLIDE_OF, two, and tilting, zooming, twisting: what two do }
  let drag = null;
  let left = null;       // where the finger left of two is, until it drags
  let glide = null;      // what goes on after a drag: { drag, end: the fingers when lifted, at, and move()'s changes a second, rate }
  let wheel = null;      // { anchor, at, zoom: still to do, asking: for another anchor }
  let last = 0;          // ms, the frame before

  // where the fingers are, their middle, and how far apart and at which angle two are
  function read() {
    const [a, b = a] = pointers.values();
    return { time: performance.now(), a, b, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
      apart: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x) };
  }
  function begin(turning) {
    const start = read(), begun = { anchor: null, turning, start, was: start, trail: [start], two: pointers.size === 2, least: start.apart };
    drag = begun;
    left = null;
    findAnchor(start, (point) => { begun.anchor = point; });
  }
  const angleTo = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

  // Find out what two fingers do; false until it is clear
  function recognize(drag, now) {
    const { start } = drag;
    if (drag.tilting === undefined) {
      const by = (p, q) => ({ x: q.x - p.x, y: q.y - p.y }), upright = (p) => Math.abs(p.y) > Math.abs(p.x);
      const a = by(start.a, now.a), b = by(start.b, now.b);
      const [less, more] = [Math.hypot(a.x, a.y), Math.hypot(b.x, b.y)].sort((p, q) => p - q);
      if (less < TILT_FROM && more < 2 * TILT_FROM) return false;
      drag.tilting = less >= TILT_FROM / 2 && !upright(by(start.a, start.b)) && upright(a) && upright(b) && a.y * b.y > 0;
    }
    drag.least = Math.min(drag.least, now.apart);
    drag.zooming ||= Math.abs(Math.log(now.apart / start.apart)) > ZOOM_FROM;
    drag.twisting ||= Math.abs(angleTo(start.angle, now.angle)) * drag.least / 2 > TWIST_FROM;
    return true;
  }
  // What the fingers did between two readings, as move() takes it
  function between({ turning, two, tilting, zooming, twisting }, a, b) {
    const x = b.x - a.x, y = b.y - a.y, TURN = 2 * Math.PI / canvas.clientHeight;   // rad a px, OrbitControls'
    if (tilting) return { pitch: -y * TURN };
    if (turning) return { yaw: -x * TURN, pitch: -y * TURN };
    return { x, y, zoom: two && zooming ? Math.log(b.apart / a.apart) : 0, yaw: two && twisting ? angleTo(a.angle, b.angle) : 0 };
  }
  function follow(drag, now) {
    if (drag.two && !recognize(drag, now)) return;
    move(drag.anchor, drag.was, between(drag, drag.was, now));
    drag.was = now;
  }

  const { update } = controls;
  controls.update = function (...args) {
    const now = performance.now(), dt = Math.min(now - last, 100) / 1000;
    last = now;
    if (drag?.anchor) follow(drag, read());
    else if (glide?.drag.anchor) {
      const { drag: { anchor }, at, rate } = glide, share = GLIDE * (1 - Math.exp(-dt / GLIDE)), change = {};
      if (glide.end) {   // how far the fingers got after the last frame, or before there was an anchor
        follow(glide.drag, glide.end);
        glide.end = null;
      }
      for (const key in rate) {
        change[key] = rate[key] * share;
        rate[key] *= Math.exp(-dt / GLIDE);
      }
      move(anchor, at, change);
      at.x += change.x ?? 0;
      at.y += change.y ?? 0;
      // until it is less than some px a second
      const { x = 0, y = 0, zoom = 0, yaw = 0, pitch = 0 } = rate;
      if (Math.hypot(x, y) < 5 && Math.abs(zoom) + Math.abs(yaw) + Math.abs(pitch) < 0.01) glide = null;
      changed();
    }
    if (wheel?.anchor) {
      const rest = Math.abs(wheel.zoom) < 0.001, zoom = wheel.zoom * (rest ? 1 : 1 - Math.exp(-dt / WHEEL_EASE));
      move(wheel.anchor, wheel.at, { zoom });
      wheel.zoom -= zoom;
      if (rest) wheel = null;
      changed();
    }
    return update.apply(controls, args);
  };

  const place = (e) => {
    const { left, top } = canvas.getBoundingClientRect();
    return { x: e.clientX - left, y: e.clientY - top };
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (pointers.size === 2) return;   // a third finger
    canvas.setPointerCapture(e.pointerId);
    if (drag?.anchor) follow(drag, read());
    pointers.set(e.pointerId, place(e));
    glide = wheel = null;
    begin(e.pointerType !== 'touch' && (e.button > 0 || e.ctrlKey || e.shiftKey || e.metaKey));
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    const at = place(e);
    pointers.set(e.pointerId, at);
    if (left && Math.hypot(at.x - left.x, at.y - left.y) > LEFT_FROM) {
      glide = null;
      begin(false);
    }
    if (!drag) return;
    const now = read();
    drag.trail = [...drag.trail.filter(({ time }) => time > now.time - GLIDE_OF), now];
    changed();
  });
  const lift = (e) => {
    if (!pointers.has(e.pointerId)) return;
    const end = read();
    pointers.delete(e.pointerId);
    left = pointers.size ? [...pointers.values()][0] : null;
    if (!drag) return;
    if (drag.two) recognize(drag, end);
    const then = drag.trail.find(({ time }) => time > end.time - GLIDE_OF);
    const rate = then && e.type === 'pointerup' && (!drag.two || drag.tilting !== undefined) ? between(drag, then, end) : {};
    for (const key in rate) rate[key] *= 1000 / GLIDE_OF;
    glide = { drag, end, at: { x: end.x, y: end.y }, rate };
    drag = null;
    changed();
  };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  function zoomAt(e, zoom) {
    const at = place(e);
    glide = null;
    if (!wheel) last = performance.now();   // nothing may have been drawn for long
    const current = wheel ??= { zoom: 0 };
    current.zoom += zoom;
    // the anchor stays for as long as the wheel turns in one place, and until there is another
    if (!current.asking && (!current.at || Math.hypot(at.x - current.at.x, at.y - current.at.y) > 3)) {
      current.asking = true;
      findAnchor(at, (anchor) => Object.assign(current, { anchor, at, asking: false }));
    }
    changed();
  }
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();   // a touchpad's pinch, a wheel with Ctrl to the browser, would zoom the page
    const by = e.deltaY * [1, 40, 800][e.deltaMode];   // px, lines or pages
    // a pinch comes in small steps; a mouse's notch is some 100 px
    zoomAt(e, -THREE.MathUtils.clamp(by / (e.ctrlKey ? 100 : 400), -0.5, 0.5));
  }, { passive: false });
  canvas.addEventListener('dblclick', (e) => zoomAt(e, Math.LN2));

  return controls;
}
