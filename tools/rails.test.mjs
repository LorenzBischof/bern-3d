// build/rails.mjs keeps the ground under the beds that viewer/rails.js draws, so both have the bed's
// sizes. The build has no three.js to import the viewer's with, so they are compared as written.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const [build, viewer] = ['build', 'viewer'].map((folder) =>
  readFileSync(new URL(`../${folder}/rails.${folder === 'build' ? 'mjs' : 'js'}`, import.meta.url), 'utf8'));
const constant = (source, name) => source.match(new RegExp(`^const ${name} = (.+?);`, 'm'))?.[1];

test("the tracks' beds are the same in the build and in the viewer", () => {
  for (const name of ['BALLAST', 'SIDE', 'STREET']) {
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

test('no trunk stands on a track', async () => {
  const { trackIndex } = await import('../build/trees.mjs');
  const on = trackIndex({ meta: [0, 0, 0, 3], tracks: [[[0, 0, 10, 1], [20, 0, 10, 0]], [[0, 50, 10, 1], [20, 50, 10, 0]]] });
  assert.deepEqual([on(10, 1.5), on(10, 2.5), on(10, 50.8), on(10, 51.5), on(40, 0)], [true, false, true, false, false]);
});
