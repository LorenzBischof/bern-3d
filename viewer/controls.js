// The controls of the map (README.md lists the gestures). Every gesture works on the point of the city
// under the fingers or the cursor when it began, its anchor: zooming, turning and tilting leave it where
// it is on the screen. A drag moves the city at one speed in all directions, as three.js's MapControls
// does: what is in the middle of the view keeps up with the finger sideways, but for a view close to the
// horizon. Carried along exactly, the city would go the faster the nearer the finger is to the horizon.
// Two fingers do it all at once, as in CesiumJS: their distance zooms, their angle turns, and moving
// them together turns and tilts as the right mouse button does. Nothing has to be recognized first, nor
// a finger lifted to go from one to the other. What they do little of beside the rest fades out, as no
// hand only pinches, and one finger that turns or pinches about the other doesn't slide.
// three.js's MapControls takes each finger's events on their own, between which the distance of two
// fingers moved together goes up and down: that shook the zoom. Here the fingers are read once a frame.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const REST = 10;                    // px that one of two fingers may be ahead of the other and still be moved together with it
const RECENT = 0.08;                // s that what two fingers do is compared over
const FADE = [0.15, 0.4];           // the shares of it below which a part is left out, and above which it is all taken
const TREMBLE = 1;                  // px that count as none of it
const LEFT_FROM = 10;               // px the finger left of two moves before it drags: they never lift at once
const FOLLOW = 0.03;                // s in which the camera makes up for 1/e of what it is behind the fingers, for smoothness
const UNSURE = 4;                   // px of two fingers followed in a frame while their anchor is a guess, and in the first one
const GLIDE = 0.2;                  // s in which the glide after a gesture slows down to 1/e
const GLIDE_OF = 100;               // ms at a gesture's end whose speed its glide goes on with
const WHEEL_EASE = 0.06;            // s in which 1/e of the wheel's zoom is left to do
const MOVED = 4;                    // px a finger goes before it moves the camera for sure, and doesn't only touch it
const GRAZING = 0.2;                // the sine of the angle the view looks down at below which a drag gets no faster

