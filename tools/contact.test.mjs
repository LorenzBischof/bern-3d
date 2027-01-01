// build/contact.mjs and the map as viewer/contact.js reads it.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { writeContact } from '../build/contact.mjs';
import { readContact } from '../viewer/contact.js';

const EDGE = 252;

// the map of roofs 550 m above the sea over [west, south, east, north] m: at(east, north), the share built on and the height round there
function mapOf(t, roofs) {
  const dir = mkdtempSync(join(tmpdir(), 'bern-3d-contact-')), squares = new Map();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [west, south, east, north] of roofs) for (let n = south; n < north; n++) for (let e = west; e < east; e++) {
    const square = [Math.floor(e / 1000), Math.floor(n / 1000)], key = square.join();
    if (!squares.has(key)) squares.set(key, new Uint16Array(1e6));
    squares.get(key)[(n - square[1] * 1000) * 1000 + e - square[0] * 1000] = 16 * Math.round(100 / 450 * 4095);
  }
  writeContact(dir, squares, { origin: [2600000, 1200000], square: 1000, floor: 450, span: 450, steps: 4095 });
  const file = readContact(Uint8Array.from(gunzipSync(readFileSync(join(dir, 'contact.bin.gz')))).buffer);
  const { tiles, step } = file.head, layers = tiles.map((_, i) => {
    const layer = new Uint8Array(2 * EDGE * EDGE);
    file.tile(i, layer);
    return layer;
  });
  // `over`: read from this tile, past its edge
  const at = (e, n, over = [Math.floor(e / 1000), Math.floor(n / 1000)]) => {
    const i = tiles.findIndex((tile) => tile.slice(0, 2).join() === over.join());
    if (i < 0) return null;
    const x = Math.floor(e / 4) - over[0] * 250 + 1, y = Math.floor(n / 4) - over[1] * 250 + 1;
    const [share, height] = layers[i].subarray(2 * (y * EDGE + x));
    const [, , low, span] = tiles[i];
    return { share: share / 255, height: 450 + (low + height / 255 * span) * step };
  };
  return { tiles: tiles.map((tile) => tile.slice(0, 2)), at };
}

test('what is round a place counts by how near it is', (t) => {
  const { tiles, at } = mapOf(t, [[200, 200, 260, 260]]);
  assert.deepEqual(tiles, [[0, 0]]);
  assert.equal(at(230, 230).share, 1);
  // half of what is round a place at the foot of a wall is built on, a little less 2 m from it
  assert.ok(at(262, 230).share > 0.25 && at(262, 230).share < 0.5, `${at(262, 230).share}`);
  assert.ok(at(266, 230).share < at(262, 230).share);
  assert.equal(at(290, 230).share, 0);
  for (const e of [230, 262, 266]) assert.ok(Math.abs(at(e, 230).height - 550) < 0.1, `${at(e, 230).height} m`);
  // the same on every side
  for (const [e, n] of [[196, 230], [230, 262], [230, 196]]) assert.equal(at(e, n).share, at(262, 230).share);
});

test('a lane is darker than a street', (t) => {
  const { at } = mapOf(t, [[200, 200, 220, 300], [224, 200, 244, 300], [264, 200, 284, 300]]);
  assert.ok(at(222, 250).share > 2 * at(254, 250).share);
});

test('tiles agree where they meet, also west of the origin and with a roof in the next square alone', (t) => {
  const { tiles, at } = mapOf(t, [[-20, 980, -4, 1020], [2000, 100, 2020, 140]]);
  assert.deepEqual(tiles, [[-1, 0], [0, 0], [1, 0], [2, 0], [-1, 1], [0, 1]]);
  for (const n of [970, 990, 998]) for (const e of [-2, 2]) assert.deepEqual(at(e, n, [0, 0]), at(e, n, [-1, 0]));
  assert.deepEqual(at(-10, 998, [-1, 1]), at(-10, 998, [-1, 0]));
  assert.ok(at(1998, 120).share > 0.2);
});
