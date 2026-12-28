import test from 'node:test';
import assert from 'node:assert/strict';
import { CYCLE, lights } from '../viewer/signals.js';

const seconds = Array.from({ length: CYCLE }, (_, t) => t);
const moving = (l) => l.green || (l.yellow && !l.red);

test('the two streets of a junction never go at once', () => {
  for (const t of seconds) assert.ok(!(moving(lights(t)) && moving(lights(t, { second: true }))), `at ${t} s`);
});

test('who walks across a street goes only while it has red', () => {
  for (const second of [false, true]) for (const t of seconds) {
    if (moving(lights(t, { foot: true, second }))) assert.ok(lights(t, { second }).red, `at ${t} s`);
  }
});

test('the lights follow each other as in the manual', () => {
  const order = (options) => seconds.map((t) => Object.entries(lights(t, options)).filter(([, on]) => on).map(([name]) => name).sort().join('+'))
    .filter((state, k, all) => state !== all.at(k - 1));
  assert.deepEqual(order({}), ['green', 'yellow', 'red', 'red+yellow']);
  assert.deepEqual(order({ foot: true }), ['green', 'yellow', 'red']);   // red as the cycle begins and ends
});
