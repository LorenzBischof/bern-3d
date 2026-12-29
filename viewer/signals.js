// The traffic signals (source/signals.py makes signals.bin and says its format): masts, arms over the
// street, heads and request boxes, to the sizes of the city of Bern's manual for them (Handbuch
// Lichtsignalanlagen V 2.1: "HB"). Each kind of part is one shape, instanced for each CHUNK of the city,
// culled by the camera, and left out beyond FAR, where a head is less than a pixel wide.
//
// The lights change with the time (`setTime`) in the order the manual has (HB 23.5): red, red and yellow,
// green, yellow for vehicles; red, green, yellow for people on foot. How long, and when, isn't known for
// any junction: each has the same two phases (CYCLE), begun at a time of its own. The street a head is for
// is green in one and the street across it in the other, with those who walk across the first.
import * as THREE from 'three';
import { warmMaterials, loadBinary, fileCount } from './layer.js';

const KINDS = ['mast', 'arm', 'car', 'over', 'foot', 'bike', 'tram', 'box'];   // as in source/signals.py
const COLUMNS = 8;
const CHUNK = 500;   // m
const FAR = 700;     // m from the camera to a chunk's signals
// Smaller parts drop out once sub-pixel rather than staying out to FAR with the bright car/overhead heads
const FAR_BY = { box: 160, bike: 350, foot: 350, mast: 500, arm: 500, tram: 500, car: FAR, over: FAR };
// seconds: a street's green, then its yellow, and half the cycle later the other street's; what is left
// between them is for the junction to clear. On foot green begins WALK_FROM later, and yellow is longer.
export const CYCLE = 64;
const GO = 26, SLOW = 3, WALK_FROM = 1, WALK = 13, WALK_SLOW = 6;
const DAY = 0.3, NIGHT = 0.35;   // how bright a lens is: brighter, the tone mapping makes the red pink
// what a corner is part of, 0 the housing: the lights (RED, YELLOW, GREEN) that light it, one or more of them.
// Of a tram's five points the middle is always lit, the upright bar to go and the level one to stop.
const RED = 1, YELLOW = 2, GREEN = 4;
const LENS = { red: RED, yellow: YELLOW, green: GREEN, upright: GREEN, level: RED | YELLOW, dot: RED | YELLOW | GREEN };
const COLOURS = {
  steel: '#8f9695',    // RAL 7042 (HB 11.6)
  black: '#17191a', white: '#e4e6e4', box: '#e8b800', button: '#b3201a',
  red: '#ff0800', yellow: '#ff9500', green: '#00e57a', dot: '#ffffff',
};

// Seconds from when a street's cycle begins to when a head's does: the street across has the other half, and
// those who walk across a street have that one's.
const shift = (foot, second) => (second !== foot ? CYCLE / 2 : 0);

/** Which lenses are lit `t` seconds into a junction's cycle, on the street that begins it or the `second`. */
export function lights(t, { foot = false, second = false } = {}) {
  const s = (t - shift(foot, second) + CYCLE) % CYCLE;
  const [from, to, slow] = foot ? [WALK_FROM, WALK_FROM + WALK, WALK_SLOW] : [0, GO, SLOW];
  const green = s >= from && s < to, yellow = s >= to && s < to + slow;
  return { green, red: !green && !yellow, yellow: yellow || (!foot && s === CYCLE - 1) };
}

// lights() for the shader: the lights at each second, for vehicles and then on foot
const LIT = [false, true].flatMap((foot) => Array.from({ length: CYCLE }, (_, t) => {
  const { red, yellow, green } = lights(t, { foot, second: foot });
  return (red ? RED : 0) | (yellow ? YELLOW : 0) | (green ? GREEN : 0);
}));

// A shape put together from flat pieces, x towards those it is for, z up.
class Shape {
  position = [];
  colour = [];
  lens = [];

  triangles(points, colour, lens = 0) {
    const c = new THREE.Color(COLOURS[colour]);
    for (const p of points) {
      this.position.push(...p);
      this.colour.push(c.r, c.g, c.b, 1);   // with an alpha, as warmMaterials has it
      this.lens.push(lens);
    }
    return this;
  }

