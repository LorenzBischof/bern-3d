// The photo-scanned sculptures of tiles/sculptures/ (source/sculptures.py; source/sculpture_file.py says the format).
// In the leaves each is a mesh of its own with its texture; above them simplified, coloured by corner (from a few
// hundred metres a figure is a few pixels), in the ground's mesh and material; and left out once it is within the
// error as a whole. The survey's fountain parts a sculpture stands for give way to it.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { MeshoptSimplifier } from 'meshoptimizer';
import { compact } from './ground.mjs';

const VERSION = 4, CORNER = 22;

// Each sculpture as the GPU takes it: x east, y up, z south in m from `origin` (the tileset's, LV95), its normal, its
// colour (sRGB), its uv and texture (a WebP); the survey's outlines it stands for (m from `origin`, x east, y north);
// and the middle of its top view, where it goes in the quadtree.
export function readSculptures(dir, origin) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.bin')).sort().map((f) => {
    const path = join(dir, f), buf = readFileSync(path), view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    if (buf.subarray(0, 4).toString() !== 'CSCL' || view.getUint32(4, true) !== VERSION) {
      throw new Error(`${path}: not a sculpture file of version ${VERSION}: make it again (source/sculptures.py)`);
    }
    const length = view.getUint32(8, true), head = JSON.parse(buf.subarray(12, 12 + length).toString());
    const [e0, n0] = [head.origin[0] - origin[0], head.origin[1] - origin[1]];
    const nv = head.corners, position = new Float32Array(3 * nv), normal = new Float32Array(3 * nv);
    const colour = new Uint8Array(4 * nv), uv = new Float32Array(2 * nv);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    let at = 12 + length;
    for (let v = 0; v < nv; v++, at += CORNER) {
      const c = [e0 + view.getInt32(at, true) / 1000, n0 + view.getInt32(at + 4, true) / 1000, view.getInt32(at + 8, true) / 1000];
      for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], c[k]); max[k] = Math.max(max[k], c[k]); }
      position.set([c[0], c[2], -c[1]], 3 * v);
      const [nx, ny, nz] = [0, 1, 2].map((k) => view.getInt8(at + 12 + k) / 127);
      normal.set([nx, nz, -ny], 3 * v);
      colour.set([buf[at + 15], buf[at + 16], buf[at + 17], 255], 4 * v);
      uv.set([view.getUint16(at + 18, true) / 65535, view.getUint16(at + 20, true) / 65535], 2 * v);
    }
    at += -at & 3;
    const index = new Uint32Array(buf.buffer.slice(buf.byteOffset + at, buf.byteOffset + at + 12 * head.triangles));
    at += 12 * head.triangles;
    const texture = Buffer.from(buf.subarray(at, at + head.texture));
    const outlines = head.outline.map((ring) => ring.map(([x, y]) => [e0 + x, n0 + y]));
    return { name: head.name, position, normal, colour, uv, texture, index, min, max, outlines,
      middle: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2], file: buf };
  });
}

// Whether a point (x east, y north) is inside one of the sculptures' outlines.
export function standsFor(sculptures, [x, y]) {
  return sculptures.some((sc) => sc.outlines.some((ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < xj + (y - yj) / (yi - yj) * (xi - xj)) inside = !inside;
    }
    return inside;
  }));
}

// The leaves' mesh of a sculpture: its texture, the corners white so that the ground's material shows it as it is, and
// its attributes in the smallest types that hold them (glb.mjs, `quantize`): half the bytes.
export function sculptureMesh(sc) {
  return { name: 'sculpture', position: sc.position, normal: sc.normal, colour: new Uint8Array(sc.colour.length).fill(255),
    uv: sc.uv, image: sc.texture, quantize: true, index: sc.index, extras: { layer: 'sculptures', name: sc.name } };
}

// A coarser square's part of a sculpture, for the ground's mesh: simplified within `error` (m), or null. A scan is
// full of small holes, whose edges hold meshoptimizer's usual simplifier at half the triangles whatever the error;
// the sloppy one, which doesn't keep the topology, takes it to a few hundred, which is what a few pixels need.
export function sculpturePart(sc, error) {
  const scale = MeshoptSimplifier.getScale(sc.position, 3);
  const [index] = MeshoptSimplifier.simplifySloppy(sc.index, sc.position, 3, null, 0, error / scale);
  return index.length ? compact(sc, index) : null;
}
