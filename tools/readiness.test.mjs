import assert from 'node:assert/strict';
import test from 'node:test';
import { connect } from './chrome.mjs';
import { readiness, waitLoaded } from './readiness.mjs';

test('preview, loaded and motion are distinct', () => {
  const bern3d = { city: { tiles: { root: {}, visibleTiles: new Set([1]) } }, loading: true };
  assert.equal(readiness({ bern3d }).preview, true);
  assert.equal(readiness({ bern3d }).loaded, false);
  bern3d.loading = false;
  assert.equal(readiness({ bern3d }).loaded, true);
  assert.equal(readiness({}).loaded, false);
});

const IN = { city: true, loaded: true, vehicles: true };
// a page that answers with these samples in turn, null for one that fails, then with the last again
const page = (samples, errors = []) => ({ errors, evaluate: async () => {
  const sample = samples.length > 1 ? samples.shift() : samples[0];
  if (!sample) throw new Error('Execution context was destroyed.');
  return sample;
} });

test('a new batch interrupts the quiet interval', async () => {
  const samples = [IN, { ...IN, loaded: false }, IN, IN, 'left'];
  assert.ok(await waitLoaded(page(samples), 1000, 2, 1));
  assert.deepEqual(samples, ['left']);
});

test('the vehicles are waited for', async () => {
  const samples = [{ ...IN, vehicles: false }, { ...IN, vehicles: false }, IN, 'left'];
  assert.ok(await waitLoaded(page(samples), 1000, 1, 1));
  assert.deepEqual(samples, ['left']);
});

test('a page whose city was there is slow, one without says what it logged', async () => {
  assert.equal(await waitLoaded(page([{ city: true }, null]), 30, 1, 1), false);
  await assert.rejects(waitLoaded(page([null], ['no WebGL']), 30, 1, 1), /No city after 0 s, the first error: no WebGL/);
});

// A browser that answers the calls connect makes, and then nothing.
async function silentBrowser(t) {
  const sockets = [];
  t.mock.method(globalThis, 'fetch', async () => ({ json: async () => [{ type: 'page', url: '', webSocketDebuggerUrl: 'ws://x' }] }));
  const { WebSocket } = globalThis;
  t.after(() => { globalThis.WebSocket = WebSocket; });
  globalThis.WebSocket = class {
    constructor() { sockets.push(this); setImmediate(() => this.onopen()); }
    send(text) {
      const { id, method } = JSON.parse(text);
      if (method.endsWith('.enable')) setImmediate(() => this.onmessage({ data: JSON.stringify({ id, result: {} }) }));
    }
  };
  return { page: await connect('http://x'), socket: sockets[0] };
}

test('a page that stops answering ends the wait in time', async (t) => {
  const { page } = await silentBrowser(t);
  await assert.rejects(waitLoaded(page, 50, 1, 1), /No city/);
});

test('a crash ends the wait at once, and every later call', async (t) => {
  const { page, socket } = await silentBrowser(t);
  const waiting = assert.rejects(waitLoaded(page, 60000, 1, 1), /the page crashed/);
  setTimeout(() => socket.onmessage({ data: JSON.stringify({ method: 'Inspector.targetCrashed', params: {} }) }), 20);
  await waiting;
  await assert.rejects(page.evaluate('1'), /the page crashed/);
});

test('a connection that closes fails what waits for it', async (t) => {
  const { page, socket } = await silentBrowser(t);
  const waiting = assert.rejects(page.send('Page.captureScreenshot'), /Chrome is gone/);
  socket.onclose();
  await waiting;
});
