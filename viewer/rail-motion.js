// How a tram or train goes round a bend: a car stands on the track where its bogies are, so its middle cuts the corner and
// its ends swing out. A tram's module without a bogie hangs between the joints of the two beside it.
import { followable, loosened, Point, yaw } from './bus-motion.js';
import { pointAt } from './transit-motion.js';

const A = new Point(), B = new Point();

// Where the bodies of a vehicle (vehicle() in vehicles.js) are with its front at `front` m along `path`, as busPoses
// (bus-motion.js) has it: for each in `out` its middle x, y, z, the direction fx, fy, fz it points in, whether it is
// seen, and how far the bodies ahead of it and behind are turned against it (rad, to the left positive).
export function railPoses(path, front, { bodies, gap, length: whole }, out) {
  const between = (p, ahead) => {
    let fx = A.x - B.x, fy = A.y - B.y, fz = A.z - B.z;
    const l = Math.hypot(fx, fy, fz) || 1;
    fx /= l; fy /= l; fz /= l;
    // the point `ahead` m in front of the body's middle is at A
    p.x = A.x - fx * ahead; p.y = A.y - fy * ahead; p.z = A.z - fz * ahead;
    p.fx = fx; p.fy = fy; p.fz = fz;
  };
  bodies.forEach(({ length, pivots, front: at }, j) => {
    const p = out[j] ??= {}, half = length / 2;
    p.seen = !!(pointAt(path, front - at, A) && pointAt(path, front - at - length, A));
    p.ahead = p.behind = p.steer = 0;
    if (!pivots.length) return;
    pointAt(path, front - at - half + pivots[0], A);
    pointAt(path, front - at - half + pivots[1], B);
    between(p, pivots[0]);
  });
  bodies.forEach(({ pivots }, j) => {
    if (pivots.length) return;
    const a = out[j - 1], b = out[j + 1];
    const back = bodies[j - 1].length / 2 + gap / 2, on = bodies[j + 1].length / 2 + gap / 2;
    A.set(a.x - a.fx * back, a.y - a.fy * back, a.z - a.fz * back);
    B.set(b.x + b.fx * on, b.y + b.fy * on, b.z + b.fz * on);
    // in the middle of the two joints, which on a bend are a little nearer to each other than it is long
    between(out[j], Math.hypot(A.x - B.x, A.y - B.y, A.z - B.z) / 2);
  });
  for (let j = 0; j + 1 < bodies.length; j++) {
    const p = out[j], q = out[j + 1];
    if (bodies[j].unit !== bodies[j + 1].unit) continue;     // two units are only coupled
    p.behind = yaw(p.fx, p.fy, q.fx, q.fy);
    q.ahead = -p.behind;
  }
  // where a train changes its direction on its way, in a station, it can't lie on both
  return loosened(path, front, bodies, followable(path, front, whole), out);
}
