import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import * as constants from '3d-tiles-renderer';
import { bern, startTime } from '../viewer/clock.js';
import { createWeather, falling, PRESETS } from '../viewer/weather.js';
import { retryFailedTiles } from '../viewer/retry.js';
import { onceNeeded } from '../viewer/layer.js';

test('a link stays on Bern time across both clock changes, including near midnight', () => {
  for (const date of ['2026-03-29', '2026-10-25']) {
    for (const hour of ['00', '12']) {
      const opened = Date.parse(`${date}T${hour}:00:00.123Z`);
      for (const time of ['00:10', '01:30', '03:30', '23:55']) {
        const [h, m] = time.split(':').map(Number);
        assert.deepEqual(bern(new Date(startTime(opened, time))), { date, seconds: h * 3600 + m * 60 });
      }
      assert.equal(startTime(opened, '24:00'), opened);
    }
  }
  for (const hour of ['00', '12']) {
    const ms = startTime(Date.parse(`2026-03-29T${hour}:00Z`), '02:30');
    assert.equal(bern(new Date(ms)).seconds, 3.5 * 3600);
  }
});

test('a link can fix the date, with or without a time', () => {
  const opened = Date.parse('2026-12-26T23:30:00.123Z');   // the 27th in Bern
  for (const date of ['2026-03-29', '2026-07-01', '2027-01-01']) {
    assert.deepEqual(bern(new Date(startTime(opened, '10:30', date))), { date, seconds: 10.5 * 3600 });
    assert.deepEqual(bern(new Date(startTime(opened, null, date))), { date, seconds: 1800 });
  }
  assert.equal(startTime(opened, null, 'yesterday'), opened);
});

test('a failed weather request is retried on the next minute', async t => {
  const now = Date.parse('2026-12-26T12:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  t.mock.method(console, 'warn', () => {});
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    if (Date.now() === now) throw Error('offline');
    return { ok: true, json: async () => ({ hourly: { time: [now / 1000, now / 1000 + 3600],
      precipitation: [0, 2], snowfall: [], wind_speed_10m: [], wind_direction_10m: [] } }) };
  });
  const weather = createWeather({}, () => {});
  assert.equal(weather.at(now), null);
  await new Promise(setImmediate);
  weather.at(now);
  assert.equal(fetch.mock.callCount(), 1);
  t.mock.timers.tick(60000);
  weather.at(Date.now());
  await new Promise(setImmediate);
  assert.equal(weather.at(Date.now()).precipitation, 2);
});

test('snow counts by the water it holds', () => {
  assert.deepEqual(falling({ precipitation: 1, snowfall: 0.7 }), ['snow', 0.7]);
  assert.deepEqual(falling({ precipitation: 1, snowfall: 0.42 }), ['snow', 0.42]);
  const [what, rain] = falling({ precipitation: 1, snowfall: 0.28 });
  assert.equal(what, 'rain');
  assert.ok(Math.abs(rain - 0.6) < 1e-9);
  assert.deepEqual(falling({ precipitation: 3, snowfall: 0 }), ['rain', 3]);
  assert.deepEqual(falling({ precipitation: 0.04, snowfall: 0.028 }), [null, 0]);
  assert.equal(falling(PRESETS.snow)[0], 'snow');
  assert.ok(Math.abs(PRESETS.snow.snowfall / 0.7 - PRESETS.snow.precipitation) < 0.1);
});

test('a weather reply without hourly values is asked for again only after a pause', async t => {
  const now = Date.parse('2026-12-26T12:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const warn = t.mock.method(console, 'warn', () => {}), onChange = t.mock.fn();
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({}) }));
  const weather = createWeather({}, onChange);
  for (let i = 0; i < 3; i++) {
    assert.equal(weather.at(now), null);
    await new Promise(setImmediate);
  }
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(onChange.mock.callCount(), 0);
  assert.match(warn.mock.calls[0].arguments[0], /no hourly values/);
  t.mock.timers.tick(60000);
  weather.at(now);
  assert.equal(fetch.mock.callCount(), 2);
});

