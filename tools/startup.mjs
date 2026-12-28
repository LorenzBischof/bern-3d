// How long the city takes to come up, and what it waits for: each run loads the page anew, cold
// (the browser's cache off) or warm (--warm, the cache from the run before), and says when the
// tileset came, the first tile, the buildings, the trees and the lamps were drawn, the first view was
// in and everything had loaded, what was downloaded (by kind, bytes as sent over the wire) and how long the main thread was busy.
//
//   nix develop -c node tools/startup.mjs URL --runs=3 --throttle=4g
//   node tools/startup.mjs URL --cdp=http://localhost:9222    # the front tab of a browser running already
//
// URL is the city's page, or one that places the city in its own scene and has window.bern3d as
// this one does (readiness.mjs).
// Without --gpu, Chrome draws in software: the order and the downloads are right, the
// times of the main thread are not. On a phone (`adb forward tcp:9222
// localabstract:chrome_devtools_remote`, and `adb reverse tcp:PORT tcp:PORT` for a local server),
// open the page in the browser's front tab first (`adb shell am start -a android.intent.action.VIEW
// -d URL`): a tab in the background draws nothing. A run that hasn't loaded after --timeout (300 s)
// makes it exit 1. --json=PATH writes every run; --profile=PATH
// takes a CPU profile of each run until loaded, saves it (PATH-1.cpuprofile, …, for DevTools) and
// says where the main thread's time went, by script and by function.
import { state } from './readiness.mjs';
import { writeFileSync } from 'node:fs';
import { openPage, sleep, throttle, unlessLost } from './chrome.mjs';
import { options, viewport } from './options.mjs';

const { files: [url], fail, runs = 3, warm, gpu, cdp, size, throttle: network, timeout = 300, json, profile } = options(
  'startup.mjs URL [--runs=3] [--warm] [--gpu | --cdp=URL] [--size=WxH] [--throttle=4g|3g] [--timeout=SECONDS] [--json=PATH] [--profile=PATH]');
if (!/^https?:/.test(url ?? '')) fail('no address');
const { send, on, evaluate, errors } = await openPage({ cdp, gpu, ...viewport(size) }, url);

