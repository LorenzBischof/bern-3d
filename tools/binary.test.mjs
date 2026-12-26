// build/binary.mjs: the heads of the tiles' binary files (rails.bin, transit.bin), round trips and
// files that are not what they claim.
import assert from 'node:assert/strict';
import test from 'node:test';
import { copy, readHead, writeHead } from '../build/binary.mjs';

const ORIGIN = [2600000, 1200000];

// a file as the readers see it: a head, then a Uint32Array and an Int32Array
function file(head, first = new Uint32Array([0, 2, 5]), points = new Int32Array([-1, 2, -300000, 4, 5, 6])) {
  return Buffer.concat([writeHead('TEST', 3, head), Buffer.from(first.buffer), Buffer.from(points.buffer)]);
}

test('a head is the magic, the version and the length, then JSON padded with spaces to 4 bytes', () => {
  for (let extra = 0; extra < 8; extra++) {
    const head = { origin: ORIGIN, name: 'x'.repeat(extra) }, json = JSON.stringify(head), out = writeHead('CRAL', 7, head);
    assert.equal(out.length % 4, 0);
    assert.equal(out.subarray(0, 4).toString('latin1'), 'CRAL');
    assert.equal(out.readUInt32LE(4), 7);
    const length = out.readUInt32LE(8);
    assert.equal(length, out.length - 12);
    assert.ok(length - json.length < 4);
    assert.equal(out.subarray(12).toString(), json + ' '.repeat(length - json.length));
  }
});

test('the length counts bytes, not characters', () => {
  const head = { origin: ORIGIN, name: 'äöü €' }, out = writeHead('CRAL', 1, head);
  assert.equal(out.readUInt32LE(8) % 4, 0);
  assert.ok(out.readUInt32LE(8) >= Buffer.byteLength(JSON.stringify(head)));
  assert.deepEqual(readHead(out, 'CRAL', 1, ORIGIN).head, head);
});

test('a head and its arrays come back as they were written', () => {
  const head = { origin: ORIGIN, lines: 2, points: 2, kinds: ['rail', 'road'] }, buffer = file(head);
  const { head: back, at } = readHead(buffer, 'TEST', 3, ORIGIN);
  assert.deepEqual(back, head);
  assert.equal(at, writeHead('TEST', 3, head).length);
  assert.equal(at % 4, 0);
  const first = copy(Uint32Array, buffer, at, 3), points = copy(Int32Array, buffer, at + 12, 6);
  assert.deepEqual([...first], [0, 2, 5]);
  assert.deepEqual([...points], [-1, 2, -300000, 4, 5, 6]);
});

test('copy reads from a buffer at any offset in its memory, and owns what it returns', () => {
  const inner = file({ origin: ORIGIN });
  for (let shift = 0; shift < 4; shift++) {
    // the file at an offset that isn't a multiple of 4, as a Buffer from Node's pool can be
    const big = Buffer.alloc(inner.length + shift + 3, 0xee), buffer = big.subarray(shift, shift + inner.length);
    inner.copy(buffer);
    const { at } = readHead(buffer, 'TEST', 3, ORIGIN), points = copy(Int32Array, buffer, at + 12, 6);
    assert.deepEqual([...points], [-1, 2, -300000, 4, 5, 6]);
    assert.equal(points.buffer.byteLength, 24);
    buffer.fill(0);
    assert.equal(points[2], -300000);
  }
});

test('a head with no fields but the origin, and arrays of no elements', () => {
  const buffer = file({ origin: ORIGIN }, new Uint32Array(0), new Int32Array(0)), { head, at } = readHead(buffer, 'TEST', 3, ORIGIN);
  assert.deepEqual(head, { origin: ORIGIN });
  assert.equal(at, buffer.length);
  assert.equal(copy(Int32Array, buffer, at, 0).length, 0);
});

test('another magic, version or origin is refused', () => {
  const buffer = file({ origin: ORIGIN });
  assert.throws(() => readHead(buffer, 'CRAL', 3, ORIGIN), /not a CRAL file of version 3/);
  assert.throws(() => readHead(buffer, 'TEST', 1, ORIGIN), /not a TEST file of version 1/);
  assert.throws(() => readHead(buffer, 'TEST', 3, [ORIGIN[0] + 1, ORIGIN[1]]), /another origin/);
  assert.throws(() => readHead(buffer, 'TEST', 3, [ORIGIN[0], ORIGIN[1] - 1]), /another origin/);
});

test('a file cut off in its head, or with a broken head, is refused', () => {
  const buffer = file({ origin: ORIGIN, name: 'abcdefgh' }), length = buffer.readUInt32LE(8);
  for (const end of [0, 3, 4, 7, 8, 11, 12, 20, 12 + length - 8]) {
    assert.throws(() => readHead(buffer.subarray(0, end), 'TEST', 3, ORIGIN), undefined, `cut off at ${end} bytes`);
  }
  const broken = Buffer.from(buffer);
  broken.write('}', 12);
  assert.throws(() => readHead(broken, 'TEST', 3, ORIGIN), SyntaxError);
  const noOrigin = writeHead('TEST', 3, { lines: 0 });
  assert.throws(() => readHead(noOrigin, 'TEST', 3, ORIGIN));
});
