import assert from 'node:assert/strict';
import test from 'node:test';
import { meanPower } from './perfetto.mjs';

const varint = (n) => { const out = []; do { out.push(n % 128 + (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n); return out; };
const number = (field, n) => [...varint(8 * field), ...varint(n)];
const bytes = (field, b) => [...varint(8 * field + 2), ...varint(b.length), ...b];
const rail = (index, name) => bytes(1, [...number(1, index), ...bytes(3, [...Buffer.from(name)])]);
const energy = (index, ms, uWs) => bytes(2, [...number(1, index), ...number(2, ms), ...number(3, uWs)]);
// with a time before and a session number after, as real ones have
const packet = (...inside) => bytes(1, [...number(8, 123), ...bytes(40, [...inside.flat(), ...number(3, 7)])]);

test('the mean power of each part, its rails added up', () => {
  const start = 1.7e12, trace = Uint8Array.from([
    ...packet(rail(0, 'GPU'), rail(1, 'CPU(BIG)'), rail(2, 'CPU(MID)'), rail(3, 'DDR'), rail(4, 'Display')),
    ...packet(energy(0, start, 5e9), energy(1, start, 100), energy(2, start, 0), energy(3, start, 0), energy(4, start, 0)),
    ...packet(energy(0, start + 1000, 5e9 + 1), energy(1, start + 1000, 200)),
    ...packet(energy(0, start + 2000, 5e9 + 3e6), energy(1, start + 2000, 1e6 + 100), energy(2, start + 2000, 4e6),
      energy(3, start + 2000, 1e6), energy(4, start + 2000, 9e6)),
  ]);
  assert.deepEqual(meanPower(trace), { GPU: 1500, CPU: 2500, memory: 500 });
});

test('a phone without the meters is told', () => {
  assert.throws(() => meanPower(Uint8Array.from(packet())), /no power meters/);
});
