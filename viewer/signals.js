// The traffic signals (source/signals.py makes signals.bin and says its format): masts, arms over the
// street, heads and request boxes, to the sizes of the city of Bern's manual for them (Handbuch
// Lichtsignalanlagen V 2.1: "HB"). Each kind of part is one shape, instanced for each CHUNK of the city,
// culled by the camera, and left out where it is less than a pixel large (SIZE).
//
// The lights change with the time (`setTime`) in the order the manual has (HB 23.5): red, red and yellow,
// green, yellow for vehicles; red, green, yellow for people on foot. How long, and when, isn't known for
// any junction: each has the same two phases (CYCLE), begun at a time of its own. The street a head is for
// is green in one and the street across it in the other, with those who walk across the first.
import * as THREE from 'three';
import { loadBinary, fileCount, pixelsPerMetre, cullDistance } from './layer.js';
import { slice } from './slice.js';

// m, each kind's [cross-section width, span length] for area-based culling (cullDistance); in the order of source/signals.py
const SIZE = { mast: [0.114, 3.5], arm: [0.11, 5], car: [0.27, 0.8], over: [0.6, 1.4], foot: [0.27, 0.8], bike: [0.14, 0.4], tram: [0.26, 0.27], box: [0.11, 0.26] };
const KINDS = Object.keys(SIZE);
const COLUMNS = 8;
const CHUNK = 2000;  // m
const PHASE_WIDTH = 64;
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
  const dummyPhase = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  dummyPhase.needsUpdate = true;
  const look = { signalTime: { value: 0 }, signalNight: { value: 0 }, signalPhase: { value: dummyPhase } };
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
  material.customProgramCacheKey = () => 'signals';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, look);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float lens;
        uniform highp sampler2D signalPhase;   // r: 1 on foot; g: seconds from cycle start to midnight
        uniform int signalTime;
        const int LIT[${LIT.length}] = int[](${LIT.join()});
        varying float vLens;
        varying float vLit;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        int sid = int(getIndirectIndex(gl_DrawID)), sw = textureSize(signalPhase, 0).x;
        vec4 sp = texelFetch(signalPhase, ivec2(sid % sw, sid / sw), 0);
        int part = int(lens + 0.5);
        int lit = LIT[int(sp.r * 255.0 + 0.5) * ${CYCLE} + (signalTime + int(sp.g * 255.0 + 0.5)) % ${CYCLE}];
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
  // Compile the BatchedMesh signals shader on the first frame (degenerate triangle draws 0 pixels).
  const warmGeo = new THREE.BufferGeometry();
  warmGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3));
  warmGeo.setAttribute('color', new THREE.Uint8BufferAttribute(new Uint8Array(12), 4, true));
  warmGeo.setAttribute('lens', new THREE.Uint8BufferAttribute(new Uint8Array(3), 1));
  let warmMesh = new THREE.BatchedMesh(1, 3, 0, material);
  warmMesh.addInstance(warmMesh.addGeometry(warmGeo));
  warmMesh.frustumCulled = false;
  warmMesh.onAfterRender = () => { if (warmMesh) warmMesh.visible = false; };
  group.add(warmMesh);
  const retire = () => {
    if (!warmMesh || warmMesh.visible) return;
    warmMesh.removeFromParent();
    warmMesh.dispose();
    warmGeo.dispose();
    warmMesh = null;
  };

  const chunks = [], view = new THREE.Frustum(), viewMatrix = new THREE.Matrix4(), eye = new THREE.Vector3();
  let batch = null, shown = 0, inView = false, dirty = true;
  const loaded = Promise.resolve(after).then(() => loadBinary(url + query)).then(async (buffer) => {
    const count = fileCount(buffer, 'CSIG', 'signals'), rows = new Int32Array(buffer, 12, COLUMNS * count);
    if (!count) return;
    group.matrix.copy(frame).multiply(new THREE.Matrix4().makeTranslation(2600000, 1200000, 0));   // ORIGIN in source/city_ground.py
    const byChunk = new Map();
    for (let i = 0; i < count; i++) {
      const [kind, x, y] = rows.subarray(COLUMNS * i);
      const key = `${Math.floor(x / 100 / CHUNK)},${Math.floor(y / 100 / CHUNK)}`;
      if (!byChunk.has(key)) byChunk.set(key, KINDS.map(() => []));
      byChunk.get(key)[kind].push(i);
    }
    const forms = KINDS.map((name) => shapes()[name].geometry());
    const maxVertices = forms.reduce((s, g) => s + g.attributes.position.count, 0);
    const mesh = new THREE.BatchedMesh(count, maxVertices, 0, material);
    mesh.name = 'signals: all';
    mesh.userData.outside = true;
    mesh.sortObjects = false;
    mesh.perObjectFrustumCulled = false;
    mesh.frustumCulled = false;
    mesh.visible = false;
    const geomIds = forms.map((g) => { const id = mesh.addGeometry(g); g.dispose(); return id; });
    const phaseRows = Math.ceil(count / PHASE_WIDTH);
    const phaseData = new Uint8Array(PHASE_WIDTH * phaseRows * 4);
    const m4 = new THREE.Matrix4(), up = new THREE.Vector3(0, 0, 1), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    for (const [, lists] of byChunk) {
      await slice();
      const heads = new Set(), box = new THREE.Box3(), groups = [];
      for (let kind = 0; kind < KINDS.length; kind++) {
        const list = lists[kind];
        if (!list.length) continue;
        const name = KINDS[kind], foot = name === 'foot', ids = new Int32Array(list.length);
        for (let k = 0; k < list.length; k++) {
          const i = list[k];
          const [, x, y, z, way, size, road, junction] = rows.subarray(COLUMNS * i, COLUMNS * (i + 1));
          q.setFromAxisAngle(up, THREE.MathUtils.degToRad(way / 100));
          s.set(name === 'arm' ? size / 100 : 1, 1, name === 'mast' ? size / 100 : 1);
          p.set(x / 100, y / 100, z / 100);
          box.expandByPoint(p);
          const id = mesh.addInstance(geomIds[kind]);
          mesh.setMatrixAt(id, m4.compose(p, q, s));
          mesh.setVisibleAt(id, false);
          ids[k] = id;
          const began = (junction * 23 + CYCLE - shift(foot, road === 1)) % CYCLE;
          phaseData[4 * id] = foot ? 1 : 0;
          phaseData[4 * id + 1] = began;
          if (!['mast', 'arm', 'box'].includes(name)) heads.add(began + (foot ? CYCLE : 0));
        }
        groups.push({ width: SIZE[name][0], length: SIZE[name][1], ids, visible: false });
      }
      box.expandByScalar(SIZE.arm[1]);
      const worldBox = box.clone().applyMatrix4(group.matrix);
      const bounds = worldBox.getBoundingSphere(new THREE.Sphere());
      // the seconds of the cycle at which one of its lights changes
      const changes = new Set();
      for (const h of heads) for (let t = 0; t < CYCLE; t++) {
        const row = h < CYCLE ? 0 : CYCLE, at = (t + h) % CYCLE;
        if (LIT[row + at] !== LIT[row + (at + CYCLE - 1) % CYCLE]) changes.add(t);
      }
      chunks.push({ groups, box: worldBox, bounds, changes, seen: false });
    }
    const phaseTex = new THREE.DataTexture(phaseData, PHASE_WIDTH, phaseRows, THREE.RGBAFormat, THREE.UnsignedByteType);
    phaseTex.needsUpdate = true;
    look.signalPhase.value = phaseTex;
    dummyPhase.dispose();
    batch = mesh;
    dirty = true;
    group.add(mesh);
    group.updateMatrixWorld(true);
    invalidate?.();
  });

  return {
    group,
    loaded,
    // whether any are near and in view, and their lights to be kept going
    get inView() { return inView; },
    // before each frame, with the camera's matrices up to date
    update(camera, height, moved = true) {
      retire();
      if (!batch || (!moved && !dirty)) return;
      dirty = false;
      view.setFromProjectionMatrix(viewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      eye.setFromMatrixPosition(camera.matrixWorld);
      inView = false;
      const pixels = pixelsPerMetre(camera, height);
      const headFar = cullDistance(pixels, ...SIZE.over);
      for (const c of chunks) {
        const inFrustum = view.intersectsSphere(c.bounds);
        const dist = inFrustum ? c.box.distanceToPoint(eye) : Infinity;
        c.seen = inFrustum && dist < headFar;
        inView ||= c.seen;
        for (const g of c.groups) {
          const show = inFrustum && dist < cullDistance(pixels, g.width, g.length);
          if (show === g.visible) continue;
          g.visible = show;
          shown += show ? g.ids.length : -g.ids.length;
          for (let k = 0; k < g.ids.length; k++) batch.setVisibleAt(g.ids[k], show);
        }
      }
      batch.visible = shown > 0;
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
