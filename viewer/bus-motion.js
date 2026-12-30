// How a bus goes round a bend, and when it blinks at a stop. Its axles keep to the line of its way, so its ends swing
// out over it; a trailer hangs on the hinge in the middle of the bellows and follows with its own axle.
import { pointAt } from './transit-motion.js';

export const MAX_BEND = 52 * Math.PI / 180;    // between two bodies (Volvo's data sheet; Hübner's joints 52 to 53.5°)
const MAX_STEER = 40 * Math.PI / 180;          // the front wheels, a guess

export class Point { set(x, y, z) { this.x = x; this.y = y; this.z = z; } }
const A = new Point(), B = new Point(), C = new Point(), D = new Point(), hinge = new Point();
const limit = (angle, most) => Math.max(-most, Math.min(most, angle));
const smooth = (x) => { const w = Math.max(0, Math.min(1, x)); return w * w * (3 - 2 * w); };
// from direction a to b seen from above, to the left positive
export const yaw = (ax, ay, bx, by) => Math.atan2(ax * by - ay * bx, ax * bx + ay * by);

// Whether a bus can follow its way: 1 where that goes straight or round a corner, down to 0 where within WINDOW m it
// turns back beside itself, from a little ahead of the bus's front to behind its back. How far on the way gets in
// WINDOW m is measured once for a path, every metre of it, so that it doesn't depend on where the bus is.
const WINDOW = 8;
const gains = new WeakMap();
function gainOf(path) {
  let gain = gains.get(path);
  if (!gain) {
    gain = new Float32Array(Math.max(2, Math.ceil(path.dist.at(-1)) + 1)).fill(-1);
    gains.set(path, gain);
  }
  return gain;
}
function sampleGain(path, gain, d) {
  let v = gain[d];
  if (v < 0) {
    pointAt(path, d, A);
    pointAt(path, d - WINDOW, B);
    v = gain[d] = Math.hypot(A.x - B.x, A.y - B.y) / WINDOW;
  }
  return v;
}
export function followable(path, front, length) {
  const gain = gainOf(path), last = gain.length - 1;
  const at = (d) => {
    const x = Math.max(0, Math.min(last, d)), i = Math.min(last - 1, Math.floor(x));
    const g0 = sampleGain(path, gain, i), g1 = sampleGain(path, gain, i + 1);
    return g0 + (g1 - g0) * (x - i);
  };
  const from = front - length - 2, to = front + 3 + WINDOW / 2;
  let least = Math.min(at(from), at(to));
  for (let d = Math.max(0, Math.ceil(from)); d <= to && d <= last; d++) least = Math.min(least, sampleGain(path, gain, d));
  return smooth((least - 0.3) / 0.25);
}

// Where the bodies of a bus (vehicle() in vehicles.js) are with its front at `front` m along `path`: for each in `out`
// its middle x, y, z, the direction fx, fy, fz it points in, whether it is seen, how far the body ahead of it and the
// one behind are turned against it, and its front wheels (rad, to the left positive).
export function busPoses(path, front, { bodies, gap, length: whole }, out) {
  const firm = followable(path, front, whole);
  let last = null;
  bodies.forEach(({ length, axles, front: at0 }, j) => {
    const p = out[j] ??= {}, half = length / 2;
    const seen = pointAt(path, front - at0, A) && pointAt(path, front - at0 - length, A);
    pointAt(path, front - axles[0], A);
    if (!last) pointAt(path, front - axles[1], B);
    // the first body lies on its two axles, another from the hinge to its axle
    const [from, to] = last ? [hinge, A] : [A, B];
    let fx = from.x - to.x, fy = from.y - to.y, fz = from.z - to.z;
    const l = Math.hypot(fx, fy, fz) || 1;
    fx /= l; fy /= l; fz /= l;
    p.ahead = p.behind = p.steer = 0;
    if (last) {
      const bend = yaw(fx, fy, last.fx, last.fy), over = bend - limit(bend, MAX_BEND);
      [fx, fy] = [fx * Math.cos(over) - fy * Math.sin(over), fx * Math.sin(over) + fy * Math.cos(over)];
      p.ahead = bend - over;
      last.behind = -p.ahead;
    } else {
      pointAt(path, front - axles[0] + 1, C);
      pointAt(path, front - axles[0] - 1, D);
      p.steer = limit(yaw(fx, fy, C.x - D.x, C.y - D.y), MAX_STEER);
    }
    const back = last ? gap / 2 + half : half - axles[0], at = last ? hinge : A;
    p.x = at.x - fx * back; p.y = at.y - fy * back; p.z = at.z - fz * back;
    p.fx = fx; p.fy = fy; p.fz = fz;
    p.seen = !!seen;
    const on = half + gap / 2;
    hinge.set(p.x - fx * on, p.y - fy * on, p.z - fz * on);
    last = p;
  });
  return loosened(path, front, bodies, firm, out);
}

// A way that turns back on the spot nothing can follow: there (`firm` less than 1) each body goes along it on its own, between its ends
export function loosened(path, front, bodies, firm, out) {
  if (firm < 1) {
    bodies.forEach(({ length, front: at }, j) => {
      const p = out[j];
      pointAt(path, front - at, A);
      pointAt(path, front - at - length, B);
      const l = Math.hypot(A.x - B.x, A.y - B.y, A.z - B.z) || 1, mix = (a, b) => b + (a - b) * firm;
      p.x = mix(p.x, (A.x + B.x) / 2); p.y = mix(p.y, (A.y + B.y) / 2); p.z = mix(p.z, (A.z + B.z) / 2);
      const fx = mix(p.fx, (A.x - B.x) / l), fy = mix(p.fy, (A.y - B.y) / l), fz = mix(p.fz, (A.z - B.z) / l), f = Math.hypot(fx, fy, fz);
      if (f > 1e-6) { p.fx = fx / f; p.fy = fy / f; p.fz = fz / f; }
      p.ahead *= firm; p.behind *= firm; p.steer *= firm;
    });
  }
  return out;
}

// The blinker of a bus at a stop by its `phase` (transit-motion.js): right as it pulls in, from 5 s before it stands
// to 1 s after, and left as it pulls out, from 4 s before it leaves to 4 s after.
export const stopBlinker = ({ stand, since, until }) => (stand ? (until < 4 ? 1 : since < 1 ? 2 : 0) : since < 4 ? 1 : until < 5 ? 2 : 0);
