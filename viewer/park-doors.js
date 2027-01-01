// The hinged double doors on the Gurten miniature railway's tunnel mouths (photos:
// traincff.wordpress.com, 2013): two dark grey-green steel arch leaves per portal, swung open
// during the railway's opening hours (source/park_railway.py: Monday–Friday 13:30–16:00,
// Saturday–Sunday 10:30–16:00) and shut across the opening outside them. Uses the city's own
// buildings material and sits in tileset.json's root.extras.parkDoors, so it adds no request,
// shader or texture, and is hidden past FAR m from the camera.
import * as THREE from 'three';

const FAR = 400;                     // m from the camera beyond which the doors aren't drawn
const OPEN_ANGLE = 95 * Math.PI / 180;   // rad outward from shut, slightly flared clear of the tracks
const THICK = 0.04;                  // m: each steel leaf's thickness
const PROUD = 0.055;                 // m in front of the portal face, clear of the 4 cm stone arch
const CLEAR = 0.03;                  // m over the rails
const ARC_STEPS = 6;
const DOOR_RGB = [76, 82, 74];       // dark grey-green painted steel, sRGB
const METAL_RGB = [160, 164, 158];   // galvanized lock box, bolt rod and hinge straps

// Whether the park railway is open at Bern `date` ('YYYY-MM-DD') and `seconds` after midnight.
export function parkRailwayOpen(date, seconds) {
  const day = new Date(`${date}T12:00Z`).getUTCDay();
  const opens = day === 0 || day === 6 ? 10.5 * 3600 : 13.5 * 3600;
  return seconds >= opens && seconds < 16 * 3600;
}

// One solid mesh of flat-shaded triangles in local portal coordinates (x into tunnel, y left, z up),
// with sRGBA vertex colours for city.js's buildings material.
class Shape {
  position = [];
  colour = [];

  tri(a, b, c, rgb, toward) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (Math.hypot(...n) < 1e-9) return;
    const flip = n[0] * toward[0] + n[1] * toward[1] + n[2] * toward[2] < 0;
    for (const p of flip ? [a, c, b] : [a, b, c]) {
      this.position.push(...p);
      this.colour.push(...rgb, 255);
    }
  }

  quad(a, b, c, d, rgb, toward) {
    this.tri(a, b, c, rgb, toward);
    this.tri(a, c, d, rgb, toward);
  }

  box(x0, x1, y0, y1, z0, z1, rgb) {
    this.quad([x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1], rgb, [-1, 0, 0]);
    this.quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], rgb, [1, 0, 0]);
    this.quad([x0, y0, z1], [x0, y1, z1], [x1, y1, z1], [x1, y0, z1], rgb, [0, 0, 1]);
    this.quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], rgb, [0, 0, -1]);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], rgb, [0, -1, 0]);
    this.quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], rgb, [0, 1, 0]);
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('color', new THREE.Uint8BufferAttribute(this.colour, 4, true));
    return g;
  }
}

