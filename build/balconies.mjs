// The balconies and canopies at the houses, from what the cadastral survey and the laser scan have of them (tiles/balconies.json,
// source/balconies.py, which says what is measured): on each outline a slab at every floor, with a closed railing along its open
// sides, but for a roof. How thick and high these are and what they look like are the usual, as nothing says it.
import { ShapeUtils, Vector2 } from 'three';

const SLAB = 0.2;      // m, a floor's thickness, under the height that was measured
const RAILING = 1.0;   // m over the floor (at least that much by the norm SIA 358)
const THICK = 0.1;     // m, a railing's
const CONCRETE = [178, 175, 168, 255];
const at = ([e, n], h) => [e, n, h];

// The rows of tiles/balconies.json as buildings have them (buildings.mjs): x east, y up, z south, in m from `origin`; `wallOf({ egid, middle })` is
// the colour of a building's walls, which the railings have.
export function readBalconies(rows, origin, wallOf = () => [0, 0, 0]) {
  return rows.map(({ egid, outline, floors, roof }) => {
    const rings = outline.map((ring) => ring.map(([e, n, open]) => [e - origin[0], n - origin[1], open]));
    const reach = (f) => [0, 1].map((k) => f(...rings[0].map((p) => p[k])));
    const min = [...reach(Math.min), floors[0] - SLAB], max = [...reach(Math.max), floors.at(-1) + (roof ? 0 : RAILING)];
    const middle = [0, 1].map((k) => (min[k] + max[k]) / 2), wall = [...wallOf({ egid, middle }), 0];   // (alpha 0: a wall's, facades.mjs)
    const position = [], colour = [], index = [];
    // a polygon in plan or a wall, its corners [east, north, height] wound as seen from its front
    const face = (corners, rgba, triangles = [[0, 1, 2], [0, 2, 3]]) => {
      const first = position.length / 3;
      for (const [e, n, h] of corners) { position.push(e, h, -n); colour.push(...rgba); }
      for (const t of triangles) index.push(...t.map((i) => first + i));
    };
    const points = rings.flat(), [outer, ...holes] = rings.map((ring) => ring.map(([e, n]) => new Vector2(e, n)));
    const plan = ShapeUtils.triangulateShape(outer, holes);
    const sides = rings.flatMap((ring) => ring.map((a, i) => [a, ring[(i + 1) % ring.length]])).filter(([a]) => a[2]);
    floors.forEach((h, k) => {
      const railing = roof && k === floors.length - 1 ? 0 : RAILING, low = h - SLAB, high = h + railing;
      face(points.map((p) => at(p, h)), CONCRETE, plan);
      face(points.map((p) => at(p, low)), CONCRETE, plan.map((t) => t.toReversed()));
      for (const [a, b] of sides) {
        face([at(a, low), at(b, low), at(b, high), at(a, high)], railing ? wall : CONCRETE);
        if (!railing) continue;
        const inward = THICK / Math.hypot(b[0] - a[0], b[1] - a[1]), [c, d] = [a, b].map(([e, n]) => [e + (a[1] - b[1]) * inward, n + (b[0] - a[0]) * inward]);
        face([at(d, h), at(c, h), at(c, high), at(d, high)], wall);
        face([at(a, high), at(b, high), at(d, high), at(c, high)], wall);
      }
    });
    return { egid, position: new Float32Array(position), colour: new Uint8Array(colour), index: new Uint32Array(index), min, max, middle };
  });
}

// The same rows by their building, for its windows (facades.mjs): { EGID: [{ outline: [[x, z], ...], floors }] }, without the roofs.
export const balconiesOf = (rows, origin) => Map.groupBy(rows.map(({ egid, outline, floors, roof }) => (
  { egid, outline: outline[0].map(([e, n]) => [e - origin[0], origin[1] - n]), floors: roof ? floors.slice(0, -1) : floors }
)).filter((b) => b.floors.length), (b) => b.egid);
