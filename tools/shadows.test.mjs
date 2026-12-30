// build/shadows.mjs: the roofs' heights for the sun's shadows, with and without buildings.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { writeShadows } from '../build/shadows.mjs';
import { readHeights } from '../viewer/sun.js';

const ORIGIN = [2600000, 1200000];

// heights.bin written for these buildings, as the viewer reads it
function written(t, buildings) {
  const out = mkdtempSync(join(tmpdir(), 'bern-3d-shadows-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  writeShadows(out, buildings, ORIGIN);
  assert.deepEqual(readdirSync(join(out, 'shadows')), ['heights.bin.gz']);
  const { buffer } = Uint8Array.from(gunzipSync(readFileSync(join(out, 'shadows', 'heights.bin.gz'))));
  return readHeights(buffer);
}

test('a roof has its height in the cells it covers, also across tiles', (t) => {
  // a flat roof of 40 m a side, 550 m above the sea (x east, y up, z south), over the border at 500 m east, and a wall of 20 m
  const roof = { position: Float32Array.of(480, 550, -100, 520, 550, -100, 520, 550, -140, 480, 550, -140, 480, 530, -100), index: Uint32Array.of(0, 1, 2, 0, 2, 3, 0, 4, 1) };
  const { head, heights } = written(t, [roof]);
  // and the tiles its shadow may lie in, a tile's length each way
  assert.deepEqual(head.tiles, [-1, 0, 1].flatMap((n) => [-1, 0, 1, 2].map((e) => [e, n])));
  const cells = new Uint16Array(500 * 300);
  heights(cells, 500, 300, 0, 0);
  const at = (e, n) => cells[(n >> 1) * 500 + (e >> 1)];
  assert.equal(cells.filter(Boolean).length, 20 * 20);
  for (const [e, n] of [[480, 100], [499, 120], [500, 120], [518, 138]]) {
    const height = head.floor + (at(e, n) >> 4) / 4095 * head.span;
    assert.ok(Math.abs(height - 550) < 0.06, `${height} m`);
    assert.equal((at(e, n) & 15) * head.reach, 40);   // the wall and what the ground may fall, in whole steps
  }
  assert.equal(at(476, 120), 0);
  assert.equal(at(522, 120), 0);
  // a part that starts within a tile and within the roof
  const part = new Uint16Array(10 * 10);
  heights(part, 10, 10, 245, 45);
  assert.equal(part[5 * 10 + 9], at(508, 100));
  assert.equal(part[4 * 10 + 9], 0);
  assert.ok(part[5 * 10] > 0);
});

test('without buildings there are no tiles', (t) => {
  assert.deepEqual(written(t, []).head.tiles, []);
});
