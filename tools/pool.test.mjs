// build/pool.mjs: jobs come back in the order of their inputs, few large ones are sent ahead, and a worker that fails stops the build.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { TilePool } from '../build/pool.mjs';

// a worker that doubles numbers, is busy for as many ms, fails, or exits
const worker = `data:text/javascript,${encodeURIComponent(`
  import { parentPort } from 'node:worker_threads';
  parentPort.on('message', ([kind, inputs]) => {
    if (kind === 'fail') throw new Error('no such tile');
    if (kind === 'exit') process.exit(inputs[0]);
    if (kind === 'wait') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, inputs[0]);
    parentPort.postMessage(inputs.map((x) => 2 * x));
  });`)}`;
function pool(t, size) {
  const made = new TilePool(size, {}, worker);
  t.after(() => made.close());
  return made;
}

test('each job gives its own tiles, in order', async (t) => {
  const p = pool(t, 2);
  const jobs = [p.make('wait', [30]), p.make('double', [1, 2]), p.make('double', [3]), p.make('double', [])];
  assert.deepEqual(await Promise.all(jobs), [[60], [2, 4], [6], []]);
});

test('room() waits while every worker has a job to go on with', async (t) => {
  const p = pool(t, 2);
  let most = 0;
  const jobs = [];
  for (let i = 0; i < 12; i++) {
    await p.room();
    jobs.push(p.make('wait', [5]));
    most = Math.max(most, ...p.workers.map((w) => w.jobs.length));
  }
  await Promise.all(jobs);
  assert.equal(most, 2);
});

test('a worker that fails stops the build', () => {
  const pool = JSON.stringify(new URL('../build/pool.mjs', import.meta.url).href);
  const { status, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const { TilePool } = await import(${pool}); await new TilePool(2, {}, ${JSON.stringify(worker)}).make('fail', [1]);`], { encoding: 'utf8' });
  assert.equal(status, 1);
  assert.match(stderr, /no such tile/);
});

test('a worker that exits unexpectedly rejects pending jobs instead of hanging', async (t) => {
  const p = pool(t, 1);
  await assert.rejects(p.make('exit', [1]), /worker exited with code 1/);
  await assert.rejects(p.make('double', [1]), /worker exited with code 1/);
});
