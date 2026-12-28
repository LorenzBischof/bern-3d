// The power the map takes on a Pixel phone, by its own meters for the CPU, the GPU and the memory: what makes
// the phone hot, after which it slows down. Compares variants of the page by turns, in one load.
//
//   nix-shell -p android-tools --run 'node tools/power.mjs --serve=public --hash="time=12:00&weather=none" \
//     drops="(() => { const { rain } = bern3d, draw = rain.draw; rain.draw = () => {}; return () => { rain.draw = draw; }; })()"'
//
// NAME=JS is a variant: JavaScript run in the page to start it, whose value is a function that ends it. The
// page as it is (`as is`) is measured with them. --redraw draws the city in every frame, as while the view moves.
// --hash is the view (docs/links.md). --serve serves a built site to the phone over USB, or give a URL.
// The phone: USB debugging on, unlocked, left alone meanwhile. --browser is its browser's package (Chrome
// if not given; app.vanadium.browser on GrapheneOS). Needs adb and Node 22 or later.
//
// Each round goes through the variants and back (A B B A), each for --seconds (25) after SETTLE. A warm phone
// lowers its clocks and takes less power for fewer frames: compare mJ per picture of the city too, trust a
// difference only where it is larger than that between the `as is` lines, and begin with a cool phone (it
// refuses above --warm °C, 36).
// It opens one tab, loads the page once and closes the tab: each further load in a tab keeps the page before
// for the back button, some 360 MB, until Android closes the phone's other apps. It stops when memory gets
// low or the phone too hot.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { connect, serve, sleep } from './chrome.mjs';
import { options } from './options.mjs';
import { meanPower } from './perfetto.mjs';
import { waitLoaded } from './readiness.mjs';

const SETTLE = 6000;                    // ms after a change
const MEMORY = 900, SWAP = 400;         // MB that must stay free: with little swap left, as on a phone up for days,
const MEMORY_ALONE = 1100;              // more of the memory itself, as Android closes apps when both run low
const TOO_HOT = 3;                      // Android's thermal status "severe", from which nothing is measured
const DEVTOOLS = 9333, SITE = 8123;     // ports, here and on the phone
const TRACE = '/data/misc/perfetto-traces/bern3d.pftrace';

const { files, fail, serve: site, hash = '', redraw, seconds = '25', rounds = '1', warm = '36', browser = 'com.android.chrome' } = options(
  'power.mjs (URL | --serve=DIR) [NAME=JS ...] [--hash=VIEW] [--redraw] [--seconds=N] [--rounds=N] [--warm=CELSIUS] [--browser=PACKAGE]');
