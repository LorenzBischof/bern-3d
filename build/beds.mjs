// The track's colour under its bed, for build.mjs. From afar viewer/rails.js leaves the ballast beds out, as what lies below has
// their mean colour (BED_FAR there). The survey's track area has it (COVER.Bahn); a bridge's deck, and the ground where a track runs on
// some other cover, get it here: where the bed hides them from above and no farther, so that close by nothing looks different.
import { cross, cutOut, dot, sub } from './arcades.mjs';
import { Cells } from './bridges.mjs';
import { PAINTED } from './ground.mjs';
import { bedOf } from './rails.mjs';
import { WATER_KINDS } from './water.mjs';

const DEEP = 1;        // m: what is farther under the line is under a bridge that isn't there
const ON_EDGE = 1e-3;  // m: corners within a millimetre are one
const MOST = 3;        // m: of what was simplified by more, a bridge over the track would be taken for what is under it

const millimetres = (p) => p.map((x) => Math.round(1000 * x));
const keyOf = (p) => millimetres(p).join();
const edgeKey = (k, l) => (k < l ? `${k} ${l}` : `${l} ${k}`);

// how far from a to b a point between them is (0 to 1), or null where it isn't on that line
function onSide(p, a, b) {
  const d = sub(b, a), w = sub(p, a), length2 = dot(d, d), t = dot(w, d) / length2;
  return t > 0 && t < 1 && Math.hypot(...sub(w, d.map((x) => x * t))) < ON_EDGE ? t : null;
}

// A convex polygon, as [point, ...], in triangles, also with points along its sides: none of them without an area.
function trianglesOf(polygon, normal) {
  const out = [], left = [...polygon];
  const areaOf = (list) => list.slice(2).reduce((sum, p, i) => sum + dot(cross(sub(list[i + 1], list[0]), sub(p, list[0])), normal), 0);
  while (left.length > 3) {
    let best = -1, most = 0;
    for (let i = 0; i < left.length; i++) {
      const ear = [left.at(i - 1), left[i], left[(i + 1) % left.length]], area = areaOf(ear);
      const shape = area / Math.max(...ear.map((p, k) => { const d = sub(ear[(k + 1) % 3], p); return dot(d, d); }));
      if (shape > most && areaOf(left.toSpliced(i, 1)) > 1e-9) { best = i; most = shape; }
    }
    if (best < 0) break;   // a sliver
    out.push([left.at(best - 1), left[best], left[(best + 1) % left.length]]);
    left.splice(best, 1);
  }
  for (let i = 2; i < left.length; i++) out.push([left[0], left[i - 1], left[i]]);
  return out;
}

// The sides of where a stretch's bed hides what is under it, each >= 0 inside: its two ends, its slopes down to what it lies on
// and no farther than their foot, and not what is over it or DEEP under it. What was simplified can be `slack` m off.
function sidesOf({ a, b, d, bed, start, end }, slack) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]), rise = (b[2] - a[2]) / length;
  const off = (p) => (p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0];
  const over = (p) => a[2] + ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) * rise + bed.top + slack - p[2];   // the bed's top, over p
  const slope = bed.side / (bed.top - bed.foot);
  return [
    (p) => (p[0] - a[0]) * start[0] + (p[1] - a[1]) * start[1],
    (p) => (b[0] - p[0]) * end[0] + (b[1] - p[1]) * end[1],
    (p) => bed.half + bed.side - off(p), (p) => bed.half + bed.side + off(p),
    over, (p) => DEEP + bed.top + 2 * slack - over(p),
    (p) => bed.half + slope * over(p) - off(p), (p) => bed.half + slope * over(p) + off(p),
  ];
}