  add(geometry, colour) {
    const p = geometry.toNonIndexed().attributes.position;
    return this.triangles(Array.from({ length: p.count }, (_, i) => [p.getX(i), p.getY(i), p.getZ(i)]), colour);
  }

  /** A box, `up` to its middle. */
  box(x, y, z, colour, up = 0) {
    return this.add(new THREE.BoxGeometry(x, y, z).translate(0, 0, up), colour);
  }

  /** A flat outline [[y, z], ...] (convex) at x. */
  plate(outline, x, colour, lens) {
    const points = [];
    for (let k = 1; k + 1 < outline.length; k++) for (const j of [0, k, k + 1]) points.push([x, ...outline[j]]);
    return this.triangles(points, colour, lens);
  }

  disc(r, x, z, colour, lens, y = 0, sides = 14) {
    return this.plate(Array.from({ length: sides }, (_, k) => {
      const a = k / sides * 2 * Math.PI;
      return [y + r * Math.cos(a), z + r * Math.sin(a)];
    }), x, colour, lens);
  }

  /** The hood over a lens, open below. */
  hood(r, x, z, out) {
    const steps = 7, at = (k) => (-0.1 + 1.2 * k / steps) * Math.PI;
    for (let k = 0; k < steps; k++) {
      const [a, b] = [at(k), at(k + 1)].map((v) => [r * Math.cos(v), z + r * Math.sin(v)]);
      // shorter towards its ends
      const [la, lb] = [k, k + 1].map((j) => x + out * (0.45 + 0.55 * Math.sin(Math.PI * j / steps)));
      this.triangles([[x, ...a], [la, ...a], [lb, ...b], [x, ...a], [lb, ...b], [x, ...b]], 'black');
    }
    return this;
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('color', new THREE.Uint8BufferAttribute(this.colour.map((v) => Math.round(v * 255)), 4, true));
    g.setAttribute('lens', new THREE.Uint8BufferAttribute(this.lens, 1));
    return g;
  }
}

// One who stands or walks, in a field of 200 mm: convex pieces [[y, z], ...] from the lens's middle.
const limb = (y0, z0, y1, z1, w) => {
  const l = Math.hypot(y1 - y0, z1 - z0), y = -(z1 - z0) / l * w / 2, z = (y1 - y0) / l * w / 2;
  return [[y0 - y, z0 - z], [y1 - y, z1 - z], [y1 + y, z1 + z], [y0 + y, z0 + z]];
};
const STANDS = [limb(-0.014, -0.082, -0.014, 0, 0.022), limb(0.014, -0.082, 0.014, 0, 0.022), limb(0, -0.01, 0, 0.046, 0.05),
  limb(-0.033, -0.01, -0.03, 0.044, 0.013), limb(0.033, -0.01, 0.03, 0.044, 0.013)];
const WALKS = [limb(-0.04, -0.08, 0.002, 0, 0.022), limb(0.038, -0.08, 0.002, 0, 0.022), limb(0.002, -0.01, 0, 0.046, 0.042),
  limb(-0.044, 0, -0.004, 0.042, 0.014), limb(0.044, 0.002, 0.004, 0.042, 0.014)];

/** A housing of fields `field` m high from z up, with lenses of radius r, red at the top. */
function fields(shape, field, r, z, { person = false } = {}) {
  const depth = field * 0.5, front = depth / 2 + 0.003;
  shape.box(depth, field - 0.004, 3 * field, 'black', z + 1.5 * field);
  ['green', 'yellow', 'red'].forEach((colour, k) => {
    const up = z + (k + 0.5) * field;
    if (person) {
      for (const piece of colour === 'green' ? WALKS : STANDS) shape.plate(piece.map(([y, v]) => [y, v + up]), front, colour, LENS[colour]);
      shape.disc(0.015, front, up + 0.066, colour, LENS[colour], 0, 8);
    } else shape.disc(r, front, up, colour, LENS[colour]);
    shape.hood(r * 1.12, depth / 2, up, field * 0.62);
  });
  return shape;
}