const url = site ? null : files.shift();
if (!site && !/^https?:/.test(url ?? '')) fail('no address or folder');
if (![seconds, rounds, warm].every((n) => Number(n) > 0)) fail('--seconds, --rounds and --warm take numbers above 0');
if (/'/.test(hash)) fail('--hash has no quotes');
const variants = new Map([['as is', '() => {}'], ...files.map((v) => {
  const at = v.indexOf('=');
  return at < 1 ? fail(`a variant is NAME=JS, not ${v}`) : [v.slice(0, at), v.slice(at + 1)];
})]);

const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const shell = (command) => adb('shell', command);
const phone = () => {
  const read = (text, pattern) => Number(text.match(pattern)?.[1]);
  const memory = shell('cat /proc/meminfo');
  return {
    battery: read(shell('dumpsys battery'), /temperature: (\d+)/) / 10,
    thermal: read(shell('dumpsys thermalservice'), /Thermal Status: (\d)/),
    memory: Math.round(read(memory, /MemAvailable:\s+(\d+)/) / 1024),
    swap: Math.round(read(memory, /SwapFree:\s+(\d+)/) / 1024),
  };
};

let page = null;
const stop = async (code, why) => {
  if (why) console.log(why);
  await page?.send('Page.close', {}, 3000).catch(() => {});
  const undo = [['shell', `rm -f ${TRACE}`], ['forward', '--remove', `tcp:${DEVTOOLS}`], ['reverse', '--remove', `tcp:${SITE}`]];
  for (const args of undo) spawnSync('adb', args);
  process.exit(code);
};
const check = async () => {
  const now = phone();
  if (now.memory < (now.swap < SWAP ? MEMORY_ALONE : MEMORY)) await stop(1, `stopped: ${now.memory} MB of memory and ${now.swap} MB of swap left on the phone`);
  if (now.thermal >= TOO_HOT) await stop(1, `stopped: the phone is too hot (thermal status ${now.thermal}, battery ${now.battery} °C)`);
  return now;
};

const { battery } = phone();
if (battery > Number(warm)) fail(`the phone's battery is at ${battery} °C: let it cool to ${warm} first (--warm)`);
try {
  if (site) adb('reverse', `tcp:${SITE}`, `tcp:${new URL(await serve(site)).port}`);
  const address = new URL(`?power=${Date.now()}`, site ? `http://localhost:${SITE}/` : url).href;
  shell(`am start -a android.intent.action.VIEW -d '${address}#${hash}' ${browser}`);
  await sleep(6000);
  adb('forward', `tcp:${DEVTOOLS}`, 'localabstract:chrome_devtools_remote');
  const opened = await connect(`http://localhost:${DEVTOOLS}`, address);
  // connect() falls back to the first tab, which is the phone owner's
  if (!(await opened.evaluate('location.href')).startsWith(address)) await stop(1, `${browser} doesn't show the page: is the phone unlocked?`);
  page = opened;
  const { evaluate, errors } = page;
  if (!await waitLoaded(page, 120000)) await stop(1, 'the view did not finish loading');
  await check();
  await evaluate(`(async () => {
    window.screenOn = await navigator.wakeLock?.request('screen').catch(() => null);
    const { renderer, camera, invalidate } = bern3d, render = renderer.render, seen = window.seen = { frames: 0, pictures: 0 };
    renderer.render = function (scene, eye) { if (eye === camera && scene.isScene && eye.layers.isEnabled(0)) seen.pictures++; return render.call(this, scene, eye); };
    const frame = () => { seen.frames++; if (${!!redraw}) invalidate(); requestAnimationFrame(frame); };
    frame();
  })()`);
  const state = async () => JSON.parse(await evaluate('JSON.stringify({ ...seen, ms: performance.now(), hidden: document.hidden })'));
  const config = `duration_ms: ${Math.round(1000 * seconds)}\nbuffers { size_kb: 4096 }\n`
    + 'data_sources { config { name: "android.power" android_power_config { battery_poll_ms: 1000 collect_power_rails: true } } }\n';
  const names = [...variants.keys()], width = Math.max(...names.map((n) => n.length));
  console.log(`${' '.repeat(width)}  frames/s  city/s    mW   CPU   GPU  memory  mJ/picture  battery °C  thermal status`);
  for (let round = 0; round < Number(rounds); round++) for (const name of [...names, ...names.toReversed()]) {
    await evaluate(`window.endVariant = (${variants.get(name)}), bern3d.invalidate(), 0`);
    await sleep(SETTLE);
    const from = await state();
    // looked after meanwhile
    let tracing = true;
    const traced = new Promise((done, fail) => {
      const run = execFile('adb', ['shell', `perfetto -c - --txt -o ${TRACE}`], (e, out, err) => { tracing = false; if (e) fail(new Error(`perfetto: ${err}`)); else done(); });
      run.stdin.end(config);
    });
    while (tracing) {
      await Promise.race([traced, sleep(4000)]);
      if (tracing) await check();
    }
    await traced;
    const to = await state(), s = (to.ms - from.ms) / 1000;
    if (from.hidden || to.hidden) throw new Error('the page went to the background');
    await evaluate('endVariant?.(), 0');
    const { CPU, GPU, memory } = meanPower(execFileSync('adb', ['exec-out', `cat ${TRACE}`], { maxBuffer: 1e8 }));
    const all = CPU + GPU + memory, pictures = (to.pictures - from.pictures) / s, now = phone();
    console.log([name.padEnd(width), ((to.frames - from.frames) / s).toFixed(1).padStart(9), pictures.toFixed(1).padStart(7),
      ...[[all, 5], [CPU, 5], [GPU, 5], [memory, 7]].map(([v, w]) => v.toFixed(0).padStart(w)),
      (pictures ? all / pictures : NaN).toFixed(1).padStart(11), now.battery.toFixed(1).padStart(11), String(now.thermal).padStart(15)].join(' '));
    await check();
  }
  await stop(errors.length ? 1 : 0, errors.length ? `the page logged errors, the first: ${errors[0]}` : null);
} catch (e) {
  await stop(1, `stopped: ${e.message}`);
}