// In the page from its first script on: the long tasks, and every 50 ms where the city is.
const PROBE = `(() => {
  const p = window.__startup = { long: [], marks: {} };
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) p.long.push([e.startTime, e.duration]); })
      .observe({ type: 'longtask', buffered: true });
  } catch {}
  let calm = null;
  const tick = () => {
    const t = performance.now(), m = p.marks, city = window.bern3d?.city;
    const sample = ${state};
    if (sample.city) {
      m.city ??= t;
      if (sample.tileset) m.tileset ??= t;
      if (sample.preview) m.firstTile ??= t;
      // the buildings drawn where the camera looks: a mesh of them over that point
      if (!m.buildings) for (const { engineData: { scene } } of city.tiles.visibleTiles) scene?.traverse((o) => {
        if (o.name !== 'city: buildings') return;
        o.geometry.boundingBox ?? o.geometry.computeBoundingBox();
        const { min, max } = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld), at = bern3d.controls.target;
        if (at.x >= min.x && at.x <= max.x && at.z >= min.z && at.z <= max.z) m.buildings = t;
      });
      // the first view in, which then sharpens (city.js)
      if (city.tiles.errorTarget <= 1) m.view ??= t;
      // the trees and lamps drawn, by the names of their meshes
      const drawn = (layer, name) => layer?.group.children.some((o) => o.visible && o.name.startsWith(name));
      if (drawn(city.trees, 'trees: ')) m.trees ??= t;
      if (drawn(city.lamps, 'lamps: ')) m.lamps ??= t;
      if (!sample.loaded) calm = null;
      else if (m.tileset) calm ??= t;
      // loaded once nothing has loaded for a second
      if (calm !== null && t - calm > 1000) m.loaded ??= calm;
      p.tiles = { ...city.tiles.stats, visibleTiles: city.tiles.visibleTiles.size };
    }
    if (!m.loaded) setTimeout(tick, 50);
  };
  tick();
})()`;
await send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE });
await send('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 });
if (network) await throttle(send, network);

let requests = new Map();
on('Network.requestWillBeSent', ({ requestId, request, timestamp, type }) => {
  if (!requests.has(requestId)) requests.set(requestId, { url: request.url, type, start: timestamp });
});
on('Network.responseReceived', ({ requestId, response }) => {
  const r = requests.get(requestId);
  if (r) Object.assign(r, { status: response.status, protocol: response.protocol });
});
on('Network.loadingFinished', ({ requestId, timestamp, encodedDataLength }) => {
  const r = requests.get(requestId);
  if (r) Object.assign(r, { end: timestamp, bytes: encodedDataLength });
});
on('Network.loadingFailed', ({ requestId, timestamp, errorText }) => {
  const r = requests.get(requestId);
  if (r) Object.assign(r, { end: timestamp, failed: errorText });
});

const kind = (u) => {
  const path = new URL(u).pathname;
  if (path.endsWith('.glb')) return 'tiles';
  if (/\.(js|mjs)$/.test(path)) return 'scripts';
  return path.split('/').pop() || 'page';
};
const s = (ms) => (Number.isFinite(ms) ? (ms / 1000).toFixed(2) : '–');
const mb = (b) => (b / 1e6).toFixed(2);

// Self time by script and by function, from a profile's samples up to `until` (ms of the page).
function summarise(p, until) {
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const fn = new Map(), file = new Map();
  let t = 0, total = 0;
  p.samples.forEach((id, i) => {
    t += p.timeDeltas[i] / 1000;
    const { callFrame: c } = byId.get(id);
    // (the profile starts just before the page is asked for, close enough to the page's own clock)
    if (t > until || c.functionName === '(idle)') return;
    const dt = (p.timeDeltas[i + 1] ?? 0) / 1000;
    const script = c.url ? c.url.replace(/^https?:\/\/[^/]+\//, '').replace(/\?.*$/, '') : `(${c.functionName || 'native'})`;
    const name = `${c.functionName || '(anonymous)'}  ${script}:${c.lineNumber + 1}`;
    fn.set(name, (fn.get(name) ?? 0) + dt);
    file.set(script, (file.get(script) ?? 0) + dt);
    total += dt;
  });
  const top = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `    ${s(v).padStart(6)} s  ${k}`).join('\n');
  console.log(`  busy ${s(total)} s until loaded; by script:\n${top(file, 10)}\n  by function (self):\n${top(fn, 25)}`);
}
const results = [];
if (!warm) await send('Network.setCacheDisabled', { cacheDisabled: true });
for (let run = 0; run < Number(runs) + (warm ? 1 : 0); run++) {
  // a warm run needs the run before it to have filled the cache
  const counted = !warm || run > 0;
  requests = new Map();
  errors.length = 0;
  const target = new URL(url);
  target.searchParams.set('startup', `${Date.now()}`);
  if (profile && counted) {
    await send('Profiler.enable');
    await send('Profiler.setSamplingInterval', { interval: 500 });
    await send('Profiler.start');
  }
  await send('Page.navigate', { url: target.href });
  const began = Date.now();
  let state = null;
  while (Date.now() - began < 1000 * timeout) {
    await sleep(500);
    state = await evaluate(`window.__startup && { marks: window.__startup.marks, long: window.__startup.long, tiles: window.__startup.tiles,
      page: Object.fromEntries(performance.getEntriesByType('mark').map((e) => [e.name, e.startTime])) }`, 1000 * timeout).catch(unlessLost(null));
    if (state?.marks.loaded) break;
  }
  if (!state?.marks.loaded) console.log(`run ${run + 1}: STILL LOADING after ${timeout} s`, state?.tiles ?? '');
  if (!counted) continue;
  if (profile) {
    const { profile: p } = await send('Profiler.stop');
    writeFileSync(`${profile}-${results.length + 1}.cpuprofile`, JSON.stringify(p));
    summarise(p, state?.marks.loaded ?? Infinity);
  }
  const all = [...requests.values()].filter((r) => r.end);
  // CDP's timestamps are seconds on a clock of their own: count from the page's own request
  const doc = [...requests.values()].find((r) => r.type === 'Document');
  const t0 = doc?.start ?? Math.min(...all.map((r) => r.start));
  const byKind = {};
  for (const r of all) {
    const k = byKind[kind(r.url)] ??= { n: 0, bytes: 0, first: Infinity, last: 0 };
    k.n++;
    k.bytes += r.bytes ?? 0;
    k.first = Math.min(k.first, (r.start - t0) * 1000);
    k.last = Math.max(k.last, (r.end - t0) * 1000);
  }
  const m = state?.marks ?? {}, lost = all.filter((r) => r.failed);
  const until = m.loaded ?? Infinity;
  const busy = (state?.long ?? []).filter(([t]) => t < until).reduce((sum, [, d]) => sum + d, 0);
  const result = { run: results.length + 1, marks: m, page: state?.page, longTasksMs: busy, tiles: state?.tiles, byKind,
    requests: all.length, bytes: all.reduce((sum, r) => sum + (r.bytes ?? 0), 0),
    protocols: [...new Set(all.map((r) => r.protocol).filter(Boolean))], errors: [...errors],
    list: all.map((r) => ({ url: r.url, status: r.status, failed: r.failed, start: (r.start - t0) * 1000, end: (r.end - t0) * 1000, bytes: r.bytes })) };
  results.push(result);
  console.log(`run ${result.run}: city made ${s(m.city)}, tileset ${s(m.tileset)}, first tile ${s(m.firstTile)}, buildings ${s(m.buildings)}, `
    + `trees ${s(m.trees)}, lamps ${s(m.lamps)}, view ${s(m.view)}, loaded ${s(m.loaded)} s; ${all.length} requests${lost.length ? ` (${lost.length} failed, the first ${lost[0].url}: ${lost[0].failed})` : ''}, ${mb(result.bytes)} MB, main thread in long tasks ${s(busy)} s`
    + `${errors.length ? `; ${errors.length} errors, the first: ${errors[0].split('\n')[0]}` : ''}`);
  // the page's own marks (performance.mark), such as the steps of its start
  if (Object.keys(state?.page ?? {}).length) console.log(`  marks: ${Object.entries(state.page).map(([k, t]) => `${k} ${s(t)}`).join(', ')}`);
  for (const [k, v] of Object.entries(byKind).sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 12)) {
    console.log(`  ${k.padEnd(28)} ${String(v.n).padStart(4)} × ${mb(v.bytes).padStart(6)} MB  ${s(v.first)}–${s(v.last)} s`);
  }
}

const median = (xs) => {
  const a = xs.filter(Number.isFinite).sort((x, y) => x - y);
  return a.length ? (a.length % 2 ? a[a.length >> 1] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : NaN;
};
if (results.length > 1) {
  const med = (k) => s(median(results.map((r) => r.marks[k])));
  console.log(`median of ${results.length} ${warm ? 'warm' : 'cold'} runs: `
    + `tileset ${med('tileset')}, first tile ${med('firstTile')}, buildings ${med('buildings')}, trees ${med('trees')}, lamps ${med('lamps')}, view ${med('view')}, loaded ${med('loaded')} s, `
    + `long tasks ${s(median(results.map((r) => r.longTasksMs)))} s, ${mb(median(results.map((r) => r.bytes)))} MB`);
}
if (json) writeFileSync(json, JSON.stringify(results, null, 1));
process.exit(results.every((r) => r.marks.loaded) ? 0 : 1);
