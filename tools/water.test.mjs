// build/water.mjs: a river with a weir across it, on ground made up for each test.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MeshoptSimplifier } from 'meshoptimizer';
import { digestOf } from '../build/reuse.mjs';
import { prepareWater, waterParts } from '../build/water.mjs';

const KINDS = ['Gewaesser_fliessendes', 'uebrige_befestigte'];
const LENGTH = 100, BANKS = [20, 40], WEIR = 50;   // m: the river runs along x, between two banks at these y

await MeshoptSimplifier.ready;

// a river's square of ground, `level(x)` the water's height, with the banks a metre over it
function river(level) {
  const raw = [], tris = [], cover = [], xs = LENGTH + 1, ys = [10, 20, 25, 30, 35, 40, 50];
  for (const y of ys) for (let x = 0; x < xs; x++) raw.push(x * 1000, y * 1000, Math.round((level(x) + (y > BANKS[0] && y < BANKS[1] ? 0 : 1)) * 1000));
  for (let j = 0; j + 1 < ys.length; j++) {
    for (let x = 0; x + 1 < xs; x++) {
      const a = j * xs + x, wet = ys[j] >= BANKS[0] && ys[j + 1] <= BANKS[1];
      tris.push(a, a + 1, a + xs + 1, a, a + xs + 1, a + xs);
      cover.push(wet ? 0 : 1, wet ? 0 : 1);
    }
  }
  return { raw: Int32Array.from(raw), tris: Uint32Array.from(tris), cover: Uint8Array.from(cover), e0: 0, n0: 0 };
}

// the square with its water prepared, and the water's surface; `lines` and `drops` besides the
// river's own line and the weir
function prepared(t, level, { lines = {}, drops = {}, weirs = { weir: { kind: 'weir', height: null, line: [[10 * WEIR, 150], [10 * WEIR, 450]] } } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bern-3d-water-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name, data) => { writeFileSync(join(dir, name), JSON.stringify(data)); return join(dir, name); };
  const g = river(level);
  const found = prepareWater([g], KINDS, file('lines.json', { river: { name: '', gwl: '', line: [[0, 300], [10 * LENGTH, 300]] }, ...lines }),
    file('ecomorphology.json', { reaches: {}, drops }), file('weirs.json', weirs));
  const wet = [...g.cover.keys()].filter((i) => g.cover[i] === 0);
  return { g, falls: found.falls, surface: waterParts(g, wet, 0).surface };
}

const over = (x) => (x < WEIR ? 501 : 500);   // a fall of 1 m

test('a weir makes a fall', (t) => {
  const { falls, surface } = prepared(t, over);
  assert.equal(falls, 1);
  assert.ok(surface.position.every(Number.isFinite) && surface.water.every(Number.isFinite));
});

for (const [what, level] of [
  ['a little', (x) => (x <= WEIR - 28 ? 500.7 : over(x))],
  ['to the pool below', (x) => (x <= WEIR - 28 ? 499.9 : over(x))],
]) {
  test(`a fall is drawn where the river above it dips ${what}`, (t) => {
    const { falls, surface } = prepared(t, level);
    assert.equal(falls, 1);
    assert.ok(surface.position.every(Number.isFinite) && surface.water.every(Number.isFinite));
  });
}

test("a watercourse and a drop elsewhere leave the square's key as it is", (t) => {
  const far = { lines: { brook: { name: '', gwl: '', line: [[90000, 0], [90000, 1000]] } }, drops: { sill: { kind: '', height: 0.5, at: [90000, 500] } } };
  assert.equal(digestOf(prepared(t, over, far).g), digestOf(prepared(t, over).g));
  assert.notEqual(digestOf(prepared(t, (x) => over(x) - 0.1).g), digestOf(prepared(t, over).g));
});

test('a coarse tile simplifies a tall fall to crest and foot', (t) => {
  const tall = (x) => (x < WEIR ? 504 : 500);
  const { g, falls } = prepared(t, tall);
  assert.equal(falls, 1);
  const wet = [...g.cover.keys()].filter((i) => g.cover[i] === 0);
  const fine = waterParts(g, wet, 0).surface, coarse = waterParts(g, wet, 1.5).surface;
  assert.ok(coarse.position.every(Number.isFinite) && coarse.water.every(Number.isFinite));
  assert.ok(coarse.index.length < fine.index.length, `coarse ${coarse.index.length / 3} vs fine ${fine.index.length / 3}`);
});

test('a tributary shows no wedges in the river it runs into', (t) => {
  // the Aare along x, and a line across it that ends in its middle
  const { surface } = prepared(t, () => 500, { weirs: {}, lines: {
    aare: { name: '', gwl: 'CH0000370000', line: [[0, 300], [10 * LENGTH, 300]] },
    river: { name: '', gwl: '', line: [[500, 0], [500, 300]] } } });
  assert.ok(surface.colour.every((v, i) => v === surface.colour[i % 4]));
  const flow = [0, 2].map((k) => surface.water.filter((_, i) => i % 3 === k));
  assert.ok(flow[0].some((v) => v > 0), 'flow along the river');
  assert.ok(flow[1].every((v) => v === 0), 'no flow across it');
});
