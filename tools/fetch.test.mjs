import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchAgain } from '../viewer/fetch.js';

// A clock that jumps to the next timer. Replies are taken in turn, the last one again and again.
let clock = 1e6;
function server(t, ...replies) {
  const timers = [], asked = [];
  t.mock.method(performance, 'now', () => clock);
  t.mock.method(globalThis, 'setTimeout', (run, ms) => { timers.push([clock + ms, run]); });
  t.mock.method(globalThis, 'fetch', async (url) => {
    asked.push(clock);
    const reply = replies.length > 1 ? replies.shift() : replies[0];
    if (reply instanceof Error) throw reply;
    return new Response(reply === 200 ? 'tile' : '', { status: reply });
  });
  const began = clock += 1e6;
  return async (...requests) => {
    let done = false;
    const all = Promise.allSettled(requests.map((r) => r())).finally(() => { done = true; });
    for (;;) {
      await new Promise(setImmediate);
      if (done) return { results: await all, asked: asked.map((at) => (at - began) / 1000) };
      timers.sort((a, b) => a[0] - b[0]);
      const [at, run] = timers.shift();
      clock = Math.max(clock, at);
      run();
    }
  };
}
const dropped = new TypeError('Failed to fetch');

test('a dropped connection is tried again, also while the body comes in', async t => {
  const run = server(t, dropped, 503, 200);
  let reads = 0, retries = 0;
  const { results: [{ value }], asked } = await run(() => fetchAgain('a', {}, async (r) => {
    if (++reads === 1) throw dropped;
    return r.text();
  }, () => { retries++; }));
  assert.equal(retries, 3);
  assert.equal(value, 'tile');
  assert.deepEqual(asked, [0, 1, 3, 7]);
});

test('a connection that stays away fails after a minute and a half', async t => {
  const { results: [{ reason }], asked } = await server(t, dropped)(() => fetchAgain('a'));
  assert.equal(reason, dropped);
  assert.deepEqual(asked, [0, 1, 3, 7, 15, 31, 61, 91]);
});

test('requests refused together wait together', async t => {
  const { results, asked } = await server(t, 429, 429, 429, 200)(() => fetchAgain('a'), () => fetchAgain('b'));
  assert.deepEqual(results.map(({ value }) => value.status), [200, 200]);
  assert.deepEqual(asked, [0, 0, 5, 15, 15]);
});

test('a refusal that goes on is given back after six tries', async t => {
  const { results: [{ value }], asked } = await server(t, 429)(() => fetchAgain('a'));
  assert.equal(value.status, 429);
  assert.deepEqual(asked, [0, 5, 15, 35, 75, 135]);
});

test('a missing file and an aborted request are not tried again', async t => {
  const missing = await server(t, 404)(() => fetchAgain('a'));
  assert.equal(missing.results[0].value.status, 404);
  assert.equal(missing.asked.length, 1);
  t.mock.restoreAll();
  const abort = new DOMException('stopped', 'AbortError');
  const stopped = await server(t, abort)(() => fetchAgain('a'));
  assert.equal(stopped.results[0].reason, abort);
  assert.equal(stopped.asked.length, 1);
});