const rounded = (w, h, r, z) => [[1, 1], [-1, 1], [-1, -1], [1, -1]].flatMap(([sy, sz], q) => [0, 1, 2].map((k) => {
  const a = (q + k / 2) * Math.PI / 2;
  return [sy * (w / 2 - r) + r * Math.cos(a), z + h / 2 + sz * (h / 2 - r) + r * Math.sin(a)];
}));

function shapes() {
  const round = (r, sides) => new THREE.CylinderGeometry(r, r, 1, sides);
  const over = new Shape();
  // the backing board, black with a white rim, and its steel back (HB annex J 1.11)
  over.plate(rounded(0.6, 1.4, 0.07, 0), -0.02, 'white').plate(rounded(0.5, 1.3, 0.05, 0.05), -0.016, 'black')
    .plate(rounded(0.6, 1.4, 0.07, 0), -0.024, 'steel');
  const tram = new Shape().box(0.13, 0.262, 0.266, 'black', 0.133);
  for (const [y, z, lens] of [[0, 0, LENS.dot], [0, 0.066, LENS.upright], [0, -0.066, LENS.upright], [0.066, 0, LENS.level], [-0.066, 0, LENS.level]])
    tram.disc(0.022, 0.068, 0.133 + z, 'dot', lens, y, 8);
  return {
    mast: new Shape().add(round(0.057, 8).rotateX(Math.PI / 2).translate(0, 0, 0.5), 'steel'),
    arm: new Shape().add(round(0.055, 6).rotateZ(-Math.PI / 2).translate(0.5, 0, 0), 'steel'),
    car: fields(new Shape(), 0.266, 0.1, 0),
    over: fields(over, 0.366, 0.15, 0.151),
    foot: fields(new Shape(), 0.266, 0.1, 0, { person: true }),
    bike: fields(new Shape(), 0.133, 0.05, 0),
    tram,
    box: new Shape().box(0.09, 0.11, 0.26, 'box').disc(0.036, 0.047, 0, 'button', 0, 0, 10),
  };
}

