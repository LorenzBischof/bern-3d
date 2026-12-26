// build/shadows.mjs: the roofs' heights for the sun's shadows, with and without buildings.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { writeShadows } from '../build/shadows.mjs';
import { jsonHeader } from '../viewer/layer.js';

const ORIGIN = [2600000, 1200000];

// the files written for these buildings, and heights.bin as the viewer reads it
function written(t, buildings) {
  const out = mkdtempSync(join(tmpdir(), 'bern-3d-shadows-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  writeShadows(out, buildings, null, ORIGIN);
  const data = Uint8Array.from(gunzipSync(readFileSync(join(out, 'shadows', 'heights.bin.gz'))));
  const { head, at } = jsonHeader(data.buffer, 'CSUN', 'heights');
  return { files: readdirSync(join(out, 'shadows')).sort(), head, heights: data.subarray(at) };
}

test('a roof has its height in the cells it covers', (t) => {
  // a flat roof of 40 m a side, 550 m above the sea (x east, y up, z south)
  const roof = { position: Float32Array.of(100, 550, -100, 140, 550, -100, 140, 550, -140, 100, 550, -140), index: Uint32Array.of(0, 1, 2, 0, 2, 3) };
  const { files, head, heights } = written(t, [roof]);
  assert.deepEqual(files, ['2600-1200.bin.gz', 'heights.bin.gz']);
  assert.deepEqual(head.squares, ['2600-1200']);
  assert.deepEqual(head.size, [125, 125]);
  assert.equal(heights.length, 2 * 125 * 125);
  const at = 2 * (14 * 125 + 14), height = head.floor + (heights[at] * 256 + heights[at + 1]) / 65535 * head.span;
  assert.ok(Math.abs(height - 550) < 0.01, `${height} m`);
  assert.equal(heights[0] + heights[1], 0);
});

test('without buildings there is one cell of no height, and no squares', (t) => {
  const { files, head, heights } = written(t, []);
  assert.deepEqual(files, ['heights.bin.gz']);
  assert.deepEqual(head.squares, []);
  assert.deepEqual(head.size, [1, 1]);
  assert.deepEqual([...heights], [0, 0]);
  assert.ok(head.corner.every(Number.isFinite));
});