// `pick(ndc, found)` calls found with the point of the scene drawn at ndc (pick.js), or null, at once or
// some frames later; it reads the next frame drawn, and a guess stands in until then. The camera moves in update(), called before each frame;
// 'change' says that one is needed, and 'manual' that the user has begun to move the camera.
export function createControls(camera, canvas, pick) {
  // For the camera's limits, the point looked at and what moves it from a script. Its own handlers
  // stay unconnected: it gets no element.
  const controls = new OrbitControls(camera);
  controls.minPolarAngle = 0.01;   // straight down a direction is lost
  controls.maxPolarAngle = Math.PI * 0.48;
  controls.minDistance = 20;
  controls.maxDistance = 30000;
  controls.enableDamping = true;

  let last = 0;          // ms, the frame before
  const changed = () => {
    const now = performance.now();
    if (now - last > 100) last = now - 16;   // nothing was drawn for a while: not all at once now
    controls.dispatchEvent({ type: 'change' });
  };
  const raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2();
  const ndcAt = ({ x, y }) => ndc.set(2 * x / canvas.clientWidth - 1, 1 - 2 * y / canvas.clientHeight);
  function rayAt(at) {
    raycaster.setFromCamera(ndcAt(at), camera);
    return raycaster.ray.direction;
  }
  // `at`'s point on the level of the last one found, or as far as what is looked at
  let level = null, foundAt = -Infinity;
  function guess(at) {
    const down = -rayAt(at).y, height = camera.position.y - (level ?? controls.target.y);
    const far = height > 0 && down * controls.maxDistance > height ? height / down : camera.position.distanceTo(controls.target);
    return raycaster.ray.at(far, new THREE.Vector3());
  }
  // The height of what is in the middle of the view, for a drag's speed: the last one's until it is read.
  // Not that of the point looked at, which tilting and zooming take off the ground.
  let middle = null;
  const findMiddle = () => pick(new THREE.Vector2(), (point) => { middle = point ? point.y : null; });
  // Give `holder` (a drag or the wheel) an anchor for `at`: the guess now, and the point drawn there
  // once it is read. What was done about the guess stays, as putting it right would be a jump.
  function findAnchor(holder, at) {
    const guessed = holder.anchor = holder.guessed = guess(at);
    holder.fresh = performance.now() - foundAt < 1000;
    pick(ndcAt(at), (point) => {
      if (point) [level, foundAt] = [point.y, performance.now()];
      if (holder.anchor !== guessed) return;   // it has another by now
      holder.anchor = point ?? controls.target.clone();   // in the sky, what is looked at
    });
    changed();
  }
  // How much of `some` may be done in a frame about an anchor that is still a guess: the city may be
  // nearer. None, unless something was found just before, as by the first of two fingers.
  const allowed = ({ anchor, guessed, fresh }, some) => (anchor !== guessed ? Infinity : fresh ? some : 0);

  const UP = new THREE.Vector3(0, 1, 0);
  const forward = new THREE.Vector3(), right = new THREE.Vector3(), ahead = new THREE.Vector3(), offset = new THREE.Vector3();
  const tilt = new THREE.Quaternion(), turn = new THREE.Quaternion();
  const axes = () => {
    camera.updateMatrixWorld();
    camera.getWorldDirection(forward);
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    ahead.crossVectors(UP, right);
  };

  // Move the camera: `zoom` (the logarithm of how much nearer), `yaw` and `pitch` (rad, up to the
  // horizon) about the anchor, then along the ground by x and y (px)
  function move(anchor, { x = 0, y = 0, zoom = 0, yaw = 0, pitch = 0 }) {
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
      // how far away the middle of the view is, which a drag doesn't change
      const away = Math.max(minDistance, (camera.position.y - (middle ?? controls.target.y)) / Math.max(-forward.y, GRAZING));
      const px = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / canvas.clientHeight * away;
      camera.position.addScaledVector(right, -x * px).addScaledVector(ahead, y * px);
    }
    // as far ahead as before but for the zoom: the rain is scaled by it, and would jump
    controls.target.copy(camera.position).addScaledVector(forward, clamp(far, minDistance, maxDistance));
  }

  const pointers = new Map();   // by id, the canvas's px of the mouse or each finger that is down
  // the drag going on: { anchor, turning: with the mouse, was: the fingers as last followed, a little
  // behind them, trail: as they were in the last GLIDE_OF, rest: px of each of two that the other hasn't moved yet,
  // recent: px of what two did lately, stride: px followed in the last frame }
  let drag = null;
  let left = null;       // where the finger left of two is, until it drags
  let glide = null;      // what goes on after a drag: { drag, and move()'s changes a second, rate }
  let wheel = null;      // { anchor, at, zoom: still to do }

  // where the fingers are, their middle, and how far apart and at which angle two are
  function read([a, b = a] = pointers.values()) {
    return { time: performance.now(), a, b, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
      apart: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), angle: Math.atan2(b.y - a.y, b.x - a.x) };
  }
  const nothing = () => ({ a: { x: 0, y: 0 }, b: { x: 0, y: 0 } });
  function begin(turning) {
    const start = read();
    drag = { turning, was: start, trail: [start], rest: pointers.size === 2 && nothing(), recent: [0, 0, 0, 0], stride: 0 };
    left = null;
    findMiddle();
    findAnchor(drag, start);
  }
  const angleTo = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

  // What the fingers did between two readings, as move() takes it. For two `rest` and `recent` are
  // brought up to date.
  function between({ turning, rest, recent }, a, b) {
    const TURN = 2 * Math.PI / canvas.clientHeight;   // rad a px, OrbitControls'
    if (!rest) {
      const x = b.x - a.x, y = b.y - a.y;
      return turning ? { yaw: -x * TURN, pitch: -y * TURN } : { x, y };
    }
    // Only what both have moved, not their middle's way: that moves too when one finger turns or
    // pinches about the other.
    const both = (axis) => {
      const p = rest.a[axis] + b.a[axis] - a.a[axis], q = rest.b[axis] + b.b[axis] - a.b[axis];
      const way = p * q > 0 ? Math.sign(p) * Math.min(Math.abs(p), Math.abs(q)) : 0;
      rest.a[axis] = THREE.MathUtils.clamp(p - way, -REST, REST);
      rest.b[axis] = THREE.MathUtils.clamp(q - way, -REST, REST);
      return way;
    };
    const zoom = Math.log(b.apart / a.apart), twist = angleTo(a.angle, b.angle), x = both('x'), y = both('y');
    const keep = Math.exp((a.time - b.time) / 1000 / RECENT);
    [zoom * b.apart / 2, twist * b.apart / 2, x, y].forEach((px, i) => { recent[i] = recent[i] * keep + px; });
    const all = recent.reduce((sum, px) => sum + Math.abs(px), TREMBLE);
    const [ofZoom, ofTwist, ofX, ofY] = recent.map((px) => THREE.MathUtils.smoothstep(Math.abs(px) / all, ...FADE));
    return { zoom: zoom * ofZoom, yaw: twist * ofTwist - x * ofX * TURN, pitch: -y * ofY * TURN };
  }
  function follow(dt) {
    const now = read(), { was } = drag;
    const behind = Math.max(Math.hypot(now.a.x - was.a.x, now.a.y - was.a.y), Math.hypot(now.b.x - was.b.x, now.b.y - was.b.y));
    let share = 1 - Math.exp(-dt / FOLLOW);
    if (drag.rest || drag.turning) {   // getting faster gradually too, as after waiting for the anchor
      drag.stride = Math.min(behind * share, drag.stride * 1.4 + UNSURE, allowed(drag, UNSURE));
      share = behind && drag.stride / behind;
    }
    const nearer = (p, q) => ({ x: p.x + (q.x - p.x) * share, y: p.y + (q.y - p.y) * share });
    const next = behind < 0.1 ? now : read([nearer(was.a, now.a), nearer(was.b, now.b)]);
    move(drag.anchor, between(drag, was, next));
    drag.was = next;
    if (next !== now) changed();
  }

  const { update } = controls;
  controls.update = function (...args) {
    const now = performance.now(), dt = Math.min(now - last, 100) / 1000;
    last = now;
    if (drag) follow(dt);
    else if (glide && (glide.drag.rest || glide.drag.turning) && allowed(glide.drag, 0) === 0) changed();   // wait for the anchor
    else if (glide) {
      const { rate } = glide, share = GLIDE * (1 - Math.exp(-dt / GLIDE)), change = {};
      for (const key in rate) {
        change[key] = rate[key] * share;
        rate[key] *= Math.exp(-dt / GLIDE);
      }
      move(glide.drag.anchor, change);
      // until it is less than some px a second
      const { x = 0, y = 0, zoom = 0, yaw = 0, pitch = 0 } = rate;
      if (Math.hypot(x, y) < 2 && Math.abs(zoom) + Math.abs(yaw) + Math.abs(pitch) < 0.003) glide = null;
      changed();
    }
    if (wheel) {
      const rest = Math.abs(wheel.zoom) < 0.001, eased = wheel.zoom * (rest ? 1 : 1 - Math.exp(-dt / WHEEL_EASE));
      const most = allowed(wheel, 0.03), zoom = THREE.MathUtils.clamp(eased, -most, most);
      move(wheel.anchor, { zoom });
      wheel.zoom -= zoom;
      if (rest) wheel = null;
      changed();
    }
    return update.apply(controls, args);
  };

  // No glide or zoom goes on, for what moves the camera from a script.
  controls.rest = () => { glide = wheel = null; };

  const place = (e) => {
    const { left, top } = canvas.getBoundingClientRect();
    return { x: e.clientX - left, y: e.clientY - top };
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (pointers.size === 2) return;   // a third finger
    canvas.setPointerCapture(e.pointerId);
    const at = place(e);
    pointers.set(e.pointerId, { ...at, from: at });
    glide = wheel = null;
    begin(e.pointerType !== 'touch' && (e.button > 0 || e.ctrlKey || e.shiftKey || e.metaKey));
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    const at = place(e), { from } = pointers.get(e.pointerId);
    pointers.set(e.pointerId, { ...at, from });
    if (Math.hypot(at.x - from.x, at.y - from.y) > MOVED) controls.dispatchEvent({ type: 'manual' });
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
    if (!drag) {
      if (glide && e.type === 'pointercancel') glide.rate = {};
      return;
    }
    const then = drag.trail.find(({ time }) => time > end.time - GLIDE_OF);
    const rate = then && e.type === 'pointerup' ? between({ ...drag, rest: drag.rest && nothing(), recent: [...drag.recent] }, then, end) : {};
    for (const key in rate) rate[key] *= 1000 / GLIDE_OF;
    // and what the camera is still behind the fingers
    const behind = between(drag, drag.was, end);
    for (const key in behind) rate[key] = (rate[key] ?? 0) + behind[key] / GLIDE;
    glide = { drag, rate };
    drag = null;
    changed();
  };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  function zoomAt(e, zoom) {
    const at = place(e);
    controls.dispatchEvent({ type: 'manual' });
    glide = null;
    const current = wheel ??= { zoom: 0 };
    current.zoom += zoom;
    // the anchor stays for as long as the wheel turns in one place
    if (!current.at || Math.hypot(at.x - current.at.x, at.y - current.at.y) > 3) {
      current.at = at;
      findAnchor(current, at);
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
