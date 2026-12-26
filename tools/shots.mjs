// Pictures of the city from headless Chrome, for looking at a change or comparing two versions:
// each view is loaded fresh, and its picture taken once every tile it needs has loaded.
//
//   nix develop -c node tools/shots.mjs --serve=public OUT_DIR [NAME=HASH ...]
//   nix develop -c node tools/shots.mjs http://localhost:8000/ OUT_DIR ...
//
// NAME=HASH is a view: what goes after # in the address (docs/links.md), for example
// street='cam=1330,60,290,1140,10,345&time=12:00&weather=none&transit=off'. Without any, the
// views in VIEWS. --serve serves a built site (docs/development.md, "Building") on a free port while it runs.
//
// It draws in software (SwiftShader) unless --gpu is given: slower, but it works on a machine
// without a GPU, such as a CI runner. A view takes minutes so. The sun, the water and the vehicles
// stop for a shot with hold, as in the default views. For a phone use --cdp as in startup.mjs.
// --frames=N exercises the controls after the shot. Software counts draws without timing.
// Every picture is taken, also of a view that hasn't loaded after --timeout (900 s) or logs errors,
// but then it exits 1. --json=PATH writes how each view went: { name, ready, seconds, errors }.
// $CHROME names the browser (default: chromium). Needs Node 22 or later, for WebSocket.
import { waitLoaded } from './readiness.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openPage, rendererOf, serve, sleep } from './chrome.mjs';
import { options, viewport } from './options.mjs';

const VIEWS = {
  start: 'time=12:00&weather=none&transit=off&hold',
  street: 'cam=1330,60,290,1140,10,345&time=12:00&weather=none&transit=off&hold',
  above: 'cam=600,4000,3600,600,0,-600&time=12:00&weather=none&transit=off&hold',
};

// Run in the page, after the screenshot, at the browser’s normal frame rate.
async function measure(count, replay) {
  const { renderer: { info }, invalidate, controls, city } = bern3d;
  const reset = info.autoReset;
  const frame = () => new Promise(resolve => { invalidate(); requestAnimationFrame(resolve); });
  const results = [];
  if (replay) controls.saveState();
  await frame();
  info.autoReset = false;
  async function run(prefix) {
    for (const motion of ['still', 'rotate', 'zoom in', 'zoom out']) {
      info.reset();
      const times = [];
      let loading = 0, last = performance.now();
      for (let i = 0; i < count; i++) {
        if (motion === 'rotate') controls.rotateLeft(Math.PI / (2 * count));
        if (motion === 'zoom in') controls.dollyIn(0.125 ** (1 / count));
        if (motion === 'zoom out') controls.dollyOut(0.125 ** (1 / count));
        await frame();
        if (city.loading) loading++;
        const now = performance.now();
        times.push(now - last);
        last = now;
      }
      times.sort((a, b) => a - b);
      results.push({ motion: prefix + motion, loading, mean: times.reduce((a, b) => a + b) / count,
        p95: times[Math.ceil(0.95 * count) - 1], worst: times.at(-1),
        calls: info.render.calls / count, triangles: info.render.triangles / count });
    }
  }
  try {
    await run('');
    if (replay) {
      // Drain any residual damping before restoring the original camera.
      const damping = controls.enableDamping;
      controls.enableDamping = false;
      controls.update();
      controls.reset();
      controls.enableDamping = damping;
      await frame();
      await run('replay ');
    }
  } finally { info.autoReset = reset; }
  return results;
}

const { files, fail, serve: site, cdp, gpu, size, timeout = 900, frames: framesText = '0', replay, json } = options(
  'shots.mjs (URL | --serve=DIR) OUT_DIR [NAME=HASH ...] [--size=WxH] [--gpu | --cdp=URL] [--frames=N [--replay]] [--timeout=SECONDS] [--json=PATH]');
const url = site ? null : files.shift(), out = files.shift();
if (!out || (!site && !/^https?:/.test(url ?? ''))) fail('no address or folder');
const views = files.map((v) => {
  const at = v.indexOf('=');
  if (at < 1) throw new Error(`a view is NAME=HASH, not ${v}`);
  return [v.slice(0, at), v.slice(at + 1)];
});
const frames = Number(framesText);
if (!Number.isSafeInteger(frames) || frames < 0) fail('--frames needs a nonnegative integer');
if (replay && !frames) fail('--replay needs --frames=N');
const base = site ? await serve(site) : url;
const page = await openPage({ cdp, gpu, ...viewport(size) }, base), { send, evaluate, errors } = page;
const renderer = await rendererOf(evaluate);

mkdirSync(out, { recursive: true });
const report = [];
for (const [name, hash] of views.length ? views : Object.entries(VIEWS)) {
  const started = Date.now();
  errors.length = 0;
  // the query makes each a new page: a change after # alone doesn't load the page again
  await send('Page.navigate', { url: `${new URL(`?shot=${started}`, base)}#${hash}` });
  const ready = await waitLoaded(page, 1000 * timeout).catch((e) => {
    if (e.lost) throw e;
    if (!errors.length) errors.push(e.message);
    return false;
  });
  await sleep(1000);   // the frame after the last tile
  if (ready && new URLSearchParams(hash).has('hold')) {
    await evaluate('bern3d.city.water.hold(0); bern3d.invalidate()');
    await evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
  }
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(out, `${name}.png`), Buffer.from(data, 'base64'));
  const seconds = Math.round((Date.now() - started) / 1000);
  if (frames && ready) {
    if (await evaluate('document.hidden')) throw new Error('Bring the test tab to the foreground');
    // Include the output pass. Count work in software too, but only time a hardware renderer.
    const hardware = !renderer.software, count = hardware ? frames : Math.min(frames, 3);
    const stats = await evaluate(`(${measure})(${count}, ${!!replay})`);
    for (const s of stats) {
      console.log(`${name} ${s.motion}: ${Math.round(s.calls)} draws, ${Math.round(s.triangles)} triangles per frame` +
        (hardware ? `, ${s.mean.toFixed(2)} ms mean, ${s.p95.toFixed(2)} p95, ${s.worst.toFixed(2)} worst, loading ${s.loading}/${count}` : ', timing skipped'));
    }
  }
  console.log(`${name}: ${join(out, `${name}.png`)}, ${ready ? 'loaded' : 'STILL LOADING'} after ${seconds} s${errors.length ? `, ${errors.length} errors, the first: ${errors[0].split('\n')[0]}` : ''}`);
  report.push({ name, ready, seconds, errors: [...errors] });
}
console.log(`drawn by ${renderer.name ?? 'an unknown renderer'}`);
if (json) writeFileSync(json, JSON.stringify(report, null, 1));
process.exit(report.every((v) => v.ready && !v.errors.length) ? 0 : 1);