// The beds of the seen tracks of `rails` (rails.mjs, readRails), to cut a mesh along.
export class TrackBeds {
  constructor(rails) {
    const { head, meta, tracks } = rails;
    this.cells = new Cells(8);
    for (let l = 0; l < head.lines; l++) {
      const bed = bedOf(head.gauges[meta[2 * l]], meta[2 * l + 1]);
      if (!bed) continue;
      const line = tracks[l].filter((p, i, all) => !i || p[0] !== all[i - 1][0] || p[1] !== all[i - 1][1]);
      const way = (i) => { const [a, b] = [line[i], line[i + 1]], d = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / d, (b[1] - a[1]) / d]; };
      for (let i = 0; i + 1 < line.length; i++) {
        if (!line[i][3]) continue;
        const d = way(i), reach = bed.half + bed.side;
        // at a bend the two stretches meet halfway between their ways, as the viewer's do
        const from = i && line[i - 1][3] ? way(i - 1) : d, to = i + 2 < line.length && line[i + 1][3] ? way(i + 1) : d;
        const [a, b] = [line[i], line[i + 1]];
        this.cells.addBox(Math.min(a[0], b[0]) - reach, Math.min(a[1], b[1]) - reach, Math.max(a[0], b[0]) + reach, Math.max(a[1], b[1]) + reach,
          { a, b, d, bed, start: [d[0] + from[0], d[1] + from[1]], end: [d[0] + to[0], d[1] + to[1]] });
      }
    }
  }

  // Cuts the triangles `tris` of corners `at(c)` ([east, north, height]; `count` of them) for which `takes(t)` along the beds' edges,
  // and their neighbours where a cut ends on a shared edge, so that no gap opens there. Returns the triangles with
  // `from`, which each is a part of, `inBed`, and the corners `added` after the others; or null where there is nothing to cut.
  cut({ count, at, tris, takes }, slack = 0) {
    const nt = tris.length / 3, cutUp = new Map(), onEdges = new Map();
    const cornersOf = (t) => [at(tris[3 * t]), at(tris[3 * t + 1]), at(tris[3 * t + 2])];
    const near = new Uint8Array(nt);   // whether a bed may reach it
    for (let t = 0; t < nt; t++) {
      const [a, b, c] = cornersOf(t);
      const w = Math.min(a[0], b[0], c[0]), e = Math.max(a[0], b[0], c[0]), s = Math.min(a[1], b[1], c[1]), n = Math.max(a[1], b[1], c[1]);
      if (!this.cells.some(w, s, e, n, () => true)) continue;
      near[t] = 1;
      if (!takes(t)) continue;
      const corners = [a, b, c];
      let rest = [corners];
      const inside = [];
      for (const bed of this.cells.near((w + e) / 2, (s + n) / 2, Math.max(e - w, n - s) / 2)) {
        const sides = sidesOf(bed, Math.min(slack, MOST));
        rest = rest.flatMap((polygon) => {
          const parts = cutOut(polygon, sides);
          if (!parts.inside) return [polygon];
          inside.push(parts.inside);
          return parts.outside;
        });
      }
      if (!inside.length) continue;
      const points = new Map([...inside, ...rest].flat().map((p) => [keyOf(p), p])), keys = corners.map(keyOf);
      for (const key of keys) points.delete(key);
      cutUp.set(t, { pieces: [...inside.map((polygon) => [polygon, 1]), ...rest.map((polygon) => [polygon, 0])], points });
      for (let k = 0; k < 3; k++) {
        const l = (k + 1) % 3;
        for (const [key, p] of points) {
          if (onSide(p, corners[k], corners[l]) === null) continue;
          const edge = edgeKey(keys[k], keys[l]);
          (onEdges.get(edge) ?? onEdges.set(edge, new Map()).get(edge)).set(key, p);
        }
      }
    }
    if (!cutUp.size) return null;
    const out = { tris: [], from: [], inBed: [], added: [] }, ids = new Map();
    for (let t = 0; t < nt; t++) {
      const keep = () => { out.tris.push(tris[3 * t], tris[3 * t + 1], tris[3 * t + 2]); out.from.push(t); out.inBed.push(0); };
      if (!near[t]) { keep(); continue; }
      const own = cutUp.get(t), c = [0, 1, 2].map((k) => tris[3 * t + k]), corners = cornersOf(t);
      const keys = corners.map(keyOf), points = new Map(own?.points);
      for (let k = 0; k < 3; k++) for (const [key, p] of onEdges.get(edgeKey(keys[k], keys[(k + 1) % 3])) ?? []) points.set(key, p);
      if (!points.size) { keep(); continue; }
      const idOf = (p) => {
        const key = keyOf(p), k = keys.indexOf(key);
        if (k >= 0) return c[k];
        if (!ids.has(key)) ids.set(key, count + out.added.push(p) - 1);
        return ids.get(key);
      };
      const normal = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
      for (const [polygon, inBed] of own?.pieces ?? [[corners, 0]]) {
        const whole = polygon.flatMap((p, i) => [p, ...[...points.values()].map((q) => [onSide(q, p, polygon[(i + 1) % polygon.length]), q])
          .filter(([s]) => s !== null).sort((u, v) => u[0] - v[0]).map(([, q]) => q)]);
        const ring = whole.filter((p, i) => keyOf(p) !== keyOf(whole.at(i - 1)));
        if (ring.length < 3) continue;
        for (const triangle of trianglesOf(ring, normal)) {
          const id = triangle.map(idOf);
          if (new Set(id).size < 3) continue;
          out.tris.push(...id);
          out.from.push(t);
          out.inBed.push(inBed);
        }
      }
    }
    return out;
  }
}

// Gives the ground (as build.mjs reads its squares, in place) the track area's cover under the beds; returns how many triangles it cut.
export function coverUnderBeds(grounds, beds, kinds) {
  const track = kinds.indexOf('Bahn');
  // kerbs and risers are shaded apart from the ground round them (finishGround), and seen from above they are lines
  const stays = new Set(['Bahn', 'Randstein', 'Stufenkante', PAINTED, ...WATER_KINDS].map((k) => kinds.indexOf(k)));
  let cut = 0;
  for (const g of grounds) {
    const { raw, tris, cover, surface, underDeck, e0, n0 } = g;
    const laid = beds.cut({ count: raw.length / 3, tris, takes: (t) => !stays.has(cover[t]),
      at: (c) => [e0 + raw[3 * c] / 1000, n0 + raw[3 * c + 1] / 1000, raw[3 * c + 2] / 1000] });
    if (!laid) continue;
    const { from, inBed } = laid, of = (list, bed) => Uint8Array.from(from, (t, i) => (inBed[i] && bed !== undefined ? bed : list[t]));
    cut += new Set(from.filter((_, i) => inBed[i])).size;
    Object.assign(g, { raw: Int32Array.from([...raw, ...laid.added.flatMap(([e, n, h]) => millimetres([e - e0, n - n0, h]))]), tris: Uint32Array.from(laid.tris),
      cover: of(cover, track), surface: of(surface, 0), ...(underDeck && { underDeck: of(underDeck) }) });
  }
  return cut;
}