test('an error in what the weather changes keeps the weather', async t => {
  const now = Date.parse('2026-12-26T12:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ hourly: {
    time: [now / 1000, now / 1000 + 3600], precipitation: [0, 2], snowfall: [], wind_speed_10m: [], wind_direction_10m: [] } }) }));
  const logged = t.mock.method(console, 'error', () => {});
  const weather = createWeather({}, () => { throw Error('drawing failed'); });
  weather.at(now);
  await new Promise(setImmediate);
  assert.equal(logged.mock.calls[0].arguments[0].message, 'drawing failed');
  assert.equal(weather.at(now).precipitation, 2);
  assert.equal(fetch.mock.callCount(), 1);
});

test('a burst of tile errors schedules one retry and evicts only failed tiles', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const failed = { internal: { loadingState: -1 } };
  const removed = [], invalidate = t.mock.fn();
  const tiles = Object.assign(new EventTarget(), {
    rootLoadingState: -1, stats: { failed: 1 },
    traverse: visit => [failed, {}, { internal: { loadingState: 0 } }].forEach(visit),
    lruCache: { remove: tile => removed.push(tile) },
  });
  const retry = retryFailedTiles(tiles, invalidate);
  assert.ok(retry.pending);
  tiles.dispatchEvent(new Event('load-error'));
  tiles.dispatchEvent(new Event('load-error'));
  t.mock.timers.tick(5000);
  assert.deepEqual(removed, [failed]);
  assert.equal(tiles.stats.failed, 0);
  assert.equal(tiles.rootLoadingState, 0);
  assert.equal(invalidate.mock.callCount(), 1);
});

test('failed tiles count as loading until they have failed a third time', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tiles = Object.assign(new EventTarget(), {
    stats: { failed: 0 }, traverse: () => {}, lruCache: { remove: () => {} },   // the cache has dropped them itself
  });
  const fail = () => { tiles.stats.failed++; tiles.dispatchEvent(new Event('load-error')); };
  const retry = retryFailedTiles(tiles, () => {});
  assert.ok(!retry.pending);
  for (const wait of [5000, 10000]) {
    fail();
    assert.ok(retry.pending);
    t.mock.timers.tick(wait);
    assert.equal(tiles.stats.failed, 0);
  }
  fail();
  assert.ok(!retry.pending);
  t.mock.timers.tick(20000);
  tiles.dispatchEvent(new Event('tiles-load-end'));
  fail();
  assert.ok(retry.pending);
});

test('the embedding guide\'s build of 3d-tiles-renderer exports what the viewer imports', async () => {
  const root = new URL('../', import.meta.url), read = path => readFileSync(new URL(path, root), 'utf8');
  const { imports } = JSON.parse(read('docs/embedding.md').match(/<script type="importmap">([^]*?)<\/script>/)[1]);
  const file = imports['3d-tiles-renderer'].replace(/^.*\/3d-tiles-renderer@[^/]+\//, 'node_modules/3d-tiles-renderer/');
  const built = await import(new URL(file, root));
  for (const name of readdirSync(new URL('viewer/', root)).filter(name => name.endsWith('.js'))) {
    for (const [, names] of read(`viewer/${name}`).matchAll(/import \{([^}]*)\} from '3d-tiles-renderer'/g)) {
      for (const wanted of names.split(',')) assert.ok(wanted.trim() in built, `${wanted.trim()} in ${name}`);
    }
  }
  assert.equal(Number(read('viewer/city.js').match(/^const FAILED = (-?\d+);/m)[1]), constants.FAILED);
});

test('onceNeeded isolates stale requests after forget()', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const pending = [];
  const loader = onceNeeded('test', () => new Promise((resolve, reject) => pending.push({ resolve, reject })), () => {});
  loader.need();
  assert.equal(loader.waiting, true);
  loader.forget();
  loader.need();
  assert.equal(loader.waiting, true);
  assert.equal(pending.length, 2);
  // Stale first request failing must not clear waiting for the active replacement
  pending[0].reject(new Error('stale'));
  await new Promise(setImmediate);
  assert.equal(loader.waiting, true);
  pending[1].resolve();
  await new Promise(setImmediate);
  assert.equal(loader.waiting, false);
});
