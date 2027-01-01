// build/rails.mjs keeps the ground under the beds that viewer/rails.js draws, so both have the bed's
// sizes. The build has no three.js to import the viewer's with, so they are compared as written.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const [build, viewer] = ['build', 'viewer'].map((folder) =>
  readFileSync(new URL(`../${folder}/rails.${folder === 'build' ? 'mjs' : 'js'}`, import.meta.url), 'utf8'));
const constant = (source, name) => source.match(new RegExp(`^const ${name} = (.+?);`, 'm'))?.[1];

test("the tracks' beds are the same in the build and in the viewer", () => {
  for (const name of ['BALLAST', 'SIDE', 'STREET', 'PARK_BED']) {
    assert.ok(constant(build, name), `${name} in build/rails.mjs`);
    assert.equal(constant(viewer, name), constant(build, name), name);
  }
  const beds = (text) => [...text.matchAll(/(\d+): (?:{[^}]*bed: )?([\d.]+)/g)].map(([, gauge, half]) => [gauge, half]);
  assert.equal(beds(constant(build, 'BED')).length, 2);
  assert.deepEqual(beds(constant(viewer, 'GAUGE')), beds(constant(build, 'BED')));
});

test('nothing under a track comes through its bed', async () => {
  const { bedsOverDecks, bedsOverGround } = await import('../build/rails.mjs');
  const line = [[0, 0, 10, 1], [20, 0, 10, 0]];
  const rails = (rank) => ({ head: { lines: 1, gauges: [1000] }, first: [0, 2], meta: [0, rank], tracks: [line], seen: [1, 0] });
  // corners in the bed, a platform's beside it, and beyond it
  const ground = { e0: 0, n0: 0, raw: Int32Array.from([10000, 500, 10200, 10000, 500, 10550, 10000, 5000, 10200]) };
  assert.equal(bedsOverGround([ground], rails(0)), 1);
  assert.deepEqual([ground.raw[2], ground.raw[5], ground.raw[8]], [10040, 10550, 10200]);
  assert.equal(bedsOverGround([ground], rails(3)), 1);   // a small railway's cutting
  assert.deepEqual([ground.raw[5], ground.raw[8]], [10040, 10200]);
  // under a tram's rails in the street, but not a kerb beside them
  const street = { e0: 0, n0: 0, raw: Int32Array.from([10000, 500, 10100, 10000, 1200, 10100, 10000, 500, 9950]) };
  assert.equal(bedsOverGround([street], rails(2)), 1);
  assert.deepEqual([street.raw[2], street.raw[5], street.raw[8]], [10000, 10100, 9950]);
  const deck = { position: Float32Array.from([10, 10.25, -0.5]) };
  assert.equal(bedsOverDecks([deck], rails(0)), 0);
  assert.equal(bedsOverDecks([deck], rails(4)), 1);
  assert.ok(Math.abs(deck.position[1] - 10.04) < 1e-5);
});

// A straight track along x at 10 m, and the area in plan of the triangles for which `of(t)`.
const straight = { head: { lines: 1, gauges: [1435] }, meta: [0, 0], tracks: [[[0, 0, 10, 1], [20, 0, 10, 0]]] };
const areaOf = (at, tris, of) => {
  let sum = 0;
  for (let t = 0; t < tris.length / 3; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => at(tris[3 * t + k]));
    if (of(t)) sum += ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  }
  return sum;
};