// One arched door leaf with its hinge at the origin: `side` is +1 for the left leaf (extending
// along -y towards the opening's middle when shut) and -1 for the right leaf (along +y).
function leafGeometry(w, h, side) {
  const s = new Shape(), hw = w / 2, rise = Math.min(hw, h * 0.45), spring = h - rise;
  const span = hw + 0.015;   // from hinge at side * (hw + 0.02) to 5 mm short of the middle
  const yOf = (u) => -side * (span - u);   // u = 0 at meeting edge, u = span at hinge
  // closed polygon in (y, z) round the leaf: bottom, outer jamb up to spring, quarter-arch to top, inner meeting edge
  const ring = [[yOf(0), CLEAR], [yOf(span), CLEAR], [yOf(span), spring]];
  for (let k = 1; k <= ARC_STEPS; k++) {
    const a = (k / ARC_STEPS) * (Math.PI / 2);
    const u = hw * Math.cos(a), z = spring + rise * Math.sin(a);
    ring.push([yOf(u), z]);
  }
  const cy = yOf(span / 2), cz = h * 0.45;
  for (let i = 0; i < ring.length; i++) {
    const [y0, z0] = ring[i], [y1, z1] = ring[(i + 1) % ring.length];
    s.tri([-THICK, cy, cz], [-THICK, y0, z0], [-THICK, y1, z1], DOOR_RGB, [-1, 0, 0]);
    s.tri([0, cy, cz], [0, y0, z0], [0, y1, z1], DOOR_RGB, [1, 0, 0]);
    const out = [0, (y0 + y1) / 2 - cy, (z0 + z1) / 2 - cz];
    s.quad([-THICK, y0, z0], [-THICK, y1, z1], [0, y1, z1], [0, y0, z0], DOOR_RGB, out);
  }
  // lock box and vertical bolt rod near the meeting edge (seen both shut and swung open), and hinge straps at the jamb
  const lo = Math.min(yOf(0.02), yOf(0.09)), hi = Math.max(yOf(0.02), yOf(0.09));
  s.box(-THICK - 0.014, 0.014, lo, hi, 0.72, 0.94, METAL_RGB);
  const b0 = Math.min(yOf(0.045), yOf(0.065)), b1 = Math.max(yOf(0.045), yOf(0.065));
  s.box(-THICK - 0.012, 0.012, b0, b1, CLEAR, 0.96, METAL_RGB);
  for (const z of [0.22, 0.88]) {
    const h0 = Math.min(yOf(span - 0.16), yOf(span)), h1 = Math.max(yOf(span - 0.16), yOf(span));
    s.box(-THICK - 0.008, 0.008, h0, h1, z - 0.025, z + 0.025, METAL_RGB);
  }
  return s.geometry();
}

export function createParkDoors({ frame, material }) {
  const group = new THREE.Group();
  group.name = 'park-doors';
  group.matrixAutoUpdate = false;
  group.matrix.copy(frame).multiply(new THREE.Matrix4().makeTranslation(2600000, 1200000, 0));
  group.updateMatrixWorld(true);
  group.visible = false;

  const inverse = new THREE.Matrix4().copy(group.matrix).invert();
  const eye = new THREE.Vector3(), anchor = new THREE.Vector3();
  const leaves = [];
  let loaded = false, dirty = true, isOpen = null;

  function apply() {
    for (const { mesh, side } of leaves) mesh.rotation.z = isOpen ? -side * OPEN_ANGLE : 0;
    group.updateMatrixWorld(true);
  }

  return {
    group,
    get open() { return Boolean(isOpen); },
    load(doors) {
      if (loaded || !doors?.length) return;
      loaded = true;
      dirty = true;
      const geos = new Map();
      const geom = (w, h, side) => {
        const key = `${w},${h},${side}`;
        if (!geos.has(key)) geos.set(key, leafGeometry(w, h, side));
        return geos.get(key);
      };
      for (const { e, n, z, d, w, h } of doors) {
        const portal = new THREE.Group();
        portal.position.set(e, n, z);
        portal.rotation.z = Math.atan2(d[1], d[0]);
        for (const side of [-1, 1]) {
          const mesh = new THREE.Mesh(geom(w, h, side), material);
          mesh.name = 'city: buildings';
          mesh.userData.outside = true;
          mesh.position.set(-PROUD, side * (w / 2 + 0.02), 0);
          portal.add(mesh);
          leaves.push({ mesh, side });
        }
        group.add(portal);
        anchor.add(portal.position);
      }
      anchor.divideScalar(doors.length);
      if (isOpen !== null) apply();
      else group.updateMatrixWorld(true);
    },
    setTime({ date, seconds }) {
      const next = parkRailwayOpen(date, seconds);
      if (next === isOpen) return false;
      isOpen = next;
      if (loaded) apply();
      return group.visible;
    },
    update(camera, moved = true) {
      if (!loaded || (!moved && !dirty)) return;
      dirty = false;
      eye.copy(camera.position).applyMatrix4(inverse);
      group.visible = eye.distanceToSquared(anchor) <= FAR * FAR;
    },
  };
}
