import test from 'node:test';
import assert from 'node:assert/strict';
import { drawn, parse } from '../viewer/masts.js';

test('from afar only the thick bars of a chunk are left, and none in the end', () => {
  const widths = new Float32Array([0.7, 0.16, 0.16, 0.07, 0.028]);
  const counts = [0, 0.5, 1, 3, 10, 30].map((pixel) => drawn(widths, pixel));
  assert.deepEqual(counts, [5, 5, 4, 3, 1, 0]);
  assert.deepEqual([0, 0.05, 0.3, 1].map((pixel) => drawn(widths, pixel, true)), [5, 4, 1, 0]);
});

test("a file's bars, whatever its head's length", () => {
  for (const pad of [0, 4, 8]) {
    const text = JSON.stringify({ origin: [1, 2], bars: 2, colours: [[1, 2, 3]] });
    const head = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4 + pad));
    const file = Buffer.concat([Buffer.from('CMST'), Buffer.from(new Uint32Array([1, head.length]).buffer), head,
      Buffer.from(new Int32Array([100, 200, 300, 400, 500, 600]).buffer), Buffer.from(new Int16Array([1, 2, 3, -4, -5, -6]).buffer),
      Buffer.from(new Uint16Array([160, 28]).buffer), Buffer.from([0, 0])]);
    const { n, from, way, width } = parse(new Uint8Array(file).buffer);
    assert.deepEqual([n, from[3], way[3], width[1]], [2, 400, -4, 28]);
  }
});