// `after`, if given, is waited for before the signals are downloaded.
export function createSignals({ url, frame, query = '', shade, extend, invalidate, after }) {
  const group = new THREE.Group();
  group.name = 'signals';
  group.matrixAutoUpdate = false;
  const look = { signalTime: { value: 0 }, signalNight: { value: 0 } };
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
  material.customProgramCacheKey = () => 'signals';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, look);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float lens;
        attribute vec2 phase;   // 1 on foot; seconds from when its cycle began to midnight
        uniform int signalTime;
        const int LIT[${LIT.length}] = int[](${LIT.join()});
        varying float vLens;
        varying float vLit;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        int part = int(lens + 0.5);
        int lit = LIT[int(phase.x) * ${CYCLE} + (signalTime + int(phase.y)) % ${CYCLE}];
        vLens = part > 0 ? 1.0 : 0.0;
        vLit = (part & lit) > 0 ? 1.0 : 0.0;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float signalNight;\nvarying float vLens;\nvarying float vLit;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 lamp = diffuseColor.rgb * vLit;
        if (vLens > 0.5) diffuseColor.rgb *= 0.035;   // a lens that is out is dark glass, and a lit one only its own light`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n totalEmissiveRadiance += vLens * lamp * mix(${DAY.toFixed(2)}, ${NIGHT.toFixed(2)}, signalNight);`);
    shade(shader);
    extend?.(shader, 'signals');
  };
  const retire = warmMaterials(group, [material], { instanced: true });

  const chunks = [], view = new THREE.Frustum(), viewMatrix = new THREE.Matrix4(), eye = new THREE.Vector3();
  let inView = false;
  const loaded = Promise.resolve(after).then(() => loadBinary(url + query)).then((buffer) => {
    const count = fileCount(buffer, 'CSIG', 'signals'), rows = new Int32Array(buffer, 12, COLUMNS * count);
    group.matrix.copy(frame).multiply(new THREE.Matrix4().makeTranslation(2600000, 1200000, 0));   // ORIGIN in source/city_ground.py
    const byChunk = new Map();
    for (let i = 0; i < count; i++) {
      const [kind, x, y] = rows.subarray(COLUMNS * i);
      const key = `${Math.floor(x / 100 / CHUNK)},${Math.floor(y / 100 / CHUNK)}`;
      if (!byChunk.has(key)) byChunk.set(key, KINDS.map(() => []));
      byChunk.get(key)[kind].push(i);
    }
    const forms = Object.fromEntries(Object.entries(shapes()).map(([name, shape]) => [name, shape.geometry()]));
    const m4 = new THREE.Matrix4(), up = new THREE.Vector3(0, 0, 1), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    for (const [key, lists] of byChunk) {
      const heads = new Set();   // what tells how its lights change: a row of LIT and where in it, as phase has them
      const meshes = lists.flatMap((list, kind) => {
        if (!list.length) return [];
        const name = KINDS[kind], phase = new Float32Array(2 * list.length), foot = name === 'foot';
        const geometry = new THREE.BufferGeometry();
        for (const [attribute, values] of Object.entries(forms[name].attributes)) geometry.setAttribute(attribute, values);
        const mesh = new THREE.InstancedMesh(geometry, material, list.length);
        list.forEach((i, k) => {
          const [, x, y, z, way, size, road, junction] = rows.subarray(COLUMNS * i, COLUMNS * (i + 1));
          q.setFromAxisAngle(up, THREE.MathUtils.degToRad(way / 100));
          s.set(name === 'arm' ? size / 100 : 1, 1, name === 'mast' ? size / 100 : 1);
          mesh.setMatrixAt(k, m4.compose(p.set(x / 100, y / 100, z / 100), q, s));
          const began = (junction * 23 + CYCLE - shift(foot, road === 1)) % CYCLE;
          phase.set([foot ? 1 : 0, began], 2 * k);
          if (!['mast', 'arm', 'box'].includes(name)) heads.add(began + (foot ? CYCLE : 0));
        });
        geometry.setAttribute('phase', new THREE.InstancedBufferAttribute(phase, 2));
        mesh.name = `signals: ${name} ${key}`;
        mesh.userData.outside = true;
        mesh.visible = false;
        mesh.computeBoundingSphere();
        group.add(mesh);
        return [{ mesh, far: FAR_BY[name] ?? FAR }];
      });
      const bounds = new THREE.Sphere();
      meshes.forEach(({ mesh }, i) => (i ? bounds.union(mesh.boundingSphere) : bounds.copy(mesh.boundingSphere)));
      bounds.applyMatrix4(group.matrix);
      // the seconds of the cycle at which one of its lights changes
      const changes = new Set();
      for (const h of heads) for (let t = 0; t < CYCLE; t++) {
        const row = h < CYCLE ? 0 : CYCLE, at = (t + h) % CYCLE;
        if (LIT[row + at] !== LIT[row + (at + CYCLE - 1) % CYCLE]) changes.add(t);
      }
      chunks.push({ meshes, bounds, changes, seen: false });
    }
    group.updateMatrixWorld(true);
    invalidate?.();
  });

  return {
    group,
    loaded,
    // whether any are near and in view, and their lights to be kept going
    get inView() { return inView; },
    // before each frame, with the camera's matrices up to date
    update(camera) {
      retire();
      view.setFromProjectionMatrix(viewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      eye.setFromMatrixPosition(camera.matrixWorld);
      inView = false;
      for (const c of chunks) {
        const dist = c.bounds.distanceToPoint(eye);
        c.seen = dist < FAR && view.intersectsSphere(c.bounds);
        inView ||= c.seen;
        for (const { mesh, far } of c.meshes) mesh.visible = dist < far;
      }
    },
    // the time of day in seconds; true when that changes a light in view
    setTime(seconds) {
      const last = look.signalTime.value, now = Math.floor(seconds) % CYCLE;
      look.signalTime.value = now;
      if (now === last) return false;
      // a jump of the clock may skip a change
      return now !== (last + 1) % CYCLE ? inView : chunks.some((c) => c.seen && c.changes.has(now));
    },
    // how dark it is, 0 by day to 1 at night
    setNight(amount) { look.signalNight.value = amount; },
  };
}
