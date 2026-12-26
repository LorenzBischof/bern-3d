import assert from 'node:assert/strict';
import test from 'node:test';
import { options } from './options.mjs';

const USAGE = 'x.mjs URL [NAME=HASH ...] [--runs=3] [--gpu]';

test('a tool takes the options its usage names', () => {
  const { files, runs, gpu } = options(USAGE, ['http://localhost/', '--runs=5', '--gpu', 'street=cam=1&hold']);
  assert.deepEqual(files, ['http://localhost/', 'street=cam=1&hold']);
  assert.equal(runs, '5');
  assert.equal(gpu, true);
});

test('a mistyped option, or one with its value missing or too many, is refused', (t) => {
  t.mock.method(console, 'error', () => {});
  const exit = t.mock.method(process, 'exit', () => {});
  for (const wrong of ['--gup', '--runs', '--runs=', '--gpu=1', '--']) options(USAGE, [wrong]);
  assert.deepEqual(exit.mock.calls.map((c) => c.arguments[0]), [2, 2, 2, 2, 2]);
});