test('the ground a bed hides has its colour, no wider, and no gap opens beside it', async () => {
  const { TrackBeds, coverUnderBeds } = await import('../build/beds.mjs');
  const beds = new TrackBeds(straight), kinds = ['Strasse_Weg', 'Bahn', 'Gewaesser_fliessendes'];
  // 20 m by 20 m in two triangles
  const square = (height) => ({ e0: 0, n0: 0, raw: Int32Array.from([[0, -10], [20, -10], [20, 10], [0, 10]].flatMap(([e, n]) => [1000 * e, 1000 * n, 1000 * height])),
    tris: Uint32Array.from([0, 1, 2, 0, 2, 3]), cover: Uint8Array.from([0, 0]), surface: Uint8Array.from([7, 7]) });
  const g = square(10), at = (c) => [g.raw[3 * c] / 1000, g.raw[3 * c + 1] / 1000];
  assert.equal(coverUnderBeds([g], beds, kinds), 2);
  // the bed's top is 1.65 m wide to each side and 0.06 m over the ground, its sides 1 in 1.5
  assert.ok(Math.abs(areaOf(at, g.tris, (t) => g.cover[t] === 1) - 20 * 2 * 1.74) < 0.1);
  assert.ok(Math.abs(areaOf(at, g.tris, () => true) - 400) < 0.01);
  assert.ok(g.cover.every((c, t) => g.surface[t] === (c === 1 ? 0 : 7)));
  // each edge inside it belongs to two triangles
  const edges = new Map();
  for (let i = 0; i < g.tris.length; i++) {
    const a = g.tris[i], b = g.tris[i - i % 3 + (i + 1) % 3], key = [Math.min(a, b), Math.max(a, b)].join();
    edges.set(key, (edges.get(key) ?? 0) + 1);
  }
  const outline = ([a, b]) => [[0, 20], [-10, 10]].some((ends, k) => at(a)[k] === at(b)[k] && ends.includes(at(a)[k]));
  for (const [key, count] of edges) assert.equal(count, outline(key.split(',').map(Number)) ? 1 : 2, key);
  // a platform beside the track, a street far below it, the track area itself and water stay as they are
  for (const height of [10.55, 4]) assert.equal(coverUnderBeds([square(height)], beds, kinds), 0);
  for (const kind of [1, 2]) {
    const other = square(10);
    other.cover.fill(kind);
    assert.equal(coverUnderBeds([other], beds, kinds), 0);
  }
});

test("a deck has the track area's colour under a bed, and its own beside it", async () => {
  const { MeshoptSimplifier } = await import('meshoptimizer');
  await MeshoptSimplifier.ready;
  const { TrackBeds } = await import('../build/beds.mjs'), { structure, structurePieces } = await import('../build/buildings.mjs');
  const { COVER, rgb } = await import('../build/ground.mjs');
  // a slab from 9 to 10 m, its underside too
  const corners = [9, 10].flatMap((h) => [0, -5, h, 20, -5, h, 20, 5, h, 0, 5, h]);
  const deck = structure(0, [156, 146, 134], new Float64Array(corners), new Uint32Array([4, 5, 6, 4, 6, 7, 0, 2, 1, 0, 3, 2]));
  for (const [error, half] of [[0.01, 1.755], [2, 2.4]]) {
    let coloured = 0, whole = 0;
    for (const { position: p, colour, index } of structurePieces(deck, error, 1000, new TrackBeds(straight)).values()) {
      const at = (c) => [p[3 * c], -p[3 * c + 2]], isTrack = (t) => colour.subarray(4 * index[3 * t], 4 * index[3 * t] + 3).join() === rgb(COVER.Bahn).join();
      coloured += areaOf(at, index, isTrack);
      whole += areaOf(at, index, () => true);
    }
    assert.ok(Math.abs(coloured - 20 * 2 * half) < 0.1, `${coloured} m² at an error of ${error} m`);
    assert.ok(Math.abs(whole) < 0.1);   // its top, less its underside
  }
});

test('no trunk stands on a track', async () => {
  const { trackIndex } = await import('../build/trees.mjs');
  const on = trackIndex({ meta: [0, 0, 0, 3], tracks: [[[0, 0, 10, 1], [20, 0, 10, 0]], [[0, 50, 10, 1], [20, 50, 10, 0]]] });
  assert.deepEqual([on(10, 1.5), on(10, 2.5), on(10, 50.8), on(10, 51.5), on(40, 0)], [true, false, true, false, false]);
});
